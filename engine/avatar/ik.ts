// Reaching: turning a limb's two bones so that its end is where it should be.
//
// Animations turn joints; they cannot say "put the hand here". When a position is known instead
// (a tracked hand, a foot that must stay on the ground while the hips drop), the limb is solved
// from its two ends. The elbow or knee is placed as in swing's `bend`
// (ref/swing/src/world/sidewalk/pose.js): on the circle where both bones reach, on the side a
// "pole" direction points to.

import * as THREE from 'three';

const world = new THREE.Quaternion();
const parent = new THREE.Quaternion();
const delta = new THREE.Quaternion();
const current = new THREE.Vector3();
const from = new THREE.Vector3();
const axis = new THREE.Vector3();
const side = new THREE.Vector3();
const middle = new THREE.Vector3();
const direction = new THREE.Vector3();

/** Gives `bone` this orientation in the world, whatever its parents are doing. */
export function setWorldQuaternion(bone: THREE.Object3D, quaternion: THREE.Quaternion): void {
  bone.parent!.getWorldQuaternion(parent);
  bone.quaternion.copy(parent.invert().multiply(quaternion));
}

/** Turns `bone` the least it can so that `along`, a direction in its own axes, points along `direction` in the world. */
function aim(bone: THREE.Object3D, along: THREE.Vector3, direction: THREE.Vector3): void {
  bone.getWorldQuaternion(world);
  current.copy(along).applyQuaternion(world).normalize();
  world.premultiply(delta.setFromUnitVectors(current, direction));
  setWorldQuaternion(bone, world);
}

/**
 * Turns `upper` and `lower` so that the limb's end reaches `target` (in the world), or points
 * straight at it if it is too far. `along` is the direction the limb runs in at rest, in the
 * bones' own axes. `pole` is roughly where the elbow or knee should point, in the world.
 * `upperLength` and `lowerLength` are in world units.
 */
export function reach(
  upper: THREE.Object3D,
  lower: THREE.Object3D,
  along: THREE.Vector3,
  target: THREE.Vector3,
  pole: THREE.Vector3,
  upperLength: number,
  lowerLength: number,
): void {
  upper.getWorldPosition(from);
  axis.subVectors(target, from);
  const distance = THREE.MathUtils.clamp(axis.length(), 1e-4, (upperLength + lowerLength) * 0.999);
  axis.normalize();
  // How far along the line to the target the middle joint sits, and how far off it.
  const forward = (upperLength ** 2 - lowerLength ** 2 + distance ** 2) / (2 * distance);
  const out = Math.sqrt(Math.max(0, upperLength ** 2 - forward ** 2));
  side.copy(pole).addScaledVector(axis, -pole.dot(axis));
  if (side.lengthSq() < 1e-8) side.set(axis.y, axis.z, axis.x).addScaledVector(axis, -side.dot(axis));
  side.normalize();
  middle.copy(from).addScaledVector(axis, forward).addScaledVector(side, out);

  aim(upper, along, direction.subVectors(middle, from).normalize());
  aim(lower, along, side.subVectors(target, middle).normalize());
}
