//! Lists of blocks: how a page knows of the blocks far away, farther than a node tells it of on a connection.
//!
//! A [`BlockList`] says for every block a node holds in one [`SkylineTile`], a square of 1024 m, where it stands, how
//! large it is and what it looks like: the name and length of its drawing (*Exterior drawings as files*, `exteriors.rs`),
//! which is fetched by that name, or its first solids where the node has no drawing of it. A list is itself one of the
//! blobs of the node ([`blob`](crate::blob)), so a cache keeps it for good and a page fetches it once: a list that changes
//! has another name.
//!
//! Which lists there are now is in a [`ListIndex`], one for each square of 16 × 16 tiles ([`ListRegion`]), and that is the
//! only thing here a page asks for again and again.
//!
//! # The endpoint
//!
//! A node of [`EXTERIORS_VERSION`](crate::EXTERIORS_VERSION) answers `GET /blocks/<x>/<z>.bin` on the address its
//! WebSocket listens on, and so does the cache in front of it, if it has one: `<x>` and `<z>` are the region's numbers in
//! decimal, written in the one way [`ListRegion::path`] has. The answer is:
//!
//! * `200` with the index as the body ([`ListIndex::encode`]), `Content-Type: application/octet-stream`,
//!   `X-Content-Type-Options: nosniff` and `Cache-Control: public, max-age=30` ([`LIST_INDEX_KEPT_S`]). A region with
//!   nothing in it has an index with no lists.
//! * `404` for every other path that begins with `/blocks`, and `503` when the node has sent as much as it may for now:
//!   both with `Cache-Control: no-store`.
//!
//! Every answer has `Access-Control-Allow-Origin: *`. What the node sends of indexes and lists counts with the drawings.
//!
//! # How old a list may be
//!
//! A node makes the list of a tile anew [`LIST_EVERY_MS`] after the last one at the soonest, and goes on giving out the
//! one before for [`LIST_KEPT_MS`], for whoever has it from an index a cache has kept. An index says when it was made, so
//! that a cache which keeps it for far longer than it was told to is found out: what is more than [`LIST_STALE_MS`] old is
//! not believed from a cache. A node's own word is taken whatever its clock says.
//!
//! # Who is believed
//!
//! What a list says is the node's word, and counts as its previews do: the first node of a district
//! ([`World::district_nodes`](crate::World::district_nodes)) is believed about it, and the second where the first cannot
//! be asked. A cache could alter an index, whose name nobody knows; whoever runs the node has chosen it.

use serde::{Deserialize, Serialize};

use crate::skyline::tile_numbers;
use crate::{BlobRef, BlockBounds, Facade, SkylineTile};

/// The most bytes a [`BlockList`] has: some 6,000 blocks in a square kilometre. What does not fit is left out.
pub const MAX_LIST_LEN: u32 = 256 * 1024;
/// The most bytes a [`ListIndex`] has.
pub const MAX_LIST_INDEX_LEN: u32 = 16 * 1024;
/// For how long a cache may keep an index, in seconds.
pub const LIST_INDEX_KEPT_S: u32 = 30;
/// The least time between two lists of one tile, in milliseconds.
pub const LIST_EVERY_MS: u64 = 10_000;
/// For how long a node gives out a list after another has taken its place, in milliseconds.
pub const LIST_KEPT_MS: u64 = 120_000;
/// How far the time in an index that comes from a cache may be from now, in milliseconds.
pub const LIST_STALE_MS: u64 = 300_000;

/// What a list says of how a block looks.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum Look {
    /// Its first solids, one to six, as [`FacadeDelta::Set`](crate::FacadeDelta::Set) has them: the node has no drawing
    /// of it.
    Solids(Vec<u8>),
    /// The name and the length of its drawing.
    Drawing([u8; 32], u32),
}

impl Look {
    fn is_valid(&self) -> bool {
        match self {
            Self::Solids(parts) => !parts.is_empty() && parts.len() <= Facade::FAR_BYTES && Facade::valid_parts(parts),
            Self::Drawing(_, len) => *len > 0,
        }
    }
}

/// One block of a list.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ListedBlock {
    /// Where it stands.
    pub bounds: BlockBounds,
    /// What it looks like.
    pub look: Look,
}

/// The blocks of one tile. On the wire it is one postcard record after another, each of a block's corner counted from the
/// tile's, its size, its height and its [`Look`]. They come in ascending order of the corner, x before z, and no corner
/// comes twice: so nodes that hold the same blocks make the same list, and whoever has it from one needs it from no other.
#[derive(Clone, Copy, Debug)]
pub struct BlockList;

/// A block on the wire.
type Record = (u16, u16, [u16; 2], u16, Look);

impl BlockList {
    /// The list of these blocks of `tile`, which come in the order of their corners. One that is not of the tile, or for
    /// which there is no room, is left out.
    pub fn encode(tile: SkylineTile, blocks: impl IntoIterator<Item = ListedBlock>) -> Vec<u8> {
        let [west, north] = tile.corner();
        let mut bytes = Vec::new();
        for ListedBlock { bounds, look } in blocks {
            let from = |at: i32, edge: i64| {
                u16::try_from(i64::from(at) - edge).ok().filter(|m| i32::from(*m) < SkylineTile::SIZE_M)
            };
            let (Some(x), Some(z)) = (from(bounds.min[0], west), from(bounds.min[1], north)) else { continue };
            let record: Record = (x, z, bounds.size, bounds.height, look);
            let record = postcard::to_allocvec(&record).expect("a block always encodes");
            if bytes.len() + record.len() <= MAX_LIST_LEN as usize {
                bytes.extend(record);
            }
        }
        bytes
    }

    /// The blocks of the list of `tile`, or nothing if it is not one. Whether a block may stand where it says is not
    /// looked at.
    pub fn decode(tile: SkylineTile, mut bytes: &[u8]) -> Option<Vec<ListedBlock>> {
        if bytes.len() > MAX_LIST_LEN as usize {
            return None;
        }
        let [west, north] = tile.corner();
        let mut blocks: Vec<ListedBlock> = Vec::new();
        while !bytes.is_empty() {
            let ((x, z, size, height, look), rest) = postcard::take_from_bytes::<Record>(bytes).ok()?;
            bytes = rest;
            let at = |edge: i64, m: u16| {
                (i32::from(m) < SkylineTile::SIZE_M).then(|| i32::try_from(edge + i64::from(m)).ok()).flatten()
            };
            let min = [at(west, x)?, at(north, z)?];
            if !look.is_valid() || blocks.last().is_some_and(|last| last.bounds.min >= min) {
                return None;
            }
            blocks.push(ListedBlock { bounds: BlockBounds { min, size, height }, look });
        }
        Some(blocks)
    }
}

/// A square of 16 × 16 tiles, 16,384 m on a side, for which there is one [`ListIndex`]: region `(x, z)` holds the tiles
/// whose numbers `t` have `t.x.div_euclid(16) == x` and `t.z.div_euclid(16) == z`.
#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Debug)]
pub struct ListRegion {
    /// The region's number along x.
    pub x: i32,
    /// The region's number along z.
    pub z: i32,
}

impl ListRegion {
    /// How many tiles a region spans along x and along z.
    pub const TILES: i32 = 16;
    /// What every region's path begins with.
    pub const PREFIX: &str = "/blocks";

    /// The region that holds `tile`.
    pub fn of(tile: SkylineTile) -> Self {
        Self { x: tile.x.div_euclid(Self::TILES), z: tile.z.div_euclid(Self::TILES) }
    }

    /// The path of the region's index on a node, and below the address of a cache: `/blocks/<x>/<z>.bin`.
    pub fn path(&self) -> String {
        format!("{}/{}/{}.bin", Self::PREFIX, self.x, self.z)
    }

    /// The region a request's path asks for, if it is the one path that region has: with more than one, or with a query,
    /// a cache would ask the node for the same index once for each.
    pub fn from_path(path: &str) -> Option<Self> {
        let rest = path.strip_prefix(Self::PREFIX)?.strip_prefix('/')?.strip_suffix(".bin")?;
        let (x, z) = tile_numbers(rest).ok()?;
        Some(Self { x, z }).filter(|region| region.path() == path)
    }

    /// The tile of this region with these numbers in it, 0 to 15 each, if there is one: at the edge of what an `i32` can
    /// count there is not.
    pub fn tile(&self, x: u8, z: u8) -> Option<SkylineTile> {
        let number = |region: i32, tile: u8| {
            let inside = i32::from(tile) < Self::TILES;
            inside.then(|| region.checked_mul(Self::TILES)?.checked_add(i32::from(tile))).flatten()
        };
        Some(SkylineTile { x: number(self.x, x)?, z: number(self.z, z)? })
    }
}

/// Which lists of a region there are now: of each tile with a block in it one.
#[derive(Clone, Debug, PartialEq, Eq, Default)]
pub struct ListIndex {
    /// When the node made this index, by its clock, in Unix milliseconds.
    pub made_ms: u64,
    /// The tiles with the names and lengths of their lists, in ascending order of the tiles.
    pub lists: Vec<(SkylineTile, BlobRef)>,
}

/// An index on the wire: when it was made, and of each tile its two numbers in the region, and its list's name and length.
type WireIndex = (u64, Vec<(u8, u8, [u8; 32], u32)>);

impl ListIndex {
    /// The index as postcard has it, with the numbers of the tiles counted from the region's first.
    pub fn encode(&self) -> Vec<u8> {
        let within = |number: i32| number.rem_euclid(ListRegion::TILES) as u8;
        let lists = self.lists.iter().map(|(tile, list)| (within(tile.x), within(tile.z), list.hash, list.len));
        let index: WireIndex = (self.made_ms, lists.collect());
        postcard::to_allocvec(&index).expect("an index always encodes")
    }

    /// The index of `region`, or nothing if it is not one: every tile once and in order, and no list empty or too long.
    pub fn decode(region: ListRegion, bytes: &[u8]) -> Option<Self> {
        if bytes.len() > MAX_LIST_INDEX_LEN as usize {
            return None;
        }
        let ((made_ms, wire), []) = postcard::take_from_bytes::<WireIndex>(bytes).ok()? else { return None };
        let mut lists: Vec<(SkylineTile, BlobRef)> = Vec::with_capacity(wire.len());
        for (x, z, hash, len) in wire {
            let tile = region.tile(x, z)?;
            if !(1..=MAX_LIST_LEN).contains(&len) || lists.last().is_some_and(|(last, _)| *last >= tile) {
                return None;
            }
            lists.push((tile, BlobRef { hash, len }));
        }
        Some(Self { made_ms, lists })
    }
}
