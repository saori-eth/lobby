// The person's body: how it walks, jumps, falls and flies, and where that leads with what is solid in its way
// (../systems/Physics). Whoever steps it says what the person asks for and how fast it may go there.
//
// THE LAW. A thrust against a drag of 10 a second is a velocity that goes towards the one asked for and
// covers all but a 1/e of the difference in a tenth of a second. That is so in the air too, where gravity is
// added, and in flight, where it goes for up and down as well. All of it is worked out in closed form for the
// length of a step, not added up in small ones, so a jump is as high at 30 frames a second as at 144.

import * as THREE from 'three';
import type { Geometry } from '../lib/boxes';
import type { Physics } from '../systems/Physics';

/** A person, in metres: `radius` is how near the middle of them comes to a wall, so that their body and their eye stay out of it. */
export const PLAYER: Geometry = { radius: 0.3, height: 1.8 };

/** What the person asks for. */
export interface MovementInput {
  /** Where to: `x` to the right and `z` backwards, together up to 1. Half of it goes half as fast. */
  x: number;
  z: number;
  /** Up, from -1 to 1. On the ground anything above 0 is a jump. */
  lift: number;
  /** How much of the way to go from the usual speed to the fast one: 0 or 1 from a key, and what lies between from a stick. */
  boost: number;
  /** Whether they crouch, which is slow whatever else they ask for. It means nothing in flight. */
  crouch: boolean;
}

/** How fast a person goes where they are, in metres a second: usually, and with all of `boost`. */
export interface Speeds {
  usual: number;
  fast: number;
}

/** How fast people go on the street, where one glides from block to block, and inside a block, where one walks. */
export const STREET: Speeds = { usual: 8.7, fast: 21.6 };
export const INSIDE: Speeds = { usual: 3, fast: 6 };

const CROUCH_SPEED = 1.15;
/** Per second: how quickly the velocity goes towards the one asked for. */
const DRAG = 10;
const GRAVITY = 20;
export const JUMP_HEIGHT = 1.5;
/** The fastest fall, in metres a second. */
const MAX_FALL = 30;
/** As high as anybody's feet get, in metres. No block is this tall. */
const CEILING = 80;
/** How near the ground is for whoever stands on it, in metres. */
const SKIN = 1e-3;
const DOWN = new THREE.Vector3(0, -1, 0);

export class PlayerBody {
  /** Where the feet are, in the world. */
  readonly position: THREE.Vector3;
  /** In metres a second. */
  readonly velocity = new THREE.Vector3();
  flying = false;
  /** Whether the person stands on something. Nobody does in flight. */
  grounded = false;
  /** Where the person looks, in radians: to the left of -Z, and up. Walking goes by the first and flying by both. */
  yaw = 0;
  pitch = 0;

  readonly #physics: Physics;
  /** The velocity that was asked for in the last step. */
  readonly #asked = new THREE.Vector3();
  // Scratch of `step`, of `ahead` and of `move`.
  readonly #rotation = new THREE.Euler(0, 0, 0, 'YXZ');
  readonly #by = new THREE.Vector3();
  readonly #left = new THREE.Vector3();
  readonly #direction = new THREE.Vector3();

  /** `position` is the body's from now on: it is what moves. */
  constructor(physics: Physics, position = new THREE.Vector3()) {
    this.#physics = physics;
    this.position = position;
  }

  /** Whether there is room for a person with their feet at `position`. */
  canStandAt(position: THREE.Vector3): boolean {
    return !this.#physics.overlap(PLAYER, position);
  }

  /** Starts or stops flying. Whoever starts in a fall is held in the air, and whoever stops falls. */
  toggleFlying(value = !this.flying): void {
    if (this.flying === value) return;
    this.flying = value;
    this.grounded = false;
    if (value) this.velocity.y = 0;
  }

  /** Puts the person somewhere else, with whatever is between here and there, standing still or with a `velocity`. */
  reset(position: THREE.Vector3, velocity?: THREE.Vector3): void {
    this.stop();
    this.grounded = false;
    this.position.copy(position);
    if (velocity) this.velocity.copy(velocity);
  }

  stop(): void {
    this.velocity.set(0, 0, 0);
    this.#asked.set(0, 0, 0);
  }

  /**
   * How far the person gets in `seconds` if they go on asking for what they asked for last and nothing is in
   * the way. What is returned is written over at the next call.
   */
  ahead(seconds: number): THREE.Vector3 {
    const { velocity } = this;
    const by = this.#by.subVectors(velocity, this.#asked).multiplyScalar((1 - Math.exp(-DRAG * seconds)) / DRAG).addScaledVector(this.#asked, seconds);
    if (!this.flying && !this.grounded) {
      const falling = THREE.MathUtils.clamp((velocity.y + MAX_FALL) / GRAVITY, 0, seconds);
      by.y = (velocity.y - (GRAVITY * falling) / 2) * falling - MAX_FALL * (seconds - falling);
    }
    return by;
  }

  /** Moves the person by what they ask for, for `delta` seconds. */
  step(delta: number, input: MovementInput, { usual, fast }: Speeds): void {
    const { velocity, position } = this;
    const asked = this.#asked.set(input.x, 0, input.z).clampLength(0, 1);
    asked.applyEuler(this.#rotation.set(this.flying ? this.pitch : 0, this.yaw, 0));
    if (this.flying && input.lift) {
      asked.y = input.lift;
      asked.clampLength(0, 1);
    }
    // Whoever still rises from a jump is not on the ground they left.
    if (!this.flying) this.grounded = velocity.y <= 0 && this.#physics.sweep(PLAYER, position, DOWN, SKIN) !== undefined;
    if (this.grounded) velocity.y = 0;
    if (this.grounded && input.lift > 0) {
      velocity.y = Math.sqrt(2 * GRAVITY * JUMP_HEIGHT);
      this.grounded = false;
    }
    const speed = THREE.MathUtils.lerp(usual, fast, input.boost);
    asked.multiplyScalar(input.crouch && !this.flying ? Math.min(speed, CROUCH_SPEED) : speed);
    const by = this.ahead(delta);
    const rise = velocity.y;
    velocity.lerp(asked, 1 - Math.exp(-DRAG * delta));
    // It would go on towards nothing for ever.
    if (asked.lengthSq() === 0 && velocity.lengthSq() < 1e-5) velocity.set(0, 0, 0);

    if (!this.flying && !this.grounded) velocity.y = Math.max(-MAX_FALL, rise - GRAVITY * delta);
    const room = Math.max(0, CEILING - position.y);
    if (by.y > room) {
      by.y = room;
      velocity.y = Math.min(0, velocity.y);
    }
    this.move(by);
  }

  /**
   * Goes `by` metres, as far as nothing solid is in the way, and on along whatever is. What `velocity` had
   * into it is gone.
   */
  move(by: THREE.Vector3): void {
    const { position, velocity } = this;
    const left = this.#left.copy(by);
    const direction = this.#direction;
    // What is solid takes away all that is left along one axis, so there are at most three stops.
    for (let length = left.length(); length > 0; length = left.length()) {
      direction.copy(left).divideScalar(length);
      const hit = this.#physics.sweep(PLAYER, position, direction, length);
      if (!hit) return void position.add(left);
      position.addScaledVector(direction, hit.distance);
      left.addScaledVector(direction, -hit.distance).projectOnPlane(hit.normal);
      if (velocity.dot(hit.normal) < 0) velocity.projectOnPlane(hit.normal);
      if (hit.normal.y === 0) continue;
      // To the micrometre: on a roof of 6 m one stands at 6, and not a hair below it and so in the block.
      position.y = Math.round(position.y * 1e6) / 1e6;
      this.grounded = hit.normal.y > 0 && !this.flying;
    }
  }
}
