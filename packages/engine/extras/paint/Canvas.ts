// What the painter (./Painter) gets of an avatar or a mount: what there is of it, laid out flat and cut into small tiles, and a table that says which
// strokes come to each of them. All the strokes of everybody are numbers in such a table, so that one shader paints everybody. Where each tile lies and
// what is around a part is said by whoever has the mesh (../sculpt/SculptCanvas, ../avatar/MountCanvas). It is worked out beside the page (./Crew).
//
// WHAT IT CAN COST is held here, whatever a stranger wrote. A tile is `TILE` pixels wide at the most, gets the strokes that touch it and no others, and no
// more than `HEAVY` steps of work for each of its pixels: what comes after that is left off there. All of it is cut into steps of about `STEP`, of which a
// page does as many in a picture as its graphics card can take (./Pictures).
import type { Cells, Place } from './Cells';
import { LETTERS, MADE, type Made, type Pair, type Stroke } from './Strokes';

/** How many pixels wide what is painted is at the most. What is said here of pixels is of one so wide. */
export const FINEST = 1024;
/** How wide a tile is at the most. */
export const TILE = 56;
/** How much work there may be for one pixel, in segments of a line, and how much is in one step, in thousands of those. */
const HEAVY = 420, STEP = 1500, BASE = 30, EDGED = 24;
/** The table has `ROWS` rows of `ROW` places, of four numbers each. */
export const ROW = 256, ROWS = 192;
/** Up to so much of it is for the strokes, and up to so much for them and the lists of the tiles. What is left is for what the tiles are of, which has no limit but that of the mesh. */
const TOLD = 0.6, LISTED = 0.8;

/** What a stroke is measured on: from the side, from above, from the front, or around its part. */
export const SPACE = { side: 0, top: 1, front: 2, around: 3 } as const;
export const KIND = { whole: 0, line: 1, area: 2, ring: 3, disc: 4, text: 5 } as const;
/** How many places of the table the numbers of a stroke take before its own places come. */
export const HEAD = 9;
/** Which numbers a place on each of these is: of x, y and z, and after them of how far around its part and along it. */
export const SEEN = [[2, 1], [0, 2], [0, 1], [3, 4]] as const;
/** What each corner of a tile says, and how many numbers that takes: `at` ends in where the table says what it is a tile of, `way` in where it is on its piece, and `off` is how far it is from each side of its cell. */
export const SAYS = [['uv', 2], ['list', 2], ['place', 4], ['facing', 3], ['way', 4], ['off', 4], ['fine', 2]] as const;
export const WIDE = SAYS.reduce((sum, [, count]) => sum + count, 0);

/** Five wide and seven high, a number for each row from the top. */
const GLYPHS = [
  'ehjlphe 4c4444e eh168gv u11e11u 26aiv22 vgu11he 68guhhe v124888 ehhehhe ehhf12c ehhvhhh uhhuhhu ehggghe uhhhhhu vgguggv',
  'vgguggg ehgnhhf hhhvhhh e44444e 72222ic hikokih ggggggv hrllhhh hpljhhh ehhhhhe uhhuggg ehhhlid uhhukih fgge11u v444444',
  'hhhhhhe hhhhha4 hhhllla hha4ahh hha4444 v1248gv 000e000 044v440 00000cc 112448g 4444404 eh12404 0cc0cc0 aavavaa 0000000',
].join(' ').split(' ').map((rows) => [...rows].map((row) => parseInt(row, 32)));

/** What there is to paint, and what is where, for the shade. */
export interface Sheet {
  /** The corners of all tiles, with `WIDE` numbers each, and which of them make a triangle. */
  corners: Float32Array;
  index: Uint32Array;
  /** Where each step begins in the index, how much of it there is to it, and how much work that is. */
  steps: [from: number, count: number, work: number][];
  /** All the strokes, and for each tile which of them come to it. */
  table: Float32Array;
  /** What is where, if it is not flat. */
  cells?: Uint8Array;
  low: Place;
  size: number;
  order: Place;
  /** How much its edges are worn and how dusty it is, from 0 to 1. */
  wear: number;
  dust: number;
  /** The strokes that were left out somewhere, because too many lie on top of each other there: which from 0, on which group, where first, and on how many tiles. Without a group there was no room for one at all. */
  lost: { stroke: number; group?: number; at?: Place; tiles: number }[];
  /** Those that are on nothing that is there, from 0. */
  missed: number[];
}

export type Box = [left: number, low: number, right: number, high: number];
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
/** One that is in the table: where, and which it is. */
export type Put = Told & { at: number; stroke: number };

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

/** `spot` is where it is on the picture, in pixels, `way` how far around its part and along it, `piece` where on its own piece and `off` how far from each side of its cell. */
export interface Corner { spot: Pair; at: Place; normal: Place; way: Pair; piece: Pair; off: readonly [number, number, number, number] }
/** What a tile is a tile of. `edge` is there of what falls off at its sides: by how much at each of the four, how far the edges reach in, and where the table has the outline that it ends at instead (`outline`). */
export interface Thing { dye: number; made: Made; turns?: boolean; edge?: { falls: readonly number[]; soft: number; rim?: number } }

const mirrored = (at: readonly (readonly number[])[]) => at.map(([x, ...rest]) => [-x, ...rest]);

export class Canvas {
  readonly #paint: readonly Stroke[];
  readonly #place: ArrayLike<number>;
  readonly #group: ArrayLike<number>;
  readonly #table: number[] = [];
  readonly #room = ROW * ROWS * 4;
  readonly #corners: number[] = [];
  readonly #index: number[] = [];
  readonly #steps: Sheet['steps'] = [];
  readonly #known = new Map<string, Put[]>();
  readonly #used = new Set<number>();
  readonly #lost = new Map<number, Sheet['lost'][number]>();
  #begun = 0;
  #sum = 0;
  // From where to where a tile goes: in x, y and z, then around its part and along it. It is worked out some ten thousand times.
  readonly #least = new Float64Array(5);
  readonly #most = new Float64Array(5);
  readonly #list: number[] = [];

  /** `place` are the points of what is painted, and `group` is the group that each is of. */
  constructor(paint: readonly Stroke[], place: ArrayLike<number>, group: ArrayLike<number>) {
    this.#paint = paint;
    this.#place = place;
    this.#group = group;
  }

  #write(...numbers: number[]): number {
    const at = this.#table.length / 4;
    for (const number of numbers) this.#table.push(number);
    return at;
  }
  /** Says what the tiles are of that come next, and gives where the table has it. */
  thing({ dye, made, turns, edge }: Thing): number {
    return this.#write(...rgb(dye), MADE.indexOf(made), edge?.soft ?? 0, edge?.rim ?? -1, turns ? 1 : 0, 0, ...(edge?.falls ?? [0, 0, 0, 0]));
  }
  /** Has an outline be in the table, around whatever is `thing` with it, or gives nothing if there is no room. */
  outline(places: readonly Pair[]): number | undefined {
    if (this.#table.length + places.length * 4 + 8 > this.#room * TOLD) return;
    return this.#write(places.length, 0, 0, 0, ...[...places, places[0]].flatMap(([x, y]) => [x, y, 0, 0]));
  }

  #put(stroke: number, key: string, make: () => Told[]): Put[] {
    let all = this.#known.get(key);
    if (!all) this.#known.set(key, (all = make().flatMap((one) => {
      if (this.#table.length + one.head.length + one.places.length > this.#room * TOLD) {
        this.#lose(stroke);
        return [];
      }
      return { ...one, at: this.#write(...one.head, ...one.places), stroke };
    })));
    return all;
  }
  #lose(stroke: number, group?: number): void {
    const known = this.#lost.get(stroke), [x, y, z] = [0, 1, 2].map((k) => (this.#least[k] + this.#most[k]) / 2);
    if (known) known.tiles++;
    else this.#lost.set(stroke, group === undefined ? { stroke, tiles: 0 } : { stroke, group, at: [x, y, z], tiles: 1 });
  }

  /** The box of all that a stroke is on, as it is seen from its side. */
  #whole({ on }: Stroke, space: 0 | 1 | 2): Box {
    const [x, y] = SEEN[space], box: Box = [1e9, 1e9, -1e9, -1e9];
    for (let i = 0; i < this.#group.length; i++) {
      if (on && !on.includes(this.#group[i])) continue;
      const [u, v] = [this.#place[i * 3 + x], this.#place[i * 3 + y]];
      [box[0], box[1], box[2], box[3]] = [Math.min(box[0], u), Math.min(box[1], v), Math.max(box[2], u), Math.max(box[3], v)];
    }
    return box;
  }
  /** The stroke `i` as it is seen from its side: it is one and the same for all groups. */
  seen(i: number): Put[] {
    return this.#put(i, `${i}`, () => {
      const stroke = this.#paint[i], { from, at, mirror, place, text, fade } = stroke, space = from === 'top' || from === 'bottom' ? SPACE.top : from === 'front' || from === 'back' ? SPACE.front : SPACE.side;
      const side = from === 'right' || from === 'top' || from === 'back' ? 1 : from === 'left' || from === 'bottom' || from === 'front' ? 2 : 0, all: Box = place === 'whole' && fade ? this.#whole(stroke, space) : [0, 0, 0, 0];
      // What is written on both sides can be read on both, and is in the same place.
      if (place === 'text' && from === 'side') {
        const [[x, y, high, degrees]] = at, wide = high * ((text.length * 6 - 1) / 7), lean = (degrees * Math.PI) / 180;
        return [told(stroke, space, 1, at, all), told(stroke, space, 2, [[x - wide * Math.cos(lean), y + wide * Math.sin(lean), high, -degrees]], all)];
      }
      return [told(stroke, space, side, at, all), ...(mirror && space !== SPACE.side && place !== 'whole' ? [told(stroke, space, side, mirrored(at), all)] : [])];
    });
  }
  /**
   * The stroke `i` as it goes around the part `which`, whose box is `all`: `moved` says where one of its places is there, from how far around it is, from 0
   * to 1, and how far along. If the part is closed it is told once more on each side of the seam, as far as there is anything of it between `from` and `to`.
   */
  around(i: number, which: number, all: Box, moved: (around: number, along: number) => Pair, closed = true, [from, to]: Pair = [0, all[2]]): Put[] {
    return this.#put(i, `${i} ${which}`, () => {
      const stroke = this.#paint[i], { place, at, mirror } = stroke;
      if (place === 'whole') return [told(stroke, SPACE.around, 0, at, all)];
      return (mirror ? [false, true] : [false]).flatMap((turned) => (closed ? [-1, 0, 1] : [0]).map((over) => told(stroke, SPACE.around, 0, at.map(([u, v, ...rest]) => { const [x, y] = moved((turned ? 100 - u : u) / 100, v); return [x + over * all[2], y, ...rest]; }), all)))
        .filter(({ low, high }) => high[0] > from && low[0] < to);
    });
  }

  /**
   * A tile, which is flat, or comes in two flat parts. `thing` is where the table has what it is of, `strokes` are all that may come to it, `fine` is how many
   * pixels a unit has there, across and up, and `pixels` how many it covers. One that is `edged` ends at an outline.
   */
  tile(parts: readonly (readonly Corner[])[], thing: number, group: number, strokes: readonly Put[], fine: Pair, pixels: number, edged = false): void {
    const least = this.#least, most = this.#most, list = this.#list, table = this.#table;
    least.fill(1e9);
    most.fill(-1e9);
    for (const part of parts) for (const { at, way } of part) for (let k = 0; k < 5; k++) {
      const n = k < 3 ? at[k] : way[k - 3];
      if (n < least[k]) least[k] = n;
      if (n > most[k]) most[k] = n;
    }
    let heavy = edged ? BASE + EDGED : BASE;
    list.length = 0;
    for (const { at, low, high, space, heavy: more, side, near, deep, stroke } of strokes) {
      const [x, y] = SEEN[space];
      if (low[0] > most[x] || high[0] < least[x] || low[1] > most[y] || high[1] < least[y]) continue;
      if (space !== SPACE.around) {
        // On the side that looks away from where it is painted from there is none.
        if (side && !faces(parts, space, side === 1 ? 1 : -1)) continue;
        let [from, to] = [least[space], most[space]];
        // From both sides it is told how far to either side it goes.
        if (space === SPACE.side && !side) [from, to] = [from > 0 ? from : to < 0 ? -to : 0, Math.max(-from, to)];
        if (to < near || from > deep) continue;
      }
      if (heavy + more > HEAVY || table.length + list.length + 4 > this.#room * LISTED) {
        this.#lose(stroke, group);
        continue;
      }
      heavy += more;
      this.#used.add(stroke);
      list.push(at);
    }
    // Four of the list in each place.
    const start = table.length / 4, corners = this.#corners, index = this.#index;
    for (const at of list) table.push(at);
    while (table.length % 4) table.push(0);
    let first = corners.length / WIDE;
    for (const part of parts) {
      for (const { spot, at, normal, way, piece, off } of part) {
        corners.push(spot[0] / FINEST, spot[1] / FINEST, start, list.length, at[0], at[1], at[2], thing, normal[0], normal[1], normal[2], way[0], way[1], piece[0], piece[1], off[0], off[1], off[2], off[3], fine[0] / FINEST, fine[1] / FINEST);
      }
      for (let k = 2; k < part.length; k++) index.push(first, first + k - 1, first + k);
      first += part.length;
    }
    this.#sum += (heavy * pixels) / 1000;
    if (this.#sum > STEP) this.#step();
  }
  #step(): void {
    this.#steps.push([this.#begun, this.#index.length - this.#begun, this.#sum]);
    [this.#begun, this.#sum] = [this.#index.length, 0];
  }

  /** All of it, once the last tile is there. What is flat has no `cells`. */
  sheet(cells?: Cells, wear = 0, dust = 0): Sheet {
    const { has, low, size, order } = cells ?? { has: undefined, low: [0, 0, 0] as Place, size: 1, order: [0, 1, 2] as Place };
    if (this.#index.length > this.#begun) this.#step();
    return {
      corners: Float32Array.from(this.#corners), index: Uint32Array.from(this.#index), steps: this.#steps, table: Float32Array.from(this.#table), cells: has, low, size, order, wear, dust, lost: [...this.#lost.values()],
      missed: [...this.#paint.keys()].filter((i) => !this.#used.has(i) && !this.#lost.has(i)),
    };
  }
}

const faces = (parts: readonly (readonly Corner[])[], space: number, towards: number): boolean => {
  for (const part of parts) for (const { normal } of part) if (normal[space] * towards >= 0.05) return true;
  return false;
};
