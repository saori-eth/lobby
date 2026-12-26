// The haze over the street and what the lights of the city do to it: a glow over the roofs in the direction of each, in its colour,
// which makes far buildings stand out against the sky and shows from a long way off where something is going on.
//
// It is a small map of the sky (`LightBaker.haze`), laid out as the sky's own (../world/sky) and made anew as the camera goes on. The
// sky adds it, and the ground and the buildings are seen through more of it the farther off they are: a little at most, for there is no fog
// on the street.

import { float, max, texture, vec3 } from 'three/tsl';
import * as THREE from 'three/webgpu';
import { HORIZON, SKY_DISC } from '../world/sky';
import { HAZE_BEGINS, HAZE_FULL, HAZE_HIDES, HAZE_SIDE, HAZE_THICK, LAMP_HAZE, LAMP_HAZE_THIN } from './lightGrid';

type Vec3 = THREE.Node<'vec3'>;
type Float = THREE.Node<'float'>;

/** How long one map takes to pass into the next, and one step of that, in seconds: they differ by little, and each step is a map to be sent. */
const PASS = 0.8, STEP = 0.1;

/** How fast it thins out going up, in a metre. */
const THIN = 1 / 46;

export class Haze {
  readonly texture: THREE.DataTexture;
  readonly #shown = new Uint8Array(HAZE_SIDE * HAZE_SIDE * 4);
  #from?: Uint8Array;
  #to?: Uint8Array;
  #passed = 0;
  #since = 0;

  /** Until the first map has come it is that of the lamps alone. */
  constructor() {
    for (let i = 0; i < HAZE_SIDE * HAZE_SIDE; i++) {
      const [u, v] = [i % HAZE_SIDE, Math.floor(i / HAZE_SIDE)].map((n) => ((n + 0.5) / HAZE_SIDE - 0.5) * 2 / SKY_DISC);
      const square = u * u + v * v, left = Math.exp(-LAMP_HAZE_THIN * (1 - square) / (1 + square));
      this.#shown.set([...LAMP_HAZE.map((n) => n * left / HAZE_FULL * 255 + 0.5), 255], i * 4);
    }
    this.texture = new THREE.DataTexture(this.#shown, HAZE_SIDE, HAZE_SIDE);
    this.texture.magFilter = this.texture.minFilter = THREE.LinearFilter;
    this.texture.needsUpdate = true;
  }

  /** The haze passes into this map from now on. */
  become(bytes: Uint8Array): void {
    this.#from = this.#shown.slice();
    this.#to = bytes;
    this.#passed = 0;
  }

  update(delta: number): void {
    const from = this.#from, to = this.#to;
    if (!from || !to) return;
    this.#since += delta;
    if (this.#since < STEP) return;
    this.#passed = Math.min(1, this.#passed + this.#since / PASS);
    this.#since = 0;
    for (let i = 0; i < to.length; i++) this.#shown[i] = from[i] + (to[i] - from[i]) * this.#passed + 0.5;
    this.texture.needsUpdate = true;
    if (this.#passed === 1) this.#from = this.#to = undefined;
  }

  /** What the haze adds to the colour of the sky at `uv` of its map (`skyUV`). */
  at(uv: THREE.Node<'vec2'>): Vec3 {
    return texture(this.texture, uv).level(float(0)).rgb.mul(HAZE_FULL) as Vec3;
  }

  /** The colour of the horizon behind a place that is `across` from the eye along the ground, and so many metres `away`. */
  horizon(across: THREE.Node<'vec2'>, away: Float): Vec3 {
    return this.at(across.div(max(away, 0.001)).mul(SKY_DISC / 2).add(0.5)).add(vec3(...HORIZON)) as Vec3;
  }

  /** About what the haze adds to the sky in the direction whose horizon is `horizon`, `up` from it: 0 at the horizon and 1 overhead. The haze of the lamps is just this, and a map of its own need not be looked up. */
  above(horizon: Vec3, up: Float): Vec3 {
    return horizon.sub(vec3(...HORIZON)).mul(up.mul(-LAMP_HAZE_THIN).exp()) as Vec3;
  }

  /** How much of what is so many metres `away` along the ground the haze before it hides. Higher up there is less of it (`thinner`). */
  before(away: Float): Float {
    return away.sub(HAZE_BEGINS).max(0).div(HAZE_THICK).min(HAZE_HIDES) as Float;
  }

  /** What is left of the haze at a height, or as far under the ground as what is mirrored there is over it. */
  thinner(height: Float): Float {
    return height.abs().mul(-THIN).exp() as Float;
  }

  dispose(): void { this.texture.dispose(); }
}
