// A dark-site night sky with the moon that lights the street. Bake the upper hemisphere once in display colours.
// Alpha carries just the light of the point stars for scintillation in ./skyTexture.ts.
//
// THE MAP is the half sphere seen from right below it, as a disc: a direction is at its x and z over one plus its y. Nothing on
// it is stretched, so a star is round wherever it stands, there is no seam, and where to look something up is
// a division (`skyUV` in ./skyTexture). It has twice as much room for what is low as for what is overhead.
import { CELL, CELLS, Painter, raiseCountry, spread } from './land';
import type { Country, From, Land } from './land';
import { bakeWet } from './wet';
import { MOON } from '../light/lightGrid';

const SIDE = 2048;
const HALF = SIDE / 2;
/** The disc ends this far before the edge of the map, so that what is read across the horizon is there. Past the horizon the sky is turned over. */
export const SKY_DISC = 0.98;
const REACH = HALF * SKY_DISC;
/** What sizes are given in here: pixels of which a full turn has 4096. */
const PIXEL = 2 * Math.PI / 4096;
/** How high over the horizon the land goes at most, in radians. */
const LAND_TOP = 0.35;
export const HORIZON = [22 / 255, 37 / 255, 56 / 255] as const;

export interface SkyPixels {
  /** The sky alone, for the world, which has the land stand before it, and the sky with the land as it is seen from where one starts, for the loading screen. */
  data: Uint8Array<ArrayBuffer>;
  opening: Uint8Array<ArrayBuffer>;
  width: number;
  height: number;
  /** The water on the ground, which is baked along with it (./wet). */
  wet: Uint8Array<ArrayBuffer>;
  /** The country around the city (./land), and the horizon from where one starts (`bakeHorizon`). */
  country: Country;
  horizon: Horizon;
  /** Has the horizon painted from another place, off the page's own thread. */
  look?(from: From): Promise<Horizon>;
}

/** The land all around as the ground and the glass of the street mirror it: a picture with a row for each direction, from the x axis towards the z axis, and a column for each step up from the horizon to `HORIZON_TOP`. Its colours are as much less as it hides less. */
export interface Horizon { data: Uint8Array<ArrayBuffer>; width: number; height: number }

/** How high over the horizon that goes, in radians, and how many directions it has. */
export const HORIZON_TOP = 0.35;
const DIRECTIONS = 2048;

// The loading screen can bake this in a worker before the engine has arrived.
function smoothstep(value: number, low: number, high: number) {
  const t = clamp((value - low) / (high - low));
  return t * t * (3 - 2 * t);
}

const bell = (x: number) => Math.exp(-x * x);
const clamp = (x: number) => Math.min(1, Math.max(0, x));

// Periodic noise at several scales. Reuse the field for both the star clouds
// and the foreground dust, sampling different regions at different angles.
function clouds(random: () => number) {
  const size = 512;
  const field = new Float32Array(size * size);
  for (let n = 4; n <= size; n *= 2) {
    const lattice = Float32Array.from({ length: n * n }, () => random() * 2 - 1);
    const strength = (4 / n) ** 0.48;
    for (let y = 0; y < size; y++) {
      const v = y * n / size;
      const a = Math.floor(v) * n;
      const b = (a + n) % lattice.length;
      const f = smoothstep(v - Math.floor(v), 0, 1);
      for (let x = 0; x < size; x++) {
        const u = x * n / size;
        const i = Math.floor(u);
        const j = (i + 1) % n;
        const t = smoothstep(u - i, 0, 1);
        field[y * size + x] += strength * (
          (lattice[a + i] * (1 - t) + lattice[a + j] * t) * (1 - f) +
          (lattice[b + i] * (1 - t) + lattice[b + j] * t) * f);
      }
    }
  }
  return (x: number, y: number) => field[(Math.floor(y) & 511) * size + (Math.floor(x) & 511)];
}

/** The moon's radius, six times the real one: it is looked at through a wide lens. */
const MOON_RADIUS = 0.028;

/** The country, and what paints it. */
export function bakeCountry(): { country: Country; painter: Painter } {
  const country = raiseCountry();
  return { country, painter: new Painter(country) };
}

/** Where the eye of somebody is who stands at a place of the open country. */
export function eyeAt({ high }: Country, x: number, z: number): From { return [x, spread(high, CELLS, CELL, x, z) + 1.44, z]; }

/** The land all around, for `bakeSky`. */
export function bakeMountains(painter: Painter, from: From): Land {
  return painter.paint(from, REACH, LAND_TOP, HORIZON);
}

/** The land all around, as it is mirrored. */
export function bakeHorizon(painter: Painter, from: From): Horizon {
  const { width, height, pixels } = painter.paint(from, DIRECTIONS / (2 * Math.PI), HORIZON_TOP, HORIZON, 2);
  for (let i = 0; i < pixels.length; i += 4) for (let c = 0; c < 3; c++) pixels[i + c] *= pixels[i + 3] / 255;
  return { data: new Uint8Array(pixels.buffer), width: height, height: width };
}

/** All of the sky that is behind the land, for `bakeSky`. */
export function bakeOpenSky(): Uint8ClampedArray<ArrayBuffer> {
  let seed = 117;
  const random = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
  const noise = clouds(random);
  const pixels = new Uint8ClampedArray(SIDE * SIDE * 4);

  // Tilt the galactic plane into a great circle. 'across' is zero along
  // the band. Work on the sphere so neither the seam nor zenith is visible.
  // Resolve diffuse light at half resolution. Grain and point stars are
  // added at full resolution after the more expensive dust calculations.
  const stride = SIDE / 2 + 1;
  const band = new Float32Array(stride * stride);
  const centre = new Float32Array(band.length);
  const tilt = 0.91;
  const cosTilt = Math.cos(tilt), sinTilt = Math.sin(tilt);
  // The way the band runs over the horizon.
  const turn = (733 - 2048) * PIXEL, cosTurn = Math.cos(turn), sinTurn = Math.sin(turn);
  for (let j = 0; j < stride; j++) {
    const v = (j * 2 + 0.5 - HALF) / REACH;
    for (let i = 0; i < stride; i++) {
      const u = (i * 2 + 0.5 - HALF) / REACH;
      const square = u * u + v * v;
      if (square > 1.06) continue;
      const up = Math.abs(1 - square) / (1 + square), x = 2 * u / (1 + square), z = 2 * v / (1 + square);
      const east = z * cosTurn - x * sinTurn, north = x * cosTurn + z * sinTurn;
      const across = up * cosTilt - east * sinTilt;
      if (Math.abs(across) > 0.56) continue;
      const fade = smoothstep(up, 0, 0.18);
      // Put the longitude discontinuity under the horizon, halfway around
      // the great circle from its highest point.
      const along = Math.PI / 2 - Math.atan2(north, east * cosTilt + up * sinTilt);
      const s = along * 390, t = across * 650;
      const cloud = noise(s, t);
      const knot = noise(t * 1.7 + 46, s * 2.1);
      const core = bell((along - 0.39) * 2.72);
      // Branching dark lanes break up the brighter inner Milky Way.
      const warp = across + 0.053 * noise(s * 0.76, t * 0.57 + 217) + 0.016 * knot;
      const dust = bell((warp - 0.014) * 26) + 0.72 * bell((warp + 0.068 + cloud * 0.044) * 49);
      const transmission = 1 - clamp(dust * (0.75 + 0.36 * knot)) * 0.92;
      const density = Math.max(0, 0.86 + 0.48 * cloud + 0.23 * knot);
      const light = fade * transmission * density;
      const at = j * stride + i;
      band[at] = light * (bell(across * 5.1) * 15 + bell(warp * 11) * 23);
      centre[at] = light * core * (bell((across + 0.025) * 6) * 45 + bell(warp * 15) * 43);
    }
  }

  // What only goes by the height over the horizon, in 1024 steps of it.
  const airs = new Float32Array(1025 * 3), behind = new Float32Array(1025);
  for (let k = 0; k <= 1024; k++) {
    const up = k / 1024, haze = Math.exp(-up * 6), airglow = bell((up - 0.092) * 14);
    airs.set([4 + 18 * haze + 3 * airglow, 7 + 30 * haze + 6 * airglow, 16 + 40 * haze + 3 * airglow], k * 3);
    // Light from beyond the mountains, before which they stand dark. Right on the horizon the haze of the street hides it.
    behind[k] = Math.exp(-up / 0.085) * (1 - Math.exp(-((up / 0.03) ** 1.5)));
  }
  const moonFlat = Math.hypot(MOON[0], MOON[2]);
  // The grain of the picture is thrown right here, twice from each number.
  let dice = 1217;
  for (let y = 0; y < SIDE; y++) {
    const v = (y + 0.5 - HALF) / REACH;
    const row = (y >> 1) * stride;
    const next = (y & 1) * stride;
    for (let x = 0; x < SIDE; x++) {
      const u = (x + 0.5 - HALF) / REACH;
      const square = u * u + v * v;
      // The corners of the map are never looked at.
      if (square > 1.06) continue;
      const up = Math.abs(1 - square) / (1 + square);
      const a = row + (x >> 1), b = a + (x & 1);
      dice = (Math.imul(dice, 1664525) + 1013904223) >>> 0;
      const dither = (Math.imul(dice, 2654435761) >>> 16) / 65536 - 0.5;
      const air = ((up * 1024) | 0) * 3;
      // The air around the moon shines, brightly right beside it and a little over a good part of the sky.
      const far = 1 - (2 * u * MOON[0] + 2 * v * MOON[2] + Math.abs(1 - square) * MOON[1]) / (1 + square);
      const glow = 1 / (1 + far * 900) * 46 + 1 / (1 + far * 22) * 17;
      const i = (y * SIDE + x) * 4;
      let red = airs[air] + glow * 0.72 + dither, green = airs[air + 1] + glow * 0.86 + dither, blue = airs[air + 2] + glow * 1.08 + dither;
      const beyond = behind[(up * 1024) | 0];
      if (beyond > 0.01) {
        // The most of it is under the moon.
        const toMoon = 0.5 + 0.5 * (u * MOON[0] + v * MOON[2]) / (Math.sqrt(square) * moonFlat), much = beyond * (0.3 + 0.7 * toMoon * toMoon);
        red += 3 * much;
        green += 46 * much;
        blue += 66 * much;
      }
      const near = band[a] + band[b] + band[a + next] + band[b + next];
      if (near > 0) {
        const grain = dice / 4294967296;
        const light = (0.78 + grain * 0.38 + (grain > 0.98 ? (grain - 0.98) * 68 : 0)) * 0.25;
        const stars = near * light;
        const core = (centre[a] + centre[b] + centre[a + next] + centre[b + next]) * light;
        red += 0.69 * stars + 1.12 * core;
        green += 0.87 * stars + 0.86 * core;
        blue += 1.11 * stars + 0.66 * core;
      }
      pixels[i] = red;
      pixels[i + 1] = green;
      pixels[i + 2] = blue;
    }
  }

  /** The pixels within `radius` of a direction, each with how far it is from there along the horizon and up, in radians. */
  function around(dx: number, dy: number, dz: number, radius: number, put: (k: number, along: number, up: number) => void) {
    const flat = Math.hypot(dx, dz) || 1e-9, out = flat / (1 + dy);
    const [ux, uz] = [dx / flat, dz / flat];
    const [cx, cy] = [HALF + ux * out * REACH, HALF + uz * out * REACH];
    const scale = REACH / (1 + dy), range = Math.ceil(radius * scale) + 1;
    for (let y = Math.max(0, Math.floor(cy) - range); y <= Math.min(SIDE - 1, cy + range); y++) {
      for (let x = Math.max(0, Math.floor(cx) - range); x <= Math.min(SIDE - 1, cx + range); x++) {
        const px = (x + 0.5 - cx) / scale, py = (y + 0.5 - cy) / scale;
        put((y * SIDE + x) * 4, py * ux - px * uz, -(px * ux + py * uz));
      }
    }
  }

  // A distant inclined disc with a compact nucleus. The apparent width is
  // a few degrees, closer to a dark-sky smudge than a telescopic view.
  function galaxy(x: number, y: number, angle: number, size: number) {
    const sin = Math.sin(angle), cos = Math.cos(angle);
    const [turned, height] = [(x - 2048) * PIXEL, y * PIXEL];
    around(Math.cos(turned) * Math.cos(height), Math.sin(height), Math.sin(turned) * Math.cos(height), size * PIXEL, (k, along, up) => {
      const i = along / PIXEL, j = up / PIXEL;
      const a = (i * cos + j * sin) / size;
      const b = (j * cos - i * sin) / size;
      const r = Math.sqrt(a * a + 8 * b * b);
      const disc = bell(2.3 * r) * (26 + 9 * noise(i * 5 + 512, j * 9 + 512));
      const nucleus = 59 * bell(9 * r) + 86 * bell(21 * r);
      pixels[k] += disc + nucleus;
      pixels[k + 1] += disc * 1.1 + nucleus * 0.92;
      pixels[k + 2] += disc * 1.34 + nucleus * 0.73;
    });
  }
  galaxy(3235, 244, -0.44, 54);
  galaxy(235, 480, 0.73, 27);

  // The stars begin from a number of their own, so that each stays where it is whatever is thrown for before them.
  seed = 3340947781;
  // Uniform directions on the hemisphere, with a steep falloff in the
  // number of bright stars.
  for (let s = 0; s < 3300; s++) {
    const turned = random() * 2 * Math.PI, up = random(), flat = Math.sqrt(1 - up * up);
    const magnitude = random() ** 5;
    const x = Math.cos(turned) * flat, z = Math.sin(turned) * flat;
    const beside = clamp((1 - x * MOON[0] - up * MOON[1] - z * MOON[2]) * 60);
    const power = (63 + 225 * magnitude) * smoothstep(up, 0.018, 0.23) * beside;
    // No smaller than a pixel of the map, which has fewer of them overhead.
    const width = Math.max(0.52 + magnitude * 0.58, 0.55 * (1 + up) / REACH / PIXEL);
    const warmth = random();
    const range = magnitude > 0.6 ? 7 : 3;
    if (power < 1) continue;
    around(x, up, z, range * PIXEL, (k, along, over) => {
      const d2 = (along * along + over * over) / (PIXEL * PIXEL);
      const light = power * (Math.exp(-d2 / (width * width)) + 0.1 * magnitude * Math.exp(-d2 / 11));
      if (light < 0.5) return;
      pixels[k] += light * (0.72 + 0.32 * warmth);
      pixels[k + 1] += light * 0.93;
      pixels[k + 2] += light * (1.09 - 0.29 * warmth);
      pixels[k + 3] = light;
    });
  }

  // The moon, which is full, and the seas on it.
  around(...MOON, MOON_RADIUS * 1.3, (k, along, up) => {
    const x = along / MOON_RADIUS, y = up / MOON_RADIUS, r2 = x * x + y * y;
    const disc = clamp((1 - Math.sqrt(r2)) * MOON_RADIUS * REACH / (1 + MOON[1]) + 0.5);
    if (!disc) return;
    const ball = Math.sqrt(Math.max(0, 1 - r2));
    const seas = smoothstep(noise(x * 34 + 90, y * 34 + 300) + 0.45 * noise(x * 90 + 7, y * 90 + 60), -0.1, 0.75);
    const light = (0.86 + 0.14 * ball) * (1 - 0.3 * seas);
    for (const [c, full] of [[0, 247], [1, 249], [2, 255]]) pixels[k + c] += (Math.max(full * light, pixels[k + c] * 0.9) - pixels[k + c]) * disc;
    pixels[k + 3] = 0;
  });

  // Thin clouds on the moon's side of the sky, in a layer that is seen from below: long and flat low down, open overhead. They
  // shine where the moon is behind them and cover the stars.
  const veil = new Float32Array(stride * stride);
  for (let j = 0; j < stride; j++) {
    const v = (j * 2 + 0.5 - HALF) / REACH;
    for (let i = 0; i < stride; i++) {
      const u = (i * 2 + 0.5 - HALF) / REACH, square = u * u + v * v;
      if (square > 0.96) continue;
      const up = (1 - square) / (1 + square), x = 2 * u / (1 + square), z = 2 * v / (1 + square);
      const near = x * MOON[0] + up * MOON[1] + z * MOON[2];
      if (near < 0.1) continue;
      const [a, b] = [x / (up + 0.08), z / (up + 0.08)];
      const bank = noise(a * 71 + b * 40 + 300, b * 83 - a * 44 + 120);
      const wisp = noise(a * 236 - b * 130 + 40, (b * 170 + a * 320) * 0.9 + 77);
      veil[j * stride + i] = smoothstep(bank * 0.8 + wisp * 0.42 + near * 0.55, 0.42, 1.55) * smoothstep(up, 0.03, 0.3) * smoothstep(near, 0.1, 0.6);
    }
  }
  for (let y = 0; y < SIDE; y++) {
    const v = (y + 0.5 - HALF) / REACH, row = (y >> 1) * stride, next = (y & 1) * stride;
    for (let x = 0; x < SIDE; x++) {
      const a = row + (x >> 1), b = a + (x & 1);
      const thick = (veil[a] + veil[b] + veil[a + next] + veil[b + next]) * 0.25;
      if (thick <= 0) continue;
      const u = (x + 0.5 - HALF) / REACH, square = u * u + v * v;
      const far = 1 - (2 * u * MOON[0] + 2 * v * MOON[2] + (1 - square) * MOON[1]) / (1 + square);
      // Thin cloud right before the moon shines most, thick cloud less.
      const shine = (120 / (1 + far * 26) + 110 / (1 + far * 420)) * (1 - 0.5 * thick);
      const k = (y * SIDE + x) * 4, hides = thick * 0.72;
      pixels[k] = pixels[k] * (1 - hides) + (shine * 0.8 + 6) * thick;
      pixels[k + 1] = pixels[k + 1] * (1 - hides) + (shine * 0.9 + 10) * thick;
      pixels[k + 2] = pixels[k + 2] * (1 - hides) + (shine * 1.1 + 19) * thick;
      pixels[k + 3] *= 1 - hides;
    }
  }
  return pixels;
}

/** What the country comes to for somebody who starts at a place. */
export function bakeView(x = 0, z = 0): { country: Country; painter: Painter; land: Land; horizon: Horizon } {
  const { country, painter } = bakeCountry(), from = eyeAt(country, x, z);
  return { country, painter, land: bakeMountains(painter, from), horizon: bakeHorizon(painter, from) };
}

/** The whole picture. What stands before the sky and the sky itself have nothing to do with each other until here, so they may be baked side by side. */
export function bakeSky({ country, land, horizon }: { country: Country; land: Land; horizon: Horizon } = bakeView(), open = bakeOpenSky()): SkyPixels {
  const { pixels: ahead, width: columns, height: rows } = land, pixels = open.slice();
  // Of the map the land takes the rim.
  const inside = Math.tan((Math.PI / 2 - LAND_TOP) / 2);
  let dice = 733;
  for (let y = 0; y < SIDE; y++) {
    const v = (y + 0.5 - HALF) / REACH;
    for (let x = 0; x < SIDE; x++) {
      const u = (x + 0.5 - HALF) / REACH, square = u * u + v * v;
      if (square > 1.06) continue;
      if (square <= inside * inside) {
        // On to the other side of the rim.
        if (u < 0) x = Math.max(x, Math.floor(HALF + Math.sqrt(inside * inside - v * v) * REACH - 1.5));
        continue;
      }
      const row = Math.max(0, Math.abs(Math.PI / 2 - 2 * Math.atan(Math.sqrt(square))) * REACH - 0.5), low = Math.floor(row);
      if (low + 1 >= rows) continue;
      const column = (Math.atan2(v, u) + 2 * Math.PI) * REACH - 0.5, left = Math.floor(column), s = column - left, t = row - low;
      const p = (left % columns * rows + low) * 4, q = ((left + 1) % columns * rows + low) * 4;
      // What each of the four pixels around has to say goes by how much of it there is, so that no black comes in from over a ridge.
      const a = ahead[p + 3] * (1 - s) * (1 - t) / 255, b = ahead[q + 3] * s * (1 - t) / 255, c = ahead[p + 7] * (1 - s) * t / 255, d = ahead[q + 7] * s * t / 255;
      const stays = 1 - a - b - c - d;
      if (stays >= 1) continue;
      dice = (Math.imul(dice, 1664525) + 1013904223) >>> 0;
      const k = (y * SIDE + x) * 4, dither = dice / 4294967296 - 0.5;
      pixels[k] = pixels[k] * stays + ahead[p] * a + ahead[q] * b + ahead[p + 4] * c + ahead[q + 4] * d + dither;
      pixels[k + 1] = pixels[k + 1] * stays + ahead[p + 1] * a + ahead[q + 1] * b + ahead[p + 5] * c + ahead[q + 5] * d + dither;
      pixels[k + 2] = pixels[k + 2] * stays + ahead[p + 2] * a + ahead[q + 2] * b + ahead[p + 6] * c + ahead[q + 6] * d + dither;
      pixels[k + 3] *= stays;
    }
  }
  return { data: new Uint8Array(open.buffer), opening: new Uint8Array(pixels.buffer), width: SIDE, height: SIDE, wet: bakeWet(), country, horizon };
}
