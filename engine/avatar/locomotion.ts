// How a person gets about, as weights that ease: an avatar is never in one pose and then in another.
//
// A pose says where somebody's feet are and nothing of how they got there, so whoever has them above the
// ground is in the air, whether they jump, fall or fly.

import { MathUtils } from 'three';

/** How fast the weights follow, per second. */
const EASE = 12;
/** Feet no higher than this stand on something: the height of a step, in metres. */
const STEP = 0.1;

const ease = (weight: number, on: boolean, delta: number): number => {
  const eased = MathUtils.damp(weight, Number(on), EASE, delta);
  // It would never quite arrive, and a pose of no weight is not worth working out.
  return Math.abs(Number(on) - eased) < 0.001 ? Number(on) : eased;
};

export class Locomotion {
  /** How much the body hangs from its head: 0 on its feet, 1 gliding over the street or in the air. */
  floating = 0;
  /** How much of it is in the air. */
  airborne = 0;

  /**
   * Takes the weights on by `delta` seconds, or all the way if that is Infinity. `street` is whether people
   * glide here, and `above` how far the feet are from the ground, in metres.
   */
  advance(delta: number, street: boolean, above: number): void {
    const air = above > STEP;
    this.floating = ease(this.floating, street || air, delta);
    this.airborne = ease(this.airborne, air, delta);
  }
}
