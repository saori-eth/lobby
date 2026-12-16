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
//!   hear whom (see `mv-interest`), and passes signalling between peers so they can open a direct
//!   link. It can also relay encrypted peer frames.
//! * Two introduced peers exchange poses on a **link**, directly or through a relay.
//! * A **block** is a box of the world that one peer, its **host**, has claimed and serves content
//!   in for as long as it is signed in. Each cell of the world's grid has one node that arbitrates
//!   it ([`cell_owner`]): that node decides whose claim stands there ([`ClientToNode::Claim`]) and
//!   tells peers of the blocks near them ([`NodeToClient::Blocks`]).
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
//!   what the copies of a running program say to each other on the link between the host and a
//!   visitor ([`PeerReliable::Program`]).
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
//! [`PROTOCOL_VERSION`], which keeps apart the peers that would send it and those that could not
//! read it.
//! Signatures are made over the exact bytes described on the signed message, never over a
//! re-encoding.
//!
//! # Time
//!
//! Every time on the wire or in a state machine is Unix time in milliseconds.

use mv_identity::{Bytes32, DeviceCert, DevicePublicKey, DeviceSignature, IdentityId};
use serde::{Deserialize, Serialize, de::DeserializeOwned};

pub use mv_identity;

pub mod blob;
pub mod manifest;
mod relay;

pub use blob::*;
pub use manifest::*;
pub use relay::*;

/// The protocol version a peer offers in [`ClientToNode::Auth`]. A node rejects versions it does
/// not speak with [`RejectReason::UnsupportedVersion`].
///
/// Peers meet only through a node, and a node speaks one version: were it to speak two, it would
/// introduce peers to each other that cannot keep a link or cannot read each other's blocks.
///
/// * Version 2 added [`PeerReliable::Program`]. A peer of version 1 cannot decode that message:
///   it takes it for a protocol error and closes the link.
/// * Version 3 changed what a [`Manifest`] is: one program, as its files, its main file and the
///   box it is written for, behind a version byte of the manifest's own ([`MANIFEST_VERSION`]).
///   No message changed. A peer of version 2 cannot decode such a manifest and refuses the scene
///   of every block, and a peer of version 3 refuses every manifest a peer of version 2 makes.
/// * Version 4 adds authenticated relay frames and overload reports on the node connection.
/// * Version 5 adds authenticated download acknowledgements to relay control.
pub const PROTOCOL_VERSION: u16 = 5;

/// The largest encoded [`ClientToNode`] or [`NodeToClient`] message. A longer one is a protocol
/// error and the connection is closed.
pub const MAX_NODE_MESSAGE_LEN: usize = 64 * 1024;
/// The largest encoded [`PeerReliable`] message.
pub const MAX_PEER_RELIABLE_LEN: usize = 64 * 1024;
/// The largest encoded [`PeerDatagram`]. It must fit one network packet with room for headers.
pub const MAX_PEER_DATAGRAM_LEN: usize = 1024;
/// The largest signalling payload a node will pass on in a [`ClientToNode::Signal`].
pub const MAX_SIGNAL_PAYLOAD_LEN: usize = 16 * 1024;
/// The largest payload of a [`PeerReliable::Program`], in bytes.
pub const MAX_PROGRAM_PAYLOAD_LEN: usize = 16 * 1024;
/// How many [`PeerReliable::Program`] messages a peer sends one other peer in a second.
pub const PROGRAM_MESSAGES_PER_S: u32 = 30;
/// How many bytes of [`PeerReliable::Program`] payload a peer sends one other peer in a second.
pub const PROGRAM_BYTES_PER_S: u32 = 16 * 1024;
/// How much a sender may have saved up, as the time the two rates take to fill it: two seconds,
/// which is 60 messages and 32 KiB.
pub const PROGRAM_BURST_MS: u32 = 2_000;
/// How much more than that a receiver allows for before it takes the sender to have broken the
/// protocol: ten seconds of both rates. `ctl` is reliable, so what was sent over ten seconds can
/// arrive in one moment after a stall, and an honest sender must not be cut off for it.
pub const PROGRAM_SLACK_MS: u32 = 10_000;

/// Signature domain for [`ClientToNode::Auth`]. See [`auth_message`].
pub const DOMAIN_NODE_AUTH: &[u8] = b"mv/node-auth/v1";
/// Signature domain for [`Signal`]. See [`signal_message`].
pub const DOMAIN_SIGNAL: &[u8] = b"mv/signal/v1";
/// The context string from which the key that ranks nodes for a cell is derived. See
/// [`cell_owner`].
const CELL_OWNER_CONTEXT: &str = "mv/cell-owner/v1";

/// The side of a cell of the world's grid, in metres. See [`Cell`].
pub const CELL_SIZE_M: i32 = 64;
/// How far a block keeps from every edge of its cell, in metres. See [`BlockBounds`].
pub const BLOCK_MARGIN_M: i32 = 2;
/// The least ground between two blocks, in metres. See [`BlockBounds::clear_of`].
pub const BLOCK_GAP_M: i32 = 4;
/// The tallest a block may be, in metres.
pub const BLOCK_MAX_HEIGHT_M: u16 = 64;
/// The longest a block may be along x or along z, in metres: a cell less the margin at both of
/// its edges. See [`BlockBounds`].
pub const BLOCK_MAX_SIDE_M: u16 = (CELL_SIZE_M - 2 * BLOCK_MARGIN_M) as u16;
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
    /// A node lists only blocks in the cells it arbitrates (see [`cell_owner`]): those are the
    /// claims it decides. A peer that knows the world's list of nodes therefore drops a
    /// [`Block`] listed by a node that does not arbitrate the cell of its box. Otherwise one
    /// node could put its own description over any block in the world and draw to itself the
    /// visits meant for it. A peer that does not know the list cannot tell, and takes what it is
    /// told.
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
}

/// What a peer sends a node.
#[derive(Clone, PartialEq, Debug, Serialize, Deserialize)]
pub enum ClientToNode {
    /// The answer to [`NodeToClient::Challenge`]. The node checks, in order: `version` is one it
    /// speaks; `cert` verifies at the node's current time; `signature` is the certified device's
    /// signature over [`auth_message`] in [`DOMAIN_NODE_AUTH`].
    Auth {
        /// [`PROTOCOL_VERSION`].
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
    /// [`NodeToClient::ClaimRefused`], in the order the claims arrived. It refuses with the first
    /// of these that applies:
    ///
    /// 1. [`ClaimRefusal::OutOfBounds`] if [`BlockBounds::check`] fails;
    /// 2. [`ClaimRefusal::NotOwner`] if the node does not arbitrate the bounds' cell (see
    ///    [`cell_owner`]);
    /// 3. [`ClaimRefusal::IdentityHosting`] if another device of the same identity holds a claim
    ///    at this node;
    /// 4. [`ClaimRefusal::Taken`] if the bounds are not [clear of](BlockBounds::clear_of) every
    ///    claim another peer holds.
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
    /// A peer holds one claim in the world. Before it claims in a cell another node arbitrates,
    /// it releases what it holds. This is a rule the peer follows and no node enforces: a node
    /// knows only the claims made to it. A peer that breaks it holds one block at each node it
    /// claimed at. The same goes for [`ClaimRefusal::IdentityHosting`], which each node applies
    /// to its own claims only.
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
    /// The node answers every `Visit` with [`NodeToClient::Visiting`] or
    /// [`NodeToClient::VisitRefused`], at once and in the order they arrived. A peer may
    /// therefore take a node that answers out of order to have broken the protocol. A peer that is a visitor of the block already is answered
    /// `Visiting` again, whatever has become of the block since: the visit stands until the node
    /// ends it. Otherwise the node refuses with the first of these that applies:
    ///
    /// 1. [`VisitRefusal::NoBlock`] unless all three of these hold: `host` holds a claim at
    ///    this node now; the node has told the peer of a block of `host` in
    ///    [`NodeToClient::Blocks`] and has not listed it gone since; and the claim as it stands
    ///    now lies in the peer's view as the node last worked it out (see
    ///    [`NodeToClient::Blocks`]);
    /// 2. [`VisitRefusal::TooMany`] if the peer is a visitor of [`MAX_VISITS`] blocks at this
    ///    node;
    /// 3. [`VisitRefusal::Full`] if the block has [`Block::max_visitors`] visitors or more;
    /// 4. [`VisitRefusal::TooMany`] if the peer has begun as many visits within a second as the node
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
/// The node sends an update when the peer first appears and whenever a flag changes. Two peers
/// are introduced while either is selected for the other, and while one is a visitor of the
/// other's block (see [`ClientToNode::Visit`]). Only in the second case can both flags be false;
/// a peer that is no longer introduced is listed in `gone`.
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

/// A cell of the world's grid: a square of ground [`CELL_SIZE_M`] on a side. Cell `(x, z)` covers
/// `x * CELL_SIZE_M <= world x < (x + 1) * CELL_SIZE_M`, and the same along z.
///
/// Cells decide which node arbitrates a piece of ground ([`cell_owner`]) and nothing else. In
/// particular they are not what a node uses to choose who hears whom.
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

/// The node that arbitrates `cell`, out of `nodes`: the world's list of nodes, which everybody
/// who uses this must hold the same copy of. `None` if the list is empty.
///
/// It is the node with the highest hash for the cell. A node's hash for a cell is worked out so:
///
/// * The key is the 32 bytes BLAKE3 gives in its key derivation mode (`derive_key`) for the
///   context string `mv/cell-owner/v1` and no key material at all (zero bytes).
/// * The input is 40 bytes: the 32 bytes of the node's name, then the cell's `x`, then its `z`.
///   Each of the two is an `i32` in two's complement, written as four little-endian bytes.
/// * The hash is the 32 bytes of BLAKE3's keyed hash (`keyed_hash`) of that input under that key.
///
/// Hashes are compared as 32 bytes in order, and equal hashes (the same name listed twice) count
/// once. This is rendezvous hashing: cells are spread evenly over the nodes, the order of the
/// list does not matter, and adding or removing a node moves only the cells that node gains or
/// loses.
///
/// Every node and every peer must get the same answer, or claims go to a node that refuses them
/// and two nodes decide the same ground. So here are values to check another implementation
/// against, which the tests of this crate hold too. Take four nodes whose names are 32 bytes of
/// `01`, of `02`, of `03` and of `04`, and the cell `(-3, 7)`. In hex:
///
/// | What | Value |
/// |---|---|
/// | the key | `e2803c2229bf1602175fd49cc0f12ad0d58fb7a294618a4b080d308b326804bc` |
/// | the hash of node `01` | `acd798bec349278ae94107df7918c1fef255ff85f9dbcf8794262207c5023958` |
/// | the hash of node `02` | `daa6f3f409c21c7bcb40e3e025217b424e21a54121fcdefe3b11a04d2b8f418e` |
///
/// Of the four, node `02` arbitrates the cell.
pub fn cell_owner(cell: Cell, nodes: &[NodeId]) -> Option<NodeId> {
    let key = blake3::derive_key(CELL_OWNER_CONTEXT, &[]);
    let rank = |node: &NodeId| {
        let mut input = [0u8; 40];
        input[..32].copy_from_slice(&node.0.0);
        input[32..36].copy_from_slice(&cell.x.to_le_bytes());
        input[36..].copy_from_slice(&cell.z.to_le_bytes());
        *blake3::keyed_hash(&key, &input).as_bytes()
    };
    nodes.iter().copied().max_by_key(|node| rank(node))
}

/// The box a block fills: an upright box standing on the ground, measured in whole metres.
///
/// A block lies inside one [`Cell`], at least [`BLOCK_MARGIN_M`] from each of its edges. Two
/// blocks in different cells are therefore always [clear of](BlockBounds::clear_of) each other,
/// so the one node that arbitrates a cell can decide every claim in it without asking anybody.
/// The largest block is a cell less its margins on a side ([`BLOCK_MAX_SIDE_M`]) and
/// [`BLOCK_MAX_HEIGHT_M`] tall.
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
    /// The box is taller than [`BLOCK_MAX_HEIGHT_M`].
    #[error("a block may be at most {BLOCK_MAX_HEIGHT_M} m tall")]
    TooTall,
    /// The box comes nearer than [`BLOCK_MARGIN_M`] to an edge of the cell its lowest corner is
    /// in, or crosses one.
    #[error("a block must stay {BLOCK_MARGIN_M} m inside one cell")]
    OutsideCell,
}

impl BlockBounds {
    /// The cell the box's lowest corner is in. For bounds that pass [`BlockBounds::check`] it
    /// is the cell the whole box is in.
    pub fn cell(&self) -> Cell {
        Cell::of(self.min[0], self.min[1])
    }

    /// Checks the rules on this type and returns the cell the box is in.
    pub fn check(&self) -> Result<Cell, BoundsError> {
        if self.size[0] == 0 || self.size[1] == 0 || self.height == 0 {
            return Err(BoundsError::Empty);
        }
        if self.height > BLOCK_MAX_HEIGHT_M {
            return Err(BoundsError::TooTall);
        }
        let cell = self.cell();
        for (axis, number) in [cell.x, cell.z].into_iter().enumerate() {
            // Where the box starts and ends, counted from the cell's own lowest edge.
            let start = i64::from(self.min[axis]) - i64::from(number) * i64::from(CELL_SIZE_M);
            let end = start + i64::from(self.size[axis]);
            if start < i64::from(BLOCK_MARGIN_M) || end > i64::from(CELL_SIZE_M - BLOCK_MARGIN_M) {
                return Err(BoundsError::OutsideCell);
            }
        }
        Ok(cell)
    }

    /// Whether the two boxes leave at least [`BLOCK_GAP_M`] of ground between them along x or
    /// along z. Height plays no part: blocks do not stack.
    pub fn clear_of(&self, other: &Self) -> bool {
        (0..2).any(|axis| {
            let (a, b) = (self.span(axis), other.span(axis));
            a.1 + i64::from(BLOCK_GAP_M) <= b.0 || b.1 + i64::from(BLOCK_GAP_M) <= a.0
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
    /// The bounds fail [`BlockBounds::check`].
    OutOfBounds,
    /// This node does not arbitrate the cell the bounds are in.
    NotOwner,
    /// Another device of the same identity already holds a claim at this node: an identity has
    /// one block. A node cannot see a claim held at another node (see [`ClientToNode::Claim`]).
    IdentityHosting,
    /// The bounds overlap a claim another peer holds, or come within [`BLOCK_GAP_M`] of one.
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
}

/// A signalling payload with the sender's signature.
///
/// The payload is opaque to the protocol: the transport that opens links defines it (for WebRTC,
/// an offer, an answer or a candidate). Signing it binds the link's encryption keys to the
/// sender's device key, so a node that passes signalling on cannot put itself in the middle.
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
    /// A sender keeps to [`PROGRAM_MESSAGES_PER_S`] and [`PROGRAM_BYTES_PER_S`] towards each
    /// peer, each as a bucket that holds [`PROGRAM_BURST_MS`] of its rate. A receiver counts the
    /// same two buckets, each holding [`PROGRAM_BURST_MS`] plus [`PROGRAM_SLACK_MS`] of its rate,
    /// and takes a message that finds either empty for a protocol error: it closes the link.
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
    /// hold besides: 360 messages and 192 KiB.
    ///
    /// A new link therefore gives a sender nothing more to send, and a sender carries its own
    /// two buckets for a peer over in the same way. It may start them full again when both
    /// would have been full anyway, which they are [`PROGRAM_BURST_MS`] after its last message
    /// to that peer. A sender that has lost its count before then, as a client that was
    /// started again has, starts them full all the same. That is at most one burst more than
    /// its count allowed: 60 messages and 32 KiB, less what the two rates give for the time in
    /// which it sent nothing. A receiver's slack is five such bursts, 300 messages and 160 KiB,
    /// so a receiver that carries its count over still takes five of them with no time between
    /// them, as long as nothing was held up on the way. What they use of the slack is not there
    /// for a stall until the sender has sent that much less than its rates allow.
    Program {
        /// The engine's bytes.
        #[serde(with = "serde_bytes_vec")]
        payload: Vec<u8>,
    },
}

/// What peers send each other on the unreliable `pose` channel.
#[derive(Clone, Copy, PartialEq, Debug, Serialize, Deserialize)]
pub enum PeerDatagram {
    /// Where the sender's avatar is.
    ///
    /// Once a link is open and the sender has received a valid [`PeerReliable::Hello`], it sends
    /// its pose on that link repeatedly. If the node flagged the link [`PeerUpdate::send`], the
    /// interval follows `mv_interest::pose_interval_ms` for the distance to the receiver's last
    /// known position. Otherwise, and while the receiver's position is unknown, it is the slowest
    /// interval: that trickle is how the other side learns the distance.
    ///
    /// A sender may make one exception, for the host of a block it visits. If the receiver hosts
    /// a block the sender is a visitor of ([`NodeToClient::Visiting`], and the visit not ended
    /// since) and the sender's avatar is within 1 m of that block's box (3 m once it is), the
    /// interval is the fastest `mv_interest::pose_interval_ms` gives, whatever the flags say.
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
        /// Counts up by one for each pose the sender sends on this link, wrapping. A receiver
        /// drops a pose that is not newer than the last it kept (see [`sequence_newer`]).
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

#[cfg(test)]
mod tests {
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

    #[test]
    fn every_message_type_survives_encoding() {
        let root = RootKey::from_seed(&[1; 32]);
        let device = root.device(&[2; 32], u64::MAX);
        let other = DeviceKey::from_seed(&[3; 32]).public();
        let node = NodeId(Bytes32([9; 32]));
        let nonce = Bytes32([4; 32]);

        let auth = ClientToNode::Auth {
            version: PROTOCOL_VERSION,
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
    fn bounds_must_be_a_real_box_inside_one_cell_with_the_margin() {
        assert_eq!(bounds([2, 2], [60, 60]).check(), Ok(Cell { x: 0, z: 0 }));
        assert_eq!(bounds([-62, 66], [1, 1]).check(), Ok(Cell { x: -1, z: 1 }));
        assert_eq!(bounds([1, 2], [10, 10]).check(), Err(BoundsError::OutsideCell));
        assert_eq!(bounds([2, 2], [61, 10]).check(), Err(BoundsError::OutsideCell));
        assert_eq!(bounds([40, 40], [10, 30]).check(), Err(BoundsError::OutsideCell));
        assert_eq!(bounds([-3, 10], [1, 1]).check(), Ok(Cell { x: -1, z: 0 }));
        assert_eq!(bounds([-2, 10], [1, 1]).check(), Err(BoundsError::OutsideCell));
        assert_eq!(bounds([10, 10], [0, 5]).check(), Err(BoundsError::Empty));
        assert_eq!(BlockBounds { min: [10, 10], size: [5, 5], height: 0 }.check(), Err(BoundsError::Empty));
        assert_eq!(BlockBounds { min: [10, 10], size: [5, 5], height: 65 }.check(), Err(BoundsError::TooTall));
        assert_eq!(bounds([i32::MAX, i32::MIN], [u16::MAX, u16::MAX]).check(), Err(BoundsError::OutsideCell));
    }

    #[test]
    fn the_largest_block_is_a_cell_less_its_margins_and_one_metre_more_does_not_fit() {
        assert_eq!(BLOCK_MAX_SIDE_M, 60);
        let largest = BlockBounds {
            min: [BLOCK_MARGIN_M, BLOCK_MARGIN_M],
            size: [BLOCK_MAX_SIDE_M, BLOCK_MAX_SIDE_M],
            height: BLOCK_MAX_HEIGHT_M,
        };
        assert_eq!(largest.check(), Ok(Cell { x: 0, z: 0 }));
        for min in [[0, 2], [1, 2], [2, 2], [3, 2], [2, 1], [2, 3]] {
            let wider = BlockBounds { min, size: [BLOCK_MAX_SIDE_M + 1, BLOCK_MAX_SIDE_M], height: 1 };
            assert_eq!(wider.check(), Err(BoundsError::OutsideCell), "{min:?}");
            let deeper = BlockBounds { min, size: [BLOCK_MAX_SIDE_M, BLOCK_MAX_SIDE_M + 1], height: 1 };
            assert_eq!(deeper.check(), Err(BoundsError::OutsideCell), "{min:?}");
        }
    }

    #[test]
    fn a_scene_is_a_few_bytes_and_a_reliable_message_with_a_variant_nobody_knows_does_not_decode() {
        let scene = PeerReliable::Scene { manifest: Some(BlobRef { hash: [0xff; 32], len: u32::MAX }) };
        assert_eq!(scene.encode().len(), 1 + 1 + 32 + 5);
        assert_eq!(PeerReliable::Scene { manifest: None }.encode(), [1, 0]);
        assert_eq!(PeerReliable::decode(&[3, 0]), Err(DecodeError::Malformed));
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
        // What a sender may have saved up: 60 messages and 32 KiB.
        assert_eq!(u64::from(PROGRAM_MESSAGES_PER_S) * u64::from(PROGRAM_BURST_MS) / 1000, 60);
        assert_eq!(u64::from(PROGRAM_BYTES_PER_S) * u64::from(PROGRAM_BURST_MS) / 1000, 32 * 1024);
        // The largest payload can be sent at all: the bucket of bytes holds two of them.
        assert_eq!(
            2 * MAX_PROGRAM_PAYLOAD_LEN as u64,
            u64::from(PROGRAM_BYTES_PER_S) * u64::from(PROGRAM_BURST_MS) / 1000
        );
        // What a receiver allows beyond that: ten seconds of both rates.
        assert_eq!(u64::from(PROGRAM_MESSAGES_PER_S) * u64::from(PROGRAM_SLACK_MS) / 1000, 300);
        assert_eq!(u64::from(PROGRAM_BYTES_PER_S) * u64::from(PROGRAM_SLACK_MS) / 1000, 160 * 1024);
    }

    /// [`PeerReliable`] as a peer of protocol version 1 knows it.
    #[derive(Debug, PartialEq, Serialize, Deserialize)]
    enum PeerReliableV1 {
        Hello { cert: DeviceCert },
        Scene { manifest: Option<BlobRef> },
    }

    #[test]
    fn a_peer_of_version_1_reads_what_it_knows_and_cannot_decode_a_program() {
        assert_eq!(PROTOCOL_VERSION, 5);
        let older = |bytes: &[u8]| postcard::from_bytes::<PeerReliableV1>(bytes);
        let device = RootKey::from_seed(&[1; 32]).device(&[2; 32], u64::MAX);

        // What both versions know is the same bytes.
        let manifest = Some(BlobRef { hash: [7; 32], len: 99 });
        assert_eq!(older(&PeerReliable::Scene { manifest }.encode()), Ok(PeerReliableV1::Scene { manifest }));
        let hello = PeerReliable::Hello { cert: device.cert.clone() }.encode();
        assert_eq!(older(&hello), Ok(PeerReliableV1::Hello { cert: device.cert }));

        // The new variant is an index the older peer does not know, whatever it carries.
        for payload in [vec![], vec![0], vec![1; 40]] {
            assert!(older(&PeerReliable::Program { payload }.encode()).is_err());
        }
    }

    #[test]
    fn blocks_are_clear_when_the_gap_lies_between_them_on_either_axis() {
        let a = bounds([10, 10], [10, 10]);
        assert!(a.clear_of(&bounds([24, 10], [5, 5])));
        assert!(!a.clear_of(&bounds([23, 10], [5, 5])));
        assert!(a.clear_of(&bounds([10, 24], [5, 5])));
        assert!(a.clear_of(&bounds([2, 2], [4, 30])));
        assert!(!a.clear_of(&bounds([3, 2], [4, 30])));
        assert!(!a.clear_of(&bounds([12, 12], [2, 2])));
        assert!(!a.clear_of(&a));
        // Diagonal neighbours count as clear only once the gap is there along one axis.
        assert!(!a.clear_of(&bounds([23, 23], [5, 5])));
        assert!(a.clear_of(&bounds([23, 24], [5, 5])));
    }

    #[test]
    fn valid_blocks_in_different_cells_are_always_clear() {
        let edge = bounds([52, 2], [10, 60]);
        let across = bounds([66, 2], [10, 60]);
        assert!(edge.check().is_ok() && across.check().is_ok());
        assert!(edge.clear_of(&across));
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
    fn every_cell_has_one_owner_whatever_order_the_nodes_are_listed_in() {
        let nodes: Vec<NodeId> = (1..=4).map(|n| NodeId(Bytes32([n; 32]))).collect();
        let mut reversed = nodes.clone();
        reversed.reverse();
        let mut owned = std::collections::BTreeMap::new();
        for x in -8..8 {
            for z in -8..8 {
                let cell = Cell { x, z };
                let owner = cell_owner(cell, &nodes).unwrap();
                assert_eq!(cell_owner(cell, &reversed), Some(owner));
                *owned.entry(owner).or_insert(0) += 1;
                // Taking away a node that does not own the cell changes nothing for it.
                let without: Vec<NodeId> = nodes.iter().copied().filter(|n| *n != owner).collect();
                let next = cell_owner(cell, &without).unwrap();
                let rest: Vec<NodeId> = without.iter().copied().filter(|n| *n != next).collect();
                let mut back = rest.clone();
                back.push(owner);
                assert_eq!(cell_owner(cell, &back), Some(owner));
            }
        }
        assert_eq!(owned.len(), 4, "256 cells over 4 nodes leave none without a cell");
        assert!(owned.values().all(|&cells| cells > 30), "{owned:?}");
        assert_eq!(cell_owner(Cell { x: 0, z: 0 }, &[]), None);
        assert_eq!(cell_owner(Cell { x: 5, z: -5 }, &nodes[..1]), Some(nodes[0]));
    }

    #[test]
    fn fixed_nodes_and_a_fixed_cell_give_the_key_the_hash_and_the_owner_that_cell_owner_documents() {
        // The steps of `cell_owner` as its docs give them, written out the way another
        // implementation would write them.
        let key = blake3::derive_key("mv/cell-owner/v1", &[]);
        let hash = |name: u8, cell: Cell| {
            let mut input = vec![name; 32];
            input.extend_from_slice(&cell.x.to_le_bytes());
            input.extend_from_slice(&cell.z.to_le_bytes());
            blake3::keyed_hash(&key, &input)
        };
        let node = |name: u8| NodeId(Bytes32([name; 32]));
        let nodes: Vec<NodeId> = (1..=4).map(node).collect();

        // A negative coordinate, so that the sign and the byte order both show: -3 is written
        // fd ff ff ff and 7 is written 07 00 00 00.
        let cell = Cell { x: -3, z: 7 };
        assert_eq!(
            blake3::Hash::from_bytes(key).to_hex().as_str(),
            "e2803c2229bf1602175fd49cc0f12ad0d58fb7a294618a4b080d308b326804bc"
        );
        assert_eq!(hash(1, cell).to_hex().as_str(), "acd798bec349278ae94107df7918c1fef255ff85f9dbcf8794262207c5023958");
        assert_eq!(hash(2, cell).to_hex().as_str(), "daa6f3f409c21c7bcb40e3e025217b424e21a54121fcdefe3b11a04d2b8f418e");
        assert_eq!(cell_owner(cell, &nodes), Some(node(2)));

        // The steps above and `cell_owner` agree wherever they are compared, so the values above
        // are values of `cell_owner` itself and not only of this test.
        for x in -8..8 {
            for z in -8..8 {
                let cell = Cell { x, z };
                let highest = (1..=4).max_by_key(|name| *hash(*name, cell).as_bytes()).unwrap();
                assert_eq!(cell_owner(cell, &nodes), Some(node(highest)), "{cell:?}");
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
