//! The mesh rule compiled for the browser.
//!
//! This is `mv-mesh` behind a JavaScript-shaped surface and nothing more: the build key, the check
//! that places a mesh, the merger and the limits. The page's own worker holds it. That worker is
//! trusted and never runs a blueprint's code: it takes the bytes a sandboxed build posted, asks
//! here whether they are a mesh, and hands the page the merged chunks.
//!
//! Every check runs with a visitor's limits (`mv_mesh::Limits::visitor`). The verdicts and the
//! bytes are the ones the native build gives, since `mv-mesh` uses no arithmetic that differs
//! between the two.
//!
//! # An entity as numbers
//!
//! Where a function takes an entity it takes 11 floats ([`ENTITY_FLOATS`]), as the page's `Scene`
//! has them: `position` (3), `rotation` (4, a quaternion `[x, y, z, w]`), `scale` (1), `size` (3).
//!
//! # A mesh as bytes
//!
//! A mesh crosses as its two counts and one buffer, in the shape the `mv-mesh` docs give. A
//! buffer that goes in is copied into this module's memory as it crosses, and one that comes out
//! is copied once into a `Uint8Array` of its own, whose `buffer` the worker can move to the page.

use mv_mesh::{Limits as MeshLimits, RawMesh};
use mv_proto::Entity;
use wasm_bindgen::prelude::*;

/// How many floats an entity crosses as. See *An entity as numbers*.
pub const ENTITY_FLOATS: usize = 11;

/// Every limit of `mv-mesh` the page reads, under the names it has there. Times are milliseconds,
/// lengths bytes and the slack metres.
#[wasm_bindgen]
#[derive(Clone, Copy)]
pub struct Limits {
    /// `mv_mesh::MAX_MESH_VERTICES`.
    #[wasm_bindgen(readonly, js_name = maxMeshVertices)]
    pub max_mesh_vertices: u32,
    /// `mv_mesh::MAX_MESH_TRIANGLES`.
    #[wasm_bindgen(readonly, js_name = maxMeshTriangles)]
    pub max_mesh_triangles: u32,
    /// `mv_mesh::MAX_MESH_LEN`: the longest buffer a build may post.
    #[wasm_bindgen(readonly, js_name = maxMeshLen)]
    pub max_mesh_len: u32,
    /// `mv_mesh::MAX_BUBBLE_VERTICES`.
    #[wasm_bindgen(readonly, js_name = maxBubbleVertices)]
    pub max_bubble_vertices: u32,
    /// `mv_mesh::MAX_BUBBLE_TRIANGLES`.
    #[wasm_bindgen(readonly, js_name = maxBubbleTriangles)]
    pub max_bubble_triangles: u32,
    /// `mv_mesh::MAX_CHUNK_VERTICES`.
    #[wasm_bindgen(readonly, js_name = maxChunkVertices)]
    pub max_chunk_vertices: u32,
    /// `mv_mesh::MAX_MODULE_SOURCE_LEN`.
    #[wasm_bindgen(readonly, js_name = maxModuleSourceLen)]
    pub max_module_source_len: u32,
    /// `mv_mesh::MAX_BLUEPRINT_ASSETS_LEN`.
    #[wasm_bindgen(readonly, js_name = maxBlueprintAssetsLen)]
    pub max_blueprint_assets_len: u32,
    /// `mv_mesh::MAX_BUILD_LOG_LEN`.
    #[wasm_bindgen(readonly, js_name = maxBuildLogLen)]
    pub max_build_log_len: u32,
    /// `mv_mesh::VISITOR_BUILD_MS`.
    #[wasm_bindgen(readonly, js_name = buildMs)]
    pub build_ms: u32,
    /// `mv_mesh::VISITOR_PASS_MS`.
    #[wasm_bindgen(readonly, js_name = passMs)]
    pub pass_ms: u32,
    /// `mv_mesh::VISITOR_HOST_BUDGET_MS`.
    #[wasm_bindgen(readonly, js_name = hostBudgetMs)]
    pub host_budget_ms: u32,
    /// `mv_mesh::VISITOR_HOST_WINDOW_MS`.
    #[wasm_bindgen(readonly, js_name = hostWindowMs)]
    pub host_window_ms: u32,
    /// `mv_mesh::VISITOR_CRASH_SKIP_MS`.
    #[wasm_bindgen(readonly, js_name = crashSkipMs)]
    pub crash_skip_ms: u32,
    /// `mv_mesh::VISITOR_BOX_SLACK_M`.
    #[wasm_bindgen(readonly, js_name = boxSlackM)]
    pub box_slack_m: f32,
    /// `mv_mesh::CONTRACT_VERSION`.
    #[wasm_bindgen(readonly, js_name = contractVersion)]
    pub contract_version: u32,
}

/// The limits a visitor keeps.
#[wasm_bindgen]
pub fn limits() -> Limits {
    Limits {
        max_mesh_vertices: mv_mesh::MAX_MESH_VERTICES,
        max_mesh_triangles: mv_mesh::MAX_MESH_TRIANGLES,
        max_mesh_len: mv_mesh::MAX_MESH_LEN as u32,
        max_bubble_vertices: mv_mesh::MAX_BUBBLE_VERTICES,
        max_bubble_triangles: mv_mesh::MAX_BUBBLE_TRIANGLES,
        max_chunk_vertices: mv_mesh::MAX_CHUNK_VERTICES,
        max_module_source_len: mv_mesh::MAX_MODULE_SOURCE_LEN as u32,
        max_blueprint_assets_len: mv_mesh::MAX_BLUEPRINT_ASSETS_LEN as u32,
        max_build_log_len: mv_mesh::MAX_BUILD_LOG_LEN as u32,
        build_ms: mv_mesh::VISITOR_BUILD_MS,
        pass_ms: mv_mesh::VISITOR_PASS_MS,
        host_budget_ms: mv_mesh::VISITOR_HOST_BUDGET_MS,
        host_window_ms: mv_mesh::VISITOR_HOST_WINDOW_MS,
        crash_skip_ms: mv_mesh::VISITOR_CRASH_SKIP_MS,
        box_slack_m: mv_mesh::VISITOR_BOX_SLACK_M,
        contract_version: mv_mesh::CONTRACT_VERSION,
    }
}

/// The size a module is handed for an entity (`mv_mesh::handed_size`): three floats, from the
/// three of `size` and the entity's `scale`. It is the `size` of a build's job and of
/// [`build_key`].
#[wasm_bindgen(js_name = handedSize)]
pub fn handed_size(size: &[f32], scale: f32) -> Result<Vec<f32>, JsError> {
    let size: [f32; 3] = size.try_into().map_err(|_| JsError::new("a size is 3 numbers"))?;
    Ok(mv_mesh::handed_size(size, scale).to_vec())
}

/// The key of a build (`mv_mesh::build_key`), as its 32 bytes: the `seed` of a build's job.
///
/// `module` is the name of the blob that holds the module's source and `assets` the names of the
/// blueprint's other blobs in the manifest's order, each as 64 hex digits, as the page's `Scene`
/// names blobs. `params` is the entity's bytes and `size` what [`handed_size`] gives.
#[wasm_bindgen(js_name = buildKey)]
pub fn build_key(module: &str, assets: Vec<String>, params: &[u8], size: &[f32]) -> Result<Vec<u8>, JsError> {
    let name = || JsError::new("a blob's name is 64 hex digits");
    let module = unhex(module).ok_or_else(name)?;
    let assets = assets.iter().map(|asset| unhex(asset)).collect::<Option<Vec<_>>>().ok_or_else(name)?;
    let size: [f32; 3] = size.try_into().map_err(|_| JsError::new("a size is 3 numbers"))?;
    Ok(mv_mesh::build_key(&module, &assets, params, size).to_vec())
}

/// What the check says of one mesh (`mv_mesh::place`).
#[wasm_bindgen]
pub struct Verdict {
    /// The placed mesh, until it is taken, or why there is none.
    result: Result<Option<mv_mesh::Placed>, mv_mesh::Refusal>,
}

impl Verdict {
    fn of(result: Result<Option<mv_mesh::Placed>, mv_mesh::Refusal>) -> Self {
        Self { result }
    }
}

#[wasm_bindgen]
impl Verdict {
    /// Whether the mesh passed.
    #[wasm_bindgen(getter)]
    pub fn ok(&self) -> bool {
        self.result.is_ok()
    }

    /// The fixed name of the rule the mesh broke (`mv_mesh::Refusal::code`), or nothing if it
    /// passed.
    #[wasm_bindgen(getter)]
    pub fn code(&self) -> Option<String> {
        self.result.as_ref().err().map(|refusal| refusal.code().to_owned())
    }

    /// One sentence that says which rule the mesh broke, at which vertex, where that is and by
    /// how much, or nothing if it passed.
    #[wasm_bindgen(getter)]
    pub fn message(&self) -> Option<String> {
        self.result.as_ref().err().map(ToString::to_string)
    }

    /// The placed mesh's buffer, in the bubble's frame, given away: a second call gives nothing.
    /// Nothing too if the mesh did not pass, or if the verdict came from [`Bubble::place`], which
    /// keeps the mesh.
    pub fn take(&mut self) -> Option<Vec<u8>> {
        self.result.as_mut().ok().and_then(Option::take).map(mv_mesh::Placed::into_bytes)
    }
}

/// Checks a mesh a build handed over and moves it into its bubble's frame (`mv_mesh::place`, with
/// a visitor's limits). `entity` is the 11 floats of *An entity as numbers*; anything else is
/// the caller's fault and throws.
#[wasm_bindgen]
pub fn place(vertices: u32, triangles: u32, bytes: &[u8], entity: &[f32]) -> Result<Verdict, JsError> {
    let entity = entity_from_floats(entity).ok_or_else(not_an_entity)?;
    let result = mv_mesh::place(RawMesh { vertices, triangles, bytes }, &entity, &MeshLimits::visitor());
    Ok(Verdict::of(result.map(Some)))
}

/// The placed meshes of one bubble and their merged chunks (`mv_mesh::Bubble`, with a visitor's
/// limits). The meshes stay in this module's memory, so a mesh is copied out only as part of a
/// chunk.
#[wasm_bindgen]
pub struct Bubble {
    inner: mv_mesh::Bubble,
}

impl Default for Bubble {
    fn default() -> Self {
        Self::new()
    }
}

#[wasm_bindgen]
impl Bubble {
    /// A bubble with no meshes.
    #[wasm_bindgen(constructor)]
    pub fn new() -> Bubble {
        Bubble { inner: mv_mesh::Bubble::new(MeshLimits::visitor()) }
    }

    /// Checks and places the mesh of the entity with this id, as [`place`] does, and keeps it if
    /// it passed, in place of the one the entity had. A mesh that did not pass changes nothing:
    /// the entity keeps the mesh it had until it is removed. Nothing is merged until
    /// [`merge`](Bubble::merge).
    pub fn place(
        &mut self,
        id: u32,
        vertices: u32,
        triangles: u32,
        bytes: &[u8],
        entity: &[f32],
    ) -> Result<Verdict, JsError> {
        let entity = entity_from_floats(entity).ok_or_else(not_an_entity)?;
        let result = mv_mesh::place(RawMesh { vertices, triangles, bytes }, &entity, &MeshLimits::visitor());
        Ok(Verdict::of(result.map(|placed| {
            self.inner.put(id, placed);
            None
        })))
    }

    /// Forgets the entity with this id. An id the bubble does not hold is no fault.
    pub fn remove(&mut self, id: u32) {
        self.inner.remove(id);
    }

    /// Works out the bubble's budget and its chunks again and says what changed since the last
    /// call (`mv_mesh::Bubble::merge`).
    pub fn merge(&mut self) -> Merged {
        Merged { inner: self.inner.merge() }
    }
}

/// What one [`Bubble::merge`] changed (`mv_mesh::Merged`).
#[wasm_bindgen]
pub struct Merged {
    inner: mv_mesh::Merged,
}

#[wasm_bindgen]
impl Merged {
    /// The ids of every entity that is over the bubble's budget now, in ascending order.
    #[wasm_bindgen(getter)]
    pub fn over(&self) -> Vec<u32> {
        self.inner.over.clone()
    }

    /// The ids among `over` that would fit now, but whose meshes the bubble let go of: place them
    /// again.
    #[wasm_bindgen(getter)]
    pub fn again(&self) -> Vec<u32> {
        self.inner.again.clone()
    }

    /// How many chunks changed. The methods below take a place in that list, counted from 0.
    #[wasm_bindgen(getter)]
    pub fn chunks(&self) -> u32 {
        self.inner.chunks.len() as u32
    }

    /// The number of a changed chunk within its bubble: the `index` of the page's `chunk` call.
    pub fn index(&self, at: u32) -> Option<u32> {
        self.inner.chunks.get(at as usize).map(|chunk| chunk.index)
    }

    /// How many vertices a changed chunk has now.
    pub fn vertices(&self, at: u32) -> Option<u32> {
        self.inner.chunks.get(at as usize).map(|chunk| chunk.vertices)
    }

    /// How many triangles a changed chunk has now.
    pub fn triangles(&self, at: u32) -> Option<u32> {
        self.inner.chunks.get(at as usize).map(|chunk| chunk.triangles)
    }

    /// A changed chunk's buffer, given away: a second call gives nothing. Nothing too if the
    /// chunk is empty now.
    pub fn take(&mut self, at: u32) -> Option<Vec<u8>> {
        self.inner.chunks.get_mut(at as usize).and_then(|chunk| chunk.bytes.take())
    }
}

/// The entity a mesh is placed for, from its 11 floats. Only what `mv_mesh::place` reads is
/// filled in.
fn entity_from_floats(floats: &[f32]) -> Option<Entity> {
    let f: [f32; ENTITY_FLOATS] = floats.try_into().ok()?;
    Some(Entity {
        id: 0,
        blueprint: 0,
        position: [f[0], f[1], f[2]],
        rotation: [f[3], f[4], f[5], f[6]],
        scale: f[7],
        size: [f[8], f[9], f[10]],
        params: Vec::new(),
    })
}

fn not_an_entity() -> JsError {
    JsError::new("an entity is 11 numbers")
}

/// The 32 bytes that 64 hex digits spell.
fn unhex(hex: &str) -> Option<[u8; 32]> {
    let hex = hex.as_bytes();
    if hex.len() != 64 {
        return None;
    }
    let digit = |byte: u8| char::from(byte).to_digit(16).map(|value| value as u8);
    let mut out = [0; 32];
    for (byte, pair) in out.iter_mut().zip(hex.as_chunks::<2>().0) {
        *byte = digit(pair[0])? << 4 | digit(pair[1])?;
    }
    Some(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_entity_is_read_from_its_eleven_floats_in_the_order_the_docs_give() {
        let floats = [1.0, 2.0, 3.0, 0.1, 0.2, 0.3, 0.9, 1.5, 4.0, 5.0, 6.0];
        let entity = entity_from_floats(&floats).expect("eleven floats");
        assert_eq!(entity.position, [1.0, 2.0, 3.0]);
        assert_eq!(entity.rotation, [0.1, 0.2, 0.3, 0.9]);
        assert_eq!(entity.scale, 1.5);
        assert_eq!(entity.size, [4.0, 5.0, 6.0]);
        assert!(entity_from_floats(&floats[..10]).is_none());
        assert!(entity_from_floats(&[floats.as_slice(), &[0.0]].concat()).is_none());
    }

    #[test]
    fn a_name_is_read_from_exactly_64_hex_digits() {
        let name = "00ff".repeat(16);
        assert_eq!(unhex(&name), Some([0, 255].repeat(16).try_into().unwrap()));
        assert_eq!(unhex(&name.to_uppercase()), unhex(&name));
        assert_eq!(unhex(&name[..62]), None);
        assert_eq!(unhex(&format!("{name}00")), None);
        assert_eq!(unhex(&name.replace('f', "g")), None);
        assert_eq!(unhex(&"é".repeat(32)), None);
    }
}
