//! Lists of blocks and their indexes: what they are on the wire, what is not one, and the paths they are at.
use crate::*;

const TILE: SkylineTile = SkylineTile { x: -1, z: 2 };
const SOLID: [u8; 6] = [0, 128, 255, 63, 0, 255];

fn block(x: i32, z: i32, look: Look) -> ListedBlock {
    ListedBlock { bounds: BlockBounds { min: [x, z], size: [40, 25], height: 900 }, look }
}

fn blocks() -> Vec<ListedBlock> {
    vec![
        block(-1024, 2048, Look::Drawing([7; 32], 37_700)),
        block(-1024, 3071, Look::Solids(SOLID.repeat(6))),
        block(-1, 2500, Look::Solids(SOLID.to_vec())),
    ]
}

#[test]
fn a_list_says_where_the_blocks_of_a_tile_stand_and_how_they_look() {
    let bytes = BlockList::encode(TILE, blocks());
    assert_eq!(BlockList::decode(TILE, &bytes), Some(blocks()));
    assert_eq!(BlockList::decode(TILE, &[]), Some(vec![]));
    // 42 bytes for a block with a drawing: 2 for its corner, 5 for its size and height, and the rest for its look.
    let mut drawing = vec![0, 0, 40, 25, 0x84, 7, 1];
    drawing.extend([7; 32]);
    drawing.extend([0xc4, 0xa6, 2]);
    assert_eq!((drawing.len(), bytes.starts_with(&drawing)), (42, true));
    // A tile elsewhere has the same list if the same stands there.
    let moved = BlockList::decode(SkylineTile { x: 5, z: -3 }, &bytes).unwrap();
    assert_eq!(moved[0].bounds.min, [5 * 1024, -3 * 1024]);
}

#[test]
fn what_is_no_list_is_refused_whole() {
    let good = BlockList::encode(TILE, blocks());
    assert_eq!(BlockList::decode(TILE, &good[..good.len() - 1]), None, "cut short");
    assert_eq!(BlockList::decode(TILE, &[&good[..], &[0]].concat()), None, "with more behind");
    assert_eq!(BlockList::decode(TILE, &[&good[..], &good[..]].concat()), None, "a corner twice, and out of order");
    assert_eq!(BlockList::decode(TILE, &vec![0; MAX_LIST_LEN as usize + 1]), None);
    let looks = [
        Look::Drawing([7; 32], 0),
        Look::Solids(vec![]),
        Look::Solids(SOLID[..5].to_vec()),
        Look::Solids(SOLID.repeat(7)),
        Look::Solids(vec![0xff; 6]),
    ];
    for look in looks {
        let bytes = BlockList::encode(TILE, [block(-1000, 2100, look.clone())]);
        assert_eq!(BlockList::decode(TILE, &bytes), None, "{look:?}");
    }
    // A corner beyond the tile's far edge.
    let beyond = postcard::to_allocvec(&(1024u16, 0u16, [4u16; 2], 4u16, Look::Drawing([7; 32], 1))).unwrap();
    assert_eq!(BlockList::decode(TILE, &beyond), None);
    // At the end of the world a tile is there only in part.
    let last = SkylineTile { x: i32::MAX / 1024 + 1, z: 0 };
    assert_eq!(BlockList::decode(last, &good), None);
}

#[test]
fn a_list_leaves_out_what_is_not_in_its_tile_and_what_is_too_much() {
    let outside = [block(-1025, 2100, Look::Drawing([1; 32], 1)), block(0, 2100, Look::Drawing([1; 32], 1))];
    assert!(BlockList::encode(TILE, outside).is_empty());
    let many = (0..10_000).map(|n| block(-1024 + n / 1000 * 50, 2048 + n % 1000, Look::Drawing([7; 32], 5000)));
    let bytes = BlockList::encode(TILE, many);
    assert!(bytes.len() <= MAX_LIST_LEN as usize && bytes.len() > MAX_LIST_LEN as usize - 50);
    assert!(BlockList::decode(TILE, &bytes).unwrap().len() > 5000);
}

#[test]
fn an_index_names_the_list_of_each_tile_of_a_region() {
    let region = ListRegion { x: -1, z: 0 };
    let list = |n: u8| BlobRef { hash: [n; 32], len: u32::from(n) };
    let (first, last) = (SkylineTile { x: -16, z: 0 }, SkylineTile { x: -1, z: 15 });
    assert_eq!([first, last, TILE].map(ListRegion::of), [region; 3]);
    let index =
        ListIndex { made_ms: 1_800_000_000_000, lists: vec![(first, list(1)), (TILE, list(2)), (last, list(3))] };
    let bytes = index.encode();
    assert_eq!(ListIndex::decode(region, &bytes), Some(index.clone()));
    assert_eq!(ListIndex::decode(region, &bytes[..bytes.len() - 1]), None);
    assert_eq!(ListIndex::decode(region, &[&bytes[..], &[0]].concat()), None);
    for lists in
        [vec![(last, list(3)), (first, list(1))], vec![(first, list(1)), (first, list(1))], vec![(first, list(0))]]
    {
        assert_eq!(ListIndex::decode(region, &ListIndex { made_ms: 1, lists }.encode()), None);
    }
    let long = BlobRef { hash: [1; 32], len: MAX_LIST_LEN + 1 };
    assert_eq!(ListIndex::decode(region, &ListIndex { made_ms: 1, lists: vec![(first, long)] }.encode()), None);
    // A full one fits.
    let all = (0..16)
        .flat_map(|x| (0..16).map(move |z| (region.tile(x, z).unwrap(), BlobRef { hash: [9; 32], len: MAX_LIST_LEN })));
    let full = ListIndex { made_ms: u64::MAX, lists: all.collect() };
    assert!(full.encode().len() <= MAX_LIST_INDEX_LEN as usize);
    assert_eq!(ListIndex::decode(region, &full.encode()), Some(full));
}

#[test]
fn a_region_has_one_path() {
    let region = ListRegion { x: -3, z: 7 };
    assert_eq!(region.path(), "/blocks/-3/7.bin");
    for region in [region, ListRegion { x: i32::MIN, z: i32::MAX }, ListRegion { x: 0, z: 0 }] {
        assert_eq!(ListRegion::from_path(&region.path()), Some(region));
    }
    let others = [
        "/blocks",
        "/blocks/",
        "/blocks/1",
        "/blocks/1/2",
        "/blocks/1/2.BIN",
        "/blocks/1/2.bin?x",
        "/blocks/01/2.bin",
        "/blocks/-0/2.bin",
        "/blocks/+1/2.bin",
        "/blocks/1/2/3.bin",
        "/blocks//2.bin",
        "/blocks1/2.bin",
        "/blocks/1/99999999999.bin",
        "/blocks/1/2.bin/",
        "/skyline/1/2",
    ];
    for path in others {
        assert_eq!(ListRegion::from_path(path), None, "{path}");
    }
    assert_eq!(ListRegion { x: i32::MAX, z: 0 }.tile(0, 0), None);
    assert_eq!(region.tile(16, 0), None);
}
