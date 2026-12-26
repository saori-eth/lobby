// The solids of the street as light meets them: what a ray hits, what shines, and what colour comes back.
//
// A block's outside is a list of at most 4,096 exact solids (../block/ExteriorShapes), and that is all this needs. A ray is
// taken to a solid's own frame and tested against the solid itself, not against its triangles, so nothing here depends on
// how finely anybody draws. The solids of a block are in a tree of boxes (`Building`), and what is around a place is a
// handful of buildings. It is plain arithmetic: it runs in a worker (./lightWorker) and in Node.

import type { Shape } from '../block/ExteriorShapes';
import { LEAST, REACH } from './lightGrid';

/** What a solid is made of (`finish` in ../block/ExteriorShapes). */
const METAL = 1, GLASS = 2, EMISSIVE = 3, WINDOWS = 4, ROOMS = 5;

/** Six numbers of a box: the low corner and then the high one. */
type Box = Float64Array;

const KIND = 0, RADIUS_A = 1, RADIUS_B = 2;
const EPS = 1e-9;

/** A part of a solid that shines, small enough to be taken for one place, or for one straight line. */
export interface Lamp {
  x: number; y: number; z: number;
  /** For a line how far it goes from its middle, and which way, by a vector of length 1. For a place 0 and anything. */
  long: number; ux: number; uy: number; uz: number;
  /** The way it faces, or 0, 0, 0 if it shines all around. */
  nx: number; ny: number; nz: number;
  /** Its light times its area as seen from the front, or for one that shines all around the mean from any side. */
  r: number; g: number; b: number;
  /** Its area as counted in the light, so that a place right beside it does not get more than its surface gives. */
  area: number;
  /** The square of how far off it is nothing any more (`farthest`). */
  far: number;
  /** The building and the solid of it that it is part of, which does not stand in its own light: -1 for one of several, or a lamp of the avenues. */
  of: Building | null;
  solid: number;
}

/** A shining solid, or one face of a large one, as what the air around it and the wet ground show of it (./glowsOf). */
export interface Bright {
  x: number; y: number; z: number;
  /** From its middle to its end along its longer side, less half of the shorter one: 0, 0, 0 for what is as wide as it is long. */
  ax: number; ay: number; az: number;
  /** The way it faces, or 0, 0, 0. */
  nx: number; ny: number; nz: number;
  /** Its light times its area. */
  r: number; g: number; b: number;
  /** Half of its shorter side. */
  half: number;
}

/** What a ray found: the solid, how far off, and the way the surface faces there. `Building.cast` writes into one. */
export interface Hit { distance: number; solid: number; building: Building | null; nx: number; ny: number; nz: number }

/**
 * How many solids places and rays have been tried against so far, in boxes: a footprint of many corners counts for as many as it takes the
 * time of. An author may draw what every ray has to be tried against, so whoever asks a lot goes by this and not by how much was asked.
 */
export const work = { done: 0 };

/**
 * How much brighter than its colour a shining solid is, in the light it gives. On the screen it is its colour. A bulb or a
 * line of light is much brighter than a lit pane that shows as white as it: from `SHINE` for a pane to `BULB` for a thread.
 */
const SHINE = 4, BULB = 26;
/** The same for a wall of windows, of which only some are lit (../block/OutsideMaterial). */
const WINDOW_SHINE = 3.3;
/** What stands in for the light of open rooms that go with the city, which passes through all colours, as a colour of its own does for others (../block/RoomsMaterial). */
const CITY = [0.42, 0.55, 0.6] as const;
/** The longest side of a part of a shining solid that is taken for one place, in metres, on nearly every building. */
const PART = 4;
/** About so many parts at most the lights of a building are taken in. One that would have more has larger ones. */
const PARTS = 4000;
/** Lights of a building that face one way are taken together within so many metres: for what is close by, and for what is seen from afar. */
export const TOGETHER = [2.5, 6, 12] as const;
/**
 * The most lights a building has at each of these, which one in a thousand comes near. Where there would be more, they are taken together
 * within more metres and whichever way they face, so that however its author draws it, a building is worked out in about the time of any other.
 */
export const MOST_LAMPS = [1500, 700, 300] as const;
/** The most light a building gives, times the area it comes from: a tower lit from top to bottom has a fourth less. One that would give more is dimmer as a whole. */
export const MOST_LIGHT = 30_000;
/** Within how many metres they are taken together for the haze. */
const FAR = 32;

/** After how much `work` a building's lights are no longer looked at for what covers them: more than ten times what any on a real street takes. */
const COVERED = 1_000_000;

/**
 * A post, a bar or a line that is narrower than this, in metres, casts no shadow, unless there are others on both sides of it, as in a floor of boards: the cells that
 * light is held in are as wide, and its shadow would be a smudge beside it.
 */
const SLIGHT = 0.5;

/** Where to look for a part of a face, in halves of its sides from its middle. */
const BESIDE = [[0, 0], [-0.5, -0.5], [0.5, 0.5], [-0.5, 0.5], [0.5, -0.5]] as const;

/** The square of how far off so much light is nothing any more. */
export const farthest = (r: number, g: number, b: number) => Math.min(REACH * REACH, Math.max(r, g, b) / (Math.PI * LEAST));

/** How far a light goes from its middle that is `long` and `wide`: nothing for one that is not much of a line. */
const line = (long: number, wide: number) => (long > 1.7 * wide ? long / 2 : 0);

export class Building {
  /** The box all of it is in, in the world. */
  readonly box: Box = new Float64Array(6);
  readonly count: number;
  /** What shines, as fine as `TOGETHER` says. */
  readonly lamps: readonly Lamp[][];
  /** The same in as few places as do for the haze of the street, which knows them from afar. */
  readonly far: readonly Lamp[];
  /** The shining solids by themselves. Walls of windows are not among them: which of those are lit is up to who draws them. */
  readonly bright: Bright[] = [];
  /** What each solid gives back of white light, and what it shines with: three numbers a solid. */
  readonly paint: Float32Array;
  readonly shine: Float32Array;

  // Of each solid: its kind, its radii if it has any, the middle, the three axes of its frame, and half its sides along them.
  readonly #form: Float64Array;
  readonly #middle: Float64Array;
  readonly #axes: Float64Array;
  readonly #half: Float64Array;
  readonly #boxes: Float64Array;
  /** The footprints of extrusions: x and z in turn, about the middle. */
  readonly #plans: (Float64Array | undefined)[] = [];

  // The tree: of each node its box, and its two children, or below 0 the first of its solids and how many.
  readonly #nodes: Float64Array;
  readonly #left: Int32Array;
  readonly #right: Int32Array;
  readonly #order: Int32Array;
  /** Of each solid whether it is so `SLIGHT` that light goes by it. */
  readonly #slight: Uint8Array;
  #used = 0;
  readonly #stack = new Int32Array(64);
  readonly #out = new Float64Array(3);
  readonly #aside = new Float64Array(3);
  /** How many times fewer parts than usual its lights are taken in, and how much `work` had been done before that. */
  readonly #coarse: number;
  readonly #begun = work.done;

  /** `shapes` about the place `x`, `z` on the ground, as ../../entities/Exterior places them. */
  constructor(shapes: readonly Shape[], x: number, z: number) {
    const n = (this.count = shapes.length);
    this.paint = new Float32Array(n * 3);
    this.shine = new Float32Array(n * 3);
    this.#form = new Float64Array(n * 3);
    this.#middle = new Float64Array(n * 3);
    this.#axes = new Float64Array(n * 9);
    this.#half = new Float64Array(n * 3);
    this.#boxes = new Float64Array(n * 6);
    this.#slight = new Uint8Array(n);
    this.#order = Int32Array.from({ length: n }, (_, i) => i);
    this.#nodes = new Float64Array(Math.max(1, 2 * n) * 6);
    this.#left = new Int32Array(Math.max(1, 2 * n));
    this.#right = new Int32Array(Math.max(1, 2 * n));
    shapes.forEach((shape, i) => this.#place(shape, i, x, z));
    this.box.fill(Infinity, 0, 3).fill(-Infinity, 3);
    for (let i = 0; i < n; i++) this.#grow(this.box, 0, i);
    if (n) this.#split(0, n);
    this.#slight.set(shapes.map((_, i) => Number(this.#alone(i))));
    const parts: Lamp[] = [];
    let many = 0;
    shapes.forEach(({ finish }, i) => {
      const [hx, hy, hz] = this.#half.subarray(i * 3, i * 3 + 3);
      if (finish === EMISSIVE || finish === WINDOWS || finish === ROOMS) many += 8 * (hx * hy + hy * hz + hx * hz) / PART ** 2 + Math.max(hx, hy, hz);
    });
    this.#coarse = Math.max(1, many / PARTS);
    shapes.forEach((shape, i) => this.#light(shape, i, parts));
    const light = parts.reduce((sum, { r, g, b }) => sum + Math.max(r, g, b), 0);
    if (light > MOST_LIGHT) for (const one of [...parts, ...this.bright]) for (const c of ['r', 'g', 'b'] as const) one[c] *= MOST_LIGHT / light;
    // How far a part is seen is up to what shines beside it. By its own light, a sign would reach less far the finer it is taken, and
    // where that changes from one tile to the next there would be an edge in the light.
    for (const cell of cellsOf(parts, TOGETHER[1])) {
      const far = farthest(...(['r', 'g', 'b'] as const).map((c) => cell.reduce((sum, lamp) => sum + lamp[c], 0)) as [number, number, number]);
      for (const lamp of cell) lamp.far = far;
    }
    const around = parts.map((lamp) => ({ ...lamp, nx: 0, ny: 0, nz: 0 }));
    this.lamps = TOGETHER.map((side, level) => {
      let lamps = this.#together(parts, side);
      for (let wider = side; lamps.length > MOST_LAMPS[level]; wider *= 1.5) lamps = this.#together(around, wider);
      return lamps;
    });
    this.far = this.#together(around, FAR);
  }

  #place({ kind, finish, colour, values: v }: Shape, i: number, x: number, z: number): void {
    // Display colours are taken for the square roots of linear ones, as the street's materials do (./StreetLight).
    for (const [c, shift] of [[0, 16], [1, 8], [2, 0]]) {
      const linear = ((colour >> shift & 255) / 255) ** 2;
      this.paint[i * 3 + c] = finish === EMISSIVE ? 0.2 : finish === GLASS ? linear * 0.2 : finish === WINDOWS || finish === ROOMS ? 0.03 : finish === METAL ? linear * 0.6 : linear;
      this.shine[i * 3 + c] = finish === EMISSIVE ? linear : finish === WINDOWS ? linear * WINDOW_SHINE : finish === ROOMS ? (colour === 0xffffff ? CITY[c] : linear) * WINDOW_SHINE : 0;
    }
    const form = this.#form.subarray(i * 3, i * 3 + 3), middle = this.#middle.subarray(i * 3, i * 3 + 3);
    const axes = this.#axes.subarray(i * 9, i * 9 + 9), half = this.#half.subarray(i * 3, i * 3 + 3);
    form[KIND] = kind;
    axes[0] = axes[4] = axes[8] = 1;
    if (kind === 1 || kind === 2) {
      const d = [v[3] - v[0], v[4] - v[1], v[5] - v[2]], length = Math.hypot(...d) || EPS;
      const [yx, yy, yz] = d.map((n) => n / length);
      // The same frame as ../block/ClientShapeGeometry gives it.
      const flat = Math.hypot(yz, yx);
      const [xx, xz] = flat ? [yz / flat, -yx / flat] : [1, 0];
      axes.set([xx, 0, xz, yx, yy, yz, -xz * yy, xz * yx - xx * yz, xx * yy]);
      middle.set([(v[0] + v[3]) / 2, (v[1] + v[4]) / 2, (v[2] + v[5]) / 2]);
      if (kind === 1) half.set([v[6] / 2, length / 2, v[7] / 2]);
      else {
        form[RADIUS_A] = v[6];
        form[RADIUS_B] = v[7];
        half.set([Math.max(v[6], v[7]), length / 2, Math.max(v[6], v[7])]);
      }
    } else if (kind === 4) {
      const xs = v.slice(2).filter((_, k) => k % 2 === 0), zs = v.slice(2).filter((_, k) => k % 2 === 1);
      const [lowX, highX, lowZ, highZ] = [Math.min(...xs), Math.max(...xs), Math.min(...zs), Math.max(...zs)];
      middle.set([(lowX + highX) / 2, (v[0] + v[1]) / 2, (lowZ + highZ) / 2]);
      half.set([(highX - lowX) / 2, (v[1] - v[0]) / 2, (highZ - lowZ) / 2]);
      this.#plans[i] = Float64Array.from(xs.flatMap((px, k) => [px - middle[0], zs[k] - middle[2]]));
    } else {
      middle.set(v.slice(0, 3));
      half.set(v.slice(3, 6).map((s) => kind === 0 ? s / 2 : s));
    }
    middle[0] += x;
    middle[2] += z;
    for (let a = 0; a < 3; a++) {
      const reach = Math.abs(axes[a]) * half[0] + Math.abs(axes[3 + a]) * half[1] + Math.abs(axes[6 + a]) * half[2];
      this.#boxes[i * 6 + a] = middle[a] - reach;
      this.#boxes[i * 6 + 3 + a] = middle[a] + reach;
    }
  }

  #grow(box: Float64Array, at: number, solid: number): void {
    for (let a = 0; a < 3; a++) {
      box[at + a] = Math.min(box[at + a], this.#boxes[solid * 6 + a]);
      box[at + 3 + a] = Math.max(box[at + 3 + a], this.#boxes[solid * 6 + 3 + a]);
    }
  }

  /** Makes the node of the solids from `from` to `to` in `#order`, split where they are farthest apart, and gives its number. */
  #split(from: number, to: number): number {
    const node = this.#used++;
    const box = this.#nodes.subarray(node * 6, node * 6 + 6);
    box.fill(Infinity, 0, 3).fill(-Infinity, 3);
    for (let i = from; i < to; i++) this.#grow(box, 0, this.#order[i]);
    if (to - from <= 3) {
      this.#left[node] = -1 - from;
      this.#right[node] = to - from;
      return node;
    }
    const sides = [box[3] - box[0], box[4] - box[1], box[5] - box[2]];
    const axis = sides.indexOf(Math.max(...sides));
    this.#order.subarray(from, to).sort((a, b) => this.#middle[a * 3 + axis] - this.#middle[b * 3 + axis]);
    const half = (from + to) >> 1;
    this.#left[node] = this.#split(from, half);
    this.#right[node] = this.#split(half, to);
    return node;
  }

  /** Whether a solid is `SLIGHT` and has not another right beside it on both sides, whichever way one takes it. */
  #alone(i: number): boolean {
    const kind = this.#form[i * 3], half = this.#half.subarray(i * 3, i * 3 + 3), sides = [0, 1, 2].sort((a, b) => half[a] - half[b]).slice(0, 2);
    if (kind > 2 || 2 * half[sides[1]] >= SLIGHT) return false;
    const [x, y, z] = this.#middle.subarray(i * 3, i * 3 + 3);
    return !sides.some((side) => {
      const [ax, ay, az] = this.#axes.subarray((i * 3 + side) * 3, (i * 3 + side) * 3 + 3), out = half[side] + 0.05;
      return [out, -out].every((to) => this.distance(x + ax * to, y + ay * to, z + az * to, 0.05, this.#out, i) < 0.05);
    });
  }

  /** Whether so much has been done for its lights that it has to do as it is. */
  get #spent(): boolean { return work.done - this.#begun > COVERED; }

  /** Whether a place is in another solid than `own`, how deep, and then the way out of it in `#out`. */
  #buried(x: number, y: number, z: number, own: number): number {
    return this.#spent ? 0 : -this.distance(x, y, z, 0, this.#out, own);
  }

  /**
   * The parts of a shining solid. A large one is taken a face at a time and in parts of `PART` metres, a small one as one. What is
   * inside another solid shines on nobody: of a plate of light through a house that is all but its rim.
   */
  #light({ kind, finish }: Shape, i: number, into: Lamp[]): void {
    if (finish !== EMISSIVE && finish !== WINDOWS && finish !== ROOMS) return;
    let [r, g, b] = this.shine.subarray(i * 3, i * 3 + 3);
    if (r + g + b < 0.002) return;
    const [hx, hy, hz] = this.#half.subarray(i * 3, i * 3 + 3);
    const [mx, my, mz] = this.#middle.subarray(i * 3, i * 3 + 3);
    const axes = this.#axes.subarray(i * 9, i * 9 + 9);
    const half = [hx, hy, hz], sorted = [...half].sort((p, q) => q - p);
    const thick = sorted[0] * 2, second = sorted[1] * 2;
    // How thin it is as light goes: a line, a plate's rim and a bulb are all thinner than a pane.
    if (finish === EMISSIVE) {
      const bright = SHINE + (BULB - SHINE) / (1 + (second / 0.35) ** 2);
      r *= bright; g *= bright; b *= bright;
    }
    /** From the solid's own frame into the world: a place, and a way. */
    const put = (x: number, y: number, z: number) => [mx + axes[0] * x + axes[3] * y + axes[6] * z, my + axes[1] * x + axes[4] * y + axes[7] * z, mz + axes[2] * x + axes[5] * y + axes[8] * z] as const;
    const way = (x: number, y: number, z: number) => [axes[0] * x + axes[3] * y + axes[6] * z, axes[1] * x + axes[4] * y + axes[7] * z, axes[2] * x + axes[5] * y + axes[8] * z] as const;
    if (thick <= 1.6 || second <= 1.2) {
      // Lines of light and bulbs: from any side they show a quarter of their surface in the mean. Round ones have less of it than a box.
      const long = half.indexOf(sorted[0]), parts = Math.max(1, Math.ceil(thick / (2 * this.#coarse)));
      const area = 2 * (hx * hy + hy * hz + hx * hz) * (kind === 2 || kind === 3 ? 0.78 : 1) / parts;
      const to = (k: number) => [0, 1, 2].map((a) => (a === long ? k : 0)) as [number, number, number];
      const [ux, uy, uz] = way(...to(1)), length = half[long] / parts, out = this.#out;
      let seen = 0;
      for (let k = 0; k < parts; k++) {
        // All of a part, or if its middle is covered, one half of it or the other.
        for (const [shift, share] of [[0, 1], [-0.5, 0.5], [0.5, 0.5]]) {
          let [x, y, z] = put(...to(((k + 0.5) / parts * 2 - 1) * half[long] + shift * length));
          const deep = this.#buried(x, y, z, i);
          if (deep > 0) {
            // Sunk in a wall it shines from where it comes out, if it does.
            const rises = half.reduce((sum, h, a) => a === long ? sum : sum + Math.abs(out[0] * axes[a * 3] + out[1] * axes[a * 3 + 1] + out[2] * axes[a * 3 + 2]) * h, 0);
            if (rises < deep + 0.005) continue;
            x += out[0] * (deep + 0.06); y += out[1] * (deep + 0.06); z += out[2] * (deep + 0.06);
            if (this.#buried(x, y, z, i) > 0) continue;
          }
          const size = area * share;
          into.push({ x, y, z, long: line(2 * length * share, second), ux, uy, uz, nx: 0, ny: 0, nz: 0, r: r * size, g: g * size, b: b * size, area: size, far: 0, of: this, solid: i });
          seen += size;
          if (share === 1) break;
        }
      }
      if (finish === EMISSIVE && seen > 0) {
        const [ax, ay, az] = way(...to(Math.max(0, half[long] - second / 2)));
        this.bright.push({ x: mx, y: my, z: mz, ax, ay, az, nx: 0, ny: 0, nz: 0, r: r * seen, g: g * seen, b: b * seen, half: second / 2 });
      }
      return;
    }
    /** One face: its middle, the way it faces and its two sides from the middle on, in the solid's own frame, and which places on it there are. */
    const face = (m: readonly number[], n: readonly number[], u: readonly number[], w: readonly number[], share = 1, there = (_u: number, _w: number) => true) => {
      const [nx, ny, nz] = way(n[0], n[1], n[2]);
      const [wide, high] = [Math.hypot(...u) * 2, Math.hypot(...w) * 2];
      const [x, y, z] = put(m[0] + n[0] * 0.1, m[1] + n[1] * 0.1, m[2] + n[2] * 0.1);
      // The windows are in the walls. What of a face lies on the ground shines on nobody.
      if ((finish !== EMISSIVE && Math.abs(ny) > 0.5) || (ny < -0.9 && y < 0.05) || wide * high < 0.05) return;
      const part = PART * Math.sqrt(this.#coarse), [us, ws] = [Math.ceil(wide / part), Math.ceil(high / part)];
      const places: (readonly [number, number])[] = [];
      for (let p = 0; p < us; p++) for (let q = 0; q < ws; q++) {
        const [du, dw] = [(p + 0.5) / us * 2 - 1, (q + 0.5) / ws * 2 - 1];
        if (there(du, dw)) places.push([du, dw]);
      }
      const area = wide * high * share / places.length;
      const across = wide / us > high / ws, [ux, uy, uz] = way(...(across ? u : w).map((n) => n / (across ? wide : high) * 2) as [number, number, number]);
      const long = across ? line(wide / us, high / ws) : line(high / ws, wide / us);
      let seen = 0;
      for (const [du, dw] of places) {
        // In the middle of its part, or if something covers it there, beside that.
        for (const [p, q] of BESIDE) {
          const [su, sw] = [du + p / us, dw + q / ws], [ox, oy, oz] = way(u[0] * su + w[0] * sw, u[1] * su + w[1] * sw, u[2] * su + w[2] * sw);
          if (this.#buried(x + ox, y + oy, z + oz, i) > 0) continue;
          into.push({ x: x + ox, y: y + oy, z: z + oz, long, ux, uy, uz, nx, ny, nz, r: r * area, g: g * area, b: b * area, area, far: 0, of: this, solid: i });
          seen += area;
          break;
        }
      }
      if (!seen) return;
      // The rim of a plate shows next to nothing beside its face.
      if (finish !== EMISSIVE || Math.min(wide, high) < second / 4) return;
      const longer = wide > high ? u : w, rest = Math.abs(wide - high) / Math.max(wide, high);
      const [ax, ay, az] = way(longer[0] * rest, longer[1] * rest, longer[2] * rest);
      this.bright.push({ x, y, z, ax, ay, az, nx, ny, nz, r: r * seen, g: g * seen, b: b * seen, half: Math.min(wide, high) / 2 });
    };
    if (kind === 2 || kind === 4) {
      // Round it goes by its corners. A slanting drum is taken as wide as it is in the middle.
      const mean = kind === 2 ? (this.#form[i * 3 + RADIUS_A] + this.#form[i * 3 + RADIUS_B]) / 2 : 0;
      const plan = this.#plans[i] ?? Float64Array.from({ length: 24 }, (_, k) => (k % 2 ? Math.sin : Math.cos)((k >> 1) * Math.PI / 6) * mean);
      let area = 0;
      for (let k = 0, n = plan.length; k < n; k += 2) {
        const [x, z, ex, ez] = [plan[k], plan[k + 1], plan[(k + 2) % n], plan[(k + 3) % n]];
        area += (x * ez - ex * z) / 2;
      }
      for (let k = 0, n = plan.length; k < n; k += 2) {
        const [x, z, ex, ez] = [plan[k], plan[k + 1], plan[(k + 2) % n], plan[(k + 3) % n]], long = Math.hypot(ex - x, ez - z) || 1, out = Math.sign(area) || 1;
        face([(x + ex) / 2, 0, (z + ez) / 2], [(ez - z) / long * out, 0, (x - ex) / long * out], [(ex - x) / 2, 0, (ez - z) / 2], [0, hy, 0]);
      }
      for (const side of [-1, 1]) face([0, hy * side, 0], [0, side, 0], [hx, 0, 0], [0, 0, hz], Math.abs(area) / (4 * hx * hz), (du, dw) => inside(plan, du * hx, dw * hz));
      return;
    }
    // A ball is taken for a box that is as much smaller as it has less surface.
    const [sx, sy, sz] = kind === 3 ? half.map((h) => h * 0.72) : half;
    for (const side of [-1, 1]) {
      face([hx * side, 0, 0], [side, 0, 0], [0, 0, sz], [0, sy, 0]);
      face([0, hy * side, 0], [0, side, 0], [sx, 0, 0], [0, 0, sz]);
      face([0, 0, hz * side], [0, 0, side], [sx, 0, 0], [0, sy, 0]);
    }
  }

  /** Lights that lie one behind the other as the one line they are, from the first end to the last, or null if they do not. */
  #row(cell: readonly Lamp[]): Pick<Lamp, 'x' | 'y' | 'z' | 'long' | 'ux' | 'uy' | 'uz'> | null {
    const [{ x, y, z, ux, uy, uz }] = cell;
    let [low, high] = [Infinity, -Infinity];
    for (const lamp of cell) {
      const [dx, dy, dz] = [lamp.x - x, lamp.y - y, lamp.z - z], along = dx * ux + dy * uy + dz * uz;
      if (!lamp.long || Math.abs(lamp.ux * ux + lamp.uy * uy + lamp.uz * uz) < 0.97 || dx * dx + dy * dy + dz * dz - along * along > 0.04) return null;
      low = Math.min(low, along - lamp.long);
      high = Math.max(high, along + lamp.long);
    }
    const middle = (low + high) / 2;
    return { x: x + ux * middle, y: y + uy * middle, z: z + uz * middle, long: (high - low) / 2, ux, uy, uz };
  }

  /** `parts` with those that are within the same `side` metres and face the same way made one, which stands where most of its light is. */
  #together(parts: readonly Lamp[], side: number): Lamp[] {
    return cellsOf(parts, side).map((cell) => {
      if (cell.length === 1) return cell[0];
      const weigh = (lamp: Lamp) => lamp.r + lamp.g + lamp.b;
      const whole = cell.reduce((sum, lamp) => sum + weigh(lamp), 0);
      const mean = (of: (lamp: Lamp) => number) => cell.reduce((sum, lamp) => sum + of(lamp) * weigh(lamp), 0) / whole;
      const total = (of: (lamp: Lamp) => number) => cell.reduce((sum, lamp) => sum + of(lamp), 0);
      const row = this.#row(cell);
      const one: Lamp = {
        ...cell[0], ...row ?? { long: 0, x: mean((l) => l.x), y: mean((l) => l.y), z: mean((l) => l.z) },
        r: total((l) => l.r), g: total((l) => l.g), b: total((l) => l.b), area: total((l) => l.area), far: mean((l) => l.far),
        solid: cell.every((l) => l.solid === cell[0].solid) ? cell[0].solid : -1,
      };
      if (row || this.#spent || this.distance(one.x, one.y, one.z, 1, new Float64Array(3), one.solid) > 0.02) return one;
      // The middle of them is in a wall. Then it is where the nearest of them to it is.
      const away = (l: Lamp) => (l.x - one.x) ** 2 + (l.y - one.y) ** 2 + (l.z - one.z) ** 2;
      const { x, y, z, solid } = cell.reduce((best, lamp) => away(lamp) < away(best) ? lamp : best);
      return { ...one, x, y, z, solid };
    });
  }

  /**
   * The nearest solid along a ray, nearer than `hit.distance`, written into `hit`. With `any` it stops at the first it comes
   * upon, which is all a shadow needs. `skip` is a solid that the ray goes through, as it does through what is `SLIGHT`. Gives back whether it found one.
   */
  cast(ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, hit: Hit, any = false, skip = -1): boolean {
    if (!this.count) return false;
    const ix = 1 / (dx || EPS), iy = 1 / (dy || EPS), iz = 1 / (dz || EPS);
    const nodes = this.#nodes, stack = this.#stack;
    let top = 0, found = false;
    stack[top++] = 0;
    while (top > 0) {
      const node = stack[--top], at = node * 6;
      const ax = (nodes[at] - ox) * ix, bx = (nodes[at + 3] - ox) * ix;
      const ay = (nodes[at + 1] - oy) * iy, by = (nodes[at + 4] - oy) * iy;
      const az = (nodes[at + 2] - oz) * iz, bz = (nodes[at + 5] - oz) * iz;
      const enter = Math.max(ax < bx ? ax : bx, ay < by ? ay : by, az < bz ? az : bz);
      const leave = Math.min(ax < bx ? bx : ax, ay < by ? by : ay, az < bz ? bz : az);
      if (leave < 0 || enter > leave || enter > hit.distance) continue;
      const left = this.#left[node];
      if (left >= 0) {
        stack[top++] = this.#right[node];
        stack[top++] = left;
        continue;
      }
      for (let k = -1 - left, end = k + this.#right[node]; k < end; k++) {
        const solid = this.#order[k];
        work.done++;
        if (solid === skip || this.#slight[solid] || !this.#meet(solid, ox, oy, oz, dx, dy, dz, hit)) continue;
        hit.solid = solid;
        hit.building = this;
        found = true;
        if (any) return true;
      }
    }
    return found;
  }

  /** Whether a ray that begins outside a solid meets it nearer than `hit.distance`; then `hit` has how far and the way it faces. */
  #meet(i: number, ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, hit: Hit): boolean {
    const m = this.#middle, a = this.#axes, h = this.#half, i3 = i * 3, i9 = i * 9;
    const rx = ox - m[i3], ry = oy - m[i3 + 1], rz = oz - m[i3 + 2];
    const kind = this.#form[i3];
    let px = rx, py = ry, pz = rz, vx = dx, vy = dy, vz = dz;
    const turned = kind === 1 || kind === 2;
    if (turned) {
      px = rx * a[i9] + ry * a[i9 + 1] + rz * a[i9 + 2];
      py = rx * a[i9 + 3] + ry * a[i9 + 4] + rz * a[i9 + 5];
      pz = rx * a[i9 + 6] + ry * a[i9 + 7] + rz * a[i9 + 8];
      vx = dx * a[i9] + dy * a[i9 + 1] + dz * a[i9 + 2];
      vy = dx * a[i9 + 3] + dy * a[i9 + 4] + dz * a[i9 + 5];
      vz = dx * a[i9 + 6] + dy * a[i9 + 7] + dz * a[i9 + 8];
    }
    const hx = h[i3], hy = h[i3 + 1], hz = h[i3 + 2];
    let t = Infinity, nx = 0, ny = 0, nz = 0;
    if (kind <= 1) {
      const ix = 1 / (vx || EPS), iy = 1 / (vy || EPS), iz = 1 / (vz || EPS);
      const tx = -px * ix - Math.abs(ix) * hx, ty = -py * iy - Math.abs(iy) * hy, tz = -pz * iz - Math.abs(iz) * hz;
      const ex = -px * ix + Math.abs(ix) * hx, ey = -py * iy + Math.abs(iy) * hy, ez = -pz * iz + Math.abs(iz) * hz;
      const enter = Math.max(tx, ty, tz);
      if (enter < 0 || enter > Math.min(ex, ey, ez)) return false;
      t = enter;
      if (enter === tx) nx = vx > 0 ? -1 : 1;
      else if (enter === ty) ny = vy > 0 ? -1 : 1;
      else nz = vz > 0 ? -1 : 1;
    } else if (kind === 3) {
      const qx = px / hx, qy = py / hy, qz = pz / hz, wx = vx / hx, wy = vy / hy, wz = vz / hz;
      const A = wx * wx + wy * wy + wz * wz, B = qx * wx + qy * wy + qz * wz, C = qx * qx + qy * qy + qz * qz - 1;
      const D = B * B - A * C;
      if (D < 0 || C < 0) return false;
      t = (-B - Math.sqrt(D)) / A;
      if (t < 0) return false;
      nx = (qx + wx * t) / hx;
      ny = (qy + wy * t) / hy;
      nz = (qz + wz * t) / hz;
      const l = Math.hypot(nx, ny, nz) || 1;
      nx /= l; ny /= l; nz /= l;
    } else if (kind === 2) {
      // A cone cut off at both ends: its radius goes from one end's to the other's.
      const ra = this.#form[i3 + RADIUS_A], rb = this.#form[i3 + RADIUS_B];
      const k = (rb - ra) / (2 * hy), mid = (ra + rb) / 2;
      const rad = mid + k * py;
      const A = vx * vx + vz * vz - k * k * vy * vy, B = px * vx + pz * vz - rad * k * vy, C = px * px + pz * pz - rad * rad;
      const D = B * B - A * C;
      if (D >= 0 && Math.abs(A) > EPS) {
        const root = Math.sqrt(D);
        for (const s of [(-B - root) / A, (-B + root) / A]) {
          const y = py + vy * s;
          if (s < 0 || s >= t || Math.abs(y) > hy || mid + k * y < 0) continue;
          const x = px + vx * s, z = pz + vz * s;
          if (x * vx + z * vz - k * (mid + k * y) * vy > 0) continue;
          t = s;
          const l = Math.hypot(x, z) || 1, f = 1 / Math.sqrt(1 + k * k);
          nx = x / l * f; ny = -k * f; nz = z / l * f;
        }
      }
      const cap = vy > 0 ? -1 : 1, s = (cap * hy - py) / (vy || EPS);
      if (s >= 0 && s < t) {
        const x = px + vx * s, z = pz + vz * s, r = cap < 0 ? ra : rb;
        if (x * x + z * z <= r * r) {
          t = s;
          nx = nz = 0;
          ny = cap;
        }
      }
    } else {
      const plan = this.#plans[i]!, n = plan.length;
      const cap = vy > 0 ? -1 : 1, s = (cap * hy - py) / (vy || EPS);
      if (s >= 0 && inside(plan, px + vx * s, pz + vz * s)) {
        t = s;
        ny = cap;
      }
      for (let k = 0; k < n; k += 2) {
        const x = plan[k], z = plan[k + 1], ex = plan[(k + 2) % n] - x, ez = plan[(k + 3) % n] - z;
        const cross = vx * ez - vz * ex;
        if (Math.abs(cross) < EPS) continue;
        const s = ((x - px) * ez - (z - pz) * ex) / cross, u = ((x - px) * vz - (z - pz) * vx) / cross;
        if (s < 0 || s >= t || u < 0 || u > 1 || Math.abs(py + vy * s) > hy) continue;
        t = s;
        const l = Math.hypot(ex, ez) || 1, side = ez * vx - ex * vz > 0 ? -1 : 1;
        nx = ez / l * side; ny = 0; nz = -ex / l * side;
      }
    }
    if (!(t < hit.distance)) return false;
    hit.distance = t;
    if (turned) {
      hit.nx = nx * a[i9] + ny * a[i9 + 3] + nz * a[i9 + 6];
      hit.ny = nx * a[i9 + 1] + ny * a[i9 + 4] + nz * a[i9 + 7];
      hit.nz = nx * a[i9 + 2] + ny * a[i9 + 5] + nz * a[i9 + 8];
    } else {
      hit.nx = nx;
      hit.ny = ny;
      hit.nz = nz;
    }
    return true;
  }

  /**
   * How far a place is from the nearest surface, below 0 inside a solid, and never more than `far`. `out` gets the way
   * away from that surface. The distance to a round or a sloping one is near enough and not exact. `skip` is a solid that does not count,
   * and what is `SLIGHT` counts only where nothing else is near.
   */
  distance(x: number, y: number, z: number, far: number, out: Float64Array, skip = -1): number {
    let best = far, slight = far, tried = 0;
    const nodes = this.#nodes, stack = this.#stack;
    if (!this.count) return best;
    let top = 0;
    stack[top++] = 0;
    while (top > 0) {
      const node = stack[--top], at = node * 6;
      const ex = Math.max(nodes[at] - x, 0, x - nodes[at + 3]), ey = Math.max(nodes[at + 1] - y, 0, y - nodes[at + 4]), ez = Math.max(nodes[at + 2] - z, 0, z - nodes[at + 5]);
      if (ex * ex + ey * ey + ez * ez > (best > 0 ? best * best : 0)) continue;
      const left = this.#left[node];
      if (left >= 0) {
        stack[top++] = this.#right[node];
        stack[top++] = left;
        continue;
      }
      for (let k = -1 - left, end = k + this.#right[node]; k < end; k++) {
        const solid = this.#order[k];
        if (solid === skip) continue;
        const corners = this.#plans[solid];
        tried += corners ? corners.length / 4 : 1;
        if (!this.#slight[solid]) best = this.#apart(solid, x, y, z, best, out);
        else if (best === far) slight = this.#apart(solid, x, y, z, slight, this.#aside);
      }
    }
    work.done += tried;
    if (best < far || slight === far) return best;
    out.set(this.#aside);
    return slight;
  }

  #apart(i: number, x: number, y: number, z: number, best: number, out: Float64Array): number {
    const m = this.#middle, a = this.#axes, h = this.#half, i3 = i * 3, i9 = i * 9;
    const rx = x - m[i3], ry = y - m[i3 + 1], rz = z - m[i3 + 2];
    const kind = this.#form[i3];
    const px = rx * a[i9] + ry * a[i9 + 1] + rz * a[i9 + 2];
    const py = rx * a[i9 + 3] + ry * a[i9 + 4] + rz * a[i9 + 5];
    const pz = rx * a[i9 + 6] + ry * a[i9 + 7] + rz * a[i9 + 8];
    let d: number, nx = 0, ny = 0, nz = 0;
    if (kind === 3) {
      const [hx, hy, hz] = [h[i3], h[i3 + 1], h[i3 + 2]];
      const l = Math.hypot(px / hx, py / hy, pz / hz) || EPS;
      nx = px / (hx * hx); ny = py / (hy * hy); nz = pz / (hz * hz);
      const g = Math.hypot(nx, ny, nz) || EPS;
      d = l * (l - 1) / g;
      if (l < 1) d = (l - 1) * Math.min(hx, hy, hz);
      nx /= g; ny /= g; nz /= g;
    } else if (kind === 2 || kind === 4) {
      let side: number;
      const qy = Math.abs(py) - h[i3 + 1];
      if (kind === 2) {
        const ra = this.#form[i3 + RADIUS_A], rb = this.#form[i3 + RADIUS_B], hy = h[i3 + 1];
        const r = Math.hypot(px, pz), k = (rb - ra) / (2 * hy);
        const y1 = Math.max(-hy, Math.min(hy, py));
        side = (r - ((ra + rb) / 2 + k * y1)) / Math.sqrt(1 + k * k);
        nx = r > EPS ? px / r : 1;
        nz = r > EPS ? pz / r : 0;
      } else {
        const plan = this.#plans[i]!, n = plan.length;
        side = Infinity;
        for (let k = 0; k < n; k += 2) {
          const ax = plan[k], az = plan[k + 1], ex = plan[(k + 2) % n] - ax, ez = plan[(k + 3) % n] - az;
          const t = Math.max(0, Math.min(1, ((px - ax) * ex + (pz - az) * ez) / (ex * ex + ez * ez || EPS)));
          const wx = px - ax - ex * t, wz = pz - az - ez * t, l = Math.hypot(wx, wz);
          if (l >= side) continue;
          side = l;
          if (l > EPS) { nx = wx / l; nz = wz / l; continue; }
          // Right on the wall there is no way from the wall to the place, and out is the way the wall faces.
          const long = Math.hypot(ex, ez) || 1, out = inside(plan, px + ez / long * 1e-4, pz - ex / long * 1e-4) ? -1 : 1;
          nx = ez / long * out; nz = -ex / long * out;
        }
        if (side > EPS && inside(plan, px, pz)) { side = -side; nx = -nx; nz = -nz; }
      }
      if (side > 0 && qy > 0) {
        d = Math.hypot(side, qy);
        nx *= side / d; nz *= side / d; ny = Math.sign(py) * qy / d;
      } else if (qy > side) { d = qy; nx = nz = 0; ny = Math.sign(py) || 1; }
      else d = side;
    } else {
      const qx = Math.abs(px) - h[i3], qy = Math.abs(py) - h[i3 + 1], qz = Math.abs(pz) - h[i3 + 2];
      if (qx > 0 || qy > 0 || qz > 0) {
        const [cx, cy, cz] = [Math.max(qx, 0), Math.max(qy, 0), Math.max(qz, 0)];
        d = Math.hypot(cx, cy, cz);
        nx = Math.sign(px) * cx / d; ny = Math.sign(py) * cy / d; nz = Math.sign(pz) * cz / d;
      } else {
        d = Math.max(qx, qy, qz);
        if (d === qx) nx = Math.sign(px) || 1;
        else if (d === qy) ny = Math.sign(py) || 1;
        else nz = Math.sign(pz) || 1;
      }
    }
    if (d >= best) return best;
    out[0] = nx * a[i9] + ny * a[i9 + 3] + nz * a[i9 + 6];
    out[1] = nx * a[i9 + 1] + ny * a[i9 + 4] + nz * a[i9 + 7];
    out[2] = nx * a[i9 + 2] + ny * a[i9 + 5] + nz * a[i9 + 8];
    return d;
  }
}

/** Those of `parts` that are within the same `side` metres and face the same way, together. */
function cellsOf(parts: readonly Lamp[], side: number): Lamp[][] {
  const cells = new Map<string, Lamp[]>();
  for (const lamp of parts) {
    const key = [lamp.x, lamp.y, lamp.z].map((n) => Math.floor(n / side)).concat([lamp.nx, lamp.ny, lamp.nz].map((n) => Math.round(n * 1.3))).join();
    const cell = cells.get(key);
    if (cell) cell.push(lamp);
    else cells.set(key, [lamp]);
  }
  return [...cells.values()];
}

/** Whether a place is within a footprint, however its corners run. */
function inside(plan: Float64Array, x: number, z: number): boolean {
  let odd = false;
  for (let i = 0, j = plan.length - 2; i < plan.length; j = i, i += 2) {
    const az = plan[i + 1], bz = plan[j + 1];
    if ((az > z) !== (bz > z) && x < (plan[j] - plan[i]) * (z - az) / (bz - az) + plan[i]) odd = !odd;
  }
  return odd;
}
