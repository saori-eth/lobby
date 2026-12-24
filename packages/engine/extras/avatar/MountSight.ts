// WHAT ANYBODY CAN SEE of the mesh of a mount (./MountBuild): it is looked at from all around, straight on, and a triangle of which nothing is ever in front is
// inside of something and can go. What lies close over it does not hide it, only what is in front of it from everywhere does.
import * as THREE from 'three';
import type { Place } from './MountForms';
import type { Recipe } from './MountRecipe';

/**
 * From where it is looked at, how large a pixel of that is, in millimetres, and whether it is told of what is smaller than one as well. If only from the `front`,
 * what looks away is left out of what is closed: whoever sees that from behind sees something of its own part before it. Only the largest triangles are looked at
 * as what may be in front of others, unless it is to be `sure`: they hide nearly all that is hidden, in a fifth of the time, and what they do not hide is said to
 * be seen, so that of what can be seen nothing is missed for that.
 */
export interface Looks { ways: readonly Place[]; step: number; small?: boolean; front?: boolean; sure?: boolean }
/** Spread evenly, and in turn from sides that have little to do with each other, so that most of it is seen after a few. */
export const around = (count: number, from = 0): Place[] => Array.from({ length: count }, (_, k): Place => { const i = (k * 23) % count, y = 1 - (2 * i + 1) / count, out = Math.sqrt(1 - y * y), turn = i * 2.39996 + from; return [Math.cos(turn) * out, y, Math.sin(turn) * out]; });
/** Most of what is seen, in little time, and then what is small or behind a gap as well. */
export const LOOK: Looks = { ways: around(32), step: 16, small: true }, SEARCH: Looks = { ways: around(91), step: 8, small: true, front: true };
/** What is no further behind what is in front than this lies in it, and is seen as well as that. */
const SLACK = 0.4;
/** Of a surface of more square millimetres than that the pixels are larger, so that no mount takes much longer than others. */
const LARGE = 32e6;

/** Where its joints and its wheels have what is on them, if so much of each driver is on, from -1 to 1, and its wheels and motors have turned by `spun`. */
function posed({ joints, wheels, moves }: Recipe, much: number, spun: number): THREE.Matrix4[] {
  const about = ({ x, y, z }: THREE.Vector3, turn: THREE.Matrix4, lift = 0) => new THREE.Matrix4().makeTranslation(x * 1000, y * 1000 + lift, z * 1000).multiply(turn).multiply(new THREE.Matrix4().makeTranslation(-x * 1000, -y * 1000, -z * 1000));
  const out = joints.map((rest, joint) => {
    const turn = [0, 0, 0];
    let lift = 0;
    // The body takes all of it along.
    if (joint) for (const move of moves) if (move.joint === joint) {
      const by = move.amount * (move.driver === 'engine' || move.driver === 'distance' ? spun : move.driver === 'push' || move.driver === 'brake' ? Math.max(0, much) : much);
      if (move.axis === 'lift') lift += by;
      else turn[move.axis === 'pitch' ? 0 : move.axis === 'yaw' ? 1 : 2] += THREE.MathUtils.degToRad(by);
    }
    return about(rest, new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(...turn as [number, number, number])), lift);
  });
  return [...out, ...wheels.map(({ joint, at }) => out[joint].clone().multiply(about(joint ? at.clone().add(joints[joint]) : at, new THREE.Matrix4().makeRotationX(spun))))];
}

/** What is known of a triangle: nothing yet, that it can be seen, and that it never can. */
export const ASKED = 0, SHOWS = 1, NEVER = 2;
/** Its triangles: the places of its corners in millimetres, and which joint and part each corner is of. */
export type Triangles = Record<'place' | 'joint' | 'part' | 'index', ArrayLike<number>>;

function areaOf(place: Float64Array, a: number, b: number, c: number): number {
  const ux = place[b] - place[a], uy = place[b + 1] - place[a + 1], uz = place[b + 2] - place[a + 2], vx = place[c] - place[a], vy = place[c + 1] - place[a + 1], vz = place[c + 2] - place[a + 2], x = uy * vz - uz * vy, y = uz * vx - ux * vz, z = ux * vy - uy * vx;
  return Math.sqrt(x * x + y * y + z * z) / 2;
}

/** How large the columns are that all is put in, how far apart the places are that are looked at, in millimetres, of what lies in one part and of what lies in several, and how often two are compared at the most. */
const COLUMN = 24, APART = [40, 14] as const, PAINS = 2e6;
/** What is in which part that is closed: all of them, in columns. */
class Columns {
  pains = PAINS;
  readonly left: number;
  readonly back: number;
  readonly size: number;
  readonly wide: number;
  /** The last one that was put in each column, or -1 for none and -2 where it does not matter, and for each one that was put in which triangle it is and which one came before. */
  readonly first: Int32Array;
  readonly who: number[] = [];
  readonly next: number[] = [];
  /** Of each triangle its corners from above, how high it is at 0, 0 and how it rises along x and z, and its highest corner. */
  readonly told: Float64Array;
  readonly part: Int32Array;
  readonly joint: Int32Array;
  /** How often each part goes around the place that is looked at. */
  readonly turns: Int32Array;
  constructor(place: ArrayLike<number>, index: ArrayLike<number>, joint: ArrayLike<number>, part: ArrayLike<number>, shut: readonly boolean[], seen: Uint8Array) {
    let [left, back, right, front] = [Infinity, Infinity, -Infinity, -Infinity];
    for (let i = 0; i < place.length; i += 3) { left = Math.min(left, place[i]); right = Math.max(right, place[i]); back = Math.min(back, place[i + 2]); front = Math.max(front, place[i + 2]); }
    this.size = Math.max(COLUMN, Math.max(right - left, front - back) / 250);
    this.left = left;
    this.back = back;
    this.wide = Math.ceil((right - left) / this.size) + 1;
    this.first = new Int32Array(this.wide * (Math.ceil((front - back) / this.size) + 1)).fill(-1);
    this.told = new Float64Array(seen.length * 10);
    this.part = Int32Array.from({ length: seen.length }, (_, t) => part[index[t * 3]]);
    this.joint = Int32Array.from({ length: seen.length }, (_, t) => joint[index[t * 3]]);
    this.turns = new Int32Array(shut.length);
    for (let t = 0; t < seen.length; t++) {
      const { told } = this, a = index[t * 3] * 3, b = index[t * 3 + 1] * 3, c = index[t * 3 + 2] * 3, [ax, ay, az, bx, by, bz, cx, cy, cz] = [place[a], place[a + 1], place[a + 2], place[b], place[b + 1], place[b + 2], place[c], place[c + 1], place[c + 2]], all = (bx - ax) * (cz - az) - (cx - ax) * (bz - az);
      const along = ((by - ay) * (cz - az) - (cy - ay) * (bz - az)) / all, over = ((cy - ay) * (bx - ax) - (by - ay) * (cx - ax)) / all;
      told.set([ax, az, bx, bz, cx, cz, ay - along * ax - over * az, along, over, Math.max(ay, by, cy)], t * 10);
    }
    // Only what is above or below of something that is asked for matters.
    for (let t = 0; t < seen.length; t++) if (seen[t] === ASKED) this.put(t, true);
    for (let t = 0; t < seen.length; t++) if (shut[this.part[t]]) this.put(t, false);
  }
  put(t: number, asked: boolean): void {
    const { told, size, wide, left, back, first, who, next } = this, i = t * 10, x0 = Math.floor((Math.min(told[i], told[i + 2], told[i + 4]) - left) / size), x1 = Math.floor((Math.max(told[i], told[i + 2], told[i + 4]) - left) / size), z1 = Math.floor((Math.max(told[i + 1], told[i + 3], told[i + 5]) - back) / size);
    for (let z = Math.floor((Math.min(told[i + 1], told[i + 3], told[i + 5]) - back) / size); z <= z1; z++) for (let x = x0; x <= x1; x++) {
      const column = z * wide + x;
      if (asked) first[column] = -2;
      else if (first[column] !== -1 && this.pains-- > 0) first[column] = who.push(t) - 1 - next.push(first[column]) + next.length;
    }
  }
  /** Adds up of all that is above a place how often each part goes around it, but `of` which it is itself, or takes that back. */
  around(column: number, x: number, y: number, z: number, own: number, of: number, by: number): void {
    const { first, who, next, told, part, joint, turns } = this;
    for (let n = first[column]; n >= 0; n = next[n]) {
      const t = who[n], i = t * 10;
      if (told[i + 9] <= y || part[t] === of || joint[t] !== own) continue;
      const ax = told[i] - x, az = told[i + 1] - z, bx = told[i + 2] - x, bz = told[i + 3] - z, cx = told[i + 4] - x, cz = told[i + 5] - z, u = bx * cz - cx * bz, v = cx * az - ax * cz, w = ax * bz - bx * az;
      if (u > 0 ? !(v > 0 && w > 0) : !(u < 0 && v < 0 && w < 0)) continue;
      if (told[i + 6] + told[i + 7] * x + told[i + 8] * z > y) turns[part[t]] += u > 0 ? by : -by;
    }
    this.pains -= 20;
  }
  /** Which part a place is inside of that goes with `own`, if possible the one that is said, or -1. */
  within(x: number, y: number, z: number, own: number, of: number, last: number): number {
    const { first, size, wide, left, back, who, next, part, turns } = this, column = Math.floor((z - back) / size) * wide + Math.floor((x - left) / size);
    if (!(column >= 0 && column < first.length)) return -1;
    this.around(column, x, y, z, own, of, 1);
    let is = last >= 0 && turns[last] ? last : -1;
    for (let n = first[column]; n >= 0 && is < 0; n = next[n]) if (turns[part[who[n]]]) is = part[who[n]];
    this.around(column, x, y, z, own, of, -1);
    return is;
  }
}
/** How many pixels wide the squares are by which it is told where anything matters: 2 to the power of that. */
const SQUARE = 3, WITHIN = (1 << SQUARE) - 1;
/** How many of the largest triangles are looked at as what may be in front of others. */
const LARGEST = 300;

/**
 * A picture of how near what is in front is, looked at from one side. What is done for each corner and each triangle is a function of its own, for a browser
 * is quick only with what is short and called often, and all of this runs for a few hundredths of a second.
 */
class Picture {
  /** Where each corner is on it, to the right, up and towards who looks, and the least of the first two. */
  readonly at: Float64Array;
  left = 0;
  low = 0;
  wide = 0;
  across = 0;
  near = new Float32Array(0);
  /** For each square how far back it goes what is asked for there. In front of that all matters, and where nothing is asked for nothing does. */
  squares = new Float32Array(0);
  readonly place: Float64Array;
  readonly index: Int32Array;
  readonly joint: Int32Array;
  constructor({ place, index, joint }: Triangles) {
    this.place = Float64Array.from(place);
    this.index = Int32Array.from(index);
    this.joint = Int32Array.from(joint);
    this.at = new Float64Array(place.length);
  }
  /** Puts the corners from one to another on it that go with the same joint. */
  lay(i: number, e: Float64Array): void {
    const { place, at } = this, a = place[i], b = place[i + 1], c = place[i + 2];
    at[i] = e[0] * a + e[4] * b + e[8] * c + e[12];
    at[i + 1] = e[1] * a + e[5] * b + e[9] * c + e[13];
    at[i + 2] = e[2] * a + e[6] * b + e[10] * c + e[14];
  }
  begin(poses: readonly Float64Array[]): void {
    const { at, joint } = this;
    let [left, low, most, high] = [Infinity, Infinity, -Infinity, -Infinity];
    for (let i = 0; i < joint.length; i++) {
      this.lay(i * 3, poses[joint[i]]);
      const u = at[i * 3], v = at[i * 3 + 1];
      if (u < left) left = u;
      if (u > most) most = u;
      if (v < low) low = v;
      if (v > high) high = v;
    }
    this.left = left + 0.5;
    this.low = low + 0.5;
    this.wide = (Math.ceil(most - left) | 0) + 1;
    this.across = (this.wide >> SQUARE) + 1;
    const tall = (Math.ceil(high - low) | 0) + 1, squares = this.across * ((tall >> SQUARE) + 1);
    if (this.near.length < this.wide * tall) this.near = new Float32Array(this.wide * tall);
    if (this.squares.length < squares) this.squares = new Float32Array(squares);
    this.near.fill(-Infinity, 0, this.wide * tall);
    this.squares.fill(Infinity, 0, squares);
  }
  /** Whether a triangle looks away. */
  away(t: number): boolean {
    const { at, index } = this, i = index[t * 3] * 3, j = index[t * 3 + 1] * 3, k = index[t * 3 + 2] * 3;
    return (at[j] - at[i]) * (at[k + 1] - at[i + 1]) - (at[k] - at[i]) * (at[j + 1] - at[i + 1]) < 0;
  }
  /** Says that a triangle is asked for. */
  ask(t: number): void {
    const { at, index, left, low, squares, across } = this, i = index[t * 3] * 3, j = index[t * 3 + 1] * 3, k = index[t * 3 + 2] * 3, z = Math.min(at[i + 2], at[j + 2], at[k + 2]);
    const x0 = Math.max(0, Math.min(at[i], at[j], at[k]) - left) >> SQUARE, x1 = Math.ceil(Math.max(at[i], at[j], at[k]) - left) >> SQUARE, y1 = Math.ceil(Math.max(at[i + 1], at[j + 1], at[k + 1]) - low) >> SQUARE;
    for (let y = Math.max(0, Math.min(at[i + 1], at[j + 1], at[k + 1]) - low) >> SQUARE; y <= y1; y++) for (let x = x0; x <= x1; x++) if (z < squares[y * across + x]) squares[y * across + x] = z;
  }
  /** Whether anything is asked for behind what is so near, from one place to another. */
  matters(x0: number, y0: number, x1: number, y1: number, front: number): boolean {
    const { squares, across } = this, a = (x0 < 0 ? 0 : x0) >> SQUARE, b = x1 >> SQUARE, end = y1 >> SQUARE;
    for (let y = (y0 < 0 ? 0 : y0) >> SQUARE; y <= end; y++) for (let x = a; x <= b; x++) if (squares[y * across + x] <= front) return true;
    return false;
  }
  /** Draws a triangle, but not one that looks away if it is of a shape that is closed: that has the rest of it in front. */
  draw(t: number, shut: boolean): void {
    const { at, index, left, low, squares, across, near, wide } = this;
    let i = index[t * 3] * 3, j = index[t * 3 + 1] * 3, k = index[t * 3 + 2] * 3;
    const ux = at[j] - at[i], uy = at[j + 1] - at[i + 1], uz = at[j + 2] - at[i + 2], vx = at[k] - at[i], vy = at[k + 1] - at[i + 1], vz = at[k + 2] - at[i + 2], turn = ux * vy - vx * uy;
    if ((turn < 1e-6 && turn > -1e-6) || (shut && turn < 0)) return;
    const front = Math.max(at[i + 2], at[j + 2], at[k + 2]);
    if (!this.matters(Math.min(at[i], at[j], at[k]) - left, Math.min(at[i + 1], at[j + 1], at[k + 1]) - low, Math.max(at[i], at[j], at[k]) - left, Math.max(at[i + 1], at[j + 1], at[k + 1]) - low, front)) return;
    // How much nearer it is by one to the right, and by one up.
    const zx = (uz * vy - vz * uy) / turn, zy = (vz * ux - uz * vx) / turn, z0 = at[i + 2] - (at[i] - left) * zx - (at[i + 1] - low) * zy;
    // Its corners from the lowest up, and row by row what is between the way from the first to the last and those by the other.
    let n = i;
    if (at[j + 1] < at[i + 1]) { i = j; j = n; }
    if (at[k + 1] < at[i + 1]) { n = k; k = j; j = i; i = n; } else if (at[k + 1] < at[j + 1]) { n = k; k = j; j = n; }
    const ax = at[i] - left, ay = at[i + 1] - low, bx = at[j] - left, by = at[j + 1] - low, cx = at[k] - left, cy = at[k + 1] - low, long = (cx - ax) / (cy - ay), lower = (bx - ax) / (by - ay), upper = (cx - bx) / (cy - by), end = Math.floor(cy) | 0;
    for (let y = Math.ceil(ay) | 0; y <= end; ) {
      // As many rows at a time as a square has, from the first square to the last where it matters.
      const top = y | WITHIN, band = top < end ? top : end, p0 = ax + (y - ay) * long, p1 = ax + (band - ay) * long, q0 = y < by ? ax + (y - ay) * lower : y < cy ? bx + (y - by) * upper : cx, q1 = band < by ? ax + (band - ay) * lower : band < cy ? bx + (band - by) * upper : cx, row = (y >> SQUARE) * across, bend = y < by && band >= by ? bx : p0;
      let first = Math.max(0, Math.min(p0, p1, q0, q1, bend)) >> SQUARE, last = Math.max(p0, p1, q0, q1, bend) >> SQUARE;
      while (first <= last && !(squares[row + first] <= front)) first++;
      if (first <= last) {
        while (!(squares[row + last] <= front)) last--;
        first <<= SQUARE;
        last = (last << SQUARE) | WITHIN;
        for (; y <= band; y++) {
          const p = ax + (y - ay) * long, q = y < by ? ax + (y - ay) * lower : y < cy ? bx + (y - by) * upper : cx, base = y * wide;
          let x = Math.ceil(p < q ? p : q) | 0, stop = Math.floor(p < q ? q : p) | 0;
          if (x < first) x = first;
          if (stop > last) stop = last;
          for (let z = z0 + x * zx + y * zy; x <= stop; x++, z += zx) if (z > near[base + x]) near[base + x] = z;
        }
      }
      y = band + 1;
    }
  }
  /**
   * Whether any pixel of a triangle is as near as what is in front there. One that is too `small` to have a pixel is looked for in the one that its middle is in,
   * with as much slack as it leans within that, unless that is more than it says.
   */
  shows(t: number, small: number): boolean {
    const { at, index, left, low, near, wide } = this;
    let i = index[t * 3] * 3, j = index[t * 3 + 1] * 3, k = index[t * 3 + 2] * 3;
    const ux = at[j] - at[i], uy = at[j + 1] - at[i + 1], uz = at[j + 2] - at[i + 2], vx = at[k] - at[i], vy = at[k + 1] - at[i + 1], vz = at[k + 2] - at[i + 2], turn = ux * vy - vx * uy;
    if (turn < 1e-6 && turn > -1e-6) return false;
    const zx = (uz * vy - vz * uy) / turn, zy = (vz * ux - uz * vx) / turn, z0 = at[i + 2] - (at[i] - left) * zx - (at[i + 1] - low) * zy;
    let n = i, met = false;
    if (at[j + 1] < at[i + 1]) { i = j; j = n; }
    if (at[k + 1] < at[i + 1]) { n = k; k = j; j = i; i = n; } else if (at[k + 1] < at[j + 1]) { n = k; k = j; j = n; }
    const ax = at[i] - left, ay = at[i + 1] - low, bx = at[j] - left, by = at[j + 1] - low, cx = at[k] - left, cy = at[k + 1] - low, long = (cx - ax) / (cy - ay), lower = (bx - ax) / (by - ay), upper = (cx - bx) / (cy - by), end = Math.floor(cy) | 0;
    for (let y = Math.ceil(ay) | 0; y <= end; y++) {
      const p = ax + (y - ay) * long, q = y < by ? ax + (y - ay) * lower : y < cy ? bx + (y - by) * upper : cx, base = y * wide, stop = Math.floor(p < q ? q : p) | 0;
      let x = Math.ceil(p < q ? p : q) | 0;
      if (x <= stop) met = true;
      for (let z = z0 + x * zx + y * zy; x <= stop; x++, z += zx) if (z >= near[base + x] - SLACK) return true;
    }
    const leans = (Math.abs(zx) + Math.abs(zy)) / 2;
    if (met || leans > small) return false;
    const x = Math.round((ax + bx + cx) / 3) | 0, y = Math.round((ay + by + cy) / 3) | 0;
    return z0 + x * zx + y * zy >= near[y * wide + x] - SLACK - leans;
  }
}

/** Finds out which triangles of a mesh can be seen. A part that is `shut` has an outside all around. */
export class Sight {
  readonly recipe: Recipe;
  readonly mesh: Triangles;
  readonly shut: readonly boolean[];
  /** What is known of each. */
  readonly seen: Uint8Array;
  readonly #picture: Picture;
  /** Which are of a part that is shut, and all of them, the largest first. */
  readonly #closed: Uint8Array;
  readonly #large: Int32Array;
  readonly #coarser: number;
  constructor(recipe: Recipe, mesh: Triangles, shut: readonly boolean[], seen: Uint8Array = new Uint8Array(mesh.index.length / 3)) {
    this.recipe = recipe;
    this.mesh = mesh;
    this.shut = shut;
    this.seen = seen;
    const { place, index } = (this.#picture = new Picture(mesh)), areas = new Float32Array(seen.length);
    let area = 0;
    for (let t = 0; t < areas.length; t++) area += areas[t] = areaOf(place, index[t * 3] * 3, index[t * 3 + 1] * 3, index[t * 3 + 2] * 3);
    this.#closed = Uint8Array.from(seen, (_, t) => (shut[mesh.part[index[t * 3]]] ? 1 : 0));
    // Sorted as numbers, without a function: how large it is is told first, and which one it is after that.
    this.#large = Int32Array.from(Float64Array.from(areas, (one, t) => Math.round(one) * 65536 + t).sort().reverse(), (one) => one % 65536);
    this.#coarser = Math.max(1, Math.sqrt(area / LARGE));
  }
  /** Looks for all that is `ASKED` for. */
  look({ ways, step: least, small, front, sure }: Looks): this {
    const { recipe, seen } = this, picture = this.#picture, closed = this.#closed, large = sure ? this.#large : this.#large.subarray(0, LARGEST), step = least * this.#coarser, tiny = small ? step * 0.5 : -1, moves = recipe.wheels.length > 0 || recipe.moves.some(({ joint }) => joint > 0), asked = new Int32Array(seen.length);
    for (let side = 0; side < ways.length; side++) {
      let some = 0, any = false;
      const way = new THREE.Vector3(...ways[side]), right = new THREE.Vector3(way.z, 0, -way.x).normalize(), up = way.clone().cross(right), view = new THREE.Matrix4().set(right.x / step, right.y / step, right.z / step, 0, up.x / step, up.y / step, up.z / step, 0, way.x, way.y, way.z, 0, 0, 0, 0, 1);
      // As it stands, and as it goes and turns either way.
      picture.begin((moves ? posed(recipe, [0, 1, -1][side % 3], side * 0.53) : posed(recipe, 0, 0)).map((pose) => Float64Array.from(view.clone().multiply(pose).elements)));
      for (let t = 0; t < seen.length; t++) if (seen[t] === ASKED) { any = true; if (!front || !closed[t] || !picture.away(t)) asked[some++] = t; }
      if (!any) break;
      for (let n = 0; n < some; n++) picture.ask(asked[n]);
      for (const t of large) if (seen[t] !== NEVER) picture.draw(t, closed[t] === 1);
      for (let n = 0; n < some; n++) if (picture.shows(asked[n], tiny)) seen[asked[n]] = SHOWS;
    }
    return this;
  }
  /**
   * Marks with `NEVER` what lies within parts that are `shut` and move along with it, each place of it in one or another of them: from nowhere it is seen. That
   * takes little time beside looking for it from everywhere.
   */
  bury(): this {
    const { mesh: { place, joint, part, index }, shut, seen } = this;
    const columns = new Columns(place, index, joint, part, shut, seen);
    for (let t = 0; t < seen.length && columns.pains > 0; t++) if (seen[t] === ASKED) {
      const i = index[t * 3], a = i * 3, b = index[t * 3 + 1] * 3, c = index[t * 3 + 2] * 3, ux = place[b] - place[a], uy = place[b + 1] - place[a + 1], uz = place[b + 2] - place[a + 2], vx = place[c] - place[a], vy = place[c + 1] - place[a + 1], vz = place[c + 2] - place[a + 2];
      const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx, by = 0.6 / (Math.sqrt(nx * nx + ny * ny + nz * nz) || 1), wide = Math.sqrt(Math.max(ux * ux + uy * uy + uz * uz, vx * vx + vy * vy + vz * vz, (ux - vx) ** 2 + (uy - vy) ** 2 + (uz - vz) ** 2)), one = shut[part[i]];
      let last = -1, several = false, is = true;
      // A little off it, for what lies in the skin of another is seen: on its outside, and on both sides of what is open.
      for (const apart of APART) {
        const steps = Math.max(2, Math.ceil(wide / apart));
        for (let m = 0; m <= steps && is; m++) for (let n = 0; n <= steps - m && is; n++) for (let side = by; ; side = -by) {
          const s = (m + 0.013) / (steps + 0.04), r = (n + 0.017) / (steps + 0.04), found = columns.within(place[a] + ux * s + vx * r + nx * side, place[a + 1] + uy * s + vy * r + ny * side, place[a + 2] + uz * s + vz * r + nz * side, joint[i], part[i], last);
          if (last >= 0 && found !== last) several = true;
          last = found;
          is &&= found >= 0;
          if (one || side < 0 || !is) break;
        }
        if (!is || !several) break;
      }
      if (is && columns.pains > 0) seen[t] = NEVER;
    }
    return this;
  }
}
