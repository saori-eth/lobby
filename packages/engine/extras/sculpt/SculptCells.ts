// What of a sculpted avatar is where, in coarse cells, for the painter to know what lies in the shade of what (./SculptPainter). It is a picture with three
// directions, of a size that never changes, so that one shader reads everybody's.
import type { Place } from './SculptBones';

/** How many cells there are along z, y and x, and how many of them are left free on each side. */
const COUNTS = [52, 176, 104] as const, FREE = 3;
/** No cell is smaller than this, in the units of the strokes: the light would come through between them. */
const LEAST = 16;

export class Cells {
  static readonly COUNTS = COUNTS;
  /** 255 where something is. They go along z, then y, then x. */
  readonly has = new Uint8Array(COUNTS[0] * COUNTS[1] * COUNTS[2]);
  /** The first corner, and how large a cell is. */
  readonly low: Place;
  readonly size: number;

  constructor(place: ArrayLike<number>) {
    const low = [1e9, 1e9, 1e9], high = [-1e9, -1e9, -1e9];
    for (let i = 0; i < place.length; i++) {
      low[i % 3] = Math.min(low[i % 3], place[i]);
      high[i % 3] = Math.max(high[i % 3], place[i]);
    }
    this.size = Math.max(LEAST, ...COUNTS.map((count, i) => (high[2 - i] - low[2 - i]) / (count - FREE * 2)));
    this.low = [0, 1, 2].map((k) => (low[k] + high[k] - COUNTS[2 - k] * this.size) / 2) as Place;
  }

  /** There is a triangle here. This is done for every one of a mesh, so it makes nothing on its way. */
  fill([ax, ay, az]: Place, [bx, by, bz]: Place, [cx, cy, cz]: Place): void {
    const { size, low: [lx, ly, lz], has } = this, long = Math.sqrt(Math.max((bx - ax) ** 2 + (by - ay) ** 2 + (bz - az) ** 2, (cx - ax) ** 2 + (cy - ay) ** 2 + (cz - az) ** 2, (cx - bx) ** 2 + (cy - by) ** 2 + (cz - bz) ** 2));
    const steps = Math.min(200, Math.ceil((long / size) * 1.3)) || 1, one = 1 / steps, per = 1 / size;
    for (let i = 0; i <= steps; i++) for (let j = 0; j <= steps - i; j++) {
      const s = i * one, t = j * one, r = 1 - s - t;
      const x = Math.floor((ax * r + bx * s + cx * t - lx) * per), y = Math.floor((ay * r + by * s + cy * t - ly) * per), z = Math.floor((az * r + bz * s + cz * t - lz) * per);
      has[(x * COUNTS[1] + y) * COUNTS[0] + z] = 255;
    }
  }
}
