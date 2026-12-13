//! One bot: a client state machine, its node connections, its peer links and the loop that drives
//! them.

use std::collections::{HashMap, HashSet};
use std::future::{Future, poll_fn};
use std::io;
use std::net::{IpAddr, SocketAddr};
use std::pin::{Pin, pin};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::task::Poll;
use std::time::Duration;

use mv_client_core::{Client, ClientConfig, ClientEvent, ClientOutput, NodeLostReason, NodeSlot};
use mv_proto::mv_identity::{Bytes32, DeviceIdentity, DevicePublicKey, IdentityId, RootKey};
use mv_proto::{ByeReason, MAX_NODE_MESSAGE_LEN, Message, NodeId, NodeToClient, PeerDatagram, PeerKey, PeerReliable};
use mv_rtc::{LinkEvent, Links, RtcConfig};
use tokio::sync::mpsc;
use tokio::task::JoinHandle;
use tokio::time::Instant;

use crate::clock::Clock;
use crate::links::{PeerLinks, Signalled};
use crate::movement::{Movement, Mover, Rng};
use crate::stats::{BotEvent, BotStats, LeftCause, LogEntry, PeerInfo, Shared};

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

/// How one bot is set up.
#[derive(Clone, Debug)]
pub struct BotConfig {
    /// The nodes to connect to. The bot keeps a connection to each.
    pub nodes: Vec<NodeAddr>,
    /// With `index`, decides the bot's identity, device key and path. See [`bot_identity`].
    pub seed: u64,
    /// Which bot of the seed this is.
    pub index: u32,
    /// How the bot moves.
    pub movement: Movement,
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
    /// many bots do not return to a node in the same instant. At least 10 milliseconds.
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
    let mut material = [0u8; 12];
    material[..8].copy_from_slice(&seed.to_le_bytes());
    material[8..].copy_from_slice(&index.to_le_bytes());
    let root_seed = blake3::derive_key("mv/bot/root-seed/v1", &material);
    let device_seed = blake3::derive_key("mv/bot/device-seed/v1", &material);
    RootKey::from_seed(&root_seed).device(&device_seed, not_after_ms)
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
    shared: Arc<Mutex<Shared>>,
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
    pub fn stats(&self) -> BotStats {
        self.shared().stats
    }

    /// Every peer the bot is introduced to, sorted by key, as of its last step or the last time a
    /// peer joined or left.
    pub fn peers(&self) -> Vec<PeerInfo> {
        self.shared().peers.clone()
    }

    /// The peers that are joined now.
    pub fn joined(&self) -> Vec<PeerInfo> {
        self.shared().peers.iter().filter(|peer| peer.joined).cloned().collect()
    }

    /// What happened to the bot, oldest first: sign-ins, lost nodes, peers joining and leaving.
    /// Only the newest few thousand entries are kept.
    pub fn log(&self) -> Vec<LogEntry> {
        self.shared().log.iter().copied().collect()
    }

    /// Where the bot's avatar stands, as of its last step.
    pub fn position(&self) -> [f32; 3] {
        self.shared().position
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
        lock(&self.shared).stats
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

    fn shared(&self) -> MutexGuard<'_, Shared> {
        lock(&self.shared)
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
    /// Fails if the UDP socket cannot be bound.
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
        let nodes = config
            .nodes
            .iter()
            .map(|addr| NodeLink {
                addr: addr.clone(),
                conn: Conn::Waiting { until: Instant::now() },
                wait: config.reconnect_min,
                was_ready: false,
                lost: None,
            })
            .collect();

        let shared = Arc::new(Mutex::new(Shared::default()));
        let (commands, inbox) = mpsc::unbounded_channel();
        let driver = Driver {
            client: Client::new(config.client, identity),
            clock,
            links: PeerLinks::new(links, keep_offers_for),
            nodes,
            mover,
            rng,
            next_step: Instant::now(),
            moved_at: Instant::now(),
            joined: HashSet::new(),
            poses_from: HashMap::new(),
            stats: BotStats::default(),
            peers_changed: true,
            shared: shared.clone(),
            config,
        };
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
    /// Why the client last reported this slot lost, until the next sign-in.
    lost: Option<NodeLostReason>,
}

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
}

/// Everything one bot's task owns.
struct Driver {
    config: BotConfig,
    client: Client,
    clock: Clock,
    links: PeerLinks,
    nodes: Vec<NodeLink>,
    mover: Mover,
    rng: Rng,
    /// When the bot next moves if nothing wakes it sooner.
    next_step: Instant,
    /// When the bot last moved.
    moved_at: Instant,
    /// Peers joined now, by the client's events.
    joined: HashSet<PeerKey>,
    /// Poses received from each joined peer since it joined.
    poses_from: HashMap<PeerKey, u64>,
    stats: BotStats,
    /// Whether the list of peers the handle shows is out of date.
    peers_changed: bool,
    shared: Arc<Mutex<Shared>>,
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
            self.connect_where_due();
            self.advance(now);
            self.client.tick(now);
            self.act(Acting::Time);
            self.publish();

            let wake = self.next_wake();
            tokio::select! {
                command = inbox.recv() => match command {
                    Some(Command::Move(movement)) => {
                        self.mover.set(movement);
                        // The next pass of the loop moves it, so a jump is announced at once.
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

    /// When the loop must run again if nothing else happens: the client's next deadline, the
    /// next step, or the next attempt to connect to a node.
    fn next_wake(&self) -> Instant {
        let now = Instant::now();
        let mut wake = self.next_step;
        if let Some(deadline_ms) = self.client.next_deadline_ms() {
            wake = wake.min(now + Duration::from_millis(deadline_ms.saturating_sub(self.clock.now_ms())));
        }
        for node in &self.nodes {
            if let Conn::Waiting { until } = node.conn {
                wake = wake.min(until);
            }
        }
        wake
    }

    /// Moves the avatar to where it has walked by now and hands the client its pose.
    ///
    /// This runs on every pass of the loop, and the loop wakes for each of the client's deadlines, so a pose
    /// the client sends says where the avatar is at that moment. That is how Hyperfy's `PlayerLocal` does it
    /// (it reads the position when it sends), and it matters: a bot that moved on a timer of its own, every
    /// 100 ms, and sent every 125 ms had three poses in four carry one step and the fourth carry two, which
    /// a viewer sees as the avatar slowing and then jolting forward.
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
        lock(&self.shared).position = pose.position;
        // The list of peers the handle shows is only brought up to date once a step: it is costly to build.
        if now >= self.next_step {
            self.next_step = now + self.config.pose_step;
            self.peers_changed = true;
        }
    }

    /// Starts connecting to every node whose wait is over.
    fn connect_where_due(&mut self) {
        let now = Instant::now();
        for node in &mut self.nodes {
            if matches!(node.conn, Conn::Waiting { until } if until <= now) {
                let config = mv_ws::ClientConfig::new(node.addr.url.clone(), MAX_NODE_MESSAGE_LEN);
                node.conn = Conn::Connecting(Attempt(tokio::spawn(mv_ws::Client::connect(config))));
            }
        }
    }

    /// Puts a node connection back to waiting, for longer each time until a sign-in succeeds.
    fn reconnect_later(&mut self, index: usize) {
        let node = &mut self.nodes[index];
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
                self.stats.reliable_bytes_received += bytes.len() as u64;
                match PeerReliable::decode(&bytes) {
                    Ok(message) => self.client.link_reliable(peer_key(peer), message, now),
                    Err(_) => {
                        self.stats.undecodable += 1;
                        self.client.link_protocol_error(peer_key(peer), now);
                    }
                }
                self.act(Acting::LinkMessage);
            }
            LinkEvent::Datagram { peer, bytes } => {
                self.stats.datagram_bytes_received += bytes.len() as u64;
                match PeerDatagram::decode(&bytes) {
                    Ok(message) => self.client.link_datagram(peer_key(peer), message, now),
                    Err(_) => {
                        self.stats.undecodable += 1;
                        self.client.link_protocol_error(peer_key(peer), now);
                    }
                }
                self.act(Acting::LinkMessage);
            }
            LinkEvent::Closed { peer } => self.link_closed(peer_key(peer), now),
        }
    }

    /// The transport no longer holds the link to `peer`, and the client has not asked for that.
    fn link_closed(&mut self, peer: PeerKey, now_ms: u64) {
        if !self.joined.contains(&peer) {
            self.stats.link_failures += 1;
        }
        self.client.link_closed(peer, now_ms);
        self.act(Acting::LinkClosed);
    }

    /// Does everything the client asks for, in order.
    fn act(&mut self, acting: Acting) {
        let mut round = Round { acting, node_lost: false, started_over: None };
        while let Some(output) = self.client.poll_output() {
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
                ClientOutput::OpenLink { peer, initiator } => {
                    self.stats.link_opens += 1;
                    self.links.open(peer.0.0, initiator);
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
                    self.links.close(peer.0.0);
                }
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
                    if self.links.send_reliable(peer.0.0, &bytes) {
                        self.stats.reliable_bytes_sent += bytes.len() as u64;
                    }
                }
                ClientOutput::SendDatagram { peer, message } => {
                    let bytes = message.encode();
                    if self.links.send_datagram(peer.0.0, &bytes) {
                        self.stats.poses_sent += 1;
                        self.stats.datagram_bytes_sent += bytes.len() as u64;
                    } else {
                        self.stats.poses_dropped += 1;
                    }
                }
                ClientOutput::Event(event) => self.on_event(event, &mut round),
            }
        }
        self.stats.second_offers = self.links.bridged().second_offers;
    }

    fn on_event(&mut self, event: ClientEvent, round: &mut Round) {
        let logged = match event {
            ClientEvent::NodeReady { node } => {
                self.stats.node_sign_ins += 1;
                self.stats.nodes_ready_now = self.ready_nodes();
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
                self.stats.nodes_ready_now = self.ready_nodes();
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
            ClientEvent::PeerLeft { peer } => {
                self.stats.left += 1;
                self.joined.remove(&peer);
                self.poses_from.remove(&peer);
                let cause = match round.acting {
                    _ if round.started_over == Some(peer) => LeftCause::LinkClosed,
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
        };
        self.stats.joined_now = self.joined.len() as u64;
        self.peers_changed = true;
        lock(&self.shared).record(logged);
    }

    /// How many node slots are signed in, by the client's own account.
    fn ready_nodes(&self) -> u64 {
        (0..self.nodes.len()).filter(|&index| self.client.session_params(slot(index)).is_some()).count() as u64
    }

    /// Shows the handle the bot's counters, and its peers if they may have changed.
    fn publish(&mut self) {
        let peers = self.peers_changed.then(|| {
            self.client
                .peers()
                .into_iter()
                .map(|view| PeerInfo {
                    poses_received: self.poses_from.get(&view.peer).copied().unwrap_or(0),
                    peer: view.peer,
                    identity: view.identity,
                    joined: view.joined,
                    receive: view.receive,
                    send: view.send,
                    pose: view.pose,
                })
                .collect::<Vec<_>>()
        });
        if let Some(peers) = &peers {
            self.stats.introduced_now = peers.len() as u64;
            self.peers_changed = false;
        }
        let mut shared = lock(&self.shared);
        shared.stats = self.stats;
        if let Some(peers) = peers {
            shared.peers = peers;
        }
    }

    /// Leaves in an orderly way: Bye to every node, every link closed, and both flushed.
    async fn leave(mut self) {
        self.client.leave(self.clock.now_ms());
        self.act(Acting::Leave);
        self.stats.nodes_ready_now = 0;
        self.peers_changed = true;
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
    fn vanish(self, how: Vanish) {
        let Driver { links, nodes, shared, mut stats, .. } = self;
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
        stats.nodes_ready_now = 0;
        stats.joined_now = 0;
        stats.introduced_now = 0;
        let mut shared = lock(&shared);
        shared.stats = stats;
        shared.peers.clear();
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

/// Locks, whether or not another thread panicked while holding the lock: what is shared is plain
/// counters, good enough to read either way.
fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

/// Reads 64 hex digits as 32 bytes.
pub fn parse_hex32(text: &str) -> Option<[u8; 32]> {
    let mut bytes = [0u8; 32];
    if text.len() != 64 || !text.is_ascii() {
        return None;
    }
    for (index, byte) in bytes.iter_mut().enumerate() {
        *byte = u8::from_str_radix(&text[index * 2..index * 2 + 2], 16).ok()?;
    }
    Some(bytes)
}
