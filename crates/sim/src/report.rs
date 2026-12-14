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
    /// Bytes per second per client, by kind of traffic.
    pub traffic: ClientTraffic,
    /// One entry per node.
    pub nodes: Vec<NodeReport>,
    /// Peers per client, averaged over the samples in the window.
    pub peers: PeerCounts,
    /// What happened to links.
    pub links: LinkCounts,
    /// The time from a peer being introduced to `PeerJoined`, in milliseconds, over every first
    /// join of an introduction.
    pub join_latency_ms: Summary,
    /// The age of the newest pose a receiver holds, by true distance.
    pub staleness: Staleness,
    /// The run checked against what the simulator knows to be true. Tests assert these are zero.
    pub truth: TruthReport,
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

/// Bytes per second per client, summarised across clients. A client's rate is its bytes in the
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
    /// Everything sent.
    pub total_tx: Summary,
    /// Everything received.
    pub total_rx: Summary,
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
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Staleness {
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
    /// Two hosts whose clients have both said, steadily, that their bubble is live, on ground the
    /// two bubbles may not share. Counted once per pair for as long as it lasts.
    pub bubble_overlaps: u64,
    /// A client steadily in view of a live bubble, and signed in to the node that arbitrates its
    /// cell, that is not shown the bubble as it is. Counted once per client and bubble for as long
    /// as it lasts.
    pub bubbles_unseen: u64,
    /// A client still shown a bubble that is gone, changed or out of view, for longer than it
    /// takes the node to say so. While the host is online that is the settling time. After the
    /// host left cleanly it is the node's flush interval more: the node dropped the claim at once
    /// and lists it gone at its next flush. After the host vanished it is the session time-out
    /// more again: the node keeps the claim until the session runs out. Counted once per client
    /// and bubble for as long as it lasts.
    pub bubble_ghosts: u64,
    /// A live bubble that more clients say, steadily, they are visitors of than its host serves.
    /// Counted once per bubble for as long as it lasts.
    pub visitors_over_cap: u64,
    /// A host and a client that disagree, steadily, on whether the client is a visitor of the
    /// host's live bubble, for longer than one of the three times given under `bubble_ghosts`,
    /// here by what became of the client: the settling time while it is online, the flush
    /// interval more after it left cleanly, the session time-out more again after it vanished
    /// (the node keeps its place until the session runs out). Counted once per host and client
    /// for as long as it lasts.
    pub visitor_mismatches: u64,
    /// A client steadily near a live bubble it is shown, which has had room for it, that is not a
    /// visitor after the settling time. Near is nearer than the distance at which a client asks,
    /// less the visit margin.
    ///
    /// A client is held to this only while no more bubbles than it may visit lie within the
    /// distance at which it leaves plus the margin: with more, which of them it visits is its own
    /// choice. Bubbles that are live count there, and so do bubbles the client is still shown:
    /// one whose host vanished is listed until the host's session runs out, and a visit to it
    /// keeps its place for as long.
    ///
    /// The time a client waits before it asks a host again is added to the settling time only
    /// where the client has cause to wait: its own account says the visit is refused or waiting,
    /// or it reported a refusal or the end of a visit to that bubble less than the settling time
    /// plus that wait ago. Counted once per client and bubble for as long as it lasts.
    pub visits_missing: u64,
    /// A client that still says it is a visitor of a bubble that is gone, or that it has gone
    /// away from (farther than the distance at which a client leaves plus the visit margin), for
    /// longer than one of the three times given under `bubble_ghosts`, by what became of the
    /// host: the settling time while it is online, the flush interval more after it left
    /// cleanly, the session time-out more again after it vanished. Counted once per client and
    /// bubble for as long as it lasts.
    pub visit_ghosts: u64,
    /// A host and a client that agree, steadily, that the client is a visitor, can connect, and
    /// are not joined to each other. Counted once per host and client for as long as it lasts.
    pub visits_unlinked: u64,
    /// A visit or visitor event that does not follow from the ones before it (`VisitStarted` for
    /// a bubble the client was told it visits, `VisitRefused` repeating the reason last told or
    /// following `VisitStarted`, `VisitOver` with neither before it, `VisitorJoined` for a peer
    /// that is a visitor, `VisitorLeft` for one that is not), a client that left with a visit or
    /// visitor still open, or a client whose events do not add up to what `Client::visits` and
    /// `Client::visitors` show at a sample. The last is counted once per client for as long as
    /// it lasts.
    pub unbalanced_visit_events: u64,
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
            + self.bubble_overlaps
            + self.bubbles_unseen
            + self.bubble_ghosts
            + self.visitors_over_cap
            + self.visitor_mismatches
            + self.visits_missing
            + self.visit_ghosts
            + self.visits_unlinked
            + self.unbalanced_visit_events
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
        row(f, "sent in all", &self.traffic.total_tx)?;
        row(f, "received in all", &self.traffic.total_rx)?;

        for node in &self.nodes {
            writeln!(
                f,
                "\nNode {} ({})  sessions {}  placed {}  in {:.0} B/s  out {:.0} B/s  messages in {} out {} (Peers {}, Signal {})",
                node.index,
                if node.up { "up" } else { "down" },
                node.sessions,
                node.placed,
                node.rx_bps,
                node.tx_bps,
                node.messages_rx,
                node.messages_tx,
                node.peers_messages,
                node.signals_passed
            )?;
            writeln!(f, "  {:<34} {:>11} {:>11} {:>11} {:>11} {:>11}", "", "min", "median", "p95", "max", "mean")?;
            row(f, "B/s in, per connected client", &node.per_client_rx_bps)?;
            row(f, "B/s out, per connected client", &node.per_client_tx_bps)?;
        }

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
        row(f, &format!("not flagged receive ({})", self.staleness.unflagged.count), &self.staleness.unflagged)?;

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
            "  bubble overlaps {}  bubbles unseen {}  bubble ghosts {}",
            truth.bubble_overlaps, truth.bubbles_unseen, truth.bubble_ghosts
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
