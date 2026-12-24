//! What a run measured.

use std::fmt;

use crate::stats::Summary;

/// Everything a run measured, from the last [`crate::Sim::reset_measurements`] (or the start) to
/// the moment [`crate::Sim::report`] was called.
///
/// Two runs with the same config, seed and calls give equal reports. The wall-clock part is left
/// out of the comparison (see [`WallClock`]).
#[derive(Clone, Debug, PartialEq)]
pub struct Report {
    /// The run's seed.
    pub seed: u64,
    /// How many clients were ever added.
    pub clients: usize,
    /// How many of them are online now.
    pub clients_online: usize,
    /// Simulated time since the start, in milliseconds.
    pub sim_ms: u64,
    /// The length of the measured window, in milliseconds.
    pub window_ms: u64,
    /// How many events the simulator has handled since the start.
    pub events: u64,
    /// A hash of every delivered message and every client event since the start, in hex. Empty if
    /// the transcript was turned off.
    pub transcript: String,
    /// Bytes and datagrams per second per client, by kind of traffic.
    pub traffic: ClientTraffic,
    /// One entry per node.
    pub nodes: Vec<NodeReport>,
    /// How many nodes each client is signed in to, and how often that changes.
    pub node_connections: NodeConnections,
    /// Peers per client, averaged over the samples in the window.
    pub peers: PeerCounts,
    /// What happened to links.
    pub links: LinkCounts,
    /// The time from a peer being introduced to `PeerJoined`, in milliseconds, over every first
    /// join of an introduction.
    pub join_latency_ms: Summary,
    /// The age of the newest pose a receiver holds, by true distance.
    pub staleness: Staleness,
    /// The time from `SceneKnown` to `SceneComplete`, in milliseconds, over every scene a
    /// visitor came to hold whole: how long it took to fetch the blobs it did not have.
    pub scene_fetch_ms: Summary,
    /// The run checked against what the simulator knows to be true. Tests assert these are zero.
    pub truth: TruthReport,
    /// How often a visitor was held to its host's scene in the window: once for each sample at
    /// which the time [`TruthReport::scenes_missing`] allows it had passed, so that what it
    /// held was looked at. While this is zero, `scenes_missing` and `scenes_stale` are zero
    /// whatever the visitors hold: a scenario that relies on the two asserts that it is not.
    pub scenes_checked: u64,
    /// Things that should not happen in a healthy run but are not wrong answers.
    pub anomalies: Anomalies,
    /// The first few violations, in words, to help find the cause.
    pub examples: Vec<String>,
    /// How long the run took in real time. Not compared.
    pub wall: WallClock,
}

impl Report {
    /// The number of violations of every kind in [`TruthReport`].
    pub fn violations(&self) -> u64 {
        self.truth.total()
    }
}

/// Bytes and datagrams per second per client, summarised across clients. A client's rate is its bytes in the
/// window divided by the time it was online in the window. Bytes are those of the encoded
/// protocol messages, without any framing or encryption a real link adds.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct ClientTraffic {
    /// Sent to nodes.
    pub node_tx: Summary,
    /// Received from nodes.
    pub node_rx: Summary,
    /// Sent to peers on the reliable channel.
    pub peer_reliable_tx: Summary,
    /// Received from peers on the reliable channel.
    pub peer_reliable_rx: Summary,
    /// Sent to peers as datagrams.
    pub peer_datagram_tx: Summary,
    /// Received from peers as datagrams (lost ones are not counted).
    pub peer_datagram_rx: Summary,
    /// How many datagrams were sent to peers. A real link puts IP, UDP, DTLS and SCTP around
    /// each, so for poses what goes over the wire follows this more than the bytes.
    pub datagrams_tx: Summary,
    /// How many datagrams came from peers (lost ones are not counted).
    pub datagrams_rx: Summary,
    /// Sent to peers on the `blob` channel: requests, and the chunks of blobs.
    pub peer_blob_tx: Summary,
    /// Received from peers on the `blob` channel.
    pub peer_blob_rx: Summary,
    /// Everything sent.
    pub total_tx: Summary,
    /// Everything received.
    pub total_rx: Summary,
    /// Sent over HTTP for tiles of previews (not in `total_tx`): request heads, estimated.
    pub http_tx: Summary,
    /// Received over HTTP for tiles of previews (not in `total_rx`): the bodies, and the heads estimated.
    pub http_rx: Summary,
    /// Tiles of previews asked for over HTTP, a second.
    pub tile_fetches: Summary,
}

/// How many nodes the clients are signed in to. In a world with no areas that is every node; in one with
/// areas, those of the districts near each client (`mv_client_core::Client::wanted_nodes`).
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct NodeConnections {
    /// Nodes signed in to per client, averaged over the samples in the window, across clients.
    pub per_client: Summary,
    /// Connections clients made in the window because they came to want a node as they moved.
    pub connects: u64,
    /// Connections clients closed in the window because they had not wanted the node for
    /// [`crate::KEEP_UNWANTED_MS`].
    pub closes: u64,
}

/// What one node saw.
#[derive(Clone, Debug, PartialEq)]
pub struct NodeReport {
    /// Which node.
    pub index: u16,
    /// Whether it is running now.
    pub up: bool,
    /// Signed-in sessions now.
    pub sessions: usize,
    /// Signed-in sessions, averaged over the samples in the window.
    pub sessions_mean: f64,
    /// Sessions that have announced a position now.
    pub placed: usize,
    /// Bytes per second received from all clients, over the window.
    pub rx_bps: f64,
    /// Bytes per second sent to all clients, over the window.
    pub tx_bps: f64,
    /// Bytes per second received per client, across the clients that were connected to it.
    pub per_client_rx_bps: Summary,
    /// Bytes per second sent per client, across the clients that were connected to it.
    pub per_client_tx_bps: Summary,
    /// Messages received in the window.
    pub messages_rx: u64,
    /// Messages sent in the window.
    pub messages_tx: u64,
    /// `Peers` messages sent in the window.
    pub peers_messages: u64,
    /// `Signal` messages passed on in the window.
    pub signals_passed: u64,
    /// `Announce` messages received in the window.
    pub announces_rx: u64,
    /// Requests for tiles of previews over HTTP in the window.
    pub tile_requests: u64,
    /// Of those, the ones answered unchanged (`304`).
    pub tiles_unchanged: u64,
    /// Bytes of the bodies of tiles sent in the window, without heads.
    pub tile_bytes: u64,
    /// Real time spent in the node's state machine in the window, with decoding what it receives and
    /// encoding what it sends, in milliseconds: what a node on the machine that ran the simulation would
    /// spend, less its sockets, framing and encryption. Not compared: see [`WallClock`].
    pub cpu_ms: CpuMs,
}

/// A real time in milliseconds that is not compared, as [`WallClock`] is not, so that reports of identical
/// runs are equal.
#[derive(Clone, Copy, Debug, Default)]
pub struct CpuMs(pub f64);

impl PartialEq for CpuMs {
    fn eq(&self, _other: &Self) -> bool {
        true
    }
}

/// Peers per client. Each client's numbers are averaged over the samples in the window, then
/// summarised across clients.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct PeerCounts {
    /// Peers the nodes have introduced.
    pub introduced: Summary,
    /// Peers that are joined: link open and identity proven.
    pub joined: Summary,
    /// Links the transport holds open.
    pub open_links: Summary,
    /// The most peers any client was told to receive from (`PeerUpdate::receive`), at any sample.
    pub max_receive: u64,
    /// The most peers any client was told to send to (`PeerUpdate::send`), at any sample.
    pub max_send: u64,
    /// The most peers any client had joined, at any sample.
    pub max_joined: u64,
}

/// What happened to links in the window, summed over all clients. Every link has two ends and
/// each end counts for itself.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct LinkCounts {
    /// `OpenLink` outputs.
    pub open_attempts: u64,
    /// `OpenLink` outputs for a peer whose earlier attempt in the same introduction had ended.
    pub retries: u64,
    /// Attempts that ended without a join while the peer was still introduced: timeouts and
    /// refused `Hello`s.
    pub connect_failures: u64,
    /// Joined links that ended while the peer was still introduced: the other end closed it, or
    /// it died.
    pub drops: u64,
    /// `PeerJoined` events.
    pub joined: u64,
    /// `PeerLeft` events.
    pub left: u64,
    /// Pairs that can never connect and that the nodes introduced at least once (since the start,
    /// not only in the window).
    pub blocked_pairs: u64,
}

/// The age of the newest pose a receiver holds from a joined sender, in milliseconds, measured at
/// each sample and grouped by the true distance between the two. A receiver that holds no pose
/// yet counts the time since it joined.
///
/// The first three are of senders that move. One that has stood still for a while sends a pose a
/// second whatever the distance, and is counted by itself, so that how old their poses are does
/// not depend on how many of them stand about.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Staleness {
    /// Flagged `receive`, at any distance, from a sender that has stood still for
    /// `mv_client_core::QUIET_AFTER_MS`, or did until so lately that word of its moving again may
    /// be on its way.
    pub still: Summary,
    /// Flagged `receive`, within 32 m: the sender should be at the fastest interval.
    pub near: Summary,
    /// Flagged `receive`, beyond 32 m and within 80 m: the medium interval.
    pub medium: Summary,
    /// Flagged `receive`, beyond 80 m: the slowest interval.
    pub far: Summary,
    /// Joined but not flagged `receive`: the slow trickle.
    pub unflagged: Summary,
}

/// The run checked against the truth. Each field counts violations in the window.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct TruthReport {
    /// Pairs that share a node, have been steadily nearer than the enter distance minus the
    /// margin, are nowhere near their caps and can connect, yet are not joined to each other.
    /// Counted once per pair for as long as it lasts.
    pub missing_joins: u64,
    /// Pairs as above that are joined, but where some side was not told both to receive and to
    /// send. Counted once per pair for as long as it lasts.
    pub wrong_flags: u64,
    /// A client still joined to a peer that has been steadily farther than the leave distance
    /// plus the margin. Counted once per client and peer for as long as it lasts.
    pub stale_joins: u64,
    /// A client still joined to a peer that went offline longer ago than the session time-out,
    /// the node's flush interval and the settling time together. Counted once per client and
    /// peer for as long as it lasts.
    pub ghost_joins: u64,
    /// `PeerJoined` for a peer that was already joined, `PeerLeft` for one that was not, or a
    /// client whose events do not add up to what `Client::peers` shows.
    pub unbalanced_events: u64,
    /// `PeerJoined` naming an identity that is not the peer's true one.
    pub identity_mismatches: u64,
    /// `PeerPose` carrying a pose older than one already reported on the same link.
    pub pose_regressions: u64,
    /// A pair that cannot connect was reported joined (this would be a fault in the simulator).
    pub blocked_joined: u64,
    /// Two hosts whose clients have both said, steadily, that their block is live, on ground the
    /// two blocks may not share. Counted once per pair for as long as it lasts.
    pub block_overlaps: u64,
    /// A client steadily in view of a live block, and signed in to a node that holds it, that is not
    /// shown the block as it is. There is always such a node while one of the two that arbitrate
    /// the cell goes down and comes back and the other stays, so the block must then be shown
    /// without a break. A block is not missed that only the cell's second node holds while the first
    /// has another host's on the same ground: the first is believed. The list the client has
    /// is no excuse: one that keeps it from believing the node that holds the block is counted.
    /// Counted once per client and block for as long as it lasts.
    pub blocks_unseen: u64,
    /// A client still shown a block that is gone, changed or out of view, for longer than it
    /// takes the node to say so. While the host is online that is the settling time, and as much
    /// more while it waits for one of the cell's two nodes as a host may wait
    /// (`mv_client_core::CLAIM_AWAY_MS` and `mv_client_core::CLAIM_UNANSWERED_MS`): the other lists
    /// the block from when it grants it, before the host takes it to be live. After the
    /// host left cleanly it is the node's flush interval more: the node dropped the claim at once
    /// and lists it gone at its next flush. After the host vanished it is the session time-out
    /// more again: the node keeps the claim until the session runs out. A client one of whose
    /// nodes vanished has `mv_proto::NODE_SILENT_MS` more, until it gives that node up. Counted once
    /// per client and block for as long as it lasts.
    pub block_ghosts: u64,
    /// A live block that more clients say, steadily, they are visitors of than its host serves at
    /// each of the nodes that hold it: one or two, or three while a list is being taken. The nodes do
    /// not talk to each other, so each lets in as many as the host serves, and not always the same
    /// ones. Counted once per block for as long as it lasts.
    pub visitors_over_cap: u64,
    /// A host and a client that disagree, steadily, on whether the client is a visitor of the
    /// host's live block, for longer than one of the three times given under `block_ghosts`,
    /// here by what became of the client: the settling time while it is online, the flush
    /// interval more after it left cleanly, the session time-out more again after it vanished
    /// (the node keeps its place until the session runs out). Counted once per host and client
    /// for as long as it lasts.
    pub visitor_mismatches: u64,
    /// A client steadily near a live block it is shown, which has had room for it, that is not a
    /// visitor after the settling time. Near is nearer than the distance at which a client asks,
    /// less the visit margin.
    ///
    /// A client is held to this only while no more blocks than it may visit lie within the
    /// distance at which it leaves plus the margin: with more, which of them it visits is its own
    /// choice. Blocks that are live count there, and so do blocks the client is still shown:
    /// one whose host vanished is listed until the host's session runs out, and a visit to it
    /// keeps its place for as long.
    ///
    /// The time a client waits before it asks a host again is added to the settling time only
    /// where the client has cause to wait: its own account says the visit is refused or waiting,
    /// or it reported a refusal or the end of a visit to that block less than the settling time
    /// plus that wait ago. Counted once per client and block for as long as it lasts.
    pub visits_missing: u64,
    /// A client that still says it is a visitor of a block that is gone, or that it has gone
    /// away from (farther than the distance at which a client leaves plus the visit margin), for
    /// longer than one of the three times given under `block_ghosts`, by what became of the
    /// host: the settling time while it is online, the flush interval more after it left
    /// cleanly, the session time-out more again after it vanished. Counted once per client and
    /// block for as long as it lasts.
    pub visit_ghosts: u64,
    /// A host and a client that agree, steadily, that the client is a visitor, can connect, and
    /// are not joined to each other. Counted once per host and client for as long as it lasts.
    pub visits_unlinked: u64,
    /// A visit or visitor event that does not follow from the ones before it (`VisitStarted` for
    /// a block the client was told it visits, `VisitRefused` repeating the reason last told or
    /// following `VisitStarted`, `VisitOver` with neither before it, `VisitorJoined` for a peer
    /// that is a visitor, `VisitorLeft` for one that is not), a client that left with a visit or
    /// visitor still open, or a client whose events do not add up to what `Client::visits` and
    /// `Client::visitors` show at a sample. The last is counted once per client for as long as
    /// it lasts.
    pub unbalanced_visit_events: u64,
    /// A visitor that does not hold its host's scene whole after the time the scene takes to
    /// fetch, and has no other scene of that host either. The host and the client have agreed
    /// that it is a visitor, and been joined, and the scene has been the same, for the settling
    /// time and twice the time the host takes to send the manifest and every blob it lists to
    /// one of as many visitors as it has listed at any sample in that time.
    ///
    /// That time is the longer of what the host's upload takes and what the window of the
    /// `blob` channel takes, and a round trip for every `mv_proto::MAX_BLOB_REQUESTS` requests
    /// besides. The upload is the slower of the host's uplink and its content machine's upload
    /// rate, and it is shared a message at a time: each message for one visitor may wait for a
    /// whole chunk for each of the others. The window lets through one window's bytes for each
    /// round trip. How often a visitor was held to this is [`Report::scenes_checked`].
    ///
    /// Holding the scene whole is: the client's content machine shows the host's manifest as
    /// complete, and its cache holds the manifest and every blob under their names (that the
    /// bytes are the ones named is [`TruthReport::blobs_corrupt`]). Counted once per host and
    /// client for as long as it lasts.
    pub scenes_missing: u64,
    /// A visitor as above that shows another scene for its host than the one the host serves: a
    /// reload has not reached it, or it shows a scene where the host has none. Counted once per
    /// host and client for as long as it lasts.
    pub scenes_stale: u64,
    /// A blob that a client's content machine reported ready, or a manifest it reported known,
    /// whose bytes in its cache are not there, do not have the length named, or do not hash to
    /// the name; or a manifest whose bytes are not the encoding of the scene reported with it.
    /// Checked once at each report.
    pub blobs_corrupt: u64,
    /// A `Hashes` or `Chunk` message a client sent to a peer that was not, by the events its
    /// own client had reported until then, both joined and a visitor of its block. The file of its
    /// person is not counted, as every joined peer may have it.
    pub served_strangers: u64,
    /// A `Scene` message a client's content machine sent to a peer that was not, by the events
    /// its own client had reported until then, both joined and a visitor of its block. A host
    /// names its scene to its visitors and to nobody else (`mv_proto::PeerReliable::Scene`).
    pub told_strangers: u64,
    /// A request for a blob on a link to a host whose block the requester does not visit, by
    /// the events its own client has reported: a `GetHashes` or `Get` sent while no visit to
    /// that host stands, counted for each, or requests still open once the client has reported
    /// the visit over and its content machine has been told, counted once for that visit. A
    /// request is open from when it is sent until its last answer or a `Missing` for it has
    /// arrived, or its `Cancel` has been sent. One for the file of the peer's person is not
    /// counted: that has nothing to do with a visit.
    pub stray_requests: u64,
    /// A joined peer on a link that carries `blob` bytes whose newest pose a client holds is
    /// older than the peer's uplink explains. The age allowed is the interval the peer gave with
    /// that pose (the slowest interval while none is held), the pair's latency and jitter, and
    /// the time the peer's uplink takes to carry what a host that keeps its upload rate under
    /// its uplink can have put in front of a pose: one burst of the upload rate
    /// (`mv_content::UPLOAD_BURST_MS` of it, and never less than one message of the largest
    /// size) and one message more. A peer whose upload rate is set above its uplink is allowed
    /// the burst of the uplink's own rate and no more, so that the setting the check is there
    /// to catch does not widen it. Checked at each sample for every link, alive at both ends,
    /// that has taken, delivered or held queued a `blob` message either way since the sample
    /// before, unless datagrams are lost by design ([`crate::PeerLinkConfig::loss`]).
    ///
    /// A peer that stands still, by its true pose, may send one a second, and is allowed that
    /// instead of the interval it gave. It is allowed it from when it has stood still for
    /// `mv_client_core::QUIET_AFTER_MS` until the first pose of its next movement has had the
    /// time to arrive. So one that moves is held to its interval, and one that stands still and
    /// has stalled is caught too. Counted
    /// once per client and peer for as long as it lasts.
    pub poses_starved: u64,
    /// A `PeerProgram` event for a peer that was not, by the events the same client had
    /// reported until then, both joined and the other end of a visit: a visitor of its block,
    /// or the host of a block it visits (`mv_proto::PeerReliable::Program`).
    pub programs_from_strangers: u64,
    /// A `Program` message a client sent to a peer that was not, by the events it had reported
    /// until then, both joined and the other end of a visit.
    pub programs_to_strangers: u64,
    /// A `PeerProgram` event whose payload carries a number that is not higher than one the
    /// same client reported from the same peer before it: payloads arrived out of the order
    /// they were handed over in, or one arrived twice (see [`crate::Action::SendProgram`]).
    pub programs_out_of_order: u64,
    /// A `Program` message a client sent sooner than the two rates of
    /// `mv_proto::PeerReliable::Program` allow a sender, by the simulator's own count of what
    /// that client had sent the peer since the client came online, over every link between
    /// the two: a sender counts for the peer, and a new link gives it nothing more to send.
    pub programs_over_rate: u64,
    /// A client in a world with areas that is not signed in to a node of a district within
    /// `mv_client_core::PRESENCE_M` of where it stands, less twice the margin, after the settling time:
    /// its nodes would not tell it of everybody and every block near it. A node that is down, or that
    /// the client failed to reach and waits to try again, is no fault of the client's. Counted once per
    /// client and node for as long as it lasts.
    pub nodes_missed: u64,
}

impl TruthReport {
    /// The number of violations of every kind.
    pub fn total(&self) -> u64 {
        self.missing_joins
            + self.wrong_flags
            + self.stale_joins
            + self.ghost_joins
            + self.unbalanced_events
            + self.identity_mismatches
            + self.pose_regressions
            + self.blocked_joined
            + self.block_overlaps
            + self.blocks_unseen
            + self.block_ghosts
            + self.visitors_over_cap
            + self.visitor_mismatches
            + self.visits_missing
            + self.visit_ghosts
            + self.visits_unlinked
            + self.unbalanced_visit_events
            + self.scenes_missing
            + self.scenes_stale
            + self.blobs_corrupt
            + self.served_strangers
            + self.told_strangers
            + self.stray_requests
            + self.poses_starved
            + self.programs_from_strangers
            + self.programs_to_strangers
            + self.programs_out_of_order
            + self.programs_over_rate
            + self.nodes_missed
    }
}

/// Things that should not happen in a healthy run. Each field counts occurrences in the window.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Anomalies {
    /// Bytes that did not decode at the receiver (this includes messages over their size limit).
    pub decode_errors: u64,
    /// Messages encoded longer than their type allows.
    pub oversize_messages: u64,
    /// A client asked to send on a link the transport did not hold open, or to a node it was not
    /// connected to.
    pub sends_without_link: u64,
    /// A client asked to open a link the transport already held, without closing it first.
    pub opens_over_open_link: u64,
    /// A state machine whose deadline did not move on after many ticks at one instant.
    pub busy_loops: u64,
    /// Announces a client sent sooner after its last one than the session's minimum interval.
    pub announces_too_soon: u64,
    /// Announces a client sent later after its last one than the session's maximum interval.
    pub announces_too_late: u64,
    /// Signalling payloads the transport could not use and ignored. The client's rules allow
    /// them: an answer to an offer from an attempt that has been given up, for example.
    pub unusable_signals: u64,
    /// Offers that arrived for a link that was already open (see
    /// [`crate::OfferOnOpenLink`]).
    pub offers_on_open_links: u64,
    /// Node connections lost because the session expired.
    pub sessions_expired: u64,
    /// Node connections lost to a protocol error, seen by either side.
    pub protocol_errors: u64,
    /// Node connections the node refused.
    pub rejected: u64,
    /// Node connections lost for any reason, including the ones above and nodes dying.
    pub node_losses: u64,
    /// Connection attempts that found the node down.
    pub connects_refused: u64,
    /// Links a content machine closed because the peer broke the rules of the `blob` channel
    /// (`ContentOutput::CloseLink`).
    pub blob_protocol_errors: u64,
    /// `blob` messages the transport refused because its queue for the link was full (see
    /// [`crate::PeerLinkConfig::blob_queue_cap`]). A refused message is lost, and the peer then
    /// sees the protocol broken: a content machine that is told of its backlog never has one
    /// refused.
    pub blob_sends_refused: u64,
    /// Links a client closed because the peer sent more `Program` messages than a receiver
    /// allows, or one with a payload longer than any may be
    /// (`mv_proto::PeerReliable::Program`). A client that keeps the sender's rates never causes
    /// one, however the network holds its messages up for less than
    /// `mv_proto::PROGRAM_SLACK_MS` and however often its links close and open again. A
    /// receiver counts for the peer and not for the link, so a peer that is cut off and links
    /// again is cut off again, and each time is counted here.
    pub program_floods: u64,
}

/// How long the run took in real time. Two of these always compare equal, so that reports of
/// identical runs are equal.
#[derive(Clone, Debug, Default)]
pub struct WallClock {
    /// Real time spent inside [`crate::Sim::run_until`] since the start, in milliseconds.
    pub wall_ms: f64,
    /// Simulated seconds per real second.
    pub sim_seconds_per_second: f64,
    /// Real time spent making keys, in milliseconds.
    pub keys_ms: f64,
    /// Where the time went, by kind of event, if profiling was on: the name, the milliseconds and
    /// how many events.
    pub profile: Vec<(&'static str, f64, u64)>,
}

impl PartialEq for WallClock {
    fn eq(&self, _other: &Self) -> bool {
        true
    }
}

fn row(f: &mut fmt::Formatter<'_>, name: &str, summary: &Summary) -> fmt::Result {
    writeln!(
        f,
        "  {name:<34} {:>11.1} {:>11.1} {:>11.1} {:>11.1} {:>11.1}",
        summary.min, summary.median, summary.p95, summary.max, summary.mean
    )
}

fn header(f: &mut fmt::Formatter<'_>, title: &str) -> fmt::Result {
    writeln!(f, "\n{title}")?;
    writeln!(f, "  {:<34} {:>11} {:>11} {:>11} {:>11} {:>11}", "", "min", "median", "p95", "max", "mean")
}

impl fmt::Display for Report {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        writeln!(
            f,
            "seed {}  clients {} ({} online)  nodes {}  simulated {:.1} s  measured window {:.1} s",
            self.seed,
            self.clients,
            self.clients_online,
            self.nodes.len(),
            self.sim_ms as f64 / 1000.0,
            self.window_ms as f64 / 1000.0
        )?;
        writeln!(
            f,
            "wall {:.2} s (+ {:.2} s making keys)  speed {:.1} simulated s per s  events {}",
            self.wall.wall_ms / 1000.0,
            self.wall.keys_ms / 1000.0,
            self.wall.sim_seconds_per_second,
            self.events
        )?;
        if !self.transcript.is_empty() {
            writeln!(f, "transcript {}", self.transcript)?;
        }

        header(f, "Bytes per second per client")?;
        row(f, "to nodes", &self.traffic.node_tx)?;
        row(f, "from nodes", &self.traffic.node_rx)?;
        row(f, "to peers, reliable", &self.traffic.peer_reliable_tx)?;
        row(f, "from peers, reliable", &self.traffic.peer_reliable_rx)?;
        row(f, "to peers, datagrams", &self.traffic.peer_datagram_tx)?;
        row(f, "from peers, datagrams", &self.traffic.peer_datagram_rx)?;
        row(f, "to peers, blobs", &self.traffic.peer_blob_tx)?;
        row(f, "from peers, blobs", &self.traffic.peer_blob_rx)?;
        row(f, "sent in all", &self.traffic.total_tx)?;
        row(f, "received in all", &self.traffic.total_rx)?;
        row(f, "to nodes, HTTP tiles", &self.traffic.http_tx)?;
        row(f, "from nodes, HTTP tiles", &self.traffic.http_rx)?;

        header(f, "Datagrams per second per client")?;
        row(f, "to peers", &self.traffic.datagrams_tx)?;
        row(f, "from peers", &self.traffic.datagrams_rx)?;

        for node in &self.nodes {
            writeln!(
                f,
                "\nNode {} ({})  sessions {} (mean {:.1})  placed {}  in {:.0} B/s  out {:.0} B/s  messages in {} out {} (Announce {}, Peers {}, Signal {})  cpu {:.1} ms",
                node.index,
                if node.up { "up" } else { "down" },
                node.sessions,
                node.sessions_mean,
                node.placed,
                node.rx_bps,
                node.tx_bps,
                node.messages_rx,
                node.messages_tx,
                node.announces_rx,
                node.peers_messages,
                node.signals_passed,
                node.cpu_ms.0
            )?;
            writeln!(f, "  {:<34} {:>11} {:>11} {:>11} {:>11} {:>11}", "", "min", "median", "p95", "max", "mean")?;
            row(f, "B/s in, per connected client", &node.per_client_rx_bps)?;
            row(f, "B/s out, per connected client", &node.per_client_tx_bps)?;
        }

        header(f, "Nodes signed in to per client (averaged over samples)")?;
        row(f, "nodes", &self.node_connections.per_client)?;
        writeln!(
            f,
            "  connected as wanted {}  closed as unwanted {}",
            self.node_connections.connects, self.node_connections.closes
        )?;

        header(f, "Peers per client (averaged over samples)")?;
        row(f, "introduced", &self.peers.introduced)?;
        row(f, "joined", &self.peers.joined)?;
        row(f, "open links", &self.peers.open_links)?;
        writeln!(
            f,
            "  most at any sample: joined {}  flagged receive {}  flagged send {}",
            self.peers.max_joined, self.peers.max_receive, self.peers.max_send
        )?;

        writeln!(f, "\nLinks (each end counts for itself)")?;
        writeln!(
            f,
            "  OpenLink {}  of which retries {}  failed to connect {}  dropped while joined {}",
            self.links.open_attempts, self.links.retries, self.links.connect_failures, self.links.drops
        )?;
        writeln!(
            f,
            "  PeerJoined {}  PeerLeft {}  pairs that can never connect {}",
            self.links.joined, self.links.left, self.links.blocked_pairs
        )?;

        header(f, "Introduced to joined, ms")?;
        row(f, &format!("{} joins", self.join_latency_ms.count), &self.join_latency_ms)?;

        header(f, "Age of the newest pose held, ms, by true distance")?;
        row(f, &format!("within 32 m ({})", self.staleness.near.count), &self.staleness.near)?;
        row(f, &format!("32 to 80 m ({})", self.staleness.medium.count), &self.staleness.medium)?;
        row(f, &format!("beyond 80 m ({})", self.staleness.far.count), &self.staleness.far)?;
        row(f, &format!("from who stands still ({})", self.staleness.still.count), &self.staleness.still)?;
        row(f, &format!("not flagged receive ({})", self.staleness.unflagged.count), &self.staleness.unflagged)?;

        header(f, "Scene known to scene complete, ms")?;
        row(f, &format!("{} scenes", self.scene_fetch_ms.count), &self.scene_fetch_ms)?;

        let truth = &self.truth;
        writeln!(f, "\nChecked against the truth: {} violations", truth.total())?;
        writeln!(
            f,
            "  missing joins {}  wrong flags {}  stale joins {}  ghost joins {}  unbalanced events {}",
            truth.missing_joins, truth.wrong_flags, truth.stale_joins, truth.ghost_joins, truth.unbalanced_events
        )?;
        writeln!(
            f,
            "  identity mismatches {}  pose regressions {}  blocked pairs joined {}",
            truth.identity_mismatches, truth.pose_regressions, truth.blocked_joined
        )?;
        writeln!(
            f,
            "  block overlaps {}  blocks unseen {}  block ghosts {}",
            truth.block_overlaps, truth.blocks_unseen, truth.block_ghosts
        )?;
        writeln!(
            f,
            "  visitors over cap {}  visitor mismatches {}  visits missing {}  visit ghosts {}  visits unlinked {}",
            truth.visitors_over_cap,
            truth.visitor_mismatches,
            truth.visits_missing,
            truth.visit_ghosts,
            truth.visits_unlinked
        )?;
        writeln!(f, "  unbalanced visit events {}", truth.unbalanced_visit_events)?;
        writeln!(
            f,
            "  scenes missing {}  scenes stale {}  (visitors held to their host's scene, over all samples: {})",
            truth.scenes_missing, truth.scenes_stale, self.scenes_checked
        )?;
        writeln!(
            f,
            "  blobs corrupt {}  served strangers {}  told strangers {}  stray requests {}  poses starved {}",
            truth.blobs_corrupt,
            truth.served_strangers,
            truth.told_strangers,
            truth.stray_requests,
            truth.poses_starved
        )?;
        writeln!(
            f,
            "  programs from strangers {}  to strangers {}  out of order {}  over the rate {}",
            truth.programs_from_strangers,
            truth.programs_to_strangers,
            truth.programs_out_of_order,
            truth.programs_over_rate
        )?;
        writeln!(f, "  nodes missed {}", truth.nodes_missed)?;

        let a = &self.anomalies;
        writeln!(f, "\nAnomalies")?;
        writeln!(
            f,
            "  decode errors {}  oversize messages {}  sends without a link {}  opens over an open link {}",
            a.decode_errors, a.oversize_messages, a.sends_without_link, a.opens_over_open_link
        )?;
        writeln!(
            f,
            "  busy loops {}  announces too soon {} too late {}  unusable signals {}  offers on open links {}",
            a.busy_loops, a.announces_too_soon, a.announces_too_late, a.unusable_signals, a.offers_on_open_links
        )?;
        writeln!(
            f,
            "  node connections lost {} (expired {}, protocol errors {}, rejected {})  connects refused {}",
            a.node_losses, a.sessions_expired, a.protocol_errors, a.rejected, a.connects_refused
        )?;
        writeln!(
            f,
            "  blob protocol errors {}  blob sends refused {}  program floods {}",
            a.blob_protocol_errors, a.blob_sends_refused, a.program_floods
        )?;

        for example in &self.examples {
            writeln!(f, "  ! {example}")?;
        }

        if !self.wall.profile.is_empty() {
            writeln!(f, "\nWhere the time went")?;
            let total: f64 = self.wall.profile.iter().map(|entry| entry.1).sum();
            for (name, ms, count) in &self.wall.profile {
                let each = if *count == 0 { 0.0 } else { ms * 1000.0 / *count as f64 };
                writeln!(
                    f,
                    "  {name:<34} {ms:>10.1} ms {:>5.1}%  {count:>11} events  {each:>8.2} us each",
                    if total > 0.0 { ms * 100.0 / total } else { 0.0 }
                )?;
            }
        }
        Ok(())
    }
}
