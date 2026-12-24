// MEASURES two things against each other, a sculpt (./sculpt) and the recipe that is to look like it: how far their outlines are apart from the side, the front
// and above, and where the most, in millimetres and in words. Whoever writes the recipe brings those numbers down.
//
// Both are looked at straight on, without perspective, as pictures in which each pixel knows how near it is and which part it is of (`seen`).

/** Triangles in millimetres, and which of `names` each is of. */
export interface Soup { at: ArrayLike<number>; index: ArrayLike<number>; part: ArrayLike<number>; names: readonly string[] }
export type View = 'right' | 'left' | 'front' | 'back' | 'top' | 'bottom';
/** Which axis goes across, which goes up, and which one is looked along, from the end that `sign` says. */
export const LOOKS: Record<View, { a: number; b: number; c: number; sign: number }> = { right: { a: 2, b: 1, c: 0, sign: 1 }, left: { a: 2, b: 1, c: 0, sign: -1 }, front: { a: 0, b: 1, c: 2, sign: -1 }, back: { a: 0, b: 1, c: 2, sign: 1 }, top: { a: 0, b: 2, c: 1, sign: 1 }, bottom: { a: 0, b: 2, c: 1, sign: -1 } };
/** What a picture is of: its lowest corner, how large a pixel is, and how many there are. */
export interface Frame { low: [number, number]; step: number; wide: number; high: number }
export interface Seen { frame: Frame; /** How far towards the eye, or -Infinity. */ near: Float32Array; /** Which part, or -1. */ part: Int16Array }

export function bounds(...soups: Soup[]): [low: number[], high: number[]] {
  const [low, high] = [[1e9, 1e9, 1e9], [-1e9, -1e9, -1e9]];
  for (const { at, index } of soups) for (let t = 0; t < index.length; t++) for (let k = 0; k < 3; k++) { const n = at[index[t] * 3 + k]; low[k] = Math.min(low[k], n); high[k] = Math.max(high[k], n); }
  return [low, high];
}
export function frameOf(view: View, [low, high]: [number[], number[]], step?: number): Frame {
  const { a, b } = LOOKS[view], size = step ?? Math.max(1, Math.ceil(Math.max(high[a] - low[a], high[b] - low[b]) / 1000)), spare = 4;
  return { low: [low[a] - spare * size, low[b] - spare * size], step: size, wide: Math.ceil((high[a] - low[a]) / size) + spare * 2, high: Math.ceil((high[b] - low[b]) / size) + spare * 2 };
}

/** What is seen of it from there. */
export function seen({ at, index, part }: Soup, view: View, frame: Frame, only?: (part: number) => boolean): Seen {
  const { a, b, c, sign } = LOOKS[view], { low, step, wide, high } = frame, near = new Float32Array(wide * high).fill(-Infinity), of = new Int16Array(wide * high).fill(-1);
  for (let t = 0; t < index.length; t += 3) {
    const own = part[t / 3];
    if (only && !only(own)) continue;
    const [i, j, k] = [index[t] * 3, index[t + 1] * 3, index[t + 2] * 3];
    const [ax, ay, bx, by, cx, cy] = [(at[i + a] - low[0]) / step, (at[i + b] - low[1]) / step, (at[j + a] - low[0]) / step, (at[j + b] - low[1]) / step, (at[k + a] - low[0]) / step, (at[k + b] - low[1]) / step];
    const area = (bx - ax) * (cy - ay) - (cx - ax) * (by - ay);
    if (Math.abs(area) < 1e-9) continue;
    const [az, bz, cz] = [at[i + c] * sign, at[j + c] * sign, at[k + c] * sign];
    const x0 = Math.max(0, Math.ceil(Math.min(ax, bx, cx) - 0.5)), x1 = Math.min(wide - 1, Math.floor(Math.max(ax, bx, cx) - 0.5)), y0 = Math.max(0, Math.ceil(Math.min(ay, by, cy) - 0.5)), y1 = Math.min(high - 1, Math.floor(Math.max(ay, by, cy) - 0.5));
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      const [px, py] = [x + 0.5, y + 0.5], u = ((bx - px) * (cy - py) - (cx - px) * (by - py)) / area, v = ((cx - px) * (ay - py) - (ax - px) * (cy - py)) / area, w = 1 - u - v;
      if (u < -1e-6 || v < -1e-6 || w < -1e-6) continue;
      const z = u * az + v * bz + w * cz, spot = y * wide + x;
      if (z > near[spot]) { near[spot] = z; of[spot] = own; }
    }
  }
  return { frame, near, part: of };
}

/** For each pixel how far the nearest one is that `has` something, and which. */
function nearest(has: (spot: number) => boolean, wide: number, high: number): { far: Float32Array; which: Int32Array } {
  const FAR = 1e12, best = new Float64Array(wide * high), which = new Int32Array(wide * high).fill(-1), most = Math.max(wide, high), v = new Int32Array(most), z = new Float64Array(most + 1);
  for (let i = 0; i < best.length; i++) { const is = has(i); best[i] = is ? 0 : FAR; if (is) which[i] = i; }
  // First down each column, then along each row: the lowest of the parabolas that stand on what was found before.
  const pass = (count: number, first: number, by: number) => {
    const f = new Float64Array(count), from = new Int32Array(count);
    for (let q = 0; q < count; q++) { f[q] = best[first + q * by]; from[q] = which[first + q * by]; }
    let k = 0;
    v[0] = 0; z[0] = -Infinity; z[1] = Infinity;
    for (let q = 1; q < count; q++) {
      let s = (f[q] + q * q - f[v[k]] - v[k] * v[k]) / (2 * q - 2 * v[k]);
      while (s <= z[k]) { k--; s = (f[q] + q * q - f[v[k]] - v[k] * v[k]) / (2 * q - 2 * v[k]); }
      v[++k] = q; z[k] = s; z[k + 1] = Infinity;
    }
    k = 0;
    for (let q = 0; q < count; q++) { while (z[k + 1] < q) k++; best[first + q * by] = (q - v[k]) ** 2 + f[v[k]]; which[first + q * by] = from[v[k]]; }
  };
  for (let x = 0; x < wide; x++) pass(high, x, wide);
  for (let y = 0; y < high; y++) pass(wide, y * wide, 1);
  return { far: Float32Array.from(best, Math.sqrt), which };
}
/** Which pixels nothing is on and that can be come to from outside. */
function outside(has: (spot: number) => boolean, wide: number, high: number): Uint8Array {
  const out = new Uint8Array(wide * high), waits = [0];
  out[0] = 1;
  while (waits.length) {
    const spot = waits.pop()!, x = spot % wide, y = (spot / wide) | 0;
    for (const [i, j] of [[x - 1, y], [x + 1, y], [x, y - 1], [x, y + 1]]) if (i >= 0 && j >= 0 && i < wide && j < high && !out[j * wide + i] && !has(j * wide + i)) { out[j * wide + i] = 1; waits.push(j * wide + i); }
  }
  return out;
}

export interface Spot { /** Millimetres. */ far: number; /** Where on the picture, in millimetres. */ at: [number, number]; words: string }
export interface Off {
  view: 'side' | 'front' | 'top';
  /** How far the two outlines are apart on the average, in millimetres, and where they are the furthest. */
  off: number;
  /** How much of what can be seen through in the sculpt cannot in the recipe, in parts of all that it covers. */
  closed: number;
  worst: Spot[];
  sculpt: Seen;
  recipe: Seen;
}
export const AXES: Record<Off['view'], [string, string]> = { side: ['z', 'y'], front: ['x', 'y'], top: ['x', 'z'] };
const WAYS: Record<Off['view'], [string, string, string, string]> = {
  side: ['in front', 'at the back', 'at the bottom', 'at the top'], front: ['on the left', 'on the right', 'at the bottom', 'at the top'], top: ['on the left', 'on the right', 'in front', 'at the back'],
};
/** The places where it is the most, each a good way off from the ones before. */
function peaks(value: Float32Array, frame: Frame, least: number, apart: number, most: number): number[] {
  const { wide, step } = frame, out: number[] = [], spots = Array.from(value.keys()).filter((i) => value[i] >= least).sort((i, j) => value[j] - value[i]);
  for (const i of spots) {
    if (out.length >= most) break;
    if (out.every((j) => Math.hypot((i % wide) - (j % wide), ((i / wide) | 0) - ((j / wide) | 0)) * step > apart)) out.push(i);
  }
  return out;
}

/** The two outlines from one side. */
export function outlines(sculpt: Soup, recipe: Soup, view: Off['view'], most = 4): Off {
  const eye = view === 'side' ? 'right' : view, frame = frameOf(eye, bounds(sculpt, recipe)), [a, b] = [seen(sculpt, eye, frame), seen(recipe, eye, frame)], { wide, high, step, low } = frame;
  const has = (one: Seen) => (spot: number) => one.part[spot] >= 0, [inA, inB] = [has(a), has(b)], toA = nearest(inA, wide, high), toB = nearest(inB, wide, high), [openA, openB] = [outside(inA, wide, high), outside(inB, wide, high)];
  // What the recipe closes is told by itself: a wheel with painted spokes does, and is meant to.
  const value = new Float32Array(wide * high), gaps = new Float32Array(wide * high);
  let [apart, rim, shut, all] = [0, 0, 0, 0];
  for (let y = 0; y < high; y++) for (let x = 0; x < wide; x++) {
    const i = y * wide + x, [p, q] = [inA(i), inB(i)];
    if (p) all++;
    if (!p && q && !openA[i]) { shut++; gaps[i] = toA.far[i] * step; }
    else if (p !== q) { apart++; value[i] = (p ? toB : toA).far[i] * step; }
    if (x + 1 < wide && openA[i] !== openA[i + 1]) rim++;
    if (y + 1 < high && openA[i] !== openA[i + wide]) rim++;
  }
  const least = Math.max(6, step * 3), worst = [...peaks(value, frame, least, 160, most), ...peaks(gaps, frame, least, 400, 2)].map((i): Spot => {
    const missing = inA(i), from = (missing ? toB : toA).which[i], [dx, dy] = [(i % wide) - (from % wide), ((i / wide) | 0) - ((from / wide) | 0)], ways = WAYS[view], way = Math.abs(dx) > Math.abs(dy) ? ways[dx < 0 ? 0 : 1] : ways[dy < 0 ? 2 : 3];
    const at: [number, number] = [Math.round(low[0] + ((i % wide) + 0.5) * step), Math.round(low[1] + (((i / wide) | 0) + 0.5) * step)], far = Math.round(value[i] || gaps[i]), names = AXES[view], where = `near ${names[0]} ${at[0]}, ${names[1]} ${at[1]}`;
    const words = missing ? (!openB[i] ? `${where} the sculpt has "${sculpt.names[a.part[i]]}", and the recipe has nothing for ${far} mm around` : `${far} mm too little ${way}, ${where}: the sculpt has "${sculpt.names[a.part[i]]}" there`)
      : !openA[i] ? `"${recipe.names[b.part[i]]}" closes a gap ${far * 2} mm wide ${where}` : `${far} mm too much ${way}, ${where}: that is "${recipe.names[b.part[i]]}"`;
    return { far, at, words };
  });
  return { view, off: rim ? (apart * step) / (rim * (Math.PI / 4)) : 0, closed: shut / (all || 1), worst, sculpt: a, recipe: b };
}

/** Where the surface of the recipe lies further in or out than that of the sculpt, seen from one side. */
export function surfaces(sculpt: Soup, recipe: Soup, view: View, most = 2): { view: View; off: number; worst: Spot[] } {
  const frame = frameOf(view, bounds(sculpt, recipe), 6), [a, b] = [seen(sculpt, view, frame), seen(recipe, view, frame)], { wide, high, step, low } = frame, MOST = 90, reach = 8;
  const sums = new Float64Array((wide + 1) * (high + 1)), counts = new Float64Array((wide + 1) * (high + 1));
  let all = 0, count = 0;
  for (let y = 0; y < high; y++) for (let x = 0; x < wide; x++) {
    const i = y * wide + x, both = a.part[i] >= 0 && b.part[i] >= 0, d = both ? Math.min(MOST, Math.max(-MOST, a.near[i] - b.near[i])) : 0, to = (y + 1) * (wide + 1) + x + 1;
    if (both) { all += Math.abs(d); count++; }
    sums[to] = d + sums[to - 1] + sums[to - wide - 1] - sums[to - wide - 2];
    counts[to] = Number(both) + counts[to - 1] + counts[to - wide - 1] - counts[to - wide - 2];
  }
  const mean = new Float32Array(wide * high), over = (of: Float64Array, x0: number, y0: number, x1: number, y1: number) => of[y1 * (wide + 1) + x1] - of[y0 * (wide + 1) + x1] - of[y1 * (wide + 1) + x0] + of[y0 * (wide + 1) + x0];
  for (let y = reach; y + reach < high; y++) for (let x = reach; x + reach < wide; x++) {
    const box = [x - reach, y - reach, x + reach + 1, y + reach + 1] as const, many = over(counts, ...box);
    if (many > (reach * 2 + 1) ** 2 * 0.7) mean[y * wide + x] = over(sums, ...box) / many;
  }
  const names = AXES[view === 'top' ? 'top' : view === 'front' || view === 'back' ? 'front' : 'side'];
  return {
    view, off: count ? all / count : 0,
    worst: peaks(mean.map(Math.abs) as Float32Array, frame, 18, 250, most).map((i): Spot => {
      // It is the mean around there, and there may be a gap right at its middle: what is there is told by the nearest place that both have something at.
      let there = i, best = Infinity;
      for (let y = -reach; y <= reach; y++) for (let x = -reach; x <= reach; x++) { const k = i + y * wide + x; if (a.part[k] >= 0 && b.part[k] >= 0 && x * x + y * y < best) [there, best] = [k, x * x + y * y]; }
      const at: [number, number] = [Math.round(low[0] + ((there % wide) + 0.5) * step), Math.round(low[1] + (((there / wide) | 0) + 0.5) * step)], far = Math.round(Math.abs(mean[i]));
      return { far, at, words: `${far} mm too ${mean[i] > 0 ? 'deep' : 'far out'} near ${names[0]} ${at[0]}, ${names[1]} ${at[1]}: "${recipe.names[b.part[there]]}" where the sculpt has "${sculpt.names[a.part[there]]}"` };
    }),
  };
}

/** How much of all that is seen from five sides each part is, from 0 to 1. */
export function shares(soup: Soup): number[] {
  const counts = soup.names.map(() => 0), box = bounds(soup);
  let all = 0;
  for (const view of ['right', 'left', 'front', 'back', 'top'] as const) for (const part of seen(soup, view, frameOf(view, box, 5)).part) if (part >= 0) { counts[part]++; all++; }
  return counts.map((count) => count / (all || 1));
}

/** The two outlines over each other, as pixels: grey where both are, red where only the sculpt is and blue where only the recipe is. */
export function overlay({ sculpt, recipe, view }: Off): { pixels: Uint8Array; wide: number; high: number } {
  const { wide, high } = sculpt.frame, pixels = new Uint8Array(wide * high * 4);
  for (let y = 0; y < high; y++) for (let x = 0; x < wide; x++) {
    // Up is up, ahead is on the right from the side, and at the top from above.
    const from = (view === 'top' ? y : high - 1 - y) * wide + (view === 'side' ? wide - 1 - x : x), [p, q] = [sculpt.part[from] >= 0, recipe.part[from] >= 0];
    pixels.set([...(p && q ? [96, 102, 112] : p ? [255, 82, 58] : q ? [64, 150, 255] : [20, 22, 27]), 255], (y * wide + x) * 4);
  }
  return { pixels, wide, high };
}
/** Where on that picture a place is, from 0 to 1. */
export function onOverlay({ sculpt: { frame: { low, step, wide, high } }, view }: Off, [a, b]: [number, number]): [number, number] {
  const [x, y] = [(a - low[0]) / step / wide, (b - low[1]) / step / high];
  return [view === 'side' ? 1 - x : x, view === 'top' ? y : 1 - y];
}
