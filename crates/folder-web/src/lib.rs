//! The folder format compiled for a host that is not written in Rust.
//!
//! This is `mv-folder` behind a JavaScript-shaped surface and nothing more: which files a scene
//! file names, and what the files of a folder become. The manifest, its name and every line of
//! what is wrong are the ones the native build gives for the same files, byte for byte, since
//! they come from the same code.
//!
//! Like `mv-folder`, this crate is here for a time. It exists until a block is one program, with
//! no scene file, no entities and no blueprints, and it is deleted then.
//!
//! # Two calls and no callback
//!
//! This module opens no file. The host reads its folder and hands the files over, in two steps:
//!
//! 1. It reads the scene file (`scene.json`, at the top of the folder) and asks [`folder_names`]
//!    which files that names.
//! 2. It reads those files, puts the scene file and each of them into a [`FolderFiles`], and asks
//!    [`folder_load`] what the folder is: a [`FolderReading`].
//!
//! Nothing here calls back for a file, so that a reader that can only read asynchronously (a
//! browser's folder picker) can use it as well as one that reads from a file system.
//!
//! ```text
//! const names = folder_names(sceneFile);
//! const files = new FolderFiles();
//! files.file('scene.json', sceneFile);
//! for (const name of names) files.file(name, await read(name));
//! const reading = folder_load(files);
//! ```
//!
//! A scene file that changes between the two steps is no fault: [`folder_load`] goes by the scene
//! file it is handed, and a file it names that was not handed over is reported as one that is not
//! there.
//!
//! # What the host keeps
//!
//! Which files may be opened is the host's to keep, since only bytes arrive here. The rules are
//! those of `mv-folder`: only the scene file and the files it names are read, each is a plain
//! file that lies in the folder itself, a symbolic link is not followed at any part of a path,
//! and a pipe, a socket or a device is not opened. No file is read beyond the limit for its kind,
//! which [`limits`] gives. Of a file it may not or cannot read, the host says why with
//! [`FolderFiles::unusable`], and the reading then carries the line the native host prints.

use std::collections::BTreeMap;
use std::io;

use mv_folder::{FolderError, Loaded, MAX_SCENE_FILE_LEN, Reason, SCENE_FILE, Unusable, load, unusable_scene_file};
use mv_proto::{BlobRef, MAX_BLOB_LEN};
use wasm_bindgen::prelude::*;

/// What is said of a file that was not handed over: it is not there.
const NOT_THERE: Unusable = Unusable::Unreadable(io::ErrorKind::NotFound);

/// The longest a file of each kind may be, in bytes: two numbers, first
/// `mv_folder::MAX_SCENE_FILE_LEN` for the scene file, then `mv_proto::MAX_BLOB_LEN` for every
/// other file. A host looks at a file's length before it reads it, and reports a longer one with
/// [`FolderFiles::unusable`] instead of reading it.
#[wasm_bindgen]
pub fn limits() -> Vec<f64> {
    vec![MAX_SCENE_FILE_LEN as f64, f64::from(MAX_BLOB_LEN)]
}

/// The files a scene file names, as their paths within the folder, sorted, each once:
/// `scene_file` is the bytes of the scene file. They are the files the host reads next, and the
/// ones it watches for changes beside the scene file.
///
/// It is the `files` of a reading in which none of those files is there (`mv_folder::Loaded`).
/// So paths that break the rules for a path are left out, and there are none if the scene file
/// is not one or is refused whole. What is wrong with the scene file is not said here:
/// [`folder_load`] says it.
#[wasm_bindgen]
pub fn folder_names(scene_file: &[u8]) -> Vec<String> {
    load(scene_file, &mut |_| Err(NOT_THERE)).files
}

/// The files of a folder as its host read them, by their paths within the folder. The scene
/// file is one of them, under the path `scene.json`.
///
/// A path that is given twice keeps what was said of it last. A file the scene file names that
/// was never given counts as not there.
#[wasm_bindgen]
#[derive(Default)]
pub struct FolderFiles {
    /// For each path, the file's bytes or why it has none.
    files: BTreeMap<String, Result<Vec<u8>, Unusable>>,
}

#[wasm_bindgen]
impl FolderFiles {
    /// A folder of which no file was read yet.
    #[wasm_bindgen(constructor)]
    pub fn new() -> FolderFiles {
        FolderFiles::default()
    }

    /// The file at `path` and all its bytes. They are copied into this module's memory as they
    /// cross. A file with no bytes, or with more than the limit for its kind, is given like any
    /// other: [`folder_load`] says what is wrong with it.
    pub fn file(&mut self, path: &str, bytes: &[u8]) {
        self.files.insert(path.to_owned(), Ok(bytes.to_vec()));
    }

    /// The file at `path` cannot be used, and why. `kind` is one of these words, and anything
    /// else is the caller's fault and throws:
    ///
    /// | `kind` | The file | `mv_folder::Unusable` |
    /// |---|---|---|
    /// | `link` | is a symbolic link, or lies in a folder that is one | `Link` |
    /// | `not-a-file` | is a pipe, a socket or a device | `NotAFile` |
    /// | `too-long` | is longer than the limit for its kind ([`limits`]) | `TooLong` |
    /// | `not-found` | is not there | `Unreadable(NotFound)` |
    /// | `is-a-directory` | is a folder | `Unreadable(IsADirectory)` |
    /// | `not-a-directory` | lies under something that is not a folder | `Unreadable(NotADirectory)` |
    /// | `permission-denied` | may not be read by the host | `Unreadable(PermissionDenied)` |
    /// | `unreadable` | cannot be read for any other reason | `Unreadable(Other)` |
    ///
    /// `len` is the file's length in bytes and is read for `too-long` only, where it is a whole
    /// number over the limit for the file's kind: the scene file's limit for the path
    /// `scene.json`, a blob's for every other. Any other number with `too-long` throws.
    pub fn unusable(&mut self, path: &str, kind: &str, len: f64) -> Result<(), JsError> {
        let why = unusable_of(path, kind, len).map_err(JsError::new)?;
        self.files.insert(path.to_owned(), Err(why));
        Ok(())
    }
}

impl FolderFiles {
    /// What was said of the file at `path`: its bytes, or why it has none.
    fn read(&self, path: &str) -> Result<&[u8], Unusable> {
        match self.files.get(path) {
            Some(Ok(bytes)) => Ok(bytes),
            Some(Err(why)) => Err(*why),
            None => Err(NOT_THERE),
        }
    }
}

/// Why the file at `path` cannot be used, from the word a host says it with and the file's
/// length, or what is wrong with the two. See [`FolderFiles::unusable`].
fn unusable_of(path: &str, kind: &str, len: f64) -> Result<Unusable, &'static str> {
    Ok(match kind {
        "link" => Unusable::Link,
        "not-a-file" => Unusable::NotAFile,
        "too-long" => {
            let limit = if path == SCENE_FILE { MAX_SCENE_FILE_LEN as u64 } else { u64::from(MAX_BLOB_LEN) };
            // Not a number, and a number with no end, have no whole part either.
            if len.fract() != 0.0 || len <= limit as f64 {
                return Err("a file that is too long has a length in whole bytes over the limit for its kind");
            }
            // A length past 64 bits is the largest there is.
            Unusable::TooLong { len: len as u64, limit }
        }
        "not-found" => NOT_THERE,
        "is-a-directory" => Unusable::Unreadable(io::ErrorKind::IsADirectory),
        "not-a-directory" => Unusable::Unreadable(io::ErrorKind::NotADirectory),
        "permission-denied" => Unusable::Unreadable(io::ErrorKind::PermissionDenied),
        "unreadable" => Unusable::Unreadable(io::ErrorKind::Other),
        _ => {
            return Err("a file is unusable as one of: link, not-a-file, too-long, not-found, is-a-directory, \
                        not-a-directory, permission-denied, unreadable");
        }
    })
}

/// Turns the files of a folder into its manifest, or into everything that is wrong with the
/// folder (`mv_folder::load`, where the rules are). The scene file is read from `files` under the
/// path `scene.json`, and the files it names by their paths.
///
/// A scene file that was not given, or was given as unusable, is the one error of the reading,
/// and no other file is looked at. `files` is left as it was and may be asked again.
#[wasm_bindgen]
pub fn folder_load(files: &FolderFiles) -> FolderReading {
    FolderReading::of(match files.read(SCENE_FILE) {
        Ok(scene_file) => load(scene_file, &mut |path| files.read(path).map(<[u8]>::to_vec)),
        Err(why) => unusable_scene_file(why),
    })
}

/// What became of reading a folder (`mv_folder::Loaded`): the manifest a host publishes, or the
/// lines of what is wrong.
#[wasm_bindgen]
pub struct FolderReading {
    /// The files the scene file names.
    files: Vec<String>,
    /// The scene, or each thing wrong with the folder as its line.
    scene: Result<Published, Vec<String>>,
}

/// A folder that loaded, as its host needs it.
struct Published {
    /// The manifest as `Manifest::encode` writes it.
    manifest: Vec<u8>,
    /// The manifest's name in hex.
    name: String,
    /// How many entities the manifest holds.
    entities: u32,
    /// The file of each entity's module, in the order of the manifest's entities.
    modules: Vec<String>,
}

impl FolderReading {
    /// The reading as a host is shown it.
    fn of(loaded: Loaded) -> Self {
        let Loaded { files, scene } = loaded;
        let lines = |errors: Vec<FolderError>| errors.iter().map(ToString::to_string).collect();
        let scene = scene.map_err(lines).and_then(|scene| {
            // `load` gives no scene whose manifest does not encode. Were there one, it would be
            // refused here in the words `load` has for it.
            let refused = |error| vec![FolderError { file: SCENE_FILE.to_owned(), reason: Reason::Manifest(error) }];
            let manifest = scene.manifest.encode().map_err(|error| lines(refused(error)))?;
            // An encoded manifest has at least its three counts and is shorter than a blob may be.
            let name = BlobRef::of(&manifest).map(|blob| hex(&blob.hash)).unwrap_or_default();
            let entities = scene.manifest.entities.len() as u32;
            Ok(Published { manifest, name, entities, modules: scene.modules })
        });
        Self { files, scene }
    }
}

#[wasm_bindgen]
impl FolderReading {
    /// Whether the folder loaded. If so there is a manifest and no error, and if not there is at
    /// least one error and no manifest.
    #[wasm_bindgen(getter)]
    pub fn ok(&self) -> bool {
        self.scene.is_ok()
    }

    /// The files the scene file names, as their paths within the folder, sorted, each once,
    /// whether or not they could be used: what [`folder_names`] gives for the same scene file.
    /// A host watches these and the scene file for changes.
    #[wasm_bindgen(getter)]
    pub fn files(&self) -> Vec<String> {
        self.files.clone()
    }

    /// Everything wrong with the folder, one line for each thing, in the order found: the path
    /// of the file it is about, a colon, and what is wrong with it (`mv_folder::FolderError`, as
    /// it is displayed). The native host prints the same lines. None if the folder loaded.
    #[wasm_bindgen(getter)]
    pub fn errors(&self) -> Vec<String> {
        self.scene.as_ref().err().cloned().unwrap_or_default()
    }

    /// The manifest the host publishes, as the bytes `Manifest::encode` of `mv-proto` writes, in
    /// a `Uint8Array` of its own. Nothing if the folder did not load.
    #[wasm_bindgen(getter)]
    pub fn manifest(&self) -> Option<Vec<u8>> {
        self.scene.as_ref().ok().map(|scene| scene.manifest.clone())
    }

    /// The manifest's name, which is the name of the blob its bytes are: 64 lowercase hex
    /// digits. Another name is another scene. Nothing if the folder did not load.
    #[wasm_bindgen(getter)]
    pub fn name(&self) -> Option<String> {
        self.scene.as_ref().ok().map(|scene| scene.name.clone())
    }

    /// How many entities the manifest holds. 0 if the folder did not load.
    #[wasm_bindgen(getter)]
    pub fn entities(&self) -> u32 {
        self.scene.as_ref().map_or(0, |scene| scene.entities)
    }

    /// The file each entity names as its module, as its path within the folder, in the order of
    /// the manifest's entities, which is the order of their ids. It is the host's own knowledge,
    /// for the report of its check: the manifest holds no file names. None if the folder did not
    /// load.
    #[wasm_bindgen(getter)]
    pub fn modules(&self) -> Vec<String> {
        self.scene.as_ref().map(|scene| scene.modules.clone()).unwrap_or_default()
    }
}

/// Bytes as lowercase hex digits.
fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

#[cfg(test)]
mod tests;
