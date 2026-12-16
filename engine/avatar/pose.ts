// A pose: how far each joint has turned from the T-pose, and how far the hips have moved.
//
// This is what an animation writes (see animations.ts). Because every joint rests unrotated with
// its axes along the body's (x to the avatar's right, y up, z to its back), a rotation means the
// same thing on every avatar, whatever its proportions or mesh:
//
//   about x  nods forward (negative) or back for the spine, neck and head; swings a hanging arm
//            or a leg forward (positive) or back
//   about y  twists: turns the hips, spine or head to the left (positive)
//   about z  lowers the right arm from the T-pose (negative) and the left arm (positive); tips
//            the spine or head to the side
//
// Left and right joints mirror each other, so the signs of y and z flip between them. Animations
// loop over SIDES and multiply by the side (+1 right, −1 left) where that matters.

import * as THREE from 'three';
import { JOINT, JOINTS, type JointName, type Rig } from './skeleton';

const euler = new THREE.Euler();
const a = new THREE.Quaternion();
const b = new THREE.Quaternion();

export class Pose {
  /** A quaternion `[x, y, z, w]` per joint, by joint number. */
  readonly rotations = new Float32Array(JOINTS.length * 4);
  /** How far the hips are from where they rest, in metres, in the body's axes. */
  readonly hips = new THREE.Vector3();
  /** Which joints have been set, one bit each. A layer changes only the joints it set. */
  private touched = 0;
  private hipsTouched = false;

  constructor() {
    this.reset();
  }

  /** Back to the T-pose, with nothing set. */
  reset(): this {
    this.rotations.fill(0);
    for (let i = 3; i < this.rotations.length; i += 4) this.rotations[i] = 1;
    this.hips.set(0, 0, 0);
    this.touched = 0;
    this.hipsTouched = false;
    return this;
  }

  /**
   * Sets a joint's rotation from the T-pose, in radians: turned about the body's z axis, then y,
   * then x. (So for an arm, z lowers it and x then swings it forward or back.)
   */
  set(joint: JointName, x: number, y = 0, z = 0): this {
    a.setFromEuler(euler.set(x, y, z, 'XYZ')).toArray(this.rotations, JOINT[joint] * 4);
    this.touched |= 1 << JOINT[joint];
    return this;
  }

  /** Turns a joint further, on top of what it has: about z, then y, then x of its parent's axes. */
  add(joint: JointName, x: number, y = 0, z = 0): this {
    const at = JOINT[joint] * 4;
    a.setFromEuler(euler.set(x, y, z, 'XYZ')).multiply(b.fromArray(this.rotations, at)).toArray(this.rotations, at);
    this.touched |= 1 << JOINT[joint];
    return this;
  }

  /** Moves the hips from where they rest: `y` down is a crouch or the dip of a step. */
  moveHips(x: number, y: number, z: number): this {
    this.hips.set(x, y, z);
    this.hipsTouched = true;
    return this;
  }

  /** Moves this pose `weight` of the way to `other`, joint by joint. Both are whole poses. */
  blend(other: Pose, weight: number): this {
    for (let at = 0; at < this.rotations.length; at += 4) {
      a.fromArray(this.rotations, at).slerp(b.fromArray(other.rotations, at), weight).toArray(this.rotations, at);
    }
    this.hips.lerp(other.hips, weight);
    this.touched |= other.touched;
    this.hipsTouched ||= other.hipsTouched;
    return this;
  }

  /**
   * Lays `over` on top of this pose: only the joints `over` set move, `weight` of the way. This
   * is how a wave plays over a walk.
   */
  layer(over: Pose, weight: number): this {
    for (let joint = 0; joint < JOINTS.length; joint++) {
      if (!(over.touched & (1 << joint))) continue;
      const at = joint * 4;
      a.fromArray(this.rotations, at).slerp(b.fromArray(over.rotations, at), weight).toArray(this.rotations, at);
    }
    if (over.hipsTouched) this.hips.lerp(over.hips, weight);
    return this;
  }

  /** Puts the skeleton in this pose. */
  apply(rig: Rig): void {
    JOINTS.forEach((name, joint) => rig.bones[name].quaternion.fromArray(this.rotations, joint * 4));
    rig.bones.hips.position.copy(rig.measure.joints[JOINT.hips]).add(this.hips);
  }

  /** Takes the pose the skeleton is in, as after its legs were bent to reach the ground. */
  read(rig: Rig): void {
    JOINTS.forEach((name, joint) => rig.bones[name].quaternion.toArray(this.rotations, joint * 4));
    this.hips.copy(rig.bones.hips.position).sub(rig.measure.joints[JOINT.hips]);
  }
}
