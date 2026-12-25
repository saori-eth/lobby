//! The manifest: what a host declares is in its block. See [`Manifest`].

use std::collections::BTreeSet;

use serde::{Deserialize, Serialize};

use crate::{BLOCK_MAX_HEIGHT_M, BLOCK_MAX_SIDE_M, BlobRef, most_height};

/// The first byte of every encoded [`Manifest`]: which form the bytes after it have. A receiver
/// refuses a manifest that starts with any other byte ([`ManifestError::Version`]). A change to
/// what a manifest holds or how it is written takes the next number.
pub const MANIFEST_VERSION: u8 = 1;
/// The largest encoded [`Manifest`], in bytes. A visitor refuses a
/// [`PeerReliable::Scene`](crate::PeerReliable::Scene) that names a longer one without fetching
/// it. A manifest is fetched whole before anything in it can be used, and again whenever
/// anything in it changes, so it stays small.
pub const MAX_MANIFEST_LEN: usize = 128 * 1024;
/// The most blobs a [`Manifest`] lists.
pub const MAX_MANIFEST_BLOBS: usize = 1024;
/// The most files a program has.
pub const MAX_PROGRAM_FILES: usize = 1024;
/// The longest path of a program's file, in bytes of UTF-8. See [`program_path_allowed`].
pub const MAX_PROGRAM_PATH_LEN: usize = 128;
/// The most bytes the blobs of a program have together ([`Manifest::blobs_len`]): four of the
/// largest blob. Up to [`RELEASE`](crate::RELEASE) 1.495 it was one, and a visitor of those
/// refuses a manifest that lists more.
pub const MAX_PROGRAM_LEN: u64 = 64 * 1024 * 1024;

/// What a host declares is in its block: one program, as the files it is made of, the file that
/// is run, and the box it is written for.
///
/// A manifest is itself a blob: its encoding, of at most [`MAX_MANIFEST_LEN`] bytes, named by
/// its hash like any other (see [`BlobRef`]). It never changes. A host that reloads its block
/// makes a new manifest with a new name and points its visitors at it with
/// [`PeerReliable::Scene`](crate::PeerReliable::Scene). What did not change keeps its name in
/// the new manifest, so a visitor fetches only what it does not hold.
///
/// A manifest holds what the block declares and nothing that changes while the block runs. It
/// holds no file names but its program's, whose modules import each other by path: how a host
/// lays out anything else is its own affair.
///
/// # The program
///
/// A program is a set of files, each a path and the blob that holds its bytes, and one of them
/// is the **main** file, the one that is run. What the files are, what running one means and
/// what a program is given is the contract between content and the engine that shows a block.
/// It is not part of this protocol, which only carries the bytes and says which is which. What
/// a block looks like from outside is not part of the manifest either: it is whatever the
/// program draws when it is run.
///
/// # The box
///
/// A manifest declares the box its program is written for ([`Manifest::size`]). So everything a
/// program can depend on is in the manifest and the blobs it lists, and the manifest's name
/// stands for all of it. A host claims a block of exactly that box
/// ([`BlockBounds`](crate::BlockBounds): `size[0]` and `size[2]` are its `size`, `size[1]` is
/// its `height`). Where the block stands is not in the manifest, so a host that moves its block
/// needs no new manifest, and a host that resizes it reloads. A visitor shows nothing of a
/// program while the box its node describes for the block is not the box the manifest declares.
///
/// # Encoding
///
/// A manifest is encoded by [`Manifest::encode`]: one byte, [`MANIFEST_VERSION`], and then the
/// four fields in their order with postcard, like every message. The three sides of `size` are
/// three varints. Each list is a count and then its items. A [`BlobRef`] is its 32 bytes and
/// its length as a varint, and a [`ProgramFile`] is the count of its path's bytes, those bytes,
/// and its blob as a varint. `main` is a varint.
///
/// One manifest has one encoding, and [`Manifest::decode`] accepts no other: a varint written
/// longer than it needs to be is refused. So the same manifest gives the same bytes and the same
/// name on every machine, and a peer that holds a manifest can work out its name again. The
/// order of `blobs` is part of the manifest. The order of `files` is fixed by their paths, so a
/// host that wants the same folder to give the same name on every machine has only to list its
/// blobs in an order that depends on the folder alone, such as that of the first file that
/// names each.
///
/// Here is a manifest to check another implementation against, which the tests of this crate
/// hold too. Its box is 6 m along x, 3 m high and 6 m along z. It lists two blobs: one whose
/// name is 32 bytes of `11` and whose length is 300, and one whose name is 32 bytes of `22` and
/// whose length is 5. It has two files, `lib/a.js` in blob 1 and `main.js` in blob 0, and its
/// main file is file 1. Its encoding is these 93 bytes, in hex:
///
/// ```text
/// 01
/// 06 03 06
/// 02 1111111111111111111111111111111111111111111111111111111111111111 ac02
///    2222222222222222222222222222222222222222222222222222222222222222 05
/// 02 08 6c69622f612e6a73 01
///    07 6d61696e2e6a73 00
/// 01
/// ```
///
/// and its name is `b3feaec49de9aa7161146de902c0b2dbba32a9eb3c1c75380ae5481026a59112`.
///
/// # What a valid manifest is
///
/// [`Manifest::validate`] checks every rule given here, on the fields and on [`ProgramFile`]. A
/// host checks before it publishes ([`Manifest::encode`] does) and every receiver checks before
/// it uses anything ([`Manifest::decode`] does). A manifest that fails is refused whole: a
/// receiver uses no part of it and fetches none of its blobs.
///
/// * The box is one a block can have: no side is 0, `size[0]` and `size[2]` are at most
///   [`BLOCK_MAX_SIDE_M`] and `size[1]` is at most what [`most_height`] gives for them.
/// * It lists at most [`MAX_MANIFEST_BLOBS`] blobs, and has at least one file and at most
///   [`MAX_PROGRAM_FILES`]. Not every list can be at its limit with the longest paths at once:
///   the encoding has its own limit.
/// * Every blob has a length a blob can have ([`BlobRef::len_allowed`]), and no name is listed
///   twice. So the lengths add up to what a visitor is asked to hold ([`Manifest::blobs_len`]),
///   and no name comes with two lengths.
/// * Every file has a path a program's file can have ([`program_path_allowed`]) that comes after
///   the path of the file before it, and names a blob the manifest lists.
/// * Every blob is named by a file, so a visitor fetches nothing the program cannot read. Two
///   files with the same bytes name the same blob.
/// * `main` is a file the manifest has.
/// * The blobs are at most [`MAX_PROGRAM_LEN`] bytes together.
#[derive(Clone, PartialEq, Eq, Debug, Serialize, Deserialize)]
pub struct Manifest {
    /// The box the program is written for: its sides along x, y (up) and z, in whole metres.
    pub size: [u16; 3],
    /// Every blob of the program, each once, in the order the host suggests fetching them.
    /// Files name blobs by their place in this list, counted from 0.
    pub blobs: Vec<BlobRef>,
    /// The program's files, in strictly ascending order of the bytes of their paths, so no two
    /// files share a path.
    pub files: Vec<ProgramFile>,
    /// The file that is run, as its place in [`Manifest::files`], counted from 0.
    pub main: u16,
}

/// One file of a program: what the program's other files call it, and the blob that holds its
/// bytes.
#[derive(Clone, PartialEq, Eq, Debug, Serialize, Deserialize)]
pub struct ProgramFile {
    /// The file's path within the program, with `/` between its parts. It is one
    /// [`program_path_allowed`] accepts.
    pub path: String,
    /// The blob that holds the file's bytes, as its place in [`Manifest::blobs`]. It is a place
    /// the list has.
    pub blob: u16,
}

/// Whether a file of a program may have this path.
///
/// A path names a file inside the program's folder and nothing else, in one way only, so that
/// two paths that differ are two files on every machine:
///
/// * it is 1 to [`MAX_PROGRAM_PATH_LEN`] bytes of UTF-8;
/// * its parts are separated by `/`, and none of them is empty, `.` or `..`. So it does not
///   start or end with `/` and has no `//`;
/// * it holds no `\`, no `:` and no control character (U+0000 to U+001F and U+007F to U+009F).
///
/// Upper and lower case are different letters, and no other rewriting is done: the bytes of a
/// path are its name.
pub fn program_path_allowed(path: &str) -> bool {
    !path.is_empty()
        && path.len() <= MAX_PROGRAM_PATH_LEN
        && !path.contains(['\\', ':'])
        && !path.contains(char::is_control)
        && path.split('/').all(|part| !matches!(part, "" | "." | ".."))
}

/// Why a [`Manifest`] is refused. Where an item is named, it is by its place in its list,
/// counted from 0.
#[derive(Debug, Clone, Copy, PartialEq, Eq, thiserror::Error)]
pub enum ManifestError {
    /// The encoding is longer than [`MAX_MANIFEST_LEN`].
    #[error("the manifest is {len} bytes, over the limit of {limit}")]
    TooLong {
        /// The encoding's length.
        len: usize,
        /// The limit.
        limit: usize,
    },
    /// The bytes are not an encoding of a manifest, or bytes were left over.
    #[error("the bytes are not a manifest")]
    Malformed,
    /// The first byte is not [`MANIFEST_VERSION`].
    #[error("the manifest is of version {found}, and this is version {MANIFEST_VERSION}")]
    Version {
        /// The byte found.
        found: u8,
    },
    /// The bytes decode to a valid manifest but are not the encoding [`Manifest::encode`] gives
    /// it.
    #[error("the manifest is not encoded the one way a manifest is")]
    NotCanonical,
    /// A side of the box is 0, or the box is larger than a block can be.
    #[error(
        "the box has a side of 0 or is larger than a block can be, \
         {BLOCK_MAX_SIDE_M} by {BLOCK_MAX_HEIGHT_M} by {BLOCK_MAX_SIDE_M} m, or too tall for how wide it is"
    )]
    Size,
    /// There are more than [`MAX_MANIFEST_BLOBS`] blobs.
    #[error("a manifest lists at most {MAX_MANIFEST_BLOBS} blobs")]
    TooManyBlobs,
    /// There is no file, or there are more than [`MAX_PROGRAM_FILES`].
    #[error("a program has at least 1 file and at most {MAX_PROGRAM_FILES}")]
    FileCount,
    /// A blob's length is 0 or more than [`MAX_BLOB_LEN`](crate::MAX_BLOB_LEN).
    #[error("blob {blob} has a length no blob can have")]
    BlobLen {
        /// The blob.
        blob: usize,
    },
    /// A blob has the name of a blob listed before it.
    #[error("blob {blob} is listed twice")]
    DuplicateBlob {
        /// The later of the two.
        blob: usize,
    },
    /// A file's path is not one [`program_path_allowed`] accepts.
    #[error("file {file} has a path no file of a program can have")]
    FilePath {
        /// The file.
        file: usize,
    },
    /// A file's path does not come after the path of the file before it, in the order of their
    /// bytes.
    #[error("file {file} has a path that does not come after the path of the file before it")]
    FileOrder {
        /// The later of the two.
        file: usize,
    },
    /// A file's `blob` is not a place in the list of blobs.
    #[error("file {file} names a blob the manifest does not list")]
    NoSuchBlob {
        /// The file.
        file: usize,
    },
    /// No file names a blob.
    #[error("blob {blob} is named by no file")]
    BlobUnused {
        /// The blob.
        blob: usize,
    },
    /// `main` is not a place in the list of files.
    #[error("the main file is not a file the manifest has")]
    NoMain,
    /// The blobs are more than [`MAX_PROGRAM_LEN`] bytes together.
    #[error("the program is {len} bytes, over the limit of {MAX_PROGRAM_LEN}")]
    ProgramTooLong {
        /// What [`Manifest::blobs_len`] gives.
        len: u64,
    },
}

impl Manifest {
    /// A valid manifest that lists these blobs and says as little else as a manifest can, for
    /// simulators and tests that care about the blobs alone: one file for each blob, in the
    /// order of the blobs and named by its place as four digits (`0000`, `0001` and so on), the
    /// first of them the main file, and a box of one metre a side.
    ///
    /// It is valid if the blobs are ones a manifest may list: at least one and at most
    /// [`MAX_MANIFEST_BLOBS`], each of a length a blob can have and none twice, and at most
    /// [`MAX_PROGRAM_LEN`] bytes together.
    pub fn numbered(blobs: Vec<BlobRef>) -> Self {
        let files = (0..blobs.len())
            .map(|place| ProgramFile { path: format!("{place:04}"), blob: u16::try_from(place).unwrap_or(u16::MAX) })
            .collect();
        Self { size: [1, 1, 1], blobs, files, main: 0 }
    }

    /// The path of the main file. A manifest that is not valid may have no such file, and then
    /// this is the empty path, which no file has.
    pub fn main_path(&self) -> &str {
        self.files.get(usize::from(self.main)).map_or("", |file| file.path.as_str())
    }

    /// Checks every rule on [`Manifest`] but the length of the encoding, and gives the first
    /// that is broken, in this order:
    ///
    /// 1. the box ([`ManifestError::Size`]);
    /// 2. the counts, of the blobs ([`ManifestError::TooManyBlobs`]) and then of the files
    ///    ([`ManifestError::FileCount`]);
    /// 3. the blobs in the order they are listed, and for each its length
    ///    ([`ManifestError::BlobLen`]) and then its name ([`ManifestError::DuplicateBlob`]);
    /// 4. the files in the order they are listed, and for each its path
    ///    ([`ManifestError::FilePath`]), its place after the file before it
    ///    ([`ManifestError::FileOrder`]) and then its blob ([`ManifestError::NoSuchBlob`]);
    /// 5. that every blob is named by a file ([`ManifestError::BlobUnused`], for the first that
    ///    is not);
    /// 6. the main file ([`ManifestError::NoMain`]) and then the length of the program
    ///    ([`ManifestError::ProgramTooLong`]).
    pub fn validate(&self) -> Result<(), ManifestError> {
        let [x, y, z] = self.size;
        if x == 0 || y == 0 || z == 0 || x > BLOCK_MAX_SIDE_M || y > most_height([x, z]) || z > BLOCK_MAX_SIDE_M {
            return Err(ManifestError::Size);
        }
        if self.blobs.len() > MAX_MANIFEST_BLOBS {
            return Err(ManifestError::TooManyBlobs);
        }
        if self.files.is_empty() || self.files.len() > MAX_PROGRAM_FILES {
            return Err(ManifestError::FileCount);
        }

        let mut names = BTreeSet::new();
        for (blob, reference) in self.blobs.iter().enumerate() {
            if !reference.len_allowed() {
                return Err(ManifestError::BlobLen { blob });
            }
            if !names.insert(reference.hash) {
                return Err(ManifestError::DuplicateBlob { blob });
            }
        }

        let mut used = vec![false; self.blobs.len()];
        let mut before: Option<&str> = None;
        for (file, entry) in self.files.iter().enumerate() {
            if !program_path_allowed(&entry.path) {
                return Err(ManifestError::FilePath { file });
            }
            // The order of `str` is the order of its bytes.
            if before.is_some_and(|before| entry.path.as_str() <= before) {
                return Err(ManifestError::FileOrder { file });
            }
            before = Some(&entry.path);
            match used.get_mut(usize::from(entry.blob)) {
                Some(used) => *used = true,
                None => return Err(ManifestError::NoSuchBlob { file }),
            }
        }
        if let Some(blob) = used.iter().position(|used| !used) {
            return Err(ManifestError::BlobUnused { blob });
        }

        if usize::from(self.main) >= self.files.len() {
            return Err(ManifestError::NoMain);
        }
        let len = self.blobs_len();
        if len > MAX_PROGRAM_LEN {
            return Err(ManifestError::ProgramTooLong { len });
        }
        Ok(())
    }

    /// The manifest's encoding: the bytes of the blob it is. It refuses a manifest that is not
    /// valid, and one whose encoding is longer than [`MAX_MANIFEST_LEN`], so a host never
    /// publishes what its visitors would refuse.
    pub fn encode(&self) -> Result<Vec<u8>, ManifestError> {
        self.validate()?;
        let bytes = self.written();
        if bytes.len() > MAX_MANIFEST_LEN {
            return Err(ManifestError::TooLong { len: bytes.len(), limit: MAX_MANIFEST_LEN });
        }
        Ok(bytes)
    }

    /// The manifest that the bytes of a blob are. It refuses bytes that are too long, that are
    /// none at all, that do not start with [`MANIFEST_VERSION`], that are not an encoding after
    /// that byte or are followed by more, that are a manifest which is not valid, and that are
    /// not the one encoding of their manifest, in that order.
    pub fn decode(bytes: &[u8]) -> Result<Self, ManifestError> {
        if bytes.len() > MAX_MANIFEST_LEN {
            return Err(ManifestError::TooLong { len: bytes.len(), limit: MAX_MANIFEST_LEN });
        }
        let (version, fields) = bytes.split_first().ok_or(ManifestError::Malformed)?;
        if *version != MANIFEST_VERSION {
            return Err(ManifestError::Version { found: *version });
        }
        let manifest = match postcard::take_from_bytes::<Self>(fields) {
            Ok((manifest, [])) => manifest,
            _ => return Err(ManifestError::Malformed),
        };
        manifest.validate()?;
        if manifest.written() != bytes {
            return Err(ManifestError::NotCanonical);
        }
        Ok(manifest)
    }

    /// The version byte and the fields after it, whether or not the manifest is valid.
    fn written(&self) -> Vec<u8> {
        postcard::to_extend(self, vec![MANIFEST_VERSION]).expect("a manifest always encodes")
    }

    /// The lengths of all the blobs the manifest lists, added up: the bytes of the program, and
    /// what a visitor that takes the whole block ends up holding, besides the manifest itself. A
    /// visitor compares it with what it is willing to hold for one block before it fetches any
    /// of them.
    pub fn blobs_len(&self) -> u64 {
        self.blobs.iter().map(|blob| u64::from(blob.len)).sum()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::MAX_BLOB_LEN;

    fn blob(name: u16, len: u32) -> BlobRef {
        let mut hash = [0u8; 32];
        hash[..2].copy_from_slice(&name.to_le_bytes());
        BlobRef { hash, len }
    }

    fn file(path: &str, blob: u16) -> ProgramFile {
        ProgramFile { path: path.to_owned(), blob }
    }

    /// A small valid manifest: two blobs, and three files, two of which have the same bytes.
    fn manifest() -> Manifest {
        Manifest {
            size: [19, 22, 24],
            blobs: vec![blob(1, 5000), blob(2, 70_000)],
            files: vec![file("lib/kit.js", 1), file("main.js", 0), file("scene.js", 1)],
            main: 1,
        }
    }

    fn hex(bytes: &[u8]) -> String {
        bytes.iter().map(|byte| format!("{byte:02x}")).collect()
    }

    #[test]
    fn a_manifest_survives_encoding_and_the_same_manifest_gives_the_same_bytes() {
        let bytes = manifest().encode().unwrap();
        assert_eq!(bytes[0], MANIFEST_VERSION);
        assert_eq!(Manifest::decode(&bytes), Ok(manifest()));
        // Built again from nothing, and decoded and encoded again: the same bytes each time.
        assert_eq!(manifest().encode().unwrap(), bytes);
        assert_eq!(Manifest::decode(&bytes).unwrap().encode().unwrap(), bytes);
        assert_eq!(manifest().blobs_len(), 75_000);
        assert_eq!(manifest().main_path(), "main.js");
    }

    #[test]
    fn a_fixed_manifest_has_fixed_bytes_and_a_fixed_name() {
        let manifest = Manifest {
            size: [6, 3, 6],
            blobs: vec![BlobRef { hash: [0x11; 32], len: 300 }, BlobRef { hash: [0x22; 32], len: 5 }],
            files: vec![file("lib/a.js", 1), file("main.js", 0)],
            main: 1,
        };
        let bytes = manifest.encode().unwrap();
        let expected = [
            // The version, and the three sides of the box.
            "01",
            "060306",
            // Two blobs: each its name, then its length as a varint (300 and 5).
            "02",
            "1111111111111111111111111111111111111111111111111111111111111111",
            "ac02",
            "2222222222222222222222222222222222222222222222222222222222222222",
            "05",
            // Two files: each the count of its path's bytes, the path, and its blob.
            "02",
            "08",
            "6c69622f612e6a73",
            "01",
            "07",
            "6d61696e2e6a73",
            "00",
            // The main file is file 1.
            "01",
        ]
        .concat();
        assert_eq!(hex(&bytes), expected);
        let name = BlobRef::of(&bytes).unwrap();
        assert_eq!(name.len, 93);
        assert_eq!(hex(&name.hash), FIXED_MANIFEST_NAME);
    }

    const FIXED_MANIFEST_NAME: &str = "b3feaec49de9aa7161146de902c0b2dbba32a9eb3c1c75380ae5481026a59112";

    #[test]
    fn decoding_refuses_bytes_that_are_not_the_one_encoding_of_their_manifest() {
        let bytes = manifest().encode().unwrap();
        // The first side of the box, written as a varint of two bytes where one does.
        assert_eq!(bytes[..2], [MANIFEST_VERSION, 19]);
        let mut longer = bytes.clone();
        longer.splice(1..2, [0x80 | 19, 0x00]);
        assert_eq!(Manifest::decode(&longer), Err(ManifestError::NotCanonical));
        // The same at the end: the main file.
        let mut longer = bytes.clone();
        assert_eq!(longer.pop(), Some(1));
        longer.extend([0x81, 0x00]);
        assert_eq!(Manifest::decode(&longer), Err(ManifestError::NotCanonical));

        let mut trailing = bytes.clone();
        trailing.push(0);
        assert_eq!(Manifest::decode(&trailing), Err(ManifestError::Malformed));
        assert_eq!(Manifest::decode(&bytes[..bytes.len() - 1]), Err(ManifestError::Malformed));
        assert_eq!(Manifest::decode(&[]), Err(ManifestError::Malformed));
        assert_eq!(Manifest::decode(&[MANIFEST_VERSION]), Err(ManifestError::Malformed));
        let mut noise = vec![0xff; 64];
        noise[0] = MANIFEST_VERSION;
        assert_eq!(Manifest::decode(&noise), Err(ManifestError::Malformed));
        // A path that is not UTF-8 is no manifest.
        let at = bytes.windows(7).position(|window| window == b"main.js").unwrap();
        let mut not_text = bytes.clone();
        not_text[at] = 0xff;
        assert_eq!(Manifest::decode(&not_text), Err(ManifestError::Malformed));
    }

    #[test]
    fn a_manifest_of_another_version_is_refused_by_its_first_byte() {
        let bytes = manifest().encode().unwrap();
        for found in [0, 2, 0x7f, 0xff] {
            let mut other = bytes.clone();
            other[0] = found;
            assert_eq!(Manifest::decode(&other), Err(ManifestError::Version { found }));
            // Whatever follows the byte: nothing after it is read.
            assert_eq!(Manifest::decode(&[found]), Err(ManifestError::Version { found }));
            assert_eq!(Manifest::decode(&[found, 0xff, 0xff]), Err(ManifestError::Version { found }));
        }
        // What was a manifest before there was a version byte, with nothing in any of its three
        // lists, was three counts of zero.
        assert_eq!(Manifest::decode(&[0, 0, 0]), Err(ManifestError::Version { found: 0 }));
        assert_eq!(
            ManifestError::Version { found: 0 }.to_string(),
            "the manifest is of version 0, and this is version 1"
        );
    }

    /// What both `encode` and `decode` say of a manifest: every receiver refuses what a host
    /// cannot publish, for the same reason.
    fn refused(manifest: &Manifest) -> ManifestError {
        let error = manifest.validate().unwrap_err();
        assert_eq!(manifest.encode(), Err(error));
        let bytes = manifest.written();
        if bytes.len() <= MAX_MANIFEST_LEN {
            assert_eq!(Manifest::decode(&bytes), Err(error));
        }
        error
    }

    #[test]
    fn the_box_is_one_a_block_can_have() {
        assert_eq!((BLOCK_MAX_SIDE_M, BLOCK_MAX_HEIGHT_M), (232, 500));
        for size in [[1, 1, 1], [232, 500, 232], [232, 1, 1], [1, 64, 1], [1, 1, 232], [20, 200, 7], [7, 200, 20]] {
            assert_eq!(Manifest { size, ..manifest() }.validate(), Ok(()), "{size:?}");
        }
        for size in [
            [0, 3, 4],
            [4, 0, 4],
            [4, 3, 0],
            [0, 0, 0],
            [233, 3, 4],
            [4, 65, 4],
            [20, 201, 7],
            [232, 501, 232],
            [4, 3, 233],
            [4, 233, 233],
        ] {
            assert_eq!(refused(&Manifest { size, ..manifest() }), ManifestError::Size, "{size:?}");
        }
        assert_eq!(refused(&Manifest { size: [u16::MAX; 3], ..manifest() }), ManifestError::Size);
    }

    #[test]
    fn each_list_has_its_limit() {
        // The most blobs, each named by a file.
        let blobs: Vec<BlobRef> = (0..MAX_MANIFEST_BLOBS as u16).map(|name| blob(name, 64 * 1024)).collect();
        let mut most = Manifest::numbered(blobs);
        assert_eq!((most.blobs.len(), most.files.len()), (1024, 1024));
        assert_eq!(most.blobs_len(), MAX_PROGRAM_LEN);
        assert_eq!(Manifest::decode(&most.encode().unwrap()), Ok(most.clone()));
        most.blobs.push(blob(MAX_MANIFEST_BLOBS as u16, 1));
        assert_eq!(refused(&most), ManifestError::TooManyBlobs);

        // The most files, and one more. All of them may be the same bytes.
        let mut most = manifest();
        most.files = (0..MAX_PROGRAM_FILES).map(|place| file(&format!("{place:04}"), (place % 2) as u16)).collect();
        assert_eq!(Manifest::decode(&most.encode().unwrap()), Ok(most.clone()));
        most.files.push(file("9999", 0));
        assert_eq!(refused(&most), ManifestError::FileCount);
        // And a program has a file.
        assert_eq!(refused(&Manifest { blobs: vec![], files: vec![], ..manifest() }), ManifestError::FileCount);
        assert_eq!(refused(&Manifest { files: vec![], ..manifest() }), ManifestError::FileCount);
        assert_eq!(ManifestError::FileCount.to_string(), "a program has at least 1 file and at most 1024");
    }

    #[test]
    fn a_manifest_over_the_limit_on_its_encoding_is_refused_by_host_and_visitor() {
        // Every file with a path of the longest kind: far fewer of them fit than a program may have.
        let long = |place: usize| file(&format!("{place:0width$}", width = MAX_PROGRAM_PATH_LEN), 0);
        let mut most = Manifest {
            blobs: vec![blob(1, 5)],
            files: (0..MAX_PROGRAM_FILES).map(long).collect(),
            main: 0,
            size: [1; 3],
        };
        assert_eq!(most.validate(), Ok(()));
        let bytes = most.written();
        let error = ManifestError::TooLong { len: bytes.len(), limit: MAX_MANIFEST_LEN };
        assert!(bytes.len() > MAX_MANIFEST_LEN);
        assert_eq!(most.encode(), Err(error));
        assert_eq!(Manifest::decode(&bytes), Err(error));

        // Files are taken away until it fits, and one is put back with a path that makes it end
        // exactly at the limit. That one is taken, and one byte more is not.
        while most.written().len() > MAX_MANIFEST_LEN {
            most.files.pop();
        }
        let fits = (1..=MAX_PROGRAM_PATH_LEN).find(|len| {
            most.files.push(file(&"z".repeat(*len), 0));
            let exact = most.written().len() == MAX_MANIFEST_LEN;
            if !exact {
                most.files.pop();
            }
            exact
        });
        assert!(fits.is_some_and(|len| len < MAX_PROGRAM_PATH_LEN));
        let bytes = most.encode().unwrap();
        assert_eq!(bytes.len(), MAX_MANIFEST_LEN);
        assert_eq!(Manifest::decode(&bytes), Ok(most.clone()));
        most.files.last_mut().unwrap().path.push('z');
        let error = ManifestError::TooLong { len: MAX_MANIFEST_LEN + 1, limit: MAX_MANIFEST_LEN };
        assert_eq!(most.encode(), Err(error));
        assert_eq!(Manifest::decode(&most.written()), Err(error));
    }

    #[test]
    fn every_blob_has_a_length_a_blob_can_have_and_is_listed_once() {
        let mut bad = manifest();
        bad.blobs[1].len = 0;
        assert_eq!(refused(&bad), ManifestError::BlobLen { blob: 1 });
        bad.blobs[1].len = MAX_BLOB_LEN + 1;
        assert_eq!(refused(&bad), ManifestError::BlobLen { blob: 1 });
        bad.blobs[1].len = 70_000;
        assert_eq!(bad.validate(), Ok(()));

        // The same name twice, whether or not with the same length.
        let mut bad = manifest();
        bad.blobs.push(bad.blobs[0]);
        assert_eq!(refused(&bad), ManifestError::DuplicateBlob { blob: 2 });
        bad.blobs[2].len += 1;
        assert_eq!(refused(&bad), ManifestError::DuplicateBlob { blob: 2 });
    }

    #[test]
    fn a_path_names_a_file_inside_the_program_in_one_way() {
        let longest = "a".repeat(MAX_PROGRAM_PATH_LEN);
        // Two bytes each, so 64 of them are the longest path and 65 are too long.
        let accents = "é".repeat(MAX_PROGRAM_PATH_LEN / 2);
        for good in ["main.js", "a", "lib/kit.js", "a/b/c/d.json", "..a", "a..", "a.b/.c", "...", "æ/ø.js", " ", "a b"]
        {
            assert!(program_path_allowed(good), "{good:?}");
        }
        assert!(program_path_allowed(&longest) && program_path_allowed(&accents));
        for bad in [
            "", "/", ".", "..", "/a", "a/", "a//b", "./a", "a/.", "a/./b", "../a", "a/..", "a/../b", "a\\b", "c:a",
            "a:b", "a\nb", "\ta", "a\0", "a\u{7f}", "a\u{85}b", "a\u{9f}",
        ] {
            assert!(!program_path_allowed(bad), "{bad:?}");
        }
        assert!(!program_path_allowed(&format!("{longest}a")) && !program_path_allowed(&format!("{accents}é")));

        // The manifest holds every file to it, and names the file.
        for bad in ["../main.js", "lib//kit.js", "", "C:\\main.js"] {
            let mut manifest = manifest();
            manifest.files[1].path = bad.to_owned();
            assert_eq!(refused(&manifest), ManifestError::FilePath { file: 1 }, "{bad:?}");
        }
    }

    #[test]
    fn the_files_stand_in_the_order_of_their_paths_bytes_so_none_is_there_twice() {
        let ordered = |paths: &[&str]| {
            let files = paths.iter().map(|path| file(path, 0)).collect();
            Manifest { blobs: vec![blob(1, 5)], files, main: 0, size: [1; 3] }
        };
        // Upper case comes before lower case, a part before the same part with more after it, and
        // every letter of one byte before every letter of two.
        assert_eq!(ordered(&["B.js", "a", "a.js", "a/b", "a0", "ab", "z", "é"]).validate(), Ok(()));
        assert_eq!(refused(&ordered(&["b.js", "a.js"])), ManifestError::FileOrder { file: 1 });
        assert_eq!(refused(&ordered(&["a.js", "a.js"])), ManifestError::FileOrder { file: 1 });
        assert_eq!(refused(&ordered(&["a.js", "b.js", "B.js"])), ManifestError::FileOrder { file: 2 });
        assert_eq!(refused(&ordered(&["é", "z"])), ManifestError::FileOrder { file: 1 });
    }

    #[test]
    fn a_file_names_a_blob_the_manifest_lists_and_every_blob_is_named() {
        let mut bad = manifest();
        bad.files[2].blob = 2;
        assert_eq!(refused(&bad), ManifestError::NoSuchBlob { file: 2 });
        bad.files[2].blob = u16::MAX;
        assert_eq!(refused(&bad), ManifestError::NoSuchBlob { file: 2 });
        // With no blobs there is nothing a file could name.
        assert_eq!(refused(&Manifest { blobs: vec![], ..manifest() }), ManifestError::NoSuchBlob { file: 0 });

        let mut bad = manifest();
        bad.blobs.push(blob(3, 9));
        assert_eq!(refused(&bad), ManifestError::BlobUnused { blob: 2 });
        assert_eq!(ManifestError::BlobUnused { blob: 2 }.to_string(), "blob 2 is named by no file");
        bad.files.push(file("z.bin", 2));
        assert_eq!(bad.validate(), Ok(()));
        // The first blob no file names is the one reported.
        let mut bad = manifest();
        bad.files = vec![file("main.js", 1)];
        bad.blobs.push(blob(3, 9));
        bad.main = 0;
        assert_eq!(refused(&bad), ManifestError::BlobUnused { blob: 0 });
    }

    #[test]
    fn the_main_file_is_a_file_of_the_program() {
        for main in [0, 1, 2] {
            let manifest = Manifest { main, ..manifest() };
            assert_eq!(manifest.validate(), Ok(()));
            assert_eq!(manifest.main_path(), manifest.files[usize::from(main)].path);
        }
        for main in [3, u16::MAX] {
            let manifest = Manifest { main, ..manifest() };
            assert_eq!(refused(&manifest), ManifestError::NoMain);
            assert_eq!(manifest.main_path(), "");
        }
    }

    #[test]
    fn a_program_is_at_most_sixty_four_mebibytes_of_blobs() {
        assert_eq!(MAX_PROGRAM_LEN, 4 * u64::from(MAX_BLOB_LEN));
        let largest = || (1..=4).map(|name| blob(name, MAX_BLOB_LEN));
        assert_eq!(Manifest::numbered(largest().collect()).validate(), Ok(()));
        let over = Manifest::numbered(largest().chain([blob(5, 1)]).collect());
        assert_eq!(refused(&over), ManifestError::ProgramTooLong { len: MAX_PROGRAM_LEN + 1 });
        assert_eq!(
            ManifestError::ProgramTooLong { len: MAX_PROGRAM_LEN + 1 }.to_string(),
            "the program is 67108865 bytes, over the limit of 67108864"
        );
        // A file that is there twice is counted once: the bytes are fetched once.
        let mut twice = Manifest::numbered(largest().collect());
        twice.files.push(file("copy", 0));
        assert_eq!(twice.validate(), Ok(()));
    }

    #[test]
    fn a_numbered_manifest_is_valid_for_any_blobs_a_manifest_may_list() {
        let blobs = vec![blob(7, 10), blob(3, 20), blob(9, 30)];
        let manifest = Manifest::numbered(blobs.clone());
        assert_eq!(manifest.validate(), Ok(()));
        assert_eq!(manifest.blobs, blobs);
        assert_eq!(manifest.size, [1, 1, 1]);
        assert_eq!(manifest.files, [file("0000", 0), file("0001", 1), file("0002", 2)]);
        assert_eq!(manifest.main_path(), "0000");
        assert_eq!(Manifest::decode(&manifest.encode().unwrap()), Ok(manifest));
        // No blobs make no program, and blobs no manifest may list make no manifest.
        assert_eq!(refused(&Manifest::numbered(vec![])), ManifestError::FileCount);
        assert_eq!(refused(&Manifest::numbered(vec![blob(1, 0)])), ManifestError::BlobLen { blob: 0 });
        assert_eq!(
            refused(&Manifest::numbered(vec![blob(1, 5), blob(1, 5)])),
            ManifestError::DuplicateBlob { blob: 1 }
        );
    }

    #[test]
    fn the_first_broken_rule_is_the_one_reported() {
        // Everything wrong at once, and then one fault put right after the other.
        let mut bad = Manifest {
            size: [0, 3, 4],
            blobs: (0..=MAX_MANIFEST_BLOBS as u16).map(|name| blob(name, MAX_BLOB_LEN)).collect(),
            files: vec![],
            main: 7,
        };
        assert_eq!(refused(&bad), ManifestError::Size);
        bad.size = [4, 3, 4];
        assert_eq!(refused(&bad), ManifestError::TooManyBlobs);
        bad.blobs.truncate(3);
        assert_eq!(refused(&bad), ManifestError::FileCount);
        bad.files = vec![file("b", 9), file("a/../c", 9), file("a", 0)];
        bad.blobs[1] = BlobRef { hash: bad.blobs[0].hash, len: 0 };
        assert_eq!(refused(&bad), ManifestError::BlobLen { blob: 1 });
        bad.blobs[1].len = 5;
        assert_eq!(refused(&bad), ManifestError::DuplicateBlob { blob: 1 });
        bad.blobs[1] = blob(1, MAX_BLOB_LEN);
        // An earlier file's fault comes before a later one's, and of one file its path, then its
        // place, then its blob.
        assert_eq!(refused(&bad), ManifestError::NoSuchBlob { file: 0 });
        bad.files[0].blob = 0;
        assert_eq!(refused(&bad), ManifestError::FilePath { file: 1 });
        bad.files[1].path = "a".to_owned();
        assert_eq!(refused(&bad), ManifestError::FileOrder { file: 1 });
        bad.files[1].path = "c".to_owned();
        assert_eq!(refused(&bad), ManifestError::NoSuchBlob { file: 1 });
        bad.files[1].blob = 1;
        assert_eq!(refused(&bad), ManifestError::FileOrder { file: 2 });
        bad.files[2].path = "d".to_owned();
        assert_eq!(refused(&bad), ManifestError::BlobUnused { blob: 2 });
        bad.files[2].blob = 2;
        assert_eq!(refused(&bad), ManifestError::NoMain);
        bad.main = 2;
        bad.blobs.extend([blob(3, MAX_BLOB_LEN), blob(4, 1)]);
        bad.files.extend([file("e", 3), file("f", 4)]);
        assert_eq!(refused(&bad), ManifestError::ProgramTooLong { len: MAX_PROGRAM_LEN + 1 });
        bad.blobs.iter_mut().for_each(|blob| blob.len = 9);
        assert_eq!(bad.validate(), Ok(()));
    }
}
