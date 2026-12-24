// What the painter (./SculptPainter) gets of a sculpted avatar: the triangles of its mesh as they lie flat (./SculptLayout), cut into small tiles, and a
// table that says which strokes come to each of them. All the strokes of everybody are numbers in such a table, so that one shader paints everybody.
//
// WHAT IT CAN COST is held here, whatever a stranger wrote. A tile gets the strokes that touch it and no others, and no more than `HEAVY` steps of work for
// each of its pixels: what comes after that is left off there. All of it is cut into steps of about `STEP`, of which a page does as many in a picture as
// its graphics card can take.
//
// Lengths are in the units of the strokes, quarters of a millimetre.
import type { Joints, Place, With } from './SculptBones';
import { Cells } from './SculptCells';
import type { Laid } from './SculptLayout';
import { LETTERS, MADE, UNIT, type Made, type Pair, type Stroke } from './SculptStrokes';

/** How many pixels wide what is painted is at the most. What is said here of pixels is of one so wide. */
export const FINEST = 1024;
/** How wide a tile is at the most. */
const TILE = 56;
/** How much work there may be for one pixel, in segments of a line, and how much is in one step, in thousands of those. */
const HEAVY = 420, STEP = 1500, BASE = 30;
/** The table has `ROWS` rows of `ROW` places, of four numbers each. */
export const ROW = 256, ROWS = 192;
/** The triangles are painted so far beyond the edges of their pieces, in pixels, so that nothing of what lies beside them shows there. */
const RIM = 1.6;

/** What a stroke is measured on: from the side, from above, from the front, or around its part. */
export const SPACE = { side: 0, top: 1, front: 2, around: 3 } as const;
export const KIND = { whole: 0, line: 1, area: 2, ring: 3, disc: 4, text: 5 } as const;
/** How many places of the table the numbers of a stroke take before its own places come. */
export const HEAD = 9;
/** Which numbers a place on each of these is: of x, y and z, and after them of how far around its part and along it. */
const SEEN = [[2, 1], [0, 2], [0, 1], [3, 4]] as const;
/** What each corner of a tile says, and how many numbers that takes. */
export const SAYS = [['uv', 2], ['list', 2], ['place', 3], ['facing', 3], ['way', 2], ['ground', 4], ['scale', 1]] as const;
export const WIDE = SAYS.reduce((sum, [, count]) => sum + count, 0);

/** Five wide and seven high, a number for each row from the top. */
const GLYPHS = [
  'ehjlphe 4c4444e eh168gv u11e11u 26aiv22 vgu11he 68guhhe v124888 ehhehhe ehhf12c ehhvhhh uhhuhhu ehggghe uhhhhhu vgguggv',
  'vgguggg ehgnhhf hhhvhhh e44444e 72222ic hikokih ggggggv hrllhhh hpljhhh ehhhhhe uhhuggg ehhhlid uhhukih fgge11u v444444',
  'hhhhhhe hhhhha4 hhhllla hha4ahh hha4444 v1248gv 000e000 044v440 00000cc 112448g 4444404 eh12404 0cc0cc0 aavavaa 0000000',
].join(' ').split(' ').map((rows) => [...rows].map((row) => parseInt(row, 32)));

/** Something that strokes are put on: a part, or the arms of one. */
export interface Group { dye: number; made: Made; moves: readonly With[]; /** Whether it is the arms alone of a part that has more. */ arms: boolean }
/** A mesh to be painted. */
export interface Painted {
  /** In the units of the strokes, for each point of the flat mesh, with the way it faces and the group it is of. */
  place: Float32Array;
  normal: Float32Array;
  group: Uint8Array;
  laid: Pick<Laid, 'spot' | 'index'>;
}
/** What there is to paint, and what is where, for the shade. */
export interface Sheet {
  /** The corners of all tiles, with `WIDE` numbers each, and which of them make a triangle. */
  corners: Float32Array;
  index: Uint32Array;
  /** Where each step begins in the index, how much of it there is to it, and how much work that is. */
  steps: [from: number, count: number, work: number][];
  /** All the strokes, and for each tile which of them come to it. */
  table: Float32Array;
  cells: Uint8Array;
  low: Place;
  size: number;
  /** The strokes that were left out somewhere, because too many lie on top of each other there: which from 0, on which group, and where first, in the units of the mesh. Without a group there was no room for one at all. */
  lost: { stroke: number; group?: number; at?: Place }[];
  /** Those that are on nothing that is there, from 0. */
  missed: number[];
}

type Box = [left: number, low: number, right: number, high: number];
const boxOf = (all: readonly (readonly number[])[]): Box => [Math.min(...all.map(([x]) => x)), Math.min(...all.map(([, y]) => y)), Math.max(...all.map(([x]) => x)), Math.max(...all.map(([, y]) => y))];
const rgb = (dye: number) => [(dye >> 16) / 255, ((dye >> 8) & 255) / 255, (dye & 255) / 255];

/** The places of a line that goes through its entries smoothly: more of them where it bends. */
function curved(at: readonly Pair[], closed: boolean): Pair[] {
  const count = at.length, most = Math.max(4, Math.min(8, Math.floor(72 / count))), out: Pair[] = [];
  const of = (i: number) => (closed ? at[(i + count) % count] : at[Math.min(count - 1, Math.max(0, i))]), way = (a: Pair, b: Pair): Pair => [b[0] - a[0], b[1] - a[1]];
  const bend = (d: Pair, e: Pair) => { const by = Math.hypot(...d) * Math.hypot(...e); return by ? Math.acos(Math.min(1, Math.max(-1, (d[0] * e[0] + d[1] * e[1]) / by))) : 0; };
  for (let i = 0; i < (closed ? count : count - 1); i++) {
    const [p, a, b, q] = [of(i - 1), of(i), of(i + 1), of(i + 2)], steps = Math.min(most, 1 + Math.ceil((bend(way(p, a), way(a, b)) + bend(way(a, b), way(b, q))) / 0.35));
    for (let k = 0; k < steps; k++) {
      const t = k / steps, t2 = t * t, t3 = t2 * t, on = (n: 0 | 1) => 0.5 * (2 * a[n] + (b[n] - p[n]) * t + (2 * p[n] - 5 * a[n] + 4 * b[n] - q[n]) * t2 + (3 * a[n] - p[n] - 3 * b[n] + q[n]) * t3);
      out.push([on(0), on(1)]);
    }
  }
  if (!closed) out.push(at[count - 1]);
  return out;
}

/** A stroke in numbers: its head, its places, and the box that it is within. */
interface Told { head: number[]; places: number[]; low: Pair; high: Pair; heavy: number; space: number; /** From which side it is seen: 1 the right, the top or the back, 2 the other, 0 both. */ side: number; near: number; deep: number }

/** `at` are the places of `stroke`, moved to where they are on what it is measured on, and `all` is the box of all that one without a place goes on. */
function told(stroke: Stroke, space: number, side: number, at: readonly (readonly number[])[], all: Box): Told {
  const { place, text, width, dye, made, raise, soft, strength, patchy, marks, ribs, fade, smooth, round } = stroke, closed = place === 'area' || place === 'ring';
  const given = place === 'line' || place === 'area' ? at.map(([x, y]): Pair => [x, y]) : [], path = smooth && given.length > 2 ? curved(given, closed) : given, places: number[] = [];
  let far = 0;
  (closed && path.length ? [...path, path[0]] : path).forEach(([x, y], i, all) => {
    if (i) far += Math.hypot(x - all[i - 1][0], y - all[i - 1][1]);
    places.push(x, y, far, 0);
  });
  const [mx, my, size = 0, degrees = 0] = place === 'whole' || path.length ? [0, 0] : at[0], long = place === 'ring' ? 2 * Math.PI * size : far;
  const lean = (degrees * Math.PI) / 180, wide = place === 'text' ? size * ((text.length * 6 - 1) / 7) : 0;
  // Two letters a place, each as its four upper rows and its three lower ones.
  if (place === 'text') for (let i = 0; i < text.length; i += 2) places.push(...[text[i], text[i + 1] ?? ' '].flatMap((letter) => {
    const rows = GLYPHS[LETTERS.indexOf(letter)] ?? [];
    return [[0, 4], [4, 7]].map(([a, b]) => rows.slice(a, b).reduce((sum, row) => sum * 32 + row, 0));
  }));
  // It is read by whoever looks from the side that it is painted from.
  const right = space === SPACE.side ? (side === 2 ? 1 : -1) : space === SPACE.front && side === 2 ? -1 : 1, up = space === SPACE.top && side === 1 ? -1 : 1, [near, deep] = stroke.between ?? [-1e5, 1e5];
  // A line may go once around its part, and then comes back to where it began as a ring does.
  const loop = closed || (space === SPACE.around && place === 'line' && at.every(([, y]) => y === at[0][1]) && Math.abs(long - all[2]) < 1);
  // Marks lie evenly: with room at both ends of what has some, or all the way around.
  let [apart, begin, most] = [0, 0, 0];
  if (marks) {
    const count = Math.max(1, Math.min(2000, marks.times || (loop ? Math.max(1, Math.round(long / marks.every)) : Math.floor(long / marks.every) + 1)));
    apart = loop ? long / count : marks.times ? (count > 1 ? long / (count - 1) : 1) : marks.every;
    begin = closed ? 0 : loop ? apart / 2 : count > 1 ? (long - apart * (count - 1)) / 2 : long / 2;
    most = count - 1;
  }
  const reach = Math.max(marks ? Math.max(marks.long, marks.wide) / 2 : (width ?? 0) / 2, 0) + soft / 2 + Math.min(14, Math.abs(raise) * 1.5) + 3;
  const [x0, y0, x1, y1] = boxOf(path.length ? path : [[mx, my]]), out = reach + (place === 'ring' || place === 'disc' ? size : 0);
  let [low, high]: Pair[] = place === 'whole' ? [[-1e5, -1e5], [1e5, 1e5]] : [[x0 - out, y0 - out], [x1 + out, y1 + out]];
  if (place === 'text') {
    const [c, s] = [Math.cos(lean), Math.sin(lean)], box = boxOf([[0, 0], [wide, 0], [0, size], [wide, size]].map(([x, y]) => [mx + (x * c - y * s) * right, my + (x * s + y * c) * up]));
    [low, high] = [[box[0] - 4, box[1] - 4], [box[2] + 4, box[3] + 4]];
  }
  // What it fades along: its line, or a way across the box it is in.
  let run = [0, 0, 0, 1];
  if (fade) {
    const angle = (fade.degrees * Math.PI) / 180, way = [Math.cos(angle), Math.sin(angle)];
    if (place === 'line' && !fade.degrees) run = [0, 0, 0, 1 / (long || 1)];
    else {
      const [x0, y0, x1, y1] = place === 'whole' ? all : [low[0] + reach, low[1] + reach, high[0] - reach, high[1] - reach], ends = [[x0, y0], [x1, y1], [x0, y1], [x1, y0]].map(([x, y]) => x * way[0] + y * way[1]);
      run = [way[0], way[1], Math.min(...ends), 1 / Math.max(1, Math.max(...ends) - Math.min(...ends))];
    }
  }
  // Bars that go all the way around do so evenly, also if they climb: there is a whole number of them on the way.
  let every = ribs?.[0] ?? 0, turn = ((ribs?.[2] ?? 0) * Math.PI) / 180;
  const about = place === 'ring' || (loop && place === 'line') ? long : place === 'whole' && space === SPACE.around ? all[2] : 0;
  if (every && about && Math.abs(Math.cos(turn)) > 1e-3) {
    const across = Math.max(1, Math.round((about * Math.abs(Math.cos(turn))) / every)) / about, along = Math.sin(turn) / every;
    turn = Math.atan2(along, across * Math.sign(Math.cos(turn)));
    every = 1 / Math.hypot(across, along);
  }
  const count = place === 'line' ? path.length - 1 : place === 'area' ? path.length : place === 'text' ? text.length : 0;
  const head = [
    KIND[place], space, count, side + (round ? 4 : 0) + (marks ? 8 : 0), ...low, ...high,
    width === undefined ? -1 : width / 2, raise, soft / 2, strength / 100, ...(dye === undefined ? [-1, 0, 0] : rgb(dye)), made ? MADE.indexOf(made) : -1,
    ...(place === 'text' ? [mx, my, size, lean] : marks ? [marks.long / 2, marks.wide / 2, apart, begin] : [mx, my, size, 0]), every, (ribs?.[1] ?? 0) / 2, turn, patchy / 100,
    ...(fade ? (fade.dye === undefined ? [0, 0, 0, 1] : [...rgb(fade.dye), 2]) : [0, 0, 0, 0]), ...run, near, deep, right, up,
  ];
  // Where a ring is that has marks is told by what is left over.
  if (marks) places.push(...(place === 'ring' ? [mx, my, size, most] : [most, 0, 0, 0]));
  return { head, places, low, high, heavy: 6 + count * (place === 'text' ? 0.3 : 1), space, side, near, deep };
}

/** What "around" goes around for a group: places that its middle goes through, and how far around it is there. One on the left side is the mirror of the one on the right. */
interface Axis { places: Place[]; girth: number; mirror: boolean; /** From where to where along it there is anything. */ from: number; to: number }
const minus = (a: Place, b: Place): Place => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: Place, b: Place): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const unit = (a: Place): Place => { const by = 1 / (Math.hypot(...a) || 1); return [a[0] * by, a[1] * by, a[2] * by]; };

/** How far around its axis a place is, from 0 to 1 with a quarter straight ahead and a half outward, how far along it, and how far from it. */
function around({ places, mirror }: Pick<Axis, 'places' | 'mirror'>, at: Place): [turn: number, along: number, off: number] {
  const p: Place = mirror && at[0] < 0 ? [-at[0], at[1], at[2]] : at;
  let best = 1e12, along = 0, off: Place = [0, 0, 1], way: Place = [0, 1, 0], sum = 0;
  for (let i = 1; i < places.length; i++) {
    const next = minus(places[i], places[i - 1]), long = Math.hypot(...next), from = minus(p, places[i - 1]);
    // Before its first place and after its last one it goes on straight.
    const t = Math.min(i === places.length - 1 ? 1e9 : long, Math.max(i === 1 ? -1e9 : 0, dot(from, next) / long)), aside = minus(from, next.map((n) => (n * t) / long) as Place), far = Math.hypot(...aside);
    if (far < best) [best, along, off, way] = [far, sum + t, aside, unit(next)];
    sum += long;
  }
  // Ahead, and to the right of that, across the axis.
  const ahead = unit([-way[0] * -way[2], -way[1] * -way[2], -1 - way[2] * -way[2]]), up = way[1] < 0 ? (way.map((n) => -n) as Place) : way;
  const right: Place = [ahead[1] * up[2] - ahead[2] * up[1], ahead[2] * up[0] - ahead[0] * up[2], ahead[0] * up[1] - ahead[1] * up[0]];
  return [(Math.atan2(dot(off, right), dot(off, ahead)) / (2 * Math.PI) + 1.25) % 1, along, best];
}

/** The axes of all groups. Arms go along the joints of the arm, and everything else straight up. */
function axesOf(groups: readonly Group[], joints: Joints, { place, group }: Painted): Axis[] {
  const at = (name: keyof Joints) => joints[name].map((n) => n * UNIT) as Place, arm = [at('shoulder'), at('elbow'), at('wrist')];
  const sums = groups.map(() => ({ z: 0, off: 0, count: 0 }));
  group.forEach((g, i) => { sums[g].z += place[i * 3 + 2]; sums[g].count++; });
  const axes = groups.map(({ moves, arms }, g): Axis => {
    const only = (what: With) => moves.length === 1 && moves[0] === what, z = sums[g].z / Math.max(1, sums[g].count), x = only('legs') ? at('knee')[0] : 0;
    return arms || only('arms') ? { places: arm, girth: 0, mirror: true, from: 1e9, to: -1e9 } : { places: [[x, 0, z], [x, 9000, z]], girth: 0, mirror: only('legs'), from: 1e9, to: -1e9 };
  });
  group.forEach((g, i) => {
    const axis = axes[g], [, along, off] = around(axis, [place[i * 3], place[i * 3 + 1], place[i * 3 + 2]]);
    sums[g].off += off;
    axis.from = Math.min(axis.from, along);
    axis.to = Math.max(axis.to, along);
  });
  axes.forEach((axis, g) => { axis.girth = Math.round(2 * Math.PI * Math.max(40, sums[g].off / Math.max(1, sums[g].count))); });
  return axes;
}

interface Corner { spot: Pair; at: Place; normal: Place; /** Around its group and along it. */ way: Pair }
const between = (a: Corner, b: Corner, t: number): Corner => {
  const of = <Of extends readonly number[]>(p: Of, q: Of): Of => p.map((n, i) => n + (q[i] - n) * t) as unknown as Of;
  return { spot: of(a.spot, b.spot), at: of(a.at, b.at), normal: of(a.normal, b.normal), way: of(a.way, b.way) };
};
type Four = [Corner, Corner, Corner, Corner];
/** Something flat to be painted. `by` is how many pixels a unit has there. */
interface Patch { four: Four; group: number; by: number }

/** The triangles of a mesh, and before them a little beyond every edge of theirs that is the end of a piece. */
function patches({ place, normal, group, laid: { spot, index } }: Painted, axes: readonly Axis[], cells: Cells): Patch[] {
  const rims: Patch[] = [], insides: Patch[] = [], shared = new Map<number, number>(), count = group.length;
  const key = (a: number, b: number) => Math.min(a, b) * count + Math.max(a, b), of = (from: Float32Array, i: number): Place => [from[i * 3], from[i * 3 + 1], from[i * 3 + 2]];
  for (let t = 0; t < index.length; t += 3) for (let k = 0; k < 3; k++) { const edge = key(index[t + k], index[t + ((k + 1) % 3)]); shared.set(edge, (shared.get(edge) ?? 0) + 1); }
  for (let t = 0; t < index.length; t += 3) {
    const three = [index[t], index[t + 1], index[t + 2]], at = three.map((i) => of(place, i)), flat = three.map((i): Pair => [spot[i * 2] * FINEST, spot[i * 2 + 1] * FINEST]);
    const [u, v] = [minus(at[1], at[0]), minus(at[2], at[0])], big = Math.hypot(u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]);
    const room = (flat[1][0] - flat[0][0]) * (flat[2][1] - flat[0][1]) - (flat[1][1] - flat[0][1]) * (flat[2][0] - flat[0][0]), own = group[three[0]], axis = axes[own];
    cells.fill(at[0], at[1], at[2]);
    if (big < 1e-6 || Math.abs(room) < 1e-9) continue;
    const by = Math.sqrt(Math.abs(room) / big), ways = at.map((p) => around(axis, p));
    // Where a triangle lies over the seam it goes on beyond it.
    for (const way of ways) way[0] -= Math.round(way[0] - ways[0][0]);
    const corner = (i: number, spot = flat[i]): Corner => ({ spot, at: at[i], normal: of(normal, three[i]), way: [ways[i][0] * axis.girth, ways[i][1]] });
    for (let a = 0; a < 3; a++) {
      const b = (a + 1) % 3;
      if (shared.get(key(three[a], three[b])) !== 1) continue;
      const [x, y] = [flat[b][0] - flat[a][0], flat[b][1] - flat[a][1]], out = RIM / (Math.hypot(x, y) || 1) * Math.sign(room), beyond = ([u, v]: Pair): Pair => [u + y * out, v - x * out];
      rims.push({ four: [corner(a), corner(b), corner(b, beyond(flat[b])), corner(a, beyond(flat[a]))], group: own, by });
    }
    insides.push({ four: [corner(0), corner(1), corner(2), corner(2)], group: own, by });
  }
  return [...rims, ...insides];
}

type Put = Told & { at: number; stroke: number };
const mirrored = (at: readonly (readonly number[])[]) => at.map(([x, ...rest]) => [-x, ...rest]);

/** All that there is to paint of a mesh whose points are of these groups. */
export function canvas(paint: readonly Stroke[], groups: readonly Group[], joints: Joints, mesh: Painted): Sheet {
  const cells = new Cells(mesh.place), axes = axesOf(groups, joints, mesh), table: number[] = [], room = ROW * ROWS * 4, corners: number[] = [], index: number[] = [], steps: Sheet['steps'] = [], used = new Set<number>(), lost = new Map<number, Sheet['lost'][number]>();
  let begun = 0, sum = 0;
  const known = new Map<string, Put[]>(), put = (stroke: number, key: string, make: () => Told[]): Put[] => {
    let all = known.get(key);
    if (!all) known.set(key, (all = make().flatMap((one) => {
      // The lists of the tiles need their room too.
      if (table.length + one.head.length + one.places.length > room * 0.6) { lost.set(stroke, { stroke }); return []; }
      const at = table.length / 4;
      table.push(...one.head, ...one.places);
      return { ...one, at, stroke };
    })));
    return all;
  };
  /** The box of all that a stroke is on, as it is seen from its side. */
  const whole = ({ on }: Stroke, space: 0 | 1 | 2): Box => {
    const [x, y] = SEEN[space], box: Box = [1e9, 1e9, -1e9, -1e9];
    mesh.group.forEach((g, i) => {
      if (on && !on.includes(g)) return;
      const [u, v] = [mesh.place[i * 3 + x], mesh.place[i * 3 + y]];
      [box[0], box[1], box[2], box[3]] = [Math.min(box[0], u), Math.min(box[1], v), Math.max(box[2], u), Math.max(box[3], v)];
    });
    return box;
  };
  /** Seen from a side a stroke is one and the same for all groups. */
  const seen = (stroke: Stroke, i: number): Put[] => put(i, `${i}`, () => {
    const { from, at, mirror, place, text, fade } = stroke, space = from === 'top' || from === 'bottom' ? SPACE.top : from === 'front' || from === 'back' ? SPACE.front : SPACE.side;
    const side = from === 'right' || from === 'top' || from === 'back' ? 1 : from === 'left' || from === 'bottom' || from === 'front' ? 2 : 0, all: Box = place === 'whole' && fade ? whole(stroke, space) : [0, 0, 0, 0];
    // What is written on both sides can be read on both, and is in the same place.
    if (place === 'text' && from === 'side') {
      const [[x, y, high, degrees]] = at, wide = high * ((text.length * 6 - 1) / 7), lean = (degrees * Math.PI) / 180;
      return [told(stroke, space, 1, at, all), told(stroke, space, 2, [[x - wide * Math.cos(lean), y + wide * Math.sin(lean), high, -degrees]], all)];
    }
    return [told(stroke, space, side, at, all), ...(mirror && space !== SPACE.side && place !== 'whole' ? [told(stroke, space, side, mirrored(at), all)] : [])];
  });
  /** Around its group it is told anew for each, and once more where it goes over the seam. */
  const rolled = (stroke: Stroke, i: number, g: number): Put[] => put(i, `${i} ${g}`, () => {
    const { girth, from, to } = axes[g], { place, at, mirror } = stroke, all: Box = [0, from, girth, to];
    if (place === 'whole') return [told(stroke, SPACE.around, 0, at, all)];
    const shape = (over: number, turned: boolean) => at.map(([u, ...rest]) => [((turned ? 100 - u : u) / 100 + over) * girth, ...rest]);
    return (mirror ? [false, true] : [false]).flatMap((turned) => [-1, 0, 1].map((over) => told(stroke, SPACE.around, 0, shape(over, turned), all))).filter(({ low, high }) => high[0] > girth * -0.5 && low[0] < girth * 1.5);
  });

  const dyes = groups.map(({ dye }) => rgb(dye)), own = groups.map((_, g) => paint.flatMap((stroke, i): Put[] => (stroke.on && !stroke.on.includes(g) ? [] : stroke.from === 'around' ? rolled(stroke, i, g) : seen(stroke, i))));
  // From where to where a tile goes: in x, y and z, then around its group and along it. It is worked out some ten thousand times.
  const least = new Float64Array(5), most = new Float64Array(5), list: number[] = [];
  const tile = (four: Four, group: number, by: number, pixels: number) => {
    least.fill(1e9);
    most.fill(-1e9);
    for (const { at, way } of four) for (let k = 0; k < 5; k++) {
      const n = k < 3 ? at[k] : way[k - 3];
      if (n < least[k]) least[k] = n;
      if (n > most[k]) most[k] = n;
    }
    let heavy = BASE;
    list.length = 0;
    for (const { at, low, high, space, heavy: more, side, near, deep, stroke } of own[group]) {
      const [x, y] = SEEN[space];
      if (low[0] > most[x] || high[0] < least[x] || low[1] > most[y] || high[1] < least[y]) continue;
      if (space !== SPACE.around) {
        // On the side that looks away from where it is painted from there is none.
        const towards = side === 1 ? 1 : -1;
        if (side && four[0].normal[space] * towards < 0.05 && four[1].normal[space] * towards < 0.05 && four[2].normal[space] * towards < 0.05 && four[3].normal[space] * towards < 0.05) continue;
        let [from, to] = [least[space], most[space]];
        // From both sides it is told how far to either side it goes.
        if (space === SPACE.side && !side) [from, to] = [from > 0 ? from : to < 0 ? -to : 0, Math.max(-from, to)];
        if (to < near || from > deep) continue;
      }
      if (heavy + more > HEAVY || table.length + list.length * 4 + 4 > room) {
        if (!lost.has(stroke)) lost.set(stroke, { stroke, group, at: [0, 1, 2].map((k) => (least[k] + most[k]) / 2) as unknown as Place });
        continue;
      }
      heavy += more;
      used.add(stroke);
      list.push(at);
    }
    const start = table.length / 4, first = corners.length / WIDE, { made } = groups[group], [red, green, blue] = dyes[group];
    for (const at of list) table.push(at, 0, 0, 0);
    for (const { spot, at, normal, way } of four) {
      corners.push(spot[0] / FINEST, spot[1] / FINEST, start, list.length, at[0], at[1], at[2], normal[0], normal[1], normal[2], way[0], way[1], red, green, blue, MADE.indexOf(made), by / FINEST);
    }
    index.push(first, first + 1, first + 2);
    // The last two corners of a triangle are one.
    if (four[2] !== four[3]) index.push(first, first + 2, first + 3);
    sum += (heavy * pixels) / 1000;
    if (sum > STEP) {
      steps.push([begun, index.length - begun, sum]);
      [begun, sum] = [index.length, 0];
    }
  };
  for (const { four: [a, b, c, d], group, by } of patches(mesh, axes, cells)) {
    const size = ({ spot: [x, y] }: Corner, { spot: [u, v] }: Corner) => Math.hypot(u - x, v - y), wide = Math.max(size(a, b), size(d, c)), high = Math.max(size(a, d), size(b, c));
    const [n, m] = [wide, high].map((long) => Math.min(24, Math.max(1, Math.ceil(long / TILE)))), at = (s: number, t: number) => between(between(a, b, s), between(d, c, s), t);
    for (let y = 0; y < m; y++) for (let x = 0; x < n; x++) tile(n * m === 1 ? [a, b, c, d] : [at(x / n, y / m), at((x + 1) / n, y / m), at((x + 1) / n, (y + 1) / m), at(x / n, (y + 1) / m)], group, by, (wide * high) / (n * m));
  }
  if (index.length > begun) steps.push([begun, index.length - begun, sum]);
  return {
    corners: Float32Array.from(corners), index: Uint32Array.from(index), steps, table: Float32Array.from(table), cells: cells.has, low: cells.low, size: cells.size, lost: [...lost.values()],
    missed: [...paint.keys()].filter((i) => !used.has(i) && !lost.has(i)),
  };
}
