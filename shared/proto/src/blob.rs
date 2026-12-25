//! Blobs: content named by its hash, how it is checked chunk by chunk as it arrives, and the
//! messages of the `blob` channel that carry it.
//!
//! The rule for names and checking is written on [`BlobRef`], and the rules of the channel on
//! [`PeerBlob`].
//!
//! # Blobs of a node
//!
//! Some blobs are held by nodes, for people who are not linked to whoever they are of ([`avatars.rs`](crate::NodeAvatars)
//! has the first kind, [`FacadeDelta::Drawing`](crate::FacadeDelta::Drawing) the second and [`BlockList`](crate::BlockList)
//! the third). A node answers `GET /blobs/<name>.bin` on the address its WebSocket listens on, as it does for
//! [`SkylineTile`](crate::SkylineTile), where `<name>` is the blob's name as 64 lower-case hex digits. The path is the
//! same for every kind, since the name says all there is to say. [`blob_from_path`] reads it. The answer is:
//!
//! * `200` with the blob as the body, `Content-Type: application/octet-stream`, `X-Content-Type-Options: nosniff` and
//!   `Cache-Control: public, max-age=31536000, immutable`: what a name stands for never changes.
//! * `404` when the node does not have the blob, and for every other path that begins with `/blobs`. One blob has one
//!   path: capital letters and a query are refused too, or a cache would fetch the same blob from the node once for
//!   each way to write it.
//! * `503` when the node has sent as much as it may for now.
//!
//! Every answer but the `200` has `Cache-Control: no-store`, or a cache would go on saying that a blob is missing after
//! the node got it. Every answer has `Access-Control-Allow-Origin: *`.
//!
//! # A cache in front
//!
//! A node may name an address at which a cache of these blobs can be reached
//! ([`NodeAvatars::address`](crate::NodeAvatars::address)): the same blob is then at `<address>/blobs/<name>.bin`, and
//! the cache gets it from the node's own address when it is first asked for it. Whoever fetches a blob asks a node's
//! cache first and then the node. The nodes are not told whether a cache is any good, and it is trusted with nothing:
//! what it gives is checked like everything else, and the node itself is next. A 5xx of a cache says that it could not
//! get that one blob from its node; it goes on giving out those it has while the node is down or may send no more.

use blake3::hazmat::{HasherExt, Mode, merge_subtrees_non_root, merge_subtrees_root};
use serde::{Deserialize, Serialize};

use crate::{DecodeError, Message};

/// The size of a blob's chunks, in bytes: the unit in which a blob is sent and checked. Every
/// chunk of a blob is this long but the last, which is 1 to this many bytes.
///
/// It is 16 of BLAKE3's own 1024-byte chunks. It must stay a power of two of them: only then is
/// each chunk a whole subtree of BLAKE3's tree, with a value that can be merged to the blob's
/// name (see [`BlobRef`]). It is small so that one chunk in front of a pose or a `ctl` message
/// delays it by a few packets only.
pub const BLOB_CHUNK_LEN: usize = 16 * 1024;

/// The largest blob, in bytes. A [`BlobRef`] that gives a greater length, or none, names nothing:
/// nobody asks for it and nobody serves it.
pub const MAX_BLOB_LEN: u32 = 16 * 1024 * 1024;

/// The most chunks a blob has: [`MAX_BLOB_LEN`] in chunks of [`BLOB_CHUNK_LEN`]. It is also the
/// most values a [`PeerBlob::Hashes`] carries.
pub const MAX_BLOB_CHUNKS: usize = MAX_BLOB_LEN as usize / BLOB_CHUNK_LEN;

/// The most requests a peer has open at once on one link, counting [`PeerBlob::GetHashes`] and
/// [`PeerBlob::Get`] alike. See [`PeerBlob`].
pub const MAX_BLOB_REQUESTS: usize = 4;

/// The longest file of a person's looks, in bytes ([`PersonFile::Avatar`]).
pub const MAX_AVATAR_FILE_LEN: u32 = 64 * 1024;

/// The longest file of what a person rides, in bytes ([`PersonFile::Mount`]). It is short because who rides is not
/// drawn before it is there.
pub const MAX_MOUNT_FILE_LEN: u32 = 4 * 1024;

/// The longest address of a cache a node may name, in bytes. See [`is_cache_address`].
pub const MAX_CACHE_ADDRESS_LEN: usize = 256;

/// What the path of every blob on a node begins with. See [`blob_path`].
pub const BLOBS_PREFIX: &str = "/blobs";

/// The path of the blob named `hash` on a node, and below the address of a cache: `/blobs/<name>.bin`.
pub fn blob_path(hash: &[u8; 32]) -> String {
    use std::fmt::Write;
    let mut path = format!("{BLOBS_PREFIX}/");
    for byte in hash {
        let _ = write!(path, "{byte:02x}");
    }
    path + ".bin"
}

/// The name of the blob a request's path asks for, if it is the one path that blob has ([`blob_path`]).
pub fn blob_from_path(path: &str) -> Option<[u8; 32]> {
    let name = path.strip_prefix(BLOBS_PREFIX)?.strip_prefix('/')?.strip_suffix(".bin")?;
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

/// Whether `address` has the form of a cache's address ([`NodeAvatars::address`](crate::NodeAvatars::address)):
/// `https://`, a host, then a port and a path if there are any, with no login, query or fragment and no `/` at its end.
/// Whether the host is one is for whoever connects to it to find out.
pub fn is_cache_address(address: &str) -> bool {
    let Some(rest) = address.strip_prefix("https://") else { return false };
    let place = rest.split('/').next().unwrap_or_default();
    let fits = |byte: u8| byte.is_ascii_alphanumeric() || b"_-.~!$&'()*+,;=:@%/[]".contains(&byte);
    address.len() <= MAX_CACHE_ADDRESS_LEN
        && !place.is_empty()
        && !place.contains('@')
        && !rest.ends_with('/')
        && rest.bytes().all(fits)
}

/// What a person has the people around them fetch, when it takes more than fits in what they say of themselves
/// ([`PeerReliable::About`](crate::PeerReliable::About)): at most one file of each kind. See [`PeerBlob`], *Who sends
/// what*. What the bytes say is the engine's to define. The order is the one in which they are asked for and sent: a
/// person waits for the first, and wears something else until the second is there.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum PersonFile {
    /// What they ride.
    Mount,
    /// What they look like.
    Avatar,
}

impl PersonFile {
    /// Every kind, in their order.
    pub const ALL: [Self; 2] = [Self::Mount, Self::Avatar];

    /// The most bytes a file of this kind has. Nobody serves a longer one or asks for it.
    pub const fn max_len(self) -> u32 {
        match self {
            Self::Mount => MAX_MOUNT_FILE_LEN,
            Self::Avatar => MAX_AVATAR_FILE_LEN,
        }
    }
}

/// The largest encoded [`PeerBlob`]. It is the size of a [`PeerBlob::Hashes`] for a blob of
/// [`MAX_BLOB_LEN`]: 32 bytes for each of its [`MAX_BLOB_CHUNKS`] values and 8 bytes before them
/// (the variant, the id and the count). The largest [`PeerBlob::Chunk`] is about half of it:
/// [`BLOB_CHUNK_LEN`] bytes of data and 11 bytes before them.
pub const MAX_PEER_BLOB_LEN: usize = MAX_BLOB_CHUNKS * 32 + 8;

/// A reference to a blob: its name and its length.
///
/// A **blob** is a run of 1 to [`MAX_BLOB_LEN`] bytes. Its name is the plain BLAKE3 hash of those
/// bytes, the 32 bytes that `b3sum` prints as hex. Nothing else names content: there are no file
/// names and no versions on the wire, and bytes that change have another name. So a peer that
/// holds a name can take the bytes from anybody and know that they are the right ones.
///
/// # Checking a blob chunk by chunk
///
/// A blob is sent and checked in chunks, so that a receiver never holds bytes it could not
/// check, and knows which chunk was bad and who sent it.
///
/// * A blob of `len` bytes has `ceil(len / 16384)` **chunks** ([`chunk_count`]). All of them are
///   [`BLOB_CHUNK_LEN`] bytes long but the last, which is the rest ([`chunk_len`]).
/// * Each chunk has a **value** of 32 bytes ([`chunk_values`]).
///   * In a blob of one chunk, the chunk is the whole blob and its value is the blob's name, the
///     plain hash. Such a blob needs nothing but its name to be checked.
///   * In a blob of more chunks, the value of chunk `i` is its BLAKE3 *chaining value*: what
///     BLAKE3 works out for the subtree that holds these bytes and starts `i * 16384` bytes into
///     the input, when that subtree is not the root. (In BLAKE3's own terms: hash the bytes as
///     1024-byte chunks whose counters start at `i * 16`, join them by BLAKE3's tree rule, and
///     take the first 32 bytes of the last compression without the `ROOT` flag.) The value
///     depends on the bytes, on where the chunk starts and on how long it is, so the same bytes
///     at another index have another value.
/// * The values merge to the name ([`root_from_values`]). A list of one value is that value. A
///   longer list is split in two: the left part holds as many values as the largest power of two
///   that is strictly less than the list's length, and the right part the rest. Each part is
///   worked out the same way, and the two results are joined by BLAKE3's parent node (the
///   compression of the left 32 bytes followed by the right 32 bytes, under BLAKE3's initial
///   vector and the `PARENT` flag). The join at the very top carries the `ROOT` flag as well and
///   no other join does. This is BLAKE3's own tree, cut off at the height of one chunk, so the
///   result is the BLAKE3 hash of the blob's bytes.
///
/// A peer that wants a blob of more than one chunk first gets the list of its values
/// ([`PeerBlob::GetHashes`]) and merges it. If the result is the name, every chunk can from then
/// on be checked by itself, in any order and from any sender ([`verify_chunk`]).
///
/// # What proves the length
///
/// The name says nothing of the length that can be read off it, so a reference carries `len`,
/// and whoever wrote the reference can have written a false one. This is what each check proves:
///
/// * Values that merge to the name prove that some blob of that name has a tree that can be cut
///   into that many pieces. They do not prove `len`. Any `len` with the same number of chunks
///   passes with the true values. And a server that knows the blob can make up a list of another
///   length that merges to the name all the same, by giving the nodes of the true tree one level
///   higher or lower.
/// * A chunk that passes [`verify_chunk`] against a value of a list that merged to the name is
///   the true bytes of the blob at that place, and exactly as many of them: a chunk's value
///   fixes the chunk's length. So a made-up list gets its maker nowhere. No bytes it can send
///   pass as a chunk, short of a collision in BLAKE3.
/// * `len` is therefore proven when every chunk has passed, and not before: the peer then holds
///   exactly `len` bytes whose BLAKE3 hash is the name. Under a false `len` the transfer never
///   completes. It fails at the values if the number of chunks is wrong, and otherwise at the
///   last chunk, whose true bytes have another length.
/// * Each of these checks is made for one `len` and proves nothing for another. So a peer keeps
///   the values it has merged, and the chunks that passed against them, for the reference they
///   were asked by, name and `len` together, and uses neither for a reference that gives the
///   same name another `len`. If it did, the true first chunks of a blob would pass for the
///   whole of a blob that is that many chunks long: the number of the values, which is what
///   catches such a `len`, would never have been compared with it.
///
/// A server cannot lie about the length, because it never states it: the requester takes `len`
/// from the reference and puts it in its request, and a server that holds no blob of that name
/// and that length answers [`PeerBlob::Missing`]. The one who can lie is the one who wrote the
/// reference: the host that sent a [`PeerReliable::Scene`](crate::PeerReliable::Scene), or
/// the author of the manifest that lists the blob. What the lie buys is a blob that nobody can
/// complete. The requester has spent at most `len` bytes of transfer on it, which is why it
/// refuses a reference over its limits before it asks.
///
/// # Values to check against
///
/// Every peer must work out the same values, or honest peers close their links on each other.
/// Here are values to check another implementation against, which the tests of this crate hold
/// too. The input is BLAKE3's own test input, in which byte `i` is `i % 251`. In hex:
///
/// | Blob | What | Value |
/// |---|---|---|
/// | 16384 bytes, one chunk | the name, and the value of chunk 0 | `f875d6646de28985646f34ee13be9a576fd515f76b5b0a26bb324735041ddde4` |
/// | 16385 bytes, two chunks | the name | `1dabe216be2578830263b049de1639f39f05a4da616b9b78c7a5e4e41662fd1f` |
/// | | the value of chunk 0 | `5384f9b342c6cb86badedcbe662b0e980476a8db17db3cc1f13b19329749ab1f` |
/// | | the value of chunk 1 (one byte) | `7eec20c857faf93c8102396e3b2ea90bcdf693ebd5cbd77211e5f606d72bc1a5` |
/// | 65541 bytes, five chunks | the name | `37dbf8f8403b7e2c8f49901b543cfd6d153f6d78400533d16f5fdcfa0541d8ae` |
/// | | the value of chunk 0 | `5384f9b342c6cb86badedcbe662b0e980476a8db17db3cc1f13b19329749ab1f` |
/// | | the value of chunk 1 | `406632eceb31aa6735f072ad0554f5963f4082b5139978455b44f67732cf949d` |
/// | | the value of chunk 2 | `bccbba6c1168012dc733c21a85cc8500576e28489a119e848307770260b3c87f` |
/// | | the value of chunk 3 | `762831a5a6c2ca9fad845da11b211517d966e798daa3de1a9cb06e2e61cbf785` |
/// | | the value of chunk 4 (five bytes) | `d8cad456e78f93b11fdd2d263f1d3b0374000075f15bd9db7467532d976e7df9` |
///
/// The first 16384 bytes are the same in all three blobs. As the only chunk they have the plain
/// hash for a value, and as chunk 0 of a longer blob they have another. The five values merge as
/// `((0 1) (2 3)) 4`: four on the left, one on the right.
#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Debug, Serialize, Deserialize)]
pub struct BlobRef {
    /// The blob's name: the BLAKE3 hash of its bytes.
    pub hash: [u8; 32],
    /// How many bytes it has: 1 to [`MAX_BLOB_LEN`].
    pub len: u32,
}

impl BlobRef {
    /// The reference to the blob with these bytes. `None` if there are no bytes or more than
    /// [`MAX_BLOB_LEN`]: that is no blob.
    pub fn of(data: &[u8]) -> Option<Self> {
        let len = u32::try_from(data.len()).ok()?;
        let blob = Self { hash: *blake3::hash(data).as_bytes(), len };
        blob.len_allowed().then_some(blob)
    }

    /// Whether `len` is a length a blob can have: 1 to [`MAX_BLOB_LEN`]. A peer refuses a
    /// reference for which this is false wherever it meets one, before it asks for anything.
    pub fn len_allowed(&self) -> bool {
        (1..=MAX_BLOB_LEN).contains(&self.len)
    }

    /// How many chunks the blob has. See [`chunk_count`].
    pub fn chunk_count(&self) -> u32 {
        chunk_count(self.len)
    }
}

/// How many chunks a blob of `len` bytes has: `len / BLOB_CHUNK_LEN`, rounded up. It is 0 for a
/// `len` of 0 only, which is no blob.
pub const fn chunk_count(len: u32) -> u32 {
    len.div_ceil(BLOB_CHUNK_LEN as u32)
}

/// How many bytes chunk `index` of a blob of `len` bytes has: [`BLOB_CHUNK_LEN`] for every chunk
/// but the last, and what is left for the last, which is 1 to `BLOB_CHUNK_LEN`. `None` if the
/// blob has no such chunk.
pub const fn chunk_len(index: u32, len: u32) -> Option<usize> {
    let count = chunk_count(len);
    if index >= count {
        None
    } else if index + 1 == count {
        Some(len as usize - index as usize * BLOB_CHUNK_LEN)
    } else {
        Some(BLOB_CHUNK_LEN)
    }
}

/// The value of chunk `index` of a blob of `len` bytes, given the chunk's bytes: the plain hash
/// if the blob is one chunk, the chaining value at the chunk's place otherwise (see
/// [`BlobRef`]). `None` if the blob has no such chunk or `data` is not exactly as long as that
/// chunk is.
///
/// The length is checked before anything is hashed, and has to be: given more bytes than fit a
/// subtree at its offset, BLAKE3's hasher panics, or silently gives the value of another node.
fn chunk_value(index: u32, data: &[u8], len: u32) -> Option<[u8; 32]> {
    if chunk_len(index, len)? != data.len() {
        return None;
    }
    if len as usize <= BLOB_CHUNK_LEN {
        // The only chunk is the root of the tree, and BLAKE3 hashes a root unlike any other
        // node. The chaining value of these bytes would match nothing.
        return Some(*blake3::hash(data).as_bytes());
    }
    let mut hasher = blake3::Hasher::new();
    hasher.set_input_offset(u64::from(index) * BLOB_CHUNK_LEN as u64);
    hasher.update(data);
    Some(hasher.finalize_non_root())
}

/// The values of the chunks of the blob with these bytes, in order: one for each chunk. For a
/// blob of more than one chunk this is what a server answers [`PeerBlob::GetHashes`] with. For a
/// blob of one chunk it is the blob's name alone. See [`BlobRef`] for what a value is.
///
/// A server works the values out once when it takes a blob in, and keeps them: with
/// [`root_from_values`] they give the name as well, so the bytes are hashed once.
///
/// For no bytes, or more than a `u32` can count, it is the empty list: that is no blob.
pub fn chunk_values(data: &[u8]) -> Vec<[u8; 32]> {
    let Ok(len) = u32::try_from(data.len()) else { return Vec::new() };
    data.chunks(BLOB_CHUNK_LEN)
        .zip(0u32..)
        .map(|(chunk, index)| chunk_value(index, chunk, len).expect("each chunk is cut to its own length"))
        .collect()
}

/// The name that a list of chunk values stands for in a blob of `len` bytes: the BLAKE3 hash of
/// the bytes those values were worked out from. `None` if `len` is 0, or `values` does not hold
/// exactly one value for each chunk of such a blob.
///
/// A requester compares the result with the name it asked for before it trusts any of the
/// values. See [`BlobRef`] for how the values are merged, and for what a match does and does not
/// prove about `len`.
pub fn root_from_values(values: &[[u8; 32]], len: u32) -> Option<[u8; 32]> {
    if len == 0 || values.len() != chunk_count(len) as usize {
        return None;
    }
    if let [only] = values {
        return Some(*only);
    }
    let (left, right) = values.split_at(left_count(values.len()));
    Some(*merge_subtrees_root(&subtree_value(left), &subtree_value(right), Mode::Hash).as_bytes())
}

/// The chaining value of a subtree that is not the whole tree, from the values of its chunks.
fn subtree_value(values: &[[u8; 32]]) -> [u8; 32] {
    if let [only] = values {
        return *only;
    }
    let (left, right) = values.split_at(left_count(values.len()));
    merge_subtrees_non_root(&subtree_value(left), &subtree_value(right), Mode::Hash)
}

/// How many of the `count` chunks of a subtree belong to its left half, for a `count` of 2 or
/// more: the largest power of two that is strictly less than `count`. This is BLAKE3's rule for
/// bytes (`blake3::hazmat::left_subtree_len`), counted in chunks of [`BLOB_CHUNK_LEN`]. The two
/// agree because that length is itself a power of two.
fn left_count(count: usize) -> usize {
    count.div_ceil(2).next_power_of_two()
}

/// Whether `data` is chunk `index` of a blob of `len` bytes whose chunk `index` has the value
/// `expected_value`: `data` is exactly as long as that chunk is ([`chunk_len`]) and has that
/// value. It is false for an index the blob does not have, and it never panics, whatever it is
/// given.
///
/// `expected_value` is the blob's name if the blob is one chunk. Otherwise it is entry `index`
/// of a list of values that [`root_from_values`] turned into the blob's name.
pub fn verify_chunk(index: u32, data: &[u8], expected_value: &[u8; 32], len: u32) -> bool {
    chunk_value(index, data, len).is_some_and(|value| value == *expected_value)
}

/// What peers send each other on the reliable `blob` channel: requests for blobs, and the
/// answers. Bulk bytes travel here and nowhere else, so that a `ctl` message or a pose never waits
/// behind a whole transfer. It can still wait behind the one `blob` message the transport has
/// already taken, since the channels of a link share one connection: about a quarter of a second
/// on a 1 Mbit/s path and a few tens of milliseconds at 5 Mbit/s, as measured in `mv-rtc`.
///
/// # Who sends what
///
/// On a link each peer may be a **requester**, a **server**, or both at once. The two directions
/// have nothing to do with each other: each has its own requests and its own ids. A requester
/// sends [`GetHashes`](PeerBlob::GetHashes), [`Get`](PeerBlob::Get) and
/// [`Cancel`](PeerBlob::Cancel). A server sends [`Hashes`](PeerBlob::Hashes),
/// [`Chunk`](PeerBlob::Chunk) and [`Missing`](PeerBlob::Missing), and only ever in answer to a
/// request.
///
/// Whom a peer serves is its own choice, and [`Missing`](PeerBlob::Missing) is how it declines.
/// Two things are served, and every other request is answered with `Missing`:
///
/// * **A block's content.** A host serves the visitors of its block: a visitor can count on
///   the manifest the host last named to it in a
///   [`PeerReliable::Scene`](crate::PeerReliable::Scene) and on the blobs that manifest lists.
/// * **A person's files.** Whoever is at a client may have one file of each [`PersonFile`], of at most
///   [`PersonFile::max_len`] bytes, and every peer it is joined with is served them. The person's
///   statement ([`PeerReliable::About`](crate::PeerReliable::About)) names them, by their hash and
///   their length, and is sent once the files are there to be served. A file that another took the
///   place of is served for a while longer, to those who heard of it just before. An avatar is held
///   by two nodes as well (see `avatars.rs`), and a peer is asked for it when they do not give it. A client from
///   before there were such files names none and answers `Missing`, so nothing needs to be known of
///   its version.
///
/// A peer asks only for what it was named in one of these two ways. Both are sent only once the
/// sender has the peer's [`PeerReliable::Hello`](crate::PeerReliable::Hello), so
/// no request reaches a server before the `Hello` of the peer that sent it, although the two
/// travel on different channels, which keep no order between them. What does arrive on this
/// channel before a valid `Hello` is ignored, like everything else from that peer.
///
/// # Requests
///
/// * A request is named by its `id`, which the requester chooses. Each request's id is higher
///   than the id of every request the requester sent before on this link. So no id is used twice
///   while the link lasts, and the order of the ids is the order of the requests. A requester
///   that runs out of ids opens no more requests on that link.
/// * A request is **open** from when it is sent until it **ends**. It ends with the last message
///   of its answer (the `Hashes`, or the `Chunk` with the blob's last index), with a `Missing`,
///   or when the requester sends `Cancel` for it. For the server it is open from when it arrives
///   until the server has sent the message that ends it, or its `Cancel` arrives.
/// * A requester has at most [`MAX_BLOB_REQUESTS`] requests open on a link. The limit is what
///   bounds the server's state, and with the size of a blob it bounds what a requester can be
///   made to receive. A request that is open for the server when another arrives was open for
///   the requester when it sent that other, so a requester that keeps the limit by its own count
///   keeps it by the server's.
/// * A server answers the requests of a link in the order they arrived, one after the other: it
///   sends nothing for a request until every request before it has ended. So answers arrive in
///   the order of their ids, and the values of a blob arrive before its chunks when the
///   requester sends `GetHashes` and then `Get` for it back to back, which it may.
/// * A server ends every request it does not answer in full with `Missing`. It never leaves one
///   without an end, also not when it stops serving the peer altogether. How fast a server sends
///   is its own choice: it paces itself on its send buffer and shares its upload among its
///   peers. A requester that has waited long enough cancels.
///
/// # What breaks the protocol
///
/// A peer that meets one of these closes the link. Each is something no peer that keeps the
/// rules above ever sends, whatever crossed on the way:
///
/// * a message that does not decode: besides the bytes not being an encoding, these are the
///   lengths and indexes no blob can have, given on each message below;
/// * for a server: a request whose id is not higher than the id of every request before it on
///   the link, or one more request than [`MAX_BLOB_REQUESTS`] open;
/// * for a requester: a `Hashes` in answer to a `Get` or a `Chunk` in answer to a `GetHashes`,
///   an answer that fails the checks given on [`Hashes`](PeerBlob::Hashes) and
///   [`Chunk`](PeerBlob::Chunk), and an answer to anything but the oldest request it has open,
///   with the one exception that follows.
///
/// These do not break it:
///
/// * `Missing`. It is an answer like any other.
/// * A `Cancel` for a request that is not open at the server. The request may have ended while
///   the `Cancel` was on its way, so the server ignores it.
/// * A late answer to a cancelled request. The server may have sent a `Hashes`, any number of
///   `Chunk`s or a `Missing` for a request before its `Cancel` arrived. So a requester drops,
///   unread, every answer to a request it has cancelled that arrives before the first answer to
///   a request it sent later. Answers come in the order of the ids, so once a later request has
///   been answered, nothing more can come for the cancelled one, and an answer that does name it
///   breaks the protocol like an answer to an id that was never used. Since ids are not used
///   twice, a late answer cannot be taken for the answer to another request either.
///
/// A link that closes ends every request on it. What a requester has checked by then it keeps.
#[derive(Clone, PartialEq, Eq, Debug, Serialize, Deserialize)]
pub enum PeerBlob {
    /// A request for the values of every chunk of a blob. The answer is one
    /// [`PeerBlob::Hashes`], or [`PeerBlob::Missing`].
    ///
    /// Only a blob of more than one chunk is asked for: a blob of one chunk is checked with its
    /// name alone (see [`BlobRef`]). A `GetHashes` whose `blob.len` is not more than
    /// [`BLOB_CHUNK_LEN`], or is more than [`MAX_BLOB_LEN`], does not decode.
    GetHashes {
        /// The request's id.
        id: u32,
        /// The blob. The length is part of the question: a server that holds the name with
        /// another length does not hold this blob, and says so.
        blob: BlobRef,
    },
    /// The answer to a [`PeerBlob::GetHashes`]: the values of the blob's chunks, in order, as
    /// [`chunk_values`] gives them. It ends the request.
    ///
    /// The requester checks that [`root_from_values`] turns them into the name it asked for,
    /// which includes that there is one value for each chunk. If not, the server has broken the
    /// protocol. A `Hashes` with fewer than 2 values or more than [`MAX_BLOB_CHUNKS`] does not
    /// decode.
    Hashes {
        /// The id of the request this answers.
        id: u32,
        /// The values.
        values: Vec<[u8; 32]>,
    },
    /// A request for the bytes of a blob, from chunk `first` to the end. The answer is one
    /// [`PeerBlob::Chunk`] for each of those chunks in ascending order, of which the one with
    /// the blob's last index ends the request. A [`PeerBlob::Missing`] may take the place of any
    /// of them, and ends the request there.
    ///
    /// `first` is 0 for a whole blob. It is higher when the requester already holds the chunks
    /// before it: from another link, or from a request that ended early.
    ///
    /// A requester asks for the bytes of a blob of more than one chunk only when it holds the
    /// blob's values, or has asked this peer for them in a request it sent before this one.
    /// Answers come in the order of the requests, so it then holds the values before the first
    /// chunk arrives, and is never sent a chunk it cannot check. If that earlier request ends
    /// with `Missing`, it cancels this one.
    ///
    /// A `Get` whose `blob.len` is 0 or more than [`MAX_BLOB_LEN`], or whose `first` is not a
    /// chunk of the blob, does not decode.
    Get {
        /// The request's id.
        id: u32,
        /// The blob. See [`PeerBlob::GetHashes`].
        blob: BlobRef,
        /// The index of the first chunk wanted.
        first: u32,
    },
    /// One chunk of a blob, in answer to a [`PeerBlob::Get`].
    ///
    /// The requester checks that `index` is the next it is due (`first`, then one more each
    /// time) and that [`verify_chunk`] passes for the blob's length and the chunk's value: the
    /// blob's name for a blob of one chunk, and otherwise the value from a list that merged to
    /// the name. If either fails, the server has broken the protocol. A chunk that passes is the
    /// true bytes of the blob at that place, and the requester keeps it whatever becomes of the
    /// request.
    ///
    /// A `Chunk` with no data or more than [`BLOB_CHUNK_LEN`] bytes, or with an index of
    /// [`MAX_BLOB_CHUNKS`] or more, does not decode.
    Chunk {
        /// The id of the request this answers.
        id: u32,
        /// Which chunk of the blob this is, counted from 0.
        index: u32,
        /// The chunk's bytes: exactly [`chunk_len`] of them.
        #[serde(with = "crate::serde_bytes_vec")]
        data: Vec<u8>,
    },
    /// The requester gives up a request. It ends at once for the requester, which may open
    /// another in its place straight away: the `Cancel` reaches the server before the new
    /// request does. The server sends nothing more for it and answers nothing. What it had sent
    /// already still arrives: see [`PeerBlob`] for what the requester does with that.
    Cancel {
        /// The id of the request given up.
        id: u32,
    },
    /// The server does not hold a blob of that name and that length, or will not serve it to
    /// this peer. It does not say which. It ends the request, and may come in place of the
    /// `Hashes` or of any `Chunk`; the chunks that came before it stand.
    ///
    /// It is not an error and the link stays as it is: a host answers it to a peer it does not
    /// know as a visitor yet, and for a manifest it has since replaced.
    ///
    /// A host sends a [`PeerReliable::Scene`](crate::PeerReliable::Scene) whenever what it
    /// serves a peer has changed, so that is the sign to ask again. A requester that is answered
    /// `Missing` asks that peer for that blob again only once it has received a `Scene` from the
    /// peer since it sent the request that was answered. The `Scene` may have arrived before the
    /// `Missing` did: the two travel on different channels, and a `Missing` that the server sent
    /// first can arrive last. Without this rule a requester would ask in a loop, and with a
    /// stricter one it would wait for a `Scene` that has already come.
    ///
    /// For a person's file the sign is their next statement. A requester asks for the same file
    /// of the same peer without one only after it has waited, ten seconds or longer.
    Missing {
        /// The id of the request this answers.
        id: u32,
    },
}

impl PeerBlob {
    /// Whether every length and index in the message is one that some blob can have. A message
    /// for which this is false does not decode.
    fn within_limits(&self) -> bool {
        match self {
            Self::GetHashes { blob, .. } => blob.len_allowed() && blob.chunk_count() > 1,
            Self::Hashes { values, .. } => (2..=MAX_BLOB_CHUNKS).contains(&values.len()),
            Self::Get { blob, first, .. } => blob.len_allowed() && *first < blob.chunk_count(),
            Self::Chunk { index, data, .. } => {
                (*index as usize) < MAX_BLOB_CHUNKS && (1..=BLOB_CHUNK_LEN).contains(&data.len())
            }
            Self::Cancel { .. } | Self::Missing { .. } => true,
        }
    }
}

impl Message for PeerBlob {
    const MAX_LEN: usize = MAX_PEER_BLOB_LEN;

    /// Decodes a message, rejecting one that is too long, malformed, or followed by extra bytes,
    /// and one that holds a length or an index no blob can have (see each variant).
    fn decode(bytes: &[u8]) -> Result<Self, DecodeError> {
        if bytes.len() > Self::MAX_LEN {
            return Err(DecodeError::TooLong { len: bytes.len(), limit: Self::MAX_LEN });
        }
        match postcard::take_from_bytes::<Self>(bytes) {
            Ok((message, [])) if message.within_limits() => Ok(message),
            _ => Err(DecodeError::Malformed),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const C: usize = BLOB_CHUNK_LEN;
    const MIB: usize = 1 << 20;

    /// xorshift64*: a fixed stream, so that every run tests the same things.
    struct Rng(u64);

    impl Rng {
        fn next(&mut self) -> u64 {
            self.0 ^= self.0 >> 12;
            self.0 ^= self.0 << 25;
            self.0 ^= self.0 >> 27;
            self.0.wrapping_mul(0x2545_F491_4F6C_DD1D)
        }

        fn below(&mut self, n: usize) -> usize {
            (self.next() % n as u64) as usize
        }

        fn bytes(&mut self, len: usize) -> Vec<u8> {
            let mut out = vec![0u8; len];
            for word in out.chunks_mut(8) {
                let random = self.next().to_le_bytes();
                word.copy_from_slice(&random[..word.len()]);
            }
            out
        }
    }

    /// BLAKE3's own test input: byte `i` is `i % 251`.
    fn test_input(len: usize) -> Vec<u8> {
        (0..len).map(|i| (i % 251) as u8).collect()
    }

    fn hex(bytes: &[u8; 32]) -> String {
        blake3::Hash::from_bytes(*bytes).to_hex().to_string()
    }

    fn name(data: &[u8]) -> [u8; 32] {
        *blake3::hash(data).as_bytes()
    }

    /// The chaining value of `data` as the subtree at `offset`, straight from BLAKE3.
    fn chaining_value(offset: usize, data: &[u8]) -> [u8; 32] {
        let mut hasher = blake3::Hasher::new();
        hasher.set_input_offset(offset as u64);
        hasher.update(data);
        hasher.finalize_non_root()
    }

    /// The chunk of `data` at `index`, as a blob of `len` bytes would have it.
    fn chunk(data: &[u8], index: usize, len: usize) -> &[u8] {
        &data[index * C..len.min((index + 1) * C)]
    }

    /// The lengths the scheme is tried at: around BLAKE3's own chunk, around one, two and three
    /// of ours, around a megabyte, the largest blob, and a few hundred from a fixed seed that
    /// are spread over every size from a byte to the largest blob.
    fn lengths() -> Vec<usize> {
        let mut lengths = vec![
            1,
            1023,
            1024,
            1025,
            C - 1,
            C,
            C + 1,
            2 * C,
            2 * C + 1,
            3 * C + 5,
            MIB,
            MIB + 1,
            MAX_BLOB_LEN as usize,
        ];
        let mut rng = Rng(0x6d76_2f62_6c6f_6221);
        for _ in 0..300 {
            let bits = 1 + rng.below(24);
            lengths.push(1 + rng.below(1 << bits));
        }
        lengths
    }

    #[test]
    fn the_chunk_size_is_a_power_of_two_of_blake3s_own_chunks_and_divides_the_largest_blob() {
        assert_eq!(C % blake3::CHUNK_LEN, 0);
        assert!((C / blake3::CHUNK_LEN).is_power_of_two());
        assert_eq!(MAX_BLOB_LEN as usize % C, 0);
        assert_eq!(MAX_BLOB_CHUNKS, 1024);
        // What BLAKE3 itself says of subtrees: one that starts at any multiple of our chunk may
        // be at least a chunk long.
        for index in 1..=2048u64 {
            let most = blake3::hazmat::max_subtree_len(index * C as u64).unwrap();
            assert!(most >= C as u64, "chunk {index}");
        }
    }

    #[test]
    fn a_blob_is_cut_into_full_chunks_and_a_last_one_of_what_is_left() {
        let c = C as u32;
        assert_eq!(chunk_count(0), 0);
        assert_eq!(chunk_count(1), 1);
        assert_eq!(chunk_count(c), 1);
        assert_eq!(chunk_count(c + 1), 2);
        assert_eq!(chunk_count(MAX_BLOB_LEN), MAX_BLOB_CHUNKS as u32);
        assert_eq!(chunk_count(u32::MAX), 262_144);
        assert_eq!(chunk_len(0, 0), None);
        assert_eq!(chunk_len(0, 1), Some(1));
        assert_eq!(chunk_len(1, 1), None);
        assert_eq!(chunk_len(0, c), Some(C));
        assert_eq!(chunk_len(0, c + 1), Some(C));
        assert_eq!(chunk_len(1, c + 1), Some(1));
        assert_eq!(chunk_len(2, c + 1), None);
        assert_eq!(chunk_len(3, 3 * c + 5), Some(5));
        assert_eq!(chunk_len(1023, MAX_BLOB_LEN), Some(C));
        assert_eq!(chunk_len(1024, MAX_BLOB_LEN), None);
        assert_eq!(chunk_len(262_143, u32::MAX), Some(C - 1));
        assert_eq!(chunk_len(u32::MAX, u32::MAX), None);
    }

    #[test]
    fn a_reference_is_made_for_one_byte_to_the_largest_blob_and_for_nothing_else() {
        let data = vec![7u8; MAX_BLOB_LEN as usize + 1];
        assert_eq!(BlobRef::of(&[]), None);
        assert_eq!(BlobRef::of(&data[..1]), Some(BlobRef { hash: name(&data[..1]), len: 1 }));
        let largest = BlobRef::of(&data[..MAX_BLOB_LEN as usize]).unwrap();
        assert_eq!(largest, BlobRef { hash: name(&data[..MAX_BLOB_LEN as usize]), len: MAX_BLOB_LEN });
        assert_eq!(largest.chunk_count(), 1024);
        assert_eq!(BlobRef::of(&data), None);
        assert!(!BlobRef { hash: [0; 32], len: 0 }.len_allowed());
        assert!(BlobRef { hash: [0; 32], len: 1 }.len_allowed());
        assert!(BlobRef { hash: [0; 32], len: MAX_BLOB_LEN }.len_allowed());
        assert!(!BlobRef { hash: [0; 32], len: MAX_BLOB_LEN + 1 }.len_allowed());
    }

    #[test]
    fn the_values_of_a_blob_merge_to_its_blake3_hash_and_every_chunk_passes_against_them() {
        let data = Rng(1).bytes(MAX_BLOB_LEN as usize);
        for len in lengths() {
            let blob = &data[..len];
            let reference = BlobRef::of(blob).unwrap();
            assert_eq!(reference.hash, name(blob));
            let values = chunk_values(blob);
            assert_eq!(values.len(), len.div_ceil(C), "len {len}");
            assert_eq!(root_from_values(&values, len as u32), Some(reference.hash), "len {len}");
            // What a requester ends up with, knowing the reference alone: every chunk passes by
            // itself, and together they are the blob.
            let mut held = Vec::with_capacity(len);
            for (index, value) in values.iter().enumerate() {
                let piece = chunk(blob, index, len);
                assert_eq!(chunk_len(index as u32, len as u32), Some(piece.len()));
                assert!(verify_chunk(index as u32, piece, value, len as u32), "len {len} chunk {index}");
                held.extend_from_slice(piece);
            }
            assert_eq!(BlobRef::of(&held), Some(reference), "len {len}");
        }
    }

    #[test]
    fn the_values_merge_to_the_blake3_hash_for_every_number_of_chunks_up_to_65() {
        // Every shape of tree of up to seven levels, each with a full last chunk and a short one.
        let mut rng = Rng(2);
        let data = rng.bytes(65 * C);
        for count in 1..=65 {
            for len in [count * C, (count - 1) * C + 1 + rng.below(C - 1)] {
                let blob = &data[..len];
                assert_eq!(root_from_values(&chunk_values(blob), len as u32), Some(name(blob)), "len {len}");
            }
        }
    }

    /// The other way to build the same tree, as BLAKE3's own tests do: pair up neighbours layer
    /// by layer and let an odd one out move up as it is.
    fn root_by_layers(values: &[[u8; 32]]) -> [u8; 32] {
        let mut layer = values.to_vec();
        if layer.len() == 1 {
            return layer[0];
        }
        while layer.len() > 2 {
            let mut next: Vec<[u8; 32]> =
                layer.as_chunks::<2>().0.iter().map(|[a, b]| merge_subtrees_non_root(a, b, Mode::Hash)).collect();
            if layer.len() % 2 == 1 {
                next.push(*layer.last().unwrap());
            }
            layer = next;
        }
        *merge_subtrees_root(&layer[0], &layer[1], Mode::Hash).as_bytes()
    }

    #[test]
    fn splitting_at_the_largest_power_of_two_and_pairing_layer_by_layer_build_the_same_tree() {
        // The shape depends on the number of values alone, so any values will do, and every
        // number of chunks a blob can have is tried, and one more.
        let mut rng = Rng(3);
        let values: Vec<[u8; 32]> = (0..=MAX_BLOB_CHUNKS).map(|_| rng.bytes(32).try_into().unwrap()).collect();
        for count in 1..=MAX_BLOB_CHUNKS + 1 {
            let len = ((count - 1) * C + 1) as u32;
            assert_eq!(root_from_values(&values[..count], len), Some(root_by_layers(&values[..count])), "{count}");
        }
    }

    #[test]
    fn a_blob_of_at_most_one_chunk_is_checked_with_its_plain_hash() {
        let data = Rng(4).bytes(C + 1);
        for len in [1, 2, 63, 64, 65, 1023, 1024, 1025, 2048, 2049, C - 1, C] {
            let blob = &data[..len];
            let name = name(blob);
            assert_eq!(chunk_values(blob), vec![name], "len {len}");
            assert_eq!(root_from_values(&[name], len as u32), Some(name));
            assert!(verify_chunk(0, blob, &name, len as u32));
            // The chaining value of the same bytes is another value, and does not pass.
            let not_root = chaining_value(0, blob);
            assert_ne!(not_root, name, "len {len}");
            assert!(!verify_chunk(0, blob, &not_root, len as u32));
        }
        // The same 16384 bytes as chunk 0 of a longer blob are checked against the chaining
        // value, and never against their plain hash.
        let first = &data[..C];
        assert!(verify_chunk(0, first, &chaining_value(0, first), C as u32 + 1));
        assert!(!verify_chunk(0, first, &name(first), C as u32 + 1));
        assert_eq!(chunk_values(&data)[0], chaining_value(0, first));
    }

    #[test]
    fn one_flipped_bit_fails_its_own_chunk_and_no_other() {
        let mut rng = Rng(5);
        let data = rng.bytes(MAX_BLOB_LEN as usize);
        for len in lengths() {
            let values = chunk_values(&data[..len]);
            let mut bad = data[..len].to_vec();
            let byte = rng.below(len);
            let bit = 1u8 << rng.below(8);
            bad[byte] ^= bit;
            for (index, value) in values.iter().enumerate() {
                let passes = verify_chunk(index as u32, chunk(&bad, index, len), value, len as u32);
                assert_eq!(passes, index != byte / C, "len {len}, bit flipped in byte {byte}, chunk {index}");
            }
            // Seen from the other side: the flip changes that chunk's value and no other, and
            // the values no longer merge to the name.
            let bad_values = chunk_values(&bad);
            for index in 0..values.len() {
                assert_eq!(bad_values[index] == values[index], index != byte / C);
            }
            assert_ne!(root_from_values(&bad_values, len as u32), Some(name(&data[..len])));
        }
    }

    #[test]
    fn every_single_bit_of_a_small_blob_counts() {
        let data = Rng(6).bytes(C + 3);
        for len in [1, 1025, C, C + 3] {
            let values = chunk_values(&data[..len]);
            let mut bad = data[..len].to_vec();
            for byte in 0..len {
                for bit in 0..8 {
                    bad[byte] ^= 1 << bit;
                    let index = byte / C;
                    assert!(!verify_chunk(index as u32, chunk(&bad, index, len), &values[index], len as u32));
                    bad[byte] ^= 1 << bit;
                }
            }
        }
    }

    #[test]
    fn a_chunk_passes_at_its_own_index_only() {
        // All zeros, so every full chunk has the same bytes. Each still has its own value.
        let count = 19;
        let data = vec![0u8; (count - 1) * C + 9];
        let len = data.len();
        let values = chunk_values(&data);
        for i in 0..count {
            for j in 0..count {
                assert_eq!(values[i] == values[j], i == j);
                let passes = verify_chunk(j as u32, chunk(&data, i, len), &values[i], len as u32);
                assert_eq!(passes, i == j, "chunk {i} offered as chunk {j}");
            }
        }
    }

    #[test]
    fn a_chunk_of_any_wrong_length_fails_and_nothing_panics() {
        let data = Rng(7).bytes(9 * C);
        for len in [1, 5, C - 1, C, C + 1, 2 * C, 3 * C + 5, 8 * C, 8 * C + 1] {
            let values = chunk_values(&data[..len]);
            // Two indexes past the end as well: the blob has no such chunk.
            for index in 0..values.len() + 2 {
                let expected = values.get(index).copied().unwrap_or([0; 32]);
                let right = chunk_len(index as u32, len as u32);
                let start = (index * C).min(data.len());
                for given in [0, 1, 1023, 1024, C - 1, C, C + 1, 2 * C, 2 * C + 1, 4 * C, 8 * C] {
                    let got = &data[start..(start + given).min(data.len())];
                    let passes = verify_chunk(index as u32, got, &expected, len as u32);
                    assert_eq!(passes, right == Some(got.len()), "len {len} chunk {index} given {}", got.len());
                }
            }
        }
        assert!(!verify_chunk(0, &[], &name(&[]), 0));
        assert!(!verify_chunk(u32::MAX, &data[..C], &[0; 32], u32::MAX));
    }

    /// Why the length is checked before anything is hashed: this is what BLAKE3 does with one
    /// byte too many where no larger subtree fits.
    #[test]
    #[should_panic(expected = "contains at most 16384 bytes")]
    fn blake3_itself_panics_on_a_chunk_that_is_too_long_for_its_place() {
        chaining_value(C, &vec![0u8; C + 1]);
    }

    /// And where a larger subtree does fit, it gives the value of that other node without a
    /// word.
    #[test]
    fn blake3_itself_takes_a_chunk_that_is_too_long_for_the_node_above_it() {
        let data = Rng(8).bytes(4 * C);
        let values = chunk_values(&data);
        let above = merge_subtrees_non_root(&values[2], &values[3], Mode::Hash);
        assert_eq!(chaining_value(2 * C, &data[2 * C..]), above);
        assert!(!verify_chunk(2, &data[2 * C..], &above, 4 * C as u32));
    }

    #[test]
    fn values_of_the_wrong_number_stand_for_nothing() {
        let data = Rng(9).bytes(5 * C);
        for real in [1, C, C + 1, 2 * C, 3 * C + 5, 4 * C, 5 * C] {
            let values = chunk_values(&data[..real]);
            assert_eq!(root_from_values(&values, real as u32), Some(name(&data[..real])));
            assert_eq!(root_from_values(&values[..values.len() - 1], real as u32), None);
            let mut more = values.clone();
            more.push([0; 32]);
            assert_eq!(root_from_values(&more, real as u32), None);
            assert_eq!(root_from_values(&[], real as u32), None);
            // The true values of one blob, held against a length with another number of chunks.
            for claimed in [1, C, C + 1, 2 * C, 2 * C + 1, 3 * C, 4 * C, 4 * C + 1, 5 * C, 6 * C] {
                if claimed.div_ceil(C) != real.div_ceil(C) {
                    assert_eq!(root_from_values(&values, claimed as u32), None, "real {real} claimed {claimed}");
                }
            }
        }
        assert_eq!(chunk_values(&[]), Vec::<[u8; 32]>::new());
        assert_eq!(root_from_values(&[], 0), None);
        assert_eq!(root_from_values(&[name(&[])], 0), None);
    }

    #[test]
    fn a_false_length_with_the_right_number_of_chunks_passes_the_values_and_is_caught_at_the_last_chunk() {
        let data = Rng(10).bytes(3 * C);
        let real = 2 * C + 7232;
        let blob = &data[..real];
        let values = chunk_values(blob);
        for claimed in [real - 1, real + 1, 2 * C + 1, 3 * C] {
            // The values say nothing of where the last chunk ends.
            assert_eq!(root_from_values(&values, claimed as u32), Some(name(blob)));
            assert!(verify_chunk(0, chunk(blob, 0, real), &values[0], claimed as u32));
            assert!(verify_chunk(1, chunk(blob, 1, real), &values[1], claimed as u32));
            // The true last chunk is not as long as the false length wants it.
            assert!(!verify_chunk(2, chunk(blob, 2, real), &values[2], claimed as u32));
            // And bytes that are as long do not have the value: the true ones cut short, padded
            // with anything, or followed by what followed them in the file they were cut from.
            for pad in [0u8, 0x80, 0xff] {
                let mut last = chunk(blob, 2, real).to_vec();
                last.resize(claimed - 2 * C, pad);
                assert!(!verify_chunk(2, &last, &values[2], claimed as u32));
            }
            assert!(!verify_chunk(2, &data[2 * C..claimed], &values[2], claimed as u32));
        }
    }

    #[test]
    fn made_up_values_for_a_false_length_can_merge_to_the_name_but_then_no_chunk_passes() {
        let data = Rng(11).bytes(4 * C);
        let c = C as u32;

        // Four chunks, said to be two: the two nodes above the chunks are given as the values.
        let blob = &data[..4 * C];
        let values = chunk_values(blob);
        let made_up = [
            merge_subtrees_non_root(&values[0], &values[1], Mode::Hash),
            merge_subtrees_non_root(&values[2], &values[3], Mode::Hash),
        ];
        for claimed in [c + 1, 2 * c] {
            assert_eq!(root_from_values(&made_up, claimed), Some(name(blob)));
            let last = chunk_len(1, claimed).unwrap();
            assert!(!verify_chunk(0, &blob[..C], &made_up[0], claimed));
            assert!(!verify_chunk(0, &blob[..2 * C], &made_up[0], claimed));
            assert!(!verify_chunk(1, &blob[C..C + last], &made_up[1], claimed));
            assert!(!verify_chunk(1, &blob[2 * C..2 * C + last], &made_up[1], claimed));
        }

        // Two chunks, said to be four: the halves of each chunk are given as the values.
        let blob = &data[..2 * C];
        let half = C / 2;
        let made_up: Vec<[u8; 32]> =
            (0..4).map(|i| chaining_value(i * half, &blob[i * half..(i + 1) * half])).collect();
        for claimed in [3 * c + 1, 4 * c] {
            assert_eq!(root_from_values(&made_up, claimed), Some(name(blob)));
            for index in 0..4usize {
                let wanted = chunk_len(index as u32, claimed).unwrap();
                // Neither the true bytes at the place the requester believes it is asking for,
                if index * C + wanted <= blob.len() {
                    let there = &blob[index * C..index * C + wanted];
                    assert!(!verify_chunk(index as u32, there, &made_up[index], claimed));
                }
                // nor the bytes the value was made from, padded to the length wanted.
                let mut padded = blob[index * half..(index + 1) * half].to_vec();
                padded.resize(wanted, 0);
                assert!(!verify_chunk(index as u32, &padded, &made_up[index], claimed));
            }
        }

        // One chunk of 16384 bytes, said to be two chunks: its halves are given as the values.
        let blob = &data[..C];
        let made_up = [chaining_value(0, &blob[..half]), chaining_value(half, &blob[half..])];
        for claimed in [c + 1, 2 * c] {
            assert_eq!(root_from_values(&made_up, claimed), Some(name(blob)));
            assert!(!verify_chunk(0, blob, &made_up[0], claimed));
            assert!(!verify_chunk(0, blob, &name(blob), claimed));
        }
    }

    #[test]
    fn fixed_blobs_give_the_names_and_values_that_the_docs_of_a_blob_reference_give() {
        // One chunk: the value is the name.
        let blob = test_input(C);
        let values = chunk_values(&blob);
        assert_eq!(values.len(), 1);
        assert_eq!(hex(&values[0]), "f875d6646de28985646f34ee13be9a576fd515f76b5b0a26bb324735041ddde4");
        assert_eq!(blake3::hash(&blob).to_hex().as_str(), hex(&values[0]));

        // Two chunks, the second of one byte.
        let blob = test_input(C + 1);
        let values = chunk_values(&blob);
        assert_eq!(
            values.iter().map(hex).collect::<Vec<_>>(),
            [
                "5384f9b342c6cb86badedcbe662b0e980476a8db17db3cc1f13b19329749ab1f",
                "7eec20c857faf93c8102396e3b2ea90bcdf693ebd5cbd77211e5f606d72bc1a5",
            ]
        );
        let root = root_from_values(&values, blob.len() as u32).unwrap();
        assert_eq!(hex(&root), "1dabe216be2578830263b049de1639f39f05a4da616b9b78c7a5e4e41662fd1f");
        assert_eq!(blake3::hash(&blob).to_hex().as_str(), hex(&root));

        // Five chunks, the last of five bytes.
        let blob = test_input(4 * C + 5);
        let values = chunk_values(&blob);
        assert_eq!(
            values.iter().map(hex).collect::<Vec<_>>(),
            [
                "5384f9b342c6cb86badedcbe662b0e980476a8db17db3cc1f13b19329749ab1f",
                "406632eceb31aa6735f072ad0554f5963f4082b5139978455b44f67732cf949d",
                "bccbba6c1168012dc733c21a85cc8500576e28489a119e848307770260b3c87f",
                "762831a5a6c2ca9fad845da11b211517d966e798daa3de1a9cb06e2e61cbf785",
                "d8cad456e78f93b11fdd2d263f1d3b0374000075f15bd9db7467532d976e7df9",
            ]
        );
        let root = root_from_values(&values, blob.len() as u32).unwrap();
        assert_eq!(hex(&root), "37dbf8f8403b7e2c8f49901b543cfd6d153f6d78400533d16f5fdcfa0541d8ae");
        assert_eq!(blake3::hash(&blob).to_hex().as_str(), hex(&root));
        // The tree the docs draw: ((0 1) (2 3)) 4.
        let pair = |a: usize, b: usize| merge_subtrees_non_root(&values[a], &values[b], Mode::Hash);
        let left = merge_subtrees_non_root(&pair(0, 1), &pair(2, 3), Mode::Hash);
        assert_eq!(*merge_subtrees_root(&left, &values[4], Mode::Hash).as_bytes(), root);
    }

    fn blob_ref(len: u32) -> BlobRef {
        BlobRef { hash: [0xab; 32], len }
    }

    #[test]
    fn every_blob_message_survives_encoding() {
        let messages = [
            PeerBlob::GetHashes { id: 1, blob: blob_ref(C as u32 + 1) },
            PeerBlob::GetHashes { id: u32::MAX, blob: blob_ref(MAX_BLOB_LEN) },
            PeerBlob::Hashes { id: 2, values: vec![[1; 32], [2; 32]] },
            PeerBlob::Get { id: 3, blob: blob_ref(1), first: 0 },
            PeerBlob::Get { id: 4, blob: blob_ref(MAX_BLOB_LEN), first: 1023 },
            PeerBlob::Chunk { id: 5, index: 0, data: vec![9] },
            PeerBlob::Chunk { id: 6, index: 1023, data: (0..C).map(|i| i as u8).collect() },
            PeerBlob::Cancel { id: 7 },
            PeerBlob::Missing { id: u32::MAX },
        ];
        for message in messages {
            assert_eq!(PeerBlob::decode(&message.encode()), Ok(message));
        }
    }

    #[test]
    fn the_largest_hashes_is_the_largest_blob_message_and_the_largest_chunk_is_half_of_it() {
        let hashes = PeerBlob::Hashes { id: u32::MAX, values: vec![[0xff; 32]; MAX_BLOB_CHUNKS] }.encode();
        assert_eq!(hashes.len(), MAX_PEER_BLOB_LEN);
        assert_eq!(hashes.len(), 32_776);
        assert!(PeerBlob::decode(&hashes).is_ok());

        let chunk = PeerBlob::Chunk { id: u32::MAX, index: MAX_BLOB_CHUNKS as u32 - 1, data: vec![0xff; C] }.encode();
        assert_eq!(chunk.len(), C + 11);
        assert!(chunk.len() <= MAX_PEER_BLOB_LEN);
        assert!(PeerBlob::decode(&chunk).is_ok());

        // The requests and the two short answers are a few bytes.
        let get = PeerBlob::Get { id: u32::MAX, blob: blob_ref(MAX_BLOB_LEN), first: 1023 }.encode();
        assert_eq!(get.len(), 44);
        assert_eq!(PeerBlob::GetHashes { id: u32::MAX, blob: blob_ref(MAX_BLOB_LEN) }.encode().len(), 42);
        assert_eq!(PeerBlob::Cancel { id: u32::MAX }.encode().len(), 6);
        assert_eq!(PeerBlob::Missing { id: u32::MAX }.encode().len(), 6);

        let long = vec![0u8; MAX_PEER_BLOB_LEN + 1];
        assert_eq!(
            PeerBlob::decode(&long),
            Err(DecodeError::TooLong { len: MAX_PEER_BLOB_LEN + 1, limit: MAX_PEER_BLOB_LEN })
        );
    }

    #[test]
    fn a_blob_message_with_a_length_or_an_index_no_blob_can_have_does_not_decode() {
        let c = C as u32;
        let refused = [
            // The values of a blob of one chunk, of no blob, and of one over the limit.
            PeerBlob::GetHashes { id: 1, blob: blob_ref(c) },
            PeerBlob::GetHashes { id: 1, blob: blob_ref(0) },
            PeerBlob::GetHashes { id: 1, blob: blob_ref(MAX_BLOB_LEN + 1) },
            // A list of values that no blob of more than one chunk has.
            PeerBlob::Hashes { id: 1, values: vec![] },
            PeerBlob::Hashes { id: 1, values: vec![[0; 32]] },
            // The bytes of no blob, of one over the limit, and from a chunk the blob has not.
            PeerBlob::Get { id: 1, blob: blob_ref(0), first: 0 },
            PeerBlob::Get { id: 1, blob: blob_ref(MAX_BLOB_LEN + 1), first: 0 },
            PeerBlob::Get { id: 1, blob: blob_ref(c), first: 1 },
            PeerBlob::Get { id: 1, blob: blob_ref(MAX_BLOB_LEN), first: 1024 },
            // A chunk with nothing in it, with too much, and beyond the largest blob.
            PeerBlob::Chunk { id: 1, index: 0, data: vec![] },
            PeerBlob::Chunk { id: 1, index: 0, data: vec![0; C + 1] },
            PeerBlob::Chunk { id: 1, index: 1024, data: vec![0; 1] },
        ];
        for message in refused {
            assert_eq!(PeerBlob::decode(&message.encode()), Err(DecodeError::Malformed), "{message:?}");
        }
        // One value more than the largest blob has is over the size limit already.
        let hashes = PeerBlob::Hashes { id: 1, values: vec![[0; 32]; MAX_BLOB_CHUNKS + 1] }.encode();
        assert!(matches!(PeerBlob::decode(&hashes), Err(DecodeError::TooLong { .. })));

        // The nearest messages that are allowed.
        let allowed = [
            PeerBlob::GetHashes { id: 1, blob: blob_ref(c + 1) },
            PeerBlob::Hashes { id: 1, values: vec![[0; 32]; 2] },
            PeerBlob::Get { id: 1, blob: blob_ref(c), first: 0 },
            PeerBlob::Get { id: 1, blob: blob_ref(c + 1), first: 1 },
            PeerBlob::Chunk { id: 1, index: 1023, data: vec![0; C] },
        ];
        for message in allowed {
            assert_eq!(PeerBlob::decode(&message.encode()), Ok(message));
        }

        let mut trailing = PeerBlob::Cancel { id: 1 }.encode();
        trailing.push(0);
        assert_eq!(PeerBlob::decode(&trailing), Err(DecodeError::Malformed));
        assert_eq!(PeerBlob::decode(&[]), Err(DecodeError::Malformed));
        assert_eq!(PeerBlob::decode(&[6, 0]), Err(DecodeError::Malformed));
    }
}
