//! The check, which also places. See [`place`].

use std::fmt;

use mv_proto::{Entity, Vec3};

use crate::{KINDS, Limits, NORMAL_BYTES, PAINT_BYTES, POSITION_BYTES, RawMesh, TRIANGLE_BYTES, VERTEX_BYTES};

/// A mesh that passed [`place`], in its bubble's frame, in the shape the crate's docs give.
///
/// It can only be made by [`place`], so whoever holds one may rely on it: its buffer has the
/// exact length for its counts, every index names a vertex and every kind is one of
/// [`KINDS`].
#[derive(Clone, PartialEq, Debug)]
pub struct Placed {
    pub(crate) vertices: u32,
    pub(crate) triangles: u32,
    pub(crate) bytes: Vec<u8>,
    pub(crate) reach: [Vec3; 2],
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
    /// bubble's frame: what `validate` prints beside the entity's declared box. A mesh of no
    /// vertices reaches nowhere, and both corners are the entity's position.
    pub fn reach(&self) -> [Vec3; 2] {
        self.reach
    }
}

/// Why [`place`] refuses a mesh. Vertices and triangles are named by their place in the mesh,
/// counted from 0, and the first rule broken, in the order of the variants, is the one reported.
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
    /// A vertex's position is not three finite numbers, as built or once placed.
    NotFinite {
        /// The first such vertex.
        vertex: u32,
        /// Its position as the module built it, in the entity's own frame.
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
    /// Vertices lie outside the entity's box by more than the slack.
    Outside {
        /// The vertex that is furthest out. Of two that are as far out, the earlier.
        vertex: u32,
        /// Its position as the module built it, in the entity's own frame.
        built: Vec3,
        /// Where that puts it, in the bubble's frame.
        at: Vec3,
        /// The axis along which it is furthest out: 0 for x, 1 for y, 2 for z.
        axis: u8,
        /// How far it is beyond the box's face along that axis, in metres. Negative: it is
        /// beyond the low face. Positive: it is beyond the high one.
        by: f32,
        /// How many vertices are outside.
        count: u32,
        /// The box around all the mesh's vertices once placed, lowest and highest corner.
        reach: [Vec3; 2],
        /// The entity's box (`Entity::bounds`), lowest and highest corner.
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
                write!(f, "vertex {vertex}, built at {}, is not at a finite place", Point(built))
            }
            Self::Kind { vertex, kind } => {
                write!(f, "vertex {vertex} has the kind {kind}, and a blueprint's surface is 0 (matte) or 1 (glow)")
            }
            Self::Index { triangle, index, vertices } => {
                write!(f, "triangle {triangle} names vertex {index}, and the mesh has {vertices}")
            }
            Self::Outside { vertex, built, at, axis, by, count, reach, bounds } => {
                let (face, along) = (if by < 0.0 { "low" } else { "high" }, ["x", "y", "z"][usize::from(axis % 3)]);
                write!(
                    f,
                    "vertex {vertex}, built at {}, stands at {} in the bubble, {:.4} m beyond the {face} face of the \
                     entity's box along {along}: the box runs from {} to {} and the mesh from {} to {}, with {count} of its vertices \
                     outside",
                    Point(built),
                    Point(at),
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

/// Checks a mesh a build handed over and moves it into its bubble's frame, in one pass, so that
/// what is drawn is exactly what was checked.
///
/// `entity` is an entity of a valid manifest. A mesh passes when
///
/// 1. its counts are within [`Limits::mesh_vertices`] and [`Limits::mesh_triangles`];
/// 2. its buffer is exactly [`mesh_len`](crate::mesh_len) bytes for those counts;
/// 3. every vertex's position is finite, and still finite once placed;
/// 4. every vertex's kind is one of [`KINDS`];
/// 5. every index names a vertex of the mesh;
/// 6. every vertex, once placed, is inside the entity's upright box (`Entity::bounds`) or no
///    more than [`Limits::box_slack_m`] outside it.
///
/// A vertex is placed as the manifest says an entity is drawn: times `scale`, turned by
/// `rotation` brought to unit length, plus `position`. A normal is turned the same way and
/// brought back to length 127, and a normal of no length is made to face up. Paints and indices
/// are copied.
///
/// It never panics, whatever the bytes and the counts are, and it reads nothing it has not
/// checked the length of.
///
/// The arithmetic is `f64` addition, multiplication, division and square root, and rounding to
/// `f32`, all of which IEEE 754 fixes to the last bit, and no function of the C library. So the
/// native build and the `wasm32` build give the same verdict and the same bytes.
pub fn place(mesh: RawMesh<'_>, entity: &Entity, limits: &Limits) -> Result<Placed, Refusal> {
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

    let frame = Frame::of(entity);
    let bounds = entity.bounds();
    let slack = f64::from(limits.box_slack_m);
    let mut out = Vec::with_capacity(bytes.len());
    let mut reach = [[f32::INFINITY; 3], [f32::NEG_INFINITY; 3]];
    // The vertex that is furthest outside the box, with the axis and how far, and how many are.
    let mut worst: Option<(u32, Vec3, Vec3, u8, f64)> = None;
    let mut outside = 0u32;

    for (vertex, position) in (0u32..).zip(positions.as_chunks::<POSITION_BYTES>().0) {
        let float =
            |at: usize| f32::from_le_bytes([position[at], position[at + 1], position[at + 2], position[at + 3]]);
        let built = [float(0), float(4), float(8)];
        let at = frame.point(built);
        if !built.iter().chain(&at).all(|value| value.is_finite()) {
            return Err(Refusal::NotFinite { vertex, built });
        }
        let mut furthest: Option<(u8, f64)> = None;
        for axis in 0..3 {
            let (value, low, high) = (f64::from(at[axis]), f64::from(bounds[0][axis]), f64::from(bounds[1][axis]));
            reach[0][axis] = reach[0][axis].min(at[axis]);
            reach[1][axis] = reach[1][axis].max(at[axis]);
            let by = if value < low - slack {
                value - low
            } else if value > high + slack {
                value - high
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
                worst = Some((vertex, built, at, axis, by));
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
        let turned = frame.normal([normal[0] as i8, normal[1] as i8, normal[2] as i8]);
        out.extend(turned.map(|part| part as u8));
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
    if let Some((vertex, built, at, axis, by)) = worst {
        return Err(Refusal::Outside { vertex, built, at, axis, by: by as f32, count: outside, reach, bounds });
    }

    out.extend_from_slice(paints);
    out.extend_from_slice(indices);
    if count == 0 {
        reach = [entity.position; 2];
    }
    Ok(Placed { vertices, triangles, bytes: out, reach })
}

/// How an entity's own frame lies in its bubble's: what takes a point from one to the other.
struct Frame {
    /// The rotation as a matrix, by rows.
    turn: [[f64; 3]; 3],
    scale: f64,
    position: [f64; 3],
}

impl Frame {
    fn of(entity: &Entity) -> Self {
        let rotation = entity.rotation.map(f64::from);
        let length = rotation.iter().map(|part| part * part).sum::<f64>().sqrt();
        let [x, y, z, w] = rotation.map(|part| part / length);
        Self {
            turn: [
                [1.0 - 2.0 * (y * y + z * z), 2.0 * (x * y - w * z), 2.0 * (x * z + w * y)],
                [2.0 * (x * y + w * z), 1.0 - 2.0 * (x * x + z * z), 2.0 * (y * z - w * x)],
                [2.0 * (x * z - w * y), 2.0 * (y * z + w * x), 1.0 - 2.0 * (x * x + y * y)],
            ],
            scale: f64::from(entity.scale),
            position: entity.position.map(f64::from),
        }
    }

    /// A direction of the entity's frame, turned into the bubble's.
    fn turned(&self, v: [f64; 3]) -> [f64; 3] {
        self.turn.map(|row| row[0] * v[0] + row[1] * v[1] + row[2] * v[2])
    }

    /// A point of the entity's frame in the bubble's, rounded to what is drawn.
    fn point(&self, built: Vec3) -> Vec3 {
        let turned = self.turned(built.map(|value| f64::from(value) * self.scale));
        [0, 1, 2].map(|axis| (self.position[axis] + turned[axis]) as f32)
    }

    /// A normal of the entity's frame in the bubble's, at length [`NORMAL_LENGTH`]. A normal of
    /// no length faces up.
    fn normal(&self, normal: [i8; 3]) -> [i8; 3] {
        let turned = self.turned(normal.map(f64::from));
        let length = turned.iter().map(|part| part * part).sum::<f64>().sqrt();
        // A length that is no number is not above zero either, and takes the second way too.
        if length > 0.0 {
            turned.map(|part| {
                let scaled = part / length * NORMAL_LENGTH;
                // To the nearest whole number, halves away from zero: the cast drops the fraction.
                (if scaled < 0.0 { scaled - 0.5 } else { scaled + 0.5 }) as i8
            })
        } else {
            [0, NORMAL_LENGTH as i8, 0]
        }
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
    use crate::testing::{Dice, entity, indices, mesh, positions, raw, slab, vertex};
    use crate::{KIND_GLOW, MAX_MESH_TRIANGLES, MAX_MESH_VERTICES, mesh_len};

    const HOST: Limits = Limits::host();
    const VISITOR: Limits = Limits::visitor();

    /// A quarter turn to the left about the upright axis, as a manifest's `f32` hold it.
    fn quarter_turn() -> [f32; 4] {
        [0.0, 0.5f32.sqrt(), 0.0, 0.5f32.sqrt()]
    }

    fn close(a: Vec3, b: Vec3) -> bool {
        (0..3).all(|axis| (a[axis] - b[axis]).abs() < 1e-5)
    }

    #[test]
    fn a_mesh_that_fills_its_entitys_box_passes_and_is_moved_into_the_bubbles_frame() {
        let thing = entity([10.0, 1.0, 20.0], [2.0, 3.0, 4.0]);
        let (vertices, triangles) = slab(thing.size);
        let bytes = mesh(&vertices, &triangles);
        let placed = place(raw(8, 12, &bytes), &thing, &HOST).expect("it fills its box and no more");

        assert_eq!((placed.vertices(), placed.triangles()), (8, 12));
        assert_eq!(placed.bytes().len(), mesh_len(8, 12));
        let moved: Vec<Vec3> = vertices.iter().map(|v| [v.0[0] + 10.0, v.0[1] + 1.0, v.0[2] + 20.0]).collect();
        assert_eq!(positions(8, placed.bytes()), moved);
        // Normals, kinds, paints and indices are what the build wrote.
        assert_eq!(placed.bytes()[12 * 8..], bytes[12 * 8..]);
        assert_eq!(placed.reach(), thing.bounds());
        assert_eq!(placed.reach(), [[9.0, 1.0, 18.0], [11.0, 4.0, 22.0]]);
    }

    #[test]
    fn a_mesh_of_nothing_passes_and_reaches_nowhere() {
        let thing = entity([10.0, 1.0, 20.0], [2.0, 3.0, 4.0]);
        let placed = place(raw(0, 0, &[]), &thing, &HOST).expect("nothing breaks no rule");
        assert_eq!((placed.vertices(), placed.triangles(), placed.bytes()), (0, 0, &[][..]));
        assert_eq!(placed.reach(), [thing.position; 2]);
    }

    #[test]
    fn counts_over_the_caps_are_refused_whatever_the_buffer_holds() {
        let thing = entity([1.0, 0.0, 1.0], [2.0, 2.0, 2.0]);
        for vertices in [MAX_MESH_VERTICES + 1, u32::MAX] {
            let refusal = place(RawMesh { vertices, triangles: u32::MAX, bytes: &[] }, &thing, &HOST).unwrap_err();
            assert_eq!(refusal, Refusal::TooManyVertices { vertices, limit: 65_535 });
            assert_eq!(refusal.code(), "mesh-vertices");
        }
        for triangles in [MAX_MESH_TRIANGLES + 1, u32::MAX] {
            let refusal = place(RawMesh { vertices: 3, triangles, bytes: &[] }, &thing, &HOST).unwrap_err();
            assert_eq!(refusal, Refusal::TooManyTriangles { triangles, limit: 131_070 });
        }
        // The caps are the ones the limits name.
        let small = Limits { mesh_vertices: 7, mesh_triangles: 11, ..HOST };
        let (vertices, triangles) = slab(thing.size);
        let bytes = mesh(&vertices, &triangles);
        assert_eq!(place(raw(8, 12, &bytes), &thing, &small), Err(Refusal::TooManyVertices { vertices: 8, limit: 7 }));
        let small = Limits { mesh_vertices: 8, ..small };
        assert_eq!(
            place(raw(8, 12, &bytes), &thing, &small),
            Err(Refusal::TooManyTriangles { triangles: 12, limit: 11 })
        );
        assert!(place(raw(8, 12, &bytes), &thing, &Limits { mesh_triangles: 12, ..small }).is_ok());
    }

    #[test]
    fn a_mesh_at_both_caps_passes() {
        let thing = entity([1.0, 0.0, 1.0], [2.0, 2.0, 2.0]);
        let vertices = vec![vertex([0.5, 1.0, -0.5]); MAX_MESH_VERTICES as usize];
        let triangles = vec![[0, 65_534, 1]; MAX_MESH_TRIANGLES as usize];
        let bytes = mesh(&vertices, &triangles);
        assert_eq!(bytes.len(), crate::MAX_MESH_LEN);
        let placed = place(raw(vertices.len(), triangles.len(), &bytes), &thing, &HOST).expect("it is at the caps");
        assert_eq!(placed.bytes().len(), crate::MAX_MESH_LEN);
    }

    #[test]
    fn a_buffer_that_is_not_exactly_as_long_as_its_counts_say_is_refused() {
        let thing = entity([1.0, 0.0, 1.0], [2.0, 2.0, 2.0]);
        let (vertices, triangles) = slab(thing.size);
        let mut bytes = mesh(&vertices, &triangles);
        assert_eq!(bytes.len(), 232);
        assert_eq!(place(raw(8, 12, &bytes[..231]), &thing, &HOST), Err(Refusal::Length { len: 231, expected: 232 }));
        assert_eq!(place(raw(8, 11, &bytes), &thing, &HOST), Err(Refusal::Length { len: 232, expected: 226 }));
        assert_eq!(place(raw(9, 12, &bytes), &thing, &HOST), Err(Refusal::Length { len: 232, expected: 252 }));
        assert_eq!(place(raw(8, 12, &[]), &thing, &HOST), Err(Refusal::Length { len: 0, expected: 232 }));
        bytes.push(0);
        let refusal = place(raw(8, 12, &bytes), &thing, &HOST).unwrap_err();
        assert_eq!(refusal, Refusal::Length { len: 233, expected: 232 });
        assert_eq!(refusal.to_string(), "the mesh's buffer is 233 bytes, and its counts take exactly 232");
    }

    #[test]
    fn a_vertex_that_is_not_at_a_finite_place_is_refused() {
        let thing = entity([1.0, 0.0, 1.0], [2.0, 2.0, 2.0]);
        for (axis, value) in [(0, f32::NAN), (1, f32::INFINITY), (2, f32::NEG_INFINITY)] {
            let mut built = [0.0, 1.0, 0.0];
            built[axis] = value;
            let bytes = mesh(&[vertex([0.0; 3]), vertex(built)], &[]);
            match place(raw(2, 0, &bytes), &thing, &VISITOR) {
                Err(Refusal::NotFinite { vertex: 1, built: named }) => {
                    assert_eq!(named[axis].to_bits(), value.to_bits())
                }
                other => panic!("{other:?}"),
            }
        }
        // Finite as built, and not once the entity's scale has been applied.
        let huge = Entity { scale: f32::MAX, ..thing };
        let bytes = mesh(&[vertex([0.0, 2.0, 0.0])], &[]);
        let refusal = place(raw(1, 0, &bytes), &huge, &VISITOR).unwrap_err();
        assert_eq!(refusal, Refusal::NotFinite { vertex: 0, built: [0.0, 2.0, 0.0] });
        assert_eq!(refusal.to_string(), "vertex 0, built at [0.0000, 2.0000, 0.0000], is not at a finite place");
    }

    #[test]
    fn a_kind_of_surface_content_may_not_use_is_refused() {
        let thing = entity([1.0, 0.0, 1.0], [2.0, 2.0, 2.0]);
        let glow = (([0.0, 1.0, 0.0]), [0, 127, 0], KIND_GLOW, [1, 2, 3, 4]);
        assert!(place(raw(2, 0, &mesh(&[vertex([0.0; 3]), glow], &[])), &thing, &HOST).is_ok());
        // 2 is the look of a person.
        for kind in [2, 3, 255] {
            let bytes = mesh(&[vertex([0.0; 3]), (glow.0, glow.1, kind, glow.3), (glow.0, glow.1, 9, glow.3)], &[]);
            let refusal = place(raw(3, 0, &bytes), &thing, &HOST).unwrap_err();
            assert_eq!(refusal, Refusal::Kind { vertex: 1, kind });
        }
    }

    #[test]
    fn a_triangle_that_names_a_vertex_the_mesh_does_not_have_is_refused() {
        let thing = entity([1.0, 0.0, 1.0], [2.0, 2.0, 2.0]);
        let corners = [vertex([0.0, 0.0, 0.0]), vertex([1.0, 0.0, 0.0]), vertex([0.0, 1.0, 0.0])];
        assert!(place(raw(3, 2, &mesh(&corners, &[[0, 1, 2], [2, 1, 0]])), &thing, &HOST).is_ok());
        let refusal = place(raw(3, 2, &mesh(&corners, &[[0, 1, 2], [2, 3, 0]])), &thing, &HOST).unwrap_err();
        assert_eq!(refusal, Refusal::Index { triangle: 1, index: 3, vertices: 3 });
        assert_eq!(refusal.to_string(), "triangle 1 names vertex 3, and the mesh has 3");
        let refusal = place(raw(3, 1, &mesh(&corners, &[[0, 1, u16::MAX]])), &thing, &HOST).unwrap_err();
        assert_eq!(refusal, Refusal::Index { triangle: 0, index: u16::MAX, vertices: 3 });
        // A mesh of no vertices has no triangles either.
        assert_eq!(
            place(raw(0, 1, &mesh(&[], &[[0, 0, 0]])), &thing, &HOST),
            Err(Refusal::Index { triangle: 0, index: 0, vertices: 0 })
        );
    }

    #[test]
    fn a_vertex_outside_the_entitys_box_is_refused_with_which_it_is_where_and_by_how_much() {
        let thing = entity([10.0, 1.0, 20.0], [2.0, 3.0, 4.0]);
        // Vertex 1 is a little over the top, vertex 3 further out to the low side along z.
        let built = [[0.0, 0.0, 0.0], [0.0, 3.25, 0.0], [1.0, 3.0, 2.0], [0.5, 1.0, -2.5], [-1.0, 0.0, -2.0]];
        let bytes = mesh(&built.map(vertex), &[[0, 1, 2]]);
        let refusal = place(raw(5, 1, &bytes), &thing, &HOST).unwrap_err();
        assert_eq!(
            refusal,
            Refusal::Outside {
                vertex: 3,
                built: [0.5, 1.0, -2.5],
                at: [10.5, 2.0, 17.5],
                axis: 2,
                by: -0.5,
                count: 2,
                reach: [[9.0, 1.0, 17.5], [11.0, 4.25, 22.0]],
                bounds: [[9.0, 1.0, 18.0], [11.0, 4.0, 22.0]],
            }
        );
        assert_eq!(refusal.code(), "mesh-outside");
        assert_eq!(
            refusal.to_string(),
            "vertex 3, built at [0.5000, 1.0000, -2.5000], stands at [10.5000, 2.0000, 17.5000] in the bubble, \
             0.5000 m beyond the low face of the entity's box along z: the box runs from [9.0000, 1.0000, 18.0000] to \
             [11.0000, 4.0000, 22.0000] and the mesh from [9.0000, 1.0000, 17.5000] to [11.0000, 4.2500, 22.0000], \
             with 2 of its vertices outside"
        );
        // Every face of the box is a limit.
        for (axis, value, by) in [(0, -1.5, -0.5), (0, 1.5, 0.5), (1, -0.5, -0.5), (1, 3.5, 0.5), (2, 2.5, 0.5)] {
            let mut built = [0.0, 1.0, 0.0];
            built[axis] = value;
            match place(raw(1, 0, &mesh(&[vertex(built)], &[])), &thing, &HOST) {
                Err(Refusal::Outside { vertex: 0, axis: named, by: far, count: 1, .. }) => {
                    assert_eq!((usize::from(named), far), (axis, by));
                }
                other => panic!("{other:?}"),
            }
        }
    }

    #[test]
    fn a_vertex_may_be_outside_by_the_slack_and_a_visitor_allows_more_than_the_host() {
        let thing = entity([1.0, 0.0, 1.0], [2.0, 2.0, 2.0]);
        let verdict = |x: f32, limits: &Limits| place(raw(1, 0, &mesh(&[vertex([x, 1.0, 0.0])], &[])), &thing, limits);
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
        // With no slack the face itself is still inside.
        let none = Limits { box_slack_m: 0.0, ..HOST };
        assert!(verdict(1.0, &none).is_ok() && verdict(-1.0, &none).is_ok());
        assert!(verdict(1.000001, &none).is_err() && verdict(-1.000001, &none).is_err());
    }

    #[test]
    fn a_turned_entity_is_checked_and_drawn_turned() {
        // The entity's box is long along z. The module builds a shape long along x, and the entity
        // is turned a quarter to the left, which takes +x to -z.
        let thing = Entity { rotation: quarter_turn(), ..entity([10.0, 0.0, 20.0], [2.0, 1.0, 4.0]) };
        let (vertices, triangles) = slab([4.0, 1.0, 2.0]);
        let bytes = mesh(&vertices, &triangles);
        let placed = place(raw(8, 12, &bytes), &thing, &HOST).expect("turned, it fits");
        for (built, at) in vertices.iter().zip(positions(8, placed.bytes())) {
            let [x, y, z] = built.0;
            assert!(close(at, [10.0 + z, y, 20.0 - x]), "{built:?} stands at {at:?}");
        }
        assert!(close(placed.reach()[0], [9.0, 0.0, 18.0]) && close(placed.reach()[1], [11.0, 1.0, 22.0]));
        // Not turned, the same shape sticks out of the box along x by a metre.
        let straight = Entity { rotation: [0.0, 0.0, 0.0, 1.0], ..thing.clone() };
        assert!(matches!(
            place(raw(8, 12, &bytes), &straight, &HOST),
            Err(Refusal::Outside { axis: 0, by: -1.0, count: 8, .. })
        ));
        // And the shape that fits the box as it stands does not fit once turned.
        let (vertices, triangles) = slab(thing.size);
        assert!(place(raw(8, 12, &mesh(&vertices, &triangles)), &thing, &HOST).is_err());
    }

    #[test]
    fn a_shape_turned_on_its_corner_must_fit_the_upright_box() {
        // An eighth of a turn about the upright axis: a square of side 2 needs a box of 2.83.
        let eighth = std::f32::consts::FRAC_PI_8;
        let rotation = [0.0, eighth.sin(), 0.0, eighth.cos()];
        let (vertices, triangles) = slab([2.0, 1.0, 2.0]);
        let bytes = mesh(&vertices, &triangles);
        let tight = Entity { rotation, ..entity([5.0, 0.0, 5.0], [2.0, 1.0, 2.0]) };
        match place(raw(8, 12, &bytes), &tight, &HOST) {
            Err(Refusal::Outside { by, count: 8, .. }) => assert!((by.abs() - (2f32.sqrt() - 1.0)).abs() < 1e-5),
            other => panic!("{other:?}"),
        }
        let roomy = Entity { size: [2.83, 1.0, 2.83], ..tight };
        assert!(place(raw(8, 12, &bytes), &roomy, &HOST).is_ok());
    }

    #[test]
    fn a_scaled_entity_is_checked_and_drawn_at_its_scale() {
        let thing = Entity { scale: 2.5, ..entity([10.0, 1.0, 20.0], [2.0, 3.0, 4.0]) };
        // A module that fills the size it is handed fills the box.
        let (vertices, triangles) = slab(crate::handed_size(thing.size, thing.scale));
        let placed = place(raw(8, 12, &mesh(&vertices, &triangles)), &thing, &HOST).expect("it fills its box");
        assert!(close(placed.reach()[0], [9.0, 1.0, 18.0]) && close(placed.reach()[1], [11.0, 4.0, 22.0]));
        // One that fills the box as declared is drawn two and a half times too large.
        let (vertices, triangles) = slab(thing.size);
        match place(raw(8, 12, &mesh(&vertices, &triangles)), &thing, &HOST) {
            Err(Refusal::Outside { axis: 1, by, count: 8, .. }) => assert_eq!(by, 4.5),
            other => panic!("{other:?}"),
        }
        // Turned and scaled at once.
        let both = Entity { rotation: quarter_turn(), scale: 0.5, ..entity([10.0, 0.0, 20.0], [2.0, 1.0, 4.0]) };
        let (vertices, triangles) = slab([8.0, 2.0, 4.0]);
        let placed = place(raw(8, 12, &mesh(&vertices, &triangles)), &both, &HOST).expect("it fills its box");
        assert!(close(placed.reach()[0], [9.0, 0.0, 18.0]) && close(placed.reach()[1], [11.0, 1.0, 22.0]));
    }

    #[test]
    fn a_rotation_is_brought_to_unit_length_before_it_is_used() {
        let thing = Entity { rotation: quarter_turn(), ..entity([10.0, 0.0, 20.0], [2.0, 1.0, 4.0]) };
        let longer = Entity { rotation: thing.rotation.map(|part| part * 1.004), ..thing.clone() };
        let (vertices, triangles) = slab([4.0, 1.0, 2.0]);
        let bytes = mesh(&vertices, &triangles);
        let (a, b) =
            (place(raw(8, 12, &bytes), &thing, &HOST).unwrap(), place(raw(8, 12, &bytes), &longer, &HOST).unwrap());
        for (a, b) in positions(8, a.bytes()).into_iter().zip(positions(8, b.bytes())) {
            assert!(close(a, b));
        }
    }

    #[test]
    fn a_normal_is_turned_with_its_entity_and_one_of_no_length_faces_up() {
        let thing = Entity { rotation: quarter_turn(), ..entity([10.0, 0.0, 20.0], [4.0, 4.0, 4.0]) };
        let at = [0.0, 1.0, 0.0];
        let normals = [[127, 0, 0], [0, 127, 0], [0, 0, 127], [0, 0, -128], [10, 0, 0], [0, 0, 0], [73, 73, 73]];
        let vertices = normals.map(|normal| (at, normal, KIND_GLOW, [1, 2, 3, 4]));
        let placed = place(raw(7, 0, &mesh(&vertices, &[])), &thing, &HOST).unwrap();
        let turned: Vec<[i8; 4]> = placed.bytes()[12 * 7..16 * 7]
            .as_chunks::<4>()
            .0
            .iter()
            .map(|normal| [0, 1, 2, 3].map(|at| normal[at] as i8))
            .collect();
        // A quarter turn to the left takes +x to -z and +z to +x. Every normal comes out at
        // length 127, and the kind stays in the fourth byte.
        assert_eq!(
            turned,
            [
                [0, 0, -127, 1],
                [0, 127, 0, 1],
                [127, 0, 0, 1],
                [-127, 0, 0, 1],
                [0, 0, -127, 1],
                [0, 127, 0, 1],
                [73, 73, -73, 1]
            ]
        );
        // The paints are not touched.
        assert_eq!(placed.bytes()[16 * 7..], [1, 2, 3, 4].repeat(7));
    }

    #[test]
    fn the_first_rule_broken_in_the_order_of_the_rules_is_the_one_reported() {
        let thing = entity([1.0, 0.0, 1.0], [2.0, 2.0, 2.0]);
        // Outside at vertex 0, a bad kind at vertex 1, not finite at vertex 2, a bad index.
        let mut vertices = [vertex([5.0, 0.0, 0.0]), vertex([0.0; 3]), vertex([f32::NAN, 0.0, 0.0])];
        vertices[1].2 = 7;
        let refused = |vertices: &[_], triangles: &[[u16; 3]]| {
            place(raw(vertices.len(), triangles.len(), &mesh(vertices, triangles)), &thing, &HOST).unwrap_err().code()
        };
        assert_eq!(refused(&vertices, &[[0, 1, 9]]), "mesh-not-finite");
        vertices[2] = vertex([0.0; 3]);
        assert_eq!(refused(&vertices, &[[0, 1, 9]]), "mesh-kind");
        vertices[1].2 = 0;
        assert_eq!(refused(&vertices, &[[0, 1, 9]]), "mesh-index");
        assert_eq!(refused(&vertices, &[[0, 1, 2]]), "mesh-outside");
    }

    #[test]
    fn an_entity_no_manifest_could_hold_makes_a_refusal_and_no_panic() {
        let (vertices, triangles) = slab([2.0, 2.0, 2.0]);
        let bytes = mesh(&vertices, &triangles);
        let good = entity([1.0, 0.0, 1.0], [2.0, 2.0, 2.0]);
        for bad in [
            Entity { rotation: [0.0; 4], ..good.clone() },
            Entity { rotation: [f32::NAN; 4], ..good.clone() },
            Entity { scale: f32::NAN, ..good.clone() },
            Entity { position: [f32::INFINITY; 3], ..good.clone() },
        ] {
            assert_eq!(place(raw(8, 12, &bytes), &bad, &HOST).unwrap_err().code(), "mesh-not-finite", "{bad:?}");
        }
    }

    /// Whether a placed mesh keeps every rule `place` promises of it.
    fn keeps_the_rules(placed: &Placed, thing: &Entity, limits: &Limits) {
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
        let (bounds, slack) = (thing.bounds(), limits.box_slack_m);
        for at in positions(count, bytes) {
            for axis in 0..3 {
                assert!(at[axis].is_finite());
                assert!(at[axis] >= bounds[0][axis] - slack * 1.001 && at[axis] <= bounds[1][axis] + slack * 1.001);
            }
        }
    }

    #[test]
    fn no_bytes_make_it_panic_and_whatever_passes_keeps_every_rule() {
        let mut dice = Dice(0x9E37_79B9_7F4A_7C15);
        let (mut passed, mut refused) = (0, std::collections::BTreeMap::<&str, u32>::new());
        for round in 0..40_000 {
            // An entity a manifest could hold, turned and scaled at random.
            let mut rotation = [dice.unit(), dice.unit(), dice.unit(), dice.unit()];
            if dice.below(4) == 0 {
                rotation = [0.0, 0.0, 0.0, 1.0];
            }
            let size = [1.0 + dice.unit().abs() * 5.0, 1.0 + dice.unit().abs() * 5.0, 1.0 + dice.unit().abs() * 5.0];
            let thing = Entity { rotation, scale: 0.25 + dice.unit().abs() * 3.0, ..entity([30.0, 2.0, 30.0], size) };
            let limits =
                Limits { mesh_vertices: 40, mesh_triangles: 60, ..if round % 2 == 0 { HOST } else { VISITOR } };

            // A small mesh near the middle of the box, which mostly passes, and then damage to it.
            let count = dice.below(12) as usize;
            let reach = 0.4 / thing.scale;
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
            match place(RawMesh { vertices: claimed, triangles: faces, bytes: &bytes }, &thing, &limits) {
                Ok(placed) => {
                    passed += 1;
                    assert_eq!((placed.vertices(), placed.triangles()), (claimed, faces));
                    keeps_the_rules(&placed, &thing, &limits);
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
