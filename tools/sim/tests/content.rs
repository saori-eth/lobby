//! Content in the simulator: hosts that serve a scene to the visitors of their blocks over the
//! `blob` channel, among caps, crowds, churn, reloads, dying nodes and thin uplinks, checked
//! against what only the simulator knows. The rules themselves are tested where they are written
//! (`mv-proto`, `mv-content`); these scenarios are about the content machine, the client and the
//! node keeping in step over a network that carries bytes at a rate.

use mv_client_core::VisitStatus;
use mv_content::{ContentConfig, SceneStatus};
use mv_proto::{BlockBounds, DISTRICT_SIZE_M, District, PersonFile};
use mv_sim::{
    Action, Churn, ClientId, ClientSpec, Movement, Report, Rng, Rotten, SceneSpec, Sim, SimConfig, TruthReport, What,
};

const KIB: u32 = 1024;

fn bounds(min: [i32; 2], size: [u16; 2]) -> BlockBounds {
    BlockBounds { min, size, height: 8 }
}

/// Far from every block in these scenarios, and from everybody else: where a host's avatar
/// stands when it should not be near its own block.
const AWAY: [f32; 3] = [-900.0, 0.0, -900.0];

/// The middle of a box, on the ground.
fn middle(bounds: BlockBounds) -> [f32; 3] {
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
        + anomalies.rejected
        + anomalies.blob_protocol_errors
        + anomalies.blob_sends_refused;
    assert_eq!(bad, 0, "the run had anomalies:\n{report}");
}

/// Fails if the run broke any rule about blocks, visits or content. For runs in which devices
/// vanish or a node dies: sessions then expire and links wait out their timeouts, which the
/// other checks count against the run (see `findings.rs`).
fn assert_content_clean(report: &Report) {
    let truth = &report.truth;
    let broken = truth.block_overlaps
        + truth.blocks_unseen
        + truth.block_ghosts
        + truth.visitors_over_cap
        + truth.visitor_mismatches
        + truth.visits_missing
        + truth.visit_ghosts
        + truth.visits_unlinked
        + truth.unbalanced_visit_events
        + truth.scenes_missing
        + truth.scenes_stale
        + truth.blobs_corrupt
        + truth.served_strangers
        + truth.told_strangers
        + truth.stray_requests
        + truth.poses_starved;
    assert_eq!(broken, 0, "the run disagrees with the truth about content:\n{report}");
    let anomalies = &report.anomalies;
    let bad = anomalies.protocol_errors
        + anomalies.decode_errors
        + anomalies.oversize_messages
        + anomalies.busy_loops
        + anomalies.blob_protocol_errors
        + anomalies.blob_sends_refused;
    assert_eq!(bad, 0, "the run had anomalies:\n{report}");
}

/// Fails if no visitor was held to its host's scene in the run: `scenes_missing` and
/// `scenes_stale` are then zero whatever the visitors hold, and a clean report says nothing
/// about scenes.
fn assert_scenes_were_checked(report: &Report) {
    assert!(report.scenes_checked > 0, "no visitor was ever held to its host's scene:\n{report}");
}

/// Whether `visitor`'s own client says it is a visitor of `host`'s block.
fn is_visiting(sim: &Sim, visitor: ClientId, host: ClientId) -> bool {
    let key = sim.client(host).key();
    sim.client(visitor).visits().iter().any(|visit| visit.host == key && visit.status == VisitStatus::Visiting)
}

/// When `client`'s content machine reported each scene of `host` complete, in order.
fn completed_at(sim: &Sim, client: ClientId, host: ClientId) -> Vec<u64> {
    let complete = What::SceneComplete(host);
    sim.events()
        .iter()
        .filter(|event| event.client == client && event.what == complete)
        .map(|event| event.at_ms)
        .collect()
}

/// What `client`'s log says about the scenes of the hosts it visits, in order.
fn scene_log(sim: &Sim, client: ClientId) -> Vec<What> {
    let about_scenes = |what: &What| {
        matches!(
            what,
            What::SceneKnown(_)
                | What::SceneComplete(_)
                | What::SceneRefused(_)
                | What::SceneStalled(_)
                | What::SceneGone(_)
        )
    };
    sim.events().iter().filter(|event| event.client == client).map(|event| event.what).filter(about_scenes).collect()
}

#[test]
fn visitors_of_one_host_fetch_a_scene_of_awkward_blob_sizes_whole_and_nobody_else_is_sent_any_of_it() {
    let mut sim = Sim::new(SimConfig { seed: 51, ..SimConfig::default() });
    sim.add_node();
    let plot = bounds([12, 12], [20, 20]);
    // One byte, a byte either side of one chunk and of two, a blob that needs its values, one
    // that ends a byte into a chunk, and two of one length.
    let lens = [1, 16 * KIB - 1, 16 * KIB, 16 * KIB + 1, 32 * KIB, 32 * KIB + 1, 100_000, 100_000, 1024 * KIB + 1];
    let scene = SceneSpec::with_blobs(&lens);
    let host = sim.add_client(ClientSpec::at(AWAY).hosting(plot).serving(scene.clone()));
    let guests: Vec<ClientId> =
        (0..3).map(|n| sim.add_client(ClientSpec::at([14.0 + 4.0 * n as f32, 0.0, 20.0]))).collect();
    // In view of the block and joined to the guests, but 20 m from the box: not a visitor.
    let onlooker = sim.add_client(ClientSpec::at([20.0, 0.0, 52.0]));
    // Beside the host's avatar, far from the block: joined to the host, and not a visitor.
    let neighbour = sim.add_client(ClientSpec::at([AWAY[0] + 3.0, 0.0, AWAY[2]]));
    sim.run_until(30_000);

    let served = sim.client(host).serving().expect("the host serves a scene");
    for guest in &guests {
        assert!(is_visiting(&sim, *guest, host));
        assert!(sim.client(*guest).holds_scene_of(host), "{:?}", sim.client(*guest).scene_of(host));
        let view = sim.client(*guest).scene_of(host).expect("a visitor shows the scene");
        assert_eq!((view.manifest, view.status), (served, SceneStatus::Complete));
        assert_eq!((view.progress.blobs, view.progress.bytes), (lens.len() as u32, scene.bytes()));
        assert_eq!(scene_log(&sim, *guest), [What::SceneKnown(host), What::SceneComplete(host)]);
        // The cache holds the blobs and the manifest, and nothing else.
        assert_eq!(sim.client(*guest).cache_len(), scene.bytes() + u64::from(served.len));
        // What it received is the scene, the values of its blobs and a few bytes around each
        // chunk: nothing was sent twice.
        let received = sim.client(*guest).counters().blob_rx_bytes;
        assert!((scene.bytes()..scene.bytes() + scene.bytes() / 50).contains(&received), "{received} bytes");
        // The host named its scene to it once.
        assert_eq!(sim.client(*guest).pair(host).scenes, 1);
    }
    // The onlooker is joined to the guests and was never sent a byte on a `blob` channel, nor
    // does it show a scene.
    assert!(guests.iter().all(|guest| sim.client(onlooker).is_joined_to(*guest)));
    assert!(!sim.client(onlooker).is_joined_to(host));
    assert_eq!(sim.client(onlooker).counters().blob_rx_bytes, 0);
    assert_eq!(sim.client(onlooker).scenes(), []);
    assert_eq!(sim.client(onlooker).cache_len(), 0);
    // The neighbour has a link to the host, and nothing came over it but poses: the host did
    // not name its scene to it, and sent it no byte on the `blob` channel.
    assert!(sim.client(neighbour).is_joined_to(host) && sim.client(host).is_joined_to(neighbour));
    assert_eq!(sim.client(neighbour).pair(host).scenes, 0);
    assert_eq!(sim.client(neighbour).counters().blob_rx_bytes, 0);
    assert_eq!(sim.client(neighbour).scenes(), []);
    assert_eq!(sim.client(neighbour).cache_len(), 0);
    // Guests are not hosts: they sent requests and nothing more.
    let asked: u64 = guests.iter().map(|guest| sim.client(*guest).counters().blob_tx_bytes).sum();
    assert!(asked > 0 && asked < 3_000, "{asked} bytes of requests");

    let report = sim.report();
    assert_clean(&report);
    assert_eq!(report.scene_fetch_ms.count, 3, "{report}");
    assert_scenes_were_checked(&report);
}

#[test]
fn those_waiting_outside_a_full_block_are_sent_nothing_until_they_are_admitted() {
    let mut sim = Sim::new(SimConfig { seed: 52, ..SimConfig::default() });
    sim.add_node();
    let plot = bounds([12, 12], [20, 20]);
    let scene = SceneSpec::of(6, 600 * KIB);
    let host = sim.add_client(ClientSpec::at(AWAY).hosting(plot).max_visitors(2).serving(scene.clone()));
    // Five clients come to stand in the block, a second apart. It serves two.
    let guests: Vec<ClientId> = (0..5)
        .map(|n| {
            let at = [12.0 + 3.0 * n as f32, 0.0, 20.0];
            sim.add_client(ClientSpec::at(at).joining_at(2_000 + 1_000 * n as u64))
        })
        .collect();
    sim.run_until(15_000);

    // The first two are in and hold the scene. The others stand in the same place, are joined
    // to those two, and have been sent nothing: they are not linked to the host at all.
    for guest in &guests[..2] {
        assert!(sim.client(*guest).holds_scene_of(host));
    }
    let waiting = |sim: &Sim, guest: ClientId| {
        let client = sim.client(guest);
        !is_visiting(sim, guest, host)
            && !client.is_joined_to(host)
            && client.scenes().is_empty()
            && client.cache_len() == 0
            && client.counters().blob_rx_bytes == 0
    };
    for guest in &guests[2..] {
        assert!(waiting(&sim, *guest), "{guest:?}");
        assert!(sim.client(*guest).is_joined_to(guests[0]));
    }

    // One of the two walks out. Its scene is gone and its blobs are kept. One of those waiting
    // is admitted within the time a refused visitor waits before it asks again, and fetches the
    // scene; the other two still have nothing.
    sim.schedule(15_000, Action::Teleport(guests[0], AWAY));
    sim.run_until(25_000);
    assert_eq!(scene_log(&sim, guests[0]), [What::SceneKnown(host), What::SceneComplete(host), What::SceneGone(host)]);
    assert_eq!(sim.client(guests[0]).scenes(), []);
    assert!(sim.client(guests[0]).cache_len() > scene.bytes());
    let admitted: Vec<ClientId> = guests[2..].iter().copied().filter(|guest| is_visiting(&sim, *guest, host)).collect();
    assert_eq!(admitted.len(), 1);
    assert!(sim.client(admitted[0]).holds_scene_of(host));
    assert_eq!(guests[2..].iter().filter(|guest| waiting(&sim, **guest)).count(), 2);
    let report = sim.report();
    assert_clean(&report);
    assert_scenes_were_checked(&report);
}

#[test]
fn a_crowd_walking_among_several_hosts_fetches_what_it_stays_for_and_keeps_what_it_has() {
    let mut sim = Sim::new(SimConfig { seed: 53, ..SimConfig::default() });
    sim.add_node();
    // Five blocks in a square the crowd walks across, each serving two or three visitors, so
    // that some are full much of the time. Each serves a scene of its own size: the smallest is
    // fetched in a round trip or two, the largest takes most of the time a walker is in reach.
    let plots = [
        (bounds([12, 12], [14, 14]), 2, SceneSpec::of(3, 40 * KIB)),
        (bounds([36, 12], [14, 14]), 2, SceneSpec::with_blobs(&[1, 5 * KIB, 70 * KIB, 200 * KIB])),
        (bounds([40, 40], [20, 20]), 3, SceneSpec::of(12, 300 * KIB)),
        (bounds([-50, 12], [24, 30]), 3, SceneSpec::of(2, 600 * KIB)),
        (bounds([-42, -50], [30, 20]), 2, SceneSpec::of(1, 150 * KIB)),
    ];
    let hosts: Vec<ClientId> = plots
        .iter()
        .enumerate()
        .map(|(n, (plot, cap, scene))| {
            // Two hosts stand in their own blocks, the others are away.
            let at = if n < 2 { middle(*plot) } else { [AWAY[0] - 200.0 * n as f32, 0.0, AWAY[2]] };
            sim.add_client(ClientSpec::at(at).hosting(*plot).max_visitors(*cap).serving(scene.clone()))
        })
        .collect();
    let mut rng = Rng::new(53, 500);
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
    assert_scenes_were_checked(&report);
    let count = |what: fn(ClientId) -> What| {
        let wanted: Vec<What> = hosts.iter().map(|host| what(*host)).collect();
        sim.events().iter().filter(|event| wanted.contains(&event.what)).count()
    };
    let (started, known, complete, gone) =
        (count(What::VisitStarted), count(What::SceneKnown), count(What::SceneComplete), count(What::SceneGone));
    // Most visits lasted long enough for the scene: a walker crosses a block in a few seconds.
    assert!(
        started > 100 && known > 100 && complete > known * 9 / 10,
        "started {started}, known {known}, complete {complete}:\n{report}"
    );
    assert!(gone > 100, "{gone} scenes gone");
    // A walker that comes back to a block holds its scene already: it is complete the moment
    // the manifest is known, and nothing is fetched for it. So the walkers were told of many
    // more bytes of complete scenes than they received, and received little more than they
    // hold: only the chunks of blobs a visit ended in the middle of were sent for nothing.
    assert_eq!(report.scene_fetch_ms.min, 0.0, "{report}");
    let mut told = 0;
    for (host, (_, _, scene)) in hosts.iter().zip(&plots) {
        let times: usize = walkers.iter().map(|walker| completed_at(&sim, *walker, *host).len()).sum();
        assert!(times > 10, "{host:?}'s scene was fetched {times} times");
        told += times as u64 * scene.bytes();
    }
    let received: u64 = walkers.iter().map(|walker| sim.client(*walker).counters().blob_rx_bytes).sum();
    let held: u64 = walkers.iter().map(|walker| sim.client(*walker).cache_len()).sum();
    assert!(told > received * 3 / 2 && received < held + held / 10, "told {told}, received {received}, held {held}");
}

#[test]
fn hosts_and_visitors_that_come_and_go_and_restart_end_up_with_every_visitor_holding_its_hosts_scene() {
    let mut config = SimConfig { seed: 54, ..SimConfig::default() };
    // Each client stays about 25 s, half of them vanish, and they come back 2 to 20 s later.
    config.churn = Some(Churn { leave_rate_per_s: 0.04, vanish_fraction: 0.5, offline_ms: (2_000, 20_000) });
    // A scene takes a few seconds to send, so that comings and goings fall in the middle of it.
    config.content.upload_bytes_per_s = 128 * KIB;
    let mut sim = Sim::new(config);
    sim.add_node();
    let plots = [bounds([12, 12], [20, 20]), bounds([42, 12], [20, 20]), bounds([12, 42], [20, 20])];
    let hosts: Vec<ClientId> = plots
        .iter()
        .enumerate()
        .map(|(n, plot)| {
            let at = [AWAY[0] - 200.0 * n as f32, 0.0, AWAY[2]];
            let scene = SceneSpec::of(5, (200 + 100 * n as u32) * KIB);
            sim.add_client(ClientSpec::at(at).hosting(*plot).max_visitors(4).serving(scene))
        })
        .collect();
    let mut rng = Rng::new(54, 500);
    let walkers: Vec<ClientId> = (0..18)
        .map(|_| {
            let at = [rng.range_f32(0.0, 64.0), 0.0, rng.range_f32(0.0, 64.0)];
            let walk = Movement::RandomWalk { min: [-10.0, -10.0], size: 84.0, speed: 2.0 };
            sim.add_client(ClientSpec::at(at).moving(walk))
        })
        .collect();
    // Besides the random comings and goings, every host's device restarts now and then, and
    // reloads its block now and then, whoever is fetching from it.
    for (n, host) in hosts.iter().enumerate() {
        for round in 0..6 {
            sim.schedule(20_000 + 37_000 * round + 9_000 * n as u64, Action::Restart(*host));
            sim.schedule(31_000 + 37_000 * round + 5_000 * n as u64, Action::Reload(*host));
        }
    }
    sim.run_until(240_000);

    let report = sim.report();
    assert_content_clean(&report);
    let complete: u64 = walkers.iter().map(|walker| sim.client(*walker).counters().scenes_completed).sum();
    let gone = sim.events().iter().filter(|event| matches!(event.what, What::SceneGone(_))).count();
    assert!(complete > 60 && gone > 60, "complete {complete}, gone {gone}:\n{report}");

    // The coming and going stops, everybody comes back and stands still. Then every client
    // that is a visitor holds its host's scene, and nobody shows a scene of a host it does not
    // visit.
    sim.stop_churn();
    for walker in &walkers {
        sim.schedule(265_000, Action::SetMovement(*walker, Movement::Still));
    }
    sim.run_until(300_000);
    assert!(sim.client_ids().all(|client| sim.client(client).is_online()));
    let mut visits = 0;
    for walker in &walkers {
        for host in &hosts {
            let visiting = is_visiting(&sim, *walker, *host);
            visits += usize::from(visiting);
            assert_eq!(sim.client(*walker).holds_scene_of(*host), visiting, "{walker:?} and {host:?}");
            assert_eq!(sim.client(*walker).scene_of(*host).is_some(), visiting, "{walker:?} and {host:?}");
        }
    }
    assert!(visits > 3, "only {visits} walkers came to rest near a block");
    let report = sim.report();
    assert_content_clean(&report);
    assert_scenes_were_checked(&report);
}

#[test]
fn with_three_nodes_a_fetch_goes_on_under_one_dying_node_and_is_given_up_whole_with_both() {
    let mut config = SimConfig { seed: 55, ..SimConfig::default() };
    // Half a megabyte at 64 KiB a second: eight seconds for a scene.
    config.content.upload_bytes_per_s = 64 * KIB;
    let mut sim = Sim::new(config);
    let nodes = [sim.add_node(), sim.add_node(), sim.add_node()];
    // One block in each of nine districts and one guest standing in it. Every other host is away,
    // as in `visits.rs`: only the two nodes that arbitrate a block list such a host and its guest
    // to each other, so their link ends with those nodes. The hosts between them stand in their
    // own blocks, 4 m from their guests: every node lists those two to each other, and their
    // link outlives the visit.
    let scene = SceneSpec::of(4, 512 * KIB);
    let districts: Vec<District> = (0..3).flat_map(|x| (0..3).map(move |z| District { x, z })).collect();
    let pairs: Vec<(ClientId, ClientId, District, bool)> = districts
        .iter()
        .enumerate()
        .map(|(n, district)| {
            let plot = bounds([district.x * DISTRICT_SIZE_M + 20, district.z * DISTRICT_SIZE_M + 20], [24, 24]);
            let at_home = n % 2 == 1;
            let [x, y, z] = middle(plot);
            let at = if at_home { [x + 4.0, y, z] } else { [AWAY[0] - 200.0 * n as f32, 0.0, AWAY[2]] };
            let host = sim.add_client(ClientSpec::at(at).hosting(plot).serving(scene.clone()));
            let guest = sim.add_client(ClientSpec::at(middle(plot)));
            (host, guest, *district, at_home)
        })
        .collect();
    // Two nodes die, one after the other. Some blocks have just those two.
    let goes_down = |sim: &Sim, district: &District| !sim.arbiters(*district).contains(&nodes[2]);
    let share = pairs.iter().filter(|(_, _, district, _)| goes_down(&sim, district)).count();
    assert!(share > 0 && share < pairs.len(), "{share} of the districts have the two nodes that die");
    // Among those blocks there is a host of either kind.
    let at_home = pairs.iter().filter(|(_, _, district, at_home)| *at_home && goes_down(&sim, district)).count();
    assert!(at_home > 0 && at_home < share, "{at_home} of the {share} hosts are at home");

    // Five seconds in, every guest is in the middle of its host's scene.
    sim.run_until(5_000);
    for (host, guest, _, _) in &pairs {
        let view = sim.client(*guest).scene_of(*host).expect("the scene is known");
        assert_eq!(view.status, SceneStatus::Blobs);
        assert!(view.progress.bytes > 64 * u64::from(KIB) && view.progress.bytes < scene.bytes(), "{view:?}");
    }

    // One node dies, and nobody's fetch notices.
    sim.schedule(5_000, Action::KillNode(nodes[0]));
    sim.run_until(6_000);
    for (host, guest, _, _) in &pairs {
        assert_eq!(scene_log(&sim, *guest), [What::SceneKnown(*host)]);
        assert_eq!(sim.client(*guest).pair(*host).lefts, 0);
    }

    // The other dies. The visits to the blocks that had those two are over, and with them the
    // fetches: the scene is gone. The link to a host that is away is closed, and whatever was
    // asked on it went with it. The link to a host at home stays open, and the guest gave up on it
    // what it had asked: a request left open there when the visit was reported over would be
    // counted as a stray one, and the run is clean. The other guests finish.
    sim.schedule(6_000, Action::KillNode(nodes[1]));
    sim.run_until(20_000);
    assert_content_clean(&sim.report());
    for (host, guest, district, at_home) in &pairs {
        let down = goes_down(&sim, district);
        assert_eq!(is_visiting(&sim, *guest, *host), !down);
        assert_eq!(sim.client(*guest).is_joined_to(*host), !down || *at_home, "{guest:?} and {host:?}");
        assert_eq!(sim.client(*guest).pair(*host).lefts, u64::from(down && !*at_home), "{guest:?} and {host:?}");
        assert_eq!(sim.client(*guest).holds_scene_of(*host), !down);
        assert_eq!(sim.client(*guest).scene_of(*host).is_some(), !down);
        let expected = if down {
            vec![What::SceneKnown(*host), What::SceneGone(*host)]
        } else {
            vec![What::SceneKnown(*host), What::SceneComplete(*host)]
        };
        assert_eq!(scene_log(&sim, *guest), expected);
    }

    // Fresh nodes in their places: the hosts claim again, the guests are visitors again, and
    // each fetches what it did not have whole. The blobs it had whole it kept.
    sim.schedule(25_000, Action::StartNode(nodes[0]));
    sim.schedule(25_000, Action::StartNode(nodes[1]));
    sim.run_until(60_000);
    for (host, guest, district, _) in &pairs {
        assert!(sim.client(*guest).holds_scene_of(*host));
        let received = sim.client(*guest).counters().blob_rx_bytes;
        let twice = 2 * scene.bytes();
        assert!(received < twice, "{guest:?} received {received} bytes");
        if goes_down(&sim, district) {
            assert_eq!(scene_log(&sim, *guest)[2..], [What::SceneKnown(*host), What::SceneComplete(*host)]);
            assert!(received > scene.bytes(), "{guest:?} received {received} bytes");
        }
    }
    let report = sim.report();
    assert_content_clean(&report);
    assert_scenes_were_checked(&report);
}

#[test]
fn a_host_that_reloads_again_and_again_is_followed_by_every_visitor_to_the_scene_it_ends_on() {
    let mut sim = Sim::new(SimConfig { seed: 56, ..SimConfig::default() });
    sim.add_node();
    let plot = bounds([12, 12], [20, 20]);
    let scene = SceneSpec::of(8, 800 * KIB);
    let host = sim.add_client(ClientSpec::at(AWAY).hosting(plot).serving(scene.clone()));
    let guests: Vec<ClientId> =
        (0..4).map(|n| sim.add_client(ClientSpec::at([13.0 + 4.0 * n as f32, 0.0, 20.0]))).collect();
    sim.run_until(10_000);
    let first = sim.client(host).serving().expect("the host serves a scene");
    assert!(guests.iter().all(|guest| sim.client(*guest).holds_scene_of(host)));
    let received =
        |sim: &Sim| -> Vec<u64> { guests.iter().map(|guest| sim.client(*guest).counters().blob_rx_bytes).collect() };

    // One reload, alone: one blob of the eight is new. Each guest fetches the new manifest and
    // that blob, and nothing it holds already.
    let before = received(&sim);
    sim.schedule(10_000, Action::Reload(host));
    sim.run_until(15_000);
    let second = sim.client(host).serving().expect("the host serves a scene");
    assert_ne!(first, second);
    for (guest, (before, after)) in guests.iter().zip(before.iter().zip(received(&sim))) {
        assert!(sim.client(*guest).holds_scene_of(host));
        let more = after - before;
        let blob = u64::from(100 * KIB);
        assert!((blob..blob + 2 * u64::from(KIB)).contains(&more), "{guest:?} received {more} bytes more");
    }

    // Then one every 300 ms for fifteen seconds: sooner than a blob is fetched over the slower
    // links, so a new scene is named while the one before is being fetched.
    for reload in 0..50 {
        sim.schedule(15_000 + 300 * reload, Action::Reload(host));
    }
    sim.run_until(40_000);
    let last = sim.client(host).serving().expect("the host serves a scene");
    assert_ne!(second, last);
    let mut fell_behind = 0;
    for (guest, received) in guests.iter().zip(received(&sim)) {
        // Every guest ends on the scene the host ends on, whole.
        assert!(sim.client(*guest).holds_scene_of(host));
        let view = sim.client(*guest).scene_of(host).expect("a visitor shows the scene");
        assert_eq!((view.manifest, view.status), (last, SceneStatus::Complete));
        // It heard of every scene, in order, and completed those it had the time for.
        let log = scene_log(&sim, *guest);
        let known = log.iter().filter(|what| **what == What::SceneKnown(host)).count();
        let complete = log.iter().filter(|what| **what == What::SceneComplete(host)).count();
        assert_eq!(known, 52, "{guest:?}");
        assert!((3..=52).contains(&complete), "{guest:?} completed {complete} scenes");
        assert_eq!(log.last(), Some(&What::SceneComplete(host)));
        fell_behind += usize::from(complete < 40);
        // Each reload made one blob of 100 KiB new. No guest received more than the first scene
        // and one blob for each reload, with their manifests: no blob was sent to it twice.
        let most = (scene.bytes() + 51 * u64::from(100 * KIB)) * 21 / 20;
        assert!(received < most, "{guest:?} received {received} bytes");
    }
    assert!(fell_behind > 0, "no guest was ever behind: the reloads were too slow to test anything");
    assert_clean(&sim.report());

    // A visitor is held to a scene only when the scene has stood for the time it takes to
    // fetch, and none of these did. The last one does, a quarter of a minute on.
    sim.run_until(55_000);
    let report = sim.report();
    assert_clean(&report);
    assert_scenes_were_checked(&report);
}

/// A host on a quarter of a megabyte a second, standing in its own block among twelve
/// visitors who all arrive at once, and its upload rate as `upload_bytes_per_s` sets it.
fn a_host_on_a_thin_uplink(upload_bytes_per_s: u32, seed: u64) -> (Sim, ClientId, Vec<ClientId>) {
    let mut config = SimConfig { seed, ..SimConfig::default() };
    config.content = ContentConfig { upload_bytes_per_s, ..config.content };
    let mut sim = Sim::new(config);
    sim.add_node();
    let plot = bounds([12, 12], [20, 20]);
    let scene = SceneSpec::of(8, 1024 * KIB);
    // It is never quite still, so it sends its poses at the full rate.
    let host = ClientSpec::at(middle(plot)).moving(Movement::Fidget).hosting(plot).serving(scene).uplink(256 * KIB);
    let host = sim.add_client(host);
    let guests: Vec<ClientId> = (0..12)
        .map(|n| sim.add_client(ClientSpec::at([12.0 + 5.0 * (n % 4) as f32, 0.0, 13.0 + 6.0 * (n / 4) as f32])))
        .collect();
    (sim, host, guests)
}

#[test]
fn twelve_visitors_of_a_host_on_a_thin_uplink_all_finish_at_about_the_same_time_and_its_poses_keep_coming() {
    // The host sends at three quarters of what its uplink carries: twelve megabytes in 64 s.
    let (mut sim, host, guests) = a_host_on_a_thin_uplink(192 * KIB, 57);
    sim.run_until(90_000);

    let report = sim.report();
    assert_clean(&report);
    assert!(guests.iter().all(|guest| sim.client(*guest).holds_scene_of(host)));
    // Nobody is served first: the last visitor to finish waited little longer than the first,
    // and all of them about as long as the whole of it takes at the host's rate.
    let finished: Vec<u64> = guests.iter().map(|guest| completed_at(&sim, *guest, host)[0]).collect();
    let (first, last) = (*finished.iter().min().unwrap(), *finished.iter().max().unwrap());
    assert!(first > 55_000 && last < 75_000 && last - first < first / 8, "{finished:?}");
    // The host's avatar is among its visitors, and its poses kept their rate all the while:
    // the uplink was never asked for more than it carries.
    assert_eq!(report.truth.poses_starved, 0);
    assert!(report.staleness.near.count > 1_000 && report.staleness.near.max < 400.0, "{report}");

    // Twelve visitors are given twice the time the twelve take together before each is held
    // to the scene: that is more than a minute on from here.
    assert_eq!(report.scenes_checked, 0, "{report}");
    sim.run_until(170_000);
    let report = sim.report();
    assert_clean(&report);
    assert_scenes_were_checked(&report);
}

#[test]
fn a_host_that_sends_more_than_its_uplink_carries_starves_its_own_poses_and_is_caught() {
    // The same host and visitors, with the upload rate left at a megabyte a second: four times
    // what the uplink carries. Every link keeps its window full, the uplink's queue is twelve
    // windows long, and each pose of the host waits behind it. A rate sixteen times the uplink,
    // or sixty-four, starves them no less and is caught no less: what a pose may wait is
    // measured by the uplink, not by a rate that was set too high.
    for times in [4, 16, 64] {
        let (mut sim, _, guests) = a_host_on_a_thin_uplink(times * 256 * KIB, 57);
        sim.run_until(30_000);
        let report = sim.report();
        let expected = TruthReport { poses_starved: guests.len() as u64, ..TruthReport::default() };
        assert_eq!(report.truth, expected, "at {times} times the uplink:\n{report}");
    }

    // One that stands still owes a pose a second, and is caught as well when those wait behind its
    // blobs. The wait comes and goes with the second, so a visitor may be counted more than once.
    let (mut sim, host, guests) = a_host_on_a_thin_uplink(16 * 256 * KIB, 57);
    sim.schedule(0, Action::SetMovement(host, Movement::Still));
    sim.run_until(30_000);
    let report = sim.report();
    let starved = report.truth.poses_starved;
    assert!(starved >= guests.len() as u64, "{report}");
    assert_eq!(report.truth, TruthReport { poses_starved: starved, ..TruthReport::default() }, "{report}");
}

/// One host away from its block and one guest standing in it, the two as `host` and `guest`
/// make them.
fn a_host_and_a_guest(seed: u64, host: ClientSpec, guest: ClientSpec) -> (Sim, ClientId, ClientId) {
    let mut sim = Sim::new(SimConfig { seed, ..SimConfig::default() });
    sim.add_node();
    let host = sim.add_client(host);
    let guest = sim.add_client(guest);
    (sim, host, guest)
}

const PLOT: BlockBounds = BlockBounds { min: [12, 12], size: [20, 20], height: 8 };

/// Where a guest of the block on [`PLOT`] stands.
const INSIDE: [f32; 3] = [20.0, 0.0, 20.0];

#[test]
fn a_visitor_that_never_hears_of_its_hosts_scene_is_counted_as_missing_it() {
    let host = ClientSpec::at(AWAY).hosting(PLOT).serving(SceneSpec::of(3, 90 * KIB));
    let (mut sim, host, guest) = a_host_and_a_guest(61, host, ClientSpec::at(INSIDE).never_hearing_scenes());
    sim.run_until(20_000);
    assert!(is_visiting(&sim, guest, host));
    assert!(!sim.client(guest).holds_scene_of(host));
    let report = sim.report();
    assert_eq!(report.truth, TruthReport { scenes_missing: 1, ..TruthReport::default() }, "{report}");

    // Counted once while it lasts, and counted again in the next measured window.
    sim.run_until(30_000);
    assert_eq!(sim.report().truth.scenes_missing, 1);
    sim.reset_measurements();
    sim.run_until(50_000);
    let report = sim.report();
    assert_eq!(report.truth, TruthReport { scenes_missing: 1, ..TruthReport::default() }, "{report}");
}

#[test]
fn a_visitor_that_misses_a_reload_is_counted_as_showing_a_stale_scene() {
    let host = ClientSpec::at(AWAY).hosting(PLOT).serving(SceneSpec::of(3, 90 * KIB));
    let (mut sim, host, guest) = a_host_and_a_guest(62, host, ClientSpec::at(INSIDE).hearing_first_scene_only());
    sim.run_until(10_000);
    assert!(sim.client(guest).holds_scene_of(host));
    assert_clean(&sim.report());

    sim.schedule(10_000, Action::Reload(host));
    sim.run_until(30_000);
    let now = sim.client(host).serving().expect("the host serves a scene");
    let view = sim.client(guest).scene_of(host).expect("the guest shows a scene");
    assert_ne!(view.manifest, now);
    assert_eq!(view.status, SceneStatus::Complete);
    let report = sim.report();
    assert_eq!(report.truth, TruthReport { scenes_stale: 1, ..TruthReport::default() }, "{report}");
}

#[test]
fn a_client_whose_blobs_differ_from_their_names_is_counted_for_each_of_them() {
    let host = ClientSpec::at(AWAY).hosting(PLOT).serving(SceneSpec::of(3, 90 * KIB));
    let (mut sim, host, guest) = a_host_and_a_guest(63, host, ClientSpec::at(INSIDE).with_rotting_blobs());
    sim.run_until(10_000);
    // Its content machine is sound and says the scene is complete. What the device holds under
    // those names is not what they name: the manifest and three blobs, each counted when the
    // machine reported it.
    assert_eq!(scene_log(&sim, guest), [What::SceneKnown(host), What::SceneComplete(host)]);
    let report = sim.report();
    assert_eq!(report.truth, TruthReport { blobs_corrupt: 4, ..TruthReport::default() }, "{report}");
}

/// A host in its own block that serves a megabyte at 64 KiB a second, and a guest that is in
/// the block for five seconds and then steps 16 m outside it: no visitor any more, and still
/// joined to the host, whose avatar is in view.
fn a_guest_that_steps_out_mid_fetch(seed: u64, host: ClientSpec, guest: ClientSpec) -> (Sim, ClientId, ClientId) {
    let mut config = SimConfig { seed, ..SimConfig::default() };
    config.content.upload_bytes_per_s = 64 * KIB;
    let mut sim = Sim::new(config);
    sim.add_node();
    let host = sim.add_client(host.hosting(PLOT).serving(SceneSpec::of(4, 1024 * KIB)));
    let guest = sim.add_client(guest);
    sim.run_until(5_000);
    assert!(is_visiting(&sim, guest, host));
    assert_eq!(sim.client(guest).scene_of(host).map(|view| view.status), Some(SceneStatus::Blobs));
    sim.schedule(5_000, Action::Teleport(guest, [20.0, 0.0, 46.0]));
    sim.run_until(30_000);
    assert!(!is_visiting(&sim, guest, host));
    assert!(sim.client(guest).is_joined_to(host) && sim.client(host).is_joined_to(guest));
    (sim, host, guest)
}

#[test]
fn a_visit_that_ends_mid_fetch_leaves_no_request_open_and_nothing_more_is_sent() {
    let (sim, host, guest) =
        a_guest_that_steps_out_mid_fetch(64, ClientSpec::at(INSIDE), ClientSpec::at([14.0, 0.0, 14.0]));
    assert_eq!(scene_log(&sim, guest), [What::SceneKnown(host), What::SceneGone(host)]);
    // Five seconds at 64 KiB a second, and what was on its way when the visit ended.
    let received = sim.client(guest).counters().blob_rx_bytes;
    assert!((200 * u64::from(KIB)..420 * u64::from(KIB)).contains(&received), "{received} bytes");
    assert_clean(&sim.report());
}

#[test]
fn a_client_that_keeps_fetching_after_its_visit_is_counted_and_a_sound_host_sends_it_nothing() {
    let guest = ClientSpec::at([14.0, 0.0, 14.0]).fetching_after_visits();
    let (sim, host, guest) = a_guest_that_steps_out_mid_fetch(64, ClientSpec::at(INSIDE), guest);
    // The guest's machine was never told the visit is over: its request was open when the
    // visit ended, which is the one counted, and it shows the scene still. The host, which
    // knows it is no visitor, ended the request with `Missing` and sent no chunk more; the
    // guest waits for a `Scene` before it asks again, and none comes.
    assert_eq!(scene_log(&sim, guest), [What::SceneKnown(host)]);
    assert_eq!(sim.client(guest).scene_of(host).map(|view| view.status), Some(SceneStatus::Blobs));
    let received = sim.client(guest).counters().blob_rx_bytes;
    assert!((200 * u64::from(KIB)..420 * u64::from(KIB)).contains(&received), "{received} bytes");
    let report = sim.report();
    assert_eq!(report.truth, TruthReport { stray_requests: 1, ..TruthReport::default() }, "{report}");
}

#[test]
fn a_host_that_keeps_serving_a_client_that_is_no_visitor_any_more_is_counted() {
    let host = ClientSpec::at(INSIDE).serving_after_visits();
    let guest = ClientSpec::at([14.0, 0.0, 14.0]).fetching_after_visits();
    let (sim, host, guest) = a_guest_that_steps_out_mid_fetch(64, host, guest);
    // Neither machine was told: the fetch goes on to the end, to a client 16 m outside the
    // block that the node has told the host is no visitor.
    assert!(sim.client(guest).holds_scene_of(host));
    let report = sim.report();
    // Every chunk sent after the visit is counted, and every request made after it.
    assert!(report.truth.served_strangers > 10 && report.truth.stray_requests > 1, "{report}");
    let expected = TruthReport {
        served_strangers: report.truth.served_strangers,
        stray_requests: report.truth.stray_requests,
        ..TruthReport::default()
    };
    assert_eq!(report.truth, expected, "{report}");
}

#[test]
fn a_content_scenario_with_churn_and_reloads_is_the_same_run_whenever_it_has_the_same_seed() {
    let run = |seed: u64| {
        let mut config = SimConfig { seed, ..SimConfig::default() };
        config.churn = Some(Churn { leave_rate_per_s: 0.05, vanish_fraction: 0.5, offline_ms: (1_000, 8_000) });
        config.content.upload_bytes_per_s = 128 * KIB;
        let mut sim = Sim::new(config);
        sim.add_node();
        let host =
            sim.add_client(ClientSpec::at(AWAY).hosting(PLOT).max_visitors(4).serving(SceneSpec::of(5, 300 * KIB)));
        for n in 0..8 {
            let walk = Movement::RandomWalk { min: [0.0, 0.0], size: 40.0, speed: 2.0 };
            sim.add_client(ClientSpec::at([4.0 * n as f32, 0.0, 20.0]).moving(walk));
        }
        for reload in 0..10 {
            sim.schedule(5_000 + 5_000 * reload, Action::Reload(host));
        }
        sim.run_until(60_000);
        let report = sim.report();
        let received: Vec<u64> = sim.client_ids().map(|client| sim.client(client).counters().blob_rx_bytes).collect();
        (report.transcript, report.truth, report.scene_fetch_ms.count, received)
    };
    let (first, again, other) = (run(58), run(58), run(59));
    assert!(first.3.iter().sum::<u64>() > 300 * u64::from(KIB), "{first:?}");
    assert_eq!(first, again);
    assert_ne!(first.0, other.0);
}

#[test]
fn a_visitor_that_never_hears_of_the_scene_is_counted_while_those_beside_it_fetch_it() {
    // The block serves sixteen and four have come: the time a visitor is given is the time
    // the host's upload takes for the four, not for sixteen, so the one that fetches nothing is
    // counted within the half minute in which the other three finish.
    let mut sim = Sim::new(SimConfig { seed: 67, ..SimConfig::default() });
    sim.add_node();
    let scene = SceneSpec::of(8, 1360 * KIB);
    let host = sim.add_client(ClientSpec::at(AWAY).hosting(PLOT).serving(scene));
    let deaf = sim.add_client(ClientSpec::at(INSIDE).never_hearing_scenes());
    let guests: Vec<ClientId> =
        (0..3).map(|n| sim.add_client(ClientSpec::at([14.0 + 4.0 * n as f32, 0.0, 16.0]))).collect();
    sim.run_until(30_000);
    assert!(guests.iter().all(|guest| sim.client(*guest).holds_scene_of(host)));
    assert!(is_visiting(&sim, deaf, host) && !sim.client(deaf).holds_scene_of(host));
    let report = sim.report();
    assert_eq!(report.truth, TruthReport { scenes_missing: 1, ..TruthReport::default() }, "{report}");
    // All four were held to the scene, at several samples each.
    assert!(report.scenes_checked > 12, "{report}");
}

#[test]
fn a_host_that_was_not_told_a_visitor_left_names_its_next_scene_to_a_stranger_and_is_counted() {
    let host = ClientSpec::at(INSIDE).serving_after_visits();
    let (mut sim, host, guest) = a_guest_that_steps_out_mid_fetch(68, host, ClientSpec::at([14.0, 0.0, 14.0]));
    // The guest is sound: it gave its requests up when its visit ended. The host's machine
    // still takes it for a visitor, and has had no cause to name a scene since.
    let report = sim.report();
    assert_eq!((report.truth.told_strangers, report.truth.stray_requests), (0, 0), "{report}");
    assert_eq!(sim.client(guest).pair(host).scenes, 1);

    // The host reloads. Its machine names the new scene to every visitor it knows of, and one
    // of them is a client 16 m outside the block that the node has said is no visitor.
    sim.schedule(30_000, Action::Reload(host));
    sim.run_until(35_000);
    assert_eq!(sim.client(guest).pair(host).scenes, 2);
    assert_eq!(sim.client(guest).scenes(), []);
    let report = sim.report();
    let expected =
        TruthReport { told_strangers: 1, served_strangers: report.truth.served_strangers, ..TruthReport::default() };
    assert_eq!(report.truth, expected, "{report}");
}

/// A host away from its block that serves `lens` rotten as `which` says, a sound guest standing
/// in the block, and fifteen seconds for the two.
fn a_guest_of_a_host_that_serves_rotten(seed: u64, which: Rotten, lens: &[u32]) -> (Sim, ClientId, ClientId) {
    let host = ClientSpec::at(AWAY).hosting(PLOT).serving(SceneSpec::with_blobs(lens)).serving_rotten(which);
    let (mut sim, host, guest) = a_host_and_a_guest(seed, host, ClientSpec::at(INSIDE));
    sim.run_until(15_000);
    assert!(is_visiting(&sim, guest, host));
    (sim, host, guest)
}

/// The truth report of a run in which nothing is wrong but that a visitor was found without a
/// link to its host: a guest that closes the link at each rotten message is without one until
/// its client opens the next, and a sample that falls there says so.
fn nothing_but_unlinked(report: &Report) -> TruthReport {
    TruthReport { visits_unlinked: report.truth.visits_unlinked, ..TruthReport::default() }
}

#[test]
fn a_visitor_sent_a_chunk_that_is_not_what_it_asked_for_closes_the_link_and_keeps_no_byte_of_it() {
    // The manifest is the first blob the guest asks for, and its only chunk comes with a bit
    // turned over. The guest closes the link each time, its client opens it again, and it asks
    // again: it never comes to know the scene, and its cache stays empty.
    let (sim, host, guest) = a_guest_of_a_host_that_serves_rotten(65, Rotten::EveryBlob, &[3_000, 40 * KIB + 5]);
    // Nothing it reported is in its cache under a name the bytes do not have.
    let report = sim.report();
    assert_eq!(report.truth, nothing_but_unlinked(&report), "{report}");
    assert!(report.anomalies.blob_protocol_errors > 1, "{report}");
    assert_eq!(report.anomalies.blob_protocol_errors, sim.client(guest).pair(host).lefts, "{report}");
    assert_eq!(scene_log(&sim, guest), []);
    assert!(!sim.client(guest).holds_scene_of(host));
    assert_eq!(sim.client(guest).cache_len(), 0);
    assert!(sim.client(guest).counters().blob_rx_bytes > 0);
}

#[test]
fn a_visitor_sent_values_that_are_not_those_of_the_blob_it_asked_for_closes_the_link_before_any_chunk_counts() {
    // The manifest and the two blobs of one chunk are sound, and the guest keeps them. The
    // values of the first longer blob are those of other bytes, and the chunks that follow
    // would pass against them: the guest closes the link at the values, each time it tries.
    let lens = [3_000, 16 * KIB, 40 * KIB + 5, 100 * KIB];
    let (sim, host, guest) = a_guest_of_a_host_that_serves_rotten(66, Rotten::LongBlobs, &lens);
    // Nothing it reported is in its cache under a name the bytes do not have.
    let report = sim.report();
    assert_eq!(report.truth, nothing_but_unlinked(&report), "{report}");
    assert!(report.anomalies.blob_protocol_errors > 1, "{report}");
    assert_eq!(report.anomalies.blob_protocol_errors, sim.client(guest).pair(host).lefts, "{report}");
    let served = sim.client(host).serving().expect("the host serves a scene");
    let log = scene_log(&sim, guest);
    assert_eq!(log[..2], [What::SceneKnown(host), What::SceneGone(host)]);
    assert!(!log.contains(&What::SceneComplete(host)));
    assert!(!sim.client(guest).holds_scene_of(host));
    assert_eq!(sim.client(guest).cache_len(), u64::from(served.len) + 3_000 + 16 * u64::from(KIB));
}

#[test]
fn blobs_of_a_scene_that_come_out_equal_are_listed_once_and_sent_once() {
    // Three hundred blobs of one byte each: a byte has 256 values, so some of them are equal.
    let scene = SceneSpec::of(300, 300);
    let host = ClientSpec::at(AWAY).hosting(PLOT).serving(scene.clone());
    let (mut sim, host, guest) = a_host_and_a_guest(69, host, ClientSpec::at(INSIDE));
    sim.run_until(30_000);
    let served = sim.client(host).serving().expect("the host serves a scene");
    assert!(sim.client(guest).holds_scene_of(host));
    let view = sim.client(guest).scene_of(host).expect("a visitor shows the scene");
    assert_eq!((view.manifest, view.status), (served, SceneStatus::Complete));
    // The manifest lists each different blob once, which a manifest must.
    let listed = u64::from(view.progress.blobs);
    assert!((2..=256).contains(&listed) && listed < scene.bytes(), "{listed} blobs listed");
    assert_eq!(view.progress.bytes, listed);
    assert_eq!(sim.client(guest).cache_len(), listed + u64::from(served.len));
    // Each was sent once: a byte, and the few bytes of the message around it.
    let received = sim.client(guest).counters().blob_rx_bytes;
    assert!(received < u64::from(served.len) + 8 * listed + 64, "{received} bytes for {listed} blobs");
    assert_clean(&sim.report());
}

#[test]
fn those_waiting_in_a_full_block_beside_its_host_are_linked_to_it_and_sent_nothing_until_they_are_admitted() {
    let mut sim = Sim::new(SimConfig { seed: 70, ..SimConfig::default() });
    sim.add_node();
    let scene = SceneSpec::of(6, 600 * KIB);
    // The host stands in its own block, so everybody who comes into it is linked to the host,
    // visitor or not. It serves two, and four come, a second apart.
    let host = sim.add_client(ClientSpec::at(INSIDE).hosting(PLOT).max_visitors(2).serving(scene));
    let guests: Vec<ClientId> = (0..4)
        .map(|n| {
            let at = [12.0 + 3.0 * n as f32, 0.0, 14.0];
            sim.add_client(ClientSpec::at(at).joining_at(2_000 + 1_000 * n as u64))
        })
        .collect();
    sim.run_until(15_000);

    // What the host has sent a client it is linked to and does not serve: poses, and nothing
    // of its scene, not even the name.
    let untold = |sim: &Sim, guest: ClientId| {
        let client = sim.client(guest);
        !is_visiting(sim, guest, host)
            && client.is_joined_to(host)
            && sim.client(host).is_joined_to(guest)
            && client.pair(host).poses > 0
            && client.pair(host).scenes == 0
            && client.counters().blob_rx_bytes == 0
            && client.scenes().is_empty()
            && client.cache_len() == 0
    };
    for guest in &guests[..2] {
        assert!(sim.client(*guest).holds_scene_of(host));
        assert_eq!(sim.client(*guest).pair(host).scenes, 1);
    }
    for guest in &guests[2..] {
        assert!(untold(&sim, *guest), "{guest:?}");
    }

    // One of the two walks out, and one of those waiting is admitted: it is named the scene
    // then, once, and fetches it. The other is still told nothing.
    sim.schedule(15_000, Action::Teleport(guests[0], AWAY));
    sim.run_until(25_000);
    let admitted: Vec<ClientId> = guests[2..].iter().copied().filter(|guest| is_visiting(&sim, *guest, host)).collect();
    assert_eq!(admitted.len(), 1);
    assert!(sim.client(admitted[0]).holds_scene_of(host));
    assert_eq!(sim.client(admitted[0]).pair(host).scenes, 1);
    assert_eq!(guests[2..].iter().filter(|guest| untold(&sim, **guest)).count(), 1);
    assert_clean(&sim.report());
}

/// What a sculpted avatar comes to, about.
const AVATAR: u32 = 18_300;

/// The peers of `client` that it has been joined to for `ms` and whose person's file it has not had since.
fn faceless(sim: &Sim, client: ClientId, ms: u64) -> Vec<ClientId> {
    let events = sim.events();
    let now = sim.now_ms();
    let others = sim.client_ids().filter(|other| *other != client && sim.client(client).is_joined_to(*other));
    others
        .filter(|other| {
            let of_client = || events.iter().rev().filter(|event| event.client == client);
            let joined = of_client().find(|event| event.what == What::Joined(*other)).map_or(0, |event| event.at_ms);
            let had = of_client()
                .find(|event| event.what == What::FileReady(*other, PersonFile::Avatar))
                .map(|event| event.at_ms);
            now - joined >= ms && had.is_none_or(|at| at < joined)
        })
        .collect()
}

#[test]
fn a_crowd_that_meets_at_once_has_everybodys_file_in_seconds_and_no_pose_waits_for_it() {
    let mut config = SimConfig { seed: 71, ..SimConfig::default() };
    // What a page gives it, on a home uplink that carries half as much again.
    config.content.upload_bytes_per_s = 128 * KIB;
    let mut sim = Sim::new(config);
    sim.add_node();
    let person = |n: usize| {
        let at = [5.0 * (n % 6) as f32, 0.0, 5.0 * (n / 6) as f32];
        ClientSpec::at(at).moving(Movement::Fidget).wearing(AVATAR).uplink(192 * KIB)
    };
    let crowd: Vec<ClientId> = (0..24).map(|n| sim.add_client(person(n))).collect();
    // Each sends its file to twenty-three others: 421 kB, three seconds at that rate.
    sim.run_until(8_000);
    for client in &crowd {
        let counters = sim.client(*client).counters();
        assert_eq!((counters.files_received, counters.files_missed), (23, 0), "{client:?}:\n{}", sim.report());
    }
    let last = sim.events().iter().rev().find(|event| matches!(event.what, What::FileReady(..))).unwrap().at_ms;
    assert!(last < 6_000, "the last file came after {last} ms");

    // Somebody who comes later has all of them sooner, since each of the others sends one alone, and has sent
    // everybody their own as soon as anybody here had.
    let late = sim.add_client(person(24));
    sim.run_until(10_000);
    assert_eq!(sim.client(late).counters().files_received, 24);
    sim.run_until(14_000);
    assert!(crowd.iter().all(|client| sim.client(*client).counters().files_received == 24));

    let report = sim.report();
    assert_clean(&report);
    assert_eq!(report.truth.poses_starved, 0);
    assert!(report.staleness.near.count > 1_000 && report.staleness.near.max < 400.0, "{report}");
}

/// How long after `client` was joined with each of these it had this file of theirs, in milliseconds: the longest last,
/// and `u64::MAX` for one it never had.
fn waits(sim: &Sim, client: ClientId, others: &[ClientId], kind: PersonFile) -> Vec<u64> {
    let at = |what: What| sim.events().iter().find(|event| event.client == client && event.what == what);
    let waited = |other: &ClientId| {
        let joined = at(What::Joined(*other))?.at_ms;
        Some(at(What::FileReady(*other, kind)).map_or(u64::MAX, |event| event.at_ms - joined))
    };
    let mut waits: Vec<u64> = others.iter().filter(|other| **other != client).filter_map(waited).collect();
    waits.sort();
    waits
}

#[test]
fn in_a_crowd_that_meets_at_once_every_mount_comes_before_the_avatars_and_no_rider_floats() {
    // Thirty-two people who all ride and wear an avatar, four of them one as large as there may be.
    let mut config = SimConfig { seed: 73, ..SimConfig::default() };
    config.content.upload_bytes_per_s = 128 * KIB;
    let mut sim = Sim::new(config);
    sim.add_node();
    let person = |n: usize, avatar: u32| {
        let at = [5.0 * (n % 6) as f32, 0.0, 5.0 * (n / 6) as f32];
        ClientSpec::at(at).moving(Movement::Fidget).wearing(avatar).riding(4 * KIB).uplink(192 * KIB)
    };
    let is_large = |n: usize| n % 8 == 3;
    let crowd: Vec<ClientId> =
        (0..32).map(|n| sim.add_client(person(n, if is_large(n) { 64 * KIB } else { AVATAR }))).collect();
    // Another comes while the large ones are still being sent.
    let late = sim.add_client(person(32, AVATAR).joining_at(9_000));
    sim.run_until(30_000);

    let of_all = |others: &[ClientId], kind| {
        let mut all: Vec<u64> = crowd.iter().flat_map(|client| waits(&sim, *client, others, kind)).collect();
        all.sort();
        all
    };
    let (large, small): (Vec<ClientId>, Vec<ClientId>) = crowd.iter().partition(|client| is_large(client.0 as usize));
    let mounts = of_all(&crowd, PersonFile::Mount);
    // The node may leave a few of a full crowd without a link: they do not see each other.
    assert!(mounts.len() > 32 * 31 - 10, "{} pairs", mounts.len());
    let last = |waits: &[u64]| *waits.last().expect("somebody waited");
    let (mount, small, large) =
        (last(&mounts), last(&of_all(&small, PersonFile::Avatar)), last(&of_all(&large, PersonFile::Avatar)));
    // Everybody has thirty-one mounts to send first, 127 kB: a second at that rate. A rider is hidden for three.
    assert!(mount < 1_500, "the last mount came {mount} ms after they were joined");
    assert!(small < 6_000 && large < 20_000, "the last avatars came after {small} and {large} ms");
    let mounts = waits(&sim, late, &crowd, PersonFile::Mount);
    assert!(mounts.len() > 25 && last(&mounts) < 1_000, "{mounts:?}");
    let their_mount = of_all(&[late], PersonFile::Mount);
    assert!(their_mount.len() > 25 && last(&their_mount) < 1_500, "{their_mount:?}");

    let report = sim.report();
    assert_clean(&report);
    assert_eq!(report.truth.poses_starved, 0);
    assert!(report.staleness.near.count > 1_000 && report.staleness.near.max < 500.0, "{report}");
}

#[test]
fn people_who_walk_visit_and_vanish_have_the_files_of_those_around_them_and_the_scene_as_well() {
    let mut config = SimConfig { seed: 72, ..SimConfig::default() };
    config.churn = Some(Churn { leave_rate_per_s: 0.03, vanish_fraction: 0.5, offline_ms: (2_000, 12_000) });
    config.content.upload_bytes_per_s = 128 * KIB;
    let mut sim = Sim::new(config);
    sim.add_node();
    // The host is among them and wears a file too: it sends that and its scene on one link.
    let host = ClientSpec::at(INSIDE).hosting(PLOT).max_visitors(6).serving(SceneSpec::of(5, 300 * KIB));
    let host = sim.add_client(host.wearing(AVATAR));
    let walk = Movement::RandomWalk { min: [0.0, 0.0], size: 60.0, speed: 2.0 };
    // One byte, one chunk and one more, and the longest there may be, besides those of an avatar.
    let lens = [1, 16 * KIB, 16 * KIB + 1, 64 * KIB];
    for n in 0..16 {
        let len = lens.get(n).copied().unwrap_or(AVATAR);
        sim.add_client(ClientSpec::at([4.0 * n as f32, 0.0, 30.0]).moving(walk).wearing(len));
    }
    for reload in 0..8 {
        sim.schedule(15_000 + 15_000 * reload, Action::Reload(host));
    }
    let mut held = 0;
    for step in 1..=30 {
        sim.run_until(5_000 * step);
        // A host is not told who its visitors are, unless they are pages.
        for client in sim.client_ids().filter(|client| *client != host) {
            assert_eq!(faceless(&sim, client, 10_000), [], "{client:?} at {} ms:\n{}", sim.now_ms(), sim.report());
            held += sim.client(client).peers().len();
        }
    }
    let report = sim.report();
    assert_content_clean(&report);
    assert!(held > 1_000, "{held}");
    let sums = |count: fn(&mv_sim::ClientCounters) -> u64| -> u64 {
        sim.client_ids().map(|client| count(&sim.client(client).counters())).sum()
    };
    let (files, scenes) = (sums(|counters| counters.files_received), sums(|counters| counters.scenes_completed));
    assert!(files > 500 && scenes > 10, "files {files}, scenes {scenes}:\n{report}");
}
