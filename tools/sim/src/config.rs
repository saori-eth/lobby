//! How a simulated world is set up.

use std::collections::BTreeMap;

use mv_client_core::ClientConfig;
use mv_content::ContentConfig;
use mv_node_core::NodeConfig;
use mv_proto::mv_identity::Bytes32;
use mv_proto::{BlobRef, BlockBounds, District, GroundRules, NodeId, PersonFile, Vec3};

/// A simulated client, named by the order it was added in.
#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Debug)]
pub struct ClientId(pub u32);

/// A simulated node, named by the order it was added in. A client's `NodeSlot` for a node is the
/// same number.
#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Debug)]
pub struct NodeHandle(pub u16);

/// An area of the world ([`mv_proto::Area`]) by the simulator's handles for its nodes. See
/// [`crate::Sim::set_areas`].
#[derive(Clone, Debug, PartialEq)]
pub struct AreaSpec {
    /// Its name: 1 to 32 of `a` to `z`, `0` to `9` and `-`.
    pub name: String,
    /// The district with the lowest x and z in it.
    pub first: District,
    /// The district with the highest x and z in it.
    pub last: District,
    /// The nodes that arbitrate its districts.
    pub nodes: Vec<NodeHandle>,
    /// The rules of its blocks.
    pub rules: GroundRules,
}

impl AreaSpec {
    /// An area from district `first` to district `last`, both `[x, z]` and both in it, handed to `nodes`, with
    /// the open rules.
    pub fn new(name: &str, first: [i32; 2], last: [i32; 2], nodes: &[NodeHandle]) -> Self {
        Self {
            name: name.to_owned(),
            first: District { x: first[0], z: first[1] },
            last: District { x: last[0], z: last[1] },
            nodes: nodes.to_vec(),
            rules: GroundRules::OPEN,
        }
    }

    /// Gives it rules of its own.
    pub fn with_rules(mut self, rules: GroundRules) -> Self {
        self.rules = rules;
        self
    }
}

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
    /// How every client's content machine is set up (`mv-content`). Its
    /// `upload_bytes_per_s` is what a host means to send; what its path carries is
    /// [`ClientSpec::uplink_bytes_per_s`]. A host whose upload rate is above its uplink fills the
    /// uplink's queue, and its poses wait behind it.
    pub content: ContentConfig,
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
            content: ContentConfig::default(),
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
    /// How many bytes of `blob` messages one end of a link may have on the path at once: handed
    /// to the sender's uplink and not yet acknowledged by the peer. The rest waits at the sender.
    /// A message is handed over whole, and one always is when nothing is on the path. Default
    /// 32 KiB and 64 bytes, the share `mv-rtc` gives the channel: two chunks of a blob, or one
    /// message of the largest size.
    pub blob_window_bytes: usize,
    /// How many bytes of `blob` messages may be queued on one end of a link, counting those on
    /// the path. A message that would pass it is refused and lost, and counted in
    /// [`crate::Anomalies::blob_sends_refused`]. Default 256 KiB, as in `mv-rtc`.
    pub blob_queue_cap: usize,
    /// The low mark of that queue: when it comes down to this many bytes from above, the
    /// transport says so and the driver tells the content machine. Default 64 KiB, as in
    /// `mv-rtc`.
    pub blob_low_mark: usize,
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
            blob_window_bytes: 32 * 1024 + 64,
            blob_queue_cap: 256 * 1024,
            blob_low_mark: 64 * 1024,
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
    /// a block counts as near it, and outside the distance at which it leaves as away from it.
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
    /// Walks to a random point inside a square, stands still there for a while, and walks on to
    /// another, for ever.
    WalkAndRest {
        /// The square's corner with the lowest `x` and `z`.
        min: [f32; 2],
        /// The square's side in metres.
        size: f32,
        /// Walking speed in metres per second.
        speed: f32,
        /// How long it stands at each point, in milliseconds.
        rest_ms: u32,
    },
    /// Stays where it is and is never still: the head and the hands go [`FIDGET_M`] to one side and
    /// back, a step each way, as those of somebody in a headset who talks might.
    Fidget,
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

/// How far the head and the hands go to one side and back with [`Movement::Fidget`], in metres.
pub(crate) const FIDGET_M: f32 = 0.03;

/// What a hosting client serves in its block: a scene the simulator generates.
///
/// Each blob's bytes are worked out from the run's seed, the client, the blob's place and how
/// often that blob has been changed by [`Action::Reload`], so two runs serve the same bytes. The
/// manifest lists the blobs in this order, as a program with one file for each and a box of one
/// metre (`mv_proto::Manifest::numbered`): the simulator runs no program, so only the blobs
/// count. Two blobs that come out equal are listed once, as two equal files of a program are.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SceneSpec {
    /// The length of each blob in bytes, in the manifest's order. Each is at least 1, there are
    /// 1 to `mv_proto::MAX_MANIFEST_BLOBS` of them, and they add up to at most
    /// `mv_proto::MAX_PROGRAM_LEN`.
    pub blob_lens: Vec<u32>,
}

impl SceneSpec {
    /// A scene of `blobs` blobs that add up to `bytes` bytes: all of one length, but the first,
    /// which takes what is left over.
    pub fn of(blobs: u16, bytes: u32) -> Self {
        assert!(blobs > 0 && bytes >= u32::from(blobs), "a scene has a blob, and every blob has a byte");
        let each = bytes / u32::from(blobs);
        let mut blob_lens = vec![each; usize::from(blobs)];
        blob_lens[0] += bytes % u32::from(blobs);
        Self { blob_lens }
    }

    /// A scene of blobs of these lengths.
    pub fn with_blobs(blob_lens: &[u32]) -> Self {
        Self { blob_lens: blob_lens.to_vec() }
    }

    /// What the blobs add up to, in bytes.
    pub fn bytes(&self) -> u64 {
        self.blob_lens.iter().map(|len| u64::from(*len)).sum()
    }
}

/// Which of the blobs a host serves it serves rotten. See [`ClientSpec::serves_rotten`].
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Rotten {
    /// Every blob, the manifest among them. The first thing a visitor is sent that differs from
    /// what it asked for is the manifest's only `Chunk`, or its `Hashes` if the manifest is
    /// longer than one chunk.
    EveryBlob,
    /// Every blob of more than one chunk. While the manifest is no longer than one chunk, as
    /// that of a generated scene of a few dozen blobs is, a visitor comes to know the scene, and
    /// the first thing it is sent that differs from what it asked for is a `Hashes`.
    LongBlobs,
}

impl Rotten {
    /// Whether `blob` is one of those served rotten.
    pub(crate) fn applies_to(self, blob: &BlobRef) -> bool {
        match self {
            Self::EveryBlob => true,
            Self::LongBlobs => blob.chunk_count() > 1,
        }
    }
}

/// What [`ClientSpec::uplink_bytes_per_s`] is unless a scenario sets it: 2 MiB a second, twice
/// the upload rate a content machine has by default, so that a host left as it is never fills
/// its own uplink.
pub const DEFAULT_UPLINK_BYTES_PER_S: u32 = 2 * 1024 * 1024;

/// What a client's person sees, which decides whom its nodes introduce to it (`Client::set_sight`).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Sees {
    /// The street, wherever it goes, as somebody whose machine draws no inside of a block. The default: without
    /// another, a world is as it was before there were rooms.
    #[default]
    Street,
    /// The inside of a block while it stands in the box of one it visits, and the street otherwise.
    Insides,
    /// What is in its own block, as a program that hosts it. It is never on the street.
    OwnBlock,
}

/// One client to add to the world.
#[derive(Clone, Debug)]
pub struct ClientSpec {
    /// Where it starts.
    pub position: Vec3,
    /// How it moves.
    pub movement: Movement,
    /// Whether its poses carry two tracked hands, as those of somebody in a headset do. Somebody
    /// at a desk has none, and their pose is about half as long. Default true.
    pub tracked_hands: bool,
    /// The nodes it connects to, of those on its list. `None` means those of the world's list as it
    /// stands each time the client comes online or takes it ([`crate::Sim::publish_list`]) that its client
    /// wants (`Client::wanted_nodes`): every one in a world with no areas. Given, it connects to these
    /// whatever its client wants.
    pub nodes: Option<Vec<NodeHandle>>,
    /// The radius, in cells, of the previews it watches (`Client::watch_skyline`), from the time it comes
    /// online, or `None` for none. In a world with areas its client fetches the previews of the districts
    /// within it whose nodes it has no session with by tiles over HTTP. A page watches as far as it draws:
    /// 16 cells at a view distance of 1 km. Default `None`.
    pub skyline: Option<u8>,
    /// The preview of the block it hosts (`Client::set_facade`), from the time it comes online. Default `None`.
    pub facade: Option<Vec<u8>>,
    /// Optional compressed drawing to publish with the preview.
    pub exterior: Vec<u8>,
    /// A cold viewer approaching this corner requests its drawing when advertised.
    pub approach: Option<[i32; 2]>,
    /// How far it wants to know the blocks, in metres, or 0 (`Client::watch_blocks`).
    pub far_m: u16,
    /// When it comes online, in milliseconds since the start. `None` means when it is added.
    pub join_at_ms: Option<u64>,
    /// Makes this client another device of the same person as an earlier client.
    pub same_person_as: Option<ClientId>,
    /// What it sees. Default [`Sees::Street`].
    pub sees: Sees,
    /// The block it hosts: it claims this box whenever it comes online.
    pub hosting: Option<BlockBounds>,
    /// The most visitors it serves at once in a block it hosts. Default 16.
    pub max_visitors: u16,
    /// A fault to plant, to show that the checks catch it: this client never asks to visit a
    /// block, while the truth goes on expecting it to. Default false.
    pub never_visits: bool,
    /// A fault to plant, to show that the checks catch it: the account the simulator keeps of
    /// this client's visits from its events alone never hears `VisitStarted`, as an application
    /// that lost the event would not. The client itself is sound. Default false.
    pub loses_visit_started: bool,
    /// What it serves in a block it hosts. `None`: its block is empty, and it tells its
    /// visitors so. Default `None`.
    pub scene: Option<SceneSpec>,
    /// How long the files are that it serves of its person ([`mv_content::Content::set_file`]), in bytes. It has them
    /// for as long as it is online, and names them in what it says of its person (`Client::set_about`). Everybody who
    /// hears of them wants them all at once. Default none.
    pub person_files: BTreeMap<PersonFile, u32>,
    /// How many bytes a second its path to its peers carries, for all of them together. `blob`
    /// messages take their turn on it one after the other, each for as long as its length takes
    /// at this rate. Poses and `ctl` messages take no time on it, though a `Program` among them
    /// need not be small, but each waits until the `blob` bytes handed over before it have
    /// gone. A value of 0 is treated as 1.
    /// Default [`DEFAULT_UPLINK_BYTES_PER_S`].
    pub uplink_bytes_per_s: u32,
    /// A fault to plant, to show that the checks catch it: every `Scene` a peer sends this
    /// client is lost on the way to its content machine, as a driver that dropped the event
    /// would lose it. It never learns what is in a block. Default false.
    pub never_hears_scenes: bool,
    /// A fault to plant, to show that the checks catch it: of the `Scene`s a peer sends this
    /// client on one link, only the first reaches its content machine. It never learns of a
    /// reload. Default false.
    pub hears_first_scene_only: bool,
    /// A fault to plant, to show that the checks catch it: its content machine is never told
    /// that a visit is over, so it goes on asking a host it no longer visits. Default false.
    pub fetches_after_visits: bool,
    /// A fault to plant, to show that the checks catch it: its content machine is never told
    /// that a visitor left, so it goes on serving a peer that is no longer one. Default false.
    pub serves_after_visits: bool,
    /// A fault to plant, to show that the checks catch it: the simulator reads every blob this
    /// client holds with one bit turned over, as it would read it from a store that had rotted.
    /// The client itself is sound. Default false.
    pub blobs_rot: bool,
    /// A fault to plant, to show that a sound visitor catches it: this client serves other
    /// bytes than it named, as a host would whose store had rotted since it worked out the
    /// names, or one that meant harm. The lowest bit of the last byte of the first chunk of
    /// each of these blobs is turned over on the way from its content machine to the `blob`
    /// channel. The `Chunk` that carries that byte is changed, and so is the blob's `Hashes`,
    /// to the values of the changed bytes: the two agree with each other, as they would from
    /// such a host, and neither agrees with the blob's name. Its content machine is sound.
    /// Default `None`.
    pub serves_rotten: Option<Rotten>,
    /// A fault to plant, to show that the checks catch it: in a world with areas it connects to the nodes
    /// its client wants as it comes online, and never changes them, as a driver would that did not follow
    /// `Client::wanted_nodes`. Default false.
    pub keeps_first_nodes: bool,
}

impl ClientSpec {
    /// A client that stands at `position`, connects to every node and comes online at once.
    pub fn at(position: Vec3) -> Self {
        Self {
            position,
            movement: Movement::Still,
            tracked_hands: true,
            nodes: None,
            skyline: None,
            facade: None,
            exterior: Vec::new(),
            approach: None,
            far_m: 0,
            join_at_ms: None,
            same_person_as: None,
            sees: Sees::Street,
            hosting: None,
            max_visitors: 16,
            never_visits: false,
            loses_visit_started: false,
            scene: None,
            person_files: BTreeMap::new(),
            uplink_bytes_per_s: DEFAULT_UPLINK_BYTES_PER_S,
            never_hears_scenes: false,
            hears_first_scene_only: false,
            fetches_after_visits: false,
            serves_after_visits: false,
            blobs_rot: false,
            serves_rotten: None,
            keeps_first_nodes: false,
        }
    }

    /// Sets how it moves.
    pub fn moving(mut self, movement: Movement) -> Self {
        self.movement = movement;
        self
    }

    /// Gives it no tracked hands: somebody at a desk.
    pub fn at_a_desk(mut self) -> Self {
        self.tracked_hands = false;
        self
    }

    /// Connects it to these nodes only.
    pub fn on_nodes(mut self, nodes: &[NodeHandle]) -> Self {
        self.nodes = Some(nodes.to_vec());
        self
    }

    /// Has it find out which blocks there are within so many metres (see [`ClientSpec::far_m`]).
    pub fn knowing_blocks(mut self, metres: u16) -> Self {
        self.far_m = metres;
        self
    }

    /// Has it watch the previews within this many cells (see [`ClientSpec::skyline`]).
    pub fn watching_skyline(mut self, cells: u8) -> Self {
        self.skyline = Some(cells);
        self
    }

    /// Has it publish this preview of the block it hosts (see [`ClientSpec::facade`]).
    pub fn publishing(mut self, parts: Vec<u8>) -> Self {
        self.facade = Some(parts);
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

    /// Sets what it sees.
    pub fn seeing(mut self, sees: Sees) -> Self {
        self.sees = sees;
        self
    }

    /// Makes it host a block in this box.
    pub fn hosting(mut self, bounds: BlockBounds) -> Self {
        self.hosting = Some(bounds);
        self
    }

    /// Sets the most visitors it serves at once in a block it hosts.
    pub fn max_visitors(mut self, max_visitors: u16) -> Self {
        self.max_visitors = max_visitors;
        self
    }

    /// Plants a fault: it never asks to visit a block (see [`ClientSpec::never_visits`]).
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

    /// Makes it serve this scene in a block it hosts.
    pub fn serving(mut self, scene: SceneSpec) -> Self {
        self.scene = Some(scene);
        self
    }

    /// Gives its person an avatar of this many bytes (see [`ClientSpec::person_files`]).
    pub fn wearing(mut self, bytes: u32) -> Self {
        self.person_files.insert(PersonFile::Avatar, bytes);
        self
    }

    /// Gives its person a mount of this many bytes (see [`ClientSpec::person_files`]).
    pub fn riding(mut self, bytes: u32) -> Self {
        self.person_files.insert(PersonFile::Mount, bytes);
        self
    }

    /// Sets how many bytes a second its path to its peers carries.
    pub fn uplink(mut self, bytes_per_s: u32) -> Self {
        self.uplink_bytes_per_s = bytes_per_s;
        self
    }

    /// Plants a fault: no `Scene` reaches its content machine (see
    /// [`ClientSpec::never_hears_scenes`]).
    pub fn never_hearing_scenes(mut self) -> Self {
        self.never_hears_scenes = true;
        self
    }

    /// Plants a fault: only the first `Scene` on each link reaches its content machine (see
    /// [`ClientSpec::hears_first_scene_only`]).
    pub fn hearing_first_scene_only(mut self) -> Self {
        self.hears_first_scene_only = true;
        self
    }

    /// Plants a fault: its content machine is never told a visit is over (see
    /// [`ClientSpec::fetches_after_visits`]).
    pub fn fetching_after_visits(mut self) -> Self {
        self.fetches_after_visits = true;
        self
    }

    /// Plants a fault: its content machine is never told a visitor left (see
    /// [`ClientSpec::serves_after_visits`]).
    pub fn serving_after_visits(mut self) -> Self {
        self.serves_after_visits = true;
        self
    }

    /// Plants a fault: the blobs it holds are read with one bit turned over (see
    /// [`ClientSpec::blobs_rot`]).
    pub fn with_rotting_blobs(mut self) -> Self {
        self.blobs_rot = true;
        self
    }

    /// Plants a fault: it keeps the nodes it first connected to (see [`ClientSpec::keeps_first_nodes`]).
    pub fn keeping_first_nodes(mut self) -> Self {
        self.keeps_first_nodes = true;
        self
    }

    /// Plants a fault: it serves these blobs with one bit turned over (see
    /// [`ClientSpec::serves_rotten`]).
    pub fn serving_rotten(mut self, which: Rotten) -> Self {
        self.serves_rotten = Some(which);
        self
    }
}

/// Something to do to the world at a set time. See [`crate::Sim::schedule`].
#[derive(Clone, Debug, PartialEq)]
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
    /// A client asks to host a block in this box, or to change the one it hosts to it
    /// (`Client::claim`). An offline client claims when it next comes online.
    Claim(ClientId, BlockBounds),
    /// A client stops hosting (`Client::release`).
    Release(ClientId),
    /// A client's person has this avatar file from now on, or none any more (`Client::set_avatar`). It keeps it through
    /// going offline and coming back.
    SetAvatar(ClientId, Option<Vec<u8>>),
    /// A client wants this avatar file of somebody else's (`Client::want_avatar`). An offline client does nothing.
    WantAvatar(ClientId, BlobRef),
    /// A node dies: all its connections drop at once and everything it held is lost.
    KillNode(NodeHandle),
    /// A node's machine vanishes, as when it loses power or its network: everything the node held
    /// is lost and no connection is closed. Its clients are told nothing, what they send goes
    /// nowhere, and they find out by its silence (`mv_proto::NODE_SILENT_MS`). An attempt to
    /// connect to it fails as fast as one to a node that was killed. Once a fresh node runs in
    /// its place, whatever arrives there on an old connection has that connection closed.
    VanishNode(NodeHandle),
    /// A fresh node starts in the place of one that was killed or has vanished, with the same name,
    /// the list of nodes as it now stands ([`crate::Sim::publish_list`]) and nothing remembered.
    StartNode(NodeHandle),
    /// A client that is online takes the list of nodes as it now stands ([`crate::Sim::publish_list`],
    /// `Client::set_world`) and connects to those that are new on it. It leaves a node that is not on
    /// it any more when its client says so. An offline client does nothing: it reads the list as it
    /// comes online.
    TakeList(ClientId),
    /// A node that is up takes the list as it now stands (`Node::set_world`). One that is down does
    /// nothing: it reads the list as it starts.
    NodeTakesList(NodeHandle),
    /// A host reloads its block: one blob of its scene has changed, the next in turn at each
    /// reload, and the rest are as they were. So the manifest is a new one, and its visitors
    /// need one blob they do not hold. A client that serves no scene does nothing. An offline
    /// client serves the changed scene when it next comes online.
    Reload(ClientId),
    /// A client is handed a payload for a block's program to send another
    /// (`Client::send_program`), as the engine beside it would hand it one. What its client
    /// answers is counted in [`crate::ClientCounters`]. An offline client does nothing.
    ///
    /// The simulator runs no program, so it makes the payload up: `len` bytes that begin with a
    /// number, eight bytes long, that counts up with each payload `from` has been handed for
    /// `to` and its client took. The receiving side reads the number to check the order
    /// payloads arrive in ([`crate::TruthReport::programs_out_of_order`]); a payload shorter
    /// than eight bytes carries none and is not checked.
    SendProgram {
        /// The client that is to send.
        from: ClientId,
        /// The client it is for.
        to: ClientId,
        /// The payload's length in bytes.
        len: u32,
    },
    /// A client is handed a section to send behind its poses (`Client::set_section`), as the
    /// engine beside it would hand it one. It stands until the next of these. An offline client
    /// does nothing, and one that comes online again starts with none.
    SetSection {
        /// The client that is to send.
        from: ClientId,
        /// Whom it is for. With nobody there is no section.
        to: Vec<ClientId>,
        /// The section's length in bytes. With 0 there is none.
        len: u32,
    },
    /// The link between two clients breaks, as when the path between them is lost: the
    /// transport of each end reports the link closed, both in the same instant, and what was on
    /// its way between them is lost. Neither client is told why, and each tries the link again
    /// as it does after any link that closed. An end that holds no link to the other, open or
    /// opening, is left as it is.
    BreakLink(ClientId, ClientId),
    /// A fault to plant, to show that a sound receiver catches it: the transport of `from`
    /// sends `to` this many `Program` messages in one instant, past its own client and the
    /// rates that client keeps, as a peer that meant harm would. The payloads are numbered on
    /// from those of [`Action::SendProgram`]. Nothing is sent unless the link is open.
    ForgeProgram {
        /// The client whose transport sends.
        from: ClientId,
        /// The client it sends to.
        to: ClientId,
        /// How many messages.
        count: u32,
        /// The length of each payload in bytes.
        len: u32,
    },
    /// The same fault with datagrams: the transport of `from` sends `to` this many poses in one
    /// instant, each with the longest section there is behind it. They are numbered on from the
    /// highest number sent on the link, so each is news to the receiver. Nothing is sent
    /// unless the link is open.
    ForgePoses {
        /// The client whose transport sends.
        from: ClientId,
        /// The client it sends to.
        to: ClientId,
        /// How many datagrams.
        count: u32,
    },
}
