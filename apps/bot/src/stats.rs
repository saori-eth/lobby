//! What a bot counts, and what it lets others see of its state.

use std::collections::VecDeque;
use std::time::Instant;

use mv_client_core::{NodeLostReason, NodeSlot};
use mv_proto::mv_identity::IdentityId;
use mv_proto::{PeerKey, Pose};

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
    /// Peers that left because they sent something that could not be decoded.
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
    /// Frames from nodes and messages from peers that could not be decoded.
    pub undecodable: u64,
}

impl BotStats {
    /// Every counter with its name, in the order of the fields.
    pub fn fields(&self) -> [(&'static str, u64); 29] {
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
    }

    /// All bytes sent, to nodes and peers.
    pub fn bytes_sent(&self) -> u64 {
        self.node_bytes_sent + self.reliable_bytes_sent + self.datagram_bytes_sent
    }

    /// All bytes received, from nodes and peers.
    pub fn bytes_received(&self) -> u64 {
        self.node_bytes_received + self.reliable_bytes_received + self.datagram_bytes_received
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
    /// The peer sent something that could not be decoded.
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

/// What a bot's task shares with its handle.
#[derive(Default)]
pub(crate) struct Shared {
    pub(crate) stats: BotStats,
    pub(crate) peers: Vec<PeerInfo>,
    pub(crate) log: VecDeque<LogEntry>,
    pub(crate) position: [f32; 3],
}

impl Shared {
    pub(crate) fn record(&mut self, event: BotEvent) {
        if self.log.len() == LOG_CAPACITY {
            self.log.pop_front();
        }
        self.log.push_back(LogEntry { at: Instant::now(), event });
    }
}

#[cfg(test)]
mod tests {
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
        let mut shared = Shared::default();
        for slot in 0..(LOG_CAPACITY as u16 + 10) {
            shared.record(BotEvent::NodeReady { node: NodeSlot(slot) });
        }
        assert_eq!(shared.log.len(), LOG_CAPACITY);
        assert_eq!(shared.log.front().unwrap().event, BotEvent::NodeReady { node: NodeSlot(10) });
    }
}
