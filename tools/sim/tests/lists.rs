//! Blocks far away, over a network with nodes that come and go: what a client that asks for lists is told in the end is
//! what stands there. The rules are tested where they are written (`mv-node-core`, `mv-client-core`).

use std::collections::BTreeMap;

use mv_proto::{BlobRef, BlockBounds, Look};
use mv_sim::{Action, ClientId, ClientSpec, Report, Sim, SimConfig};

const SOLIDS: [u8; 12] = [0, 128, 255, 63, 0, 255, 0, 128, 255, 63, 0, 255];
const MINUTE: u64 = 60_000;

/// The `n`th of the blocks, each in a district of its own on a square of 3.5 km, with its look. Every third has solids
/// only.
fn block(n: i32) -> (BlockBounds, Look, Vec<u8>) {
    let bounds = BlockBounds { min: [n % 7 * 512 - 1500, n / 7 * 512 - 1500], size: [20, 20], height: 12 };
    let drawing = if n % 3 == 0 { Vec::new() } else { vec![n as u8; 700 + n as usize] };
    let look = match BlobRef::of(&drawing) {
        Some(file) => Look::Drawing(file.hash, file.len),
        None => Look::Solids(SOLIDS.to_vec()),
    };
    (bounds, look, drawing)
}

fn host(sim: &mut Sim, n: i32, at_ms: u64) -> ClientId {
    let (bounds, _, drawing) = block(n);
    let at = [bounds.min[0] as f32 + 10.0, 0.0, bounds.min[1] as f32 + 10.0];
    let mut spec = ClientSpec::at(at).hosting(bounds).publishing(SOLIDS.to_vec()).joining_at(at_ms);
    spec.exterior = drawing;
    sim.add_client(spec)
}

fn assert_clean(report: &Report) {
    assert_eq!(report.violations(), 0, "the run disagrees with the truth:\n{report}");
    assert_eq!(report.anomalies.busy_loops + report.anomalies.protocol_errors, 0, "{report}");
}

fn standing(blocks: impl IntoIterator<Item = i32>) -> BTreeMap<[i32; 2], (BlockBounds, Look)> {
    blocks.into_iter().map(block).map(|(bounds, look, _)| (bounds.min, (bounds, look))).collect()
}

#[test]
fn a_client_knows_every_block_for_kilometres_through_hosts_and_nodes_that_come_and_go() {
    let mut sim = Sim::new(SimConfig { seed: 31, ..SimConfig::default() });
    let nodes = [(); 4].map(|_| sim.add_node());
    let hosts: Vec<ClientId> = (0..40).map(|n| host(&mut sim, n, 0)).collect();
    // One stands in the middle, and one 5 km away, who has nothing near by.
    let middle = sim.add_client(ClientSpec::at([0.0; 3]).watching_skyline(16).knowing_blocks(4000));
    let far = sim.add_client(ClientSpec::at([5000.0, 0.0, 0.0]).watching_skyline(16).knowing_blocks(8000));
    // And one who wants to know nothing.
    let without = sim.add_client(ClientSpec::at([0.0, 0.0, 30.0]).watching_skyline(16));
    let knows = |sim: &Sim, blocks: &[i32]| {
        for viewer in [middle, far] {
            let known = sim.client(viewer).far_blocks();
            let wanted = standing(blocks.iter().copied());
            let missing: Vec<_> = wanted.keys().filter(|corner| known.get(*corner) != wanted.get(*corner)).collect();
            let more: Vec<_> = known.keys().filter(|corner| !wanted.contains_key(*corner)).collect();
            assert!(missing.is_empty() && more.is_empty(), "{viewer:?}: missing {missing:?}, more {more:?}");
        }
    };
    let mut blocks: Vec<i32> = (0..40).collect();
    // Whoever comes before the hosts have claimed finds nothing, and asks again after some three minutes.
    sim.run_until(5 * MINUTE);
    knows(&sim, &blocks);

    // Three give up their blocks, one near the middle, and two others come.
    for n in [0, 17, 39] {
        sim.schedule(5 * MINUTE + 100, Action::Release(hosts[n]));
        blocks.retain(|block| *block != n as i32);
    }
    host(&mut sim, 41, 5 * MINUTE + 200);
    host(&mut sim, 45, 5 * MINUTE + 200);
    blocks.extend([41, 45]);
    sim.run_until(9 * MINUTE);
    knows(&sim, &blocks);
    assert_clean(&sim.report());

    // A node goes, and later comes back with nothing: its blocks are known through the second all along.
    sim.schedule(9 * MINUTE + 100, Action::KillNode(nodes[1]));
    for minute in 10..13 {
        sim.run_until(minute * MINUTE);
        knows(&sim, &blocks);
    }
    sim.schedule(13 * MINUTE, Action::StartNode(nodes[1]));
    sim.run_until(18 * MINUTE);
    knows(&sim, &blocks);
    assert!(sim.client(without).far_blocks().is_empty());
    assert_eq!(sim.report().anomalies.busy_loops, 0);
}
