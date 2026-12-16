//! The client as a state machine with no I/O.
//!
//! [`Client`] is the peer's side of the protocol in `mv-proto`, written "sans-IO" in the way of
//! str0m and quinn-proto: it owns no socket, thread or clock. An opt-in relay handshake
//! uses fresh platform randomness through Snow. The caller feeds it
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
//!    output in order. When using [`Client::start_relay`], also drain [`Client::poll_relay`]
//!    after the node outputs so the last confirmation precedes any application data.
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
//!   signalling counters for that pair, what the client and the peer have left to send each
//!   other of [`PeerReliable::Program`], and once joined the pose cadence, the latest pose and
//!   the `Program` messages that wait to be sent (see *Programs* below).
//!
//! * The blocks each node currently lists, merged the same way, and the block the application
//!   wants to host with where its claim stands (see *Hosting* below).
//! * The blocks it visits, is asking to visit or waits to ask for, and when hosting, its own
//!   visitors (see *Visiting* below).
//!
//! A peer is *introduced* while any signed-in node lists it, and forgotten when none does, so
//! memory is bounded by what the nodes currently list. The same goes for blocks. Two things
//! are kept beyond that, each for a time and no longer. About a block that is no longer listed
//! it is when its host may next be asked for a visit, which is dropped when the time has
//! passed. About a peer that is no longer introduced it is what the client and the peer had
//! left to send each other of [`PeerReliable::Program`], which is dropped when all of it would
//! be there again, twelve seconds later at the most, and is kept for no more than
//! [`PROGRAM_PEERS_REMEMBERED`] peers at once (see *Programs* below).
//!
//! # Hosting
//!
//! [`Client::claim`] says which box the application wants as its block, and the client then keeps
//! that claim standing for as long as it can: it sends [`ClientToNode::Claim`] to the node that
//! arbitrates the box's cell, and sends it again every time it signs in to that node, because a
//! node forgets a claim with the session that made it. [`ClientEvent::BlockLive`],
//! [`ClientEvent::BlockRefused`] and [`ClientEvent::BlockSuspended`] say how that goes. To know
//! which node arbitrates a cell the client needs the world's list of nodes
//! ([`Client::set_world`]); the nodes it happens to be connected to are not enough, since the one
//! it needs may be the one that is down.
//!
//! # Visiting
//!
//! The client visits the blocks its avatar is near, without being asked: when the avatar comes
//! within [`ClientConfig::visit_enter_m`] of a block's box it sends [`ClientToNode::Visit`] to
//! the node that lists the block, and when it has gone [`ClientConfig::visit_leave_m`] away it
//! sends [`ClientToNode::Leave`]. [`ClientEvent::VisitStarted`], [`ClientEvent::VisitRefused`] and
//! [`ClientEvent::VisitOver`] say how each visit goes, and [`Client::visits`] where each stands.
//!
//! * **A little ahead.** What a block shows inside takes a while to arrive and to build, so the
//!   client asks early for an avatar that is on its way: one that will come within
//!   `visit_enter_m` in the next [`VISIT_AHEAD_S`], at the velocity of its pose, counts as there
//!   already. One that only stands somewhere takes no place in a block farther away than that.
//!   A visit that began with the avatar farther away than `visit_enter_m` is left when the avatar
//!   has gone `visit_leave_m - visit_enter_m` farther away than the nearest it has been since, and
//!   not before it is `visit_leave_m` away. Otherwise one that slows down on its way would lose the
//!   visit, and could ask for it again only `visit_retry_ms` later. One that goes past leaves as
//!   near the block as ever.
//! * **The link to the host.** While the client is a visitor the node keeps it and the host
//!   introduced, whether or not either was selected for the other (see [`PeerUpdate`] and
//!   [`ClientToNode::Visit`]). Where neither was, that is a [`PeerUpdate`] with both flags false:
//!   the peer counts as introduced like any other, its link is opened and kept, and poses go to
//!   it at the slowest interval. The one exception is a host whose box the avatar is at: with
//!   [`ClientConfig::host_pose_m`] set, as it is by default, poses go to that host at the
//!   fastest interval whatever the flags are (see [`PeerDatagram::Pose`]).
//! * **Which blocks.** Near more blocks than [`ClientConfig::max_visits`], the client visits the
//!   nearest, with each as far away as the avatar comes to it in the next [`VISIT_AHEAD_S`]. When
//!   the nearest are chosen, a visit the client holds (asked for and not answered
//!   yet, or admitted) counts as `visit_leave_m - visit_enter_m` nearer than it is. Without that,
//!   an avatar that sways a step between two blocks equally far away would leave one and ask
//!   for the other each time, and two hosts would lose and gain a visitor and a link each time.
//!   (`mv-interest` gives a member that is already selected the same kind of advantage.) A visit
//!   that was refused, or that waits to be asked for, has no advantage: a block that comes
//!   nearer than it takes its place. It has no handicap either. While it stays among the nearest
//!   it keeps its place, so a full block is asked again and again while one that is a little
//!   farther off and has room is not asked at all. Whether a block is in reach at all is
//!   decided without that advantage.
//! * **How often it asks.** The client sends at most one `Visit` for a host in
//!   [`ClientConfig::visit_retry_ms`], counted from the last it sent for that host, whatever
//!   happened in between: the block was unlisted and listed again, it moved away and back, the
//!   visit made way for a nearer one, the avatar left and came back, the node was lost. So a host
//!   that keeps giving up or moving its block cannot make everybody near it ask, leave and link
//!   again with every change. A host it has not asked in that time is asked at once.
//! * **How long it waits after a node said no.** The client waits `visit_retry_ms` likewise
//!   after every [`NodeToClient::VisitRefused`], also one that answers a visit it has left
//!   since, and after a node ends a visit. A node ends a visit with
//!   [`NodeToClient::VisitEnded`], which counts for a visit the client was admitted to on that
//!   node, and by no longer listing the block (see [`NodeToClient::Blocks`]), which counts for
//!   a visit the client holds on that node. The two come in either order, and the wait counts
//!   from the first the client hears. Then the client asks again if the block is still listed
//!   and near. Meanwhile the visit is shown as [`VisitStatus::Refused`] or
//!   [`VisitStatus::Waiting`]. Any other `VisitEnded` starts no wait: a refusal answers a
//!   `Visit` the client sent that node, but nothing shows that such a `VisitEnded` is that
//!   node's to send.
//! * **Which node is asked:** the signed-in node on the lowest slot that lists the block, which
//!   is the one whose description of it is shown. With the world's list of nodes set, that is
//!   the one node that arbitrates the block's cell (see *Whose word about a block counts*
//!   below).
//! * **A visit ends with what it was asked of.** When the node a visit was asked of no longer
//!   lists the block, or is lost, the client is no longer a visitor
//!   ([`ClientEvent::VisitOver`]). If another node lists the block and it is still near, the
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
//! tells of ended with that release. One that arrives while the block already has as many
//! visitors as the cap the node holds for it ends the connection as a protocol error: the node
//! admits nobody beyond the cap (see [`ClientToNode::Visit`]), so it never has cause to send it.
//!
//! # Whose word about a block counts
//!
//! Only the node that arbitrates a cell decides the claims in it and tells peers of them (see
//! [`ClientToNode::Claim`] and [`NodeToClient::Blocks`]). With the world's list of nodes set
//! ([`Client::set_world`]), the client holds every node to that: a [`Block`] listed by a node
//! that does not arbitrate the cell of its box does not count. The application is not told of
//! it, no visit is asked of that node for it, and whatever that node listed for the same host
//! before no longer stands either. Otherwise one node on a low slot could put its own
//! description over any block in the world and draw every visit to itself.
//!
//! The list may be set or changed while nodes are connected, and a node tells of a block once
//! and after that only of its changes. So the client remembers what each node lists, also where
//! that does not count, and goes by the list as it is now. When the list changes, a block whose
//! node no longer arbitrates its cell is gone and a visit asked of that node is left, and a
//! block whose node arbitrates its cell now is seen.
//!
//! With no list set the client cannot tell, and takes every block a node lists.
//!
//! A block is named by its host, so the client shows one block for a host. If several nodes
//! list one for the same host, it is shown as the node on the lowest slot describes it. With a
//! list set that happens only when a host holds a claim at more than one node, against the rule
//! on [`ClientToNode::Claim`].
//!
//! # Content
//!
//! What is in a block (see [`PeerReliable::Scene`] and [`mv_proto::PeerBlob`]) is the business
//! of a second state machine that the caller runs beside this one. This client fetches, checks,
//! serves and remembers none of it. It does four things for the machine that does, and the
//! caller carries them from one to the other:
//!
//! * **`Scene` passes through unread.** [`Client::send_scene`] sends one to a joined peer, and
//!   one that a joined peer sends comes out as [`ClientEvent::PeerScene`]. The client does not
//!   ask whether the sender hosts a block or whether the receiver visits it, checks nothing
//!   about the manifest named, and keeps no scene: the rules on [`PeerReliable::Scene`] are the
//!   content machine's to follow.
//! * **The `blob` channel does not pass through at all.** The caller carries its messages
//!   between the transport and the content machine. What arrives on it before the peer's valid
//!   `Hello` is ignored like everything else from that peer (see [`mv_proto::PeerBlob`]), so
//!   the caller asks [`Client::is_joined`] and drops what comes from a peer that is not.
//! * **It says who is who.** A host serves a peer while the peer is joined and a visitor of its
//!   block, and a visitor acts on a scene while its sender is joined and the client is a
//!   visitor of its block. One of each pair comes over the link and the other from a node, in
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
//! # Programs
//!
//! A block's program talks between the host and each visitor in [`PeerReliable::Program`]
//! messages, whose payload only the engine at both ends reads. The client carries them and
//! keeps the rules on that message, so that the engine has none of them to keep:
//!
//! * **Who.** [`Client::send_program`] takes a payload only for a joined peer that is the other
//!   end of a visit: a visitor of the block this client hosts ([`Client::is_visitor`]), or the
//!   host of a block this client is a visitor of ([`Client::is_visiting`]). One that such a
//!   peer sends comes out as [`ClientEvent::PeerProgram`]. One from a joined peer that is not
//!   the other end of a visit at that moment is dropped unread: the other end heard of the
//!   visit before this one did, or has not heard yet that it ended. Nothing is held back for a
//!   visit that may begin.
//! * **Pace.** A payload that is taken waits in a queue for that peer, of at most
//!   [`PROGRAM_QUEUE_MESSAGES`] messages and [`PROGRAM_QUEUE_BYTES`] bytes, and is sent when
//!   the two rates of [`PeerReliable::Program`] allow it: at once if the peer has been sent
//!   little of late, otherwise by a later [`Client::tick`], which [`Client::next_deadline_ms`]
//!   counts in. So the engine may hand over a burst and the client spreads it out.
//! * **Order.** Payloads go out in the order they were taken. A [`Client::send_scene`] for a
//!   peer that has payloads waiting takes its place behind them, so that a `Scene` and the
//!   `Program`s around it arrive in the order the caller gave them.
//! * **What is lost.** The queue is dropped when the link closes, and when the peer stops
//!   being the other end of a visit. Where the two peers visit each other's blocks, that is
//!   when the second of the two visits ends: the client cannot tell which visit a payload is
//!   for. A `Scene` that waited in the queue is not dropped with a visit: it is sent at once.
//! * **A peer that sends too much.** The client counts what each joined peer sends against the
//!   receiver's allowance of [`PeerReliable::Program`], whether or not the message is dropped.
//!   A message beyond it, or one with a payload longer than
//!   [`MAX_PROGRAM_PAYLOAD_LEN`], closes the link as undecodable bytes do.
//! * **What a new link does not start afresh.** Both counts, of what the client may send a
//!   peer and of what it takes from that peer, are kept for the peer's key and not for the
//!   link, as [`PeerReliable::Program`] has both ends keep them. They stand while the link is
//!   closed and fill for that time as for any other, and the next link to the peer goes on
//!   from them, and so does the next visit. A peer that was cut off for sending too much
//!   therefore finds on its next link only what the time since has filled. A link is opened
//!   again [`ClientConfig::link_retry_ms`] after it closed, by default two seconds, which is
//!   room for 60 messages and 32 KiB, and sooner with less room if the peer makes the offer.
//!   A peer that is new to the client has room for 360 messages and 192 KiB. However often a
//!   peer comes back, over any stretch of time the client takes from its key what the two
//!   rates give for that time and at most those 360 messages and 192 KiB besides.
//! * **Forgetting is no way round that.** When a peer is no longer introduced, the two counts
//!   are remembered under its key, unless every bucket is full and there is nothing to
//!   remember. They go on filling, and a peer that is introduced again goes on from them.
//!   [`Client::tick`] drops them once every bucket would be full, which is twelve seconds
//!   after the peer's last message at the latest and two after the client's own: from then on
//!   they say what the count for a new peer says. [`Client::leave`] remembers them in the same
//!   way. So that this is bounded whatever the nodes list and take away, the client remembers
//!   no more than [`PROGRAM_PEERS_REMEMBERED`] such peers. When one more is to be remembered,
//!   the one whose buckets would be full soonest is dropped instead, which is the one that
//!   gains the least by it. A peer can only get itself counted afresh that way while the
//!   client remembers as many other keys as that whose buckets are all further from full than
//!   its own. Each of those was joined to the client and sent it programs in its last twelve
//!   seconds, out of a whole allowance of its own, or was sent programs by the client in its
//!   last two.
//! * **A sender that starts afresh.** A client that is made anew remembers nothing, so it
//!   starts with a full count for a peer that may still hold the count of the client before
//!   it. That lets it send up to one burst more than the client before it could have: 60
//!   messages and 32 KiB, less what the rates give for the time nothing was sent in. What a
//!   receiver takes beyond a burst, its slack, is 300 messages and 160 KiB, five times that. So
//!   the peer takes five such bursts in a row, with no time between them, before it finds a
//!   bucket empty, and a client that was down for two seconds takes nothing of the slack at
//!   all. The same holds for a peer the client forgot the count of because it remembered too
//!   many.
//!
//! # Standing still
//!
//! Nearly all the client sends is poses, and somebody who stands still has nothing new to say. So
//! when the avatar has not really moved for [`QUIET_AFTER_MS`], a joined peer is sent its pose at
//! [`QUIET_INTERVAL_MS`] and no longer at the interval for the distance: the **quiet**. Each peer
//! has its own, and nothing but the rate changes. A peer whose interval is as slow as that anyway
//! never notices.
//!
//! * **Real movement** is [`STILL_M`] of the position, the head or a hand, [`STILL_DEG`] of turning
//!   of the head or a hand, or a hand that comes or goes. In the quiet it is measured from the pose
//!   the quiet began with, so one that drifts away slowly has moved in the end. What is less is
//!   not sent in the quiet.
//! * **Going quiet.** The avatar is sent at the full rate for `QUIET_AFTER_MS` from where it came
//!   to rest, so several poses say where that is and a lost one costs nothing. The last of them is
//!   the one the quiet is measured from, and it says that the avatar has stopped: its velocity is
//!   zero whatever the application's is. Whoever draws an avatar on along its velocity must not do
//!   so for a second.
//! * **The interval that is told** ([`PeerDatagram::Pose::interval_ms`]) stays the one for the
//!   distance. A receiver draws an avatar as far in the past as that says, and would show one that
//!   starts to walk late if it were the longer one.
//! * **Moving again** ends the quiet in the same call. A receiver moves an avatar from each pose to
//!   the next over the time between them, and the last one it has may be a second old. So the pose
//!   the avatar stood in goes first, with the last moment at which it was true, and the new pose
//!   behind it. Where the last pose sent is no more than an interval older than that moment it is
//!   left out, since then nothing is missing.
//! * **What begins afresh.** A peer that joins is sent a pose at once, and so is the host whose box
//!   the avatar is found to be at because a visit began: both go quiet only after `QUIET_AFTER_MS`
//!   of their own. A change of interval is told at once in the quiet too, and does not end it.
//!
//! The application does nothing for this but hand over the pose it has at every step, also when it
//! is the same one ([`Client::set_pose`]): that is what says until when the avatar stood there.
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
//! * **A [`PeerReliable::Scene`] counts from a joined peer only**, and so does a
//!   [`PeerReliable::Program`]. The protocol has a peer ignore what comes before a valid
//!   `Hello`. The client also drops a `Scene` or a `Program` that comes after the peer's `Hello`
//!   and before the transport has said the link is open, instead of holding it for the join. A
//!   peer that keeps the rules on those messages sends none that early: it waits for this
//!   client's `Hello`, which goes out when the link opens.
//! * **The count of [`PeerReliable::Program`] is kept for as long as it says anything.** The
//!   protocol lets a receiver start a peer's buckets full again at any time and has a sender
//!   wait until its own would be full. The client does neither sooner than it must: it keeps
//!   both counts until every bucket would be full anyway, for a peer it has forgotten too, and
//!   gives one up early only to stay within [`PROGRAM_PEERS_REMEMBERED`] (see *Programs*).
//! * **A peer in both lists of one [`NodeToClient::Peers`]** ends up gone, and so does a block in
//!   both lists of one [`NodeToClient::Blocks`].
//! * **A block a node should not have listed** (its bounds fail [`BlockBounds::check`], its host
//!   is this client, or the node does not arbitrate its cell) is not shown, and neither is
//!   whatever that node listed for the same host before: an update replaces what was told
//!   before. Only the last of the three is remembered, in case the world's list changes.
//! * **An answer to a claim that was never sent**, or answers out of order, end the connection as
//!   a protocol error.
//! * **A claim that is refused** leaves the application hosting what the node still holds for it:
//!   the block as it was before a change that failed, or nothing.
//! * **A change of the claim that is unanswered when its node is lost** is what the client claims
//!   again when it is signed in to that node again, not the block as it was.

use std::collections::{BTreeMap, BTreeSet, VecDeque};

use mv_interest::{POSE_INTERVAL_SLOWEST_MS, pose_interval_ms};
use mv_proto::mv_identity::{DeviceIdentity, IdentityId};
use mv_proto::{
    BlobRef, Block, BlockBounds, ByeReason, ClaimRefusal, ClientToNode, DOMAIN_NODE_AUTH, DOMAIN_SIGNAL,
    MAX_PROGRAM_PAYLOAD_LEN, MAX_SIGNAL_PAYLOAD_LEN, MAX_VISITS, NodeId, NodeToClient, PROGRAM_BURST_MS,
    PROGRAM_BYTES_PER_S, PROGRAM_MESSAGES_PER_S, PROGRAM_SLACK_MS, PROTOCOL_VERSION, PeerDatagram, PeerKey,
    PeerReliable, PeerUpdate, Pose, RejectReason, SessionParams, Signal, Transform, Vec3, VisitRefusal, auth_message,
    cell_owner, is_initiator, sequence_newer, signal_message,
};

mod relay;
pub use relay::RelayEvent;
#[cfg(test)]
mod tests;

/// The most [`PeerReliable::Program`] messages that wait to be sent to one peer. See
/// [`Client::send_program`].
pub const PROGRAM_QUEUE_MESSAGES: usize = 64;
/// The most bytes of [`PeerReliable::Program`] payload that wait to be sent to one peer: four
/// payloads of the largest size. See [`Client::send_program`].
pub const PROGRAM_QUEUE_BYTES: usize = 64 * 1024;
/// For how many peers that are no longer introduced the client remembers what it and the peer
/// have left to send each other of [`PeerReliable::Program`]. See the crate docs under
/// *Programs*, where it says what a new link does not start afresh.
pub const PROGRAM_PEERS_REMEMBERED: usize = 256;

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
    /// takes the offer, the time to open is counted again, once, from the first signal the offering
    /// side sends before the link has opened. A value of 0 is treated as 1.
    pub link_timeout_ms: u32,
    /// How long to wait after a link fails before opening it again, if the peer is still
    /// introduced. A value of 0 is treated as 1.
    pub link_retry_ms: u32,
    /// How far, in metres, the avatar must be from where it last announced to a node before the
    /// client sends that node a [`ClientToNode::Announce`] ahead of the heartbeat.
    pub announce_epsilon: f32,
    /// How near a block's box the avatar must come, in metres over the ground, for the client to
    /// ask to visit it. One that moves is taken to be where it is going in the next
    /// [`VISIT_AHEAD_S`] too (see the crate docs under *Visiting*). Default 8.
    pub visit_enter_m: f32,
    /// How far from the box of a block it visits, or is asking to visit, the avatar must go for
    /// the client to leave it, or farther if the visit began from farther away (see the crate docs
    /// under *Visiting*). Larger than `visit_enter_m`, so that an avatar walking along the
    /// line does not come and go; a smaller value is treated as `visit_enter_m`. The difference
    /// between the two is also how much nearer a visit the client holds counts than it is when
    /// the nearest blocks are chosen (see the crate docs under *Visiting*). Default 12.
    pub visit_leave_m: f32,
    /// The most blocks the client visits at once: the nearest ones. Never more than
    /// [`MAX_VISITS`], and with 0 the client visits nothing. Default 4.
    pub max_visits: usize,
    /// The least time between two [`ClientToNode::Visit`] the client sends for one host, and how
    /// long after a visit is refused, or ended by the node, the client asks again if the avatar
    /// is still near. A value of 0 is treated as 1. Default 5 000.
    pub visit_retry_ms: u32,
    /// Whether the client makes the exception [`PeerDatagram::Pose`] allows a visitor, and at
    /// which distances. With `Some((at, away))`, the client sends its pose at the fastest
    /// interval to the host of a block it is a visitor of from when the avatar comes within
    /// `at` metres of that block's box, measured over the ground, until it is more than `away`
    /// metres from it or the visit ends, whatever the flags for that host say. An `away` smaller
    /// than `at` is treated as `at`. With `None` the client makes no exception, and the interval
    /// to a host follows the flags and the distance between the two avatars as it does for any
    /// other peer. Default `Some((1.0, 3.0))`, the distances [`PeerDatagram::Pose`] gives.
    pub host_pose_m: Option<(f32, f32)>,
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
            host_pose_m: Some((1.0, 3.0)),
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
        /// The interval at which the peer sends its poses while it moves ([`PeerDatagram::Pose::interval_ms`]).
        interval_ms: u16,
    },
    /// A joined peer sent [`PeerReliable::Scene`]: what it says is in its block. The client
    /// passes it on unread and keeps nothing of it (see the crate docs under *Content*). It is
    /// reported for any joined peer, whether or not the client is a visitor of a block that
    /// peer hosts, and as often as the peer sends it. Emitted only between `PeerJoined` and
    /// `PeerLeft` for the same peer.
    PeerScene {
        /// The peer.
        peer: PeerKey,
        /// The manifest of its block's content as the peer named it, or `None` if it says the
        /// block has none. Nothing about it is checked.
        manifest: Option<BlobRef>,
    },
    /// A joined peer that is the other end of a visit sent [`PeerReliable::Program`]: bytes of
    /// a block's program, which the client passes on unread (see the crate docs under
    /// *Programs*). Emitted only between `PeerJoined` and `PeerLeft` for the same peer, and only
    /// while one of these holds: `VisitorJoined` was reported for the peer and `VisitorLeft` has
    /// not been since, or `VisitStarted` was reported for it and `VisitOver` has not been since.
    /// What a peer sends at any other time is dropped and not reported.
    PeerProgram {
        /// The peer.
        peer: PeerKey,
        /// The engine's bytes, at most [`MAX_PROGRAM_PAYLOAD_LEN`] of them. They may be none.
        payload: Vec<u8>,
    },
    /// A joined peer is gone (link closed, or no longer introduced). Emitted only after
    /// `PeerJoined`, exactly once per join.
    PeerLeft {
        /// The peer.
        peer: PeerKey,
    },
    /// A node listed a block that is new, or that changed. See [`Block`].
    BlockSeen {
        /// The block as it is now.
        block: Block,
    },
    /// A block is no longer listed by any node: it is gone, or too far away to be told of.
    /// Emitted only after `BlockSeen` for the same host.
    BlockGone {
        /// The block's host.
        host: PeerKey,
    },
    /// The node granted the claim [`Client::claim`] asked for: the block is live with these
    /// bounds. Emitted again each time the claim is won back after
    /// [`ClientEvent::BlockSuspended`].
    BlockLive {
        /// The bounds now held.
        bounds: BlockBounds,
    },
    /// The claim [`Client::claim`] asked for does not stand, and the client has stopped asking.
    /// [`Client::hosting`] then shows the block as it was if a node still holds it, else
    /// nothing. A node holds it no longer if its connection was lost since
    /// ([`ClientEvent::BlockSuspended`]): a node forgets a claim with the session that made it.
    BlockRefused {
        /// The bounds that were refused.
        bounds: BlockBounds,
        /// Why. [`ClaimRefusal::OutOfBounds`] and [`ClaimRefusal::NotOwner`] may come from the
        /// client itself, without a node being asked.
        reason: ClaimRefusal,
    },
    /// The live block's claim is lost because the connection to the node that held it ended. The
    /// client claims again when it is signed in to that node again.
    ///
    /// Emitted whenever that node held a claim for the client, also while a change to it was
    /// unanswered. The block as it was is lost then too, and what the client claims again is the
    /// change.
    BlockSuspended,
    /// A node admitted the client to the block `host` hosts: it is a visitor now.
    VisitStarted {
        /// The block's host.
        host: PeerKey,
    },
    /// A node refused the client's visit to the block `host` hosts. The client asks again later
    /// while the avatar stays near, and reports again only if the reason changes or
    /// [`ClientEvent::VisitOver`] was reported in between.
    VisitRefused {
        /// The block's host.
        host: PeerKey,
        /// Why.
        reason: VisitRefusal,
    },
    /// The client is no longer a visitor of the block `host` hosts, or has given up a visit
    /// that was refused: the avatar went away, the block is gone or made way for a nearer one,
    /// or the node ended the visit or was lost. The client may ask again later while the avatar
    /// stays near: [`Client::visits`] then lists the block as [`VisitStatus::Waiting`]. Emitted
    /// only after `VisitStarted` or `VisitRefused` for the same host, and once for each run of
    /// them.
    VisitOver {
        /// The block's host.
        host: PeerKey,
    },
    /// The block this client hosts has a new visitor.
    VisitorJoined {
        /// The visitor.
        peer: PeerKey,
    },
    /// A visitor of the block this client hosts is one no longer: it left, or the claim it was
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

/// What became of a payload handed to [`Client::send_program`].
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ProgramSend {
    /// It is taken: it is sent now or by a later [`Client::tick`], after everything taken for
    /// that peer before it. It is lost if the link closes or the visit ends first.
    Queued,
    /// The peer may not be sent a [`PeerReliable::Program`] now: it is not joined, or it is not
    /// the other end of a visit. Nothing is kept.
    NotLinked,
    /// The payload is longer than [`MAX_PROGRAM_PAYLOAD_LEN`]. Nothing is kept.
    TooLong,
    /// As many payloads wait for that peer as may: [`PROGRAM_QUEUE_MESSAGES`] of them, or with
    /// this one more than [`PROGRAM_QUEUE_BYTES`] bytes. Nothing is kept. The caller is sending
    /// faster than [`PeerReliable::Program`] allows, and tries again later or gives up.
    Full,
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

/// The block the application wants to host, and whether it has it. See [`Client::hosting`].
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Hosting {
    /// The box.
    pub bounds: BlockBounds,
    /// The most visitors the host will serve at once.
    pub max_visitors: u16,
    /// Whether a node holds exactly this claim for the client now. While false the client is
    /// waiting: for the node that arbitrates the box to be reachable, or for its answer.
    pub live: bool,
}

/// A block the client visits, is asking to visit, or waits to ask for. See [`Client::visits`].
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct VisitView {
    /// The block's host.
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
    /// The block the application wants to host.
    wanted: Option<Wanted>,
    /// Every block the application has been told of ([`ClientEvent::BlockSeen`]): the union of
    /// what the signed-in nodes list.
    blocks: BTreeMap<PeerKey, Block>,
    /// Every block the client visits, is asking to visit or waits to ask for, by host.
    visits: BTreeMap<PeerKey, Visit>,
    /// The hosts of the blocks the client is a visitor of and whose box the avatar is at, as
    /// [`ClientConfig::host_pose_m`] defines it: poses go to these at the fastest interval.
    /// Whether a host is in already is what makes the larger of the two distances count.
    at_box: BTreeSet<PeerKey>,
    /// The earliest time the client sends its next [`ClientToNode::Visit`] for a host:
    /// [`ClientConfig::visit_retry_ms`] after the last it sent, or after the node last refused or
    /// ended a visit to that host. A host that is not here may be asked at once. [`Client::tick`]
    /// drops every time that has passed, so this holds no more hosts than were asked lately.
    ask_at_ms: BTreeMap<PeerKey, u64>,
    /// The highest [`Signal::counter`] sent to any peer that has since been forgotten. A peer that
    /// is introduced again starts above it, so its counters keep rising although the per-peer
    /// record was dropped.
    signal_floor: Option<u64>,
    /// What the client and each peer it has forgotten had left to send each other of
    /// [`PeerReliable::Program`] when it forgot the peer, for the peers for which that was less
    /// than everything. A peer that is introduced again goes on from here, so that being
    /// forgotten starts no count afresh. An entry is dropped by [`Client::tick`] once its
    /// buckets would all be full, and there are never more than [`PROGRAM_PEERS_REMEMBERED`].
    allowances: BTreeMap<PeerKey, Allowance>,
    /// Outputs not yet taken by [`Client::poll_output`].
    outputs: VecDeque<ClientOutput>,
    relay_events: VecDeque<RelayEvent>,
    relay_upload: relay::Upload,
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
    /// [`ClientConfig::host_pose_m`], with the second distance no smaller than the first.
    host_pose_m: Option<(f32, f32)>,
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
    /// The blocks this node currently lists, from its [`NodeToClient::Blocks`] messages. Those
    /// in cells the node does not arbitrate are kept too, because the world's list of nodes may
    /// change and the node tells of a block only once. Whether one counts is asked of
    /// [`Node::listed`].
    blocks: BTreeMap<PeerKey, Block>,
    /// Every [`ClientToNode::Claim`] sent on this connection and not answered yet, oldest first.
    /// The node answers them in this order.
    asked: VecDeque<Asked>,
    /// The claim this node holds for the client: the last it granted on this connection, unless
    /// released since.
    held: Option<Claim>,
    /// Every [`ClientToNode::Visit`] sent on this connection and not answered yet, oldest first.
    /// The node answers them in this order.
    visits_asked: VecDeque<AskedVisit>,
    /// The visitors of the block this node holds the claim for, from its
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

/// One block the client visits, is asking to visit or waits to ask for.
#[derive(Clone, Copy)]
struct Visit {
    /// Where it stands.
    state: VisitState,
    /// The reason of the last refusal the application was told of, while that is the last thing
    /// it was told.
    refused: Option<VisitRefusal>,
    /// How far the avatar may go from the box before the client leaves, in metres. It shrinks as
    /// the avatar comes nearer, to [`ClientConfig::visit_leave_m`] (see the crate docs under
    /// *Visiting*).
    leave_m: f32,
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

/// How long the avatar must have stood still before a peer is sent its pose less often (see the
/// crate docs under *Standing still*, also for the three below).
pub const QUIET_AFTER_MS: u64 = 500;

/// The interval between the poses a peer is sent while the avatar stands still.
pub const QUIET_INTERVAL_MS: u32 = POSE_INTERVAL_SLOWEST_MS;

/// How far the position, the head or a hand may be from where it was without having really moved,
/// in metres.
pub const STILL_M: f32 = 0.01;

/// How far the head or a hand may have turned without having really moved, in degrees.
pub const STILL_DEG: f32 = 1.0;

/// How far ahead of a moving avatar the client asks for visits, in seconds at the velocity of its
/// pose (see the crate docs under *Visiting*).
pub const VISIT_AHEAD_S: f32 = 1.0;

/// The most [`ClientToNode::Visit`] the client leaves unanswered at one node, which bounds what
/// it remembers of them. A node answers each at once (see [`ClientToNode::Visit`]), so this many
/// are unanswered when the node has stopped answering, or when an avatar was moved within reach
/// of this many blocks within one round trip. The count cannot tell the two apart, so the
/// client only holds further visits back until an answer makes room.
const MAX_VISITS_UNANSWERED: usize = 4 * MAX_VISITS;

/// A box and a visitor cap: what a [`ClientToNode::Claim`] carries.
#[derive(Clone, Copy, PartialEq, Eq)]
struct Claim {
    bounds: BlockBounds,
    max_visitors: u16,
}

/// The block the application wants to host.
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
    relay_accepted: Option<u64>,
    relay_request: Option<(NodeSlot, Signal, u64)>,
    relay: Option<Box<relay::Attempt>>,
    /// What the client and this peer have left to send each other of [`PeerReliable::Program`].
    /// It is the peer's and not a link's: it stands while no link does, and every link to the
    /// peer goes on from it.
    allowance: Allowance,
}

/// Where the link to one peer stands.
enum Link {
    /// `OpenLink` is out and the peer is not joined yet.
    Connecting {
        /// When to give the attempt up.
        deadline_ms: u64,
        /// A signal of the peer has put `deadline_ms` off, which one attempt allows once: see
        /// `Client::accept_signal`.
        put_off: bool,
        /// The transport said the link is open, and our `Hello` is sent.
        opened: bool,
        /// The identity a valid `Hello` from the peer proved.
        proven: Option<IdentityId>,
    },
    /// The link is open and a valid `Hello` has arrived.
    Joined(Box<Joined>),
    /// The last attempt failed and the transport holds no link. Open again at `retry_at_ms`.
    Backoff { retry_at_ms: u64 },
}

/// What the client keeps for a joined peer. All of it belongs to the current link and is dropped
/// with it. What the two may send each other of [`PeerReliable::Program`] does not: see
/// [`Peer::allowance`].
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
    /// How the avatar stands still, as this peer is told of it. `None` until there is a pose to
    /// send, and again where the peer is to be told afresh.
    still: Option<Still>,
    /// The newest pose received on this link and its sequence number.
    received: Option<(u16, Pose)>,
    /// What waits to be sent on this link in [`PeerReliable::Program`] messages.
    programs: Programs,
}

/// Since when the local avatar stands still, and where. See the crate docs under *Standing still*.
struct Still {
    /// The pose movement is measured from: the first after the last real movement, and in the
    /// quiet the one that is sent.
    pose: Pose,
    /// When the avatar last really moved.
    since_ms: u64,
    /// The last moment at which the avatar was in that pose, as [`PeerDatagram::Pose::time_ms`].
    until_ms: u64,
    /// The `time_ms` of the last pose sent in the quiet. `None` while there is no quiet.
    told_ms: Option<u64>,
}

/// What waits to be sent to one joined peer with [`Client::send_program`]. It belongs to the
/// link. See the crate docs under *Programs*.
struct Programs {
    /// What waits to be sent, oldest first. A `Scene` is here only while a `Program` is ahead
    /// of it.
    queue: VecDeque<Waiting>,
    /// How many `Program`s are in the queue.
    waiting: usize,
    /// How many bytes of payload they carry together.
    waiting_bytes: usize,
}

/// What the client and one peer have left to send each other of [`PeerReliable::Program`]: the
/// buckets that message defines, for both directions. They are counted for the peer's key, over
/// every link to it and every visit, as [`PeerReliable::Program`] has both ends count.
struct Allowance {
    /// What this client may send the peer: the sender's two buckets.
    sending: Buckets,
    /// What the peer may send this client: the receiver's two buckets.
    receiving: Buckets,
}

impl Allowance {
    /// Everything: all four buckets full, as for a peer the client keeps no count for.
    fn full(now_ms: u64) -> Self {
        Self {
            sending: Buckets::full(PROGRAM_BURST_MS, now_ms),
            receiving: Buckets::full(PROGRAM_BURST_MS.saturating_add(PROGRAM_SLACK_MS), now_ms),
        }
    }

    /// The first time all four buckets are full if nothing is taken from them before then:
    /// from then on this says no more than [`Allowance::full`] does. Not in the future if they
    /// are full already.
    fn full_at_ms(&self) -> u64 {
        self.sending.full_at_ms().max(self.receiving.full_at_ms())
    }
}

/// A message that waits for its turn on a link's `ctl` channel.
enum Waiting {
    /// A [`PeerReliable::Program`] with this payload. It goes when the sender's buckets hold
    /// enough for it.
    Program(Vec<u8>),
    /// A [`PeerReliable::Scene`] naming this manifest. It costs nothing and goes as soon as
    /// nothing is ahead of it.
    Scene(Option<BlobRef>),
}

/// The two buckets [`PeerReliable::Program`] defines, for one direction between the client and
/// one peer: one of messages and one of payload bytes. Each fills at its rate up to what that
/// rate gives in `holds_ms`. Levels are kept in thousandths, so that a rate per second adds a
/// whole number for each millisecond and nothing is lost to rounding however often the buckets
/// are filled.
struct Buckets {
    /// Thousandths of a message.
    messages: u64,
    /// Thousandths of a byte.
    bytes: u64,
    /// When the levels were last brought up to date.
    at_ms: u64,
    /// How much of each rate a bucket holds, as a time.
    holds_ms: u64,
}

impl Buckets {
    /// Two full buckets that each hold `holds_ms` of their rate.
    fn full(holds_ms: u32, now_ms: u64) -> Self {
        let holds_ms = u64::from(holds_ms);
        Self {
            messages: u64::from(PROGRAM_MESSAGES_PER_S) * holds_ms,
            bytes: u64::from(PROGRAM_BYTES_PER_S) * holds_ms,
            at_ms: now_ms,
            holds_ms,
        }
    }

    /// Adds what the time since the last call gives. A clock that went back gives nothing.
    fn fill(&mut self, now_ms: u64) {
        let elapsed = now_ms.saturating_sub(self.at_ms);
        self.at_ms = now_ms;
        let add = |level: u64, rate: u32| {
            let rate = u64::from(rate);
            level.saturating_add(rate.saturating_mul(elapsed)).min(rate * self.holds_ms)
        };
        self.messages = add(self.messages, PROGRAM_MESSAGES_PER_S);
        self.bytes = add(self.bytes, PROGRAM_BYTES_PER_S);
    }

    /// What a message with a payload of `len` bytes takes from each bucket, in thousandths.
    fn cost(len: usize) -> (u64, u64) {
        (1000, len as u64 * 1000)
    }

    /// Takes what such a message costs if both buckets hold it at `now_ms`, and says whether
    /// they did.
    fn take(&mut self, len: usize, now_ms: u64) -> bool {
        self.fill(now_ms);
        let (message, bytes) = Self::cost(len);
        let enough = self.messages >= message && self.bytes >= bytes;
        if enough {
            self.messages -= message;
            self.bytes -= bytes;
        }
        enough
    }

    /// The first time both buckets are full if nothing is taken from them before then. Not in
    /// the future if they are full already.
    fn full_at_ms(&self) -> u64 {
        let wait = |level: u64, rate: u32| {
            let rate = u64::from(rate);
            (rate * self.holds_ms).saturating_sub(level).div_ceil(rate)
        };
        let (messages, bytes) = (wait(self.messages, PROGRAM_MESSAGES_PER_S), wait(self.bytes, PROGRAM_BYTES_PER_S));
        self.at_ms.saturating_add(messages.max(bytes))
    }

    /// The first time both buckets hold what such a message costs. Not in the future if they do
    /// already.
    fn ready_at_ms(&self, len: usize) -> u64 {
        let (message, bytes) = Self::cost(len);
        let wait = |cost: u64, level: u64, rate: u32| cost.saturating_sub(level).div_ceil(u64::from(rate));
        let messages = wait(message, self.messages, PROGRAM_MESSAGES_PER_S);
        let bytes = wait(bytes, self.bytes, PROGRAM_BYTES_PER_S);
        self.at_ms.saturating_add(messages.max(bytes))
    }
}

impl Programs {
    /// Nothing waiting, as a new link starts.
    fn new() -> Self {
        Self { queue: VecDeque::new(), waiting: 0, waiting_bytes: 0 }
    }

    /// Sends from the front of the queue for as long as `sending`, the sender's buckets for
    /// this peer, hold enough for the next `Program`. A `Scene` goes as soon as it is at the
    /// front.
    fn release(&mut self, sending: &mut Buckets, key: PeerKey, now_ms: u64, out: &mut VecDeque<ClientOutput>) {
        while let Some(next) = self.queue.front() {
            if let Waiting::Program(payload) = next
                && !sending.take(payload.len(), now_ms)
            {
                return;
            }
            let message = match self.queue.pop_front() {
                Some(Waiting::Program(payload)) => {
                    self.waiting -= 1;
                    self.waiting_bytes -= payload.len();
                    PeerReliable::Program { payload }
                }
                Some(Waiting::Scene(manifest)) => PeerReliable::Scene { manifest },
                None => return,
            };
            out.push_back(ClientOutput::SendReliable { peer: key, message });
        }
    }

    /// When [`Programs::release`] next has something to send: when `sending` holds enough for
    /// the `Program` at the front of the queue. `None` if nothing waits.
    fn due_ms(&self, sending: &Buckets) -> Option<u64> {
        match self.queue.front()? {
            Waiting::Program(payload) => Some(sending.ready_at_ms(payload.len())),
            Waiting::Scene(_) => Some(sending.at_ms),
        }
    }

    /// The peer is no longer the other end of a visit: every `Program` that waits is dropped.
    /// A `Scene` that waited behind one is sent now.
    fn end_visit(&mut self, key: PeerKey, out: &mut VecDeque<ClientOutput>) {
        for waiting in std::mem::take(&mut self.queue) {
            if let Waiting::Scene(manifest) = waiting {
                let message = PeerReliable::Scene { manifest };
                out.push_back(ClientOutput::SendReliable { peer: key, message });
            }
        }
        self.waiting = 0;
        self.waiting_bytes = 0;
    }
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
                host_pose_m: config.host_pose_m.map(|(at, away)| (at, away.max(at))),
            },
            identity,
            key,
            pose: None,
            pose_at_ms: 0,
            nodes: BTreeMap::new(),
            peers: BTreeMap::new(),
            world: Vec::new(),
            wanted: None,
            blocks: BTreeMap::new(),
            visits: BTreeMap::new(),
            at_box: BTreeSet::new(),
            ask_at_ms: BTreeMap::new(),
            signal_floor: None,
            allowances: BTreeMap::new(),
            outputs: VecDeque::new(),
            relay_events: VecDeque::new(),
            relay_upload: relay::Upload::default(),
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
                blocks: BTreeMap::new(),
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
            (NodeToClient::Signal { from, signal }, Stage::Ready(_)) => self.accept_signal(node, from, signal, now_ms),
            (NodeToClient::Relay { from, frame }, Stage::Ready(_)) => self.receive_relay(node, from, frame, now_ms),
            (NodeToClient::RelayBusy { peer, attempt }, Stage::Ready(_)) => self.relay_busy(node, peer, attempt),
            (NodeToClient::Blocks { updates, gone }, Stage::Ready(_)) => {
                self.apply_blocks(node, updates, gone);
                self.service_visits(now_ms);
            }
            (NodeToClient::Visiting { host }, Stage::Ready(_)) => self.visit_answered(node, host, None, now_ms),
            (NodeToClient::VisitRefused { host, reason }, Stage::Ready(_)) => {
                self.visit_answered(node, host, Some(reason), now_ms);
            }
            (NodeToClient::VisitEnded { host }, Stage::Ready(_)) => self.visit_ended(node, host, now_ms),
            (NodeToClient::VisitorJoined { peer }, Stage::Ready(_)) => {
                // See the crate docs under *Visiting*: one that arrives while the node holds no
                // claim is ignored, and one for a block that has its cap of visitors already is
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
                    self.settle_programs();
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
                | NodeToClient::Relay { .. }
                | NodeToClient::RelayBusy { .. }
                | NodeToClient::Blocks { .. }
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
        if payload.starts_with(mv_proto::RELAY_PREFIX) {
            return; // Only the Noise state machine may sign relay handshakes.
        }
        let _ = self.send_signal(node, peer, payload, now_ms);
    }

    fn send_signal(&mut self, node: NodeSlot, peer: PeerKey, payload: Vec<u8>, now_ms: u64) -> Option<[u8; 64]> {
        let entry = self.peers.get_mut(&peer).expect("introduced");
        let counter = match entry.signal_sent {
            Some(u64::MAX) => return None,
            Some(last) => now_ms.max(last + 1),
            None => now_ms,
        };
        entry.signal_sent = Some(counter);
        let signature = self.identity.key.sign(DOMAIN_SIGNAL, &signal_message(&self.key, &peer, counter, &payload));
        let tag = signature.0.0;
        let message = ClientToNode::Signal { to: peer, signal: Signal { counter, payload, signature } };
        self.outputs.push_back(ClientOutput::SendNode { node, message });
        Some(tag)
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
            let at_box = self.at_box.contains(&peer);
            entry.join(peer, identity, self.pose.as_ref(), self.pose_at_ms, at_box, now_ms, &mut self.outputs);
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
    ///
    /// A [`PeerReliable::Program`] from a peer that is not joined is dropped in the same way.
    /// From a joined peer it is counted against what [`PeerReliable::Program`] allows a
    /// receiver to be sent, and one beyond that, or with a payload longer than
    /// [`MAX_PROGRAM_PAYLOAD_LEN`], closes the link as [`Client::link_protocol_error`] does. One
    /// within it is passed up unread as [`ClientEvent::PeerProgram`] if the peer is the other
    /// end of a visit now, and is dropped if it is not (see the crate docs under *Programs*).
    /// The count is the peer's and not the link's: what the peer sent on the links before
    /// this one counts as if it had come on this one.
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
                    let at_box = self.at_box.contains(&peer);
                    entry.join(peer, identity, self.pose.as_ref(), self.pose_at_ms, at_box, now_ms, &mut self.outputs);
                }
            }
            PeerReliable::Scene { manifest } => {
                if self.is_joined(peer) {
                    self.outputs.push_back(ClientOutput::Event(ClientEvent::PeerScene { peer, manifest }));
                }
            }
            PeerReliable::Program { payload } => {
                let visit = self.shares_visit(peer);
                let Some(entry) = self.peers.get_mut(&peer) else { return };
                if !matches!(entry.link, Link::Joined(_)) {
                    return;
                }
                // Counted first, whoever the peer is to this client, and against what the peer
                // has left whatever link it came on: see `PeerReliable::Program`.
                let allowed =
                    payload.len() <= MAX_PROGRAM_PAYLOAD_LEN && entry.allowance.receiving.take(payload.len(), now_ms);
                if !allowed {
                    entry.fail(peer, true, &self.timing, now_ms, &mut self.outputs);
                } else if visit {
                    self.outputs.push_back(ClientOutput::Event(ClientEvent::PeerProgram { peer, payload }));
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
                // Whoever draws the pose or measures from it counts on numbers.
                let placed = [Some(pose.head), pose.left_hand, pose.right_hand].into_iter().flatten();
                let turned = placed.flat_map(|at| at.position.into_iter().chain(at.rotation));
                if !turned.chain(pose.position).chain(pose.velocity).all(f32::is_finite) {
                    return;
                }
                let Some(entry) = self.peers.get_mut(&peer) else { return };
                let Link::Joined(joined) = &mut entry.link else { return };
                if joined.received.is_some_and(|(last, _)| !sequence_newer(sequence, last)) {
                    return;
                }
                joined.received = Some((sequence, pose));
                self.outputs.push_back(ClientOutput::Event(ClientEvent::PeerPose { peer, pose, time_ms, interval_ms }));
                entry.refresh_interval(self.pose.as_ref(), self.at_box.contains(&peer));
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
    /// Call it at every step, also with a pose that has not changed: that the avatar still stands
    /// there is news to whoever draws it, and what makes its next movement begin on time (see the
    /// crate docs under *Standing still*).
    ///
    /// Sends whatever the new pose makes due: an [`ClientToNode::Announce`] to each node the
    /// avatar has moved far enough from, a [`PeerDatagram::Pose`] to each joined peer whose
    /// interval has passed, and a [`ClientToNode::Visit`] or [`ClientToNode::Leave`] for each
    /// block the avatar has come near or gone away from.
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
        // Every interval is worked out again below, so which hosts this changed does not matter.
        self.settle_boxes();
        for (key, peer) in &mut self.peers {
            peer.refresh_interval(Some(&pose), self.at_box.contains(key));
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
    /// It also says whose word about a block counts. With a list set, a [`Block`] listed by a
    /// node that does not arbitrate the cell of its box does not count; with none, every block
    /// a node lists is taken (see the crate docs under *Whose word about a block counts*). This
    /// applies at once and both ways to what the nodes have listed already. A block that no
    /// longer counts is reported gone, and a visit to it, or one asked of a node whose listing
    /// no longer counts, is left and reported over. A block that counts now is reported seen. A
    /// visit that this makes due is asked for by the next [`Client::tick`], which
    /// [`Client::next_deadline_ms`] then says is due, and so is a pose that this makes due
    /// because the interval to a host changed with the visit or with the block's box.
    pub fn set_world(&mut self, nodes: Vec<NodeId>) {
        self.world = nodes;
        let listed: BTreeSet<PeerKey> = self.nodes.values().flat_map(|node| node.blocks.keys()).copied().collect();
        for host in listed {
            self.reconcile_block(host);
        }
        self.settle_visits(None);
        self.refresh_hosts(None);
    }

    /// Host a block in this box, or change the block being hosted to it. See the crate docs
    /// under *Hosting*, and [`ClientToNode::Claim`] for the rules a node applies.
    ///
    /// Bounds that fail [`BlockBounds::check`], and bounds in a cell no node of the world's list
    /// arbitrates (the list is empty), are refused here with [`ClientEvent::BlockRefused`] and
    /// change nothing. Otherwise the claim goes to the node that arbitrates the cell, now if the
    /// client is signed in to it and when it next is if not. If the block being hosted is held
    /// by another node, it is released first, as the protocol asks: such a move is not one step,
    /// and if the new claim is refused nothing is left.
    ///
    /// A node keeps a claim for as long as the session lasts, and a session lasts only while the
    /// client announces (see [`ClientToNode::Announce`]). The client announces nothing until
    /// [`Client::set_pose`] has been called, so the session, and the claim with it, only stays
    /// alive once it has: a host needs a pose, wherever its avatar is.
    pub fn claim(&mut self, bounds: BlockBounds, max_visitors: u16, now_ms: u64) {
        let refuse = |reason| ClientOutput::Event(ClientEvent::BlockRefused { bounds, reason });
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
    /// having left ([`ClientEvent::VisitorLeft`]) and nothing else. What waited to be sent to
    /// them with [`Client::send_program`] is dropped.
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
        self.settle_programs();
    }

    /// The block the application asked to host with [`Client::claim`], if that still stands.
    pub fn hosting(&self) -> Option<Hosting> {
        let wanted = self.wanted?;
        let live = self.nodes.values().any(|node| node.id == wanted.owner && node.held == Some(wanted.claim));
        Some(Hosting { bounds: wanted.claim.bounds, max_visitors: wanted.claim.max_visitors, live })
    }

    /// Every block the nodes currently list, sorted by host. The client's own is not among them.
    pub fn blocks(&self) -> Vec<Block> {
        self.blocks.values().copied().collect()
    }

    /// Every block the client visits, is asking to visit or waits to ask for, sorted by host.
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

    /// The visitors of the block this client hosts, sorted by key.
    pub fn visitors(&self) -> Vec<PeerKey> {
        let all: BTreeSet<PeerKey> = self.nodes.values().flat_map(|node| &node.visitors).copied().collect();
        all.into_iter().collect()
    }

    /// Whether `peer` is a visitor of the block this client hosts: [`ClientEvent::VisitorJoined`]
    /// was reported for it and [`ClientEvent::VisitorLeft`] has not been since. The same as
    /// finding it in [`Client::visitors`], without building the list.
    pub fn is_visitor(&self, peer: PeerKey) -> bool {
        self.nodes.values().any(|node| node.visitors.contains(&peer))
    }

    /// Whether the client is a visitor of the block `host` hosts: [`ClientEvent::VisitStarted`]
    /// was reported for it and [`ClientEvent::VisitOver`] has not been since. The same as
    /// finding it in [`Client::visits`] as [`VisitStatus::Visiting`], without building the list.
    pub fn is_visiting(&self, host: PeerKey) -> bool {
        self.visits.get(&host).is_some_and(|visit| matches!(visit.state, VisitState::In(_)))
    }

    /// Whether `peer` is the other end of a visit: a visitor of the block this client hosts, or
    /// the host of a block this client is a visitor of. It is what [`PeerReliable::Program`]
    /// asks of the two ends, beside the link.
    fn shares_visit(&self, peer: PeerKey) -> bool {
        self.is_visitor(peer) || self.is_visiting(peer)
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
    /// check that it hosts a block or that the peer is a visitor of it (see the crate docs
    /// under *Content*).
    ///
    /// It is sent at once, unless payloads handed to [`Client::send_program`] for this peer
    /// are still waiting. Then it takes its place behind them and goes out when the last of
    /// them has, or at once if they are dropped because the visit ends, so that a `Scene`
    /// keeps its order among `Program`s as [`PeerReliable::Program`] says it does. It counts
    /// as sent here either way. Like them it is lost if the link closes first.
    pub fn send_scene(&mut self, peer: PeerKey, manifest: Option<BlobRef>, now_ms: u64) -> bool {
        let Some(entry) = self.peers.get_mut(&peer) else { return false };
        let Link::Joined(joined) = &mut entry.link else { return false };
        joined.programs.queue.push_back(Waiting::Scene(manifest));
        joined.programs.release(&mut entry.allowance.sending, peer, now_ms, &mut self.outputs);
        true
    }

    /// Takes `payload` to send `peer` as a [`PeerReliable::Program`]: bytes of a block's
    /// program, which the client does not read. See the crate docs under *Programs*.
    ///
    /// The peer must be joined and the other end of a visit: a visitor of the block this client
    /// hosts ([`Client::is_visitor`]), or the host of a block this client is a visitor of
    /// ([`Client::is_visiting`]). The payload is then put behind those already waiting for that
    /// peer, and the queue is sent from as far as the rates of [`PeerReliable::Program`] allow
    /// at `now_ms`: a payload for a peer that has been sent little of late goes out before
    /// this returns. The rest goes out from [`Client::tick`], and [`Client::next_deadline_ms`]
    /// says when. What the rates allow is counted for the peer over every link to it, so a new
    /// link allows no more than the time since the last message does.
    ///
    /// The answer says whether the payload was taken. One that was not is not kept, and
    /// nothing else changes.
    pub fn send_program(&mut self, peer: PeerKey, payload: Vec<u8>, now_ms: u64) -> ProgramSend {
        if payload.len() > MAX_PROGRAM_PAYLOAD_LEN {
            return ProgramSend::TooLong;
        }
        if !self.shares_visit(peer) {
            return ProgramSend::NotLinked;
        }
        let Some(entry) = self.peers.get_mut(&peer) else { return ProgramSend::NotLinked };
        let Link::Joined(joined) = &mut entry.link else { return ProgramSend::NotLinked };
        let (programs, sending) = (&mut joined.programs, &mut entry.allowance.sending);
        // What the time since the last tick allows goes first, so that a caller that ticks
        // late is not told the queue is full when it need not be.
        programs.release(sending, peer, now_ms, &mut self.outputs);
        if programs.waiting >= PROGRAM_QUEUE_MESSAGES || programs.waiting_bytes + payload.len() > PROGRAM_QUEUE_BYTES {
            return ProgramSend::Full;
        }
        programs.waiting += 1;
        programs.waiting_bytes += payload.len();
        programs.queue.push_back(Waiting::Program(payload));
        programs.release(sending, peer, now_ms, &mut self.outputs);
        ProgramSend::Queued
    }

    /// Tell every node Bye and close every link. Outputs the messages; the caller then
    /// disconnects.
    ///
    /// Sends [`ClientToNode::Bye`] to each signed-in node, closes each link the transport holds,
    /// and reports [`ClientEvent::PeerLeft`] for each joined peer, [`ClientEvent::BlockGone`]
    /// for each block, [`ClientEvent::VisitOver`] for each visit the application was told of and
    /// [`ClientEvent::VisitorLeft`] for each visitor. Afterwards the client holds no node
    /// connection, no peer, no block and no visit. It keeps its pose, what it wants to host,
    /// when it may next ask each host it asked lately for a visit, and what it and each peer
    /// have left to send each other of [`PeerReliable::Program`] where that is not everything
    /// (see the crate docs under *Programs*), and can be connected again.
    pub fn leave(&mut self, now_ms: u64) {
        for (slot, mut node) in std::mem::take(&mut self.nodes) {
            if matches!(node.stage, Stage::Ready(_)) {
                self.outputs.push_back(ClientOutput::SendNode { node: slot, message: ClientToNode::Bye });
            }
            node.forget_visitors(&mut self.outputs);
        }
        for (host, visit) in std::mem::take(&mut self.visits) {
            visit.over(host, &mut self.outputs);
        }
        self.at_box.clear();
        self.relay_upload = relay::Upload::default();
        for (key, peer) in std::mem::take(&mut self.peers) {
            if peer.relay.is_some() {
                self.relay_events.push_back(RelayEvent::Closed(key));
            }
            self.signal_floor = self.signal_floor.max(peer.signal_sent);
            let allowance = peer.forget(key, &mut self.outputs);
            self.remember_allowance(key, allowance, now_ms);
        }
        for host in std::mem::take(&mut self.blocks).into_keys() {
            self.outputs.push_back(ClientOutput::Event(ClientEvent::BlockGone { host }));
        }
    }

    /// Runs everything due at `now_ms`. Safe to call early or late.
    ///
    /// Sends due announces and poses (at most one of each per node or peer, however late the
    /// call), gives up link attempts that passed their deadline, reopens failed links whose
    /// retry time has come, asks for the visits whose time to ask has come, forgets the
    /// hosts it may ask again at once, and sends what waits of [`Client::send_program`] as far
    /// as the time that has passed allows. A late call sends no more of that than a sender
    /// may have saved up (see [`PeerReliable::Program`]). It also forgets what it remembered of
    /// [`PeerReliable::Program`] for each peer that is no longer introduced and whose buckets
    /// would all be full by now. No deadline is set for that: the next call does it.
    pub fn tick(&mut self, now_ms: u64) {
        self.service_relay_upload(now_ms);
        let mut expired = Vec::new();
        let pose = self.pose.as_ref();
        for (slot, node) in &mut self.nodes {
            node.service_announce(*slot, pose, &self.timing, now_ms, &mut self.outputs);
        }
        for (key, peer) in &mut self.peers {
            if peer.relay_request.as_ref().is_some_and(|(_, _, until)| *until <= now_ms) {
                peer.relay_request = None;
            }
            if peer.relay.as_ref().is_some_and(|r| r.expired(now_ms)) {
                expired.push(*key);
            }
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
        for key in expired {
            self.close_relay(key);
        }
        self.service_visits(now_ms);
        self.ask_at_ms.retain(|_, at_ms| *at_ms > now_ms);
        self.settle_programs();
        for (key, peer) in &mut self.peers {
            if let Link::Joined(joined) = &mut peer.link {
                joined.programs.release(&mut peer.allowance.sending, *key, now_ms, &mut self.outputs);
            }
        }
        self.allowances.retain(|_, allowance| allowance.full_at_ms() > now_ms);
    }

    /// The next time `tick` has work to do, if any.
    ///
    /// The earliest of: each node's next announce, each link attempt's deadline, each failed
    /// link's retry time, each joined peer's next pose, each time the next payload that waits
    /// of [`Client::send_program`] may be sent to its peer, and each time the client may ask a
    /// host for a visit again (which is when it asks if the visit is waiting, and when it
    /// forgets the time). A time that is not in the future means `tick` has work now.
    pub fn next_deadline_ms(&self) -> Option<u64> {
        let pose = self.pose.as_ref();
        let nodes = self.nodes.values().filter_map(|node| node.announce_due_ms(pose, &self.timing));
        let peers = self.peers.values().filter_map(|peer| match &peer.link {
            Link::Connecting { deadline_ms, .. } => Some(*deadline_ms),
            Link::Backoff { retry_at_ms } => Some(*retry_at_ms),
            Link::Joined(joined) => {
                let program = joined.programs.due_ms(&peer.allowance.sending);
                pose.map(|_| joined.pose_due_ms()).into_iter().chain(program).min()
            }
        });
        let asks = self.ask_at_ms.values().copied();
        // A visit that waits with no time set is asked for by the next `tick`.
        let waiting = self.visits.iter().filter_map(|(host, visit)| {
            (visit.state == VisitState::Waiting && !self.ask_at_ms.contains_key(host)).then_some(0)
        });
        let relays = self.peers.values().filter_map(|p| p.relay.as_ref()?.deadline);
        nodes.chain(peers).chain(asks).chain(waiting).chain(relays).chain(self.relay_upload.deadline()).min()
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
    /// drops the node's introductions, its blocks, the claim it held for this client and that
    /// claim's visitors. The visits asked of it are over; one to a block another node still
    /// lists waits to be asked of that node.
    fn lose_node(&mut self, slot: NodeSlot, reason: NodeLostReason, disconnect: bool, now_ms: u64) {
        let Some(mut node) = self.nodes.remove(&slot) else { return };
        self.outputs.push_back(ClientOutput::Event(ClientEvent::NodeLost { node: slot, reason }));
        if disconnect {
            self.outputs.push_back(ClientOutput::DisconnectNode { node: slot });
        }
        for peer in std::mem::take(&mut node.introductions).into_keys() {
            self.stop_relay_on(slot, peer);
            self.reconcile(peer, now_ms);
        }
        for host in std::mem::take(&mut node.blocks).into_keys() {
            self.reconcile_block(host);
        }
        for (host, visit) in &mut self.visits {
            if visit.state.node() == Some(slot) {
                visit.end(*host, &mut self.outputs);
            }
        }
        node.forget_visitors(&mut self.outputs);
        self.settle_programs();
        // See `ClientEvent::BlockSuspended`: whatever claim the node held is lost, also when it
        // is not the one wanted now because a change to it was unanswered.
        if let Some(wanted) = self.wanted
            && wanted.owner == node.id
            && node.held.is_some()
        {
            self.outputs.push_back(ClientOutput::Event(ClientEvent::BlockSuspended));
        }
        // The visits to blocks nobody lists any more are dropped, and a block another node
        // still lists is asked for there when its host may be asked again.
        self.service_visits(now_ms);
    }

    /// The hosts of the blocks the client should be visiting, asking to visit or waiting to ask
    /// for now: those the avatar is near, the nearest first, up to [`ClientConfig::max_visits`].
    /// With each comes how far the avatar may go before the visit is left, going by where it is now.
    ///
    /// A block that is not among the visits yet is near if the avatar comes within
    /// [`ClientConfig::visit_enter_m`] of it in the next [`VISIT_AHEAD_S`], and one that is while
    /// the avatar is within its [`Visit::leave_m`]. A visit the client holds on a node ranks
    /// as the difference between the two distances of [`ClientConfig`] nearer than it is, so that
    /// two blocks about equally far away do not keep taking each other's place (see the crate docs
    /// under *Visiting*).
    fn wanted_visits(&self) -> Vec<(PeerKey, f32)> {
        let Some(pose) = &self.pose else { return Vec::new() };
        let advantage = self.timing.visit_leave_m - self.timing.visit_enter_m;
        let mut near: Vec<(f32, PeerKey, f32)> = self
            .blocks
            .values()
            .filter_map(|block| {
                let apart = block.bounds.distance_to(pose.position);
                let ahead = nearest_ahead(&block.bounds, pose);
                let visit = self.visits.get(&block.host);
                let in_reach = match visit {
                    Some(visit) => apart <= visit.leave_m,
                    None => ahead <= self.timing.visit_enter_m,
                };
                let held = visit.is_some_and(|visit| visit.state.node().is_some());
                let rank = if held { ahead - advantage } else { ahead };
                let leave_m = apart.max(self.timing.visit_enter_m) + advantage;
                in_reach.then_some((rank, block.host, leave_m))
            })
            .collect();
        near.sort_by(|a, b| a.0.total_cmp(&b.0).then(a.1.cmp(&b.1)));
        near.truncate(self.timing.max_visits);
        near.into_iter().map(|(_, host, leave_m)| (host, leave_m)).collect()
    }

    /// Brings the visits in line with where the avatar is and which blocks are listed, and asks
    /// for those whose time to ask has come. See the crate docs under *Visiting*.
    fn service_visits(&mut self, now_ms: u64) {
        if self.visits.is_empty() && self.blocks.is_empty() {
            return;
        }
        self.settle_visits(Some(now_ms));
        self.ask_visits(now_ms);
        self.refresh_hosts(Some(now_ms));
    }

    /// Works out again which hosts' boxes the avatar is at (see [`ClientConfig::host_pose_m`])
    /// and returns the hosts for which that changed. A host is in while the client is a visitor
    /// of its block and the avatar is near enough to the box as the block is listed: within the
    /// first distance to come in, and within the second to stay in.
    fn settle_boxes(&mut self) -> Vec<PeerKey> {
        let mut at_box = BTreeSet::new();
        if let (Some((at, away)), Some(pose)) = (self.timing.host_pose_m, &self.pose) {
            for (host, visit) in &self.visits {
                let reach = if self.at_box.contains(host) { away } else { at };
                if matches!(visit.state, VisitState::In(_))
                    && self.blocks.get(host).is_some_and(|block| block.bounds.distance_to(pose.position) <= reach)
                {
                    at_box.insert(*host);
                }
            }
        }
        let changed = at_box.symmetric_difference(&self.at_box).copied().collect();
        self.at_box = at_box;
        changed
    }

    /// Brings the interval of the poses sent to each host in line with whether the avatar is at
    /// its box, after something that can change that other than the avatar moving: a visit
    /// began or ended, or a block's box changed. A change of interval makes a pose due at once.
    /// It is sent here, or with no `now_ms` by the next [`Client::tick`].
    fn refresh_hosts(&mut self, now_ms: Option<u64>) {
        for host in self.settle_boxes() {
            let Some(entry) = self.peers.get_mut(&host) else { continue };
            entry.refresh_interval(self.pose.as_ref(), self.at_box.contains(&host));
            if let (Link::Joined(joined), true) = (&mut entry.link, self.at_box.contains(&host)) {
                // The host hears of the visit from the node, and may have had no use for the
                // poses it was sent before that.
                joined.still = None;
            }
            if let Some(now_ms) = now_ms {
                entry.service_pose(host, self.pose.as_ref(), self.pose_at_ms, now_ms, &mut self.outputs);
            }
        }
    }

    /// Drops what waits to be sent with [`Client::send_program`] to every peer that is no
    /// longer the other end of a visit. Called wherever a visit or a visitor may have ended,
    /// so that nothing taken for one visit is sent in the next.
    fn settle_programs(&mut self) {
        for (key, peer) in &mut self.peers {
            let Link::Joined(joined) = &mut peer.link else { continue };
            if joined.programs.queue.is_empty() {
                continue;
            }
            let visitor = self.nodes.values().any(|node| node.visitors.contains(key));
            let visiting = self.visits.get(key).is_some_and(|visit| matches!(visit.state, VisitState::In(_)));
            if !visitor && !visiting {
                joined.programs.end_visit(*key, &mut self.outputs);
            }
        }
    }

    /// The part of [`Client::service_visits`] that sends no [`ClientToNode::Visit`], in three
    /// steps. A visit held on a node that no longer lists the block is left there: it is over,
    /// and waits to be asked of a node that does. Then the visits to blocks the client should
    /// no longer be visiting are dropped, each one it holds on a node with a
    /// [`ClientToNode::Leave`]. Last, a visit is started, waiting to be asked for, to each block
    /// the client should be visiting and is not.
    ///
    /// `now_ms` is the time when a node's message may have brought this about, and `None` when
    /// a change of the world's list did ([`Client::set_world`] has no clock). Only a node that
    /// takes a block away has ended the visit, and so starts the wait of the first step.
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
                // The node took the block away, which ends a visit as `VisitEnded` does (see
                // `NodeToClient::Blocks`), so the wait counts from here in the same way.
                if let Some(now_ms) = now_ms {
                    self.ask_at_ms.insert(*host, now_ms.saturating_add(self.timing.visit_retry_ms));
                }
            }
        }
        let wanted = self.wanted_visits();
        let unwanted: Vec<PeerKey> =
            self.visits.keys().filter(|host| !wanted.iter().any(|(near, _)| near == *host)).copied().collect();
        for host in unwanted {
            let Some(visit) = self.visits.remove(&host) else { continue };
            if let Some(slot) = visit.state.node()
                && let Some(node) = self.nodes.get_mut(&slot)
            {
                node.leave(slot, host, &mut self.outputs);
            }
            visit.over(host, &mut self.outputs);
        }
        for (host, leave_m) in wanted {
            let visit = self.visits.entry(host);
            let visit = visit.or_insert(Visit { state: VisitState::Waiting, refused: None, leave_m });
            visit.leave_m = visit.leave_m.min(leave_m);
        }
        self.settle_programs();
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
            // See the crate docs: the node on the lowest slot that lists the block is asked.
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
        // A visit that was refused no longer holds its place against a block about as near.
        self.service_visits(now_ms);
    }

    /// Handles [`NodeToClient::VisitEnded`]: the visit is over, and is asked for again later if
    /// the block is still listed and near. One that does not match a visit the client believes
    /// it is on is about a visit it has left already, and is ignored. That includes a visit
    /// that was over when the node listed the block gone: its wait started then.
    fn visit_ended(&mut self, slot: NodeSlot, host: PeerKey, now_ms: u64) {
        let Some(visit) = self.visits.get_mut(&host).filter(|visit| visit.state == VisitState::In(slot)) else {
            return;
        };
        visit.end(host, &mut self.outputs);
        self.ask_at_ms.insert(host, now_ms.saturating_add(self.timing.visit_retry_ms));
        // A visit that waits no longer holds its place against a block about as near.
        self.service_visits(now_ms);
    }

    /// Applies one [`NodeToClient::Blocks`] from a signed-in node: first the updates, then the
    /// gone list, so a block named in both ends up gone.
    ///
    /// An update the node should not have sent because its host is this client or its bounds
    /// are not allowed lists nothing, and since an update replaces what the node told before
    /// about the same host, that goes too. An update for a cell the node does not arbitrate
    /// replaces what was told before in the same way. It is kept and does not count (see
    /// [`Node::listed`]).
    fn apply_blocks(&mut self, slot: NodeSlot, updates: Vec<Block>, gone: Vec<PeerKey>) {
        let Some(node) = self.nodes.get_mut(&slot) else { return };
        let mut touched = Vec::with_capacity(updates.len() + gone.len());
        for block in updates {
            let allowed = block.host != self.key && block.bounds.check().is_ok();
            let changed = match allowed {
                true => node.blocks.insert(block.host, block) != Some(block),
                false => node.blocks.remove(&block.host).is_some(),
            };
            if changed {
                touched.push(block.host);
            }
        }
        for host in gone {
            if node.blocks.remove(&host).is_some() {
                touched.push(host);
            }
        }
        for host in touched {
            self.reconcile_block(host);
        }
    }

    /// Brings what the application has been told about one block in line with what the nodes
    /// list now.
    fn reconcile_block(&mut self, host: PeerKey) {
        let listed = self.nodes.values().find_map(|node| node.listed(&host, &self.world)).copied();
        let event = match listed {
            Some(block) if self.blocks.insert(host, block) != Some(block) => ClientEvent::BlockSeen { block },
            None if self.blocks.remove(&host).is_some() => ClientEvent::BlockGone { host },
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
    fn claim_answered(&mut self, slot: NodeSlot, bounds: BlockBounds, refusal: Option<ClaimRefusal>, now_ms: u64) {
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
            None => ClientEvent::BlockLive { bounds },
            Some(reason) => {
                self.wanted = node.held.map(|claim| Wanted { claim, owner: wanted.owner });
                ClientEvent::BlockRefused { bounds, reason }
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
            if !self.nodes[&slot].introductions.contains_key(&peer) {
                self.stop_relay_on(slot, peer);
            }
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
                let allowance = entry.forget(peer, &mut self.outputs);
                self.remember_allowance(peer, allowance, now_ms);
            }
            return;
        };
        match self.peers.get_mut(&peer) {
            Some(entry) => {
                if entry.flags != flags {
                    entry.flags = flags;
                    entry.refresh_interval(self.pose.as_ref(), self.at_box.contains(&peer));
                    entry.service_pose(peer, self.pose.as_ref(), self.pose_at_ms, now_ms, &mut self.outputs);
                }
            }
            None => {
                let mut entry = Peer {
                    flags,
                    link: Link::Backoff { retry_at_ms: now_ms },
                    signal_sent: self.signal_floor,
                    signal_accepted: None,
                    relay_accepted: None,
                    relay_request: None,
                    relay: None,
                    // Where the two stood when the peer was forgotten, if that is remembered.
                    allowance: self.allowances.remove(&peer).unwrap_or_else(|| Allowance::full(now_ms)),
                };
                entry.open(peer, &self.key, &self.timing, now_ms, &mut self.outputs);
                self.peers.insert(peer, entry);
            }
        }
    }

    /// Keeps what the client and a peer it forgets at `now_ms` have left to send each other of
    /// [`PeerReliable::Program`], for when the peer is introduced again. See the crate docs
    /// under *Programs*.
    ///
    /// An allowance that is full says nothing and is not kept. With more than
    /// [`PROGRAM_PEERS_REMEMBERED`] kept, the one that would be full soonest is dropped: of all
    /// of them, its peer gains the least by being counted afresh.
    fn remember_allowance(&mut self, peer: PeerKey, allowance: Allowance, now_ms: u64) {
        if allowance.full_at_ms() <= now_ms {
            return;
        }
        self.allowances.insert(peer, allowance);
        if self.allowances.len() > PROGRAM_PEERS_REMEMBERED {
            let soonest = self.allowances.iter().min_by_key(|(_, allowance)| allowance.full_at_ms());
            if let Some(key) = soonest.map(|(key, _)| *key) {
                self.allowances.remove(&key);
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
    ///
    /// Only the first such signal of an attempt does that. Were every signal to give the attempt
    /// its whole timeout again, a peer that signals now and then and never opens the link would
    /// keep the attempt, and what the transport holds for it, for as long as it liked. So a link
    /// that does not open is given up at most one [`ClientConfig::link_timeout_ms`] after the
    /// first signal of its attempt, whatever arrives after it.
    fn accept_signal(&mut self, node: NodeSlot, from: PeerKey, signal: Signal, now_ms: u64) {
        if signal.payload.len() > MAX_SIGNAL_PAYLOAD_LEN {
            return;
        }
        let Some(entry) = self.peers.get_mut(&from) else { return };
        if signal.payload.starts_with(mv_proto::RELAY_PREFIX) {
            self.accept_relay_signal(node, from, signal, now_ms);
            return;
        }
        if entry.signal_accepted.is_some_and(|last| signal.counter <= last) || signal.verify(&from, &self.key).is_err()
        {
            return;
        }
        entry.signal_accepted = Some(signal.counter);
        if matches!(entry.link, Link::Backoff { .. }) {
            if is_initiator(&self.key, &from) {
                return;
            }
            entry.open(from, &self.key, &self.timing, now_ms, &mut self.outputs);
        } else if let Link::Connecting { deadline_ms, put_off: put_off @ false, opened: false, .. } = &mut entry.link
            && is_initiator(&from, &self.key)
        {
            *deadline_ms = (*deadline_ms).max(now_ms.saturating_add(self.timing.link_timeout_ms));
            *put_off = true;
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
    /// The block of `host` as this node lists it, if the node's word about it counts: by the
    /// world's list of nodes as it is now, it is the node to list a block in that cell (see
    /// [`arbitrates`]).
    fn listed(&self, host: &PeerKey, world: &[NodeId]) -> Option<&Block> {
        self.blocks.get(host).filter(|block| arbitrates(self.id, block, world))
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
            put_off: false,
            opened: false,
            proven: None,
        };
        out.push_back(ClientOutput::OpenLink { peer: key, initiator: is_initiator(me, &key) });
    }

    /// The link is open and the peer's `Hello` proved `identity`: the peer is joined, and its
    /// first pose goes out at once if there is one to send. `at_box` is as for
    /// [`Peer::refresh_interval`].
    #[allow(clippy::too_many_arguments)]
    fn join(
        &mut self,
        key: PeerKey,
        identity: IdentityId,
        pose: Option<&Pose>,
        pose_at_ms: u64,
        at_box: bool,
        now_ms: u64,
        out: &mut VecDeque<ClientOutput>,
    ) {
        self.link = Link::Joined(Box::new(Joined {
            identity,
            since_ms: now_ms,
            next_sequence: 0,
            sent_at_ms: None,
            interval_ms: POSE_INTERVAL_SLOWEST_MS.max(1),
            still: None,
            received: None,
            programs: Programs::new(),
        }));
        out.push_back(ClientOutput::Event(ClientEvent::PeerJoined { peer: key, identity }));
        self.refresh_interval(pose, at_box);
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
    /// peer left if it had joined. Returns the one thing that outlives the peer: what the two
    /// have left to send each other of [`PeerReliable::Program`].
    fn forget(self, key: PeerKey, out: &mut VecDeque<ClientOutput>) -> Allowance {
        match self.link {
            Link::Connecting { .. } => out.push_back(ClientOutput::CloseLink { peer: key }),
            Link::Joined(_) => {
                out.push_back(ClientOutput::CloseLink { peer: key });
                out.push_back(ClientOutput::Event(ClientEvent::PeerLeft { peer: key }));
            }
            Link::Backoff { .. } => {}
        }
        self.allowance
    }

    /// Works out the interval between poses to a joined peer again, as [`PeerDatagram::Pose`]
    /// defines it: `mv_interest::pose_interval_ms` for the distance between the two avatars if a
    /// node flagged [`PeerUpdate::send`] and the peer's position is known, the slowest interval
    /// otherwise. `at_box` says that the exception of [`PeerDatagram::Pose`] applies: the peer
    /// hosts a block the client is a visitor of and the avatar is at its box (see
    /// [`ClientConfig::host_pose_m`]), so the interval is the fastest whatever the rest says.
    /// Called whenever any of these changes. A change of interval makes a pose due at once, as
    /// [`PeerDatagram::Pose`] asks; the caller sends it with `service_pose`.
    fn refresh_interval(&mut self, pose: Option<&Pose>, at_box: bool) {
        let Link::Joined(joined) = &mut self.link else { return };
        let apart = match (pose, joined.received) {
            (Some(own), Some((_, theirs))) if self.flags.send => Some(distance(own.position, theirs.position)),
            _ => None,
        };
        let interval_ms = match apart {
            _ if at_box => pose_interval_fastest_ms(),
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
    /// the call, but for the pose that goes ahead of the first after a quiet. `pose_at_ms` is when
    /// the pose was set: the pose says where the avatar was then, not where it is as this is sent.
    fn service_pose(
        &mut self,
        key: PeerKey,
        pose: Option<&Pose>,
        pose_at_ms: u64,
        now_ms: u64,
        out: &mut VecDeque<ClientOutput>,
    ) {
        let (Link::Joined(joined), Some(pose)) = (&mut self.link, pose) else { return };
        let moved_from = match &mut joined.still {
            Some(still) if stands(&still.pose, pose) => {
                still.until_ms = pose_at_ms;
                None
            }
            still => still.replace(Still { pose: *pose, since_ms: now_ms, until_ms: pose_at_ms, told_ms: None }),
        };
        if now_ms < joined.pose_due_ms() {
            return;
        }
        if let Some(Still { pose: stood, until_ms, told_ms: Some(told_ms), .. }) = moved_from {
            // Ahead of the new pose, also where the two were set in one millisecond, and after
            // the last one sent, or it is of no use to the receiver.
            let until_ms = until_ms.min(pose_at_ms.saturating_sub(1));
            if until_ms >= told_ms.saturating_add(u64::from(joined.interval_ms)) {
                joined.send_pose(key, stood, until_ms, now_ms, out);
            }
        }
        let mut pose = *pose;
        let may_rest = joined.may_rest();
        if let Some(still) = &mut joined.still {
            if still.told_ms.is_none() && may_rest && now_ms.saturating_sub(still.since_ms) >= QUIET_AFTER_MS {
                still.pose = Pose { velocity: [0.0; 3], ..pose };
                still.told_ms = Some(pose_at_ms);
            }
            if let Some(told_ms) = &mut still.told_ms {
                pose = still.pose;
                *told_ms = pose_at_ms;
            }
        }
        joined.send_pose(key, pose, pose_at_ms, now_ms, out);
    }
}

impl Joined {
    /// Whether this peer may be sent fewer poses while the avatar stands still. Not where its
    /// interval is as long already. Whatever else is to go to a peer at the full rate beside the
    /// pose is to be asked for here: it holds off the quiet and interrupts one that has begun.
    fn may_rest(&self) -> bool {
        self.interval_ms < QUIET_INTERVAL_MS
    }

    /// When the next pose to this peer is due: on joining, then one interval after the last, which
    /// in the quiet is [`QUIET_INTERVAL_MS`].
    fn pose_due_ms(&self) -> u64 {
        let quiet = self.may_rest() && self.still.as_ref().is_some_and(|still| still.told_ms.is_some());
        let interval_ms = if quiet { QUIET_INTERVAL_MS } else { self.interval_ms };
        match self.sent_at_ms {
            Some(sent_at_ms) => sent_at_ms.saturating_add(u64::from(interval_ms)),
            None => self.since_ms,
        }
    }

    /// Sends this peer a pose the avatar was in at `time_ms`.
    fn send_pose(&mut self, key: PeerKey, pose: Pose, time_ms: u64, now_ms: u64, out: &mut VecDeque<ClientOutput>) {
        let sequence = self.next_sequence;
        self.next_sequence = sequence.wrapping_add(1);
        self.sent_at_ms = Some(now_ms);
        let interval_ms = u16::try_from(self.interval_ms).unwrap_or(u16::MAX);
        let message = PeerDatagram::Pose { sequence, time_ms, interval_ms, pose };
        out.push_back(ClientOutput::SendDatagram { peer: key, message });
    }
}

/// Whether an avatar that was in the pose `was` and is now in `is` has not really moved: see the
/// crate docs under *Standing still*. A coordinate that is not a number counts as movement.
fn stands(was: &Pose, is: &Pose) -> bool {
    // The cosine of half the angle between two rotations is the product of their quaternions, here
    // squared, which spares a sign and a root.
    let least = (STILL_DEG / 2.0).to_radians().cos().powi(2);
    let product = |a: [f32; 4], b: [f32; 4]| a.iter().zip(b).map(|(a, b)| a * b).sum::<f32>();
    let held = |a: &Transform, b: &Transform| {
        distance(a.position, b.position) <= STILL_M
            && product(a.rotation, b.rotation).powi(2)
                >= least * product(a.rotation, a.rotation) * product(b.rotation, b.rotation)
    };
    let hand = |a: &Option<Transform>, b: &Option<Transform>| match (a, b) {
        (Some(a), Some(b)) => held(a, b),
        (a, b) => a.is_none() && b.is_none(),
    };
    distance(was.position, is.position) <= STILL_M
        && held(&was.head, &is.head)
        && hand(&was.left_hand, &is.left_hand)
        && hand(&was.right_hand, &is.right_hand)
}

/// The fastest interval between poses: what `mv_interest::pose_interval_ms` gives two avatars
/// at the same place.
fn pose_interval_fastest_ms() -> u32 {
    pose_interval_ms(0.0, None)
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

/// Whether the node named `node` is the one to list `block`: the one that arbitrates the cell of
/// its box, out of the world's list of nodes. With an empty list nobody can tell, and every node
/// is.
fn arbitrates(node: NodeId, block: &Block, world: &[NodeId]) -> bool {
    world.is_empty() || cell_owner(block.bounds.cell(), world) == Some(node)
}

/// How near a box the avatar comes, in metres over the ground, on the way its velocity takes it in
/// the next [`VISIT_AHEAD_S`]: the smallest distance at five places along it, the first of them
/// where it is. At the fastest it can glide those are some five metres apart, so what this says is
/// at most half of that too much.
fn nearest_ahead(bounds: &BlockBounds, pose: &Pose) -> f32 {
    const STEPS: u8 = 4;
    (0..=STEPS)
        .map(|step| {
            let seconds = VISIT_AHEAD_S * f32::from(step) / f32::from(STEPS);
            let mut place = pose.position;
            for (at, speed) in place.iter_mut().zip(pose.velocity) {
                *at += speed * seconds;
            }
            bounds.distance_to(place)
        })
        .fold(f32::INFINITY, f32::min)
}

/// The distance between two points in metres.
fn distance(a: Vec3, b: Vec3) -> f32 {
    let [x, y, z] = [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
    (x * x + y * y + z * z).sqrt()
}
