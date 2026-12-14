// The default explorer. All the gear is part of a single skinned mesh. A remote
// peer and the local follow camera build the same suit from the same identity.

import * as THREE from 'three';
import { JOINT, SIDES, type Measure, type Side, foot, hand, lowerArm, lowerLeg, measure, upperArm, upperLeg } from './skeleton';
import { MeshWriter, GLOW, SPIRIT, type Binding, type Joint } from './writer';

const smooth = (x: number) => ((x = Math.min(1, Math.max(0, x))), x * x * (3 - 2 * x));
/** A vertex part of the way from joint `a` to joint `b`. */
const blend = (a: number, b: number, t: number): Binding => [a, b, smooth(t)];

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

const INK = 0x161b32;
const SEAM = 0x0d1122;
const FABRIC = 0x30374d;
const SHELL = 0xe6efff;
const LAMP = 0xa8ffff;

/** A bevelled component. The four sections roll the edge into its end faces. */
function panel(w: MeshWriter, joint: Joint, color: number, x: number, y: number, z: number,
  width: number, height: number, depth: number, kind = 0) {
  const a = width / 2, b = height / 2, c = depth / 2;
  const edge = Math.min(a, b, c) * 0.43;
  w.loft(color, joint, 12, [
    [y - b, a - edge, c - edge, z, x, 0.6],
    [y - b + edge, a, c, z, x, 0.86],
    [y + b - edge, a, c, z, x],
    [y + b, a - edge, c - edge, z, x],
  ], { round: 4.5, kind });
}

function helmet(w: MeshWriter, tint: number, variant: number) {
  const head = JOINT.head;
  w.loft(SHELL, head, 24, [
    [1.467, 0.095, 0.111, 0, 0, 0.4],
    [1.487, 0.138, 0.145, -0.004, 0, 0.75],
    [1.546, 0.166, 0.167, 0],
    [1.655, 0.172, 0.171, 0.002],
    [1.713, 0.16, 0.164, 0.006],
    [1.753, 0.136, 0.142, 0.008],
    [1.778, 0.09, 0.1, 0.008],
    [1.786, 0.037, 0.041, 0.008],
  ], { round: 2.35 });
  // Continuous gasket and a dark, curved faceplate with two recessed running lights.
  panel(w, head, SEAM, 0, 1.615, -0.086, 0.339, 0.211, 0.217);
  w.loft(0x477ecb, head, 24, [
    [1.52, 0.107, 0.073, -0.108],
    [1.545, 0.151, 0.102, -0.103],
    [1.605, 0.166, 0.116, -0.098],
    [1.667, 0.164, 0.107, -0.102],
    [1.697, 0.136, 0.089, -0.106],
    [1.707, 0.092, 0.062, -0.108],
  ], { round: 3, kind: SPIRIT });
  for (const side of SIDES) {
    w.oval(LAMP, head, side * 0.055, 1.606, -0.213, 0.014, 0.033, 0.008, 10, 6, { kind: GLOW });
    // Round ear seals and the high-visibility caps on them.
    const hub = new THREE.Matrix4().makeRotationZ(-side * Math.PI / 2).setPosition(side * 0.16, 1.603, 0.008);
    w.within(hub, () => {
      w.loft(INK, head, 16, [[-0.016, 0.074], [0.016, 0.079], [0.032, 0.068]]);
      w.loft(tint, head, 16, [[0.031, 0.059], [0.039, 0.059], [0.044, 0.051]]);
      w.loft(SHELL, head, 12, [[0.043, 0.032], [0.049, 0.029]]);
    });
    panel(w, head, INK, side * 0.102, 1.603, 0.14, 0.038, 0.094, 0.038);
  }
  panel(w, head, INK, 0, 1.595, 0.166, 0.158, 0.046, 0.032);
  panel(w, head, tint, 0, 1.595, 0.184, 0.126, 0.014, 0.006, GLOW);
  if (variant === 1) {
    panel(w, head, INK, 0.178, 1.73, 0.035, 0.014, 0.204, 0.016);
    w.oval(tint, head, 0.178, 1.838, 0.035, 0.019, 0.024, 0.019, 8, 4, { kind: GLOW });
  } else if (variant === 2) {
    panel(w, head, tint, 0, 1.719, -0.151, 0.312, 0.028, 0.196);
  }
}

function jacket(w: MeshWriter, tint: number) {
  w.loft(INK, JOINT.hips, 16, [[0.832, 0.11, 0.082], [0.878, 0.179, 0.11], [1, 0.162, 0.104]], { round: 3 });
  w.loft(tint, torso, 20, [
    [0.933, 0.17, 0.115, 0, 0, 0.37],
    [0.978, 0.195, 0.133, 0, 0, 0.78],
    [1.01, 0.184, 0.121, 0, 0, 0.59],
    [1.048, 0.194, 0.132],
    [1.132, 0.177, 0.117, 0, 0, 0.78],
    [1.211, 0.192, 0.13],
    [1.32, 0.211, 0.14],
    [1.395, 0.218, 0.125],
    [1.438, 0.154, 0.102, 0, 0, 0.72],
    [1.455, 0.077, 0.077, 0, 0, 0.5],
  ], { round: 3 });
  w.loft(INK, JOINT.chest, 18, [[1.393, 0.135, 0.118], [1.436, 0.16, 0.151], [1.487, 0.138, 0.136]]);
  w.loft(tint, JOINT.chest, 18, [[1.443, 0.161, 0.151], [1.454, 0.157, 0.15]], { kind: GLOW });
  w.ribbon(SEAM, torso, [[0, 0.95, -0.131], [0, 1.05, -0.136], [0, 1.13, -0.123],
    [0, 1.32, -0.146], [0, 1.44, -0.131]], [0.009, 0, 0]);
  for (const side of SIDES) {
    const x = side * 0.113;
    w.ribbon(INK, torso, [[x * 1.27, 1.16, -0.113], [x, 1.29, -0.142], [x, 1.38, -0.135],
      [x, 1.45, -0.077], [x, 1.45, 0.067], [x, 1.35, 0.137]], [0.025, 0, 0]);
    panel(w, torso, FABRIC, x, 1.266, -0.14, 0.056, 0.066, 0.02);
    panel(w, torso, LAMP, x, 1.278, -0.152, 0.039, 0.012, 0.004, GLOW);
    panel(w, torso, INK, side * 0.115, 1.039, -0.112, 0.101, 0.079, 0.043);
  }
  // A hard-shell oxygen pack with a luminous spine and a recessed lower vent.
  panel(w, JOINT.chest, SEAM, 0, 1.243, 0.157, 0.307, 0.383, 0.165);
  panel(w, JOINT.chest, SHELL, 0, 1.25, 0.19, 0.276, 0.342, 0.149);
  panel(w, JOINT.chest, INK, 0, 1.286, 0.26, 0.166, 0.204, 0.031);
  panel(w, JOINT.chest, tint, 0, 1.292, 0.276, 0.104, 0.147, 0.014, GLOW);
  for (let i = 0; i < 3; i++) panel(w, JOINT.chest, INK, 0, 1.136 + i * 0.015, 0.263, 0.13, 0.008, 0.009);
}

function sleeve(w: MeshWriter, m: Measure, side: Side, tint: number) {
  const bind = arm(side, m);
  w.loft(tint, bind, 12, [
    [-0.49, 0.051], [-0.446, 0.068], [-0.328, 0.078], [-0.288, 0.066, 0.067, 0, 0, 0.5],
    [-0.256, 0.077], [-0.236, 0.07, 0.076, 0, 0, 0.71], [-0.095, 0.089],
    [-0.028, 0.094], [0.032, 0.08], [0.065, 0.043],
  ]);
  w.loft(SHELL, bind, 12, [[-0.205, 0.077], [-0.198, 0.081], [-0.143, 0.088], [-0.135, 0.084]]);
  w.loft(INK, bind, 12, [[-0.527, 0.047], [-0.509, 0.058], [-0.457, 0.063], [-0.445, 0.069]]);
  w.loft(LAMP, bind, 12, [[-0.486, 0.063], [-0.474, 0.064]], { kind: GLOW });
  const glove = JOINT[hand(side)];
  w.loft(FABRIC, glove, 10, [[-0.686, 0.018, 0.039], [-0.642, 0.035, 0.055], [-0.582, 0.041, 0.059], [-0.519, 0.041, 0.043]], { round: 3 });
  w.oval(INK, glove, -side * 0.023, -0.597, -0.055, 0.026, 0.05, 0.023);
}

function trousers(w: MeshWriter, m: Measure, side: Side, tint: number) {
  const bind = leg(side, m);
  w.loft(FABRIC, bind, 12, [
    [-0.77, 0.056], [-0.708, 0.07], [-0.63, 0.082], [-0.53, 0.075],
    [-0.462, 0.07, 0.08, 0, 0, 0.5], [-0.42, 0.078, 0.092], [-0.38, 0.081, 0.086],
    [-0.35, 0.078, 0.081, 0, 0, 0.63], [-0.245, 0.09, 0.096], [-0.14, 0.095, 0.106],
    [-0.037, 0.097, 0.103], [0.028, 0.079, 0.082],
  ], { round: 2.6 });
  panel(w, bind, INK, side * 0.089, -0.205, 0, 0.055, 0.168, 0.138);
  panel(w, bind, tint, side * 0.118, -0.165, 0, 0.008, 0.024, 0.094);
  panel(w, bind, SEAM, 0, -0.401, -0.077, 0.128, 0.145, 0.051);
  w.loft(INK, bind, 12, [[-0.756, 0.052], [-0.716, 0.059], [-0.702, 0.079], [-0.672, 0.08]]);
}

function boot(w: MeshWriter, side: Side, tint: number) {
  const bind = JOINT[foot(side)];
  w.loft(INK, bind, 14, [[0, 0.076, 0.141, -0.051], [0.038, 0.078, 0.143, -0.051]], { round: 3.6 });
  w.loft(SHELL, bind, 14, [
    [0.036, 0.078, 0.14, -0.051], [0.067, 0.079, 0.14, -0.05], [0.09, 0.075, 0.126, -0.041],
    [0.122, 0.069, 0.086, 0], [0.172, 0.079, 0.082], [0.193, 0.081, 0.084],
  ], { round: 3 });
  panel(w, bind, tint, 0, 0.098, 0.08, 0.104, 0.042, 0.026, GLOW);
  panel(w, bind, INK, 0, 0.13, -0.086, 0.105, 0.04, 0.043);
}

export function buildBase(tint: number): { geometry: THREE.BufferGeometry; measure: Measure } {
  const m = measure();
  const w = new MeshWriter();
  jacket(w, tint);
  helmet(w, tint, tint % 3);
  for (const side of SIDES) {
    const sideways = new THREE.Matrix4().makeRotationZ((side * Math.PI) / 2).setPosition(m.joints[JOINT[upperArm(side)]]);
    w.within(sideways, () => sleeve(w, m, side, tint));
    w.within(new THREE.Matrix4().setPosition(m.joints[JOINT[upperLeg(side)]]), () => trousers(w, m, side, tint));
    w.within(new THREE.Matrix4().setPosition(m.joints[JOINT[foot(side)]].x, 0, 0), () => boot(w, side, tint));
  }
  return { geometry: w.finish(), measure: m };
}
