//! Blocks far away: which lists the client asks whom for, when it asks again, and what it makes of the lists beside what
//! nodes tell it on their connections.
//!
//! The world has the three test nodes, and [`Web`] answers for them and for their caches.
use std::collections::{BTreeMap, BTreeSet};

use mv_proto::{
    BlobRef, BlockList, Facade, FacadeDelta, LIST_STALE_MS, ListIndex, ListRegion, ListedBlock, Look, NodeAvatars,
    SkylineTile, blob_path,
};

use super::*;
use crate::lists::Corner;

const SOLID: [u8; 6] = [0, 128, 255, 63, 0, 255];
const MINUTE: u64 = 60_000;

/// What a cache does with what it is asked for.
#[derive(Clone, Copy, PartialEq, Eq, Default)]
enum Cache {
    /// It has what its node has.
    #[default]
    Fresh,
    /// It has kept every index for this long, and has every list.
    Stuck(u64),
    /// It gives other bytes, as many.
    Alters,
    /// Its indexes name lists that nobody has.
    Misnames,
    /// It gives no answer.
    Down,
}

/// The nodes as they answer over HTTP.
#[derive(Default)]
struct Web {
    /// The blocks each node holds.
    blocks: BTreeMap<NodeId, BTreeMap<Corner, ListedBlock>>,
    down: BTreeSet<NodeId>,
    cache: Cache,
    /// What was asked for since it was last looked at: of whom, whether of the cache, and at which path.
    asked: Vec<(NodeId, bool, String)>,
}

impl Web {
    /// Has the nodes that decide about the ground of this block hold it.
    fn put(&mut self, bounds: BlockBounds, look: Look) {
        let both = World::plain(world_of_three()).district_nodes(bounds.district()).unwrap();
        for node in [Some(both.first), both.second].into_iter().flatten() {
            self.put_at(node, bounds, look.clone());
        }
    }

    fn put_at(&mut self, node: NodeId, bounds: BlockBounds, look: Look) {
        self.blocks.entry(node).or_default().insert(bounds.min, ListedBlock { bounds, look });
    }

    fn take(&mut self, bounds: BlockBounds) {
        self.blocks.values_mut().for_each(|blocks| drop(blocks.remove(&bounds.min)));
    }

    fn lists(&self, node: NodeId) -> BTreeMap<SkylineTile, Vec<u8>> {
        let mut tiles: BTreeMap<SkylineTile, Vec<ListedBlock>> = BTreeMap::new();
        for block in self.blocks.get(&node).into_iter().flat_map(BTreeMap::values) {
            tiles.entry(SkylineTile::of(block.bounds.district())).or_default().push(block.clone());
        }
        tiles.into_iter().map(|(tile, blocks)| (tile, BlockList::encode(tile, blocks))).collect()
    }

    fn answer(&self, node: NodeId, cached: bool, path: &str, now: u64) -> (u16, Vec<u8>) {
        if (cached && self.cache == Cache::Down) || (!cached && self.down.contains(&node)) {
            return (0, Vec::new());
        }
        let lists = self.lists(node);
        let body = match ListRegion::from_path(path) {
            Some(region) => {
                let of = lists.iter().filter(|(tile, _)| ListRegion::of(**tile) == region);
                let mut lists: Vec<_> = of.map(|(tile, bytes)| (*tile, BlobRef::of(bytes).unwrap())).collect();
                if cached && self.cache == Cache::Misnames {
                    lists.iter_mut().for_each(|(_, list)| list.hash[9] ^= 1);
                }
                let kept = if let (true, Cache::Stuck(ms)) = (cached, self.cache) { ms } else { 0 };
                Some(ListIndex { made_ms: now - kept, lists }.encode())
            }
            None => lists.into_values().find(|bytes| blob_path(&BlobRef::of(bytes).unwrap().hash) == path),
        };
        match body {
            Some(body) if cached && self.cache == Cache::Alters => (200, body.iter().map(|byte| !byte).collect()),
            Some(body) => (200, body),
            None => (404, Vec::new()),
        }
    }

    /// Runs the client at `now` and answers whatever it asks for, until it asks for nothing more. Returns the other
    /// things it had to say.
    fn run(&mut self, client: &mut Client, now: u64) -> Vec<ClientOutput> {
        client.tick(now);
        let mut others = Vec::new();
        let mut fetching = Vec::new();
        loop {
            for output in drain(client) {
                match output {
                    ClientOutput::FetchList { fetch, node, cache, path, .. } => {
                        fetching.push((fetch, node, cache.is_some(), path));
                    }
                    other => others.push(other),
                }
            }
            assert!(fetching.len() <= LIST_FETCHES);
            let Some((fetch, node, cached, path)) = fetching.pop() else { break };
            let (status, body) = self.answer(node, cached, &path, now);
            self.asked.push((node, cached, path));
            client.list_fetched(fetch, status, &body, now);
        }
        assert!(client.lists_due_ms().is_none_or(|due| due > now), "nothing is left to do now");
        others
    }

    /// Runs the client from `from` to `to`, whenever it has something to do.
    fn run_until(&mut self, client: &mut Client, from: u64, to: u64) -> Vec<ClientOutput> {
        let mut now = from;
        let mut others = Vec::new();
        while now <= to {
            others.extend(self.run(client, now));
            now = client.next_deadline_ms().unwrap_or(to + 1).max(now + 1);
        }
        others
    }

    /// The nodes that were asked for an index, and the number of lists that were asked for.
    fn asked(&mut self) -> (Vec<NodeId>, usize) {
        let asked = std::mem::take(&mut self.asked);
        let (indexes, lists): (Vec<_>, Vec<_>) = asked.into_iter().partition(|(.., path)| path.starts_with("/blocks/"));
        let mut indexes: Vec<NodeId> = indexes.into_iter().map(|(node, ..)| node).collect();
        indexes.sort_unstable();
        (indexes, lists.len())
    }
}

fn id(slot: NodeSlot) -> NodeId {
    challenge(slot).0
}

fn solids(count: usize) -> Look {
    Look::Solids(SOLID.repeat(count))
}

fn drawing(bytes: &[u8]) -> Look {
    let file = BlobRef::of(bytes).unwrap();
    Look::Drawing(file.hash, file.len)
}

/// The far blocks among these outputs, in the order of their corners.
fn far(outputs: Vec<ClientOutput>) -> Vec<(BlockBounds, Option<Look>)> {
    let block = |output| match output {
        ClientOutput::Event(ClientEvent::FarBlock { bounds, look }) => Some((bounds, look)),
        _ => None,
    };
    let mut blocks: Vec<_> = outputs.into_iter().filter_map(block).collect();
    blocks.sort_by_key(|(bounds, _)| bounds.min);
    blocks
}

/// A block of a district for which N0 is asked first and N1 second.
fn here() -> BlockBounds {
    bounds_between(N0, N1, 0)
}

/// A client that stands at [`here`] and wants to know the blocks within half a kilometre, without a connection.
fn watcher() -> Client {
    let mut client = client(1);
    client.set_world(World::plain(world_of_three()));
    client.set_pose(pose_at(here().min[0] as f32), T);
    client.watch_blocks(500);
    drain(&mut client);
    client
}

fn beside(bounds: BlockBounds, metres: i32) -> BlockBounds {
    BlockBounds { min: [bounds.min[0] + metres, bounds.min[1]], ..bounds }
}

#[test]
fn blocks_are_told_of_from_lists_which_are_fetched_only_when_they_have_changed() {
    let blocks = [here(), beside(here(), 20), beside(here(), 40)];
    let looks = [drawing(&[1; 900]), solids(3), drawing(&[2; 900])];
    let mut web = Web::default();
    for (bounds, look) in blocks.iter().zip(&looks) {
        web.put(*bounds, look.clone());
    }
    let mut c = watcher();
    let all: Vec<_> = blocks.iter().copied().zip(looks.iter().cloned().map(Some)).collect();
    assert_eq!(far(web.run(&mut c, T)), all);
    let (indexes, lists) = web.asked();
    let nodes: BTreeSet<NodeId> = indexes.iter().copied().collect();
    assert!(nodes.contains(&id(N0)));
    // Each is asked for each index once. A node that has the same blocks as another has the same list.
    let regions = 2;
    assert!(indexes.len() <= nodes.len() * regions, "{indexes:?}");
    assert_eq!(lists, 1);

    // Nothing has changed: only the indexes are asked for again, each about once a minute.
    assert_eq!(far(web.run_until(&mut c, T + 1, T + 4 * MINUTE)), []);
    let (again, lists) = web.asked();
    let of_first = |asked: &[NodeId]| asked.iter().filter(|node| **node == id(N0)).count();
    assert!((3..=5 * regions).contains(&of_first(&again)), "{}", of_first(&again));
    assert_eq!(lists, 0);

    // One changes, one is gone and one is new: nothing is said of the others.
    let new = beside(here(), 60);
    web.take(blocks[0]);
    web.put(blocks[1], drawing(&[3; 700]));
    web.put(new, solids(1));
    let changed = far(web.run_until(&mut c, T + 4 * MINUTE + 1, T + 6 * MINUTE));
    let told = [(blocks[0], None), (blocks[1], Some(drawing(&[3; 700]))), (new, Some(solids(1)))];
    assert_eq!(changed, told);
    assert_eq!(web.asked().1, 1);

    // The application no longer wants to know, and takes all of it back; and then it does again.
    c.watch_blocks(0);
    assert_eq!(
        far(drain(&mut c)).iter().map(|(bounds, look)| (*bounds, look.is_some())).collect::<Vec<_>>(),
        [(blocks[1], false), (blocks[2], false), (new, false)]
    );
    assert_eq!(c.lists_due_ms(), None);
    c.watch_blocks(500);
    assert_eq!(far(web.run(&mut c, T + 7 * MINUTE)).len(), 3);
}

#[test]
fn a_list_that_comes_into_the_radius_is_fetched_and_one_far_outside_it_is_forgotten() {
    let near = here();
    let away = beside(near, 4096);
    let mut web = Web::default();
    web.put(near, solids(1));
    web.put(away, solids(2));
    let mut c = watcher();
    assert_eq!(far(web.run(&mut c, T)), [(near, Some(solids(1)))]);
    c.set_pose(pose_at(away.min[0] as f32), T + 10);
    assert_eq!(far(web.run(&mut c, T + 10)), [(near, None), (away, Some(solids(2)))]);
    // A wider radius has both.
    c.watch_blocks(5000);
    assert_eq!(far(web.run(&mut c, T + 20)), [(near, Some(solids(1)))]);
    // What is left of the world is taken back, and comes again in the next.
    c.leave(T + 30);
    assert_eq!(far(drain(&mut c)), [(near, None), (away, None)]);
    assert_eq!(far(web.run(&mut c, T + 40)), [(near, Some(solids(1))), (away, Some(solids(2)))]);
}

#[test]
fn the_second_node_is_asked_while_the_first_does_not_answer() {
    let mut web = Web::default();
    let both = beside(here(), 20);
    web.put(both, solids(1));
    // The two differ about this one, and about that one.
    web.put_at(id(N0), here(), solids(1));
    web.put_at(id(N1), here(), solids(2));
    let only_second = beside(here(), 40);
    web.put_at(id(N1), only_second, solids(4));

    let by_first = [(here(), solids(1)), (both, solids(1))];
    let by_second = [(here(), solids(2)), (both, solids(1)), (only_second, solids(4))];
    // What the application was told, all in all.
    let told = |c: &Client| c.lists.told.values().cloned().collect::<Vec<_>>();
    let mut c = watcher();
    web.run(&mut c, T);
    assert_eq!(told(&c), by_first);

    // The first goes away: the second is asked, and what it says counts instead.
    web.down.insert(id(N0));
    let now = T + 2 * MINUTE;
    let changed = far(web.run_until(&mut c, T + 1, now));
    assert_eq!(changed, [(here(), Some(solids(2))), (only_second, Some(solids(4)))]);
    assert_eq!(told(&c), by_second);
    // It comes back.
    web.down.clear();
    let changed = far(web.run_until(&mut c, now, now + 12 * MINUTE));
    assert_eq!(changed, [(here(), Some(solids(1))), (only_second, None)]);
    assert_eq!(told(&c), by_first);
    // The second is still asked if it is the first of a district near by, and only then.
    let firsts: BTreeSet<NodeId> = mv_proto::districts_near([here().min[0] as f32, 0.0], 500.0)
        .map(|district| c.world.district_nodes(district).unwrap().first)
        .collect();
    web.asked();
    web.run_until(&mut c, now + 12 * MINUTE, now + 16 * MINUTE);
    assert_eq!(web.asked().0.into_iter().collect::<BTreeSet<_>>(), firsts);

    // It was never there.
    web.down.insert(id(N0));
    let mut c = watcher();
    web.run(&mut c, T);
    assert_eq!(told(&c), by_second);
}

#[test]
fn a_node_of_a_version_without_lists_is_not_asked_and_the_second_is() {
    let mut web = Web::default();
    web.put(here(), solids(1));
    let mut c = watcher();
    sign_in(&mut c, N0, T);
    c.nodes.get_mut(&N0).unwrap().version = mv_proto::EXTERIORS_VERSION - 1;
    c.lists.touch();
    assert_eq!(far(web.run(&mut c, T)), [(here(), Some(solids(1)))]);
    let asked = web.asked().0;
    assert!(asked.contains(&id(N1)) && !asked.contains(&id(N0)));
}

/// A client signed in to N0 only, whose cache is asked.
fn with_cache() -> Client {
    let mut c = watcher();
    sign_in(&mut c, N0, T);
    drain(&mut c);
    c
}

fn say_cache(c: &mut Client, now: u64) {
    let address = Some("https://files.example".to_owned());
    c.node_received(N0, NodeToClient::Avatars(NodeAvatars { holds: true, address }), now);
}

#[test]
fn the_cache_of_a_node_is_asked_first_and_the_node_when_that_fails() {
    let mut web = Web::default();
    web.put(here(), solids(1));
    let told = [(here(), Some(solids(1)))];
    let of_first = |web: &mut Web| {
        let asked = std::mem::take(&mut web.asked);
        let of: Vec<(bool, bool)> = (asked.iter())
            .filter(|(node, ..)| *node == id(N0))
            .map(|(_, cached, path)| (*cached, path.starts_with("/blocks/")))
            .collect();
        let count = |cached, index| of.iter().filter(|asked| **asked == (cached, index)).count();
        // Of the cache the indexes and the lists, and the same of the node.
        [count(true, true), count(true, false), count(false, true), count(false, false)].map(|count| count > 0)
    };

    // The node has not said yet whether it has a cache, and is not asked before it has.
    let mut c = with_cache();
    web.run(&mut c, T);
    assert_eq!(of_first(&mut web), [false; 4]);
    for (cache, asked) in [
        (Cache::Fresh, [true, true, false, false]),
        // As old as a cache may keep it, and older.
        (Cache::Stuck(LIST_STALE_MS), [true, true, false, false]),
        (Cache::Stuck(LIST_STALE_MS + 1), [true, true, true, false]),
        (Cache::Alters, [true, true, true, true]),
        (Cache::Misnames, [true, true, true, true]),
        (Cache::Down, [true, true, true, true]),
    ] {
        web.cache = cache;
        let mut c = with_cache();
        web.down = [id(N1), id(N2)].into();
        say_cache(&mut c, T);
        assert_eq!(far(web.run(&mut c, T)), told);
        assert_eq!(of_first(&mut web), asked);
    }
}

#[test]
fn an_index_from_a_cache_does_not_take_back_what_the_node_said_since() {
    let mut web = Web::default();
    web.put(here(), solids(1));
    web.down = [id(N1), id(N2)].into();
    let mut c = with_cache();
    say_cache(&mut c, T);
    web.run(&mut c, T);
    // The cache gives out what it had a minute before that: nothing.
    web.take(here());
    web.cache = Cache::Stuck(2 * MINUTE);
    assert_eq!(far(web.run_until(&mut c, T + 1, T + MINUTE + 10_000)), []);
    web.cache = Cache::Fresh;
    assert_eq!(far(web.run_until(&mut c, T + MINUTE + 10_001, T + 5 * MINUTE)), [(here(), None)]);
}

#[test]
fn a_fetch_that_is_not_answered_counts_as_failed_and_its_answer_is_ignored_after() {
    let mut web = Web::default();
    web.put(here(), solids(1));
    let mut c = watcher();
    c.tick(T);
    let fetches = |outputs: Vec<ClientOutput>| -> Vec<(u32, NodeId, String)> {
        let of = |output| match output {
            ClientOutput::FetchList { fetch, node, path, .. } => Some((fetch, node, path)),
            _ => None,
        };
        outputs.into_iter().filter_map(of).collect()
    };
    let first = fetches(drain(&mut c));
    assert!(!first.is_empty());
    c.tick(T + TILE_FETCH_TIMEOUT_MS - 1);
    assert_eq!(fetches(drain(&mut c)), []);
    c.tick(T + TILE_FETCH_TIMEOUT_MS);
    let second = fetches(drain(&mut c));
    assert!(second.iter().all(|(fetch, ..)| first.iter().all(|(before, ..)| fetch != before)));
    for (fetch, node, path) in first {
        let (status, body) = web.answer(node, false, &path, T);
        c.list_fetched(fetch, status, &body, T + TILE_FETCH_TIMEOUT_MS);
    }
    assert_eq!(far(drain(&mut c)), []);
}

/// A client signed in to both nodes of [`here`], which it watches previews of, in a world with these blocks.
fn connected(web: &mut Web) -> Client {
    let mut c = watcher();
    for slot in [N0, N1] {
        sign_in(&mut c, slot, T);
        c.node_received(slot, NodeToClient::Avatars(NodeAvatars::default()), T);
    }
    c.watch_skyline(32);
    web.run(&mut c, T);
    c
}

fn send(c: &mut Client, slot: NodeSlot, items: &[FacadeDelta]) {
    c.node_received(slot, NodeToClient::Skyline(items.iter().flat_map(FacadeDelta::encode).collect()), T);
}

#[test]
fn what_a_node_tells_on_its_connection_counts_more_than_a_list() {
    let set = |bounds, count| FacadeDelta::Set(Facade { bounds, parts: SOLID.repeat(count) });
    let bytes = vec![7; 800];
    let Look::Drawing(hash, len) = drawing(&bytes) else { unreachable!() };
    let mut web = Web::default();
    web.put(here(), drawing(&[1; 900]));
    let mut c = connected(&mut web);
    web.asked();

    // Nodes tell of the drawings of the nearest only: what the list says goes with the preview.
    send(&mut c, N0, &[set(here(), 2)]);
    assert_eq!(far(drain(&mut c)), []);
    // Another drawing, and one of a node that does not say its length.
    send(&mut c, N0, &[FacadeDelta::Drawing(here().min, hash, len)]);
    assert_eq!(far(drain(&mut c)), [(here(), Some(Look::Drawing(hash, len)))]);
    send(&mut c, N0, &[FacadeDelta::Detail(here().min, [9; 32])]);
    assert_eq!(far(drain(&mut c)), [(here(), Some(Look::Drawing([9; 32], 0)))]);
    // Another box: what the list says is of the block before.
    let taller = BlockBounds { height: 9, ..here() };
    send(&mut c, N0, &[set(taller, 2)]);
    assert_eq!(far(drain(&mut c)), [(taller, Some(solids(2)))]);

    // A block that no list has yet, and one that is gone while the list still has it.
    let new = beside(here(), 30);
    send(&mut c, N0, &[set(new, 1)]);
    assert_eq!(far(drain(&mut c)), [(new, Some(solids(1)))]);
    send(&mut c, N0, &[FacadeDelta::Remove(here().min), FacadeDelta::Remove(new.min)]);
    assert_eq!(far(drain(&mut c)), [(taller, None), (new, None)]);
    // It is not believed until it had the time to change. Had it been wrong about it, the block would come back.
    assert_eq!(far(web.run_until(&mut c, T, T + LIST_GONE_MS - 1)), []);
    assert_eq!(far(web.run(&mut c, T + LIST_GONE_MS)), [(here(), Some(drawing(&[1; 900])))]);
    // It is there again at once when the node says so.
    send(&mut c, N0, &[set(here(), 2)]);
    send(&mut c, N0, &[FacadeDelta::Remove(here().min)]);
    assert_eq!(far(drain(&mut c)), [(here(), None)]);
    send(&mut c, N0, &[set(here(), 2)]);
    assert_eq!(far(drain(&mut c)), [(here(), Some(drawing(&[1; 900])))]);
    // A connection that is lost says nothing about the blocks.
    c.node_disconnected(N0, T);
    assert_eq!(far(drain(&mut c)), []);
}

#[test]
fn a_block_that_only_went_out_of_a_nodes_view_stays() {
    let set = |bounds| FacadeDelta::Set(Facade { bounds, parts: SOLID.to_vec() });
    let mut web = Web::default();
    // Out of the radius of the previews, in which the client is told of 32 cells, but not of the lists.
    let edge = beside(here(), 33 * mv_proto::CELL_SIZE_M);
    web.put(edge, solids(1));
    let mut c = connected(&mut web);
    c.watch_blocks(2 * 33 * mv_proto::CELL_SIZE_M as u16);
    assert_eq!(far(web.run(&mut c, T)), [(edge, Some(solids(1)))]);
    let first = c.world.district_nodes(edge.district()).unwrap().first;
    let slot = [N0, N1, N2].into_iter().find(|slot| id(*slot) == first).unwrap();
    if slot == N2 {
        sign_in(&mut c, N2, T);
    }
    send(&mut c, slot, &[set(edge)]);
    send(&mut c, slot, &[FacadeDelta::Remove(edge.min)]);
    assert_eq!(far(drain(&mut c)), []);
}

#[test]
fn the_drawing_of_a_far_block_comes_from_the_nodes_that_list_it() {
    let bytes = vec![7; 800];
    let hash = BlobRef::of(&bytes).unwrap().hash;
    let mut web = Web::default();
    web.put(here(), drawing(&bytes));
    let mut c = watcher();
    // The second node is asked for lists as well where it is the first of another district.
    c.watch_blocks(3000);
    web.run(&mut c, T);
    let fetches = |c: &mut Client| -> Vec<(u32, NodeId, u32)> {
        let of = |output| match output {
            ClientOutput::FetchExterior { fetch, node, file, .. } => Some((fetch, node, file.len)),
            _ => None,
        };
        drain(c).into_iter().filter_map(of).collect()
    };
    let corner = here().min;
    c.request_exterior(corner, hash, false, T);
    let order = mv_proto::avatar_nodes(&hash, &[id(N0), id(N1)]);
    assert_eq!(fetches(&mut c), [(1, order[0], 800)]);
    c.exterior_fetched(1, 0, &[], T);
    assert_eq!(fetches(&mut c), [(2, order[1], 800)]);
    c.exterior_fetched(2, 200, &bytes, T);
    assert_eq!(drain(&mut c), [event(ClientEvent::Exterior { bounds: here(), hash, bytes: bytes.clone() })]);

    // Nobody gives it, and there is no connection to ask for it on.
    c.request_exterior(corner, hash, false, T);
    assert_eq!(fetches(&mut c), [(3, order[1], 800)]);
    c.exterior_fetched(3, 404, &[], T);
    assert_eq!(drain(&mut c), [event(ClientEvent::ExteriorMissed { bounds: here(), hash })]);
    // Nothing is said of a drawing that is not the one there.
    c.request_exterior(corner, [1; 32], false, T);
    c.request_exterior([corner[0] + 1, corner[1]], hash, false, T);
    assert!(drain(&mut c).is_empty());
}

#[test]
fn a_list_with_what_cannot_be_is_taken_for_what_it_is_worth() {
    let mut web = Web::default();
    let too_long = Look::Drawing([1; 32], Facade::EXTERIOR_BYTES as u32 + 1);
    let not_in_world = BlockBounds { size: [500, 500], ..beside(here(), 100) };
    web.put(here(), too_long);
    web.put(beside(here(), 20), solids(1));
    web.put(not_in_world, solids(1));
    let mut c = watcher();
    assert_eq!(far(web.run(&mut c, T)), [(beside(here(), 20), Some(solids(1)))]);

    // The world's list changes, and with it who is believed.
    c.set_world(World::plain(vec![NodeId(Bytes32([9; 32]))]));
    assert_eq!(far(web.run(&mut c, T + 1)), [(beside(here(), 20), None)]);
    c.set_world(World::plain(world_of_three()));
    assert_eq!(far(web.run(&mut c, T + 2)), [(beside(here(), 20), Some(solids(1)))]);
}
