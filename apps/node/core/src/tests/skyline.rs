use super::*;
use mv_proto::FacadeDelta;

fn take(node: &mut Node) -> Vec<FacadeDelta> {
    drain(node)
        .into_iter()
        .flat_map(|o| match o {
            NodeOutput::Send { message: NodeToClient::Skyline(parts), conn: ConnId(2) } => {
                FacadeDelta::batch(&parts).unwrap()
            }
            _ => Vec::new(),
        })
        .collect()
}

#[test]
fn only_claims_publish_and_subscription_never_admits_a_visitor() {
    let mut n = node();
    sign_in(&mut n, &device(1), 1, T0);
    sign_in(&mut n, &device(2), 2, T0);
    let at = BlockBounds { min: [12, 12], size: [4, 6], height: 6 };
    let parts = [0, 128, 255, 63, 0, 255].repeat(36);
    let publish = ClientToNode::PublishFacade(parts.clone());
    n.received(ConnId(1), publish.clone(), T0);
    claim(&mut n, 1, at, T0);
    n.received(ConnId(2), ClientToNode::WatchSkyline(32), T0);
    announce(&mut n, 2, [620., 0., 0.], T0);
    n.tick(T0 + 300);
    assert_eq!(take(&mut n), [FacadeDelta::Arrival(100)]);
    n.received(ConnId(1), publish.clone(), T0 + 300);
    n.tick(T0 + 500);
    let far = take(&mut n);
    assert_eq!(far.len(), 1);
    assert_eq!(far[0], FacadeDelta::Set(mv_proto::Facade { bounds: at, parts: parts[..36].to_vec() }));
    assert_eq!(n.stats().visits, 0);
    n.received(ConnId(2), ClientToNode::WatchSkyline(32), T0 + 500);
    n.received(ConnId(1), publish, T0 + 500);
    n.tick(T0 + 750);
    assert!(take(&mut n).is_empty());
    announce(&mut n, 2, [256., 0., 0.], T0 + 750);
    n.tick(T0 + 1100);
    assert_eq!(take(&mut n), [FacadeDelta::Extend(at.min, parts[36..].to_vec())]);
    for bad in [vec![0; 1], vec![0; 6], vec![255; 6], parts.repeat(2)] {
        n.received(ConnId(1), ClientToNode::PublishFacade(bad), T0 + 1100);
    }
    n.tick(T0 + 1250);
    assert!(take(&mut n).is_empty());
    n.received(ConnId(1), ClientToNode::Release, T0 + 1250);
    n.tick(T0 + 1500);
    assert_eq!(take(&mut n), [FacadeDelta::Remove(at.min)]);
    assert_eq!(n.stats().visits, 0);
}

#[test]
fn busy_writers_get_only_the_latest_revision_and_reentry_does_not_resend() {
    let mut n = node();
    sign_in(&mut n, &device(1), 1, T0);
    sign_in(&mut n, &device(2), 2, T0);
    let bounds = BlockBounds { min: [12, 12], size: [10, 10], height: 12 };
    claim(&mut n, 1, bounds, T0);
    let publish = |colour| ClientToNode::PublishFacade([0, 128, 255, 63, 0, colour].repeat(36));
    n.received(ConnId(1), publish(1), T0);
    n.received(ConnId(2), ClientToNode::WatchSkyline(12), T0);
    announce(&mut n, 2, [13. * 64., 0., 0.], T0);
    n.tick(T0 + 300);
    while let Some(event) = n.poll_output_when(|_| false) {
        assert!(!matches!(event, NodeOutput::Send { message: NodeToClient::Skyline(_), .. }));
    }
    n.received(ConnId(1), publish(2), T0 + 310);
    n.tick(T0 + 500);
    let records = take(&mut n);
    assert!(matches!(&records[..],[FacadeDelta::Set(f),FacadeDelta::Arrival(100)] if f.parts[5]==2));
    // Two cells of prefetch and two more of hysteresis.
    for (i, x) in [15, 13, 16, 17].into_iter().enumerate() {
        let now = T0 + 700 + i as u64 * 500;
        announce(&mut n, 2, [(x * 64) as f32, 0., 0.], now);
        n.tick(now + 300);
        let got = take(&mut n);
        if x == 17 { assert_eq!(got, [FacadeDelta::Remove(bounds.min)]) } else { assert!(got.is_empty()) }
    }
    n.received(ConnId(2), ClientToNode::WatchSkyline(32), T0 + 2600);
    n.tick(T0 + 2800);
    assert!(matches!(take(&mut n).as_slice(), [FacadeDelta::Set(_)]));
    n.disconnected(ConnId(1), T0 + 2900);
    n.tick(T0 + 3100);
    assert_eq!(take(&mut n), [FacadeDelta::Remove(bounds.min)]);
}

#[test]
fn a_viewer_beyond_the_limit_is_told_that_nothing_more_comes() {
    let mut n = node();
    for i in 0..crate::skyline::READERS {
        let mut name = [0xee; 32];
        name[..8].copy_from_slice(&(i as u64).to_le_bytes());
        assert!(n.skyline.watch(mv_identity::DevicePublicKey(Bytes32(name)), 32, NODE_VERSION));
    }
    sign_in(&mut n, &device(2), 2, T0);
    for _ in 0..2 {
        n.received(ConnId(2), ClientToNode::WatchSkyline(32), T0);
        assert_eq!(take(&mut n), [FacadeDelta::Arrival(100)]);
    }
}

#[test]
fn hosts_that_keep_changing_their_previews_keep_no_newcomer_waiting() {
    let mut n = node();
    // Six of them, nearer than the 24 that stand still.
    for i in 0..30 {
        sign_in(&mut n, &device(i + 10), u64::from(i) + 10, T0);
        let [x, z] = [i32::from(i % 6) * 14, i32::from(i / 6) * 14].map(|at| at + 12);
        let bounds = BlockBounds { min: [x, if i < 6 { z } else { z + 64 }], size: [4, 4], height: 4 };
        claim(&mut n, u64::from(i) + 10, bounds, T0);
        let [NodeOutput::Send { message: NodeToClient::Claimed { .. }, .. }] = &drain(&mut n)[..] else { panic!() };
        let parts = [0, 128, 255, 63, 0, 255].repeat(36);
        n.received(ConnId(u64::from(i) + 10), ClientToNode::PublishFacade(parts), T0);
    }
    sign_in(&mut n, &device(2), 2, T0);
    announce(&mut n, 2, [1., 0., 1.], T0);
    n.received(ConnId(2), ClientToNode::WatchSkyline(32), T0);
    let (mut seen, mut last) = (BTreeSet::new(), 0);
    for turn in 1..=24 {
        let now = T0 + turn * 125;
        for i in 0..6 {
            let parts = [0, 128, 255, 63, 0, turn as u8].repeat(36);
            n.received(ConnId(i + 10), ClientToNode::PublishFacade(parts), now);
        }
        n.tick(now);
        for item in take(&mut n) {
            match item {
                FacadeDelta::Set(facade) => drop(seen.insert(facade.bounds.min)),
                FacadeDelta::Arrival(percent) => {
                    assert!(percent >= last, "{last} to {percent}");
                    last = percent;
                    if percent == 100 {
                        assert_eq!(seen.len(), 30, "it has every building that stood there");
                        return;
                    }
                }
                _ => {}
            }
        }
    }
    panic!("still at {last} percent after three seconds");
}

/// The tile's body as records, and its tag.
fn tile_of(
    n: &mut Node,
    tile: mv_proto::SkylineTile,
    if_none_match: Option<&str>,
) -> (String, Option<Vec<FacadeDelta>>) {
    match n.skyline_tile(tile, if_none_match) {
        crate::TileAnswer::Unchanged { etag } => (etag, None),
        crate::TileAnswer::Body { etag, bytes } => (etag, Some(FacadeDelta::tile(&bytes).expect("a tile decodes"))),
    }
}

#[test]
fn a_tile_serves_the_previews_held_in_its_districts_with_a_tag_that_changes_with_them() {
    use mv_proto::{Facade, SkylineTile};
    let mut n = node();
    let tile = SkylineTile { x: 0, z: 0 };
    let (empty, records) = tile_of(&mut n, tile, None);
    assert_eq!(records, Some(Vec::new()));
    // A tile with nothing in it has the same tag until something comes, and the tag says so.
    assert_eq!(tile_of(&mut n, tile, Some(&empty)), (empty.clone(), None));
    assert!(empty.starts_with('"') && empty.ends_with('"'));

    sign_in(&mut n, &device(1), 1, T0);
    sign_in(&mut n, &device(2), 2, T0);
    let near = BlockBounds { min: [12, 12], size: [10, 10], height: 12 };
    // In district (3, 3), still tile (0, 0); its middle is in another cell than its corner's.
    let far = BlockBounds { min: [3 * 256 + 12, 3 * 256 + 12], size: [100, 100], height: 30 };
    claim(&mut n, 1, near, T0);
    claim(&mut n, 2, far, T0);
    let parts = |colour: u8| [0, 128, 255, 63, 0, colour].repeat(36);
    n.received(ConnId(1), ClientToNode::PublishFacade(parts(1)), T0);
    let (one, records) = tile_of(&mut n, tile, Some(&empty));
    assert_ne!(one, empty);
    let set = |bounds, colour| FacadeDelta::Set(Facade { bounds, parts: parts(colour)[..36].to_vec() });
    let extend = |bounds: BlockBounds, colour| FacadeDelta::Extend(bounds.min, parts(colour)[36..].to_vec());
    assert_eq!(records, Some(vec![set(near, 1), extend(near, 1)]));
    assert_eq!(tile_of(&mut n, tile, Some(&one)), (one.clone(), None));
    // Weak, listed and starred tags match too; another does not.
    for header in [format!("W/{one}"), format!("\"x\", {one}"), "*".into()] {
        assert_eq!(tile_of(&mut n, tile, Some(&header)).1, None, "{header}");
    }
    assert!(tile_of(&mut n, tile, Some("\"x\"")).1.is_some());

    // Silhouettes first, in the order of the corners, then detail.
    n.received(ConnId(2), ClientToNode::PublishFacade(parts(2)), T0);
    let (two, records) = tile_of(&mut n, tile, Some(&one));
    assert_ne!(two, one);
    assert_eq!(records, Some(vec![set(near, 1), set(far, 2), extend(near, 1), extend(far, 2)]));
    // The same preview again changes nothing.
    n.received(ConnId(2), ClientToNode::PublishFacade(parts(2)), T0);
    assert_eq!(tile_of(&mut n, tile, Some(&two)), (two.clone(), None));
    // Another tile has none of it.
    assert_eq!(tile_of(&mut n, SkylineTile { x: 1, z: 0 }, None).1, Some(Vec::new()));
    assert_eq!(tile_of(&mut n, SkylineTile { x: -1, z: 0 }, None).1, Some(Vec::new()));

    // A preview that goes changes the tag, and the last one going leaves a tag no earlier one had.
    n.received(ConnId(1), ClientToNode::Release, T0 + 10);
    let (three, records) = tile_of(&mut n, tile, Some(&two));
    assert_eq!(records, Some(vec![set(far, 2), extend(far, 2)]));
    n.received(ConnId(2), ClientToNode::PublishFacade(Vec::new()), T0 + 20);
    let (four, records) = tile_of(&mut n, tile, Some(&three));
    assert_eq!(records, Some(Vec::new()));
    assert!(![&one, &two, &three].contains(&&four));

    // Another run of the node tags the same tile otherwise.
    let mut other = Node::new(config(), [8; 32]);
    assert_ne!(tile_of(&mut other, tile, None).0, four);
}

#[test]
fn a_tile_holds_at_most_its_limit_with_silhouettes_before_detail() {
    use mv_proto::SkylineTile;
    let device_n = |n: u64| {
        let mut seed = [1u8; 32];
        seed[..8].copy_from_slice(&n.to_le_bytes());
        RootKey::from_seed(&seed).device(&seed, u64::MAX)
    };
    let mut n = node();
    let parts = [0, 128, 255, 63, 0, 9].repeat(36);
    // 16 districts of 25 blocks each: 400 previews of about 240 bytes, more than a tile holds.
    let mut conn = 10;
    for dx in 0..4 {
        for dz in 0..4 {
            for i in 0..5 {
                for j in 0..5 {
                    conn += 1;
                    let device = device_n(conn);
                    sign_in(&mut n, &device, conn, T0);
                    let min = [dx * 256 + 12 + i * 40, dz * 256 + 12 + j * 40];
                    claim(&mut n, conn, BlockBounds { min, size: [20, 20], height: 10 }, T0);
                    n.received(ConnId(conn), ClientToNode::PublishFacade(parts.clone()), T0);
                    drain(&mut n);
                }
            }
        }
    }
    let crate::TileAnswer::Body { bytes, .. } = n.skyline_tile(SkylineTile { x: 0, z: 0 }, None) else { panic!() };
    assert!(bytes.len() <= SkylineTile::MAX_BYTES && bytes.len() > SkylineTile::MAX_BYTES - 300, "{}", bytes.len());
    let records = FacadeDelta::tile(&bytes).unwrap();
    let sets = records.iter().take_while(|r| matches!(r, FacadeDelta::Set(_))).count();
    assert_eq!(sets, 400, "every silhouette");
    assert!(records[sets..].iter().all(|r| matches!(r, FacadeDelta::Extend(..))));
    assert!(records.len() < 800, "not every detail");
}

#[test]
fn detail_is_opt_in_paced_replaced_and_invisible_to_old_readers() {
    let mut n = node();
    let at = BlockBounds { min: [12, 12], size: [4, 4], height: 6 };
    for id in 1..=3 {
        sign_in(&mut n, &device(id), id.into(), T0);
    }
    let nonce = connect(&mut n, 4, T0);
    n.received(ConnId(4), auth_at(1, &device(4), node_id(), nonce), T0);
    drain(&mut n);
    claim(&mut n, 1, at, T0);
    let parts = [0, 128, 255, 63, 0, 255].to_vec();
    let bytes = vec![7; mv_proto::Facade::EXTERIOR_BYTES_BEFORE];
    let hash = *blake3::hash(&bytes).as_bytes();
    let publish = |bytes| ClientToNode::PublishExterior(parts.clone(), bytes);
    n.received(ConnId(1), publish(bytes.clone()), T0);
    for id in 2..=4 {
        n.received(ConnId(id), ClientToNode::WatchSkyline(4), T0);
        announce(&mut n, id, [12., 0., 12.], T0);
    }
    let now = T0 + 300;
    n.tick(now);
    let mut readers = 0;
    for output in drain(&mut n) {
        if let NodeOutput::Send { conn, message: NodeToClient::Skyline(batch) } = output {
            readers += 1;
            let records = FacadeDelta::batch(&batch).unwrap();
            let told = FacadeDelta::Drawing(at.min, hash, bytes.len() as u32);
            assert_eq!(records.contains(&told), conn != ConnId(4));
            assert!(!records.contains(&FacadeDelta::Detail(at.min, hash)));
        }
    }
    assert_eq!(readers, 3);
    let get = ClientToNode::GetExterior(at.min, hash);
    n.received(ConnId(1), publish(vec![8; mv_proto::Facade::EXTERIOR_BYTES + 1]), now);
    for id in [2, 2, 3] {
        n.received(ConnId(id), get.clone(), now);
    }
    let sent = |n: &mut Node| {
        drain(n)
            .into_iter()
            .filter(|o| matches!(o, NodeOutput::Send { message: NodeToClient::Exterior(_, b), .. } if b == &bytes))
            .count()
    };
    assert_eq!(sent(&mut n), 1);
    n.tick(now + 100);
    assert_eq!(sent(&mut n), 0);
    n.tick(now + 130);
    assert_eq!(sent(&mut n), 1);
    for id in [2, 3] {
        n.received(ConnId(id), get.clone(), now + 130);
    }
    n.tick(now + 400);
    assert_eq!(sent(&mut n), 0);
    let tile = mv_proto::SkylineTile::of(at.district());
    let (etag, _) = tile_of(&mut n, tile, None);
    n.received(ConnId(1), publish(vec![8; 100]), now + 401);
    assert_eq!(tile_of(&mut n, tile, Some(&etag)), (etag, None));
    n.tick(now + 800);
    assert_eq!(sent(&mut n), 0, "queued drawings expire on replacement");
    assert_eq!(n.stats().visits, 0);
}

/// What this connection is told of drawings.
fn told_of(n: &mut Node, conn: u64) -> Vec<FacadeDelta> {
    let outputs = drain(n).into_iter();
    let batches = outputs.filter_map(|output| match output {
        NodeOutput::Send { conn: to, message: NodeToClient::Skyline(batch) } if to == ConnId(conn) => Some(batch),
        _ => None,
    });
    let records = batches.flat_map(|batch| FacadeDelta::batch(&batch).unwrap());
    records.filter(|record| matches!(record, FacadeDelta::Detail(..) | FacadeDelta::Drawing(..))).collect()
}

#[test]
fn a_viewer_and_a_host_of_an_older_version_have_no_part_in_longer_drawings() {
    use mv_proto::Facade;
    let parts = vec![0, 128, 255, 63, 0, 255];
    for (viewer_version, len, told) in [
        (5, Facade::EXTERIOR_BYTES, true),
        (4, Facade::EXTERIOR_BYTES_BEFORE, true),
        (4, Facade::EXTERIOR_BYTES_BEFORE + 1, false),
    ] {
        let mut n = node();
        let at = BlockBounds { min: [12, 12], size: [4, 4], height: 6 };
        sign_in(&mut n, &device(1), 1, T0);
        let nonce = connect(&mut n, 2, T0);
        n.received(ConnId(2), auth_at(viewer_version, &device(2), node_id(), nonce), T0);
        claim(&mut n, 1, at, T0);
        let bytes = vec![7; len];
        let hash = *blake3::hash(&bytes).as_bytes();
        n.received(ConnId(1), ClientToNode::PublishExterior(parts.clone(), bytes), T0);
        n.received(ConnId(2), ClientToNode::WatchSkyline(4), T0);
        announce(&mut n, 2, [12., 0., 12.], T0);
        n.tick(T0 + 300);
        let expected = match viewer_version {
            5 => FacadeDelta::Drawing(at.min, hash, len as u32),
            _ => FacadeDelta::Detail(at.min, hash),
        };
        assert_eq!(told_of(&mut n, 2), if told { vec![expected] } else { vec![] }, "{viewer_version} {len}");
        // It gets none by asking for a name it was not told of either.
        n.received(ConnId(2), ClientToNode::GetExterior(at.min, hash), T0 + 300);
        n.tick(T0 + 600);
        let sent = drain(&mut n).into_iter();
        let sent = sent.filter(|o| matches!(o, NodeOutput::Send { message: NodeToClient::Exterior(..), .. })).count();
        assert_eq!(sent, usize::from(told));
    }

    // The host of an older version is held to the older limit, as it always was.
    let mut n = node();
    let nonce = connect(&mut n, 1, T0);
    n.received(ConnId(1), auth_at(4, &device(1), node_id(), nonce), T0);
    claim(&mut n, 1, BlockBounds { min: [12, 12], size: [4, 4], height: 6 }, T0);
    n.received(ConnId(1), ClientToNode::PublishExterior(parts, vec![7; Facade::EXTERIOR_BYTES_BEFORE + 1]), T0);
    assert_eq!(n.stats().exteriors, 0);
}

#[test]
fn drawings_are_files_by_name_within_their_room_and_traffic_and_go_with_their_blocks() {
    let parts = vec![0, 128, 255, 63, 0, 255];
    let mut config = NodeConfig::new(node_id());
    config.exteriors = ExteriorConfig { traffic: 10_000 * 30 * 24, room: 25_000 };
    let mut n = Node::new(config, [7; 32]);
    let publish = |n: &mut Node, conn: u64, byte: u8, now: u64| {
        n.received(ConnId(conn), ClientToNode::PublishExterior(parts.clone(), vec![byte; 10_000]), now);
        *blake3::hash(&[byte; 10_000]).as_bytes()
    };
    for id in 1..=4 {
        sign_in(&mut n, &device(id), id.into(), T0);
        claim(&mut n, id.into(), BlockBounds { min: [12 + 20 * i32::from(id), 12], size: [4, 4], height: 6 }, T0);
        drain(&mut n);
    }
    let held = |n: &Node| (n.stats().exteriors, n.stats().exterior_bytes);

    // Two blocks that look the same take the room of one, and there is room for two in all.
    let first = publish(&mut n, 1, 1, T0);
    assert_eq!(publish(&mut n, 2, 1, T0), first);
    assert_eq!(held(&n), (1, 10_000));
    let second = publish(&mut n, 3, 2, T0);
    let third = publish(&mut n, 4, 3, T0);
    assert_eq!(held(&n), (2, 20_000));
    assert_eq!(n.exterior_file(&third, true, T0), AvatarFile::Missing);

    // What takes the place of another needs no more room. The preview of a block without a drawing stands.
    let fourth = publish(&mut n, 3, 4, T0);
    assert_eq!((held(&n), n.exterior_file(&second, true, T0)), ((2, 20_000), AvatarFile::Missing));
    let tile = mv_proto::SkylineTile::of(mv_proto::District { x: 0, z: 0 });
    let TileAnswer::Body { bytes, .. } = n.skyline_tile(tile, None) else { panic!("it has a body") };
    assert_eq!(FacadeDelta::tile(&bytes).unwrap().len(), 4);

    // An hour's share is one of them. A HEAD costs nothing.
    assert!(matches!(n.exterior_file(&fourth, false, T0), AvatarFile::Found(bytes) if *bytes == [4; 10_000]));
    assert!(matches!(n.exterior_file(&fourth, true, T0), AvatarFile::Found(_)));
    assert_eq!(n.exterior_file(&first, false, T0), AvatarFile::Spent);
    assert!(matches!(n.exterior_file(&first, false, T0 + 3_600_000), AvatarFile::Found(_)));

    // The last block with a drawing takes it along.
    n.received(ConnId(1), ClientToNode::Release, T0 + 3_600_000);
    assert_eq!(held(&n), (2, 20_000));
    n.received(ConnId(2), ClientToNode::Release, T0 + 3_600_000);
    assert_eq!((held(&n), n.exterior_file(&first, true, T0 + 3_600_000)), ((1, 10_000), AvatarFile::Missing));
}

/// Lets the time from `from` to `to` pass with these connections alive, and returns the names of the drawings that the
/// first of them is told of.
fn pass(n: &mut Node, conns: &[u64], from: u64, to: u64) -> Vec<[u8; 32]> {
    for now in (from..to).step_by(1_000).chain([to]) {
        for &conn in conns {
            announce(n, conn, [12., 0., 12.], now);
        }
        n.tick(now);
    }
    let named = |record| if let FacadeDelta::Drawing(_, hash, _) = record { Some(hash) } else { None };
    told_of(n, conns[0]).into_iter().filter_map(named).collect()
}

const PARTS: [u8; 6] = [0, 128, 255, 63, 0, 255];

/// Publishes the drawing number `of`, which is `len` bytes long, and returns its name.
fn publish_drawing(n: &mut Node, conn: u64, of: u8, len: usize, now: u64) -> [u8; 32] {
    let bytes = vec![of; len];
    let name = *blake3::hash(&bytes).as_bytes();
    n.received(ConnId(conn), ClientToNode::PublishExterior(PARTS.to_vec(), bytes), now);
    name
}

fn holds(n: &mut Node, name: &[u8; 32], now: u64) -> bool {
    n.exterior_file(name, true, now) != AvatarFile::Missing
}

#[test]
fn a_host_that_changes_its_exterior_too_often_waits_and_ends_with_its_newest() {
    const EVERY: u64 = mv_proto::EXTERIOR_CHANGE_EVERY_MS;
    const AT_ONCE: u8 = mv_proto::EXTERIOR_CHANGES as u8;
    let at = BlockBounds { min: [12, 12], size: [4, 4], height: 6 };
    let mut n = node();
    for id in 1..=2 {
        sign_in(&mut n, &device(id), id.into(), T0);
    }
    n.received(ConnId(2), ClientToNode::WatchSkyline(4), T0);
    claim(&mut n, 1, at, T0);

    // So many go through at once, and the same one again is no change.
    let mut last = [0; 32];
    for of in 0..AT_ONCE {
        last = publish_drawing(&mut n, 1, of, 1_000, T0);
        publish_drawing(&mut n, 1, of, 1_000, T0);
        assert!(holds(&mut n, &last, T0), "{of}");
    }
    assert_eq!(pass(&mut n, &[2, 1], T0, T0 + 2_000), [last]);

    // Of what comes after that the newest waits, and nobody is told of any until its time has come.
    let first = publish_drawing(&mut n, 1, 100, 1_000, T0 + 2_000);
    let newest = publish_drawing(&mut n, 1, 101, 1_000, T0 + 2_000);
    assert!(pass(&mut n, &[2, 1], T0 + 2_000, T0 + EVERY - 1).is_empty());
    assert!(holds(&mut n, &last, T0 + EVERY - 1) && !holds(&mut n, &newest, T0 + EVERY - 1));
    assert!(n.next_deadline_ms().is_some_and(|due| due <= T0 + EVERY));
    assert_eq!(pass(&mut n, &[2, 1], T0 + EVERY, T0 + EVERY + 2_000), [newest]);
    assert!(!holds(&mut n, &last, T0 + EVERY + 2_000) && !holds(&mut n, &first, T0 + EVERY + 2_000));

    // Going back to what is shown takes back what waits.
    publish_drawing(&mut n, 1, 102, 1_000, T0 + EVERY + 2_000);
    publish_drawing(&mut n, 1, 101, 1_000, T0 + EVERY + 2_000);
    let now = T0 + 2 * EVERY + 2_000;
    assert!(pass(&mut n, &[2, 1], T0 + EVERY + 2_000, now).is_empty());
    assert!(holds(&mut n, &newest, now));

    // Neither a new claim nor a new session gives more changes, and what was published last is there at once.
    let last = publish_drawing(&mut n, 1, 103, 1_000, now);
    assert!(holds(&mut n, &last, now));
    n.received(ConnId(1), ClientToNode::Release, now);
    n.disconnected(ConnId(1), now);
    drain(&mut n);
    sign_in(&mut n, &device(1), 3, now);
    claim(&mut n, 3, at, now);
    let next = publish_drawing(&mut n, 3, 104, 1_000, now);
    assert!(!holds(&mut n, &next, now));
    publish_drawing(&mut n, 3, 103, 1_000, now);
    assert!(holds(&mut n, &last, now));

    // What waits goes with the block.
    publish_drawing(&mut n, 3, 105, 1_000, now);
    n.received(ConnId(3), ClientToNode::Release, now);
    pass(&mut n, &[2, 3], now, now + EVERY);
    assert_eq!(n.stats().exteriors, 0);

    // After so long all of it has come back.
    let then = now + u64::from(AT_ONCE) * EVERY;
    pass(&mut n, &[2, 3], now + EVERY, then);
    drain(&mut n);
    claim(&mut n, 3, at, then);
    for of in 0..AT_ONCE {
        let name = publish_drawing(&mut n, 3, of, 1_000, then);
        assert!(holds(&mut n, &name, then), "{of}");
    }
    let over = publish_drawing(&mut n, 3, 200, 1_000, then);
    assert!(!holds(&mut n, &over, then));
}

#[test]
fn exteriors_that_wait_count_for_the_room() {
    let mut config = NodeConfig::new(node_id());
    config.exteriors = ExteriorConfig { traffic: 1_000_000_000, room: 25_000 };
    let mut n = Node::new(config, [7; 32]);
    for id in 1..=2 {
        sign_in(&mut n, &device(id), id.into(), T0);
        claim(&mut n, id.into(), BlockBounds { min: [12 + 20 * i32::from(id), 12], size: [4, 4], height: 6 }, T0);
        drain(&mut n);
    }
    let held = |n: &Node| (n.stats().exteriors, n.stats().exterior_bytes);
    for of in 0..=mv_proto::EXTERIOR_CHANGES as u8 {
        publish_drawing(&mut n, 1, of, 10_000, T0);
    }
    // One is held and one waits, so there is no room for the other block's until that has taken the place of the first.
    publish_drawing(&mut n, 2, 100, 10_000, T0);
    assert_eq!(held(&n), (1, 10_000));
    let now = T0 + mv_proto::EXTERIOR_CHANGE_EVERY_MS;
    pass(&mut n, &[1, 2], T0, now);
    assert_eq!(held(&n), (1, 10_000));
    publish_drawing(&mut n, 2, 100, 10_000, now);
    assert_eq!(held(&n), (2, 20_000));
}
