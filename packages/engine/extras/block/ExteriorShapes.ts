// Data only. No object from the author crosses this boundary.
import { checkShapes } from '../../wasm/mv_mesh_web.js';

export interface Shape {
  kind: number;
  finish: number;
  colour: number;
  values: number[];
  /** Which of the block's painted sheets it has, from 1 on (./WallSheets), or 0 for none. */
  sheet?: number;
}

// These are the rule's (packages/mesh/src/shapes.rs).
const MAX_SHAPES = 4096, MAX_RECORD = 74, MAX_HEIGHT = 500, MAX_SIDE = 232, PAINT = 5;
/** In a block higher than this many metres heights are in 1/64 m, and in every other in 1/256 m as all else is. */
const TALL = 127;

/** Pass only a private, fixed buffer taken from the sandbox. */
export function readShapes(bytes: Uint8Array, size: readonly number[]) {
  if (bytes.byteLength > MAX_SHAPES * MAX_RECORD || !(bytes.buffer instanceof ArrayBuffer) ||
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
  for (let i = 0; i < bytes.length && bytes[i] !== PAINT;) {
    const kind = bytes[i], finish = bytes[i+1] & 7, sheet = bytes[i+1] >> 3, points = bytes[i+5];
    const colour = bytes[i+2] << 16 | bytes[i+3] << 8 | bytes[i+4];
    const count = [6, 8, 8, 6, 2 + 2 * points][kind];
    i += 6;
    const values = [];
    for (let k = 0; k < count; k++, i += 2) values.push(data.getInt16(i, true) / ((kind === 4 ? k < 2 : k === 1 || k === 4) ? rise : 256));
    shapes.push({ kind, finish, colour, values, ...(sheet && { sheet }) });
  }
  return shapes;
}

/** The records of the shapes alone, and what the author wrote of the sheets they are painted with, which comes after them. */
export function cutPaint(bytes: Uint8Array): { shapes: Uint8Array; text?: string } {
  let i = 0;
  while (i < bytes.length && bytes[i] !== PAINT) i += 6 + 2 * ([6, 8, 8, 6, 2 + 2 * bytes[i+5]][bytes[i]] ?? Infinity);
  if (i >= bytes.length) return { shapes: bytes };
  return { shapes: bytes.subarray(0, i), text: new TextDecoder().decode(bytes.subarray(i + 6)) };
}
