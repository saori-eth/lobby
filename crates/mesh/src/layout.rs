//! The shape of a mesh in bytes. See *A mesh in bytes* in the crate's docs.

/// The bytes of one vertex's position: three `f32`.
pub const POSITION_BYTES: usize = 12;
/// The bytes of one vertex's normal: three `i8` of direction and the kind of surface.
pub const NORMAL_BYTES: usize = 4;
/// The bytes of one vertex's paint: red, green and blue in sRGB and the shade.
pub const PAINT_BYTES: usize = 4;
/// The bytes one vertex takes in a mesh, over its three sections.
pub const VERTEX_BYTES: usize = POSITION_BYTES + NORMAL_BYTES + PAINT_BYTES;
/// The bytes one triangle takes: three `u16`.
pub const TRIANGLE_BYTES: usize = 6;

/// The kind of a surface that is lit by the world: the fourth byte of a normal.
pub const KIND_MATTE: u8 = 0;
/// The kind of a surface that shines by itself: the fourth byte of a normal.
pub const KIND_GLOW: u8 = 1;
/// The kinds a block's outside may use. A third kind exists in the page, the look of a person,
/// and content is refused it so that nothing in a block can pass for one.
pub const KINDS: [u8; 2] = [KIND_MATTE, KIND_GLOW];

/// The length in bytes of the buffer of a mesh with this many vertices and triangles.
pub const fn mesh_len(vertices: usize, triangles: usize) -> usize {
    VERTEX_BYTES * vertices + TRIANGLE_BYTES * triangles
}

/// A mesh as a program hands it over, in the program's frame: nothing about it has been checked.
///
/// The counts are what the program claims and the bytes are whatever arrived.
/// [`place`](fn@crate::place) is the only reader.
#[derive(Clone, Copy, Debug)]
pub struct RawMesh<'a> {
    /// How many vertices the program says the mesh has.
    pub vertices: u32,
    /// How many triangles the program says the mesh has.
    pub triangles: u32,
    /// The buffer, which should be [`mesh_len`] bytes of the four sections.
    pub bytes: &'a [u8],
}
