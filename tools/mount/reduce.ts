// REDUCES a part of a sculpt (./sculpt) to one shape of a recipe: a loft or a tube through a few sections, a profile that is turned, or an outline with a
// thickness. It proposes the entry, in whole millimetres, and says how far that is off and what it costs. Whoever writes the recipe goes on from there.
//
// None of the triangles are kept. A loft is told from cuts square to its axis, a tube from the way through the middle of it, what is turned from all that
// it sweeps over as it goes around, and a plate from its outline. Of their many places those stay that are missed the most (`fewer`, `chosen`).
import { compileRecipe, LIMITS, type Part as Shape } from '../../packages/engine/extras/avatar/MountRecipe';
import { solidOf } from '../../packages/engine/extras/avatar/MountSolid';
import { LOOKS, bounds, frameOf, seen, type Soup, type View } from './measure';
import { type Form, type Pair, type Part, type Place, type Sculpt, split } from './sculpt';

export const KINDS = ['loft', 'tube', 'turned', 'plate', 'box', 'ball'] as const;
export type Kind = typeof KINDS[number];
export interface Wish { /** Of a loft or a tube. */ entries?: number; /** Of a section, a profile or an outline. */ places?: number; axis?: Place; from?: 'side' | 'top' | 'front'; /** How closely it is measured (4000). */ spots?: number }
export interface Proposal {
  kind: Kind;
  entry: Record<string, unknown>;
  /** How far the two surfaces are apart, in millimetres, and where they are the furthest. */
  off: number;
  most: number;
  at: Place;
  bytes: number;
  /** What it does not tell. */
  notes: string[];
}

const plus = (a: Place, b: Place, by = 1): Place => [a[0] + b[0] * by, a[1] + b[1] * by, a[2] + b[2] * by];
const minus = (a: Place, b: Place): Place => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: Place, b: Place) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Place, b: Place): Place => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const long = ([x, y, z]: Place) => Math.sqrt(x * x + y * y + z * z);
const unit = (a: Place): Place => { const by = 1 / (long(a) || 1); return [a[0] * by, a[1] * by, a[2] * by]; };
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const placeOf = (of: ArrayLike<number>, i: number): Place => [of[i * 3], of[i * 3 + 1], of[i * 3 + 2]];

const boxOf = ({ at, index }: Form) => bounds({ at, index, part: [], names: [] });
/** One part's own triangles. What is there on both sides, as two things, is its right one. */
export function own(sculpt: Sculpt, name: string): { form: Form; twice: boolean; even: boolean; color: string; finish: string } {
  const all = sculpt.parts.filter((part) => part.name === name);
  if (!all.length) throw new Error(`The sculpt has no part ${name}. It has ${[...new Set(sculpt.parts.map((part) => part.name))].join(', ')}.`);
  const largest = all.reduce((a, b) => (b.form.index.length > a.form.index.length ? b : a)), counts = new Map<number, number>();
  for (const dye of largest.dye) counts.set(dye, (counts.get(dye) ?? 0) + 1);
  const dye = [...counts].reduce((a, b) => (b[1] > a[1] ? b : a))[0], form: Form = { at: [], normal: [], index: [] };
  for (const { form: { at, normal, index } } of all) { const from = form.at.length / 3; for (const n of at) form.at.push(n); for (const n of normal) form.normal.push(n); for (const i of index) form.index.push(i + from); }
  const { at, index } = form, sides = [0, 0, 0];
  for (let t = 0; t < index.length; t += 3) { const x = [at[index[t] * 3], at[index[t + 1] * 3], at[index[t + 2] * 3]]; sides[x.every((n) => n > 0.5) ? 0 : x.every((n) => n < -0.5) ? 1 : 2]++; }
  const twice = sides[0] > 0 && sides[1] > 0 && !sides[2], [low, high] = boxOf(form);
  // Only the corners that it has left.
  const kept = twice ? index.filter((_, t) => at[index[t - (t % 3)] * 3] > 0) : index, moved = new Map<number, number>(), mine: Form = { at: [], normal: [], index: [] };
  for (const i of kept) {
    let to = moved.get(i);
    if (to === undefined) { moved.set(i, (to = moved.size)); mine.at.push(...placeOf(at, i)); mine.normal.push(...placeOf(form.normal, i)); }
    mine.index.push(to);
  }
  return { form: mine, twice, even: !twice && Math.abs(low[0] + high[0]) < Math.max(3, (high[0] - low[0]) * 0.02), color: `#${dye.toString(16).padStart(6, '0')}`, finish: largest.finish };
}

export type Own = ReturnType<typeof own>;
/** The part of it that some of its triangles are, and only the corners that those have. */
function some(part: Own, mine: (t: number) => boolean, twice: boolean): Own {
  const moved = new Map<number, number>(), form: Form = { at: [], normal: [], index: [] }, { at, normal, index } = part.form;
  index.forEach((i, n) => {
    if (!mine((n / 3) | 0)) return;
    let to = moved.get(i);
    if (to === undefined) { moved.set(i, (to = moved.size)); form.at.push(...placeOf(at, i)); form.normal.push(...placeOf(normal, i)); }
    form.index.push(to);
  });
  const [low, high] = boxOf(form);
  return { ...part, form, twice: part.twice || twice, even: !part.twice && !twice && Math.abs(low[0] + high[0]) < Math.max(3, (high[0] - low[0]) * 0.02) };
}
const sizeOf = ({ form }: Own) => { const [low, high] = boxOf(form); return Math.hypot(...low.map((n, k) => high[k] - n)); };
/**
 * What a part is made of, the largest first. Of its `solids` each is all of one piece by itself, and one that has a twin on the other side is there once.
 * Its things are those solids together whose boxes touch, such as a tyre and its hub.
 */
export function pieces(part: Own, solids = false): Own[] {
  const { at, index } = part.form, up: number[] = Array.from({ length: at.length / 3 }, (_, i) => i), spots = new Map<string, number>(), root = (i: number) => { while (up[i] !== i) i = up[i] = up[up[i]]; return i; };
  up.forEach((_, i) => { const key = `${Math.round(at[i * 3] * 20)},${Math.round(at[i * 3 + 1] * 20)},${Math.round(at[i * 3 + 2] * 20)}`, there = spots.get(key); if (there === undefined) spots.set(key, i); else up[root(i)] = root(there); });
  for (let t = 0; t < index.length; t += 3) { up[root(index[t])] = root(index[t + 1]); up[root(index[t + 2])] = root(index[t + 1]); }
  const boxes = new Map<number, [number[], number[]]>();
  for (let i = 0; i < up.length; i++) { const r = root(i), [low, high] = boxes.get(r) ?? boxes.set(r, [[1e9, 1e9, 1e9], [-1e9, -1e9, -1e9]]).get(r)!; for (const k of [0, 1, 2]) { low[k] = Math.min(low[k], at[i * 3 + k]); high[k] = Math.max(high[k], at[i * 3 + k]); } }
  const all = [...boxes].map(([r, [low, high]]) => ({ roots: [r], low, high, twice: false }));
  if (solids && !part.twice) for (const one of all.filter(({ low }) => low[0] > 0)) {
    const twin = all.findIndex(({ low, high }) => Math.abs(low[0] + one.high[0]) < 1 && Math.abs(high[0] + one.low[0]) < 1 && [1, 2].every((k) => Math.abs(low[k] - one.low[k]) < 1 && Math.abs(high[k] - one.high[k]) < 1));
    if (twin >= 0) { all.splice(twin, 1); one.twice = true; }
  }
  if (!solids) for (let i = 0; i < all.length; i++) for (let j = 0; j < all.length; j++) {
    const [a, b] = [all[i], all[j]];
    if (i === j || [0, 1, 2].some((k) => a.low[k] > b.high[k] + 2 || b.low[k] > a.high[k] + 2)) continue;
    a.roots.push(...b.roots);
    for (const k of [0, 1, 2]) { a.low[k] = Math.min(a.low[k], b.low[k]); a.high[k] = Math.max(a.high[k], b.high[k]); }
    all.splice(j, 1);
    [i, j] = [0, -1];
  }
  if (all.length === 1) return [part];
  return all.map(({ roots, twice }) => { const mine = new Set(roots); return some(part, (t) => mine.has(root(index[t * 3])), twice); }).sort((a, b) => sizeOf(b) - sizeOf(a));
}

/** So many of the places, those that are missed the least gone first. `ring` goes on from its last to its first, and else both ends stay. */
export function fewer(places: readonly Pair[], count: number, ring: boolean, least = 0): { places: Pair[]; miss: number } {
  const left = places.map((_, i) => i);
  let miss = 0;
  const cost = (k: number): number => {
    const [a, b] = [left[(k - 1 + left.length) % left.length], left[(k + 1) % left.length]], [p, q] = [places[a], places[b]], [dx, dy] = [q[0] - p[0], q[1] - p[1]], by = dx * dx + dy * dy || 1;
    let far = 0;
    for (let i = (a + 1) % places.length; i !== b; i = (i + 1) % places.length) { const [x, y] = [places[i][0] - p[0], places[i][1] - p[1]], t = Math.min(1, Math.max(0, (x * dx + y * dy) / by)); far = Math.max(far, Math.hypot(x - dx * t, y - dy * t)); }
    return far;
  };
  const costs = left.map((_, k) => (!ring && (k === 0 || k === left.length - 1) ? Infinity : cost(k)));
  while (left.length > (ring ? 3 : 2)) {
    const k = costs.indexOf(Math.min(...costs));
    if (left.length <= count && costs[k] > least) break;
    miss = Math.max(miss, costs[k]);
    left.splice(k, 1);
    costs.splice(k, 1);
    for (const n of [k - 1, k]) { const at = (n + left.length) % left.length; if (ring || (at > 0 && at < left.length - 1)) costs[at] = cost(at); }
  }
  return { places: left.map((i) => places[i]), miss };
}

/** One cut through it: where along it is, its middle, its size, and its outline from -1 to 1 by how far around. */
interface Cut { along: number; row: number[]; ring?: Float64Array }
const AROUND = 72;
/** How far out it goes each way from its middle, in parts of its size. */
function ringOf(points: readonly Pair[], [a, b]: Pair, wide: number, high: number): Float64Array | undefined {
  const out = new Float64Array(AROUND);
  for (const [x, y] of points) { const [p, q] = [(x - a) / (wide / 2 || 1), (y - b) / (high / 2 || 1)], i = Math.round((Math.atan2(p, q) / (Math.PI * 2)) * AROUND + AROUND) % AROUND; out[i] = Math.max(out[i], Math.hypot(p, q)); }
  const has = [...out.keys()].filter((i) => out[i] > 0);
  if (has.length < AROUND / 4) return undefined;
  for (let i = 0; i < AROUND; i++) if (!out[i]) { let [l, r] = [1, 1]; while (!has.includes((i - l + AROUND) % AROUND)) l++; while (!has.includes((i + r) % AROUND)) r++; out[i] = -lerp(out[(i - l + AROUND) % AROUND], out[(i + r) % AROUND], l / (l + r)); }
  return out.map(Math.abs);
}
/** What all cuts look like together, as a section of a recipe. */
function sectionOf(cuts: readonly Cut[], count: number, even: boolean, first: 'soft' | 'round'): { section?: string | Pair[] } {
  const rings = cuts.filter(({ ring, row }) => ring && Math.min(row[3], row[4]) > 1), sizes = rings.map(({ row }) => row[3] * row[4]);
  if (!rings.length) return {};
  const mean = Array.from({ length: AROUND }, (_, i) => {
    // The middle one of them by size, so that a few that are otherwise do not count.
    const by = rings.map(({ ring }, k): Pair => [ring![i], sizes[k]]).sort((a, b) => a[0] - b[0]), half = sizes.reduce((a, b) => a + b, 0) / 2;
    let sum = 0;
    return by.find(([, size]) => (sum += size) >= half)![0];
  });
  const told = even ? mean.map((out, i) => (out + mean[(AROUND - i) % AROUND]) / 2) : mean, angle = (i: number) => (i / AROUND) * Math.PI * 2;
  let places = told.map((out, i): Pair => [Math.sin(angle(i)) * out, Math.cos(angle(i)) * out]);
  // Each cut reaches all four sides of its box, and so does this.
  const ends = [0, 1].map((k) => [Math.min(...places.map((at) => at[k])), Math.max(...places.map((at) => at[k]))]), full = (n: number, k: number) => (n / Math.abs(ends[k][n < 0 ? 0 : 1] || 1)) * 100;
  places = places.map(([x, y]): Pair => [full(x, 0), full(y, 1)]);
  // How far one that everybody knows is from it, in hundredths of its half.
  const apart = (of: (s: number, c: number) => number) => places.reduce((sum, [x, y], i) => sum + Math.abs(Math.hypot(x, y) / 100 - of(Math.abs(Math.sin(angle(i))), Math.abs(Math.cos(angle(i))))), 0) / AROUND;
  const known: [string, number][] = [['round', apart(() => 1)], ['soft', apart((s, c) => 1 / (s ** 4 + c ** 4) ** 0.25)], ['square', apart((s, c) => 1 / Math.max(s, c))]], [best, far] = known.reduce((a, b) => (b[1] < a[1] ? b : a));
  if (far < 0.035) return best === first ? {} : { section: best };
  const half = even ? places.slice(0, AROUND / 2 + 1).map(([x, y], i, all): Pair => [i && i < all.length - 1 ? Math.max(0, x) : 0, y]) : places, { places: some } = fewer(half, even ? Math.max(3, Math.ceil(count / 2) + 1) : count, !even, 2.5);
  return { section: some.map(([x, y]): Pair => [Math.round(Math.min(100, Math.max(-100, x))), Math.round(Math.min(100, Math.max(-100, y)))]) };
}

/** What a recipe has between its entries: `knots` stand at `marks`. */
function between(knots: readonly number[][], marks: readonly number[], along: number, straight: boolean): number[] {
  let i = 0;
  while (i < marks.length - 2 && along >= marks[i + 1]) i++;
  const wide = marks[i + 1] - marks[i] || 1, t = Math.min(1, Math.max(0, (along - marks[i]) / wide)), last = knots.length - 1;
  if (straight || knots.length < 3) return knots[i].map((from, k) => lerp(from, knots[i + 1][k], t));
  const slope = (n: number, k: number): number => {
    const [a, b] = [Math.max(0, n - 1), Math.min(last, n + 1)];
    if (k > 2 && a < n && b > n && (knots[n][k] - knots[a][k]) * (knots[b][k] - knots[n][k]) <= 0) return 0;
    return (knots[b][k] - knots[a][k]) / (marks[b] - marks[a] || 1);
  };
  const t2 = t * t, t3 = t2 * t;
  return knots[i].map((from, k) => from * (2 * t3 - 3 * t2 + 1) + slope(i, k) * wide * (t3 - 2 * t2 + t) + knots[i + 1][k] * (3 * t2 - 2 * t3) + slope(i + 1, k) * wide * (t3 - t2));
}
/** Which of the cuts to tell it by: always the one that is missed the most next, and then each where it does best. */
function chosen(cuts: readonly Cut[], count: number, straight: boolean): { which: number[]; miss: number } {
  const far = (which: readonly number[]): [number, number, number] => {
    const [knots, marks] = [which.map((i) => cuts[i].row), which.map((i) => cuts[i].along)];
    let [most, worst, sum] = [0, -1, 0];
    cuts.forEach(({ along, row }, i) => {
      const is = between(knots, marks, along, straight), miss = Math.hypot(is[0] - row[0], is[1] - row[1], is[2] - row[2]) + Math.max(Math.abs(is[3] - row[3]), Math.abs(is[4] - row[4])) / 2;
      sum += miss;
      if (miss > most) [most, worst] = [miss, i];
    });
    return [most, worst, sum / cuts.length];
  };
  let which = [0, cuts.length - 1];
  while (which.length < Math.min(count, cuts.length)) {
    const [, worst] = far(which);
    if (worst < 0 || which.includes(worst)) break;
    which = [...which, worst].sort((a, b) => a - b);
  }
  const cost = (of: readonly number[]) => { const [most, , mean] = far(of); return most * 0.4 + mean; };
  let best = cost(which);
  for (let round = 0; round < 6; round++) {
    let better = false;
    for (let k = 1; k + 1 < which.length; k++) for (const by of [-4, -2, -1, 1, 2, 4]) {
      const to = which[k] + by;
      if (to <= which[k - 1] || to >= which[k + 1]) continue;
      const next = which.map((i, n) => (n === k ? to : i)), is = cost(next);
      if (is < best - 1e-6) [which, best, better] = [next, is, true];
    }
    if (!better) break;
  }
  return { which, miss: far(which)[0] };
}
/** As few entries as tell it well, or as many as are asked for. */
function told(cuts: readonly Cut[], count: number | undefined, size: number): { which: number[]; straight: boolean } {
  const good = Math.max(4, size * 0.012);
  for (let n = count ?? 2; ; n++) {
    const both = [true, false].map((straight) => ({ straight, ...chosen(cuts, n, straight) })), best = both[1].miss <= both[0].miss * 1.05 ? both[1] : both[0];
    if (count || best.miss <= good || n >= 12) return best;
  }
}
const rounded = (row: readonly number[]) => row.map(Math.round), short = (row: number[]) => (row[3] === row[4] ? row.slice(0, 4) : row);

const CUTS = 72;
/** The two ways in which a cut square to an axis is measured, as a loft of a recipe has them. */
const ACROSS: [Place, Place][] = [[[0, 0, 1], [0, 1, 0]], [[1, 0, 0], [0, 0, -1]], [[1, 0, 0], [0, 1, 0]]];
function loft({ form, even }: Own, { entries, places = 14, axis: asked }: Wish): Record<string, unknown> {
  const [low, high] = boxOf(form), size = [0, 1, 2].map((k) => high[k] - low[k]), axis = asked ? [0, 1, 2].reduce((a, k) => (Math.abs(asked[k]) > Math.abs(asked[a]) ? k : a), 0) : size.indexOf(Math.max(...size)), [side, up] = ACROSS[axis], { at, index } = form, cuts: Cut[] = [];
  for (let n = 0; n <= CUTS; n++) {
    // Close to its ends more of them, for there it is that it goes round.
    const t = 0.5 - 0.5 * Math.cos((n / CUTS) * Math.PI) * 0.35 - 0.5 * (1 - (2 * n) / CUTS) * 0.65, along = low[axis] + size[axis] * Math.min(1, Math.max(0, t)), inner = Math.min(high[axis] - size[axis] * 0.002, Math.max(low[axis] + size[axis] * 0.002, along)), points: Pair[] = [];
    for (let i = 0; i < index.length; i += 3) {
      const three = [0, 1, 2].map((k) => placeOf(at, index[i + k])), over = three.map((place) => place[axis] - inner), ends: Place[] = [];
      if (Math.min(...over) > 0 || Math.max(...over) < 0) continue;
      for (const [p, q] of [[0, 1], [1, 2], [2, 0]]) if (over[p] > 0 !== over[q] > 0) ends.push(plus(three[p], minus(three[q], three[p]), over[p] / (over[p] - over[q])));
      if (ends.length < 2) continue;
      const [a, b] = ends.map((place): Pair => [dot(place, side), dot(place, up)]), steps = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 4));
      for (let s = 0; s <= steps; s++) points.push([lerp(a[0], b[0], s / steps), lerp(a[1], b[1], s / steps)]);
    }
    if (points.length < 3) continue;
    const [[x0, x1], [y0, y1]] = [0, 1].map((k) => points.reduce(([l, h], point): [number, number] => [Math.min(l, point[k]), Math.max(h, point[k])], [1e9, -1e9] as [number, number])), [x, y] = [(x0 + x1) / 2, (y0 + y1) / 2], middle = [...plus(plus([0, 0, 0], side, x), up, y)];
    middle[axis] = along;
    cuts.push({ along, row: [...middle, x1 - x0, y1 - y0], ring: ringOf(points, [x, y], x1 - x0, y1 - y0) });
  }
  if (cuts.length < 3) throw new Error('There is nothing to cut through.');
  const { which, straight } = told(cuts, entries && Math.min(entries, LIMITS.stations), Math.max(...size)), middle = even && axis !== 0;
  return { loft: which.map((i) => { const row = rounded(cuts[i].row); if (middle) row[0] = 0; return row; }), ...sectionOf(cuts, places, middle, 'soft'), ...(straight && which.length > 2 && { straight }) };
}

function tube({ form: whole, even }: Own, { entries, places = 14 }: Wish, notes: string[], back = false): Record<string, unknown> {
  const [low, high] = boxOf(whole), size = Math.hypot(...[0, 1, 2].map((k) => high[k] - low[k])), form = split(whole, size / 60), spots: Place[] = [], keys = new Map<string, number>(), to = Array.from({ length: form.at.length / 3 }, (_, i) => {
    const place = placeOf(form.at, i), key = place.map((n) => Math.round(n * 10)).join();
    if (!keys.has(key)) { keys.set(key, spots.length); spots.push(place); }
    return keys.get(key)!;
  });
  const beside: Set<number>[] = spots.map(() => new Set());
  for (let t = 0; t < form.index.length; t += 3) for (const [i, j] of [[0, 1], [1, 2], [2, 0]]) { const [a, b] = [to[form.index[t + i]], to[form.index[t + j]]]; if (a !== b) { beside[a].add(b); beside[b].add(a); } }
  /** How far each is from one of them along the skin. */
  const walk = (from: number): Float64Array => {
    const far = new Float64Array(spots.length).fill(Infinity), step = size / 400, waits: number[][] = [[from]];
    far[from] = 0;
    for (let k = 0; k < waits.length; k++) for (const i of waits[k] ?? []) {
      if (Math.floor(far[i] / step) !== k) continue;
      for (const j of beside[i]) { const is = far[i] + long(minus(spots[i], spots[j])); if (is < far[j] - 1e-9) { far[j] = is; (waits[Math.floor(is / step)] ??= []).push(j); } }
    }
    return far;
  };
  // Of several pieces the one with the most of it.
  let piece: number[] = [], pieces = 0;
  const done = new Uint8Array(spots.length);
  for (let i = 0; i < spots.length; i++) if (!done[i]) { const all = [...walk(i).entries()].filter(([, far]) => far < Infinity).map(([k]) => k); pieces++; for (const k of all) done[k] = 1; if (all.length > piece.length) piece = all; if (pieces > 40) break; }
  if (pieces > 1) notes.push(`It is of ${pieces > 40 ? 'many' : pieces} pieces that do not touch, and only the largest one is told. Give each a name of its own.`);
  const furthest = (far: Float64Array) => piece.reduce((best, i) => (far[i] > far[best] ? i : best), piece[0]), one = furthest(walk(piece[0])), start = back ? furthest(walk(one)) : one, from = walk(start), end = from[furthest(from)], some = 48;
  let bins: number[][] = Array.from({ length: some }, () => []), way: Place[] = [];
  for (const i of piece) bins[Math.min(some - 1, Math.floor((from[i] / end) * some))].push(i);
  const middleOf = (bin: readonly number[]): Place => { const [l, h] = [[1e9, 1e9, 1e9], [-1e9, -1e9, -1e9]]; for (const i of bin) for (const k of [0, 1, 2]) { l[k] = Math.min(l[k], spots[i][k]); h[k] = Math.max(h[k], spots[i][k]); } return [(l[0] + h[0]) / 2, (l[1] + h[1]) / 2, (l[2] + h[2]) / 2]; };
  // How far a walk has come is no measure of how far along it is before it has been all around: both ends are left out, and found again below.
  const thick = bins.filter((bin) => bin.length > 2).map((bin) => { const [l, h] = [[1e9, 1e9, 1e9], [-1e9, -1e9, -1e9]]; for (const i of bin) for (const k of [0, 1, 2]) { l[k] = Math.min(l[k], spots[i][k]); h[k] = Math.max(h[k], spots[i][k]); } return Math.hypot(h[0] - l[0], h[1] - l[1], h[2] - l[2]); }).sort((a, b) => a - b), off = Math.min(Math.floor(some * 0.35), Math.ceil((thick[thick.length >> 1] / end) * some));
  way = bins.slice(off, some - off).filter((bin) => bin.length > 2).map(middleOf);
  let ups: Place[] = [], sides: Place[] = [], ways: Place[] = [], marks: number[] = [];
  // The way through its middle, told anew from what is around each piece of the last one.
  for (let round = 0; round < 6; round++) {
    way = way.map((place, i) => (i && i + 1 < way.length ? plus(plus([0, 0, 0], place, 0.5), plus(way[i - 1], way[i + 1]), 0.25) : place));
    ways = way.map((_, i) => unit(minus(way[Math.min(way.length - 1, i + 1)], way[Math.max(0, i - 1)])));
    // Each end goes as far as anything does.
    const reach = (at: Place, out: Place, wide: number) => piece.reduce((most, i) => { const off = minus(spots[i], at), on = dot(off, out); return long(minus(off, plus([0, 0, 0], out, on))) < wide ? Math.max(most, on) : most; }, -size), wide = size / 5, last = way.length - 1, [before, after] = [reach(way[0], minus([0, 0, 0], ways[0]), wide), reach(way[last], ways[last], wide)];
    way = [plus(way[0], ways[0], -before), ...way.slice(before > 1 ? 0 : 1, after > 1 ? undefined : -1), plus(way[last], ways[last], after)];
    marks = way.map(() => 0);
    for (let i = 1; i < way.length; i++) marks[i] = marks[i - 1] + long(minus(way[i], way[i - 1]));
    const full = marks[marks.length - 1], even_ = Array.from({ length: some + 1 }, (_, k): Place => { const at = (k / some) * full; let i = 0; while (i < marks.length - 2 && at > marks[i + 1]) i++; const t = (at - marks[i]) / (marks[i + 1] - marks[i] || 1); return plus(way[i], minus(way[i + 1], way[i]), Math.min(1, t)); });
    way = even_;
    ways = way.map((_, i) => unit(minus(way[Math.min(some, i + 1)], way[Math.max(0, i - 1)])));
    let up: Place = Math.abs(ways[0][1]) > 0.9 ? [0, 0, -1] : [0, 1, 0];
    const first = cross(ways[0], up), turn = first[0] < -1e-3 || (Math.abs(first[0]) <= 1e-3 && first[2] < 0) ? -1 : 1;
    [ups, sides] = [[], []];
    for (const one of ways) { const side = unit(cross(one, up)); if (long(side) > 0.5) up = unit(cross(side, one)); sides.push([side[0] * turn, side[1] * turn, side[2] * turn]); ups.push(up); }
    bins = way.map(() => []);
    for (const i of piece) { let [best, which] = [Infinity, 0]; way.forEach((place, k) => { const far = long(minus(spots[i], place)); if (far < best) [best, which] = [far, k]; }); bins[which].push(i); }
    if (round === 5) break;
    way = way.map((place, k) => {
      if (bins[k].length < 3) return place;
      const [a, b] = [sides[k], ups[k]].map((axis) => { const on = bins[k].map((i) => dot(minus(spots[i], place), axis)); return (Math.min(...on) + Math.max(...on)) / 2; });
      return plus(plus(place, sides[k], a), ups[k], b);
    });
  }
  const step = marks[marks.length - 1] / some || 1, cuts: Cut[] = [];
  way.forEach((place, k) => {
    // Those of its neighbours too, as far as they are beside it.
    const near = [k - 1, k, k + 1].flatMap((n) => bins[n] ?? []).filter((i) => Math.abs(dot(minus(spots[i], place), ways[k])) < step * 0.8), points = near.map((i): Pair => [dot(minus(spots[i], place), sides[k]), dot(minus(spots[i], place), ups[k])]);
    if (points.length < 4) return;
    const [w, h] = [0, 1].map((n) => Math.max(...points.map((at) => at[n])) - Math.min(...points.map((at) => at[n])));
    cuts.push({ along: k * step, row: [...place, w, h], ring: ringOf(points, [0, 0], w, h) });
  });
  if (cuts.length < 3) throw new Error('There is no way through the middle of it.');
  if (long(minus(way[0], way[some])) < step * 4) notes.push('It comes back to where it begins, which a tube does not: use what is turned, or two halves.');
  const { which, straight } = told(cuts, entries && Math.min(entries, LIMITS.stations), size), centred = even && cuts.every(({ row }) => Math.abs(row[0]) < 3);
  return { tube: which.map((i) => { const row = rounded(cuts[i].row); if (centred) row[0] = 0; return short(row); }), ...sectionOf(cuts, places, false, 'round'), ...(straight && which.length > 2 && { straight }) };
}

/** The outline of what `is` something, beginning at its lowest left corner, along the edges of the pixels. */
function traced(is: (x: number, y: number) => boolean, x: number, y: number): Pair[] {
  const out: Pair[] = [], [x0, y0] = [x, y], STEPS = [[1, 0], [0, 1], [-1, 0], [0, -1]];
  let way = 0;
  do {
    out.push([x, y]);
    // It has what it goes around on its left.
    const [left, right] = [[[0, 0], [-1, 0], [-1, -1], [0, -1]], [[0, -1], [0, 0], [-1, 0], [-1, -1]]].map((of) => is(x + of[way][0], y + of[way][1]));
    if (right) way = (way + 3) % 4;
    else if (!left) way = (way + 1) % 4;
    x += STEPS[way][0]; y += STEPS[way][1];
  } while ((x !== x0 || y !== y0) && out.length < 1e5);
  return out;
}

function plate({ form }: Own, { places = 12, from: asked }: Wish, notes: string[]): Record<string, unknown> {
  const [low, high] = boxOf(form), size = [0, 1, 2].map((k) => high[k] - low[k]), thin = size.indexOf(Math.min(...size)), from = asked ?? (['side', 'top', 'front'] as const)[thin], view: View = from === 'side' ? 'right' : from, { c } = LOOKS[view];
  const soup: Soup = { at: form.at, index: form.index, part: new Uint8Array(form.index.length / 3), names: [''] }, frame = frameOf(view, [low, high], Math.max(...size) / 400), { wide, high: tall, step, low: [a0, b0] } = frame, { part } = seen(soup, view, frame), is = (x: number, y: number) => x >= 0 && y >= 0 && x < wide && y < tall && part[y * wide + x] >= 0;
  // Its largest piece, by the way around each.
  const been = new Uint8Array(wide * tall), rims: Pair[][] = [];
  for (let y = 1; y < tall; y++) for (let x = 1; x < wide; x++) {
    if (!is(x, y) || been[y * wide + x]) continue;
    rims.push(traced(is, x, y));
    const waits = [[x, y]];
    while (waits.length) { const [i, j] = waits.pop()!; if (!is(i, j) || been[j * wide + i]) continue; been[j * wide + i] = 1; waits.push([i + 1, j], [i - 1, j], [i, j + 1], [i, j - 1]); }
  }
  const rim = rims.reduce((a, b) => (b.length > a.length ? b : a)), mm = ([x, y]: Pair): Pair => [a0 + x * step, b0 + y * step];
  if (rims.filter((one) => one.length > 12).length > 1) notes.push('Its outline is of several pieces, and only the largest is told.');
  // Holes in it, which are left to paint.
  const open = new Uint8Array(wide * tall), names = { side: ['z', 'y'], top: ['x', 'z'], front: ['x', 'y'] }[from];
  let holes = 0;
  const flood = (x: number, y: number): [number, number, number, number, number] => { const box: [number, number, number, number, number] = [x, y, x, y, 0], waits = [[x, y]]; while (waits.length) { const [i, j] = waits.pop()!; if (i < 0 || j < 0 || i >= wide || j >= tall || open[j * wide + i] || is(i, j)) continue; open[j * wide + i] = 1; box[0] = Math.min(box[0], i); box[1] = Math.min(box[1], j); box[2] = Math.max(box[2], i); box[3] = Math.max(box[3], j); box[4]++; waits.push([i + 1, j], [i - 1, j], [i, j + 1], [i, j - 1]); } return box; };
  flood(0, 0);
  for (let y = 0; y < tall; y++) for (let x = 0; x < wide; x++) if (!is(x, y) && !open[y * wide + x]) {
    const [x0, y0, x1, y1, many] = flood(x, y), [a, b] = mm([(x0 + x1 + 1) / 2, (y0 + y1 + 1) / 2]);
    if (many * step * step > 60 && ++holes <= 8) notes.push(`A hole ${Math.round((x1 - x0 + 1) * step)} by ${Math.round((y1 - y0 + 1) * step)} mm at ${names[0]} ${Math.round(a)}, ${names[1]} ${Math.round(b)} is closed: paint it dark and sunk in.`);
  }
  const { places: some } = fewer(rim.map(mm), Math.min(places, LIMITS.places), true, Math.max(1, step * 1.5));
  return { plate: some.map(([x, y]) => [Math.round(x), Math.round(y)]), ...(from !== 'side' && { from }), between: [Math.round(low[c]), Math.round(high[c])] };
}

/** How little it is the same all around an axis: how much it goes in and out on the way around, in parts of how far out it is. */
function uneven(form: Form, axis: Place, center: Place, side: Place, up: Place): number {
  const bands = 12, some = 24, out = new Float64Array(bands * some), along = Array.from({ length: form.at.length / 3 }, (_, i) => dot(minus(placeOf(form.at, i), center), axis)), [low, high] = [along.reduce((a, b) => Math.min(a, b), 1e9), along.reduce((a, b) => Math.max(a, b), -1e9)];
  along.forEach((on, i) => { const way = minus(placeOf(form.at, i), center), [a, b] = [dot(way, side), dot(way, up)], k = Math.min(bands - 1, Math.floor(((on - low) / (high - low || 1)) * bands)) * some + (Math.round((Math.atan2(a, b) / (Math.PI * 2)) * some + some) % some); out[k] = Math.max(out[k], Math.hypot(a, b)); });
  let [sum, count] = [0, 0];
  for (let k = 0; k < bands; k++) { const of = [...out.subarray(k * some, (k + 1) * some)].filter((r) => r > 0); if (of.length < some / 2) continue; const mean = of.reduce((a, b) => a + b, 0) / of.length; sum += Math.sqrt(of.reduce((a, b) => a + (b - mean) ** 2, 0) / of.length); count += mean; }
  return count ? sum / count : 1;
}
/** The three ways in which something is the longest, one square to the other. */
function spread(form: Form): Place[] {
  const count = form.at.length / 3, mean = [0, 0, 0], m = [[0, 0, 0], [0, 0, 0], [0, 0, 0]], v = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  for (let i = 0; i < count; i++) for (const k of [0, 1, 2]) mean[k] += form.at[i * 3 + k] / count;
  for (let i = 0; i < count; i++) for (const a of [0, 1, 2]) for (const b of [0, 1, 2]) m[a][b] += ((form.at[i * 3 + a] - mean[a]) * (form.at[i * 3 + b] - mean[b])) / count;
  for (let round = 0; round < 24; round++) for (const [p, q] of [[0, 1], [0, 2], [1, 2]]) {
    if (Math.abs(m[p][q]) < 1e-9) continue;
    const turn = 0.5 * Math.atan2(2 * m[p][q], m[q][q] - m[p][p]), [s, c] = [Math.sin(turn), Math.cos(turn)];
    for (const k of [0, 1, 2]) [m[k][p], m[k][q]] = [c * m[k][p] - s * m[k][q], s * m[k][p] + c * m[k][q]];
    for (const k of [0, 1, 2]) [m[p][k], m[q][k]] = [c * m[p][k] - s * m[q][k], s * m[p][k] + c * m[q][k]];
    for (const k of [0, 1, 2]) [v[k][p], v[k][q]] = [c * v[k][p] - s * v[k][q], s * v[k][p] + c * v[k][q]];
  }
  return [0, 1, 2].map((k) => unit([v[0][k], v[1][k], v[2][k]]));
}

function turned({ form, even }: Own, { places = 8, axis: asked }: Wish, notes: string[]): Record<string, unknown> {
  const about = (axis: Place) => {
    const ahead = unit(axis), side = unit(cross(Math.abs(ahead[1]) > 0.8 ? [0, 0, -1] : [0, 1, 0], ahead)), up = cross(ahead, side), ends = [side, up, ahead].map((way) => { let [l, h] = [1e9, -1e9]; for (let i = 0; i < form.at.length / 3; i++) { const on = dot(placeOf(form.at, i), way); l = Math.min(l, on); h = Math.max(h, on); } return [l, h]; }), mid = ends.map(([l, h]) => (l + h) / 2);
    const center = plus(plus(plus([0, 0, 0], side, mid[0]), up, mid[1]), ahead, mid[2]);
    return { ahead, side, up, center, half: (ends[2][1] - ends[2][0]) / 2, out: Math.max(ends[0][1] - ends[0][0], ends[1][1] - ends[1][0]) / 2, uneven: uneven(form, ahead, center, side, up) };
  };
  const plain: Place[] = [[1, 0, 0], [0, 1, 0], [0, 0, 1]], all = (asked ? [asked] : plain).map(about), least = all.reduce((a, b) => (b.uneven < a.uneven ? b : a));
  // One that leans only if it is a good deal rounder about that.
  const lean = asked ? undefined : spread(form).map((way) => about(way.map((n) => Math.round(n * 100)) as unknown as Place)).reduce((a, b) => (b.uneven < a.uneven ? b : a)), { ahead, side, up, center, half, out, uneven: rough } = lean && lean.uneven < least.uneven * 0.5 ? lean : least;
  if (rough > 0.1) notes.push(`It is not round: on the way around it goes in and out by ${Math.round(rough * 100)} % of how far out it is.`);
  // All that it sweeps over as it is turned, as pixels: across is how far out, up is how far along.
  const step = Math.max(out, half) / 220, wide = Math.ceil((out * 1.5) / step) + 4, tall = Math.ceil((half * 2) / step) + 6, swept = new Uint8Array(wide * tall), fine = split(form, Math.max(out, half) / 8), { at, index } = fine;
  const spot = (place: Place): Pair => { const way = minus(place, center); return [Math.hypot(dot(way, side), dot(way, up)) / step, (dot(way, ahead) + half) / step + 3]; };
  for (let t = 0; t < index.length; t += 3) {
    const [a, b, c] = [0, 1, 2].map((k) => placeOf(at, index[t + k])), [u, v] = [minus(b, a), minus(c, a)], steps = Math.max(1, Math.ceil((Math.max(long(u), long(v), long(minus(c, b))) / step) * 1.4));
    for (let i = 0; i <= steps; i++) for (let j = 0; j <= steps - i; j++) { const [x, y] = spot(plus(plus(a, u, i / steps), v, j / steps)); swept[Math.min(tall - 1, Math.round(y)) * wide + Math.min(wide - 1, Math.round(x))] = 1; }
  }
  // A hole along its axis is closed.
  let inner = 0;
  while (inner < wide && !Array.from({ length: tall }, (_, y) => swept[y * wide + inner]).some(Boolean)) inner++;
  if (inner > 1) {
    const ys = Array.from({ length: tall }, (_, y) => y).filter((y) => Array.from({ length: 4 }, (_, k) => swept[y * wide + inner + k]).some(Boolean));
    for (let x = 0; x <= inner + 3; x++) for (const y of [ys[0], ys[ys.length - 1]]) swept[y * wide + x] = 1;
    if (inner * step > 4) notes.push(`A hole along its axis, ${Math.round(inner * step * 2)} mm wide, is closed: paint it dark.`);
  }
  const open = new Uint8Array(wide * tall), waits = [[wide - 1, 0]];
  while (waits.length) { const [x, y] = waits.pop()!; if (x < 0 || y < 0 || x >= wide || y >= tall || open[y * wide + x] || swept[y * wide + x]) continue; open[y * wide + x] = 1; waits.push([x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]); }
  const is = (x: number, y: number) => x >= 0 && y >= 0 && x < wide && y < tall && !open[y * wide + x];
  let first = 0;
  while (first < tall && !is(0, first)) first++;
  const rim = traced(is, 0, first), last = rim.findIndex(([x, y], i) => i > 0 && x === 0 && rim[(i + 1) % rim.length][0] === 0 && y > first), path = rim.slice(0, last < 0 ? undefined : last + 1).map(([x, y]): Pair => [Math.max(0, x - 0.5) * step, (y - 3.5) * step - half]);
  // What is the same on both sides of the middle is told by its right half, and is there twice.
  const twice = Math.abs(ahead[0]) > 0.999 && even && Math.abs(center[0]) < 2, some = twice ? [...path].reverse().filter(([, along]) => along >= 0) : path;
  if (twice) { some.reverse(); const from = some.findIndex(([, along]) => along >= 0); some.splice(0, from); some.unshift([some[0][0], 0]); some.reverse(); }
  const told_ = fewer(twice ? some.reverse() : some, Math.min(places, LIMITS.places), false, 1).places, by = ahead[0] < -0.999 ? -1 : 1, begin = twice ? 0 : told_[0][1], from = twice ? ([0, center[1], center[2]] as Place) : plus(center, ahead, begin);
  return { turned: told_.map(([r, along]) => [Math.round(r), Math.round((along - begin) * (twice ? by : 1))]), at: rounded(from), axis: ahead.map((n) => Math.round((twice ? n * by : n) * (plain.some((axis) => Math.abs(dot(axis, ahead)) > 0.9999) ? 1 : 100))), ...(twice && { mirror: true }) };
}

/** What a shape of a recipe looks like with all the places it can have. */
export function drawn(shape: Shape): Form {
  const solid = solidOf(shape, 0), us = solid.columns[solid.columns.length - 1].at, vs = [...new Set(solid.rows.flatMap(({ at }) => at))].sort((a, b) => a - b), full = us, at: number[] = [], index: number[] = [], wide = full.length;
  for (const v of vs) for (const u of full) at.push(...solid.at(u, v, wide));
  const across = solid.around ? wide : wide - 1;
  for (let i = 0; i + 1 < vs.length; i++) for (let j = 0; j < across; j++) { const k = (j + 1) % wide, [a, b, c, d] = [i * wide + j, i * wide + k, (i + 1) * wide + k, (i + 1) * wide + j]; index.push(a, b, c, a, c, d); }
  // Its lids, each around its middle: they are for measuring and not for looking.
  solid.lids.forEach((lid, end) => { if (!lid) return; const first = end ? (vs.length - 1) * wide : 0, middle = [0, 0, 0]; for (let j = 0; j < wide; j++) for (const k of [0, 1, 2]) middle[k] += at[(first + j) * 3 + k] / wide; at.push(...middle); for (let j = 0; j < across; j++) index.push(at.length / 3 - 1, first + j, first + ((j + 1) % wide)); });
  if (shape.mirror) { const count = at.length / 3, many = index.length; for (let i = 0; i < count; i++) at.push(-at[i * 3], at[i * 3 + 1], at[i * 3 + 2]); for (let t = 0; t < many; t++) index.push(index[t] + count); }
  return { at, normal: [], index };
}

/** What can be seen of a surface from six sides, as places, and the same by the cell that they are in. */
interface Skin { places: Place[]; cells: Map<number, Place[]> }
type Box = [number[], number[]];
const cellOf = (box: Box, cell: number, place: Place): Place => [Math.floor((place[0] - box[0][0]) / cell), Math.floor((place[1] - box[0][1]) / cell), Math.floor((place[2] - box[0][2]) / cell)], spotOf = (x: number, y: number, z: number) => (x + 512) * 2 ** 20 + (y + 512) * 2 ** 10 + z + 512;
function skinOf({ at, index }: Form, box: Box, step: number): Skin {
  const soup: Soup = { at, index, part: new Uint8Array(index.length / 3), names: [''] }, cells = new Map<number, Place[]>(), places = (['right', 'left', 'front', 'back', 'top', 'bottom'] as const).flatMap((view) => {
    const { frame: { wide, low }, near } = seen(soup, view, frameOf(view, box, step)), { a: p, b: q, c, sign } = LOOKS[view], out: Place[] = [];
    near.forEach((deep, i) => { if (deep === -Infinity) return; const at = [0, 0, 0]; at[p] = low[0] + ((i % wide) + 0.5) * step; at[q] = low[1] + (Math.floor(i / wide) + 0.5) * step; at[c] = deep * sign; out.push(at as unknown as Place); });
    return out;
  });
  for (const place of places) { const [x, y, z] = cellOf(box, step * 5, place), spot = spotOf(x, y, z), there = cells.get(spot); if (there) there.push(place); else cells.set(spot, [place]); }
  return { places, cells };
}
/** The one that is measured against is the same for every shape that is tried. */
const kept = new WeakMap<Form, { box: Box; step: number; skin: Skin }>();
/** How far a shape is from a part where they can be seen, on the average and the most. */
export function apart(part: Form, shape: Form, some = 4000): { off: number; most: number; at: Place } {
  const own = boxOf(part), both = bounds(...[part, shape].map(({ at, index }): Soup => ({ at, index, part: [], names: [] }))), room = Math.max(...own[0].map((n, k) => own[1][k] - n)) * 0.12;
  let mine = kept.get(part);
  if (!mine || [0, 1, 2].some((k) => both[0][k] < mine!.box[0][k] || both[1][k] > mine!.box[1][k])) {
    const box: Box = [both[0].map((n, k) => Math.min(n, own[0][k] - room)), both[1].map((n, k) => Math.max(n, own[1][k] + room))], step = Math.max(...box[0].map((n, k) => box[1][k] - n)) / 190;
    kept.set(part, (mine = { box, step, skin: skinOf(part, box, step) }));
  }
  // Beyond so many cells it is as far as can be.
  const { box, step } = mine, FAR = 5, cell = step * 5, skins = [mine.skin, skinOf(shape, box, step)];
  let [sum, count, most] = [0, 0, 0], worst: Place = [0, 0, 0];
  for (const [one, other] of [[0, 1], [1, 0]]) {
    const { places } = skins[one], { cells } = skins[other], every = Math.max(1, Math.floor(places.length / some));
    for (let i = 0; i < places.length; i += every) {
      const place = places[i], [x, y, z] = cellOf(box, cell, place);
      let best = (FAR * cell) ** 2;
      for (let r = 0; r <= FAR && (r <= 1 || ((r - 1) * cell) ** 2 < best); r++) for (let dx = -r; dx <= r; dx++) for (let dy = -r; dy <= r; dy++) for (let dz = -r; dz <= r; dz += Math.max(Math.abs(dx), Math.abs(dy)) === r ? 1 : Math.max(1, 2 * r)) {
        const near = cells.get(spotOf(x + dx, y + dy, z + dz));
        if (near) for (const to of near) best = Math.min(best, (to[0] - place[0]) ** 2 + (to[1] - place[1]) ** 2 + (to[2] - place[2]) ** 2);
      }
      // As near as the pixels are is no difference.
      const far = Math.max(0, Math.sqrt(best) - step * 0.7);
      sum += far;
      count++;
      if (far > most) [most, worst] = [far, place];
    }
  }
  return { off: count ? sum / count : 0, most, at: rounded(worst) as unknown as Place };
}

const six = ({ form }: Own): number[] => { const [low, high] = boxOf(form); return rounded([...low.map((n, k) => (n + high[k]) / 2), ...low.map((n, k) => high[k] - n)]); };
const MAKE = { loft, tube, turned, plate, box: (part: Own) => ({ box: six(part) }), ball: (part: Own) => ({ ball: six(part) }) };
const BASE = { name: 'a', color: '#000000', box: [0, 0, 0, 1, 1, 1] };
/** The entry of a recipe that comes the nearest to a part of a sculpt as one of the shapes. */
export function propose(part: Own, name: string, kind: Kind, wish: Wish = {}): Proposal {
  // Which end a tube begins at decides how its section lies.
  if (kind !== 'tube') return proposed(part, name, kind, wish, false);
  const [there, back] = [false, true].map((way) => proposed(part, name, kind, wish, way)), cost = costOf(part);
  return cost(back) < cost(there) ? back : there;
}
/** Of two that are as good, for something so large, the shorter one is better. */
export const costOf = (part: Own) => { const by = 1 / Math.max(1, sizeOf(part) * 0.002); return ({ off, bytes }: Pick<Proposal, 'off' | 'bytes'>) => off * by + bytes * 0.02; };
function proposed(part: Own, name: string, kind: Kind, wish: Wish, back: boolean): Proposal {
  const notes: string[] = [], shape = MAKE[kind](part, wish, notes, back), entry = { name, color: part.color, finish: part.finish, ...(part.twice && { mirror: true }), ...shape };
  const { recipe: { parts }, bytes } = compileRecipe({ parts: [BASE, entry] }), alone = compileRecipe({ parts: [BASE] }).bytes.length, made = parts[1], whole = kind === 'turned' && 'mirror' in shape;
  return { kind, entry, bytes: bytes.length - alone, notes, ...apart(part.form, drawn(whole ? made : { ...made, mirror: false }), wish.spots) };
}
/** Every shape that can be had of it, the nearest first. */
export function proposals(part: Own, name: string, wish: Wish = {}, kinds: readonly Kind[] = KINDS): (Proposal | { kind: Kind; wrong: string })[] {
  const cost = costOf(part), all: (Proposal | { kind: Kind; wrong: string })[] = [];
  // A box is tried first: what is one needs no other shape.
  for (const kind of [...kinds].sort((a, b) => Number(b === 'box') - Number(a === 'box'))) {
    try { all.push(propose(part, name, kind, wish)); } catch (error) { all.push({ kind, wrong: (error as Error).message }); }
    const last = all[all.length - 1];
    if (wish.spots && kind === 'box' && 'off' in last && cost(last) < 0.75) break;
  }
  return all.sort((a, b) => ('off' in a ? cost(a) : 1e9) - ('off' in b ? cost(b) : 1e9));
}
export type { Part };
