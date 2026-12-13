//! What the end-to-end tests share: a node inside the test process, bots that connect to it over
//! real WebSocket and WebRTC on 127.0.0.1, and ways to wait for something to become true.
//!
//! Nothing here sleeps to let something happen. A test waits by asking again every few
//! milliseconds until a condition holds, and fails if it has not within [`PATIENCE`].

#![allow(dead_code)]

use std::net::SocketAddr;
use std::time::{Duration, Instant};

use mv_bot::{Bot, BotConfig, BotEvent, BotHandle, LeftCause, LogEntry, Movement, NodeAddr, bot_identity};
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

/// One line per bot: what it counts and whom it has joined.
pub fn describe(bots: &[&BotHandle]) -> String {
    bots.iter()
        .map(|bot| {
            let stats = bot.stats();
            let joined: Vec<String> = bot.joined().iter().map(|peer| short(&peer.peer)).collect();
            format!(
                "bot {} {}: nodes ready {} introduced {} joined {:?} opens {} failures {} timeouts {} second offers {} \
                 left {} sign-ins {} losses {} connect failures {}\n",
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
