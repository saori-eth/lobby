//! One bot: a client state machine, its node connections, its peer links and the loop that drives
//! them.

use std::collections::{HashMap, HashSet};
use std::future::{Future, poll_fn};
use std::io;
use std::net::{IpAddr, SocketAddr};
use std::pin::{Pin, pin};
use std::sync::Arc;
use std::task::Poll;
use std::time::Duration;

use mv_client_core::{
    Client, ClientConfig, ClientEvent, ClientOutput, NodeLostReason, NodeSlot, RelayEvent, Sight, VisitStatus,
    VisitView,
};
use mv_content::{Content, ContentConfig, ContentEvent, ContentOutput, SceneView};
use mv_proto::mv_identity::{Bytes32, DeviceIdentity, DevicePublicKey, IdentityId, RootKey};
use mv_proto::{
    BlobRef, Block, BlockBounds, ByeReason, MAX_NODE_MESSAGE_LEN, MAX_PEER_BLOB_LEN, Message, NodeId, NodeToClient,
    PeerDatagram, PeerKey, PeerReliable, RelayClass, SOCKET_VERSION, World,
};
use mv_rtc::{BLOB_LOW_MARK, BLOB_QUEUE_CAP, LinkEvent, Links, MAX_BLOB_MESSAGE_LEN, RtcConfig};
use tokio::sync::{mpsc, oneshot};
use tokio::task::JoinHandle;
use tokio::time::Instant;

use crate::clock::Clock;
use crate::hosting::{HostPlan, bounds_around};
use crate::links::{PeerLinks, Signalled};
use crate::movement::{Movement, Mover, Rng};
use crate::relayed::{Relayed, Sent};
use crate::stats::{BotEvent, BotStats, LeftCause, LogEntry, Pass, PeerInfo, Shared};

/// The mark the content machine is given for a link's `blob` channel
/// ([`ContentConfig::backlog_high_bytes`]): it writes to a link only while its count of what the
/// transport has queued there is at most this many bytes. It is the transport's low mark, so
/// that the machine stops where `mv-rtc` says the link has run low, and is always told when to
/// go on.
const BLOB_BACKLOG_HIGH: usize = BLOB_LOW_MARK;

// `mv-content` and `mv-rtc` do not know each other, so what the one expects of the other is held
// together here, where both are used.
const _: () = {
    assert!(MAX_PEER_BLOB_LEN <= MAX_BLOB_MESSAGE_LEN, "the transport takes the machine's largest message");
    assert!(BLOB_BACKLOG_HIGH <= u32::MAX as usize, "the mark fits the machine's configuration");
    assert!(
        BLOB_BACKLOG_HIGH >= BLOB_LOW_MARK,
        "a mark under the low mark stops the machine where the transport never reports the queue low"
    );
    // The machine writes while its count is at most the mark, so a queue holds at most the mark,
    // one message of the largest size and a few small ones. Counted as two of the largest, that
    // must fit under the cap: a write the transport refuses for want of room costs the peer its
    // link (see `Driver::act_for_content`).
    assert!(
        BLOB_BACKLOG_HIGH + 2 * MAX_BLOB_MESSAGE_LEN <= BLOB_QUEUE_CAP,
        "a mark this near the transport's cap has the machine write past the cap"
    );
};

/// A node a bot connects to: the name its operator publishes and where it listens.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct NodeAddr {
    /// The node's name. A node that answers with another name is not signed in to.
    pub id: NodeId,
    /// Where it listens, as `ws://host:port`.
    pub url: String,
}

impl NodeAddr {
    /// Reads `<64 hex digits>@ws://host:port`.
    pub fn parse(text: &str) -> Result<Self, String> {
        let (id, url) = text.split_once('@').ok_or("a node is written <64 hex digits>@ws://host:port")?;
        let id = parse_hex32(id).ok_or("a node's name is 64 hex digits")?;
        if !url.starts_with("ws://") {
            return Err("a node's address starts with ws://".into());
        }
        Ok(Self { id: NodeId(Bytes32(id)), url: url.to_owned() })
    }
}

/// A scene given in memory: the manifest a host publishes and the bytes of blobs it lists. It is
/// the only thing a bot serves in its block ([`BotConfig::scene`], [`BotHandle::set_scene`]).
#[derive(Clone, Debug, PartialEq)]
pub struct MemoryScene {
    /// The manifest. [`Manifest::encode`](mv_proto::Manifest::encode) must accept it.
    pub manifest: mv_proto::Manifest,
    /// The bytes of the blobs the manifest lists, in any order. Each must be one the manifest lists,
    /// and each the manifest lists must be here, unless the bot holds it from the scene in force.
    pub blobs: Vec<Vec<u8>>,
}

/// How one bot is set up.
#[derive(Clone, Debug)]
pub struct BotConfig {
    /// The nodes to connect to. The bot keeps a connection to each that its client wants
    /// ([`Client::wanted_nodes`]), which in the world with no areas it is given is each of them.
    ///
    /// They are taken to be the world's whole list of nodes, with no areas, which decides two things (see
    /// [`Client::set_world`]): at which two nodes the bot claims its block, and whose word about a block it
    /// takes. A bot given a list that lacks two or more of a world's nodes may work out two wrong nodes for
    /// a cell, and then drops the blocks there as listed by nodes that do not arbitrate them.
    pub nodes: Vec<NodeAddr>,
    /// With `index`, decides the bot's identity, device key and path. See [`bot_identity`].
    pub seed: u64,
    /// Which bot of the seed this is.
    pub index: u32,
    /// How the bot moves.
    pub movement: Movement,
    /// How the bot hosts a block, if it does.
    pub hosting: Option<HostPlan>,
    /// The scene the bot holds from its start, given in memory: it is in force before the bot
    /// connects to anything, and [`BotHandle::set_scene`] puts another in its place. It is served to
    /// the visitors of the bot's block, so only a hosting bot has anybody to serve it to. Without
    /// one, and until it is given one, the block has no content.
    pub scene: Option<MemoryScene>,
    /// Whether the bot is in rooms as a page and a host's program are: one that hosts is in its own block alone, and any
    /// other the inside of the block it visits while it stands in its box. Otherwise it is on the street always,
    /// like a page that draws no insides.
    pub rooms: bool,
    /// Whether the bot looks at the skyline as a page does, and gives a preview of its block if it hosts one.
    pub skyline: bool,
    /// Use WebRTC for every link. By default only standalone hosts use WebRTC.
    pub direct: bool,
    /// Where to bind the UDP socket peer links use. Port 0 lets the system choose.
    pub rtc_bind: SocketAddr,
    /// The address peers are told to send to, if the one `mv-rtc` would guess is wrong.
    pub rtc_advertise: Option<IpAddr>,
    /// The client state machine's own timing choices.
    pub client: ClientConfig,
    /// How long the bot's certificate is valid, counted from when it starts.
    pub cert_lifetime: Duration,
    /// The longest the bot goes without moving and handing the client a new pose. It moves more often than
    /// this whenever something else wakes it, and always just before the client sends a pose. At least a
    /// millisecond.
    pub pose_step: Duration,
    /// The wait before the first attempt to reconnect to a node. It doubles with every attempt
    /// that fails, up to `reconnect_max`, and each wait is varied by a quarter either way so that
    /// many bots do not return to a node in the same instant. At least 10 milliseconds. A node of
    /// an older version is tried again at once, in that version.
    pub reconnect_min: Duration,
    /// The longest wait between two attempts to reconnect to a node.
    pub reconnect_max: Duration,
}

impl BotConfig {
    /// A bot that stands at the origin, with the usual timing: a certificate for 24 hours, a pose
    /// ten times a second, reconnects after half a second doubling to ten. Links bind to
    /// 127.0.0.1, which suits bots and peers on one machine.
    pub fn new(nodes: Vec<NodeAddr>, seed: u64, index: u32) -> Self {
        Self {
            nodes,
            seed,
            index,
            movement: Movement::Stand { at: [0.0, 0.0] },
            hosting: None,
            scene: None,
            rooms: false,
            skyline: false,
            direct: false,
            rtc_bind: "127.0.0.1:0".parse().expect("a valid address"),
            rtc_advertise: None,
            client: ClientConfig::default(),
            cert_lifetime: Duration::from_secs(24 * 60 * 60),
            pose_step: Duration::from_millis(100),
            reconnect_min: Duration::from_millis(500),
            reconnect_max: Duration::from_secs(10),
        }
    }
}

/// The identity of bot `index` of `seed`: its root key and its device key both follow from the
/// two numbers, so a run can be repeated and a test can know whom to expect.
///
/// The certificate is valid until `not_after_ms` (Unix milliseconds). The identity and the device
/// key do not depend on it.
pub fn bot_identity(seed: u64, index: u32, not_after_ms: u64) -> DeviceIdentity {
    let (root_seed, device_seed) = bot_seeds(seed, index);
    RootKey::from_seed(&root_seed).device(&device_seed, not_after_ms)
}

/// The two secrets the identity of bot `index` of `seed` is made from: the seed of its root key and
/// the seed of its device key, in that order. [`bot_identity`] is made from these and from nothing
/// else, so a program that is given them, as a host is by its key file, is the same identity and
/// the same device as the bot.
pub fn bot_seeds(seed: u64, index: u32) -> ([u8; 32], [u8; 32]) {
    let mut material = [0u8; 12];
    material[..8].copy_from_slice(&seed.to_le_bytes());
    material[8..].copy_from_slice(&index.to_le_bytes());
    let root_seed = blake3::derive_key("mv/bot/root-seed/v1", &material);
    let device_seed = blake3::derive_key("mv/bot/device-seed/v1", &material);
    (root_seed, device_seed)
}

/// How a bot disappears without saying goodbye. See [`BotHandle::vanish`].
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Vanish {
    /// As when its process is killed: the connections to nodes are closed by the system, and
    /// peers hear nothing more on their links.
    Killed,
    /// As when its network goes away: nothing is closed and nothing is said. Nodes and peers are
    /// left to notice the silence.
    Silent,
}

/// What a handle asks its bot to do.
enum Command {
    Move(Movement),
    Blob([u8; 32], oneshot::Sender<Option<Vec<u8>>>),
    Scene(MemoryScene, oneshot::Sender<Result<BlobRef, mv_content::SetSceneError>>),
    Stop,
    Vanish(Vanish),
}

/// A running bot. Dropping the handle makes the bot leave in the background; [`BotHandle::stop`]
/// waits for it.
pub struct BotHandle {
    key: PeerKey,
    identity: IdentityId,
    index: u32,
    rtc_addr: SocketAddr,
    shared: Arc<Shared>,
    commands: mpsc::UnboundedSender<Command>,
    task: JoinHandle<()>,
}

impl BotHandle {
    /// The bot's name among peers: its device public key.
    pub fn key(&self) -> PeerKey {
        self.key
    }

    /// The identity the bot acts for.
    pub fn identity(&self) -> IdentityId {
        self.identity
    }

    /// Which bot of its seed this is.
    pub fn index(&self) -> u32 {
        self.index
    }

    /// The UDP address the bot's peer links use.
    pub fn rtc_addr(&self) -> SocketAddr {
        self.rtc_addr
    }

    /// The bot's counters, as of the last thing it did.
    ///
    /// Everything a handle shows is written in one go, at the end of each pass of the bot's loop: a list,
    /// the counters that go with it and the log entry that tells of the change appear together. The bot's
    /// task has no way to write a part of it. So whoever waits for one of them and then reads another
    /// finds that the second tells at least of what the first did.
    pub fn stats(&self) -> BotStats {
        self.shared.read().stats
    }

    /// Every peer the bot is introduced to, sorted by key, as of its last step or the last time a
    /// peer joined or left.
    pub fn peers(&self) -> Vec<PeerInfo> {
        self.shared.read().peers.clone()
    }

    /// The peers that are joined now.
    pub fn joined(&self) -> Vec<PeerInfo> {
        self.shared.read().peers.iter().filter(|peer| peer.joined).cloned().collect()
    }

    /// What happened to the bot, oldest first: sign-ins, lost nodes, peers joining and leaving,
    /// what became of its claims and its visits, and visitors coming and going. Only the newest
    /// few thousand entries are kept.
    pub fn log(&self) -> Vec<LogEntry> {
        self.shared.read().log.iter().copied().collect()
    }

    /// Where the bot's avatar stands, as of its last step.
    pub fn position(&self) -> [f32; 3] {
        self.shared.read().position
    }

    /// The box of the bot's block, while it is live.
    pub fn hosting(&self) -> Option<BlockBounds> {
        self.shared.read().hosting
    }

    /// The blocks of others the nodes list for this bot, sorted by host.
    pub fn blocks(&self) -> Vec<Block> {
        self.shared.read().blocks.clone()
    }

    /// The blocks the bot visits, is asking to visit or waits to ask for, sorted by host, as of its
    /// last step or the last time its log grew or a block came or went. The bot is a visitor of those
    /// whose status is [`VisitStatus::Visiting`]. One that is [`VisitStatus::Waiting`] the client asks
    /// for by itself when it may: it asks any one host at most once in
    /// [`ClientConfig::visit_retry_ms`].
    pub fn visits(&self) -> Vec<VisitView> {
        self.shared.read().visits.clone()
    }

    /// The visitors of the bot's own block, sorted by key.
    pub fn visitors(&self) -> Vec<PeerKey> {
        self.shared.read().visitors.clone()
    }

    /// The manifest of the scene in force for the bot's own block: the scene it was last given in
    /// memory. `None` if it was given none.
    pub fn scene(&self) -> Option<BlobRef> {
        self.shared.read().scene
    }

    /// The scene of every block the bot visits whose host is joined and has named one, sorted by
    /// host: which manifest the host named, and how much of it the bot holds.
    pub fn scenes(&self) -> Vec<SceneView> {
        self.shared.read().scenes.clone()
    }

    /// The bytes of a blob the bot holds whole and checked, by its name: one of its own scene, or
    /// one it fetched from a block it visited. `None` if it does not hold it, or has stopped.
    ///
    /// The bot's task answers this between two passes of its loop, so the answer tells at least of
    /// everything the handle showed before the call.
    pub async fn blob(&self, hash: [u8; 32]) -> Option<Vec<u8>> {
        let (reply, answer) = oneshot::channel();
        self.commands.send(Command::Blob(hash, reply)).ok()?;
        answer.await.ok()?
    }

    /// Puts a scene given in memory in force for the bot's own block, in place of the one before,
    /// and returns the name of its manifest. Every visitor is pointed at the new scene, and fetches
    /// of it only what it does not hold. A blob the scene before listed need not be given again.
    ///
    /// When this returns the handle shows the scene: [`BotHandle::scene`] names it, and the log
    /// says [`BotEvent::SceneLoaded`] if it is another scene than the one before.
    ///
    /// Fails with nothing changed if the content machine does not take the scene
    /// ([`Content::set_scene`]), and if the bot has stopped.
    pub async fn set_scene(&self, scene: MemoryScene) -> io::Result<BlobRef> {
        let stopped = || io::Error::new(io::ErrorKind::NotConnected, "the bot has stopped");
        let (reply, answer) = oneshot::channel();
        self.commands.send(Command::Scene(scene, reply)).map_err(|_| stopped())?;
        let put = answer.await.map_err(|_| stopped())?;
        put.map_err(|error| io::Error::new(io::ErrorKind::InvalidInput, error))
    }

    /// Changes how the bot moves. See [`Movement`].
    pub fn set_movement(&self, movement: Movement) {
        let _ = self.commands.send(Command::Move(movement));
    }

    /// Makes the bot leave: it says Bye to every node, closes every link, waits until that is
    /// sent, and ends. Returns its final counters.
    pub async fn stop(self) -> BotStats {
        let _ = self.commands.send(Command::Stop);
        let _ = self.task.await;
        self.shared.read().stats
    }

    /// Ends the bot's task where it stands. Everything it holds is dropped, as when a program
    /// ends without leaving: connections to nodes close without a Bye, and `mv-rtc` says its
    /// goodbye on every link as it is dropped.
    pub async fn abort(self) {
        self.task.abort();
        let _ = self.task.await;
    }

    /// Makes the bot disappear without any goodbye, and returns once it has. See [`Vanish`].
    ///
    /// The bot's UDP socket is deliberately never closed, and after [`Vanish::Silent`] neither
    /// are its node connections: this is for tests of what the others notice.
    pub async fn vanish(self, how: Vanish) {
        let _ = self.commands.send(Command::Vanish(how));
        let _ = self.task.await;
    }
}

/// Starts bots.
pub struct Bot;

impl Bot {
    /// Starts a bot on a task of its own. Must be called inside a tokio runtime.
    ///
    /// The bot's identity is derived and its UDP socket bound before this returns; connecting to
    /// the nodes happens on the task, and is retried for as long as the bot runs.
    ///
    /// Fails if the UDP socket cannot be bound, and if the content machine does not take the scene
    /// the bot is given in memory ([`BotConfig::scene`]).
    pub async fn spawn(mut config: BotConfig) -> io::Result<BotHandle> {
        // A step or a wait of no time at all would spin the bot's loop.
        config.pose_step = config.pose_step.max(Duration::from_millis(1));
        config.reconnect_min = config.reconnect_min.max(Duration::from_millis(10));
        let clock = Clock::new();
        let lifetime_ms = u64::try_from(config.cert_lifetime.as_millis()).unwrap_or(u64::MAX);
        let identity = bot_identity(config.seed, config.index, clock.now_ms().saturating_add(lifetime_ms));
        let links = Links::bind(RtcConfig {
            bind: config.rtc_bind,
            advertise: config.rtc_advertise,
            // The client decides when to give an attempt up. This only has to be longer.
            connect_timeout: Duration::from_millis(u64::from(config.client.link_timeout_ms)) + Duration::from_secs(5),
        })
        .await?;
        let rtc_addr = links.local_addr();
        // An offer kept for the client's next attempt is used after the client's retry delay.
        let keep_offers_for = Duration::from_millis(u64::from(config.client.link_retry_ms)) + Duration::from_secs(3);
        let (key, id, index) = (identity.key.public(), identity.id(), config.index);

        // The path and the reconnect jitter differ from bot to bot but follow from the seed.
        let mut rng = Rng::new(config.seed ^ (u64::from(config.index) + 1).wrapping_mul(0x9e37_79b9_7f4a_7c15));
        let mover = Mover::new(config.movement, rng.next_u64());
        let position = mover.pose().position;
        let nodes = config
            .nodes
            .iter()
            .map(|addr| NodeLink {
                addr: addr.clone(),
                conn: Conn::Waiting { until: Instant::now() },
                wait: config.reconnect_min,
                was_ready: false,
                lost: None,
                unwanted_since: None,
            })
            .collect();

        let shared = Arc::new(Shared::default());
        let (commands, inbox) = mpsc::unbounded_channel();
        // The nodes the bot is given are taken to be the world's whole list.
        let mut client = Client::new(config.client, identity);
        if config.skyline && config.hosting.is_some() {
            // As many solids as a preview may have.
            client.set_facade([0, 128, 255, 63, 0, 255].repeat(mv_proto::Facade::MAX_BYTES / 6));
        } else if config.skyline {
            client.watch_skyline(mv_proto::Facade::RADIUS);
        }
        client.set_world(World::plain(config.nodes.iter().map(|node| node.id).collect()));
        let content = ContentConfig { backlog_high_bytes: BLOB_BACKLOG_HIGH as u32, ..ContentConfig::default() };
        // The bot's task keeps the configuration, and has no use for a second copy of the scene's bytes.
        let scene = config.scene.take();
        let mut driver = Driver {
            client,
            content: Content::new(content),
            host: config.hosting.map(|plan| Host { plan, state: HostState::Packed { until: Instant::now() } }),
            clock,
            links: PeerLinks::new(links, keep_offers_for),
            relayed: Relayed::default(),
            nodes,
            mover,
            position,
            rng,
            next_step: Instant::now(),
            moved_at: Instant::now(),
            joined: HashSet::new(),
            poses_from: HashMap::new(),
            stats: BotStats::default(),
            to_log: Vec::new(),
            lists_changed: true,
            blocks_changed: false,
            scenes_changed: false,
            shared: shared.clone(),
            config,
        };
        // In force before the task's first pass, which shows it to the handle.
        if let Some(scene) = scene {
            driver.put_scene(scene).map_err(|error| io::Error::new(io::ErrorKind::InvalidInput, error))?;
        }
        let task = tokio::spawn(driver.run(inbox));
        Ok(BotHandle { key, identity: id, index, rtc_addr, shared, commands, task })
    }
}

/// One of a bot's node connections and what it takes to keep it.
struct NodeLink {
    addr: NodeAddr,
    conn: Conn,
    /// The wait before the next attempt to connect, before jitter.
    wait: Duration,
    /// Whether this slot has ever been signed in.
    was_ready: bool,
    /// Why the client reported this slot lost, until what follows from it is settled: another
    /// attempt, or none.
    lost: Option<NodeLostReason>,
    /// Since when the client has not wanted this node ([`Client::wanted_nodes`]). The bot does not connect
    /// to it meanwhile, and closes the connection it has after [`KEEP_UNWANTED`].
    unwanted_since: Option<Instant>,
}

/// For how long the bot keeps a connection to a node the client no longer wants, so that one that walks
/// along the edge of an area does not connect and close again and again.
const KEEP_UNWANTED: Duration = Duration::from_secs(30);

/// Where a node connection stands.
enum Conn {
    /// Not connected. Try (again) at `until`.
    Waiting { until: Instant },
    /// An attempt to connect is running.
    Connecting(Attempt),
    /// Connected.
    Up(mv_ws::Client),
    /// Given up for good: the node said another connection of this device replaced this one.
    Retired,
}

/// A running attempt to connect to a node. Dropping it stops the attempt.
struct Attempt(JoinHandle<io::Result<mv_ws::Client>>);

impl Drop for Attempt {
    fn drop(&mut self) {
        self.0.abort();
    }
}

/// Something a node connection did.
enum NodeInput {
    Connected(usize, io::Result<mv_ws::Client>),
    Frame(usize, Vec<u8>),
    Closed(usize),
}

/// What the bot was acting on when the client produced an output. It tells a peer that left
/// because of a node from one that left because of its link.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Acting {
    /// A message from a node.
    NodeMessage,
    /// A node connection that ended.
    NodeClosed,
    /// A link the transport reported closed.
    LinkClosed,
    /// Something a peer sent on a link.
    LinkMessage,
    /// The passing of time, or the bot's own movement.
    Time,
    /// The bot leaving.
    Leave,
}

/// What has happened so far while acting on one batch of the client's outputs.
struct Round {
    acting: Acting,
    /// A node was lost in this round: peers that leave after it left because of it.
    node_lost: bool,
    /// A peer whose link was closed in this round because it offered again.
    started_over: Option<PeerKey>,
    /// The peers whose links the bot closed in this round for an error on the `blob` channel.
    link_errors: Vec<PeerKey>,
}

/// A hosting bot's plan and where it has got to with it.
struct Host {
    plan: HostPlan,
    state: HostState,
}

/// Where a hosting bot stands with its block.
#[derive(Clone, Copy)]
enum HostState {
    /// It has none, and claims one at `until`.
    Packed { until: Instant },
    /// A claim is with the client and not answered.
    Asking,
    /// Its block is live, and is packed up at `until` if that is set.
    Live { until: Option<Instant> },
}

/// Everything one bot's task owns.
struct Driver {
    config: BotConfig,
    client: Client,
    /// What is in blocks: the scene the bot serves in its own, and what it fetches of those it
    /// visits. It runs beside the client, and [`Driver::act`] carries between the two.
    content: Content,
    /// What the bot is doing about its block, if it hosts.
    host: Option<Host>,
    clock: Clock,
    /// Direct links to standalone hosts, and to all peers with [`BotConfig::direct`].
    links: PeerLinks,
    /// The links through nodes, without [`BotConfig::direct`].
    relayed: Relayed,
    nodes: Vec<NodeLink>,
    mover: Mover,
    /// Where the avatar stands.
    position: [f32; 3],
    rng: Rng,
    /// When the bot next moves if nothing wakes it sooner.
    next_step: Instant,
    /// When the bot last moved.
    moved_at: Instant,
    /// Peers joined now, by the client's events.
    joined: HashSet<PeerKey>,
    /// Poses received from each joined peer since it joined.
    poses_from: HashMap<PeerKey, u64>,
    /// The counters. Those that say "now" are worked out when the handle is shown them. See
    /// [`Driver::publish`].
    stats: BotStats,
    /// What happened since the handle was last shown anything, oldest first: the log entries it has not
    /// been given yet.
    to_log: Vec<LogEntry>,
    /// Whether the peers, the visits and the visitors the handle lists may be out of date.
    lists_changed: bool,
    /// Whether the blocks the handle lists are out of date.
    blocks_changed: bool,
    /// Whether the scenes the handle lists may be out of date.
    scenes_changed: bool,
    shared: Arc<Shared>,
}

/// The shortest time worth moving the avatar for. Over less, the distance walked is too small for the
/// velocity worked out from it to be exact.
const MOVE_MIN: Duration = Duration::from_millis(2);

/// The longest time the avatar is moved for in one go.
const MOVE_MAX: Duration = Duration::from_secs(1);

impl Driver {
    async fn run(mut self, mut inbox: mpsc::UnboundedReceiver<Command>) {
        loop {
            let now = self.clock.now_ms();
            self.follow_wanted(now);
            self.connect_where_due();
            self.advance(now);
            self.host(now);
            self.client.tick(now);
            self.content.tick(now);
            self.act(Acting::Time);
            self.publish();

            let wake = self.next_wake();
            tokio::select! {
                command = inbox.recv() => match command {
                    Some(Command::Move(movement)) => {
                        self.mover.set(movement);
                        // The next pass of the loop moves it, so a jump is announced at once.
                    }
                    Some(Command::Blob(hash, reply)) => {
                        // The handle that asked may be gone by now.
                        let _ = reply.send(self.content.blob(&hash).map(<[u8]>::to_vec));
                    }
                    Some(Command::Scene(scene, reply)) => {
                        let put = self.put_scene(scene);
                        // The visitors are pointed at it and the handle is shown it before the
                        // handle is answered, so whoever asked finds it in force.
                        self.act(Acting::Time);
                        self.publish();
                        let _ = reply.send(put);
                    }
                    // A handle that was dropped leaves no way to stop the bot later, so it stops now.
                    Some(Command::Stop) | None => return self.leave().await,
                    Some(Command::Vanish(how)) => return self.vanish(how),
                },
                event = self.links.next_event() => self.on_link_event(event),
                input = next_node_input(&mut self.nodes) => self.on_node_input(input),
                () = tokio::time::sleep_until(wake) => {}
            }
        }
    }

    /// When the loop must run again if nothing else happens: the next deadline of the client or of
    /// the content machine, the next step, the next attempt to connect to a node, or what the
    /// hosting plan makes due next.
    fn next_wake(&self) -> Instant {
        let now = Instant::now();
        let mut wake = self.next_step;
        for deadline_ms in [self.client.next_deadline_ms(), self.content.next_deadline_ms()].into_iter().flatten() {
            wake = wake.min(now + Duration::from_millis(deadline_ms.saturating_sub(self.clock.now_ms())));
        }
        for node in &self.nodes {
            match (&node.conn, node.unwanted_since) {
                (Conn::Waiting { until }, None) => wake = wake.min(*until),
                (Conn::Connecting(_) | Conn::Up(_), Some(since)) => wake = wake.min(since + KEEP_UNWANTED),
                _ => {}
            }
        }
        if let Some(Host { state: HostState::Packed { until } | HostState::Live { until: Some(until) }, .. }) =
            self.host
        {
            wake = wake.min(until);
        }
        wake
    }

    /// Does what a hosting bot's plan makes due: claims a box around where the bot stands, or
    /// packs its block up.
    fn host(&mut self, now_ms: u64) {
        let Some(host) = &mut self.host else { return };
        let now = Instant::now();
        match host.state {
            HostState::Packed { until } if now >= until => {
                let plan = host.plan;
                let mut pick = |[low, high]: [u16; 2]| self.rng.between(f32::from(low), f32::from(high) + 1.0) as u16;
                let (size, height) = ([pick(plan.side), pick(plan.side)], pick(plan.height));
                let bounds = bounds_around(self.mover.at(), size, height);
                host.state = HostState::Asking;
                self.client.claim(bounds, plan.max_visitors, now_ms);
            }
            HostState::Live { until: Some(until) } if now >= until => {
                host.state = HostState::Packed { until: now + host.plan.packed_for };
                // The client reports nothing about the block itself, only each visitor as having left.
                self.client.release(now_ms);
            }
            HostState::Packed { .. } | HostState::Asking | HostState::Live { .. } => {}
        }
    }

    /// Puts a scene given in memory in force as the block's scene, and returns the name of its
    /// manifest: the content machine points every visitor at it. It is counted and logged as a
    /// scene loaded if it is another than the one in force. A scene the content machine does not
    /// take changes nothing.
    fn put_scene(&mut self, scene: MemoryScene) -> Result<BlobRef, mv_content::SetSceneError> {
        let before = self.content.scene();
        let manifest = self.content.set_scene(&scene.manifest, scene.blobs, self.clock.now_ms())?;
        if before != Some(manifest) {
            self.stats.scene_loads += 1;
            // Whom the bot serves is counted with the lists.
            (self.scenes_changed, self.lists_changed) = (true, true);
            self.to_log.push(LogEntry { at: std::time::Instant::now(), event: BotEvent::SceneLoaded { manifest } });
        }
        Ok(manifest)
    }

    /// Moves the avatar to where it has walked by now and hands the client its pose.
    ///
    /// This runs on every pass of the loop, and the loop wakes for each of the client's deadlines, so a pose
    /// the client sends says where the avatar is at that moment: the position is read when it is sent. It
    /// matters: a bot that moved on a timer of its own, every 100 ms, and sent every 125 ms had three poses
    /// in four carry one step and the fourth carry two, which a viewer sees as the avatar slowing and then
    /// jolting forward.
    fn advance(&mut self, now_ms: u64) {
        let now = Instant::now();
        let elapsed = now.duration_since(self.moved_at);
        if elapsed < MOVE_MIN {
            return;
        }
        self.moved_at = now;
        // A bot that fell far behind does not make up for the time it lost.
        let pose = self.mover.step(elapsed.min(MOVE_MAX).as_secs_f32());
        self.client.set_pose(pose, now_ms);
        self.position = pose.position;
        if self.config.rooms {
            self.look(now_ms);
        }
        // The client introduces peers, and asks to visit a block the avatar has come near, without
        // reporting an event. So the lists the handle shows are also brought up to date once a step, and
        // no more often than that: they are costly to build.
        if now >= self.next_step {
            self.next_step = now + self.config.pose_step;
            self.lists_changed = true;
        }
    }

    /// Tells the client what the bot sees. See [`BotConfig::rooms`].
    fn look(&mut self, now_ms: u64) {
        let sight = if self.config.hosting.is_some() {
            Sight::OwnBlock
        } else {
            let position = self.position;
            let inside = |block: &&Block| block.bounds.contains(position) && self.client.is_visiting(block.host);
            self.client.blocks().iter().find(inside).map_or(Sight::Street, |block| Sight::Inside(block.host))
        };
        self.client.set_sight(sight, now_ms);
    }

    /// Notes which nodes the client wants now, and closes the connection to each that it has not wanted
    /// for [`KEEP_UNWANTED`]. In a world with no areas, which is all the bot is given, it wants all of them.
    fn follow_wanted(&mut self, now_ms: u64) {
        let wanted = self.client.wanted_nodes();
        let now = Instant::now();
        for index in 0..self.nodes.len() {
            let node = &mut self.nodes[index];
            if wanted.contains(&node.addr.id) {
                node.unwanted_since = None;
                continue;
            }
            let since = *node.unwanted_since.get_or_insert(now);
            if now < since + KEEP_UNWANTED || !matches!(node.conn, Conn::Connecting(_) | Conn::Up(_)) {
                continue;
            }
            // Dropping the attempt or the connection ends it. Only one that is up is the client's.
            let was_up = matches!(std::mem::replace(&mut node.conn, Conn::Waiting { until: now }), Conn::Up(_));
            node.lost = None;
            if was_up {
                self.client.node_disconnected(slot(index), now_ms);
                self.act(Acting::NodeClosed);
            }
        }
    }

    /// Starts connecting to every node that is wanted and whose wait is over.
    fn connect_where_due(&mut self) {
        let now = Instant::now();
        for node in &mut self.nodes {
            if node.unwanted_since.is_none() && matches!(node.conn, Conn::Waiting { until } if until <= now) {
                let config = mv_ws::ClientConfig::new(node.addr.url.clone(), MAX_NODE_MESSAGE_LEN);
                node.conn = Conn::Connecting(Attempt(tokio::spawn(mv_ws::Client::connect(config))));
            }
        }
    }

    /// Puts a node connection back to waiting, for longer each time until a sign-in succeeds. A node
    /// that is only of an older version has not failed: the client offers that version next, so the
    /// bot connects again at once, and the wait stays as it was.
    fn reconnect_later(&mut self, index: usize) {
        let node = &mut self.nodes[index];
        if node.lost.take() == Some(NodeLostReason::Older) {
            node.conn = Conn::Waiting { until: Instant::now() };
            return;
        }
        let jittered = node.wait.mul_f32(self.rng.between(0.75, 1.25));
        node.conn = Conn::Waiting { until: Instant::now() + jittered };
        node.wait = (node.wait * 2).min(self.config.reconnect_max.max(self.config.reconnect_min));
    }

    fn on_node_input(&mut self, input: NodeInput) {
        let now = self.clock.now_ms();
        match input {
            NodeInput::Connected(index, Ok(connection)) => {
                self.nodes[index].conn = Conn::Up(connection);
                self.client.node_connected(slot(index), self.nodes[index].addr.id, now);
                self.act(Acting::NodeMessage);
            }
            NodeInput::Connected(index, Err(_)) => {
                self.stats.node_connect_failures += 1;
                self.reconnect_later(index);
            }
            NodeInput::Frame(index, bytes) => {
                self.stats.node_bytes_received += bytes.len() as u64;
                match NodeToClient::decode(&bytes) {
                    Ok(message) => self.client.node_received(slot(index), message, now),
                    Err(_) => {
                        self.stats.undecodable += 1;
                        self.client.node_protocol_error(slot(index), now);
                    }
                }
                self.act(Acting::NodeMessage);
            }
            NodeInput::Closed(index) => {
                self.client.node_disconnected(slot(index), now);
                self.act(Acting::NodeClosed);
                self.reconnect_later(index);
            }
        }
    }

    fn on_link_event(&mut self, event: LinkEvent) {
        let now = self.clock.now_ms();
        match event {
            LinkEvent::Signal { peer, payload } => {
                self.client.link_signal(peer_key(peer), payload, now);
                self.act(Acting::LinkMessage);
            }
            LinkEvent::Opened { peer } => {
                self.client.link_opened(peer_key(peer), now);
                self.act(Acting::LinkMessage);
            }
            LinkEvent::Reliable { peer, bytes } => {
                self.received(peer_key(peer), RelayClass::Control, &bytes, now);
                self.act(Acting::LinkMessage);
            }
            LinkEvent::Datagram { peer, bytes } => {
                self.received(peer_key(peer), RelayClass::Pose, &bytes, now);
                self.act(Acting::LinkMessage);
            }
            LinkEvent::Blob { peer, bytes } => {
                self.received(peer_key(peer), RelayClass::Blob, &bytes, now);
                self.act(Acting::LinkMessage);
            }
            LinkEvent::BlobLow { peer } => {
                self.content.blob_backlog(peer_key(peer), self.blob_queued(peer_key(peer)), now);
                self.act(Acting::LinkMessage);
            }
            LinkEvent::Closed { peer } => self.link_closed(peer_key(peer), now),
        }
    }

    /// Hands the client or the content machine what came from `peer` on one channel of its link: `Control` for the
    /// reliable one, `Pose` for datagrams and `Blob` for downloads, whether it came directly or through a node.
    fn received(&mut self, peer: PeerKey, channel: RelayClass, bytes: &[u8], now: u64) {
        match channel {
            RelayClass::Control => {
                self.stats.reliable_bytes_received += bytes.len() as u64;
                match PeerReliable::decode(bytes) {
                    Ok(message) => self.client.link_reliable(peer, message, now),
                    Err(_) => {
                        self.stats.undecodable += 1;
                        self.client.link_protocol_error(peer, now);
                    }
                }
            }
            RelayClass::Pose => {
                self.stats.datagram_bytes_received += bytes.len() as u64;
                match PeerDatagram::decode(bytes) {
                    Ok(message) => self.client.link_datagram(peer, message, now),
                    Err(_) => {
                        self.stats.undecodable += 1;
                        self.client.link_protocol_error(peer, now);
                    }
                }
            }
            RelayClass::Blob => {
                self.stats.blob_bytes_received += bytes.len() as u64;
                // Until a peer's valid `Hello` has arrived, everything it sends is ignored.
                if self.client.is_joined(peer) {
                    self.content.blob_received(peer, bytes, now);
                }
            }
        }
    }

    /// Does what an event of the relay asks for. See the `relayed` module.
    fn on_relay_event(&mut self, event: RelayEvent, now: u64) {
        match event {
            RelayEvent::Opened(peer) => {
                if self.relayed.opened(&self.client, peer) {
                    self.client.link_opened(peer, now);
                }
            }
            RelayEvent::Closed(peer) => {
                if self.relayed.closed(&mut self.client, peer, now) {
                    self.relay_ended(peer, now);
                }
            }
            // Voice on relay control is a page's, and a bot has none: it never reaches the decoder.
            RelayEvent::Message(_, RelayClass::Control, bytes) if bytes.first() == Some(&mv_proto::RELAY_VOICE) => {}
            RelayEvent::Message(peer, channel, bytes) => {
                if self.relayed.carries(peer) {
                    self.received(peer, channel, &bytes, now);
                }
            }
        }
    }

    /// How many bytes the `blob` channel of the link to `peer` holds, sent and not yet acknowledged.
    fn blob_queued(&self, peer: PeerKey) -> usize {
        if self.config.direct || self.client.direct_only(peer) {
            self.links.blob_queued(peer.0.0)
        } else {
            self.relayed.queued(&self.client, peer)
        }
    }

    /// The relay of the link to `peer` failed or ended, and with it the link, while the bot acts on what the client
    /// asks: the client is told, and what it asks next is acted on in the same round.
    fn relay_ended(&mut self, peer: PeerKey, now_ms: u64) {
        if !self.joined.contains(&peer) {
            self.stats.link_failures += 1;
        }
        self.client.link_closed(peer, now_ms);
    }

    /// The transport no longer holds the link to `peer`, and the client has not asked for that.
    fn link_closed(&mut self, peer: PeerKey, now_ms: u64) {
        if !self.joined.contains(&peer) {
            self.stats.link_failures += 1;
        }
        self.client.link_closed(peer, now_ms);
        self.act(Acting::LinkClosed);
    }

    /// Does everything the client and the content machine ask for, each in the order it asks.
    ///
    /// The two feed each other: the client's events are the content machine's inputs, and the
    /// content machine has the client send a `Scene` or close a link. So this goes from one to the
    /// other until neither asks for anything more. Every call that can make either of them ask for
    /// something is followed by this, so nothing waits in one of them for the other's next turn.
    fn act(&mut self, acting: Acting) {
        let mut round = Round { acting, node_lost: false, started_over: None, link_errors: Vec::new() };
        loop {
            self.act_for_client(&mut round);
            let asked = self.act_for_content(&mut round);
            // The relay says nothing when its queue of downloads runs down, so it is looked at after each round.
            let now = self.clock.now_ms();
            let mut told = false;
            for (peer, queued) in self.relayed.backlogs(&self.client) {
                self.content.blob_backlog(peer, queued, now);
                told = true;
            }
            if !asked && !told {
                break;
            }
        }
        self.stats.second_offers = self.links.bridged().second_offers;
    }

    /// Does everything the content machine asks for, in order. Returns whether it asked for
    /// anything.
    ///
    /// After the messages for the `blob` channel are handed to the transport, the machine is told
    /// how much each link written to has queued: that is one of the two moments `mv-content` asks
    /// to be told (the other is [`LinkEvent::BlobLow`]), and what keeps its own count of the queue
    /// right.
    fn act_for_content(&mut self, round: &mut Round) -> bool {
        let now = self.clock.now_ms();
        let mut asked = false;
        let mut written_to = Vec::new();
        while let Some(output) = self.content.poll_output() {
            asked = true;
            match output {
                ContentOutput::SendScene { peer, manifest } => {
                    // False if the peer left since the machine asked: it is sent the scene when it joins again.
                    if self.client.send_scene(peer, manifest, now) && manifest.is_some() {
                        self.stats.scenes_sent += 1;
                    }
                }
                // A message for a peer that left since the machine put it out belonged to a link
                // that is gone, as did one for a link closed earlier in this round.
                ContentOutput::SendBlob { peer, .. }
                    if !self.client.is_joined(peer) || round.link_errors.contains(&peer) => {}
                ContentOutput::SendBlob { peer, bytes } => {
                    let sent = if self.config.direct || self.client.direct_only(peer) {
                        self.links.send_blob(peer.0.0, &bytes)
                    } else {
                        self.relayed.send(&mut self.client, peer, RelayClass::Blob, &bytes, now) == Sent::Yes
                    };
                    if sent {
                        self.stats.blob_bytes_sent += bytes.len() as u64;
                        if !written_to.contains(&peer) {
                            written_to.push(peer);
                        }
                    } else {
                        // The machine keeps under the transport's cap, so this is not for want of
                        // room: the link is closing. Either way the message is lost, and the
                        // requests and answers of the channel cannot go on without it.
                        self.stats.blob_sends_refused += 1;
                        round.link_errors.push(peer);
                        self.client.close_peer(peer, now);
                    }
                }
                ContentOutput::CloseLink { peer } => {
                    round.link_errors.push(peer);
                    self.client.close_peer(peer, now);
                }
                ContentOutput::Event(event) => self.on_content_event(event),
            }
        }
        for peer in written_to {
            self.content.blob_backlog(peer, self.blob_queued(peer), now);
        }
        asked
    }

    /// Counts an event of the content machine's and notes it for the log.
    fn on_content_event(&mut self, event: ContentEvent) {
        self.scenes_changed = true;
        let logged = match event {
            ContentEvent::SceneKnown { host, manifest, .. } => {
                self.stats.scenes_known += 1;
                BotEvent::SceneKnown { host, manifest }
            }
            ContentEvent::SceneComplete { host } => {
                self.stats.scenes_complete += 1;
                BotEvent::SceneComplete { host }
            }
            ContentEvent::SceneRefused { host, reason, .. } => {
                self.stats.scenes_refused += 1;
                BotEvent::SceneRefused { host, reason }
            }
            ContentEvent::SceneStalled { host } => BotEvent::SceneStalled { host },
            ContentEvent::SceneGone { host } => BotEvent::SceneGone { host },
            // These come with every chunk. The handle shows where each scene stands.
            ContentEvent::SceneProgress { .. } | ContentEvent::BlobReady { .. } => return,
            // A bot wants nobody's file.
            ContentEvent::FileReady { .. } | ContentEvent::FileMissed { .. } => return,
        };
        self.to_log.push(LogEntry { at: std::time::Instant::now(), event: logged });
    }

    /// Does everything the client asks for, in order.
    fn act_for_client(&mut self, round: &mut Round) {
        let acting = round.acting;
        loop {
            let Some(output) = self.client.poll_output() else {
                // What the relay says comes after what the client said before it, and a relay is begun once
                // both have said all they have to say.
                let now = self.clock.now_ms();
                if let Some(event) = self.client.poll_relay() {
                    self.on_relay_event(event, now);
                } else if self.relayed.has_due() {
                    for peer in self.relayed.start_due(&mut self.client, now) {
                        self.relay_ended(peer, now);
                    }
                } else {
                    break;
                }
                continue;
            };
            match output {
                ClientOutput::SendNode { node, message } => {
                    if let Some(NodeLink { conn: Conn::Up(connection), .. }) = self.nodes.get_mut(usize::from(node.0)) {
                        let bytes = message.encode();
                        let len = bytes.len() as u64;
                        // False means the connection is gone; its end is reported by `next_frame`.
                        if connection.send(bytes) {
                            self.stats.node_bytes_sent += len;
                        }
                    }
                }
                ClientOutput::DisconnectNode { node } => {
                    let index = usize::from(node.0);
                    if index < self.nodes.len() {
                        // Another connection of this device has the session. Taking it back would
                        // only start a tug of war, so this slot is left alone from now on.
                        if self.nodes[index].lost == Some(NodeLostReason::Bye(ByeReason::Replaced)) {
                            self.stats.replaced += 1;
                            self.nodes[index].conn = Conn::Retired;
                        } else {
                            self.reconnect_later(index);
                        }
                    }
                }
                // The bot fetches no previews over HTTP: the client backs off and asks again now and then.
                ClientOutput::FetchSkyline { node, tile, .. } => {
                    self.client.skyline_fetch_failed(node, tile, self.clock.now_ms());
                }
                // It draws nobody, so it wants no avatar files.
                ClientOutput::FetchAvatar { fetch, .. } => {
                    self.client.avatar_fetched(fetch, 0, &[], self.clock.now_ms());
                }
                ClientOutput::FetchExterior { fetch, .. } => {
                    self.client.exterior_fetched(fetch, 0, &[], self.clock.now_ms());
                }
                ClientOutput::FetchList { fetch, .. } => {
                    self.client.list_fetched(fetch, 0, &[], self.clock.now_ms());
                }
                ClientOutput::OpenLink { peer, initiator } => {
                    self.stats.link_opens += 1;
                    if self.config.direct || self.client.direct_only(peer) {
                        self.links.open(peer.0.0, initiator);
                        // The bot has no WebSocket for a link, and a standalone host waits to hear which it is to be.
                        let waits = self.client.agreed_version(&peer).is_some_and(|version| version >= SOCKET_VERSION);
                        if waits && !initiator && self.client.direct_only(peer) {
                            self.client.link_signal(peer, br#"{"type":"rtc"}"#.to_vec(), self.clock.now_ms());
                        }
                    } else {
                        self.relayed.open(&mut self.client, peer, initiator, self.clock.now_ms());
                    }
                }
                ClientOutput::CloseLink { peer } => {
                    // Closing a link that had not joined is a failed attempt, unless the client
                    // closes it because a node no longer lists the peer or the bot is leaving.
                    if !self.joined.contains(&peer) && matches!(acting, Acting::Time | Acting::LinkMessage) {
                        self.stats.link_failures += 1;
                        if acting == Acting::Time {
                            self.stats.link_timeouts += 1;
                        }
                    }
                    // The last introduction may already be gone, along with its route choice.
                    self.links.close(peer.0.0);
                    self.relayed.close(&mut self.client, peer, self.clock.now_ms());
                }
                // Through nodes alone a peer's signal for a direct link is not answered, and nothing is made for it.
                ClientOutput::Signal { peer, .. } if !self.config.direct && !self.client.direct_only(peer) => {}
                ClientOutput::Signal { peer, payload } => {
                    if self.links.signal(peer.0.0, &payload) == Signalled::Closed {
                        // The peer started the link over. The client's outputs so far stay in
                        // order: what this adds is acted on later in this same loop.
                        if !self.joined.contains(&peer) {
                            self.stats.link_failures += 1;
                        }
                        round.started_over = Some(peer);
                        self.client.link_closed(peer, self.clock.now_ms());
                    }
                }
                ClientOutput::SendReliable { peer, message } => {
                    let bytes = message.encode();
                    if self.send(peer, RelayClass::Control, &bytes) {
                        self.stats.reliable_bytes_sent += bytes.len() as u64;
                    }
                }
                ClientOutput::SendDatagram { peer, message } => {
                    let bytes = message.encode();
                    if self.send(peer, RelayClass::Pose, &bytes) {
                        self.stats.poses_sent += 1;
                        self.stats.datagram_bytes_sent += bytes.len() as u64;
                    } else {
                        self.stats.poses_dropped += 1;
                    }
                }
                ClientOutput::Event(event) => self.on_event(event, round),
            }
        }
    }

    /// Sends one message on the reliable channel (`Control`) or as a datagram (`Pose`) of the link to `peer`. A
    /// relay that cannot take it is broken: its link has ended, and the client is told so here.
    fn send(&mut self, peer: PeerKey, channel: RelayClass, bytes: &[u8]) -> bool {
        if self.config.direct || self.client.direct_only(peer) {
            return match channel {
                RelayClass::Control => self.links.send_reliable(peer.0.0, bytes),
                RelayClass::Pose => self.links.send_datagram(peer.0.0, bytes),
                RelayClass::Blob => self.links.send_blob(peer.0.0, bytes),
            };
        }
        let now = self.clock.now_ms();
        match self.relayed.send(&mut self.client, peer, channel, bytes, now) {
            Sent::Yes => true,
            Sent::NotOpen => false,
            Sent::Ended => {
                self.relay_ended(peer, now);
                false
            }
        }
    }

    /// Passes on to the content machine what it is to be told of: who is joined, whom the bot
    /// visits, who visits the bot, and every scene a peer names.
    fn tell_content(&mut self, event: &ClientEvent) {
        let now = self.clock.now_ms();
        match *event {
            ClientEvent::PeerJoined { peer, .. } => self.content.peer_joined(peer, now),
            ClientEvent::PeerLeft { peer } => self.content.peer_left(peer, now),
            ClientEvent::PeerScene { peer, manifest } => self.content.scene_received(peer, manifest, now),
            ClientEvent::VisitStarted { host } => self.content.visit_started(host, now),
            ClientEvent::VisitOver { host } => self.content.visit_over(host, now),
            ClientEvent::VisitorJoined { peer } => self.content.visitor_joined(peer, now),
            ClientEvent::VisitorLeft { peer } => self.content.visitor_left(peer, now),
            // A bot asks a host for its files on the link.
            ClientEvent::PeerFiles { .. }
            | ClientEvent::NodeReady { .. }
            | ClientEvent::NodeLost { .. }
            | ClientEvent::PeerPose { .. }
            | ClientEvent::PeerSection { .. }
            | ClientEvent::PeerProgram { .. }
            | ClientEvent::SkylineProgress { .. }
            | ClientEvent::Crowd { .. }
            | ClientEvent::Exterior { .. }
            | ClientEvent::ExteriorMissed { .. }
            | ClientEvent::FarBlock { .. }
            | ClientEvent::Facade { .. }
            | ClientEvent::BlockSeen { .. }
            | ClientEvent::BlockGone { .. }
            | ClientEvent::PeopleInside { .. }
            | ClientEvent::BlockLive { .. }
            | ClientEvent::BlockRefused { .. }
            | ClientEvent::BlockSuspended
            | ClientEvent::AvatarReady { .. }
            | ClientEvent::AvatarMissed { .. }
            | ClientEvent::PeerEmote { .. }
            | ClientEvent::PeerAbout { .. }
            | ClientEvent::PeerSaid { .. }
            | ClientEvent::FriendSeen { .. }
            | ClientEvent::FriendGone { .. }
            | ClientEvent::VisitRefused { .. } => {}
        }
    }

    /// Counts an event of the client's and notes it for the log. The handle is shown it by
    /// [`Driver::publish`], together with everything that changed with it.
    fn on_event(&mut self, event: ClientEvent, round: &mut Round) {
        self.tell_content(&event);
        let logged = match event {
            ClientEvent::NodeReady { node } => {
                self.stats.node_sign_ins += 1;
                if let Some(link) = self.nodes.get_mut(usize::from(node.0)) {
                    if link.was_ready {
                        self.stats.node_reconnects += 1;
                    }
                    link.was_ready = true;
                    link.lost = None;
                    link.wait = self.config.reconnect_min;
                }
                BotEvent::NodeReady { node }
            }
            ClientEvent::NodeLost { node, reason } => {
                round.node_lost = true;
                self.stats.node_losses += 1;
                if let Some(link) = self.nodes.get_mut(usize::from(node.0)) {
                    link.lost = Some(reason);
                }
                BotEvent::NodeLost { node, reason }
            }
            ClientEvent::PeerJoined { peer, identity } => {
                self.stats.joined += 1;
                self.joined.insert(peer);
                self.poses_from.insert(peer, 0);
                BotEvent::PeerJoined { peer, identity }
            }
            ClientEvent::PeerPose { peer, .. } => {
                self.stats.poses_received += 1;
                *self.poses_from.entry(peer).or_default() += 1;
                return;
            }
            // The content machine has it, and reports what comes of it.
            ClientEvent::SkylineProgress { .. }
            | ClientEvent::Exterior { .. }
            | ClientEvent::ExteriorMissed { .. }
            | ClientEvent::FarBlock { .. }
            | ClientEvent::Facade { .. }
            | ClientEvent::PeerScene { .. }
            | ClientEvent::PeerFiles { .. } => return,
            // A bot asks for no crowd.
            ClientEvent::Crowd { .. } => return,
            // A bot runs no block's program, so what one says to it goes nowhere.
            ClientEvent::PeerProgram { .. } | ClientEvent::PeerSection { .. } => return,
            ClientEvent::PeerLeft { peer } => {
                self.stats.left += 1;
                self.joined.remove(&peer);
                self.poses_from.remove(&peer);
                let cause = match round.acting {
                    _ if round.started_over == Some(peer) => LeftCause::LinkClosed,
                    _ if round.link_errors.contains(&peer) => LeftCause::LinkError,
                    Acting::NodeMessage if round.node_lost => LeftCause::NodeLost,
                    Acting::NodeMessage => LeftCause::NodeGone,
                    Acting::NodeClosed => LeftCause::NodeLost,
                    // The client reports no peer left for the passing of time alone; were that to
                    // change, a link it gave up is the nearest description.
                    Acting::LinkClosed | Acting::Time => LeftCause::LinkClosed,
                    Acting::LinkMessage => LeftCause::LinkError,
                    Acting::Leave => LeftCause::Leave,
                };
                match cause {
                    LeftCause::NodeGone => self.stats.left_node_gone += 1,
                    LeftCause::NodeLost => self.stats.left_node_lost += 1,
                    LeftCause::LinkClosed => self.stats.left_link_closed += 1,
                    LeftCause::LinkError => self.stats.left_link_error += 1,
                    LeftCause::Leave => self.stats.left_on_leave += 1,
                }
                BotEvent::PeerLeft { peer, cause }
            }
            ClientEvent::BlockSeen { .. } | ClientEvent::BlockGone { .. } => {
                // A block that goes takes with it a visit the client was waiting to ask for, and of
                // that the client reports no event. So the visits are looked at again too.
                self.blocks_changed = true;
                self.lists_changed = true;
                return;
            }
            // A bot draws no inside, so it stays on the street and in the room of a block whose box it is at.
            ClientEvent::PeopleInside { .. } => return,
            // A bot is nobody's friend and does not read.
            ClientEvent::PeerEmote { .. }
            | ClientEvent::PeerAbout { .. }
            | ClientEvent::PeerSaid { .. }
            | ClientEvent::FriendSeen { .. }
            | ClientEvent::FriendGone { .. } => return,
            // It has no avatar file and wants none.
            ClientEvent::AvatarReady { .. } | ClientEvent::AvatarMissed { .. } => return,
            ClientEvent::BlockLive { bounds } => {
                self.stats.claims_granted += 1;
                if let Some(host) = &mut self.host {
                    // Give or take a quarter, so a swarm does not pack up in step.
                    let keep = host.plan.keep_for.map(|keep| keep.mul_f32(self.rng.between(0.75, 1.25)));
                    host.state = HostState::Live { until: keep.map(|keep| Instant::now() + keep) };
                }
                BotEvent::BlockLive { bounds }
            }
            ClientEvent::BlockRefused { bounds, reason } => {
                self.stats.claims_refused += 1;
                // The bot only ever claims while it holds nothing, so nothing is left to it now.
                if let Some(host) = &mut self.host {
                    host.state = HostState::Packed { until: Instant::now() + host.plan.packed_for };
                }
                BotEvent::BlockRefused { bounds, reason }
            }
            ClientEvent::BlockSuspended => {
                // The client claims again by itself once the node is back.
                if let Some(host) = &mut self.host {
                    host.state = HostState::Asking;
                }
                BotEvent::BlockSuspended
            }
            ClientEvent::VisitStarted { host } => {
                self.stats.visits_started += 1;
                BotEvent::VisitStarted { host }
            }
            ClientEvent::VisitRefused { host, reason } => {
                self.stats.visits_refused += 1;
                BotEvent::VisitRefused { host, reason }
            }
            ClientEvent::VisitOver { host } => BotEvent::VisitOver { host },
            ClientEvent::VisitorJoined { peer } => BotEvent::VisitorJoined { peer },
            ClientEvent::VisitorLeft { peer } => BotEvent::VisitorLeft { peer },
        };
        self.lists_changed = true;
        self.to_log.push(LogEntry { at: std::time::Instant::now(), event: logged });
    }

    /// How many node slots are signed in, by the client's own account.
    fn ready_nodes(&self) -> u64 {
        (0..self.nodes.len()).filter(|&index| self.client.session_params(slot(index)).is_some()).count() as u64
    }

    /// Shows the handle the bot as it is now, by the client's own account: its counters, where it stands,
    /// what it hosts, what happened to it, and those of its lists that may have changed.
    ///
    /// Nothing else writes what the handle reads, and this hands all of it over as one [`Pass`], at the end
    /// of each pass of the loop. So a list, the counters that go with it and the log entry that tells of
    /// the change appear together: whoever waits for one and then reads another finds that they agree. The
    /// counters that say "now" are worked out here from what they count, so that none can drift from it.
    fn publish(&mut self) {
        let hosting = self.client.hosting().filter(|hosting| hosting.live).map(|hosting| hosting.bounds);
        self.stats.nodes_ready_now = self.ready_nodes();
        self.stats.joined_now = self.joined.len() as u64;
        self.stats.hosting_now = u64::from(hosting.is_some());
        let lists = self.lists_changed.then(|| {
            let peers = self.client.peers().into_iter().map(|view| PeerInfo {
                poses_received: self.poses_from.get(&view.peer).copied().unwrap_or(0),
                peer: view.peer,
                identity: view.identity,
                joined: view.joined,
                receive: view.receive,
                send: view.send,
                pose: view.pose,
            });
            (peers.collect::<Vec<_>>(), self.client.visits(), self.client.visitors())
        });
        if let Some((peers, visits, visitors)) = &lists {
            self.lists_changed = false;
            self.stats.introduced_now = peers.len() as u64;
            (self.stats.visiting_now, self.stats.visits_waiting_now) = (0, 0);
            for visit in visits {
                match visit.status {
                    VisitStatus::Visiting => self.stats.visiting_now += 1,
                    VisitStatus::Waiting => self.stats.visits_waiting_now += 1,
                    // A visit that was refused is counted when it is, in `visits_refused`.
                    VisitStatus::Asking | VisitStatus::Refused(_) => {}
                }
            }
            self.stats.visitors_now = visitors.len() as u64;
            let served = visitors.iter().filter(|peer| self.joined.contains(peer)).count() as u64;
            self.stats.serving_now = if self.content.scene().is_some() { served } else { 0 };
        }
        let blocks = self.blocks_changed.then(|| self.client.blocks());
        if let Some(blocks) = &blocks {
            self.blocks_changed = false;
            self.stats.blocks_seen_now = blocks.len() as u64;
        }

        let scenes = self.scenes_changed.then(|| (self.content.scene(), self.content.scenes()));
        self.scenes_changed = false;

        let log = std::mem::take(&mut self.to_log);
        let (stats, position) = (self.stats, self.position);
        self.shared.show(Pass { stats, position, hosting, lists, blocks, scenes, log });
    }

    /// Leaves in an orderly way: Bye to every node, every link closed, and both flushed.
    async fn leave(mut self) {
        self.client.leave(self.clock.now_ms());
        self.act(Acting::Leave);
        // The client reports no event for its own block, nor for a visit it was only asking for, as it
        // leaves. The handle is shown that they are gone all the same.
        self.lists_changed = true;
        self.publish();

        // Each connection is closed after its Bye is written. A node that does not take it gets a
        // few seconds, not the full time `mv-ws` would allow.
        let closing = self.nodes.drain(..).filter_map(|node| match node.conn {
            Conn::Up(connection) => Some(tokio::spawn(connection.close())),
            _ => None,
        });
        let closing: Vec<_> = closing.collect();
        let _ = tokio::time::timeout(Duration::from_secs(5), async {
            for task in closing {
                let _ = task.await;
            }
        })
        .await;

        // The goodbyes on the links went out as they were closed, unless the socket was busy.
        // Driving the links a moment longer sends what is still waiting.
        let _ = tokio::time::timeout(Duration::from_millis(20), async {
            loop {
                self.links.next_event().await;
            }
        })
        .await;
    }

    /// Disappears without a word. See [`Vanish`].
    ///
    /// Nothing more is shown to the handle: the call that asks for this gives the handle up.
    fn vanish(self, how: Vanish) {
        let Driver { links, nodes, .. } = self;
        // Dropping the links would say goodbye on each. Forgetting them keeps the socket open and
        // silent, which is what peers see of a machine that is gone.
        std::mem::forget(links);
        match how {
            Vanish::Killed => drop(nodes),
            Vanish::Silent => {
                for node in nodes {
                    match node.conn {
                        // The connection's own task keeps the socket open and answers pings, as
                        // a machine does whose program hangs.
                        Conn::Up(connection) => std::mem::forget(connection),
                        other => drop(other),
                    }
                }
            }
        }
    }
}

/// Waits for the next thing any node connection does. Cancel-safe: nothing is taken from a
/// connection unless it is returned.
async fn next_node_input(nodes: &mut [NodeLink]) -> NodeInput {
    poll_fn(|cx| {
        for (index, node) in nodes.iter_mut().enumerate() {
            match &mut node.conn {
                Conn::Connecting(attempt) => {
                    if let Poll::Ready(joined) = Pin::new(&mut attempt.0).poll(cx) {
                        let result = joined.unwrap_or_else(|error| Err(io::Error::other(error)));
                        // The caller replaces `conn` whatever the result, so the finished task
                        // is never polled again.
                        return Poll::Ready(NodeInput::Connected(index, result));
                    }
                }
                Conn::Up(connection) => {
                    // `next_frame` is cancel-safe, and the channel under it keeps this task
                    // registered for waking after the future is dropped.
                    if let Poll::Ready(frame) = pin!(connection.next_frame()).poll(cx) {
                        return Poll::Ready(match frame {
                            Some(bytes) => NodeInput::Frame(index, bytes),
                            None => NodeInput::Closed(index),
                        });
                    }
                }
                Conn::Waiting { .. } | Conn::Retired => {}
            }
        }
        Poll::Pending
    })
    .await
}

/// The slot of the node at `index` in the bot's list.
fn slot(index: usize) -> NodeSlot {
    NodeSlot(index as u16)
}

/// A peer's key as the client names it, from the bytes `mv-rtc` names it by.
fn peer_key(bytes: mv_rtc::PeerKey) -> PeerKey {
    DevicePublicKey(Bytes32(bytes))
}

/// Reads 64 hex digits as 32 bytes. Digits only: `u8::from_str_radix` alone would also take a sign, and
/// so read as a name what is not one.
pub fn parse_hex32(text: &str) -> Option<[u8; 32]> {
    let mut bytes = [0u8; 32];
    if text.len() != 64 || !text.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return None;
    }
    for (index, byte) in bytes.iter_mut().enumerate() {
        *byte = u8::from_str_radix(&text[index * 2..index * 2 + 2], 16).ok()?;
    }
    Some(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_node_is_read_from_its_name_in_hex_and_its_address() {
        let name: [u8; 32] = std::array::from_fn(|index| index as u8 * 7);
        let hex: String = name.iter().map(|byte| format!("{byte:02x}")).collect();
        let node = NodeAddr::parse(&format!("{hex}@ws://127.0.0.1:7700")).unwrap();
        assert_eq!(node, NodeAddr { id: NodeId(Bytes32(name)), url: "ws://127.0.0.1:7700".into() });
        assert_eq!(parse_hex32(&hex), Some(name));

        assert!(NodeAddr::parse(&hex).is_err(), "no address");
        assert!(NodeAddr::parse(&format!("{hex}@http://127.0.0.1:7700")).is_err(), "not a WebSocket address");
    }

    #[test]
    fn a_node_name_that_is_not_64_hex_digits_is_refused() {
        // A sign is not a digit, though Rust reads "+f" as a number: taken, it would name another node.
        for bad in ["abc".to_owned(), "g".repeat(64), "é".repeat(32), "+f".repeat(32), "-1".repeat(32)] {
            assert_eq!(parse_hex32(&bad), None, "{bad}");
            let error = NodeAddr::parse(&format!("{bad}@ws://127.0.0.1:7700")).expect_err(&bad);
            assert_eq!(error, "a node's name is 64 hex digits");
        }
    }
}
