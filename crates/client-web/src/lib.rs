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
//! # The world's list of nodes
//!
//! The page says which nodes make up the world with [`WebClient::set_world`]. The client needs the
//! list to know whose word about a bubble counts: with it, a bubble listed by a node that does not
//! arbitrate the cell of its box is dropped, so one bad node cannot redraw the world's bubbles or
//! draw every visit to itself (see *Whose word about a bubble counts* in the `mv-client-core` docs).
//! With no list set the client cannot tell, and takes every bubble a node lists. A page that is
//! given the nodes to connect to takes them to be the whole list, as `apps/bot` does.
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

use mv_client_core::{Client, ClientConfig, ClientEvent, ClientOutput, NodeLostReason, NodeSlot, VisitStatus};
use mv_proto::mv_identity::{Bytes32, DevicePublicKey, RootKey};
use mv_proto::{
    Bubble, Message, NodeId, NodeToClient, PeerDatagram, PeerKey, PeerReliable, Pose, Transform, VisitRefusal,
};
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
/// | `bubble-seen` | `peer`, `text`, `bounds` | show the bubble `peer` hosts, new or changed; `text` is its owner's identity in hex |
/// | `bubble-gone` | `peer` | remove the bubble `peer` hosted |
/// | `visit-started` | `peer` | know it is a visitor of the bubble `peer` hosts |
/// | `visit-refused` | `peer`, `text` | know the bubble `peer` hosts did not admit it; `text` is why: `full`, `too-many` or `no-bubble` |
/// | `visit-over` | `peer` | know it is no longer a visitor of the bubble `peer` hosts, or has given up a visit that was refused |
///
/// The client asks to visit the bubbles its avatar is near by itself (see *Visiting* in the
/// `mv-client-core` docs), so the page is only told how each visit goes. `visit-refused` is
/// repeated only when the reason changes or a `visit-over` came in between, and `visit-over` comes
/// only after a `visit-started` or a `visit-refused` for the same bubble. After `visit-over` the
/// client may ask again by itself while the avatar stays near. These three say what changed;
/// [`WebClient::visits`] says where every visit stands, also one that is asked for or waits to be,
/// which no output tells of.
///
/// A client that hosts a bubble is also told how its claim goes and who its visitors are. This one
/// offers no way to claim (in v1 the browser is a visitor), so the client never has such an event
/// to report and there is no `kind` for one.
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
    bubble: Option<Bubble>,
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

    /// The reason or identity, for the kinds that carry one. See the table on [`Output`].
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

    /// The bubble's box and visitor cap, for `bubble-seen`, as six whole numbers: the lowest
    /// corner's x and z, the size along x and along z, the height, and the most visitors. All but
    /// the last are metres. See `mv_proto::BubbleBounds`.
    #[wasm_bindgen(getter)]
    pub fn bounds(&self) -> Option<js_sys::Int32Array> {
        let bubble = self.bubble.as_ref()?;
        let bounds = bubble.bounds;
        let numbers = [
            bounds.min[0],
            bounds.min[1],
            i32::from(bounds.size[0]),
            i32::from(bounds.size[1]),
            i32::from(bounds.height),
            i32::from(bubble.max_visitors),
        ];
        Some(js_sys::Int32Array::from(numbers.as_slice()))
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
            bubble: None,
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

    /// The world's list of nodes, each by its id in hex: the one list everybody in the world
    /// shares. An empty list means it is not known.
    ///
    /// With a list set, a bubble listed by a node that does not arbitrate the cell of its box is
    /// dropped; with none, every bubble a node lists is taken (see the crate docs, and
    /// `Client::set_world` in `mv-client-core`). This applies at once to what the nodes have
    /// listed already, so poll the outputs afterwards.
    pub fn set_world(&mut self, node_ids: Vec<String>) -> Result<(), JsError> {
        let nodes = node_ids_from_hex(&node_ids).ok_or_else(|| JsError::new("a node id is 64 hex digits"))?;
        self.client.set_world(nodes);
        Ok(())
    }

    /// Every bubble the client visits, is asking to visit or waits to ask for, as pairs of
    /// strings: the key in hex of the peer that hosts the bubble, then where the visit stands.
    ///
    /// | Stands | Meaning |
    /// |---|---|
    /// | `asking` | the client has asked and the node has not answered yet |
    /// | `visiting` | the client is a visitor |
    /// | `full`, `too-many`, `no-bubble` | the node refused, for the reason the `text` of `visit-refused` gives the same way; the client asks again by itself |
    /// | `waiting` | nothing is asked now and the client asks again by itself: the node ended the visit, or the client asked this host too recently |
    ///
    /// See `VisitStatus` in `mv-client-core`.
    pub fn visits(&self) -> Vec<String> {
        let visits = self.client.visits();
        visits.iter().flat_map(|visit| [hex(&visit.host.0.0), visit_status(visit.status).into()]).collect()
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
        loop {
            if let Some(output) = output(self.client.poll_output()?) {
                return Some(output);
            }
        }
    }
}

/// One output of the client as the page takes it, or nothing for one the page has no use for.
fn output(output: ClientOutput) -> Option<Output> {
    Some(match output {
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
        ClientOutput::Event(ClientEvent::BubbleSeen { bubble }) => Output {
            text: hex(bubble.owner.as_bytes()),
            bubble: Some(bubble),
            ..Output::for_peer("bubble-seen", &bubble.host)
        },
        ClientOutput::Event(ClientEvent::BubbleGone { host }) => Output::for_peer("bubble-gone", &host),
        ClientOutput::Event(ClientEvent::VisitStarted { host }) => Output::for_peer("visit-started", &host),
        ClientOutput::Event(ClientEvent::VisitRefused { host, reason }) => {
            Output { text: visit_refusal(reason).into(), ..Output::for_peer("visit-refused", &host) }
        }
        ClientOutput::Event(ClientEvent::VisitOver { host }) => Output::for_peer("visit-over", &host),
        // Only a client that claims is told of a bubble of its own and of visitors to it, and
        // this one offers no way to claim (see the table on `Output`). The client never produces
        // these, so nothing is made of them.
        ClientOutput::Event(
            ClientEvent::BubbleLive { .. }
            | ClientEvent::BubbleRefused { .. }
            | ClientEvent::BubbleSuspended
            | ClientEvent::VisitorJoined { .. }
            | ClientEvent::VisitorLeft { .. },
        ) => return None,
    })
}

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

/// Why a visit was refused, as the `text` of `visit-refused`.
fn visit_refusal(reason: VisitRefusal) -> &'static str {
    match reason {
        VisitRefusal::Full => "full",
        VisitRefusal::TooMany => "too-many",
        VisitRefusal::NoBubble => "no-bubble",
    }
}

/// Where a visit stands, as [`WebClient::visits`] spells it. A refused visit is spelt as its
/// reason, which no other state shares a name with.
fn visit_status(status: VisitStatus) -> &'static str {
    match status {
        VisitStatus::Asking => "asking",
        VisitStatus::Visiting => "visiting",
        VisitStatus::Refused(reason) => visit_refusal(reason),
        VisitStatus::Waiting => "waiting",
    }
}

/// The nodes these ids in hex name, or nothing if any of them is not an id.
fn node_ids_from_hex(ids: &[String]) -> Option<Vec<NodeId>> {
    ids.iter().map(|id| unhex(id).map(|bytes| NodeId(Bytes32(bytes)))).collect()
}

fn hex(bytes: &[u8]) -> String {
    use core::fmt::Write;
    bytes.iter().fold(String::with_capacity(bytes.len() * 2), |mut text, byte| {
        let _ = write!(text, "{byte:02x}");
        text
    })
}

/// The 32 bytes that 64 hex digits spell. Digits only: `u8::from_str_radix` alone would also take
/// a sign.
fn unhex(text: &str) -> Option<[u8; 32]> {
    if text.len() != 64 || !text.bytes().all(|byte| byte.is_ascii_hexdigit()) {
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
    use mv_proto::{BubbleBounds, CELL_SIZE_M, SessionParams, cell_owner};

    use super::*;

    /// A plausible `Date.now()`.
    const T: f64 = 1_700_000_000_000.0;
    /// `visit_retry_ms` of `ClientConfig::default()`, which is what a `WebClient` runs with.
    const RETRY: f64 = 5_000.0;

    fn node_id(n: u8) -> NodeId {
        NodeId(Bytes32([n; 32]))
    }

    fn node_hex(n: u8) -> String {
        hex(&node_id(n).0.0)
    }

    /// A client that has not been told the world's list of nodes.
    fn web_client() -> WebClient {
        WebClient::new(&[1; 32], &[2; 32], T).expect("both seeds are 32 bytes")
    }

    /// Signs the client in to node `n` on slot 0 and throws away the outputs.
    fn sign_in(client: &mut WebClient, n: u8) {
        client.node_connected(0, &node_hex(n), T).expect("the id is hex");
        frame(client, NodeToClient::Challenge { node: node_id(n), nonce: Bytes32([0x5a; 32]) }, T);
        let params =
            SessionParams { announce_min_interval_ms: 100, announce_max_interval_ms: 1000, session_ttl_ms: 3000 };
        frame(client, NodeToClient::Welcome(params), T);
        kinds(client);
    }

    /// Delivers one message from the node on slot 0, as the bytes the page would be handed.
    fn frame(client: &mut WebClient, message: NodeToClient, now: f64) {
        client.node_frame(0, &message.encode(), now);
    }

    /// Everything the client has for the page: each output's kind, peer and text.
    fn kinds(client: &mut WebClient) -> Vec<(&'static str, String, String)> {
        std::iter::from_fn(|| client.poll()).map(|output| (output.kind, output.peer, output.text)).collect()
    }

    /// The same without the messages to send, which the tests here do not read.
    fn events(client: &mut WebClient) -> Vec<(&'static str, String, String)> {
        kinds(client).into_iter().filter(|(kind, ..)| *kind != "send-node").collect()
    }

    /// A bubble of four metres each way, hosted by device `n`, with its lowest corner at `min`.
    fn bubble(n: u8, min: [i32; 2]) -> Bubble {
        let host = RootKey::from_seed(&[n; 32]).device(&[n; 32], u64::MAX);
        let bounds = BubbleBounds { min, size: [4, 4], height: 3 };
        Bubble { host: host.key.public(), owner: host.id(), bounds, max_visitors: 2 }
    }

    fn listed(client: &mut WebClient, bubbles: &[Bubble]) {
        frame(client, NodeToClient::Bubbles { updates: bubbles.to_vec(), gone: vec![] }, T);
    }

    /// The avatar stands still at this point on the ground.
    fn stand_at(client: &mut WebClient, x: f32, z: f32, now: f64) {
        let mut floats = [0.0; POSE_FLOATS];
        (floats[0], floats[2]) = (x, z);
        client.set_pose(&floats, now).expect("the pose is 29 finite numbers");
    }

    fn peer_hex(bubble: &Bubble) -> String {
        hex(&bubble.host.0.0)
    }

    #[test]
    fn the_visits_are_listed_as_host_and_standing_through_asking_visiting_waiting_and_refused() {
        let mut client = web_client();
        sign_in(&mut client, 1);
        let near = bubble(9, [10, 10]);
        let host = peer_hex(&near);
        listed(&mut client, &[near]);
        assert_eq!(client.visits(), Vec::<String>::new(), "no pose yet, so nothing is near");

        stand_at(&mut client, 8.0, 12.0, T);
        assert_eq!(client.visits(), [host.clone(), "asking".into()]);
        assert_eq!(events(&mut client), [("bubble-seen", host.clone(), hex(near.owner.as_bytes()))]);

        frame(&mut client, NodeToClient::Visiting { host: near.host }, T);
        assert_eq!(client.visits(), [host.clone(), "visiting".into()]);
        assert_eq!(events(&mut client), [("visit-started", host.clone(), String::new())]);

        // The node ends the visit. The bubble is still listed and near, so the client waits to
        // ask again, and no output says so.
        frame(&mut client, NodeToClient::VisitEnded { host: near.host }, T + 1.0);
        assert_eq!(client.visits(), [host.clone(), "waiting".into()]);
        assert_eq!(events(&mut client), [("visit-over", host.clone(), String::new())]);

        client.tick(T + 1.0 + RETRY);
        assert_eq!(client.visits(), [host.clone(), "asking".into()]);
        frame(&mut client, NodeToClient::VisitRefused { host: near.host, reason: VisitRefusal::Full }, T + 1.0 + RETRY);
        assert_eq!(client.visits(), [host.clone(), "full".into()]);
        assert_eq!(events(&mut client), [("visit-refused", host, "full".into())]);
    }

    #[test]
    fn every_standing_of_a_visit_has_a_spelling_of_its_own() {
        let all = [
            VisitStatus::Asking,
            VisitStatus::Visiting,
            VisitStatus::Refused(VisitRefusal::Full),
            VisitStatus::Refused(VisitRefusal::TooMany),
            VisitStatus::Refused(VisitRefusal::NoBubble),
            VisitStatus::Waiting,
        ];
        let spelt: Vec<&str> = all.into_iter().map(visit_status).collect();
        assert_eq!(spelt, ["asking", "visiting", "full", "too-many", "no-bubble", "waiting"]);
    }

    /// Two bubbles in a world of nodes 1 and 2: one in a cell node 1 arbitrates and one in a cell
    /// node 2 arbitrates.
    fn one_bubble_for_each_of_two_nodes() -> (Bubble, Bubble) {
        let world = [node_id(1), node_id(2)];
        let in_a_cell_of = |n: u8| {
            (0..64)
                .map(|x| bubble(10 + n, [x * CELL_SIZE_M + 10, 10]))
                .find(|bubble| cell_owner(bubble.bounds.cell(), &world) == Some(node_id(n)))
                .expect("each of two nodes arbitrates some cell out of 64")
        };
        (in_a_cell_of(1), in_a_cell_of(2))
    }

    #[test]
    fn with_the_world_set_a_bubble_from_a_node_that_does_not_arbitrate_its_cell_is_not_shown() {
        let (own, others) = one_bubble_for_each_of_two_nodes();
        let mut client = web_client();
        client.set_world(vec![node_hex(1), node_hex(2)]).expect("both ids are hex");
        sign_in(&mut client, 1);
        listed(&mut client, &[own, others]);
        assert_eq!(events(&mut client), [("bubble-seen", peer_hex(&own), hex(own.owner.as_bytes()))]);
    }

    #[test]
    fn with_no_world_set_every_bubble_is_shown_and_setting_it_takes_back_what_does_not_count() {
        let (own, others) = one_bubble_for_each_of_two_nodes();
        let mut client = web_client();
        sign_in(&mut client, 1);
        listed(&mut client, &[own, others]);
        let seen: Vec<String> =
            events(&mut client).into_iter().map(|(kind, peer, _)| format!("{kind} {peer}")).collect();
        assert_eq!(seen.len(), 2);
        assert!(seen.contains(&format!("bubble-seen {}", peer_hex(&own))));
        assert!(seen.contains(&format!("bubble-seen {}", peer_hex(&others))));

        client.set_world(vec![node_hex(1), node_hex(2)]).expect("both ids are hex");
        assert_eq!(events(&mut client), [("bubble-gone", peer_hex(&others), String::new())]);
    }

    #[test]
    fn a_world_list_is_taken_only_if_every_id_in_it_is_one() {
        assert_eq!(node_ids_from_hex(&[]), Some(vec![]));
        assert_eq!(node_ids_from_hex(&[node_hex(1), node_hex(2)]), Some(vec![node_id(1), node_id(2)]));
        assert_eq!(node_ids_from_hex(&[node_hex(1), "ab".into()]), None);
    }

    #[test]
    fn nothing_about_hosting_is_an_output_for_the_page() {
        let bounds = BubbleBounds { min: [10, 10], size: [4, 4], height: 3 };
        let peer = bubble(9, [10, 10]).host;
        for event in [
            ClientEvent::BubbleLive { bounds },
            ClientEvent::BubbleRefused { bounds, reason: mv_proto::ClaimRefusal::Taken },
            ClientEvent::BubbleSuspended,
            ClientEvent::VisitorJoined { peer },
            ClientEvent::VisitorLeft { peer },
        ] {
            assert!(output(ClientOutput::Event(event)).is_none());
        }
        // And the client has none to report: it holds no claim, so what a node says of visitors
        // is ignored.
        let mut client = web_client();
        sign_in(&mut client, 1);
        frame(&mut client, NodeToClient::VisitorJoined { peer }, T);
        frame(&mut client, NodeToClient::VisitorLeft { peer }, T);
        assert!(client.poll().is_none());
    }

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
        // A sign is not a digit, though Rust reads "+f" as a number.
        assert_eq!(unhex(&"+f".repeat(32)), None);
    }
}
