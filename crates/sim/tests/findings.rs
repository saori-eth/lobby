//! What the simulator found when the node and the client first met, each reduced to a small
//! world, and a few properties of worlds with several nodes.
//!
//! The tests whose names say "only" or "can" pin down behaviour that is a weakness, not a goal.
//! Each says what it would take to do better; when that is done, the test should fail and its
//! sentence be rewritten.

use mv_client_core::{VisitStatus, VisitView};
use mv_proto::BubbleBounds;
use mv_sim::{Action, Churn, ClientId, ClientSpec, Movement, OfferOnOpenLink, Rng, Sim, SimConfig, What};

/// When `client` was told that `peer` joined, at or after `from_ms`.
fn joined_at(sim: &Sim, client: ClientId, peer: ClientId, from_ms: u64) -> Option<u64> {
    sim.events()
        .iter()
        .find(|event| event.client == client && event.what == What::Joined(peer) && event.at_ms >= from_ms)
        .map(|event| event.at_ms)
}

/// Two clients ten metres apart on `nodes` nodes. Returns them with the one that makes the offer
/// first.
fn pair_on(nodes: u16, config: SimConfig) -> (Sim, ClientId, ClientId) {
    let mut sim = Sim::new(config);
    for _ in 0..nodes {
        sim.add_node();
    }
    let a = sim.add_client(ClientSpec::at([0.0, 0.0, 0.0]));
    let b = sim.add_client(ClientSpec::at([10.0, 0.0, 0.0]));
    if mv_proto::is_initiator(&sim.client(a).key(), &sim.client(b).key()) { (sim, a, b) } else { (sim, b, a) }
}

/// Restarts one of two joined clients at 10 s and returns how many milliseconds later both are
/// joined to each other again.
fn rejoin_after_restart(nodes: u16, restart_initiator: bool, on_open: OfferOnOpenLink) -> u64 {
    let mut config = SimConfig::default();
    config.peer_link.offer_on_open_link = on_open;
    let (mut sim, initiator, responder) = pair_on(nodes, config);
    sim.run_until(10_000);
    assert!(sim.client(initiator).is_joined_to(responder) && sim.client(responder).is_joined_to(initiator));
    let (restarted, other) = if restart_initiator { (initiator, responder) } else { (responder, initiator) };
    sim.schedule(10_000, Action::Restart(restarted));
    sim.run_until(100_000);
    let mine = joined_at(&sim, restarted, other, 10_000).expect("the restarted device joined again");
    let theirs = joined_at(&sim, other, restarted, 10_001).expect("its peer joined it again");
    assert!(sim.client(restarted).is_joined_to(other) && sim.client(other).is_joined_to(restarted));
    // The only thing the truth may hold against this run is the wait itself.
    let truth = sim.report().truth;
    assert_eq!(truth.total(), truth.missing_joins, "{}", sim.report());
    mine.max(theirs) - 10_000
}

#[test]
fn with_one_node_a_restarted_device_is_rejoined_in_about_a_second_whichever_end_it_was() {
    for restart_initiator in [true, false] {
        let took = rejoin_after_restart(1, restart_initiator, OfferOnOpenLink::Close);
        assert!(took < 1_500, "took {took} ms");
    }
}

/// With one node, the node says the old peer is `gone` and then introduces the new session, so
/// the peer closes the old link and opens a new one. With two nodes each says the same, but at
/// any moment the other still lists the device, so the client (which forgets a peer only when no
/// node lists it) never closes the old link. The new session's attempt then waits for something
/// else to break the old link:
///
/// * if the restarted device makes the offer, the offer reaches a transport that holds an open
///   link. A transport that treats that as the end of the link (as `mv-rtc` does) gets the pair
///   back after one link time-out and retry; one that ignores it waits for the dead link to be
///   noticed first;
/// * if the restarted device waits for the offer, nothing happens until its peer's transport
///   notices the old link is dead.
///
/// Doing better needs the protocol to tell a new session from an old one (a session number in
/// `PeerUpdate`, say), or the client to notice a silent link sooner than the transport does.
#[test]
fn with_two_nodes_a_restarted_device_is_rejoined_only_when_its_peer_gives_the_old_link_up() {
    let config = SimConfig::default();
    let (timeout, retry) = (u64::from(config.client.link_timeout_ms), u64::from(config.client.link_retry_ms));
    let dead_after = u64::from(config.peer_link.dead_after_ms);

    let took = rejoin_after_restart(2, true, OfferOnOpenLink::Close);
    println!("restarted offerer, transport closes on a second offer: {took} ms");
    assert!((timeout..timeout + retry + 1_500).contains(&took), "took {took} ms");

    let took = rejoin_after_restart(2, true, OfferOnOpenLink::Ignore);
    println!("restarted offerer, transport ignores a second offer: {took} ms");
    assert!((dead_after..dead_after + timeout + retry + 1_500).contains(&took), "took {took} ms");

    for on_open in [OfferOnOpenLink::Close, OfferOnOpenLink::Ignore] {
        let took = rejoin_after_restart(2, false, on_open);
        println!("restarted answerer, {on_open:?}: {took} ms");
        assert!((dead_after..dead_after + retry + 1_500).contains(&took), "took {took} ms");
    }
}

/// The weakness above reaches visits. A guest that stands by a host in the host's bubble is
/// listed to the host by both nodes, through interest, so when either device restarts the other
/// keeps the dead link. The node that arbitrates the bubble meanwhile ends the visit with the old
/// session and admits the guest again: at once if the guest restarted, and when the guest's
/// client asks again five seconds later if the host did. From then on host and guest agree that
/// the guest is a visitor, and they are not joined to each other until the old link is given up,
/// which takes as long as it does for the two peers of the test above. The rule on
/// `ClientToNode::Visit` that the two "open a link and keep it" is unmet for that long, and the
/// truth counts it once as `visits_unlinked`.
///
/// Nothing else about the visit goes wrong: host and guest agree on it throughout, and every
/// event has its counterpart. The only other count is the one of the test above, for the same
/// pair as two peers that are near and not joined. The cure is the same too. A visitor whose
/// host's avatar is far away is not affected, because only the node that arbitrates the bubble
/// lists the two to each other (see `visits.rs`).
#[test]
fn with_two_nodes_a_visit_across_a_restart_is_linked_again_only_when_the_old_link_is_given_up() {
    let plot = BubbleBounds { min: [10, 10], size: [20, 20], height: 8 };
    for restart_host in [true, false] {
        for on_open in [OfferOnOpenLink::Close, OfferOnOpenLink::Ignore] {
            let mut config = SimConfig::default();
            config.peer_link.offer_on_open_link = on_open;
            let (timeout, retry) = (u64::from(config.client.link_timeout_ms), u64::from(config.client.link_retry_ms));
            let dead_after = u64::from(config.peer_link.dead_after_ms);
            let mut sim = Sim::new(config);
            sim.add_node();
            sim.add_node();
            let host = sim.add_client(ClientSpec::at([20.0, 0.0, 20.0]).hosting(plot));
            let guest = sim.add_client(ClientSpec::at([25.0, 0.0, 20.0]));
            let agreed = |sim: &Sim| {
                let visit = VisitView { host: sim.client(host).key(), status: VisitStatus::Visiting };
                sim.client(guest).visits() == [visit] && sim.client(host).visitors() == [sim.client(guest).key()]
            };
            let joined = |sim: &Sim| sim.client(host).is_joined_to(guest) && sim.client(guest).is_joined_to(host);
            sim.run_until(10_000);
            assert!(agreed(&sim) && joined(&sim));
            assert_eq!(sim.report().violations(), 0, "{}", sim.report());

            let (restarted, other) = if restart_host { (host, guest) } else { (guest, host) };
            let who = if restart_host { "host" } else { "guest" };
            sim.schedule(10_000, Action::Restart(restarted));
            if restart_host {
                // The node ended the visit with the host's old session, so the guest's client
                // waits five seconds before it asks again.
                sim.run_until(14_000);
                assert!(!agreed(&sim), "restarted {who}, {on_open:?}");
                sim.run_until(16_000);
            } else {
                // The guest's new client has asked nobody yet, so it asks as soon as it is shown
                // the bubble.
                sim.run_until(11_000);
            }
            // Admitted again, and not linked.
            assert!(agreed(&sim) && !joined(&sim), "restarted {who}, {on_open:?}");
            sim.run_until(17_000);
            assert!(agreed(&sim) && !joined(&sim));
            sim.run_until(60_000);
            assert!(agreed(&sim) && joined(&sim));
            let mine = joined_at(&sim, restarted, other, 10_000).expect("the restarted device joined again");
            let theirs = joined_at(&sim, other, restarted, 10_001).expect("its peer joined it again");
            let took = mine.max(theirs) - 10_000;
            println!("restarted {who}, {on_open:?}: a visitor again and unlinked until {took} ms after the restart");
            // The link comes back by the mechanism of the test above, and as slowly: what decides
            // is whether the restarted device makes the offer.
            let offers = mv_proto::is_initiator(&sim.client(restarted).key(), &sim.client(other).key());
            let expected = match (offers, on_open) {
                (true, OfferOnOpenLink::Close) => timeout..timeout + retry + 1_500,
                (true, OfferOnOpenLink::Ignore) => dead_after..dead_after + timeout + retry + 1_500,
                (false, _) => dead_after..dead_after + retry + 1_500,
            };
            assert!(expected.contains(&took), "restarted {who}, {on_open:?}: took {took} ms, not {expected:?}");

            let report = sim.report();
            let truth = report.truth;
            assert_eq!((truth.visits_unlinked, truth.missing_joins), (1, 1), "{report}");
            assert_eq!(truth.total(), 2, "something else went wrong:\n{report}");
        }
    }
}

/// A client sends each signal through one node: the lowest slot that lists the peer. If that node
/// dies with the offer or the answer inside it, nobody sends it again; both ends still hold the
/// peer through the other node, so the attempt just runs into its time-out. Doing better needs
/// the client to start the attempt again when the node it signalled through is lost, or to send
/// signals through every node that lists the peer (the receiver already drops repeats).
#[test]
fn an_offer_that_dies_with_its_node_is_made_again_only_after_the_link_times_out() {
    let config = SimConfig::default();
    let (timeout, retry) = (u64::from(config.client.link_timeout_ms), u64::from(config.client.link_retry_ms));
    let world = |config: SimConfig| {
        let mut sim = Sim::new(config);
        let nodes = [sim.add_node(), sim.add_node()];
        let a = sim.add_client(ClientSpec::at([0.0, 0.0, 0.0]));
        let b = sim.add_client(ClientSpec::at([10.0, 0.0, 0.0]).joining_at(5_000));
        (sim, nodes, a, b)
    };

    // Undisturbed, the offer goes out when the first node introduces the two, and they join.
    let (mut sim, _, a, b) = world(config.clone());
    sim.run_until(10_000);
    let offered_at = sim
        .events()
        .iter()
        .find(|event| matches!(event.what, What::OpenLink { initiator: true, .. }))
        .expect("one of them made an offer")
        .at_ms;
    let undisturbed = joined_at(&sim, a, b, 0).expect("they joined") - offered_at;
    assert!(undisturbed < 1_000);

    // The same run, but one node dies while the offer or the answer is on its way. Dying a
    // moment after the offer left costs little when only that node had introduced the two yet:
    // losing it makes both forget each other, and the other node introduces them afresh. The
    // long wait comes once both nodes list the peer.
    let mut delays = Vec::new();
    for victim in 0..2 {
        for kill_after in (1..undisturbed).step_by(10) {
            let (mut sim, nodes, a, b) = world(config.clone());
            sim.schedule(offered_at + kill_after, Action::KillNode(nodes[victim]));
            sim.run_until(60_000);
            let joined =
                joined_at(&sim, a, b, 0).expect("they joined in the end").max(joined_at(&sim, b, a, 0).unwrap());
            assert!(sim.client(a).is_joined_to(b) && sim.client(b).is_joined_to(a));
            delays.push(joined - offered_at);
        }
    }
    let worst = *delays.iter().max().expect("some runs");
    let slow = delays.iter().filter(|delay| **delay >= timeout).count();
    println!(
        "offer to joined: {undisturbed} ms undisturbed; a node dying under it made {slow} of {} runs wait, the worst {worst} ms",
        delays.len()
    );
    assert!(slow > 0, "no run waited: {delays:?}");
    assert!((timeout + retry..timeout + retry + 1_500).contains(&worst), "took {worst} ms");
}

/// Each node applies the caps to the clients it knows, and a client merges what its nodes say.
/// Two nodes that hold the same crowd still choose differently, because who is already chosen
/// depends on the order people arrived in and each node saw its own order. So the merged sets go
/// over the caps. Staying inside them needs nodes that agree (one node per cell, or nodes that
/// talk to each other), or a client that cuts the merged set down itself.
#[test]
fn with_two_nodes_a_crowd_can_be_told_to_receive_from_more_peers_than_one_node_would_allow() {
    let crowd = |nodes: u16| {
        let mut config = SimConfig { seed: 21, ..SimConfig::default() };
        config.node.interest.max_selected = 6;
        config.node.interest.max_observers = 10;
        let mut sim = Sim::new(config);
        for _ in 0..nodes {
            sim.add_node();
        }
        let mut rng = Rng::new(21, 500);
        for _ in 0..30 {
            let (x, z) = (rng.range_f32(0.0, 20.0), rng.range_f32(0.0, 20.0));
            // They arrive over five seconds, so each node fills its places in its own order.
            sim.add_client(ClientSpec::at([x, 0.0, z]).joining_at(rng.between(0, 5_000)));
        }
        sim.run_until(15_000);
        let report = sim.report();
        assert_eq!(report.violations(), 0, "{report}");
        (report.peers.max_receive, report.peers.max_send)
    };
    let (receive, send) = crowd(1);
    assert!(receive <= 6 && send <= 10, "one node went over its own caps: {receive} and {send}");
    let (receive, send) = crowd(2);
    println!("caps 6 and 10, two nodes: most flagged receive {receive}, most flagged send {send}");
    assert!(receive > 6, "two nodes stayed inside the cap after all: {receive}");
    assert!(receive <= 12 && send <= 20, "more than the sum of two nodes' caps: {receive} and {send}");
}

#[test]
fn a_world_on_three_nodes_heals_after_restarts_a_node_death_and_lossy_links() {
    for on_open in [OfferOnOpenLink::Close, OfferOnOpenLink::Ignore] {
        let mut config = SimConfig { seed: 31, ..SimConfig::default() };
        config.peer_link.loss = 0.2;
        config.peer_link.offer_on_open_link = on_open;
        let mut sim = Sim::new(config);
        let nodes = [sim.add_node(), sim.add_node(), sim.add_node()];
        let mut rng = Rng::new(31, 500);
        let clients: Vec<ClientId> = (0..18)
            .map(|index| {
                let position = [rng.range_f32(0.0, 150.0), 0.0, rng.range_f32(0.0, 150.0)];
                let movement = match index % 3 {
                    0 => Movement::Still,
                    1 => Movement::RandomWalk { min: [0.0, 0.0], size: 150.0, speed: 4.0 },
                    _ => Movement::Teleport { min: [0.0, 0.0], size: 150.0, every_ms: 4_000 },
                };
                // A third of them are on one node only.
                let spec = ClientSpec::at(position).moving(movement);
                sim.add_client(if index % 3 == 2 { spec.on_nodes(&[nodes[index % 2]]) } else { spec })
            })
            .collect();
        for (at, client) in [(8_000, 1), (15_000, 4), (15_500, 5), (22_000, 9)] {
            sim.schedule(at, Action::Restart(clients[client]));
        }
        sim.schedule(12_000, Action::KillNode(nodes[0]));
        sim.schedule(20_000, Action::StartNode(nodes[0]));
        sim.run_until(30_000);
        let troubled = sim.report();

        // Everything calms down. The longest wait is for a dead link to be noticed, then a link
        // time-out and a retry.
        for client in &clients {
            sim.schedule(30_000, Action::SetMovement(*client, Movement::Still));
        }
        sim.run_until(80_000);
        sim.reset_measurements();
        sim.run_until(95_000);
        let calm = sim.report();
        println!("{on_open:?}: {} violations while troubled, {} once calm", troubled.violations(), calm.violations());
        assert_eq!(calm.violations(), 0, "{calm}");
        assert_eq!((calm.links.open_attempts, calm.links.left, calm.links.drops), (0, 0, 0), "{calm}");
        assert_eq!(troubled.truth.unbalanced_events + troubled.truth.identity_mismatches, 0, "{troubled}");
    }
}

#[test]
fn any_small_world_on_one_node_agrees_with_the_truth_whatever_is_thrown_at_it() {
    for seed in 40..46 {
        let mut rng = Rng::new(seed, 9_000);
        let mut config = SimConfig { seed, ..SimConfig::default() };
        config.node_link.latency_ms = (5, rng.between(20, 300) as u32);
        config.peer_link.latency_ms = (5, rng.between(20, 250) as u32);
        config.peer_link.jitter_ms = rng.between(0, 200) as u32;
        config.peer_link.loss = rng.unit() * 0.3;
        config.peer_link.blocked_fraction = rng.unit() * 0.2;
        config.peer_link.offer_on_open_link =
            if rng.chance(0.5) { OfferOnOpenLink::Close } else { OfferOnOpenLink::Ignore };
        config.churn = Some(Churn {
            leave_rate_per_s: 0.02 + rng.unit() * 0.04,
            vanish_fraction: rng.unit(),
            offline_ms: (500, 10_000),
        });
        let mut sim = Sim::new(config);
        let node = sim.add_node();
        let size = rng.range_f32(60.0, 400.0);
        let count = rng.between(8, 16) as u32;
        for index in 0..count {
            let position = [rng.range_f32(0.0, size), 0.0, rng.range_f32(0.0, size)];
            let movement = match rng.between(0, 3) {
                0 => Movement::Still,
                1 => Movement::RandomWalk { min: [0.0, 0.0], size, speed: rng.range_f32(0.5, 8.0) },
                2 => Movement::Patrol {
                    a: position,
                    b: [rng.range_f32(0.0, size), 0.0, rng.range_f32(0.0, size)],
                    speed: rng.range_f32(0.5, 8.0),
                },
                _ => Movement::Teleport { min: [0.0, 0.0], size, every_ms: rng.between(3_000, 20_000) as u32 },
            };
            let mut spec = ClientSpec::at(position).moving(movement);
            if rng.chance(0.2) {
                spec = spec.joining_at(rng.between(0, 20_000));
            }
            if index > 0 && rng.chance(0.2) {
                spec = spec.same_person_as(ClientId(rng.between(0, u64::from(index) - 1) as u32));
            }
            sim.add_client(spec);
        }
        let killed_at = rng.between(5_000, 25_000);
        sim.schedule(killed_at, Action::KillNode(node));
        sim.schedule(killed_at + rng.between(100, 10_000), Action::StartNode(node));
        for _ in 0..3 {
            sim.schedule(
                rng.between(1_000, 40_000),
                Action::Restart(ClientId(rng.between(0, u64::from(count) - 1) as u32)),
            );
        }
        sim.run_until(50_000);
        let report = sim.report();
        assert_eq!(report.violations(), 0, "seed {seed}:\n{report}");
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
        assert_eq!(bad, 0, "seed {seed}:\n{report}");
    }
}

#[test]
fn two_devices_of_one_person_join_as_two_peers_and_both_prove_the_same_identity() {
    let mut sim = Sim::new(SimConfig::default());
    sim.add_node();
    let desk = sim.add_client(ClientSpec::at([0.0, 0.0, 0.0]));
    let headset = sim.add_client(ClientSpec::at([1.0, 0.0, 0.0]).same_person_as(desk));
    let friend = sim.add_client(ClientSpec::at([5.0, 0.0, 0.0]));
    sim.run_until(3_000);

    assert_ne!(sim.client(desk).key(), sim.client(headset).key());
    assert_eq!(sim.client(desk).identity(), sim.client(headset).identity());
    assert_ne!(sim.client(desk).identity(), sim.client(friend).identity());
    let seen = sim.client(friend).peers();
    assert_eq!(seen.len(), 2);
    for device in [desk, headset] {
        let view = sim.client(friend).peer(device).expect("the friend sees each device");
        assert!(view.joined);
        assert_eq!(view.identity, Some(sim.client(desk).identity()));
    }
    // The two devices see each other as well, like any two peers.
    assert!(sim.client(desk).is_joined_to(headset) && sim.client(headset).is_joined_to(desk));
    assert_eq!(sim.report().violations(), 0);
}
