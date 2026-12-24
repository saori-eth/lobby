// The surface of a solid as triangles, for as fine a detail as is asked for (surface nets).
import type { Form, Solid } from './solid';

const { abs, hypot } = Math;
/** The space is looked at in blocks of so many cells, and only those near the surface closely. */
const B = 16;
/** The edges of a cell, between its corners: a corner has a 1 for x, a 2 for y and a 4 for z. */
const EDGES = [[0, 1], [2, 3], [4, 5], [6, 7], [0, 2], [1, 3], [4, 6], [5, 7], [0, 4], [1, 5], [2, 6], [3, 7]];
/** The two ways across an edge that goes along x, y or z. */
const U = [[0, 1, 0], [0, 0, 1], [1, 0, 0]], W = [[0, 0, 1], [1, 0, 0], [0, 1, 0]];

/** `fine` is how wide a cell is, in millimetres. */
export function meshed({ d, lo, hi }: Solid, fine: number): Form {
  const low = lo.map((x) => x - fine * 3), n = lo.map((x, k) => Math.ceil((hi[k] - x + fine * 6) / fine / B) * B), [nx, ny, nz] = n;
  if (!n.every((x) => x > 0 && x < 6000)) throw new Error('It is nowhere, or without an end: keep() it within something.');
  const sx = nx + 1;
  const sy = ny + 1;
  const blocks = new Map<number, Float32Array>();
  const N = B + 1;
  const R = B * fine * 0.866 * 1.45;
  const key = (a: number, b: number, c: number) => (c * 4096 + b) * 4096 + a;
  const place: number[] = [];
  const at = new Map<number, number>();
  const quads: number[] = [];
  for (let c = 0; c < nz; c += B)
    for (let b = 0; b < ny; b += B)
      for (let a = 0; a < nx; a += B) {
        if (abs(d(low[0] + (a + B / 2) * fine, low[1] + (b + B / 2) * fine, low[2] + (c + B / 2) * fine)) > R) continue;
        const of = new Float32Array(N * N * N);
        let some = 0;
        for (let k = 0, i = 0; k < N; k++)
          for (let j = 0; j < N; j++)
            for (let h = 0; h < N; h++, i++) if ((of[i] = d(low[0] + (a + h) * fine, low[1] + (b + j) * fine, low[2] + (c + k) * fine)) < 0) some++;
        if (some && some < N * N * N) blocks.set(key(a / B, b / B, c / B), of);
      }
  const id = (x: number, y: number, z: number) => (z * sy + y) * sx + x;
  for (const [k0, of] of blocks) {
    const a = (k0 % 4096) * B, b = (Math.floor(k0 / 4096) % 4096) * B, c = Math.floor(k0 / 4096 / 4096) * B, g = new Float64Array(8);
    for (let k = 0; k < B; k++)
      for (let j = 0; j < B; j++)
        for (let h = 0; h < B; h++) {
          const i = (k * N + j) * N + h;
          let inside = 0;
          for (let q = 0; q < 8; q++) {
            g[q] = of[i + (q & 1) + (q & 2 ? N : 0) + (q & 4 ? N * N : 0)];
            if (g[q] < 0) inside++;
          }
          if (!inside || inside === 8) continue;
          let px = 0, py = 0, pz = 0, m = 0;
          for (const [p, q] of EDGES) {
            if (g[p] < 0 === g[q] < 0) continue;
            const t = g[p] / (g[p] - g[q]);
            px += (p & 1) + ((q & 1) - (p & 1)) * t;
            py += ((p >> 1) & 1) + (((q >> 1) & 1) - ((p >> 1) & 1)) * t;
            pz += (p >> 2) + ((q >> 2) - (p >> 2)) * t;
            m++;
          }
          at.set(id(a + h, b + j, c + k), place.length / 3);
          place.push(low[0] + (a + h + px / m) * fine, low[1] + (b + j + py / m) * fine, low[2] + (c + k + pz / m) * fine);
          // Each edge of the grid that the surface goes through makes a face of the four cells around it.
          const s = g[0] < 0;
          if (g[1] < 0 !== s) quads.push(a + h, b + j, c + k, 0, s ? 1 : 0);
          if (g[2] < 0 !== s) quads.push(a + h, b + j, c + k, 1, s ? 1 : 0);
          if (g[4] < 0 !== s) quads.push(a + h, b + j, c + k, 2, s ? 1 : 0);
        }
  }
  const index: number[] = [];
  for (let i = 0; i < quads.length; i += 5) {
    const [x, y, z, k, s] = [quads[i], quads[i + 1], quads[i + 2], quads[i + 3], quads[i + 4]];
    const [u, w] = [U[k], W[k]];
    const q = [
      at.get(id(x, y, z)),
      at.get(id(x - u[0], y - u[1], z - u[2])),
      at.get(id(x - u[0] - w[0], y - u[1] - w[1], z - u[2] - w[2])),
      at.get(id(x - w[0], y - w[1], z - w[2])),
    ];
    if (q.some((e) => e === undefined)) continue;
    const [p0, p1, p2, p3] = q as number[];
    if (s) index.push(p0, p1, p2, p0, p2, p3);
    else index.push(p0, p2, p1, p0, p3, p2);
  }
  const count = place.length / 3, normal = new Float32Array(count * 3), e = 0.6;
  for (let i = 0; i < count; i++) {
    const [x, y, z] = [place[i * 3], place[i * 3 + 1], place[i * 3 + 2]];
    const a = d(x + e, y, z) - d(x - e, y, z);
    const b = d(x, y + e, z) - d(x, y - e, z);
    const c = d(x, y, z + e) - d(x, y, z - e);
    const l = hypot(a, b, c) || 1;
    normal[i * 3] = a / l;
    normal[i * 3 + 1] = b / l;
    normal[i * 3 + 2] = c / l;
  }
  return { at: Float32Array.from(place), normal, index: Uint32Array.from(index) };
}
