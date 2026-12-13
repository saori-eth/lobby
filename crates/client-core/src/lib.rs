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
//! A peer is *introduced* while any signed-in node lists it, and forgotten completely when none
//! does, so memory is bounded by what the nodes currently list.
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
//! * **A [`PeerUpdate`] with both flags false** should not be sent, but if a node sends one the
//!   peer counts as introduced and gets the slow trickle.
//! * **A peer in both lists of one [`NodeToClient::Peers`]** ends up gone.

use std::collections::{BTreeMap, VecDeque};

use mv_interest::{POSE_INTERVAL_SLOWEST_MS, pose_interval_ms};
use mv_proto::mv_identity::{DeviceIdentity, IdentityId};
use mv_proto::{
    ByeReason, ClientToNode, DOMAIN_NODE_AUTH, DOMAIN_SIGNAL, MAX_SIGNAL_PAYLOAD_LEN, NodeId, NodeToClient,
    PROTOCOL_VERSION, PeerDatagram, PeerKey, PeerReliable, PeerUpdate, Pose, RejectReason, SessionParams, Signal, Vec3,
    auth_message, is_initiator, sequence_newer, signal_message,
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
}

impl Default for ClientConfig {
    fn default() -> Self {
        Self { link_timeout_ms: 15_000, link_retry_ms: 2_000, announce_epsilon: 0.05 }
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
    /// A joined peer is gone (link closed, or no longer introduced). Emitted only after
    /// `PeerJoined`, exactly once per join.
    PeerLeft {
        /// The peer.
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
            },
            identity,
            key,
            pose: None,
            pose_at_ms: 0,
            nodes: BTreeMap::new(),
            peers: BTreeMap::new(),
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
            Node { stage: Stage::AwaitingChallenge, id: expected, announced: None, introductions: BTreeMap::new() },
        );
    }

    /// A node sent a message.
    ///
    /// Follows the exchange fixed on [`NodeToClient`]: `Challenge`, then `Welcome` or `Reject`,
    /// then `Peers` and `Signal`. `Reject` and `Bye` end the connection at any point with their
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
            }
            (NodeToClient::Peers { updates, gone }, Stage::Ready(_)) => {
                self.apply_peers(node, updates, gone, now_ms);
            }
            (NodeToClient::Signal { from, signal }, Stage::Ready(_)) => self.accept_signal(from, signal, now_ms),
            (
                NodeToClient::Challenge { .. }
                | NodeToClient::Welcome(_)
                | NodeToClient::Peers { .. }
                | NodeToClient::Signal { .. },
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
    /// avatar has moved far enough from, and a [`PeerDatagram::Pose`] to each joined peer whose
    /// interval has passed.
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
    }

    /// Tell every node Bye and close every link. Outputs the messages; the caller then
    /// disconnects.
    ///
    /// Sends [`ClientToNode::Bye`] to each signed-in node, closes each link the transport holds
    /// and reports [`ClientEvent::PeerLeft`] for each joined peer. Afterwards the client holds no
    /// node connection and no peer; it keeps its pose and can be connected again.
    pub fn leave(&mut self, _now_ms: u64) {
        for (slot, node) in std::mem::take(&mut self.nodes) {
            if matches!(node.stage, Stage::Ready(_)) {
                self.outputs.push_back(ClientOutput::SendNode { node: slot, message: ClientToNode::Bye });
            }
        }
        for (key, peer) in std::mem::take(&mut self.peers) {
            self.signal_floor = self.signal_floor.max(peer.signal_sent);
            peer.forget(key, &mut self.outputs);
        }
    }

    /// Runs everything due at `now_ms`. Safe to call early or late.
    ///
    /// Sends due announces and poses (at most one of each per node or peer, however late the
    /// call), gives up link attempts that passed their deadline, and reopens failed links whose
    /// retry time has come.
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
    }

    /// The next time `tick` has work to do, if any.
    ///
    /// The earliest of: each node's next announce, each link attempt's deadline, each failed
    /// link's retry time, and each joined peer's next pose. A time that is not in the future means
    /// `tick` has work now.
    pub fn next_deadline_ms(&self) -> Option<u64> {
        let pose = self.pose.as_ref();
        let nodes = self.nodes.values().filter_map(|node| node.announce_due_ms(pose, &self.timing));
        let peers = self.peers.values().filter_map(|peer| match &peer.link {
            Link::Connecting { deadline_ms, .. } => Some(*deadline_ms),
            Link::Backoff { retry_at_ms } => Some(*retry_at_ms),
            Link::Joined(joined) => pose.map(|_| joined.pose_due_ms()),
        });
        nodes.chain(peers).min()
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
    /// drops the node's introductions.
    fn lose_node(&mut self, slot: NodeSlot, reason: NodeLostReason, disconnect: bool, now_ms: u64) {
        let Some(node) = self.nodes.remove(&slot) else { return };
        self.outputs.push_back(ClientOutput::Event(ClientEvent::NodeLost { node: slot, reason }));
        if disconnect {
            self.outputs.push_back(ClientOutput::DisconnectNode { node: slot });
        }
        for peer in node.introductions.into_keys() {
            self.reconcile(peer, now_ms);
        }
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

impl Node {
    /// When the next [`ClientToNode::Announce`] to this node is due, if the client is signed in
    /// and has a pose.
    ///
    /// Implements the rule on `Announce`: when the avatar has moved more than the configured
    /// epsilon since the last announce, the next is due [`SessionParams::announce_min_interval_ms`]
    /// after the last; moved or not, one is due at the heartbeat (see [`heartbeat_ms`]).
    fn announce_due_ms(&self, pose: Option<&Pose>, timing: &Timing) -> Option<u64> {
        let (Stage::Ready(params), Some(pose)) = (self.stage, pose) else { return None };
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

/// The distance between two points in metres.
fn distance(a: Vec3, b: Vec3) -> f32 {
    let [x, y, z] = [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
    (x * x + y * y + z * z).sqrt()
}
