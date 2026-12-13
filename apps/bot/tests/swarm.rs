//! A hundred bots in one process against one node, over real sockets on 127.0.0.1.
//!
//! Numbers printed with `--nocapture` are measurements, not limits.

mod common;

use std::collections::BTreeSet;
use std::time::{Duration, Instant};

use common::*;
use mv_bot::{BotConfig, BotHandle, Movement, Summary, Swarm};
use mv_interest::{InterestConfig, distance};

const BOTS: u32 = 100;
const SQUARE: f32 = 200.0;

/// Processor time this process has used so far, in seconds, where the system says (Linux).
fn cpu_seconds() -> Option<f64> {
    let stat = std::fs::read_to_string("/proc/self/stat").ok()?;
    let mut fields = stat.rsplit_once(')')?.1.split_whitespace();
    let user: f64 = fields.nth(11)?.parse().ok()?;
    let system: f64 = fields.next()?.parse().ok()?;
    Some((user + system) / 100.0)
}

/// For every bot, how many others stand within `reach` metres of it.
fn neighbours(bots: &[BotHandle], reach: f32) -> Vec<usize> {
    let positions: Vec<[f32; 3]> = bots.iter().map(BotHandle::position).collect();
    positions.iter().map(|a| positions.iter().filter(|b| distance(*a, **b) <= reach).count() - 1).collect()
}

/// Whether every bot is signed in and joined to every peer it is introduced to.
fn all_joined(bots: &[BotHandle]) -> bool {
    bots.iter().all(|bot| {
        let peers = bot.peers();
        bot.stats().nodes_ready_now == 1 && !peers.is_empty() && peers.iter().all(|peer| peer.joined)
    })
}

/// Whether, on top of that, every bot holds a pose of every peer.
fn settled(bots: &[BotHandle]) -> bool {
    all_joined(bots) && bots.iter().all(|bot| bot.peers().iter().all(|peer| peer.pose.is_some()))
}

fn summary_line(what: &str, summary: &Summary) -> String {
    let total = &summary.total;
    format!(
        "{what}: nodes ready {} introduced {} joined {} (per bot {}..{}) link opens {} failures {} timeouts {} second \
         offers {} left {} poses dropped {}",
        total.nodes_ready_now,
        total.introduced_now,
        total.joined_now,
        summary.min.joined_now,
        summary.max.joined_now,
        total.link_opens,
        total.link_failures,
        total.link_timeouts,
        total.second_offers,
        total.left,
        total.poses_dropped,
    )
}

#[tokio::test(flavor = "multi_thread")]
async fn a_hundred_bots_in_one_process_join_whom_their_positions_imply() {
    let interest = InterestConfig::default();
    let node = start_node(20).await;
    let nodes = [addr_of(&node)];
    // A speed of nothing: each bot stands at its own random point of the square, so that who should join
    // whom can be worked out exactly.
    let standing_still = Movement::RandomWalk { center: [0.0, 0.0], size: SQUARE, speed: 0.0 };
    let configs =
        (0..BOTS).map(|index| BotConfig { movement: standing_still, ..BotConfig::new(nodes.to_vec(), 2000, index) });

    let started = Instant::now();
    let cpu_at_start = cpu_seconds();
    let swarm = Swarm::spawn(configs).await.expect("a hundred bots start");
    let spawned = started.elapsed();
    let bots = swarm.bots();
    let describe_swarm = || summary_line("swarm", &swarm.summary());

    until("every bot has signed in", || swarm.summary().total.node_sign_ins == u64::from(BOTS), describe_swarm).await;
    let signed_in = started.elapsed();
    assert_eq!(node.counters().now.sessions, BOTS as usize);

    // Settled means every introduced peer is joined and has sent a pose, for every bot, and stays so.
    until("every bot has joined everyone it is introduced to", || all_joined(bots), describe_swarm).await;
    let joined_after = started.elapsed();
    until("every bot has a pose of everyone it has joined", || settled(bots), describe_swarm).await;
    let settled_after = started.elapsed();
    stays("the swarm stays settled", Duration::from_secs(1), || settled(bots), describe_swarm).await;
    let cpu_settled = cpu_seconds();
    println!(
        "{BOTS} bots: started in {}, all signed in after {}, all joined after {}, a pose from everyone after {}",
        ms(spawned),
        ms(signed_in),
        ms(joined_after),
        ms(settled_after)
    );
    println!("{}", summary_line("standing", &swarm.summary()));

    // What the positions imply. A bot wants its 32 nearest within 128 m and selects each of them that grants
    // it, and a bot grants everyone who wants it up to the cap of 64 observers. So a bot selects exactly as
    // many as it wants, less only those in reach that are full and do not send to it.
    let in_reach = neighbours(bots, interest.enter_distance);
    let keys: Vec<_> = bots.iter().map(BotHandle::key).collect();
    let observers: Vec<usize> = bots.iter().map(|bot| bot.peers().iter().filter(|peer| peer.send).count()).collect();
    let mut links = BTreeSet::new();
    let mut refused = 0;
    for (index, bot) in bots.iter().enumerate() {
        let peers = bot.peers();
        let selected = peers.iter().filter(|peer| peer.receive).count();
        let wanted = in_reach[index].min(interest.max_selected);
        let full_and_not_sending = (0..bots.len())
            .filter(|&other| other != index && observers[other] == interest.max_observers)
            .filter(|&other| distance(bot.position(), bots[other].position()) <= interest.enter_distance)
            .filter(|&other| !peers.iter().any(|peer| peer.peer == keys[other] && peer.receive))
            .count();
        assert!(observers[index] <= interest.max_observers, "bot {index} sends to {} peers", observers[index]);
        assert!(selected <= wanted, "bot {index} selects {selected}, more than the {wanted} it can want");
        assert!(
            wanted - selected <= full_and_not_sending,
            "bot {index} selects {selected} of {wanted}, and only {full_and_not_sending} in reach are full"
        );
        refused += wanted - selected;
        assert_eq!(bot.stats().joined_now as usize, peers.len());
        assert!(peers.len() <= interest.max_selected + interest.max_observers);
        for peer in &peers {
            let other = keys.iter().position(|key| *key == peer.peer).expect("a peer is one of the swarm");
            let apart = distance(bot.position(), bots[other].position());
            assert!(apart <= interest.enter_distance, "bots {index} and {other} are {apart} m apart yet introduced");
            // The pose a bot holds of a peer is where that peer really stands.
            assert_eq!(peer.pose.unwrap().position, bots[other].position());
            assert_eq!(peer.identity, Some(bots[other].identity()));
            // What one side receives the other sends.
            let mirror =
                bots[other].peers().into_iter().find(|back| back.peer == keys[index]).expect("links are mutual");
            assert_eq!((peer.receive, peer.send), (mirror.send, mirror.receive));
            links.insert((index.min(other), index.max(other)));
        }
    }
    let standing = swarm.summary();
    assert_eq!(standing.total.joined_now as usize, links.len() * 2);
    assert_eq!(standing.total.left, 0);
    assert_eq!(standing.total.undecodable, 0);
    assert_eq!(standing.total.node_losses, 0);
    println!(
        "{} links; within 128 m of a bot: {}..{} others; joined per bot {}..{}; observers per bot {}..{}; {refused} \
         selections refused by a full peer",
        links.len(),
        in_reach.iter().min().unwrap(),
        in_reach.iter().max().unwrap(),
        standing.min.joined_now,
        standing.max.joined_now,
        observers.iter().min().unwrap(),
        observers.iter().max().unwrap(),
    );

    // Then everybody walks, and the introductions churn.
    let walking = Movement::RandomWalk { center: [0.0, 0.0], size: SQUARE, speed: 1.4 };
    bots.iter().for_each(|bot| bot.set_movement(walking));
    let (walk_started, before) = (Instant::now(), swarm.summary().total);
    until("ten seconds of walking have passed", || walk_started.elapsed() >= Duration::from_secs(10), String::new)
        .await;
    let (seconds, after) = (walk_started.elapsed().as_secs_f64(), swarm.summary());
    println!("{}", summary_line("walking", &after));
    let per_bot_per_second = |now: u64, then: u64| (now - then) as f64 / seconds / f64::from(BOTS);
    println!(
        "walking, per bot per second: poses out {:.1} in {:.1}; bytes out: node {:.0} reliable {:.0} datagram {:.0}; \
         bytes in: node {:.0} reliable {:.0} datagram {:.0}",
        per_bot_per_second(after.total.poses_sent, before.poses_sent),
        per_bot_per_second(after.total.poses_received, before.poses_received),
        per_bot_per_second(after.total.node_bytes_sent, before.node_bytes_sent),
        per_bot_per_second(after.total.reliable_bytes_sent, before.reliable_bytes_sent),
        per_bot_per_second(after.total.datagram_bytes_sent, before.datagram_bytes_sent),
        per_bot_per_second(after.total.node_bytes_received, before.node_bytes_received),
        per_bot_per_second(after.total.reliable_bytes_received, before.reliable_bytes_received),
        per_bot_per_second(after.total.datagram_bytes_received, before.datagram_bytes_received),
    );
    if let (Some(start), Some(settled), Some(end)) = (cpu_at_start, cpu_settled, cpu_seconds()) {
        println!(
            "processor time: {:.1} s to start and settle, then {:.0}% of one core while walking ({:.2}% per bot)",
            settled - start,
            (end - settled) / (seconds + 1.0) * 100.0,
            (end - settled) / (seconds + 1.0) * 100.0 / f64::from(BOTS)
        );
    }

    // Still all there, still joined to nearly everyone introduced (a few links are always just opening), and
    // nobody joined to someone out of range.
    assert_eq!(after.total.nodes_ready_now, u64::from(BOTS));
    assert_eq!(after.total.node_losses, 0);
    assert_eq!(after.total.undecodable, 0);
    assert!(after.total.joined_now * 100 >= after.total.introduced_now * 95, "{}", summary_line("walking", &after));
    assert!(after.total.poses_received * 100 >= after.total.poses_sent * 95, "poses are lost on the way");
    let near = neighbours(bots, 100.0);
    for (index, bot) in bots.iter().enumerate() {
        let joined = bot.joined();
        // Fewer than expected only by the few that are just being introduced.
        assert!(joined.len() + 3 >= near[index].min(interest.max_selected), "bot {index} joined {}", joined.len());
        for peer in &joined {
            let other = keys.iter().position(|key| *key == peer.peer).unwrap();
            let apart = distance(bot.position(), bots[other].position());
            assert!(apart <= interest.leave_distance + 6.0, "bots {index} and {other} are {apart} m apart yet joined");
        }
    }

    let stopping = Instant::now();
    let last = Summary::of(&swarm.stop().await);
    println!("all left in {}", ms(stopping.elapsed()));
    assert_eq!(last.total.joined_now, 0);
    assert_eq!(last.total.left, last.total.joined);
    until("the node has no session left", || node.counters().now.sessions == 0, String::new).await;
}
