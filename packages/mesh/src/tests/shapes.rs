use crate::shapes::MAX_SHAPES;

fn check(bytes: &[u8], size: [u32; 3]) -> Result<u32, &'static str> {
    crate::shapes::check(bytes, size).map(|data| data.triangles).map_err(|refusal| refusal.why)
}

const SIZE: [u32; 3] = [20, 40, 20];
fn shape(kind: u8, data: &[i16]) -> Vec<u8> {
    let points = if kind == 4 { (data.len() - 2) / 2 } else { 0 };
    let mut bytes = vec![kind, 2, 255, 100, 0, points as u8];
    bytes.extend(data.iter().flat_map(|v| (v * 256).to_le_bytes()));
    bytes
}

#[test]
fn charge_geometry_and_check_the_complete_solid() {
    let cube = shape(0, &[0, 20, 0, 20, 40, 20]);
    assert_eq!(check(&cube, SIZE), Ok(12));
    assert_eq!(check(&shape(1, &[-8, 2, 0, 8, 18, 0, 2, 2]), SIZE), Ok(12));
    assert_eq!(check(&shape(2, &[0, 0, 0, 0, 30, 0, 10, 0]), SIZE), Ok(32));
    assert_eq!(check(&shape(2, &[0, 0, 0, 0, 30, 0, 10, 5]), SIZE), Ok(64));
    assert_eq!(check(&shape(3, &[0, 20, 0, 10, 20, 10]), SIZE), Ok(288));
    for bad in [
        shape(0, &[0, 20, 0, 20, 41, 20]),
        shape(1, &[0, 0, 0, 5, 5, 0, 2, 2]),
        shape(2, &[0, 0, 0, 10, 20, 0, 1, 1]),
        shape(2, &[0, 1, 0, 0, 1, 0, 1, 1]),
        shape(3, &[1, 20, 0, 10, 20, 10]),
    ] {
        assert!(check(&bad, SIZE).is_err());
    }
}

#[test]
fn reject_crossings_degeneracies_and_out_of_box_extrusions() {
    for good in [shape(4, &[0, 8, -4, 2, 0, -4, 4, 2]), shape(4, &[0, 8, 4, 2, 0, -4, -4, 2])] {
        assert_eq!(check(&good, SIZE), Ok(8));
    }
    for bad in [
        shape(4, &[0, 2, 0, 0, 1, 1]),
        shape(4, &[0, 2, 0, 0, 1, 1, 2, 2]),
        shape(4, &[0, 2, 0, 5, 3, -4, -5, 1, 5, 1, -3, -4]),
        shape(4, &[0, 2, 0, 0, 2, 0, 0, 11]),
        shape(4, &[0, 2, 0, 0, 2, 0, 2, 0, 1, 1]),
    ] {
        assert!(check(&bad, SIZE).is_err());
    }
}

#[test]
fn enforce_each_budget_and_reject_truncation() {
    let mut cube = shape(0, &[0, 20, 0, 10, 30, 10]);
    assert_eq!(check(&cube.repeat(MAX_SHAPES), SIZE), Ok(49_152));
    assert_eq!(check(&cube.repeat(MAX_SHAPES + 1), SIZE), Err("too many shapes"));
    assert_eq!(check(&shape(3, &[0, 10, 0, 1, 1, 1]).repeat(228), SIZE), Err("too many triangles"));
    for i in 1..cube.len() {
        assert!(check(&cube[..i], SIZE).is_err());
    }
    for at in [0, 1, 5] {
        let old = cube[at];
        cube[at] = 255;
        assert!(check(&cube, SIZE).is_err());
        cube[at] = old;
    }
}

#[test]
fn heights_of_a_tall_block_are_in_64ths_of_a_metre() {
    let slab = |bottom: i16, tall: i16| {
        let mut bytes = vec![0, 0, 9, 9, 9, 0];
        bytes.extend([0, bottom + tall / 2, 0, 2560, tall, 2560].into_iter().flat_map(i16::to_le_bytes));
        bytes
    };
    // The same numbers are a fourth as high in a block that is not above the line.
    let place = |bytes: &[u8], height| crate::shapes::check(bytes, [50, height, 50]).map(|stats| stats.reach[4]);
    assert_eq!(place(&slab(0, 127 * 256), 127), Ok(127.));
    assert!(place(&slab(0, 127 * 256), 500).is_err(), "it is 508 m tall there");
    assert_eq!(place(&slab(0, 500 * 64), 500), Ok(500.));
    let post = |top: i16| {
        let mut bytes = vec![4, 0, 9, 9, 9, 3];
        bytes.extend([0, top, 0, 0, 256, 0, 0, 256].into_iter().flat_map(i16::to_le_bytes));
        bytes
    };
    assert_eq!(place(&post(300 * 64), 300), Ok(300.));
    assert!(place(&post(301 * 64), 300).is_err());
    let mast = shape(2, &[0, 0, 0, 0, 100, 0, 1, 1]);
    assert_eq!(place(&mast, 400), Ok(400.));
}

#[test]
fn paint_is_the_last_record_and_bounded_and_a_shape_names_one_of_five_sheets() {
    let mut cube = shape(0, &[0, 20, 0, 10, 30, 10]);
    let paint = |sheets: u8, text: &[u8]| {
        let [a, b, c, _] = (text.len() as u32).to_le_bytes();
        [&[5, sheets, a, b, c, 0][..], text].concat()
    };
    cube[1] = 4 | 5 << 3;
    assert_eq!(check(&cube, SIZE), Ok(12), "it is plain without a sheet");
    assert_eq!(check(&[&cube[..], &paint(5, b"[  ]")].concat(), SIZE), Ok(12));
    assert_eq!(check(&[&cube[..], &paint(1, &vec![b' '; crate::shapes::MAX_PAINT])].concat(), SIZE), Ok(12));
    for bad in [paint(0, b"[]"), paint(6, b"[]"), paint(1, b"[ ]"), paint(1, &vec![b' '; crate::shapes::MAX_PAINT + 2])]
    {
        assert_eq!(check(&[&cube[..], &bad].concat(), SIZE), Err("invalid paint"));
    }
    for bad in [[&paint(1, b"[]")[..], &cube].concat(), [&paint(1, b"[]")[..], &paint(1, b"[]")].concat()] {
        assert_eq!(check(&bad, SIZE), Err("paint is not the last record"));
    }
    for (finish, why) in [(6, "unknown finish"), (6 << 3, "unknown sheet")] {
        cube[1] = finish;
        assert_eq!(check(&cube, SIZE), Err(why));
    }
}

#[test]
fn only_a_box_is_made_of_rooms() {
    let mut solids =
        [shape(0, &[0, 20, 0, 20, 40, 20]), shape(1, &[-8, 2, 0, 8, 18, 0, 2, 2]), shape(3, &[0, 20, 0, 10, 20, 10])];
    for solid in &mut solids {
        solid[1] = crate::shapes::ROOMS;
    }
    assert_eq!(check(&solids[0], SIZE), Ok(12));
    for other in &solids[1..] {
        assert_eq!(check(other, SIZE), Err("unknown finish"));
    }
}

#[test]
fn tapers_and_repeated_profiles_are_free_but_distinct_profiles_are_bounded() {
    let mut tapers = Vec::new();
    for i in 1i16..=300 {
        let mut record = shape(2, &[0, 1, 0, 0, 20, 0, 2, 1]);
        record[20..22].copy_from_slice(&i.to_le_bytes());
        tapers.extend(record);
    }
    assert!(check(&tapers, SIZE).is_ok());
    let profile = |i: i16| {
        let mut record = shape(4, &[0, 1, 0, 0, 2, 0, 2, 2, 0, 2]);
        record[14..16].copy_from_slice(&(i + 256).to_le_bytes());
        record
    };
    let mut bytes: Vec<u8> = (0..crate::shapes::MAX_PROFILES as i16).flat_map(profile).collect();
    assert!(check(&bytes.repeat(2), SIZE).is_ok());
    bytes.extend(profile(crate::shapes::MAX_PROFILES as i16));
    assert_eq!(check(&bytes, SIZE), Err("too many profiles"));
}

#[test]
fn reach_is_measured_from_the_corner_and_reported_costs_are_untrusted() {
    let bytes = shape(0, &[0, 1, 0, 2, 2, 4]);
    assert_eq!(crate::place::place(24, 12, &bytes, SIZE).unwrap().reach, [9., 0., 8., 11., 2., 12.]);
    assert!(crate::place::place(24, 0, &bytes, SIZE).is_err());
    assert!(crate::place::place(0, 12, &bytes, SIZE).is_err());
}

#[test]
fn a_refusal_names_the_first_shape_that_breaks_the_rule_and_how_far_it_reaches() {
    let said = |shapes: &[Vec<u8>]| crate::shapes::check(&shapes.concat(), SIZE).unwrap_err().to_string();
    let good = shape(0, &[0, 20, 0, 20, 40, 20]);
    let beyond = |what: &str, face: &str, axis: &str| {
        format!("shape {what} m beyond the {face} face of the block's box along {axis}")
    };
    let too_high = shape(0, &[0, 6, 0, 1, 72, 1]);
    assert_eq!(said(&[good.clone(), too_high.clone()]), beyond("2 (box) is 30.0000", "low", "y"));
    assert_eq!(said(&[shape(3, &[0, 20, 8, 1, 1, 3]), too_high]), beyond("1 (ellipsoid) is 1.0000", "high", "z"));
    assert_eq!(said(&[shape(2, &[-9, 1, 0, -9, 5, 0, 2, 2])]), beyond("1 (cylinder) is 1.0000", "low", "x"));
    assert_eq!(said(&[shape(4, &[0, 42, 0, 0, 1, 1, 0, 1])]), beyond("1 (extrusion) is 2.0000", "high", "y"));
    assert_eq!(
        said(&[good, shape(4, &[2, 2, 0, 0, 1, 1, 0, 1])]),
        "shape 2 (extrusion) is not allowed: its top must be above its bottom"
    );
}
