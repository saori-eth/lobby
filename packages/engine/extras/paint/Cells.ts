// What of an avatar or a mount is where, in coarse cells, for the painter to know what lies in the shade of what (./Painter). It is a picture with three
// directions, of a size that never changes, so that one shader reads everybody's. The cells go along the way first in which there is the most of it.
export type Place = readonly [number, number, number];

/** How many cells there are, along the longest way first, and how many of them are left free on each side. */
const COUNTS = [176, 104, 56] as const, FREE = 3;
/** The ways that light comes from, spread evenly. */
const spread = (count: number): Place[] => Array.from({ length: count }, (_, i): Place => { const y = 1 - (2 * i + 1) / count, out = Math.sqrt(1 - y * y), angle = i * 2.39996; return [Math.cos(angle) * out, y, Math.sin(angle) * out]; });
const WAYS = spread(24);

/** How many of the cells somebody takes, and how large one is at the least, in millimetres. How far light is looked for is told in cells, so a mount, which is larger, has larger ones. */
export const TAKEN = { avatar: [176, 104, 52], mount: [128, 72, 56] } as const;
const LEAST = 4;

export class Cells {
  static readonly COUNTS = COUNTS;
  static readonly spread = spread;
  /** Two numbers for each: 255 where something is, and where something is that turns. */
  readonly has = new Uint8Array(COUNTS[0] * COUNTS[1] * COUNTS[2] * 2);
  /** Its first corner, and how large a cell is, in the units of the places. */
  readonly low: Place;
  readonly size: number;
  /** Which way is the longest, the second and the shortest: 0 for x, 1 for y, 2 for z. */
  readonly order: Place;
  /** How far it is to the next cell along x, y and z, and how many there are. */
  readonly #next: Place;
  readonly #counts: Place;

  constructor(place: ArrayLike<number>, taken: Place, unit = 1) {
    const low = [1e9, 1e9, 1e9], high = [-1e9, -1e9, -1e9];
    for (let i = 0; i < place.length; i++) {
      low[i % 3] = Math.min(low[i % 3], place[i]);
      high[i % 3] = Math.max(high[i % 3], place[i]);
    }
    const order = [2, 1, 0].sort((a, b) => high[b] - low[b] - high[a] + low[a]), by = (of: Place) => [0, 1, 2].map((k) => of[order.indexOf(k)]) as unknown as Place;
    this.order = order as unknown as Place;
    this.#next = by([1, COUNTS[0], COUNTS[0] * COUNTS[1]]);
    this.#counts = by(taken);
    this.size = Math.max(...[0, 1, 2].map((k) => (high[k] - low[k]) / (this.#counts[k] - FREE * 2)), LEAST * unit);
    this.low = [0, 1, 2].map((k) => (low[k] + high[k] - this.#counts[k] * this.size) / 2) as unknown as Place;
  }

  /** There is a triangle here. This is done for every one of a mesh, so it makes nothing on its way. */
  fill([ax, ay, az]: Place, [bx, by, bz]: Place, [cx, cy, cz]: Place, turns = false): void {
    const { size, low: [lx, ly, lz], has } = this, [dx, dy, dz] = this.#next, long = Math.sqrt(Math.max((bx - ax) ** 2 + (by - ay) ** 2 + (bz - az) ** 2, (cx - ax) ** 2 + (cy - ay) ** 2 + (cz - az) ** 2, (cx - bx) ** 2 + (cy - by) ** 2 + (cz - bz) ** 2));
    const steps = Math.min(200, Math.ceil((long / size) * 1.3)) || 1, one = 1 / steps, per = 1 / size;
    for (let i = 0; i <= steps; i++) for (let j = 0; j <= steps - i; j++) {
      const s = i * one, t = j * one, r = 1 - s - t;
      const at = (Math.floor((ax * r + bx * s + cx * t - lx) * per) * dx + Math.floor((ay * r + by * s + cy * t - ly) * per) * dy + Math.floor((az * r + bz * s + cz * t - lz) * per) * dz) * 2;
      has[at] = 255;
      if (turns) has[at + 1] = 255;
    }
  }

  /** How much of the light comes to a place that looks that way, from 0 to 1. What turns is in the shade of what goes with it alone. */
  open(at: Place, normal: Place, turns: boolean): number {
    const { size, low, has } = this, [dx, dy, dz] = this.#next, [cx, cy, cz] = this.#counts, by = 1 / size, [nx, ny, nz] = normal, x0 = (at[0] - low[0]) * by + nx * 1.3, y0 = (at[1] - low[1]) * by + ny * 1.3, z0 = (at[2] - low[2]) * by + nz * 1.3, which = turns ? 1 : 0;
    let open = 0, all = 0;
    for (const [wx, wy, wz] of WAYS) {
      const faces = wx * nx + wy * ny + wz * nz;
      if (faces < 0.1) continue;
      all += faces;
      let step = 0;
      for (; step < 14; step += 1.4) {
        const x = (x0 + wx * step) | 0, y = (y0 + wy * step) | 0, z = (z0 + wz * step) | 0;
        if (x < 0 || y < 0 || z < 0 || x >= cx || y >= cy || z >= cz) { step = 14; break; }
        if (has[(x * dx + y * dy + z * dz) * 2 + which]) break;
      }
      open += faces * Math.min(1, step / 14) ** 1.3;
    }
    return open / all;
  }
}
