//! The rule the mesh of a block's outside is held to, the same at a host and at a visitor.
//!
//! What a block looks like from outside is one mesh, which the block's program draws when it is
//! run. A program runs in an engine nobody trusts, so what comes out of it is taken for no more
//! than bytes and two counts. This crate is everything that is decided about those bytes outside
//! the engine, in one place, so that a host's check and a visitor's page give the same verdict on
//! the same mesh:
//!
//! * the shape of a mesh in bytes (below);
//! * every limit, as a named constant, and the two sets of them a check runs with ([`Limits`]);
//! * the check, which also moves a mesh into the frame it is drawn in ([`place()`]).
//!
//! It holds no engine and no `unsafe`, it depends on nothing, and it uses only arithmetic that
//! every machine rounds the same way (see [`place()`]), so the native build and the `wasm32` build
//! (`mv-mesh-web`) agree to the bit.
//!
//! # A mesh in bytes
//!
//! A mesh is a count of vertices, a count of triangles and one buffer of
//! `20 * vertices + 6 * triangles` bytes ([`mesh_len`]). The buffer is four sections, one after the
//! other, with every number little endian:
//!
//! | Section | Starts at byte | Each item | Meaning |
//! |---|---|---|---|
//! | positions | 0 | 3 `f32`, 12 bytes | x, y, z in metres |
//! | normals | `12 * vertices` | 4 `i8` | x, y, z as a direction scaled to 127, then the kind of surface: [`KIND_MATTE`] or [`KIND_GLOW`] |
//! | paints | `16 * vertices` | 4 `u8` | red, green and blue in sRGB, then the shade baked into the vertex |
//! | indices | `20 * vertices` | 3 `u16`, 6 bytes | the three corners of a triangle, each a vertex counted from 0 |
//!
//! So a vertex takes 20 bytes, but the buffer is not interleaved: every section starts at a multiple
//! of four bytes and holds one type, so the page wraps each in a typed array and hands it to the
//! GPU without a copy.
//!
//! The same shape is used twice: out of a program, in the program's frame ([`RawMesh`]), and out
//! of the check, in the block's corner frame ([`Placed`]).
//!
//! # Frames
//!
//! Both frames are in metres with the world's axes, +Y up, and both belong to the block's box,
//! which is `size[0]` along x, `size[1]` high and `size[2]` along z.
//!
//! * A program draws in the **program's frame**: the origin is in the middle of the box's floor.
//!   The box runs from `-size[0] / 2` to `size[0] / 2` along x, from 0 to `size[1]` along y and
//!   from `-size[2] / 2` to `size[2] / 2` along z.
//! * A placed mesh is in the **corner frame**: the origin is the corner of the box with the lowest
//!   x and z, on the ground. The box runs from 0 to `size` along every axis. A point `[x, y, z]`
//!   of this frame is at `[min[0] + x, y, min[1] + z]` in the world, where `min` is the lowest
//!   corner of the block as its node describes it, so a block that moves needs no new mesh.
//!
//! [`place()`] takes a vertex from the first to the second: plus half of `size[0]` along x and
//! half of `size[2]` along z.

mod layout;
mod limits;
mod place;

pub use layout::*;
pub use limits::*;
pub use place::*;

/// A point or a direction: x, y and z.
pub type Vec3 = [f32; 3];

/// What the tests of this crate build their meshes with.
#[cfg(test)]
mod testing {
    use crate::{KIND_MATTE, RawMesh, Vec3};

    /// One vertex: where it is, its normal, its kind and its paint.
    pub type Vertex = (Vec3, [i8; 3], u8, [u8; 4]);

    /// A mesh in bytes, from its vertices and triangles.
    pub fn mesh(vertices: &[Vertex], triangles: &[[u16; 3]]) -> Vec<u8> {
        let mut bytes = Vec::new();
        bytes.extend(vertices.iter().flat_map(|vertex| vertex.0).flat_map(f32::to_le_bytes));
        bytes.extend(
            vertices.iter().flat_map(|vertex| [vertex.1[0] as u8, vertex.1[1] as u8, vertex.1[2] as u8, vertex.2]),
        );
        bytes.extend(vertices.iter().flat_map(|vertex| vertex.3));
        bytes.extend(triangles.iter().flatten().flat_map(|index| index.to_le_bytes()));
        bytes
    }

    /// A matte vertex that faces up, painted by its place.
    pub fn vertex(position: Vec3) -> Vertex {
        (position, [0, 127, 0], KIND_MATTE, [position[0] as u8, position[1] as u8, position[2] as u8, 128])
    }

    /// The eight corners of a box of this size as a program draws it, in the program's frame, and
    /// twelve triangles between them.
    pub fn slab(size: Vec3) -> (Vec<Vertex>, Vec<[u16; 3]>) {
        let [x, y, z] = [size[0] / 2.0, size[1], size[2] / 2.0];
        let corners =
            [[-x, 0.0, -z], [x, 0.0, -z], [x, 0.0, z], [-x, 0.0, z], [-x, y, -z], [x, y, -z], [x, y, z], [-x, y, z]];
        let faces = [[0, 1, 2, 3], [7, 6, 5, 4], [0, 4, 5, 1], [1, 5, 6, 2], [2, 6, 7, 3], [3, 7, 4, 0]];
        let triangles = faces.iter().flat_map(|&[a, b, c, d]| [[a, b, c], [a, c, d]]).collect();
        (corners.map(vertex).to_vec(), triangles)
    }

    /// The bytes with their counts.
    pub fn raw(vertices: usize, triangles: usize, bytes: &[u8]) -> RawMesh<'_> {
        RawMesh { vertices: vertices as u32, triangles: triangles as u32, bytes }
    }

    /// The positions of a mesh in bytes.
    pub fn positions(vertices: u32, bytes: &[u8]) -> Vec<Vec3> {
        let positions = bytes[..12 * vertices as usize].as_chunks::<12>().0;
        positions
            .iter()
            .map(|position| [0, 4, 8].map(|at| f32::from_le_bytes(position[at..at + 4].try_into().unwrap())))
            .collect()
    }

    /// The indices of a mesh in bytes.
    pub fn indices(vertices: u32, bytes: &[u8]) -> Vec<u16> {
        bytes[20 * vertices as usize..].as_chunks::<2>().0.iter().map(|index| u16::from_le_bytes(*index)).collect()
    }

    /// Numbers that look random and are the same in every run (xorshift).
    pub struct Dice(pub u64);

    impl Dice {
        /// The next number.
        pub fn roll(&mut self) -> u64 {
            self.0 ^= self.0 << 13;
            self.0 ^= self.0 >> 7;
            self.0 ^= self.0 << 17;
            self.0
        }

        /// A number below `end`.
        pub fn below(&mut self, end: u64) -> u64 {
            self.roll() % end
        }

        /// A number from -1 up to 1.
        pub fn unit(&mut self) -> f32 {
            (self.below(2_000_001) as f32 - 1_000_000.0) / 1_000_000.0
        }
    }
}
