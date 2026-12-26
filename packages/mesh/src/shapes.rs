//! Exterior descriptions across the sandbox boundary. This local format
//! carries no indices, tessellation settings, shader programs or GPU handles.
//!
//! Each record has six bytes (shape, finish, sRGB, profile point count),
//! then little-endian signed 16-bit coordinates in 1/256 m. The origin is
//! the centre of the floor, so a side is below 256 m. In a block taller than [`TALL`] metres every
//! height and every extent upward is in 1/64 m instead ([`rise`]). Only an extrusion has a nonzero point count.
//! The renderer's most detailed templates determine the triangle charges.
//!
//! The lowest three bits of the finish say what the shape is made of: matte, metal, glass, light, a wall of windows or, of
//! a box alone, a stack of open rooms ([`ROOMS`]). The other five are the number of the
//! sheet it is painted with, from 1 to [`MAX_SHEETS`], or 0 for none.
//!
//! What of the shapes moves may come after the last of them, in one record ([`crate::motion`]).
//!
//! What the sheets are may come after that, as the author wrote it: a record of the kind [`PAINT`],
//! whose other five bytes are the number of sheets, the length of the text (three bytes, little-endian) and 0,
//! and then so many bytes of text. This rule bounds the text and looks no further: whoever paints from it, or
//! packs it for others, checks it (`extras/block/walls.ts`). A shape may name a sheet that is not there, and is then plain.

use crate::motion::{self, Motions, Solid};

/// Upper bound per building, including boxes and beams.
pub const MAX_SHAPES: usize = 4096;
/// Every instance counts even when two shapes share their geometry.
pub const MAX_TRIANGLES: u32 = 65_536;
/// Largest possible description, all records with sixteen-point profiles and as much paint as there may be.
pub const MAX_BYTES: usize = MAX_SHAPES * (6 + 34 * 2) + motion::MAX_BYTES + 6 + MAX_PAINT;
/// The finish of a box that is a stack of open rooms. Nothing else can be made of it.
pub const ROOMS: u8 = 5;
/// The most sheets a building is painted with.
pub const MAX_SHEETS: u8 = 5;
/// The most bytes of text that say what is on them. The length is even, as that of every record.
pub const MAX_PAINT: usize = 65_536;
/// The kind of the record that holds this text.
pub const PAINT: u8 = 5;

/// Up to this many metres of height a block has all its numbers in 1/256 m, which is as far as 16 bits go.
pub const TALL: u32 = 127;

/// How many 1/256 m one step of a height is in a block of this height.
pub fn rise(height: u32) -> f64 {
    if height > TALL { 4. } else { 1. }
}

/// How many outlines of extrusions may differ in one building. A page keeps each once, however many shapes have it.
pub const MAX_PROFILES: usize = 256;
/// Vertices at full detail, summed across all instances.
pub const MAX_VERTICES: u32 = 131_072;

#[derive(Debug, PartialEq)]
/// Full tessellation charges and bounds.
pub struct Stats {
    /// Sum for all instances.
    pub vertices: u32,
    /// Triangles submitted at maximum resolution.
    pub triangles: u32,
    /// Low and high XYZ measured from the block corner.
    pub reach: [f32; 6],
}

/// Why a description is not allowed, with the first shape that breaks the rule.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Refusal {
    /// The rule.
    pub why: &'static str,
    /// The shape's number in the order they were drawn, from 1, and its kind.
    pub shape: Option<(usize, &'static str)>,
    /// How far it reaches out of the box, if that is the reason.
    pub beyond: Option<Beyond>,
    /// Whether that is while it moves, and not where it was drawn.
    pub moving: bool,
}

/// How far a shape reaches out of the box.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Beyond {
    /// 0, 1 or 2 for x, y or z.
    pub axis: usize,
    /// Over the face with the highest coordinate, not the lowest.
    pub high: bool,
    /// In metres.
    pub by: f64,
}

impl From<&'static str> for Refusal {
    fn from(why: &'static str) -> Self {
        Self { why, shape: None, beyond: None, moving: false }
    }
}

impl std::fmt::Display for Refusal {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let Some((number, kind)) = self.shape else { return f.write_str(self.why) };
        write!(f, "shape {number} ({kind}) ")?;
        let Some(Beyond { axis, high, by }) = self.beyond else { return write!(f, "is not allowed: {}", self.why) };
        let (face, axis) = (if high { "high" } else { "low" }, ["x", "y", "z"][axis]);
        write!(f, "is {by:.4} m beyond the {face} face of the block's box along {axis}")?;
        if self.moving { f.write_str(" while it moves") } else { Ok(()) }
    }
}

const AXES: [usize; 3] = [0, 1, 2];

/// The kinds of shapes as the writer names them.
const KINDS: [&str; 5] = ["box", "beam", "cylinder", "ellipsoid", "extrusion"];

/// How long a beam is, and the two ways across it, each 1 long.
fn frame(a: [f64; 3], b: [f64; 3]) -> (f64, [f64; 3], [f64; 3]) {
    let [dx, dy, dz] = AXES.map(|i| b[i] - a[i]);
    let length = (dx * dx + dy * dy + dz * dz).sqrt();
    let horizontal = (dx * dx + dz * dz).sqrt();
    let (u, v) = if horizontal == 0. { (1., 0.) } else { (dz / horizontal, -dx / horizontal) };
    (length, [u, 0., v], [-v * dy / length, (v * dx - u * dz) / length, u * dy / length])
}

/// What of a description moves. It looks at the lengths of the shapes alone, so the rest of the rule has still to be held.
pub fn motions(bytes: &[u8], height: u32) -> Result<Motions, &'static str> {
    let (mut rest, mut count) = (bytes, 0);
    while let Some((header, tail)) = rest.split_first_chunk::<6>() {
        let fields = match (header[0], header[5] as usize) {
            (motion::MOTION, _) => return motion::cut(rest, height, count).map(|(all, _)| all),
            (0 | 3, _) => 6,
            (1 | 2, _) => 8,
            (4, points) => 2 + 2 * points,
            _ => break,
        };
        (rest, count) = (tail.get(2 * fields..).unwrap_or_default(), count + 1);
    }
    Ok(Motions::default())
}

/// Check the entire description before allowing a host or visitor to use
/// any of it. Returns full-detail costs and the reach from the lowest corner.
pub fn check(bytes: &[u8], size: [u32; 3]) -> Result<Stats, Refusal> {
    let [x, y, z] = size;
    if !(1..=232).contains(&x) || !(1..=500).contains(&y) || !(1..=232).contains(&z) {
        return Err("invalid block size".into());
    }
    if bytes.len() > MAX_BYTES {
        return Err("description too long".into());
    }
    let hi = [x as f64 * 128., y as f64 * 256., z as f64 * 128.];
    let lo = [-hi[0], 0., -hi[2]];
    let mut min = hi;
    let mut max = lo;
    let mut within = |axis: usize, center: f64, radius: f64| {
        min[axis] = min[axis].min(center - radius);
        max[axis] = max[axis].max(center + radius);
        let (under, over) = (lo[axis] - min[axis], max[axis] - hi[axis]);
        let by = under.max(over);
        if by <= 0. { Ok(()) } else { Err(Beyond { axis, high: over >= under, by: by / 256. }) }
    };
    let mut vertices = 0;
    let mut profiles = Vec::new();
    let mut rest = bytes;
    // What moves is held to the box on all of its way, and not where it was drawn. That is told after the shapes, which are therefore kept.
    let moves = motions(bytes, y)?;
    let mut groups = moves.groups.iter().peekable();
    let mut count = 0;
    let mut triangles = 0;
    let step = rise(y);
    while !rest.is_empty() {
        if rest[0] == motion::MOTION {
            // Only paint may come after it.
            rest = motion::cut(rest, y, count)?.1;
            if rest.first().is_some_and(|kind| *kind != PAINT) {
                return Err("motion is not after the last shape".into());
            }
            continue;
        }
        if rest[0] == PAINT {
            let (header, text) = rest.split_first_chunk::<6>().ok_or("short header")?;
            let length = u32::from_le_bytes([header[2], header[3], header[4], 0]) as usize;
            if !(1..=MAX_SHEETS).contains(&header[1])
                || header[5] != 0
                || !length.is_multiple_of(2)
                || length > MAX_PAINT
            {
                return Err("invalid paint".into());
            }
            if text.len() != length {
                return Err("paint is not the last record".into());
            }
            break;
        }
        count += 1;
        if count > MAX_SHAPES {
            return Err("too many shapes".into());
        }
        let (header, tail) = rest.split_first_chunk::<6>().ok_or("short header")?;
        if header[1] & 7 > ROOMS || (header[1] & 7 == ROOMS && header[0] != 0) {
            return Err("unknown finish".into());
        }
        if header[1] >> 3 > MAX_SHEETS {
            return Err("unknown sheet".into());
        }
        let points = header[5] as usize;
        let fields = match (header[0], points) {
            (0 | 3, 0) => 6,
            (1 | 2, 0) => 8,
            (4, 3..=16) => 2 + 2 * points,
            _ => return Err("unknown shape or invalid profile size".into()),
        };
        let (data, tail) = tail.split_at_checked(2 * fields).ok_or("short shape")?;
        rest = tail;
        let shape = Some((count, KINDS[header[0] as usize]));
        while groups.next_if(|group| group.shapes.end < count).is_some() {}
        let group = groups.peek().filter(|group| group.shapes.contains(&(count - 1)));
        let moving = group.is_some();
        let refused = |why| Refusal { why, shape, beyond: None, moving: false };
        let outside = |why| move |beyond| Refusal { why, shape, beyond: Some(beyond), moving };
        // Where it was drawn it may be anywhere, if it moves.
        let mut fits =
            |axis: usize, center: f64, radius: f64| if moving { Ok(()) } else { within(axis, center, radius) };
        let up = |i: usize| if header[0] == 4 { i < 2 } else { i == 1 || i == 4 };
        let get = |i: usize| i16::from_le_bytes([data[i * 2], data[i * 2 + 1]]) as f64 * if up(i) { step } else { 1. };
        let (v, t) = match header[0] {
            // Box side lengths or ellipsoid radii.
            kind @ (0 | 3) => {
                for axis in AXES {
                    let r = get(3 + axis) * if kind == 0 { 0.5 } else { 1. };
                    if r <= 0. {
                        return Err(refused("every side or radius must be above zero"));
                    }
                    fits(axis, get(axis), r).map_err(outside("box or ellipsoid outside block"))?;
                }
                if kind == 0 { (24, 12) } else { (187, 288) }
            }
            // Endpoints and either a rectangular cross-section or two radii.
            kind @ (1 | 2) => {
                let (from, to) = ([get(0), get(1), get(2)], [get(3), get(4), get(5)]);
                let (length, across, depth) = frame(from, to);
                let (a, b) = (get(6), get(7));
                if length == 0. || a < 0. || b < 0. || a + b == 0. || (kind == 1 && a * b == 0.) {
                    return Err(refused("degenerate beam or cylinder"));
                }
                for i in AXES {
                    let (r0, r1) = if kind == 1 {
                        let half = (across[i].abs() * a + depth[i].abs() * b) * 0.5;
                        (half, half)
                    } else {
                        let scale = (1. - ((to[i] - from[i]) / length).powi(2)).max(0.).sqrt();
                        (a * scale, b * scale)
                    };
                    fits(i, get(i), r0)
                        .and_then(|()| fits(i, get(i + 3), r1))
                        .map_err(outside("beam or cylinder outside block"))?;
                }
                match kind {
                    1 => (24, 12),
                    _ if a * b == 0. => (67, 32),
                    _ => (100, 64),
                }
            }
            _ => {
                // Floor and roof heights, then the XZ perimeter. Every other
                // vertex must be strictly on the same side of every edge.
                // Testing only consecutive turns would accept a star polygon.
                if get(0) >= get(1) {
                    return Err(refused("its top must be above its bottom"));
                }
                fits(1, get(0), 0.).and_then(|()| fits(1, get(1), 0.)).map_err(outside("extrusion outside block"))?;
                if !profiles.contains(&&data[4..]) {
                    profiles.push(&data[4..]);
                }
                let point = |k: usize| (get(2 + 2 * k), get(3 + 2 * k));
                let mut side = 0.;
                for i in 0..points {
                    let j = (i + 1) % points;
                    let (x, z) = point(i);
                    let (u, v) = point(j);
                    fits(0, x, 0.).and_then(|()| fits(2, z, 0.)).map_err(outside("extrusion outside block"))?;
                    for k in 0..points {
                        if k == i || k == j {
                            continue;
                        }
                        let (p, q) = point(k);
                        let cross = (u - x) * (q - z) - (v - z) * (p - x);
                        if cross == 0. || side * cross < 0. {
                            return Err(refused("profile must be strictly convex"));
                        }
                        side = cross;
                    }
                }
                let n = 4 * points as u32 - 4;
                (3 * n, n)
            }
        };
        if let Some(group) = group {
            let place = |i: usize| [get(i), get(i + 1), get(i + 2)];
            let solid = match header[0] {
                0 => Solid::Box(place(0), AXES.map(|i| AXES.map(|j| if i == j { get(3 + i) / 2. } else { 0. }))),
                3 => Solid::Ball(place(0), place(3)),
                kind @ (1 | 2) => {
                    let (a, b) = (place(0), place(3));
                    let (long, x, z) = frame(a, b);
                    if kind == 2 {
                        Solid::Drum([a, b], [get(6), get(7)], [x, z])
                    } else {
                        let sides =
                            [x.map(|n| n * get(6) / 2.), AXES.map(|i| (b[i] - a[i]) / 2.), z.map(|n| n * get(7) / 2.)];
                        debug_assert!(long > 0.);
                        Solid::Box(AXES.map(|i| (a[i] + b[i]) / 2.), sides)
                    }
                }
                _ => Solid::Corners(
                    (0..points).flat_map(|k| [0, 1].map(|end| [get(2 + 2 * k), get(end), get(3 + 2 * k)])).collect(),
                ),
            };
            moves.motions[group.motion]
                .reach(&solid, group.around, |axis, low, high| within(axis, (low + high) / 2., (high - low) / 2.))
                .map_err(outside("moves outside block"))?;
        }
        if profiles.len() > MAX_PROFILES {
            return Err("too many profiles".into());
        }
        vertices += v;
        triangles += t;
        if vertices > MAX_VERTICES {
            return Err("too many vertices".into());
        }
        if triangles > MAX_TRIANGLES {
            return Err("too many triangles".into());
        }
    }
    let mut reach = [0.; 6];
    if count > 0 {
        for i in AXES {
            reach[i] = ((min[i] - lo[i]) / 256.) as f32;
            reach[i + 3] = ((max[i] - lo[i]) / 256.) as f32;
        }
    }
    Ok(Stats { vertices, triangles, reach })
}
