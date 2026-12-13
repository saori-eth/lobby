//! The simulator itself: one queue of events in virtual time, and the driver code that connects
//! the node and client state machines to simulated links.

use std::cmp::Ordering;
use std::collections::{BTreeMap, BTreeSet, BinaryHeap, HashMap};
use std::time::{Duration, Instant};

use mv_client_core::{Client, ClientEvent, ClientOutput, NodeLostReason, NodeSlot, PeerView};
use mv_node_core::{ConnId, Node, NodeConfig, NodeOutput, NodeStats};
use mv_proto::mv_identity::{Bytes32, IdentityId};
use mv_proto::{
    ByeReason, ClientToNode, Message, NodeId, NodeToClient, PeerDatagram, PeerKey, PeerReliable, Pose, Transform, Vec3,
    is_initiator,
};

use crate::config::{Action, ClientId, ClientSpec, Movement, NodeHandle, OfferOnOpenLink, SimConfig};
use crate::keys::device_identity;
use crate::report::{
    Anomalies, ClientTraffic, LinkCounts, NodeReport, PeerCounts, Report, Staleness, TruthReport, WallClock,
};
use crate::rng::Rng;
use crate::stats::{Histogram, Summary};

/// The first byte of an offer payload. The simulated transport's payloads are its own invention:
/// the protocol treats them as opaque bytes.
const OFFER: u8 = b'O';
/// The first byte of an answer payload.
const ANSWER: u8 = b'A';
/// How many ticks at one instant a state machine may ask for before it counts as a busy loop.
const SPIN_LIMIT: u32 = 64;
/// How many violations are kept in words for the report.
const MAX_EXAMPLES: usize = 12;

/// The kinds of event the profile tells apart, in the order they are listed.
const PROFILE_NAMES: [&str; 18] = [
    "client step (set_pose)",
    "client tick",
    "node tick (interest flush)",
    "node rx: auth (verify)",
    "node rx: announce",
    "node rx: signal",
    "node rx: other",
    "client rx: challenge (sign)",
    "client rx: peers",
    "client rx: signal (verify)",
    "client rx: other",
    "peer rx: reliable (hello verify)",
    "peer rx: datagram",
    "link opens",
    "connections",
    "sample (truth and staleness)",
    "other",
    "queue",
];
const P_STEP: usize = 0;
const P_CLIENT_TICK: usize = 1;
const P_NODE_TICK: usize = 2;
const P_NODE_AUTH: usize = 3;
const P_NODE_ANNOUNCE: usize = 4;
const P_NODE_SIGNAL: usize = 5;
const P_NODE_OTHER: usize = 6;
const P_CLIENT_CHALLENGE: usize = 7;
const P_CLIENT_PEERS: usize = 8;
const P_CLIENT_SIGNAL: usize = 9;
const P_CLIENT_OTHER: usize = 10;
const P_PEER_RELIABLE: usize = 11;
const P_PEER_DATAGRAM: usize = 12;
const P_LINK_UP: usize = 13;
const P_CONN: usize = 14;
const P_SAMPLE: usize = 15;
const P_OTHER: usize = 16;
const P_QUEUE: usize = 17;

/// One thing that happens at one moment.
enum Ev {
    /// A client moves and sets its pose.
    Step { client: u32, epoch: u32 },
    /// A client's deadline has come.
    ClientWake { client: u32, epoch: u32 },
    /// A node's deadline has come.
    NodeWake { node: u16, epoch: u32 },
    /// A connection a client started reaches its node.
    ConnOpen { conn: u64 },
    /// Bytes from a client arrive at a node.
    NodeRx { conn: u64, bytes: Vec<u8> },
    /// Bytes from a node arrive at a client.
    ClientRx { conn: u64, bytes: Vec<u8> },
    /// The client end of a connection learns that the node end closed.
    ClosedAtClient { conn: u64 },
    /// The node end of a connection learns that the client end closed.
    ClosedAtNode { conn: u64 },
    /// A client tries a node again.
    Reconnect { client: u32, epoch: u32, node: u16 },
    /// A peer link finishes its handshake.
    LinkUp { a: u32, a_link: u64, b: u32, b_link: u64 },
    /// Bytes from a peer arrive on a link.
    PeerRx { to: u32, to_link: u64, from: u32, reliable: bool, sent_at: u64, bytes: Vec<u8> },
    /// One end of a link learns that the other end is gone.
    LinkClosed { to: u32, to_link: u64, from: u32 },
    /// A client leaves by chance.
    Churn { client: u32, epoch: u32 },
    /// Something the scenario scheduled.
    Action(Action),
    /// The world is measured.
    Sample,
}

/// An event in the queue. Earlier times come first, and equal times in the order they were added.
struct Entry {
    at: u64,
    seq: u64,
    ev: Ev,
}

impl PartialEq for Entry {
    fn eq(&self, other: &Self) -> bool {
        (self.at, self.seq) == (other.at, other.seq)
    }
}
impl Eq for Entry {}
impl PartialOrd for Entry {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}
impl Ord for Entry {
    fn cmp(&self, other: &Self) -> Ordering {
        // Reversed: `BinaryHeap` gives the largest first and the queue wants the earliest.
        (other.at, other.seq).cmp(&(self.at, self.seq))
    }
}

/// One connection between a client and a node.
struct Conn {
    client: u32,
    node: u16,
    /// One-way latency in milliseconds.
    latency: u32,
    /// When the last thing sent to the node arrives. Later sends never arrive before it.
    to_node_last: u64,
    /// The same towards the client.
    to_client_last: u64,
    /// Whether the client still holds its end.
    client_open: bool,
    /// Whether the node holds its end.
    node_open: bool,
}

/// A simulated node.
struct SimNode {
    id: NodeId,
    /// The state machine, or `None` while the node is dead.
    core: Option<Node>,
    /// Counts the node's lives, so a wake-up meant for a dead one is dropped.
    epoch: u32,
    /// The wake-up that is scheduled, if any.
    wake_at: Option<u64>,
    /// Ticks in a row at one instant, to notice a busy loop.
    spin: (u64, u32),
    /// The connections whose node end is open.
    conns: BTreeSet<u64>,
    rx_bytes: u64,
    tx_bytes: u64,
    messages_rx: u64,
    messages_tx: u64,
    peers_messages: u64,
    signals_passed: u64,
}

/// A client's connection to one of its nodes.
struct Slot {
    node: u16,
    conn: Option<u64>,
    /// One-way latency to this node in milliseconds.
    latency: u32,
    /// Whether the client is signed in there.
    ready: bool,
    /// Failed attempts in a row.
    failures: u32,
    /// Why the last connection ended, if the client said.
    lost: Option<NodeLostReason>,
    /// When the client last sent this node an announce on the current connection.
    announced_at: Option<u64>,
    tx_bytes: u64,
    rx_bytes: u64,
    /// Time connected within the measured window, not counting the current connection.
    connected_ms: u64,
    connected_since: Option<u64>,
}

/// Where the simulated transport's end of one link stands.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum LinkState {
    /// The offer is out.
    Offering,
    /// Waiting for the other end's offer.
    AwaitingOffer,
    /// Answered the offer made by the other end's link `remote`.
    Answered { remote: u64 },
    /// Got the answer from the other end's link `remote`; the handshake is running.
    Connecting { remote: u64 },
    /// Open to the other end's link `remote`.
    Open { remote: u64 },
}

/// The simulated transport's end of one link.
struct LocalLink {
    /// This end's number, unique in the run. Everything sent to this end names it, so what was
    /// meant for an earlier link to the same peer is dropped.
    id: u64,
    initiator: bool,
    state: LinkState,
    /// One-way latency of the pair in milliseconds.
    latency: u32,
    /// Whether this pair can never connect.
    blocked: bool,
    /// When the last reliable message sent on this end arrives.
    reliable_last: u64,
}

/// What the simulator keeps about one peer of one client.
#[derive(Default)]
struct PeerState {
    local: Option<LocalLink>,
    /// When the client's nodes last introduced this peer, while they still do.
    introduced_at: Option<u64>,
    /// Whether the first join of this introduction is still to come.
    first_join_pending: bool,
    /// `OpenLink`s in this introduction.
    attempts: u32,
    /// When `PeerJoined` came, until `PeerLeft`.
    joined_at: Option<u64>,
    /// When the newest pose the client reported on this link was sent.
    pose_sent_at: Option<u64>,
    // Counted since the start and never reset.
    open_attempts: u64,
    joins: u64,
    lefts: u64,
    poses: u64,
}

/// What one client did in the measured window.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct ClientCounters {
    /// Bytes sent to nodes.
    pub node_tx_bytes: u64,
    /// Bytes received from nodes.
    pub node_rx_bytes: u64,
    /// Bytes sent to peers on the reliable channel.
    pub reliable_tx_bytes: u64,
    /// Bytes received from peers on the reliable channel.
    pub reliable_rx_bytes: u64,
    /// Bytes sent to peers as datagrams.
    pub datagram_tx_bytes: u64,
    /// Bytes received from peers as datagrams.
    pub datagram_rx_bytes: u64,
    /// Datagrams sent.
    pub datagrams_tx: u64,
    /// Datagrams received.
    pub datagrams_rx: u64,
    /// Datagrams this client sent that the network lost.
    pub datagrams_lost: u64,
    /// `OpenLink` outputs.
    pub open_attempts: u64,
    /// `OpenLink` outputs after the first in one introduction.
    pub retries: u64,
    /// Attempts that ended without a join while the peer was still introduced.
    pub connect_failures: u64,
    /// Joined links that ended while the peer was still introduced.
    pub drops: u64,
    /// `PeerJoined` events.
    pub joined: u64,
    /// `PeerLeft` events.
    pub left: u64,
    /// `PeerPose` events.
    pub poses: u64,
}

/// What a test may want to know about one client's dealings with one other. The counts run from
/// the start of the run and are never reset.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct PairStats {
    /// `OpenLink` outputs for the other client.
    pub open_attempts: u64,
    /// `PeerJoined` events for it.
    pub joins: u64,
    /// `PeerLeft` events for it.
    pub lefts: u64,
    /// `PeerPose` events from it.
    pub poses: u64,
    /// Whether it is joined now.
    pub joined: bool,
    /// Whether the transport holds an open link to it now.
    pub link_open: bool,
    /// The age of the newest pose held from it on the current link, in milliseconds.
    pub pose_age_ms: Option<u64>,
}

/// A simulated client.
struct SimClient {
    /// The numbers its keys are made from.
    person: u32,
    device: u32,
    key: PeerKey,
    identity: IdentityId,
    /// The state machine, or `None` while the client is offline.
    core: Option<Client>,
    /// Counts the client's lives, so events meant for an earlier one are dropped.
    epoch: u32,
    position: Vec3,
    velocity: Vec3,
    movement: Movement,
    /// Where it is walking to.
    target: Vec3,
    /// For `Movement::Patrol`: whether it is heading for `b`.
    towards_b: bool,
    /// For `Movement::Teleport`: when it jumps next.
    next_jump_at: u64,
    rng: Rng,
    slots: Vec<Slot>,
    links: BTreeMap<u32, PeerState>,
    wake_at: Option<u64>,
    spin: (u64, u32),
    counters: ClientCounters,
    online_since: Option<u64>,
    offline_since: Option<u64>,
    /// Time online within the measured window, not counting the current stretch.
    online_ms: u64,
    /// The last time something happened that excuses this client from the truth checks for a
    /// while: it came online, jumped, or gained or lost a node.
    stable_since: u64,
    // Sums over the samples in the window.
    samples: u64,
    introduced_sum: u64,
    joined_sum: u64,
    open_links_sum: u64,
}

/// A notable thing that happened to a client. See [`Sim::events`].
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Logged {
    /// When, in milliseconds since the start.
    pub at_ms: u64,
    /// To whom.
    pub client: ClientId,
    /// What.
    pub what: What,
}

/// What happened to a client.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum What {
    /// It came online.
    Online,
    /// It went offline, by leaving or by vanishing.
    Offline,
    /// It signed in to a node.
    NodeReady(NodeHandle),
    /// It lost a node.
    NodeLost(NodeHandle, NodeLostReason),
    /// It asked the transport for a link.
    OpenLink {
        /// The peer.
        peer: ClientId,
        /// Whether it makes the offer.
        initiator: bool,
    },
    /// `PeerJoined`.
    Joined(ClientId),
    /// `PeerLeft`.
    Left(ClientId),
}

/// The state of the ground-truth checks between samples.
#[derive(Default)]
struct Truth {
    /// Pairs that are near and should be joined: since when, and whether already counted.
    near: BTreeMap<(u32, u32), (u64, bool)>,
    /// A client and a far peer it is joined to: since when, and whether already counted.
    far: BTreeMap<(u32, u32), (u64, bool)>,
    /// A client and an offline peer it is joined to, already counted.
    ghosts: BTreeSet<(u32, u32)>,
    report: TruthReport,
    staleness: [Histogram; 4],
    join_latency: Histogram,
    max_receive: u64,
    max_send: u64,
    max_joined: u64,
    examples: Vec<String>,
}

/// Many clients and several nodes on a simulated network with virtual time.
///
/// See the [crate docs](crate) for what it models and how to write a scenario.
pub struct Sim {
    cfg: SimConfig,
    /// Milliseconds since the start.
    now: u64,
    seq: u64,
    queue: BinaryHeap<Entry>,
    nodes: Vec<SimNode>,
    clients: Vec<SimClient>,
    key_index: HashMap<PeerKey, u32>,
    conns: HashMap<u64, Conn>,
    next_conn: u64,
    next_link: u64,
    /// What each pair's link is like: its latency and whether it can never connect.
    pairs: HashMap<(u32, u32), (u32, bool)>,
    /// Pairs that can never connect and were introduced at least once.
    blocked_seen: BTreeSet<(u32, u32)>,
    /// Drives the network: jitter, loss, reconnect delays, node seeds.
    rng: Rng,
    /// Drives the sampling times only, so measuring never changes what is measured.
    rng_sample: Rng,
    rng_churn: Rng,
    hasher: blake3::Hasher,
    log: Vec<Logged>,
    truth: Truth,
    anomalies: Anomalies,
    measure_from: u64,
    events: u64,
    wall: Duration,
    keys_wall: Duration,
    profile: [(Duration, u64); PROFILE_NAMES.len()],
    sampling: bool,
}

impl Sim {
    /// An empty world at time zero.
    pub fn new(cfg: SimConfig) -> Self {
        let seed = cfg.seed;
        Self {
            cfg,
            now: 0,
            seq: 0,
            queue: BinaryHeap::new(),
            nodes: Vec::new(),
            clients: Vec::new(),
            key_index: HashMap::new(),
            conns: HashMap::new(),
            next_conn: 1,
            next_link: 1,
            pairs: HashMap::new(),
            blocked_seen: BTreeSet::new(),
            rng: Rng::new(seed, 1),
            rng_sample: Rng::new(seed, 2),
            rng_churn: Rng::new(seed, 3),
            hasher: blake3::Hasher::new(),
            log: Vec::new(),
            truth: Truth::default(),
            anomalies: Anomalies::default(),
            measure_from: 0,
            events: 0,
            wall: Duration::ZERO,
            keys_wall: Duration::ZERO,
            profile: [(Duration::ZERO, 0); PROFILE_NAMES.len()],
            sampling: false,
        }
    }

    // -----------------------------------------------------------------------------------------
    // Building a scenario
    // -----------------------------------------------------------------------------------------

    /// Starts a node. Clients added afterwards connect to it unless told otherwise.
    pub fn add_node(&mut self) -> NodeHandle {
        let index = self.nodes.len() as u16;
        let mut name = [0u8; 32];
        name[..8].copy_from_slice(b"sim-node");
        name[8..10].copy_from_slice(&index.to_le_bytes());
        let id = NodeId(Bytes32(name));
        let core = Node::new(self.node_config(id), self.rng.bytes32());
        self.nodes.push(SimNode {
            id,
            core: Some(core),
            epoch: 0,
            wake_at: None,
            spin: (0, 0),
            conns: BTreeSet::new(),
            rx_bytes: 0,
            tx_bytes: 0,
            messages_rx: 0,
            messages_tx: 0,
            peers_messages: 0,
            signals_passed: 0,
        });
        NodeHandle(index)
    }

    /// Adds a client. It comes online now, or at [`ClientSpec::join_at_ms`].
    pub fn add_client(&mut self, spec: ClientSpec) -> ClientId {
        let index = self.clients.len() as u32;
        let (person, device) = match spec.same_person_as {
            Some(other) => {
                let person = self.clients[other.0 as usize].person;
                let devices = self.clients.iter().filter(|client| client.person == person).count() as u32;
                (person, devices)
            }
            None => (index, 0),
        };
        let started = Instant::now();
        let identity = device_identity(self.cfg.key_seed, person, device);
        self.keys_wall += started.elapsed();
        let key = identity.key.public();
        assert!(self.key_index.insert(key, index).is_none(), "two simulated clients share a device key");

        let nodes: Vec<u16> = match &spec.nodes {
            Some(nodes) => nodes.iter().map(|node| node.0).collect(),
            None => (0..self.nodes.len() as u16).collect(),
        };
        let (low, high) = self.cfg.node_link.latency_ms;
        let seed = self.cfg.seed;
        let slots = nodes
            .into_iter()
            .map(|node| {
                assert!((node as usize) < self.nodes.len(), "a client names a node that was not added");
                let mut input = [0u8; 14];
                input[..8].copy_from_slice(&seed.to_le_bytes());
                input[8..12].copy_from_slice(&index.to_le_bytes());
                input[12..].copy_from_slice(&node.to_le_bytes());
                let hash = blake3::hash(&input);
                let pick = u64::from_le_bytes(hash.as_bytes()[..8].try_into().expect("eight bytes"));
                let latency = low + (pick % u64::from(high.saturating_sub(low) + 1)) as u32;
                Slot {
                    node,
                    conn: None,
                    latency,
                    ready: false,
                    failures: 0,
                    lost: None,
                    announced_at: None,
                    tx_bytes: 0,
                    rx_bytes: 0,
                    connected_ms: 0,
                    connected_since: None,
                }
            })
            .collect();

        let join_at = spec.join_at_ms.unwrap_or(self.now).max(self.now);
        self.clients.push(SimClient {
            person,
            device,
            key,
            identity: identity.id(),
            core: None,
            epoch: 0,
            position: spec.position,
            velocity: [0.0; 3],
            movement: spec.movement,
            target: spec.position,
            towards_b: false,
            next_jump_at: 0,
            rng: Rng::new(seed, 1000 + u64::from(index)),
            slots,
            links: BTreeMap::new(),
            wake_at: None,
            spin: (0, 0),
            counters: ClientCounters::default(),
            online_since: None,
            offline_since: None,
            online_ms: 0,
            stable_since: 0,
            samples: 0,
            introduced_sum: 0,
            joined_sum: 0,
            open_links_sum: 0,
        });
        self.push(join_at, Ev::Action(Action::Join(ClientId(index))));
        ClientId(index)
    }

    /// Does `action` at `at_ms` (milliseconds since the start), or now if that is in the past.
    pub fn schedule(&mut self, at_ms: u64, action: Action) {
        self.push(at_ms.max(self.now), Ev::Action(action));
    }

    // -----------------------------------------------------------------------------------------
    // Running
    // -----------------------------------------------------------------------------------------

    /// Runs every event up to and including `until_ms` (milliseconds since the start), then sets
    /// the clock there.
    pub fn run_until(&mut self, until_ms: u64) {
        let started = Instant::now();
        if !self.sampling && self.cfg.truth.sample_ms > 0 {
            self.sampling = true;
            let first = self.now + u64::from(self.cfg.truth.sample_ms);
            self.push(first, Ev::Sample);
        }
        let profile = self.cfg.profile;
        while self.queue.peek().is_some_and(|entry| entry.at <= until_ms) {
            let entry = self.queue.pop().expect("peeked above");
            self.now = entry.at;
            self.events += 1;
            if profile {
                let before = Instant::now();
                let kind = self.handle(entry.ev);
                self.profile[kind].0 += before.elapsed();
                self.profile[kind].1 += 1;
            } else {
                self.handle(entry.ev);
            }
        }
        self.now = self.now.max(until_ms);
        self.wall += started.elapsed();
    }

    /// Runs for `ms` more milliseconds.
    pub fn run_for(&mut self, ms: u64) {
        self.run_until(self.now + ms);
    }

    /// Milliseconds since the start.
    pub fn now_ms(&self) -> u64 {
        self.now
    }

    /// Starts the measured window again from now: every counter, histogram and violation count in
    /// the [`Report`] goes back to zero. The per-pair counts in [`PairStats`], the event list and
    /// the transcript hash are kept.
    pub fn reset_measurements(&mut self) {
        let now = self.now;
        self.measure_from = now;
        self.anomalies = Anomalies::default();
        self.truth.report = TruthReport::default();
        self.truth.staleness = Default::default();
        self.truth.join_latency = Histogram::default();
        self.truth.max_receive = 0;
        self.truth.max_send = 0;
        self.truth.max_joined = 0;
        self.truth.examples.clear();
        for client in &mut self.clients {
            client.counters = ClientCounters::default();
            client.online_ms = 0;
            client.online_since = client.online_since.map(|_| now);
            client.samples = 0;
            client.introduced_sum = 0;
            client.joined_sum = 0;
            client.open_links_sum = 0;
            for slot in &mut client.slots {
                slot.tx_bytes = 0;
                slot.rx_bytes = 0;
                slot.connected_ms = 0;
                slot.connected_since = slot.connected_since.map(|_| now);
            }
        }
        for node in &mut self.nodes {
            node.rx_bytes = 0;
            node.tx_bytes = 0;
            node.messages_rx = 0;
            node.messages_tx = 0;
            node.peers_messages = 0;
            node.signals_passed = 0;
        }
    }

    // -----------------------------------------------------------------------------------------
    // Looking
    // -----------------------------------------------------------------------------------------

    /// How many clients were added.
    pub fn client_count(&self) -> usize {
        self.clients.len()
    }

    /// Every client, in the order they were added.
    pub fn client_ids(&self) -> impl Iterator<Item = ClientId> + use<> {
        (0..self.clients.len() as u32).map(ClientId)
    }

    /// A read-only view of one client.
    pub fn client(&self, id: ClientId) -> ClientRef<'_> {
        ClientRef { sim: self, index: id.0 }
    }

    /// How busy a node is, or `None` while it is dead.
    pub fn node_stats(&self, node: NodeHandle) -> Option<NodeStats> {
        self.nodes[node.0 as usize].core.as_ref().map(Node::stats)
    }

    /// The true distance between two clients in metres.
    pub fn distance(&self, a: ClientId, b: ClientId) -> f32 {
        mv_interest::distance(self.clients[a.0 as usize].position, self.clients[b.0 as usize].position)
    }

    /// Whether a link between the two can ever open (see
    /// [`crate::PeerLinkConfig::blocked_fraction`]).
    pub fn can_connect(&self, a: ClientId, b: ClientId) -> bool {
        !self.pair_properties_uncached(a.0, b.0).1
    }

    /// Every pair of clients that are joined to each other right now, smaller id first.
    pub fn joined_pairs(&self) -> BTreeSet<(ClientId, ClientId)> {
        let mut pairs = BTreeSet::new();
        for a in self.client_ids() {
            for b in self.client(a).joined() {
                if a < b && self.client(b).joined().contains(&a) {
                    pairs.insert((a, b));
                }
            }
        }
        pairs
    }

    /// The notable things that happened so far, oldest first. Empty if
    /// [`SimConfig::log_events`] is off.
    pub fn events(&self) -> &[Logged] {
        &self.log
    }

    /// The hash of every delivered message and client event so far, in hex.
    pub fn transcript_hash(&self) -> String {
        if self.cfg.transcript { self.hasher.finalize().to_hex().to_string() } else { String::new() }
    }

    /// Everything measured since the last [`Sim::reset_measurements`].
    pub fn report(&self) -> Report {
        let now = self.now;
        let window_ms = now - self.measure_from;
        let mut truth = self.truth.report;
        let mut examples = self.truth.examples.clone();

        // Each client's events must add up to what its state machine shows.
        for (index, client) in self.clients.iter().enumerate() {
            let Some(core) = &client.core else { continue };
            let shown: BTreeSet<u32> =
                core.peers().iter().filter(|view| view.joined).filter_map(|view| self.index_of(&view.peer)).collect();
            let counted: BTreeSet<u32> =
                client.links.iter().filter(|(_, state)| state.joined_at.is_some()).map(|(peer, _)| *peer).collect();
            if shown != counted {
                truth.unbalanced_events += 1;
                if examples.len() < MAX_EXAMPLES {
                    examples.push(format!(
                        "client {index}: events say {} peers are joined, peers() shows {}",
                        counted.len(),
                        shown.len()
                    ));
                }
            }
        }

        let seconds = |ms: u64| ms as f64 / 1000.0;
        let mut rates: [Vec<f64>; 8] = Default::default();
        let mut links = LinkCounts { blocked_pairs: self.blocked_seen.len() as u64, ..LinkCounts::default() };
        let (mut introduced, mut joined, mut open_links) = (Vec::new(), Vec::new(), Vec::new());
        for client in &self.clients {
            let counters = &client.counters;
            links.open_attempts += counters.open_attempts;
            links.retries += counters.retries;
            links.connect_failures += counters.connect_failures;
            links.drops += counters.drops;
            links.joined += counters.joined;
            links.left += counters.left;
            let online_ms = client.online_ms + client.online_since.map_or(0, |since| now - since);
            if online_ms > 0 {
                let per_second = |bytes: u64| bytes as f64 / seconds(online_ms);
                let sent = counters.node_tx_bytes + counters.reliable_tx_bytes + counters.datagram_tx_bytes;
                let received = counters.node_rx_bytes + counters.reliable_rx_bytes + counters.datagram_rx_bytes;
                let values = [
                    counters.node_tx_bytes,
                    counters.node_rx_bytes,
                    counters.reliable_tx_bytes,
                    counters.reliable_rx_bytes,
                    counters.datagram_tx_bytes,
                    counters.datagram_rx_bytes,
                    sent,
                    received,
                ];
                for (list, value) in rates.iter_mut().zip(values) {
                    list.push(per_second(value));
                }
            }
            if client.samples > 0 {
                let mean = |sum: u64| sum as f64 / client.samples as f64;
                introduced.push(mean(client.introduced_sum));
                joined.push(mean(client.joined_sum));
                open_links.push(mean(client.open_links_sum));
            }
        }
        let [node_tx, node_rx, reliable_tx, reliable_rx, datagram_tx, datagram_rx, total_tx, total_rx] =
            rates.map(Summary::of);

        let nodes = self
            .nodes
            .iter()
            .enumerate()
            .map(|(index, node)| {
                let stats = node.core.as_ref().map(Node::stats).unwrap_or_default();
                let (mut per_rx, mut per_tx) = (Vec::new(), Vec::new());
                for client in &self.clients {
                    for slot in client.slots.iter().filter(|slot| slot.node as usize == index) {
                        let connected_ms = slot.connected_ms + slot.connected_since.map_or(0, |since| now - since);
                        if connected_ms > 0 {
                            // The node receives what the client sent, and the other way round.
                            per_rx.push(slot.tx_bytes as f64 / seconds(connected_ms));
                            per_tx.push(slot.rx_bytes as f64 / seconds(connected_ms));
                        }
                    }
                }
                let rate = |bytes: u64| if window_ms == 0 { 0.0 } else { bytes as f64 / seconds(window_ms) };
                NodeReport {
                    index: index as u16,
                    up: node.core.is_some(),
                    sessions: stats.sessions,
                    placed: stats.placed,
                    rx_bps: rate(node.rx_bytes),
                    tx_bps: rate(node.tx_bytes),
                    per_client_rx_bps: Summary::of(per_rx),
                    per_client_tx_bps: Summary::of(per_tx),
                    messages_rx: node.messages_rx,
                    messages_tx: node.messages_tx,
                    peers_messages: node.peers_messages,
                    signals_passed: node.signals_passed,
                }
            })
            .collect();

        let wall_ms = self.wall.as_secs_f64() * 1000.0;
        let mut profile: Vec<(&'static str, f64, u64)> = Vec::new();
        if self.cfg.profile {
            let mut handled = 0.0;
            for (name, (time, count)) in PROFILE_NAMES.iter().zip(self.profile).take(P_QUEUE) {
                let ms = time.as_secs_f64() * 1000.0;
                handled += ms;
                profile.push((*name, ms, count));
            }
            profile.push((PROFILE_NAMES[P_QUEUE], (wall_ms - handled).max(0.0), self.events));
        }

        Report {
            seed: self.cfg.seed,
            clients: self.clients.len(),
            clients_online: self.clients.iter().filter(|client| client.core.is_some()).count(),
            sim_ms: now,
            window_ms,
            events: self.events,
            transcript: self.transcript_hash(),
            traffic: ClientTraffic {
                node_tx,
                node_rx,
                peer_reliable_tx: reliable_tx,
                peer_reliable_rx: reliable_rx,
                peer_datagram_tx: datagram_tx,
                peer_datagram_rx: datagram_rx,
                total_tx,
                total_rx,
            },
            nodes,
            peers: PeerCounts {
                introduced: Summary::of(introduced),
                joined: Summary::of(joined),
                open_links: Summary::of(open_links),
                max_receive: self.truth.max_receive,
                max_send: self.truth.max_send,
                max_joined: self.truth.max_joined,
            },
            links,
            join_latency_ms: self.truth.join_latency.summary(),
            staleness: Staleness {
                near: self.truth.staleness[0].summary(),
                medium: self.truth.staleness[1].summary(),
                far: self.truth.staleness[2].summary(),
                unflagged: self.truth.staleness[3].summary(),
            },
            truth,
            anomalies: self.anomalies,
            examples,
            wall: WallClock {
                wall_ms,
                sim_seconds_per_second: if wall_ms > 0.0 { now as f64 / wall_ms } else { 0.0 },
                keys_ms: self.keys_wall.as_secs_f64() * 1000.0,
                profile,
            },
        }
    }

    // -----------------------------------------------------------------------------------------
    // The queue
    // -----------------------------------------------------------------------------------------

    fn push(&mut self, at: u64, ev: Ev) {
        self.seq += 1;
        self.queue.push(Entry { at, seq: self.seq, ev });
    }

    /// The time the state machines are given: Unix milliseconds.
    fn unix(&self) -> u64 {
        self.cfg.unix_start_ms + self.now
    }

    /// Adds one record to the transcript hash.
    fn note(&mut self, tag: u8, a: u64, b: u64, bytes: &[u8]) {
        if !self.cfg.transcript {
            return;
        }
        let mut head = [0u8; 29];
        head[..8].copy_from_slice(&self.now.to_le_bytes());
        head[8] = tag;
        head[9..17].copy_from_slice(&a.to_le_bytes());
        head[17..25].copy_from_slice(&b.to_le_bytes());
        head[25..].copy_from_slice(&(bytes.len() as u32).to_le_bytes());
        self.hasher.update(&head);
        self.hasher.update(bytes);
    }

    fn record(&mut self, client: u32, what: What) {
        if self.cfg.log_events {
            self.log.push(Logged { at_ms: self.now, client: ClientId(client), what });
        }
    }

    fn example(&mut self, text: String) {
        if self.truth.examples.len() < MAX_EXAMPLES {
            self.truth.examples.push(format!("{:.3} s: {text}", self.now as f64 / 1000.0));
        }
    }

    fn index_of(&self, key: &PeerKey) -> Option<u32> {
        self.key_index.get(key).copied()
    }

    fn node_config(&self, id: NodeId) -> NodeConfig {
        NodeConfig { id, ..self.cfg.node.clone() }
    }

    /// Handles one event and says which kind it was, for the profile.
    fn handle(&mut self, ev: Ev) -> usize {
        match ev {
            Ev::Step { client, epoch } => {
                self.step(client, epoch);
                P_STEP
            }
            Ev::ClientWake { client, epoch } => {
                self.client_wake(client, epoch);
                P_CLIENT_TICK
            }
            Ev::NodeWake { node, epoch } => {
                self.node_wake(node, epoch);
                P_NODE_TICK
            }
            Ev::ConnOpen { conn } => {
                self.conn_open(conn);
                P_CONN
            }
            Ev::NodeRx { conn, bytes } => self.node_rx(conn, &bytes),
            Ev::ClientRx { conn, bytes } => self.client_rx(conn, &bytes),
            Ev::ClosedAtClient { conn } => {
                self.closed_at_client(conn);
                P_CONN
            }
            Ev::ClosedAtNode { conn } => {
                self.closed_at_node(conn);
                P_CONN
            }
            Ev::Reconnect { client, epoch, node } => {
                let state = &self.clients[client as usize];
                if state.epoch == epoch && state.core.is_some() {
                    self.connect(client, node);
                }
                P_CONN
            }
            Ev::LinkUp { a, a_link, b, b_link } => {
                self.link_up(a, a_link, b, b_link);
                P_LINK_UP
            }
            Ev::PeerRx { to, to_link, from, reliable, sent_at, bytes } => {
                self.peer_rx(to, to_link, from, reliable, sent_at, &bytes);
                if reliable { P_PEER_RELIABLE } else { P_PEER_DATAGRAM }
            }
            Ev::LinkClosed { to, to_link, from } => {
                self.link_closed(to, to_link, from);
                P_OTHER
            }
            Ev::Churn { client, epoch } => {
                self.churn(client, epoch);
                P_OTHER
            }
            Ev::Action(action) => {
                self.act(action);
                P_OTHER
            }
            Ev::Sample => {
                self.sample();
                P_SAMPLE
            }
        }
    }

    // -----------------------------------------------------------------------------------------
    // Scheduled actions and churn
    // -----------------------------------------------------------------------------------------

    fn act(&mut self, action: Action) {
        match action {
            Action::Join(client) => self.join(client.0),
            Action::Leave(client) => self.leave(client.0),
            Action::Vanish(client) => self.vanish(client.0),
            Action::Restart(client) => {
                self.vanish(client.0);
                self.join(client.0);
            }
            Action::Teleport(client, position) => {
                let state = &mut self.clients[client.0 as usize];
                state.position = position;
                state.target = position;
                state.stable_since = self.now;
            }
            Action::SetMovement(client, movement) => {
                let state = &mut self.clients[client.0 as usize];
                state.movement = movement;
                state.towards_b = false;
                state.target = state.position;
                state.next_jump_at = self.now;
            }
            Action::KillNode(node) => self.kill_node(node.0),
            Action::StartNode(node) => self.start_node(node.0),
        }
    }

    /// Brings an offline client online with a fresh state machine.
    fn join(&mut self, c: u32) {
        let now = self.now;
        let key_seed = self.cfg.key_seed;
        let config = self.cfg.client;
        let step = u64::from(self.cfg.step_ms.max(1));
        let client = &mut self.clients[c as usize];
        if client.core.is_some() {
            return;
        }
        let started = Instant::now();
        let identity = device_identity(key_seed, client.person, client.device);
        self.keys_wall += started.elapsed();
        client.core = Some(Client::new(config, identity));
        client.epoch += 1;
        client.online_since = Some(now.max(self.measure_from));
        client.offline_since = None;
        client.stable_since = now;
        client.wake_at = None;
        client.towards_b = false;
        client.target = client.position;
        client.next_jump_at = now;
        let epoch = client.epoch;
        // Clients do not all move in the same millisecond.
        let phase = client.rng.between(0, step - 1);
        let nodes: Vec<u16> = client.slots.iter().map(|slot| slot.node).collect();
        for slot in &mut client.slots {
            slot.failures = 0;
            slot.lost = None;
        }
        self.record(c, What::Online);
        self.note(b'J', u64::from(c), 0, &[]);
        for node in nodes {
            self.connect(c, node);
        }
        self.push(now + phase, Ev::Step { client: c, epoch });
        if let Some(churn) = self.cfg.churn
            && churn.leave_rate_per_s > 0.0
        {
            let stay_ms = self.rng_churn.exponential(1000.0 / churn.leave_rate_per_s);
            self.push(now + stay_ms as u64 + 1, Ev::Churn { client: c, epoch });
        }
    }

    /// A client leaves cleanly: it says so, then drops its connections.
    fn leave(&mut self, c: u32) {
        let unix = self.unix();
        let Some(core) = self.clients[c as usize].core.as_mut() else { return };
        core.leave(unix);
        self.sync_introduced(c);
        self.pump_client(c, None);
        let client = &self.clients[c as usize];
        if client.links.values().any(|state| state.joined_at.is_some()) {
            self.truth.report.unbalanced_events += 1;
            self.example(format!("client {c} left without a PeerLeft for every joined peer"));
        }
        let nodes: Vec<u16> = self.clients[c as usize].slots.iter().map(|slot| slot.node).collect();
        for node in nodes {
            self.client_drop_conn(c, node, true, false);
        }
        self.go_offline(c);
    }

    /// A client vanishes: nothing is sent, and whatever is on its way to it is dropped.
    fn vanish(&mut self, c: u32) {
        if self.clients[c as usize].core.is_none() {
            return;
        }
        let nodes: Vec<u16> = self.clients[c as usize].slots.iter().map(|slot| slot.node).collect();
        for node in nodes {
            self.client_drop_conn(c, node, false, false);
        }
        self.go_offline(c);
    }

    /// Drops everything the simulator holds for a client's current life. Peers whose links were
    /// still open find out when their transport gives the link up.
    fn go_offline(&mut self, c: u32) {
        let now = self.now;
        let dead_after = u64::from(self.cfg.peer_link.dead_after_ms);
        let measure_from = self.measure_from;
        let client = &mut self.clients[c as usize];
        client.core = None;
        client.epoch += 1;
        client.wake_at = None;
        if let Some(since) = client.online_since.take() {
            client.online_ms += now - since.max(measure_from);
        }
        client.offline_since = Some(now);
        let mut orphans = Vec::new();
        for (peer, state) in &mut client.links {
            if let Some(LocalLink { state: LinkState::Open { remote }, .. }) = state.local.take() {
                orphans.push((*peer, remote));
            }
            state.introduced_at = None;
            state.first_join_pending = false;
            state.attempts = 0;
            state.joined_at = None;
            state.pose_sent_at = None;
        }
        for (peer, remote) in orphans {
            self.push(now + dead_after, Ev::LinkClosed { to: peer, to_link: remote, from: c });
        }
        self.record(c, What::Offline);
        self.note(b'Q', u64::from(c), 0, &[]);
    }

    fn churn(&mut self, c: u32, epoch: u32) {
        let Some(churn) = self.cfg.churn else { return };
        let client = &self.clients[c as usize];
        if client.epoch != epoch || client.core.is_none() {
            return;
        }
        if self.rng_churn.chance(churn.vanish_fraction) {
            self.vanish(c);
        } else {
            self.leave(c);
        }
        let away = self.rng_churn.between(u64::from(churn.offline_ms.0), u64::from(churn.offline_ms.1));
        self.push(self.now + away.max(1), Ev::Action(Action::Join(ClientId(c))));
    }

    fn kill_node(&mut self, n: u16) {
        let node = &mut self.nodes[n as usize];
        if node.core.take().is_none() {
            return;
        }
        node.epoch += 1;
        node.wake_at = None;
        let conns: Vec<u64> = std::mem::take(&mut node.conns).into_iter().collect();
        self.note(b'K', u64::from(n), 0, &[]);
        for id in conns {
            let Some(conn) = self.conns.get_mut(&id) else { continue };
            conn.node_open = false;
            if conn.client_open {
                let at = (self.now + u64::from(conn.latency)).max(conn.to_client_last);
                conn.to_client_last = at;
                self.push(at, Ev::ClosedAtClient { conn: id });
            } else {
                self.conns.remove(&id);
            }
        }
    }

    fn start_node(&mut self, n: u16) {
        if self.nodes[n as usize].core.is_some() {
            return;
        }
        let seed = self.rng.bytes32();
        let config = self.node_config(self.nodes[n as usize].id);
        let node = &mut self.nodes[n as usize];
        node.core = Some(Node::new(config, seed));
        node.epoch += 1;
        self.note(b'S', u64::from(n), 0, &[]);
    }

    // -----------------------------------------------------------------------------------------
    // Movement
    // -----------------------------------------------------------------------------------------

    fn step(&mut self, c: u32, epoch: u32) {
        let now = self.now;
        let unix = self.unix();
        let step_ms = self.cfg.step_ms.max(1);
        let client = &mut self.clients[c as usize];
        if client.epoch != epoch {
            return;
        }
        client.advance(step_ms as f32 / 1000.0, now);
        let pose = client.pose();
        let Some(core) = client.core.as_mut() else { return };
        core.set_pose(pose, unix);
        self.pump_client(c, None);
        self.push(now + u64::from(step_ms), Ev::Step { client: c, epoch });
    }

    // -----------------------------------------------------------------------------------------
    // Driving a client
    // -----------------------------------------------------------------------------------------

    /// Acts on everything the client wants done, then makes sure it is woken at its deadline.
    /// `pose_sent_at` is when the datagram being delivered was sent, if that is what led here.
    fn pump_client(&mut self, c: u32, pose_sent_at: Option<u64>) {
        loop {
            let Some(core) = self.clients[c as usize].core.as_mut() else { return };
            let Some(output) = core.poll_output() else { break };
            self.client_output(c, output, pose_sent_at);
        }
        self.schedule_client_wake(c);
    }

    fn schedule_client_wake(&mut self, c: u32) {
        let start = self.cfg.unix_start_ms;
        let now = self.now;
        let client = &mut self.clients[c as usize];
        let Some(core) = &client.core else { return };
        match core.next_deadline_ms() {
            None => client.wake_at = None,
            Some(deadline) => {
                // A deadline that is not in the future means there is work now.
                let mut at = deadline.saturating_sub(start).max(now);
                if client.spin.0 == now && client.spin.1 > SPIN_LIMIT && at == now {
                    at = now + 1;
                }
                if client.wake_at != Some(at) {
                    client.wake_at = Some(at);
                    let epoch = client.epoch;
                    self.push(at, Ev::ClientWake { client: c, epoch });
                }
            }
        }
    }

    fn client_wake(&mut self, c: u32, epoch: u32) {
        let now = self.now;
        let unix = self.unix();
        let client = &mut self.clients[c as usize];
        // A wake-up that was replaced by an earlier or later one is still in the queue: skip it.
        if client.epoch != epoch || client.wake_at != Some(now) {
            return;
        }
        client.wake_at = None;
        client.spin = if client.spin.0 == now { (now, client.spin.1 + 1) } else { (now, 0) };
        let spinning = client.spin.1 == SPIN_LIMIT + 1;
        let Some(core) = client.core.as_mut() else { return };
        core.tick(unix);
        if spinning {
            self.anomalies.busy_loops += 1;
            self.example(format!("client {c} asked for a tick at the same instant {SPIN_LIMIT} times over"));
        }
        self.pump_client(c, None);
    }

    fn client_output(&mut self, c: u32, output: ClientOutput, pose_sent_at: Option<u64>) {
        match output {
            ClientOutput::SendNode { node, message } => self.client_send_node(c, node.0, &message),
            ClientOutput::DisconnectNode { node } => self.client_drop_conn(c, node.0, true, true),
            ClientOutput::OpenLink { peer, initiator } => self.transport_open(c, peer, initiator),
            ClientOutput::CloseLink { peer } => self.transport_close(c, peer),
            ClientOutput::Signal { peer, payload } => self.transport_signal(c, peer, &payload),
            ClientOutput::SendReliable { peer, message } => {
                self.transport_send(c, peer, true, message.encode(), PeerReliable::MAX_LEN);
            }
            ClientOutput::SendDatagram { peer, message } => {
                self.transport_send(c, peer, false, message.encode(), PeerDatagram::MAX_LEN);
            }
            ClientOutput::Event(event) => self.client_event(c, event, pose_sent_at),
        }
    }

    fn client_event(&mut self, c: u32, event: ClientEvent, pose_sent_at: Option<u64>) {
        let now = self.now;
        match event {
            ClientEvent::NodeReady { node } => {
                let client = &mut self.clients[c as usize];
                client.stable_since = now;
                if let Some(slot) = client.slots.iter_mut().find(|slot| slot.node == node.0) {
                    slot.ready = true;
                    slot.failures = 0;
                }
                self.note(b'r', u64::from(c), u64::from(node.0), &[]);
                self.record(c, What::NodeReady(NodeHandle(node.0)));
            }
            ClientEvent::NodeLost { node, reason } => {
                let client = &mut self.clients[c as usize];
                client.stable_since = now;
                if let Some(slot) = client.slots.iter_mut().find(|slot| slot.node == node.0) {
                    slot.ready = false;
                    slot.lost = Some(reason);
                }
                self.anomalies.node_losses += 1;
                match reason {
                    NodeLostReason::Bye(ByeReason::Expired) => self.anomalies.sessions_expired += 1,
                    NodeLostReason::ProtocolError | NodeLostReason::Bye(ByeReason::ProtocolError) => {
                        self.anomalies.protocol_errors += 1;
                    }
                    NodeLostReason::Rejected(_) => self.anomalies.rejected += 1,
                    _ => {}
                }
                self.note(b'l', u64::from(c), u64::from(node.0), &[]);
                self.record(c, What::NodeLost(NodeHandle(node.0), reason));
            }
            ClientEvent::PeerJoined { peer, identity } => {
                let Some(p) = self.index_of(&peer) else {
                    self.truth.report.unbalanced_events += 1;
                    return;
                };
                if identity != self.clients[p as usize].identity {
                    self.truth.report.identity_mismatches += 1;
                    self.example(format!("client {c} was shown a wrong identity for client {p}"));
                }
                if self.pair_properties(c, p).1 {
                    self.truth.report.blocked_joined += 1;
                }
                let client = &mut self.clients[c as usize];
                client.counters.joined += 1;
                let state = client.links.entry(p).or_default();
                let again = state.joined_at.replace(now).is_some();
                state.pose_sent_at = None;
                state.joins += 1;
                let waited = match state.introduced_at {
                    Some(since) if std::mem::take(&mut state.first_join_pending) => Some(now - since),
                    _ => None,
                };
                if let Some(waited) = waited {
                    self.truth.join_latency.add(waited);
                }
                if again {
                    self.truth.report.unbalanced_events += 1;
                    self.example(format!("client {c} got PeerJoined twice for client {p}"));
                }
                self.note(b'j', u64::from(c), u64::from(p), &[]);
                self.record(c, What::Joined(ClientId(p)));
            }
            ClientEvent::PeerPose { peer, .. } => {
                let Some(p) = self.index_of(&peer) else { return };
                let client = &mut self.clients[c as usize];
                client.counters.poses += 1;
                let state = client.links.entry(p).or_default();
                state.poses += 1;
                let joined = state.joined_at.is_some();
                let mut backwards = false;
                if let Some(sent_at) = pose_sent_at {
                    backwards = state.pose_sent_at.is_some_and(|held| sent_at < held);
                    state.pose_sent_at = Some(sent_at);
                }
                if backwards {
                    self.truth.report.pose_regressions += 1;
                    self.example(format!("client {c} was shown an older pose of client {p} after a newer one"));
                }
                if !joined {
                    self.truth.report.unbalanced_events += 1;
                    self.example(format!("client {c} got a pose from client {p}, which is not joined"));
                }
                self.note(b'p', u64::from(c), u64::from(p), &[]);
            }
            ClientEvent::PeerLeft { peer } => {
                let Some(p) = self.index_of(&peer) else {
                    self.truth.report.unbalanced_events += 1;
                    return;
                };
                let client = &mut self.clients[c as usize];
                client.counters.left += 1;
                let state = client.links.entry(p).or_default();
                state.lefts += 1;
                state.pose_sent_at = None;
                if state.joined_at.take().is_none() {
                    self.truth.report.unbalanced_events += 1;
                    self.example(format!("client {c} got PeerLeft for client {p}, which was not joined"));
                }
                self.note(b'x', u64::from(c), u64::from(p), &[]);
                self.record(c, What::Left(ClientId(p)));
            }
        }
    }

    /// Brings the simulator's record of who is introduced in line with the client's, after an
    /// input that can change it. It must run before the outputs of that input are acted on, so
    /// that a `CloseLink` for a forgotten peer is not mistaken for a failed attempt.
    fn sync_introduced(&mut self, c: u32) {
        let now = self.now;
        let Some(core) = &self.clients[c as usize].core else { return };
        let mut present: Vec<u32> = core.peers().iter().filter_map(|view| self.index_of(&view.peer)).collect();
        present.sort_unstable();
        let client = &mut self.clients[c as usize];
        for (peer, state) in &mut client.links {
            if state.introduced_at.is_some() && present.binary_search(peer).is_err() {
                state.introduced_at = None;
                state.first_join_pending = false;
                state.attempts = 0;
            }
        }
        for peer in present {
            let state = client.links.entry(peer).or_default();
            if state.introduced_at.is_none() {
                state.introduced_at = Some(now);
                state.first_join_pending = true;
                state.attempts = 0;
            }
        }
    }

    // -----------------------------------------------------------------------------------------
    // Links between clients and nodes
    // -----------------------------------------------------------------------------------------

    /// Starts a connection from a client to one of its nodes. It reaches the node, or finds it
    /// down, one round trip later.
    fn connect(&mut self, c: u32, node: u16) {
        let now = self.now;
        let jitter = u64::from(self.cfg.node_link.jitter_ms);
        let client = &mut self.clients[c as usize];
        let Some(slot) = client.slots.iter_mut().find(|slot| slot.node == node) else { return };
        if slot.conn.is_some() {
            return;
        }
        let id = self.next_conn;
        self.next_conn += 1;
        slot.conn = Some(id);
        slot.lost = None;
        slot.announced_at = None;
        let latency = slot.latency;
        self.conns.insert(
            id,
            Conn { client: c, node, latency, to_node_last: 0, to_client_last: 0, client_open: true, node_open: false },
        );
        let at = now + 2 * u64::from(latency) + self.rng.between(0, jitter);
        self.push(at, Ev::ConnOpen { conn: id });
    }

    fn conn_open(&mut self, id: u64) {
        let now = self.now;
        let unix = self.unix();
        let Some(conn) = self.conns.get_mut(&id) else { return };
        if !conn.client_open {
            self.conns.remove(&id);
            return;
        }
        let (c, n) = (conn.client, conn.node);
        if self.nodes[n as usize].core.is_none() {
            // Nobody is listening.
            self.conns.remove(&id);
            self.anomalies.connects_refused += 1;
            if let Some(slot) = self.clients[c as usize].slots.iter_mut().find(|slot| slot.node == n) {
                slot.conn = None;
            }
            self.schedule_reconnect(c, n);
            return;
        }
        conn.node_open = true;
        let node = &mut self.nodes[n as usize];
        node.conns.insert(id);
        let node_id = node.id;
        node.core.as_mut().expect("checked above").connected(ConnId(id), unix);
        self.pump_node(n);
        let client = &mut self.clients[c as usize];
        if let Some(slot) = client.slots.iter_mut().find(|slot| slot.node == n) {
            slot.connected_since = Some(now);
        }
        if let Some(core) = client.core.as_mut() {
            core.node_connected(NodeSlot(n), node_id, unix);
            self.sync_introduced(c);
            self.pump_client(c, None);
        }
    }

    /// When something sent now on a connection arrives, keeping the order of what was sent before.
    fn arrival(&mut self, id: u64, to_node: bool) -> Option<u64> {
        let jitter = u64::from(self.cfg.node_link.jitter_ms);
        let extra = self.rng.between(0, jitter);
        let conn = self.conns.get_mut(&id)?;
        let last = if to_node { &mut conn.to_node_last } else { &mut conn.to_client_last };
        let at = (self.now + u64::from(conn.latency) + extra).max(*last);
        *last = at;
        Some(at)
    }

    fn client_send_node(&mut self, c: u32, node: u16, message: &ClientToNode) {
        let now = self.now;
        let bytes = message.encode();
        if bytes.len() > ClientToNode::MAX_LEN {
            self.anomalies.oversize_messages += 1;
        }
        let client = &mut self.clients[c as usize];
        let Some((slot, id)) =
            client.slots.iter_mut().find(|slot| slot.node == node).and_then(|slot| slot.conn.map(|id| (slot, id)))
        else {
            self.anomalies.sends_without_link += 1;
            return;
        };
        slot.tx_bytes += bytes.len() as u64;
        client.counters.node_tx_bytes += bytes.len() as u64;
        if matches!(message, ClientToNode::Announce { .. }) {
            // The rule on `ClientToNode::Announce`: no sooner than the minimum interval after the
            // last one, and no later than the maximum.
            let session = self.cfg.node.session;
            if let Some(gap) = slot.announced_at.replace(now).map(|last| now - last) {
                if gap < u64::from(session.announce_min_interval_ms) {
                    self.anomalies.announces_too_soon += 1;
                } else if gap > u64::from(session.announce_max_interval_ms) {
                    self.anomalies.announces_too_late += 1;
                }
            }
        }
        if let Some(at) = self.arrival(id, true) {
            self.push(at, Ev::NodeRx { conn: id, bytes });
        }
    }

    /// The client's end of a connection closes. `tell_node` is false when the client vanished and
    /// can tell nobody; `reconnect` says whether it will try the node again.
    fn client_drop_conn(&mut self, c: u32, node: u16, tell_node: bool, reconnect: bool) {
        let now = self.now;
        let measure_from = self.measure_from;
        let client = &mut self.clients[c as usize];
        let Some(slot) = client.slots.iter_mut().find(|slot| slot.node == node) else { return };
        slot.ready = false;
        if let Some(since) = slot.connected_since.take() {
            slot.connected_ms += now - since.max(measure_from);
        }
        let Some(id) = slot.conn.take() else { return };
        if let Some(conn) = self.conns.get_mut(&id) {
            conn.client_open = false;
            if !conn.node_open {
                self.conns.remove(&id);
            } else if tell_node && let Some(at) = self.arrival(id, true) {
                self.push(at, Ev::ClosedAtNode { conn: id });
            }
        }
        if reconnect {
            self.schedule_reconnect(c, node);
        }
    }

    /// Plans the next attempt at a node, unless the node made clear there is no point.
    fn schedule_reconnect(&mut self, c: u32, node: u16) {
        let config = self.cfg.reconnect;
        let client = &mut self.clients[c as usize];
        let epoch = client.epoch;
        let Some(slot) = client.slots.iter_mut().find(|slot| slot.node == node) else { return };
        // A replaced session means this device is signed in elsewhere; a refusal will be repeated.
        if matches!(slot.lost, Some(NodeLostReason::Bye(ByeReason::Replaced) | NodeLostReason::Rejected(_))) {
            return;
        }
        let delay = (u64::from(config.delay_ms) << slot.failures.min(20)).min(u64::from(config.max_delay_ms)).max(1);
        slot.failures += 1;
        let delay = delay - self.rng.between(0, delay / 4);
        self.push(self.now + delay, Ev::Reconnect { client: c, epoch, node });
    }

    fn client_rx(&mut self, id: u64, bytes: &[u8]) -> usize {
        let unix = self.unix();
        let Some(conn) = self.conns.get(&id) else { return P_CLIENT_OTHER };
        if !conn.client_open {
            return P_CLIENT_OTHER;
        }
        let (c, n) = (conn.client, conn.node);
        let slot = NodeSlot(n);
        self.note(b'c', u64::from(c), u64::from(n), bytes);
        let client = &mut self.clients[c as usize];
        client.counters.node_rx_bytes += bytes.len() as u64;
        if let Some(slot) = client.slots.iter_mut().find(|slot| slot.node == n) {
            slot.rx_bytes += bytes.len() as u64;
        }
        let Some(core) = client.core.as_mut() else { return P_CLIENT_OTHER };
        let kind = match NodeToClient::decode(bytes) {
            Ok(message) => {
                let kind = match &message {
                    NodeToClient::Challenge { .. } => P_CLIENT_CHALLENGE,
                    NodeToClient::Peers { .. } => P_CLIENT_PEERS,
                    NodeToClient::Signal { .. } => P_CLIENT_SIGNAL,
                    _ => P_CLIENT_OTHER,
                };
                core.node_received(slot, message, unix);
                kind
            }
            Err(_) => {
                self.anomalies.decode_errors += 1;
                core.node_protocol_error(slot, unix);
                P_CLIENT_OTHER
            }
        };
        let lost = self.clients[c as usize].core.as_ref().is_some_and(|core| core.node_id(slot).is_none());
        if kind == P_CLIENT_PEERS || lost {
            self.sync_introduced(c);
        }
        self.pump_client(c, None);
        kind
    }

    fn closed_at_client(&mut self, id: u64) {
        let unix = self.unix();
        let Some(conn) = self.conns.get(&id) else { return };
        if !conn.client_open {
            return;
        }
        let (c, n) = (conn.client, conn.node);
        self.client_drop_conn(c, n, false, false);
        self.conns.remove(&id);
        if let Some(core) = self.clients[c as usize].core.as_mut() {
            core.node_disconnected(NodeSlot(n), unix);
            self.sync_introduced(c);
            self.pump_client(c, None);
            self.schedule_reconnect(c, n);
        }
    }

    // -----------------------------------------------------------------------------------------
    // Driving a node
    // -----------------------------------------------------------------------------------------

    fn pump_node(&mut self, n: u16) {
        loop {
            let Some(core) = self.nodes[n as usize].core.as_mut() else { return };
            let Some(output) = core.poll_output() else { break };
            match output {
                NodeOutput::Send { conn, message } => {
                    let bytes = message.encode();
                    if bytes.len() > NodeToClient::MAX_LEN {
                        self.anomalies.oversize_messages += 1;
                    }
                    let node = &mut self.nodes[n as usize];
                    node.tx_bytes += bytes.len() as u64;
                    node.messages_tx += 1;
                    match message {
                        NodeToClient::Peers { .. } => node.peers_messages += 1,
                        NodeToClient::Signal { .. } => node.signals_passed += 1,
                        _ => {}
                    }
                    if self.conns.get(&conn.0).is_some_and(|conn| conn.node_open && conn.client_open)
                        && let Some(at) = self.arrival(conn.0, false)
                    {
                        self.push(at, Ev::ClientRx { conn: conn.0, bytes });
                    }
                }
                NodeOutput::Close { conn } => {
                    self.nodes[n as usize].conns.remove(&conn.0);
                    let Some(state) = self.conns.get_mut(&conn.0) else { continue };
                    state.node_open = false;
                    if !state.client_open {
                        self.conns.remove(&conn.0);
                    } else if let Some(at) = self.arrival(conn.0, false) {
                        self.push(at, Ev::ClosedAtClient { conn: conn.0 });
                    }
                }
            }
        }
        self.schedule_node_wake(n);
    }

    fn schedule_node_wake(&mut self, n: u16) {
        let start = self.cfg.unix_start_ms;
        let now = self.now;
        let node = &mut self.nodes[n as usize];
        let Some(core) = &node.core else { return };
        match core.next_deadline_ms() {
            None => node.wake_at = None,
            Some(deadline) => {
                let mut at = deadline.saturating_sub(start).max(now);
                if node.spin.0 == now && node.spin.1 > SPIN_LIMIT && at == now {
                    at = now + 1;
                }
                if node.wake_at != Some(at) {
                    node.wake_at = Some(at);
                    let epoch = node.epoch;
                    self.push(at, Ev::NodeWake { node: n, epoch });
                }
            }
        }
    }

    fn node_wake(&mut self, n: u16, epoch: u32) {
        let now = self.now;
        let unix = self.unix();
        let node = &mut self.nodes[n as usize];
        if node.epoch != epoch || node.wake_at != Some(now) {
            return;
        }
        node.wake_at = None;
        node.spin = if node.spin.0 == now { (now, node.spin.1 + 1) } else { (now, 0) };
        let spinning = node.spin.1 == SPIN_LIMIT + 1;
        let Some(core) = node.core.as_mut() else { return };
        core.tick(unix);
        if spinning {
            self.anomalies.busy_loops += 1;
            self.example(format!("node {n} asked for a tick at the same instant {SPIN_LIMIT} times over"));
        }
        self.pump_node(n);
    }

    fn node_rx(&mut self, id: u64, bytes: &[u8]) -> usize {
        let unix = self.unix();
        let Some(conn) = self.conns.get(&id) else { return P_NODE_OTHER };
        if !conn.node_open {
            return P_NODE_OTHER;
        }
        let n = conn.node;
        self.note(b'n', u64::from(n), id, bytes);
        let node = &mut self.nodes[n as usize];
        node.rx_bytes += bytes.len() as u64;
        node.messages_rx += 1;
        let Some(core) = node.core.as_mut() else { return P_NODE_OTHER };
        let kind = match ClientToNode::decode(bytes) {
            Ok(message) => {
                let kind = match &message {
                    ClientToNode::Auth { .. } => P_NODE_AUTH,
                    ClientToNode::Announce { .. } => P_NODE_ANNOUNCE,
                    ClientToNode::Signal { .. } => P_NODE_SIGNAL,
                    ClientToNode::Bye => P_NODE_OTHER,
                };
                core.received(ConnId(id), message, unix);
                kind
            }
            Err(_) => {
                self.anomalies.decode_errors += 1;
                core.protocol_error(ConnId(id), unix);
                P_NODE_OTHER
            }
        };
        self.pump_node(n);
        kind
    }

    fn closed_at_node(&mut self, id: u64) {
        let unix = self.unix();
        let Some(conn) = self.conns.get_mut(&id) else { return };
        if !conn.node_open {
            return;
        }
        conn.node_open = false;
        let n = conn.node;
        if !conn.client_open {
            self.conns.remove(&id);
        }
        let node = &mut self.nodes[n as usize];
        node.conns.remove(&id);
        if let Some(core) = node.core.as_mut() {
            core.disconnected(ConnId(id), unix);
            self.pump_node(n);
        }
    }

    // -----------------------------------------------------------------------------------------
    // The simulated link transport
    // -----------------------------------------------------------------------------------------

    /// What the link between two clients is like, whichever way round they are named: its one-way
    /// latency in milliseconds, and whether it can never open. Decided by the seed and the two
    /// keys alone.
    fn pair_properties_uncached(&self, a: u32, b: u32) -> (u32, bool) {
        let (a, b) = (a.min(b), a.max(b));
        let (key_a, key_b) = (self.clients[a as usize].key.0.0, self.clients[b as usize].key.0.0);
        let (first, second) = if key_a <= key_b { (key_a, key_b) } else { (key_b, key_a) };
        let mut hasher = blake3::Hasher::new_derive_key("mv/sim/pair/v1");
        hasher.update(&self.cfg.seed.to_le_bytes());
        hasher.update(&first);
        hasher.update(&second);
        let hash = hasher.finalize();
        let bytes = hash.as_bytes();
        let pick = u64::from_le_bytes(bytes[..8].try_into().expect("eight bytes"));
        let (low, high) = self.cfg.peer_link.latency_ms;
        let latency = low + (pick % u64::from(high.saturating_sub(low) + 1)) as u32;
        let share = u64::from_le_bytes(bytes[8..16].try_into().expect("eight bytes")) >> 11;
        let blocked = (share as f64 / (1u64 << 53) as f64) < self.cfg.peer_link.blocked_fraction;
        (latency, blocked)
    }

    fn pair_properties(&mut self, a: u32, b: u32) -> (u32, bool) {
        let pair = (a.min(b), a.max(b));
        if let Some(properties) = self.pairs.get(&pair) {
            return *properties;
        }
        let properties = self.pair_properties_uncached(a, b);
        self.pairs.insert(pair, properties);
        properties
    }

    /// A signalling payload: a tag and the link numbers it is about, padded to a realistic length.
    fn payload(&self, tag: u8, first: u64, second: u64) -> Vec<u8> {
        let mut payload = vec![0u8; self.cfg.peer_link.signal_payload_len.max(17)];
        payload[0] = tag;
        payload[1..9].copy_from_slice(&first.to_le_bytes());
        payload[9..17].copy_from_slice(&second.to_le_bytes());
        payload
    }

    /// `OpenLink`: the transport makes its end of a link. The initiator's end makes an offer at
    /// once and hands it to the client to sign and send through a node.
    fn transport_open(&mut self, c: u32, peer: PeerKey, initiator: bool) {
        let unix = self.unix();
        let Some(p) = self.index_of(&peer) else {
            self.anomalies.unusable_signals += 1;
            return;
        };
        let (latency, blocked) = self.pair_properties(c, p);
        if blocked {
            self.blocked_seen.insert((c.min(p), c.max(p)));
        }
        let id = self.next_link;
        self.next_link += 1;
        let client = &mut self.clients[c as usize];
        if initiator != is_initiator(&client.key, &peer) {
            self.anomalies.unusable_signals += 1;
        }
        client.counters.open_attempts += 1;
        let state = client.links.entry(p).or_default();
        state.open_attempts += 1;
        if state.attempts > 0 {
            client.counters.retries += 1;
        }
        state.attempts += 1;
        let state_now = if initiator { LinkState::Offering } else { LinkState::AwaitingOffer };
        let old =
            state.local.replace(LocalLink { id, initiator, state: state_now, latency, blocked, reliable_last: 0 });
        if old.is_some() {
            // The client's rules say it closes a link before it opens the next.
            self.anomalies.opens_over_open_link += 1;
        }
        self.record(c, What::OpenLink { peer: ClientId(p), initiator });
        if initiator {
            let offer = self.payload(OFFER, id, 0);
            if let Some(core) = self.clients[c as usize].core.as_mut() {
                core.link_signal(peer, offer, unix);
            }
        }
    }

    /// `CloseLink`: the transport drops its end and, if the link was open, says goodbye. It
    /// reports nothing more for that link.
    fn transport_close(&mut self, c: u32, peer: PeerKey) {
        let Some(p) = self.index_of(&peer) else { return };
        let client = &mut self.clients[c as usize];
        let Some(state) = client.links.get_mut(&p) else { return };
        let Some(local) = state.local.take() else { return };
        if state.introduced_at.is_some() {
            // Still introduced, so this is not the node's doing: the attempt or the link failed.
            if state.joined_at.is_some() {
                client.counters.drops += 1;
            } else {
                client.counters.connect_failures += 1;
            }
        }
        if let LinkState::Open { remote } = local.state {
            self.goodbye(c, p, remote, &local);
        }
    }

    /// Tells the other end of an open link that this end is gone. Like the real transport's, the
    /// goodbye is sent once: if it is lost, the other end notices only when the link goes dead.
    fn goodbye(&mut self, from: u32, to: u32, to_link: u64, local: &LocalLink) {
        let config = self.cfg.peer_link;
        let at = if self.rng.chance(config.loss) {
            self.now + u64::from(config.dead_after_ms)
        } else {
            let at = self.now + u64::from(local.latency) + self.rng.between(0, u64::from(config.jitter_ms));
            at.max(local.reliable_last)
        };
        self.push(at, Ev::LinkClosed { to, to_link, from });
    }

    /// `ClientOutput::Signal`: a verified payload from the peer's transport.
    fn transport_signal(&mut self, c: u32, peer: PeerKey, payload: &[u8]) {
        let unix = self.unix();
        let Some(p) = self.index_of(&peer) else { return };
        if payload.len() < 17 {
            self.anomalies.unusable_signals += 1;
            return;
        }
        let first = u64::from_le_bytes(payload[1..9].try_into().expect("eight bytes"));
        let second = u64::from_le_bytes(payload[9..17].try_into().expect("eight bytes"));
        let on_open = self.cfg.peer_link.offer_on_open_link;
        let local = self.clients[c as usize].links.get_mut(&p).and_then(|state| state.local.as_mut());
        match (payload[0], local) {
            (OFFER, Some(local)) if !local.initiator => match local.state {
                // A link opened with `initiator: false` stays ready to take an offer: a newer
                // offer replaces the one it answered before.
                LinkState::AwaitingOffer | LinkState::Answered { .. } => {
                    local.state = LinkState::Answered { remote: first };
                    let local_id = local.id;
                    let answer = self.payload(ANSWER, first, local_id);
                    if let Some(core) = self.clients[c as usize].core.as_mut() {
                        core.link_signal(peer, answer, unix);
                    }
                }
                _ => {
                    self.anomalies.offers_on_open_links += 1;
                    if on_open == OfferOnOpenLink::Close {
                        self.transport_reports_closed(c, p);
                    }
                }
            },
            (ANSWER, Some(local)) if local.initiator && local.state == LinkState::Offering && local.id == first => {
                local.state = LinkState::Connecting { remote: second };
                // The handshake takes one round trip between the two, unless the pair can never
                // connect: then signalling worked and nothing more happens.
                if !local.blocked {
                    let at = self.now + 2 * u64::from(local.latency);
                    let a_link = local.id;
                    self.push(at, Ev::LinkUp { a: c, a_link, b: p, b_link: second });
                }
            }
            // The client's rules allow payloads the transport cannot use, such as an answer to an
            // offer from an attempt that has since been given up. They are ignored.
            _ => self.anomalies.unusable_signals += 1,
        }
    }

    /// The handshake of a link is done. If both ends still hold the link they agreed on, it opens
    /// on both sides.
    fn link_up(&mut self, a: u32, a_link: u64, b: u32, b_link: u64) {
        let unix = self.unix();
        let holds = |sim: &Self, me: u32, other: u32, id: u64, state: LinkState| {
            sim.clients[me as usize]
                .links
                .get(&other)
                .and_then(|peer| peer.local.as_ref())
                .is_some_and(|local| local.id == id && local.state == state)
        };
        if !holds(self, a, b, a_link, LinkState::Connecting { remote: b_link })
            || !holds(self, b, a, b_link, LinkState::Answered { remote: a_link })
        {
            return;
        }
        for (me, other, remote) in [(a, b, b_link), (b, a, a_link)] {
            let other_key = self.clients[other as usize].key;
            let client = &mut self.clients[me as usize];
            if let Some(local) = client.links.get_mut(&other).and_then(|peer| peer.local.as_mut()) {
                local.state = LinkState::Open { remote };
            }
            if let Some(core) = client.core.as_mut() {
                core.link_opened(other_key, unix);
            }
        }
        self.pump_client(a, None);
        self.pump_client(b, None);
    }

    /// `SendReliable` and `SendDatagram`.
    fn transport_send(&mut self, c: u32, peer: PeerKey, reliable: bool, bytes: Vec<u8>, limit: usize) {
        let now = self.now;
        let config = self.cfg.peer_link;
        if bytes.len() > limit {
            self.anomalies.oversize_messages += 1;
        }
        let Some(p) = self.index_of(&peer) else { return };
        let client = &mut self.clients[c as usize];
        let local = client.links.get_mut(&p).and_then(|state| state.local.as_mut());
        let Some((local, remote)) = local.and_then(|local| match local.state {
            LinkState::Open { remote } => Some((local, remote)),
            _ => None,
        }) else {
            self.anomalies.sends_without_link += 1;
            return;
        };
        let len = bytes.len() as u64;
        let at = if reliable {
            client.counters.reliable_tx_bytes += len;
            let at = (now + u64::from(local.latency) + self.rng.between(0, u64::from(config.jitter_ms)))
                .max(local.reliable_last);
            local.reliable_last = at;
            at
        } else {
            client.counters.datagram_tx_bytes += len;
            client.counters.datagrams_tx += 1;
            if self.rng.chance(config.loss) {
                client.counters.datagrams_lost += 1;
                return;
            }
            now + u64::from(local.latency) + self.rng.between(0, u64::from(config.jitter_ms))
        };
        self.push(at, Ev::PeerRx { to: p, to_link: remote, from: c, reliable, sent_at: now, bytes });
    }

    fn peer_rx(&mut self, to: u32, to_link: u64, from: u32, reliable: bool, sent_at: u64, bytes: &[u8]) {
        let unix = self.unix();
        let from_key = self.clients[from as usize].key;
        let client = &mut self.clients[to as usize];
        let open = client
            .links
            .get(&from)
            .and_then(|state| state.local.as_ref())
            .is_some_and(|local| local.id == to_link && matches!(local.state, LinkState::Open { .. }));
        // Whatever was on its way to a link that has closed since is dropped.
        if !open {
            return;
        }
        let Some(core) = client.core.as_mut() else { return };
        let len = bytes.len() as u64;
        let decoded = if reliable {
            client.counters.reliable_rx_bytes += len;
            PeerReliable::decode(bytes).map(|message| core.link_reliable(from_key, message, unix))
        } else {
            client.counters.datagram_rx_bytes += len;
            client.counters.datagrams_rx += 1;
            PeerDatagram::decode(bytes).map(|message| core.link_datagram(from_key, message, unix))
        };
        if decoded.is_err() {
            core.link_protocol_error(from_key, unix);
            self.anomalies.decode_errors += 1;
        }
        self.note(if reliable { b'R' } else { b'D' }, u64::from(to), u64::from(from), bytes);
        self.pump_client(to, if reliable { None } else { Some(sent_at) });
    }

    /// The other end of a link said goodbye, or the link went dead.
    fn link_closed(&mut self, to: u32, to_link: u64, from: u32) {
        let held = self.clients[to as usize]
            .links
            .get(&from)
            .and_then(|state| state.local.as_ref())
            .is_some_and(|local| local.id == to_link);
        if held {
            self.note(b'g', u64::from(to), u64::from(from), &[]);
            self.transport_reports_closed(to, from);
        }
    }

    /// The transport drops its end of the link to `p` and tells the client so.
    fn transport_reports_closed(&mut self, c: u32, p: u32) {
        let unix = self.unix();
        let peer_key = self.clients[p as usize].key;
        let client = &mut self.clients[c as usize];
        let Some(state) = client.links.get_mut(&p) else { return };
        if state.local.take().is_none() {
            return;
        }
        if state.introduced_at.is_some() {
            if state.joined_at.is_some() {
                client.counters.drops += 1;
            } else {
                client.counters.connect_failures += 1;
            }
        }
        if let Some(core) = client.core.as_mut() {
            core.link_closed(peer_key, unix);
        }
        // The caller may be in the middle of this client's outputs; the rest come out there or in
        // the pump that follows.
        self.pump_client(c, None);
    }

    // -----------------------------------------------------------------------------------------
    // Measuring against the truth
    // -----------------------------------------------------------------------------------------

    fn sample(&mut self) {
        let now = self.now;
        let interest = self.cfg.node.interest;
        let truth = self.cfg.truth;
        let near_limit = interest.enter_distance - truth.margin_m;
        let far_limit = interest.leave_distance + truth.margin_m;
        let settle = u64::from(truth.settle_ms);
        let cap = interest.max_selected.min(interest.max_observers) as u32;
        let ghost_after =
            u64::from(self.cfg.node.session.session_ttl_ms) + u64::from(self.cfg.node.flush_interval_ms) + settle;

        // Who is online, and who is within reach of whom. A grid keeps this from being a
        // comparison of everyone with everyone.
        let online: Vec<u32> =
            (0..self.clients.len() as u32).filter(|c| self.clients[*c as usize].core.is_some()).collect();
        let reach = far_limit.max(1.0);
        let cell = |position: Vec3| ((position[0] / reach).floor() as i32, (position[2] / reach).floor() as i32);
        // A client that went offline a moment ago may still hold a session at its node, and so
        // still takes up a place among its neighbours' nearest. It counts towards the crowd.
        let lingers = |client: &SimClient| {
            client.core.is_none() && client.offline_since.is_some_and(|since| now - since <= ghost_after)
        };
        let mut grid: HashMap<(i32, i32), Vec<(u32, bool)>> = HashMap::new();
        for (c, client) in self.clients.iter().enumerate() {
            let online = client.core.is_some();
            if online || lingers(client) {
                grid.entry(cell(client.position)).or_default().push((c as u32, online));
            }
        }
        let mut crowd = vec![0u32; self.clients.len()];
        let mut near_pairs: Vec<(u32, u32, f32)> = Vec::new();
        for &c in &online {
            let position = self.clients[c as usize].position;
            let (column, row) = cell(position);
            for dx in -1..=1 {
                for dz in -1..=1 {
                    let Some(others) = grid.get(&(column + dx, row + dz)) else { continue };
                    for &(other, other_online) in others {
                        if other == c {
                            continue;
                        }
                        let apart = mv_interest::distance(position, self.clients[other as usize].position);
                        if apart <= reach {
                            crowd[c as usize] += 1;
                            if c < other && other_online {
                                near_pairs.push((c, other, apart));
                            }
                        }
                    }
                }
            }
        }

        // What every client's state machine shows.
        let mut joined: Vec<Vec<u32>> = vec![Vec::new(); self.clients.len()];
        let mut views: Vec<Vec<(u32, PeerView)>> = vec![Vec::new(); self.clients.len()];
        for &c in &online {
            let client = &self.clients[c as usize];
            let Some(core) = &client.core else { continue };
            for view in core.peers() {
                let Some(p) = self.index_of(&view.peer) else { continue };
                if view.joined {
                    joined[c as usize].push(p);
                }
                views[c as usize].push((p, view));
            }
            joined[c as usize].sort_unstable();
        }

        // Near pairs must be joined once they have had time to settle.
        let mut near_next = BTreeMap::new();
        for (a, b, apart) in near_pairs {
            let (first, second) = (&self.clients[a as usize], &self.clients[b as usize]);
            let share_node = first
                .slots
                .iter()
                .any(|slot| slot.ready && second.slots.iter().any(|other| other.ready && other.node == slot.node));
            let stable = first.stable_since.max(second.stable_since);
            let roomy = crowd[a as usize] <= cap && crowd[b as usize] <= cap;
            if !(apart < near_limit && share_node && roomy) || self.pair_properties(a, b).1 {
                continue;
            }
            let (since, mut counted) = self.truth.near.get(&(a, b)).copied().unwrap_or((now, false));
            let since = since.max(stable);
            if now - since >= settle {
                let both = joined[a as usize].binary_search(&b).is_ok() && joined[b as usize].binary_search(&a).is_ok();
                // With room to spare each selects the other, so poses flow at full rate both ways.
                let flagged = |me: u32, other: u32| {
                    views[me as usize].iter().any(|(peer, view)| *peer == other && view.receive && view.send)
                };
                let wrong_flags = both && !(flagged(a, b) && flagged(b, a));
                if !both && !counted {
                    self.truth.report.missing_joins += 1;
                    self.example(format!(
                        "clients {a} and {b} have been {apart:.1} m apart for {} ms and are not joined",
                        now - since
                    ));
                } else if wrong_flags && !counted {
                    self.truth.report.wrong_flags += 1;
                    self.example(format!(
                        "clients {a} and {b} are {apart:.1} m apart with room to spare but not flagged both ways"
                    ));
                }
                counted = !both || wrong_flags;
            }
            near_next.insert((a, b), (since, counted));
        }
        self.truth.near = near_next;

        // Nobody stays joined to a peer that is far away or long gone.
        let mut far_next = BTreeMap::new();
        let mut ghosts_next = BTreeSet::new();
        for &c in &online {
            for &p in &joined[c as usize] {
                let (client, peer) = (&self.clients[c as usize], &self.clients[p as usize]);
                if peer.core.is_none() {
                    if peer.offline_since.is_some_and(|since| now - since > ghost_after) {
                        if !self.truth.ghosts.contains(&(c, p)) {
                            self.truth.report.ghost_joins += 1;
                            self.example(format!("client {c} is still joined to client {p}, which is long gone"));
                        }
                        ghosts_next.insert((c, p));
                    }
                    continue;
                }
                let apart = mv_interest::distance(client.position, peer.position);
                if apart <= far_limit {
                    continue;
                }
                let stable = client.stable_since.max(peer.stable_since);
                let (since, mut counted) = self.truth.far.get(&(c, p)).copied().unwrap_or((now, false));
                let since = since.max(stable);
                if now - since >= settle && !counted {
                    counted = true;
                    self.truth.report.stale_joins += 1;
                    self.example(format!(
                        "client {c} is still joined to client {p}, {apart:.1} m away for {} ms",
                        now - since
                    ));
                }
                far_next.insert((c, p), (since, counted));
            }
        }
        self.truth.far = far_next;
        self.truth.ghosts = ghosts_next;

        // Staleness by distance tier, and how many peers everyone has.
        for &c in &online {
            let (mut receive, mut send, mut open) = (0u64, 0u64, 0u64);
            for (p, view) in &views[c as usize] {
                receive += u64::from(view.receive);
                send += u64::from(view.send);
                let (client, peer) = (&self.clients[c as usize], &self.clients[*p as usize]);
                let Some(state) = client.links.get(p) else { continue };
                let Some(LocalLink { id, state: LinkState::Open { remote }, .. }) = &state.local else { continue };
                let (id, remote) = (*id, *remote);
                open += 1;
                // Only a link that is alive at both ends says anything about the pose rate.
                let alive = peer
                    .links
                    .get(&c)
                    .and_then(|other| other.local.as_ref())
                    .is_some_and(|other| other.id == remote && other.state == LinkState::Open { remote: id });
                if !view.joined || !alive {
                    continue;
                }
                let Some(since) = state.pose_sent_at.or(state.joined_at) else { continue };
                let apart = mv_interest::distance(client.position, peer.position);
                let tier = match (view.receive, apart) {
                    (false, _) => 3,
                    (true, apart) if apart <= 32.0 => 0,
                    (true, apart) if apart <= 80.0 => 1,
                    (true, _) => 2,
                };
                self.truth.staleness[tier].add(now.saturating_sub(since));
            }
            let joined_now = joined[c as usize].len() as u64;
            self.truth.max_receive = self.truth.max_receive.max(receive);
            self.truth.max_send = self.truth.max_send.max(send);
            self.truth.max_joined = self.truth.max_joined.max(joined_now);
            let client = &mut self.clients[c as usize];
            client.samples += 1;
            client.introduced_sum += views[c as usize].len() as u64;
            client.joined_sum += joined_now;
            client.open_links_sum += open;
        }

        let gap = u64::from(truth.sample_ms);
        let next = now + gap - gap / 4 + self.rng_sample.between(0, gap / 2);
        self.push(next.max(now + 1), Ev::Sample);
    }
}

impl SimClient {
    /// Moves the client by one step of `dt` seconds.
    fn advance(&mut self, dt: f32, now: u64) {
        match self.movement {
            Movement::Still => self.velocity = [0.0; 3],
            Movement::RandomWalk { min, size, speed } => {
                if self.walk_towards_target(speed, dt) {
                    self.target = [
                        self.rng.range_f32(min[0], min[0] + size),
                        self.position[1],
                        self.rng.range_f32(min[1], min[1] + size),
                    ];
                }
            }
            Movement::Patrol { a, b, speed } => {
                self.target = if self.towards_b { b } else { a };
                if self.walk_towards_target(speed, dt) {
                    self.towards_b = !self.towards_b;
                }
            }
            Movement::Teleport { min, size, every_ms } => {
                self.velocity = [0.0; 3];
                if now >= self.next_jump_at {
                    self.position = [
                        self.rng.range_f32(min[0], min[0] + size),
                        self.position[1],
                        self.rng.range_f32(min[1], min[1] + size),
                    ];
                    self.next_jump_at = now + u64::from(every_ms.max(1));
                    self.stable_since = now;
                }
            }
        }
    }

    /// Walks one step towards the target. Returns whether it got there.
    fn walk_towards_target(&mut self, speed: f32, dt: f32) -> bool {
        let to =
            [self.target[0] - self.position[0], self.target[1] - self.position[1], self.target[2] - self.position[2]];
        let apart = (to[0] * to[0] + to[1] * to[1] + to[2] * to[2]).sqrt();
        let stride = speed * dt;
        if apart <= stride || apart == 0.0 {
            self.position = self.target;
            self.velocity = [0.0; 3];
            return true;
        }
        let scale = stride / apart;
        self.position =
            [self.position[0] + to[0] * scale, self.position[1] + to[1] * scale, self.position[2] + to[2] * scale];
        let per_second = speed / apart;
        self.velocity = [to[0] * per_second, to[1] * per_second, to[2] * per_second];
        false
    }

    /// The pose for where the client stands: a head and two hands above its feet.
    fn pose(&self) -> Pose {
        let [x, y, z] = self.position;
        Pose {
            position: self.position,
            velocity: self.velocity,
            head: Transform::at([x, y + 1.7, z]),
            left_hand: Some(Transform::at([x - 0.25, y + 1.1, z])),
            right_hand: Some(Transform::at([x + 0.25, y + 1.1, z])),
        }
    }
}

/// A read-only view of one simulated client.
#[derive(Clone, Copy)]
pub struct ClientRef<'a> {
    sim: &'a Sim,
    index: u32,
}

impl ClientRef<'_> {
    fn state(&self) -> &SimClient {
        &self.sim.clients[self.index as usize]
    }

    /// Whether it is online.
    pub fn is_online(&self) -> bool {
        self.state().core.is_some()
    }

    /// Its device key.
    pub fn key(&self) -> PeerKey {
        self.state().key
    }

    /// The identity it truly acts for.
    pub fn identity(&self) -> IdentityId {
        self.state().identity
    }

    /// Where it truly is.
    pub fn position(&self) -> Vec3 {
        self.state().position
    }

    /// What its state machine shows: `Client::peers`. Empty while offline.
    pub fn peers(&self) -> Vec<PeerView> {
        self.state().core.as_ref().map(Client::peers).unwrap_or_default()
    }

    /// The view of one peer, if it is introduced.
    pub fn peer(&self, other: ClientId) -> Option<PeerView> {
        let key = self.sim.clients[other.0 as usize].key;
        self.peers().into_iter().find(|view| view.peer == key)
    }

    /// The clients it is joined to, in order.
    pub fn joined(&self) -> Vec<ClientId> {
        let mut joined: Vec<ClientId> = self
            .peers()
            .iter()
            .filter(|view| view.joined)
            .filter_map(|view| self.sim.index_of(&view.peer))
            .map(ClientId)
            .collect();
        joined.sort_unstable();
        joined
    }

    /// Whether it is joined to `other`.
    pub fn is_joined_to(&self, other: ClientId) -> bool {
        self.peer(other).is_some_and(|view| view.joined)
    }

    /// Whether it is signed in to `node`.
    pub fn is_signed_in_to(&self, node: NodeHandle) -> bool {
        self.state().slots.iter().any(|slot| slot.node == node.0 && slot.ready)
    }

    /// What it did in the measured window.
    pub fn counters(&self) -> ClientCounters {
        self.state().counters
    }

    /// Its dealings with one other client since the start.
    pub fn pair(&self, other: ClientId) -> PairStats {
        let Some(state) = self.state().links.get(&other.0) else { return PairStats::default() };
        PairStats {
            open_attempts: state.open_attempts,
            joins: state.joins,
            lefts: state.lefts,
            poses: state.poses,
            joined: state.joined_at.is_some(),
            link_open: matches!(state.local, Some(LocalLink { state: LinkState::Open { .. }, .. })),
            pose_age_ms: state.pose_sent_at.map(|sent_at| self.sim.now - sent_at),
        }
    }
}
