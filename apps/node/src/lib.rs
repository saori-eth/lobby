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
//! TLS is left to a reverse proxy in front of the node, as is usual for relays.
//!
//! # Stopping
//!
//! A node that stops drops its listener and every connection at once. Peers are not told: nothing
//! the node holds needs handing over, and `mv-node-core` has no call that says goodbye to
//! everybody.

use std::future::Future;
use std::io;
use std::net::SocketAddr;
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use mv_node_core::{ConnId, Node, NodeConfig, NodeOutput, NodeStats};
use mv_proto::mv_identity::Bytes32;
use mv_proto::{ClientToNode, MAX_NODE_MESSAGE_LEN, Message, NodeId, PROTOCOL_VERSION};
use mv_ws::{InfoPage, Server, ServerConfig, ServerEvent};
use tokio::sync::oneshot;
use tokio::task::JoinHandle;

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
}

impl NodeOptions {
    /// The usual setup for the node named `id`, listening on `bind`: the default [`NodeConfig`],
    /// 20 000 connections and no counters printed.
    pub fn new(bind: SocketAddr, id: NodeId) -> Self {
        Self { bind, config: NodeConfig::new(id), max_connections: 20_000, stats_every: None }
    }
}

/// What a running node has done so far, for display and for tests.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct NodeCounters {
    /// How busy the state machine is now: connections, sessions and placed peers.
    pub now: NodeStats,
    /// Frames received from peers.
    pub frames_in: u64,
    /// Frames sent to peers.
    pub frames_out: u64,
    /// Bytes of the frames received.
    pub bytes_in: u64,
    /// Bytes of the frames sent.
    pub bytes_out: u64,
}

/// A node that is listening but not yet serving. Call [`NodeServer::run`] or
/// [`NodeServer::spawn`].
pub struct NodeServer {
    server: Server,
    node: Node,
    clock: Clock,
    stats_every: Option<Duration>,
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
        let server = Server::bind(server_config).await?;
        let node = Node::new(options.config, random32());
        Ok(Self {
            server,
            node,
            clock: Clock::new(),
            stats_every: options.stats_every,
            counters: Arc::new(Mutex::new(NodeCounters::default())),
        })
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
        tokio::pin!(stop);
        let mut stats = tokio::time::interval(self.stats_every.unwrap_or(Duration::from_secs(3600)));
        stats.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        let mut counters = NodeCounters::default();

        loop {
            let now = self.clock.now_ms();
            self.node.tick(now);
            while let Some(output) = self.node.poll_output() {
                match output {
                    NodeOutput::Send { conn, message } => {
                        let bytes = message.encode();
                        counters.frames_out += 1;
                        counters.bytes_out += bytes.len() as u64;
                        self.server.send(conn.0, bytes);
                    }
                    NodeOutput::Close { conn } => self.server.close(conn.0),
                }
            }
            counters.now = self.node.stats();
            *self.counters.lock().unwrap_or_else(PoisonError::into_inner) = counters;

            let wake = match self.node.next_deadline_ms() {
                Some(deadline) => Duration::from_millis(deadline.saturating_sub(self.clock.now_ms())),
                None => Duration::from_secs(3600),
            };
            tokio::select! {
                event = self.server.next_event() => {
                    let now = self.clock.now_ms();
                    match event {
                        ServerEvent::Connected { conn, .. } => self.node.connected(ConnId(conn), now),
                        ServerEvent::Frame { conn, bytes } => {
                            counters.frames_in += 1;
                            counters.bytes_in += bytes.len() as u64;
                            match ClientToNode::decode(&bytes) {
                                Ok(message) => self.node.received(ConnId(conn), message, now),
                                Err(_) => self.node.protocol_error(ConnId(conn), now),
                            }
                        }
                        ServerEvent::Disconnected { conn } => self.node.disconnected(ConnId(conn), now),
                    }
                }
                () = tokio::time::sleep(wake) => {}
                _ = stats.tick(), if self.stats_every.is_some() => {
                    println!(
                        "connections {} sessions {} placed {} | in {} frames {} B | out {} frames {} B",
                        counters.now.connections,
                        counters.now.sessions,
                        counters.now.placed,
                        counters.frames_in,
                        counters.bytes_in,
                        counters.frames_out,
                        counters.bytes_out,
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

    /// What the node has done so far, as of its last pass through its loop.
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

/// What the node answers a plain web request on its port: who it is and which protocol it speaks.
/// A program can read the JSON to learn the node's id before connecting.
fn info_page(id: &NodeId) -> InfoPage {
    let id = hex(&id.0.0);
    let version = env!("CARGO_PKG_VERSION");
    InfoPage {
        html: format!(
            "<!doctype html><meta charset=\"utf-8\"><title>mv-node</title>\
             <pre>mv-node {version}\nid       {id}\nprotocol {PROTOCOL_VERSION}\n\n\
             This is a metaverse node. Connect to this address with a WebSocket.</pre>\n"
        ),
        json: format!(
            "{{\"software\":\"mv-node\",\"version\":\"{version}\",\"id\":\"{id}\",\"protocol\":{PROTOCOL_VERSION}}}\n"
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
