// One avatar: a mesh on the shared skeleton, moved each frame. For now the mesh is always the base
// humanoid (base.ts); a generated avatar will be another mesh on the same skeleton, moved the same way.
//
// What moves it, in order:
//   1. where the person is and how fast they are going picks and blends the whole-body
//      animations (idle, walk, run), and any layer playing over them (a wave);
//   2. the head is turned to where the person is really looking;
//   3. if the head is lower than standing height the hips drop and the legs fold to keep the
//      feet where the animation put them;
//   4. a hand that is tracked is reached for, in place of the animation's arm.
// Steps 2 to 4 are what the network pose says (head and hands); step 1 fills in everything it
// does not. A desktop sends a wrist while waving. A headset can override both hands.

import * as THREE from 'three';
import { animations, type Animation, type Motion } from './animations';
import { buildBase } from './base';
import { reach, setWorldQuaternion } from './ik';
import { auraMaterial, avatarMaterial, contactMaterial } from './material';
import { Pose } from './pose';
import { JOINT, SIDES, createRig, foot, hand, lowerArm, lowerLeg, upperArm, upperLeg, type Rig, type Side } from './skeleton';

/** Where a tracked thing is, in the world. */
export interface Tracked {
  position: THREE.Vector3;
  rotation: THREE.Quaternion;
}

/** What is known of the person this frame. */
export interface Drive {
  /** Where they stand, on the ground. */
  position: THREE.Vector3;
  head: Tracked;
  /** Each hand, if it is tracked. */
  left: Tracked | null;
  right: Tracked | null;
}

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
  private readonly mesh: THREE.SkinnedMesh;
  private readonly seed: number;
  private readonly last = new THREE.Vector3();
  private readonly velocity = new THREE.Vector3();
  private yaw = 0;
  private time = 0;
  private phase = 0;
  private started = false;
  private layer: { animation: Animation; since: number; weight: number; until: number } | null = null;

  /** `tint` is the person's colour, as 0xRRGGBB; `seed` sets their animations apart in time from other people's. */
  constructor(tint: number, seed: number) {
    const { geometry, measure } = buildBase(tint);
    this.rig = createRig(measure);
    this.object = this.rig.root;
    this.seed = seed;

    const mesh = (this.mesh = new THREE.SkinnedMesh(geometry, avatarMaterial));
    this.contact = new THREE.Mesh(new THREE.PlaneGeometry(1.4, 1.4).rotateX(-Math.PI / 2), contactMaterial);
    this.contact.position.y = 0.009;
    this.contact.userData.tint = new THREE.Color(tint);
    this.aura = new THREE.Mesh(new THREE.PlaneGeometry(1.28, 2.2), auraMaterial);
    this.aura.userData.tint = this.contact.userData.tint;
    this.rig.bones.spine.add(this.aura);
    this.object.add(mesh, this.contact);
    mesh.bind(this.rig.skeleton);
    // The mesh moves with its bones, so its bounds are those of anything the body can reach.
    mesh.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0.9, 0), 1.7);
    mesh.boundingBox = new THREE.Box3(new THREE.Vector3(-1.7, -0.8, -1.7), new THREE.Vector3(1.7, 2.6, 1.7));
    this.object.visible = false; // until it is first told where it is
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

  /** Moves the avatar for this frame. `delta` is the frame's length in seconds. */
  drive(input: Drive, delta: number): void {
    const { rig } = this;
    const { bones, measure } = rig;
    const headYaw = euler.setFromQuaternion(input.head.rotation, 'YXZ').y;
    if (!this.started) {
      this.started = true;
      this.object.visible = true;
      this.yaw = headYaw;
      this.last.copy(input.position);
    }
    this.time += delta;

    // The body turns to face where the head looks, a little behind it.
    const behind = Math.atan2(Math.sin(headYaw - this.yaw), Math.cos(headYaw - this.yaw));
    this.yaw += behind * (1 - Math.exp(-10 * delta));
    const sin = Math.sin(this.yaw);
    const cos = Math.cos(this.yaw);
    forwards.set(-sin, 0, -cos);
    rightwards.set(cos, 0, -sin);

    // How fast it is going is measured from where it is drawn, so the legs match what is seen.
    step.subVectors(input.position, this.last);
    // Repositioning a visitor should not send the limbs through a sprint.
    if (step.lengthSq() > 4) this.velocity.set(0, 0, 0);
    else if (delta > 0) this.velocity.lerp(step.divideScalar(delta), 1 - Math.exp(-16 * delta));
    this.last.copy(input.position);
    const speed = Math.hypot(this.velocity.x, this.velocity.z);
    const forward = this.velocity.dot(forwards);
    const strafe = this.velocity.dot(rightwards);
    const walking = smoothstep(speed, 0.15, 0.9);
    const running = smoothstep(speed, 2.6, 4.6);
    // A stride covers more ground the faster the gait; walking backwards runs it in reverse.
    this.phase += ((forward < -0.35 * speed ? -1 : 1) * speed * delta) / THREE.MathUtils.lerp(1.5, 3.3, running);
    const motion: Motion = { time: this.time, phase: this.phase, speed, forward, strafe, seed: this.seed };

    animations.idle(whole.reset(), motion);
    if (walking > 0) {
      animations.walk(moving.reset(), motion);
      if (running > 0) {
        animations.run(faster.reset(), motion);
        moving.blend(faster, running);
      }
      whole.blend(moving, walking);
    }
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

    // A head that is not over the feet leans the spine towards it.
    this.object.position.copy(input.position);
    this.object.rotation.y = this.yaw;
    step.subVectors(input.head.position, input.position);
    const lean = (offset: number) => THREE.MathUtils.clamp(offset / 0.6, -0.5, 0.5);
    whole.add('spine', -lean(step.dot(forwards)), 0, -lean(step.dot(rightwards)));
    whole.apply(rig);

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
    const gap = clearance - input.position.y;
    const flight = running * THREE.MathUtils.clamp(gap, 0, 0.115);
    bones.hips.position.y -= THREE.MathUtils.clamp(gap - flight, -0.07, 0.115);

    // A head lower than standing height is a crouch: drop the hips, and fold the legs to keep
    // each foot where the animation had it.
    const drop = THREE.MathUtils.clamp(step.y - measure.eye, -0.85, 0.03);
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

    // The head looks where the person looks; the neck takes some of the turn.
    bones.chest.getWorldQuaternion(quaternion);
    relative.copy(quaternion).invert().multiply(input.head.rotation);
    bones.neck.quaternion.slerpQuaternions(IDENTITY, relative, 0.4);
    bones.head.quaternion.copy(bones.neck.quaternion).invert().multiply(relative);

    // A tracked hand is reached for, with the elbow kept low, behind and out to the side.
    for (const side of SIDES) {
      const tracked = side > 0 ? input.right : input.left;
      if (!tracked) continue;
      pole.set(0, -0.8, 0).addScaledVector(rightwards, 0.4 * side).addScaledVector(forwards, -0.5);
      reach(bones[upperArm(side)], bones[lowerArm(side)], ARM[side], tracked.position, pole, measure.arm.upper, measure.arm.lower);
      setWorldQuaternion(bones[hand(side)], quaternion.copy(tracked.rotation).multiply(GRIP[side]));
    }
  }

  dispose(): void {
    // Every avatar shares one material, so the renderer keeps what it made for this mesh (its bones'
    // buffer among it) until the mesh itself is given up.
    this.contact.dispose();
    this.aura.dispose();
    this.aura.geometry.dispose();
    this.contact.geometry.dispose();
    this.mesh.dispose();
    this.mesh.geometry.dispose();
    this.rig.skeleton.dispose();
  }
}
