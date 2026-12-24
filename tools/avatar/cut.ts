// Brings a sculpt down to a few thousand triangles: first all goes that nobody can see, then every part gives up as much of its shape as any other.
import { MeshoptSimplifier as Simplifier } from 'three/addons/libs/meshopt_simplifier.module.js';
import type { Sculpt } from '../../packages/engine/extras/sculpt/SculptCode';
import type { Part } from './sculpt';
import type { Form } from './solid';

/** How wide the cells are in which it is looked up what is where, and how far above a surface something else covers it, in millimetres. */
const CELL = 3, REACH = 18;
/** A triangle that sees less than this of what is around it is hidden. */
const HIDDEN = 0.014;

/** Which part is where, in cells. */
export class Room {
  readonly lo: number[];
  readonly n: number[];
  readonly has: Uint8Array;
  constructor(forms: Form[]) {
    const lo = [1e9, 1e9, 1e9], hi = [-1e9, -1e9, -1e9];
    for (const { at } of forms)
      for (let i = 0; i < at.length; i++) {
        lo[i % 3] = Math.min(lo[i % 3], at[i]);
        hi[i % 3] = Math.max(hi[i % 3], at[i]);
      }
    this.lo = lo.map((x) => x - 12);
    this.n = lo.map((x, k) => Math.ceil((hi[k] - x + 24) / CELL));
    this.has = new Uint8Array(this.n[0] * this.n[1] * this.n[2]);
    forms.forEach(({ at, index }, part) => {
      for (let t = 0; t < index.length; t += 3) {
        const [a, b, c] = [index[t] * 3, index[t + 1] * 3, index[t + 2] * 3];
        const long = Math.max(
          ...[0, 1, 2].map((k) => Math.max(Math.abs(at[a + k] - at[b + k]), Math.abs(at[b + k] - at[c + k]), Math.abs(at[a + k] - at[c + k]))),
        );
        const m = Math.min(24, Math.ceil((long / CELL) * 1.4)) || 1;
        for (let i = 0; i <= m; i++)
          for (let j = 0; j <= m - i; j++) {
            const u = i / m;
            const v = j / m;
            const w = 1 - u - v;
            const p = this.at(at[a] * w + at[b] * u + at[c] * v, at[a + 1] * w + at[b + 1] * u + at[c + 1] * v, at[a + 2] * w + at[b + 2] * u + at[c + 2] * v);
            if (p >= 0) this.has[p] = part + 1;
          }
      }
    });
  }
  at(x: number, y: number, z: number): number {
    const { lo, n } = this, i = ((x - lo[0]) / CELL) | 0, j = ((y - lo[1]) / CELL) | 0, k = ((z - lo[2]) / CELL) | 0;
    return i < 0 || j < 0 || k < 0 || i >= n[0] || j >= n[1] || k >= n[2] ? -1 : (k * n[1] + j) * n[0] + i;
  }
  /** How much of what is around it a place sees. */
  sees(x: number, y: number, z: number, nx: number, ny: number, nz: number, own: number): number {
    let open = 0, all = 0;
    for (const [a, b, c] of WAYS) {
      const f = a * nx + b * ny + c * nz;
      if (f < 0.05) continue;
      all += f;
      let free = true;
      for (let r = CELL * 0.5; r < 420; r += CELL * (r < 12 ? 0.7 : 1.2)) {
        const p = this.at(x + nx * CELL * 0.7 + a * r, y + ny * CELL * 0.7 + b * r, z + nz * CELL * 0.7 + c * r);
        if (p < 0) break;
        if (this.has[p] && (r > CELL * 2.6 || this.has[p] !== own)) {
          free = false;
          break;
        }
      }
      if (free) open += f;
    }
    return open / all;
  }
}
/** Ways to look around, evenly spread. */
const WAYS = Array.from({ length: 80 }, (_, i) => {
  const y = 1 - (2 * i + 1) / 80, r = Math.sqrt(1 - y * y), a = i * 2.399963;
  return [Math.cos(a) * r, y, Math.sin(a) * r];
});
export type Mesh = Pick<Sculpt, 'place' | 'normal' | 'index' | 'part'>;
export interface Cut extends Mesh { report: { name: string; before: number; after: number; /** How much of it was hidden, from 0 to 1. */ hidden: number; /** How far it is off, in millimetres. */ off: number }[] }

const step = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};
/** The box of a head, from the joint where it nods to its top: its middle and half its size. */
function skull({ at }: Form, nods: number): { middle: number[]; half: number[] } {
  const low = [1e9, nods, 1e9], high = [-1e9, nods + 1, -1e9];
  for (let i = 0; i < at.length; i += 3) if (at[i + 1] > nods) for (let k = 0; k < 3; k++) {
    low[k] = Math.min(low[k], at[i + k]);
    high[k] = Math.max(high[k], at[i + k]);
  }
  return { middle: low.map((x, k) => (x + high[k]) / 2), half: low.map((x, k) => (high[k] - x) / 2) };
}
/** The front of a cartoon face is lit as if it were a smooth egg: no nose or lip throws a shadow over it. */
function egg([x, y, z]: number[], facing: number[], nods: number, { middle, half }: ReturnType<typeof skull>): void {
  const much = 0.96 * step(nods - 20, nods + 6, y) * step(middle[2] + 18, middle[2] - 32, z);
  if (!much) return;
  const round = [x / (half[0] * 1.3) ** 2, (y - middle[1]) / (half[1] * 2) ** 2, (z - middle[2]) / half[2] ** 2], long = Math.hypot(...round);
  const all = facing.map((n, k) => n * (1 - much) + (round[k] / long) * much), by = Math.hypot(...all);
  all.forEach((n, k) => { facing[k] = n / by; });
}

/** The same with fewer triangles: no less than `count`, and no further off than `error`. With it comes how far it is off. */
const fewer = (form: Form, index: Uint32Array, count: number, error: number): [Uint32Array, number] =>
  Simplifier.simplifyWithAttributes(index, form.at, 3, form.normal, 3, [0.15, 0.15, 0.15], null, count, error, ['Prune', 'ErrorAbsolute']);

/** `forms` are the parts in full detail, `most` how many triangles there may be, and `nods` how high the joint of the head is. */
export async function cut(parts: Part[], forms: Form[], most: number, nods: number): Promise<Cut> {
  await Simplifier.ready;
  const skulls = parts.map(({ made, moves }, i) => (made === 'skin' && moves.includes('head') ? skull(forms[i], nods) : undefined));
  const room = new Room(forms);
  const report = parts.map(({ name }, i) => ({ name, before: forms[i].index.length / 3, after: 0, hidden: 0, off: 0 }));
  const open = forms.map((form, i) => {
    const [mid] = fewer(form, form.index, Math.min(form.index.length, 36000), 0.35);
    const seen = new Map<number, number>();
    const sees = (v: number) => {
      let s = seen.get(v);
      if (s === undefined) {
        const [x, y, z] = [0, 1, 2].map((k) => form.at[v * 3 + k]), [a, b, c] = [0, 1, 2].map((k) => form.normal[v * 3 + k]);
        seen.set(v, (s = room.sees(x, y, z, a, b, c, i + 1)));
      }
      return s;
    };
    const kept: number[] = [];
    for (let t = 0; t < mid.length; t += 3) if (Math.max(sees(mid[t]), sees(mid[t + 1]), sees(mid[t + 2])) > HIDDEN) kept.push(mid[t], mid[t + 1], mid[t + 2]);
    report[i].hidden = 1 - kept.length / mid.length;
    return Uint32Array.from(kept);
  });
  // Everybody is as far off as everybody else, or less where the sculpt asks for that.
  let [low, high] = [0, 60], best: [Uint32Array, number][] = [];
  for (let r = 0; r < 14; r++) {
    const mid = r ? Math.sqrt(Math.max(low, 0.02) * high) : 2;
    const all = open.map((index, i) => (index.length ? fewer(forms[i], index, 0, mid / parts[i].keep) : ([index, 0] as [Uint32Array, number])));
    const total = all.reduce((s, [index]) => s + index.length / 3, 0);
    if (total <= most) {
      best = all;
      high = mid;
      if (total > most * 0.985) break;
    } else low = mid;
  }
  const place: number[] = [], normal: number[] = [], index: number[] = [], part: number[] = [];
  best.forEach(([tris, error], i) => {
    const { at, normal: facing } = forms[i], known = new Map<number, { spot: number[]; faces: number[] }>(), slots = new Map<string, number[]>(), before = index.length;
    /** Where a point goes, in halves of a millimetre, as a file has them, and the way the surface faces there. */
    const pointOf = (v: number) => {
      let one = known.get(v);
      if (one) return one;
      const spot = [0, 1, 2].map((k) => at[v * 3 + k]), faces = [0, 1, 2].map((k) => facing[v * 3 + k]);
      if (skulls[i]) egg(spot, faces, nods, skulls[i]);
      // What is worn under something else lies a little deeper, or few triangles would come through it.
      for (let r = CELL * 0.8; r < REACH; r += CELL * 0.5) {
        const over = room.at(spot[0] + faces[0] * r, spot[1] + faces[1] * r, spot[2] + faces[2] * r);
        if (over < 0 || !room.has[over] || room.has[over] === i + 1) continue;
        for (let k = 0; k < 3; k++) spot[k] -= faces[k] * (REACH - r) * 0.6;
        break;
      }
      known.set(v, (one = { spot: spot.map((n) => Math.round(n * 2) / 2), faces }));
      return one;
    };
    for (let t = 0; t < tris.length; t += 3) {
      const three = [0, 1, 2].map((k) => pointOf(tris[t + k])), keys = three.map(({ spot }) => spot.join());
      if (new Set(keys).size < 3) continue;
      const [u, v] = [1, 2].map((k) => three[k].spot.map((n, axis) => n - three[0].spot[axis])), way = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]], long = Math.hypot(...way);
      if (!long) continue;
      const along = (n: number[]) => (n[0] * way[0] + n[1] * way[1] + n[2] * way[2]) / long;
      // One that folded over while the rest was cut is turned back, or its dark back would be seen from the front.
      if (three.every(({ faces }) => along(faces) < 0)) {
        for (const list of [three, keys]) list.reverse();
        way.forEach((n, axis) => { way[axis] = -n; });
      }
      for (const [k, { spot, faces }] of three.entries()) {
        // Where something is thin its two sides come to share points. Each has its own there, that faces its way: the line around an avatar goes by that.
        const off = Math.min(0, along(faces)), mine = off ? faces.map((n, axis) => n - (2 * off * way[axis]) / long) : faces;
        const here = slots.get(keys[k]) ?? [], alike = (one: number) => normal[one * 3] * mine[0] + normal[one * 3 + 1] * mine[1] + normal[one * 3 + 2] * mine[2];
        let slot = here.filter((one) => along(normal.slice(one * 3, one * 3 + 3)) >= 0 && alike(one) > (off ? 0 : 0.5)).sort((a, b) => alike(b) - alike(a))[0];
        if (slot === undefined) {
          slot = part.length;
          slots.set(keys[k], [...here, slot]);
          place.push(...spot);
          normal.push(...mine);
          part.push(i);
        }
        index.push(slot);
      }
    }
    Object.assign(report[i], { off: error, after: (index.length - before) / 3 });
  });
  return { place: Float32Array.from(place), normal: Float32Array.from(normal), index: Uint32Array.from(index), part: Uint8Array.from(part), report };
}
