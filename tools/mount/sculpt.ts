// A SCULPT: a thing in as much detail as it takes to look real, made in code. It is a reference for whoever writes a recipe (MountRecipe): it is looked at,
// measured (./measure) and told in the shapes of a recipe (./reduce), and is never sent and never drawn in the world.
//
// It is a file that exports one function, which is handed what is in here (`tools`) and calls `part` for each thing there is:
//
//   export default ({ part, loft, plate, mirror }) => {
//     part('tank', '#c81d2f', 'paint', loft([[0,880,-500,200,140], [0,900,-300,360,250], [0,820,40,220,90]]));
//   };
//
// Its shapes are those of a recipe, with the same entries and in the same axes and millimetres, but as fine as can be and with more to them: walls, holes,
// a section for each entry. All of them give a `Form`, which can be moved, mirrored, repeated and carved.
import { ShapeUtils, Vector2 } from 'three';

export type Place = readonly [x: number, y: number, z: number];
export type Pair = readonly [number, number];
/** Triangles, whose corners have a place and the way they face. Where there is an edge two corners are at one place. */
export interface Form { at: number[]; normal: number[]; index: number[] }
type Forms = Form | readonly Forms[];
type Section = 'round' | 'soft' | 'square' | readonly Pair[];
/** A colour, or one for each place on it that faces a way. */
type Tint = string | ((at: Place, facing: Place) => string);

export const FINISHES = ['paint', 'satin', 'metal', 'chrome', 'rubber', 'leather', 'carbon', 'glass', 'glow'];
/** More than this is more than anybody can look at in a moment. */
const MOST = 3e6;

/** One part, or all that has its name: its triangles, and what each corner of them is made of. */
export interface Part { name: string; finish: string; form: Form; /** 0xRRGGBB for each corner. */ dye: number[] }
export interface Sculpt { parts: Part[]; triangles: number }

const plus = (a: Place, b: Place, by = 1): Place => [a[0] + b[0] * by, a[1] + b[1] * by, a[2] + b[2] * by];
const minus = (a: Place, b: Place): Place => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: Place, b: Place) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Place, b: Place): Place => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const long = ([x, y, z]: Place) => Math.sqrt(x * x + y * y + z * z);
const unit = (a: Place): Place => { const by = 1 / (long(a) || 1); return [a[0] * by, a[1] * by, a[2] * by]; };
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const placeOf = (of: readonly number[], i: number): Place => [of[i * 3], of[i * 3 + 1], of[i * 3 + 2]];

function numbers(value: unknown, wide: readonly number[], what: string): void {
  if (!Array.isArray(value) || !wide.includes(value.length) || value.some((n) => !Number.isFinite(n))) throw new Error(`${what} is ${wide.join(' or ')} numbers, and not ${JSON.stringify(value)}.`);
}
function rows(value: unknown, wide: readonly number[], least: number, what: string): void {
  if (!Array.isArray(value) || value.length < least) throw new Error(`${what} is a list of ${least} or more entries, and not ${JSON.stringify(value)?.slice(0, 60)}.`);
  value.forEach((row, i) => numbers(row, wide, `Entry ${i + 1} of ${what}`));
}
function known(options: object, keys: readonly string[], what: string): void {
  for (const key of Object.keys(options)) if (!keys.includes(key)) throw new Error(`${what} has no option ${key}. Use ${keys.join(', ')}.`);
}
const flat = (forms: readonly Forms[]): Form[] => forms.flatMap((one) => {
  if (Array.isArray(one)) return flat(one);
  if (!one || !(one as Form).index) throw new Error('A form is what a shape gives, or a list of them.');
  return [one as Form];
});
/** Several forms as one. */
function join(...forms: Forms[]): Form {
  const out: Form = { at: [], normal: [], index: [] };
  for (const { at, normal, index } of flat(forms)) {
    const from = out.at.length / 3;
    // One by one, for there may be more of them than a call can take.
    for (const n of at) out.at.push(n);
    for (const n of normal) out.normal.push(n);
    for (const i of index) out.index.push(i + from);
  }
  if (out.index.length > MOST * 3) throw new Error(`${Math.round(out.index.length / 3e6)} million triangles are too many to look at. Use at most ${MOST / 1e6} million.`);
  return out;
}

/** Faces that meet at less than this go over into each other. */
const SOFT = Math.cos((38 * Math.PI) / 180);
/** Faces with the light worked out from how they lie. What is closed is turned to face out. */
function faced(at: readonly number[], index: number[], closed = true): Form {
  const faces: Place[] = [], areas: number[] = [], keys = new Map<string, number>(), spot: number[] = [];
  for (let i = 0; i < at.length; i += 3) {
    const key = `${Math.round(at[i] * 50)},${Math.round(at[i + 1] * 50)},${Math.round(at[i + 2] * 50)}`;
    if (!keys.has(key)) keys.set(key, keys.size);
    spot.push(keys.get(key)!);
  }
  const some: number[] = [];
  let room = 0;
  for (let t = 0; t < index.length; t += 3) {
    const [i, j, k] = [index[t], index[t + 1], index[t + 2]];
    if (spot[i] === spot[j] || spot[j] === spot[k] || spot[i] === spot[k]) continue;
    const [a, b, c] = [placeOf(at, i), placeOf(at, j), placeOf(at, k)], way = cross(minus(b, a), minus(c, a)), area = long(way);
    if (area < 1e-6) continue;
    some.push(i, j, k);
    faces.push([way[0] / area, way[1] / area, way[2] / area]);
    areas.push(area);
    room += dot(a, cross(b, c));
  }
  const turn = closed && room < 0;
  if (turn) for (let t = 0; t < some.length; t += 3) { [some[t + 1], some[t + 2]] = [some[t + 2], some[t + 1]]; faces[t / 3] = minus([0, 0, 0], faces[t / 3]); }
  const around: number[][] = Array.from({ length: keys.size }, () => []);
  some.forEach((i, t) => around[spot[i]].push(Math.floor(t / 3)));
  const out: Form = { at: [], normal: [], index: [] }, made: [normal: Place, index: number][][] = Array.from({ length: keys.size }, () => []);
  some.forEach((i, t) => {
    const own = faces[Math.floor(t / 3)];
    let sum: Place = [0, 0, 0];
    for (const face of around[spot[i]]) if (dot(faces[face], own) > SOFT) sum = plus(sum, faces[face], areas[face]);
    const normal = unit(sum), there = made[spot[i]].find(([was]) => dot(was, normal) > 0.9999);
    if (there) return void out.index.push(there[1]);
    const next = out.at.length / 3;
    out.at.push(at[i * 3], at[i * 3 + 1], at[i * 3 + 2]);
    out.normal.push(...normal);
    out.index.push(next);
    made[spot[i]].push([normal, next]);
  });
  return out;
}

/** Rows of places, each a ring if it goes `around`, and flat lids at both ends if there are to be some. */
function grid(skin: readonly (readonly Place[])[], around: boolean, lids: boolean, closed = true): Form {
  const at: number[] = [], index: number[] = [], wide = skin[0].length, across = around ? wide : wide - 1;
  for (const row of skin) for (const place of row) at.push(...place);
  for (let i = 0; i + 1 < skin.length; i++) for (let j = 0; j < across; j++) {
    const [a, b, c, d] = [i * wide + j, i * wide + ((j + 1) % wide), (i + 1) * wide + ((j + 1) % wide), (i + 1) * wide + j];
    if (long(minus(placeOf(at, a), placeOf(at, c))) <= long(minus(placeOf(at, b), placeOf(at, d)))) index.push(a, b, c, a, c, d);
    else index.push(a, b, d, b, c, d);
  }
  if (lids) for (const [i, turn] of [[0, true], [skin.length - 1, false]] as const) {
    const row = skin[i], [side, up] = planeOf(row);
    for (const [a, b, c] of ShapeUtils.triangulateShape(row.map((place) => new Vector2(dot(place, side), dot(place, up))), [])) index.push(...(sign(row, side, up) > 0 === turn ? [a, c, b] : [a, b, c]).map((k) => i * wide + k));
  }
  return faced(at, index, closed);
}
/** Two ways in the plane that a ring lies in. */
function planeOf(row: readonly Place[]): [Place, Place] {
  let normal: Place = [0, 0, 0];
  row.forEach((place, i) => { normal = plus(normal, cross(place, row[(i + 1) % row.length])); });
  const out = unit(normal), side = unit(cross(Math.abs(out[1]) > 0.9 ? [0, 0, 1] : [0, 1, 0], out));
  return [side, cross(out, side)];
}
const sign = (row: readonly Place[], side: Place, up: Place): number => row.reduce((sum, place, i) => { const next = row[(i + 1) % row.length]; return sum + dot(place, side) * dot(next, up) - dot(next, side) * dot(place, up); }, 0);

/** A curve through places, `fine` steps from each to the next, with a corner only at those that `sharp` names. */
function curve(corners: readonly Pair[], fine: number, sharp: (i: number) => boolean, ring: boolean): Pair[] {
  const count = corners.length, at = (i: number) => corners[((i % count) + count) % count], far = (a: Pair, b: Pair) => (Math.hypot(b[0] - a[0], b[1] - a[1]) || 1e-6) ** 0.5, out: Pair[] = [];
  const tangent = (i: number, wide: number, ahead: boolean): Pair => {
    const [before, here, after] = [at(i - 1), at(i), at(i + 1)], first = !ring && i === 0, last = !ring && i === count - 1;
    if (first || last || sharp(((i % count) + count) % count)) { const [p, q] = (ahead && !last) || first ? [here, after] : [before, here]; return [q[0] - p[0], q[1] - p[1]]; }
    const [a, b] = [far(before, here), far(here, after)];
    return [0, 1].map((k) => ((((here[k] - before[k]) / a) * b + ((after[k] - here[k]) / b) * a) / (a + b)) * wide) as unknown as Pair;
  };
  for (let i = 0; i < (ring ? count : count - 1); i++) {
    const [p, q] = [at(i), at(i + 1)], wide = far(p, q), [m, n] = [tangent(i, wide, true), tangent(i + 1, wide, false)];
    for (let s = 0; s < fine; s++) {
      const t = s / fine, t2 = t * t, t3 = t2 * t;
      out.push([0, 1].map((k) => p[k] * (2 * t3 - 3 * t2 + 1) + m[k] * (t3 - 2 * t2 + t) + q[k] * (3 * t2 - 2 * t3) + n[k] * (t3 - t2)) as unknown as Pair);
    }
  }
  if (!ring) out.push(corners[count - 1]);
  return out;
}
/** Which corners of an outline turn by more than 40 degrees. */
const corners = (outline: readonly Pair[], wide = 1, high = 1): boolean[] => outline.map((b, i) => {
  const [a, c] = [outline[(i - 1 + outline.length) % outline.length], outline[(i + 1) % outline.length]], [p, q, r, s] = [(b[0] - a[0]) * wide, (b[1] - a[1]) * high, (c[0] - b[0]) * wide, (c[1] - b[1]) * high];
  return p * r + q * s < Math.cos((40 * Math.PI) / 180) * Math.hypot(p, q) * Math.hypot(r, s);
});

const SQUARE: Pair[] = [[100, 100], [100, -100], [-100, -100], [-100, 100]];
/** A section's outline as `sides` or so places, from -1 to 1. */
function ringOf(section: Section, wide: number, high: number, sides: number, open: boolean): Pair[] {
  if (section === 'round' || section === 'soft') return Array.from({ length: sides }, (_, i): Pair => {
    const angle = (i / sides) * Math.PI * 2, by = section === 'soft' ? 0.5 : 1, [x, y] = [Math.sin(angle), Math.cos(angle)];
    return [Math.sign(x) * Math.abs(x) ** by, Math.sign(y) * Math.abs(y) ** by];
  });
  const own = section === 'square' ? SQUARE : section;
  if (!Array.isArray(own)) throw new Error(`A section is round, soft, square, or a list of places, and not ${JSON.stringify(section)}.`);
  rows(own, [2], open ? 2 : 3, 'a section');
  // One that is all on the right of its middle is the right half, from the top down.
  const half = own.every(([x]) => x >= 0), left = own.filter(([x]) => x > 0).map(([x, y]): Pair => [-x, y]).reverse(), full = half ? (open ? [...left, ...own] : [...own, ...left]) : own, sharp = corners(full, wide, high);
  return curve(full, Math.max(1, Math.round(sides / full.length)), (i) => sharp[i], !open).map(([x, y]): Pair => [x / 100, y / 100]);
}

interface Along { section?: Section; straight?: boolean; cap?: 'flat' | 'round'; open?: boolean; thick?: number; sides?: number; fine?: number }
const ALONG = ['section', 'straight', 'cap', 'open', 'thick', 'sides', 'fine'];
/** What goes along through its entries, each a place, how wide and how high it is there, and if need be a section of its own. */
function swept(kind: 'loft' | 'tube', entries: readonly unknown[][], options: Along): Form {
  known(options, ALONG, `A ${kind}`);
  if (!Array.isArray(entries) || entries.length < 2) throw new Error(`A ${kind} is a list of 2 or more entries [x,y,z, width,height].`);
  const { straight = false, cap = 'flat', open = false, thick = 4, sides = 48, fine = 10 } = options, plain = options.section ?? (kind === 'loft' ? 'soft' : 'round');
  const own = entries.map((entry) => (typeof entry[entry.length - 1] === 'number' ? plain : (entry[entry.length - 1] as Section))), knots = entries.map((entry, i) => {
    const row = entry.filter((n: unknown) => typeof n === 'number') as number[];
    numbers(row, [4, 5], `Entry ${i + 1} of a ${kind}`);
    return [row[0], row[1], row[2], row[3], row[4] ?? row[3]];
  });
  const count = knots.length, place = (row: readonly number[]): Place => [row[0], row[1], row[2]], marks = [0];
  for (let i = 1; i < count; i++) marks.push(marks[i - 1] + Math.max(0.5, long(minus(place(knots[i]), place(knots[i - 1])))));
  const sheet = open && Array.isArray(plain), rings = own.map((section, i) => ringOf(section, knots[i][3], knots[i][4], sides, sheet)), most = Math.max(...rings.map((ring) => ring.length));
  // Sections of as many places go over into each other place by place, and all others by how far around it is.
  const even = rings.map((ring) => (ring.length === most ? ring : Array.from({ length: most }, (_, i): Pair => { const at = (i / most) * ring.length, k = Math.floor(at), [p, q] = [ring[k], ring[(k + 1) % ring.length]]; return [lerp(p[0], q[0], at - k), lerp(p[1], q[1], at - k)]; })));
  const bends = !straight && count > 2, slope = (i: number, k: number): number => {
    const [a, b] = [Math.max(0, i - 1), Math.min(count - 1, i + 1)];
    if (k > 2 && a < i && b > i && (knots[i][k] - knots[a][k]) * (knots[b][k] - knots[i][k]) <= 0) return 0;
    return (knots[b][k] - knots[a][k]) / (marks[b] - marks[a]);
  };
  const spots: { row: number[]; i: number; t: number; end?: number }[] = [];
  for (let i = 0; i + 1 < count; i++) for (let s = 0; s < (bends ? fine : 1); s++) {
    const t = bends ? s / fine : 0, wide = marks[i + 1] - marks[i], t2 = t * t, t3 = t2 * t;
    const row = knots[i].map((from, k) => (bends ? from * (2 * t3 - 3 * t2 + 1) + slope(i, k) * wide * (t3 - 2 * t2 + t) + knots[i + 1][k] * (3 * t2 - 2 * t3) + slope(i + 1, k) * wide * (t3 - t2) : from));
    spots.push({ row: row.map((n, k) => (k > 2 ? Math.max(0, n) : n)), i, t });
  }
  spots.push({ row: knots[count - 1], i: count - 2, t: 1 });
  const total = minus(place(knots[count - 1]), place(knots[0])), axis = [2, 1, 0].reduce((best, k) => (Math.abs(total[k]) > Math.abs(total[best]) ? k : best), 2);
  let ways = spots.map((_, i) => unit(minus(place(spots[Math.min(spots.length - 1, i + 1)].row), place(spots[Math.max(0, i - 1)].row)))), frames: [Place, Place][] = [];
  if (kind === 'loft') {
    knots.forEach((knot, i) => { if (i && (knot[axis] - knots[i - 1][axis]) * Math.sign(total[axis]) < 0.5) throw new Error(`A loft goes on along ${'xyz'[axis]} from each entry to the next, and entry ${i + 1} does not. For one that bends use a tube.`); });
    frames = spots.map(() => [axis === 0 ? [0, 0, 1] : [1, 0, 0], axis === 1 ? [0, 0, -1] : [0, 1, 0]]);
    ways = ways.map(() => [0, 1, 2].map((k) => (k === axis ? Math.sign(total[k]) : 0)) as unknown as Place);
  } else {
    let up: Place = Math.abs(ways[0][1]) > 0.9 ? [0, 0, -1] : [0, 1, 0];
    const first = cross(ways[0], up), turn = first[0] < -1e-3 || (Math.abs(first[0]) <= 1e-3 && first[2] < 0) ? -1 : 1;
    for (const way of ways) {
      const side = unit(cross(way, up));
      if (long(side) > 0.5) up = unit(cross(side, way));
      frames.push([[side[0] * turn, side[1] * turn, side[2] * turn], up]);
    }
  }
  const row = (k: number, less = 1, out = 0): Place[] => {
    const { row: [x, y, z, w, h], i, t } = spots[k], [side, up] = frames[k], [p, q] = [even[i], even[i + 1]], from = plus([x, y, z], ways[k], out);
    return p.map(([a, b], j) => plus(plus(from, side, lerp(a, q[j][0], t) * w * 0.5 * less), up, lerp(b, q[j][1], t) * h * 0.5 * less));
  };
  const skin = spots.map((_, k) => row(k)), last = spots.length - 1;
  if (open) return walled(skin, !sheet, thick);
  if (cap === 'round') {
    const ends = [spots[0].row, spots[last].row].map((r) => Math.min(r[3], r[4]) / 2), steps = [1, 2, 3, 4, 5, 6].map((s) => (s / 6) * (Math.PI / 2));
    for (const a of steps) { skin.unshift(row(0, Math.cos(a) + 1e-4, -Math.sin(a) * ends[0])); skin.push(row(last, Math.cos(a) + 1e-4, Math.sin(a) * ends[1])); }
  }
  return grid(skin, true, true);
}
/** A skin with a thickness: a pipe that is open at its ends, or a sheet. */
function walled(skin: readonly Place[][], around: boolean, thick: number): Form {
  const tall = skin.length, wide = skin[0].length, inner = skin.map((row, i) => row.map((place, j): Place => {
    const [a, b] = [skin[Math.max(0, i - 1)][j], skin[Math.min(tall - 1, i + 1)][j]], [c, d] = around ? [row[(j - 1 + wide) % wide], row[(j + 1) % wide]] : [row[Math.max(0, j - 1)], row[Math.min(wide - 1, j + 1)]];
    return plus(place, unit(cross(minus(b, a), minus(d, c))), thick);
  }));
  // Its wall goes in, which is towards the middle of each ring.
  const middle = (row: readonly Place[]) => row.reduce<Place>((sum, at) => plus(sum, at, 1 / row.length), [0, 0, 0]);
  const far = (rows_: readonly Place[][]) => rows_.reduce((sum, row) => { const center = middle(row); return sum + row.reduce((all, at) => all + long(minus(at, center)), 0); }, 0);
  if (far(inner) > far(skin)) inner.forEach((row, i) => row.forEach((place, j) => { row[j] = plus(skin[i][j], minus(place, skin[i][j]), -1); }));
  if (around) return grid([...skin, ...inner.reverse(), skin[0]], true, false);
  // A sheet is a flat ring around, from one end to the other.
  return grid(skin.map((row, i) => [...row, ...[...inner[i]].reverse()]), true, true);
}

/** A profile that is turned about an axis: each entry is how far out it is, and how far along. */
function turned(profile: readonly Pair[], options: { at?: Place; axis?: Place; sides?: number; smooth?: boolean } = {}): Form {
  known(options, ['at', 'axis', 'sides', 'smooth'], 'What is turned');
  rows(profile, [2], 2, 'a turned profile');
  const { at: from = [0, 0, 0], axis = [0, 1, 0], sides = 72, smooth = false } = options, sharp = corners(profile), path = smooth ? curve(profile, 8, (i) => sharp[i], false) : [...profile], [first, last] = [path[0], path[path.length - 1]];
  numbers(from, [3], 'The at of what is turned');
  numbers(axis, [3], 'The axis of what is turned');
  // It is closed: at its axis, or by coming back to where it began.
  if (Math.hypot(first[0] - last[0], first[1] - last[1]) > 0.01) {
    if (first[0] > 0) path.unshift([0, first[1]]);
    if (last[0] > 0) path.push([0, last[1]]);
  }
  const ahead = unit(axis), side = unit(cross(Math.abs(ahead[1]) > 0.8 ? [0, 0, -1] : [0, 1, 0], ahead)), up = cross(ahead, side);
  return grid(path.map(([out, along]) => Array.from({ length: sides }, (_, i): Place => { const angle = (i / sides) * Math.PI * 2; return plus(plus(plus(from, side, Math.sin(angle) * out), up, Math.cos(angle) * out), ahead, along); })), true, false);
}

const SEEN = { side: [2, 1, 0], top: [0, 2, 1], front: [0, 1, 2] } as const;
/** An outline with a thickness, its edges rounded over by `bevel`, with holes through it. */
function plate(outline: readonly Pair[], options: { from?: keyof typeof SEEN; between: Pair; bevel?: number; holes?: readonly (readonly Pair[])[] }): Form {
  known(options, ['from', 'between', 'bevel', 'holes'], 'A plate');
  rows(outline, [2], 3, 'the outline of a plate');
  const { from = 'side', between, bevel = 2, holes = [] } = options;
  if (!(from in SEEN)) throw new Error(`A plate is from side, top or front, and not ${from}.`);
  numbers(between, [2], 'The between of a plate');
  holes.forEach((hole, i) => rows(hole, [2], 3, `hole ${i + 1} of a plate`));
  const [a, b, c] = SEEN[from], [low, high] = [Math.min(...between), Math.max(...between)], cut = Math.min(bevel, (high - low) * 0.45), at: number[] = [], index: number[] = [];
  const area = (of: readonly Pair[]) => of.reduce((sum, [x, y], i) => { const [u, v] = of[(i + 1) % of.length]; return sum + x * v - y * u; }, 0), wise = (of: readonly Pair[], way: number) => (area(of) * way > 0 ? [...of] : [...of].reverse());
  const rings = [wise(outline, 1), ...holes.map((hole) => wise(hole, -1))];
  const add = ([x, y]: Pair, deep: number): number => { const out = [0, 0, 0]; [out[a], out[b], out[c]] = [x, y, deep]; at.push(...out); return at.length / 3 - 1; };
  const less = (ring: readonly Pair[], by: number): Pair[] => ring.map(([x, y], i) => {
    const [p, q] = [ring[(i - 1 + ring.length) % ring.length], ring[(i + 1) % ring.length]], [d, e] = [[x - p[0], y - p[1]], [q[0] - x, q[1] - y]].map(([s, t]) => { const l = Math.hypot(s, t) || 1; return [-t / l, s / l]; }), k = by / Math.max(0.4, 1 + d[0] * e[0] + d[1] * e[1]);
    return [x + (d[0] + e[0]) * k, y + (d[1] + e[1]) * k];
  });
  const steps = cut > 0.05 ? [0, 1, 2, 3].map((s) => (s / 3) * (Math.PI / 2)) : [0], levels = [...steps.map((s): Pair => [low + cut * (1 - Math.sin(s)), cut * (1 - Math.cos(s))]).reverse(), ...steps.map((s): Pair => [high - cut * (1 - Math.sin(s)), cut * (1 - Math.cos(s))])];
  for (const ring of rings) {
    const all = levels.map(([deep, by]) => less(ring, by).map((place) => add(place, deep)));
    for (let i = 0; i + 1 < all.length; i++) for (let j = 0; j < ring.length; j++) { const k = (j + 1) % ring.length; index.push(all[i][j], all[i][k], all[i + 1][k], all[i][j], all[i + 1][k], all[i + 1][j]); }
  }
  // Told from the outline itself: a bevel that is wider than a corner is round has its rings cross each other there.
  const [contour, ...inner] = rings.map((ring) => ring.map(([x, y]) => new Vector2(x, y))), lid = ShapeUtils.triangulateShape(contour, inner);
  for (const [[deep, by], turn] of [[levels[0], true], [levels[levels.length - 1], false]] as const) {
    const spots = rings.flatMap((ring) => less(ring, by).map((place) => add(place, deep)));
    for (const [i, j, k] of lid) index.push(...(turn ? [spots[i], spots[k], spots[j]] : [spots[i], spots[j], spots[k]]));
  }
  return faced(at, index);
}

/** A box by its middle, all its edges rounded by `round`. */
function box(six: readonly number[], round = 3): Form {
  numbers(six, [6], 'A box');
  const middle = placeOf(six, 0), half = placeOf(six, 1).map((n) => n / 2), by = Math.min(round, ...half) * 0.999, at: number[] = [], index: number[] = [];
  const marks = half.map((h) => (by > 0.05 ? [-1, 1].flatMap((s) => [0, 1, 2, 3].map((k) => { const a = ((s < 0 ? k : 3 - k) / 3) * (Math.PI / 4); return s * (h - by + by * Math.tan(Math.PI / 4 - a)); })) : [-h, h]).sort((p, q) => p - q));
  for (const c of [0, 1, 2]) for (const s of [-1, 1]) {
    const [a, b] = [(c + 1) % 3, (c + 2) % 3], first = at.length / 3, tall = marks[a].length, wide = marks[b].length;
    for (const u of marks[a]) for (const v of marks[b]) {
      const out = [0, 0, 0];
      [out[a], out[b], out[c]] = [u, v, s * half[c]];
      const inner = out.map((n, k) => Math.min(half[k] - by, Math.max(by - half[k], n))) as unknown as Place, way = unit(minus(out as unknown as Place, inner));
      at.push(...plus(middle, by > 0.05 ? plus(inner, way, by) : (out as unknown as Place)));
    }
    for (let i = 0; i + 1 < tall; i++) for (let j = 0; j + 1 < wide; j++) { const p = first + i * wide + j, q = [p, p + wide, p + wide + 1, p + 1]; if (s < 0) q.reverse(); index.push(q[0], q[1], q[2], q[0], q[2], q[3]); }
  }
  return faced(at, index);
}
function ball(six: readonly number[], sides = 48): Form {
  numbers(six, [6], 'A ball');
  const [x, y, z, w, h, d] = six, tall = Math.ceil(sides / 2);
  return grid(Array.from({ length: tall + 1 }, (_, i) => Array.from({ length: sides }, (_, j): Place => { const [a, b] = [(i / tall) * Math.PI, (j / sides) * Math.PI * 2]; return [x + (Math.sin(a) * Math.sin(b) * w) / 2, y + (Math.cos(a) * h) / 2, z - (Math.sin(a) * Math.cos(b) * d) / 2]; })), true, false);
}

/** Each corner somewhere else. `turn` is for the ways they face, and `over` says that it is the other way around then. */
const changed = ({ at, normal, index }: Form, to: (place: Place) => Place, turn: (way: Place) => Place = (way) => way, over = false): Form => {
  const out: Form = { at: [], normal: [], index: [...index] };
  for (let i = 0; i < at.length / 3; i++) { out.at.push(...to(placeOf(at, i))); out.normal.push(...turn(placeOf(normal, i))); }
  if (over) for (let t = 0; t < index.length; t += 3) [out.index[t + 1], out.index[t + 2]] = [out.index[t + 2], out.index[t + 1]];
  return out;
};
const move = (form: Forms, by: Place): Form => { numbers(by, [3], 'How far something is moved'); return changed(join(form), (at) => plus(at, by)); };
/** It and its twin on the other side. */
const mirror = (...forms: Forms[]): Form => { const one = join(...forms), over = ([x, y, z]: Place): Place => [-x, y, z]; return join(one, changed(one, over, over, true)); };
function turn(form: Forms, degrees: number, { at = [0, 0, 0], axis = [0, 1, 0] }: { at?: Place; axis?: Place } = {}): Form {
  const [x, y, z] = unit(axis), [s, c] = [Math.sin((degrees * Math.PI) / 180), Math.cos((degrees * Math.PI) / 180)];
  const by = (v: Place): Place => { const along = dot(v, [x, y, z]) * (1 - c), side = cross([x, y, z], v); return [v[0] * c + side[0] * s + x * along, v[1] * c + side[1] * s + y * along, v[2] * c + side[2] * s + z * along]; };
  return changed(join(form), (place) => plus(at, by(minus(place, at))), by);
}
/** It so many times, each `by` further on. */
const row = (form: Forms, times: number, by: Place): Form => join(Array.from({ length: times }, (_, i) => move(form, [by[0] * i, by[1] * i, by[2] * i])));
/** It so many times, all the way around an axis. */
const ring = (form: Forms, times: number, about: { at?: Place; axis?: Place } = {}): Form => join(Array.from({ length: times }, (_, i) => turn(form, (i * 360) / times, about)));

/** Two triangles that lie flat beside each other have the shorter one of the two lines between them that there can be. */
function evened(at: readonly number[], index: number[]): void {
  const sides = new Map<number, number>(), done = new Uint8Array(index.length / 3), far = (i: number, j: number) => (at[i * 3] - at[j * 3]) ** 2 + (at[i * 3 + 1] - at[j * 3 + 1]) ** 2 + (at[i * 3 + 2] - at[j * 3 + 2]) ** 2;
  const facing = (i: number, j: number, k: number): Place => { const p = i * 3, q = j * 3, r = k * 3, [a, b, c, d, e, f] = [at[q] - at[p], at[q + 1] - at[p + 1], at[q + 2] - at[p + 2], at[r] - at[p], at[r + 1] - at[p + 1], at[r + 2] - at[p + 2]]; return [b * f - c * e, c * d - a * f, a * e - b * d]; };
  const alike = (a: Place, b: Place, least: number) => dot(a, b) > least * Math.sqrt(dot(a, a) * dot(b, b));
  for (let i = 0; i < index.length; i++) {
    const t = (i / 3) | 0, k = i % 3, a = index[i], b = index[t * 3 + ((k + 1) % 3)], side = Math.min(a, b) * 2 ** 26 + Math.max(a, b), other = sides.get(side);
    if (other === undefined) { sides.set(side, i); continue; }
    const s = (other / 3) | 0;
    if (done[t] || done[s] || index[other] !== b) continue;
    const c = index[t * 3 + ((k + 2) % 3)], d = index[s * 3 + (((other % 3) + 2) % 3)];
    if (far(c, d) > far(a, b) * 0.95) continue;
    const mine = facing(a, b, c), [one, two] = [facing(a, d, c), facing(d, b, c)];
    if (!alike(mine, facing(b, a, d), 0.9995) || !alike(mine, one, 0.9) || !alike(mine, two, 0.9)) continue;
    [index[t * 3], index[t * 3 + 1], index[t * 3 + 2]] = [a, d, c];
    [index[s * 3], index[s * 3 + 1], index[s * 3 + 2]] = [d, b, c];
    done[t] = done[s] = 1;
  }
}
/** Red, green and blue of a colour, from 0 to 255, and how much one of them may be off where a triangle blends from corner to corner. It is their light that blends, which goes about with their square. */
const channels = (color: string): Place => { const n = parseInt(color.slice(1), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; }, BLEND = 5;
/**
 * With no edge longer than `size`: over and over the longest side of each triangle is cut in two. With `of`, which is something that there is at each
 * place, only those are cut in which it is not the same everywhere: a seam makes many triangles along itself, and none beside it. Of a colour that changes
 * little by little a triangle is told by those at its corners, and is cut only where they do not blend into what is between them.
 */
export function split(form: Form, size: number, of?: (at: Place, facing: Place) => number | string, coloured?: string): Form {
  let { at, normal, index } = { at: [...form.at], normal: [...form.normal], index: form.index };
  const known = new Map<number, number | string>(), varies = (i: number, j: number, k: number): boolean => {
    if (!of) return true;
    const [a, b, c, p, q, r] = [placeOf(at, i), placeOf(at, j), placeOf(at, k), placeOf(normal, i), placeOf(normal, j), placeOf(normal, k)], told = (v: number, x: Place, n: Place) => { let is = known.get(v); if (is === undefined) known.set(v, (is = of(x, n))); return is; };
    const first = told(i, a, p), second = told(j, b, q), third = told(k, c, r), plain = first === second && first === third, corners = typeof first === 'string' && !plain ? [first, second, third].map((one) => channels(one as string)) : undefined;
    // So much of the second and the third corner there is at a place.
    const other = (now: number | string, v = 0, w = 0): boolean => {
      if (typeof now === 'number') return Math.abs(now - (first as number)) > 0.02;
      if (plain) return now !== first;
      return channels(now).some((is, n) => Math.abs(is - Math.sqrt(corners![0][n] ** 2 * (1 - v - w) + corners![1][n] ** 2 * v + corners![2][n] ** 2 * w)) > BLEND);
    };
    if (typeof first === 'number' && (other(second) || other(third))) return true;
    const there = (v: number, w: number) => { const u = 1 - v - w; return of([a[0] * u + b[0] * v + c[0] * w, a[1] * u + b[1] * v + c[1] * w, a[2] * u + b[2] * v + c[2] * w], unit([p[0] * u + q[0] * v + r[0] * w, p[1] * u + q[1] * v + r[1] * w, p[2] * u + q[2] * v + r[2] * w])); };
    // Between two corners that differ is where it would show first.
    if (corners) for (const [v, w] of [[0.5, 0], [0.5, 0.5], [0, 0.5]]) if (other(there(v, w), v, w)) return true;
    // Looked at in steps of `size`, in rows along its longest side.
    const rows_ = Math.ceil(Math.min(long(minus(b, a)), long(minus(c, a)), long(minus(c, b))) / size), across = Math.max(long(minus(b, a)), long(minus(c, a)), long(minus(c, b)));
    for (let y = 0; y <= rows_; y++) {
      const v = y / rows_, wide = Math.max(1, Math.ceil((across * (1 - v)) / size));
      for (let x = 0; x <= wide; x++) { const w = (x / wide) * (1 - v); if (other(there(w, v), w, v)) return true; }
    }
    return false;
  };
  // What does not vary is not looked at again.
  const calm = new Set<string>();
  const most = size * size, far = (i: number, j: number) => { const [p, q] = [i * 3, j * 3]; return (at[p] - at[q]) ** 2 + (at[p + 1] - at[q + 1]) ** 2 + (at[p + 2] - at[q + 2]) ** 2; }, key = (i: number, j: number) => Math.min(i, j) * 2 ** 26 + Math.max(i, j);
  for (let pass = 0; pass < 40; pass++) {
    const cut = new Map<number, number>(), next: number[] = [];
    for (let t = 0; t < index.length; t += 3) {
      const [a, b, c] = [index[t], index[t + 1], index[t + 2]], [x, y, z] = [far(a, b), far(b, c), far(c, a)], long = Math.max(x, y, z);
      if (long <= most) continue;
      // Turned so that the rows go along its longest side, and there are as many as its shortest is long.
      if (of) {
        const name = `${a},${b},${c}`, [i, j, k] = x === long ? (y < z ? [b, a, c] : [a, b, c]) : y === long ? (z < x ? [c, b, a] : [b, c, a]) : x < y ? [a, c, b] : [c, a, b];
        if (calm.has(name)) continue;
        if (!varies(i, j, k)) { calm.add(name); continue; }
      }
      const side = x === long ? key(a, b) : y === long ? key(b, c) : key(c, a);
      if (cut.has(side)) continue;
      const [i, j] = [Math.floor(side / 2 ** 26), side % 2 ** 26];
      cut.set(side, at.length / 3);
      at.push((at[i * 3] + at[j * 3]) / 2, (at[i * 3 + 1] + at[j * 3 + 1]) / 2, (at[i * 3 + 2] + at[j * 3 + 2]) / 2);
      normal.push(...unit([normal[i * 3] + normal[j * 3], normal[i * 3 + 1] + normal[j * 3 + 1], normal[i * 3 + 2] + normal[j * 3 + 2]]));
    }
    if (!cut.size) break;
    for (let t = 0; t < index.length; t += 3) {
      let [a, b, c] = [index[t], index[t + 1], index[t + 2]], [x, y, z] = [cut.get(key(a, b)) ?? -1, cut.get(key(b, c)) ?? -1, cut.get(key(c, a)) ?? -1];
      // Turned until the sides that are cut come first.
      while ((x < 0 && (y >= 0 || z >= 0)) || (x >= 0 && y < 0 && z >= 0)) [a, b, c, x, y, z] = [b, c, a, y, z, x];
      if (x < 0) next.push(a, b, c);
      else if (y < 0) next.push(a, x, c, x, b, c);
      else if (z < 0) { if (far(a, y) <= far(x, c)) next.push(a, x, y, x, b, y, a, y, c); else next.push(a, x, c, x, b, y, x, y, c); }
      else next.push(a, x, z, x, b, y, z, y, c, x, y, z);
    }
    if (next.length > MOST * 3) throw new Error(coloured ? `${coloured} has another colour in so many places that it takes more than ${MOST / 1e6} million triangles, for they are ${size} mm large where colours meet. Give what is large a colour that changes little by little, or in few places.`
      : `Something is carved in steps of ${size} mm, which makes more than ${MOST / 1e6} million triangles. Use larger steps, or carve less of what is large.`);
    evened(at, index = next);
  }
  return { at, normal, index };
}
/** It with its surface moved out by as many millimetres as `by` says for each place, or in below 0, in steps of `size`. */
function carve(form: Forms, by: (at: Place, facing: Place) => number, size = 4): Form {
  if (typeof by !== 'function') throw new Error('What is carved says for each place and the way it faces how far out it goes: carve(form, ([x,y,z], [nx,ny,nz]) => -4).');
  const { at, normal, index } = split(join(form), Math.max(0.5, size), by), count = at.length / 3, high = new Float64Array(count), slope = new Float64Array(at.length), room = new Float64Array(count);
  // At an edge all corners in one place go the same way, or it would come open.
  const ways = new Map<string, Place>(), key = (i: number) => `${Math.round(at[i * 3] * 50)},${Math.round(at[i * 3 + 1] * 50)},${Math.round(at[i * 3 + 2] * 50)}`, keys = Array.from({ length: count }, (_, i) => key(i));
  for (let i = 0; i < count; i++) ways.set(keys[i], plus(ways.get(keys[i]) ?? [0, 0, 0], placeOf(normal, i)));
  for (let i = 0; i < count; i++) {
    const out = by(placeOf(at, i), placeOf(normal, i));
    if (!Number.isFinite(out)) throw new Error(`What is carved goes out by ${out} at ${placeOf(at, i).map(Math.round)}.`);
    high[i] = out;
  }
  // How it rises along the surface turns the way it faces.
  for (let t = 0; t < index.length; t += 3) {
    const [i, j, k] = [index[t], index[t + 1], index[t + 2]], [a, b, c] = [placeOf(at, i), placeOf(at, j), placeOf(at, k)], n = cross(minus(b, a), minus(c, a)), area = dot(n, n);
    if (area < 1e-9) continue;
    const rise = plus(plus([0, 0, 0], cross(n, minus(c, a)), -(high[j] - high[i]) / area), cross(n, minus(b, a)), (high[k] - high[i]) / area), wide = Math.sqrt(area);
    for (const v of [i, j, k]) { for (const m of [0, 1, 2]) slope[v * 3 + m] += rise[m] * wide; room[v] += wide; }
  }
  const out: Form = { at: [], normal: [], index };
  for (let i = 0; i < count; i++) {
    out.at.push(...plus(placeOf(at, i), unit(ways.get(keys[i])!), high[i]));
    out.normal.push(...unit(plus(placeOf(normal, i), [slope[i * 3], slope[i * 3 + 1], slope[i * 3 + 2]], -1 / (room[i] || 1))));
  }
  return out;
}

/** The corners of an outline rounded over by `radius`. */
function rounded(outline: readonly Pair[], radius: number, steps = 6): Pair[] {
  rows(outline, [2], 3, 'an outline');
  return outline.flatMap((here, i) => {
    const [before, after] = [outline[(i - 1 + outline.length) % outline.length], outline[(i + 1) % outline.length]], [p, q] = [before, after].map((to): Pair => { const [x, y] = [to[0] - here[0], to[1] - here[1]], l = Math.hypot(x, y) || 1; return [x / l, y / l]; });
    const half = Math.acos(Math.min(1, Math.max(-1, p[0] * q[0] + p[1] * q[1]))) / 2, most = Math.min(Math.hypot(before[0] - here[0], before[1] - here[1]), Math.hypot(after[0] - here[0], after[1] - here[1])) * 0.499, far = Math.min(most, radius / Math.max(1e-3, Math.tan(half)));
    if (half > 1.5 || far < 0.1) return [here];
    // A curve that leaves one side and comes to the other, as nearly round as makes no difference.
    const [a, b] = [[here[0] + p[0] * far, here[1] + p[1] * far], [here[0] + q[0] * far, here[1] + q[1] * far]], bulge = Math.sin(half);
    return Array.from({ length: steps + 1 }, (_, s): Pair => { const t = s / steps, [u, v, w] = [(1 - t) ** 2, 2 * t * (1 - t) * bulge, t * t], sum = u + v + w; return [(a[0] * u + here[0] * v + b[0] * w) / sum, (a[1] * u + here[1] * v + b[1] * w) / sum]; });
  });
}
/** Places on a circle, from one angle to another: 0 is along the first number, 90 along the second. A whole one is an outline. */
const arc = ([a, b]: Pair, radius: number, from = 0, to = 360, steps = Math.max(3, Math.ceil(Math.abs(to - from) / 10))): Pair[] =>
  Array.from({ length: Math.abs(to - from) >= 360 ? steps : steps + 1 }, (_, i): Pair => { const angle = ((from + ((to - from) * i) / steps) * Math.PI) / 180; return [a + Math.cos(angle) * radius, b + Math.sin(angle) * radius]; });
/** How far a place is from a line through places. */
function toLine(line: readonly Pair[], a: number, b: number): number {
  // Asked for a hundred million times by a sculpt with many seams, so nothing is made on the way.
  let best = Infinity;
  for (let i = 1; i < line.length; i++) best = Math.min(best, apart(line[i - 1], line[i], a, b));
  return Math.sqrt(best);
}
/** How far a place is from a straight line, times itself. */
function apart(from: Pair, to: Pair, a: number, b: number): number {
  const dx = to[0] - from[0], dy = to[1] - from[1], x = a - from[0], y = b - from[1], t = Math.min(1, Math.max(0, (x * dx + y * dy) / (dx * dx + dy * dy || 1))), u = x - dx * t, v = y - dy * t;
  return u * u + v * v;
}
/** How far a place is from the edge of an outline: below 0 inside of it. */
function toEdge(outline: readonly Pair[], a: number, b: number): number {
  let inside = false, best = Infinity;
  for (let i = 0; i < outline.length; i++) {
    const p = outline[i], q = outline[i + 1 < outline.length ? i + 1 : 0];
    if (p[1] > b !== q[1] > b && a < ((q[0] - p[0]) * (b - p[1])) / (q[1] - p[1]) + p[0]) inside = !inside;
    best = Math.min(best, apart(p, q, a, b));
  }
  return Math.sqrt(best) * (inside ? -1 : 1);
}

const dyeOf = (color: unknown, what: string): number => {
  if (typeof color !== 'string' || !/^#[0-9a-f]{6}$/i.test(color)) throw new Error(`${what} has a colour like #d5273a, and not ${JSON.stringify(color)}.`);
  return parseInt(color.slice(1), 16);
};

/** What a sculpt is handed. */
export const shapes = {
  loft: (entries: readonly unknown[][], options: Along = {}) => swept('loft', entries, options), tube: (entries: readonly unknown[][], options: Along = {}) => swept('tube', entries, options),
  turned, plate, box, ball, join, mirror, move, turn, row, ring, carve, rounded, arc, toLine, toEdge,
};
export type Tools = typeof shapes & { part(name: string, color: Tint, finish: string, ...forms: Forms[]): void };

/** Runs a sculpt, and gives what it is made of: all parts of one name and finish as one. */
export function sculpted(make: (tools: Tools) => void): Sculpt {
  if (typeof make !== 'function') throw new Error('A sculpt exports one function: export default ({ part, loft }) => { ... };');
  const parts = new Map<string, Part>();
  let triangles = 0;
  const part: Tools['part'] = (name, color, finish, ...forms) => {
    if (typeof name !== 'string' || !name) throw new Error('A part has a name: part("tank", "#c81d2f", "paint", ...forms).');
    if (!FINISHES.includes(finish)) throw new Error(`Choose the finish of ${name} from ${FINISHES.join(', ')}.`);
    let form = join(...forms);
    if (!form.index.length) throw new Error(`There is nothing to ${name}.`);
    // What has more than one colour is as fine as they are.
    if (typeof color === 'function') form = split(form, 5, color, name);
    const key = `${name} ${finish}`, there = parts.get(key) ?? { name, finish, form: { at: [], normal: [], index: [] }, dye: [] }, dye = typeof color === 'function' ? undefined : dyeOf(color, name);
    for (let i = 0; i < form.at.length / 3; i++) there.dye.push(dye ?? dyeOf((color as Exclude<Tint, string>)(placeOf(form.at, i), placeOf(form.normal, i)), name));
    there.form = join(there.form, form);
    parts.set(key, there);
    triangles += form.index.length / 3;
    if (triangles > MOST) throw new Error(`Use at most ${MOST / 1e6} million triangles. So far there are ${[...parts.values()].sort((a, b) => b.form.index.length - a.form.index.length).slice(0, 4).map((one) => `${Math.round(one.form.index.length / 3000)} thousand in ${one.name}`).join(', ')}. What is carved, and what has another colour in many places, is made of the most: carve in larger steps.`);
  };
  make({ ...shapes, part });
  if (!parts.size) throw new Error('The sculpt has no part: call part(name, colour, finish, ...forms).');
  for (const { name, form } of parts.values()) if (form.at.some((n) => !Number.isFinite(n))) throw new Error(`${name} has a place that is no number.`);
  return { parts: [...parts.values()], triangles };
}
