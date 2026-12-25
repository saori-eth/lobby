//! The client state machines compiled to WebAssembly: for a browser tab, and for the host of a
//! block.
//!
//! This is `mv-client-core` and, beside it, `mv-content` behind one JavaScript-shaped surface and
//! nothing more. The page does the I/O the state machines cannot: it holds the WebSocket to each
//! node and the WebRTC connection to each peer, feeds what arrives into a [`WebClient`], and
//! carries out each [`Output`] it polls. Messages cross as encoded bytes, so the page never needs
//! to know the wire format.
//!
//! A block's host that runs outside a browser, in Node, loads the same build and drives it in the
//! same way (see *Hosting*). Where these docs say the page, they mean whichever program drives
//! the client.
//!
//! Peers are named by their key as 64 lowercase hex digits, which JavaScript can use as a map key,
//! and blobs by their name the same way. Every time is Unix milliseconds, as `Date.now()` gives it.
//!
//! # Content
//!
//! The client owns the links and the visits, and `mv-content` fetches and checks what is in the
//! blocks the client visits (see *How to drive it* in the `mv-content` docs). A [`WebClient`]
//! drives the content machine itself, as `mv-content` asks of every driver: each event of the
//! client that the content machine is told of goes to it, and what it wants of the client (a link
//! closed for breaking the rules of the `blob` channel) goes back. So the two always agree on who
//! is joined and what is visited, and the page hears of content only through outputs: a scene is
//! known, how much of it has arrived, it is refused or gone (see the table on [`Output`]). The
//! page then asks for the scene itself with [`WebClient::scene`], which is one program: the box
//! it is written for, its files by their paths and the blob of each. A blob's bytes it asks for
//! with [`WebClient::blob`]. Once `scene-complete` has come the client holds every file, and
//! the page can run the program.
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
//! A page that can keep blobs for longer than it lives says so when it makes the client
//! ([`ClientOptions::set_recall_wait_ms`]), and carries out four more kinds of output (see *A store
//! that outlives the machine* in the `mv-content` docs): `recall-blobs`, which it answers for each
//! blob with [`WebClient::recalled`], `keep-blob`, `used-blob` and `drop-blob`. Each names the owner
//! of the block it is about, which is the identity the host's certificate proved as its link opened:
//! it is known before any blob of that host is spoken of, and neither the host nor a node can name
//! somebody else. The page must keep apart what it keeps, in two ways, since a host sees what it is
//! asked for and could read the rest from what it is not asked for:
//!
//! * **by the owner.** What is kept for one is never given for another, or a host that listed
//!   another block's files would learn who has been there;
//! * **by the person the page acts for** ([`WebClient::id`]). A host that had served somebody files
//!   made for them alone would know them again as somebody else.
//!
//! A page that can fetch over HTTPS from any address says so too ([`ClientOptions::set_downloads`]), and
//! carries out `download-blobs` and `leave-downloads` (see *Blobs that are had elsewhere too* in the `mv-content`
//! docs): it reports how much of a blob has come with [`WebClient::downloading`] and what came of it with
//! [`WebClient::downloaded`]. A standalone host that serves its files so names the address with
//! [`WebClient::set_files_address`], and [`WebClient::served_blob`] gives what it may serve there.
//!
//! A client that hosts a block serves its visitors on the same channel, and what it serves
//! leaves as `send-blob` outputs like its own requests (see *Hosting*). A client with no scene
//! of its own in force and no files of its person's has nothing to serve: a peer that asks it for a blob is
//! answered that it is missing.
//!
//! # A person's files
//!
//! What a person looks like and what they ride may take more than fits in what they say of themselves
//! ([`WebClient::set_about`]). Each is then a file of its own, `avatar` of up to `mv_proto::MAX_AVATAR_FILE_LEN` bytes,
//! 65,536, and `mount` of up to `mv_proto::MAX_MOUNT_FILE_LEN`, 4,096. They go from each page to the others on the
//! links between them, which is the only way for a mount:
//!
//! * the page hands its own person's over with [`WebClient::set_person_file`], and then names them to the others, by
//!   the name that returned and the length, in the statement: the client does not read either;
//! * it asks for somebody else's with [`WebClient::want_person_file`] once their statement has named one, and hears
//!   what came of it as `person-file` or `person-file-missed`. The bytes have been checked against the name.
//!
//! All peers together are sent no more of them in a second than [`ClientOptions::set_upload_bytes_per_s`], every
//! mount before any avatar.
//!
//! An avatar is held by two of the world's nodes as well, if they hold any (*Avatar files* in the `mv-client-core`
//! docs), so that its person's page need not send it to everybody. The page hands it over once more, with
//! [`WebClient::set_avatar`], and names it to the others at `avatar-ready`. Whoever wants it asks the nodes first
//! ([`WebClient::want_avatar`]), and the person when they give nothing (`avatar-missed`) or take long.
//!
//! # Hosting
//!
//! A client can host a block: claim a box of ground, and serve what is in it to the peers that
//! visit. Nothing in it depends on where the client runs. It is made for a host that runs for
//! weeks in Node on the build a tab loads, so that a block is served by the same state machines
//! a tab visits it with. Such a host makes its client with [`WebClient::with_options`] and
//! [`ClientOptions::host`], which differ from a tab's values in three things: the host visits no
//! block itself, it holds as much as `mv-content` holds by itself and not the little a tab does,
//! and its certificate lasts 30 days ([`HOST_CERT_LIFETIME_MS`]) where a tab's lasts one.
//!
//! * **Claiming.** [`WebClient::claim`] says which box, and the client keeps that claim standing
//!   from then on, also across a node that is lost and comes back (see *Hosting* in the
//!   `mv-client-core` docs). A claim goes to the two nodes that arbitrate the district of the box
//!   ([`district_nodes`]), so the world's list of nodes has to be set before it
//!   ([`WebClient::set_world`]). The block is live while either holds it, and the outputs
//!   `block-live`, `block-refused` and `block-suspended` say how that goes. What happens at one of the
//!   two while the other holds the block no output tells of: [`WebClient::hosting`] says which of
//!   them do. With one of the two down it takes about ten
//!   seconds until a new claim is live. A node keeps a claim for as long as the client announces, and
//!   the client announces once it has a pose ([`WebClient::set_pose`]): a host needs one,
//!   wherever its avatar is.
//! * **The scene.** [`pack_program`] makes the manifest of a program from its files, and
//!   [`WebClient::set_scene`] puts that manifest and its blobs in force as what is in the block.
//!   [`WebClient::clear_scene`] takes them out. The scene does not depend on the claim: it can
//!   be set before the block is live, and it stays in force while the claim is suspended and
//!   after it is released. A manifest declares the box its program is written for, and a host
//!   claims a block of exactly that box.
//! * **Visitors.** `visitor-joined` and `visitor-left` say who they are as the first node admits them
//!   and the last lets them go, and [`WebClient::visitors`] lists them. The client names the scene in
//!   force to each visitor once its link is joined, and to all of them when the scene changes,
//!   and it answers their requests for the manifest and its blobs. All of that leaves as
//!   `send-reliable` and `send-blob` outputs, which the page carries as it does for any link, so
//!   serving needs no call of its own.
//! * **Limits.** Each node admits no more visitors than the claim allows (`max_visitors` of
//!   [`WebClient::claim`]; claiming the same box again with another number changes it). The two do not
//!   talk to each other, so together they may admit a few more. All
//!   visitors together are sent no more bytes of blobs in a second than the upload rate the
//!   client was made with ([`ClientOptions::set_upload_bytes_per_s`]).
//!
//! # Programs
//!
//! A block's program runs at the block's host and at each of its visitors, and the two talk in
//! payloads that only the engine beside the client reads
//! (`mv_proto::PeerReliable::Program`). The client carries them, in a tab and at a host alike:
//!
//! * [`WebClient::send_program`] takes a payload for a peer and answers in one word whether it
//!   was taken. It is taken only for a peer that is joined and the other end of a visit: a
//!   visitor of the block this client hosts, or the host of a block this client is a visitor
//!   of.
//! * What is taken leaves as `send-reliable` outputs, which the page sends on the `ctl` channel
//!   like every other, in the order it polls them. As much as the protocol's two rates allow
//!   leaves at once and the rest waits in the client for a later [`WebClient::tick`], which
//!   [`WebClient::next_deadline`] counts in. So the page hands over what the program says when
//!   it says it, and keeps no queue and no clock for it.
//! * A payload such a peer sent arrives as a `peer-program` output, whose `bytes` are the
//!   payload as the other end handed it over.
//!
//! Who may send whom a payload, the order payloads keep with each other and with a change of
//! the scene, what is lost when a link closes or a visit ends, and what becomes of a peer that
//! sends too much are the rules of `mv-client-core`: see *Programs* in its docs. The client
//! keeps all of them, so the page has none to keep.
//!
//! What a program says all the time, and what only the newest counts of, goes as a *section*
//! behind the avatar's pose instead ([`WebClient::set_section`]): up to 888 bytes, which may be
//! lost like the pose itself. A peer's arrives as a `peer-section` output, right after the
//! `peer-pose` it came with. See *Sections* in the docs of `mv-client-core`.
//!
//! # The world's list of nodes
//!
//! The page says which nodes make up the world, and which areas it hands to some of them, with
//! [`WebClient::set_world`]. The client needs the list to know whose word about a block counts: with it,
//! a block listed by a node that is neither the first nor the second to arbitrate the district of its box
//! ([`district_nodes`], or [`district_nodes_in`] in a world with areas) is dropped, so one bad node cannot
//! redraw the world's blocks or draw every visit to itself (see *Whose word about a block counts* in the
//! `mv-client-core` docs). So is a block that breaks the rules of its district. With no list set the
//! client cannot tell, and takes every block a node lists. A page that is given the nodes to connect to
//! takes them to be the whole list, as `tools/bot` does.
//!
//! The page keeps connected the nodes [`WebClient::wanted_nodes`] names, and asks again every second or
//! so: it connects to one that is named and closes the connection to one that has not been named for 30
//! seconds, and reports that with [`WebClient::node_disconnected`]. In a world with no areas every node
//! of the list is named, wherever the avatar is. In one with areas they are the nodes of the ground
//! around the avatar and of the previews it watches, and those of its own block and its visits (see
//! *Areas, and which nodes to connect to* in the `mv-client-core` docs).
//!
//! An area crosses as numbers and strings, in four lists that go together (see [`WebClient::set_world`]),
//! the same for [`world_error`], which says what is wrong with a world before it is set, and for
//! [`district_nodes_in`].
//!
//! The list may change at any time, and everybody in the world takes it at a moment of their own. The
//! page connects to a node that is new on it and leaves the connection to one that is off it alone: the
//! client ends that itself once it can do without, some minutes later, with a `node-lost` that says
//! `removed`. Until then a block of the client's own stays live, and visits and links go on. A node that
//! is off the list stays among [`WebClient::wanted_nodes`] until then. See *When the world's list of
//! nodes changes* in the `mv-client-core` docs.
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

use std::collections::{BTreeMap, VecDeque};

use mv_client_core::{
    Client, ClientConfig, ClientEvent, ClientOutput, NodeLostReason, NodeSlot, ProgramSend, Said, Sight, VisitDistance,
    VisitStatus,
};
use mv_content::{Content, ContentConfig, ContentEvent, ContentOutput, Progress, StoreRequest};
use mv_proto::mv_identity::{Bytes32, DeviceCert, DeviceIdentity, DeviceKey, DevicePublicKey, IdentityId, RootKey};
use mv_proto::{
    Area, BlobRef, BlockBounds, ClaimRefusal, District, GroundRules, Look, MAX_BLOB_LEN, MAX_PROGRAM_FILES,
    MAX_PROGRAM_PAYLOAD_LEN, Manifest, ManifestError, Message, NodeId, NodeToClient, PeerDatagram, PeerKey,
    PeerReliable, PersonFile, Pose, ProgramFile, SkylineTile, Transform, VisitRefusal, World, WorldError,
};
use wasm_bindgen::prelude::*;

/// How many floats a pose crosses as. See the crate docs for the layout.
pub const POSE_FLOATS: usize = 29;

/// How many numbers each person of a `crowd` output takes in [`Output::crowd`]: the node's number for them,
/// where their feet are (x, y, z), their velocity in metres a second (x, y, z) and the two bytes of their
/// identity the colours of an avatar are taken from, each 0 to 255.
pub const CROWD_NUMBERS: usize = 9;

/// The most bytes of blobs a tab holds for one block (`ContentConfig::scene_budget_bytes`): a
/// scene whose blobs add up to more is refused before any of them is fetched. A valid manifest
/// lists at most that many (`mv_proto::MAX_PROGRAM_LEN`), so no scene is refused for this budget
/// as it stands: it is the bound that counts for a client that is made with less
/// ([`ClientOptions::set_scene_budget_bytes`]). A tab cannot give memory back once this module
/// has grown into it, and a phone closes a tab that takes much.
///
/// The budgets count the bytes of blobs. They bound the tab's memory only if a blob takes no
/// more memory than its bytes, also while it arrives: `mv-content` has to make room for a blob
/// once, from the length its name declares. Room that grew with the chunks by doubling would
/// end at up to twice the blob's bytes and, each time it moved, hold the old and the new
/// together: three times the blob's bytes. A test of this crate fetches a blob through the
/// client and holds `mv-content` to that.
pub const SCENE_BUDGET_BYTES: u64 = 64 * 1024 * 1024;

/// How many bytes of blobs a tab keeps beyond the scenes of the blocks it visits
/// (`ContentConfig::cache_budget_bytes`), for the reason given on [`SCENE_BUDGET_BYTES`]. With
/// the four blocks a client visits at once (`ClientConfig::max_visits`), the two budgets allow
/// the blobs the scenes list and the cache 320 MiB together, if all four are as large as a block
/// can be, and the four manifests at most `mv_proto::MAX_MANIFEST_LEN` each besides. A page
/// fetches a block's files at its door alone, so it holds one such block, and what the cache
/// keeps of the ones before it.
pub const CACHE_BUDGET_BYTES: u64 = 64 * 1024 * 1024;

/// How many bytes of blobs a tab sends in a second to everybody together (`ContentConfig::upload_bytes_per_s`): of
/// its person's files, which is all it serves. It is one megabit, so that poses and voices keep the larger part of a
/// home's upload, and so that a node which relays the links of a crowd is not sent more than it takes of one peer.
/// Thirty people who come at once have a mount of 4 kB within a second, and then an avatar of 18 kB within five.
pub const UPLOAD_BYTES_PER_S: u32 = 128 * 1024;

/// How long the device certificate of a tab is valid, counted from when its client is made: one
/// day. A tab that is open for longer is loaded again, and its client made anew, before then.
const CERT_LIFETIME_MS: u64 = 24 * 60 * 60 * 1000;

/// How long the device certificate of a block's host is valid, counted from when its client is
/// made: 30 days ([`ClientOptions::host`]). A host runs for weeks without being started again,
/// and a certificate that has run out is refused from then on by every node the host signs in
/// to and by every peer whose link to it opens: no new visitor would be served, and the block
/// would be lost with the next node connection that ends. A host that is started again makes a
/// new certificate, and [`WebClient::certificate_expires`] says when the one in use runs out.
pub const HOST_CERT_LIFETIME_MS: u64 = 30 * 24 * 60 * 60 * 1000;

/// What a [`WebClient`] is made with, where a tab and a block's host differ:
/// [`ClientOptions::new`] gives a tab's values and [`ClientOptions::host`] a host's, and the
/// setters change one value at a time. [`WebClient::with_options`] reads the options once, when
/// the client is made: a change made to them afterwards changes nothing in that client.
///
/// A number given to a setter that counts bytes or milliseconds is taken as a whole count: its
/// fraction is dropped, one that is negative or not a number counts as 0, and one that is too
/// large as the largest there is.
#[wasm_bindgen]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ClientOptions {
    /// `ClientConfig::max_visits`.
    max_visits: u32,
    /// `ContentConfig::upload_bytes_per_s`.
    upload_bytes_per_s: u32,
    /// `ContentConfig::scene_budget_bytes`.
    scene_budget_bytes: u64,
    /// `ContentConfig::cache_budget_bytes`.
    cache_budget_bytes: u64,
    /// `ContentConfig::recall_wait_ms`.
    recall_wait_ms: u32,
    /// How long the device certificate is valid, counted from when the client is made.
    cert_lifetime_ms: u64,
    /// Whether a person is at the client.
    person: bool,
    direct_host: bool,
    /// Whether the page fetches blobs over HTTPS.
    downloads: bool,
}

#[wasm_bindgen]
impl ClientOptions {
    /// The values of a tab, which are those [`WebClient::new`] uses: it visits up to four blocks
    /// within a metre of its avatar, holds [`SCENE_BUDGET_BYTES`] for one block and
    /// [`CACHE_BUDGET_BYTES`] beyond the blocks it visits, sends [`UPLOAD_BYTES_PER_S`] of its person's files, and has
    /// a certificate for one day.
    #[wasm_bindgen(constructor)]
    pub fn new() -> ClientOptions {
        ClientOptions {
            max_visits: ClientConfig::default().max_visits as u32,
            upload_bytes_per_s: UPLOAD_BYTES_PER_S,
            scene_budget_bytes: SCENE_BUDGET_BYTES,
            cache_budget_bytes: CACHE_BUDGET_BYTES,
            recall_wait_ms: ContentConfig::default().recall_wait_ms,
            cert_lifetime_ms: CERT_LIFETIME_MS,
            person: true,
            direct_host: false,
            downloads: false,
        }
    }

    /// The values of a block's host (see *Hosting* in the crate docs). It visits no block, so it
    /// asks no node for a visit and fetches nothing. It holds what `mv-content` holds by itself
    /// (`ContentConfig::default`), which is more than a tab does: a host is not in a tab, and
    /// the scene it serves is held whatever the budgets are. It sends what it serves at the rate
    /// `mv-content` sets by itself, and its certificate lasts [`HOST_CERT_LIFETIME_MS`]. No person is at it, so it
    /// is never on the street (`mv_proto::Rooms`): it is introduced to who is in its block and to its visitors.
    pub fn host() -> ClientOptions {
        let content = ContentConfig::default();
        ClientOptions {
            max_visits: 0,
            upload_bytes_per_s: content.upload_bytes_per_s,
            scene_budget_bytes: content.scene_budget_bytes,
            cache_budget_bytes: content.cache_budget_bytes,
            recall_wait_ms: content.recall_wait_ms,
            cert_lifetime_ms: HOST_CERT_LIFETIME_MS,
            person: false,
            direct_host: false,
            downloads: false,
        }
    }

    /// Options for mv-host. A browser hosting a folder uses host() instead.
    pub fn standalone() -> ClientOptions {
        ClientOptions { direct_host: true, ..Self::host() }
    }

    /// The most blocks the client visits at once, the nearest ones
    /// (`ClientConfig::max_visits`). With 0 it visits none, and with more than
    /// `mv_proto::MAX_VISITS` it visits that many.
    #[wasm_bindgen(setter)]
    pub fn set_max_visits(&mut self, max_visits: u32) {
        self.max_visits = max_visits;
    }

    /// How many bytes of blobs the client sends in a second to all the visitors of its block, or to all who fetch its
    /// person's files, together (`ContentConfig::upload_bytes_per_s`). A host sets it below what its upload
    /// carries, so that poses keep their share. 0 counts as 1.
    #[wasm_bindgen(setter)]
    pub fn set_upload_bytes_per_s(&mut self, bytes: u32) {
        self.upload_bytes_per_s = bytes;
    }

    /// How long the device certificate is valid, in milliseconds counted from the time the
    /// client is made at. Nodes and peers refuse the client once it has run out.
    #[wasm_bindgen(setter)]
    pub fn set_cert_lifetime_ms(&mut self, lifetime_ms: f64) {
        self.cert_lifetime_ms = lifetime_ms as u64;
    }

    /// The most bytes of blobs the client holds for one block it visits
    /// (`ContentConfig::scene_budget_bytes`): a scene whose blobs add up to more is refused.
    #[wasm_bindgen(setter)]
    pub fn set_scene_budget_bytes(&mut self, bytes: f64) {
        self.scene_budget_bytes = bytes as u64;
    }

    /// How many bytes of blobs the client keeps beyond the scenes in force: its own, and those
    /// of the blocks it visits (`ContentConfig::cache_budget_bytes`).
    #[wasm_bindgen(setter)]
    pub fn set_cache_budget_bytes(&mut self, bytes: f64) {
        self.cache_budget_bytes = bytes as u64;
    }

    /// Says that the page keeps blobs for longer than it lives, and how long it may take to say
    /// what it keeps before the client asks the host (`ContentConfig::recall_wait_ms`). 0, which is
    /// what a tab and a host begin with, says that it keeps none: it is never asked.
    #[wasm_bindgen(setter)]
    pub fn set_recall_wait_ms(&mut self, wait_ms: u32) {
        self.recall_wait_ms = wait_ms;
    }

    /// Says whether the page fetches blobs over HTTPS where a host offers them (see *Content* in the crate
    /// docs). A tab and a host begin with no: everything is then asked for on the links.
    #[wasm_bindgen(setter)]
    pub fn set_downloads(&mut self, downloads: bool) {
        self.downloads = downloads;
    }
}

impl Default for ClientOptions {
    /// A tab's values: [`ClientOptions::new`].
    fn default() -> Self {
        Self::new()
    }
}

impl ClientOptions {
    /// The street has its own exterior drawings. Only start a visit and fetch the program
    /// within a metre of the box, even at a sprint. Keep the visit through small steps back.
    fn client(&self) -> ClientConfig {
        ClientConfig {
            direct_host: self.direct_host,
            max_visits: self.max_visits as usize,
            visit_distance: VisitDistance::Box,
            visit_enter_m: 1.0,
            visit_leave_m: 4.0,
            ..ClientConfig::default()
        }
    }

    /// The content machine's settings with these options: its own but for the upload rate, the
    /// two budgets and the wait for what the page keeps.
    fn content(&self) -> ContentConfig {
        ContentConfig {
            upload_bytes_per_s: self.upload_bytes_per_s,
            scene_budget_bytes: self.scene_budget_bytes,
            cache_budget_bytes: self.cache_budget_bytes,
            recall_wait_ms: self.recall_wait_ms,
            ..ContentConfig::default()
        }
    }
}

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
/// | `node-lost` | `node`, `text` | know that node connection ended, and connect again when it is time: at once if `text` is `older` (see below) |
/// | `peer-joined` | `peer`, `text` | show the peer; `text` is its identity in hex |
/// | `peer-pose` | `peer`, `pose`, `time`, `interval` | move the peer |
/// | `peer-section` | `peer`, `bytes` | hand the bytes to the program of the block it shares with `peer`: they came behind the `peer-pose` just before, and the other end gave them to [`WebClient::set_section`] |
/// | `peer-left` | `peer` | remove the peer |
/// | `skyline-progress` | `node`, `bytes` | the first byte is how many percent of the first neighbourhood this node has delivered: 100 at once from one too old to have previews |
/// | `crowd` | `whole`, `crowd` | show these people out to the view distance as dots, after [`WebClient::watch_crowd`]: with `whole` they are everybody and whoever is not among them is gone, else they are those near and the others stay as they were. An empty whole one comes when the node that was asked is lost or watching stops: the next node's numbers are its own |
/// | `exterior` | `bounds`, `text`, `bytes` | compressed exterior named by text |
/// | `exterior-missed` | `bounds`, `text` | know that no place gave the exterior named by `text` and no node can be asked for it on a connection: ask again after a while if it is still wanted |
/// | `far-block` | `bounds`, `text`, `length`, `bytes` | know the block at the minimum corner, near or far, new or changed, after [`WebClient::watch_blocks`]. Its exterior is named by `text` and has `length` bytes, 0 if that is not known; or `text` is empty, and `bytes` are the solids of its preview. With neither the block is gone |
/// | `facade` | `bounds`, `bytes`, `text` | replace the preview at the minimum corner, or remove it if empty. Text names the optional exterior |
/// | `block-seen` | `peer`, `text`, `bounds` | show the block `peer` hosts, new or changed; `text` is its owner's identity in hex |
/// | `block-gone` | `peer` | remove the block `peer` hosted |
/// | `people-inside` | `peer`, `people` | show that so many people are inside the block `peer` hosts: it is empty from its first `block-seen` until this says otherwise |
/// | `visit-started` | `peer` | know it is a visitor of the block `peer` hosts |
/// | `visit-refused` | `peer`, `text` | know the block `peer` hosts did not admit it; `text` is why: `full`, `too-many`, `no-block` or `incompatible` |
/// | `visit-over` | `peer` | know it is no longer a visitor of the block `peer` hosts, or has given up a visit that was refused |
/// | `block-live` | `bounds` | know the block it claimed is its own: the claim with this box and this cap of visitors is granted at both nodes, or at the one that can be had, also when it is won back after `block-suspended` |
/// | `block-refused` | `bounds`, `text` | know the claim of this box with this cap does not stand and the client has stopped asking; `text` is why: `out-of-bounds`, `not-owner`, `identity-hosting` or `taken` |
/// | `block-suspended` | none | know that neither node holds its block any more, as the connection to the last that did has ended; the client claims again by itself when it is signed in to one of the two again |
/// | `avatar-ready` | `text` | tell the others of its person's avatar file, whose name in hex is `text`: a node has it now, or none will and they can have it of this page alone. It comes once for each file given to [`WebClient::set_avatar`] |
/// | `avatar-missed` | `text` | know that no place gave the avatar file whose name in hex is `text`, which it wants ([`WebClient::want_avatar`]). The client asks them again after a while |
/// | `visitor-joined` | `peer` | know `peer` is a visitor of its block |
/// | `visitor-left` | `peer` | know `peer` is a visitor of its block no longer |
/// | `peer-program` | `peer`, `bytes` | hand the bytes to the program of the block it shares with `peer`: they are a payload the other end gave [`WebClient::send_program`] |
/// | `peer-emote` | `peer`, `time`, `bytes` | age in ms and slot byte followed by any new animation data |
/// | `peer-about` | `peer`, `bytes` | look at who the person at `peer` says they are, in place of what they said before: the bytes the other end gave [`WebClient::set_about`], which nobody has checked, or none |
/// | `person-file` | `peer`, `text`, `bytes` | take the file that was wanted of the person at `peer` ([`WebClient::want_person_file`]): `text` is its name in hex, and it is that file |
/// | `person-file-missed` | `peer`, `text` | know that it could not be had of `peer` now: ask again some time later, or once they name one again |
/// | `peer-said` | `peer`, `text` | show what the person at `peer` wrote, as text and nothing else: the person sees the same room as they do |
/// | `friend-seen` | `peer`, `text`, `cell` | know that somebody who is followed and follows back is in this cell, new or moved; `text` is their identity in hex |
/// | `friend-gone` | `peer` | know it has no such friend at `peer` any more |
/// | `fetch-skyline` | `text`, `cell`, `etag` | fetch a tile of previews over plain HTTP from the node whose id in hex is `text`: `GET` [`skyline_path`] of the tile `cell` (its x and z) on the node's address, `http(s)://` where its WebSocket is `ws(s)://`, sending `If-None-Match: etag` if `etag` is not empty, and hand the answer to [`WebClient::skyline_fetched`], or say it failed with [`WebClient::skyline_fetch_failed`] |
/// | `fetch-avatar` | `request`, `text`, `address`, `blobs`, `lengths` | fetch the one avatar file in `blobs`: `GET` [`blob_path`] of it below `address`, or, if there is no `address`, on the address of the node whose id in hex is `text`, as for `fetch-skyline`. Take in no more than its length, and hand what came to [`WebClient::avatar_fetched`] with the number `request` |
/// | `fetch-exterior` | `request`, `text`, `address`, `blobs`, `lengths` | fetch the one exterior drawing in `blobs` in the same way, and hand what came to [`WebClient::exterior_fetched`] |
/// | `fetch-list` | `request`, `text`, `address`, `path`, `length`, `most` | fetch a list of blocks in the same way, at this `path`, and hand what came to [`WebClient::list_fetched`]. Take in no more than `most` bytes; `length` is how many there are, if that is known |
/// | `scene-known` | `peer`, `text` | show what is in the block `peer` hosts, in place of what was shown: [`WebClient::scene`] gives it; `text` is the manifest's name in hex |
/// | `scene-progress` | `peer`, `progress` | know how much of that scene has arrived |
/// | `blob-ready` | `peer`, `text` | know a blob of that scene is whole and checked: [`WebClient::blob`] gives its bytes; `text` is the blob's name in hex |
/// | `scene-complete` | `peer` | know every blob of that scene has arrived, so every file of its program is held |
/// | `scene-refused` | `peer`, `text` | show nothing of the block `peer` hosts, also not what was shown; `text` says why in a sentence |
/// | `scene-stalled` | `peer` | know the host has delivered nothing for a while; what is shown stands and the client goes on by itself |
/// | `scene-gone` | `peer` | remove what was shown of the block `peer` hosts: the visit is over, the link closed, or the host says the block is empty |
/// | `recall-blobs` | `peer`, `text`, `blobs` | say for each of these blobs what it keeps of it for the owner `text`: [`WebClient::recalled`], with `peer` |
/// | `keep-blob` | `peer`, `text`, `blobs` | keep this one blob, which the owner `text`'s host has sent: [`WebClient::blob`] gives its bytes |
/// | `used-blob` | `peer`, `text`, `blobs` | note that this one blob was used if it is kept for the owner `text`, and not keep it if it is not |
/// | `drop-blob` | `peer`, `text`, `blobs` | drop what it keeps under this one name for the owner `text`: it was not the blob |
/// | `download-blobs` | `peer`, `text`, `blobs`, `lengths` | fetch each of these blobs from the address `text`, a `/` and its name: [`WebClient::downloading`] as it comes and one [`WebClient::downloaded`] each, with `peer` |
/// | `leave-downloads` | `peer` | end every such fetch for `peer` that has not ended: nobody waits for it any more |
///
/// The `text` of `node-lost` says why the connection ended:
///
/// | `text` | Why |
/// |---|---|
/// | `disconnected` | the page reported the WebSocket closed, or opened another for the same node |
/// | `older` | the node does not speak the version the client offered. The next connection to it offers an older one, so the page connects again at once and does not count this as a failure |
/// | `silent` | a node that says something every few seconds has said nothing for 15 |
/// | `rejected: …` | the node refused the client, for the reason that follows |
/// | `bye: …` | the node ended the session, for the reason that follows |
/// | `protocol error` | the node sent something it may not |
/// | `removed` | the node is off the world's list ([`WebClient::set_world`]) and nothing is left that needs it. The page does not connect to it again unless it comes back on the list |
///
/// The `scene-` kinds and `blob-ready` are the events of `mv-content`, in its order: see
/// `ContentEvent` there for what follows what. They come only for a block this client is a
/// visitor of. `scene-stalled` can come before any `scene-known`, when the manifest itself does
/// not arrive; `scene-gone` comes only after a `scene-known` or a `scene-refused`.
///
/// `recall-blobs`, `keep-blob`, `used-blob` and `drop-blob` come only to a page that keeps blobs (see
/// *Content* in the crate docs). Their `text` is the identity in hex the block of `peer` belongs to.
///
/// `peer-program` comes only from a peer that is joined and the other end of a visit at that
/// moment: after its `peer-joined` and before its `peer-left`, and after a `visitor-joined` for
/// it with no `visitor-left` since, or a `visit-started` for it with no `visit-over` since. What
/// a peer sends at any other time is dropped here and not reported. The payloads of one peer
/// come in the order that peer handed them over, and the bytes may be none (see *Programs* in
/// the crate docs).
///
/// The client asks to visit the blocks its avatar is near by itself (see *Visiting* in the
/// `mv-client-core` docs), so the page is only told how each visit goes. `visit-refused` is
/// repeated only when the reason changes or a `visit-over` came in between, and `visit-over` comes
/// only after a `visit-started` or a `visit-refused` for the same block. After `visit-over` the
/// client may ask again by itself while the avatar stays near. These three say what changed;
/// [`WebClient::visits`] says where every visit stands, also one that is asked for or waits to be,
/// which no output tells of.
///
/// A relay attempt reports `relay-open` or `relay-closed` with its peer.
/// Decrypted packets use `relay-control`, `relay-blob` and `relay-pose` with
/// the peer and bytes, and `relay-voice` with one message of the voice channel, which came on relay
/// control behind `mv_proto::RELAY_VOICE` and is handed over without it (see [`WebClient::relay_voice`]). The transport chooses when to open the logical
/// link and delivers the data through the same calls as direct channels.
///
/// The `block-` kinds other than `block-seen` and `block-gone`, and the two `visitor-` kinds,
/// come only to a client that claims a block with [`WebClient::claim`] (see *Hosting* in the
/// crate docs). They are the events of `mv-client-core` about a block of the client's own:
///
/// * `block-live` answers the newest claim, so it comes once for each [`WebClient::claim`] that
///   is granted and is not replaced or released before its answer, and once more each time the
///   claim returns after `block-suspended`.
/// * `block-refused` says why: `out-of-bounds` for a box that breaks the rules of
///   `mv_proto::BlockBounds`, `not-owner` when no node arbitrates the district of the box (the
///   world's list of nodes is not set) or every node asked says that it does not, `identity-hosting`
///   when another device of the same identity holds a block at one of the two nodes, and `taken` when
///   the box overlaps a block of another peer there or comes too near one. The first two can come from
///   the client itself, at once and without a node being asked. After it the client hosts the block as
///   it was before a change that failed, or nothing: [`WebClient::hosting`] says which. It can also
///   come for a block that is live, with `identity-hosting` or `taken`: the first node was away, and
///   for half a minute since it is back somebody else has been in the way there.
/// * `block-suspended` comes when the connection to the last node that held the claim ends. The
///   visitors are reported as having left before it, each with a `visitor-left`.
/// * `visitor-left` comes only after a `visitor-joined` for the same peer: when the peer leaves,
///   and for every visitor when the claim is released or lost. A visitor is a peer like any
///   other besides: its link is told of by `open-link`, `peer-joined` and `peer-left` as every
///   link is, before or after the node says it is a visitor.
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
    people: u16,
    /// A block's box and cap of visitors, as the six numbers of [`Output::bounds`].
    bounds: Option<[i32; 6]>,
    cell: Option<[i32; 2]>,
    progress: Option<Progress>,
    blobs: Vec<BlobRef>,
    whole: bool,
    /// The people of a `crowd`, [`CROWD_NUMBERS`] numbers each.
    crowd: Option<Vec<f64>>,
    etag: Option<String>,
    request: u32,
    address: Option<String>,
    path: String,
    length: Option<u32>,
    most: u32,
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

    /// The bytes to send or hand over. For `peer-program` and `peer-section` they are the
    /// payload or the section alone, with nothing of the message that carried it.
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

    /// How many people are inside the block, for `people-inside`.
    #[wasm_bindgen(getter)]
    pub fn people(&self) -> u16 {
        self.people
    }

    /// The interval at which the peer sends its poses while it moves, in milliseconds, for `peer-pose`.
    #[wasm_bindgen(getter)]
    pub fn interval(&self) -> u16 {
        self.interval
    }

    /// The block's box and visitor cap, for `block-seen`, `block-live` and `block-refused`, as
    /// six whole numbers: the lowest corner's x and z, the size along x and along z, the height,
    /// and the most visitors. All but the last are metres. See `mv_proto::BlockBounds`.
    ///
    /// For `block-seen` they describe the block a peer hosts. For `block-live` and
    /// `block-refused` they are what this client claimed: the box and the cap that
    /// [`WebClient::claim`] was given.
    #[wasm_bindgen(getter)]
    pub fn bounds(&self) -> Option<js_sys::Int32Array> {
        self.bounds.map(|numbers| js_sys::Int32Array::from(numbers.as_slice()))
    }

    /// The cell a friend is in, for `friend-seen`: its x and its z, in cells of `mv_proto::CELL_SIZE_M` metres.
    /// For `fetch-skyline` it is the tile to fetch, its x and its z, in tiles of 4 × 4 districts.
    #[wasm_bindgen(getter)]
    pub fn cell(&self) -> Option<js_sys::Int32Array> {
        self.cell.map(|numbers| js_sys::Int32Array::from(numbers.as_slice()))
    }

    /// How much of the scene has arrived, for `scene-progress`, as four numbers: how many of its
    /// blobs are whole, how many it lists, how many of their bytes are held and checked (counting
    /// the chunks of blobs that are not whole yet), and how many bytes they have together. See
    /// `mv_content::Progress`.
    #[wasm_bindgen(getter)]
    pub fn progress(&self) -> Option<Vec<f64>> {
        self.progress.map(progress_numbers)
    }

    /// The names in hex of the blobs, for `recall-blobs`, `keep-blob`, `used-blob`, `drop-blob` and
    /// `download-blobs`, and of the file for `fetch-avatar`. All but the first and `download-blobs` have one.
    #[wasm_bindgen(getter)]
    pub fn blobs(&self) -> Vec<String> {
        self.blobs.iter().map(|blob| hex(&blob.hash)).collect()
    }

    /// How many bytes each of the `blobs` has, for `download-blobs` and `fetch-avatar`.
    #[wasm_bindgen(getter)]
    pub fn lengths(&self) -> Vec<u32> {
        self.blobs.iter().map(|blob| blob.len).collect()
    }

    /// Whether the people of a `crowd` are everybody, and whoever is not among them is gone.
    #[wasm_bindgen(getter)]
    pub fn whole(&self) -> bool {
        self.whole
    }

    /// The people of a `crowd`, the nearest first, [`CROWD_NUMBERS`] numbers each: `[id, x, y, z, vx, vy, vz,
    /// hue0, hue1]`. `id` is a whole number below 2^32 that names the person for as long as the same node is
    /// asked; it names nobody after an empty whole crowd. Positions are in metres in the world, velocities in
    /// metres a second, and the two hues bytes.
    #[wasm_bindgen(getter)]
    pub fn crowd(&self) -> Option<js_sys::Float64Array> {
        self.crowd.as_ref().map(|numbers| js_sys::Float64Array::from(numbers.as_slice()))
    }

    /// The tag of what the client holds of the tile, for `fetch-skyline`: the value to send as
    /// `If-None-Match`, quotes and all. Empty when it holds nothing of it yet.
    #[wasm_bindgen(getter)]
    pub fn etag(&self) -> String {
        self.etag.clone().unwrap_or_default()
    }

    /// The number of the fetch, for `fetch-avatar`, `fetch-exterior` and `fetch-list`, to answer with. Each of the three
    /// counts its own.
    #[wasm_bindgen(getter)]
    pub fn request(&self) -> u32 {
        self.request
    }

    /// The `https://` address of the cache to ask in place of the node, for the same three, if there is one to ask. A
    /// node named it, and the client has looked at no more than its form.
    #[wasm_bindgen(getter)]
    pub fn address(&self) -> Option<String> {
        self.address.clone()
    }

    /// The path to fetch, for `fetch-list`: on a node, and below the address of a cache.
    #[wasm_bindgen(getter)]
    pub fn path(&self) -> String {
        self.path.clone()
    }

    /// How many bytes the list has, for `fetch-list`, if that is known, and the exterior, for `far-block`.
    #[wasm_bindgen(getter)]
    pub fn length(&self) -> Option<u32> {
        self.length
    }

    /// The most bytes there may be, for `fetch-list`.
    #[wasm_bindgen(getter)]
    pub fn most(&self) -> u32 {
        self.most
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
            people: 0,
            bounds: None,
            cell: None,
            progress: None,
            blobs: Vec::new(),
            whole: false,
            crowd: None,
            etag: None,
            request: 0,
            address: None,
            path: String::new(),
            length: None,
            most: 0,
        }
    }

    fn for_node(kind: &'static str, node: NodeSlot) -> Self {
        Self { node: node.0, ..Self::new(kind) }
    }

    fn for_peer(kind: &'static str, peer: &PeerKey) -> Self {
        Self { peer: hex(&peer.0.0), ..Self::new(kind) }
    }
}

/// What is in a block this client visits, as its host's manifest declares it
/// (`mv_proto::Manifest`): one program. [`WebClient::scene`] makes one.
///
/// A scene says which files the program has and which blob holds each. Whether the client holds
/// a blob yet is what [`WebClient::blob`] says, and the `scene-complete` output says that it
/// holds them all.
#[wasm_bindgen]
pub struct Scene {
    name: BlobRef,
    manifest: Manifest,
}

#[wasm_bindgen]
impl Scene {
    /// The manifest's name in hex. Another manifest is another scene, and the same name is the
    /// same program for the same box, whoever hosts it.
    #[wasm_bindgen(getter)]
    pub fn manifest(&self) -> String {
        hex(&self.name.hash)
    }

    /// The box the program is written for, as three whole numbers of metres: its sides along x,
    /// y (up) and z. A host claims a block of exactly this box, and a page shows nothing of the
    /// program while the block's box, as `block-seen` gave it, is another.
    #[wasm_bindgen(getter)]
    pub fn size(&self) -> Vec<u16> {
        self.manifest.size.to_vec()
    }

    /// The path of the file that is run. It is one of [`Scene::paths`].
    #[wasm_bindgen(getter)]
    pub fn main(&self) -> String {
        self.manifest.main_path().to_owned()
    }

    /// The path of every file of the program, in the manifest's order, which is ascending by
    /// the bytes of the paths. No path is there twice.
    #[wasm_bindgen(getter)]
    pub fn paths(&self) -> Vec<String> {
        self.manifest.files.iter().map(|file| file.path.clone()).collect()
    }

    /// The name in hex of the blob that holds each file, one for each of [`Scene::paths`] in
    /// that order. Two files with the same bytes have the same blob. [`WebClient::blob`] gives
    /// the bytes of one that has arrived.
    #[wasm_bindgen(getter)]
    pub fn file_blobs(&self) -> Vec<String> {
        let blob = |file: &ProgramFile| self.manifest.blobs.get(usize::from(file.blob)).map(|blob| hex(&blob.hash));
        self.manifest.files.iter().map(|file| blob(file).unwrap_or_default()).collect()
    }

    /// The name in hex of every blob the scene is made of, each once, in the manifest's order.
    /// Every one of them is the blob of at least one file.
    #[wasm_bindgen(getter)]
    pub fn blobs(&self) -> Vec<String> {
        self.manifest.blobs.iter().map(|blob| hex(&blob.hash)).collect()
    }
}

/// A program packed for publishing: what [`pack_program`] made of its files.
#[wasm_bindgen]
pub struct Packed {
    manifest: Vec<u8>,
    name: BlobRef,
    blobs: Vec<BlobRef>,
    blob_of: Vec<u16>,
}

#[wasm_bindgen]
impl Packed {
    /// The encoded manifest, the bytes `mv_proto::Manifest::encode` gives:
    /// [`WebClient::set_scene`] takes them. The bytes are a copy that is the caller's own.
    #[wasm_bindgen(getter)]
    pub fn manifest(&self) -> Vec<u8> {
        self.manifest.clone()
    }

    /// The manifest's name in hex: what [`WebClient::set_scene`] returns for it, and what
    /// [`Scene::manifest`] is at a visitor.
    #[wasm_bindgen(getter)]
    pub fn name(&self) -> String {
        hex(&self.name.hash)
    }

    /// The name in hex of every blob the manifest lists, each once, in the manifest's order.
    #[wasm_bindgen(getter)]
    pub fn blobs(&self) -> Vec<String> {
        self.blobs.iter().map(|blob| hex(&blob.hash)).collect()
    }

    /// For each path [`pack_program`] was given, in the order it was given them, the blob that
    /// holds that file, as its place in [`Packed::blobs`] counted from 0. Two files with the
    /// same bytes have the same place.
    #[wasm_bindgen(getter)]
    pub fn blob_of(&self) -> Vec<u16> {
        self.blob_of.clone()
    }
}

/// Makes the manifest of a program from its files (`mv_proto::Manifest`).
///
/// `size` is the box the program is written for, three whole numbers of metres along x, y (up)
/// and z. `paths` names the files and `files` holds their bytes, one for each path in the same
/// order, and `main` is the path of the file that is run, which is one of `paths`.
///
/// The files may be given in any order: the manifest lists them in the order of the bytes of
/// their paths, and lists each blob once, in the order of the first file that names it. So one
/// set of files gives one manifest and one name, whatever order it was read in.
///
/// It fails with a sentence that says what is wrong, and names the path where one file is at
/// fault: `size` is not three numbers or not a box a block can have, there are not as many
/// paths as files, there is no file or more than `mv_proto::MAX_PROGRAM_FILES`, a path is one
/// `mv_proto::program_path_allowed` refuses or is given twice, `main` is none of the paths, a
/// file is empty or longer than a blob can be, the files are more than
/// `mv_proto::MAX_PROGRAM_LEN` bytes together, or the manifest is longer than
/// `mv_proto::MAX_MANIFEST_LEN`.
#[wasm_bindgen(js_name = packProgram)]
pub fn pack_program(
    size: &[u16],
    main: &str,
    paths: Vec<String>,
    files: Vec<js_sys::Uint8Array>,
) -> Result<Packed, JsError> {
    // Before the bytes are copied out of JavaScript: a caller that hands over far too many files
    // is refused for their number.
    countable(paths.len(), files.len()).map_err(|error| JsError::new(&error))?;
    let files: Vec<Vec<u8>> = files.iter().map(js_sys::Uint8Array::to_vec).collect();
    pack(size, main, &paths, &files).map_err(|error| JsError::new(&error))
}

/// Whether this many paths and files can be a program: as many of one as of the other, and a
/// number a program may have.
fn countable(paths: usize, files: usize) -> Result<(), String> {
    if paths != files {
        return Err(format!("there are {paths} paths and {files} files, and each file has one path"));
    }
    if paths == 0 || paths > MAX_PROGRAM_FILES {
        return Err(ManifestError::FileCount.to_string());
    }
    Ok(())
}

/// [`pack_program`], with the files as bytes of this module's own and the error as the sentence
/// it is.
fn pack(size: &[u16], main: &str, paths: &[String], files: &[Vec<u8>]) -> Result<Packed, String> {
    let size: [u16; 3] = size.try_into().map_err(|_| "a size is 3 whole numbers")?;
    countable(paths.len(), files.len())?;
    let Some(main) = paths.iter().position(|path| path == main) else {
        return Err(format!("{main}: the main file is not one of the files"));
    };

    // The files in the manifest's order. The order of `str` is the order of its bytes.
    let mut order: Vec<usize> = (0..paths.len()).collect();
    order.sort_by(|a, b| paths[*a].cmp(&paths[*b]));
    let mut blobs: Vec<BlobRef> = Vec::new();
    let mut blob_of = vec![0u16; paths.len()];
    let mut listed = Vec::with_capacity(paths.len());
    for &given in &order {
        let bytes = &files[given];
        // No bytes or too many are no blob. The reference says so by its length, and the
        // manifest's own check refuses it below.
        let len = u32::try_from(bytes.len()).unwrap_or(u32::MAX);
        let blob = BlobRef::of(bytes).unwrap_or(BlobRef { hash: [0; 32], len });
        let place = blobs.iter().position(|known| *known == blob).unwrap_or_else(|| {
            blobs.push(blob);
            blobs.len() - 1
        });
        // At most `MAX_PROGRAM_FILES` blobs, so every place fits.
        blob_of[given] = place as u16;
        listed.push(ProgramFile { path: paths[given].clone(), blob: place as u16 });
    }
    let main = order.iter().position(|given| *given == main).unwrap_or_default() as u16;

    let manifest = Manifest { size, blobs, files: listed, main };
    // A fault of one file is told with the file's path. The manifest names a file by its place
    // in its own order, which the caller did not choose.
    let encoded = manifest.encode().map_err(|error| {
        let path = |file: usize| manifest.files.get(file).map_or("", |file| file.path.as_str());
        match error {
            ManifestError::FilePath { file } => format!("{:?}: no file of a program can have this path", path(file)),
            ManifestError::FileOrder { file } => format!("{}: the path is given twice", path(file)),
            ManifestError::BlobLen { blob } => {
                let file = manifest.files.iter().position(|file| usize::from(file.blob) == blob).unwrap_or_default();
                let len = manifest.blobs.get(blob).map_or(0, |blob| blob.len);
                format!("{}: the file has {len} bytes, and a file of a program has 1 to {MAX_BLOB_LEN}", path(file))
            }
            other => other.to_string(),
        }
    })?;
    let name = BlobRef::of(&encoded).ok_or("the manifest is no blob")?;
    Ok(Packed { manifest: encoded, name, blobs: manifest.blobs, blob_of })
}

/// Certifies the device key `device_seed` makes for the person `root_seed` names, until
/// `not_after_ms` (Unix milliseconds), and gives the certificate's bytes. A page that has the
/// person's root seed makes one for a host of theirs, which then acts for them with
/// [`WebClient::with_certificate`] and never holds the root seed. Both seeds are 32 secret bytes.
#[wasm_bindgen]
pub fn certify_device(root_seed: &[u8], device_seed: &[u8], not_after_ms: f64) -> Result<Vec<u8>, JsError> {
    let root_seed: [u8; 32] = root_seed.try_into().map_err(|_| JsError::new("the root seed must be 32 bytes"))?;
    let device_seed: [u8; 32] = device_seed.try_into().map_err(|_| JsError::new("the device seed must be 32 bytes"))?;
    let cert = RootKey::from_seed(&root_seed).certify(DeviceKey::from_seed(&device_seed).public(), time(not_after_ms));
    Ok(postcard::to_allocvec(&cert).expect("a certificate always encodes"))
}

/// The nodes that arbitrate the district of the point `(x, z)` on the ground, in metres: the id in hex of the
/// first and, unless the world has only one node, of the second. `ids` is the world's list of nodes,
/// each by its id in hex, in any order. For an empty list it is empty. It fails if any of them is not
/// 64 hex digits.
///
/// See `mv_proto::district_nodes`: a block is claimed at both, and where they differ the first is believed.
#[wasm_bindgen]
pub fn district_nodes(ids: Vec<String>, x: f64, z: f64) -> Result<Vec<String>, JsError> {
    nodes_of_district(&ids, x, z).ok_or_else(|| JsError::new(NOT_A_NODE_ID))
}

const NOT_A_NODE_ID: &str = "a node id is 64 hex digits";

/// The path of tile `(x, z)` of previews on a node, `/skyline/<x>/<z>`, for `fetch-skyline`. See
/// `mv_proto::SkylineTile`.
#[wasm_bindgen]
pub fn skyline_path(x: i32, z: i32) -> String {
    SkylineTile { x, z }.path()
}

/// The path of the blob with this name in hex on a node and below the address of a cache, `/blobs/<name>.bin`, for
/// `fetch-avatar`. `None` if the name is not 64 hex digits. See `mv_proto::blob_path`.
#[wasm_bindgen]
pub fn blob_path(name: &str) -> Option<String> {
    Some(mv_proto::blob_path(&unhex(name)?))
}

/// The most bytes an exterior drawing may have (`mv_proto::Facade::EXTERIOR_BYTES`).
#[wasm_bindgen]
pub fn max_exterior_len() -> u32 {
    mv_proto::Facade::EXTERIOR_BYTES as u32
}

/// The most bytes an avatar file may have (`mv_proto::MAX_AVATAR_LEN`).
#[wasm_bindgen]
pub fn max_avatar_len() -> u32 {
    mv_proto::MAX_AVATAR_LEN
}

/// The name in hex of the blob with these bytes, or `None` if they are none or more than a blob may have
/// (`mv_proto::MAX_BLOB_LEN`).
#[wasm_bindgen]
pub fn blob_name(bytes: &[u8]) -> Option<String> {
    Some(hex(&BlobRef::of(bytes)?.hash))
}

/// The release of the world's software this client is of, such as "1.1" (`mv_proto::RELEASE`). It is no
/// protocol version.
#[wasm_bindgen]
pub fn release() -> String {
    mv_proto::RELEASE.into()
}

/// The nodes that arbitrate the district of the point `(x, z)` on the ground, in metres, in a world with these
/// areas: as [`district_nodes`], out of the area's nodes where the district is in one, and out of those in
/// no area where it is not. The world is given as to [`WebClient::set_world`], and it fails, with the text
/// [`world_error`] gives, for a world that is not allowed.
#[wasm_bindgen]
pub fn district_nodes_in(
    ids: Vec<String>,
    area_numbers: Vec<i32>,
    area_names: Vec<String>,
    area_nodes: Vec<String>,
    area_node_counts: Vec<u32>,
    x: f64,
    z: f64,
) -> Result<Vec<String>, JsError> {
    let world = world_from(&ids, &area_numbers, &area_names, &area_nodes, &area_node_counts)
        .map_err(|error| JsError::new(&error))?;
    // `as` saturates, so a point beyond the last district is in it.
    let district = District::of(x.floor() as i32, z.floor() as i32);
    let both = world.district_nodes(district).into_iter().flat_map(|nodes| [Some(nodes.first), nodes.second]);
    Ok(both.flatten().map(|node| hex(&node.0.0)).collect())
}

/// What is wrong with a world, given as to [`WebClient::set_world`], or nothing if it is allowed: the rules
/// are those of `mv_proto::World`, so that they are written once. Where the fault is in one area the text
/// begins with its name.
#[wasm_bindgen]
pub fn world_error(
    node_ids: Vec<String>,
    area_numbers: Vec<i32>,
    area_names: Vec<String>,
    area_nodes: Vec<String>,
    area_node_counts: Vec<u32>,
) -> Option<String> {
    world_from(&node_ids, &area_numbers, &area_names, &area_nodes, &area_node_counts).err()
}

/// How many numbers each area crosses as: `[x0, z0, x1, z1, margin, gap, maxSide]`.
const AREA_NUMBERS: usize = 7;

/// The world these lists give (see [`WebClient::set_world`]), or what is wrong with it.
fn world_from(
    node_ids: &[String],
    area_numbers: &[i32],
    area_names: &[String],
    area_nodes: &[String],
    area_node_counts: &[u32],
) -> Result<World, String> {
    let nodes = node_ids_from_hex(node_ids).ok_or(NOT_A_NODE_ID)?;
    let count = area_names.len();
    if area_numbers.len() != count * AREA_NUMBERS || area_node_counts.len() != count {
        return Err("each area has a name, 7 numbers and a count of nodes".into());
    }
    let counted = area_node_counts.iter().try_fold(0usize, |sum, n| sum.checked_add(usize::try_from(*n).ok()?));
    if counted != Some(area_nodes.len()) {
        return Err("the counts of the areas' nodes do not add up to the nodes given".into());
    }
    let mut areas = Vec::with_capacity(count);
    let mut ids = area_nodes;
    let (numbers, _) = area_numbers.as_chunks::<AREA_NUMBERS>();
    for ((name, numbers), n) in area_names.iter().zip(numbers).zip(area_node_counts) {
        let (own, rest) = ids.split_at(*n as usize);
        ids = rest;
        let nodes = node_ids_from_hex(own).ok_or(NOT_A_NODE_ID)?;
        let metres = |at: usize| u16::try_from(numbers[at]).ok();
        let (Some(margin), Some(gap), Some(max_side)) = (metres(4), metres(5), metres(6)) else {
            return Err(format!("{name}: a margin, a gap and a longest side are whole metres, 0 to 65535"));
        };
        let (first, last) = (District { x: numbers[0], z: numbers[1] }, District { x: numbers[2], z: numbers[3] });
        let rules = GroundRules { margin, gap, max_side };
        areas.push(Area { name: name.clone(), first, last, nodes, rules });
    }
    World::new(nodes, areas.clone()).map_err(|error| world_error_text(&areas, &error))
}

/// The text of a [`WorldError`], with the name of the area it is about where the error does not say it.
/// `World::new` looks at one area after the other, so the area is the first that breaks the rule.
fn world_error_text(areas: &[Area], error: &WorldError) -> String {
    let named = |area: &Area| {
        (1..=32).contains(&area.name.len())
            && area.name.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
    };
    let area = match error {
        WorldError::Name => areas.iter().find(|area| !named(area)).map(|area| format!("{:?}", area.name)),
        WorldError::Margin(_) | WorldError::Gap(_) | WorldError::MaxSide { .. } => {
            areas.iter().find(|area| area.rules.check().is_err()).map(|area| area.name.clone())
        }
        _ => None,
    };
    match area {
        Some(name) => format!("{name}: {error}"),
        None => error.to_string(),
    }
}

/// [`district_nodes`], with nothing for a list that holds something other than ids.
fn nodes_of_district(ids: &[String], x: f64, z: f64) -> Option<Vec<String>> {
    let nodes = node_ids_from_hex(ids)?;
    // `as` saturates, so a point beyond the last district is in it.
    let district = District::of(x.floor() as i32, z.floor() as i32);
    let arbiters = mv_proto::district_nodes(district, &nodes);
    let both = arbiters.into_iter().flat_map(|nodes| [Some(nodes.first), nodes.second]);
    Some(both.flatten().map(|node| hex(&node.0.0)).collect())
}

/// A client, in a browser tab or as the host of a block. See the crate docs for how the page
/// drives it.
#[wasm_bindgen]
pub struct WebClient {
    client: Client,
    /// Fetches and checks the content of the blocks `client` visits, and serves the scene of the
    /// block it hosts. See *Content* and *Hosting* in the crate docs.
    content: Content,
    /// When the device certificate `client` was made with runs out.
    certificate_expires: u64,
    /// The claim the outputs about a claim are about: its box and its cap of visitors. The
    /// client's events about a claim carry the box alone, so the cap comes from here.
    ///
    /// It is what [`WebClient::claim`] was last given, from when it is called, and after every
    /// call what the client still hosts or asks for (`Client::hosting`). That is always the claim
    /// the client reports on next. A refusal by the client itself comes within the call to
    /// `claim` that made the claim. What the nodes answer is reported only once it settles the claim
    /// the client hosts or asks for at that moment: a newer claim or a release before that would
    /// keep it from being reported at all.
    claimed: Option<(BlockBounds, u16)>,
    /// How many `Scene` messages naming a manifest were sent: [`WebClient::scenes_sent`].
    scenes_sent: u64,
    /// The scene last reported known for each host, until it is refused or gone: what
    /// [`WebClient::scene`] gives. `mv-content` hands a manifest over once, with the event. There
    /// is at most one for each block the client visits.
    scenes: BTreeMap<PeerKey, (BlobRef, Manifest)>,
    /// The identity each joined peer proved as its link opened: whose the block it hosts is.
    owners: BTreeMap<PeerKey, IdentityId>,
    /// Whether the page fetches blobs over HTTPS ([`ClientOptions::set_downloads`]), and for that the address
    /// each joined host named last.
    downloads: bool,
    files: BTreeMap<PeerKey, String>,
    /// Outputs not yet taken by [`WebClient::poll`]: those of both state machines, in the order
    /// they were produced.
    outputs: VecDeque<Output>,
}

#[wasm_bindgen]
impl WebClient {
    /// Subscribe to static, non-interactive facade deltas.
    pub fn watch_skyline(&mut self, radius: u8, now_ms: f64) {
        self.client.watch_skyline(radius);
        self.settle(time(now_ms));
    }

    /// Be told of every block out to `metres`, of at most 8192, as `far-block` outputs; 0 stops it and takes back what was
    /// told. See `Client::watch_blocks` in `mv-client-core`.
    pub fn watch_blocks(&mut self, metres: u16, now_ms: f64) {
        self.client.watch_blocks(metres);
        self.settle(time(now_ms));
    }

    /// What came of the fetch with this number, as a `fetch-list` asked: the answer's status and its body, or a status of
    /// 0 and no body if there was no answer. Every answer is handed back. See `Client::list_fetched` in `mv-client-core`.
    pub fn list_fetched(&mut self, request: u32, status: u16, body: &[u8], now_ms: f64) {
        self.client.list_fetched(request, status, body, time(now_ms));
        self.settle(time(now_ms));
    }

    /// Be told of the people on the street out to `radius` metres, of at most 1000, by one node, as `crowd`
    /// outputs; 0 stops it. A change of radius asks again. See `Client::watch_crowd` in `mv-client-core`.
    pub fn watch_crowd(&mut self, radius: u16, now_ms: f64) {
        self.client.watch_crowd(radius);
        self.settle(time(now_ms));
    }

    /// A checked preview with an optional compressed close drawing.
    pub fn set_exterior(&mut self, parts: &[u8], bytes: &[u8], now_ms: f64) {
        self.client.set_exterior(parts.to_vec(), bytes.to_vec());
        self.settle(time(now_ms));
    }

    /// Request an exterior that a `facade` or a `far-block` named, after a local cache miss.
    pub fn request_exterior(&mut self, x: i32, z: i32, name: &str, retry: bool, now_ms: f64) {
        if let Some(hash) = unhex(name) {
            self.client.request_exterior([x, z], hash, retry, time(now_ms));
            self.settle(time(now_ms));
        }
    }

    /// What came of the fetch with this number, as a `fetch-exterior` asked: the answer's status and its body, or a
    /// status of 0 and no body if there was no answer. If it is the drawing an `exterior` output follows, and else
    /// another place is asked. Every answer is handed back. See `Client::exterior_fetched` in `mv-client-core`.
    pub fn exterior_fetched(&mut self, request: u32, status: u16, body: &[u8], now_ms: f64) {
        self.client.exterior_fetched(request, status, body, time(now_ms));
        self.settle(time(now_ms));
    }

    /// Check compressed data recalled from the browser's store.
    pub fn matches_exterior(name: &str, bytes: &[u8]) -> bool {
        bytes.len() <= mv_proto::Facade::EXTERIOR_BYTES
            && BlobRef::of(bytes).is_some_and(|b| Some(b.hash) == unhex(name))
    }

    /// Cache a checked host preview and publish it on the live claim.
    pub fn set_facade(&mut self, parts: &[u8], now_ms: f64) {
        self.client.set_facade(parts.to_vec());
        self.settle(time(now_ms));
    }

    /// Makes a tab's client for the identity `root_seed` names, on a device key made from
    /// `device_seed`. Both are 32 secret random bytes. The same root seed is always the same
    /// person; each tab should use its own device seed.
    ///
    /// It is [`WebClient::with_options`] with the values of [`ClientOptions::new`].
    #[wasm_bindgen(constructor)]
    pub fn new(root_seed: &[u8], device_seed: &[u8], now_ms: f64) -> Result<WebClient, JsError> {
        Self::with_options(root_seed, device_seed, &ClientOptions::new(), now_ms)
    }

    /// Makes a client with these options for the identity `root_seed` names, on a device key
    /// made from `device_seed`. Both are 32 secret random bytes. The same root seed is always
    /// the same person, in a tab and as a host alike; each program that runs a client should use
    /// its own device seed.
    ///
    /// The device's certificate is made here. It runs out when the lifetime the options give has
    /// passed since `now_ms` ([`WebClient::certificate_expires`]). The options are read now and
    /// not kept.
    pub fn with_options(
        root_seed: &[u8],
        device_seed: &[u8],
        options: &ClientOptions,
        now_ms: f64,
    ) -> Result<WebClient, JsError> {
        Self::make(root_seed, device_seed, options, now_ms).map_err(JsError::new)
    }

    /// Makes a client with these options for a device whose certificate was made elsewhere, by
    /// [`certify_device`] in a page that has the person's root seed: the client acts for that
    /// person without the root seed. `device_seed` is the 32 secret bytes the certified key is
    /// made from, and `certificate` the certificate's bytes.
    ///
    /// The certificate is used as it is, so [`WebClient::certificate_expires`] is its own end and
    /// the options' lifetime is not read. It fails if the certificate is not one, is not for the
    /// key `device_seed` makes, or has run out at `now_ms`.
    pub fn with_certificate(
        device_seed: &[u8],
        certificate: &[u8],
        options: &ClientOptions,
        now_ms: f64,
    ) -> Result<WebClient, JsError> {
        Self::certified(device_seed, certificate, options, now_ms).map_err(JsError::new)
    }

    /// When this device's certificate runs out, in Unix milliseconds: the time the client was
    /// made at and the lifetime it was made with, added up. A certificate does not change while
    /// the client lives. Once it has run out, nodes refuse the client's sign-in and peers its
    /// links, and only a client made anew has another.
    #[wasm_bindgen(getter)]
    pub fn certificate_expires(&self) -> f64 {
        self.certificate_expires as f64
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
        let id = unhex(node_id).ok_or_else(|| JsError::new(NOT_A_NODE_ID))?;
        self.client.node_connected(NodeSlot(node), NodeId(Bytes32(id)), time(now_ms));
        self.settle(time(now_ms));
        Ok(())
    }

    /// The page fetched the tile `(x, z)` from the node whose id in hex is `node_id`, as a `fetch-skyline` asked:
    /// the answer's status, its `ETag` header (`None`, or an empty text, for none) and its body. A `200` whose
    /// body is no tile, and any status but `200` and `304`, count as a failure. Every answer is handed back,
    /// also one for a node or tile the client no longer wants, which it ignores. It fails only for a `node_id`
    /// that is not 64 hex digits. See `Client::skyline_fetched` in `mv-client-core`.
    #[allow(clippy::too_many_arguments)]
    pub fn skyline_fetched(
        &mut self,
        node_id: &str,
        x: i32,
        z: i32,
        status: u16,
        etag: Option<String>,
        body: &[u8],
        now_ms: f64,
    ) -> Result<(), JsError> {
        let id = unhex(node_id).ok_or_else(|| JsError::new(NOT_A_NODE_ID))?;
        let etag = etag.filter(|etag| !etag.is_empty());
        self.client.skyline_fetched(NodeId(Bytes32(id)), SkylineTile { x, z }, status, etag, body, time(now_ms));
        self.settle(time(now_ms));
        Ok(())
    }

    /// The page could not fetch the tile `(x, z)` from the node whose id in hex is `node_id`: the request failed or
    /// timed out. The client asks again later, with growing pauses. See `Client::skyline_fetch_failed` in
    /// `mv-client-core`.
    pub fn skyline_fetch_failed(&mut self, node_id: &str, x: i32, z: i32, now_ms: f64) -> Result<(), JsError> {
        let id = unhex(node_id).ok_or_else(|| JsError::new(NOT_A_NODE_ID))?;
        self.client.skyline_fetch_failed(NodeId(Bytes32(id)), SkylineTile { x, z }, time(now_ms));
        self.settle(time(now_ms));
        Ok(())
    }

    /// The avatar file of the page's person from now on, or none any more. Returns its name in hex, or `None` for bytes
    /// that no node would hold, which count as none: there may be 1 to `mv_proto::MAX_AVATAR_LEN` of them, 262,144.
    /// The client keeps them, and sends them to the two nodes that hold the file for others. See `Client::set_avatar`
    /// in `mv-client-core`. Poll the outputs afterwards.
    pub fn set_avatar(&mut self, bytes: Option<Vec<u8>>, now_ms: f64) -> Option<String> {
        let file = self.client.set_avatar(bytes, time(now_ms));
        self.settle(time(now_ms));
        Some(hex(&file?.hash))
    }

    /// The numbers of the nodes that say they have the file of the page's person now.
    pub fn avatar_holders(&self) -> Vec<u16> {
        self.client.avatar_holders().into_iter().map(|node| node.0).collect()
    }

    /// The page wants the avatar file with this name in hex and this length, and has no copy: `fetch-avatar` outputs
    /// follow until [`WebClient::avatar_fetched`] has said that it came, or [`WebClient::forget_avatar`] that it is not
    /// wanted any more. Returns whether there can be such a file. Wanting it twice changes nothing.
    pub fn want_avatar(&mut self, name: &str, length: u32, now_ms: f64) -> bool {
        let Some(hash) = unhex(name) else { return false };
        let wanted = self.client.want_avatar(BlobRef { hash, len: length }, time(now_ms));
        self.settle(time(now_ms));
        wanted
    }

    /// Nobody needs the avatar file with this name in hex any more. The page may end what it is fetching of it.
    pub fn forget_avatar(&mut self, name: &str, now_ms: f64) {
        let Some(hash) = unhex(name) else { return };
        self.client.forget_avatar(&hash, time(now_ms));
        self.settle(time(now_ms));
    }

    /// What came of the fetch with this number, as a `fetch-avatar` asked: the answer's status and its body, or a
    /// status of 0 and no body if there was no answer or it took too long. Returns whether the body is the file, by its
    /// length and hash: then it is the page's to keep. Every answer is handed back, also one for a file nobody wants
    /// any more. See `Client::avatar_fetched` in `mv-client-core`.
    pub fn avatar_fetched(&mut self, request: u32, status: u16, body: &[u8], now_ms: f64) -> bool {
        let right = self.client.avatar_fetched(request, status, body, time(now_ms));
        self.settle(time(now_ms));
        right
    }

    /// A binary frame arrived from node `node`.
    pub fn node_frame(&mut self, node: u16, bytes: &[u8], now_ms: f64) {
        match NodeToClient::decode(bytes) {
            Ok(message) => self.client.node_received(NodeSlot(node), message, time(now_ms)),
            Err(_) => self.client.node_protocol_error(NodeSlot(node), time(now_ms)),
        }
        self.settle(time(now_ms));
    }

    /// The version of the protocol the client speaks with node `node` (`mv_proto::NODE_VERSION`), while
    /// it is signed in there.
    pub fn node_version(&self, node: u16) -> Option<u16> {
        self.client.node_version(NodeSlot(node))
    }

    /// The WebSocket to node `node` closed.
    pub fn node_disconnected(&mut self, node: u16, now_ms: f64) {
        self.client.node_disconnected(NodeSlot(node), time(now_ms));
        self.settle(time(now_ms));
    }

    /// A standalone host and its visitor must link directly, even on retries.
    pub fn direct_only(&self, peer: &str) -> bool {
        peer_key(peer).is_some_and(|key| self.client.direct_only(key))
    }

    /// Live introducing nodes in deterministic order, preferring a verified incoming request. A node that
    /// is off the world's list is among them only for such a request.
    pub fn relay_routes(&self, peer: &str) -> Vec<u16> {
        let Some(key) = peer_key(peer) else { return Vec::new() };
        let mut routes = self.client.relay_routes(key);
        if let Some(request) = self.client.requested_relay(key) {
            routes.sort_by_key(|&slot| slot != request);
        }
        routes.into_iter().map(|node| node.0).collect()
    }

    /// Start one fresh Noise handshake or arm the responder.
    pub fn relay_start(&mut self, peer: &str, node: u16, now_ms: f64) -> bool {
        let now = time(now_ms);
        let started = peer_key(peer).is_some_and(|key| self.client.start_relay(key, NodeSlot(node), now));
        self.settle(now);
        started
    }

    /// Forget this attempt and its keys.
    pub fn relay_close(&mut self, peer: &str, now_ms: f64) {
        if let Some(key) = peer_key(peer) {
            self.client.close_relay(key);
            self.settle(time(now_ms));
        }
    }

    /// Seal a control (0), pose (1) or download (2) message on an open relay.
    pub fn relay_send(&mut self, peer: &str, class: u8, bytes: &[u8], now_ms: f64) -> bool {
        use mv_proto::RelayClass;
        let class = match class {
            0 => RelayClass::Control,
            1 => RelayClass::Pose,
            2 => RelayClass::Blob,
            _ => return false,
        };
        let now = time(now_ms);
        let sent = peer_key(peer).is_some_and(|key| self.client.send_relay_at(key, class, bytes, now));
        self.settle(now);
        sent
    }

    /// Seals one message of the voice channel on relay control: [`mv_proto::RELAY_VOICE`] and then the
    /// message. False, and nothing sent, while no relay to `peer` is open, or while no node introduces it
    /// ([`WebClient::relay_carries_voice`]).
    pub fn relay_voice(&mut self, peer: &str, bytes: &[u8], now_ms: f64) -> bool {
        let Some(key) = peer_key(peer) else { return false };
        if !self.relay_carries_voice(peer) {
            return false;
        }
        let mut message = Vec::with_capacity(bytes.len() + 1);
        message.push(mv_proto::RELAY_VOICE);
        message.extend_from_slice(bytes);
        let now = time(now_ms);
        let sent = self.client.send_relay_at(key, mv_proto::RelayClass::Control, &message, now);
        self.settle(now);
        sent
    }

    /// The version this client speaks with `peer` (`mv_proto::PEER_VERSION`), the lower of the two newest by the node
    /// that says the least, while a node introduces it. See `Client::agreed_version` in `mv-client-core`.
    pub fn peer_version(&self, peer: &str) -> Option<u16> {
        self.client.agreed_version(&peer_key(peer)?)
    }

    /// Whether voice may go on relay control to `peer` ([`WebClient::relay_voice`]): a node introduces it, and so
    /// the two have agreed on a version ([`WebClient::peer_version`]).
    pub fn relay_carries_voice(&self, peer: &str) -> bool {
        self.peer_version(peer).is_some()
    }

    /// Node carrying the active relay.
    pub fn relay_node(&self, peer: &str) -> Option<u16> {
        self.client.relay_node(peer_key(peer)?).map(|n| n.0)
    }

    /// The remote peer may have opened its relay already.
    pub fn relay_committing(&self, peer: &str) -> bool {
        peer_key(peer).is_some_and(|key| self.client.relay_committing(key))
    }

    /// Move unsent blob messages to the pending direct stream.
    pub fn take_relay_upload(&mut self, peer: &str) -> js_sys::Array {
        let pending = js_sys::Array::new();
        if let Some(key) = peer_key(peer) {
            for bytes in self.client.take_relay_upload(key) {
                pending.push(&js_sys::Uint8Array::from(bytes.as_slice()));
            }
        }
        pending
    }

    /// Blob bytes waiting to be sent or acknowledged on this link.
    pub fn relay_queued(&self, peer: &str) -> usize {
        peer_key(peer).map_or(0, |key| self.client.relay_queued(key))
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

    /// What the page keeps of a blob that a `recall-blobs` output named, for the owner that output
    /// named: the blob's bytes, or nothing. `peer` is the output's and `blob` the blob's name in hex.
    /// The bytes are checked like those a peer sends, so the page need not have checked them; ones that
    /// are not the blob are followed by a `drop-blob`. It may be called as the output is polled.
    /// Poll the outputs afterwards.
    pub fn recalled(&mut self, peer: &str, blob: &str, bytes: Option<Vec<u8>>, now_ms: f64) {
        if let (Some(peer), Some(hash)) = (peer_key(peer), unhex(blob)) {
            self.content.recalled(peer, &hash, bytes, time(now_ms));
            self.settle(time(now_ms));
        }
    }

    /// The page has `bytes` bytes so far of a blob that a `download-blobs` output named, with its `peer` and the
    /// blob's name in hex. Poll the outputs afterwards.
    pub fn downloading(&mut self, peer: &str, blob: &str, bytes: u32, now_ms: f64) {
        if let (Some(peer), Some(hash)) = (peer_key(peer), unhex(blob)) {
            self.content.downloading(peer, &hash, bytes, time(now_ms));
            self.settle(time(now_ms));
        }
    }

    /// What came of a blob that a `download-blobs` output named: its bytes, or nothing if it could not be fetched,
    /// which ends the other downloads from that host too. The bytes are checked like those a peer sends, so the
    /// page need not check them. Poll the outputs afterwards.
    pub fn downloaded(&mut self, peer: &str, blob: &str, bytes: Option<Vec<u8>>, now_ms: f64) {
        if let (Some(peer), Some(hash)) = (peer_key(peer), unhex(blob)) {
            self.content.downloaded(peer, &hash, bytes, time(now_ms));
            self.settle(time(now_ms));
        }
    }

    /// The `bufferedAmountLowThreshold` the page gives the `blob` channel of every link. It is
    /// the mark of the content machine (`ContentConfig::backlog_high_bytes`), which sends only
    /// while a link's queue is at or under it: a channel with a higher threshold would say its
    /// queue has run low only once, above the mark, and never again when it is under it.
    pub fn blob_low_mark() -> u32 {
        ContentConfig::default().backlog_high_bytes
    }

    /// The WebRTC connection to `peer` closed or failed.
    pub fn link_closed(&mut self, peer: &str, now_ms: f64) {
        if let Some(peer) = peer_key(peer) {
            self.client.link_closed(peer, time(now_ms));
            self.settle(time(now_ms));
        }
    }

    /// The world: its list of nodes, each by its id in hex, the one list everybody in the world
    /// shares, and the areas it hands to some of them. An empty list means it is not known.
    ///
    /// The areas cross in four lists, each in the order of the world's file:
    ///
    /// * `area_numbers`: 7 for each area, `[x0, z0, x1, z1, margin, gap, maxSide]`: the districts of its
    ///   two corners, both in it, and its rules in whole metres.
    /// * `area_names`: one for each area.
    /// * `area_nodes`: the ids in hex of the nodes of every area, the first area's first.
    /// * `area_node_counts`: how many of those are each area's.
    ///
    /// No areas at all is a world as it was before there were any. A world that is not allowed fails, with
    /// the text of [`world_error`], and the client keeps the world it had.
    ///
    /// With a list set, a block listed by a node that is neither of the two that arbitrate the district of its
    /// box is dropped; with none, every block a node lists is taken (see the crate docs, and
    /// `Client::set_world` in `mv-client-core`). This applies at once to what the nodes have
    /// listed already, so poll the outputs afterwards. A visit can end by it, which is why it is
    /// given the time like every other call.
    ///
    /// The list may change while the client runs (see *The world's list of nodes* in the crate docs). The
    /// same list again, in whatever order, changes nothing.
    pub fn set_world(
        &mut self,
        node_ids: Vec<String>,
        area_numbers: Vec<i32>,
        area_names: Vec<String>,
        area_nodes: Vec<String>,
        area_node_counts: Vec<u32>,
        now_ms: f64,
    ) -> Result<(), JsError> {
        let world = world_from(&node_ids, &area_numbers, &area_names, &area_nodes, &area_node_counts)
            .map_err(|error| JsError::new(&error))?;
        self.client.set_world(world);
        self.settle(time(now_ms));
        Ok(())
    }

    /// The nodes the page is to keep connected, each by its id in hex, sorted: it connects to each that is
    /// not connected, and closes the connection to one that has not been among them for 30 seconds,
    /// reporting that with [`WebClient::node_disconnected`]. They change as the avatar moves, as the
    /// world changes, and with the block the client hosts and those it visits, so the page asks again
    /// every second or so. In a world with no areas it is every node of the list. See `Client::wanted_nodes`
    /// in `mv-client-core`.
    pub fn wanted_nodes(&self) -> Vec<String> {
        self.client.wanted_nodes().iter().map(|node| hex(&node.0.0)).collect()
    }

    /// Every block the client visits, is asking to visit or waits to ask for, as pairs of
    /// strings: the key in hex of the peer that hosts the block, then where the visit stands.
    ///
    /// | Stands | Meaning |
    /// |---|---|
    /// | `asking` | the client has asked and no node has admitted it yet |
    /// | `visiting` | the client is a visitor |
    /// | `full`, `too-many`, `no-block`, `incompatible` | every node that was asked refused, for the reason the `text` of `visit-refused` gives the same way; the client asks again by itself |
    /// | `waiting` | nothing is asked now and the client asks again by itself: the node ended the visit, or the client asked it for this host too recently |
    ///
    /// See `VisitStatus` in `mv-client-core`.
    pub fn visits(&self) -> Vec<String> {
        let visits = self.client.visits();
        visits.iter().flat_map(|visit| [hex(&visit.host.0.0), visit_status(visit.status).into()]).collect()
    }

    /// What is in the block `host` hosts, if a `scene-known` output told of it and no
    /// `scene-refused` or `scene-gone` came since. It is the scene the latest `scene-known` for
    /// that host told of.
    pub fn scene(&self, host: &str) -> Option<Scene> {
        let (name, manifest) = self.scenes.get(&peer_key(host)?)?;
        Some(Scene { name: *name, manifest: manifest.clone() })
    }

    /// Whether `host` says that its block is empty, while the client is a visitor of it. False
    /// while it has said nothing yet. No output tells of it, except that a `scene-gone` takes away
    /// what was there before.
    pub fn says_empty(&self, host: &str) -> bool {
        peer_key(host).is_some_and(|host| self.content.says_empty(host))
    }

    /// The bytes of the blob with this name in hex, if the client holds it whole and checked. A
    /// blob of a scene that is known stays held for as long as the scene stands, and so does one
    /// of the scene in force for the client's own block; any other may be gone at the next call.
    /// The bytes are a copy that is the page's own.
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

    /// What the person sees from now on: the inside of the block this peer hosts, by its key in hex, or the
    /// street if it is left out or no key. A tab begins with the street. Only those who see the same are
    /// introduced to each other (`mv_proto::Rooms`), so the page says it as the picture changes and not as
    /// the person comes to stand in a box. For a moment after it, and at the door, the client is in both rooms by itself.
    pub fn set_inside(&mut self, host: Option<String>, now_ms: f64) {
        let inside = host.as_deref().and_then(peer_key);
        self.client.set_sight(inside.map_or(Sight::Street, Sight::Inside), time(now_ms));
        self.settle(time(now_ms));
    }

    /// This is a player's page. Include its signed statement in activity only by choice.
    pub fn set_presence(&mut self, share: bool, now_ms: f64) {
        self.client.set_presence(share, time(now_ms));
        self.settle(time(now_ms));
    }

    /// Who the person says they are, from now on: bytes for the page at the other end of every link, which
    /// the client does not read, or none to take it back. Returns whether they were taken: they are not if
    /// there are more than `mv_proto::MAX_ABOUT_LEN` of them, 2,048. Poll the outputs afterwards.
    pub fn set_about(&mut self, statement: &[u8], now_ms: f64) -> bool {
        let taken = self.client.set_about(statement.to_vec(), time(now_ms));
        self.settle(time(now_ms));
        taken
    }

    /// The file of this kind, `mount` or `avatar`, that whoever is joined with this client can have of its person from
    /// now on, in place of the one of its kind before, or none (see *A person's files* in the crate docs). Returns its
    /// name in hex, or nothing if there is none, it is too long for its kind or the kind is none. Call it before the
    /// statement that names it. Poll the outputs afterwards.
    pub fn set_person_file(&mut self, kind: &str, file: Option<Vec<u8>>, now_ms: f64) -> Option<String> {
        let named = self.content.set_file(person_file(kind)?, file, time(now_ms));
        self.settle(time(now_ms));
        named.map(|file| hex(&file.hash))
    }

    /// The file of this kind, `mount` or `avatar`, with this name in hex and this length is wanted of the person at
    /// `peer` from now on, in place of the one of its kind before, or none. One `person-file` or `person-file-missed`
    /// follows, unless another is wanted before or the peer leaves. Nothing follows for a peer that is not joined, a
    /// name that is none or a length no file of the kind has. Poll the outputs afterwards.
    pub fn want_person_file(&mut self, peer: &str, kind: &str, name: Option<String>, len: u32, now_ms: f64) {
        let (Some(peer), Some(kind)) = (peer_key(peer), person_file(kind)) else { return };
        let file = name.and_then(|name| Some(BlobRef { hash: unhex(&name)?, len }));
        self.content.want_file(peer, kind, file, time(now_ms));
        self.settle(time(now_ms));
    }

    /// Plays an animation, or stops it with zero.
    pub fn set_emote(&mut self, id: u8, clip: &[u8], now_ms: f64) -> bool {
        let taken = self.client.set_emote(id, clip.to_vec(), time(now_ms));
        self.settle(time(now_ms));
        taken
    }

    /// Writes something to everybody who sees the same room as the person. Returns `sent`, or why nothing
    /// was: `too-fast` or `bad-length`, which is none or more than `mv_proto::MAX_SAY_LEN` bytes of UTF-8,
    /// 1,000. Poll the outputs afterwards.
    pub fn say(&mut self, text: &str, now_ms: f64) -> String {
        let said = self.client.say(text, time(now_ms));
        self.settle(time(now_ms));
        match said {
            Said::To(_) => "sent",
            Said::TooFast => "too-fast",
            Said::BadLength => "bad-length",
        }
        .into()
    }

    /// Whom the person follows from now on, by their identities in hex, which is also who may find them:
    /// `friend-seen` tells where somebody is when both follow each other. A string that is no identity is
    /// left out. Poll the outputs afterwards.
    pub fn set_following(&mut self, people: Vec<String>, now_ms: f64) {
        let people = people.iter().filter_map(|identity| unhex(identity)).map(|bytes| IdentityId(Bytes32(bytes)));
        self.client.set_following(people.collect(), time(now_ms));
        self.settle(time(now_ms));
    }

    /// What goes behind the avatar's pose from now on, and to whom: the bytes of a block's
    /// program, which the client does not read, and the peers it goes to by their keys in hex.
    ///
    /// Every pose to one of them carries these same bytes until the next call, which replaces
    /// both. No bytes, or no peers, is no section. A string that is no key names nobody. Whoever
    /// is named is sent it, so the page names those that are in the block and no other.
    ///
    /// `rests` says that they say what those of the call before did: then they go out once a second while
    /// the avatar stands still, as the pose does, and without it as often as while it moves.
    ///
    /// Returns whether the bytes were taken. They are not if there are more than
    /// `mv_proto::MAX_SECTION_LEN` of them, 888, and there is no section then. Poll the outputs
    /// afterwards: a host's section that comes or goes for a visitor changes how often that one
    /// is sent poses, which is told with a pose. See `Client::set_section` in `mv-client-core`.
    pub fn set_section(&mut self, bytes: &[u8], to: Vec<String>, rests: bool, now_ms: f64) -> bool {
        let to: Vec<PeerKey> = to.iter().filter_map(|peer| peer_key(peer)).collect();
        let taken = self.client.set_section(bytes.to_vec(), &to, rests, time(now_ms));
        self.settle(time(now_ms));
        taken
    }

    /// Hosts a block in this box, or changes the block the client hosts to it. `bounds` is five
    /// whole numbers, the first five of [`Output::bounds`]: the lowest corner's x and z, the size
    /// along x and along z, and the height, in metres. `max_visitors` is the most visitors the
    /// host serves at once: no node admits anybody beyond it.
    ///
    /// The client keeps the claim standing from then on (see *Hosting* in the crate docs, and
    /// `Client::claim` in `mv-client-core` for the rules). It goes to the two nodes that arbitrate
    /// the district of the box, one after the other and to each when the client is signed in to it, so the
    /// world's list of nodes must be set ([`WebClient::set_world`]). Poll the outputs
    /// afterwards: `block-live` or `block-refused` says how it went, at once for a box the
    /// client itself refuses, and for any other when both have answered or one is passed over.
    ///
    /// Claiming the box the client hosts with another `max_visitors` changes the cap, and
    /// claiming exactly what it hosts already asks nothing and reports nothing, unless it was never
    /// reported live. A change that either node refuses leaves the block as it was.
    ///
    /// It fails only for numbers that are no bounds at all: not five of them, or a size or a
    /// height that is negative or over 65535. Nothing is claimed then. Every other box that
    /// cannot be had is refused with an output, not an error.
    pub fn claim(&mut self, bounds: &[i32], max_visitors: u16, now_ms: f64) -> Result<(), JsError> {
        let bounds = bounds_from_numbers(bounds).ok_or_else(|| {
            JsError::new("a block's bounds are five whole numbers, its sizes and its height from 0 to 65535")
        })?;
        // From here on the outputs about a claim are about this one: see `claimed`.
        self.claimed = Some((bounds, max_visitors));
        self.client.claim(bounds, max_visitors, time(now_ms));
        self.settle(time(now_ms));
        Ok(())
    }

    /// Stops hosting: gives up the claim, or stops asking for it. Each visitor is reported as
    /// having left (`visitor-left`), and nothing else is reported: no output says the block is
    /// gone. A client that hosts nothing is left as it is.
    ///
    /// The scene stays in force for a block claimed later; [`WebClient::clear_scene`] takes it
    /// out.
    pub fn release(&mut self, now_ms: f64) {
        self.client.release(time(now_ms));
        self.settle(time(now_ms));
    }

    /// The block the client hosts or is asking for, as nine whole numbers: the six of
    /// [`Output::bounds`] (the lowest corner's x and z, the size along x and along z, the
    /// height, and the most visitors), then three that are each 1 or 0, the last also -1.
    ///
    /// The seventh is 1 if the block is live: exactly this claim is settled and a node holds it now.
    /// While it is 0 the client is waiting, for a node that arbitrates the box to be reachable or for
    /// an answer. The eighth is 1 if the block is live and the first of the two nodes holds it. While
    /// it is 0 and the seventh is 1, only the second does: the first is away, or somebody else is in
    /// the way there, and peers that are not signed in to the second do not see the block. The ninth is 1 if
    /// the block is live and the second of the two holds it, and -1 if there is no second, in a world of one
    /// node. While it is 0 and the eighth is 1, the block is lost with the first. No output tells of a change of
    /// the eighth or the ninth.
    ///
    /// Nothing if the client claims nothing: [`WebClient::claim`] was never called, the claim
    /// was released, or it was refused. After a refusal of a change it is the block as it was. See `Client::hosting` in `mv-client-core`.
    pub fn hosting(&self) -> Option<Vec<i32>> {
        let hosting = self.client.hosting()?;
        let mut numbers = bounds_numbers(hosting.bounds, hosting.max_visitors).to_vec();
        numbers.extend([hosting.live, hosting.first].map(i32::from));
        numbers.push(hosting.second.map_or(-1, i32::from));
        Some(numbers)
    }

    /// The visitors of the block the client hosts, each by its key in hex, sorted: every peer
    /// a `visitor-joined` output told of and no `visitor-left` since. A visitor is served once
    /// its link is joined too (`peer-joined`), which this list does not say.
    pub fn visitors(&self) -> Vec<String> {
        self.client.visitors().iter().map(|peer| hex(&peer.0.0)).collect()
    }

    /// Puts a scene in force for the block the client hosts, in place of the one before.
    /// `manifest` is the encoded manifest, the bytes `mv_proto::Manifest::encode` gives and
    /// [`Packed::manifest`] holds, and `blobs` the bytes of the blobs it lists, in any order: the
    /// files of the program, where files with the same bytes may be given once or each time. A
    /// blob of the scene in force need not be given again. Returns the manifest's name in hex,
    /// which is what [`WebClient::own_scene`] gives from then on.
    ///
    /// Every visitor whose link is joined is sent the new scene's name, and from then on the
    /// client serves the manifest and the blobs it lists, and nothing else: poll the outputs
    /// afterwards. A manifest that is the one in force already changes nothing and sends
    /// nothing. The bytes are copied into the client, which holds them for as long as the scene
    /// is in force, whatever its budgets are; [`WebClient::blob`] gives them back.
    ///
    /// It fails, and changes nothing, if the bytes are not a valid manifest as
    /// `mv_proto::Manifest::decode` takes one, if one of the blobs given is not a blob the
    /// manifest lists, or if a blob the manifest lists was not given and is not held. The error
    /// says which in a sentence.
    pub fn set_scene(
        &mut self,
        manifest: &[u8],
        blobs: Vec<js_sys::Uint8Array>,
        now_ms: f64,
    ) -> Result<String, JsError> {
        let blobs = blobs.iter().map(js_sys::Uint8Array::to_vec).collect();
        self.put_scene(manifest, blobs, now_ms).map_err(|error| JsError::new(&error))
    }

    /// Takes the scene in force out: the block the client hosts has no content. Every visitor
    /// whose link is joined is told so, and every request for a blob is answered that it is
    /// missing: poll the outputs afterwards. A client with no scene in force is left as it is.
    pub fn clear_scene(&mut self, now_ms: f64) {
        self.content.clear_scene(time(now_ms));
        self.settle(time(now_ms));
    }

    /// The bytes of a blob the scene in force for the block the client hosts lists, by its name in hex: what a
    /// standalone host may serve over HTTPS too. Nothing for any other name, also one an earlier scene listed.
    pub fn served_blob(&self, hash: &str) -> Option<js_sys::Uint8Array> {
        self.content.own_blob(&unhex(hash)?).map(js_sys::Uint8Array::from)
    }

    /// The blobs of the block this standalone host serves can be had over HTTPS at `address` too, a `/` and the
    /// blob's name in hex behind it, or no longer if it is left out. Visitors are told with the next scene they
    /// are named (`mv_proto::PeerReliable::Files`). Whether it was taken: a tab's client and an address
    /// longer than `mv_proto::MAX_FILES_ADDRESS_LEN` are refused.
    pub fn set_files_address(&mut self, address: Option<String>) -> bool {
        self.client.set_files_address(address)
    }

    /// The name in hex of the manifest of the scene in force for the block the client hosts:
    /// what the latest [`WebClient::set_scene`] that succeeded returned, until
    /// [`WebClient::clear_scene`]. Nothing if no scene is in force.
    pub fn own_scene(&self) -> Option<String> {
        self.content.scene().map(|name| hex(&name.hash))
    }

    /// How many times the client has sent a visitor the name of its scene: the `Scene` messages
    /// that name a manifest, counted since the client was made. One goes to each visitor when
    /// it comes to be both a visitor and joined, and one to each of them for every new scene.
    /// A message that says the block is empty is not counted. `mv-bot` counts the same.
    pub fn scenes_sent(&self) -> f64 {
        self.scenes_sent as f64
    }

    /// Takes `payload` to send `peer`, named by its key in hex, as bytes of the program of the
    /// block the two share: the client reads none of them (see *Programs* in the crate docs).
    /// Returns what became of the payload, as one of four words:
    ///
    /// | Word | Meaning |
    /// |---|---|
    /// | `queued` | it is taken, and is sent now or by a later [`WebClient::tick`], behind everything taken for that peer before it; it is lost if the link closes or the visit ends first |
    /// | `not-linked` | the peer may not be sent one now: it is not joined, or it is not the other end of a visit, or `peer` is not a key at all |
    /// | `too-long` | the payload is longer than `mv_proto::MAX_PROGRAM_PAYLOAD_LEN`, 16 KiB, whoever it is for |
    /// | `full` | as much waits for that peer as may (`PROGRAM_QUEUE_MESSAGES` payloads or `PROGRAM_QUEUE_BYTES` bytes in `mv-client-core`): the program sends faster than the protocol carries, and tries again later or gives up |
    ///
    /// Only a payload answered `queued` is kept: with any other word the client has nothing of
    /// it. A string that is not 64 hex digits names no peer, so it is answered `not-linked`
    /// like a key the client is not joined to, and is no error.
    ///
    /// Poll the outputs afterwards: a payload for a peer that has been sent little of late
    /// leaves at once, as a `send-reliable` output. See `Client::send_program` in
    /// `mv-client-core`.
    pub fn send_program(&mut self, peer: &str, payload: &[u8], now_ms: f64) -> String {
        let answer = if payload.len() > MAX_PROGRAM_PAYLOAD_LEN {
            // Said first, whoever the peer is, as the client says it, and before the bytes are
            // copied.
            ProgramSend::TooLong
        } else if let Some(peer) = peer_key(peer) {
            self.client.send_program(peer, payload.to_vec(), time(now_ms))
        } else {
            ProgramSend::NotLinked
        };
        self.settle(time(now_ms));
        program_send(answer).into()
    }

    /// Says goodbye to every node and closes every link. Poll the outputs afterwards.
    ///
    /// Every visitor of the client's block is reported as having left, and no `block-suspended`
    /// is: the node drops the claim with the session, [`WebClient::hosting`] shows it as not
    /// held, and the client claims it again by itself if it is signed in to one of its nodes again.
    /// [`WebClient::release`] before leaving gives the block up for good.
    pub fn leave(&mut self, now_ms: f64) {
        self.client.leave(time(now_ms));
        self.settle(time(now_ms));
    }

    /// Runs everything that is due, in both state machines. That includes sending what waits
    /// of [`WebClient::send_program`] as far as the time that has passed allows.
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
    /// [`WebClient::with_options`], with the error as the sentence it is.
    fn make(root_seed: &[u8], device_seed: &[u8], options: &ClientOptions, now_ms: f64) -> Result<Self, &'static str> {
        let root_seed: [u8; 32] = root_seed.try_into().map_err(|_| "the root seed must be 32 bytes")?;
        let device_seed: [u8; 32] = device_seed.try_into().map_err(|_| "the device seed must be 32 bytes")?;
        let certificate_expires = time(now_ms).saturating_add(options.cert_lifetime_ms);
        let identity = RootKey::from_seed(&root_seed).device(&device_seed, certificate_expires);
        Ok(Self::of(identity, options, now_ms))
    }

    /// [`WebClient::with_certificate`], with the error as the sentence it is.
    fn certified(
        device_seed: &[u8],
        certificate: &[u8],
        options: &ClientOptions,
        now_ms: f64,
    ) -> Result<Self, &'static str> {
        let device_seed: [u8; 32] = device_seed.try_into().map_err(|_| "the device seed must be 32 bytes")?;
        let cert: DeviceCert = postcard::from_bytes(certificate).map_err(|_| "the certificate is not one")?;
        let key = DeviceKey::from_seed(&device_seed);
        if cert.device != key.public() {
            return Err("the certificate is for another device key");
        }
        cert.verify(time(now_ms)).map_err(|_| "the certificate has run out, or its signature is wrong")?;
        Ok(Self::of(DeviceIdentity { key, cert }, options, now_ms))
    }

    /// A client of `identity`, with these options.
    fn of(identity: DeviceIdentity, options: &ClientOptions, now_ms: f64) -> Self {
        let certificate_expires = identity.cert.not_after_ms;
        let mut client = Client::new(options.client(), identity);
        if !options.person {
            client.set_sight(Sight::OwnBlock, time(now_ms));
        }
        Self {
            client,
            content: Content::new(options.content()),
            certificate_expires,
            claimed: None,
            scenes_sent: 0,
            scenes: BTreeMap::new(),
            owners: BTreeMap::new(),
            downloads: options.downloads,
            files: BTreeMap::new(),
            outputs: VecDeque::new(),
        }
    }

    /// [`WebClient::set_scene`], with the blobs as bytes of this module's own and the error as
    /// the sentence it is.
    fn put_scene(&mut self, manifest: &[u8], blobs: Vec<Vec<u8>>, now_ms: f64) -> Result<String, String> {
        let manifest = Manifest::decode(manifest).map_err(|error| error.to_string())?;
        let name = self.content.set_scene(&manifest, blobs, time(now_ms)).map_err(|error| error.to_string())?;
        self.settle(time(now_ms));
        Ok(hex(&name.hash))
    }

    /// Carries what each state machine has put out to the other and to the page, until neither
    /// has anything left. Every call that can make either of them put something out ends with
    /// this, so the two never disagree about a peer when the next call comes, and
    /// [`WebClient::poll`] gives their outputs in the order they were produced.
    fn settle(&mut self, now_ms: u64) {
        loop {
            if let Some(output) = self.client.poll_output() {
                self.tell_content(&output, now_ms);
                self.outputs.extend(self::output(output, self.claimed));
            } else if let Some(event) = self.client.poll_relay() {
                use mv_client_core::RelayEvent;
                self.outputs.push_back(match event {
                    RelayEvent::Opened(peer) => Output::for_peer("relay-open", &peer),
                    RelayEvent::Closed(peer) => Output::for_peer("relay-closed", &peer),
                    // Voice on relay control goes to the page's voice and never to the client's decoder.
                    RelayEvent::Message(peer, mv_proto::RelayClass::Control, bytes)
                        if bytes.first() == Some(&mv_proto::RELAY_VOICE) =>
                    {
                        Output { bytes: bytes[1..].to_vec(), ..Output::for_peer("relay-voice", &peer) }
                    }
                    RelayEvent::Message(peer, class, bytes) => Output {
                        bytes,
                        ..Output::for_peer(
                            match class {
                                mv_proto::RelayClass::Control => "relay-control",
                                mv_proto::RelayClass::Pose => "relay-pose",
                                mv_proto::RelayClass::Blob => "relay-blob",
                            },
                            &peer,
                        )
                    },
                });
            } else if let Some(request) = self.content.poll_store() {
                self.store_request(request);
            } else if let Some(output) = self.content.poll_output() {
                self.content_output(output, now_ms);
            } else {
                break;
            }
        }
        // What the client reports about a claim next is about what it hosts or asks for now.
        self.claimed = self.client.hosting().map(|hosting| (hosting.bounds, hosting.max_visitors));
    }

    /// Passes an event of the client on to the content machine, each to the method `mv-content`
    /// names for it. The content machine is told of every one of these, also of those about
    /// visitors when the client hosts nothing and has none: the wiring is the same for every
    /// driver.
    fn tell_content(&mut self, output: &ClientOutput, now_ms: u64) {
        let ClientOutput::Event(event) = output else { return };
        match *event {
            ClientEvent::PeerJoined { peer, identity } => {
                self.owners.insert(peer, identity);
                self.content.peer_joined(peer, now_ms);
            }
            ClientEvent::PeerLeft { peer } => {
                self.owners.remove(&peer);
                self.files.remove(&peer);
                self.content.peer_left(peer, now_ms);
            }
            ClientEvent::PeerFiles { peer, ref address } => {
                if self.downloads {
                    self.files.insert(peer, address.clone());
                    self.content.downloads_offered(peer);
                }
            }
            ClientEvent::VisitStarted { host } => self.content.visit_started(host, now_ms),
            ClientEvent::VisitOver { host } => self.content.visit_over(host, now_ms),
            ClientEvent::VisitorJoined { peer } => self.content.visitor_joined(peer, now_ms),
            ClientEvent::VisitorLeft { peer } => self.content.visitor_left(peer, now_ms),
            ClientEvent::PeerScene { peer, manifest } => self.content.scene_received(peer, manifest, now_ms),
            ClientEvent::NodeReady { .. }
            | ClientEvent::NodeLost { .. }
            | ClientEvent::PeerPose { .. }
            | ClientEvent::PeerSection { .. }
            | ClientEvent::PeerProgram { .. }
            | ClientEvent::SkylineProgress { .. }
            | ClientEvent::Crowd { .. }
            | ClientEvent::Exterior { .. }
            | ClientEvent::ExteriorMissed { .. }
            | ClientEvent::FarBlock { .. }
            | ClientEvent::Facade { .. }
            | ClientEvent::BlockSeen { .. }
            | ClientEvent::BlockGone { .. }
            | ClientEvent::PeopleInside { .. }
            | ClientEvent::VisitRefused { .. }
            | ClientEvent::BlockLive { .. }
            | ClientEvent::BlockRefused { .. }
            | ClientEvent::PeerEmote { .. }
            | ClientEvent::PeerAbout { .. }
            | ClientEvent::PeerSaid { .. }
            | ClientEvent::FriendSeen { .. }
            | ClientEvent::FriendGone { .. }
            | ClientEvent::AvatarReady { .. }
            | ClientEvent::AvatarMissed { .. }
            | ClientEvent::BlockSuspended => {}
        }
    }

    /// Carries out one output of the content machine: what is for the client goes to it, and
    /// what is for the page joins the outputs.
    fn content_output(&mut self, output: ContentOutput, now_ms: u64) {
        match output {
            ContentOutput::SendScene { peer, manifest } => {
                // False only for a peer that is not joined, which the content machine names none
                // of; the scene would fall due again when the peer joins.
                if self.client.send_scene(peer, manifest, now_ms) && manifest.is_some() {
                    self.scenes_sent += 1;
                }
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

    /// One thing the content machine wants of what the page keeps, with the owner it is kept for. It
    /// wants nothing for a host that is not joined, so the owner is known.
    fn store_request(&mut self, request: StoreRequest) {
        let (kind, host, blobs) = match request {
            StoreRequest::Recall { host, blobs } => ("recall-blobs", host, blobs),
            StoreRequest::Keep { host, blob } => ("keep-blob", host, vec![blob]),
            StoreRequest::Used { host, blob } => ("used-blob", host, vec![blob]),
            StoreRequest::Discard { host, blob } => ("drop-blob", host, vec![blob]),
            StoreRequest::Download { host, blobs } => {
                // The address is there: the content machine downloads from no host that named none.
                let Some(address) = self.files.get(&host) else { return };
                let output = Output::for_peer("download-blobs", &host);
                return self.outputs.push_back(Output { text: address.clone(), blobs, ..output });
            }
            StoreRequest::Leave { host } => {
                return self.outputs.push_back(Output::for_peer("leave-downloads", &host));
            }
        };
        let Some(owner) = self.owners.get(&host) else { return };
        self.outputs.push_back(Output { text: hex(owner.as_bytes()), blobs, ..Output::for_peer(kind, &host) });
    }

    /// One event of the content machine as the page takes it. The scene a host's block is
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
            ContentEvent::FileReady { peer, file, data } => {
                Output { text: hex(&file.hash), bytes: data, ..Output::for_peer("person-file", &peer) }
            }
            ContentEvent::FileMissed { peer, file } => {
                Output { text: hex(&file.hash), ..Output::for_peer("person-file-missed", &peer) }
            }
        }
    }

    /// The bytes of the blob with this name in hex, if the client holds it whole.
    fn held(&self, hash: &str) -> Option<&[u8]> {
        self.content.blob(&unhex(hash)?)
    }
}

/// A scene's progress as the four numbers of [`Output::progress`].
fn progress_numbers(progress: Progress) -> Vec<f64> {
    vec![f64::from(progress.blobs), f64::from(progress.blobs_total), progress.bytes as f64, progress.bytes_total as f64]
}

/// A block's box and its cap of visitors as the six numbers of [`Output::bounds`].
fn bounds_numbers(bounds: BlockBounds, max_visitors: u16) -> [i32; 6] {
    [
        bounds.min[0],
        bounds.min[1],
        i32::from(bounds.size[0]),
        i32::from(bounds.size[1]),
        i32::from(bounds.height),
        i32::from(max_visitors),
    ]
}

/// The box that the five numbers of [`WebClient::claim`] say, or nothing if they are not five or
/// a size or the height is not a number a box can have. Whether the box is one a block may have
/// is not asked here: that is `mv_proto::BlockBounds::check`, which the client applies.
fn bounds_from_numbers(numbers: &[i32]) -> Option<BlockBounds> {
    let &[min_x, min_z, size_x, size_z, height] = numbers else { return None };
    let side = |number: i32| u16::try_from(number).ok();
    Some(BlockBounds { min: [min_x, min_z], size: [side(size_x)?, side(size_z)?], height: side(height)? })
}

/// One output of the client as the page takes it, or nothing for one the page has no use for.
/// `claimed` is the claim an event about a claim is about (see `WebClient::claimed`): it gives
/// the cap of visitors that goes with the box such an event names.
fn output(output: ClientOutput, claimed: Option<(BlockBounds, u16)>) -> Option<Output> {
    // The six numbers of a claim of this box. The cap is that of the claim the event is about,
    // which is for this box. Were it ever for another, the cap would not be known, and is given
    // as 0 rather than as that of some other claim. Only a client the page connects twice to one
    // node could come there: each connection is then answered for what it was asked, and the
    // answer on one can be for a claim that a newer one, asked on the other, has replaced.
    let claim = |bounds: BlockBounds| {
        let cap = claimed.filter(|(of, _)| *of == bounds).map_or(0, |(_, cap)| cap);
        Some(bounds_numbers(bounds, cap))
    };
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
        ClientOutput::FetchSkyline { node, tile, etag } => {
            Output { text: hex(&node.0.0), cell: Some([tile.x, tile.z]), etag, ..Output::new("fetch-skyline") }
        }
        ClientOutput::FetchAvatar { fetch, node, cache, file } => Output {
            request: fetch,
            text: hex(&node.0.0),
            address: cache,
            blobs: vec![file],
            ..Output::new("fetch-avatar")
        },
        ClientOutput::FetchExterior { fetch, node, cache, file } => Output {
            request: fetch,
            text: hex(&node.0.0),
            address: cache,
            blobs: vec![file],
            ..Output::new("fetch-exterior")
        },
        ClientOutput::FetchList { fetch, node, cache, path, len, most } => Output {
            request: fetch,
            text: hex(&node.0.0),
            address: cache,
            path,
            length: len,
            most,
            ..Output::new("fetch-list")
        },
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
        ClientOutput::Event(ClientEvent::PeerSection { peer, bytes }) => {
            Output { bytes, ..Output::for_peer("peer-section", &peer) }
        }
        ClientOutput::Event(ClientEvent::PeerLeft { peer }) => Output::for_peer("peer-left", &peer),
        ClientOutput::Event(ClientEvent::SkylineProgress { node, percent }) => {
            Output { bytes: vec![percent], ..Output::for_node("skyline-progress", node) }
        }
        ClientOutput::Event(ClientEvent::Crowd { whole, people }) => {
            let numbers = people.iter().flat_map(|dot| {
                let [x, y, z] = dot.position.map(f64::from);
                let [vx, vy, vz] = dot.velocity.map(f64::from);
                [f64::from(dot.id), x, y, z, vx, vy, vz, f64::from(dot.hue[0]), f64::from(dot.hue[1])]
            });
            Output { whole, crowd: Some(numbers.collect()), ..Output::new("crowd") }
        }
        ClientOutput::Event(ClientEvent::Exterior { bounds, hash, bytes }) => {
            Output { bounds: Some(bounds_numbers(bounds, 0)), text: hex(&hash), bytes, ..Output::new("exterior") }
        }
        ClientOutput::Event(ClientEvent::ExteriorMissed { bounds, hash }) => {
            Output { bounds: Some(bounds_numbers(bounds, 0)), text: hex(&hash), ..Output::new("exterior-missed") }
        }
        ClientOutput::Event(ClientEvent::FarBlock { bounds, look }) => {
            let block = Output { bounds: Some(bounds_numbers(bounds, 0)), ..Output::new("far-block") };
            match look {
                Some(Look::Drawing(hash, len)) => Output { text: hex(&hash), length: Some(len), ..block },
                Some(Look::Solids(parts)) => Output { bytes: parts, ..block },
                None => block,
            }
        }
        ClientOutput::Event(ClientEvent::Facade { facade, detail }) => Output {
            text: detail.map_or_else(String::new, |hash| hex(&hash)),
            bounds: Some(bounds_numbers(facade.bounds, 0)),
            bytes: facade.parts,
            ..Output::new("facade")
        },
        ClientOutput::Event(ClientEvent::BlockSeen { block }) => Output {
            text: hex(block.owner.as_bytes()),
            bounds: Some(bounds_numbers(block.bounds, block.max_visitors)),
            ..Output::for_peer("block-seen", &block.host)
        },
        ClientOutput::Event(ClientEvent::BlockGone { host }) => Output::for_peer("block-gone", &host),
        ClientOutput::Event(ClientEvent::PeopleInside { host, people }) => {
            Output { people, ..Output::for_peer("people-inside", &host) }
        }
        ClientOutput::Event(ClientEvent::VisitStarted { host }) => Output::for_peer("visit-started", &host),
        ClientOutput::Event(ClientEvent::VisitRefused { host, reason }) => {
            Output { text: visit_refusal(reason).into(), ..Output::for_peer("visit-refused", &host) }
        }
        ClientOutput::Event(ClientEvent::VisitOver { host }) => Output::for_peer("visit-over", &host),
        // What a host names is the content machine's to fetch and check. The page hears of it
        // from there, as `scene-known` or `scene-refused`.
        ClientOutput::Event(ClientEvent::PeerScene { .. } | ClientEvent::PeerFiles { .. }) => return None,
        ClientOutput::Event(ClientEvent::BlockLive { bounds }) => {
            Output { bounds: claim(bounds), ..Output::new("block-live") }
        }
        ClientOutput::Event(ClientEvent::BlockRefused { bounds, reason }) => {
            Output { bounds: claim(bounds), text: claim_refusal(reason).into(), ..Output::new("block-refused") }
        }
        ClientOutput::Event(ClientEvent::BlockSuspended) => Output::new("block-suspended"),
        ClientOutput::Event(ClientEvent::AvatarReady { file }) => {
            Output { text: hex(&file.hash), ..Output::new("avatar-ready") }
        }
        ClientOutput::Event(ClientEvent::AvatarMissed { file }) => {
            Output { text: hex(&file.hash), ..Output::new("avatar-missed") }
        }
        ClientOutput::Event(ClientEvent::VisitorJoined { peer }) => Output::for_peer("visitor-joined", &peer),
        ClientOutput::Event(ClientEvent::VisitorLeft { peer }) => Output::for_peer("visitor-left", &peer),
        // The payload is the engine's to read: it crosses as it came.
        ClientOutput::Event(ClientEvent::PeerProgram { peer, payload }) => {
            Output { bytes: payload, ..Output::for_peer("peer-program", &peer) }
        }
        ClientOutput::Event(ClientEvent::PeerEmote { peer, id, elapsed_ms, mut clip }) => {
            clip.insert(0, id);
            Output { bytes: clip, time: f64::from(elapsed_ms), ..Output::for_peer("peer-emote", &peer) }
        }
        ClientOutput::Event(ClientEvent::PeerAbout { peer, statement }) => {
            Output { bytes: statement, ..Output::for_peer("peer-about", &peer) }
        }
        ClientOutput::Event(ClientEvent::PeerSaid { peer, text }) => {
            Output { text, ..Output::for_peer("peer-said", &peer) }
        }
        ClientOutput::Event(ClientEvent::FriendSeen { friend }) => Output {
            text: hex(friend.identity.as_bytes()),
            cell: Some([friend.cell.x, friend.cell.z]),
            ..Output::for_peer("friend-seen", &friend.peer)
        },
        ClientOutput::Event(ClientEvent::FriendGone { peer }) => Output::for_peer("friend-gone", &peer),
    })
}

fn time(now_ms: f64) -> u64 {
    if now_ms.is_finite() && now_ms > 0.0 { now_ms as u64 } else { 0 }
}

/// Why a connection to a node ended, as the `text` of `node-lost`.
fn lost_reason(reason: NodeLostReason) -> String {
    match reason {
        NodeLostReason::Disconnected => "disconnected".into(),
        NodeLostReason::Rejected(reason) => format!("rejected: {reason:?}"),
        NodeLostReason::Bye(reason) => format!("bye: {reason:?}"),
        NodeLostReason::ProtocolError => "protocol error".into(),
        NodeLostReason::Older => "older".into(),
        NodeLostReason::Silent => "silent".into(),
        NodeLostReason::Removed => "removed".into(),
    }
}

/// Why a claim was refused, as the `text` of `block-refused`.
fn claim_refusal(reason: ClaimRefusal) -> &'static str {
    match reason {
        ClaimRefusal::OutOfBounds => "out-of-bounds",
        ClaimRefusal::NotOwner => "not-owner",
        ClaimRefusal::IdentityHosting => "identity-hosting",
        ClaimRefusal::Taken => "taken",
    }
}

/// What became of a payload, as the word [`WebClient::send_program`] returns.
fn program_send(answer: ProgramSend) -> &'static str {
    match answer {
        ProgramSend::Queued => "queued",
        ProgramSend::NotLinked => "not-linked",
        ProgramSend::TooLong => "too-long",
        ProgramSend::Full => "full",
    }
}

/// Why a visit was refused, as the `text` of `visit-refused`.
fn visit_refusal(reason: VisitRefusal) -> &'static str {
    match reason {
        VisitRefusal::Full => "full",
        VisitRefusal::TooMany => "too-many",
        VisitRefusal::NoBlock => "no-block",
        VisitRefusal::Incompatible => "incompatible",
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

/// The kind of a person's file that the page calls by this name.
fn person_file(kind: &str) -> Option<PersonFile> {
    match kind {
        "mount" => Some(PersonFile::Mount),
        "avatar" => Some(PersonFile::Avatar),
        _ => None,
    }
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
    use std::cell::Cell as Counter;

    use mv_client_core::PROGRAM_QUEUE_MESSAGES;
    use mv_proto::mv_identity::DeviceIdentity;
    use mv_proto::{
        BLOB_CHUNK_LEN, Block, ByeReason, ClientToNode, DISTRICT_SIZE_M, MAX_PROGRAM_LEN, MAX_SECTION_LEN, PeerBlob,
        PeerUpdate, RejectReason, SessionParams,
    };

    use super::*;

    /// A plausible `Date.now()`.
    const T: f64 = 1_700_000_000_000.0;
    /// `visit_retry_ms` of `ClientConfig::default()`, which is what a `WebClient` runs with.
    const RETRY: f64 = 5_000.0;
    /// The session rules the test nodes hand out.
    const PARAMS: SessionParams =
        SessionParams { announce_min_interval_ms: 100, announce_max_interval_ms: 1000, session_ttl_ms: 3000 };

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
        frame(client, NodeToClient::Welcome(PARAMS), T);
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

    /// A block of four metres each way, hosted by device `n`, with its lowest corner at `min`.
    fn block(n: u8, min: [i32; 2]) -> Block {
        let host = device(n);
        let bounds = BlockBounds { min, size: [4, 4], height: 3 };
        Block { host: host.key.public(), owner: host.id(), bounds, max_visitors: 2 }
    }

    fn listed(client: &mut WebClient, blocks: &[Block]) {
        frame(client, NodeToClient::Blocks { updates: blocks.to_vec(), gone: vec![] }, T);
    }

    /// The avatar stands still at this point on the ground.
    fn stand_at(client: &mut WebClient, x: f32, z: f32, now: f64) {
        let mut floats = [0.0; POSE_FLOATS];
        (floats[0], floats[2]) = (x, z);
        client.set_pose(&floats, now).expect("the pose is 29 finite numbers");
    }

    fn peer_hex(block: &Block) -> String {
        hex(&block.host.0.0)
    }

    #[test]
    fn the_street_and_a_predicted_approach_do_not_start_a_visit() {
        let mut client = web_client();
        sign_in(&mut client, 1);
        let near = block(9, [12, 12]);
        listed(&mut client, &[near]);
        for (x, y, z, vx, vz) in [
            (7.0, 0.0, 14.0, 0.0, 8.7),  // centre of a ten metre lane
            (7.0, 0.0, 14.0, 21.6, 0.0), // sprint straight at the wall
            (10.99, 0.0, 14.0, 0.0, 0.0),
            (11.2, 0.0, 11.2, 0.0, 0.0), // outside the radius at a corner
            (14.0, 4.1, 14.0, 0.0, 0.0), // flying above the roof
        ] {
            let mut pose = [0.0; POSE_FLOATS];
            pose[..6].copy_from_slice(&[x, y, z, vx, 0.0, vz]);
            client.set_pose(&pose, T).unwrap();
            assert!(client.visits().is_empty());
        }
        let visit = ClientToNode::Visit { host: near.host };
        assert!(!to_node(&outputs(&mut client)).contains(&visit));
        stand_at(&mut client, 11.0, 14.0, T);
        assert!(to_node(&outputs(&mut client)).contains(&visit));
        stand_at(&mut client, 10.0, 14.0, T);
        assert!(!client.visits().is_empty());
        stand_at(&mut client, 7.0, 14.0, T);
        assert!(client.visits().is_empty());
    }

    #[test]
    fn a_full_block_is_only_asked_again_at_the_wall() {
        let mut client = web_client();
        sign_in(&mut client, 1);
        let near = block(9, [12, 12]);
        listed(&mut client, &[near]);
        stand_at(&mut client, 11.0, 14.0, T);
        frame(&mut client, NodeToClient::VisitRefused { host: near.host, reason: VisitRefusal::Full }, T);
        outputs(&mut client);
        stand_at(&mut client, 10.0, 14.0, T);
        client.tick(T + RETRY);
        let visit = ClientToNode::Visit { host: near.host };
        assert!(!to_node(&outputs(&mut client)).contains(&visit));
        stand_at(&mut client, 11.0, 14.0, T + RETRY);
        assert!(to_node(&outputs(&mut client)).contains(&visit));
    }

    #[test]
    fn the_visits_are_listed_as_host_and_standing_through_asking_visiting_waiting_and_refused() {
        let mut client = web_client();
        sign_in(&mut client, 1);
        let near = block(9, [12, 12]);
        let host = peer_hex(&near);
        listed(&mut client, &[near]);
        assert_eq!(client.visits(), Vec::<String>::new(), "no pose yet, so nothing is near");

        stand_at(&mut client, 11.0, 12.0, T);
        assert_eq!(client.visits(), [host.clone(), "asking".into()]);
        assert_eq!(events(&mut client), [("block-seen", host.clone(), hex(near.owner.as_bytes()))]);

        frame(&mut client, NodeToClient::Visiting { host: near.host }, T);
        assert_eq!(client.visits(), [host.clone(), "visiting".into()]);
        assert_eq!(events(&mut client), [("visit-started", host.clone(), String::new())]);

        // The node ends the visit. The block is still listed and near, so the client waits to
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
            VisitStatus::Refused(VisitRefusal::NoBlock),
            VisitStatus::Refused(VisitRefusal::Incompatible),
            VisitStatus::Waiting,
        ];
        let spelt: Vec<&str> = all.into_iter().map(visit_status).collect();
        assert_eq!(spelt, ["asking", "visiting", "full", "too-many", "no-block", "incompatible", "waiting"]);
    }

    /// Two blocks in a world of nodes 1, 2 and 3: one in a district node 1 arbitrates, as the first or the
    /// second, and one in a district the other two arbitrate.
    fn one_block_of_node_1_and_one_of_the_others() -> (Block, Block) {
        let find = |host: u8, of_node_1: bool| {
            (0..64)
                .map(|x| block(host, [x * DISTRICT_SIZE_M + 12, 12]))
                .find(|block| {
                    let nodes = nodes_of_district(&world_of_three(), block.bounds.min[0].into(), 10.0);
                    nodes.is_some_and(|nodes| nodes.contains(&node_hex(1))) == of_node_1
                })
                .expect("each of three nodes arbitrates some district out of 64, and not every one")
        };
        (find(11, true), find(12, false))
    }

    fn world_of_three() -> Vec<String> {
        vec![node_hex(1), node_hex(2), node_hex(3)]
    }

    #[test]
    fn the_nodes_of_a_district_are_named_with_the_first_before_the_second() {
        // The values `mv_proto::district_nodes` gives for other implementations to check against.
        let four: Vec<String> = (1..=4).map(node_hex).collect();
        let both = Some(vec![node_hex(2), node_hex(1)]);
        let district = [-3.0 * f64::from(DISTRICT_SIZE_M), 7.0 * f64::from(DISTRICT_SIZE_M)];
        assert_eq!(nodes_of_district(&four, district[0], district[1]), both);
        // Every point of the district, and none beside it.
        let last = f64::from(DISTRICT_SIZE_M) - 0.01;
        assert_eq!(nodes_of_district(&four, district[0] + last, district[1] + last), both);
        let beside = District::of(-4 * DISTRICT_SIZE_M, 7 * DISTRICT_SIZE_M);
        let first = mv_proto::district_owner(beside, &[1, 2, 3, 4].map(node_id)).map(|node| hex(&node.0.0));
        assert_eq!(nodes_of_district(&four, district[0] - 0.01, district[1]).map(|nodes| nodes[0].clone()), first);

        assert_eq!(nodes_of_district(&four[..1], 0.0, 0.0), Some(vec![node_hex(1)]), "a world of one node");
        assert_eq!(nodes_of_district(&[], 0.0, 0.0), Some(vec![]));
        assert_eq!(nodes_of_district(&[node_hex(1), "01".into()], 0.0, 0.0), None);
    }

    #[test]
    // While the oldest version is the newest, as in release 1, the versions above the oldest are none.
    #[allow(clippy::reversed_empty_ranges)]
    fn a_node_that_is_older_is_offered_an_older_version_down_to_the_oldest_and_then_the_newest_again() {
        let mut client = web_client();
        let nonce = Bytes32([0x5a; 32]);
        let offered = |client: &mut WebClient| {
            client.node_connected(0, &node_hex(1), T).expect("the id is hex");
            frame(client, NodeToClient::Challenge { node: node_id(1), nonce }, T);
            match &to_node(&outputs(client))[..] {
                [ClientToNode::Auth { version, .. }] => *version,
                sent => panic!("expected one Auth, got {sent:?}"),
            }
        };
        for version in (mv_proto::NODE_VERSION_OLDEST + 1..=mv_proto::NODE_VERSION).rev() {
            assert_eq!(offered(&mut client), version);
            frame(&mut client, NodeToClient::Reject(RejectReason::UnsupportedVersion), T);
            assert_eq!(kinds(&mut client)[0], ("node-lost", String::new(), "older".into()));
        }
        // Each version before is offered at once, down to the oldest the client speaks.
        assert_eq!(offered(&mut client), mv_proto::NODE_VERSION_OLDEST);
        frame(&mut client, NodeToClient::Reject(RejectReason::UnsupportedVersion), T);
        let lost = kinds(&mut client);
        assert_eq!(lost[0], ("node-lost", String::new(), "rejected: UnsupportedVersion".into()));
        assert_eq!((offered(&mut client), client.node_version(0)), (mv_proto::NODE_VERSION, None));
    }

    #[test]
    fn a_node_that_falls_silent_is_lost_as_that() {
        let mut client = web_client();
        sign_in(&mut client, 1);
        assert_eq!(client.node_version(0), Some(mv_proto::NODE_VERSION));
        for seconds in (3..15).step_by(3) {
            client.tick(T + f64::from(seconds) * 1_000.0);
            assert_eq!(kinds(&mut client), []);
        }
        client.tick(T + 15_000.0);
        assert_eq!(events(&mut client)[0], ("node-lost", String::new(), "silent".into()));
        assert_eq!(client.node_version(0), None);
    }

    #[test]
    fn every_reason_a_node_is_lost_for_has_a_text_of_its_own() {
        let all = [
            NodeLostReason::Disconnected,
            NodeLostReason::Older,
            NodeLostReason::Silent,
            NodeLostReason::Removed,
            NodeLostReason::Rejected(RejectReason::Full),
            NodeLostReason::Bye(ByeReason::Replaced),
            NodeLostReason::ProtocolError,
        ];
        let texts = all.map(lost_reason);
        let expected =
            ["disconnected", "older", "silent", "removed", "rejected: Full", "bye: Replaced", "protocol error"];
        assert_eq!(texts, expected);
    }

    #[test]
    fn with_the_world_set_a_block_from_a_node_that_does_not_arbitrate_its_district_is_not_shown() {
        let (own, others) = one_block_of_node_1_and_one_of_the_others();
        let mut client = web_client();
        client.set_world(world_of_three(), vec![], vec![], vec![], vec![], T).expect("the ids are hex");
        sign_in(&mut client, 1);
        listed(&mut client, &[own, others]);
        assert_eq!(events(&mut client), [("block-seen", peer_hex(&own), hex(own.owner.as_bytes()))]);
    }

    #[test]
    fn with_no_world_set_every_block_is_shown_and_setting_it_takes_back_what_does_not_count() {
        let (own, others) = one_block_of_node_1_and_one_of_the_others();
        let mut client = web_client();
        sign_in(&mut client, 1);
        listed(&mut client, &[own, others]);
        let seen: Vec<String> =
            events(&mut client).into_iter().map(|(kind, peer, _)| format!("{kind} {peer}")).collect();
        assert_eq!(seen.len(), 2);
        assert!(seen.contains(&format!("block-seen {}", peer_hex(&own))));
        assert!(seen.contains(&format!("block-seen {}", peer_hex(&others))));

        client.set_world(world_of_three(), vec![], vec![], vec![], vec![], T).expect("the ids are hex");
        assert_eq!(events(&mut client), [("block-gone", peer_hex(&others), String::new())]);
    }

    #[test]
    fn a_world_list_is_taken_only_if_every_id_in_it_is_one() {
        assert_eq!(node_ids_from_hex(&[]), Some(vec![]));
        assert_eq!(node_ids_from_hex(&[node_hex(1), node_hex(2)]), Some(vec![node_id(1), node_id(2)]));
        assert_eq!(node_ids_from_hex(&[node_hex(1), "ab".into()]), None);
    }

    // ---- areas ----

    /// The four lists of an area "east", districts 2 to 5 along x and -2 to 3 along z, of nodes 3 and 4,
    /// whose blocks keep 20 m from the avenues and 30 m from each other and are at most 100 m long.
    type Areas = (Vec<i32>, Vec<String>, Vec<String>, Vec<u32>);

    fn east() -> Areas {
        (vec![2, -2, 5, 3, 20, 30, 100], vec!["east".into()], vec![node_hex(3), node_hex(4)], vec![2])
    }

    fn four() -> Vec<String> {
        (1..=4).map(node_hex).collect()
    }

    fn error_of((numbers, names, nodes, counts): Areas) -> Option<String> {
        world_error(four(), numbers, names, nodes, counts)
    }

    #[test]
    fn a_world_with_areas_is_allowed_or_says_what_is_wrong_and_with_which_area() {
        assert_eq!(error_of((vec![], vec![], vec![], vec![])), None, "no areas");
        assert_eq!(error_of(east()), None);

        let with = |at: usize, number: i32| {
            let (mut numbers, names, nodes, counts) = east();
            numbers[at] = number;
            error_of((numbers, names, nodes, counts))
        };
        assert_eq!(with(4, 2), Some("east: a margin is 4 to 64 m, and this one is 2".into()));
        assert_eq!(with(5, 65), Some("east: a gap is 4 to 64 m, and this one is 65".into()));
        assert_eq!(with(6, 217), Some("east: the longest side is 1 to 216 m with this margin, and is 217".into()));
        assert_eq!(with(6, -1), Some("east: a margin, a gap and a longest side are whole metres, 0 to 65535".into()));
        assert_eq!(with(0, -1), Some("east: the four districts around the start of the world are in no area".into()));
        assert_eq!(with(2, 1), Some("east: the first district of an area has the lowest x and z".into()));

        let (numbers, _, nodes, counts) = east();
        let named = |name: &str| error_of((numbers.clone(), vec![name.into()], nodes.clone(), counts.clone()));
        assert_eq!(named("East"), Some("\"East\": an area's name is 1 to 32 of a to z, 0 to 9 and -".into()));

        let (numbers, names, _, _) = east();
        let unlisted = (numbers.clone(), names.clone(), vec![node_hex(3), node_hex(9)], vec![2]);
        assert_eq!(error_of(unlisted), Some("east: each of its nodes is on the world's list, and comes once".into()));
        let short = (numbers.clone(), names.clone(), vec![node_hex(3)], vec![2]);
        assert_eq!(error_of(short), Some("the counts of the areas' nodes do not add up to the nodes given".into()));
        let lopsided = (numbers[..6].to_vec(), names.clone(), vec![node_hex(3)], vec![1]);
        assert_eq!(error_of(lopsided), Some("each area has a name, 7 numbers and a count of nodes".into()));
        let not_hex = (numbers, names, vec!["03".into()], vec![1]);
        assert_eq!(error_of(not_hex), Some(NOT_A_NODE_ID.into()));
    }

    #[test]
    fn the_nodes_of_a_district_in_an_area_are_two_of_its_own_and_elsewhere_two_of_the_rest() {
        let size = f64::from(DISTRICT_SIZE_M);
        let (numbers, names, nodes, counts) = east();
        let of = |x: f64, z: f64| {
            let arbiters =
                district_nodes_in(four(), numbers.clone(), names.clone(), nodes.clone(), counts.clone(), x, z);
            let mut arbiters = arbiters.unwrap_or_else(|_| panic!("the world is allowed"));
            arbiters.sort();
            arbiters
        };
        assert_eq!(of(3.0 * size + 1.0, 0.0), [node_hex(3), node_hex(4)]);
        assert_eq!(of(5.0 * size + size - 0.01, 3.0 * size), [node_hex(3), node_hex(4)], "the far corner");
        assert_eq!(of(6.0 * size, 0.0), [node_hex(1), node_hex(2)], "beside it");
        assert_eq!(of(-10.0 * size, 0.0), [node_hex(1), node_hex(2)]);
        // With no areas it is `district_nodes`.
        let plain = district_nodes_in(four(), vec![], vec![], vec![], vec![], 3.0 * size, 0.0).ok();
        assert_eq!(plain, nodes_of_district(&four(), 3.0 * size, 0.0));
    }

    #[test]
    fn the_wanted_nodes_follow_the_avatar_in_a_world_with_areas_and_are_all_in_one_without() {
        let mut client = web_client();
        client.set_world(four(), vec![], vec![], vec![], vec![], T).expect("the world is allowed");
        assert_eq!(client.wanted_nodes(), four());

        let (numbers, names, nodes, counts) = east();
        client.set_world(four(), numbers, names, nodes, counts, T).expect("the world is allowed");
        let mut floats = [0.0; POSE_FLOATS];
        floats[0] = 3.5 * f32::from(DISTRICT_SIZE_M as u16);
        floats[2] = 0.5 * f32::from(DISTRICT_SIZE_M as u16);
        client.set_pose(&floats, T).expect("a pose");
        assert_eq!(client.wanted_nodes(), [node_hex(3), node_hex(4)], "in the middle of east");
        floats[0] = -10.0 * f32::from(DISTRICT_SIZE_M as u16);
        client.set_pose(&floats, T).expect("a pose");
        assert_eq!(client.wanted_nodes(), [node_hex(1), node_hex(2)], "far from it");

        // A claim that breaks east's rules is refused at once: 12 m from the avenue, where east keeps 20.
        let size = DISTRICT_SIZE_M;
        client.claim(&[3 * size + 12, 12, 10, 10, 8], 4, T).expect("the numbers are bounds");
        assert_eq!(events(&mut client).last().map(|(kind, ..)| *kind), Some("block-refused"));
        assert_eq!(client.hosting(), None);
    }

    // ---- hosting ----

    /// The box the hosting tests claim, as the five numbers [`WebClient::claim`] takes.
    const BOX: [i32; 5] = [12, 12, 4, 4, 3];

    /// The same box as the client and the node name it.
    fn the_box() -> BlockBounds {
        BlockBounds { min: [12, 12], size: [4, 4], height: 3 }
    }

    /// A client made with a host's options at [`T`], for the same identity and device as
    /// [`web_client`]. It has not been told the world's list of nodes.
    fn made_as_host() -> WebClient {
        WebClient::with_options(&[1; 32], &[2; 32], &ClientOptions::host(), T).expect("both seeds are 32 bytes")
    }

    /// A host's client in a world of node 1 alone, signed in to it, with no outputs pending.
    fn host_client() -> WebClient {
        let mut client = made_as_host();
        client.set_world(vec![node_hex(1)], vec![], vec![], vec![], vec![], T).expect("the id is hex");
        sign_in(&mut client, 1);
        client
    }

    /// A host's client whose claim of [`BOX`] for `cap` visitors the node has granted, with no
    /// outputs pending.
    fn live_host(cap: u16) -> WebClient {
        let mut client = host_client();
        client.claim(&BOX, cap, T).expect("the numbers are bounds");
        frame(&mut client, NodeToClient::Claimed { bounds: the_box() }, T);
        let seen = events(&mut client);
        assert_eq!(seen, [("block-live", String::new(), String::new())]);
        client
    }

    /// The messages for a node among these outputs, decoded.
    fn to_node(outputs: &[Output]) -> Vec<ClientToNode> {
        let sent = outputs.iter().filter(|output| output.kind == "send-node");
        sent.map(|output| ClientToNode::decode(&output.bytes).expect("the client sends what decodes")).collect()
    }

    /// What the `Scene` messages among these outputs name, in order.
    fn scenes_named(outputs: &[Output]) -> Vec<Option<BlobRef>> {
        let sent = outputs.iter().filter(|output| output.kind == "send-reliable");
        sent.filter_map(|output| match PeerReliable::decode(&output.bytes).expect("the client sends what decodes") {
            PeerReliable::Scene { manifest } => Some(manifest),
            _ => None,
        })
        .collect()
    }

    /// The kind of each of these outputs, without the messages to a node.
    fn kinds_of(outputs: &[Output]) -> Vec<&'static str> {
        outputs.iter().map(|output| output.kind).filter(|kind| *kind != "send-node").collect()
    }

    /// The node introduces device `n` to the client, the link to it opens and its `Hello`
    /// arrives: it is joined. Returns its key in hex.
    fn link_joined(client: &mut WebClient, n: u8) -> String {
        let peer = device(n);
        let key = hex(&peer.key.public().0.0);
        let introduced = PeerUpdate { peer: peer.key.public(), identity: peer.id(), receive: false, send: false };
        frame(client, NodeToClient::Peers { updates: vec![introduced], gone: vec![] }, T);
        client.link_opened(&key, T);
        client.link_reliable(&key, &PeerReliable::Hello { cert: peer.cert }.encode(), T);
        key
    }

    #[test]
    fn a_claim_the_node_grants_is_reported_live_with_its_box_and_its_cap() {
        let mut client = host_client();
        assert_eq!(client.hosting(), None, "nothing is claimed yet");

        client.claim(&BOX, 5, T).expect("the numbers are bounds");
        let asked = outputs(&mut client);
        assert_eq!(to_node(&asked), [ClientToNode::Claim { bounds: the_box(), max_visitors: 5 }]);
        assert_eq!(asked.len(), 1, "nothing is reported until the node answers");
        assert_eq!(client.hosting(), Some(vec![12, 12, 4, 4, 3, 5, 0, 0, -1]));

        frame(&mut client, NodeToClient::Claimed { bounds: the_box() }, T);
        let live = outputs(&mut client);
        assert_eq!(live.len(), 1);
        assert_eq!((live[0].kind, live[0].bounds), ("block-live", Some([12, 12, 4, 4, 3, 5])));
        assert_eq!(client.hosting(), Some(vec![12, 12, 4, 4, 3, 5, 1, 1, -1]));

        // Claiming exactly what it hosts asks nothing and reports nothing.
        client.claim(&BOX, 5, T).expect("the numbers are bounds");
        assert!(client.poll().is_none());

        // The same box with another cap is a change of the claim, answered like any other.
        client.claim(&BOX, 7, T).expect("the numbers are bounds");
        assert_eq!(to_node(&outputs(&mut client)), [ClientToNode::Claim { bounds: the_box(), max_visitors: 7 }]);
        assert_eq!(client.hosting(), Some(vec![12, 12, 4, 4, 3, 7, 0, 0, -1]));
        frame(&mut client, NodeToClient::Claimed { bounds: the_box() }, T);
        let live = outputs(&mut client);
        assert_eq!(live.len(), 1);
        assert_eq!((live[0].kind, live[0].bounds), ("block-live", Some([12, 12, 4, 4, 3, 7])));
        assert_eq!(client.hosting(), Some(vec![12, 12, 4, 4, 3, 7, 1, 1, -1]));

        // Releasing tells the node and reports nothing: there is no visitor to report as left.
        client.release(T);
        let released = outputs(&mut client);
        assert_eq!(to_node(&released), [ClientToNode::Release]);
        assert_eq!(released.len(), 1);
        assert_eq!(client.hosting(), None);
    }

    #[test]
    fn a_claim_is_refused_with_its_box_its_cap_and_the_reason_for_each_reason_there_is() {
        // The reason, the box and the cap of the one output these are, which must be a refusal.
        fn refusal(outputs: &[Output]) -> (&str, Option<[i32; 6]>) {
            assert_eq!(outputs.len(), 1, "a refusal is one output");
            assert_eq!((outputs[0].kind, outputs[0].peer.as_str()), ("block-refused", ""));
            (outputs[0].text.as_str(), outputs[0].bounds)
        }

        // A box no block may have is refused by the client itself, and no node is asked.
        let mut client = host_client();
        client.claim(&[10, 10, 0, 4, 3], 5, T).expect("the numbers are bounds");
        assert_eq!(refusal(&outputs(&mut client)), ("out-of-bounds", Some([10, 10, 0, 4, 3, 5])));
        assert_eq!(client.hosting(), None);

        // So is any box while the client does not know which node arbitrates its district.
        let mut client = made_as_host();
        sign_in(&mut client, 1);
        client.claim(&BOX, 5, T).expect("the numbers are bounds");
        assert_eq!(refusal(&outputs(&mut client)), ("not-owner", Some([12, 12, 4, 4, 3, 5])));
        assert_eq!(client.hosting(), None);

        // A node refuses for any of the four reasons, and the client stops asking.
        let reasons = [
            (ClaimRefusal::OutOfBounds, "out-of-bounds"),
            (ClaimRefusal::NotOwner, "not-owner"),
            (ClaimRefusal::IdentityHosting, "identity-hosting"),
            (ClaimRefusal::Taken, "taken"),
        ];
        for (reason, text) in reasons {
            assert_eq!(claim_refusal(reason), text);
            let mut client = host_client();
            client.claim(&BOX, 5, T).expect("the numbers are bounds");
            assert_eq!(outputs(&mut client).len(), 1, "the claim is sent");
            frame(&mut client, NodeToClient::ClaimRefused { bounds: the_box(), reason }, T);
            assert_eq!(refusal(&outputs(&mut client)), (text, Some([12, 12, 4, 4, 3, 5])));
            assert_eq!(client.hosting(), None);
            client.tick(T + 60_000.0);
            assert_eq!(to_node(&outputs(&mut client)), [], "it does not claim again by itself");
        }
    }

    #[test]
    fn a_block_only_the_second_node_holds_is_live_and_said_to_be_held_there_alone() {
        let mut client = made_as_host();
        // In this district one of the two is first and the other second. The client is signed in to the second.
        let both = nodes_of_district(&[node_hex(1), node_hex(2)], BOX[0].into(), BOX[1].into()).expect("ids in hex");
        client.set_world(both.clone(), vec![], vec![], vec![], vec![], T).expect("the ids are hex");
        sign_in(&mut client, if both[1] == node_hex(1) { 1 } else { 2 });
        client.claim(&BOX, 5, T).expect("the numbers are bounds");
        frame(&mut client, NodeToClient::Claimed { bounds: the_box() }, T);
        assert_eq!(events(&mut client), [], "the first may still be reached");
        assert_eq!(client.hosting(), Some(vec![12, 12, 4, 4, 3, 5, 0, 0, 0]));
        client.tick(T + 10_000.0);
        assert_eq!(events(&mut client), [("block-live", String::new(), String::new())]);
        assert_eq!(client.hosting(), Some(vec![12, 12, 4, 4, 3, 5, 1, 0, 1]));
    }

    #[test]
    fn a_block_only_the_first_node_holds_is_live_and_said_not_to_be_held_by_the_second() {
        let mut client = made_as_host();
        let both = nodes_of_district(&[node_hex(1), node_hex(2)], BOX[0].into(), BOX[1].into()).expect("ids in hex");
        client.set_world(both.clone(), vec![], vec![], vec![], vec![], T).expect("the ids are hex");
        sign_in(&mut client, if both[0] == node_hex(1) { 1 } else { 2 });
        client.claim(&BOX, 5, T).expect("the numbers are bounds");
        client.tick(T + 10_000.0);
        frame(&mut client, NodeToClient::Claimed { bounds: the_box() }, T + 10_000.0);
        assert_eq!(events(&mut client), [("block-live", String::new(), String::new())]);
        assert_eq!(client.hosting(), Some(vec![12, 12, 4, 4, 3, 5, 1, 1, 0]));
    }

    #[test]
    fn a_change_of_the_claim_that_is_refused_leaves_the_block_as_it_was() {
        let mut client = live_host(5);
        let moved = BlockBounds { min: [26, 12], size: [6, 6], height: 4 };
        client.claim(&[26, 12, 6, 6, 4], 9, T).expect("the numbers are bounds");
        assert_eq!(to_node(&outputs(&mut client)), [ClientToNode::Claim { bounds: moved, max_visitors: 9 }]);
        assert_eq!(client.hosting(), Some(vec![26, 12, 6, 6, 4, 9, 0, 0, -1]));

        frame(&mut client, NodeToClient::ClaimRefused { bounds: moved, reason: ClaimRefusal::Taken }, T);
        let refused = outputs(&mut client);
        assert_eq!(refused.len(), 1);
        // The output names the box and the cap that were refused, not what the client is left with.
        assert_eq!((refused[0].kind, refused[0].text.as_str()), ("block-refused", "taken"));
        assert_eq!(refused[0].bounds, Some([26, 12, 6, 6, 4, 9]));
        assert_eq!(client.hosting(), Some(vec![12, 12, 4, 4, 3, 5, 1, 1, -1]));
    }

    #[test]
    fn the_bounds_of_a_claim_are_five_numbers_a_box_can_have() {
        assert_eq!(bounds_from_numbers(&BOX), Some(the_box()));
        let largest = BlockBounds { min: [i32::MIN, i32::MAX], size: [65535, 0], height: 65535 };
        assert_eq!(bounds_from_numbers(&[i32::MIN, i32::MAX, 65535, 0, 65535]), Some(largest));
        assert_eq!(bounds_from_numbers(&[10, 10, 4, 4]), None, "four numbers");
        assert_eq!(bounds_from_numbers(&[10, 10, 4, 4, 3, 5]), None, "six numbers");
        assert_eq!(bounds_from_numbers(&[10, 10, -1, 4, 3]), None);
        assert_eq!(bounds_from_numbers(&[10, 10, 4, 65536, 3]), None);
        assert_eq!(bounds_from_numbers(&[10, 10, 4, 4, -3]), None);
        // And back: the six numbers of an output begin with the five of a claim.
        assert_eq!(bounds_numbers(the_box(), 5)[..5], BOX);
    }

    #[test]
    fn a_block_whose_node_is_lost_is_suspended_and_live_again_when_the_claim_returns() {
        let mut client = live_host(5);
        let visitor = device(7).key.public();
        frame(&mut client, NodeToClient::VisitorJoined { peer: visitor }, T);
        assert_eq!(events(&mut client), [("visitor-joined", hex(&visitor.0.0), String::new())]);

        // The node is lost. Its visitors are gone with the claim it held.
        client.node_disconnected(0, T + 1.0);
        let lost = outputs(&mut client);
        assert_eq!(kinds_of(&lost), ["node-lost", "visitor-left", "block-suspended"]);
        assert_eq!(lost[2].bounds, None);
        assert_eq!(client.hosting(), Some(vec![12, 12, 4, 4, 3, 5, 0, 0, -1]), "the client still wants the block");
        assert_eq!(client.visitors(), Vec::<String>::new());

        // Signed in to the node again, the client claims again without being asked.
        client.node_connected(0, &node_hex(1), T + 2.0).expect("the id is hex");
        frame(&mut client, NodeToClient::Challenge { node: node_id(1), nonce: Bytes32([0x5a; 32]) }, T + 2.0);
        frame(&mut client, NodeToClient::Welcome(PARAMS), T + 2.0);
        let back = outputs(&mut client);
        assert_eq!(kinds_of(&back), ["node-ready"]);
        assert_eq!(to_node(&back).last(), Some(&ClientToNode::Claim { bounds: the_box(), max_visitors: 5 }));
        assert_eq!(client.hosting(), Some(vec![12, 12, 4, 4, 3, 5, 0, 0, -1]));

        frame(&mut client, NodeToClient::Claimed { bounds: the_box() }, T + 2.0);
        let live = outputs(&mut client);
        assert_eq!(live.len(), 1);
        assert_eq!((live[0].kind, live[0].bounds), ("block-live", Some([12, 12, 4, 4, 3, 5])));
        assert_eq!(client.hosting(), Some(vec![12, 12, 4, 4, 3, 5, 1, 1, -1]));
    }

    #[test]
    fn a_visitor_that_joins_is_sent_the_scene_and_served_its_manifest_and_blobs() {
        let mut client = live_host(5);
        let (small, large) = two_blobs();
        let encoded = three_files(&small, &large).encode().expect("the manifest is valid");
        let scene = name(&encoded);
        assert_eq!(client.put_scene(&encoded, vec![large.clone(), small.clone()], T), Ok(hex(&scene.hash)));
        assert!(client.poll().is_none(), "there is nobody to tell yet");

        // The node admits a visitor. Its link is not joined yet, so it is sent nothing.
        let visitor = device(7).key.public();
        let peer = hex(&visitor.0.0);
        frame(&mut client, NodeToClient::VisitorJoined { peer: visitor }, T);
        assert_eq!(events(&mut client), [("visitor-joined", peer.clone(), String::new())]);
        assert_eq!(client.visitors(), [peer.as_str()]);
        assert_eq!(client.scenes_sent(), 0.0);

        // Its link is joined: it is sent the scene's name.
        assert_eq!(link_joined(&mut client, 7), peer);
        let joined = outputs(&mut client);
        assert!(kinds_of(&joined).contains(&"peer-joined"), "{:?}", kinds_of(&joined));
        assert_eq!(scenes_named(&joined), [Some(scene)]);
        assert_eq!(client.scenes_sent(), 1.0);

        // It asks for the manifest and for a blob, as a client that visits does, and is sent
        // each as the `send-blob` output the page carries.
        client.link_blob(&peer, &PeerBlob::Get { id: 0, blob: scene, first: 0 }.encode(), T);
        let served = outputs(&mut client);
        assert_eq!(kinds_of(&served), ["send-blob"]);
        assert_eq!(served[0].peer, peer);
        assert_eq!(blob_messages(&served), [PeerBlob::Chunk { id: 0, index: 0, data: encoded }]);
        client.link_blob_queued(&peer, 0, T);
        client.link_blob(&peer, &PeerBlob::Get { id: 1, blob: name(&small), first: 0 }.encode(), T);
        assert_eq!(blob_messages(&outputs(&mut client)), [PeerBlob::Chunk { id: 1, index: 0, data: small.clone() }]);
        // What the scene does not list is not served, whoever asks.
        let other = BlobRef { hash: [7; 32], len: 500 };
        client.link_blob(&peer, &PeerBlob::Get { id: 2, blob: other, first: 0 }.encode(), T);
        assert_eq!(blob_messages(&outputs(&mut client)), [PeerBlob::Missing { id: 2 }]);

        // A new scene is named to the visitor at once, and so is a block that is emptied, which
        // is not counted as a scene sent.
        let fewer = Manifest::numbered(vec![name(&small)]);
        let fewer = fewer.encode().expect("the manifest is valid");
        assert_eq!(client.put_scene(&fewer, vec![], T), Ok(hex(&name(&fewer).hash)));
        assert_eq!(scenes_named(&outputs(&mut client)), [Some(name(&fewer))]);
        assert_eq!(client.scenes_sent(), 2.0);
        client.clear_scene(T);
        assert_eq!(scenes_named(&outputs(&mut client)), [None]);
        assert_eq!(client.scenes_sent(), 2.0);
        client.link_blob(&peer, &PeerBlob::Get { id: 3, blob: name(&small), first: 0 }.encode(), T);
        assert_eq!(blob_messages(&outputs(&mut client)), [PeerBlob::Missing { id: 3 }]);
    }

    #[test]
    fn a_visitor_that_leaves_is_reported_and_served_no_more_and_a_release_reports_every_visitor_left() {
        let mut client = live_host(5);
        let (small, large) = two_blobs();
        let encoded = three_files(&small, &large).encode().expect("the manifest is valid");
        let scene = name(&encoded);
        client.put_scene(&encoded, vec![small, large], T).expect("the scene is whole");
        let visitor = device(7).key.public();
        let peer = link_joined(&mut client, 7);
        frame(&mut client, NodeToClient::VisitorJoined { peer: visitor }, T);
        let arrived = outputs(&mut client);
        assert_eq!(kinds_of(&arrived).last(), Some(&"send-reliable"), "the scene is named to it");
        assert_eq!(client.scenes_sent(), 1.0);

        // The node says the visitor left. Its link stands, and it is served nothing over it.
        frame(&mut client, NodeToClient::VisitorLeft { peer: visitor }, T);
        assert_eq!(events(&mut client), [("visitor-left", peer.clone(), String::new())]);
        assert_eq!(client.visitors(), Vec::<String>::new());
        client.link_blob(&peer, &PeerBlob::Get { id: 0, blob: scene, first: 0 }.encode(), T);
        assert_eq!(blob_messages(&outputs(&mut client)), [PeerBlob::Missing { id: 0 }]);

        // It comes back, with a second visitor whose link is not joined, and is named the scene
        // again. Then the host releases its block: both are reported as having left.
        let second = device(8).key.public();
        frame(&mut client, NodeToClient::VisitorJoined { peer: visitor }, T);
        frame(&mut client, NodeToClient::VisitorJoined { peer: second }, T);
        assert_eq!(scenes_named(&outputs(&mut client)), [Some(scene)]);
        assert_eq!(client.scenes_sent(), 2.0);
        let mut both = vec![peer.clone(), hex(&second.0.0)];
        both.sort();
        assert_eq!(client.visitors(), both);

        client.release(T);
        let released = outputs(&mut client);
        assert_eq!(to_node(&released), [ClientToNode::Release]);
        assert_eq!(kinds_of(&released), ["visitor-left", "visitor-left"]);
        let mut left: Vec<String> =
            released.iter().filter(|output| output.kind == "visitor-left").map(|output| output.peer.clone()).collect();
        left.sort();
        assert_eq!(left, both);
        assert_eq!(client.visitors(), Vec::<String>::new());
        assert_eq!(client.hosting(), None);
        // The scene outlives the claim.
        assert_eq!(client.own_scene(), Some(hex(&scene.hash)));
    }

    #[test]
    fn a_client_that_claims_nothing_is_told_of_no_visitor() {
        // It holds no claim, so what a node says of visitors is ignored.
        let peer = device(9).key.public();
        let mut client = web_client();
        sign_in(&mut client, 1);
        frame(&mut client, NodeToClient::VisitorJoined { peer }, T);
        frame(&mut client, NodeToClient::VisitorLeft { peer }, T);
        assert!(client.poll().is_none());
        assert_eq!(client.visitors(), Vec::<String>::new());
        assert_eq!(client.hosting(), None);
    }

    #[test]
    fn a_scene_is_put_in_force_by_its_manifest_and_its_blobs_and_taken_out_again() {
        // A scene does not wait for a claim.
        let mut client = host_client();
        assert_eq!(client.own_scene(), None);
        let (small, large) = two_blobs();
        let manifest = three_files(&small, &large);
        let encoded = manifest.encode().expect("the manifest is valid");

        // Bytes that are no manifest, a blob too few and a blob too many each fail with a
        // sentence, and change nothing.
        let not_one = Manifest::decode(&[0xff; 9]).expect_err("these bytes are no manifest").to_string();
        assert_eq!(client.put_scene(&[0xff; 9], vec![], T), Err(not_one));
        assert_eq!(
            client.put_scene(&encoded, vec![small.clone()], T),
            Err("blob 1 of the manifest was not given and is not held".into())
        );
        assert_eq!(
            client.put_scene(&encoded, vec![small.clone(), large.clone(), bytes(3, 50)], T),
            Err("blob 2 of those given is not listed by the manifest".into())
        );
        assert_eq!(client.own_scene(), None);
        assert_eq!(client.held(&hex(&name(&small).hash)), None);

        // The blobs come in any order. The client holds them, and the manifest as a blob too.
        let scene = hex(&name(&encoded).hash);
        assert_eq!(client.put_scene(&encoded, vec![large.clone(), small.clone()], T), Ok(scene.clone()));
        assert_eq!(client.own_scene(), Some(scene.clone()));
        assert_eq!(client.held(&hex(&name(&small).hash)), Some(&small[..]));
        assert_eq!(client.held(&hex(&name(&large).hash)), Some(&large[..]));
        assert_eq!(client.held(&scene), Some(&encoded[..]));

        // A scene that lists blobs of the one in force need not be given them again.
        let resized = Manifest { size: [8, 4, 8], ..manifest }.encode().expect("the manifest is valid");
        let next = hex(&name(&resized).hash);
        assert_ne!(next, scene);
        assert_eq!(client.put_scene(&resized, vec![], T), Ok(next.clone()));
        assert_eq!(client.own_scene(), Some(next));

        client.clear_scene(T);
        assert_eq!(client.own_scene(), None);
        client.clear_scene(T);
        assert_eq!(client.own_scene(), None);
        assert!(client.poll().is_none(), "with no visitor a scene is nobody's news");
    }

    /// Carries what `from` has for the peer at the other end of its one link to `to`, as the
    /// page of each would over a link that takes everything at once. Returns what `from` had
    /// for its page meanwhile.
    fn deliver(from: &mut WebClient, to: &mut WebClient, now: f64) -> Vec<(&'static str, String, String)> {
        let page = deliver_outputs(from, to, now);
        page.into_iter().map(|output| (output.kind, output.peer, output.text)).collect()
    }

    /// The same, with what `from` had for its page as the outputs they are.
    fn deliver_outputs(from: &mut WebClient, to: &mut WebClient, now: f64) -> Vec<Output> {
        let (sender, receiver) = (from.key(), to.key());
        let mut page = Vec::new();
        let mut blobs_sent = false;
        while let Some(output) = from.poll() {
            match output.kind {
                "send-reliable" => to.link_reliable(&sender, &output.bytes, now),
                "send-datagram" => to.link_datagram(&sender, &output.bytes, now),
                "send-blob" => {
                    blobs_sent = true;
                    to.link_blob(&sender, &output.bytes, now);
                }
                _ => page.push(output),
            }
        }
        if blobs_sent {
            from.link_blob_queued(&receiver, 0, now);
        }
        page
    }

    /// A host's client with a live block for five visitors, and a tab's client of another
    /// identity that is a visitor of it: both ends are this crate, and the node between them is
    /// played by hand. The node has listed the host's block to the tab, whose avatar stands
    /// beside it, admitted the tab as a visitor, told the host so, and introduced the two. The
    /// link has opened at both ends, and nothing has been carried over it yet: each end's
    /// `Hello` is among its outputs.
    fn host_and_tab() -> (WebClient, WebClient) {
        let mut host = live_host(5);
        let mut tab = WebClient::new(&[3; 32], &[4; 32], T).expect("both seeds are 32 bytes");
        sign_in(&mut tab, 1);
        let (host_key, tab_key) = (peer_key(&host.key()).expect("a key is hex"), peer_key(&tab.key()).expect("hex"));
        let listed_as = Block { host: host_key, owner: host.client.id(), bounds: the_box(), max_visitors: 5 };
        listed(&mut tab, &[listed_as]);
        stand_at(&mut tab, 11.0, 12.0, T);
        assert_eq!(tab.visits(), [host.key(), "asking".into()]);
        frame(&mut tab, NodeToClient::Visiting { host: host_key }, T);
        frame(&mut host, NodeToClient::VisitorJoined { peer: tab_key }, T);
        let to_tab = PeerUpdate { peer: host_key, identity: host.client.id(), receive: false, send: false };
        let to_host = PeerUpdate { peer: tab_key, identity: tab.client.id(), receive: false, send: false };
        frame(&mut tab, NodeToClient::Peers { updates: vec![to_tab], gone: vec![] }, T);
        frame(&mut host, NodeToClient::Peers { updates: vec![to_host], gone: vec![] }, T);
        tab.link_opened(&host.key(), T);
        host.link_opened(&tab.key(), T);
        (host, tab)
    }

    /// Carries everything the two have for each other over their link at `now`, back and forth
    /// until neither has anything left. Returns what each had for its page meanwhile: the
    /// first client's, then the second's.
    fn exchange(one: &mut WebClient, other: &mut WebClient, now: f64) -> (Vec<Output>, Vec<Output>) {
        let (mut of_one, mut of_other) = (Vec::new(), Vec::new());
        while !(one.outputs.is_empty() && other.outputs.is_empty()) {
            of_one.extend(deliver_outputs(one, other, now));
            of_other.extend(deliver_outputs(other, one, now));
        }
        (of_one, of_other)
    }

    /// The `peer-program` outputs among these: who each is from, and its payload.
    fn programs(outputs: &[Output]) -> Vec<(String, Vec<u8>)> {
        let passed_up = outputs.iter().filter(|output| output.kind == "peer-program");
        passed_up.map(|output| (output.peer.clone(), output.bytes.clone())).collect()
    }

    /// The payloads of the `Program` messages among these outputs, decoded, in order.
    fn programs_sent(outputs: &[Output]) -> Vec<Vec<u8>> {
        let sent = outputs.iter().filter(|output| output.kind == "send-reliable");
        sent.filter_map(|output| match PeerReliable::decode(&output.bytes).expect("the client sends what decodes") {
            PeerReliable::Program { payload } => Some(payload),
            _ => None,
        })
        .collect()
    }

    #[test]
    fn a_tab_that_visits_the_block_of_a_host_is_served_the_whole_scene_by_it() {
        // Both ends are this crate: a host's client with a live block and a scene in force, and a
        // tab's client of another identity that the node has admitted as a visitor.
        let (mut host, mut tab) = host_and_tab();
        let (small, large) = two_blobs();
        let encoded = three_files(&small, &large).encode().expect("the manifest is valid");
        let scene = host.put_scene(&encoded, vec![small.clone(), large.clone()], T).expect("the scene is whole");
        let (host_hex, tab_hex) = (host.key(), tab.key());

        let mut of_host = Vec::new();
        let mut of_tab: Vec<(&'static str, String, String)> = Vec::new();
        let mut now = T;
        while !of_tab.iter().any(|(kind, ..)| *kind == "scene-complete") {
            assert!(now < T + 10_000.0, "the scene arrives: {of_tab:?}");
            loop {
                let (from_host, from_tab) = (deliver(&mut host, &mut tab, now), deliver(&mut tab, &mut host, now));
                if from_host.is_empty() && from_tab.is_empty() {
                    break;
                }
                of_host.extend(from_host);
                of_tab.extend(from_tab);
            }
            now += 100.0;
            host.tick(now);
            tab.tick(now);
        }

        assert!(of_host.contains(&("visitor-joined", tab_hex.clone(), String::new())), "{of_host:?}");
        assert!(of_tab.contains(&("visit-started", host_hex.clone(), String::new())), "{of_tab:?}");
        assert!(of_tab.contains(&("scene-known", host_hex.clone(), scene.clone())), "{of_tab:?}");
        assert_eq!(host.scenes_sent(), 1.0);
        assert_eq!(host.visitors(), [tab_hex]);
        assert_eq!(tab.scene(&host_hex).expect("the scene is known").manifest(), scene);
        assert_eq!(tab.held(&hex(&name(&small).hash)), Some(&small[..]));
        assert_eq!(tab.held(&hex(&name(&large).hash)), Some(&large[..]));
    }

    #[test]
    fn a_host_and_a_tab_that_visits_its_block_send_each_other_program_payloads() {
        let (mut host, mut tab) = host_and_tab();
        let (host_hex, tab_hex) = (host.key(), tab.key());
        // Until each has the other's `Hello` nobody is joined, and nothing is taken.
        assert_eq!(host.send_program(&tab_hex, b"too early", T), "not-linked");
        assert_eq!(tab.send_program(&host_hex, b"too early", T), "not-linked");
        let (of_host, of_tab) = exchange(&mut host, &mut tab, T);
        assert!(kinds_of(&of_host).contains(&"peer-joined") && kinds_of(&of_tab).contains(&"peer-joined"));
        assert_eq!(programs(&of_host).len() + programs(&of_tab).len(), 0);

        // A payload each way: it leaves as a `ctl` message and arrives as `peer-program`, with
        // the peer it is from and the bytes it was handed over as.
        assert_eq!(host.send_program(&tab_hex, b"from the host", T + 10.0), "queued");
        assert_eq!(tab.send_program(&host_hex, b"from the tab", T + 10.0), "queued");
        let (of_host, of_tab) = exchange(&mut host, &mut tab, T + 10.0);
        assert_eq!(programs(&of_host), [(tab_hex.clone(), b"from the tab".to_vec())]);
        assert_eq!(programs(&of_tab), [(host_hex.clone(), b"from the host".to_vec())]);
        assert_eq!(kinds_of(&of_host), ["peer-program"]);

        // The bytes are the program's own: every value a byte has, none at all, and as many as
        // a payload may be all cross as they are.
        let every: Vec<u8> = (0..=255).collect();
        let longest = bytes(5, MAX_PROGRAM_PAYLOAD_LEN);
        for payload in [&every[..], &[], &longest[..]] {
            assert_eq!(tab.send_program(&host_hex, payload, T + 20.0), "queued");
        }
        let (of_host, _) = exchange(&mut host, &mut tab, T + 20.0);
        let arrived = programs(&of_host);
        assert_eq!(arrived.len(), 3);
        assert_eq!((&arrived[0].1, &arrived[1].1, &arrived[2].1), (&every, &vec![], &longest));

        // A hundred and fifty payloads in one moment are more than the rates carry at once: the
        // client takes them all, sends the hundred and twenty it had saved up, and the rest as
        // its ticks allow, at sixty a second. They arrive in the order they were handed over.
        let start = T + 5_000.0;
        for n in 0..150u32 {
            assert_eq!(host.send_program(&tab_hex, &n.to_le_bytes(), start), "queued");
        }
        let (_, of_tab) = exchange(&mut host, &mut tab, start);
        let mut arrived = programs(&of_tab);
        assert_eq!(arrived.len(), 120);
        let mut now = start;
        while arrived.len() < 150 {
            assert!(now < start + 3_000.0, "the rest arrives: {} so far", arrived.len());
            now = host.next_deadline().expect("the host has payloads waiting").max(now + 1.0);
            host.tick(now);
            tab.tick(now);
            arrived.extend(programs(&exchange(&mut host, &mut tab, now).1));
        }
        let expected: Vec<(String, Vec<u8>)> =
            (0..150u32).map(|n| (host_hex.clone(), n.to_le_bytes().to_vec())).collect();
        assert_eq!(arrived, expected);
        // Thirty more at sixty a second.
        assert!((500.0..550.0).contains(&(now - start)), "{} ms", now - start);

        // The visit ends at the tab, which walks away. It takes nothing more for the host, and
        // what the host sends before the node has told it is dropped at the tab.
        stand_at(&mut tab, 500.0, 500.0, T + 9_000.0);
        assert_eq!(tab.visits(), Vec::<String>::new());
        assert_eq!(tab.send_program(&host_hex, b"after the visit", T + 9_000.0), "not-linked");
        assert_eq!(host.send_program(&tab_hex, b"to a guest that left", T + 9_000.0), "queued");
        let (of_host, of_tab) = exchange(&mut host, &mut tab, T + 9_000.0);
        assert_eq!(programs(&of_host).len() + programs(&of_tab).len(), 0);
        assert!(!kinds_of(&of_tab).contains(&"close-link"), "it is no error: {:?}", kinds_of(&of_tab));
    }

    #[test]
    fn a_payload_handed_over_is_answered_queued_not_linked_too_long_or_full() {
        let mut client = live_host(5);
        let visitor = device(7).key.public();
        let peer = link_joined(&mut client, 7);
        frame(&mut client, NodeToClient::VisitorJoined { peer: visitor }, T);
        outputs(&mut client);
        let longest = vec![7; MAX_PROGRAM_PAYLOAD_LEN];
        let too_long = vec![7; MAX_PROGRAM_PAYLOAD_LEN + 1];

        // `queued`: for a joined visitor. It leaves at once as a `Program` on the `ctl` channel.
        assert_eq!(client.send_program(&peer, b"hello", T), "queued");
        let sent = outputs(&mut client);
        assert_eq!(kinds_of(&sent), ["send-reliable"]);
        assert_eq!(sent[0].peer, peer);
        assert_eq!(programs_sent(&sent), [b"hello".to_vec()]);
        assert_eq!(client.send_program(&peer, &longest, T), "queued");
        assert_eq!(programs_sent(&outputs(&mut client)), [longest]);

        // `too-long`: one byte more than a payload may be, whoever it is for.
        let stranger = hex(&device(8).key.public().0.0);
        for whom in [peer.as_str(), stranger.as_str(), "nobody"] {
            assert_eq!(client.send_program(whom, &too_long, T), "too-long", "for {whom}");
        }

        // `not-linked`: a key the client knows nothing of; a string that is no key; a visitor
        // whose link is not joined; and a joined peer that is not a visitor.
        assert_eq!(client.send_program(&stranger, b"hello", T), "not-linked");
        for no_key in ["", "nobody", &peer[..63], &format!("{peer}0"), &peer.replace(|_: char| true, "g")] {
            assert_eq!(client.send_program(no_key, b"hello", T), "not-linked", "for {no_key:?}");
        }
        frame(&mut client, NodeToClient::VisitorJoined { peer: device(8).key.public() }, T);
        assert_eq!(client.send_program(&stranger, b"hello", T), "not-linked");
        let passer_by = link_joined(&mut client, 6);
        outputs(&mut client);
        assert_eq!(client.send_program(&passer_by, b"hello", T), "not-linked");
        // None of those answers left anything to send.
        assert_eq!(kinds_of(&outputs(&mut client)), Vec::<&str>::new());

        // `full`: ten seconds on the client has all it may save up again. The 120 it has saved up
        // leave at once, as many as may wait are taken, and the next is refused.
        let later = T + 10_000.0;
        for n in 0..120 + PROGRAM_QUEUE_MESSAGES {
            assert_eq!(client.send_program(&peer, &[n as u8], later), "queued", "payload {n}");
        }
        assert_eq!(client.send_program(&peer, b"one too many", later), "full");
        assert_eq!(programs_sent(&outputs(&mut client)).len(), 120);
        // It is refused until time has let one go: 17 ms at sixty a second.
        assert_eq!(client.next_deadline(), Some(later + 17.0));
        client.tick(later + 16.0);
        assert_eq!(client.send_program(&peer, b"one too many", later + 16.0), "full");
        client.tick(later + 17.0);
        assert_eq!(programs_sent(&outputs(&mut client)), [vec![120]]);
        assert_eq!(client.send_program(&peer, b"room for one", later + 17.0), "queued");
        assert_eq!(client.send_program(&peer, b"one too many", later + 17.0), "full");
        assert_eq!(kinds_of(&outputs(&mut client)), Vec::<&str>::new());
    }

    #[test]
    fn a_host_and_a_tab_that_visits_its_block_send_each_other_sections_behind_their_poses() {
        let (mut host, mut tab) = host_and_tab();
        let (host_hex, tab_hex) = (host.key(), tab.key());
        exchange(&mut host, &mut tab, T);
        // Who is told what, in order: a section comes right after the pose it came with.
        let told = |outputs: &[Output]| -> Vec<(&'static str, String, u16, Vec<u8>)> {
            let about = outputs.iter().filter(|output| ["peer-pose", "peer-section"].contains(&output.kind));
            about.map(|output| (output.kind, output.peer.clone(), output.interval, output.bytes.clone())).collect()
        };

        // The host has a section for its visitor: every byte there is, and as long as it may
        // be. It goes at the fastest interval, behind the first pose.
        let longest = bytes(5, MAX_SECTION_LEN);
        assert!(host.set_section(&longest, vec![tab_hex.clone()], false, T + 10.0));
        stand_at(&mut host, 8.0, 12.0, T + 10.0);
        let (_, of_tab) = exchange(&mut host, &mut tab, T + 10.0);
        assert_eq!(
            told(&of_tab),
            [("peer-pose", host_hex.clone(), 125, vec![]), ("peer-section", host_hex.clone(), 0, longest)]
        );
        // The tab has one for the host. A string that is no key names nobody and does no harm.
        assert!(tab.set_section(b"from the tab", vec!["nobody".into(), host_hex.clone()], false, T + 20.0));
        tab.tick(T + 1_000.0);
        let (of_host, _) = exchange(&mut host, &mut tab, T + 1_000.0);
        let heard = told(&of_host);
        assert_eq!((heard[0].0, &heard[0].1), ("peer-pose", &tab_hex));
        assert_eq!(heard[1], ("peer-section", tab_hex.clone(), 0, b"from the tab".to_vec()));
        assert_eq!(heard.len(), 2);

        // With no bytes there is no section, and with too many it is refused: plain poses.
        assert!(host.set_section(&[], vec![tab_hex.clone()], false, T + 2_000.0));
        assert!(!host.set_section(&bytes(5, MAX_SECTION_LEN + 1), vec![tab_hex], false, T + 2_000.0));
        host.tick(T + 4_000.0);
        let (_, of_tab) = exchange(&mut host, &mut tab, T + 4_000.0);
        assert!(!told(&of_tab).is_empty() && told(&of_tab).iter().all(|(kind, ..)| *kind == "peer-pose"));
    }

    #[test]
    fn every_answer_to_a_payload_has_a_word_of_its_own() {
        let all = [ProgramSend::Queued, ProgramSend::NotLinked, ProgramSend::TooLong, ProgramSend::Full];
        let words: Vec<&str> = all.into_iter().map(program_send).collect();
        assert_eq!(words, ["queued", "not-linked", "too-long", "full"]);
    }

    #[test]
    fn no_program_payload_passes_between_two_clients_that_are_joined_and_not_host_and_visitor() {
        // What a peer's transport would send if it sent past its client.
        let forged = PeerReliable::Program { payload: b"past the client".to_vec() }.encode();

        // Two tabs that are near each other: the node introduces them and their link is joined.
        // Neither hosts a block the other visits.
        let mut one = web_client();
        let mut other = WebClient::new(&[3; 32], &[4; 32], T).expect("both seeds are 32 bytes");
        sign_in(&mut one, 1);
        sign_in(&mut other, 1);
        let (one_key, other_key) = (peer_key(&one.key()).expect("a key is hex"), peer_key(&other.key()).expect("hex"));
        let (one_hex, other_hex) = (one.key(), other.key());
        let to_one = PeerUpdate { peer: other_key, identity: other.client.id(), receive: true, send: true };
        let to_other = PeerUpdate { peer: one_key, identity: one.client.id(), receive: true, send: true };
        frame(&mut one, NodeToClient::Peers { updates: vec![to_one], gone: vec![] }, T);
        frame(&mut other, NodeToClient::Peers { updates: vec![to_other], gone: vec![] }, T);
        one.link_opened(&other_hex, T);
        other.link_opened(&one_hex, T);
        let (of_one, of_other) = exchange(&mut one, &mut other, T);
        assert!(kinds_of(&of_one).contains(&"peer-joined") && kinds_of(&of_other).contains(&"peer-joined"));
        // Neither client takes a payload for the other, so none is sent.
        assert_eq!(one.send_program(&other_hex, b"hello", T), "not-linked");
        assert_eq!(other.send_program(&one_hex, b"hello", T), "not-linked");
        let (of_one, of_other) = exchange(&mut one, &mut other, T);
        assert_eq!(kinds_of(&of_one).len() + kinds_of(&of_other).len(), 0);
        // And one that arrives all the same is dropped: the page is told nothing, and the link
        // stands.
        other.link_reliable(&one_hex, &forged, T);
        one.link_reliable(&other_hex, &forged, T);
        assert_eq!(kinds_of(&outputs(&mut one)).len() + kinds_of(&outputs(&mut other)).len(), 0);

        // A host and a joined peer that is not a visitor of its block: the same at the host.
        let mut host = live_host(5);
        let peer = link_joined(&mut host, 7);
        outputs(&mut host);
        assert_eq!(host.send_program(&peer, b"hello", T), "not-linked");
        host.link_reliable(&peer, &forged, T);
        assert_eq!(kinds_of(&outputs(&mut host)), Vec::<&str>::new());
        // The node says the peer is a visitor: from then on the same bytes are a payload.
        frame(&mut host, NodeToClient::VisitorJoined { peer: device(7).key.public() }, T);
        host.link_reliable(&peer, &forged, T);
        assert_eq!(programs(&outputs(&mut host)), [(peer.clone(), b"past the client".to_vec())]);
        // And no longer when the node says it left.
        frame(&mut host, NodeToClient::VisitorLeft { peer: device(7).key.public() }, T);
        host.link_reliable(&peer, &forged, T);
        assert_eq!(kinds_of(&outputs(&mut host)), ["visitor-left"]);

        // A tab and a joined host whose block it does not visit: the same at the tab. Here the
        // tab is a visitor first, and walks away.
        let (mut tab, host) = visitor();
        tab.link_reliable(&host, &forged, T);
        assert_eq!(programs(&outputs(&mut tab)), [(host.clone(), b"past the client".to_vec())]);
        stand_at(&mut tab, 500.0, 500.0, T);
        assert!(kinds_of(&outputs(&mut tab)).contains(&"visit-over"));
        assert_eq!(tab.send_program(&host, b"hello", T), "not-linked");
        tab.link_reliable(&host, &forged, T);
        assert_eq!(kinds_of(&outputs(&mut tab)), Vec::<&str>::new());
    }

    #[test]
    fn a_host_acts_for_a_person_by_a_certificate_a_page_made_without_holding_the_root_seed() {
        let day = 24.0 * 60.0 * 60.0 * 1000.0;
        let ends = T + 90.0 * day;
        let certificate = certify_device(&[1; 32], &[3; 32], ends).expect("both seeds are 32 bytes");
        let mut host =
            WebClient::certified(&[3; 32], &certificate, &ClientOptions::host(), T).expect("the certificate is good");
        // The person the root seed names, on the key the device seed makes, with the certificate's own end.
        let page = web_client();
        assert_eq!(host.id(), page.id());
        assert_ne!(host.key(), page.key());
        assert_eq!(host.certificate_expires(), ends);

        // That certificate is what it shows a node.
        host.node_connected(0, &node_hex(1), T).expect("the id is hex");
        frame(&mut host, NodeToClient::Challenge { node: node_id(1), nonce: Bytes32([0x5a; 32]) }, T);
        let sent = to_node(&outputs(&mut host));
        let [ClientToNode::Auth { cert, .. }] = &sent[..] else { panic!("the client answers the challenge: {sent:?}") };
        assert_eq!(postcard::to_allocvec(cert).unwrap(), certificate);

        // Another key's certificate, one that has run out, and bytes that are none are refused.
        let options = ClientOptions::host();
        assert_eq!(
            WebClient::certified(&[4; 32], &certificate, &options, T).err(),
            Some("the certificate is for another device key")
        );
        assert_eq!(
            WebClient::certified(&[3; 32], &certificate, &options, ends + 1.0).err(),
            Some("the certificate has run out, or its signature is wrong")
        );
        assert_eq!(
            WebClient::certified(&[3; 32], &certificate[1..], &options, T).err(),
            Some("the certificate is not one")
        );
        let mut forged = certificate.clone();
        let last = forged.len() - 1;
        forged[last] ^= 1;
        assert!(WebClient::certified(&[3; 32], &forged, &options, T).is_err());
    }

    #[test]
    fn a_host_is_made_with_a_certificate_for_thirty_days_and_a_tab_with_one_for_a_day() {
        let day = 24.0 * 60.0 * 60.0 * 1000.0;
        assert_eq!(HOST_CERT_LIFETIME_MS as f64, 30.0 * day);
        let (tab, mut host) = (web_client(), made_as_host());
        assert_eq!(tab.certificate_expires(), T + day);
        assert_eq!(host.certificate_expires(), T + 30.0 * day);
        // The options change nothing about who the client is.
        assert_eq!((tab.key(), tab.id()), (host.key(), host.id()));

        // That is the certificate the host shows a node: good to the last millisecond of the 30
        // days and not one longer.
        host.node_connected(0, &node_hex(1), T).expect("the id is hex");
        frame(&mut host, NodeToClient::Challenge { node: node_id(1), nonce: Bytes32([0x5a; 32]) }, T);
        let sent = to_node(&outputs(&mut host));
        let [ClientToNode::Auth { cert, .. }] = &sent[..] else { panic!("the client answers the challenge: {sent:?}") };
        let expires = T as u64 + HOST_CERT_LIFETIME_MS;
        assert_eq!(cert.not_after_ms, expires);
        assert!(cert.verify(expires).is_ok());
        assert!(cert.verify(expires + 1).is_err());

        // Any other lifetime is counted from the time the client is made at.
        let mut options = ClientOptions::host();
        options.set_cert_lifetime_ms(90_000.0);
        let short = WebClient::with_options(&[1; 32], &[2; 32], &options, T).expect("both seeds are 32 bytes");
        assert_eq!(short.certificate_expires(), T + 90_000.0);
    }

    #[test]
    fn a_tab_visits_at_the_wall_and_a_host_differs_in_three_things() {
        let tab = ClientOptions::new();
        assert_eq!(tab, ClientOptions::default());
        assert_eq!(
            tab.client(),
            ClientConfig {
                visit_distance: VisitDistance::Box,
                visit_enter_m: 1.0,
                visit_leave_m: 4.0,
                ..ClientConfig::default()
            }
        );
        let default = ContentConfig::default();
        assert_eq!(
            tab.content(),
            ContentConfig {
                upload_bytes_per_s: UPLOAD_BYTES_PER_S,
                scene_budget_bytes: SCENE_BUDGET_BYTES,
                cache_budget_bytes: CACHE_BUDGET_BYTES,
                ..default
            }
        );
        assert_eq!(tab.cert_lifetime_ms, CERT_LIFETIME_MS);

        let host = ClientOptions::host();
        assert_eq!(host.client(), ClientConfig { max_visits: 0, ..tab.client() });
        assert_eq!(host.content(), default);
        assert_eq!(host.cert_lifetime_ms, HOST_CERT_LIFETIME_MS);
    }

    #[test]
    fn each_option_is_set_by_itself_and_a_number_that_is_no_count_is_made_one() {
        let mut options = ClientOptions::new();
        options.set_max_visits(2);
        options.set_upload_bytes_per_s(4096);
        options.set_scene_budget_bytes(1e6);
        options.set_cache_budget_bytes(2.5e6);
        options.set_cert_lifetime_ms(1234.9);
        assert_eq!(options.client(), ClientConfig { max_visits: 2, ..ClientOptions::new().client() });
        let content = ContentConfig {
            upload_bytes_per_s: 4096,
            scene_budget_bytes: 1_000_000,
            cache_budget_bytes: 2_500_000,
            ..ContentConfig::default()
        };
        assert_eq!(options.content(), content);
        assert_eq!(options.cert_lifetime_ms, 1234, "the fraction is dropped");

        options.set_cert_lifetime_ms(-5.0);
        options.set_scene_budget_bytes(f64::NAN);
        options.set_cache_budget_bytes(f64::INFINITY);
        assert_eq!(options.cert_lifetime_ms, 0);
        assert_eq!(options.content().scene_budget_bytes, 0);
        assert_eq!(options.content().cache_budget_bytes, u64::MAX);
        // A lifetime with no end does not overflow the time it is counted from.
        options.set_cert_lifetime_ms(f64::INFINITY);
        let client = WebClient::with_options(&[1; 32], &[2; 32], &options, T).expect("both seeds are 32 bytes");
        assert_eq!(client.certificate_expires(), u64::MAX as f64);
    }

    #[test]
    fn a_client_is_made_only_from_seeds_of_32_bytes() {
        let options = ClientOptions::new();
        assert_eq!(WebClient::make(&[1; 31], &[2; 32], &options, T).err(), Some("the root seed must be 32 bytes"));
        assert_eq!(WebClient::make(&[1; 32], &[2; 33], &options, T).err(), Some("the device seed must be 32 bytes"));
        assert!(WebClient::make(&[1; 32], &[2; 32], &options, T).is_ok());
    }

    #[test]
    fn a_host_asks_to_visit_no_block_where_a_tab_beside_it_does() {
        let near = block(9, [12, 12]);
        for (mut client, visits) in [(made_as_host(), vec![]), (web_client(), vec![peer_hex(&near), "asking".into()])] {
            sign_in(&mut client, 1);
            listed(&mut client, &[near]);
            stand_at(&mut client, 11.0, 12.0, T);
            assert_eq!(client.visits(), visits);
            let asked = to_node(&outputs(&mut client));
            let visit = ClientToNode::Visit { host: near.host };
            assert_eq!(asked.contains(&visit), !visits.is_empty(), "{asked:?}");
        }
    }

    // ---- content ----

    /// The device that hosts the block the content tests visit.
    const HOST: u8 = 9;

    /// A client that is a visitor of the block device [`HOST`] hosts and has joined its link,
    /// with no outputs pending, and that host's key in hex.
    fn visitor() -> (WebClient, String) {
        visitor_with(&ClientOptions::new())
    }

    /// The same, of a client made with these options.
    fn visitor_with(options: &ClientOptions) -> (WebClient, String) {
        let mut client = WebClient::with_options(&[1; 32], &[2; 32], options, T).expect("both seeds are 32 bytes");
        sign_in(&mut client, 1);
        let near = block(HOST, [12, 12]);
        let host = peer_hex(&near);
        listed(&mut client, &[near]);
        stand_at(&mut client, 11.0, 12.0, T);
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

    /// A scene of those two blobs, the small one first: a program of three files for a box of 6
    /// by 3 by 6 m. Its main file and a copy of it are the small blob, and a file between them
    /// is the large one.
    fn three_files(small: &[u8], large: &[u8]) -> Manifest {
        let file = |path: &str, blob| ProgramFile { path: path.to_owned(), blob };
        Manifest {
            size: [6, 3, 6],
            blobs: vec![name(small), name(large)],
            files: vec![file("main.js", 0), file("parts/big.bin", 1), file("parts/copy.js", 0)],
            main: 0,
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
        let manifest = three_files(&small, &large);
        // At this rate the host sends the small blob and the start of the large one at once, and
        // the rest of the large one a second later.
        let mut serving = Host::new(&client, &host, 16 * 1024);
        let scene = serving.content.set_scene(&manifest, vec![small.clone(), large.clone()], T as u64);
        let scene = scene.expect("the host holds what the manifest lists");

        let first = serving.carry(&mut client, T, |_| {});
        assert_eq!(first[0], ("scene-known", host.clone(), hex(&scene.hash)));
        assert!(first.contains(&("blob-ready", host.clone(), hex(&name(&small).hash))), "{first:?}");
        assert!(!first.iter().any(|(kind, ..)| *kind == "scene-complete"), "{first:?}");
        // The page is offered the scene as the manifest has it, whole from the start: the box,
        // the main file, and every file with its blob, also those whose blob has not arrived.
        let offered = client.scene(&host).expect("the scene is known");
        let (small_name, large_name) = (hex(&name(&small).hash), hex(&name(&large).hash));
        assert_eq!(offered.manifest(), hex(&scene.hash));
        assert_eq!(offered.size(), [6, 3, 6]);
        assert_eq!(offered.main(), "main.js");
        assert_eq!(offered.paths(), ["main.js", "parts/big.bin", "parts/copy.js"]);
        assert_eq!(offered.file_blobs(), [small_name.clone(), large_name.clone(), small_name.clone()]);
        assert_eq!(offered.blobs(), [small_name, large_name]);
        assert_eq!(client.held(&hex(&name(&small).hash)), Some(&small[..]));
        assert_eq!(client.held(&hex(&name(&large).hash)), None, "a blob is offered whole or not at all");

        let mut rest = Vec::new();
        for second in 1..=4 {
            rest.extend(serving.carry(&mut client, T + 1000.0 * f64::from(second), |_| {}));
        }
        assert!(rest.contains(&("blob-ready", host.clone(), hex(&name(&large).hash))), "{rest:?}");
        assert_eq!(rest.last(), Some(&("scene-complete", host.clone(), String::new())));
        assert_eq!(client.held(&hex(&name(&large).hash)), Some(&large[..]));
        assert_eq!(client.scene(&host).expect("the scene stands").manifest(), hex(&scene.hash));
    }

    #[test]
    fn the_progress_of_a_scene_is_its_blobs_and_bytes_held_and_in_all() {
        let (mut client, host) = visitor();
        let (small, large) = two_blobs();
        let known = manifest_delivered(&mut client, &host, &three_files(&small, &large));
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
        let manifest = three_files(&small, &large);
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
        assert_eq!(client.held(&hex(&name(&large).hash)), None);
        // What passed its check before that is kept.
        assert_eq!(client.held(&hex(&name(&small).hash)), Some(&small[..]));
    }

    #[test]
    fn a_persons_file_goes_from_one_client_to_another_that_wants_it() {
        let file = bytes(3, 18_300);
        let (mut client, peer) = visitor();
        let mut other = Host::new(&client, &peer, 1024 * 1024);
        let named =
            other.content.set_file(PersonFile::Avatar, Some(file.clone()), T as u64).expect("it is short enough");
        client.want_person_file(&peer, "avatar", Some(hex(&named.hash)), named.len, T);
        // The other end is a host too, with no scene, and says so.
        let came: Vec<_> = other.carry(&mut client, T, |_| {});
        assert_eq!(came, [("person-file", peer.clone(), hex(&named.hash))]);
        // They never had one that somebody says they have.
        let never = bytes(4, 10);
        client.want_person_file(&peer, "avatar", Some(hex(&name(&never).hash)), 10, T);
        assert_eq!(
            other.carry(&mut client, T, |_| {}),
            [("person-file-missed", peer.clone(), hex(&name(&never).hash))]
        );
        // No name, no such peer, no such kind and no length a file of the kind has: nothing is asked.
        client.want_person_file(&peer, "avatar", Some("no name".into()), 10, T);
        client.want_person_file(&"0".repeat(64), "avatar", Some(hex(&named.hash)), named.len, T);
        client.want_person_file(&peer, "hat", Some(hex(&named.hash)), named.len, T);
        client.want_person_file(&peer, "avatar", Some(hex(&named.hash)), 65_537, T);
        client.want_person_file(&peer, "mount", Some(hex(&named.hash)), 4_097, T);
        assert_eq!(outputs(&mut client).len(), 0);

        // The client's own is served the same way, to a peer that is no visitor of anything.
        assert_eq!(client.set_person_file("avatar", Some(file.clone()), T), Some(hex(&named.hash)));
        client.link_blob(&peer, &PeerBlob::Get { id: 0, blob: named, first: 1 }.encode(), T);
        let sent = blob_messages(&outputs(&mut client));
        assert_eq!(sent, [PeerBlob::Chunk { id: 0, index: 1, data: file[BLOB_CHUNK_LEN..].to_vec() }]);
        // One that is too long is none, and so is one of no kind. A mount is served beside the avatar.
        assert_eq!(client.set_person_file("avatar", Some(bytes(1, 65_537)), T), None);
        assert_eq!(client.set_person_file("mount", Some(bytes(1, 4_097)), T), None);
        assert_eq!(client.set_person_file("hat", Some(never.clone()), T), None);
        assert_eq!(client.set_person_file("mount", Some(never.clone()), T), Some(hex(&name(&never).hash)));
        client.link_blob(&peer, &PeerBlob::Get { id: 1, blob: name(&never), first: 0 }.encode(), T);
        assert_eq!(blob_messages(&outputs(&mut client)), [PeerBlob::Chunk { id: 1, index: 0, data: never }]);
    }

    #[test]
    fn the_blob_channel_is_ignored_before_the_peers_hello_and_bytes_that_do_not_decode_close_the_link_after_it() {
        let mut client = web_client();
        sign_in(&mut client, 1);
        let near = block(HOST, [12, 12]);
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
        let manifest = three_files(&small, &large);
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
        // No valid manifest lists more than a tab holds for one block, so this client is made to
        // hold less: one mebibyte. Three blobs of half of that are more. They are only named: a
        // scene is refused before any of its blobs is asked for.
        let mut options = ClientOptions::new();
        options.set_scene_budget_bytes(1024.0 * 1024.0);
        let (mut client, host) = visitor_with(&options);
        let blobs: Vec<BlobRef> = (0..3).map(|n| BlobRef { hash: [n; 32], len: 512 * 1024 }).collect();
        let manifest = Manifest::numbered(blobs);
        let refused = manifest_delivered(&mut client, &host, &manifest);
        let seen: Vec<(&str, &str)> = refused.iter().map(|output| (output.kind, output.text.as_str())).collect();
        assert_eq!(seen, [("scene-refused", "the scene's blobs are 1572864 bytes, over the budget of 1048576")]);
        assert!(client.scene(&host).is_none());

        // A manifest that cannot be is refused without a question asked, and a refusal takes
        // nothing from the link: the next scene the host names is taken like any other.
        named(&mut client, &host, Some(BlobRef { hash: [7; 32], len: 0 }), T);
        let refused = outputs(&mut client);
        let seen: Vec<(&str, &str)> = refused.iter().map(|output| (output.kind, output.text.as_str())).collect();
        assert_eq!(seen, [("scene-refused", "a manifest cannot be 0 bytes long")]);
        let (small, large) = two_blobs();
        let encoded = three_files(&small, &large).encode().expect("the manifest is valid");
        named(&mut client, &host, Some(name(&encoded)), T);
        assert_eq!(blob_messages(&outputs(&mut client)), [PeerBlob::Get { id: 1, blob: name(&encoded), first: 0 }]);

        // A refusal also takes away the scene that was known before it.
        client.link_blob(&host, &PeerBlob::Chunk { id: 1, index: 0, data: encoded }.encode(), T);
        assert_eq!(outputs(&mut client)[0].kind, "scene-known");
        assert!(client.scene(&host).is_some());
        named(&mut client, &host, Some(BlobRef { hash: [7; 32], len: 0 }), T);
        assert!(outputs(&mut client).iter().any(|output| output.kind == "scene-refused"));
        assert!(client.scene(&host).is_none());
    }

    #[test]
    fn a_visit_that_ends_takes_the_scene_from_the_page_and_a_host_that_empties_its_block_does_too() {
        let (mut client, host) = visitor();
        let (small, large) = two_blobs();
        let manifest = three_files(&small, &large);
        let known = manifest_delivered(&mut client, &host, &manifest);
        assert_eq!(known[0].kind, "scene-known");
        assert!(client.scene(&host).is_some());

        // The host says its block is empty.
        named(&mut client, &host, None, T);
        let gone = outputs(&mut client);
        assert_eq!(gone.last().map(|output| output.kind), Some("scene-gone"));
        assert!(client.scene(&host).is_none());
        assert!(client.says_empty(&host) && !client.says_empty("no key"));

        // It names the scene again, which the client still holds the manifest of, and the node
        // ends the visit.
        named(&mut client, &host, Some(name(&manifest.encode().expect("the manifest is valid"))), T);
        assert_eq!(outputs(&mut client)[0].kind, "scene-known");
        frame(&mut client, NodeToClient::VisitEnded { host: device(HOST).key.public() }, T + 1.0);
        let kinds: Vec<&str> = events(&mut client).iter().map(|(kind, ..)| *kind).collect();
        assert!(kinds.contains(&"visit-over") && kinds.contains(&"scene-gone"), "{kinds:?}");
        assert!(client.scene(&host).is_none());
    }

    #[test]
    fn a_link_that_closes_takes_the_scene_with_it_and_the_link_after_it_starts_afresh() {
        let (mut client, host) = visitor();
        let (small, large) = two_blobs();
        let manifest = three_files(&small, &large);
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
        // here, and told of a visitor by hand where a node would have to be, because a machine
        // that only visits has nothing due sooner than the client's own next pose.
        let mut client = web_client();
        assert_eq!(client.next_deadline(), None);
        let small = bytes(1, 100);
        // More than the upload rate lets through at once.
        let large = bytes(2, 12 * BLOB_CHUNK_LEN);
        let peer = device(HOST).key.public();
        let now = T as u64;
        client.content.set_scene(&three_files(&small, &large), vec![small, large.clone()], now).expect("it is held");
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
        stand_at(&mut client, 11.0, 12.0, T);
        let small = bytes(1, 100);
        let large = bytes(2, 12 * BLOB_CHUNK_LEN);
        let peer = device(HOST).key.public();
        let now = T as u64;
        client.content.set_scene(&three_files(&small, &large), vec![small, large.clone()], now).expect("it is held");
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
        let config = ClientOptions::new().content();
        assert_eq!(config.scene_budget_bytes, SCENE_BUDGET_BYTES);
        assert_eq!(config.cache_budget_bytes, CACHE_BUDGET_BYTES);
        let default = ContentConfig::default();
        assert_eq!(
            config,
            ContentConfig {
                upload_bytes_per_s: UPLOAD_BYTES_PER_S,
                scene_budget_bytes: SCENE_BUDGET_BYTES,
                cache_budget_bytes: CACHE_BUDGET_BYTES,
                ..default
            }
        );
        // The numbers the two constants' docs give: what a valid manifest lists at most for a
        // block, no more than `mv-content` holds by itself, and 320 MiB with the blocks a client
        // visits at once.
        assert_eq!(SCENE_BUDGET_BYTES, MAX_PROGRAM_LEN);
        assert!(SCENE_BUDGET_BYTES <= default.scene_budget_bytes && CACHE_BUDGET_BYTES < default.cache_budget_bytes);
        let visited = ClientConfig::default().max_visits as u64;
        assert_eq!(visited * SCENE_BUDGET_BYTES + CACHE_BUDGET_BYTES, 320 * 1024 * 1024);
    }

    // ---- what the page keeps ----

    /// The store requests among these outputs: each one's kind, owner and blobs.
    fn store_outputs(outputs: &[Output]) -> Vec<(&'static str, String, Vec<String>)> {
        let wanted = outputs.iter().filter(|output| {
            output.kind.ends_with("-blobs") || output.kind.ends_with("p-blob") || output.kind == "used-blob"
        });
        wanted.map(|output| (output.kind, output.text.clone(), output.blobs())).collect()
    }

    #[test]
    fn what_a_page_keeps_is_asked_for_and_kept_for_the_owner_the_hosts_certificate_proved() {
        let mut options = ClientOptions::new();
        options.set_recall_wait_ms(1000);
        let mut client = WebClient::with_options(&[1; 32], &[2; 32], &options, T).expect("both seeds are 32 bytes");
        sign_in(&mut client, 1);
        // The node says that the block and its host are somebody else's.
        let near = Block { owner: device(40).id(), ..block(HOST, [12, 12]) };
        let host = peer_hex(&near);
        listed(&mut client, &[near]);
        stand_at(&mut client, 11.0, 12.0, T);
        frame(&mut client, NodeToClient::Visiting { host: near.host }, T);
        let introduced = PeerUpdate { peer: near.host, identity: near.owner, receive: false, send: false };
        frame(&mut client, NodeToClient::Peers { updates: vec![introduced], gone: vec![] }, T);
        client.link_opened(&host, T);
        outputs(&mut client);
        let (small, large) = two_blobs();
        let encoded = three_files(&small, &large).encode().expect("the manifest is valid");
        let (manifest, small_name, large_name) =
            (hex(&name(&encoded).hash), hex(&name(&small).hash), hex(&name(&large).hash));
        client.link_reliable(&host, &PeerReliable::Hello { cert: device(HOST).cert }.encode(), T);
        outputs(&mut client);

        named(&mut client, &host, Some(name(&encoded)), T);
        let owner = hex(device(HOST).id().as_bytes());
        let seen = outputs(&mut client);
        assert_eq!(blob_messages(&seen), [], "the host is asked nothing yet");
        assert_eq!(store_outputs(&seen), [("recall-blobs", owner.clone(), vec![manifest.clone()])]);
        assert_eq!(seen[0].peer, host);

        // The manifest is kept and the blobs are asked for together. One is kept, and one is wrong.
        client.recalled(&host, &manifest, Some(encoded), T);
        let seen = outputs(&mut client);
        assert_eq!(
            store_outputs(&seen),
            [("recall-blobs", owner.clone(), vec![small_name.clone(), large_name.clone()])]
        );
        client.recalled(&host, &small_name, Some(small.clone()), T);
        client.recalled(&host, &large_name, Some(small.clone()), T);
        let seen = outputs(&mut client);
        assert_eq!(store_outputs(&seen), [("drop-blob", owner.clone(), vec![large_name.clone()])]);
        assert_eq!(blob_messages(&seen).len(), 2, "the values and the chunks of the one blob that is missing");
        assert!(seen.iter().all(|output| output.kind != "close-link"));
        for message in [
            PeerBlob::Hashes { id: 0, values: mv_proto::chunk_values(&large) },
            PeerBlob::Chunk { id: 1, index: 0, data: large[..BLOB_CHUNK_LEN].to_vec() },
            PeerBlob::Chunk { id: 1, index: 1, data: large[BLOB_CHUNK_LEN..2 * BLOB_CHUNK_LEN].to_vec() },
            PeerBlob::Chunk { id: 1, index: 2, data: large[2 * BLOB_CHUNK_LEN..].to_vec() },
        ] {
            client.link_blob(&host, &message.encode(), T);
        }
        let seen = outputs(&mut client);
        assert_eq!(store_outputs(&seen), [("keep-blob", owner, vec![large_name.clone()])]);
        assert!(seen.iter().any(|output| output.kind == "scene-complete"));
        assert_eq!(client.held(&large_name), Some(large.as_slice()));
    }

    // ---- what is fetched over HTTPS ----

    #[test]
    fn a_page_that_can_is_told_to_fetch_the_blobs_from_where_a_host_it_links_to_directly_says() {
        for (can, direct) in [(true, true), (true, false), (false, true)] {
            let mut options = ClientOptions::new();
            options.set_downloads(can);
            let mut client = WebClient::with_options(&[1; 32], &[2; 32], &options, T).expect("both seeds are 32 bytes");
            sign_in(&mut client, 1);
            let near = block(HOST, [12, 12]);
            let host = peer_hex(&near);
            listed(&mut client, &[near]);
            stand_at(&mut client, 11.0, 12.0, T);
            let grant = match direct {
                true => NodeToClient::VisitingDirect { host: near.host },
                false => NodeToClient::Visiting { host: near.host },
            };
            frame(&mut client, grant, T);
            let introduced = PeerUpdate { peer: near.host, identity: near.owner, receive: false, send: false };
            frame(&mut client, NodeToClient::Peers { updates: vec![introduced], gone: vec![] }, T);
            assert_eq!(client.direct_only(&host), direct);
            client.link_opened(&host, T);
            client.link_reliable(&host, &PeerReliable::Hello { cert: device(HOST).cert }.encode(), T);
            let at = PeerReliable::Files { address: "https://203.0.113.7".into() };
            client.link_reliable(&host, &at.encode(), T);
            let (small, large) = two_blobs();
            let encoded = three_files(&small, &large).encode().expect("the manifest is valid");
            named(&mut client, &host, Some(name(&encoded)), T);
            outputs(&mut client);
            let first = PeerBlob::Chunk { id: 0, index: 0, data: encoded.clone() };
            client.link_blob(&host, &first.encode(), T);

            let seen = outputs(&mut client);
            let told: Vec<&Output> = seen.iter().filter(|output| output.kind == "download-blobs").collect();
            if !(can && direct) {
                assert_eq!((told.len(), blob_messages(&seen).is_empty()), (0, false), "the host is asked on the link");
                continue;
            }
            assert!(blob_messages(&seen).is_empty());
            let names = [hex(&name(&small).hash), hex(&name(&large).hash)];
            assert_eq!((told[0].peer(), told[0].text()), (host.clone(), "https://203.0.113.7".into()));
            assert_eq!(
                (told[0].blobs(), told[0].lengths()),
                (names.to_vec(), vec![small.len() as u32, large.len() as u32])
            );

            client.downloading(&host, &names[1], 100, T);
            let seen = outputs(&mut client);
            assert_eq!(seen.iter().map(|output| output.kind).collect::<Vec<_>>(), ["scene-progress"]);
            client.downloaded(&host, &names[1], Some(large.clone()), T);
            outputs(&mut client);
            client.downloaded(&host, &names[0], None, T);
            let seen = outputs(&mut client);
            assert_eq!(seen[0].kind, "leave-downloads");
            assert_eq!(blob_messages(&seen).len(), 1, "what did not come is asked for on the link");
        }
    }

    // ---- how much memory a fetched blob takes ----

    /// The system's allocator, counting for each thread what it holds and the most it has held,
    /// so that a test can say how much memory the client took while it ran. A test runs on a
    /// thread of its own, so the tests beside it do not show in its count.
    ///
    /// An allocation that is resized counts as the new one beside the old one until the old one is
    /// freed: that is what an allocator does when it cannot grow an allocation where it lies, and
    /// memory a tab has once grown into stays taken (see [`SCENE_BUDGET_BYTES`]).
    struct Counting;

    thread_local! {
        /// The bytes this thread has asked for and not given back.
        static HELD: Counter<isize> = const { Counter::new(0) };
        /// The most `HELD` has been since a test last set it.
        static MOST: Counter<isize> = const { Counter::new(0) };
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

        unsafe fn dealloc(&self, pointer: *mut u8, layout: Layout) {
            count(0, layout.size());
            unsafe { System.dealloc(pointer, layout) }
        }

        unsafe fn realloc(&self, pointer: *mut u8, layout: Layout, new_size: usize) -> *mut u8 {
            count(new_size, layout.size());
            unsafe { System.realloc(pointer, layout, new_size) }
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
            let manifest = Manifest::numbered(vec![name(&blob)]);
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

    /// The files of a small program, in an order that is not the manifest's: four paths, of
    /// which two hold the same bytes.
    fn folder() -> (Vec<String>, Vec<Vec<u8>>) {
        let paths = ["scene.js", "main.js", "lib/kit.js", "lib/copy.js"].map(String::from).to_vec();
        (paths, vec![bytes(4, 900), bytes(5, 300), bytes(6, 40_000), bytes(4, 900)])
    }

    #[test]
    fn a_program_is_packed_into_one_manifest_whatever_order_its_files_are_given_in() {
        let (paths, files) = folder();
        let packed = pack(&[19, 22, 24], "main.js", &paths, &files).expect("the program is one");

        // The manifest lists the files by their paths' bytes, and each blob once, in the order of
        // the first file that names it.
        let manifest = Manifest::decode(&packed.manifest()).expect("it is a manifest");
        let listed: Vec<(&str, u16)> = manifest.files.iter().map(|file| (file.path.as_str(), file.blob)).collect();
        assert_eq!(listed, [("lib/copy.js", 0), ("lib/kit.js", 1), ("main.js", 2), ("scene.js", 0)]);
        assert_eq!(manifest.blobs, [name(&files[3]), name(&files[2]), name(&files[1])]);
        assert_eq!((manifest.size, manifest.main_path()), ([19, 22, 24], "main.js"));
        assert_eq!(packed.name(), hex(&name(&packed.manifest()).hash));
        assert_eq!(packed.blobs(), manifest.blobs.iter().map(|blob| hex(&blob.hash)).collect::<Vec<_>>());
        // Each path as it was given has its blob, and the two files of the same bytes share one.
        assert_eq!(packed.blob_of(), [0, 2, 1, 0]);

        // Given in another order, the files are the same manifest, and only `blob_of` follows.
        let turned: Vec<usize> = vec![2, 0, 3, 1];
        let again = pack(
            &[19, 22, 24],
            "main.js",
            &turned.iter().map(|at| paths[*at].clone()).collect::<Vec<_>>(),
            &turned.iter().map(|at| files[*at].clone()).collect::<Vec<_>>(),
        );
        let again = again.expect("the program is one");
        assert_eq!((again.manifest(), again.name()), (packed.manifest(), packed.name()));
        assert_eq!(again.blob_of(), [1, 0, 0, 2]);

        // Another box, another main file or another byte is another manifest.
        let other = |size: &[u16], main: &str, files: &[Vec<u8>]| pack(size, main, &paths, files).expect("one").name();
        assert_ne!(other(&[19, 22, 23], "main.js", &files), packed.name());
        assert_ne!(other(&[19, 22, 24], "scene.js", &files), packed.name());
        let mut edited = files.clone();
        edited[1][0] ^= 1;
        assert_ne!(other(&[19, 22, 24], "main.js", &edited), packed.name());
    }

    #[test]
    fn what_is_packed_is_what_a_host_puts_in_force_and_a_visitor_is_offered() {
        let (paths, files) = folder();
        let packed = pack(&[6, 3, 6], "main.js", &paths, &files).expect("the program is one");
        // The host hands over every file, also the one whose bytes it has given already.
        let mut host = host_client();
        assert_eq!(host.put_scene(&packed.manifest(), files.clone(), T), Ok(packed.name()));
        for (file, place) in files.iter().zip(packed.blob_of()) {
            assert_eq!(host.held(&packed.blobs()[usize::from(place)]), Some(&file[..]));
        }

        let (mut client, visited) = visitor();
        let manifest = Manifest::decode(&packed.manifest()).expect("it is a manifest");
        assert_eq!(manifest_delivered(&mut client, &visited, &manifest)[0].kind, "scene-known");
        let offered = client.scene(&visited).expect("the scene is known");
        assert_eq!(offered.manifest(), packed.name());
        assert_eq!(offered.blobs(), packed.blobs());
        assert_eq!((offered.size(), offered.main()), (vec![6, 3, 6], "main.js".to_owned()));
        // Each file the host packed is a path of the scene, with the blob the host was told.
        let (offered_paths, offered_blobs) = (offered.paths(), offered.file_blobs());
        for (path, place) in paths.iter().zip(packed.blob_of()) {
            let at = offered_paths.iter().position(|offered| offered == path).expect("the path is in the scene");
            assert_eq!(offered_blobs[at], packed.blobs()[usize::from(place)]);
        }
    }

    #[test]
    fn a_program_that_cannot_be_packed_is_refused_with_what_is_wrong_and_the_path_at_fault() {
        let (paths, files) = folder();
        let refused = |size: &[u16], main: &str, paths: &[&str], files: &[Vec<u8>]| {
            let paths: Vec<String> = paths.iter().map(|path| path.to_string()).collect();
            pack(size, main, &paths, files).err().expect("it is refused")
        };
        let given: Vec<&str> = paths.iter().map(String::as_str).collect();
        let one = |path: &'static str| refused(&[6, 3, 6], path, &[path], &files[..1]);

        // The box.
        assert_eq!(refused(&[6, 3], "main.js", &given, &files), "a size is 3 whole numbers");
        assert_eq!(refused(&[6, 3, 6, 1], "main.js", &given, &files), "a size is 3 whole numbers");
        for size in [[0, 3, 6], [6, 0, 6], [6, 3, 0], [233, 3, 6], [6, 65, 6]] {
            assert_eq!(refused(&size, "main.js", &given, &files), ManifestError::Size.to_string(), "{size:?}");
        }
        // How many files there are.
        assert_eq!(
            refused(&[6, 3, 6], "main.js", &given[..3], &files),
            "there are 3 paths and 4 files, and each file has one path"
        );
        assert_eq!(refused(&[6, 3, 6], "main.js", &[], &[]), "a program has at least 1 file and at most 1024");
        let many: Vec<String> = (0..=MAX_PROGRAM_FILES).map(|place| format!("{place}.js")).collect();
        let too_many = pack(&[6, 3, 6], "0.js", &many, &vec![vec![1]; many.len()]).err();
        assert_eq!(too_many.as_deref(), Some("a program has at least 1 file and at most 1024"));
        assert!(pack(&[6, 3, 6], "0.js", &many[..MAX_PROGRAM_FILES], &vec![vec![1]; MAX_PROGRAM_FILES]).is_ok());
        // The paths.
        assert_eq!(one("../main.js"), "\"../main.js\": no file of a program can have this path");
        assert_eq!(one("lib//a.js"), "\"lib//a.js\": no file of a program can have this path");
        assert_eq!(one("a\nb"), "\"a\\nb\": no file of a program can have this path");
        assert_eq!(one(""), "\"\": no file of a program can have this path");
        assert_eq!(
            refused(&[6, 3, 6], "main.js", &["main.js", "a.js", "main.js"], &files[..3]),
            "main.js: the path is given twice"
        );
        assert_eq!(refused(&[6, 3, 6], "Main.js", &given, &files), "Main.js: the main file is not one of the files");
        // The bytes.
        let mut empty = files.clone();
        empty[2].clear();
        assert_eq!(
            refused(&[6, 3, 6], "main.js", &given, &empty),
            "lib/kit.js: the file has 0 bytes, and a file of a program has 1 to 16777216"
        );
        let mut long = files.clone();
        long[0] = vec![7; MAX_BLOB_LEN as usize + 1];
        assert_eq!(
            refused(&[6, 3, 6], "main.js", &given[..3], &long[..3]),
            "scene.js: the file has 16777217 bytes, and a file of a program has 1 to 16777216"
        );
        let mut largest: Vec<Vec<u8>> = (0..4).map(|byte| vec![byte; MAX_BLOB_LEN as usize]).collect();
        largest.push(vec![4]);
        assert_eq!(
            refused(&[6, 3, 6], "main.js", &["main.js", "a.js", "b.js", "c.js", "d.js"], &largest),
            format!("the program is {} bytes, over the limit of 67108864", MAX_PROGRAM_LEN + 1)
        );
        // The manifest's own length: as many files as a program may have, with the longest paths.
        let long_paths: Vec<String> = (0..MAX_PROGRAM_FILES).map(|place| format!("{place:0128}")).collect();
        let error =
            pack(&[6, 3, 6], &long_paths[0], &long_paths, &vec![vec![1]; MAX_PROGRAM_FILES]).err().expect("too long");
        assert!(
            error.starts_with("the manifest is ") && error.ends_with(" bytes, over the limit of 131072"),
            "{error}"
        );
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
    fn a_fetch_of_a_tile_names_the_node_the_tile_and_the_tag_and_the_path_is_the_nodes() {
        let node = NodeId(Bytes32([0xab; 32]));
        let fetch = |etag: Option<&str>| {
            let tile = SkylineTile { x: -3, z: 7 };
            output(ClientOutput::FetchSkyline { node, tile, etag: etag.map(Into::into) }, None).unwrap()
        };
        let asked = fetch(Some("\"1-2\""));
        assert_eq!(
            (asked.kind, asked.text.as_str(), asked.cell),
            ("fetch-skyline", "ab".repeat(32).as_str(), Some([-3, 7]))
        );
        assert_eq!(asked.etag(), "\"1-2\"");
        assert_eq!(fetch(None).etag(), "");
        assert_eq!(skyline_path(-3, 7), "/skyline/-3/7");
        // An answer from an id that is no id is refused; one nobody asked for is ignored.
        let mut client = WebClient::new(&[1; 32], &[2; 32], 1_000.0).unwrap();
        assert!(client.skyline_fetch_failed(&"ab".repeat(32), 0, 0, 1_000.0).is_ok());
        assert!(client.skyline_fetched(&"ab".repeat(32), 0, 0, 200, Some(String::new()), &[], 1_000.0).is_ok());
        assert!(client.poll().is_none());
    }

    #[test]
    fn a_fetch_of_a_list_names_its_path_and_a_far_block_what_it_looks_like() {
        let node = NodeId(Bytes32([0xab; 32]));
        let cache = Some("https://cdn.example".to_owned());
        let path = "/blocks/0/-1.bin".to_owned();
        let asked =
            output(ClientOutput::FetchList { fetch: 3, node, cache, path: path.clone(), len: None, most: 900 }, None);
        let asked = asked.unwrap();
        assert_eq!((asked.kind, asked.request(), asked.text(), asked.path()), ("fetch-list", 3, "ab".repeat(32), path));
        assert_eq!(
            (asked.address().as_deref(), asked.length(), asked.most()),
            (Some("https://cdn.example"), None, 900)
        );

        let bounds = BlockBounds { min: [-5, 9], size: [20, 30], height: 40 };
        let told = |look| {
            let told = output(ClientOutput::Event(ClientEvent::FarBlock { bounds, look }), None).unwrap();
            assert_eq!((told.kind, told.bounds), ("far-block", Some([-5, 9, 20, 30, 40, 0])));
            (told.text(), told.length(), told.bytes)
        };
        assert_eq!(told(Some(Look::Drawing([1; 32], 700))), ("01".repeat(32), Some(700), vec![]));
        assert_eq!(told(Some(Look::Solids(vec![1; 6]))), (String::new(), None, vec![1; 6]));
        assert_eq!(told(None), (String::new(), None, vec![]));

        // A client that knows the world's list asks its nodes, for as long as it wants to know.
        let mut client = WebClient::new(&[1; 32], &[2; 32], 1_000.0).unwrap();
        client.client.set_world(World::plain(vec![node]));
        client.set_pose(&[0.0; POSE_FLOATS], 1_000.0).unwrap();
        while client.poll().is_some() {}
        client.watch_blocks(1_000, 1_000.0);
        client.tick(1_000.0);
        let asked = client.poll().unwrap();
        assert_eq!((asked.kind, asked.most), ("fetch-list", mv_proto::MAX_LIST_INDEX_LEN));
        client.list_fetched(asked.request, 404, &[], 1_000.0);
        client.watch_blocks(0, 1_000.0);
        while client.poll().is_some() {}
        client.tick(100_000.0);
        assert!(client.poll().is_none());
    }

    #[test]
    fn a_fetch_of_an_avatar_file_names_the_node_its_cache_and_the_file_and_only_the_file_is_believed() {
        let node = NodeId(Bytes32([0xab; 32]));
        let bytes = [7; 300];
        let file = BlobRef::of(&bytes).unwrap();
        let name = blob_name(&bytes).unwrap();
        let fetch = |cache: Option<&str>| {
            let cache = cache.map(Into::into);
            output(ClientOutput::FetchAvatar { fetch: 9, node, cache, file }, None).unwrap()
        };
        let asked = fetch(Some("https://cdn.example"));
        assert_eq!((asked.kind, asked.request(), asked.text()), ("fetch-avatar", 9, "ab".repeat(32)));
        assert_eq!(asked.address.as_deref(), Some("https://cdn.example"));
        assert_eq!((asked.blobs(), asked.lengths()), (vec![name.clone()], vec![300]));
        assert_eq!(fetch(None).address(), None);
        assert_eq!(blob_path(&name), Some(format!("/blobs/{name}.bin")));
        assert_eq!((blob_path("abc"), blob_name(&[])), (None, None));

        // A client that knows the world's list asks its nodes, and takes nothing but the file.
        let mut client = WebClient::new(&[1; 32], &[2; 32], 1_000.0).unwrap();
        client.client.set_world(World::plain(vec![node]));
        assert!(!client.want_avatar("abc", 300, 1_000.0));
        assert!(!client.want_avatar(&name, mv_proto::MAX_AVATAR_LEN + 1, 1_000.0));
        assert!(client.want_avatar(&name, 300, 1_000.0));
        let asked = client.poll().unwrap();
        assert_eq!((asked.kind, asked.text.as_str()), ("fetch-avatar", "ab".repeat(32).as_str()));
        assert!(!client.avatar_fetched(asked.request, 404, &[], 1_000.0));
        let missed = client.poll().unwrap();
        assert_eq!((missed.kind, missed.text), ("avatar-missed", name.clone()));
        client.tick(1_000.0 + mv_client_core::AVATAR_RETRY_MS as f64);
        let again = client.poll().unwrap();
        assert!(client.avatar_fetched(again.request, 200, &bytes, 7_000.0));
        client.forget_avatar(&name, 7_000.0);
        assert!(client.poll().is_none());

        // Its own person's has a name, unless it is none.
        assert_eq!(client.set_avatar(Some(bytes.to_vec()), 7_000.0), Some(name.clone()));
        // No node says anything of it, so the others are told after a while to have it of the person.
        client.tick(6_999.0 + mv_client_core::AVATAR_READY_MS as f64);
        assert!(client.poll().is_none());
        client.tick(7_000.0 + mv_client_core::AVATAR_READY_MS as f64);
        let ready = client.poll().unwrap();
        assert_eq!((ready.kind, ready.text), ("avatar-ready", name));
        assert_eq!(client.set_avatar(Some(vec![]), 7_000.0), None);
        assert!(client.avatar_holders().is_empty());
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

    #[test]
    fn a_crowd_reaches_the_page_as_nine_numbers_a_person() {
        use mv_proto::{Crowd, CrowdPerson};
        let mut client = web_client();
        sign_in(&mut client, 1);
        client.watch_crowd(350, T);
        let asked: Vec<_> = std::iter::from_fn(|| client.poll()).map(|output| (output.kind, output.bytes)).collect();
        assert_eq!(asked, [("send-node", ClientToNode::WatchCrowd(350).encode())]);

        let person = CrowdPerson { id: 4_000_000_000, at: [64, -32], height: 3, velocity: [4, 0, -8], hue: [7, 250] };
        frame(&mut client, NodeToClient::Crowd(Crowd { anchor: [100, 200], whole: true, people: vec![person] }), T);
        let output = client.poll().expect("a crowd");
        assert_eq!((output.kind, output.whole), ("crowd", true));
        let numbers = output.crowd.expect("people");
        assert_eq!(numbers.len(), CROWD_NUMBERS);
        assert_eq!(numbers, [4_000_000_000.0, 102.0, 1.5, 199.0, 1.0, 0.0, -2.0, 7.0, 250.0]);

        client.node_disconnected(0, T);
        let cleared = std::iter::from_fn(|| client.poll()).find(|output| output.kind == "crowd").expect("cleared");
        assert_eq!((cleared.whole, cleared.crowd), (true, Some(vec![])));
    }
}
