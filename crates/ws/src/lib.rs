//! WebSocket links between clients and nodes.
//!
//! This crate moves opaque binary frames over WebSocket connections on tokio.
//! It does not know the application protocol: the caller encodes what it sends
//! and decodes what it receives. One frame given to `send` arrives as one frame
//! on the other side, whole and in the order it was sent.
//!
//! There are two halves:
//!
//! - [`Server`] is the side a node runs. It listens on a TCP port, holds many
//!   client connections and hands the caller one stream of [`ServerEvent`]s.
//!   It is a plain standards-compliant WebSocket endpoint, so a browser
//!   connects to it with `new WebSocket(url)` and `binaryType = "arraybuffer"`.
//! - [`Client`] is the side a headless native program runs. It holds one
//!   connection to one server.
//!
//! # Rules every connection follows
//!
//! - Only binary frames carry data. A text frame is a protocol error and closes
//!   the connection.
//! - A frame longer than the configured `max_frame_len` closes the connection,
//!   whichever side sent it.
//! - Each side sends a ping at a fixed interval and answers the other side's
//!   pings. A connection that has delivered nothing at all (no frame, no ping,
//!   no pong) for twice that interval is closed.
//! - Outbound frames wait in a bounded queue per connection. `send` never
//!   waits: if the queue is full the peer is reading too slowly and the
//!   connection is closed.
//! - Inbound frames are handed over through a bounded channel. If the caller
//!   falls behind, the connections stop reading from their sockets until it
//!   catches up, so a flood from one peer cannot grow memory without bound.
//! - Nothing a remote peer sends can panic the process.
//!
//! # Plain web requests
//!
//! A request on the server's port that does not ask to become a WebSocket (a browser tab, a
//! health check) is answered with the [`InfoPage`] from [`ServerConfig::info`], as HTML or, if the
//! request accepts `application/json`, as JSON. Nostr relays answer on their WebSocket address
//! the same way (`ref/nostr/nips/11.md`). Such a request never becomes a connection and causes
//! no [`ServerEvent`].
//!
//! # TLS
//!
//! TLS is out of scope. The server speaks plain `ws://` and is meant to sit
//! behind a reverse proxy that terminates TLS and forwards the upgraded
//! connection, as is usual for Nostr relays. Behind such a proxy the `remote`
//! address reported in [`ServerEvent::Connected`] is the proxy's address, not
//! the end user's. The client accepts `ws://` URLs only for now.
//!
//! # Where the design comes from
//!
//! The server follows the Nostr relay in `ref/nostr/nostr-rs-relay/src/server.rs`:
//! one task per connection, size limits given to the WebSocket library, a ping
//! on an interval with a deadline for silence, any unexpected error closes the
//! connection, bounded channels towards each connection, and a bounded channel
//! that carries what clients send to the single consumer.
//!
//! It differs from the relay in these ways:
//!
//! - The relay handles reads and writes of a connection in one loop, so a write
//!   to a client that does not read stalls that loop, pings and deadline
//!   included. Here each connection's task reads and writes independently, and
//!   every write has a deadline.
//! - The relay's per-connection channels are filled by tasks that wait for
//!   room. Here the single caller fills them and must never wait, so a full
//!   queue closes the connection instead.
//! - The relay answers an oversize or unwanted message with a notice and keeps
//!   the connection. Here both close the connection: there is no notice message
//!   at this layer, and the peers are programs speaking one protocol.
//! - The relay accepts connections through an HTTP server because it also
//!   serves web pages. This server only speaks WebSocket and accepts TCP
//!   connections itself.

mod client;
mod http;
mod link;
mod server;

pub use client::{Client, ClientConfig};
pub use http::InfoPage;
pub use server::{Server, ServerConfig, ServerEvent};
