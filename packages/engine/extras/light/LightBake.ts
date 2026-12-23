// Works out the light of the street, a tile of cells at a time (./lightGrid), from the solids of the buildings (./LightSolids)
// and the lamps of the avenues.
//
// Of each cell beside a surface, and of the ground everywhere, it finds
//
//   * how much of the moon is seen from there: the shadows;
//   * what comes straight from signs, windows and lamps, each asked for by a ray, so that light stops at a wall;
//   * what comes from everywhere else, by a few rays into the half space before the surface: the night sky where they
//     hit nothing, which is why a corner is darker than an open wall, and where they hit something the light that this
//     surface gives back in its own colour. What such a surface gets itself is found once for each patch of it.
//
// Cells in the open air and deep in a wall are read by nobody, until a building comes to stand there: they have the light of the
// open street, which is what it gets until its own is worked out. It is plain arithmetic without a random
// number: the same street, baked in the same order, gives the same bytes on every machine, and in another order nearly the same,
// since a patch has the light of the place on it that was asked for first.

import type { Shape } from '../block/ExteriorShapes';
import { FULL, HAZE_FULL, HAZE_SIDE, LAMP, LAMP_HEIGHT, LEAST, MOON, OPEN, REACH, RINGS, TILE, heightOf } from './lightGrid';
import { HORIZON, SKY_DISC } from '../world/sky';
import { Building } from './LightSolids';
import type { Hit, Lamp } from './LightSolids';

/** The rays into the half space before a surface. */
const RAYS = 12;
/** How many of the lights that count most at a place are asked for by a ray. The rest are taken to be hidden as much as these are. */
const ASKED = 10;
/**
 * How many solids the rays of a tile are tried against before it is finished with fewer of them, one in `FEWER`: more than three times what the
 * densest street asks for. Without an end to it, one block of long crossed beams would hold up the light of all around it.
 */
const ENOUGH = 3_000_000, FEWER = 4;
/** The side of a patch of a surface that is taken to be lit alike when it is seen from elsewhere, in metres. */
const PATCH = 3;
/** How much light the haze takes up in a metre, over how many it lets less than half of it through, and how high it lies. */
const HAZE = 0.00014, HAZE_FAR = 420, HAZE_HIGH = 17;
/** How far away the lamps of the avenues count for it. It is that of the ones around that it begins with (`LAMP_HAZE`). */
const HAZE_POSTS = 520;
/** How much of their light it takes, so that the night stays blue and black. */
const POSTS_SHARE = 0.5;
/** The most it adds to a colour on the screen, and its own colour: it throws more of the blue about. */
const HAZE_MOST = 0.26, HAZE_TINT = [0.8, 0.95, 1.3] as const;
const CELL = 7;
/** The most lights that count in a tile, which no street comes near, and the side of the parts of a tile that have a list each of those that reach them, in cells. */
const LIGHTS = 1500, SPOT = 4;
/** What the ground gives back of the light on it, and of the sky by mirroring it. */
const GROUND = [0.05, 0.055, 0.065] as const, GROUND_SKY = 0.4;

/** The light from the sky along a ray that goes up by `y` of its length: paler low down, as the sky is drawn. */
const sky = (y: number, channel: number) => OPEN[channel] * (1.5 - 0.75 * Math.max(0, y));

/** Directions over a half ball about +y, more of them the nearer to the middle, as a dull surface takes light. A few turns of them, so that neighbours look elsewhere. */
const TURNS = 8;
const FAN = (() => {
  const all: Float64Array[] = [];
  for (let turn = 0; turn < TURNS; turn++) {
    const fan = new Float64Array(RAYS * 3);
    for (let i = 0; i < RAYS; i++) {
      const up = Math.sqrt(1 - (i + 0.5) / RAYS), out = Math.sqrt(1 - up * up);
      const angle = i * 2.399963 + (turn * 2 * Math.PI) / TURNS * 1.9;
      fan.set([Math.cos(angle) * out, up, Math.sin(angle) * out], i * 3);
    }
    all.push(fan);
  }
  return all;
})();

/** How a cell holds light. */
const byteOf = (light: number) => Math.min(255, Math.floor(Math.sqrt(light / FULL) * 255 + 0.5));
const IN_THE_OPEN = [...OPEN.map(byteOf), 255];

/** Where within a cell the coarser rings look: at one place a cell of 8 m would be lit or dark as a whole. */
const WITHIN = [
  [[0, 0]],
  [[-0.25, -0.12], [0.25, 0.12]],
  [[-0.28, -0.1], [0.1, -0.28], [-0.1, 0.28], [0.28, 0.1]],
] as const;

export class LightBaker {
  readonly #buildings = new Map<string, Building>();
  /** What a patch of a surface gives back, by the building and where it is. It holds until anything of the street changes. */
  readonly #patches = new Map<Building | null, Map<string, Float64Array>>();
  #posts: Lamp[] = [];

  // Of the tile being baked: the buildings and lights near it.
  #near: Building[] = [];
  #lights: readonly Lamp[] = [];
  /** Those of the lights that reach each square of `SPOT` cells. */
  readonly #spots: Lamp[][] = Array.from({ length: (TILE / SPOT) ** 2 }, () => []);
  readonly #hit: Hit = { distance: 0, solid: -1, building: null, nx: 0, ny: 0, nz: 0, tests: 0 };
  readonly #away = new Float64Array(3);
  readonly #sum = new Float64Array(3);
  readonly #straight = new Float64Array(3);
  /** Its cells, `CELL` numbers for each: the light, how much of the moon, and the way the surface there faces, which is 0, 0, 0 where there is none. */
  readonly #cells = new Float32Array(TILE * TILE * Math.max(...RINGS.map(({ layers }) => layers)) * CELL);
  readonly #smoothed = new Float32Array(this.#cells.length);
  /** The light that comes straight from what shines, of the widest box alone, where it is not evened out. */
  readonly #direct = new Float32Array(TILE * TILE * RINGS[RINGS.length - 1].layers * 3);
  readonly #most = new Float64Array(ASKED);
  readonly #which = new Int32Array(ASKED);

  /** How many rays there have been, for measuring, and how many solids those of the last tile were tried against. */
  rays = 0;
  get tests(): number { return this.#hit.tests; }

  /** A building stands around `x`, `z`, or with null none does any more under this name. */
  set(id: string, shapes: readonly Shape[] | null, x = 0, z = 0): void {
    if (shapes?.length) this.#buildings.set(id, new Building(shapes, x, z));
    else this.#buildings.delete(id);
    this.#patches.clear();
  }

  /** The lamps of the avenues stand here: x and z in turn. */
  posts(places: ArrayLike<number>): void {
    this.#posts = [];
    for (let i = 0; i < places.length; i += 2) {
      this.#posts.push({ x: places[i], y: LAMP_HEIGHT, z: places[i + 1], long: 0, ux: 0, uy: 0, uz: 0, nx: 0, ny: 0, nz: 0, r: LAMP[0], g: LAMP[1], b: LAMP[2], area: 0.3, of: null, solid: -1 });
    }
    this.#patches.clear();
  }

  /** The bytes of a tile: `TILE` cells along x, then along z, then up. `tx` and `tz` count tiles from the middle of the world. */
  bake(ringIndex: number, tx: number, tz: number): Uint8Array<ArrayBuffer> {
    const ring = RINGS[ringIndex], { cell, layers } = ring;
    this.#hit.tests = 0;
    const bytes = new Uint8Array(TILE * TILE * layers * 4);
    for (let at = 0; at < bytes.length; at += 4) bytes.set(IN_THE_OPEN, at);
    const side = TILE * cell, lowX = tx * side, lowZ = tz * side;
    this.#gather(ringIndex, lowX, lowZ, side);
    const beside = this.#near.filter(({ box }) => box[0] < lowX + side + 2 * cell && box[3] > lowX - 2 * cell && box[2] < lowZ + side + 2 * cell && box[5] > lowZ - 2 * cell);
    const top = beside.reduce((height, { box }) => Math.max(height, box[4]), 0);
    const away = this.#away, sum = this.#sum, straight = this.#straight, cells = this.#cells.fill(0), direct = this.#direct.fill(0);
    // The cells of the widest box look at four places each, and are as wide as the light of a lamp: with their neighbours' it would be gone.
    const apart = ringIndex === RINGS.length - 1;
    let known = 0;
    for (let layer = 0; layer < layers; layer++) {
      const height = heightOf(ring, layer);
      if (layer > 0 && height > top + 1.6 * cell) break;
      known = layer + 1;
      for (let k = 0; k < TILE; k++) for (let i = 0; i < TILE; i++) {
        let moon = 0, seen = 0;
        let r = 0, g = 0, b = 0, wayX = 0, wayY = 0, wayZ = 0, straightR = 0, straightG = 0, straightB = 0;
        const lights = this.#spots[(k / SPOT | 0) * (TILE / SPOT) + (i / SPOT | 0)];
        for (const [dx, dz] of WITHIN[ringIndex]) {
          let x = lowX + (i + 0.5 + dx) * cell, y = height, z = lowZ + (k + 0.5 + dz) * cell;
          let far = layer === 0 ? y : 1.6 * cell;
          let nx = 0, ny = 1, nz = 0, found = layer === 0;
          // Out of the solid it is in, if it is not deep in it. That may lead into the next, so once more.
          let stuck = false;
          for (let go = 0; go < 3; go++) {
            const d = this.#apart(beside, x, y, z, go === 0 ? far : 0.12);
            if (d >= (go === 0 ? far : 0.12)) break;
            if (go === 0 || !found) { nx = away[0]; ny = away[1]; nz = away[2]; }
            found = true;
            if (d >= 0.12) break;
            if (d < -1.1 * cell || go === 2) { stuck = true; break; }
            const out = 0.14 - d;
            x += away[0] * out;
            y += away[1] * out;
            z += away[2] * out;
            nx = away[0]; ny = away[1]; nz = away[2];
            if (y < 0.02) { stuck = true; break; }
          }
          if (stuck || !found) continue;
          // Near the ground a wall and the ground meet, and one cell is both.
          if (layer > 0 && y < cell && ny > -0.5) { ny += 0.35; const l = Math.hypot(nx, ny, nz); nx /= l; ny /= l; nz /= l; }
          sum.fill(0);
          straight.fill(0);
          moon += this.#light(x, y, z, nx, ny, nz, sum, (i & 1) + (k & 1) * 2 + (layer & 1) * 4);
          this.#lamps(lights, x, y, z, nx, ny, nz, straight, this.#hit.tests > ENOUGH ? 2 : ASKED);
          r += sum[0]; g += sum[1]; b += sum[2];
          straightR += straight[0]; straightG += straight[1]; straightB += straight[2];
          wayX += nx; wayY += ny; wayZ += nz;
          seen++;
        }
        const long = Math.hypot(wayX, wayY, wayZ);
        if (!seen || !long) continue;
        const cellAt = (layer * TILE + k) * TILE + i, at = cellAt * CELL;
        if (apart) direct.set([straightR / seen, straightG / seen, straightB / seen], cellAt * 3);
        else { r += straightR; g += straightG; b += straightB; }
        cells[at] = r / seen; cells[at + 1] = g / seen; cells[at + 2] = b / seen; cells[at + 3] = moon / seen;
        cells[at + 4] = wayX / long; cells[at + 5] = wayY / long; cells[at + 6] = wayZ / long;
      }
    }
    const smooth = this.#smooth(known);
    for (let from = 0, at = 0; at < TILE * TILE * known * 4; from += CELL, at += 4) {
      if (!smooth[from + 4] && !smooth[from + 5] && !smooth[from + 6]) continue;
      for (let c = 0; c < 3; c++) bytes[at + c] = byteOf(Math.max(0, smooth[from + c]) + (apart ? direct[at / 4 * 3 + c] : 0));
      bytes[at + 3] = Math.min(1, Math.max(0, smooth[from + 3])) * 255 + 0.5;
    }
    return bytes;
  }

  /**
   * Evens the cells out with those beside them on the same surface, along each way in turn. What goes up and down from one cell to
   * the next, as the turns of `FAN` do and the edge of a shadow in steps, is gone, and what changes evenly stays as it is.
   */
  #smooth(layers: number): Float32Array {
    let from = this.#cells, to = this.#smoothed;
    for (const [step, count] of [[1, TILE], [TILE, TILE], [TILE * TILE, layers]]) {
      for (let cell = 0; cell < TILE * TILE * layers; cell++) {
        const at = cell * CELL, x = from[at + 4], y = from[at + 5], z = from[at + 6], n = Math.floor(cell / step) % count;
        for (let c = 0; c < CELL; c++) to[at + c] = from[at + c];
        if (!x && !y && !z) continue;
        /** Where the cell so many further is, if it is on the same surface. */
        const beside = (by: number) => {
          const next = at + by * step * CELL;
          return n + by >= 0 && n + by < count && x * from[next + 4] + y * from[next + 5] + z * from[next + 6] > 0.8 ? next : -1;
        };
        const before = beside(-1), after = beside(1);
        if (before < 0 && after < 0) continue;
        const one = before < 0 ? after : before, other = after < 0 ? before : after;
        // At the end of a tile, where the next cell is another tile's, the two on this side say how it goes on.
        const third = step < TILE * TILE && (n === 0 || n === count - 1) ? beside(n ? -2 : 2) : -1;
        for (let c = 0; c < 4; c++) {
          to[at + c] = third < 0 ? from[at + c] / 2 + (from[one + c] + from[other + c]) / 4 : from[at + c] * 0.75 + from[one + c] / 2 - from[third + c] / 4;
        }
      }
      [from, to] = [to, from];
    }
    return from;
  }

  /**
   * How the haze over the street glows for an eye at `x`, `y`, `z`: a map of the sky as in ../world/sky, with what is to be added to the
   * colour there. Of a light in even haze a ray gets, along all of its way, as much as the angle that its way has around the
   * light over how closely it goes by. The haze lies low: a ray that has left it by then gets little, and one that goes up is out
   * of it soon.
   */
  haze(x: number, y: number, z: number): Uint8Array<ArrayBuffer> {
    const lights: number[] = [];
    const add = (lamp: Lamp, share: number) => {
      const dx = lamp.x - x, dy = Math.min(lamp.y, 40) - y, dz = lamp.z - z, far = Math.hypot(dx, dy, dz);
      // What is close by has a halo of its own (./Glows).
      const close = Math.min(1, Math.max(0, (far - 14) / 70));
      const seen = close * close * Math.exp(-far / HAZE_FAR) * HAZE * share / far;
      if (seen * Math.max(lamp.r, lamp.g, lamp.b) > 1e-5) lights.push(dx / far, dy / far, dz / far, far, lamp.r * seen, lamp.g * seen, lamp.b * seen);
    };
    for (const building of this.#buildings.values()) for (const lamp of building.far) add(lamp, 1);
    for (const post of this.#posts) if (Math.hypot(post.x - x, post.z - z) < HAZE_POSTS) add(post, POSTS_SHARE);
    const bytes = new Uint8Array(HAZE_SIDE * HAZE_SIDE * 4), half = HAZE_SIDE / 2, reach = half * SKY_DISC;
    /** What is added in the direction of a place on the map, `u` and `v` from its middle. */
    const glow = (u: number, v: number): number[] => {
      const square = u * u + v * v, up = Math.max(0, 1 - square) / (1 + square), wx = 2 * u / (1 + square), wz = 2 * v / (1 + square);
      const sum = [0, 0, 0];
      for (let i = 0; i < lights.length; i += 7) {
        const along = Math.min(1, Math.max(-1, wx * lights[i] + up * lights[i + 1] + wz * lights[i + 2])), angle = Math.acos(along);
        // Haze throws light on mostly the way it goes.
        const ahead = (1 + along) / 2, got = (Math.PI - angle) / (Math.sqrt(1 - along * along) + 0.09) * ahead * ahead * ahead
          * Math.exp(-Math.max(0, y + up * lights[i + 3] * Math.max(along, 0)) / HAZE_HIGH) / (1 + up * lights[i + 3] / HAZE_HIGH);
        for (let c = 0; c < 3; c++) sum[c] += lights[i + 4 + c] * got;
      }
      // Lights of all colours together are grey: a little of what each has over the others is kept. On the screen it is
      // over the dark blue there is without it, and never so much that it would hide what stands in it.
      const mean = (sum[0] + sum[1] + sum[2]) / 3;
      return sum.map((n, c) => HAZE_MOST * (1 - Math.exp((HORIZON[c] - Math.sqrt(HORIZON[c] ** 2 + Math.max(0, mean + (n - mean) * 1.6) * HAZE_TINT[c])) / HAZE_MOST)));
    };
    for (let row = 0; row < HAZE_SIDE; row++) for (let column = 0; column < HAZE_SIDE; column++) {
      const u = (column + 0.5 - half) / reach, v = (row + 0.5 - half) / reach, far = Math.hypot(u, v);
      let of = glow(u, v);
      if (far > 1) {
        // Past the horizon it goes on the way it came there, so that what is read right at it is smooth.
        const [rim, back] = [glow(u / far, v / far), glow(u / far / far, v / far / far)];
        of = rim.map((n, c) => 2 * n - back[c]);
      }
      const at = (row * HAZE_SIDE + column) * 4;
      for (let c = 0; c < 3; c++) bytes[at + c] = Math.max(0, Math.min(255, of[c] / HAZE_FULL * 255 + 0.5));
      bytes[at + 3] = 255;
    }
    return bytes;
  }

  /** Has at hand what counts in a square of the street: the buildings a ray can reach, and the lights that can be told there, the strongest first. */
  #gather(ring: number, lowX: number, lowZ: number, side: number): void {
    const apart = (x: number, z: number) => Math.hypot(Math.max(lowX - x, 0, x - lowX - side), Math.max(lowZ - z, 0, z - lowZ - side));
    this.#near = [...this.#buildings.values()].filter(({ box }) =>
      box[0] < lowX + side + REACH && box[3] > lowX - REACH && box[2] < lowZ + side + REACH && box[5] > lowZ - REACH);
    const lights: [Lamp, number][] = [];
    const add = (lamp: Lamp) => {
      const d = Math.max(0, apart(lamp.x, lamp.z) - lamp.long);
      if (d < REACH && d * d < farthest(lamp)) lights.push([lamp, farthest(lamp) / (d * d + 1)]);
    };
    for (const building of this.#near) {
      // What stands off the tile by some way is told there by the whole of it.
      const { box } = building, near = Math.max(box[0] - lowX - side, lowX - box[3], box[2] - lowZ - side, lowZ - box[5]);
      building.lamps[Math.min(2, Math.max(ring, near > 48 ? 2 : near > 16 ? 1 : 0))].forEach(add);
    }
    this.#posts.forEach(add);
    this.#lights = lights.sort((a, b) => b[1] - a[1]).slice(0, LIGHTS).map(([lamp]) => lamp);
    const wide = side / TILE * SPOT, count = TILE / SPOT;
    this.#spots.forEach((spot, i) => {
      const x = lowX + (i % count) * wide, z = lowZ + Math.floor(i / count) * wide;
      spot.length = 0;
      for (const lamp of this.#lights) {
        const dx = Math.max(x - lamp.x, 0, lamp.x - x - wide), dz = Math.max(z - lamp.z, 0, lamp.z - z - wide), far = Math.sqrt(farthest(lamp)) + lamp.long;
        if (dx * dx + dz * dz < far * far) spot.push(lamp);
      }
    });
  }

  /** How far a place is from the nearest building, below 0 in one, and no more than `far`. */
  #apart(buildings: readonly Building[], x: number, y: number, z: number, far: number): number {
    let best = far;
    for (const building of buildings) {
      const { box } = building;
      if (x < box[0] - far || x > box[3] + far || y > box[4] + far || z < box[2] - far || z > box[5] + far) continue;
      best = building.distance(x, y, z, best, this.#away);
    }
    return best;
  }

  /** Whether nothing stands between a place and one `far` along a ray. `own` is a solid that does not count. */
  #clear(x: number, y: number, z: number, dx: number, dy: number, dz: number, far: number, own: Lamp | null): boolean {
    this.rays++;
    const hit = this.#hit;
    const ix = 1 / (dx || 1e-9), iy = 1 / (dy || 1e-9), iz = 1 / (dz || 1e-9);
    for (const building of this.#near) {
      if (!crosses(building.box, x, y, z, ix, iy, iz, far)) continue;
      hit.distance = far;
      const skip = own?.of === building ? own.solid : -1;
      if (building.cast(x, y, z, dx, dy, dz, hit, true, skip)) return false;
    }
    return true;
  }

  /** Adds the light that comes to a surface that faces `nx`, `ny`, `nz` from the sky and from what is around it to `sum`, and gives how much of the moon it sees. */
  #light(x: number, y: number, z: number, nx: number, ny: number, nz: number, sum: Float64Array, turn: number): number {
    const moon = ny * MOON[1] + nx * MOON[0] + nz * MOON[2] > -0.35 && this.#clear(x, y, z, ...MOON, 160, null) ? 1 : 0;
    // Around, about the way the surface faces.
    const [tx, ty, tz] = Math.abs(ny) > 0.9 ? [1, 0, 0] : [nz, 0, -nx].map((n) => n / Math.hypot(nx, nz));
    const bx = ny * tz - nz * ty, by = nz * tx - nx * tz, bz = nx * ty - ny * tx;
    const fan = FAN[turn], hit = this.#hit, fewer = hit.tests > ENOUGH ? FEWER : 1, share = fewer / RAYS;
    for (let i = fewer > 1 ? 3 : 0; i < RAYS * 3; i += 3 * fewer) {
      const u = fan[i], w = fan[i + 1], v = fan[i + 2];
      const dx = tx * u + nx * w + bx * v, dy = ty * u + ny * w + by * v, dz = tz * u + nz * w + bz * v;
      this.rays++;
      hit.distance = REACH;
      hit.building = null;
      const ground = dy < -1e-4 ? -y / dy : Infinity;
      if (ground < REACH) hit.distance = ground;
      const ix = 1 / (dx || 1e-9), iy = 1 / (dy || 1e-9), iz = 1 / (dz || 1e-9);
      for (const building of this.#near) {
        if (crosses(building.box, x, y, z, ix, iy, iz, hit.distance)) building.cast(x, y, z, dx, dy, dz, hit);
      }
      if (hit.building) {
        const patch = this.#patch(hit.building, hit.solid, x + dx * hit.distance, y + dy * hit.distance, z + dz * hit.distance, hit.nx, hit.ny, hit.nz);
        for (let c = 0; c < 3; c++) sum[c] += patch[c] * share;
      } else if (ground < REACH) {
        const patch = this.#patch(null, -1, x + dx * ground, 0, z + dz * ground, 0, 1, 0);
        for (let c = 0; c < 3; c++) sum[c] += (patch[c] + sky(-dy, c) * GROUND_SKY) * share;
      } else {
        for (let c = 0; c < 3; c++) sum[c] += sky(dy, c) * share;
      }
    }
    return moon;
  }

  /** Adds what comes straight from those `lights`. `asked` of them are asked for by a ray. */
  #lamps(lights: readonly Lamp[], x: number, y: number, z: number, nx: number, ny: number, nz: number, sum: Float64Array, asked: number): void {
    const most = this.#most, which = this.#which;
    most.fill(0);
    let r = 0, g = 0, b = 0;
    for (let i = 0; i < lights.length; i++) {
      const lamp = lights[i], got = arrives(lamp, x, y, z, nx, ny, nz);
      if (got <= 0) continue;
      r += lamp.r * got; g += lamp.g * got; b += lamp.b * got;
      const weight = got * (lamp.r + lamp.g + lamp.b);
      if (weight <= most[asked - 1]) continue;
      let to = asked - 1;
      for (; to > 0 && most[to - 1] < weight; to--) { most[to] = most[to - 1]; which[to] = which[to - 1]; }
      most[to] = weight;
      which[to] = i;
    }
    if (r + g + b < 0.0005) return;
    let whole = 0, open = 0;
    for (let k = 0; k < asked && most[k] > 0; k++) {
      const lamp = lights[which[k]], got = arrives(lamp, x, y, z, nx, ny, nz);
      const dx = from[0] - x, dy = from[1] - y, dz = from[2] - z, far = Math.hypot(dx, dy, dz) || 1;
      whole += most[k];
      r -= lamp.r * got; g -= lamp.g * got; b -= lamp.b * got;
      // A line of several solids is asked for up to its surface.
      const thick = lamp.solid < 0 && lamp.long > 0 ? lamp.area / (2 * lamp.long) : 0;
      if (!this.#clear(x, y, z, dx / far, dy / far, dz / far, far - 0.05 - thick, lamp)) continue;
      open += most[k];
      sum[0] += lamp.r * got; sum[1] += lamp.g * got; sum[2] += lamp.b * got;
    }
    const rest = whole > 0 ? open / whole : 0;
    sum[0] += Math.max(0, r) * rest; sum[1] += Math.max(0, g) * rest; sum[2] += Math.max(0, b) * rest;
  }

  /** What a surface gives back at a place that a ray met, from the light on the patch around it. What shines is counted by `#lamps` alone. */
  #patch(building: Building | null, solid: number, x: number, y: number, z: number, nx: number, ny: number, nz: number): Float64Array {
    const facing = Math.abs(ny) > 0.7 ? (ny > 0 ? 0 : 1) : Math.abs(nx) > Math.abs(nz) ? (nx > 0 ? 2 : 3) : nz > 0 ? 4 : 5;
    const key = `${Math.floor(x / PATCH)},${Math.floor(y / PATCH)},${Math.floor(z / PATCH)},${facing},${solid}`;
    let patches = this.#patches.get(building);
    if (!patches) this.#patches.set(building, (patches = new Map()));
    let patch = patches.get(key);
    if (patch) return patch;
    patch = new Float64Array(3);
    const [px, py, pz] = [x + nx * 0.1, Math.max(0.05, y + ny * 0.1), z + nz * 0.1];
    const facingMoon = nx * MOON[0] + ny * MOON[1] + nz * MOON[2];
    this.#lamps(this.#lights, px, py, pz, nx, ny, nz, patch, 5);
    const lit = facingMoon > 0 && this.#clear(px, py, pz, ...MOON, 160, null) ? moonlight(facingMoon) : 0;
    for (let c = 0; c < 3; c++) patch[c] = (patch[c] + lit + OPEN[c] * 0.7) * (building ? building.paint[solid * 3 + c] : GROUND[c]);
    patches.set(key, patch);
    return patch;
  }
}

/** What the moon gives a surface that faces it by `facing`: with the open sky's 0.27 squared this is (0.64 facing + 0.27) squared. ./StreetLight has the same. */
export const moonlight = (facing: number) => facing * (facing * 0.4096 + 0.3456);

/** Where along the angle that a line fills it is looked at which way it faces, from -1 to 1, and what each of them counts: the three places that say the most of the whole. */
const BETWEEN = [-0.7746, 0, 0.7746] as const, WEIGHT = [5 / 18, 8 / 18, 5 / 18] as const;

/** Where on a light what comes from it comes from in the mean, by `arrives`. */
const from = new Float64Array(3);

/** The share of a light that comes to a place on a surface that faces `nx`, `ny`, `nz`. */
function arrives(lamp: Lamp, x: number, y: number, z: number, nx: number, ny: number, nz: number): number {
  const { long, ux, uy, uz } = lamp;
  let dx = lamp.x - x, dy = lamp.y - y, dz = lamp.z - z;
  let square = dx * dx + dy * dy + dz * dz, spread: number, towards = 0;
  if (square > farthest(lamp) + long * long) return 0;
  if (long > 0 && square < 25 * long * long) {
    // A line of light close by. What each bit of it gives is as the angle it fills, over how far the line goes by. So the parts
    // of a longer one give the same together as the whole, and there is no place where one ends and the next begins.
    const along = dx * ux + dy * uy + dz * uz, wide = lamp.area / (2 * long);
    const past = Math.sqrt(Math.max(0, square - along * along) + 0.08 + wide * wide * 0.35);
    const first = Math.atan((along - long) / past), last = Math.atan((along + long) / past);
    for (let k = 0; k < 3; k++) {
      const at = Math.tan((first + last + BETWEEN[k] * (last - first)) / 2) * past - along;
      towards += WEIGHT[k] * turned(lamp, dx + ux * at, dy + uy * at, dz + uz * at, nx, ny, nz);
    }
    if (towards <= 0) return 0;
    const to = Math.tan((first + last) / 2) * past - along;
    dx += ux * to; dy += uy * to; dz += uz * to;
    square = dx * dx + dy * dy + dz * dz;
    spread = 2 * long * past / (last - first);
  } else spread = square + lamp.area * 0.35 + 0.08;
  from[0] = x + dx; from[1] = y + dy; from[2] = z + dz;
  const left = 1 - square / farthest(lamp);
  if (left <= 0) return 0;
  return (towards || turned(lamp, dx, dy, dz, nx, ny, nz)) * left * left / (Math.PI * spread);
}

/** How much of a light goes along `dx`, `dy`, `dz` back from it to a place, by the way both face. */
function turned(lamp: Lamp, dx: number, dy: number, dz: number, nx: number, ny: number, nz: number): number {
  const far = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1e-6;
  // Light from the side counts a little even past the edge: a cell stands for more than one place, and not quite for one way.
  const facing = (dx * nx + dy * ny + dz * nz) / far * 0.85 + 0.15;
  if (facing <= 0) return 0;
  const shown = lamp.nx || lamp.ny || lamp.nz ? -(dx * lamp.nx + dy * lamp.ny + dz * lamp.nz) / far : 0.25;
  return shown > 0 ? facing * shown : 0;
}

/** The square of how far off a light is nothing any more. */
function farthest(lamp: Lamp): number {
  return Math.min(REACH * REACH, Math.max(lamp.r, lamp.g, lamp.b) / (Math.PI * LEAST));
}

/** Whether a ray, given by its place and one over its direction, comes through a box nearer than `far`. */
function crosses(box: Float64Array, x: number, y: number, z: number, ix: number, iy: number, iz: number, far: number): boolean {
  const ax = (box[0] - x) * ix, bx = (box[3] - x) * ix, ay = (box[1] - y) * iy, by = (box[4] - y) * iy, az = (box[2] - z) * iz, bz = (box[5] - z) * iz;
  const enter = Math.max(ax < bx ? ax : bx, ay < by ? ay : by, az < bz ? az : bz);
  const leave = Math.min(ax < bx ? bx : ax, ay < by ? by : ay, az < bz ? bz : az);
  return leave >= 0 && enter <= leave && enter <= far;
}
