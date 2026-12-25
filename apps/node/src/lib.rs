//! The node server: `mv-node-core` behind a WebSocket listener.
//!
//! Everything the node decides is in `mv-node-core`. This crate only moves frames between the
//! sockets and the state machine, and wakes the state machine when it asks to be woken.
//!
//! [`NodeServer::bind`] opens the listening socket, so the address and the node's name are known
//! before anything runs. [`NodeServer::run`] then serves until the future it is given completes,
//! and [`NodeServer::spawn`] does the same on a task of its own, which is what tests use to start a
//! node on port 0 inside the test process.
//!
//! The world's list of nodes and its areas are the ones the node is given, or the published ones that it reads
//! again and again while it runs ([`NodeOptions::follow`]).
//!
//! On the same port the node serves the previews it holds over plain HTTP, by tiles
//! (`GET /skyline/<x>/<z>`, see [`SkylineTile`]), from its loop: a tile's body is kept by the state machine,
//! so answering takes no time. In the same way it hands out the avatar files it holds
//! (`GET /blobs/<name>.bin`, see [`mv_proto::blob_path`]), and says which blocks it holds in lists that are such blobs
//! too, by an index of them (`GET /blocks/<x>/<z>.bin`, see [`ListRegion`]). `GET /version` answers with the release it is of and the newest versions of the
//! protocol, as JSON, and any other plain request with a page that names the node.
//!
//! TLS is left to a reverse proxy in front of the node, as is usual for relays.
//!
//! # Stopping
//!
//! A node that stops drops its listener and every connection at once. Peers are not told: nothing
//! the node holds needs handing over, and `mv-node-core` has no call that says goodbye to
//! everybody.

mod discord;
mod stun;
mod world;

use std::future::Future;
use std::io;
use std::net::{SocketAddr, ToSocketAddrs};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use mv_node_core::{
    AvatarConfig, AvatarFile, ConnId, ExteriorConfig, Node, NodeConfig, NodeOutput, NodeStats, RelayLimits, TileAnswer,
};
use mv_proto::mv_identity::Bytes32;
use mv_proto::{
    BLOBS_PREFIX, ClientToNode, LIST_INDEX_KEPT_S, ListRegion, MAX_CACHE_ADDRESS_LEN, MAX_NODE_MESSAGE_LEN, Message,
    NODE_VERSION, NODE_VERSION_OLDEST, NodeId, PEER_VERSION, RELEASE, SkylineTile, TilePathError, World,
    blob_from_path,
};
use mv_ws::{InfoPage, Response, Server, ServerConfig, ServerEvent};
use tokio::sync::oneshot;
use tokio::task::JoinHandle;
use world::Following;

pub use world::PublishedList;

/// How a [`NodeServer`] is set up.
#[derive(Clone, Debug)]
pub struct NodeOptions {
    /// Address to listen on for WebSocket connections. Port 0 lets the system choose;
    /// [`NodeServer::local_addr`] then says which port it gave.
    pub bind: SocketAddr,
    /// The node's rules, its name among them. See [`NodeConfig`].
    pub config: NodeConfig,
    /// Connections accepted at once.
    pub max_connections: usize,
    /// Print a line of counters to standard output this often. `None` prints nothing.
    pub stats_every: Option<Duration>,
    /// The published list of the world's nodes and its areas, which the node reads at once when it runs and
    /// then every few minutes, and goes by in place of [`NodeConfig::world`] as soon as it has it. It prints a
    /// line when it takes a list, and when the list begins or ceases to be out of reach. `None`: the world it
    /// starts with is the one it goes by.
    pub follow: Option<PublishedList>,
}

impl NodeOptions {
    /// The usual setup for the node named `id`, listening on `bind`: the default [`NodeConfig`],
    /// 20 000 connections, no counters printed and no list followed.
    pub fn new(bind: SocketAddr, id: NodeId) -> Self {
        Self { bind, config: NodeConfig::new(id), max_connections: 20_000, stats_every: None, follow: None }
    }
}

/// What a running node has done so far, for display and for tests.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct NodeCounters {
    /// How busy the state machine is now: connections, sessions, placed peers, blocks and visits.
    pub now: NodeStats,
    /// Frames received from peers.
    pub frames_in: u64,
    /// Frames sent to peers.
    pub frames_out: u64,
    /// Bytes of the frames received.
    pub bytes_in: u64,
    /// Bytes of the frames sent.
    pub bytes_out: u64,
    /// Requests for tiles of previews over HTTP, answered or not.
    pub tile_requests: u64,
    /// Of those, the ones answered `304 Not Modified`.
    pub tiles_unchanged: u64,
    /// Bytes of the bodies of tiles answered `200`, without headers. A `HEAD` counts its body, though it is
    /// not sent.
    pub tile_bytes: u64,
    /// Requests for avatar files, the exteriors of blocks and lists of blocks over HTTP, answered or not.
    pub blob_requests: u64,
    /// Of those, the ones answered `404`: the node had none of that name.
    pub blobs_missing: u64,
    /// Of those, the ones for an avatar file answered `503`: the node had sent as much as it may for then.
    pub avatars_refused: u64,
    /// Bytes of the avatar files sent, without headers.
    pub avatar_bytes_out: u64,
    /// Requests for an exterior, a list of blocks or an index of those answered `503`.
    pub exteriors_refused: u64,
    /// Bytes of the exteriors, lists and indexes sent over HTTP, without headers.
    pub exterior_bytes_out: u64,
    /// Requests for an index of lists over HTTP, answered or not.
    pub index_requests: u64,
}

/// A node that is listening but not yet serving. Call [`NodeServer::run`] or
/// [`NodeServer::spawn`].
pub struct NodeServer {
    server: Server,
    stun: tokio::net::UdpSocket,
    node: Node,
    discord: Option<discord::Discord>,
    clock: Clock,
    stats_every: Option<Duration>,
    follow: Option<PublishedList>,
    counters: Arc<Mutex<NodeCounters>>,
}

impl NodeServer {
    /// Starts listening.
    ///
    /// The state machine gets a fresh seed from the operating system at every call, so challenge
    /// nonces never repeat across restarts.
    ///
    /// Fails if the address cannot be bound.
    pub async fn bind(options: NodeOptions) -> io::Result<Self> {
        let mut server_config = ServerConfig::new(options.bind, MAX_NODE_MESSAGE_LEN);
        server_config.max_connections = options.max_connections;
        server_config.info = Some(info_page(&options.config.id));
        server_config.routes =
            [SkylineTile::PREFIX, BLOBS_PREFIX, ListRegion::PREFIX, VERSION_PATH].map(String::from).into();
        let server = Server::bind(server_config).await?;
        let stun = tokio::net::UdpSocket::bind(server.local_addr())
            .await
            .map_err(|e| io::Error::new(e.kind(), format!("cannot bind UDP {} for STUN: {e}", server.local_addr())))?;
        let node = Node::new(options.config, random32());
        Ok(Self {
            server,
            stun,
            node,
            discord: None,
            clock: Clock::new(),
            stats_every: options.stats_every,
            follow: options.follow,
            counters: Arc::new(Mutex::new(NodeCounters::default())),
        })
    }

    /// Enable activity notifications for pages on this node. Configure only one per world.
    pub fn discord(&mut self, url: String) -> Result<(), &'static str> {
        self.discord = Some(discord::Discord::start(url, self.node.config().max_sessions)?);
        self.node.watch_presence();
        Ok(())
    }

    /// The address the node is listening on.
    pub fn local_addr(&self) -> SocketAddr {
        self.server.local_addr()
    }

    /// The node's name.
    pub fn id(&self) -> NodeId {
        self.node.config().id
    }

    /// The URL a peer on this machine connects to: `ws://` and the listening address.
    pub fn url(&self) -> String {
        format!("ws://{}", self.local_addr())
    }

    /// Serves peers until `stop` completes, then drops the listener and every connection.
    pub async fn run(mut self, stop: impl Future<Output = ()>) {
        let bindings = stun::serve(self.stun);
        tokio::pin!(stop, bindings);
        let mut stats = tokio::time::interval(self.stats_every.unwrap_or(Duration::from_secs(3600)));
        stats.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        let mut activity = tokio::time::interval(Duration::from_secs(1));
        activity.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        let mut counters = NodeCounters::default();
        let mut due = Vec::new();
        let config = self.node.config();
        let mut lists = Following::new(self.follow.take(), config.id, &config.world);

        loop {
            // The counters are shown inside `pass`, which cannot send. So nothing of a pass is sent before
            // the counters tell of it.
            pass(&mut self.node, self.clock.now_ms(), &mut counters, &self.counters, &mut due, |conn| {
                self.server.writer_idle(conn)
            });
            if let Some(feed) = &mut self.discord {
                let now = self.clock.now_ms();
                for change in self.node.drain_presence() {
                    feed.change(change, now);
                }
            }
            for (conn, frame) in due.drain(..) {
                match frame {
                    Some(bytes) => {
                        // False means the connection is gone; its end is reported by `next_event`.
                        self.server.send(conn, bytes);
                    }
                    None => self.server.close(conn),
                }
            }

            let wake = match self.node.next_deadline_ms() {
                Some(deadline) => Duration::from_millis(deadline.saturating_sub(self.clock.now_ms())),
                None => Duration::from_secs(3600),
            };
            tokio::select! {
                _ = activity.tick(), if self.discord.is_some() => {
                    if let Some(feed) = &mut self.discord { feed.tick(self.clock.now_ms()); }
                }
                () = &mut bindings => unreachable!(),
                event = self.server.next_event() => {
                    handle(&mut self.node, self.clock.now_ms(), event, &mut counters);
                    // What has come meanwhile is taken before the next pass, so that what the pass sends one
                    // connection goes out in one write (see `pass`).
                    for _ in 0..EVENTS_PER_PASS {
                        let Some(event) = self.server.try_next_event() else { break };
                        handle(&mut self.node, self.clock.now_ms(), event, &mut counters);
                    }
                }
                () = tokio::time::sleep(wake) => {}
                Some(world) = lists.next() => self.node.set_world(world),
                _ = stats.tick(), if self.stats_every.is_some() => {
                    println!(
                        "connections {} sessions {} placed {} blocks {} visits {} | in {} frames {} B | out {} frames {} B \
                         | tiles {} asked {} unchanged {} B \
                         | blobs {} asked {} missing \
                         | avatars {} held {} B {} refused {} B sent \
                         | exteriors {} held {} B {} refused {} B sent \
                         | indexes {} asked",
                        counters.now.connections,
                        counters.now.sessions,
                        counters.now.placed,
                        counters.now.blocks,
                        counters.now.visits,
                        counters.frames_in,
                        counters.bytes_in,
                        counters.frames_out,
                        counters.bytes_out,
                        counters.tile_requests,
                        counters.tiles_unchanged,
                        counters.tile_bytes,
                        counters.blob_requests,
                        counters.blobs_missing,
                        counters.now.avatars,
                        counters.now.avatar_bytes,
                        counters.avatars_refused,
                        counters.avatar_bytes_out,
                        counters.now.exteriors,
                        counters.now.exterior_bytes,
                        counters.exteriors_refused,
                        counters.exterior_bytes_out,
                        counters.index_requests,
                    );
                }
                () = &mut stop => return,
            }
        }
    }

    /// Serves peers on a task of its own until the returned handle is stopped or dropped.
    pub fn spawn(self) -> NodeHandle {
        let (addr, id, counters) = (self.local_addr(), self.id(), self.counters.clone());
        let (stop, stopped) = oneshot::channel::<()>();
        // The task ends when `stop` is used or dropped: both complete the receiver.
        let task = tokio::spawn(self.run(async move {
            let _ = stopped.await;
        }));
        NodeHandle { addr, id, counters, stop, task }
    }
}

/// The path at which the node tells which release it is of and which versions it speaks: see
/// [`version_response`].
const VERSION_PATH: &str = "/version";

/// What the node answers `GET /version` with: as JSON, the release of the world's software it is of and the
/// newest versions of the protocol it was built with, `{"release":"1.1","node":2,"peer":1}`. `node` is the newest
/// version between a client and a node, and `peer` the newest between two peers, which the node passes on but
/// does not speak itself.
fn version_response() -> Response {
    let body = format!("{{\"release\":\"{RELEASE}\",\"node\":{NODE_VERSION},\"peer\":{PEER_VERSION}}}");
    let headers = [("Content-Type", "application/json"), ("Cache-Control", "no-cache")];
    Response {
        status: 200,
        headers: headers.map(|(name, value)| (name.into(), value.into())).into(),
        body: body.into_bytes().into(),
    }
}

/// What the node answers a request for a path under `/skyline` with: see [`SkylineTile`].
fn tile_response(node: &mut Node, path: &str, if_none_match: Option<&str>) -> Response {
    let tile = match SkylineTile::from_path(path) {
        Ok(tile) => tile,
        Err(TilePathError::BadTile) => return Response::status(400),
        Err(TilePathError::NotFound | TilePathError::Elsewhere) => return Response::status(404),
    };
    let (status, etag, body) = match node.skyline_tile(tile, if_none_match) {
        TileAnswer::Unchanged { etag } => (304, etag, Vec::new().into()),
        TileAnswer::Body { etag, bytes } => (200, etag, bytes),
    };
    let headers = [
        ("Content-Type", "application/octet-stream"),
        ("Cache-Control", "no-cache"),
        ("Access-Control-Expose-Headers", "ETag"),
        ("ETag", &etag),
    ];
    Response { status, headers: headers.map(|(name, value)| (name.into(), value.into())).into(), body }
}

/// The answer with a file, or why there is none, which no cache may keep. `kept` is the `Cache-Control` of a file.
fn file_response(file: AvatarFile, kept: &str) -> Response {
    let body = match file {
        AvatarFile::Found(bytes) => bytes,
        AvatarFile::Missing => return Response::status(404),
        AvatarFile::Spent => return Response::status(503),
    };
    let headers =
        [("Content-Type", "application/octet-stream"), ("X-Content-Type-Options", "nosniff"), ("Cache-Control", kept)];
    Response { status: 200, headers: headers.map(|(name, value)| (name.into(), value.into())).into(), body }
}

/// What the node answers a request for a path under `/blocks` with: see the docs of `lists.rs` in [`mv_proto`].
fn index_response(node: &mut Node, path: &str, head: bool, now: u64, counters: &mut NodeCounters) -> Response {
    counters.index_requests += 1;
    let Some(region) = ListRegion::from_path(path) else { return Response::status(404) };
    let index = node.block_index(region, head, now);
    match &index {
        AvatarFile::Found(bytes) if !head => counters.exterior_bytes_out += bytes.len() as u64,
        AvatarFile::Spent => counters.exteriors_refused += 1,
        _ => {}
    }
    file_response(index, &format!("public, max-age={LIST_INDEX_KEPT_S}"))
}

/// What the node answers a request for a path under `/blobs` with: see *Blobs of a node* in the docs of `blob.rs` in
/// [`mv_proto`].
fn blob_response(node: &mut Node, path: &str, head: bool, now: u64, counters: &mut NodeCounters) -> Response {
    counters.blob_requests += 1;
    let sent = |bytes: &[u8]| if head { 0 } else { bytes.len() as u64 };
    // An exterior first: a node that has no avatar file of this name may ask somebody to send it.
    let file = blob_from_path(path).map_or(AvatarFile::Missing, |hash| match node.exterior_file(&hash, head, now) {
        AvatarFile::Missing => {
            let file = node.avatar_file(&hash, head, now);
            match &file {
                AvatarFile::Found(bytes) => counters.avatar_bytes_out += sent(bytes),
                AvatarFile::Spent => counters.avatars_refused += 1,
                AvatarFile::Missing => {}
            }
            file
        }
        file => {
            match &file {
                AvatarFile::Found(bytes) => counters.exterior_bytes_out += sent(bytes),
                _ => counters.exteriors_refused += 1,
            }
            file
        }
    });
    counters.blobs_missing += u64::from(file == AvatarFile::Missing);
    file_response(file, "public, max-age=31536000, immutable")
}

/// Tells the state machine of one event of the server.
fn handle(node: &mut Node, now: u64, event: ServerEvent, counters: &mut NodeCounters) {
    match event {
        ServerEvent::Connected { conn, .. } => node.connected(ConnId(conn), now),
        ServerEvent::Frame { conn, bytes } => {
            counters.frames_in += 1;
            counters.bytes_in += bytes.len() as u64;
            match ClientToNode::decode(&bytes) {
                Ok(message) => node.received(ConnId(conn), message, now),
                Err(_) => node.protocol_error(ConnId(conn), now),
            }
        }
        ServerEvent::Disconnected { conn } => node.disconnected(ConnId(conn), now),
        ServerEvent::Request { path, reply, .. } if path.split('?').next() == Some(VERSION_PATH) => {
            reply.send(version_response());
        }
        ServerEvent::Request { path, head, reply, .. } if path.starts_with(BLOBS_PREFIX) => {
            reply.send(blob_response(node, &path, head, now, counters));
        }
        ServerEvent::Request { path, head, reply, .. } if path.starts_with(ListRegion::PREFIX) => {
            reply.send(index_response(node, &path, head, now, counters));
        }
        ServerEvent::Request { path, if_none_match, reply, .. } => {
            let response = tile_response(node, &path, if_none_match.as_deref());
            counters.tile_requests += 1;
            counters.tiles_unchanged += u64::from(response.status == 304);
            counters.tile_bytes += response.body.len() as u64 * u64::from(response.status == 200);
            reply.send(response);
        }
    }
}

/// How many relayed bytes one pass gives a connection whose writer had nothing waiting, at most, beyond the frame
/// that crosses it. A frame waits in the state machine until then, where a newer pose can take its place and the
/// links of the receiver take turns, rather than in the writer.
const RELAY_PER_PASS: usize = 4 * 1024;

/// How many events that have come already the loop takes after the one it waited for, before its next pass.
const EVENTS_PER_PASS: usize = 256;

/// One pass of a node's loop over its state machine: the state machine is told the time, everything it
/// asks for is put in `due` in the order it asks (a frame to send on a connection, or `None` to close
/// it), and the counters are shown to whoever holds the node's handle.
///
/// The counters are shown here, before the caller has anything to send. So whoever has heard something
/// from the node finds that its counters already tell of it: a peer that was sent Welcome is counted as
/// a session, and a host that was sent Claimed as a block. A test may then read a counter the moment it
/// has an answer, without waiting for it.
fn pass(
    node: &mut Node,
    now_ms: u64,
    counters: &mut NodeCounters,
    shown: &Mutex<NodeCounters>,
    due: &mut Vec<(u64, Option<Vec<u8>>)>,
    writable: impl Fn(u64) -> bool,
) {
    node.tick(now_ms);
    // Relayed frames, behind any pending coordination, go only to a connection whose writer has nothing
    // waiting, and to each up to `RELAY_PER_PASS` bytes in all, which its writer then sends in one write.
    let mut scheduled = std::collections::BTreeMap::<ConnId, usize>::new();
    let room = |scheduled: &std::collections::BTreeMap<ConnId, usize>, conn: ConnId| {
        scheduled.get(&conn).is_none_or(|bytes| *bytes < RELAY_PER_PASS) && writable(conn.0)
    };
    while let Some(output) = node.poll_output_when(|conn| room(&scheduled, conn)) {
        match output {
            NodeOutput::Send { conn, message } => {
                let bytes = message.encode();
                *scheduled.entry(conn).or_default() += bytes.len();
                counters.frames_out += 1;
                counters.bytes_out += bytes.len() as u64;
                due.push((conn.0, Some(bytes)));
            }
            NodeOutput::Close { conn } => due.push((conn.0, None)),
        }
    }
    counters.now = node.stats();
    *shown.lock().unwrap_or_else(PoisonError::into_inner) = *counters;
}

/// A node serving on its own task. Dropping the handle stops the node.
pub struct NodeHandle {
    addr: SocketAddr,
    id: NodeId,
    counters: Arc<Mutex<NodeCounters>>,
    stop: oneshot::Sender<()>,
    task: JoinHandle<()>,
}

impl NodeHandle {
    /// The address the node is listening on.
    pub fn local_addr(&self) -> SocketAddr {
        self.addr
    }

    /// The node's name.
    pub fn id(&self) -> NodeId {
        self.id
    }

    /// The URL a peer on this machine connects to: `ws://` and the listening address.
    pub fn url(&self) -> String {
        format!("ws://{}", self.addr)
    }

    /// What the node has done so far, as of its last pass through its loop. The node shows its counters
    /// before it sends what that pass made due, so they tell at least of everything a peer has heard from
    /// it.
    pub fn counters(&self) -> NodeCounters {
        *self.counters.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Stops the node and waits until its task has ended: every connection is dropped. The
    /// listening port is released a moment later, when the listener's own task has wound up.
    pub async fn stop(self) {
        let _ = self.stop.send(());
        let _ = self.task.await;
    }
}

/// 32 bytes from the operating system's random source.
pub fn random32() -> [u8; 32] {
    let mut bytes = [0u8; 32];
    getrandom::fill(&mut bytes).expect("the operating system provides randomness");
    bytes
}

/// A node name from 32 bytes.
pub fn node_id(bytes: [u8; 32]) -> NodeId {
    NodeId(Bytes32(bytes))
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

/// Reads an address and a port to listen on, such as `127.0.0.1:7700` or `localhost:7700`. A host name
/// is looked up here, once, and stands for the first address found; that can take a while. What is wrong
/// is said in words for a person.
pub fn bind_address(text: &str) -> Result<SocketAddr, String> {
    match text.to_socket_addrs() {
        Ok(mut found) => found.next().ok_or_else(|| format!("no address is known for the name in {text}")),
        Err(error) if error.kind() == io::ErrorKind::InvalidInput => {
            Err(format!("{text} is not an address and a port, such as 127.0.0.1:7700, nor a host name and a port"))
        }
        Err(error) => Err(format!("no address is known for the name in {text}: {error}")),
    }
}

/// The relay's limits when all that is passed on for others may take `kilobytes` of 1000 bytes a second,
/// or why it may not be that.
pub fn relay_limits(kilobytes: u64) -> Result<RelayLimits, String> {
    let lowest = RelayLimits::MIN_TOTAL / 1000;
    let total = kilobytes.checked_mul(1000).and_then(|bytes| u32::try_from(bytes).ok());
    let total = total.ok_or_else(|| format!("at most {}", u32::MAX / 1000))?;
    RelayLimits::with_total(total).ok_or_else(|| {
        format!(
            "at least {lowest}: with less, a few pairs of people who need it at once stop each other's downloads, \
             and below 75 the longest messages do not fit at all"
        )
    })
}

/// How the node holds avatar files when it may send `gigabytes` of 1000 000 000 bytes a month, and `address` is where a
/// cache of them is, as whoever runs the node gave it. What is wrong is said in words for a person.
pub fn avatar_config(gigabytes: Option<u64>, address: Option<&str>) -> Result<AvatarConfig, String> {
    let mut config = AvatarConfig::default();
    if let Some(gigabytes) = gigabytes {
        config.traffic = in_bytes(gigabytes).map_err(|error| format!("--avatar-traffic: {error}"))?;
    }
    config.address = address.map(cdn_address).transpose().map_err(|error| format!("--cdn-url: {error}"))?;
    Ok(config)
}

/// How the node hands out the exteriors of blocks when it may send `gigabytes` of them a month over HTTP.
pub fn exterior_config(gigabytes: Option<u64>) -> Result<ExteriorConfig, String> {
    let mut config = ExteriorConfig::default();
    if let Some(gigabytes) = gigabytes {
        config.traffic = in_bytes(gigabytes).map_err(|error| format!("--exterior-traffic: {error}"))?;
    }
    Ok(config)
}

fn in_bytes(gigabytes: u64) -> Result<u64, String> {
    gigabytes.checked_mul(1_000_000_000).ok_or_else(|| format!("at most {}", u64::MAX / 1_000_000_000))
}

/// The address of a cache of avatar files as the node names it to pages: without a `/` at its end.
fn cdn_address(text: &str) -> Result<String, String> {
    let wrong = |what: &str| Err(format!("{text} {what}. It is like https://cdn.example.com"));
    let address = text.trim_end_matches('/');
    let Some(rest) = address.strip_prefix("https://") else {
        return wrong("does not begin with https://, and a page fetches from nothing else");
    };
    if rest.split('/').next().is_some_and(|place| place.contains('@')) {
        return wrong("has a login in it, which every visitor would be told");
    }
    if rest.contains(['?', '#']) {
        return wrong("has a query or a fragment, and the name of a file is to follow it");
    }
    if !world::is_place(rest) {
        return wrong("is not an address");
    }
    if address.len() > MAX_CACHE_ADDRESS_LEN {
        return wrong(&format!("is longer than {MAX_CACHE_ADDRESS_LEN} bytes"));
    }
    Ok(address.to_owned())
}

/// Reads the world from the text of a world file, `world.json`: an object whose `nodes` is a list of
/// objects, each with its name in `id`, and whose `areas`, if it has any, are as [`world`] reads them. A
/// node needs no more of the file than that, so everything else in it is left unread. What is wrong with a
/// text that is no world file, or with areas that break a rule of [`World::new`], is said in words for a
/// person.
pub fn world_file(text: &str) -> Result<World, String> {
    let file = parse_world(text)?;
    world::world_of(names(&file)?, &file)
}

/// The JSON of a world file.
fn parse_world(text: &str) -> Result<serde_json::Value, String> {
    serde_json::from_str(text).map_err(|error| format!("it is not JSON: {error}"))
}

/// The names of the nodes that a world file lists.
fn names(world: &serde_json::Value) -> Result<Vec<NodeId>, String> {
    let nodes = world.get("nodes").and_then(|nodes| nodes.as_array()).ok_or("it has no list \"nodes\"")?;
    let name = |(index, node): (usize, &serde_json::Value)| {
        let id = node.get("id").and_then(|id| id.as_str()).and_then(parse_hex32);
        id.map(node_id).ok_or_else(|| format!("the \"id\" of node {} of its list is not 64 hex digits", index + 1))
    };
    nodes.iter().enumerate().map(name).collect()
}

/// Writes bytes as lower-case hex digits.
pub fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

/// Unix milliseconds that never go backwards: the wall clock at start plus time elapsed since.
struct Clock {
    start_unix_ms: u64,
    start: Instant,
}

impl Clock {
    fn new() -> Self {
        let start_unix_ms = SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_millis() as u64);
        Self { start_unix_ms, start: Instant::now() }
    }

    fn now_ms(&self) -> u64 {
        self.start_unix_ms + self.start.elapsed().as_millis() as u64
    }
}

/// What the node answers a plain web request on its port: who it is, the release of the world's software
/// it is of, and which versions of the protocol between clients and nodes it speaks, the newest as
/// `protocol` and the oldest as `oldest`. A program can read the JSON to learn the node's id before
/// connecting.
fn info_page(id: &NodeId) -> InfoPage {
    let id = hex(&id.0.0);
    let version = env!("CARGO_PKG_VERSION");
    let protocol = match NODE_VERSION_OLDEST {
        NODE_VERSION => format!("{NODE_VERSION}"),
        oldest => format!("{NODE_VERSION}, and from {oldest} on"),
    };
    InfoPage {
        html: format!(
            "<!doctype html><meta charset=\"utf-8\"><title>mv-node</title>\
             <pre>mv-node {version}\nid       {id}\nrelease  {RELEASE}\nprotocol {protocol}\n\n\
             This is a metaverse node. Connect to this address with a WebSocket.</pre>\n"
        ),
        json: format!(
            "{{\"software\":\"mv-node\",\"version\":\"{version}\",\"id\":\"{id}\",\"release\":\"{RELEASE}\",\
             \"protocol\":{NODE_VERSION},\"oldest\":{NODE_VERSION_OLDEST}}}\n"
        ),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hex_survives_a_round_trip_and_bad_text_is_refused() {
        let bytes: [u8; 32] = std::array::from_fn(|index| index as u8 * 7);
        assert_eq!(parse_hex32(&hex(&bytes)), Some(bytes));
        assert_eq!(parse_hex32("abc"), None);
        assert_eq!(parse_hex32(&"g".repeat(64)), None);
        assert_eq!(parse_hex32(&"é".repeat(32)), None);
        // A sign is not a digit, though Rust reads "+f" as a number.
        assert_eq!(parse_hex32(&"+f".repeat(32)), None);
    }

    #[test]
    fn a_bind_address_is_an_address_or_a_name_that_is_known() {
        for text in ["192.0.2.7:443", "0.0.0.0:0", "[::1]:7700"] {
            assert_eq!(bind_address(text), Ok(text.parse().unwrap()));
        }
        let local = bind_address("localhost:7700").unwrap();
        assert!(local.ip().is_loopback() && local.port() == 7700, "{local}");
        for text in ["", "127.0.0.1", "localhost", "localhost:", "localhost:web", "localhost:70000"] {
            assert!(bind_address(text).unwrap_err().contains("is not an address and a port"), "{text}");
        }
        // Names that end so never exist (RFC 6761).
        let error = bind_address("node.invalid:443").unwrap_err();
        assert!(error.starts_with("no address is known for the name in node.invalid:443"), "{error}");
    }

    #[test]
    fn the_relays_total_is_given_in_kilobytes_and_has_a_floor() {
        let limits = relay_limits(1000).unwrap();
        assert_eq!((limits.total, limits.total_blob), (1_000_000, 500_000));
        assert!(relay_limits(100).is_ok());
        assert!(relay_limits(99).unwrap_err().starts_with("at least 100: "));
        assert!(relay_limits(0).is_err());
        assert_eq!(relay_limits(4_294_968).unwrap_err(), "at most 4294967");
        assert!(relay_limits(u64::MAX).is_err());
    }

    #[test]
    fn a_months_avatar_traffic_is_given_in_gigabytes_and_a_caches_address_is_checked() {
        assert_eq!(avatar_config(None, None), Ok(AvatarConfig::default()));
        assert_eq!(avatar_config(None, None).unwrap().traffic, 100_000_000_000);
        assert_eq!(avatar_config(Some(0), None).unwrap().traffic, 0);
        assert_eq!(avatar_config(Some(250), None).unwrap().traffic, 250_000_000_000);
        assert_eq!(avatar_config(Some(u64::MAX), None).unwrap_err(), "--avatar-traffic: at most 18446744073");

        let address = |text: &str| avatar_config(None, Some(text)).map(|config| config.address.unwrap());
        for (text, taken) in [
            ("https://cdn.example.com", "https://cdn.example.com"),
            ("https://cdn.example.com/", "https://cdn.example.com"),
            ("https://cdn.example.com:8443/lobby/", "https://cdn.example.com:8443/lobby"),
        ] {
            assert_eq!(address(text), Ok(taken.to_owned()));
            // What the node takes, clients do not refuse.
            assert!(mv_proto::is_cache_address(taken));
        }
        for (text, what) in [
            ("http://cdn.example.com", "does not begin with https://"),
            ("cdn.example.com", "does not begin with https://"),
            ("", "does not begin with https://"),
            ("https://me:secret@cdn.example.com", "has a login in it"),
            ("https://me@cdn.example.com/x", "has a login in it"),
            ("https://cdn.example.com?key=1", "has a query or a fragment"),
            ("https://cdn.example.com/#top", "has a query or a fragment"),
            ("https://", "does not begin with https://"),
            ("https://cdn example.com", "is not an address"),
            ("https://cdn.example.com:99999", "is not an address"),
            ("https://cdn.example.com/a b", "is not an address"),
        ] {
            let error = address(text).unwrap_err();
            assert!(error.starts_with("--cdn-url: ") && error.contains(what), "{text}: {error}");
        }
        assert!(address(&format!("https://example.com/{}", "a".repeat(300))).unwrap_err().contains("longer than 256"));
    }

    #[test]
    fn a_world_file_gives_the_names_of_its_nodes_and_a_bad_one_says_what_is_wrong() {
        let world_nodes = |text: &str| world_file(text).map(|world| world.nodes().to_vec());
        let (one, two) = ("0a".repeat(32), "F7".repeat(32));
        let text = format!(
            r#"{{ "page": "https://world.example/", "nodes": [
                {{ "id": "{one}", "url": "wss://one.example" }}, {{ "id": "{two}", "url": "ws://192.0.2.7:7700" }} ] }}"#
        );
        assert_eq!(world_file(&text), Ok(World::plain(vec![node_id([0x0a; 32]), node_id([0xf7; 32])])));
        assert_eq!(world_nodes(r#"{ "nodes": [] }"#), Ok(Vec::new()));

        assert!(world_nodes("nodes").unwrap_err().starts_with("it is not JSON: "));
        for text in ["[]", "{}", r#"{ "nodes": {} }"#] {
            assert_eq!(world_nodes(text).unwrap_err(), "it has no list \"nodes\"");
        }
        let short = format!(r#"{{ "nodes": [{{ "id": "{one}" }}, {{ "id": "0a" }}] }}"#);
        for text in [&short, &format!(r#"{{ "nodes": [{{ "id": "{one}" }}, "{two}"] }}"#)] {
            assert_eq!(world_nodes(text).unwrap_err(), "the \"id\" of node 2 of its list is not 64 hex digits");
        }
    }

    #[test]
    fn a_pass_shows_the_counters_before_it_hands_over_what_it_made_due() {
        use mv_proto::mv_identity::RootKey;
        use mv_proto::{BlockBounds, DOMAIN_NODE_AUTH, NodeToClient, auth_message};

        let mut node = Node::new(NodeConfig::new(node_id([7; 32])), [1; 32]);
        let shown = Mutex::new(NodeCounters::default());
        let (mut counters, mut due) = (NodeCounters::default(), Vec::new());
        // One pass after something happened to the node. Returns what the handle shows once the pass is
        // over, which is before anything of it is sent: `due` is all the pass leaves to send.
        let mut pass_at = |node: &mut Node, now_ms: u64, due: &mut Vec<(u64, Option<Vec<u8>>)>| {
            due.clear();
            pass(node, now_ms, &mut counters, &shown, due, |_| true);
            *shown.lock().unwrap()
        };
        let only_frame = |due: &[(u64, Option<Vec<u8>>)]| match due {
            [(4, Some(bytes))] => NodeToClient::decode(bytes).expect("the node sends valid messages"),
            other => panic!("expected one frame for connection 4, got {other:?}"),
        };

        // A challenge is due and not sent, and the counters already tell of it and of the connection.
        node.connected(ConnId(4), 1_000);
        let seen = pass_at(&mut node, 1_000, &mut due);
        let NodeToClient::Challenge { node: named, nonce } = only_frame(&due) else { panic!("expected a challenge") };
        let challenge_len = due[0].1.as_ref().unwrap().len() as u64;
        assert_eq!((seen.now.connections, seen.now.sessions), (1, 0));
        assert_eq!((seen.frames_out, seen.bytes_out), (1, challenge_len));

        // The same for a welcome and the session it tells of. What the node says of avatar files goes with it.
        let identity = RootKey::from_seed(&[3; 32]).device(&[3; 32], u64::MAX);
        let signature = identity.key.sign(DOMAIN_NODE_AUTH, &auth_message(&named, &nonce));
        let auth = ClientToNode::Auth { version: NODE_VERSION, cert: identity.cert.clone(), signature };
        node.received(ConnId(4), auth, 1_010);
        let seen = pass_at(&mut node, 1_010, &mut due);
        let told = due.pop().and_then(|(_, frame)| frame).expect("two frames");
        assert!(matches!(NodeToClient::decode(&told), Ok(NodeToClient::Avatars(_))));
        assert!(matches!(only_frame(&due), NodeToClient::Welcome(_)));
        assert_eq!((seen.now.sessions, seen.now.blocks, seen.frames_out), (1, 0, 3));

        // And for a granted claim and the block it tells of.
        let bounds = BlockBounds { min: [12, 12], size: [10, 10], height: 5 };
        node.received(ConnId(4), ClientToNode::Claim { bounds, max_visitors: 4 }, 1_020);
        let seen = pass_at(&mut node, 1_020, &mut due);
        assert_eq!(only_frame(&due), NodeToClient::Claimed { bounds });
        assert_eq!((seen.now.sessions, seen.now.blocks, seen.frames_out), (1, 1, 4));

        // A connection the node gives up is handed over in the node's order, its goodbye and then its
        // close, and is counted as gone with all it held.
        node.protocol_error(ConnId(4), 1_030);
        let seen = pass_at(&mut node, 1_030, &mut due);
        assert!(matches!(&due[..], [(4, Some(_)), (4, None)]), "{due:?}");
        assert_eq!((seen.now.connections, seen.now.sessions, seen.now.blocks, seen.frames_out), (0, 0, 0, 5));
    }

    #[test]
    fn the_clock_gives_unix_milliseconds_and_does_not_go_backwards() {
        let clock = Clock::new();
        let first = clock.now_ms();
        let second = clock.now_ms();
        // Later than 2020, which rules out a clock counting from the start of the process.
        assert!(first > 1_577_836_800_000);
        assert!(second >= first);
    }
}
