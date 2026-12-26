//! One gate for host and visitor. Only bounded primitive descriptions cross
//! the sandbox. Geometry, shaders and tessellation are owned by the renderer.
pub mod motion;
pub mod place;
pub mod shapes;

/// Host preparation deadline in milliseconds.
pub const HOST_OUTSIDE_MS: u32 = 500;
/// Visitor deadline in milliseconds.
pub const VISITOR_OUTSIDE_MS: u32 = 4000;

#[cfg(test)]
#[path = "tests/shapes.rs"]
mod tests;

#[cfg(test)]
#[path = "tests/motion.rs"]
mod motion_tests;
