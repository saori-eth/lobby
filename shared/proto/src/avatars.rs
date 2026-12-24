//! Avatar files: a person's avatar as one file of any bytes, held for others by two of the world's nodes.
//!
//! An avatar that does not fit into what a person says of themselves
//! ([`PeerReliable::About`](crate::PeerReliable::About)) goes a way of its own, and what it says is only the file's
//! name and length. What is in a file is the engine's affair: to this crate and to the nodes it is bytes.
//!
//! # The way of a file
//!
//! * A file is named by its BLAKE3 hash, as a [`BlobRef`] is, and is 1 to [`MAX_AVATAR_LEN`] bytes long.
//! * Two nodes are to hold it, which its name chooses ([`avatar_nodes`]) among the nodes in no area
//!   ([`World::avatar_nodes`](crate::World::avatar_nodes)).
//! * Its owner's page offers it to those two over its connections there ([`ClientToNode::AvatarOffer`]
//!   (crate::ClientToNode::AvatarOffer)), and sends it to each that says it lacks it.
//! * Everybody else fetches it from the nodes over plain HTTP (*The endpoint*), or from a cache that stands in front
//!   of one (*A cache in front*), and believes nothing before its length and hash are right.
//! * Whoever gets it from none of them asks its owner for it on the link between the two, if they are joined and it is
//!   short enough for that ([`PersonFile::Avatar`](crate::PersonFile::Avatar)).
//! * A node keeps files in memory only, and drops those that were asked for longest ago when it has no room. One that
//!   is asked for a file it lacks asks a session that offered it to send it again
//!   ([`AvatarAnswer::Send`]). So nothing is kept for good but by its owner.
//!
//! # The endpoint
//!
//! A node answers `GET /avatars/<name>.bin` on the address its WebSocket listens on, as it does for
//! [`SkylineTile`](crate::SkylineTile), where `<name>` is the file's hash as 64 lower-case hex digits.
//! [`avatar_from_path`] reads such a path. The answer is:
//!
//! * `200` with the file as the body, `Content-Type: application/octet-stream`, `X-Content-Type-Options: nosniff` and
//!   `Cache-Control: public, max-age=31536000, immutable`: what a name stands for never changes.
//! * `404` when the node does not have the file, or holds none, and for every other path that begins with `/avatars`.
//!   One file has one path: capital letters and a query are refused too, or a cache would fetch the same file from the
//!   node once for each way to write it.
//! * `503` when the node has sent as much as it may for now.
//!
//! Every answer but the `200` has `Cache-Control: no-store`, or a cache would go on saying that a file is missing after
//! its owner sent it. Every answer has `Access-Control-Allow-Origin: *`.
//!
//! # A cache in front
//!
//! A node may name an address at which a cache of what it serves can be reached ([`NodeAvatars::address`]): the same
//! file is then at `<address>/avatars/<name>.bin`, and the cache gets it from the node's own address when it is first
//! asked for it. Whoever fetches a file asks, in this order: the first node's cache, the first node, the second node's
//! cache, the second node. The nodes are not told whether a cache is any good, and it is trusted with nothing: what it
//! gives is checked like everything else, and the node itself is next.

use serde::{Deserialize, Serialize};

use crate::{BLOB_CHUNK_LEN, BlobRef, NodeId, two_highest};

/// The first node version with avatar files: [`crate::ClientToNode::AvatarOffer`],
/// [`crate::ClientToNode::AvatarPart`], [`crate::NodeToClient::Avatars`] and [`crate::NodeToClient::AvatarAnswer`].
pub const AVATARS_VERSION: u16 = 5;

/// The largest avatar file, in bytes. A longer one, and an empty one, is offered to nobody, held by nobody and
/// fetched by nobody.
pub const MAX_AVATAR_LEN: u32 = 256 * 1024;

/// The longest address of a cache a node may name, in bytes. See [`NodeAvatars::address`].
pub const MAX_AVATAR_ADDRESS_LEN: usize = 256;

/// What the path of every avatar file on a node begins with.
pub const AVATARS_PREFIX: &str = "/avatars";

/// The context string from which the key that ranks nodes for an avatar file is derived. See [`avatar_nodes`].
const HOLDER_CONTEXT: &str = "mv/avatar-holder/v1";

/// What a node says of itself as a holder of avatar files. See [`crate::NodeToClient::Avatars`].
#[derive(Clone, PartialEq, Eq, Debug, Default, Serialize, Deserialize)]
pub struct NodeAvatars {
    /// Whether it holds any. One that does not refuses every offer and answers `404` to every fetch, so nobody need
    /// ask it.
    pub holds: bool,
    /// Where a cache of its files is, if it has one: an `https://` address with no login, query or fragment and no `/`
    /// at its end, of at most [`MAX_AVATAR_ADDRESS_LEN`] bytes. See *A cache in front* in the docs of `avatars.rs`.
    ///
    /// The node says what whoever runs it told it to. A client checks it before it uses it ([`is_avatar_address`]), and
    /// takes one that is no such address for none.
    pub address: Option<String>,
}

/// What a node says of the file a session offered ([`crate::NodeToClient::AvatarAnswer`]).
#[derive(Clone, Copy, PartialEq, Eq, Debug, Serialize, Deserialize)]
pub enum AvatarAnswer {
    /// Send it: the node does not have it. It comes as the answer to an offer, and at any time later for as long as
    /// the offer stands, when somebody asks for a file that the node no longer has. The client then sends the whole
    /// file, from its first part ([`crate::ClientToNode::AvatarPart`]).
    Send,
    /// The node has it: as the answer to an offer, and once the last part has come and the file is right.
    Have,
    /// The node does not have it and does not want it now. The offer no longer stands.
    Refused(AvatarRefusal),
}

/// Why a node refuses an avatar file. See [`AvatarAnswer::Refused`].
#[derive(Clone, Copy, PartialEq, Eq, Debug, Serialize, Deserialize)]
pub enum AvatarRefusal {
    /// The node holds no avatar files. It says so for as long as the connection lasts.
    HoldsNone,
    /// Its length is 0 or more than [`MAX_AVATAR_LEN`]. It is no better offered again.
    Length,
    /// This identity has changed its file too often. It may offer it again in a minute.
    TooOften,
    /// The node takes in as many files as it can already, or takes another of this identity, or the parts stopped
    /// coming. The file may be offered again after a few seconds.
    Busy,
    /// The bytes that came are not the file that was offered. It is no better offered again.
    Mismatch,
}

/// Whether a file of this length may be an avatar file: 1 to [`MAX_AVATAR_LEN`] bytes.
pub fn is_avatar_len(len: u32) -> bool {
    (1..=MAX_AVATAR_LEN).contains(&len)
}

/// Whether `address` has the form of a cache's address ([`NodeAvatars::address`]): `https://`, a host, then a port and a
/// path if there are any, with no login, query or fragment and no `/` at its end. Whether the host is one is for whoever
/// connects to it to find out.
pub fn is_avatar_address(address: &str) -> bool {
    let Some(rest) = address.strip_prefix("https://") else { return false };
    let place = rest.split('/').next().unwrap_or_default();
    let fits = |byte: u8| byte.is_ascii_alphanumeric() || b"_-.~!$&'()*+,;=:@%/[]".contains(&byte);
    address.len() <= MAX_AVATAR_ADDRESS_LEN
        && !place.is_empty()
        && !place.contains('@')
        && !rest.ends_with('/')
        && rest.bytes().all(fits)
}

/// How many parts a file is sent in ([`crate::ClientToNode::AvatarPart`]).
pub fn avatar_parts(file: BlobRef) -> usize {
    (file.len as usize).div_ceil(BLOB_CHUNK_LEN)
}

/// The path of an avatar file on a node, and below the address of a cache: `/avatars/<name>.bin`.
pub fn avatar_path(hash: &[u8; 32]) -> String {
    use std::fmt::Write;
    let mut path = format!("{AVATARS_PREFIX}/");
    for byte in hash {
        let _ = write!(path, "{byte:02x}");
    }
    path + ".bin"
}

/// The name of the file a request's path asks for, if it is the one path that file has ([`avatar_path`]).
pub fn avatar_from_path(path: &str) -> Option<[u8; 32]> {
    let name = path.strip_prefix(AVATARS_PREFIX)?.strip_prefix('/')?.strip_suffix(".bin")?;
    let digits: &[u8; 64] = name.as_bytes().try_into().ok()?;
    let digit = |byte: u8| match byte {
        b'0'..=b'9' => Some(byte - b'0'),
        b'a'..=b'f' => Some(byte - b'a' + 10),
        _ => None,
    };
    let mut hash = [0; 32];
    for (byte, pair) in hash.iter_mut().zip(digits.as_chunks::<2>().0) {
        *byte = digit(pair[0])? << 4 | digit(pair[1])?;
    }
    Some(hash)
}

/// The nodes that hold the avatar file named `hash`, out of `nodes`: two, the first first, or as many as there are.
/// Everybody who uses this must hold the same copy of `nodes`. In a world with areas those are the nodes in no area:
/// use [`crate::World::avatar_nodes`], which sees to it.
///
/// They are the nodes with the highest and the second highest hash for the file, ranked just as
/// [`district_nodes`](crate::district_nodes) ranks them for a district, with a key and an input of its own:
///
/// * The key is the 32 bytes BLAKE3 gives in its key derivation mode (`derive_key`) for the context string
///   `mv/avatar-holder/v1` and no key material at all (zero bytes).
/// * The input is 64 bytes: the 32 bytes of the node's name, then the 32 bytes of the file's.
/// * The hash is the 32 bytes of BLAKE3's keyed hash (`keyed_hash`) of that input under that key.
///
/// Hashes are compared as 32 bytes in order, and a node that is listed twice counts once. So lists that differ by one
/// node agree on at least one of the two for every file, and files are spread evenly over the nodes. While a list
/// changes, an owner and a viewer can differ about the other for some minutes.
///
/// A node does not check that it is one of the two: its list and the owner's may differ for that while.
///
/// Here are values to check another implementation against, which the tests of this crate hold too. Take four nodes
/// whose names are 32 bytes of `01`, of `02`, of `03` and of `04`, and the file whose content is the five bytes
/// `hello`. In hex:
///
/// | What | Value |
/// |---|---|
/// | the file's name | `ea8f163db38682925e4491c5e58d4bb3506ef8c14eb78a86e908c5624a67200f` |
/// | the key | `0c537cf092c7e7609b5e9c8a955cad0e05537ddb98d143c935661502877a64bc` |
/// | the hash of node `01` | `a0aaa51bd0172dccda30146cacb4c895934bc83bdedbb47587e5e6d53863bfc5` |
/// | the hash of node `02` | `d335af9bd5b666d90865a13af2774ff748be4af1c5e44f4f492e2b6be3b58e61` |
/// | the hash of node `03` | `a6d7bcb4d8ba57808457cdebb450f27b6360fecc914aa478d19052b6be638b16` |
/// | the hash of node `04` | `b91db60e982d68c1b275dfcb63ca952dd332ae4011b0d51451aa88e3f32d764d` |
///
/// Of the four, node `02` is the first for the file, and `04` the second.
pub fn avatar_nodes(hash: &[u8; 32], nodes: &[NodeId]) -> Vec<NodeId> {
    static KEY: std::sync::LazyLock<[u8; 32]> = std::sync::LazyLock::new(|| blake3::derive_key(HOLDER_CONTEXT, &[]));
    let key = &*KEY;
    let both = two_highest(nodes, |node| {
        let mut input = [0; 64];
        input[..32].copy_from_slice(&node.0.0);
        input[32..].copy_from_slice(hash);
        *blake3::keyed_hash(key, &input).as_bytes()
    });
    both.into_iter().flat_map(|(first, second)| [Some(first), second]).flatten().collect()
}
