//! Passive architecture carried in small, reusable records.
#[cfg(doc)]
use super::EXTERIORS_VERSION;
use super::{BlockBounds, DISTRICT_SIZE_M, District};
use serde::{Deserialize, Serialize};

/// One preview per claim. A six-byte little-endian solid contains six
/// 5-bit coordinates (a.xyz, b.xyz, units of 1/31 of each axis), 3 bits of
/// shape (box, ellipsoid, cylinder, cone, thin beam, inward taper, outward
/// taper, wide beam), 3 of finish (matte, metal, glass, glow or windows)
/// and RGB444. Equal heights describe a thin slab. Beams use endpoints.
/// The first six solids suffice to draw a silhouette.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Facade {
    /// Always the publishing session's current claim.
    pub bounds: BlockBounds,
    /// One to 36 solids in descending importance. Empty on local withdrawal.
    pub parts: Vec<u8>,
}

impl Facade {
    /// Maximum radius requested in a subscription, in cells.
    pub const RADIUS: u8 = 32;
    /// Cells prefetched beyond the requested radius. Retain that many more.
    pub const PAD: u8 = 2;
    /// Maximum entries advertised to a subscriber on one connection.
    pub const VIEW: usize = 1024;
    /// Maximum payload per claim.
    pub const MAX_BYTES: usize = 216;
    /// Maximum compressed drawing held alongside a preview.
    pub const EXTERIOR_BYTES: usize = 16384;
    /// The same below [`EXTERIORS_VERSION`]. A node of such a version drops a publication with more, preview and all,
    /// and a page of one throws a longer drawing away.
    pub const EXTERIOR_BYTES_BEFORE: usize = 2048;
    /// Maximum payload for first sight from afar.
    pub const FAR_BYTES: usize = 36;

    /// Empty clears. Check at the node and again at the receiver.
    pub fn valid_parts(bytes: &[u8]) -> bool {
        bytes.len() <= Self::MAX_BYTES
            && bytes.len().is_multiple_of(6)
            && bytes.as_chunks::<6>().0.iter().all(|p| {
                let bits = u64::from_le_bytes([p[0], p[1], p[2], p[3], p[4], 0, 0, 0]);
                let axis = |shift: u32| (bits >> shift) & 31;
                if (bits >> 33) & 7 > 4 {
                    return false;
                }
                match (bits >> 30) & 7 {
                    4 | 7 => (bits & 32767) != ((bits >> 15) & 32767),
                    _ => axis(0) < axis(15) && axis(5) <= axis(20) && axis(10) < axis(25),
                }
            })
    }
}

/// A cell's independently replaceable entries. A minimum corner is unique
/// within its authority. No host keys, addresses, programs or fetch URLs.
#[derive(Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum FacadeDelta {
    /// A prefix of 1..=6 solids. Replaces the previous version and refinements.
    Set(Facade),
    /// The tail of the last 36-byte prefix at this corner, once. Only
    /// legal on the same ordered stream and before removal/replacement.
    Extend([i32; 2], Vec<u8>),
    /// The claim or its preview left the view.
    Remove([i32; 2]),
    /// Last record of a batch during initial delivery. Percent of the previews
    /// the first view found within three cells of the announced cell
    /// (Euclidean cell distance) that were sent once or have gone. What is
    /// published or changed after that view does not count. 100 also
    /// confirms empty land, and answers a viewer the node has no room for.
    /// Once complete, omit for the rest of the session.
    Arrival(u8),
    /// Version 2 sessions only, never in HTTP tiles. The BLAKE3 name of
    /// the compressed exterior at this corner, valid until Set or Remove.
    Detail([i32; 2], [u8; 32]),
    /// Version 5 sessions only, never in HTTP tiles, and in place of [`Self::Detail`]: the same with the drawing's
    /// length in bytes, so that it can be fetched as a file ([`blob_path`](crate::blob_path)).
    Drawing([i32; 2], [u8; 32], u32),
}

impl FacadeDelta {
    /// Three bytes reserved for message tag and postcard vector length.
    pub const BATCH: usize = 1021;

    /// Encode once for all viewers of the same cell.
    pub fn encode(&self) -> Vec<u8> {
        postcard::to_allocvec(self).expect("preview records always encode")
    }

    /// Bounded before decoding. Reject truncated records and trailing junk.
    pub fn batch(bytes: &[u8]) -> Option<Vec<Self>> {
        if bytes.len() > Self::BATCH {
            return None;
        }
        Self::records(bytes)
    }

    /// The records of a tile's body ([`SkylineTile`]): at most [`SkylineTile::MAX_BYTES`], whole records, and
    /// none but [`FacadeDelta::Set`] and [`FacadeDelta::Extend`].
    pub fn tile(bytes: &[u8]) -> Option<Vec<Self>> {
        if bytes.len() > SkylineTile::MAX_BYTES {
            return None;
        }
        let records = Self::records(bytes)?;
        records.iter().all(|record| matches!(record, Self::Set(_) | Self::Extend(..))).then_some(records)
    }

    fn records(mut bytes: &[u8]) -> Option<Vec<Self>> {
        let mut items = Vec::new();
        while !bytes.is_empty() {
            let (item, rest) = postcard::take_from_bytes(bytes).ok()?;
            items.push(item);
            bytes = rest;
        }
        Some(items)
    }
}

/// A square of 4 × 4 districts, 1024 m on a side, whose previews a node serves to anybody over plain HTTP,
/// without a session: tile `(x, z)` holds the districts whose numbers `d` have `d.x.div_euclid(4) == x` and
/// `d.z.div_euclid(4) == z`.
///
/// # The endpoint
///
/// A node answers `GET /skyline/<x>/<z>` on the address its WebSocket listens on (as `http://` or `https://`
/// where that is `ws://` or `wss://`), where `<x>` and `<z>` are the tile's numbers as whole numbers in decimal
/// that fit an `i32` (an optional `-` and 1 to 10 digits) and nothing else is in the path; a query is ignored.
/// [`SkylineTile::from_path`] reads such a path. The answer is:
///
/// * `200` with the previews of every claim the node holds whose district is in the tile, as the body: a
///   sequence of postcard [`FacadeDelta`] records as they come in [`NodeToClient::Skyline`](crate::NodeToClient),
///   but [`FacadeDelta::Set`] and [`FacadeDelta::Extend`] only, each `Extend` after the `Set` of its corner, and
///   with no limit of [`FacadeDelta::BATCH`]: at most [`SkylineTile::MAX_BYTES`]. Past that the node leaves out
///   what does not fit, the `Set` of every preview first in the order of their corners and then the `Extend`s:
///   silhouettes before detail. [`FacadeDelta::tile`] reads it. An empty body is a tile with no previews.
/// * `304` with no body when the request's `If-None-Match` names the tile's `ETag` as it is now.
/// * `400` for a tile whose numbers are not whole numbers that fit an `i32`, and `404` for any other path that
///   begins with `/skyline`. `405` for a method other than `GET`, `HEAD` and `OPTIONS`; `OPTIONS` answers a
///   page's preflight (a request that sends `If-None-Match` from another origin needs one).
///
/// Every answer has `Access-Control-Allow-Origin: *`, and the `200` and `304` have
/// `Content-Type: application/octet-stream`, `Cache-Control: no-cache` (a cache may keep a tile but asks
/// the node again each time) and an `ETag`, which `Access-Control-Expose-Headers` lets a page read. The `ETag`
/// changes whenever a preview in the tile is added, changed or removed, and when the node restarts; what is in it
/// is the node's to choose.
///
/// A node serves only what it holds. A client asks the first node that arbitrates a district
/// ([`crate::World::district_nodes`]), and the second only while the first fails, and believes the first where
/// they differ, as with previews in a session ([`NodeToClient::Skyline`](crate::NodeToClient)). A node that does
/// not serve tiles answers `404`, and the client then has the previews only of the second.
#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Debug)]
pub struct SkylineTile {
    /// The tile's number along x.
    pub x: i32,
    /// The tile's number along z.
    pub z: i32,
}

/// Why a path is not a tile's. See [`SkylineTile::from_path`].
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum TilePathError {
    /// It does not begin with `/skyline/`, nor is it `/skyline`.
    Elsewhere,
    /// It begins so but does not go on with two numbers and nothing else: `404`.
    NotFound,
    /// Its two numbers are not whole numbers that fit an `i32`: `400`.
    BadTile,
}

impl SkylineTile {
    /// How many districts a tile spans along x and along z.
    pub const DISTRICTS: i32 = 4;
    /// How long a tile's side is, in metres.
    pub const SIZE_M: i32 = Self::DISTRICTS * DISTRICT_SIZE_M;
    /// The most bytes in the body of a tile. See [`SkylineTile`].
    pub const MAX_BYTES: usize = 64 * 1024;
    /// What every tile's path begins with.
    pub const PREFIX: &str = "/skyline";

    /// The tile that holds `district`.
    pub fn of(district: District) -> Self {
        Self { x: district.x.div_euclid(Self::DISTRICTS), z: district.z.div_euclid(Self::DISTRICTS) }
    }

    /// Whether `district` is in the tile.
    pub fn contains(&self, district: District) -> bool {
        Self::of(district) == *self
    }

    /// The path of the tile on a node: `/skyline/<x>/<z>`.
    pub fn path(&self) -> String {
        format!("{}/{}/{}", Self::PREFIX, self.x, self.z)
    }

    /// The tile a request's path asks for. A query (after `?`) is left out of account.
    pub fn from_path(path: &str) -> Result<Self, TilePathError> {
        let path = path.split_once('?').map_or(path, |(path, _)| path);
        let Some(rest) = path.strip_prefix(Self::PREFIX) else { return Err(TilePathError::Elsewhere) };
        let rest = match rest.strip_prefix('/') {
            Some(rest) => rest,
            None if rest.is_empty() => return Err(TilePathError::NotFound),
            None => return Err(TilePathError::Elsewhere),
        };
        let (x, z) = tile_numbers(rest)?;
        Ok(Self { x, z })
    }

    /// The tile's lowest corner, `[x, z]` in metres.
    pub(crate) fn corner(&self) -> [i64; 2] {
        [self.x, self.z].map(|number| i64::from(number) * i64::from(Self::SIZE_M))
    }

    /// How far the tile's nearest point is from `center` (`[x, z]`), over the ground, in metres. Zero inside it.
    pub fn distance(&self, center: [f32; 2]) -> f32 {
        let size = Self::SIZE_M as f32;
        let gap = |middle: f32, number: i32| {
            let (low, high) = (number as f32 * size, (number as f32 + 1.0) * size);
            (low - middle).max(middle - high).max(0.0)
        };
        gap(center[0], self.x).hypot(gap(center[1], self.z))
    }
}

/// The two numbers of `<x>/<z>`, as a path has them.
pub(crate) fn tile_numbers(text: &str) -> Result<(i32, i32), TilePathError> {
    let mut parts = text.split('/');
    let (Some(x), Some(z), None) = (parts.next(), parts.next(), parts.next()) else {
        return Err(TilePathError::NotFound);
    };
    let number = |text: &str| {
        let digits = text.strip_prefix('-').unwrap_or(text);
        let plain = (1..=10).contains(&digits.len()) && digits.bytes().all(|byte| byte.is_ascii_digit());
        plain.then(|| text.parse::<i32>().ok()).flatten().ok_or(TilePathError::BadTile)
    };
    Ok((number(x)?, number(z)?))
}
