// THE MESH of a mount, from its recipe (./MountRecipe), and where each piece of it is on its pictures. Nobody has to ask for any of this.
//
// It has at most `MESH_TRIANGLES`, whatever the recipe says. Every shape gets the fewest it can be told by, and what is left goes always to the one that is
// missed by the most, until there is none (`choose`). What nobody can see takes none of them (./MountSight). One that is far away is drawn by a simpler one that is made from this (./MountBatches).
//
// Each piece of the surface lies flat on the picture, on a chart of its own, as large as it is and larger where it is seen more (`spread`). What is the same on
// both sides, of one shape or of one that is there twice, shares a chart, unless paint has the sides differ (`alike`).
//
// Where light comes to is told by cells that something is in or not (../paint/Cells): the painter follows it through them.
import { ShapeUtils, Vector2 } from 'three';
import { Cells, TAKEN } from '../paint/Cells';
import { shelved } from '../paint/Shelf';
import type { Stroke } from '../paint/Strokes';
import { cross, dot, long, minus, plus, unit, type Pair, type Place } from './MountForms';
import type { Part, Recipe } from './MountRecipe';
import { LOOK, NEVER, SEARCH, SHOWS, Sight, around as sides } from './MountSight';
import { ROUND, SEEN, solidOf, type Choice, type Plane, type Solid } from './MountSolid';

export const MESH_TRIANGLES = 2000;
/** How many pixels the finest picture is wide, and how many are left free around each chart of it. */
export const PIXELS = 512, SPARE = 2;

/** A piece of the picture. */
export interface Chart {
  solid: number;
  /** One of its runs, or -1 and -2 for its lids. */
  piece: number;
  /** It is of the left one of what is there twice. */
  left: boolean;
  /** How large it is, in millimetres. */
  wide: number;
  high: number;
  plane?: Plane;
  /** The place on the plane that is the corner of the chart. */
  low: Pair;
  /** How much finer than others it is. */
  finer: number;
  /** Nothing of it can be seen. */
  bare: boolean;
  /** Where it is in the end: its corner in pixels, how many of them a millimetre is, both ways, and whether it lies on its side. */
  x: number;
  y: number;
  by: Pair;
  turned: boolean;
}

/** Its triangles. */
export interface Mesh { place: number[]; normal: number[]; joint: number[]; part: number[]; chart: number[]; spot: number[]; index: number[]; /** How open to the light each corner is. */ open: number[] }

/** The corner of a cell, as it is painted. */
export interface Corner { at: Place; normal: Place; spot: Pair; /** Around and along, in millimetres. */ way: Pair; /** How far it is from the left, the right, the lower and the upper side of the cell. */ off: [number, number, number, number] }
/**
 * A cell of the finer mesh, in the order of its rim, and how much its four sides fall off. Its two triangles meet along the way from its first corner
 * to its third, or if `other` from its second to its fourth. Where they do not lie flat, what is painted has to know.
 */
export interface Cell { corners: [Corner, Corner, Corner, Corner]; falls: [number, number, number, number]; poles: number; other?: boolean }

const FREE = 1e3;
const flipped = ([x, y, z]: Place): Place => [-x, y, z];
const between = (a: Place, b: Place, t: number): Place => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];

/** One shape with the columns and rows that were chosen for it. */
class Net {
  readonly solid: Solid;
  /** From the seam on, and once more at the end if it is closed around. */
  readonly us: number[];
  readonly vs: number[];
  /** Rows of places. */
  readonly rows: Place[][];
  readonly #faces: Place[] = [];
  readonly #areas: number[] = [];
  readonly #hard: { u: boolean[]; v: boolean[] };
  /** How many cells there are across. */
  readonly across: number;
  /** Whether its cells go around the other way than seen from outside. */
  readonly inside: boolean;
  /** Its triangles, once they were asked for. */
  mesh?: Mesh;
  /** About how many millimetres it is off from what it could be told as with more triangles. */
  readonly off: number;
  constructor(solid: Solid, { at: us, miss: around }: Choice, { at: vs, miss: along }: Choice, middle: Place) {
    this.solid = solid;
    this.off = Math.max(around, along);
    const cut = solid.around && !solid.even ? us.indexOf(solid.seam) : 0, columns = us.length;
    this.us = [...us.slice(cut), ...us.slice(0, cut).map((u) => u + 1), ...(solid.around ? [us[cut] + 1] : [])];
    this.vs = [...vs];
    this.across = solid.around ? columns : columns - 1;
    this.rows = this.vs.map((v) => this.us.map((u, j) => solid.at(!solid.around ? u : j === columns ? this.us[0] : u >= 1 ? u - 1 : u, v, columns)));
    if (solid.around) for (const row of this.rows) row[columns] = row[0];
    let out = 0, away = 0;
    for (let i = 0; i + 1 < vs.length; i++) {
      const ring = [...this.rows[i], ...this.rows[i + 1]], center = ring.reduce<Place>((sum, at) => plus(sum, at, 1 / ring.length), [0, 0, 0]);
      for (let j = 0; j < this.across; j++) {
        const [a, b, c, d] = [this.rows[i][j], this.rows[i][j + 1], this.rows[i + 1][j + 1], this.rows[i + 1][j]], by = cross(minus(c, a), minus(d, b)), area = long(by), to = between(a, c, 0.5);
        this.#faces.push(area > 1e-3 ? [by[0] / area, by[1] / area, by[2] / area] : [0, 0, 0]);
        this.#areas.push(area > 1e-3 ? area : 0);
        out += dot(by, minus(to, center));
        away += dot(by, minus(to, middle));
      }
    }
    // What lies all in one plane looks away from the middle of the mount.
    this.inside = out + away * 0.02 < 0;
    if (this.inside) for (const face of this.#faces) for (let k = 0; k < 3; k++) (face as unknown as number[])[k] *= -1;
    const near = (of: readonly number[], at: number) => of.some((one) => Math.abs(one - at) < 1e-6 || Math.abs(one + 1 - at) < 1e-6);
    this.#hard = { u: this.us.map((u) => near(solid.creases.u, u)), v: this.vs.map((v) => solid.creases.v.some((one) => Math.abs(one - v) < 1e-6)) };
  }
  face(i: number, j: number): Place | undefined {
    if (i < 0 || i >= this.vs.length - 1) return undefined;
    const { across, solid } = this;
    if (j < 0 || j >= across) { if (!solid.around) return undefined; j = (j + across) % across; }
    return this.#faces[i * across + j];
  }
  /** Which way the corner (`i`, `j`) looks as one of the cell (`row`, `column`): as all that go over into that cell do together. */
  normal(i: number, j: number, row: number, column: number): Place {
    const { across } = this, wrap = (k: number) => (this.solid.around ? (k + across) % across : k), sides = [[i - 1, j - 1], [i - 1, j], [i, j], [i, j - 1]] as const;
    // From one cell to the next around the corner there is a column or a row to go over.
    const hard = [this.#hard.u[j], this.#hard.v[i], this.#hard.u[j], this.#hard.v[i]], from = sides.findIndex(([r, c]) => r === row && wrap(c) === wrap(column)), own = this.face(row, column)!;
    let sum: Place = [0, 0, 0];
    const take = (k: number): boolean => {
      const [r, c] = sides[k], face = this.face(r, c);
      if (!face) return false;
      sum = plus(sum, face, this.#areas[r * across + wrap(c)] || 0);
      return true;
    };
    take(from);
    let k = from;
    for (let steps = 0; steps < 3; steps++) { if (hard[k]) break; k = (k + 1) % 4; if (!take(k)) break; }
    const end = k;
    for (k = from; (k + 3) % 4 !== end; ) { k = (k + 3) % 4; if (hard[k]) break; if (k === from || !take(k)) break; }
    return long(sum) > 1e-9 ? unit(sum) : own;
  }
  /** Whether the cell (`i`, `j`) is cut from its first corner to its third, which is its shorter way across. One that ends in a single place is so that its triangle is whole. */
  first(i: number, j: number, below = !i && this.pole(0), above = i + 2 === this.rows.length && this.pole(i + 1)): boolean {
    const { rows } = this;
    return above || below || long(minus(rows[i][j], rows[i + 1][j + 1])) <= long(minus(rows[i][j + 1], rows[i + 1][j]));
  }
  /** How much a cell falls off at a side of it, which is its edge to `other`: the tangent of half of what it turns by, below 0 where it goes up instead. */
  fall(row: number, column: number, other: Place | undefined, hard: boolean, side: Place): number {
    if (!hard) return 0;
    const own = this.face(row, column)!;
    if (!other || long(other) < 0.5) return 0.4;
    const turn = Math.min(1, Math.max(-1, dot(own, other))), half = Math.sqrt(Math.max(0, (1 - turn) / Math.max(0.02, 1 + turn)));
    return Math.min(1.4, half) * (dot(other, side) >= -1e-3 ? 1 : -1);
  }
  /** How many triangles it has, or before they were asked for how many it will have. */
  get count(): number {
    if (this.mesh) return this.mesh.index.length / 3;
    const { across, rows, solid: { lids, mirror } } = this;
    return ((rows.length - 1) * across * 2 - (this.pole(0) ? across : 0) - (this.pole(rows.length - 1) ? across : 0) + lids.filter(Boolean).length * (across - 2)) * (mirror ? 2 : 1);
  }
  hard(i: number, j: number): [u: boolean, v: boolean] { return [this.#hard.u[j], this.#hard.v[i]]; }
  /** Whether a row is a single place. */
  pole(i: number): boolean { return this.rows[i].every((at) => long(minus(at, this.rows[i][0])) < 0.3); }
  /** The corners of its lid at the first or the last row, without the one that is there twice. */
  rim(end: 0 | 1): Place[] { return this.rows[end ? this.rows.length - 1 : 0].slice(0, this.across); }
}

/** Whether a stroke is the same on both sides: of one shape, or with `twins` of one that is there twice. */
function alike({ from, place, at, fade, mirror }: Stroke, twins: boolean): boolean {
  // What goes around a part does so on both of two.
  if (from === 'around' && twins) return true;
  if (place === 'text') return false;
  if (mirror || from === 'side') return true;
  if (from === 'right' || from === 'left') return false;
  const across = fade && place !== 'line' && place !== 'ring' && Math.abs(Math.cos((fade.degrees * Math.PI) / 180)) > 0.01;
  if (across) return false;
  if (from === 'around') return place === 'whole' || (place === 'line' && at.every(([, along]) => along === at[0][1]) && Math.abs(at[0][0] - at[at.length - 1][0]) >= 100);
  if (place === 'area') return at.every(([x, y]) => at.some(([u, v]) => u === -x && v === y));
  return at.every(([x]) => x === 0);
}

/** Which way a lid is laid on the picture. */
function planeOf(out: Place, middle: Place): Plane {
  const right: Place = Math.abs(out[1]) > 0.8 ? [1, 0, 0] : unit([Math.abs(out[2]), 0, out[2] < 0 ? out[0] : -out[0]]), side = unit(minus(right, [out[0] * dot(right, out), out[1] * dot(right, out), out[2] * dot(right, out)]));
  return { middle, right: side, up: unit(cross(out, side)) };
}

type Level = { solid: number; columns: number; rows: number };
/** How a mount is told in so many triangles: which columns and rows of each shape. */
function choose(solids: readonly Solid[], poles: readonly boolean[][], most: number): Level[] {
  const cost = (s: number, columns: number, rows: number): number => {
    const solid = solids[s], wide = solid.columns[columns].at.length, across = solid.around ? wide : wide - 1;
    const count = (solid.rows[rows].at.length - 1) * across * 2 - (poles[s][0] ? across : 0) - (poles[s][1] ? across : 0) + ((solid.lids[0] ? 1 : 0) + (solid.lids[1] ? 1 : 0)) * (wide - 2);
    return count * (solid.mirror ? 2 : 1);
  };
  const levels: Level[] = solids.map((_, solid) => ({ solid, columns: 0, rows: 0 }));
  let left = levels.reduce((rest, { solid }) => rest - cost(solid, 0, 0), most);
  if (left < 0) throw new Error(`${most - left} / ${most} triangles with every part told as plainly as it can be. Use fewer parts, or fewer entries in their outlines.`);
  // How far each is off for its columns and for its rows, and 0 where no more of them can be had.
  const off = new Float64Array(solids.length * 2), tell = (one: Level, what: 'columns' | 'rows') => { const all = solids[one.solid][what]; off[one.solid * 2 + (what === 'rows' ? 1 : 0)] = one[what] + 1 < all.length ? all[one[what]].miss : 0; };
  for (const one of levels) { tell(one, 'columns'); tell(one, 'rows'); }
  for (;;) {
    let worst = 0.6, at = -1;
    for (let i = 0; i < off.length; i++) if (off[i] > worst) worst = off[(at = i)];
    if (at < 0) return levels;
    const best = levels[at >> 1], what = at & 1 ? 'rows' : 'columns', more = cost(best.solid, best.columns + (at & 1 ? 0 : 1), best.rows + (at & 1)) - cost(best.solid, best.columns, best.rows);
    if (more > left) off[at] = 0;
    else {
      left -= more;
      best[what]++;
      tell(best, what);
    }
  }
}

/** Has all charts lie on the picture, as large as they fit. */
function spread(charts: Chart[]): void {
  const room = PIXELS - SPARE * 2 - 2, by = ({ wide, high, finer }: Chart, scale: number) => [wide, high].map((size) => Math.min(finer * scale, room / Math.max(size, 0.1))) as unknown as Pair;
  const { at, scale } = shelved(PIXELS, charts.map(({ wide, high, finer }) => [wide * finer, high * finer]), (scale) => charts.map((chart) => { const [a, b] = by(chart, scale); return [Math.ceil(chart.wide * a) + SPARE * 2, Math.ceil(chart.high * b) + SPARE * 2]; }));
  charts.forEach((chart, i) => Object.assign(chart, { x: at[i].x + SPARE, y: at[i].y + SPARE, turned: at[i].turned, by: by(chart, scale) }));
}
/** Where a spot on a chart is on the picture, in pixels. */
export const pixel = ({ x, y, by, turned }: Chart, [s, t]: Pair): Pair => (turned ? [x + t * by[1], y + s * by[0]] : [x + s * by[0], y + t * by[1]]);

const placeOf = (of: readonly number[], i: number): Place => [of[i * 3], of[i * 3 + 1], of[i * 3 + 2]];
export class Build {
  readonly recipe: Recipe;
  readonly solids: Solid[];
  readonly charts: Chart[] = [];
  readonly mesh: Mesh;
  cells!: Cells;
  /** The chart of each run and each lid of a shape, on the right and on the left. */
  readonly #charted = new Map<string, number>();
  readonly #nets: Net[];
  /** Which parts have an outside all around. */
  readonly #shut: boolean[];
  /** Which triangles of all its shapes can be seen: 1 for those of the mesh, and 0 for those that are left out of it. */
  readonly seen: Uint8Array;
  readonly #turns: (joint: number) => boolean;
  /** Which strokes come to each part, in turn. */
  readonly strokes: Stroke[][];

  constructor(recipe: Recipe) {
    this.recipe = recipe;
    const { parts, paint } = recipe, first = recipe.joints.length;
    this.#turns = (joint) => joint >= first;
    this.strokes = parts.map(({ group }) => paint.filter(({ on }) => !on || (group !== undefined && on.includes(group))));
    this.solids = parts.map((part, i) => { const solid = solidOf(part, i); return this.strokes[i].every((stroke) => alike(stroke, false)) ? solid : { ...solid, even: false }; });
    const poles = this.solids.map((solid) => [0, 1].map((end) => { const { at } = solid.rows[0], v = at[end ? at.length - 1 : 0], [a, b, c] = [0, 0.3, 0.6].map((u) => solid.at(u, v, 24)); return long(minus(a, b)) < 0.3 && long(minus(a, c)) < 0.3; }));
    const middle: Place = [0, 500, 0], nets = new Map<string, Net>(), net = ({ solid: s, columns, rows }: Level) => {
      const key = `${s} ${columns} ${rows}`, solid = this.solids[s], made = nets.get(key) ?? new Net(solid, solid.columns[columns], solid.rows[rows], middle);
      nets.set(key, made);
      return made;
    };
    this.solids.forEach((solid, s) => this.#chart(solid, s, parts[s]));
    this.#shut = this.solids.map(({ around, lids }, s) => around && lids.every((lid, end) => lid || poles[s][end]));
    [this.#nets, this.mesh, this.seen] = this.#fit((most) => choose(this.solids, poles, most).map(net));
    const seen = this.charts.map(() => [0, 0]), { place, normal, joint, open, chart } = this.mesh;
    for (let i = 0; i < joint.length; i++) {
      open.push(this.cells.open(placeOf(place, i), placeOf(normal, i), this.#turns(joint[i])));
      seen[chart[i]][0] += open[i];
      seen[chart[i]][1]++;
    }
    // More room for what light comes to, which is what can be seen, for what is small and would be nothing else, and for what has something to read on it.
    const read = this.strokes.map((strokes) => (strokes.length ? 1.12 * Math.min(1.5, Math.max(1, ...strokes.map(({ place, at }) => (place === 'text' ? Math.sqrt(160 / at[0][2]) : 1)))) : 0.9));
    this.charts.forEach((one, i) => {
      const { wide, high } = one, lit = seen[i][1] ? seen[i][0] / seen[i][1] : 0;
      one.bare = !seen[i][1];
      one.finer = (0.35 + 0.95 * Math.min(1, lit * 1.5)) * Math.min(1.5, Math.max(0.8, (90 / Math.sqrt(wide * high + 1)) ** 0.3)) * read[one.solid] * (one.bare ? 0.02 : 1);
    });
    spread(this.charts);
  }

  /**
   * A mesh of no more triangles than it may have, once those are out of it that nobody can see because they are inside of something (./MountSight). What that
   * saves goes back to all the others, which are chosen anew.
   */
  #fit(netted: (most: number) => Net[]): [Net[], Mesh, Uint8Array] {
    const told = new Map<Solid, { net: Net; seen: Uint8Array; share: number }>();
    let room = MESH_TRIANGLES * 1.08, nets = netted(room), best: [Net[], Mesh, Uint8Array] | undefined, least = 0;
    for (let i = 0; i < 7 && least < MESH_TRIANGLES * 0.97; i++) {
      const mesh = this.#write(nets), seen = new Uint8Array(mesh.index.length / 3), each = (what: (net: Net, from: number, to: number) => void) => { let at = 0; for (const net of nets) what(net, at, (at += net.count)); };
      // Of a shape that is told as before the same is seen, or nearly: that is not looked for again.
      each((net, from) => { const last = told.get(net.solid); if (last?.net === net) seen.set(last.seen, from); });
      // The first look is quick, and what it does not find is looked for more closely.
      new Sight(this.recipe, mesh, this.#shut, seen).bury().look(i ? SEARCH : LOOK);
      let count = 0;
      each((net, from, to) => {
        const own = seen.slice(from, to), shows = own.reduce((sum, is) => sum + (is === SHOWS ? 1 : 0), 0);
        count += shows;
        told.set(net.solid, { net, seen: i ? own.map((is) => (is === SHOWS ? SHOWS : NEVER)) : own, share: shows / Math.max(1, to - from) });
      });
      if (i && count <= MESH_TRIANGLES && count > least) [best, least] = [[nets, mesh, seen.map((is) => (is === SHOWS ? 1 : 0))], count];
      // One of which nothing has to go fits in any case.
      if (i === 5) nets = netted(MESH_TRIANGLES);
      else for (let k = 0; k < 5; k++) {
        // As many as there will be, if about as much of each is seen as before.
        const more = MESH_TRIANGLES * (i ? 0.993 : 0.986) - nets.reduce((sum, net) => sum + net.count * told.get(net.solid)!.share, 0);
        if (k && Math.abs(more) < MESH_TRIANGLES * 0.004) break;
        nets = netted((room = Math.min(room + more * 1.1, MESH_TRIANGLES * 1.4)));
      }
    }
    best![1] = this.#bared(best![1], best![2]);
    this.cells = this.#filled(best![1]);
    return best!;
  }

  /** About how many millimetres each part is off for want of triangles. */
  get off(): number[] { return this.#nets.map(({ off }) => off); }

  /** Where it has a hole all the same, once for each part: something was taken for hidden that is seen from here and there, as through a narrow gap. It takes its time. */
  holes(seen = this.seen): { part: number; at: Place }[] {
    const whole = this.#write(this.#nets), known = new Sight(this.recipe, whole, this.#shut, seen.slice()).bury().seen, times = new Uint8Array(seen.length), found = new Map<number, { times: number; part: number; at: Place }>();
    for (let turn = 1; turn <= 8; turn++) new Sight(this.recipe, whole, this.#shut, known.slice()).look({ ways: sides(61, turn * 0.8), step: 16, sure: true }).seen.forEach((is, t) => { if (is === SHOWS && !seen[t]) times[t]++; });
    times.forEach((many, t) => {
      const [a, b, c] = [0, 1, 2].map((k) => placeOf(whole.place, whole.index[t * 3 + k])), part = whole.part[whole.index[t * 3]];
      if (many > 5 && many > (found.get(part)?.times ?? 0)) found.set(part, { times: many, part, at: [0, 1, 2].map((k) => (a[k] + b[k] + c[k]) / 3) as unknown as Place });
    });
    return [...found.values()].map(({ part, at }) => ({ part, at }));
  }

  #filled({ place, index, joint, part }: Mesh): Cells {
    const cells = new Cells(place, TAKEN.mount), { parts } = this.recipe;
    // What glows throws no shade.
    for (let t = 0; t < index.length; t += 3) if (parts[part[index[t]]].made !== 'glow') cells.fill(placeOf(place, index[t]), placeOf(place, index[t + 1]), placeOf(place, index[t + 2]), this.#turns(joint[index[t]]));
    return cells;
  }

  /** The same with nothing but what is `seen`. */
  #bared(mesh: Mesh, seen: Uint8Array): Mesh {
    const { place, normal, joint, part, chart, spot, index } = mesh, out: Mesh = { place: [], normal: [], joint: [], part: [], chart: [], spot: [], index: [], open: [] }, moved = new Map<number, number>();
    for (let t = 0; t < index.length; t += 3) {
      if (!seen[t / 3]) continue;
      const three = [index[t], index[t + 1], index[t + 2]];
      for (const i of three) {
        let to = moved.get(i);
        if (to === undefined) {
          moved.set(i, (to = out.joint.length));
          out.place.push(...placeOf(place, i));
          out.normal.push(...placeOf(normal, i));
          out.joint.push(joint[i]);
          out.part.push(part[i]);
          out.chart.push(chart[i]);
          out.spot.push(spot[i * 2], spot[i * 2 + 1]);
        }
        out.index.push(to);
      }
    }
    return out;
  }

  /** A chart for each run and each lid of a shape. */
  #chart(solid: Solid, s: number, { mirror }: Part): void {
    const { runs, lids, along, girth, even, around, columns, repeat } = solid, apart = mirror && !this.strokes[s].every((stroke) => alike(stroke, true));
    const add = (piece: number, wide: number, high: number, low: Pair = [0, 0], plane?: Plane) => {
      for (const left of apart ? [false, true] : [false]) {
        this.#charted.set(`${s} ${piece} ${left}`, this.charts.length);
        if (mirror && !apart) this.#charted.set(`${s} ${piece} true`, this.charts.length);
        this.charts.push({ solid: s, piece, left, wide: Math.max(0.5, wide), high: Math.max(0.5, high), plane, low, finer: 1, bare: false, x: 0, y: 0, by: [1, 1], turned: false });
      }
    };
    runs.forEach(({ from, to, reach, flat }, i) => (flat ? add(i, even ? reach * ROUND : reach * 2 * ROUND, reach * 2 * ROUND, [even ? 0 : -reach * ROUND, -reach * ROUND], flat) : add(i, even ? girth / 2 : girth / repeat, along(to) - along(from))));
    lids.forEach((out, end) => {
      if (!out) return;
      // By its finest outline.
      const finest = columns[columns.length - 1].at, { at: vs } = solid.rows[0], rim = finest.map((u) => solid.at(u, vs[end ? vs.length - 1 : 0], finest.length)), middle = rim.reduce<Place>((sum, at) => plus(sum, at, 1 / rim.length), [0, 0, 0]);
      const plane = planeOf(out, even ? [0, middle[1], middle[2]] : middle), spots = rim.map((at) => [dot(minus(at, plane.middle), plane.right), dot(minus(at, plane.middle), plane.up)]);
      const [[x0, x1], [y0, y1]] = [0, 1].map((k) => { const all = spots.map((at) => at[k]), more = around && finest.length > 15 ? ROUND : 1; return [Math.min(...all) * more, Math.max(...all) * more]; });
      add(-1 - end, even ? x1 : x1 - x0, y1 - y0, [even ? 0 : x0, y0], plane);
    });
  }

  /** Where the corner (`i`, `j`) of a net is on the chart of a run, in millimetres, and how far around and along. */
  #spot(net: Net, chart: Chart, i: number, j: number, column: number): { spot: Pair; way: Pair } {
    const { solid } = net, { even, around, girth, along, runs, repeat } = solid, u = net.us[j], from = along(runs[Math.max(0, chart.piece)].from);
    const s = !even ? (around ? (u - net.us[0] - this.#stretch(net, column) / repeat) * girth : u * girth) : around ? Math.min(u, 1 - u) * girth : Math.abs(u - 0.5) * girth, far = along(net.vs[i]);
    const [x, y] = chart.plane ? this.#flat(net, chart, net.rows[i][j]) : [s, far - from], within = (n: number, most: number) => Math.min(most, Math.max(0, n));
    return { spot: [within(x, chart.wide), within(y, chart.high)], way: [s, far] };
  }
  /** Which of the stretches that come again a column is on. */
  #stretch({ us, solid: { repeat } }: Net, column: number): number { return repeat > 1 ? Math.floor((us[column] - us[0]) * repeat + 1e-6) : 0; }
  #flat({ solid }: Net, { plane, low }: Chart, at: Place): Pair {
    const { middle, right, up } = plane!, way = minus(at, middle), s = dot(way, right);
    return [(solid.even ? Math.abs(s) : s) - low[0], dot(way, up) - low[1]];
  }
  /** Which run a row of cells is on. One that goes over several, as in the plainest nets, is on that of which it has the most, and is pressed into its chart. */
  #run({ vs, solid: { runs, along } }: Net, i: number): number {
    const on = runs.map(({ from, to }) => along(Math.min(to, vs[i + 1])) - along(Math.max(from, vs[i])));
    return on.indexOf(Math.max(...on));
  }

  #write(nets: readonly Net[]): Mesh {
    const mesh: Mesh = { place: [], normal: [], joint: [], part: [], chart: [], spot: [], index: [], open: [] };
    for (const net of nets) {
      const one = (net.mesh ??= this.#piece(net)), first = mesh.joint.length;
      for (const what of ['place', 'normal', 'joint', 'part', 'chart', 'spot'] as const) for (const number of one[what]) mesh[what].push(number);
      for (const corner of one.index) mesh.index.push(first + corner);
    }
    return mesh;
  }
  /** What there is of one shape, on both sides. */
  #piece(net: Net): Mesh {
    const mesh: Mesh = { place: [], normal: [], joint: [], part: [], chart: [], spot: [], index: [], open: [] };
    for (const left of net.solid.mirror ? [false, true] : [false]) {
      const { solid, rows, across } = net, s = this.solids.indexOf(solid), made = new Map<number, number[]>(), over = (at: Place) => (left ? flipped(at) : at);
      const add = (at: Place, normal: Place, chart: number, spot: Pair): number => {
        mesh.place.push(...over(at));
        mesh.normal.push(...over(normal));
        mesh.joint.push(solid.joint);
        mesh.part.push(solid.part);
        mesh.chart.push(chart);
        mesh.spot.push(...spot);
        return mesh.joint.length - 1;
      };
      const three = (a: number, b: number, c: number, turn: boolean) => (turn !== left ? mesh.index.push(a, c, b) : mesh.index.push(a, b, c));
      const poles = [net.pole(0), net.pole(rows.length - 1)], runs = solid.runs.length, repeat = Math.max(1, solid.repeat);
      for (let i = 0; i + 1 < rows.length; i++) {
        const run = this.#run(net, i), chart = this.#charted.get(`${s} ${run} ${left}`)!, one = this.charts[chart];
        for (let j = 0; j < across; j++) {
          const corner = (r: number, c: number): number => {
            // One corner does for all cells around it that are on the same chart and look the same way there.
            const normal = net.normal(r, c, i, j), key = ((r * (across + 1) + c) * runs + run) * repeat + this.#stretch(net, j), there = made.get(key) ?? [], { normal: all } = mesh;
            for (const k of there) if (Math.round(all[k * 3] * 200) === Math.round(over(normal)[0] * 200) && Math.round(all[k * 3 + 1] * 200) === Math.round(normal[1] * 200) && Math.round(all[k * 3 + 2] * 200) === Math.round(normal[2] * 200)) return k;
            const index = add(rows[r][c], normal, chart, this.#spot(net, one, r, c, j).spot);
            there.push(index);
            made.set(key, there);
            return index;
          };
          const [below, above] = [!i && poles[0], i + 2 === rows.length && poles[1]], [a, b, c, d] = [corner(i, j), below ? -1 : corner(i, j + 1), corner(i + 1, j + 1), above ? -1 : corner(i + 1, j)];
          const first = net.first(i, j, below, above);
          if (!below) three(a, b, first ? c : d, net.inside);
          if (!above) three(first ? a : b, c, d, net.inside);
        }
      }
      solid.lids.forEach((out, end) => {
        if (!out) return;
        const chart = this.#charted.get(`${s} ${-1 - end} ${left}`)!, one = this.charts[chart], { right, up, middle } = one.plane!, rim = net.rim(end as 0 | 1), spots = rim.map((at) => add(at, out, chart, this.#flat(net, one, at)));
        const flat = rim.map((at) => new Vector2(dot(minus(at, middle), right), dot(minus(at, middle), up))), all = rim.map((_, i) => i), half = net.us.findIndex((u) => Math.abs(u - 0.5) < 1e-6);
        // Where one half of the picture does for both, no triangle goes from one to the other.
        for (const some of solid.even && half > 0 ? [all.slice(0, half + 1), [...all.slice(half), 0]] : [all]) for (const three_ of ShapeUtils.triangulateShape(some.map((i) => flat[i]), [])) {
          const [a, b, c] = three_.map((i) => some[i]);
          three(spots[a], spots[b], spots[c], dot(cross(minus(rim[b], rim[a]), minus(rim[c], rim[a])), out) < 0);
        }
      });
    }
    return mesh;
  }

  /** What is to be painted of a chart: its cells, and with a lid the outline that it falls off at. */
  *drawn(index: number): Generator<Cell> {
    const chart = this.charts[index];
    if (chart.bare) return;
    const net = this.#nets.find(({ solid }) => solid === this.solids[chart.solid])!, { solid, rows, across } = net, over = (at: Place) => (chart.left ? flipped(at) : at), pad = chart.by.map((by) => SPARE / by) as unknown as Pair;
    if (chart.piece < 0) {
      // All of its chart, for a lid is as flat outside of its outline.
      const out = solid.lids[-1 - chart.piece]!, { middle, right, up } = chart.plane!, corners = [[-pad[0], -pad[1]], [chart.wide + pad[0], -pad[1]], [chart.wide + pad[0], chart.high + pad[1]], [-pad[0], chart.high + pad[1]]].map(([s, t]): Corner => ({
        at: over(plus(plus(middle, right, s + chart.low[0]), up, t + chart.low[1])), normal: over(out), spot: [s, t], way: [s, t], off: [FREE, FREE, FREE, FREE],
      }));
      yield { corners: corners as Cell['corners'], falls: [0, 0, 0, 0], poles: 0 };
      return;
    }
    const on = net.vs.map((_, i) => i).filter((i) => i + 1 < net.vs.length && this.#run(net, i) === chart.piece), columns = Array.from({ length: across }, (_, j) => j).filter((j) => !solid.even || (solid.around ? net.us[j + 1] <= 0.5 + 1e-6 : net.us[j] >= 0.5 - 1e-6)).filter((j) => chart.plane || this.#stretch(net, j) === 0);
    const lid = (end: 0 | 1) => solid.lids[end], first = on[0], last = on[on.length - 1];
    for (const i of on) for (const j of columns) {
      const spots = [[i, j], [i, j + 1], [i + 1, j + 1], [i + 1, j]] as const, told = spots.map(([r, c]) => ({ at: rows[r][c], normal: net.normal(r, c, i, j), ...this.#spot(net, chart, r, c, j) }));
      const [a, b, c, d] = told, far = (p: { spot: Pair }, q: { spot: Pair }) => Math.hypot(p.spot[0] - q.spot[0], p.spot[1] - q.spot[1]), [low, high, before, after] = [far(a, b), far(d, c), far(a, d), far(b, c)];
      const way = (p: Place, q: Place) => minus(q, p), falls: Cell['falls'] = [
        net.fall(i, j, net.face(i, j - 1), net.hard(i, j)[0] || (!solid.around && j === 0), way(b.at, a.at)), net.fall(i, j, net.face(i, j + 1), net.hard(i, j + 1)[0] || (!solid.around && j === across - 1), way(a.at, b.at)),
        net.fall(i, j, i ? net.face(i - 1, j) : lid(0), i ? net.hard(i, j)[1] : !net.pole(0), way(d.at, a.at)), net.fall(i, j, i + 2 < rows.length ? net.face(i + 1, j) : lid(1), i + 2 < rows.length ? net.hard(i + 1, j)[1] : !net.pole(rows.length - 1), way(a.at, d.at)),
      ];
      const free = (is: number, far_: number) => (is ? far_ : FREE), offs: [number, number, number, number][] = [
        [free(falls[0], 0), free(falls[1], low), free(falls[2], 0), free(falls[3], before)], [free(falls[0], low), free(falls[1], 0), free(falls[2], 0), free(falls[3], after)],
        [free(falls[0], high), free(falls[1], 0), free(falls[2], after), free(falls[3], 0)], [free(falls[0], 0), free(falls[1], high), free(falls[2], before), free(falls[3], 0)],
      ];
      const corners = told.map((one, k): Corner => ({ ...one, off: offs[k] })) as Cell['corners'];
      const poles = (i === 0 && net.pole(0) ? 1 : 0) + (i + 2 === rows.length && net.pole(rows.length - 1) ? 2 : 0), turn = (cell: Cell): Cell => ({ ...cell, corners: cell.corners.map((corner) => ({ ...corner, at: over(corner.at), normal: over(corner.normal) })) as Cell['corners'] });
      yield turn({ corners, falls, poles, other: !chart.plane && !net.first(i, j) });
      // Around its edge it goes on a little, or what lies beside it on the picture would show.
      const beyond = (p: Corner, q: Corner): Corner => {
        const by = Math.max(...pad) / Math.max(far(p, q), Math.max(...pad) * 0.25), go = (u: Pair, v: Pair): Pair => [u[0] + (u[0] - v[0]) * by, u[1] + (u[1] - v[1]) * by];
        return { at: plus(p.at, minus(p.at, q.at), by), normal: p.normal, spot: go(p.spot, q.spot), way: go(p.way, q.way), off: p.off };
      };
      // What is seen from its axis goes on past the middle, if it has only one half.
      const past = (p: Corner): Corner => ({ ...p, at: plus(p.at, chart.plane!.right, -pad[0]), spot: [p.spot[0] - pad[0], p.spot[1]] }), aside = !(chart.plane && !solid.even && solid.around), half = chart.plane && solid.even;
      const [p, q, r, s] = corners, sides: [boolean, Cell['corners']][] = [
        [j === columns[0] && aside, half ? [past(p), p, s, past(s)] : [beyond(p, q), p, s, beyond(s, r)]], [j === columns[columns.length - 1] && aside, half ? [q, past(q), past(r), r] : [q, beyond(q, p), beyond(r, s), r]],
        [i === first && !(poles & 1), [beyond(p, s), beyond(q, r), q, p]], [i === last && !(poles & 2), [s, r, beyond(r, q), beyond(s, p)]],
      ];
      for (const [is, rim] of sides) if (is) yield turn({ corners: rim, falls, poles: 0 });
      // And at the corners of the chart.
      for (const [across_, up, [m, n, o]] of [[0, 2, [p, q, s]], [1, 2, [q, p, r]], [1, 3, [r, s, q]], [0, 3, [s, r, p]]] as const) if (sides[across_][0] && sides[up][0]) {
        const [x, y] = [beyond(m, n), beyond(m, o)], both: Corner = { ...x, at: plus(plus(x.at, y.at), m.at, -1), spot: [x.spot[0] + y.spot[0] - m.spot[0], x.spot[1] + y.spot[1] - m.spot[1]], way: [x.way[0] + y.way[0] - m.way[0], x.way[1] + y.way[1] - m.way[1]] };
        yield turn({ corners: [both, y, m, x], falls, poles: 0 });
      }
    }
  }
  /** The outline of a lid on its chart, in millimetres, for the edge that it has all around. */
  outline(index: number): Pair[] {
    const chart = this.charts[index], net = this.#nets.find(({ solid }) => solid === this.solids[chart.solid])!, { solid } = net, end = (-1 - chart.piece) as 0 | 1;
    const { middle, right, up } = chart.plane!, rim = net.rim(end).map((at): Pair => [dot(minus(at, middle), right) - chart.low[0], dot(minus(at, middle), up) - chart.low[1]]);
    return solid.even ? rim.map(([s, t]): Pair => [s, t]) : rim;
  }
  turns(chart: number): boolean { return this.#turns(this.solids[this.charts[chart].solid].joint); }
}
export { SEEN };
