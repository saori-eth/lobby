//! An opt-in relay path for an introduced peer. Both ends arm one attempt on the same
//! node. Only the usual initiator sends the first message. Keep at most one
//! verified early request per introduced peer while the other side arms its link.
//!
//! Signed Signal payloads are prefix | version | type | previous signature (except
//! Request) | Noise bytes. Echoing the exact Ed25519 signature binds each step to its
//! predecessor, including its counter and both keys. NN authenticates no identities on
//! its own. Only Client::accept_signal may advance this exchange, after verification.

use super::{Client, ClientOutput, NodeSlot, PeerKey, Signal, is_initiator};
use mv_proto::{ClientToNode, NodeId, PROTOCOL_VERSION, RELAY_PREFIX, RELAY_VERSION, RelayClass, RelayFrame};
use snow::{Builder, HandshakeState, StatelessTransportState};

const SUITE: &str = "Noise_NN_25519_ChaChaPoly_SHA256";
const TIMEOUT_MS: u64 = 5000;
const REQUEST: u8 = 1;
const REPLY: u8 = 2;
const FINISH: u8 = 3;
const READY: u8 = 4;
// Each direction has its own key. Class 3 is never used for application data.
const CONFIRM: u64 = 3;
const BLOB_ACK: u8 = 0xfe;
const END: [u8; 1] = [0xff];
const LIMIT: u64 = 1 << 62;

/// Events for the caller that armed a relay. Drain alongside Client::poll_output.
#[derive(Debug, PartialEq)]
pub enum RelayEvent {
    /// Key confirmation succeeded.
    Opened(PeerKey),
    /// The attempt timed out, was refused, lost its route or ended.
    Closed(PeerKey),
    /// One authenticated, ordered message for the corresponding peer channel.
    Message(PeerKey, RelayClass, Vec<u8>),
}

pub(super) struct Attempt {
    node: NodeSlot,
    pub(super) deadline: Option<u64>,
    previous: Option<[u8; 64]>,
    id: Option<[u8; 16]>,
    state: State,
}

enum State {
    Request,
    Reply(Box<HandshakeState>),
    Finish(StatelessTransportState),
    Ready(StatelessTransportState),
    Open(Channel),
}

struct Channel {
    keys: StatelessTransportState,
    send: [u64; 3],
    receive: [u64; 3],
    // Plaintext blob bytes already sealed on this attempt. Acknowledgements
    // are authenticated, ordered and replay checked like all control frames.
    unacked: usize,
    control_ended: bool,
}

impl Channel {
    fn new(keys: StatelessTransportState) -> Self {
        Self { keys, send: [0; 3], receive: [0; 3], unacked: 0, control_ended: false }
    }

    fn seal(&mut self, class: RelayClass, data: &[u8]) -> Option<RelayFrame> {
        let counter = &mut self.send[class as usize];
        let sequence = *counter;
        if sequence >= LIMIT {
            return None;
        }
        // Consume before encryption, even if encryption fails. A Channel cannot be cloned.
        *counter += 1;
        let mut ciphertext = vec![0; data.len() + 16];
        self.keys.write_message(sequence << 2 | class as u64, data, &mut ciphertext).ok()?;
        Some(RelayFrame { class, sequence, ciphertext })
    }

    fn open(&mut self, frame: RelayFrame) -> Option<Received> {
        if !frame.valid() {
            return None;
        }
        let RelayFrame { class, sequence, ciphertext } = frame;
        let next = &mut self.receive[class as usize];
        if sequence < *next {
            return None;
        }
        let mut data = vec![0; ciphertext.len() - 16];
        self.keys.read_message(sequence << 2 | class as u64, &ciphertext, &mut data).ok()?;
        // A genuine gap on an ordered WebSocket cannot heal. Only a verified
        // frame may trigger this, otherwise stale ciphertext could end a new link.
        if class != RelayClass::Pose && sequence != *next {
            return Some(Received::Gap);
        }
        *next = sequence + 1;
        Some(Received::Data(data))
    }
}

enum Received {
    Data(Vec<u8>),
    Gap,
}

fn handshake(first: PeerKey, second: PeerKey, node: NodeId, initiator: bool) -> Option<HandshakeState> {
    let mut prologue = RELAY_PREFIX.to_vec();
    prologue.push(RELAY_VERSION);
    prologue.extend(PROTOCOL_VERSION.to_le_bytes());
    prologue.extend(first.0.0);
    prologue.extend(second.0.0);
    prologue.extend(node.0.0);
    let builder = Builder::new(SUITE.parse().ok()?).prologue(&prologue).ok()?;
    if initiator { builder.build_initiator().ok() } else { builder.build_responder().ok() }
}

fn payload(kind: u8, previous: Option<&Signal>, body: &[u8]) -> Vec<u8> {
    let mut bytes = RELAY_PREFIX.to_vec();
    bytes.extend([RELAY_VERSION, kind]);
    if let Some(signal) = previous {
        bytes.extend(signal.signature.0.0);
    }
    bytes.extend(body);
    bytes
}

impl Attempt {
    pub(super) fn expired(&self, now: u64) -> bool {
        self.deadline.is_some_and(|end| now >= end)
    }

    pub(super) fn expects(&self, node: NodeSlot, signal: &Signal, now: u64) -> bool {
        if self.node != node || self.expired(now) {
            return false;
        }
        let (kind, size) = match self.state {
            State::Request => (REQUEST, 32),
            State::Reply(_) => (REPLY, 48),
            State::Finish(_) => (FINISH, 16),
            State::Ready(_) => (READY, 16),
            State::Open(_) => return false,
        };
        let Some(bytes) =
            signal.payload.strip_prefix(RELAY_PREFIX).and_then(|b| b.strip_prefix(&[RELAY_VERSION, kind]))
        else {
            return false;
        };
        match self.previous {
            Some(tag) => bytes.len() == 64 + size && bytes.starts_with(&tag),
            None => bytes.len() == size,
        }
    }

    // Consume the state so a repeated signal cannot reuse even a confirmation nonce.
    fn advance(&mut self, signal: &Signal, me: PeerKey, peer: PeerKey, node: NodeId) -> Option<Option<Vec<u8>>> {
        let body = &signal.payload[RELAY_PREFIX.len() + 2 + if self.previous.is_some() { 64 } else { 0 }..];
        let (state, answer) = match std::mem::replace(&mut self.state, State::Request) {
            State::Request => {
                let mut h = handshake(peer, me, node, false)?;
                h.read_message(body, &mut []).ok()?;
                let mut reply = [0; 48];
                h.write_message(&[], &mut reply).ok()?;
                (State::Finish(h.into_stateless_transport_mode().ok()?), Some(payload(REPLY, Some(signal), &reply)))
            }
            State::Reply(mut h) => {
                h.read_message(body, &mut []).ok()?;
                let keys = h.into_stateless_transport_mode().ok()?;
                let mut proof = [0; 16];
                keys.write_message(CONFIRM, &[], &mut proof).ok()?;
                (State::Ready(keys), Some(payload(FINISH, Some(signal), &proof)))
            }
            State::Finish(keys) => {
                keys.read_message(CONFIRM, body, &mut []).ok()?;
                let mut proof = [0; 16];
                keys.write_message(CONFIRM, &[], &mut proof).ok()?;
                (State::Open(Channel::new(keys)), Some(payload(READY, Some(signal), &proof)))
            }
            State::Ready(keys) => {
                keys.read_message(CONFIRM, body, &mut []).ok()?;
                (State::Open(Channel::new(keys)), None)
            }
            State::Open(_) => return None,
        };
        self.state = state;
        Some(answer)
    }
}

impl Client {
    /// Nodes that introduced both ends, ordered by public node id, independent of
    /// each client's connection order. An empty list requires another introduction.
    pub fn relay_routes(&self, peer: PeerKey) -> Vec<NodeSlot> {
        let mut routes: Vec<_> = self
            .nodes
            .iter()
            .filter(|(_, n)| n.introductions.contains_key(&peer))
            .map(|(&slot, n)| (n.id, slot))
            .collect();
        routes.sort_unstable();
        routes.into_iter().map(|(_, slot)| slot).collect()
    }

    /// Arm one fresh attempt. Call on both ends, even on the side that waits for
    /// the request. A retry must close the old path or wait for its timeout first.
    pub fn start_relay(&mut self, peer: PeerKey, node: NodeSlot, now: u64) -> bool {
        let Some(route) = self.nodes.get(&node) else { return false };
        if !route.introductions.contains_key(&peer) || self.peers[&peer].relay.is_some() {
            return false;
        }
        let mut attempt = Attempt {
            node,
            deadline: Some(now.saturating_add(TIMEOUT_MS)),
            previous: None,
            id: None,
            state: State::Request,
        };
        if is_initiator(&self.key, &peer) {
            let Some(mut h) = handshake(self.key, peer, route.id, true) else { return false };
            let mut request = [0; 32];
            if h.write_message(&[], &mut request).is_err() {
                return false;
            }
            let Some(tag) = self.send_signal(node, peer, payload(REQUEST, None, &request), now) else { return false };
            attempt.previous = Some(tag);
            attempt.id = Some(tag[..16].try_into().unwrap());
            attempt.state = State::Reply(Box::new(h));
        }
        let entry = self.peers.get_mut(&peer).unwrap();
        entry.relay = Some(Box::new(attempt));
        if let Some((n, request, until)) = entry.relay_request.take()
            && n == node
            && now < until
        {
            self.relay_signal(node, peer, &request, now);
        }
        true
    }

    pub(super) fn relay_signal(&mut self, node: NodeSlot, peer: PeerKey, signal: &Signal, now: u64) {
        // accept_signal already checked the route, deadline, binding, type and signature.
        let mut attempt = self.peers.get_mut(&peer).unwrap().relay.take().unwrap();
        if let Some(mv_proto::RelaySignal::Request(id)) = signal.relay_signal() {
            attempt.id = Some(id);
            attempt.deadline = Some(now.saturating_add(TIMEOUT_MS));
        }
        let Some(answer) = attempt.advance(signal, self.key, peer, self.nodes[&node].id) else {
            self.relay_events.push_back(RelayEvent::Closed(peer));
            return;
        };
        if let Some(bytes) = answer {
            attempt.previous = self.send_signal(node, peer, bytes, now);
            if attempt.previous.is_none() {
                self.relay_events.push_back(RelayEvent::Closed(peer));
                return;
            }
        }
        self.relay_upload.clock = self.relay_upload.clock.max(now);
        if matches!(attempt.state, State::Open(_)) {
            attempt.deadline = None;
            self.relay_events.push_back(RelayEvent::Opened(peer));
        }
        self.peers.get_mut(&peer).unwrap().relay = Some(attempt);
    }

    /// Enqueue at the driver's current time. Blob traffic shares a paced queue.
    pub fn send_relay_at(&mut self, peer: PeerKey, class: RelayClass, data: &[u8], now: u64) -> bool {
        self.relay_upload.clock = self.relay_upload.clock.max(now);
        self.send_relay(peer, class, data)
    }

    /// Seal one message. False means nothing was queued. Never retry a failed
    /// reliable send as a later sequence on the same link.
    pub fn send_relay(&mut self, peer: PeerKey, class: RelayClass, data: &[u8]) -> bool {
        if data.is_empty() || data.len() > class.max_plaintext() {
            return false;
        }
        // END follows every already sealed packet. The caller moves the still
        // unsealed tail to direct before sending this boundary.
        if class == RelayClass::Blob && data != END {
            if !self.peers.get(&peer).and_then(|p| p.relay.as_ref()).is_some_and(|r| matches!(r.state, State::Open(_)))
            {
                return false;
            }
            if self.relay_queued(peer) + data.len() > 256 * 1024 || !self.relay_upload.push(peer, data) {
                return false;
            }
            self.service_relay_upload(self.relay_upload.clock);
            return true;
        }
        self.send_frame(peer, class, data)
    }

    fn send_frame(&mut self, peer: PeerKey, class: RelayClass, data: &[u8]) -> bool {
        let Some(a) = self.peers.get_mut(&peer).and_then(|p| p.relay.as_mut()) else { return false };
        let State::Open(channel) = &mut a.state else { return false };
        let Some(frame) = channel.seal(class, data) else {
            self.close_relay(peer);
            return false;
        };
        if class == RelayClass::Blob && data != END {
            channel.unacked += data.len();
        } else if class == RelayClass::Control && data == END {
            channel.control_ended = true;
        }
        let exhausted = channel.send[class as usize] == LIMIT;
        self.outputs
            .push_back(ClientOutput::SendNode { node: a.node, message: ClientToNode::Relay { to: peer, frame } });
        if exhausted {
            self.close_relay(peer);
        }
        true
    }

    pub(super) fn receive_relay(&mut self, node: NodeSlot, peer: PeerKey, frame: RelayFrame, now: u64) {
        let Some(a) = self.peers.get_mut(&peer).and_then(|p| p.relay.as_mut()) else { return };
        if a.node != node || a.expired(now) {
            return;
        }
        let State::Open(channel) = &mut a.state else { return };
        let class = frame.class;
        match channel.open(frame) {
            Some(Received::Data(data)) => {
                let exhausted = channel.receive[class as usize] == LIMIT;
                if class == RelayClass::Control && data.len() == 5 && data[0] == BLOB_ACK {
                    let count = u32::from_be_bytes(data[1..].try_into().unwrap()) as usize;
                    if count == 0 || count > channel.unacked {
                        return self.close_relay(peer);
                    }
                    channel.unacked -= count;
                } else {
                    // After END the direct handoff acknowledges both entire
                    // streams. Nothing can follow END on relay control.
                    if class == RelayClass::Blob && data != END && !channel.control_ended {
                        let mut ack = [BLOB_ACK; 5];
                        ack[1..].copy_from_slice(&(data.len() as u32).to_be_bytes());
                        if !self.send_frame(peer, RelayClass::Control, &ack) {
                            return self.close_relay(peer);
                        }
                    }
                    self.relay_events.push_back(RelayEvent::Message(peer, class, data));
                }
                if exhausted {
                    self.close_relay(peer);
                }
            }
            Some(Received::Gap) => self.close_relay(peer),
            None => {}
        }
    }

    /// Drop keys, counters and any pending handshake for this peer.
    pub fn close_relay(&mut self, peer: PeerKey) {
        if let Some(attempt) = self.peers.get_mut(&peer).and_then(|p| p.relay.take()) {
            if let Some(id) = attempt.id
                && self.nodes.get(&attempt.node).is_some_and(|n| n.introductions.contains_key(&peer))
            {
                let _ = self.send_signal(attempt.node, peer, payload(5, None, &id), self.relay_upload.clock);
            }
            self.relay_upload.drop_peer(peer);
            self.relay_events.push_back(RelayEvent::Closed(peer));
        }
    }

    pub(super) fn stop_relay_on(&mut self, node: NodeSlot, peer: PeerKey) {
        if let Some(p) = self.peers.get_mut(&peer)
            && p.relay_request.as_ref().is_some_and(|(slot, _, _)| *slot == node)
        {
            p.relay_request = None;
        }
        if self.peers.get(&peer).and_then(|p| p.relay.as_ref()).is_some_and(|a| a.node == node) {
            self.close_relay(peer);
        }
    }

    /// Read the next relay event, in order.
    pub fn poll_relay(&mut self) -> Option<RelayEvent> {
        self.relay_events.pop_front()
    }
}

#[cfg(test)]
pub(crate) fn set_last_nonce(client: &mut Client, peer: PeerKey) {
    let a = client.peers.get_mut(&peer).unwrap().relay.as_mut().unwrap();
    let State::Open(channel) = &mut a.state else { panic!() };
    channel.send[RelayClass::Pose as usize] = LIMIT - 1;
}

// A shared virtual send clock paces block traffic below the node's 256 KiB/s
// allowance. Bound pending plaintext and round-robin the active peers.
#[derive(Default)]
pub(super) struct Upload {
    clock: u64,
    next: u64,
    pending: std::collections::BTreeMap<PeerKey, std::collections::VecDeque<Vec<u8>>>,
    order: std::collections::VecDeque<PeerKey>,
}
impl Upload {
    pub(super) fn deadline(&self) -> Option<u64> {
        (!self.order.is_empty()).then_some(self.next)
    }
    fn bytes(&self, peer: PeerKey) -> usize {
        self.pending.get(&peer).map_or(0, |q| q.iter().map(Vec::len).sum())
    }
    fn push(&mut self, peer: PeerKey, data: &[u8]) -> bool {
        if self.pending.get(&peer).is_some_and(|q| q.len() >= 256) {
            return false;
        }
        self.pending
            .entry(peer)
            .or_insert_with(|| {
                self.order.push_back(peer);
                Default::default()
            })
            .push_back(data.to_vec());
        true
    }
    fn drop_peer(&mut self, peer: PeerKey) {
        if self.pending.remove(&peer).is_some() {
            self.order.retain(|p| *p != peer);
        }
    }
}
impl Client {
    /// A responder can follow a verified request on a different node from
    /// the one it originally armed. Charge the socket actually in use.
    pub fn relay_node(&self, peer: PeerKey) -> Option<NodeSlot> {
        Some(self.peers.get(&peer)?.relay.as_ref()?.node)
    }

    /// Once the initiator sends its confirmation, the responder may already
    /// be delivering data. Wait for the outcome before choosing direct.
    pub fn relay_committing(&self, peer: PeerKey) -> bool {
        self.peers
            .get(&peer)
            .and_then(|p| p.relay.as_ref())
            .is_some_and(|a| matches!(a.state, State::Ready(_) | State::Open(_)))
    }

    /// Take only plaintext that never received a sequence number, in send order.
    pub fn take_relay_upload(&mut self, peer: PeerKey) -> Vec<Vec<u8>> {
        let upload = &mut self.relay_upload;
        upload.order.retain(|p| *p != peer);
        upload.pending.remove(&peer).map(Vec::from).unwrap_or_default()
    }

    /// Bytes waiting for the upload clock or a remote acknowledgement.
    pub fn relay_queued(&self, peer: PeerKey) -> usize {
        let Some(attempt) = self.peers.get(&peer).and_then(|p| p.relay.as_ref()) else { return 0 };
        let State::Open(channel) = &attempt.state else { return 0 };
        self.relay_upload.bytes(peer) + channel.unacked
    }

    pub(super) fn service_relay_upload(&mut self, now: u64) {
        let upload = &mut self.relay_upload;
        upload.clock = upload.clock.max(now);
        if upload.next > upload.clock {
            return;
        }
        let Some(peer) = upload.order.pop_front() else { return };
        let queue = upload.pending.get_mut(&peer).unwrap();
        let bytes = queue.pop_front().unwrap();
        if queue.is_empty() {
            upload.pending.remove(&peer);
        } else {
            upload.order.push_back(peer);
        }
        upload.next = upload.clock.saturating_add(((bytes.len() as u64 + 144) * 1000).div_ceil(192 * 1024));
        self.send_frame(peer, RelayClass::Blob, &bytes);
    }

    pub(super) fn relay_busy(&mut self, node: NodeSlot, peer: PeerKey, id: [u8; 16]) {
        if let Some(p) = self.peers.get_mut(&peer)
            && p.relay.as_ref().is_some_and(|a| a.node == node && a.id == Some(id))
        {
            p.relay = None;
            self.relay_upload.drop_peer(peer);
            self.relay_events.push_back(RelayEvent::Closed(peer));
        }
    }

    pub(super) fn accept_relay_signal(&mut self, node: NodeSlot, peer: PeerKey, signal: Signal, now: u64) {
        use mv_proto::RelaySignal;
        let Some(kind) = signal.relay_signal() else { return };
        let p = self.peers.get_mut(&peer).unwrap();
        if !self.nodes[&node].introductions.contains_key(&peer) || p.relay_accepted.is_some_and(|n| signal.counter <= n)
        {
            return;
        }
        let request = matches!(kind, RelaySignal::Request(_)) && is_initiator(&peer, &self.key);
        if !request
            && !matches!(kind, RelaySignal::Close(_))
            && !p.relay.as_ref().is_some_and(|r| r.expects(node, &signal, now))
        {
            return;
        }
        if signal.verify(&peer, &self.key).is_err() {
            return;
        }
        p.relay_accepted = Some(signal.counter);
        if let RelaySignal::Close(id) = kind {
            if p.relay_request.as_ref().is_some_and(|(n, s, _)| *n == node && s.signature.0.0[..16] == id) {
                p.relay_request = None;
            }
            self.relay_busy(node, peer, id);
            return;
        }
        if request {
            if let Some(a) = &p.relay
                && !matches!(a.state, State::Request)
            {
                let open = matches!(a.state, State::Open(_));
                p.relay = None;
                self.relay_upload.drop_peer(peer);
                if open {
                    self.relay_events.push_back(RelayEvent::Closed(peer));
                } else {
                    p.relay = Some(Box::new(Attempt {
                        node,
                        deadline: Some(now.saturating_add(TIMEOUT_MS)),
                        id: None,
                        previous: None,
                        state: State::Request,
                    }));
                }
            }
            if let Some(a) = &mut p.relay {
                a.node = node;
            } else {
                p.relay_request = Some((node, signal, now.saturating_add(TIMEOUT_MS)));
                return;
            }
        }
        self.relay_signal(node, peer, &signal, now);
    }

    /// A verified request can arrive before the local direct attempt ends.
    pub fn requested_relay(&self, peer: PeerKey) -> Option<NodeSlot> {
        self.peers.get(&peer)?.relay_request.as_ref().map(|r| r.0)
    }
}
