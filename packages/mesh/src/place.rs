//! Check both reported costs against the complete description.
pub use crate::shapes::Refusal;
use crate::shapes::{self, Stats};

impl Refusal {
    /// Stable code for the sandbox and validator.
    pub fn code(&self) -> &'static str {
        match self.why {
            "too many vertices" | "wrong vertex count" => "mesh-vertices",
            "too many triangles" | "wrong triangle count" => "mesh-triangles",
            "too many shapes" | "too many profiles" => "mesh-budget",
            "unknown finish"
            | "unknown sheet"
            | "invalid paint"
            | "unknown shape or invalid profile size"
            | "invalid motion"
            | "short motion"
            | "motion is not after the last shape"
            | "a turn of a motion is none"
            | "a motion must not be smaller than nothing, nor brighter than what was drawn"
            | "too many moving groups, or none"
            | "a moving group has no such motion or shapes" => "mesh-kind",
            "profile must be strictly convex"
            | "degenerate beam or cylinder"
            | "every side or radius must be above zero"
            | "its top must be above its bottom" => "mesh-shape",
            "box or ellipsoid outside block"
            | "beam or cylinder outside block"
            | "extrusion outside block"
            | "moves outside block"
            | "invalid block size" => "mesh-outside",
            _ => "mesh-length",
        }
    }
}

/// Recompute costs and bounds before accepting a description.
pub fn place(vertices: u32, triangles: u32, bytes: &[u8], size: [u32; 3]) -> Result<Stats, Refusal> {
    let stats = shapes::check(bytes, size)?;
    if stats.vertices != vertices {
        return Err("wrong vertex count".into());
    }
    if stats.triangles != triangles {
        return Err("wrong triangle count".into());
    }
    Ok(stats)
}
