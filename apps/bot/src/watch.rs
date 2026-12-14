//! Watching a bubble folder: reading it again when one of its files changes.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::time::Duration;

use tokio::task::JoinHandle;
use tokio::time::Instant;

use crate::folder::{FolderError, Loaded, Look, SCENE_FILE, Scene, load_dir_looking, look};
use crate::validate;

/// How often a hosting bot looks at its bubble folder for a change. A second is short enough
/// that whoever edits the folder sees the bubble follow, and looking costs one question to the
/// file system for each part of the path of each file the scene names.
pub(crate) const FOLDER_POLL: Duration = Duration::from_secs(1);

/// What reading a folder gave: the scene, or everything wrong with the folder.
pub(crate) type Reading = Result<Scene, Vec<FolderError>>;

/// What reading a folder and checking it gave: a scene whose every entity builds and is placed,
/// or one line for each thing wrong with the folder or with an entity.
pub(crate) type Checked = Result<Scene, Vec<String>>;

/// Checks a folder that was read, as `mv-bot validate` does ([`validate::check`]): a scene with
/// an entity that does not build, or is refused once built, is no scene to serve. This runs the
/// folder's modules, so it belongs where the folder is read, off the bot's task.
fn checked(reading: Reading) -> Checked {
    let scene = reading.map_err(|errors| errors.iter().map(ToString::to_string).collect::<Vec<_>>())?;
    let report = validate::check(&scene);
    if report.is_ok() { Ok(scene) } else { Err(report.failures()) }
}

/// A bubble folder and what it looked like when it was last read.
///
/// The folder is read at the first look, and after that only at a look that finds the scene
/// file, or a file the last reading named, written since or of another length. So a folder
/// that stays as it is costs nothing but the looks, and a folder that fails to load is not read,
/// and its errors not reported, again and again.
///
/// A file is looked at the way the loader looks at it before it opens it (see
/// [`folder`](crate::folder)): what is not a plain file inside the folder looks like a file that
/// is not there, whatever a link points to.
pub(crate) struct Watch {
    dir: PathBuf,
    /// The files the last reading named.
    files: Vec<String>,
    /// How the scene file and `files` looked when the folder was last read. `None` before the
    /// first reading, and after a reading during which one of them changed.
    seen: Option<Vec<Look>>,
    /// When to look next.
    next_look: Instant,
}

impl Watch {
    /// Watches `dir`. The first look is due at `now`.
    pub(crate) fn new(dir: PathBuf, now: Instant) -> Self {
        Self { dir, files: Vec::new(), seen: None, next_look: now }
    }

    /// When the next look is due.
    pub(crate) fn next_look(&self) -> Instant {
        self.next_look
    }

    /// Looks at the folder if a look is due at `now`, and reads it if it has changed since it
    /// was last read. Returns what the reading gave: the scene, or what is wrong with the folder.
    ///
    /// The folder is read by `load`, which is [`load_dir_looking`] or does what it does. This
    /// waits for the file system, so [`Watcher`] calls it off the bot's task.
    fn poll_with(
        &mut self,
        now: Instant,
        load: impl FnOnce(&Path, &mut dyn FnMut(&str, Look)) -> Loaded,
    ) -> Option<Reading> {
        if now < self.next_look {
            return None;
        }
        self.next_look = now + FOLDER_POLL;
        if self.seen.as_ref() == Some(&self.looks(&self.files)) {
            return None;
        }

        // The loader looks at each file just before it reads it, and here each is looked at once
        // more after the reading. A file that looks the same at both was read as it is now. If
        // one was written in between, what was read of it may be half of what was being written,
        // and the next look reads the folder again. That holds for a file the scene file names
        // for the first time as for any other, which is why the look before is the loader's own
        // and not one taken here from the files the last reading named.
        let mut read_as = BTreeMap::new();
        let loaded = load(&self.dir, &mut |file, look| {
            read_as.insert(file.to_owned(), look);
        });
        let after = self.looks(&loaded.files);
        let steady = names(&loaded.files).zip(&after).all(|(file, look)| read_as.get(file) == Some(look));
        self.seen = steady.then_some(after);
        self.files = loaded.files;
        Some(loaded.scene)
    }

    /// How the scene file and then each of `files` look now.
    fn looks(&self, files: &[String]) -> Vec<Look> {
        names(files).map(|file| look(&self.dir, file)).collect()
    }
}

/// The scene file and then `files`, by their paths within the folder.
fn names(files: &[String]) -> impl Iterator<Item = &str> {
    std::iter::once(SCENE_FILE).chain(files.iter().map(String::as_str))
}

/// A [`Watch`] whose looks run on a thread for blocking work, off the task that owns it.
///
/// Looking at a folder and reading it wait for the file system: for as long as it takes to read
/// and hash everything the scene file names, and for as long as the file system likes if it is
/// a slow or a hung one. A folder that was read is then checked ([`checked`]), which runs its
/// modules for as long as their budgets allow. A bot's task that waited with it would send no pose and answer no node
/// or peer meanwhile. So the task only starts a look ([`Watcher::look_if_due`]) and is woken
/// when it is over ([`Watcher::looked`]); one look runs at a time, and the next is due
/// [`FOLDER_POLL`] after the last began, or as soon as that one is over if it took longer.
pub(crate) struct Watcher {
    dir: PathBuf,
    /// The watch, while no look runs.
    idle: Option<Watch>,
    /// The look that runs. It gives the watch back, with what it read and checked if it read
    /// the folder.
    busy: Option<JoinHandle<(Watch, Option<Checked>)>>,
}

impl Watcher {
    /// Watches `dir`. The first look is due at `now`.
    pub(crate) fn new(dir: PathBuf, now: Instant) -> Self {
        Self { idle: Some(Watch::new(dir.clone(), now)), busy: None, dir }
    }

    /// The folder watched.
    pub(crate) fn dir(&self) -> &Path {
        &self.dir
    }

    /// When the next look is due. `None` while one runs: [`Watcher::looked`] says when it is over.
    pub(crate) fn next_look(&self) -> Option<Instant> {
        self.idle.as_ref().map(Watch::next_look)
    }

    /// Starts a look if one is due at `now` and none runs.
    pub(crate) fn look_if_due(&mut self, now: Instant) {
        self.look_with(now, load_dir_looking);
    }

    /// [`Watcher::look_if_due`], with the folder read by `load` (see [`Watch::poll_with`]).
    fn look_with(
        &mut self,
        now: Instant,
        load: impl FnOnce(&Path, &mut dyn FnMut(&str, Look)) -> Loaded + Send + 'static,
    ) {
        let Some(mut watch) = self.idle.take_if(|watch| now >= watch.next_look()) else { return };
        self.busy = Some(tokio::task::spawn_blocking(move || {
            let reading = watch.poll_with(now, load).map(checked);
            (watch, reading)
        }));
    }

    /// Waits for the look that runs to be over, and returns what it read and checked: `None` if
    /// the folder had not changed. While no look runs this waits for ever, so it is for a `select!` beside
    /// whatever else wakes the task. Cancel-safe: dropping the wait loses nothing.
    pub(crate) async fn looked(&mut self) -> Option<Checked> {
        let Some(look) = &mut self.busy else { return std::future::pending().await };
        let over = look.await;
        self.busy = None;
        match over {
            Ok((watch, reading)) => {
                self.idle = Some(watch);
                reading
            }
            // The loader does not panic, whatever the files hold. If the look did, the task that
            // owns the watcher does, as it would have had it read the folder itself.
            Err(failed) if failed.is_panic() => std::panic::resume_unwind(failed.into_panic()),
            // The runtime is shutting down and never ran the look. Whoever is still here starts over.
            Err(_) => {
                self.idle = Some(Watch::new(self.dir.clone(), Instant::now()));
                None
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::{AtomicU32, Ordering};

    use super::*;

    impl Watch {
        /// A look with the loader itself, as a [`Watcher`] takes it.
        fn poll(&mut self, now: Instant) -> Option<Reading> {
            self.poll_with(now, load_dir_looking)
        }
    }

    /// A folder of its own for one test, removed when the test is over.
    struct TempDir(PathBuf);

    impl TempDir {
        fn new() -> Self {
            static NEXT: AtomicU32 = AtomicU32::new(0);
            let name = format!("mv-bot-watch-{}-{}", std::process::id(), NEXT.fetch_add(1, Ordering::Relaxed));
            let dir = std::env::temp_dir().join(name);
            std::fs::create_dir_all(&dir).unwrap();
            Self(dir)
        }

        fn write(&self, file: &str, contents: &str) {
            std::fs::write(self.0.join(file), contents).unwrap();
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    const ONE_PILLAR: &str =
        r#"{"entities": [{"id": 1, "module": "pillar.js", "position": [1, 0, 1], "size": [1, 1, 1]}]}"#;

    /// A module that builds, for the tests in which the folder is also checked.
    const PILLAR: &str = "export function build(mesh) { mesh.box(0, 0.5, 0, 1, 1, 1); }";
    const TALLER_PILLAR: &str = "export function build(mesh) { mesh.box(0, 0.5, 0, 0.5, 1, 0.5); }";

    /// The module's bytes as the scene has them, if the reading gave a scene.
    fn module_of<E>(read: Option<Result<Scene, E>>) -> Option<Vec<u8>> {
        read?.ok()?.blobs.into_iter().next()
    }

    #[test]
    fn a_folder_is_read_at_the_first_look_and_again_only_when_a_file_it_names_has_changed() {
        let dir = TempDir::new();
        dir.write(SCENE_FILE, ONE_PILLAR);
        dir.write("pillar.js", "// a pillar");
        dir.write("notes.txt", "nothing names this file");
        let start = Instant::now();
        let mut watch = Watch::new(dir.0.clone(), start);
        assert_eq!(watch.next_look(), start);
        assert_eq!(module_of(watch.poll(start)), Some(b"// a pillar".to_vec()));
        assert_eq!(watch.next_look(), start + FOLDER_POLL);

        // Nothing changed: looking again reads nothing, however often.
        for seconds in 1..4 {
            assert!(watch.poll(start + FOLDER_POLL * seconds).is_none());
        }
        // A file the scene does not name is not the folder's content.
        dir.write("notes.txt", "and it can change as it likes");
        assert!(watch.poll(start + FOLDER_POLL * 4).is_none());

        // A module that changes is read at the next look, and not before one is due.
        dir.write("pillar.js", "// a taller pillar");
        assert!(watch.poll(start + FOLDER_POLL * 4 + Duration::from_millis(999)).is_none());
        assert_eq!(module_of(watch.poll(start + FOLDER_POLL * 5)), Some(b"// a taller pillar".to_vec()));
        assert!(watch.poll(start + FOLDER_POLL * 6).is_none());

        // So is the scene file.
        dir.write(SCENE_FILE, &ONE_PILLAR.replace("[1, 0, 1]", "[2, 0, 2]"));
        let moved = watch.poll(start + FOLDER_POLL * 7).expect("the scene file changed").expect("and is in order");
        assert_eq!(moved.manifest.entities[0].position, [2.0, 0.0, 2.0]);
    }

    #[test]
    fn a_file_written_while_the_folder_is_read_is_read_again_at_the_next_look() {
        let dir = TempDir::new();
        dir.write(SCENE_FILE, ONE_PILLAR);
        dir.write("pillar.js", "// a pillar");
        let start = Instant::now();
        let mut watch = Watch::new(dir.0.clone(), start);
        assert!(watch.poll(start).is_some());
        assert!(watch.poll(start + FOLDER_POLL).is_none());

        // An editor saves the scene file, which now names a module it did not name before, and then
        // that module. The host reads the folder in between: the module is half written when it is
        // read, and whole before the host has looked at the folder again.
        dir.write(SCENE_FILE, &ONE_PILLAR.replace("pillar.js", "column.js"));
        dir.write("column.js", "// half a col");
        let read = watch.poll_with(start + FOLDER_POLL * 2, |folder, looked| {
            let loaded = load_dir_looking(folder, looked);
            dir.write("column.js", "// a column, whole");
            loaded
        });
        assert_eq!(module_of(read), Some(b"// half a col".to_vec()), "what the reading found is told as it is");
        assert_eq!(
            module_of(watch.poll(start + FOLDER_POLL * 3)),
            Some(b"// a column, whole".to_vec()),
            "the folder was not read again although a file it names for the first time was written during the reading"
        );
        assert!(watch.poll(start + FOLDER_POLL * 4).is_none(), "a reading nothing was written during is not repeated");

        // The same for a file the reading before named already, and for the scene file itself.
        dir.write("column.js", "// half a tal");
        let read = watch.poll_with(start + FOLDER_POLL * 5, |folder, looked| {
            let loaded = load_dir_looking(folder, looked);
            dir.write("column.js", "// a taller column");
            loaded
        });
        assert_eq!(module_of(read), Some(b"// half a tal".to_vec()));
        assert_eq!(module_of(watch.poll(start + FOLDER_POLL * 6)), Some(b"// a taller column".to_vec()));
        assert!(watch.poll(start + FOLDER_POLL * 7).is_none());
        dir.write(SCENE_FILE, "{\"entities\": [");
        let read = watch.poll_with(start + FOLDER_POLL * 8, |folder, looked| {
            let loaded = load_dir_looking(folder, looked);
            dir.write(SCENE_FILE, &ONE_PILLAR.replace("pillar.js", "column.js"));
            loaded
        });
        assert!(read.expect("the scene file changed").is_err(), "half a scene file is not a scene");
        assert_eq!(module_of(watch.poll(start + FOLDER_POLL * 9)), Some(b"// a taller column".to_vec()));
        assert!(watch.poll(start + FOLDER_POLL * 10).is_none());
    }

    #[cfg(unix)]
    #[test]
    fn a_link_replaced_by_the_file_it_pointed_to_is_noticed_though_time_and_length_are_the_same() {
        let dir = TempDir::new();
        dir.write(SCENE_FILE, ONE_PILLAR);
        dir.write("real.js", "// a pillar");
        std::os::unix::fs::symlink("real.js", dir.0.join("pillar.js")).unwrap();
        let start = Instant::now();
        let mut watch = Watch::new(dir.0.clone(), start);
        let errors = watch.poll(start).expect("the first look reads").expect_err("a link is not followed");
        assert_eq!(errors.len(), 1);
        assert_eq!(errors[0].file, "pillar.js");
        // What the link points to is not the folder's content, so it can change as it likes.
        dir.write("real.js", "// a taller pillar");
        assert!(watch.poll(start + FOLDER_POLL).is_none());

        // The file is put where the link was, as a copy that keeps the time it was written at does.
        std::fs::remove_file(dir.0.join("pillar.js")).unwrap();
        std::fs::copy(dir.0.join("real.js"), dir.0.join("pillar.js")).unwrap();
        let written = std::fs::metadata(dir.0.join("real.js")).unwrap().modified().unwrap();
        std::fs::File::options().write(true).open(dir.0.join("pillar.js")).unwrap().set_modified(written).unwrap();
        assert_eq!(module_of(watch.poll(start + FOLDER_POLL * 2)), Some(b"// a taller pillar".to_vec()));
        assert!(watch.poll(start + FOLDER_POLL * 3).is_none());
    }

    #[tokio::test]
    async fn a_look_runs_off_the_task_which_goes_on_while_the_folder_is_read() {
        /// Whether a look of `watcher` was over within a moment.
        async fn over_soon(watcher: &mut Watcher) -> bool {
            tokio::time::timeout(Duration::from_millis(50), watcher.looked()).await.is_ok()
        }
        let dir = TempDir::new();
        dir.write(SCENE_FILE, ONE_PILLAR);
        dir.write("pillar.js", PILLAR);
        let start = Instant::now();
        let mut watcher = Watcher::new(dir.0.clone(), start);
        assert_eq!(watcher.dir(), dir.0);
        assert_eq!(watcher.next_look(), Some(start));
        assert!(!over_soon(&mut watcher).await, "no look runs, so there is none to be over");

        // A folder that takes its time: the reading does not begin until the test lets it.
        let (let_go, held) = std::sync::mpsc::channel::<()>();
        watcher.look_with(start, move |folder, looked| {
            held.recv().expect("the test lets the reading go");
            load_dir_looking(folder, looked)
        });
        assert_eq!(watcher.next_look(), None, "a look runs");
        // The task is not held with it: it gets here, its timer runs out, and a look that would be due
        // is not started beside the one that runs.
        assert!(!over_soon(&mut watcher).await, "the look was over before the folder was read");
        watcher.look_if_due(start + FOLDER_POLL * 5);
        assert!(!over_soon(&mut watcher).await);
        let_go.send(()).unwrap();
        assert_eq!(module_of(watcher.looked().await), Some(PILLAR.as_bytes().to_vec()));
        assert_eq!(
            watcher.next_look(),
            Some(start + FOLDER_POLL),
            "the next look is due a second after this one began"
        );

        // A look before one is due is not started, and one that finds nothing changed reads nothing.
        watcher.look_if_due(start + FOLDER_POLL - Duration::from_millis(1));
        assert_eq!(watcher.next_look(), Some(start + FOLDER_POLL));
        watcher.look_if_due(start + FOLDER_POLL);
        assert_eq!(watcher.next_look(), None);
        assert!(watcher.looked().await.is_none());
        assert_eq!(watcher.next_look(), Some(start + FOLDER_POLL * 2));

        // And a change is read at the next look.
        dir.write("pillar.js", TALLER_PILLAR);
        watcher.look_if_due(start + FOLDER_POLL * 2);
        assert_eq!(module_of(watcher.looked().await), Some(TALLER_PILLAR.as_bytes().to_vec()));
    }

    #[tokio::test]
    async fn a_folder_that_loads_is_served_only_if_every_entity_of_it_builds() {
        let dir = TempDir::new();
        dir.write(SCENE_FILE, ONE_PILLAR);
        dir.write("pillar.js", PILLAR);
        let start = Instant::now();
        let mut watcher = Watcher::new(dir.0.clone(), start);
        watcher.look_if_due(start);
        assert_eq!(module_of(watcher.looked().await), Some(PILLAR.as_bytes().to_vec()));

        // The module is a file like any other, and no module: the folder loads and is not served.
        dir.write("pillar.js", "// a pillar, later");
        watcher.look_if_due(start + FOLDER_POLL);
        let lines = watcher.looked().await.expect("the module changed").expect_err("it exports no build");
        assert_eq!(lines.len(), 1, "{lines:?}");
        assert!(
            lines[0].starts_with("entity 1 (pillar.js): FAILED while running (no-build): pillar.js: "),
            "{lines:?}"
        );
        // The same state of the folder is not checked, and its failure not told, again.
        watcher.look_if_due(start + FOLDER_POLL * 2);
        assert!(watcher.looked().await.is_none());

        // A module that draws outside its entity's box is built and then refused.
        dir.write("pillar.js", "export function build(mesh) { mesh.box(0, 1, 0, 1, 2, 1); }");
        watcher.look_if_due(start + FOLDER_POLL * 3);
        let lines = watcher.looked().await.expect("the module changed").expect_err("it reaches out of its box");
        assert!(lines[0].starts_with("entity 1 (pillar.js): REFUSED after building (mesh-outside): "), "{lines:?}");

        dir.write("pillar.js", TALLER_PILLAR);
        watcher.look_if_due(start + FOLDER_POLL * 4);
        assert_eq!(module_of(watcher.looked().await), Some(TALLER_PILLAR.as_bytes().to_vec()));
    }

    #[test]
    fn a_folder_that_fails_to_load_is_read_again_only_once_it_has_changed() {
        let dir = TempDir::new();
        let start = Instant::now();
        let mut watch = Watch::new(dir.0.clone(), start);

        // No scene file at all.
        let errors = watch.poll(start).expect("the first look reads").expect_err("there is no scene file");
        assert_eq!(errors.len(), 1);
        assert_eq!(errors[0].file, SCENE_FILE);
        assert!(watch.poll(start + FOLDER_POLL).is_none(), "the same failure is not reported twice");

        // A scene file that names a module that is not there.
        dir.write(SCENE_FILE, ONE_PILLAR);
        let errors = watch.poll(start + FOLDER_POLL * 2).expect("the scene file appeared").expect_err("no module");
        assert_eq!(errors.iter().map(|error| error.file.as_str()).collect::<Vec<_>>(), ["pillar.js"]);
        assert!(watch.poll(start + FOLDER_POLL * 3).is_none());

        // The module appears, and the missing file was watched for.
        dir.write("pillar.js", "// a pillar");
        assert_eq!(module_of(watch.poll(start + FOLDER_POLL * 4)), Some(b"// a pillar".to_vec()));

        // And when the module goes again the folder fails again, once.
        std::fs::remove_file(dir.0.join("pillar.js")).unwrap();
        assert!(watch.poll(start + FOLDER_POLL * 5).expect("the module is gone").is_err());
        assert!(watch.poll(start + FOLDER_POLL * 6).is_none());
    }
}
