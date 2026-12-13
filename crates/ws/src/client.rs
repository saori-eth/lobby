//! The connecting side: one connection to one server.

use std::io;
use std::time::Duration;

use tokio::net::TcpStream;
use tokio::sync::{mpsc, oneshot};
use tokio::task::JoinHandle;
use tokio::time::timeout;
use tokio_tungstenite::client_async_with_config;
use tokio_tungstenite::tungstenite::error::Error as WsError;
use tokio_tungstenite::tungstenite::http::Uri;

use crate::link;

/// Outbound frames that may wait in a client's queue before the server is considered too slow.
const SEND_QUEUE: usize = 1024;

/// Inbound frames that may wait for the caller. When this many are waiting, the client stops
/// reading from its socket until the caller takes some.
const FRAME_QUEUE: usize = 1024;

/// The client pings the server this often, and gives the server up when nothing has arrived from
/// it for twice this long.
const PING_INTERVAL: Duration = Duration::from_secs(20);

/// Read buffer for the one connection a client holds.
const READ_BUFFER: usize = 128 * 1024;

/// Where a [`Client`] connects and what it tolerates.
#[derive(Clone, Debug)]
pub struct ClientConfig {
    /// The server to connect to, as `ws://host:port` or `ws://host:port/path`. The port defaults
    /// to 80. Only `ws://` is supported for now; a `wss://` URL is refused.
    pub url: String,
    /// The longest frame allowed, in bytes, in either direction. A longer frame from the server,
    /// or an attempt to send a longer one, closes the connection. Callers pass their protocol's
    /// limit.
    pub max_frame_len: usize,
    /// How long [`Client::connect`] may take in total: resolving the name, connecting and the
    /// WebSocket handshake.
    pub connect_timeout: Duration,
}

impl ClientConfig {
    /// A configuration with a connect timeout of 10 seconds.
    pub fn new(url: impl Into<String>, max_frame_len: usize) -> Self {
        Self { url: url.into(), max_frame_len, connect_timeout: Duration::from_secs(10) }
    }
}

/// A WebSocket connection to one server.
///
/// The client pings the server every 20 seconds and treats the connection as gone when nothing
/// has arrived from the server for 40 seconds. Up to 1024 outbound frames may be queued.
///
/// Dropping the client drops the connection at once, without flushing. Use [`Client::close`] to
/// flush first.
pub struct Client {
    max_frame_len: usize,
    /// The outbound queue. `None` once the connection has been given up by `send`.
    outbound: Option<mpsc::Sender<Vec<u8>>>,
    frames: mpsc::Receiver<Vec<u8>>,
    /// Dropping this ends the connection at once, without flushing.
    kill: Option<oneshot::Sender<()>>,
    task: JoinHandle<()>,
}

impl Client {
    /// Connects to the server and completes the WebSocket handshake.
    ///
    /// Fails with `InvalidInput` if the URL is not a `ws://` URL with a host, with `TimedOut` if
    /// `connect_timeout` passes first, and otherwise with whatever stopped the connection or the
    /// handshake.
    pub async fn connect(config: ClientConfig) -> io::Result<Self> {
        let uri: Uri = config.url.parse().map_err(|e| io::Error::new(io::ErrorKind::InvalidInput, e))?;
        if uri.scheme_str() != Some("ws") {
            return Err(io::Error::new(io::ErrorKind::InvalidInput, "only ws:// URLs are supported"));
        }
        let host = uri.host().ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "the URL has no host"))?;
        // An IPv6 address is written in brackets in a URL but not when connecting.
        let host = host.strip_prefix('[').and_then(|h| h.strip_suffix(']')).unwrap_or(host).to_owned();
        let port = uri.port_u16().unwrap_or(80);

        let ws_config = link::ws_config(config.max_frame_len, READ_BUFFER);
        let connecting = async {
            let stream = TcpStream::connect((host.as_str(), port)).await?;
            // Frames are small and timely; do not let the system hold them back to batch them.
            stream.set_nodelay(true)?;
            match client_async_with_config(uri, stream, Some(ws_config)).await {
                Ok((ws, _response)) => Ok(ws),
                Err(WsError::Io(e)) => Err(e),
                Err(e) => Err(io::Error::other(e)),
            }
        };
        let ws = timeout(config.connect_timeout, connecting)
            .await
            .map_err(|_| io::Error::new(io::ErrorKind::TimedOut, "connecting took longer than connect_timeout"))??;

        let (outbound, outbound_rx) = mpsc::channel(SEND_QUEUE);
        let (frames_tx, frames) = mpsc::channel(FRAME_QUEUE);
        let (kill, kill_rx) = oneshot::channel::<()>();
        let task = tokio::spawn(async move {
            let run = link::run(ws, outbound_rx, frames_tx, |bytes| bytes, PING_INTERVAL);
            tokio::select! {
                biased;
                // The client was dropped or gave the connection up: hang up at once.
                _ = kill_rx => {}
                () = run => {}
            }
        });
        Ok(Self { max_frame_len: config.max_frame_len, outbound: Some(outbound), frames, kill: Some(kill), task })
    }

    /// Queues a binary frame for the server. Never waits.
    ///
    /// Returns true if the frame was queued. Returns false if it was not: the connection is
    /// already gone, or this call has just ended it. This call ends the connection, without
    /// flushing, when the queue is already full (the server is too slow) or when `bytes` is
    /// longer than `max_frame_len`.
    ///
    /// True does not mean the server received the frame, only that it will be written if the
    /// connection lasts.
    pub fn send(&mut self, bytes: Vec<u8>) -> bool {
        let Some(outbound) = &self.outbound else { return false };
        if bytes.len() <= self.max_frame_len && outbound.try_send(bytes).is_ok() {
            return true;
        }
        // Too long, queue full, or the connection has already ended.
        self.outbound = None;
        self.kill = None;
        false
    }

    /// The next binary frame from the server, whole, waiting until there is one.
    ///
    /// Returns `None` once the connection is gone, for any reason, and every frame that arrived
    /// before has been returned. Every later call returns `None` too.
    ///
    /// Cancel-safe: if the returned future is dropped before it completes, no frame is lost.
    pub async fn next_frame(&mut self) -> Option<Vec<u8>> {
        self.frames.recv().await
    }

    /// Closes the connection after writing the frames already queued, and waits until it is closed.
    ///
    /// The server gets 40 seconds to take those frames and another 40 to confirm the close. After
    /// that the connection is dropped with whatever is left unsent, so this always returns.
    ///
    /// Frames from the server that have not been taken with [`Client::next_frame`] are discarded.
    pub async fn close(mut self) {
        // With no sender left, the connection writes what is queued and then closes.
        self.outbound = None;
        // The channel ends when the connection task does. Taking the frames keeps the task from
        // waiting on a full channel.
        while self.frames.recv().await.is_some() {}
        let _ = (&mut self.task).await;
    }
}
