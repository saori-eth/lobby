//! The whole stack over real sockets on 127.0.0.1: a node inside the test process, and bots that
//! sign in over WebSocket and reach each other over WebRTC.
//!
//! Times printed with `--nocapture` are measurements, not limits. The only limit is the patience
//! in `common`.

mod common;

use std::net::SocketAddr;
use std::time::{Duration, Instant};

use common::*;
use mv_bot::{BotConfig, BotEvent, BotHandle, HostPlan, LeftCause, Movement, NodeAddr, Vanish};
use mv_client_core::{NodeLostReason, VisitStatus, VisitView};
use mv_node::{NodeHandle, NodeOptions, NodeServer, node_id};
use mv_proto::{Block, BlockBounds, Cell, ClaimRefusal, NodeId, VisitRefusal, cell_owner};

/// Three bots standing a few metres apart, all joined to each other.
async fn three_joined(nodes: &[mv_bot::NodeAddr], seed: u64) -> Vec<BotHandle> {
    let mut bots = Vec::new();
    for index in 0..3 {
        bots.push(start(standing(nodes, seed, index, [index as f32 * 3.0, 0.0])).await);
    }
    let all: Vec<&BotHandle> = bots.iter().collect();
    until("three bots have joined each other", || all_joined_each_other(&all), || describe(&all)).await;
    bots
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn two_bots_near_each_other_join_prove_who_they_are_and_send_poses_fast_while_they_move() {
    let node = start_node(1).await;
    let nodes = [addr_of(&node)];
    let started = Instant::now();
    let alice = start(standing(&nodes, 100, 0, [0.0, 0.0])).await;
    let bob = start(standing(&nodes, 100, 1, [3.0, 4.0])).await;
    let both = [&alice, &bob];

    // The handles say who the bots are; the test works it out again from the seed alone.
    let (alice_is, bob_is) = (expected(100, 0), expected(100, 1));
    assert_eq!((alice.key(), alice.identity()), alice_is);
    assert_eq!((bob.key(), bob.identity()), bob_is);
    assert_ne!(alice_is.1, bob_is.1);

    until(
        "each has joined the other with its proven identity",
        || has_joined_exactly(&alice, &[bob_is]) && has_joined_exactly(&bob, &[alice_is]),
        || describe(&both),
    )
    .await;
    println!("two bots joined each other {} after starting", ms(started.elapsed()));

    // Each is selected for the other, and sees where the other stands.
    until(
        "each has the other's pose",
        || alice.joined()[0].pose.is_some() && bob.joined()[0].pose.is_some(),
        || describe(&both),
    )
    .await;
    let seen = Instant::now();
    let (sees_bob, sees_alice) = (alice.joined().remove(0), bob.joined().remove(0));
    assert!(sees_bob.receive && sees_bob.send && sees_alice.receive && sees_alice.send);
    let pose = sees_bob.pose.unwrap();
    assert_eq!(pose.position, [3.0, 0.0, 4.0]);
    assert_eq!(pose.head.position, [3.0, mv_bot::HEAD_HEIGHT, 4.0]);
    assert_eq!(sees_alice.pose.unwrap().position, [0.0, 0.0, 0.0]);

    // 5 m apart is the fast tier: a pose every 125 ms from alice, who sets out, and one a second from
    // bob, who goes on standing (`mv_client_core`, *Standing still*). Bob goes quiet some time after the
    // two joined, however long that took. Count over a few seconds, both ways.
    alice.set_movement(Movement::RandomWalk { center: [0.0, 0.0], size: 4.0, speed: 1.4 });
    until("bob has been seen to stand for a second", || seen.elapsed() >= Duration::from_secs(1), String::new).await;
    let (from, at) = ((alice.stats(), bob.stats()), Instant::now());
    until("three seconds of poses have been counted", || at.elapsed() >= Duration::from_secs(3), String::new).await;
    let (to, seconds) = ((alice.stats(), bob.stats()), at.elapsed().as_secs_f64());
    let rates = [
        ("alice sends", (to.0.poses_sent - from.0.poses_sent) as f64 / seconds, 5.0..=8.5),
        ("bob receives", (to.1.poses_received - from.1.poses_received) as f64 / seconds, 5.0..=8.5),
        ("bob sends", (to.1.poses_sent - from.1.poses_sent) as f64 / seconds, 0.3..=1.5),
        ("alice receives", (to.0.poses_received - from.0.poses_received) as f64 / seconds, 0.3..=1.5),
    ];
    println!("poses per second: {rates:?}");
    for (who, rate, expected) in rates {
        // The next tier down is 4 a second, so anything well above that is the fast tier. A loaded machine
        // sends each pose a little late and so falls a little short of 8.
        assert!(expected.contains(&rate), "{who} {rate:.2} poses per second, expected {expected:?}");
    }

    let (alice, bob) = (alice.stats(), bob.stats());
    assert_eq!((alice.left, bob.left), (0, 0));
    assert_eq!((alice.link_opens, bob.link_opens), (1, 1), "one link, opened once from each side");
    assert_eq!((alice.link_failures, bob.link_failures), (0, 0));
    assert_eq!((alice.undecodable, bob.undecodable), (0, 0));
    assert_eq!((alice.poses_dropped, bob.poses_dropped), (0, 0));
    assert!(alice.reliable_bytes_sent > 5_000, "the hello carries a certificate of over 5 KB");
    assert_eq!(alice.reliable_bytes_sent, bob.reliable_bytes_received);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn twelve_bots_in_a_small_area_all_join_each_other() {
    let node = start_node(2).await;
    let nodes = [addr_of(&node)];
    let started = Instant::now();
    let mut bots = Vec::new();
    for index in 0..12 {
        let mut config = standing(&nodes, 200, index, [0.0, 0.0]);
        config.movement = Movement::RandomWalk { center: [0.0, 0.0], size: 10.0, speed: 1.4 };
        bots.push(start(config).await);
    }
    let all: Vec<&BotHandle> = bots.iter().collect();
    until("twelve bots have joined each other", || all_joined_each_other(&all), || describe(&all)).await;
    println!("twelve bots all joined each other {} after starting", ms(started.elapsed()));

    for bot in &bots {
        let stats = bot.stats();
        assert_eq!(stats.joined_now, 11);
        assert_eq!(stats.introduced_now, 11);
        assert_eq!(stats.left, 0, "nobody left on the way");
        assert_eq!(stats.link_failures, 0, "every link opened at the first attempt");
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn two_groups_a_kilometre_apart_join_within_their_group_and_never_across() {
    let node = start_node(3).await;
    let nodes = [addr_of(&node)];
    let mut near = Vec::new();
    let mut far = Vec::new();
    for index in 0..4 {
        near.push(start(standing(&nodes, 300, index, [index as f32 * 2.0, 0.0])).await);
        far.push(start(standing(&nodes, 300, 4 + index, [1000.0, index as f32 * 2.0])).await);
    }
    let (near, far): (Vec<&BotHandle>, Vec<&BotHandle>) = (near.iter().collect(), far.iter().collect());
    let everyone: Vec<&BotHandle> = near.iter().chain(&far).copied().collect();
    let settled = || all_joined_each_other(&near) && all_joined_each_other(&far);
    until("each group has joined within itself", settled, || describe(&everyone)).await;

    // Nothing more may come: for a while, every bot stays introduced to its own group only.
    let within_groups =
        || everyone.iter().all(|bot| bot.stats().introduced_now == 3 && bot.peers().len() == 3) && settled();
    stays("each bot knows only its own group", Duration::from_secs(2), within_groups, || describe(&everyone)).await;

    // And nothing ever did: no bot opened a link to anyone but its three neighbours.
    for bot in &everyone {
        assert_eq!(bot.stats().link_opens, 3);
        let group = if near.iter().any(|other| other.key() == bot.key()) { &near } else { &far };
        for entry in bot.log() {
            if let BotEvent::PeerJoined { peer, .. } = entry.event {
                assert!(group.iter().any(|other| other.key() == peer), "a bot joined a peer of the other group");
            }
        }
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_bot_that_walks_out_of_range_is_left_and_rejoins_when_it_returns() {
    let node = start_node(4).await;
    let nodes = [addr_of(&node)];
    let bots = three_joined(&nodes, 400).await;
    let (walker, home) = (&bots[2], [&bots[0], &bots[1]]);
    let all: Vec<&BotHandle> = bots.iter().collect();

    // Out to 400 m, well beyond the 144 m at which the node lets go. Fast, to keep the test short.
    let set_off = Instant::now();
    walker.set_movement(Movement::WalkTo { to: [400.0, 0.0], speed: 80.0 });
    until(
        "the walker and the others have left each other",
        || {
            walker.stats().joined_now == 0
                && home.iter().all(|bot| !bot.joined().iter().any(|p| p.peer == walker.key()))
        },
        || describe(&all),
    )
    .await;
    for bot in home {
        let (after, cause) = left_after(bot, walker.key(), set_off).expect("the log has the leave");
        let (_, walkers) = left_after(walker, bot.key(), set_off).expect("the walker's log has the leave");
        println!("bot {} saw the walker leave {} after it set off ({cause:?})", bot.index(), ms(after));
        // The node lists each as gone to the other in the same flush. Whichever of the two acts on that
        // first closes the link, and the other may hear of the closed link before it reads the node's word.
        // So one of them at least left because the node said so, and the other for that or for the link.
        let causes = [cause, walkers];
        assert!(causes.contains(&LeftCause::NodeGone), "the node listed neither as gone: {causes:?}");
        assert!(causes.iter().all(|cause| matches!(cause, LeftCause::NodeGone | LeftCause::LinkClosed)), "{causes:?}");
        assert_eq!(bot.stats().joined_now, 1, "the two that stayed are still joined");
    }
    until(
        "the walker has arrived far away and is introduced to nobody",
        || walker.position()[0] == 400.0 && walker.stats().introduced_now == 0,
        || describe(&all),
    )
    .await;

    let turned = Instant::now();
    walker.set_movement(Movement::WalkTo { to: [6.0, 0.0], speed: 80.0 });
    until("everyone has joined everyone again", || all_joined_each_other(&all), || describe(&all)).await;
    println!("all three were joined again {} after the walker turned back", ms(turned.elapsed()));
    for bot in &all {
        assert_eq!(bot.stats().link_failures, 0);
    }
    assert_eq!(walker.stats().joined, 4, "two joins at the start and two on returning");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_bot_whose_task_is_aborted_is_seen_leaving_at_once_through_its_links() {
    let node = start_node(5).await;
    let nodes = [addr_of(&node)];
    let mut bots = three_joined(&nodes, 500).await;
    let gone = bots.pop().unwrap();
    let gone_key = gone.key();
    let all: Vec<&BotHandle> = bots.iter().collect();

    // Dropping the bot drops its sockets. `mv-rtc` says goodbye on every link as it is dropped, and the node
    // sees the connection close.
    let at = Instant::now();
    gone.abort().await;
    until("both remaining bots saw it leave", || all.iter().all(|bot| bot.stats().left == 1), || describe(&all)).await;
    for bot in &all {
        let (after, cause) = left_after(bot, gone_key, at).unwrap();
        println!("aborted task: bot {} saw the peer leave after {} ({cause:?})", bot.index(), ms(after));
        assert!(matches!(cause, LeftCause::LinkClosed | LeftCause::NodeGone));
    }
    until(
        "the node has told both that it is gone",
        || all.iter().all(|bot| bot.stats().introduced_now == 1),
        || describe(&all),
    )
    .await;
    assert!(all_joined_each_other(&all));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_bot_that_is_killed_is_seen_leaving_when_the_node_notices_its_connection_close() {
    let node = start_node(6).await;
    let nodes = [addr_of(&node)];
    let mut bots = three_joined(&nodes, 600).await;
    let gone = bots.pop().unwrap();
    let gone_key = gone.key();
    let all: Vec<&BotHandle> = bots.iter().collect();

    // No goodbye on the links: the peers' only news is the node's, which sees the connection close.
    let at = Instant::now();
    gone.vanish(Vanish::Killed).await;
    until("both remaining bots saw it leave", || all.iter().all(|bot| bot.stats().left == 1), || describe(&all)).await;
    for bot in &all {
        let (after, cause) = left_after(bot, gone_key, at).unwrap();
        println!("killed: bot {} saw the peer leave after {} ({cause:?})", bot.index(), ms(after));
        assert_eq!(cause, LeftCause::NodeGone);
        assert!(after < Duration::from_secs(5), "the node's flush interval, not a timeout, bounds this");
        assert_eq!(bot.stats().introduced_now, 1);
    }
    assert!(all_joined_each_other(&all));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_bot_that_falls_silent_is_seen_leaving_when_its_session_at_the_node_expires() {
    let node = start_node(7).await;
    let nodes = [addr_of(&node)];
    let mut bots = three_joined(&nodes, 700).await;
    let gone = bots.pop().unwrap();
    let gone_key = gone.key();
    let all: Vec<&BotHandle> = bots.iter().collect();

    // Nothing is closed and nothing more is sent: the node's connection to the bot stays open, and so, as far
    // as anyone can tell, do the links.
    let at = Instant::now();
    gone.vanish(Vanish::Silent).await;
    until("both remaining bots saw it leave", || all.iter().all(|bot| bot.stats().left == 1), || describe(&all)).await;
    for bot in &all {
        let (after, cause) = left_after(bot, gone_key, at).unwrap();
        println!("silent: bot {} saw the peer leave after {} ({cause:?})", bot.index(), ms(after));
        // The session lasts 10 s from the last announce, and a still bot announces every 1.6 s. The link
        // itself would be found dead only after about 25 s.
        assert_eq!(cause, LeftCause::NodeGone, "the node's session expiry came first");
        assert!(after > Duration::from_secs(7) && after < Duration::from_secs(15), "after {after:?}");
        assert_eq!(bot.stats().introduced_now, 1);
    }
    assert!(all_joined_each_other(&all));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_bot_that_restarts_with_the_same_keys_is_rejoined_by_everyone() {
    let node = start_node(8).await;
    let nodes = [addr_of(&node)];
    let mut bots = three_joined(&nodes, 800).await;
    let old = bots.pop().unwrap();
    let (key, identity) = (old.key(), old.identity());

    // The old one falls silent, so the others still hold their links to it when the new one arrives.
    old.vanish(Vanish::Silent).await;
    let at = Instant::now();
    bots.push(start(standing(&nodes, 800, 2, [6.0, 0.0])).await);
    let all: Vec<&BotHandle> = bots.iter().collect();
    let (reborn, others) = (all[2], [all[0], all[1]]);
    assert_eq!((reborn.key(), reborn.identity()), (key, identity), "the same seeds give the same bot");
    assert_ne!(reborn.rtc_addr(), "0.0.0.0:0".parse().unwrap());

    until(
        "the others have left the old one and joined the new one, and it has joined them",
        || {
            others.iter().all(|bot| bot.stats().left == 1 && bot.stats().joined == 3)
                && reborn.stats().joined_now == 2
                && all_joined_each_other(&all)
        },
        || describe(&all),
    )
    .await;
    println!("restart: everyone was joined again {} after the new bot started", ms(at.elapsed()));
    for bot in others {
        let (left, cause) = left_after(bot, key, at).unwrap();
        let joined = joined_after(bot, key, at).unwrap();
        println!(
            "restart: bot {} left the old link after {} ({cause:?}), joined the new after {}",
            bot.index(),
            ms(left),
            ms(joined)
        );
        assert_eq!(cause, LeftCause::NodeGone, "the node said the old session was gone before it listed the new");
        assert!(left <= joined);
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn bots_reconnect_to_a_node_that_restarts_on_the_same_port_and_join_each_other_again() {
    let node = start_node(9).await;
    let (addr, nodes) = (node.local_addr(), [addr_of(&node)]);
    let bots = three_joined(&nodes, 900).await;
    let all: Vec<&BotHandle> = bots.iter().collect();

    let stopped = Instant::now();
    node.stop().await;
    // With its only node gone a bot knows of no peer, so it closes its links.
    until(
        "every bot has lost the node and with it its peers",
        || all.iter().all(|bot| bot.stats().node_losses == 1 && bot.stats().left == 2),
        || describe(&all),
    )
    .await;
    for bot in &all {
        let log = log_since(bot, stopped);
        let lost = log.iter().find_map(|entry| match entry.event {
            BotEvent::NodeLost { reason, .. } => Some((entry.at - stopped, reason)),
            _ => None,
        });
        let (after, reason) = lost.expect("the log has the loss");
        assert_eq!(reason, NodeLostReason::Disconnected);
        let causes: Vec<LeftCause> = log
            .iter()
            .filter_map(|entry| match entry.event {
                BotEvent::PeerLeft { cause, .. } => Some(cause),
                _ => None,
            })
            .collect();
        println!("node stopped: bot {} lost it after {} and its peers left with {causes:?}", bot.index(), ms(after));
        // The links were torn down, not kept. A bot hears of it from its own lost connection, or a moment
        // earlier from a peer that lost the node first and closed the link from its end.
        assert_eq!(causes.len(), 2);
        assert!(causes.iter().all(|cause| matches!(cause, LeftCause::NodeLost | LeftCause::LinkClosed)), "{causes:?}");
        assert_eq!(bot.stats().introduced_now, 0);
    }

    // The same name on the same port: a node holds nothing worth keeping, so a new one will do.
    let restarted = Instant::now();
    let node = start_node_at(addr, 9).await;
    until(
        "every bot signed in again and joined the others again",
        || all.iter().all(|bot| bot.stats().node_reconnects == 1) && all_joined_each_other(&all),
        || describe(&all),
    )
    .await;
    println!(
        "node restarted: all three were joined again {} after the new node started, {} after the old one stopped",
        ms(restarted.elapsed()),
        ms(stopped.elapsed())
    );
    for bot in &all {
        let stats = bot.stats();
        assert_eq!((stats.node_sign_ins, stats.node_reconnects, stats.joined), (2, 1, 4));
        assert_eq!(stats.replaced, 0);
    }
    assert_eq!(node.counters().now.sessions, 3);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn with_two_nodes_stopping_one_changes_nothing_for_the_bots() {
    // The second node runs from the start, and the three join through it alone: the first has an address, but
    // nothing listens there yet. That is how the test knows that the second node lists everybody to
    // everybody when the first is stopped further down. A bot that is merely signed in to a node may not have
    // been told anything by it yet, and would then lose its peers with the other node.
    let second = start_node(11).await;
    let reserved = tokio::net::TcpSocket::new_v4().unwrap();
    reserved.bind("127.0.0.1:0".parse().unwrap()).unwrap();
    let addr = reserved.local_addr().unwrap();
    let nodes = [NodeAddr { id: node_id([10; 32]), url: format!("ws://{addr}") }, addr_of(&second)];
    let mut bots = three_joined(&nodes, 1000).await;
    drop(reserved);
    let first = start_node_at(addr, 10).await;
    {
        let all: Vec<&BotHandle> = bots.iter().collect();
        until(
            "every bot is signed in to both nodes",
            || all.iter().all(|bot| bot.stats().nodes_ready_now == 2),
            || describe(&all),
        )
        .await;
        for bot in &all {
            assert_eq!(bot.stats().link_opens, 2, "two nodes listing a peer still make one link");
        }

        // The first node is the one signalling goes through while both are up.
        let before: Vec<_> = all.iter().map(|bot| bot.stats()).collect();
        first.stop().await;
        until("every bot has noticed", || all.iter().all(|bot| bot.stats().nodes_ready_now == 1), || describe(&all))
            .await;
        let unchanged = || {
            all_joined_each_other(&all)
                && all.iter().all(|bot| {
                    let stats = bot.stats();
                    stats.left == 0 && stats.joined == 2 && stats.link_opens == 2 && stats.introduced_now == 2
                })
        };
        stays("nobody left and no link was reopened", Duration::from_secs(3), unchanged, || describe(&all)).await;
        for (bot, before) in all.iter().zip(&before) {
            let stats = bot.stats();
            let received = stats.poses_received - before.poses_received;
            assert!(
                received >= 2 * 2,
                "poses kept flowing: {received} in over three seconds from two peers that stand"
            );
            let failures = stats.node_connect_failures - before.node_connect_failures;
            assert!(failures >= 1, "the bot keeps trying the stopped node");
        }
    }

    // A newcomer signs in to the one node left, and that is enough to reach everyone.
    bots.push(start(standing(&nodes, 1000, 3, [9.0, 0.0])).await);
    let all: Vec<&BotHandle> = bots.iter().collect();
    until("a bot that arrives later joins everyone", || all_joined_each_other(&all), || describe(&all)).await;
    drop(second);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_bot_that_leaves_says_so_and_is_gone_from_the_others_at_once() {
    let node = start_node(12).await;
    let nodes = [addr_of(&node)];
    let mut bots = three_joined(&nodes, 1100).await;
    let leaver = bots.pop().unwrap();
    let key = leaver.key();
    let all: Vec<&BotHandle> = bots.iter().collect();

    let at = Instant::now();
    let last = leaver.stop().await;
    assert_eq!((last.joined_now, last.left_on_leave, last.nodes_ready_now), (0, 2, 0));
    until("both remaining bots saw it leave", || all.iter().all(|bot| bot.stats().left == 1), || describe(&all)).await;
    for bot in &all {
        let (after, cause) = left_after(bot, key, at).unwrap();
        println!("left politely: bot {} saw the peer leave after {} ({cause:?})", bot.index(), ms(after));
    }
    until("the node has dropped its session", || node.counters().now.sessions == 2, || describe(&all)).await;
    until("and told the others", || all.iter().all(|bot| bot.stats().introduced_now == 1), || describe(&all)).await;
    assert!(all_joined_each_other(&all));
}

/// A measurement more than a test: it passes however long the rejoining takes, within the patience of the
/// suite, and prints how long that was. Ignored by default because it takes about half a minute.
///
/// With one node, the node lists a restarted peer as gone and then as new, and every bot opens a new link at
/// once (see the restart test above). With two nodes each bot merges the two lists, the peer is never absent
/// from both, and so the bots that stayed never hear that the peer they hold a link to is a new session.
/// They find out the slow way.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
#[ignore = "takes about half a minute; run it by hand to measure"]
async fn with_two_nodes_a_bot_that_restarts_is_rejoined_only_once_the_old_links_are_found_dead() {
    let (first, second) = (start_node(13).await, start_node(14).await);
    let nodes = [addr_of(&first), addr_of(&second)];
    let mut bots = Vec::new();
    for index in 0..6 {
        bots.push(start(standing(&nodes, 1200, index, [index as f32 * 3.0, 0.0])).await);
    }
    {
        let all: Vec<&BotHandle> = bots.iter().collect();
        until(
            "six bots have joined each other through two nodes",
            || all_joined_each_other(&all) && all.iter().all(|bot| bot.stats().nodes_ready_now == 2),
            || describe(&all),
        )
        .await;
    }

    let old = bots.pop().unwrap();
    let key = old.key();
    old.vanish(Vanish::Silent).await;
    let at = Instant::now();
    bots.push(start(standing(&nodes, 1200, 5, [15.0, 0.0])).await);
    let all: Vec<&BotHandle> = bots.iter().collect();
    let (reborn, others) = (all[5], &all[..5]);

    until(
        "everyone has joined the new bot and it has joined everyone",
        || all_joined_each_other(&all),
        || describe(&all),
    )
    .await;
    println!("two nodes, restart: everyone was joined again {} after the new bot started", ms(at.elapsed()));
    for bot in others {
        let makes_the_offer = if mv_proto::is_initiator(&bot.key(), &key) { "it" } else { "the new bot" };
        let (left, cause) = left_after(bot, key, at).expect("it left the old link");
        let there = joined_after(reborn, bot.key(), at).expect("the new bot joined it");
        let back = joined_after(bot, key, at).expect("it joined the new bot");
        println!(
            "  bot {} ({makes_the_offer} makes the offer): held the dead link for {} ({cause:?}), second offers {}, \
             joined the new bot after {}, the new bot joined it after {}",
            bot.index(),
            ms(left),
            bot.stats().second_offers,
            ms(back),
            ms(there)
        );
        // Whoever takes the new bot's offer learns from that offer that the old link is over.
        if !mv_proto::is_initiator(&bot.key(), &key) {
            assert_eq!(bot.stats().second_offers, 1);
            assert_eq!(cause, LeftCause::LinkClosed);
        }
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_bot_keeps_trying_a_node_that_is_down_more_slowly_each_time_and_signs_in_when_it_is_up() {
    // A port that refuses connections: bound, so that nothing else takes it, but not listening.
    let reserved = tokio::net::TcpSocket::new_v4().unwrap();
    reserved.bind("127.0.0.1:0".parse().unwrap()).unwrap();
    let addr = reserved.local_addr().unwrap();
    let nodes = [mv_bot::NodeAddr { id: mv_node::node_id([15; 32]), url: format!("ws://{addr}") }];
    let started = Instant::now();
    let bot = start(standing(&nodes, 1300, 0, [0.0, 0.0])).await;
    let all = [&bot];

    // Waits of half a second, one second, two seconds, each a quarter shorter at most: the fourth failure
    // cannot come before 2.6 s have passed. A bot that retried without waiting would be there in no time.
    until("four attempts have failed", || bot.stats().node_connect_failures >= 4, || describe(&all)).await;
    let took = started.elapsed();
    println!("four failed attempts to connect took {}", ms(took));
    assert!(took >= Duration::from_millis(2_600), "the waits between attempts grow: {took:?}");
    assert_eq!(bot.stats().node_sign_ins, 0);

    drop(reserved);
    let node = start_node_at(addr, 15).await;
    until("the bot has signed in to the node that came up", || bot.stats().nodes_ready_now == 1, || describe(&all))
        .await;
    assert_eq!(bot.stats().node_reconnects, 0, "a first sign-in is not a reconnect");
    assert_eq!(node.counters().now.sessions, 1);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_second_copy_of_a_bot_takes_its_place_and_the_first_does_not_fight_back() {
    let node = start_node(16).await;
    let nodes = [addr_of(&node)];
    let witness = start(standing(&nodes, 1400, 1, [3.0, 0.0])).await;
    let first = start(standing(&nodes, 1400, 0, [0.0, 0.0])).await;
    until(
        "the first copy and the witness have joined",
        || first.stats().joined_now == 1,
        || describe(&[&first, &witness]),
    )
    .await;

    let second = start(standing(&nodes, 1400, 0, [0.0, 0.0])).await;
    assert_eq!(second.key(), first.key());
    let all = [&first, &second, &witness];
    until(
        "the node replaced the first copy and the witness joined the second",
        || first.stats().replaced == 1 && second.stats().joined_now == 1 && witness.stats().joined == 2,
        || describe(&all),
    )
    .await;
    let lost = first.log().into_iter().find_map(|entry| match entry.event {
        BotEvent::NodeLost { reason, .. } => Some(reason),
        _ => None,
    });
    assert_eq!(lost, Some(NodeLostReason::Bye(mv_proto::ByeReason::Replaced)));

    // The first copy stays away. If it came back the node would replace the second, and so on for ever.
    let peace = || {
        let (first, second) = (first.stats(), second.stats());
        first.node_sign_ins == 1 && first.nodes_ready_now == 0 && second.node_losses == 0 && second.joined_now == 1
    };
    stays("the first copy stays away and the second stays signed in", Duration::from_secs(2), peace, || describe(&all))
        .await;
    assert_eq!(node.counters().now.sessions, 2);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_hosting_bot_claims_the_ground_it_stands_on_and_others_see_its_block_come_and_go() {
    let node = start_node(1).await;
    let nodes = [addr_of(&node)];
    let plan =
        HostPlan { side: [10, 10], height: [5, 5], packed_for: Duration::from_millis(200), ..HostPlan::default() };
    let hosting = |index: u32, at: [f32; 2]| {
        let mut config = standing(&nodes, 300, index, at);
        config.hosting = Some(plan);
        config
    };

    let host = start(hosting(0, [30.0, 30.0])).await;
    let visitor = start(standing(&nodes, 300, 1, [20.0, 20.0])).await;
    let both = [&host, &visitor];
    until("the host's block is live", || host.hosting().is_some(), || describe(&both)).await;
    let bounds = BlockBounds { min: [25, 25], size: [10, 10], height: 5 };
    assert_eq!(host.hosting(), Some(bounds));
    assert_eq!(node.counters().now.blocks, 1);

    // The visitor is told of it; the host is not told of its own.
    until("the visitor sees the block", || !visitor.blocks().is_empty(), || describe(&both)).await;
    let seen = Block { host: host.key(), owner: host.identity(), bounds, max_visitors: plan.max_visitors };
    assert_eq!(visitor.blocks(), [seen]);
    assert_eq!(host.blocks(), []);
    assert_eq!((host.stats().hosting_now, visitor.stats().blocks_seen_now), (1, 1));

    // A second host two metres away wants ground that is taken, and keeps being refused.
    let rival = start(hosting(2, [32.0, 32.0])).await;
    let refused = |bot: &BotHandle| {
        bot.log().iter().any(|entry| matches!(entry.event, BotEvent::BlockRefused { reason: ClaimRefusal::Taken, .. }))
    };
    until("the rival is refused", || refused(&rival), || describe(&[&host, &rival])).await;
    assert_eq!(rival.hosting(), None);
    assert_eq!(node.counters().now.blocks, 1);

    // The block lasts as long as its host: when the host leaves, the ground is free, the visitor
    // sees the block go, and the rival's next attempt is granted.
    host.stop().await;
    until("the rival's block is live", || rival.hosting().is_some(), || describe(&[&rival, &visitor])).await;
    let rivals =
        Block { host: rival.key(), owner: rival.identity(), bounds: rival.hosting().unwrap(), max_visitors: 16 };
    assert_eq!(rivals.bounds, BlockBounds { min: [27, 27], size: [10, 10], height: 5 });
    until("the visitor sees only the rival's block", || visitor.blocks() == [rivals], || describe(&[&rival, &visitor]))
        .await;
    assert!(rival.stats().claims_refused >= 1 && rival.stats().claims_granted == 1);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_block_is_claimed_again_when_its_node_comes_back() {
    let node = start_node(1).await;
    let (addr, nodes) = (node.local_addr(), [addr_of(&node)]);
    let mut config = standing(&nodes, 301, 0, [-30.0, 30.0]);
    config.hosting = Some(HostPlan { side: [8, 8], height: [4, 4], ..HostPlan::default() });
    let host = start(config).await;
    let visitor = start(standing(&nodes, 301, 1, [-20.0, 20.0])).await;
    let both = [&host, &visitor];
    until("the visitor sees the block", || visitor.blocks().len() == 1, || describe(&both)).await;
    let bounds = host.hosting().expect("a block others see is live");

    node.stop().await;
    until(
        "both know the block is down",
        || host.hosting().is_none() && visitor.blocks().is_empty(),
        || describe(&both),
    )
    .await;
    assert!(host.log().iter().any(|entry| entry.event == BotEvent::BlockSuspended));

    // The node remembers nothing, so the claim is the host's to make again, and it does.
    let node = start_node_at(addr, 1).await;
    until(
        "the block is live and seen again",
        || host.hosting() == Some(bounds) && visitor.blocks().len() == 1,
        || describe(&both),
    )
    .await;
    assert_eq!(node.counters().now.blocks, 1);
    assert_eq!(host.stats().claims_granted, 2);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn with_two_nodes_each_block_is_held_by_the_node_that_arbitrates_its_cell() {
    // Two nodes that agree on the world's list, so each knows which cells are its own.
    let world = [node_id([1; 32]), node_id([2; 32])];
    let mut running = Vec::new();
    for index in 0..world.len() {
        running.push(start_node_of(&world, index, "127.0.0.1:0".parse().unwrap()).await);
    }
    let nodes: Vec<NodeAddr> = running.iter().map(addr_of).collect();

    // One host standing in a cell of each node, both in view of a visitor between them.
    let first = start(hosting_at(&nodes, 302, 0, middle_of_a_cell_of(&world, 0), 16)).await;
    let second = start(hosting_at(&nodes, 302, 1, middle_of_a_cell_of(&world, 1), 16)).await;
    let visitor = start(standing(&nodes, 302, 2, [0.0, 0.0])).await;
    let all = [&first, &second, &visitor];

    until("the visitor sees both blocks", || visitor.blocks().len() == 2, || describe(&all)).await;
    assert!(first.hosting().is_some() && second.hosting().is_some());
    assert_eq!((running[0].counters().now.blocks, running[1].counters().now.blocks), (1, 1));
    // Each host is told of the other's block, never of its own.
    until("each host sees one block", || (first.blocks().len(), second.blocks().len()) == (1, 1), || describe(&all))
        .await;
    assert_eq!((first.blocks()[0].host, second.blocks()[0].host), (second.key(), first.key()));

    // A block goes down with the node that holds its claim, and only that block.
    let second_node = running.pop().unwrap();
    second_node.stop().await;
    until("the second block is down", || second.hosting().is_none() && visitor.blocks().len() == 1, || describe(&all))
        .await;
    assert_eq!(visitor.blocks()[0].host, first.key());
    assert!(first.hosting().is_some());
    assert_eq!(second.stats().claims_refused, 0, "its host waits for the node, and claims nowhere else");
}

/// Starts node `index` of `world` on `addr`, knowing the world's list and so which cells are its
/// own. Asks again until the port is free, as [`start_node_at`] does.
async fn start_node_of(world: &[NodeId], index: usize, addr: SocketAddr) -> NodeHandle {
    let started = Instant::now();
    loop {
        let mut options = NodeOptions::new(addr, world[index]);
        options.config.nodes = world.to_vec();
        match NodeServer::bind(options).await {
            Ok(server) => return server.spawn(),
            Err(error) => assert!(started.elapsed() < PATIENCE, "the port never became free: {error}"),
        }
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
}

/// The middle of a cell near the origin that node `owner` of `world` arbitrates.
fn middle_of_a_cell_of(world: &[NodeId], owner: usize) -> [f32; 2] {
    let cells = (-2..=2).flat_map(|x| (-2..=2).map(move |z| Cell { x, z }));
    let cell = cells
        .into_iter()
        .find(|cell| cell_owner(*cell, world) == Some(world[owner]))
        .expect("each node has a near cell");
    [cell.x as f32 * 64.0 + 32.0, cell.z as f32 * 64.0 + 32.0]
}

/// Whether `bot` is a visitor of `host`'s block, and neither visits nor asks to visit another.
fn visits_only(bot: &BotHandle, host: &BotHandle) -> bool {
    bot.visits() == [VisitView { host: host.key(), status: VisitStatus::Visiting }]
}

/// What `bot`'s log says of visits, oldest first: its own to other blocks, and those of others
/// to its block.
fn visit_log(bot: &BotHandle) -> Vec<BotEvent> {
    let about_a_visit = |event: &BotEvent| {
        matches!(
            event,
            BotEvent::VisitStarted { .. }
                | BotEvent::VisitRefused { .. }
                | BotEvent::VisitOver { .. }
                | BotEvent::VisitorJoined { .. }
                | BotEvent::VisitorLeft { .. }
        )
    };
    bot.log().into_iter().map(|entry| entry.event).filter(about_a_visit).collect()
}

/// When `bot`'s log first has `event`.
fn logged_at(bot: &BotHandle, event: BotEvent) -> Option<Instant> {
    bot.log().into_iter().find(|entry| entry.event == event).map(|entry| entry.at)
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_bot_that_walks_into_a_block_visits_it_and_is_linked_to_its_host_however_far_away_the_host_stands() {
    let node = start_node(1).await;
    let nodes = [addr_of(&node)];
    let host = start(hosting_at(&nodes, 310, 0, [30.0, 30.0], 16)).await;
    // 25 m from the box: near enough to be told of it and to join a host standing in it, too far to visit.
    let guest = start(standing(&nodes, 310, 1, [30.0, 0.0])).await;
    let both = [&host, &guest];
    until(
        "the guest sees the block and has joined its host",
        || guest.blocks().len() == 1 && all_joined_each_other(&both),
        || describe(&both),
    )
    .await;
    let bounds = BlockBounds { min: [25, 25], size: [10, 10], height: 5 };
    assert_eq!(host.hosting(), Some(bounds));

    // The host's avatar goes 600 m away. Its claim is its session's, not its avatar's, so the box stays where
    // it is, and at that distance nothing about where the two stand introduces them to each other.
    host.set_movement(Movement::Stand { at: [630.0, 30.0] });
    until(
        "host and guest have left each other",
        || both.iter().all(|bot| bot.stats().introduced_now == 0 && bot.peers().is_empty()),
        || describe(&both),
    )
    .await;
    let apart = || {
        (host.hosting(), guest.blocks().len()) == (Some(bounds), 1)
            && guest.visits().is_empty()
            && host.visitors().is_empty()
            && both.iter().all(|bot| bot.stats().introduced_now == 0)
    };
    stays(
        "the block stands without its host's avatar, and seeing it from 25 m is not visiting it",
        Duration::from_secs(1),
        apart,
        || describe(&both),
    )
    .await;

    // In walks the guest. Within 8 m of the box it asks to visit, the node admits it and tells the host.
    let set_off = Instant::now();
    guest.set_movement(Movement::WalkTo { to: [30.0, 30.0], speed: 10.0 });
    until(
        "the guest is a visitor and the host lists it",
        || visits_only(&guest, &host) && host.visitors() == [guest.key()],
        || describe(&both),
    )
    .await;
    println!("the guest was a visitor {} after it set off from 17 m outside visiting range", ms(set_off.elapsed()));
    assert_eq!(guest.stats().visiting_now, 1);
    assert_eq!(host.stats().visitors_now, 1);

    // The visit alone introduces the two: 600 m apart neither is selected for the other, and still they join.
    let by_the_visit_alone = |bot: &BotHandle| {
        let peers = bot.peers();
        peers.len() == 1 && peers[0].joined && !peers[0].receive && !peers[0].send
    };
    until(
        "visitor and host have joined over a link only the visit accounts for",
        || all_joined_each_other(&both) && both.iter().all(|bot| by_the_visit_alone(bot)),
        || describe(&both),
    )
    .await;
    println!("visitor and host were joined {} after the guest set off", ms(set_off.elapsed()));
    // Poses come at the slowest rate, and say where the host's avatar really is.
    until(
        "the guest stands in the block and knows where its host stands",
        || {
            let host_at = guest.joined().first().and_then(|peer| peer.pose).map(|pose| pose.position);
            guest.position() == [30.0, 0.0, 30.0] && host_at == Some([630.0, 0.0, 30.0])
        },
        || describe(&both),
    )
    .await;
    until("the node counts the visit", || node.counters().now.visits == 1, || describe(&both)).await;
    let (visitor, visited) = (guest.stats(), host.stats());
    assert_eq!(
        (visitor.visiting_now, visitor.visits_started, visitor.visits_refused, visitor.visitors_now),
        (1, 1, 0, 0)
    );
    assert_eq!((visited.visitors_now, visited.visiting_now, visited.visits_started), (1, 0, 0));
    assert_eq!(visit_log(&guest), [BotEvent::VisitStarted { host: host.key() }]);
    assert_eq!(visit_log(&host), [BotEvent::VisitorJoined { peer: guest.key() }]);

    // And out again, to where it only sees the block: beyond 12 m it leaves, and nothing holds the link.
    let turned = Instant::now();
    guest.set_movement(Movement::WalkTo { to: [30.0, 0.0], speed: 10.0 });
    until(
        "the visit is over and the two have left each other",
        || {
            guest.visits().is_empty()
                && host.visitors().is_empty()
                && both.iter().all(|bot| bot.stats().introduced_now == 0 && bot.peers().is_empty())
        },
        || describe(&both),
    )
    .await;
    let mut causes = Vec::new();
    for (bot, other) in [(&host, &guest), (&guest, &host)] {
        let (after, cause) = left_after(bot, other.key(), turned).expect("the log has the leave");
        println!(
            "visit over: bot {} saw the other leave {} after the guest turned ({cause:?})",
            bot.index(),
            ms(after)
        );
        causes.push(cause);
    }
    // The node tells both in the same flush; whoever acts on it first closes the link under the other.
    assert!(causes.contains(&LeftCause::NodeGone), "the node listed neither as gone: {causes:?}");
    assert!(causes.iter().all(|cause| matches!(cause, LeftCause::NodeGone | LeftCause::LinkClosed)), "{causes:?}");
    assert_eq!((guest.stats().visiting_now, host.stats().visitors_now), (0, 0));
    assert_eq!(
        visit_log(&guest),
        [BotEvent::VisitStarted { host: host.key() }, BotEvent::VisitOver { host: host.key() }]
    );
    assert_eq!(
        visit_log(&host),
        [BotEvent::VisitorJoined { peer: guest.key() }, BotEvent::VisitorLeft { peer: guest.key() }]
    );
    until("the node counts no visit", || node.counters().now.visits == 0, || describe(&both)).await;
    assert_eq!((host.hosting(), guest.blocks().len()), (Some(bounds), 1), "the block is as it was");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_full_block_refuses_a_second_visitor_and_admits_it_once_the_first_has_left() {
    /// How long a refused visitor waits before it asks again here: less than the usual five seconds, to
    /// keep the test short.
    const RETRY: Duration = Duration::from_secs(2);
    let node = start_node(1).await;
    let nodes = [addr_of(&node)];
    // A block for one visitor, and two bots standing in it.
    let host = start(hosting_at(&nodes, 311, 0, [30.0, 30.0], 1)).await;
    let standing_in_it = |index: u32, at: [f32; 2]| {
        let mut config = standing(&nodes, 311, index, at);
        config.client.visit_retry_ms = RETRY.as_millis() as u32;
        config
    };
    let first = start(standing_in_it(1, [28.0, 30.0])).await;
    until(
        "the first is a visitor",
        || visits_only(&first, &host) && host.visitors() == [first.key()],
        || describe(&[&host, &first]),
    )
    .await;
    let second = start(standing_in_it(2, [32.0, 30.0])).await;
    let all = [&host, &first, &second];
    let refused = VisitView { host: host.key(), status: VisitStatus::Refused(VisitRefusal::Full) };
    until("the second is refused", || second.visits() == [refused], || describe(&all)).await;

    // The second asks again every two seconds, and every time the first keeps its place.
    let one_in = || {
        visits_only(&first, &host)
            && host.visitors() == [first.key()]
            && second.visits() == [refused]
            && (second.stats().visits_refused, second.stats().visits_started, second.stats().visiting_now) == (1, 0, 0)
            && host.stats().visitors_now == 1
    };
    stays("exactly one is a visitor, and the other counts one refusal", RETRY * 2, one_in, || describe(&all)).await;
    until("the node counts one visit", || node.counters().now.visits == 1, || describe(&all)).await;
    // Full or not, the three stand within a few metres of each other, and so are joined all the same.
    until("all three have joined each other", || all_joined_each_other(&all), || describe(&all)).await;

    // The first walks away. The next time the second asks there is room.
    first.set_movement(Movement::WalkTo { to: [28.0, 0.0], speed: 10.0 });
    until(
        "the second has the first's place",
        || visits_only(&second, &host) && host.visitors() == [second.key()] && first.visits().is_empty(),
        || describe(&all),
    )
    .await;
    let over = logged_at(&first, BotEvent::VisitOver { host: host.key() }).expect("the first left");
    let admitted = logged_at(&second, BotEvent::VisitStarted { host: host.key() }).expect("the second got in");
    let waited = admitted.checked_duration_since(over).expect("nobody is admitted before there is room");
    println!("full block: the second was admitted {} after the first left", ms(waited));
    // The slack is for a slow machine. Nothing else would bring the second in: the node keeps no queue.
    assert!(waited < RETRY + Duration::from_secs(5), "the second's next attempt was admitted, {waited:?} later");
    assert_eq!(
        visit_log(&second),
        [
            BotEvent::VisitRefused { host: host.key(), reason: VisitRefusal::Full },
            BotEvent::VisitStarted { host: host.key() }
        ]
    );
    assert_eq!((second.stats().visits_refused, second.stats().visits_started, second.stats().visiting_now), (1, 1, 1));
    assert_eq!((first.stats().visiting_now, host.stats().visitors_now), (0, 1));

    // The first comes back and is refused in its turn: nobody is turned out to make room.
    first.set_movement(Movement::WalkTo { to: [28.0, 30.0], speed: 10.0 });
    until("the first is refused", || first.visits() == [refused] && visits_only(&second, &host), || describe(&all))
        .await;
    // The second stops altogether, and its visit ends with its session.
    second.stop().await;
    let remaining = [&host, &first];
    until(
        "the first is a visitor again",
        || visits_only(&first, &host) && host.visitors() == [first.key()],
        || describe(&remaining),
    )
    .await;
    assert_eq!(
        visit_log(&first),
        [
            BotEvent::VisitStarted { host: host.key() },
            BotEvent::VisitOver { host: host.key() },
            BotEvent::VisitRefused { host: host.key(), reason: VisitRefusal::Full },
            BotEvent::VisitStarted { host: host.key() }
        ]
    );
    assert_eq!(
        visit_log(&host),
        [
            BotEvent::VisitorJoined { peer: first.key() },
            BotEvent::VisitorLeft { peer: first.key() },
            BotEvent::VisitorJoined { peer: expected(311, 2).0 },
            BotEvent::VisitorLeft { peer: expected(311, 2).0 },
            BotEvent::VisitorJoined { peer: first.key() }
        ]
    );
    assert_eq!((first.stats().visits_started, first.stats().visits_refused), (2, 1));
    assert_eq!(host.stats().visitors_now, 1);
    until("the node counts one visit again", || node.counters().now.visits == 1, || describe(&remaining)).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn when_a_host_stops_the_visits_to_its_block_end_and_nobody_counts_one() {
    let node = start_node(1).await;
    let nodes = [addr_of(&node)];
    let host = start(hosting_at(&nodes, 312, 0, [30.0, 30.0], 16)).await;
    let guests =
        [start(standing(&nodes, 312, 1, [28.0, 30.0])).await, start(standing(&nodes, 312, 2, [32.0, 30.0])).await];
    let all = [&host, &guests[0], &guests[1]];
    let mut keys = [guests[0].key(), guests[1].key()];
    keys.sort();
    until(
        "both guests are visitors and the host lists both",
        || guests.iter().all(|guest| visits_only(guest, &host)) && host.visitors() == keys,
        || describe(&all),
    )
    .await;
    assert_eq!(host.stats().visitors_now, 2);
    assert_eq!((guests[0].stats().visiting_now, guests[1].stats().visiting_now), (1, 1));
    until("the node counts both visits", || node.counters().now.visits == 2, || describe(&all)).await;
    let host_key = host.key();

    // The host says Bye. Its claim goes with its session, and every visit with its claim.
    let stopped = Instant::now();
    let last = host.stop().await;
    assert_eq!((last.visitors_now, last.hosting_now, last.visiting_now), (0, 0, 0));
    let guests = [&guests[0], &guests[1]];
    until(
        "the guests visit nothing and see no block",
        || guests.iter().all(|guest| guest.visits().is_empty() && guest.blocks().is_empty()),
        || describe(&guests),
    )
    .await;
    for guest in guests {
        let over = logged_at(guest, BotEvent::VisitOver { host: host_key }).expect("the log has the end of the visit");
        println!("host stopped: bot {} saw its visit end after {}", guest.index(), ms(over - stopped));
        assert_eq!(
            visit_log(guest),
            [BotEvent::VisitStarted { host: host_key }, BotEvent::VisitOver { host: host_key }]
        );
        let stats = guest.stats();
        assert_eq!((stats.visiting_now, stats.visits_started, stats.visits_refused), (0, 1, 0));
    }
    until(
        "the node holds no visit and no block",
        || (node.counters().now.visits, node.counters().now.blocks) == (0, 0),
        || describe(&guests),
    )
    .await;
    until(
        "the guests are joined to each other and nobody else",
        || all_joined_each_other(&guests),
        || describe(&guests),
    )
    .await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_block_that_is_packed_up_ends_its_visits_and_has_its_visitor_back_when_it_is_placed_again() {
    let node = start_node(1).await;
    let nodes = [addr_of(&node)];
    // A host that packs up after about two seconds and claims the same ground again two seconds later.
    let mut config = hosting_at(&nodes, 313, 0, [30.0, 30.0], 16);
    let plan = config.hosting.expect("it hosts");
    config.hosting =
        Some(HostPlan { keep_for: Some(Duration::from_secs(2)), packed_for: Duration::from_secs(2), ..plan });
    let host = start(config).await;
    // The guest may ask again a second after the node ended its visit. By then it has long been told that
    // the block is gone (the node says so a quarter of a second after the host packs up), and the block is
    // not placed again for another second. So the guest never asks for a block that is being packed up, and
    // asks at once each time it is placed. With the usual five seconds it would depend on where in the
    // host's comings and goings the five seconds happened to end.
    let mut config = standing(&nodes, 313, 1, [28.0, 30.0]);
    config.client.visit_retry_ms = 1_000;
    let guest = start(config).await;
    let both = [&host, &guest];

    let started = Instant::now();
    until("the guest has visited the block three times", || guest.stats().visits_started >= 3, || describe(&both))
        .await;
    println!("packing up: the guest's third visit began {} after the start", ms(started.elapsed()));
    until("the host has seen its visitor come three times", || visit_log(&host).len() >= 5, || describe(&both)).await;
    assert_eq!(host.stats().claims_granted, 3, "the guest was back every time the block was placed");

    // Each side saw visits begin and end in turn: every one ended when the host packed up, and none began
    // while it had no block.
    for (index, event) in visit_log(&guest).into_iter().enumerate() {
        let wanted = match index % 2 {
            0 => BotEvent::VisitStarted { host: host.key() },
            _ => BotEvent::VisitOver { host: host.key() },
        };
        assert_eq!(event, wanted, "entry {index} of the guest's log");
    }
    for (index, event) in visit_log(&host).into_iter().enumerate() {
        let wanted = match index % 2 {
            0 => BotEvent::VisitorJoined { peer: guest.key() },
            _ => BotEvent::VisitorLeft { peer: guest.key() },
        };
        assert_eq!(event, wanted, "entry {index} of the host's log");
    }
    assert_eq!((host.stats().claims_refused, guest.stats().visits_refused), (0, 0));
    // The two stand two metres apart, so the link between them never depended on the visits.
    assert_eq!((host.stats().left, guest.stats().left), (0, 0));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn with_two_nodes_a_visit_goes_down_with_the_node_that_holds_the_block_and_comes_back_with_it() {
    let world = [node_id([1; 32]), node_id([2; 32])];
    // The first node runs from the start. The second has an address, but nothing listens there yet.
    let first = start_node_of(&world, 0, "127.0.0.1:0".parse().unwrap()).await;
    let reserved = tokio::net::TcpSocket::new_v4().unwrap();
    reserved.bind("127.0.0.1:0".parse().unwrap()).unwrap();
    let addr = reserved.local_addr().unwrap();
    let nodes = [addr_of(&first), NodeAddr { id: world[1], url: format!("ws://{addr}") }];

    // A host that wants a block in a cell of the second node, and a guest standing where it will be. They
    // try the second node again every half second at most, to keep the test short.
    let at = middle_of_a_cell_of(&world, 1);
    let patient = |mut config: BotConfig| {
        config.reconnect_max = Duration::from_millis(500);
        config
    };
    let host = start(patient(hosting_at(&nodes, 314, 0, at, 16))).await;
    let guest = start(patient(standing(&nodes, 314, 1, [at[0] + 2.0, at[1]]))).await;
    let both = [&host, &guest];
    // The two join through the first node alone. That is how the test knows, further down, that the first
    // node lists each to the other: a bot that is merely signed in to a node may not have been told anything
    // by it yet, and would then lose its peers with the other node.
    until("the two have joined through the first node alone", || all_joined_each_other(&both), || describe(&both))
        .await;
    assert_eq!((host.stats().nodes_ready_now, guest.stats().nodes_ready_now), (1, 1));
    assert_eq!((host.hosting(), host.stats().claims_refused), (None, 0), "the claim waits for the node it is for");

    // The second node comes up. The host claims, and the guest visits.
    drop(reserved);
    let second = start_node_of(&world, 1, addr).await;
    until(
        "the guest is a visitor, and both are signed in to both nodes and joined",
        || {
            visits_only(&guest, &host)
                && host.visitors() == [guest.key()]
                && both.iter().all(|bot| bot.stats().nodes_ready_now == 2)
                && all_joined_each_other(&both)
        },
        || describe(&both),
    )
    .await;
    let bounds = host.hosting().expect("a block with a visitor is live");
    // The visit is with the node that holds the claim, and with no other.
    until(
        "the second node counts the visit",
        || (first.counters().now.visits, second.counters().now.visits) == (0, 1),
        || describe(&both),
    )
    .await;

    // That node stops. Block and visit are gone on both sides, and the link stays: the other node goes on
    // introducing two bots that stand two metres apart.
    second.stop().await;
    until(
        "block and visit are down on both sides",
        || {
            host.hosting().is_none()
                && host.visitors().is_empty()
                && guest.visits().is_empty()
                && guest.blocks().is_empty()
        },
        || describe(&both),
    )
    .await;
    assert_eq!((host.stats().visitors_now, guest.stats().visiting_now), (0, 0));
    assert_eq!(
        visit_log(&guest),
        [BotEvent::VisitStarted { host: host.key() }, BotEvent::VisitOver { host: host.key() }]
    );
    assert_eq!(
        visit_log(&host),
        [BotEvent::VisitorJoined { peer: guest.key() }, BotEvent::VisitorLeft { peer: guest.key() }]
    );
    assert!(host.log().iter().any(|entry| entry.event == BotEvent::BlockSuspended));
    assert_eq!(first.counters().now.visits, 0, "the first node holds no visit");

    // The node comes back knowing nothing. The host claims again, and the guest asks to visit again.
    let second = start_node_of(&world, 1, addr).await;
    until(
        "the block is live and visited again",
        || host.hosting() == Some(bounds) && visits_only(&guest, &host) && host.visitors() == [guest.key()],
        || describe(&both),
    )
    .await;
    assert_eq!((guest.stats().visits_started, guest.stats().visits_refused), (2, 0));
    assert_eq!(visit_log(&host).last(), Some(&BotEvent::VisitorJoined { peer: guest.key() }));
    until("the second node counts the visit again", || second.counters().now.visits == 1, || describe(&both)).await;
    assert!(all_joined_each_other(&both));
    assert_eq!(
        (host.stats().left, guest.stats().left),
        (0, 0),
        "the link was held throughout: {:?} {:?}",
        host.log(),
        guest.log()
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_guest_that_steps_out_of_a_block_and_straight_back_in_waits_until_it_may_ask_again() {
    /// The least time between two asks for one host here: less than the usual five seconds, to keep the test
    /// short, and far more than the stepping out and in takes.
    const RETRY: Duration = Duration::from_secs(3);
    let node = start_node(1).await;
    let nodes = [addr_of(&node)];
    let host = start(hosting_at(&nodes, 315, 0, [30.0, 30.0], 16)).await;
    let mut config = standing(&nodes, 315, 1, [28.0, 30.0]);
    config.client.visit_retry_ms = RETRY.as_millis() as u32;
    let guest = start(config).await;
    let both = [&host, &guest];
    let visiting = || visits_only(&guest, &host) && host.visitors() == [guest.key()];
    until("the guest is a visitor", visiting, || describe(&both)).await;

    // Out, to where it still sees the block and is too far away to visit it. The client leaves at once.
    guest.set_movement(Movement::Stand { at: [28.0, 0.0] });
    until(
        "the visit is over on both sides",
        || guest.visits().is_empty() && host.visitors().is_empty(),
        || describe(&both),
    )
    .await;

    // And straight back in. The block is as near as before, but the guest asked its host a moment ago, so
    // it waits: the handle shows the visit as waiting, and nobody is asked.
    guest.set_movement(Movement::Stand { at: [28.0, 30.0] });
    let waiting = VisitView { host: host.key(), status: VisitStatus::Waiting };
    until("the guest waits to ask again", || guest.visits() == [waiting], || describe(&both)).await;
    let stats = guest.stats();
    assert_eq!(
        (stats.visits_waiting_now, stats.visiting_now, stats.visits_started, stats.visits_refused),
        (1, 0, 1, 0)
    );
    assert_eq!(host.visitors(), []);
    until("the node counts no visit", || node.counters().now.visits == 0, || describe(&both)).await;

    // When the time is up the client asks by itself, without the bot doing anything.
    until("the guest is a visitor again", visiting, || describe(&both)).await;
    let stats = guest.stats();
    assert_eq!(
        (stats.visits_waiting_now, stats.visiting_now, stats.visits_started, stats.visits_refused),
        (0, 1, 2, 0)
    );
    let started = BotEvent::VisitStarted { host: host.key() };
    let admitted: Vec<Instant> =
        guest.log().into_iter().filter(|entry| entry.event == started).map(|entry| entry.at).collect();
    let apart = admitted[1] - admitted[0];
    println!("stepping out and in: the guest was admitted again {} after it was first", ms(apart));
    // The two asks were RETRY apart or more. Each admission is logged when the node's answer arrives, so the
    // two entries are that far apart give or take how long the answers took. A guest that asked as soon as
    // it was back would have been admitted in a fraction of a second.
    assert!(apart + Duration::from_secs(1) >= RETRY, "the guest asked again too soon: admitted {apart:?} apart");
    assert_eq!(visit_log(&guest), [started, BotEvent::VisitOver { host: host.key() }, started]);
    let joined = BotEvent::VisitorJoined { peer: guest.key() };
    assert_eq!(visit_log(&host), [joined, BotEvent::VisitorLeft { peer: guest.key() }, joined]);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_guest_that_asks_again_before_it_is_told_the_block_is_gone_is_refused_for_want_of_a_block() {
    let node = start_node(1).await;
    let nodes = [addr_of(&node)];
    let (host, guest) = a_host_that_keeps_packing_up_and_a_hasty_guest(&nodes, 316, Duration::from_secs(1)).await;
    let both = [&host, &guest];
    let (started, over) = (BotEvent::VisitStarted { host: host.key() }, BotEvent::VisitOver { host: host.key() });
    let refused = BotEvent::VisitRefused { host: host.key(), reason: VisitRefusal::NoBlock };

    until("the guest is refused for want of a block", || logged_at(&guest, refused).is_some(), || describe(&both))
        .await;
    // The refusal is one the bot gets over: the block is placed again, and the guest is let in again.
    let so_far = guest.stats().visits_started;
    until("the guest is a visitor again", || guest.stats().visits_started > so_far, || describe(&both)).await;

    // The guest steps out of reach, so that nothing more happens to it and its log can be read as a whole.
    guest.set_movement(Movement::Stand { at: [28.0, 0.0] });
    until(
        "the guest is out and visits nothing",
        || guest.position() == [28.0, 0.0, 0.0] && guest.visits().is_empty(),
        || describe(&both),
    )
    .await;
    let log = visit_log(&guest);
    let refusals: Vec<usize> =
        (0..log.len()).filter(|&index| matches!(log[index], BotEvent::VisitRefused { .. })).collect();
    for &index in &refusals {
        // Never full, never too many: the guest was let in whenever there was a block. And each refusal
        // came right after the node had ended a visit, which is when the host packed up.
        assert_eq!(log[index], refused, "entry {index} of {log:?}");
        assert_eq!(log[index - 1], over, "entry {index} of {log:?}");
        // What follows a refusal is the block listed gone, unless the host placed it again before the node
        // had said so; then the guest's next attempt was let in.
        assert!(matches!(log.get(index + 1), Some(next) if *next == over || *next == started), "{index}: {log:?}");
    }
    let stats = guest.stats();
    assert_eq!(stats.visits_refused, refusals.len() as u64, "every refusal is counted once: {log:?}");
    assert_eq!(stats.visits_started, log.iter().filter(|event| **event == started).count() as u64);
    assert_eq!((stats.visiting_now, stats.visits_waiting_now), (0, 0));
    assert_eq!((stats.node_losses, stats.undecodable), (0, 0), "a refusal is no reason to drop the node");
    // The host heard of the visits that were let in and of nothing else.
    for (index, event) in visit_log(&host).into_iter().enumerate() {
        let wanted = match index % 2 {
            0 => BotEvent::VisitorJoined { peer: guest.key() },
            _ => BotEvent::VisitorLeft { peer: guest.key() },
        };
        assert_eq!(event, wanted, "entry {index} of the host's log");
    }
    assert_eq!(host.stats().claims_refused, 0);
}
