// Brings a sculpt down to a few thousand triangles: first all goes that nobody can see, then every part gives up as much of its shape as any other.
import { MeshoptSimplifier as Simplifier } from 'three/addons/libs/meshopt_simplifier.module.js';
import type { Sculpt } from '../../packages/engine/extras/sculpt/SculptCode';
import type { Part } from './sculpt';
import type { Form } from './solid';

/** How wide the cells are in which it is looked up what is where, and how far above a surface something else covers it, in millimetres. */
const CELL = 3, REACH = 18;
/** A triangle that sees less than this of what is around it is hidden. */
const HIDDEN = 0.014;
/** How far a part goes on under what covers it, in millimetres. */
const UNDER = 8;
/** What it counts that a surface faces the other way than it did: as much as if it were off by so many millimetres. */
const FACING = 15;
/** What is thinner than this many millimetres keeps more of its shape, or straps, rims and buttons would crumble first. */
const THIN = 40;
/** How far around a point its light comes from, in lengths of the triangles there, and at most in millimetres. */
const LIGHT = 0.5, LIGHT_MOST = 40;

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
  /** How much of what is around it a place sees. Each look goes through every cell on its way, or it would slip through what is thin. */
  sees(x: number, y: number, z: number, nx: number, ny: number, nz: number, own: number): number {
    const { lo, n, has } = this, out = CELL * 0.7, wide = n[0], deep = n[0] * n[1];
    const px = (x + nx * out - lo[0]) / CELL, py = (y + ny * out - lo[1]) / CELL, pz = (z + nz * out - lo[2]) / CELL, [i0, j0, k0] = [px | 0, py | 0, pz | 0];
    let open = 0, all = 0;
    for (const [a, b, c] of WAYS) {
      const f = a * nx + b * ny + c * nz;
      if (f < 0.05) continue;
      all += f;
      // How far it is, in cells, from one wall of a cell to the next, and to the first one.
      const da = 1 / Math.abs(a || 1e-9), db = 1 / Math.abs(b || 1e-9), dc = 1 / Math.abs(c || 1e-9);
      let ta = da * (a > 0 ? i0 + 1 - px : px - i0), tb = db * (b > 0 ? j0 + 1 - py : py - j0), tc = dc * (c > 0 ? k0 + 1 - pz : pz - k0), i = i0, j = j0, k = k0, far = 0, free = true;
      while (i >= 0 && j >= 0 && k >= 0 && i < n[0] && j < n[1] && k < n[2]) {
        const there = has[k * deep + j * wide + i];
        if (there && (there !== own || far > 2.6)) {
          free = false;
          break;
        }
        if (ta < tb && ta < tc) {
          far = ta;
          ta += da;
          i += a > 0 ? 1 : -1;
        } else if (tb < tc) {
          far = tb;
          tb += db;
          j += b > 0 ? 1 : -1;
        } else {
          far = tc;
          tc += dc;
          k += c > 0 ? 1 : -1;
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

const gap = (a: number[], b: number[]) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
/** Straight away from a triangle, as long as twice its surface. */
function across(a: number[], b: number[], c: number[]): number[] {
  const [u, v] = [b, c].map((one) => one.map((n, k) => n - a[k]));
  return [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
}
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

/** The way a sculpt faces around a place. A point that is left may have been the bottom of a small fold: with the light from there alone, all of the large
 *  triangles around it would be dark. */
class Facing {
  readonly #cells = new Map<number, number[]>();
  readonly form: Form;
  constructor(form: Form) {
    this.form = form;
    const { at } = form;
    for (let v = 0; v < at.length / 3; v++) {
      const key = this.#key(Math.floor(at[v * 3] / 10), Math.floor(at[v * 3 + 1] / 10), Math.floor(at[v * 3 + 2] / 10)), there = this.#cells.get(key);
      if (there) there.push(v);
      else this.#cells.set(key, [v]);
    }
  }
  #key(x: number, y: number, z: number): number {
    return ((x + 512) * 1024 + y + 512) * 1024 + z + 512;
  }
  /** Of all that is no more than `far` from it and faces about the same way as `like`: the way it faces, taken together. */
  taken(place: number[], far: number, like: number[]): number[] {
    const { at, normal } = this.form, [lo, hi] = [-far, far].map((n) => place.map((x) => Math.floor((x + n) / 10))), sum = [0, 0, 0];
    for (let x = lo[0]; x <= hi[0]; x++) for (let y = lo[1]; y <= hi[1]; y++) for (let z = lo[2]; z <= hi[2]; z++) for (const v of this.#cells.get(this.#key(x, y, z)) ?? []) {
      const i = v * 3, off = 1 - ((at[i] - place[0]) ** 2 + (at[i + 1] - place[1]) ** 2 + (at[i + 2] - place[2]) ** 2) / far ** 2;
      if (off <= 0 || normal[i] * like[0] + normal[i + 1] * like[1] + normal[i + 2] * like[2] < 0.5) continue;
      for (let k = 0; k < 3; k++) sum[k] += normal[i + k] * off;
    }
    const long = Math.hypot(...sum);
    return long ? sum.map((n) => n / long) : [...like];
  }
}

/** How thick it is, about: twice its volume for its surface, which is the radius of a rod and the thickness of a plate. */
function thickness({ at, index }: Form): number {
  let volume = 0, surface = 0;
  for (let t = 0; t < index.length; t += 3) {
    const [a, b, c] = [0, 1, 2].map((k) => index[t + k] * 3), [ax, ay, az] = [at[a], at[a + 1], at[a + 2]];
    const [ux, uy, uz] = [at[b] - ax, at[b + 1] - ay, at[b + 2] - az], [vx, vy, vz] = [at[c] - ax, at[c + 1] - ay, at[c + 2] - az];
    const x = uy * vz - uz * vy, y = uz * vx - ux * vz, z = ux * vy - uy * vx;
    volume += (ax * x + ay * y + az * z) / 6;
    surface += Math.hypot(x, y, z) / 2;
  }
  return (2 * Math.abs(volume)) / surface;
}

/** The same with fewer triangles: no less than `count`, and no further off than `error`. With it comes how far it is off. `wide` is the longest side of its box. */
const fewer = (form: Form, wide: number, index: Uint32Array, count: number, error: number): [Uint32Array, number] =>
  Simplifier.simplifyWithAttributes(index, form.at, 3, form.normal, 3, Array<number>(3).fill(FACING / wide), null, count, error, ['Prune', 'ErrorAbsolute']);
const wideOf = ({ at }: Form): number => {
  const low = [1e9, 1e9, 1e9], high = [-1e9, -1e9, -1e9];
  for (let i = 0; i < at.length; i++) {
    low[i % 3] = Math.min(low[i % 3], at[i]);
    high[i % 3] = Math.max(high[i % 3], at[i]);
  }
  return Math.max(...high.map((n, k) => n - low[k]));
};

/** `forms` are the parts in full detail, `most` how many triangles there may be, and `nods` how high the joint of the head is. */
export async function cut(parts: Part[], forms: Form[], most: number, nods: number): Promise<Cut> {
  await Simplifier.ready;
  const skulls = parts.map(({ made, moves }, i) => (made === 'skin' && moves.includes('head') ? skull(forms[i], nods) : undefined));
  const room = new Room(forms);
  const report = parts.map(({ name }, i) => ({ name, before: forms[i].index.length / 3, after: 0, hidden: 0, off: 0 }));
  const wide = forms.map(wideOf);
  const open = forms.map((form, i) => {
    const [mid] = fewer(form, wide[i], form.index, Math.min(form.index.length, 36000), 0.35);
    const seen = new Map<number, number>();
    const sees = (v: number) => {
      let s = seen.get(v);
      if (s === undefined) {
        const [x, y, z] = [0, 1, 2].map((k) => form.at[v * 3 + k]), [a, b, c] = [0, 1, 2].map((k) => form.normal[v * 3 + k]);
        seen.set(v, (s = room.sees(x, y, z, a, b, c, i + 1)));
      }
      return s;
    };
    // How far each point is from what is seen, along the surface. What covers it gives up a little of its edge too, so it goes on under that for `UNDER`.
    const far = new Map<number, number>(), kept: number[] = [];
    for (const v of mid) if (!far.has(v)) far.set(v, sees(v) > HIDDEN ? 0 : Infinity);
    for (let round = 0, more = true; more && round < 12; round++) {
      more = false;
      for (let t = 0; t < mid.length; t++) {
        const a = mid[t], b = mid[t % 3 === 2 ? t - 2 : t + 1], [p, q] = [far.get(a)!, far.get(b)!];
        if (p === q) continue;
        const next = Math.min(p, q) + Math.hypot(form.at[a * 3] - form.at[b * 3], form.at[a * 3 + 1] - form.at[b * 3 + 1], form.at[a * 3 + 2] - form.at[b * 3 + 2]);
        if (next >= Math.max(p, q) || next > UNDER) continue;
        far.set(p > q ? a : b, next);
        more = true;
      }
    }
    for (let t = 0; t < mid.length; t += 3) if (Math.min(far.get(mid[t])!, far.get(mid[t + 1])!, far.get(mid[t + 2])!) < Infinity) kept.push(mid[t], mid[t + 1], mid[t + 2]);
    report[i].hidden = 1 - kept.length / mid.length;
    return Uint32Array.from(kept);
  });
  // Everybody is as far off as everybody else, or less where the sculpt asks for that and where it is thin.
  const share = forms.map((form, i) => Math.min(1, thickness(form) / THIN) ** 0.25 / parts[i].keep);
  let [low, high] = [0, 400], best: [Uint32Array, number][] = [];
  for (let r = 0; r < 14; r++) {
    const mid = r ? Math.sqrt(Math.max(low, 0.02) * high) : 2;
    const all = open.map((index, i) => (index.length ? fewer(forms[i], wide[i], index, 0, mid * share[i]) : ([index, 0] as [Uint32Array, number])));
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
    const around = new Facing(forms[i]), near = new Map<number, { way: number[]; long: number; many: number }>();
    for (let t = 0; t < tris.length; t += 3) {
      const three = [0, 1, 2].map((k) => tris[t + k]), [a, b, c] = three.map((v) => [0, 1, 2].map((k) => at[v * 3 + k])), way = across(a, b, c);
      const long = (gap(a, b) + gap(b, c) + gap(c, a)) / 3;
      for (const v of three) {
        const one = near.get(v) ?? { way: [0, 0, 0], long: 0, many: 0 };
        near.set(v, { way: one.way.map((n, k) => n + way[k]), long: one.long + long, many: one.many + 1 });
      }
    }
    /** Where a point goes, in halves of a millimetre, as a file has them, and the way the surface faces there. */
    const pointOf = (v: number) => {
      let one = known.get(v);
      if (one) return one;
      const spot = [0, 1, 2].map((k) => at[v * 3 + k]), own = [0, 1, 2].map((k) => facing[v * 3 + k]), { way, long, many } = near.get(v)!;
      const plain = way.map((n) => n / (Math.hypot(...way) || 1)), like = own[0] * plain[0] + own[1] * plain[1] + own[2] * plain[2] > 0.7 ? own : plain;
      const faces = around.taken(spot, Math.min(LIGHT_MOST, Math.max(2, (long / many) * LIGHT)), like);
      if (skulls[i]) egg(spot, faces, nods, skulls[i]);
      // What is worn close under something else lies a little deeper, or its few triangles would come through it: by as much as the two are off, and no more. A layer
      // that ends there, such as skin at the edge of a beard, would be torn off that edge, and nothing is left behind it that would hide the gap.
      for (let r = CELL * 0.8; r < REACH; r += CELL * 0.5) {
        const over = room.at(spot[0] + faces[0] * r, spot[1] + faces[1] * r, spot[2] + faces[2] * r);
        if (over < 0 || !room.has[over] || room.has[over] === i + 1) continue;
        const deeper = Math.min(REACH / 2, Math.max(0, (error + best[room.has[over] - 1][1]) / 2 - r));
        for (let k = 0; k < 3; k++) spot[k] -= faces[k] * deeper;
        break;
      }
      known.set(v, (one = { spot: spot.map((n) => Math.round(n * 2) / 2), faces }));
      return one;
    };
    for (let t = 0; t < tris.length; t += 3) {
      const three = [0, 1, 2].map((k) => pointOf(tris[t + k])), keys = three.map(({ spot }) => spot.join());
      if (new Set(keys).size < 3) continue;
      const way = across(three[0].spot, three[1].spot, three[2].spot), long = Math.hypot(...way);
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
