//! How a simulated world is set up.

use mv_client_core::ClientConfig;
use mv_node_core::NodeConfig;
use mv_proto::mv_identity::Bytes32;
use mv_proto::{BubbleBounds, NodeId, Vec3};

/// A simulated client, named by the order it was added in.
#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Debug)]
pub struct ClientId(pub u32);

/// A simulated node, named by the order it was added in. A client's `NodeSlot` for a node is the
/// same number.
#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Debug)]
pub struct NodeHandle(pub u16);

/// Everything that shapes a run. Two runs with equal configs and equal calls are identical.
#[derive(Clone, Debug)]
pub struct SimConfig {
    /// Seeds every random choice: latencies, jitter, loss, which pairs cannot connect, movement,
    /// churn and each node's challenge nonces.
    pub seed: u64,
    /// Seeds the clients' keys. It is separate from `seed` so that tests with different seeds can
    /// share one set of keys, which are costly to make. Default 0.
    pub key_seed: u64,
    /// The Unix time, in milliseconds, at which the run starts. The state machines are given real
    /// looking times; the simulator's own interface counts from zero.
    pub unix_start_ms: u64,
    /// How every node is set up. The `id` field is replaced by each node's own.
    pub node: NodeConfig,
    /// How every client is set up.
    pub client: ClientConfig,
    /// The links between clients and nodes.
    pub node_link: NodeLinkConfig,
    /// The links between peers.
    pub peer_link: PeerLinkConfig,
    /// How often each client moves and calls `Client::set_pose`, in milliseconds. Default 100.
    pub step_ms: u32,
    /// How a client comes back after losing a node.
    pub reconnect: ReconnectConfig,
    /// How the run is checked against the true positions.
    pub truth: TruthConfig,
    /// Random leaving and coming back, if any.
    pub churn: Option<Churn>,
    /// Whether to hash every delivered message and every client event into the transcript hash.
    /// Default true. Turning it off makes large runs a little faster.
    pub transcript: bool,
    /// Whether to keep the list of notable events for [`crate::Sim::events`]. Default true.
    pub log_events: bool,
    /// Whether to measure where the wall-clock time goes, by kind of event. Default false.
    pub profile: bool,
}

impl Default for SimConfig {
    fn default() -> Self {
        Self {
            seed: 1,
            key_seed: 0,
            unix_start_ms: 1_800_000_000_000,
            node: NodeConfig::new(NodeId(Bytes32([0; 32]))),
            client: ClientConfig::default(),
            node_link: NodeLinkConfig::default(),
            peer_link: PeerLinkConfig::default(),
            step_ms: 100,
            reconnect: ReconnectConfig::default(),
            truth: TruthConfig::default(),
            churn: None,
            transcript: true,
            log_events: true,
            profile: false,
        }
    }
}

/// A link between a client and a node: reliable and ordered, like a WebSocket.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct NodeLinkConfig {
    /// Each client-node pair gets a one-way latency between these two, in milliseconds, chosen
    /// once from the seed. Default 10 to 60.
    pub latency_ms: (u32, u32),
    /// Every message is delayed by up to this much more, in milliseconds. Messages never overtake
    /// each other. Default 5.
    pub jitter_ms: u32,
}

impl Default for NodeLinkConfig {
    fn default() -> Self {
        Self { latency_ms: (10, 60), jitter_ms: 5 }
    }
}

/// What the simulated transport does with an offer for a link that is already open.
///
/// It happens when the offering side started again while this side still held the old link, for
/// example a device that restarted. The client's rules for transports do not settle it, so the
/// simulator can do either.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum OfferOnOpenLink {
    /// Drop the offer and keep the old link. The client's docs say a transport "ignores what it
    /// cannot use".
    Ignore,
    /// Report the old link closed and drop the offer. This is what `mv-rtc` does ("a second offer
    /// on the same link" ends the link).
    Close,
}

/// A link between two peers: the simulated stand-in for WebRTC.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct PeerLinkConfig {
    /// Each pair of peers gets a one-way latency between these two, in milliseconds, chosen once
    /// from the seed and the pair's keys. Default 10 to 80.
    pub latency_ms: (u32, u32),
    /// Every datagram is delayed by up to this much more, in milliseconds, so datagrams can
    /// arrive out of order. Reliable messages get the same extra delay but keep their order.
    /// Default 10.
    pub jitter_ms: u32,
    /// The share of datagrams that are lost, 0 to 1. A link's goodbye is lost at the same rate.
    /// Default 0.
    pub loss: f64,
    /// The share of pairs that can never connect, 0 to 1: their signalling works but the link
    /// never opens. Which pairs is decided from the seed and the pair's keys. Default 0.
    pub blocked_fraction: f64,
    /// How long after one end vanishes, or after a lost goodbye, the other end's transport
    /// reports the link closed, in milliseconds. Default 25 000, as `mv-rtc` documents.
    pub dead_after_ms: u32,
    /// What an offer for an already open link does. Default [`OfferOnOpenLink::Close`].
    pub offer_on_open_link: OfferOnOpenLink,
    /// The length of every signalling payload, in bytes. A real offer or answer for two data
    /// channels is several hundred bytes; this makes the byte counts at the node honest.
    /// Default 700. At least 17 is used.
    pub signal_payload_len: usize,
}

impl Default for PeerLinkConfig {
    fn default() -> Self {
        Self {
            latency_ms: (10, 80),
            jitter_ms: 10,
            loss: 0.0,
            blocked_fraction: 0.0,
            dead_after_ms: 25_000,
            offer_on_open_link: OfferOnOpenLink::Close,
            signal_payload_len: 700,
        }
    }
}

/// How a client comes back after a node connection ends or cannot be made.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ReconnectConfig {
    /// The wait before the first new attempt, in milliseconds. Each further failure in a row
    /// doubles it. Each wait is shortened by a random share of up to a quarter, so a crowd that
    /// lost one node does not come back in one instant. Default 1000.
    pub delay_ms: u32,
    /// The longest wait, in milliseconds. Default 16 000.
    pub max_delay_ms: u32,
}

impl Default for ReconnectConfig {
    fn default() -> Self {
        Self { delay_ms: 1_000, max_delay_ms: 16_000 }
    }
}

/// How the run is checked against the true positions, which only the simulator knows.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct TruthConfig {
    /// How often the world is sampled, in milliseconds. Each gap is varied by up to a quarter
    /// either way so that samples do not fall in step with the pose intervals. Default 1000.
    /// Zero turns sampling off.
    pub sample_ms: u32,
    /// How long a pair must have been steadily near (or far) before it is checked, in
    /// milliseconds. Default 5000.
    pub settle_ms: u32,
    /// How many metres inside the enter distance counts as near, and outside the leave distance as
    /// far. It covers the lag between where a client is and where its node last heard it was.
    /// Default 8.
    pub margin_m: f32,
    /// The same for visits: how many metres inside the distance at which a client asks to visit
    /// a bubble counts as near it, and outside the distance at which it leaves as away from it.
    /// A client decides this from its own pose, so it only has to cover one step of movement.
    /// Default 2.
    pub visit_margin_m: f32,
}

impl Default for TruthConfig {
    fn default() -> Self {
        Self { sample_ms: 1_000, settle_ms: 5_000, margin_m: 8.0, visit_margin_m: 2.0 }
    }
}

/// Clients leaving at random and coming back.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Churn {
    /// How often each online client leaves, as a rate per second. 0.01 means a client stays about
    /// 100 seconds on average.
    pub leave_rate_per_s: f64,
    /// The share of leavers that vanish without a word instead of leaving cleanly, 0 to 1.
    pub vanish_fraction: f64,
    /// A client that left comes back after a time between these two, in milliseconds, with the
    /// same keys.
    pub offline_ms: (u32, u32),
}

/// How a client moves. Every client moves on the simulator's fixed step.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Movement {
    /// Stands where it is.
    Still,
    /// Walks to a random point inside a square, then to another, for ever.
    RandomWalk {
        /// The square's corner with the lowest `x` and `z`.
        min: [f32; 2],
        /// The square's side in metres.
        size: f32,
        /// Walking speed in metres per second.
        speed: f32,
    },
    /// Walks from where it is to `a`, then back and forth between `a` and `b`.
    Patrol {
        /// One end.
        a: Vec3,
        /// The other end.
        b: Vec3,
        /// Walking speed in metres per second.
        speed: f32,
    },
    /// Jumps to a random point inside a square every so often and stands still in between.
    Teleport {
        /// The square's corner with the lowest `x` and `z`.
        min: [f32; 2],
        /// The square's side in metres.
        size: f32,
        /// The time between jumps, in milliseconds.
        every_ms: u32,
    },
}

/// One client to add to the world.
#[derive(Clone, Debug)]
pub struct ClientSpec {
    /// Where it starts.
    pub position: Vec3,
    /// How it moves.
    pub movement: Movement,
    /// The nodes it connects to. `None` means every node there is when it is added.
    pub nodes: Option<Vec<NodeHandle>>,
    /// When it comes online, in milliseconds since the start. `None` means when it is added.
    pub join_at_ms: Option<u64>,
    /// Makes this client another device of the same person as an earlier client.
    pub same_person_as: Option<ClientId>,
    /// The bubble it hosts: it claims this box whenever it comes online.
    pub hosting: Option<BubbleBounds>,
    /// The most visitors it serves at once in a bubble it hosts. Default 16.
    pub max_visitors: u16,
    /// A fault to plant, to show that the checks catch it: this client never asks to visit a
    /// bubble, while the truth goes on expecting it to. Default false.
    pub never_visits: bool,
    /// A fault to plant, to show that the checks catch it: the account the simulator keeps of
    /// this client's visits from its events alone never hears `VisitStarted`, as an application
    /// that lost the event would not. The client itself is sound. Default false.
    pub loses_visit_started: bool,
}

impl ClientSpec {
    /// A client that stands at `position`, connects to every node and comes online at once.
    pub fn at(position: Vec3) -> Self {
        Self {
            position,
            movement: Movement::Still,
            nodes: None,
            join_at_ms: None,
            same_person_as: None,
            hosting: None,
            max_visitors: 16,
            never_visits: false,
            loses_visit_started: false,
        }
    }

    /// Sets how it moves.
    pub fn moving(mut self, movement: Movement) -> Self {
        self.movement = movement;
        self
    }

    /// Connects it to these nodes only.
    pub fn on_nodes(mut self, nodes: &[NodeHandle]) -> Self {
        self.nodes = Some(nodes.to_vec());
        self
    }

    /// Brings it online at this time instead of at once.
    pub fn joining_at(mut self, at_ms: u64) -> Self {
        self.join_at_ms = Some(at_ms);
        self
    }

    /// Makes it another device of the person behind `other`.
    pub fn same_person_as(mut self, other: ClientId) -> Self {
        self.same_person_as = Some(other);
        self
    }

    /// Makes it host a bubble in this box.
    pub fn hosting(mut self, bounds: BubbleBounds) -> Self {
        self.hosting = Some(bounds);
        self
    }

    /// Sets the most visitors it serves at once in a bubble it hosts.
    pub fn max_visitors(mut self, max_visitors: u16) -> Self {
        self.max_visitors = max_visitors;
        self
    }

    /// Plants a fault: it never asks to visit a bubble (see [`ClientSpec::never_visits`]).
    pub fn never_visiting(mut self) -> Self {
        self.never_visits = true;
        self
    }

    /// Plants a fault: its `VisitStarted` events are lost on the way to the account kept of them
    /// (see [`ClientSpec::loses_visit_started`]).
    pub fn losing_visit_started(mut self) -> Self {
        self.loses_visit_started = true;
        self
    }
}

/// Something to do to the world at a set time. See [`crate::Sim::schedule`].
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Action {
    /// An offline client comes online: it gets a fresh `Client`, connects to its nodes and starts
    /// to move.
    Join(ClientId),
    /// A client leaves cleanly: `Client::leave`, then its connections close.
    Leave(ClientId),
    /// A client vanishes without a word, as when a device loses power. Nothing is sent: its nodes
    /// find out when its session expires and its peers when the node says so or their link dies.
    Vanish(ClientId),
    /// A device restarts: it vanishes and comes online again at once with the same keys.
    Restart(ClientId),
    /// A client jumps to a position.
    Teleport(ClientId, Vec3),
    /// A client starts to move differently.
    SetMovement(ClientId, Movement),
    /// A client asks to host a bubble in this box, or to change the one it hosts to it
    /// (`Client::claim`). An offline client claims when it next comes online.
    Claim(ClientId, BubbleBounds),
    /// A client stops hosting (`Client::release`).
    Release(ClientId),
    /// A node dies: all its connections drop at once and everything it held is lost.
    KillNode(NodeHandle),
    /// A fresh node starts in a dead node's place, with the same name and nothing remembered.
    StartNode(NodeHandle),
}
