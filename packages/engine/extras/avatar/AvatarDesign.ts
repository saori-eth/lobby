// A small drawing in the rest pose. Only these numbers cross the link. Both an edit
// and a peer's drawing go through the same checks before they can make a mesh.
import * as THREE from 'three';
import { BODIES, JOINTS, measure, type Body } from './AvatarSkeleton';
import { drawLook, lookBytes, readLook } from './AvatarLook';
import { MATTE, MeshWriter } from './AvatarWriter';
import type { SculptModel } from '../sculpt/SculptModel';

export const TRIANGLES = 5000;
export const MAX_SIDES = 32;
export const MAX_BANDS = 16;
export const DESIGN_BYTES = 900; // 1,200 base64 characters, leaving room in About for the device record.
export const shapes = ['box', 'gem', 'triangle', 'tube', 'oval'];
export const sizes = [6, 6, 9, 9, 8];
const plans = BODIES.map(body => measure(body).joints);
const names: readonly string[] = JOINTS;
type Point = [number, number, number];

export interface Design {
  body: Body;
  scale: THREE.Vector3;
  legless: boolean;
  bytes: number;
  code: string;
  geometry: THREE.BufferGeometry;
  triangles: number;
  /** A sculpted one (../sculpt), which came as a file and not as a drawing. It has bones of its own measures and is drawn by its own material. */
  sculpt?: SculptModel;
}

// Only resolution counts are stored literally. All other part arguments use signed 5 mm units.
function resolution(shape: string, at: number): boolean {
  return (shape === 'tube' && at === 8) || (shape === 'oval' && at >= 6);
}

// Closed ellipsoid with shared poles. Its normal follows the gradient of the
// ellipsoid, so varying the number of sides only changes the silhouette.
function oval(writer: MeshWriter, dye: number, joint: number, center: THREE.Vector3, radius: THREE.Vector3,
  sides: number, bands: number, surface: number): void {
  const direction = new THREE.Vector3(), position = new THREE.Vector3(), normal = new THREE.Vector3();
  const add = (x: number, y: number, z: number) => {
    direction.set(x, y, z);
    position.copy(direction).multiply(radius).add(center);
    normal.copy(direction).divide(radius).normalize();
    return writer.add(position, normal, dye, joint, 1, surface);
  };
  const bottom = add(0, -1, 0), top = add(0, 1, 0);
  let previous = bottom;
  for (let band = 1; band < bands; band++) {
    const angle = Math.PI * (band / bands - 0.5);
    const r = Math.cos(angle), y = Math.sin(angle);
    const first = add(0, y, r);
    for (let i = 1; i < sides; i++) {
      const a = 2 * Math.PI * i / sides;
      add(r * Math.sin(a), y, r * Math.cos(a));
    }
    for (let i = 0; i < sides; i++) {
      const j = (i + 1) % sides;
      if (band === 1) writer.triangle(bottom, first + j, first + i);
      else {
        writer.triangle(previous + i, previous + j, first + j);
        writer.triangle(previous + i, first + j, first + i);
      }
      if (band === bands - 1) writer.triangle(first + i, first + j, top);
    }
    previous = first;
  }
}

/** Checks the numbers of one part and packs them. A mount's parts take the same ones (./MountDesign). */
export function packShape(bytes: number[], shape: string, args: number[], fail: (why: string) => never, unit = 5): void {
  for (const [i, arg] of args.entries()) {
    if (resolution(shape, i)) {
      const bands = shape === 'oval' && i === 7;
      const min = bands ? 2 : 3, max = bands ? MAX_BANDS : MAX_SIDES;
      if (!Number.isInteger(arg) || arg < min || arg > max) fail(`use ${min} to ${max} ${bands ? 'bands' : 'sides'}.`);
      bytes.push(arg);
    } else {
      if (!Number.isInteger(arg) || Math.abs(arg) > 127 * unit || arg % unit) fail(`use multiples of ${unit} mm from −${127 * unit} to ${127 * unit}.`);
      bytes.push((arg / unit) & 255);
    }
  }
}

/** Draws one part whose numbers `packShape` has taken, from `origin`, the rest place of its joint. */
export function drawShape(writer: MeshWriter, joint: number, origin: THREE.Vector3, dye: number, shape: string,
  args: number[], fail: (why: string) => never, surface = MATTE): void {
  const point = (i: number) => new THREE.Vector3().fromArray(args, i).multiplyScalar(0.001).add(origin);
  const patch = (...points: THREE.Vector3[]) => writer.patch(dye, joint, points.map(p => p.toArray() as Point), 1, surface);
  const center = point(0);
  if (shape === 'triangle') {
    const b = point(3), c = point(6);
    if (new THREE.Triangle(center, b, c).getArea() < 1e-8) fail('triangle has no area.');
    patch(center, b, c);
  } else if (shape === 'tube') {
    const axis = point(3).sub(center);
    const [r, end, n] = args.slice(6);
    if (!axis.lengthSq() || r <= 0 || end < 0) fail('use distinct ends, a positive start radius and a nonnegative end radius.');
    const turn = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), axis.clone().normalize());
    const ring = (radius: number, at: THREE.Vector3) => Array.from({ length: n }, (_, i) => {
      const a = 2 * Math.PI * i / n;
      return new THREE.Vector3(Math.sin(a), 0, Math.cos(a)).multiplyScalar(radius / 1000).applyQuaternion(turn).add(at);
    });
    const a = ring(r, center), b = ring(end, point(3));
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      if (end) patch(a[i], a[j], b[j], b[i]);
      else patch(a[i], a[j], b[i]);
      if (i > 1) {
        patch(a[0], a[i], a[i - 1]);
        if (end) patch(b[0], b[i - 1], b[i]);
      }
    }
  } else {
    const size = new THREE.Vector3().fromArray(args, 3).multiplyScalar(0.0005);
    if (Math.min(size.x, size.y, size.z) <= 0) fail('all three dimensions must be positive.');
    if (shape === 'oval') {
      oval(writer, dye, joint, center, size, args[6], args[7], surface);
    } else {
      const p = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z).multiply(size).add(center);
      const corners = [[1, 1], [1, -1], [-1, -1], [-1, 1]];
      for (const [x, z] of corners) {
        if (shape === 'gem') {
          patch(p(x, 0, 0), p(0, 1, 0), p(0, 0, z));
          patch(p(x, 0, 0), p(0, 0, z), p(0, -1, 0));
        } else {
          patch(p(x, -1, z), p(z, -1, -x), p(z, 1, -x), p(x, 1, z));
        }
      }
      if (shape === 'box') for (const y of [-1, 1]) patch(...corners.map(([x, z]) => p(x, y, z)));
    }
  }
}

/** Reads the numbers of a part of `shape` back from the bytes `packShape` made of them. */
function readShape(bytes: Uint8Array, at: number, shape: string): number[] {
  return Array.from(bytes.subarray(at, at + sizes[shapes.indexOf(shape)]), (b, j) =>
    resolution(shape, j) ? b : (b > 127 ? b - 256 : b) * 5);
}

/** V1 is the original humanoid. V2 prefixes the same parts with a body ID and
 * three scale percentages. V3 adds a humanoid look before any custom parts. */
export function compileAvatar(source: unknown): Design {
  const input = Array.isArray(source) ? { body: 'humanoid', parts: source } : source;
  if (!input || typeof input !== 'object' || !('body' in input) || !('parts' in input)) {
    throw new Error('Expected a parts array or an object with body and parts.');
  }
  const { body, parts } = input;
  const id = BODIES.indexOf(body as Body);
  if (id < 0) throw new Error('Choose a body from ' + BODIES.join(', ') + '.');
  const dimensions = 'scale' in input ? input.scale : [100, 100, 100];
  if (!Array.isArray(dimensions) || dimensions.length !== 3 ||
    ![0, 1, 2].every(i => Number.isInteger(dimensions[i]) && dimensions[i] >= 50 && dimensions[i] <= 150)) {
    throw new Error('Use three integer scale percentages from 50 to 150.');
  }
  const scale = new THREE.Vector3().fromArray(dimensions).multiplyScalar(0.01);
  const joints = plans[id];
  const base = 'look' in input;
  if (base && id !== 0) throw new Error('Only a humanoid can use look.');
  if (!Array.isArray(parts) || (!parts.length && !base)) throw new Error('Expected a nonempty array of parts in avatar.json.');
  const bytes = base ? [3, id, ...dimensions] : id === 0 && dimensions.every(n => n === 100) ? [1] : [2, id, ...dimensions];
  const writer = new MeshWriter();
  const legless = base && drawLook(writer, bytes, input.look);
  for (const [index, part] of parts.entries()) {
    const fail = (why: string): never => { throw new Error(`Part ${index + 1}: ${why}`); };
    if (!Array.isArray(part)) throw new Error(`Part ${index + 1} must be an array.`);
    const [name, color, shape, ...args] = part;
    const joint = names.indexOf(name);
    const kind = shapes.indexOf(shape);
    if (joint < 0) fail('unknown joint.');
    if (typeof color !== 'string' || !/^#[0-9a-f]{6}$/i.test(color)) fail('use a #rrggbb color.');
    if (kind < 0) fail('unknown shape. Use box, gem, triangle, tube or oval.');
    if (args.length !== sizes[kind]) fail(`the ${shape} shape takes ${sizes[kind]} numbers.`);
    const dye = parseInt(color.slice(1), 16);
    bytes.push(joint, kind, dye >> 16, (dye >> 8) & 255, dye & 255);
    packShape(bytes, shape, args, fail);
    if (bytes.length > DESIGN_BYTES) fail(`over ${DESIGN_BYTES} packed bytes. Use fewer parts.`);
    drawShape(writer, joint, joints[joint], dye, shape, args, fail);
    // Stop expanding a peer's drawing as soon as it crosses the limit.
    if (writer.triangles > TRIANGLES) fail(`${writer.triangles} / ${TRIANGLES} triangles. Remove parts or reduce sides or bands.`);
  }
  const geometry = writer.finish();
  const triangles = writer.triangles;
  geometry.computeBoundingBox();
  const { min, max } = geometry.boundingBox!.clone();
  min.multiply(scale);
  max.multiply(scale);
  const depth = id === 0 ? 0.6 : 1.2;
  if (min.y < Math.fround(-0.06) || max.y > 2.25 || Math.max(-min.x, max.x) > Math.fround(1.2) || Math.max(-min.z, max.z) > Math.fround(depth)) {
    throw new Error(`Keep the scaled rest pose within X ±1200, Y −60 to 2250 and Z ±${depth * 1000} mm.`);
  }
  return { body: BODIES[id], scale, legless, bytes: bytes.length, code: btoa(String.fromCharCode(...bytes)), geometry, triangles };
}

export function unpackAvatar(code: unknown): Design | undefined {
  if (typeof code !== 'string' || !code.length || code.length > DESIGN_BYTES * 4 / 3) return;
  const cached = worn.get(code);
  if (cached) return cached.design;
  try {
    const bytes = Uint8Array.from(atob(code), c => c.charCodeAt(0));
    const version = bytes[0];
    if (version !== 1 && version !== 2 && version !== 3) return;
    const id = version === 1 ? 0 : bytes[1];
    if (!plans[id]) return;
    if (version === 3 && (id !== 0 || bytes.length < 5 + lookBytes)) return;
    const start = version === 1 ? 1 : version === 2 ? 5 : 5 + lookBytes;
    const parts = [];
    for (let i = start; i < bytes.length;) {
      const joint = names[bytes[i++]], kind = bytes[i++];
      if (!joint || !shapes[kind] || i + 3 + sizes[kind] > bytes.length) return;
      const color = '#' + Array.from(bytes.subarray(i, i + 3), b => b.toString(16).padStart(2, '0')).join('');
      i += 3;
      const args = readShape(bytes, i, shapes[kind]);
      parts.push([joint, color, shapes[kind], ...args]);
      i += sizes[kind];
    }
    if (version === 1) return compileAvatar(parts);
    const drawing = { body: BODIES[id], scale: Array.from(bytes.subarray(2, 5)), parts };
    return compileAvatar(version === 3 ? { ...drawing, look: readLook(bytes.subarray(5, start)) } : drawing);
  } catch {
    return;
  }
}

// Meshes can be worn by many people, including the local player. Only the last
// wearer releases the buffers. Drafts and previews never enter this table.
const worn = new Map<string, { design: Design; users: number }>();

export function retainDesign(design: Design): Design {
  let entry = worn.get(design.code);
  if (!entry) {
    entry = { design, users: 0 };
    worn.set(design.code, entry);
  }
  entry.users++;
  return entry.design;
}

export function releaseDesign(design: Design): void {
  const entry = worn.get(design.code)!;
  if (--entry.users) return;
  worn.delete(design.code);
  entry.design.geometry.dispose();
}

export function isWorn(code: string): boolean {
  return worn.has(code);
}
