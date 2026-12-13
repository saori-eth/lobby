//! How a bot moves, and the pose it shows while it does.
//!
//! A [`Mover`] holds where the bot stands and steps it forward in fixed slices of time. It reads no
//! clock and its only randomness is a small generator seeded by the caller, so the same seed walks
//! the same path.

use mv_proto::{Pose, Transform};

/// How high above the avatar's position its head is, in metres.
pub const HEAD_HEIGHT: f32 = 1.7;

/// How high above the avatar's position its hands hang, in metres.
const HAND_HEIGHT: f32 = 1.0;

/// How far to each side of the avatar's position its hands hang, in metres.
const HAND_SPREAD: f32 = 0.25;

/// How a bot moves over the ground. Points are `[x, z]` in metres.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Movement {
    /// Stand at a point. A bot that is elsewhere jumps there.
    Stand {
        /// Where to stand.
        at: [f32; 2],
    },
    /// Walk to one random point after another inside a square. A bot outside the square walks into
    /// it; a bot that starts with this movement starts at a random point inside.
    RandomWalk {
        /// The middle of the square.
        center: [f32; 2],
        /// The length of the square's sides in metres.
        size: f32,
        /// Walking speed in metres per second. At 0 the bot stands where it is.
        speed: f32,
    },
    /// Walk in a straight line to a point and stand there. A bot that starts with this movement
    /// starts at the point.
    WalkTo {
        /// Where to walk to.
        to: [f32; 2],
        /// Walking speed in metres per second.
        speed: f32,
    },
}

/// A small deterministic random number generator (SplitMix64). Not for secrets.
#[derive(Clone, Debug)]
pub struct Rng(u64);

impl Rng {
    /// A generator that gives the same numbers for the same seed.
    pub fn new(seed: u64) -> Self {
        Self(seed)
    }

    /// The next 64 random bits.
    pub fn next_u64(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9e37_79b9_7f4a_7c15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
        z ^ (z >> 31)
    }

    /// A number from 0 up to, but not including, 1.
    pub fn unit(&mut self) -> f32 {
        (self.next_u64() >> 40) as f32 / (1u64 << 24) as f32
    }

    /// A number between `low` and `high`.
    pub fn between(&mut self, low: f32, high: f32) -> f32 {
        low + (high - low) * self.unit()
    }
}

/// One bot's place in the world and the movement it follows.
#[derive(Clone, Debug)]
pub struct Mover {
    movement: Movement,
    rng: Rng,
    /// Where the avatar stands, `[x, z]`.
    at: [f32; 2],
    /// Where a random walk is heading.
    target: [f32; 2],
    /// Metres per second over the last step, `[x, z]`.
    velocity: [f32; 2],
    /// The direction the avatar faces, as an angle around the up axis in radians. Kept while
    /// standing so that a bot does not snap back to a default direction when it stops.
    facing: f32,
}

impl Mover {
    /// A bot at the start of `movement`.
    pub fn new(movement: Movement, seed: u64) -> Self {
        let mut rng = Rng::new(seed);
        let at = match movement {
            Movement::Stand { at } => at,
            Movement::RandomWalk { center, size, .. } => point_in_square(&mut rng, center, size),
            Movement::WalkTo { to, .. } => to,
        };
        let facing = rng.between(0.0, std::f32::consts::TAU);
        Self { movement, rng, at, target: at, velocity: [0.0; 2], facing }
    }

    /// Changes how the bot moves from now on. See [`Movement`] for what each does to a bot that is
    /// somewhere else.
    pub fn set(&mut self, movement: Movement) {
        self.movement = movement;
        // A random walk picks its first target on the next step.
        self.target = self.at;
    }

    /// Where the avatar stands, `[x, z]`.
    pub fn at(&self) -> [f32; 2] {
        self.at
    }

    /// Moves the bot forward by `seconds` and returns its pose afterwards.
    pub fn step(&mut self, seconds: f32) -> Pose {
        let before = self.at;
        match self.movement {
            Movement::Stand { at } => self.at = at,
            Movement::WalkTo { to, speed } => {
                self.walk_towards(to, speed * seconds);
            }
            Movement::RandomWalk { center, size, speed } => {
                let mut left = (speed * seconds).max(0.0);
                // Arriving uses up part of the step; the rest goes towards the next target. The
                // count is bounded so that a square of no size cannot hold the loop.
                for _ in 0..4 {
                    if left <= 0.0 {
                        break;
                    }
                    if self.at == self.target {
                        self.target = point_in_square(&mut self.rng, center, size);
                    }
                    left = self.walk_towards(self.target, left);
                }
            }
        }
        let moved = [self.at[0] - before[0], self.at[1] - before[1]];
        // A jump is not a speed anybody should extrapolate from.
        let jumped = matches!(self.movement, Movement::Stand { .. });
        self.velocity = if seconds > 0.0 && !jumped { [moved[0] / seconds, moved[1] / seconds] } else { [0.0; 2] };
        if self.velocity != [0.0; 2] {
            self.facing = self.velocity[0].atan2(self.velocity[1]);
        }
        self.pose()
    }

    /// The avatar's pose where it stands now: head above the position, hands at its sides.
    pub fn pose(&self) -> Pose {
        let [x, z] = self.at;
        let (sin, cos) = self.facing.sin_cos();
        // Facing along `[sin, cos]` on the ground; `[cos, -sin]` is to its side.
        let rotation = [0.0, (self.facing / 2.0).sin(), 0.0, (self.facing / 2.0).cos()];
        let hand = |side: f32| Transform {
            position: [x + side * HAND_SPREAD * cos, HAND_HEIGHT, z - side * HAND_SPREAD * sin],
            rotation,
        };
        Pose {
            position: [x, 0.0, z],
            velocity: [self.velocity[0], 0.0, self.velocity[1]],
            head: Transform { position: [x, HEAD_HEIGHT, z], rotation },
            left_hand: Some(hand(-1.0)),
            right_hand: Some(hand(1.0)),
        }
    }

    /// Walks up to `distance` metres towards `to` and returns how much of the distance is left
    /// over after arriving.
    fn walk_towards(&mut self, to: [f32; 2], distance: f32) -> f32 {
        let gap = [to[0] - self.at[0], to[1] - self.at[1]];
        let length = (gap[0] * gap[0] + gap[1] * gap[1]).sqrt();
        if distance.is_nan() || distance <= 0.0 || !length.is_finite() {
            return 0.0;
        }
        if length <= distance {
            self.at = to;
            return distance - length;
        }
        self.at = [self.at[0] + gap[0] / length * distance, self.at[1] + gap[1] / length * distance];
        0.0
    }
}

/// A random point in the square around `center` with sides of `size` metres.
fn point_in_square(rng: &mut Rng, center: [f32; 2], size: f32) -> [f32; 2] {
    let half = size.abs() / 2.0;
    [center[0] + rng.between(-half, half), center[1] + rng.between(-half, half)]
}

#[cfg(test)]
mod tests {
    use super::*;

    fn length(v: [f32; 3]) -> f32 {
        (v[0] * v[0] + v[1] * v[1] + v[2] * v[2]).sqrt()
    }

    #[test]
    fn a_standing_bot_stays_put_with_its_head_above_it() {
        let mut mover = Mover::new(Movement::Stand { at: [3.0, -4.0] }, 1);
        for _ in 0..10 {
            let pose = mover.step(0.1);
            assert_eq!(pose.position, [3.0, 0.0, -4.0]);
            assert_eq!(pose.velocity, [0.0; 3]);
            assert_eq!(pose.head.position, [3.0, HEAD_HEIGHT, -4.0]);
        }
    }

    #[test]
    fn a_random_walk_stays_in_its_square_and_moves_at_its_speed() {
        let (center, size, speed) = ([100.0, -50.0], 20.0, 1.5);
        let mut mover = Mover::new(Movement::RandomWalk { center, size, speed }, 7);
        let mut travelled = 0.0;
        let mut last = mover.at();
        for _ in 0..2_000 {
            let pose = mover.step(0.1);
            let [x, z] = mover.at();
            assert!((x - center[0]).abs() <= size / 2.0 + 1e-3 && (z - center[1]).abs() <= size / 2.0 + 1e-3);
            assert!(length(pose.velocity) <= speed * 1.001, "velocity {:?}", pose.velocity);
            travelled += ((x - last[0]).powi(2) + (z - last[1]).powi(2)).sqrt();
            last = [x, z];
        }
        // 200 seconds at 1.5 m/s. Turning a corner within a step shortens the straight-line distance a little.
        assert!((280.0..=300.5).contains(&travelled), "travelled {travelled} m");
    }

    #[test]
    fn the_same_seed_walks_the_same_path_and_another_seed_a_different_one() {
        let movement = Movement::RandomWalk { center: [0.0, 0.0], size: 50.0, speed: 2.0 };
        let path = |seed| {
            let mut mover = Mover::new(movement, seed);
            (0..100).map(|_| mover.step(0.1).position).collect::<Vec<_>>()
        };
        assert_eq!(path(5), path(5));
        assert_ne!(path(5), path(6));
    }

    #[test]
    fn walking_to_a_point_arrives_and_stands_there() {
        let mut mover = Mover::new(Movement::Stand { at: [0.0, 0.0] }, 1);
        mover.step(0.1);
        mover.set(Movement::WalkTo { to: [10.0, 0.0], speed: 20.0 });
        let first = mover.step(0.1);
        assert_eq!(first.position, [2.0, 0.0, 0.0]);
        assert_eq!(first.velocity, [20.0, 0.0, 0.0]);
        for _ in 0..10 {
            mover.step(0.1);
        }
        let pose = mover.step(0.1);
        assert_eq!(pose.position, [10.0, 0.0, 0.0]);
        assert_eq!(pose.velocity, [0.0; 3]);
    }

    #[test]
    fn a_pose_is_plausible_while_walking() {
        let mut mover = Mover::new(Movement::RandomWalk { center: [0.0, 0.0], size: 30.0, speed: 1.4 }, 3);
        for _ in 0..300 {
            let pose = mover.step(0.1);
            let rotation = pose.head.rotation;
            let norm = rotation.iter().map(|part| part * part).sum::<f32>().sqrt();
            assert!((norm - 1.0).abs() < 1e-4, "the head's rotation is a unit quaternion");
            assert_eq!(pose.head.position[1] - pose.position[1], HEAD_HEIGHT);
            for hand in [pose.left_hand.unwrap(), pose.right_hand.unwrap()] {
                let reach = length([
                    hand.position[0] - pose.position[0],
                    hand.position[1] - pose.head.position[1],
                    hand.position[2] - pose.position[2],
                ]);
                assert!(reach < 1.0, "a hand is within arm's reach of the head");
            }
            assert!(pose.position.iter().chain(&pose.velocity).all(|part| part.is_finite()));
        }
    }

    #[test]
    fn a_square_of_no_size_and_a_speed_of_nothing_do_no_harm() {
        let mut still = Mover::new(Movement::RandomWalk { center: [1.0, 2.0], size: 0.0, speed: 3.0 }, 9);
        assert_eq!(still.step(0.1).position, [1.0, 0.0, 2.0]);
        let mut slow = Mover::new(Movement::RandomWalk { center: [0.0, 0.0], size: 10.0, speed: 0.0 }, 9);
        let start = slow.at();
        assert_eq!(slow.step(0.1).position, [start[0], 0.0, start[1]]);
        let mut odd = Mover::new(Movement::WalkTo { to: [f32::NAN, 0.0], speed: 1.0 }, 9);
        odd.set(Movement::WalkTo { to: [f32::INFINITY, 0.0], speed: 1.0 });
        odd.step(0.1);
    }
}
