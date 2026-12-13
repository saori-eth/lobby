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
    CTL_CHANNEL_ID, CTL_CHANNEL_LABEL, LinkEvent, MAX_DATAGRAM_LEN, MAX_RELIABLE_LEN, POSE_CHANNEL_ID,
    POSE_CHANNEL_LABEL, PeerKey,
};

/// How many bytes str0m may hold for sending on one link, over both channels, sent but not yet acknowledged
/// included.
const SEND_BUFFER: usize = 128 * 1024;

/// The reliable channel's share of [`SEND_BUFFER`]. The rest is always free for the unreliable channel, so a
/// large reliable transfer cannot make str0m refuse poses.
const RELIABLE_SEND_BUFFER: usize = 96 * 1024;

/// A datagram is dropped instead of sent while more than this many bytes of earlier datagrams are still waiting
/// in str0m: the path is not keeping up, and a late pose is worth nothing.
const DATAGRAM_SEND_BUFFER: usize = 16 * 1024;

/// How many bytes of reliable messages may wait in this crate for room in str0m's send buffer. A link whose peer
/// reads so slowly that more than this piles up is closed.
const MAX_RELIABLE_BACKLOG: usize = 4 * 1024 * 1024;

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
    /// The reliable channel, once created.
    ctl: Option<ChannelId>,
    /// The unreliable channel, once created.
    pose: Option<ChannelId>,
    ctl_open: bool,
    pose_open: bool,
    /// True once `Opened` has been reported.
    opened: bool,
    /// Messages that arrived before `Opened` was reported, to report right after it.
    early: Vec<LinkEvent>,
    early_bytes: usize,
    /// Reliable messages waiting for room in str0m's send buffer, oldest first.
    backlog: VecDeque<Vec<u8>>,
    backlog_bytes: usize,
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
            ctl_open: false,
            pose_open: false,
            opened: false,
            early: Vec::new(),
            early_bytes: 0,
            backlog: VecDeque::new(),
            backlog_bytes: 0,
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

    /// Queues a message on the reliable channel. `Ok(false)` means it was not taken.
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

    /// Sends a message on the unreliable channel. `Ok(false)` means it was dropped.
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

    /// Takes everything str0m has to give, and moves waiting reliable messages into str0m as room allows.
    fn settle(&mut self, out: &mut impl Out) -> Result<(), Gone> {
        loop {
            self.drain(out)?;
            if !self.write_next_reliable()? {
                return Ok(());
            }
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
                if self.ctl_open && self.pose_open && !self.opened {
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
                } else {
                    // A channel this crate did not create. The peer may open extra ones; they carry nothing here.
                    return Ok(());
                };
                if self.opened {
                    out.event(event);
                    return Ok(());
                }
                // One channel can deliver before the other has opened. Hold the message so the caller sees
                // `Opened` first.
                if let LinkEvent::Reliable { bytes, .. } | LinkEvent::Datagram { bytes, .. } = &event {
                    self.early_bytes += bytes.len();
                }
                if self.early_bytes > MAX_EARLY_BYTES {
                    return Err(Gone);
                }
                self.early.push(event);
                Ok(())
            }
            // The peer closed one of the two channels: the link is no longer whole.
            Event::ChannelClose(id) if Some(id) == self.ctl || Some(id) == self.pose => Err(Gone),
            // No path to the peer answers any more.
            Event::IceConnectionStateChange(IceConnectionState::Disconnected) => Err(Gone),
            // The peer closed the connection.
            Event::Closed => Err(Gone),
            _ => Ok(()),
        }
    }

    /// Moves the oldest waiting reliable message into str0m if there is room. True if one was moved, in which
    /// case str0m must be drained again before the next.
    fn write_next_reliable(&mut self) -> Result<bool, Gone> {
        let Some(next) = self.backlog.front() else {
            return Ok(false);
        };
        let Some(mut channel) = self.ctl.and_then(|id| self.rtc.channel(id)) else {
            return Ok(false);
        };
        if channel.buffered_amount() + next.len() > RELIABLE_SEND_BUFFER {
            return Ok(false);
        }
        if !channel.write(true, next).map_err(|_| Gone)? {
            return Ok(false);
        }
        self.backlog_bytes -= next.len();
        self.backlog.pop_front();
        Ok(true)
    }
}

/// The reliable, ordered channel.
fn ctl_config() -> ChannelConfig {
    ChannelConfig {
        label: CTL_CHANNEL_LABEL.into(),
        ordered: true,
        reliability: Reliability::Reliable,
        negotiated: Some(CTL_CHANNEL_ID),
        protocol: String::new(),
    }
}

/// The unreliable, unordered channel: each message is sent once and never retransmitted.
fn pose_config() -> ChannelConfig {
    ChannelConfig {
        label: POSE_CHANNEL_LABEL.into(),
        ordered: false,
        reliability: Reliability::MaxRetransmits { retransmits: 0 },
        negotiated: Some(POSE_CHANNEL_ID),
        protocol: String::new(),
    }
}
