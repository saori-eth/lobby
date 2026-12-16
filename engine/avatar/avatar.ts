// The same pose drives the humanoid skin or the ghost's particle emitters.
//
// The shared rig walks inside blocks. Outdoors and in the air its head leads, with the
// other joints swinging below it. Both poses support tracked hands and layers, and the
// avatar eases from one into the other (./locomotion).

import * as THREE from 'three';
import { animations, type Animation, type Motion } from './animations';
import { buildBase } from './base';
import { Ghost, GHOST_SCALE } from './ghost';
import { FloatMotion } from './float';
import { reach, setWorldQuaternion } from './ik';
import { Locomotion } from './locomotion';
import { AURA_HEAD, materials } from './material';
import { Pose } from './pose';
import { JOINT, SIDES, createRig, measure, foot, hand, lowerArm, lowerLeg, upperArm, upperLeg, type Rig, type Side } from './skeleton';

/** Where a tracked thing is, in the world. */
export interface Tracked {
  position: THREE.Vector3;
  rotation: THREE.Quaternion;
}

/** What is known of the person this frame. */
export interface Drive {
  /** Where their feet are: on the ground, which is at 0, or above it. */
  position: THREE.Vector3;
  head: Tracked;
  /** Each hand, if it is tracked. */
  left: Tracked | null;
  right: Tracked | null;
}

// A local preview choice shared by the player and peers in this tab.
export const useGhost = new URLSearchParams(location.search).get('avatar') !== 'humanoid';
/** How far above the ground a person's shadow is gone, in metres. */
const SHADOW_HEIGHT = 8;
const DOWN = new THREE.Vector3(0, -1, 0);
const ARM = { 1: new THREE.Vector3(1, 0, 0), [-1]: new THREE.Vector3(-1, 0, 0) } as Record<Side, THREE.Vector3>;
/** Turns a hand from the T-pose, where its fingers point sideways, to pointing where a tracked hand points (−Z). */
const GRIP = {
  1: new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI / 2),
  [-1]: new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), -Math.PI / 2),
} as Record<Side, THREE.Quaternion>;
const IDENTITY = new THREE.Quaternion();

const whole = new Pose();
const moving = new Pose();
const faster = new Pose();
const euler = new THREE.Euler();
const step = new THREE.Vector3();
const headStep = new THREE.Vector3();
const forwards = new THREE.Vector3();
const rightwards = new THREE.Vector3();
const pole = new THREE.Vector3();
const quaternion = new THREE.Quaternion();
const relative = new THREE.Quaternion();
const ankles = [new THREE.Vector3(), new THREE.Vector3()];
const soles = [new THREE.Quaternion(), new THREE.Quaternion()];

const smoothstep = (x: number, from: number, to: number) => THREE.MathUtils.smoothstep(x, from, to);

export class Avatar {
  /** Add this to the scene. */
  readonly object: THREE.Group;
  private readonly rig: Rig;
  private readonly contact: THREE.Mesh;
  private readonly aura: THREE.Mesh;
  private readonly mesh: THREE.Mesh;
  private readonly seed: number;
  private readonly ghost: Ghost | null;
  private readonly float: FloatMotion;
  private readonly locomotion = new Locomotion();
  private readonly last = new THREE.Vector3();
  private readonly lastHead = new THREE.Vector3();
  private readonly velocity = new THREE.Vector3();
  private yaw = 0;
  private time = 0;
  private phase = 0;
  private started = false;
  private layer: { animation: Animation; since: number; weight: number; until: number } | null = null;

  /** `tint` is the person's colour, as 0xRRGGBB; `seed` sets their animations apart in time from other people's. */
  constructor(tint: number, seed: number) {
    if (useGhost) {
      this.rig = createRig(measure());
      this.ghost = new Ghost(tint);
      this.mesh = this.ghost.points;
    } else {
      this.ghost = null;
      const base = buildBase(tint);
      this.rig = createRig(base.measure);
      const mesh = new THREE.SkinnedMesh(base.geometry, materials.street.body);
      mesh.bind(this.rig.skeleton);
      mesh.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0.9, 0), 1.7);
      mesh.boundingBox = new THREE.Box3(new THREE.Vector3(-1.7, -0.8, -1.7), new THREE.Vector3(1.7, 2.6, 1.7));
      this.mesh = mesh;
    }
    this.float = new FloatMotion(this.rig.measure);
    this.object = this.rig.root;
    this.seed = seed;

    this.contact = new THREE.Mesh(new THREE.PlaneGeometry(1.4, 1.4).rotateX(-Math.PI / 2), materials.street.contact);
    const scale = this.ghost ? GHOST_SCALE : 1;
    this.contact.scale.setScalar(scale);
    this.contact.userData.tint = new THREE.Color(tint);
    this.contact.userData.strength = 1;
    this.aura = new THREE.Mesh(new THREE.PlaneGeometry(1.28, 2.2), materials.street.aura);
    this.aura.userData.scale = scale;
    this.aura.userData.tint = this.contact.userData.tint;
    this.aura.name = 'spirit aura';
    this.rig.bones.spine.add(this.aura);
    this.object.add(this.mesh, this.contact);
    this.object.visible = false; // until it is first told where it is
  }

  /**
   * Has the avatar drawn as the street draws people, which it is from the start, or as they are drawn
   * `inside` a block (see ./inside). What the renderer made for it is given up: the two are drawn in
   * different scenes, and it would keep that for the one the avatar left.
   */
  stand(where: 'street' | 'inside'): void {
    for (const part of [this.mesh, this.contact, this.aura]) part.dispose();
    if (this.ghost) this.ghost.stand(where);
    else this.mesh.material = materials[where].body;
    this.contact.material = materials[where].contact;
    this.aura.material = materials[where].aura;
  }

  /** Hangs the avatar under `parent`, and has it drawn as that asks (`stand`). */
  hang(parent: THREE.Object3D, where: 'street' | 'inside'): void {
    if (this.object.parent === parent) return;
    this.stand(where);
    parent.add(this.object);
  }

  /**
   * Plays an animation over whatever the body is doing, for `seconds` (or until the next call).
   * It moves only the joints it sets. `null` stops the one playing.
   */
  play(animation: Animation | null, seconds = Infinity): void {
    if (!animation) {
      if (this.layer) this.layer.until = Math.min(this.layer.until, this.time);
      return;
    }
    this.layer = { animation, since: this.time, weight: 0, until: this.time + seconds };
  }

  /**
   * Moves the avatar for this frame, `delta` seconds after the last. `street` is whether people glide where
   * this one is, and do not walk. What the avatar hangs under must stand at the world's origin meanwhile.
   */
  drive(input: Drive, delta: number, street: boolean): void {
    const { rig, locomotion } = this;
    const { bones, measure } = rig;
    const headYaw = euler.setFromQuaternion(input.head.rotation, 'YXZ').y;
    const above = Math.max(0, input.position.y);
    if (!this.started) {
      this.started = true;
      this.object.visible = true;
      this.yaw = headYaw;
      this.last.copy(input.position);
      this.lastHead.copy(input.head.position);
      locomotion.advance(Infinity, street, above);
    }
    this.time += delta;

    // The body turns to face where the head looks, a little behind it.
    const behind = Math.atan2(Math.sin(headYaw - this.yaw), Math.cos(headYaw - this.yaw));
    this.yaw += behind * (1 - Math.exp(-10 * delta));
    const sin = Math.sin(this.yaw);
    const cos = Math.cos(this.yaw);
    forwards.set(-sin, 0, -cos);
    rightwards.set(cos, 0, -sin);

    // Derive drag from the rendered path, including for interpolated peers: the
    // head's over the ground while the body hangs from it, else the feet's. Up and
    // down it is always the feet's, so a crouch is no fall.
    step.subVectors(input.position, this.last);
    headStep.subVectors(input.head.position, this.lastHead).setY(step.y);
    step.lerp(headStep, locomotion.floating);
    // Repositioning a visitor should not send the limbs through a sprint.
    if (step.lengthSq() > Math.max(2, 30 * delta) ** 2) {
      this.velocity.setScalar(0);
      this.ghost?.reset();
      this.float.reset();
      locomotion.advance(Infinity, street, above);
    } else if (delta > 0) this.velocity.lerp(step.divideScalar(delta), 1 - Math.exp(-16 * delta));
    this.last.copy(input.position);
    this.lastHead.copy(input.head.position);
    locomotion.advance(delta, street, above);
    const { floating, airborne } = locomotion;
    const speed = Math.hypot(this.velocity.x, this.velocity.z);
    const forward = this.velocity.dot(forwards);
    const strafe = this.velocity.dot(rightwards);
    const height = input.head.position.y - input.position.y;
    const running = smoothstep(speed, 2.6, 4.6);
    this.object.position.copy(input.position);
    this.object.rotation.y = this.yaw;
    const motion: Motion = { time: this.time, phase: this.phase, speed, forward, strafe, seed: this.seed };
    if (floating < 1) {
      const walking = smoothstep(speed, 0.15, 0.9);
      this.phase += ((forward < -0.35 * speed ? -1 : 1) * speed * delta) / THREE.MathUtils.lerp(1.5, 3.3, running);
      motion.phase = this.phase;
      animations.idle(whole.reset(), motion);
      if (walking > 0) {
        animations.walk(moving.reset(), motion);
        if (running > 0) {
          animations.run(faster.reset(), motion);
          moving.blend(faster, running);
        }
        whole.blend(moving, walking);
      }
      // Lean over the planted feet if the tracked eye moves off-axis.
      step.subVectors(input.head.position, input.position);
      const lean = (offset: number) => THREE.MathUtils.clamp(offset / 0.6, -0.5, 0.5);
      whole.add('spine', -lean(step.dot(forwards)), 0, -lean(step.dot(rightwards)));
      whole.apply(rig);
      this.plantFeet(height, running);
      whole.read(rig);
    }
    if (floating > 0) {
      const hanging = floating < 1 ? moving : whole;
      this.float.pose(hanging.reset(), motion, this.velocity, forwards, rightwards, height + above, delta, airborne);
      hanging.moveHips(0, height - measure.eye, 0);
      if (floating < 1) whole.blend(moving, floating);
    } else this.float.reset();
    if (this.layer) {
      const layer = this.layer;
      const ending = this.time >= layer.until;
      layer.weight = THREE.MathUtils.clamp(layer.weight + (ending ? -1 : 1) * delta * 5, 0, 1);
      if (ending && layer.weight === 0) this.layer = null;
      else {
        layer.animation(moving.reset(), { ...motion, time: this.time - layer.since });
        whole.layer(moving, layer.weight);
      }
    }

    whole.apply(rig);

    // The head looks where the person looks; the neck takes some of the turn.
    bones.chest.getWorldQuaternion(quaternion);
    relative.copy(quaternion).invert().multiply(input.head.rotation);
    bones.neck.quaternion.slerpQuaternions(IDENTITY, relative, 0.4);
    bones.head.quaternion.copy(bones.neck.quaternion).invert().multiply(relative);

    // Solve from the head down. Moving the hips by the remaining error
    // anchors the neck even when the spine pitches far behind the eye.
    if (floating > 0) {
      bones.head.getWorldPosition(step);
      step.subVectors(input.head.position, step);
      step.y -= measure.eye - measure.joints[JOINT.head].y;
      step.multiplyScalar(floating);
      bones.hips.position.x += step.dot(rightwards);
      bones.hips.position.y += step.y;
      bones.hips.position.z -= step.dot(forwards);
    }
    // The neck counter-rotates during a bank. Aim the bright end of the
    // veil at the posed head instead of extrapolating the spine's tilt.
    step.set(0, measure.eye - measure.joints[JOINT.head].y, 0);
    bones.spine.worldToLocal(bones.head.localToWorld(step));
    this.aura.scale.y = step.length() / AURA_HEAD;
    this.aura.quaternion.setFromUnitVectors(THREE.Object3D.DEFAULT_UP, step.normalize());
    // The shadow stays on the ground.
    this.contact.position.set(bones.hips.position.x, 0.009 - above, bones.hips.position.z);
    this.contact.userData.strength = (1 - Math.min(1, above / SHADOW_HEIGHT)) ** 2;

    // A tracked hand is reached for, with the elbow kept low, behind and out to the side.
    for (const side of SIDES) {
      const tracked = side > 0 ? input.right : input.left;
      if (!tracked) continue;
      pole.set(0, -0.8, 0).addScaledVector(rightwards, 0.4 * side).addScaledVector(forwards, -0.5);
      reach(bones[upperArm(side)], bones[lowerArm(side)], ARM[side], tracked.position, pole, measure.arm.upper, measure.arm.lower);
      setWorldQuaternion(bones[hand(side)], quaternion.copy(tracked.rotation).multiply(GRIP[side]));
    }
    this.ghost?.update(rig, this.time + this.seed % 100, delta, this.velocity);
  }

  private plantFeet(height: number, running: number) {
    const { bones, measure } = this.rig;
    // Keep the lower foot on the floor through the stride. The y row of each
    // foot matrix gives the height of either end of the sole without allocating
    // vectors. A run still has a short airborne phase between contacts.
    let clearance = Infinity;
    for (const side of SIDES) {
      const ankle = bones[foot(side)];
      ankle.updateWorldMatrix(true, false);
      const e = ankle.matrixWorld.elements;
      const heel = e[9] * 0.058;
      const toe = e[9] * -0.142;
      clearance = Math.min(clearance, e[13] - e[5] * measure.joints[JOINT[foot(side)]].y + Math.min(heel, toe));
    }
    const gap = clearance - this.object.position.y;
    const flight = running * THREE.MathUtils.clamp(gap, 0, 0.115);
    bones.hips.position.y -= THREE.MathUtils.clamp(gap - flight, -0.07, 0.115);

    // A head lower than standing height is a crouch: drop the hips, and fold the legs to keep
    // each foot where the animation had it.
    const drop = THREE.MathUtils.clamp(height - measure.eye, -0.85, 0.03);
    if (Math.abs(drop) > 0.01) {
      SIDES.forEach((side, i) => {
        bones[foot(side)].getWorldPosition(ankles[i]);
        bones[foot(side)].getWorldQuaternion(soles[i]);
      });
      bones.hips.position.y += drop;
      SIDES.forEach((side, i) => {
        pole.copy(forwards).addScaledVector(rightwards, 0.15 * side);
        reach(bones[upperLeg(side)], bones[lowerLeg(side)], DOWN, ankles[i], pole, measure.leg.upper, measure.leg.lower);
        setWorldQuaternion(bones[foot(side)], soles[i]);
      });
    }
  }

  dispose(): void {
    // The particle buffer is shared, while each humanoid owns its dyed skin.
    this.contact.dispose();
    this.aura.dispose();
    this.aura.geometry.dispose();
    this.contact.geometry.dispose();
    this.mesh.dispose();
    if (!this.ghost) this.mesh.geometry.dispose();
    this.rig.skeleton.dispose();
  }
}
