//! The client state machine compiled for the browser.
//!
//! This is `mv-client-core` behind a JavaScript-shaped surface and nothing more. The page does the
//! I/O the state machine cannot: it holds the WebSocket to each node and the WebRTC connection to
//! each peer, feeds what arrives into a [`WebClient`], and carries out each [`Output`] it polls.
//! Messages cross as encoded bytes, so the page never needs to know the wire format.
//!
//! Peers are named by their key as 64 lowercase hex digits, which JavaScript can use as a map key.
//! Every time is Unix milliseconds, as `Date.now()` gives it.
//!
//! # A pose as numbers
//!
//! A pose crosses as 29 floats ([`POSE_FLOATS`]):
//!
//! | Index | Meaning |
//! |---|---|
//! | 0..3 | position on the ground |
//! | 3..6 | velocity, metres per second |
//! | 6..9, 9..13 | head position, head rotation `[x, y, z, w]` |
//! | 13 | 1 if the left hand is tracked, else 0 |
//! | 14..17, 17..21 | left hand position and rotation |
//! | 21 | 1 if the right hand is tracked, else 0 |
//! | 22..25, 25..29 | right hand position and rotation |

use mv_client_core::{Client, ClientConfig, ClientEvent, ClientOutput, NodeLostReason, NodeSlot};
use mv_proto::mv_identity::{Bytes32, DevicePublicKey, RootKey};
use mv_proto::{ClientToNode, Message, NodeId, NodeToClient, PeerDatagram, PeerKey, PeerReliable, Pose, Transform};
use wasm_bindgen::prelude::*;

/// How many floats a pose crosses as. See the crate docs for the layout.
pub const POSE_FLOATS: usize = 29;

/// How long the device certificate made at start-up is valid: one day.
const CERT_LIFETIME_MS: u64 = 24 * 60 * 60 * 1000;

/// One thing the page must do or may want to know. `kind` says which; the other fields are set
/// only where that kind uses them.
///
/// | `kind` | Fields | The page should |
/// |---|---|---|
/// | `send-node` | `node`, `bytes` | send the bytes as one binary frame to that node |
/// | `disconnect-node` | `node` | close the WebSocket to that node |
/// | `open-link` | `peer`, `initiator` | start a WebRTC connection; the initiator makes the offer |
/// | `close-link` | `peer` | close that connection, even if it is still opening |
/// | `signal` | `peer`, `bytes` | give the bytes (a signalling payload) to that connection |
/// | `send-reliable` | `peer`, `bytes` | send the bytes on the `ctl` channel |
/// | `send-datagram` | `peer`, `bytes` | send the bytes on the `pose` channel |
/// | `node-ready` | `node` | know it is signed in |
/// | `node-lost` | `node`, `text` | know that node connection ended, and why |
/// | `peer-joined` | `peer`, `text` | show the peer; `text` is its identity in hex |
/// | `peer-pose` | `peer`, `pose`, `time`, `interval` | move the peer |
/// | `peer-left` | `peer` | remove the peer |
#[wasm_bindgen]
pub struct Output {
    kind: &'static str,
    node: u16,
    peer: String,
    bytes: Vec<u8>,
    initiator: bool,
    text: String,
    pose: Option<Pose>,
    time: f64,
    interval: u16,
}

#[wasm_bindgen]
impl Output {
    /// Which output this is. See the table on [`Output`].
    #[wasm_bindgen(getter)]
    pub fn kind(&self) -> String {
        self.kind.into()
    }

    /// Which node connection, for the kinds about a node.
    #[wasm_bindgen(getter)]
    pub fn node(&self) -> u16 {
        self.node
    }

    /// The peer's key in hex, for the kinds about a peer.
    #[wasm_bindgen(getter)]
    pub fn peer(&self) -> String {
        self.peer.clone()
    }

    /// The bytes to send or hand over.
    #[wasm_bindgen(getter)]
    pub fn bytes(&self) -> js_sys::Uint8Array {
        js_sys::Uint8Array::from(self.bytes.as_slice())
    }

    /// Whether this side makes the offer, for `open-link`.
    #[wasm_bindgen(getter)]
    pub fn initiator(&self) -> bool {
        self.initiator
    }

    /// The reason or identity, for the kinds that carry one.
    #[wasm_bindgen(getter)]
    pub fn text(&self) -> String {
        self.text.clone()
    }

    /// The pose as [`POSE_FLOATS`] numbers, for `peer-pose`.
    #[wasm_bindgen(getter)]
    pub fn pose(&self) -> Option<js_sys::Float32Array> {
        self.pose.as_ref().map(|pose| js_sys::Float32Array::from(pose_to_floats(pose).as_slice()))
    }

    /// The peer's clock when it was in that pose, in milliseconds, for `peer-pose`. Only differences
    /// between one peer's times mean anything.
    #[wasm_bindgen(getter)]
    pub fn time(&self) -> f64 {
        self.time
    }

    /// The interval the peer is sending its poses at, in milliseconds, for `peer-pose`.
    #[wasm_bindgen(getter)]
    pub fn interval(&self) -> u16 {
        self.interval
    }
}

impl Output {
    fn new(kind: &'static str) -> Self {
        Self {
            kind,
            node: 0,
            peer: String::new(),
            bytes: Vec::new(),
            initiator: false,
            text: String::new(),
            pose: None,
            time: 0.0,
            interval: 0,
        }
    }

    fn for_node(kind: &'static str, node: NodeSlot) -> Self {
        Self { node: node.0, ..Self::new(kind) }
    }

    fn for_peer(kind: &'static str, peer: &PeerKey) -> Self {
        Self { peer: hex(&peer.0.0), ..Self::new(kind) }
    }
}

/// A client in a browser tab. See the crate docs for how the page drives it.
#[wasm_bindgen]
pub struct WebClient {
    client: Client,
}

#[wasm_bindgen]
impl WebClient {
    /// Makes a client for the identity `root_seed` names, on a device key made from `device_seed`.
    /// Both are 32 secret random bytes. The same root seed is always the same person; each tab
    /// should use its own device seed.
    #[wasm_bindgen(constructor)]
    pub fn new(root_seed: &[u8], device_seed: &[u8], now_ms: f64) -> Result<WebClient, JsError> {
        let root_seed: [u8; 32] = root_seed.try_into().map_err(|_| JsError::new("the root seed must be 32 bytes"))?;
        let device_seed: [u8; 32] =
            device_seed.try_into().map_err(|_| JsError::new("the device seed must be 32 bytes"))?;
        let identity = RootKey::from_seed(&root_seed).device(&device_seed, time(now_ms) + CERT_LIFETIME_MS);
        Ok(Self { client: Client::new(ClientConfig::default(), identity) })
    }

    /// This device's key in hex: its name as a peer.
    #[wasm_bindgen(getter)]
    pub fn key(&self) -> String {
        hex(&self.client.key().0.0)
    }

    /// The identity this device acts for, in hex.
    #[wasm_bindgen(getter)]
    pub fn id(&self) -> String {
        hex(self.client.id().as_bytes())
    }

    /// The WebSocket to node `node` opened. `node_id` is the id that node is known by, in hex.
    pub fn node_connected(&mut self, node: u16, node_id: &str, now_ms: f64) -> Result<(), JsError> {
        let id = unhex(node_id).ok_or_else(|| JsError::new("a node id is 64 hex digits"))?;
        self.client.node_connected(NodeSlot(node), NodeId(Bytes32(id)), time(now_ms));
        Ok(())
    }

    /// A binary frame arrived from node `node`.
    pub fn node_frame(&mut self, node: u16, bytes: &[u8], now_ms: f64) {
        match NodeToClient::decode(bytes) {
            Ok(message) => self.client.node_received(NodeSlot(node), message, time(now_ms)),
            Err(_) => self.client.node_protocol_error(NodeSlot(node), time(now_ms)),
        }
    }

    /// The WebSocket to node `node` closed.
    pub fn node_disconnected(&mut self, node: u16, now_ms: f64) {
        self.client.node_disconnected(NodeSlot(node), time(now_ms));
    }

    /// The WebRTC connection to `peer` produced a signalling payload that must reach it.
    pub fn link_signal(&mut self, peer: &str, payload: &[u8], now_ms: f64) {
        if let Some(peer) = peer_key(peer) {
            self.client.link_signal(peer, payload.to_vec(), time(now_ms));
        }
    }

    /// Both channels to `peer` are open.
    pub fn link_opened(&mut self, peer: &str, now_ms: f64) {
        if let Some(peer) = peer_key(peer) {
            self.client.link_opened(peer, time(now_ms));
        }
    }

    /// Bytes arrived from `peer` on the `ctl` channel.
    pub fn link_reliable(&mut self, peer: &str, bytes: &[u8], now_ms: f64) {
        let Some(peer) = peer_key(peer) else { return };
        match PeerReliable::decode(bytes) {
            Ok(message) => self.client.link_reliable(peer, message, time(now_ms)),
            Err(_) => self.client.link_protocol_error(peer, time(now_ms)),
        }
    }

    /// Bytes arrived from `peer` on the `pose` channel.
    pub fn link_datagram(&mut self, peer: &str, bytes: &[u8], now_ms: f64) {
        let Some(peer) = peer_key(peer) else { return };
        match PeerDatagram::decode(bytes) {
            Ok(message) => self.client.link_datagram(peer, message, time(now_ms)),
            Err(_) => self.client.link_protocol_error(peer, time(now_ms)),
        }
    }

    /// The WebRTC connection to `peer` closed or failed.
    pub fn link_closed(&mut self, peer: &str, now_ms: f64) {
        if let Some(peer) = peer_key(peer) {
            self.client.link_closed(peer, time(now_ms));
        }
    }

    /// The local avatar's latest pose, as [`POSE_FLOATS`] numbers.
    pub fn set_pose(&mut self, pose: &[f32], now_ms: f64) -> Result<(), JsError> {
        let pose = pose_from_floats(pose).ok_or_else(|| JsError::new("a pose is 29 finite numbers"))?;
        self.client.set_pose(pose, time(now_ms));
        Ok(())
    }

    /// Says goodbye to every node and closes every link. Poll the outputs afterwards.
    pub fn leave(&mut self, now_ms: f64) {
        self.client.leave(time(now_ms));
    }

    /// Runs everything that is due.
    pub fn tick(&mut self, now_ms: f64) {
        self.client.tick(time(now_ms));
    }

    /// When `tick` next has work to do, if ever.
    pub fn next_deadline(&self) -> Option<f64> {
        self.client.next_deadline_ms().map(|ms| ms as f64)
    }

    /// The next thing for the page to do, or nothing.
    pub fn poll(&mut self) -> Option<Output> {
        Some(match self.client.poll_output()? {
            ClientOutput::SendNode { node, message } => {
                Output { bytes: message.encode(), ..Output::for_node("send-node", node) }
            }
            ClientOutput::DisconnectNode { node } => Output::for_node("disconnect-node", node),
            ClientOutput::OpenLink { peer, initiator } => Output { initiator, ..Output::for_peer("open-link", &peer) },
            ClientOutput::CloseLink { peer } => Output::for_peer("close-link", &peer),
            ClientOutput::Signal { peer, payload } => Output { bytes: payload, ..Output::for_peer("signal", &peer) },
            ClientOutput::SendReliable { peer, message } => {
                Output { bytes: message.encode(), ..Output::for_peer("send-reliable", &peer) }
            }
            ClientOutput::SendDatagram { peer, message } => {
                Output { bytes: message.encode(), ..Output::for_peer("send-datagram", &peer) }
            }
            ClientOutput::Event(ClientEvent::NodeReady { node }) => Output::for_node("node-ready", node),
            ClientOutput::Event(ClientEvent::NodeLost { node, reason }) => {
                Output { text: lost_reason(reason), ..Output::for_node("node-lost", node) }
            }
            ClientOutput::Event(ClientEvent::PeerJoined { peer, identity }) => {
                Output { text: hex(identity.as_bytes()), ..Output::for_peer("peer-joined", &peer) }
            }
            ClientOutput::Event(ClientEvent::PeerPose { peer, pose, time_ms, interval_ms }) => Output {
                pose: Some(pose),
                time: time_ms as f64,
                interval: interval_ms,
                ..Output::for_peer("peer-pose", &peer)
            },
            ClientOutput::Event(ClientEvent::PeerLeft { peer }) => Output::for_peer("peer-left", &peer),
        })
    }
}

/// Keeps a node's message types named in one place for readers of this file.
#[allow(dead_code)]
type Wire = (ClientToNode, NodeToClient);

fn time(now_ms: f64) -> u64 {
    if now_ms.is_finite() && now_ms > 0.0 { now_ms as u64 } else { 0 }
}

fn lost_reason(reason: NodeLostReason) -> String {
    match reason {
        NodeLostReason::Disconnected => "disconnected".into(),
        NodeLostReason::Rejected(reason) => format!("rejected: {reason:?}"),
        NodeLostReason::Bye(reason) => format!("bye: {reason:?}"),
        NodeLostReason::ProtocolError => "protocol error".into(),
    }
}

fn hex(bytes: &[u8]) -> String {
    use core::fmt::Write;
    bytes.iter().fold(String::with_capacity(bytes.len() * 2), |mut text, byte| {
        let _ = write!(text, "{byte:02x}");
        text
    })
}

fn unhex(text: &str) -> Option<[u8; 32]> {
    if text.len() != 64 || !text.is_ascii() {
        return None;
    }
    let mut bytes = [0u8; 32];
    for (index, byte) in bytes.iter_mut().enumerate() {
        *byte = u8::from_str_radix(&text[index * 2..index * 2 + 2], 16).ok()?;
    }
    Some(bytes)
}

fn peer_key(text: &str) -> Option<PeerKey> {
    unhex(text).map(|bytes| DevicePublicKey(Bytes32(bytes)))
}

fn pose_to_floats(pose: &Pose) -> [f32; POSE_FLOATS] {
    let mut floats = [0.0; POSE_FLOATS];
    floats[0..3].copy_from_slice(&pose.position);
    floats[3..6].copy_from_slice(&pose.velocity);
    floats[6..9].copy_from_slice(&pose.head.position);
    floats[9..13].copy_from_slice(&pose.head.rotation);
    for (start, hand) in [(13, &pose.left_hand), (21, &pose.right_hand)] {
        if let Some(hand) = hand {
            floats[start] = 1.0;
            floats[start + 1..start + 4].copy_from_slice(&hand.position);
            floats[start + 4..start + 8].copy_from_slice(&hand.rotation);
        }
    }
    floats
}

fn pose_from_floats(floats: &[f32]) -> Option<Pose> {
    if floats.len() != POSE_FLOATS || floats.iter().any(|value| !value.is_finite()) {
        return None;
    }
    let vec3 = |at: usize| [floats[at], floats[at + 1], floats[at + 2]];
    let transform = |at: usize| Transform {
        position: vec3(at),
        rotation: [floats[at + 3], floats[at + 4], floats[at + 5], floats[at + 6]],
    };
    let hand = |at: usize| (floats[at] != 0.0).then(|| transform(at + 1));
    Some(Pose { position: vec3(0), velocity: vec3(3), head: transform(6), left_hand: hand(13), right_hand: hand(21) })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_pose_survives_the_trip_through_numbers() {
        let pose = Pose {
            position: [1.0, 0.0, -2.0],
            velocity: [0.5, 0.0, 0.25],
            head: Transform { position: [1.0, 1.7, -2.0], rotation: [0.0, 0.6, 0.0, 0.8] },
            left_hand: None,
            right_hand: Some(Transform { position: [1.2, 1.1, -2.1], rotation: [0.1, 0.2, 0.3, 0.9] }),
        };
        assert_eq!(pose_from_floats(&pose_to_floats(&pose)), Some(pose));
    }

    #[test]
    fn a_pose_of_the_wrong_length_or_with_a_bad_number_is_refused() {
        assert_eq!(pose_from_floats(&[0.0; 28]), None);
        let mut floats = [0.0; POSE_FLOATS];
        floats[4] = f32::NAN;
        assert_eq!(pose_from_floats(&floats), None);
    }

    #[test]
    fn hex_survives_the_trip_and_bad_hex_is_refused() {
        let bytes: [u8; 32] = core::array::from_fn(|index| index as u8 * 7);
        assert_eq!(unhex(&hex(&bytes)), Some(bytes));
        assert_eq!(unhex("abc"), None);
        assert_eq!(unhex(&"zz".repeat(32)), None);
    }
}
