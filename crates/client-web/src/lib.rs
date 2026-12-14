//! The client state machines compiled for the browser.
//!
//! This is `mv-client-core` and, beside it, `mv-content` behind one JavaScript-shaped surface and
//! nothing more. The page does the I/O the state machines cannot: it holds the WebSocket to each
//! node and the WebRTC connection to each peer, feeds what arrives into a [`WebClient`], and
//! carries out each [`Output`] it polls. Messages cross as encoded bytes, so the page never needs
//! to know the wire format.
//!
//! Peers are named by their key as 64 lowercase hex digits, which JavaScript can use as a map key,
//! and blobs by their name the same way. Every time is Unix milliseconds, as `Date.now()` gives it.
//!
//! # Content
//!
//! The client owns the links and the visits, and `mv-content` fetches and checks what is in the
//! bubbles the client visits (see *How to drive it* in the `mv-content` docs). A [`WebClient`]
//! drives the content machine itself, as `mv-content` asks of every driver: each event of the
//! client that the content machine is told of goes to it, and what it wants of the client (a link
//! closed for breaking the rules of the `blob` channel) goes back. So the two always agree on who
//! is joined and what is visited, and the page hears of content only through outputs: a scene is
//! known, how much of it has arrived, it is refused or gone (see the table on [`Output`]). The
//! page then asks for the scene itself with [`WebClient::scene`] and for a blob's bytes with
//! [`WebClient::blob`].
//!
//! What is left to the page is the `blob` channel of each link, which it only moves bytes on:
//!
//! * a message that arrives goes to [`WebClient::link_blob`];
//! * a `send-blob` output is sent on the channel as one message;
//! * after the page has sent the `send-blob` outputs it polled for a link, and whenever the
//!   channel says its queue has run low (`bufferedamountlow`), the page reports the channel's
//!   `bufferedAmount` with [`WebClient::link_blob_queued`]. The channel's
//!   `bufferedAmountLowThreshold` is [`WebClient::blob_low_mark`].
//!
//! Whether to send more is decided here, by the content machine's count of what is queued (see
//! *Back-pressure* in the `mv-content` docs), so the page keeps no message back and drops none. A
//! `blob` message that the channel refuses is lost, and the peer would take the gap for a broken
//! protocol, so the page closes the link when that happens.
//!
//! A chunk of a blob that arrives is copied three times on its way from the browser's message to
//! the blob it belongs to: into this module's memory as it crosses (JavaScript's buffers are out
//! of reach from here), out of the message as `mv-proto` decodes it, and onto the end of the
//! blob's bytes in `mv-content`, where it is checked before the copy. A whole blob the page asks
//! for is copied once, into a buffer JavaScript owns.
//!
//! In v1 the browser is a visitor and hosts no bubble, so the content machine's serving side has
//! nothing to serve: a peer that asks this client for a blob is answered that it is missing.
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
//!
//! # An entity as numbers
//!
//! An entity of a [`Scene`] crosses as 17 floats ([`ENTITY_FLOATS`]), in metres in the frame of
//! its bubble (see `mv_proto::Entity`: the origin is the corner of the bubble's box with the
//! lowest x and z, on the ground):
//!
//! | Index | Meaning |
//! |---|---|
//! | 0..3 | position |
//! | 3..7 | rotation `[x, y, z, w]` |
//! | 7 | scale |
//! | 8..11 | the sides of its box along x, y and z |
//! | 11..14, 14..17 | the lowest and the highest corner of its box (`mv_proto::Entity::bounds`) |
//!
//! The box is given as its corners too, so that the rule for where it stands (on the position,
//! not around it) is `mv-proto`'s here as everywhere.

use std::collections::{BTreeMap, VecDeque};

use mv_client_core::{Client, ClientConfig, ClientEvent, ClientOutput, NodeLostReason, NodeSlot, VisitStatus};
use mv_content::{Content, ContentConfig, ContentEvent, ContentOutput, Progress};
use mv_proto::mv_identity::{Bytes32, DevicePublicKey, RootKey};
use mv_proto::{
    BlobRef, Bubble, Entity, Manifest, Message, NodeId, NodeToClient, PeerDatagram, PeerKey, PeerReliable, Pose,
    Transform, VisitRefusal,
};
use wasm_bindgen::prelude::*;

/// How many floats a pose crosses as. See the crate docs for the layout.
pub const POSE_FLOATS: usize = 29;

/// How many floats an entity of a [`Scene`] crosses as. See the crate docs for the layout.
pub const ENTITY_FLOATS: usize = 17;

/// The most bytes of blobs a tab holds for one bubble (`ContentConfig::scene_budget_bytes`): a
/// scene whose blobs add up to more is refused before any of them is fetched. It is twice the
/// largest blob. A tab cannot give memory back once this module has grown into it, and a phone
/// closes a tab that takes much, so a tab holds less for a bubble than `mv-content` would by
/// itself.
///
/// The budgets count the bytes of blobs. They bound the tab's memory only if a blob takes no
/// more memory than its bytes, also while it arrives: `mv-content` has to make room for a blob
/// once, from the length its name declares. Room that grew with the chunks by doubling would
/// end at up to twice the blob's bytes and, each time it moved, hold the old and the new
/// together: three times the blob's bytes. A test of this crate fetches a blob through the
/// client and holds `mv-content` to that.
pub const SCENE_BUDGET_BYTES: u64 = 32 * 1024 * 1024;

/// How many bytes of blobs a tab keeps beyond the scenes of the bubbles it visits
/// (`ContentConfig::cache_budget_bytes`), for the reason given on [`SCENE_BUDGET_BYTES`]. With
/// the four bubbles a client visits at once (`ClientConfig::max_visits`), the blobs the scenes
/// list and the cache take at most 192 MiB, and the four manifests at most
/// `mv_proto::MAX_MANIFEST_LEN` each besides.
pub const CACHE_BUDGET_BYTES: u64 = 64 * 1024 * 1024;

/// The content machine's settings in a tab: its own but for the two budgets.
fn content_config() -> ContentConfig {
    ContentConfig {
        scene_budget_bytes: SCENE_BUDGET_BYTES,
        cache_budget_bytes: CACHE_BUDGET_BYTES,
        ..ContentConfig::default()
    }
}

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
/// | `send-blob` | `peer`, `bytes` | send the bytes on the `blob` channel, and report the channel's queue afterwards (see *Content* in the crate docs) |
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
/// | `scene-known` | `peer`, `text` | show what is in the bubble `peer` hosts, in place of what was shown: [`WebClient::scene`] gives it; `text` is the manifest's name in hex |
/// | `scene-progress` | `peer`, `progress` | know how much of that scene has arrived |
/// | `blob-ready` | `peer`, `text` | know a blob of that scene is whole and checked: [`WebClient::blob`] gives its bytes, and [`WebClient::entities_ready`] may have changed; `text` is the blob's name in hex |
/// | `scene-complete` | `peer` | know every blob of that scene has arrived |
/// | `scene-refused` | `peer`, `text` | show nothing of the bubble `peer` hosts, also not what was shown; `text` says why in a sentence |
/// | `scene-stalled` | `peer` | know the host has delivered nothing for a while; what is shown stands and the client goes on by itself |
/// | `scene-gone` | `peer` | remove what was shown of the bubble `peer` hosts: the visit is over, the link closed, or the host says the bubble is empty |
///
/// The `scene-` kinds and `blob-ready` are the events of `mv-content`, in its order: see
/// `ContentEvent` there for what follows what. They come only for a bubble this client is a
/// visitor of. `scene-stalled` can come before any `scene-known`, when the manifest itself does
/// not arrive; `scene-gone` comes only after a `scene-known` or a `scene-refused`.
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
    progress: Option<Progress>,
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

    /// How much of the scene has arrived, for `scene-progress`, as four numbers: how many of its
    /// blobs are whole, how many it lists, how many of their bytes are held and checked (counting
    /// the chunks of blobs that are not whole yet), and how many bytes they have together. See
    /// `mv_content::Progress`.
    #[wasm_bindgen(getter)]
    pub fn progress(&self) -> Option<Vec<f64>> {
        self.progress.map(progress_numbers)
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
            progress: None,
        }
    }

    fn for_node(kind: &'static str, node: NodeSlot) -> Self {
        Self { node: node.0, ..Self::new(kind) }
    }

    fn for_peer(kind: &'static str, peer: &PeerKey) -> Self {
        Self { peer: hex(&peer.0.0), ..Self::new(kind) }
    }
}

/// What is in a bubble this client visits, as its host's manifest declares it
/// (`mv_proto::Manifest`). [`WebClient::scene`] makes one, as things stood when it was asked.
///
/// The lists that name a place in another list count from 0, as the manifest does.
#[wasm_bindgen]
pub struct Scene {
    name: BlobRef,
    manifest: Manifest,
    ready: Vec<u8>,
}

#[wasm_bindgen]
impl Scene {
    /// The manifest's name in hex. Another manifest is another scene.
    #[wasm_bindgen(getter)]
    pub fn manifest(&self) -> String {
        hex(&self.name.hash)
    }

    /// The name in hex of every blob the scene is made of, in the manifest's order.
    /// [`WebClient::blob`] gives the bytes of one that has arrived.
    #[wasm_bindgen(getter)]
    pub fn blobs(&self) -> Vec<String> {
        self.manifest.blobs.iter().map(|blob| hex(&blob.hash)).collect()
    }

    /// How many blueprints the scene has.
    #[wasm_bindgen(getter)]
    pub fn blueprint_count(&self) -> usize {
        self.manifest.blueprints.len()
    }

    /// The blobs of the blueprint at place `blueprint`, each as its place in [`Scene::blobs`]:
    /// first the one that draws it, then the ones its code may read. Nothing if the scene has no
    /// such blueprint.
    pub fn blueprint_blobs(&self, blueprint: usize) -> Option<Vec<u16>> {
        let blueprint = self.manifest.blueprints.get(blueprint)?;
        Some(std::iter::once(blueprint.render).chain(blueprint.assets.iter().copied()).collect())
    }

    /// The id of every entity, in the manifest's order, which is ascending. The other lists of
    /// entities keep this order.
    #[wasm_bindgen(getter)]
    pub fn entity_ids(&self) -> Vec<u32> {
        self.manifest.entities.iter().map(|entity| entity.id).collect()
    }

    /// The blueprint of every entity, as its place among the scene's blueprints.
    #[wasm_bindgen(getter)]
    pub fn entity_blueprints(&self) -> Vec<u16> {
        self.manifest.entities.iter().map(|entity| entity.blueprint).collect()
    }

    /// Where every entity stands and how large it is: [`ENTITY_FLOATS`] numbers for each, one
    /// entity after the other. See the crate docs for the layout.
    #[wasm_bindgen(getter)]
    pub fn entity_floats(&self) -> Vec<f32> {
        self.manifest.entities.iter().flat_map(entity_to_floats).collect()
    }

    /// The bytes the manifest carries for the code of the entity at place `entity`. Nothing if
    /// the scene has no such entity.
    pub fn entity_params(&self, entity: usize) -> Option<Vec<u8>> {
        self.manifest.entities.get(entity).map(|entity| entity.params.clone())
    }

    /// For every entity, 1 if every blob of its blueprint had arrived when the scene was asked
    /// for and 0 if not. [`WebClient::entities_ready`] gives the same as things stand later.
    #[wasm_bindgen(getter)]
    pub fn entities_ready(&self) -> Vec<u8> {
        self.ready.clone()
    }
}

/// A client in a browser tab. See the crate docs for how the page drives it.
#[wasm_bindgen]
pub struct WebClient {
    client: Client,
    /// Fetches and checks the content of the bubbles `client` visits. See *Content* in the crate
    /// docs.
    content: Content,
    /// The scene last reported known for each host, until it is refused or gone: what
    /// [`WebClient::scene`] gives. `mv-content` hands a manifest over once, with the event. There
    /// is at most one for each bubble the client visits.
    scenes: BTreeMap<PeerKey, (BlobRef, Manifest)>,
    /// Outputs not yet taken by [`WebClient::poll`]: those of both state machines, in the order
    /// they were produced.
    outputs: VecDeque<Output>,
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
        Ok(Self {
            client: Client::new(ClientConfig::default(), identity),
            content: Content::new(content_config()),
            scenes: BTreeMap::new(),
            outputs: VecDeque::new(),
        })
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
        self.settle(time(now_ms));
        Ok(())
    }

    /// A binary frame arrived from node `node`.
    pub fn node_frame(&mut self, node: u16, bytes: &[u8], now_ms: f64) {
        match NodeToClient::decode(bytes) {
            Ok(message) => self.client.node_received(NodeSlot(node), message, time(now_ms)),
            Err(_) => self.client.node_protocol_error(NodeSlot(node), time(now_ms)),
        }
        self.settle(time(now_ms));
    }

    /// The WebSocket to node `node` closed.
    pub fn node_disconnected(&mut self, node: u16, now_ms: f64) {
        self.client.node_disconnected(NodeSlot(node), time(now_ms));
        self.settle(time(now_ms));
    }

    /// The WebRTC connection to `peer` produced a signalling payload that must reach it.
    pub fn link_signal(&mut self, peer: &str, payload: &[u8], now_ms: f64) {
        if let Some(peer) = peer_key(peer) {
            self.client.link_signal(peer, payload.to_vec(), time(now_ms));
            self.settle(time(now_ms));
        }
    }

    /// All three channels to `peer` are open: `ctl`, `pose` and `blob`.
    pub fn link_opened(&mut self, peer: &str, now_ms: f64) {
        if let Some(peer) = peer_key(peer) {
            self.client.link_opened(peer, time(now_ms));
            self.settle(time(now_ms));
        }
    }

    /// Bytes arrived from `peer` on the `ctl` channel.
    pub fn link_reliable(&mut self, peer: &str, bytes: &[u8], now_ms: f64) {
        let Some(peer) = peer_key(peer) else { return };
        match PeerReliable::decode(bytes) {
            Ok(message) => self.client.link_reliable(peer, message, time(now_ms)),
            Err(_) => self.client.link_protocol_error(peer, time(now_ms)),
        }
        self.settle(time(now_ms));
    }

    /// Bytes arrived from `peer` on the `pose` channel.
    pub fn link_datagram(&mut self, peer: &str, bytes: &[u8], now_ms: f64) {
        let Some(peer) = peer_key(peer) else { return };
        match PeerDatagram::decode(bytes) {
            Ok(message) => self.client.link_datagram(peer, message, time(now_ms)),
            Err(_) => self.client.link_protocol_error(peer, time(now_ms)),
        }
        self.settle(time(now_ms));
    }

    /// One message arrived from `peer` on the `blob` channel.
    ///
    /// Until the peer's valid `Hello` has arrived it is ignored, like everything else from that
    /// peer (see `mv_proto::PeerBlob`): the content machine reads nothing from a peer it was not
    /// told has joined, and it is told when the client says so. After that it decodes and checks
    /// the message. One that breaks the rules of the channel closes the link: the outputs are
    /// then `close-link` and `peer-left`, as for any other protocol error.
    pub fn link_blob(&mut self, peer: &str, bytes: &[u8], now_ms: f64) {
        if let Some(peer) = peer_key(peer) {
            self.content.blob_received(peer, bytes, time(now_ms));
            self.settle(time(now_ms));
        }
    }

    /// The `blob` channel to `peer` holds `queued` bytes that it has not sent yet: its
    /// `bufferedAmount`. The page reports it after it has sent the `send-blob` outputs it polled
    /// for that peer, and whenever the channel says its queue has run low. Poll the outputs
    /// afterwards: the report may be what lets the client send more.
    ///
    /// See *Content* in the crate docs, and *Back-pressure* in the `mv-content` docs.
    pub fn link_blob_queued(&mut self, peer: &str, queued: u32, now_ms: f64) {
        if let Some(peer) = peer_key(peer) {
            self.content.blob_backlog(peer, queued as usize, time(now_ms));
            self.settle(time(now_ms));
        }
    }

    /// The `bufferedAmountLowThreshold` the page gives the `blob` channel of every link. It is
    /// the mark of the content machine (`ContentConfig::backlog_high_bytes`), which sends only
    /// while a link's queue is at or under it: a channel with a higher threshold would say its
    /// queue has run low only once, above the mark, and never again when it is under it.
    pub fn blob_low_mark() -> u32 {
        content_config().backlog_high_bytes
    }

    /// The WebRTC connection to `peer` closed or failed.
    pub fn link_closed(&mut self, peer: &str, now_ms: f64) {
        if let Some(peer) = peer_key(peer) {
            self.client.link_closed(peer, time(now_ms));
            self.settle(time(now_ms));
        }
    }

    /// The world's list of nodes, each by its id in hex: the one list everybody in the world
    /// shares. An empty list means it is not known.
    ///
    /// With a list set, a bubble listed by a node that does not arbitrate the cell of its box is
    /// dropped; with none, every bubble a node lists is taken (see the crate docs, and
    /// `Client::set_world` in `mv-client-core`). This applies at once to what the nodes have
    /// listed already, so poll the outputs afterwards. A visit can end by it, which is why it is
    /// given the time like every other call.
    pub fn set_world(&mut self, node_ids: Vec<String>, now_ms: f64) -> Result<(), JsError> {
        let nodes = node_ids_from_hex(&node_ids).ok_or_else(|| JsError::new("a node id is 64 hex digits"))?;
        self.client.set_world(nodes);
        self.settle(time(now_ms));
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

    /// What is in the bubble `host` hosts, if a `scene-known` output told of it and no
    /// `scene-refused` or `scene-gone` came since. It is the scene the latest `scene-known` for
    /// that host told of.
    pub fn scene(&self, host: &str) -> Option<Scene> {
        let (name, manifest) = self.scenes.get(&peer_key(host)?)?;
        Some(Scene { name: *name, manifest: manifest.clone(), ready: entities_ready(manifest, &self.content) })
    }

    /// For every entity of the scene of the bubble `host` hosts, in the order of
    /// [`Scene::entity_ids`], 1 if the client holds every blob of its blueprint and 0 if not.
    /// Nothing where [`WebClient::scene`] gives nothing. It can change with every `blob-ready`.
    pub fn entities_ready(&self, host: &str) -> Option<Vec<u8>> {
        let (_, manifest) = self.scenes.get(&peer_key(host)?)?;
        Some(entities_ready(manifest, &self.content))
    }

    /// The bytes of the blob with this name in hex, if the client holds it whole and checked. A
    /// blob of a scene that is known stays held for as long as the scene stands; any other may
    /// be gone at the next call. The bytes are a copy that is the page's own.
    pub fn blob(&self, hash: &str) -> Option<js_sys::Uint8Array> {
        self.held(hash).map(js_sys::Uint8Array::from)
    }

    /// The local avatar's latest pose, as [`POSE_FLOATS`] numbers.
    pub fn set_pose(&mut self, pose: &[f32], now_ms: f64) -> Result<(), JsError> {
        let pose = pose_from_floats(pose).ok_or_else(|| JsError::new("a pose is 29 finite numbers"))?;
        self.client.set_pose(pose, time(now_ms));
        self.settle(time(now_ms));
        Ok(())
    }

    /// Says goodbye to every node and closes every link. Poll the outputs afterwards.
    pub fn leave(&mut self, now_ms: f64) {
        self.client.leave(time(now_ms));
        self.settle(time(now_ms));
    }

    /// Runs everything that is due, in both state machines.
    pub fn tick(&mut self, now_ms: f64) {
        self.client.tick(time(now_ms));
        self.content.tick(time(now_ms));
        self.settle(time(now_ms));
    }

    /// When `tick` next has work to do, if ever: the earlier of the two state machines' times.
    pub fn next_deadline(&self) -> Option<f64> {
        let deadlines = [self.client.next_deadline_ms(), self.content.next_deadline_ms()];
        deadlines.into_iter().flatten().min().map(|ms| ms as f64)
    }

    /// The next thing for the page to do, or nothing.
    pub fn poll(&mut self) -> Option<Output> {
        self.outputs.pop_front()
    }
}

impl WebClient {
    /// Carries what each state machine has put out to the other and to the page, until neither
    /// has anything left. Every call that can make either of them put something out ends with
    /// this, so the two never disagree about a peer when the next call comes, and
    /// [`WebClient::poll`] gives their outputs in the order they were produced.
    fn settle(&mut self, now_ms: u64) {
        loop {
            if let Some(output) = self.client.poll_output() {
                self.tell_content(&output, now_ms);
                self.outputs.extend(self::output(output));
            } else if let Some(output) = self.content.poll_output() {
                self.content_output(output, now_ms);
            } else {
                return;
            }
        }
    }

    /// Passes an event of the client on to the content machine, each to the method `mv-content`
    /// names for it. The content machine is told of every one of these, also of those about
    /// hosting, which this client never has: the wiring is the same for every driver.
    fn tell_content(&mut self, output: &ClientOutput, now_ms: u64) {
        let ClientOutput::Event(event) = output else { return };
        match *event {
            ClientEvent::PeerJoined { peer, .. } => self.content.peer_joined(peer, now_ms),
            ClientEvent::PeerLeft { peer } => self.content.peer_left(peer, now_ms),
            ClientEvent::VisitStarted { host } => self.content.visit_started(host, now_ms),
            ClientEvent::VisitOver { host } => self.content.visit_over(host, now_ms),
            ClientEvent::VisitorJoined { peer } => self.content.visitor_joined(peer, now_ms),
            ClientEvent::VisitorLeft { peer } => self.content.visitor_left(peer, now_ms),
            ClientEvent::PeerScene { peer, manifest } => self.content.scene_received(peer, manifest, now_ms),
            ClientEvent::NodeReady { .. }
            | ClientEvent::NodeLost { .. }
            | ClientEvent::PeerPose { .. }
            | ClientEvent::BubbleSeen { .. }
            | ClientEvent::BubbleGone { .. }
            | ClientEvent::VisitRefused { .. }
            | ClientEvent::BubbleLive { .. }
            | ClientEvent::BubbleRefused { .. }
            | ClientEvent::BubbleSuspended => {}
        }
    }

    /// Carries out one output of the content machine: what is for the client goes to it, and
    /// what is for the page joins the outputs.
    fn content_output(&mut self, output: ContentOutput, now_ms: u64) {
        match output {
            ContentOutput::SendScene { peer, manifest } => {
                // False only for a peer that is not joined, which the content machine names none
                // of; the scene would fall due again when the peer joins.
                self.client.send_scene(peer, manifest, now_ms);
            }
            ContentOutput::SendBlob { peer, bytes } => {
                self.outputs.push_back(Output { bytes, ..Output::for_peer("send-blob", &peer) });
            }
            ContentOutput::CloseLink { peer } => self.client.close_peer(peer, now_ms),
            ContentOutput::Event(event) => {
                let output = self.content_event(event);
                self.outputs.push_back(output);
            }
        }
    }

    /// One event of the content machine as the page takes it. The scene a host's bubble is
    /// known to hold is kept here for [`WebClient::scene`], and dropped when it no longer stands.
    fn content_event(&mut self, event: ContentEvent) -> Output {
        match event {
            ContentEvent::SceneKnown { host, manifest, scene } => {
                self.scenes.insert(host, (manifest, scene));
                Output { text: hex(&manifest.hash), ..Output::for_peer("scene-known", &host) }
            }
            ContentEvent::SceneProgress { host, progress } => {
                Output { progress: Some(progress), ..Output::for_peer("scene-progress", &host) }
            }
            ContentEvent::BlobReady { host, blob } => {
                Output { text: hex(&blob.hash), ..Output::for_peer("blob-ready", &host) }
            }
            ContentEvent::SceneComplete { host } => Output::for_peer("scene-complete", &host),
            ContentEvent::SceneRefused { host, reason, .. } => {
                self.scenes.remove(&host);
                Output { text: reason.to_string(), ..Output::for_peer("scene-refused", &host) }
            }
            ContentEvent::SceneStalled { host } => Output::for_peer("scene-stalled", &host),
            ContentEvent::SceneGone { host } => {
                self.scenes.remove(&host);
                Output::for_peer("scene-gone", &host)
            }
        }
    }

    /// The bytes of the blob with this name in hex, if the client holds it whole.
    fn held(&self, hash: &str) -> Option<&[u8]> {
        self.content.blob(&unhex(hash)?)
    }
}

/// For every entity of the manifest, in its order, 1 if the content machine holds every blob of
/// its blueprint (the one that draws it and the ones its code may read) and 0 if not.
fn entities_ready(manifest: &Manifest, content: &Content) -> Vec<u8> {
    let held = |place: &u16| manifest.blobs.get(usize::from(*place)).is_some_and(|blob| content.has_blob(blob));
    let blueprints: Vec<bool> = manifest
        .blueprints
        .iter()
        .map(|blueprint| held(&blueprint.render) && blueprint.assets.iter().all(held))
        .collect();
    let ready = |entity: &Entity| blueprints.get(usize::from(entity.blueprint)).copied().unwrap_or(false);
    manifest.entities.iter().map(|entity| u8::from(ready(entity))).collect()
}

/// An entity as [`ENTITY_FLOATS`] numbers. See the crate docs for the layout.
fn entity_to_floats(entity: &Entity) -> [f32; ENTITY_FLOATS] {
    let [low, high] = entity.bounds();
    let mut floats = [0.0; ENTITY_FLOATS];
    floats[0..3].copy_from_slice(&entity.position);
    floats[3..7].copy_from_slice(&entity.rotation);
    floats[7] = entity.scale;
    floats[8..11].copy_from_slice(&entity.size);
    floats[11..14].copy_from_slice(&low);
    floats[14..17].copy_from_slice(&high);
    floats
}

/// A scene's progress as the four numbers of [`Output::progress`].
fn progress_numbers(progress: Progress) -> Vec<f64> {
    vec![f64::from(progress.blobs), f64::from(progress.blobs_total), progress.bytes as f64, progress.bytes_total as f64]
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
        // What a host names is the content machine's to fetch and check. The page hears of it
        // from there, as `scene-known` or `scene-refused`.
        ClientOutput::Event(ClientEvent::PeerScene { .. }) => return None,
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
    use std::alloc::{GlobalAlloc, Layout, System};
    use std::cell::Cell;

    use mv_proto::mv_identity::DeviceIdentity;
    use mv_proto::{
        BLOB_CHUNK_LEN, Blueprint, BubbleBounds, CELL_SIZE_M, MAX_BLOB_LEN, PeerBlob, PeerUpdate, SessionParams,
        cell_owner,
    };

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

    /// Device `n` of identity `n`, with a certificate that never runs out.
    fn device(n: u8) -> DeviceIdentity {
        RootKey::from_seed(&[n; 32]).device(&[n; 32], u64::MAX)
    }

    /// A bubble of four metres each way, hosted by device `n`, with its lowest corner at `min`.
    fn bubble(n: u8, min: [i32; 2]) -> Bubble {
        let host = device(n);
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
        client.set_world(vec![node_hex(1), node_hex(2)], T).expect("both ids are hex");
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

        client.set_world(vec![node_hex(1), node_hex(2)], T).expect("both ids are hex");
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

    // ---- content ----

    /// The device that hosts the bubble the content tests visit.
    const HOST: u8 = 9;

    /// A client that is a visitor of the bubble device [`HOST`] hosts and has joined its link,
    /// with no outputs pending, and that host's key in hex.
    fn visitor() -> (WebClient, String) {
        let mut client = web_client();
        sign_in(&mut client, 1);
        let near = bubble(HOST, [10, 10]);
        let host = peer_hex(&near);
        listed(&mut client, &[near]);
        stand_at(&mut client, 8.0, 12.0, T);
        frame(&mut client, NodeToClient::Visiting { host: near.host }, T);
        let introduced = PeerUpdate { peer: near.host, identity: near.owner, receive: false, send: false };
        frame(&mut client, NodeToClient::Peers { updates: vec![introduced], gone: vec![] }, T);
        client.link_opened(&host, T);
        client.link_reliable(&host, &PeerReliable::Hello { cert: device(HOST).cert }.encode(), T);
        let seen = events(&mut client);
        assert!(seen.contains(&("visit-started", host.clone(), String::new())), "{seen:?}");
        assert!(seen.iter().any(|(kind, peer, _)| *kind == "peer-joined" && *peer == host), "{seen:?}");
        (client, host)
    }

    /// `len` bytes that differ for every `seed`.
    fn bytes(seed: u8, len: usize) -> Vec<u8> {
        (0..len).map(|at| (at as u8).wrapping_mul(31).wrapping_add((at >> 8) as u8) ^ seed).collect()
    }

    fn name(data: &[u8]) -> BlobRef {
        BlobRef::of(data).expect("a test blob is a blob")
    }

    /// A small blob and one of three chunks.
    fn two_blobs() -> (Vec<u8>, Vec<u8>) {
        (bytes(1, 100), bytes(2, 2 * BLOB_CHUNK_LEN + 7_000))
    }

    /// A scene of those two blobs, the small one first. Entity 3 is drawn by the small blob
    /// alone. Entity 8 is drawn by the large one, whose code may read the small one, and entity
    /// 9 the other way round.
    fn three_entities(small: &[u8], large: &[u8]) -> Manifest {
        let plain = Entity {
            id: 3,
            blueprint: 0,
            position: [2.0, 0.0, 3.0],
            rotation: [0.0, 0.0, 0.0, 1.0],
            scale: 1.0,
            size: [1.0, 2.0, 1.0],
            params: vec![],
        };
        let turned = Entity {
            id: 8,
            blueprint: 1,
            position: [10.0, 0.5, 4.0],
            rotation: [0.0, 0.6, 0.0, 0.8],
            scale: 2.0,
            size: [4.0, 1.0, 2.0],
            params: vec![9, 9],
        };
        let last = Entity { id: 9, blueprint: 2, ..plain.clone() };
        Manifest {
            blobs: vec![name(small), name(large)],
            blueprints: vec![
                Blueprint { render: 0, assets: vec![] },
                Blueprint { render: 1, assets: vec![0] },
                Blueprint { render: 0, assets: vec![1] },
            ],
            entities: vec![plain, turned, last],
        }
    }

    /// The other end of the link in the tests that fetch a whole scene: a content machine that
    /// hosts, as a hosting client runs one, with the client under test as its only visitor.
    struct Host {
        content: Content,
        /// The client under test, as the host names it.
        visitor: PeerKey,
        /// The host, as the client under test names it.
        hex: String,
    }

    impl Host {
        /// A host that sends `rate` bytes of blobs a second.
        fn new(client: &WebClient, hex: &str, rate: u32) -> Self {
            let visitor = peer_key(&client.key()).expect("a key is hex");
            let config = ContentConfig { upload_bytes_per_s: rate, ..ContentConfig::default() };
            let mut content = Content::new(config);
            content.peer_joined(visitor, T as u64);
            content.visitor_joined(visitor, T as u64);
            Self { content, visitor, hex: hex.into() }
        }

        /// Carries everything the host has for the client to it, and everything the client has
        /// for the host back, at `now`: `Scene` as an encoded `ctl` message and the rest as
        /// encoded `blob` messages, each of which `bend` may change on its way to the client.
        /// Both report an empty queue afterwards, as over a link that carries everything at once.
        /// Returns what the client had for the page meanwhile.
        fn carry(
            &mut self,
            client: &mut WebClient,
            now: f64,
            mut bend: impl FnMut(&mut Vec<u8>),
        ) -> Vec<(&'static str, String, String)> {
            let mut page = Vec::new();
            self.content.tick(now as u64);
            loop {
                let mut moved = false;
                while let Some(output) = self.content.poll_output() {
                    moved = true;
                    match output {
                        ContentOutput::SendScene { manifest, .. } => {
                            client.link_reliable(&self.hex, &PeerReliable::Scene { manifest }.encode(), now);
                        }
                        ContentOutput::SendBlob { mut bytes, .. } => {
                            bend(&mut bytes);
                            client.link_blob(&self.hex, &bytes, now);
                        }
                        other => panic!("the host has nothing else to put out: {other:?}"),
                    }
                }
                while let Some(output) = client.poll() {
                    moved = true;
                    match output.kind {
                        "send-blob" => self.content.blob_received(self.visitor, &output.bytes, now as u64),
                        kind => page.push((kind, output.peer, output.text)),
                    }
                }
                if !moved {
                    return page;
                }
                self.content.blob_backlog(self.visitor, 0, now as u64);
                client.link_blob_queued(&self.hex, 0, now);
            }
        }
    }

    /// Every output the client has for the page.
    fn outputs(client: &mut WebClient) -> Vec<Output> {
        std::iter::from_fn(|| client.poll()).collect()
    }

    /// The `blob` messages among these outputs, decoded.
    fn blob_messages(outputs: &[Output]) -> Vec<PeerBlob> {
        let sent = outputs.iter().filter(|output| output.kind == "send-blob");
        sent.map(|output| PeerBlob::decode(&output.bytes).expect("the client sends what decodes")).collect()
    }

    /// The host names this manifest to the client, as the `ctl` message it is.
    fn named(client: &mut WebClient, host: &str, manifest: Option<BlobRef>, now: f64) {
        client.link_reliable(host, &PeerReliable::Scene { manifest }.encode(), now);
    }

    /// The host names `manifest` and answers the client's request for it, which the client is
    /// checked to have made. Returns what the client put out on getting the answer.
    fn manifest_delivered(client: &mut WebClient, host: &str, manifest: &Manifest) -> Vec<Output> {
        let encoded = manifest.encode().expect("the manifest is valid");
        let blob = name(&encoded);
        named(client, host, Some(blob), T);
        assert_eq!(blob_messages(&outputs(client)), [PeerBlob::Get { id: 0, blob, first: 0 }]);
        client.link_blob(host, &PeerBlob::Chunk { id: 0, index: 0, data: encoded }.encode(), T);
        outputs(client)
    }

    #[test]
    fn a_scene_the_host_names_is_fetched_checked_and_offered_to_the_page() {
        let (mut client, host) = visitor();
        let (small, large) = two_blobs();
        let manifest = three_entities(&small, &large);
        // At this rate the host sends the small blob and the start of the large one at once, and
        // the rest of the large one a second later.
        let mut serving = Host::new(&client, &host, 16 * 1024);
        let scene = serving.content.set_scene(&manifest, vec![small.clone(), large.clone()], T as u64);
        let scene = scene.expect("the host holds what the manifest lists");

        let first = serving.carry(&mut client, T, |_| {});
        assert_eq!(first[0], ("scene-known", host.clone(), hex(&scene.hash)));
        assert!(first.contains(&("blob-ready", host.clone(), hex(&name(&small).hash))), "{first:?}");
        assert!(!first.iter().any(|(kind, ..)| *kind == "scene-complete"), "{first:?}");
        // The page is offered the scene as the manifest has it. Only the entity whose blueprint
        // needs the small blob alone is ready: the others each wait for the large one, be it to
        // draw them or for their code to read.
        let offered = client.scene(&host).expect("the scene is known");
        assert_eq!(offered.manifest(), hex(&scene.hash));
        assert_eq!(offered.blobs(), [hex(&name(&small).hash), hex(&name(&large).hash)]);
        assert_eq!(offered.blueprint_count(), 3);
        assert_eq!(offered.blueprint_blobs(0), Some(vec![0]));
        assert_eq!(offered.blueprint_blobs(1), Some(vec![1, 0]));
        assert_eq!(offered.blueprint_blobs(2), Some(vec![0, 1]));
        assert_eq!(offered.blueprint_blobs(3), None);
        assert_eq!(offered.entity_ids(), [3, 8, 9]);
        assert_eq!(offered.entity_blueprints(), [0, 1, 2]);
        let floats: Vec<f32> = manifest.entities.iter().flat_map(entity_to_floats).collect();
        assert_eq!(offered.entity_floats(), floats);
        assert_eq!(offered.entity_params(1), Some(vec![9, 9]));
        assert_eq!(offered.entity_params(2), Some(vec![]));
        assert_eq!(offered.entity_params(3), None);
        assert_eq!(offered.entities_ready(), [1, 0, 0]);
        assert_eq!(client.entities_ready(&host), Some(vec![1, 0, 0]));
        assert_eq!(client.held(&hex(&name(&small).hash)), Some(&small[..]));
        assert_eq!(client.held(&hex(&name(&large).hash)), None, "a blob is offered whole or not at all");

        let mut rest = Vec::new();
        for second in 1..=4 {
            rest.extend(serving.carry(&mut client, T + 1000.0 * f64::from(second), |_| {}));
        }
        assert!(rest.contains(&("blob-ready", host.clone(), hex(&name(&large).hash))), "{rest:?}");
        assert_eq!(rest.last(), Some(&("scene-complete", host.clone(), String::new())));
        assert_eq!(client.entities_ready(&host), Some(vec![1, 1, 1]));
        assert_eq!(client.held(&hex(&name(&large).hash)), Some(&large[..]));
        assert_eq!(client.scene(&host).expect("the scene stands").entities_ready(), [1, 1, 1]);
    }

    #[test]
    fn the_progress_of_a_scene_is_its_blobs_and_bytes_held_and_in_all() {
        let (mut client, host) = visitor();
        let (small, large) = two_blobs();
        let known = manifest_delivered(&mut client, &host, &three_entities(&small, &large));
        let progress: Vec<Progress> = known.iter().filter_map(|output| output.progress).collect();
        let bytes_total = (small.len() + large.len()) as u64;
        assert_eq!(progress, [Progress { blobs: 0, blobs_total: 2, bytes: 0, bytes_total }]);
        assert_eq!(progress_numbers(progress[0]), [0.0, 2.0, 0.0, bytes_total as f64]);

        // The small blob arrives: it is asked for first, with request 1.
        client.link_blob(&host, &PeerBlob::Chunk { id: 1, index: 0, data: small.clone() }.encode(), T);
        let after = outputs(&mut client);
        let kinds: Vec<&str> = after.iter().map(|output| output.kind).collect();
        assert_eq!(kinds, ["blob-ready", "scene-progress"]);
        assert_eq!(after[1].progress, Some(Progress { blobs: 1, blobs_total: 2, bytes: 100, bytes_total }));
    }

    #[test]
    fn a_corrupted_chunk_closes_the_link_and_nothing_of_its_blob_is_offered() {
        let (mut client, host) = visitor();
        let (small, large) = two_blobs();
        let manifest = three_entities(&small, &large);
        let mut serving = Host::new(&client, &host, 1024 * 1024);
        serving.content.set_scene(&manifest, vec![small.clone(), large.clone()], T as u64).expect("the host holds it");

        // One bit of the large blob's second chunk is flipped on the way.
        let flip = |bytes: &mut Vec<u8>| {
            if let Ok(PeerBlob::Chunk { index: 1, .. }) = PeerBlob::decode(bytes) {
                *bytes.last_mut().expect("a chunk has bytes") ^= 1;
            }
        };
        let seen = serving.carry(&mut client, T, flip);

        let kinds: Vec<&str> = seen.iter().map(|(kind, ..)| *kind).collect();
        let closed = kinds.iter().position(|kind| *kind == "close-link").expect("the link is closed");
        assert_eq!(seen[closed].1, host);
        // The page hears the rest as for any link that ends: the peer left, and its scene is gone.
        assert_eq!(kinds[closed..], ["close-link", "peer-left", "scene-gone"]);
        assert!(!kinds.contains(&"scene-complete"));
        assert!(client.scene(&host).is_none());
        assert_eq!(client.entities_ready(&host), None);
        assert_eq!(client.held(&hex(&name(&large).hash)), None);
        // What passed its check before that is kept.
        assert_eq!(client.held(&hex(&name(&small).hash)), Some(&small[..]));
    }

    #[test]
    fn the_blob_channel_is_ignored_before_the_peers_hello_and_bytes_that_do_not_decode_close_the_link_after_it() {
        let mut client = web_client();
        sign_in(&mut client, 1);
        let near = bubble(HOST, [10, 10]);
        let host = peer_hex(&near);
        let introduced = PeerUpdate { peer: near.host, identity: near.owner, receive: true, send: true };
        frame(&mut client, NodeToClient::Peers { updates: vec![introduced], gone: vec![] }, T);
        client.link_opened(&host, T);
        events(&mut client);

        client.link_blob(&host, &[0xff; 4], T);
        assert_eq!(events(&mut client), [], "nothing is read before the Hello");

        client.link_reliable(&host, &PeerReliable::Hello { cert: device(HOST).cert }.encode(), T);
        let joined = events(&mut client);
        assert!(joined.iter().any(|(kind, ..)| *kind == "peer-joined"), "{joined:?}");
        client.link_blob(&host, &[0xff; 4], T);
        let kinds: Vec<&str> = events(&mut client).iter().map(|(kind, ..)| *kind).collect();
        assert_eq!(kinds, ["close-link", "peer-left"]);
    }

    #[test]
    fn the_client_asks_for_blobs_only_while_the_page_reports_the_queue_at_or_under_the_mark() {
        let (mut client, host) = visitor();
        let (small, large) = two_blobs();
        let manifest = three_entities(&small, &large);
        let encoded = manifest.encode().expect("the manifest is valid");
        let mark = WebClient::blob_low_mark();
        assert_eq!(mark, ContentConfig::default().backlog_high_bytes);

        named(&mut client, &host, Some(name(&encoded)), T);
        assert_eq!(blob_messages(&outputs(&mut client)).len(), 1, "the manifest is asked for");
        // The page has sent that and says the channel is one byte over the mark.
        client.link_blob_queued(&host, mark + 1, T);
        client.link_blob(&host, &PeerBlob::Chunk { id: 0, index: 0, data: encoded }.encode(), T);
        let known = outputs(&mut client);
        assert_eq!(known[0].kind, "scene-known");
        assert_eq!(blob_messages(&known), [], "the scene is known, and nothing is asked for it yet");

        // The channel says its queue has run low, and the page reports it at the mark. One
        // request fits: with it the client counts the queue over the mark again.
        let (small, large) = (name(&small), name(&large));
        client.link_blob_queued(&host, mark, T);
        assert_eq!(blob_messages(&outputs(&mut client)), [PeerBlob::Get { id: 1, blob: small, first: 0 }]);
        // The page has sent it and reports what the channel really holds, which lets the rest go.
        client.link_blob_queued(&host, 0, T);
        assert_eq!(
            blob_messages(&outputs(&mut client)),
            [PeerBlob::GetHashes { id: 2, blob: large }, PeerBlob::Get { id: 3, blob: large, first: 0 }]
        );
    }

    #[test]
    fn a_scene_that_is_refused_says_why_and_offers_nothing() {
        let (mut client, host) = visitor();
        // Three blobs of the largest size are more than a tab holds for one bubble. They are
        // only named: a scene is refused before any of its blobs is asked for.
        let blobs: Vec<BlobRef> = (0..3).map(|n| BlobRef { hash: [n; 32], len: MAX_BLOB_LEN }).collect();
        let manifest = Manifest { blobs, blueprints: vec![], entities: vec![] };
        let refused = manifest_delivered(&mut client, &host, &manifest);
        let seen: Vec<(&str, &str)> = refused.iter().map(|output| (output.kind, output.text.as_str())).collect();
        let why = format!(
            "the scene's blobs are {} bytes, over the budget of {SCENE_BUDGET_BYTES}",
            3 * u64::from(MAX_BLOB_LEN)
        );
        assert_eq!(seen, [("scene-refused", why.as_str())]);
        assert!(client.scene(&host).is_none());

        // A manifest that cannot be is refused without a question asked, and a refusal takes
        // nothing from the link: the next scene the host names is taken like any other.
        named(&mut client, &host, Some(BlobRef { hash: [7; 32], len: 0 }), T);
        let refused = outputs(&mut client);
        let seen: Vec<(&str, &str)> = refused.iter().map(|output| (output.kind, output.text.as_str())).collect();
        assert_eq!(seen, [("scene-refused", "a manifest cannot be 0 bytes long")]);
        let (small, large) = two_blobs();
        let encoded = three_entities(&small, &large).encode().expect("the manifest is valid");
        named(&mut client, &host, Some(name(&encoded)), T);
        assert_eq!(blob_messages(&outputs(&mut client)), [PeerBlob::Get { id: 1, blob: name(&encoded), first: 0 }]);

        // A refusal also takes away the scene that was known before it.
        client.link_blob(&host, &PeerBlob::Chunk { id: 1, index: 0, data: encoded }.encode(), T);
        assert_eq!(outputs(&mut client)[0].kind, "scene-known");
        assert!(client.scene(&host).is_some());
        named(&mut client, &host, Some(BlobRef { hash: [7; 32], len: 0 }), T);
        assert!(outputs(&mut client).iter().any(|output| output.kind == "scene-refused"));
        assert!(client.scene(&host).is_none());
        assert_eq!(client.entities_ready(&host), None);
    }

    #[test]
    fn a_visit_that_ends_takes_the_scene_from_the_page_and_a_host_that_empties_its_bubble_does_too() {
        let (mut client, host) = visitor();
        let (small, large) = two_blobs();
        let manifest = three_entities(&small, &large);
        let known = manifest_delivered(&mut client, &host, &manifest);
        assert_eq!(known[0].kind, "scene-known");
        assert!(client.scene(&host).is_some());

        // The host says its bubble is empty.
        named(&mut client, &host, None, T);
        let gone = outputs(&mut client);
        assert_eq!(gone.last().map(|output| output.kind), Some("scene-gone"));
        assert!(client.scene(&host).is_none());

        // It names the scene again, which the client still holds the manifest of, and the node
        // ends the visit.
        named(&mut client, &host, Some(name(&manifest.encode().expect("the manifest is valid"))), T);
        assert_eq!(outputs(&mut client)[0].kind, "scene-known");
        frame(&mut client, NodeToClient::VisitEnded { host: device(HOST).key.public() }, T + 1.0);
        let kinds: Vec<&str> = events(&mut client).iter().map(|(kind, ..)| *kind).collect();
        assert!(kinds.contains(&"visit-over") && kinds.contains(&"scene-gone"), "{kinds:?}");
        assert!(client.scene(&host).is_none());
        assert_eq!(client.entities_ready(&host), None);
    }

    #[test]
    fn a_link_that_closes_takes_the_scene_with_it_and_the_link_after_it_starts_afresh() {
        let (mut client, host) = visitor();
        let (small, large) = two_blobs();
        let manifest = three_entities(&small, &large);
        assert_eq!(manifest_delivered(&mut client, &host, &manifest)[0].kind, "scene-known");

        client.link_closed(&host, T);
        let kinds: Vec<&str> = events(&mut client).iter().map(|(kind, ..)| *kind).collect();
        assert!(kinds.contains(&"peer-left") && kinds.contains(&"scene-gone"), "{kinds:?}");
        assert!(client.scene(&host).is_none());

        // The client opens the link again after a while. What the host named on the old link is
        // forgotten with it, and the requests of the new one count from 0 again. The manifest
        // is still held, so naming it is enough for the scene to be known.
        client.tick(T + 2_000.0);
        client.link_opened(&host, T + 2_000.0);
        client.link_reliable(&host, &PeerReliable::Hello { cert: device(HOST).cert }.encode(), T + 2_000.0);
        let joined = outputs(&mut client);
        assert!(joined.iter().any(|output| output.kind == "peer-joined"));
        assert!(!joined.iter().any(|output| output.kind == "scene-known" || output.kind == "send-blob"));
        named(&mut client, &host, Some(name(&manifest.encode().expect("the manifest is valid"))), T + 2_000.0);
        let again = outputs(&mut client);
        assert_eq!(again[0].kind, "scene-known");
        assert_eq!(blob_messages(&again)[0], PeerBlob::Get { id: 0, blob: name(&small), first: 0 });
    }

    #[test]
    fn a_host_that_delivers_nothing_is_reported_when_the_content_machines_time_is_up() {
        let (mut client, host) = visitor();
        let timeout = f64::from(ContentConfig::default().request_timeout_ms);
        named(&mut client, &host, Some(BlobRef { hash: [7; 32], len: 500 }), T);
        assert_eq!(blob_messages(&outputs(&mut client)).len(), 1);
        assert!(client.next_deadline().is_some_and(|at| at <= T + timeout));

        client.tick(T + timeout - 1.0);
        let early = outputs(&mut client);
        assert!(!early.iter().any(|output| output.kind == "scene-stalled" || output.kind == "send-blob"));
        client.tick(T + timeout);
        let late = outputs(&mut client);
        let stalled: Vec<&Output> = late.iter().filter(|output| output.kind == "scene-stalled").collect();
        assert_eq!(stalled.len(), 1);
        assert_eq!(stalled[0].peer, host);
        assert_eq!(blob_messages(&late), [PeerBlob::Cancel { id: 0 }], "the request is given up");
    }

    #[test]
    fn the_next_deadline_is_the_earlier_of_the_two_state_machines() {
        // A client that is not signed in has nothing due. Its content machine is made to host
        // here, which no page can ask of it, because a machine that only visits has nothing due
        // sooner than the client's own next pose.
        let mut client = web_client();
        assert_eq!(client.next_deadline(), None);
        let small = bytes(1, 100);
        // More than the upload rate lets through at once.
        let large = bytes(2, 12 * BLOB_CHUNK_LEN);
        let peer = device(HOST).key.public();
        let now = T as u64;
        client.content.set_scene(&three_entities(&small, &large), vec![small, large.clone()], now).expect("it is held");
        client.content.peer_joined(peer, now);
        client.content.visitor_joined(peer, now);
        client.content.blob_received(peer, &PeerBlob::GetHashes { id: 0, blob: name(&large) }.encode(), now);
        client.content.blob_received(peer, &PeerBlob::Get { id: 1, blob: name(&large), first: 0 }.encode(), now);
        // The peer's channel takes everything at once, so only the rate holds the machine back.
        for _ in 0..12 {
            client.content.blob_backlog(peer, 0, now);
        }
        let due = client.content.next_deadline_ms().expect("the machine waits for its upload to earn the next chunk");
        assert!(due > now);
        assert_eq!(client.next_deadline(), Some(due as f64));
    }

    #[test]
    fn with_both_state_machines_waiting_the_next_deadline_is_the_sooner_whichever_of_them_has_it() {
        // A visitor with a request open: the content machine waits out the request's time, and
        // the client has something of its own due long before that.
        let (mut client, host) = visitor();
        named(&mut client, &host, Some(BlobRef { hash: [7; 32], len: 500 }), T);
        assert_eq!(blob_messages(&outputs(&mut client)).len(), 1);
        let timeout = u64::from(ContentConfig::default().request_timeout_ms);
        let of_client = client.client.next_deadline_ms().expect("a client that announces has the next one due");
        assert_eq!(client.content.next_deadline_ms(), Some(T as u64 + timeout));
        assert!(of_client < T as u64 + timeout, "the client's time is the sooner here: {of_client}");
        assert_eq!(client.next_deadline(), Some(of_client as f64));

        // A client that has announced where it stands, whose content machine is made to host as
        // in the test above this one: the machine waits for its upload to earn the next chunk,
        // which is sooner than the client's next announcement.
        let mut client = web_client();
        sign_in(&mut client, 1);
        stand_at(&mut client, 8.0, 12.0, T);
        let small = bytes(1, 100);
        let large = bytes(2, 12 * BLOB_CHUNK_LEN);
        let peer = device(HOST).key.public();
        let now = T as u64;
        client.content.set_scene(&three_entities(&small, &large), vec![small, large.clone()], now).expect("it is held");
        client.content.peer_joined(peer, now);
        client.content.visitor_joined(peer, now);
        client.content.blob_received(peer, &PeerBlob::GetHashes { id: 0, blob: name(&large) }.encode(), now);
        client.content.blob_received(peer, &PeerBlob::Get { id: 1, blob: name(&large), first: 0 }.encode(), now);
        for _ in 0..12 {
            client.content.blob_backlog(peer, 0, now);
        }
        let of_content = client.content.next_deadline_ms().expect("the machine waits for its upload");
        let of_client = client.client.next_deadline_ms().expect("a client that announces has the next one due");
        assert!(of_content < of_client, "the content machine's time is the sooner here: {of_content}, {of_client}");
        assert_eq!(client.next_deadline(), Some(of_content as f64));
    }

    #[test]
    fn a_tab_runs_the_content_machine_on_its_own_two_budgets_and_on_nothing_else_of_its_own() {
        let config = content_config();
        assert_eq!(config.scene_budget_bytes, SCENE_BUDGET_BYTES);
        assert_eq!(config.cache_budget_bytes, CACHE_BUDGET_BYTES);
        let default = ContentConfig::default();
        assert_eq!(
            config,
            ContentConfig { scene_budget_bytes: SCENE_BUDGET_BYTES, cache_budget_bytes: CACHE_BUDGET_BYTES, ..default }
        );
        // The numbers the two constants' docs give: twice the largest blob for a bubble, less
        // than `mv-content` holds by itself, and 192 MiB with the bubbles a client visits at once.
        assert_eq!(SCENE_BUDGET_BYTES, 2 * u64::from(MAX_BLOB_LEN));
        assert!(SCENE_BUDGET_BYTES < default.scene_budget_bytes && CACHE_BUDGET_BYTES < default.cache_budget_bytes);
        let visited = ClientConfig::default().max_visits as u64;
        assert_eq!(visited * SCENE_BUDGET_BYTES + CACHE_BUDGET_BYTES, 192 * 1024 * 1024);
    }

    // ---- how much memory a fetched blob takes ----

    /// The system's allocator, counting for each thread what it holds and the most it has held,
    /// so that a test can say how much memory the client took while it ran. A test runs on a
    /// thread of its own, so the tests beside it do not show in its count.
    ///
    /// A block that is resized counts as the new block beside the old one until the old one is
    /// freed: that is what an allocator does when it cannot grow a block where it lies, and
    /// memory a tab has once grown into stays taken (see [`SCENE_BUDGET_BYTES`]).
    struct Counting;

    thread_local! {
        /// The bytes this thread has asked for and not given back.
        static HELD: Cell<isize> = const { Cell::new(0) };
        /// The most `HELD` has been since a test last set it.
        static MOST: Cell<isize> = const { Cell::new(0) };
    }

    /// Counts `taken` bytes more, then `freed` bytes fewer, for this thread. A thread that is
    /// ending has no count left to keep, and that is not an error.
    fn count(taken: usize, freed: usize) {
        let _ = HELD.try_with(|held| {
            let most = held.get() + taken as isize;
            held.set(most - freed as isize);
            let _ = MOST.try_with(|peak| peak.set(peak.get().max(most)));
        });
    }

    // The crate denies `unsafe` in what is written by hand; an allocator cannot be written
    // without it. This one only counts, and hands every call to the system's unchanged.
    #[allow(unsafe_code)]
    unsafe impl GlobalAlloc for Counting {
        unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
            count(layout.size(), 0);
            unsafe { System.alloc(layout) }
        }

        unsafe fn dealloc(&self, block: *mut u8, layout: Layout) {
            count(0, layout.size());
            unsafe { System.dealloc(block, layout) }
        }

        unsafe fn realloc(&self, block: *mut u8, layout: Layout, new_size: usize) -> *mut u8 {
            count(new_size, layout.size());
            unsafe { System.realloc(block, layout, new_size) }
        }
    }

    #[global_allocator]
    static COUNTING: Counting = Counting;

    #[test]
    fn a_blob_that_is_fetched_takes_little_more_memory_than_its_bytes_also_while_it_arrives() {
        // One byte over half the largest blob is the worst case for a buffer that doubles as it
        // grows: it would end at twice the blob's size, having held three times that on the way.
        // The largest blob is the worst case for what is held on the way alone.
        for len in [MAX_BLOB_LEN as usize / 2 + 1, MAX_BLOB_LEN as usize] {
            let (mut client, host) = visitor();
            let blob = bytes(3, len);
            let manifest = Manifest {
                blobs: vec![name(&blob)],
                blueprints: vec![Blueprint { render: 0, assets: vec![] }],
                entities: vec![],
            };
            let mut serving = Host::new(&client, &host, 64 * 1024 * 1024);
            serving.content.set_scene(&manifest, vec![blob], T as u64).expect("the host holds it");

            let before = HELD.get();
            MOST.set(before);
            let mut complete = false;
            for step in 0..400 {
                let seen = serving.carry(&mut client, T + 100.0 * f64::from(step), |_| {});
                complete = seen.iter().any(|(kind, ..)| *kind == "scene-complete");
                if complete {
                    break;
                }
            }
            assert!(complete, "the scene arrives");
            // What the host's side of the test holds meanwhile is counted too: messages on
            // their way, a small part of the blob at most.
            let (held, most) = ((HELD.get() - before) as usize, (MOST.get() - before) as usize);
            let allowed = len + len / 16;
            assert!(held <= allowed, "a blob of {len} bytes left the client holding {held}");
            assert!(most <= allowed, "a blob of {len} bytes had the client hold {most} while it arrived");
        }
    }

    #[test]
    fn an_entity_crosses_as_its_place_its_size_and_the_corners_of_its_box() {
        let (small, large) = two_blobs();
        let entity = &three_entities(&small, &large).entities[1];
        let floats = entity_to_floats(entity);
        assert_eq!(floats[0..3], [10.0, 0.5, 4.0]);
        assert_eq!(floats[3..7], [0.0, 0.6, 0.0, 0.8]);
        assert_eq!(floats[7], 2.0);
        assert_eq!(floats[8..11], [4.0, 1.0, 2.0]);
        // The box stands on the position: half its width to either side, all its height above.
        assert_eq!(floats[11..14], [8.0, 0.5, 3.0]);
        assert_eq!(floats[14..17], [12.0, 1.5, 5.0]);
    }

    #[test]
    fn a_peer_that_asks_this_client_for_a_blob_is_told_it_is_missing() {
        let (mut client, host) = visitor();
        let asked = PeerBlob::Get { id: 4, blob: BlobRef { hash: [7; 32], len: 500 }, first: 0 };
        client.link_blob(&host, &asked.encode(), T);
        assert_eq!(blob_messages(&outputs(&mut client)), [PeerBlob::Missing { id: 4 }]);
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
