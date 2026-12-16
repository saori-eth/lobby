//! The node as a state machine with no I/O.
//!
//! A [`Node`] signs peers in, learns where each one is, decides who is introduced to whom (with
//! `mv-interest`), passes signalling between introduced peers, decides whose claim to a block
//! stands in the cells it arbitrates, and admits visitors to those blocks. It implements the node's side of
//! the protocol specified in [`mv_proto`]; every rule it enforces cites the protocol item it comes
//! from.
//!
//! The node owns no socket, thread, clock or source of randomness. The caller tells it what
//! happened and when ([`Node::connected`], [`Node::received`], [`Node::protocol_error`],
//! [`Node::disconnected`], [`Node::tick`]) and drains what it wants done ([`Node::poll_output`]).
//! Given the same calls and the same seed it produces the same outputs, so the same code runs
//! under a real server and inside a simulator.
//!
//! # Driving it
//!
//! ```text
//! on a new connection:         node.connected(conn, now)
//! on a decoded message:        node.received(conn, message, now)
//! on bytes that do not decode: node.protocol_error(conn, now)
//! on a closed connection:      node.disconnected(conn, now)
//! at node.next_deadline_ms():  node.tick(now)
//! after any of these:          while let Some(output) = node.poll_output() { ... }
//! ```
//!
//! # State
//!
//! Everything a node holds is soft: connections, sessions, each placed peer's position, who has
//! been introduced to whom, who holds which block and who visits it. Nothing is persisted, and
//! peers rebuild all of it by signing in, announcing, claiming and asking to visit again.
//!
//! # Time
//!
//! Every `now_ms` is Unix time in milliseconds. The node never lets time run backwards: a call
//! with an earlier time than one it has already seen is treated as happening at the latest time
//! seen.
//!
//! Three kinds of work wait for [`Node::tick`]:
//!
//! * a connection that has not signed in [`NodeConfig::auth_timeout_ms`] after it opened is
//!   closed;
//! * a session that has sent no announce for [`SessionParams::session_ttl_ms`] is ended with
//!   [`ByeReason::Expired`];
//! * interest is recomputed and [`NodeToClient::Peers`] and [`NodeToClient::Blocks`] messages go
//!   out [`NodeConfig::flush_interval_ms`] after the first change since the previous flush. Only
//!   where each peer stands and what each block is at the flush counts, not the steps in between.
//!   A node where nobody moves, arrives, leaves or claims schedules no flush. At a flush the
//!   blocks are worked out before the introductions, so a visit that ends there because its
//!   visitor is no longer told of the block is over before anybody is introduced on its account.
//!   A claim that changed costs the flush one look at each peer in view of where the block was
//!   at the last flush or of where it is now, and one that is back to what it was then costs it
//!   nothing: the work follows what changed, not how many blocks there are.
//!
//! A claim, by contrast, is decided and answered the moment it arrives: the order claims arrive in
//! is what decides between them. So is a request to visit a block, and a host hears of each
//! visitor that comes or goes at once; only the introduction of the two waits for the flush.

use std::collections::{BTreeMap, BTreeSet, VecDeque};

use mv_identity::{Bytes32, DeviceCert, DeviceSignature, IdentityId};
use mv_interest::{Interest, InterestConfig};
use mv_proto::{
    Block, BlockBounds, ByeReason, Cell, ClaimRefusal, ClientToNode, DOMAIN_NODE_AUTH, MAX_SIGNAL_PAYLOAD_LEN,
    MAX_VISITS, NodeId, NodeToClient, PROTOCOL_VERSION, PeerKey, PeerUpdate, RejectReason, SessionParams, Signal, Vec3,
    VisitRefusal, auth_message, cell_owner,
};

use crate::claims::Claims;

mod claims;
mod relay;
pub use relay::RelayLimits;
#[cfg(test)]
mod tests;

/// The key that turns the node's seed into challenge nonces. See [`Node::new`].
const NONCE_KEY_CONTEXT: &str = "mv/node-core/challenge-nonce/v1";

/// The most entries (updates plus gone) the node puts in one [`NodeToClient::Peers`].
///
/// An update encodes to 68 bytes and a gone key to 33, so a message with this many entries stays
/// under [`mv_proto::MAX_NODE_MESSAGE_LEN`]. A longer list is split over several messages.
const MAX_PEERS_ENTRIES: usize = 900;

/// The most entries (updates plus gone) the node puts in one [`NodeToClient::Blocks`].
///
/// A [`Block`] encodes to 88 bytes at most and a gone host to 33, so a message with this many
/// entries stays under [`mv_proto::MAX_NODE_MESSAGE_LEN`]. A longer list is split over several
/// messages.
const MAX_BLOCKS_ENTRIES: usize = 600;

/// A connection, named by the caller. The caller never reuses a `ConnId`.
#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Debug)]
pub struct ConnId(pub u64);

/// How a node is set up.
#[derive(Clone, Debug)]
pub struct NodeConfig {
    /// The node's name, sent in every [`NodeToClient::Challenge`].
    pub id: NodeId,
    /// How peers are chosen for each other. See `mv-interest`.
    pub interest: InterestConfig,
    /// The rules every session is given in [`NodeToClient::Welcome`]. Default: announce no more
    /// often than every 100 ms and at least every 2 s; a session ends after 10 s of silence.
    pub session: SessionParams,
    /// How long after the first change interest is recomputed and [`NodeToClient::Peers`]
    /// messages go out, in milliseconds. Default 250.
    pub flush_interval_ms: u32,
    /// A connection that has not signed in this long after it opened is closed. Default 10 000.
    pub auth_timeout_ms: u32,
    /// The most sessions the node holds. Beyond this a new device's [`ClientToNode::Auth`] is
    /// answered with [`RejectReason::Full`]. Default 100 000.
    pub max_sessions: usize,
    /// The world's list of nodes, this one included: the list [`cell_owner`] is asked with. The
    /// node arbitrates the cells that gives it, and refuses claims in the others with
    /// [`ClaimRefusal::NotOwner`]. Default: this node alone, which then arbitrates every cell.
    pub nodes: Vec<NodeId>,
    /// How far a peer is told of blocks: those in its own cell and in the cells up to this many
    /// away in each direction. See [`NodeToClient::Blocks`]. Default 2, which is every block
    /// within 128 m and none beyond 192 m.
    pub block_view_cells: u16,
    /// Per-session and aggregate relay limits.
    pub relay: RelayLimits,
}

impl NodeConfig {
    /// The default setup for the node named `id`.
    pub fn new(id: NodeId) -> Self {
        Self {
            id,
            interest: InterestConfig::default(),
            session: SessionParams {
                announce_min_interval_ms: 100,
                announce_max_interval_ms: 2_000,
                session_ttl_ms: 10_000,
            },
            flush_interval_ms: 250,
            auth_timeout_ms: 10_000,
            max_sessions: 100_000,
            nodes: vec![id],
            block_view_cells: 2,
            relay: RelayLimits::default(),
        }
    }
}

/// Something the node wants the caller to do.
#[derive(Clone, Debug, PartialEq)]
pub enum NodeOutput {
    /// Send this message on this connection.
    Send {
        /// The connection to send on.
        conn: ConnId,
        /// The message to send.
        message: NodeToClient,
    },
    /// Close this connection after sending anything already output for it. The caller may still
    /// call [`Node::disconnected`] for it afterwards; that is a no-op.
    Close {
        /// The connection to close.
        conn: ConnId,
    },
}

/// How busy the node is.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct NodeStats {
    /// Open connections, signed in or not.
    pub connections: usize,
    /// Signed-in sessions.
    pub sessions: usize,
    /// Sessions that have announced a position, and so can be introduced to others.
    pub placed: usize,
    /// Blocks: sessions that hold a claim.
    pub blocks: usize,
    /// Visits: pairs of a visitor and the block it is admitted to.
    pub visits: usize,
}

/// What the node holds for one connection. Until the connection signs in this is all it holds, so
/// an unauthenticated connection costs a fixed few dozen bytes.
#[derive(Clone, Copy)]
enum Conn {
    /// The node sent [`NodeToClient::Challenge`] and waits for [`ClientToNode::Auth`].
    Challenged {
        /// The nonce in the challenge.
        nonce: Bytes32,
        /// When the connection is closed if it has not signed in.
        deadline_ms: u64,
    },
    /// The node sent [`NodeToClient::Welcome`]. The session is in `Node::sessions` under `peer`.
    SignedIn {
        /// The device that signed in.
        peer: PeerKey,
    },
}

/// Which way poses flow between a peer and one it is introduced to. See [`PeerUpdate`].
#[derive(Clone, Copy, PartialEq, Eq, Default)]
struct Flags {
    /// [`PeerUpdate::receive`].
    receive: bool,
    /// [`PeerUpdate::send`].
    send: bool,
}

/// A session's short name inside the node: a count of the sessions before it, never reused.
///
/// Interest works in these, not in 32-byte [`PeerKey`]s, because it keeps and compares a great
/// many keys. It also makes a device that signs in again a new member, as it should be.
#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Debug)]
struct SessionId(u64);

/// Where a peer last said it was. See [`ClientToNode::Announce`].
struct Place {
    /// The position the node last took from the peer.
    position: Vec3,
    /// Whether interest has yet to be given this position. If so the peer is in `Node::moved`.
    pending: bool,
}

/// One signed-in device.
struct Session {
    /// Its name in interest. Mirrors its entry in `Node::members`.
    id: SessionId,
    /// The connection it signed in on.
    conn: ConnId,
    /// The identity its certificate proved.
    identity: IdentityId,
    /// When the session ends unless another announce arrives. Mirrors its entry in
    /// `Node::expiries`.
    expires_at_ms: u64,
    /// Where it is, or `None` if it has not announced yet.
    place: Option<Place>,
    /// What this peer has been told in [`NodeToClient::Peers`]: every peer it is introduced to,
    /// with the flags last sent. [`ClientToNode::Signal`] is checked against this.
    introduced: BTreeMap<PeerKey, Flags>,
    quota: relay::Quota,
    /// Peers this one was introduced to whose sessions have ended since the last flush. They are
    /// listed in `gone` at the next flush, even if the same device has signed in again by then.
    departed: BTreeSet<PeerKey>,
    /// The cell the peer stood in at the last flush that took a position from it. Mirrors its
    /// entry in `Node::watchers`.
    cell: Option<Cell>,
    /// What this peer has been told in [`NodeToClient::Blocks`]: every block it knows of, as
    /// last sent, by host.
    blocks: BTreeMap<PeerKey, Block>,
    /// The hosts of the blocks this peer is a visitor of. Mirrors `Node::visitors`.
    visiting: BTreeSet<PeerKey>,
}

/// A node. See the [crate docs](crate) for how to drive it.
pub struct Node {
    config: NodeConfig,
    /// Keys the challenge nonces. Derived from the seed.
    nonce_key: [u8; 32],
    /// How many challenges have been issued.
    challenges: u64,
    /// The latest time any call has reported.
    now_ms: u64,
    conns: BTreeMap<ConnId, Conn>,
    sessions: BTreeMap<PeerKey, Session>,
    /// How many sessions there have ever been: the next `SessionId`.
    sessions_started: u64,
    /// The peer behind every session's `SessionId`.
    members: BTreeMap<SessionId, PeerKey>,
    /// Every `Conn::Challenged`, by when it times out.
    auth_deadlines: BTreeSet<(u64, ConnId)>,
    /// Every session, by when it expires.
    expiries: BTreeSet<(u64, PeerKey)>,
    /// How many sessions have a `place`.
    placed: usize,
    /// Where each placed peer was at the last flush, and who is selected for whom.
    interest: Interest<SessionId>,
    /// Peers whose `Place` is `pending`, in the order they moved. Interest is given their positions
    /// at the next flush: it has no use for the steps in between, and a move costs it real work.
    moved: Vec<PeerKey>,
    /// Sessions with a departed peer, or with a visit that began or ended. Their `Peers` are
    /// recomputed at the next flush whatever `Interest::flush` reports, so a `gone` that is owed
    /// is always sent and a visitor and its host are introduced.
    touched: BTreeSet<PeerKey>,
    /// When the next flush is due, if anything changed since the last one.
    flush_at_ms: Option<u64>,
    /// Who holds which block. See [`ClientToNode::Claim`].
    claims: Claims,
    /// The peers standing in each cell that has any, by `Session::cell`: who to tell when a
    /// block near that cell changes.
    watchers: BTreeMap<Cell, BTreeSet<PeerKey>>,
    /// Every host whose claim was made, changed or given up since the last flush, with the block
    /// it held at that flush (`None` if it held none). What it held then is what the peers near
    /// it were last told, so the next flush has only these hosts to look at, and only if what
    /// they hold by then differs.
    changed_hosts: BTreeMap<PeerKey, Option<Block>>,
    /// The visitors of each block that has any, by host. See [`ClientToNode::Visit`].
    visitors: BTreeMap<PeerKey, BTreeSet<PeerKey>>,
    /// How many visits there are: the sum of the sizes in `visitors`.
    visits: usize,
    relay: relay::Relay,
    outputs: VecDeque<NodeOutput>,
}

impl Node {
    /// A node with no connections.
    ///
    /// `seed` drives the challenge nonces: each is a BLAKE3 keyed hash of a counter, the
    /// connection and the time, under a key derived from the seed. A real node must pass a seed
    /// from the operating system's random source, fresh at every start, so nobody can predict a
    /// nonce or see one twice. A simulator passes a fixed seed to make runs repeatable.
    pub fn new(config: NodeConfig, seed: [u8; 32]) -> Self {
        Self {
            nonce_key: blake3::derive_key(NONCE_KEY_CONTEXT, &seed),
            challenges: 0,
            now_ms: 0,
            conns: BTreeMap::new(),
            sessions: BTreeMap::new(),
            sessions_started: 0,
            members: BTreeMap::new(),
            auth_deadlines: BTreeSet::new(),
            expiries: BTreeSet::new(),
            placed: 0,
            interest: Interest::new(config.interest),
            moved: Vec::new(),
            touched: BTreeSet::new(),
            flush_at_ms: None,
            claims: Claims::default(),
            watchers: BTreeMap::new(),
            changed_hosts: BTreeMap::new(),
            visitors: BTreeMap::new(),
            visits: 0,
            relay: relay::Relay::default(),
            outputs: VecDeque::new(),
            config,
        }
    }

    /// How the node was set up.
    pub fn config(&self) -> &NodeConfig {
        &self.config
    }

    /// A connection opened. The node sends it [`NodeToClient::Challenge`] and gives it
    /// [`NodeConfig::auth_timeout_ms`] to sign in.
    pub fn connected(&mut self, conn: ConnId, now_ms: u64) {
        let now = self.advance(now_ms);
        if self.conns.contains_key(&conn) {
            return;
        }
        let nonce = self.next_nonce(conn, now);
        let deadline_ms = now.saturating_add(u64::from(self.config.auth_timeout_ms));
        self.conns.insert(conn, Conn::Challenged { nonce, deadline_ms });
        self.auth_deadlines.insert((deadline_ms, conn));
        self.send(conn, NodeToClient::Challenge { node: self.config.id, nonce });
    }

    /// A connection sent a message. Messages for a connection the node has closed or never heard
    /// of are ignored, so the caller need not filter what was already on the wire.
    pub fn received(&mut self, conn: ConnId, message: ClientToNode, now_ms: u64) {
        let now = self.advance(now_ms);
        let Some(&state) = self.conns.get(&conn) else { return };
        match (state, message) {
            (Conn::Challenged { nonce, .. }, ClientToNode::Auth { version, cert, signature }) => {
                self.auth(conn, nonce, version, &cert, &signature, now);
            }
            (Conn::SignedIn { peer }, ClientToNode::Announce { position, velocity: _ }) => {
                self.announce(conn, peer, position, now);
            }
            (Conn::SignedIn { peer }, ClientToNode::Signal { to, signal }) => self.signal(peer, to, signal),
            (Conn::SignedIn { peer }, ClientToNode::Relay { to, frame }) => self.enqueue_relay(peer, to, frame),
            (Conn::SignedIn { peer }, ClientToNode::Claim { bounds, max_visitors }) => {
                self.claim(conn, peer, bounds, max_visitors, now);
            }
            (Conn::SignedIn { peer }, ClientToNode::Release) => self.release(peer, now),
            (Conn::SignedIn { peer }, ClientToNode::Visit { host }) => self.visit(conn, peer, host, now),
            (Conn::SignedIn { peer }, ClientToNode::Leave { host }) => {
                self.end_visit(peer, host, false, now);
            }
            // See `ClientToNode::Bye`: the session is dropped at once. There is nothing left to
            // say on the connection, so it is closed too.
            (Conn::SignedIn { .. }, ClientToNode::Bye) => self.end_connection(conn, None, now),
            // See `NodeToClient`: anything but `Auth` before `Welcome` is a protocol error, and
            // so is an `Auth` after it.
            (Conn::Challenged { .. }, _) | (Conn::SignedIn { .. }, ClientToNode::Auth { .. }) => {
                self.protocol_violation(conn, now);
            }
        }
    }

    /// The caller could not decode what the connection sent, or it was over
    /// [`mv_proto::MAX_NODE_MESSAGE_LEN`]. The connection is closed, with
    /// [`ByeReason::ProtocolError`] first if it was signed in.
    pub fn protocol_error(&mut self, conn: ConnId, now_ms: u64) {
        let now = self.advance(now_ms);
        self.protocol_violation(conn, now);
    }

    /// A connection closed. Its session, if any, ends; the peers it was introduced to learn at
    /// the next flush. A no-op for a connection the node has already closed.
    pub fn disconnected(&mut self, conn: ConnId, now_ms: u64) {
        let now = self.advance(now_ms);
        self.forget_connection(conn, now);
    }

    /// Runs everything that is due at `now_ms`: auth timeouts, session expiries and the interest
    /// flush. Safe to call early (nothing happens) or late (everything overdue happens).
    pub fn tick(&mut self, now_ms: u64) {
        let now = self.advance(now_ms);
        self.expire_blocked(now);
        while let Some(&(deadline_ms, conn)) = self.auth_deadlines.first() {
            if deadline_ms > now {
                break;
            }
            self.auth_deadlines.pop_first();
            self.end_connection(conn, None, now);
        }
        // See `ClientToNode::Announce`: no announce for `session_ttl_ms` ends the session.
        while let Some(&(deadline_ms, peer)) = self.expiries.first() {
            if deadline_ms > now {
                break;
            }
            self.expiries.pop_first();
            if let Some(conn) = self.sessions.get(&peer).map(|session| session.conn) {
                self.end_connection(conn, Some(NodeToClient::Bye(ByeReason::Expired)), now);
            }
        }
        if self.flush_at_ms.is_some_and(|at| at <= now) {
            self.flush();
        }
    }

    /// The next time [`Node::tick`] has work to do, if any: the earliest auth timeout, session
    /// expiry or pending flush.
    pub fn next_deadline_ms(&self) -> Option<u64> {
        let auth = self.auth_deadlines.first().map(|&(at, _)| at);
        let expiry = self.expiries.first().map(|&(at, _)| at);
        [auth, expiry, self.flush_at_ms, self.relay.retry].into_iter().flatten().min()
    }

    /// Drain coordination first, then relay traffic for writable recipients.
    pub fn poll_output(&mut self) -> Option<NodeOutput> {
        self.poll_output_when(|_| true)
    }

    /// How busy the node is.
    pub fn stats(&self) -> NodeStats {
        NodeStats {
            connections: self.conns.len(),
            sessions: self.sessions.len(),
            placed: self.placed,
            blocks: self.claims.len(),
            visits: self.visits,
        }
    }

    // -----------------------------------------------------------------------------------------
    // Messages
    // -----------------------------------------------------------------------------------------

    /// Handles [`ClientToNode::Auth`] on a connection that has not signed in. Whatever the
    /// outcome, the challenge is spent: the connection ends up signed in or closed.
    fn auth(
        &mut self,
        conn: ConnId,
        nonce: Bytes32,
        version: u16,
        cert: &DeviceCert,
        signature: &DeviceSignature,
        now: u64,
    ) {
        let identity = match self.check_auth(nonce, version, cert, signature, now) {
            Ok(identity) => identity,
            Err(reason) => return self.end_connection(conn, Some(NodeToClient::Reject(reason)), now),
        };
        let peer = cert.device;
        if let Some(old) = self.sessions.get(&peer).map(|session| session.conn) {
            // See `ByeReason::Replaced`: the newer connection wins. The old session ends like any
            // other, so the peer is unplaced and must announce again.
            self.end_connection(old, Some(NodeToClient::Bye(ByeReason::Replaced)), now);
        } else if self.sessions.len() >= self.config.max_sessions {
            return self.end_connection(conn, Some(NodeToClient::Reject(RejectReason::Full)), now);
        }

        if let Some(Conn::Challenged { deadline_ms, .. }) = self.conns.insert(conn, Conn::SignedIn { peer }) {
            self.auth_deadlines.remove(&(deadline_ms, conn));
        }
        let id = SessionId(self.sessions_started);
        self.sessions_started += 1;
        self.members.insert(id, peer);
        let expires_at_ms = now.saturating_add(u64::from(self.config.session.session_ttl_ms));
        self.expiries.insert((expires_at_ms, peer));
        self.sessions.insert(
            peer,
            Session {
                id,
                conn,
                identity,
                expires_at_ms,
                place: None,
                introduced: BTreeMap::new(),
                quota: self.relay.resume(peer, now),
                departed: BTreeSet::new(),
                cell: None,
                blocks: BTreeMap::new(),
                visiting: BTreeSet::new(),
            },
        );
        self.send(conn, NodeToClient::Welcome(self.config.session));
    }

    /// The checks of [`ClientToNode::Auth`], in the order it gives. The certificate's root
    /// signature is the costly one and is verified once, here.
    fn check_auth(
        &self,
        nonce: Bytes32,
        version: u16,
        cert: &DeviceCert,
        signature: &DeviceSignature,
        now: u64,
    ) -> Result<IdentityId, RejectReason> {
        if version != PROTOCOL_VERSION {
            return Err(RejectReason::UnsupportedVersion);
        }
        let identity = cert.verify(now).map_err(|_| RejectReason::BadCertificate)?;
        cert.device
            .verify(DOMAIN_NODE_AUTH, &auth_message(&self.config.id, &nonce), signature)
            .map_err(|_| RejectReason::BadSignature)?;
        Ok(identity)
    }

    /// Handles [`ClientToNode::Announce`] from a signed-in peer.
    fn announce(&mut self, conn: ConnId, peer: PeerKey, position: Vec3, now: u64) {
        if !position.iter().all(|coordinate| coordinate.is_finite()) {
            return self.protocol_violation(conn, now);
        }
        let ttl = u64::from(self.config.session.session_ttl_ms);
        let Some(session) = self.sessions.get_mut(&peer) else { return };

        // Every announce shows the peer is alive, whether or not its position is taken.
        self.expiries.remove(&(session.expires_at_ms, peer));
        session.expires_at_ms = now.saturating_add(ttl);
        self.expiries.insert((session.expires_at_ms, peer));

        // The latest position always counts. Interest only sees it at the next flush, so a peer
        // that announces faster than `SessionParams::announce_min_interval_ms` costs the node
        // nothing more, and one whose announces bunch up on the network never loses its last one.
        let moved = session.place.as_ref().is_none_or(|place| place.position != position);
        let pending = session.place.as_ref().is_some_and(|place| place.pending);
        if session.place.is_none() {
            self.placed += 1;
        }
        session.place = Some(Place { position, pending: pending || moved });
        if moved {
            if !pending {
                self.moved.push(peer);
            }
            self.schedule_flush(now);
        }
    }

    /// Handles [`ClientToNode::Signal`] from a signed-in peer: passes it on if the two peers have
    /// been told about each other, the payload is small enough and the relay's limits leave credit
    /// for it, and drops it otherwise.
    fn signal(&mut self, from: PeerKey, to: PeerKey, signal: Signal) {
        if signal.payload.len() > MAX_SIGNAL_PAYLOAD_LEN {
            return;
        }
        let knows = |a: &PeerKey, b: &PeerKey| self.sessions.get(a).is_some_and(|s| s.introduced.contains_key(b));
        if !knows(&from, &to) || !knows(&to, &from) {
            return;
        }
        let passes = if signal.payload.starts_with(mv_proto::RELAY_PREFIX) {
            self.route_signal(from, to, &signal)
        } else {
            self.pay_for_signal(from, to, &signal)
        };
        if !passes {
            return;
        }
        let conn = self.sessions[&to].conn;
        self.send(conn, NodeToClient::Signal { from, signal });
    }

    // -----------------------------------------------------------------------------------------
    // Blocks
    // -----------------------------------------------------------------------------------------

    /// Handles [`ClientToNode::Claim`] from a signed-in peer: decides it at once and answers.
    fn claim(&mut self, conn: ConnId, peer: PeerKey, bounds: BlockBounds, max_visitors: u16, now: u64) {
        let Some(owner) = self.sessions.get(&peer).map(|session| session.identity) else { return };
        if let Err(reason) = self.check_claim(&peer, &owner, &bounds) {
            return self.send(conn, NodeToClient::ClaimRefused { bounds, reason });
        }
        let block = Block { host: peer, owner, bounds, max_visitors };
        let previous = self.claims.insert(block);
        if previous != Some(block) {
            self.claim_changed(peer, previous, now);
        }
        self.send(conn, NodeToClient::Claimed { bounds });
    }

    /// The checks of [`ClientToNode::Claim`], in the order it gives.
    fn check_claim(&self, peer: &PeerKey, owner: &IdentityId, bounds: &BlockBounds) -> Result<(), ClaimRefusal> {
        let cell = bounds.check().map_err(|_| ClaimRefusal::OutOfBounds)?;
        if cell_owner(cell, &self.config.nodes) != Some(self.config.id) {
            return Err(ClaimRefusal::NotOwner);
        }
        if self.claims.host_for(owner).is_some_and(|host| host != *peer) {
            return Err(ClaimRefusal::IdentityHosting);
        }
        if !self.claims.is_clear(peer, bounds) {
            return Err(ClaimRefusal::Taken);
        }
        Ok(())
    }

    /// Handles [`ClientToNode::Release`], and the end of a session: the peer's claim, if it holds
    /// one, is dropped, and the peers that know of the block hear at the next flush. Every visit
    /// to the block ends with it, and each visitor is told so at once.
    fn release(&mut self, peer: PeerKey, now: u64) {
        let Some(block) = self.claims.remove(&peer) else { return };
        self.claim_changed(peer, Some(block), now);
        // See `NodeToClient::VisitorJoined`: the host is not told that its visitors are gone.
        for visitor in self.visitors.remove(&peer).unwrap_or_default() {
            self.visits -= 1;
            self.touched.extend([visitor, peer]);
            if let Some(session) = self.sessions.get_mut(&visitor) {
                session.visiting.remove(&peer);
                let conn = session.conn;
                self.send(conn, NodeToClient::VisitEnded { host: peer });
            }
        }
    }

    /// Records that `host`'s claim is no longer `previous`, for the next flush to tell the peers
    /// near it. Only the first change after a flush is kept: it holds what those peers were told.
    fn claim_changed(&mut self, host: PeerKey, previous: Option<Block>, now: u64) {
        self.changed_hosts.entry(host).or_insert(previous);
        self.schedule_flush(now);
    }

    /// Handles [`ClientToNode::Visit`] from a signed-in peer: decides it at once and answers.
    fn visit(&mut self, conn: ConnId, peer: PeerKey, host: PeerKey, now: u64) {
        let Some(session) = self.sessions.get(&peer) else { return };
        if session.visiting.contains(&host) {
            return self.send(conn, NodeToClient::Visiting { host });
        }
        if let Err(reason) = self.check_visit(session, &host) {
            return self.send(conn, NodeToClient::VisitRefused { host, reason });
        }
        if !self.may_visit(peer) {
            return self.send(conn, NodeToClient::VisitRefused { host, reason: VisitRefusal::TooMany });
        }
        self.sessions.get_mut(&peer).expect("looked up above").visiting.insert(host);
        self.visitors.entry(host).or_default().insert(peer);
        self.visits += 1;
        self.send(conn, NodeToClient::Visiting { host });
        if let Some(host_conn) = self.sessions.get(&host).map(|session| session.conn) {
            self.send(host_conn, NodeToClient::VisitorJoined { peer });
        }
        // The two are introduced at the next flush.
        self.touched.extend([peer, host]);
        self.schedule_flush(now);
    }

    /// The checks of [`ClientToNode::Visit`] for a peer that is not a visitor of the block yet,
    /// in the order it gives.
    fn check_visit(&self, session: &Session, host: &PeerKey) -> Result<(), VisitRefusal> {
        // What the peer was told of is as of the last flush, and the host may have given the claim
        // up, claimed again or moved it since. So the claim as it stands must also lie in the
        // peer's view: otherwise the node would admit a visitor to a block that it lists as gone
        // at the next flush, and tell the host of a visitor it takes away again there.
        let told = session.blocks.contains_key(host);
        let in_view = |block: &Block| session.cell.is_some_and(|cell| self.sees(cell, block.bounds.cell()));
        let Some(block) = self.claims.get(host).filter(|block| told && in_view(block)) else {
            return Err(VisitRefusal::NoBlock);
        };
        if session.visiting.len() >= MAX_VISITS {
            return Err(VisitRefusal::TooMany);
        }
        if self.visitors.get(host).map_or(0, BTreeSet::len) >= usize::from(block.max_visitors) {
            return Err(VisitRefusal::Full);
        }
        Ok(())
    }

    /// Ends `visitor`'s visit to the block `host` hosts, if there is one, and tells the host.
    /// The visitor is told too if `tell_visitor`: it is not when it asked for this itself with
    /// [`ClientToNode::Leave`]. The two stop being introduced at the next flush (the one under
    /// way, when it is the flush that ends the visit), unless interest or a visit the other way
    /// keeps them so.
    fn end_visit(&mut self, visitor: PeerKey, host: PeerKey, tell_visitor: bool, now: u64) {
        let Some(session) = self.sessions.get_mut(&visitor) else { return };
        if !session.visiting.remove(&host) {
            return;
        }
        let conn = session.conn;
        self.forget_visitor(visitor, host);
        if tell_visitor {
            self.send(conn, NodeToClient::VisitEnded { host });
        }
        self.touched.extend([visitor, host]);
        self.schedule_flush(now);
    }

    /// Takes `visitor` off the list of the block `host` hosts and tells the host. The caller has
    /// dealt with the visitor's own session.
    fn forget_visitor(&mut self, visitor: PeerKey, host: PeerKey) {
        let Some(visitors) = self.visitors.get_mut(&host) else { return };
        if !visitors.remove(&visitor) {
            return;
        }
        if visitors.is_empty() {
            self.visitors.remove(&host);
        }
        self.visits -= 1;
        if let Some(host_conn) = self.sessions.get(&host).map(|session| session.conn) {
            self.send(host_conn, NodeToClient::VisitorLeft { peer: visitor });
        }
    }

    /// Records that a peer now stands in `cell` (or, with `None`, nowhere). Returns whether that
    /// is a change.
    fn watch(&mut self, peer: PeerKey, cell: Option<Cell>) -> bool {
        let Some(session) = self.sessions.get_mut(&peer) else { return false };
        let old = std::mem::replace(&mut session.cell, cell);
        if old == cell {
            return false;
        }
        if let Some(old) = old
            && let Some(watchers) = self.watchers.get_mut(&old)
        {
            watchers.remove(&peer);
            if watchers.is_empty() {
                self.watchers.remove(&old);
            }
        }
        if let Some(cell) = cell {
            self.watchers.entry(cell).or_default().insert(peer);
        }
        true
    }

    /// The cells a peer standing in `cell` is told the blocks of, and equally the cells whose
    /// watchers are told of a block in `cell`. See [`NodeConfig::block_view_cells`].
    fn cells_in_view(&self, cell: Cell) -> impl Iterator<Item = Cell> + use<> {
        let reach = i32::from(self.config.block_view_cells);
        let span = move |middle: i32| middle.saturating_sub(reach)..=middle.saturating_add(reach);
        span(cell.x).flat_map(move |x| span(cell.z).map(move |z| Cell { x, z }))
    }

    /// Whether a peer standing in `from` is told of the blocks in `cell`: whether `cell` is one
    /// of the [`Node::cells_in_view`] of `from`.
    fn sees(&self, from: Cell, cell: Cell) -> bool {
        let reach = u32::from(self.config.block_view_cells);
        from.x.abs_diff(cell.x) <= reach && from.z.abs_diff(cell.z) <= reach
    }

    /// Tells one peer what changed among the blocks in view of where it stands. See
    /// [`NodeToClient::Blocks`].
    ///
    /// `hosts` are the only hosts whose blocks may not be what the peer was last told, sorted
    /// and each named once. Each is looked at by itself: its block is an update if it stands in
    /// the peer's view and differs from what the peer was told, and gone if the peer was told of
    /// it and it no longer stands or is out of view.
    fn flush_blocks(&mut self, viewer: PeerKey, hosts: &[PeerKey]) {
        let Some(session) = self.sessions.get(&viewer) else { return };
        let Some(cell) = session.cell else { return };
        let (mut updates, mut gone) = (Vec::new(), Vec::new());
        for host in hosts {
            // A peer is never told of its own block: the answer to its claim is how it knows.
            let wanted = self.claims.get(host).filter(|block| *host != viewer && self.sees(cell, block.bounds.cell()));
            match wanted {
                Some(block) if session.blocks.get(host) != Some(block) => updates.push(*block),
                None if session.blocks.contains_key(host) => gone.push(*host),
                _ => {}
            }
        }

        let conn = session.conn;
        // See `NodeToClient::VisitEnded`: a visit ends when the visitor is no longer told of the
        // block, whether the visitor walked out of view of it or its host moved it out of the
        // visitor's view. A block that is gone because its host gave it up is not among these:
        // `release` ended its visits when the claim went.
        let left: Vec<PeerKey> = gone.iter().filter(|host| session.visiting.contains(host)).copied().collect();
        let session = self.sessions.get_mut(&viewer).expect("looked up above");
        session.blocks.extend(updates.iter().map(|block| (block.host, *block)));
        for host in &gone {
            session.blocks.remove(host);
        }
        for message in blocks_messages(updates, gone) {
            self.send(conn, message);
        }
        for host in left {
            self.end_visit(viewer, host, true, self.now_ms);
        }
    }

    /// The peers whose blocks must be looked at in this flush, each with the hosts to look at
    /// for it, as [`Node::flush_blocks`] takes them. `changed` is what `Node::changed_hosts`
    /// held, and `relocated` are the peers that stand in another cell than at the last flush,
    /// each with that cell.
    ///
    /// The work is in proportion to what changed, not to what there is: a crowded plaza around
    /// one host that changes its claim costs one look per peer, however many blocks each of
    /// them is told of.
    fn block_viewers(
        &self,
        changed: BTreeMap<PeerKey, Option<Block>>,
        relocated: Vec<(PeerKey, Cell)>,
    ) -> BTreeMap<PeerKey, Vec<PeerKey>> {
        let mut viewers: BTreeMap<PeerKey, Vec<PeerKey>> = BTreeMap::new();
        // A peer that stayed in its cell was told at the last flush of every block in its view
        // as it was then. So only a host whose block is not what it was then matters to it (one
        // that changed and changed back does not), and only if the peer is in view of where the
        // block was then, to hear that it is gone, or of where it is now.
        for (host, was) in changed {
            let is = self.claims.get(&host).copied();
            if is == was {
                continue;
            }
            // Each cell once, where the two views overlap, so that each peer gets the host once.
            let cells: BTreeSet<Cell> =
                [was, is].into_iter().flatten().flat_map(|block| self.cells_in_view(block.bounds.cell())).collect();
            for watcher in cells.iter().filter_map(|cell| self.watchers.get(cell)).flatten() {
                viewers.entry(*watcher).or_default().push(host);
            }
        }
        // A peer that changed cell has another view altogether: every block it was told of may
        // be out of it, and every block in it may be new. That covers the hosts found above.
        for (peer, cell) in relocated {
            let told = self.sessions.get(&peer).into_iter().flat_map(|session| session.blocks.keys().copied());
            let in_view = self.cells_in_view(cell).flat_map(|cell| self.claims.in_cell(cell)).map(|block| block.host);
            let hosts: BTreeSet<PeerKey> = told.chain(in_view).collect();
            viewers.insert(peer, hosts.into_iter().collect());
        }
        viewers
    }

    // -----------------------------------------------------------------------------------------
    // Interest
    // -----------------------------------------------------------------------------------------

    /// Gives interest every new position, tells every peer for whom the blocks in view changed,
    /// then recomputes interest and tells every peer whose introductions changed. See
    /// [`NodeToClient::Blocks`], [`NodeToClient::Peers`] and [`PeerUpdate`].
    ///
    /// The blocks come first because they can end visits (see [`Node::flush_blocks`]), and a
    /// visit that ends at this flush must not be introduced by it: the two would open a link only
    /// to be told `gone` one flush later.
    fn flush(&mut self) {
        // Peers that stand in another cell than at the last flush, and so have another view.
        let mut relocated = Vec::new();
        for peer in std::mem::take(&mut self.moved) {
            // A listed peer whose session has ended, or been replaced, has nothing pending.
            if let Some(session) = self.sessions.get_mut(&peer)
                && let Some(place) = session.place.as_mut()
                && std::mem::take(&mut place.pending)
            {
                self.interest.upsert(session.id, place.position);
                let cell = Cell::at(place.position);
                if self.watch(peer, Some(cell)) {
                    relocated.push((peer, cell));
                }
            }
        }
        let changed = std::mem::take(&mut self.changed_hosts);
        for (viewer, hosts) in self.block_viewers(changed, relocated) {
            self.flush_blocks(viewer, &hosts);
        }
        // From here on no flush is due. A visit that ended just above asked for one, and this is
        // it: both its peers are in `touched`, which is taken next.
        self.flush_at_ms = None;

        let mut members = std::mem::take(&mut self.touched);
        members.extend(self.interest.flush().iter().filter_map(|change| self.members.get(&change.member)));

        for member in members {
            let Some(session) = self.sessions.get(&member) else { continue };

            // What the member should now know: `receive` for peers selected for it, `send` for
            // peers it was selected for.
            let mut wanted: BTreeMap<PeerKey, Flags> = BTreeMap::new();
            for id in self.interest.selected(session.id) {
                wanted.entry(self.members[&id]).or_default().receive = true;
            }
            for id in self.interest.observers(session.id) {
                wanted.entry(self.members[&id]).or_default().send = true;
            }
            // See `ClientToNode::Visit`: a visitor and its host stay introduced whatever interest
            // selects, and then both flags may be false.
            for host in &session.visiting {
                wanted.entry(*host).or_default();
            }
            for visitor in self.visitors.get(&member).into_iter().flatten() {
                wanted.entry(*visitor).or_default();
            }
            wanted.remove(&member);

            // Against what it was last told. A peer whose session ended is gone even if the same
            // device is wanted again: that is a new session, and the member must open a new link.
            let mut gone = session.departed.clone();
            gone.extend(session.introduced.keys().filter(|peer| !wanted.contains_key(peer)));
            let updates: Vec<PeerUpdate> = wanted
                .iter()
                .filter(|&(peer, flags)| session.introduced.get(peer) != Some(flags))
                .map(|(peer, flags)| PeerUpdate {
                    peer: *peer,
                    identity: self.sessions[peer].identity,
                    receive: flags.receive,
                    send: flags.send,
                })
                .collect();

            let conn = session.conn;
            let session = self.sessions.get_mut(&member).expect("looked up above");
            session.introduced = wanted;
            session.departed.clear();
            for &other in &gone {
                self.forget_relay(member, other);
            }
            for message in peers_messages(updates, gone.into_iter().collect()) {
                self.send(conn, message);
            }
        }
    }

    /// Makes sure a flush is due: [`NodeConfig::flush_interval_ms`] from now, unless one is
    /// already waiting.
    fn schedule_flush(&mut self, now: u64) {
        if self.flush_at_ms.is_none() {
            self.flush_at_ms = Some(now.saturating_add(u64::from(self.config.flush_interval_ms)));
        }
    }

    // -----------------------------------------------------------------------------------------
    // Connections and sessions
    // -----------------------------------------------------------------------------------------

    /// Closes a connection that broke the protocol. See [`ByeReason::ProtocolError`]: a signed-in
    /// peer is told why; one that never signed in is just closed.
    fn protocol_violation(&mut self, conn: ConnId, now: u64) {
        let farewell = match self.conns.get(&conn) {
            Some(Conn::SignedIn { .. }) => Some(NodeToClient::Bye(ByeReason::ProtocolError)),
            _ => None,
        };
        self.end_connection(conn, farewell, now);
    }

    /// Drops everything held for a connection, sends it `farewell` if there is one, and asks the
    /// caller to close it. A no-op for a connection the node does not hold.
    fn end_connection(&mut self, conn: ConnId, farewell: Option<NodeToClient>, now: u64) {
        if !self.forget_connection(conn, now) {
            return;
        }
        if let Some(message) = farewell {
            self.send(conn, message);
        }
        self.outputs.push_back(NodeOutput::Close { conn });
    }

    /// Drops everything held for a connection, including its session. Returns whether there was
    /// anything to drop.
    fn forget_connection(&mut self, conn: ConnId, now: u64) -> bool {
        match self.conns.remove(&conn) {
            None => return false,
            Some(Conn::Challenged { deadline_ms, .. }) => {
                self.auth_deadlines.remove(&(deadline_ms, conn));
            }
            Some(Conn::SignedIn { peer }) => self.end_session(peer, now),
        }
        true
    }

    /// Drops a session: the peer leaves interest, gives up its claim and ends its visits, and
    /// everyone it was introduced to is marked to hear `gone` at the next flush.
    fn end_session(&mut self, peer: PeerKey, now: u64) {
        self.release(peer, now);
        self.watch(peer, None);
        let Some(session) = self.sessions.remove(&peer) else { return };
        self.relay.remember(peer, session.quota, now);
        self.members.remove(&session.id);
        self.expiries.remove(&(session.expires_at_ms, peer));
        self.touched.remove(&peer);
        if session.place.is_some() {
            self.placed -= 1;
            self.interest.remove(session.id);
            self.schedule_flush(now);
        }
        for host in &session.visiting {
            self.forget_visitor(peer, *host);
            self.touched.insert(*host);
            self.schedule_flush(now);
        }
        for other in session.introduced.keys() {
            self.forget_relay(peer, *other);
            if let Some(other_session) = self.sessions.get_mut(other)
                && other_session.introduced.remove(&peer).is_some()
            {
                other_session.departed.insert(peer);
                self.touched.insert(*other);
            }
        }
    }

    // -----------------------------------------------------------------------------------------
    // Helpers
    // -----------------------------------------------------------------------------------------

    /// Moves the node's clock forward to `now_ms` if that is later, and returns the node's time.
    fn advance(&mut self, now_ms: u64) -> u64 {
        self.now_ms = self.now_ms.max(now_ms);
        self.now_ms
    }

    /// The nonce for the next [`NodeToClient::Challenge`]. Each is used for one connection only.
    fn next_nonce(&mut self, conn: ConnId, now: u64) -> Bytes32 {
        let mut input = [0u8; 24];
        input[..8].copy_from_slice(&self.challenges.to_le_bytes());
        input[8..16].copy_from_slice(&conn.0.to_le_bytes());
        input[16..].copy_from_slice(&now.to_le_bytes());
        self.challenges += 1;
        Bytes32(*blake3::keyed_hash(&self.nonce_key, &input).as_bytes())
    }

    fn send(&mut self, conn: ConnId, message: NodeToClient) {
        self.outputs.push_back(NodeOutput::Send { conn, message });
    }
}

/// Packs one peer's changes into [`NodeToClient::Peers`] messages. Both lists are sorted by key.
///
/// Normally that is one message, or none if nothing changed. A peer may be in both lists when its
/// old session ended and its new one is already wanted; then the `gone` goes in an earlier
/// message than the update, so the receiver closes the old link before it opens the new one. A
/// list too long for one message is split.
fn peers_messages(updates: Vec<PeerUpdate>, gone: Vec<PeerKey>) -> Vec<NodeToClient> {
    if updates.is_empty() && gone.is_empty() {
        return Vec::new();
    }
    let in_both = updates.iter().any(|update| gone.binary_search(&update.peer).is_ok());
    if !in_both && updates.len() + gone.len() <= MAX_PEERS_ENTRIES {
        return vec![NodeToClient::Peers { updates, gone }];
    }
    let gone =
        gone.chunks(MAX_PEERS_ENTRIES).map(|gone| NodeToClient::Peers { updates: Vec::new(), gone: gone.into() });
    let updates = updates
        .chunks(MAX_PEERS_ENTRIES)
        .map(|updates| NodeToClient::Peers { updates: updates.into(), gone: Vec::new() });
    gone.chain(updates).collect()
}

/// Packs one peer's changes into [`NodeToClient::Blocks`] messages. Both lists are sorted by
/// host, and no host is in both.
///
/// Normally that is one message, or none if nothing changed. A list too long for one message is
/// split, the gone hosts first.
fn blocks_messages(updates: Vec<Block>, gone: Vec<PeerKey>) -> Vec<NodeToClient> {
    if updates.is_empty() && gone.is_empty() {
        return Vec::new();
    }
    if updates.len() + gone.len() <= MAX_BLOCKS_ENTRIES {
        return vec![NodeToClient::Blocks { updates, gone }];
    }
    let gone =
        gone.chunks(MAX_BLOCKS_ENTRIES).map(|gone| NodeToClient::Blocks { updates: Vec::new(), gone: gone.into() });
    let updates = updates
        .chunks(MAX_BLOCKS_ENTRIES)
        .map(|updates| NodeToClient::Blocks { updates: updates.into(), gone: Vec::new() });
    gone.chain(updates).collect()
}
