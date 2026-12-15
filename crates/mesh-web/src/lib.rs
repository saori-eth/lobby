//! The mesh rule compiled for the browser.
//!
//! This is `mv-mesh` behind a JavaScript-shaped surface and nothing more: the limits, and the
//! check that places the mesh of a block's outside. Whoever takes a mesh from a program holds it:
//! the gate between a page and the sandbox a program runs in, and a host's check of a folder. It
//! never runs a program's code. It is handed the bytes a program gave, asks here whether they are
//! a mesh, and passes on what [`place`] made of them.
//!
//! The verdicts and the bytes are the ones the native build gives, since `mv-mesh` uses no
//! arithmetic that differs between the two (`tests/same-as-native.mjs` holds the two builds to
//! that).
//!
//! # A mesh as bytes
//!
//! A mesh crosses as its two counts and one buffer, in the shape the `mv-mesh` docs give. A
//! buffer that goes in is copied into this module's memory as it crosses, and one that comes out
//! is copied once into a `Uint8Array` of its own, whose `buffer` its holder can move on.

use mv_mesh::{Limits as MeshLimits, Placed, RawMesh, Refusal};
use wasm_bindgen::prelude::*;

/// Every limit of `mv-mesh`, under the names it has there. Times are milliseconds, lengths bytes
/// and the slacks metres.
#[wasm_bindgen]
#[derive(Clone, Copy, PartialEq, Debug)]
pub struct Limits {
    /// `mv_mesh::MAX_MESH_VERTICES`.
    #[wasm_bindgen(readonly, js_name = maxMeshVertices)]
    pub max_mesh_vertices: u32,
    /// `mv_mesh::MAX_MESH_TRIANGLES`.
    #[wasm_bindgen(readonly, js_name = maxMeshTriangles)]
    pub max_mesh_triangles: u32,
    /// `mv_mesh::MAX_MESH_LEN`: the longest buffer a mesh can have.
    #[wasm_bindgen(readonly, js_name = maxMeshLen)]
    pub max_mesh_len: u32,
    /// `mv_mesh::HOST_OUTSIDE_MS`.
    #[wasm_bindgen(readonly, js_name = hostOutsideMs)]
    pub host_outside_ms: u32,
    /// `mv_mesh::VISITOR_OUTSIDE_MS`.
    #[wasm_bindgen(readonly, js_name = visitorOutsideMs)]
    pub visitor_outside_ms: u32,
    /// `mv_mesh::HOST_BOX_SLACK_M`.
    #[wasm_bindgen(readonly, js_name = hostBoxSlackM)]
    pub host_box_slack_m: f32,
    /// `mv_mesh::VISITOR_BOX_SLACK_M`.
    #[wasm_bindgen(readonly, js_name = visitorBoxSlackM)]
    pub visitor_box_slack_m: f32,
}

/// The limits on the mesh of a block's outside, a host's and a visitor's.
#[wasm_bindgen]
pub fn limits() -> Limits {
    Limits {
        max_mesh_vertices: mv_mesh::MAX_MESH_VERTICES,
        max_mesh_triangles: mv_mesh::MAX_MESH_TRIANGLES,
        max_mesh_len: mv_mesh::MAX_MESH_LEN as u32,
        host_outside_ms: mv_mesh::HOST_OUTSIDE_MS,
        visitor_outside_ms: mv_mesh::VISITOR_OUTSIDE_MS,
        host_box_slack_m: mv_mesh::HOST_BOX_SLACK_M,
        visitor_box_slack_m: mv_mesh::VISITOR_BOX_SLACK_M,
    }
}

/// What the check says of one mesh (`mv_mesh::place`).
#[wasm_bindgen]
pub struct Verdict {
    /// The placed mesh's buffer until it is taken and how far the mesh reaches, or why there is
    /// neither.
    result: Result<(Option<Vec<u8>>, [f32; 6]), Refusal>,
}

impl Verdict {
    fn of(result: Result<Placed, Refusal>) -> Self {
        let kept = |placed: Placed| {
            let [low, high] = placed.reach();
            (Some(placed.into_bytes()), [low[0], low[1], low[2], high[0], high[1], high[2]])
        };
        Self { result: result.map(kept) }
    }
}

#[wasm_bindgen]
impl Verdict {
    /// Whether the mesh passed.
    #[wasm_bindgen(getter)]
    pub fn ok(&self) -> bool {
        self.result.is_ok()
    }

    /// The fixed name of the rule the mesh broke (`mv_mesh::Refusal::code`): `mesh-vertices`,
    /// `mesh-triangles`, `mesh-length`, `mesh-not-finite`, `mesh-kind`, `mesh-index` or
    /// `mesh-outside`. Nothing if it passed.
    #[wasm_bindgen(getter)]
    pub fn code(&self) -> Option<String> {
        self.result.as_ref().err().map(|refusal| refusal.code().to_owned())
    }

    /// One sentence that says which rule the mesh broke, at which vertex, where the program
    /// drew that and by how much it is out, or nothing if it passed.
    #[wasm_bindgen(getter)]
    pub fn message(&self) -> Option<String> {
        self.result.as_ref().err().map(ToString::to_string)
    }

    /// How far the placed mesh reaches (`mv_mesh::Placed::reach`), as six numbers: the x, y and
    /// z of the lowest corner of the box around its vertices and then of the highest, in metres
    /// in the block's corner frame. Six zeros for a mesh of no vertices, and nothing if the mesh
    /// did not pass.
    #[wasm_bindgen(getter)]
    pub fn reach(&self) -> Option<Vec<f32>> {
        self.result.as_ref().ok().map(|(_, reach)| reach.to_vec())
    }

    /// The placed mesh's buffer, in the block's corner frame, given away: a second call gives
    /// nothing. Nothing too if the mesh did not pass. Its counts are the ones [`place`] was
    /// given.
    pub fn take(&mut self) -> Option<Vec<u8>> {
        self.result.as_mut().ok().and_then(|(bytes, _)| bytes.take())
    }
}

/// Checks the mesh a program handed over as its block's outside and moves it into the block's
/// corner frame (`mv_mesh::place`).
///
/// `size` is the block's box as its manifest declares it, three whole numbers of metres along x,
/// y and z. `host` says whose limits the check runs with: `true` for a host's
/// (`mv_mesh::Limits::host`), which allow less slack outside the box, and `false` for a
/// visitor's (`mv_mesh::Limits::visitor`).
///
/// A mesh that breaks a rule is no error: the [`Verdict`] says which. A `size` that is not
/// three numbers is the caller's fault and throws.
#[wasm_bindgen]
pub fn place(vertices: u32, triangles: u32, bytes: &[u8], size: &[u16], host: bool) -> Result<Verdict, JsError> {
    let size = box_of(size).ok_or_else(|| JsError::new("a size is 3 whole numbers"))?;
    Ok(check(vertices, triangles, bytes, size, host))
}

/// [`place`] with a size that is one.
fn check(vertices: u32, triangles: u32, bytes: &[u8], size: [u16; 3], host: bool) -> Verdict {
    let limits = if host { MeshLimits::host() } else { MeshLimits::visitor() };
    Verdict::of(mv_mesh::place(RawMesh { vertices, triangles, bytes }, size, &limits))
}

/// The box these numbers say, if there are three of them.
fn box_of(size: &[u16]) -> Option<[u16; 3]> {
    size.try_into().ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// One matte vertex that faces up, here in the program's frame.
    fn one_vertex(at: [f32; 3]) -> Vec<u8> {
        let mut bytes: Vec<u8> = at.iter().flat_map(|value| value.to_le_bytes()).collect();
        bytes.extend([0, 127, 0, 0, 9, 9, 9, 128]);
        bytes
    }

    #[test]
    fn a_size_is_three_numbers() {
        assert_eq!(box_of(&[4, 3, 4]), Some([4, 3, 4]));
        assert_eq!(box_of(&[4, 3]), None);
        assert_eq!(box_of(&[4, 3, 4, 1]), None);
        assert_eq!(box_of(&[]), None);
    }

    #[test]
    fn a_mesh_that_passes_gives_its_bytes_once_and_how_far_it_reaches() {
        let mut verdict = check(1, 0, &one_vertex([1.0, 2.0, -1.5]), [4, 3, 4], false);
        assert!(verdict.ok());
        assert_eq!((verdict.code(), verdict.message()), (None, None));
        assert_eq!(verdict.reach(), Some(vec![3.0, 2.0, 0.5, 3.0, 2.0, 0.5]));
        assert_eq!(verdict.take(), Some(one_vertex([3.0, 2.0, 0.5])));
        assert_eq!(verdict.take(), None);
        // What was taken is gone, and the rest of the verdict stands.
        assert!(verdict.ok());
        assert_eq!(verdict.reach(), Some(vec![3.0, 2.0, 0.5, 3.0, 2.0, 0.5]));
    }

    #[test]
    fn a_mesh_that_is_refused_gives_the_code_and_the_sentence_and_nothing_else() {
        let mut verdict = check(1, 0, &one_vertex([2.01, 1.0, 0.0]), [4, 3, 4], false);
        assert!(!verdict.ok());
        assert_eq!(verdict.code().as_deref(), Some("mesh-outside"));
        let message = verdict.message().expect("a refusal says why");
        assert!(message.starts_with("vertex 0, drawn at [2.0100, 1.0000, 0.0000], is 0.0100 m beyond the high face"));
        assert_eq!((verdict.reach(), verdict.take()), (None, None));
    }

    #[test]
    fn a_host_allows_less_slack_than_a_visitor() {
        let bytes = one_vertex([2.0008, 1.0, 0.0]);
        assert!(check(1, 0, &bytes, [4, 3, 4], false).ok());
        assert_eq!(check(1, 0, &bytes, [4, 3, 4], true).code().as_deref(), Some("mesh-outside"));
    }

    #[test]
    fn the_limits_are_the_ones_of_the_rule() {
        let limits = limits();
        assert_eq!(
            (limits.max_mesh_vertices, limits.max_mesh_triangles, limits.max_mesh_len),
            (65_535, 131_070, 2_097_120)
        );
        assert_eq!((limits.host_outside_ms, limits.visitor_outside_ms), (500, 4_000));
        assert_eq!((limits.host_box_slack_m, limits.visitor_box_slack_m), (0.0005, 0.001));
    }
}
