//! An opt-in relay path for an introduced peer. Both ends arm one attempt on the same
//! node. Only the usual initiator sends the first message. No incoming frame can create
//! state, extend the deadline, replace keys, or cause a second simultaneous handshake.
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
}

impl Channel {
    fn new(keys: StatelessTransportState) -> Self {
        Self { keys, send: [0; 3], receive: [0; 3] }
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
        let mut attempt =
            Attempt { node, deadline: Some(now.saturating_add(TIMEOUT_MS)), previous: None, state: State::Request };
        if is_initiator(&self.key, &peer) {
            let Some(mut h) = handshake(self.key, peer, route.id, true) else { return false };
            let mut request = [0; 32];
            if h.write_message(&[], &mut request).is_err() {
                return false;
            }
            let Some(tag) = self.send_signal(node, peer, payload(REQUEST, None, &request), now) else { return false };
            attempt.previous = Some(tag);
            attempt.state = State::Reply(Box::new(h));
        }
        self.peers.get_mut(&peer).unwrap().relay = Some(Box::new(attempt));
        true
    }

    pub(super) fn relay_signal(&mut self, node: NodeSlot, peer: PeerKey, signal: &Signal, now: u64) {
        // accept_signal already checked the route, deadline, binding, type and signature.
        let mut attempt = self.peers.get_mut(&peer).unwrap().relay.take().unwrap();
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
        if matches!(attempt.state, State::Open(_)) {
            attempt.deadline = None;
            self.relay_events.push_back(RelayEvent::Opened(peer));
        }
        self.peers.get_mut(&peer).unwrap().relay = Some(attempt);
    }

    /// Seal one message. False means nothing was queued. Never retry a failed
    /// reliable send as a later sequence on the same link.
    pub fn send_relay(&mut self, peer: PeerKey, class: RelayClass, data: &[u8]) -> bool {
        if data.is_empty() || data.len() > class.max_plaintext() {
            return false;
        }
        let Some(a) = self.peers.get_mut(&peer).and_then(|p| p.relay.as_mut()) else { return false };
        let State::Open(channel) = &mut a.state else { return false };
        let Some(frame) = channel.seal(class, data) else {
            self.close_relay(peer);
            return false;
        };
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
                self.relay_events.push_back(RelayEvent::Message(peer, class, data));
                if channel.receive[class as usize] == LIMIT {
                    self.close_relay(peer);
                }
            }
            Some(Received::Gap) => self.close_relay(peer),
            None => {}
        }
    }

    /// Drop keys, counters and any pending handshake for this peer.
    pub fn close_relay(&mut self, peer: PeerKey) {
        if self.peers.get_mut(&peer).and_then(|p| p.relay.take()).is_some() {
            self.relay_events.push_back(RelayEvent::Closed(peer));
        }
    }

    pub(super) fn stop_relay_on(&mut self, node: NodeSlot, peer: PeerKey) {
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
