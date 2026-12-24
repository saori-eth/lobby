//! Avatar files over simulated links: who gets one from where while nodes go down, come back with nothing, or are of an
//! older version. No node here names a cache; that part is tried with real nodes in
//! `packages/engine/tests/avatar-files.test.mjs`.

use mv_client_core::{AVATAR_FETCHES, AVATAR_RETRY_MS};
use mv_proto::{AVATARS_VERSION, BlobRef, MAX_AVATAR_LEN};
use mv_sim::{Action, ClientId, ClientSpec, NodeHandle, Sim, SimConfig};

/// A file of this many bytes, another for every `n`.
fn file(n: u8, len: usize) -> (Vec<u8>, BlobRef) {
    let bytes: Vec<u8> = (0..len as u32).map(|at| (at.wrapping_mul(2_654_435_761) >> 13) as u8 ^ n).collect();
    let name = BlobRef::of(&bytes).unwrap();
    (bytes, name)
}

/// Some nodes, an owner and `viewers` more, all far from each other so that nothing else goes on.
struct World {
    sim: Sim,
    owner: ClientId,
    viewers: Vec<ClientId>,
}

fn world(seed: u64, nodes: usize, viewers: usize) -> World {
    let mut sim = Sim::new(SimConfig { seed, transcript: false, ..SimConfig::default() });
    for _ in 0..nodes {
        sim.add_node();
    }
    let at = |n: usize| ClientSpec::at([4_000.0 * n as f32, 0.0, 0.0]);
    let owner = sim.add_client(at(0));
    let viewers = (1..=viewers).map(|n| sim.add_client(at(n))).collect();
    sim.run_until(5_000);
    World { sim, owner, viewers }
}

impl World {
    /// The owner has this file from now on.
    fn show(&mut self, bytes: &[u8]) {
        let now = self.sim.now_ms();
        self.sim.schedule(now, Action::SetAvatar(self.owner, Some(bytes.to_vec())));
    }

    /// Every viewer wants this file from now on.
    fn want(&mut self, file: BlobRef) {
        let now = self.sim.now_ms();
        for viewer in &self.viewers {
            self.sim.schedule(now, Action::WantAvatar(*viewer, file));
        }
    }

    fn with(&self, file: BlobRef) -> usize {
        self.viewers.iter().filter(|viewer| self.sim.client(**viewer).avatars().contains(&file.hash)).count()
    }

    fn held(&self, node: NodeHandle) -> usize {
        self.sim.node_stats(node).map_or(0, |stats| stats.avatars)
    }
}

#[test]
fn everybody_gets_the_largest_file_and_the_first_node_sends_it_to_them_all() {
    let mut world = world(1, 4, 100);
    let (bytes, name) = file(1, MAX_AVATAR_LEN as usize);
    world.show(&bytes);
    // Sixteen parts to each of two nodes, four a second.
    world.sim.run_for(12_000);
    let [first, second] = world.sim.avatar_nodes(&name.hash)[..] else { panic!("two nodes") };
    assert_eq!((0..4).map(|n| world.held(NodeHandle(n))).sum::<usize>(), 2);
    assert_eq!((world.held(first), world.held(second)), (1, 1));
    world.want(name);
    world.sim.run_for(5_000);
    assert_eq!(world.with(name), 100);
    assert_eq!(world.sim.avatar_traffic(first), (100, 100 * u64::from(MAX_AVATAR_LEN)));
    assert_eq!(world.sim.avatar_traffic(second), (0, 0));
    assert_eq!(world.sim.report().violations(), 0, "{}", world.sim.report());
}

#[test]
fn whoever_asks_before_the_file_is_there_has_it_soon_after() {
    let mut world = world(2, 2, 10);
    let (bytes, name) = file(1, 186_000);
    world.want(name);
    world.sim.run_for(100);
    world.show(&bytes);
    world.sim.run_for(3 * AVATAR_RETRY_MS);
    assert_eq!(world.with(name), 10);
}

#[test]
fn with_the_first_node_down_the_second_gives_the_file_and_with_both_down_nobody_does_until_one_is_back() {
    let mut world = world(3, 3, 20);
    let (bytes, name) = file(1, 186_000);
    world.show(&bytes);
    world.sim.run_for(10_000);
    let [first, second] = world.sim.avatar_nodes(&name.hash)[..] else { panic!("two nodes") };
    world.sim.schedule(world.sim.now_ms(), Action::KillNode(first));
    world.sim.run_for(100);
    world.want(name);
    // A fetch from a dead node fails after ten seconds here. A page gives up after five.
    world.sim.run_for(20_000);
    assert_eq!(world.with(name), 20);
    assert_eq!(world.sim.avatar_traffic(second).0, 20);

    let (bytes, name) = (2..=255)
        .map(|n| file(n, 100_000))
        .find(|(_, name)| world.sim.avatar_nodes(&name.hash) == [first, second])
        .unwrap();
    world.sim.schedule(world.sim.now_ms(), Action::KillNode(second));
    world.show(&bytes);
    world.want(name);
    world.sim.run_for(60_000);
    assert_eq!(world.with(name), 0);
    // One comes back with nothing. The owner signs in there, gives it the file, and everybody else finds it.
    world.sim.schedule(world.sim.now_ms(), Action::StartNode(second));
    world.sim.run_for(60_000);
    assert_eq!(world.held(second), 1);
    assert_eq!(world.with(name), 20);
}

#[test]
fn nodes_that_start_again_with_nothing_have_the_file_back_from_its_owner() {
    let mut world = world(4, 2, 5);
    let (bytes, name) = file(1, 186_000);
    world.show(&bytes);
    world.sim.run_for(10_000);
    for node in world.sim.avatar_nodes(&name.hash) {
        world.sim.schedule(world.sim.now_ms(), Action::KillNode(node));
        world.sim.schedule(world.sim.now_ms() + 1_000, Action::StartNode(node));
    }
    world.sim.run_for(1_001);
    assert_eq!((world.held(NodeHandle(0)), world.held(NodeHandle(1))), (0, 0));
    world.want(name);
    world.sim.run_for(40_000);
    assert_eq!((world.held(NodeHandle(0)), world.held(NodeHandle(1))), (1, 1));
    assert_eq!(world.with(name), 5);
}

#[test]
fn a_node_of_version_4_is_left_out_on_both_sides() {
    let (bytes, name) = file(1, 50_000);
    // Which of the two is old: the first or the second for this file.
    for old in 0..2 {
        let mut sim = Sim::new(SimConfig { seed: 5, transcript: false, ..SimConfig::default() });
        let nodes = [sim.add_node(), sim.add_node()];
        let ranked = sim.avatar_nodes(&name.hash);
        sim.set_node_version(ranked[old], AVATARS_VERSION - 1);
        let owner = sim.add_client(ClientSpec::at([0.0; 3]));
        let viewer = sim.add_client(ClientSpec::at([4_000.0, 0.0, 0.0]));
        sim.run_until(10_000);
        sim.schedule(10_000, Action::SetAvatar(owner, Some(bytes.clone())));
        sim.schedule(15_000, Action::WantAvatar(viewer, name));
        sim.run_until(17_000);
        assert!(sim.client(viewer).avatars().contains(&name.hash));
        let held = nodes.map(|node| sim.node_stats(node).unwrap().avatars);
        assert_eq!(held.iter().sum::<usize>(), 1);
        assert_eq!(sim.avatar_traffic(ranked[old]), (0, 0), "it is asked for nothing");
        assert_eq!(sim.report().violations(), 0, "{}", sim.report());
    }
}

#[test]
fn many_files_come_a_few_at_a_time() {
    let mut world = world(6, 3, 1);
    let mut names = Vec::new();
    let mut owners = vec![world.owner];
    owners.extend((0..29).map(|n| world.sim.add_client(ClientSpec::at([-4_000.0 * (n + 1) as f32, 0.0, 0.0]))));
    world.sim.run_for(5_000);
    let now = world.sim.now_ms();
    for (n, owner) in owners.iter().enumerate() {
        let (bytes, name) = file(n as u8, 186_000);
        world.sim.schedule(now, Action::SetAvatar(*owner, Some(bytes)));
        names.push(name);
    }
    world.sim.run_for(15_000);
    let now = world.sim.now_ms();
    for name in &names {
        world.sim.schedule(now, Action::WantAvatar(world.viewers[0], *name));
    }
    world.sim.run_for(50);
    let asked = || (0..3).map(|n| world.sim.avatar_traffic(NodeHandle(n)).0).sum::<u64>();
    assert!(asked() <= AVATAR_FETCHES as u64);
    world.sim.run_for(15_000);
    assert_eq!(world.sim.client(world.viewers[0]).avatars().len(), 30);
}
