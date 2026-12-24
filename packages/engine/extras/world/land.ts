// The land around the street: mountains of black glass along the whole horizon, under the moon that lights the street. They are far
// enough away to stand still however far one walks, so they are part of the picture of the sky (./sky), which is baked once, off
// the page's own thread: they cost a frame nothing, and the wet ground mirrors them with the sky. No three.js here.
//
// They are made of what the street is made of. The grid of the ground runs on over them, and each of its squares is two flat panes.
// The shape comes from rivers that cut them for a while (`erode`), and on a grid a river can turn by 45 or 90 degrees and no other
// way, as the lines on a circuit do. Those rivers are what shines: faint where they begin at the ridges, and the brighter the more of
// them have run together on the way down.
//
// `bakeLand` walks outwards from the eye in every direction, from one edge of a pane to the next, and paints whatever rises over
// what it has already seen, behind the more mist the lower and the farther off it is. So the ranges stand one behind the other, and
// their feet are gone in the haze that the street ends in.
import { MOON } from '../light/lightGrid';

/** The grid of the land: how many squares it has along each side, and how long the whole of a side is, in kilometres. */
const CELLS = 128, SPAN = 58, CELL = SPAN / CELLS;
/** How fast rivers cut (`erode`), how much time a step of it is, in which the ground rises by at most about a kilometre each, and how steep the land can stand. */
const WEARS = 1.5, PASSED = 0.35, STANDS = 0.62;
/** Where the walk begins and ends, in kilometres. */
const NEAREST = 4.5, FARTHEST = 27;
/** How high the mist is, in kilometres; how much of what is behind it a kilometre of it hides on the ground; and how high over the horizon the haze of the street reaches up to them, in radians. */
const MIST = 0.16, THICK = 0.2, FEET = 0.028;

/** A pane that nothing shines on, what the moon adds to one that faces it and the open sky to one that faces away, and the light in the lines, all as they are shown. */
const DARK = [2, 4, 8], SHEEN = [66, 94, 138], SKYLIT = [9, 17, 31], LINE = [44, 176, 242], BRIGHT = [190, 240, 255];
/** How bright the edge of a pane is, up to so many kilometres off and less beyond, and a river, at most; how wide a line is, in pixels of the map. */
const EDGE = 0.17, CLOSE = 8, RIVER = 1, WIDE = 1.4;
/** The light on it comes from where the moon is, but from lower, and the slopes count for more than they are: from so far off one would see little of the relief. */
const LOW = (() => { const y = 0.42, flat = Math.sqrt(1 - y * y) / Math.hypot(MOON[0], MOON[2]); return [MOON[0] * flat, y, MOON[2] * flat]; })(), STEEPER = 1.5;

const clamp = (x: number) => Math.min(1, Math.max(0, x));
const smooth = (x: number, low: number, high: number) => { const t = clamp((x - low) / (high - low)); return t * t * (3 - 2 * t); };

/** What is seen of the land: `width` columns from the x axis towards the z axis all the way round, and `height` rows up from the horizon. */
export interface Land {
  width: number;
  height: number;
  /** For each column its rows from below: red, green and blue as they are shown, and how much of the sky it hides, from 0 to 255. */
  pixels: Uint8ClampedArray;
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

/**
 * Has rivers cut the land for a while: each corner of the grid drains to its lowest neighbour, and is worn down the faster the steeper that
 * is and the more land drains through it. Going up every river from its mouth, a corner is worked out from the one below
 * it, which already is as it will be, so a step may be as long as one likes (Braun and Willett, 2013). Where it would get steeper than
 * the land can stand it slides. `lift` is how fast the ground rises, and where it does not, the plain is. Returns where each corner
 * drains to, and how much land drains through it, in square kilometres.
 */
function erode(land: Float32Array, lift: Float32Array, rock: Float32Array, side: number, times: number): { below: Int32Array; area: Float32Array } {
  const cells = side * side, long = SPAN / side, mask = side - 1, diagonal = Math.SQRT1_2;
  const below = new Int32Array(cells), area = new Float32Array(cells);
  /** How many neighbours drain into each cell that have not been gone through yet, and the cells in the order in which that is none. */
  const waits = new Uint8Array(cells), order = new Int32Array(cells);
  const rising = Int32Array.from({ length: cells }, (_, i) => i).filter((i) => lift[i] > 0);
  for (let i = 0; i < cells; i++) if (lift[i] <= 0) land[i] = 0;
  for (let time = 0; time < times; time++) {
    waits.fill(0);
    area.fill(long * long);
    for (let n = 0; n < rising.length; n++) {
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
    for (let n = 0; n < rising.length; n++) if (!waits[rising[n]]) order[count++] = rising[n];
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
  return { below, area };
}

/** The relief around the eye, which is over its middle, and the rivers in it. */
function relief(random: () => number) {
  const lift = noise(CELLS, [[4, 0.7], [7, 0.55], [13, 0.4], [29, 0.2]], random);
  for (let z = 0; z < CELLS; z++) {
    for (let x = 0; x < CELLS; x++) {
      const far = Math.hypot(x + 0.5 - CELLS / 2, z + 0.5 - CELLS / 2) * CELL, at = z * CELLS + x;
      lift[at] = (0.75 + lift[at] * 0.9) * smooth(far, 5, 15) * smooth(far, 28, 23) - 0.03;
    }
  }
  const land = noise(CELLS, [[16, 0.05], [37, 0.04], [64, 0.03]], random), rock = noise(CELLS, [[9, 0.3], [23, 0.35], [51, 0.4]], random).map((n) => 1 + n);
  return { land, ...erode(land, lift, rock, CELLS, 30) };
}

/** What is seen of the land from the street, with `per` pixels to a radian, as high as `top`, in radians. */
export function bakeLand(per: number, top: number, horizon: readonly [number, number, number]): Land {
  let seed = 23;
  const random = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
  const { land, below, area } = relief(random), highest = land.reduce((most, tall) => Math.max(most, tall), 0);
  const width = Math.round(2 * Math.PI * per), height = Math.ceil(top * per), pixels = new Uint8ClampedArray(width * height * 4), haze = horizon.map((n) => n * 255);
  /** How much light runs in the edge between two corners: a river's, by how much land drains through it, or what each pane has. */
  const runs = (a: number, b: number, away: number) => {
    const drains = below[a] === b ? area[a] : below[b] === a ? area[b] : 0, edge = EDGE * Math.min(1, CLOSE / away) ** 1.6;
    return drains ? edge + (RIVER - edge) * smooth(Math.log2(drains / (CELL * CELL)), 0, 4) : edge;
  };
  /** How high up in the picture each corner is, in pixels, from an eye a little off the middle, so that no ray runs along an edge. */
  const eyeX = CELLS / 2 + 0.137, eyeZ = CELLS / 2 + 0.271;
  const rowOf = Float64Array.from(land, (tall, at) => tall / Math.hypot((at & CELLS - 1) - eyeX, Math.floor(at / CELLS) - eyeZ) / CELL * per);
  /** What the mist leaves of a place so far off, so high and in this row. It lies low, so a ray to a summit is soon out of it. */
  const clears = (at: number, tall: number, row: number) =>
    (1 - Math.exp(-((Math.max(0, row) / per / FEET) ** 1.5))) * (tall > 1e-4 ? Math.exp(-THICK * at * CELL * MIST / tall * (1 - Math.exp(-tall / MIST))) : 1);
  // One column at a time: the panes in it with how much of each pixel they cover, and the light of the lines.
  const panes = new Float32Array(height * 4), lines = new Float32Array(height * 3);
  for (let column = 0; column < width; column++) {
    const angle = (column + 0.5) / per, cos = Math.cos(angle), sin = Math.sin(angle);
    panes.fill(0);
    lines.fill(0);
    let far = NEAREST / CELL, x = eyeX + cos * far, z = eyeZ + sin * far, i = Math.floor(x), k = Math.floor(z);
    // How high up it is painted already, in pixels, and from where on without anything nearer before it.
    let seen = 0, from = 0;
    // The edge the walk has come over last: how far off and how high it is there, and its row.
    let at0 = 0, tall0 = 0, row0 = 0;
    let begun = false;
    while (far * CELL < FARTHEST && highest / (far * CELL) * per > seen) {
      const a = k * CELLS + i, b = a + 1, c = a + CELLS, d = c + 1, ha = land[a], hb = land[b], hc = land[c], hd = land[d];
      // Which way the square is cut into two panes: along its river, if one runs across it.
      const falls = below[a] === d || below[d] === a || (below[b] !== c && below[c] !== b && Math.abs(ha - hd) < Math.abs(hb - hc));
      const nextX = ((cos > 0 ? i + 1 : i) - eyeX) / cos, nextZ = ((sin > 0 ? k + 1 : k) - eyeZ) / sin, out = Math.min(nextX, nextZ);
      // On which side of that cut a place on the way is, and where the way goes over it.
      const side0 = falls ? eyeX - i - eyeZ + k : eyeX - i + eyeZ - k - 1, side = falls ? cos - sin : cos + sin;
      const s0 = side0 + side * far, s1 = side0 + side * out, cut = s0 * s1 < 0 ? far + (out - far) * s0 / (s0 - s1) : 0;
      for (let part = cut ? 0 : 1; part < 2; part++) {
        const start = part && cut ? cut : far, end = part ? out : cut;
        // The pane between two edges: how it is tilted, and so how high it is at any place.
        const low = side0 + side * (start + end) / 2 > 0;
        const du = falls ? (low ? hb - ha : hd - hc) : low ? hd - hc : hb - ha, dv = falls ? (low ? hd - hb : hc - ha) : low ? hd - hb : hc - ha;
        const corner = falls || !low ? 0 : 1, base = corner ? hd : ha;
        if (!begun) {
          at0 = start;
          tall0 = base + du * (eyeX + cos * start - i - corner) + dv * (eyeZ + sin * start - k - corner);
          row0 = tall0 / (at0 * CELL) * per;
          begun = true;
        }
        const tall = base + du * (eyeX + cos * end - i - corner) + dv * (eyeZ + sin * end - k - corner), row = tall / (end * CELL) * per;
        const shows = row > seen, left = shows || row >= seen - 0.01 ? clears(end, tall, row) : 0;
        if (shows) {
          const left0 = clears(at0, tall0, row0);
          if (row0 < seen - 0.01) from = seen;
          const nx = -du / CELL * STEEPER, nz = -dv / CELL * STEEPER, up = 1 / Math.sqrt(nx * nx + 1 + nz * nz), facing = Math.max(0, (nx * LOW[0] + LOW[1] + nz * LOW[2]) * up);
          const shine = facing * facing * facing * 0.9, sky = Math.max(0, (nz * LOW[0] - nx * LOW[2]) * up + 0.25), slope = 1 / (row - row0);
          for (let y = Math.floor(seen); y < Math.min(height, row); y++) {
            const covers = Math.min(1, row - y) - Math.max(0, seen - y);
            if (covers <= 0) continue;
            const clear = left0 + (left - left0) * clamp((y + 0.5 - row0) * slope);
            for (let n = 0; n < 3; n++) panes[y * 4 + n] += ((DARK[n] + SHEEN[n] * shine + SKYLIT[n] * sky) * clear + haze[n] * (1 - clear)) * covers;
            panes[y * 4 + 3] += covers;
          }
          seen = row;
        }
        // The edge at its end. How it runs in the picture says how many rows of this column the line takes.
        if (row >= seen - 0.01) {
          let p = a, q = b, ex = 1, ez = 0;
          if (end === cut) {
            ez = 1;
            if (falls) q = d;
            else {
              p = b;
              q = c;
              ex = -1;
            }
          } else if (nextX < nextZ) {
            p = cos > 0 ? b : a;
            q = cos > 0 ? d : c;
            ex = 0;
            ez = 1;
          } else if (sin > 0) {
            p = c;
            q = d;
          }
          const aside = ez * cos - ex * sin, rise = (land[q] - land[p]) / CELL - tall / (end * CELL) * (ex * cos + ez * sin);
          const half = Math.min(60, WIDE / 2 * Math.sqrt(1 + (rise / aside) ** 2)), light = runs(p, q, end * CELL) * left, white = smooth(light, 0.35, 1) * 0.7;
          // It ends where the edge does, also where that comes straight at the eye.
          const rowP = rowOf[p], rowQ = rowOf[q];
          const least = Math.max(from, row - half - 0.5, Math.min(rowP, rowQ) - WIDE / 2), most = Math.min(height, row + half + 0.5, Math.max(rowP, rowQ) + WIDE / 2);
          for (let y = Math.max(0, Math.floor(least)); y < most; y++) {
            const covers = clamp(half + 0.5 - Math.abs(y + 0.5 - row)) * Math.min(1, most - y) * light;
            for (let n = 0; n < 3; n++) lines[y * 3 + n] = Math.max(lines[y * 3 + n], (LINE[n] + (BRIGHT[n] - LINE[n]) * white) * covers);
          }
        }
        at0 = end;
        tall0 = tall;
        row0 = row;
      }
      far = out;
      if (nextX < nextZ) i += cos > 0 ? 1 : -1;
      else k += sin > 0 ? 1 : -1;
    }
    for (let y = 0; y < height; y++) {
      const o = (column * height + y) * 4, covered = panes[y * 4 + 3], all = Math.max(covered, Math.min(1, lines[y * 3 + 2] / 255));
      if (all <= 0) continue;
      for (let n = 0; n < 3; n++) pixels[o + n] = (panes[y * 4 + n] + lines[y * 3 + n]) / all;
      pixels[o + 3] = all * 255;
    }
  }
  return { width, height, pixels };
}
