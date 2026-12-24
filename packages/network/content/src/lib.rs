//! The content of blocks as a state machine with no I/O.
//!
//! [`Content`] is both ends of the content protocol in `mv-proto`: the host's side, which names
//! its [`Manifest`] to its visitors ([`PeerReliable::Scene`](mv_proto::PeerReliable::Scene)) and
//! serves them its blobs, and the visitor's side, which fetches a host's manifest and blobs and
//! checks every byte ([`PeerBlob`]). One machine does both, because one peer can host a block
//! and visit others at once. It is written "sans-IO" in the shape of `mv-client-core`, beside
//! which it runs: it owns no socket, clock or random number. The caller feeds it what happened
//! together with the current time, and drains [`ContentOutput`]s that say what to send.
//!
//! # How to drive it
//!
//! 1. Call the method for each thing that happens. Every method takes `now_ms`, Unix time in
//!    milliseconds. The clock may be set back: what is left of every wait stays what it was.
//! 2. After every call, drain [`Content::poll_output`] until it returns `None` and act on each
//!    output in order. A driver that keeps blobs for longer than the machine lives drains
//!    [`Content::poll_store`] too (see *A store that outlives the machine*).
//! 3. Call [`Content::tick`] no later than [`Content::next_deadline_ms`]. Ask for the deadline
//!    again after every call, because any call can move it.
//!
//! # What the driver tells it
//!
//! The machine owns no link and no visit. `mv-client-core` does, and the driver passes its events
//! on as they come, each to one method:
//!
//! | `ClientEvent` of `mv-client-core` | Method |
//! |---|---|
//! | `PeerJoined`, `PeerLeft` | [`Content::peer_joined`], [`Content::peer_left`] |
//! | `VisitStarted`, `VisitOver` | [`Content::visit_started`], [`Content::visit_over`] |
//! | `VisitorJoined`, `VisitorLeft` | [`Content::visitor_joined`], [`Content::visitor_left`] |
//! | `PeerScene` | [`Content::scene_received`] |
//! | `PeerFiles`, for a driver that can download | [`Content::downloads_offered`] |
//!
//! What arrives on a link's `blob` channel goes to [`Content::blob_received`] as the bytes it
//! is, and how much of what this machine sent on that channel is still queued goes to
//! [`Content::blob_backlog`] (see *Back-pressure*). In the other direction the driver hands
//! [`ContentOutput::SendScene`] to the client's `send_scene`, [`ContentOutput::SendBlob`] to the
//! transport's `blob` channel, and [`ContentOutput::CloseLink`] to the client's `close_peer`.
//!
//! The three pairs are independent and come in any order: a peer can be a visitor before its
//! link is joined, a scene can arrive before the node says the visit began, and each can end and
//! begin again while the others stand. The machine acts on what holds together at each moment.
//! A new link starts fresh requests and needs a new scene announcement. Within
//! a visit, verified chunks can resume if the host names the same manifest.
//!
//! # Hosting
//!
//! [`Content::set_scene`] puts a manifest and its blobs in force, and [`Content::clear_scene`]
//! takes them out.
//!
//! * **Pointing.** The machine sends `Scene` as [`PeerReliable::Scene`](mv_proto::PeerReliable::Scene)
//!   rules: to a peer each time "joined and a visitor" comes to hold, and to every such peer
//!   when the scene changes. With no scene in force it names `None`.
//! * **Serving.** It answers the requests of a link in the order they arrived, one after the
//!   other, as [`PeerBlob`] rules. A request is served only while its peer is a visitor and
//!   the blob is the manifest in force or one that manifest lists, at the length given. This is
//!   asked before every message, so a request ends with [`PeerBlob::Missing`] at once when a
//!   reload drops its blob or its peer stops being a visitor, wherever in the blob it stands.
//! * **One upload rate.** [`ContentConfig::upload_bytes_per_s`] is shared by all visitors. It
//!   is a token bucket that every `Hashes` and `Chunk` message is paid from, by its whole
//!   length. The peers that can take a message are served in turn, one message each, in the
//!   order of their keys, so that no visitor takes the rate from the others. When the bucket
//!   cannot pay for the message whose turn it is, nobody is served until it can: a small
//!   message does not overtake a large one, which would otherwise wait for ever. `Missing`
//!   costs nothing and waits for no turn, and what a person rides goes before all else that is
//!   paid for (see *A person's files*).
//! * **What breaks the protocol** is what [`PeerBlob`] lists for a server: bytes that do not
//!   decode, a request whose id is not higher than the last, and one request more than
//!   [`MAX_BLOB_REQUESTS`] open.
//!
//! # Visiting
//!
//! The machine remembers the last scene each joined peer named, and acts on it while this
//! client is a visitor of that peer's block. Acting on a scene is a **fetch**:
//!
//! 1. It refuses a manifest whose length is 0 or over [`MAX_MANIFEST_LEN`] before it asks for
//!    anything ([`SceneRefusal::ManifestLen`]).
//! 2. It fetches the manifest, unless the cache holds it, and decodes it with
//!    [`Manifest::decode`]. A manifest that does not decode is refused
//!    ([`SceneRefusal::Manifest`]).
//! 3. It refuses a manifest whose blobs add up to more than
//!    [`ContentConfig::scene_budget_bytes`], before it asks for any of them
//!    ([`SceneRefusal::OverBudget`]).
//! 4. It reports the scene ([`ContentEvent::SceneKnown`]) and fetches the blobs the cache does
//!    not hold, in the order the manifest lists them, with at most [`MAX_BLOB_REQUESTS`]
//!    requests open. For a blob of more than one chunk it sends
//!    [`PeerBlob::GetHashes`] and [`PeerBlob::Get`] back to back.
//! 5. It checks every answer with `mv-proto`'s own functions as it arrives. Bytes that failed a
//!    check, or were not checked, are never kept: the link is closed instead
//!    ([`ContentOutput::CloseLink`]). A blob enters the cache when its last chunk has passed.
//!    What is held of an unfinished blob is held for its name and its length together, as the
//!    reference gave them: a check holds for the length it was made with
//!    ([`BlobRef`], *What proves the length*), so values and chunks checked for one length are
//!    never used for a reference that gives the same name another.
//!
//! * **A scene that changes mid-fetch.** The machine gives up every open request, fetches the
//!   new manifest, and goes on with what that manifest lists. Chunks it has checked for a blob
//!   the new manifest still lists are kept, and the blob is asked for from the chunk after
//!   them, before the blobs it has nothing of. What the application was told of the old scene
//!   stands until the new one is known or refused.
//! * **A visit that ends, or a host that names no scene.** The machine gives up every open
//!   request and forgets the scene ([`ContentEvent::SceneGone`]). Whole blobs stay in the
//!   cache; chunks of unfinished blobs are dropped.
//! * **`Missing`** is an answer, not an error. As [`PeerBlob::Missing`] rules, the machine asks
//!   again once the host has sent a `Scene` since the request was sent: at once if one has
//!   come already, and when it comes if not. Until then it opens no new request on that link,
//!   also not for a visit that ends and begins again meanwhile: the wait belongs to the link,
//!   not to the fetch. So a host is asked again at most once for each `Scene` it sends, and no
//!   count is needed to bound the retries. A `GetHashes` that ends with `Missing` takes the
//!   `Get` behind it along.
//! * **A host that does not deliver.** When requests are open and no answer has passed its
//!   check for [`ContentConfig::request_timeout_ms`], the machine gives them all up and asks
//!   again [`ContentConfig::retry_ms`] later, for as long as the scene stands. The server
//!   answers one request at a time, so the time is counted for the link, not for each request.
//!   A fetch that has got nowhere for that time, whether its requests ran out or it waits for
//!   a `Scene`, is reported once ([`ContentEvent::SceneStalled`]).
//! * **Late answers.** Answers to a request the machine gave up are dropped unread until an
//!   answer to a later request arrives, as [`PeerBlob`] rules. The machine keeps one number for
//!   this, not a list: the lowest id that may still be answered. A request is given up only
//!   when no older request stays open, so every request that is open was sent after every one
//!   that was given up, and the number is never above the id of the oldest open request.
//! * **What breaks the protocol** is what [`PeerBlob`] lists for a requester, and nothing else.
//!
//! # A person's files
//!
//! Besides a block's content the machine carries what a person has the people around them fetch ([`PeerBlob`], *Who
//! sends what*): one file for what they ride and one for what they look like ([`PersonFile`]). It has nothing to do
//! with visits.
//!
//! * **Serving.** [`Content::set_file`] puts a file of this client's own person in force. Every joined peer is served
//!   it, from the same upload rate as a scene. The driver names it to the others itself, once it is set. The
//!   [`FILES_BEFORE`] that it took the place of are served as well, to whoever heard of one just before.
//! * **Fetching.** The driver says which file it wants of which joined peer ([`Content::want_file`]), one of each kind
//!   of each peer at a time, and hears one of two things of it: [`ContentEvent::FileReady`] with its bytes, which the
//!   machine does not keep, or [`ContentEvent::FileMissed`] if the peer answers `Missing` or nothing of it comes for
//!   [`ContentConfig::request_timeout_ms`]. A file is wanted once its peer has named it on the link, and no sooner:
//!   a peer for whom this client has yet to join hears no request. The machine does not ask again by itself: when to is the driver's to say,
//!   and so is not asking for a file that it has already. A file that is wanted no longer, or of a peer whose link is
//!   gone, is heard of no more.
//! * **What they ride goes first.** A mount is short and its rider is not drawn before it is there, while whoever has
//!   no looks yet wears others. On one link, which is answered in the order of its requests, the requests for the looks
//!   are given up for that of a mount and opened again behind it, from the chunk after those that have come. Among the
//!   links a mount is sent before it would be its peer's turn, once on each link, so that nobody holds the others up by
//!   asking for it again and again.
//! * **Beside a scene.** The requests share the ids and the limits of the link with those for a scene. Neither
//!   waits for the other: a `Missing` for a file holds back no request for a scene, nor the other way round.
//!
//! # Back-pressure
//!
//! A transport queues what it is given on the `blob` channel and says how much is queued
//! (`mv-rtc`: `Links::blob_queued` and `LinkEvent::BlobLow`; a browser: `bufferedAmount` and
//! `bufferedamountlow`). The machine must not read the transport, so it keeps its own count for
//! each link: what the driver last reported with [`Content::blob_backlog`], plus every byte of
//! [`ContentOutput::SendBlob`] it has put out since. It answers a request, and opens one, only
//! while that count is at most [`ContentConfig::backlog_high_bytes`]. What it does is therefore
//! decided by its inputs alone, and the same inputs give the same outputs.
//!
//! The driver reports the transport's queue for a link at two moments:
//!
//! * after it has handed the transport the `SendBlob` outputs for that link that it polled, and
//! * whenever the transport says the queue has run low.
//!
//! The first makes the count exact again, so the machine stops only when the queue really is
//! above the mark. The second starts it again. `backlog_high_bytes` must therefore be at least
//! the transport's low mark, or the transport never reports the queue low after the machine
//! has stopped. With the default the queue of a link never holds more than the mark, one
//! message of the largest size and a few requests, which is under the cap of `mv-rtc`.
//!
//! # The cache
//!
//! Whole, checked blobs are kept in memory by name, for both roles: a blob fetched from one
//! host is not fetched again from another, and what a host serves is read from the same store.
//! The cache counts the bytes of its blobs against [`ContentConfig::cache_budget_bytes`] and,
//! when it is over, drops the blobs used longest ago: stored, named by a scene that became
//! known, or found for a fetch. It never drops a blob of a scene in force: the host's own
//! scene, and every scene this client was told of ([`ContentEvent::SceneKnown`]) and still
//! visits. So the cache can be over its budget by what those scenes pin, and by nothing else.
//!
//! A name holds one blob. Bytes of two lengths cannot both have the same name, short of a
//! collision in BLAKE3, so when a blob has passed its checks and the cache holds another length
//! under its name, the blob just checked takes the entry's place. No input the machine knows of
//! leads there. The rule is kept so that a wrong entry, should a fault ever let one in, does not
//! keep the true blob out for as long as a scene in force lists the name.
//!
//! # A store that outlives the machine
//!
//! The cache ends with the machine. A driver that can keep bytes for longer (a browser, for the
//! next time the page is opened) says so with [`ContentConfig::recall_wait_ms`], and the machine
//! then asks it before it asks a host. It stays the machine that decides what is fetched: the
//! driver keeps and gives back, and judges nothing. What it wants of the store comes out of
//! [`Content::poll_store`] and not among the outputs, so a driver without a store has nothing to
//! carry out and sees no difference at all.
//!
//! * **Recalling.** What a fetch wants and the cache lacks is first asked of the store, in one
//!   [`StoreRequest::Recall`]: the manifest, and once that is known all of its blobs together. The
//!   driver answers each blob by itself with [`Content::recalled`], in any order, also from
//!   within the same turn. One that is not kept is asked of the host at once and waits for no
//!   other, so a driver that knows what it keeps makes nobody wait who has nothing kept. A blob
//!   some chunks of which have arrived is asked of the host alone.
//! * **Nothing is believed.** Bytes that come back go through the same length and the same hash as
//!   bytes from a peer. Any that fail count as not kept, and the driver is told to drop them
//!   ([`StoreRequest::Discard`]). No link is closed over it: the host did nothing.
//! * **A store that does not answer** for `recall_wait_ms` is given up, and what it was asked for is
//!   fetched. Any answer shows that it works, so whoever else waits for it waits that long from then,
//!   but nobody more than [`RECALL_WAITS`] times as long from when they asked: neither a store that
//!   brings one blob at a time nor what is answered for another host holds a block back longer.
//!   Until it answers anything again it is asked nothing more, so a store that hangs costs that
//!   wait once and not once for each block. An answer that comes too late is dropped.
//! * **Keeping.** The manifest of a scene that became known and each of its blobs that is ready is
//!   named in a [`StoreRequest::Keep`] if this host has just sent it, and in a
//!   [`StoreRequest::Used`] if the cache held it, so the driver learns what is still in use. What
//!   has just come from the store is named in neither.
//! * **For whom.** Each request names the host it is about. A host sees what it is asked for, so one
//!   that listed another block's files could read from the silence who had been there. The driver
//!   therefore keeps apart what it keeps for each owner of a block, and answers for a host from that
//!   owner's share alone. It knows the owner: a scene is heard only from a peer that is joined, and
//!   `ClientEvent::PeerJoined` carries the identity its certificate proved, so neither the host's own
//!   word nor a node's is asked. The cache makes no such difference: for as long as the machine lives,
//!   a blob fetched from one host is not asked of another (see *The cache*). That is why a blob the
//!   cache held is not to be kept for the host that named it, which may never have had it: what an
//!   owner's host did send was named in a `Keep` when it came.
//!
//! # Blobs that are had elsewhere too
//!
//! A host far away delivers slowly on the `blob` channel, and may name an address that delivers the same blobs
//! faster ([`PeerReliable::Files`](mv_proto::PeerReliable::Files)). A driver that can download says that there
//! is one with [`Content::downloads_offered`], and keeps the address to itself.
//!
//! * **What is downloaded.** The blobs of a scene that the cache and the driver's store lack, all of them in one
//!   or more [`StoreRequest::Download`]. The driver decides how many it downloads at once. The manifest and a
//!   blob some chunks of which have arrived are asked of the host on the link.
//! * **What the driver says.** How much of a blob has come ([`Content::downloading`]), which counts as progress
//!   of the scene, and what came of it in the end ([`Content::downloaded`]). Whole blobs go through the same
//!   length and the same hash as any other, and count as sent by the host, which named the address.
//! * **When it does not work.** A blob that does not come or is not the blob, no first byte within
//!   [`DOWNLOAD_BEGINS_MS`], or no more bytes for [`DOWNLOAD_STALLS_MS`] ends all downloads from that host: the
//!   driver is told to let go of them ([`StoreRequest::Leave`]) and what they lacked is asked for on the link. No
//!   link is closed over it. Nothing is downloaded from the host again before it is offered again.
//!
//! # What bounds each store
//!
//! | Store | Bound |
//! |---|---|
//! | joined peers, visitors, hosts visited | the driver: one entry for each that `mv-client-core` reports |
//! | requests being served, per link | [`MAX_BLOB_REQUESTS`]; one more closes the link |
//! | requests open, per link | [`MAX_BLOB_REQUESTS`] |
//! | the scene remembered, per link | one [`BlobRef`] |
//! | fetches | one for each host that is visited, joined and has named a scene |
//! | a fetch's manifest | [`MAX_MANIFEST_LEN`] encoded, with the counts [`Manifest::validate`] allows |
//! | a fetch's unfinished blobs | [`MAX_BLOB_REQUESTS`] blobs of its scene and one manifest: at most [`ContentConfig::scene_budget_bytes`] and [`MAX_MANIFEST_LEN`] of chunks, and [`MAX_BLOB_CHUNKS`](mv_proto::MAX_BLOB_CHUNKS) values each |
//! | files wanted | one of each kind for each joined peer, of at most [`PersonFile::max_len`] |
//! | the client's own files | of each kind the one in force and the [`FILES_BEFORE`] before it |
//! | blobs asked of the driver's store, per fetch | those of its scene, or its manifest |
//! | blobs being downloaded, per fetch | those of its scene |
//! | the cache | [`ContentConfig::cache_budget_bytes`], plus the client's own files and the scenes in force: the host's own, and at most `scene_budget_bytes` and one manifest for each block visited |
//! | chunk values kept with a cached blob | 32 bytes for each [`BLOB_CHUNK_LEN`] of it, not counted against the budget |
//! | outputs and store requests | drained by the driver; one call adds at most one burst of the upload rate, or one event and one request for each blob of a manifest |
//!
//! What a peer can make this machine send is bounded too. A host can make a visitor send at
//! most [`MAX_BLOB_REQUESTS`] requests and as many `Cancel`s for each `Scene` it sends, and
//! for each time its answers run out. For the files of its person it is sent three requests and
//! three `Cancel`s at most each time the driver wants one. A visitor can make a host send what
//! the upload rate allows, and one `Missing` for each request.
//!
//! # Choices the protocol docs leave open
//!
//! * **The order of fetching** is the manifest's own, the host's suggestion.
//! * **A blob two fetches want** is asked for by each that reaches it while the cache does not
//!   hold it. The first to finish stores it.
//! * **Checked chunks of an unfinished blob** stay with the visit across a lost link.
//!   A fresh announcement of the same manifest resumes at the first missing chunk.
//!   A different announcement discards the paused fetch.
//! * **A host that broke the protocol** is not remembered. `mv-client-core` opens the link again
//!   later, and the machine fetches from it again.
//! * **A `Scene` naming the manifest already being fetched** changes nothing but to allow asking
//!   again after `Missing`, and at once after requests that ran out.
//! * **After `Missing` every request on the link is held back** until the host's next `Scene`,
//!   not only a request for the blob that was answered. The host sends `Scene` whenever what it
//!   serves the peer has changed, also each time it comes to know the peer as a visitor, so
//!   the wait ends when there is something to ask for.

use std::collections::{BTreeMap, BTreeSet, VecDeque};
use std::ops::Bound;

use mv_proto::{
    BLOB_CHUNK_LEN, BlobRef, MAX_BLOB_REQUESTS, MAX_MANIFEST_LEN, MAX_PEER_BLOB_LEN, Manifest, ManifestError, Message,
    PeerBlob, PeerKey, PersonFile, chunk_len, chunk_values, root_from_values, verify_chunk,
};

#[cfg(test)]
mod tests;

/// How much the host's token bucket holds, as the time it takes
/// [`ContentConfig::upload_bytes_per_s`] to fill it, in milliseconds. A bucket that held less
/// would lose rate whenever [`Content::tick`] came late, and one that held more would let a
/// host that had been idle put that much in front of its poses at once. The bucket always holds
/// at least one message of the largest size ([`MAX_PEER_BLOB_LEN`]), or that message could
/// never be paid for at a low rate.
pub const UPLOAD_BURST_MS: u64 = 100;

/// How many times [`ContentConfig::recall_wait_ms`] the driver's store has for what it was asked for at
/// once, however often it answers meanwhile.
pub const RECALL_WAITS: u64 = 2;

/// How long downloads from a host may take to bring their first byte, in milliseconds. It is time lost for who
/// cannot reach the address, and enough for the three round trips of a new connection over the longest way.
pub const DOWNLOAD_BEGINS_MS: u64 = 4_000;

/// How long downloads that have begun may bring nothing, in milliseconds. It is less than the page waits for
/// something new before it calls an entry failed, so that the link has its turn first.
pub const DOWNLOAD_STALLS_MS: u64 = 6_000;

/// How many files of each kind that this client's person had before are still served. Whoever changes what they ride
/// again and again is asked for one that somebody heard of a moment ago: with these it is not gone at once.
pub const FILES_BEFORE: usize = 4;

/// A blob's name.
type Hash = [u8; 32];

/// The machine's own choices. Everything else is set by the protocol.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ContentConfig {
    /// How many bytes of `Hashes` and `Chunk` messages the host sends in a second, to all its
    /// visitors together. A host sets it below what its upload carries, so that poses and `ctl`
    /// messages keep their share. A host leaves room besides for the payloads of its block's
    /// program, which this machine does not count: up to [`mv_proto::PROGRAM_BYTES_PER_S`] to
    /// each visitor, so that many bytes a second times the cap of visitors it claimed with. A value of 0 is treated as 1. Default 1 MiB.
    pub upload_bytes_per_s: u32,
    /// The machine sends a request or an answer on a link's `blob` channel only while its count
    /// of what is queued there is at most this many bytes (see the crate docs under
    /// *Back-pressure*). It must be at least the transport's low mark. Default 64 KiB, the low
    /// mark of `mv-rtc`.
    pub backlog_high_bytes: u32,
    /// The most bytes this client holds for one block: a scene whose blobs add up to more
    /// ([`Manifest::blobs_len`]) is refused. A valid manifest lists at most
    /// [`MAX_PROGRAM_LEN`](mv_proto::MAX_PROGRAM_LEN) bytes, so a budget of that or more
    /// refuses no scene. Default 64 MiB.
    pub scene_budget_bytes: u64,
    /// How many bytes of blobs the cache keeps beyond the scenes in force (see the crate docs
    /// under *The cache*). Default 256 MiB.
    pub cache_budget_bytes: u64,
    /// How long requests may be open on a link with no answer passing its check before the
    /// machine gives them up, and how long a fetch may get nowhere before
    /// [`ContentEvent::SceneStalled`] is reported. A value of 0 is treated as 1. Default 30 000.
    pub request_timeout_ms: u32,
    /// How long after giving up requests that delivered nothing the machine asks again. A value
    /// of 0 is treated as 1. Default 5 000.
    pub retry_ms: u32,
    /// How long the driver's store may say nothing before what it was asked for is fetched from the
    /// host, which happens after [`RECALL_WAITS`] times as long whatever it says (see the crate docs
    /// under *A store that outlives the machine*). 0 says that the driver has no store: it is never
    /// asked, and [`Content::poll_store`] gives nothing. Default 0.
    pub recall_wait_ms: u32,
}

impl Default for ContentConfig {
    fn default() -> Self {
        Self {
            upload_bytes_per_s: 1024 * 1024,
            backlog_high_bytes: 64 * 1024,
            scene_budget_bytes: 64 * 1024 * 1024,
            cache_budget_bytes: 256 * 1024 * 1024,
            request_timeout_ms: 30_000,
            retry_ms: 5_000,
            recall_wait_ms: 0,
        }
    }
}

/// One thing the caller must do. Outputs come out of [`Content::poll_output`] in the order the
/// machine produced them, and the caller acts on them in that order.
#[derive(Clone, Debug, PartialEq)]
pub enum ContentOutput {
    /// Send `peer` a [`PeerReliable::Scene`](mv_proto::PeerReliable::Scene) naming `manifest`,
    /// on the link's `ctl` channel (`Client::send_scene` of `mv-client-core`).
    SendScene {
        /// The visitor to send it to. It is joined.
        peer: PeerKey,
        /// The manifest of the scene in force, or `None` if there is none.
        manifest: Option<BlobRef>,
    },
    /// Send these bytes to `peer` as one message on the link's `blob` channel. They are an
    /// encoded [`PeerBlob`] of at most [`MAX_PEER_BLOB_LEN`] bytes.
    SendBlob {
        /// The peer whose link to send on. It is joined.
        peer: PeerKey,
        /// The message.
        bytes: Vec<u8>,
    },
    /// Close the link to `peer`: it broke the rules of the `blob` channel (`Client::close_peer`
    /// of `mv-client-core`). The machine has already dropped everything it kept for the link,
    /// and ignores what still arrives from the peer until it is joined again.
    CloseLink {
        /// The peer that broke the protocol.
        peer: PeerKey,
    },
    /// Something the application should know.
    Event(ContentEvent),
}

/// One thing the machine wants of the store of a driver that has one. See the crate docs under *A
/// store that outlives the machine*, also for what `host` is there for.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum StoreRequest {
    /// Say what is kept of these blobs for the owner of this host's block: one
    /// [`Content::recalled`] for each.
    Recall {
        /// The block's host. It is joined.
        host: PeerKey,
        /// The blobs, in the order they are wanted. There is at least one.
        blobs: Vec<BlobRef>,
    },
    /// Keep this blob, which this host has just sent, for the owner of its block.
    /// [`Content::blob`] gives its bytes for as long as the scene stands.
    Keep {
        /// The block's host.
        host: PeerKey,
        /// The blob.
        blob: BlobRef,
    },
    /// Note that this blob was used, if it is kept for the owner of this host's block. If it is not,
    /// it must not be kept now: the cache held it, and it may be another owner's.
    Used {
        /// The block's host.
        host: PeerKey,
        /// The blob.
        blob: BlobRef,
    },
    /// Drop what is kept under this name for the owner of this host's block: it is not the blob.
    Discard {
        /// The block's host.
        host: PeerKey,
        /// The blob.
        blob: BlobRef,
    },
    /// Download these blobs from the address this host named: [`Content::downloading`] as they come and one
    /// [`Content::downloaded`] for each. Only after a [`Content::downloads_offered`] for the host.
    Download {
        /// The block's host.
        host: PeerKey,
        /// The blobs, in the order they are wanted. There is at least one.
        blobs: Vec<BlobRef>,
    },
    /// Let go of every download from this host that has not ended: nobody waits for it any more.
    Leave {
        /// The block's host, which may have left.
        host: PeerKey,
    },
}

/// Something the application should know. Every event is about the block of one host this
/// client visits.
#[derive(Clone, Debug, PartialEq)]
pub enum ContentEvent {
    /// The host's manifest has arrived and is valid: this is what is in its block. It replaces
    /// whatever was reported for this host before.
    ///
    /// For each blob the manifest lists, one [`ContentEvent::BlobReady`] follows when the cache
    /// holds it: at once for those it holds already, in the manifest's order.
    SceneKnown {
        /// The block's host.
        host: PeerKey,
        /// The manifest's name.
        manifest: BlobRef,
        /// The manifest.
        scene: Manifest,
    },
    /// How much of the scene last reported for this host the client holds. Reported after
    /// `SceneKnown` and after every chunk that passes its check.
    SceneProgress {
        /// The block's host.
        host: PeerKey,
        /// What is held.
        progress: Progress,
    },
    /// A blob the host's scene lists is whole and checked: [`Content::blob`] gives its bytes
    /// for as long as the scene stands.
    BlobReady {
        /// The block's host.
        host: PeerKey,
        /// The blob.
        blob: BlobRef,
    },
    /// Every blob the host's scene lists has been reported ready.
    SceneComplete {
        /// The block's host.
        host: PeerKey,
    },
    /// The scene the host named is refused whole (see
    /// [`PeerReliable::Scene`](mv_proto::PeerReliable::Scene)): there is nothing to show of
    /// this block, also not what was reported for it before. Nothing more is fetched until the
    /// host names another manifest.
    SceneRefused {
        /// The block's host.
        host: PeerKey,
        /// The manifest the host named.
        manifest: BlobRef,
        /// Why it is refused.
        reason: SceneRefusal,
    },
    /// The fetch of the host's scene has got nowhere for
    /// [`ContentConfig::request_timeout_ms`]: the host answers `Missing` and has sent no
    /// `Scene` since, or its answers do not come. What was reported stands, and the machine
    /// goes on by itself when the host does. Reported once until something arrives again.
    SceneStalled {
        /// The block's host.
        host: PeerKey,
    },
    /// There is no scene of this host any more: the visit is over, the link is closed, or the
    /// host says its block is empty. Emitted only after `SceneKnown` or `SceneRefused` for the
    /// same host, and once for each run of them.
    SceneGone {
        /// The block's host.
        host: PeerKey,
    },
    /// The file that was wanted of this peer ([`Content::want_file`]) is whole and checked.
    FileReady {
        /// The peer it was wanted of.
        peer: PeerKey,
        /// The file.
        file: BlobRef,
        /// Its bytes, which are kept nowhere else.
        data: Vec<u8>,
    },
    /// The file that was wanted of this peer could not be had: the peer does not serve it, or has
    /// sent nothing for [`ContentConfig::request_timeout_ms`]. It is not wanted any more.
    FileMissed {
        /// The peer it was wanted of.
        peer: PeerKey,
        /// The file.
        file: BlobRef,
    },
}

/// How much of a scene a visitor holds.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Progress {
    /// How many of the manifest's blobs are whole.
    pub blobs: u32,
    /// How many blobs the manifest lists.
    pub blobs_total: u32,
    /// How many bytes of the manifest's blobs are held and checked, counting the chunks of
    /// blobs that are not whole yet, and how many have come of those being downloaded, which are
    /// checked once they are whole.
    pub bytes: u64,
    /// [`Manifest::blobs_len`].
    pub bytes_total: u64,
}

/// Why a visitor refuses a scene. The order is the order of the checks.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SceneRefusal {
    /// The manifest's length is 0 or more than [`MAX_MANIFEST_LEN`]. Nothing was fetched.
    ManifestLen {
        /// The length the host gave.
        len: u32,
    },
    /// The bytes of that name are not a valid manifest: [`Manifest::decode`] refused them.
    Manifest(ManifestError),
    /// The manifest's blobs add up to more than [`ContentConfig::scene_budget_bytes`]. None of
    /// them was fetched.
    OverBudget {
        /// What they add up to.
        len: u64,
        /// The budget.
        budget: u64,
    },
}

impl core::fmt::Display for SceneRefusal {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        match self {
            Self::ManifestLen { len } => write!(f, "a manifest cannot be {len} bytes long"),
            Self::Manifest(error) => write!(f, "{error}"),
            Self::OverBudget { len, budget } => {
                write!(f, "the scene's blobs are {len} bytes, over the budget of {budget}")
            }
        }
    }
}

impl core::error::Error for SceneRefusal {}

/// Why [`Content::set_scene`] did not put a scene in force.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SetSceneError {
    /// [`Manifest::encode`] refuses the manifest: a visitor would refuse it too.
    Manifest(ManifestError),
    /// One of the blobs given is not a blob the manifest lists, by name and length. It is named
    /// by its place among the blobs given, counted from 0.
    NotListed {
        /// The blob.
        blob: usize,
    },
    /// A blob the manifest lists was not given and is not held from an earlier scene. It is
    /// named by its place in [`Manifest::blobs`].
    NotHeld {
        /// The blob.
        blob: usize,
    },
}

impl core::fmt::Display for SetSceneError {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        match self {
            Self::Manifest(error) => write!(f, "{error}"),
            Self::NotListed { blob } => write!(f, "blob {blob} of those given is not listed by the manifest"),
            Self::NotHeld { blob } => write!(f, "blob {blob} of the manifest was not given and is not held"),
        }
    }
}

impl core::error::Error for SetSceneError {}

/// A read-only view of the scene of one host this client visits. See [`Content::scenes`].
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct SceneView {
    /// The block's host.
    pub host: PeerKey,
    /// The manifest the host last named.
    pub manifest: BlobRef,
    /// Where the fetch of it stands.
    pub status: SceneStatus,
    /// Whether [`ContentEvent::SceneStalled`] was reported and nothing has arrived since.
    pub stalled: bool,
    /// How much of the scene is held. All zero unless `status` is [`SceneStatus::Blobs`] or
    /// [`SceneStatus::Complete`].
    pub progress: Progress,
}

/// Where the fetch of a scene stands.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SceneStatus {
    /// The manifest is being fetched.
    Manifest,
    /// The manifest is known and some of its blobs are not held yet.
    Blobs,
    /// The manifest and all its blobs are held.
    Complete,
    /// The scene is refused.
    Refused(SceneRefusal),
}

/// The content protocol as a state machine, for a host and a visitor alike. See the crate docs
/// for how to drive it.
pub struct Content {
    /// [`ContentConfig`] in the form the state machine uses.
    settings: Settings,
    /// Every joined peer.
    links: BTreeMap<PeerKey, Link>,
    /// The visitors of the block this client hosts.
    visitors: BTreeSet<PeerKey>,
    /// The hosts of the blocks this client visits.
    visiting: BTreeSet<PeerKey>,
    /// The scene in force for the block this client hosts.
    own: Option<OwnScene>,
    /// The files of the person at this client, which every joined peer is served.
    own_files: BTreeMap<PersonFile, OwnFiles>,
    /// The files wanted of each joined peer that have not come yet.
    files: BTreeMap<(PeerKey, PersonFile), WantedFile>,
    /// What the client is doing about the scene of each host that is visited, joined and has
    /// named one.
    fetches: BTreeMap<PeerKey, Fetch>,
    /// A disconnected visit can retain its existing partials until the host
    /// names its scene again. At most one active or paused fetch per visit.
    paused: BTreeMap<PeerKey, (BlobRef, BTreeMap<BlobRef, Partial>)>,
    /// Whole blobs, by name.
    cache: Cache,
    /// The host's upload rate.
    bucket: Bucket,
    /// The peer whose turn it was last to be sent a paid message. The next goes to the peer after it.
    turn: Option<PeerKey>,
    /// Outputs not yet taken by [`Content::poll_output`].
    outputs: VecDeque<ContentOutput>,
    /// Requests not yet taken by [`Content::poll_store`].
    store_requests: VecDeque<StoreRequest>,
    /// The driver's store let a wait pass and has answered nothing since: it is not asked.
    store_silent: bool,
    /// When the machine was last called. See [`Content::ran`].
    ran_ms: u64,
}

/// [`ContentConfig`] in the form the state machine uses, with zeros raised to one.
#[derive(Clone, Copy)]
struct Settings {
    upload_bytes_per_s: u64,
    backlog_high: usize,
    scene_budget: u64,
    request_timeout_ms: u64,
    retry_ms: u64,
    /// 0 for a driver that has no store.
    recall_wait_ms: u64,
}

/// Which part of a blob a request is for.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum Part {
    /// The values of its chunks: [`PeerBlob::GetHashes`].
    Values,
    /// Its chunks, of which `next` is the first not sent or received yet: [`PeerBlob::Get`].
    Chunks { next: u32 },
}

/// One joined peer. All of it belongs to the current link and is dropped with it.
struct Link {
    /// The last scene the peer named, if it has named one.
    scene: Option<Option<BlobRef>>,
    /// How many `Scene` messages the peer has sent on this link.
    scenes_seen: u64,
    /// The peer answered `Missing` and has sent no `Scene` since the request was sent: no
    /// request is opened on the link until it does. See [`PeerBlob::Missing`]. It is kept with
    /// the link and not with the fetch, so that a visit that ends and begins again asks no
    /// sooner.
    await_scene: bool,
    /// How many bytes are queued on the link's `blob` channel, as far as the machine knows: the
    /// driver's last report and what was put out since.
    backlog: usize,
    /// The id the next request sent to the peer carries. `None` when the ids have run out.
    next_id: Option<u32>,
    /// The lowest id an answer may still carry. Answers come in the order of the ids, so every
    /// answer raises it to its own id, and one that ends a request to the id after.
    answered_below: u64,
    /// The requests sent to the peer and still open, oldest first.
    asked: VecDeque<Asked>,
    /// The id of the last request the peer sent.
    last_request: Option<u32>,
    /// The requests of the peer that are still open, oldest first.
    serving: VecDeque<Serving>,
    /// The mounts of this client's person that the peer was sent before its turn. See [`Content::ahead`].
    ahead: BTreeSet<Hash>,
    /// The driver can download the peer's blobs, and no download from it has failed since it said so.
    downloads: bool,
}

/// A request this machine sent.
#[derive(Clone, Copy)]
struct Asked {
    id: u32,
    blob: BlobRef,
    what: Purpose,
    part: Part,
    /// [`Link::scenes_seen`] when the request was sent.
    scenes_seen: u64,
}

/// What a request is for.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum Purpose {
    /// The fetch of the peer's scene wants it as this.
    Scene(What),
    /// It is a file of the person at the peer ([`Content::files`]).
    File(PersonFile),
}

impl Purpose {
    /// What the fetch of a scene wants it as, if that wants it.
    fn of_scene(self) -> Option<What> {
        match self {
            Self::Scene(what) => Some(what),
            Self::File(_) => None,
        }
    }
}

/// Where a blob that a fetch wanted was found.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum Source {
    /// The fetch's own host sent its last chunk.
    Host,
    /// The cache held it, whoever it came from.
    Cache,
    /// The driver's store gave it back.
    Store,
}

/// What a fetch wants a blob as. The manifest comes before the blobs, and they come in its order.
#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Debug)]
enum What {
    /// The manifest the host named.
    Manifest,
    /// The blob at this place in the known manifest.
    Blob(u16),
}

impl Link {
    /// Whether a request for the peer's scene is open.
    fn asks_scene(&self) -> bool {
        self.asked.iter().any(|asked| asked.what.of_scene().is_some())
    }
}

/// The files of one kind that the person at this client has and had. See *A person's files* in the crate docs.
#[derive(Default)]
struct OwnFiles {
    /// The one in force.
    now: Option<BlobRef>,
    /// Those before it that are still served, oldest first: at most [`FILES_BEFORE`].
    before: VecDeque<BlobRef>,
}

impl OwnFiles {
    fn serves(&self, blob: &BlobRef) -> bool {
        self.now == Some(*blob) || self.before.contains(blob)
    }
}

/// A file that is wanted of a joined peer. See *A person's files* in the crate docs.
struct WantedFile {
    file: BlobRef,
    /// What has come of it.
    partial: Partial,
    /// Whether its requests are open, or have been answered so far. Those for looks are given up for a mount.
    asked: bool,
    /// When the peer last sent an answer, or began to be waited for.
    quiet_since_ms: u64,
}

impl WantedFile {
    /// How many requests it takes: one for its chunks, and one for their values if there are several and they have
    /// not come.
    fn requests(&self) -> usize {
        1 + usize::from(self.file.chunk_count() > 1 && self.partial.values.is_none())
    }
}

/// A request a peer sent.
#[derive(Clone, Copy)]
struct Serving {
    id: u32,
    blob: BlobRef,
    part: Part,
}

/// The scene in force for the block this client hosts.
struct OwnScene {
    /// The manifest's name.
    name: BlobRef,
    /// Every blob that is served: the manifest and what it lists, each with its length.
    served: BTreeMap<Hash, u32>,
}

/// What the client is doing about the scene one host named.
struct Fetch {
    /// The manifest the host last named.
    target: BlobRef,
    /// Where the fetch of `target` stands.
    stage: Stage,
    /// The scene the application was last told of, while it stands. It is the scene of `target`
    /// unless the manifest of `target` is still being fetched.
    known: Option<Known>,
    /// The chunks and values held of blobs that are not whole yet, each under the reference it
    /// was asked for by. The length is part of the key because every check is made for a
    /// length: what passed for one reference proves nothing for another of the same name. See
    /// *What bounds each store* in the crate docs.
    partials: BTreeMap<BlobRef, Partial>,
    /// What the driver's store was asked for and has not answered: the manifest of `target`, or
    /// blobs of the known scene, which are in no queue meanwhile. Nothing of it is asked of the host.
    recalling: BTreeMap<What, BlobRef>,
    /// When the store is given up, while `recalling` holds anything. Any answer of it moves this on,
    /// up to `recall_end_ms`.
    recall_until_ms: u64,
    /// When the store is given up whatever it has answered.
    recall_end_ms: u64,
    /// The blobs of the known scene that the driver is downloading, which are in no queue meanwhile, and
    /// how many bytes of each have come.
    downloading: BTreeMap<What, (BlobRef, u32)>,
    /// When the downloads are given up, while there are any. Whatever comes moves it on.
    download_until_ms: u64,
    /// When to ask again after requests that delivered nothing.
    retry_at_ms: Option<u64>,
    /// When the fetch last got something that passed its check, or began to wait for it.
    quiet_since_ms: u64,
    /// [`ContentEvent::SceneStalled`] was reported and nothing has arrived since.
    stalled: bool,
    /// The application was told of a scene or a refusal, so it is owed a
    /// [`ContentEvent::SceneGone`].
    told: bool,
}

/// Where the fetch of a manifest and its blobs stands.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Stage {
    /// The manifest is not held yet.
    Manifest,
    /// The manifest is known: [`Fetch::known`] is its scene.
    Blobs,
    /// The scene is refused.
    Refused(SceneRefusal),
}

/// A scene the application was told of.
struct Known {
    /// The manifest's name.
    name: BlobRef,
    /// The manifest.
    manifest: Manifest,
    /// For each blob the manifest lists, whether the application was told it is ready.
    done: Vec<bool>,
    /// The blobs to ask for, as places in the manifest's list: those that are not done, have no
    /// request open and are not being recalled or downloaded, in the order they are asked for.
    queue: VecDeque<u16>,
    /// How many blobs are done.
    blobs_done: u32,
    /// How many bytes the blobs that are done have.
    bytes_done: u64,
}

impl Known {
    /// Every name the scene pins in the cache: the manifest and what it lists.
    fn names(&self) -> impl Iterator<Item = Hash> + '_ {
        scene_names(self.name, &self.manifest)
    }

    fn complete(&self) -> bool {
        self.blobs_done as usize == self.done.len()
    }
}

/// Every name a scene pins in the cache: the manifest and what it lists.
fn scene_names(name: BlobRef, manifest: &Manifest) -> impl Iterator<Item = Hash> + '_ {
    std::iter::once(name.hash).chain(manifest.blobs.iter().map(|blob| blob.hash))
}

/// What is held of a blob that is not whole yet. Every byte of it has passed its check, for the
/// length of the reference it is kept under.
#[derive(Default)]
struct Partial {
    /// The values of the blob's chunks, once a list of them has merged to the blob's name. A
    /// blob of one chunk needs none.
    values: Option<Vec<Hash>>,
    /// The blob's first chunks, as many as have arrived.
    data: Vec<u8>,
}

impl Partial {
    /// The index of the first chunk that is not held.
    fn next(&self) -> u32 {
        (self.data.len() / BLOB_CHUNK_LEN) as u32
    }

    /// Takes the values of `blob`'s chunks, if they are.
    fn take_values(&mut self, blob: &BlobRef, values: Vec<Hash>) -> bool {
        let right = root_from_values(&values, blob.len) == Some(blob.hash);
        if right {
            self.values = Some(values);
        }
        right
    }

    /// Takes chunk `index` of `blob`, if it is that and `next` is the one that is due.
    fn take_chunk(&mut self, blob: &BlobRef, next: u32, index: u32, data: &[u8]) -> bool {
        let value = match &self.values {
            _ if blob.chunk_count() == 1 => Some(blob.hash),
            Some(values) => values.get(index as usize).copied(),
            None => None,
        };
        if index != next || !value.is_some_and(|value| verify_chunk(index, data, &value, blob.len)) {
            return false;
        }
        if self.data.is_empty() {
            // The chunk checked out against the blob's name, so the length the name carries
            // is the length these bytes will reach: room for all of it is taken once, and
            // the buffer never grows by doubling to twice the blob on the way.
            self.data.reserve_exact(blob.len as usize);
        }
        self.data.extend_from_slice(data);
        true
    }
}

impl Fetch {
    fn new(target: BlobRef, now_ms: u64) -> Self {
        Self {
            target,
            stage: Stage::Manifest,
            known: None,
            partials: BTreeMap::new(),
            recalling: BTreeMap::new(),
            recall_until_ms: 0,
            recall_end_ms: 0,
            downloading: BTreeMap::new(),
            download_until_ms: 0,
            retry_at_ms: None,
            quiet_since_ms: now_ms,
            stalled: false,
            told: false,
        }
    }

    /// Whether there is still something to fetch.
    fn working(&self) -> bool {
        match self.stage {
            Stage::Manifest => true,
            Stage::Blobs => self.known.as_ref().is_some_and(|known| !known.complete()),
            Stage::Refused(_) => false,
        }
    }

    /// Something arrived and passed its check, or the host sent a `Scene`.
    fn heard(&mut self, now_ms: u64) {
        self.quiet_since_ms = now_ms;
        self.stalled = false;
    }

    /// This is had nowhere else, so the host is asked for it on the link.
    fn queue(&mut self, what: What) {
        if let (What::Blob(index), Some(known)) = (what, &mut self.known) {
            known.queue.push_back(index);
        }
    }

    /// Puts the blobs of requests that ended without their blob back at the front of the
    /// queue, in the order of the requests.
    fn requeue(&mut self, requests: impl DoubleEndedIterator<Item = What>) {
        let (Stage::Blobs, Some(known)) = (self.stage, &mut self.known) else { return };
        for what in requests.rev() {
            if let What::Blob(index) = what
                && !known.queue.contains(&index)
            {
                known.queue.push_front(index);
            }
        }
    }

    /// How much of the known scene is held, while its blobs are being fetched.
    fn progress(&self) -> Progress {
        let (Stage::Blobs, Some(known)) = (self.stage, &self.known) else { return Progress::default() };
        let partial: u64 = self.partials.values().map(|partial| partial.data.len() as u64).sum();
        let downloaded: u64 = self.downloading.values().map(|(_, bytes)| u64::from(*bytes)).sum();
        Progress {
            blobs: known.blobs_done,
            blobs_total: known.done.len() as u32,
            bytes: known.bytes_done + partial + downloaded,
            bytes_total: known.manifest.blobs_len(),
        }
    }
}

/// A whole blob in the cache.
struct Held {
    data: Vec<u8>,
    /// The values of its chunks, as [`chunk_values`] gives them: what a `GetHashes` is answered
    /// with.
    values: Vec<Hash>,
    /// When it was last used, on the cache's own clock.
    used: u64,
}

/// Whole blobs by name, with a byte budget. See *The cache* in the crate docs.
struct Cache {
    budget: u64,
    /// The bytes of every blob held.
    bytes: u64,
    blobs: BTreeMap<Hash, Held>,
    /// The blobs held, by when each was last used.
    by_use: BTreeMap<u64, Hash>,
    /// Counts uses, to order them.
    clock: u64,
    /// How many scenes in force name each blob, held or not. A name that is here is never
    /// dropped.
    pins: BTreeMap<Hash, u32>,
}

impl Cache {
    /// The blob with this name and this length, if it is held.
    fn get(&self, blob: &BlobRef) -> Option<&Held> {
        self.blobs.get(&blob.hash).filter(|held| held.data.len() == blob.len as usize)
    }

    /// Counts a use of the blob with this name.
    fn touch(&mut self, hash: &Hash) {
        if let Some(held) = self.blobs.get_mut(hash) {
            self.by_use.remove(&held.used);
            self.clock += 1;
            held.used = self.clock;
            self.by_use.insert(held.used, *hash);
        }
    }

    /// Takes a whole, checked blob in. Nothing is dropped to make room: see [`Cache::evict`].
    ///
    /// A blob that is held already is counted as used. An entry of another length under the
    /// same name is replaced: see *The cache* in the crate docs.
    fn store(&mut self, hash: Hash, data: Vec<u8>, values: Vec<Hash>) {
        match self.blobs.get(&hash) {
            Some(held) if held.data.len() == data.len() => return self.touch(&hash),
            Some(_) => self.remove(&hash),
            None => {}
        }
        self.clock += 1;
        self.bytes += data.len() as u64;
        self.by_use.insert(self.clock, hash);
        self.blobs.insert(hash, Held { data, values, used: self.clock });
    }

    /// Drops the blob with this name, if it is held.
    fn remove(&mut self, hash: &Hash) {
        if let Some(held) = self.blobs.remove(hash) {
            self.by_use.remove(&held.used);
            self.bytes -= held.data.len() as u64;
        }
    }

    fn pin(&mut self, names: impl Iterator<Item = Hash>) {
        for name in names {
            *self.pins.entry(name).or_insert(0) += 1;
        }
    }

    fn unpin(&mut self, names: impl Iterator<Item = Hash>) {
        for name in names {
            if let Some(count) = self.pins.get_mut(&name) {
                *count -= 1;
                if *count == 0 {
                    self.pins.remove(&name);
                }
            }
        }
    }

    /// Drops the blobs used longest ago that no scene in force names, until the cache is within
    /// its budget or only such blobs are left.
    fn evict(&mut self) {
        let mut over = self.bytes.saturating_sub(self.budget);
        if over == 0 {
            return;
        }
        let mut dropped = Vec::new();
        for hash in self.by_use.values() {
            if over == 0 {
                break;
            }
            if !self.pins.contains_key(hash) {
                over = over.saturating_sub(self.blobs[hash].data.len() as u64);
                dropped.push(*hash);
            }
        }
        for hash in dropped {
            self.remove(&hash);
        }
    }
}

/// The host's upload rate as a token bucket. Credit is counted in thousandths of a byte, which
/// is what one byte a second earns in a millisecond, so that no rate loses anything to rounding
/// however often the bucket is filled.
struct Bucket {
    credit: u64,
    /// When the credit was last brought up to date.
    at_ms: u64,
}

impl Bucket {
    /// The most credit the bucket holds at this rate. See [`UPLOAD_BURST_MS`].
    fn capacity(rate: u64) -> u64 {
        (rate * UPLOAD_BURST_MS).max(MAX_PEER_BLOB_LEN as u64 * 1000)
    }

    /// Adds what the rate has earned since the bucket was last filled.
    fn fill(&mut self, rate: u64, now_ms: u64) {
        if now_ms > self.at_ms {
            let earned = rate.saturating_mul(now_ms - self.at_ms);
            self.credit = self.credit.saturating_add(earned).min(Self::capacity(rate));
            self.at_ms = now_ms;
        }
    }

    /// Pays for a message of `len` bytes, if the credit is there.
    fn pay(&mut self, len: usize) -> bool {
        let cost = len as u64 * 1000;
        if self.credit < cost {
            return false;
        }
        self.credit -= cost;
        true
    }

    /// When the bucket can pay for a message of `len` bytes.
    fn ready_at_ms(&self, rate: u64, len: usize) -> u64 {
        let short = (len as u64 * 1000).saturating_sub(self.credit);
        self.at_ms.saturating_add(short.div_ceil(rate))
    }
}

/// The values of the chunks of `data` if it is this blob, by its length and its name.
fn values_of(data: &[u8], blob: &BlobRef) -> Option<Vec<Hash>> {
    if data.len() != blob.len as usize {
        return None;
    }
    let values = chunk_values(data);
    (root_from_values(&values, blob.len) == Some(blob.hash)).then_some(values)
}

/// How many bytes postcard writes a `u32` in.
fn varint_len(value: u32) -> usize {
    match value {
        0..=0x7f => 1,
        0x80..=0x3fff => 2,
        0x4000..=0x1f_ffff => 3,
        0x20_0000..=0xfff_ffff => 4,
        _ => 5,
    }
}

/// The encoded length of a [`PeerBlob::Hashes`] of `count` values.
fn hashes_len(id: u32, count: usize) -> usize {
    1 + varint_len(id) + varint_len(count as u32) + 32 * count
}

/// The encoded length of a [`PeerBlob::Chunk`] of `data` bytes.
fn chunk_message_len(id: u32, index: u32, data: usize) -> usize {
    1 + varint_len(id) + varint_len(index) + varint_len(data as u32) + data
}

/// Puts one `blob` message for `peer` out and counts it against the link's backlog.
fn send(outputs: &mut VecDeque<ContentOutput>, peer: PeerKey, link: &mut Link, message: &PeerBlob) {
    let bytes = message.encode();
    link.backlog = link.backlog.saturating_add(bytes.len());
    outputs.push_back(ContentOutput::SendBlob { peer, bytes });
}

/// An answer to a request, as it arrived.
enum Answer {
    Values(Vec<Hash>),
    Chunk { index: u32, data: Vec<u8> },
    Missing,
}

impl Content {
    /// A machine that hosts nothing, visits nothing and holds nothing. The bucket of the
    /// upload rate starts full.
    pub fn new(config: ContentConfig) -> Self {
        let settings = Settings {
            upload_bytes_per_s: u64::from(config.upload_bytes_per_s).max(1),
            backlog_high: config.backlog_high_bytes as usize,
            scene_budget: config.scene_budget_bytes,
            request_timeout_ms: u64::from(config.request_timeout_ms).max(1),
            retry_ms: u64::from(config.retry_ms).max(1),
            recall_wait_ms: u64::from(config.recall_wait_ms),
        };
        Self {
            settings,
            links: BTreeMap::new(),
            visitors: BTreeSet::new(),
            visiting: BTreeSet::new(),
            own: None,
            own_files: BTreeMap::new(),
            files: BTreeMap::new(),
            fetches: BTreeMap::new(),
            paused: BTreeMap::new(),
            cache: Cache {
                budget: config.cache_budget_bytes,
                bytes: 0,
                blobs: BTreeMap::new(),
                by_use: BTreeMap::new(),
                clock: 0,
                pins: BTreeMap::new(),
            },
            bucket: Bucket { credit: Bucket::capacity(settings.upload_bytes_per_s), at_ms: 0 },
            turn: None,
            outputs: VecDeque::new(),
            store_requests: VecDeque::new(),
            store_silent: false,
            ran_ms: 0,
        }
    }

    // --- what the driver reports ---

    /// The link to `peer` is open and its `Hello` has arrived (`ClientEvent::PeerJoined`).
    ///
    /// If the peer is a visitor of this client's block it is sent the scene in force. A peer
    /// that was joined already is taken to have left first: this is a new link.
    pub fn peer_joined(&mut self, peer: PeerKey, now_ms: u64) {
        self.ran(now_ms);
        self.forget_link(peer);
        self.links.insert(
            peer,
            Link {
                scene: None,
                scenes_seen: 0,
                await_scene: false,
                backlog: 0,
                next_id: Some(0),
                answered_below: 0,
                asked: VecDeque::new(),
                last_request: None,
                serving: VecDeque::new(),
                ahead: BTreeSet::new(),
                downloads: false,
            },
        );
        if self.visitors.contains(&peer) {
            self.announce(peer);
        }
        self.serve(now_ms);
    }

    /// The link to `peer` is gone (`ClientEvent::PeerLeft`). Drop the link's state, including
    /// its requests in both directions, the scene it named, and the fetch of that scene
    /// ([`ContentEvent::SceneGone`]). Whole blobs stay in the cache.
    /// Verified chunks stay with the visit until a fresh announcement.
    pub fn peer_left(&mut self, peer: PeerKey, now_ms: u64) {
        self.ran(now_ms);
        self.forget_link(peer);
        self.serve(now_ms);
    }

    /// This client is now a visitor of the block `host` hosts (`ClientEvent::VisitStarted`).
    /// If the host is joined and has named a scene, the machine begins to fetch it.
    pub fn visit_started(&mut self, host: PeerKey, now_ms: u64) {
        self.ran(now_ms);
        if self.visiting.insert(host) {
            self.follow(host, false, now_ms);
        }
    }

    /// This client is no longer a visitor of the block `host` hosts (`ClientEvent::VisitOver`).
    /// The machine gives up its requests to the host and forgets the scene
    /// ([`ContentEvent::SceneGone`]), but not what the host named: a new visit on the same link
    /// begins with it. Nor does it forget that the host answered `Missing` and has sent no
    /// `Scene` since: a new visit asks for nothing until one comes. A host this client was not
    /// a visitor of is ignored.
    pub fn visit_over(&mut self, host: PeerKey, now_ms: u64) {
        self.ran(now_ms);
        if self.visiting.remove(&host) {
            self.paused.remove(&host);
            self.follow(host, false, now_ms);
        }
    }

    /// `peer` is now a visitor of the block this client hosts (`ClientEvent::VisitorJoined`).
    /// If it is joined it is sent the scene in force.
    pub fn visitor_joined(&mut self, peer: PeerKey, now_ms: u64) {
        self.ran(now_ms);
        if self.visitors.insert(peer) && self.links.contains_key(&peer) {
            self.announce(peer);
            self.serve(now_ms);
        }
    }

    /// `peer` is no longer a visitor of the block this client hosts
    /// (`ClientEvent::VisitorLeft`). Each request it has open ends with [`PeerBlob::Missing`].
    pub fn visitor_left(&mut self, peer: PeerKey, now_ms: u64) {
        self.ran(now_ms);
        if self.visitors.remove(&peer) {
            self.serve(now_ms);
        }
    }

    /// A joined peer sent [`PeerReliable::Scene`](mv_proto::PeerReliable::Scene)
    /// (`ClientEvent::PeerScene`). It is remembered for as long as the link lasts, and acted
    /// on while this client is a visitor of that peer's block. From a peer that is not joined
    /// it is dropped.
    pub fn scene_received(&mut self, peer: PeerKey, manifest: Option<BlobRef>, now_ms: u64) {
        self.ran(now_ms);
        let Some(link) = self.links.get_mut(&peer) else { return };
        link.scene = Some(manifest);
        link.scenes_seen += 1;
        link.await_scene = false;
        self.follow(peer, true, now_ms);
    }

    /// A joined peer named an address the driver can download its blobs from (`ClientEvent::PeerFiles`; see the
    /// crate docs under *Blobs that are had elsewhere too*). It counts from the next scene the peer names on
    /// this link. A driver that cannot download leaves this out, and is then never asked to.
    pub fn downloads_offered(&mut self, peer: PeerKey) {
        if let Some(link) = self.links.get_mut(&peer) {
            link.downloads = true;
        }
    }

    /// One message arrived from `peer` on the link's `blob` channel. From a peer that is not
    /// joined it is ignored, as [`PeerBlob`] rules.
    ///
    /// The bytes are decoded here with [`PeerBlob::decode`], which holds every limit of the
    /// channel. Bytes that do not decode, and every message [`PeerBlob`] lists under *What
    /// breaks the protocol*, close the link ([`ContentOutput::CloseLink`]).
    pub fn blob_received(&mut self, peer: PeerKey, bytes: &[u8], now_ms: u64) {
        self.ran(now_ms);
        if !self.links.contains_key(&peer) {
            return;
        }
        match PeerBlob::decode(bytes) {
            Ok(PeerBlob::GetHashes { id, blob }) => self.request_arrived(peer, id, blob, Part::Values, now_ms),
            Ok(PeerBlob::Get { id, blob, first }) => {
                self.request_arrived(peer, id, blob, Part::Chunks { next: first }, now_ms)
            }
            Ok(PeerBlob::Cancel { id }) => {
                // A request that has ended already is not there to find: see `PeerBlob`.
                if let Some(link) = self.links.get_mut(&peer) {
                    link.serving.retain(|request| request.id != id);
                }
                self.serve(now_ms);
            }
            Ok(PeerBlob::Hashes { id, values }) => self.answer_arrived(peer, id, Answer::Values(values), now_ms),
            Ok(PeerBlob::Chunk { id, index, data }) => {
                self.answer_arrived(peer, id, Answer::Chunk { index, data }, now_ms)
            }
            Ok(PeerBlob::Missing { id }) => self.answer_arrived(peer, id, Answer::Missing, now_ms),
            Err(_) => self.close(peer),
        }
    }

    /// The transport holds `queued` bytes of what this machine sent `peer` on the `blob`
    /// channel and has not passed on yet. See the crate docs under *Back-pressure* for when the
    /// driver reports it. The report replaces the machine's own count for the link, and the
    /// machine sends what the room allows.
    pub fn blob_backlog(&mut self, peer: PeerKey, queued: usize, now_ms: u64) {
        self.ran(now_ms);
        let Some(link) = self.links.get_mut(&peer) else { return };
        link.backlog = queued;
        self.ask(peer, now_ms);
        self.serve(now_ms);
    }

    // --- hosting ---

    /// Puts a scene in force for the block this client hosts, in place of the one before:
    /// `manifest` and the bytes of the blobs it lists, in any order. A blob the machine holds
    /// from the scene in force need not be given again ([`Content::has_blob`]). Returns the
    /// manifest's name.
    ///
    /// On success every joined visitor is sent the new `Scene`, and requests for blobs the new
    /// scene does not list end with [`PeerBlob::Missing`]. A manifest that is the one in force
    /// already changes nothing and sends nothing. On an error nothing has changed.
    ///
    /// Each blob given is hashed here, once, which gives both its name and the values a
    /// `GetHashes` is answered with.
    pub fn set_scene(
        &mut self,
        manifest: &Manifest,
        blobs: Vec<Vec<u8>>,
        now_ms: u64,
    ) -> Result<BlobRef, SetSceneError> {
        self.ran(now_ms);
        let encoded = manifest.encode().map_err(SetSceneError::Manifest)?;
        let mut served: BTreeMap<Hash, u32> = manifest.blobs.iter().map(|blob| (blob.hash, blob.len)).collect();
        let mut given = BTreeMap::new();
        for (index, data) in blobs.into_iter().enumerate() {
            let values = chunk_values(&data);
            let listed = u32::try_from(data.len())
                .ok()
                .and_then(|len| Some((root_from_values(&values, len)?, len)))
                .filter(|(hash, len)| served.get(hash) == Some(len));
            let Some((hash, _)) = listed else { return Err(SetSceneError::NotListed { blob: index }) };
            given.insert(hash, (data, values));
        }
        for (index, blob) in manifest.blobs.iter().enumerate() {
            if !given.contains_key(&blob.hash) && self.cache.get(blob).is_none() {
                return Err(SetSceneError::NotHeld { blob: index });
            }
        }

        let values = chunk_values(&encoded);
        let len = encoded.len() as u32;
        let hash = root_from_values(&values, len).expect("an encoded manifest is never empty");
        let name = BlobRef { hash, len };
        if self.own.as_ref().is_some_and(|own| own.name == name) {
            return Ok(name);
        }
        served.insert(hash, len);
        given.insert(hash, (encoded, values));

        // The new scene is pinned before the old one is let go, so what both list stays.
        self.cache.pin(served.keys().copied());
        for (hash, (data, values)) in given {
            self.cache.store(hash, data, values);
        }
        if let Some(old) = self.own.replace(OwnScene { name, served }) {
            self.cache.unpin(old.served.keys().copied());
        }
        self.cache.evict();
        self.announce_all();
        self.serve(now_ms);
        Ok(name)
    }

    /// Takes the scene in force out: the block has no content. Every joined visitor is sent a
    /// `Scene` naming nothing, and every request ends with [`PeerBlob::Missing`].
    pub fn clear_scene(&mut self, now_ms: u64) {
        self.ran(now_ms);
        let Some(old) = self.own.take() else { return };
        self.cache.unpin(old.served.keys().copied());
        self.cache.evict();
        self.announce_all();
        self.serve(now_ms);
    }

    /// The manifest of the scene in force for the block this client hosts.
    pub fn scene(&self) -> Option<BlobRef> {
        self.own.as_ref().map(|own| own.name)
    }

    // --- visiting ---

    /// The scene of every host that this client visits, that is joined and that has named one,
    /// sorted by host.
    pub fn scenes(&self) -> Vec<SceneView> {
        self.fetches
            .iter()
            .map(|(host, fetch)| {
                let status = match fetch.stage {
                    Stage::Manifest => SceneStatus::Manifest,
                    Stage::Blobs if fetch.working() => SceneStatus::Blobs,
                    Stage::Blobs => SceneStatus::Complete,
                    Stage::Refused(reason) => SceneStatus::Refused(reason),
                };
                SceneView {
                    host: *host,
                    manifest: fetch.target,
                    status,
                    stalled: fetch.stalled,
                    progress: fetch.progress(),
                }
            })
            .collect()
    }

    /// Whether the host of a block this client visits says that the block is empty: the last
    /// [`PeerReliable::Scene`](mv_proto::PeerReliable::Scene) on the link names no manifest. False
    /// while the host has said nothing. No event tells of it, since nothing is fetched or shown.
    pub fn says_empty(&self, host: PeerKey) -> bool {
        self.visiting.contains(&host) && self.links.get(&host).is_some_and(|link| link.scene == Some(None))
    }

    /// The driver's store says what it keeps of a blob it was asked for with
    /// [`StoreRequest::Recall`]: its bytes, or `None`. Bytes are checked as a peer's are, and any
    /// that are not the blob count as `None`. An answer nobody waits for is dropped: the store
    /// was given up, or the host names another scene by now.
    pub fn recalled(&mut self, host: PeerKey, hash: &[u8; 32], bytes: Option<Vec<u8>>, now_ms: u64) {
        self.ran(now_ms);
        // The store works, so whoever else waits for it waits from now.
        self.store_silent = false;
        for fetch in self.fetches.values_mut() {
            fetch.recall_until_ms = now_ms.saturating_add(self.settings.recall_wait_ms).min(fetch.recall_end_ms);
        }
        let Some(fetch) = self.fetches.get_mut(&host) else { return };
        let Some((&what, &blob)) = fetch.recalling.iter().find(|(_, blob)| blob.hash == *hash) else { return };
        fetch.recalling.remove(&what);

        let mut from = Source::Cache;
        if let Some(data) = bytes {
            if let Some(values) = values_of(&data, &blob) {
                self.cache.store(blob.hash, data, values);
                from = Source::Store;
            } else {
                self.store_requests.push_back(StoreRequest::Discard { host, blob });
            }
        }
        match (self.cache.get(&blob), what) {
            (Some(held), What::Manifest) => {
                let decoded = Manifest::decode(&held.data);
                return self.manifest_arrived(host, decoded, from, now_ms);
            }
            (Some(_), What::Blob(_)) => {
                self.cache.evict();
                self.blob_ready(host, what, blob, from);
            }
            (None, _) => self.unkept(host, vec![what], now_ms),
        }
        self.ask(host, now_ms);
    }

    /// The driver has `bytes` bytes of a blob it was asked for with [`StoreRequest::Download`], and has not said
    /// so of as many before. Of one nobody waits for it is ignored.
    pub fn downloading(&mut self, host: PeerKey, hash: &[u8; 32], bytes: u32, now_ms: u64) {
        self.ran(now_ms);
        let Some(fetch) = self.fetches.get_mut(&host) else { return };
        let Some((blob, held)) = fetch.downloading.values_mut().find(|(blob, _)| blob.hash == *hash) else { return };
        // More than the blob has is no progress, and shows once the bytes are checked.
        if bytes.min(blob.len) <= *held {
            return;
        }
        *held = bytes.min(blob.len);
        fetch.download_until_ms = now_ms.saturating_add(DOWNLOAD_STALLS_MS);
        fetch.heard(now_ms);
        let progress = fetch.progress();
        self.outputs.push_back(ContentOutput::Event(ContentEvent::SceneProgress { host, progress }));
    }

    /// What came of a blob the driver was asked for with [`StoreRequest::Download`]: its bytes, or `None`. Bytes
    /// are checked as a peer's are, and any that are not the blob count as `None`, which ends every download
    /// from the host. An answer nobody waits for is dropped.
    pub fn downloaded(&mut self, host: PeerKey, hash: &[u8; 32], bytes: Option<Vec<u8>>, now_ms: u64) {
        self.ran(now_ms);
        let Some(fetch) = self.fetches.get_mut(&host) else { return };
        let Some((&what, &(blob, _))) = fetch.downloading.iter().find(|(_, (blob, _))| blob.hash == *hash) else {
            return;
        };
        let Some((data, values)) = bytes.and_then(|data| values_of(&data, &blob).map(|values| (data, values))) else {
            return self.end_downloads(host, now_ms);
        };
        fetch.downloading.remove(&what);
        fetch.download_until_ms = now_ms.saturating_add(DOWNLOAD_STALLS_MS);
        fetch.heard(now_ms);
        self.cache.store(blob.hash, data, values);
        self.cache.evict();
        self.blob_ready(host, what, blob, Source::Host);
    }

    // --- a person's files ---

    /// Puts this file of the person at this client in force in place of the one of its kind before, or none: 1 to
    /// [`PersonFile::max_len`] bytes. Returns its name, or `None` where there is none or it is too long, which takes
    /// the one before out all the same. The last [`FILES_BEFORE`] are still served, and requests for older ones end
    /// with [`PeerBlob::Missing`].
    pub fn set_file(&mut self, kind: PersonFile, data: Option<Vec<u8>>, now_ms: u64) -> Option<BlobRef> {
        self.ran(now_ms);
        let file = data.and_then(|data| Some((BlobRef::of(&data)?, data)));
        let file = file.filter(|(file, _)| file.len <= kind.max_len());
        let name = file.as_ref().map(|(file, _)| *file);
        let own = self.own_files.entry(kind).or_default();
        if name == own.now {
            return name;
        }
        // One that is worn again is not one of those before it any more.
        let again = own.before.iter().position(|before| Some(*before) == name).and_then(|at| own.before.remove(at));
        own.before.extend(std::mem::replace(&mut own.now, name));
        let oldest = (own.before.len() > FILES_BEFORE).then(|| own.before.pop_front()).flatten();
        self.cache.pin(name.iter().map(|file| file.hash));
        self.cache.unpin(again.iter().chain(&oldest).map(|file| file.hash));
        if let Some((file, data)) = file {
            let values = chunk_values(&data);
            self.cache.store(file.hash, data, values);
        }
        self.cache.evict();
        if let Some(oldest) = oldest {
            for link in self.links.values_mut() {
                link.ahead.remove(&oldest.hash);
            }
        }
        self.serve(now_ms);
        name
    }

    /// This file is wanted of `peer` from now on, in place of the one of its kind before, or none. What comes of it is
    /// told once: [`ContentEvent::FileReady`] or [`ContentEvent::FileMissed`]. Of a peer that is not joined, and one of
    /// no length or over [`PersonFile::max_len`], nothing is wanted and nothing is told.
    pub fn want_file(&mut self, peer: PeerKey, kind: PersonFile, file: Option<BlobRef>, now_ms: u64) {
        self.ran(now_ms);
        if self.files.get(&(peer, kind)).map(|wanted| wanted.file) == file {
            return;
        }
        self.leave_file(peer, kind);
        let file = file.filter(|file| (1..=kind.max_len()).contains(&file.len));
        let Some(file) = file.filter(|_| self.links.contains_key(&peer)) else { return };
        let wanted = WantedFile { file, partial: Partial::default(), asked: false, quiet_since_ms: now_ms };
        self.files.insert((peer, kind), wanted);
        self.ask_files(peer);
    }

    // --- the cache ---

    /// The bytes of the blob with this name, if the cache holds it whole. Reading a blob does
    /// not count as a use of it: a blob of a scene in force is never dropped, and any other may
    /// be gone at the next call.
    pub fn blob(&self, hash: &[u8; 32]) -> Option<&[u8]> {
        self.cache.blobs.get(hash).map(|held| held.data.as_slice())
    }

    /// The bytes of the blob with this name if the scene in force for the block this client hosts lists it: what
    /// a driver may serve to who comes for it another way than on a link. The manifest is not among them.
    pub fn own_blob(&self, hash: &[u8; 32]) -> Option<&[u8]> {
        let own = self.own.as_ref().filter(|own| own.name.hash != *hash)?;
        let len = *own.served.get(hash)?;
        self.cache.get(&BlobRef { hash: *hash, len }).map(|held| held.data.as_slice())
    }

    /// Whether the cache holds this blob whole, at this length.
    pub fn has_blob(&self, blob: &BlobRef) -> bool {
        self.cache.get(blob).is_some()
    }

    /// How many bytes of blobs the cache holds.
    pub fn cache_len(&self) -> u64 {
        self.cache.bytes
    }

    // --- time and outputs ---

    /// Runs everything due at `now_ms`. Safe to call early or late.
    ///
    /// Asks the host for what the driver's store has not answered or its downloads have not brought in time, gives up requests that
    /// delivered nothing for [`ContentConfig::request_timeout_ms`], reports fetches that got nowhere
    /// for that long, asks again where [`ContentConfig::retry_ms`] has passed, and sends what the
    /// upload rate has earned.
    pub fn tick(&mut self, now_ms: u64) {
        self.ran(now_ms);
        let hosts: Vec<PeerKey> = self.fetches.keys().copied().collect();
        for host in hosts {
            if let Some(fetch) = self.fetches.get_mut(&host)
                && !fetch.recalling.is_empty()
                && now_ms >= fetch.recall_until_ms
            {
                self.store_silent = true;
                let unanswered = std::mem::take(&mut fetch.recalling).into_keys().collect();
                self.unkept(host, unanswered, now_ms);
                self.ask(host, now_ms);
            }
            if self
                .fetches
                .get(&host)
                .is_some_and(|fetch| !fetch.downloading.is_empty() && now_ms >= fetch.download_until_ms)
            {
                self.end_downloads(host, now_ms);
            }
            let asked = self.links.get(&host).is_some_and(Link::asks_scene);
            let Some(fetch) = self.fetches.get_mut(&host) else { continue };
            if fetch.working()
                && (asked || !fetch.stalled)
                && now_ms >= fetch.quiet_since_ms.saturating_add(self.settings.request_timeout_ms)
            {
                fetch.quiet_since_ms = now_ms;
                if !fetch.stalled {
                    fetch.stalled = true;
                    self.outputs.push_back(ContentOutput::Event(ContentEvent::SceneStalled { host }));
                }
                if asked {
                    fetch.retry_at_ms = Some(now_ms.saturating_add(self.settings.retry_ms));
                    self.give_up(host);
                }
            }
            if let Some(fetch) = self.fetches.get_mut(&host)
                && fetch.retry_at_ms.is_some_and(|at_ms| now_ms >= at_ms)
            {
                fetch.retry_at_ms = None;
                self.ask(host, now_ms);
            }
        }
        let timeout_ms = self.settings.request_timeout_ms;
        let quiet = |wanted: &WantedFile| now_ms >= wanted.quiet_since_ms.saturating_add(timeout_ms);
        let late: Vec<_> = self.files.iter().filter(|(_, wanted)| quiet(wanted)).map(|(whose, _)| *whose).collect();
        for (peer, kind) in late {
            self.miss_file(peer, kind);
        }
        self.serve(now_ms);
    }

    /// The next time `tick` has work to do, if any.
    ///
    /// The earliest of: for each fetch, when the driver's store or its downloads are given up, when its requests have
    /// delivered nothing for too long or it is due to be reported stalled, and when it asks again;
    /// when a file that is wanted is given up; and when the upload rate has earned the message whose turn is next. A time that is not in
    /// the future means `tick` has work now.
    pub fn next_deadline_ms(&self) -> Option<u64> {
        let fetches = self.fetches.iter().flat_map(|(host, fetch)| {
            let asked = self.links.get(host).is_some_and(Link::asks_scene);
            let quiet = (fetch.working() && (asked || !fetch.stalled))
                .then(|| fetch.quiet_since_ms.saturating_add(self.settings.request_timeout_ms));
            let recall = (!fetch.recalling.is_empty()).then_some(fetch.recall_until_ms);
            let download = (!fetch.downloading.is_empty()).then_some(fetch.download_until_ms);
            [recall, download, quiet, fetch.retry_at_ms].into_iter().flatten()
        });
        let files =
            self.files.values().map(|wanted| wanted.quiet_since_ms.saturating_add(self.settings.request_timeout_ms));
        let upload = self.next_turn().map(|(_, cost)| self.bucket.ready_at_ms(self.settings.upload_bytes_per_s, cost));
        fetches.chain(files).chain(upload).min()
    }

    /// Takes the next output, oldest first.
    pub fn poll_output(&mut self) -> Option<ContentOutput> {
        self.outputs.pop_front()
    }

    /// Takes the next thing wanted of the driver's store or its downloads, oldest first. A driver that has no
    /// store ([`ContentConfig::recall_wait_ms`] is 0) and does not download need not call it.
    pub fn poll_store(&mut self) -> Option<StoreRequest> {
        self.store_requests.pop_front()
    }

    // --- internals: time ---

    /// Every call that comes with the time begins here. If the clock was set back since the last, every
    /// time something is due is moved with it, and the bucket earns from now on. Otherwise a host would
    /// send nothing, and a fetch that waits to ask again would wait, until the clock had caught up.
    fn ran(&mut self, now_ms: u64) {
        let back_ms = std::mem::replace(&mut self.ran_ms, now_ms).saturating_sub(now_ms);
        if back_ms == 0 {
            return;
        }
        self.bucket.at_ms = self.bucket.at_ms.min(now_ms);
        for fetch in self.fetches.values_mut() {
            let times = [
                &mut fetch.recall_until_ms,
                &mut fetch.recall_end_ms,
                &mut fetch.download_until_ms,
                &mut fetch.quiet_since_ms,
            ];
            for at_ms in times.into_iter().chain(&mut fetch.retry_at_ms) {
                *at_ms = at_ms.saturating_sub(back_ms);
            }
        }
        for wanted in self.files.values_mut() {
            wanted.quiet_since_ms = wanted.quiet_since_ms.saturating_sub(back_ms);
        }
    }

    // --- internals: links ---

    /// Drops a link and everything kept for it. The fetch of the peer's scene ends without a
    /// `Cancel`: there is no link to send one on.
    fn forget_link(&mut self, peer: PeerKey) {
        if self.links.remove(&peer).is_some() {
            self.files.retain(|(of, _), _| *of != peer);
            if let Some(fetch) = self.fetches.get_mut(&peer) {
                fetch.partials.retain(|_, partial| !partial.data.is_empty() || partial.values.is_some());
                if !fetch.partials.is_empty() {
                    self.paused.insert(peer, (fetch.target, std::mem::take(&mut fetch.partials)));
                }
            }
            self.end_fetch(peer);
        }
    }

    /// The peer broke the protocol: the link is dropped and the driver told to close it.
    fn close(&mut self, peer: PeerKey) {
        self.outputs.push_back(ContentOutput::CloseLink { peer });
        self.forget_link(peer);
    }

    // --- internals: hosting ---

    /// Sends a joined visitor the scene in force.
    fn announce(&mut self, peer: PeerKey) {
        let manifest = self.own.as_ref().map(|own| own.name);
        self.outputs.push_back(ContentOutput::SendScene { peer, manifest });
    }

    /// Sends every joined visitor the scene in force.
    fn announce_all(&mut self) {
        let peers: Vec<PeerKey> = self.visitors.iter().filter(|peer| self.links.contains_key(peer)).copied().collect();
        for peer in peers {
            self.announce(peer);
        }
    }

    /// A peer opened a request. See [`PeerBlob`] for the two ways this breaks the protocol.
    fn request_arrived(&mut self, peer: PeerKey, id: u32, blob: BlobRef, part: Part, now_ms: u64) {
        let Some(link) = self.links.get_mut(&peer) else { return };
        if link.last_request.is_some_and(|last| id <= last) || link.serving.len() >= MAX_BLOB_REQUESTS {
            return self.close(peer);
        }
        link.last_request = Some(id);
        link.serving.push_back(Serving { id, blob, part });
        self.serve(now_ms);
    }

    /// What the next message for the oldest request of `peer` costs the bucket: its encoded
    /// length, or 0 if the request is not served and ends with `Missing`.
    fn head_cost(&self, peer: &PeerKey, request: &Serving) -> usize {
        let Some(held) = self.served(peer, &request.blob) else { return 0 };
        match request.part {
            Part::Values => hashes_len(request.id, held.values.len()),
            Part::Chunks { next } => {
                chunk_message_len(request.id, next, chunk_len(next, request.blob.len).unwrap_or(0))
            }
        }
    }

    /// The blob, if `peer` is served it: the peer is a visitor and the blob is the manifest in
    /// force or one it lists, at this length, or the blob is a file of the person at this client.
    fn served(&self, peer: &PeerKey, blob: &BlobRef) -> Option<&Held> {
        let lists = |own: &OwnScene| self.visitors.contains(peer) && own.served.get(&blob.hash) == Some(&blob.len);
        let own_file = || self.own_files.values().any(|own| own.serves(blob));
        (own_file() || self.own.as_ref().is_some_and(lists)).then(|| self.cache.get(blob)).flatten()
    }

    /// The mount that the peer at the other end of this link waits for and is sent before its turn: one of this
    /// client's person that it has not been sent on this link yet.
    fn ahead(&self, link: &Link) -> Option<Hash> {
        let request = link.serving.front()?;
        let mount = self.own_files.get(&PersonFile::Mount).is_some_and(|own| own.serves(&request.blob));
        (mount && !link.ahead.contains(&request.blob.hash)).then_some(request.blob.hash)
    }

    /// The peer to send the next answer to, and what the answer costs the bucket. A peer can
    /// be sent one while it has a request open and room in its backlog. A `Missing` goes first,
    /// whoever it is for, and then a mount ([`Content::ahead`]); otherwise it is the turn of the
    /// first such peer after the one whose turn it was last, in the order of the keys.
    fn next_turn(&self) -> Option<(PeerKey, usize)> {
        let cost = |(peer, link): (&PeerKey, &Link)| {
            let request = link.serving.front().filter(|_| link.backlog <= self.settings.backlog_high)?;
            Some((*peer, self.head_cost(peer, request)))
        };
        if let Some(free) = self.links.iter().filter_map(cost).find(|(_, cost)| *cost == 0) {
            return Some(free);
        }
        if let Some(mount) = self.links.iter().filter(|(_, link)| self.ahead(link).is_some()).find_map(cost) {
            return Some(mount);
        }
        match self.turn {
            Some(turn) => {
                let after = self.links.range((Bound::Excluded(turn), Bound::Unbounded));
                after.chain(self.links.range(..=turn)).find_map(cost)
            }
            None => self.links.iter().find_map(cost),
        }
    }

    /// Sends what the bucket and the backlogs allow, one message to each peer in turn.
    fn serve(&mut self, now_ms: u64) {
        self.bucket.fill(self.settings.upload_bytes_per_s, now_ms);
        while let Some((peer, cost)) = self.next_turn() {
            if !self.bucket.pay(cost) {
                break;
            }
            let ahead = self.links.get(&peer).and_then(|link| self.ahead(link));
            if let (Some(mount), Some(link)) = (ahead, self.links.get_mut(&peer)) {
                link.ahead.insert(mount);
            } else if cost > 0 {
                self.turn = Some(peer);
            }
            self.send_next(peer);
        }
    }

    /// Sends the next message for the oldest request of `peer`: its values, its next chunk, or
    /// `Missing` if it is not served.
    fn send_next(&mut self, peer: PeerKey) {
        let Some(request) = self.links.get(&peer).and_then(|link| link.serving.front().copied()) else { return };
        let (message, ended) = match (self.served(&peer, &request.blob), request.part) {
            (None, _) => (PeerBlob::Missing { id: request.id }, true),
            (Some(held), Part::Values) => (PeerBlob::Hashes { id: request.id, values: held.values.clone() }, true),
            (Some(held), Part::Chunks { next }) => {
                let start = next as usize * BLOB_CHUNK_LEN;
                let end = (start + BLOB_CHUNK_LEN).min(held.data.len());
                let data = held.data[start..end].to_vec();
                (PeerBlob::Chunk { id: request.id, index: next, data }, end == held.data.len())
            }
        };
        let Some(link) = self.links.get_mut(&peer) else { return };
        if ended {
            link.serving.pop_front();
        } else if let Some(Serving { part: Part::Chunks { next }, .. }) = link.serving.front_mut() {
            *next += 1;
        }
        send(&mut self.outputs, peer, link, &message);
    }

    // --- internals: visiting ---

    /// Brings the fetch for `host` in line with what holds now: this client visits the host or
    /// not, and the scene the host last named. `heard` says a `Scene` has just arrived.
    fn follow(&mut self, host: PeerKey, heard: bool, now_ms: u64) {
        let named = self.links.get(&host).and_then(|link| link.scene).flatten();
        let wanted = named.filter(|_| self.visiting.contains(&host));
        let Some(target) = wanted else {
            if heard {
                self.paused.remove(&host);
            }
            self.give_up(host);
            return self.end_fetch(host);
        };
        match self.fetches.get_mut(&host) {
            Some(fetch) if fetch.target == target => {
                if heard {
                    fetch.retry_at_ms = None;
                    fetch.heard(now_ms);
                    self.ask(host, now_ms);
                }
            }
            Some(fetch) => {
                // What was asked of the old scene is given up whole. The chunks that arrived
                // are kept until the new manifest says which of their blobs it still lists.
                fetch.target = target;
                fetch.stage = Stage::Manifest;
                fetch.recalling.clear();
                if !std::mem::take(&mut fetch.downloading).is_empty() {
                    self.store_requests.push_back(StoreRequest::Leave { host });
                }
                // Of a manifest that was never whole nothing is of use now, nor of a blob that
                // was asked for and nothing came of.
                let known = fetch.known.as_ref();
                fetch.partials.retain(|blob, partial| {
                    (partial.values.is_some() || !partial.data.is_empty())
                        && known.is_some_and(|known| known.manifest.blobs.contains(blob))
                });
                fetch.retry_at_ms = None;
                fetch.heard(now_ms);
                self.give_up(host);
                self.seek_manifest(host, now_ms);
            }
            None => {
                let mut fetch = Fetch::new(target, now_ms);
                if let Some((prior, partials)) = self.paused.remove(&host)
                    && prior == target
                {
                    fetch.partials = partials;
                }
                self.fetches.insert(host, fetch);
                self.seek_manifest(host, now_ms);
            }
        }
    }

    /// Gives up every request open to `host` for its scene and tells it so. Their blobs go back to the front
    /// of the fetch's queue.
    fn give_up(&mut self, host: PeerKey) {
        let asked = self.cancel(host, |asked| asked.what.of_scene().is_some());
        if let Some(fetch) = self.fetches.get_mut(&host) {
            fetch.requeue(asked.iter().filter_map(|request| request.what.of_scene()));
        }
        self.ask_files(host);
    }

    /// Cancels these of the requests open to `peer`, and returns them in their order.
    fn cancel(&mut self, peer: PeerKey, which: impl Fn(&Asked) -> bool) -> Vec<Asked> {
        let Some(link) = self.links.get_mut(&peer) else { return Vec::new() };
        let (ended, open): (Vec<Asked>, Vec<Asked>) = link.asked.drain(..).partition(which);
        link.asked.extend(open);
        for request in &ended {
            send(&mut self.outputs, peer, link, &PeerBlob::Cancel { id: request.id });
        }
        ended
    }

    /// Ends the fetch for `host`: the scene is no longer pinned, and the application is told it
    /// is gone if it was told of it. The requests are the caller's to give up.
    fn end_fetch(&mut self, host: PeerKey) {
        let Some(fetch) = self.fetches.remove(&host) else { return };
        if !fetch.downloading.is_empty() {
            self.store_requests.push_back(StoreRequest::Leave { host });
        }
        if let Some(known) = &fetch.known {
            self.cache.unpin(known.names());
            self.cache.evict();
        }
        if fetch.told {
            self.outputs.push_back(ContentOutput::Event(ContentEvent::SceneGone { host }));
        }
    }

    /// Begins on the manifest the host named: refuses it by its length, takes it from the cache,
    /// or asks the driver's store or else the host for it.
    fn seek_manifest(&mut self, host: PeerKey, now_ms: u64) {
        let Some(fetch) = self.fetches.get(&host) else { return };
        let target = fetch.target;
        if !target.len_allowed() || target.len as usize > MAX_MANIFEST_LEN {
            return self.refuse(host, SceneRefusal::ManifestLen { len: target.len });
        }
        if let Some(held) = self.cache.get(&target) {
            let decoded = Manifest::decode(&held.data);
            self.cache.touch(&target.hash);
            return self.manifest_arrived(host, decoded, Source::Cache, now_ms);
        }
        if !fetch.partials.contains_key(&target) {
            self.recall(host, vec![(What::Manifest, target)], now_ms);
        }
        self.ask(host, now_ms);
    }

    /// Asks the driver's store for these, unless there is none or it does not answer: then they are not kept.
    fn recall(&mut self, host: PeerKey, wanted: Vec<(What, BlobRef)>, now_ms: u64) {
        let Some(fetch) = self.fetches.get_mut(&host) else { return };
        if self.settings.recall_wait_ms == 0 || self.store_silent {
            self.unkept(host, wanted.into_iter().map(|(what, _)| what).collect(), now_ms);
        } else if !wanted.is_empty() {
            let blobs = wanted.iter().map(|(_, blob)| *blob).collect();
            self.store_requests.push_back(StoreRequest::Recall { host, blobs });
            fetch.recalling.extend(wanted);
            let wait = self.settings.recall_wait_ms;
            fetch.recall_until_ms = now_ms.saturating_add(wait);
            fetch.recall_end_ms = now_ms.saturating_add(RECALL_WAITS * wait);
        }
    }

    /// The driver's store does not have these. The driver downloads those that are blobs if it can, and the rest
    /// is the host's to be asked for, which is the caller's to do.
    fn unkept(&mut self, host: PeerKey, wanted: Vec<What>, now_ms: u64) {
        let (Some(fetch), Some(link)) = (self.fetches.get_mut(&host), self.links.get(&host)) else { return };
        let mut blobs = Vec::new();
        for what in wanted {
            match (what, &fetch.known) {
                (What::Blob(index), Some(known)) if link.downloads => {
                    let blob = known.manifest.blobs[usize::from(index)];
                    if fetch.downloading.is_empty() {
                        fetch.download_until_ms = now_ms.saturating_add(DOWNLOAD_BEGINS_MS);
                    }
                    fetch.downloading.insert(what, (blob, 0));
                    blobs.push(blob);
                }
                _ => fetch.queue(what),
            }
        }
        if !blobs.is_empty() {
            self.store_requests.push_back(StoreRequest::Download { host, blobs });
        }
    }

    /// Gives up every download from `host`, and asks for what they lacked on the link.
    fn end_downloads(&mut self, host: PeerKey, now_ms: u64) {
        let (Some(fetch), Some(link)) = (self.fetches.get_mut(&host), self.links.get_mut(&host)) else { return };
        link.downloads = false;
        self.store_requests.push_back(StoreRequest::Leave { host });
        for what in std::mem::take(&mut fetch.downloading).into_keys() {
            fetch.queue(what);
        }
        self.ask(host, now_ms);
    }

    /// Tells the driver's store, if there is one, of a blob of the known scene of `host` that is held now.
    fn tell_store(&mut self, host: PeerKey, blob: BlobRef, from: Source) {
        if self.settings.recall_wait_ms > 0 {
            self.store_requests.extend(match from {
                Source::Host => Some(StoreRequest::Keep { host, blob }),
                Source::Cache => Some(StoreRequest::Used { host, blob }),
                Source::Store => None,
            });
        }
    }

    /// Refuses the scene the host named.
    fn refuse(&mut self, host: PeerKey, reason: SceneRefusal) {
        let Some(fetch) = self.fetches.get_mut(&host) else { return };
        fetch.stage = Stage::Refused(reason);
        fetch.partials.clear();
        fetch.told = true;
        if let Some(known) = fetch.known.take() {
            self.cache.unpin(known.names());
        }
        self.cache.evict();
        let event = ContentEvent::SceneRefused { host, manifest: fetch.target, reason };
        self.outputs.push_back(ContentOutput::Event(event));
    }

    /// The bytes of the manifest the host named are held, and this is what they decode to.
    fn manifest_arrived(&mut self, host: PeerKey, decoded: Result<Manifest, ManifestError>, from: Source, now_ms: u64) {
        let manifest = match decoded {
            Ok(manifest) => manifest,
            Err(error) => return self.refuse(host, SceneRefusal::Manifest(error)),
        };
        let len = manifest.blobs_len();
        if len > self.settings.scene_budget {
            return self.refuse(host, SceneRefusal::OverBudget { len, budget: self.settings.scene_budget });
        }
        let Some(fetch) = self.fetches.get_mut(&host) else { return };
        let name = fetch.target;

        // The new scene is pinned before the old one is let go, so what both list stays.
        self.cache.pin(scene_names(name, &manifest));
        if let Some(old) = fetch.known.take() {
            self.cache.unpin(old.names());
        }
        // Chunks of a blob the new manifest does not list are of no use any more.
        fetch.partials.retain(|blob, _| manifest.blobs.contains(blob));

        let mut known =
            Known { name, manifest, done: Vec::new(), queue: VecDeque::new(), blobs_done: 0, bytes_done: 0 };
        let mut ready = Vec::new();
        let mut untouched = Vec::new();
        for (index, blob) in known.manifest.blobs.iter().enumerate() {
            let held = self.cache.get(blob).is_some();
            known.done.push(held);
            if held {
                // The cache may have come to hold it from another host while chunks of it were
                // kept here. They are of no use any more, and would be counted on top of it.
                fetch.partials.remove(blob);
                self.cache.touch(&blob.hash);
                known.blobs_done += 1;
                known.bytes_done += u64::from(blob.len);
                ready.push(*blob);
            } else if fetch.partials.contains_key(blob) {
                // A blob there are chunks of is asked for before those there is nothing of, so
                // that the blobs with chunks are always the ones with requests open.
                known.queue.push_back(index as u16);
            } else {
                untouched.push((What::Blob(index as u16), *blob));
            }
        }
        let scene = known.manifest.clone();
        let complete = known.complete();
        fetch.known = Some(known);
        fetch.stage = Stage::Blobs;
        fetch.told = true;
        let progress = fetch.progress();
        let events = [ContentEvent::SceneKnown { host, manifest: name, scene }]
            .into_iter()
            .chain(ready.iter().map(|&blob| ContentEvent::BlobReady { host, blob }))
            .chain([ContentEvent::SceneProgress { host, progress }])
            .chain(complete.then_some(ContentEvent::SceneComplete { host }));
        self.outputs.extend(events.map(ContentOutput::Event));
        self.cache.evict();
        self.tell_store(host, name, from);
        for blob in ready {
            self.tell_store(host, blob, Source::Cache);
        }
        self.recall(host, untouched, now_ms);
        self.ask(host, now_ms);
    }

    /// Opens the requests that are due to `host` and have room: for the files that are wanted of it, and for its
    /// scene the manifest, or the next blobs in the queue. A blob the cache has come to hold meanwhile needs none.
    fn ask(&mut self, host: PeerKey, now_ms: u64) {
        self.ask_files(host);
        // A file that found no room is asked for next, or a scene of many blobs would leave it none until its end.
        let files = PersonFile::ALL.iter().filter_map(|kind| self.files.get(&(host, *kind)));
        let kept_free: usize = files.filter(|wanted| !wanted.asked).map(WantedFile::requests).sum();
        loop {
            let (Some(fetch), Some(link)) = (self.fetches.get_mut(&host), self.links.get_mut(&host)) else { return };
            if link.await_scene || fetch.retry_at_ms.is_some() || link.backlog > self.settings.backlog_high {
                return;
            }
            let (what, blob) = match (fetch.stage, &fetch.known) {
                (Stage::Manifest, _) if !link.asks_scene() && fetch.recalling.is_empty() => {
                    (What::Manifest, fetch.target)
                }
                (Stage::Blobs, Some(known)) => match known.queue.front() {
                    Some(index) => (What::Blob(*index), known.manifest.blobs[usize::from(*index)]),
                    None => return,
                },
                _ => return,
            };
            if what != What::Manifest && self.cache.get(&blob).is_some() {
                self.cache.touch(&blob.hash);
                fetch.partials.remove(&blob);
                if let Some(known) = &mut fetch.known {
                    known.queue.pop_front();
                }
                self.blob_ready(host, what, blob, Source::Cache);
                continue;
            }

            let (first, values_held) = match fetch.partials.get(&blob) {
                Some(partial) => (partial.next(), partial.values.is_some()),
                None => (0, false),
            };
            let values_needed = blob.chunk_count() > 1 && !values_held;
            // A `GetHashes` and its `Get` go together or not at all: see `PeerBlob::Get`.
            let requests = 1 + usize::from(values_needed);
            let Some(first_id) = link.next_id else { return };
            let Some(last_id) = first_id.checked_add(requests as u32 - 1) else { return };
            if link.asked.len() + requests + kept_free > MAX_BLOB_REQUESTS {
                return;
            }

            if !link.asks_scene() {
                // The time requests may take to deliver counts from when there are some.
                fetch.quiet_since_ms = now_ms;
            }
            fetch.partials.entry(blob).or_default();
            if let Some(known) = &mut fetch.known
                && what != What::Manifest
            {
                known.queue.pop_front();
            }
            link.next_id = last_id.checked_add(1);
            let (what, scenes_seen) = (Purpose::Scene(what), link.scenes_seen);
            if values_needed {
                link.asked.push_back(Asked { id: first_id, blob, what, part: Part::Values, scenes_seen });
                send(&mut self.outputs, host, link, &PeerBlob::GetHashes { id: first_id, blob });
            }
            link.asked.push_back(Asked { id: last_id, blob, what, part: Part::Chunks { next: first }, scenes_seen });
            send(&mut self.outputs, host, link, &PeerBlob::Get { id: last_id, blob, first });
        }
    }

    /// An answer arrived from `peer`. See [`PeerBlob`] for which answers break the protocol.
    fn answer_arrived(&mut self, peer: PeerKey, id: u32, answer: Answer, now_ms: u64) {
        let Some(link) = self.links.get_mut(&peer) else { return };
        let Some(asked) = link.asked.front().copied().filter(|asked| asked.id == id) else {
            // Not the answer that is due. It is dropped if it answers a request that was given
            // up and nothing sent later has been answered yet, and breaks the protocol if not.
            let sent = link.next_id.is_none_or(|next| id < next);
            let open = link.asked.iter().any(|asked| asked.id == id);
            if sent && !open && u64::from(id) >= link.answered_below {
                link.answered_below = u64::from(id);
                return;
            }
            return self.close(peer);
        };
        // The peer answers one request after the other, so whatever waits on the link has been heard of.
        for kind in PersonFile::ALL {
            if let Some(wanted) = self.files.get_mut(&(peer, kind)) {
                wanted.quiet_since_ms = now_ms;
            }
        }
        let what = match asked.what {
            Purpose::Scene(what) => what,
            Purpose::File(kind) => return self.file_answered(peer, kind, asked, answer, now_ms),
        };
        let Some(fetch) = self.fetches.get_mut(&peer) else { return };
        let blob = asked.blob;
        match (answer, asked.part) {
            (Answer::Missing, _) => {
                link.asked.pop_front();
                link.answered_below = u64::from(id) + 1;
                if asked.part == Part::Values
                    && let Some(at) = link.asked.iter().position(|other| other.blob == blob)
                    && let Some(get) = link.asked.remove(at)
                {
                    // The chunks of the `Get` behind it could not be checked.
                    send(&mut self.outputs, peer, link, &PeerBlob::Cancel { id: get.id });
                }
                fetch.requeue([what].into_iter());
                if link.scenes_seen <= asked.scenes_seen {
                    link.await_scene = true;
                }
                self.ask(peer, now_ms);
            }
            (Answer::Values(values), Part::Values) => {
                let right = match fetch.partials.get_mut(&blob) {
                    Some(partial) => partial.take_values(&blob, values),
                    None => root_from_values(&values, blob.len) == Some(blob.hash),
                };
                if !right {
                    return self.close(peer);
                }
                link.asked.pop_front();
                link.answered_below = u64::from(id) + 1;
                fetch.heard(now_ms);
                self.ask(peer, now_ms);
            }
            (Answer::Chunk { index, data }, Part::Chunks { next }) => {
                let Some(partial) = fetch.partials.get_mut(&blob) else { return self.close(peer) };
                if !partial.take_chunk(&blob, next, index, &data) {
                    return self.close(peer);
                }
                fetch.heard(now_ms);
                if index + 1 < blob.chunk_count() {
                    link.answered_below = u64::from(id);
                    if let Some(open) = link.asked.front_mut() {
                        open.part = Part::Chunks { next: index + 1 };
                    }
                    if what != What::Manifest {
                        let progress = fetch.progress();
                        self.outputs
                            .push_back(ContentOutput::Event(ContentEvent::SceneProgress { host: peer, progress }));
                    }
                    return;
                }
                link.asked.pop_front();
                link.answered_below = u64::from(id) + 1;
                let Some(partial) = fetch.partials.remove(&blob) else { return };
                let values = partial.values.unwrap_or_else(|| vec![blob.hash]);
                match what {
                    What::Manifest => {
                        let decoded = Manifest::decode(&partial.data);
                        self.cache.store(blob.hash, partial.data, values);
                        self.manifest_arrived(peer, decoded, Source::Host, now_ms);
                    }
                    What::Blob(_) => {
                        self.cache.store(blob.hash, partial.data, values);
                        self.cache.evict();
                        self.blob_ready(peer, what, blob, Source::Host);
                        self.ask(peer, now_ms);
                    }
                }
            }
            (Answer::Values(_), Part::Chunks { .. }) | (Answer::Chunk { .. }, Part::Values) => self.close(peer),
        }
    }

    // --- internals: files ---

    /// This file of `peer` is wanted no longer.
    fn leave_file(&mut self, peer: PeerKey, kind: PersonFile) {
        if self.files.remove(&(peer, kind)).is_some_and(|wanted| wanted.asked) {
            self.cancel(peer, |asked| asked.what == Purpose::File(kind));
        }
    }

    /// The file wanted of `peer` is given up, and the driver is told.
    fn miss_file(&mut self, peer: PeerKey, kind: PersonFile) {
        let Some(file) = self.files.get(&(peer, kind)).map(|wanted| wanted.file) else { return };
        self.leave_file(peer, kind);
        self.outputs.push_back(ContentOutput::Event(ContentEvent::FileMissed { peer, file }));
    }

    /// Asks `peer` for the files wanted of it, once there is room on the link: for what its person rides first, and
    /// what they look like is asked for again behind that, if it was asked for already.
    fn ask_files(&mut self, peer: PeerKey) {
        let waits = |wanted: Option<&WantedFile>| wanted.is_some_and(|wanted| !wanted.asked);
        if waits(self.files.get(&(peer, PersonFile::Mount)))
            && self.links.get(&peer).is_some_and(|link| link.backlog <= self.settings.backlog_high)
            && let Some(looks) = self.files.get_mut(&(peer, PersonFile::Avatar))
            && std::mem::take(&mut looks.asked)
        {
            self.cancel(peer, |asked| asked.what == Purpose::File(PersonFile::Avatar));
        }
        for kind in PersonFile::ALL {
            self.ask_file(peer, kind);
            if waits(self.files.get(&(peer, kind))) {
                return;
            }
        }
    }

    /// Asks `peer` for this file, if it is wanted and there is room on the link: from the first chunk that is not held.
    fn ask_file(&mut self, peer: PeerKey, kind: PersonFile) {
        let (Some(wanted), Some(link)) = (self.files.get_mut(&(peer, kind)), self.links.get_mut(&peer)) else { return };
        let requests = wanted.requests();
        let room = link.backlog <= self.settings.backlog_high && link.asked.len() + requests <= MAX_BLOB_REQUESTS;
        if wanted.asked || !room {
            return;
        }
        let Some(first_id) = link.next_id else { return };
        let Some(last_id) = first_id.checked_add(requests as u32 - 1) else { return };
        wanted.asked = true;
        link.next_id = last_id.checked_add(1);
        let (blob, what, scenes_seen) = (wanted.file, Purpose::File(kind), link.scenes_seen);
        if requests > 1 {
            link.asked.push_back(Asked { id: first_id, blob, what, part: Part::Values, scenes_seen });
            send(&mut self.outputs, peer, link, &PeerBlob::GetHashes { id: first_id, blob });
        }
        let first = wanted.partial.next();
        link.asked.push_back(Asked { id: last_id, blob, what, part: Part::Chunks { next: first }, scenes_seen });
        send(&mut self.outputs, peer, link, &PeerBlob::Get { id: last_id, blob, first });
    }

    /// An answer to the oldest request open to `peer` arrived, which is for this file.
    fn file_answered(&mut self, peer: PeerKey, kind: PersonFile, asked: Asked, answer: Answer, now_ms: u64) {
        let (Some(wanted), Some(link)) = (self.files.get_mut(&(peer, kind)), self.links.get_mut(&peer)) else { return };
        let blob = asked.blob;
        link.answered_below = u64::from(asked.id);
        match (answer, asked.part) {
            (Answer::Missing, _) => {
                link.asked.pop_front();
                link.answered_below += 1;
                self.miss_file(peer, kind);
            }
            (Answer::Values(values), Part::Values) => {
                if !wanted.partial.take_values(&blob, values) {
                    return self.close(peer);
                }
                link.asked.pop_front();
                link.answered_below += 1;
            }
            (Answer::Chunk { index, data }, Part::Chunks { next }) => {
                if !wanted.partial.take_chunk(&blob, next, index, &data) {
                    return self.close(peer);
                }
                if index + 1 < blob.chunk_count() {
                    if let Some(open) = link.asked.front_mut() {
                        open.part = Part::Chunks { next: index + 1 };
                    }
                    return;
                }
                link.asked.pop_front();
                link.answered_below += 1;
                let data = std::mem::take(&mut wanted.partial.data);
                self.files.remove(&(peer, kind));
                self.outputs.push_back(ContentOutput::Event(ContentEvent::FileReady { peer, file: blob, data }));
            }
            (Answer::Values(_), Part::Chunks { .. }) | (Answer::Chunk { .. }, Part::Values) => return self.close(peer),
        }
        // A request has ended, so there may be room for the next one for its scene.
        self.ask(peer, now_ms);
    }

    /// A blob of the known scene of `host` is in the cache: the application and the driver's store
    /// are told.
    fn blob_ready(&mut self, host: PeerKey, what: What, blob: BlobRef, from: Source) {
        let Some(fetch) = self.fetches.get_mut(&host) else { return };
        let (What::Blob(index), Some(known)) = (what, &mut fetch.known) else { return };
        let Some(done) = known.done.get_mut(usize::from(index)).filter(|done| !**done) else { return };
        *done = true;
        known.blobs_done += 1;
        known.bytes_done += u64::from(blob.len);
        let complete = known.complete();
        let progress = fetch.progress();
        let events = [ContentEvent::BlobReady { host, blob }, ContentEvent::SceneProgress { host, progress }]
            .into_iter()
            .chain(complete.then_some(ContentEvent::SceneComplete { host }));
        self.outputs.extend(events.map(ContentOutput::Event));
        self.tell_store(host, blob, from);
    }
}
