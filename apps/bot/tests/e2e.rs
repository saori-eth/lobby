//! The whole stack over real sockets on 127.0.0.1: a node inside the test process, and bots that
//! sign in over WebSocket and reach each other over WebRTC.
//!
//! Times printed with `--nocapture` are measurements, not limits. The only limit is the patience
//! in `common`.

mod common;

use std::time::{Duration, Instant};

use common::*;
use mv_bot::{BotEvent, BotHandle, LeftCause, Movement, Vanish};
use mv_client_core::NodeLostReason;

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
async fn two_bots_near_each_other_join_prove_who_they_are_and_exchange_poses_at_the_fast_rate() {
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
    let (sees_bob, sees_alice) = (alice.joined().remove(0), bob.joined().remove(0));
    assert!(sees_bob.receive && sees_bob.send && sees_alice.receive && sees_alice.send);
    let pose = sees_bob.pose.unwrap();
    assert_eq!(pose.position, [3.0, 0.0, 4.0]);
    assert_eq!(pose.head.position, [3.0, mv_bot::HEAD_HEIGHT, 4.0]);
    assert_eq!(sees_alice.pose.unwrap().position, [0.0, 0.0, 0.0]);

    // 5 m apart is the fast tier: a pose every 125 ms. Count over a few seconds, both ways.
    let (from, at) = ((alice.stats(), bob.stats()), Instant::now());
    until("three seconds of poses have been counted", || at.elapsed() >= Duration::from_secs(3), String::new).await;
    let (to, seconds) = ((alice.stats(), bob.stats()), at.elapsed().as_secs_f64());
    let rates = [
        ("alice sends", (to.0.poses_sent - from.0.poses_sent) as f64 / seconds),
        ("alice receives", (to.0.poses_received - from.0.poses_received) as f64 / seconds),
        ("bob sends", (to.1.poses_sent - from.1.poses_sent) as f64 / seconds),
        ("bob receives", (to.1.poses_received - from.1.poses_received) as f64 / seconds),
    ];
    println!("poses per second: {rates:?}");
    for (who, rate) in rates {
        // The next tier down is 4 a second, so anything well above that is the fast tier. A loaded machine
        // sends each pose a little late and so falls a little short of 8.
        assert!((5.0..=8.5).contains(&rate), "{who} {rate:.2} poses per second, expected about 8");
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
        assert_eq!(cause, LeftCause::NodeGone, "the node listed the walker as gone");
        println!("bot {} saw the walker leave {} after it set off ({cause:?})", bot.index(), ms(after));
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
    let (first, second) = (start_node(10).await, start_node(11).await);
    let nodes = [addr_of(&first), addr_of(&second)];
    let mut bots = three_joined(&nodes, 1000).await;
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
            assert!(received >= 2 * 8 * 2, "poses kept flowing: {received} in over three seconds from two peers");
            assert!(stats.node_connect_failures >= 1, "the bot keeps trying the stopped node");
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
