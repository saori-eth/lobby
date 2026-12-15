//! Every limit on the mesh of a block's outside, in one place.
//!
//! All of them are provisional: none was measured on a headset yet. A limit that is enforced
//! elsewhere (by the clock of whoever runs the program) is still named here, so that the host's
//! report, the page and the contract's text quote one number.

/// The most vertices a mesh has. An index is 16 bits, and WebGL 2 keeps the index `0xFFFF` for
/// itself.
pub const MAX_MESH_VERTICES: u32 = 65_535;
/// The most triangles a mesh has: twice its vertices.
pub const MAX_MESH_TRIANGLES: u32 = 131_070;
/// The longest buffer a mesh can have, in bytes: one at both caps, which is 2,097,120. Whoever
/// takes a mesh from a program refuses a longer buffer before looking at it.
pub const MAX_MESH_LEN: usize = crate::mesh_len(MAX_MESH_VERTICES as usize, MAX_MESH_TRIANGLES as usize);

/// How long a program may take to hand over its outside at the host, in milliseconds: from when
/// it is started until the mesh is there, with the loading of its files.
pub const HOST_OUTSIDE_MS: u32 = 500;
/// How long a program may take to hand over its outside at a visitor, in milliseconds. It is
/// eight times [`HOST_OUTSIDE_MS`], because a visitor's machine may be a phone where the host's
/// is not, so that what passes at the host passes at a visitor.
pub const VISITOR_OUTSIDE_MS: u32 = 4_000;

/// How far outside its block's box a vertex may be at the host, in metres. A shape that fills
/// the box is out by float rounding, and that is no fault.
pub const HOST_BOX_SLACK_M: f32 = 0.0005;
/// How far outside its block's box a vertex may be at a visitor, in metres. It is more than
/// [`HOST_BOX_SLACK_M`] because two machines can differ in the last bits of a sine: with the
/// host the stricter of the two, a mesh that passes at the host is not refused by a visitor.
pub const VISITOR_BOX_SLACK_M: f32 = 0.001;

/// The limits one check runs with: the caps of a mesh and the slack of the box. A host and a
/// visitor differ in the slack alone ([`Limits::host`], [`Limits::visitor`]).
#[derive(Clone, Copy, PartialEq, Debug)]
pub struct Limits {
    /// The most vertices the mesh has.
    pub mesh_vertices: u32,
    /// The most triangles the mesh has.
    pub mesh_triangles: u32,
    /// How far outside the block's box a vertex may be, in metres.
    pub box_slack_m: f32,
}

impl Limits {
    /// The limits a host checks with, before it serves a program.
    pub const fn host() -> Self {
        Self { box_slack_m: HOST_BOX_SLACK_M, ..Self::visitor() }
    }

    /// The limits a visitor checks with.
    pub const fn visitor() -> Self {
        Self { mesh_vertices: MAX_MESH_VERTICES, mesh_triangles: MAX_MESH_TRIANGLES, box_slack_m: VISITOR_BOX_SLACK_M }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_limits_are_the_ones_the_contract_quotes() {
        assert_eq!((MAX_MESH_VERTICES, MAX_MESH_TRIANGLES, MAX_MESH_LEN), (65_535, 131_070, 2_097_120));
        assert_eq!((HOST_OUTSIDE_MS, VISITOR_OUTSIDE_MS), (500, 4_000));
        assert_eq!((HOST_BOX_SLACK_M, VISITOR_BOX_SLACK_M), (0.0005, 0.001));
    }

    #[test]
    fn a_host_and_a_visitor_differ_in_the_slack_alone_and_the_host_is_the_stricter() {
        let (host, visitor) = (Limits::host(), Limits::visitor());
        assert_eq!(Limits { box_slack_m: visitor.box_slack_m, ..host }, visitor);
        assert!(host.box_slack_m < visitor.box_slack_m);
        assert_eq!((visitor.mesh_vertices, visitor.mesh_triangles), (MAX_MESH_VERTICES, MAX_MESH_TRIANGLES));
    }
}
