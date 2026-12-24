// The rise and fall of the land.
//
// THE WORLD IS FLAT AND IS DRAWN BENT. Whoever walks, whatever falls, the claims, the light that is baked, the lines on the ground and what
// goes over the network know nothing but a plain at y = 0. Only where the corners of what stands on the street are put on the screen is each of
// them raised by as much as the land is higher there than under the eye (`raised`). `positionWorld` stays that of the plain, so every
// material goes on as it did: the pools of light, the haze, the water, the lines and the mirror all go up and down with the land, and what hangs
// under the ground as a reflection (./ground) still meets what it is the reflection of.
//
// THE LAND is the country (./land), which is the same for everybody: the city is level, hills lie around it, and mountains behind those. What people build is cut into
// it:
//
// - A BLOCK stands on level ground, as high as the bare land under it is on average, or as the avenue that it stands at is before the middle of it. That hangs on nothing but where the block is, so
//   nobody who builds beside it ever moves it, and everybody sees it as high. Around it a bank goes up or down to the land, the steeper the steeper that is.
// - THE AVENUES are level from side to side, go by how high the land is by and large (`Country.broad`), and run through the hills in cuttings and on embankments. Two of them
//   cross on one level plate. Where the mountains begin they end, and nobody who builds there brings one along: a block on a mountain stands by itself.
// - THE PATHS between the blocks of a district (./paths) are cut a little into the land, or lie on a low bank, so that they go evenly up and down.
//
// All of that is kept in a square texture around the eye whose places always have the same pixel, by their remainder, so that nothing moves when the eye does. It is written
// tile by tile: one that comes into reach at the far side at once, and one where a block has come or gone by and by. Farther off the land is the bare country, which is one texture for all of it.

import { Fn, If, bitAnd, cameraPosition, cameraProjectionMatrix, cameraViewMatrix, float, floor, fract, int, ivec2, max, mix, modelViewProjection, modelWorldMatrix, positionWorld, renderGroup, select, smoothstep, texture, textureLoad, uniform, userData, vec2, vec3, vec4 } from 'three/tsl';
import * as THREE from 'three/webgpu';
import { rulesAt, rulesOf } from '../block/BlockPlace';
import type { AreaGround } from '../block/BlockPlace';
import { DISTRICT_SIZE } from './grid';
import { BROAD, BROAD_CELL, CELL as WIDE, CELLS, CITY, LOOK, RANGE, RANGES, SPAN as COUNTRY, spread } from './land';
import type { Country } from './land';
import { ACROSS, STEP, pathsOf } from './paths';
import type { Paths } from './paths';
import { SQUARE, Skyline } from './skyline';

type Float = THREE.Node<'float'>;
type Vec2 = THREE.Node<'vec2'>;

/** How many places the texture has along each side, how many metres it is from one to the next, and how many of them are a side of a tile. */
const SIDE = 512, CELL = 4, TILE = 16;
const SPAN = SIDE * CELL, TILES = SIDE / TILE, TILE_M = TILE * CELL;
/** How many districts there are along each side of the country, after which it comes again. */
const DISTRICTS = COUNTRY / DISTRICT_SIZE;

/** So far around a block the ground is level, in metres: every place of the texture that has a say in what is under it, and its pavement. */
const LEVEL = 4.5;
/** How steep the bank around a block is at most, as the rise over the length, after how many metres it is half as steep as that, and how far off the block has nothing to say any more. */
const BANK = 0.5, EASES = 6, REACH = 200;
/** On a mountain such a bank would never meet the land. There it is so many times as steep as it takes to come to where the land is so many metres off, whichever way that takes the most. */
const STEEPER = 1.6, MEETS = [20, 40, 80] as const;
/** At how many places along each side of a block it is asked how high the land under it is. */
const UNDER = 5;

/** From the middle of an avenue to the foot of its banks, in metres: the pavement ends 12 m from it, and the texture has a place there. In an area with wider margins it is as much more. */
const PLATE = 14;
/** So far from its middle it is as it is, whoever builds beside it: the curb is 9 m from there, and the next place of the texture behind it is in the block. */
const STREET = 10.5;
/** So far from the middle of a crossing the avenues are level, and for what part of the way between two of them they get steeper. */
const CROSSING = 24, BENDS = 0.18;
/** How steep an avenue may get for it to be there, as the rise over the length, and over how many metres it ends. */
export const STEEPEST = 0.25;
const ENDS = 110;
/** A block whose edge is so near to the middle of an avenue, in metres, stands as high as that is, and one that is farther than the other has nothing to do with it. */
const DOOR = [16, 60] as const;

/** How many districts along each side the paths are at hand of, around the eye, and how long the light in a new one takes to come, in seconds. A `CURB` is as far from the edge of its district as in ./ground. */
const LANES = 4, COMES = 1.6, CURB = 3;
/** The paths of a district are found once no block has come or gone there for so long, or after so long at most, both in seconds: as one walks into a street its blocks become known one after the other. */
const RESTS = 0.6, WAITS = 2.5;

/** How far the land around the eye reaches, in metres, and over how many of them it goes over into the bare country. */
const REACHES = 900, JOINS = 60;
/**
 * Who has just arrived, or comes from far off, has none of it. All of it takes a tenth of a second to work out, and half a one on a phone, so the first picture has it as far as `FIRST`, and what
 * is under the blocks. The pictures after it have so many more tiles each, and once those are there it reaches so many metres farther every second.
 */
const FIRST = 256, MORE = 24, GROWS = 900;

/** How fast land that has changed becomes what it is to be, a second, and how often the blocks are looked through, in seconds. */
const SETTLES = 2.2, LOOKS = 0.25;

/** The rocks and gullies of the mountains near the eye are the country once more, so many times as small, and so much of it. */
const FINER = 3.1, ROUGH = 0.3;

/** From how many metres up somebody goes by the land as it is more and more by and large, and how much of their height stays between them and the ground at least. */
const RIDES = [2, 9] as const, CLEAR = 0.25;

/** Where a block stands. */
export interface Site { min: { x: number; z: number }; size: { x: number; z: number } }

/** `goal` is how high the land is to be at each of its places, `lies` how much of an avenue there is, from 0 to 1, and `built` whether it is under a building, which nobody sees. */
interface Tile { tx: number; tz: number; old: boolean; goal: Float32Array; lies: Float32Array; built: Uint8Array }

const smooth = (from: number, to: number, at: number) => {
  const t = Math.min(1, Math.max(0, (at - from) / (to - from)));
  return t * t * (3 - 2 * t);
};

/** `high`, but no farther from 0 than `most`. Well within that it is left as it is. */
const held = (high: number, most: number) => {
  if (!(most > 0)) return 0;
  const part = high / most, square = part * part;
  return high / Math.sqrt(Math.sqrt(1 + square * square));
};

/** The greater of two numbers, without a bend where they meet: from where they are `near` each other it is a little more than either. */
const greater = (a: number, b: number, near: number) => Math.max(a, b) + Math.max(0, near - Math.abs(a - b)) ** 2 / (4 * near);

const OVER = new Float32Array(SIDE * SIDE), BITS = new Uint32Array(OVER.buffer);
/**
 * Writes how high all of the land is over `base` into the first of each four numbers of `out`, as half floats. It is a quarter of a million of them within one picture of somebody who
 * flies, so they are made of the bits of the numbers all in a row. What is less than a tenth of a millimetre is nothing.
 */
function halves(high: Float32Array, base: number, out: Uint16Array): void {
  for (let at = 0; at < OVER.length; at++) OVER[at] = high[at] - base;
  for (let at = 0; at < BITS.length; at++) {
    const is = BITS[at], size = (is >>> 23 & 255) - 112;
    out[at * 4] = size > 0 ? is >>> 16 & 0x8000 | size << 10 | is >>> 13 & 1023 : 0;
  }
}

/** What the numbers of the ways that a path leads on (`Paths`) are times for the graphics card, so that they are far enough from each other. */
const WAY = 100;

/** How high the land is at a crossing with the paths cut into it: on one just as high as that, and beside it halfway to it. */
function trodden(path: Float32Array, i: number, k: number, is: number): number {
  const own = path[k * ACROSS + i];
  if (own === own) return own;
  let sum = 0, count = 0;
  for (let side = 0; side < 4; side++) {
    const [a, b] = [i + (side === 0 ? -1 : side === 1 ? 1 : 0), k + (side === 2 ? -1 : side === 3 ? 1 : 0)];
    if (a < 0 || b < 0 || a >= ACROSS || b >= ACROSS) continue;
    const beside = path[b * ACROSS + a];
    if (beside === beside) { sum += beside; count++; }
  }
  return count ? is + (sum / count - is) / 2 : is;
}

/** How far a place is outside a block, in metres along x or along z, whichever is more. */
const outside = (x: number, z: number, { min, size }: Site) => Math.max(min.x - x, x - min.x - size.x, min.z - z, z - min.z - size.z, 0);

/** How far a place is outside the level ground of a block, in metres as the crow flies, so that the bank goes around its corners: from the edge of a square one would see the texture's steps. */
const around = (x: number, z: number, { min, size }: Site) => {
  const byX = Math.max(min.x - x, x - min.x - size.x) - LEVEL, byZ = Math.max(min.z - z, z - min.z - size.z) - LEVEL;
  return byX > 0 && byZ > 0 ? Math.sqrt(byX * byX + byZ * byZ) : Math.max(byX, byZ);
};

/** How far the plate of an avenue reaches where the blocks keep `margin` metres from it: to the next place of the texture. */
const plate = (margin: number) => Math.max(PLATE, Math.min(CROSSING - 2, Math.ceil((margin - 2) / CELL) * CELL + 2));

/** What `range` gives, which is asked for some hundred squares a picture. */
const RANGED: [low: number, high: number] = [0, 0], FLAT = [0, 0] as const;
/** What `#pad` gives while the land is a plain. */
const LEVELS = [0, BANK] as const;
/** The number of the avenue along z, or else along x, from one crossing to the next. The country comes again, and its avenues with it. */
const segment = (alongZ: boolean, line: number, part: number) => (((alongZ ? part : line) & DISTRICTS - 1) * DISTRICTS + ((alongZ ? line : part) & DISTRICTS - 1)) * 2 + Number(!alongZ);
/** How many metres are cut into the land or heaped upon it at most, for the blocks and the avenues around the eye. */
const CUT = 14;

/** What the four places of the texture in a cell of the country take of the cells before it, of it and after it (`spread`), and how much steeper that makes them. */
const SHARES = Array.from({ length: WIDE / CELL }, (_, n) => { const s = (n + 0.5) * CELL / WIDE; return { of: [(1 - s) * (1 - s) / 2, 0.5 + s - s * s, s * s / 2], steep: [(s - 1) / WIDE, (1 - 2 * s) / WIDE, s / WIDE] }; });

export class Relief {
  readonly #now = new Float32Array(SIDE * SIDE);
  readonly #lies = new Float32Array(SIDE * SIDE);
  readonly #shown = new Uint16Array(SIDE * SIDE * 4);
  /**
   * The land around the eye twice: how high it is to the millimetre, for what lies before one's feet; and to a centimetre or two, over `#base`, which a graphics card reads for less, with
   * how steep it is along x and z, and how much of an avenue is there. That is read for every pixel of the mirror, so what is seen in it stays where it is while the corners of the ground come and go.
   */
  readonly #fine = new THREE.DataTexture(this.#now, SIDE, SIDE, THREE.RedFormat, THREE.FloatType);
  readonly #rough = new THREE.DataTexture(this.#shown, SIDE, SIDE, THREE.RGBAFormat, THREE.HalfFloatType);
  /** What of it one sees from where the eye is: the land around it as it is, and farther off the country. */
  readonly #skyline = new Skyline((x, z) => Math.max(Math.abs(x - this.#eye.x), Math.abs(z - this.#eye.z)) < REACHES
    ? this.#now[(Math.floor(z / CELL) & SIDE - 1) * SIDE + (Math.floor(x / CELL) & SIDE - 1)]
    : this.#country!.high[(Math.floor(z / WIDE) + CELLS / 2 & CELLS - 1) * CELLS + (Math.floor(x / WIDE) + CELLS / 2 & CELLS - 1)], (x, z, side) => this.range(x, z, side)[1]);
  /** Whether some of it is not yet as it is to be, or was not when `watch` was last asked. */
  #moves = true;
  /** The bare country (`Country.shown`). */
  readonly #wide = new THREE.DataTexture(null, 1, 1, THREE.RGBAFormat, THREE.HalfFloatType);
  /**
   * Which avenues there are, for all of the country, so that from a mountain one sees where they go: for each district whether the one on its side along z runs beside it, and the one along x.
   * The plain has all of them.
   */
  readonly #run = new Uint8Array(DISTRICTS * DISTRICTS * 2).fill(255);
  readonly #far = new THREE.DataTexture(this.#run, DISTRICTS, DISTRICTS, THREE.RGFormat, THREE.UnsignedByteType);
  /**
   * The paths of the districts around the eye, for each crossing of the slabs: in what way there is light in the joint from it to the next along x and along z (`Paths`, times `WAY`), how many joints it is
   * from the avenue, and how much of its light has come. A district has its place in it by the remainder of its number.
   */
  readonly #lit = new Uint8Array((LANES * ACROSS) ** 2 * 4);
  readonly lanes = new THREE.DataTexture(this.#lit, LANES * ACROSS, LANES * ACROSS, THREE.RGBAFormat, THREE.UnsignedByteType);
  /** The paths by their district, with the places of the blocks that they are of, and the districts whose paths are to be found anew. */
  readonly #paths = new Map<string, { of: string; sites: Site[]; paths?: Paths }>();
  readonly #astray = new Map<string, { first: number; last: number }>();
  #time = 0;
  /** The first of the districts whose paths the graphics card has. */
  #from = [NaN, NaN];
  /** Which district each place of the texture has, and those whose light is still to come. */
  readonly #drawn = new Array<string>(LANES * LANES).fill('');
  readonly #coming = new Set<number>();
  /** How high the land is under the eye, 1 once there is land, and how high the numbers of `#rough` are to be counted from. */
  readonly under = uniform(0).setGroup(renderGroup);
  readonly amount = uniform(0).setGroup(renderGroup);
  readonly #base = uniform(0).setGroup(renderGroup);
  /** How far it reaches by now. */
  readonly #reach = uniform(REACHES).setGroup(renderGroup);
  readonly #eye = new THREE.Vector3();
  readonly #tiles: Tile[] = Array.from({ length: TILES * TILES }, () => ({ tx: NaN, tz: NaN, old: true, goal: new Float32Array(TILE * TILE), lies: new Float32Array(TILE * TILE), built: new Uint8Array(TILE * TILE) }));
  /** The tiles that are to be worked out, and those on the way to what they are to be. */
  readonly #due = new Set<Tile>();
  readonly #settling = new Set<Tile>();
  /** Which of the two textures the graphics card is still to get, 1 for the fine one and 2 for the other, and which of them is next. */
  #owed = 0;
  #next = 1;
  #country?: Country;
  #sites = new Map<string, Site>();
  /** How high the ground of each block is, and how steep the bank around it may get. */
  #pads = new Map<string, readonly [high: number, bank: number]>();
  #areas: readonly AreaGround[] = [];
  #at = '';
  #looked = Infinity;
  /** Goes up whenever a block may stand higher or lower than before. */
  version = 0;

  constructor() {
    this.#rough.wrapS = this.#rough.wrapT = THREE.RepeatWrapping;
    this.#rough.magFilter = this.#rough.minFilter = THREE.LinearFilter;
    this.#fine.magFilter = this.#fine.minFilter = THREE.NearestFilter;
    this.#wide.wrapS = this.#wide.wrapT = THREE.RepeatWrapping;
    this.#wide.magFilter = THREE.LinearFilter;
    this.#wide.minFilter = THREE.LinearMipmapLinearFilter;
    this.#wide.generateMipmaps = true;
    this.#far.wrapS = this.#far.wrapT = THREE.RepeatWrapping;
    this.#far.magFilter = this.#far.minFilter = THREE.NearestFilter;
    this.#far.needsUpdate = this.lanes.needsUpdate = true;
    this.#rough.generateMipmaps = this.#fine.generateMipmaps = false;
  }

  /** Has the land be this country. Until then it is a plain. */
  become(country: Country): void {
    this.#country = country;
    this.#wide.image = { data: country.shown as unknown as Uint8Array<ArrayBuffer>, width: CELLS, height: CELLS };
    this.#wide.needsUpdate = true;
    this.#lay();
    this.#pads.clear();
    for (const key of this.#paths.keys()) this.#stray(key);
    this.#at = '';
    for (const tile of this.#tiles) tile.tx = NaN;
    this.version++;
  }

  /** Whether it is known what avenues there are around a place: before the country has come, in the city alone, which has them all. */
  knows(x: number, z: number): boolean { return !!this.#country || Math.max(Math.abs(x), Math.abs(z)) < DISTRICT_SIZE; }

  /** Whether all of it is there as it is to stay. */
  get settled(): boolean { return !!this.#country && !this.#due.size && !this.#settling.size && this.#reach.value === REACHES; }

  /** Whether it is as it was in the last picture: that, or still the plain. */
  get still(): boolean { return !this.#country || this.settled; }

  /**
   * Keeps the land around the eye. `sites` are the blocks there are, by their names, and `areas` say how wide the avenues are. The eye goes up and down with the land under `whom` it goes along with, `y`
   * being how high their feet are over it, so that they stay where they are in the picture.
   */
  follow(eye: THREE.Vector3, sites: () => Iterable<readonly [string, Site]>, areas: readonly AreaGround[], delta: number, whom: { x: number; y: number; z: number } = eye): void {
    this.#eye.copy(eye);
    if (!this.#country || !Number.isFinite(eye.x + eye.y + eye.z)) return;
    const before = this.version;
    if (areas !== this.#areas) {
      if (areas.length || this.#areas.length) {
        for (const tile of this.#tiles) if (tile.old) this.#due.add(tile);
        this.#pads.clear();
        for (const key of this.#paths.keys()) this.#stray(key);
        this.version++;
      }
      this.#areas = areas;
    }
    if ((this.#looked += delta) >= LOOKS || before !== this.version) {
      this.#looked = 0;
      this.#look(sites());
    }
    const [tx, tz] = [eye.x, eye.z].map((n) => Math.floor(n / TILE_M)), here = `${tx},${tz}`;
    let anew = 0;
    if (here !== this.#at) {
      this.#at = here;
      const first = [tx, tz].map((n) => n - TILES / 2);
      for (let k = 0; k < TILES; k++) for (let i = 0; i < TILES; i++) {
        const [x, z] = [first[0] + i, first[1] + k], tile = this.#tile(x, z);
        if (tile.tx === x && tile.tz === z) continue;
        [tile.tx, tile.tz, tile.old] = [x, z, false];
        this.#settling.delete(tile);
        this.#due.add(tile);
        anew++;
      }
    }
    const all = anew > TILES * 8;
    this.#lead(all, eye, delta);
    if (all) this.#reach.value = FIRST;
    const growing = this.#reach.value < REACHES;
    let changed = false, left = growing ? MORE : 1;
    const work = (tile: Tile) => {
      this.#due.delete(tile);
      this.#work(tile);
      if (tile.old) this.#settling.add(tile);
      this.#pass(tile, tile.old ? 0 : 1);
      tile.old = true;
      changed ||= all || !this.#due.size;
    };
    // Else what comes into reach is so far off that nobody sees it yet.
    if (all) for (const tile of this.#due) if (Math.max(...[eye.x - tile.tx * TILE_M, eye.z - tile.tz * TILE_M].map((n) => Math.max(-n, n - TILE_M))) < FIRST + TILE_M) work(tile);
    if (growing) for (const { min, size } of this.#sites.values()) {
      const [x, z] = [min.x + size.x / 2, min.z + size.z / 2].map((n) => Math.floor(n / TILE_M)), tile = this.#tile(x, z);
      if (tile.tx === x && tile.tz === z && !tile.old && this.#due.has(tile)) work(tile);
    }
    if (!all) for (const tile of this.#due) {
      if (!left--) break;
      work(tile);
    }
    if (this.#settling.size) {
      const share = 1 - Math.exp(-SETTLES * delta);
      for (const tile of this.#settling) if (this.#pass(tile, share) < 0.004) {
        this.#pass(tile, 1);
        this.#settling.delete(tile);
      }
      changed = true;
    }
    const under = this.#carried(eye, whom);
    // Done once on arrival it takes a millisecond from then on, and several the first time.
    if (all || Math.abs(under - this.#base.value) > 48) {
      this.#base.value = Math.round(under / 16) * 16;
      halves(this.#now, this.#base.value, this.#shown);
      // What it counts from is another now, so it cannot wait for its turn.
      this.#rough.needsUpdate = changed = true;
    }
    // One of the two textures a picture: both together are 3 MB, and nobody sees that one of them is a picture behind.
    if (changed) this.#owed = 3;
    const sent = this.amount.value ? (this.#owed === 3 ? this.#next : this.#owed) : this.#owed;
    if (sent & 1) this.#fine.needsUpdate = true;
    if (sent & 2) this.#rough.needsUpdate = true;
    if (sent) this.#next = sent === 3 ? 1 : 3 - sent;
    this.#owed &= ~sent;
    if (!all && growing && !this.#due.size && !this.#owed) this.#reach.value = Math.min(REACHES, this.#reach.value + GROWS * delta);
    this.under.value = under;
    this.amount.value = 1;
  }

  /** How high the eye goes with the land. */
  #carried(eye: THREE.Vector3, whom: { x: number; y: number; z: number }): number {
    // By the straight stretches between the places of the texture the eye would jolt at each of them.
    const of = this.ride(whom.x, whom.z, whom.y, true), here = this.#round(eye.x, eye.z);
    // Behind somebody who comes down a slope the land is higher than under them.
    return greater(of, here - Math.max(0, eye.y) * (1 - CLEAR), 0.3);
  }

  /** How high over the plain an eye has to be at a place so that the land there does not lift it (`follow`), if it goes along with `whom`. */
  clear(x: number, z: number, whom: { x: number; y: number; z: number }): number {
    return this.amount.value ? Math.max(0, this.#round(x, z) - this.ride(whom.x, whom.z, whom.y, true)) / (1 - CLEAR) : 0;
  }

  /** How high the land is at a place, in metres. */
  at(x: number, z: number): number {
    if (!this.#country) return 0;
    if (Math.max(Math.abs(x - this.#eye.x), Math.abs(z - this.#eye.z)) > this.#reach.value) return spread(this.#country.high, CELLS, WIDE, x, z);
    const u = x / CELL - 0.5, v = z / CELL - 0.5, i = Math.floor(u), k = Math.floor(v), s = u - i, t = v - k;
    const of = (a: number, b: number) => this.#now[(k + b & SIDE - 1) * SIDE + (i + a & SIDE - 1)];
    return (of(0, 0) * (1 - s) + of(1, 0) * s) * (1 - t) + (of(0, 1) * (1 - s) + of(1, 1) * s) * t;
  }

  /** The same without a bend from one place of the texture to the next. */
  #round(x: number, z: number): number {
    if (Math.max(Math.abs(x - this.#eye.x), Math.abs(z - this.#eye.z)) > this.#reach.value) return this.at(x, z);
    const i = Math.floor(x / CELL), k = Math.floor(z / CELL), weights = (part: number) => [0.5 * (0.5 - part) ** 2, 0.75 - part * part, 0.5 * (0.5 + part) ** 2];
    const [across, along] = [weights(x / CELL - i - 0.5), weights(z / CELL - k - 0.5)];
    let high = 0;
    along.forEach((v, b) => across.forEach((w, a) => (high += v * w * this.#now[(k + b - 1 & SIDE - 1) * SIDE + (i + a - 1 & SIDE - 1)])));
    return high;
  }

  /**
   * How high the land is for somebody who is so many metres `up` over it. On foot that is just as it is. The higher one flies the more by and large one goes by it, so that a flight is calm,
   * and never into the ground. Beside a building one goes by what that stands on, wherever one is.
   */
  ride(x: number, z: number, up: number, round = false): number {
    const own = round ? this.#round(x, z) : this.at(x, z), flies = smooth(RIDES[0], RIDES[1], up);
    if (!flies || !this.#country) return own;
    const { high, broad } = this.#country, level = Math.min(1, Math.max(0, Math.log2(up / 12) / 2.5));
    const calm = spread(high, CELLS, WIDE, x, z) * (1 - level) + spread(broad, BROAD, BROAD_CELL, x, z) * level;
    let by = 0;
    for (const site of this.#sites.values()) by = Math.max(by, 1 - smooth(4, 40, outside(x, z, site)));
    return own + (greater(calm, own - up * (1 - CLEAR), up * 0.2) - own) * flies * (1 - by);
  }

  /** How much higher or lower than on the plain something is drawn that is `up` metres over the land at a place, in metres. */
  rise(x: number, z: number, up = 0): number { return this.ride(x, z, up) - this.under.value; }

  /** How high a block stands, in metres. */
  stands(site: Site): number { return this.#pad(site)[0]; }

  #pad({ min, size }: Site): readonly [high: number, bank: number] {
    if (!this.#country) return LEVELS;
    const key = `${min.x},${min.z},${size.x},${size.z}`, { high } = this.#country;
    let is = this.#pads.get(key);
    if (!is) {
      const [x, z] = [min.x + size.x / 2, min.z + size.z / 2], bare = (x: number, z: number) => spread(high, CELLS, WIDE, x, z);
      // As much is cut away on the one side as is heaped up on the other.
      let own = 0, steep = 0;
      for (let k = 0; k < UNDER; k++) for (let i = 0; i < UNDER; i++) own += bare(min.x + size.x * i / (UNDER - 1), min.z + size.z * k / (UNDER - 1)) / (UNDER * UNDER);
      for (const far of MEETS) for (let turn = 0; turn < 8; turn++) {
        const [byX, byZ] = [Math.cos(turn * Math.PI / 4), Math.sin(turn * Math.PI / 4)];
        steep = Math.max(steep, Math.abs(bare(x + byX * (size.x / 2 + far), z + byZ * (size.z / 2 + far)) - own) / far);
      }
      const [lineZ, lineX] = [x, z].map((n) => Math.round(n / DISTRICT_SIZE));
      const door = (at: number, line: number, half: number) => 1 - smooth(DOOR[0], DOOR[1], Math.abs(at - line * DISTRICT_SIZE) - half);
      const atZ = door(x, lineZ, size.x / 2) * this.lies(true, lineZ, z), atX = door(z, lineX, size.z / 2) * this.lies(false, lineX, x);
      is = [own + atZ * (1 - atX / 2) * (this.avenue(true, lineZ, z) - own) + atX * (1 - atZ / 2) * (this.avenue(false, lineX, x) - own), Math.max(BANK, steep * STEEPER)];
      if (this.#pads.size > 4000) this.#pads.clear();
      this.#pads.set(key, is);
    }
    return is;
  }

  /** How much higher or lower than under the eye a block within `reach` metres of a place stands at most. */
  apart(x: number, z: number, reach: number): number {
    let most = 0;
    for (const site of this.#sites.values()) if (outside(x, z, site) < reach) most = Math.max(most, Math.abs(this.stands(site) - this.under.value));
    return most;
  }

  /** How high the land is by and large. In the city that is 0. */
  #broad(x: number, z: number): number {
    const out = Math.max(Math.abs(x), Math.abs(z)) - CITY;
    return this.#country && out > 0 ? spread(this.#country.broad, BROAD, BROAD_CELL, x, z) * smooth(0, 200, out) : 0;
  }

  /** How high the avenue is that runs along z, or else along x, as the `line`th of its kind, so far along it: as the land is there by and large, but level at every crossing. */
  avenue(alongZ: boolean, line: number, along: number): number {
    const part = Math.floor(along / DISTRICT_SIZE), gone = Math.min(1, Math.max(0, (along - part * DISTRICT_SIZE - CROSSING) / (DISTRICT_SIZE - 2 * CROSSING)));
    // It gets steeper over the first of the way and less so over the last, and in between it goes on evenly.
    const eased = gone < BENDS ? gone * gone / (2 * BENDS) : gone > 1 - BENDS ? 1 - BENDS - (1 - gone) ** 2 / (2 * BENDS) : gone - BENDS / 2;
    const at = (part + eased / (1 - BENDS)) * DISTRICT_SIZE, across = line * DISTRICT_SIZE;
    return alongZ ? this.#broad(across, at) : this.#broad(at, across);
  }

  /** How much of that avenue there is so far along it, from 0 to 1. It runs through the city and the hills, but does not go up the mountains. */
  lies(alongZ: boolean, line: number, along: number): number {
    const part = Math.floor(along / DISTRICT_SIZE), on = along - part * DISTRICT_SIZE;
    if (this.#runs(alongZ, line, part)) return 1;
    const before = this.#runs(alongZ, line, part - 1) || this.#crosses(alongZ, line, part), after = this.#runs(alongZ, line, part + 1) || this.#crosses(alongZ, line, part + 1);
    return Math.max(before ? 1 - smooth(CROSSING, ENDS, on) : 0, after ? 1 - smooth(CROSSING, ENDS, DISTRICT_SIZE - on) : 0);
  }

  /** Whether one of the avenues across runs up to that crossing. */
  #crosses(alongZ: boolean, line: number, part: number): boolean { return this.#runs(!alongZ, part, line) || this.#runs(!alongZ, part, line - 1); }

  /** Whether an avenue runs from one crossing to the next. */
  #runs(alongZ: boolean, line: number, part: number): boolean { return this.#run[segment(alongZ, line, part)] > 0; }

  /** Finds out which avenues there are: where the land is level enough for one, and it leads on at both its ends. A piece that ends on a mountainside, or lies there by itself, would lead nobody anywhere. */
  #lay(): void {
    const every = (what: (alongZ: boolean, line: number, part: number) => void) => { for (let line = 0; line < DISTRICTS; line++) for (let part = 0; part < DISTRICTS; part++) for (const alongZ of [true, false]) what(alongZ, line, part); };
    every((alongZ, line, part) => { this.#run[segment(alongZ, line, part)] = 255 * Number(this.#gentle(alongZ, line, part)); });
    const meet = (alongZ: boolean, line: number, part: number) => Number(this.#runs(alongZ, line, part - 1)) + Number(this.#runs(alongZ, line, part)) + Number(this.#runs(!alongZ, part, line - 1)) + Number(this.#runs(!alongZ, part, line));
    for (let gone = true; gone;) {
      gone = false;
      every((alongZ, line, part) => {
        if (!this.#runs(alongZ, line, part) || (meet(alongZ, line, part) > 1 && meet(alongZ, line, part + 1) > 1)) return;
        this.#run[segment(alongZ, line, part)] = 0;
        gone = true;
      });
    }
    this.#far.needsUpdate = true;
  }

  /** Whether the land is level enough for that. */
  #gentle(alongZ: boolean, line: number, part: number): boolean {
    // The country comes again, and each time as it is around the middle of the world.
    [line, part] = [line, part].map((n) => (n + DISTRICTS / 2 & DISTRICTS - 1) - DISTRICTS / 2);
    let from = this.avenue(alongZ, line, part * DISTRICT_SIZE);
    for (let n = 1; n <= 8; n++) {
      const to = this.avenue(alongZ, line, (part + n / 8) * DISTRICT_SIZE);
      if (Math.abs(to - from) > STEEPEST * DISTRICT_SIZE / 8 || Math.abs(to) > LOOK.high[0]) return false;
      from = to;
    }
    return true;
  }

  /** How low and how high the land gets in a square with sides of `side` metres that begins at `x`, `z`, in metres and with what is cut into it. */
  range(x: number, z: number, side: number): readonly [number, number] {
    if (!this.#country) return FLAT;
    let from = 0, wide = RANGE, across = COUNTRY / RANGE;
    for (let n = 1; n < RANGES && wide < side; n++) {
      from += across * across * 2;
      wide *= 2;
      across /= 2;
    }
    // A piece of the ground may begin a little beside a square, so all that it reaches into count.
    let low = Infinity, high = -Infinity;
    const { ranges } = this.#country;
    for (let k = Math.floor(z / wide), kk = Math.floor((z + side) / wide); k <= kk; k++) for (let i = Math.floor(x / wide), ii = Math.floor((x + side) / wide); i <= ii; i++) {
      const at = from + ((k + across / 2 & across - 1) * across + (i + across / 2 & across - 1)) * 2;
      if (ranges[at] < low) low = ranges[at];
      if (ranges[at + 1] > high) high = ranges[at + 1];
    }
    const cut = Math.max(x - this.#eye.x, this.#eye.x - x - side, z - this.#eye.z, this.#eye.z - z - side) < SPAN / 2 ? CUT : 0;
    RANGED[0] = low - cut;
    RANGED[1] = high + cut;
    return RANGED;
  }

  /** From here on `hidden` goes by what one sees from this place, `y` being how high the eye is over the ground. */
  watch({ x, y, z }: { x: number; y: number; z: number }): void {
    const moved = this.#moves;
    this.#moves = !this.#country || this.#reach.value < REACHES || !!this.#settling.size;
    for (const tile of this.#due) this.#moves ||= tile.old;
    this.#skyline.from(x, y + this.under.value, z, moved);
  }

  /** Whether nearer land hides all of a square, as for `range`, of a piece of the ground that is far off. While the land is still coming, or changes, nothing is hidden. */
  hidden(x: number, z: number, side: number): boolean {
    if (this.#moves || side < SQUARE) return false;
    for (let k = 0; k < side; k += SQUARE) for (let i = 0; i < side; i += SQUARE) if (!this.#skyline.hides(x + i, z + k)) return false;
    return true;
  }

  /** Has `way`, a look from `eye`, be the one that meets the same place on the plain as it does on the land as it is drawn. One that meets no land stays as it is. */
  level(eye: THREE.Vector3, way: THREE.Vector3): THREE.Vector3 {
    if (!this.amount.value) return way;
    const over = (far: number) => eye.y + way.y * far - this.rise(eye.x + way.x * far, eye.z + way.z * far);
    let near = 0, far = 1;
    while (over(far) > 0) if ((near = far, far = far * 1.15 + 1) > 4000) return way;
    for (let i = 0; i < 16; i++) {
      const middle = (near + far) / 2;
      if (over(middle) > 0) near = middle;
      else far = middle;
    }
    return way.set(way.x * far, -eye.y, way.z * far).normalize();
  }

  /** How high the land is at a place around the eye, to a centimetre or two. */
  #near(place: Vec2): Float { return texture(this.#rough, place.div(SPAN)).level(float(0)).r.add(this.#base) as Float; }

  /** The number of the texture's place nearest to one of the world's, and what stands there. */
  #load(cell: Vec2, a = 0, b = 0): Float {
    const wrapped = (n: Float, by: number) => bitAnd(int(n).add(by), int(SIDE - 1));
    return textureLoad(this.#fine, ivec2(wrapped(cell.x as Float, a), wrapped(cell.y as Float, b))).r as Float;
  }

  /** How much of the land around the eye there is at a place, before it goes over into the bare country. */
  left(place: Vec2): Float {
    const away = place.sub(cameraPosition.xz).abs();
    return smoothstep(this.#reach.sub(JOINS), this.#reach, max(away.x, away.y)).oneMinus() as Float;
  }

  /** What one of the two textures has at a place, `at` being the place in its pixels: it goes over from one pixel to the next without a bend (`spread`), by four looks between them. */
  #spread(map: THREE.Texture, side: number, at: Vec2): THREE.Node<'vec4'> {
    const cell = floor(at).toVar(), part = at.sub(cell).sub(0.5).toVar();
    // Of the three that count along each way, two at a time are read as one.
    const least = part.negate().add(0.5).pow(2).mul(0.5), most = part.add(0.5).pow(2).mul(0.5), middle = least.add(most).oneMinus();
    const low = least.add(middle.mul(0.5)).toVar(), high = low.oneMinus().toVar();
    const before = cell.sub(0.5).add(middle.mul(0.5).div(low)).toVar(), after = cell.add(0.5).add(most.div(high)).toVar();
    const look = (x: Float, z: Float) => texture(map, vec2(x, z).div(side)).level(float(0));
    const [x0, x1, z0, z1] = [before.x, after.x, before.y, after.y] as Float[];
    return mix(mix(look(x0, z0), look(x1, z0), high.x), mix(look(x0, z1), look(x1, z1), high.x), high.y) as THREE.Node<'vec4'>;
  }

  /** The bare country at a place, as `Country.shown` has it. */
  #bare(place: Vec2): THREE.Node<'vec4'> { return this.#spread(this.#wide, CELLS, place.div(WIDE).add(CELLS / 2) as Vec2); }

  /** How much higher or lower than on the plain something at a place is drawn: to the millimetre if it is `fine`, and else only around the eye. */
  up(place: Vec2, fine = true): Float {
    if (!fine) return this.#near(place).sub(this.under).mul(this.amount) as Float;
    return Fn(() => {
      const left = this.left(place).toVar(), high = float(0).toVar();
      If(left.greaterThan(0), () => {
        const at = place.div(CELL).sub(0.5).toVar(), cell = floor(at).toVar() as unknown as Vec2, part = at.sub(cell).toVar();
        high.assign(mix(mix(this.#load(cell), this.#load(cell, 1, 0), part.x), mix(this.#load(cell, 0, 1), this.#load(cell, 1, 1), part.x), part.y).mul(left));
      });
      If(left.lessThan(1), () => { high.addAssign(this.#bare(place).r.mul(left.oneMinus())); });
      return high.sub(this.under).mul(this.amount);
    })() as Float;
  }

  /** The same for a block, by its middle: under it the land is level. */
  below(middle: Vec2): Float { return this.#load(floor(middle.div(CELL)) as unknown as Vec2).sub(this.under).mul(this.amount) as Float; }

  /** How the land lies at a place: how steep it is along x and z, and how much of an avenue there is. The mirror shows even a slight bend of it, as a wave that runs over the hills while one moves. */
  lie(place: Vec2): THREE.Node<'vec3'> {
    return Fn(() => {
      const left = this.left(place).toVar(), is = vec3(0).toVar();
      If(left.greaterThan(0), () => { is.assign(this.#spread(this.#rough, SIDE, place.div(CELL) as Vec2).yzw.mul(left)); });
      If(left.lessThan(1), () => { is.addAssign(vec3(this.#bare(place).yz.mul(left.oneMinus()), 0)); });
      return mix(vec3(0, 0, 1), is, this.amount);
    })() as THREE.Node<'vec3'>;
  }

  /**
   * The paths at a place, for the joint of the slabs along x that is nearest to it, and for the one along z: how far it is from the avenue along the path, in metres, and how much light there is in it, from 0 to 1.
   */
  paths(place: Vec2): readonly [alongX: Vec2, alongZ: Vec2] {
    const at = place.div(STEP).sub(0.5).toVar(), low = floor(at).toVar(), next = floor(at.add(0.5)).toVar(), part = at.sub(low).toVar();
    const wrapped = (n: Float) => bitAnd(int(n), int(LANES * ACROSS - 1));
    const of = (x: Float, z: Float, along: Float, which: 'r' | 'g') => {
      const is = textureLoad(this.lanes, ivec2(wrapped(x), wrapped(z))).mul(255).toVar(), way = is[which];
      const far = is.b.add(select(way.greaterThan(WAY * 1.5), along.negate(), along)).mul(STEP);
      return vec2(far, select(way.greaterThan(WAY / 2), is.a.div(255), 0)) as Vec2;
    };
    return [of(low.x as Float, next.y as Float, part.x as Float, 'r'), of(next.x as Float, low.y as Float, part.y as Float, 'g')];
  }

  /** How much of an avenue there is at a place beside one, `lies` being what is known of that around the eye (`lie`). */
  runs(place: Vec2, lies: Float): Float {
    return Fn(() => {
      const left = this.left(place).toVar(), is = lies.toVar();
      If(left.lessThan(1), () => {
        const [x, z] = [place.x, place.y].map((n) => n.div(DISTRICT_SIZE).toVar()), alongZ = fract(x.add(0.5)).sub(0.5).abs().lessThan(fract(z.add(0.5)).sub(0.5).abs());
        const at = select(alongZ, vec2(x.round(), z.floor()), vec2(x.floor(), z.round()));
        const there = texture(this.#far, at.add(0.5).div(DISTRICTS) as Vec2).level(float(0));
        is.assign(mix(select(alongZ, there.r, there.g), lies, left));
      });
      return is;
    })() as Float;
  }

  /** What there is of the country at a place (`Country.shown`), on average over so many metres around it. */
  country(place: Vec2, breadth?: Float): THREE.Node<'vec4'> { return texture(this.#wide, place.div(COUNTRY).add(0.5)).level(breadth ? max(breadth.div(WIDE), 1).log2() : float(0)) as THREE.Node<'vec4'>; }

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

  /** How much higher or lower than on the plain something is drawn that stands on land this `high`. */
  over(high: Float): Float { return high.sub(this.under).mul(this.amount) as Float; }

  #tile(tx: number, tz: number): Tile { return this.#tiles[(tz & TILES - 1) * TILES + (tx & TILES - 1)]; }

  /** Marks the land around whatever block has come, gone or moved. */
  #look(sites: Iterable<readonly [string, Site]>): void {
    const before = this.#sites, now = this.#sites = new Map<string, Site>(), other: Site[] = [], joined = new Map<string, Site[]>();
    for (const [id, { min, size }] of sites) {
      const was = before.get(id);
      const key = `${Math.floor((min.x + size.x / 2) / DISTRICT_SIZE)},${Math.floor((min.z + size.z / 2) / DISTRICT_SIZE)}`;
      if (was && was.min.x === min.x && was.min.z === min.z && was.size.x === size.x && was.size.z === size.z) now.set(id, was);
      else {
        const site = { min: { x: min.x, z: min.z }, size: { x: size.x, z: size.z } };
        now.set(id, site);
        other.push(site);
        if (was) other.push(was);
      }
      // One that is only being placed has no name yet, and no path leads to it.
      if (id) (joined.get(key) ?? joined.set(key, []).get(key)!).push(now.get(id)!);
    }
    for (const [id, was] of before) if (!now.has(id)) other.push(was);
    if (other.length) for (const key of new Set([...joined.keys(), ...this.#paths.keys()])) {
      const sites = joined.get(key) ?? [], of = sites.map(({ min, size }) => `${min.x},${min.z},${size.x},${size.z}`).sort().join(' '), known = this.#paths.get(key);
      if (known?.of === of) continue;
      this.#paths.set(key, { of, sites, paths: known?.paths });
      this.#stray(key);
    }
    for (const site of other) this.#mark(site, REACH);
  }

  /** What is within `around` metres of a place is to be worked out again. */
  #mark({ min, size }: Site, around: number): void {
    const [x0, x1, z0, z1] = [min.x - around, min.x + size.x + around, min.z - around, min.z + size.z + around].map((n) => Math.floor(n / TILE_M));
    if (!(x1 - x0 < TILES && z1 - z0 < TILES)) return;
    for (let tz = z0; tz <= z1; tz++) for (let tx = x0; tx <= x1; tx++) {
      const tile = this.#tile(tx, tz);
      if (tile.tx === tx && tile.tz === tz) this.#due.add(tile);
    }
  }

  /** The paths of a district are not what they are to be. */
  #stray(key: string): void { this.#astray.set(key, { first: this.#astray.get(key)?.first ?? this.#time, last: this.#time }); }

  /** Finds the paths of the districts whose blocks have changed, one of them a picture unless `all` is to be there at once, and has those around the eye at hand for the graphics card. */
  #lead(all: boolean, eye: THREE.Vector3, delta: number): void {
    const { high } = this.#country!, now = this.#time += delta;
    for (const [key, { first, last }] of this.#astray) {
      if (!all && now - last < RESTS && now - first < WAITS) continue;
      this.#astray.delete(key);
      const known = this.#paths.get(key)!, [i, k] = key.split(',').map(Number), [x, z] = [i * DISTRICT_SIZE, k * DISTRICT_SIZE], { margin } = rulesOf(i, k, this.#areas);
      const before = known.paths;
      known.paths = pathsOf(x, z, known.sites, margin - CURB, margin, (x, z) => spread(high, CELLS, WIDE, x, z), [this.#runs(true, i, k), this.#runs(true, i + 1, k), this.#runs(false, k, i), this.#runs(false, k + 1, i)]);
      if (!known.sites.length) this.#paths.delete(key);
      if (!before && !known.paths) continue;
      this.#mark({ min: { x, z }, size: { x: DISTRICT_SIZE - 1, z: DISTRICT_SIZE - 1 } }, 0);
      const slot = this.#drawn.indexOf(key);
      if (slot >= 0) this.#draw(slot, key, all);
      if (!all) break;
    }
    const x = Math.round(eye.x / DISTRICT_SIZE) - LANES / 2, z = Math.round(eye.z / DISTRICT_SIZE) - LANES / 2, moved = x !== this.#from[0] || z !== this.#from[1];
    if (moved) this.#from = [x, z];
    for (let k = 0; moved && k < LANES; k++) for (let i = 0; i < LANES; i++) {
      const [dx, dz] = [x + i, z + k], slot = (dz & LANES - 1) * LANES + (dx & LANES - 1), key = `${dx},${dz}`;
      if (this.#drawn[slot] !== key) this.#draw(slot, key, true);
    }
    // It comes little by little, wherever there was none before.
    if (!this.#coming.size) return;
    const more = Math.max(1, Math.round(255 * delta / COMES));
    for (const slot of this.#coming) {
      let left = false;
      this.#each(slot, (at) => { if (this.#lit[at + 3] < 255) left = (this.#lit[at + 3] = Math.min(255, this.#lit[at + 3] + more)) < 255 || left; });
      if (!left) this.#coming.delete(slot);
    }
    this.lanes.needsUpdate = true;
  }

  /** Goes over the crossings of one of the districts in the texture of the paths: where each is in that, and its number in the district. */
  #each(slot: number, what: (at: number, n: number) => void): void {
    const [i, k] = [(slot % LANES) * ACROSS, Math.floor(slot / LANES) * ACROSS];
    for (let n = 0; n < ACROSS * ACROSS; n++) what(((k + Math.floor(n / ACROSS)) * LANES * ACROSS + i + n % ACROSS) * 4, n);
  }

  /** Has a place of the texture show the paths of this district. */
  #draw(slot: number, key: string, whole: boolean): void {
    const lit = this.#lit, paths = this.#paths.get(key)?.paths, had = this.#drawn[slot];
    this.#drawn[slot] = key;
    // Nothing before and nothing now, as nearly everywhere.
    if (whole && !paths && !this.#paths.has(had) && !lit[((Math.floor(slot / LANES) * LANES * ACROSS + slot % LANES) * ACROSS) * 4 + 3]) return;
    this.#each(slot, (at, n) => {
      const [x, z] = paths ? [paths.alongX[n] * WAY, paths.alongZ[n] * WAY] : [0, 0];
      if (whole) lit[at + 3] = paths ? 255 : 0;
      else if (lit[at] !== x || lit[at + 1] !== z) lit[at + 3] = 0;
      lit[at] = x;
      lit[at + 1] = z;
      lit[at + 2] = paths ? paths.far[n] & 255 : 0;
    });
    if (whole) this.#coming.delete(slot);
    else this.#coming.add(slot);
    this.lanes.needsUpdate = true;
  }

  /** Works out what a tile is to be. */
  #work({ tx, tz, goal, lies, built }: Tile): void {
    const { high, broad } = this.#country!, x0 = tx * TILE_M, z0 = tz * TILE_M, mask = CELLS - 1, cells = TILE_M / WIDE;
    // The country goes over from cell to cell as `spread` has it, first along x for each row of cells and then along z.
    const [ci, ck] = [x0, z0].map((n) => n / WIDE + CELLS / 2), row = ROW, steep = STEEP, many = WIDE / CELL;
    for (let r = 0; r < cells + 2; r++) {
      const at = (ck + r - 1 & mask) * CELLS;
      for (let i = 0; i < TILE; i++) {
        const { of, steep: d } = SHARES[i % many], n = ci + Math.floor(i / many), [a, b, c] = [high[at + (n - 1 & mask)], high[at + (n & mask)], high[at + (n + 1 & mask)]];
        row[r * TILE + i] = a * of[0] + b * of[1] + c * of[2];
        steep[r * TILE + i] = a * d[0] + b * d[1] + c * d[2];
      }
    }
    const near: Site[] = [];
    for (const site of this.#sites.values()) if (site.min.x - REACH < x0 + TILE_M && site.min.x + site.size.x + REACH > x0 && site.min.z - REACH < z0 + TILE_M && site.min.z + site.size.z + REACH > z0) near.push(site);
    const pads = near.map((site) => this.#pad(site));
    // The places of the texture are the crossings of the slabs, and a tile is all in one district.
    const [di, dk] = [x0, z0].map((n) => Math.floor(n / DISTRICT_SIZE)), path = this.#paths.get(`${di},${dk}`)?.paths?.high, [pi, pk] = [(x0 - di * DISTRICT_SIZE) / STEP, (z0 - dk * DISTRICT_SIZE) / STEP];
    // The two avenues nearest to a tile are the same for all of it, and are as high for a whole row or column of it.
    const [lineZ, lineX] = [Math.round((x0 + TILE_M / 2) / DISTRICT_SIZE), Math.round((z0 + TILE_M / 2) / DISTRICT_SIZE)];
    for (let n = 0; n < TILE; n++) {
      const [alongZ, alongX] = [z0 + (n + 0.5) * CELL, x0 + (n + 0.5) * CELL];
      ROADS[n] = (LIES[n] = this.lies(true, lineZ, alongZ)) && this.avenue(true, lineZ, alongZ);
      ROADS[TILE + n] = (LIES[TILE + n] = this.lies(false, lineX, alongX)) && this.avenue(false, lineX, alongX);
    }
    for (let k = 0; k < TILE; k++) for (let i = 0; i < TILE; i++) {
      const x = x0 + (i + 0.5) * CELL, z = z0 + (k + 0.5) * CELL, at = k * TILE + i, { of, steep: d } = SHARES[k % many], r = Math.floor(k / many) * TILE + i;
      let is = row[r] * of[0] + row[r + TILE] * of[1] + row[r + 2 * TILE] * of[2];
      const alongX = steep[r] * of[0] + steep[r + TILE] * of[1] + steep[r + 2 * TILE] * of[2], alongZ = row[r] * d[0] + row[r + TILE] * d[1] + row[r + 2 * TILE] * d[2];
      const rocky = Math.max(smooth(LOOK.steep[0], LOOK.steep[1], Math.sqrt(alongX * alongX + alongZ * alongZ)), smooth(LOOK.high[0], LOOK.high[1], is));
      if (rocky) is += rocky * ROUGH * (spread(high, CELLS, WIDE, x * FINER, z * FINER) - spread(broad, BROAD, BROAD_CELL, x * FINER, z * FINER)) / FINER;
      if (path) is = trodden(path, pi + i, pk + k, is);
      // The avenues, of which the nearer has the last word, so that it is what it is to be to the very edge.
      const wide = plate(this.#areas.length ? rulesAt(x, z, this.#areas).margin : 0);
      const offX = Math.abs(x - lineZ * DISTRICT_SIZE) - wide, offZ = Math.abs(z - lineX * DISTRICT_SIZE) - wide;
      const banked = (n: number, off: number) => { if (LIES[n]) is = ROADS[n] + held(is - ROADS[n], BANK * Math.max(0, off) + (1 / LIES[n] - 1) * 30); };
      if (offX < offZ) {
        banked(TILE + i, offZ);
        banked(k, offX);
      } else {
        banked(k, offX);
        banked(TILE + i, offZ);
      }
      lies[at] = offX < offZ ? LIES[k] : LIES[TILE + i];
      built[at] = 0;
      if (near.length) {
        const street = Math.max(Math.abs(x - lineZ * DISTRICT_SIZE) < STREET ? LIES[k] : 0, Math.abs(z - lineX * DISTRICT_SIZE) < STREET ? LIES[TILE + i] : 0), paved = is;
        // Each block has it as high as itself right beside it, and between two of them it goes over from the one to the other.
        let sum = is / (REACH * REACH), all = 1 / (REACH * REACH);
        for (let n = 0; n < near.length; n++) {
          const off = around(x, z, near[n]);
          if (off <= 0 && !(street && outside(x, z, near[n]))) {
            sum = pads[n][0];
            all = 1;
            built[at] = 1;
            break;
          }
          if (off >= REACH) continue;
          const by = street ? Math.max(1, off) : off, left = 1 - (by / REACH) ** 2, share = left * left / (by * by);
          sum += share * (pads[n][0] + held(is - pads[n][0], pads[n][1] * by * by / (by + EASES)));
          all += share;
        }
        is = sum / all;
        if (street && !built[at]) is += (paved - is) * street;
      }
      goal[at] = is;
    }
  }

  /** Has a tile come so much of the way that is left to what it is to be, and says how much was left at most. What is under a building is so at once: that stands there already. */
  #pass({ tx, tz, goal, lies, built }: Tile, share: number): number {
    const [i0, k0] = [(tx & TILES - 1) * TILE, (tz & TILES - 1) * TILE], now = this.#now, shown = this.#shown, base = this.#base.value;
    let most = 0;
    for (let k = 0; k < TILE; k++) for (let i = 0; i < TILE; i++) {
      const at = (k0 + k) * SIDE + i0 + i, of = k * TILE + i, left = goal[of] - now[at], fades = lies[of] - this.#lies[at], by = built[of] ? 1 : share;
      if (by < 1) most = Math.max(most, Math.abs(left), Math.abs(fades));
      shown[at * 4] = THREE.DataUtils.toHalfFloat((now[at] += left * by) - base);
      shown[at * 4 + 3] = THREE.DataUtils.toHalfFloat(this.#lies[at] += fades * by);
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

/** What `#work` goes by, for each row of cells and for each place along the two avenues, those along z first. */
const ROW = new Float64Array((TILE_M / WIDE + 2) * TILE), STEEP = new Float64Array(ROW.length), ROADS = new Float64Array(2 * TILE), LIES = new Float64Array(2 * TILE);

/** The land of the page. It is one, as the fog is (./fog): whatever is drawn on the street stands on it. */
export const land = new Relief();

/** What there is to be added to a place on the screen for it to be raised by `up` metres. */
export function lift(up: Float): THREE.Node<'vec4'> {
  return cameraProjectionMatrix.mul(vec4(cameraViewMatrix.mul(vec4(0, up, 0, 0)).xyz, 0)) as THREE.Node<'vec4'>;
}

/** Has what a material draws be raised with the land. What lies on the ground goes by the place of each corner, and all of a thing that stands on it by one: `by` is by how much. */
export function raised<M extends THREE.NodeMaterial>(material: M, by: Float = land.up(positionWorld.xz as Vec2)): M {
  material.vertexNode = (modelViewProjection as unknown as THREE.Node<'vec4'>).add(lift(by)) as THREE.Node<'vec4'>;
  return material;
}

/**
 * The same for what somebody is drawn with, who is rigid, and so has every corner of theirs raised by one and the same: by how high the land is that they stand on, which the page has
 * worked out (../avatar/Avatar). It is in the `userData` of each of their meshes as `stands`, or in what an instance is drawn by.
 */
export function standing<M extends THREE.NodeMaterial>(material: M, high: Float = stands()): M { return raised(material, land.over(high)); }
export const stands = (): Float => userData('stands', 'float') as unknown as Float;

/** Where the middle of what is drawn stands, for `raised`: that of a thing with a matrix of its own. */
export const footing = modelWorldMatrix.mul(vec4(0, 0, 0, 1)).xz as Vec2;

/** Where a corner of the land is seen from the eye: from the place on the plain and how much it is raised. */
export function seenAt(up: Float): THREE.Node<'vec3'> {
  return positionWorld.sub(cameraPosition).add(vec3(0, up, 0)) as THREE.Node<'vec3'>;
}
