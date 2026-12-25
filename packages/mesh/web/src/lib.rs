//! The shared Rust rule compiled for the outside gate.
use mv_mesh::{
    place::{Refusal, place as validate},
    shapes,
};
use wasm_bindgen::prelude::*;

#[wasm_bindgen]
/// Maximum description costs and time budgets.
pub struct Limits {
    /// Full-detail vertex cap.
    #[wasm_bindgen(readonly,js_name=maxMeshVertices)]
    pub vertices: u32,
    /// Full-detail triangle cap.
    #[wasm_bindgen(readonly,js_name=maxMeshTriangles)]
    pub triangles: u32,
    /// Largest possible record stream.
    #[wasm_bindgen(readonly,js_name=maxMeshLen)]
    pub bytes: u32,
    /// Record count.
    #[wasm_bindgen(readonly,js_name=maxShapes)]
    pub shapes: u32,
    /// Distinct outlines of extrusions.
    #[wasm_bindgen(readonly,js_name=maxProfiles)]
    pub profiles: u32,
    /// Host clock.
    #[wasm_bindgen(readonly,js_name=hostOutsideMs)]
    pub host: u32,
    /// Visitor clock.
    #[wasm_bindgen(readonly,js_name=visitorOutsideMs)]
    pub visitor: u32,
}

#[wasm_bindgen]
/// Limits for the authoring tools and gates.
pub fn limits() -> Limits {
    Limits {
        vertices: shapes::MAX_VERTICES,
        triangles: shapes::MAX_TRIANGLES,
        bytes: shapes::MAX_BYTES as u32,
        shapes: shapes::MAX_SHAPES as u32,
        profiles: shapes::MAX_PROFILES as u32,
        host: mv_mesh::HOST_OUTSIDE_MS,
        visitor: mv_mesh::VISITOR_OUTSIDE_MS,
    }
}

#[wasm_bindgen]
/// Validated description and bounds, or a refusal.
pub struct Verdict {
    result: Result<(Option<Vec<u8>>, [f32; 6]), Refusal>,
}
#[wasm_bindgen]
impl Verdict {
    /// The complete description passed.
    #[wasm_bindgen(getter)]
    pub fn ok(&self) -> bool {
        self.result.is_ok()
    }
    /// Stable refusal code.
    #[wasm_bindgen(getter)]
    pub fn code(&self) -> Option<String> {
        self.result.as_ref().err().map(|e| e.code().into())
    }
    /// The violated rule, with the shape that breaks it.
    #[wasm_bindgen(getter)]
    pub fn message(&self) -> Option<String> {
        self.result.as_ref().err().map(|e| e.to_string())
    }
    /// Minimum and maximum XYZ relative to the low corner.
    #[wasm_bindgen(getter)]
    pub fn reach(&self) -> Option<Vec<f32>> {
        self.result.as_ref().ok().map(|(_, reach)| reach.to_vec())
    }
    /// Original checked bytes in floor-centred coordinates, once.
    pub fn take(&mut self) -> Option<Vec<u8>> {
        self.result.as_mut().ok().and_then(|(bytes, _)| bytes.take())
    }
}

#[wasm_bindgen]
/// Identical check for the host, visitor and cache.
pub fn place(vertices: u32, triangles: u32, bytes: &[u8], size: &[u16]) -> Result<Verdict, JsError> {
    let size: [u16; 3] = size.try_into().map_err(|_| JsError::new("expected three sides"))?;
    let result =
        validate(vertices, triangles, bytes, size.map(u32::from)).map(|stats| (Some(bytes.to_vec()), stats.reach));
    Ok(Verdict { result })
}

#[wasm_bindgen(js_name=checkShapes)]
/// Check a local test fixture without declared counts.
pub fn check_shapes(bytes: &[u8], width: u32, height: u32, depth: u32) -> Result<u32, JsValue> {
    shapes::check(bytes, [width, height, depth]).map(|s| s.triangles).map_err(|e| JsValue::from_str(&e.to_string()))
}
