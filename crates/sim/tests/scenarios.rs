//! The scenarios the simulator exists to run. Each is one sentence about how the node and the
//! client must behave together, checked on a small world so that it stays fast in a debug build.

use std::collections::BTreeSet;

use mv_sim::{
    Action, Churn, ClientId, ClientSpec, Movement, NodeHandle, OfferOnOpenLink, Report, Rng, Sim, SimConfig, What,
};

/// A world with one node.
fn world(config: SimConfig) -> Sim {
    let mut sim = Sim::new(config);
    sim.add_node();
    sim
}

/// Adds `count` clients at random places in a square with its corner at the origin.
fn scatter(sim: &mut Sim, count: u32, size: f32, movement: impl Fn(&mut Rng) -> Movement, seed: u64) -> Vec<ClientId> {
    let mut rng = Rng::new(seed, 500);
    (0..count)
        .map(|_| {
            let position = [rng.range_f32(0.0, size), 0.0, rng.range_f32(0.0, size)];
            let movement = movement(&mut rng);
            sim.add_client(ClientSpec::at(position).moving(movement))
        })
        .collect()
}

/// Fails with the whole report if the run broke any rule.
fn assert_clean(report: &Report) {
    assert_eq!(report.violations(), 0, "the run disagrees with the truth:\n{report}");
    let anomalies = &report.anomalies;
    let bad = anomalies.decode_errors
        + anomalies.oversize_messages
        + anomalies.sends_without_link
        + anomalies.opens_over_open_link
        + anomalies.busy_loops
        + anomalies.announces_too_soon
        + anomalies.announces_too_late
        + anomalies.unusable_signals
        + anomalies.protocol_errors
        + anomalies.sessions_expired
        + anomalies.rejected;
    assert_eq!(bad, 0, "the run had anomalies:\n{report}");
}

/// When `client` was told that `peer` left, at or after `from_ms`.
fn left_at(sim: &Sim, client: ClientId, peer: ClientId, from_ms: u64) -> Option<u64> {
    sim.events()
        .iter()
        .find(|event| event.client == client && event.what == What::Left(peer) && event.at_ms >= from_ms)
        .map(|event| event.at_ms)
}

/// When `client` was told that `peer` joined, at or after `from_ms`.
fn joined_at(sim: &Sim, client: ClientId, peer: ClientId, from_ms: u64) -> Option<u64> {
    sim.events()
        .iter()
        .find(|event| event.client == client && event.what == What::Joined(peer) && event.at_ms >= from_ms)
        .map(|event| event.at_ms)
}

#[test]
fn two_clients_near_each_other_join_exchange_poses_at_the_fast_tier_and_prove_who_they_are() {
    let mut sim = world(SimConfig::default());
    let ada = sim.add_client(ClientSpec::at([0.0, 0.0, 0.0]));
    let bob = sim.add_client(ClientSpec::at([10.0, 0.0, 0.0]));
    sim.run_until(3_000);

    for (me, other) in [(ada, bob), (bob, ada)] {
        let view = sim.client(me).peer(other).expect("the node introduced them");
        assert!(view.joined);
        assert!(view.receive && view.send);
        assert_eq!(view.identity, Some(sim.client(other).identity()));
        assert_eq!(view.pose.expect("a pose has arrived").position, sim.client(other).position());
    }

    // Ten seconds at 10 m: one pose every 125 ms each way.
    sim.reset_measurements();
    let before = (sim.client(ada).pair(bob).poses, sim.client(bob).pair(ada).poses);
    sim.run_for(10_000);
    let after = (sim.client(ada).pair(bob).poses, sim.client(bob).pair(ada).poses);
    for poses in [after.0 - before.0, after.1 - before.1] {
        assert!((78..=82).contains(&poses), "{poses} poses in ten seconds is not the fast tier");
    }
    let report = sim.report();
    assert_clean(&report);
    assert_eq!(report.staleness.near.count, report.staleness.near.count.max(10));
    // Never older than one interval plus the worst latency and jitter of a peer link.
    assert!(report.staleness.near.max <= 125.0 + 90.0, "{report}");
    assert_eq!((report.links.open_attempts, report.links.left), (0, 0));
}

#[test]
fn a_client_walking_away_drops_through_the_rate_tiers_and_leaves_then_rejoins_on_the_way_back() {
    let mut sim = world(SimConfig::default());
    let ada = sim.add_client(ClientSpec::at([0.0, 0.0, 0.0]));
    let far_end = [200.0, 0.0, 0.0];
    let bob = sim.add_client(ClientSpec::at([10.0, 0.0, 0.0]).moving(Movement::Patrol {
        a: [10.0, 0.0, 0.0],
        b: far_end,
        speed: 4.0,
    }));
    sim.run_until(2_000);
    assert!(sim.client(ada).is_joined_to(bob) && sim.client(bob).is_joined_to(ada));

    // Walk out in slices of a second and count the poses each receives in each tier. A slice
    // counts for a tier only if it lies well inside it, clear of the hysteresis bands.
    let mut tiers = [(0u64, 0u64); 3];
    let mut gone_at = None;
    let poses = |sim: &Sim| sim.client(ada).pair(bob).poses + sim.client(bob).pair(ada).poses;
    while sim.now_ms() < 46_000 {
        let (from, before) = (sim.distance(ada, bob), poses(&sim));
        sim.run_for(1_000);
        let (to, received) = (sim.distance(ada, bob), poses(&sim) - before);
        let tier = match (from, to) {
            (from, to) if from >= 10.0 && to <= 30.0 => Some(0),
            (from, to) if from >= 44.0 && to <= 78.0 => Some(1),
            (from, to) if from >= 92.0 && to <= 126.0 => Some(2),
            _ => None,
        };
        if let Some(tier) = tier {
            // Two receivers for one second each.
            tiers[tier].0 += 2;
            tiers[tier].1 += received;
        }
        if gone_at.is_none() && !sim.client(ada).is_joined_to(bob) && !sim.client(bob).is_joined_to(ada) {
            gone_at = Some(to);
        }
    }
    assert!(sim.distance(ada, bob) > 180.0);
    let per_second = tiers.map(|(seconds, poses)| poses as f64 / seconds as f64);
    assert!((7.5..=8.5).contains(&per_second[0]), "near tier ran at {} poses a second", per_second[0]);
    assert!((3.7..=4.3).contains(&per_second[1]), "medium tier ran at {} poses a second", per_second[1]);
    assert!((0.9..=1.1).contains(&per_second[2]), "far tier ran at {} poses a second", per_second[2]);

    // They part once the node sees them more than the leave distance (144 m) apart.
    let gone_at = gone_at.expect("they parted on the way out");
    assert!((144.0..=152.0).contains(&gone_at), "they parted at {gone_at} m");
    assert!(sim.client(ada).peers().is_empty() && sim.client(bob).peers().is_empty());

    // And meet again on the way back, once inside the enter distance (128 m).
    let mut back_at = None;
    while sim.distance(ada, bob) > 100.0 {
        sim.run_for(500);
        if back_at.is_none() && sim.client(ada).is_joined_to(bob) && sim.client(bob).is_joined_to(ada) {
            back_at = Some(sim.distance(ada, bob));
        }
    }
    let back_at = back_at.expect("they met again on the way back");
    assert!((120.0..=128.0).contains(&back_at), "they met again at {back_at} m");
    for (me, other) in [(ada, bob), (bob, ada)] {
        let pair = sim.client(me).pair(other);
        assert_eq!((pair.joins, pair.lefts, pair.open_attempts), (2, 1, 2));
    }
    assert_clean(&sim.report());
}

#[test]
fn fifty_clients_walking_at_random_for_a_minute_agree_with_the_truth_and_their_events_balance() {
    let mut sim = world(SimConfig { seed: 3, ..SimConfig::default() });
    let walk = |_: &mut Rng| Movement::RandomWalk { min: [0.0, 0.0], size: 300.0, speed: 3.0 };
    let clients = scatter(&mut sim, 50, 300.0, walk, 3);
    sim.run_until(60_000);
    let report = sim.report();
    assert_clean(&report);

    // People really did come and go, and every PeerLeft has its PeerJoined.
    assert!(report.links.left > 0, "{report}");
    let joined_now: u64 = clients.iter().map(|client| sim.client(*client).joined().len() as u64).sum();
    assert_eq!(report.links.joined - report.links.left, joined_now, "{report}");
    assert_eq!(report.links.connect_failures, 0, "{report}");
    assert_eq!(report.links.retries, 0, "{report}");
}

/// Puts `count` clients inside 20 m, shuffling about within a metre of where they stand, on a
/// node with the given caps, and checks that nobody goes over them and that the sets settle.
fn dense_crowd_stays_within(count: u32, max_selected: usize, max_observers: usize) {
    let mut config = SimConfig { seed: 4, ..SimConfig::default() };
    config.node.interest.max_selected = max_selected;
    config.node.interest.max_observers = max_observers;
    let mut sim = world(config);
    let mut rng = Rng::new(4, 500);
    let clients: Vec<ClientId> = (0..count)
        .map(|_| {
            let (x, z) = (rng.range_f32(0.0, 19.0), rng.range_f32(0.0, 19.0));
            let shuffle = Movement::RandomWalk { min: [x, z], size: 1.0, speed: 0.5 };
            sim.add_client(ClientSpec::at([x, 0.0, z]).moving(shuffle))
        })
        .collect();
    sim.run_until(6_000);
    let settled = sim.report();
    assert_clean(&settled);

    sim.reset_measurements();
    sim.run_for(6_000);
    let report = sim.report();
    assert_clean(&report);
    assert!(report.peers.max_receive <= max_selected as u64, "{report}");
    assert!(report.peers.max_send <= max_observers as u64, "{report}");
    for client in &clients {
        let peers = sim.client(*client).peers();
        assert!(peers.iter().filter(|peer| peer.receive).count() <= max_selected);
        assert!(peers.iter().filter(|peer| peer.send).count() <= max_observers);
        assert!(peers.iter().all(|peer| peer.joined));
    }
    // Once settled the sets barely change. People shuffle by a metre or two and a newcomer must
    // be 8 m nearer to take a place, so a handful of swaps is the rule at work; flapping would be
    // hundreds, and the same pair opening again and again.
    assert!(settled.links.open_attempts >= u64::from(count) * max_selected as u64, "{settled}");
    assert!(report.links.open_attempts <= 8 && report.links.left <= 8, "{report}");
    assert_eq!((report.links.retries, report.links.connect_failures), (0, 0), "{report}");
    for (index, a) in clients.iter().enumerate() {
        for b in &clients[index + 1..] {
            assert!(sim.client(*a).pair(*b).open_attempts <= 2);
        }
    }
}

#[test]
#[cfg_attr(debug_assertions, ignore = "about fifteen seconds in a debug build, nearly all of it checking signatures")]
fn a_dense_crowd_of_a_hundred_stays_within_the_caps_and_does_not_flap() {
    dense_crowd_stays_within(100, 32, 64);
}

/// The same crowd scaled down by four, so that it is quick in a debug build too.
#[test]
fn a_dense_crowd_of_twenty_five_stays_within_caps_of_eight_and_sixteen_and_does_not_flap() {
    dense_crowd_stays_within(25, 8, 16);
}

#[test]
fn poses_keep_advancing_and_never_go_backwards_when_datagrams_are_lost_and_reordered() {
    let mut config = SimConfig { seed: 5, ..SimConfig::default() };
    config.peer_link.loss = 0.3;
    // Much more jitter than the 125 ms between poses, so they overtake each other.
    config.peer_link.jitter_ms = 400;
    let mut sim = world(config);
    let walk = |_: &mut Rng| Movement::RandomWalk { min: [0.0, 0.0], size: 25.0, speed: 2.0 };
    let clients = scatter(&mut sim, 6, 25.0, walk, 5);
    sim.run_until(5_000);
    sim.reset_measurements();
    sim.run_for(30_000);
    let report = sim.report();
    assert_clean(&report);
    assert_eq!(report.truth.pose_regressions, 0);

    let (mut sent, mut lost, mut received, mut shown) = (0, 0, 0, 0);
    for client in &clients {
        let counters = sim.client(*client).counters();
        sent += counters.datagrams_tx;
        lost += counters.datagrams_lost;
        received += counters.datagrams_rx;
        shown += counters.poses;
        for other in clients.iter().filter(|other| *other != client) {
            let pair = sim.client(*client).pair(*other);
            assert!(pair.joined);
            // 30 s at 8 poses a second, less the lost and the overtaken.
            assert!(pair.poses > 100, "only {} poses got through", pair.poses);
            assert!(pair.pose_age_ms.expect("a pose is held") < 3_000);
        }
    }
    let loss = lost as f64 / sent as f64;
    assert!((0.27..=0.33).contains(&loss), "{loss} of the datagrams were lost");
    // Some arrived after a newer one and were dropped, as the sequence rule says.
    assert!(shown < received, "{shown} poses shown of {received} received: nothing was overtaken");
    assert!(shown > received / 4);
}

#[test]
fn pairs_that_cannot_connect_retry_on_the_configured_cadence_and_everyone_else_is_unaffected() {
    let mut config = SimConfig { seed: 6, ..SimConfig::default() };
    config.peer_link.blocked_fraction = 0.3;
    let (timeout, retry) = (u64::from(config.client.link_timeout_ms), u64::from(config.client.link_retry_ms));
    let mut sim = world(config);
    let clients = scatter(&mut sim, 12, 30.0, |_| Movement::Still, 6);
    sim.run_until(60_000);
    let report = sim.report();
    assert_clean(&report);

    let (mut blocked, mut open) = (0, 0);
    for (index, a) in clients.iter().enumerate() {
        for b in &clients[index + 1..] {
            let (ab, ba) = (sim.client(*a).pair(*b), sim.client(*b).pair(*a));
            if sim.can_connect(*a, *b) {
                open += 1;
                assert!(ab.joined && ba.joined);
                assert_eq!((ab.open_attempts, ba.open_attempts), (1, 1));
            } else {
                blocked += 1;
                assert!(!ab.joined && !ba.joined);
                assert_eq!((ab.joins, ba.joins), (0, 0));
                // One attempt at the start and one more each time the timeout and the retry
                // delay have passed: at about 0.4, 17.4, 34.4 and 51.4 s.
                let expected = 1 + (60_000 - 1_000) / (timeout + retry);
                assert_eq!((ab.open_attempts, ba.open_attempts), (expected, expected));
                // The side that makes the offer keeps exact time. The other side opens again when
                // the next offer reaches it, so after its first attempt (which began when the node
                // introduced the two, a little before the first offer came) it keeps the same time
                // give or take the jitter of the two node links the offer crosses.
                for (me, other) in [(*a, *b), (*b, *a)] {
                    let offers = mv_proto::is_initiator(&sim.client(me).key(), &sim.client(other).key());
                    let attempts: Vec<u64> = sim
                        .events()
                        .iter()
                        .filter(|event| {
                            event.client == me && matches!(event.what, What::OpenLink { peer, .. } if peer == other)
                        })
                        .map(|event| event.at_ms)
                        .collect();
                    for (index, gap) in attempts.windows(2).map(|pair| pair[1] - pair[0]).enumerate() {
                        let late = gap as i64 - (timeout + retry) as i64;
                        let allowed = match (offers, index) {
                            (true, _) => 0..=0,
                            (false, 0) => 0..=400,
                            (false, _) => -20..=20,
                        };
                        assert!(allowed.contains(&late), "retried after {gap} ms");
                    }
                }
            }
        }
    }
    assert!(blocked >= 10 && open >= 30, "{blocked} blocked pairs and {open} open ones");
    assert_eq!(report.links.blocked_pairs, blocked);
    assert_eq!(report.links.connect_failures, 2 * blocked * 3, "{report}");
}

#[test]
fn survivors_see_leavers_go_at_once_and_vanished_clients_go_when_their_session_expires_and_nothing_leaks() {
    let config = SimConfig { seed: 7, ..SimConfig::default() };
    let ttl = u64::from(config.node.session.session_ttl_ms);
    let heartbeat = u64::from(config.node.session.announce_max_interval_ms);
    let mut sim = world(config);
    let clients = scatter(&mut sim, 10, 30.0, |_| Movement::Still, 7);
    let (leaver, vanisher) = (clients[2], clients[5]);
    sim.schedule(10_000, Action::Leave(leaver));
    sim.schedule(10_000, Action::Vanish(vanisher));
    sim.run_until(9_999);
    for client in &clients {
        assert_eq!(sim.client(*client).joined().len(), 9);
    }
    sim.run_until(30_000);
    assert_clean(&sim.report());

    let survivors: Vec<ClientId> = clients.iter().copied().filter(|c| *c != leaver && *c != vanisher).collect();
    for survivor in &survivors {
        // A clean leave closes the link, and the other end hears the goodbye one latency later.
        let told = left_at(&sim, *survivor, leaver, 10_000).expect("told the leaver left") - 10_000;
        assert!(told <= 100, "told {told} ms after a clean leave");
        // A vanished client is gone when the node gives its session up: the time-out counted
        // from its last announce, which was at most one heartbeat before it vanished.
        let told = left_at(&sim, *survivor, vanisher, 10_000).expect("told the vanished client left") - 10_000;
        assert!((ttl - heartbeat..=ttl + 500).contains(&told), "told {told} ms after a client vanished");
        // What is left is exactly the other survivors.
        let peers = sim.client(*survivor).peers();
        assert_eq!(peers.len(), survivors.len() - 1);
        assert!(peers.iter().all(|peer| peer.joined));
        let pair = sim.client(*survivor).pair(leaver);
        assert_eq!((pair.joins, pair.lefts, pair.link_open), (1, 1, false));
    }
    assert!(sim.client(leaver).peers().is_empty() && sim.client(vanisher).peers().is_empty());
    assert_eq!(sim.node_stats(NodeHandle(0)).expect("the node is up").sessions, survivors.len());

    // Everyone but one leaves; the last one is back to holding nothing.
    for (index, client) in survivors.iter().skip(1).enumerate() {
        let action = if index % 2 == 0 { Action::Leave(*client) } else { Action::Vanish(*client) };
        sim.schedule(31_000, action);
    }
    sim.run_until(31_000 + ttl + 1_000);
    assert!(sim.client(survivors[0]).peers().is_empty());
    let stats = sim.node_stats(NodeHandle(0)).expect("the node is up");
    assert_eq!((stats.connections, stats.sessions, stats.placed), (1, 1, 1));
    assert_clean(&sim.report());
}

#[test]
fn a_crowd_with_random_churn_agrees_with_the_truth() {
    let mut config = SimConfig { seed: 17, ..SimConfig::default() };
    // Each client stays about 20 s, half of them vanish, and they come back 2 to 15 s later.
    config.churn = Some(Churn { leave_rate_per_s: 0.05, vanish_fraction: 0.5, offline_ms: (2_000, 15_000) });
    let mut sim = world(config);
    let walk = |_: &mut Rng| Movement::RandomWalk { min: [0.0, 0.0], size: 160.0, speed: 2.0 };
    scatter(&mut sim, 20, 160.0, walk, 17);
    sim.run_until(60_000);
    let report = sim.report();
    assert_clean(&report);
    let offline = sim.events().iter().filter(|event| event.what == What::Offline).count();
    assert!(offline > 25, "only {offline} clients ever left");
    assert!(report.clients_online < 20 && report.clients_online > 5, "{report}");
}

#[test]
fn killing_one_of_two_nodes_costs_nothing_to_clients_on_both_and_the_others_recover_when_it_returns() {
    let mut sim = Sim::new(SimConfig { seed: 8, ..SimConfig::default() });
    let (first, second) = (sim.add_node(), sim.add_node());
    let mut rng = Rng::new(8, 500);
    let mut place = |sim: &mut Sim, nodes: &[NodeHandle]| {
        sim.add_client(ClientSpec::at([rng.range_f32(0.0, 40.0), 0.0, rng.range_f32(0.0, 40.0)]).on_nodes(nodes))
    };
    let on_both: Vec<ClientId> = (0..6).map(|_| place(&mut sim, &[first, second])).collect();
    let on_first: Vec<ClientId> = (0..4).map(|_| place(&mut sim, &[first])).collect();
    sim.run_until(10_000);
    for client in on_both.iter().chain(&on_first) {
        assert_eq!(sim.client(*client).joined().len(), 9);
    }

    sim.schedule(10_000, Action::KillNode(first));
    sim.run_until(20_000);
    for client in &on_both {
        // Still joined to the others on both nodes, and never told that any of them left.
        let joined: BTreeSet<ClientId> = sim.client(*client).joined().into_iter().collect();
        let expected: BTreeSet<ClientId> = on_both.iter().copied().filter(|other| other != client).collect();
        assert_eq!(joined, expected);
        for other in &expected {
            let pair = sim.client(*client).pair(*other);
            assert_eq!((pair.joins, pair.lefts, pair.open_attempts), (1, 0, 1));
        }
        assert_eq!(sim.client(*client).peers().len(), 5);
    }
    for client in &on_first {
        assert!(sim.client(*client).peers().is_empty());
        assert!(!sim.client(*client).is_signed_in_to(first));
    }
    assert_clean_but_for_the_dead_node(&sim.report());

    sim.schedule(20_000, Action::StartNode(first));
    sim.run_until(45_000);
    for client in on_both.iter().chain(&on_first) {
        assert!(sim.client(*client).is_signed_in_to(first));
        assert_eq!(sim.client(*client).joined().len(), 9, "client {client:?} did not get everyone back");
    }
    for client in &on_both {
        for other in on_both.iter().filter(|other| *other != client) {
            assert_eq!(sim.client(*client).pair(*other).lefts, 0);
        }
    }
    assert_clean_but_for_the_dead_node(&sim.report());
}

/// Like [`assert_clean`], for runs in which a node was killed on purpose.
fn assert_clean_but_for_the_dead_node(report: &Report) {
    assert_eq!(report.violations(), 0, "the run disagrees with the truth:\n{report}");
    let anomalies = &report.anomalies;
    let bad = anomalies.decode_errors
        + anomalies.oversize_messages
        + anomalies.sends_without_link
        + anomalies.opens_over_open_link
        + anomalies.busy_loops
        + anomalies.announces_too_soon
        + anomalies.announces_too_late
        + anomalies.protocol_errors
        + anomalies.sessions_expired
        + anomalies.rejected;
    assert_eq!(bad, 0, "the run had anomalies:\n{report}");
}

#[test]
fn when_the_only_node_dies_and_a_fresh_one_starts_everyone_signs_in_again_and_the_same_pairs_join() {
    let mut sim = world(SimConfig { seed: 9, ..SimConfig::default() });
    let clients = scatter(&mut sim, 20, 250.0, |_| Movement::Still, 9);
    sim.run_until(10_000);
    let before = sim.joined_pairs();
    assert!(before.len() > 50);
    let lefts_before = sim.report().links.left;

    sim.schedule(10_000, Action::KillNode(NodeHandle(0)));
    sim.run_until(15_000);
    let during = sim.joined_pairs();
    let lefts_during = sim.report().links.left - lefts_before;
    // What the protocol does today: a client that loses its only node forgets every peer and
    // closes every link, so no link outlives the node. If links are ever kept through an outage
    // this number becomes the count of survivors and the scenario still passes.
    println!(
        "links alive 5 s into the outage: {} of {}; PeerLeft events caused by it: {}",
        during.len(),
        before.len(),
        lefts_during
    );

    sim.schedule(15_000, Action::StartNode(NodeHandle(0)));
    sim.run_until(45_000);
    for client in &clients {
        assert!(sim.client(*client).is_signed_in_to(NodeHandle(0)));
    }
    assert_eq!(sim.joined_pairs(), before);
    let stats = sim.node_stats(NodeHandle(0)).expect("the fresh node is up");
    assert_eq!((stats.sessions, stats.placed), (20, 20));
    assert_clean_but_for_the_dead_node(&sim.report());
}

/// Restarts one client among `count` and returns how long, in milliseconds, until it and every
/// other client are joined to each other again over a fresh link.
fn time_to_rejoin_after_restart(nodes: u16, on_open: OfferOnOpenLink, seed: u64) -> u64 {
    let mut config = SimConfig { seed, ..SimConfig::default() };
    config.peer_link.offer_on_open_link = on_open;
    let mut sim = Sim::new(config);
    for _ in 0..nodes {
        sim.add_node();
    }
    let clients = scatter(&mut sim, 8, 30.0, |_| Movement::Still, seed);
    let restarted = clients[3];
    sim.run_until(10_000);
    assert_eq!(sim.joined_pairs().len(), 8 * 7 / 2);
    sim.schedule(10_000, Action::Restart(restarted));
    sim.run_until(120_000);

    let mut slowest = 0;
    for other in clients.iter().filter(|other| **other != restarted) {
        // The restarted client's own join is always over a fresh link.
        let mine = joined_at(&sim, restarted, *other, 10_000).expect("the restarted client joined everyone again");
        // The other end must have dropped the old link and joined again too.
        let theirs = joined_at(&sim, *other, restarted, 10_000).expect("everyone joined the restarted client again");
        assert!(sim.client(restarted).is_joined_to(*other) && sim.client(*other).is_joined_to(restarted));
        slowest = slowest.max(mine.max(theirs) - 10_000);
    }
    slowest
}

#[test]
fn a_device_that_restarts_rejoins_everyone_within_a_bounded_time() {
    // With one node the node sees the new session replace the old one, tells everyone the old
    // peer is gone and introduces the new one: a second or so.
    let took = time_to_rejoin_after_restart(1, OfferOnOpenLink::Close, 10);
    assert!(took < 2_000, "took {took} ms with one node");
}

#[test]
fn the_same_seed_gives_the_same_run_and_another_seed_a_different_one() {
    let run = |seed: u64| {
        let mut config = SimConfig { seed, ..SimConfig::default() };
        config.peer_link.loss = 0.05;
        config.peer_link.blocked_fraction = 0.05;
        config.churn = Some(Churn { leave_rate_per_s: 0.03, vanish_fraction: 0.5, offline_ms: (1_000, 5_000) });
        let mut sim = Sim::new(config);
        let (first, _second) = (sim.add_node(), sim.add_node());
        let walk = |_: &mut Rng| Movement::RandomWalk { min: [0.0, 0.0], size: 150.0, speed: 3.0 };
        scatter(&mut sim, 16, 150.0, walk, 11);
        sim.schedule(12_000, Action::KillNode(first));
        sim.schedule(18_000, Action::StartNode(first));
        sim.run_until(30_000);
        (sim.report(), sim.transcript_hash(), sim.events().to_vec())
    };
    let (first, again, other) = (run(11), run(11), run(12));
    assert_eq!(first.0, again.0);
    assert_eq!(first.1, again.1);
    assert_eq!(first.2, again.2);
    assert_ne!(first.1, other.1);
    assert_ne!(first.0, other.0);
    assert!(first.0.events > 10_000);
}

#[test]
#[ignore = "takes about a minute in a debug build; run it in release"]
fn six_hundred_clients_run_for_thirty_seconds_and_report_their_throughput() {
    let mut sim = world(SimConfig { seed: 12, log_events: false, ..SimConfig::default() });
    let walk = |rng: &mut Rng| {
        if rng.chance(0.2) {
            Movement::Still
        } else {
            Movement::RandomWalk { min: [0.0, 0.0], size: 1000.0, speed: 1.5 }
        }
    };
    scatter(&mut sim, 600, 1000.0, walk, 12);
    sim.run_until(30_000);
    let report = sim.report();
    println!("{report}");
    assert_clean(&report);
    assert_eq!(report.clients_online, 600);
    assert!(report.traffic.total_tx.median > 0.0 && report.nodes[0].tx_bps > 0.0);
    assert!(report.wall.sim_seconds_per_second > 0.0);
}
