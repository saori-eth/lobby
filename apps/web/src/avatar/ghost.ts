// A continuous hood and trailing wisp. The usual pose drives the head, spine
// and floating hands, so a ghost can greet a visitor using the same wire pose.
import * as THREE from 'three';
import { JOINT, JOINTS, SIDES, hand, measure } from './skeleton';
import { MeshWriter, GLOW, SPIRIT, type Binding, type Row } from './writer';

// Rings from the tip to the crown. A narrower fold just below the dome
// suggests a head without giving the spirit a neck or a face.
const outline: Row[] = [
  [0.20, 0.002, 0.003], [0.24, 0.016, 0.013], [0.29, 0.033, 0.024],
  [0.36, 0.053, 0.041], [0.43, 0.072, 0.058], [0.50, 0.087, 0.075],
  [0.57, 0.102, 0.093], [0.64, 0.119, 0.108], [0.71, 0.14, 0.124],
  [0.78, 0.163, 0.14], [0.85, 0.185, 0.156], [0.92, 0.201, 0.169],
  [0.99, 0.21, 0.18], [1.06, 0.212, 0.184], [1.13, 0.207, 0.182],
  [1.20, 0.195, 0.174], [1.265, 0.18, 0.16], [1.32, 0.17, 0.151],
  [1.36, 0.176, 0.158], [1.40, 0.2, 0.181], [1.445, 0.225, 0.206],
  [1.50, 0.24, 0.224], [1.56, 0.244, 0.23], [1.62, 0.237, 0.225],
  [1.675, 0.22, 0.21], [1.72, 0.193, 0.185], [1.76, 0.151, 0.146],
  [1.79, 0.098, 0.095], [1.806, 0.047, 0.046], [1.81, 0.005, 0.005],
];

// Blend across each tail link and up into the existing spine and head.
const chain = [
  [0.35, JOINTS.length + 3], [0.50, JOINTS.length + 2],
  [0.65, JOINTS.length + 1], [0.80, JOINTS.length],
  [0.95, JOINT.hips], [1.05, JOINT.spine], [1.22, JOINT.chest],
  [1.39, JOINT.neck], [1.62, JOINT.head],
] as const;

function bind(p: THREE.Vector3): Binding {
  if (p.y <= chain[0][0]) return chain[0][1];
  for (let i = 1; i < chain.length; i++) {
    const [top, b] = chain[i];
    const [bottom, a] = chain[i - 1];
    if (p.y < top) return [a, b, (p.y - bottom) / (top - bottom)];
  }
  return JOINT.head;
}

export function buildGhost(tint: number) {
  const m = measure();
  const w = new MeshWriter();
  w.loft(tint, bind, 36, outline, {
    kind: SPIRIT,
    shape(p, _row, sin, cos) {
      // Soft, twisting flutes in the lower half catch the rim light.
      const ripple = 0.012 * Math.sin(5 * Math.atan2(sin, cos) + 6 * p.y)
        * THREE.MathUtils.smoothstep(p.y, 0.2, 0.47) * (1 - THREE.MathUtils.smoothstep(p.y, 0.82, 1.32));
      p.x += sin * ripple;
      p.z += cos * ripple;
    },
  });
  for (const side of SIDES) {
    // A shorter wisp sweeps out of each fold. The same joints carry all
    // three tips, keeping them together as the ghost banks and turns.
    w.loft(tint, bind, 16, [
      [0.44, 0.002, 0.002, 0.05, side * 0.155],
      [0.49, 0.015, 0.014, 0.047, side * 0.186],
      [0.55, 0.03, 0.024, 0.04, side * 0.208],
      [0.62, 0.043, 0.033, 0.029, side * 0.211],
      [0.69, 0.054, 0.046, 0.014, side * 0.198],
      [0.76, 0.062, 0.065, 0, side * 0.171],
      [0.84, 0.068, 0.073, -0.005, side * 0.146],
      [0.93, 0.058, 0.07, -0.01, side * 0.134],
      [1.04, 0.02, 0.04, -0.01, side * 0.123],
    ], { kind: SPIRIT });

    w.oval(0xe5faff, bind, side * 0.076, 1.54, -0.214, 0.017, 0.041, 0.012, 16, 10, { kind: GLOW });
    const joint = JOINT[hand(side)];
    const wrist = new THREE.Matrix4().makeRotationZ(-side * Math.PI / 2).setPosition(m.joints[joint]);
    w.within(wrist, () => w.loft(tint, joint, 18, [
      [-0.22, 0.003, 0.004, 0.023, 0.055 * side], [-0.17, 0.028, 0.031, 0.015, 0.03 * side], [-0.104, 0.056], [-0.04, 0.071],
      [0.012, 0.068], [0.053, 0.053], [0.074, 0.031], [0.08, 0.005],
    ], { kind: SPIRIT }));
  }
  return { geometry: w.finish(), measure: m };
}

// Extra joints belong only to this mesh. Successive links trail changes of
// direction, then curl back up as the player slows or lowers their head.
export class GhostTail {
  readonly bones = Array.from({ length: 4 }, (_, i) => {
    const bone = new THREE.Bone();
    bone.name = 'wisp' + i;
    bone.position.y = -0.15;
    return bone;
  });

  update(time: number, delta: number, forward: number, strafe: number, height: number) {
    const low = 1 - THREE.MathUtils.smoothstep(height, 1.12, 1.62);
    const speed = THREE.MathUtils.smoothstep(Math.hypot(forward, strafe), 0, 16);
    for (let i = 0; i < this.bones.length; i++) {
      const phase = time * 2.2 - i * 0.77;
      const turn = this.bones[i].rotation;
      const curl = (0.13 + i * 0.085) * (1 - speed) + low * 0.41;
      const pitch = -curl - forward * 0.005 + 0.11 * Math.cos(phase);
      const swing = 0.24 * Math.sin(phase) - strafe * 0.006;
      turn.x = THREE.MathUtils.damp(turn.x, pitch, 12 - i * 2, delta);
      turn.z = THREE.MathUtils.damp(turn.z, swing + (i === 3 ? 0.32 : 0), 10 - i * 2, delta);
    }
  }
}
