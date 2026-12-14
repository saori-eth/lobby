//! A bot that hosts a block: which box it claims and how long it keeps it.
//!
//! The rules of claiming are the client's and the node's. This only decides what a made-up host
//! asks for.

use std::time::Duration;

use mv_proto::{BLOCK_MARGIN_M, BLOCK_MAX_HEIGHT_M, BlockBounds, CELL_SIZE_M, Cell};

/// How a bot hosts.
///
/// A hosting bot claims a box around where it stands. While the box is refused (the ground is
/// taken) or packed up, the bot keeps walking and tries again from where it has got to.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct HostPlan {
    /// The box to claim, for a host that knows where its block goes. `None` claims a box around
    /// where the bot stands, with sides and a height picked between the ones below.
    pub place: Option<BlockBounds>,
    /// The shortest and the longest side of the box, in metres. Each side is picked between them.
    pub side: [u16; 2],
    /// The lowest and the highest the box may stand, in metres.
    pub height: [u16; 2],
    /// The most visitors the bot says it will serve.
    pub max_visitors: u16,
    /// How long the bot keeps a block before it packs it up, give or take a quarter. `None`
    /// keeps it for good.
    pub keep_for: Option<Duration>,
    /// How long the bot waits before it claims again, after packing up or after a refusal.
    pub packed_for: Duration,
}

impl Default for HostPlan {
    /// Boxes 6 to 16 m on a side and 3 to 10 m high for 16 visitors, kept for good, with ten
    /// seconds between attempts.
    fn default() -> Self {
        Self {
            place: None,
            side: [6, 16],
            height: [3, 10],
            max_visitors: 16,
            keep_for: None,
            packed_for: Duration::from_secs(10),
        }
    }
}

/// A box of about this size with `at` in the middle, moved as little as it takes to lie inside the
/// cell `at` is in, and made smaller if it is larger than a cell allows. The result passes
/// [`BlockBounds::check`] anywhere but in the outermost cells of the world.
pub fn bounds_around(at: [f32; 2], size: [u16; 2], height: u16) -> BlockBounds {
    let largest = (CELL_SIZE_M - 2 * BLOCK_MARGIN_M) as u16;
    let size = size.map(|side| side.clamp(1, largest));
    let cell = Cell::at([at[0], 0.0, at[1]]);
    let min = [(at[0], cell.x, size[0]), (at[1], cell.z, size[1])].map(|(middle, cell, side)| {
        let edge = i64::from(cell) * i64::from(CELL_SIZE_M);
        let lowest = edge + i64::from(BLOCK_MARGIN_M);
        let highest = edge + i64::from(CELL_SIZE_M - BLOCK_MARGIN_M) - i64::from(side);
        let wanted = (f64::from(middle) - f64::from(side) / 2.0).round() as i64;
        wanted.clamp(lowest, highest).clamp(i64::from(i32::MIN), i64::from(i32::MAX)) as i32
    });
    BlockBounds { min, size, height: height.clamp(1, BLOCK_MAX_HEIGHT_M) }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::movement::Rng;

    #[test]
    fn a_box_in_open_ground_has_the_bot_in_the_middle() {
        let bounds = bounds_around([30.0, -30.0], [10, 6], 4);
        assert_eq!(bounds, BlockBounds { min: [25, -33], size: [10, 6], height: 4 });
        assert!(bounds.check().is_ok());
    }

    #[test]
    fn a_box_near_the_edge_of_a_cell_is_pushed_inside_it() {
        assert_eq!(bounds_around([1.0, 63.5], [10, 10], 4).min, [2, 52]);
        assert_eq!(bounds_around([-1.0, -63.5], [10, 10], 4).min, [-12, -62]);
    }

    #[test]
    fn a_box_too_large_or_of_no_size_is_made_to_fit() {
        let huge = bounds_around([10.0, 10.0], [500, 0], 900);
        assert_eq!(huge, BlockBounds { min: [2, 10], size: [60, 1], height: 64 });
        assert!(huge.check().is_ok());
    }

    #[test]
    fn every_box_is_allowed_and_holds_the_bot_unless_the_margin_is_in_the_way() {
        let mut rng = Rng::new(7);
        for _ in 0..2_000 {
            let at = [rng.between(-500.0, 500.0), rng.between(-500.0, 500.0)];
            let size = [rng.between(1.0, 70.0) as u16, rng.between(1.0, 70.0) as u16];
            let bounds = bounds_around(at, size, 5);
            assert_eq!(bounds.check(), Ok(Cell::at([at[0], 0.0, at[1]])), "{at:?} {size:?}");
            let from_edge = |value: f32| value.rem_euclid(CELL_SIZE_M as f32);
            let clear = |value: f32| (3.0..61.0).contains(&from_edge(value));
            if clear(at[0]) && clear(at[1]) {
                assert!(bounds.contains([at[0], 1.0, at[1]]), "{at:?} {size:?} {bounds:?}");
            }
        }
    }
}
