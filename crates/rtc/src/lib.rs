//! WebRTC data-channel links between peers.
//!
//! [`Links`] manages many peer links from one process over one UDP socket. Each link is a standard WebRTC
//! connection with three data channels, so the other end can be another [`Links`] or a browser's
//! `RTCPeerConnection`. The crate moves opaque bytes and knows nothing about what they mean.
//!
//! It is built on [`str0m`], which does the WebRTC protocols without doing any I/O, and on a tokio UDP socket.
//!
//! # Signalling
//!
//! Two ends need to exchange a few messages before they can talk directly. This crate does not send them. It
//! hands each one to the caller as [`LinkEvent::Signal`]; the caller gets it to the peer however it can (through
//! a node) and the peer feeds it to [`Links::signal`]. Exactly one end of a link is the initiator. Each end must
//! have called [`Links::open`] before the other end's payloads are fed to it: a payload for a peer without a link
//! is ignored.
//!
//! Every payload is JSON text in UTF-8, one object, with a `type` field:
//!
//! | `type` | Other fields | Sent by | Meaning |
//! |---|---|---|---|
//! | `"offer"` | `sdp`: string | the initiator, once | Its session description, with all its candidates inside. |
//! | `"answer"` | `sdp`: string | the other end, once | Its session description, with all its candidates inside. |
//! | `"candidate"` | `candidate`: string | either end, any number | One more address it can be reached at. |
//!
//! ```json
//! {"type":"offer","sdp":"v=0\r\no=- ..."}
//! {"type":"answer","sdp":"v=0\r\no=- ..."}
//! {"type":"candidate","candidate":"candidate:1 1 udp 2113937151 192.0.2.7 50000 typ host","sdpMid":"0","sdpMLineIndex":0}
//! ```
//!
//! `offer` and `answer` are exactly what a browser gives with `JSON.stringify(pc.localDescription)` and takes with
//! `pc.setRemoteDescription(JSON.parse(payload))`. A `candidate` is `JSON.stringify({type: "candidate",
//! ...event.candidate.toJSON()})`; only its `candidate` field is read, and a missing, null or empty one (a
//! browser's end-of-candidates marker) is ignored.
//!
//! This crate never sends `candidate`: its addresses are known before the offer or answer is made, so they are
//! all inside it. It accepts `candidate` so that a browser may send its description at once and trickle its
//! addresses after. A browser may equally wait for `iceGatheringState` to be `"complete"` and send only its
//! description. A candidate line this crate cannot parse, such as a browser's `.local` name, is skipped.
//!
//! Anything else ends the link: a payload that is not one of these shapes, a description str0m rejects, an offer
//! sent to an initiator, an answer nobody asked for, or a second offer on the same link.
//!
//! # The three channels
//!
//! All three are negotiated out of band with fixed ids, so neither end announces them in band and both ends
//! create them the same way. A browser must create exactly these, before it makes its offer or answer:
//!
//! ```js
//! const ctl = pc.createDataChannel("ctl", { negotiated: true, id: 0 });
//! const pose = pc.createDataChannel("pose", { negotiated: true, id: 1, ordered: false, maxRetransmits: 0 });
//! const blob = pc.createDataChannel("blob", { negotiated: true, id: 2 });
//! ctl.binaryType = pose.binaryType = blob.binaryType = "arraybuffer";
//! ```
//!
//! | Label | Id | Delivery | Carries |
//! |---|---|---|---|
//! | `ctl` | 0 | reliable, ordered | [`Links::send_reliable`], [`LinkEvent::Reliable`] |
//! | `pose` | 1 | unordered, never retransmitted | [`Links::send_datagram`], [`LinkEvent::Datagram`] |
//! | `blob` | 2 | reliable, ordered | [`Links::send_blob`], [`LinkEvent::Blob`] |
//!
//! `blob` is delivered like `ctl` and used differently. It is for bulk bytes, so its messages are smaller, its
//! queue is bounded and can be watched, and it gives way to `ctl` (see [Bulk transfer](#bulk-transfer)).
//!
//! This crate sends every message as binary. It accepts text messages too and reports their UTF-8 bytes.
//!
//! A link is open when all three channels are. If the peer closes any of them, the link is closed.
//!
//! When this crate closes a link, a browser sees all three channels close (their `close` events). Its
//! `pc.connectionState` does not change at that moment, so a browser should watch the channels.
//!
//! An earlier form of a link had only `ctl` and `pose`. No peer speaks it any more, so nothing here stays
//! compatible with it. The channels are not announced, so an end cannot tell that the other did not create
//! `blob`: such a link opens, and what is sent on `blob` is lost.
//!
//! # Bulk transfer
//!
//! All three channels travel in one SCTP association, which str0m runs. What str0m has been given it sends in
//! the order given, a pose excepted, and a message it has started it finishes first. So bulk bytes are kept out
//! of str0m until they can leave, and this crate, not str0m, decides what goes next:
//!
//! - `ctl` goes first. No `blob` message enters str0m while a `ctl` message waits in this crate.
//! - `blob` has a small share of str0m's send buffer, 32 KiB and 64 bytes: one message of the largest size, or
//!   two chunks of a blob. Bytes count against it from when str0m takes them until the peer acknowledges them.
//!   The rest of a transfer waits in this crate's queue, where a `ctl` message passes it.
//! - `pose` has room in str0m that neither reliable channel can use.
//!
//! The caller feeds the queue and is told when to feed it again:
//!
//! - [`Links::send_blob`] takes a message unless that would put more than [`BLOB_QUEUE_CAP`] bytes in the
//!   queue. Then it returns false, nothing is queued, and the link stays up.
//! - [`Links::blob_queued`] says how many bytes are queued: taken and not yet acknowledged by the peer.
//! - [`LinkEvent::BlobLow`] is reported when that number comes down to [`BLOB_LOW_MARK`] from above it. Once
//!   `send_blob` has returned false for want of room, the event is certain to follow unless the link closes.
//!
//! So a sender sends while `send_blob` returns true, stops when it returns false, and goes on at `BlobLow`. A
//! state machine that does no I/O asks its driver for `blob_queued` when it wants to send, and is told of
//! `BlobLow` as of any other event. A browser has the same three things under other names: it compares
//! `blob.bufferedAmount` with the cap before `blob.send`, sets `blob.bufferedAmountLowThreshold` to the low
//! mark, and goes on at the `bufferedamountlow` event.
//!
//! ## What a transfer costs the other channels
//!
//! A `ctl` message or a pose handed to str0m waits behind the `blob` bytes that are already in str0m or on the
//! path, and str0m offers no way round them. That is at most the `blob` share, so the wait is at most the time
//! the path takes to carry 32 KiB: about 260 ms at 1 Mbit/s, 53 ms at 5 Mbit/s, 13 ms at 20 Mbit/s. The cap and
//! the low mark play no part in it, because what waits in this crate's queue is passed. The same share is the
//! most a transfer has on its way at once, so it moves at most 32 KiB each round trip. A larger share is faster
//! over a long path and holds `ctl` and poses up longer on a slow one, in proportion. A sender that knows its
//! path is slow does better to send less than the path carries, which keeps the share from filling.
//!
//! Measured in this crate's tests with one transfer running for 20 seconds, a small `ctl` message every 100 ms
//! and a pose every 50 ms. The delays are from handing a message to the link to its report at the other end, over
//! a simulated path with the given rate and delay in each direction:
//!
//! | Path | `blob` moved | `ctl`, median and worst | pose, median and worst |
//! |---|---|---|---|
//! | 1 Mbit/s, 20 ms, no transfer | | 21 ms, 21 ms | 23 ms, 23 ms |
//! | 1 Mbit/s, 20 ms | 105 KiB/s | 209 ms, 282 ms | 208 ms, 285 ms |
//! | 5 Mbit/s, 20 ms, no transfer | | 20 ms, 20 ms | 21 ms, 21 ms |
//! | 5 Mbit/s, 20 ms | 452 KiB/s | 34 ms, 49 ms | 33 ms, 50 ms |
//! | unlimited, 20 ms | 639 KiB/s | 20 ms, 20 ms | 20 ms, 20 ms |
//! | unlimited, 100 ms | 155 KiB/s | 100 ms, 100 ms | 100 ms, 100 ms |
//!
//! No pose was lost on any of them. The worst delays leave out the first two seconds, because the start of the
//! first transfer on a link costs more, once: str0m begins with a few packets on their way at a time and doubles
//! that each round trip, so the first chunk takes two more round trips to leave and the second a third, and what
//! is behind them waits. Then a `ctl` message took up to 140 ms on the 20 ms path and 700 ms on the 100 ms path,
//! and a pose up to 100 ms and 500 ms.
//!
//! Over loopback between two [`Links`] driven by one thread, where the path costs nothing and the work of
//! sending is all there is, 8 MiB moved in about 0.45 s. A round trip on `ctl` (a message there and its echo
//! back) took 0.10 ms at the median, 0.13 ms for nine in ten and 0.3 ms at worst without the transfer, and
//! 1.3 ms, 3.7 ms and 5 ms beside it. Every pose sent arrived in both cases. From this crate to Chromium the
//! same 8 MiB took about 0.25 s, and a round trip from the page 0.2 ms at the median and 0.3 ms for nine in ten
//! without it, 1.2 to 2.0 ms and 3.5 ms beside it, at worst 4.7 ms, again with no pose lost.
//!
//! # Addresses
//!
//! All links of one [`Links`] share its UDP socket. Each link offers the peer one address, the socket's
//! advertised address (see [`RtcConfig::advertise`]). There is no STUN and no relaying yet, so two ends connect
//! only if one can reach the other's advertised address directly.
//!
//! An incoming packet is given to the first link that accepts it. str0m accepts a packet that comes from the
//! address a link is already talking to, and otherwise a connectivity check that carries the link's credentials.
//! For that reason two links of one [`Links`] must not lead to the same remote socket.
//!
//! # Limits
//!
//! - A `ctl` message is at most [`MAX_RELIABLE_LEN`] bytes, a datagram at most [`MAX_DATAGRAM_LEN`], a `blob`
//!   message at most [`MAX_BLOB_MESSAGE_LEN`]. These are limits on what this crate sends. What arrives is
//!   reported whatever its length, up to the 256 KiB str0m accepts, so the caller's decoder applies its own.
//! - An empty message cannot be sent on any channel: str0m does not send one in a form the other end
//!   receives. One received from a browser is reported as empty bytes.
//! - `ctl` messages wait in memory while the peer is slow to take them. A link with more than 4 MiB waiting
//!   is closed.
//! - `blob` messages wait in memory too, but never more than [`BLOB_QUEUE_CAP`] bytes: one that would pass it
//!   is refused and the link stays up.
//! - Closing a link, and dropping a [`Links`], says goodbye to the peer, which then reports the link closed at
//!   once. The goodbye is sent once and not retransmitted. A peer that vanishes without one (a crash, a lost
//!   goodbye, a dead network path) is noticed when its connectivity checks stop being answered, which takes
//!   about 25 seconds.
//!
//! # Example
//!
//! ```no_run
//! # async fn example() -> std::io::Result<()> {
//! use mv_rtc::{LinkEvent, Links, RtcConfig};
//!
//! let mut links = Links::bind(RtcConfig { bind: "127.0.0.1:0".parse().unwrap(), ..RtcConfig::default() }).await?;
//! let peer = [7; 32];
//! links.open(peer, true);
//! loop {
//!     match links.next_event().await {
//!         LinkEvent::Signal { peer, payload } => { /* relay `payload` to `peer`, feed replies to `signal` */ }
//!         LinkEvent::Opened { peer } => { links.send_reliable(peer, b"hello"); }
//!         LinkEvent::Reliable { peer, bytes } => { /* ... */ }
//!         LinkEvent::Datagram { peer, bytes } => { /* ... */ }
//!         LinkEvent::Blob { peer, bytes } => { /* ... */ }
//!         LinkEvent::BlobLow { peer } => { /* `send_blob` has room again */ }
//!         LinkEvent::Closed { peer } => break,
//!     }
//! }
//! # Ok(())
//! # }
//! ```

mod link;
mod signal;

use std::collections::{HashMap, VecDeque};
use std::io;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr};
use std::sync::Arc;
use std::time::{Duration, Instant};

use str0m::config::CryptoProvider;
use str0m::net::{DatagramRecv, Protocol, Receive};
use str0m::{Candidate, Input};
use tokio::net::UdpSocket;

use crate::link::{Link, Out};

/// A peer's name on a link: opaque 32 bytes chosen by the caller.
pub type PeerKey = [u8; 32];

/// The label of the reliable, ordered channel.
pub const CTL_CHANNEL_LABEL: &str = "ctl";

/// The fixed id of the reliable, ordered channel.
pub const CTL_CHANNEL_ID: u16 = 0;

/// The label of the unreliable, unordered channel.
pub const POSE_CHANNEL_LABEL: &str = "pose";

/// The fixed id of the unreliable, unordered channel.
pub const POSE_CHANNEL_ID: u16 = 1;

/// The label of the bulk channel, which is reliable and ordered.
pub const BLOB_CHANNEL_LABEL: &str = "blob";

/// The fixed id of the bulk channel.
pub const BLOB_CHANNEL_ID: u16 = 2;

/// The largest `ctl` message, in bytes. [`Links::send_reliable`] refuses anything longer.
pub const MAX_RELIABLE_LEN: usize = 64 * 1024;

/// The largest `blob` message, in bytes. [`Links::send_blob`] refuses anything longer.
///
/// It has room for the largest message `mv-proto` puts on this channel, which is 32 KiB of hashes and 8 bytes
/// before them, and for two of its usual one, which is a chunk of 16 KiB and 11 bytes before it. This crate
/// does not depend on `mv-proto`, so the number is this crate's own and has 64 bytes to spare instead of 8.
///
/// It is small on purpose. str0m sends a message it has started to its end before anything else, a pose
/// included, so the longer a message is, the longer it can hold a pose up.
pub const MAX_BLOB_MESSAGE_LEN: usize = 32 * 1024 + 64;

/// How many bytes may be queued on a link's `blob` channel. [`Links::send_blob`] refuses a message that would
/// take [`Links::blob_queued`] past it.
///
/// It bounds what a link that carries a transfer costs in memory, and how much already queued data a caller
/// that changes its mind must still see sent.
pub const BLOB_QUEUE_CAP: usize = 256 * 1024;

/// The low mark of a link's `blob` queue. [`LinkEvent::BlobLow`] is reported when [`Links::blob_queued`] comes
/// down to this many bytes from above it.
///
/// It is high enough that the path is still being fed at full speed at that moment, so a caller that refills
/// then loses no time.
pub const BLOB_LOW_MARK: usize = 64 * 1024;

/// The largest datagram, in bytes. [`Links::send_datagram`] refuses anything longer.
///
/// A datagram of this size still fits one UDP packet of the size str0m sends, so it is never split into parts
/// that can be lost separately.
pub const MAX_DATAGRAM_LEN: usize = 1024;

/// How many packets may wait for the socket to accept them. Beyond this the oldest is dropped, as a full
/// network queue would drop it.
const MAX_QUEUED_PACKETS: usize = 1024;

/// The size of the buffer packets are received into. No WebRTC packet is larger.
const RECEIVE_BUFFER: usize = 2000;

/// How a [`Links`] is set up.
#[derive(Debug, Clone)]
pub struct RtcConfig {
    /// Local address to bind the UDP socket to, e.g. `127.0.0.1:0`. Port 0 lets the system choose a port.
    pub bind: SocketAddr,
    /// The IP address peers are told to send to, paired with the bound port. Each link offers exactly this one
    /// address.
    ///
    /// `None` chooses for you: the bind address if it names an interface; otherwise (bound to `0.0.0.0` or
    /// `::`) the address of the interface the system would use to reach the internet, or loopback if there is no
    /// such route. Set it when that guess is wrong, for example to a public address that is forwarded to this
    /// machine. It must be of the same family (IPv4 or IPv6) as `bind`.
    pub advertise: Option<IpAddr>,
    /// Give up on a link that has not opened this long after `open`.
    pub connect_timeout: Duration,
}

impl Default for RtcConfig {
    /// Binds to every IPv4 interface on a port the system chooses, advertises the guessed address, and gives a
    /// link 15 seconds to open.
    fn default() -> Self {
        RtcConfig {
            bind: SocketAddr::new(IpAddr::V4(Ipv4Addr::UNSPECIFIED), 0),
            advertise: None,
            connect_timeout: Duration::from_secs(15),
        }
    }
}

/// Something that happened on a link, returned by [`Links::next_event`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum LinkEvent {
    /// Send this signalling payload to `peer` through whatever relay the caller has.
    Signal {
        /// The peer the payload is for.
        peer: PeerKey,
        /// The payload, in the format the crate documentation describes.
        payload: Vec<u8>,
    },
    /// All three data channels are open: the link can carry data.
    Opened {
        /// The peer the link leads to.
        peer: PeerKey,
    },
    /// Bytes arrived on the `ctl` channel: one whole message, in the order the peer sent them.
    Reliable {
        /// The peer that sent the message.
        peer: PeerKey,
        /// The message.
        bytes: Vec<u8>,
    },
    /// Bytes arrived on the `pose` channel: one whole message. Others may have been lost or reordered.
    Datagram {
        /// The peer that sent the message.
        peer: PeerKey,
        /// The message.
        bytes: Vec<u8>,
    },
    /// The link is gone (closed by either side, timed out, or failed). Emitted exactly once per `open`.
    Closed {
        /// The peer the link led to.
        peer: PeerKey,
    },
    /// Bytes arrived on the `blob` channel: one whole message, in the order the peer sent them. That order holds
    /// among `blob` messages only: a `ctl` message sent earlier may arrive later, and the other way round.
    Blob {
        /// The peer that sent the message.
        peer: PeerKey,
        /// The message.
        bytes: Vec<u8>,
    },
    /// The link's `blob` queue has run low: [`Links::blob_queued`] has come down to [`BLOB_LOW_MARK`] from above
    /// it, so [`Links::send_blob`] takes more. Reported once each time the queue comes down, not while it stays
    /// low.
    BlobLow {
        /// The peer the link leads to.
        peer: PeerKey,
    },
}

/// Many WebRTC data-channel links from one UDP socket.
///
/// Nothing happens in the background: the socket is read and timers run only while [`Links::next_event`] is
/// being awaited, so the caller must keep calling it. The other methods take effect at once and never wait.
pub struct Links {
    socket: UdpSocket,
    local: SocketAddr,
    advertised: SocketAddr,
    connect_timeout: Duration,
    crypto: Arc<CryptoProvider>,
    links: HashMap<PeerKey, Link>,
    /// Events not yet returned by `next_event`, oldest first.
    events: VecDeque<LinkEvent>,
    /// Packets the socket could not take yet, oldest first.
    unsent: VecDeque<(SocketAddr, Vec<u8>)>,
    receive_buffer: Vec<u8>,
}

impl Links {
    /// Binds the UDP socket all links will share.
    ///
    /// Fails if the address cannot be bound, or if the address to advertise is not one a peer could send to.
    pub async fn bind(config: RtcConfig) -> io::Result<Self> {
        let socket = UdpSocket::bind(config.bind).await?;
        let local = socket.local_addr()?;
        let ip = match config.advertise {
            Some(ip) => ip,
            None if !local.ip().is_unspecified() => local.ip(),
            None => outward_ip(local.is_ipv4()),
        };
        let advertised = SocketAddr::new(ip, local.port());
        if ip.is_ipv4() != local.is_ipv4() || Candidate::host(advertised, "udp").is_err() {
            return Err(io::Error::new(io::ErrorKind::InvalidInput, format!("cannot advertise {advertised}")));
        }
        Ok(Links {
            socket,
            local,
            advertised,
            connect_timeout: config.connect_timeout,
            crypto: Arc::new(str0m::crypto::from_feature_flags()),
            links: HashMap::new(),
            events: VecDeque::new(),
            unsent: VecDeque::new(),
            receive_buffer: vec![0; RECEIVE_BUFFER],
        })
    }

    /// The address the UDP socket is bound to.
    pub fn local_addr(&self) -> SocketAddr {
        self.local
    }

    /// The address every link tells its peer to send to: [`RtcConfig::advertise`] or the guess made in its place,
    /// with the bound port.
    pub fn advertised_addr(&self) -> SocketAddr {
        self.advertised
    }

    /// Starts a link. Exactly one side of a pair passes `initiator = true` (it makes the offer).
    ///
    /// The initiator's offer is reported as a [`LinkEvent::Signal`]. The other side reports nothing until the
    /// offer has been fed to [`Links::signal`].
    ///
    /// Opening a peer that already has a link replaces the old link (which emits Closed first).
    pub fn open(&mut self, peer: PeerKey, initiator: bool) {
        self.retire(peer);
        let now = Instant::now();
        let mut out = Sink { socket: &self.socket, events: &mut self.events, unsent: &mut self.unsent };
        match Link::start(peer, initiator, &self.crypto, self.advertised, now, now + self.connect_timeout, &mut out) {
            Some(link) => {
                self.links.insert(peer, link);
            }
            // The link could not even be started. The caller is still owed its one `Closed`.
            None => self.events.push_back(LinkEvent::Closed { peer }),
        }
    }

    /// Feeds a signalling payload received from `peer`. Payloads for unknown peers are ignored.
    ///
    /// So call [`Links::open`] for the peer first. A payload that is malformed or out of turn closes the link.
    pub fn signal(&mut self, peer: PeerKey, payload: &[u8]) {
        let Some(link) = self.links.get_mut(&peer) else {
            return;
        };
        let mut out = Sink { socket: &self.socket, events: &mut self.events, unsent: &mut self.unsent };
        if link.on_signal(payload, Instant::now(), &mut out).is_err() {
            self.retire(peer);
        }
    }

    /// Queues bytes on the `ctl` channel. Returns false if the link is not open.
    ///
    /// Also returns false, sending nothing, if `bytes` is empty or longer than [`MAX_RELIABLE_LEN`].
    ///
    /// The bytes are sent as fast as the peer takes them and wait in memory until then. If more than 4 MiB is
    /// waiting, the peer is not keeping up: the link is closed and this returns false.
    pub fn send_reliable(&mut self, peer: PeerKey, bytes: &[u8]) -> bool {
        let Some(link) = self.links.get_mut(&peer) else {
            return false;
        };
        let mut out = Sink { socket: &self.socket, events: &mut self.events, unsent: &mut self.unsent };
        match link.send_reliable(bytes, &mut out) {
            Ok(taken) => taken,
            Err(_) => {
                self.retire(peer);
                false
            }
        }
    }

    /// Queues bytes on the `blob` channel. Returns false, queueing nothing, if the link is not open, if `bytes`
    /// is empty or longer than [`MAX_BLOB_MESSAGE_LEN`], or if there is no room: the bytes would take
    /// [`Links::blob_queued`] past [`BLOB_QUEUE_CAP`].
    ///
    /// No room is not an error and the link stays up. A [`LinkEvent::BlobLow`] is then certain to follow (or the
    /// link's `Closed`), and the same bytes are taken after it. A caller that sends while this returns true and
    /// goes on at each `BlobLow` moves bytes as fast as the path takes them, with never more than the cap in
    /// memory.
    ///
    /// `blob` gives way to `ctl`: a `ctl` message queued after these bytes may be sent before them.
    pub fn send_blob(&mut self, peer: PeerKey, bytes: &[u8]) -> bool {
        let Some(link) = self.links.get_mut(&peer) else {
            return false;
        };
        let mut out = Sink { socket: &self.socket, events: &mut self.events, unsent: &mut self.unsent };
        match link.send_blob(bytes, &mut out) {
            Ok(taken) => taken,
            Err(_) => {
                self.retire(peer);
                false
            }
        }
    }

    /// How many bytes are queued on the `blob` channel of the link to `peer`: taken by [`Links::send_blob`] and
    /// not yet acknowledged by the peer's end of the connection. Zero if there is no such link.
    ///
    /// Bytes that have been sent and not yet acknowledged are counted, because str0m counts them: it does not
    /// tell them from bytes it has yet to send. So the number falls only as the peer receives, and at zero the
    /// peer has everything. It is at most [`BLOB_QUEUE_CAP`].
    pub fn blob_queued(&self, peer: PeerKey) -> usize {
        self.links.get(&peer).map_or(0, Link::blob_queued)
    }

    /// Sends bytes on the `pose` channel. Returns false if the link is not open or the bytes were dropped.
    ///
    /// The bytes are dropped if they are empty or longer than [`MAX_DATAGRAM_LEN`], or if earlier datagrams are
    /// still waiting to leave because the path is not keeping up. True means the bytes were sent once, not that they
    /// arrived.
    pub fn send_datagram(&mut self, peer: PeerKey, bytes: &[u8]) -> bool {
        let Some(link) = self.links.get_mut(&peer) else {
            return false;
        };
        let mut out = Sink { socket: &self.socket, events: &mut self.events, unsent: &mut self.unsent };
        match link.send_datagram(bytes, &mut out) {
            Ok(sent) => sent,
            Err(_) => {
                self.retire(peer);
                false
            }
        }
    }

    /// Closes the link to `peer`, telling the peer. Does nothing if there is no such link.
    ///
    /// The link's [`LinkEvent::Closed`] follows any of its events not yet returned by [`Links::next_event`].
    /// `ctl` and `blob` bytes still waiting to be sent are discarded.
    pub fn close(&mut self, peer: PeerKey) {
        self.retire(peer);
    }

    /// Drives all I/O and timers and returns the next event. Cancel-safe: dropping the future loses nothing.
    ///
    /// Never completes while there is nothing to report, so await it next to other work with `tokio::select!`.
    pub async fn next_event(&mut self) -> LinkEvent {
        loop {
            if let Some(event) = self.events.pop_front() {
                return event;
            }
            self.send_unsent();

            // Wait for exactly one thing. Every branch is safe to drop while waiting: a packet not yet read stays
            // in the socket, and no state changes until a branch has completed.
            let deadline = self.links.values().map(Link::deadline).min();
            let timer = async {
                match deadline {
                    Some(at) => tokio::time::sleep_until(at.into()).await,
                    None => std::future::pending().await,
                }
            };
            let woken = tokio::select! {
                received = self.socket.recv_from(&mut self.receive_buffer) => Woken::Received(received),
                () = timer => Woken::Timer,
                _ = self.socket.writable(), if !self.unsent.is_empty() => Woken::Writable,
            };

            match woken {
                Woken::Received(Ok((len, from))) => self.on_packet(len, from),
                Woken::Received(Err(_)) => {
                    // UDP receive errors are passing (an ICMP report about some earlier send, for one). Pause
                    // briefly so that an error that does persist cannot spin this loop.
                    tokio::time::sleep(Duration::from_millis(10)).await;
                }
                Woken::Timer => self.on_time(),
                // The top of the loop sends what is waiting.
                Woken::Writable => {}
            }
        }
    }

    /// Gives a received packet to the link it belongs to. A packet no link accepts is dropped.
    fn on_packet(&mut self, len: usize, from: SocketAddr) {
        let Ok(contents) = DatagramRecv::try_from(&self.receive_buffer[..len]) else {
            return;
        };
        // The socket may be bound to every interface, so the address the packet really arrived at is not known.
        // Each link has only the advertised address, and that is the one str0m needs to hear.
        let receive = Receive { proto: Protocol::Udp, source: from, destination: self.advertised, contents };
        let input = Input::Receive(Instant::now(), receive);
        let Some((&peer, link)) = self.links.iter_mut().find(|(_, link)| link.accepts(&input)) else {
            return;
        };
        let mut out = Sink { socket: &self.socket, events: &mut self.events, unsent: &mut self.unsent };
        if link.on_packet(input, &mut out).is_err() {
            self.retire(peer);
        }
    }

    /// Runs the timers of every link that is due.
    fn on_time(&mut self) {
        let now = Instant::now();
        let mut gone = Vec::new();
        for (&peer, link) in &mut self.links {
            if link.deadline() > now {
                continue;
            }
            let mut out = Sink { socket: &self.socket, events: &mut self.events, unsent: &mut self.unsent };
            if link.on_time(now, &mut out).is_err() {
                gone.push(peer);
            }
        }
        for peer in gone {
            self.retire(peer);
        }
    }

    /// Removes the link to `peer`, if there is one, says goodbye on it and reports `Closed`.
    ///
    /// This is the only place a link leaves the table and the only place `Closed` is reported for a link that
    /// was in it, which is what makes `Closed` happen exactly once per `open`.
    fn retire(&mut self, peer: PeerKey) {
        let Some(link) = self.links.remove(&peer) else {
            return;
        };
        let mut out = Sink { socket: &self.socket, events: &mut self.events, unsent: &mut self.unsent };
        link.shut_down(Instant::now(), &mut out);
        self.events.push_back(LinkEvent::Closed { peer });
    }

    /// Sends waiting packets until the socket refuses one or none are left.
    fn send_unsent(&mut self) {
        while let Some((to, packet)) = self.unsent.front() {
            match self.socket.try_send_to(packet, *to) {
                Err(error) if error.kind() == io::ErrorKind::WouldBlock => return,
                // Sent, or failed in a way that waiting will not fix. Either way this packet is done.
                _ => {
                    self.unsent.pop_front();
                }
            }
        }
    }
}

impl Drop for Links {
    /// Says goodbye on every link, so that peers learn at once that the links are gone instead of finding out
    /// when their connectivity checks go unanswered. No `Closed` is reported: nobody is left to hear it.
    fn drop(&mut self) {
        let now = Instant::now();
        for (_, link) in self.links.drain() {
            let mut out = Sink { socket: &self.socket, events: &mut self.events, unsent: &mut self.unsent };
            link.shut_down(now, &mut out);
        }
    }
}

impl std::fmt::Debug for Links {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Links")
            .field("local", &self.local)
            .field("advertised", &self.advertised)
            .field("links", &self.links.len())
            .finish_non_exhaustive()
    }
}

/// What ended one wait in [`Links::next_event`].
enum Woken {
    /// The socket was read.
    Received(io::Result<(usize, SocketAddr)>),
    /// The earliest deadline of any link has passed.
    Timer,
    /// The socket can take packets again.
    Writable,
}

/// Where links put their output: packets go to the socket, or wait their turn if it is busy; events join the
/// queue `next_event` returns from.
struct Sink<'a> {
    socket: &'a UdpSocket,
    events: &'a mut VecDeque<LinkEvent>,
    unsent: &'a mut VecDeque<(SocketAddr, Vec<u8>)>,
}

impl Out for Sink<'_> {
    fn transmit(&mut self, to: SocketAddr, packet: &[u8]) {
        // Keep packets in order: only send directly when nothing is waiting.
        if self.unsent.is_empty() {
            match self.socket.try_send_to(packet, to) {
                Err(error) if error.kind() == io::ErrorKind::WouldBlock => {}
                // Sent, or lost to an error the network may equally have caused. WebRTC copes with loss.
                _ => return,
            }
        }
        if self.unsent.len() >= MAX_QUEUED_PACKETS {
            self.unsent.pop_front();
        }
        self.unsent.push_back((to, packet.to_vec()));
    }

    fn event(&mut self, event: LinkEvent) {
        self.events.push_back(event);
    }
}

/// The address of the interface the system would send from to reach the internet, or loopback if it has no such
/// route. Sends nothing: connecting a UDP socket only asks the system to pick a route.
fn outward_ip(ipv4: bool) -> IpAddr {
    // Addresses reserved for documentation: routable in form, never a real host.
    let (any, far): (SocketAddr, SocketAddr) = if ipv4 {
        ((Ipv4Addr::UNSPECIFIED, 0).into(), (Ipv4Addr::new(192, 0, 2, 1), 9).into())
    } else {
        ((Ipv6Addr::UNSPECIFIED, 0).into(), (Ipv6Addr::new(0x2001, 0xdb8, 0, 0, 0, 0, 0, 1), 9).into())
    };
    let found = std::net::UdpSocket::bind(any)
        .and_then(|socket| {
            socket.connect(far)?;
            socket.local_addr()
        })
        .map(|addr| addr.ip())
        .ok()
        .filter(|ip| !ip.is_unspecified());
    match found {
        Some(ip) => ip,
        None if ipv4 => IpAddr::V4(Ipv4Addr::LOCALHOST),
        None => IpAddr::V6(Ipv6Addr::LOCALHOST),
    }
}
