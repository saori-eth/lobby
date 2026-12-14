//! Every limit on a blueprint and what it builds, in one place.
//!
//! All of them are provisional: none was measured on a headset yet (decision 46). A limit that is
//! enforced elsewhere (by the engine at the host, by the page's clock at a visitor) is still named
//! here, so that the host's report, the page and the contract's text quote one number.

/// The most vertices one mesh has. An index is 16 bits, and WebGL 2 keeps the index `0xFFFF` for
/// itself.
pub const MAX_MESH_VERTICES: u32 = 65_535;
/// The most triangles one mesh has: twice its vertices.
pub const MAX_MESH_TRIANGLES: u32 = 131_070;
/// The longest buffer a mesh can have, in bytes: one at both caps. The page refuses a longer
/// message from its sandbox before it looks at it.
pub const MAX_MESH_LEN: usize = crate::mesh_len(MAX_MESH_VERTICES as usize, MAX_MESH_TRIANGLES as usize);

/// The most vertices drawn for one bubble, over all its entities. An entity counts its mesh's
/// vertices even when it shares the build with another, because the merged chunks hold a copy for
/// each.
pub const MAX_BUBBLE_VERTICES: u32 = 131_072;
/// The most triangles drawn for one bubble, over all its entities.
pub const MAX_BUBBLE_TRIANGLES: u32 = 262_144;
/// The most vertices in one chunk of a bubble's merged meshes, for the same reason as
/// [`MAX_MESH_VERTICES`]: a chunk is drawn with 16-bit indices.
pub const MAX_CHUNK_VERTICES: u32 = 65_535;

/// The longest source of a blueprint's module, in bytes.
pub const MAX_MODULE_SOURCE_LEN: usize = 256 * 1024;
/// The most bytes the assets of one blueprint have together. They must fit the engine's memory
/// several times over, as bytes, as text and as parsed JSON.
pub const MAX_BLUEPRINT_ASSETS_LEN: usize = 4 * 1024 * 1024;
/// The most bytes of `console.log` text kept for one build. What is over is cut.
pub const MAX_BUILD_LOG_LEN: usize = 64 * 1024;

/// How many steps one build may take at the host. A step is one poll of QuickJS's interrupt
/// handler, which counts work and not time, so the verdict is the same on every machine.
pub const HOST_BUILD_STEPS: u32 = 4_096;
/// The most memory the engine may hold for one build at the host, in bytes.
pub const HOST_ENGINE_MEMORY_LEN: usize = 64 * 1024 * 1024;
/// The engine's stack for one build at the host, in bytes.
pub const HOST_ENGINE_STACK_LEN: usize = 256 * 1024;

/// How long one build may take at a visitor, in milliseconds. The browser's engine counts
/// nothing, so a clock is the only budget there. It is many times what [`HOST_BUILD_STEPS`] take
/// in a browser, so what passes at the host passes at a visitor.
pub const VISITOR_BUILD_MS: u32 = 500;
/// How long all the builds of one pass over a bubble may take at a visitor, in milliseconds.
pub const VISITOR_PASS_MS: u32 = 4_000;
/// How much sandbox time one host may use at a visitor within any [`VISITOR_HOST_WINDOW_MS`], in
/// milliseconds.
pub const VISITOR_HOST_BUDGET_MS: u32 = 10_000;
/// The length of the window [`VISITOR_HOST_BUDGET_MS`] is counted in, in milliseconds.
pub const VISITOR_HOST_WINDOW_MS: u32 = 60_000;
/// How long a visitor's page runs none of a host's code after it found the mark of a crash
/// during that host's builds, in milliseconds. Memory in the sandbox cannot be capped, so a
/// module can end the tab, and this keeps it from doing so on every reload.
pub const VISITOR_CRASH_SKIP_MS: u32 = 600_000;

/// How far outside its entity's box a vertex may be at the host, in metres. A shape that fills
/// its box is out by float rounding, and that is no fault.
pub const HOST_BOX_SLACK_M: f32 = 0.0005;
/// How far outside its entity's box a vertex may be at a visitor, in metres. It is more than
/// [`HOST_BOX_SLACK_M`] because the two engines differ in the last bits of a sine: with the host
/// the stricter of the two, a folder that passes `validate` is not refused by a visitor.
pub const VISITOR_BOX_SLACK_M: f32 = 0.001;

/// The limits one check runs with: the caps of a mesh, the caps of a bubble and the slack of the
/// box. A host and a visitor differ in the slack alone ([`Limits::host`], [`Limits::visitor`]).
#[derive(Clone, Copy, PartialEq, Debug)]
pub struct Limits {
    /// The most vertices one mesh has.
    pub mesh_vertices: u32,
    /// The most triangles one mesh has.
    pub mesh_triangles: u32,
    /// The most vertices drawn for one bubble.
    pub bubble_vertices: u32,
    /// The most triangles drawn for one bubble.
    pub bubble_triangles: u32,
    /// The most vertices in one merged chunk. No more than [`MAX_CHUNK_VERTICES`] can be drawn.
    pub chunk_vertices: u32,
    /// How far outside its entity's box a vertex may be, in metres.
    pub box_slack_m: f32,
}

impl Limits {
    /// The limits `mv-bot validate` and a hosting client check with.
    pub const fn host() -> Self {
        Self { box_slack_m: HOST_BOX_SLACK_M, ..Self::visitor() }
    }

    /// The limits a visitor checks with.
    pub const fn visitor() -> Self {
        Self {
            mesh_vertices: MAX_MESH_VERTICES,
            mesh_triangles: MAX_MESH_TRIANGLES,
            bubble_vertices: MAX_BUBBLE_VERTICES,
            bubble_triangles: MAX_BUBBLE_TRIANGLES,
            chunk_vertices: MAX_CHUNK_VERTICES,
            box_slack_m: VISITOR_BOX_SLACK_M,
        }
    }
}
