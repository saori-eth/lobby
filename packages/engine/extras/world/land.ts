// The land around the street: mountains along the whole horizon, under the moon that lights the street. They are far enough away
// to stand still however far one walks, so they are part of the picture of the sky (./sky), which is baked once, off the
// page's own thread: they cost a frame nothing, and the black ground mirrors them with the sky. No three.js here.
//
// It is a real landscape and not a painted edge. `relief` raises ranges out of a plain and has rivers cut them, `shadows` finds what the
// moon does not reach, and `bakeLand` walks outwards from the eye in every direction, step by step, and paints whatever rises over
// what it has already seen. What makes them large is what makes far mountains large: slopes with smaller slopes in them down to a pixel,
// one range behind the other and each paler than the one before it, some of them in the shadow of clouds, and feet that are gone in the haze that the street ends in.
// They are kept nearly as dark as the ground, so that the lights of the street stay the brightest there is.
import { MOON } from '../light/lightGrid';

/** The relief: how many cells it has along each side, and how long the whole of a side is, in kilometres. */
const CELLS = 1024, SPAN = 68, CELL = SPAN / CELLS;
/** How fast rivers cut (`erode`), how much time a step of it is, in which the ground rises by at most about a kilometre each, and how steep rock can stand. */
const WEARS = 1.5, PASSED = 0.35, STANDS = 0.62;
/** Where the walk begins and ends, in kilometres, and how much farther out each step of it is than the one before. */
const NEAREST = 5.5, FARTHEST = 32, FURTHER = 1.0055, HALF_BACK = Math.sqrt(FURTHER);
/** How high the mist is, in kilometres; how much of what is behind it a kilometre of it hides on the ground; and how high over the horizon the haze of the street reaches up to them, in radians. */
const MIST = 0.16, THICK = 0.22, FEET = 0.02;
/** The air before the mountains: after how many kilometres it hides most of them, and its colour, as it is shown. */
const AIRY = 30, AIR = [17, 30, 47];

/** Rock and snow under the full light of the moon, as they are shown, how high the snow begins, in kilometres, and how much of its light there is in the shadow. */
const ROCK = [34, 45, 66], WHITE = [100, 126, 170], SNOW = 1.5, SHADOW = 0.13;
/** The clouds before the moon, whose shadows lie on the land: how many of them there are to a side of it, against how much of its light they keep off at most. */
const CLOUDS = [[7, 1], [15, 0.5], [31, 0.25]] as const, CLOUDED = 0.8, COVER = 128;
/** The light on it comes from where the moon is, but from lower, and the slopes count for more than they are: from so far off one would see little of the relief. */
const LOW = (() => { const y = 0.42, flat = Math.sqrt(1 - y * y) / Math.hypot(MOON[0], MOON[2]); return [MOON[0] * flat, y, MOON[2] * flat]; })(), STEEPER = 1.5;
/** How many times as small the smallest shapes are as those of the relief, how steep they are against them, and after how many kilometres they begin to run together. */
const FINER = 2.7, ROUGH = 0.4, SOFTER = 8;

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
function noise(side: number, scales: readonly (readonly [n: number, strength: number])[], random: () => number): Float32Array {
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
function finer(field: Float32Array, side: number): Float32Array {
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
  const cells = side * side, long = SPAN / side, mask = side - 1, diagonal = Math.SQRT1_2;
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

/** The relief around the eye, which is over its middle. */
function relief(random: () => number): Float32Array {
  let side = 128;
  const lifts = noise(side, [[4, 0.7], [7, 0.55], [13, 0.4], [29, 0.2]], random);
  for (let z = 0; z < side; z++) {
    for (let x = 0; x < side; x++) {
      const far = Math.hypot(x + 0.5 - side / 2, z + 0.5 - side / 2) * SPAN / side, at = z * side + x;
      lifts[at] = (0.62 + lifts[at] * 0.8) * smooth(far, 6, 18) * smooth(far, 33, 28) - 0.03;
    }
  }
  let land = noise(side, [[16, 0.05], [37, 0.04], [64, 0.03]], random), lift = lifts, rock: Float32Array = noise(side, [[9, 0.3], [23, 0.35], [51, 0.4]], random).map((n) => 1 + n);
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
  const round = new Float32Array(land.length);
  for (let i = side; i < land.length - side; i++) round[i] = land[i] * 0.5 + (land[i - side] + land[i + side] + land[i - 1] + land[i + 1]) * 0.125;
  return round;
}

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
      lit[at] = smooth(field[at] - over[at], -0.03, 0.04);
    }
  }
  return lit;
}

/** What is seen of the land from the street, with `per` pixels to a radian, as high as `top`, in radians. */
export function bakeLand(per: number, top: number, horizon: readonly [number, number, number]): Land {
  let seed = 23;
  const random = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
  const field = relief(random), lit = shadows(field), steepX = new Float32Array(field.length), steepZ = new Float32Array(field.length);
  const clouds = noise(COVER, CLOUDS, random);
  let highest = 0;
  for (let i = CELLS; i < field.length - CELLS; i++) {
    steepX[i] = (field[i + 1] - field[i - 1]) / (2 * CELL) * STEEPER;
    steepZ[i] = (field[i + CELLS] - field[i - CELLS]) / (2 * CELL) * STEEPER;
    highest = Math.max(highest, field[i]);
  }
  const width = Math.round(2 * Math.PI * per), height = Math.ceil(top * per);
  const pixels = new Uint8ClampedArray(width * height * 4), haze = horizon.map((n) => n * 255);
  for (let i = 0; i < width; i++) {
    const cos = Math.cos((i + 0.5) / per) / CELL, sin = Math.sin((i + 0.5) / per) / CELL, column = i * height * 4;
    // How high up it is painted already, in pixels, and the colour at the step before, if that was seen.
    let seen = 0, red = 0, green = 0, blue = 0, fresh = true;
    for (let far = NEAREST; far < FARTHEST && highest / far * per > seen; far *= FURTHER) {
      // Where a ridge ends one looks once more halfway back, so that its line is not cut into steps.
      for (let at = far, again = !fresh; ; at = far / HALF_BACK, again = false) {
        const x = cos * at + CELLS / 2 - 0.5, z = sin * at + CELLS / 2 - 0.5, a = Math.floor(x), b = Math.floor(z), s = x - a, t = z - b, k = b * CELLS + a;
        const p = (1 - s) * (1 - t), q = s * (1 - t), m = (1 - s) * t, n = s * t;
        // Its rocks and gullies are the land once more, so many times as small.
        const f = ((z * FINER) & (CELLS - 1)) * CELLS + ((x * FINER) & (CELLS - 1));
        const tall = field[k] * p + field[k + 1] * q + field[k + CELLS] * m + field[k + CELLS + 1] * n, row = tall / at * per;
        if (row <= seen) {
          if (again) continue;
          fresh = true;
          break;
        }
        // Which way it faces, and so whether snow lies there and how much of the moon it has.
        const fine = ROUGH * Math.min(1, SOFTER / at), nx = -(steepX[f] * fine + steepX[k] * p + steepX[k + 1] * q + steepX[k + CELLS] * m + steepX[k + CELLS + 1] * n);
        const nz = -(steepZ[f] * fine + steepZ[k] * p + steepZ[k + 1] * q + steepZ[k + CELLS] * m + steepZ[k + CELLS + 1] * n);
        const up = 1 / Math.sqrt(nx * nx + 1 + nz * nz), facing = Math.max(0, (nx * LOW[0] + LOW[1] + nz * LOW[2]) * up);
        const snow = smooth(tall + (up - 0.6) * 1.6, SNOW - 0.4, SNOW + 0.5), moon = lit[k] * p + lit[k + 1] * q + lit[k + CELLS] * m + lit[k + CELLS + 1] * n;
        const cloud = clouds[(b * COVER / CELLS | 0) * COVER + (a * COVER / CELLS | 0)];
        const light = SHADOW * (0.4 + 0.6 * up) + (1 - SHADOW) * facing * Math.sqrt(facing) * moon * (1 - CLOUDED * smooth(cloud, -0.35, 0.45)), clear = Math.exp((NEAREST - at) / AIRY);
        // What the mist leaves of it: it lies low, so a ray to a summit is soon out of it.
        const left = (1 - Math.exp(-((row / per / FEET) ** 1.5))) * Math.exp(-THICK * at * MIST / Math.max(tall, 0.01) * (1 - Math.exp(-tall / MIST)));
        const shown = (c: number) => ((ROCK[c] + (WHITE[c] - ROCK[c]) * snow) * light * clear + AIR[c] * (1 - clear)) * left + haze[c] * (1 - left);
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
