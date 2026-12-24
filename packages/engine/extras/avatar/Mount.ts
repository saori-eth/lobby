// A mount under its rider. All it does is worked out here from what the avatar on it knows anyway, for everybody alike:
// how far they went, how fast, how they turn and the time. The avatar (./Avatar) steps it, sits on it and holds on to it,
// and ./MountEffects and ./MountSound go by what it finds (`slip`, `load`, `charge`, `kick`).
import * as THREE from 'three';
import { materials } from './AvatarMaterial';
import type { Pose } from './AvatarPose';
import { EYE_HEIGHT, SIDES, foot, lowerLeg, upperLeg, type Side } from './AvatarSkeleton';
import { land } from '../world/relief';
import type { Hold, Lamp, Move, MountDesign } from './MountDesign';
import { MeshWriter } from './AvatarWriter';
import { letGo, share } from './MountMesh';

/** How far the hips come down from where they are on foot, in metres. */
const DOWN = 0.84;
/** Pulled to the side this hard, in metres a second a second, is all of `turn`. */
const FULL_TURN = 20;
/** Pushed ahead or held back this hard is all of `push` or `brake`. */
const FULL_LOAD = 15;
/** This fast is all of `speed`, in metres a second. */
const FULL_SPEED = 21.6;
/** How fast an engine goes on the ground, of how fast it does in the air. */
const IDLE = 0.35;
/** The springs: how quick they are, in radians a second, how soon they are still, and how far a wheel goes on them, in metres. */
const SPRING = 13;
const DAMPING = 0.55;
const TRAVEL = 0.07;
/** One of two wheels that stands leans onto the left foot by this much, in radians, and puts it down this far from the middle, in metres. */
const PROPPED = 0.12;
const FOOT_OUT = 0.31;
/** A slide of this many seconds, at a good angle, has a kick at its end. The bike's own code (./MountRides) has the same. */
const CHARGED = 0.6;
const KICK = 0.55;
/** How far its wheels are from the rider's feet if it has none, and how far to its sides it asks for the land, in metres; and how much it leans over of what the land does there. */
const STANCE = 0.7, BESIDE = 0.45, LEANS = 0.35;
/** How quickly it takes to the way the land goes, a second, and between which heights over it, in metres, it stops to. */
const LIES = 11, LEAVES = [0.25, 3] as const;
/** What one is drawn from until its mesh is there: a triangle without a size, with corners like all others. */
const NOTHING = (() => {
  const writer = new MeshWriter(), at = new THREE.Vector3(), way = new THREE.Vector3(0, 1, 0);
  for (let i = 0; i < 3; i++) writer.add(at, way, 0, 0);
  writer.triangle(0, 1, 2);
  return writer.finish();
})();
const BOUNDS = new THREE.Sphere(new THREE.Vector3(0, 0.7, 0), 2.4);

const { clamp, damp, degToRad, smoothstep } = THREE.MathUtils;
const angles = new THREE.Euler();
const turned = new THREE.Quaternion();
const point = new THREE.Vector3();

/** How high the eyes of a rider are over the feet of somebody who walks there, in metres: more than on foot, or less. */
export const riderEye = (design: MountDesign): number => design.seat.y - DOWN;
/** How high the seat is of a rider whose eyes are at this height, in metres. */
export const seatUnder = (eye: number): number => eye - EYE_HEIGHT + DOWN;

/** What has no wheels turns about a point this high at most, in metres, and always well under the rider's head: that tells how far. */
const MIDDLE = 0.6;
const middle = (design: MountDesign): number => clamp(0.55 * (EYE_HEIGHT + riderEye(design)), 0, MIDDLE);

/** What it turns about as its front (`up`) or its back comes up, a hub if it has wheels: how high it is, and how far behind the rider's feet. */
function pivot(design: MountDesign, up: boolean): [number, number] {
  const { wheels, joints } = design;
  let found: [number, number] | undefined;
  for (const { joint, at } of wheels) {
    const z = at.z + (joint ? joints[joint].z : 0);
    if (!found || (up ? z > found[1] : z < found[1])) found = [at.y + (joint ? joints[joint].y : 0), z];
  }
  return found ?? [middle(design), 0];
}

/**
 * HOW FAR ITS FRONT IS UP IS TOLD BY WHERE THE RIDER'S HEAD IS. It follows from nothing else that others know, and
 * a pose has the head's place anyway: so as the front goes up the eye goes back over the rear wheel, as it does, and
 * `rearOf` finds the angle again. This gives the eye's height and how far behind the feet it is, in metres.
 */
export function rearedEye(design: MountDesign, rear: number, height = EYE_HEIGHT + riderEye(design)): [number, number] {
  const [y, z] = pivot(design, rear > 0), sin = Math.sin(rear), cos = Math.cos(rear);
  return [y + (height - y) * cos + z * sin, z + (height - y) * sin - z * cos];
}

/** How far up the front is (below 0 the back) of one whose eye is this far behind their feet, in radians. */
export function rearOf(design: MountDesign, behind: number): number {
  const [y, z] = pivot(design, behind > 0), up = EYE_HEIGHT + riderEye(design) - y;
  const angle = Math.atan2(z, up) + Math.asin(clamp((behind - z) / Math.hypot(up, z), -1, 1));
  // Less than a pose tells apart is none.
  return Math.abs(angle) < 0.004 ? 0 : clamp(angle, -1, 1.4);
}

export class Mount {
  /** Stands on the ground where the rider is, in the street's scene. */
  readonly object = new THREE.Group();
  readonly design: MountDesign;
  /** The one that its meshes are of: of all who ride the same it is that of the first. */
  readonly shown: MountDesign;
  /** How fast it goes along its front, in metres a second. */
  forward = 0;
  /** How hard it is pushed ahead (above 0) or held back, as its springs feel it: about 1 is all it has. */
  load = 0;
  /** How hard it leans into its turn, from -1 (right) to 1. */
  turn = 0;
  /** How far it goes sideways, from -1 (left) to 1, where 1 is a quarter turn off its way. */
  slide = 0;
  /** How much its back wheel slips, from 0 to 1. */
  slip = 0;
  /** How many seconds it has slid for, and what is left of the kick that a long slide ends in, from 1 to 0. */
  charge = 0;
  kick = 0;
  /** How far its front is up, or below 0 its back, in radians, as its rider has it (`rearOf`). Set it before `advance`. */
  rear = 0;
  /** How much it stands, from 0 to 1. */
  still = 1;
  /** How fast its engine goes: 1 as it hangs in the air, `IDLE` on the ground. And how fast it climbs, in metres a second. */
  revs = IDLE;
  climb = 0;
  readonly #bones: THREE.Bone[];
  readonly #skeleton: THREE.Skeleton;
  readonly #skin: THREE.SkinnedMesh;
  readonly #hubs: number[];
  /** How far ahead of the rider's feet the front wheel stands, and the back one behind them, in metres. */
  readonly #stance: readonly [number, number];
  readonly #spun: number[];
  /** Whether it goes yet. */
  #begun = false;
  #time = Math.random() * 60;
  #distance = 0;
  #engine = Math.random() * 100;
  /** For how many seconds it has not moved. */
  #stood = 1;
  #springing = 0;
  #reared = 0;
  /** How fast the wheel that is up comes down, in radians a second. */
  #falling = 0;

  constructor(design: MountDesign) {
    const { joints, wheels } = this.design = design;
    this.#bones = [...joints, ...wheels].map(() => new THREE.Bone());
    joints.forEach((rest, index) => {
      this.#bones[index].position.copy(rest);
      if (index) this.#bones[0].add(this.#bones[index]);
    });
    for (const { joint, bone, at } of wheels) {
      this.#bones[bone].position.copy(at);
      this.#bones[joint].add(this.#bones[bone]);
    }
    // Leaned first, over the line its wheels stand on, and then pitched.
    this.#bones[0].rotation.order = 'ZXY';
    this.#bones[0].updateMatrixWorld(true);
    this.#hubs = wheels.map(() => 0);
    this.#spun = wheels.map(() => 0);
    this.#skeleton = new THREE.Skeleton(this.#bones);
    const shown = (this.shown = share(design)), { model } = shown, skin = this.#skin = new THREE.SkinnedMesh(!model || model.ready ? shown.geometry : NOTHING, materials.street.custom);
    // It is there as soon as its mesh is.
    if (skin.geometry === NOTHING) void model!.bring().then((there) => { if (there) skin.geometry = shown.geometry; });
    skin.userData.coat = new THREE.Color();
    // The joints are in no scene: only this turns them.
    skin.bindMode = THREE.DetachedBindMode;
    skin.bind(this.#skeleton, new THREE.Matrix4());
    skin.boundingSphere = BOUNDS.clone();
    // The land may have it higher or lower than it stands (../world/relief), and it is by its rider.
    skin.frustumCulled = false;
    skin.userData.stands = 0;
    const along = wheels.map(({ joint, at }) => at.z + (joint ? joints[joint].z : 0));
    this.#stance = [Math.max(0.2, along.length ? -Math.min(...along) : STANCE), Math.max(0.2, along.length ? Math.max(...along) : STANCE)];
    // Turned to its way first, and then up and down with the land and over.
    this.object.rotation.order = 'YXZ';
    this.object.name = 'mount';
    this.object.add(skin);
  }

  /** Moves on by `delta` seconds. `forward`, `strafe` to the right and `velocity` are in metres a second, `turning` in radians a second to the left. */
  advance(delta: number, forward: number, strafe: number, turning: number, velocity: THREE.Vector3): void {
    if (delta <= 0) return;
    const speed = Math.hypot(velocity.x, velocity.z);
    // Somebody may come to be on it who is on their way: it goes and leans as they do at once.
    const soon = this.#begun ? 1 : Infinity;
    if (!this.#begun) this.forward = forward;
    this.#begun = true;
    const pushed = clamp((forward - this.forward) / delta / FULL_LOAD, -1.2, 1.2);
    this.forward = forward;
    this.#time += delta;
    this.#distance += forward * delta;
    this.climb = damp(this.climb, velocity.y, 8 * soon, delta);
    // What hangs in the air is never quite still, so what is for a while stands: on the street or on a roof.
    this.#stood = speed < 0.4 && Math.abs(velocity.y) < 0.012 ? this.#stood + delta : 0;
    const idle = this.#stood > 0.4;
    this.revs = damp(this.revs, idle ? IDLE : clamp(1 + 0.045 * this.climb + 0.25 * Math.abs(this.load) + 0.15 * Math.min(1, speed / FULL_SPEED), 0.75, 1.4), (idle ? 1.5 : 4) * soon, delta);
    this.#engine += this.revs * delta * 10;
    this.turn = damp(this.turn, clamp((turning * forward) / FULL_TURN, -1, 1), 9 * soon, delta);
    this.slide = damp(this.slide, (strafe / Math.max(speed, 0.1)) * smoothstep(speed, 1.5, 5), 12 * soon, delta);
    this.still = damp(this.still, 1 - smoothstep(speed, 0.4, 1.6), 9 * soon, delta);
    // The wheel that was up lands, and the springs take it.
    if (Math.abs(this.rear) > 0.02) this.#falling = Math.max(0, (Math.abs(this.#reared) - Math.abs(this.rear)) / delta);
    else if (this.#falling) {
      this.#springing -= Math.sign(this.#reared) * Math.min(5, this.#falling * 1.6);
      this.#falling = 0;
    }
    this.#reared = this.rear;
    // A spring that a long frame does not blow up.
    for (let left = Math.min(delta, 0.1); left > 0; left -= 1 / 120) {
      const step = Math.min(left, 1 / 120);
      this.#springing += (SPRING * SPRING * (pushed - this.load) - 2 * DAMPING * SPRING * this.#springing) * step;
      this.load += this.#springing * step;
    }
    const sideways = Math.abs(this.slide) * speed;
    // It slips where it slides, where it spins as it sets off, and where it is held back hard.
    this.slip = Math.max(smoothstep(sideways, 1.8, 6), smoothstep(this.load, 0.45, 0.8) * (1 - smoothstep(speed, 2, 7)), smoothstep(-this.load, 0.8, 1.05) * smoothstep(speed, 3, 8));
    this.kick = Math.max(0, this.kick - delta / KICK);
    // The kick comes as it is let go of, before it has quite straightened out.
    const over = Math.abs(this.slide) < 0.21;
    if (this.charge > CHARGED && speed > 6 && (over || this.load > 0.5)) {
      this.kick = 1;
      this.charge = 0;
    } else this.charge = over ? 0 : Math.abs(this.slide) > 0.25 ? this.charge + delta : this.charge;
    this.#hang(delta, speed);
  }

  #hang(delta: number, speed: number): void {
    const { joints, moves, wheels } = this.design;
    const [body] = this.#bones;
    joints.forEach((rest, index) => {
      this.#bones[index].position.copy(rest);
      this.#bones[index].rotation.set(0, 0, 0);
    });
    for (const move of moves) {
      const by = move.amount * this.#drive(move, speed);
      const bone = this.#bones[move.joint];
      if (move.axis === 'lift') bone.position.y += by * 0.001;
      else bone.rotation[move.axis === 'pitch' ? 'x' : move.axis === 'yaw' ? 'y' : 'z'] += degToRad(by);
    }
    // Only what has two wheels leans on its stand.
    if (wheels.length === 2) body.rotation.z += PROPPED * this.still;
    body.rotation.x += this.rear;
    // Where the hubs are as it is pitched. What one of them lacks to stand on the ground its spring gives, and then all of it rises.
    turned.setFromAxisAngle(point.set(1, 0, 0), body.rotation.x);
    // A spring goes along the body, which raises it by less the more it is pitched.
    const upright = Math.max(0.2, Math.cos(body.rotation.x)), travel = TRAVEL * upright;
    let lift = body.position.y;
    wheels.forEach(({ joint, at, radius }, i) => {
      point.copy(at);
      if (joint) point.applyQuaternion(this.#bones[joint].quaternion).add(this.#bones[joint].position);
      this.#hubs[i] = point.applyQuaternion(turned).y - radius;
      lift = Math.max(lift, -this.#hubs[i] - travel);
    });
    // As it leans it stands on the edge of its tread, which is as much lower as the tyre is wide.
    const edge = wheels.reduce((most, { width }) => Math.max(most, width), 0) * 0.4 * Math.abs(Math.sin(body.rotation.z));
    // It turns about the wheel that stays down, which goes on where it was.
    const [height, behind] = pivot(this.design, this.rear > 0);
    body.position.set(0, lift + edge, behind - height * Math.sin(this.rear) - behind * Math.cos(this.rear));
    if (wheels.length) body.position.applyAxisAngle(point.set(0, 0, 1), body.rotation.z);
    else {
      // It hangs in the air, and leans and is pitched about its middle.
      const { x: pitched, z: leaned } = body.rotation;
      body.position.set(height * Math.cos(pitched) * Math.sin(leaned), lift + height * (1 - Math.cos(pitched) * Math.cos(leaned)), body.position.z);
    }
    wheels.forEach(({ joint, bone, at, radius }, i) => {
      const wheel = this.#bones[bone];
      const sprung = clamp(-(this.#hubs[i] + lift) / upright, -TRAVEL, TRAVEL);
      point.set(0, sprung, 0);
      if (joint) point.applyQuaternion(turned.copy(this.#bones[joint].quaternion).invert());
      wheel.position.copy(at).add(point);
      // A wheel that slides goes round slower or faster than the ground goes by.
      const held = this.load < -0.8 ? 1 - this.slip : 1, spins = at.z + joints[joint].z > 0 ? this.slip * (this.load > -0.3 ? 9 : 0) : 0;
      this.#spun[i] -= ((this.forward * held + spins) * delta) / radius;
      wheel.rotation.x = this.#spun[i] % (Math.PI * 2);
    });
    body.updateMatrixWorld(true);
  }

  #drive({ driver }: Move, speed: number): number {
    switch (driver) {
      case 'time': return Math.sin(this.#time * 2.5);
      case 'distance': return this.#distance;
      case 'engine': return this.#engine;
      case 'speed': return clamp((this.forward < 0 ? -speed : speed) / FULL_SPEED, -1, 1);
      // Little of it does next to nothing, and all of it a lot.
      case 'push': return Math.max(0, this.load) ** 2;
      case 'brake': return Math.max(0, -this.load);
      case 'turn': return this.turn;
      case 'slide': return this.slide;
    }
  }

  /**
   * Has it lie on the land, turned `yaw`, and gives how high the land is that it stands on: the straight line between its wheels. It goes up and down with that, and a little over to
   * the side with what is beside it, over a moment, or the foot of a bank would jolt it. That is how it is drawn, and nothing it rides by. In the air it is as on the plain.
   */
  lie(position: THREE.Vector3, yaw: number, delta: number): number {
    const sin = Math.sin(yaw), cos = Math.cos(yaw), [ahead, behind] = this.#stance, { rotation } = this.object;
    const high = (x: number, z: number) => land.at(position.x + x * cos + z * sin, position.z - x * sin + z * cos);
    const front = high(0, -ahead), back = high(0, behind), down = 1 - smoothstep(position.y, ...LEAVES), eases = 1 - Math.exp(-LIES * delta);
    rotation.x += (Math.atan2(front - back, ahead + behind) * down - rotation.x) * eases;
    rotation.z += (Math.atan2(high(BESIDE, 0) - high(-BESIDE, 0), 2 * BESIDE) * LEANS * down - rotation.z) * eases;
    const middle = (front * behind + back * ahead) / (ahead + behind);
    return middle + (land.ride(position.x, position.z, position.y) - middle) * (1 - down);
  }

  /** How high the land is that it stands on, for all of it (../world/relief). */
  set stands(high: number) { this.#skin.userData.stands = high; }
  get stands(): number { return this.#skin.userData.stands as number; }

  place(position: THREE.Vector3, yaw: number, size: number): void {
    this.object.position.copy(position);
    this.object.rotation.y = yaw;
    this.object.scale.setScalar(Math.max(0.01, size));
    this.object.updateMatrixWorld(true);
  }

  /** Where the seat is from the rider's feet, and which way it is turned, in the world, as of the last `place`. */
  seat(offset: THREE.Vector3, rotation: THREE.Quaternion): void {
    const [body] = this.#bones, { quaternion } = this.object;
    offset.copy(this.design.seat).applyMatrix4(body.matrixWorld).applyQuaternion(quaternion);
    rotation.copy(quaternion).multiply(body.quaternion);
  }

  /** Where this side of `hold` is, in the world, as of the last `place`. */
  #held(hold: Hold, side: Side, out: THREE.Vector3): THREE.Vector3 {
    return out.copy(hold.at).setX(hold.at.x * side).applyMatrix4(this.#bones[hold.joint].matrixWorld).applyMatrix4(this.object.matrixWorld);
  }

  /** Where the rider's hand on this side goes and which way it points, in the world, if there is anything to hold on to. */
  grip(side: Side, out: THREE.Vector3, rotation: THREE.Quaternion): boolean {
    const { hands } = this.design;
    if (!hands) return false;
    this.#held(hands, side, out);
    this.#bones[hands.joint].matrixWorld.decompose(point, rotation, scale);
    rotation.premultiply(this.object.quaternion);
    return true;
  }

  /** Where the rider's ankle on this side goes, in the world: on its peg, or of what has two wheels the left one on the ground while they stand. */
  peg(side: Side, out: THREE.Vector3): boolean {
    const { feet, seat } = this.design;
    if (!feet) return false;
    this.#held(feet, side, out);
    if (side < 0 && this.still > 0.01 && this.design.wheels.length === 2) out.lerp(point.set(-FOOT_OUT, 0.08, seat.z - 0.16).applyMatrix4(this.object.matrixWorld), smoothstep(this.still, 0.3, 1));
    return true;
  }

  /** The middle of a wheel's tread on the ground under it, in the world. Says whether the wheel is on the ground. */
  touches(index: number, out: THREE.Vector3): boolean {
    const { bone, radius } = this.design.wheels[index];
    out.set(0, 0, 0).applyMatrix4(this.#bones[bone].matrixWorld);
    const up = out.y - radius * Math.cos(this.#bones[0].rotation.z);
    // It leans over the edge of its tread.
    out.set(out.x + radius * Math.sin(this.#bones[0].rotation.z), 0, out.z).applyMatrix4(this.object.matrixWorld);
    return up < 0.06;
  }

  /** Where a lamp is, in the world. */
  shines(lamp: Lamp, out: THREE.Vector3): THREE.Vector3 {
    return out.copy(lamp.at).applyMatrix4(this.#bones[lamp.joint].matrixWorld).applyMatrix4(this.object.matrixWorld);
  }

  /**
   * How the rider holds themselves: astride, lower the faster they go, and off to the inside of a turn. Over it come the
   * joints that the file sets, and then their hands and feet go to what they hold (./Avatar).
   */
  pose(out: Pose): Pose {
    const fast = clamp(Math.abs(this.forward) / FULL_SPEED, 0, 1) * (1 - Math.abs(this.slide)) * (1 - Math.min(1, Math.abs(this.rear))), inside = this.turn;
    out.moveHips(-0.09 * inside, -DOWN, 0.05 * Math.max(0, this.load));
    out.set('hips', 0, 0, 0).set('spine', -0.28 - 0.3 * fast + 0.12 * Math.max(0, -this.load) - (this.rear > 0 ? 0.4 : 0.3) * this.rear, 0.1 * inside, 0.1 * inside).set('chest', -0.2 - 0.16 * fast, 0, 0.1 * inside);
    for (const side of SIDES) out.set(upperLeg(side), 1.1, 0, 0.3 * side).set(lowerLeg(side), -1.4).set(foot(side), 0.1);
    for (const [joint, x, y, z] of this.design.held) out.setRotation(joint, turned.setFromEuler(angles.set(x, y, z, 'XYZ')));
    return out;
  }

  /** Which way the knee on this side points, in the axes of the rider's body: out, to the inside of a turn. */
  knee(side: Side, out: THREE.Vector3): THREE.Vector3 {
    return out.set(side * (0.22 + 1.1 * Math.max(0, -this.turn * side) + 0.25 * this.still), 0.25, -1);
  }

  /** The rider's eye over the seat, in metres. */
  get eye(): number {
    return EYE_HEIGHT - DOWN;
  }

  /** What it is drawn from now. */
  get geometry(): THREE.BufferGeometry {
    return this.#skin.geometry;
  }

  /** Where its joints are from where they rest, in the axes of `object`: what ./MountBatches draws it by while its own mesh is hidden. */
  matrices(): Float32Array {
    this.#skeleton.update();
    return this.#skeleton.boneMatrices!;
  }

  /** Gives up what the renderer made for it. `ClientMounts` takes it out of the scene. */
  dispose(): void {
    this.#skin.dispose();
    this.#skeleton.dispose();
    letGo(this.design);
  }
}

const scale = new THREE.Vector3();
