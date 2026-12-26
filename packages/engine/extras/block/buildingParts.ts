// The solids of many buildings as the graphics card is given them, each with how far off it is still drawn. No three.js here: a worker does this (./buildingWorker).
//
// DETAIL BY DISTANCE, PART BY PART. Nothing is asked of whoever built a block. Each solid is drawn as long as it is large enough to be seen from where the eye is: a tower's body from
// kilometres away, a sill from across the street. So a tower costs what can be seen of it, however many solids it has. What is thin grows out of nothing over the last of its way
// (./BuildingMaterial), so nobody sees it come.

import type { Shape } from './ExteriorShapes';

/**
 * What a solid is drawn from, with the numbers and the triangles of one. A bar and a ball fill the box between two places; the rest go around a footprint between them, with so many corners at
 * most. The first twelve numbers are the same for all: from where, how wide; to where, how deep; the colour, the finish with the side that is the thinnest and with the number of its painted
 * sheet, how far off it is drawn, and how high its block stands. Then come the footprint, how wide it is at either end, and how long a metre of the way around it is.
 */
export const FORMS = [
  { name: 'bar', numbers: 12, triangles: 12, corners: 0 },
  { name: 'post', numbers: 16, triangles: 28, corners: 8 },
  { name: 'drum', numbers: 16, triangles: 60, corners: 16 },
  { name: 'ball', numbers: 12, triangles: 80, corners: 0 },
  { name: 'globe', numbers: 12, triangles: 288, corners: 0 },
] as const;
const [BAR, POST, DRUM, BALL, GLOBE] = FORMS.map((_, form) => form);

/** What is drawn from farther than `NEAR` is at hand with all of its square of ground, in small squares or, from farther than `MIDDLE`, in large ones that are always there.
 * The rest of a building comes and goes, in storeys of so many metres. */
export const NEAR = 230, MIDDLE = 900, STOREY = 80, SMALL = 256, LARGE = 512;

/**
 * How far off a part is drawn that is seen from `far` metres, where blocks have all of their detail `detail` times as far off as usual (../world/streetDistance). Nearer than usual, only what is detail
 * comes nearer: all that `NEAR` is about by as much, and less and less of the rest, up to what is drawn from `MIDDLE`, which stays. So no choice takes a building out of the skyline.
 */
export const drawnFrom = (far: number, detail: number): number => Math.max(far * detail, Math.min(far, MIDDLE - (MIDDLE - far) * steep(detail)));
/** The other way round: how far off a part is seen from that is drawn from `away` metres. */
export const seenFrom = (away: number, detail: number): number => (detail >= 1 || away < NEAR * detail ? away / detail : away < MIDDLE ? MIDDLE - (MIDDLE - away) / steep(detail) : away);
/** How fast that goes between `NEAR` and `MIDDLE`. */
export const steep = (detail: number): number => Math.max(1, (MIDDLE - NEAR * detail) / (MIDDLE - NEAR));

/** What shines is seen from this many times as far. */
const LIGHT = 3, SHINES = 3600, SEEN = 900, CLOSE = 165, LEAST = 46;
/** What is round and no thicker than this many metres has half as many corners. */
const THIN = 0.6;

/** How far off a bar is drawn: `sides` are how wide, long and deep it is, and `level` whether the thinnest of them is upright, so that one sees no more of it than that. */
export function farOf(sides: readonly [number, number, number], level: boolean, light: boolean): number {
  const [thin, middle, long] = [...sides].sort((a, b) => a - b), seen = level ? thin : middle;
  if (light) return Math.max(LEAST, seen * SHINES * Math.min(1, long / 12));
  return Math.max(LEAST, Math.min(CLOSE, seen * SEEN), seen * seen * 115 * Math.min(1, long / 12));
}

/** The footprint of an extrusion, around its middle and 1 wide and deep, the way around that ./BuildingMaterial goes: of each corner its place, how far around it is, and how far it is to the next, in metres. */
export const POINTS = 16, ROW = POINTS * 4;
export type Footprint = Float32Array<ArrayBuffer>;
/** The footprints that every page has: circles of `POINTS` and of half as many corners, whose way around is in shares of the radius. */
export const CIRCLES: readonly Footprint[] = [POINTS, POINTS / 2].map((corners) => {
  const row = new Float32Array(ROW), turn = (2 * Math.PI) / corners;
  for (let i = 0; i < POINTS; i++) { const at = i % corners; row.set([Math.sin(at * turn) / 2, Math.cos(at * turn) / 2, at * turn, turn], i * 4); }
  return row;
});

/** One solid: what it is drawn from, its numbers (`FORMS`), and its footprint if that is no circle. */
export interface Part { form: number; far: number; numbers: number[]; footprint?: Footprint }
/** All parts of one form in some place, those first that are drawn from the farthest off, so that as many of them as are seen are the first of the buffer. The footprints are those it has, and a part names one by its place after the circles. */
export interface Batch { form: number; numbers: Float32Array<ArrayBuffer>; fars: Float32Array<ArrayBuffer>; footprints: Footprint[] }
export interface Parts { batches: Batch[]; box: [number, number, number, number, number, number] }

function around(points: readonly (readonly [number, number])[], [x, z]: readonly [number, number], wide: number, deep: number): Footprint {
  const area = points.reduce((sum, [ax, az], i) => { const [bx, bz] = points[(i + 1) % points.length]; return sum + az * bx - ax * bz; }, 0);
  const order = area > 0 ? points : [...points].reverse(), row = new Float32Array(ROW);
  let way = 0;
  for (let i = 0; i < POINTS; i++) {
    // The corners that it does not have are where the first is, and so nothing is seen of them.
    const [ax, az] = order[i] ?? order[0], [bx, bz] = i < order.length ? order[(i + 1) % order.length] : [ax, az], long = Math.hypot(bx - ax, bz - az);
    row.set([(ax - x) / wide, (az - z) / deep, way, long], i * 4);
    way += long;
  }
  return row;
}

/** The parts of a building that stands around `x`, `z` on land that is `stands` high. `first` is the number of the first of its painted sheets, or 0. */
export function partsOf(shapes: readonly Shape[], x: number, z: number, stands: number, first = 0): Part[] {
  return shapes.map(({ kind, finish, sheet = 0, colour, values: v }) => {
    let from: number[], to: number[], wide: number, deep: number, form = BAR, footprint: Footprint | undefined, more: number[] = [];
    if (kind === 1) [from, to, wide, deep] = [v.slice(0, 3), v.slice(3, 6), v[6], v[7]];
    else if (kind === 2) {
      const radius = Math.max(v[6], v[7]);
      [from, to, wide, deep] = [v.slice(0, 3), v.slice(3, 6), radius * 2, radius * 2];
      form = radius * 2 > THIN ? DRUM : POST;
      more = [form === DRUM ? 0 : 1, v[6] / radius, v[7] / radius, radius];
    } else if (kind === 4) {
      const points = Array.from({ length: v.length / 2 - 1 }, (_, i) => [v[2 + i * 2], v[3 + i * 2]] as const), [xs, zs] = [0, 1].map((i) => points.map((point) => point[i]));
      const [x0, x1, z0, z1] = [Math.min(...xs), Math.max(...xs), Math.min(...zs), Math.max(...zs)], middle = [(x0 + x1) / 2, (z0 + z1) / 2] as const;
      [from, to, wide, deep] = [[middle[0], v[0], middle[1]], [middle[0], v[1], middle[1]], x1 - x0, z1 - z0];
      form = points.length > POINTS / 2 ? DRUM : POST;
      footprint = around(points, middle, wide, deep);
      more = [CIRCLES.length, 1, 1, 1];
    } else {
      const by = kind === 0 ? 1 : 2;
      [from, to, wide, deep] = [[v[0], v[1] - v[4] * by / 2, v[2]], [v[0], v[1] + v[4] * by / 2, v[2]], v[3] * by, v[5] * by];
      if (kind === 3) { form = Math.max(wide, deep, v[4] * 2) > THIN * 2 ? GLOBE : BALL; sheet = 0; }
    }
    const [dx, dy, dz] = [0, 1, 2].map((i) => to[i] - from[i]), long = Math.hypot(dx, dy, dz), steep = Math.abs(dy) > long * 0.7;
    const sides = [wide, long, deep] as [number, number, number], thinnest = sides.indexOf(Math.min(...sides));
    // Along a level bar the depth goes up, and along an upright one the length does.
    const level = steep ? thinnest === 1 : thinnest === 2, far = farOf(sides, level, finish === LIGHT);
    return { form, far, footprint, numbers: [from[0] + x, from[1], from[2] + z, wide, to[0] + x, to[1], to[2] + z, deep, colour, finish + 8 * thinnest + (first && sheet ? 32 * (first + sheet - 1) : 0), far, stands, ...more] };
  });
}

/** These parts as they go to the graphics card. */
export function packed(parts: readonly Part[]): Parts {
  const box: Parts['box'] = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
  const batches = FORMS.map(({ numbers: wide }, form): Batch => {
    const some = parts.filter((part) => part.form === form).sort((a, b) => b.far - a.far), numbers = new Float32Array(some.length * wide), fars = new Float32Array(some.length);
    const footprints: Footprint[] = [], known = new Map<string, number>();
    some.forEach(({ numbers: row, far, footprint }, n) => {
      numbers.set(row, n * wide);
      fars[n] = far;
      if (footprint) {
        const key = footprint.join();
        if (!known.has(key)) known.set(key, footprints.push(footprint) - 1);
        numbers[n * wide + 12] = CIRCLES.length + known.get(key)!;
      }
      const half = Math.max(row[3], row[7]) * 0.708;
      for (let i = 0; i < 3; i++) {
        const up = i === 1 ? row[11] : 0;
        box[i] = Math.min(box[i], Math.min(row[i], row[i + 4]) + up - half);
        box[i + 3] = Math.max(box[i + 3], Math.max(row[i], row[i + 4]) + up + half);
      }
    });
    return { form, numbers, fars, footprints };
  });
  return { batches: batches.filter(({ fars }) => fars.length), box };
}

/** What of them has to be copied to nobody when it is handed over. */
export const buffersOf = ({ batches }: Parts): ArrayBuffer[] => batches.flatMap(({ numbers, fars }) => [numbers.buffer, fars.buffer]);

/** How many of them are drawn from so far off: `fars` falls from the first to the last. */
export function many(fars: Float32Array, away: number): number {
  let [low, high] = [0, fars.length];
  while (low < high) {
    const middle = low + high >> 1;
    if (fars[middle] > away) low = middle + 1;
    else high = middle;
  }
  return low;
}

/** So many solids of a building its light goes by at most. */
export const BULK = 512;
/** The solids that a building's light goes by: all of them, or the largest and those that shine if there are more than `most`. */
export function bulkOf(shapes: Shape[], most: number): Shape[] {
  if (shapes.length <= most) return shapes;
  const size = new Map(shapes.map((shape) => {
    const { kind, finish, values: v } = shape, long = kind === 1 || kind === 2 ? Math.hypot(v[3] - v[0], v[4] - v[1], v[5] - v[2]) : 0;
    const [a, b, c] = (kind === 1 ? [v[6], v[7], long] : kind === 2 ? [2 * Math.max(v[6], v[7]), 2 * Math.max(v[6], v[7]), long] : kind === 4 ? [v[1] - v[0], ...[2, 3].map((i) => spanOf(v, i))] : v.slice(3, 6)).sort((a, b) => a - b);
    // What shines counts more than what only throws a shadow.
    return [shape, (b * c + a * c) * (finish >= LIGHT ? 6 : 1)] as const;
  }));
  const kept = new Set([...shapes].sort((a, b) => size.get(b)! - size.get(a)!).slice(0, most));
  return shapes.filter((shape) => kept.has(shape));
}
function spanOf(v: readonly number[], from: number): number {
  let [low, high] = [Infinity, -Infinity];
  for (let i = from; i < v.length; i += 2) { low = Math.min(low, v[i]); high = Math.max(high, v[i]); }
  return high - low;
}

/**
 * How far along a ray a part is first met, or nothing. `from` is a place as high over the plain as it is drawn, and `way` one metre long. What goes around a footprint is met as the corners it has.
 */
export function hit(form: number, n: ArrayLike<number>, at: number, footprint: ArrayLike<number> | undefined, from: readonly number[], way: readonly number[]): number | undefined {
  const stands = n[at + 11], a = [n[at], n[at + 1] + stands, n[at + 2]], span = [n[at + 4] - a[0], n[at + 5] + stands - a[1], n[at + 6] - a[2]], long = Math.hypot(...span) || 1e-6;
  const y = span.map((s) => s / long), flat = Math.hypot(y[0], y[2]), x = flat < 1e-4 ? [1, 0, 0] : [y[2] / flat, 0, -y[0] / flat], z = [x[1] * y[2] - x[2] * y[1], x[2] * y[0] - x[0] * y[2], x[0] * y[1] - x[1] * y[0]];
  const off = from.map((f, i) => f - a[i]), dot = (p: readonly number[], q: readonly number[]) => p[0] * q[0] + p[1] * q[1] + p[2] * q[2];
  const [wide, deep] = [n[at + 3], n[at + 7]];
  // Its own frame: the middle of its lower end is the origin, and y goes along it.
  const o = [dot(off, x), dot(off, y), dot(off, z)], d = [dot(way, x), dot(way, y), dot(way, z)];
  if (form === BALL || form === GLOBE) {
    const r = [wide / 2, long / 2, deep / 2], p = [o[0] / r[0], (o[1] - long / 2) / r[1], o[2] / r[2]], q = d.map((c, i) => c / r[i]);
    const [A, B, C] = [dot(q, q), dot(p, q), dot(p, p) - 1], root = B * B - A * C;
    if (root < 0) return;
    const [near, far] = [(-B - Math.sqrt(root)) / A, (-B + Math.sqrt(root)) / A];
    return far < 0 ? undefined : Math.max(near, 0);
  }
  let [enter, leave] = [0, Infinity];
  /** Goes on with what is on the inner side of a plane: where `c + t * s` is not above 0. */
  const cut = (c: number, s: number) => { if (Math.abs(s) < 1e-9) { if (c > 0) leave = -1; } else if (s < 0) enter = Math.max(enter, -c / s); else leave = Math.min(leave, -c / s); };
  cut(-o[1], -d[1]);
  cut(o[1] - long, d[1]);
  if (form === BAR) {
    for (const [i, half] of [[0, wide / 2], [2, deep / 2]] as const) { cut(o[i] - half, d[i]); cut(-o[i] - half, -d[i]); }
  } else {
    const [base, top] = [n[at + 13], n[at + 14]], corners = FORMS[form].corners;
    for (let i = 0; i < corners && footprint; i++) {
      const next = (i + 1) % corners, [ax, az, bx, bz] = [footprint[i * 4] * wide, footprint[i * 4 + 1] * deep, footprint[next * 4] * wide, footprint[next * 4 + 1] * deep];
      const side = Math.hypot(bx - ax, bz - az);
      if (side < 1e-6) continue;
      // The side faces this way, and leans in where the part grows narrower.
      const [nx, nz] = [-(bz - az) / side, (bx - ax) / side], reach = ax * nx + az * nz, lean = (reach * (base - top)) / long;
      cut(o[0] * nx + o[2] * nz + o[1] * lean - reach * base, d[0] * nx + d[2] * nz + d[1] * lean);
    }
  }
  return enter <= leave ? enter : undefined;
}
