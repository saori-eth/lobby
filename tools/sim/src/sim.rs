//! The simulator itself: one queue of events in virtual time, and the driver code that connects
//! the node and client state machines to simulated links.

use std::cmp::Ordering;
use std::collections::{BTreeMap, BTreeSet, BinaryHeap, HashMap, VecDeque};
use std::sync::Arc;
use std::time::{Duration, Instant};

use mv_client_core::{
    CLAIM_AWAY_MS, CLAIM_NOT_OWNER_RETRY_MS, CLAIM_RETRY_MS, CLAIM_UNANSWERED_MS, Client, ClientConfig, ClientEvent,
    ClientOutput, Hosting, NodeLostReason, NodeSlot, PRESENCE_M, PeerView, ProgramSend, QUIET_AFTER_MS,
    QUIET_INTERVAL_MS, ROOM_KEPT_MS, STILL_M, Sight, VISIT_AHEAD_S, VisitStatus, VisitView, WORLD_GRACE_MS,
};
use mv_content::{Content, ContentEvent, ContentOutput, SceneStatus, SceneView, UPLOAD_BURST_MS};
use mv_node_core::{AvatarFile, ConnId, Node, NodeConfig, NodeOutput, NodeStats, TileAnswer};
use mv_proto::mv_identity::{Bytes32, IdentityId};
use mv_proto::{
    BLOB_CHUNK_LEN, BlobRef, Block, BlockBounds, ByeReason, CELL_SIZE_M, Cell, ClaimRefusal, ClientToNode, District,
    ListRegion, Look, MAX_BLOB_REQUESTS, MAX_PEER_BLOB_LEN, MAX_SECTION_LEN, Manifest, Message, NODE_SILENT_MS,
    NODE_VERSION, NodeId, NodeToClient, POSE_INTERVAL_SLOWEST_MS, PROGRAM_BURST_MS, PROGRAM_BYTES_PER_S,
    PROGRAM_MESSAGES_PER_S, PeerBlob, PeerDatagram, PeerKey, PeerReliable, PersonFile, Pose, RejectReason, SkylineTile,
    Transform, Vec3, VisitRefusal, World, blob_from_path, blob_path, chunk_values, is_initiator, sequence_newer,
};

use crate::config::{
    Action, AreaSpec, ClientId, ClientSpec, FIDGET_M, Movement, NodeHandle, OfferOnOpenLink, Rotten, SceneSpec, Sees,
    SimConfig,
};
use crate::keys::device_identity;
use crate::report::{
    Anomalies, ClientTraffic, CpuMs, LinkCounts, NodeConnections, NodeReport, PeerCounts, Report, Staleness,
    TruthReport, WallClock,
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
const PROFILE_NAMES: [&str; 21] = [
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
    "peer rx: blob",
    "link opens",
    "connections",
    "sample (truth and staleness)",
    "node http: tile",
    "client http: tile",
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
const P_PEER_BLOB: usize = 13;
const P_LINK_UP: usize = 14;
const P_CONN: usize = 15;
const P_SAMPLE: usize = 16;
const P_NODE_HTTP: usize = 17;
const P_CLIENT_HTTP: usize = 18;
const P_OTHER: usize = 19;
const P_QUEUE: usize = 20;

/// The one-way trips a fetch of a tile takes before its request reaches the node: a new connection for
/// each, so a TCP handshake (two trips) and a TLS 1.3 one (two more) come first, and then the request.
const HTTP_TRIPS_TO_NODE: u64 = 5;
/// How long a fetch from a node that is down takes to fail, as a driver's own time-out would make it.
const HTTP_DEAD_NODE_MS: u64 = 10_000;
/// An estimate of the bytes of a request's head (the request line, `Host`, `Origin`, `If-None-Match` and
/// what a browser adds), and of an answer's head. Bodies are counted exactly; heads, TCP and TLS are not.
const HTTP_REQUEST_HEAD_BYTES: u64 = 400;
const HTTP_ANSWER_HEAD_BYTES: u64 = 250;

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
    /// Bytes from a peer arrive on a link's `blob` channel.
    BlobRx { to: u32, to_link: u64, from: u32, from_link: u64, bytes: Vec<u8> },
    /// The sender of `blob` bytes learns that the peer's transport has them.
    BlobAcked { to: u32, to_link: u64, from: u32, len: usize },
    /// One end of a link learns that the other end is gone.
    LinkClosed { to: u32, to_link: u64, from: u32 },
    /// A client leaves by chance.
    Churn { client: u32, epoch: u32 },
    /// A client's request for a tile of previews reaches a node.
    TileAtNode { client: u32, epoch: u32, node: u16, tile: SkylineTile, etag: Option<String> },
    /// The node's answer to it reaches the client: its status, tag and body, or `None` if the fetch failed.
    TileAtClient {
        client: u32,
        epoch: u32,
        node: NodeId,
        tile: SkylineTile,
        answer: Option<(u16, Option<String>, Arc<[u8]>)>,
    },
    /// A client's request for a file reaches a node.
    FileAtNode { client: u32, epoch: u32, node: u16, fetch: Fetch, path: String },
    /// The answer to it reaches the client: its status and body, or 0 and none if the fetch failed.
    FileAtClient { client: u32, epoch: u32, fetch: Fetch, status: u16, body: Arc<[u8]> },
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

/// The world's list of nodes, and its areas, as somebody knows it.
#[derive(Default)]
struct KnownList {
    world: World,
    /// The one it had before it took this one as it ran. It is the same if it has taken none.
    before: World,
    /// When it took this one, or came up with it.
    since: u64,
}

impl KnownList {
    fn new(world: World, now: u64) -> Self {
        KnownList { before: world.clone(), world, since: now }
    }

    fn take(&mut self, world: World, now: u64) {
        self.before = std::mem::replace(&mut self.world, world);
        self.since = now;
    }

    /// Whether `node` is on the list.
    fn lists(&self, node: NodeId) -> bool {
        self.world.nodes().contains(&node)
    }

    /// Whether `node` arbitrates `district` by the list as it is.
    fn arbitrates(&self, node: NodeId, district: District) -> bool {
        self.world.district_nodes(district).is_some_and(|nodes| nodes.includes(node))
    }

    /// Whether it did by the one before.
    fn arbitrated(&self, node: NodeId, district: District) -> bool {
        self.before.district_nodes(district).is_some_and(|nodes| nodes.includes(node))
    }
}

/// A simulated node.
struct SimNode {
    id: NodeId,
    /// What its first state machine was seeded with.
    seed: [u8; 32],
    /// The list of nodes it goes by.
    list: KnownList,
    /// The newest version it accepts. See [`Sim::set_node_version`].
    newest: u16,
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
    /// `Announce` messages received.
    announces_rx: u64,
    /// Requests for tiles of previews over HTTP, those answered unchanged, and the bytes of the bodies sent.
    tile_requests: u64,
    tiles_unchanged: u64,
    tile_bytes: u64,
    /// Requests for files over HTTP, and the bytes of those sent.
    file_requests: u64,
    file_bytes: u64,
    /// Real time spent in its state machine and in coding its messages.
    cpu: Duration,
    /// Signed-in sessions, summed over the samples in the window.
    sessions_sum: u64,
    samples: u64,
}

/// For how long a client that follows what its client wants keeps the connection to a node it no longer
/// wants, in milliseconds, so that one that walks along the edge of an area does not connect and close again
/// and again: as long as a real driver keeps it.
pub const KEEP_UNWANTED_MS: u64 = 30_000;

/// A client's connection to one of its nodes.
struct Slot {
    node: u16,
    conn: Option<u64>,
    /// One-way latency to this node in milliseconds.
    latency: u32,
    /// Since when the client is signed in there by its own account, if it is.
    ready_since: Option<u64>,
    /// Failed attempts in a row.
    failures: u32,
    /// When the client tries it again, if it is to.
    retry_at: Option<u64>,
    /// Why the last connection ended, if the client said.
    lost: Option<NodeLostReason>,
    /// When the client last sent this node an announce on the current connection.
    announced_at: Option<u64>,
    tx_bytes: u64,
    rx_bytes: u64,
    /// Time connected within the measured window, not counting the current connection.
    connected_ms: u64,
    connected_since: Option<u64>,
    /// Since when its client has not wanted the node (`Client::wanted_nodes`), in a world with areas.
    unwanted_since: Option<u64>,
    /// Whether the connection was made because the client came to want the node as it walked: a change of
    /// the nodes that is part of walking about, and excuses nothing.
    planned: bool,
    /// Whether the connection was closed because the client had stopped wanting the node, until its client
    /// says the node is lost: no loss, and no excuse either.
    closed_unwanted: bool,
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
    /// This end's `blob` channel.
    blob: BlobEnd,
}

/// One end's `blob` channel of a link: what `mv-rtc` keeps for it, and the simulator's own
/// account of the requests this end has open.
#[derive(Default)]
struct BlobEnd {
    /// Messages taken from the content machine and not yet handed to the uplink, oldest first.
    waiting: VecDeque<Vec<u8>>,
    /// Bytes taken and not yet acknowledged by the peer: those waiting and those on the path.
    /// This is what the content machine is told its backlog is.
    queued: usize,
    /// Bytes handed to the uplink and not yet acknowledged by the peer.
    on_path: usize,
    /// When the last message handed over arrives. Later ones never arrive before it.
    last: u64,
    /// The requests this end sent that are still open, by id, as the messages on the channel
    /// alone tell: in at a `GetHashes` or `Get` sent, out at a `Cancel` sent, at a `Hashes` or
    /// `Missing` received, and at the `Chunk` received with the blob's last index, which is kept
    /// here for a `Get`.
    asked: BTreeMap<u32, Asked>,
    /// The requests the peer has made of this end for a file of its person.
    of_file: BTreeSet<u32>,
    /// For a client that serves rotten blobs ([`ClientSpec::serves_rotten`]): the requests the
    /// peer has made of this end for such blobs, by id, each until the `Hashes` or the first
    /// `Chunk` that answers it has been changed on its way out.
    rotting: BTreeMap<u32, BlobRef>,
    /// Whether the channel has taken or delivered a message since the world was last sampled.
    busy: bool,
}

/// A request one end of a link has open on the `blob` channel.
#[derive(Clone, Copy)]
struct Asked {
    /// The index of the chunk that ends it, for a `Get`.
    last: Option<u32>,
    /// Whether it is for a file of the peer's person, which has nothing to do with a visit.
    of_file: bool,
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
    /// The interval that pose said its sender sends at, in milliseconds.
    pose_interval_ms: u32,
    /// The highest number a pose to the peer has carried since it joined, for
    /// [`Action::ForgePoses`].
    pose_sequence: u16,
    /// How many `Scene`s the peer has sent since it joined.
    scenes_heard: u32,
    /// The number the next payload this client is handed for the peer carries (see
    /// [`Action::SendProgram`]).
    program_next: u64,
    /// The highest number a payload the client reported from the peer has carried.
    program_heard: Option<u64>,
    /// What the client may still send the peer by the simulator's own count, over every link
    /// to it since the client came online: when it was last counted, and what the bucket of
    /// messages and the bucket of bytes held then, in thousandths. `None` until the client
    /// sends the peer a first program, which finds both full. See
    /// [`TruthReport::programs_over_rate`].
    program_allowance: Option<(u64, u64, u64)>,
    // Counted since the start and never reset.
    open_attempts: u64,
    joins: u64,
    lefts: u64,
    poses: u64,
    sections: u64,
    scenes: u64,
    programs: u64,
    programs_sent: u64,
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
    /// `BlockLive` events: claims a node granted.
    pub claims_granted: u64,
    /// `BlockRefused` events.
    pub claims_refused: u64,
    /// `VisitStarted` events: visits a node granted.
    pub visits_started: u64,
    /// `VisitRefused` events.
    pub visits_refused: u64,
    /// Bytes sent to peers on the `blob` channel.
    pub blob_tx_bytes: u64,
    /// Bytes received from peers on the `blob` channel.
    pub blob_rx_bytes: u64,
    /// `SceneComplete` events of its content machine: scenes it came to hold whole.
    pub scenes_completed: u64,
    /// `FileReady` events of its content machine: files of peers' persons it came to hold whole.
    pub files_received: u64,
    /// `FileMissed` events of its content machine.
    pub files_missed: u64,
    /// Payloads its client took from [`Action::SendProgram`] (`ProgramSend::Queued`).
    pub programs_taken: u64,
    /// Payloads its client would not take because the peer was not joined or not the other end
    /// of a visit (`ProgramSend::NotLinked`).
    pub programs_not_linked: u64,
    /// Payloads its client would not take because they were too long (`ProgramSend::TooLong`).
    pub programs_too_long: u64,
    /// Payloads its client would not take because as many waited for that peer as may
    /// (`ProgramSend::Full`).
    pub programs_full: u64,
    /// `Program` messages its client sent to peers.
    pub programs_tx: u64,
    /// `PeerProgram` events: `Program` messages from peers that its client passed up.
    pub programs_rx: u64,
    /// `Program` messages that arrived from a joined peer and that its client neither passed
    /// up nor closed the link for: it did not hold the sender to be the other end of a visit
    /// at that moment. Each is in the event list as [`What::ProgramDropped`].
    pub programs_dropped: u64,
    /// Tiles of previews its client asked for over HTTP (`ClientOutput::FetchSkyline`).
    pub tile_fetches: u64,
    /// Of those, the ones answered unchanged (`304`).
    pub tiles_unchanged: u64,
    /// Of those, the ones that failed.
    pub tile_failures: u64,
    /// Bytes sent over HTTP for tiles: the heads of the requests, estimated.
    pub http_tx_bytes: u64,
    /// Bytes received over HTTP for tiles: the bodies exact, the heads estimated.
    pub http_rx_bytes: u64,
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
    /// `PeerSection` events from it: how many of those poses had a section behind them.
    pub sections: u64,
    /// `PeerScene` events from it: how often it named the scene of its block to this client.
    pub scenes: u64,
    /// `PeerProgram` events from it.
    pub programs: u64,
    /// `Program` messages this client's client sent it.
    pub programs_sent: u64,
    /// Whether it is joined now.
    pub joined: bool,
    /// Whether the transport holds an open link to it now.
    pub link_open: bool,
    /// The age of the newest pose held from it on the current link, in milliseconds.
    pub pose_age_ms: Option<u64>,
}

/// A file that a client asks a node for over HTTP: what for, and the number of the fetch, which each kind counts apart.
#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
enum Fetch {
    Avatar(u32),
    Exterior(u32),
    List(u32),
}

/// A simulated client.
struct SimClient {
    /// The nodes it connects to, if not those its client wants.
    connects_to: Option<Vec<u16>>,
    /// See [`ClientSpec::skyline`].
    skyline: Option<u8>,
    /// See [`ClientSpec::facade`].
    facade: Option<Vec<u8>>,
    exterior: Vec<u8>,
    approach: Option<[i32; 2]>,
    drawings_received: usize,
    /// See [`ClientSpec::far_m`], and the blocks its client told of then.
    far_m: u16,
    far: BTreeMap<[i32; 2], (BlockBounds, Look)>,
    /// Its person's avatar file ([`Action::SetAvatar`]), the names of those of others that it wanted and got, and the
    /// fetches of those it has under way.
    avatar: Option<Vec<u8>>,
    avatars: BTreeSet<[u8; 32]>,
    fetching: BTreeMap<u32, [u8; 32]>,
    /// The fault [`ClientSpec::keeping_first_nodes`] plants.
    keeps_first_nodes: bool,
    /// The list of nodes it goes by.
    list: KnownList,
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
    /// For `Movement::WalkAndRest`: until when it stands where it is.
    rests_until: u64,
    /// For `Movement::Fidget`: whether the head and the hands are to the side.
    aside: bool,
    /// See [`ClientSpec::tracked_hands`].
    tracked_hands: bool,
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
    /// What its movement is measured from, by the simulator's own account: its pose when it last
    /// moved by more than [`STILL_M`].
    stood_in: Pose,
    /// The previews its client shows, by corner, with the bytes of each.
    previews: BTreeMap<[i32; 2], usize>,
    /// When that was.
    moved_at: u64,
    /// The last step at which it had stood still for [`QUIET_AFTER_MS`], so that its client could
    /// go quiet.
    rested_at: Option<u64>,
    /// The last time something happened that excuses this client from the truth checks for a
    /// while: it came online, jumped, or gained or lost a node.
    stable_since: u64,
    /// The last time it came online or jumped. What it is told of where it stands then starts
    /// anew, whichever nodes it has.
    placed_at: u64,
    /// The box it has been told to host, claimed again each time it comes online.
    wants: Option<BlockBounds>,
    /// The most visitors it serves at once in a block it hosts.
    max_visitors: u16,
    /// The last time its hosting changed: it claimed or released, or its client reported on a
    /// claim. What others are shown of its block is not checked for a while afterwards.
    hosting_changed_at: u64,
    /// Whether it last went offline by leaving cleanly. Its nodes then dropped its session, and
    /// its claim and visits with it, at once; after a vanish they keep them until the session
    /// runs out.
    left_cleanly: bool,
    /// Until when a node it no longer connects to may keep the session of its earlier life. Every
    /// other node drops that one as soon as it signs in again.
    left_behind_until: u64,
    /// The fault [`ClientSpec::never_visiting`] plants.
    never_visits: bool,
    sees: Sees,
    /// What it last saw.
    sight: Sight,
    /// The fault [`ClientSpec::losing_visit_started`] plants.
    loses_visit_started: bool,
    /// Its visits by its events alone, by host: [`VisitStatus::Visiting`] after `VisitStarted`,
    /// [`VisitStatus::Refused`] after `VisitRefused`, nothing after `VisitOver`.
    told_visits: BTreeMap<u32, VisitStatus>,
    /// Its visitors by its events alone: in at `VisitorJoined`, out at `VisitorLeft`.
    told_visitors: BTreeSet<u32>,
    /// Whether those two accounts differed from `Client::visits` and `Client::visitors` at the
    /// last sample, so that it is counted once for as long as it lasts.
    visit_events_off: bool,
    /// When it last reported `VisitRefused` or `VisitOver` for a host. Its client may wait
    /// before it asks that host again.
    visit_set_back: BTreeMap<u32, u64>,
    /// The content machine that runs beside `core`, or `None` while the client is offline.
    content: Option<Content>,
    /// What it serves in a block it hosts.
    scene: Option<SceneSpec>,
    /// How often each blob of `scene` has been changed by a reload.
    scene_versions: Vec<u32>,
    /// How often it has reloaded.
    reloads: u32,
    /// The scene its content machine has in force, by the simulator's own account.
    serving: Option<Serving>,
    /// See [`ClientSpec::person_files`].
    person_files: BTreeMap<PersonFile, u32>,
    /// The names of the files of its person: the same in each of its lives.
    files: BTreeMap<PersonFile, BlobRef>,
    /// When the scene it serves last changed: it came online, or it reloaded.
    scene_changed_at: u64,
    /// See [`ClientSpec::uplink_bytes_per_s`].
    uplink_bytes_per_s: u64,
    /// When its uplink has carried every `blob` byte handed to it, in microseconds since the
    /// start: a message of a few bytes takes less than a millisecond.
    uplink_free_at_us: u64,
    /// The peers it has sent `blob` messages since it last told its content machine how much is
    /// queued for them.
    blob_written: BTreeSet<u32>,
    /// The hosts it visits, by its `VisitStarted` and `VisitOver` events alone, whatever fault
    /// is planted.
    visits_now: BTreeSet<u32>,
    /// When its content machine last reported `SceneKnown` for a host, until the scene is
    /// complete, refused or gone.
    scene_known_at: BTreeMap<u32, u64>,
    /// The fault [`ClientSpec::never_hearing_scenes`] plants.
    never_hears_scenes: bool,
    /// The fault [`ClientSpec::hearing_first_scene_only`] plants.
    hears_first_scene_only: bool,
    /// The fault [`ClientSpec::fetching_after_visits`] plants.
    fetches_after_visits: bool,
    /// The fault [`ClientSpec::serving_after_visits`] plants.
    serves_after_visits: bool,
    /// The fault [`ClientSpec::with_rotting_blobs`] plants.
    blobs_rot: bool,
    /// The fault [`ClientSpec::serving_rotten`] plants.
    serves_rotten: Option<Rotten>,
    // Sums over the samples in the window.
    samples: u64,
    introduced_sum: u64,
    joined_sum: u64,
    open_links_sum: u64,
    /// The nodes it was signed in to, summed over the samples in the window.
    nodes_sum: u64,
}

/// The scene a host's content machine has in force.
struct Serving {
    /// The manifest's name.
    manifest: BlobRef,
    /// The blobs the manifest lists.
    blobs: Vec<BlobRef>,
    /// The length of the manifest and of every blob it lists together: what a visitor that
    /// holds nothing must be sent.
    bytes: u64,
    /// How many requests a visitor that holds nothing makes for them: one for each, and one
    /// more for the values of each that is longer than one chunk.
    requests: u64,
    /// How many messages answer those requests: a `Chunk` for every chunk, and a `Hashes` for
    /// each that is longer than one chunk.
    answers: u64,
}

/// The payload [`Action::SendProgram`] hands a client: `len` bytes that begin with `number` as
/// eight little-endian bytes, cut short if `len` is less.
fn program_payload(number: u64, len: u32) -> Vec<u8> {
    let mut payload = number.to_le_bytes().to_vec();
    payload.resize(len as usize, b'.');
    payload
}

/// The bytes of one blob of a generated scene (see [`SceneSpec`]): `len` bytes that depend on
/// the run's seed, the client, the blob's place in the scene and how often it was changed.
fn scene_blob(seed: u64, client: u32, place: u32, version: u32, len: u32) -> Vec<u8> {
    let mut hasher = blake3::Hasher::new_derive_key("mv/sim/scene-blob/v1");
    hasher.update(&seed.to_le_bytes());
    hasher.update(&client.to_le_bytes());
    hasher.update(&place.to_le_bytes());
    hasher.update(&version.to_le_bytes());
    let mut bytes = vec![0u8; len as usize];
    hasher.finalize_xof().fill(&mut bytes);
    bytes
}

/// A file of a client's person: `len` bytes that depend on the run's seed, the client and the kind.
fn person_file(seed: u64, client: u32, kind: PersonFile, len: u32) -> Vec<u8> {
    let mut hasher = blake3::Hasher::new_derive_key("mv/sim/person-file/v1");
    hasher.update(&seed.to_le_bytes());
    hasher.update(&client.to_le_bytes());
    hasher.update(&[kind as u8]);
    let mut bytes = vec![0u8; len as usize];
    hasher.finalize_xof().fill(&mut bytes);
    bytes
}

/// What a client says of its person here: the kind, the name and the length of each of their files.
fn statement(files: &BTreeMap<PersonFile, BlobRef>) -> Vec<u8> {
    files.iter().flat_map(|(kind, file)| [&[*kind as u8][..], &file.hash, &file.len.to_le_bytes()].concat()).collect()
}

/// The files that a [`statement`] names.
fn stated(statement: &[u8]) -> BTreeMap<PersonFile, BlobRef> {
    let read = |entry: &[u8; 37]| {
        let kind = PersonFile::ALL.into_iter().find(|kind| *kind as u8 == entry[0])?;
        let (hash, len) = entry[1..].split_first_chunk::<32>()?;
        Some((kind, BlobRef { hash: *hash, len: u32::from_le_bytes(len.try_into().ok()?) }))
    };
    statement.as_chunks().0.iter().filter_map(read).collect()
}

/// The scene a client serves, as a host would pack it: the manifest, and the bytes of every blob
/// it lists, in its order. See [`SceneSpec`].
fn generate_scene(seed: u64, client: u32, spec: &SceneSpec, versions: &[u32]) -> (Manifest, Vec<Vec<u8>>) {
    let mut names = Vec::new();
    let mut blobs = Vec::new();
    let mut listed = BTreeSet::new();
    for (place, (len, version)) in spec.blob_lens.iter().zip(versions).enumerate() {
        let bytes = scene_blob(seed, client, place as u32, *version, *len);
        let name = BlobRef::of(&bytes).expect("a scene's blobs are of lengths a blob may have");
        // Two equal files are one blob.
        if listed.insert(name.hash) {
            names.push(name);
            blobs.push(bytes);
        }
    }
    (Manifest::numbered(names), blobs)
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
    /// `BlockSeen`: it is shown this client's block, or shown it changed.
    BlockSeen(ClientId),
    /// `PeopleInside`: so many are inside this client's block.
    PeopleInside(ClientId, u16),
    /// `BlockGone`: it is no longer shown this client's block.
    BlockGone(ClientId),
    /// `BlockLive`: its block is live with these bounds.
    BlockLive(BlockBounds),
    /// `BlockRefused`: a claim it made does not stand.
    BlockRefused(BlockBounds, ClaimRefusal),
    /// `BlockSuspended`: no node holds the claim of its live block any more.
    BlockSuspended,
    /// `VisitStarted`: it is a visitor of this client's block.
    VisitStarted(ClientId),
    /// `VisitRefused`: its visit to this client's block was refused.
    VisitRefused(ClientId, VisitRefusal),
    /// `VisitOver`: it is no longer a visitor of this client's block, or has given up a visit
    /// that was refused. It may ask again later while it stays near.
    VisitOver(ClientId),
    /// `VisitorJoined`: this client is a visitor of its block.
    VisitorJoined(ClientId),
    /// `VisitorLeft`: this client is no longer a visitor of its block.
    VisitorLeft(ClientId),
    /// It reloaded its block: its content machine has a changed scene in force.
    Reloaded,
    /// `SceneKnown` of its content machine: it holds the manifest of this host's block.
    SceneKnown(ClientId),
    /// `SceneComplete`: it holds every blob of the scene last known for this host.
    SceneComplete(ClientId),
    /// `SceneRefused`: it refuses the scene this host named.
    SceneRefused(ClientId),
    /// `SceneStalled`: its fetch of this host's scene has got nowhere for too long.
    SceneStalled(ClientId),
    /// `SceneGone`: it has no scene of this host any more.
    SceneGone(ClientId),
    /// `FileReady`: it has this file of this client's person.
    FileReady(ClientId, PersonFile),
    /// `FileMissed`: it could not have this file of this client's person.
    FileMissed(ClientId, PersonFile),
    /// A `Program` message from this client arrived on a joined link and its client passed
    /// nothing up: it did not hold the sender to be the other end of a visit at that moment.
    ProgramDropped(ClientId),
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
    /// Two hosts whose live blocks share ground: since when, and whether already counted.
    block_overlaps: BTreeMap<(u32, u32), (u64, bool)>,
    /// A client and a host whose block it should be shown: since when, and whether it is
    /// counted as not shown.
    blocks_due: BTreeMap<(u32, u32), (u64, bool)>,
    /// A client and a host whose block it is shown but should not be: since when, and whether
    /// already counted.
    block_ghosts: BTreeMap<(u32, u32), (u64, bool)>,
    /// A host whose live block has more visitors than it serves: since when, and whether
    /// already counted.
    over_cap: BTreeMap<u32, (u64, bool)>,
    /// A host and a client that disagree on whether the client visits: since when, and whether
    /// already counted.
    visitor_mismatches: BTreeMap<(u32, u32), (u64, bool)>,
    /// A client and a host whose block it should be visiting: since when, and whether already
    /// counted.
    visits_due: BTreeMap<(u32, u32), (u64, bool)>,
    /// A client and a host whose block it says it visits but should not: since when, and
    /// whether already counted.
    visit_ghosts: BTreeMap<(u32, u32), (u64, bool)>,
    /// A host and a visitor that are not joined: since when, and whether already counted.
    visits_unlinked: BTreeMap<(u32, u32), (u64, bool)>,
    /// A client and a host whose scene it should hold: since when, and whether it is counted as
    /// not holding it.
    scenes_due: BTreeMap<(u32, u32), (u64, bool)>,
    /// For each entry of `scenes_due`: the most visitors the host has listed at any sample
    /// since the entry's time began to count. Its upload was shared by no more than those.
    scene_sharers: BTreeMap<(u32, u32), usize>,
    /// How often a visitor was held to its host's scene at a sample. See
    /// [`Report::scenes_checked`].
    scenes_checked: u64,
    /// A client and a peer whose pose it holds is older than the peer's uplink explains,
    /// already counted.
    poses_starved: BTreeSet<(u32, u32)>,
    /// A client and a node of a district near it, in a world with areas: since when, and whether already
    /// counted as not signed in there.
    presence_due: BTreeMap<(u32, u16), (u64, bool)>,
    scene_fetch: Histogram,
    report: TruthReport,
    staleness: [Histogram; 5],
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
    /// What [`Sim::publish_list`] last made the world's list of nodes.
    list: Option<Vec<u16>>,
    /// The world's areas. See [`Sim::set_areas`].
    areas: Vec<AreaSpec>,
    /// Connections clients made because they came to want a node, and closed because they had stopped
    /// wanting it, in the window.
    node_changes: (u64, u64),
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
    /// Whether the world has run at all. See [`Sim::add_node`].
    started: bool,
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
            list: None,
            areas: Vec::new(),
            node_changes: (0, 0),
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
            started: false,
        }
    }

    // -----------------------------------------------------------------------------------------
    // Building a scenario
    // -----------------------------------------------------------------------------------------

    /// Starts a node.
    ///
    /// Until [`Sim::publish_list`] says otherwise, the world's list of nodes is every node of the
    /// simulation. Each node reads it when it starts, and each client when it comes online
    /// (`Client::set_world`), and keeps it until a scenario has it take the list as it stands by then
    /// ([`Action::NodeTakesList`], [`Action::TakeList`]): it decides which two nodes arbitrate a cell, and
    /// which nodes a client connects to. Add all the nodes before the world first runs for everybody to
    /// have the same list. One that is added later is unknown to the nodes already running and the
    /// clients already online until they take the list or are started again, as when the list of a real
    /// world changes.
    pub fn add_node(&mut self) -> NodeHandle {
        let index = self.nodes.len() as u16;
        let mut name = [0u8; 32];
        name[..8].copy_from_slice(b"sim-node");
        name[8..10].copy_from_slice(&index.to_le_bytes());
        let id = NodeId(Bytes32(name));
        let seed = self.rng.bytes32();
        self.nodes.push(SimNode {
            id,
            seed,
            list: KnownList::default(),
            newest: NODE_VERSION,
            core: None,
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
            announces_rx: 0,
            tile_requests: 0,
            tiles_unchanged: 0,
            tile_bytes: 0,
            file_requests: 0,
            file_bytes: 0,
            cpu: Duration::ZERO,
            sessions_sum: 0,
            samples: 0,
        });
        if self.started {
            self.make_node(index, seed);
        } else {
            self.remake_nodes();
        }
        NodeHandle(index)
    }

    /// Makes `nodes` the world's list of nodes from now on, in place of every node of the
    /// simulation. Whoever runs already keeps the list it has until it takes this one
    /// ([`Action::NodeTakesList`], [`Action::TakeList`]) or is started again.
    pub fn publish_list(&mut self, nodes: &[NodeHandle]) {
        self.list = Some(nodes.iter().map(|node| node.0).collect());
        if !self.started {
            self.remake_nodes();
        }
    }

    /// Gives the world these areas from now on, in place of those it had (none at first), with the list of
    /// nodes as it then stands ([`Sim::publish_list`]): see `mv_proto::World`. Whoever runs already keeps the
    /// world it has until it takes this one ([`Action::NodeTakesList`], [`Action::TakeList`]) or is started
    /// again.
    ///
    /// In a world with areas a client connects to the nodes its client wants (`Client::wanted_nodes`), and
    /// closes the connection to one it has not wanted for [`KEEP_UNWANTED_MS`], unless it was told which
    /// nodes to connect to ([`ClientSpec::on_nodes`]). It is held to being signed in to the nodes of every
    /// district near it ([`TruthReport::nodes_missed`]).
    ///
    /// Panics if the areas break a rule of `mv_proto::World::new`, or name a node not on the list.
    pub fn set_areas(&mut self, areas: &[AreaSpec]) {
        self.areas = areas.to_vec();
        let _ = self.world();
        if !self.started {
            self.remake_nodes();
        }
    }

    /// The world as it now stands: its list of nodes and its areas.
    pub fn current_world(&self) -> World {
        self.world()
    }

    /// From now on the node refuses a connection that offers a version above this one, with
    /// `RejectReason::UnsupportedVersion`, as a node does that was built before that version.
    /// The refusal is the simulator's. The real client retries with older versions down to
    /// NODE_VERSION_OLDEST. The node core handles every accepted session.
    pub fn set_node_version(&mut self, node: NodeHandle, newest: u16) {
        self.nodes[node.0 as usize].newest = newest;
    }

    /// Starts every node afresh with the list as it now stands. Nothing has happened to any of
    /// them before the world first runs.
    fn remake_nodes(&mut self) {
        for n in 0..self.nodes.len() as u16 {
            self.make_node(n, self.nodes[n as usize].seed);
        }
    }

    fn make_node(&mut self, n: u16, seed: [u8; 32]) {
        let (now, world) = (self.now, self.world());
        let node = &mut self.nodes[n as usize];
        let config = NodeConfig { id: node.id, world: world.clone(), ..self.cfg.node.clone() };
        node.list = KnownList::new(world, now);
        node.core = Some(Node::new(config, seed));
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

        let connects_to: Option<Vec<u16>> = spec.nodes.map(|nodes| nodes.iter().map(|node| node.0).collect());
        let known = |node: &u16| usize::from(*node) < self.nodes.len();
        assert!(connects_to.iter().flatten().all(known), "a client names a node that was not added");
        let seed = self.cfg.seed;

        let join_at = spec.join_at_ms.unwrap_or(self.now).max(self.now);
        let standing = Pose {
            position: spec.position,
            velocity: [0.0; 3],
            head: Transform::at(spec.position),
            left_hand: None,
            right_hand: None,
        };
        self.clients.push(SimClient {
            connects_to,
            skyline: spec.skyline,
            facade: spec.facade.clone(),
            exterior: spec.exterior.clone(),
            approach: spec.approach,
            drawings_received: 0,
            far_m: spec.far_m,
            far: BTreeMap::new(),
            avatar: None,
            avatars: BTreeSet::new(),
            fetching: BTreeMap::new(),
            keeps_first_nodes: spec.keeps_first_nodes,
            list: KnownList::default(),
            person,
            device,
            key,
            identity: identity.id(),
            core: None,
            epoch: 0,
            position: spec.position,
            velocity: [0.0; 3],
            stood_in: standing,
            previews: BTreeMap::new(),
            moved_at: 0,
            rested_at: None,
            movement: spec.movement,
            target: spec.position,
            towards_b: false,
            rests_until: 0,
            aside: false,
            tracked_hands: spec.tracked_hands,
            next_jump_at: 0,
            rng: Rng::new(seed, 1000 + u64::from(index)),
            slots: Vec::new(),
            links: BTreeMap::new(),
            wake_at: None,
            spin: (0, 0),
            counters: ClientCounters::default(),
            online_since: None,
            offline_since: None,
            online_ms: 0,
            stable_since: 0,
            placed_at: 0,
            wants: spec.hosting,
            max_visitors: spec.max_visitors,
            hosting_changed_at: 0,
            left_cleanly: false,
            left_behind_until: 0,
            never_visits: spec.never_visits,
            sees: spec.sees,
            sight: Sight::Street,
            loses_visit_started: spec.loses_visit_started,
            told_visits: BTreeMap::new(),
            told_visitors: BTreeSet::new(),
            visit_events_off: false,
            visit_set_back: BTreeMap::new(),
            content: None,
            scene_versions: spec.scene.as_ref().map_or_else(Vec::new, |scene| vec![0; scene.blob_lens.len()]),
            scene: spec.scene,
            reloads: 0,
            serving: None,
            person_files: spec.person_files,
            files: BTreeMap::new(),
            scene_changed_at: 0,
            uplink_bytes_per_s: u64::from(spec.uplink_bytes_per_s).max(1),
            uplink_free_at_us: 0,
            blob_written: BTreeSet::new(),
            visits_now: BTreeSet::new(),
            scene_known_at: BTreeMap::new(),
            never_hears_scenes: spec.never_hears_scenes,
            hears_first_scene_only: spec.hears_first_scene_only,
            fetches_after_visits: spec.fetches_after_visits,
            serves_after_visits: spec.serves_after_visits,
            blobs_rot: spec.blobs_rot,
            serves_rotten: spec.serves_rotten,
            samples: 0,
            introduced_sum: 0,
            joined_sum: 0,
            open_links_sum: 0,
            nodes_sum: 0,
        });
        self.push(join_at, Ev::Action(Action::Join(ClientId(index))));
        ClientId(index)
    }

    /// Does `action` at `at_ms` (milliseconds since the start), or now if that is in the past.
    pub fn schedule(&mut self, at_ms: u64, action: Action) {
        self.push(at_ms.max(self.now), Ev::Action(action));
    }

    /// Ends [`SimConfig::churn`] from now on: nobody leaves at random any more, and whoever is
    /// away still comes back when it was going to. A scenario calls this to let a churning world
    /// come to rest, so that what the nodes hold can be compared with what the clients say.
    pub fn stop_churn(&mut self) {
        self.cfg.churn = None;
    }

    // -----------------------------------------------------------------------------------------
    // Running
    // -----------------------------------------------------------------------------------------

    /// Runs every event up to and including `until_ms` (milliseconds since the start), then sets
    /// the clock there.
    pub fn run_until(&mut self, until_ms: u64) {
        let started = Instant::now();
        self.started = true;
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
    ///
    /// A violation that is counted once for as long as it lasts, and still lasts, is counted
    /// again in the new window: a window's report says what was wrong in it, whenever it began.
    pub fn reset_measurements(&mut self) {
        let now = self.now;
        self.measure_from = now;
        self.anomalies = Anomalies::default();
        self.truth.report = TruthReport::default();
        self.truth.staleness = Default::default();
        self.truth.join_latency = Histogram::default();
        self.truth.scene_fetch = Histogram::default();
        self.truth.scenes_checked = 0;
        self.truth.max_receive = 0;
        self.truth.max_send = 0;
        self.truth.max_joined = 0;
        self.truth.examples.clear();
        // What was already counted before the window may be counted again in it: whatever is
        // still wrong is wrong in the window too.
        let truth = &mut self.truth;
        let pairs = [
            &mut truth.near,
            &mut truth.far,
            &mut truth.block_overlaps,
            &mut truth.blocks_due,
            &mut truth.block_ghosts,
            &mut truth.visitor_mismatches,
            &mut truth.visits_due,
            &mut truth.visit_ghosts,
            &mut truth.visits_unlinked,
            &mut truth.scenes_due,
        ];
        truth.presence_due.values_mut().for_each(|counted| counted.1 = false);
        for counted in pairs.into_iter().flat_map(|pairs| pairs.values_mut()).chain(truth.over_cap.values_mut()) {
            counted.1 = false;
        }
        truth.ghosts.clear();
        truth.poses_starved.clear();
        for client in &mut self.clients {
            client.visit_events_off = false;
            client.counters = ClientCounters::default();
            client.online_ms = 0;
            client.online_since = client.online_since.map(|_| now);
            client.samples = 0;
            client.introduced_sum = 0;
            client.joined_sum = 0;
            client.open_links_sum = 0;
            client.nodes_sum = 0;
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
            node.announces_rx = 0;
            node.tile_requests = 0;
            node.tiles_unchanged = 0;
            node.tile_bytes = 0;
            node.cpu = Duration::ZERO;
            node.sessions_sum = 0;
            node.samples = 0;
        }
        self.node_changes = (0, 0);
    }

    // -----------------------------------------------------------------------------------------
    // Looking
    // -----------------------------------------------------------------------------------------

    /// The nodes that arbitrate `district` by the world's list as it now stands: the first, and the
    /// second if the list has more than one.
    pub fn arbiters(&self, district: District) -> Vec<NodeHandle> {
        let Some(nodes) = self.world().district_nodes(district) else { return Vec::new() };
        [Some(nodes.first), nodes.second].into_iter().flatten().filter_map(|id| self.node_named(id)).collect()
    }

    fn node_named(&self, id: NodeId) -> Option<NodeHandle> {
        self.nodes.iter().position(|node| node.id == id).map(|index| NodeHandle(index as u16))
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

    /// How often a node was asked for a file over HTTP since it was added, and the bytes of the files it sent.
    pub fn file_traffic(&self, node: NodeHandle) -> (u64, u64) {
        let node = &self.nodes[node.0 as usize];
        (node.file_requests, node.file_bytes)
    }

    /// The nodes that hold the avatar file with this name ([`World::avatar_nodes`]), the first first, by the list as it
    /// now stands.
    pub fn avatar_nodes(&self, hash: &[u8; 32]) -> Vec<NodeHandle> {
        self.world().avatar_nodes(hash).into_iter().filter_map(|id| self.node_named(id)).collect()
    }

    /// The true distance between two clients in metres.
    pub fn distance(&self, a: ClientId, b: ClientId) -> f32 {
        mv_proto::distance(self.clients[a.0 as usize].position, self.clients[b.0 as usize].position)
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
        let mut rates: [Vec<f64>; 15] = Default::default();
        let mut links = LinkCounts { blocked_pairs: self.blocked_seen.len() as u64, ..LinkCounts::default() };
        let (mut introduced, mut joined, mut open_links) = (Vec::new(), Vec::new(), Vec::new());
        let mut nodes_per_client = Vec::new();
        for client in &self.clients {
            let counters = &client.counters;
            links.open_attempts += counters.open_attempts;
            links.retries += counters.retries;
            links.connect_failures += counters.connect_failures;
            links.drops += counters.drops;
            links.joined += counters.joined;
            links.left += counters.left;
            let online_ms = client.online_ms + client.online_since.map_or(0, |since| now.saturating_sub(since));
            if online_ms > 0 {
                let per_second = |count: u64| count as f64 / seconds(online_ms);
                let sent = counters.node_tx_bytes
                    + counters.reliable_tx_bytes
                    + counters.datagram_tx_bytes
                    + counters.blob_tx_bytes;
                let received = counters.node_rx_bytes
                    + counters.reliable_rx_bytes
                    + counters.datagram_rx_bytes
                    + counters.blob_rx_bytes;
                let values = [
                    counters.node_tx_bytes,
                    counters.node_rx_bytes,
                    counters.reliable_tx_bytes,
                    counters.reliable_rx_bytes,
                    counters.datagram_tx_bytes,
                    counters.datagram_rx_bytes,
                    counters.blob_tx_bytes,
                    counters.blob_rx_bytes,
                    sent,
                    received,
                    counters.datagrams_tx,
                    counters.datagrams_rx,
                    counters.http_tx_bytes,
                    counters.http_rx_bytes,
                    counters.tile_fetches,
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
                nodes_per_client.push(mean(client.nodes_sum));
            }
        }
        let [
            node_tx,
            node_rx,
            reliable_tx,
            reliable_rx,
            datagram_tx,
            datagram_rx,
            blob_tx,
            blob_rx,
            total_tx,
            total_rx,
            datagrams_tx,
            datagrams_rx,
            http_tx,
            http_rx,
            tile_fetches,
        ] = rates.map(Summary::of);

        let nodes = self
            .nodes
            .iter()
            .enumerate()
            .map(|(index, node)| {
                let stats = node.core.as_ref().map(Node::stats).unwrap_or_default();
                let (mut per_rx, mut per_tx) = (Vec::new(), Vec::new());
                for client in &self.clients {
                    for slot in client.slots.iter().filter(|slot| slot.node as usize == index) {
                        let connected_ms =
                            slot.connected_ms + slot.connected_since.map_or(0, |since| now.saturating_sub(since));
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
                    sessions_mean: if node.samples == 0 { 0.0 } else { node.sessions_sum as f64 / node.samples as f64 },
                    placed: stats.placed,
                    rx_bps: rate(node.rx_bytes),
                    tx_bps: rate(node.tx_bytes),
                    per_client_rx_bps: Summary::of(per_rx),
                    per_client_tx_bps: Summary::of(per_tx),
                    messages_rx: node.messages_rx,
                    messages_tx: node.messages_tx,
                    peers_messages: node.peers_messages,
                    signals_passed: node.signals_passed,
                    announces_rx: node.announces_rx,
                    tile_requests: node.tile_requests,
                    tiles_unchanged: node.tiles_unchanged,
                    tile_bytes: node.tile_bytes,
                    cpu_ms: CpuMs(node.cpu.as_secs_f64() * 1000.0),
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
                peer_blob_tx: blob_tx,
                peer_blob_rx: blob_rx,
                datagrams_tx,
                datagrams_rx,
                total_tx,
                total_rx,
                http_tx,
                http_rx,
                tile_fetches,
            },
            nodes,
            node_connections: NodeConnections {
                per_client: Summary::of(nodes_per_client),
                connects: self.node_changes.0,
                closes: self.node_changes.1,
            },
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
                still: self.truth.staleness[4].summary(),
            },
            scene_fetch_ms: self.truth.scene_fetch.summary(),
            truth,
            scenes_checked: self.truth.scenes_checked,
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

    /// Records something a client reported about another client, if that one is known.
    fn record_about(&mut self, client: u32, other: Option<u32>, what: impl FnOnce(ClientId) -> What) {
        if let Some(other) = other {
            self.record(client, what(ClientId(other)));
        }
    }

    /// Records what came of a file of `peer`'s person that `client` wanted.
    fn record_file(&mut self, client: u32, peer: &PeerKey, file: &BlobRef, what: fn(ClientId, PersonFile) -> What) {
        let Some(other) = self.index_of(peer) else { return };
        let kind = self.clients[other as usize].files.iter().find(|(_, own)| *own == file).map(|(kind, _)| *kind);
        if let Some(kind) = kind {
            self.record_about(client, Some(other), |other| what(other, kind));
        }
    }

    fn example(&mut self, text: String) {
        if self.truth.examples.len() < MAX_EXAMPLES {
            self.truth.examples.push(format!("{:.3} s: {text}", self.now as f64 / 1000.0));
        }
    }

    /// Counts a visit or visitor event that does not add up, with what was wrong.
    fn unbalanced_visit(&mut self, text: String) {
        self.truth.report.unbalanced_visit_events += 1;
        self.example(text);
    }

    fn index_of(&self, key: &PeerKey) -> Option<u32> {
        self.key_index.get(key).copied()
    }

    /// The world's list of nodes as it now stands, with its areas. See [`Sim::add_node`] and
    /// [`Sim::set_areas`].
    fn world(&self) -> World {
        let nodes: Vec<NodeId> = match &self.list {
            Some(list) => list.iter().map(|&n| self.nodes[n as usize].id).collect(),
            None => self.nodes.iter().map(|node| node.id).collect(),
        };
        if self.areas.is_empty() {
            return World::plain(nodes);
        }
        let areas = self
            .areas
            .iter()
            .map(|area| mv_proto::Area {
                name: area.name.clone(),
                first: area.first,
                last: area.last,
                nodes: area.nodes.iter().map(|node| self.nodes[node.0 as usize].id).collect(),
                rules: area.rules,
            })
            .collect();
        World::new(nodes, areas).unwrap_or_else(|error| panic!("the scenario's world is not allowed: {error}"))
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
                let (now, id) = (self.now, self.nodes[node as usize].id);
                let state = &mut self.clients[client as usize];
                let due = |slot: &mut Slot| {
                    slot.node == node
                        && slot.retry_at.take_if(|at| *at == now).is_some()
                        && slot.unwanted_since.is_none()
                };
                // A node that was taken off the list while the client waited is not tried again, and one
                // that its client stopped wanting meanwhile is tried when it is wanted again.
                if state.epoch == epoch
                    && state.core.is_some()
                    && state.slots.iter_mut().any(due)
                    && state.list.lists(id)
                {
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
            Ev::BlobRx { to, to_link, from, from_link, bytes } => {
                self.blob_rx(to, to_link, from, from_link, &bytes);
                P_PEER_BLOB
            }
            Ev::BlobAcked { to, to_link, from, len } => {
                self.blob_acked(to, to_link, from, len);
                P_PEER_BLOB
            }
            Ev::LinkClosed { to, to_link, from } => {
                self.link_closed(to, to_link, from);
                P_OTHER
            }
            Ev::Churn { client, epoch } => {
                self.churn(client, epoch);
                P_OTHER
            }
            Ev::TileAtNode { client, epoch, node, tile, etag } => {
                self.tile_at_node(client, epoch, node, tile, etag);
                P_NODE_HTTP
            }
            Ev::TileAtClient { client, epoch, node, tile, answer } => {
                self.tile_at_client(client, epoch, node, tile, answer);
                P_CLIENT_HTTP
            }
            Ev::FileAtNode { client, epoch, node, fetch, path } => {
                self.file_at_node(client, epoch, node, fetch, &path);
                P_NODE_HTTP
            }
            Ev::FileAtClient { client, epoch, fetch, status, body } => {
                self.file_at_client(client, epoch, fetch, status, &body);
                P_CLIENT_HTTP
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
                state.placed_at = self.now;
            }
            Action::SetMovement(client, movement) => {
                let state = &mut self.clients[client.0 as usize];
                state.movement = movement;
                state.towards_b = false;
                state.target = state.position;
                state.next_jump_at = self.now;
            }
            Action::Claim(client, bounds) => {
                let unix = self.unix();
                let state = &mut self.clients[client.0 as usize];
                state.wants = Some(bounds);
                state.hosting_changed_at = self.now;
                let max_visitors = state.max_visitors;
                if let Some(core) = state.core.as_mut() {
                    core.claim(bounds, max_visitors, unix);
                }
                self.pump_client(client.0, None);
            }
            Action::Release(client) => {
                let unix = self.unix();
                let state = &mut self.clients[client.0 as usize];
                state.wants = None;
                state.hosting_changed_at = self.now;
                if let Some(core) = state.core.as_mut() {
                    core.release(unix);
                }
                self.pump_client(client.0, None);
            }
            Action::SetAvatar(client, file) => {
                let unix = self.unix();
                let state = &mut self.clients[client.0 as usize];
                if let Some(core) = state.core.as_mut() {
                    core.set_avatar(file.clone(), unix);
                }
                state.avatar = file;
                self.pump_client(client.0, None);
            }
            Action::WantAvatar(client, file) => {
                let unix = self.unix();
                if let Some(core) = self.clients[client.0 as usize].core.as_mut() {
                    core.want_avatar(file, unix);
                }
                self.pump_client(client.0, None);
            }
            Action::KillNode(node) => self.stop_node(node.0, true),
            Action::VanishNode(node) => self.stop_node(node.0, false),
            Action::StartNode(node) => self.start_node(node.0),
            Action::TakeList(client) => self.take_list(client.0),
            Action::NodeTakesList(node) => self.node_takes_list(node.0),
            Action::Reload(client) => {
                let state = &mut self.clients[client.0 as usize];
                if state.scene_versions.is_empty() {
                    return;
                }
                let changed = state.reloads as usize % state.scene_versions.len();
                state.scene_versions[changed] += 1;
                state.reloads += 1;
                if state.core.is_some() {
                    self.put_scene_in_force(client.0);
                    self.record(client.0, What::Reloaded);
                    self.pump_client(client.0, None);
                }
            }
            Action::SendProgram { from, to, len } => {
                let unix = self.unix();
                let peer = self.clients[to.0 as usize].key;
                let client = &mut self.clients[from.0 as usize];
                let Some(core) = client.core.as_mut() else { return };
                let state = client.links.entry(to.0).or_default();
                let counters = &mut client.counters;
                match core.send_program(peer, program_payload(state.program_next, len), unix) {
                    ProgramSend::Queued => {
                        state.program_next += 1;
                        counters.programs_taken += 1;
                    }
                    ProgramSend::NotLinked => counters.programs_not_linked += 1,
                    ProgramSend::TooLong => counters.programs_too_long += 1,
                    ProgramSend::Full => counters.programs_full += 1,
                }
                self.pump_client(from.0, None);
            }
            Action::SetSection { from, to, len } => {
                let unix = self.unix();
                let to: Vec<PeerKey> = to.iter().map(|to| self.clients[to.0 as usize].key).collect();
                let Some(core) = self.clients[from.0 as usize].core.as_mut() else { return };
                core.set_section(vec![from.0 as u8; len as usize], &to, false, unix);
                self.pump_client(from.0, None);
            }
            Action::BreakLink(a, b) => {
                self.transport_reports_closed(a.0, b.0);
                self.transport_reports_closed(b.0, a.0);
            }
            Action::ForgeProgram { from, to, count, len } => {
                let peer = self.clients[to.0 as usize].key;
                for _ in 0..count {
                    let state = self.clients[from.0 as usize].links.entry(to.0).or_default();
                    let payload = program_payload(state.program_next, len);
                    state.program_next += 1;
                    let bytes = PeerReliable::Program { payload }.encode();
                    self.transport_send(from.0, peer, true, bytes, PeerReliable::MAX_LEN);
                }
            }
            Action::ForgePoses { from, to, count } => {
                let peer = self.clients[to.0 as usize].key;
                let time_ms = self.unix();
                for _ in 0..count {
                    let client = &mut self.clients[from.0 as usize];
                    let pose = client.pose();
                    let state = client.links.entry(to.0).or_default();
                    state.pose_sequence = state.pose_sequence.wrapping_add(1);
                    let (sequence, program) = (state.pose_sequence, vec![0xff; MAX_SECTION_LEN]);
                    let message = PeerDatagram::PoseWith { sequence, time_ms, interval_ms: 125, pose, program };
                    self.transport_send(from.0, peer, false, message.encode(), PeerDatagram::MAX_LEN);
                }
            }
        }
    }

    /// Gives a host's content machine the scene it serves as it now stands, as a host does after
    /// packing its program: the manifest, and the blobs the machine does not hold from the scene
    /// before.
    fn put_scene_in_force(&mut self, c: u32) {
        let now = self.now;
        let unix = self.unix();
        let seed = self.cfg.seed;
        let client = &mut self.clients[c as usize];
        let (Some(spec), Some(content)) = (&client.scene, client.content.as_mut()) else { return };
        let (manifest, mut blobs) = generate_scene(seed, c, spec, &client.scene_versions);
        let mut listed = manifest.blobs.iter();
        blobs.retain(|_| listed.next().is_some_and(|blob| !content.has_blob(blob)));
        let name = content.set_scene(&manifest, blobs, unix).expect("a generated scene is one a host may serve");
        let bytes = u64::from(name.len) + manifest.blobs_len();
        let (mut requests, mut answers) = (0, 0);
        for blob in [name].iter().chain(&manifest.blobs) {
            let values = u64::from(blob.chunk_count() > 1);
            requests += 1 + values;
            answers += u64::from(blob.chunk_count()) + values;
        }
        client.serving = Some(Serving { manifest: name, blobs: manifest.blobs, bytes, requests, answers });
        client.scene_changed_at = now;
        self.note(b'o', u64::from(c), 0, &name.hash);
    }

    /// Brings an offline client online with a fresh state machine.
    fn join(&mut self, c: u32) {
        let now = self.now;
        let unix = self.unix();
        let key_seed = self.cfg.key_seed;
        let config = self.cfg.client;
        let step = u64::from(self.cfg.step_ms.max(1));
        if self.clients[c as usize].core.is_some() {
            return;
        }
        let world = self.world();
        self.lay_out_slots(c, &world);
        let client = &mut self.clients[c as usize];
        let started = Instant::now();
        let identity = device_identity(key_seed, client.person, client.device);
        self.keys_wall += started.elapsed();
        // The planted fault: a client that may visit nothing asks for nothing.
        let config = if client.never_visits { ClientConfig { max_visits: 0, ..config } } else { config };
        let mut core = Client::new(config, identity);
        // The client drops a block listed by a node that does not arbitrate its cell by this list.
        core.set_world(world.clone());
        client.list = KnownList::new(world, now);
        if let Some(cells) = client.skyline {
            core.watch_skyline(cells);
        }
        if let Some(parts) = &client.facade {
            core.set_exterior(parts.clone(), client.exterior.clone());
        }
        core.watch_blocks(client.far_m);
        core.set_avatar(client.avatar.clone(), unix);
        client.fetching.clear();
        // In a world with areas which nodes it wants depends on where it stands, which a page tells its
        // client before it connects.
        let follows = client.follows_wanted();
        if follows {
            core.set_pose(client.pose(), unix);
        }
        client.sight = if client.sees == Sees::OwnBlock { Sight::OwnBlock } else { Sight::Street };
        core.set_sight(client.sight, unix);
        // A host claims as soon as it is up; the client sends the claim when it has signed in.
        if let Some(bounds) = client.wants {
            core.claim(bounds, client.max_visitors, unix);
        }
        client.hosting_changed_at = now;
        client.core = Some(core);
        let mut content = Content::new(self.cfg.content);
        for (kind, len) in &client.person_files {
            let file = content.set_file(*kind, Some(person_file(self.cfg.seed, c, *kind, *len)), unix);
            client.files.insert(*kind, file.expect("a person's file is of a length it may have"));
        }
        client.content = Some(content);
        if let Some(core) = client.core.as_mut().filter(|_| !client.files.is_empty()) {
            core.set_about(statement(&client.files), unix);
        }
        client.epoch += 1;
        client.online_since = Some(now.max(self.measure_from));
        client.offline_since = None;
        client.stable_since = now;
        client.placed_at = now;
        client.moved_at = now;
        client.rested_at = None;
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
            slot.retry_at = None;
            slot.unwanted_since = None;
            slot.planned = false;
            slot.closed_unwanted = false;
        }
        self.record(c, What::Online);
        self.note(b'J', u64::from(c), 0, &[]);
        // A host packs its program as it starts.
        self.put_scene_in_force(c);
        if follows {
            self.follow_wanted(c, true);
        } else {
            for node in nodes {
                self.connect(c, node);
            }
        }
        self.pump_client(c, None);
        self.push(now + phase, Ev::Step { client: c, epoch });
        if let Some(churn) = self.cfg.churn
            && churn.leave_rate_per_s > 0.0
        {
            let stay_ms = self.rng_churn.exponential(1000.0 / churn.leave_rate_per_s);
            self.push(now + stay_ms as u64 + 1, Ev::Churn { client: c, epoch });
        }
    }

    /// Gives a client that is coming online a place for each node it connects to: those it was told
    /// to, or else all on the list it comes with. It keeps the place of one it had before.
    fn lay_out_slots(&mut self, c: u32, world: &World) {
        let nodes = match &self.clients[c as usize].connects_to {
            Some(nodes) => nodes.clone(),
            None => world.nodes().iter().filter_map(|id| self.node_named(*id)).map(|node| node.0).collect(),
        };
        let mut held = std::mem::take(&mut self.clients[c as usize].slots);
        let slot = |node: u16| match held.iter().position(|slot| slot.node == node) {
            Some(index) => held.swap_remove(index),
            None => self.new_slot(c, node),
        };
        let slots = nodes.into_iter().map(slot).collect();
        let client = &mut self.clients[c as usize];
        client.slots = slots;
        if let Some(since) = client.offline_since.filter(|_| !held.is_empty() && !client.left_cleanly) {
            let session = u64::from(self.cfg.node.session.session_ttl_ms) + u64::from(self.cfg.node.flush_interval_ms);
            client.left_behind_until = since + session;
        }
    }

    /// A place for a node that client `c` has not been connected to.
    fn new_slot(&self, c: u32, node: u16) -> Slot {
        let (low, high) = self.cfg.node_link.latency_ms;
        let mut input = [0u8; 14];
        input[..8].copy_from_slice(&self.cfg.seed.to_le_bytes());
        input[8..12].copy_from_slice(&c.to_le_bytes());
        input[12..].copy_from_slice(&node.to_le_bytes());
        let hash = blake3::hash(&input);
        let pick = u64::from_le_bytes(hash.as_bytes()[..8].try_into().expect("eight bytes"));
        Slot {
            node,
            conn: None,
            latency: low + (pick % u64::from(high.saturating_sub(low) + 1)) as u32,
            ready_since: None,
            failures: 0,
            retry_at: None,
            lost: None,
            announced_at: None,
            tx_bytes: 0,
            rx_bytes: 0,
            connected_ms: 0,
            connected_since: None,
            unwanted_since: None,
            planned: false,
            closed_unwanted: false,
        }
    }

    /// In a world with areas, connects client `c` to each node its client wants that it is not connected to,
    /// and closes the connection to each that it has not wanted for [`KEEP_UNWANTED_MS`], as a real driver
    /// does. A client told which nodes to connect to, or in a world with no areas, is left as it is.
    /// `joining`: the client is coming online, and what it connects to now is no change.
    fn follow_wanted(&mut self, c: u32, joining: bool) {
        let (now, unix) = (self.now, self.unix());
        let client = &self.clients[c as usize];
        let Some(core) = client.core.as_ref().filter(|_| client.follows_wanted()) else { return };
        if client.keeps_first_nodes && !joining {
            return;
        }
        let wanted = core.wanted_nodes();
        let (mut connect, mut close) = (Vec::new(), Vec::new());
        let client = &mut self.clients[c as usize];
        for slot in &mut client.slots {
            let id = self.nodes[slot.node as usize].id;
            if wanted.contains(&id) {
                slot.unwanted_since = None;
                // A node that said the device is signed in elsewhere, or refused it, is not asked again.
                let refused =
                    matches!(slot.lost, Some(NodeLostReason::Bye(ByeReason::Replaced) | NodeLostReason::Rejected(_)));
                if slot.conn.is_none() && slot.retry_at.is_none() && !refused && client.list.lists(id) {
                    connect.push(slot.node);
                }
            } else {
                let since = *slot.unwanted_since.get_or_insert(now);
                if slot.conn.is_some() && now >= since + KEEP_UNWANTED_MS {
                    close.push(slot.node);
                }
            }
        }
        for node in connect {
            self.connect(c, node);
            if !joining {
                self.node_changes.0 += 1;
                let slot = self.clients[c as usize].slots.iter_mut().find(|slot| slot.node == node);
                slot.expect("connected above").planned = true;
            }
        }
        if close.is_empty() {
            return;
        }
        for node in close {
            self.node_changes.1 += 1;
            let slot = self.clients[c as usize].slots.iter_mut().find(|slot| slot.node == node);
            let slot = slot.expect("a slot of the client");
            let was_open = slot.connected_since.is_some();
            slot.closed_unwanted = was_open;
            self.client_drop_conn(c, node, true, false);
            self.note(b'U', u64::from(c), u64::from(node), &[]);
            if was_open && let Some(core) = self.clients[c as usize].core.as_mut() {
                core.node_disconnected(NodeSlot(node), unix);
                self.sync_introduced(c);
            }
        }
        self.pump_client(c, None);
    }

    /// A client that is online takes the world's list as it now stands. It connects to the nodes that are
    /// new on it and leaves its connection to one that is not on it any more alone.
    fn take_list(&mut self, c: u32) {
        let (now, world) = (self.now, self.world());
        let client = &mut self.clients[c as usize];
        let Some(core) = client.core.as_mut().filter(|_| client.list.world != world) else { return };
        core.set_world(world.clone());
        client.list.take(world, now);
        if client.connects_to.is_none() {
            let on_it: Vec<u16> =
                self.world().nodes().iter().filter_map(|id| self.node_named(*id)).map(|node| node.0).collect();
            for node in on_it {
                if !self.clients[c as usize].slots.iter().any(|slot| slot.node == node) {
                    let slot = self.new_slot(c, node);
                    self.clients[c as usize].slots.push(slot);
                }
            }
        }
        self.note(b'W', u64::from(c), 0, &[]);
        if self.clients[c as usize].follows_wanted() {
            self.follow_wanted(c, false);
        } else {
            let idle = |slot: &&Slot| slot.conn.is_none() && slot.retry_at.is_none();
            let idle: Vec<u16> = self.clients[c as usize].slots.iter().filter(idle).map(|slot| slot.node).collect();
            for node in idle {
                if self.clients[c as usize].list.lists(self.nodes[node as usize].id) {
                    self.connect(c, node);
                }
            }
        }
        self.sync_introduced(c);
        self.pump_client(c, None);
    }

    /// The same for a node that is up.
    fn node_takes_list(&mut self, n: u16) {
        let (now, world) = (self.now, self.world());
        let node = &mut self.nodes[n as usize];
        let Some(core) = node.core.as_mut().filter(|_| node.list.world != world) else { return };
        core.set_world(world.clone());
        node.list.take(world, now);
        self.note(b'w', u64::from(n), 0, &[]);
        self.pump_node(n);
    }

    /// A client leaves cleanly: it says so, then drops its connections.
    fn leave(&mut self, c: u32) {
        let unix = self.unix();
        let Some(core) = self.clients[c as usize].core.as_mut() else { return };
        core.leave(unix);
        self.sync_introduced(c);
        self.pump_client(c, None);
        let client = &self.clients[c as usize];
        let visits_open = !client.told_visits.is_empty() || !client.told_visitors.is_empty();
        if client.links.values().any(|state| state.joined_at.is_some()) {
            self.truth.report.unbalanced_events += 1;
            self.example(format!("client {c} left without a PeerLeft for every joined peer"));
        }
        if visits_open {
            self.unbalanced_visit(format!(
                "client {c} left without a VisitOver for every visit and a VisitorLeft for every visitor"
            ));
        }
        let nodes: Vec<u16> = self.clients[c as usize].slots.iter().map(|slot| slot.node).collect();
        for node in nodes {
            self.client_drop_conn(c, node, true, false);
        }
        self.go_offline(c, true);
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
        self.go_offline(c, false);
    }

    /// Drops everything the simulator holds for a client's current life, and remembers whether
    /// it left `cleanly` or vanished. Peers whose links were still open find out when their
    /// transport gives the link up.
    fn go_offline(&mut self, c: u32, cleanly: bool) {
        let now = self.now;
        let dead_after = u64::from(self.cfg.peer_link.dead_after_ms);
        let measure_from = self.measure_from;
        let client = &mut self.clients[c as usize];
        client.core = None;
        client.previews.clear();
        client.far.clear();
        client.content = None;
        client.serving = None;
        client.uplink_free_at_us = 0;
        client.blob_written.clear();
        client.visits_now.clear();
        client.scene_known_at.clear();
        client.epoch += 1;
        client.wake_at = None;
        client.left_cleanly = cleanly;
        // The next life starts with a fresh state machine, which has told nothing and waits for
        // nothing.
        client.told_visits.clear();
        client.told_visitors.clear();
        client.visit_events_off = false;
        client.visit_set_back.clear();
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
            state.scenes_heard = 0;
            // A state machine that is made anew keeps no count of what it sent before.
            state.program_allowance = None;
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

    /// A node stops and everything it held is lost. Its clients see their connections close, or,
    /// if it `closes` none, learn nothing: what they send goes nowhere and nothing comes back.
    fn stop_node(&mut self, n: u16, closes: bool) {
        let node = &mut self.nodes[n as usize];
        if node.core.take().is_none() {
            return;
        }
        node.epoch += 1;
        node.wake_at = None;
        let conns: Vec<u64> = std::mem::take(&mut node.conns).into_iter().collect();
        self.note(b'K', u64::from(n), u64::from(!closes), &[]);
        for id in conns {
            let Some(conn) = self.conns.get_mut(&id) else { continue };
            conn.node_open = false;
            if !conn.client_open {
                self.conns.remove(&id);
            } else if closes {
                self.close_at_client(id);
            }
        }
    }

    /// The client end of a connection whose node end is closed learns of it one latency from now.
    fn close_at_client(&mut self, id: u64) {
        let Some(conn) = self.conns.get_mut(&id) else { return };
        let at = (self.now + u64::from(conn.latency)).max(conn.to_client_last);
        conn.to_client_last = at;
        self.push(at, Ev::ClosedAtClient { conn: id });
    }

    fn start_node(&mut self, n: u16) {
        if self.nodes[n as usize].core.is_some() {
            return;
        }
        let seed = self.rng.bytes32();
        self.make_node(n, seed);
        self.nodes[n as usize].epoch += 1;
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
        client.note_rest(pose, now);
        let Some(core) = client.core.as_mut() else { return };
        core.set_pose(pose, unix);
        if client.sees == Sees::Insides {
            let within = |block: &Block| block.bounds.distance_to(pose.position) == 0.0 && core.is_visiting(block.host);
            let sight =
                core.blocks().iter().find(|block| within(block)).map_or(Sight::Street, |b| Sight::Inside(b.host));
            if std::mem::replace(&mut client.sight, sight) != sight {
                // Whom it is to be joined to changes, as if it had jumped.
                client.stable_since = now + ROOM_KEPT_MS;
                core.set_sight(sight, unix);
            }
        }
        self.pump_client(c, None);
        self.follow_wanted(c, false);
        self.push(now + u64::from(step_ms), Ev::Step { client: c, epoch });
    }

    // -----------------------------------------------------------------------------------------
    // Driving a client
    // -----------------------------------------------------------------------------------------

    /// Acts on everything the client and its content machine want done, then makes sure the two
    /// are woken at the earlier of their deadlines. `pose_sent_at` is when the datagram being
    /// delivered was sent, if that is what led here.
    ///
    /// The content machine is told of each event of the client as the event is acted on, and
    /// what it wants done is acted on before the client's next output: each machine has its
    /// outputs drained after every call, as its docs ask.
    fn pump_client(&mut self, c: u32, pose_sent_at: Option<u64>) {
        loop {
            let Some(core) = self.clients[c as usize].core.as_mut() else { return };
            match core.poll_output() {
                Some(output) => self.client_output(c, output, pose_sent_at),
                // What the content machine wants may be a call to the client.
                None if self.pump_content(c) => {}
                None => break,
            }
        }
        self.schedule_client_wake(c);
    }

    /// Tells the client's content machine of something, then acts on what it wants done.
    fn tell_content(&mut self, c: u32, tell: impl FnOnce(&mut Content, u64)) {
        let unix = self.unix();
        if let Some(content) = self.clients[c as usize].content.as_mut() {
            tell(content, unix);
        }
        self.pump_content(c);
    }

    /// Acts on everything the client's content machine wants done, and says whether there was
    /// anything. When its outputs have run out it is told how much the transport holds queued
    /// for each link it wrote to, as its docs ask, which may make it write more.
    fn pump_content(&mut self, c: u32) -> bool {
        let unix = self.unix();
        let mut any = false;
        loop {
            let client = &mut self.clients[c as usize];
            let Some(content) = client.content.as_mut() else { return any };
            if let Some(output) = content.poll_output() {
                any = true;
                self.content_output(c, output);
                continue;
            }
            let Some(p) = client.blob_written.pop_first() else { return any };
            let queued =
                client.links.get(&p).and_then(|state| state.local.as_ref()).map_or(0, |local| local.blob.queued);
            let peer = self.clients[p as usize].key;
            if let Some(content) = self.clients[c as usize].content.as_mut() {
                content.blob_backlog(peer, queued, unix);
            }
        }
    }

    fn content_output(&mut self, c: u32, output: ContentOutput) {
        let unix = self.unix();
        match output {
            ContentOutput::SendScene { peer, manifest } => {
                let p = self.index_of(&peer);
                let client = &mut self.clients[c as usize];
                // By the events the content machine has been told of, as the machine itself
                // must judge it: see `TruthReport::told_strangers`.
                let visitor = p.is_some_and(|p| {
                    client.told_visitors.contains(&p)
                        && client.links.get(&p).is_some_and(|state| state.joined_at.is_some())
                });
                // The client refuses if it no longer holds the peer joined: its `PeerLeft` is
                // then on its way to the content machine, and the scene falls due again when
                // the peer next joins.
                if let Some(core) = client.core.as_mut() {
                    core.send_scene(peer, manifest, unix);
                }
                if !visitor {
                    self.truth.report.told_strangers += 1;
                    self.example(format!(
                        "client {c} named its scene to client {p:?}, which is not a joined visitor of its block"
                    ));
                }
            }
            ContentOutput::SendBlob { peer, bytes } => self.transport_send_blob(c, peer, bytes),
            ContentOutput::CloseLink { peer } => {
                self.anomalies.blob_protocol_errors += 1;
                let p = self.index_of(&peer);
                self.example(format!("client {c} closed its link to client {p:?}, which broke the blob protocol"));
                if let Some(core) = self.clients[c as usize].core.as_mut() {
                    core.close_peer(peer, unix);
                }
            }
            ContentOutput::Event(event) => self.content_event(c, event),
        }
    }

    /// Whether the client's cache holds `blob` as it is named: the bytes are there, as many as
    /// the name says, and they hash to it. With [`ClientSpec::with_rotting_blobs`] planted the
    /// bytes are read with one bit turned over.
    fn holds_as_named(&self, c: u32, blob: &BlobRef) -> bool {
        let client = &self.clients[c as usize];
        let Some(bytes) = client.content.as_ref().and_then(|content| content.blob(&blob.hash)) else { return false };
        if bytes.len() != blob.len as usize {
            return false;
        }
        if client.blobs_rot {
            let mut rotten = bytes.to_vec();
            if let Some(first) = rotten.first_mut() {
                *first ^= 1;
            }
            return *blake3::hash(&rotten).as_bytes() == blob.hash;
        }
        *blake3::hash(bytes).as_bytes() == blob.hash
    }

    /// Counts a blob a client reported that its cache does not hold as named.
    fn blob_corrupt(&mut self, c: u32, what: &str, blob: &BlobRef) {
        self.truth.report.blobs_corrupt += 1;
        self.example(format!(
            "client {c} reported {what} {} of {} bytes, and does not hold those bytes",
            blake3::Hash::from_bytes(blob.hash).to_hex(),
            blob.len
        ));
    }

    /// What the content machine tells the application. A blob it reports is checked against its
    /// name here, once, as it is reported: see [`TruthReport::blobs_corrupt`].
    fn content_event(&mut self, c: u32, event: ContentEvent) {
        let now = self.now;
        let index = |sim: &Self, host: &PeerKey| sim.index_of(host).map_or(u64::MAX, u64::from);
        match event {
            ContentEvent::SceneKnown { host, manifest, scene } => {
                let h = self.index_of(&host);
                let held = self.clients[c as usize].content.as_ref().and_then(|content| content.blob(&manifest.hash));
                let is_the_scene = scene.encode().is_ok_and(|encoded| Some(encoded.as_slice()) == held);
                if !self.holds_as_named(c, &manifest) || !is_the_scene {
                    self.blob_corrupt(c, "the manifest", &manifest);
                }
                if let Some(h) = h {
                    self.clients[c as usize].scene_known_at.insert(h, now);
                }
                self.note(b'k', u64::from(c), index(self, &host), &manifest.hash);
                self.record_about(c, h, What::SceneKnown);
            }
            // How far a fetch has come is not checked, and there is one of these for every chunk.
            ContentEvent::SceneProgress { .. } => {}
            ContentEvent::BlobReady { host, blob } => {
                if !self.holds_as_named(c, &blob) {
                    self.blob_corrupt(c, "ready the blob", &blob);
                }
                self.note(b'y', u64::from(c), index(self, &host), &blob.hash);
            }
            ContentEvent::SceneComplete { host } => {
                let h = self.index_of(&host);
                let client = &mut self.clients[c as usize];
                client.counters.scenes_completed += 1;
                if let Some(known_at) = h.and_then(|h| client.scene_known_at.remove(&h)) {
                    self.truth.scene_fetch.add(now - known_at);
                }
                self.note(b'C', u64::from(c), index(self, &host), &[]);
                self.record_about(c, h, What::SceneComplete);
            }
            ContentEvent::SceneRefused { host, manifest, .. } => {
                let h = self.index_of(&host);
                if let Some(h) = h {
                    self.clients[c as usize].scene_known_at.remove(&h);
                }
                self.note(b'f', u64::from(c), index(self, &host), &manifest.hash);
                self.record_about(c, h, What::SceneRefused);
            }
            ContentEvent::SceneStalled { host } => {
                self.note(b'w', u64::from(c), index(self, &host), &[]);
                let h = self.index_of(&host);
                self.record_about(c, h, What::SceneStalled);
            }
            ContentEvent::SceneGone { host } => {
                let h = self.index_of(&host);
                if let Some(h) = h {
                    self.clients[c as usize].scene_known_at.remove(&h);
                }
                self.note(b'G', u64::from(c), index(self, &host), &[]);
                self.record_about(c, h, What::SceneGone);
            }
            ContentEvent::FileReady { peer, file, data } => {
                if BlobRef::of(&data) != Some(file) {
                    self.blob_corrupt(c, "the file of a person", &file);
                }
                self.clients[c as usize].counters.files_received += 1;
                self.note(b'W', u64::from(c), index(self, &peer), &file.hash);
                self.record_file(c, &peer, &file, What::FileReady);
            }
            ContentEvent::FileMissed { peer, file } => {
                self.clients[c as usize].counters.files_missed += 1;
                self.note(b'X', u64::from(c), index(self, &peer), &file.hash);
                self.record_file(c, &peer, &file, What::FileMissed);
            }
        }
    }

    fn schedule_client_wake(&mut self, c: u32) {
        let start = self.cfg.unix_start_ms;
        let now = self.now;
        let client = &mut self.clients[c as usize];
        let Some(core) = &client.core else { return };
        let content = client.content.as_ref().and_then(Content::next_deadline_ms);
        match core.next_deadline_ms().into_iter().chain(content).min() {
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
        // The wake-up is for whichever of the two machines has a deadline that has come. Each
        // is ticked at its own deadline and only then.
        if core.next_deadline_ms().is_some_and(|deadline| deadline <= unix) {
            core.tick(unix);
        }
        if let Some(content) = client.content.as_mut()
            && content.next_deadline_ms().is_some_and(|deadline| deadline <= unix)
        {
            content.tick(unix);
        }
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
                if let PeerReliable::Program { payload } = &message {
                    self.program_sent(c, peer, payload.len());
                }
                self.transport_send(c, peer, true, message.encode(), PeerReliable::MAX_LEN);
            }
            ClientOutput::SendDatagram { peer, message } => {
                let (PeerDatagram::Pose { sequence, .. }
                | PeerDatagram::PoseWith { sequence, .. }
                | PeerDatagram::Packed { sequence, .. }
                | PeerDatagram::PackedWith { sequence, .. }) = message;
                if let Some(p) = self.index_of(&peer) {
                    let state = self.clients[c as usize].links.entry(p).or_default();
                    if sequence_newer(sequence, state.pose_sequence) {
                        state.pose_sequence = sequence;
                    }
                }
                self.transport_send(c, peer, false, message.encode(), PeerDatagram::MAX_LEN);
            }
            ClientOutput::FetchSkyline { node, tile, etag } => self.fetch_tile(c, node, tile, etag),
            ClientOutput::FetchAvatar { fetch, node, file, .. } => {
                self.clients[c as usize].fetching.insert(fetch, file.hash);
                self.fetch_file(c, Fetch::Avatar(fetch), node, blob_path(&file.hash));
            }
            ClientOutput::FetchExterior { fetch, node, file, .. } => {
                self.fetch_file(c, Fetch::Exterior(fetch), node, blob_path(&file.hash));
            }
            ClientOutput::FetchList { fetch, node, path, .. } => self.fetch_file(c, Fetch::List(fetch), node, path),
            ClientOutput::Event(event) => self.client_event(c, event, pose_sent_at),
        }
    }

    /// One way between client `c` and node `n`, in milliseconds: that of its connection there.
    fn latency(&self, c: u32, n: u16) -> u64 {
        let slot = self.clients[c as usize].slots.iter().find(|slot| slot.node == n);
        u64::from(slot.map_or_else(|| self.new_slot(c, n).latency, |slot| slot.latency))
    }

    /// The client asks a node for a tile over HTTP, on a connection of its own (see [`HTTP_TRIPS_TO_NODE`]).
    fn fetch_tile(&mut self, c: u32, node: NodeId, tile: SkylineTile, etag: Option<String>) {
        let epoch = self.clients[c as usize].epoch;
        let counters = &mut self.clients[c as usize].counters;
        counters.tile_fetches += 1;
        counters.http_tx_bytes += HTTP_REQUEST_HEAD_BYTES;
        let Some(NodeHandle(n)) = self.node_named(node) else {
            let at = self.now + 1;
            return self.push(at, Ev::TileAtClient { client: c, epoch, node, tile, answer: None });
        };
        let at = self.now + HTTP_TRIPS_TO_NODE * self.latency(c, n);
        self.push(at, Ev::TileAtNode { client: c, epoch, node: n, tile, etag });
    }

    /// The node answers a request for a tile from its state machine.
    fn tile_at_node(&mut self, c: u32, epoch: u32, n: u16, tile: SkylineTile, etag: Option<String>) {
        let latency = self.latency(c, n);
        let node = &mut self.nodes[n as usize];
        let id = node.id;
        let Some(core) = node.core.as_mut() else {
            let at = self.now + HTTP_DEAD_NODE_MS;
            return self.push(at, Ev::TileAtClient { client: c, epoch, node: id, tile, answer: None });
        };
        let started = Instant::now();
        let answer = core.skyline_tile(tile, etag.as_deref());
        node.cpu += started.elapsed();
        node.tile_requests += 1;
        let answer = match answer {
            TileAnswer::Unchanged { etag } => {
                node.tiles_unchanged += 1;
                (304, Some(etag), Arc::from(&[][..]))
            }
            TileAnswer::Body { etag, bytes } => {
                node.tile_bytes += bytes.len() as u64;
                (200, Some(etag), bytes)
            }
        };
        let at = self.now + latency;
        self.push(at, Ev::TileAtClient { client: c, epoch, node: id, tile, answer: Some(answer) });
    }

    /// The answer to a fetch of a tile, or its failure, reaches the client.
    fn tile_at_client(
        &mut self,
        c: u32,
        epoch: u32,
        node: NodeId,
        tile: SkylineTile,
        answer: Option<(u16, Option<String>, Arc<[u8]>)>,
    ) {
        let unix = self.unix();
        let client = &mut self.clients[c as usize];
        if client.epoch != epoch {
            return;
        }
        let Some(core) = client.core.as_mut() else { return };
        match answer {
            Some((status, etag, body)) => {
                client.counters.http_rx_bytes += HTTP_ANSWER_HEAD_BYTES + body.len() as u64;
                client.counters.tiles_unchanged += u64::from(status == 304);
                core.skyline_fetched(node, tile, status, etag, &body, unix);
            }
            None => {
                client.counters.tile_failures += 1;
                core.skyline_fetch_failed(node, tile, unix);
            }
        }
        self.pump_client(c, None);
    }

    /// The client asks a node for a file over HTTP, as [`Sim::fetch_tile`] does for a tile. No node of the simulation
    /// names a cache.
    fn fetch_file(&mut self, c: u32, fetch: Fetch, node: NodeId, path: String) {
        let client = &mut self.clients[c as usize];
        let epoch = client.epoch;
        client.counters.http_tx_bytes += HTTP_REQUEST_HEAD_BYTES;
        let Some(NodeHandle(n)) = self.node_named(node) else {
            let ev = Ev::FileAtClient { client: c, epoch, fetch, status: 0, body: Arc::from(&[][..]) };
            return self.push(self.now + 1, ev);
        };
        let at = self.now + HTTP_TRIPS_TO_NODE * self.latency(c, n);
        self.push(at, Ev::FileAtNode { client: c, epoch, node: n, fetch, path });
    }

    /// The node answers a request for a file from its state machine, which may ask an avatar's owner for it.
    fn file_at_node(&mut self, c: u32, epoch: u32, n: u16, fetch: Fetch, path: &str) {
        let latency = self.latency(c, n);
        let unix = self.unix();
        let node = &mut self.nodes[n as usize];
        let none: Arc<[u8]> = Arc::from(&[][..]);
        let Some(core) = node.core.as_mut() else {
            let ev = Ev::FileAtClient { client: c, epoch, fetch, status: 0, body: none };
            return self.push(self.now + HTTP_DEAD_NODE_MS, ev);
        };
        let started = Instant::now();
        let answer = match (ListRegion::from_path(path), blob_from_path(path), fetch) {
            (Some(region), ..) => core.block_index(region, false, unix),
            (None, Some(hash), Fetch::Avatar(_)) => core.avatar_file(&hash, false, unix),
            (None, Some(hash), Fetch::Exterior(_) | Fetch::List(_)) => core.exterior_file(&hash, false, unix),
            (None, None, _) => AvatarFile::Missing,
        };
        node.cpu += started.elapsed();
        node.file_requests += 1;
        let (status, body) = match answer {
            AvatarFile::Found(body) => {
                node.file_bytes += body.len() as u64;
                (200, body)
            }
            AvatarFile::Missing => (404, none),
            AvatarFile::Spent => (503, none),
        };
        self.push(self.now + latency, Ev::FileAtClient { client: c, epoch, fetch, status, body });
        self.pump_node(n);
    }

    /// The answer to a fetch of a file, or its failure, reaches the client.
    fn file_at_client(&mut self, c: u32, epoch: u32, fetch: Fetch, status: u16, body: &[u8]) {
        let unix = self.unix();
        let client = &mut self.clients[c as usize];
        if client.epoch != epoch {
            return;
        }
        let Some(core) = client.core.as_mut() else { return };
        if status != 0 {
            client.counters.http_rx_bytes += HTTP_ANSWER_HEAD_BYTES + body.len() as u64;
        }
        match fetch {
            Fetch::Exterior(number) => core.exterior_fetched(number, status, body, unix),
            Fetch::List(number) => core.list_fetched(number, status, body, unix),
            Fetch::Avatar(number) => {
                let hash = client.fetching.remove(&number);
                if core.avatar_fetched(number, status, body, unix) {
                    client.avatars.extend(hash);
                }
            }
        }
        self.pump_client(c, None);
    }

    fn client_event(&mut self, c: u32, event: ClientEvent, pose_sent_at: Option<u64>) {
        let now = self.now;
        match event {
            ClientEvent::NodeReady { node } => {
                let client = &mut self.clients[c as usize];
                let slot = client.slots.iter_mut().find(|slot| slot.node == node.0);
                // A node it came to want as it walked was wanted for where it is going, not where it is.
                if !slot.as_ref().is_some_and(|slot| slot.planned) {
                    client.stable_since = now;
                }
                if let Some(slot) = slot {
                    slot.ready_since = Some(now);
                    slot.failures = 0;
                    slot.planned = false;
                }
                self.note(b'r', u64::from(c), u64::from(node.0), &[]);
                self.record(c, What::NodeReady(NodeHandle(node.0)));
            }
            ClientEvent::NodeLost { node, reason } => {
                let client = &mut self.clients[c as usize];
                let slot = client.slots.iter_mut().find(|slot| slot.node == node.0);
                // A node it closed for not wanting it any more is no loss, and excuses nothing.
                let planned = slot.as_ref().is_some_and(|slot| slot.closed_unwanted);
                if !planned {
                    client.stable_since = now;
                    self.anomalies.node_losses += 1;
                }
                if let Some(slot) = self.clients[c as usize].slots.iter_mut().find(|slot| slot.node == node.0) {
                    slot.ready_since = None;
                    slot.lost = Some(reason);
                    slot.planned = false;
                    slot.closed_unwanted = false;
                }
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
                state.pose_sequence = 0;
                state.scenes_heard = 0;
                state.joins += 1;
                let waited = match state.introduced_at {
                    Some(since) if std::mem::take(&mut state.first_join_pending) => Some(now.saturating_sub(since)),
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
                self.tell_content(c, |content, unix| content.peer_joined(peer, unix));
            }
            ClientEvent::PeerScene { peer, manifest } => {
                let Some(p) = self.index_of(&peer) else { return };
                let client = &mut self.clients[c as usize];
                let state = client.links.entry(p).or_default();
                state.scenes_heard += 1;
                state.scenes += 1;
                // The planted faults: the event is lost on its way to the content machine.
                let lost = client.never_hears_scenes || (client.hears_first_scene_only && state.scenes_heard > 1);
                let name = manifest.map_or([0; 32], |manifest| manifest.hash);
                self.note(b'm', u64::from(c), u64::from(p), &name);
                if !lost {
                    self.tell_content(c, |content, unix| content.scene_received(peer, manifest, unix));
                }
            }
            // No host of the simulator serves its files over HTTPS.
            ClientEvent::PeerFiles { .. } => {}
            ClientEvent::PeerProgram { peer, payload } => {
                let Some(p) = self.index_of(&peer) else {
                    self.truth.report.programs_from_strangers += 1;
                    return;
                };
                let known = self.shares_visit_by_events(c, p);
                let client = &mut self.clients[c as usize];
                client.counters.programs_rx += 1;
                let state = client.links.entry(p).or_default();
                state.programs += 1;
                let number = payload.first_chunk::<8>().map(|bytes| u64::from_le_bytes(*bytes));
                let repeated = number.is_some_and(|number| state.program_heard.is_some_and(|heard| number <= heard));
                state.program_heard = state.program_heard.max(number);
                if !known {
                    self.truth.report.programs_from_strangers += 1;
                    self.example(format!(
                        "client {c} passed up a program message from client {p}, which is not joined and the other \
                         end of a visit"
                    ));
                }
                if repeated {
                    self.truth.report.programs_out_of_order += 1;
                    self.example(format!("client {c} was passed program messages from client {p} out of order"));
                }
                self.note(b'q', u64::from(c), u64::from(p), &payload);
            }
            ClientEvent::PeerPose { peer, interval_ms, .. } => {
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
                    state.pose_interval_ms = u32::from(interval_ms);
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
            ClientEvent::Facade { facade, detail } => {
                let unix = self.unix();
                let client = &mut self.clients[c as usize];
                if client.approach == Some(facade.bounds.min)
                    && let Some(hash) = detail
                    && let Some(core) = client.core.as_mut()
                {
                    core.request_exterior(facade.bounds.min, hash, false, unix);
                }
                let previews = &mut client.previews;
                match facade.parts.is_empty() {
                    true => previews.remove(&facade.bounds.min),
                    false => previews.insert(facade.bounds.min, facade.parts.len()),
                };
            }
            ClientEvent::Exterior { .. } => self.clients[c as usize].drawings_received += 1,
            ClientEvent::FarBlock { bounds, look } => {
                let far = &mut self.clients[c as usize].far;
                match look {
                    Some(look) => far.insert(bounds.min, (bounds, look)),
                    None => far.remove(&bounds.min),
                };
            }
            ClientEvent::ExteriorMissed { .. } => {}
            ClientEvent::SkylineProgress { .. } | ClientEvent::Crowd { .. } => {}
            // What a person says of themselves here is the names of their files.
            ClientEvent::PeerAbout { peer, statement } => {
                let named = stated(&statement);
                self.tell_content(c, |content, unix| {
                    for kind in PersonFile::ALL {
                        content.want_file(peer, kind, named.get(&kind).copied(), unix);
                    }
                });
            }
            // Nobody in the simulation has a name, writes or follows anybody.
            ClientEvent::PeerEmote { .. }
            | ClientEvent::PeerSaid { .. }
            | ClientEvent::FriendSeen { .. }
            | ClientEvent::FriendGone { .. }
            | ClientEvent::AvatarReady { .. }
            | ClientEvent::AvatarMissed { .. } => {}
            ClientEvent::PeerSection { peer, bytes } => {
                let Some(p) = self.index_of(&peer) else { return };
                let state = self.clients[c as usize].links.entry(p).or_default();
                state.sections += 1;
                self.note(b's', u64::from(c), u64::from(p), &bytes);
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
                self.tell_content(c, |content, unix| content.peer_left(peer, unix));
            }
            // What a client is shown of others' blocks is checked against the truth when the
            // world is sampled, from `Client::blocks`.
            ClientEvent::BlockSeen { block } => {
                let host = self.index_of(&block.host);
                self.note(b'b', u64::from(c), host.map_or(u64::MAX, u64::from), &[]);
                self.record_about(c, host, What::BlockSeen);
            }
            ClientEvent::BlockGone { host } => {
                let host = self.index_of(&host);
                self.note(b'g', u64::from(c), host.map_or(u64::MAX, u64::from), &[]);
                self.record_about(c, host, What::BlockGone);
            }
            ClientEvent::PeopleInside { host, people } => {
                let host = self.index_of(&host);
                self.note(b'i', u64::from(c), host.map_or(u64::MAX, u64::from), &people.to_le_bytes());
                self.record_about(c, host, |host| What::PeopleInside(host, people));
            }
            ClientEvent::BlockLive { bounds } => {
                let client = &mut self.clients[c as usize];
                client.hosting_changed_at = now;
                client.counters.claims_granted += 1;
                self.note(b'B', u64::from(c), 0, &[]);
                self.record(c, What::BlockLive(bounds));
            }
            ClientEvent::BlockRefused { bounds, reason } => {
                let client = &mut self.clients[c as usize];
                client.hosting_changed_at = now;
                client.counters.claims_refused += 1;
                self.note(b'R', u64::from(c), 0, &[]);
                self.record(c, What::BlockRefused(bounds, reason));
            }
            ClientEvent::BlockSuspended => {
                self.clients[c as usize].hosting_changed_at = now;
                self.note(b'U', u64::from(c), 0, &[]);
                self.record(c, What::BlockSuspended);
            }
            // Who visits whom is checked against the truth when the world is sampled, from
            // `Client::visits` and `Client::visitors`. Here the events are added up by themselves,
            // as an application that keeps no other account would: each must follow from the ones
            // before it, and the sum is compared with those two lists at every sample.
            ClientEvent::VisitStarted { host: host_key } => {
                let client = &mut self.clients[c as usize];
                client.counters.visits_started += 1;
                let host = self.key_index.get(&host_key).copied();
                // The planted fault: the event is lost on its way to the account.
                let heard = host.filter(|_| !client.loses_visit_started);
                let before = heard.and_then(|h| client.told_visits.insert(h, VisitStatus::Visiting));
                if host.is_none() || before == Some(VisitStatus::Visiting) {
                    self.unbalanced_visit(format!("client {c} got VisitStarted for a block it was already visiting"));
                }
                self.note(b'v', u64::from(c), host.map_or(u64::MAX, u64::from), &[]);
                self.record_about(c, host, What::VisitStarted);
                if let Some(h) = host {
                    self.clients[c as usize].visits_now.insert(h);
                }
                self.tell_content(c, |content, unix| content.visit_started(host_key, unix));
            }
            ClientEvent::VisitRefused { host, reason } => {
                let client = &mut self.clients[c as usize];
                client.counters.visits_refused += 1;
                let host = self.key_index.get(&host).copied();
                let now_told = VisitStatus::Refused(reason);
                let before = host.and_then(|h| client.told_visits.insert(h, now_told));
                if let Some(h) = host {
                    client.visit_set_back.insert(h, now);
                }
                // A refusal is reported again only if the reason changed, and a visitor is told
                // its visit is over before it is told of a refusal.
                if host.is_none() || before == Some(now_told) || before == Some(VisitStatus::Visiting) {
                    self.unbalanced_visit(format!(
                        "client {c} got VisitRefused({reason:?}) when it had last been told {before:?}"
                    ));
                }
                self.note(b'r', u64::from(c), host.map_or(u64::MAX, u64::from), &[reason as u8]);
                self.record_about(c, host, |host| What::VisitRefused(host, reason));
            }
            ClientEvent::VisitOver { host: host_key } => {
                let client = &mut self.clients[c as usize];
                let host = self.key_index.get(&host_key).copied();
                let before = host.and_then(|h| client.told_visits.remove(&h));
                if let Some(h) = host {
                    client.visit_set_back.insert(h, now);
                }
                if before.is_none() {
                    self.unbalanced_visit(format!("client {c} got VisitOver with no visit started or refused"));
                }
                self.note(b'e', u64::from(c), host.map_or(u64::MAX, u64::from), &[]);
                self.record_about(c, host, What::VisitOver);
                let Some(h) = host else { return };
                let client = &mut self.clients[c as usize];
                client.visits_now.remove(&h);
                // The planted fault: the content machine is not told, and goes on fetching.
                if !client.fetches_after_visits {
                    self.tell_content(c, |content, unix| content.visit_over(host_key, unix));
                }
                // The content machine has been told and has had its say: no request of the
                // visit may be open now.
                let open = self.clients[c as usize]
                    .links
                    .get(&h)
                    .and_then(|state| state.local.as_ref())
                    .map_or(0, |local| local.blob.asked.values().filter(|asked| !asked.of_file).count());
                if open > 0 {
                    self.truth.report.stray_requests += 1;
                    self.example(format!(
                        "client {c} still has {open} requests open to client {h} now that its visit is over"
                    ));
                }
            }
            ClientEvent::VisitorJoined { peer: peer_key } => {
                let peer = self.index_of(&peer_key);
                if !peer.is_some_and(|p| self.clients[c as usize].told_visitors.insert(p)) {
                    self.unbalanced_visit(format!(
                        "client {c} got VisitorJoined for a peer that was its visitor already"
                    ));
                }
                self.note(b'V', u64::from(c), peer.map_or(u64::MAX, u64::from), &[]);
                self.record_about(c, peer, What::VisitorJoined);
                self.tell_content(c, |content, unix| content.visitor_joined(peer_key, unix));
            }
            ClientEvent::VisitorLeft { peer: peer_key } => {
                let peer = self.index_of(&peer_key);
                if !peer.is_some_and(|p| self.clients[c as usize].told_visitors.remove(&p)) {
                    self.unbalanced_visit(format!("client {c} got VisitorLeft for a peer that was not its visitor"));
                }
                self.note(b'E', u64::from(c), peer.map_or(u64::MAX, u64::from), &[]);
                self.record_about(c, peer, What::VisitorLeft);
                // The planted fault: the content machine is not told, and goes on serving.
                if !self.clients[c as usize].serves_after_visits {
                    self.tell_content(c, |content, unix| content.visitor_left(peer_key, unix));
                }
            }
        }
    }

    /// Whether, by the events client `c` has reported so far, client `p` is joined to it and
    /// the other end of a visit: a visitor of its block, or the host of a block it visits. It
    /// is what `mv_proto::PeerReliable::Program` asks of the two ends of a link.
    fn shares_visit_by_events(&self, c: u32, p: u32) -> bool {
        let client = &self.clients[c as usize];
        let joined = client.links.get(&p).is_some_and(|state| state.joined_at.is_some());
        joined && (client.told_visitors.contains(&p) || client.visits_now.contains(&p))
    }

    /// A client sends a peer a `Program` with a payload of `len` bytes. It is held to whom such
    /// a message may go ([`TruthReport::programs_to_strangers`]) and to the sender's two rates,
    /// which the simulator counts for itself ([`TruthReport::programs_over_rate`]).
    fn program_sent(&mut self, c: u32, peer: PeerKey, len: usize) {
        let now = self.now;
        let Some(p) = self.index_of(&peer) else {
            self.truth.report.programs_to_strangers += 1;
            return;
        };
        let known = self.shares_visit_by_events(c, p);
        let client = &mut self.clients[c as usize];
        client.counters.programs_tx += 1;
        let state = client.links.entry(p).or_default();
        state.programs_sent += 1;
        // Two buckets that fill at the two rates up to what a sender may have saved up, counted
        // in thousandths so that a millisecond adds a whole number. They are the peer's and
        // not the link's: a new link does not fill them.
        let holds = |rate: u32| u64::from(rate) * u64::from(PROGRAM_BURST_MS);
        let full = (now, holds(PROGRAM_MESSAGES_PER_S), holds(PROGRAM_BYTES_PER_S));
        let (at, messages, bytes) = state.program_allowance.unwrap_or(full);
        let fill = |level: u64, rate: u32| (level + u64::from(rate) * (now - at)).min(holds(rate));
        let (messages, bytes) = (fill(messages, PROGRAM_MESSAGES_PER_S), fill(bytes, PROGRAM_BYTES_PER_S));
        let cost = len as u64 * 1000;
        let over = messages < 1000 || bytes < cost;
        state.program_allowance = Some((now, messages.saturating_sub(1000), bytes.saturating_sub(cost)));
        if !known {
            self.truth.report.programs_to_strangers += 1;
            self.example(format!(
                "client {c} sent a program message to client {p}, which is not joined and the other end of a visit"
            ));
        }
        if over {
            self.truth.report.programs_over_rate += 1;
            self.example(format!("client {c} sent client {p} program messages faster than a sender may"));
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
        slot.planned = false;
        slot.closed_unwanted = false;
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
        let started = Instant::now();
        node.core.as_mut().expect("checked above").connected(ConnId(id), unix);
        node.cpu += started.elapsed();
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
        slot.ready_since = None;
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

    /// Plans the next attempt at a node, unless the node made clear there is no point or is off the
    /// client's list. A node of an older version has not failed: it is tried again at once, in that
    /// version.
    fn schedule_reconnect(&mut self, c: u32, node: u16) {
        let config = self.cfg.reconnect;
        let now = self.now;
        let id = self.nodes[node as usize].id;
        let client = &mut self.clients[c as usize];
        let epoch = client.epoch;
        if !client.list.lists(id) {
            return;
        }
        let Some(slot) = client.slots.iter_mut().find(|slot| slot.node == node) else { return };
        // A replaced session means this device is signed in elsewhere; a refusal will be repeated.
        if matches!(slot.lost, Some(NodeLostReason::Bye(ByeReason::Replaced) | NodeLostReason::Rejected(_))) {
            return;
        }
        if slot.lost == Some(NodeLostReason::Older) {
            slot.retry_at = Some(now);
            return self.push(now, Ev::Reconnect { client: c, epoch, node });
        }
        let delay = (u64::from(config.delay_ms) << slot.failures.min(20)).min(u64::from(config.max_delay_ms)).max(1);
        slot.failures += 1;
        let delay = delay - self.rng.between(0, delay / 4);
        slot.retry_at = Some(now + delay);
        self.push(now + delay, Ev::Reconnect { client: c, epoch, node });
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
            let node = &mut self.nodes[n as usize];
            let Some(core) = node.core.as_mut() else { return };
            let started = Instant::now();
            let Some(output) = core.poll_output() else {
                node.cpu += started.elapsed();
                break;
            };
            match output {
                NodeOutput::Send { conn, message } => {
                    let bytes = message.encode();
                    let node = &mut self.nodes[n as usize];
                    node.cpu += started.elapsed();
                    if bytes.len() > NodeToClient::MAX_LEN {
                        self.anomalies.oversize_messages += 1;
                    }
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
                    self.nodes[n as usize].cpu += started.elapsed();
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
        let started = Instant::now();
        core.tick(unix);
        node.cpu += started.elapsed();
        if spinning {
            self.anomalies.busy_loops += 1;
            self.example(format!("node {n} asked for a tick at the same instant {SPIN_LIMIT} times over"));
        }
        self.pump_node(n);
    }

    fn node_rx(&mut self, id: u64, bytes: &[u8]) -> usize {
        let unix = self.unix();
        let Some(conn) = self.conns.get(&id) else { return P_NODE_OTHER };
        let n = conn.node;
        if !conn.node_open {
            // A machine that is up again knows nothing of a connection it had before, and says so.
            if conn.client_open && self.nodes[n as usize].core.is_some() {
                self.close_at_client(id);
            }
            return P_NODE_OTHER;
        }
        self.note(b'n', u64::from(n), id, bytes);
        let node = &mut self.nodes[n as usize];
        node.rx_bytes += bytes.len() as u64;
        node.messages_rx += 1;
        let newest = node.newest;
        let Some(core) = node.core.as_mut() else { return P_NODE_OTHER };
        let started = Instant::now();
        let decoded = ClientToNode::decode(bytes);
        if matches!(decoded, Ok(ClientToNode::Announce { .. })) {
            node.announces_rx += 1;
        }
        let kind = match decoded {
            Ok(ClientToNode::Auth { version, .. }) if version > newest => {
                self.refuse_version(id);
                return P_NODE_AUTH;
            }
            Ok(message) => {
                let kind = match &message {
                    ClientToNode::Auth { .. } => P_NODE_AUTH,
                    ClientToNode::Announce { .. } => P_NODE_ANNOUNCE,
                    ClientToNode::Signal { .. } => P_NODE_SIGNAL,
                    ClientToNode::Bye
                    | ClientToNode::Claim { .. }
                    | ClientToNode::Release
                    | ClientToNode::Visit { .. }
                    | ClientToNode::Leave { .. }
                    | ClientToNode::Relay { .. }
                    | ClientToNode::Route { .. }
                    | ClientToNode::RelayOn { .. }
                    | ClientToNode::Speaks { .. }
                    | ClientToNode::DirectHost { .. }
                    | ClientToNode::WatchSkyline(_)
                    | ClientToNode::PublishFacade(_)
                    | ClientToNode::PublishExterior(..)
                    | ClientToNode::GetExterior(..)
                    | ClientToNode::Rooms(_)
                    | ClientToNode::Following { .. }
                    | ClientToNode::Presence { .. }
                    | ClientToNode::WatchCrowd(_)
                    | ClientToNode::AvatarOffer(_)
                    | ClientToNode::AvatarPart { .. } => P_NODE_OTHER,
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
        node.cpu += started.elapsed();
        self.pump_node(n);
        kind
    }

    /// Answers a sign-in with a version above [`SimNode::newest`] in the node's stead, and closes.
    fn refuse_version(&mut self, id: u64) {
        let bytes = NodeToClient::Reject(RejectReason::UnsupportedVersion).encode();
        if let Some(at) = self.arrival(id, false) {
            self.push(at, Ev::ClientRx { conn: id, bytes });
        }
        self.closed_at_node(id);
        self.close_at_client(id);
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
            let started = Instant::now();
            core.disconnected(ConnId(id), unix);
            node.cpu += started.elapsed();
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
        let old = state.local.replace(LocalLink {
            id,
            initiator,
            state: state_now,
            latency,
            blocked,
            reliable_last: 0,
            blob: BlobEnd::default(),
        });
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
        // A `ctl` message or a pose takes no time on the uplink, but it leaves only when the
        // `blob` bytes handed over before it have gone: the path keeps the order it was given.
        let leaves = now.max(client.uplink_free_at_us.div_ceil(1000));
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
            let at = (leaves + u64::from(local.latency) + self.rng.between(0, u64::from(config.jitter_ms)))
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
            leaves + u64::from(local.latency) + self.rng.between(0, u64::from(config.jitter_ms))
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
        // What becomes of a `Program` from a joined peer: the client passes it up, drops it or
        // closes the link for it.
        let mut program = false;
        let decoded = if reliable {
            client.counters.reliable_rx_bytes += len;
            PeerReliable::decode(bytes).map(|message| {
                program = matches!(message, PeerReliable::Program { .. }) && core.is_joined(from_key);
                core.link_reliable(from_key, message, unix);
            })
        } else {
            client.counters.datagram_rx_bytes += len;
            client.counters.datagrams_rx += 1;
            PeerDatagram::decode(bytes).map(|message| core.link_datagram(from_key, message, unix))
        };
        if decoded.is_err() {
            core.link_protocol_error(from_key, unix);
            self.anomalies.decode_errors += 1;
        }
        let closed = program && !core.is_joined(from_key);
        let passed_up = client.counters.programs_rx;
        self.note(if reliable { b'R' } else { b'D' }, u64::from(to), u64::from(from), bytes);
        self.pump_client(to, if reliable { None } else { Some(sent_at) });
        if closed {
            self.anomalies.program_floods += 1;
            self.example(format!("client {to} closed its link to client {from}, which sent it too many programs"));
        } else if program && self.clients[to as usize].counters.programs_rx == passed_up {
            self.clients[to as usize].counters.programs_dropped += 1;
            self.record(to, What::ProgramDropped(ClientId(from)));
        }
    }

    /// `ContentOutput::SendBlob`: the transport takes one message for the link's `blob` channel,
    /// unless the link is not open or its queue is full, as `mv-rtc` does. What the message is
    /// is read here for the simulator's own account: who was served
    /// ([`TruthReport::served_strangers`]) and which requests are open
    /// ([`TruthReport::stray_requests`]).
    fn transport_send_blob(&mut self, c: u32, peer: PeerKey, bytes: Vec<u8>) {
        let cap = self.cfg.peer_link.blob_queue_cap;
        if bytes.len() > PeerBlob::MAX_LEN {
            self.anomalies.oversize_messages += 1;
        }
        let Some(p) = self.index_of(&peer) else { return };
        let message = PeerBlob::decode(&bytes);
        // The planted fault: the message leaves changed. The accounts below are of what the
        // content machine did, which is the message as it gave it.
        let bytes = message.as_ref().ok().and_then(|message| self.rotten(c, p, message)).unwrap_or(bytes);
        let theirs: Vec<BlobRef> = self.clients[p as usize].files.values().copied().collect();
        let client = &mut self.clients[c as usize];
        let state = client.links.entry(p).or_default();
        let joined = state.joined_at.is_some();
        let Some(local) = state.local.as_mut().filter(|local| matches!(local.state, LinkState::Open { .. })) else {
            self.anomalies.sends_without_link += 1;
            return;
        };
        if local.blob.queued + bytes.len() > cap {
            self.anomalies.blob_sends_refused += 1;
            self.example(format!("client {c}'s blob queue for client {p} is full: a message is lost"));
            return;
        }
        let (mut stranger, mut stray) = (false, false);
        match message {
            Ok(PeerBlob::GetHashes { id, blob }) => {
                let of_file = theirs.contains(&blob);
                local.blob.asked.insert(id, Asked { last: None, of_file });
                stray = !of_file && !client.visits_now.contains(&p);
            }
            Ok(PeerBlob::Get { id, blob, .. }) => {
                let of_file = theirs.contains(&blob);
                local.blob.asked.insert(id, Asked { last: Some(blob.chunk_count().saturating_sub(1)), of_file });
                stray = !of_file && !client.visits_now.contains(&p);
            }
            Ok(PeerBlob::Cancel { id }) => {
                local.blob.asked.remove(&id);
            }
            Ok(PeerBlob::Hashes { id, .. } | PeerBlob::Chunk { id, .. }) => {
                stranger = !(joined && (local.blob.of_file.contains(&id) || client.told_visitors.contains(&p)));
            }
            Ok(PeerBlob::Missing { .. }) => {}
            Err(_) => self.anomalies.decode_errors += 1,
        }
        local.blob.queued += bytes.len();
        local.blob.busy = true;
        client.counters.blob_tx_bytes += bytes.len() as u64;
        local.blob.waiting.push_back(bytes);
        client.blob_written.insert(p);
        if stranger {
            self.truth.report.served_strangers += 1;
            self.example(format!(
                "client {c} sent client {p}, which is not a joined visitor of its block, part of a blob"
            ));
        }
        if stray {
            self.truth.report.stray_requests += 1;
            self.example(format!("client {c} asked client {p}, whose block it does not visit, for a blob"));
        }
        self.blob_flush(c, p);
    }

    /// The fault [`ClientSpec::serving_rotten`] plants: what client `c` sends client `p` in place
    /// of `message`, if that is the `Hashes` or the first `Chunk` of a blob it serves rotten.
    /// The byte that is changed is the last of the blob's first chunk, and the values are those
    /// of the blob with that byte changed.
    fn rotten(&mut self, c: u32, p: u32, message: &PeerBlob) -> Option<Vec<u8>> {
        let client = &mut self.clients[c as usize];
        client.serves_rotten?;
        let rotting = &mut client.links.get_mut(&p)?.local.as_mut()?.blob.rotting;
        let turn = |chunk: &mut [u8]| chunk.last_mut().map(|last| *last ^= 1);
        match message {
            PeerBlob::Hashes { id, .. } => {
                let blob = rotting.remove(id)?;
                let mut bytes = client.content.as_ref()?.blob(&blob.hash)?.to_vec();
                turn(bytes.chunks_mut(BLOB_CHUNK_LEN).next()?)?;
                Some(PeerBlob::Hashes { id: *id, values: chunk_values(&bytes) }.encode())
            }
            PeerBlob::Chunk { id, index: 0, data } => {
                rotting.remove(id)?;
                let mut data = data.clone();
                turn(&mut data)?;
                Some(PeerBlob::Chunk { id: *id, index: 0, data }.encode())
            }
            _ => None,
        }
    }

    /// Hands the client's uplink as many of the messages waiting on the `blob` channel of its
    /// link to `p` as the window takes (see [`crate::PeerLinkConfig::blob_window_bytes`]). The
    /// uplink carries one message after the other, across all the client's links, in the order
    /// they were handed to it.
    fn blob_flush(&mut self, c: u32, p: u32) {
        let now = self.now;
        let config = self.cfg.peer_link;
        loop {
            let client = &mut self.clients[c as usize];
            let Some(local) = client.links.get_mut(&p).and_then(|state| state.local.as_mut()) else { return };
            let LinkState::Open { remote } = local.state else { return };
            let Some(len) = local.blob.waiting.front().map(Vec::len) else { return };
            if local.blob.on_path > 0 && local.blob.on_path + len > config.blob_window_bytes {
                return;
            }
            let bytes = local.blob.waiting.pop_front().expect("there is a message in front");
            local.blob.on_path += len;
            let (from_link, latency) = (local.id, u64::from(local.latency));
            let on_its_way = (len as u64 * 1_000_000).div_ceil(client.uplink_bytes_per_s);
            let sent_at_us = client.uplink_free_at_us.max(now * 1000) + on_its_way;
            client.uplink_free_at_us = sent_at_us;
            let arrives = sent_at_us.div_ceil(1000) + latency + self.rng.between(0, u64::from(config.jitter_ms));
            let last = self.clients[c as usize].links.get_mut(&p).and_then(|state| state.local.as_mut());
            let Some(local) = last else { return };
            let at = arrives.max(local.blob.last);
            local.blob.last = at;
            self.push(at, Ev::BlobRx { to: p, to_link: remote, from: c, from_link, bytes });
        }
    }

    /// A `blob` message arrives. The transport acknowledges it to the sender, and the driver
    /// hands it to the content machine if the sender is joined: what comes before a peer's
    /// valid `Hello` is ignored, and the client cannot do that for a channel it does not carry.
    fn blob_rx(&mut self, to: u32, to_link: u64, from: u32, from_link: u64, bytes: &[u8]) {
        let now = self.now;
        let from_key = self.clients[from as usize].key;
        let client = &mut self.clients[to as usize];
        let held = client.links.get_mut(&from).and_then(|state| state.local.as_mut());
        // Whatever was on its way to a link that has closed since is dropped.
        let Some(local) = held.filter(|local| local.id == to_link && matches!(local.state, LinkState::Open { .. }))
        else {
            return;
        };
        local.blob.busy = true;
        let message = PeerBlob::decode(bytes);
        if let Ok(PeerBlob::GetHashes { id, blob } | PeerBlob::Get { id, blob, .. }) = message
            && client.files.values().any(|file| *file == blob)
        {
            local.blob.of_file.insert(id);
        }
        match message {
            Ok(PeerBlob::Hashes { id, .. } | PeerBlob::Missing { id }) => {
                local.blob.asked.remove(&id);
            }
            Ok(PeerBlob::Chunk { id, index, .. })
                if local.blob.asked.get(&id).is_some_and(|asked| asked.last == Some(index)) =>
            {
                local.blob.asked.remove(&id);
            }
            // The planted fault: a client that serves rotten blobs notes which requests are
            // for them.
            Ok(PeerBlob::GetHashes { id, blob } | PeerBlob::Get { id, blob, .. })
                if client.serves_rotten.is_some_and(|which| which.applies_to(&blob)) =>
            {
                local.blob.rotting.insert(id, blob);
            }
            _ => {}
        }
        let latency = u64::from(local.latency);
        client.counters.blob_rx_bytes += bytes.len() as u64;
        let joined = client.core.as_ref().is_some_and(|core| core.is_joined(from_key));
        self.push(now + latency, Ev::BlobAcked { to: from, to_link: from_link, from: to, len: bytes.len() });
        self.note(b'L', u64::from(to), u64::from(from), bytes);
        if joined {
            self.tell_content(to, |content, unix| content.blob_received(from_key, bytes, unix));
        }
        self.pump_client(to, None);
    }

    /// The peer's transport has `len` more bytes of what this end sent on the `blob` channel.
    /// The window takes more of what waits, and if the queue has come down to its low mark from
    /// above, the content machine is told (`LinkEvent::BlobLow` of `mv-rtc`).
    fn blob_acked(&mut self, to: u32, to_link: u64, from: u32, len: usize) {
        let low_mark = self.cfg.peer_link.blob_low_mark;
        let from_key = self.clients[from as usize].key;
        let held = self.clients[to as usize].links.get_mut(&from).and_then(|state| state.local.as_mut());
        let Some(local) = held.filter(|local| local.id == to_link) else { return };
        let before = local.blob.queued;
        local.blob.on_path = local.blob.on_path.saturating_sub(len);
        local.blob.queued = before.saturating_sub(len);
        let queued = local.blob.queued;
        self.blob_flush(to, from);
        if before > low_mark && queued <= low_mark {
            self.tell_content(to, |content, unix| content.blob_backlog(from_key, queued, unix));
            self.pump_client(to, None);
        }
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
            client.core.is_none() && client.offline_since.is_some_and(|since| now.saturating_sub(since) <= ghost_after)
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
                        let apart = mv_proto::distance(position, self.clients[other as usize].position);
                        if apart <= reach && !self.walled(c, other) {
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
            // In a world with areas the two are to share a node by where they stand, and are held to it.
            let share_node = first
                .slots
                .iter()
                .any(|slot| self.reaches(a, slot.node).is_some() && self.reaches(b, slot.node).is_some())
                || self.expects_shared_node(a, b);
            let stable = first.stable_since.max(second.stable_since);
            let roomy = crowd[a as usize] <= cap && crowd[b as usize] <= cap;
            if !(apart < near_limit && share_node && roomy) || self.pair_properties(a, b).1 {
                continue;
            }
            let (since, mut counted) = self.truth.near.get(&(a, b)).copied().unwrap_or((now, false));
            let since = since.max(stable);
            if now.saturating_sub(since) >= settle {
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
                        now.saturating_sub(since)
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
        let visit_pairs = self.visit_pairs(&online);
        let mut far_next = BTreeMap::new();
        let mut ghosts_next = BTreeSet::new();
        for &c in &online {
            for &p in &joined[c as usize] {
                let (client, peer) = (&self.clients[c as usize], &self.clients[p as usize]);
                if peer.core.is_none() {
                    // A client whose node fell silent hears of nobody's end from it.
                    let after = ghost_after + self.unheard_ms(c);
                    if peer.offline_since.is_some_and(|since| now.saturating_sub(since) > after) {
                        if !self.truth.ghosts.contains(&(c, p)) {
                            self.truth.report.ghost_joins += 1;
                            self.example(format!("client {c} is still joined to client {p}, which is long gone"));
                        }
                        ghosts_next.insert((c, p));
                    }
                    continue;
                }
                let apart = mv_proto::distance(client.position, peer.position);
                // A visitor and its host are kept introduced however far apart their avatars are.
                let walled = self.walled(c, p);
                if apart <= far_limit && !walled || visit_pairs.contains(&(c.min(p), c.max(p))) {
                    continue;
                }
                let stable = client.stable_since.max(peer.stable_since);
                let (since, mut counted) = self.truth.far.get(&(c, p)).copied().unwrap_or((now, false));
                let since = since.max(stable);
                // A node that the peer came back without still has it where it was.
                let wrong = now.saturating_sub(since.max(peer.left_behind_until));
                if wrong >= settle + self.unheard_ms(c) && !counted {
                    counted = true;
                    self.truth.report.stale_joins += 1;
                    self.example(format!(
                        "client {c} is still joined to client {p}, {apart:.1} m away{} for {} ms",
                        if walled { " and behind a wall" } else { "" },
                        now.saturating_sub(since)
                    ));
                }
                far_next.insert((c, p), (since, counted));
            }
        }
        self.truth.far = far_next;
        self.truth.ghosts = ghosts_next;

        // Staleness by distance tier, and how many peers everyone has.
        let jitter = u64::from(self.cfg.peer_link.jitter_ms);
        let lossless = self.cfg.peer_link.loss <= 0.0;
        // What a host's upload rate lets it put on its uplink at once, and one message more:
        // see `TruthReport::poses_starved`.
        let upload = u64::from(self.cfg.content.upload_bytes_per_s).max(1);
        let largest = MAX_PEER_BLOB_LEN as u64;
        let mut starved = Vec::new();
        for &c in &online {
            let (mut receive, mut send, mut open) = (0u64, 0u64, 0u64);
            for (p, view) in &views[c as usize] {
                receive += u64::from(view.receive);
                send += u64::from(view.send);
                let (client, peer) = (&self.clients[c as usize], &self.clients[*p as usize]);
                let Some(state) = client.links.get(p) else { continue };
                let Some(local) = &state.local else { continue };
                let LinkState::Open { remote } = local.state else { continue };
                let id = local.id;
                open += 1;
                // Only a link that is alive at both ends says anything about the pose rate.
                let alive = peer
                    .links
                    .get(&c)
                    .and_then(|other| other.local.as_ref())
                    .filter(|other| other.id == remote && other.state == LinkState::Open { remote: id });
                let Some(other) = alive.filter(|_| view.joined) else { continue };
                let Some(since) = state.pose_sent_at.or(state.joined_at) else { continue };
                // While blobs flow on the link, the newest pose held is no older than the
                // interval its sender gave with it, the path, and what the sender's uplink may
                // hold in front of a pose. Before the first pose there is no interval to hold
                // the sender to but the slowest.
                let flows = |end: &BlobEnd| end.busy || end.queued > 0;
                // A host that sets its upload rate above its uplink is given no more for it: the
                // allowance is for one that keeps the rate under what it carries.
                let rate = upload.min(peer.uplink_bytes_per_s);
                let burst = (rate * UPLOAD_BURST_MS / 1000).max(largest) + largest;
                let behind_blobs = (burst * 1000).div_ceil(peer.uplink_bytes_per_s);
                let path = u64::from(local.latency) + jitter + behind_blobs;
                // One that stands still may have gone quiet. One that has moved since has said so
                // at its next step, and from when that can have arrived it is held to the
                // interval again.
                let rests = peer.rested_at.is_some_and(|at| now - at <= u64::from(self.cfg.step_ms) + path);
                if lossless && (flows(&local.blob) || flows(&other.blob)) {
                    let interval = match state.pose_sent_at {
                        Some(_) if rests => u64::from(state.pose_interval_ms.max(QUIET_INTERVAL_MS)),
                        Some(_) => u64::from(state.pose_interval_ms),
                        None => u64::from(POSE_INTERVAL_SLOWEST_MS),
                    };
                    let allowed = interval + path;
                    let age = now.saturating_sub(since);
                    if age > allowed {
                        starved.push((c, *p, age, allowed));
                    }
                }
                let apart = mv_proto::distance(client.position, peer.position);
                let tier = match (view.receive, apart) {
                    (false, _) => 3,
                    (true, _) if rests => 4,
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
            let signed_in = client.slots.iter().filter(|slot| slot.ready_since.is_some()).count();
            client.nodes_sum += signed_in as u64;
        }
        for node in &mut self.nodes {
            node.samples += 1;
            node.sessions_sum += node.core.as_ref().map_or(0, |core| core.stats().sessions) as u64;
        }

        let mut starved_next = BTreeSet::new();
        for (c, p, age, allowed) in starved {
            if !self.truth.poses_starved.contains(&(c, p)) {
                self.truth.report.poses_starved += 1;
                self.example(format!(
                    "client {c}'s newest pose of client {p} is {age} ms old while blobs flow between them: {allowed} ms is what the path explains"
                ));
            }
            starved_next.insert((c, p));
        }
        self.truth.poses_starved = starved_next;

        self.sample_presence(&online);
        self.sample_blocks(&online);
        self.sample_visits(&online);
        self.sample_visit_events(&online);
        self.sample_scenes(&online);
        for &c in &online {
            let ends = self.clients[c as usize].links.values_mut().filter_map(|state| state.local.as_mut());
            ends.for_each(|local| local.blob.busy = false);
        }

        let gap = u64::from(truth.sample_ms);
        let next = now + gap - gap / 4 + self.rng_sample.between(0, gap / 2);
        self.push(next.max(now + 1), Ev::Sample);
    }

    /// In a world with areas, holds every client that keeps connected what its client wants to being signed
    /// in to the nodes of the districts near where it truly stands. See [`TruthReport::nodes_missed`].
    fn sample_presence(&mut self, online: &[u32]) {
        let now = self.now;
        let settle = u64::from(self.cfg.truth.settle_ms);
        let radius = PRESENCE_M - 2.0 * self.cfg.truth.margin_m;
        let mut due = BTreeMap::new();
        let mut missed = Vec::new();
        for &c in online {
            let client = &self.clients[c as usize];
            if !client.follows_wanted() {
                continue;
            }
            for id in client.list.world.nodes_near([client.position[0], client.position[2]], radius) {
                let Some(NodeHandle(n)) = self.node_named(id) else { continue };
                let Some(slot) = client.slots.iter().find(|slot| slot.node == n) else { continue };
                // A node that is down, or that failed the client and is waited for, is not the areas' fault.
                if self.nodes[n as usize].core.is_none() || slot.failures > 0 || slot.retry_at.is_some() {
                    continue;
                }
                let (since, counted) = self.truth.presence_due.get(&(c, n)).copied().unwrap_or((now, false));
                let since = since.max(client.placed_at);
                let mut counted_now = false;
                if self.reaches(c, n).is_none() && now.saturating_sub(since) >= settle {
                    counted_now = true;
                    if !counted {
                        missed.push(format!(
                            "client {c} at {:?} has not been signed in to node {n}, of a district near it, for {} ms",
                            client.position,
                            now.saturating_sub(since)
                        ));
                    }
                }
                due.insert((c, n), (since, counted_now));
            }
        }
        self.truth.presence_due = due;
        self.truth.report.nodes_missed += missed.len() as u64;
        for example in missed {
            self.example(example);
        }
    }

    /// Whether clients `a` and `b`, which keep connected what their clients want in a world with areas, are
    /// both to be signed in to a node that arbitrates the district `a` stands in, by where they truly are:
    /// one that is up and that neither failed to reach and waits to try again. Two that are near each
    /// other each want the nodes of both their districts.
    fn expects_shared_node(&self, a: u32, b: u32) -> bool {
        let (first, second) = (&self.clients[a as usize], &self.clients[b as usize]);
        if !first.follows_wanted() || !second.follows_wanted() || first.list.world != second.list.world {
            return false;
        }
        let district = District::at(first.position);
        let Some(arbiters) = first.list.world.district_nodes(district) else { return false };
        let healthy = |client: &SimClient, n: u16| {
            client.slots.iter().any(|slot| slot.node == n && slot.failures == 0 && slot.retry_at.is_none())
        };
        [Some(arbiters.first), arbiters.second]
            .into_iter()
            .flatten()
            .filter_map(|id| self.node_named(id))
            .any(|NodeHandle(n)| self.nodes[n as usize].core.is_some() && healthy(first, n) && healthy(second, n))
    }

    /// Since when messages pass between client `c` and node `n` in a session, if they do. A client
    /// whose node vanished takes itself to be signed in for a while longer, and is not.
    fn reaches(&self, c: u32, n: u16) -> Option<u64> {
        let slot = self.clients[c as usize].slots.iter().find(|slot| slot.node == n)?;
        let alive = slot.conn.and_then(|id| self.conns.get(&id)).is_some_and(|conn| conn.node_open);
        slot.ready_since.filter(|_| alive)
    }

    /// Whether a wall keeps two clients apart, however near they are: they are in no room together, and every
    /// node takes their sign-in.
    fn walled(&self, a: u32, b: u32) -> bool {
        let rooms = |c: u32| self.clients[c as usize].core.as_ref().map(Client::rooms);
        let (Some(a), Some(b)) = (rooms(a), rooms(b)) else { return false };
        let meet = a.street && b.street || a.block.is_some() && a.block == b.block;
        !meet && self.nodes.iter().all(|node| node.newest >= mv_proto::NODE_VERSION_OLDEST)
    }

    /// How much longer than otherwise client `c` may go on believing what was so: while it takes a
    /// node for alive that is not, the time after which it gives up a silent one.
    fn unheard_ms(&self, c: u32) -> u64 {
        let silent = |slot: &Slot| slot.ready_since.is_some() && self.reaches(c, slot.node).is_none();
        if self.clients[c as usize].slots.iter().any(silent) { u64::from(NODE_SILENT_MS) } else { 0 }
    }

    /// The nodes that hold the claim of client `h`'s live `block`, the district's first before its second, each
    /// with the time since when it has been bound to.
    ///
    /// The client's own account tells of the first ([`Hosting::first`]). Where that holds the
    /// block the second does too, unless somebody else had the ground there or the host came
    /// back to it only now: then the host asks it again after [`CLAIM_RETRY_MS`].
    ///
    /// While a list is being taken, a node that decides over the district by the host's list may not do so by
    /// its own yet, and the host asks it again every [`CLAIM_NOT_OWNER_RETRY_MS`]. One that the host's list
    /// had for the district before holds the block for [`WORLD_GRACE_MS`] more, if it has been signed in to
    /// and the block has been the same all the while. It comes last.
    fn holders(&self, h: u32, block: &Block) -> Vec<(u16, u64)> {
        let host = &self.clients[h as usize];
        let district = block.bounds.district();
        let Some(nodes) = host.list.world.district_nodes(district) else { return Vec::new() };
        let first_holds = host.core.as_ref().and_then(Client::hosting).is_some_and(|hosting| hosting.first);
        let wait = if first_holds { CLAIM_RETRY_MS } else { 0 };
        let present = [first_holds.then_some((nodes.first, 0)), nodes.second.map(|id| (id, wait))];
        let mut holders: Vec<(u16, u64)> = present
            .into_iter()
            .flatten()
            .filter_map(|(id, wait)| {
                let NodeHandle(n) = self.node_named(id)?;
                // It grants the claim only if it arbitrates the district by its own list too.
                let list = &self.nodes[n as usize].list;
                let mut since = self.reaches(h, n).filter(|_| list.arbitrates(id, district))?;
                if !host.list.arbitrated(id, district) {
                    since = since.max(host.list.since);
                }
                if !list.arbitrated(id, district) && id != nodes.first {
                    since = since.max(list.since + CLAIM_NOT_OWNER_RETRY_MS);
                }
                Some((n, since + wait))
            })
            .collect();
        let before = host.list.before.district_nodes(district).into_iter();
        let before = before.flat_map(|nodes| [Some(nodes.first), nodes.second]).flatten();
        let until = host.list.since + WORLD_GRACE_MS;
        let keeps = |id: NodeId| {
            let NodeHandle(n) = self.node_named(id).filter(|_| !nodes.includes(id) && self.now < until)?;
            let (node, since) = (&self.nodes[n as usize].list, self.reaches(h, n)?);
            let held = node.arbitrates(id, district) || node.arbitrated(id, district);
            let held = held && since.max(host.hosting_changed_at) < host.list.since;
            held.then_some((n, since + CLAIM_RETRY_MS))
        };
        holders.extend(before.filter_map(keeps));
        holders
    }

    /// The blocks that are live, each by its own host's account, by host.
    fn live_blocks(&self, online: &[u32]) -> BTreeMap<u32, Block> {
        online
            .iter()
            .filter_map(|&c| {
                let client = &self.clients[c as usize];
                let hosting = client.core.as_ref()?.hosting().filter(|hosting| hosting.live)?;
                let block = Block {
                    host: client.key,
                    owner: client.identity,
                    bounds: hosting.bounds,
                    max_visitors: hosting.max_visitors,
                };
                Some((c, block))
            })
            .collect()
    }

    /// The visitors of each block that has any, by host, each by the visitor's own account.
    fn visitors_by_host(&self, online: &[u32]) -> BTreeMap<u32, BTreeSet<u32>> {
        let mut visiting: BTreeMap<u32, BTreeSet<u32>> = BTreeMap::new();
        for &c in online {
            let Some(core) = &self.clients[c as usize].core else { continue };
            for visit in core.visits() {
                if visit.status == VisitStatus::Visiting
                    && let Some(h) = self.index_of(&visit.host)
                {
                    visiting.entry(h).or_default().insert(c);
                }
            }
        }
        visiting
    }

    /// The visitors of the block `h` hosts, by the host's account.
    fn visitors_listed(&self, h: u32) -> BTreeSet<u32> {
        let listed = self.clients[h as usize].core.as_ref().map(Client::visitors).unwrap_or_default();
        listed.iter().filter_map(|key| self.index_of(key)).collect()
    }

    /// Every pair of a visitor and its host, by either's account, the lower index first.
    fn visit_pairs(&self, online: &[u32]) -> BTreeSet<(u32, u32)> {
        let mut pairs = BTreeSet::new();
        for (h, visitors) in self.visitors_by_host(online) {
            pairs.extend(visitors.into_iter().map(|c| (c.min(h), c.max(h))));
        }
        for &h in online {
            pairs.extend(self.visitors_listed(h).into_iter().map(|c| (c.min(h), c.max(h))));
        }
        pairs
    }

    /// Whether what `holder` holds about the claim or visits of client `of`, which has been wrong
    /// since `since`, has been so for longer than it may.
    ///
    /// While that client is online it may for the settling time. After it left cleanly its nodes
    /// dropped its session at once and say so by their next flush. After it vanished they keep its
    /// claim and its places as a visitor until the session runs out, and one that it came back
    /// without does so even then. While it waits for one node to have its say about a new claim, the
    /// other may have granted it and tell of it. And a `holder` whose node is silent holds on to what
    /// that one said last until it gives it up.
    fn wrong_too_long(&self, since: u64, of: u32, holder: u32) -> bool {
        let client = &self.clients[of as usize];
        let settle = u64::from(self.cfg.truth.settle_ms);
        let flush = u64::from(self.cfg.node.flush_interval_ms);
        let gone = match (&client.core, client.left_cleanly) {
            (Some(core), _) if core.hosting().is_some_and(|hosting| !hosting.live) => {
                CLAIM_AWAY_MS + CLAIM_UNANSWERED_MS
            }
            (Some(_), _) => 0,
            (None, true) => flush,
            (None, false) => u64::from(self.cfg.node.session.session_ttl_ms) + flush,
        };
        self.now.saturating_sub(since.max(client.left_behind_until)) >= gone + settle + self.unheard_ms(holder)
    }

    /// Checks each client's visits and visitors as its events alone add them up against what its
    /// state machine shows. See [`TruthReport::unbalanced_visit_events`].
    fn sample_visit_events(&mut self, online: &[u32]) {
        let mut off = Vec::new();
        for &c in online {
            let client = &self.clients[c as usize];
            let Some(core) = &client.core else { continue };
            // A visit that is asked for or waits to be asked for has not been reported yet.
            let visits: BTreeMap<u32, VisitStatus> = core
                .visits()
                .iter()
                .filter(|visit| matches!(visit.status, VisitStatus::Visiting | VisitStatus::Refused(_)))
                .filter_map(|visit| Some((self.index_of(&visit.host)?, visit.status)))
                .collect();
            let agrees = visits == client.told_visits && self.visitors_listed(c) == client.told_visitors;
            if !agrees && !client.visit_events_off {
                off.push(format!(
                    "client {c}: events say its visits are {:?} and its visitors {:?}, its client shows {visits:?} and {:?}",
                    client.told_visits,
                    client.told_visitors,
                    self.visitors_listed(c)
                ));
            }
            self.clients[c as usize].visit_events_off = !agrees;
        }
        for text in off {
            self.unbalanced_visit(text);
        }
    }

    /// Whether client `c` holds exactly the scene host `h` serves, whole: its content machine
    /// shows the host's manifest as complete and its cache holds the manifest and every blob it
    /// lists. For a host that serves nothing: whether the client shows no scene for it.
    fn holds_scene_of(&self, c: u32, h: u32) -> bool {
        let (client, host) = (&self.clients[c as usize], &self.clients[h as usize]);
        let Some(content) = &client.content else { return false };
        let view = content.scenes().into_iter().find(|view| view.host == host.key);
        match (&host.serving, view) {
            (None, view) => view.is_none(),
            (Some(_), None) => false,
            (Some(serving), Some(view)) => {
                view.manifest == serving.manifest
                    && view.status == SceneStatus::Complete
                    && content.has_blob(&serving.manifest)
                    && serving.blobs.iter().all(|blob| content.has_blob(blob))
            }
        }
    }

    /// How long `host` takes to send the scene it serves to one visitor that holds nothing of
    /// it, while it serves `sharers` visitors at once (one, if none is given), in milliseconds.
    /// Nothing, for a host that serves nothing. It is the longer of two times, and a third:
    ///
    /// * What the upload takes. It is the slower of the host's uplink and its upload rate, and
    ///   the host shares it a message at a time: before each message for this visitor, each of
    ///   the others may be sent one, of up to a chunk. So a scene of many small blobs is sent
    ///   no sooner to a visitor among others than one of as many whole chunks.
    /// * What the window takes: one window of the `blob` channel for each round trip of
    ///   `latency` milliseconds each way.
    /// * A round trip for every `MAX_BLOB_REQUESTS` requests, since a visitor has no more open
    ///   at a time. A visitor that is alone takes the time for many small blobs from these.
    ///
    /// A fetch can be held up by the upload and by the window in turn, and then takes up to
    /// the two together: the caller allows twice this time, which covers it.
    fn fetch_time_ms(&self, host: &SimClient, sharers: usize, latency: u32) -> u64 {
        let Some(serving) = &host.serving else { return 0 };
        let upload = u64::from(self.cfg.content.upload_bytes_per_s).max(1).min(host.uplink_bytes_per_s);
        let others = sharers.max(1) as u64 - 1;
        let by_upload = (serving.bytes + serving.answers * others * BLOB_CHUNK_LEN as u64) * 1000 / upload;
        let round_trip = (2 * u64::from(latency) + u64::from(self.cfg.peer_link.jitter_ms)).max(1);
        let by_window = serving.bytes * round_trip / (self.cfg.peer_link.blob_window_bytes as u64).max(1);
        by_upload.max(by_window) + serving.requests.div_ceil(MAX_BLOB_REQUESTS as u64) * round_trip
    }

    /// Checks what every visitor holds of its host's scene against what the host serves. See
    /// [`TruthReport::scenes_missing`] and [`TruthReport::scenes_stale`].
    fn sample_scenes(&mut self, online: &[u32]) {
        let now = self.now;
        let settle = u64::from(self.cfg.truth.settle_ms);
        let live = self.live_blocks(online);
        let visiting = self.visitors_by_host(online);
        let (mut due, mut sharing) = (BTreeMap::new(), BTreeMap::new());
        let (mut missing, mut stale, mut checked) = (Vec::new(), Vec::new(), 0);
        for &h in live.keys() {
            let host = &self.clients[h as usize];
            let Some(visitors) = visiting.get(&h) else { continue };
            let listed = self.visitors_listed(h);
            for &c in visitors.intersection(&listed) {
                let client = &self.clients[c as usize];
                let joined_since = |me: &SimClient, other: u32| me.links.get(&other).and_then(|state| state.joined_at);
                let (Some(mine), Some(theirs)) = (joined_since(client, h), joined_since(host, c)) else { continue };
                let (began, was_counted) = self.truth.scenes_due.get(&(c, h)).copied().unwrap_or((now, false));
                // The time counts from when the two were last joined and the scene last changed.
                let since = began.max(mine).max(theirs).max(host.scene_changed_at);
                // The host's upload was shared by the visitors it listed in that time, and
                // the samples saw as many of them as this.
                let before = self.truth.scene_sharers.get(&(c, h)).copied().filter(|_| since == began);
                let sharers = before.unwrap_or(0).max(listed.len());
                sharing.insert((c, h), sharers);
                let bytes = host.serving.as_ref().map_or(0, |serving| serving.bytes);
                let latency = self.pair_properties_uncached(c, h).0;
                let allowed = settle + 2 * self.fetch_time_ms(host, sharers, latency);
                let mut counted = false;
                if now.saturating_sub(since) >= allowed {
                    checked += 1;
                    counted = !self.holds_scene_of(c, h);
                    if counted && !was_counted {
                        let shown = client
                            .content
                            .as_ref()
                            .and_then(|content| content.scenes().into_iter().find(|view| view.host == host.key));
                        let served = host.serving.as_ref().map(|serving| serving.manifest);
                        let text = format!(
                            "client {c} has been a joined visitor of client {h}'s block for {} ms and does not hold its scene of {bytes} bytes: it shows {shown:?}",
                            now.saturating_sub(since)
                        );
                        // Another scene than the host's is a stale one; the host's own, not
                        // whole yet, or none at all where there is one, is a missing one.
                        match shown {
                            Some(view) if Some(view.manifest) != served => stale.push(text),
                            _ => missing.push(text),
                        }
                    }
                }
                due.insert((c, h), (since, counted));
            }
        }
        self.truth.scenes_due = due;
        self.truth.scene_sharers = sharing;
        self.truth.scenes_checked += checked;
        self.truth.report.scenes_missing += missing.len() as u64;
        self.truth.report.scenes_stale += stale.len() as u64;
        for example in missing.into_iter().chain(stale) {
            self.example(example);
        }
    }

    /// Checks who visits which block against the truth: no block has more visitors than its
    /// host serves, host and visitor agree and are linked, everybody near a block with room
    /// visits it, and nobody visits one that is gone or far. See the five visit counts of
    /// [`TruthReport`].
    fn sample_visits(&mut self, online: &[u32]) {
        let now = self.now;
        let settle = u64::from(self.cfg.truth.settle_ms);
        let margin = self.cfg.truth.visit_margin_m;
        let config = self.cfg.client;
        let ask_again = settle + u64::from(config.visit_retry_ms);
        let max_visits = config.max_visits.min(mv_proto::MAX_VISITS);

        let live = self.live_blocks(online);
        let visiting = self.visitors_by_host(online);
        let truth = &self.truth;
        if live.is_empty() && visiting.is_empty() && truth.visitor_mismatches.is_empty() {
            self.truth.over_cap.clear();
            self.truth.visits_due.clear();
            self.truth.visit_ghosts.clear();
            self.truth.visits_unlinked.clear();
            return;
        }
        let nobody = BTreeSet::new();
        let listed: BTreeMap<u32, BTreeSet<u32>> = live.keys().map(|&h| (h, self.visitors_listed(h))).collect();
        // `(since, counted)` as it was at the last sample, or as it starts now.
        let entry = |map: &BTreeMap<(u32, u32), (u64, bool)>, key| map.get(&key).copied().unwrap_or((now, false));

        let (mut over_cap, mut mismatches, mut due, mut ghosts, mut unlinked) =
            (BTreeMap::new(), BTreeMap::new(), BTreeMap::new(), BTreeMap::new(), BTreeMap::new());
        let (mut crowded, mut mismatched, mut missing, mut ghostly, mut apart) =
            (Vec::new(), Vec::new(), Vec::new(), Vec::new(), Vec::new());
        let joined_to = |me: u32, other: u32| {
            let key = self.clients[other as usize].key;
            let peers = self.clients[me as usize].core.as_ref().map(Client::peers).unwrap_or_default();
            peers.iter().any(|view| view.peer == key && view.joined)
        };

        for (&h, block) in &live {
            let host = &self.clients[h as usize];
            let visitors = visiting.get(&h).unwrap_or(&nobody);

            // No more visitors than the host serves, at each node that holds the block: they do not
            // talk to each other, so two of them may have let in different clients.
            let holders = self.holders(h, block).len().max(1);
            if visitors.len() > usize::from(block.max_visitors) * holders {
                let (since, mut counted) = truth.over_cap.get(&h).copied().unwrap_or((now, false));
                if now.saturating_sub(since) >= settle && !counted {
                    counted = true;
                    crowded.push(format!(
                        "client {h}'s block serves {} visitors at each of {holders} nodes and {} clients say they are visitors: {visitors:?}",
                        block.max_visitors,
                        visitors.len()
                    ));
                }
                over_cap.insert(h, (since, counted));
            }

            // The host and each client agree on who is a visitor.
            for &c in listed[&h].symmetric_difference(visitors) {
                let (since, mut counted) = entry(&truth.visitor_mismatches, (h, c));
                // A visitor that vanished keeps its place until its session at the node runs out,
                // or until it is back and signs in again, which counts from when it came back.
                // One that left cleanly gave its place up as it went.
                let visitor = &self.clients[c as usize];
                let since = since.max(host.hosting_changed_at).max(visitor.stable_since);
                let too_long = self.wrong_too_long(since, c, h) && self.wrong_too_long(since, h, c);
                if too_long && !counted {
                    counted = true;
                    let (by_host, by_client) = (listed[&h].contains(&c), visitors.contains(&c));
                    mismatched.push(format!(
                        "client {c} a visitor of client {h}'s block: the host says {by_host}, the client {by_client}, for {} ms",
                        now.saturating_sub(since)
                    ));
                }
                mismatches.insert((h, c), (since, counted));
            }

            // A visitor and its host hold a link: that is what the visit is for.
            for &c in listed[&h].intersection(visitors) {
                if self.pair_properties_uncached(h, c).1 || (joined_to(h, c) && joined_to(c, h)) {
                    continue;
                }
                let (since, mut counted) = entry(&truth.visits_unlinked, (h, c));
                if now.saturating_sub(since) >= settle && !counted {
                    counted = true;
                    apart.push(format!(
                        "client {c} has been a visitor of client {h}'s block for {} ms and the two are not joined",
                        now.saturating_sub(since)
                    ));
                }
                unlinked.insert((h, c), (since, counted));
            }
        }

        // Everybody near a block that has room for it is a visitor.
        for &c in online {
            let client = &self.clients[c as usize];
            let Some(core) = &client.core else { continue };
            let shown = core.blocks();
            let apart = |block: &Block| block.bounds.distance_to(client.position);
            // A client visits the nearest few of the blocks it is shown, and with more in reach
            // than it may visit, which ones is its own choice (it prefers those it holds). So it
            // is held to nothing then. What it is shown counts as well as what is live: a block
            // whose host vanished is shown until the host's session runs out, and takes a place.
            let reach = client.farthest_visit_m(&config) + margin;
            let in_reach: BTreeSet<PeerKey> = live
                .values()
                .chain(&shown)
                .filter(|block| block.host != client.key && apart(block) <= reach)
                .map(|block| block.host)
                .collect();
            if in_reach.is_empty() || in_reach.len() > max_visits {
                continue;
            }
            let statuses = core.visits();
            for (&h, block) in &live {
                let visitors = visiting.get(&h).unwrap_or(&nobody);
                let is_visitor = visitors.contains(&c);
                let taken = visitors.len().max(listed[&h].len());
                let room = is_visitor || taken < usize::from(block.max_visitors);
                if h == c || apart(block) > config.visit_enter_m - margin || !room || !shown.contains(block) {
                    continue;
                }
                let (since, was_counted) = entry(&truth.visits_due, (c, h));
                let since = since.max(client.stable_since).max(self.clients[h as usize].hosting_changed_at);
                // A client asks the moment it is near a block it is shown, and the node answers
                // at once, so the settling time is enough. It may wait `visit_retry_ms` first in
                // three cases, and the simulator can tell each: the node refused it (its status is
                // `Refused`, also while it asks again), the node ended its visit or it asked this
                // host a moment ago (`Waiting`), or it reported one of the two so lately that the
                // visit it then asked for is still on its way.
                let status = statuses.iter().find(|visit| visit.host == block.host).map(|visit| visit.status);
                let waits = matches!(status, Some(VisitStatus::Refused(_) | VisitStatus::Waiting))
                    || client.visit_set_back.get(&h).is_some_and(|at| now - at < ask_again);
                // It may have asked a node that will never answer.
                let allowed = if waits { ask_again } else { settle } + self.unheard_ms(c);
                let mut counted = false;
                if now.saturating_sub(since) >= allowed {
                    counted = !is_visitor;
                    if counted && !was_counted {
                        missing.push(format!(
                            "client {c} has been {:.1} m from client {h}'s block, which has room, for {} ms and is not a visitor ({status:?})",
                            apart(block),
                            now.saturating_sub(since)
                        ));
                    }
                }
                due.insert((c, h), (since, counted));
            }
        }

        // Nobody is a visitor of a block that is gone or that it has gone away from.
        for (&h, visitors) in &visiting {
            let host = &self.clients[h as usize];
            for &c in visitors {
                let client = &self.clients[c as usize];
                let reach = client.farthest_visit_m(&config) + margin;
                if live.get(&h).is_some_and(|block| block.bounds.distance_to(client.position) <= reach) {
                    continue;
                }
                let (since, mut counted) = entry(&truth.visit_ghosts, (c, h));
                let since = since.max(client.stable_since).max(host.hosting_changed_at);
                // A host that vanished keeps its claim until its session at the node runs out.
                // One that left cleanly gave it up as it went.
                if self.wrong_too_long(since, h, c) && !counted {
                    counted = true;
                    ghostly.push(format!(
                        "client {c} still says it is a visitor of client {h}'s block, wrong for {} ms",
                        now.saturating_sub(since)
                    ));
                }
                ghosts.insert((c, h), (since, counted));
            }
        }

        self.truth.over_cap = over_cap;
        self.truth.visitor_mismatches = mismatches;
        self.truth.visits_due = due;
        self.truth.visit_ghosts = ghosts;
        self.truth.visits_unlinked = unlinked;
        self.truth.report.visits_unlinked += apart.len() as u64;
        self.truth.report.visitors_over_cap += crowded.len() as u64;
        self.truth.report.visitor_mismatches += mismatched.len() as u64;
        self.truth.report.visits_missing += missing.len() as u64;
        self.truth.report.visit_ghosts += ghostly.len() as u64;
        for example in crowded.into_iter().chain(mismatched).chain(missing).chain(ghostly).chain(apart) {
            self.example(example);
        }
    }

    /// Checks what the clients say about blocks against the truth: no two live blocks share
    /// ground, everybody in view of a block is shown it, and nobody is shown one that is not
    /// there. See the three block counts of [`TruthReport`].
    fn sample_blocks(&mut self, online: &[u32]) {
        let now = self.now;
        let settle = u64::from(self.cfg.truth.settle_ms);
        let margin = self.cfg.truth.margin_m;
        let reach = i64::from(self.cfg.node.block_view_cells);

        let live = self.live_blocks(online);
        if live.is_empty()
            && self.truth.block_ghosts.is_empty()
            && online
                .iter()
                .all(|&c| self.clients[c as usize].core.as_ref().is_none_or(|core| core.blocks().is_empty()))
        {
            self.truth.block_overlaps.clear();
            self.truth.blocks_due.clear();
            return;
        }

        // No two of them share ground, by the rules of the world as it stands.
        let world = self.world();
        let mut overlaps = BTreeMap::new();
        for (&a, first) in &live {
            for (&b, second) in live.range(a + 1..) {
                if world.clear(&first.bounds, &second.bounds) {
                    continue;
                }
                let (since, mut counted) = self.truth.block_overlaps.get(&(a, b)).copied().unwrap_or((now, false));
                if now.saturating_sub(since) >= settle && !counted {
                    counted = true;
                    self.truth.report.block_overlaps += 1;
                    let (first, second) = (first.bounds, second.bounds);
                    self.example(format!("clients {a} and {b} both host live blocks, at {first:?} and {second:?}"));
                }
                overlaps.insert((a, b), (since, counted));
            }
        }
        self.truth.block_overlaps = overlaps;

        let in_view = |from: Cell, of: &BlockBounds| {
            let (first, last) = of.cells();
            let off = |at: i32, first: i32, last: i32| i64::from(at.abs_diff(at.clamp(first, last)));
            off(from.x, first.x, last.x) <= reach && off(from.z, first.z, last.z) <= reach
        };
        let mut due = BTreeMap::new();
        let mut ghosts = BTreeMap::new();
        let (mut unseen, mut ghostly) = (Vec::new(), Vec::new());
        for &c in online {
            let client = &self.clients[c as usize];
            let Some(core) = &client.core else { continue };
            let shown = core.blocks();
            let stands_in = Cell::at(client.position);
            // A client close to a cell line may be on either side of it as far as its node knows.
            let from_line = |value: f32| {
                let into = value.rem_euclid(CELL_SIZE_M as f32);
                into.min(CELL_SIZE_M as f32 - into)
            };
            let clear_of_lines = from_line(client.position[0]) > margin && from_line(client.position[2]) > margin;
            let stable = client.stable_since;

            // Shown every live block in view, as it is, as long as it is signed in to a node that
            // holds it. While there is always one such node it is shown the block without a break,
            // whichever of the two that is: losing the other excuses nothing.
            for (&h, block) in &live {
                if h == c || !clear_of_lines || !in_view(stands_in, &block.bounds) {
                    continue;
                }
                // Where the district's nodes list different hosts on the same ground, the first is
                // believed, and what the second says of it is not shown.
                let first = client
                    .list
                    .world
                    .district_nodes(block.bounds.district())
                    .and_then(|nodes| self.node_named(nodes.first));
                let contested = first.is_some_and(|NodeHandle(first)| {
                    self.reaches(c, first).is_some()
                        && live.iter().any(|(&other, rival)| {
                            other != h
                                && !rival.bounds.clear_of(&block.bounds)
                                && self.holders(other, rival).iter().any(|&(n, _)| n == first)
                        })
                });
                let told = self
                    .holders(h, block)
                    .into_iter()
                    .filter(|&(n, _)| !contested || first == Some(NodeHandle(n)))
                    .filter_map(|(n, since)| Some(since.max(self.reaches(c, n)?)))
                    .min();
                let Some(told) = told else { continue };
                let (began, was_counted) = self.truth.blocks_due.get(&(c, h)).copied().unwrap_or((now, false));
                let since = began.max(told).max(client.placed_at).max(self.clients[h as usize].hosting_changed_at);
                let mut counted = false;
                if now.saturating_sub(since) >= settle {
                    counted = !shown.contains(block);
                    if counted && !was_counted {
                        let bounds = block.bounds;
                        unseen.push(format!(
                            "client {c} has been in view of client {h}'s block at {bounds:?} for {} ms and is not shown it",
                            now.saturating_sub(since)
                        ));
                    }
                }
                due.insert((c, h), (began, counted));
            }

            // Shown nothing that is gone, changed or out of view.
            for block in &shown {
                let Some(h) = self.index_of(&block.host) else { continue };
                let host = &self.clients[h as usize];
                let out_of_view = clear_of_lines && !in_view(stands_in, &block.bounds);
                if live.get(&h) == Some(block) && !out_of_view {
                    continue;
                }
                let (since, mut counted) = self.truth.block_ghosts.get(&(c, h)).copied().unwrap_or((now, false));
                let since = since.max(stable).max(host.hosting_changed_at);
                // A host that vanished keeps its claim until its session at the node runs out.
                // One that left cleanly gave it up as it went, and the node says so at its flush.
                if self.wrong_too_long(since, h, c) && !counted {
                    counted = true;
                    let bounds = block.bounds;
                    ghostly.push(format!(
                        "client {c} is still shown client {h}'s block at {bounds:?}, wrong for {} ms",
                        now.saturating_sub(since)
                    ));
                }
                ghosts.insert((c, h), (since, counted));
            }
        }
        self.truth.blocks_due = due;
        self.truth.block_ghosts = ghosts;
        self.truth.report.blocks_unseen += unseen.len() as u64;
        self.truth.report.block_ghosts += ghostly.len() as u64;
        for example in unseen.into_iter().chain(ghostly) {
            self.example(example);
        }
    }
}

impl SimClient {
    /// Whether it keeps connected the nodes its client wants: in a world with areas, unless it was told
    /// which nodes to connect to.
    fn follows_wanted(&self) -> bool {
        self.connects_to.is_none() && !self.list.world.is_plain()
    }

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
            Movement::WalkAndRest { min, size, speed, rest_ms } => {
                // Where it starts it has arrived already, and walks on at once.
                if now < self.rests_until {
                    return;
                }
                if self.position == self.target {
                    self.target = [
                        self.rng.range_f32(min[0], min[0] + size),
                        self.position[1],
                        self.rng.range_f32(min[1], min[1] + size),
                    ];
                }
                if self.walk_towards_target(speed, dt) {
                    self.rests_until = now + u64::from(rest_ms);
                }
            }
            Movement::Fidget => {
                self.velocity = [0.0; 3];
                self.aside = !self.aside;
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
                    self.placed_at = now;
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

    /// Keeps count of how long it has stood still, now that it is in this pose.
    fn note_rest(&mut self, pose: Pose, now: u64) {
        let parts = |pose: &Pose| {
            let hands = [pose.left_hand, pose.right_hand].map(|hand| hand.map(|hand| hand.position));
            [Some(pose.position), Some(pose.head.position), hands[0], hands[1]]
        };
        let near = |(was, is): (Option<Vec3>, Option<Vec3>)| match (was, is) {
            (Some(was), Some(is)) => mv_proto::distance(was, is) <= STILL_M,
            (was, is) => was == is,
        };
        if !parts(&self.stood_in).into_iter().zip(parts(&pose)).all(near) {
            (self.stood_in, self.moved_at) = (pose, now);
        }
        if now - self.moved_at >= QUIET_AFTER_MS {
            self.rested_at = Some(now);
        }
    }

    /// The farthest it can be from a block it visits: the distance at which a visit is left, and
    /// as much more as it goes in the time ahead for which a client asks for visits (see
    /// [`VISIT_AHEAD_S`]).
    fn farthest_visit_m(&self, config: &ClientConfig) -> f32 {
        let speed = match self.movement {
            Movement::RandomWalk { speed, .. }
            | Movement::WalkAndRest { speed, .. }
            | Movement::Patrol { speed, .. } => speed,
            Movement::Still | Movement::Fidget | Movement::Teleport { .. } => 0.0,
        };
        config.visit_leave_m + speed * VISIT_AHEAD_S
    }

    /// The pose for where the client stands: a head above its feet, and two hands if they are tracked.
    fn pose(&self) -> Pose {
        let [x, y, z] = self.position;
        let x = if self.aside { x + FIDGET_M } else { x };
        let hand = |side: f32| self.tracked_hands.then(|| Transform::at([x + side, y + 1.1, z]));
        Pose {
            position: self.position,
            velocity: self.velocity,
            head: Transform::at([x, y + 1.7, z]),
            left_hand: hand(-0.25),
            right_hand: hand(0.25),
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

    /// The block it hosts or is trying to host, by its own client's account.
    pub fn hosting(&self) -> Option<Hosting> {
        self.state().core.as_ref()?.hosting()
    }

    /// The previews of buildings it is shown, by the corners of their boxes, with the bytes of each.
    pub fn previews(&self) -> BTreeMap<[i32; 2], usize> {
        self.state().previews.clone()
    }

    /// The blocks near and far that its client told of ([`ClientSpec::knowing_blocks`]), by the corners of their boxes.
    pub fn far_blocks(&self) -> BTreeMap<[i32; 2], (BlockBounds, Look)> {
        self.state().far.clone()
    }

    /// The names of the avatar files it wanted ([`Action::WantAvatar`]) and got.
    pub fn avatars(&self) -> BTreeSet<[u8; 32]> {
        self.state().avatars.clone()
    }

    /// Compressed drawings delivered to this viewer.
    pub fn drawings_received(&self) -> usize {
        self.state().drawings_received
    }

    /// The blocks of others it is shown, sorted by host.
    pub fn blocks(&self) -> Vec<Block> {
        self.state().core.as_ref().map(Client::blocks).unwrap_or_default()
    }

    /// The blocks it visits, is asking to visit or waits to ask for, by its own client's
    /// account, sorted by host.
    pub fn visits(&self) -> Vec<VisitView> {
        self.state().core.as_ref().map(Client::visits).unwrap_or_default()
    }

    /// The visitors of the block it hosts, by its own client's account, sorted by key.
    pub fn visitors(&self) -> Vec<PeerKey> {
        self.state().core.as_ref().map(Client::visitors).unwrap_or_default()
    }

    /// The manifest of the scene its content machine has in force for the block it hosts.
    pub fn serving(&self) -> Option<BlobRef> {
        self.state().content.as_ref()?.scene()
    }

    /// What its content machine shows of the scenes of the hosts it visits, sorted by host's
    /// key: `Content::scenes`. Empty while offline.
    pub fn scenes(&self) -> Vec<SceneView> {
        self.state().content.as_ref().map(Content::scenes).unwrap_or_default()
    }

    /// What its content machine shows of the scene of `host`, if it fetches or holds one.
    pub fn scene_of(&self, host: ClientId) -> Option<SceneView> {
        let key = self.sim.clients[host.0 as usize].key;
        self.scenes().into_iter().find(|view| view.host == key)
    }

    /// Whether it holds exactly the scene `host` serves, whole: its content machine shows the
    /// host's manifest as complete, and its cache holds the manifest and every blob it lists.
    /// For a host that serves nothing: whether it shows no scene for it. This is what the truth
    /// checks hold a visitor to (see [`TruthReport::scenes_missing`]).
    pub fn holds_scene_of(&self, host: ClientId) -> bool {
        self.sim.holds_scene_of(self.index, host.0)
    }

    /// How many bytes of blobs its content machine's cache holds.
    pub fn cache_len(&self) -> u64 {
        self.state().content.as_ref().map_or(0, Content::cache_len)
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
        self.state().slots.iter().any(|slot| slot.node == node.0 && slot.ready_since.is_some())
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
            sections: state.sections,
            scenes: state.scenes,
            programs: state.programs,
            programs_sent: state.programs_sent,
            joined: state.joined_at.is_some(),
            link_open: matches!(state.local, Some(LocalLink { state: LinkState::Open { .. }, .. })),
            pose_age_ms: state.pose_sent_at.map(|sent_at| self.sim.now - sent_at),
        }
    }
}
