//! A bubble folder: what a host's bubble holds, written as files.
//!
//! A host serves a folder. [`load`] turns the folder's files into the [`Manifest`] the host
//! publishes and the blobs that manifest lists, or into a list of everything that is wrong with
//! the folder. It reads no clock and keeps nothing, so the same files give the same manifest,
//! byte for byte, on every machine.
//!
//! # The folder
//!
//! ```text
//! scene.json          the one scene file
//! pillar.js           a module: the code that draws one kind of thing
//! parts/lamp.js       files may lie in folders of the folder
//! parts/glow.txt      any other file a module reads
//! ```
//!
//! Only the scene file and the files it names are read. Anything else in the folder (notes,
//! sources, a README) is the host's own and is served to nobody.
//!
//! Every file read is a plain file that lies in the folder itself. A symbolic link is not
//! followed, whether it stands for a file or for a folder on the way to one, and whether it
//! points out of the folder or not: a folder made by somebody else could otherwise have its host
//! serve any file the host can read. A pipe, a socket or a device is not opened, because opening
//! one can wait for ever. Each is an error that names the file. The check is made just before
//! the file is opened, so it holds for a folder as it lies there, and not against somebody who
//! changes the folder while it is read: whoever can do that is the host.
//!
//! # The scene file
//!
//! [`SCENE_FILE`] is JSON: one object with one member, `entities`, a list of the things in the
//! bubble. Each is an object with these members and no others:
//!
//! | Member | | Meaning |
//! |---|---|---|
//! | `id` | required | A whole number from 0 to 4 294 967 295 that no other entity of the file has. It is the thing's name. Keep it when the thing is edited, so that a visitor knows a thing that was changed from one that was replaced. |
//! | `module` | required | The file whose code draws the thing, as a path within the folder. |
//! | `assets` | optional | More files that code may read, as paths within the folder, in the order the code counts them: at most [`MAX_BLUEPRINT_ASSETS`]. Without it, none. |
//! | `position` | required | `[x, y, z]` in metres, measured from the corner of the bubble's box with the lowest x and z, on the ground. The thing's own box stands on this point. |
//! | `rotation` | optional | A quaternion `[x, y, z, w]` of unit length. Without it `[0, 0, 0, 1]`, which turns nothing. A turn by the angle `a` about the upright axis is `[0, sin(a/2), 0, cos(a/2)]`, written out as numbers: a quarter turn is `[0, 0.70710677, 0, 0.70710677]`. |
//! | `scale` | optional | How much larger the thing is drawn than its code makes it. Without it 1. |
//! | `size` | required | `[x, y, z]`, the sides of the thing's box in metres: half of x and z to either side of `position`, and y up from it. Nothing of the thing is drawn outside it. |
//! | `params` | optional | Any JSON value, handed to the module's code: at most [`MAX_ENTITY_PARAMS_LEN`] bytes once written out. Without it, or if it is `null`, no bytes. |
//!
//! ```json
//! {
//!   "entities": [
//!     { "id": 1, "module": "pillar.js", "position": [1, 0, 1], "size": [0.5, 2.5, 0.5] },
//!     { "id": 2, "module": "parts/lamp.js", "assets": ["parts/glow.txt"],
//!       "position": [3, 0, 3], "size": [1, 2, 1], "params": { "colour": "amber" } }
//!   ]
//! }
//! ```
//!
//! A path uses `/` between its parts and stays inside the folder: it does not begin with `/`, no
//! part of it is empty, `.` or `..`, and it holds no `\` and no `:`, so that it names the same
//! file on every system. No part of it is a symbolic link (see above).
//!
//! A scene file names at most [`MAX_MANIFEST_BLOBS`] files in all, each counted once however
//! many entities name it. A manifest lists that many blobs, and files with the same bytes are
//! one blob, but that is known only once they are read; the limit on the names is what bounds
//! how many files a scene file can make a host read, and a scene file over it is refused before
//! any of them is.
//!
//! The rules on the numbers are those of [`Entity`] in `mv-proto`, and [`load`] checks them with
//! that crate's own function: every number is finite, the rotation is of unit length, the scale
//! and every side of the size are greater than 0, and the thing's box lies inside the largest
//! box a bubble can have. A manifest cannot know the box of the bubble it is served in, so a
//! thing that reaches out of a smaller bubble is not an error here: visitors cut it off there.
//!
//! # From the folder to the manifest
//!
//! The manifest holds no file names, and nothing in it depends on them:
//!
//! * **Entities** are listed in the order of their ids, whatever their order in the file.
//! * **Blobs.** Every file named is one blob, and files with the same bytes are the same blob.
//!   Blobs are listed in the order they are first needed when the entities are gone through in
//!   the order of their ids: an entity's module, then its assets in the order written. That is
//!   the order a visitor fetches them in.
//! * **Blueprints.** Entities that name the same module and the same assets in the same order
//!   share one blueprint. Blueprints are listed in the order they are first needed, like blobs.
//! * **Numbers** are taken as written, and nothing is worked out from them. Each is read as an
//!   `f64` and that is rounded to the nearest `f32`. These are two roundings, so a number
//!   written to lie just beside the middle between two neighbouring `f32` can come out as the
//!   farther of the two: `1.0000000596046448` is read as 1, though `1.0000001192092896` is the
//!   nearer. The same text gives the same `f32` on every machine either way.
//! * **Params** are written out as JSON with nothing between the tokens and the members of every
//!   object in the order of their names' bytes. So the same value gives the same bytes however
//!   the scene file lays it out, orders its members and spells its strings. A number is not
//!   brought to one form: a whole number written with no fraction and no exponent that fits 64
//!   bits stays as written, and every other number is read as an `f64` and written as the
//!   shortest decimal that reads back as the same `f64`, with a fraction or an exponent. So `8`
//!   stays `8`, while `8.0` and `8e0` both become `8.0`: params that differ, with another
//!   manifest name, although a JSON reader gives the same number for all three.
//!
//! So renaming a file, reordering the scene file or laying it out differently changes nothing,
//! and changing one file changes the name of that blob and of the manifest and of nothing else.
//!
//! # Loading is not the whole check
//!
//! A folder that loads holds files that can be named and sent. Whether its modules build is
//! another question, which [`validate`](crate::validate) answers by running them, and a host asks
//! both before it serves a folder.
//!
//! # Errors
//!
//! A folder that breaks a rule gives no scene. Every [`FolderError`] names the file it is about
//! and says what is wrong with it, and as many as can be found in one reading are reported
//! together: one for each file that cannot be used, and for each entity one for each kind of
//! thing wrong with it. Nothing here panics, whatever the files hold.

use std::collections::btree_map::Entry;
use std::collections::{BTreeMap, BTreeSet};
use std::fmt;
use std::fs::Metadata;
use std::io::{self, Read};
use std::path::Path;
use std::time::SystemTime;

use mv_proto::{
    BlobRef, Blueprint, Entity, MAX_BLOB_LEN, MAX_BLUEPRINT_ASSETS, MAX_ENTITY_PARAMS_LEN, MAX_MANIFEST_BLOBS,
    MAX_MANIFEST_ENTITIES, Manifest, ManifestError,
};
use serde::Deserialize;
use serde_json::Value;

/// The name of the scene file, at the top of the folder.
pub const SCENE_FILE: &str = "scene.json";

/// The longest scene file that is read, in bytes. A file of the most entities a manifest holds,
/// each with the most parameters and laid out one member to a line, is under half of this.
pub const MAX_SCENE_FILE_LEN: usize = 4 * 1024 * 1024;

/// What a folder holds: the manifest a host publishes and the bytes of every blob it lists.
#[derive(Clone, Debug, PartialEq)]
pub struct Scene {
    /// The manifest. [`Manifest::encode`] accepts it.
    pub manifest: Manifest,
    /// The bytes of each blob, in the order of [`Manifest::blobs`].
    pub blobs: Vec<Vec<u8>>,
    /// The file each entity names as its module, as its path within the folder, in the order of
    /// [`Manifest::entities`]. It is the host's own knowledge, for the report of its check
    /// ([`validate`](crate::validate)): the manifest holds no file names and no visitor is told
    /// one. Two files with the same bytes are one blob, so the manifest cannot give this back.
    pub modules: Vec<String>,
}

/// What became of reading a folder.
#[derive(Clone, Debug, PartialEq)]
pub struct Loaded {
    /// The files the scene file names, sorted, each once, whether or not they could be used. A
    /// host watches these and the scene file for changes. Paths that break the rules for a path
    /// are left out, and there are none if the scene file was refused before any file was read.
    pub files: Vec<String>,
    /// The scene, or everything found wrong with the folder.
    pub scene: Result<Scene, Vec<FolderError>>,
}

/// One thing wrong with a folder.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct FolderError {
    /// The file the error is about, as its path within the folder.
    pub file: String,
    /// What is wrong with it.
    pub reason: Reason,
}

/// What is wrong with a file of a folder.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Reason {
    /// The file cannot be used as it is.
    File(Unusable),
    /// The scene file is not JSON, or not the one object a scene file is.
    NotAScene {
        /// What the JSON reader says, with the line and column where it gave up.
        message: String,
    },
    /// One entry of the scene file's `entities` breaks a rule.
    Entity {
        /// Its place in `entities`, counted from 0.
        index: usize,
        /// Its id, if it has one that can be read.
        id: Option<u32>,
        /// The rule.
        reason: EntityReason,
    },
    /// The scene file names more than [`MAX_MANIFEST_BLOBS`] files. No file was read.
    TooManyFiles {
        /// How many it names, each counted once.
        count: usize,
    },
    /// The scene as a whole is more than a manifest holds: too many entities or blueprints, or
    /// an encoding that is too long.
    Manifest(ManifestError),
}

/// Why a file cannot be used.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Unusable {
    /// It cannot be read: it is not there, it is a folder, or the system refuses.
    Unreadable(io::ErrorKind),
    /// It is a symbolic link, or lies in a folder that is one. A link is not followed.
    Link,
    /// It is neither a file nor a folder nor a link: a pipe, a socket or a device. It is not
    /// opened.
    NotAFile,
    /// It holds no bytes. A blob has at least one.
    Empty,
    /// It is longer than a file of its kind may be: [`MAX_SCENE_FILE_LEN`] for the scene file,
    /// [`MAX_BLOB_LEN`] for every other.
    TooLong {
        /// Its length in bytes.
        len: u64,
        /// The limit.
        limit: u64,
    },
}

/// What is wrong with one entity of a scene file.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum EntityReason {
    /// It is not an object with the members an entity has: one is missing, one is of the wrong
    /// kind, or there is one that no entity has.
    Shape {
        /// What the JSON reader says.
        message: String,
    },
    /// An entity earlier in the file has the same id.
    DuplicateId {
        /// The place of that entity in `entities`, counted from 0.
        first: usize,
    },
    /// A path it names breaks a rule for paths.
    Path {
        /// The path as written.
        path: String,
        /// The rule.
        reason: PathReason,
    },
    /// It names more than [`MAX_BLUEPRINT_ASSETS`] assets.
    TooManyAssets {
        /// How many it names.
        count: usize,
    },
    /// Its `params` are more than [`MAX_ENTITY_PARAMS_LEN`] bytes once written out.
    ParamsTooLong {
        /// How many bytes they are.
        len: usize,
    },
    /// Its numbers break a rule of [`Entity`]: the first that [`Manifest::validate`] finds. The
    /// place the error names is not this entity's place in the file.
    Rule(ManifestError),
}

/// Why a path is not one a scene file may name.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PathReason {
    /// It is empty.
    Empty,
    /// It begins with `/`.
    Absolute,
    /// It holds a `\` or a `:`.
    Separator,
    /// One of its parts is empty, `.` or `..`.
    Part,
}

impl fmt::Display for FolderError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}: {}", self.file, self.reason)
    }
}

impl std::error::Error for FolderError {}

impl fmt::Display for Reason {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::File(unusable) => write!(f, "{unusable}"),
            Self::NotAScene { message } => write!(f, "not a scene file: {message}"),
            Self::Entity { index, id: Some(id), reason } => write!(f, "entity {index} (id {id}) {reason}"),
            Self::Entity { index, id: None, reason } => write!(f, "entity {index} {reason}"),
            Self::TooManyFiles { count } => {
                write!(f, "names {count} files, and a scene file names at most {MAX_MANIFEST_BLOBS}")
            }
            Self::Manifest(error) => write!(f, "{error}"),
        }
    }
}

impl fmt::Display for Unusable {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Unreadable(kind) => write!(f, "cannot be read: {kind}"),
            Self::Link => write!(f, "is a symbolic link or lies behind one, and a link is not followed"),
            Self::NotAFile => write!(f, "is not a file: a pipe, a socket or a device is not opened"),
            Self::Empty => write!(f, "is empty, and a blob has at least one byte"),
            Self::TooLong { len, limit } => write!(f, "is {len} bytes long, over the limit of {limit}"),
        }
    }
}

impl fmt::Display for EntityReason {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Shape { message } => write!(f, "is not an entity: {message}"),
            Self::DuplicateId { first } => write!(f, "has the id of entity {first}"),
            Self::Path { path, reason } => write!(f, "names the file {path:?}, {reason}"),
            Self::TooManyAssets { count } => {
                write!(f, "names {count} assets, and a blueprint has at most {MAX_BLUEPRINT_ASSETS}")
            }
            Self::ParamsTooLong { len } => {
                write!(f, "has params of {len} bytes once written out, over the limit of {MAX_ENTITY_PARAMS_LEN}")
            }
            // The protocol's own wording names the entity by its place in a manifest, which is
            // not its place in the file.
            Self::Rule(ManifestError::NotFinite { .. }) => write!(f, "has a number that is not finite"),
            Self::Rule(ManifestError::RotationNotUnit { .. }) => {
                write!(f, "has a rotation that is not of unit length")
            }
            Self::Rule(ManifestError::ScaleNotPositive { .. }) => write!(f, "has a scale that is not greater than 0"),
            Self::Rule(ManifestError::SizeNotPositive { .. }) => {
                write!(f, "has a size with a side that is not greater than 0")
            }
            Self::Rule(ManifestError::OutsideBubble { .. }) => {
                write!(f, "has a box that reaches out of the largest box a bubble can have")
            }
            Self::Rule(other) => write!(f, "breaks a rule of the manifest: {other}"),
        }
    }
}

impl fmt::Display for PathReason {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Empty => write!(f, "which is no path at all"),
            Self::Absolute => write!(f, "which begins with / and so is not a path within the folder"),
            Self::Separator => write!(f, "which holds a \\ or a : (the parts of a path are separated by /)"),
            Self::Part => write!(f, "which has a part that is empty, . or .."),
        }
    }
}

/// The scene file as it is written.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SceneFile {
    /// Each entity is read by itself, so that one that is wrong does not hide the others.
    entities: Vec<Value>,
}

/// One entity as the scene file writes it.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct EntityFile {
    id: u32,
    module: String,
    #[serde(default)]
    assets: Vec<String>,
    position: [f32; 3],
    #[serde(default = "no_turn")]
    rotation: [f32; 4],
    #[serde(default = "full_size")]
    scale: f32,
    size: [f32; 3],
    #[serde(default)]
    params: Option<Value>,
}

/// The rotation of an entity that gives none.
fn no_turn() -> [f32; 4] {
    [0.0, 0.0, 0.0, 1.0]
}

/// The scale of an entity that gives none.
fn full_size() -> f32 {
    1.0
}

/// An entity that could be read, before its files are.
struct Listed {
    /// The entity, with no blueprint yet.
    entity: Entity,
    /// Its module and then its assets, if every one of them is a path that may be named.
    paths: Option<Vec<String>>,
}

/// The blobs and blueprints of a scene as they are found.
#[derive(Default)]
struct Found {
    /// For each file asked for, the place of its blob, or `None` if it cannot be used.
    by_file: BTreeMap<String, Option<usize>>,
    /// The place of each blob, by its name.
    by_name: BTreeMap<[u8; 32], usize>,
    blobs: Vec<BlobRef>,
    data: Vec<Vec<u8>>,
    /// The place of each blueprint, by its module and assets as places among the blobs.
    by_parts: BTreeMap<Vec<usize>, usize>,
    blueprints: Vec<Blueprint>,
}

/// What a file of a folder looked like: when it was last written and how long it is. `None` if
/// it is not there, cannot be looked at, or is not a file that is read (see [`plain_file`]).
///
/// A file that looks the same before and after it was read was not written in between, as far
/// as the file system tells: a writer that leaves both the time and the length as they were is
/// not seen.
pub(crate) type Look = Option<(SystemTime, u64)>;

/// Reads a folder from the file system. See the module docs for what a folder is.
///
/// No file is read beyond the limit for its kind, so a folder with a huge file in it costs no
/// more to refuse than any other.
pub fn load_dir(dir: &Path) -> Loaded {
    load_dir_looking(dir, &mut |_, _| {})
}

/// Reads a folder as [`load_dir`] does, and tells `looked` of every file it asks for, the scene
/// file first: its path within the folder and how it looked just before it was read. Whoever
/// watches the folder compares that with how the file looks after the reading, to know whether
/// what was read is what the file holds.
pub(crate) fn load_dir_looking(dir: &Path, looked: &mut dyn FnMut(&str, Look)) -> Loaded {
    let mut read = |file: &str, limit: u64| {
        let found = plain_file(dir, file);
        looked(file, found.as_ref().ok().and_then(look_of));
        found.and_then(|_| read_file(&dir.join(file), limit))
    };
    match read(SCENE_FILE, MAX_SCENE_FILE_LEN as u64) {
        Ok(scene_file) => load(&scene_file, &mut |file| read(file, u64::from(MAX_BLOB_LEN))),
        Err(unusable) => Loaded { files: Vec::new(), scene: Err(vec![in_scene_file(Reason::File(unusable))]) },
    }
}

/// How the file at the path `file` within `dir` looks now.
pub(crate) fn look(dir: &Path, file: &str) -> Look {
    look_of(&plain_file(dir, file).ok()?)
}

fn look_of(found: &Metadata) -> Look {
    Some((found.modified().ok()?, found.len()))
}

/// What the file system says of the file at the path `file` within `dir`, if it is one that is
/// read: a plain file, in a folder that is a folder, and no symbolic link at any part of the
/// path. See the module docs for why nothing else is opened. `dir` itself is the host's choice
/// and may be reached through a link.
///
/// `file` is a path that [`check_path`] accepts, or [`SCENE_FILE`].
fn plain_file(dir: &Path, file: &str) -> Result<Metadata, Unusable> {
    let (folders, name) = file.rsplit_once('/').map_or((None, file), |(folders, name)| (Some(folders), name));
    let mut path = dir.to_path_buf();
    for folder in folders.into_iter().flat_map(|folders| folders.split('/')) {
        path.push(folder);
        if !unlinked(&path)?.is_dir() {
            return Err(Unusable::Unreadable(io::ErrorKind::NotADirectory));
        }
    }
    path.push(name);
    let found = unlinked(&path)?;
    if found.is_dir() {
        return Err(Unusable::Unreadable(io::ErrorKind::IsADirectory));
    }
    if !found.is_file() {
        return Err(Unusable::NotAFile);
    }
    Ok(found)
}

/// What the file system says of what lies at `path` itself, which must not be a symbolic link.
fn unlinked(path: &Path) -> Result<Metadata, Unusable> {
    let found = std::fs::symlink_metadata(path).map_err(|error| Unusable::Unreadable(error.kind()))?;
    if found.file_type().is_symlink() {
        return Err(Unusable::Link);
    }
    Ok(found)
}

/// Reads the file at `path`, of at most `limit` bytes.
fn read_file(path: &Path, limit: u64) -> Result<Vec<u8>, Unusable> {
    let unreadable = |error: io::Error| Unusable::Unreadable(error.kind());
    let opened = std::fs::File::open(path).map_err(unreadable)?;
    let len = opened.metadata().map_err(unreadable)?.len();
    if len > limit {
        return Err(Unusable::TooLong { len, limit });
    }
    // A file that grows while it is read is still not read beyond the limit.
    let mut bytes = Vec::new();
    opened.take(limit + 1).read_to_end(&mut bytes).map_err(unreadable)?;
    if bytes.len() as u64 > limit {
        return Err(Unusable::TooLong { len: bytes.len() as u64, limit });
    }
    Ok(bytes)
}

/// Turns the files of a folder into its scene: `scene_file` is the bytes of [`SCENE_FILE`], and
/// `read` gives the bytes of any other file by its path within the folder, or says why it has
/// none. Each file is asked for once. See the module docs for the rules.
///
/// The result depends on the bytes alone.
pub fn load(scene_file: &[u8], read: &mut dyn FnMut(&str) -> Result<Vec<u8>, Unusable>) -> Loaded {
    let failed = |reason| Loaded { files: Vec::new(), scene: Err(vec![in_scene_file(reason)]) };
    if scene_file.len() > MAX_SCENE_FILE_LEN {
        let (len, limit) = (scene_file.len() as u64, MAX_SCENE_FILE_LEN as u64);
        return failed(Reason::File(Unusable::TooLong { len, limit }));
    }
    let listed = match serde_json::from_slice::<SceneFile>(scene_file) {
        Ok(listed) => listed.entities,
        Err(error) => return failed(Reason::NotAScene { message: error.to_string() }),
    };
    // Asked before any file is read, so that what a scene file can make a host read is bounded.
    if listed.len() > MAX_MANIFEST_ENTITIES {
        return failed(Reason::Manifest(ManifestError::TooManyEntities));
    }

    let mut errors = Vec::new();
    let mut entities = Vec::new();
    let mut first_with_id = BTreeMap::new();
    for (index, written) in listed.into_iter().enumerate() {
        let id = written.get("id").and_then(Value::as_u64).and_then(|id| u32::try_from(id).ok());
        let mut refuse = |reason| errors.push(in_scene_file(Reason::Entity { index, id, reason }));
        let written = match serde_json::from_value::<EntityFile>(written) {
            Ok(written) => written,
            Err(error) => {
                refuse(EntityReason::Shape { message: error.to_string() });
                continue;
            }
        };
        match first_with_id.entry(written.id) {
            Entry::Occupied(first) => refuse(EntityReason::DuplicateId { first: *first.get() }),
            Entry::Vacant(free) => {
                free.insert(index);
            }
        }
        let mut paths = Some(Vec::new());
        for path in std::iter::once(&written.module).chain(&written.assets) {
            match (check_path(path), &mut paths) {
                (Ok(()), Some(paths)) => paths.push(path.clone()),
                (Ok(()), None) => {}
                (Err(reason), _) => {
                    refuse(EntityReason::Path { path: path.clone(), reason });
                    paths = None;
                }
            }
        }
        if written.assets.len() > MAX_BLUEPRINT_ASSETS {
            refuse(EntityReason::TooManyAssets { count: written.assets.len() });
            paths = None;
        }
        let mut params = written.params.as_ref().map(params_bytes).unwrap_or_default();
        if params.len() > MAX_ENTITY_PARAMS_LEN {
            refuse(EntityReason::ParamsTooLong { len: params.len() });
            params.clear();
        }
        let entity = Entity {
            id: written.id,
            blueprint: 0,
            position: written.position,
            rotation: written.rotation,
            scale: written.scale,
            size: written.size,
            params,
        };
        if let Some(rule) = rule_broken(&entity) {
            refuse(EntityReason::Rule(rule));
        }
        entities.push(Listed { entity, paths });
    }

    // Asked before any file is read, like the number of entities, so that what a scene file can
    // make a host read is bounded. How many blobs the files are is known only once they are read.
    let named: BTreeSet<&str> =
        entities.iter().filter_map(|listed| listed.paths.as_ref()).flatten().map(String::as_str).collect();
    if named.len() > MAX_MANIFEST_BLOBS {
        errors.push(in_scene_file(Reason::TooManyFiles { count: named.len() }));
        return Loaded { files: Vec::new(), scene: Err(errors) };
    }

    // Files are read, and blobs and blueprints given their places, in the order of the ids.
    entities.sort_by_key(|listed| listed.entity.id);
    let mut found = Found::default();
    for Listed { entity, paths } in &mut entities {
        let Some(paths) = paths else { continue };
        // Every file is asked for before any is found wanting, so that each one is reported.
        let places: Vec<Option<usize>> = paths.iter().map(|path| found.blob(path, read, &mut errors)).collect();
        if let Some(places) = places.into_iter().collect::<Option<Vec<usize>>>() {
            entity.blueprint = narrow(found.blueprint(places));
        }
    }
    let files = found.by_file.keys().cloned().collect();
    if !errors.is_empty() {
        return Loaded { files, scene: Err(errors) };
    }

    // An entity's module is the first of its paths, and here every entity has its paths.
    let (entities, modules) = entities
        .into_iter()
        .map(|listed| (listed.entity, listed.paths.and_then(|paths| paths.into_iter().next()).unwrap_or_default()))
        .unzip();
    let manifest = Manifest { blobs: found.blobs, blueprints: found.blueprints, entities };
    let scene = match manifest.encode() {
        Ok(_) => Ok(Scene { manifest, blobs: found.data, modules }),
        Err(error) => Err(vec![in_scene_file(Reason::Manifest(error))]),
    };
    Loaded { files, scene }
}

impl Found {
    /// The place of the blob the file at `path` is, reading the file if it was not asked for
    /// before. `None` if the file cannot be used, which is reported once.
    fn blob(
        &mut self,
        path: &str,
        read: &mut dyn FnMut(&str) -> Result<Vec<u8>, Unusable>,
        errors: &mut Vec<FolderError>,
    ) -> Option<usize> {
        if let Some(place) = self.by_file.get(path) {
            return *place;
        }
        let usable = read(path).and_then(|bytes| match BlobRef::of(&bytes) {
            Some(blob) => Ok((blob, bytes)),
            None if bytes.is_empty() => Err(Unusable::Empty),
            None => Err(Unusable::TooLong { len: bytes.len() as u64, limit: u64::from(MAX_BLOB_LEN) }),
        });
        let place = match usable {
            Ok((blob, bytes)) => Some(*self.by_name.entry(blob.hash).or_insert_with(|| {
                self.blobs.push(blob);
                self.data.push(bytes);
                self.blobs.len() - 1
            })),
            Err(unusable) => {
                errors.push(FolderError { file: path.to_owned(), reason: Reason::File(unusable) });
                None
            }
        };
        self.by_file.insert(path.to_owned(), place);
        place
    }

    /// The place of the blueprint with this module and these assets, given as places among the
    /// blobs: a new one if no entity before needed it.
    fn blueprint(&mut self, parts: Vec<usize>) -> usize {
        if let Some(place) = self.by_parts.get(&parts) {
            return *place;
        }
        let mut places = parts.iter().map(|place| narrow(*place));
        let render = places.next().unwrap_or(u16::MAX);
        self.blueprints.push(Blueprint { render, assets: places.collect() });
        self.by_parts.insert(parts, self.blueprints.len() - 1);
        self.blueprints.len() - 1
    }
}

/// A place in a list as the manifest writes it. A scene of at most [`MAX_MANIFEST_ENTITIES`]
/// entities has no place this does not hold; were there one, it would become a place the
/// manifest does not have, and [`Manifest::encode`] would refuse the scene.
fn narrow(place: usize) -> u16 {
    u16::try_from(place).unwrap_or(u16::MAX)
}

/// An error about the scene file.
fn in_scene_file(reason: Reason) -> FolderError {
    FolderError { file: SCENE_FILE.to_owned(), reason }
}

/// Whether a scene file may name this path. See the module docs for the rules.
fn check_path(path: &str) -> Result<(), PathReason> {
    if path.is_empty() {
        return Err(PathReason::Empty);
    }
    if path.contains(['\\', ':']) {
        return Err(PathReason::Separator);
    }
    if path.starts_with('/') {
        return Err(PathReason::Absolute);
    }
    if path.split('/').any(|part| matches!(part, "" | "." | "..")) {
        return Err(PathReason::Part);
    }
    Ok(())
}

/// The first rule of [`Entity`] this entity breaks by itself, by the protocol's own check: it
/// is looked at as the one entity of a manifest that is otherwise in order.
fn rule_broken(entity: &Entity) -> Option<ManifestError> {
    let alone = Manifest {
        blobs: vec![BlobRef { hash: [0; 32], len: 1 }],
        blueprints: vec![Blueprint { render: 0, assets: Vec::new() }],
        entities: vec![Entity { blueprint: 0, ..entity.clone() }],
    };
    alone.validate().err()
}

/// The bytes an entity's `params` are carried as: the value written out as JSON with nothing
/// between the tokens, and the members of every object in the order of their names' bytes.
fn params_bytes(value: &Value) -> Vec<u8> {
    let mut bytes = Vec::new();
    write_json(value, &mut bytes);
    bytes
}

fn write_json(value: &Value, bytes: &mut Vec<u8>) {
    match value {
        Value::Array(items) => {
            bytes.push(b'[');
            for (index, item) in items.iter().enumerate() {
                if index > 0 {
                    bytes.push(b',');
                }
                write_json(item, bytes);
            }
            bytes.push(b']');
        }
        Value::Object(members) => {
            // Sorted here, so that the order does not rest on how `serde_json` keeps an object.
            let mut members: Vec<(&String, &Value)> = members.iter().collect();
            members.sort_by(|a, b| a.0.cmp(b.0));
            bytes.push(b'{');
            for (index, (name, member)) in members.into_iter().enumerate() {
                if index > 0 {
                    bytes.push(b',');
                }
                write_scalar(name, bytes);
                bytes.push(b':');
                write_json(member, bytes);
            }
            bytes.push(b'}');
        }
        Value::Null | Value::Bool(_) | Value::Number(_) | Value::String(_) => write_scalar(value, bytes),
    }
}

/// Writes a string, a number, `true`, `false` or `null`, each of which `serde_json` writes one
/// way only.
fn write_scalar(value: &impl serde::Serialize, bytes: &mut Vec<u8>) {
    // Writing one of these to memory cannot fail.
    let _ = serde_json::to_writer(bytes, value);
}

#[cfg(test)]
mod tests;
