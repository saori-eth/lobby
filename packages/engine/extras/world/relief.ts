// The rise and fall of the land.
//
// THE WORLD IS FLAT AND IS DRAWN BENT. Whoever walks, whatever falls, the claims, the light that is baked, the lines on the ground and what
// goes over the network know nothing but a plain at y = 0. Only where the corners of what stands on the street are put on the screen is each of
// them raised by as much as the land is higher there than under the camera (`raised`). `positionWorld` stays that of the plain, so every
// material goes on as it did: the pools of light, the haze, the water, the lines and the mirror all go up and down with the land, and what hangs
// under the ground as a reflection (./ground) still meets what it is the reflection of.
//
// THE LAND is the same for everybody, since it is worked out from where it is (`wild`). Around a building it is level and at 0, so nothing
// stands askew and no pavement ends in a step. The blocks known to the page are therefore all that it takes besides. It is kept in
// a square texture around the camera whose places always have the same pixel, by their remainder, so that nothing moves when the camera
// does, and is written tile by tile: one that comes into reach at the far side at once, and one where a block has come or gone by and by.
//
// THE AVENUES are built into it, as roads are. One is level from side to side, and along it goes up and down by grades of its own, which are
// longer and gentler than the hills (`avenue`): it runs in a cutting where the land is higher and on an embankment where that is lower, with a bank
// on either side (`BANK`). Two of them cross on one level plate. They come down to 0 well before a block.
//
// Along the street the land sinks back to the plain where the fog is whole, so the horizon and the mountains stay where they are.

import { Fn, bitAnd, cameraPosition, cameraProjectionMatrix, cameraViewMatrix, float, floor, int, ivec2, max, mix, modelViewProjection, modelWorldMatrix, positionWorld, renderGroup, select, smoothstep, texture, textureLoad, uniform, userData, vec2, vec3, vec4 } from 'three/tsl';
import * as THREE from 'three/webgpu';
import { rulesAt } from '../block/BlockPlace';
import type { AreaGround } from '../block/BlockPlace';
import { DISTRICT_SIZE } from './grid';

type Float = THREE.Node<'float'>;
type Vec2 = THREE.Node<'vec2'>;

/** How many places the texture has along each side, how many metres it is from one to the next, and how many of them are a side of a tile. */
const SIDE = 512, CELL = 4, TILE = 16;
const SPAN = SIDE * CELL, TILES = SIDE / TILE, TILE_M = TILE * CELL;

/**
 * How the land keeps down around a block, in metres: how far off that ends, for how many metres it is quite level, and over how many it gets as steep
 * as `rise` says, which is how much higher or lower it may be for each metre it is farther off. The second is for the avenues, which take longer.
 */
interface Kept { ends: number; level: number; eases: number; rise: number }
const FIELD: Kept = { ends: 170, level: 5, eases: 14, rise: 0.17 }, STREET: Kept = { ends: 430, level: 48, eases: 20, rise: 0.05 };

/** Who arrives stands on level ground: so many metres of it. */
const START = 24;

/** From the middle of an avenue to the foot of its banks, in metres: the pavement ends 12 m from it, and the texture has a place there. In an area with wider margins it is as much more. */
const PLATE = 14;

/** How steep a bank is, as the rise over the length, and so far from the middle of a crossing the avenues are level. */
const BANK = 0.5, CROSSING = 24;
const GRADED = DISTRICT_SIZE - 2 * CROSSING;

/** How high the crossings are on average and how much higher or lower they may be, in metres, and how steep an avenue is at most where it does not come down to a block. */
const CROSSINGS = 6.5, SPREAD = 4;
export const STEEPEST = 0.06;

/** How far out the land sinks back to the plain at most, in metres: before the texture repeats. */
const SINKS = [560, 960] as const;

/** How many tiles are worked out in a frame, as long as there is no land to be seen and then; and with so many to come the land begins anew: somebody has gone far off at once. */
const TILES_AT_ONCE = [12, 1] as const, ANEW = TILES * 8;

/** How fast land that has changed becomes what it is to be, a second, and how often the blocks are looked through, in seconds. */
const SETTLES = 2.2, LOOKS = 0.25;

/** How long the land takes to rise out of the plain once somebody has arrived, in seconds. */
const RISES = 5;

/** How high up the eye no longer rides with the land: at this many metres most of it is left to the land. */
const RIDES = 40;

/** Where a block stands. */
export interface Site { min: { x: number; z: number }; size: { x: number; z: number } }

interface Tile { tx: number; tz: number; old: boolean; settling: boolean; goal: Float32Array }

/** Ways to go, evenly all around: x and z in turn. */
const WAYS = Float64Array.from({ length: 2048 }, (_, n) => (n & 1 ? Math.sin : Math.cos)((n >> 1) / 1024 * 2 * Math.PI));

/** Smooth noise around 0, at most about 0.8 either way, without a direction of its own. `n` says which. */
function noise(x: number, z: number, n: number): number {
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

/** How high the open land is at a place, in metres. */
export function wild(x: number, z: number): number {
  // Long backs, laid askew to the avenues, with hollows between them. Nothing smaller: the land is a mirror, and what it shows would be torn.
  const along = x * 0.82 + z * 0.57, across = z * 0.82 - x * 0.57;
  const long = noise(along / 640, across / 350, 1), middle = noise(along / 280, across / 175, 2);
  const back = 1 - Math.sqrt(middle * middle + 0.03) * 2;
  return 4 + long * 26 + back * 9 * (0.7 + long);
}

const smooth = (from: number, to: number, at: number) => {
  const t = Math.min(1, Math.max(0, (at - from) / (to - from)));
  return t * t * (3 - 2 * t);
};

/** `high`, but no farther from 0 than `most`. Well within that it is left as it is. */
const held = (high: number, most: number) => (most > 0 ? high / Math.sqrt(Math.sqrt(1 + (high / most) ** 4)) : 0);

/** How far from 0 the land may be at a place, by the blocks around it. */
function kept(x: number, z: number, sites: readonly Site[], { ends, level, eases, rise }: Kept): number {
  let all = 0;
  const count = (away: number) => {
    const off = Math.max(0, away - level);
    // The nearest counts nearly alone, however many there are.
    if (away < ends) all += off ? ((off + eases) * (1 - (off / (ends - level)) ** 2) / (rise * off * off)) ** 6 : Infinity;
  };
  const far = (dx: number, dz: number) => Math.sqrt(dx * dx + dz * dz);
  count(Math.max(0, far(x, z) - START) + level);
  for (const { min, size } of sites) count(far(Math.max(min.x - x, 0, x - min.x - size.x), Math.max(min.z - z, 0, z - min.z - size.z)));
  return all ** (-1 / 6);
}

/** What `of` gives for two numbers of the grid, which is worked out once. */
function once(of: (a: number, b: number) => number): (a: number, b: number) => number {
  const known = new Map<string, number>();
  return (a, b) => {
    const key = `${a},${b}`;
    let is = known.get(key);
    if (is === undefined) {
      if (known.size > 4000) known.clear();
      known.set(key, (is = of(a, b)));
    }
    return is;
  };
}

/** How high two avenues cross, as the land around is on average. */
const crossing = once((i, k) => {
  let sum = 0;
  for (const a of [-45, 0, 45]) for (const b of [-45, 0, 45]) sum += wild(i * DISTRICT_SIZE + a, k * DISTRICT_SIZE + b);
  return CROSSINGS + SPREAD * Math.tanh((sum / 9 - CROSSINGS) / SPREAD);
});

/** How much higher or lower an avenue is halfway between two crossings than they are on average: as the land is there, as far as it does not get too steep. */
const [halfwayX, halfwayZ] = [false, true].map((alongZ) => once((line, part) => {
  const [from, to] = alongZ ? [crossing(line, part), crossing(line, part + 1)] : [crossing(part, line), crossing(part + 1, line)];
  let sum = 0;
  for (const off of [-30, 0, 30]) {
    const [across, along] = [line * DISTRICT_SIZE, (part + 0.5) * DISTRICT_SIZE + off];
    sum += alongZ ? wild(across, along) : wild(along, across);
  }
  return held(sum / 3 - (from + to) / 2, (STEEPEST * GRADED - 1.5 * Math.abs(to - from)) / Math.PI);
}));

/** How high the avenue is that runs along z, or else along x, as the `line`th of its kind, so far along it. */
export function avenue(alongZ: boolean, line: number, along: number, sites: readonly Site[]): number {
  const part = Math.floor(along / DISTRICT_SIZE), gone = Math.min(1, Math.max(0, (along - part * DISTRICT_SIZE - CROSSING) / GRADED));
  const [from, to] = alongZ ? [crossing(line, part), crossing(line, part + 1)] : [crossing(part, line), crossing(part + 1, line)];
  const open = from + (to - from) * smooth(0, 1, gone) + (alongZ ? halfwayZ : halfwayX)(line, part) * Math.sin(Math.PI * gone) ** 2;
  // What a block does to it is asked for the middle of the crossing on all of that, and from there on ever closer to the place itself.
  const half = 2 * Math.min(gone, 1 - gone), off = DISTRICT_SIZE / 2 * 1.15 * half * half / (half + 0.15);
  const [across, place] = [line * DISTRICT_SIZE, gone < 0.5 ? part * DISTRICT_SIZE + off : (part + 1) * DISTRICT_SIZE - off];
  return held(open, alongZ ? kept(across, place, sites, STREET) : kept(place, across, sites, STREET));
}

/** How far the plate of an avenue reaches where the blocks keep `margin` metres from it: to the next place of the texture. */
const plate = (margin: number) => Math.max(PLATE, Math.min(CROSSING - 2, Math.ceil((margin - 2) / CELL) * CELL + 2));

/** How high the land is at a place among blocks. `areas` say how wide the avenues are, and `graded` how high the two nearest of them are there, along z and along x. */
export function landAmong(x: number, z: number, sites: readonly Site[], areas: readonly AreaGround[] = [], graded?: readonly [number, number]): number {
  const [i, k] = [Math.round(x / DISTRICT_SIZE), Math.round(z / DISTRICT_SIZE)];
  const [alongZ, alongX] = graded ?? [avenue(true, i, z, sites), avenue(false, k, x, sites)];
  const wide = plate(areas.length ? rulesAt(x, z, areas).margin : 0);
  const [offX, offZ] = [Math.abs(x - i * DISTRICT_SIZE) - wide, Math.abs(z - k * DISTRICT_SIZE) - wide];
  const banked = (high: number, road: number, off: number) => road + held(high - road, BANK * off);
  const open = held(wild(x, z), kept(x, z, sites, FIELD));
  // The nearer of the two has the last word, so it is what it is to be to the very edge.
  return offX < offZ ? banked(banked(open, alongX, offZ), alongZ, offX) : banked(banked(open, alongZ, offX), alongX, offZ);
}

export class Relief {
  readonly #now = new Float32Array(SIDE * SIDE);
  readonly #shown = new Uint16Array(SIDE * SIDE * 4);
  /**
   * The land twice: how high it is to the millimetre, for what lies before one's feet; and to a centimetre or two, which a graphics card reads for less, with how steep it is
   * along x and z. That is read for every pixel of the mirror, so what is seen in it stays where it is while the corners of the ground come and go.
   */
  readonly #fine = new THREE.DataTexture(this.#now, SIDE, SIDE, THREE.RedFormat, THREE.FloatType);
  readonly #rough = new THREE.DataTexture(this.#shown, SIDE, SIDE, THREE.RGBAFormat, THREE.HalfFloatType);
  /** How much of the land there is, from 0 to 1, how high it is under the camera, and from where to where it sinks back to the plain. */
  readonly amount = uniform(0).setGroup(renderGroup);
  readonly under = uniform(0).setGroup(renderGroup);
  readonly #sinks = uniform(new THREE.Vector2(...SINKS)).setGroup(renderGroup);
  readonly #eye = new THREE.Vector3();
  readonly #tiles: Tile[] = Array.from({ length: TILES * TILES }, () => ({ tx: NaN, tz: NaN, old: true, settling: false, goal: new Float32Array(TILE * TILE) }));
  /** The tiles that are to be worked out, and those on the way to what they are to be. */
  readonly #due = new Set<Tile>();
  readonly #settling = new Set<Tile>();
  /** Which of the two textures the graphics card is still to get, 1 for the fine one and 2 for the other, and which of them is next. */
  #owed = 0;
  #next = 1;
  #sites = new Map<string, Site>();
  #areas: readonly AreaGround[] = [];
  #at = '';
  #risen = 0;
  #looked = Infinity;

  constructor() {
    this.#rough.wrapS = this.#rough.wrapT = THREE.RepeatWrapping;
    this.#rough.magFilter = this.#rough.minFilter = THREE.LinearFilter;
    this.#fine.magFilter = this.#fine.minFilter = THREE.NearestFilter;
    this.#rough.generateMipmaps = this.#fine.generateMipmaps = false;
  }

  /** Whether all of it is there as it is to stay. */
  get settled(): boolean { return this.#risen === 1 && !this.#due.size && !this.#settling.size; }

  /** Whether it is as it was in the last picture: that, or still the plain. */
  get still(): boolean { return !this.#risen || this.settled; }

  /** Keeps the land around the eye. `sites` are the blocks there are, by their names, `areas` say how wide the avenues are, `fog` is where the fog is whole, and until `there` it is the plain that the loading screen shows. */
  follow(eye: THREE.Vector3, sites: () => Iterable<readonly [string, Site]>, areas: readonly AreaGround[], fog: number, delta: number, there = true): void {
    this.#eye.copy(eye);
    if (this.#risen < 1 && there && (this.#risen > 0 || (!this.#due.size && this.#at))) {
      this.#risen = Math.min(1, this.#risen + delta / RISES);
      this.amount.value = smooth(0, 1, this.#risen);
    }
    this.#sinks.value.set(Math.min(fog, SINKS[0]), Math.min(fog + 500, SINKS[1]));
    if ((this.#looked += delta) >= LOOKS) {
      this.#looked = 0;
      this.#look(sites());
    }
    if (areas !== this.#areas) {
      if (areas.length || this.#areas.length) for (const tile of this.#tiles) if (tile.old) this.#due.add(tile);
      this.#areas = areas;
    }
    const [tx, tz] = [eye.x, eye.z].map((n) => Math.floor(n / TILE_M)), here = `${tx},${tz}`;
    if (here !== this.#at && Number.isFinite(tx + tz)) {
      this.#at = here;
      const first = [tx, tz].map((n) => n - TILES / 2);
      for (let k = 0; k < TILES; k++) for (let i = 0; i < TILES; i++) {
        const [x, z] = [first[0] + i, first[1] + k], tile = this.#tile(x, z);
        if (tile.tx === x && tile.tz === z) continue;
        [tile.tx, tile.tz, tile.old] = [x, z, false];
        this.#settling.delete(tile);
        this.#due.add(tile);
      }
      if (this.#due.size > ANEW) this.amount.value = this.#risen = 0;
    }
    let changed = false, left: number = TILES_AT_ONCE[this.#risen ? 1 : 0];
    for (const tile of this.#due) {
      if (!left--) break;
      this.#due.delete(tile);
      this.#work(tile);
      if (tile.old && this.#risen) this.#settling.add(tile);
      else this.#pass(tile, 1);
      tile.old = true;
      // What has come into reach is so far off that nobody sees it yet, so all of it goes to the graphics card together.
      changed = !this.#due.size;
    }
    if (this.#settling.size) {
      const share = 1 - Math.exp(-SETTLES * delta);
      for (const tile of this.#settling) if (this.#pass(tile, share) < 0.004) {
        this.#pass(tile, 1);
        this.#settling.delete(tile);
      }
      changed = true;
    }
    // One of the two textures a picture: both together are 3 MB, and nobody sees that one of them is a picture behind.
    if (changed) this.#owed = 3;
    const sent = this.#owed === 3 ? this.#next : this.#owed;
    if (sent & 1) this.#fine.needsUpdate = true;
    if (sent & 2) this.#rough.needsUpdate = true;
    if (sent) this.#next = 3 - sent;
    this.#owed &= ~sent;
    // The eye goes over the land as `slope` does. By the straight stretches between the places it would jolt at each of them.
    this.under.value = this.#round(eye.x, eye.z) * Math.exp(-Math.max(0, eye.y) / RIDES);
  }

  /** How much higher or lower than on the plain any block is drawn at most, in metres: they stand at 0, and the eye may not. */
  get most(): number { return Math.abs(this.under.value); }

  /** How high the land is at a place, in metres. */
  at(x: number, z: number): number {
    const u = x / CELL - 0.5, v = z / CELL - 0.5, i = Math.floor(u), k = Math.floor(v), s = u - i, t = v - k;
    const of = (a: number, b: number) => this.#now[(k + b & SIDE - 1) * SIDE + (i + a & SIDE - 1)];
    return ((of(0, 0) * (1 - s) + of(1, 0) * s) * (1 - t) + (of(0, 1) * (1 - s) + of(1, 1) * s) * t) * this.amount.value;
  }

  /** The same without a bend from one place of the texture to the next. */
  #round(x: number, z: number): number {
    const i = Math.floor(x / CELL), k = Math.floor(z / CELL), weights = (part: number) => [0.5 * (0.5 - part) ** 2, 0.75 - part * part, 0.5 * (0.5 + part) ** 2];
    const [across, along] = [weights(x / CELL - i - 0.5), weights(z / CELL - k - 0.5)];
    let high = 0;
    along.forEach((v, b) => across.forEach((w, a) => (high += v * w * this.#now[(k + b - 1 & SIDE - 1) * SIDE + (i + a - 1 & SIDE - 1)])));
    return high * this.amount.value;
  }

  /** How much higher or lower than on the plain something at a place is drawn, in metres. */
  rise(x: number, z: number): number {
    const { x: from, y: to } = this.#sinks.value;
    return (this.at(x, z) - this.under.value) * (1 - smooth(from, to, Math.hypot(x - this.#eye.x, z - this.#eye.z)));
  }

  /** Has `way`, a look from `eye`, be the one that meets the same place on the plain as it does on the land as it is drawn. One that meets no land stays as it is. */
  level(eye: THREE.Vector3, way: THREE.Vector3): THREE.Vector3 {
    if (!this.amount.value) return way;
    const over = (far: number) => eye.y + way.y * far - this.rise(eye.x + way.x * far, eye.z + way.z * far);
    let near = 0, far = 1;
    while (over(far) > 0) if ((near = far, far = far * 1.15 + 1) > SINKS[1]) return way;
    for (let i = 0; i < 16; i++) {
      const middle = (near + far) / 2;
      if (over(middle) > 0) near = middle;
      else far = middle;
    }
    return way.set(way.x * far, -eye.y, way.z * far).normalize();
  }

  /** How high the land is at a place, for a material: to the millimetre if it is `fine`. */
  high(place: Vec2, fine = true): Float {
    if (!fine) return texture(this.#rough, place.div(SPAN)).level(float(0)).r.mul(this.amount) as Float;
    const at = place.div(CELL).sub(0.5).toVar(), cell = floor(at).toVar(), part = at.sub(cell).toVar();
    const wrapped = (n: Float, by: number) => bitAnd(int(n).add(by), int(SIDE - 1));
    const of = (a: number, b: number) => textureLoad(this.#fine, ivec2(wrapped(cell.x as Float, a), wrapped(cell.y as Float, b))).r;
    return mix(mix(of(0, 0), of(1, 0), part.x), mix(of(0, 1), of(1, 1), part.x), part.y).mul(this.amount) as Float;
  }

  /** How much of the land is left there, before it sinks back to the plain. */
  left(place: Vec2): Float { return smoothstep(this.#sinks.x, this.#sinks.y, place.sub(cameraPosition.xz).length()).oneMinus() as Float; }

  /** How much higher or lower than on the plain something at a place is drawn. */
  up(place: Vec2, fine = true): Float { return this.high(place, fine).sub(this.under).mul(this.left(place)) as Float; }

  /**
   * How steep the land is along x and z. It goes over from one place of the texture to the next without a bend (a quadratic spline, by four looks between the places):
   * the mirror shows even a slight one, as a wave that runs over the hills while one moves.
   */
  slope(place: Vec2): Vec2 {
    const at = place.div(CELL).toVar(), cell = floor(at).toVar(), part = at.sub(cell).sub(0.5).toVar();
    // Of the three places that count along each way, two at a time are read as one.
    const least = part.negate().add(0.5).pow(2).mul(0.5), most = part.add(0.5).pow(2).mul(0.5), middle = least.add(most).oneMinus();
    const low = least.add(middle.mul(0.5)).toVar(), high = low.oneMinus().toVar();
    const before = cell.sub(0.5).add(middle.mul(0.5).div(low)).toVar(), after = cell.add(0.5).add(most.div(high)).toVar();
    const look = (x: Float, z: Float) => texture(this.#rough, vec2(x, z).div(SIDE)).level(float(0)).yz;
    const [x0, x1, z0, z1] = [before.x, after.x, before.y, after.y] as Float[];
    return mix(mix(look(x0, z0), look(x1, z0), high.x), mix(look(x0, z1), look(x1, z1), high.x), high.y).mul(this.amount).mul(this.left(place)) as Vec2;
  }

  /**
   * How much of a place `high` over a building's floor, 0 to 1, the land shows as a mirror, if the floor is raised by `base` and the land were a plain there: that
   * plain has to be where the look meets it, and no hill may be before it.
   */
  shows(place: Vec2, high: Float, base: Float): Float {
    const eye = cameraPosition.y.sub(base), over = max(eye, 0.01);
    const meets = mix(cameraPosition.xz, place, over.div(over.add(high))) as Vec2;
    const level = smoothstep(3, 0.8, this.up(meets, false).sub(base).abs());
    const before = [0.3, 0.6, 0.85].map((share) => this.up(mix(cameraPosition.xz, meets, share) as Vec2, false).sub(mix(cameraPosition.y, base, share)));
    return level.mul(smoothstep(0.25, -0.05, max(...before as [Float, Float, Float]))).mul(smoothstep(0, 0.3, eye)) as Float;
  }

  /** How high the land stands before the sky for one who looks from `place`, raised by `up`, along `way`: as the rise over the length of the look. */
  crest(place: Vec2, up: Float, way: Vec2): Float {
    return Fn(() => {
      const most = float(-1).toVar(), at = float(0).toVar();
      const look = (far: Float) => {
        const rise = this.up(place.add(way.mul(far)) as Vec2, false).sub(up).div(far).toVar();
        at.assign(select(rise.greaterThan(most), far, at));
        most.assign(max(most, rise));
      };
      for (const far of [6, 9, 13, 19, 28, 41, 60, 87, 126, 183, 265]) look(float(far));
      // Then closer around the highest: the edge of a bank is between two of these looks, and in the mirror it would go by steps.
      for (const closer of [1.21, 1.1, 1.05]) {
        const from = at.toVar();
        look(from.mul(closer) as Float);
        look(from.div(closer) as Float);
      }
      return most;
    })() as Float;
  }

  /** How much higher or lower than on the plain something is drawn that stands on land this `high`, at `place`. */
  over(high: Float, place: Vec2): Float { return high.sub(this.under).mul(this.left(place)) as Float; }

  #tile(tx: number, tz: number): Tile { return this.#tiles[(tz & TILES - 1) * TILES + (tx & TILES - 1)]; }

  /** Marks the land around whatever block has come, gone or moved. */
  #look(sites: Iterable<readonly [string, Site]>): void {
    const before = this.#sites, now = this.#sites = new Map<string, Site>(), other: Site[] = [];
    for (const [id, { min, size }] of sites) {
      const was = before.get(id);
      if (was && was.min.x === min.x && was.min.z === min.z && was.size.x === size.x && was.size.z === size.z) now.set(id, was);
      else {
        const site = { min: { x: min.x, z: min.z }, size: { x: size.x, z: size.z } };
        now.set(id, site);
        other.push(site);
        if (was) other.push(was);
      }
    }
    for (const [id, was] of before) if (!now.has(id)) other.push(was);
    for (const { min, size } of other) {
      const [x0, x1, z0, z1] = [min.x - STREET.ends, min.x + size.x + STREET.ends, min.z - STREET.ends, min.z + size.z + STREET.ends].map((n) => Math.floor(n / TILE_M));
      if (!(x1 - x0 < TILES && z1 - z0 < TILES)) continue;
      for (let tz = z0; tz <= z1; tz++) for (let tx = x0; tx <= x1; tx++) {
        const tile = this.#tile(tx, tz);
        if (tile.tx === tx && tile.tz === tz) this.#due.add(tile);
      }
    }
  }

  /** Works out what a tile is to be. */
  #work({ tx, tz, goal }: Tile): void {
    const [x0, z0] = [tx * TILE_M, tz * TILE_M], places = Array.from({ length: TILE }, (_, n) => (n + 0.5) * CELL);
    const within = (ends: number) => [...this.#sites.values()].filter(({ min, size }) => min.x - ends < x0 + TILE_M && min.x + size.x + ends > x0 && min.z - ends < z0 + TILE_M && min.z + size.z + ends > z0);
    const near = within(FIELD.ends), far = within(STREET.ends + CROSSING * 2);
    // The two avenues nearest to a tile are the same for all of it, and are as high for a whole row or column of it.
    const alongZ = places.map((n) => avenue(true, Math.round((x0 + CELL) / DISTRICT_SIZE), z0 + n, far)), alongX = places.map((n) => avenue(false, Math.round((z0 + CELL) / DISTRICT_SIZE), x0 + n, far));
    for (let k = 0; k < TILE; k++) for (let i = 0; i < TILE; i++) goal[k * TILE + i] = landAmong(x0 + places[i], z0 + places[k], near, this.#areas, [alongZ[k], alongX[i]]);
  }

  /** Has a tile come so much of the way that is left to what it is to be, and says how much was left at most. */
  #pass({ tx, tz, goal }: Tile, share: number): number {
    const [i0, k0] = [(tx & TILES - 1) * TILE, (tz & TILES - 1) * TILE], now = this.#now, shown = this.#shown;
    let most = 0;
    for (let k = 0; k < TILE; k++) for (let i = 0; i < TILE; i++) {
      const at = (k0 + k) * SIDE + i0 + i, left = goal[k * TILE + i] - now[at];
      most = Math.max(most, Math.abs(left));
      shown[at * 4] = THREE.DataUtils.toHalfFloat(now[at] += left * share);
    }
    // The places next to it are as steep as what is beside them.
    for (let k = -1; k <= TILE; k++) for (let i = -1; i <= TILE; i++) {
      const [x, z] = [i0 + i & SIDE - 1, k0 + k & SIDE - 1], at = (z * SIDE + x) * 4;
      shown[at + 1] = THREE.DataUtils.toHalfFloat((now[z * SIDE + (x + 1 & SIDE - 1)] - now[z * SIDE + (x - 1 & SIDE - 1)]) / (2 * CELL));
      shown[at + 2] = THREE.DataUtils.toHalfFloat((now[(z + 1 & SIDE - 1) * SIDE + x] - now[(z - 1 & SIDE - 1) * SIDE + x]) / (2 * CELL));
    }
    return most;
  }
}

/** The land of the page. It is one, as the fog is (./fog): whatever is drawn on the street stands on it. */
export const land = new Relief();

/** What there is to be added to a place on the screen for it to be raised by `up` metres. */
export function lift(up: Float): THREE.Node<'vec4'> {
  return cameraProjectionMatrix.mul(vec4(cameraViewMatrix.mul(vec4(0, up, 0, 0)).xyz, 0)) as THREE.Node<'vec4'>;
}

/** Has what a material draws be raised with the land. What lies on the ground goes by the place of each corner, and all of a thing that stands on it by one, `foot`. */
export function raised<M extends THREE.NodeMaterial>(material: M, foot: Vec2 = positionWorld.xz as Vec2, fine = true): M {
  material.vertexNode = (modelViewProjection as unknown as THREE.Node<'vec4'>).add(lift(land.up(foot, fine))) as THREE.Node<'vec4'>;
  return material;
}

/**
 * The same for what somebody is drawn with, who is rigid, and so has every corner of theirs raised by one and the same: by how high the land is that they stand on, which the page has
 * worked out (../avatar/Avatar). It is in the `userData` of each of their meshes as `stands`, or in what an instance is drawn by.
 */
export function standing<M extends THREE.NodeMaterial>(material: M, high: Float = stands(), place: Vec2 = footing): M {
  material.vertexNode = (modelViewProjection as unknown as THREE.Node<'vec4'>).add(lift(land.over(high, place))) as THREE.Node<'vec4'>;
  return material;
}
export const stands = (): Float => userData('stands', 'float') as unknown as Float;

/** Where the middle of what is drawn stands, for `raised`: that of a thing with a matrix of its own. */
export const footing = modelWorldMatrix.mul(vec4(0, 0, 0, 1)).xz as Vec2;

/** Where a corner of the land is seen from the eye: from the place on the plain and how much it is raised. */
export function seenAt(up: Float): THREE.Node<'vec3'> {
  return positionWorld.sub(cameraPosition).add(vec3(0, up, 0)) as THREE.Node<'vec3'>;
}
