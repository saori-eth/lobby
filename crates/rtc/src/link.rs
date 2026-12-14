//! One link: a single `str0m::Rtc` and the state this crate keeps around it.
//!
//! Nothing here touches the network or the clock. The owner passes the current time in and receives packets to
//! send and events to report through an [`Out`].
//!
//! str0m has one strict rule, which every method here keeps: after each change to an `Rtc` (a packet or a timeout
//! fed in, bytes written to a channel, a session description applied), `poll_output` must be called until it
//! returns a timeout before the next change is made.

use std::collections::VecDeque;
use std::net::SocketAddr;
use std::sync::Arc;
use std::time::Instant;

use str0m::change::{SdpAnswer, SdpOffer, SdpPendingOffer};
use str0m::channel::{ChannelConfig, ChannelId, Reliability};
use str0m::config::CryptoProvider;
use str0m::{Candidate, Event, IceConnectionState, Input, Output, Rtc};

use crate::signal::Signal;
use crate::{
    BLOB_CHANNEL_ID, BLOB_CHANNEL_LABEL, BLOB_LOW_MARK, BLOB_QUEUE_CAP, CTL_CHANNEL_ID, CTL_CHANNEL_LABEL, LinkEvent,
    MAX_BLOB_MESSAGE_LEN, MAX_DATAGRAM_LEN, MAX_RELIABLE_LEN, POSE_CHANNEL_ID, POSE_CHANNEL_LABEL, PeerKey,
};

/// How many bytes of `ctl` messages str0m may hold for sending on one link, sent but not yet acknowledged
/// included. It is larger than the largest `ctl` message, so one always fits.
const CTL_SEND_BUFFER: usize = 96 * 1024;

/// How many bytes of `blob` messages str0m may hold for sending on one link, sent but not yet acknowledged
/// included.
///
/// This is the one number that decides what a bulk transfer costs the other two channels. Inside str0m all
/// ordered channels share one queue, a pose is let ahead only of messages not yet started, and nothing
/// overtakes a byte that is on the path. So a `ctl` message or a pose handed to str0m waits behind at most this
/// many `blob` bytes: about this number divided by the path's rate. It is also the most `blob` data in flight,
/// so a transfer runs at no more than this many bytes per round trip. Both grow with it; the crate documentation
/// has what was measured, and the tests at the end of this file measure it.
///
/// It holds one message of [`MAX_BLOB_MESSAGE_LEN`], which it must, or two chunks of a blob. One chunk would
/// not do: the next could enter str0m only once the last byte of the one before had been acknowledged, and the
/// path would stand idle in between.
const BLOB_SEND_BUFFER: usize = MAX_BLOB_MESSAGE_LEN;

/// A datagram is dropped instead of sent while more than this many bytes of earlier datagrams are still waiting
/// in str0m: the path is not keeping up, and a late pose is worth nothing.
const DATAGRAM_SEND_BUFFER: usize = 16 * 1024;

/// The part of [`SEND_BUFFER`] neither reliable channel may use. It is always free for `pose`, so no transfer
/// can make str0m refuse a pose: `pose` holds at most [`DATAGRAM_SEND_BUFFER`] and one more datagram.
const POSE_SEND_BUFFER: usize = 32 * 1024;

/// How many bytes str0m may hold for sending on one link, over all three channels, sent but not yet acknowledged
/// included. str0m refuses a write that would pass it; the shares above add up to it, so a write this crate has
/// found room for in its channel's share is never refused.
const SEND_BUFFER: usize = CTL_SEND_BUFFER + BLOB_SEND_BUFFER + POSE_SEND_BUFFER;

/// How many bytes of `ctl` messages may wait in this crate for room in str0m's send buffer. A link whose peer
/// reads so slowly that more than this piles up is closed.
const MAX_RELIABLE_BACKLOG: usize = 4 * 1024 * 1024;

const _: () = {
    assert!(BLOB_SEND_BUFFER >= MAX_BLOB_MESSAGE_LEN, "the blob share holds the largest blob message");
    assert!(CTL_SEND_BUFFER >= MAX_RELIABLE_LEN, "the ctl share holds the largest ctl message");
    assert!(POSE_SEND_BUFFER >= DATAGRAM_SEND_BUFFER + MAX_DATAGRAM_LEN, "the pose share holds all pose may queue");
    assert!(BLOB_LOW_MARK >= BLOB_SEND_BUFFER, "str0m's blob share is still full when more is asked for");
    assert!(
        BLOB_QUEUE_CAP >= BLOB_LOW_MARK + MAX_BLOB_MESSAGE_LEN,
        "a message refused for lack of room leaves the queue above the low mark, so `BlobLow` follows"
    );
};

/// How many bytes of messages that arrived before the link was reported open are kept for delivery after it.
const MAX_EARLY_BYTES: usize = 1024 * 1024;

/// The link can no longer be used and its owner must retire it.
#[derive(Debug)]
pub(crate) struct Gone;

/// Where a link puts what it produces: packets for the network and events for the caller.
pub(crate) trait Out {
    /// Sends one packet to `to`.
    fn transmit(&mut self, to: SocketAddr, packet: &[u8]);
    /// Reports one event to the caller.
    fn event(&mut self, event: LinkEvent);
}

/// One link to one peer.
pub(crate) struct Link {
    peer: PeerKey,
    rtc: Rtc,
    initiator: bool,
    /// The offer this side made, kept until the answer arrives.
    pending: Option<SdpPendingOffer>,
    /// True once this side has accepted the other side's offer or answer.
    negotiated: bool,
    /// The `ctl` channel, once created.
    ctl: Option<ChannelId>,
    /// The `pose` channel, once created.
    pose: Option<ChannelId>,
    /// The `blob` channel, once created.
    blob: Option<ChannelId>,
    ctl_open: bool,
    pose_open: bool,
    blob_open: bool,
    /// True once `Opened` has been reported.
    opened: bool,
    /// Messages that arrived before `Opened` was reported, to report right after it.
    early: Vec<LinkEvent>,
    early_bytes: usize,
    /// `ctl` messages waiting for room in str0m's send buffer, oldest first.
    backlog: VecDeque<Vec<u8>>,
    backlog_bytes: usize,
    /// `blob` messages waiting for room in str0m's send buffer, oldest first.
    blob_backlog: VecDeque<Vec<u8>>,
    blob_backlog_bytes: usize,
    /// The `blob` bytes taken and not yet acknowledged by the peer: those in `blob_backlog` and those str0m
    /// holds, as of the last time the link settled.
    blob_queued: usize,
    /// True while `blob_queued` has been above [`BLOB_LOW_MARK`] and `BlobLow` has not been reported since.
    blob_high: bool,
    /// When str0m next wants to be given the time.
    wake_at: Instant,
    /// When to give up on the link if it has not opened. `None` once it has opened.
    connect_deadline: Option<Instant>,
}

impl Link {
    /// Creates the link and, for the initiator, the offer. `None` means the link could not be started.
    ///
    /// `candidate` is the one address offered to the peer: the shared socket's advertised address.
    pub(crate) fn start(
        peer: PeerKey,
        initiator: bool,
        crypto: &Arc<CryptoProvider>,
        candidate: SocketAddr,
        now: Instant,
        connect_deadline: Instant,
        out: &mut impl Out,
    ) -> Option<Self> {
        let rtc =
            Rtc::builder().set_crypto_provider(crypto.clone()).set_sctp_max_buffered_amount(SEND_BUFFER).build(now);
        let mut link = Link {
            peer,
            rtc,
            initiator,
            pending: None,
            negotiated: false,
            ctl: None,
            pose: None,
            blob: None,
            ctl_open: false,
            pose_open: false,
            blob_open: false,
            opened: false,
            early: Vec::new(),
            early_bytes: 0,
            backlog: VecDeque::new(),
            backlog_bytes: 0,
            blob_backlog: VecDeque::new(),
            blob_backlog_bytes: 0,
            blob_queued: 0,
            blob_high: false,
            wake_at: now,
            connect_deadline: Some(connect_deadline),
        };

        // Candidates. Only the host candidate of the shared socket for now. Server-reflexive candidates (found
        // with STUN) and relayed ones (through a node) belong here too once they exist: gather them once per
        // socket, add each with `add_local_candidate`, and they travel inside the offer or answer like this one.
        link.rtc.add_local_candidate(Candidate::host(candidate, "udp").ok()?)?;
        link.changed(now, out).ok()?;

        if initiator {
            let mut api = link.rtc.sdp_api();
            link.ctl = Some(api.add_channel_with_config(ctl_config()));
            link.pose = Some(api.add_channel_with_config(pose_config()));
            link.blob = Some(api.add_channel_with_config(blob_config()));
            let (offer, pending) = api.apply()?;
            link.pending = Some(pending);
            out.event(LinkEvent::Signal { peer, payload: Signal::Offer { sdp: offer.to_sdp_string() }.to_payload() });
            link.changed(now, out).ok()?;
        }
        Some(link)
    }

    /// The next moment the owner must call [`Link::on_time`], whether for str0m's timers or the connect timeout.
    pub(crate) fn deadline(&self) -> Instant {
        match self.connect_deadline {
            Some(deadline) => self.wake_at.min(deadline),
            None => self.wake_at,
        }
    }

    /// True if `input` belongs to this link. Used to pick the link an incoming packet is for.
    pub(crate) fn accepts(&self, input: &Input<'_>) -> bool {
        self.rtc.accepts(input)
    }

    /// Handles a signalling payload from the peer. Anything malformed or out of turn ends the link.
    pub(crate) fn on_signal(&mut self, payload: &[u8], now: Instant, out: &mut impl Out) -> Result<(), Gone> {
        match Signal::parse(payload).ok_or(Gone)? {
            Signal::Offer { sdp } => {
                if self.initiator || self.negotiated {
                    return Err(Gone);
                }
                let offer = SdpOffer::from_sdp_string(&sdp).map_err(|_| Gone)?;
                let answer = self.rtc.sdp_api().accept_offer(offer).map_err(|_| Gone)?;
                self.negotiated = true;
                let payload = Signal::Answer { sdp: answer.to_sdp_string() }.to_payload();
                out.event(LinkEvent::Signal { peer: self.peer, payload });
                self.changed(now, out)?;

                // The channels have fixed ids, so this side creates its own ends: nothing about them is in the
                // offer. With the data section already agreed, creating them needs no further negotiation.
                let mut api = self.rtc.sdp_api();
                self.ctl = Some(api.add_channel_with_config(ctl_config()));
                self.pose = Some(api.add_channel_with_config(pose_config()));
                self.blob = Some(api.add_channel_with_config(blob_config()));
                if api.apply().is_some() {
                    // str0m wants to negotiate, which means the offer had no data channel section.
                    return Err(Gone);
                }
                self.changed(now, out)
            }
            Signal::Answer { sdp } => {
                let pending = self.pending.take().ok_or(Gone)?;
                let answer = SdpAnswer::from_sdp_string(&sdp).map_err(|_| Gone)?;
                self.rtc.sdp_api().accept_answer(pending, answer).map_err(|_| Gone)?;
                self.negotiated = true;
                self.changed(now, out)
            }
            Signal::Candidate { candidate } => {
                let line = candidate.as_deref().unwrap_or("").trim();
                // An empty line marks the end of candidates. A line that does not parse (a browser's `.local`
                // name, for one) is an address this crate cannot use: skip it, the others may still work.
                if let Ok(candidate) = Candidate::from_sdp_string(line) {
                    self.rtc.add_remote_candidate(candidate);
                    self.changed(now, out)?;
                }
                Ok(())
            }
        }
    }

    /// Hands a packet from the network to the link. `input` must be one this link [`accepts`](Link::accepts).
    pub(crate) fn on_packet(&mut self, input: Input<'_>, out: &mut impl Out) -> Result<(), Gone> {
        self.rtc.handle_input(input).map_err(|_| Gone)?;
        self.settle(out)
    }

    /// Tells the link the time. Fails once the connect timeout has passed without the link opening.
    pub(crate) fn on_time(&mut self, now: Instant, out: &mut impl Out) -> Result<(), Gone> {
        if self.connect_deadline.is_some_and(|deadline| deadline <= now) {
            return Err(Gone);
        }
        if self.wake_at <= now { self.advance(now, out) } else { Ok(()) }
    }

    /// Queues a message on the `ctl` channel. `Ok(false)` means it was not taken.
    pub(crate) fn send_reliable(&mut self, bytes: &[u8], out: &mut impl Out) -> Result<bool, Gone> {
        // str0m 0.26 writes an empty message as an SCTP message of no bytes, which the other end never delivers
        // and which holds up everything behind it on an ordered channel. So empty messages are refused here.
        if !self.opened || bytes.is_empty() || bytes.len() > MAX_RELIABLE_LEN {
            return Ok(false);
        }
        if self.backlog_bytes + bytes.len() > MAX_RELIABLE_BACKLOG {
            return Err(Gone);
        }
        self.backlog_bytes += bytes.len();
        self.backlog.push_back(bytes.to_vec());
        self.settle(out)?;
        Ok(true)
    }

    /// Queues a message on the `blob` channel. `Ok(false)` means it was not taken: the link stays up and nothing
    /// was queued.
    pub(crate) fn send_blob(&mut self, bytes: &[u8], out: &mut impl Out) -> Result<bool, Gone> {
        // An empty message is refused for the reason given in `send_reliable`.
        if !self.opened || bytes.is_empty() || bytes.len() > MAX_BLOB_MESSAGE_LEN {
            return Ok(false);
        }
        if self.blob_queued + bytes.len() > BLOB_QUEUE_CAP {
            return Ok(false);
        }
        self.blob_backlog_bytes += bytes.len();
        self.blob_queued += bytes.len();
        self.blob_backlog.push_back(bytes.to_vec());
        self.settle(out)?;
        Ok(true)
    }

    /// How many `blob` bytes this link has taken and the peer has not yet acknowledged.
    pub(crate) fn blob_queued(&self) -> usize {
        self.blob_queued
    }

    /// Sends a message on the `pose` channel. `Ok(false)` means it was dropped.
    pub(crate) fn send_datagram(&mut self, bytes: &[u8], out: &mut impl Out) -> Result<bool, Gone> {
        if !self.opened || bytes.is_empty() || bytes.len() > MAX_DATAGRAM_LEN {
            return Ok(false);
        }
        let Some(mut channel) = self.pose.and_then(|id| self.rtc.channel(id)) else {
            return Ok(false);
        };
        if channel.buffered_amount() > DATAGRAM_SEND_BUFFER {
            return Ok(false);
        }
        let taken = channel.write(true, bytes).map_err(|_| Gone)?;
        self.settle(out)?;
        Ok(taken)
    }

    /// Ends the link, telling the peer if it can still be told. Reports nothing: the owner reports `Closed`.
    pub(crate) fn shut_down(mut self, now: Instant, out: &mut impl Out) {
        // Closing queues the goodbye packets (SCTP shutdown, DTLS close). They are sent once and the link is
        // dropped without waiting for replies, as a browser does on `RTCPeerConnection.close()`.
        if self.rtc.close().is_err() {
            return;
        }
        self.send_last_packets(out);
        if self.rtc.handle_input(Input::Timeout(now)).is_ok() {
            self.send_last_packets(out);
        }
    }

    /// Polls a closing str0m until it has nothing more, sending its packets and ignoring its events.
    fn send_last_packets(&mut self, out: &mut impl Out) {
        while let Ok(output) = self.rtc.poll_output() {
            match output {
                Output::Transmit(packet) => out.transmit(packet.destination, &packet.contents),
                Output::Event(_) => {}
                Output::Timeout(_) => break,
            }
        }
    }

    /// Call after changing str0m's setup (a candidate added, a session description applied). Settles the change,
    /// then gives str0m the time so that it starts whatever the change made possible without waiting for a
    /// timer.
    fn changed(&mut self, now: Instant, out: &mut impl Out) -> Result<(), Gone> {
        self.settle(out)?;
        self.advance(now, out)
    }

    /// Gives str0m the time, then settles.
    fn advance(&mut self, now: Instant, out: &mut impl Out) -> Result<(), Gone> {
        self.rtc.handle_input(Input::Timeout(now)).map_err(|_| Gone)?;
        self.settle(out)
    }

    /// Takes everything str0m has to give, moves waiting `ctl` and `blob` messages into str0m as room allows,
    /// and reports `BlobLow` if the `blob` queue has run low.
    fn settle(&mut self, out: &mut impl Out) -> Result<(), Gone> {
        loop {
            self.drain(out)?;
            if !self.write_next()? {
                break;
            }
        }
        self.measure_blob_queue(out);
        Ok(())
    }

    /// Brings `blob_queued` up to date, and reports `BlobLow` when it has come down to [`BLOB_LOW_MARK`] from
    /// above it.
    fn measure_blob_queue(&mut self, out: &mut impl Out) {
        // With nothing counted and nothing waiting, str0m holds no `blob` bytes either: every byte it was given
        // was counted when it was taken, and the count only falls to what str0m itself reports.
        if self.blob_queued == 0 && self.blob_backlog_bytes == 0 {
            return;
        }
        let in_str0m = self.blob.and_then(|id| self.rtc.channel(id)).map_or(0, |mut channel| channel.buffered_amount());
        self.blob_queued = self.blob_backlog_bytes + in_str0m;
        if self.blob_queued > BLOB_LOW_MARK {
            self.blob_high = true;
        } else if self.blob_high {
            self.blob_high = false;
            out.event(LinkEvent::BlobLow { peer: self.peer });
        }
    }

    /// Polls str0m until it has nothing more: sends its packets, handles its events, notes its next timeout.
    fn drain(&mut self, out: &mut impl Out) -> Result<(), Gone> {
        let mut ended = false;
        loop {
            match self.rtc.poll_output().map_err(|_| Gone)? {
                Output::Timeout(at) => {
                    self.wake_at = at;
                    break;
                }
                Output::Transmit(packet) => out.transmit(packet.destination, &packet.contents),
                // An event that ends the link does not stop the polling: str0m may still have its replies to the
                // peer's goodbye to hand over.
                Output::Event(event) => ended |= self.on_event(event, out).is_err(),
            }
        }
        if ended || !self.rtc.is_alive() { Err(Gone) } else { Ok(()) }
    }

    /// Handles one str0m event. Fails if the event means the link is over.
    fn on_event(&mut self, event: Event, out: &mut impl Out) -> Result<(), Gone> {
        match event {
            Event::ChannelOpen(id, _) => {
                self.ctl_open |= Some(id) == self.ctl;
                self.pose_open |= Some(id) == self.pose;
                self.blob_open |= Some(id) == self.blob;
                if self.ctl_open && self.pose_open && self.blob_open && !self.opened {
                    self.opened = true;
                    self.connect_deadline = None;
                    out.event(LinkEvent::Opened { peer: self.peer });
                    self.early_bytes = 0;
                    for event in self.early.drain(..) {
                        out.event(event);
                    }
                }
                Ok(())
            }
            Event::ChannelData(data) => {
                let event = if Some(data.id) == self.ctl {
                    LinkEvent::Reliable { peer: self.peer, bytes: data.data }
                } else if Some(data.id) == self.pose {
                    LinkEvent::Datagram { peer: self.peer, bytes: data.data }
                } else if Some(data.id) == self.blob {
                    LinkEvent::Blob { peer: self.peer, bytes: data.data }
                } else {
                    // A channel this crate did not create. The peer may open extra ones; they carry nothing here.
                    return Ok(());
                };
                if self.opened {
                    out.event(event);
                    return Ok(());
                }
                // One channel can deliver before another has opened. Hold the message so the caller sees
                // `Opened` first.
                if let LinkEvent::Reliable { bytes, .. }
                | LinkEvent::Datagram { bytes, .. }
                | LinkEvent::Blob { bytes, .. } = &event
                {
                    self.early_bytes += bytes.len();
                }
                if self.early_bytes > MAX_EARLY_BYTES {
                    return Err(Gone);
                }
                self.early.push(event);
                Ok(())
            }
            // The peer closed one of the three channels: the link is no longer whole.
            Event::ChannelClose(id) if [self.ctl, self.pose, self.blob].contains(&Some(id)) => Err(Gone),
            // No path to the peer answers any more.
            Event::IceConnectionStateChange(IceConnectionState::Disconnected) => Err(Gone),
            // The peer closed the connection.
            Event::Closed => Err(Gone),
            _ => Ok(()),
        }
    }

    /// Moves one waiting message into str0m if there is room for it: the oldest `ctl` message, or, only when no
    /// `ctl` message waits, the oldest `blob` message. True if one was moved, in which case str0m must be drained
    /// again before the next.
    ///
    /// `ctl` goes first without exception. Whatever is given to str0m is sent in the order it was given, so a
    /// `blob` message let in while a `ctl` message waits would be sent ahead of it.
    fn write_next(&mut self) -> Result<bool, Gone> {
        let (is_ctl, channel, next, share) = match (self.backlog.front(), self.blob_backlog.front()) {
            (Some(next), _) => (true, self.ctl, next, CTL_SEND_BUFFER),
            (None, Some(next)) => (false, self.blob, next, BLOB_SEND_BUFFER),
            (None, None) => return Ok(false),
        };
        let Some(mut channel) = channel.and_then(|id| self.rtc.channel(id)) else {
            return Ok(false);
        };
        if channel.buffered_amount() + next.len() > share {
            return Ok(false);
        }
        if !channel.write(true, next).map_err(|_| Gone)? {
            return Ok(false);
        }
        if is_ctl {
            self.backlog_bytes -= next.len();
            self.backlog.pop_front();
        } else {
            self.blob_backlog_bytes -= next.len();
            self.blob_backlog.pop_front();
        }
        Ok(true)
    }
}

/// The `ctl` channel: reliable and ordered.
fn ctl_config() -> ChannelConfig {
    ChannelConfig {
        label: CTL_CHANNEL_LABEL.into(),
        ordered: true,
        reliability: Reliability::Reliable,
        negotiated: Some(CTL_CHANNEL_ID),
        protocol: String::new(),
    }
}

/// The `pose` channel: unordered, and each message is sent once and never retransmitted.
fn pose_config() -> ChannelConfig {
    ChannelConfig {
        label: POSE_CHANNEL_LABEL.into(),
        ordered: false,
        reliability: Reliability::MaxRetransmits { retransmits: 0 },
        negotiated: Some(POSE_CHANNEL_ID),
        protocol: String::new(),
    }
}

/// The `blob` channel: reliable and ordered.
///
/// Ordered matters for more than the order of its messages: str0m sends what waits on unordered channels ahead of
/// what waits on ordered ones, so an unordered `blob` would be sent ahead of `ctl`.
fn blob_config() -> ChannelConfig {
    ChannelConfig {
        label: BLOB_CHANNEL_LABEL.into(),
        ordered: true,
        reliability: Reliability::Reliable,
        negotiated: Some(BLOB_CHANNEL_ID),
        protocol: String::new(),
    }
}

#[cfg(test)]
mod tests {
    //! Two links joined by a simulated path, on a simulated clock. Nothing here waits or touches the network,
    //! so what is measured is the same on every machine and every run.

    use std::net::{IpAddr, Ipv4Addr};
    use std::time::Duration;

    use str0m::net::{DatagramRecv, Protocol, Receive};

    use super::*;

    /// How many bytes may wait in front of a line of limited rate. A real queue is this long or longer; a
    /// shorter one would drop packets, which this one never does to what a link sends here.
    const QUEUE: usize = 64 * 1024;

    /// The length of the usual `blob` message: a chunk of a blob as `mv-proto` sends it, 16 KiB with 11 bytes
    /// before them.
    const CHUNK_MESSAGE_LEN: usize = 16 * 1024 + 11;

    /// What IP and UDP add to each packet on the wire.
    const PACKET_OVERHEAD: usize = 28;

    /// What one end has produced and the test has not yet looked at.
    #[derive(Default)]
    struct Produced {
        packets: Vec<Vec<u8>>,
        events: Vec<LinkEvent>,
    }

    impl Out for Produced {
        fn transmit(&mut self, _to: SocketAddr, packet: &[u8]) {
            self.packets.push(packet.to_vec());
        }

        fn event(&mut self, event: LinkEvent) {
            self.events.push(event);
        }
    }

    /// One direction of a path: a line that carries a fixed number of bytes a second, with a queue in front of
    /// it that drops what does not fit, and then a fixed delay.
    struct Line {
        /// `None` is a line of unlimited rate.
        bytes_per_second: Option<f64>,
        delay: Duration,
        /// How many bytes may wait for the line.
        queue: usize,
        /// When the line has sent everything given to it so far.
        free_at: Instant,
        /// Packets on their way, with the time each arrives, earliest first.
        arriving: VecDeque<(Instant, Vec<u8>)>,
        dropped: usize,
    }

    impl Line {
        fn send(&mut self, now: Instant, packet: Vec<u8>) {
            let Some(rate) = self.bytes_per_second else {
                self.arriving.push_back((now + self.delay, packet));
                return;
            };
            let start = self.free_at.max(now);
            if (start - now).as_secs_f64() * rate > self.queue as f64 {
                self.dropped += 1;
                return;
            }
            self.free_at = start + Duration::from_secs_f64((packet.len() + PACKET_OVERHEAD) as f64 / rate);
            self.arriving.push_back((self.free_at + self.delay, packet));
        }
    }

    /// A path between two ends, the same in both directions.
    #[derive(Clone, Copy)]
    struct Path {
        /// `None` is a path of unlimited rate.
        bits_per_second: Option<u64>,
        /// The delay in each direction, so a round trip takes twice as long.
        delay: Duration,
    }

    impl Path {
        /// A path that costs nothing but a millisecond each way.
        const SHORT: Path = Path { bits_per_second: None, delay: Duration::from_millis(1) };

        fn line(self, now: Instant) -> Line {
            Line {
                bytes_per_second: self.bits_per_second.map(|bits| bits as f64 / 8.0),
                delay: self.delay,
                queue: QUEUE,
                free_at: now,
                arriving: VecDeque::new(),
                dropped: 0,
            }
        }
    }

    /// Two links and the path between them. End 0 makes the offer.
    struct Pair {
        now: Instant,
        ends: [Link; 2],
        /// `lines[i]` carries what end `i` sends.
        lines: [Line; 2],
        /// True once an end has reported that its link is over.
        gone: [bool; 2],
        /// Events of both ends not yet returned by `next`, oldest first, with the end and the time of each.
        events: VecDeque<(usize, Instant, LinkEvent)>,
        /// If true, signalling payloads are returned as events instead of being fed to the other end.
        hold_signals: bool,
    }

    fn address(end: usize) -> SocketAddr {
        SocketAddr::new(IpAddr::V4(Ipv4Addr::new(192, 0, 2, end as u8 + 1)), 4000)
    }

    fn peer(end: usize) -> PeerKey {
        [end as u8 + 1; 32]
    }

    impl Pair {
        /// Starts both ends. With `hold_signals` the offer is the first event, and nothing more happens until
        /// the test feeds it to end 1 itself.
        fn start(path: Path, hold_signals: bool) -> Pair {
            let now = Instant::now();
            let crypto = Arc::new(str0m::crypto::from_feature_flags());
            let far = now + Duration::from_secs(3600);
            let mut produced = [Produced::default(), Produced::default()];
            let ends = [0, 1].map(|end| {
                Link::start(peer(1 - end), end == 0, &crypto, address(end), now, far, &mut produced[end])
                    .expect("a link starts")
            });
            let mut pair = Pair {
                now,
                ends,
                lines: [path.line(now), path.line(now)],
                gone: [false; 2],
                events: VecDeque::new(),
                hold_signals,
            };
            for (end, produced) in produced.into_iter().enumerate() {
                pair.take(end, produced, Ok(()));
            }
            pair
        }

        /// Starts both ends and runs until both have reported the link open.
        fn open(path: Path) -> Pair {
            let mut pair = Pair::start(path, false);
            let mut open = [false; 2];
            while open != [true; 2] {
                match pair.next(pair.now + Duration::from_secs(30)) {
                    Some((end, _, LinkEvent::Opened { .. })) => open[end] = true,
                    Some(_) => {}
                    None => panic!("the link did not open: {open:?}"),
                }
            }
            pair
        }

        /// Calls `act` on end `end` and deals with what it produces.
        fn with(&mut self, end: usize, act: impl FnOnce(&mut Link, Instant, &mut Produced) -> Result<(), Gone>) {
            let mut produced = Produced::default();
            let result = act(&mut self.ends[end], self.now, &mut produced);
            self.take(end, produced, result);
        }

        /// Puts the packets of end `end` on its line and its events in the queue, and feeds its signalling to
        /// the other end.
        fn take(&mut self, end: usize, produced: Produced, result: Result<(), Gone>) {
            self.gone[end] |= result.is_err();
            for packet in produced.packets {
                self.lines[end].send(self.now, packet);
            }
            for event in produced.events {
                match event {
                    LinkEvent::Signal { payload, .. } if !self.hold_signals => {
                        self.with(1 - end, |link, now, out| link.on_signal(&payload, now, out));
                    }
                    event => self.events.push_back((end, self.now, event)),
                }
            }
        }

        /// Runs the clock forward to the next event of either end and returns it with the end and the time.
        /// `None` means the clock reached `until` first, and now stands there.
        fn next(&mut self, until: Instant) -> Option<(usize, Instant, LinkEvent)> {
            let mut stood_still = 0;
            loop {
                if let Some(event) = self.events.pop_front() {
                    return Some(event);
                }
                let before = self.now;
                let arrivals = self.lines.iter().filter_map(|line| line.arriving.front().map(|(at, _)| *at));
                let timers = (0..2).filter(|&end| !self.gone[end]).map(|end| self.ends[end].deadline());
                let Some(next) = arrivals.chain(timers).min().filter(|next| *next <= until) else {
                    self.now = self.now.max(until);
                    return None;
                };
                self.now = self.now.max(next);
                for from in 0..2 {
                    while self.lines[from].arriving.front().is_some_and(|(at, _)| *at <= self.now) {
                        let (_, packet) = self.lines[from].arriving.pop_front().expect("a packet at the front");
                        let to = 1 - from;
                        if self.gone[to] {
                            continue;
                        }
                        self.with(to, |link, now, out| {
                            let Ok(contents) = DatagramRecv::try_from(&packet[..]) else {
                                return Ok(());
                            };
                            let receive = Receive {
                                proto: Protocol::Udp,
                                source: address(from),
                                destination: address(to),
                                contents,
                            };
                            let input = Input::Receive(now, receive);
                            if link.accepts(&input) { link.on_packet(input, out) } else { Ok(()) }
                        });
                    }
                }
                for end in 0..2 {
                    if !self.gone[end] && self.ends[end].deadline() <= self.now {
                        self.with(end, |link, now, out| link.on_time(now, out));
                    }
                }
                // A link that keeps asking for the time it already has would spin a real driver too.
                stood_still = if self.now == before { stood_still + 1 } else { 0 };
                assert!(stood_still < 1000, "the clock stands still: gone {:?}", self.gone);
            }
        }

        /// Runs the clock forward by `time` and returns every event of that time.
        fn run(&mut self, time: Duration) -> Vec<(usize, LinkEvent)> {
            let until = self.now + time;
            let mut events = Vec::new();
            while let Some((end, _, event)) = self.next(until) {
                events.push((end, event));
            }
            events
        }
    }

    #[test]
    fn a_link_opens_only_when_the_third_channel_has_opened_too() {
        let mut pair = Pair::start(Path::SHORT, false);
        let mut opened = [false; 2];
        while opened != [true; 2] {
            let (end, _, event) = pair.next(pair.now + Duration::from_secs(30)).expect("the link opens");
            let link = &pair.ends[end];
            assert_eq!(event, LinkEvent::Opened { peer: peer(1 - end) }, "nothing is reported before `Opened`");
            assert!(link.ctl_open && link.pose_open && link.blob_open, "end {end} reported open with a channel shut");
            opened[end] = true;
        }
        assert_eq!(pair.gone, [false; 2]);
    }

    #[test]
    fn a_link_whose_peer_closes_any_one_channel_is_over() {
        for channel in 0..3 {
            let mut pair = Pair::open(Path::SHORT);
            pair.with(1, |link, _, out| {
                let id = [link.ctl, link.pose, link.blob][channel].expect("the channel was created");
                link.rtc.direct_api().close_data_channel(id);
                link.settle(out)
            });
            pair.run(Duration::from_secs(5));
            assert!(pair.gone[0], "end 0 carried on after its peer closed channel {channel}");
        }
    }

    /// Answers `offer` at `link` the way an end of the earlier form of a link did: it creates `ctl` and `pose`
    /// and no `blob`.
    fn answer_without_blob(link: &mut Link, offer: &[u8], now: Instant, out: &mut Produced) -> Result<(), Gone> {
        let Some(Signal::Offer { sdp }) = Signal::parse(offer) else { panic!("not an offer") };
        let offer = SdpOffer::from_sdp_string(&sdp).expect("an offer str0m reads");
        let answer = link.rtc.sdp_api().accept_offer(offer).expect("an offer str0m accepts");
        link.negotiated = true;
        out.event(LinkEvent::Signal {
            peer: link.peer,
            payload: Signal::Answer { sdp: answer.to_sdp_string() }.to_payload(),
        });
        link.changed(now, out)?;
        let mut api = link.rtc.sdp_api();
        link.ctl = Some(api.add_channel_with_config(ctl_config()));
        link.pose = Some(api.add_channel_with_config(pose_config()));
        assert!(api.apply().is_none());
        link.changed(now, out)
    }

    #[test]
    fn a_peer_that_did_not_create_the_blob_channel_goes_unnoticed_and_blob_bytes_sent_to_it_are_lost() {
        let mut pair = Pair::start(Path::SHORT, true);
        let Some((0, _, LinkEvent::Signal { payload: offer, .. })) = pair.next(pair.now) else {
            panic!("end 0 makes an offer first")
        };
        pair.with(1, |link, now, out| answer_without_blob(link, &offer, now, out));
        let Some((1, _, LinkEvent::Signal { payload: answer, .. })) = pair.next(pair.now) else {
            panic!("end 1 answers")
        };
        pair.with(0, |link, now, out| link.on_signal(&answer, now, out));

        let events = pair.run(Duration::from_secs(5));
        assert_eq!(
            events,
            [(0, LinkEvent::Opened { peer: peer(1) })],
            "end 0 opens; end 1 has no third channel to open"
        );
        // That is all end 1 lacks: its two channels are open, and a link is open only when all three are.
        let old = &pair.ends[1];
        assert!(old.ctl_open && old.pose_open && !old.blob_open && !old.opened);

        pair.with(0, |link, _, out| link.send_blob(b"into the void", out).map(|taken| assert!(taken)));
        pair.with(0, |link, _, out| link.send_reliable(b"hello", out).map(|taken| assert!(taken)));
        let events = pair.run(Duration::from_secs(5));
        assert_eq!(events, [], "end 1 reports nothing before it is open, and never the blob bytes");
        assert_eq!(pair.gone, [false; 2]);
        assert_eq!(pair.ends[0].blob_queued(), 0, "the bytes were sent and acknowledged all the same");
    }

    /// What [`traffic`] measured at the receiving end.
    struct Measured {
        /// How long each `ctl` message took from being queued to being reported, in the order sent.
        ctl: Vec<Duration>,
        /// The same for each pose that arrived.
        pose: Vec<Duration>,
        /// How many poses were offered, and how many of those the link sent.
        pose_offered: usize,
        pose_sent: usize,
        /// How many `blob` bytes arrived.
        blob_bytes: usize,
        /// How many packets the path dropped, in either direction.
        dropped: usize,
    }

    impl Measured {
        fn worst(delays: &[Duration]) -> Duration {
            delays.iter().copied().max().unwrap_or_default()
        }

        fn median(delays: &[Duration]) -> Duration {
            let mut sorted = delays.to_vec();
            sorted.sort();
            sorted.get(sorted.len() / 2).copied().unwrap_or_default()
        }
    }

    /// Runs a link over `path` for `time`. End 0 queues a small `ctl` message every 100 ms and offers a pose every
    /// 50 ms. With `transfer`, it also keeps its `blob` queue fed the whole time, the way a transfer should: as
    /// long as `send_blob` takes messages, and again at each `BlobLow`.
    fn traffic(path: Path, transfer: bool, time: Duration) -> Measured {
        const TICK: Duration = Duration::from_millis(50);
        let mut pair = Pair::open(path);
        let mut seen =
            Measured { ctl: Vec::new(), pose: Vec::new(), pose_offered: 0, pose_sent: 0, blob_bytes: 0, dropped: 0 };
        let (mut ctl_sent, mut pose_sent) = (Vec::new(), Vec::new());
        let end = pair.now + time;
        let mut tick_at = pair.now;
        let mut refill = transfer;
        while pair.now < end {
            if refill {
                refill = false;
                pair.with(0, |link, _, out| {
                    while link.send_blob(&[7; CHUNK_MESSAGE_LEN], out)? {}
                    Ok(())
                });
            }
            if pair.now >= tick_at {
                let now = pair.now;
                if pose_sent.len() % 2 == 0 {
                    let number = (ctl_sent.len() as u32).to_be_bytes();
                    pair.with(0, |link, _, out| link.send_reliable(&number, out).map(|taken| assert!(taken)));
                    ctl_sent.push(now);
                }
                let mut pose = (pose_sent.len() as u32).to_be_bytes().to_vec();
                pose.resize(200, 0);
                pair.with(0, |link, _, out| {
                    seen.pose_sent += usize::from(link.send_datagram(&pose, out)?);
                    Ok(())
                });
                pose_sent.push(now);
                tick_at += TICK;
            }
            let number = |bytes: &[u8]| u32::from_be_bytes(bytes[..4].try_into().expect("four bytes")) as usize;
            match pair.next(tick_at.min(end)) {
                Some((0, _, LinkEvent::BlobLow { .. })) => refill = true,
                Some((1, at, LinkEvent::Reliable { bytes, .. })) => {
                    assert_eq!(number(&bytes), seen.ctl.len(), "ctl messages arrive in order");
                    seen.ctl.push(at - ctl_sent[number(&bytes)]);
                }
                Some((1, at, LinkEvent::Datagram { bytes, .. })) => seen.pose.push(at - pose_sent[number(&bytes)]),
                Some((1, _, LinkEvent::Blob { bytes, .. })) => seen.blob_bytes += bytes.len(),
                Some((end, _, event)) => panic!("end {end} reported {event:?}"),
                None => {}
            }
        }
        assert_eq!(pair.gone, [false; 2]);
        seen.pose_offered = pose_sent.len();
        seen.dropped = pair.lines.iter().map(|line| line.dropped).sum();
        seen
    }

    impl Measured {
        /// One line for the table in the crate documentation. Shown with `cargo test -- --nocapture`.
        fn report(&self, name: &str, time: Duration) -> String {
            format!(
                "{name}: blob {:.0} KiB/s; ctl median {:.0?}, worst {:.0?} in the first two seconds and {:.0?} after; \
                 pose median {:.0?}, worst {:.0?} and {:.0?}; {} of {} poses arrived",
                self.blob_bytes as f64 / 1024.0 / time.as_secs_f64(),
                Measured::median(&self.ctl),
                Measured::worst(&self.ctl[..20]),
                Measured::worst(&self.ctl[20..]),
                Measured::median(&self.pose),
                Measured::worst(&self.pose[..40]),
                Measured::worst(&self.pose[40..]),
                self.pose.len(),
                self.pose_offered,
            )
        }
    }

    /// How long each run of [`traffic`] lasts on the simulated clock.
    const RUN: Duration = Duration::from_secs(20);

    #[test]
    fn on_a_path_slower_than_a_transfer_ctl_and_pose_wait_for_the_blob_share_of_the_send_buffer_and_no_longer() {
        // A megabit a second: slower than any transfer wants to go, so the transfer keeps its share full.
        let path = Path { bits_per_second: Some(1_000_000), delay: Duration::from_millis(20) };
        let alone = traffic(path, false, RUN);
        let beside = traffic(path, true, RUN);
        println!("{}", alone.report("1 Mbit/s, 20 ms each way, no transfer", RUN));
        println!("{}", beside.report("1 Mbit/s, 20 ms each way, transfer", RUN));
        assert_eq!(alone.dropped + beside.dropped, 0, "the path dropped nothing, so no delay is a retransmission");

        // What the share takes to cross the path, with a tenth more for what each packet carries besides.
        let share = Duration::from_secs_f64(BLOB_SEND_BUFFER as f64 * 1.1 / 125_000.0);
        // The first two seconds are left out: what the start of a transfer costs is another test's matter.
        for (name, alone, beside) in [("ctl", &alone.ctl, &beside.ctl[20..]), ("pose", &alone.pose, &beside.pose[40..])]
        {
            let (alone, worst) = (Measured::worst(alone), Measured::worst(beside));
            assert!(
                worst <= alone + share,
                "{name} waited {worst:?}, against {alone:?} alone and {share:?} for the share"
            );
            // And the share is what it waits for: the transfer is not being held back more than it has to be.
            assert!(Measured::median(beside) >= alone + share / 2, "{name} waited only {:?}", Measured::median(beside));
        }
        assert!(beside.blob_bytes as f64 >= 0.8 * 125_000.0 * RUN.as_secs_f64(), "the transfer fills the path");
        // Every pose was sent, and all arrived but those still on their way at the end.
        assert_eq!(beside.pose_sent, beside.pose_offered);
        assert!(
            beside.pose.len() + 8 >= beside.pose_offered,
            "{} of {} poses arrived",
            beside.pose.len(),
            beside.pose_offered
        );
    }

    #[test]
    fn on_a_path_faster_than_a_transfer_ctl_and_pose_are_held_up_at_its_start_only() {
        for (name, delay) in [("20 ms each way", 20), ("100 ms each way", 100)] {
            let delay = Duration::from_millis(delay);
            let path = Path { bits_per_second: None, delay };
            let alone = traffic(path, false, RUN);
            let beside = traffic(path, true, RUN);
            println!("{}", alone.report(&format!("unlimited rate, {name}, no transfer"), RUN));
            println!("{}", beside.report(&format!("unlimited rate, {name}, transfer"), RUN));

            // Once under way, the transfer costs the other channels nothing.
            let step = Duration::from_millis(2);
            assert!(Measured::worst(&beside.ctl[20..]) <= Measured::worst(&alone.ctl) + step);
            assert!(Measured::worst(&beside.pose[40..]) <= Measured::worst(&alone.pose) + step);
            // At its start str0m may have only a few packets on their way at once, more with each round trip,
            // and the first chunks take three round trips to leave. What is queued behind them waits that long.
            assert!(Measured::worst(&beside.ctl) <= delay * 7 + step, "ctl waited {:?}", Measured::worst(&beside.ctl));
            assert!(
                Measured::worst(&beside.pose) <= delay * 5 + step,
                "a pose waited {:?}",
                Measured::worst(&beside.pose)
            );
            // The transfer moves most of its share each round trip, which is all it can.
            let round_trips = RUN.as_secs_f64() / (delay * 2).as_secs_f64();
            assert!(beside.blob_bytes as f64 >= 0.7 * BLOB_SEND_BUFFER as f64 * round_trips);
            assert!(beside.blob_bytes as f64 <= BLOB_SEND_BUFFER as f64 * round_trips);
        }
    }

    #[test]
    fn between_those_a_transfer_costs_ctl_and_pose_what_the_path_lacks() {
        let path = Path { bits_per_second: Some(5_000_000), delay: Duration::from_millis(20) };
        let alone = traffic(path, false, RUN);
        let beside = traffic(path, true, RUN);
        println!("{}", alone.report("5 Mbit/s, 20 ms each way, no transfer", RUN));
        println!("{}", beside.report("5 Mbit/s, 20 ms each way, transfer", RUN));
        let share = Duration::from_secs_f64(BLOB_SEND_BUFFER as f64 * 1.1 / 625_000.0);
        assert!(Measured::worst(&beside.ctl[20..]) <= Measured::worst(&alone.ctl) + share);
        assert!(Measured::worst(&beside.pose[40..]) <= Measured::worst(&alone.pose) + share);
    }
}
