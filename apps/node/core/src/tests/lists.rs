//! Lists of blocks and the index that names them: what is in them, when they are made anew, and how long one that was
//! replaced is given out.
use std::sync::Arc;

use super::*;
use mv_proto::{
    BlobRef, BlockList, LIST_EVERY_MS, LIST_KEPT_MS, ListIndex, ListRegion, ListedBlock, Look, SkylineTile,
};

const REGION: ListRegion = ListRegion { x: 0, z: 0 };
const SOLID: [u8; 6] = [0, 128, 255, 63, 0, 255];

/// A block in tile (`tile`, 0), of which there may be several.
fn at(tile: i32, x: i32) -> BlockBounds {
    BlockBounds { min: [tile * 1024 + 300 + x, 12], size: [4, 4], height: 6 }
}

/// Has `conn` publish six solids and more, and a drawing of this many bytes, or none.
fn publish(n: &mut Node, conn: u64, solids: usize, drawing: usize, now: u64) -> Look {
    let bytes = vec![conn as u8; drawing];
    let look = match BlobRef::of(&bytes) {
        Some(file) => Look::Drawing(file.hash, file.len),
        None => Look::Solids(SOLID.repeat(solids.min(6))),
    };
    n.received(ConnId(conn), ClientToNode::PublishExterior(SOLID.repeat(solids), bytes), now);
    look
}

fn index(n: &mut Node, region: ListRegion, now: u64) -> ListIndex {
    let AvatarFile::Found(bytes) = n.block_index(region, false, now) else { panic!("there is always an index") };
    ListIndex::decode(region, &bytes).unwrap()
}

fn list(n: &mut Node, name: BlobRef, now: u64) -> Option<Arc<[u8]>> {
    match n.exterior_file(&name.hash, false, now) {
        AvatarFile::Found(bytes) => Some(bytes),
        _ => None,
    }
}

/// A node at which connection 1 claimed the first of these blocks, 2 the second and so on, with nothing published yet.
fn with_blocks(blocks: &[BlockBounds]) -> Node {
    let mut n = node();
    for (id, bounds) in (1..).zip(blocks) {
        sign_in(&mut n, &device(id), id.into(), T0);
        claim(&mut n, id.into(), *bounds, T0);
        drain(&mut n);
    }
    n
}

#[test]
fn a_list_has_every_block_of_a_tile_with_its_drawing_or_its_first_solids() {
    let blocks = [at(0, 40), at(0, 0), at(0, 80), at(5, 0), at(-1, 0), at(16, 0)];
    let mut n = with_blocks(&blocks);
    // Nothing is published yet.
    assert_eq!(index(&mut n, REGION, T0), ListIndex { made_ms: T0, lists: vec![] });
    let looks = [
        publish(&mut n, 1, 36, 500, T0),
        publish(&mut n, 2, 36, 0, T0),
        publish(&mut n, 3, 1, 0, T0),
        publish(&mut n, 4, 1, 500, T0),
    ];
    publish(&mut n, 5, 1, 500, T0);
    publish(&mut n, 6, 1, 500, T0);

    let now = T0 + 5;
    let found = index(&mut n, REGION, now);
    assert_eq!(found.made_ms, now);
    let tiles: Vec<_> = found.lists.iter().map(|(tile, _)| *tile).collect();
    assert_eq!(tiles, [SkylineTile { x: 0, z: 0 }, SkylineTile { x: 5, z: 0 }]);
    let listed = |id: usize| ListedBlock { bounds: blocks[id], look: looks[id].clone() };
    for ((tile, name), ids) in found.lists.iter().zip([&[1, 0, 2][..], &[3]]) {
        let bytes = list(&mut n, *name, now).unwrap();
        assert_eq!(BlobRef::of(&bytes), Some(*name));
        assert_eq!(BlockList::decode(*tile, &bytes), Some(ids.iter().map(|id| listed(*id)).collect()));
    }
    // The tiles to the west and the east are in other regions.
    for x in [-1, 1] {
        let region = ListRegion { x, z: 0 };
        let tiles: Vec<_> = index(&mut n, region, now).lists.iter().map(|(tile, _)| tile.x).collect();
        assert_eq!(tiles, [if x < 0 { -1 } else { 16 }]);
    }
    assert!(index(&mut n, ListRegion { x: i32::MAX, z: i32::MIN }, now).lists.is_empty());
}

#[test]
fn lists_are_made_anew_now_and_then_and_those_before_are_given_out_a_while_longer() {
    let mut n = with_blocks(&[at(0, 0), at(0, 40)]);
    publish(&mut n, 1, 1, 500, T0);
    publish(&mut n, 2, 1, 0, T0);
    let first = index(&mut n, REGION, T0).lists;
    assert_eq!(index(&mut n, REGION, T0 + 1).lists, first);

    // What changes soon after is in no list until its time has come. A drawing alone is a change.
    publish(&mut n, 2, 1, 500, T0 + 1);
    assert_eq!(index(&mut n, REGION, T0 + LIST_EVERY_MS - 1).lists, first);
    let now = T0 + LIST_EVERY_MS;
    let second = index(&mut n, REGION, now).lists;
    assert_ne!(second, first);
    let kept = |n: &mut Node, lists: &[(SkylineTile, BlobRef)], now| list(n, lists[0].1, now).is_some();
    assert!(kept(&mut n, &first, now) && kept(&mut n, &second, now));

    // What did not change for long is there all the same, and what was replaced goes.
    let later = now + LIST_KEPT_MS;
    index(&mut n, REGION, later - 1);
    assert!(kept(&mut n, &first, later - 1));
    index(&mut n, REGION, later);
    assert!(!kept(&mut n, &first, later) && kept(&mut n, &second, later));

    // A list that comes back is one there is now.
    publish(&mut n, 2, 1, 0, later);
    assert_eq!(index(&mut n, REGION, later).lists, first);
    publish(&mut n, 2, 1, 500, later);
    let now = later + LIST_EVERY_MS;
    assert_eq!(index(&mut n, REGION, now).lists, second);
    index(&mut n, REGION, now + LIST_KEPT_MS);
    assert!(kept(&mut n, &second, now + LIST_KEPT_MS));

    // With its last block a tile goes from the index.
    let now = now + LIST_KEPT_MS;
    for conn in 1..=2 {
        n.received(ConnId(conn), ClientToNode::Release, now);
    }
    assert!(index(&mut n, REGION, now).lists.is_empty());
}

#[test]
fn nodes_that_hold_the_same_blocks_name_the_same_list() {
    let blocks = [at(0, 0), at(0, 40), at(0, 80)];
    let (mut one, mut other) = (with_blocks(&blocks), with_blocks(&blocks));
    for conn in [1, 2, 3] {
        publish(&mut one, conn, 1, 500, T0);
    }
    publish(&mut other, 1, 1, 300, T0);
    index(&mut other, REGION, T0);
    for conn in [3, 1, 2] {
        publish(&mut other, conn, 1, 500, T0);
    }
    let now = T0 + LIST_EVERY_MS;
    assert_eq!(index(&mut one, REGION, now), index(&mut other, REGION, now));
}

#[test]
fn an_index_and_its_lists_are_paid_for_as_exteriors_are() {
    let mut config = NodeConfig::new(node_id());
    config.exteriors = ExteriorConfig { traffic: 100 * 30 * 24, room: 25_000 };
    let mut n = Node::new(config, [7; 32]);
    sign_in(&mut n, &device(1), 1, T0);
    claim(&mut n, 1, at(0, 0), T0);
    publish(&mut n, 1, 1, 500, T0);
    // An hour's share is 100 bytes, and an index of one list some 40. A HEAD costs nothing.
    let mut found = 0;
    while matches!(n.block_index(REGION, false, T0), AvatarFile::Found(_)) {
        found += 1;
        assert!(matches!(n.block_index(REGION, true, T0), AvatarFile::Found(_)));
    }
    assert_eq!((found, n.block_index(REGION, false, T0)), (2, AvatarFile::Spent));
    let AvatarFile::Found(bytes) = n.block_index(REGION, true, T0) else { panic!("it costs nothing") };
    let (_, name) = ListIndex::decode(REGION, &bytes).unwrap().lists[0];
    assert_eq!(n.exterior_file(&name.hash, false, T0), AvatarFile::Spent);
}
