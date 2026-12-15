//! The check, which also places. See [`place`].

use std::fmt;

use crate::{KINDS, Limits, NORMAL_BYTES, PAINT_BYTES, POSITION_BYTES, RawMesh, TRIANGLE_BYTES, VERTEX_BYTES, Vec3};

/// A mesh that passed [`place`], in its block's corner frame, in the shape the crate's docs give.
///
/// It can only be made by [`place`], so whoever holds one may rely on it: its buffer has the
/// exact length for its counts, every index names a vertex, every kind is one of [`KINDS`] and
/// no vertex is further outside the block's box than the slack it was checked with.
#[derive(Clone, PartialEq, Debug)]
pub struct Placed {
    vertices: u32,
    triangles: u32,
    bytes: Vec<u8>,
    reach: [Vec3; 2],
}

impl Placed {
    /// How many vertices the mesh has.
    pub fn vertices(&self) -> u32 {
        self.vertices
    }

    /// How many triangles the mesh has.
    pub fn triangles(&self) -> u32 {
        self.triangles
    }

    /// The buffer: [`mesh_len`](crate::mesh_len) bytes.
    pub fn bytes(&self) -> &[u8] {
        &self.bytes
    }

    /// The buffer, given away.
    pub fn into_bytes(self) -> Vec<u8> {
        self.bytes
    }

    /// The lowest and the highest corner of the upright box around the mesh's vertices, in the
    /// corner frame: how much of its block's box the mesh takes up. A mesh of no vertices reaches
    /// nowhere, and both corners are the frame's origin.
    pub fn reach(&self) -> [Vec3; 2] {
        self.reach
    }
}

/// Why [`place`] refuses a mesh. Vertices and triangles are named by their place in the mesh,
/// counted from 0, and the first rule broken, in the order of the variants, is the one reported.
/// Every position and box in a refusal is in the program's frame, the one the mesh was drawn
/// in, so that its author can find it.
#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Refusal {
    /// The mesh claims more vertices than [`Limits::mesh_vertices`].
    TooManyVertices {
        /// The count claimed.
        vertices: u32,
        /// The cap.
        limit: u32,
    },
    /// The mesh claims more triangles than [`Limits::mesh_triangles`].
    TooManyTriangles {
        /// The count claimed.
        triangles: u32,
        /// The cap.
        limit: u32,
    },
    /// The buffer is not exactly as long as its counts say.
    Length {
        /// The buffer's length.
        len: u64,
        /// What [`mesh_len`](crate::mesh_len) gives for the counts.
        expected: u64,
    },
    /// A vertex's position is not three finite numbers.
    NotFinite {
        /// The first such vertex.
        vertex: u32,
        /// Its position as the program drew it.
        built: Vec3,
    },
    /// A vertex's kind of surface is not one content may use ([`KINDS`]).
    Kind {
        /// The first such vertex.
        vertex: u32,
        /// The byte it carries.
        kind: u8,
    },
    /// A triangle names a vertex the mesh does not have.
    Index {
        /// The first such triangle.
        triangle: u32,
        /// The index it carries.
        index: u16,
        /// How many vertices the mesh has.
        vertices: u32,
    },
    /// Vertices lie outside the block's box by more than the slack.
    Outside {
        /// The vertex that is furthest out. Of two that are as far out, the earlier.
        vertex: u32,
        /// Its position as the program drew it.
        built: Vec3,
        /// The axis along which it is furthest out: 0 for x, 1 for y, 2 for z.
        axis: u8,
        /// How far it is beyond the box's face along that axis, in metres. Negative: it is
        /// beyond the low face. Positive: it is beyond the high one.
        by: f32,
        /// How many vertices are outside.
        count: u32,
        /// The box around all the mesh's vertices as the program drew them, lowest and highest
        /// corner.
        reach: [Vec3; 2],
        /// The block's box in the program's frame, lowest and highest corner.
        bounds: [Vec3; 2],
    },
}

impl Refusal {
    /// A short fixed name for the rule that was broken, for a report or a panel to key on:
    /// `mesh-vertices`, `mesh-triangles`, `mesh-length`, `mesh-not-finite`, `mesh-kind`,
    /// `mesh-index` or `mesh-outside`.
    pub fn code(&self) -> &'static str {
        match self {
            Self::TooManyVertices { .. } => "mesh-vertices",
            Self::TooManyTriangles { .. } => "mesh-triangles",
            Self::Length { .. } => "mesh-length",
            Self::NotFinite { .. } => "mesh-not-finite",
            Self::Kind { .. } => "mesh-kind",
            Self::Index { .. } => "mesh-index",
            Self::Outside { .. } => "mesh-outside",
        }
    }
}

impl fmt::Display for Refusal {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match *self {
            Self::TooManyVertices { vertices, limit } => {
                write!(f, "the mesh has {vertices} vertices, over the limit of {limit}")
            }
            Self::TooManyTriangles { triangles, limit } => {
                write!(f, "the mesh has {triangles} triangles, over the limit of {limit}")
            }
            Self::Length { len, expected } => {
                write!(f, "the mesh's buffer is {len} bytes, and its counts take exactly {expected}")
            }
            Self::NotFinite { vertex, built } => {
                write!(f, "vertex {vertex}, drawn at {}, is not at a finite place", Point(built))
            }
            Self::Kind { vertex, kind } => {
                write!(f, "vertex {vertex} has the kind {kind}, and a surface is 0 (matte) or 1 (glow)")
            }
            Self::Index { triangle, index, vertices } => {
                write!(f, "triangle {triangle} names vertex {index}, and the mesh has {vertices}")
            }
            Self::Outside { vertex, built, axis, by, count, reach, bounds } => {
                let (face, along) = (if by < 0.0 { "low" } else { "high" }, ["x", "y", "z"][usize::from(axis % 3)]);
                write!(
                    f,
                    "vertex {vertex}, drawn at {}, is {:.4} m beyond the {face} face of the block's box along {along}: \
                     the box runs from {} to {} and the mesh from {} to {}, with {count} of its vertices outside",
                    Point(built),
                    by.abs(),
                    Point(bounds[0]),
                    Point(bounds[1]),
                    Point(reach[0]),
                    Point(reach[1]),
                )
            }
        }
    }
}

impl std::error::Error for Refusal {}

/// Checks the mesh a program handed over as its block's outside and moves it from the program's
/// frame into the corner frame (see *Frames* in the crate's docs), in one pass, so that what is
/// drawn is exactly what was checked.
///
/// `size` is the block's box, as a valid manifest declares it: its sides along x, y and z in
/// whole metres. A mesh passes when
///
/// 1. its counts are within [`Limits::mesh_vertices`] and [`Limits::mesh_triangles`];
/// 2. its buffer is exactly [`mesh_len`](crate::mesh_len) bytes for those counts;
/// 3. every vertex's position is finite;
/// 4. every vertex's kind is one of [`KINDS`];
/// 5. every index names a vertex of the mesh;
/// 6. every vertex, once placed, is inside the block's box or no more than
///    [`Limits::box_slack_m`] outside it.
///
/// A vertex is placed by adding half of `size[0]` to its x and half of `size[2]` to its z. A
/// normal is brought to length 127, and a normal of no length is made to face up. Paints and
/// indices are copied.
///
/// It never panics, whatever the bytes, the counts and the size are, and it reads nothing it has
/// not checked the length of.
///
/// The arithmetic is `f64` addition, multiplication, division and square root, and rounding to
/// `f32`, all of which IEEE 754 fixes to the last bit, and no function of the C library. So the
/// native build and the `wasm32` build give the same verdict and the same bytes.
pub fn place(mesh: RawMesh<'_>, size: [u16; 3], limits: &Limits) -> Result<Placed, Refusal> {
    let RawMesh { vertices, triangles, bytes } = mesh;
    if vertices > limits.mesh_vertices {
        return Err(Refusal::TooManyVertices { vertices, limit: limits.mesh_vertices });
    }
    if triangles > limits.mesh_triangles {
        return Err(Refusal::TooManyTriangles { triangles, limit: limits.mesh_triangles });
    }
    // In `u64`, since the counts are only known to fit a `u32` and `usize` is that small in wasm32.
    let expected = VERTEX_BYTES as u64 * u64::from(vertices) + TRIANGLE_BYTES as u64 * u64::from(triangles);
    if bytes.len() as u64 != expected {
        return Err(Refusal::Length { len: bytes.len() as u64, expected });
    }
    // The buffer holds them, so both counts fit a `usize` from here on.
    let count = vertices as usize;
    let (positions, rest) = bytes.split_at(POSITION_BYTES * count);
    let (normals, rest) = rest.split_at(NORMAL_BYTES * count);
    let (paints, indices) = rest.split_at(PAINT_BYTES * count);

    // What takes a point of the program's frame into the corner frame, and the box in that frame,
    // whose lowest corner is the origin. Half of a `u16` is exact.
    let shift = [f64::from(size[0]) / 2.0, 0.0, f64::from(size[2]) / 2.0];
    let high = size.map(f64::from);
    let slack = f64::from(limits.box_slack_m);
    let mut out = Vec::with_capacity(bytes.len());
    // The box around the vertices, as placed and as drawn.
    let mut reach = [[f32::INFINITY; 3], [f32::NEG_INFINITY; 3]];
    let mut drawn = reach;
    // The vertex that is furthest outside the box, with the axis and how far, and how many are.
    let mut worst: Option<(u32, Vec3, u8, f64)> = None;
    let mut outside = 0u32;

    for (vertex, position) in (0u32..).zip(positions.as_chunks::<POSITION_BYTES>().0) {
        let float =
            |at: usize| f32::from_le_bytes([position[at], position[at + 1], position[at + 2], position[at + 3]]);
        let built = [float(0), float(4), float(8)];
        if !built.iter().all(|value| value.is_finite()) {
            return Err(Refusal::NotFinite { vertex, built });
        }
        // Rounded to what is drawn, and checked as rounded. A finite `f32` moved by half a block
        // is finite still.
        let at = [0, 1, 2].map(|axis| (f64::from(built[axis]) + shift[axis]) as f32);
        let mut furthest: Option<(u8, f64)> = None;
        for axis in 0..3 {
            reach[0][axis] = reach[0][axis].min(at[axis]);
            reach[1][axis] = reach[1][axis].max(at[axis]);
            drawn[0][axis] = drawn[0][axis].min(built[axis]);
            drawn[1][axis] = drawn[1][axis].max(built[axis]);
            let value = f64::from(at[axis]);
            let by = if value < -slack {
                value
            } else if value > high[axis] + slack {
                value - high[axis]
            } else {
                continue;
            };
            if furthest.is_none_or(|(_, most)| by.abs() > most.abs()) {
                furthest = Some((axis as u8, by));
            }
        }
        if let Some((axis, by)) = furthest {
            outside += 1;
            if worst.is_none_or(|(.., most)| by.abs() > most.abs()) {
                worst = Some((vertex, built, axis, by));
            }
        }
        out.extend(at.iter().flat_map(|value| value.to_le_bytes()));
    }

    let mut bad_kind = None;
    for (vertex, normal) in (0u32..).zip(normals.as_chunks::<NORMAL_BYTES>().0) {
        let kind = normal[3];
        if bad_kind.is_none() && !KINDS.contains(&kind) {
            bad_kind = Some(Refusal::Kind { vertex, kind });
        }
        let unit = unit_normal([normal[0] as i8, normal[1] as i8, normal[2] as i8]);
        out.extend(unit.map(|part| part as u8));
        out.push(kind);
    }
    if let Some(refusal) = bad_kind {
        return Err(refusal);
    }

    for (place, index) in (0u32..).zip(indices.as_chunks::<2>().0) {
        let index = u16::from_le_bytes(*index);
        if u32::from(index) >= vertices {
            return Err(Refusal::Index { triangle: place / 3, index, vertices });
        }
    }
    if let Some((vertex, built, axis, by)) = worst {
        let bounds =
            [[-shift[0], 0.0, -shift[2]], [shift[0], high[1], shift[2]]].map(|corner| corner.map(|v| v as f32));
        return Err(Refusal::Outside { vertex, built, axis, by: by as f32, count: outside, reach: drawn, bounds });
    }

    out.extend_from_slice(paints);
    out.extend_from_slice(indices);
    if count == 0 {
        reach = [[0.0; 3]; 2];
    }
    Ok(Placed { vertices, triangles, bytes: out, reach })
}

/// A normal at length [`NORMAL_LENGTH`]. A normal of no length faces up.
fn unit_normal(normal: [i8; 3]) -> [i8; 3] {
    let normal = normal.map(f64::from);
    let length = normal.iter().map(|part| part * part).sum::<f64>().sqrt();
    if length > 0.0 {
        normal.map(|part| {
            let scaled = part / length * NORMAL_LENGTH;
            // To the nearest whole number, halves away from zero: the cast drops the fraction.
            (if scaled < 0.0 { scaled - 0.5 } else { scaled + 0.5 }) as i8
        })
    } else {
        [0, NORMAL_LENGTH as i8, 0]
    }
}

/// The length a normal's three bytes have together: the largest an `i8` holds, which the GPU
/// reads as 1.
const NORMAL_LENGTH: f64 = 127.0;

/// A point as a refusal prints it: to a tenth of a millimetre, a fifth of the smallest slack.
struct Point(Vec3);

impl fmt::Display for Point {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let [x, y, z] = self.0;
        write!(f, "[{x:.4}, {y:.4}, {z:.4}]")
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testing::{Dice, indices, mesh, positions, raw, slab, vertex};
    use crate::{KIND_GLOW, MAX_MESH_TRIANGLES, MAX_MESH_VERTICES, mesh_len};

    const HOST: Limits = Limits::host();
    const VISITOR: Limits = Limits::visitor();

    #[test]
    fn a_mesh_that_fills_its_blocks_box_passes_and_is_moved_into_the_corner_frame() {
        let size = [2, 3, 4];
        let (vertices, triangles) = slab([2.0, 3.0, 4.0]);
        let bytes = mesh(&vertices, &triangles);
        let placed = place(raw(8, 12, &bytes), size, &HOST).expect("it fills its box and no more");

        assert_eq!((placed.vertices(), placed.triangles()), (8, 12));
        assert_eq!(placed.bytes().len(), mesh_len(8, 12));
        let moved: Vec<Vec3> = vertices.iter().map(|v| [v.0[0] + 1.0, v.0[1], v.0[2] + 2.0]).collect();
        assert_eq!(positions(8, placed.bytes()), moved);
        // Normals, kinds, paints and indices are what the program wrote.
        assert_eq!(placed.bytes()[12 * 8..], bytes[12 * 8..]);
        assert_eq!(placed.reach(), [[0.0, 0.0, 0.0], [2.0, 3.0, 4.0]]);
    }

    #[test]
    fn a_box_with_odd_sides_has_its_origin_half_a_metre_off_the_grid() {
        // The largest home: 19 by 22 by 24 m. The middle of its floor is 9.5 m from the corner.
        let (vertices, triangles) = slab([19.0, 22.0, 24.0]);
        let placed = place(raw(8, 12, &mesh(&vertices, &triangles)), [19, 22, 24], &HOST).expect("it fills its box");
        assert_eq!(placed.reach(), [[0.0, 0.0, 0.0], [19.0, 22.0, 24.0]]);
        let bytes = mesh(&[vertex([0.0, 0.0, 0.0])], &[]);
        assert_eq!(positions(1, place(raw(1, 0, &bytes), [19, 22, 24], &HOST).unwrap().bytes()), [[9.5, 0.0, 12.0]]);
        // And the largest block there is.
        let (vertices, triangles) = slab([60.0, 64.0, 60.0]);
        let placed = place(raw(8, 12, &mesh(&vertices, &triangles)), [60, 64, 60], &HOST).expect("it fills its box");
        assert_eq!(placed.reach(), [[0.0, 0.0, 0.0], [60.0, 64.0, 60.0]]);
    }

    #[test]
    fn a_mesh_of_nothing_passes_and_reaches_nowhere() {
        let placed = place(raw(0, 0, &[]), [2, 3, 4], &HOST).expect("nothing breaks no rule");
        assert_eq!((placed.vertices(), placed.triangles(), placed.bytes()), (0, 0, &[][..]));
        assert_eq!(placed.reach(), [[0.0; 3]; 2]);
    }

    #[test]
    fn counts_over_the_caps_are_refused_whatever_the_buffer_holds() {
        let size = [2, 2, 2];
        for vertices in [MAX_MESH_VERTICES + 1, u32::MAX] {
            let refusal = place(RawMesh { vertices, triangles: u32::MAX, bytes: &[] }, size, &HOST).unwrap_err();
            assert_eq!(refusal, Refusal::TooManyVertices { vertices, limit: 65_535 });
            assert_eq!(refusal.code(), "mesh-vertices");
            assert_eq!(refusal.to_string(), format!("the mesh has {vertices} vertices, over the limit of 65535"));
        }
        for triangles in [MAX_MESH_TRIANGLES + 1, u32::MAX] {
            let refusal = place(RawMesh { vertices: 3, triangles, bytes: &[] }, size, &HOST).unwrap_err();
            assert_eq!(refusal, Refusal::TooManyTriangles { triangles, limit: 131_070 });
            assert_eq!(refusal.code(), "mesh-triangles");
        }
        // The caps are the ones the limits name.
        let small = Limits { mesh_vertices: 7, mesh_triangles: 11, ..HOST };
        let (vertices, triangles) = slab([2.0, 2.0, 2.0]);
        let bytes = mesh(&vertices, &triangles);
        assert_eq!(place(raw(8, 12, &bytes), size, &small), Err(Refusal::TooManyVertices { vertices: 8, limit: 7 }));
        let small = Limits { mesh_vertices: 8, ..small };
        assert_eq!(
            place(raw(8, 12, &bytes), size, &small),
            Err(Refusal::TooManyTriangles { triangles: 12, limit: 11 })
        );
        assert!(place(raw(8, 12, &bytes), size, &Limits { mesh_triangles: 12, ..small }).is_ok());
    }

    #[test]
    fn a_mesh_at_both_caps_passes() {
        let vertices = vec![vertex([0.5, 1.0, -0.5]); MAX_MESH_VERTICES as usize];
        let triangles = vec![[0, 65_534, 1]; MAX_MESH_TRIANGLES as usize];
        let bytes = mesh(&vertices, &triangles);
        assert_eq!(bytes.len(), crate::MAX_MESH_LEN);
        let placed = place(raw(vertices.len(), triangles.len(), &bytes), [2, 2, 2], &HOST).expect("it is at the caps");
        assert_eq!(placed.bytes().len(), crate::MAX_MESH_LEN);
    }

    #[test]
    fn a_buffer_that_is_not_exactly_as_long_as_its_counts_say_is_refused() {
        let size = [2, 2, 2];
        let (vertices, triangles) = slab([2.0, 2.0, 2.0]);
        let mut bytes = mesh(&vertices, &triangles);
        assert_eq!(bytes.len(), 232);
        assert_eq!(place(raw(8, 12, &bytes[..231]), size, &HOST), Err(Refusal::Length { len: 231, expected: 232 }));
        assert_eq!(place(raw(8, 11, &bytes), size, &HOST), Err(Refusal::Length { len: 232, expected: 226 }));
        assert_eq!(place(raw(9, 12, &bytes), size, &HOST), Err(Refusal::Length { len: 232, expected: 252 }));
        assert_eq!(place(raw(8, 12, &[]), size, &HOST), Err(Refusal::Length { len: 0, expected: 232 }));
        bytes.push(0);
        let refusal = place(raw(8, 12, &bytes), size, &HOST).unwrap_err();
        assert_eq!(refusal, Refusal::Length { len: 233, expected: 232 });
        assert_eq!(refusal.code(), "mesh-length");
        assert_eq!(refusal.to_string(), "the mesh's buffer is 233 bytes, and its counts take exactly 232");
    }

    #[test]
    fn a_vertex_that_is_not_at_a_finite_place_is_refused() {
        for (axis, value) in [(0, f32::NAN), (1, f32::INFINITY), (2, f32::NEG_INFINITY)] {
            let mut built = [0.0, 1.0, 0.0];
            built[axis] = value;
            let bytes = mesh(&[vertex([0.0; 3]), vertex(built)], &[]);
            match place(raw(2, 0, &bytes), [2, 2, 2], &VISITOR) {
                Err(Refusal::NotFinite { vertex: 1, built: named }) => {
                    assert_eq!(named[axis].to_bits(), value.to_bits())
                }
                other => panic!("{other:?}"),
            }
        }
        let bytes = mesh(&[vertex([0.0, f32::INFINITY, 0.0])], &[]);
        let refusal = place(raw(1, 0, &bytes), [2, 2, 2], &VISITOR).unwrap_err();
        assert_eq!(refusal.code(), "mesh-not-finite");
        assert_eq!(refusal.to_string(), "vertex 0, drawn at [0.0000, inf, 0.0000], is not at a finite place");
        // The largest number there is stays finite when it is placed, and is far outside.
        let bytes = mesh(&[vertex([f32::MAX, 1.0, f32::MIN])], &[]);
        assert_eq!(place(raw(1, 0, &bytes), [60, 64, 60], &VISITOR).unwrap_err().code(), "mesh-outside");
    }

    #[test]
    fn a_kind_of_surface_content_may_not_use_is_refused() {
        let glow = (([0.0, 1.0, 0.0]), [0, 127, 0], KIND_GLOW, [1, 2, 3, 4]);
        assert!(place(raw(2, 0, &mesh(&[vertex([0.0; 3]), glow], &[])), [2, 2, 2], &HOST).is_ok());
        // 2 is the look of a person.
        for kind in [2, 3, 255] {
            let bytes = mesh(&[vertex([0.0; 3]), (glow.0, glow.1, kind, glow.3), (glow.0, glow.1, 9, glow.3)], &[]);
            let refusal = place(raw(3, 0, &bytes), [2, 2, 2], &HOST).unwrap_err();
            assert_eq!(refusal, Refusal::Kind { vertex: 1, kind });
            assert_eq!(refusal.code(), "mesh-kind");
            assert_eq!(
                refusal.to_string(),
                format!("vertex 1 has the kind {kind}, and a surface is 0 (matte) or 1 (glow)")
            );
        }
    }

    #[test]
    fn a_triangle_that_names_a_vertex_the_mesh_does_not_have_is_refused() {
        let size = [2, 2, 2];
        let corners = [vertex([0.0, 0.0, 0.0]), vertex([1.0, 0.0, 0.0]), vertex([0.0, 1.0, 0.0])];
        assert!(place(raw(3, 2, &mesh(&corners, &[[0, 1, 2], [2, 1, 0]])), size, &HOST).is_ok());
        let refusal = place(raw(3, 2, &mesh(&corners, &[[0, 1, 2], [2, 3, 0]])), size, &HOST).unwrap_err();
        assert_eq!(refusal, Refusal::Index { triangle: 1, index: 3, vertices: 3 });
        assert_eq!(refusal.code(), "mesh-index");
        assert_eq!(refusal.to_string(), "triangle 1 names vertex 3, and the mesh has 3");
        let refusal = place(raw(3, 1, &mesh(&corners, &[[0, 1, u16::MAX]])), size, &HOST).unwrap_err();
        assert_eq!(refusal, Refusal::Index { triangle: 0, index: u16::MAX, vertices: 3 });
        // A mesh of no vertices has no triangles either.
        assert_eq!(
            place(raw(0, 1, &mesh(&[], &[[0, 0, 0]])), size, &HOST),
            Err(Refusal::Index { triangle: 0, index: 0, vertices: 0 })
        );
    }

    #[test]
    fn a_vertex_outside_the_blocks_box_is_refused_with_which_it_is_where_and_by_how_much() {
        // Vertex 1 is a little over the top, vertex 3 further out to the low side along z.
        let built = [[0.0, 0.0, 0.0], [0.0, 3.25, 0.0], [1.0, 3.0, 2.0], [0.5, 1.0, -2.5], [-1.0, 0.0, -2.0]];
        let bytes = mesh(&built.map(vertex), &[[0, 1, 2]]);
        let refusal = place(raw(5, 1, &bytes), [2, 3, 4], &HOST).unwrap_err();
        assert_eq!(
            refusal,
            Refusal::Outside {
                vertex: 3,
                built: [0.5, 1.0, -2.5],
                axis: 2,
                by: -0.5,
                count: 2,
                reach: [[-1.0, 0.0, -2.5], [1.0, 3.25, 2.0]],
                bounds: [[-1.0, 0.0, -2.0], [1.0, 3.0, 2.0]],
            }
        );
        assert_eq!(refusal.code(), "mesh-outside");
        assert_eq!(
            refusal.to_string(),
            "vertex 3, drawn at [0.5000, 1.0000, -2.5000], is 0.5000 m beyond the low face of the block's box along \
             z: the box runs from [-1.0000, 0.0000, -2.0000] to [1.0000, 3.0000, 2.0000] and the mesh from \
             [-1.0000, 0.0000, -2.5000] to [1.0000, 3.2500, 2.0000], with 2 of its vertices outside"
        );
        // Every face of the box is a limit.
        for (axis, value, by) in
            [(0, -1.5, -0.5), (0, 1.5, 0.5), (1, -0.5, -0.5), (1, 3.5, 0.5), (2, -2.5, -0.5), (2, 2.5, 0.5)]
        {
            let mut built = [0.0, 1.0, 0.0];
            built[axis] = value;
            match place(raw(1, 0, &mesh(&[vertex(built)], &[])), [2, 3, 4], &HOST) {
                Err(Refusal::Outside { vertex: 0, axis: named, by: far, count: 1, .. }) => {
                    assert_eq!((usize::from(named), far), (axis, by));
                }
                other => panic!("{other:?}"),
            }
        }
        // The box is the block's own: what fits one does not fit a smaller.
        let (vertices, triangles) = slab([4.0, 3.0, 4.0]);
        let bytes = mesh(&vertices, &triangles);
        assert!(place(raw(8, 12, &bytes), [4, 3, 4], &HOST).is_ok());
        assert!(matches!(
            place(raw(8, 12, &bytes), [3, 3, 4], &HOST),
            Err(Refusal::Outside { axis: 0, by: -0.5, count: 8, .. })
        ));
        assert!(matches!(
            place(raw(8, 12, &bytes), [4, 2, 4], &HOST),
            Err(Refusal::Outside { axis: 1, by: 1.0, count: 4, .. })
        ));
    }

    #[test]
    fn a_vertex_may_be_outside_by_the_slack_and_a_visitor_allows_more_than_the_host() {
        let verdict =
            |x: f32, limits: &Limits| place(raw(1, 0, &mesh(&[vertex([x, 1.0, 0.0])], &[])), [2, 2, 2], limits);
        // 0.4 mm out: float rounding, to both.
        assert!(verdict(1.0004, &HOST).is_ok() && verdict(1.0004, &VISITOR).is_ok());
        assert!(verdict(-1.0004, &HOST).is_ok() && verdict(-1.0004, &VISITOR).is_ok());
        // 0.8 mm out: the host is the stricter, so what it passes a visitor passes.
        assert!(
            matches!(verdict(1.0008, &HOST), Err(Refusal::Outside { axis: 0, by, .. }) if (by - 0.0008).abs() < 1e-6)
        );
        assert!(verdict(1.0008, &VISITOR).is_ok());
        // 1.2 mm out: too far for both.
        assert!(verdict(1.0012, &HOST).is_err() && verdict(1.0012, &VISITOR).is_err());
        assert!(verdict(-1.0012, &HOST).is_err() && verdict(-1.0012, &VISITOR).is_err());
        // A centimetre out is refused by name, with how far.
        let refusal = verdict(1.01, &VISITOR).unwrap_err();
        assert!(refusal.to_string().starts_with(
            "vertex 0, drawn at [1.0100, 1.0000, 0.0000], is 0.0100 m beyond the high face of the block's box along x"
        ));
        // With no slack the face itself is still inside.
        let none = Limits { box_slack_m: 0.0, ..HOST };
        assert!(verdict(1.0, &none).is_ok() && verdict(-1.0, &none).is_ok());
        assert!(verdict(1.000001, &none).is_err() && verdict(-1.000001, &none).is_err());
    }

    #[test]
    fn a_normal_is_brought_to_length_127_and_one_of_no_length_faces_up() {
        let at = [0.0, 1.0, 0.0];
        let normals = [[127, 0, 0], [0, 127, 0], [0, 0, 127], [0, 0, -128], [10, 0, 0], [0, 0, 0], [73, 73, -73]];
        let vertices = normals.map(|normal| (at, normal, KIND_GLOW, [1, 2, 3, 4]));
        let placed = place(raw(7, 0, &mesh(&vertices, &[])), [4, 4, 4], &HOST).unwrap();
        let unit: Vec<[i8; 4]> = placed.bytes()[12 * 7..16 * 7]
            .as_chunks::<4>()
            .0
            .iter()
            .map(|normal| [0, 1, 2, 3].map(|at| normal[at] as i8))
            .collect();
        // Every normal keeps its direction and comes out at length 127, and the kind stays in the
        // fourth byte.
        assert_eq!(
            unit,
            [
                [127, 0, 0, 1],
                [0, 127, 0, 1],
                [0, 0, 127, 1],
                [0, 0, -127, 1],
                [127, 0, 0, 1],
                [0, 127, 0, 1],
                [73, 73, -73, 1]
            ]
        );
        // The paints are not touched.
        assert_eq!(placed.bytes()[16 * 7..], [1, 2, 3, 4].repeat(7));
    }

    #[test]
    fn the_first_rule_broken_in_the_order_of_the_rules_is_the_one_reported() {
        // Outside at vertex 0, a bad kind at vertex 1, not finite at vertex 2, a bad index.
        let mut vertices = [vertex([5.0, 0.0, 0.0]), vertex([0.0; 3]), vertex([f32::NAN, 0.0, 0.0])];
        vertices[1].2 = 7;
        let refused = |vertices: &[_], triangles: &[[u16; 3]]| {
            place(raw(vertices.len(), triangles.len(), &mesh(vertices, triangles)), [2, 2, 2], &HOST)
                .unwrap_err()
                .code()
        };
        assert_eq!(refused(&vertices, &[[0, 1, 9]]), "mesh-not-finite");
        vertices[2] = vertex([0.0; 3]);
        assert_eq!(refused(&vertices, &[[0, 1, 9]]), "mesh-kind");
        vertices[1].2 = 0;
        assert_eq!(refused(&vertices, &[[0, 1, 9]]), "mesh-index");
        assert_eq!(refused(&vertices, &[[0, 1, 2]]), "mesh-outside");
    }

    #[test]
    fn a_box_no_manifest_could_declare_makes_a_verdict_and_no_panic() {
        let (vertices, triangles) = slab([2.0, 2.0, 2.0]);
        let bytes = mesh(&vertices, &triangles);
        // A box with no room in it holds only what lies on the one plane or line it is.
        for size in [[0, 0, 0], [0, 2, 2], [2, 0, 2], [2, 2, 0]] {
            assert_eq!(place(raw(8, 12, &bytes), size, &HOST).unwrap_err().code(), "mesh-outside", "{size:?}");
        }
        assert!(place(raw(1, 0, &mesh(&[vertex([0.0; 3])], &[])), [0, 0, 0], &HOST).is_ok());
        // And one far larger than a block holds whatever fits it.
        let placed = place(raw(8, 12, &bytes), [u16::MAX; 3], &HOST).expect("there is room");
        assert_eq!(placed.reach(), [[32766.5, 0.0, 32766.5], [32768.5, 2.0, 32768.5]]);
    }

    /// Whether a placed mesh keeps every rule `place` promises of it.
    fn keeps_the_rules(placed: &Placed, size: [u16; 3], limits: &Limits) {
        let (count, bytes) = (placed.vertices(), placed.bytes());
        assert!(count <= limits.mesh_vertices && placed.triangles() <= limits.mesh_triangles);
        assert_eq!(bytes.len(), mesh_len(count as usize, placed.triangles() as usize));
        assert!(indices(count, bytes).iter().all(|index| u32::from(*index) < count));
        assert!(
            bytes[12 * count as usize..16 * count as usize]
                .as_chunks::<4>()
                .0
                .iter()
                .all(|normal| KINDS.contains(&normal[3]))
        );
        let slack = limits.box_slack_m;
        for at in positions(count, bytes) {
            for axis in 0..3 {
                assert!(at[axis].is_finite());
                assert!(at[axis] >= -slack && at[axis] <= f32::from(size[axis]) + slack * 1.001);
                assert!(at[axis] >= placed.reach()[0][axis] && at[axis] <= placed.reach()[1][axis]);
            }
        }
    }

    #[test]
    fn no_bytes_make_it_panic_and_whatever_passes_keeps_every_rule() {
        let mut dice = Dice(0x9E37_79B9_7F4A_7C15);
        let (mut passed, mut refused) = (0, std::collections::BTreeMap::<&str, u32>::new());
        for round in 0..40_000 {
            // A box a manifest could declare.
            let size = [1 + dice.below(6) as u16, 1 + dice.below(6) as u16, 1 + dice.below(6) as u16];
            let limits =
                Limits { mesh_vertices: 40, mesh_triangles: 60, ..if round % 2 == 0 { HOST } else { VISITOR } };

            // A small mesh near the middle of the box, which mostly passes, and now and then one
            // that is larger than the smallest box. Then damage to it.
            let count = dice.below(12) as usize;
            let reach = if dice.below(8) == 0 { 1.5 } else { 0.45 };
            let vertices: Vec<_> = (0..count)
                .map(|_| {
                    let kind = if dice.below(40) == 0 { dice.roll() as u8 } else { dice.below(2) as u8 };
                    let normal = [dice.roll() as i8, dice.roll() as i8, dice.roll() as i8];
                    (
                        [dice.unit() * reach, (dice.unit() + 1.1) * reach, dice.unit() * reach],
                        normal,
                        kind,
                        [dice.roll() as u8; 4],
                    )
                })
                .collect();
            let wild = dice.below(30) == 0;
            let triangles: Vec<[u16; 3]> = (0..if count == 0 { 0 } else { dice.below(16) })
                .map(|_| [0; 3].map(|_| if wild { dice.roll() as u16 } else { dice.below(count as u64) as u16 }))
                .collect();
            let mut bytes = mesh(&vertices, &triangles);
            let (mut claimed, mut faces) = (count as u32, triangles.len() as u32);
            match dice.below(12) {
                0 => bytes.truncate(dice.below(bytes.len() as u64 + 1) as usize),
                1 => bytes.extend((0..dice.below(40)).map(|_| dice.roll() as u8)),
                2 => claimed = dice.roll() as u32,
                3 => faces = dice.roll() as u32,
                4 => (claimed, faces) = (dice.below(60) as u32, dice.below(90) as u32),
                5 => bytes.iter_mut().for_each(|byte| *byte = dice.roll() as u8),
                6 if !bytes.is_empty() => {
                    for _ in 0..=dice.below(4) {
                        let at = dice.below(bytes.len() as u64) as usize;
                        bytes[at] ^= 1 << dice.below(8);
                    }
                }
                _ => {}
            }
            match place(RawMesh { vertices: claimed, triangles: faces, bytes: &bytes }, size, &limits) {
                Ok(placed) => {
                    passed += 1;
                    assert_eq!((placed.vertices(), placed.triangles()), (claimed, faces));
                    keeps_the_rules(&placed, size, &limits);
                }
                Err(refusal) => {
                    *refused.entry(refusal.code()).or_default() += 1;
                    assert!(!refusal.to_string().is_empty());
                }
            }
        }
        // The dice reach every verdict, or the test says little.
        assert!(passed > 5_000, "{passed} passed, {refused:?}");
        let codes: Vec<&str> = refused.keys().copied().collect();
        assert_eq!(
            codes,
            [
                "mesh-index",
                "mesh-kind",
                "mesh-length",
                "mesh-not-finite",
                "mesh-outside",
                "mesh-triangles",
                "mesh-vertices"
            ],
            "{passed} passed, {refused:?}"
        );
    }
}
