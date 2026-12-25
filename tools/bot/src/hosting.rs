//! A bot that hosts a block: which box it claims and how long it keeps it.
//!
//! The rules of claiming are the client's and the node's. This only decides what a made-up host
//! asks for.

use std::time::Duration;

use mv_proto::{
    BLOCK_MARGIN_M, BLOCK_MAX_SIDE_CENTRAL_M, BLOCK_MAX_SIDE_M, BlockBounds, DISTRICT_SIZE_M, District, most_height,
};

/// How a bot hosts.
///
/// A hosting bot claims a box around where it stands, with sides and a height picked between the
/// ones below. While the box is refused (the ground is taken) or packed up, the bot keeps walking
/// and tries again from where it has got to.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct HostPlan {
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
        Self { side: [6, 16], height: [3, 10], max_visitors: 16, keep_for: None, packed_for: Duration::from_secs(10) }
    }
}

/// A box of about this size with `at` in the middle, moved as little as it takes to lie inside the
/// district `at` is in, and made smaller if it is larger than may stand there. The result passes
/// [`BlockBounds::check`] anywhere but in the outermost districts of the world.
pub fn bounds_around(at: [f32; 2], size: [u16; 2], height: u16) -> BlockBounds {
    let district = District::at([at[0], 0.0, at[1]]);
    let largest = if district.is_central() { BLOCK_MAX_SIDE_CENTRAL_M } else { BLOCK_MAX_SIDE_M };
    let size = size.map(|side| side.clamp(1, largest));
    let min = [(at[0], district.x, size[0]), (at[1], district.z, size[1])].map(|(middle, district, side)| {
        let edge = i64::from(district) * i64::from(DISTRICT_SIZE_M);
        let lowest = edge + i64::from(BLOCK_MARGIN_M);
        let highest = edge + i64::from(DISTRICT_SIZE_M - BLOCK_MARGIN_M) - i64::from(side);
        let wanted = (f64::from(middle) - f64::from(side) / 2.0).round() as i64;
        wanted.clamp(lowest, highest).clamp(i64::from(i32::MIN), i64::from(i32::MAX)) as i32
    });
    BlockBounds { min, size, height: height.clamp(1, most_height(size)) }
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
    fn a_box_near_the_edge_of_a_district_is_pushed_inside_it() {
        assert_eq!(bounds_around([1.0, 255.5], [10, 10], 4).min, [12, 234]);
        assert_eq!(bounds_around([-1.0, -255.5], [10, 10], 4).min, [-22, -244]);
    }

    #[test]
    fn a_box_too_large_or_of_no_size_is_made_to_fit() {
        let huge = bounds_around([20.0, 20.0], [500, 0], 900);
        assert_eq!(huge, BlockBounds { min: [12, 20], size: [60, 1], height: 500 });
        assert!(huge.check().is_ok());
        let away = bounds_around([300.0, 300.0], [500, 0], 900);
        assert_eq!(away, BlockBounds { min: [268, 300], size: [232, 1], height: 500 });
        assert!(away.check().is_ok());
    }

    #[test]
    fn every_box_is_allowed_and_holds_the_bot_unless_the_margin_is_in_the_way() {
        let mut rng = Rng::new(7);
        for _ in 0..2_000 {
            let at = [rng.between(-900.0, 900.0), rng.between(-900.0, 900.0)];
            let size = [rng.between(1.0, 260.0) as u16, rng.between(1.0, 260.0) as u16];
            let bounds = bounds_around(at, size, 5);
            assert_eq!(bounds.check(), Ok(District::at([at[0], 0.0, at[1]])), "{at:?} {size:?}");
            let from_edge = |value: f32| value.rem_euclid(DISTRICT_SIZE_M as f32);
            let clear = |value: f32| (13.0..243.0).contains(&from_edge(value));
            if clear(at[0]) && clear(at[1]) {
                assert!(bounds.contains([at[0], 1.0, at[1]]), "{at:?} {size:?} {bounds:?}");
            }
        }
    }
}
