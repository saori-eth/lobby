// Data only. No object from the author crosses this boundary.
import { checkShapes, motions } from '../../wasm/mv_mesh_web.js';

export interface Shape {
  kind: number;
  finish: number;
  colour: number;
  values: number[];
  /** Which of the block's painted sheets it has, from 1 on (./WallSheets), or 0 for none. */
  sheet?: number;
  /** What it is part of that moves. */
  moves?: Moving;
}

/** Shapes that move as one. */
export interface Moving {
  /** The number of the motion, from 0 (`motionsOf`), and how much later than that it is, in its ways round. */
  motion: number; delay: number;
  /** What it turns and grows around, in metres from the middle of the floor. */
  around: [number, number, number];
  /** Whether it stays where it is, and only what it shines with changes. */
  still: boolean;
}

/** How something moves: so many poses, one more than `parts`, between which it goes in a straight line, or in each of which it stays until the next (`steps`). */
export interface Motion {
  parts: number; steps: boolean;
  /** How many times it goes round in an hour. */
  loops: number;
  /** The same for motions with the same poses, whoever has them, and only hardly ever for others: whoever goes by it compares the poses too (`Motions` in ./BuildingMaterial). */
  key: string;
  /** `POSE` numbers each: how far it is moved, how bright it is, how it is turned as a quaternion, how large it is, and 0. */
  poses: Float32Array<ArrayBuffer>;
}
export const POSE = 12;

// These are the rule's (packages/mesh/src/shapes.rs).
const MAX_BYTES = 418_126, MAX_HEIGHT = 500, MAX_SIDE = 232, PAINT = 5, MOTION = 6;
/** In a block higher than this many metres heights are in 1/64 m, and in every other in 1/256 m as all else is. */
const TALL = 127;

/** Pass only a private, fixed buffer taken from the sandbox. */
export function readShapes(bytes: Uint8Array, size: readonly number[]) {
  if (bytes.byteLength > MAX_BYTES || !(bytes.buffer instanceof ArrayBuffer) ||
      size.length !== 3 || !size.every((n,i) => Number.isInteger(n) && n > 0 && n <= (i === 1 ? MAX_HEIGHT : MAX_SIDE))) {
    throw Error('Invalid exterior input');
  }
  const triangles = checkShapes(bytes, size[0], size[1], size[2]);
  return { triangles, shapes: decodeShapes(bytes, size[1]) };
}

/** The production gate has already run the same rule in its worker. `height` is the block's. */
export function decodeShapes(bytes: Uint8Array, height: number): Shape[] {
  const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const shapes: Shape[] = [], rise = height > TALL ? 64 : 256;
  for (let i = 0; i < bytes.length && bytes[i] < PAINT;) {
    const kind = bytes[i], finish = bytes[i+1] & 7, sheet = bytes[i+1] >> 3, points = bytes[i+5];
    const colour = bytes[i+2] << 16 | bytes[i+3] << 8 | bytes[i+4];
    const count = [6, 8, 8, 6, 2 + 2 * points][kind];
    i += 6;
    const values = [];
    for (let k = 0; k < count; k++, i += 2) values.push(data.getInt16(i, true) / ((kind === 4 ? k < 2 : k === 1 || k === 4) ? rise : 256));
    shapes.push({ kind, finish, colour, values, ...(sheet && { sheet }) });
  }
  for (const { first, count, ...moves } of groupsOf(bytes, rise)) for (const shape of shapes.slice(first, first + count)) shape.moves = moves;
  return shapes;
}

/** Where in a description the shapes end, and what comes after them, if there is any of it: what moves, and what is painted. */
function parts(bytes: Uint8Array): { shapes: number; motion?: Uint8Array; paint?: Uint8Array } {
  let i = 0;
  while (i < bytes.length && bytes[i] < PAINT) i += 6 + 2 * ([6, 8, 8, 6, 2 + 2 * bytes[i+5]][bytes[i]] ?? Infinity);
  const shapes = Math.min(i, bytes.length), after = bytes[i] === MOTION ? i + 6 + (bytes[i+2] | bytes[i+3] << 8 | bytes[i+4] << 16) : i;
  return { shapes, ...(after > i && { motion: bytes.subarray(i, after) }), ...(after < bytes.length && { paint: bytes.subarray(after) }) };
}

/** What moves of a checked description. The poses are the rule's (packages/mesh/src/motion.rs), which is asked for them where somebody draws it (`motionsOf`). */
function groupsOf(bytes: Uint8Array, rise: number): (Moving & { first: number; count: number })[] {
  const { motion } = parts(bytes);
  if (!motion) return [];
  const data = new DataView(motion.buffer, motion.byteOffset, motion.byteLength), has: number[] = [], groups = [];
  let i = 6, last = 0;
  for (let n = 0; n < motion[1]; n++) {
    has.push(motion[i]);
    i += 4 + 2 * (motion[i+1] + (motion[i] >> 6 & 1)) * [3, 4, 3, 1].reduce((sum, wide, bit) => sum + (motion[i] >> bit & 1) * wide, 0);
  }
  for (let left = data.getUint16(i, true), at = i + 2; left > 0; left--, at += 14) {
    const [number, delay, gap, count] = [0, 2, 4, 6].map((off) => data.getUint16(at + off, true)), [x, y, z] = [8, 10, 12].map((off) => data.getInt16(at + off, true));
    groups.push({ motion: number, delay: delay / 65536, around: [x / 256, y / rise, z / 256] as Moving['around'], still: !(has[number] & 7), first: last + gap, count });
    last += gap + count;
  }
  return groups;
}

function keyOf(poses: Float32Array<ArrayBuffer>): string {
  let [a, b] = [0x811c9dc5, 0x9e3779b9];
  for (const n of new Uint32Array(poses.buffer, poses.byteOffset, poses.length)) { a = Math.imul(a ^ n, 0x01000193); a ^= a >>> 15; b = Math.imul(b + n, 0x85ebca6b); b ^= b >>> 13; }
  return `${poses.length}:${a >>> 0}:${b >>> 0}`;
}

/** How what moves of a checked description does. */
export function motionsOf(bytes: Uint8Array, height: number): Motion[] {
  if (!parts(bytes).motion) return [];
  const numbers = motions(bytes, height), all: Motion[] = [];
  for (let n = 0, i = 2; n < numbers[0]; n++) {
    const count = Math.abs(numbers[i]), end = i + 2 + (count + 1) * POSE;
    const poses = numbers.slice(i + 2, end) as Motion['poses'];
    all.push({ parts: count, steps: numbers[i] < 0, loops: numbers[i+1], key: keyOf(poses), poses });
    i = end;
  }
  return all;
}

/** The records of the shapes alone, the one of what moves, and what the author wrote of the sheets they are painted with. */
export function cutPaint(bytes: Uint8Array): { shapes: Uint8Array; motion?: Uint8Array; text?: string } {
  const { shapes, motion, paint } = parts(bytes);
  return { shapes: bytes.subarray(0, shapes), ...(motion && { motion }), ...(paint && { text: new TextDecoder().decode(paint.subarray(6)) }) };
}
