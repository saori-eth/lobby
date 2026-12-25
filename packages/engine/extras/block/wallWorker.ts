// A worker that says what there is to paint of the sheets of painted walls (./WallSheets), for ./WallPictures.
import { Canvas, FINEST, TILE, type Corner, type Sheet } from '../paint/Canvas';
import { Cells, TAKEN } from '../paint/Cells';
import type { WallSheet } from './WallSheets';

/** `number` comes back with the answer. */
export interface ToWalls { number: number; sheet: WallSheet }
export interface FromWalls { number: number; sheet: Sheet; ms: number }

/** What there is to paint of one of them (../paint/Painter): it is flat, and seen from its front. */
export function wallCanvas({ wide, high, dye, made, strokes }: WallSheet): Sheet {
  const place = [0, 0, 0, wide, 0, 0, wide, high, 0, 0, high, 0], canvas = new Canvas(strokes, place, [0, 0, 0, 0]), thing = canvas.thing({ dye, made }), put = strokes.flatMap((_, i) => canvas.seen(i));
  const many = Math.ceil(FINEST / TILE), by = FINEST / many;
  for (let y = 0; y < many; y++) for (let x = 0; x < many; x++) {
    const corners = [[x, y], [x + 1, y], [x + 1, y + 1], [x, y + 1]].map(([u, v]): Corner => ({ spot: [u * by, v * by], at: [(u / many) * wide, (v / many) * high, 0], normal: [0, 0, 1], way: [(u / many) * wide, (v / many) * high], piece: [0, 0], off: [1e3, 1e3, 1e3, 1e3] }));
    canvas.tile([corners], thing, 0, put, [FINEST / wide, FINEST / high], by * by);
  }
  return canvas.sheet(new Cells(place, TAKEN.mount));
}

if ('DedicatedWorkerGlobalScope' in globalThis) {
  const scope = globalThis as unknown as { onmessage: (event: { data: ToWalls }) => void; postMessage(message: FromWalls, transfer: Transferable[]): void };
  scope.onmessage = ({ data: { number, sheet: one } }) => {
    const from = performance.now(), sheet = wallCanvas(one);
    scope.postMessage({ number, sheet, ms: performance.now() - from }, [sheet.corners.buffer, sheet.index.buffer, sheet.table.buffer, sheet.cells.buffer] as Transferable[]);
  };
}
