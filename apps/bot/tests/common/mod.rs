//! What the end-to-end tests share: a node inside the test process, bots that connect to it over
//! real WebSocket and WebRTC on 127.0.0.1, and ways to wait for something to become true.
//!
//! Nothing here sleeps to let something happen. A test waits by asking again every few
//! milliseconds until a condition holds, and fails if it has not within [`PATIENCE`].
//!
//! A test may wait for one thing a [`BotHandle`] shows and then read another, such as a list and
//! then a counter or the log: a bot shows them all in one go, so what is read later tells at least
//! of what was seen first. A bot's task has no way to show them apart (see `Shared` in the crate's
//! `stats` module, and the tests there), and `in_step.rs` reads two handles without pause to look
//! for a pair that is out of step all the same.

#![allow(dead_code)]

pub mod node_host;

use std::net::SocketAddr;
use std::path::PathBuf;
use std::time::{Duration, Instant};

use mv_bot::{Bot, BotConfig, BotEvent, BotHandle, HostPlan, LeftCause, LogEntry, Movement, NodeAddr, bot_identity};
use mv_node::{NodeHandle, NodeOptions, NodeServer, node_id};
use mv_proto::PeerKey;
use mv_proto::mv_identity::IdentityId;

/// Longer than anything should take, so that a slow machine fails nothing and a hang still ends.
pub const PATIENCE: Duration = Duration::from_secs(60);

/// How often a condition is looked at again while waiting for it.
const LOOK_EVERY: Duration = Duration::from_millis(5);

/// Starts a node on a port the system chooses.
pub async fn start_node(name: u8) -> NodeHandle {
    let options = NodeOptions::new("127.0.0.1:0".parse().unwrap(), node_id([name; 32]));
    NodeServer::bind(options).await.expect("a node binds a free port").spawn()
}

/// Starts a node on a given port, asking again until the port is free: a node that has just
/// stopped releases its port a moment after `stop` returns.
pub async fn start_node_at(addr: SocketAddr, name: u8) -> NodeHandle {
    let started = Instant::now();
    loop {
        match NodeServer::bind(NodeOptions::new(addr, node_id([name; 32]))).await {
            Ok(server) => return server.spawn(),
            Err(error) => assert!(started.elapsed() < PATIENCE, "the port never became free: {error}"),
        }
        tokio::time::sleep(LOOK_EVERY).await;
    }
}

/// How a bot reaches `node`.
pub fn addr_of(node: &NodeHandle) -> NodeAddr {
    NodeAddr { id: node.id(), url: node.url() }
}

/// The configuration of bot `index` of `seed`, standing at `at`, connected to `nodes`.
pub fn standing(nodes: &[NodeAddr], seed: u64, index: u32, at: [f32; 2]) -> BotConfig {
    let mut config = BotConfig::new(nodes.to_vec(), seed, index);
    config.movement = Movement::Stand { at };
    config
}

/// The configuration of a bot that stands at `at` and hosts a box ten metres on a side around
/// it, for `max_visitors` visitors.
pub fn hosting_at(nodes: &[NodeAddr], seed: u64, index: u32, at: [f32; 2], max_visitors: u16) -> BotConfig {
    let mut config = standing(nodes, seed, index, at);
    config.hosting = Some(HostPlan { side: [10, 10], height: [5, 5], max_visitors, ..HostPlan::default() });
    config
}

/// A host that stands at `at` and packs its block up and places it again for ever, each for about `each`,
/// and a guest that stands in the block and may ask to visit it again after 20 ms.
///
/// The node ends a visit the moment the host packs up, and lists the block gone at its next flush, a
/// quarter of a second later. A guest that asks again after 20 ms does so in between: for a block it is
/// still told of and nobody holds. The usual five seconds are there so that this does not happen.
pub async fn a_host_that_keeps_packing_up_and_a_hasty_guest(
    nodes: &[NodeAddr],
    seed: u64,
    each: Duration,
) -> (BotHandle, BotHandle) {
    let mut config = hosting_at(nodes, seed, 0, [30.0, 30.0], 16);
    let plan = config.hosting.expect("it hosts");
    config.hosting = Some(HostPlan { keep_for: Some(each), packed_for: each, ..plan });
    let host = start(config).await;
    let mut config = standing(nodes, seed, 1, [28.0, 30.0]);
    config.client.visit_retry_ms = 20;
    (host, start(config).await)
}

/// Starts a bot.
pub async fn start(config: BotConfig) -> BotHandle {
    Bot::spawn(config).await.expect("a bot binds a UDP socket")
}

/// The device key and identity bot `index` of `seed` must have, derived here and not asked of the
/// bot.
pub fn expected(seed: u64, index: u32) -> (PeerKey, IdentityId) {
    let identity = bot_identity(seed, index, 0);
    (identity.key.public(), identity.id())
}

/// Waits until `done` returns true and returns how long that took. Panics with `what` and
/// whatever `describe` says if it has not within [`PATIENCE`].
pub async fn until(what: &str, mut done: impl FnMut() -> bool, describe: impl Fn() -> String) -> Duration {
    let started = Instant::now();
    loop {
        if done() {
            return started.elapsed();
        }
        assert!(started.elapsed() < PATIENCE, "gave up waiting until {what}\n{}", describe());
        tokio::time::sleep(LOOK_EVERY).await;
    }
}

/// Keeps checking that `holds` stays true for `period`. Panics with `what` the moment it does
/// not.
pub async fn stays(what: &str, period: Duration, mut holds: impl FnMut() -> bool, describe: impl Fn() -> String) {
    let started = Instant::now();
    while started.elapsed() < period {
        assert!(holds(), "it did not stay true that {what}\n{}", describe());
        tokio::time::sleep(LOOK_EVERY).await;
    }
}

/// One line per bot: what it counts, whom it has joined, and what it hosts, sees and visits.
pub fn describe(bots: &[&BotHandle]) -> String {
    bots.iter()
        .map(|bot| {
            let stats = bot.stats();
            let joined: Vec<String> = bot.joined().iter().map(|peer| short(&peer.peer)).collect();
            let visits: Vec<String> =
                bot.visits().iter().map(|visit| format!("{} {:?}", short(&visit.host), visit.status)).collect();
            let visitors: Vec<String> = bot.visitors().iter().map(short).collect();
            format!(
                "bot {} {}: nodes ready {} introduced {} joined {:?} opens {} failures {} timeouts {} second offers {} \
                 left {} sign-ins {} losses {} connect failures {} | hosting {:?} sees {} blocks | visits {:?} \
                 started {} refused {} | visitors {:?}\n",
                bot.index(),
                short(&bot.key()),
                stats.nodes_ready_now,
                stats.introduced_now,
                joined,
                stats.link_opens,
                stats.link_failures,
                stats.link_timeouts,
                stats.second_offers,
                stats.left,
                stats.node_sign_ins,
                stats.node_losses,
                stats.node_connect_failures,
                bot.hosting(),
                stats.blocks_seen_now,
                visits,
                stats.visits_started,
                stats.visits_refused,
                visitors,
            )
        })
        .collect()
}

/// The first four bytes of a key, in hex.
pub fn short(key: &PeerKey) -> String {
    key.0.0[..4].iter().map(|byte| format!("{byte:02x}")).collect()
}

/// Whether `bot` has exactly `others` joined, each with the identity its certificate must prove.
pub fn has_joined_exactly(bot: &BotHandle, others: &[(PeerKey, IdentityId)]) -> bool {
    let joined = bot.joined();
    joined.len() == others.len()
        && others
            .iter()
            .all(|(key, identity)| joined.iter().any(|peer| peer.peer == *key && peer.identity == Some(*identity)))
}

/// Whether every bot has joined every other one, and nobody else.
pub fn all_joined_each_other(bots: &[&BotHandle]) -> bool {
    bots.iter().all(|bot| {
        let others: Vec<_> =
            bots.iter().filter(|other| other.key() != bot.key()).map(|other| (other.key(), other.identity())).collect();
        has_joined_exactly(bot, &others)
    })
}

/// The log entries of `bot` from `since` on.
pub fn log_since(bot: &BotHandle, since: Instant) -> Vec<LogEntry> {
    bot.log().into_iter().filter(|entry| entry.at >= since).collect()
}

/// When, from `since` on, `bot` first saw `peer` leave, and why.
pub fn left_after(bot: &BotHandle, peer: PeerKey, since: Instant) -> Option<(Duration, LeftCause)> {
    log_since(bot, since).into_iter().find_map(|entry| match entry.event {
        BotEvent::PeerLeft { peer: who, cause } if who == peer => Some((entry.at - since, cause)),
        _ => None,
    })
}

/// When, from `since` on, `bot` first saw `peer` join.
pub fn joined_after(bot: &BotHandle, peer: PeerKey, since: Instant) -> Option<Duration> {
    log_since(bot, since).into_iter().find_map(|entry| match entry.event {
        BotEvent::PeerJoined { peer: who, .. } if who == peer => Some(entry.at - since),
        _ => None,
    })
}

/// Milliseconds, for printing.
pub fn ms(duration: Duration) -> String {
    format!("{:.0} ms", duration.as_secs_f64() * 1000.0)
}

/// A block folder of a test's own, empty at first and removed when the test is over. It lies under the
/// build's folder for test files, so nothing is left elsewhere on the machine.
pub struct Folder(PathBuf);

impl Folder {
    /// A new, empty folder. `name` is the test's own: two tests that run at once must not share one.
    pub fn new(name: &str) -> Folder {
        let dir = PathBuf::from(env!("CARGO_TARGET_TMPDIR")).join(format!("block-{name}"));
        // A run that was killed may have left one behind.
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).expect("a folder for the test can be made");
        Folder(dir)
    }

    /// Where the folder is.
    pub fn path(&self) -> PathBuf {
        self.0.clone()
    }

    /// Writes a file of the folder, making the folders on the way to it.
    ///
    /// The file is written under another name and then renamed, so a host that reads the folder at that
    /// moment sees the old file or the new one and never half of it. A test can then say exactly how
    /// often a folder failed to load.
    pub fn write(&self, file: &str, bytes: &[u8]) {
        let path = self.0.join(file);
        std::fs::create_dir_all(path.parent().expect("a file lies in a folder")).expect("its folder can be made");
        let unfinished = path.with_extension("unfinished");
        std::fs::write(&unfinished, bytes).expect("the file can be written");
        std::fs::rename(unfinished, path).expect("the file can be given its name");
    }

    /// Removes a file of the folder.
    pub fn remove(&self, file: &str) {
        std::fs::remove_file(self.0.join(file)).expect("the file can be removed");
    }
}

impl Drop for Folder {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

/// `len` bytes that follow from `seed` and never repeat, so that no two chunks of them are alike and a
/// chunk put in the wrong place cannot pass for the right one.
pub fn noise(seed: u64, len: usize) -> Vec<u8> {
    let mut state = seed.wrapping_mul(0x9e37_79b9_7f4a_7c15) | 1;
    let mut bytes = Vec::with_capacity(len + 8);
    while bytes.len() < len {
        state ^= state << 13;
        state ^= state >> 7;
        state ^= state << 17;
        bytes.extend_from_slice(&state.to_le_bytes());
    }
    bytes.truncate(len);
    bytes
}
