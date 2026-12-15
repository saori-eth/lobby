//! The file-system part: a folder on disk. What the files of a folder become once they are read
//! is tested where the format is, in `mv-folder`.

use std::collections::BTreeMap;
use std::path::PathBuf;

use super::*;
use crate::HostPlan;

/// A folder held in memory: every file but the scene file, by its path.
type Files<'a> = &'a [(&'a str, &'a [u8])];

/// Reads a folder held in memory.
fn load_from(scene_file: &str, files: Files<'_>) -> Loaded {
    let files: BTreeMap<&str, &[u8]> = files.iter().copied().collect();
    load(scene_file.as_bytes(), &mut |path| match files.get(path) {
        Some(bytes) => Ok(bytes.to_vec()),
        None => Err(Unusable::Unreadable(io::ErrorKind::NotFound)),
    })
}

/// Each error as the line a host prints.
fn lines(errors: &[FolderError]) -> Vec<String> {
    errors.iter().map(ToString::to_string).collect()
}

/// A scene file with these entities, each given as the text of its JSON object.
fn scene_file(entities: &[&str]) -> String {
    format!(r#"{{"entities": [{}]}}"#, entities.join(", "))
}

const PILLAR: &[u8] = b"// a pillar\nexport {};\n";
const LAMP: &[u8] = b"// a lamp\nexport {};\n";
const GLOW: &[u8] = b"amber";

/// A folder with a little of everything: two modules, one of them used twice, one asset, and an
/// entity with every member written out.
const SCENE: &str = r#"{
  "entities": [
    { "id": 7, "module": "pillar.js", "position": [1, 0, 1], "size": [0.5, 2.5, 0.5] },
    { "id": 300, "module": "parts/lamp.js", "assets": ["parts/glow.txt"], "position": [3, 0.5, 3],
      "rotation": [0, 0.70710677, 0, 0.70710677], "scale": 2, "size": [1, 2, 1],
      "params": { "colour": "amber", "on": true } },
    { "id": 8, "module": "pillar.js", "position": [5, 0, 1], "size": [0.5, 2.5, 0.5] }
  ]
}"#;
const FILES: Files<'static> = &[("pillar.js", PILLAR), ("parts/lamp.js", LAMP), ("parts/glow.txt", GLOW)];

/// A folder of its own on disk for one test, removed when the test is over.
struct TempDir(PathBuf);

impl TempDir {
    fn new(name: &str) -> Self {
        let dir = std::env::temp_dir().join(format!("mv-bot-folder-{}-{name}", std::process::id()));
        std::fs::create_dir_all(dir.join("parts")).unwrap();
        Self(dir)
    }

    fn write(&self, file: &str, contents: &[u8]) {
        std::fs::write(self.0.join(file), contents).unwrap();
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

#[test]
fn a_folder_on_disk_loads_as_the_same_files_do_from_memory() {
    let dir = TempDir::new("loads");
    dir.write(SCENE_FILE, SCENE.as_bytes());
    for (file, bytes) in FILES {
        dir.write(file, bytes);
    }
    dir.write("README.md", b"nothing names this file");
    assert_eq!(load_dir(&dir.0), load_from(SCENE, FILES));
}

#[test]
fn a_folder_on_disk_that_is_not_there_or_has_files_that_cannot_be_used_says_which_and_why() {
    let dir = TempDir::new("broken");
    let unreadable =
        |file: &str, kind| FolderError { file: file.into(), reason: Reason::File(Unusable::Unreadable(kind)) };

    // No folder, and a folder with no scene file.
    let missing = load_dir(&dir.0.join("no-such-folder"));
    assert_eq!(missing.scene, Err(vec![unreadable(SCENE_FILE, io::ErrorKind::NotFound)]));
    assert_eq!(load_dir(&dir.0).scene, Err(vec![unreadable(SCENE_FILE, io::ErrorKind::NotFound)]));

    // A module that is a folder, one that is missing, one that is empty, and one too long to be a blob,
    // which is refused by its length without being read.
    dir.write(
        SCENE_FILE,
        scene_file(&[
            r#"{"id": 1, "module": "parts", "assets": ["gone.js"], "position": [1, 0, 1], "size": [1, 1, 1]}"#,
            r#"{"id": 2, "module": "empty.js", "assets": ["huge.bin"], "position": [1, 0, 1], "size": [1, 1, 1]}"#,
        ])
        .as_bytes(),
    );
    dir.write("empty.js", b"");
    std::fs::File::create(dir.0.join("huge.bin")).unwrap().set_len(1 << 40).unwrap();
    let loaded = load_dir(&dir.0);
    assert_eq!(loaded.files, ["empty.js", "gone.js", "huge.bin", "parts"]);
    assert_eq!(
        loaded.scene,
        Err(vec![
            unreadable("parts", io::ErrorKind::IsADirectory),
            unreadable("gone.js", io::ErrorKind::NotFound),
            FolderError { file: "empty.js".into(), reason: Reason::File(Unusable::Empty) },
            FolderError {
                file: "huge.bin".into(),
                reason: Reason::File(Unusable::TooLong { len: 1 << 40, limit: u64::from(MAX_BLOB_LEN) })
            },
        ])
    );

    // A scene file too long to be one is refused by its length too.
    std::fs::File::create(dir.0.join(SCENE_FILE)).unwrap().set_len(MAX_SCENE_FILE_LEN as u64 + 1).unwrap();
    let (len, limit) = (MAX_SCENE_FILE_LEN as u64 + 1, MAX_SCENE_FILE_LEN as u64);
    let too_long = FolderError { file: SCENE_FILE.into(), reason: Reason::File(Unusable::TooLong { len, limit }) };
    assert_eq!(load_dir(&dir.0).scene, Err(vec![too_long]));
}

#[test]
fn the_sample_folder_loads_and_fits_the_smallest_block_a_hosting_bot_claims() {
    let sample = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../dev/blocks/sample");
    let loaded = load_dir(&sample);
    let scene = match loaded.scene {
        Ok(scene) => scene,
        Err(errors) => panic!("the sample folder did not load:\n{}", lines(&errors).join("\n")),
    };
    assert!(scene.manifest.entities.len() >= 5, "a handful of entities");
    assert!(scene.manifest.blueprints.iter().any(|blueprint| !blueprint.assets.is_empty()), "one with an asset");
    assert!(loaded.files.iter().all(|file| !file.ends_with(".md")), "the README is not content");

    // The dev world's hosts claim boxes of any size the default plan allows, so the sample stays
    // inside the smallest of them.
    let plan = HostPlan::default();
    let smallest = [f32::from(plan.side[0]), f32::from(plan.height[0]), f32::from(plan.side[0])];
    for entity in &scene.manifest.entities {
        let [min, max] = entity.bounds();
        assert!(
            (0..3).all(|axis| min[axis] >= 0.0 && max[axis] <= smallest[axis]),
            "entity {} reaches out of a block of {smallest:?}: {min:?} to {max:?}",
            entity.id
        );
    }

    // Every module is one written against the contract, and none is a placeholder any more. That
    // each builds is for `tests/validate.rs` to say.
    for blueprint in &scene.manifest.blueprints {
        let module = String::from_utf8_lossy(&scene.blobs[usize::from(blueprint.render)]);
        assert!(module.contains("export function build(mesh, entity)"), "a module exports no build:\n{module}");
        assert!(!module.contains("PLACEHOLDER"), "a module still says it is a placeholder:\n{module}");
    }
}

#[cfg(unix)]
#[test]
fn a_symbolic_link_is_not_followed_so_no_file_outside_the_folder_is_served() {
    let outside = TempDir::new("links-outside");
    outside.write("secret.key", b"-----BEGIN PRIVATE KEY-----");
    let dir = TempDir::new("links");
    dir.write("a.js", b"a");
    dir.write("parts/b.js", b"b");
    let link = |to: PathBuf, name: &str| std::os::unix::fs::symlink(to, dir.0.join(name)).unwrap();
    // A link to a file outside, a link to a folder outside, and links that stay inside the folder.
    link(outside.0.join("secret.key"), "module.js");
    link(outside.0.clone(), "linked");
    link(PathBuf::from("a.js"), "inside.js");
    link(PathBuf::from("parts"), "also-parts");
    link(PathBuf::from("gone.js"), "dangling.js");
    let entity = |id: u32, module: &str| {
        format!(r#"{{"id": {id}, "module": "a.js", "assets": ["{module}"], "position": [1, 0, 1], "size": [1, 1, 1]}}"#)
    };
    let behind_links = ["module.js", "linked/secret.key", "inside.js", "also-parts/b.js", "dangling.js", "linked"];
    let entities: Vec<String> = behind_links.iter().zip(1..).map(|(file, id)| entity(id, file)).collect();
    dir.write(SCENE_FILE, scene_file(&entities.iter().map(String::as_str).collect::<Vec<_>>()).as_bytes());

    let loaded = load_dir(&dir.0);
    let is_link = |file: &str| FolderError { file: file.into(), reason: Reason::File(Unusable::Link) };
    assert_eq!(loaded.scene, Err(behind_links.iter().map(|file| is_link(file)).collect::<Vec<_>>()));
    assert_eq!(
        is_link("module.js").to_string(),
        "module.js: is a symbolic link or lies behind one, and a link is not followed"
    );

    // The same files reached without a link are served.
    let direct = [entity(1, "parts/b.js")];
    dir.write(SCENE_FILE, scene_file(&[&direct[0]]).as_bytes());
    assert_eq!(load_dir(&dir.0).scene.map(|scene| scene.blobs), Ok(vec![b"a".to_vec(), b"b".to_vec()]));

    // A scene file that is a link is not read either: what the JSON reader says of it would be shown.
    std::fs::remove_file(dir.0.join(SCENE_FILE)).unwrap();
    link(outside.0.join("secret.key"), SCENE_FILE);
    assert_eq!(load_dir(&dir.0).scene, Err(vec![is_link(SCENE_FILE)]));

    // The folder itself is the host's choice and may be reached through a link.
    let through = TempDir::new("links-through");
    dir.write("parts/scene.json", scene_file(&[&entity(1, "b.js").replace("a.js", "b.js")]).as_bytes());
    std::os::unix::fs::symlink(dir.0.join("parts"), through.0.join("folder")).unwrap();
    assert_eq!(load_dir(&through.0.join("folder")).scene.map(|scene| scene.blobs), Ok(vec![b"b".to_vec()]));
}

#[cfg(unix)]
#[test]
fn a_pipe_or_a_socket_is_refused_without_being_opened() {
    let dir = TempDir::new("special");
    let made = std::process::Command::new("mkfifo").arg(dir.0.join("pipe.js")).status().expect("mkfifo runs");
    assert!(made.success());
    let _socket = std::os::unix::net::UnixListener::bind(dir.0.join("socket.js")).unwrap();
    dir.write("a.js", b"a");
    let entity = r#"{"id": 1, "module": "pipe.js", "assets": ["socket.js", "a.js/b.js"],
        "position": [1, 0, 1], "size": [1, 1, 1]}"#;
    dir.write(SCENE_FILE, scene_file(&[entity]).as_bytes());

    // Opening a pipe nobody writes to never returns, so the folder is read on a thread of its own.
    let (done, read) = std::sync::mpsc::channel();
    let folder = dir.0.clone();
    // Nobody may be left to hear of it: the test has then failed by the wait already.
    let reading = std::thread::spawn(move || done.send(load_dir(&folder)).is_ok());
    let loaded = read.recv_timeout(std::time::Duration::from_secs(5));
    if loaded.is_err() {
        // Lets the thread go: a writer opens the pipe and closes it again.
        drop(std::fs::OpenOptions::new().write(true).open(dir.0.join("pipe.js")));
    }
    reading.join().unwrap();
    let loaded = loaded.expect("reading the folder waited for the pipe");

    let not_a_file = |file: &str| FolderError { file: file.into(), reason: Reason::File(Unusable::NotAFile) };
    let under_a_file = Reason::File(Unusable::Unreadable(io::ErrorKind::NotADirectory));
    assert_eq!(
        loaded.scene,
        Err(vec![
            not_a_file("pipe.js"),
            not_a_file("socket.js"),
            FolderError { file: "a.js/b.js".into(), reason: under_a_file }
        ])
    );
    assert_eq!(not_a_file("pipe.js").to_string(), "pipe.js: is not a file: a pipe, a socket or a device is not opened");
}

#[test]
fn the_dev_folders_load_from_disk_as_the_format_loads_the_bytes_of_their_files() {
    // `mv-folder-web` shows that its WebAssembly build gives the manifests of these two folders that
    // `load` gives for their files read plainly (its `examples/readings.rs`). This is the other half:
    // the reader here, with all it refuses to open, hands `load` those same bytes.
    for folder in ["sample", "street"] {
        let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../dev/blocks").join(folder);
        let read = |file: &str| std::fs::read(dir.join(file)).map_err(|error| Unusable::Unreadable(error.kind()));
        let scene_file = read(SCENE_FILE).expect("the folder has a scene file");
        let plainly = load(&scene_file, &mut |file| read(file));
        assert!(plainly.scene.is_ok(), "{folder} does not load");
        assert_eq!(load_dir(&dir), plainly, "{folder}");
    }
}
