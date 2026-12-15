// The placeholder is a single continuous surface. Build a small control mesh in
// the rig's T-pose, round it once and skin the result on the shared skeleton.
import * as THREE from 'three';
import { JOINT, SIDES, type Measure, type Side, foot, hand, lowerArm, lowerLeg, measure, upperArm, upperLeg } from './skeleton';
import { MeshWriter, SPIRIT, type Binding } from './writer';

type Ring = number[];
type Profile = [height: number, width: number, depth: number, z?: number, offset?: number];

function sculpt() {
  const points: THREE.Vector3[] = [];
  const faces: Ring[] = [];
  const point = (x: number, y: number, z: number) => points.push(new THREE.Vector3(x, y, z)) - 1;
  function join(a: Ring, b: Ring, reverse = false, skipShoulders = false) {
    for (let i = 0; i < a.length; i++) {
      if (skipShoulders && [3, 4, 11, 12].includes(i)) continue;
      const j = (i + 1) % a.length;
      const face = [a[i], a[j], b[j], b[i]];
      faces.push(reverse ? face.reverse() : face);
    }
  }

  // Front to back along the right, then back along the left. Narrow the
  // waist and lift the sternum, curving the upper back into the nape.
  const body: Profile[] = [
    [0.897, 0.168, 0.104, 0.014], [0.976, 0.164, 0.109, 0.013],
    [1.058, 0.136, 0.088, 0.005], [1.111, 0.128, 0.085, 0.001],
    [1.186, 0.148, 0.099, -0.003], [1.311, 0.16, 0.112, -0.005],
    [1.377, 0.167, 0.108], [1.44, 0.171, 0.081, 0.006],
    [1.453, 0.106, 0.065, 0.009], [1.477, 0.055, 0.053, 0.011],
    [1.516, 0.046, 0.048, 0.01], [1.532, 0.053, 0.066, -0.007],
    [1.551, 0.067, 0.091, -0.011], [1.61, 0.083, 0.102, -0.006],
    [1.662, 0.085, 0.098, 0.001], [1.702, 0.069, 0.079, 0.004],
    [1.728, 0.039, 0.045, 0.004], [1.734, 0.015, 0.017, 0.004],
  ];
  const rings = body.map(([y, w, d, z = 0], i) => Array.from({ length: 16 }, (_, j) => {
    if (i === 6 && j % 8 === 4) return -1; // openings for the arms
    const a = j * Math.PI / 8;
    const front = Math.max(0, Math.cos(a));
    const chin = i === 12 ? 0.037 : i === 11 ? 0.018 : 0;
    return point(w * Math.sin(a), y - chin * front ** 3, z - d * Math.cos(a));
  }));
  for (let i = 1; i < rings.length; i++) join(rings[i - 1], rings[i], false, i === 6 || i === 7);
  faces.push(rings[rings.length - 1]);
  const bridge = point(0, 0.806, 0.002);

  // Sections from the upper thigh to the sole. The calf sits behind the
  // shin, and a narrow heel opens out into a longer forefoot.
  const leg: Profile[] = [
    [0.852, 0.082, 0.1, 0.013], [0.789, 0.081, 0.093, 0.004],
    [0.696, 0.072, 0.083, -0.006], [0.578, 0.055, 0.063, -0.009],
    [0.507, 0.048, 0.056, -0.008], [0.473, 0.047, 0.053, -0.003],
    [0.414, 0.053, 0.061, 0.011, 0.004], [0.35, 0.051, 0.061, 0.016, 0.006],
    [0.253, 0.036, 0.044, 0.013], [0.153, 0.026, 0.032, 0.006],
    [0.1, 0.028, 0.036, 0.004], [0.071, 0.034, 0.056, -0.006],
    [0.042, 0.042, 0.095, -0.036], [0.025, 0.045, 0.109, -0.048],
    [0.001, 0.042, 0.108, -0.047], [0, 0.032, 0.09, -0.046],
  ];
  // Distance from the shoulder, radii in Y and Z, then the sweep in Z and Y.
  const arm: Profile[] = [
    [0.017, 0.064, 0.064, 0, -0.008], [0.072, 0.062, 0.062, 0, -0.002],
    [0.127, 0.048, 0.052], [0.193, 0.045, 0.051, -0.001],
    [0.254, 0.035, 0.038, 0.003], [0.279, 0.035, 0.039, 0.005],
    [0.334, 0.042, 0.044, 0.006], [0.392, 0.039, 0.042, 0.004],
    [0.477, 0.025, 0.03], [0.522, 0.021, 0.027, -0.002],
    [0.554, 0.025, 0.039, -0.006, -0.002], [0.591, 0.025, 0.044, -0.006, -0.004],
    [0.626, 0.019, 0.038, 0, -0.007], [0.68, 0.013, 0.031, -0.001, -0.015],
    [0.699, 0.008, 0.013, -0.006, -0.023],
  ];
  for (const side of SIDES) {
    // Each half of the lowest torso ring and a shared central edge form a leg socket.
    let thigh = Array.from({ length: 9 }, (_, i) => rings[0][(16 + side * i) % 16]);
    thigh.push(bridge);
    for (const [y, w, d, z = 0, offset = 0] of leg) {
      const next = thigh.map((_, j) => {
        const a = (j - 1.5) * Math.PI / 5;
        return point(side * (0.083 + offset + w * Math.sin(a)), y, z - d * Math.cos(a));
      });
      join(thigh, next, side > 0);
      thigh = next;
    }
    faces.push(side > 0 ? thigh.reverse() : thigh);

    const socket = (i: number, j: number) => rings[i][(16 + side * j) % 16];
    let armRing = [socket(5, 3), socket(5, 4), socket(5, 5), socket(6, 5),
      socket(7, 5), socket(7, 4), socket(7, 3), socket(6, 3)];
    for (const [out, w, d, z = 0, lift = 0] of arm) {
      const next = armRing.map((_, j) => {
        const a = (j - 1) * Math.PI / 4;
        const thumb = j === 0 && out >= 0.554 && out < 0.626 ? 0.021 : 0;
        return point(side * (0.178 + out), 1.4 + lift - w * Math.cos(a) - thumb, z + d * Math.sin(a) - thumb);
      });
      join(armRing, next, side < 0);
      armRing = next;
    }
    faces.push(side < 0 ? armRing.reverse() : armRing);
  }
  return { points, faces };
}

// Split each face into quads. Sharing the edge midpoints keeps normals
// continuous even where the shoulder and hip loops change direction.
function subdivide({ points, faces }: ReturnType<typeof sculpt>) {
  const edges = new Map<number, number>();
  const count = points.length;
  const index: number[] = [];
  function midpoint(a: number, b: number) {
    const key = Math.min(a, b) * count + Math.max(a, b);
    if (!edges.has(key)) edges.set(key, points.push(points[a].clone().lerp(points[b], 0.5)) - 1);
    return edges.get(key)!;
  }
  for (const face of faces) {
    const n = face.length;
    const centre = new THREE.Vector3();
    for (const v of face) centre.add(points[v]);
    const c = points.push(centre.divideScalar(n)) - 1;
    const edge = face.map((a, i) => midpoint(a, face[(i + 1) % n]));
    face.forEach((v, i) => index.push(v, edge[i], c, v, c, edge[(i + n - 1) % n]));
  }
  // Average the surrounding quad centres twice to round the silhouette.
  for (let pass = 0; pass < 2; pass++) {
    const sum = points.map(() => new THREE.Vector3());
    const degree = new Uint8Array(points.length);
    const centre = new THREE.Vector3();
    for (let i = 0; i < index.length; i += 6) {
      const quad = [index[i], index[i + 1], index[i + 2], index[i + 5]];
      centre.setScalar(0);
      for (const v of quad) centre.add(points[v]);
      for (const v of quad) {
        sum[v].add(centre);
        degree[v]++;
      }
    }
    points.forEach((p, i) => p.copy(sum[i]).divideScalar(4 * degree[i]));
  }
  return { points, index };
}

const blend = (a: number, b: number, t: number): Binding => [a, b, THREE.MathUtils.smoothstep(t, 0, 1)];

function skin(p: THREE.Vector3, m: Measure): Binding {
  const side: Side = p.x > 0 ? 1 : -1;
  const x = Math.abs(p.x);
  const y = p.y;
  const shoulder = m.joints[JOINT[upperArm(side)]];
  if (y > 1.26 && y < 1.47 && x > 0.118) {
    const out = x - Math.abs(shoulder.x);
    if (out < 0.065) return blend(JOINT.chest, JOINT[upperArm(side)], (out + 0.043 + (y - 1.4) * 0.36) / 0.103);
    if (out < m.arm.upper + 0.07) return blend(JOINT[upperArm(side)], JOINT[lowerArm(side)], (out - m.arm.upper + 0.055) / 0.11);
    return blend(JOINT[lowerArm(side)], JOINT[hand(side)], (out - m.arm.upper - m.arm.lower + 0.035) / 0.07);
  }
  if (y < 0.97) {
    const hip = m.joints[JOINT[upperLeg(side)]].y;
    const knee = hip - m.leg.upper;
    if (y > knee + 0.12) return blend(JOINT[upperLeg(side)], JOINT.hips, (y - hip + 0.1 + 0.09 * Math.exp(-x * x * 620)) / 0.17);
    if (y > 0.21) return blend(JOINT[lowerLeg(side)], JOINT[upperLeg(side)], (y - knee + 0.075) / 0.15);
    return blend(JOINT[foot(side)], JOINT[lowerLeg(side)], (y - knee + m.leg.lower + 0.02) / 0.07);
  }
  if (y < 1.1) return blend(JOINT.hips, JOINT.spine, (y - 0.97) / 0.13);
  if (y < 1.4) return blend(JOINT.spine, JOINT.chest, (y - 1.1) / 0.16);
  if (y < 1.5) return blend(JOINT.chest, JOINT.neck, (y - 1.43) / 0.07);
  return blend(JOINT.neck, JOINT.head, (y - 1.5) / 0.045);
}

function template(m: Measure) {
  const { points, index } = subdivide(sculpt());
  const writer = new MeshWriter();
  const normal = new THREE.Vector3();
  for (const p of points) writer.add(p, normal, 0xffffff, skin(p, m), 1, SPIRIT);
  for (let i = 0; i < index.length; i += 3) writer.triangle(index[i], index[i + 2], index[i + 1]);
  const geometry = writer.finish();
  geometry.computeVertexNormals();
  return geometry;
}

let base: THREE.BufferGeometry | undefined;

export function buildBase(tint: number): { geometry: THREE.BufferGeometry; measure: Measure } {
  const m = measure();
  base ??= template(m);
  const geometry = base.clone();
  const color = new THREE.Color(tint);
  const dye = geometry.getAttribute('dye');
  for (let i = 0; i < dye.count; i++) dye.setXYZ(i, color.r, color.g, color.b);
  return { geometry, measure: m };
}
