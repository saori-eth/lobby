//! A world with areas: each client keeps connected the nodes of the districts near it, and no more, and is
//! still introduced to everybody near it and shown every block near it, across the edge of an area too.
//! The rules of a world are tested where they are written (`mv-proto`, `mv-client-core`, `mv-node-core`);
//! these are about the drivers keeping the connections in step with them over a network.

use mv_proto::{BlockBounds, DISTRICT_SIZE_M};
use mv_sim::{AreaSpec, ClientId, ClientSpec, KEEP_UNWANTED_MS, Movement, NodeHandle, Report, Sim, SimConfig};

/// Six nodes: `west` holds the districts 2 to 3 along x and 0 to 3 along z with nodes 0 and 1, `east` the
/// districts 4 to 5 next to it with nodes 2 and 3, and nodes 4 and 5 are in no area, so they arbitrate the
/// open ground. The two meet at x = 1024.
fn two_areas(seed: u64) -> (Sim, [NodeHandle; 6]) {
    let mut sim = Sim::new(SimConfig { seed, ..SimConfig::default() });
    let nodes = [(); 6].map(|_| sim.add_node());
    sim.set_areas(&[
        AreaSpec::new("west", [2, 0], [3, 3], &nodes[0..2]),
        AreaSpec::new("east", [4, 0], [5, 3], &nodes[2..4]),
    ]);
    (sim, nodes)
}

/// Where the two areas meet, along x.
const EDGE: f32 = 4.0 * DISTRICT_SIZE_M as f32;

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
        + anomalies.protocol_errors
        + anomalies.sessions_expired
        + anomalies.rejected
        + anomalies.node_losses;
    assert_eq!(bad, 0, "the run had anomalies:\n{report}");
}

/// The nodes that arbitrate the district of `bounds`, in order of their handles.
fn arbiters(sim: &Sim, bounds: BlockBounds) -> Vec<NodeHandle> {
    let mut arbiters = sim.arbiters(bounds.district());
    arbiters.sort();
    arbiters
}

/// The nodes `client` is signed in to.
fn signed_in(sim: &Sim, client: ClientId, nodes: &[NodeHandle]) -> Vec<NodeHandle> {
    nodes.iter().copied().filter(|node| sim.client(client).is_signed_in_to(*node)).collect()
}

#[test]
fn a_block_in_an_area_is_held_by_the_areas_nodes_and_shown_to_its_neighbours() {
    let (mut sim, nodes) = two_areas(1);
    // In the middle of `west`, far from open ground and from `east`.
    let bounds = BlockBounds { min: [730, 600], size: [24, 24], height: 12 };
    let host = sim.add_client(ClientSpec::at([742.0, 0.0, 612.0]).hosting(bounds));
    let neighbour = sim.add_client(ClientSpec::at([790.0, 0.0, 560.0]));
    sim.run_until(20_000);

    let report = sim.report();
    assert_clean(&report);
    assert_eq!(arbiters(&sim, bounds), nodes[0..2].to_vec(), "the area's two nodes arbitrate it");
    assert_eq!(signed_in(&sim, host, &nodes), nodes[0..2].to_vec(), "{report}");
    assert!(sim.client(host).hosting().is_some_and(|hosting| hosting.live), "{report}");
    for node in nodes {
        let blocks = sim.node_stats(node).expect("up").blocks;
        assert_eq!(blocks, usize::from(node.0 < 2), "node {} holds the block, or does not:\n{report}", node.0);
    }
    assert!(sim.client(neighbour).blocks().iter().any(|block| block.bounds == bounds), "{report}");
    assert!(sim.client(neighbour).is_joined_to(host));
}

#[test]
fn a_client_in_the_middle_of_an_area_is_connected_to_its_nodes_alone() {
    let (mut sim, nodes) = two_areas(2);
    let middle = sim.add_client(ClientSpec::at([768.0, 0.0, 512.0]));
    // Within 192 m of nothing but `west`, walking.
    let walker = sim.add_client(ClientSpec::at([760.0, 0.0, 480.0]).moving(Movement::RandomWalk {
        min: [730.0, 460.0],
        size: 80.0,
        speed: 1.5,
    }));
    // In open ground, far from both areas.
    let outside = sim.add_client(ClientSpec::at([-300.0, 0.0, -300.0]));
    sim.run_until(60_000);

    let report = sim.report();
    assert_clean(&report);
    assert_eq!(signed_in(&sim, middle, &nodes), nodes[0..2].to_vec(), "{report}");
    assert_eq!(signed_in(&sim, walker, &nodes), nodes[0..2].to_vec(), "{report}");
    assert_eq!(signed_in(&sim, outside, &nodes), nodes[4..6].to_vec(), "{report}");
    for (node, sessions) in [(0, 2), (1, 2), (2, 0), (3, 0), (4, 1), (5, 1)] {
        assert_eq!(sim.node_stats(nodes[node]).expect("up").sessions, sessions, "node {node}:\n{report}");
    }
    assert!(sim.client(middle).is_joined_to(walker));
}

#[test]
fn two_people_on_either_side_of_an_areas_edge_are_introduced() {
    let (mut sim, nodes) = two_areas(3);
    let west = sim.add_client(ClientSpec::at([EDGE - 15.0, 0.0, 500.0]));
    let east = sim.add_client(ClientSpec::at([EDGE + 15.0, 0.0, 500.0]));
    // Two more, a little farther apart, who walk along the edge and across it.
    let a = sim.add_client(ClientSpec::at([EDGE - 60.0, 0.0, 300.0]).moving(Movement::RandomWalk {
        min: [EDGE - 120.0, 250.0],
        size: 240.0,
        speed: 2.0,
    }));
    let b = sim.add_client(ClientSpec::at([EDGE + 60.0, 0.0, 320.0]).moving(Movement::RandomWalk {
        min: [EDGE - 120.0, 250.0],
        size: 240.0,
        speed: 2.0,
    }));
    // A block on each side of the edge, each seen from the other side.
    let west_block = BlockBounds { min: [EDGE as i32 - 40, 420], size: [20, 20], height: 10 };
    let east_block = BlockBounds { min: [EDGE as i32 + 20, 420], size: [20, 20], height: 10 };
    let west_host = sim.add_client(ClientSpec::at([EDGE - 30.0, 0.0, 430.0]).hosting(west_block));
    let east_host = sim.add_client(ClientSpec::at([EDGE + 30.0, 0.0, 430.0]).hosting(east_block));
    sim.run_until(120_000);

    let report = sim.report();
    assert_clean(&report);
    assert!(sim.client(west).is_joined_to(east) && sim.client(east).is_joined_to(west), "{report}");
    // Each is signed in to the nodes of both areas, and to no node of open ground.
    assert_eq!(signed_in(&sim, west, &nodes), nodes[0..4].to_vec(), "{report}");
    assert_eq!(signed_in(&sim, east, &nodes), nodes[0..4].to_vec(), "{report}");
    assert_eq!(arbiters(&sim, west_block), nodes[0..2].to_vec());
    assert_eq!(arbiters(&sim, east_block), nodes[2..4].to_vec());
    for (viewer, block) in [(east, west_block), (west, east_block)] {
        assert!(sim.client(viewer).blocks().iter().any(|shown| shown.bounds == block), "{report}");
    }
    assert!(sim.client(west_host).hosting().is_some_and(|hosting| hosting.live));
    assert!(sim.client(east_host).hosting().is_some_and(|hosting| hosting.live));
    // The walkers were checked all along, by the truth: whenever they were near, they were joined.
    assert!(report.node_connections.connects > 0 || signed_in(&sim, a, &nodes).len() == 4, "{report}");
    assert!(report.node_connections.connects > 0 || signed_in(&sim, b, &nodes).len() == 4, "{report}");
}

#[test]
fn walking_across_an_edge_moves_the_connections_and_breaks_nothing() {
    let (mut sim, nodes) = two_areas(4);
    // From the middle of `west` to the middle of `east` and back, at a brisk 4 m/s: 512 m each way.
    let deep_west = [768.0, 0.0, 512.0];
    let deep_east = [1280.0, 0.0, 512.0];
    let walk_to = |to| Movement::Patrol { a: to, b: to, speed: 4.0 };
    let walker = sim.add_client(ClientSpec::at(deep_west).moving(walk_to(deep_east)));
    // People standing along the way, each on one side or the other, and blocks beside the path, so that
    // whom the walker meets and what it is shown is checked all the way.
    let mut standing = Vec::new();
    for x in (800..1260).step_by(60) {
        standing.push(sim.add_client(ClientSpec::at([x as f32, 0.0, 540.0])));
    }
    let blocks = [
        BlockBounds { min: [880, 470], size: [16, 16], height: 10 },
        BlockBounds { min: [1000, 470], size: [16, 16], height: 10 },
        BlockBounds { min: [1040, 470], size: [16, 16], height: 10 },
        BlockBounds { min: [1180, 470], size: [16, 16], height: 10 },
    ];
    for bounds in blocks {
        let at = [bounds.min[0] as f32 + 8.0, 0.0, bounds.min[1] as f32 + 8.0];
        sim.add_client(ClientSpec::at(at).hosting(bounds));
    }

    // There, in the middle of `east`, and long enough to have closed `west`.
    let there = 130_000 + KEEP_UNWANTED_MS + 5_000;
    sim.run_until(there);
    let report = sim.report();
    assert_clean(&report);
    assert_eq!(signed_in(&sim, walker, &nodes), nodes[2..4].to_vec(), "{report}");
    assert!(report.node_connections.connects >= 2, "it connected to `east` on its way:\n{report}");
    assert!(report.node_connections.closes >= 2, "it closed `west` once it was far:\n{report}");

    // And back again.
    sim.schedule(there, mv_sim::Action::SetMovement(walker, walk_to(deep_west)));
    sim.run_until(there + 130_000 + KEEP_UNWANTED_MS + 5_000);
    let report = sim.report();
    assert_clean(&report);
    assert_eq!(signed_in(&sim, walker, &nodes), nodes[0..2].to_vec(), "{report}");
    assert!(report.node_connections.connects >= 4 && report.node_connections.closes >= 4, "{report}");
    // Whoever stands on one side never needs the other's nodes or open ground's.
    assert_eq!(signed_in(&sim, standing[0], &nodes), nodes[0..2].to_vec(), "{report}");
    assert_eq!(signed_in(&sim, standing[standing.len() - 1], &nodes), nodes[2..4].to_vec(), "{report}");
}

#[test]
fn a_world_with_no_areas_connects_everyone_to_every_node() {
    let mut sim = Sim::new(SimConfig { seed: 5, ..SimConfig::default() });
    let nodes = [(); 4].map(|_| sim.add_node());
    let far = sim.add_client(ClientSpec::at([3000.0, 0.0, 3000.0]));
    sim.add_client(ClientSpec::at([0.0, 0.0, 0.0]));
    sim.run_until(20_000);
    let report = sim.report();
    assert_clean(&report);
    assert_eq!(signed_in(&sim, far, &nodes), nodes.to_vec());
    assert_eq!(report.node_connections.connects + report.node_connections.closes, 0);
}

#[test]
fn a_client_that_does_not_follow_what_it_wants_is_caught() {
    let (mut sim, _) = two_areas(6);
    let deep_west = [768.0, 0.0, 512.0];
    let deep_east = [1280.0, 0.0, 512.0];
    // The planted fault: it keeps `west`'s nodes as it walks into `east`.
    let walking = ClientSpec::at(deep_west).moving(Movement::Patrol { a: deep_east, b: deep_east, speed: 4.0 });
    sim.add_client(walking.keeping_first_nodes());
    sim.add_client(ClientSpec::at([1300.0, 0.0, 540.0]));
    sim.run_until(180_000);
    let report = sim.report();
    assert!(report.truth.nodes_missed >= 2, "it never signed in to `east`'s two nodes:\n{report}");
    assert!(report.truth.missing_joins >= 1, "it never met the one who stands in `east`:\n{report}");
}

#[test]
fn previews_of_far_areas_come_over_http_from_the_nodes_that_hold_them_without_a_session() {
    let (mut sim, nodes) = two_areas(9);
    let parts = [0, 128, 255, 63, 0, 255].repeat(36);
    // A host in the middle of `east`, publishing its preview, and one in `west`.
    let east_block = BlockBounds { min: [1300, 600], size: [24, 24], height: 30 };
    let west_block = BlockBounds { min: [700, 600], size: [24, 24], height: 30 };
    sim.add_client(ClientSpec::at([1312.0, 0.0, 612.0]).hosting(east_block).publishing(parts.clone()));
    sim.add_client(ClientSpec::at([712.0, 0.0, 612.0]).hosting(west_block).publishing(parts.clone()));
    // A viewer on open ground, 1.4 km from `east` and 900 m from `west`, watching 2 km.
    let far = sim.add_client(ClientSpec::at([-400.0, 0.0, 500.0]).watching_skyline(32));
    // And one in the middle of `east`, watching 1 km.
    let near = sim.add_client(ClientSpec::at([1250.0, 0.0, 300.0]).watching_skyline(16));
    // The first fetches go out before the hosts have claimed and find the tiles empty; an empty tile is fetched
    // again after about three minutes, and one that holds a preview after about one more, when nothing changed.
    sim.run_until(300_000);

    let report = sim.report();
    assert_clean(&report);
    assert_eq!(signed_in(&sim, far, &nodes), nodes[4..6].to_vec(), "previews want no session:\n{report}");
    assert_eq!(signed_in(&sim, near, &nodes), nodes[2..4].to_vec(), "{report}");
    let shown = sim.client(far).previews();
    assert_eq!(shown.get(&east_block.min), Some(&parts.len()), "the far one sees east's, all of it: {shown:?}");
    assert_eq!(shown.get(&west_block.min), Some(&parts.len()), "and west's: {shown:?}");
    // The near one sees east's by its session and west's by HTTP.
    let shown = sim.client(near).previews();
    assert!(shown.contains_key(&east_block.min) && shown.contains_key(&west_block.min), "{shown:?}");

    // Every area node served tiles; the open nodes, with which both viewers have sessions where they
    // watch, served none to the far one, and the near one's tiles of open ground hold nothing.
    for node in &report.nodes[0..4] {
        assert!(node.tile_requests > 0 && node.tile_bytes > 0, "node {} served tiles:\n{report}", node.index);
    }
    assert!(report.nodes.iter().any(|node| node.tiles_unchanged > 0), "a tile came back unchanged:\n{report}");
    let fetches = report.traffic.tile_fetches.max * report.window_ms as f64 / 1000.0;
    assert!(fetches >= 4.0, "{report}");
}

#[test]
fn a_nearby_viewer_fetches_one_drawing_across_two_nodes_without_visiting() {
    let (mut sim, _) = two_areas(19);
    let bounds = BlockBounds { min: [1300, 600], size: [24, 24], height: 30 };
    let mut host = ClientSpec::at([1312., 0., 612.]).hosting(bounds).publishing([0, 128, 255, 63, 0, 255].repeat(36));
    host.exterior = vec![8; mv_proto::Facade::EXTERIOR_BYTES];
    sim.add_client(host);
    let mut cold = ClientSpec::at([1270., 0., 612.]).watching_skyline(16);
    let distant = sim.add_client(ClientSpec::at([1450., 0., 612.]).watching_skyline(16));
    cold.approach = Some(bounds.min);
    let viewer = sim.add_client(cold);
    sim.run_until(15_000);
    assert_clean(&sim.report());
    assert!(sim.client(distant).previews().contains_key(&bounds.min));
    assert_eq!(sim.client(distant).drawings_received(), 0);
    assert_eq!(sim.client(viewer).drawings_received(), 1);
    assert!(sim.client(viewer).visits().is_empty());
}
