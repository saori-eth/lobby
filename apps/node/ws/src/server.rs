//! The listening side: many client connections, one stream of events.

use std::collections::HashMap;
use std::io;
use std::net::SocketAddr;
use std::panic::AssertUnwindSafe;
use std::sync::Arc;
use std::time::Duration;

use futures_util::FutureExt;
use tokio::net::{TcpListener, TcpSocket, TcpStream};
use tokio::sync::{OwnedSemaphorePermit, Semaphore, mpsc, oneshot};
use tokio::task::JoinHandle;
use tokio::time::{sleep, timeout};
use tokio_tungstenite::accept_async_with_config;

use crate::http::{self, InfoPage, Opening, Reply};
use crate::link;

/// Events from all connections wait here for the caller. When it is full, connections stop reading
/// from their sockets until the caller catches up.
const EVENT_QUEUE: usize = 1024;

/// Read buffer allocated for every connection. Small, because a node holds many connections and
/// most frames are short; a longer frame grows the buffer for as long as it is needed.
const READ_BUFFER: usize = 4096;

/// How many connections the system may hold ready for the server to accept. The usual default of
/// 128 is too few when many clients connect at the same moment, for example after a node
/// restarts: the system then drops connection attempts and the clients retry a second later.
const LISTEN_BACKLOG: u32 = 1024;

/// How long to wait before accepting again after the system refuses to hand over a connection,
/// for example because the process is out of file descriptors.
const ACCEPT_ERROR_PAUSE: Duration = Duration::from_secs(1);

/// How a [`Server`] listens and what it tolerates from clients.
#[derive(Clone, Debug)]
pub struct ServerConfig {
    /// The address and port to listen on. Port 0 asks the system for any free port;
    /// [`Server::local_addr`] then says which one it gave.
    pub bind: SocketAddr,
    /// The longest frame allowed, in bytes, in either direction. A client that sends a longer one
    /// is disconnected, and so is a connection the caller tries to send a longer one to. Callers
    /// pass their protocol's limit.
    pub max_frame_len: usize,
    /// How many outbound frames may wait for one connection. When a frame is sent to a connection
    /// whose queue is full, that client is reading too slowly and is disconnected. At least 1.
    pub send_queue: usize,
    /// A ping is sent to every client this often. A client from which nothing has arrived for
    /// twice this long is disconnected, and so is one that has not finished the WebSocket
    /// handshake, or has not accepted a frame being written to it, within twice this long.
    /// More than zero and at most one day.
    pub ping_interval: Duration,
    /// The most connections held at once, counting those still in the handshake. Connections
    /// beyond this are dropped as soon as they are accepted.
    pub max_connections: usize,
    /// What to answer a plain web request on this port: one that does not ask to become a
    /// WebSocket. With `None` such a request is told `426 Upgrade Required`.
    pub info: Option<InfoPage>,
    /// Paths whose plain web requests the caller answers: a `GET` or `HEAD` for one of these, or for one of
    /// them followed by `/` or `?` and more, comes as [`ServerEvent::Request`]. Such a request is no
    /// connection, but holds a place among [`ServerConfig::max_connections`] while it waits. The server
    /// itself answers a preflight (`OPTIONS`) for one of them, letting a page from any site send
    /// `If-None-Match`, and refuses other methods with `405`. Empty by default.
    pub routes: Vec<String>,
}

impl ServerConfig {
    /// A configuration with the usual values: a queue of 1024 outbound frames per connection, a
    /// ping every 20 seconds and at most 4096 connections.
    pub fn new(bind: SocketAddr, max_frame_len: usize) -> Self {
        Self {
            bind,
            max_frame_len,
            send_queue: 1024,
            ping_interval: Duration::from_secs(20),
            max_connections: 4096,
            info: None,
            routes: Vec::new(),
        }
    }
}

/// Something that happened on one of a [`Server`]'s connections.
///
/// For each connection the events arrive in this order: one `Connected`, then any number of
/// `Frame`s in the order the client sent them, then one `Disconnected`.
#[derive(Debug)]
pub enum ServerEvent {
    /// A client finished the WebSocket handshake. Frames can be sent to `conn` from now on.
    Connected {
        /// Identifies the connection in later events and calls. Never reused by this server.
        conn: u64,
        /// The address the connection came from. Behind a reverse proxy this is the proxy.
        remote: SocketAddr,
    },
    /// One binary frame from a client, whole.
    Frame {
        /// The connection it arrived on.
        conn: u64,
        /// The frame's contents, at most `max_frame_len` bytes. May be empty.
        bytes: Vec<u8>,
    },
    /// The connection is gone, for any reason: the client closed it or vanished, it broke a rule,
    /// it was too slow, or the caller closed it. Emitted exactly once per `Connected`, and no
    /// event for `conn` follows it.
    Disconnected {
        /// The connection that ended.
        conn: u64,
    },
    /// A plain web request for one of [`ServerConfig::routes`], which is the caller's to answer, at once or
    /// later, through `reply`. It never becomes a connection.
    Request {
        /// The request target, as it came: the path, and the query if there is one.
        path: String,
        /// Whether it is a `HEAD`: the answer goes out as for a `GET`, but without its body.
        head: bool,
        /// The value of the request's `If-None-Match` header, if it has one.
        if_none_match: Option<String>,
        /// Where to answer it.
        reply: Reply,
    },
}

/// What a connection task tells the [`Server`]. The public [`ServerEvent`] plus the handles the
/// server needs to reach the connection.
enum Event {
    Connected { conn: u64, remote: SocketAddr, handle: Handle },
    Frame { conn: u64, bytes: Vec<u8> },
    Disconnected { conn: u64 },
    Request { path: String, head: bool, if_none_match: Option<String>, reply: Reply },
}

/// The server's hold on one connection.
struct Handle {
    /// The outbound queue. `None` once the caller asked to close: with no sender left, the
    /// connection writes what is queued and then closes.
    outbound: Option<mpsc::Sender<Vec<u8>>>,
    /// Dropping this ends the connection at once, without flushing.
    _kill: oneshot::Sender<()>,
}

/// What every connection task needs to know.
struct Shared {
    max_frame_len: usize,
    send_queue: usize,
    ping_interval: Duration,
    info: Option<InfoPage>,
    routes: Vec<String>,
    events: mpsc::Sender<Event>,
}

/// A WebSocket server holding many client connections.
///
/// Dropping the server stops listening and drops every connection.
pub struct Server {
    local_addr: SocketAddr,
    max_frame_len: usize,
    events: mpsc::Receiver<Event>,
    /// Connections the caller has been told about and that have not been dropped by `send`.
    conns: HashMap<u64, Handle>,
    accept: JoinHandle<()>,
}

impl Server {
    /// Starts listening on `config.bind`.
    ///
    /// Fails if the address cannot be bound, or with `InvalidInput` if `send_queue` is zero or
    /// `ping_interval` is zero or longer than one day.
    pub async fn bind(config: ServerConfig) -> io::Result<Self> {
        if config.send_queue == 0 {
            return Err(io::Error::new(io::ErrorKind::InvalidInput, "send_queue must be at least 1"));
        }
        if config.ping_interval.is_zero() || config.ping_interval > link::MAX_PING_INTERVAL {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "ping_interval must be more than zero and at most one day",
            ));
        }
        let listener = listen(config.bind)?;
        let local_addr = listener.local_addr()?;
        let (events_tx, events) = mpsc::channel(EVENT_QUEUE);
        let shared = Arc::new(Shared {
            max_frame_len: config.max_frame_len,
            send_queue: config.send_queue,
            ping_interval: config.ping_interval,
            info: config.info,
            routes: config.routes,
            events: events_tx,
        });
        let permits = Arc::new(Semaphore::new(config.max_connections.min(Semaphore::MAX_PERMITS)));
        let accept = tokio::spawn(accept_loop(listener, shared, permits));
        Ok(Self { local_addr, max_frame_len: config.max_frame_len, events, conns: HashMap::new(), accept })
    }

    /// The address the server is listening on. Useful when the configured port was 0.
    pub fn local_addr(&self) -> SocketAddr {
        self.local_addr
    }

    /// True when the connection has no frames waiting in the writer queue.
    /// A low-priority producer can leave room for the next coordination message.
    pub fn writer_idle(&self, conn: u64) -> bool {
        self.conns.get(&conn).and_then(|h| h.outbound.as_ref()).is_some_and(|q| q.capacity() == q.max_capacity())
    }

    /// The next event from any connection, waiting until there is one.
    ///
    /// Cancel-safe: if the returned future is dropped before it completes, no event is lost.
    /// `conn` ids are never reused.
    ///
    /// The caller should call this steadily. Events wait in a bounded queue, and while that queue
    /// is full the server reads nothing more from its clients.
    pub async fn next_event(&mut self) -> ServerEvent {
        match self.events.recv().await {
            Some(event) => self.take(event),
            // Only if the accept task is gone and every connection with it, which happens when
            // the runtime is shutting down. Nothing will ever arrive.
            None => std::future::pending().await,
        }
    }

    /// The next event if there is one already, without waiting. A caller that takes what has come
    /// before it answers can answer it all at once, and what it sends one connection then goes out
    /// together.
    pub fn try_next_event(&mut self) -> Option<ServerEvent> {
        let event = self.events.try_recv().ok()?;
        Some(self.take(event))
    }

    fn take(&mut self, event: Event) -> ServerEvent {
        match event {
            Event::Connected { conn, remote, handle } => {
                self.conns.insert(conn, handle);
                ServerEvent::Connected { conn, remote }
            }
            Event::Frame { conn, bytes } => ServerEvent::Frame { conn, bytes },
            Event::Disconnected { conn } => {
                self.conns.remove(&conn);
                ServerEvent::Disconnected { conn }
            }
            Event::Request { path, head, if_none_match, reply } => {
                ServerEvent::Request { path, head, if_none_match, reply }
            }
        }
    }

    /// Queues a binary frame for `conn`. Never waits.
    ///
    /// Returns true if the frame was queued. Returns false if it was not: the connection is
    /// unknown, already gone or being closed, or this call has just ended it. This call ends the
    /// connection, without flushing, when its queue is already full (the client is too slow) or
    /// when `bytes` is longer than `max_frame_len`. A `Disconnected` event still follows.
    ///
    /// True does not mean the client received the frame, only that it will be written if the
    /// connection lasts.
    pub fn send(&mut self, conn: u64, bytes: Vec<u8>) -> bool {
        let Some(outbound) = self.conns.get(&conn).and_then(|handle| handle.outbound.as_ref()) else {
            return false;
        };
        if bytes.len() <= self.max_frame_len && outbound.try_send(bytes).is_ok() {
            return true;
        }
        // Too long, queue full, or the connection task has already ended. Dropping the handle
        // ends the connection at once if it is still there.
        self.conns.remove(&conn);
        false
    }

    /// Closes `conn` after writing the frames already queued for it.
    ///
    /// The client gets twice the ping interval to take those frames; after that the connection
    /// is dropped with whatever is left unsent.
    ///
    /// Later calls to [`Server::send`] for `conn` return false. Frames from the client that were
    /// already on their way may still be reported; the connection is over when `Disconnected`
    /// arrives. Does nothing if the connection is unknown or already closing.
    pub fn close(&mut self, conn: u64) {
        if let Some(handle) = self.conns.get_mut(&conn) {
            handle.outbound = None;
        }
    }
}

impl Drop for Server {
    fn drop(&mut self) {
        // Stops listening. The connections end by themselves: their kill handles are dropped with
        // the map and with the event queue.
        self.accept.abort();
    }
}

/// Opens the listening socket.
fn listen(addr: SocketAddr) -> io::Result<TcpListener> {
    let socket = if addr.is_ipv4() { TcpSocket::new_v4()? } else { TcpSocket::new_v6()? };
    // Lets a restarted server bind its port again at once. Not on Windows, where the same option
    // would let another program take over a port that is in use.
    #[cfg(not(windows))]
    socket.set_reuseaddr(true)?;
    // Inherited by accepted sockets. Leave bulk traffic in the scheduler,
    // where coordination and movement can still go first.
    socket.set_send_buffer_size(16 * 1024)?;
    // The system would let one connection have megabytes wait unread, and a few hundred of them use up
    // a small computer's memory. This much is one frame, or 64 KiB for every round trip.
    socket.set_recv_buffer_size(64 * 1024)?;
    socket.bind(addr)?;
    socket.listen(LISTEN_BACKLOG)
}

/// Accepts TCP connections for as long as the server lives and starts a task for each.
async fn accept_loop(listener: TcpListener, shared: Arc<Shared>, permits: Arc<Semaphore>) {
    let mut last_conn: u64 = 0;
    loop {
        match listener.accept().await {
            Ok((stream, remote)) => {
                // At the limit the connection is refused by dropping it.
                let Ok(permit) = permits.clone().try_acquire_owned() else { continue };
                last_conn += 1;
                tokio::spawn(serve(stream, last_conn, remote, shared.clone(), permit));
            }
            // The connection failed before it was handed over. Not a problem with the listener.
            Err(e) if is_connection_error(&e) => {}
            // Typically too many open files. Trying again at once would spin.
            Err(_) => sleep(ACCEPT_ERROR_PAUSE).await,
        }
    }
}

/// Whether an accept error concerns only the one connection that was being accepted.
fn is_connection_error(e: &io::Error) -> bool {
    matches!(
        e.kind(),
        io::ErrorKind::ConnectionRefused | io::ErrorKind::ConnectionAborted | io::ErrorKind::ConnectionReset
    )
}

/// Serves one accepted TCP connection from handshake to the end.
///
/// The permit is held for the whole life of the connection and frees a place when it is dropped.
async fn serve(stream: TcpStream, conn: u64, remote: SocketAddr, shared: Arc<Shared>, _permit: OwnedSemaphorePermit) {
    // Frames are small and timely. The writer gathers those queued together itself (see `link::BATCH`), so the
    // system need not hold any back to batch them.
    let _ = stream.set_nodelay(true);
    let handshake_deadline = shared.ping_interval.saturating_mul(2);
    let config = link::ws_config(shared.max_frame_len, READ_BUFFER);
    let handshake = async {
        match http::opening(&stream).await {
            Opening::WebSocket => accept_async_with_config(stream, Some(config)).await.ok(),
            Opening::Plain(plain) if http::routed(&shared.routes, &plain.path) => {
                let ask = async |path, head, if_none_match, reply| {
                    shared.events.send(Event::Request { path, head, if_none_match, reply }).await.is_ok()
                };
                http::answer_route(stream, plain, shared.ping_interval, ask).await;
                None
            }
            Opening::Plain(plain) => {
                http::answer(stream, plain.head_len, plain.method, plain.wants_json, shared.info.as_ref()).await;
                None
            }
            Opening::Gone => None,
        }
    };
    let Ok(Some(ws)) = timeout(handshake_deadline, handshake).await else {
        return;
    };

    // The channel refuses capacities beyond what a semaphore can count.
    let (outbound_tx, outbound_rx) = mpsc::channel(shared.send_queue.min(Semaphore::MAX_PERMITS));
    let (kill_tx, kill_rx) = oneshot::channel();
    let handle = Handle { outbound: Some(outbound_tx), _kill: kill_tx };
    if shared.events.send(Event::Connected { conn, remote, handle }).await.is_err() {
        return;
    }

    let run =
        link::run(ws, outbound_rx, shared.events.clone(), |bytes| Event::Frame { conn, bytes }, shared.ping_interval);
    // Should a bug make the connection panic, the panic stops here, so that `Disconnected` is
    // still reported and the caller's bookkeeping stays right.
    let run = AssertUnwindSafe(run).catch_unwind();
    tokio::select! {
        biased;
        // The server dropped its handle: hang up at once.
        _ = kill_rx => {}
        _ = run => {}
    }

    let _ = shared.events.send(Event::Disconnected { conn }).await;
}
