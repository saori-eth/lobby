use super::*;

#[test]
fn skyline_records_are_bounded_and_truncated_batches_are_rejected() {
    let solid = [0, 128, 255, 63, 0, 255];
    let published = ClientToNode::PublishFacade(solid.repeat(36));
    assert_eq!(published.encode().len(), 219);
    assert_eq!(ClientToNode::decode(&published.encode()), Ok(published));
    let batch = NodeToClient::Skyline(vec![0; FacadeDelta::BATCH]);
    assert_eq!(batch.encode().len(), 1024);
    assert_eq!(NodeToClient::decode(&batch.encode()), Ok(batch));
    let extension = FacadeDelta::Extend([i32::MIN, i32::MAX], solid.repeat(30)).encode();
    for n in 1..extension.len() {
        assert!(FacadeDelta::batch(&extension[..n]).is_none());
    }
    assert!(FacadeDelta::batch(&[0; FacadeDelta::BATCH + 1]).is_none());
    assert!(!Facade::valid_parts(&[0, 128, 255, 63, 10, 255])); // unknown finish
    assert!(!Facade::valid_parts(&[0, 0, 0, 0, 1, 0])); // coincident beam ends
    assert!(Facade::valid_parts(&[1, 0, 0, 0, 1, 0])); // reversed beam
}

#[test]
fn a_tile_is_four_by_four_districts_and_has_one_path() {
    assert_eq!(SkylineTile::of(District { x: 3, z: 4 }), SkylineTile { x: 0, z: 1 });
    assert_eq!(SkylineTile::of(District { x: -1, z: -4 }), SkylineTile { x: -1, z: -1 });
    assert_eq!(SkylineTile::of(District { x: -5, z: 0 }), SkylineTile { x: -2, z: 0 });
    assert!(SkylineTile { x: -1, z: 0 }.contains(District { x: -4, z: 3 }));
    assert!(!SkylineTile { x: -1, z: 0 }.contains(District { x: -5, z: 3 }));
    for tile in [SkylineTile { x: 0, z: 0 }, SkylineTile { x: -7, z: 12 }, SkylineTile { x: i32::MIN, z: i32::MAX }] {
        assert_eq!(SkylineTile::from_path(&tile.path()), Ok(tile));
    }
    assert_eq!(SkylineTile { x: -7, z: 12 }.path(), "/skyline/-7/12");
    assert_eq!(SkylineTile::from_path("/skyline/3/4?after=9"), Ok(SkylineTile { x: 3, z: 4 }));
    assert_eq!(SkylineTile::from_path("/skyline/007/-0"), Ok(SkylineTile { x: 7, z: 0 }));
    for elsewhere in ["/", "/index.html", "/skylines/1/2", "skyline/1/2", ""] {
        assert_eq!(SkylineTile::from_path(elsewhere), Err(TilePathError::Elsewhere), "{elsewhere}");
    }
    for missing in ["/skyline", "/skyline/", "/skyline/1", "/skyline/1/2/", "/skyline/1/2/3", "/skyline//1/2"] {
        assert_eq!(SkylineTile::from_path(missing), Err(TilePathError::NotFound), "{missing}");
    }
    for bad in
        ["/skyline/a/2", "/skyline/+1/2", "/skyline/1/2147483648", "/skyline/1/", "/skyline/1.0/2", "/skyline/-/2"]
    {
        assert_eq!(SkylineTile::from_path(bad), Err(TilePathError::BadTile), "{bad}");
    }
    assert_eq!(SkylineTile::from_path("/skyline/1/12345678901"), Err(TilePathError::BadTile));
    assert_eq!(SkylineTile::from_path("/skyline/-2147483648/0"), Ok(SkylineTile { x: i32::MIN, z: 0 }));
}

#[test]
fn a_tile_is_as_far_as_its_nearest_point() {
    let tile = SkylineTile { x: 1, z: 0 };
    assert_eq!(tile.distance([1500.0, 10.0]), 0.0);
    assert_eq!(tile.distance([1000.0, 10.0]), 24.0);
    assert_eq!(tile.distance([2048.0 + 30.0, -40.0]), 50.0);
}

#[test]
fn a_tiles_body_holds_silhouettes_and_detail_only() {
    let solid = [0, 128, 255, 63, 0, 255];
    let bounds = BlockBounds { min: [300, 20], size: [40, 40], height: 20 };
    let set = FacadeDelta::Set(Facade { bounds, parts: solid.repeat(6) });
    let extend = FacadeDelta::Extend(bounds.min, solid.repeat(30));
    let mut body = set.encode();
    body.extend(extend.encode());
    assert_eq!(FacadeDelta::tile(&body), Some(vec![set, extend]));
    assert_eq!(FacadeDelta::tile(&[]), Some(vec![]));
    for other in [FacadeDelta::Remove(bounds.min), FacadeDelta::Arrival(100), FacadeDelta::Detail(bounds.min, [1; 32])]
    {
        let mut with = body.clone();
        with.extend(other.encode());
        assert_eq!(FacadeDelta::tile(&with), None);
    }
    assert_eq!(FacadeDelta::tile(&body[..body.len() - 1]), None);
    // Longer than a batch is a tile, and longer than a tile is not.
    let many: Vec<u8> = (0..200).flat_map(|_| body.clone()).collect();
    assert!(many.len() > FacadeDelta::BATCH && many.len() <= SkylineTile::MAX_BYTES);
    assert_eq!(FacadeDelta::tile(&many).map(|records| records.len()), Some(400));
    let too_many: Vec<u8> = (0..300).flat_map(|_| many.clone()).take(SkylineTile::MAX_BYTES + 1).collect();
    assert_eq!(FacadeDelta::tile(&too_many), None);
}

#[test]
fn a_drawing_is_told_of_with_its_length_after_the_records_older_viewers_know() {
    let hash = *blake3::hash(b"hello").as_bytes();
    let (before, after) = (FacadeDelta::Detail([1, 2], hash), FacadeDelta::Drawing([1, 2], hash, 16384));
    assert_eq!((before.encode()[0], after.encode()[0]), (4, 5));
    let batch = [before.encode(), after.encode()].concat();
    assert!(FacadeDelta::tile(&after.encode()).is_none());
    assert_eq!(FacadeDelta::batch(&batch), Some(vec![before, after]));
}
