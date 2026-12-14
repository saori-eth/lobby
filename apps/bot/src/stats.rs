//! What a bot counts, and what it lets others see of its state.

use std::collections::VecDeque;
use std::ops::Deref;
use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::Instant;

use mv_client_core::{NodeLostReason, NodeSlot, VisitView};
use mv_content::{SceneRefusal, SceneView};
use mv_proto::mv_identity::IdentityId;
use mv_proto::{BlobRef, Bubble, BubbleBounds, ClaimRefusal, PeerKey, Pose, VisitRefusal};

/// One bot's counters. Each is a total since the bot started unless it says "now".
///
/// Bytes are those of the encoded protocol messages, without what WebSocket, DTLS or SCTP add.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct BotStats {
    /// Node connections signed in now.
    pub nodes_ready_now: u64,
    /// Peers the nodes introduce this bot to now.
    pub introduced_now: u64,
    /// Peers joined now: their link is open and their identity proven.
    pub joined_now: u64,
    /// `PeerJoined` events.
    pub joined: u64,
    /// `PeerLeft` events, for any reason. The five counters that follow split it by reason.
    pub left: u64,
    /// Peers that left because a node listed them as gone.
    pub left_node_gone: u64,
    /// Peers that left because the connection to the only node listing them ended.
    pub left_node_lost: u64,
    /// Peers that left because their link closed (the peer closed it, or it died).
    pub left_link_closed: u64,
    /// Peers that left because the bot closed their link for an error on it: they sent something that
    /// could not be decoded or broke the rules of the `blob` channel, or a message to them was lost.
    pub left_link_error: u64,
    /// Peers that left because this bot left.
    pub left_on_leave: u64,
    /// Poses sent.
    pub poses_sent: u64,
    /// Poses the link refused to send (it was closing, or its path was not keeping up).
    pub poses_dropped: u64,
    /// Poses received and kept (newer than the last from that peer).
    pub poses_received: u64,
    /// Bytes sent to nodes.
    pub node_bytes_sent: u64,
    /// Bytes received from nodes.
    pub node_bytes_received: u64,
    /// Bytes sent to peers on the reliable channel.
    pub reliable_bytes_sent: u64,
    /// Bytes received from peers on the reliable channel.
    pub reliable_bytes_received: u64,
    /// Bytes sent to peers on the unreliable channel.
    pub datagram_bytes_sent: u64,
    /// Bytes received from peers on the unreliable channel.
    pub datagram_bytes_received: u64,
    /// Links the client asked the transport to open.
    pub link_opens: u64,
    /// Link attempts that ended without the peer joining, other than because the peer was no
    /// longer introduced: the link closed or never opened, timed out, or the peer's first message
    /// was refused.
    pub link_failures: u64,
    /// Of `link_failures`, those the client gave up because its link timeout passed.
    pub link_timeouts: u64,
    /// Offers that arrived for a link that had already taken one: the peer started over while
    /// this bot still held the old link. See the `links` module.
    pub second_offers: u64,
    /// Times a node connection was signed in.
    pub node_sign_ins: u64,
    /// Of `node_sign_ins`, those on a slot that had been signed in before.
    pub node_reconnects: u64,
    /// Node connections that ended after they were established, for any reason.
    pub node_losses: u64,
    /// Attempts to connect to a node that failed before a connection existed.
    pub node_connect_failures: u64,
    /// Times a node said another connection of this same device took the session over. The bot
    /// does not reconnect to that node.
    pub replaced: u64,
    /// Frames from nodes, and messages from peers on the `ctl` and `pose` channels, that could not be
    /// decoded. What a peer sends on the `blob` channel is decoded by the content machine, which
    /// closes the link without saying which rule was broken.
    pub undecodable: u64,
    /// 1 while the bot's bubble is live, else 0.
    pub hosting_now: u64,
    /// Bubbles of others the nodes list for this bot now.
    pub bubbles_seen_now: u64,
    /// Claims a node granted, the same claim won back after a lost node among them.
    pub claims_granted: u64,
    /// Claims that were refused.
    pub claims_refused: u64,
    /// Bubbles of others the bot is a visitor of now.
    pub visiting_now: u64,
    /// Bubbles the bot is near and waits to ask for now, with no refusal standing: the node ended its
    /// visit, or it asked that host too recently. The client asks by itself when it may.
    pub visits_waiting_now: u64,
    /// Visitors of the bot's own bubble now.
    pub visitors_now: u64,
    /// Visits a node admitted the bot to.
    pub visits_started: u64,
    /// Visits a node refused. A visit the bot asks for again and is refused again for the same
    /// reason is counted once.
    pub visits_refused: u64,
    /// Bytes sent to peers on the `blob` channel: what a host serves of its bubble's content, and the
    /// requests of a visitor.
    pub blob_bytes_sent: u64,
    /// Bytes received from peers on the `blob` channel: what a visitor fetches of a bubble's content, and
    /// the requests a host is sent.
    pub blob_bytes_received: u64,
    /// Messages for the `blob` channel that the transport did not take although the peer was joined.
    /// The bot keeps to the transport's marks, so this stays 0. A message that is lost leaves the
    /// channel's requests and answers out of step, so the link is closed for each.
    pub blob_sends_refused: u64,
    /// Times the bot's bubble folder was read into a scene other than the one in force. That scene is in
    /// force from then on.
    pub scene_loads: u64,
    /// Times the bot's bubble folder was read and could not be used. The scene in force stays.
    pub scene_load_failures: u64,
    /// `Scene` messages that name a manifest, sent to visitors of the bot's bubble: one to each visitor
    /// when it is both a visitor and joined, and one to each of them for every new scene.
    pub scenes_sent: u64,
    /// Visitors the bot serves its scene to now: those that are joined, while a scene is in force.
    pub serving_now: u64,
    /// Times the manifest of a bubble the bot visits arrived and was valid. A host that changes its
    /// scene is counted again.
    pub scenes_known: u64,
    /// Times the bot came to hold every blob of the scene of a bubble it visits.
    pub scenes_complete: u64,
    /// Scenes of bubbles the bot visits that it refused: the manifest was not valid, or more than the bot
    /// holds for one bubble.
    pub scenes_refused: u64,
}

impl BotStats {
    /// Every counter with its name, in the order of the fields.
    pub fn fields(&self) -> [(&'static str, u64); 48] {
        [
            ("nodes ready now", self.nodes_ready_now),
            ("introduced now", self.introduced_now),
            ("joined now", self.joined_now),
            ("joined", self.joined),
            ("left", self.left),
            ("left: node listed gone", self.left_node_gone),
            ("left: node lost", self.left_node_lost),
            ("left: link closed", self.left_link_closed),
            ("left: link error", self.left_link_error),
            ("left: on leave", self.left_on_leave),
            ("poses sent", self.poses_sent),
            ("poses dropped", self.poses_dropped),
            ("poses received", self.poses_received),
            ("node bytes sent", self.node_bytes_sent),
            ("node bytes received", self.node_bytes_received),
            ("reliable bytes sent", self.reliable_bytes_sent),
            ("reliable bytes received", self.reliable_bytes_received),
            ("datagram bytes sent", self.datagram_bytes_sent),
            ("datagram bytes received", self.datagram_bytes_received),
            ("link opens", self.link_opens),
            ("link failures", self.link_failures),
            ("link timeouts", self.link_timeouts),
            ("second offers", self.second_offers),
            ("node sign-ins", self.node_sign_ins),
            ("node reconnects", self.node_reconnects),
            ("node losses", self.node_losses),
            ("node connect failures", self.node_connect_failures),
            ("replaced", self.replaced),
            ("undecodable", self.undecodable),
            ("hosting now", self.hosting_now),
            ("bubbles seen now", self.bubbles_seen_now),
            ("claims granted", self.claims_granted),
            ("claims refused", self.claims_refused),
            ("visiting now", self.visiting_now),
            ("visits waiting now", self.visits_waiting_now),
            ("visitors now", self.visitors_now),
            ("visits started", self.visits_started),
            ("visits refused", self.visits_refused),
            ("blob bytes sent", self.blob_bytes_sent),
            ("blob bytes received", self.blob_bytes_received),
            ("blob sends refused", self.blob_sends_refused),
            ("scene loads", self.scene_loads),
            ("scene load failures", self.scene_load_failures),
            ("scenes sent", self.scenes_sent),
            ("serving now", self.serving_now),
            ("scenes known", self.scenes_known),
            ("scenes complete", self.scenes_complete),
            ("scenes refused", self.scenes_refused),
        ]
    }

    /// Adds another bot's counters to these.
    pub fn add(&mut self, other: &BotStats) {
        self.nodes_ready_now += other.nodes_ready_now;
        self.introduced_now += other.introduced_now;
        self.joined_now += other.joined_now;
        self.joined += other.joined;
        self.left += other.left;
        self.left_node_gone += other.left_node_gone;
        self.left_node_lost += other.left_node_lost;
        self.left_link_closed += other.left_link_closed;
        self.left_link_error += other.left_link_error;
        self.left_on_leave += other.left_on_leave;
        self.poses_sent += other.poses_sent;
        self.poses_dropped += other.poses_dropped;
        self.poses_received += other.poses_received;
        self.node_bytes_sent += other.node_bytes_sent;
        self.node_bytes_received += other.node_bytes_received;
        self.reliable_bytes_sent += other.reliable_bytes_sent;
        self.reliable_bytes_received += other.reliable_bytes_received;
        self.datagram_bytes_sent += other.datagram_bytes_sent;
        self.datagram_bytes_received += other.datagram_bytes_received;
        self.link_opens += other.link_opens;
        self.link_failures += other.link_failures;
        self.link_timeouts += other.link_timeouts;
        self.second_offers += other.second_offers;
        self.node_sign_ins += other.node_sign_ins;
        self.node_reconnects += other.node_reconnects;
        self.node_losses += other.node_losses;
        self.node_connect_failures += other.node_connect_failures;
        self.replaced += other.replaced;
        self.undecodable += other.undecodable;
        self.hosting_now += other.hosting_now;
        self.bubbles_seen_now += other.bubbles_seen_now;
        self.claims_granted += other.claims_granted;
        self.claims_refused += other.claims_refused;
        self.visiting_now += other.visiting_now;
        self.visits_waiting_now += other.visits_waiting_now;
        self.visitors_now += other.visitors_now;
        self.visits_started += other.visits_started;
        self.visits_refused += other.visits_refused;
        self.blob_bytes_sent += other.blob_bytes_sent;
        self.blob_bytes_received += other.blob_bytes_received;
        self.blob_sends_refused += other.blob_sends_refused;
        self.scene_loads += other.scene_loads;
        self.scene_load_failures += other.scene_load_failures;
        self.scenes_sent += other.scenes_sent;
        self.serving_now += other.serving_now;
        self.scenes_known += other.scenes_known;
        self.scenes_complete += other.scenes_complete;
        self.scenes_refused += other.scenes_refused;
    }

    /// All bytes sent, to nodes and peers.
    pub fn bytes_sent(&self) -> u64 {
        self.node_bytes_sent + self.reliable_bytes_sent + self.datagram_bytes_sent + self.blob_bytes_sent
    }

    /// All bytes received, from nodes and peers.
    pub fn bytes_received(&self) -> u64 {
        self.node_bytes_received
            + self.reliable_bytes_received
            + self.datagram_bytes_received
            + self.blob_bytes_received
    }
}

/// Why a joined peer left.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum LeftCause {
    /// A node listed the peer as gone and no other node lists it.
    NodeGone,
    /// The connection to the only node that listed the peer ended.
    NodeLost,
    /// The link closed: the peer closed it, or the transport found it dead.
    LinkClosed,
    /// The bot closed the link for an error on it: the peer sent something that could not be decoded
    /// or broke the rules of the `blob` channel, or a message to it was lost.
    LinkError,
    /// This bot left.
    Leave,
}

/// Something that happened to a bot, kept in its [log](crate::BotHandle::log).
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum BotEvent {
    /// Signed in to a node.
    NodeReady {
        /// Which node connection.
        node: NodeSlot,
    },
    /// A node connection ended.
    NodeLost {
        /// Which node connection.
        node: NodeSlot,
        /// Why.
        reason: NodeLostReason,
    },
    /// A peer joined.
    PeerJoined {
        /// The peer.
        peer: PeerKey,
        /// The identity its certificate proved.
        identity: IdentityId,
    },
    /// A joined peer left.
    PeerLeft {
        /// The peer.
        peer: PeerKey,
        /// What the bot was acting on when the client reported it.
        cause: LeftCause,
    },
    /// The bot's bubble is live.
    BubbleLive {
        /// The box it holds.
        bounds: BubbleBounds,
    },
    /// A claim the bot made was refused.
    BubbleRefused {
        /// The box it asked for.
        bounds: BubbleBounds,
        /// Why.
        reason: ClaimRefusal,
    },
    /// The bot's live bubble lost its claim with the node that held it.
    BubbleSuspended,
    /// A node admitted the bot to a bubble: it is a visitor now.
    VisitStarted {
        /// The bubble's host.
        host: PeerKey,
    },
    /// A node refused the bot's visit to a bubble. The bot asks again while it stays near, and logs
    /// another refusal only if the reason changes or `VisitOver` came in between.
    VisitRefused {
        /// The bubble's host.
        host: PeerKey,
        /// Why.
        reason: VisitRefusal,
    },
    /// The bot is no longer a visitor of a bubble, or has given up a visit that was refused: it
    /// walked away, the bubble is gone or made way for a nearer one, or the node ended the visit or
    /// was lost. While the bot stays near a bubble that is still there, it asks again later by
    /// itself.
    VisitOver {
        /// The bubble's host.
        host: PeerKey,
    },
    /// The bot's bubble has a new visitor.
    VisitorJoined {
        /// The visitor.
        peer: PeerKey,
    },
    /// A visitor of the bot's bubble is one no longer: it left, or the bubble is packed up or lost
    /// its claim.
    VisitorLeft {
        /// The peer that was a visitor.
        peer: PeerKey,
    },
    /// The bot's bubble folder was read into a new scene, which is in force from now on: every
    /// visitor is pointed at it.
    SceneLoaded {
        /// The scene's manifest.
        manifest: BlobRef,
    },
    /// The bot's bubble folder was read and could not be used. The scene in force stays, and
    /// [`BotHandle::folder_errors`](crate::BotHandle::folder_errors) says what is wrong.
    SceneLoadFailed,
    /// The manifest of a bubble the bot visits arrived and is valid: the bot knows what is in the
    /// bubble, and fetches what it does not hold of it.
    SceneKnown {
        /// The bubble's host.
        host: PeerKey,
        /// The scene's manifest.
        manifest: BlobRef,
    },
    /// The bot holds every blob of the scene of a bubble it visits.
    SceneComplete {
        /// The bubble's host.
        host: PeerKey,
    },
    /// The bot refuses the scene of a bubble it visits, whole.
    SceneRefused {
        /// The bubble's host.
        host: PeerKey,
        /// Why.
        reason: SceneRefusal,
    },
    /// Fetching the scene of a bubble the bot visits has got nowhere for a while. It goes on by
    /// itself when the host answers again.
    SceneStalled {
        /// The bubble's host.
        host: PeerKey,
    },
    /// There is no scene of a bubble any more that the bot knew or refused: the visit is over, the
    /// link to the host is closed, or the host says its bubble is empty.
    SceneGone {
        /// The bubble's host.
        host: PeerKey,
    },
}

/// One entry of a bot's log.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct LogEntry {
    /// When it happened.
    pub at: Instant,
    /// What happened.
    pub event: BotEvent,
}

/// One peer a bot is introduced to, as of the bot's last step.
#[derive(Clone, Debug, PartialEq)]
pub struct PeerInfo {
    /// The peer.
    pub peer: PeerKey,
    /// The identity its certificate proved on the current link, once it has.
    pub identity: Option<IdentityId>,
    /// Whether the link is open and the identity proven.
    pub joined: bool,
    /// Whether a node selected the peer for this bot: the bot receives its poses at full rate.
    pub receive: bool,
    /// Whether a node selected this bot for the peer: the bot sends it poses at full rate.
    pub send: bool,
    /// The newest pose received on the current link.
    pub pose: Option<Pose>,
    /// Poses received and kept since the peer last joined.
    pub poses_received: u64,
}

/// How many log entries a bot keeps. Older ones are dropped.
const LOG_CAPACITY: usize = 4096;

/// What a bot's task shares with its handle: everything the handle shows, behind one lock.
///
/// The task can write it in one way only, [`Shared::show`], which takes everything one pass of the task's
/// loop changed as one value and writes it under one hold of the lock. Nothing in this crate can write a
/// part of a pass, so a handle never reads between two parts of one: a list, the counters that go with it
/// and the log entry that tells of the change appear together.
#[derive(Default)]
pub(crate) struct Shared(Mutex<Shown>);

impl Shared {
    /// What the handle shows now, to read. Whoever holds this keeps the bot's task from showing its next
    /// pass.
    pub(crate) fn read(&self) -> impl Deref<Target = Shown> {
        self.lock()
    }

    /// Shows the handle one pass of the bot's loop, all of it at once.
    pub(crate) fn show(&self, pass: Pass) {
        self.lock().take(pass);
    }

    /// Locks, whether or not another thread panicked while holding the lock: what is shared is plain
    /// counters and lists, good enough to read either way.
    fn lock(&self) -> MutexGuard<'_, Shown> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

/// Everything a bot's handle shows.
#[derive(Default)]
pub(crate) struct Shown {
    pub(crate) stats: BotStats,
    pub(crate) peers: Vec<PeerInfo>,
    pub(crate) log: VecDeque<LogEntry>,
    pub(crate) position: [f32; 3],
    pub(crate) hosting: Option<BubbleBounds>,
    pub(crate) bubbles: Vec<Bubble>,
    pub(crate) visits: Vec<VisitView>,
    pub(crate) visitors: Vec<PeerKey>,
    pub(crate) scene: Option<BlobRef>,
    pub(crate) scenes: Vec<SceneView>,
    pub(crate) folder_errors: Vec<String>,
}

/// What one pass of a bot's loop changed of what its handle shows. See [`Shared::show`].
pub(crate) struct Pass {
    pub(crate) stats: BotStats,
    pub(crate) position: [f32; 3],
    pub(crate) hosting: Option<BubbleBounds>,
    /// The peers, the visits and the visitors, if they may have changed. They are costly to build, so a
    /// pass in which nothing happened to them leaves them out.
    pub(crate) lists: Option<(Vec<PeerInfo>, Vec<VisitView>, Vec<PeerKey>)>,
    /// The bubbles of others, if they changed.
    pub(crate) bubbles: Option<Vec<Bubble>>,
    /// The manifest of the scene in force for the bot's own bubble and the scenes of the bubbles it
    /// visits, if either may have changed.
    pub(crate) scenes: Option<(Option<BlobRef>, Vec<SceneView>)>,
    /// What was wrong with the bot's bubble folder, if it was read in this pass: nothing if it loaded.
    pub(crate) folder_errors: Option<Vec<String>>,
    /// What happened in this pass, oldest first.
    pub(crate) log: Vec<LogEntry>,
}

impl Shown {
    /// Takes over everything `pass` carries. This has no way to let go of the lock it is called under, so
    /// a pass cannot be shown in two parts.
    fn take(&mut self, pass: Pass) {
        self.stats = pass.stats;
        self.position = pass.position;
        self.hosting = pass.hosting;
        if let Some((peers, visits, visitors)) = pass.lists {
            (self.peers, self.visits, self.visitors) = (peers, visits, visitors);
        }
        if let Some(bubbles) = pass.bubbles {
            self.bubbles = bubbles;
        }
        if let Some((scene, scenes)) = pass.scenes {
            (self.scene, self.scenes) = (scene, scenes);
        }
        if let Some(errors) = pass.folder_errors {
            self.folder_errors = errors;
        }
        for entry in pass.log {
            self.record(entry);
        }
    }

    /// Adds an entry to the log, and drops the oldest if the log is full.
    fn record(&mut self, entry: LogEntry) {
        if self.log.len() == LOG_CAPACITY {
            self.log.pop_front();
        }
        self.log.push_back(entry);
    }
}

#[cfg(test)]
mod tests {
    use mv_proto::mv_identity::{Bytes32, DevicePublicKey};

    use super::*;

    #[test]
    fn adding_counters_adds_every_field() {
        // Every field is given a different value, so a field `add` forgot, or `fields` lists twice, shows.
        let mut numbered = BotStats::default();
        let count = numbered.fields().len() as u64;
        let mut next = 0;
        let mut number = || {
            next += 1;
            next
        };
        numbered = BotStats {
            nodes_ready_now: number(),
            introduced_now: number(),
            joined_now: number(),
            joined: number(),
            left: number(),
            left_node_gone: number(),
            left_node_lost: number(),
            left_link_closed: number(),
            left_link_error: number(),
            left_on_leave: number(),
            poses_sent: number(),
            poses_dropped: number(),
            poses_received: number(),
            node_bytes_sent: number(),
            node_bytes_received: number(),
            reliable_bytes_sent: number(),
            reliable_bytes_received: number(),
            datagram_bytes_sent: number(),
            datagram_bytes_received: number(),
            link_opens: number(),
            link_failures: number(),
            link_timeouts: number(),
            second_offers: number(),
            node_sign_ins: number(),
            node_reconnects: number(),
            node_losses: number(),
            node_connect_failures: number(),
            replaced: number(),
            undecodable: number(),
            hosting_now: number(),
            bubbles_seen_now: number(),
            claims_granted: number(),
            claims_refused: number(),
            visiting_now: number(),
            visits_waiting_now: number(),
            visitors_now: number(),
            visits_started: number(),
            visits_refused: number(),
            blob_bytes_sent: number(),
            blob_bytes_received: number(),
            blob_sends_refused: number(),
            scene_loads: number(),
            scene_load_failures: number(),
            scenes_sent: number(),
            serving_now: number(),
            scenes_known: number(),
            scenes_complete: number(),
            scenes_refused: number(),
        };
        let values: Vec<u64> = numbered.fields().iter().map(|(_, value)| *value).collect();
        assert_eq!(values, (1..=count).collect::<Vec<_>>());

        let mut sum = numbered;
        sum.add(&numbered);
        let doubled: Vec<u64> = sum.fields().iter().map(|(_, value)| *value).collect();
        assert_eq!(doubled, (1..=count).map(|value| value * 2).collect::<Vec<_>>());
    }

    #[test]
    fn the_log_keeps_only_the_newest_entries() {
        let mut shown = Shown::default();
        for slot in 0..(LOG_CAPACITY as u16 + 10) {
            shown.record(LogEntry { at: Instant::now(), event: BotEvent::NodeReady { node: NodeSlot(slot) } });
        }
        assert_eq!(shown.log.len(), LOG_CAPACITY);
        assert_eq!(shown.log.front().unwrap().event, BotEvent::NodeReady { node: NodeSlot(10) });
    }

    /// The scene of `host` as a visitor that holds all of it shows it.
    fn a_scene_of(host: PeerKey) -> SceneView {
        let manifest = BlobRef { hash: [3; 32], len: 90 };
        let progress = mv_content::Progress { blobs: 1, blobs_total: 1, bytes: 300, bytes_total: 300 };
        SceneView { host, manifest, status: mv_content::SceneStatus::Complete, stalled: false, progress }
    }

    /// A pass in which a bot saw the bubble of `host` and was admitted to it, as its driver would hand it
    /// over.
    fn a_pass_with_a_visit(host: PeerKey) -> Pass {
        let visit = VisitView { host, status: mv_client_core::VisitStatus::Visiting };
        let bounds = BubbleBounds { min: [70, 70], size: [10, 10], height: 5 };
        let bubble = Bubble { host, owner: IdentityId(Bytes32([8; 32])), bounds, max_visitors: 4 };
        Pass {
            stats: BotStats { visits_started: 1, visiting_now: 1, bubbles_seen_now: 1, ..BotStats::default() },
            position: [1.0, 2.0, 3.0],
            hosting: None,
            lists: Some((Vec::new(), vec![visit], Vec::new())),
            bubbles: Some(vec![bubble]),
            scenes: Some((None, vec![a_scene_of(host)])),
            folder_errors: Some(vec!["scene.json: cannot be read".to_owned()]),
            log: vec![LogEntry { at: Instant::now(), event: BotEvent::VisitStarted { host } }],
        }
    }

    #[test]
    fn a_pass_is_shown_whole_the_counters_the_lists_and_the_log_together() {
        let host = DevicePublicKey(Bytes32([9; 32]));
        let shared = Shared::default();
        shared.show(a_pass_with_a_visit(host));

        let shown = shared.read();
        assert_eq!((shown.stats.visits_started, shown.stats.visiting_now), (1, 1));
        assert_eq!(shown.position, [1.0, 2.0, 3.0]);
        assert_eq!(shown.visits.iter().map(|visit| visit.host).collect::<Vec<_>>(), [host]);
        assert_eq!(shown.bubbles.iter().map(|bubble| bubble.host).collect::<Vec<_>>(), [host]);
        assert_eq!((shown.scene, &shown.scenes), (None, &vec![a_scene_of(host)]));
        assert_eq!(shown.folder_errors, ["scene.json: cannot be read"]);
        let log: Vec<BotEvent> = shown.log.iter().map(|entry| entry.event).collect();
        assert_eq!(log, [BotEvent::VisitStarted { host }]);
    }

    #[test]
    fn a_pass_that_leaves_its_lists_out_leaves_them_as_they_were_and_still_adds_to_the_log() {
        let host = DevicePublicKey(Bytes32([9; 32]));
        let shared = Shared::default();
        shared.show(a_pass_with_a_visit(host));
        let bounds = BubbleBounds { min: [2, 2], size: [10, 10], height: 5 };
        shared.show(Pass {
            stats: BotStats { claims_granted: 1, hosting_now: 1, ..BotStats::default() },
            position: [0.0; 3],
            hosting: Some(bounds),
            lists: None,
            bubbles: None,
            scenes: None,
            folder_errors: None,
            log: vec![LogEntry { at: Instant::now(), event: BotEvent::BubbleLive { bounds } }],
        });

        let shown = shared.read();
        assert_eq!((shown.stats.claims_granted, shown.stats.visits_started), (1, 0), "the counters are the pass's");
        assert_eq!(shown.hosting, Some(bounds));
        assert_eq!((shown.visits.len(), shown.bubbles.len()), (1, 1), "neither list was in the pass");
        assert_eq!((shown.scenes.len(), shown.folder_errors.len()), (1, 1), "nor were the scenes or the folder");
        let log: Vec<BotEvent> = shown.log.iter().map(|entry| entry.event).collect();
        assert_eq!(log, [BotEvent::VisitStarted { host }, BotEvent::BubbleLive { bounds }]);
    }
}
