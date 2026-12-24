// The country around the city: the level ground that the city stands on, hills that begin at its edge, and mountains that they grow into, under the moon that lights the street.
// It is one real landscape. `raiseCountry` raises ranges out of a plain and has rivers cut them, `shadows` finds what the moon does not reach, and
// ./relief has the ground of the street rise and fall by it, so whoever rides towards a mountain gets there. No three.js here: the page has it worked out
// off its own thread, once.
//
// It is never sent, so every page has to raise the same one. Which way water runs hangs on the last digit of a height, so what comes before that is made
// of sums, products, quotients and square roots alone, which come out alike in every browser. The hills, which are laid upon the rest when it is done, may differ in the last digit.
//
// What is seen of it from far off is also painted, by `bakeLand`: it walks outwards from the eye in every direction, step by step, and paints whatever rises over
// what it has already seen. The loading screen shows that, and the black ground and the glass of the street mirror it. What makes mountains large is what makes far mountains large:
// slopes with smaller slopes in them down to a pixel, one range behind the other and each paler than the one before it, some of them in the shadow of clouds, and
// feet that are gone in the haze that the street ends in. They are kept nearly as dark as the ground, so that the lights of the street stay the brightest there is.
import { MOON } from '../light/lightGrid';

/** How many cells the country has along each side, how wide one is, in metres, and how long a side is. It goes on over its edge from the other side. The middle of the world is in the middle. */
export const CELLS = 1024, CELL = 16, SPAN = CELLS * CELL;
/** The same much coarser: how high the land is by and large, which is what is built goes by (./relief). */
export const BROAD = 128, BROAD_CELL = SPAN / BROAD;
/** For squares of so many metres, and for four of them, and so on, how low and how high the land gets in each (`Country.ranges`). */
export const RANGE = 256, RANGES = 4;

/** It is worked out as mountains four times as large would be: how many kilometres that is along each side, and what a kilometre of it is in metres of the country. */
const LARGE = 68, METRES = SPAN / LARGE;
/** How fast rivers cut (`erode`), how much time a step of it is, in which the ground rises by at most about a kilometre each, and how steep rock can stand. */
const WEARS = 1.5, PASSED = 0.35, STANDS = 0.62;

/** The city is the four districts around the middle of the world: so many metres each way. It is level, and at its edge the hills begin, which are as high as elsewhere so many metres from the middle. */
export const CITY = 256;
const HILLS = [268, 520] as const;
/** So many metres from the city the ground rises as fast as anywhere, out of which the rivers cut the mountains, and near by it rises by so much more than it would by itself, so that they lie around the city on all sides. */
const MOUNTAINS = 2600, AROUND = 0.8, NEARLY = [4500, 1200] as const;

/** From where to where the walk of `bakeLand` goes, in metres, and how much farther out each step of it is than the one before, but no less than so many metres. */
const NEAREST = 300, FARTHEST = 8600, FURTHER = 1.0055, STEP = 6;

/** How what is seen of the land is painted, here and by the ground itself (./ground). Lengths are in metres, and colours as they are shown. */
export const LOOK = {
  /** Rock and snow under the full light of the moon, and what is level enough to be black glass still, as it looks from afar. */
  rock: [34, 45, 66], snow: [100, 126, 170], glass: [13, 18, 27],
  /** How high the snow begins, and how much of the light of the moon there is in the shadow. */
  snowy: 320, shadow: 0.13,
  /** How steep the land is where the glass ends and rock begins, as the rise over the length, and how high there is nothing but rock. */
  steep: [0.3, 0.5], high: [70, 170],
  /** The air before the mountains: after how many metres it hides most of them, from where on, and its colour. */
  airy: 12500, clear: 1700, air: [17, 30, 47],
  /** How high the mist is, how much of what is behind it a metre of it hides on the ground, and how high over the horizon the haze of the street reaches up, in radians. */
  mist: 38.5, thick: 0.00091, feet: 0.02,
  /** That haze lies low: after how many metres that the eye is higher there is about a third of it left. */
  low: 110,
  /** The slopes count for more than they are: from so far off one would see little of the relief. */
  steeper: 1.5,
  /** How many times as small the smallest shapes are as those of the relief, how steep they are against them, and after how many metres they begin to run together. */
  finer: 2.7, rough: 0.4, softer: 1930,
  /** How much light comes from the other side of the sky, where the Milky Way is: so little that it only gives shape to what the moon does not reach. */
  fill: 0.11,
} as const;
/** A square of the country that is nothing but mountains: where it begins along x and z and how wide it is, in metres. Rock right before the eye is this, made small (./ground). */
export const RUGGED = [2560, -5120, 3072] as const;
/** The crags of the ridges are the mountains once more, so many times as small, and so much of them. */
const CRAGS = 2, CRAGGY = 0.42;

/** The clouds before the moon, whose shadows lie on the land: how many of them there are to a side of it, against how much of its light they keep off at most. */
const CLOUDS = [[7, 1], [15, 0.5], [31, 0.25]] as const, CLOUDED = 0.4, COVER = 128;
/** The light on the mountains comes from where the moon is, but from lower. */
export const LOW = (() => { const y = 0.42, flat = Math.sqrt(1 - y * y) / Math.sqrt(MOON[0] * MOON[0] + MOON[2] * MOON[2]); return [MOON[0] * flat, y, MOON[2] * flat] as const; })();
/** Where the weak light comes from that is on the other side of it (`LOOK.fill`). */
export const FILL = [-LOW[0] * 0.8, 0.5, -LOW[2] * 0.8] as const;

/** What there is to know of the country. */
export interface Country {
  /** How high each cell is, in metres, those with the lowest z first. */
  high: Float32Array<ArrayBuffer>;
  /** The same for squares of `BROAD_CELL` metres, on average. */
  broad: Float32Array<ArrayBuffer>;
  /** How low and how high each square of `RANGE` metres gets, in turn, and after them the same for squares twice as wide, `RANGES` times in all. */
  ranges: Float32Array<ArrayBuffer>;
  /** What the graphics card gets, as four half floats for each cell: how high it is, how steep along x and z, and how much of the light of the moon it has, from 0 to 1. */
  shown: Uint16Array<ArrayBuffer>;
}

const clamp = (x: number) => Math.min(1, Math.max(0, x));
const smooth = (x: number, low: number, high: number) => { const t = clamp((x - low) / (high - low)); return t * t * (3 - 2 * t); };

/** What is seen of the land: `width` columns from the x axis towards the z axis all the way round, and `height` rows up from the horizon. */
export interface Land {
  width: number;
  height: number;
  /** For each column its rows from below: red, green and blue as they are shown, and how much of the sky it hides, from 0 to 255. */
  pixels: Uint8ClampedArray<ArrayBuffer>;
}

/** Smooth noise from -1 to 1 on a grid of `side`, its hills `n` to a side. */
function noise(side: number, scales: readonly (readonly [n: number, strength: number])[], random: () => number): Float32Array<ArrayBuffer> {
  const field = new Float32Array(side * side);
  for (const [n, strength] of scales) {
    const lattice = Float32Array.from({ length: n * n }, () => random() * 2 - 1);
    for (let z = 0; z < side; z++) {
      const v = z * n / side, a = Math.floor(v) * n, b = (a + n) % (n * n), t = smooth(v % 1, 0, 1);
      for (let x = 0; x < side; x++) {
        const u = x * n / side, i = Math.floor(u), k = (i + 1) % n, s = smooth(u % 1, 0, 1);
        field[z * side + x] += strength * ((lattice[a + i] * (1 - s) + lattice[a + k] * s) * (1 - t) + (lattice[b + i] * (1 - s) + lattice[b + k] * s) * t);
      }
    }
  }
  return field;
}

/** The same grid with twice as many cells along each side. */
function finer(field: Float32Array, side: number): Float32Array<ArrayBuffer> {
  const twice = side * 2, out = new Float32Array(twice * twice), row = new Float32Array(side);
  for (let z = 0; z < twice; z++) {
    const a = (z >> 1) * side, b = ((z >> 1) + (z & 1 ? 1 : side - 1)) % side * side, to = z * twice;
    for (let i = 0; i < side; i++) row[i] = field[a + i] * 0.75 + field[b + i] * 0.25;
    for (let i = 0; i < side; i++) {
      const here = row[i] * 0.75;
      out[to + 2 * i] = here + row[(i || side) - 1] * 0.25;
      out[to + 2 * i + 1] = here + row[i + 1 < side ? i + 1 : 0] * 0.25;
    }
  }
  return out;
}

/**
 * Has rivers cut the land for a while: each cell drains to its lowest neighbour, and is worn down the faster the steeper that
 * is and the more land drains through it. Going up every river from its mouth, a cell is worked out from the one below
 * it, which already is as it will be, so a step may be as long as one likes (Braun and Willett, 2013). Where it would get steeper than
 * rock can stand it slides. `lift` is how fast the ground rises, and where it does not, the plain is.
 */
function erode(land: Float32Array, lift: Float32Array, rock: Float32Array, side: number, times: number): void {
  const cells = side * side, long = LARGE / side, mask = side - 1, diagonal = Math.SQRT1_2;
  const below = new Int32Array(cells), area = new Float32Array(cells);
  /** How many neighbours drain into each cell that have not been gone through yet, and the cells in the order in which that is none. */
  const waits = new Uint8Array(cells), order = new Int32Array(cells);
  let rises = 0;
  const rising = new Int32Array(cells);
  for (let i = 0; i < cells; i++) {
    if (lift[i] > 0) rising[rises++] = i;
    else land[i] = 0;
  }
  for (let time = 0; time < times; time++) {
    waits.fill(0);
    area.fill(long * long);
    for (let n = 0; n < rises; n++) {
      const i = rising[n], x = i & mask, here = i - x, up = (here - side) & (cells - 1), down = (here + side) & (cells - 1), w = (x - 1) & mask, e = (x + 1) & mask, tall = land[i];
      let to = i, most = 0, drop = tall - land[up + x];
      if (drop > most) { most = drop; to = up + x; }
      if ((drop = tall - land[down + x]) > most) { most = drop; to = down + x; }
      if ((drop = tall - land[here + w]) > most) { most = drop; to = here + w; }
      if ((drop = tall - land[here + e]) > most) { most = drop; to = here + e; }
      if ((drop = (tall - land[up + w]) * diagonal) > most) { most = drop; to = up + w; }
      if ((drop = (tall - land[up + e]) * diagonal) > most) { most = drop; to = up + e; }
      if ((drop = (tall - land[down + w]) * diagonal) > most) { most = drop; to = down + w; }
      if ((drop = (tall - land[down + e]) * diagonal) > most) { most = drop; to = down + e; }
      below[i] = to;
      if (to !== i) waits[to]++;
    }
    // Down every river from its springs, to know how much land drains through each cell.
    let count = 0;
    for (let n = 0; n < rises; n++) if (!waits[rising[n]]) order[count++] = rising[n];
    for (let k = 0; k < count; k++) {
      const i = order[k], to = below[i];
      if (to === i) continue;
      area[to] += area[i];
      if (!--waits[to] && lift[to] > 0) order[count++] = to;
    }
    // And up again, each cell after the one that it drains to.
    for (let k = count - 1; k >= 0; k--) {
      const i = order[k], to = below[i], grown = land[i] + lift[i] * PASSED;
      if (to === i) {
        land[i] = grown;
        continue;
      }
      const away = ((to ^ i) & mask) && ((to & -side) !== (i & -side)) ? long / diagonal : long;
      const wears = WEARS * PASSED * Math.sqrt(area[i]) / away;
      land[i] = Math.min((grown + wears * land[to]) / (1 + wears), land[to] + STANDS * rock[i] * away);
    }
  }
}

/** The mountains, in the kilometres that they are worked out in. */
function mountains(random: () => number): Float32Array<ArrayBuffer> {
  let side = 128;
  const lifts = noise(side, [[4, 0.7], [7, 0.55], [13, 0.4], [29, 0.2]], random);
  for (let z = 0; z < side; z++) {
    for (let x = 0; x < side; x++) {
      const at = z * side + x, [dx, dz] = [x, z].map((n) => (n + 0.5 - side / 2) * SPAN / side);
      const out = beyond(dx, dz), part = clamp(out / MOUNTAINS);
      lifts[at] = (0.4 + AROUND * smooth(out, ...NEARLY) + lifts[at] * 1.15) * part * (0.28 + part * (0.5 + part * 0.22)) - 0.03 * clamp(0.4 + part * 3);
    }
  }
  // What there is before the rivers find their ways is as low as the ground rises slowly, or it would be left standing in the plains.
  let land = noise(side, [[16, 0.05], [37, 0.04], [64, 0.03]], random).map((n, i) => n * smooth(lifts[i], 0, 0.3)), lift = lifts, rock = noise(side, [[9, 0.3], [23, 0.35], [51, 0.4]], random).map((n) => 1 + n);
  // The ranges and their valleys are found on a coarse grid, and each finer one adds what is smaller.
  for (const times of [30, 8, 3, 1]) {
    erode(land, lift, rock, side, times);
    if (side === CELLS) break;
    [land, lift, rock] = [finer(land, side), finer(lift, side), finer(rock, side)];
    side *= 2;
    for (let i = 0; i < land.length; i++) {
      if (lift[i] <= 0) continue;
      // Two numbers out of one: what is behind the point after seven times it is another.
      const one = random() - 0.5, other = one * 7 - Math.round(one * 7);
      rock[i] = Math.max(0.2, rock[i] + one * 0.4);
      land[i] *= 1 + other * 0.05;
    }
  }
  // Rounded off a little: water runs in eight directions here, and one would see it.
  const round = new Float32Array(land.length), all = land.length - 1;
  for (let i = 0; i <= all; i++) round[i] = land[i] * 0.5 + (land[i - side & all] + land[i + side & all] + land[i - 1 & all] + land[i + 1 & all]) * 0.125;
  return round;
}

/** How rocky a place is that is so steep and so high, from 0 to 1. */
const rocky = (steep: number, high: number) => Math.max(smooth(steep, ...LOOK.steep), smooth(high, ...LOOK.high));

/** Gives the ridges their crags, which no river cuts: without them they would be round. */
function craggy(high: Float32Array): Float32Array<ArrayBuffer> {
  const mask = CELLS - 1, out = new Float32Array(high.length), wide = 8;
  for (let k = 0; k < CELLS; k++) for (let i = 0; i < CELLS; i++) {
    const at = k * CELLS + i, x = (high[k * CELLS + (i + 1 & mask)] - high[k * CELLS + (i - 1 & mask)]) / (2 * CELL), z = (high[(k + 1 & mask) * CELLS + i] - high[(k - 1 & mask) * CELLS + i]) / (2 * CELL);
    out[at] = high[at];
    const rock = rocky(Math.sqrt(x * x + z * z), high[at]);
    if (!rock) continue;
    // What is small of it is what it has more or less than the land around has.
    const a = i * CRAGS, b = k * CRAGS, of = (n: number, m: number) => high[(b + m & mask) * CELLS + (a + n & mask)];
    out[at] += rock * CRAGGY * (of(0, 0) - (of(wide, 0) + of(-wide, 0) + of(0, wide) + of(0, -wide)) / 4) / CRAGS;
  }
  return out;
}

/** Ways to go, evenly all around: x and z in turn. */
const WAYS = Float64Array.from({ length: 2048 }, (_, n) => (n & 1 ? Math.sin : Math.cos)((n >> 1) / 1024 * 2 * Math.PI));

/** Smooth noise around 0, at most about 0.8 either way, without a direction of its own. `n` says which. */
function rolling(x: number, z: number, n: number): number {
  const i = Math.floor(x), k = Math.floor(z), u = x - i, v = z - k;
  const corner = (a: number, b: number) => {
    let h = Math.imul(i + a, 374761393) + Math.imul(k + b, 668265263) + Math.imul(n, 2147483647) | 0;
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    h = (h ^ h >>> 16) >>> 22 << 1;
    return WAYS[h] * (u - a) + WAYS[h + 1] * (v - b);
  };
  const s = u * u * u * (u * (u * 6 - 15) + 10), t = v * v * v * (v * (v * 6 - 15) + 10);
  const a = corner(0, 0), b = corner(1, 0), c = corner(0, 1), d = corner(1, 1);
  return a + (b - a) * s + (c - a) * t + (a - b - c + d) * s * t;
}

/** How high the hills are at a place, in metres: long backs, laid askew to the avenues, with hollows between them. Nothing smaller: the land is a mirror, and what it shows would be torn. */
export function hills(x: number, z: number): number {
  const along = x * 0.82 + z * 0.57, across = z * 0.82 - x * 0.57;
  const long = rolling(along / 640, across / 350, 1), middle = rolling(along / 280, across / 175, 2);
  const back = 1 - Math.sqrt(middle * middle + 0.03) * 2;
  return 6 + long * 64 + back * 16 * (0.7 + long);
}

/** How far a place is outside the city, in metres. */
const beyond = (x: number, z: number) => { const [dx, dz] = [x, z].map((n) => Math.max(0, Math.abs(n) - CITY)); return Math.sqrt(dx * dx + dz * dz); };

/** How much of the moon each cell sees over the ridges between them, from 0 to 1. It goes from the side of the moon to the other, so each cell needs to ask only the two before it. */
function shadows(field: Float32Array): Float32Array {
  const lit = new Float32Array(field.length).fill(1), over = new Float32Array(field.length), mask = CELLS - 1;
  // The moon stands more along x than along z.
  const step = Math.sign(LOW[0]), aside = LOW[2] / Math.abs(LOW[0]), low = Math.floor(aside), share = aside - low, falls = CELL * LOW[1] / Math.abs(LOW[0]);
  for (let n = 1; n < CELLS; n++) {
    const x = step > 0 ? CELLS - 1 - n : n;
    for (let z = 0; z < CELLS; z++) {
      const a = ((z + low) & mask) * CELLS + x + step, b = ((z + low + 1) & mask) * CELLS + x + step, at = z * CELLS + x;
      over[at] = Math.max(field[a], over[a]) * (1 - share) + Math.max(field[b], over[b]) * share - falls;
      lit[at] = smooth(field[at] - over[at], -7, 10);
    }
  }
  return lit;
}

const FLOAT = new Float32Array(1), BITS = new Uint32Array(FLOAT.buffer);
/** A number between -65504 and 65504 as a half float. */
export function half(n: number): number {
  FLOAT[0] = n;
  const bits = BITS[0], sign = bits >>> 16 & 0x8000, power = (bits >>> 23 & 255) - 112;
  if (power <= 0) return power < -10 ? sign : sign | ((bits & 0x7fffff | 0x800000) >>> 13 - power >> 0) + 1 >> 1;
  return (sign | power << 10 | bits >>> 13 & 0x3ff) + (bits >>> 12 & 1);
}

/** Raises the country, which is always the same one. */
export function raiseCountry(): Country {
  let seed = 23;
  const random = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
  let high = mountains(random);
  for (let i = 0; i < high.length; i++) high[i] *= METRES;
  high = craggy(high);
  let clouds = noise(COVER, CLOUDS, random);
  for (let side = COVER; side < CELLS; side *= 2) clouds = finer(clouds, side);
  for (let k = 0, i = 0; k < CELLS; k++) for (let n = 0; n < CELLS; n++, i++) {
    const x = (n + 0.5 - CELLS / 2) * CELL, z = (k + 0.5 - CELLS / 2) * CELL, tall = high[i];
    // The hills go on over the plains between the mountains, and end where those begin. Over the edge of the country they have to be level.
    const rim = Math.max(Math.abs(x), Math.abs(z));
    high[i] = tall + hills(x, z) * smooth(beyond(x, z), HILLS[0] - CITY, HILLS[1] - CITY) * smooth(rim, SPAN / 2 - CELL, SPAN / 2 - 600) * smooth(tall, 90, 20);
  }
  const broad = new Float32Array(BROAD * BROAD), ranges: number[] = [], many = CELLS / BROAD;
  for (let k = 0; k < CELLS; k++) for (let i = 0; i < CELLS; i++) broad[Math.floor(k / many) * BROAD + Math.floor(i / many)] += high[k * CELLS + i] / (many * many);
  let side = SPAN / RANGE, below: number[] = [];
  for (let k = 0; k < side; k++) for (let i = 0; i < side; i++) {
    let [low, top] = [Infinity, -Infinity];
    // One cell more on each side: the land in a square also goes by those beside it.
    const wide = RANGE / CELL;
    for (let b = -1; b <= wide; b++) for (let a = -1; a <= wide; a++) {
      const is = high[(k * wide + b & CELLS - 1) * CELLS + (i * wide + a & CELLS - 1)];
      if (is < low) low = is;
      if (is > top) top = is;
    }
    below.push(low, top);
  }
  for (let n = 0; n < RANGES; n++) {
    ranges.push(...below);
    const next: number[] = [];
    for (let k = 0; k < side; k += 2) for (let i = 0; i < side; i += 2) {
      const of = [k * side + i, k * side + i + 1, (k + 1) * side + i, (k + 1) * side + i + 1];
      next.push(Math.min(...of.map((a) => below[a * 2])), Math.max(...of.map((a) => below[a * 2 + 1])));
    }
    below = next;
    side /= 2;
  }
  const lit = shadows(high), shown = new Uint16Array(CELLS * CELLS * 4);
  for (let k = 0; k < CELLS; k++) for (let i = 0; i < CELLS; i++) {
    const at = k * CELLS + i;
    shown[at * 4] = half(high[at]);
    shown[at * 4 + 1] = half((high[k * CELLS + (i + 1 & CELLS - 1)] - high[k * CELLS + (i - 1 & CELLS - 1)]) / (2 * CELL));
    shown[at * 4 + 2] = half((high[(k + 1 & CELLS - 1) * CELLS + i] - high[(k - 1 & CELLS - 1) * CELLS + i]) / (2 * CELL));
    shown[at * 4 + 3] = half(lit[at] * (1 - CLOUDED * smooth(clouds[at], -0.35, 0.45)));
  }
  return { high, broad, ranges: Float32Array.from(ranges), shown };
}

/** Where the eye is that the land is painted for: x and z, and how high it is over 0, in metres. */
export type From = readonly [x: number, high: number, z: number];

/** Paints what is seen of the country. What that takes besides is worked out once. */
export class Painter {
  readonly #high: Float32Array;
  readonly #steepX = new Float32Array(CELLS * CELLS);
  readonly #steepZ = new Float32Array(CELLS * CELLS);
  readonly #lit = new Float32Array(CELLS * CELLS);
  #highest = 0;

  constructor({ high, shown }: Country) {
    this.#high = high;
    const mask = CELLS - 1;
    for (let k = 0, at = 0; k < CELLS; k++) for (let i = 0; i < CELLS; i++, at++) {
      this.#steepX[at] = (high[k * CELLS + (i + 1 & mask)] - high[k * CELLS + (i - 1 & mask)]) / (2 * CELL);
      this.#steepZ[at] = (high[(k + 1 & mask) * CELLS + i] - high[(k - 1 & mask) * CELLS + i]) / (2 * CELL);
      this.#lit[at] = whole(shown[at * 4 + 3]);
      if (high[at] > this.#highest) this.#highest = high[at];
    }
  }

  /**
   * What is seen of the land from a place, with `per` pixels to a radian, as high as `top`, in radians, before a haze of this colour. With `coarse` the steps are so many times as long.
   * It is all of the horizon, or `width` columns of it from the one numbered `first` on, and what of the land is `nearest` metres away or more.
   */
  paint([eyeX, eye, eyeZ]: From, per: number, top: number, horizon: readonly [number, number, number], coarse = 1, first = 0, width = Math.round(2 * Math.PI * per), nearest = NEAREST): Land {
    const field = this.#high, steepX = this.#steepX, steepZ = this.#steepZ, lit = this.#lit, mask = CELLS - 1;
    const height = Math.ceil(top * per);
    const pixels = new Uint8ClampedArray(width * height * 4), haze = horizon.map((n) => n * 255);
    const { rock, snow, glass, snowy, shadow, fill, airy, clear, air, mist, thick, feet, low, steeper, finer: small, rough, softer } = LOOK;
    const middleX = eyeX / CELL + CELLS / 2 - 0.5 + CELLS * 64, middleZ = eyeZ / CELL + CELLS / 2 - 0.5 + CELLS * 64, below = Math.exp(-Math.max(eye, 0) / mist), hazy = Math.exp(-Math.max(eye, 0) / low);
    const further = FURTHER ** coarse, step = STEP * coarse;
    for (let i = 0; i < width; i++) {
      const cos = Math.cos((first + i + 0.5) / per) / CELL, sin = Math.sin((first + i + 0.5) / per) / CELL, column = i * height * 4;
      // How high up it is painted already, in pixels, and the colour at the step before, if that was seen.
      let seen = 0, red = 0, green = 0, blue = 0, fresh = true, before = nearest;
      for (let far = nearest; far < FARTHEST && (this.#highest - eye) / far * per > seen; before = far, far = Math.max(far * further, far + step)) {
        // Where a ridge ends one looks once more halfway back, so that its line is not cut into steps.
        for (let at = far, again = !fresh; ; at = (far + before) / 2, again = false) {
          const x = cos * at + middleX, z = sin * at + middleZ, a = Math.floor(x), b = Math.floor(z), s = x - a, t = z - b;
          const k = (b & mask) * CELLS + (a & mask), k1 = (b & mask) * CELLS + (a + 1 & mask), k2 = (b + 1 & mask) * CELLS + (a & mask), k3 = (b + 1 & mask) * CELLS + (a + 1 & mask);
          const p = (1 - s) * (1 - t), q = s * (1 - t), m = (1 - s) * t, n = s * t;
          const tall = field[k] * p + field[k1] * q + field[k2] * m + field[k3] * n, row = (tall - eye) / at * per;
          if (row <= seen) {
            if (again) continue;
            fresh = true;
            break;
          }
          // Its rocks and gullies are the land once more, so many times as small.
          const f = ((z * small) & mask) * CELLS + ((x * small) & mask), fine = rough * Math.min(1, softer / at);
          const sx = steepX[k] * p + steepX[k1] * q + steepX[k2] * m + steepX[k3] * n, sz = steepZ[k] * p + steepZ[k1] * q + steepZ[k2] * m + steepZ[k3] * n;
          const stone = rocky(Math.sqrt(sx * sx + sz * sz), tall);
          // Which way it faces, and so whether snow lies there and how much of the moon it has.
          const nx = -(steepX[f] * fine * stone + sx) * steeper, nz = -(steepZ[f] * fine * stone + sz) * steeper;
          const up = 1 / Math.sqrt(nx * nx + 1 + nz * nz), facing = Math.max(0, (nx * LOW[0] + LOW[1] + nz * LOW[2]) * up);
          const white = smooth(tall + (up - 0.6) * 386, snowy - 96, snowy + 120), moon = lit[k] * p + lit[k1] * q + lit[k2] * m + lit[k3] * n;
          const light = shadow * (0.4 + 0.6 * up) + fill * Math.max(0, (nx * FILL[0] + FILL[1] + nz * FILL[2]) * up) + (1 - shadow) * facing * Math.sqrt(facing) * moon, through = Math.min(1, Math.exp((clear - at) / airy));
          // What the mist leaves of it: it lies low, so a ray to a summit is soon out of it.
          const rises = Math.max(tall, 0) - Math.max(eye, 0), deep = Math.abs(rises) < 0.5 ? below : mist * (below - Math.exp(-Math.max(tall, 0) / mist)) / rises;
          const left = (1 - Math.exp(-((row / per / feet) ** 1.5)) * hazy) * Math.exp(-thick * at * deep);
          const shown = (c: number) => ((glass[c] + ((rock[c] + (snow[c] - rock[c]) * white) * light - glass[c]) * stone) * through + air[c] * (1 - through)) * left + haze[c] * (1 - left);
          const r = shown(0), h = shown(1), c = shown(2);
          if (fresh) {
            red = r;
            green = h;
            blue = c;
          }
          const to = Math.min(height, Math.ceil(row)), slope = 1 / (row - seen);
          for (let y = Math.floor(seen); y < to; y++) {
            const covers = Math.min(1, row - y) - Math.max(0, seen - y);
            if (covers <= 0) continue;
            // What was painted in this pixel before covers its lower part. From one step to the next the colour goes over evenly.
            const o = column + y * 4, was = pixels[o + 3] / 255, all = was + covers, share = Math.min(1, (y + 1 - seen) * slope);
            pixels[o] = (pixels[o] * was + (red + (r - red) * share) * covers) / all;
            pixels[o + 1] = (pixels[o + 1] * was + (green + (h - green) * share) * covers) / all;
            pixels[o + 2] = (pixels[o + 2] * was + (blue + (c - blue) * share) * covers) / all;
            pixels[o + 3] = all * 255;
          }
          seen = row;
          red = r;
          green = h;
          blue = c;
          fresh = at !== far;
          break;
        }
      }
    }
    return { width, height, pixels };
  }
}

/** A half float from 0 to 1 as a number. */
const whole = (h: number) => (h >>> 10 ? (1 + (h & 1023) / 1024) * 2 ** ((h >>> 10) - 15) : (h & 1023) / 1024 * 2 ** -14);

/** How high the land is at a place by a field that goes on over its edges (`Country.high` and `broad`), without a bend anywhere: each number of it counts for as far as three cells are wide. */
export function spread(field: Float32Array, side: number, cell: number, x: number, z: number): number {
  const u = x / cell + side / 2, v = z / cell + side / 2, i = Math.floor(u), k = Math.floor(v), s = u - i, t = v - k, mask = side - 1;
  const a = (1 - s) * (1 - s) / 2, c = s * s / 2, b = 1 - a - c, d = (1 - t) * (1 - t) / 2, f = t * t / 2, e = 1 - d - f;
  const row = (r: number) => { const at = (k + r & mask) * side; return field[at + (i - 1 & mask)] * a + field[at + (i & mask)] * b + field[at + (i + 1 & mask)] * c; };
  return row(-1) * d + row(0) * e + row(1) * f;
}
