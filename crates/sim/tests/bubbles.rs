//! Bubbles in the simulator: hosts that claim ground among crowds, churn and dying nodes, checked
//! against what only the simulator knows. The rules themselves are tested where they are written
//! (`mv-node-core`, `mv-client-core`); these scenarios are about the two keeping in step over a
//! network.

use mv_client_core::VisitStatus;
use mv_proto::{Bubble, BubbleBounds, Cell, ClaimRefusal};
use mv_sim::{Action, Churn, ClientId, ClientSpec, Movement, Report, Rng, Sim, SimConfig, What};

fn bounds(min: [i32; 2], size: [u16; 2]) -> BubbleBounds {
    BubbleBounds { min, size, height: 8 }
}

/// A host standing in the middle of the box it claims.
fn host(sim: &mut Sim, bounds: BubbleBounds) -> ClientId {
    let middle = |axis: usize| bounds.min[axis] as f32 + f32::from(bounds.size[axis]) / 2.0;
    sim.add_client(ClientSpec::at([middle(0), 0.0, middle(1)]).hosting(bounds))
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

/// `client`'s bubble as others should be shown it, if it holds `bounds`.
fn bubble_of(sim: &Sim, client: ClientId, bounds: BubbleBounds) -> Bubble {
    let client = sim.client(client);
    Bubble { host: client.key(), owner: client.identity(), bounds, max_visitors: 16 }
}

/// Fails if the run broke any rule about bubbles. For runs in which a node dies among walking
/// clients: a link that was opening through that node waits out its timeout, which the other
/// checks count against the run (see `findings.rs`) and which has nothing to do with bubbles.
fn assert_bubbles_clean(report: &Report) {
    let truth = &report.truth;
    let broken = truth.bubble_overlaps + truth.bubbles_unseen + truth.bubble_ghosts;
    assert_eq!(broken, 0, "the run disagrees with the truth about bubbles:\n{report}");
    assert_eq!(report.anomalies.protocol_errors + report.anomalies.decode_errors, 0, "{report}");
}

fn is_live(sim: &Sim, client: ClientId) -> bool {
    sim.client(client).hosting().is_some_and(|hosting| hosting.live)
}

/// What `client`'s log says about its bubble, in order.
fn hosting_log(sim: &Sim, client: ClientId) -> Vec<What> {
    let about_hosting =
        |what: &What| matches!(what, What::BubbleLive(_) | What::BubbleRefused(..) | What::BubbleSuspended);
    sim.events().iter().filter(|event| event.client == client).map(|event| event.what).filter(about_hosting).collect()
}

#[test]
fn hosts_among_a_walking_crowd_keep_their_ground_and_everyone_in_view_is_shown_every_bubble() {
    let mut sim = Sim::new(SimConfig { seed: 21, ..SimConfig::default() });
    sim.add_node();
    // Seven bubbles in six cells, two of them neighbours in one cell with exactly the gap between.
    let plots = [
        bounds([4, 4], [20, 12]),
        bounds([28, 4], [10, 30]),
        bounds([-40, 10], [16, 16]),
        bounds([-30, -50], [12, 20]),
        bounds([70, 10], [30, 30]),
        bounds([10, -60], [40, 40]),
        bounds([200, 200], [10, 10]),
    ];
    let hosts: Vec<ClientId> = plots.iter().map(|plot| host(&mut sim, *plot)).collect();
    // Walkers cross a square wider than anyone can see across, so bubbles come into and go out of
    // their view all the time.
    let mut rng = Rng::new(21, 500);
    let walkers: Vec<ClientId> = (0..30)
        .map(|_| {
            let at = [rng.range_f32(-250.0, 250.0), 0.0, rng.range_f32(-250.0, 250.0)];
            let walk = Movement::RandomWalk { min: [-250.0, -250.0], size: 500.0, speed: 6.0 };
            sim.add_client(ClientSpec::at(at).moving(walk))
        })
        .collect();
    sim.run_until(90_000);

    assert_clean(&sim.report());
    for (host, plot) in hosts.iter().zip(plots) {
        assert_eq!(hosting_log(&sim, *host), [What::BubbleLive(plot)]);
        assert!(is_live(&sim, *host));
    }
    assert_eq!(sim.node_stats(mv_sim::NodeHandle(0)).unwrap().bubbles, 7);
    // The host by the origin is shown the five bubbles within two cells, not its own and not the
    // far one. The far host is shown none.
    assert_eq!(sim.client(hosts[0]).bubbles().len(), 5);
    assert_eq!(sim.client(hosts[6]).bubbles(), []);
    // The walkers did walk in and out of view of bubbles: they were shown some, never all at once.
    let shown: Vec<usize> = walkers.iter().map(|walker| sim.client(*walker).bubbles().len()).collect();
    assert!(shown.iter().any(|count| *count > 0) && shown.iter().any(|count| *count < 7), "{shown:?}");
}

#[test]
fn the_earlier_claim_wins_and_the_ground_goes_to_the_next_to_ask_once_it_is_free() {
    let mut sim = Sim::new(SimConfig { seed: 22, ..SimConfig::default() });
    sim.add_node();
    let (plot, across) = (bounds([10, 10], [20, 20]), bounds([25, 25], [20, 20]));
    let first = host(&mut sim, plot);
    let second = sim.add_client(ClientSpec::at([40.0, 0.0, 40.0]).hosting(across).joining_at(2_000));
    let viewer = sim.add_client(ClientSpec::at([50.0, 0.0, 50.0]));
    sim.run_until(8_000);
    assert!(is_live(&sim, first));
    assert_eq!(hosting_log(&sim, second), [What::BubbleRefused(across, ClaimRefusal::Taken)]);
    assert_eq!(sim.client(second).hosting(), None);
    assert_eq!(sim.client(viewer).bubbles(), [bubble_of(&sim, first, plot)]);
    assert_eq!(sim.client(second).bubbles(), [bubble_of(&sim, first, plot)]);

    // The first host leaves. The second asks again and now has it.
    sim.schedule(8_000, Action::Leave(first));
    sim.schedule(9_000, Action::Claim(second, across));
    sim.run_until(16_000);
    assert!(is_live(&sim, second));
    let of_second = bubble_of(&sim, second, across);
    assert_eq!(sim.client(viewer).bubbles(), [of_second]);

    // Back online, the first host wants its old ground, which is no longer free.
    sim.schedule(16_000, Action::Join(first));
    sim.run_until(24_000);
    assert_eq!(hosting_log(&sim, first), [What::BubbleLive(plot), What::BubbleRefused(plot, ClaimRefusal::Taken)]);
    assert_eq!(sim.client(viewer).bubbles(), [of_second]);
    assert_clean(&sim.report());
}

#[test]
fn a_host_may_move_grow_and_pack_up_its_bubble_and_viewers_follow() {
    let mut sim = Sim::new(SimConfig { seed: 23, ..SimConfig::default() });
    sim.add_node();
    let start = bounds([10, 10], [10, 10]);
    let owner = host(&mut sim, start);
    let neighbour = host(&mut sim, bounds([30, 10], [10, 10]));
    let viewer = sim.add_client(ClientSpec::at([-20.0, 0.0, -20.0]));
    let shown = |sim: &Sim| {
        let key = sim.client(owner).key();
        sim.client(viewer).bubbles().into_iter().find(|bubble| bubble.host == key).map(|bubble| bubble.bounds)
    };
    sim.run_until(5_000);
    assert_eq!(shown(&sim), Some(start));

    // Growing up to the gap is granted; growing into it is refused and changes nothing.
    let (grown, too_far) = (bounds([10, 10], [16, 10]), bounds([10, 10], [17, 10]));
    sim.schedule(5_000, Action::Claim(owner, grown));
    sim.schedule(7_000, Action::Claim(owner, too_far));
    sim.run_until(10_000);
    assert_eq!(sim.client(owner).hosting().map(|hosting| (hosting.bounds, hosting.live)), Some((grown, true)));
    assert_eq!(shown(&sim), Some(grown));

    // Moving to another cell, then packing up.
    let moved = bounds([-50, 70], [20, 20]);
    sim.schedule(10_000, Action::Claim(owner, moved));
    sim.run_until(13_000);
    assert_eq!(shown(&sim), Some(moved));
    sim.schedule(13_000, Action::Release(owner));
    sim.run_until(16_000);
    assert_eq!(shown(&sim), None);
    assert_eq!(sim.client(owner).hosting(), None);
    assert_eq!(
        hosting_log(&sim, owner),
        [
            What::BubbleLive(start),
            What::BubbleLive(grown),
            What::BubbleRefused(too_far, ClaimRefusal::Taken),
            What::BubbleLive(moved),
        ]
    );
    assert!(is_live(&sim, neighbour));
    assert_clean(&sim.report());
}

#[test]
fn hosts_that_fight_over_ground_while_coming_and_going_never_share_it_and_leave_no_ghosts() {
    let mut config = SimConfig { seed: 24, ..SimConfig::default() };
    // Each client stays about 20 s, half of them vanish, and they come back 2 to 20 s later. Some
    // are away for longer than a vanished device's session lasts and the checks wait, so a claim
    // that outlived its host would be seen while the host is away.
    config.churn = Some(Churn { leave_rate_per_s: 0.05, vanish_fraction: 0.5, offline_ms: (2_000, 20_000) });
    let mut sim = Sim::new(config);
    let node = sim.add_node();
    // Eight plots, each wanted by three clients: two want the very same box and a third wants
    // one that overlaps it. Whoever comes online while the ground is free gets it.
    let mut hosts = Vec::new();
    for plot in 0..8 {
        let corner = [(plot % 4) * 64 + 8, (plot / 4) * 64 + 8];
        let (same, across) = (bounds(corner, [20, 20]), bounds([corner[0] + 10, corner[1] + 10], [20, 20]));
        for wanted in [same, same, across] {
            hosts.push(host(&mut sim, wanted));
        }
    }
    sim.run_until(180_000);

    let report = sim.report();
    assert_clean(&report);
    let granted: u64 = hosts.iter().map(|host| sim.client(*host).counters().claims_granted).sum();
    let refused: u64 = hosts.iter().map(|host| sim.client(*host).counters().claims_refused).sum();
    assert!(granted > 30 && refused > 30, "granted {granted}, refused {refused}:\n{report}");
    // At the end no plot has two hosts, by the hosts' own account.
    for plot in hosts.chunks(3) {
        let live = plot.iter().filter(|host| is_live(&sim, **host)).count();
        assert!(live <= 1, "{live} hosts are live on one plot");
    }

    // The coming and going stops and everybody comes back. Whoever left a plot free has claimed
    // it again unless a rival had it by then, so every plot has its one host. The node holds
    // exactly those claims, and exactly the visits the clients say they are on: nothing of
    // anybody's earlier sessions is left in it.
    sim.stop_churn();
    sim.run_until(215_000);
    assert!(sim.client_ids().all(|client| sim.client(client).is_online()));
    for plot in hosts.chunks(3) {
        let live = plot.iter().filter(|host| is_live(&sim, **host)).count();
        assert_eq!(live, 1, "{live} hosts are live on one plot");
    }
    let stats = sim.node_stats(node).unwrap();
    assert_eq!(stats.bubbles, 8);
    let visiting = |client: &ClientId| {
        sim.client(*client).visits().iter().filter(|visit| visit.status == VisitStatus::Visiting).count()
    };
    let (visiting, listed): (usize, usize) =
        (hosts.iter().map(visiting).sum(), hosts.iter().map(|host| sim.client(*host).visitors().len()).sum());
    assert!(visiting > 0, "no would-be host visits the bubble that has its ground");
    assert_eq!((stats.visits, listed), (visiting, visiting), "{}", sim.report());
    assert_clean(&sim.report());
}

#[test]
fn with_three_nodes_each_bubble_goes_down_with_the_node_that_arbitrates_its_cell_and_comes_back_with_it() {
    let mut sim = Sim::new(SimConfig { seed: 25, ..SimConfig::default() });
    let nodes = [sim.add_node(), sim.add_node(), sim.add_node()];
    // One host in each of sixteen cells, which the three nodes share out between them.
    let cells: Vec<Cell> = (-2..2).flat_map(|x| (-2..2).map(move |z| Cell { x, z })).collect();
    let hosts: Vec<(ClientId, Cell)> = cells
        .iter()
        .map(|cell| (host(&mut sim, bounds([cell.x * 64 + 20, cell.z * 64 + 20], [24, 24])), *cell))
        .collect();
    let mut rng = Rng::new(25, 500);
    for _ in 0..12 {
        let at = [rng.range_f32(-120.0, 120.0), 0.0, rng.range_f32(-120.0, 120.0)];
        sim.add_client(ClientSpec::at(at).moving(Movement::RandomWalk {
            min: [-120.0, -120.0],
            size: 240.0,
            speed: 3.0,
        }));
    }
    let held_by = |sim: &Sim, node| hosts.iter().filter(|(_, cell)| sim.arbiter(*cell) == Some(node)).count();
    let shares: Vec<usize> = nodes.iter().map(|node| held_by(&sim, *node)).collect();
    assert!(shares.iter().all(|share| *share > 0), "{shares:?}");

    sim.run_until(10_000);
    assert!(hosts.iter().all(|(host, _)| is_live(&sim, *host)));
    for (node, share) in nodes.iter().zip(&shares) {
        assert_eq!(sim.node_stats(*node).unwrap().bubbles, *share, "each node holds exactly its own cells' claims");
    }
    assert_clean(&sim.report());

    // The first node dies. Its bubbles are down, the others never notice.
    sim.schedule(10_000, Action::KillNode(nodes[0]));
    sim.run_until(25_000);
    for (host, cell) in &hosts {
        let on_dead_node = sim.arbiter(*cell) == Some(nodes[0]);
        assert_eq!(is_live(&sim, *host), !on_dead_node);
        let suspended = hosting_log(&sim, *host).contains(&What::BubbleSuspended);
        assert_eq!(suspended, on_dead_node);
    }
    assert_bubbles_clean(&sim.report());

    // A fresh node in its place remembers nothing; the hosts claim again and are all back.
    sim.schedule(25_000, Action::StartNode(nodes[0]));
    sim.run_until(45_000);
    assert!(hosts.iter().all(|(host, _)| is_live(&sim, *host)));
    assert_eq!(sim.node_stats(nodes[0]).unwrap().bubbles, shares[0]);
    assert_bubbles_clean(&sim.report());
}

#[test]
fn a_host_that_restarts_or_vanishes_gets_its_ground_back_unless_somebody_took_it_meanwhile() {
    let mut sim = Sim::new(SimConfig { seed: 26, ..SimConfig::default() });
    sim.add_node();
    let plot = bounds([10, 10], [20, 20]);
    let owner = host(&mut sim, plot);
    let viewer = sim.add_client(ClientSpec::at([50.0, 0.0, 50.0]));
    let rival = sim.add_client(ClientSpec::at([45.0, 0.0, 45.0]));
    sim.run_until(5_000);

    // A restart: the device is back at once with the same keys, and claims again.
    sim.schedule(5_000, Action::Restart(owner));
    sim.run_until(12_000);
    assert_eq!(hosting_log(&sim, owner), [What::BubbleLive(plot), What::BubbleLive(plot)]);
    assert_eq!(sim.client(viewer).bubbles().len(), 1);

    // It vanishes. Its claim lasts as long as its session at the node, so a rival who asks at
    // once is refused, and one who asks after the session has run out is not.
    sim.schedule(12_000, Action::Vanish(owner));
    sim.schedule(13_000, Action::Claim(rival, plot));
    sim.schedule(30_000, Action::Claim(rival, plot));
    sim.run_until(35_000);
    assert_eq!(hosting_log(&sim, rival), [What::BubbleRefused(plot, ClaimRefusal::Taken), What::BubbleLive(plot)]);
    assert_eq!(sim.client(viewer).bubbles().len(), 1);
    assert_eq!(sim.client(viewer).bubbles()[0].host, sim.client(rival).key());

    sim.schedule(35_000, Action::Join(owner));
    sim.run_until(42_000);
    assert_eq!(hosting_log(&sim, owner).last(), Some(&What::BubbleRefused(plot, ClaimRefusal::Taken)));
    assert_clean(&sim.report());
}
