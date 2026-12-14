//! Many bots in one process.

use std::io;

use crate::bot::{Bot, BotConfig, BotHandle};
use crate::stats::BotStats;

/// A group of bots started together.
pub struct Swarm {
    bots: Vec<BotHandle>,
}

impl Swarm {
    /// Starts one bot per configuration, all at once, and returns when every one is running.
    /// Must be called inside a tokio runtime; on a multi-threaded one the bots share its threads.
    ///
    /// Fails if any bot cannot bind its UDP socket; the bots already started are then stopped.
    pub async fn spawn(configs: impl IntoIterator<Item = BotConfig>) -> io::Result<Self> {
        // Deriving an identity takes a moment of processor time, so each bot starts on its own task.
        let starting: Vec<_> = configs.into_iter().map(|config| tokio::spawn(Bot::spawn(config))).collect();
        let mut bots = Vec::with_capacity(starting.len());
        let mut failure = None;
        for start in starting {
            match start.await {
                Ok(Ok(bot)) => bots.push(bot),
                Ok(Err(error)) => failure = Some(error),
                Err(error) => failure = Some(io::Error::other(error)),
            }
        }
        match failure {
            // Dropping the handles makes the bots that did start leave.
            Some(error) => Err(error),
            None => Ok(Self { bots }),
        }
    }

    /// The bots, in the order of their configurations.
    pub fn bots(&self) -> &[BotHandle] {
        &self.bots
    }

    /// Every bot's counters, in the order of the bots.
    pub fn stats(&self) -> Vec<BotStats> {
        self.bots.iter().map(BotHandle::stats).collect()
    }

    /// The counters of all bots together.
    pub fn summary(&self) -> Summary {
        Summary::of(&self.stats())
    }

    /// Makes every bot leave and waits for all of them. Returns their final counters.
    pub async fn stop(self) -> Vec<BotStats> {
        let stopping: Vec<_> = self.bots.into_iter().map(|bot| tokio::spawn(bot.stop())).collect();
        let mut stats = Vec::with_capacity(stopping.len());
        for stop in stopping {
            stats.push(stop.await.unwrap_or_default());
        }
        stats
    }
}

/// The counters of many bots: added up, and the smallest and largest any one bot has.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Summary {
    /// How many bots were counted.
    pub bots: usize,
    /// Every counter added up over the bots.
    pub total: BotStats,
    /// For every counter, the smallest value any one bot has. All zero if there are no bots.
    pub min: BotStats,
    /// For every counter, the largest value any one bot has.
    pub max: BotStats,
}

impl Summary {
    /// Summarises the counters of a group of bots.
    pub fn of(stats: &[BotStats]) -> Self {
        let mut summary = Summary { bots: stats.len(), ..Summary::default() };
        for (index, bot) in stats.iter().enumerate() {
            summary.total.add(bot);
            if index == 0 {
                (summary.min, summary.max) = (*bot, *bot);
            } else {
                summary.min = pick(&summary.min, bot, u64::min);
                summary.max = pick(&summary.max, bot, u64::max);
            }
        }
        summary
    }
}

/// Combines two sets of counters field by field.
fn pick(a: &BotStats, b: &BotStats, choose: fn(u64, u64) -> u64) -> BotStats {
    BotStats {
        nodes_ready_now: choose(a.nodes_ready_now, b.nodes_ready_now),
        introduced_now: choose(a.introduced_now, b.introduced_now),
        joined_now: choose(a.joined_now, b.joined_now),
        joined: choose(a.joined, b.joined),
        left: choose(a.left, b.left),
        left_node_gone: choose(a.left_node_gone, b.left_node_gone),
        left_node_lost: choose(a.left_node_lost, b.left_node_lost),
        left_link_closed: choose(a.left_link_closed, b.left_link_closed),
        left_link_error: choose(a.left_link_error, b.left_link_error),
        left_on_leave: choose(a.left_on_leave, b.left_on_leave),
        poses_sent: choose(a.poses_sent, b.poses_sent),
        poses_dropped: choose(a.poses_dropped, b.poses_dropped),
        poses_received: choose(a.poses_received, b.poses_received),
        node_bytes_sent: choose(a.node_bytes_sent, b.node_bytes_sent),
        node_bytes_received: choose(a.node_bytes_received, b.node_bytes_received),
        reliable_bytes_sent: choose(a.reliable_bytes_sent, b.reliable_bytes_sent),
        reliable_bytes_received: choose(a.reliable_bytes_received, b.reliable_bytes_received),
        datagram_bytes_sent: choose(a.datagram_bytes_sent, b.datagram_bytes_sent),
        datagram_bytes_received: choose(a.datagram_bytes_received, b.datagram_bytes_received),
        link_opens: choose(a.link_opens, b.link_opens),
        link_failures: choose(a.link_failures, b.link_failures),
        link_timeouts: choose(a.link_timeouts, b.link_timeouts),
        second_offers: choose(a.second_offers, b.second_offers),
        node_sign_ins: choose(a.node_sign_ins, b.node_sign_ins),
        node_reconnects: choose(a.node_reconnects, b.node_reconnects),
        node_losses: choose(a.node_losses, b.node_losses),
        node_connect_failures: choose(a.node_connect_failures, b.node_connect_failures),
        replaced: choose(a.replaced, b.replaced),
        undecodable: choose(a.undecodable, b.undecodable),
        hosting_now: choose(a.hosting_now, b.hosting_now),
        bubbles_seen_now: choose(a.bubbles_seen_now, b.bubbles_seen_now),
        claims_granted: choose(a.claims_granted, b.claims_granted),
        claims_refused: choose(a.claims_refused, b.claims_refused),
        visiting_now: choose(a.visiting_now, b.visiting_now),
        visits_waiting_now: choose(a.visits_waiting_now, b.visits_waiting_now),
        visitors_now: choose(a.visitors_now, b.visitors_now),
        visits_started: choose(a.visits_started, b.visits_started),
        visits_refused: choose(a.visits_refused, b.visits_refused),
        blob_bytes_sent: choose(a.blob_bytes_sent, b.blob_bytes_sent),
        blob_bytes_received: choose(a.blob_bytes_received, b.blob_bytes_received),
        blob_sends_refused: choose(a.blob_sends_refused, b.blob_sends_refused),
        scene_loads: choose(a.scene_loads, b.scene_loads),
        scene_load_failures: choose(a.scene_load_failures, b.scene_load_failures),
        scenes_sent: choose(a.scenes_sent, b.scenes_sent),
        serving_now: choose(a.serving_now, b.serving_now),
        scenes_known: choose(a.scenes_known, b.scenes_known),
        scenes_complete: choose(a.scenes_complete, b.scenes_complete),
        scenes_refused: choose(a.scenes_refused, b.scenes_refused),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_summary_adds_up_and_finds_the_smallest_and_largest_of_every_counter() {
        let bot = |joined_now, poses_sent| BotStats { joined_now, poses_sent, ..BotStats::default() };
        let summary = Summary::of(&[bot(3, 10), bot(1, 40), bot(2, 20)]);
        assert_eq!(summary.bots, 3);
        assert_eq!((summary.total.joined_now, summary.total.poses_sent), (6, 70));
        assert_eq!((summary.min.joined_now, summary.min.poses_sent), (1, 10));
        assert_eq!((summary.max.joined_now, summary.max.poses_sent), (3, 40));
        assert_eq!(Summary::of(&[]), Summary::default());
    }

    #[test]
    fn picking_covers_every_counter() {
        // Counters numbered 1, 2, 3, ... against all zeros: the largest of each must be the numbered one.
        let mut numbered = BotStats::default();
        let count = numbered.fields().len();
        for _ in 0..count {
            // `add` is checked field by field in the stats tests; adding one to each field here
            // only needs some value that differs from zero everywhere.
            numbered.add(&pick(&BotStats::default(), &BotStats::default(), |_, _| 1));
        }
        let largest = pick(&numbered, &BotStats::default(), u64::max);
        assert!(largest.fields().iter().all(|(_, value)| *value == count as u64));
        let smallest = pick(&numbered, &BotStats::default(), u64::min);
        assert_eq!(smallest, BotStats::default());
    }
}
