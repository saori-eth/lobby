use crate::motion::{self, GLOW, JUMPS, MOTION, MOVE, SCALE, STEPS, STRAIGHT, TURN};
use crate::shapes;

/// A block 20 m wide and deep and 40 m high.
const SIZE: [u32; 3] = [20, 40, 20];

fn cube(x: i16, y: i16, z: i16, side: i16) -> Vec<u8> {
    let mut bytes = vec![0, 0, 9, 9, 9, 0];
    bytes.extend([x, y, z, side, side, side].iter().flat_map(|n| (n * 256).to_le_bytes()));
    bytes
}

/// The record of one motion with these poses, column by column, and of its groups.
fn record(has: u8, keys: u8, loops: u16, columns: &[i16], groups: &[[i16; 7]]) -> Vec<u8> {
    let mut body = vec![has, keys];
    body.extend(loops.to_le_bytes());
    body.extend(columns.iter().flat_map(|n| n.to_le_bytes()));
    body.extend((groups.len() as u16).to_le_bytes());
    body.extend(groups.iter().flatten().flat_map(|n| n.to_le_bytes()));
    let mut bytes = vec![MOTION, 1, body.len() as u8, (body.len() >> 8) as u8, 0, 0];
    bytes.extend(body);
    bytes
}

fn check(parts: &[Vec<u8>]) -> Result<[f32; 6], String> {
    shapes::check(&parts.concat(), SIZE).map(|stats| stats.reach).map_err(|refusal| refusal.to_string())
}

const M: i16 = 256;
const WHOLE: [i16; 7] = [0, 0, 0, 1, 0, 0, 0];

#[test]
fn nothing_flashes_more_than_three_times_a_second_and_no_more_than_512_shapes_move() {
    let glows = |has: u8, loops: u16, lights: &[i16]| {
        check(&[cube(0, 20, 0, 2), record(GLOW | has, lights.len() as u8, loops, lights, &[WHOLE])])
    };
    let (on, off) = (4096, 0);
    let refused = Err("a motion flashes more than 3 times a second");
    let text = |found: Result<[f32; 6], String>| found.map(|_| ());
    // Once in half a second, and three times in a second.
    assert!(glows(STEPS, 7200, &[on, off]).is_ok());
    assert!(glows(STEPS, 3600, &[on, off, on, off, on, off]).is_ok());
    for (has, loops, lights) in [
        (STEPS, 3600, &[on, off, on, off, on, off, on, off][..]),
        (STRAIGHT, 7200, &[on, off, on, off]),
        (0, 7200, &[off, on, off, on]),
        // From the last pose it goes on to the first.
        (STEPS, 7200, &[off, on, off, on, on]),
        // It need not go out for that, and how bright it was drawn does not count.
        (STEPS, 7200, &[on, on / 2, on, on / 2]),
        (STEPS, 7200, &[400, 0, 400, 0]),
    ] {
        assert_eq!(text(glows(has, loops, lights)), refused.map_err(String::from), "{lights:?}");
    }
    // What only shimmers does not flash, however fast.
    assert!(glows(STEPS, 7200, &[on, on - 300, on, on - 300, on, on - 300]).is_ok());
    // What comes and goes by its size is as dark in between, but not what grows flat on the ground.
    let sized = |low: i16| [on, low, on, low, on, on, on, on, on, low, on, low];
    let grows = |low: i16| check(&[cube(0, 20, 0, 2), record(SCALE | STEPS, 4, 7200, &sized(low), &[WHOLE])]);
    assert_eq!(text(grows(0)), refused.map_err(String::from));
    let flat = [on, on, on, on, on, 0, on, 0, on, on, on, on];
    assert!(check(&[cube(0, 20, 0, 2), record(SCALE | STEPS, 4, 7200, &flat, &[WHOLE])]).is_ok());

    let many = |count: i16| {
        let mut all = vec![cube(0, 20, 0, 1); 600];
        all.push(record(
            MOVE | STRAIGHT,
            2,
            60,
            &[0, M, 0, 0, 0, 0],
            &[[0, 0, 0, 500, 0, 0, 0], [0, 0, 0, count, 0, 0, 0]],
        ));
        check(&all)
    };
    assert!(many(12).is_ok());
    assert!(many(13).unwrap_err().ends_with("more than 512 shapes move"));
}

/// A quarter turn around z for each of four poses.
fn quarters() -> Vec<i16> {
    let half = (0..4).map(|k| (k as f64 * std::f64::consts::FRAC_PI_4).sin_cos()).collect::<Vec<_>>();
    let one = |n: f64| (n * 32767.).round() as i16;
    [vec![0; 8], half.iter().map(|(sin, _)| one(*sin)).collect(), half.iter().map(|(_, cos)| one(*cos)).collect()]
        .concat()
}

#[test]
fn a_motion_is_held_to_the_box_on_all_of_its_way() {
    // From the middle 7 m to one side and back, 2 m wide.
    let goes = |by: i16| record(MOVE | STRAIGHT, 2, 60, &[0, by * M, 0, 0, 0, 0], &[WHOLE]);
    let reach = check(&[cube(0, 20, 0, 2), goes(7)]).unwrap();
    assert_eq!(reach, [9., 19., 9., 18., 21., 11.]);
    assert_eq!(
        check(&[cube(0, 20, 0, 2), goes(10)]).unwrap_err(),
        "shape 1 (box) is 1.0000 m beyond the high face of the block's box along x while it moves"
    );
    // Where it was drawn does not count, only where it ever is.
    let from_outside = record(MOVE | STRAIGHT, 2, 60, &[-15 * M, -16 * M, 0, 0, 0, 0], &[WHOLE]);
    assert!(check(&[cube(15, 20, 0, 2), from_outside.clone()]).is_ok());
    assert!(check(&[cube(15, 20, 0, 2)]).is_err());
    // What stands still beside it is held to it as ever.
    assert!(check(&[cube(15, 20, 0, 2), cube(15, 20, 0, 2), from_outside]).is_err());
}

#[test]
fn what_turns_goes_on_an_arc_between_its_poses() {
    // A bar from the middle to 9.9 m on the right turns around the middle: on its way up it reaches as far.
    let mut bar = vec![1, 0, 9, 9, 9, 0];
    bar.extend([0, 20 * 256, 0, 2432, 20 * 256, 0, 51, 51].iter().flat_map(|n: &i16| n.to_le_bytes()));
    let around = [0, 0, 0, 1, 0, 20 * M, 0];
    let reach = check(&[bar.clone(), record(TURN, 4, 60, &quarters(), &[around])]).unwrap();
    for (axis, middle) in [(0, 10.), (1, 20.)] {
        assert!((reach[axis] - (middle - 9.5)).abs() < 0.03, "{reach:?}");
        assert!((reach[axis + 3] - (middle + 9.5)).abs() < 0.03, "{reach:?}");
    }
    // Two poses a quarter turn apart, neither of which is outside, with an arc between them that is.
    let half = |degrees: f64| (degrees.to_radians() / 2.).sin_cos();
    let [(a, b), (c, d)] =
        [half(45.), half(-45.)].map(|(s, k)| ((s * 32767.).round() as i16, (k * 32767.).round() as i16));
    let mut long = bar.clone();
    long[12..14].copy_from_slice(&(12 * 256_i16).to_le_bytes());
    let swing = |has| record(has, 2, 60, &[0, 0, 0, 0, a, c, b, d], &[around]);
    assert!(check(&[long.clone(), swing(TURN | STEPS)]).is_ok());
    assert!(check(&[long, swing(TURN | STRAIGHT)]).unwrap_err().contains("along x while it moves"));
}

#[test]
fn every_solid_reaches_as_far_as_its_corners_do() {
    let mut seed = 7u32;
    let mut random = || {
        seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
        seed as f64 / 2f64.powi(32) * 2. - 1.
    };
    for round in 0..200 {
        let mut four: [f64; 4] = std::array::from_fn(|_| random());
        let long = four.iter().map(|n| n * n).sum::<f64>().sqrt();
        four = four.map(|n| n / long);
        let (large, around) = ([1.3, 0.6, 0.9], [random(), random(), random()].map(|n| n * 300.));
        let pose = [40., -20., 9., 1., four[0], four[1], four[2], four[3], large[0], large[1], large[2], 0.];
        let motion = motion::Motion { loops: 60, steps: true, poses: vec![pose; 2] };
        let (middle, radii) = ([random() * 200., random() * 200., random() * 200.], [90., 40., 130.]);
        let [x, y, z, w] = four;
        let place = |p: [f64; 3]| {
            let v: [f64; 3] = std::array::from_fn(|i| (p[i] - around[i]) * large[i]);
            let c = [y * v[2] - z * v[1] + w * v[0], z * v[0] - x * v[2] + w * v[1], x * v[1] - y * v[0] + w * v[2]];
            let t = [y * c[2] - z * c[1], z * c[0] - x * c[2], x * c[1] - y * c[0]];
            std::array::from_fn::<f64, 3, _>(|i| v[i] + 2. * t[i] + around[i] + pose[i])
        };
        let (mut low, mut high) = ([f64::MAX; 3], [f64::MIN; 3]);
        let ball = motion::Solid::Ball(middle, radii);
        motion
            .reach(&ball, around, |i, a, b| {
                (low[i], high[i]) = (low[i].min(a), high[i].max(b));
                Ok::<_, ()>(())
            })
            .unwrap();
        let (mut least, mut most) = ([f64::MAX; 3], [f64::MIN; 3]);
        for i in 0..120 {
            for k in 0..60 {
                let (a, b) = (i as f64 * std::f64::consts::TAU / 120., k as f64 * std::f64::consts::PI / 59.);
                let on = [b.sin() * a.cos(), b.cos(), b.sin() * a.sin()];
                let at = place(std::array::from_fn(|i| middle[i] + on[i] * radii[i]));
                for i in 0..3 {
                    (least[i], most[i]) = (least[i].min(at[i]), most[i].max(at[i]));
                }
            }
        }
        for i in 0..3 {
            assert!(low[i] <= least[i] + 1e-6 && high[i] >= most[i] - 1e-6, "{round}: {low:?} {least:?}");
            assert!(least[i] - low[i] < 0.5 && high[i] - most[i] < 0.5, "{round}: {high:?} {most:?}");
        }
    }
}

#[test]
fn a_curve_goes_through_its_poses_and_comes_back() {
    let circle: Vec<i16> = [0., 1.]
        .iter()
        .flat_map(|quarter| {
            (0..16).map(move |k| {
                ((k as f64 / 16. + quarter / 4.) * std::f64::consts::TAU).cos().mul_add(2000., 0.).round() as i16
            })
        })
        .chain([0; 16])
        .collect();
    let bytes = record(MOVE, 16, 90, &circle, &[[0, -32768, 0, 1, 0, 0, 0]]);
    let (all, rest) = motion::cut(&bytes, 40, 1).unwrap();
    assert!(rest.is_empty());
    let motion = &all.motions[0];
    assert_eq!((motion.loops, motion.steps, motion.poses.len()), (90, false, 129));
    assert_eq!((all.groups[0].delay, all.groups[0].shapes.clone()), (0.5, 0..1));
    assert_eq!(motion.poses[0], motion.poses[128]);
    // Sixteen poses are enough for a circle that nobody can tell from a round one.
    for pose in &motion.poses {
        assert!((pose[0].hypot(pose[1]) - 2000.).abs() < 3., "{pose:?}");
    }
    // What comes to rest does not go beyond, however fast it came.
    let up = [0, 0, 0, 900, 1000, 1000, 1000, 100];
    let bytes = record(MOVE, 8, 90, &[[0; 8], up, [0; 8]].concat(), &[WHOLE]);
    let poses = &motion::cut(&bytes, 40, 1).unwrap().0.motions[0].poses;
    assert!(poses.iter().all(|pose| (0. ..=1000.).contains(&pose[1])));
    assert!(poses[..32].iter().all(|pose| pose[1] == 0.) && poses[64..=96].iter().all(|pose| pose[1] == 1000.));
    // One that ends elsewhere has a pose more, and does not swing back to its first.
    let bytes = record(MOVE | JUMPS, 2, 90, &[0, 512, 1024, 0, 0, 0, 0, 0, 0], &[WHOLE]);
    let poses = &motion::cut(&bytes, 40, 1).unwrap().0.motions[0].poses;
    assert_eq!((poses.len(), poses[128][0]), (129, 1024.));
    assert!(poses.windows(2).all(|two| two[0][0] < two[1][0]));
    // In a tall block all that goes up is in 1/64 m.
    let bytes = record(MOVE | STEPS, 2, 90, &[0, 0, 0, 64, 0, 0], &[[0, 0, 0, 1, 0, 64, 0]]);
    let tall = motion::cut(&bytes, 200, 1).unwrap().0;
    assert_eq!((tall.motions[0].poses[1][1], tall.groups[0].around[1]), (256., 256.));
}

#[test]
fn whatever_is_wrong_with_a_record_is_refused() {
    let shape = cube(0, 20, 0, 2);
    let columns = [0, 256, 0, 0, 0, 0];
    let good = record(MOVE, 2, 60, &columns, &[WHOLE]);
    assert!(check(&[shape.clone(), good.clone()]).is_ok());
    // Paint may come after it, and shapes may not.
    let paint = vec![5, 1, 2, 0, 0, 0, b'[', b']'];
    assert!(check(&[shape.clone(), good.clone(), paint.clone()]).is_ok());
    for bad in [
        vec![shape.clone(), good.clone(), shape.clone()],
        vec![shape.clone(), good.clone(), good.clone()],
        vec![shape.clone(), paint, good.clone()],
        vec![good.clone()],
        // Nothing moves, both ways of going at once, a way there is not, too few poses and too many, and too slow and too fast.
        vec![shape.clone(), record(0, 2, 60, &[], &[WHOLE])],
        vec![shape.clone(), record(MOVE | STRAIGHT | STEPS, 2, 60, &columns, &[WHOLE])],
        vec![shape.clone(), record(MOVE | 128, 2, 60, &columns, &[WHOLE])],
        vec![shape.clone(), record(MOVE, 1, 60, &[0, 0, 0], &[WHOLE])],
        vec![shape.clone(), record(MOVE, 65, 60, &[0; 195], &[WHOLE])],
        vec![shape.clone(), record(MOVE, 2, 5, &columns, &[WHOLE])],
        vec![shape.clone(), record(MOVE, 2, 7201, &columns, &[WHOLE])],
        // No turn, smaller than nothing, and brighter than what was drawn.
        vec![shape.clone(), record(TURN, 2, 60, &[0; 8], &[WHOLE])],
        vec![shape.clone(), record(SCALE, 2, 60, &[4096, -1, 4096, 4096, 4096, 4096], &[WHOLE])],
        vec![shape.clone(), record(GLOW, 2, 60, &[4096, 4097], &[WHOLE])],
        // Groups without shapes, beyond the last one, of no motion, and none at all.
        vec![shape.clone(), record(MOVE, 2, 60, &columns, &[[0, 0, 0, 0, 0, 0, 0]])],
        vec![shape.clone(), record(MOVE, 2, 60, &columns, &[[0, 0, 1, 1, 0, 0, 0]])],
        vec![shape.clone(), record(MOVE, 2, 60, &columns, &[WHOLE, WHOLE])],
        vec![shape.clone(), record(MOVE, 2, 60, &columns, &[[1, 0, 0, 1, 0, 0, 0]])],
        vec![shape.clone(), record(MOVE, 2, 60, &columns, &[])],
    ] {
        assert!(check(&bad).is_err(), "{:?}", bad.last());
    }
    // Any one byte changed or cut off is refused or read, and nothing else.
    let whole = [shape, good].concat();
    for at in 0..whole.len() {
        let _ = shapes::check(&whole[..at], SIZE);
        for value in [0, 1, 6, 127, 128, 255] {
            let mut other = whole.clone();
            other[at] = value;
            let _ = shapes::check(&other, SIZE);
        }
    }
}
