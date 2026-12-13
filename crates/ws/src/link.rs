//! One established WebSocket connection, as seen from either side.
//!
//! The server and the client run the same loop once the handshake is done; only
//! where inbound frames go differs.

use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use tokio::io::{AsyncRead, AsyncWrite};
use tokio::sync::mpsc;
use tokio::time::{Instant, MissedTickBehavior, interval_at, timeout, timeout_at};
use tokio_tungstenite::WebSocketStream;
use tokio_tungstenite::tungstenite::Bytes;
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::tungstenite::error::{Error as WsError, ProtocolError};
use tokio_tungstenite::tungstenite::protocol::frame::coding::CloseCode;
use tokio_tungstenite::tungstenite::protocol::{CloseFrame, WebSocketConfig};

/// The longest ping interval accepted. Longer ones would overflow timer arithmetic.
pub(crate) const MAX_PING_INTERVAL: Duration = Duration::from_secs(24 * 60 * 60);

/// Room in the write buffer beyond one full frame, for frame headers and queued pongs.
const WRITE_HEADROOM: usize = 4096;

/// Builds the WebSocket library settings for a connection.
///
/// `max_frame_len` bounds a whole inbound message, however the peer fragments
/// it. It also bounds the write buffer: without that bound a peer that sends
/// pings but never reads would make the queued pongs grow without limit.
pub(crate) fn ws_config(max_frame_len: usize, read_buffer: usize) -> WebSocketConfig {
    WebSocketConfig::default()
        .read_buffer_size(read_buffer)
        // Every frame is flushed as soon as it is written, so there is nothing to gain from buffering.
        .write_buffer_size(0)
        .max_write_buffer_size(max_frame_len.saturating_add(WRITE_HEADROOM))
        .max_message_size(Some(max_frame_len))
        .max_frame_size(Some(max_frame_len))
}

/// Why the connection loop stopped.
enum End {
    /// Our side asked to close. The queue was flushed and a close frame sent.
    ClosedByUs,
    /// The peer broke a rule. The code says which, and is sent to the peer if possible.
    Violation(CloseCode),
    /// The connection is over and there is nothing more to say to the peer.
    Gone,
}

/// Runs an established connection until it ends, for whatever reason.
///
/// Frames from the peer are passed through `wrap` and sent into `inbound`,
/// waiting when that channel is full. Frames taken from `outbound` are written
/// to the peer. When every sender of `outbound` is dropped, the frames still
/// queued are written, then the connection is closed in an orderly way.
///
/// A ping goes out every `ping_interval`. The connection ends when nothing has
/// arrived from the peer for twice that long, when a single write takes that
/// long, or when flushing the queue before a close takes that long in total.
///
/// Dropping the returned future drops the socket at once.
pub(crate) async fn run<S, T>(
    ws: WebSocketStream<S>,
    mut outbound: mpsc::Receiver<Vec<u8>>,
    inbound: mpsc::Sender<T>,
    wrap: impl Fn(Vec<u8>) -> T,
    ping_interval: Duration,
) where
    S: AsyncRead + AsyncWrite + Unpin,
{
    let silence = ping_interval.saturating_mul(2);
    // Reading and writing proceed independently: a peer that reads slowly does not stop us hearing
    // it, and a caller that is slow to take inbound frames does not stop us writing.
    let (mut sink, mut stream) = ws.split();

    let end = {
        let reader = async {
            loop {
                // Anything the peer sends counts as a sign of life, pongs included.
                let message = match timeout(silence, stream.next()).await {
                    Ok(Some(Ok(message))) => message,
                    Ok(Some(Err(WsError::Capacity(_)))) => return End::Violation(CloseCode::Size),
                    // The peer closed, the socket failed, the peer broke the framing, or it went silent.
                    Ok(Some(Err(_))) | Ok(None) | Err(_) => return End::Gone,
                };
                match message {
                    Message::Binary(bytes) => {
                        if inbound.send(wrap(bytes.into())).await.is_err() {
                            return End::Gone;
                        }
                    }
                    Message::Text(_) => return End::Violation(CloseCode::Unsupported),
                    // The library queues the pong for a ping and the reply to a close by itself, and
                    // writes them on the next read. After a close the stream ends on its own.
                    Message::Ping(_) | Message::Pong(_) | Message::Close(_) | Message::Frame(_) => {}
                }
            }
        };

        let writer = async {
            let mut ping = interval_at(Instant::now() + ping_interval, ping_interval);
            ping.set_missed_tick_behavior(MissedTickBehavior::Delay);
            // Set once our side has asked to close: the time by which the queue must be flushed.
            let mut flush_by: Option<Instant> = None;
            loop {
                let message = tokio::select! {
                    _ = ping.tick() => Message::Ping(Bytes::new()),
                    frame = outbound.recv() => match frame {
                        Some(bytes) => Message::Binary(bytes.into()),
                        None => Message::Close(Some(close_frame(CloseCode::Normal))),
                    },
                };
                let closing = matches!(message, Message::Close(_));
                // Each write has a deadline, and so has the whole flush before a close. Otherwise a
                // peer that reads just fast enough could hold a closing connection open for hours.
                if flush_by.is_none() && outbound.is_closed() {
                    flush_by = Some(Instant::now() + silence);
                }
                let deadline = flush_by.unwrap_or_else(|| Instant::now() + silence);
                match timeout_at(deadline, sink.send(message)).await {
                    Ok(Ok(())) => {}
                    // The peer has started closing. The reader finishes that exchange and ends the
                    // connection; there is nothing left for the writer to do.
                    Ok(Err(WsError::Protocol(ProtocolError::SendAfterClosing))) => {
                        return std::future::pending::<End>().await;
                    }
                    // The socket failed, or the peer is not reading.
                    Ok(Err(_)) | Err(_) => return End::Gone,
                }
                if closing {
                    return End::ClosedByUs;
                }
            }
        };

        tokio::select! {
            end = reader => end,
            end = writer => end,
        }
    };

    match end {
        End::ClosedByUs => {
            // Wait for the peer to answer the close frame (and for a server to hang up), so that
            // the socket is not dropped while the peer is still reading what was flushed. Frames
            // the peer sends in the meantime are discarded.
            let _ = timeout(silence, async { while let Some(Ok(_)) = stream.next().await {} }).await;
        }
        End::Violation(code) => {
            // Best effort: tell the peer why before hanging up.
            let _ = timeout(silence, sink.send(Message::Close(Some(close_frame(code))))).await;
        }
        End::Gone => {}
    }
}

/// A close frame with a code and no text.
fn close_frame(code: CloseCode) -> CloseFrame {
    CloseFrame { code, reason: "".into() }
}
