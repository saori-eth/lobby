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

mod stun;

use std::future::Future;
use std::io;
use std::net::{SocketAddr, ToSocketAddrs};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use mv_node_core::{ConnId, Node, NodeConfig, NodeOutput, NodeStats, RelayLimits};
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
}

/// A node that is listening but not yet serving. Call [`NodeServer::run`] or
/// [`NodeServer::spawn`].
pub struct NodeServer {
    server: Server,
    stun: tokio::net::UdpSocket,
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
        let stun = tokio::net::UdpSocket::bind(server.local_addr())
            .await
            .map_err(|e| io::Error::new(e.kind(), format!("cannot bind UDP {} for STUN: {e}", server.local_addr())))?;
        let node = Node::new(options.config, random32());
        Ok(Self {
            server,
            stun,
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
        let bindings = stun::serve(self.stun);
        tokio::pin!(stop, bindings);
        let mut stats = tokio::time::interval(self.stats_every.unwrap_or(Duration::from_secs(3600)));
        stats.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        let mut counters = NodeCounters::default();
        let mut due = Vec::new();

        loop {
            // The counters are shown inside `pass`, which cannot send. So nothing of a pass is sent before
            // the counters tell of it.
            pass(&mut self.node, self.clock.now_ms(), &mut counters, &self.counters, &mut due, |conn| {
                self.server.writer_idle(conn)
            });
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
                () = &mut bindings => unreachable!(),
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
                        "connections {} sessions {} placed {} blocks {} visits {} | in {} frames {} B | out {} frames {} B",
                        counters.now.connections,
                        counters.now.sessions,
                        counters.now.placed,
                        counters.now.blocks,
                        counters.now.visits,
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
    // At most one relay per idle writer per pass, behind any pending coordination.
    let mut scheduled = std::collections::BTreeSet::new();
    while let Some(output) = node.poll_output_when(|conn| !scheduled.contains(&conn) && writable(conn.0)) {
        match output {
            NodeOutput::Send { conn, message } => {
                scheduled.insert(conn);
                let bytes = message.encode();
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

/// Reads the names of the world's nodes from the text of a world file, `world.json`: an object whose
/// `nodes` is a list of objects, each with its name in `id`. A node needs no more of the file than that,
/// so everything else in it is left unread. What is wrong with a text that is no world file is said in
/// words for a person.
pub fn world_nodes(text: &str) -> Result<Vec<NodeId>, String> {
    let world: serde_json::Value = serde_json::from_str(text).map_err(|error| format!("it is not JSON: {error}"))?;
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
    fn a_world_file_gives_the_names_of_its_nodes_and_a_bad_one_says_what_is_wrong() {
        let (one, two) = ("0a".repeat(32), "F7".repeat(32));
        let text = format!(
            r#"{{ "page": "https://world.example/", "nodes": [
                {{ "id": "{one}", "url": "wss://one.example" }}, {{ "id": "{two}", "url": "ws://192.0.2.7:7700" }} ] }}"#
        );
        assert_eq!(world_nodes(&text), Ok(vec![node_id([0x0a; 32]), node_id([0xf7; 32])]));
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

        // The same for a welcome and the session it tells of.
        let identity = RootKey::from_seed(&[3; 32]).device(&[3; 32], u64::MAX);
        let signature = identity.key.sign(DOMAIN_NODE_AUTH, &auth_message(&named, &nonce));
        let auth = ClientToNode::Auth { version: PROTOCOL_VERSION, cert: identity.cert.clone(), signature };
        node.received(ConnId(4), auth, 1_010);
        let seen = pass_at(&mut node, 1_010, &mut due);
        assert!(matches!(only_frame(&due), NodeToClient::Welcome(_)));
        assert_eq!((seen.now.sessions, seen.now.blocks, seen.frames_out), (1, 0, 2));

        // And for a granted claim and the block it tells of.
        let bounds = BlockBounds { min: [2, 2], size: [10, 10], height: 5 };
        node.received(ConnId(4), ClientToNode::Claim { bounds, max_visitors: 4 }, 1_020);
        let seen = pass_at(&mut node, 1_020, &mut due);
        assert_eq!(only_frame(&due), NodeToClient::Claimed { bounds });
        assert_eq!((seen.now.sessions, seen.now.blocks, seen.frames_out), (1, 1, 3));

        // A connection the node gives up is handed over in the node's order, its goodbye and then its
        // close, and is counted as gone with all it held.
        node.protocol_error(ConnId(4), 1_030);
        let seen = pass_at(&mut node, 1_030, &mut due);
        assert!(matches!(&due[..], [(4, Some(_)), (4, None)]), "{due:?}");
        assert_eq!((seen.now.connections, seen.now.sessions, seen.now.blocks, seen.frames_out), (0, 0, 0, 4));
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
