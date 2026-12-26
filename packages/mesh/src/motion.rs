//! What of an exterior moves, and how: a few poses for each motion, which goes through them over and over by the
//! clock of the world. Nothing runs and nothing is sent while it moves.
//!
//! One record may come after the last shape and before the paint. Its six bytes are the kind [`MOTION`], the number of
//! motions, the length of what follows (three bytes, little-endian, even) and 0. Then come
//!
//! - THE MOTIONS, each with four bytes: what of a pose it has and how it gets from one to the next ([`MOVE`] to [`JUMPS`]), the
//!   number of poses, and how many times it goes round in an hour (16 bits). Then so many signed 16-bit numbers for each
//!   thing a pose has, one after the other: how far it is moved along x, y and z, in the units of the shapes; how it is
//!   turned, as a quaternion in 1/32767; how large it is along x, y and z, in 1/4096; and how bright, in 1/4096. A motion that
//!   [`JUMPS`] has one pose more, in which it ends before it begins again. Every other one comes back to its first.
//! - HOW MANY GROUPS there are (16 bits), and for each seven numbers of 16 bits: which motion it has, how much later it is than that, in
//!   1/65536 of its way round, how many shapes stand still between the group before and this one, how many shapes it has,
//!   and the place around which it turns and grows, in the units of the shapes.
//!
//! WHERE SOMETHING IS at any time is worked out here alone ([`Motion::poses`]): as so many poses that what draws it goes through
//! in a straight line. The rule holds the way through the same poses to the block's box, so nothing is ever seen outside of it.

use crate::shapes::rise;

/// The kind of the record that says what moves.
pub const MOTION: u8 = 6;
/// The most motions of a building, and the most groups of shapes that have one.
pub const MAX_MOTIONS: usize = 32;
/// See [`MAX_MOTIONS`].
pub const MAX_GROUPS: usize = 256;
/// The most shapes of a building that move, all groups together: they cost more to draw than those that stand still.
pub const MAX_MOVING: usize = 512;
/// How often anything may flash in a second. More of it can give people a seizure, who only came by.
pub const MAX_FLASHES: usize = 3;
/// A flash is a rise in how much light there is by at least this share of the most there is of it.
const FLASH: f64 = 0.1;
/// The fewest and the most poses an author gives a motion.
pub const KEYS: std::ops::RangeInclusive<usize> = 2..=64;
/// How often a motion goes round in an hour: once in ten minutes at least, and twice in a second at most.
pub const LOOPS: std::ops::RangeInclusive<u16> = 6..=7200;
/// The most poses between which it is drawn in a straight line.
pub const POSES: usize = 128;
/// The numbers of a pose: moved by x, y and z, how bright, the quaternion, how large along x, y and z, and 0.
pub const WIDE: usize = 12;
/// The most bytes such a record can have.
pub const MAX_BYTES: usize = 6 + MAX_MOTIONS * (4 + 65 * 11 * 2) + 2 + MAX_GROUPS * 14;

/// A pose says where it is.
pub const MOVE: u8 = 1;
/// How it is turned.
pub const TURN: u8 = 2;
/// How large it is.
pub const SCALE: u8 = 4;
/// How bright it is.
pub const GLOW: u8 = 8;
/// It goes from pose to pose in a straight line, and not in a curve through all of them.
pub const STRAIGHT: u8 = 16;
/// It stays in each pose until the next, and is there at once.
pub const STEPS: u8 = 32;
/// It ends elsewhere than it begins, and is back at once.
pub const JUMPS: u8 = 64;

/// One motion as it is drawn.
#[derive(Debug, PartialEq)]
pub struct Motion {
    /// How many times it goes round in an hour.
    pub loops: u16,
    /// Whether it stays in each pose until the next.
    pub steps: bool,
    /// One more than it has parts, the last being where it ends. Lengths are in 1/256 m.
    pub poses: Vec<[f64; WIDE]>,
}

/// Shapes that follow each other and move as one.
#[derive(Debug, PartialEq)]
pub struct Group {
    /// The number of their motion, from 0.
    pub motion: usize,
    /// How much later than it they are, in its ways round.
    pub delay: f64,
    /// The number of the first of them, from 0, and of the first after them.
    pub shapes: std::ops::Range<usize>,
    /// What they turn and grow around, in 1/256 m.
    pub around: [f64; 3],
}

/// What a building has of both.
#[derive(Debug, Default, PartialEq)]
pub struct Motions {
    /// Each may be that of many groups.
    pub motions: Vec<Motion>,
    /// In the order of the shapes.
    pub groups: Vec<Group>,
}

/// Goes through 16-bit numbers.
struct Numbers<'a>(&'a [u8]);
impl Numbers<'_> {
    fn next(&mut self) -> Result<[u8; 2], &'static str> {
        let (first, rest) = self.0.split_first_chunk::<2>().ok_or("short motion")?;
        self.0 = rest;
        Ok(*first)
    }
    fn signed(&mut self) -> Result<f64, &'static str> {
        self.next().map(|two| i16::from_le_bytes(two) as f64)
    }
    fn whole(&mut self) -> Result<usize, &'static str> {
        self.next().map(|two| u16::from_le_bytes(two) as usize)
    }
}

/// The things of a pose that go by themselves: where it is, how bright, how it is turned, and how large.
const THINGS: [std::ops::Range<usize>; 4] = [0..3, 3..4, 4..8, 8..11];

/// How fast each number goes at the second of three poses that follow each other. It never goes beyond a pose in which it comes
/// to rest: where it is hardly any way to one of the two beside it, it is slow, and where it is none it stands still.
fn speed([before, at, after]: [&[f64; WIDE]; 3]) -> [f64; WIDE] {
    let mut goes = [0.; WIDE];
    for thing in THINGS {
        let long = |a: &[f64; WIDE], b: &[f64; WIDE]| thing.clone().map(|c| (b[c] - a[c]).powi(2)).sum::<f64>().sqrt();
        let (least, both) = (long(before, at).min(long(at, after)), long(before, after) / 2.);
        let by = if both > 0. { (3. * least / both).min(1.) / 2. } else { 0. };
        thing.for_each(|c| goes[c] = (after[c] - before[c]) * by);
    }
    goes
}

/// Cuts the record off the beginning of `bytes`: what is in it, and what comes after it. `shapes` is how many shapes there are before it.
pub fn cut(bytes: &[u8], height: u32, shapes: usize) -> Result<(Motions, &[u8]), &'static str> {
    let (header, rest) = bytes.split_first_chunk::<6>().ok_or("short header")?;
    let length = u32::from_le_bytes([header[2], header[3], header[4], 0]) as usize;
    let many = header[1] as usize;
    if header[0] != MOTION || !(1..=MAX_MOTIONS).contains(&many) || header[5] != 0 || !length.is_multiple_of(2) {
        return Err("invalid motion");
    }
    let (body, after) = rest.split_at_checked(length).ok_or("short motion")?;
    let mut numbers = Numbers(body);
    let units = [1., rise(height), 1.];
    let mut all = Motions::default();
    for _ in 0..many {
        let [has, keys] = numbers.next()?;
        let loops = numbers.whole()? as u16;
        if has & 15 == 0
            || has & 128 != 0
            || has & (STRAIGHT | STEPS) == STRAIGHT | STEPS
            || !KEYS.contains(&(keys as usize))
            || !LOOPS.contains(&loops)
        {
            return Err("invalid motion");
        }
        let given = keys as usize + usize::from(has & JUMPS != 0);
        // How it is without a motion: where it was drawn, as large and as bright.
        let mut poses = vec![[0., 0., 0., 1., 0., 0., 0., 1., 1., 1., 1., 0.]; given];
        for (part, places, unit) in [
            (MOVE, &[0, 1, 2][..], 1.),
            (TURN, &[4, 5, 6, 7][..], 1. / 32767.),
            (SCALE, &[8, 9, 10][..], 1. / 4096.),
            (GLOW, &[3][..], 1. / 4096.),
        ] {
            if has & part == 0 {
                continue;
            }
            for &place in places {
                for pose in &mut poses {
                    pose[place] = numbers.signed()? * unit * if part == MOVE { units[place] } else { 1. };
                }
            }
        }
        for pose in &poses {
            let long = pose[4..8].iter().map(|n| n * n).sum::<f64>();
            if !(0.98..1.02).contains(&long) {
                return Err("a turn of a motion is none");
            }
            if pose[8..11].iter().any(|n| *n < 0.) || !(0. ..=1.).contains(&pose[3]) {
                return Err("a motion must not be smaller than nothing, nor brighter than what was drawn");
            }
        }
        let motion = Motion { loops, steps: has & STEPS != 0, poses: fine(&poses, has) };
        if motion.flashes() * loops as usize > MAX_FLASHES * 3600 {
            return Err("a motion flashes more than 3 times a second");
        }
        all.motions.push(motion);
    }
    let groups = numbers.whole()?;
    if !(1..=MAX_GROUPS).contains(&groups) {
        return Err("too many moving groups, or none");
    }
    let mut last = 0;
    for _ in 0..groups {
        let (motion, delay, gap, count) = (numbers.whole()?, numbers.whole()?, numbers.whole()?, numbers.whole()?);
        let around = [numbers.signed()?, numbers.signed()? * units[1], numbers.signed()?];
        let first = last + gap;
        last = first + count;
        if motion >= many || count == 0 || last > shapes {
            return Err("a moving group has no such motion or shapes");
        }
        all.groups.push(Group { motion, delay: delay as f64 / 65536., shapes: first..last, around });
    }
    if all.groups.iter().map(|group| group.shapes.len()).sum::<usize>() > MAX_MOVING {
        return Err("more than 512 shapes move");
    }
    if !numbers.0.is_empty() { Err("invalid motion") } else { Ok((all, after)) }
}

/// The poses between which it is drawn in a straight line, out of those that were given.
fn fine(given: &[[f64; WIDE]], has: u8) -> Vec<[f64; WIDE]> {
    let jumps = has & JUMPS != 0;
    let keys = given.len() - usize::from(jumps);
    let each = if has & (STRAIGHT | STEPS) == 0 { POSES / keys } else { 1 };
    // Those before the first and after the last are those of the way round before and after, if it comes back to where it
    // began. If it does not, it goes on there as it did.
    let key = |k: isize| {
        let last = keys as isize;
        let on = |from: usize, to: usize| std::array::from_fn(|c| 2. * given[from][c] - given[to][c]);
        match k {
            _ if !jumps => given[k.rem_euclid(last) as usize],
            _ if k < 0 => on(0, 1),
            _ if k > last => on(keys, keys - 1),
            _ => given[k as usize],
        }
    };
    (0..=keys * each)
        .map(|i| {
            let (k, u) = ((i / each) as isize, (i % each) as f64 / each as f64);
            let mut four = [key(k - 1), key(k), key(k + 1), key(k + 2)];
            // The same turn has two quaternions. Those are taken that are on the same side.
            for n in [0, 2, 3] {
                let near = if n == 3 { four[2] } else { four[1] };
                if (4..8).map(|c| four[n][c] * near[c]).sum::<f64>() < 0. {
                    (4..8).for_each(|c| four[n][c] = -four[n][c]);
                }
            }
            let [before, from, to, after] = &four;
            let (leaves, comes) = (speed([before, from, to]), speed([from, to, after]));
            let mut pose: [f64; WIDE] = std::array::from_fn(|c| {
                let way = to[c] - from[c];
                from[c]
                    + u * (leaves[c]
                        + u * (3. * way - 2. * leaves[c] - comes[c] + u * (leaves[c] + comes[c] - 2. * way)))
            });
            let long = (4..8).map(|c| pose[c] * pose[c]).sum::<f64>().sqrt().max(1e-9);
            (4..8).for_each(|c| pose[c] /= long);
            // A curve through more than one number can swing a little beyond what it goes through.
            (8..11).for_each(|c| pose[c] = pose[c].max(0.));
            pose[3] = pose[3].clamp(0., 1.);
            pose
        })
        .collect()
}

/// What of a shape decides how far it reaches, before it moves.
pub enum Solid {
    /// The middle, and the three ways from there to its sides.
    Box([f64; 3], [[f64; 3]; 3]),
    /// The two ends, their radii, and two ways across that are 1 long.
    Drum([[f64; 3]; 2], [f64; 2], [[f64; 3]; 2]),
    /// The middle and the radii.
    Ball([f64; 3], [f64; 3]),
    /// The corners.
    Corners(Vec<[f64; 3]>),
}

const AXES: [usize; 3] = [0, 1, 2];
fn times(turn: &[[f64; 3]; 3], v: [f64; 3]) -> [f64; 3] {
    AXES.map(|i| AXES.iter().map(|&j| turn[i][j] * v[j]).sum())
}

impl Solid {
    /// The farthest that any of it is from a place.
    fn far(&self, from: [f64; 3]) -> f64 {
        let to = |p: [f64; 3]| AXES.iter().map(|&i| (p[i] - from[i]).powi(2)).sum::<f64>().sqrt();
        let long = |v: &[f64; 3]| v.iter().map(|n| n * n).sum::<f64>().sqrt();
        match self {
            Self::Box(middle, half) => to(*middle) + AXES.iter().map(|&j| long(&half[j]).powi(2)).sum::<f64>().sqrt(),
            Self::Drum(ends, radii, _) => (to(ends[0]) + radii[0]).max(to(ends[1]) + radii[1]),
            Self::Ball(middle, radii) => to(*middle) + radii.iter().copied().fold(0., f64::max),
            Self::Corners(all) => all.iter().map(|p| to(*p)).fold(0., f64::max),
        }
    }
}

impl Motion {
    /// How many times it flashes on its way round: how often there comes to be clearly more light of it than there was. What is
    /// drawn as nothing is dark too, so it counts how bright it is and how large, as one sees it from its largest side.
    pub fn flashes(&self) -> usize {
        let light = |pose: &[f64; WIDE]| {
            let [x, y, z] = [pose[8], pose[9], pose[10]];
            pose[3] * (x * y).max(y * z).max(x * z)
        };
        let most = self.poses.iter().map(light).fold(0., f64::max);
        let (mut low, mut high, mut rises, mut flashes) = (f64::MAX, 0_f64, false, 0);
        // Twice round, for it may be on its way up as it begins. The first time only says how it comes to its beginning.
        for round in 0..2 {
            for now in self.poses.iter().map(light) {
                if rises {
                    high = high.max(now);
                    if now < high - FLASH * most {
                        (rises, low) = (false, now);
                    }
                } else {
                    low = low.min(now);
                    if now > low + FLASH * most {
                        (rises, high) = (true, now);
                        flashes += round;
                    }
                }
            }
        }
        flashes
    }

    /// Tells `each` how far along each axis the solid reaches at any time: the lowest and the highest place on it.
    pub fn reach<E>(
        &self,
        solid: &Solid,
        around: [f64; 3],
        mut each: impl FnMut(usize, f64, f64) -> Result<(), E>,
    ) -> Result<(), E> {
        let far = solid.far(around);
        // Between two poses what turns goes on an arc, over the straight way by no more than this.
        let over = |a: &[f64; WIDE], b: &[f64; WIDE]| {
            if self.steps {
                return 0.;
            }
            let half = (4..8).map(|c| a[c] * b[c]).sum::<f64>().abs().min(1.);
            let large = (8..11).map(|c| a[c].max(b[c])).fold(0., f64::max);
            let grows = (8..11).map(|c| (a[c] - b[c]).abs()).fold(0., f64::max);
            far * (large * (1. - half) + grows * 2. * (1. - half * half).sqrt())
        };
        for (n, pose) in self.poses.iter().enumerate() {
            let near = [n.checked_sub(1), Some(n + 1)].into_iter().flatten().filter_map(|k| self.poses.get(k));
            let more = near.map(|other| over(pose, other)).fold(0., f64::max);
            let [x, y, z, w] = [pose[4], pose[5], pose[6], pose[7]];
            let turn = [
                [1. - 2. * (y * y + z * z), 2. * (x * y - z * w), 2. * (x * z + y * w)],
                [2. * (x * y + z * w), 1. - 2. * (x * x + z * z), 2. * (y * z - x * w)],
                [2. * (x * z - y * w), 2. * (y * z + x * w), 1. - 2. * (x * x + y * y)],
            ];
            let turn = AXES.map(|i| AXES.map(|j| turn[i][j] * pose[8 + j]));
            let place = |p: [f64; 3]| {
                let to = times(&turn, AXES.map(|i| p[i] - around[i]));
                AXES.map(|i| around[i] + pose[i] + to[i])
            };
            let mut round = |middle: [f64; 3], wide: [f64; 3]| {
                AXES.iter().try_for_each(|&i| each(i, middle[i] - wide[i] - more, middle[i] + wide[i] + more))
            };
            match solid {
                Solid::Box(middle, half) => {
                    let sides = half.map(|side| times(&turn, side));
                    round(place(*middle), AXES.map(|i| sides.iter().map(|side| side[i].abs()).sum()))?;
                }
                Solid::Drum(ends, radii, across) => {
                    let across = across.map(|way| times(&turn, way));
                    for end in [0, 1] {
                        round(place(ends[end]), AXES.map(|i| radii[end] * across[0][i].hypot(across[1][i])))?;
                    }
                }
                Solid::Ball(middle, radii) => round(
                    place(*middle),
                    AXES.map(|i| AXES.iter().map(|&j| (turn[i][j] * radii[j]).powi(2)).sum::<f64>().sqrt()),
                )?,
                Solid::Corners(all) => all.iter().try_for_each(|p| round(place(*p), [0.; 3]))?,
            }
        }
        Ok(())
    }
}
