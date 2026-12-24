// The paths between the blocks of a district.
//
// They run along the joints of the slabs, from crossing to crossing, so that a path is a few joints of the grid with light in them (./ground). They are
// found from nothing but where the blocks of the district stand and how the bare land lies, so whoever knows the same blocks has the same paths, and
// nobody has to be told of them.
//
// One path after the other is laid from what there is to the block that is reached for the least, the avenues being there from the start. A metre costs more
// the steeper it is, so a path goes around a steep place if that is not too far, and a turn costs something as well, or it would go in steps across the open.
// To leave from an avenue costs as much as `LEAVES` metres, so that blocks near each other are joined with each other, and not each with the avenue alone.
// On a mountain there is no avenue. There the paths only join the blocks with each other, and one that is alone has none.
// One that is joined passes the way on from any of its sides.

import { DISTRICT_SIZE } from './grid';

/** How far it is from one joint to the next, in metres, how many crossings of them a district has along each side, and how far the first is from its edge. */
export const STEP = 4, ACROSS = DISTRICT_SIZE / STEP, FIRST = 2;

/** What a turn costs and what it costs to leave from an avenue, both in metres of level way. */
const TURN = 7, LEAVES = 60;
/** How steep a way has to be to cost twice as much, as the rise over the length. */
const STEEP = 0.16;
/** How near a path comes to the wall of a block that it goes past, in metres, and to one that it leads to at least. */
const PAST = 1.5, TO = STEP;
/** How many times as much a metre costs on the pavement of an avenue, and close to a block: a path crosses the one, and does not run along the wall of the other. */
const PAVED = 5, CLOSE = 1.6;
/** How far from the middle of a wall a path may end for a metre of way, as a share of that. */
const ASIDE = 0.35;
/** By how much a path may be cut into the land or lie on a bank, in metres, and how often its ups and downs are evened out. */
export const CUT = 1.6;
const EVENED = 40;

/** A block, as far as the paths go. */
export interface Stands { min: { x: number; z: number }; size: { x: number; z: number } }

/** The paths of a district, by its crossings: row after row along x, `ACROSS` in each. */
export interface Paths {
  /** Whether there is light in the joint from a crossing to the next one along x, and in that to the next along z: 1 if it leads on that way from the avenue, 2 if the other way, and 0 without. */
  alongX: Uint8Array;
  alongZ: Uint8Array;
  /** How many joints it is from a crossing to the avenue, or to where the paths set out from, if a path goes over it. */
  far: Uint16Array;
  /** How high the path is at a crossing, in metres, and `NaN` where none goes. */
  high: Float32Array;
}

/** Where the crossing with this number is, along x or z, in the district that begins at `from`. */
export const crossingAt = (from: number, n: number): number => from + FIRST + n * STEP;

/** How far a place is outside a block, in metres along x or along z, whichever is more, and less than 0 inside. */
const outside = (x: number, z: number, { min, size }: Stands) => Math.max(min.x - x, x - min.x - size.x, min.z - z, z - min.z - size.z);

/** What is reached for the least, first. Of two that cost as much it is the one with the lower number, so that it is the same everywhere. */
class Queue {
  #costs = new Float64Array(4096);
  #whats = new Int32Array(4096);
  size = 0;

  put(what: number, cost: number): void {
    if (this.size === this.#costs.length) {
      const [costs, whats] = [this.#costs, this.#whats];
      (this.#costs = new Float64Array(this.size * 2)).set(costs);
      (this.#whats = new Int32Array(this.size * 2)).set(whats);
    }
    const costs = this.#costs, whats = this.#whats;
    let at = this.size++;
    while (at) {
      const up = (at - 1) >> 1;
      if (costs[up] < cost || (costs[up] === cost && whats[up] <= what)) break;
      costs[at] = costs[up];
      whats[at] = whats[up];
      at = up;
    }
    costs[at] = cost;
    whats[at] = what;
  }

  /** The number of the first, and `cost` is then what it cost. */
  take(): number {
    const costs = this.#costs, whats = this.#whats, first = whats[0], end = --this.size, cost = costs[end], what = whats[end];
    this.cost = costs[0];
    let at = 0;
    for (let next; (next = 2 * at + 1) < end; at = next) {
      const other = next + 1;
      if (other < end && (costs[other] < costs[next] || (costs[other] === costs[next] && whats[other] < whats[next]))) next = other;
      if (cost < costs[next] || (cost === costs[next] && what <= whats[next])) break;
      costs[at] = costs[next];
      whats[at] = whats[next];
    }
    costs[at] = cost;
    whats[at] = what;
    return first;
  }
  cost = 0;
}

/**
 * The paths of the district that begins at `x0`, `z0`, or nothing if none of its blocks needs one. `curb` is how far the curbs of its avenues are from its edge, `margin` how far the blocks
 * keep from it, both in metres, and `land` how high the bare land is at a place. `avenues` says which of them there are: on the sides where x is least and most, and z.
 */
export function pathsOf(x0: number, z0: number, blocks: readonly Stands[], curb: number, margin: number, land: (x: number, z: number) => number, avenues: readonly [boolean, boolean, boolean, boolean] = [true, true, true, true]): Paths | undefined {
  if (!blocks.length) return undefined;
  // In whatever order they became known.
  const all = [...blocks].sort((a, b) => a.min.x - b.min.x || a.min.z - b.min.z || a.size.x - b.size.x || a.size.z - b.size.z);
  const many = ACROSS * ACROSS, high = new Float32Array(many), price = new Float32Array(many).fill(1);
  /** The block that a crossing is right at, by its number and one more. */
  const door = new Uint16Array(many), aside = new Float32Array(many), doors: number[][] = all.map(() => []);
  const edge = Math.max(0, Math.ceil((curb - FIRST) / STEP));
  for (let k = 0; k < ACROSS; k++) for (let i = 0; i < ACROSS; i++) {
    const at = k * ACROSS + i, x = crossingAt(x0, i), z = crossingAt(z0, k), from = Math.min(i, k, ACROSS - 1 - i, ACROSS - 1 - k);
    high[at] = land(x, z);
    if (from < edge) price[at] = Infinity;
    else if (FIRST + from * STEP < margin + 1) price[at] = PAVED;
  }
  all.forEach((block, n) => {
    const { min, size } = block, of = (from: number, to: number) => [Math.max(0, Math.floor((from - FIRST) / STEP) - 1), Math.min(ACROSS - 1, Math.ceil((to - FIRST) / STEP) + 1)];
    const [i0, i1] = of(min.x - x0, min.x + size.x - x0), [k0, k1] = of(min.z - z0, min.z + size.z - z0);
    for (let k = k0; k <= k1; k++) for (let i = i0; i <= i1; i++) {
      const at = k * ACROSS + i, x = crossingAt(x0, i), z = crossingAt(z0, k), off = outside(x, z, block);
      if (off < PAST) price[at] = Infinity;
      else if (off < PAST + STEP) price[at] = Math.max(price[at], CLOSE);
      if (off < -0.01 || off >= TO) continue;
      // Beside a corner a path would lead past it.
      const [byX, byZ] = [Math.abs(x - min.x - size.x / 2) - size.x / 2, Math.abs(z - min.z - size.z / 2) - size.z / 2];
      if (byX > -1 && byZ > -1) continue;
      door[at] = n + 1;
      doors[n].push(at);
      aside[at] = ASIDE * (byX > byZ ? Math.abs(z - min.z - size.z / 2) : Math.abs(x - min.x - size.x / 2));
    }
  });

  // Each crossing twice, for who comes to it along x and along z, and after those the blocks.
  const cost = new Float64Array(many * 2).fill(Infinity), came = new Int32Array(many * 2).fill(-1), done = new Uint8Array(all.length), at = new Int32Array(all.length).fill(-1);
  const best = new Float64Array(all.length).fill(Infinity), queue = new Queue(), laid = new Uint8Array(many);
  const reach = (state: number, by: number, from: number) => {
    if (by >= cost[state]) return;
    cost[state] = by;
    came[state] = from;
    queue.put(state, by);
  };
  const paths: Paths = { alongX: new Uint8Array(many), alongZ: new Uint8Array(many), far: new Uint16Array(many), high: new Float32Array(many).fill(NaN) };
  for (let n = edge; n < ACROSS - edge; n++) [edge, ACROSS - 1 - edge].forEach((line, side) => {
    if (avenues[side]) reach((n * ACROSS + line) * 2, LEAVES, -1);
    if (avenues[2 + side]) reach((line * ACROSS + n) * 2 + 1, LEAVES, -1);
  });
  // Without any they set out from the first of the blocks.
  if (!avenues.includes(true)) queue.put(many * 2, 0);
  let left = all.length, some = false;
  while (left && queue.size) {
    const what = queue.take(), by = queue.cost;
    if (what >= many * 2) {
      const block = what - many * 2;
      if (done[block]) continue;
      done[block] = 1;
      left--;
      // The way back to what there is, and from there on again as if it had always been there.
      const way: number[] = [];
      for (let state = at[block]; state >= 0; state = came[state]) if (way.at(-1) !== state >> 1) way.push(state >> 1);
      for (let n = way.length - 1; n > 0; n--) {
        const [from, to] = [way[n], way[n - 1]], [low, forth] = [Math.min(from, to), from < to ? 1 : 2];
        if (!paths.alongX[low] && !paths.alongZ[low] || !laid[to]) paths.far[to] = paths.far[from] + 1;
        if (Math.abs(from - to) === 1) paths.alongX[low] ||= forth;
        else paths.alongZ[low] ||= forth;
        some = true;
      }
      const end = way[0];
      for (const crossing of way) laid[crossing] = 1;
      for (const crossing of doors[block]) if (!laid[crossing]) {
        laid[crossing] = 1;
        paths.far[crossing] = paths.far[end] ?? 0;
        way.push(crossing);
      }
      for (const crossing of way) for (let state = crossing * 2; state <= crossing * 2 + 1; state++) if (cost[state] > 0) {
        cost[state] = 0;
        came[state] = -1;
        queue.put(state, 0);
      }
      continue;
    }
    if (by > cost[what]) continue;
    const crossing = what >> 1, way = what & 1, block = door[crossing] - 1;
    if (block >= 0 && !done[block] && by + aside[crossing] < best[block]) {
      best[block] = by + aside[crossing];
      at[block] = what;
      queue.put(many * 2 + block, best[block]);
    }
    // From one that is right at a wall nobody goes on, but for who sets out there.
    if (price[crossing] === Infinity && came[what] >= 0) continue;
    const i = crossing % ACROSS, k = (crossing - i) / ACROSS;
    for (let side = 0; side < 4; side++) {
      if (side === 0 ? i === 0 : side === 1 ? i === ACROSS - 1 : side === 2 ? k === 0 : k === ACROSS - 1) continue;
      const next = crossing + (side < 2 ? 1 : ACROSS) * (side & 1 ? 1 : -1), turned = side >> 1, shut = price[next] === Infinity;
      // One that is right at a wall is where a path ends, if it leads to that wall.
      if (shut && !door[next]) continue;
      const rises = (high[next] - high[crossing]) / STEP / STEEP;
      reach(next * 2 + turned, by + STEP * (shut ? CLOSE : price[next]) * (1 + rises * rises) + (turned === way ? 0 : TURN), what);
    }
  }
  if (!some) return undefined;

  // A path goes evenly up and down: it is cut into the land where that rises, and lies on a bank where it falls.
  const { alongX, alongZ } = paths, over: number[] = [];
  for (let n = 0; n < many; n++) if (laid[n] && (alongX[n] || alongZ[n] || (n % ACROSS && alongX[n - 1]) || (n >= ACROSS && alongZ[n - ACROSS]))) {
    over.push(n);
    paths.high[n] = high[n];
  }
  for (let round = 0; round < EVENED; round++) for (const n of over) {
    let sum = paths.high[n], count = 1;
    for (const [on, next] of [[alongX[n], n + 1], [alongZ[n], n + ACROSS], [n % ACROSS && alongX[n - 1], n - 1], [n >= ACROSS && alongZ[n - ACROSS], n - ACROSS]] as const) if (on) {
      sum += paths.high[next];
      count++;
    }
    // Where one begins or ends it stays as high as the land is.
    if (count > 2) paths.high[n] = Math.min(high[n] + CUT, Math.max(high[n] - CUT, sum / count));
  }
  return paths;
}
