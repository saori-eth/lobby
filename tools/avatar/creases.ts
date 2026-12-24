// What a sculpt has that few triangles cannot show, its creases and folds, told as strokes of paint (paint.json), the strongest first. It looks at the
// sculpt from four sides, finds where the surface is hollow against how it lies around there, and thins that to lines.
import type { Part } from './sculpt';
import type { Form } from './solid';

/** How wide a pixel of these pictures is at the least, in millimetres. It is about as wide as the triangles of a part are. */
const PX = 1.5;
/** A picture of a part from a side: where its lower left corner is, and how many pixels it has. */
interface Grid { left: number; low: number; px: number; wide: number; high: number }
/** From which sides: what is across, what is up, what is deep, and which way of that is near. */
const VIEWS = { front: [0, 1, 2, -1], back: [0, 1, 2, 1], right: [2, 1, 0, 1], left: [2, 1, 0, -1] } as const;
/** What is looked for: sharp and narrow ones, and then the soft wide folds. */
const KINDS = [
  { rounds: 14, blur: 1.1, floor: 0.16, wide: [2.5, 8], least: 16, soft: false },
  { rounds: 90, blur: 3.2, floor: 0.55, wide: [9, 22], least: 40, soft: true },
] as const;

/** How many places a line has at the most. */
const MOST = 7;
type P2 = [number, number];
/** How far a surface is hollow (above 0) or stands out at each point, against how it lies around there. */
function hollow({ at, normal, index }: Form, rounds: number): Float32Array {
  const n = at.length / 3, count = new Float32Array(n), dent = new Float32Array(n), edges: number[] = [];
  // Each edge belongs to two triangles, which go along it in opposite ways.
  for (let t = 0; t < index.length; t++) {
    const a = index[t], b = index[t % 3 === 2 ? t - 2 : t + 1];
    if (a > b) continue;
    edges.push(a * 3, b * 3);
    count[a]++;
    count[b]++;
  }
  const pairs = Uint32Array.from(edges);
  let now = Float32Array.from(at), next = new Float32Array(at.length);
  for (let r = 0; r < rounds; r++) {
    next.fill(0);
    for (let e = 0; e < pairs.length; e += 2) {
      const a = pairs[e], b = pairs[e + 1];
      next[a] += now[b];
      next[a + 1] += now[b + 1];
      next[a + 2] += now[b + 2];
      next[b] += now[a];
      next[b + 1] += now[a + 1];
      next[b + 2] += now[a + 2];
    }
    for (let i = 0; i < n * 3; i++) {
      const many = count[(i / 3) | 0];
      next[i] = many ? next[i] / many : now[i];
    }
    [now, next] = [next, now];
  }
  for (let i = 0; i < n; i++) dent[i] = [0, 1, 2].reduce((s, c) => s + normal[i * 3 + c] * (now[i * 3 + c] - at[i * 3 + c]), 0);
  return dent;
}
function blurred(of: Float32Array, w: number, h: number, s: number): Float32Array {
  const R = Math.ceil(s * 2.6);
  const k = Array.from({ length: R * 2 + 1 }, (_, i) => Math.exp(-(((i - R) / s) ** 2) / 2));
  const sum = k.reduce((a, b) => a + b);
  const pass = (src: Float32Array, dx: number, dy: number) => {
    const out = new Float32Array(w * h);
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        let v = 0;
        for (let i = -R; i <= R; i++) {
          const a = x + dx * i, b = y + dy * i;
          if (a >= 0 && b >= 0 && a < w && b < h) v += src[b * w + a] * k[i + R];
        }
        out[y * w + x] = v / sum;
      }
    return out;
  };
  return pass(pass(of, 1, 0), 0, 1);
}
/** A shape thinned from both sides until it is a line. */
function thinned(mask: Uint8Array, w: number, h: number): Uint8Array {
  const m = mask.slice();
  for (;;) {
    let gone = 0;
    for (const second of [0, 1]) {
      const kill: number[] = [];
      for (let y = 1; y < h - 1; y++)
        for (let x = 1; x < w - 1; x++) {
          const i = y * w + x;
          if (!m[i]) continue;
          const p = [m[i - w], m[i - w + 1], m[i + 1], m[i + w + 1], m[i + w], m[i + w - 1], m[i - 1], m[i - w - 1]], B = p.reduce((a, b) => a + b, 0);
          if (B < 2 || B > 6) continue;
          let A = 0;
          for (let k = 0; k < 8; k++) if (!p[k] && p[(k + 1) % 8]) A++;
          if (A !== 1) continue;
          if (second ? p[0] * p[2] * p[6] || p[0] * p[4] * p[6] : p[0] * p[2] * p[4] || p[2] * p[4] * p[6]) continue;
          kill.push(i);
        }
      for (const i of kill) m[i] = 0;
      gone += kill.length;
    }
    if (!gone) return m;
  }
}
/** A line with fewer places that is nowhere further off than `tol`. */
function simple(P: P2[], tol: number): P2[] {
  if (P.length < 3) return P;
  const a = P[0], b = P[P.length - 1], l = Math.hypot(b[0] - a[0], b[1] - a[1]);
  let best = 0, far = -1;
  P.forEach((p, i) => {
    const d = l > 1e-6 ? Math.abs((b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0])) / l : Math.hypot(p[0] - a[0], p[1] - a[1]);
    if (d > far) [best, far] = [i, d];
  });
  return far > tol ? [...simple(P.slice(0, best + 1), tol).slice(0, -1), ...simple(P.slice(best), tol)] : [a, b];
}
/** A colour as it is in a fold of it. */
const darker = (dye: number) => '#' + [0.56, 0.48, 0.6].map((by, k) => Math.round(((dye >> (16 - k * 8)) & 255) * by).toString(16).padStart(2, '0')).join('');

/** The lines that a thinned picture consists of, each from its one end to its other. */
function linesOf(bones: Uint8Array, wide: number): number[][] {
  const seen = new Uint8Array(bones.length), out: number[][] = [];
  const beside = (p: number) => [p - 1, p + 1, p - wide, p + wide, p - wide - 1, p - wide + 1, p + wide - 1, p + wide + 1].filter((q) => bones[q]);
  /** All that hangs together with a pixel, the farthest last, and how one gets to each. */
  const reached = (from: number) => {
    const before = new Map([[from, -1]]), all = [from];
    for (const p of all) for (const q of beside(p)) if (!before.has(q)) {
      before.set(q, p);
      all.push(q);
    }
    return { before, all };
  };
  for (let p = 0; p < bones.length; p++) {
    if (!bones[p] || seen[p]) continue;
    const { all } = reached(p), { before, all: again } = reached(all[all.length - 1]), line: number[] = [];
    for (const q of all) seen[q] = 1;
    for (let q = again[again.length - 1]; q !== -1; q = before.get(q)!) line.push(q);
    out.push(line);
  }
  return out;
}
/** Where a pixel is, in millimetres. */
const placeOf = ({ left, low, px, wide }: Grid, p: number): P2 => [((p % wide) + 0.5) * px + left, (Math.floor(p / wide) + 0.5) * px + low];
const half = (n: number) => Math.round(n * 2) / 2;
const middle = (all: readonly number[]) => all.reduce((sum, n) => sum + n, 0) / all.length;

export interface Crease { on: string; from: string; line: P2[]; width: number; soft: number; color: string; strength: number; raise: number; smooth?: boolean }

/** `many` of them. `armed` says whether a place of a part is on an arm, which has a name of its own (paint.json). */
export function creases(parts: readonly Part[], forms: readonly Form[], many: number, armed: (part: number, place: number[]) => boolean): Crease[] {
  const found: { score: number; crease: Crease }[] = [], which = [...parts.keys()].filter((i) => !/skin|metal|chrome|glass|glow/.test(parts[i].made) && !(parts[i].moves.length === 1 && parts[i].moves[0] === 'head'));
  /** The box of all points of some forms, as a picture from a side with room around it. */
  const gridOf = (some: readonly Form[], across: number, up: number, px: number): Grid => {
    const low = [1e9, 1e9], high = [-1e9, -1e9];
    for (const { at } of some) for (let i = 0; i < at.length; i += 3) for (const [k, axis] of [across, up].entries()) {
      low[k] = Math.min(low[k], at[i + axis]);
      high[k] = Math.max(high[k], at[i + axis]);
    }
    return { left: low[0] - 12 * px, low: low[1] - 12 * px, px, wide: Math.ceil((high[0] - low[0]) / px) + 24, high: Math.ceil((high[1] - low[1]) / px) + 24 };
  };
  const cellOf = ({ left, low, px, wide }: Grid, x: number, y: number) => Math.floor((y - low) / px) * wide + Math.floor((x - left) / px);
  const views = Object.entries(VIEWS).map(([view, [across, up, deep, sign]]) => {
    const all = gridOf(forms, across, up, 2), near = new Float32Array(all.wide * all.high).fill(-1e9);
    for (const { at } of forms) for (let i = 0; i < at.length; i += 3) {
      const p = cellOf(all, at[i + across], at[i + up]);
      near[p] = Math.max(near[p], at[i + deep] * sign);
    }
    /** How near the nearest thing at a place is. */
    return { view, across, up, deep, sign, nearest: (x: number, y: number) => near[cellOf(all, x, y)] };
  });
  for (const { rounds, blur: by, floor, wide: [narrow, widest], least, soft } of KINDS) for (const i of which) {
    const { at, normal } = forms[i], { name, dye, moves, fine } = parts[i], dent = hollow(forms[i], rounds);
    for (const { view, across, up, deep, sign, nearest } of views) {
      const grid = gridOf([forms[i]], across, up, Math.max(PX, fine * 0.94)), { px, wide, high } = grid, total = new Float32Array(wide * high), count = new Float32Array(wide * high);
      for (let v = 0; v < dent.length; v++) {
        const x = at[v * 3 + across], y = at[v * 3 + up];
        if (normal[v * 3 + deep] * sign < 0.42 || at[v * 3 + deep] * sign < nearest(x, y) - 5) continue;
        const p = cellOf(grid, x, y);
        total[p] += dent[v];
        count[p]++;
      }
      const sum = blurred(total, wide, high, by), weight = blurred(count, wide, high, by), there = blurred(count.map((n) => Number(n > 0)), wide, high, by);
      const depth = (p: number) => sum[p] / Math.max(weight[p], 1e-3), mask = Uint8Array.from(sum, (_, p) => Number(there[p] > 0.55 && depth(p) > floor));
      for (const line of linesOf(thinned(mask, wide, high), wide)) {
        const long = line.length * px * 1.12;
        if (long < least) continue;
        const reach = (p: number, step: number) => { let n = 0; while (n < 20 && mask[p + (n + 1) * step] && mask[p - (n + 1) * step]) n++; return n; };
        const width = Math.max(narrow, Math.min(widest, middle(line.map((p) => Math.min(reach(p, 1), reach(p, wide)) * 2 + 1)) * px)), strong = Math.min(1, middle(line.map(depth)) / (soft ? 2.5 : 0.9));
        const raw = line.map((p) => placeOf(grid, p)), even = raw.map((_, k): P2 => { const some = raw.slice(Math.max(0, k - 3), k + 4); return [middle(some.map(([x]) => x)), middle(some.map(([, y]) => y))]; });
        let places = simple(even, soft ? 3 : 1.6);
        if (places.length > MOST) places = Array.from({ length: MOST }, (_, k) => places[Math.round((k / (MOST - 1)) * (places.length - 1))]);
        const spot = [0, 0, 0];
        [spot[across], spot[up]] = raw[raw.length >> 1];
        spot[deep] = nearest(spot[across], spot[up]) * sign;
        found.push({
          score: strong * long ** 0.8 * (soft ? 0.8 : 1),
          crease: {
            on: moves.includes('arms') && moves.includes('body') && armed(i, spot) ? `${name}-arms` : name,
            from: view,
            line: places.map(([x, y]) => [half(x), half(y)]),
            width: half(width * (soft ? 0.6 : 1)),
            soft: half(Math.max(2, width * 0.8)),
            color: darker(dye),
            strength: Math.round((soft ? 25 : 38) + strong * (soft ? 30 : 45)),
            raise: soft ? -2 : -1,
            ...(places.length > 2 && { smooth: true }),
          },
        });
      }
    }
  }
  return found.sort((a, b) => b.score - a.score).slice(0, many).map(({ crease }) => crease);
}
