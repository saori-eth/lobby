// The shapes that the parts of a mount are (./MountRecipe), as surfaces that a mesh can be made of in any number of triangles: a place for each
// `u`, once around from 0 to 1, and each `v`, along. Which of them become corners is chosen by ./MountBuild, for the whole mount at once, from
// `columns` and `rows`: sets that go from few to many, each with how far the shape is then missed by, in millimetres.
//
// What has a corner in the file has an edge there, and everything else is smooth however few triangles it gets. All in millimetres, from the ground
// under the rider.
import { area, type Form, type Part, type Section } from './MountRecipe';
import { cross, dot, long, minus, plus, unit, type Pair, type Place } from './MountForms';

/** Some of the columns or rows that a shape can have. */
export interface Choice { at: number[]; miss: number }
/** A flat piece of a picture: its middle, and which ways on it are to the right and up. */
export interface Plane { middle: Place; right: Place; up: Place }
/** The rows from `from` to `to` are on one piece of the picture: rolled off, or as they are seen from the axis (`flat`). */
export interface Run { from: number; to: number; flat?: Plane; reach: number }

export interface Solid {
  part: number;
  joint: number;
  /** It is there twice: once more with its x turned over. */
  mirror: boolean;
  /** It is closed around. If not, it ends at `u` 0 and 1. */
  around: boolean;
  /** Its left half is the right one turned over, at 1 - `u`. */
  even: boolean;
  /** Where it is cut open to lie flat, if it is closed around. It is in all of its `columns`. */
  seam: number;
  at(u: number, v: number, columns: number): Place;
  columns: Choice[];
  rows: Choice[];
  /** What is rolled off of it comes again so many times on the way around. */
  repeat: number;
  /** Where it has edges, across and along. */
  creases: { u: number[]; v: number[] };
  /** Which way the flat lids at its first and last row look, if it has them. */
  lids: [Place | undefined, Place | undefined];
  /** How long it is around on the average, and how far along a row is. */
  girth: number;
  along(v: number): number;
  runs: Run[];
}

/** What turns by more than this at a corner has an edge there. */
const EDGE = Math.cos((40 * Math.PI) / 180);
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
/** The highest index whose mark is not beyond `at`, and how far on to the next one that is. */
function between(marks: readonly number[], at: number): [number, number] {
  let i = 0;
  while (i < marks.length - 2 && at >= marks[i + 1]) i++;
  const wide = marks[i + 1] - marks[i];
  return [i, wide > 1e-9 ? Math.min(1, Math.max(0, (at - marks[i]) / wide)) : 0];
}

/**
 * From few places to all: the ones that must be there, and then always the one that is missed the most. `apart` is how far place `i` is from the way
 * between `a` and `b`. What is a `ring` goes on from its last to its first. Of each `pair` both come together.
 */
function nested(marks: readonly number[], must: readonly number[], apart: (i: number, a: number, b: number) => number, { ring = false, pair = (i: number) => i } = {}): Choice[] {
  const count = marks.length, has = marks.map((_, i) => must.includes(i)), out: Choice[] = [], miss = new Float64Array(count).fill(-1);
  const next = (i: number, by: number) => { do i = ring ? (i + by + count) % count : i + by; while (!has[i]); return i; };
  for (;;) {
    let worst = -1, most = 0;
    for (let i = 0; i < count; i++) {
      if (has[i]) continue;
      if (miss[i] < 0) miss[i] = apart(i, next(i, -1), next(i, 1));
      if (miss[i] > most) [worst, most] = [i, miss[i]];
    }
    out.push({ at: marks.filter((_, i) => has[i]), miss: most });
    if (worst < 0 || most < 0.05) return out;
    for (const i of new Set([worst, pair(worst)])) {
      // Those beside it are told anew.
      const [low, high] = [next(i, -1), next(i, 1)];
      has[i] = true;
      for (let k = low; k !== high; k = (k + 1) % count) miss[k] = -1;
    }
  }
}

/** What something is cut like, from -1 to 1 both ways. `wide` and `high` are its size on the average, by which it is told how round it is. */
interface Cut { ring(u: number, columns: number): Pair; columns: Choice[]; creases: number[]; around: boolean; even: boolean; seam: number; girth: number }

/** A round thing of few sides is thinner than it should be from most of them. This much makes up for it, and no more than `ROUND`. */
export const ROUND = 1.06;
const swell = (sides: number) => Math.min(ROUND, 2 / (1 + Math.cos(Math.PI / sides)));
const SIDES = [4, 6, 8, 10, 12, 16, 20, 24];
const THREE_SIDES = [1 / 6, 0.5, 5 / 6];

function rounded(wide: number, high: number, sharp = 1): Cut {
  const ring = (u: number, columns: number): Pair => {
    const [s, c] = [Math.sin(u * 2 * Math.PI), Math.cos(u * 2 * Math.PI)], by = sharp === 1 ? swell(columns) : 1;
    return [Math.sign(s) * Math.abs(s) ** sharp * by, Math.sign(c) * Math.abs(c) ** sharp * by];
  };
  const reach = Math.max(wide, high) / 2, girth = Math.PI * (1.5 * (wide + high) / 2 - Math.sqrt(wide * high) / 2) * (sharp === 1 ? 1 : 1.12);
  const even = SIDES.map((sides): Choice => ({ at: Array.from({ length: sides }, (_, i) => i / sides), miss: reach * (1 - Math.cos(Math.PI / sides)) }));
  // What is nearly a box needs its corners first.
  const columns = sharp === 1 ? [{ at: THREE_SIDES, miss: reach * 0.5 }, ...even] : [{ at: [0.125, 0.375, 0.5, 0.625, 0.875], miss: reach * 0.16 }, ...even.slice(2).map(({ at, miss }) => ({ at, miss: miss * 0.8 }))];
  return { ring, columns, creases: [], around: true, even: true, seam: 0.5, girth };
}

/** One with an outline of its own. */
function outlined(outline: readonly Pair[], wide: number, high: number, open: boolean): Cut {
  // Of one that is all on the right of its middle the left is the same.
  const half = outline.every(([x]) => x >= 0), left = outline.filter(([x]) => x > 0).map(([x, y]): Pair => [-x, y]).reverse();
  const full = (half ? (open ? [...left, ...outline] : [...outline, ...left]) : [...outline]).map(([x, y]): Pair => [x / 100, y / 100]);
  const count = full.length, far = (a: Pair, b: Pair) => Math.hypot((a[0] - b[0]) * wide, (a[1] - b[1]) * high) / 2;
  const steps = full.map((at, i) => far(at, full[(i + 1) % count])), marks = [0];
  for (let i = 1; i < count; i++) marks.push(marks[i - 1] + steps[i - 1]);
  const girth = marks[count - 1] + (open ? 0 : steps[count - 1]) || 1;
  // The middle of its top is 0, where there is one.
  const shift = half && !open ? (outline[0][0] > 0 ? steps[count - 1] / 2 : 0) : 0, u = marks.map((mark) => (mark + shift) / girth);
  const around = open ? u : [...u, u[0] + 1], ring = (at: number): Pair => {
    const on = !open && at < u[0] - 1e-9 ? at + 1 : at, [i, t] = between(around, on), [a, b] = [full[i], full[(i + 1) % count]];
    return [lerp(a[0], b[0], t), lerp(a[1], b[1], t)];
  };
  const creases = u.filter((_, i) => {
    if (open && (i === 0 || i === count - 1)) return false;
    const [a, b, c] = [full[(i - 1 + count) % count], full[i], full[(i + 1) % count]], [p, q, r, s] = [(b[0] - a[0]) * wide, (b[1] - a[1]) * high, (c[0] - b[0]) * wide, (c[1] - b[1]) * high];
    return p * r + q * s < EDGE * Math.hypot(p, q) * Math.hypot(r, s);
  });
  const twin = (i: number) => (half ? (open ? count - 1 - i : outline[0][0] > 0 ? count - 1 - i : (count - i) % count) : i);
  // It can be told by its right half alone where it has places in the middle, at the top and at the bottom.
  const even = half && outline[0][0] === 0 && (open || outline[outline.length - 1][0] === 0);
  const seam = open ? 0 : u.reduce((best, at) => (Math.abs(at - 0.5) < Math.abs(best - 0.5) ? at : best), u[0]), cut = u.indexOf(seam), must = open ? [0, count - 1] : [cut, twin(cut)];
  if (even) must.push(twin(0) === 0 ? 0 : (count - 1) / 2);
  // Three places are the least there is.
  if (!open) for (let k = 1; new Set(must).size < 3 && k < count; k++) must.push((cut + Math.round((k * count) / 3)) % count, twin((cut + Math.round((k * count) / 3)) % count));
  const apart = (i: number, a: number, b: number) => {
    const [p, q, r] = [a, b, i].map((k) => [(full[k][0] * wide) / 2, (full[k][1] * high) / 2]), [dx, dy] = [q[0] - p[0], q[1] - p[1]], by = Math.hypot(dx, dy);
    return by < 1e-6 ? Math.hypot(r[0] - p[0], r[1] - p[1]) : Math.abs((r[0] - p[0]) * dy - (r[1] - p[1]) * dx) / by;
  };
  return { ring, columns: nested(u, must, apart, { ring: !open, pair: twin }), creases, around: !open, even, seam, girth };
}
const SQUARE: Pair[] = [[100, 100], [100, -100]];
const cutOf = (section: Section, wide: number, high: number, open: boolean): Cut =>
  section === 'round' ? rounded(wide, high) : section === 'soft' ? rounded(wide, high, 0.5) : section === 'square' ? outlined(SQUARE, wide, high, false) : outlined(section, wide, high, open);

/** How far a row at `v` is along, by how far apart the rows of `marks` are on the average of some columns. */
function measured(marks: readonly number[], at: (u: number, v: number) => Place, us: readonly number[]): (v: number) => number {
  const far = [0];
  let last = us.map((u) => at(u, marks[0]));
  for (let i = 1; i < marks.length; i++) {
    const row = us.map((u) => at(u, marks[i]));
    far.push(far[i - 1] + row.reduce((sum, place, k) => sum + long(minus(place, last[k])), 0) / us.length);
    last = row;
  }
  return (v) => { const [i, t] = between(marks, v); return lerp(far[i], far[i + 1], t); };
}
/** How far the row `i` is from the ones between the rows `a` and `b`. */
const apartRows = (places: readonly Place[][], far: readonly number[]) => (i: number, a: number, b: number): number => {
  const t = far[b] > far[a] ? (far[i] - far[a]) / (far[b] - far[a]) : 0;
  let most = 0;
  for (let k = 0; k < places[i].length; k++) {
    const [p, q, r] = [places[a][k], places[b][k], places[i][k]];
    most = Math.max(most, Math.hypot(lerp(p[0], q[0], t) - r[0], lerp(p[1], q[1], t) - r[1], lerp(p[2], q[2], t) - r[2]));
  }
  return most;
};

/** Those that have the middle of what is even. */
const halved = (columns: Choice[]) => columns.filter(({ at }) => at[0] === 0);

type Rest = Pick<Solid, 'part' | 'joint' | 'mirror'>;

/** What goes along through sections: a loft, whose sections all stand square to one axis, or a tube, whose sections turn with its way. */
function swept(rest: Rest, { kind, knots, section, cap, straight, open }: Extract<Form, { knots: unknown }>): Solid {
  const count = knots.length, place = (i: number): Place => [knots[i][0], knots[i][1], knots[i][2]], total = minus(place(count - 1), place(0));
  const marks = [0];
  for (let i = 1; i < count; i++) marks.push(marks[i - 1] + Math.max(0.5, long(minus(place(i), place(i - 1)))));
  const bends = !straight && count > 2, slope = (i: number, k: number): number => {
    const [a, b] = [Math.max(0, i - 1), Math.min(count - 1, i + 1)];
    // How wide it is goes over no more than its own numbers do.
    if (k > 2 && a < i && b > i && (knots[i][k] - knots[a][k]) * (knots[b][k] - knots[i][k]) <= 0) return 0;
    return (knots[b][k] - knots[a][k]) / (marks[b] - marks[a]);
  };
  const slopes = bends ? knots.map((_, i) => [0, 1, 2, 3, 4].map((k) => slope(i, k))) : [];
  const knot = (v: number): number[] => {
    const i = Math.min(count - 2, Math.max(0, Math.floor(v))), t = Math.min(1, Math.max(0, v - i)), [a, b] = [knots[i], knots[i + 1]];
    if (!bends) return a.map((from, k) => lerp(from, b[k], t));
    const wide = marks[i + 1] - marks[i], t2 = t * t, t3 = t2 * t;
    return a.map((from, k) => from * (2 * t3 - 3 * t2 + 1) + slopes[i][k] * wide * (t3 - 2 * t2 + t) + b[k] * (3 * t2 - 2 * t3) + slopes[i + 1][k] * wide * (t3 - t2)).map((value, k) => (k > 2 ? Math.max(0, value) : value));
  };
  // The rows that there can be: at each of its entries, and three between them where it bends.
  const fine = bends ? 4 : 1, inner = Array.from({ length: (count - 1) * fine + 1 }, (_, i) => i / fine);
  const spots = inner.map((v) => knot(v)), ways = spots.map((_, i): Place => {
    const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(spots.length - 1, i + 1)]];
    return unit([b[0] - a[0], b[1] - a[1], b[2] - a[2]]);
  });
  let sides: Place[], ups: Place[];
  if (kind === 'loft') {
    const axis = [2, 1, 0].reduce((most, k) => (Math.abs(total[k]) > Math.abs(total[most]) ? k : most), 2);
    sides = spots.map(() => (axis === 0 ? [0, 0, 1] : [1, 0, 0]));
    ups = spots.map(() => (axis === 1 ? [0, 0, -1] : [0, 1, 0]));
    ways.fill([0, 1, 2].map((k) => (k === axis ? Math.sign(total[k]) : 0)) as unknown as Place);
  } else {
    let up: Place = Math.abs(ways[0][1]) > 0.9 ? [0, 0, -1] : [0, 1, 0];
    const first = cross(ways[0], up), turn = first[0] < -1e-3 || (Math.abs(first[0]) <= 1e-3 && first[2] < 0) ? -1 : 1;
    [sides, ups] = [[], []];
    for (const way of ways) {
      const side = unit(cross(way, up));
      if (long(side) > 0.5) up = unit(cross(side, way));
      sides.push([side[0] * turn, side[1] * turn, side[2] * turn]);
      ups.push(up);
    }
  }
  const [wide, high] = [3, 4].map((k) => spots.reduce((sum, at) => sum + at[k], 0) / spots.length || 1), own = Array.isArray(section), cut = cutOf(section, wide, high, open && own);
  const frame = (v: number): [number[], Place, Place] => {
    const at = Math.min(count - 1, Math.max(0, v)), i = Math.min(inner.length - 1, Math.round(at * fine));
    return [Math.abs(at * fine - i) < 1e-6 ? spots[i] : knot(at), sides[i], ups[i]];
  };
  const ends = ([0, count - 1] as const).map((i) => Math.min(knots[i][3], knots[i][4])), capped = cap === 'round' && cut.around && !(open && !own);
  const at = (u: number, v: number, columns: number): Place => {
    const [[x, y, z, w, h], side, up] = frame(v), [a, b] = cut.ring(u, columns);
    // Beyond its ends it goes round.
    const over = v < 0 ? -v : Math.max(0, v - count + 1), less = over ? Math.cos(over * Math.PI / 2) : 1, way = v < 0 ? ways[0] : ways[ways.length - 1], out = over ? Math.sin(over * Math.PI / 2) * (v < 0 ? -ends[0] : ends[1]) / 2 : 0;
    return plus(plus(plus([x, y, z], side, a * w * 0.5 * less), up, b * h * 0.5 * less), way, out);
  };
  const rows = [...(capped && ends[0] ? [-1, -2 / 3, -1 / 3] : []), ...inner, ...(capped && ends[1] ? [1, 2, 3].map((k) => count - 1 + k / 3) : [])];
  const us = Array.from({ length: 8 }, (_, i) => (i + 0.5) / 8), along = measured(rows, (u, v) => at(u, v, 24), us), places = rows.map((v) => us.map((u) => at(u, v, 24))), far = rows.map(along);
  const creases = bends ? [] : inner.filter((_, i) => i && i < count - 1 && dot(unit(minus(place(i), place(i - 1))), unit(minus(place(i + 1), place(i)))) < EDGE);
  const middle = knots.every(([x]) => x === 0) && Math.abs(sides[0][0]) > 0.99 && cut.even, lid = (end: 0 | 1): Place | undefined => {
    const way = ways[end ? ways.length - 1 : 0];
    return !cut.around || (open && !own) || capped || !ends[end] ? undefined : end ? way : [-way[0], -way[1], -way[2]];
  };
  return {
    ...rest, repeat: 1, around: cut.around, even: middle, seam: cut.seam, at, columns: middle ? halved(cut.columns) : cut.columns, rows: nested(rows, [0, rows.length - 1], apartRows(places, far)), creases: { u: cut.creases, v: creases },
    lids: [lid(0), lid(1)], girth: cut.girth, along, runs: [{ from: rows[0], to: rows[rows.length - 1], reach: 0 }],
  };
}

/** What is looked at along its axis shows how round it is by its outline, and so needs more sides than what is seen from beside it. */
const WHEEL = 2;
/** The corners of what is small are seen sooner than as many millimetres of what is large: by so much more what is `reach` wide counts. */
const small = (reach: number) => Math.min(2, Math.max(1, (150 / Math.max(1, reach)) ** 0.7));

/** What a profile gives that is turned about an axis. What of it lies nearly square to the axis is on the picture as it is seen from there. */
function lathed(rest: Rest, { at: from, axis, profile, repeat }: Extract<Form, { kind: 'turned' }>): Solid {
  const ahead = unit(axis), tall = Math.abs(ahead[1]) > 0.8, up = unit(minus(tall ? [0, 0, -1] : [0, 1, 0], [0, 1, 2].map((k) => ahead[k] * dot(tall ? [0, 0, -1] : [0, 1, 0], ahead)) as unknown as Place));
  let side = cross(ahead, up);
  if (side[0] < -1e-3 || (Math.abs(side[0]) <= 1e-3 && side[2] < 0)) side = [-side[0], -side[1], -side[2]];
  const most = Math.max(...profile.map(([out]) => out)), cut = rounded(most * 2, most * 2), count = profile.length;
  const at = (u: number, v: number, columns: number): Place => {
    const i = Math.min(count - 2, Math.floor(v)), t = v - i, out = lerp(profile[i][0], profile[i + 1][0], t), [a, b] = cut.ring(u, columns);
    return plus(plus(plus(from, side, a * out), up, b * out), ahead, lerp(profile[i][1], profile[i + 1][1], t));
  };
  const marks = profile.map((_, i) => i), far = [0];
  for (let i = 1; i < count; i++) far.push(far[i - 1] + Math.hypot(profile[i][0] - profile[i - 1][0], profile[i][1] - profile[i - 1][1]));
  const apart = (i: number, a: number, b: number) => {
    const [p, q, r] = [profile[a], profile[b], profile[i]], [dx, dy] = [q[0] - p[0], q[1] - p[1]], by = dx * dx + dy * dy, t = by ? Math.min(1, Math.max(0, ((r[0] - p[0]) * dx + (r[1] - p[1]) * dy) / by)) : 0;
    return Math.hypot(r[0] - p[0] - dx * t, r[1] - p[1] - dy * t);
  };
  const runs: Run[] = [], way = (i: number) => Math.sign(profile[i + 1][0] - profile[i][0]), flat = (i: number) => Math.abs(profile[i + 1][1] - profile[i][1]) < 1.3 * Math.abs(profile[i + 1][0] - profile[i][0]);
  for (let i = 0; i + 1 < count; i++) {
    const last = runs[runs.length - 1], is = flat(i);
    if (last && !!last.flat === is && (!is || way(i) === way(last.from))) last.to = i + 1;
    else runs.push({ from: i, to: i + 1, reach: 0, flat: is ? { middle: from, right: side, up } : undefined });
  }
  for (const run of runs) run.reach = Math.max(...profile.slice(run.from, run.to + 1).map(([out]) => out));
  const creases = marks.filter((i) => {
    if (!i || i === count - 1) return false;
    const [a, b, c] = [profile[i - 1], profile[i], profile[i + 1]], [p, q, r, s] = [b[0] - a[0], b[1] - a[1], c[0] - b[0], c[1] - b[1]];
    return p * r + q * s < EDGE * Math.hypot(p, q) * Math.hypot(r, s);
  });
  const mean = far[count - 1] ? profile.slice(1).reduce((sum, [out], i) => sum + ((out + profile[i][0]) / 2) * (far[i + 1] - far[i]), 0) / far[count - 1] : most;
  // Each stretch that comes again begins at a column.
  const often = cut.columns.filter(({ at }) => at.length % repeat === 0), times = often.length ? repeat : 1, even = times === 1 && from[0] === 0 && Math.abs(side[0]) > 0.99;
  return {
    ...rest, around: true, even, seam: 0.5, at, repeat: times, columns: (even ? halved(cut.columns) : times > 1 ? often : cut.columns).map(({ at, miss }) => ({ at, miss: miss * WHEEL * small(most) })), rows: nested(marks, [0, count - 1], apart), creases: { u: [], v: creases }, lids: [undefined, undefined],
    girth: mean * 2 * Math.PI, along: (v) => { const [i, t] = between(marks, v); return lerp(far[i], far[i + 1], t); }, runs,
  };
}

/** The two axes that something is drawn on as it is seen from a side, and the one it is seen along. */
export const SEEN = { side: [2, 1, 0], top: [0, 2, 1], front: [0, 1, 2] } as const;

/** An outline with a thickness. */
function plated(rest: Rest, outline: readonly Pair[], from: keyof typeof SEEN, between_: Pair, bevel: number): Solid {
  const [a, b, c] = SEEN[from], [low, high] = between_[0] < between_[1] ? between_ : [between_[1], between_[0]], round = area(outline) > 0 ? outline : [...outline].reverse(), count = round.length;
  const over = Math.min(bevel, (high - low) * 0.45), least = Math.min(...[0, 1].map((k) => Math.max(...round.map((at) => at[k])) - Math.min(...round.map((at) => at[k]))));
  const cut = outlinedAt(round), less = Math.min(over, least * 0.3);
  // Inside of it by `less`, square to both of the edges that meet at each corner.
  const inside = round.map(([x, y], i): Pair => {
    const [p, q] = [round[(i - 1 + count) % count], round[(i + 1) % count]], [d, e] = [[x - p[0], y - p[1]], [q[0] - x, q[1] - y]].map(([s, t]) => { const by = Math.hypot(s, t) || 1; return [-t / by, s / by]; });
    const by = less / Math.max(0.35, 1 + d[0] * e[0] + d[1] * e[1]);
    return [x + (d[0] + e[0]) * by, y + (d[1] + e[1]) * by];
  });
  const deep = [low, low, low + over, high - over, high, high], at = (u: number, v: number): Place => {
    const [i, t] = between(cut.around, u < cut.around[0] ? u + 1 : u), [p, q] = v === 1 || v === 4 ? [inside[i], inside[(i + 1) % count]] : [round[i], round[(i + 1) % count]], out = [0, 0, 0];
    [out[a], out[b], out[c]] = [lerp(p[0], q[0], t), lerp(p[1], q[1], t), deep[v]];
    return out as unknown as Place;
  };
  const way = (sign: number): Place => [0, 1, 2].map((k) => (k === c ? sign : 0)) as unknown as Place, marks = [0, over, high - low - over, high - low];
  return {
    ...rest, repeat: 1, around: true, even: false, seam: cut.seam, at, columns: cut.columns, rows: [{ at: [0, 5], miss: over * 0.4 }, ...(over >= 1 ? [{ at: [1, 2, 3, 4], miss: 0 }] : [])], creases: { u: cut.creases, v: [2, 3] }, lids: [way(-1), way(1)],
    girth: cut.girth, along: (v) => marks[[0, 0, 1, 2, 3, 3][v]], runs: [{ from: 0, to: 5, reach: 0 }],
  };
}
/** An outline in millimetres, by how far around it each of its corners is. */
function outlinedAt(outline: readonly Pair[]): { around: number[]; columns: Choice[]; creases: number[]; girth: number; seam: number } {
  // None is taken for half of something here.
  const less = Math.max(...outline.map(([x]) => x)) + 1, cut = outlined(outline.map(([x, y]): Pair => [(x - less) * 100, y * 100]), 2, 2, false), around = [0];
  outline.forEach(([x, y], i) => { const [u, v] = outline[(i + 1) % outline.length]; around.push(around[i] + Math.hypot(u - x, v - y) / cut.girth); });
  return { ...cut, around };
}

function balled(rest: Rest, at_: Place, [w, h, d]: Place): Solid {
  const cut = rounded(w, d), at = (u: number, v: number, columns: number): Place => {
    const [a, b] = cut.ring(u, columns), out = v === 0 || v === 1 ? 0 : Math.sin(v * Math.PI);
    return [at_[0] + (a * out * w) / 2, at_[1] + (Math.cos(v * Math.PI) * h) / 2, at_[2] - (b * out * d) / 2];
  };
  const marks = Array.from({ length: 13 }, (_, i) => i / 12), most = Math.max(w, h, d) / 2;
  return {
    ...rest, repeat: 1, around: true, even: at_[0] === 0, seam: 0.5, at, columns: cut.columns.slice(1).map(({ at, miss }) => ({ at, miss: miss * WHEEL * small(most) })), rows: [2, 3, 4, 5, 6, 8, 10].map((n) => ({ at: Array.from({ length: n + 1 }, (_, i) => i / n), miss: most * small(most) * (1 - Math.cos(Math.PI / n / 2)) })), creases: { u: [], v: [] },
    lids: [undefined, undefined], girth: cut.girth * 0.7, along: measured(marks, (u, v) => at(u, v, 24), [0, 0.25]), runs: [{ from: 0, to: 1, reach: 0 }],
  };
}

/** The shape of a part. */
export function solidOf({ joint, mirror, form }: Part, part: number): Solid {
  const rest = { part, joint, mirror };
  switch (form.kind) {
    case 'loft': case 'tube': return swept(rest, form);
    case 'turned': return lathed(rest, form);
    case 'plate': return plated(rest, form.outline, form.from, form.between, form.bevel);
    case 'ball': return balled(rest, form.at, form.size);
    default: {
      // It lies on its largest side.
      const thin = [0, 1, 2].reduce((least, k) => (form.size[k] < form.size[least] ? k : least), 0), from = (['side', 'front', 'top'] as const)[[0, 2, 1][thin]], [a, b, c] = SEEN[from], [x, y] = [form.size[a] / 2, form.size[b] / 2];
      return plated(rest, [[-x, -y], [x, -y], [x, y], [-x, y]].map(([p, q]): Pair => [form.at[a] + p, form.at[b] + q]), from, [form.at[c] - form.size[c] / 2, form.at[c] + form.size[c] / 2], 0);
    }
  }
}
