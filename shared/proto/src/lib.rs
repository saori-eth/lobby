//! The wire protocol: every message, how it is encoded and what it means.
//!
//! This crate is the protocol's only specification. A rule that both ends must follow is written
//! on the message it governs, and the node and client state machines cite these docs.
//!
//! # Who talks to whom
//!
//! * A **peer** is one connected device, named by its [`PeerKey`] (its device public key). A person
//!   ([`IdentityId`]) may have several peers online at once, such as a host machine and a headset.
//! * A **node** is a light server. It signs peers in, learns where each one is, decides who should
//!   hear whom (by a rule of its own), and passes signalling between peers so they can open a direct
//!   link. It can also relay encrypted peer frames and cache public, static
//!   [`Facade`] records for claims it owns. These records are visible to the node.
//! * Two introduced peers exchange poses on a **link**, directly or through a relay.
//! * A **block** is a box of the world that one peer, its **host**, has claimed and serves content
//!   in for as long as it is signed in. Each cell of the world's grid has two nodes that arbitrate
//!   it ([`district_nodes`]), so that one of them can go away for a while: each decides whose claim stands
//!   there ([`ClientToNode::Claim`]) and tells peers of the blocks near them
//!   ([`NodeToClient::Blocks`]). The two do not talk to each other. The host claims at both, in an
//!   order that keeps them of one mind, and a visitor visits at both.
//! * A **visitor** of a block is a peer the node has admitted to it ([`ClientToNode::Visit`]). The
//!   node introduces each visitor to the host, so the two hold a link for as long as the visit
//!   lasts, wherever the host's own avatar is.
//! * A block's **content** is what its host declares is in it: one **program**, a set of files
//!   of which one is run. It is described by one [`Manifest`], which the host names to each
//!   visitor on their link ([`PeerReliable::Scene`]). The manifest and the files it lists are
//!   **blobs**: runs of bytes named by their hash ([`BlobRef`]), which a visitor asks the host for
//!   and checks as they arrive ([`PeerBlob`]).
//! * The engine that shows a block runs its program, at the host and at each visitor. What the
//!   files mean is that engine's affair: the protocol carries them unread, and it carries unread
//!   what the copies of a running program say to each other, on the link between the host and a
//!   visitor ([`PeerReliable::Program`]) and beside a pose to anybody who is in the same block
//!   ([`PeerDatagram::PoseWith`]).
//!
//! # Connections and channels
//!
//! | Between | Carries | Delivery |
//! |---|---|---|
//! | peer and node | [`ClientToNode`], [`NodeToClient`] | reliable, ordered, one message per frame |
//! | peer and peer, `ctl` channel | [`PeerReliable`] | reliable, ordered, one message per frame |
//! | peer and peer, `pose` channel | [`PeerDatagram`] | unreliable, unordered, one message per datagram |
//! | peer and peer, `blob` channel | [`PeerBlob`] | reliable, ordered, one message per frame |
//!
//! Direct links keep bulk bytes off the control channel. On a relay, all three channels
//! share the same ordered WebSocket and a lost TCP segment can delay them all.
//! The channels of a link keep no order between them: what is sent first
//! on one can arrive after what is sent later on another.
//!
//! # Encoding
//!
//! Every message is encoded with [postcard](https://postcard.jamesmunns.com/wire-format). An enum's
//! variant index is its packet id, so variants are only ever appended, never reordered or removed.
//! A message with an index its receiver does not know does not decode, which is a protocol error
//! like any other bytes that do not decode. So a variant is appended together with a new
//! version: of [`NODE_VERSION`] if it goes between a client and a node, and of [`PEER_VERSION`] if it
//! goes between two peers. Nobody sends another a variant of a version the other does not speak.
//! Signatures are made over the exact bytes described on the signed message, never over a
//! re-encoding.
//!
//! # Time
//!
//! Every time on the wire or in a state machine is Unix time in milliseconds.

use mv_identity::{Bytes32, DeviceCert, DevicePublicKey, DeviceSignature, IdentityId};
use serde::{Deserialize, Serialize, de::DeserializeOwned};

pub use mv_identity;

mod avatars;
pub mod blob;
mod crowd;
mod exteriors;
mod lists;
pub mod manifest;
mod pace;
mod packed;
mod relay;
mod skyline;
mod world;

pub use avatars::*;
pub use blob::*;
pub use crowd::*;
pub use exteriors::*;
pub use lists::*;
pub use manifest::*;
pub use pace::*;
pub use packed::*;
pub use relay::*;
pub use skyline::*;
pub use world::*;

/// The release of the whole world's software, as text: a deploy of lobby.ws that asks nobody to update is
/// the next hundredth (1.01 after 1), one that raises a version below, so that nodes or hosts should be
/// updated, the next tenth (1.1 after 1.01), and the next whole number is what the owner names so.
///
/// It is no protocol version, and no message carries it. Each release's node, peer and program API
/// versions are listed in `docs/versions.md`.
pub const RELEASE: &str = "1.63";

/// The newest version of what a client and a node say to each other, which a client offers in
/// [`ClientToNode::Auth`]. Version 1 is everything this crate describes as of [`RELEASE`] 1, and version 2,
/// of release 1.1, adds what says "Version 2": a block's exterior kept and handed out by its nodes.
/// Version 3 adds direct-only standalone hosts. These hosts require at least version 3.
/// Version 4 adds the optional page presence message. Version 5 adds avatar files ([`AVATARS_VERSION`]), and exteriors
/// of up to [`Facade::EXTERIOR_BYTES`] that are fetched as files ([`EXTERIORS_VERSION`]).
///
/// A node speaks every version from [`NODE_VERSION_OLDEST`] to this one, each with the sessions that
/// offered it, and rejects the rest with [`RejectReason::UnsupportedVersion`]. A client that is so
/// rejected connects again and offers one version lower, down to its own oldest, and begins with its
/// newest again on the next connection. Upgrade nodes before starting a standalone host.
pub const NODE_VERSION: u16 = 5;
/// First node version with [`ClientToNode::Presence`].
pub const PRESENCE_VERSION: u16 = 4;
/// First node version with [`ClientToNode::DirectHost`] and [`NodeToClient::VisitingDirect`].
pub const DIRECT_HOST_VERSION: u16 = 3;
/// The oldest version of what a client and a node say to each other that is still spoken. See
/// [`NODE_VERSION`].
pub const NODE_VERSION_OLDEST: u16 = 1;

/// How many numbers a session may name peers by ([`ClientToNode::Route`]): from 0 to one less than this.
pub const MAX_ROUTES: u16 = 1024;

/// The newest version of what two peers say to each other that this crate describes: the messages
/// on their link, and what a block's host serves. Version 1 is everything this crate describes, as of
/// [`RELEASE`] 1. Version 2 adds [`PeerReliable::Files`]. Version 3 adds links to a standalone host over a
/// WebSocket (*Links over a WebSocket* at [`Signal`]), and has room for programs of [`MAX_PROGRAM_LEN`], of which
/// an older peer takes a fourth. Version 4 adds [`PeerReliable::Emote`].
///
/// Each peer tells its nodes the newest and the oldest version it speaks
/// ([`ClientToNode::Speaks`]). Two peers are **compatible** if the newest of each is at least the
/// oldest of the other, and the version between them is the lower of their two newest. A node
/// introduces only compatible peers, and tells each the other's newest where it is not its own
/// ([`NodeToClient::Versions`]).
pub const PEER_VERSION: u16 = 4;
/// First peer version whose visitors ask a standalone host for its address first: see *Links over a WebSocket* at
/// [`Signal`].
pub const SOCKET_VERSION: u16 = 3;
/// First peer version with [`PeerReliable::Files`].
pub const FILES_VERSION: u16 = 2;
/// The oldest version of what two peers say to each other that is still spoken. See
/// [`PEER_VERSION`].
pub const PEER_VERSION_OLDEST: u16 = 1;
/// First version that can play gestures.
pub const EMOTE_VERSION: u16 = 4;
/// Largest packed custom animation.
pub const MAX_EMOTE_LEN: usize = 4096;

/// Fingerprint for deciding whether a link has already been sent a clip.
pub fn emote_hash(clip: &[u8]) -> [u8; 16] {
    blake3::hash(clip).as_bytes()[..16].try_into().unwrap()
}

/// How long a node leaves a session without a message, in milliseconds. When it has had nothing to say
/// for this long it sends [`NodeToClient::Alive`].
pub const NODE_ALIVE_MS: u32 = 5_000;
/// How long a client hears nothing at all from a node before it takes the connection for dead, in
/// milliseconds. See [`NodeToClient::Alive`].
pub const NODE_SILENT_MS: u32 = 15_000;

/// The largest encoded [`ClientToNode`] or [`NodeToClient`] message. A longer one is a protocol
/// error and the connection is closed.
pub const MAX_NODE_MESSAGE_LEN: usize = 64 * 1024;
/// The largest encoded [`PeerReliable`] message.
pub const MAX_PEER_RELIABLE_LEN: usize = 64 * 1024;
/// The largest encoded [`PeerDatagram`]. It must fit one network packet with room for headers.
pub const MAX_PEER_DATAGRAM_LEN: usize = 1024;
/// The longest section a [`PeerDatagram::PoseWith`] carries, in bytes. With the longest pose in
/// front of it the datagram stays within [`MAX_PEER_DATAGRAM_LEN`].
pub const MAX_SECTION_LEN: usize = 888;
/// How many [`PeerDatagram`]s a receiver takes from one peer in a second: twice what the fastest
/// interval between poses comes to. At [`MAX_PEER_DATAGRAM_LEN`] each, that is 16 KiB a second.
pub const DATAGRAMS_PER_S: u32 = 16;
/// How much of that rate a peer may have saved up, as the time it takes to fill it: two seconds,
/// which is 32 datagrams.
pub const DATAGRAM_BURST_MS: u32 = 2_000;
/// The largest signalling payload a node will pass on in a [`ClientToNode::Signal`].
pub const MAX_SIGNAL_PAYLOAD_LEN: usize = 16 * 1024;
/// The largest payload of a [`PeerReliable::Program`], in bytes.
pub const MAX_PROGRAM_PAYLOAD_LEN: usize = 16 * 1024;
/// How many [`PeerReliable::Program`] messages a peer sends one other peer in a second.
pub const PROGRAM_MESSAGES_PER_S: u32 = 60;
/// How many bytes of [`PeerReliable::Program`] payload a peer sends one other peer in a second.
pub const PROGRAM_BYTES_PER_S: u32 = 64 * 1024;
/// How much a sender may have saved up, as the time the two rates take to fill it: two seconds,
/// which is 120 messages and 128 KiB.
pub const PROGRAM_BURST_MS: u32 = 2_000;
/// How much more than that a receiver allows for before it takes the sender to have broken the
/// protocol: ten seconds of both rates. `ctl` is reliable, so what was sent over ten seconds can
/// arrive in one moment after a stall, and an honest sender must not be cut off for it.
pub const PROGRAM_SLACK_MS: u32 = 10_000;
/// The longest statement of a [`PeerReliable::About`], in bytes.
pub const MAX_ABOUT_LEN: usize = 2 * 1024;
/// The longest [`PeerReliable::Files`] address, in bytes.
pub const MAX_FILES_ADDRESS_LEN: usize = 255;
/// The longest text of a [`PeerReliable::Say`], in bytes of UTF-8.
pub const MAX_SAY_LEN: usize = 1_000;
/// How long a peer takes to save up one more [`PeerReliable::About`] or [`PeerReliable::Say`], in milliseconds.
pub const WORDS_EVERY_MS: u32 = 1_000;
/// How many of the two together a sender may have saved up.
pub const WORDS_BURST: u32 = 5;
/// How many a receiver lets a peer have saved up. `ctl` is reliable, so after a stall many arrive at once.
pub const WORDS_BURST_TAKEN: u32 = 20;
/// The most identities in a [`ClientToNode::Following`].
pub const MAX_FOLLOWING: usize = 1_000;

/// Signature domain for [`ClientToNode::Auth`]. See [`auth_message`].
pub const DOMAIN_NODE_AUTH: &[u8] = b"mv/node-auth/v1";
/// Signature domain for [`Signal`]. See [`signal_message`].
pub const DOMAIN_SIGNAL: &[u8] = b"mv/signal/v1";
/// The context string from which the key that ranks nodes for a district is derived. See
/// [`district_nodes`].
const OWNER_CONTEXT: &str = "mv/cell-owner/v1";

/// The side of a cell, in which nodes measure who sees what, in metres. See [`Cell`].
pub const CELL_SIZE_M: i32 = 64;
/// The side of a district, in metres. See [`District`].
pub const DISTRICT_SIZE_M: i32 = 256;
/// How far a block keeps from every edge of its district, in metres: half an avenue, which runs along
/// every line between two districts. See [`BlockBounds`].
pub const BLOCK_MARGIN_M: i32 = 12;
/// The least ground between two blocks, in metres: a lane. See [`BlockBounds::clear_of`].
pub const BLOCK_GAP_M: i32 = 10;
/// The tallest a block may be, in metres, if it is wide enough for it. See [`most_height`].
pub const BLOCK_MAX_HEIGHT_M: u16 = 500;
/// How tall any block may be, however narrow it is, in metres. See [`most_height`].
pub const BLOCK_ANY_HEIGHT_M: u16 = 64;
/// How many times as tall as its longer side a block may be above [`BLOCK_ANY_HEIGHT_M`]. See [`most_height`].
pub const BLOCK_MAX_SLENDER: u16 = 10;
/// The longest a block may be along x or along z, in metres: a district less the margin at both of
/// its edges. See [`BlockBounds`].
pub const BLOCK_MAX_SIDE_M: u16 = (DISTRICT_SIZE_M - 2 * BLOCK_MARGIN_M) as u16;
/// The same in the four districts that meet at the start of the world ([`District::is_central`]), so
/// that many people find room there.
pub const BLOCK_MAX_SIDE_CENTRAL_M: u16 = 60;
/// The most blocks a peer may visit at once through one node. See [`ClientToNode::Visit`].
pub const MAX_VISITS: usize = 8;

/// A point or direction in metres. `y` is up; the ground plane is `x` and `z`.
pub type Vec3 = [f32; 3];

/// A peer's name: the public key of the device it runs on.
pub type PeerKey = DevicePublicKey;

/// A node's name: 32 bytes the operator publishes alongside the node's address.
#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Debug, Serialize, Deserialize)]
pub struct NodeId(pub Bytes32);

// ---------------------------------------------------------------------------------------------
// Peer and node
// ---------------------------------------------------------------------------------------------

/// What a node sends a peer.
///
/// The exchange on a new connection is fixed: the node sends [`NodeToClient::Challenge`], the peer
/// answers [`ClientToNode::Auth`], and the node answers [`NodeToClient::Welcome`] or
/// [`NodeToClient::Reject`]. Anything else before `Welcome` is a protocol error.
#[derive(Clone, PartialEq, Debug, Serialize, Deserialize)]
pub enum NodeToClient {
    /// The first message on every connection.
    Challenge {
        /// The node's name. The peer signs it so an `Auth` cannot be replayed to another node.
        node: NodeId,
        /// 32 fresh random bytes.
        nonce: Bytes32,
    },
    /// The peer is signed in. From now on it may send every [`ClientToNode`] message but
    /// [`ClientToNode::Auth`], which after `Welcome` is a protocol error. It need not send
    /// [`ClientToNode::Announce`] first: see there for what a peer that has not announced is
    /// given.
    Welcome(SessionParams),
    /// The node refuses the peer and closes the connection.
    Reject(RejectReason),
    /// Changes to the set of peers this peer is introduced to. See [`PeerUpdate`].
    Peers {
        /// Peers that are new to this peer, or whose flags changed.
        updates: Vec<PeerUpdate>,
        /// Peers this peer is no longer introduced to. It should close its link to each.
        gone: Vec<PeerKey>,
    },
    /// A signalling payload from another peer, passed on unchanged. The receiver verifies it with
    /// [`Signal::verify`] before using it.
    Signal {
        /// The peer that sent it.
        from: PeerKey,
        /// What it sent.
        signal: Signal,
    },
    /// The node is ending the session and closes the connection.
    Bye(ByeReason),
    /// The answer to a [`ClientToNode::Claim`] that stands: the peer now holds these bounds, and
    /// any bounds it held before at this node are given up. The block is the same block, and
    /// its visitors stay with it (see [`ClientToNode::Visit`]).
    Claimed {
        /// The bounds of the claim this answers.
        bounds: BlockBounds,
    },
    /// The answer to a [`ClientToNode::Claim`] that does not stand. Whatever the peer held before
    /// it still holds.
    ClaimRefused {
        /// The bounds of the claim this answers.
        bounds: BlockBounds,
        /// Why.
        reason: ClaimRefusal,
    },
    /// Changes to the set of blocks this peer is told of. See [`Block`].
    ///
    /// A node tells a peer that has announced where it is of the blocks in the peer's **view**:
    /// those near where the peer stood when the node last worked the view out. How near is the
    /// node's choice. A peer is never told of its own block: the answer to its claim is how it
    /// knows.
    ///
    /// The node works this out and sends it from time to time, not at every change, so what
    /// counts is where the peer stands and what each block is at that moment, not the steps in
    /// between. A block claimed and given up in between is never listed. A host that gives up
    /// its claim and claims again in between has, for the peers that were told of its block,
    /// only changed it: they are sent an update, nothing at all if the block is as they were
    /// told, or the block listed gone if the new claim lies out of their view.
    ///
    /// A node lists only blocks in the districts it arbitrates (see [`district_nodes`]): those are the
    /// claims it decides. A peer that knows the world's list of nodes therefore does not count a
    /// [`Block`] listed by a node that does not arbitrate the district of its box. Otherwise one
    /// node could put its own description over any block in the world and draw to itself the
    /// visits meant for it. What this does not prevent: a block is named by its host, so a node can
    /// list the host of a block elsewhere in a district that it does arbitrate, and a peer that believes it
    /// takes the block to have moved there.
    ///
    /// Nor does it count one listed by the district's second node while the first is signed in to and
    /// lists there a block of another host that the box is not [clear of](BlockBounds::clear_of):
    /// where the two nodes differ, the first is believed. A peer that does not know the list
    /// cannot tell any of this, and takes what it is told.
    Blocks {
        /// Blocks that are new to this peer, or that changed. An update replaces whatever this
        /// node told the peer before about a block with the same host. That holds for an update
        /// the peer drops as well: what it was told before no longer stands either.
        updates: Vec<Block>,
        /// The hosts of blocks this peer is no longer told of: the host gave up its claim or its
        /// session ended, the peer moved out of view of the block, or its host moved it out of
        /// the peer's view. If the peer was a visitor of such a block the visit is over (see
        /// [`NodeToClient::VisitEnded`]).
        gone: Vec<PeerKey>,
    },
    /// The answer to a [`ClientToNode::Visit`] that is granted: the peer is now a visitor of the
    /// block `host` hosts, or was one already.
    Visiting {
        /// The host of the block, as the peer named it.
        host: PeerKey,
    },
    /// The answer to a [`ClientToNode::Visit`] that is refused. Nothing changes.
    VisitRefused {
        /// The host of the block, as the peer named it.
        host: PeerKey,
        /// Why.
        reason: VisitRefusal,
    },
    /// The node has ended the peer's visit to the block `host` hosts. It does so when the host
    /// gives up its claim or the host's session ends, and when the peer is no longer told of the
    /// block, because the peer moved out of view of it or its host moved it out of the peer's
    /// view. Sent to a visitor only, and never in answer to its own [`ClientToNode::Leave`].
    ///
    /// A peer takes this and the [`NodeToClient::Blocks`] that lists the block gone in either
    /// order. When the visit ends with the claim, `VisitEnded` is sent at once and the block is
    /// listed gone later, or not at all if by then the host has claimed again in the peer's
    /// view. When it ends because the peer is no longer told of the block, the `Blocks` that
    /// lists it gone is sent first and `VisitEnded` follows it.
    VisitEnded {
        /// The host of the block.
        host: PeerKey,
    },
    /// Sent to a host: `peer` is now a visitor of its block. The node introduces the two when
    /// it next sends [`NodeToClient::Peers`], if they are not introduced already. A visit that
    /// has ended by then is never introduced.
    ///
    /// The node sends `VisitorJoined` for a claim only after the [`NodeToClient::Claimed`] that
    /// granted it, and never for a block that has [`Block::max_visitors`] visitors or more,
    /// going by the claim it last answered `Claimed`. A host may treat one beyond that cap as a
    /// protocol error: the node admits nobody beyond it (see [`ClientToNode::Visit`]), so it
    /// never has cause to send one.
    ///
    /// A host is not told when its own claim ends: every visit ends with it, and the host
    /// forgets its visitors itself when it sends [`ClientToNode::Release`] or loses its session.
    /// The node may have sent a `VisitorJoined` or a [`NodeToClient::VisitorLeft`] before it
    /// heard the `Release`. Those tell of visits that ended with the claim, so a host that has
    /// sent `Release` ignores `VisitorJoined` and `VisitorLeft` until the `Claimed` that answers
    /// a claim it sent after that `Release`. A host that counted them would keep a visitor the
    /// node never tells it has left.
    VisitorJoined {
        /// The visitor.
        peer: PeerKey,
    },
    /// Sent to a host: `peer` is no longer a visitor of its block. It sent
    /// [`ClientToNode::Leave`], its session ended, or the node ended the visit because the peer
    /// is no longer told of the block (see [`NodeToClient::VisitEnded`]). The node sends this
    /// for every visit that ends while the host's claim stands, so a host that follows
    /// [`NodeToClient::VisitorJoined`] and this knows its visitors.
    VisitorLeft {
        /// The peer that was a visitor.
        peer: PeerKey,
    },
    /// An opaque frame from an introduced peer. Verify it before delivery.
    Relay {
        /// Sender on this node.
        from: PeerKey,
        /// The unchanged envelope.
        frame: RelayFrame,
    },
    /// A reliable frame could not be queued. Abandon the affected link and retry.
    RelayBusy {
        /// Other endpoint of the refused route.
        peer: PeerKey,
        /// Request signature prefix. A late report cannot close a newer attempt.
        attempt: [u8; 16],
    },
    /// The newest [`PEER_VERSION`] of peers this peer is being introduced to.
    ///
    /// The node sends it right before the [`NodeToClient::Peers`] whose `updates` introduce these
    /// peers, and names only those whose newest version is not the one the receiver gave in its own
    /// [`ClientToNode::Speaks`]. So a peer that is introduced without one speaks the receiver's own.
    /// What was said of a peer lasts as long as the introduction by this node.
    Versions {
        /// The peers. Each compatible with the receiver: the node introduces no others.
        peers: Vec<PeerVersion>,
    },
    /// The node is there and has nothing to say.
    ///
    /// The node sends it when it has sent this session nothing for [`NODE_ALIVE_MS`]. A client that
    /// receives no message of any kind for [`NODE_SILENT_MS`] in which it was itself running takes the
    /// connection for dead. Without it a node whose machine or network vanished would
    /// keep its place until the transport noticed, which can take many minutes.
    Alive,
    /// Low-priority replacements and removals for an opted-in viewer.
    /// A sequence of postcard [`FacadeDelta`] records, at most 1021 bytes.
    /// Ordered and reliable. Discard the view on losing this session.
    /// Never grants a visit or peer introduction.
    ///
    /// A node sends what it holds, so both nodes of a district ([`district_nodes`]) send the previews in it, and a
    /// viewer signed in to both goes on seeing a building while one of them is away. Where they differ the
    /// first is believed, as with [`NodeToClient::Blocks`]: a preview from the second does not count while
    /// the first sends one for the same corner, or sends one or lists a block with another box that it is not
    /// [clear of](BlockBounds::clear_of). The first's counts with the solids the second has beyond it,
    /// if both begin alike.
    Skyline(Vec<u8>),
    /// How many people are inside blocks this peer is told of.
    ///
    /// Since a node introduces nobody on the street to those inside, this is how a peer knows that a block is
    /// not empty. Counted are the visitors this node admitted who said that they are in the block's room and not on
    /// the street ([`Rooms`]), so there are never more than [`Block::max_visitors`].
    ///
    /// The node sends it behind the [`NodeToClient::Blocks`] that first lists the block, if anybody is
    /// inside, and afterwards when the number has changed, from time to time and not at every change. It
    /// lasts until the next one for the block or until the block is listed gone.
    Inside {
        /// The blocks and how many are in each.
        blocks: Vec<BlockCount>,
    },
    /// Where the peer's friends are, as far as that has changed.
    ///
    /// A friend is a signed-in peer whose identity is in the receiver's [`ClientToNode::Following`] and whose own
    /// list holds the receiver's identity. So nobody is told of anybody who does not follow them, nor that there
    /// was nothing to tell. How far apart the two are and which rooms they are in has no part in it.
    ///
    /// The node sends it from time to time and not at every change. A receiver applies `gone` before `found`.
    Friends {
        /// Friends who were not there before, or who are in another cell than the receiver was last told.
        found: Vec<Friend>,
        /// Peers the receiver was told of and who are its friends no longer, or no longer signed in.
        gone: Vec<PeerKey>,
    },
    /// The people out to the view distance, for a peer that asked ([`ClientToNode::WatchCrowd`]). See
    /// [`Crowd`].
    Crowd(Crowd),
    /// A [`NodeToClient::Relay`] from the peer the receiver named `route` ([`ClientToNode::Route`]).
    ///
    /// The node sends it in place of a `Relay` to a receiver that has named the sender, and a `Relay` to one
    /// that has not. It is a `Relay` in all but how it is written: about 33 bytes fewer for every frame.
    RelayOn {
        /// The receiver's number for the sender.
        route: u16,
        /// The unchanged envelope, written short (see [`ClientToNode::RelayOn`]).
        #[serde(with = "crate::relay::short_frame")]
        frame: RelayFrame,
    },
    /// Version 2. The compressed shape records requested at this corner. Verify
    /// their name against the current announcement before inflating or drawing.
    Exterior([i32; 2], Vec<u8>),
    /// Version 3. Replaces [`Self::Visiting`] on admission to a [`ClientToNode::DirectHost`].
    /// Only a requested, granted visit authorizes a direct link. The two ends exchange
    /// WebRTC signals through the node and can learn each other's addresses. All peer
    /// channels use this direct link. If it fails, retry directly, never through a relay.
    VisitingDirect {
        /// The standalone host that was asked for.
        host: PeerKey,
    },
    /// Version 5. Whether the node holds avatar files, and where a cache of them is. Sent once, right after
    /// [`Self::Welcome`], and good beyond the connection: a node that no longer says so says otherwise on the next.
    Avatars(NodeAvatars),
    /// Version 5. What the node says of the file named `hash`, which this session offered
    /// ([`ClientToNode::AvatarOffer`]). One about a file the session does not offer any more comes from before the node
    /// heard so, and is ignored.
    AvatarAnswer {
        /// Which file.
        hash: [u8; 32],
        /// What it says.
        answer: AvatarAnswer,
    },
}

/// Where a friend is. See [`NodeToClient::Friends`].
#[derive(Clone, Copy, PartialEq, Eq, Debug, Serialize, Deserialize)]
pub struct Friend {
    /// The friend's device.
    pub peer: PeerKey,
    /// The identity its certificate proved to the node.
    pub identity: IdentityId,
    /// The cell it is in. Nearer than that the node does not say.
    pub cell: Cell,
}

/// How many people are inside one block. See [`NodeToClient::Inside`].
#[derive(Clone, Copy, PartialEq, Eq, Debug, Serialize, Deserialize)]
pub struct BlockCount {
    /// The host of the block.
    pub host: PeerKey,
    /// How many people are inside it.
    pub people: u16,
}

/// The newest version one peer speaks. See [`NodeToClient::Versions`].
#[derive(Clone, Copy, PartialEq, Eq, Debug, Serialize, Deserialize)]
pub struct PeerVersion {
    /// The peer.
    pub peer: PeerKey,
    /// The newest [`PEER_VERSION`] it speaks.
    pub version: u16,
}

/// What a peer sends a node.
#[derive(Clone, PartialEq, Debug, Serialize, Deserialize)]
pub enum ClientToNode {
    /// The answer to [`NodeToClient::Challenge`]. The node checks, in order: `version` is one it
    /// speaks; `cert` verifies at the node's current time; `signature` is the certified device's
    /// signature over [`auth_message`] in [`DOMAIN_NODE_AUTH`].
    Auth {
        /// The version the peer offers for this session: [`NODE_VERSION`], or a lower one. See there.
        version: u16,
        /// The certificate for the device key this peer signs with. Its device key is the
        /// peer's [`PeerKey`].
        cert: DeviceCert,
        /// Proof the peer holds the device key.
        signature: DeviceSignature,
    },
    /// Where the peer is. The first one after `Welcome` places the peer in the world. Until then
    /// it is selected for nobody and told of no blocks, so it can visit none, and it is
    /// introduced to nobody but the visitors of a block it hosts (see [`PeerUpdate`]).
    ///
    /// A peer sends one when it has moved, no more often than
    /// [`SessionParams::announce_min_interval_ms`], and at least every
    /// [`SessionParams::announce_max_interval_ms`] even when still. A node that hears none for
    /// [`SessionParams::session_ttl_ms`], counted from `Welcome` if it has heard none at all,
    /// ends the session with [`ByeReason::Expired`]. The peer's claim and its visits end with
    /// the session, so a host announces like any other peer, wherever its avatar is.
    Announce {
        /// The avatar's position on the ground. Each coordinate is a finite number: the node
        /// treats one that is not as a protocol error.
        position: Vec3,
        /// Its velocity in metres per second.
        velocity: Vec3,
    },
    /// A signalling payload for another peer. The node passes it on as
    /// [`NodeToClient::Signal`] only if `to` is currently introduced to the sender and the
    /// payload is at most [`MAX_SIGNAL_PAYLOAD_LEN`] bytes; otherwise it drops it silently.
    /// The node does not check the signature: only the receiver can know the sender's counter.
    Signal {
        /// The peer it is for.
        to: PeerKey,
        /// The payload and its signature.
        signal: Signal,
    },
    /// The peer is leaving. The node drops the session without waiting for it to expire.
    Bye,
    /// The peer claims a box of the world as its block, or asks to change the one it holds (to
    /// move it, grow it, shrink it or change `max_visitors`).
    ///
    /// The node answers every claim with [`NodeToClient::Claimed`] or
    /// [`NodeToClient::ClaimRefused`], in the order the claims arrived. A claim of exactly the box the
    /// peer holds at this node already is granted as it is, so that a block stands as long as it is
    /// granted, also after the world changed around it. Any other claim is refused with the first of
    /// these that applies, by the node's [`World`]:
    ///
    /// 1. [`ClaimRefusal::OutOfBounds`] if [`World::check`] fails (the rules of the district's area);
    /// 2. [`ClaimRefusal::NotOwner`] if the node is neither the first nor the second that
    ///    arbitrates the bounds' district (see [`World::district_nodes`]);
    /// 3. [`ClaimRefusal::IdentityHosting`] if another device of the same identity holds a claim
    ///    at this node;
    /// 4. [`ClaimRefusal::Taken`] if the bounds are not [clear](World::clear) of every claim another
    ///    peer holds in the same district, by its rules' gap.
    ///
    /// So the earlier claim wins, and a change that would run into a neighbour fails and leaves
    /// the block as it was. A claim lasts until the peer sends [`ClientToNode::Release`] or its
    /// session ends; the node keeps nothing afterwards. A peer whose session was lost claims
    /// again when it is back, and takes its chance against whoever claimed meanwhile.
    ///
    /// A claim needs no position: a peer may claim before its first [`ClientToNode::Announce`],
    /// and its avatar may be anywhere. The session, and the claim with it, still ends unless the
    /// peer announces.
    ///
    /// A peer holds one claim in the world, and makes it at both nodes that arbitrate the district. It
    /// keeps these rules, which no node can enforce, since a node knows only the claims made to it:
    ///
    /// * A claim the peer holds nowhere is made at the district's **second** node first, and at the first
    ///   only once the second has granted it or does not answer. The peer serves the block once the
    ///   first has granted it too or does not answer. Everybody asks in this one order, so of two
    ///   peers that want the same ground exactly one gets it at both nodes.
    /// * If either node refuses such a claim because the ground or the identity's place is taken, the
    ///   peer releases it at the other.
    /// * A peer that serves its block goes on serving it while either node holds the claim, and claims
    ///   again at the one that does not. If the first goes on refusing because somebody else holds the
    ///   ground there, the peer gives the block up at the second as well.
    /// * Before it claims in a district that other nodes arbitrate, it releases what it holds.
    ///
    /// They protect the ground against everybody who keeps them, and against nobody else. Where the
    /// two nodes differ the first is believed, so a peer that claims at a first node which has just
    /// restarted, before the block's host is back there, takes the ground although the second node
    /// still holds it for the host.
    Claim {
        /// The box.
        bounds: BlockBounds,
        /// The most visitors the host will serve at once. See [`Block::max_visitors`].
        max_visitors: u16,
    },
    /// The peer gives up the claim it holds at this node. Nothing is answered; a release by a
    /// peer that holds nothing is ignored. Every visit to the block ends with the claim: each
    /// visitor is sent [`NodeToClient::VisitEnded`], and the host is told nothing (see
    /// [`NodeToClient::VisitorJoined`]).
    Release,
    /// The peer asks to visit the block `host` hosts: to be linked to the host and served what
    /// is in the block. A peer asks when it comes near a block; how near is its own choice.
    ///
    /// The node answers every `Visit` with [`NodeToClient::Visiting`], [`NodeToClient::VisitingDirect`] or
    /// [`NodeToClient::VisitRefused`], at once and in the order they arrived. A peer may
    /// therefore take a node that answers out of order to have broken the protocol. A peer that is a
    /// visitor of the block already is given the same grant again, whatever has become of the block since: the visit stands until the node
    /// ends it. Otherwise the node refuses with the first of these that applies:
    ///
    /// 1. [`VisitRefusal::NoBlock`] unless all three of these hold: `host` holds a claim at
    ///    this node now; the node has told the peer of a block of `host` in
    ///    [`NodeToClient::Blocks`] and has not listed it gone since; and the claim as it stands
    ///    now lies in the peer's view as the node last worked it out (see
    ///    [`NodeToClient::Blocks`]);
    /// 2. [`VisitRefusal::Incompatible`] if the peer and the host are not compatible (see
    ///    [`PEER_VERSION`]), the visitor is a standalone host, or the host is standalone and
    ///    the visitor speaks a node version below [`DIRECT_HOST_VERSION`];
    /// 3. [`VisitRefusal::TooMany`] if the peer is a visitor of [`MAX_VISITS`] blocks at this
    ///    node;
    /// 4. [`VisitRefusal::Full`] if the block has [`Block::max_visitors`] visitors or more;
    /// 5. [`VisitRefusal::TooMany`] if the peer has begun as many visits within a second as the node
    ///    allows, since each one is told to a host.
    ///
    /// Rule 1 asks three things because what a peer was told is as old as the last `Blocks` the
    /// node sent it, and the host may have given up its claim, claimed again or moved its block
    /// since. A block is named by its host, so the peer is admitted to whatever `host` holds
    /// now, even before it has been told how the block changed. But the node admits nobody to a
    /// block it is about to list gone to that peer: it would tell the host of a visitor only to
    /// take it away again. It follows that a peer visits only what it has been told of, so
    /// never its own block.
    ///
    /// The visitor cap is applied by the node, and earlier visitors keep their place: nobody is
    /// turned out to make room, nor when a host lowers its cap. While a peer is a visitor, the
    /// node keeps it and the host introduced to each other (see [`PeerUpdate`]), so they open a
    /// link and keep it whether or not either was selected for the other.
    ///
    /// A peer visits at every node whose listing of the block it counts (see
    /// [`NodeToClient::Blocks`]), so at both that arbitrate it. It is a visitor of the block while
    /// either has granted it, and the host serves everybody who is a visitor at one or the other. When
    /// one of the nodes goes away, the visit at the other keeps the two introduced and their link up.
    ///
    /// A visit lasts until the visitor sends [`ClientToNode::Leave`], its session ends, or the
    /// node ends it with [`NodeToClient::VisitEnded`]. It carries over when the host changes its
    /// claim, since a block is named by its host, as long as the visitor is still told of the
    /// block: a block moved out of the visitor's view ends the visit, as walking out of view
    /// of it does. The node keeps nothing of a visit afterwards.
    Visit {
        /// The host of the block.
        host: PeerKey,
    },
    /// The peer stops visiting the block `host` hosts. Nothing is answered to the peer, and the
    /// host is sent [`NodeToClient::VisitorLeft`]; a `Leave` by a peer that is not a visitor of
    /// it is ignored.
    Leave {
        /// The host of the block.
        host: PeerKey,
    },
    /// Forward only between mutually introduced sessions. Poses may be superseded.
    Relay {
        /// Destination on this node.
        to: PeerKey,
        /// One authenticated ciphertext.
        frame: RelayFrame,
    },
    /// Which versions of [`PEER_VERSION`] the peer speaks.
    ///
    /// The peer sends it once, as its first message after [`NodeToClient::Welcome`]. If the first
    /// message is another (except [`Self::DirectHost`]), the peer speaks version 1 and nothing else. A second one, or one that is not the first message, is a protocol error, and so
    /// is one with `oldest` above `version`.
    Speaks {
        /// The newest it speaks.
        version: u16,
        /// The oldest it speaks.
        oldest: u16,
    },
    /// Set the architecture radius in 64 m cells (1..=32). The node
    /// centres it on the announced cell. Two extra cells for prefetch,
    /// two more for retention. Up to 1024 claims per listing connection.
    ///
    /// A client need not hold a session with a node to see its previews: a node serves the previews it
    /// holds over plain HTTP too, by tiles of 4 × 4 districts, to anybody. See [`SkylineTile`] for that
    /// endpoint, which is part of what a client and a node say to each other.
    WatchSkyline(u8),
    /// Replace the preview of the sender's current claim. Empty clears it.
    /// See [`Facade`]. The node supplies the bounds and clears on release or move.
    /// A host sends it to both nodes that hold its claim.
    PublishFacade(Vec<u8>),
    /// Which rooms the peer is in from now on. See [`Rooms`].
    Rooms(Rooms),
    /// Whom the peer follows, in place of what it said before.
    ///
    /// It is whom the peer looks for and who may find it, both in one: see [`NodeToClient::Friends`]. With an empty
    /// list, as every session begins, it finds nobody and nobody finds it. The node does not ask where the list
    /// comes from. It holds at most [`MAX_FOLLOWING`] identities, and more are a protocol error.
    ///
    /// The node takes up a list when it next works the friends out, and of several sent by then the last.
    Following {
        /// The identities, in any order.
        people: Vec<IdentityId>,
    },
    /// Tell the peer of the people on the street out to this many metres, of at most [`Crowd::RADIUS_M`], from
    /// now on ([`NodeToClient::Crowd`]), or of nobody with 0. A peer asks one node of its list, and
    /// asks it again with every change of how far it sees.
    WatchCrowd(u16),
    /// From now on the sender calls `peer` by the number `route` on this session.
    ///
    /// The name is for relayed frames: the sender sends a frame for `peer` as [`ClientToNode::RelayOn`] with this
    /// number, and the node sends it a frame from `peer` as [`NodeToClient::RelayOn`] with it. A number names one
    /// peer and a peer has one number, so a new name for either takes the place of what it had. A sender gives
    /// the lowest number that is free, and only to a peer it relays to.
    ///
    /// A name lasts as long as the introduction it was given under. The node forgets it when it no longer
    /// introduces `peer` to the sender: when it lists it `gone` in [`NodeToClient::Peers`], or when the session
    /// of `peer` ends, which is listed `gone` at the next flush. The sender forgets it when it is told that
    /// `gone`, so a number is never used for one peer at one end and another at the other. A name for a peer
    /// the node does not introduce to the sender is ignored: it may have crossed that `gone` on the way. So the
    /// node holds no more names for a session than it introduces peers to it.
    ///
    /// A `route` of [`MAX_ROUTES`] or more is a protocol error.
    Route {
        /// The number, below [`MAX_ROUTES`].
        route: u16,
        /// The peer it names.
        peer: PeerKey,
    },
    /// A [`ClientToNode::Relay`] to the peer the sender named `route` ([`ClientToNode::Route`]).
    ///
    /// It is a `Relay` in all but how it is written. A frame for a number that names nobody is dropped, as a
    /// `Relay` to a peer that is not introduced is: it may have crossed a `gone` on the way.
    ///
    /// The frame is written short, here and in [`NodeToClient::RelayOn`]: its class and sequence as one number,
    /// the frame's Noise nonce `(sequence << 2) | class` ([`RelayFrame`]), and then the ciphertext as in a
    /// `Relay`. A nonce whose class is 3 does not decode.
    RelayOn {
        /// The sender's number for the receiver.
        route: u16,
        /// One authenticated ciphertext.
        #[serde(with = "crate::relay::short_frame")]
        frame: RelayFrame,
    },
    /// Version 2. Replace the claim's preview and close drawing together.
    /// The first field is as in PublishFacade. The second is the checked exterior
    /// shape stream (mv_mesh::shapes) in columns, zlib compressed, at most
    /// [`Facade::EXTERIOR_BYTES`], and [`Facade::EXTERIOR_BYTES_BEFORE`] below version 5. Inflate to at most 300 KiB:
    /// the shape count (1..=4096, little-endian u16), then byte zero of each
    /// record in order, then byte one, and so on, skipping records shorter
    /// than the column. The kind and point count columns determine lengths.
    /// What is left after the last column, at most 4 KiB, is what the shapes are painted with (`extras/block/walls.ts`).
    /// Nodes never inflate it. Viewers check shapes against the claim before use.
    /// PublishFacade alone replaces both and withdraws any previous drawing.
    /// A node may publish a change later if an identity makes many of them, and then only the newest
    /// (*How often it changes* in `exteriors.rs`).
    PublishExterior(Vec<u8>, Vec<u8>),
    /// Version 2. Request a drawing advertised by [`FacadeDelta::Detail`] on
    /// this connection. Best effort, one pending corner per viewer, no visit.
    GetExterior([i32; 2], [u8; 32]),
    /// Version 3. In place of [`Self::Speaks`], with the same timing and version rules.
    /// This session only hosts. It cannot visit, and is introduced only to admitted
    /// visitors, never on proximity alone. Visitors below version 3 get
    /// [`VisitRefusal::Incompatible`]. The node sends [`NodeToClient::VisitingDirect`]
    /// before introducing the host, and never relays peer traffic for this session.
    /// Claims, previews and direct connection signalling still go through nodes.
    DirectHost {
        /// Newest peer protocol supported.
        version: u16,
        /// Oldest peer protocol supported.
        oldest: u16,
    },
    /// Version 4. A page has entered the world. Neither a host nor a bot sends this.
    /// An empty statement means a guest. With permission the page includes its signed
    /// [`PeerReliable::About`] statement for activity notifications. A new statement
    /// replaces it, including an empty one to withdraw it. At most [`MAX_ABOUT_LEN`]
    /// bytes, otherwise a protocol error. The node never forwards it to any peer.
    Presence {
        /// The engine's bytes.
        #[serde(with = "serde_bytes_vec")]
        statement: Vec<u8>,
    },
    /// Version 5. The avatar file of the person this session signed in for, which it can send whenever the node asks
    /// for it, in place of the one it offered before: `None` for none any more. Sent to the nodes that are to hold it
    /// ([`World::avatar_nodes`]), once each has said that it holds any ([`NodeToClient::Avatars`]).
    ///
    /// The node answers an offer with [`NodeToClient::AvatarAnswer`], and `None` with nothing. The offer stands until
    /// the session makes another, until it ends, until the node refuses it, or until another session of the same
    /// identity offers another file: an identity has one file at a node, the one it offered last, and what it replaces
    /// is dropped unless somebody else offers that too. A node may limit how often it asks an identity for a new file
    /// ([`AvatarRefusal::TooOften`]).
    AvatarOffer(Option<BlobRef>),
    /// Version 5. One part of the file this session offered, sent after [`AvatarAnswer::Send`]: the parts one after the
    /// other from the first on, each of [`BLOB_CHUNK_LEN`] bytes but the last, which has the rest. A part of more bytes
    /// is a protocol error.
    ///
    /// The first part begins the file anew. The node ignores a part it does not wait for, since what it asked for may
    /// have changed while the part was on its way. It answers the last with [`AvatarAnswer::Have`], or with a refusal
    /// if length or hash are wrong, and refuses a file whose parts stop coming. A client spreads the parts over a few
    /// seconds, so that what else it sends does not wait behind them.
    AvatarPart {
        /// Which file it is a part of.
        hash: [u8; 32],
        /// Which part it is, from 0.
        index: u8,
        /// Its bytes.
        #[serde(with = "serde_bytes_vec")]
        bytes: Vec<u8>,
    },
}

/// Which rooms a peer is in: the street, the inside of one block, both or neither.
///
/// Two peers that are in no room together are not selected for each other, however near they are: a wall is
/// between them. A room is what a peer *sees* and not where it stands, so one that draws no inside of a block
/// is on the street in the middle of it. It is in both at a block's door and for a moment after it went
/// through, so that those it is about to see are there and those it has just left stay if it turns around.
/// With neither it sees nobody and is seen by nobody. A block's host that is no person is in the room of its
/// own block and never on the street.
///
/// The node takes the peer at its word, and compares names only: it need not arbitrate the block or know it.
/// A peer that lies about its room gets what it got before there were rooms. Visits and the introductions that
/// come with them have nothing to do with rooms.
///
/// A session begins on the street.
#[derive(Clone, Copy, PartialEq, Eq, Debug, Serialize, Deserialize)]
pub struct Rooms {
    /// Whether the peer is on the street.
    pub street: bool,
    /// The host of the block whose inside it is in.
    pub block: Option<PeerKey>,
}

impl Rooms {
    /// On the street alone.
    pub const STREET: Self = Self { street: true, block: None };
}

/// The rules of a session, chosen by the node.
#[derive(Clone, Copy, PartialEq, Eq, Debug, Serialize, Deserialize)]
pub struct SessionParams {
    /// The shortest time a peer leaves between two [`ClientToNode::Announce`]. A node keeps the
    /// latest position it hears, so announces that bunch up on the network lose nothing.
    pub announce_min_interval_ms: u32,
    /// The longest time between two announces, moving or not.
    pub announce_max_interval_ms: u32,
    /// The session ends if the node hears no announce for this long.
    pub session_ttl_ms: u32,
}

/// Why a node refused a peer.
#[derive(Clone, Copy, PartialEq, Eq, Debug, Serialize, Deserialize)]
pub enum RejectReason {
    /// The node does not speak the peer's protocol version.
    UnsupportedVersion,
    /// The certificate is malformed, expired, or its root signature does not verify.
    BadCertificate,
    /// The device signature over the challenge does not verify.
    BadSignature,
    /// The node is at capacity.
    Full,
}

/// Why a node ended a session.
#[derive(Clone, Copy, PartialEq, Eq, Debug, Serialize, Deserialize)]
pub enum ByeReason {
    /// The peer sent no announce for [`SessionParams::session_ttl_ms`].
    Expired,
    /// The same device signed in again on another connection. The newer connection wins.
    Replaced,
    /// The peer broke the protocol.
    ProtocolError,
    /// The node is shutting down.
    ShuttingDown,
}

/// One peer this peer is introduced to, and which way poses flow between them.
///
/// Only peers that are in a room together are selected for each other ([`Rooms`]).
///
/// The node sends an update when the peer first appears and whenever a flag changes. Two peers
/// are introduced while either is selected for the other, and while one is a visitor of the
/// other's block (see [`ClientToNode::Visit`]). Only in the second case can both flags be false;
/// a peer that is no longer introduced is listed in `gone`. Only compatible peers are introduced (see
/// [`PEER_VERSION`]).
///
/// The node sends [`NodeToClient::Peers`] from time to time, not at every change. So a visitor
/// and its host are introduced when the node next sends it after it granted the visit, and are
/// no longer introduced, unless something else keeps them so, when it next sends it after the
/// visit ended. A visit that begins and ends in between is never introduced: the two would open a
/// link only to close it. The `gone` that ends such an introduction never comes before the
/// [`NodeToClient::VisitEnded`] or [`NodeToClient::VisitorLeft`] that ends the visit. Beyond that
/// a peer assumes no order between `Peers` and [`NodeToClient::Blocks`].
///
/// A visit is also the only thing that introduces a peer that has not announced, as the host
/// (see [`ClientToNode::Announce`]).
///
/// On receiving the first update for a peer, both sides open a link. The side whose [`PeerKey`]
/// is smaller, comparing the 32 bytes in order, is the initiator and makes the offer; the other
/// waits for it.
#[derive(Clone, Copy, PartialEq, Eq, Debug, Serialize, Deserialize)]
pub struct PeerUpdate {
    /// The other peer.
    pub peer: PeerKey,
    /// The identity the node says it acts for. This is a hint: it is proven only by the
    /// certificate in [`PeerReliable::Hello`].
    pub identity: IdentityId,
    /// The other peer was selected for this one: this peer wants its poses at full rate.
    pub receive: bool,
    /// This peer was selected for the other one: it should send its poses there at full rate.
    pub send: bool,
}

/// A district: a square of ground [`DISTRICT_SIZE_M`] on a side. District `(x, z)` covers
/// `x * DISTRICT_SIZE_M <= world x < (x + 1) * DISTRICT_SIZE_M`, and the same along z.
///
/// Districts decide which nodes arbitrate a piece of ground ([`district_nodes`]) and where blocks may
/// stand ([`BlockBounds`]), and nothing else. What is near enough to be told of goes by [`Cell`].
#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Debug, Serialize, Deserialize)]
pub struct District {
    /// The district's number along x.
    pub x: i32,
    /// The district's number along z.
    pub z: i32,
}

impl District {
    /// The district that holds a point given in whole metres.
    pub fn of(x: i32, z: i32) -> Self {
        Self { x: x.div_euclid(DISTRICT_SIZE_M), z: z.div_euclid(DISTRICT_SIZE_M) }
    }

    /// The district that holds `position`, with the rules of [`Cell::at`].
    pub fn at(position: Vec3) -> Self {
        Self::of(position[0].floor() as i32, position[2].floor() as i32)
    }

    /// Whether it is one of the four that meet at `x = z = 0`, where people come into the world.
    pub fn is_central(&self) -> bool {
        (-1..=0).contains(&self.x) && (-1..=0).contains(&self.z)
    }
}

/// A cell: a square of ground [`CELL_SIZE_M`] on a side. Cell `(x, z)` covers
/// `x * CELL_SIZE_M <= world x < (x + 1) * CELL_SIZE_M`, and the same along z.
///
/// A node goes by cells where it chooses which blocks and previews a peer is told of. They settle
/// nothing about the ground ([`District`]), and are not what a node uses to choose who hears whom.
#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Debug, Serialize, Deserialize)]
pub struct Cell {
    /// The cell's number along x.
    pub x: i32,
    /// The cell's number along z.
    pub z: i32,
}

impl Cell {
    /// The cell that holds a point given in whole metres.
    pub fn of(x: i32, z: i32) -> Self {
        Self { x: x.div_euclid(CELL_SIZE_M), z: z.div_euclid(CELL_SIZE_M) }
    }

    /// The cell that holds `position`. A coordinate that is not a number, or is beyond what an
    /// `i32` of metres can hold, lands in the nearest cell that exists.
    pub fn at(position: Vec3) -> Self {
        // `as` saturates, and takes NaN to 0.
        Self::of(position[0].floor() as i32, position[2].floor() as i32)
    }
}

/// The nodes that arbitrate one district. See [`district_nodes`].
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub struct DistrictNodes {
    /// The one that is believed where the two differ.
    pub first: NodeId,
    /// The one that stands in for it. `None` in a world of one node.
    pub second: Option<NodeId>,
}

impl DistrictNodes {
    /// Whether `node` is one of the two.
    pub fn includes(&self, node: NodeId) -> bool {
        self.first == node || self.second == Some(node)
    }
}

/// The two nodes that arbitrate `district`, out of `nodes`: the world's list of nodes, which everybody
/// who uses this must hold the same copy of. `None` if the list is empty.
///
/// They are the nodes with the highest and the second highest hash for the district. A node's hash for a
/// district is worked out so:
///
/// * The key is the 32 bytes BLAKE3 gives in its key derivation mode (`derive_key`) for the
///   context string `mv/cell-owner/v1` and no key material at all (zero bytes).
/// * The input is 40 bytes: the 32 bytes of the node's name, then the district's `x`, then its `z`.
///   Each of the two is an `i32` in two's complement, written as four little-endian bytes.
/// * The hash is the 32 bytes of BLAKE3's keyed hash (`keyed_hash`) of that input under that key.
///
/// Hashes are compared as 32 bytes in order, and equal hashes (the same name listed twice) count
/// once. This is rendezvous hashing: districts are spread evenly over the nodes, the order of the
/// list does not matter, adding a node changes only the districts it is first or second in, and when
/// a node is taken away the second of a district it was first in becomes the first.
///
/// So two lists that differ by one node, added or taken away, agree on at least one of the two for
/// every district, and on the order of those they share. That lets a list change by one node at a time
/// while some still hold the old one: a claim and a listing at the node both lists name are good
/// for everybody, for as long as that node is up. So a list changes while its nodes stay up, and not
/// again before everybody has it. Lists that differ by more can have no node in common for a district.
///
/// Every node and every peer must work it out the same way, or claims go to a node that refuses
/// them and two nodes decide the same ground. So here are values to check another implementation
/// against, which the tests of this crate hold too. Take four nodes whose names are 32 bytes of
/// `01`, of `02`, of `03` and of `04`, and the district `(-3, 7)`. In hex:
///
/// | What | Value |
/// |---|---|
/// | the key | `e2803c2229bf1602175fd49cc0f12ad0d58fb7a294618a4b080d308b326804bc` |
/// | the hash of node `01` | `acd798bec349278ae94107df7918c1fef255ff85f9dbcf8794262207c5023958` |
/// | the hash of node `02` | `daa6f3f409c21c7bcb40e3e025217b424e21a54121fcdefe3b11a04d2b8f418e` |
///
/// Of the four, node `02` is the first for the district, and `01` the second.
pub fn district_nodes(district: District, nodes: &[NodeId]) -> Option<DistrictNodes> {
    // The key is derived once: deriving it costs more than the hashes of a district's nodes.
    static KEY: std::sync::LazyLock<[u8; 32]> = std::sync::LazyLock::new(|| blake3::derive_key(OWNER_CONTEXT, &[]));
    let key = &*KEY;
    let rank = |node: &NodeId| {
        let mut input = [0u8; 40];
        input[..32].copy_from_slice(&node.0.0);
        input[32..36].copy_from_slice(&district.x.to_le_bytes());
        input[36..].copy_from_slice(&district.z.to_le_bytes());
        *blake3::keyed_hash(key, &input).as_bytes()
    };
    two_highest(nodes, rank).map(|(first, second)| DistrictNodes { first, second })
}

/// The nodes with the highest and the second highest hash of `nodes`, as [`district_nodes`] and [`avatar_nodes`] rank
/// them. One that is listed twice counts once.
fn two_highest(nodes: &[NodeId], rank: impl Fn(&NodeId) -> [u8; 32]) -> Option<(NodeId, Option<NodeId>)> {
    let mut best: Option<([u8; 32], NodeId)> = None;
    let mut next: Option<([u8; 32], NodeId)> = None;
    for node in nodes {
        let ranked = Some((rank(node), *node));
        if ranked > best {
            next = best;
            best = ranked;
        } else if ranked != best && ranked > next {
            next = ranked;
        }
    }
    best.map(|(_, first)| (first, next.map(|(_, node)| node)))
}

/// The first of the two nodes that arbitrate `district` ([`district_nodes`]).
pub fn district_owner(district: District, nodes: &[NodeId]) -> Option<NodeId> {
    district_nodes(district, nodes).map(|both| both.first)
}

/// The box a block fills: an upright box standing on the ground, measured in whole metres.
///
/// A block lies inside one [`District`], at least [`BLOCK_MARGIN_M`] from each of its edges. Two
/// blocks in different districts are therefore always [clear of](BlockBounds::clear_of) each other,
/// so a node that arbitrates a district can decide every claim in it without asking anybody, and an
/// avenue twice the margin wide stays free between any two districts. The largest block is a district less
/// its margins on a side ([`BLOCK_MAX_SIDE_M`]), or [`BLOCK_MAX_SIDE_CENTRAL_M`] in the four around the
/// start, and as tall as [`most_height`] says.
#[derive(Clone, Copy, PartialEq, Eq, Hash, Debug, Serialize, Deserialize)]
pub struct BlockBounds {
    /// The corner with the lowest x and z, as `[x, z]`.
    pub min: [i32; 2],
    /// How far the box runs along x and along z from that corner.
    pub size: [u16; 2],
    /// How high the box stands above the ground, which is `y = 0`.
    pub height: u16,
}

/// Why [`BlockBounds`] are not allowed.
#[derive(Debug, Clone, Copy, PartialEq, Eq, thiserror::Error)]
pub enum BoundsError {
    /// A side or the height is zero.
    #[error("a block must be at least a metre each way")]
    Empty,
    /// The box is taller than one this wide may be ([`most_height`]).
    #[error(
        "a block may be at most {BLOCK_MAX_HEIGHT_M} m tall, and above {BLOCK_ANY_HEIGHT_M} m at most \
         {BLOCK_MAX_SLENDER} times as tall as its longer side"
    )]
    TooTall,
    /// The box comes nearer than [`BLOCK_MARGIN_M`] to an edge of the district its lowest corner is
    /// in, or crosses one.
    #[error("a block must stay {BLOCK_MARGIN_M} m inside one district of {DISTRICT_SIZE_M} m")]
    OutsideDistrict,
    /// A side is longer than [`BLOCK_MAX_SIDE_CENTRAL_M`] in one of the four districts at the start.
    #[error("a block may be at most {BLOCK_MAX_SIDE_CENTRAL_M} m a side in the four districts around the start")]
    TooWideAtStart,
    /// A side is longer than the area it stands in allows ([`GroundRules::max_side`]). Only
    /// [`World::check`] says this: under the open rules the margins already hold a side to
    /// [`BLOCK_MAX_SIDE_M`].
    #[error("a block is longer than its area allows")]
    TooWide,
}

/// The most metres a block of these sides may be tall: [`BLOCK_ANY_HEIGHT_M`] for any, and for one whose longer
/// side is more than a tenth of that ([`BLOCK_MAX_SLENDER`]) so many times this side, up to [`BLOCK_MAX_HEIGHT_M`].
///
/// Those who speak a node version below 5 know of [`BLOCK_ANY_HEIGHT_M`] alone. Such a node refuses the claim of a
/// taller block, and such a client leaves the block out, as if nobody had told it of one.
pub fn most_height(size: [u16; 2]) -> u16 {
    let slender = size[0].max(size[1]).saturating_mul(BLOCK_MAX_SLENDER);
    slender.clamp(BLOCK_ANY_HEIGHT_M, BLOCK_MAX_HEIGHT_M)
}

impl BlockBounds {
    /// The district the box's lowest corner is in. For bounds that pass [`BlockBounds::check`] it
    /// is the district the whole box is in.
    pub fn district(&self) -> District {
        District::of(self.min[0], self.min[1])
    }

    /// The first and the last of the cells the box reaches into, along both axes. For bounds that pass
    /// [`BlockBounds::check`] they are at most four apart.
    pub fn cells(&self) -> (Cell, Cell) {
        let last = |axis: usize| i32::try_from(self.span(axis).1 - 1).unwrap_or(i32::MAX).max(self.min[axis]);
        (Cell::of(self.min[0], self.min[1]), Cell::of(last(0), last(1)))
    }

    /// The cell that holds the middle of the box.
    pub fn middle_cell(&self) -> Cell {
        let middle = |axis: usize| self.min[axis].saturating_add(i32::from(self.size[axis] / 2));
        Cell::of(middle(0), middle(1))
    }

    /// Checks the rules on this type and returns the district the box is in.
    pub fn check(&self) -> Result<District, BoundsError> {
        if self.size[0] == 0 || self.size[1] == 0 || self.height == 0 {
            return Err(BoundsError::Empty);
        }
        if self.height > most_height(self.size) {
            return Err(BoundsError::TooTall);
        }
        let district = self.district();
        for (axis, number) in [district.x, district.z].into_iter().enumerate() {
            // Where the box starts and ends, counted from the district's own lowest edge.
            let start = i64::from(self.min[axis]) - i64::from(number) * i64::from(DISTRICT_SIZE_M);
            let end = start + i64::from(self.size[axis]);
            if start < i64::from(BLOCK_MARGIN_M) || end > i64::from(DISTRICT_SIZE_M - BLOCK_MARGIN_M) {
                return Err(BoundsError::OutsideDistrict);
            }
        }
        if district.is_central() && self.size.iter().any(|side| *side > BLOCK_MAX_SIDE_CENTRAL_M) {
            return Err(BoundsError::TooWideAtStart);
        }
        Ok(district)
    }

    /// Whether the two boxes leave at least [`BLOCK_GAP_M`] of ground between them along x or
    /// along z. Height plays no part: blocks do not stack.
    pub fn clear_of(&self, other: &Self) -> bool {
        self.clear_by(other, i64::from(BLOCK_GAP_M))
    }

    /// Whether the two boxes leave at least `gap` metres of ground between them along x or along z.
    pub fn clear_by(&self, other: &Self, gap: i64) -> bool {
        (0..2).any(|axis| {
            let (a, b) = (self.span(axis), other.span(axis));
            a.1 + gap <= b.0 || b.1 + gap <= a.0
        })
    }

    /// Whether `point` is inside the box. Its floor and its two lowest walls count as inside, its
    /// top and its two highest walls do not.
    pub fn contains(&self, point: Vec3) -> bool {
        let inside = |axis: usize, value: f32| {
            let (start, end) = self.span(axis);
            f64::from(value) >= start as f64 && f64::from(value) < end as f64
        };
        inside(0, point[0]) && inside(1, point[2]) && point[1] >= 0.0 && point[1] < f32::from(self.height)
    }

    /// How far `point` is from the box over the ground, in metres: 0 if it is above or below
    /// the box's footprint. Height plays no part. A point that is not a number is infinitely far.
    pub fn distance_to(&self, point: Vec3) -> f32 {
        if !(point[0].is_finite() && point[2].is_finite()) {
            return f32::INFINITY;
        }
        let beyond = |axis: usize, value: f32| {
            let (start, end) = self.span(axis);
            let value = f64::from(value);
            (start as f64 - value).max(value - end as f64).max(0.0)
        };
        beyond(0, point[0]).hypot(beyond(1, point[2])) as f32
    }

    /// Where the box starts and ends along x (`axis` 0) or z (`axis` 1).
    fn span(&self, axis: usize) -> (i64, i64) {
        let start = i64::from(self.min[axis]);
        (start, start + i64::from(self.size[axis]))
    }
}

/// A block, as a node describes it to the peers near it.
#[derive(Clone, Copy, PartialEq, Eq, Debug, Serialize, Deserialize)]
pub struct Block {
    /// The peer that holds the claim and serves the block. A block is named by its host: a peer
    /// holds one at most at a node, and one in the world if it keeps the rule on
    /// [`ClientToNode::Claim`].
    pub host: PeerKey,
    /// The identity the node says the host acts for. Like [`PeerUpdate::identity`] this is a
    /// hint, proven only by the host's certificate.
    pub owner: IdentityId,
    /// The box it fills.
    pub bounds: BlockBounds,
    /// The most visitors the host will serve at once, as the host gave it in its claim. A host
    /// sets it from the upload it has measured. The node admits no visitor beyond it (see
    /// [`ClientToNode::Visit`]).
    pub max_visitors: u16,
}

/// Why a node refused a [`ClientToNode::Claim`].
#[derive(Clone, Copy, PartialEq, Eq, Debug, Serialize, Deserialize)]
pub enum ClaimRefusal {
    /// The bounds fail [`World::check`].
    OutOfBounds,
    /// This node is neither of the two that arbitrate the district the bounds are in.
    NotOwner,
    /// Another device of the same identity already holds a claim at this node: an identity has
    /// one block. A node cannot see a claim held at another node (see [`ClientToNode::Claim`]).
    IdentityHosting,
    /// The bounds overlap a claim another peer holds, or come within the gap of the district's rules of one.
    Taken,
}

/// Why a node refused a [`ClientToNode::Visit`].
#[derive(Clone, Copy, PartialEq, Eq, Debug, Serialize, Deserialize)]
pub enum VisitRefusal {
    /// There is no block of the host the peer named for it to visit: the host holds no claim at
    /// this node now, or the node has not told the peer of a block of that host or has listed
    /// it gone since, or the claim as it stands now is out of the peer's view. See rule 1 of
    /// [`ClientToNode::Visit`].
    NoBlock,
    /// The peer already visits [`MAX_VISITS`] blocks at this node, or has begun too many visits
    /// within a second.
    TooMany,
    /// The block has as many visitors as its host will serve.
    Full,
    /// The peer and the block's host speak no common [`PEER_VERSION`]: one of them has to be updated.
    /// It is checked right after rule 1 of [`ClientToNode::Visit`].
    Incompatible,
}

/// A signalling payload with the sender's signature.
///
/// The payload is opaque to the protocol: the transport that opens links defines it (for WebRTC,
/// an offer, an answer or a candidate). Signing it binds the link's encryption keys to the
/// sender's device key, so a node that passes signalling on cannot put itself in the middle.
///
/// # Links over a WebSocket
///
/// A standalone host with an address of its own on the web takes its visitors' links there, as a WebSocket over
/// HTTPS, which also gets through a network or a VPN that lets no UDP through. Two that agree on version 3
/// ([`SOCKET_VERSION`]) find out so, each payload one JSON object with a `type`, as those of WebRTC are:
///
/// 1. The visitor asks: `{"type":"socket","proof":"<64 hex digits>"}`. The proof is the SHA-256 of a secret it made
///    for this one link: 64 lower-case hex digits, hashed as they are written. It asks again with the same proof while
///    it hears nothing. A visitor that will not have a WebSocket begins WebRTC instead: it makes the offer if it is
///    the initiator, and says `{"type":"rtc"}` if it is not.
/// 2. The host answers `{"type":"socket","address":"https://…"}`, and waits. A host without an address begins WebRTC as
///    with any other peer, and answers `{"type":"socket"}` if it waits for the visitor's offer.
/// 3. The visitor opens a WebSocket at `<address>/link`, with `wss` for `https`, and offers two subprotocols: `mv-link`
///    and the secret. The host takes the connection only with the secret of a proof it was told and still waits
///    for, once, and answers `mv-link`. The link is open.
/// 4. A visitor that does not get through begins WebRTC, as in 1, and the host follows. An ask with another proof
///    says that the visitor has given its attempt up, or its link, and has started again.
///
/// The certificate of the address proves the host, since the host signed the address. The secret proves the visitor,
/// since it signed the proof, and only the host hears the secret. So a node can put itself on neither side.
///
/// Each binary message on the WebSocket is one byte that says what it is and then the message: 0 what the `ctl`
/// channel of a WebRTC link carries, 1 a [`PeerDatagram`], 2 a [`PeerBlob`]. A 3 alone says that its sender is there:
/// the host sends one every five seconds, the visitor answers each, and either takes a link on which it heard nothing for
/// twenty seconds for dead. Any other first byte is ignored.
#[derive(Clone, PartialEq, Eq, Debug, Serialize, Deserialize)]
pub struct Signal {
    /// Rises with every signal one peer sends another. Track received counters separately for WebRTC and relay signals, which can take different paths. The sender uses its current time, or one
    /// more than the last counter it sent that peer if that is larger, so counters keep rising
    /// when a device restarts. A receiver drops a signal whose counter is not higher than the
    /// last it accepted from that sender.
    pub counter: u64,
    /// The transport's payload.
    #[serde(with = "serde_bytes_vec")]
    pub payload: Vec<u8>,
    /// The sender's device signature over [`signal_message`] in [`DOMAIN_SIGNAL`].
    pub signature: DeviceSignature,
}

impl Signal {
    /// Checks that `from` signed this signal for `to`.
    pub fn verify(&self, from: &PeerKey, to: &PeerKey) -> Result<(), mv_identity::IdentityError> {
        from.verify(DOMAIN_SIGNAL, &signal_message(from, to, self.counter, &self.payload), &self.signature)
    }
}

/// The bytes a peer signs in [`ClientToNode::Auth`]: the node's name, then the nonce.
pub fn auth_message(node: &NodeId, nonce: &Bytes32) -> [u8; 64] {
    let mut message = [0u8; 64];
    message[..32].copy_from_slice(&node.0.0);
    message[32..].copy_from_slice(&nonce.0);
    message
}

/// The bytes a peer signs in a [`Signal`]: the sender's key, the receiver's key, the counter as
/// eight little-endian bytes, then the payload.
pub fn signal_message(from: &PeerKey, to: &PeerKey, counter: u64, payload: &[u8]) -> Vec<u8> {
    let mut message = Vec::with_capacity(72 + payload.len());
    message.extend_from_slice(&from.0.0);
    message.extend_from_slice(&to.0.0);
    message.extend_from_slice(&counter.to_le_bytes());
    message.extend_from_slice(payload);
    message
}

// ---------------------------------------------------------------------------------------------
// Peer and peer
// ---------------------------------------------------------------------------------------------

/// What peers send each other on the reliable `ctl` channel.
#[derive(Clone, PartialEq, Debug, Serialize, Deserialize)]
pub enum PeerReliable {
    /// The first message each side sends when a link opens.
    ///
    /// The receiver checks that the certificate verifies at its current time and that the
    /// certified device key equals the [`PeerKey`] the link was opened to. If either fails it
    /// closes the link. Until a valid `Hello` arrives it ignores everything else from that peer.
    /// The identity the certificate proves replaces the node's hint.
    Hello {
        /// The sender's device certificate.
        cert: DeviceCert,
    },
    /// What is in the sender's block: the manifest of its content, or nothing.
    ///
    /// # When a host sends it
    ///
    /// A host sends `Scene` to a peer each time these two come to hold together: it has received
    /// the peer's valid [`PeerReliable::Hello`] on the link, and the node has told it that the
    /// peer is a visitor of its block ([`NodeToClient::VisitorJoined`], and no
    /// [`NodeToClient::VisitorLeft`] since). So it sends it again when a visitor's link was lost
    /// and is open again, and when a peer left and is a visitor again. It also sends it to every
    /// such peer whenever its content changes, which is when it reloads its block. It sends it
    /// to nobody else, and nothing when a visit ends.
    ///
    /// A host with no content sends `None`, so that a visitor knows there is nothing to wait
    /// for. A host makes its manifest with [`Manifest::encode`], which refuses what a visitor
    /// would refuse.
    ///
    /// # The latest stands
    ///
    /// Each `Scene` replaces the one the same peer sent before it. A peer that is sent several
    /// in a row need act on the last only.
    ///
    /// # What the receiver does
    ///
    /// A peer remembers the last `Scene` each peer sent it, for as long as the link to that peer
    /// stays open. It remembers it whether or not it is a visitor of that peer's block at that
    /// moment: `Scene` comes over the link and [`NodeToClient::Visiting`] from the node, and
    /// either may come first. A `Scene` from a peer that hosts nothing the receiver visits is
    /// remembered like any other, and is not an error.
    ///
    /// A peer acts on what it remembers only while it is a visitor of the block the sender
    /// hosts: it fetches the manifest and then what the manifest lists, on the link to that host
    /// (see [`PeerBlob`]), in the order of its own choice. When the visit ends it cancels the
    /// requests it has open for that block. What it has fetched and checked it may keep: a blob
    /// is the same blob wherever it came from. A `Scene` also lets it ask again for what the
    /// host answered [`PeerBlob::Missing`] for (see there): a host that did not know the peer as
    /// a visitor when it asked sends `Scene` once it does.
    ///
    /// # What a visitor refuses
    ///
    /// A visitor refuses a scene, in this order:
    ///
    /// 1. before it fetches anything, if the manifest's `len` is 0 or more than
    ///    [`MAX_MANIFEST_LEN`];
    /// 2. once it holds the manifest's bytes, if [`Manifest::decode`] refuses them;
    /// 3. before it fetches any blob the manifest lists, if those add up
    ///    ([`Manifest::blobs_len`]) to more than the visitor will hold for one block, which is
    ///    its own choice.
    ///
    /// A scene that is refused is refused whole: the visitor shows nothing of it and fetches
    /// nothing more for it. That does not break the protocol. The link and the visit stay as
    /// they are and the next `Scene` is taken like any other, so a host that published a bad
    /// manifest puts it right by reloading.
    Scene {
        /// The manifest of the block's content, as a blob: its bytes are what
        /// [`Manifest::encode`] gives. `None` if the block has no content.
        manifest: Option<BlobRef>,
    },
    /// Bytes of a block's program, between the block's host and one of its visitors.
    ///
    /// The payload is opaque to the protocol, as a [`Signal`]'s is: the engine that runs the
    /// block's program at both ends defines it. Nothing in this crate reads it. A node never
    /// sees it: it travels on the link, which only its two ends can read.
    ///
    /// # Who sends it to whom
    ///
    /// Only the two ends of a visit: a host to a peer that is a visitor of its block
    /// ([`NodeToClient::VisitorJoined`], and no [`NodeToClient::VisitorLeft`] since), and a
    /// visitor to the host of a block it visits ([`NodeToClient::Visiting`], and the visit not
    /// ended since). Each also needs the other's valid [`PeerReliable::Hello`] on the link.
    ///
    /// The node's word and the link are two paths, so one end can know of a visit before the
    /// other does. A `Program` from a joined peer that is not, as far as the receiver knows now,
    /// the other end of a visit is dropped unread. That is not an error, and it still counts
    /// against the sender's rate. Nothing is answered: whoever needs an answer asks again.
    ///
    /// # Order
    ///
    /// `Program`s arrive in the order they were sent, among themselves and with
    /// [`PeerReliable::Scene`]. A host that reloads its block sends the `Scene` first, so a
    /// visitor can tell what was sent for the content before from what is sent for the content
    /// after. There is no order between `Program` and poses or blobs. What was in flight when a
    /// link closes is lost, and nothing is sent again on the next link.
    ///
    /// # Limits
    ///
    /// The payload is at most [`MAX_PROGRAM_PAYLOAD_LEN`] bytes; an empty one carries nothing.
    /// A sender keeps to [`PROGRAM_MESSAGES_PER_S`] and [`PROGRAM_BYTES_PER_S`] towards each peer,
    /// each as a bucket that holds [`PROGRAM_BURST_MS`] of its rate. A receiver counts the same two
    /// buckets, each holding [`PROGRAM_BURST_MS`] plus [`PROGRAM_SLACK_MS`] of its rate, and takes a
    /// message that finds either empty for a protocol error: it closes the link.
    ///
    /// A bucket starts full and fills at its rate up to what it holds. A message takes one from
    /// the bucket of messages and the length of its payload from the bucket of bytes. A sender
    /// sends it only when both hold that much, and a receiver that finds less in either has
    /// found it empty. A payload longer than [`MAX_PROGRAM_PAYLOAD_LEN`] is a protocol error as
    /// well.
    ///
    /// Both ends count for the other peer, by its key, and not for the link. A receiver may
    /// carry its two buckets for a peer over from one link to the next and from one visit
    /// to the next, and fill them at the two rates for the time between as for any other time,
    /// whether or not it has a link to the peer or any word of it then. A peer whose link was
    /// closed for sending too much then finds on its next link only what the time since has
    /// filled, and its first message that finds a bucket empty closes that link too. A receiver
    /// may start a peer's buckets full again at any time: that takes more from the peer and
    /// breaks nothing. One that does so only when both would have been full anyway, which they
    /// are [`PROGRAM_BURST_MS`] plus [`PROGRAM_SLACK_MS`] after the peer's last message at the
    /// latest, takes from one key, over any stretch of time and however many links and visits
    /// that time is spread over, no more than the two rates give for it and what the buckets
    /// hold besides: 720 messages and 768 KiB.
    ///
    /// A new link therefore gives a sender nothing more to send, and a sender carries its own
    /// two buckets for a peer over in the same way. It may start them full again when both
    /// would have been full anyway, which they are [`PROGRAM_BURST_MS`] after its last message
    /// to that peer. A sender that has lost its count before then, as a client that was
    /// started again has, starts them full all the same. That is at most one burst more than
    /// its count allowed: 120 messages and 128 KiB, less what the two rates give for the time in
    /// which it sent nothing. A receiver's slack is five such bursts, 600 messages and 640 KiB, so
    /// a receiver that carries its count over still takes five of them with no time between them,
    /// as long as nothing was held up on the way. What they use of the slack is not there for a
    /// stall until the sender has sent that much less than its rates allow.
    Program {
        /// The engine's bytes.
        #[serde(with = "serde_bytes_vec")]
        payload: Vec<u8>,
    },
    /// Who the sender's person says they are.
    ///
    /// The statement is opaque to the protocol: the engine at both ends defines it, and what makes it worth
    /// believing is in it. In a page it is a record that the person's account signed and that names the
    /// sender's [identity](PeerReliable::Hello), so that nobody can pass on another's.
    ///
    /// A peer sends it when the two have joined, if it has one, and again when it has another. Each replaces
    /// the one before, and an empty one takes it back. It lasts as long as the link. It is at most
    /// [`MAX_ABOUT_LEN`] bytes, and a longer one is a protocol error. A page sends it to a known block host
    /// only with permission while inside, and can withdraw it with an empty statement.
    ///
    /// For how often it may be sent see [`PeerReliable::Say`].
    About {
        /// The engine's bytes.
        #[serde(with = "serde_bytes_vec")]
        statement: Vec<u8>,
    },
    /// Something the sender's person has written to everybody who sees what they see.
    ///
    /// The sender sends it to every joined peer but the hosts of blocks, and says in which room it was said.
    /// The receiver shows it only to a person who sees that same room ([`Rooms`]) and else drops it: around a
    /// door people are linked who are not in one room, and a wall is between them. A sender that lies about the
    /// room is heard where it had a link anyway.
    ///
    /// The text is 1 to [`MAX_SAY_LEN`] bytes, and any other length is a protocol error. What is in it nobody has
    /// looked at: it is to be shown as text and nothing else.
    ///
    /// # How often
    ///
    /// A sender may send a peer an [`PeerReliable::About`] or a `Say` every [`WORDS_EVERY_MS`], and have saved up
    /// [`WORDS_BURST`] of them. A receiver counts both in one bucket for each peer that holds
    /// [`WORDS_BURST_TAKEN`] and drops what finds it empty. Nothing else comes of it.
    Say {
        /// The host of the block whose inside it was said in, or `None` for the street.
        room: Option<PeerKey>,
        /// What was said.
        text: String,
    },
    /// Where the blobs of the sender's block can be had over HTTPS as well. Version 2 ([`FILES_VERSION`]).
    ///
    /// A `GET` of the address, a `/` and a blob's name as 64 lower-case hex digits gives the bytes of that
    /// blob, for every blob the manifest in force lists. One connection made for the purpose carries far more
    /// than the `blob` channel does to a visitor far away.
    ///
    /// # When a host sends it
    ///
    /// A standalone host that serves its files so sends it to a visitor right before each
    /// [`PeerReliable::Scene`] that names a manifest. It stands until the next one or the end of the link.
    ///
    /// # What the receiver does
    ///
    /// It uses the address only for the host of a block it visits and only on a link it opened directly to that
    /// host ([`NodeToClient::VisitingDirect`]), which knows its network address already. Coming over a relay it is
    /// dropped: it would have the visitor tell its network address to somebody the relay keeps it from.
    ///
    /// Nothing that comes from the address is believed: a blob is what hashes to its name. One that does not, or
    /// does not come, is asked for on the `blob` channel instead ([`PeerBlob`]), where all of them can always be
    /// had. The manifest is asked for there too.
    ///
    /// The address begins with `https://`, has no query and no `/` at its end, and is at most
    /// [`MAX_FILES_ADDRESS_LEN`] bytes. A longer one is a protocol error, and any other that a receiver
    /// cannot use is as good as none.
    Files {
        /// The address the names are put behind.
        address: String,
    },
    /// The sender started, restarted or stopped a gesture. Sent on change and on joining
    /// during playback, to players speaking at least [`EMOTE_VERSION`]. Each link starts
    /// with empty slots. In each direction a separate bucket at the rates of [`PeerReliable::Say`]
    /// bounds these messages. Excess outgoing changes coalesce to the latest state.
    Emote {
        /// 0 stops, 1..=8 are the original gestures, 9..=16 are the sender's custom slots,
        /// 17 sits on the ground and 18 lies down.
        id: u8,
        /// Age at send, in milliseconds, for a peer joining mid-animation.
        elapsed_ms: u32,
        /// Only for custom slots. Up to [`MAX_EMOTE_LEN`] bytes of animation data replace
        /// that slot. Empty replays the last clip for that slot on this reliable link.
        #[serde(with = "serde_bytes_vec")]
        clip: Vec<u8>,
    },
}

/// What peers send each other on the unreliable `pose` channel.
///
/// Every variant carries the sender's pose, and one sequence runs through all of them: the next
/// datagram on a link is numbered one higher whichever it is. So the newer replaces the older
/// wherever only the newest counts, at the receiver and in a queue on the way, also where one has
/// a section and the other has none.
///
/// A receiver counts what each joined peer sends, also what it then drops for being old: a bucket
/// that holds [`DATAGRAM_BURST_MS`] of [`DATAGRAMS_PER_S`], starts full and gives one for each
/// datagram. One that finds it empty is dropped and nothing else happens, since a path that held
/// poses up may deliver them in a bunch. The bucket is the peer's, so a new link does not fill it.
/// A sender that keeps the intervals on [`PeerDatagram::Pose`] stays far below that rate.
#[derive(Clone, PartialEq, Debug, Serialize, Deserialize)]
pub enum PeerDatagram {
    /// Where the sender's avatar is.
    ///
    /// Once a link is open and the sender has received a valid [`PeerReliable::Hello`], it sends
    /// its pose on that link repeatedly. If the node flagged the link [`PeerUpdate::send`], the
    /// interval follows [`pose_interval_ms`] for the distance to the receiver's last
    /// known position. Otherwise, and while the receiver's position is unknown, it is the slowest
    /// interval: that trickle is how the other side learns the distance.
    ///
    /// A sender may make one exception, for the host of a block it visits. If the receiver hosts
    /// a block the sender is a visitor of ([`NodeToClient::Visiting`], and the visit not ended
    /// since) and the sender's avatar is within 1 m of that block's box (3 m once it is), the
    /// interval is the fastest [`pose_interval_ms`] gives, whatever the flags say.
    /// That is: from when the avatar comes within 1 m of the box until it is more than 3 m from
    /// it or the visit ends, and whether or not the receiver's position is known. The distance
    /// is measured over the ground ([`BlockBounds::distance_to`]) to the box as a node last
    /// described it to the sender ([`NodeToClient::Blocks`]). A host then knows where its
    /// visitors stand in its block wherever its own avatar is and however many peers are near
    /// it. A sender that does not make the exception keeps to the paragraph above, and a
    /// receiver need not know which a sender does: every pose says the interval in use.
    ///
    /// A sender whose avatar stands still may send its pose less often than the interval says, but at
    /// least at the slowest interval, once its poses have said for a while where it came to rest. As soon
    /// as the avatar moves it is back at the interval. So a receiver takes a second without a pose for
    /// somebody who stands still, and not for one who is gone: whether a peer is there the link says.
    ///
    /// When the interval changes, the sender sends a pose at once and counts the new interval from it. The
    /// receiver then learns the new interval straight away; left to find out with the next pose, it would
    /// have waited for a pose at the old interval that was no longer coming, and its avatar of the sender
    /// would have stalled and then jumped.
    Pose {
        /// Counts up by one for each pose the sender sends on this link, with a section or
        /// without, wrapping. A receiver drops a pose that is not newer than the last it kept (see
        /// [`sequence_newer`]).
        sequence: u16,
        /// The sender's clock, in milliseconds, when its avatar was in this pose. A receiver uses it only to
        /// place the sender's poses in time relative to each other, so that the avatar moves as evenly as it
        /// did for the sender however unevenly the poses were sent or arrived. The clock therefore need not
        /// be right, only steady: a sender whose clock steps looks wrong to its receivers and to nobody else.
        time_ms: u64,
        /// The interval, in milliseconds, at which the sender sends this receiver its pose while the avatar
        /// moves. It stays the same while the avatar stands still and poses come less often. A
        /// receiver draws the avatar about one and a half intervals in the past, so that there is nearly
        /// always a later pose to move towards, and uses this to know how far back that is.
        interval_ms: u16,
        /// The pose.
        pose: Pose,
    },
    /// A [`PeerDatagram::Pose`] and, behind it, a section: bytes of the program of the block the
    /// two peers are in.
    ///
    /// It is for what changes all the time and is worth nothing once there is a newer one, such as
    /// where a thing is that the sender moves. What must arrive goes by [`PeerReliable::Program`].
    ///
    /// The section is opaque to the protocol, as the payload of a [`PeerReliable::Program`] is.
    /// Unlike that it may go to any joined peer, so two visitors of one block send it to each
    /// other directly. Which peers it is meant for is the sender's engine's to say, and whether it
    /// is believed the receiver's: a peer sends it to nobody but those who are in the block with
    /// it, and everybody else is sent a plain [`PeerDatagram::Pose`].
    ///
    /// All that is said of a `Pose` holds for it, with one exception to the interval. A sender that
    /// hosts a block and has a section for a visitor of it ([`NodeToClient::VisitorJoined`], and no
    /// [`NodeToClient::VisitorLeft`] since) sends to that visitor at the fastest interval
    /// [`pose_interval_ms`] gives, whatever the flags and the distance say, for as long
    /// as it has the section. The pose that tells of a change of interval for this reason need not
    /// go before that interval has passed since the last one, so that a section or a visitor that
    /// comes and goes costs no more than one that stays.
    ///
    /// Nor does a sender send it less often than the interval says because its avatar stands still, as
    /// it may a `Pose`, while the section says something new. Once it says the same each time, it may.
    PoseWith {
        /// As in [`PeerDatagram::Pose`], and of the same sequence.
        sequence: u16,
        /// As in [`PeerDatagram::Pose`]. It is the time of the pose and not of the section.
        time_ms: u64,
        /// As in [`PeerDatagram::Pose`].
        interval_ms: u16,
        /// The pose.
        pose: Pose,
        /// The section: 1 to [`MAX_SECTION_LEN`] bytes. With any other length the datagram does
        /// not decode.
        #[serde(with = "section_bytes")]
        program: Vec<u8>,
    },
    /// A [`PeerDatagram::Pose`] in fewer bytes.
    ///
    /// A sender sends it in place of a `Pose` wherever [`PackedPose::pack`] packs the pose, and the `Pose`
    /// itself where it does not ([`PeerDatagram::of_pose`]). All that is said of a `Pose` holds for it, and the two count in one
    /// sequence. A desktop pose without hands takes about 30 bytes so, where a `Pose` takes about 60, and
    /// one with hands about 50, where a `Pose` takes about 120.
    Packed {
        /// As in [`PeerDatagram::Pose`], in two bytes, little-endian.
        #[serde(with = "crate::packed::fixed_u16")]
        sequence: u16,
        /// The low 24 bits ([`PACKED_TIME_BITS`]) of the `time_ms` a `Pose` would say, in three bytes,
        /// little-endian.
        ///
        /// The receiver takes the time of the pose to be the one with these low bits that is nearest to the
        /// time of the last pose it kept on the link, and for the first pose of the link nearest to its own
        /// clock ([`unpack_time`]). So it has the sender's time as long as two poses it keeps one after the
        /// other are less than 2^23 ms (2 h 19 min) apart, which a sender that keeps to the intervals never
        /// lets them be; or, if the two clocks are further apart than that, the sender's time and a multiple of
        /// 2^24 ms that is the same for every pose of the link. As a receiver uses the times of a link only
        /// relative to each other, it does with them exactly what it does with those of a `Pose`.
        #[serde(with = "crate::packed::fixed_u24")]
        time: u32,
        /// As in [`PeerDatagram::Pose`].
        interval_ms: u16,
        /// The pose.
        pose: PackedPose,
    },
    /// A [`PeerDatagram::PoseWith`] with its pose packed as in [`PeerDatagram::Packed`]. All that is said of a
    /// `PoseWith` and of a `Packed` holds for it.
    PackedWith {
        /// As in [`PeerDatagram::Packed`].
        #[serde(with = "crate::packed::fixed_u16")]
        sequence: u16,
        /// As in [`PeerDatagram::Packed`]. It is the time of the pose and not of the section.
        #[serde(with = "crate::packed::fixed_u24")]
        time: u32,
        /// As in [`PeerDatagram::Pose`].
        interval_ms: u16,
        /// The pose.
        pose: PackedPose,
        /// As in [`PeerDatagram::PoseWith`].
        #[serde(with = "section_bytes")]
        program: Vec<u8>,
    },
}

/// An avatar's pose: where it stands and where its head and hands are.
#[derive(Clone, Copy, PartialEq, Debug, Serialize, Deserialize)]
pub struct Pose {
    /// The avatar's position on the ground, in the world. Distances between avatars are measured
    /// between these.
    pub position: Vec3,
    /// Its velocity in metres per second, for smoothing between poses.
    pub velocity: Vec3,
    /// The head, in the world.
    pub head: Transform,
    /// The left hand, in the world, if it is tracked.
    pub left_hand: Option<Transform>,
    /// The right hand, in the world, if it is tracked.
    pub right_hand: Option<Transform>,
}

/// A position and an orientation.
///
/// The axes are WebXR's: right-handed, with +Y up. Something that is not rotated faces along -Z with +X to
/// its right.
#[derive(Clone, Copy, PartialEq, Debug, Serialize, Deserialize)]
pub struct Transform {
    /// Position in metres.
    pub position: Vec3,
    /// Orientation as a unit quaternion `[x, y, z, w]`.
    pub rotation: [f32; 4],
}

impl Transform {
    /// At `position`, facing the default direction.
    pub fn at(position: Vec3) -> Self {
        Self { position, rotation: [0.0, 0.0, 0.0, 1.0] }
    }
}

/// Whether sequence number `a` is newer than `b`, allowing for wrap-around: true when `a` is
/// ahead of `b` by less than half the range.
pub fn sequence_newer(a: u16, b: u16) -> bool {
    a != b && a.wrapping_sub(b) < 0x8000
}

/// Which side of a link makes the offer: the one with the smaller key. See [`PeerUpdate`].
pub fn is_initiator(me: &PeerKey, other: &PeerKey) -> bool {
    me.0.0 < other.0.0
}

// ---------------------------------------------------------------------------------------------
// Encoding
// ---------------------------------------------------------------------------------------------

/// Why bytes could not be decoded.
#[derive(Debug, Clone, Copy, PartialEq, Eq, thiserror::Error)]
pub enum DecodeError {
    /// The message is longer than its type allows.
    #[error("message is {len} bytes, over the limit of {limit}")]
    TooLong {
        /// The message's length.
        len: usize,
        /// The limit for its type.
        limit: usize,
    },
    /// The bytes are not a valid encoding of the type, or bytes were left over.
    #[error("message is not a valid encoding")]
    Malformed,
}

/// A message type with a size limit.
pub trait Message: Serialize + DeserializeOwned {
    /// The largest encoding of this type that may be sent or accepted.
    const MAX_LEN: usize;

    /// Encodes the message.
    fn encode(&self) -> Vec<u8> {
        postcard::to_allocvec(self).expect("protocol messages always encode")
    }

    /// Decodes a message, rejecting one that is too long, malformed, or followed by extra bytes.
    fn decode(bytes: &[u8]) -> Result<Self, DecodeError> {
        if bytes.len() > Self::MAX_LEN {
            return Err(DecodeError::TooLong { len: bytes.len(), limit: Self::MAX_LEN });
        }
        match postcard::take_from_bytes::<Self>(bytes) {
            Ok((message, [])) => Ok(message),
            _ => Err(DecodeError::Malformed),
        }
    }
}

impl Message for NodeToClient {
    const MAX_LEN: usize = MAX_NODE_MESSAGE_LEN;
}
impl Message for ClientToNode {
    const MAX_LEN: usize = MAX_NODE_MESSAGE_LEN;
}
impl Message for PeerReliable {
    const MAX_LEN: usize = MAX_PEER_RELIABLE_LEN;
}
impl Message for PeerDatagram {
    const MAX_LEN: usize = MAX_PEER_DATAGRAM_LEN;
}

/// `#[serde(with = ...)]`: a `Vec<u8>` that encodes as raw bytes.
mod serde_bytes_vec {
    use serde::{Deserializer, Serializer, de};

    pub(super) fn serialize<S: Serializer>(bytes: &[u8], serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_bytes(bytes)
    }

    pub(super) fn deserialize<'de, D: Deserializer<'de>>(deserializer: D) -> Result<Vec<u8>, D::Error> {
        struct Visitor;
        impl<'de> de::Visitor<'de> for Visitor {
            type Value = Vec<u8>;
            fn expecting(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
                write!(f, "bytes")
            }
            fn visit_bytes<E: de::Error>(self, bytes: &[u8]) -> Result<Vec<u8>, E> {
                Ok(bytes.to_vec())
            }
            fn visit_seq<A: de::SeqAccess<'de>>(self, mut seq: A) -> Result<Vec<u8>, A::Error> {
                let mut bytes = Vec::with_capacity(seq.size_hint().unwrap_or(0).min(super::MAX_SIGNAL_PAYLOAD_LEN));
                while let Some(byte) = seq.next_element()? {
                    bytes.push(byte);
                }
                Ok(bytes)
            }
        }
        deserializer.deserialize_bytes(Visitor)
    }
}

/// `#[serde(with = ...)]`: the section of a [`PeerDatagram::PoseWith`], as raw bytes. One of a
/// length no section has is refused as it is read.
mod section_bytes {
    use serde::{Deserializer, Serializer, de::Error};

    pub(super) fn serialize<S: Serializer>(bytes: &[u8], serializer: S) -> Result<S::Ok, S::Error> {
        super::serde_bytes_vec::serialize(bytes, serializer)
    }

    pub(super) fn deserialize<'de, D: Deserializer<'de>>(deserializer: D) -> Result<Vec<u8>, D::Error> {
        let bytes = super::serde_bytes_vec::deserialize(deserializer)?;
        match bytes.len() {
            1..=super::MAX_SECTION_LEN => Ok(bytes),
            len => Err(D::Error::invalid_length(len, &"1 to 888 bytes")),
        }
    }
}

#[cfg(test)]
mod tests {
    mod avatars;
    mod lists;
    mod packed;
    mod routes;
    mod skyline;
    mod world;
    use super::*;
    use mv_identity::{DeviceKey, RootKey};

    fn pose() -> Pose {
        Pose {
            position: [1.0, 0.0, -2.0],
            velocity: [0.5, 0.0, 0.0],
            head: Transform::at([1.0, 1.7, -2.0]),
            left_hand: Some(Transform::at([0.8, 1.2, -2.2])),
            right_hand: Some(Transform::at([1.2, 1.2, -2.2])),
        }
    }

    /// The longest pose there is, with this section behind it.
    fn longest_pose_with(program: Vec<u8>) -> PeerDatagram {
        PeerDatagram::PoseWith { sequence: 65535, time_ms: u64::MAX, interval_ms: 65535, pose: pose(), program }
    }

    #[test]
    fn every_message_type_survives_encoding() {
        let root = RootKey::from_seed(&[1; 32]);
        let device = root.device(&[2; 32], u64::MAX);
        let other = DeviceKey::from_seed(&[3; 32]).public();
        let node = NodeId(Bytes32([9; 32]));
        let nonce = Bytes32([4; 32]);

        let auth = ClientToNode::Auth {
            version: NODE_VERSION,
            cert: device.cert.clone(),
            signature: device.key.sign(DOMAIN_NODE_AUTH, &auth_message(&node, &nonce)),
        };
        assert_eq!(ClientToNode::decode(&auth.encode()), Ok(auth));

        let peers = NodeToClient::Peers {
            updates: vec![PeerUpdate { peer: other, identity: root.id(), receive: true, send: false }],
            gone: vec![other],
        };
        assert_eq!(NodeToClient::decode(&peers.encode()), Ok(peers));

        let hello = PeerReliable::Hello { cert: device.cert.clone() };
        assert_eq!(PeerReliable::decode(&hello.encode()), Ok(hello));
        for manifest in [None, Some(BlobRef { hash: [7; 32], len: MAX_MANIFEST_LEN as u32 })] {
            let scene = PeerReliable::Scene { manifest };
            assert_eq!(PeerReliable::decode(&scene.encode()), Ok(scene));
        }
        for payload in [vec![], vec![0], (0..=255).collect(), vec![0xa5; MAX_PROGRAM_PAYLOAD_LEN]] {
            let program = PeerReliable::Program { payload };
            assert_eq!(PeerReliable::decode(&program.encode()), Ok(program));
        }

        let datagram = PeerDatagram::Pose { sequence: 65535, time_ms: u64::MAX, interval_ms: 65535, pose: pose() };
        assert_eq!(PeerDatagram::decode(&datagram.encode()), Ok(datagram));
        for program in [vec![0], (0..=255).collect(), vec![0xa5; MAX_SECTION_LEN]] {
            let datagram = longest_pose_with(program);
            assert_eq!(PeerDatagram::decode(&datagram.encode()), Ok(datagram));
        }

        let bounds = BlockBounds { min: [-60, 130], size: [20, 12], height: 8 };
        let claim = ClientToNode::Claim { bounds, max_visitors: 24 };
        assert_eq!(ClientToNode::decode(&claim.encode()), Ok(claim));
        let refused = NodeToClient::ClaimRefused { bounds, reason: ClaimRefusal::Taken };
        assert_eq!(NodeToClient::decode(&refused.encode()), Ok(refused));
        let blocks = NodeToClient::Blocks {
            updates: vec![Block { host: other, owner: root.id(), bounds, max_visitors: 24 }],
            gone: vec![other],
        };
        assert_eq!(NodeToClient::decode(&blocks.encode()), Ok(blocks));

        for message in [ClientToNode::Visit { host: other }, ClientToNode::Leave { host: other }] {
            assert_eq!(ClientToNode::decode(&message.encode()), Ok(message));
        }
        for message in [
            NodeToClient::Visiting { host: other },
            NodeToClient::VisitRefused { host: other, reason: VisitRefusal::Full },
            NodeToClient::VisitEnded { host: other },
            NodeToClient::VisitorJoined { peer: other },
            NodeToClient::VisitorLeft { peer: other },
        ] {
            assert_eq!(NodeToClient::decode(&message.encode()), Ok(message));
        }
    }

    #[test]
    fn every_variant_keeps_its_index() {
        let peer = DeviceKey::from_seed(&[3; 32]).public();
        // Each variant's index is its place in the enum, so variants are only ever appended.
        assert_eq!(NodeToClient::RelayBusy { peer, attempt: [0; 16] }.encode()[0], 15);
        let versions = NodeToClient::Versions { peers: vec![PeerVersion { peer, version: 9 }] };
        assert_eq!(versions.encode()[..2], [16, 1]);
        assert_eq!(NodeToClient::decode(&versions.encode()), Ok(versions));
        assert_eq!(NodeToClient::Alive.encode(), [17]);
        assert_eq!(NodeToClient::decode(&[17]), Ok(NodeToClient::Alive));
        assert_eq!(NodeToClient::Skyline(vec![]).encode(), [18, 0]);
        let exterior = NodeToClient::Exterior([i32::MIN, i32::MAX], vec![1; Facade::EXTERIOR_BYTES]);
        assert_eq!(exterior.encode()[0], 23);
        assert_eq!(NodeToClient::decode(&exterior.encode()), Ok(exterior));
        let visit = NodeToClient::VisitingDirect { host: peer };
        assert_eq!(visit.encode()[0], 24);
        assert_eq!(NodeToClient::decode(&visit.encode()), Ok(visit));
        assert_eq!(NodeToClient::decode(&[27]), Err(DecodeError::Malformed));

        assert_eq!(ClientToNode::Leave { host: peer }.encode()[0], 7);
        let speaks = ClientToNode::Speaks { version: 3, oldest: 1 };
        assert_eq!(speaks.encode(), [9, 3, 1]);
        assert_eq!(ClientToNode::decode(&speaks.encode()), Ok(speaks));
        assert_eq!(ClientToNode::WatchSkyline(32).encode(), [10, 32]);
        assert_eq!(ClientToNode::PublishFacade(vec![]).encode(), [11, 0]);
        let publish = ClientToNode::PublishExterior(vec![1; Facade::MAX_BYTES], vec![2; Facade::EXTERIOR_BYTES]);
        assert_eq!(publish.encode()[0], 17);
        assert_eq!(ClientToNode::decode(&publish.encode()), Ok(publish));
        let request = ClientToNode::GetExterior([0, 0], [3; 32]);
        assert_eq!(request.encode()[0], 18);
        assert_eq!(ClientToNode::decode(&request.encode()), Ok(request));
        let host = ClientToNode::DirectHost { version: 1, oldest: 1 };
        assert_eq!(host.encode(), [19, 1, 1]);
        assert_eq!(ClientToNode::decode(&host.encode()), Ok(host));
        let presence = ClientToNode::Presence { statement: vec![1; MAX_ABOUT_LEN] };
        assert_eq!(presence.encode()[0], 20);
        assert!(presence.encode().len() <= MAX_NODE_MESSAGE_LEN);
        assert_eq!(ClientToNode::decode(&presence.encode()), Ok(presence));
        assert_eq!(ClientToNode::decode(&[23]), Err(DecodeError::Malformed));

        let refused = |reason| NodeToClient::VisitRefused { host: peer, reason }.encode().last().copied();
        assert_eq!(refused(VisitRefusal::Full), Some(2));
        assert_eq!(refused(VisitRefusal::Incompatible), Some(3));
    }

    #[test]
    fn watching_a_crowd_and_a_crowd_keep_their_indices() {
        assert_eq!(ClientToNode::WatchCrowd(1000).encode()[0], 14);
        assert_eq!(ClientToNode::decode(&ClientToNode::WatchCrowd(350).encode()), Ok(ClientToNode::WatchCrowd(350)));
        assert_eq!(ClientToNode::decode(&[20]), Err(DecodeError::Malformed));
        let crowd = NodeToClient::Crowd(Crowd { anchor: [0, 0], whole: true, people: vec![] });
        assert_eq!(crowd.encode(), [21, 0, 0, 1, 0]);
        assert_eq!(NodeToClient::decode(&crowd.encode()), Ok(crowd));
        assert_eq!(NodeToClient::decode(&[25]), Err(DecodeError::Malformed));
    }

    #[test]
    fn a_crowd_tells_where_people_are_to_a_thirty_second_of_a_metre_and_fits_a_message() {
        let anchor = [-12_345, 67_890];
        let person =
            Crowd::person(anchor, 7, [-12_345.0 - 1000.0, 3.3, 67_890.0 + 999.97], [1.4, -0.1, 40.0], [9, 200])
                .unwrap();
        let crowd = Crowd { anchor, whole: true, people: vec![person] };
        let (position, velocity) = crowd.place(&person);
        assert!(
            (position[0] - (-13_345.0)).abs() <= Crowd::STEP_M / 2.0
                && (position[2] - 68_889.97).abs() <= Crowd::STEP_M
        );
        assert_eq!((position[1], velocity), (3.5, [1.5, 0.0, Crowd::FASTEST_M_S]));
        // Farther than a crowd reaches, or nowhere at all, they are not told.
        assert_eq!(Crowd::person(anchor, 7, [-12_345.0 + 1100.0, 0.0, 67_890.0], [0.0; 3], [0; 2]), None);
        assert_eq!(Crowd::person(anchor, 7, [f32::NAN, 0.0, 0.0], [0.0; 3], [0; 2]), None);
        // The most people there may be, each as long as one can be, fit into a message many times over.
        let person =
            CrowdPerson { id: u32::MAX, at: [i16::MIN, i16::MAX], height: 255, velocity: [-128; 3], hue: [255; 2] };
        let people = (0..Crowd::MOST as u32).map(|id| CrowdPerson { id: u32::MAX - id, ..person }).collect();
        let crowd = NodeToClient::Crowd(Crowd { anchor: [i32::MIN, i32::MAX], whole: false, people });
        let Ok(NodeToClient::Crowd(decoded)) = NodeToClient::decode(&crowd.encode()) else { panic!("a crowd decodes") };
        assert!(decoded.is_valid());
        assert!(crowd.encode().len() <= MAX_NODE_MESSAGE_LEN / 8, "{} bytes", crowd.encode().len());
        let twice = Crowd { people: vec![person, person], ..decoded.clone() };
        assert!(!twice.is_valid());
        let many =
            Crowd { people: (0..=Crowd::MOST as u32).map(|id| CrowdPerson { id, ..person }).collect(), ..decoded };
        assert!(!many.is_valid());
    }

    #[test]
    fn rooms_and_inside_keep_their_indices() {
        let host = DeviceKey::from_seed(&[3; 32]).public();
        let inside = NodeToClient::Inside { blocks: vec![BlockCount { host, people: 5 }] };
        assert_eq!((inside.encode()[..2].to_vec(), inside.encode().len()), (vec![19, 1], 36));
        assert_eq!(NodeToClient::decode(&inside.encode()), Ok(inside));
        assert_eq!(NodeToClient::decode(&[25]), Err(DecodeError::Malformed));

        assert_eq!(ClientToNode::Rooms(Rooms::STREET).encode(), [12, 1, 0]);
        let rooms = ClientToNode::Rooms(Rooms { street: false, block: Some(host) });
        assert_eq!((rooms.encode()[..3].to_vec(), rooms.encode().len()), (vec![12, 0, 1], 36));
        assert_eq!(ClientToNode::decode(&rooms.encode()), Ok(rooms));
        assert_eq!(ClientToNode::decode(&[20]), Err(DecodeError::Malformed));
    }

    #[test]
    fn following_and_friends_keep_their_indices_and_the_longest_list_fits_a_message() {
        let (peer, identity) = (DeviceKey::from_seed(&[3; 32]).public(), RootKey::from_seed(&[1; 32]).id());
        let friend = Friend { peer, identity, cell: Cell { x: -1, z: 2 } };
        let friends = NodeToClient::Friends { found: vec![friend], gone: vec![peer] };
        // The index, then one friend of two keys and a cell, then one key.
        assert_eq!((friends.encode()[..2].to_vec(), friends.encode().len()), (vec![20, 1], 2 + 66 + 2 + 1 + 33));
        assert_eq!(NodeToClient::decode(&friends.encode()), Ok(friends));

        let following = ClientToNode::Following { people: vec![identity] };
        assert_eq!((following.encode()[..2].to_vec(), following.encode().len()), (vec![13, 1], 2 + 33));
        assert_eq!(ClientToNode::decode(&following.encode()), Ok(following));
        let most = ClientToNode::Following { people: vec![identity; MAX_FOLLOWING] };
        assert!(most.encode().len() <= MAX_NODE_MESSAGE_LEN, "{}", most.encode().len());
    }

    #[test]
    fn a_full_emote_round_trips_after_files() {
        let msg = PeerReliable::Emote { id: 16, elapsed_ms: u32::MAX, clip: vec![255; MAX_EMOTE_LEN] };
        let bytes = msg.encode();
        assert_eq!(bytes[0], 6);
        assert!(bytes.len() <= MAX_PEER_RELIABLE_LEN);
        assert_eq!(PeerReliable::decode(&bytes), Ok(msg));
    }

    #[test]
    fn about_and_say_keep_their_indices_and_no_text_does_not_decode() {
        let about = PeerReliable::About { statement: b"hi".to_vec() };
        assert_eq!(about.encode(), [3, 2, b'h', b'i']);
        assert_eq!(PeerReliable::decode(&about.encode()), Ok(about));
        let street = PeerReliable::Say { room: None, text: "hé".into() };
        assert_eq!(street.encode(), [4, 0, 3, b'h', 0xc3, 0xa9]);
        let room = Some(DeviceKey::from_seed(&[3; 32]).public());
        for message in [street, PeerReliable::Say { room, text: "x".repeat(MAX_SAY_LEN) }] {
            assert_eq!(PeerReliable::decode(&message.encode()), Ok(message));
        }
        // What is no text does not decode, so no receiver has to look.
        assert_eq!(PeerReliable::decode(&[4, 0, 1, 0xff]), Err(DecodeError::Malformed));
    }

    #[test]
    fn the_address_of_the_files_keeps_its_index() {
        let files = PeerReliable::Files { address: "https://1.2.3.4".into() };
        let bytes = files.encode();
        assert_eq!(bytes[..2], [5, 15]);
        assert_eq!(bytes[2..], *b"https://1.2.3.4");
        assert_eq!(PeerReliable::decode(&bytes), Ok(files));
        assert_eq!(PeerReliable::decode(&[5, 1, 0xff]), Err(DecodeError::Malformed));
    }

    fn bounds(min: [i32; 2], size: [u16; 2]) -> BlockBounds {
        BlockBounds { min, size, height: 8 }
    }

    #[test]
    fn a_cell_covers_64_metres_from_its_lower_edge_on_both_sides_of_zero() {
        assert_eq!(Cell::of(0, 0), Cell { x: 0, z: 0 });
        assert_eq!(Cell::of(63, 64), Cell { x: 0, z: 1 });
        assert_eq!(Cell::of(-1, -64), Cell { x: -1, z: -1 });
        assert_eq!(Cell::of(-65, 0), Cell { x: -2, z: 0 });
        assert_eq!(Cell::at([-0.5, 9.0, 63.9]), Cell { x: -1, z: 0 });
        assert_eq!(Cell::at([f32::NAN, 0.0, f32::INFINITY]), Cell { x: 0, z: i32::MAX.div_euclid(CELL_SIZE_M) });
    }

    #[test]
    fn a_district_covers_256_metres_from_its_lower_edge_and_four_meet_at_the_start() {
        assert_eq!(District::of(0, 255), District { x: 0, z: 0 });
        assert_eq!(District::of(256, -1), District { x: 1, z: -1 });
        assert_eq!(District::at([-256.5, 9.0, 255.9]), District { x: -2, z: 0 });
        let central = |x, z| District { x, z }.is_central();
        assert!(central(0, 0) && central(-1, 0) && central(0, -1) && central(-1, -1));
        assert!(!central(1, 0) && !central(0, -2) && !central(i32::MIN, 0));
    }

    #[test]
    fn bounds_must_be_a_real_box_inside_one_district_with_the_margin() {
        assert_eq!(bounds([12, 12], [60, 60]).check(), Ok(District { x: 0, z: 0 }));
        assert_eq!(bounds([-244, 268], [1, 1]).check(), Ok(District { x: -1, z: 1 }));
        assert_eq!(bounds([11, 12], [10, 10]).check(), Err(BoundsError::OutsideDistrict));
        assert_eq!(bounds([200, 200], [10, 45]).check(), Err(BoundsError::OutsideDistrict));
        // Over the line between two cells, which settles nothing about the ground.
        assert_eq!(bounds([50, 60], [30, 30]).check(), Ok(District { x: 0, z: 0 }));
        assert_eq!(bounds([-13, 12], [1, 1]).check(), Ok(District { x: -1, z: 0 }));
        assert_eq!(bounds([-12, 12], [1, 1]).check(), Err(BoundsError::OutsideDistrict));
        assert_eq!(bounds([20, 20], [0, 5]).check(), Err(BoundsError::Empty));
        assert_eq!(BlockBounds { min: [20, 20], size: [5, 5], height: 0 }.check(), Err(BoundsError::Empty));
        assert_eq!(BlockBounds { min: [20, 20], size: [5, 5], height: 65 }.check(), Err(BoundsError::TooTall));
        for (size, most) in
            [([1, 1], 64), ([6, 6], 64), ([6, 7], 70), ([30, 12], 300), ([50, 1], 500), ([232, 232], 500)]
        {
            assert_eq!(most_height(size), most);
            let min = [268, 268];
            assert!(BlockBounds { min, size, height: most }.check().is_ok(), "{size:?}");
            assert_eq!(BlockBounds { min, size, height: most + 1 }.check(), Err(BoundsError::TooTall), "{size:?}");
        }
        assert_eq!(bounds([i32::MAX, i32::MIN], [u16::MAX, u16::MAX]).check(), Err(BoundsError::OutsideDistrict));
    }

    #[test]
    fn the_largest_block_is_a_district_less_its_margins_and_one_metre_more_does_not_fit() {
        assert_eq!(BLOCK_MAX_SIDE_M, 232);
        let first = DISTRICT_SIZE_M + BLOCK_MARGIN_M;
        let largest =
            BlockBounds { min: [first, first], size: [BLOCK_MAX_SIDE_M, BLOCK_MAX_SIDE_M], height: BLOCK_MAX_HEIGHT_M };
        assert_eq!(largest.check(), Ok(District { x: 1, z: 1 }));
        for [x, z] in [[-2, 0], [-1, 0], [0, 0], [1, 0], [0, -1], [0, 1]] {
            let min = [first + x, first + z];
            let wider = BlockBounds { min, size: [BLOCK_MAX_SIDE_M + 1, BLOCK_MAX_SIDE_M], height: 1 };
            assert_eq!(wider.check(), Err(BoundsError::OutsideDistrict), "{min:?}");
            let deeper = BlockBounds { min, size: [BLOCK_MAX_SIDE_M, BLOCK_MAX_SIDE_M + 1], height: 1 };
            assert_eq!(deeper.check(), Err(BoundsError::OutsideDistrict), "{min:?}");
        }
    }

    #[test]
    fn a_side_is_at_most_60_metres_in_the_four_districts_at_the_start() {
        for min in [[12, 12], [-244, 12], [12, -244], [-244, -244]] {
            assert!(bounds(min, [60, 60]).check().is_ok(), "{min:?}");
            assert_eq!(bounds(min, [61, 5]).check(), Err(BoundsError::TooWideAtStart), "{min:?}");
            assert_eq!(bounds(min, [5, 61]).check(), Err(BoundsError::TooWideAtStart), "{min:?}");
        }
        for min in [[268, 12], [12, 268], [-500, 12], [-500, -500]] {
            assert!(bounds(min, [61, 61]).check().is_ok(), "{min:?}");
        }
    }

    #[test]
    fn a_box_reaches_into_every_cell_it_covers_and_into_none_it_only_touches() {
        let cell = |x, z| Cell { x, z };
        assert_eq!(bounds([12, 12], [52, 52]).cells(), (cell(0, 0), cell(0, 0)));
        assert_eq!(bounds([12, 12], [53, 52]).cells(), (cell(0, 0), cell(1, 0)));
        assert_eq!(bounds([-500, 268], [232, 232]).cells(), (cell(-8, 4), cell(-5, 7)));
        assert_eq!(bounds([-500, 268], [232, 232]).middle_cell(), cell(-6, 6));
        // Bounds nobody has checked yet.
        assert_eq!(bounds([i32::MAX, 0], [u16::MAX, 0]).cells().1, Cell::of(i32::MAX, 0));
    }

    #[test]
    fn a_scene_is_a_few_bytes_and_a_reliable_message_with_a_variant_nobody_knows_does_not_decode() {
        let scene = PeerReliable::Scene { manifest: Some(BlobRef { hash: [0xff; 32], len: u32::MAX }) };
        assert_eq!(scene.encode().len(), 1 + 1 + 32 + 5);
        assert_eq!(PeerReliable::Scene { manifest: None }.encode(), [1, 0]);
        assert_eq!(PeerReliable::decode(&[6, 0]), Err(DecodeError::Malformed));
    }

    #[test]
    fn a_program_is_its_payload_behind_three_bytes_at_most_and_the_largest_fits_a_reliable_message() {
        assert_eq!(PeerReliable::Program { payload: vec![] }.encode(), [2, 0]);
        assert_eq!(PeerReliable::Program { payload: b"hi".to_vec() }.encode(), [2, 2, b'h', b'i']);
        // The variant's index, then the length as a varint of three bytes, then the bytes as
        // they are.
        let largest = PeerReliable::Program { payload: vec![0xff; MAX_PROGRAM_PAYLOAD_LEN] }.encode();
        assert_eq!(largest.len(), 1 + 3 + MAX_PROGRAM_PAYLOAD_LEN);
        assert!(largest.len() <= PeerReliable::MAX_LEN);
        assert!(largest[4..].iter().all(|byte| *byte == 0xff));
        // The limit on a payload is the receiver's to apply: a longer one still decodes.
        let longer = PeerReliable::Program { payload: vec![0; MAX_PROGRAM_PAYLOAD_LEN + 1] };
        assert_eq!(PeerReliable::decode(&longer.encode()), Ok(longer));
    }

    #[test]
    fn the_limits_on_programs_are_the_numbers_their_docs_give() {
        let held = |rate: u32, ms: u32| u64::from(rate) * u64::from(ms) / 1000;
        assert_eq!(PROGRAM_BYTES_PER_S, 64 * 1024);
        // What a sender may have saved up: 120 messages and 128 KiB.
        assert_eq!(held(PROGRAM_MESSAGES_PER_S, PROGRAM_BURST_MS), 120);
        assert_eq!(held(PROGRAM_BYTES_PER_S, PROGRAM_BURST_MS), 128 * 1024);
        // The largest payload can be sent at all: the bucket of bytes holds eight of them.
        assert_eq!(8 * MAX_PROGRAM_PAYLOAD_LEN as u64, held(PROGRAM_BYTES_PER_S, PROGRAM_BURST_MS));
        // What a receiver allows beyond that: ten seconds of both rates.
        assert_eq!(held(PROGRAM_MESSAGES_PER_S, PROGRAM_SLACK_MS), 600);
        assert_eq!(held(PROGRAM_BYTES_PER_S, PROGRAM_SLACK_MS), 640 * 1024);
        // What one key is let through besides the rates: the burst and the slack.
        assert_eq!(held(PROGRAM_MESSAGES_PER_S, PROGRAM_BURST_MS + PROGRAM_SLACK_MS), 720);
        assert_eq!(held(PROGRAM_BYTES_PER_S, PROGRAM_BURST_MS + PROGRAM_SLACK_MS), 768 * 1024);
    }

    #[test]
    fn blocks_are_clear_when_the_gap_lies_between_them_on_either_axis() {
        let a = bounds([10, 10], [10, 10]);
        assert!(a.clear_of(&bounds([30, 10], [5, 5])));
        assert!(!a.clear_of(&bounds([29, 10], [5, 5])));
        assert!(a.clear_of(&bounds([10, 30], [5, 5])));
        assert!(a.clear_of(&bounds([-4, 2], [4, 30])));
        assert!(!a.clear_of(&bounds([-3, 2], [4, 30])));
        assert!(!a.clear_of(&bounds([12, 12], [2, 2])));
        assert!(!a.clear_of(&a));
        // Diagonal neighbours count as clear only once the gap is there along one axis.
        assert!(!a.clear_of(&bounds([29, 29], [5, 5])));
        assert!(a.clear_of(&bounds([29, 30], [5, 5])));
    }

    #[test]
    fn valid_blocks_in_different_districts_are_always_clear_with_an_avenue_between_them() {
        let edge = bounds([234, 12], [10, 60]);
        let across = bounds([268, 12], [10, 60]);
        assert!(edge.check().is_ok() && across.check().is_ok());
        assert!(edge.clear_of(&across));
        assert_eq!(across.min[0] - (edge.min[0] + 10), 24);
    }

    #[test]
    fn a_box_contains_its_floor_and_lower_walls_but_not_its_top_or_upper_walls() {
        let b = bounds([-10, 4], [10, 6]);
        assert!(b.contains([-10.0, 0.0, 4.0]));
        assert!(b.contains([-0.01, 7.9, 9.9]));
        assert!(!b.contains([0.0, 1.0, 5.0]));
        assert!(!b.contains([-5.0, 8.0, 5.0]));
        assert!(!b.contains([-5.0, -0.1, 5.0]));
        assert!(!b.contains([-5.0, 1.0, 10.0]));
    }

    #[test]
    fn distance_to_a_box_is_measured_over_the_ground_from_its_nearest_edge() {
        let b = bounds([-10, 4], [10, 6]);
        assert_eq!(b.distance_to([-5.0, 0.0, 7.0]), 0.0);
        assert_eq!(b.distance_to([-5.0, 50.0, 7.0]), 0.0);
        assert_eq!(b.distance_to([-13.0, 0.0, 7.0]), 3.0);
        assert_eq!(b.distance_to([2.5, 0.0, 7.0]), 2.5);
        assert_eq!(b.distance_to([-5.0, 0.0, 12.0]), 2.0);
        assert_eq!(b.distance_to([3.0, 0.0, 14.0]), 5.0);
        assert_eq!(b.distance_to([-13.0, 9.0, 0.0]), 5.0);
        assert_eq!(b.distance_to([f32::NAN, 0.0, 7.0]), f32::INFINITY);
        assert_eq!(b.distance_to([-5.0, 0.0, f32::INFINITY]), f32::INFINITY);
    }

    #[test]
    fn every_district_has_one_owner_whatever_order_the_nodes_are_listed_in() {
        let nodes: Vec<NodeId> = (1..=4).map(|n| NodeId(Bytes32([n; 32]))).collect();
        let mut reversed = nodes.clone();
        reversed.reverse();
        let mut owned = std::collections::BTreeMap::new();
        for x in -8..8 {
            for z in -8..8 {
                let district = District { x, z };
                let owner = district_owner(district, &nodes).unwrap();
                assert_eq!(district_owner(district, &reversed), Some(owner));
                *owned.entry(owner).or_insert(0) += 1;
                // Taking away a node that does not own the district changes nothing for it.
                let without: Vec<NodeId> = nodes.iter().copied().filter(|n| *n != owner).collect();
                let next = district_owner(district, &without).unwrap();
                let rest: Vec<NodeId> = without.iter().copied().filter(|n| *n != next).collect();
                let mut back = rest.clone();
                back.push(owner);
                assert_eq!(district_owner(district, &back), Some(owner));
            }
        }
        assert_eq!(owned.len(), 4, "256 districts over 4 nodes leave none without a district");
        assert!(owned.values().all(|&districts| districts > 30), "{owned:?}");
        assert_eq!(district_owner(District { x: 0, z: 0 }, &[]), None);
        assert_eq!(district_owner(District { x: 5, z: -5 }, &nodes[..1]), Some(nodes[0]));
    }

    #[test]
    fn the_second_node_of_a_district_is_the_one_that_would_be_first_without_the_first() {
        let nodes: Vec<NodeId> = (1..=5).map(|n| NodeId(Bytes32([n; 32]))).collect();
        let mut reversed = nodes.clone();
        reversed.reverse();
        for x in -8..8 {
            for z in -8..8 {
                let district = District { x, z };
                let both = district_nodes(district, &nodes).unwrap();
                assert_eq!(district_nodes(district, &reversed), Some(both));
                assert_eq!(Some(both.first), district_owner(district, &nodes));
                let without: Vec<NodeId> = nodes.iter().copied().filter(|n| *n != both.first).collect();
                assert_eq!(both.second, district_owner(district, &without));
                assert_eq!(nodes.iter().filter(|node| both.includes(**node)).count(), 2);
            }
        }
        // With one node more or fewer every district keeps one of its two at least, and the order of both
        // if it keeps both.
        for x in -8..8 {
            for z in -8..8 {
                let district = District { x, z };
                let all = district_nodes(district, &nodes).unwrap();
                for away in &nodes {
                    let fewer: Vec<NodeId> = nodes.iter().copied().filter(|n| n != away).collect();
                    let left = district_nodes(district, &fewer).unwrap();
                    assert!(left.includes(all.first) || all.second.is_some_and(|node| left.includes(node)));
                    assert!(left == all || !all.includes(left.second.unwrap()), "{all:?} {left:?}");
                }
            }
        }
        let district = District { x: 0, z: 0 };
        assert_eq!(district_nodes(district, &[]), None);
        assert_eq!(district_nodes(district, &nodes[..1]), Some(DistrictNodes { first: nodes[0], second: None }));
        // A name that is listed twice is one node.
        assert_eq!(
            district_nodes(district, &[nodes[0], nodes[0]]),
            Some(DistrictNodes { first: nodes[0], second: None })
        );
        let twice = [nodes.clone(), nodes.clone()].concat();
        assert_eq!(district_nodes(district, &twice), district_nodes(district, &nodes));
    }

    #[test]
    fn fixed_nodes_and_a_fixed_district_give_the_key_the_hash_and_the_owner_that_district_owner_documents() {
        // The steps of `district_owner` as its docs give them, written out the way another
        // implementation would write them.
        let key = blake3::derive_key("mv/cell-owner/v1", &[]);
        let hash = |name: u8, district: District| {
            let mut input = vec![name; 32];
            input.extend_from_slice(&district.x.to_le_bytes());
            input.extend_from_slice(&district.z.to_le_bytes());
            blake3::keyed_hash(&key, &input)
        };
        let node = |name: u8| NodeId(Bytes32([name; 32]));
        let nodes: Vec<NodeId> = (1..=4).map(node).collect();

        // A negative coordinate, so that the sign and the byte order both show: -3 is written
        // fd ff ff ff and 7 is written 07 00 00 00.
        let district = District { x: -3, z: 7 };
        assert_eq!(
            blake3::Hash::from_bytes(key).to_hex().as_str(),
            "e2803c2229bf1602175fd49cc0f12ad0d58fb7a294618a4b080d308b326804bc"
        );
        assert_eq!(
            hash(1, district).to_hex().as_str(),
            "acd798bec349278ae94107df7918c1fef255ff85f9dbcf8794262207c5023958"
        );
        assert_eq!(
            hash(2, district).to_hex().as_str(),
            "daa6f3f409c21c7bcb40e3e025217b424e21a54121fcdefe3b11a04d2b8f418e"
        );
        assert_eq!(district_nodes(district, &nodes), Some(DistrictNodes { first: node(2), second: Some(node(1)) }));

        // The steps above and `district_owner` agree wherever they are compared, so the values above
        // are values of `district_owner` itself and not only of this test.
        for x in -8..8 {
            for z in -8..8 {
                let district = District { x, z };
                let highest = (1..=4).max_by_key(|name| *hash(*name, district).as_bytes()).unwrap();
                assert_eq!(district_owner(district, &nodes), Some(node(highest)), "{district:?}");
            }
        }
    }

    #[test]
    fn a_full_pose_fits_well_inside_one_datagram() {
        let encoded =
            PeerDatagram::Pose { sequence: 65535, time_ms: u64::MAX, interval_ms: 65535, pose: pose() }.encode();
        assert!(encoded.len() <= 128, "pose datagram is {} bytes", encoded.len());
    }

    #[test]
    fn a_section_is_1_to_888_bytes_and_the_longest_fits_behind_the_longest_pose() {
        let longest = longest_pose_with(vec![0xff; MAX_SECTION_LEN]).encode();
        assert_eq!(longest.len(), 1017);
        assert!(longest.len() <= PeerDatagram::MAX_LEN);
        // One byte more would still fit the datagram, and is refused for what it is.
        let longer = longest_pose_with(vec![0xff; MAX_SECTION_LEN + 1]).encode();
        assert!(longer.len() <= PeerDatagram::MAX_LEN);
        assert_eq!(PeerDatagram::decode(&longer), Err(DecodeError::Malformed));
        assert_eq!(PeerDatagram::decode(&longest_pose_with(vec![]).encode()), Err(DecodeError::Malformed));
        // A section that ends before its length says, or after it.
        assert_eq!(PeerDatagram::decode(&longest[..longest.len() - 1]), Err(DecodeError::Malformed));
        assert_eq!(PeerDatagram::decode(&[&longest[..], &[0]].concat()), Err(DecodeError::Malformed));
    }

    #[test]
    fn what_a_receiver_takes_of_datagrams_is_the_numbers_their_docs_give() {
        assert_eq!(DATAGRAMS_PER_S * DATAGRAM_BURST_MS / 1000, 32);
        assert_eq!(DATAGRAMS_PER_S as usize * MAX_PEER_DATAGRAM_LEN, 16 * 1024);
    }

    #[test]
    fn decoding_rejects_trailing_bytes_garbage_and_oversize() {
        let mut encoded = ClientToNode::Bye.encode();
        encoded.push(0);
        assert_eq!(ClientToNode::decode(&encoded), Err(DecodeError::Malformed));
        assert_eq!(ClientToNode::decode(&[0xff; 8]), Err(DecodeError::Malformed));
        assert_eq!(ClientToNode::decode(&[]), Err(DecodeError::Malformed));
        let long = vec![0u8; MAX_PEER_DATAGRAM_LEN + 1];
        assert_eq!(
            PeerDatagram::decode(&long),
            Err(DecodeError::TooLong { len: long.len(), limit: MAX_PEER_DATAGRAM_LEN })
        );
    }

    #[test]
    fn a_signal_verifies_only_for_its_sender_receiver_counter_and_payload() {
        let alice = DeviceKey::from_seed(&[1; 32]);
        let bob = DeviceKey::from_seed(&[2; 32]).public();
        let carol = DeviceKey::from_seed(&[3; 32]).public();
        let payload = b"offer".to_vec();
        let signature = alice.sign(DOMAIN_SIGNAL, &signal_message(&alice.public(), &bob, 1, &payload));
        let signal = Signal { counter: 1, payload, signature };

        assert_eq!(signal.verify(&alice.public(), &bob), Ok(()));
        assert!(signal.verify(&alice.public(), &carol).is_err());
        assert!(signal.verify(&carol, &bob).is_err());
        assert!(Signal { counter: 2, ..signal.clone() }.verify(&alice.public(), &bob).is_err());
        assert!(Signal { payload: b"offer!".to_vec(), ..signal }.verify(&alice.public(), &bob).is_err());
    }

    #[test]
    fn sequence_numbers_compare_across_the_wrap() {
        assert!(sequence_newer(1, 0));
        assert!(!sequence_newer(0, 1));
        assert!(!sequence_newer(5, 5));
        assert!(sequence_newer(0, 65535));
        assert!(!sequence_newer(65535, 0));
        assert!(sequence_newer(0x7fff, 0));
        assert!(!sequence_newer(0x8000, 0));
    }

    #[test]
    fn exactly_one_side_of_a_pair_initiates() {
        let a = DeviceKey::from_seed(&[1; 32]).public();
        let b = DeviceKey::from_seed(&[2; 32]).public();
        assert_ne!(is_initiator(&a, &b), is_initiator(&b, &a));
        assert!(!is_initiator(&a, &a));
    }
}
