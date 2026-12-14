//! The client as a state machine with no I/O.
//!
//! [`Client`] is the peer's side of the protocol in `mv-proto`, written "sans-IO" in the way of
//! str0m and quinn-proto: it owns no socket, thread, clock or random number. The caller feeds it
//! what happened (a node sent this, a link opened, the avatar moved) together with the current
//! time, and drains [`ClientOutput`]s that say what to send and which links to open or close.
//! The same code therefore runs over real WebSocket and WebRTC, inside a simulator, and in a
//! browser.
//!
//! # How to drive it
//!
//! 1. Call the method for each thing that happens. Every method takes `now_ms`, Unix time in
//!    milliseconds.
//! 2. After every call, drain [`Client::poll_output`] until it returns `None` and act on each
//!    output in order.
//! 3. Call [`Client::tick`] no later than [`Client::next_deadline_ms`]. Ask for the deadline again
//!    after every call, because any call can move it.
//!
//! # What it keeps
//!
//! * Per node connection ([`NodeSlot`]): where sign-in stands, the node's [`SessionParams`], when
//!   and where it last announced, and the peers that node currently lists. This follows the relay
//!   pool in rust-nostr (`nostr-sdk/src/pool` and `relay`): each relay keeps its own status and
//!   its own view, and the pool merges the views.
//! * Per introduced peer: the merged `receive` and `send` flags, where its link stands, the
//!   signalling counters for that pair, and once joined the pose cadence and the latest pose.
//!
//! * The bubbles each node currently lists, merged the same way, and the bubble the application
//!   wants to host with where its claim stands (see *Hosting* below).
//! * The bubbles it visits, is asking to visit or waits to ask for, and when hosting, its own
//!   visitors (see *Visiting* below).
//!
//! A peer is *introduced* while any signed-in node lists it, and forgotten completely when none
//! does, so memory is bounded by what the nodes currently list. The same goes for bubbles. The
//! one thing kept about a bubble that is no longer listed is when its host may next be asked for
//! a visit, and that is dropped when the time has passed.
//!
//! # Hosting
//!
//! [`Client::claim`] says which box the application wants as its bubble, and the client then keeps
//! that claim standing for as long as it can: it sends [`ClientToNode::Claim`] to the node that
//! arbitrates the box's cell, and sends it again every time it signs in to that node, because a
//! node forgets a claim with the session that made it. [`ClientEvent::BubbleLive`],
//! [`ClientEvent::BubbleRefused`] and [`ClientEvent::BubbleSuspended`] say how that goes. To know
//! which node arbitrates a cell the client needs the world's list of nodes
//! ([`Client::set_world`]); the nodes it happens to be connected to are not enough, since the one
//! it needs may be the one that is down.
//!
//! # Visiting
//!
//! The client visits the bubbles its avatar is near, without being asked: when the avatar comes
//! within [`ClientConfig::visit_enter_m`] of a bubble's box it sends [`ClientToNode::Visit`] to
//! the node that lists the bubble, and when it has gone [`ClientConfig::visit_leave_m`] away it
//! sends [`ClientToNode::Leave`]. [`ClientEvent::VisitStarted`], [`ClientEvent::VisitRefused`] and
//! [`ClientEvent::VisitOver`] say how each visit goes, and [`Client::visits`] where each stands.
//!
//! * **The link to the host.** While the client is a visitor the node keeps it and the host
//!   introduced, whether or not either was selected for the other (see [`PeerUpdate`] and
//!   [`ClientToNode::Visit`]). Where neither was, that is a [`PeerUpdate`] with both flags false:
//!   the peer counts as introduced like any other, its link is opened and kept, and poses go to
//!   it at the slowest interval.
//! * **Which bubbles.** Near more bubbles than [`ClientConfig::max_visits`], the client visits the
//!   nearest. When the nearest are chosen, a visit the client holds (asked for and not answered
//!   yet, or admitted) counts as `visit_leave_m - visit_enter_m` nearer than it is. Without that,
//!   an avatar that sways a step between two bubbles equally far away would leave one and ask
//!   for the other each time, and two hosts would lose and gain a visitor and a link each time.
//!   (`mv-interest` gives a member that is already selected the same kind of advantage.) A visit
//!   that was refused, or that waits to be asked for, has no advantage: a bubble that comes
//!   nearer than it takes its place. It has no handicap either. While it stays among the nearest
//!   it keeps its place, so a full bubble is asked again and again while one that is a little
//!   farther off and has room is not asked at all. Whether a bubble is in reach at all is
//!   decided by its real distance.
//! * **How often it asks.** The client sends at most one `Visit` for a host in
//!   [`ClientConfig::visit_retry_ms`], counted from the last it sent for that host, whatever
//!   happened in between: the bubble was unlisted and listed again, it moved away and back, the
//!   visit made way for a nearer one, the avatar left and came back, the node was lost. So a host
//!   that keeps giving up or moving its bubble cannot make everybody near it ask, leave and link
//!   again with every change. A host it has not asked in that time is asked at once.
//! * **How long it waits after a node said no.** The client waits `visit_retry_ms` likewise
//!   after every [`NodeToClient::VisitRefused`], also one that answers a visit it has left
//!   since, and after a node ends a visit. A node ends a visit with
//!   [`NodeToClient::VisitEnded`], which counts for a visit the client was admitted to on that
//!   node, and by no longer listing the bubble (see [`NodeToClient::Bubbles`]), which counts for
//!   a visit the client holds on that node. The two come in either order, and the wait counts
//!   from the first the client hears. Then the client asks again if the bubble is still listed
//!   and near. Meanwhile the visit is shown as [`VisitStatus::Refused`] or
//!   [`VisitStatus::Waiting`]. Any other `VisitEnded` starts no wait: a refusal answers a
//!   `Visit` the client sent that node, but nothing shows that such a `VisitEnded` is that
//!   node's to send.
//! * **Which node is asked:** the signed-in node on the lowest slot that lists the bubble, which
//!   is the one whose description of it is shown. With the world's list of nodes set, that is
//!   the one node that arbitrates the bubble's cell (see *Whose word about a bubble counts*
//!   below).
//! * **A visit ends with what it was asked of.** When the node a visit was asked of no longer
//!   lists the bubble, or is lost, the client is no longer a visitor
//!   ([`ClientEvent::VisitOver`]). If another node lists the bubble and it is still near, the
//!   client asks that node when it may ask again.
//! * **A node that answers out of turn.** An answer to a visit that was never asked for, or
//!   answers out of order, end the connection as a protocol error.
//! * **A node that does not answer.** The client leaves at most four times [`MAX_VISITS`] visits
//!   unanswered at one node, so that what it remembers of them is bounded. A visit beyond that
//!   waits and is asked for when an answer makes room. The connection is not ended: the count
//!   cannot tell a node that does not answer from one whose answers are on their way, which is
//!   all it takes when an avatar is moved from place to place within one round trip.
//!
//! A host learns who its visitors are from the node that holds its claim
//! ([`ClientEvent::VisitorJoined`], [`ClientEvent::VisitorLeft`], [`Client::visitors`]). As
//! [`NodeToClient::VisitorJoined`] rules, one that arrives while the node holds no claim for the
//! client is ignored: the node sent it before it heard the client's release, and the visit it
//! tells of ended with that release. One that arrives while the bubble already has as many
//! visitors as the cap the node holds for it ends the connection as a protocol error: the node
//! admits nobody beyond the cap (see [`ClientToNode::Visit`]), so it never has cause to send it.
//!
//! # Whose word about a bubble counts
//!
//! Only the node that arbitrates a cell decides the claims in it and tells peers of them (see
//! [`ClientToNode::Claim`] and [`NodeToClient::Bubbles`]). With the world's list of nodes set
//! ([`Client::set_world`]), the client holds every node to that: a [`Bubble`] listed by a node
//! that does not arbitrate the cell of its box does not count. The application is not told of
//! it, no visit is asked of that node for it, and whatever that node listed for the same host
//! before no longer stands either. Otherwise one node on a low slot could put its own
//! description over any bubble in the world and draw every visit to itself.
//!
//! The list may be set or changed while nodes are connected, and a node tells of a bubble once
//! and after that only of its changes. So the client remembers what each node lists, also where
//! that does not count, and goes by the list as it is now. When the list changes, a bubble whose
//! node no longer arbitrates its cell is gone and a visit asked of that node is left, and a
//! bubble whose node arbitrates its cell now is seen.
//!
//! With no list set the client cannot tell, and takes every bubble a node lists.
//!
//! A bubble is named by its host, so the client shows one bubble for a host. If several nodes
//! list one for the same host, it is shown as the node on the lowest slot describes it. With a
//! list set that happens only when a host holds a claim at more than one node, against the rule
//! on [`ClientToNode::Claim`].
//!
//! # Content
//!
//! What is in a bubble (see [`PeerReliable::Scene`] and [`mv_proto::PeerBlob`]) is the business
//! of a second state machine that the caller runs beside this one. This client fetches, checks,
//! serves and remembers none of it. It does four things for the machine that does, and the
//! caller carries them from one to the other:
//!
//! * **`Scene` passes through unread.** [`Client::send_scene`] sends one to a joined peer, and
//!   one that a joined peer sends comes out as [`ClientEvent::PeerScene`]. The client does not
//!   ask whether the sender hosts a bubble or whether the receiver visits it, checks nothing
//!   about the manifest named, and keeps no scene: the rules on [`PeerReliable::Scene`] are the
//!   content machine's to follow.
//! * **The `blob` channel does not pass through at all.** The caller carries its messages
//!   between the transport and the content machine. What arrives on it before the peer's valid
//!   `Hello` is ignored like everything else from that peer (see [`mv_proto::PeerBlob`]), so
//!   the caller asks [`Client::is_joined`] and drops what comes from a peer that is not.
//! * **It says who is who.** A host serves a peer while the peer is joined and a visitor of its
//!   bubble, and a visitor acts on a scene while its sender is joined and the client is a
//!   visitor of its bubble. One of each pair comes over the link and the other from a node, in
//!   either order, and either can end and begin again while the other stands. The events tell
//!   each change as it happens: [`ClientEvent::PeerJoined`] and [`ClientEvent::PeerLeft`],
//!   [`ClientEvent::VisitorJoined`] and [`ClientEvent::VisitorLeft`],
//!   [`ClientEvent::VisitStarted`] and [`ClientEvent::VisitOver`]. [`Client::is_joined`],
//!   [`Client::is_visitor`] and [`Client::is_visiting`] say how the other half stands at that
//!   moment, so the caller need keep no record of its own. One call to the client changes each
//!   of the three at most once for one peer, so what they say after the call agrees with the
//!   events the call produced.
//! * **It closes a link for it.** [`Client::close_peer`] is for a peer the content machine
//!   caught breaking the rules of the `blob` channel. The link is closed and tried again later,
//!   as it is for a peer that sent something undecodable.
//!
//! # What the link transport must do
//!
//! The transport is whatever opens links (WebRTC in production). The client tells it
//! [`ClientOutput::OpenLink`], [`ClientOutput::CloseLink`] and [`ClientOutput::Signal`], and the
//! transport reports back through the `link_*` methods. Three rules keep the two in step, because
//! link events carry no attempt number:
//!
//! * After `CloseLink { peer }` the transport reports nothing more for that link. If it does
//!   confirm with [`Client::link_closed`], it must do so before the next `OpenLink` for that peer;
//!   the client ignores a close for a link it is not holding.
//! * A link opened with `initiator: false` stays ready to take an offer for as long as it is open.
//! * A [`ClientOutput::Signal`] is always genuine and never a repeat, but it may belong to an
//!   earlier attempt at the link (a late candidate, say). The transport ignores what it cannot use.
//!
//! # Choices the protocol docs leave open
//!
//! * **When things are sent.** Work that an input makes due is done in that input's method, not
//!   held for the next `tick`: the announce after `Welcome`, the first pose after a join, a pose
//!   that became overdue because the pair moved to a faster tier. `tick` does what only the
//!   passing of time makes due.
//! * **Retrying links.** A failed link is reopened after [`ClientConfig::link_retry_ms`], with
//!   one exception: when the peer that makes the offer signals while this side is still waiting,
//!   this side reopens at once to take the offer. Otherwise two sides that noticed the failure at
//!   different moments could miss each other's attempts for ever. For the same reason a signal
//!   from the peer that makes the offer, arriving before the link has opened, gives this side's
//!   attempt its whole timeout again: both sides wait equally long between attempts, so an offer
//!   that came too late in this side's attempt to finish would come as late in every attempt.
//! * **Forgetting.** When a peer is no longer introduced, both signalling counters for it are
//!   dropped. The counter this client sends stays rising anyway (see [`Signal::counter`]): it
//!   follows the clock, and never restarts below a counter already sent to a forgotten peer. A
//!   signal the peer sent before it was forgotten could be replayed by a node after it is
//!   introduced again. The payload is still one the peer signed itself, so this gains nothing
//!   unless the replayer also holds the secret keys of that old link.
//! * **A [`PeerReliable::Scene`] counts from a joined peer only.** The protocol has a peer ignore
//!   what comes before a valid `Hello`. The client also drops a `Scene` that comes after the
//!   peer's `Hello` and before the transport has said the link is open, instead of holding it
//!   for the join. A peer that keeps the rule on `Scene` sends none that early: it waits for
//!   this client's `Hello`, which goes out when the link opens.
//! * **A peer in both lists of one [`NodeToClient::Peers`]** ends up gone, and so does a bubble in
//!   both lists of one [`NodeToClient::Bubbles`].
//! * **A bubble a node should not have listed** (its bounds fail [`BubbleBounds::check`], its host
//!   is this client, or the node does not arbitrate its cell) is not shown, and neither is
//!   whatever that node listed for the same host before: an update replaces what was told
//!   before. Only the last of the three is remembered, in case the world's list changes.
//! * **An answer to a claim that was never sent**, or answers out of order, end the connection as
//!   a protocol error.
//! * **A claim that is refused** leaves the application hosting what the node still holds for it:
//!   the bubble as it was before a change that failed, or nothing.
//! * **A change of the claim that is unanswered when its node is lost** is what the client claims
//!   again when it is signed in to that node again, not the bubble as it was.

use std::collections::{BTreeMap, BTreeSet, VecDeque};

use mv_interest::{POSE_INTERVAL_SLOWEST_MS, pose_interval_ms};
use mv_proto::mv_identity::{DeviceIdentity, IdentityId};
use mv_proto::{
    BlobRef, Bubble, BubbleBounds, ByeReason, ClaimRefusal, ClientToNode, DOMAIN_NODE_AUTH, DOMAIN_SIGNAL,
    MAX_SIGNAL_PAYLOAD_LEN, MAX_VISITS, NodeId, NodeToClient, PROTOCOL_VERSION, PeerDatagram, PeerKey, PeerReliable,
    PeerUpdate, Pose, RejectReason, SessionParams, Signal, Vec3, VisitRefusal, auth_message, cell_owner, is_initiator,
    sequence_newer, signal_message,
};

#[cfg(test)]
mod tests;

/// Which of the caller's node connections. A client may be connected to several nodes at once.
///
/// The caller picks the numbers. A slot names one connection at a time: after the connection
/// ends the caller may reuse the slot for a new one.
#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Debug)]
pub struct NodeSlot(pub u16);

/// The client's own timing choices. Everything else is set by the protocol or by each node's
/// [`SessionParams`].
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct ClientConfig {
    /// How long a link may take, counted from [`ClientOutput::OpenLink`], to open and deliver a
    /// valid [`PeerReliable::Hello`]. After that the client gives the attempt up. On the side that
    /// takes the offer, the time to open is counted again from each signal the offering side
    /// sends before the link has opened. A value of 0 is treated as 1.
    pub link_timeout_ms: u32,
    /// How long to wait after a link fails before opening it again, if the peer is still
    /// introduced. A value of 0 is treated as 1.
    pub link_retry_ms: u32,
    /// How far, in metres, the avatar must be from where it last announced to a node before the
    /// client sends that node a [`ClientToNode::Announce`] ahead of the heartbeat.
    pub announce_epsilon: f32,
    /// How near a bubble's box the avatar must come, in metres over the ground, for the client to
    /// ask to visit it. Default 8.
    pub visit_enter_m: f32,
    /// How far from the box of a bubble it visits, or is asking to visit, the avatar must go for
    /// the client to leave it. Larger than `visit_enter_m`, so that an avatar walking along the
    /// line does not come and go; a smaller value is treated as `visit_enter_m`. The difference
    /// between the two is also how much nearer a visit the client holds counts than it is when
    /// the nearest bubbles are chosen (see the crate docs under *Visiting*). Default 12.
    pub visit_leave_m: f32,
    /// The most bubbles the client visits at once: the nearest ones. Never more than
    /// [`MAX_VISITS`], and with 0 the client visits nothing. Default 4.
    pub max_visits: usize,
    /// The least time between two [`ClientToNode::Visit`] the client sends for one host, and how
    /// long after a visit is refused, or ended by the node, the client asks again if the avatar
    /// is still near. A value of 0 is treated as 1. Default 5 000.
    pub visit_retry_ms: u32,
}

impl Default for ClientConfig {
    fn default() -> Self {
        Self {
            link_timeout_ms: 15_000,
            link_retry_ms: 2_000,
            announce_epsilon: 0.05,
            visit_enter_m: 8.0,
            visit_leave_m: 12.0,
            max_visits: 4,
            visit_retry_ms: 5_000,
        }
    }
}

/// One thing the caller must do. Outputs come out of [`Client::poll_output`] in the order the
/// client produced them, and the caller acts on them in that order.
#[derive(Clone, Debug, PartialEq)]
pub enum ClientOutput {
    /// Send this message to this node.
    SendNode {
        /// The connection to send it on.
        node: NodeSlot,
        /// The message.
        message: ClientToNode,
    },
    /// Drop the connection to this node (it rejected us, said Bye, or broke the protocol). The
    /// caller decides whether to reconnect.
    DisconnectNode {
        /// The connection to drop.
        node: NodeSlot,
    },
    /// Ask the link transport to open a link to `peer`. `initiator` says which side makes the
    /// offer (see [`PeerUpdate`] and [`is_initiator`]).
    OpenLink {
        /// The peer to link to.
        peer: PeerKey,
        /// Whether this side makes the offer.
        initiator: bool,
    },
    /// Ask the link transport to close the link to `peer` (also valid while it is still
    /// opening).
    CloseLink {
        /// The peer whose link to close.
        peer: PeerKey,
    },
    /// Hand this verified signalling payload from `peer` to the link transport. It passed
    /// [`Signal::verify`] and the counter rule on [`Signal::counter`].
    Signal {
        /// The peer that signed it.
        peer: PeerKey,
        /// The transport's payload.
        payload: Vec<u8>,
    },
    /// Send on the link's reliable channel.
    SendReliable {
        /// The peer whose link to send on.
        peer: PeerKey,
        /// The message.
        message: PeerReliable,
    },
    /// Send on the link's unreliable channel.
    SendDatagram {
        /// The peer whose link to send on.
        peer: PeerKey,
        /// The message.
        message: PeerDatagram,
    },
    /// Something the application should know.
    Event(ClientEvent),
}

/// Something the application should know.
#[derive(Clone, Debug, PartialEq)]
pub enum ClientEvent {
    /// Signed in to a node (it sent [`NodeToClient::Welcome`]).
    NodeReady {
        /// The connection that is now signed in.
        node: NodeSlot,
    },
    /// A node connection ended.
    NodeLost {
        /// The connection that ended.
        node: NodeSlot,
        /// Why.
        reason: NodeLostReason,
    },
    /// A link to `peer` is open and its certificate proved `identity`.
    PeerJoined {
        /// The peer.
        peer: PeerKey,
        /// The identity its [`PeerReliable::Hello`] certificate proved.
        identity: IdentityId,
    },
    /// A newer pose from a joined peer.
    PeerPose {
        /// The peer.
        peer: PeerKey,
        /// Its pose.
        pose: Pose,
        /// The peer's clock when it was in that pose ([`PeerDatagram::Pose::time_ms`]).
        time_ms: u64,
        /// The interval the peer is sending its poses at ([`PeerDatagram::Pose::interval_ms`]).
        interval_ms: u16,
    },
    /// A joined peer sent [`PeerReliable::Scene`]: what it says is in its bubble. The client
    /// passes it on unread and keeps nothing of it (see the crate docs under *Content*). It is
    /// reported for any joined peer, whether or not the client is a visitor of a bubble that
    /// peer hosts, and as often as the peer sends it. Emitted only between `PeerJoined` and
    /// `PeerLeft` for the same peer.
    PeerScene {
        /// The peer.
        peer: PeerKey,
        /// The manifest of its bubble's content as the peer named it, or `None` if it says the
        /// bubble has none. Nothing about it is checked.
        manifest: Option<BlobRef>,
    },
    /// A joined peer is gone (link closed, or no longer introduced). Emitted only after
    /// `PeerJoined`, exactly once per join.
    PeerLeft {
        /// The peer.
        peer: PeerKey,
    },
    /// A node listed a bubble that is new, or that changed. See [`Bubble`].
    BubbleSeen {
        /// The bubble as it is now.
        bubble: Bubble,
    },
    /// A bubble is no longer listed by any node: it is gone, or too far away to be told of.
    /// Emitted only after `BubbleSeen` for the same host.
    BubbleGone {
        /// The bubble's host.
        host: PeerKey,
    },
    /// The node granted the claim [`Client::claim`] asked for: the bubble is live with these
    /// bounds. Emitted again each time the claim is won back after
    /// [`ClientEvent::BubbleSuspended`].
    BubbleLive {
        /// The bounds now held.
        bounds: BubbleBounds,
    },
    /// The claim [`Client::claim`] asked for does not stand, and the client has stopped asking.
    /// [`Client::hosting`] then shows the bubble as it was if a node still holds it, else
    /// nothing. A node holds it no longer if its connection was lost since
    /// ([`ClientEvent::BubbleSuspended`]): a node forgets a claim with the session that made it.
    BubbleRefused {
        /// The bounds that were refused.
        bounds: BubbleBounds,
        /// Why. [`ClaimRefusal::OutOfBounds`] and [`ClaimRefusal::NotOwner`] may come from the
        /// client itself, without a node being asked.
        reason: ClaimRefusal,
    },
    /// The live bubble's claim is lost because the connection to the node that held it ended. The
    /// client claims again when it is signed in to that node again.
    ///
    /// Emitted whenever that node held a claim for the client, also while a change to it was
    /// unanswered. The bubble as it was is lost then too, and what the client claims again is the
    /// change.
    BubbleSuspended,
    /// A node admitted the client to the bubble `host` hosts: it is a visitor now.
    VisitStarted {
        /// The bubble's host.
        host: PeerKey,
    },
    /// A node refused the client's visit to the bubble `host` hosts. The client asks again later
    /// while the avatar stays near, and reports again only if the reason changes or
    /// [`ClientEvent::VisitOver`] was reported in between.
    VisitRefused {
        /// The bubble's host.
        host: PeerKey,
        /// Why.
        reason: VisitRefusal,
    },
    /// The client is no longer a visitor of the bubble `host` hosts, or has given up a visit
    /// that was refused: the avatar went away, the bubble is gone or made way for a nearer one,
    /// or the node ended the visit or was lost. The client may ask again later while the avatar
    /// stays near: [`Client::visits`] then lists the bubble as [`VisitStatus::Waiting`]. Emitted
    /// only after `VisitStarted` or `VisitRefused` for the same host, and once for each run of
    /// them.
    VisitOver {
        /// The bubble's host.
        host: PeerKey,
    },
    /// The bubble this client hosts has a new visitor.
    VisitorJoined {
        /// The visitor.
        peer: PeerKey,
    },
    /// A visitor of the bubble this client hosts is one no longer: it left, or the claim it was
    /// visiting is released or lost. Emitted only after `VisitorJoined` for the same peer.
    VisitorLeft {
        /// The peer that was a visitor.
        peer: PeerKey,
    },
}

/// Why a node connection ended.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum NodeLostReason {
    /// The caller reported the connection closed ([`Client::node_disconnected`]), or opened a new
    /// connection on the same slot.
    Disconnected,
    /// The node sent [`NodeToClient::Reject`].
    Rejected(RejectReason),
    /// The node sent [`NodeToClient::Bye`].
    Bye(ByeReason),
    /// The node sent something the protocol does not allow at that point, or something the caller
    /// could not decode.
    ProtocolError,
}

/// A read-only view of one introduced peer.
#[derive(Clone, Debug, PartialEq)]
pub struct PeerView {
    /// The peer.
    pub peer: PeerKey,
    /// The identity it acts for: `Some` once its [`PeerReliable::Hello`] certificate has proven
    /// it on the current link. The node's hint in [`PeerUpdate::identity`] is never shown.
    pub identity: Option<IdentityId>,
    /// Whether the link is open and a valid `Hello` has arrived.
    pub joined: bool,
    /// [`PeerUpdate::receive`], true if any signed-in node says so.
    pub receive: bool,
    /// [`PeerUpdate::send`], true if any signed-in node says so.
    pub send: bool,
    /// The newest pose received on the current link.
    pub pose: Option<Pose>,
}

/// The bubble the application wants to host, and whether it has it. See [`Client::hosting`].
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Hosting {
    /// The box.
    pub bounds: BubbleBounds,
    /// The most visitors the host will serve at once.
    pub max_visitors: u16,
    /// Whether a node holds exactly this claim for the client now. While false the client is
    /// waiting: for the node that arbitrates the box to be reachable, or for its answer.
    pub live: bool,
}

/// A bubble the client visits, is asking to visit, or waits to ask for. See [`Client::visits`].
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct VisitView {
    /// The bubble's host.
    pub host: PeerKey,
    /// Where the visit stands.
    pub status: VisitStatus,
}

/// Where a visit stands.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum VisitStatus {
    /// The client has asked and the node has not answered yet: a [`ClientToNode::Visit`] is on
    /// the wire.
    Asking,
    /// The client is a visitor.
    Visiting,
    /// The node refused, and the client is waiting to ask again or has just done so. It stays
    /// until the node admits the client or [`ClientEvent::VisitOver`] is reported.
    Refused(VisitRefusal),
    /// Nothing is asked now, and the client asks again by itself: the node ended the visit or
    /// was lost, or the client asked this host too recently (see the crate docs under
    /// *Visiting*).
    Waiting,
}

/// The peer's side of the protocol as a state machine. See the crate docs for how to drive it.
pub struct Client {
    /// Durations from [`ClientConfig`], with zeros raised to one millisecond.
    timing: Timing,
    /// This device's key and certificate.
    identity: DeviceIdentity,
    /// This device's public key: the client's own [`PeerKey`].
    key: PeerKey,
    /// The local avatar's latest pose, once [`Client::set_pose`] has been called.
    pose: Option<Pose>,
    /// When that pose was set.
    pose_at_ms: u64,
    /// Every node connection the caller has reported and that has not ended.
    nodes: BTreeMap<NodeSlot, Node>,
    /// Every introduced peer: the union of what the signed-in nodes list.
    peers: BTreeMap<PeerKey, Peer>,
    /// The world's list of nodes, from [`Client::set_world`].
    world: Vec<NodeId>,
    /// The bubble the application wants to host.
    wanted: Option<Wanted>,
    /// Every bubble the application has been told of ([`ClientEvent::BubbleSeen`]): the union of
    /// what the signed-in nodes list.
    bubbles: BTreeMap<PeerKey, Bubble>,
    /// Every bubble the client visits, is asking to visit or waits to ask for, by host.
    visits: BTreeMap<PeerKey, Visit>,
    /// The earliest time the client sends its next [`ClientToNode::Visit`] for a host:
    /// [`ClientConfig::visit_retry_ms`] after the last it sent, or after the node last refused or
    /// ended a visit to that host. A host that is not here may be asked at once. [`Client::tick`]
    /// drops every time that has passed, so this holds no more hosts than were asked lately.
    ask_at_ms: BTreeMap<PeerKey, u64>,
    /// The highest [`Signal::counter`] sent to any peer that has since been forgotten. A peer that
    /// is introduced again starts above it, so its counters keep rising although the per-peer
    /// record was dropped.
    signal_floor: Option<u64>,
    /// Outputs not yet taken by [`Client::poll_output`].
    outputs: VecDeque<ClientOutput>,
}

/// [`ClientConfig`] in the form the state machine uses.
#[derive(Clone, Copy)]
struct Timing {
    link_timeout_ms: u64,
    link_retry_ms: u64,
    announce_epsilon: f32,
    visit_enter_m: f32,
    visit_leave_m: f32,
    max_visits: usize,
    visit_retry_ms: u64,
}

/// One node connection.
struct Node {
    /// Where the fixed opening exchange on [`NodeToClient`] stands.
    stage: Stage,
    /// The node the caller meant to reach. A [`NodeToClient::Challenge`] naming another ends the
    /// connection.
    id: NodeId,
    /// When and where the client last sent this node a [`ClientToNode::Announce`].
    announced: Option<Announced>,
    /// The peers this node currently lists, from its [`NodeToClient::Peers`] messages.
    introductions: BTreeMap<PeerKey, Flags>,
    /// The bubbles this node currently lists, from its [`NodeToClient::Bubbles`] messages. Those
    /// in cells the node does not arbitrate are kept too, because the world's list of nodes may
    /// change and the node tells of a bubble only once. Whether one counts is asked of
    /// [`Node::listed`].
    bubbles: BTreeMap<PeerKey, Bubble>,
    /// Every [`ClientToNode::Claim`] sent on this connection and not answered yet, oldest first.
    /// The node answers them in this order.
    asked: VecDeque<Asked>,
    /// The claim this node holds for the client: the last it granted on this connection, unless
    /// released since.
    held: Option<Claim>,
    /// Every [`ClientToNode::Visit`] sent on this connection and not answered yet, oldest first.
    /// The node answers them in this order.
    visits_asked: VecDeque<AskedVisit>,
    /// The visitors of the bubble this node holds the claim for, from its
    /// [`NodeToClient::VisitorJoined`] and [`NodeToClient::VisitorLeft`] messages.
    visitors: BTreeSet<PeerKey>,
}

/// A visit that was asked of a node and has not been answered.
#[derive(Clone, Copy)]
struct AskedVisit {
    host: PeerKey,
    /// A [`ClientToNode::Leave`] was sent after it, so the node will have ended the visit again
    /// by the time its answer arrives, if it was granted at all.
    left: bool,
}

/// One bubble the client visits, is asking to visit or waits to ask for.
#[derive(Clone, Copy)]
struct Visit {
    /// Where it stands.
    state: VisitState,
    /// The reason of the last refusal the application was told of, while that is the last thing
    /// it was told.
    refused: Option<VisitRefusal>,
}

/// Where a visit stands.
#[derive(Clone, Copy, PartialEq, Eq)]
enum VisitState {
    /// [`ClientToNode::Visit`] is sent on this connection and not answered.
    Asked(NodeSlot),
    /// The node on this connection answered [`NodeToClient::Visiting`].
    In(NodeSlot),
    /// Nothing is asked. The client asks when `Client::ask_at_ms` allows it for this host.
    Waiting,
}

impl VisitState {
    /// The connection the client holds this visit on: the one it asked, while the visit is asked
    /// for or admitted.
    fn node(self) -> Option<NodeSlot> {
        match self {
            Self::Asked(slot) | Self::In(slot) => Some(slot),
            Self::Waiting => None,
        }
    }
}

/// The most [`ClientToNode::Visit`] the client leaves unanswered at one node, which bounds what
/// it remembers of them. A node answers each at once (see [`ClientToNode::Visit`]), so this many
/// are unanswered when the node has stopped answering, or when an avatar was moved within reach
/// of this many bubbles within one round trip. The count cannot tell the two apart, so the
/// client only holds further visits back until an answer makes room.
const MAX_VISITS_UNANSWERED: usize = 4 * MAX_VISITS;

/// A box and a visitor cap: what a [`ClientToNode::Claim`] carries.
#[derive(Clone, Copy, PartialEq, Eq)]
struct Claim {
    bounds: BubbleBounds,
    max_visitors: u16,
}

/// The bubble the application wants to host.
#[derive(Clone, Copy)]
struct Wanted {
    claim: Claim,
    /// The node that arbitrates the claim's cell.
    owner: NodeId,
}

/// A claim that was sent to a node and has not been answered.
#[derive(Clone, Copy)]
struct Asked {
    claim: Claim,
    /// A [`ClientToNode::Release`] was sent after it, so the node will have dropped it again by
    /// the time its answer arrives, if it was granted at all.
    released: bool,
}

/// Where sign-in to a node stands.
#[derive(Clone, Copy)]
enum Stage {
    /// Connected; the node has not sent its `Challenge` yet.
    AwaitingChallenge,
    /// `Auth` sent; the node has not answered `Welcome` or `Reject` yet.
    AwaitingWelcome,
    /// Signed in, under these rules.
    Ready(SessionParams),
}

/// The last announce sent to one node.
#[derive(Clone, Copy)]
struct Announced {
    at_ms: u64,
    position: Vec3,
}

/// One node's [`PeerUpdate::receive`] and [`PeerUpdate::send`] for one peer.
#[derive(Clone, Copy, PartialEq, Eq)]
struct Flags {
    receive: bool,
    send: bool,
}

/// One introduced peer.
struct Peer {
    /// The flags, each true if any signed-in node says so.
    flags: Flags,
    /// Where the link stands.
    link: Link,
    /// The last [`Signal::counter`] sent to this peer.
    signal_sent: Option<u64>,
    /// The last [`Signal::counter`] accepted from this peer.
    signal_accepted: Option<u64>,
}

/// Where the link to one peer stands.
enum Link {
    /// `OpenLink` is out and the peer is not joined yet.
    Connecting {
        /// When to give the attempt up.
        deadline_ms: u64,
        /// The transport said the link is open, and our `Hello` is sent.
        opened: bool,
        /// The identity a valid `Hello` from the peer proved.
        proven: Option<IdentityId>,
    },
    /// The link is open and a valid `Hello` has arrived.
    Joined(Joined),
    /// The last attempt failed and the transport holds no link. Open again at `retry_at_ms`.
    Backoff { retry_at_ms: u64 },
}

/// What the client keeps for a joined peer. All of it belongs to the current link and is dropped
/// with it.
struct Joined {
    /// The identity the peer's certificate proved.
    identity: IdentityId,
    /// When the peer joined: the first pose is due then.
    since_ms: u64,
    /// The [`PeerDatagram::Pose`] sequence number the next pose sent on this link will carry.
    next_sequence: u16,
    /// When the last pose was sent on this link. `None` means one is due at once: none has been sent
    /// yet, or the interval has changed since.
    sent_at_ms: Option<u64>,
    /// The interval between poses in use for this pair, which is also the `previous` passed to
    /// `mv_interest::pose_interval_ms` for hysteresis.
    interval_ms: u32,
    /// The newest pose received on this link and its sequence number.
    received: Option<(u16, Pose)>,
}

impl Client {
    /// A client for this device, connected to nothing.
    pub fn new(config: ClientConfig, identity: DeviceIdentity) -> Self {
        let key = identity.key.public();
        Self {
            timing: Timing {
                link_timeout_ms: u64::from(config.link_timeout_ms).max(1),
                link_retry_ms: u64::from(config.link_retry_ms).max(1),
                announce_epsilon: config.announce_epsilon,
                visit_enter_m: config.visit_enter_m,
                visit_leave_m: config.visit_leave_m.max(config.visit_enter_m),
                max_visits: config.max_visits.min(MAX_VISITS),
                visit_retry_ms: u64::from(config.visit_retry_ms).max(1),
            },
            identity,
            key,
            pose: None,
            pose_at_ms: 0,
            nodes: BTreeMap::new(),
            peers: BTreeMap::new(),
            world: Vec::new(),
            wanted: None,
            bubbles: BTreeMap::new(),
            visits: BTreeMap::new(),
            ask_at_ms: BTreeMap::new(),
            signal_floor: None,
            outputs: VecDeque::new(),
        }
    }

    /// This client's name: its device public key.
    pub fn key(&self) -> PeerKey {
        self.key
    }

    /// The identity this device acts for.
    pub fn id(&self) -> IdentityId {
        self.identity.id()
    }

    // --- node connections ---

    /// The caller opened a connection to the node it knows as `expected`. The client now waits for
    /// the node's [`NodeToClient::Challenge`], and signs in only if the challenge carries that
    /// name: a challenge naming any other node ends the connection as
    /// [`NodeLostReason::ProtocolError`].
    ///
    /// If the slot already holds a connection that got past waiting for its challenge, that
    /// connection is taken to have ended ([`NodeLostReason::Disconnected`]) and this is a new one.
    pub fn node_connected(&mut self, node: NodeSlot, expected: NodeId, now_ms: u64) {
        match self.nodes.get(&node).map(|state| state.stage) {
            Some(Stage::AwaitingChallenge) => return,
            Some(_) => self.lose_node(node, NodeLostReason::Disconnected, false, now_ms),
            None => {}
        }
        self.nodes.insert(
            node,
            Node {
                stage: Stage::AwaitingChallenge,
                id: expected,
                announced: None,
                introductions: BTreeMap::new(),
                bubbles: BTreeMap::new(),
                asked: VecDeque::new(),
                held: None,
                visits_asked: VecDeque::new(),
                visitors: BTreeSet::new(),
            },
        );
    }

    /// A node sent a message.
    ///
    /// Follows the exchange fixed on [`NodeToClient`]: `Challenge`, then `Welcome` or `Reject`,
    /// then everything else. `Reject` and `Bye` end the connection at any point with their
    /// own reason; any other message out of that order ends it as
    /// [`NodeLostReason::ProtocolError`]. Messages on a slot that holds no connection are ignored.
    pub fn node_received(&mut self, node: NodeSlot, message: NodeToClient, now_ms: u64) {
        let Some(state) = self.nodes.get_mut(&node) else { return };
        match (message, state.stage) {
            (NodeToClient::Reject(reason), _) => self.lose_node(node, NodeLostReason::Rejected(reason), true, now_ms),
            (NodeToClient::Bye(reason), _) => self.lose_node(node, NodeLostReason::Bye(reason), true, now_ms),
            (NodeToClient::Challenge { node: id, .. }, Stage::AwaitingChallenge) if id != state.id => {
                self.lose_node(node, NodeLostReason::ProtocolError, true, now_ms)
            }
            (NodeToClient::Challenge { node: id, nonce }, Stage::AwaitingChallenge) => {
                state.stage = Stage::AwaitingWelcome;
                let signature = self.identity.key.sign(DOMAIN_NODE_AUTH, &auth_message(&id, &nonce));
                let message =
                    ClientToNode::Auth { version: PROTOCOL_VERSION, cert: self.identity.cert.clone(), signature };
                self.outputs.push_back(ClientOutput::SendNode { node, message });
            }
            (NodeToClient::Welcome(params), Stage::AwaitingWelcome) => {
                state.stage = Stage::Ready(params);
                self.outputs.push_back(ClientOutput::Event(ClientEvent::NodeReady { node }));
                state.service_announce(node, self.pose.as_ref(), &self.timing, now_ms, &mut self.outputs);
                // A node holds a claim only for the session that made it, so on a new session the
                // claim is made again.
                if let Some(wanted) = self.wanted
                    && wanted.owner == state.id
                {
                    state.ask(node, wanted.claim, &mut self.outputs);
                }
            }
            (NodeToClient::Peers { updates, gone }, Stage::Ready(_)) => {
                self.apply_peers(node, updates, gone, now_ms);
            }
            (NodeToClient::Signal { from, signal }, Stage::Ready(_)) => self.accept_signal(from, signal, now_ms),
            (NodeToClient::Bubbles { updates, gone }, Stage::Ready(_)) => {
                self.apply_bubbles(node, updates, gone);
                self.service_visits(now_ms);
            }
            (NodeToClient::Visiting { host }, Stage::Ready(_)) => self.visit_answered(node, host, None, now_ms),
            (NodeToClient::VisitRefused { host, reason }, Stage::Ready(_)) => {
                self.visit_answered(node, host, Some(reason), now_ms);
            }
            (NodeToClient::VisitEnded { host }, Stage::Ready(_)) => self.visit_ended(node, host, now_ms),
            (NodeToClient::VisitorJoined { peer }, Stage::Ready(_)) => {
                // See the crate docs under *Visiting*: one that arrives while the node holds no
                // claim is ignored, and one for a bubble that has its cap of visitors already is
                // a protocol error.
                let Some(held) = state.held else { return };
                if state.visitors.len() >= usize::from(held.max_visitors) {
                    return self.lose_node(node, NodeLostReason::ProtocolError, true, now_ms);
                }
                if state.visitors.insert(peer) {
                    self.outputs.push_back(ClientOutput::Event(ClientEvent::VisitorJoined { peer }));
                }
            }
            (NodeToClient::VisitorLeft { peer }, Stage::Ready(_)) => {
                if state.visitors.remove(&peer) {
                    self.outputs.push_back(ClientOutput::Event(ClientEvent::VisitorLeft { peer }));
                }
            }
            (NodeToClient::Claimed { bounds }, Stage::Ready(_)) => self.claim_answered(node, bounds, None, now_ms),
            (NodeToClient::ClaimRefused { bounds, reason }, Stage::Ready(_)) => {
                self.claim_answered(node, bounds, Some(reason), now_ms);
            }
            (
                NodeToClient::Challenge { .. }
                | NodeToClient::Welcome(_)
                | NodeToClient::Peers { .. }
                | NodeToClient::Signal { .. }
                | NodeToClient::Bubbles { .. }
                | NodeToClient::Claimed { .. }
                | NodeToClient::ClaimRefused { .. }
                | NodeToClient::Visiting { .. }
                | NodeToClient::VisitRefused { .. }
                | NodeToClient::VisitEnded { .. }
                | NodeToClient::VisitorJoined { .. }
                | NodeToClient::VisitorLeft { .. },
                _,
            ) => self.lose_node(node, NodeLostReason::ProtocolError, true, now_ms),
        }
    }

    /// The caller could not decode what the node sent. The connection ends as
    /// [`NodeLostReason::ProtocolError`].
    pub fn node_protocol_error(&mut self, node: NodeSlot, now_ms: u64) {
        self.lose_node(node, NodeLostReason::ProtocolError, true, now_ms);
    }

    /// The connection to a node closed. Its introductions are dropped; peers no other node lists
    /// are gone.
    pub fn node_disconnected(&mut self, node: NodeSlot, now_ms: u64) {
        self.lose_node(node, NodeLostReason::Disconnected, false, now_ms);
    }

    // --- peer links ---

    /// The transport produced a signalling payload that must reach `peer`.
    ///
    /// The client wraps it in a [`Signal`], signed and numbered as that type's docs say, and sends
    /// it through the signed-in node with the lowest slot that lists the peer. A payload for a
    /// peer that is not introduced, for a link the client is not holding, or longer than
    /// [`MAX_SIGNAL_PAYLOAD_LEN`] (which the node would drop) is dropped.
    pub fn link_signal(&mut self, peer: PeerKey, payload: Vec<u8>, now_ms: u64) {
        if payload.len() > MAX_SIGNAL_PAYLOAD_LEN {
            return;
        }
        let Some(entry) = self.peers.get_mut(&peer) else { return };
        if matches!(entry.link, Link::Backoff { .. }) {
            return;
        }
        let Some(node) =
            self.nodes.iter().find(|(_, state)| state.introductions.contains_key(&peer)).map(|(slot, _)| *slot)
        else {
            return;
        };
        let counter = match entry.signal_sent {
            Some(last) => now_ms.max(last.saturating_add(1)),
            None => now_ms,
        };
        entry.signal_sent = Some(counter);
        let signature = self.identity.key.sign(DOMAIN_SIGNAL, &signal_message(&self.key, &peer, counter, &payload));
        let message = ClientToNode::Signal { to: peer, signal: Signal { counter, payload, signature } };
        self.outputs.push_back(ClientOutput::SendNode { node, message });
    }

    /// The transport opened the link to `peer`. The client sends its [`PeerReliable::Hello`], and
    /// the peer is joined once a valid `Hello` from it has arrived too.
    pub fn link_opened(&mut self, peer: PeerKey, now_ms: u64) {
        let Some(entry) = self.peers.get_mut(&peer) else { return };
        let Link::Connecting { opened, proven, .. } = &mut entry.link else { return };
        if *opened {
            return;
        }
        *opened = true;
        let proven = *proven;
        let message = PeerReliable::Hello { cert: self.identity.cert.clone() };
        self.outputs.push_back(ClientOutput::SendReliable { peer, message });
        if let Some(identity) = proven {
            entry.join(peer, identity, self.pose.as_ref(), self.pose_at_ms, now_ms, &mut self.outputs);
        }
    }

    /// The peer sent a message on the reliable channel.
    ///
    /// Applies the checks on [`PeerReliable::Hello`]: the certificate must verify at `now_ms` and
    /// name the key the link was opened to. If either fails the link is closed and retried later.
    /// A second `Hello` on a link is ignored, so the proven identity cannot change mid-link.
    ///
    /// A [`PeerReliable::Scene`] from a joined peer is passed up unread as
    /// [`ClientEvent::PeerScene`]. From a peer that is not joined it is dropped, as `Hello` rules
    /// for everything that comes before it. That also drops one that arrives after the peer's
    /// `Hello` and before the transport has said the link is open, and nothing is lost by it: a
    /// peer sends `Scene` only once it has this client's `Hello`, which the client sends when
    /// the link opens.
    pub fn link_reliable(&mut self, peer: PeerKey, message: PeerReliable, now_ms: u64) {
        match message {
            PeerReliable::Hello { cert } => {
                let Some(entry) = self.peers.get_mut(&peer) else { return };
                let Link::Connecting { opened, proven, .. } = &mut entry.link else { return };
                if proven.is_some() {
                    return;
                }
                let verified = if cert.device == peer { cert.verify(now_ms).ok() } else { None };
                let Some(identity) = verified else {
                    entry.fail(peer, true, &self.timing, now_ms, &mut self.outputs);
                    return;
                };
                *proven = Some(identity);
                if *opened {
                    entry.join(peer, identity, self.pose.as_ref(), self.pose_at_ms, now_ms, &mut self.outputs);
                }
            }
            PeerReliable::Scene { manifest } => {
                if self.is_joined(peer) {
                    self.outputs.push_back(ClientOutput::Event(ClientEvent::PeerScene { peer, manifest }));
                }
            }
        }
    }

    /// The peer sent a datagram on the unreliable channel.
    ///
    /// Datagrams from a peer that is not joined are ignored, as [`PeerReliable::Hello`] requires.
    /// A [`PeerDatagram::Pose`] is kept only if its sequence number is newer than the last kept on
    /// this link (see [`sequence_newer`]).
    pub fn link_datagram(&mut self, peer: PeerKey, message: PeerDatagram, now_ms: u64) {
        match message {
            PeerDatagram::Pose { sequence, time_ms, interval_ms, pose } => {
                let Some(entry) = self.peers.get_mut(&peer) else { return };
                let Link::Joined(joined) = &mut entry.link else { return };
                if joined.received.is_some_and(|(last, _)| !sequence_newer(sequence, last)) {
                    return;
                }
                joined.received = Some((sequence, pose));
                self.outputs.push_back(ClientOutput::Event(ClientEvent::PeerPose { peer, pose, time_ms, interval_ms }));
                entry.refresh_interval(self.pose.as_ref());
                entry.service_pose(peer, self.pose.as_ref(), self.pose_at_ms, now_ms, &mut self.outputs);
            }
        }
    }

    /// The caller could not decode what the peer sent on a channel. The link is closed and
    /// retried later.
    pub fn link_protocol_error(&mut self, peer: PeerKey, now_ms: u64) {
        let Some(entry) = self.peers.get_mut(&peer) else { return };
        entry.fail(peer, true, &self.timing, now_ms, &mut self.outputs);
    }

    /// The application closes the link to `peer` because the peer broke a protocol the client
    /// does not follow itself: the content machine caught it breaking the rules of the `blob`
    /// channel (see [`mv_proto::PeerBlob`] under *What breaks the protocol*).
    ///
    /// It is [`Client::link_protocol_error`] under the name the application calls it by, and
    /// does exactly what that does: the transport is told to close the link, the peer is
    /// reported left if it was joined, and the link is opened again after
    /// [`ClientConfig::link_retry_ms`] if the peer is still introduced, or at once when the
    /// peer makes the offer and signals (see *Retrying links* in the crate docs). A peer
    /// that is not introduced, or whose link is already waiting to be retried, is left as it
    /// is. Nothing keeps the peer away for longer than that: only a node decides who is
    /// introduced.
    pub fn close_peer(&mut self, peer: PeerKey, now_ms: u64) {
        self.link_protocol_error(peer, now_ms);
    }

    /// The transport says the link to `peer` is closed, or could not be opened. It is retried
    /// later if the peer is still introduced.
    pub fn link_closed(&mut self, peer: PeerKey, now_ms: u64) {
        let Some(entry) = self.peers.get_mut(&peer) else { return };
        entry.fail(peer, false, &self.timing, now_ms, &mut self.outputs);
    }

    // --- application ---

    /// The local avatar's latest pose. Nothing is announced or sent until the first call.
    ///
    /// Sends whatever the new pose makes due: an [`ClientToNode::Announce`] to each node the
    /// avatar has moved far enough from, a [`PeerDatagram::Pose`] to each joined peer whose
    /// interval has passed, and a [`ClientToNode::Visit`] or [`ClientToNode::Leave`] for each
    /// bubble the avatar has come near or gone away from.
    ///
    /// A position with a coordinate that is not a finite number is announced to no node: a node
    /// takes one as a protocol error and ends the session (see [`ClientToNode::Announce`]). For
    /// as long as the pose stays like that the client announces nothing at all, not the
    /// heartbeat either, so its sessions run out, and its claim and its visits with them.
    pub fn set_pose(&mut self, pose: Pose, now_ms: u64) {
        self.pose = Some(pose);
        self.pose_at_ms = now_ms;
        for (slot, node) in &mut self.nodes {
            node.service_announce(*slot, Some(&pose), &self.timing, now_ms, &mut self.outputs);
        }
        for (key, peer) in &mut self.peers {
            peer.refresh_interval(Some(&pose));
            peer.service_pose(*key, Some(&pose), now_ms, now_ms, &mut self.outputs);
        }
        self.service_visits(now_ms);
    }

    /// The world's list of nodes: the one list everybody in the world shares, which decides
    /// which node arbitrates each cell (see [`cell_owner`]). An empty list means it is not known.
    ///
    /// The list is needed to host: it says which node a claim goes to. A change applies to
    /// claims made afterwards.
    ///
    /// It also says whose word about a bubble counts. With a list set, a [`Bubble`] listed by a
    /// node that does not arbitrate the cell of its box does not count; with none, every bubble
    /// a node lists is taken (see the crate docs under *Whose word about a bubble counts*). This
    /// applies at once and both ways to what the nodes have listed already. A bubble that no
    /// longer counts is reported gone, and a visit to it, or one asked of a node whose listing
    /// no longer counts, is left and reported over. A bubble that counts now is reported seen. A
    /// visit that this makes due is asked for by the next [`Client::tick`], which
    /// [`Client::next_deadline_ms`] then says is due.
    pub fn set_world(&mut self, nodes: Vec<NodeId>) {
        self.world = nodes;
        let listed: BTreeSet<PeerKey> = self.nodes.values().flat_map(|node| node.bubbles.keys()).copied().collect();
        for host in listed {
            self.reconcile_bubble(host);
        }
        self.settle_visits(None);
    }

    /// Host a bubble in this box, or change the bubble being hosted to it. See the crate docs
    /// under *Hosting*, and [`ClientToNode::Claim`] for the rules a node applies.
    ///
    /// Bounds that fail [`BubbleBounds::check`], and bounds in a cell no node of the world's list
    /// arbitrates (the list is empty), are refused here with [`ClientEvent::BubbleRefused`] and
    /// change nothing. Otherwise the claim goes to the node that arbitrates the cell, now if the
    /// client is signed in to it and when it next is if not. If the bubble being hosted is held
    /// by another node, it is released first, as the protocol asks: such a move is not one step,
    /// and if the new claim is refused nothing is left.
    ///
    /// A node keeps a claim for as long as the session lasts, and a session lasts only while the
    /// client announces (see [`ClientToNode::Announce`]). The client announces nothing until
    /// [`Client::set_pose`] has been called, so the session, and the claim with it, only stays
    /// alive once it has: a host needs a pose, wherever its avatar is.
    pub fn claim(&mut self, bounds: BubbleBounds, max_visitors: u16, now_ms: u64) {
        let refuse = |reason| ClientOutput::Event(ClientEvent::BubbleRefused { bounds, reason });
        let Ok(cell) = bounds.check() else { return self.outputs.push_back(refuse(ClaimRefusal::OutOfBounds)) };
        let Some(owner) = cell_owner(cell, &self.world) else {
            return self.outputs.push_back(refuse(ClaimRefusal::NotOwner));
        };
        if self.wanted.is_some_and(|wanted| wanted.owner != owner) {
            self.release(now_ms);
        }
        let claim = Claim { bounds, max_visitors };
        self.wanted = Some(Wanted { claim, owner });
        if let Some((slot, node)) = self.nodes.iter_mut().find(|(_, node)| node.id == owner && node.is_ready())
            && !node.settled_on(claim)
        {
            node.ask(*slot, claim, &mut self.outputs);
        }
    }

    /// Stop hosting: give up the claim, or stop asking for it. Every visitor is reported as
    /// having left ([`ClientEvent::VisitorLeft`]) and nothing else.
    pub fn release(&mut self, _now_ms: u64) {
        let Some(wanted) = self.wanted.take() else { return };
        for (slot, node) in &mut self.nodes {
            if node.id == wanted.owner && node.is_ready() && (node.held.is_some() || !node.asked.is_empty()) {
                node.held = None;
                node.asked.iter_mut().for_each(|asked| asked.released = true);
                self.outputs.push_back(ClientOutput::SendNode { node: *slot, message: ClientToNode::Release });
                node.forget_visitors(&mut self.outputs);
            }
        }
    }

    /// The bubble the application asked to host with [`Client::claim`], if that still stands.
    pub fn hosting(&self) -> Option<Hosting> {
        let wanted = self.wanted?;
        let live = self.nodes.values().any(|node| node.id == wanted.owner && node.held == Some(wanted.claim));
        Some(Hosting { bounds: wanted.claim.bounds, max_visitors: wanted.claim.max_visitors, live })
    }

    /// Every bubble the nodes currently list, sorted by host. The client's own is not among them.
    pub fn bubbles(&self) -> Vec<Bubble> {
        self.bubbles.values().copied().collect()
    }

    /// Every bubble the client visits, is asking to visit or waits to ask for, sorted by host.
    /// See the crate docs under *Visiting*.
    pub fn visits(&self) -> Vec<VisitView> {
        self.visits
            .iter()
            .map(|(host, visit)| {
                let status = match (visit.state, visit.refused) {
                    (VisitState::In(_), _) => VisitStatus::Visiting,
                    (_, Some(reason)) => VisitStatus::Refused(reason),
                    (VisitState::Asked(_), None) => VisitStatus::Asking,
                    (VisitState::Waiting, None) => VisitStatus::Waiting,
                };
                VisitView { host: *host, status }
            })
            .collect()
    }

    /// The visitors of the bubble this client hosts, sorted by key.
    pub fn visitors(&self) -> Vec<PeerKey> {
        let all: BTreeSet<PeerKey> = self.nodes.values().flat_map(|node| &node.visitors).copied().collect();
        all.into_iter().collect()
    }

    /// Whether `peer` is a visitor of the bubble this client hosts: [`ClientEvent::VisitorJoined`]
    /// was reported for it and [`ClientEvent::VisitorLeft`] has not been since. The same as
    /// finding it in [`Client::visitors`], without building the list.
    pub fn is_visitor(&self, peer: PeerKey) -> bool {
        self.nodes.values().any(|node| node.visitors.contains(&peer))
    }

    /// Whether the client is a visitor of the bubble `host` hosts: [`ClientEvent::VisitStarted`]
    /// was reported for it and [`ClientEvent::VisitOver`] has not been since. The same as
    /// finding it in [`Client::visits`] as [`VisitStatus::Visiting`], without building the list.
    pub fn is_visiting(&self, host: PeerKey) -> bool {
        self.visits.get(&host).is_some_and(|visit| matches!(visit.state, VisitState::In(_)))
    }

    /// Whether `peer` is joined: its link is open and its valid [`PeerReliable::Hello`] has
    /// arrived, so [`ClientEvent::PeerJoined`] was reported for it and [`ClientEvent::PeerLeft`]
    /// has not been since. The same as [`PeerView::joined`] in [`Client::peers`], without
    /// building the list.
    pub fn is_joined(&self, peer: PeerKey) -> bool {
        self.peers.get(&peer).is_some_and(|entry| matches!(entry.link, Link::Joined(_)))
    }

    /// Sends `peer` a [`PeerReliable::Scene`] naming `manifest`, if the peer is joined. Returns
    /// whether it was sent: to a peer that is not joined nothing is, because until the peer's
    /// `Hello` has arrived nothing proves who is at the other end of the link.
    ///
    /// The client sends what it is given. When a host sends a `Scene` and to whom is ruled on
    /// [`PeerReliable::Scene`], and those rules are the caller's to keep: the client does not
    /// check that it hosts a bubble or that the peer is a visitor of it (see the crate docs
    /// under *Content*).
    pub fn send_scene(&mut self, peer: PeerKey, manifest: Option<BlobRef>, _now_ms: u64) -> bool {
        let joined = self.is_joined(peer);
        if joined {
            let message = PeerReliable::Scene { manifest };
            self.outputs.push_back(ClientOutput::SendReliable { peer, message });
        }
        joined
    }

    /// Tell every node Bye and close every link. Outputs the messages; the caller then
    /// disconnects.
    ///
    /// Sends [`ClientToNode::Bye`] to each signed-in node, closes each link the transport holds,
    /// and reports [`ClientEvent::PeerLeft`] for each joined peer, [`ClientEvent::BubbleGone`]
    /// for each bubble, [`ClientEvent::VisitOver`] for each visit the application was told of and
    /// [`ClientEvent::VisitorLeft`] for each visitor. Afterwards the client holds no node
    /// connection, no peer, no bubble and no visit. It keeps its pose, what it wants to host and
    /// when it may next ask each host it asked lately for a visit, and can be connected again.
    pub fn leave(&mut self, _now_ms: u64) {
        for (slot, mut node) in std::mem::take(&mut self.nodes) {
            if matches!(node.stage, Stage::Ready(_)) {
                self.outputs.push_back(ClientOutput::SendNode { node: slot, message: ClientToNode::Bye });
            }
            node.forget_visitors(&mut self.outputs);
        }
        for (host, visit) in std::mem::take(&mut self.visits) {
            visit.over(host, &mut self.outputs);
        }
        for (key, peer) in std::mem::take(&mut self.peers) {
            self.signal_floor = self.signal_floor.max(peer.signal_sent);
            peer.forget(key, &mut self.outputs);
        }
        for host in std::mem::take(&mut self.bubbles).into_keys() {
            self.outputs.push_back(ClientOutput::Event(ClientEvent::BubbleGone { host }));
        }
    }

    /// Runs everything due at `now_ms`. Safe to call early or late.
    ///
    /// Sends due announces and poses (at most one of each per node or peer, however late the
    /// call), gives up link attempts that passed their deadline, reopens failed links whose
    /// retry time has come, asks for the visits whose time to ask has come, and forgets the
    /// hosts it may ask again at once.
    pub fn tick(&mut self, now_ms: u64) {
        let pose = self.pose.as_ref();
        for (slot, node) in &mut self.nodes {
            node.service_announce(*slot, pose, &self.timing, now_ms, &mut self.outputs);
        }
        for (key, peer) in &mut self.peers {
            match peer.link {
                Link::Connecting { deadline_ms, .. } if now_ms >= deadline_ms => {
                    peer.fail(*key, true, &self.timing, now_ms, &mut self.outputs);
                }
                Link::Backoff { retry_at_ms } if now_ms >= retry_at_ms => {
                    peer.open(*key, &self.key, &self.timing, now_ms, &mut self.outputs);
                }
                Link::Joined(_) => peer.service_pose(*key, pose, self.pose_at_ms, now_ms, &mut self.outputs),
                Link::Connecting { .. } | Link::Backoff { .. } => {}
            }
        }
        self.service_visits(now_ms);
        self.ask_at_ms.retain(|_, at_ms| *at_ms > now_ms);
    }

    /// The next time `tick` has work to do, if any.
    ///
    /// The earliest of: each node's next announce, each link attempt's deadline, each failed
    /// link's retry time, each joined peer's next pose, and each time the client may ask a host
    /// for a visit again (which is when it asks if the visit is waiting, and when it forgets
    /// the time). A time that is not in the future means `tick` has work now.
    pub fn next_deadline_ms(&self) -> Option<u64> {
        let pose = self.pose.as_ref();
        let nodes = self.nodes.values().filter_map(|node| node.announce_due_ms(pose, &self.timing));
        let peers = self.peers.values().filter_map(|peer| match &peer.link {
            Link::Connecting { deadline_ms, .. } => Some(*deadline_ms),
            Link::Backoff { retry_at_ms } => Some(*retry_at_ms),
            Link::Joined(joined) => pose.map(|_| joined.pose_due_ms()),
        });
        let asks = self.ask_at_ms.values().copied();
        // A visit that waits with no time set is asked for by the next `tick`.
        let waiting = self.visits.iter().filter_map(|(host, visit)| {
            (visit.state == VisitState::Waiting && !self.ask_at_ms.contains_key(host)).then_some(0)
        });
        nodes.chain(peers).chain(asks).chain(waiting).min()
    }

    /// Takes the next output, oldest first.
    pub fn poll_output(&mut self) -> Option<ClientOutput> {
        self.outputs.pop_front()
    }

    /// Every currently introduced peer, sorted by key.
    pub fn peers(&self) -> Vec<PeerView> {
        self.peers
            .iter()
            .map(|(key, peer)| {
                let (identity, joined, pose) = match &peer.link {
                    Link::Connecting { proven, .. } => (*proven, false, None),
                    Link::Joined(joined) => (Some(joined.identity), true, joined.received.map(|(_, pose)| pose)),
                    Link::Backoff { .. } => (None, false, None),
                };
                PeerView { peer: *key, identity, joined, receive: peer.flags.receive, send: peer.flags.send, pose }
            })
            .collect()
    }

    /// The node the caller said this slot connects to, while the slot holds a connection.
    pub fn node_id(&self, node: NodeSlot) -> Option<NodeId> {
        Some(self.nodes.get(&node)?.id)
    }

    /// The rules the node on this slot set in its [`NodeToClient::Welcome`], while signed in.
    pub fn session_params(&self, node: NodeSlot) -> Option<SessionParams> {
        match self.nodes.get(&node)?.stage {
            Stage::Ready(params) => Some(params),
            Stage::AwaitingChallenge | Stage::AwaitingWelcome => None,
        }
    }

    // --- internals ---

    /// Ends a node connection: reports it, asks the caller to drop it if it may still be up, and
    /// drops the node's introductions, its bubbles, the claim it held for this client and that
    /// claim's visitors. The visits asked of it are over; one to a bubble another node still
    /// lists waits to be asked of that node.
    fn lose_node(&mut self, slot: NodeSlot, reason: NodeLostReason, disconnect: bool, now_ms: u64) {
        let Some(mut node) = self.nodes.remove(&slot) else { return };
        self.outputs.push_back(ClientOutput::Event(ClientEvent::NodeLost { node: slot, reason }));
        if disconnect {
            self.outputs.push_back(ClientOutput::DisconnectNode { node: slot });
        }
        for peer in std::mem::take(&mut node.introductions).into_keys() {
            self.reconcile(peer, now_ms);
        }
        for host in std::mem::take(&mut node.bubbles).into_keys() {
            self.reconcile_bubble(host);
        }
        for (host, visit) in &mut self.visits {
            if visit.state.node() == Some(slot) {
                visit.end(*host, &mut self.outputs);
            }
        }
        node.forget_visitors(&mut self.outputs);
        // See `ClientEvent::BubbleSuspended`: whatever claim the node held is lost, also when it
        // is not the one wanted now because a change to it was unanswered.
        if let Some(wanted) = self.wanted
            && wanted.owner == node.id
            && node.held.is_some()
        {
            self.outputs.push_back(ClientOutput::Event(ClientEvent::BubbleSuspended));
        }
        // The visits to bubbles nobody lists any more are dropped, and a bubble another node
        // still lists is asked for there when its host may be asked again.
        self.service_visits(now_ms);
    }

    /// The hosts of the bubbles the client should be visiting, asking to visit or waiting to ask
    /// for now: those the avatar is near, the nearest first, up to [`ClientConfig::max_visits`].
    /// Near is [`ClientConfig::visit_enter_m`] for a bubble that is not among the visits yet and
    /// [`ClientConfig::visit_leave_m`] for one that is. A visit the client holds on a node ranks
    /// as the difference between the two nearer than it is, so that two bubbles about equally
    /// far away do not keep taking each other's place (see the crate docs under *Visiting*).
    fn wanted_visits(&self) -> Vec<PeerKey> {
        let Some(pose) = &self.pose else { return Vec::new() };
        let advantage = self.timing.visit_leave_m - self.timing.visit_enter_m;
        let mut near: Vec<(f32, PeerKey)> = self
            .bubbles
            .values()
            .filter_map(|bubble| {
                let apart = bubble.bounds.distance_to(pose.position);
                let visit = self.visits.get(&bubble.host);
                let reach = match visit {
                    Some(_) => self.timing.visit_leave_m,
                    None => self.timing.visit_enter_m,
                };
                let held = visit.is_some_and(|visit| visit.state.node().is_some());
                let rank = if held { apart - advantage } else { apart };
                (apart <= reach).then_some((rank, bubble.host))
            })
            .collect();
        near.sort_by(|a, b| a.0.total_cmp(&b.0).then(a.1.cmp(&b.1)));
        near.truncate(self.timing.max_visits);
        near.into_iter().map(|(_, host)| host).collect()
    }

    /// Brings the visits in line with where the avatar is and which bubbles are listed, and asks
    /// for those whose time to ask has come. See the crate docs under *Visiting*.
    fn service_visits(&mut self, now_ms: u64) {
        if self.visits.is_empty() && self.bubbles.is_empty() {
            return;
        }
        self.settle_visits(Some(now_ms));
        self.ask_visits(now_ms);
    }

    /// The part of [`Client::service_visits`] that sends no [`ClientToNode::Visit`], in three
    /// steps. A visit held on a node that no longer lists the bubble is left there: it is over,
    /// and waits to be asked of a node that does. Then the visits to bubbles the client should
    /// no longer be visiting are dropped, each one it holds on a node with a
    /// [`ClientToNode::Leave`]. Last, a visit is started, waiting to be asked for, to each bubble
    /// the client should be visiting and is not.
    ///
    /// `now_ms` is the time when a node's message may have brought this about, and `None` when
    /// a change of the world's list did ([`Client::set_world`] has no clock). Only a node that
    /// takes a bubble away has ended the visit, and so starts the wait of the first step.
    fn settle_visits(&mut self, now_ms: Option<u64>) {
        // First, because a visit that is no longer held has no advantage when the nearest are
        // chosen below.
        for (host, visit) in &mut self.visits {
            if let Some(slot) = visit.state.node()
                && let Some(node) = self.nodes.get_mut(&slot)
                && node.listed(host, &self.world).is_none()
            {
                node.leave(slot, *host, &mut self.outputs);
                visit.end(*host, &mut self.outputs);
                // The node took the bubble away, which ends a visit as `VisitEnded` does (see
                // `NodeToClient::Bubbles`), so the wait counts from here in the same way.
                if let Some(now_ms) = now_ms {
                    self.ask_at_ms.insert(*host, now_ms.saturating_add(self.timing.visit_retry_ms));
                }
            }
        }
        let wanted = self.wanted_visits();
        let unwanted: Vec<PeerKey> = self.visits.keys().filter(|host| !wanted.contains(host)).copied().collect();
        for host in unwanted {
            let Some(visit) = self.visits.remove(&host) else { continue };
            if let Some(slot) = visit.state.node()
                && let Some(node) = self.nodes.get_mut(&slot)
            {
                node.leave(slot, host, &mut self.outputs);
            }
            visit.over(host, &mut self.outputs);
        }
        for host in wanted {
            self.visits.entry(host).or_insert(Visit { state: VisitState::Waiting, refused: None });
        }
    }

    /// Sends a [`ClientToNode::Visit`] for each visit that waits to be asked for and whose host
    /// may be asked now: at most one for a host in [`ClientConfig::visit_retry_ms`], and none
    /// before that long after a refusal or after a node ended a visit to that host.
    ///
    /// A node that has [`MAX_VISITS_UNANSWERED`] unanswered is not asked: the visit waits until
    /// an answer makes room.
    fn ask_visits(&mut self, now_ms: u64) {
        for (host, visit) in &mut self.visits {
            if visit.state != VisitState::Waiting || self.ask_at_ms.get(host).is_some_and(|at_ms| now_ms < *at_ms) {
                continue;
            }
            // See the crate docs: the node on the lowest slot that lists the bubble is asked.
            let lists = |node: &Node| node.listed(host, &self.world).is_some();
            let Some((slot, node)) = self.nodes.iter_mut().find(|(_, node)| lists(node)) else { continue };
            if node.visits_asked.len() >= MAX_VISITS_UNANSWERED {
                continue;
            }
            node.visits_asked.push_back(AskedVisit { host: *host, left: false });
            self.outputs
                .push_back(ClientOutput::SendNode { node: *slot, message: ClientToNode::Visit { host: *host } });
            visit.state = VisitState::Asked(*slot);
            self.ask_at_ms.insert(*host, now_ms.saturating_add(self.timing.visit_retry_ms));
        }
    }

    /// Handles a node's answer to a visit: [`NodeToClient::Visiting`], or with a `refusal`
    /// [`NodeToClient::VisitRefused`]. Answers come in the order the visits were asked for, so
    /// this one must be for the oldest not yet answered; if it is not, the node broke the
    /// protocol. An answer to a visit the client has left since changes no visit, but a refusal
    /// starts the wait for that host all the same.
    fn visit_answered(&mut self, slot: NodeSlot, host: PeerKey, refusal: Option<VisitRefusal>, now_ms: u64) {
        let Some(node) = self.nodes.get_mut(&slot) else { return };
        let Some(asked) = node.visits_asked.pop_front().filter(|asked| asked.host == host) else {
            return self.lose_node(slot, NodeLostReason::ProtocolError, true, now_ms);
        };
        // The wait counts from every refusal, also of a visit the client has left since: the
        // node would refuse the next one for the same reason.
        if refusal.is_some() {
            self.ask_at_ms.insert(host, now_ms.saturating_add(self.timing.visit_retry_ms));
        }
        // Whatever the answer changes, it makes room for a visit that was held back.
        if asked.left {
            return self.service_visits(now_ms);
        }
        let Some(visit) = self.visits.get_mut(&host).filter(|visit| visit.state == VisitState::Asked(slot)) else {
            return self.service_visits(now_ms);
        };
        let event = match refusal {
            None => {
                visit.state = VisitState::In(slot);
                visit.refused = None;
                Some(ClientEvent::VisitStarted { host })
            }
            Some(reason) => {
                visit.state = VisitState::Waiting;
                let news = visit.refused.replace(reason) != Some(reason);
                news.then_some(ClientEvent::VisitRefused { host, reason })
            }
        };
        self.outputs.extend(event.map(ClientOutput::Event));
        // A visit that was refused no longer holds its place against a bubble about as near.
        self.service_visits(now_ms);
    }

    /// Handles [`NodeToClient::VisitEnded`]: the visit is over, and is asked for again later if
    /// the bubble is still listed and near. One that does not match a visit the client believes
    /// it is on is about a visit it has left already, and is ignored. That includes a visit
    /// that was over when the node listed the bubble gone: its wait started then.
    fn visit_ended(&mut self, slot: NodeSlot, host: PeerKey, now_ms: u64) {
        let Some(visit) = self.visits.get_mut(&host).filter(|visit| visit.state == VisitState::In(slot)) else {
            return;
        };
        visit.end(host, &mut self.outputs);
        self.ask_at_ms.insert(host, now_ms.saturating_add(self.timing.visit_retry_ms));
        // A visit that waits no longer holds its place against a bubble about as near.
        self.service_visits(now_ms);
    }

    /// Applies one [`NodeToClient::Bubbles`] from a signed-in node: first the updates, then the
    /// gone list, so a bubble named in both ends up gone.
    ///
    /// An update the node should not have sent because its host is this client or its bounds
    /// are not allowed lists nothing, and since an update replaces what the node told before
    /// about the same host, that goes too. An update for a cell the node does not arbitrate
    /// replaces what was told before in the same way. It is kept and does not count (see
    /// [`Node::listed`]).
    fn apply_bubbles(&mut self, slot: NodeSlot, updates: Vec<Bubble>, gone: Vec<PeerKey>) {
        let Some(node) = self.nodes.get_mut(&slot) else { return };
        let mut touched = Vec::with_capacity(updates.len() + gone.len());
        for bubble in updates {
            let allowed = bubble.host != self.key && bubble.bounds.check().is_ok();
            let changed = match allowed {
                true => node.bubbles.insert(bubble.host, bubble) != Some(bubble),
                false => node.bubbles.remove(&bubble.host).is_some(),
            };
            if changed {
                touched.push(bubble.host);
            }
        }
        for host in gone {
            if node.bubbles.remove(&host).is_some() {
                touched.push(host);
            }
        }
        for host in touched {
            self.reconcile_bubble(host);
        }
    }

    /// Brings what the application has been told about one bubble in line with what the nodes
    /// list now.
    fn reconcile_bubble(&mut self, host: PeerKey) {
        let listed = self.nodes.values().find_map(|node| node.listed(&host, &self.world)).copied();
        let event = match listed {
            Some(bubble) if self.bubbles.insert(host, bubble) != Some(bubble) => ClientEvent::BubbleSeen { bubble },
            None if self.bubbles.remove(&host).is_some() => ClientEvent::BubbleGone { host },
            _ => return,
        };
        self.outputs.push_back(ClientOutput::Event(event));
    }

    /// Handles a node's answer to a claim: [`NodeToClient::Claimed`], or with a `refusal`
    /// [`NodeToClient::ClaimRefused`]. Answers come in the order the claims were sent, so this
    /// one must be for the oldest claim not yet answered; if it is not, the node broke the
    /// protocol.
    ///
    /// Only the answer to the newest claim is reported, and only if the application has not
    /// released or moved elsewhere since: answers to claims it has already replaced only keep
    /// track of what the node holds.
    fn claim_answered(&mut self, slot: NodeSlot, bounds: BubbleBounds, refusal: Option<ClaimRefusal>, now_ms: u64) {
        let Some(node) = self.nodes.get_mut(&slot) else { return };
        let Some(asked) = node.asked.pop_front().filter(|asked| asked.claim.bounds == bounds) else {
            return self.lose_node(slot, NodeLostReason::ProtocolError, true, now_ms);
        };
        if asked.released {
            return;
        }
        if refusal.is_none() {
            node.held = Some(asked.claim);
        }
        let Some(wanted) = self.wanted else { return };
        if wanted.owner != node.id || !node.asked.is_empty() {
            return;
        }
        let event = match refusal {
            None => ClientEvent::BubbleLive { bounds },
            Some(reason) => {
                self.wanted = node.held.map(|claim| Wanted { claim, owner: wanted.owner });
                ClientEvent::BubbleRefused { bounds, reason }
            }
        };
        self.outputs.push_back(ClientOutput::Event(event));
    }

    /// Applies one [`NodeToClient::Peers`] from a signed-in node: first the updates, then the
    /// gone list, so a peer named in both ends up gone.
    fn apply_peers(&mut self, slot: NodeSlot, updates: Vec<PeerUpdate>, gone: Vec<PeerKey>, now_ms: u64) {
        let Some(node) = self.nodes.get_mut(&slot) else { return };
        let mut touched = Vec::with_capacity(updates.len() + gone.len());
        for update in updates {
            if update.peer == self.key {
                continue;
            }
            node.introductions.insert(update.peer, Flags { receive: update.receive, send: update.send });
            touched.push(update.peer);
        }
        for peer in gone {
            if node.introductions.remove(&peer).is_some() {
                touched.push(peer);
            }
        }
        for peer in touched {
            self.reconcile(peer, now_ms);
        }
    }

    /// Brings one peer's merged state in line with what the nodes list now: introduces it and
    /// opens a link if it is new, updates its flags if they changed, or forgets it and closes its
    /// link if no node lists it any more.
    fn reconcile(&mut self, peer: PeerKey, now_ms: u64) {
        let mut merged = None;
        for flags in self.nodes.values().filter_map(|node| node.introductions.get(&peer)) {
            let so_far = merged.get_or_insert(Flags { receive: false, send: false });
            so_far.receive |= flags.receive;
            so_far.send |= flags.send;
        }
        let Some(flags) = merged else {
            if let Some(entry) = self.peers.remove(&peer) {
                self.signal_floor = self.signal_floor.max(entry.signal_sent);
                entry.forget(peer, &mut self.outputs);
            }
            return;
        };
        match self.peers.get_mut(&peer) {
            Some(entry) => {
                if entry.flags != flags {
                    entry.flags = flags;
                    entry.refresh_interval(self.pose.as_ref());
                    entry.service_pose(peer, self.pose.as_ref(), self.pose_at_ms, now_ms, &mut self.outputs);
                }
            }
            None => {
                let mut entry = Peer {
                    flags,
                    link: Link::Backoff { retry_at_ms: now_ms },
                    signal_sent: self.signal_floor,
                    signal_accepted: None,
                };
                entry.open(peer, &self.key, &self.timing, now_ms, &mut self.outputs);
                self.peers.insert(peer, entry);
            }
        }
    }

    /// Handles a [`NodeToClient::Signal`]: drops it unless `from` is introduced, its counter is
    /// higher than the last accepted from that peer, and [`Signal::verify`] passes for
    /// (`from` → this client). Otherwise hands the payload to the transport.
    ///
    /// If the link to `from` is waiting to be retried and `from` is the initiator, its signal
    /// means it is offering now, so the link is reopened at once to take the offer. Were the
    /// offer dropped instead, the two sides could keep missing each other, each timing out while
    /// the other waits. A signal that arrives during that wait from a peer that is not the
    /// initiator belongs to the attempt that failed and is dropped.
    ///
    /// If the link to `from` has not opened yet and `from` is the initiator, its signal means its
    /// attempt is under way now, whenever this side's began, so this side's attempt gets its whole
    /// timeout from here. Otherwise an offer that arrives just before this side would give up is
    /// cut short, both sides retry in step, and the next offer arrives just as late.
    fn accept_signal(&mut self, from: PeerKey, signal: Signal, now_ms: u64) {
        if signal.payload.len() > MAX_SIGNAL_PAYLOAD_LEN {
            return;
        }
        let Some(entry) = self.peers.get_mut(&from) else { return };
        if entry.signal_accepted.is_some_and(|last| signal.counter <= last) {
            return;
        }
        if signal.verify(&from, &self.key).is_err() {
            return;
        }
        entry.signal_accepted = Some(signal.counter);
        if matches!(entry.link, Link::Backoff { .. }) {
            if is_initiator(&self.key, &from) {
                return;
            }
            entry.open(from, &self.key, &self.timing, now_ms, &mut self.outputs);
        } else if let Link::Connecting { deadline_ms, opened: false, .. } = &mut entry.link
            && is_initiator(&from, &self.key)
        {
            *deadline_ms = (*deadline_ms).max(now_ms.saturating_add(self.timing.link_timeout_ms));
        }
        self.outputs.push_back(ClientOutput::Signal { peer: from, payload: signal.payload });
    }
}

impl Visit {
    /// The visit is no longer held on a node: the node ended it or was lost, or the client left
    /// it. It waits to be asked for again. Reports [`ClientEvent::VisitOver`] if the client was
    /// a visitor.
    fn end(&mut self, host: PeerKey, out: &mut VecDeque<ClientOutput>) {
        if matches!(self.state, VisitState::In(_)) {
            out.push_back(ClientOutput::Event(ClientEvent::VisitOver { host }));
        }
        self.state = VisitState::Waiting;
    }

    /// The visit is dropped: reports [`ClientEvent::VisitOver`] if the application was told the
    /// visit had started or was refused and has heard nothing since.
    fn over(self, host: PeerKey, out: &mut VecDeque<ClientOutput>) {
        if matches!(self.state, VisitState::In(_)) || self.refused.is_some() {
            out.push_back(ClientOutput::Event(ClientEvent::VisitOver { host }));
        }
    }
}

impl Node {
    /// The bubble of `host` as this node lists it, if the node's word about it counts: by the
    /// world's list of nodes as it is now, it is the node to list a bubble in that cell (see
    /// [`arbitrates`]).
    fn listed(&self, host: &PeerKey, world: &[NodeId]) -> Option<&Bubble> {
        self.bubbles.get(host).filter(|bubble| arbitrates(self.id, bubble, world))
    }

    /// The claim this node held is no more: reports every visitor it had as having left.
    fn forget_visitors(&mut self, out: &mut VecDeque<ClientOutput>) {
        for peer in std::mem::take(&mut self.visitors) {
            out.push_back(ClientOutput::Event(ClientEvent::VisitorLeft { peer }));
        }
    }

    /// Sends this node a [`ClientToNode::Leave`] for a visit asked of it, and remembers that the
    /// answers it still owes for that host are to visits the client has left.
    fn leave(&mut self, slot: NodeSlot, host: PeerKey, out: &mut VecDeque<ClientOutput>) {
        self.visits_asked.iter_mut().filter(|asked| asked.host == host).for_each(|asked| asked.left = true);
        out.push_back(ClientOutput::SendNode { node: slot, message: ClientToNode::Leave { host } });
    }

    /// Whether the client is signed in to this node.
    fn is_ready(&self) -> bool {
        matches!(self.stage, Stage::Ready(_))
    }

    /// Whether this node already holds `claim`, or will once it has answered everything asked:
    /// then there is no need to ask again.
    fn settled_on(&self, claim: Claim) -> bool {
        match self.asked.back() {
            Some(last) => !last.released && last.claim == claim,
            None => self.held == Some(claim),
        }
    }

    /// Sends this node a [`ClientToNode::Claim`] and remembers that its answer is owed.
    fn ask(&mut self, slot: NodeSlot, claim: Claim, out: &mut VecDeque<ClientOutput>) {
        self.asked.push_back(Asked { claim, released: false });
        let message = ClientToNode::Claim { bounds: claim.bounds, max_visitors: claim.max_visitors };
        out.push_back(ClientOutput::SendNode { node: slot, message });
    }

    /// When the next [`ClientToNode::Announce`] to this node is due, if the client is signed in
    /// and has a pose it can announce. A position with a coordinate that is not a finite number
    /// is never announced: the node would end the session for it (see
    /// [`ClientToNode::Announce`]).
    ///
    /// Implements the rule on `Announce`: when the avatar has moved more than the configured
    /// epsilon since the last announce, the next is due [`SessionParams::announce_min_interval_ms`]
    /// after the last; moved or not, one is due at the heartbeat (see [`heartbeat_ms`]).
    fn announce_due_ms(&self, pose: Option<&Pose>, timing: &Timing) -> Option<u64> {
        let (Stage::Ready(params), Some(pose)) = (self.stage, pose) else { return None };
        if !pose.position.iter().all(|coordinate| coordinate.is_finite()) {
            return None;
        }
        let Some(last) = self.announced else { return Some(0) };
        let heartbeat = heartbeat_ms(&params);
        let moved = distance(pose.position, last.position) > timing.announce_epsilon;
        // The heartbeat is never shorter than the minimum interval, so the minimum is the sooner.
        let wait = if moved { u64::from(params.announce_min_interval_ms) } else { heartbeat };
        Some(last.at_ms.saturating_add(wait))
    }

    /// Sends this node an announce if one is due.
    fn service_announce(
        &mut self,
        slot: NodeSlot,
        pose: Option<&Pose>,
        timing: &Timing,
        now_ms: u64,
        out: &mut VecDeque<ClientOutput>,
    ) {
        let (Some(due_ms), Some(pose)) = (self.announce_due_ms(pose, timing), pose) else { return };
        if now_ms < due_ms {
            return;
        }
        self.announced = Some(Announced { at_ms: now_ms, position: pose.position });
        let message = ClientToNode::Announce { position: pose.position, velocity: pose.velocity };
        out.push_back(ClientOutput::SendNode { node: slot, message });
    }
}

impl Peer {
    /// Asks the transport for a link and starts the clock on the attempt. The initiator is the
    /// side [`is_initiator`] names.
    fn open(&mut self, key: PeerKey, me: &PeerKey, timing: &Timing, now_ms: u64, out: &mut VecDeque<ClientOutput>) {
        self.link = Link::Connecting {
            deadline_ms: now_ms.saturating_add(timing.link_timeout_ms),
            opened: false,
            proven: None,
        };
        out.push_back(ClientOutput::OpenLink { peer: key, initiator: is_initiator(me, &key) });
    }

    /// The link is open and the peer's `Hello` proved `identity`: the peer is joined, and its
    /// first pose goes out at once if there is one to send.
    fn join(
        &mut self,
        key: PeerKey,
        identity: IdentityId,
        pose: Option<&Pose>,
        pose_at_ms: u64,
        now_ms: u64,
        out: &mut VecDeque<ClientOutput>,
    ) {
        self.link = Link::Joined(Joined {
            identity,
            since_ms: now_ms,
            next_sequence: 0,
            sent_at_ms: None,
            interval_ms: POSE_INTERVAL_SLOWEST_MS.max(1),
            received: None,
        });
        out.push_back(ClientOutput::Event(ClientEvent::PeerJoined { peer: key, identity }));
        self.service_pose(key, pose, pose_at_ms, now_ms, out);
    }

    /// The current link attempt or link is over, and the peer is still introduced: drop the link's
    /// state and schedule a retry. `close` says the transport may still hold the link and must be
    /// told to close it. Does nothing if a retry is already scheduled.
    fn fail(&mut self, key: PeerKey, close: bool, timing: &Timing, now_ms: u64, out: &mut VecDeque<ClientOutput>) {
        let was_joined = match self.link {
            Link::Connecting { .. } => false,
            Link::Joined(_) => true,
            Link::Backoff { .. } => return,
        };
        self.link = Link::Backoff { retry_at_ms: now_ms.saturating_add(timing.link_retry_ms) };
        if close {
            out.push_back(ClientOutput::CloseLink { peer: key });
        }
        if was_joined {
            out.push_back(ClientOutput::Event(ClientEvent::PeerLeft { peer: key }));
        }
    }

    /// The peer is no longer introduced: close the link if the transport holds one and report the
    /// peer left if it had joined.
    fn forget(self, key: PeerKey, out: &mut VecDeque<ClientOutput>) {
        match self.link {
            Link::Connecting { .. } => out.push_back(ClientOutput::CloseLink { peer: key }),
            Link::Joined(_) => {
                out.push_back(ClientOutput::CloseLink { peer: key });
                out.push_back(ClientOutput::Event(ClientEvent::PeerLeft { peer: key }));
            }
            Link::Backoff { .. } => {}
        }
    }

    /// Works out the interval between poses to a joined peer again, as [`PeerDatagram::Pose`]
    /// defines it: `mv_interest::pose_interval_ms` for the distance between the two avatars if a
    /// node flagged [`PeerUpdate::send`] and the peer's position is known, the slowest interval
    /// otherwise. Called whenever the flag or either position changes. A change of interval makes a
    /// pose due at once, as [`PeerDatagram::Pose`] asks; the caller sends it with `service_pose`.
    fn refresh_interval(&mut self, pose: Option<&Pose>) {
        let Link::Joined(joined) = &mut self.link else { return };
        let apart = match (pose, joined.received) {
            (Some(own), Some((_, theirs))) if self.flags.send => Some(distance(own.position, theirs.position)),
            _ => None,
        };
        let interval_ms = match apart {
            Some(apart) if apart.is_finite() => pose_interval_ms(apart, Some(joined.interval_ms)),
            _ => POSE_INTERVAL_SLOWEST_MS,
        }
        .max(1);
        if interval_ms != joined.interval_ms {
            joined.interval_ms = interval_ms;
            joined.sent_at_ms = None;
        }
    }

    /// Sends a joined peer the local pose if one is due. Never sends more than one, however late
    /// the call. `pose_at_ms` is when the pose was set: the pose says where the avatar was then, not
    /// where it is as this is sent.
    fn service_pose(
        &mut self,
        key: PeerKey,
        pose: Option<&Pose>,
        pose_at_ms: u64,
        now_ms: u64,
        out: &mut VecDeque<ClientOutput>,
    ) {
        let (Link::Joined(joined), Some(pose)) = (&mut self.link, pose) else { return };
        if now_ms < joined.pose_due_ms() {
            return;
        }
        let sequence = joined.next_sequence;
        joined.next_sequence = sequence.wrapping_add(1);
        joined.sent_at_ms = Some(now_ms);
        let interval_ms = u16::try_from(joined.interval_ms).unwrap_or(u16::MAX);
        let message = PeerDatagram::Pose { sequence, time_ms: pose_at_ms, interval_ms, pose: *pose };
        out.push_back(ClientOutput::SendDatagram { peer: key, message });
    }
}

impl Joined {
    /// When the next pose to this peer is due: on joining, then one interval after the last.
    fn pose_due_ms(&self) -> u64 {
        match self.sent_at_ms {
            Some(sent_at_ms) => sent_at_ms.saturating_add(u64::from(self.interval_ms)),
            None => self.since_ms,
        }
    }
}

/// How long after an announce the next one is sent when the avatar stands still.
///
/// [`SessionParams::announce_max_interval_ms`] is the longest the node allows, so the client aims
/// at four fifths of it and a heartbeat delayed by a slow tick or a slow network still arrives in
/// time. It is never shorter than [`SessionParams::announce_min_interval_ms`], which the node may
/// ignore, nor than one millisecond.
fn heartbeat_ms(params: &SessionParams) -> u64 {
    let target = u64::from(params.announce_max_interval_ms) * 4 / 5;
    target.max(u64::from(params.announce_min_interval_ms)).max(1)
}

/// Whether the node named `node` is the one to list `bubble`: the one that arbitrates the cell of
/// its box, out of the world's list of nodes. With an empty list nobody can tell, and every node
/// is.
fn arbitrates(node: NodeId, bubble: &Bubble, world: &[NodeId]) -> bool {
    world.is_empty() || cell_owner(bubble.bounds.cell(), world) == Some(node)
}

/// The distance between two points in metres.
fn distance(a: Vec3, b: Vec3) -> f32 {
    let [x, y, z] = [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
    (x * x + y * y + z * z).sqrt()
}
