// The outside of a block as its host sends it, compressed with zlib. Group matching
// bytes across shapes, so runs of identical finishes and dimensions stay cheap.
// If anything moves, their number says so (`MOVES`), and how long the record of that is comes after them, and the record as it is. Then comes what they are painted with, packed (./WallSheets).
import { LIMIT } from './ExteriorReport';
import { cutPaint } from './ExteriorShapes';
import { WALL_BYTES, packWalls, sheetsOf, unpackWalls, type WallSheet } from './WallSheets';

const MAX_SHAPES = 4096;
const MAX_RECORD = 74;
/** Added to the number of the shapes if some of them move. */
const MOVES = 0x8000;
/** The most bytes that say what moves (packages/mesh/src/motion.rs). */
const MAX_MOTION = 6 + 32 * (4 + 65 * 11 * 2) + 2 + 256 * 14;

function length(kind: number, points: number): number {
  if (kind === 4 && points >= 3 && points <= 16) return 10 + points * 4;
  if (kind === 0 || kind === 3) return 18;
  if (kind === 1 || kind === 2) return 22;
  throw Error('Invalid shape');
}

/** Report the compressed size even when the drawing is too large to publish. */
export interface Compression {
  compressedBytes: number | null;
  exterior?: Uint8Array;
  /** What is wrong with what it is painted with, in words for its author. Then there is no drawing. */
  wrong?: string;
}

/** The outside of a block: the records of its shapes and of what moves of them (./ExteriorShapes), not checked yet, and the sheets they are painted with. */
export interface Expanded {
  shapes: Uint8Array;
  sheets: WallSheet[];
}

/** Only called on an already checked outside. A host must refuse a drawing it cannot measure. */
export async function compressExterior(given: Uint8Array): Promise<Compression> {
  if (!given.length) return { compressedBytes: 0 };
  const { shapes: raw, motion, text } = cutPaint(given);
  let walls: Uint8Array = new Uint8Array();
  try {
    if (text !== undefined) walls = packWalls(sheetsOf(text));
  } catch (error) {
    return { compressedBytes: null, wrong: (error as Error).message };
  }
  if (walls.length > WALL_BYTES) return { compressedBytes: null, wrong: `the sheets take ${walls.length} bytes, and at most ${WALL_BYTES} are allowed: use fewer strokes` };
  try {
    const records: Uint8Array[] = [];
    for (let i = 0; i < raw.length;) {
      const end = i + length(raw[i], raw[i + 5]);
      if (end > raw.length || records.length >= MAX_SHAPES) return { compressedBytes: null };
      records.push(raw.subarray(i, end));
      i = end;
    }
    const bytes = new Uint8Array(2 + raw.length + (motion ? 2 + motion.length : 0) + walls.length), data = new DataView(bytes.buffer);
    data.setUint16(0, records.length + (motion ? MOVES : 0), true);
    let to = 2;
    for (let column = 0; column < MAX_RECORD; column++) {
      for (const record of records) if (column < record.length) bytes[to++] = record[column];
    }
    if (motion) {
      data.setUint16(to, motion.length, true);
      bytes.set(motion, to + 2);
      to += 2 + motion.length;
    }
    bytes.set(walls, to);
    const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate'));
    const packed = new Uint8Array(await new Response(stream).arrayBuffer());
    return { compressedBytes: packed.length, exterior: packed.length <= LIMIT ? packed : undefined };
  } catch {
    return { compressedBytes: null };
  }
}

/** Bound inflation before unpacking. The caller still has to run the mesh rule on the shapes. */
export async function expandExterior(packed: Uint8Array): Promise<Expanded> {
  if (!packed.length || packed.length > LIMIT) throw Error('Invalid exterior length');
  const reader = new Blob([packed.slice()]).stream().pipeThrough(new DecompressionStream('deflate')).getReader();
  const bytes = new Uint8Array(4 + MAX_SHAPES * MAX_RECORD + MAX_MOTION + WALL_BYTES);
  let end = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (end + value.length > bytes.length) {
      await reader.cancel();
      throw Error('Oversized exterior');
    }
    bytes.set(value, end);
    end += value.length;
  }
  const data = new DataView(bytes.buffer), said = data.getUint16(0, true), count = said & ~MOVES;
  if (!count || count > MAX_SHAPES || end < 2 + count * 6) throw Error('Invalid shape count');
  const offsets = [0];
  for (let i = 0; i < count; i++) {
    offsets.push(offsets[i] + length(bytes[2 + i], bytes[2 + 5 * count + i]));
  }
  let after = 2 + offsets[count];
  const motion = said & MOVES ? data.getUint16(after, true) : 0;
  if (said & MOVES) after += 2;
  if (after + motion > end || motion > MAX_MOTION) throw Error('Invalid exterior length');
  const raw = new Uint8Array(offsets[count] + motion);
  let from = 2;
  for (let column = 0; column < MAX_RECORD; column++) {
    for (let i = 0; i < count; i++) {
      if (offsets[i] + column < offsets[i + 1]) raw[offsets[i] + column] = bytes[from++];
    }
  }
  raw.set(bytes.subarray(after, after + motion), offsets[count]);
  return { shapes: raw, sheets: unpackWalls(bytes.slice(after + motion, end)) };
}
