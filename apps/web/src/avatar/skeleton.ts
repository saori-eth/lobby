// The skeleton every avatar shares.
//
// This is the one contract between the things that make an avatar and the things that move it.
// An avatar, whether the base humanoid or a whole character somebody's agent generated, is a mesh
// bound to these joints; an animation is code that turns these joints. Neither needs to know
// about the other.
//
// The joints and their names are the VRM humanoid's (the required bones, plus chest and neck), as
// used by Hyperfy and blockspace, so that a rigged VRM or any mesh rigged to a humanoid skeleton
// can stand in for the built-in body later, and animations written for one work on the other.
//
// Bind space, in which meshes are written and the skeleton rests:
//   * metres, +Y up, the avatar faces −Z, so its right hand is at +X (as in WebXR and three.js);
//   * the origin is on the ground between the feet;
//   * the rest pose is a T-pose, and in it every joint is unrotated. A joint's rotation is
//     therefore always "how far it has turned from the T-pose, about the body's own axes".

import * as THREE from 'three';

export const JOINTS = [
  'hips', 'spine', 'chest', 'neck', 'head',
  'leftUpperArm', 'leftLowerArm', 'leftHand',
  'rightUpperArm', 'rightLowerArm', 'rightHand',
  'leftUpperLeg', 'leftLowerLeg', 'leftFoot',
  'rightUpperLeg', 'rightLowerLeg', 'rightFoot',
] as const;

export type JointName = (typeof JOINTS)[number];

/** Each joint's number: its place in `JOINTS`, and what a vertex names it by. */
export const JOINT = Object.fromEntries(JOINTS.map((name, index) => [name, index])) as Record<JointName, number>;

const PARENT: Record<JointName, JointName | null> = {
  hips: null, spine: 'hips', chest: 'spine', neck: 'chest', head: 'neck',
  leftUpperArm: 'chest', leftLowerArm: 'leftUpperArm', leftHand: 'leftLowerArm',
  rightUpperArm: 'chest', rightLowerArm: 'rightUpperArm', rightHand: 'rightLowerArm',
  leftUpperLeg: 'hips', leftLowerLeg: 'leftUpperLeg', leftFoot: 'leftLowerLeg',
  rightUpperLeg: 'hips', rightLowerLeg: 'rightUpperLeg', rightFoot: 'rightLowerLeg',
};

/** A side of the body: +1 is the avatar's right (+X), −1 its left. */
export type Side = 1 | -1;
export const SIDES: readonly Side[] = [1, -1];
const sided = (side: Side, part: string) => `${side > 0 ? 'right' : 'left'}${part}` as JointName;
export const upperArm = (side: Side) => sided(side, 'UpperArm');
export const lowerArm = (side: Side) => sided(side, 'LowerArm');
export const hand = (side: Side) => sided(side, 'Hand');
export const upperLeg = (side: Side) => sided(side, 'UpperLeg');
export const lowerLeg = (side: Side) => sided(side, 'LowerLeg');
export const foot = (side: Side) => sided(side, 'Foot');

/**
 * How high the eyes are, in metres. A pose's head position is taken to be this point, so a person
 * whose head is at this height stands straight; lower, and the avatar crouches.
 */
export const EYE_HEIGHT = 1.6;

/**
 * A body's measurements in bind space: where its joints rest and how long its limbs are. Whatever
 * writes a mesh for the skeleton reads these so that it fits, and reaching (ik.ts) needs the
 * lengths.
 */
export interface Measure {
  /** Where each joint rests, by joint number. */
  joints: THREE.Vector3[];
  eye: number;
  /** The lengths of the two bones of an arm and of a leg. */
  arm: { upper: number; lower: number };
  leg: { upper: number; lower: number };
}

/** The base humanoid's measurements: an adult of about 1.73 m. */
export function measure(): Measure {
  const arm = { upper: 0.27, lower: 0.25 };
  const leg = { upper: 0.41, lower: 0.41 };
  const shoulder: [number, number] = [0.178, 1.4];
  const hip: [number, number] = [0.083, 0.9];
  const at: Record<JointName, [number, number, number]> = {
    hips: [0, 0.95, 0], spine: [0, 1.05, 0], chest: [0, 1.2, 0], neck: [0, 1.45, 0], head: [0, 1.51, 0],
    rightUpperArm: [shoulder[0], shoulder[1], 0],
    rightLowerArm: [shoulder[0] + arm.upper, shoulder[1], 0],
    rightHand: [shoulder[0] + arm.upper + arm.lower, shoulder[1], 0],
    leftUpperArm: [-shoulder[0], shoulder[1], 0],
    leftLowerArm: [-shoulder[0] - arm.upper, shoulder[1], 0],
    leftHand: [-shoulder[0] - arm.upper - arm.lower, shoulder[1], 0],
    rightUpperLeg: [hip[0], hip[1], 0], rightLowerLeg: [hip[0], hip[1] - leg.upper, 0], rightFoot: [hip[0], hip[1] - leg.upper - leg.lower, 0],
    leftUpperLeg: [-hip[0], hip[1], 0], leftLowerLeg: [-hip[0], hip[1] - leg.upper, 0], leftFoot: [-hip[0], hip[1] - leg.upper - leg.lower, 0],
  };
  return { joints: JOINTS.map((name) => new THREE.Vector3(...at[name])), eye: EYE_HEIGHT, arm, leg };
}

/** A skeleton that can be posed: the bones, by name and by number, under a root that places the avatar. */
export interface Rig {
  /** Stands on the ground where the avatar is, turned the way its body faces. */
  root: THREE.Group;
  bones: Record<JointName, THREE.Bone>;
  skeleton: THREE.Skeleton;
  measure: Measure;
}

export function createRig(measured: Measure, tail: THREE.Bone[] = []): Rig {
  const list = JOINTS.map((name) => Object.assign(new THREE.Bone(), { name }));
  const bones = Object.fromEntries(JOINTS.map((name, index) => [name, list[index]])) as Record<JointName, THREE.Bone>;
  const root = new THREE.Group();
  JOINTS.forEach((name, index) => {
    const parent = PARENT[name];
    const rest = measured.joints[index];
    if (parent) {
      bones[parent].add(list[index]);
      list[index].position.subVectors(rest, measured.joints[JOINT[parent]]);
    } else {
      root.add(list[index]);
      list[index].position.copy(rest);
    }
  });
  // Append optional tail links after the shared joints to keep their indices stable.
  let parent = bones.hips;
  for (const link of tail) {
    parent.add(link);
    parent = link;
  }
  root.updateMatrixWorld(true);
  return { root, bones, skeleton: new THREE.Skeleton([...list, ...tail]), measure: measured };
}
