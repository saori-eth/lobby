// What goes between the page and the workers that bake the street's light (./lightWorker).

import type { Shape } from '../block/ExteriorShapes';

export type ToBaker =
  /** The building `id` stands around `x`, `z`, or with null is gone. */
  | { say: 'building'; id: string; solids: Float32Array | null; x: number; z: number }
  /** What glows on these solids around `x`, `z`? The answer has the same `id`. */
  | { say: 'shine'; id: string; solids: Float32Array; x: number; z: number }
  | { say: 'posts'; places: Float32Array }
  /** How does the haze glow for an eye at this place (`LightBaker.haze`)? */
  | { say: 'haze'; x: number; y: number; z: number }
  | { say: 'bake'; ring: number; tx: number; tz: number };

export type FromBaker =
  | { say: 'tile'; ring: number; tx: number; tz: number; bytes: Uint8Array<ArrayBuffer> }
  | { say: 'haze'; bytes: Uint8Array<ArrayBuffer> }
  /** The glows that were asked for with `shine` (./Glows). */
  | { say: 'glows'; id: string; glows: Float32Array<ArrayBuffer> };

export function packSolids(shapes: readonly Shape[]): Float32Array<ArrayBuffer> {
  const all = new Float32Array(shapes.reduce((sum, { values }) => sum + 4 + values.length, 0));
  let at = 0;
  for (const { kind, finish, colour, values } of shapes) {
    all.set([kind, finish, colour, values.length], at);
    all.set(values, at + 4);
    at += 4 + values.length;
  }
  return all;
}

export function readSolids(all: Float32Array): Shape[] {
  const shapes: Shape[] = [];
  for (let at = 0; at < all.length; at += 4 + all[at + 3]) {
    shapes.push({ kind: all[at], finish: all[at + 1], colour: all[at + 2], values: [...all.subarray(at + 4, at + 4 + all[at + 3])] });
  }
  return shapes;
}
