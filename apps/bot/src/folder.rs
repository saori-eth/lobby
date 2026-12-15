//! A block folder read from the file system.
//!
//! What a folder is, what its scene file says and how its files become the manifest a host
//! publishes is the business of `mv-folder`, and everything of that crate is handed on here under
//! the names it has there: [`load`] turns files into a [`Scene`], and its docs are the rules.
//! This module is the part that opens files: [`load_dir`] reads a folder that lies on disk and
//! hands its files to [`load`].
//!
//! # Which files are opened
//!
//! Only the scene file and the files it names are read. Every file read is a plain file that lies
//! in the folder itself. A symbolic link is not followed, whether it stands for a file or for a
//! folder on the way to one, and whether it points out of the folder or not: a folder made by
//! somebody else could otherwise have its host serve any file the host can read. A pipe, a socket
//! or a device is not opened, because opening one can wait for ever. Each is an error that names
//! the file. The check is made just before the file is opened, so it holds for a folder as it
//! lies there, and not against somebody who changes the folder while it is read: whoever can do
//! that is the host.
//!
//! No file is read beyond the limit for its kind, [`MAX_SCENE_FILE_LEN`] for the scene file and
//! [`MAX_BLOB_LEN`] for every other.
//!
//! # Loading is not the whole check
//!
//! A folder that loads holds files that can be named and sent. Whether its modules build is
//! another question, which [`validate`](crate::validate) answers by running them, and a host asks
//! both before it serves a folder.

use std::fs::Metadata;
use std::io::{self, Read};
use std::path::Path;
use std::time::SystemTime;

pub use mv_folder::*;
use mv_proto::MAX_BLOB_LEN;

/// What a file of a folder looked like: when it was last written and how long it is. `None` if
/// it is not there, cannot be looked at, or is not a file that is read (see [`plain_file`]).
///
/// A file that looks the same before and after it was read was not written in between, as far
/// as the file system tells: a writer that leaves both the time and the length as they were is
/// not seen.
pub(crate) type Look = Option<(SystemTime, u64)>;

/// Reads a folder from the file system. See the module docs for which files are opened, and
/// `mv-folder` for what a folder is.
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
        Err(unusable) => unusable_scene_file(unusable),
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
/// `file` is a path that a scene file may name, as [`load`] hands it over, or [`SCENE_FILE`].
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

#[cfg(test)]
mod tests;
