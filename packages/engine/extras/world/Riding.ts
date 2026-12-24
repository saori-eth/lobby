// How somebody goes on a mount: by code of their own (`ride.js`, ../avatar/MountRides has the first ones), which their
// page alone runs, behind a wall (../../sandbox/rides). This is the page's end of it, and the body's law while they ride.
//
// THE TWO KEEP TOGETHER BY WHAT EACH CHANGED. In every fixed step the page tells the ride what walls, gravity, pushes
// and the mouse did to the velocity and the look since the step before, and takes in what the ride has answered: what
// the ride did to them. An answer is a step late, and each side has done its own at once, so nothing is counted twice
// and nothing swings. The page's word on walls and doors, and on how fast anything goes, comes after the ride's.
//
// Nothing of this is sent. The person's head faces the way the mount does while they ride, so whoever draws them has
// its heading from the pose, and its lean and its slide from that and the speed. How far its front is up shows in where
// the head is (`rearedEye` in ../avatar/Mount), which a pose tells to the millimetre.
import * as THREE from 'three';
import type { MovementInput } from './PlayerBody';

/** The fastest anything goes on the street, in metres a second. */
export const FASTEST = 21.6;
/**
 * How long somebody who comes out of a block back onto it is held back, in seconds: it gathers speed slowly from `RUN`
 * and stops when they let go, or they would be in the block across the lane before they can stop.
 */
const HELD_BACK = 1.5;
const RUN = 6;
const STOP = 12;
/** How far the front of anything goes down and up, in radians. */
export const LOWEST = -0.9;
export const HIGHEST = 1.3;
/** A ride that has left this many steps unanswered, and for this long, is given up. */
const LATE = 25;
const LATE_MS = 700;
/** How far down a ride that flies is told what is under it, in metres. */
const UNDER = 12;

/** A ride that runs. `state` is as ../../sandbox/inside/ride.js has it. */
export interface RideLink { step(state: Float64Array, keys: string[]): void; close(): void }
export type OpenRide = (code: string, heard: { ready(): void; answer(numbers: Float64Array): void; fail(text: string): void }) => RideLink;

/** What of the body it moves (./PlayerBody). */
export interface Ridden {
  velocity: THREE.Vector3;
  readonly at: THREE.Vector3;
  yaw: number;
  pitch: number;
  grounded: boolean;
  flying: boolean;
  toggleFlying(value: boolean): void;
  under(far: number): number;
}

/** An angle as steps leave it, drawn between the last two, and how much of it is in the picture. */
class Turned {
  was = 0;
  is = 0;
  drawn = 0;

  /** What the picture has to turn by to be `alpha` of the way from the step before the last to the last. */
  draw(alpha: number): number {
    const by = THREE.MathUtils.lerp(this.was, this.is, alpha) - this.drawn;
    this.drawn += by;
    return by;
  }

  set(to: number): void {
    this.was = this.is = this.drawn = to;
  }
}

export class Riding {
  /** Whether the ride has loaded and can be got on. */
  ready = false;
  /** Called with why, when a ride did not load, threw or did not answer. It runs no more then. */
  onfail: (text: string) => void = () => {};
  onready: () => void = () => {};

  #link?: RideLink;
  #sent = 0;
  #answered = 0;
  #heardAt = 0;
  #answers: Float64Array[] = [];
  /** The step they got on in, and whether that has not been yet. */
  #since = 0;
  #fresh = true;
  /** Seconds left of being held back. */
  #held = 0;
  /** The velocity and the look as the ride has them. */
  readonly #known = new THREE.Vector3();
  #yaw = 0;
  #pitch = 0;
  readonly #heading = new Turned();
  readonly #lookYaw = new Turned();
  readonly #lookPitch = new Turned();
  readonly #rear = new Turned();
  readonly #wall = new THREE.Vector3();
  /** What is down as of the last tick, and what was at any time since the last step. */
  #down: string[] = [];
  readonly #keys = new Set<string>();
  readonly #by = new THREE.Vector3();

  /** Which way its front is in the picture, in radians to the left of -Z. */
  get heading(): number {
    return this.#heading.drawn;
  }

  /** How far its front is up in the picture, or its back below 0, in radians. */
  get rear(): number {
    return THREE.MathUtils.clamp(this.#rear.drawn, LOWEST, HIGHEST);
  }

  /** Runs this code from now on. `open` is ../../sandbox/rides, or a test's own. */
  use(code: string, open: OpenRide): void {
    this.close();
    const link = open(code, {
      ready: () => {
        this.ready = true;
        this.onready();
      },
      answer: (numbers) => {
        this.#answered += 1;
        this.#heardAt = performance.now();
        if (numbers[0] >= this.#since) this.#answers.push(numbers);
      },
      fail: (text) => this.#fail(text),
    });
    this.#link = link;
  }

  close(): void {
    this.#link?.close();
    this.#link = undefined;
    this.ready = false;
    this.#sent = this.#answered = 0;
    this.#answers = [];
  }

  #fail(text: string): void {
    this.close();
    this.onfail(text);
  }

  /** Somebody gets on who looks along `yaw`, `out` of a block or anywhere else. */
  mount(yaw: number, out = false): void {
    this.#fresh = true;
    this.#since = this.#sent;
    this.#answers = [];
    this.#held = out ? HELD_BACK : 0;
    this.#heading.set(yaw);
    this.#lookYaw.set(0);
    this.#lookPitch.set(0);
    this.#rear.set(0);
    this.#wall.set(0, 0, 0);
    this.#down = [];
    this.#keys.clear();
  }

  /** What is down in this tick, in which there may be no step or several. A press shorter than a step counts in the next. */
  press(keys: Iterable<string>): void {
    this.#down = [...keys];
    for (const code of this.#down) this.#keys.add(code);
  }

  /** The body met something whose way out is `normal`, which the ride hears of in the next step. */
  met(normal: THREE.Vector3): void {
    if (Math.abs(normal.y) < 0.5) this.#wall.copy(normal);
  }

  /** One fixed step: takes in what the ride has answered, and asks for the next. */
  step(delta: number, input: MovementInput, body: Ridden): void {
    if (!this.#link) return;
    if (this.#answered === this.#sent) this.#heardAt = performance.now();
    else if (this.#sent - this.#answered > LATE && performance.now() - this.#heardAt > LATE_MS) return this.#fail('It took too long to answer.');
    const { velocity } = body;
    const [heading, lookYaw, lookPitch, rear] = [this.#heading, this.#lookYaw, this.#lookPitch, this.#rear];
    // The look without what of the ride's own turning is in the picture: what the mouse did.
    const yaw = body.yaw - lookYaw.drawn, pitch = body.pitch - lookPitch.drawn;
    const fresh = this.#fresh;
    const changed = this.#by.copy(velocity);
    if (!fresh) changed.sub(this.#known);
    const { at } = body;
    const wall = this.#wall;
    const state = Float64Array.of(this.#sent, delta, Number(fresh), at.x, at.y, at.z, changed.x, changed.y, changed.z, fresh ? yaw : yaw - this.#yaw, fresh ? pitch : pitch - this.#pitch,
      Number(body.grounded), wall.x, wall.y, wall.z, input.x, -input.z, input.boost, Number(input.lift > 0 || this.#keys.has('Space')), Number(input.crouch), body.grounded ? 0 : body.under(UNDER));
    this.#known.copy(velocity);
    this.#yaw = yaw;
    this.#pitch = pitch;
    for (const turned of [heading, lookYaw, lookPitch, rear]) turned.was = turned.is;
    for (const [, x, y, z, turn, lookBy, tiltBy, rears, fly] of this.#answers) {
      this.#known.x += x;
      this.#known.y += y;
      this.#known.z += z;
      heading.is += turn;
      lookYaw.is += lookBy;
      lookPitch.is += tiltBy;
      rear.is += rears;
      body.toggleFlying(fly === 1);
    }
    this.#answers = [];
    // Until the ride says whether it flies, they do not fall.
    if (fresh) body.toggleFlying(true);
    velocity.copy(this.#known);
    this.#hold(delta, input, velocity);
    this.#fresh = false;
    this.#sent += 1;
    for (const code of this.#down) this.#keys.add(code);
    this.#link.step(state, [...this.#keys]);
    this.#keys.clear();
    wall.set(0, 0, 0);
  }

  /** What the page allows of it. The ride hears of it as it does of a wall. */
  #hold(delta: number, input: MovementInput, velocity: THREE.Vector3): void {
    let most = FASTEST;
    const speed = Math.hypot(velocity.x, velocity.z);
    if (this.#held > 0) {
      this.#held -= delta;
      most = THREE.MathUtils.lerp(RUN, FASTEST, (1 - Math.max(0, this.#held) / HELD_BACK) ** 3);
      if (!input.x && !input.z) most = Math.min(most, Math.max(0, speed - STOP * delta));
    }
    if (speed > most) {
      velocity.x *= most / speed;
      velocity.z *= most / speed;
    }
    // What the sums of the two leave of nothing.
    if (speed < 1e-6) velocity.x = velocity.z = 0;
    velocity.y = Math.min(velocity.y, FASTEST);
  }

  /** Turns the picture to `alpha` of the way from the step before the last to the last. */
  interpolate(alpha: number, body: Ridden): void {
    this.#heading.draw(alpha);
    this.#rear.draw(alpha);
    body.yaw += this.#lookYaw.draw(alpha);
    body.pitch += this.#lookPitch.draw(alpha);
  }
}
