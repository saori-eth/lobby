//! Visits in the simulator: clients that walk into and out of bubbles among caps, churn and dying
//! nodes, checked against what only the simulator knows. The rules themselves are tested where
//! they are written (`mv-node-core`, `mv-client-core`); these scenarios are about node, host and
//! visitor keeping in step over a network.

use std::collections::BTreeMap;

use mv_client_core::VisitStatus;
use mv_proto::{BubbleBounds, Cell, VisitRefusal};
use mv_sim::{Action, Churn, ClientId, ClientSpec, Movement, Report, Rng, Sim, SimConfig, What};

fn bounds(min: [i32; 2], size: [u16; 2]) -> BubbleBounds {
    BubbleBounds { min, size, height: 8 }
}

/// Far from every bubble in these scenarios, and from everybody else: where a host's avatar
/// stands when it should not be near its own bubble.
const AWAY: [f32; 3] = [-900.0, 0.0, -900.0];

/// The middle of a box, on the ground.
fn middle(bounds: BubbleBounds) -> [f32; 3] {
    let along = |axis: usize| bounds.min[axis] as f32 + f32::from(bounds.size[axis]) / 2.0;
    [along(0), 0.0, along(1)]
}

/// Fails with the whole report if the run disagrees with the truth or had any anomaly.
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

/// Fails if the run broke any rule about bubbles or visits. For runs in which devices vanish or
/// a node dies: sessions then expire and links wait out their timeouts, which the other checks
/// count against the run (see `findings.rs`).
///
/// One of those waits does reach a count summed here. With two or more nodes that both list a
/// host and its visitor to each other, a restart of either leaves the two unlinked long after
/// the visitor is admitted again, and `visits_unlinked` counts it. That is pinned as a weakness
/// in `findings.rs`. No scenario here has it: where there are several nodes every host's avatar
/// is far from its visitors, so only the node that arbitrates the bubble lists the pair.
fn assert_visits_clean(report: &Report) {
    let truth = &report.truth;
    let broken = truth.bubble_overlaps
        + truth.bubbles_unseen
        + truth.bubble_ghosts
        + truth.visitors_over_cap
        + truth.visitor_mismatches
        + truth.visits_missing
        + truth.visit_ghosts
        + truth.visits_unlinked
        + truth.unbalanced_visit_events;
    assert_eq!(broken, 0, "the run disagrees with the truth about visits:\n{report}");
    assert_eq!(report.anomalies.protocol_errors + report.anomalies.decode_errors, 0, "{report}");
}

/// Whether `visitor`'s own client says it is a visitor of `host`'s bubble.
fn is_visiting(sim: &Sim, visitor: ClientId, host: ClientId) -> bool {
    status(sim, visitor, host) == Some(VisitStatus::Visiting)
}

fn status(sim: &Sim, visitor: ClientId, host: ClientId) -> Option<VisitStatus> {
    let key = sim.client(host).key();
    sim.client(visitor).visits().into_iter().find(|visit| visit.host == key).map(|visit| visit.status)
}

/// How many of `clients` say they are visitors of `host`'s bubble.
fn visiting_count(sim: &Sim, clients: &[ClientId], host: ClientId) -> usize {
    clients.iter().filter(|client| is_visiting(sim, **client, host)).count()
}

/// What `client`'s log says about visits and visitors, in order.
fn visit_log(sim: &Sim, client: ClientId) -> Vec<What> {
    let about_visits = |what: &What| {
        matches!(
            what,
            What::VisitStarted(_)
                | What::VisitRefused(..)
                | What::VisitOver(_)
                | What::VisitorJoined(_)
                | What::VisitorLeft(_)
        )
    };
    sim.events().iter().filter(|event| event.client == client).map(|event| event.what).filter(about_visits).collect()
}

#[test]
fn a_visitor_is_linked_to_the_host_wherever_the_hosts_avatar_is_and_only_while_it_visits() {
    let mut sim = Sim::new(SimConfig { seed: 31, ..SimConfig::default() });
    sim.add_node();
    let plot = bounds([200, 200], [20, 20]);
    // The host's avatar is more than a kilometre from its bubble: interest never introduces it
    // to anybody who is at the bubble.
    let host = sim.add_client(ClientSpec::at(AWAY).hosting(plot));
    let visitor = sim.add_client(ClientSpec::at([210.0, 0.0, 100.0]));
    sim.run_until(5_000);
    assert_eq!(sim.client(visitor).bubbles().len(), 1, "in view of the bubble, 100 m away");
    assert_eq!(sim.client(visitor).visits(), []);
    assert!(!sim.client(visitor).is_joined_to(host));

    // Five metres from the box: a visitor, and linked to the host although neither is selected
    // for the other.
    sim.schedule(5_000, Action::Teleport(visitor, [210.0, 0.0, 195.0]));
    sim.run_until(8_000);
    assert!(is_visiting(&sim, visitor, host));
    assert_eq!(sim.client(host).visitors(), [sim.client(visitor).key()]);
    assert!(sim.client(visitor).is_joined_to(host) && sim.client(host).is_joined_to(visitor));
    let view = sim.client(visitor).peer(host).expect("introduced");
    assert!(!view.receive && !view.send);
    assert_eq!(sim.node_stats(mv_sim::NodeHandle(0)).unwrap().visits, 1);

    // Inside it, the same.
    sim.schedule(8_000, Action::Teleport(visitor, middle(plot)));
    sim.run_until(11_000);
    assert!(is_visiting(&sim, visitor, host) && sim.client(visitor).is_joined_to(host));

    // Gone again: the visit is over and so is the link.
    sim.schedule(11_000, Action::Teleport(visitor, [210.0, 0.0, 100.0]));
    sim.run_until(14_000);
    assert_eq!(sim.client(visitor).visits(), []);
    assert_eq!(sim.client(host).visitors(), []);
    assert!(!sim.client(visitor).is_joined_to(host) && !sim.client(host).is_joined_to(visitor));
    assert_eq!(sim.node_stats(mv_sim::NodeHandle(0)).unwrap().visits, 0);

    assert_eq!(visit_log(&sim, visitor), [What::VisitStarted(host), What::VisitOver(host)]);
    assert_eq!(visit_log(&sim, host), [What::VisitorJoined(visitor), What::VisitorLeft(visitor)]);
    assert_clean(&sim.report());
}

#[test]
fn a_full_bubble_turns_visitors_away_until_one_leaves_or_its_session_runs_out() {
    let mut sim = Sim::new(SimConfig { seed: 32, ..SimConfig::default() });
    sim.add_node();
    let plot = bounds([10, 10], [20, 20]);
    let host = sim.add_client(ClientSpec::at(AWAY).hosting(plot).max_visitors(3));
    // Six clients come to stand in the bubble, a second apart.
    let guests: Vec<ClientId> = (0..6)
        .map(|n| {
            let at = [12.0 + 3.0 * n as f32, 0.0, 20.0];
            sim.add_client(ClientSpec::at(at).joining_at(2_000 + 1_000 * n as u64))
        })
        .collect();
    sim.run_until(15_000);

    // The first three are in; the others were told it is full and keep asking.
    for (n, guest) in guests.iter().enumerate() {
        let expected = if n < 3 { VisitStatus::Visiting } else { VisitStatus::Refused(VisitRefusal::Full) };
        assert_eq!(status(&sim, *guest, host), Some(expected), "guest {n}");
    }
    assert_eq!(sim.client(host).visitors().len(), 3);
    assert_eq!(visit_log(&sim, guests[4]), [What::VisitRefused(host, VisitRefusal::Full)], "reported once");

    // One walks out. Within the time a refused visitor waits before it asks again, another is in.
    sim.schedule(15_000, Action::Teleport(guests[0], AWAY));
    sim.run_until(22_000);
    assert_eq!(visiting_count(&sim, &guests, host), 3);
    assert!(!is_visiting(&sim, guests[0], host));
    assert_eq!(visiting_count(&sim, &guests[3..], host), 1);

    // One loses power. Its place is held until its session at the node runs out.
    sim.schedule(22_000, Action::Vanish(guests[1]));
    sim.run_until(27_000);
    assert_eq!(sim.client(host).visitors().len(), 3, "the node has not given the place up yet");
    assert_eq!(visiting_count(&sim, &guests[3..], host), 1);
    sim.run_until(45_000);
    assert_eq!(visiting_count(&sim, &guests[3..], host), 2);
    assert_eq!(sim.client(host).visitors().len(), 3);
    assert_eq!(sim.node_stats(mv_sim::NodeHandle(0)).unwrap().visits, 3);
    assert_visits_clean(&sim.report());
}

#[test]
fn a_crowd_walking_among_small_bubbles_visits_what_it_is_near_and_never_overfills_one() {
    let mut sim = Sim::new(SimConfig { seed: 33, ..SimConfig::default() });
    sim.add_node();
    // Five bubbles in a square the crowd walks across, each serving two or three visitors, so
    // that some are full much of the time. Two are neighbours with only the gap between them:
    // a walker between them is near both.
    let plots = [
        (bounds([4, 4], [14, 14]), 2),
        (bounds([22, 4], [14, 14]), 2),
        (bounds([40, 40], [20, 20]), 3),
        (bounds([-50, 10], [24, 30]), 3),
        (bounds([-40, -50], [30, 20]), 2),
    ];
    let hosts: Vec<ClientId> = plots
        .iter()
        .enumerate()
        .map(|(n, (plot, cap))| {
            // Two hosts stand in their own bubbles, the others are away.
            let at = if n < 2 { middle(*plot) } else { [AWAY[0] - 200.0 * n as f32, 0.0, AWAY[2]] };
            sim.add_client(ClientSpec::at(at).hosting(*plot).max_visitors(*cap))
        })
        .collect();
    let mut rng = Rng::new(33, 500);
    let walkers: Vec<ClientId> = (0..24)
        .map(|_| {
            let at = [rng.range_f32(-60.0, 60.0), 0.0, rng.range_f32(-60.0, 60.0)];
            let walk = Movement::RandomWalk { min: [-64.0, -64.0], size: 128.0, speed: 4.0 };
            sim.add_client(ClientSpec::at(at).moving(walk))
        })
        .collect();
    sim.run_until(180_000);

    let report = sim.report();
    assert_clean(&report);
    let started: u64 = walkers.iter().map(|walker| sim.client(*walker).counters().visits_started).sum();
    let refused: u64 = walkers.iter().map(|walker| sim.client(*walker).counters().visits_refused).sum();
    assert!(started > 60 && refused > 20, "started {started}, refused {refused}:\n{report}");
    // By the end every bubble has had visitors, and no host lists more than it serves.
    for (host, (_, cap)) in hosts.iter().zip(plots) {
        let cap: u16 = cap;
        let joined = visit_log(&sim, *host).iter().filter(|what| matches!(what, What::VisitorJoined(_))).count();
        assert!(joined > 3, "host {host:?} had {joined} visitors");
        assert!(sim.client(*host).visitors().len() <= usize::from(cap));
    }
}

/// One walk through the gap between two neighbouring bubbles, at three metres a second. The
/// walker is near both for about eight seconds: less than the settling time plus the time a
/// client waits before it asks again.
fn a_walk_between_two_bubbles(walker: impl Fn(ClientSpec) -> ClientSpec) -> (Sim, ClientId, [ClientId; 2]) {
    let mut sim = Sim::new(SimConfig { seed: 37, ..SimConfig::default() });
    sim.add_node();
    let plots = [bounds([4, 4], [14, 14]), bounds([22, 4], [14, 14])];
    let hosts = plots.map(|plot| sim.add_client(ClientSpec::at(AWAY).hosting(plot)));
    let walk = Movement::Patrol { a: [20.0, 0.0, 50.0], b: [20.0, 0.0, -20.0], speed: 3.0 };
    let walker = sim.add_client(walker(ClientSpec::at([20.0, 0.0, -20.0]).moving(walk)));
    (sim, walker, hosts)
}

#[test]
fn a_walker_between_two_bubbles_visits_both_and_one_that_never_asks_is_caught_on_that_one_pass() {
    // Half way through the gap the walker is a visitor of both at once, and it is out again
    // before it turns round.
    let (mut sim, walker, hosts) = a_walk_between_two_bubbles(|spec| spec);
    sim.run_until(10_000);
    assert!(hosts.iter().all(|host| is_visiting(&sim, walker, *host)));
    sim.run_until(22_000);
    assert_eq!(sim.client(walker).visits(), []);
    assert_eq!(sim.client(walker).counters().visits_started, 2);
    assert_clean(&sim.report());

    // The same walk by a client that never asks. A client that is near a bubble with room has
    // no cause to wait, so the truth gives it the settling time and no more, and counts each
    // bubble it passed. Nothing else is wrong with the run.
    let (mut sim, walker, _) = a_walk_between_two_bubbles(ClientSpec::never_visiting);
    sim.run_until(22_000);
    assert_eq!(sim.client(walker).counters().visits_started, 0);
    let report = sim.report();
    assert_eq!(report.truth.visits_missing, 2, "{report}");
    assert_eq!(report.violations(), 2, "{report}");
}

#[test]
fn a_host_that_flaps_its_claim_makes_its_visitors_ask_and_link_again_no_more_than_once_in_five_seconds() {
    let config = SimConfig { seed: 38, ..SimConfig::default() };
    let retry = u64::from(config.client.visit_retry_ms);
    let mut sim = Sim::new(config);
    sim.add_node();
    let plot = bounds([10, 10], [20, 20]);
    let host = sim.add_client(ClientSpec::at(AWAY).hosting(plot));
    let guests: Vec<ClientId> =
        (0..3).map(|n| sim.add_client(ClientSpec::at([14.0 + 4.0 * n as f32, 0.0, 20.0]))).collect();
    sim.run_until(5_000);
    assert_eq!(visiting_count(&sim, &guests, host), 3);

    // For twenty seconds the host gives its claim up and takes it again in one breath, every two
    // seconds. The node ends every visit each time, and the bubble is back before anybody is told
    // it was gone.
    for flap in 0..10 {
        sim.schedule(5_000 + 2_000 * flap, Action::Release(host));
        sim.schedule(5_000 + 2_000 * flap, Action::Claim(host, plot));
    }
    sim.run_until(25_000);
    for guest in &guests {
        // A guest asks again five seconds after the node ended its visit, so it is a visitor again
        // for one flap in three, not for each. Each new visit is a new link to the host.
        let started: Vec<u64> = sim
            .events()
            .iter()
            .filter(|event| event.client == *guest && event.what == What::VisitStarted(host))
            .map(|event| event.at_ms)
            .collect();
        assert!(started.windows(2).all(|pair| pair[1] - pair[0] >= retry), "{guest:?} was admitted at {started:?}");
        assert_eq!(started.len(), 4, "{guest:?} was admitted at {started:?}");
        assert_eq!(sim.client(*guest).pair(host).open_attempts, 4);
        assert_eq!(sim.client(host).pair(*guest).open_attempts, 4);
    }

    // Left alone, everybody is a visitor again and linked, and nothing was held against the run.
    sim.run_until(40_000);
    assert_eq!(visiting_count(&sim, &guests, host), 3);
    assert_eq!(sim.client(host).visitors().len(), 3);
    assert!(guests.iter().all(|guest| sim.client(*guest).is_joined_to(host) && sim.client(host).is_joined_to(*guest)));
    assert_clean(&sim.report());
}

#[test]
fn a_guest_that_steps_out_of_reach_and_back_asks_again_only_five_seconds_after_it_last_asked() {
    let config = SimConfig { seed: 40, ..SimConfig::default() };
    let retry = u64::from(config.client.visit_retry_ms);
    let mut sim = Sim::new(config);
    sim.add_node();
    let plot = bounds([10, 10], [20, 20]);
    let host = sim.add_client(ClientSpec::at(AWAY).hosting(plot));
    let guest = sim.add_client(ClientSpec::at(middle(plot)).joining_at(3_000));
    sim.run_until(6_000);
    assert!(is_visiting(&sim, guest, host));

    // Out of reach and back within a second and a half. The node refused nothing and ended
    // nothing: the guest left by itself, so all that holds it back is how lately it asked.
    sim.schedule(6_000, Action::Teleport(guest, [20.0, 0.0, 100.0]));
    sim.schedule(7_500, Action::Teleport(guest, middle(plot)));
    sim.run_until(7_000);
    assert_eq!(sim.client(guest).visits(), []);
    assert_eq!(sim.client(host).visitors(), []);
    sim.run_until(8_000);
    assert_eq!(status(&sim, guest, host), Some(VisitStatus::Waiting));
    assert_eq!(sim.client(host).visitors(), []);

    // It asks by itself when the five seconds are up and is admitted, over a new link.
    sim.run_until(15_000);
    assert!(is_visiting(&sim, guest, host) && sim.client(guest).is_joined_to(host));
    let started: Vec<u64> = sim
        .events()
        .iter()
        .filter(|event| event.client == guest && event.what == What::VisitStarted(host))
        .map(|event| event.at_ms)
        .collect();
    assert_eq!(started.len(), 2, "admitted at {started:?}");
    // These are the times of the two answers, not of the two requests: each took its own round
    // trip to the node, which differ by a few milliseconds.
    let apart = started[1] - started[0];
    assert!((retry - 100..retry + 100).contains(&apart), "admitted at {started:?}");
    assert_eq!(visit_log(&sim, guest), [What::VisitStarted(host), What::VisitOver(host), What::VisitStarted(host)]);
    assert_eq!(sim.client(guest).pair(host).open_attempts, 2);
    assert_clean(&sim.report());
}

#[test]
fn a_client_swaying_among_more_bubbles_than_it_may_visit_keeps_the_visits_it_has() {
    let config = SimConfig { seed: 39, ..SimConfig::default() };
    let max_visits = config.client.max_visits;
    let mut sim = Sim::new(config);
    sim.add_node();
    // Six small bubbles in two rows of three. Between the rows, by the middle pair, the client is
    // two metres from two of them and a little over six from the other four: six within reach,
    // of which it may visit four, and which two of the far four are nearer changes with every
    // step it sways.
    let plots: Vec<BubbleBounds> = (0..6).map(|n| bounds([20 + 8 * (n % 3), 20 + 8 * (n / 3)], [4, 4])).collect();
    let hosts: Vec<ClientId> = plots
        .iter()
        .enumerate()
        .map(|(n, plot)| sim.add_client(ClientSpec::at([AWAY[0] - 200.0 * n as f32, 0.0, AWAY[2]]).hosting(*plot)))
        .collect();
    let sway = Movement::RandomWalk { min: [29.5, 25.5], size: 1.0, speed: 0.5 };
    let client = sim.add_client(ClientSpec::at([30.0, 0.0, 26.0]).moving(sway));
    sim.run_until(60_000);

    // It took four at the start and kept them: a visit it holds counts as nearer than it is, so
    // no step makes it give one up for another about as far away.
    let log = visit_log(&sim, client);
    assert_eq!(log.len(), max_visits, "{log:?}");
    assert!(log.iter().all(|what| matches!(what, What::VisitStarted(_))), "{log:?}");
    assert_eq!(visiting_count(&sim, &[client], hosts[1]) + visiting_count(&sim, &[client], hosts[4]), 2);
    assert_eq!(hosts.iter().filter(|host| is_visiting(&sim, client, **host)).count(), max_visits);
    assert_eq!(sim.node_stats(mv_sim::NodeHandle(0)).unwrap().visits, max_visits);
    assert_clean(&sim.report());
}

#[test]
fn a_bubble_whose_host_vanished_keeps_its_place_among_a_clients_visits_until_the_node_lists_it_gone() {
    let config = SimConfig { seed: 41, ..SimConfig::default() };
    let max_visits = config.client.max_visits;
    let session_ttl = u64::from(config.node.session.session_ttl_ms);
    let mut sim = Sim::new(config);
    sim.add_node();
    // Five small bubbles around one spot, all nearer than the distance at which a client asks:
    // one more than a client visits. From the spot they are 1.9, 2.1, 5.2, 5.2 and 5.5 m away,
    // in this order.
    let plots = [[26, 20], [26, 26], [20, 20], [20, 26], [32, 20]].map(|min| bounds(min, [2, 2]));
    let spot = [26.8, 0.0, 23.9];
    let hosts: Vec<ClientId> = plots
        .iter()
        .enumerate()
        .map(|(n, plot)| sim.add_client(ClientSpec::at([AWAY[0] - 200.0 * n as f32, 0.0, AWAY[2]]).hosting(*plot)))
        .collect();
    // Two clients come to stand on the spot once all five bubbles are there, so that they are
    // shown all five at once. One visits what it may: the nearest four. The other never asks (the
    // planted fault), to show what the truth holds a client to here and when.
    let guest = sim.add_client(ClientSpec::at(spot).joining_at(3_000));
    let idler = sim.add_client(ClientSpec::at(spot).never_visiting().joining_at(3_000));
    sim.run_until(10_000);
    assert!(hosts[..max_visits].iter().all(|host| is_visiting(&sim, guest, *host)));
    assert_eq!(status(&sim, guest, hosts[4]), None);

    // The host of the nearest loses power. The node keeps its claim until its session runs out,
    // so the bubble is still listed and the guest keeps its visit to it: four visits, of which
    // three are to bubbles that are there. With more bubbles in reach than a client visits, live
    // or still shown, the truth holds neither client to any of them.
    sim.schedule(10_000, Action::Vanish(hosts[0]));
    sim.run_until(10_000 + session_ttl - 2_200);
    for client in [guest, idler] {
        assert_eq!(sim.client(client).bubbles().len(), plots.len(), "the dead host's bubble is still listed");
    }
    assert!(is_visiting(&sim, guest, hosts[0]));
    assert_eq!(status(&sim, guest, hosts[4]), None);
    assert_eq!(sim.report().violations(), 0, "{}", sim.report());

    // The session runs out and the node lists the bubble gone. That ends the visit, and the
    // guest takes the bubble it had no place for.
    sim.run_until(10_000 + session_ttl + 1_000);
    for client in [guest, idler] {
        assert_eq!(sim.client(client).bubbles().len(), plots.len() - 1);
    }
    assert!(hosts[1..].iter().all(|host| is_visiting(&sim, guest, *host)));
    assert_eq!(visit_log(&sim, guest)[max_visits..], [What::VisitOver(hosts[0]), What::VisitStarted(hosts[4])]);

    // Four bubbles are left in reach, which is what a client visits, so from here the truth
    // holds a client to all four: it counts each against the one that never asked, and nothing
    // against the other.
    sim.run_until(30_000);
    let report = sim.report();
    assert_eq!(report.truth.visits_missing, 4, "{report}");
    assert_eq!(report.violations(), 4, "{report}");
    assert!(hosts[1..].iter().all(|host| is_visiting(&sim, guest, *host)));
    assert_eq!(sim.client(idler).visits(), []);
    assert_eq!(report.anomalies.protocol_errors + report.anomalies.sessions_expired, 0, "{report}");
}

#[test]
fn hosts_and_visitors_that_come_and_go_never_disagree_for_long_on_who_visits() {
    let mut config = SimConfig { seed: 34, ..SimConfig::default() };
    // Each client stays about 25 s, half of them vanish, and they come back 2 to 20 s later. Some
    // are away for longer than a vanished device's session lasts and the checks wait, so what the
    // others still hold of a visitor or host that is away is checked while it is away.
    config.churn = Some(Churn { leave_rate_per_s: 0.04, vanish_fraction: 0.5, offline_ms: (2_000, 20_000) });
    let mut sim = Sim::new(config);
    let node = sim.add_node();
    let plots = [bounds([6, 6], [20, 20]), bounds([34, 6], [20, 20]), bounds([6, 34], [20, 20])];
    // The hosts' avatars are far from their bubbles and from each other, so interest introduces
    // no host to anybody: every link between a host and a visitor is there for the visit alone,
    // and comes and goes with it.
    let hosts: Vec<ClientId> = plots
        .iter()
        .enumerate()
        .map(|(n, plot)| {
            let at = [AWAY[0] - 200.0 * n as f32, 0.0, AWAY[2]];
            sim.add_client(ClientSpec::at(at).hosting(*plot).max_visitors(4))
        })
        .collect();
    let mut rng = Rng::new(34, 500);
    let walkers: Vec<ClientId> = (0..18)
        .map(|_| {
            let at = [rng.range_f32(0.0, 64.0), 0.0, rng.range_f32(0.0, 64.0)];
            let walk = Movement::RandomWalk { min: [-10.0, -10.0], size: 84.0, speed: 3.0 };
            sim.add_client(ClientSpec::at(at).moving(walk))
        })
        .collect();
    sim.run_until(240_000);

    let report = sim.report();
    assert_visits_clean(&report);
    let started: u64 = walkers.iter().map(|walker| sim.client(*walker).counters().visits_started).sum();
    let hosted: usize = hosts
        .iter()
        .map(|host| visit_log(&sim, *host).iter().filter(|what| matches!(what, What::VisitorJoined(_))).count())
        .sum();
    assert!(started > 100 && hosted > 100, "started {started}, hosted {hosted}:\n{report}");
    let away_long = absences(&sim).iter().filter(|away| **away > 16_500).count();
    assert!(away_long > 10, "only {away_long} absences outlasted a session and the settling time");

    // The coming and going stops, everybody comes back and stands still. Then the node holds
    // exactly the claims and visits the clients say they have: nothing of anybody's earlier
    // sessions is left in it.
    sim.stop_churn();
    for walker in &walkers {
        sim.schedule(265_000, Action::SetMovement(*walker, Movement::Still));
    }
    sim.run_until(285_000);
    assert!(sim.client_ids().all(|client| sim.client(client).is_online()));
    let stats = sim.node_stats(node).unwrap();
    assert_eq!(stats.bubbles, hosts.len());
    assert!(hosts.iter().all(|host| sim.client(*host).hosting().is_some_and(|hosting| hosting.live)));
    let visiting: usize = hosts.iter().map(|host| visiting_count(&sim, &walkers, *host)).sum();
    let listed: usize = hosts.iter().map(|host| sim.client(*host).visitors().len()).sum();
    assert!(visiting > 0, "nobody came to rest near a bubble");
    assert_eq!((stats.visits, listed), (visiting, visiting), "{}", sim.report());
    assert_visits_clean(&sim.report());
}

/// How long each time a client was away lasted, in milliseconds, for those that are over.
fn absences(sim: &Sim) -> Vec<u64> {
    let mut left_at = BTreeMap::new();
    let mut absences = Vec::new();
    for event in sim.events() {
        match event.what {
            What::Offline => {
                left_at.insert(event.client, event.at_ms);
            }
            What::Online => absences.extend(left_at.remove(&event.client).map(|left| event.at_ms - left)),
            _ => {}
        }
    }
    absences
}

#[test]
fn with_three_nodes_visits_end_with_the_node_that_arbitrates_the_bubble_and_start_again_with_it() {
    let mut sim = Sim::new(SimConfig { seed: 35, ..SimConfig::default() });
    let nodes = [sim.add_node(), sim.add_node(), sim.add_node()];
    // One bubble in each of nine cells, its host away and one guest standing in it. Interest
    // introduces guests to each other (neighbours stand 64 m apart) and no host to anybody, so
    // each link between a host and its guest is there for the visit alone, and only the node that
    // arbitrates the bubble lists the two to each other.
    let cells: Vec<Cell> = (0..3).flat_map(|x| (0..3).map(move |z| Cell { x, z })).collect();
    let pairs: Vec<(ClientId, ClientId, Cell)> = cells
        .iter()
        .enumerate()
        .map(|(n, cell)| {
            let plot = bounds([cell.x * 64 + 20, cell.z * 64 + 20], [24, 24]);
            let host = sim.add_client(ClientSpec::at([AWAY[0] - 200.0 * n as f32, 0.0, AWAY[2]]).hosting(plot));
            let guest = sim.add_client(ClientSpec::at(middle(plot)));
            (host, guest, *cell)
        })
        .collect();
    let dying = nodes[0];
    let on_dying = |sim: &Sim, cell: &Cell| sim.arbiter(*cell) == Some(dying);
    let share = pairs.iter().filter(|(_, _, cell)| on_dying(&sim, cell)).count();
    assert!(share > 0 && share < pairs.len(), "the node arbitrates {share} of the cells");

    sim.run_until(10_000);
    assert!(pairs.iter().all(|(host, guest, _)| is_visiting(&sim, *guest, *host)));
    assert_eq!(sim.node_stats(dying).unwrap().visits, share, "each node admits the visitors of its own cells");
    assert_clean(&sim.report());

    // The node dies. Visits to its bubbles are over, hosts and guests unlinked; the rest go on.
    sim.schedule(10_000, Action::KillNode(dying));
    sim.run_until(25_000);
    for (host, guest, cell) in &pairs {
        let down = on_dying(&sim, cell);
        assert_eq!(is_visiting(&sim, *guest, *host), !down);
        assert_eq!(sim.client(*host).visitors().len(), usize::from(!down));
        assert_eq!(sim.client(*guest).is_joined_to(*host), !down);
        let expected = if down {
            vec![What::VisitStarted(*host), What::VisitOver(*host)]
        } else {
            vec![What::VisitStarted(*host)]
        };
        assert_eq!(visit_log(&sim, *guest), expected);
    }
    assert_visits_clean(&sim.report());

    // A fresh node in its place: the hosts claim again, and the guests are visitors again.
    sim.schedule(25_000, Action::StartNode(dying));
    sim.run_until(45_000);
    for (host, guest, _) in &pairs {
        assert!(is_visiting(&sim, *guest, *host));
        assert_eq!(sim.client(*host).visitors(), [sim.client(*guest).key()]);
        assert!(sim.client(*guest).is_joined_to(*host));
    }
    assert_eq!(sim.node_stats(dying).unwrap().visits, share);
    assert_visits_clean(&sim.report());
}

#[test]
fn a_visit_follows_what_the_host_does_with_its_bubble() {
    let mut sim = Sim::new(SimConfig { seed: 36, ..SimConfig::default() });
    sim.add_node();
    let (here, there) = (bounds([10, 10], [20, 20]), bounds([74, 10], [20, 20]));
    let host = sim.add_client(ClientSpec::at(AWAY).hosting(here));
    let (stayer, mover) = (sim.add_client(ClientSpec::at(middle(here))), sim.add_client(ClientSpec::at(middle(there))));
    sim.run_until(5_000);
    assert!(is_visiting(&sim, stayer, host) && !is_visiting(&sim, mover, host));

    // The host grows its bubble: the visit carries over without a word.
    let grown = bounds([10, 10], [30, 30]);
    sim.schedule(5_000, Action::Claim(host, grown));
    sim.run_until(8_000);
    assert_eq!(visit_log(&sim, stayer), [What::VisitStarted(host)]);

    // It moves the bubble a cell away: whoever stands at the old place is far from it now and
    // leaves, and whoever stands at the new place comes in.
    sim.schedule(8_000, Action::Claim(host, there));
    sim.run_until(12_000);
    assert_eq!(visit_log(&sim, stayer), [What::VisitStarted(host), What::VisitOver(host)]);
    assert_eq!(visit_log(&sim, mover), [What::VisitStarted(host)]);
    assert_eq!(sim.client(host).visitors(), [sim.client(mover).key()]);

    // The host's device restarts: the visit ends with the old session and starts with the new.
    // So does the link, which nothing but the visit holds: the host's avatar is far away, and
    // neither is told to receive from or send to the other.
    sim.schedule(12_000, Action::Restart(host));
    sim.run_until(20_000);
    assert_eq!(visit_log(&sim, mover), [What::VisitStarted(host), What::VisitOver(host), What::VisitStarted(host)]);
    assert_eq!(sim.client(host).visitors(), [sim.client(mover).key()]);
    for (me, other) in [(mover, host), (host, mover)] {
        let view = sim.client(me).peer(other).expect("the visit keeps the two introduced");
        assert!(view.joined && !view.receive && !view.send, "{me:?} sees {other:?} as {view:?}");
        assert_eq!(sim.client(me).pair(other).joins, 2, "over a fresh link");
    }

    // It packs up, once the new visit has lasted long enough for the truth to have held the two
    // to their link: the visit is over for good.
    sim.schedule(26_000, Action::Release(host));
    sim.run_until(30_000);
    assert_eq!(visit_log(&sim, mover).last(), Some(&What::VisitOver(host)));
    assert_eq!(sim.client(mover).visits(), []);
    assert_eq!(sim.client(host).visitors(), []);
    assert_eq!(sim.node_stats(mv_sim::NodeHandle(0)).unwrap().visits, 0);
    assert_clean(&sim.report());
}
