// The base humanoid: the one body everybody has until they bring their own.
//
// It is deliberately nobody: a plain adult form with no face, clothes or hair, drawn as a shadow
// with a lit edge in the person's colour (the SPIRIT surface in material.ts). There is no
// wardrobe and there are no options. A person who wants to look like something has their agent
// write an avatar, with the same mesh writer and on the same skeleton as this one; this file is
// also the example of how.
//
// The way of building it is swing's (ref/swing/src/world/sidewalk/clothes.js): each part is a
// tube lofted through a table of cross-sections, and each vertex follows the one or two joints
// its position puts it between, so the surface bends smoothly at an elbow or a knee.

import * as THREE from 'three';
import { JOINT, SIDES, type Measure, type Side, foot, hand, lowerArm, lowerLeg, measure, upperArm, upperLeg } from './skeleton';
import { MeshWriter, SPIRIT, type Binding, type Row } from './writer';

const smooth = (x: number) => ((x = Math.min(1, Math.max(0, x))), x * x * (3 - 2 * x));
/** A vertex part of the way from joint `a` to joint `b`. */
const blend = (a: number, b: number, t: number): Binding => [a, b, smooth(t)];

// Cross-sections, from the bottom up: height, half-width, half-depth, and how far forward (−) or
// back (+) the section's centre is. The last number is how brightly that part's edge is lit: the
// figure is brightest at the head and fades towards the ground it stands on.

const TORSO: Row[] = [
  [0.835, 0.06, 0.04, 0.002, 0, 0.8],
  [0.86, 0.125, 0.07, 0.002, 0, 0.8],
  [0.9, 0.158, 0.092, 0.004, 0, 0.85],
  [0.98, 0.164, 0.104, 0.006, 0, 0.9],
  [1.06, 0.142, 0.092, 0.002, 0, 0.9],
  [1.14, 0.146, 0.094, -0.002, 0, 0.95],
  [1.25, 0.166, 0.106, -0.006],
  [1.34, 0.178, 0.104, -0.004],
  [1.405, 0.18, 0.09, 0],
  [1.44, 0.135, 0.076, 0.004],
  [1.46, 0.062, 0.06, 0.006],
  [1.5, 0.05, 0.052, 0.004],
  [1.54, 0.048, 0.05, 0],
];

const HEAD: Row[] = [
  [1.488, 0.03, 0.036, -0.014, 0, 1.1],
  [1.512, 0.058, 0.066, -0.014, 0, 1.1],
  [1.556, 0.075, 0.088, -0.01, 0, 1.15],
  [1.615, 0.083, 0.098, -0.002, 0, 1.2],
  [1.675, 0.079, 0.093, 0.004, 0, 1.2],
  [1.712, 0.058, 0.07, 0.006, 0, 1.2],
  [1.731, 0.022, 0.028, 0.006, 0, 1.2],
];

// An arm, as it hangs from the shoulder: heights are below the shoulder joint. The hand is flat,
// so its sections are much deeper than they are wide.
const ARM: Row[] = [
  [-0.705, 0.005, 0.016],
  [-0.68, 0.012, 0.036],
  [-0.62, 0.015, 0.044],
  [-0.565, 0.015, 0.04],
  [-0.53, 0.022, 0.03],
  [-0.5, 0.027, 0.03],
  [-0.4, 0.036, 0.038],
  [-0.33, 0.041, 0.043],
  [-0.275, 0.038, 0.04],
  [-0.24, 0.039, 0.042],
  [-0.13, 0.046, 0.049],
  [-0.04, 0.05, 0.054],
  [0.02, 0.046, 0.05],
  [0.05, 0.02, 0.022],
];

// A leg, as it hangs from the hip: heights are below the hip joint.
const LEG: Row[] = [
  [-0.83, 0.03, 0.034, 0.004, 0, 0.5],
  [-0.79, 0.033, 0.037, 0.004, 0, 0.5],
  [-0.68, 0.04, 0.045, 0.008, 0, 0.58],
  [-0.55, 0.053, 0.058, 0.012, 0, 0.66],
  [-0.44, 0.05, 0.052, 0.002, 0, 0.72],
  [-0.4, 0.052, 0.055, -0.002, 0, 0.74],
  [-0.28, 0.064, 0.068, -0.002, 0, 0.8],
  [-0.14, 0.074, 0.08, 0, 0, 0.85],
  [-0.03, 0.076, 0.086, 0.002, 0, 0.85],
  [0.02, 0.06, 0.07, 0.002, 0, 0.85],
  [0.045, 0.025, 0.03, 0, 0, 0.85],
];

// A foot, from the sole up: heights are above the ground.
const FOOT: Row[] = [
  [0, 0.036, 0.1, -0.042, 0, 0.42],
  [0.022, 0.043, 0.11, -0.044, 0, 0.42],
  [0.055, 0.04, 0.09, -0.03, 0, 0.46],
  [0.085, 0.034, 0.05, 0, 0, 0.5],
  [0.11, 0.032, 0.036, 0.004, 0, 0.5],
];

/** Which joints a point of the torso follows, from how high it is. */
function torso(p: THREE.Vector3): Binding {
  if (p.y < 1.12) return blend(JOINT.hips, JOINT.spine, (p.y - 0.96) / 0.14);
  if (p.y < 1.42) return blend(JOINT.spine, JOINT.chest, (p.y - 1.12) / 0.14);
  return blend(JOINT.chest, JOINT.neck, (p.y - 1.43) / 0.05);
}

/** Which joints a point of an arm follows, from how far out from the shoulder it is (the arm lies sideways in the T-pose). */
function arm(side: Side, m: Measure) {
  const shoulder = m.joints[JOINT[upperArm(side)]].x * side;
  return (p: THREE.Vector3): Binding => {
    const out = p.x * side - shoulder;
    // The top of the arm stays with the chest, so the shoulder stretches as the arm moves instead of turning with it.
    if (out < 0.05) return blend(JOINT.chest, JOINT[upperArm(side)], (out + 0.03) / 0.07);
    if (out < m.arm.upper + 0.06) return blend(JOINT[upperArm(side)], JOINT[lowerArm(side)], (out - m.arm.upper + 0.045) / 0.09);
    return blend(JOINT[lowerArm(side)], JOINT[hand(side)], (out - m.arm.upper - m.arm.lower + 0.025) / 0.05);
  };
}

/** Which joints a point of a leg follows, from how high it is. */
function leg(side: Side, m: Measure) {
  const hip = m.joints[JOINT[upperLeg(side)]].y;
  const knee = hip - m.leg.upper;
  const ankle = knee - m.leg.lower;
  return (p: THREE.Vector3): Binding => {
    if (p.y > knee + 0.1) return blend(JOINT[upperLeg(side)], JOINT.hips, (p.y - hip + 0.03) / 0.09);
    if (p.y > ankle + 0.1) return blend(JOINT[lowerLeg(side)], JOINT[upperLeg(side)], (p.y - knee + 0.05) / 0.1);
    return blend(JOINT[foot(side)], JOINT[lowerLeg(side)], (p.y - ankle + 0.02) / 0.05);
  };
}

/** Writes the base humanoid in `tint`, a colour as 0xRRGGBB. */
export function buildBase(tint: number): { geometry: THREE.BufferGeometry; measure: Measure } {
  const m = measure();
  const w = new MeshWriter();
  const spirit = { kind: SPIRIT };
  w.loft(tint, torso, 16, TORSO, { ...spirit, round: 3.2 });
  w.loft(tint, JOINT.head, 14, HEAD, spirit);
  for (const side of SIDES) {
    // The arm is written hanging down and then laid out sideways, as it is in the T-pose.
    const sideways = new THREE.Matrix4().makeRotationZ((side * Math.PI) / 2).setPosition(m.joints[JOINT[upperArm(side)]]);
    w.within(sideways, () => w.loft(tint, arm(side, m), 10, ARM, spirit));
    w.within(new THREE.Matrix4().setPosition(m.joints[JOINT[upperLeg(side)]]), () => w.loft(tint, leg(side, m), 12, LEG, spirit));
    w.within(new THREE.Matrix4().setPosition(m.joints[JOINT[foot(side)]].x, 0, 0), () => w.loft(tint, JOINT[foot(side)], 10, FOOT, spirit));
  }
  return { geometry: w.finish(), measure: m };
}
