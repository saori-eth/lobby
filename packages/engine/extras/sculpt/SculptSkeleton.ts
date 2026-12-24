// The skeleton of a sculpted character: the one that every avatar has (../avatar/AvatarSkeleton), with the joints where this character has them, and a
// shoulder on each side.
//
// Whatever moves an avatar thinks of legs of one length. So a character is measured in legs: its skeleton is as large as it has to be for its legs to
// have that length, its strides are those of its own legs, and what is drawn is made larger or smaller by `scale` in the end.
import * as THREE from 'three';
import { createRig, JOINT, JOINTS, measure, type JointName, type Measure, type Rig } from '../avatar/AvatarSkeleton';
import type { Joints, Place } from './SculptBones';

const rest = measure();
/** How far the shoulders go with the arms. */
const WITH_ARM = 0.34;
const SIDED = [[-1, 'left'], [1, 'right']] as const;
const IDENTITY = new THREE.Quaternion();
const turned = new THREE.Quaternion();

/** What is known of a character's body from its joints. */
export class SculptFrame {
  readonly scale: number;
  readonly measure: Measure;
  /** For each bone and the two shoulders: from a point of the mesh, in metres, to where it is as that bone sees it. */
  readonly inverses: THREE.Matrix4[] = [];
  /** How far the arms turn from how they were sculpted to straight out, the left one and the right one, and where the shoulders are. */
  readonly arms: THREE.Quaternion[] = [];
  readonly shoulders: THREE.Vector3[] = [];

  constructor(joints: Joints) {
    const { neck, head, shoulder, elbow, wrist, hip, knee, ankle } = joints, far = (a: Place, b: Place) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
    const scale = (this.scale = (far(hip, knee) + far(knee, ankle)) / 1000 / (rest.leg.upper + rest.leg.lower)), per = 1 / (scale * 1000);
    const at = ([x, y, z]: Place, side = 1) => new THREE.Vector3(x * side, y, z).multiplyScalar(per), tall = shoulder[1] - hip[1];
    const upper = far(shoulder, elbow) * per, lower = far(elbow, wrist) * per, places = rest.joints.map((one) => one.clone()), sculpted = places.map((one) => one.clone()), turns = JOINTS.map(() => new THREE.Quaternion());
    const put = (name: JointName, place: THREE.Vector3, was = place) => {
      places[JOINT[name]].copy(place);
      sculpted[JOINT[name]].copy(was);
    };
    put('hips', at([0, hip[1] + 0.1 * tall, hip[2]]));
    put('spine', at([0, hip[1] + 0.3 * tall, hip[2]]));
    put('chest', at([0, hip[1] + 0.6 * tall, shoulder[2]]));
    put('neck', at(neck));
    put('head', at(head));
    for (const [side, name] of SIDED) {
      // The arms were sculpted halfway out. Here they are straight out, as whatever moves an avatar thinks of them.
      const out = new THREE.Vector3(side, 0, 0), [a, b, c] = [at(shoulder, side), at(elbow, side), at(wrist, side)], turn = (from: THREE.Vector3, to: THREE.Vector3) => new THREE.Quaternion().setFromUnitVectors(to.clone().sub(from).normalize(), out);
      put(`${name}UpperArm`, a);
      put(`${name}LowerArm`, a.clone().addScaledVector(out, upper), b);
      put(`${name}Hand`, a.clone().addScaledVector(out, upper + lower), c);
      turns[JOINT[`${name}UpperArm`]].copy(turn(a, b));
      turns[JOINT[`${name}LowerArm`]].copy(turn(b, c));
      turns[JOINT[`${name}Hand`]].copy(turn(b, c));
      put(`${name}UpperLeg`, at(hip, side));
      put(`${name}LowerLeg`, at(knee, side));
      put(`${name}Foot`, at(ankle, side));
      this.arms.push(turns[JOINT[`${name}UpperArm`]]);
      this.shoulders.push(at([0.28 * shoulder[0], shoulder[1] + 55, shoulder[2]], side));
    }
    this.measure = { body: 'humanoid', joints: places, eye: (head[1] + 85) * per, arm: { upper, lower }, leg: { upper: far(hip, knee) * per, lower: far(knee, ankle) * per } };
    const small = new THREE.Matrix4().makeScale(1 / scale, 1 / scale, 1 / scale), from = (place: THREE.Vector3) => new THREE.Matrix4().makeTranslation(-place.x, -place.y, -place.z).multiply(small);
    JOINTS.forEach((_, joint) => this.inverses.push(new THREE.Matrix4().makeRotationFromQuaternion(turns[joint]).multiply(from(sculpted[joint]))));
    for (const shoulder of this.shoulders) this.inverses.push(from(shoulder));
  }
}

/** The bones of one who is drawn: those of `rig`, which has the measures of the frame, and the shoulders. */
export class SculptSkeleton {
  readonly skeleton: THREE.Skeleton;
  readonly #rig: Rig;
  readonly #frame: SculptFrame;
  readonly #shoulders: THREE.Bone[];

  constructor(frame: SculptFrame, rig: Rig) {
    this.#frame = frame;
    this.#rig = rig;
    this.#shoulders = frame.shoulders.map((at) => {
      const bone = new THREE.Bone();
      bone.position.subVectors(at, frame.measure.joints[JOINT.chest]);
      rig.bones.chest.add(bone);
      return bone;
    });
    this.skeleton = new THREE.Skeleton([...rig.skeleton.bones, ...this.#shoulders], frame.inverses.map((one) => one.clone()));
  }

  /** Has the shoulders go part of the way with the arms. Call it when the bones have been turned, and before their matrices are worked out. */
  follow(): void {
    this.#shoulders.forEach((bone, i) => {
      turned.copy(this.#rig.bones[i ? 'rightUpperArm' : 'leftUpperArm'].quaternion).multiply(this.#frame.arms[i]);
      bone.quaternion.copy(IDENTITY).slerp(turned, WITH_ARM);
    });
  }

  dispose(): void {
    for (const bone of this.#shoulders) bone.removeFromParent();
    this.skeleton.dispose();
  }
}

/** Where each bone takes the points of the mesh once `turn` has turned them: for who draws a character that stands still. It is still to be scaled. */
export function posed(frame: SculptFrame, turn: (rig: Rig) => void): THREE.Matrix4[] {
  const rig = createRig(frame.measure), own = new SculptSkeleton(frame, rig);
  turn(rig);
  own.follow();
  rig.root.updateMatrixWorld(true);
  return own.skeleton.bones.map((bone, i) => bone.matrixWorld.clone().multiply(frame.inverses[i]));
}
