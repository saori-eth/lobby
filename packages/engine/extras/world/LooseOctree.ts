// One spatial index for drawing and picking. Everything is in world coordinates.
// A cell's width is the side of its ordinary cube. Its loose box reaches a full
// width from the centre on each axis. Siblings overlap, but each item lives in
// just one of them. A child and all its contents fit in the parent's loose box.

import { Box3, Vector3, type Frustum, type Ray } from 'three';

const MIN_WIDTH = 4;
const BUCKET = 16;
const AXES = ['x', 'y', 'z'] as const;
/** The eight children counted from the one an eye is in or nearest to: none stands before one that comes earlier. */
const OUTWARD = [0, 1, 2, 4, 3, 5, 6, 7];

/** A stage handle keeps one of these per instance, independent of its slot in a draw buffer. */
export interface SpatialHandle {
  move(bounds: Box3): void;
  remove(): void;
}

interface Entry<T> {
  item: T;
  box: Box3;
  width: number;
  cell?: Cell<T>;
  /** Where it is among the entries of its cell. */
  at: number;
}

class Cell<T> {
  readonly box: Box3;
  readonly entries: Entry<T>[] = [];
  /** All eight from the start: an array with holes is slow to look into. */
  readonly children: (Cell<T> | undefined)[] = new Array<Cell<T> | undefined>(8).fill(undefined);
  parent?: Cell<T>;
  slot = 0;
  split = false;

  readonly center: Vector3;
  readonly width: number;

  constructor(center: Vector3, width: number) {
    this.center = center;
    this.width = width;
    this.box = new Box3(center.clone().subScalar(width), center.clone().addScalar(width));
  }

  /** A three-bit address, with the high side of each axis taking its bit. */
  side(box: Box3): number {
    const { min, max } = box;
    return Number(min.x + max.x >= 2 * this.center.x)
      | Number(min.y + max.y >= 2 * this.center.y) << 1
      | Number(min.z + max.z >= 2 * this.center.z) << 2;
  }

  includesCenter(box: Box3): boolean {
    return AXES.every(axis => Math.abs(box.min[axis] + box.max[axis] - 2 * this.center[axis]) <= this.width);
  }

  offset(side: number, step: number): Vector3 {
    return new Vector3(
      this.center.x + (side & 1 ? step : -step),
      this.center.y + (side & 2 ? step : -step),
      this.center.z + (side & 4 ? step : -step),
    );
  }

  add(entry: Entry<T>): void {
    entry.cell = this;
    entry.at = this.entries.push(entry) - 1;
  }

  /** The last one takes its place. */
  delete({ at }: Entry<T>): void {
    const last = this.entries.pop()!;
    if (at === this.entries.length) return;
    this.entries[at] = last;
    last.at = at;
  }

  attach(slot: number, child: Cell<T>): void {
    this.split = true;
    this.children[slot] = child;
    child.parent = this;
    child.slot = slot;
  }
}

function extent(box: Box3): number {
  const { min, max } = box;
  const width = Math.max(max.x - min.x, max.y - min.y, max.z - min.z);
  if (box.isEmpty() || !Number.isFinite(width) ||
      AXES.some(axis => Math.max(Math.abs(min[axis]), Math.abs(max[axis])) > Number.MAX_SAFE_INTEGER)) {
    throw new RangeError('Invalid world bounds');
  }
  return width;
}

/** Queries are synchronous. Collect changes to the tree until after a query returns. */
export class LooseOctree<T> {
  #root?: Cell<T>;
  #size = 0;

  get size(): number { return this.#size; }

  /** Copies the box. The caller can reuse it as soon as this returns. */
  insert(item: T, bounds: Box3): SpatialHandle {
    const entry: Entry<T> = { item, box: bounds.clone(), width: extent(bounds), at: 0 };
    this.#place(entry);
    this.#size++;
    return {
      move: next => {
        const cell = entry.cell;
        if (!cell) return;
        entry.width = extent(next);
        entry.box.copy(next);
        // Motion within the loose box is cheap. Descend again after a large shrink.
        if (cell.box.containsBox(next) && (!cell.split || entry.width > cell.width / 2)) return;
        this.#detach(cell, entry);
        this.#place(entry);
      },
      remove: () => {
        if (!entry.cell) return;
        this.#detach(entry.cell, entry);
        entry.cell = undefined;
        this.#size--;
      },
    };
  }

  #place(entry: Entry<T>): void {
    const { box, width } = entry;
    let cell = this.#root ??= new Cell<T>(box.getCenter(new Vector3()).round(), 64);
    // Grow towards the newcomer. The previous root becomes the opposite
    // child, so all existing handles stay valid even after a teleport.
    while (width > cell.width || !cell.includesCenter(box)) {
      const side = cell.side(box);
      const parent = new Cell<T>(cell.offset(side, cell.width / 2), cell.width * 2);
      parent.attach(side ^ 7, cell);
      this.#root = cell = parent;
    }
    this.#put(cell, entry);
  }

  #put(cell: Cell<T>, entry: Entry<T>): void {
    const { box, width } = entry;
    // Pack sparse areas into small leaves. Each step keeps the centre in
    // the ordinary cube and the whole item inside its loose box.
    while (cell.split && width <= cell.width / 2) {
      const side = cell.side(box);
      let child = cell.children[side];
      if (!child) {
        child = new Cell<T>(cell.offset(side, cell.width / 4), cell.width / 2);
        cell.attach(side, child);
      }
      cell = child;
    }
    cell.add(entry);
    if (!cell.split && cell.entries.length > BUCKET && cell.width > MIN_WIDTH) {
      cell.split = true;
      // From the last to the first, since the last one takes the place of what goes.
      for (let i = cell.entries.length - 1; i >= 0; i--) {
        const existing = cell.entries[i];
        // A moving item can still fit in the loose fringe of this cell.
        if (existing.width > cell.width / 2 || !cell.includesCenter(existing.box)) continue;
        cell.delete(existing);
        this.#put(cell, existing);
      }
    }
  }

  #detach(cell: Cell<T>, entry: Entry<T>): void {
    cell.delete(entry);
    while (cell.parent && !cell.entries.length && !cell.children.some(Boolean)) {
      cell.parent.children[cell.slot] = undefined;
      cell = cell.parent;
    }
    // Drop empty ancestors after the last distant item goes away.
    while (this.#root && !this.#root.entries.length) {
      const children = this.#root.children.filter(Boolean);
      if (children.length > 1) break;
      this.#root = children[0];
      if (this.#root) this.#root.parent = undefined;
    }
  }

  #query(cell: Cell<T>, overlaps: (box: Box3) => boolean, visit: (item: T) => void): void {
    if (!overlaps(cell.box)) return;
    for (const entry of cell.entries) if (overlaps(entry.box)) visit(entry.item);
    for (const child of cell.children) if (child) this.#query(child, overlaps, visit);
  }

  /** Visit every item whose own bounds pass the camera's plane tests, those near `eye` before those behind them: as well as whole cells can be told apart. */
  visible(frustum: Frustum, eye: Vector3, visit: (item: T) => void): void {
    if (!this.#root) return;
    const planes = this.#planes;
    frustum.planes.forEach(({ normal: { x, y, z }, constant }, i) => planes.set([x, y, z, constant, Math.abs(x) + Math.abs(y) + Math.abs(z)], i * 5));
    this.#visible(this.#root, eye, visit, (1 << frustum.planes.length) - 1);
  }

  /** The planes of the query that is under way: normal, constant and how far a cube of half a width of 1 reaches along the normal. */
  readonly #planes = new Float64Array(6 * 5);

  /** `cut` has a bit for each plane that may go through the cell. What is in it is wholly on the right side of the others. */
  #visible(cell: Cell<T>, eye: Vector3, visit: (item: T) => void, cut: number): void {
    const planes = this.#planes, { entries, center, children, width } = cell;
    for (let i = 0, at = 0; cut >> i; i++, at += 5) {
      if (!(cut >> i & 1)) continue;
      const distance = planes[at] * center.x + planes[at + 1] * center.y + planes[at + 2] * center.z + planes[at + 3];
      const reach = width * planes[at + 4];
      if (distance < -reach) return;
      if (distance >= reach) cut &= ~(1 << i);
    }
    for (let i = 0; i < entries.length; i++) if (!cut || this.#reaches(entries[i].box, cut)) visit(entries[i].item);
    if (!cell.split) return;
    const near = Number(eye.x >= center.x) | Number(eye.y >= center.y) << 1 | Number(eye.z >= center.z) << 2;
    for (let i = 0; i < 8; i++) {
      const child = children[near ^ OUTWARD[i]];
      if (child) this.#visible(child, eye, visit, cut);
    }
  }

  /** Whether some of a box is on the right side of each of the planes in `cut`. */
  #reaches({ min, max }: Box3, cut: number): boolean {
    const planes = this.#planes;
    for (let i = 0, at = 0; cut >> i; i++, at += 5) {
      if (!(cut >> i & 1)) continue;
      const x = planes[at], y = planes[at + 1], z = planes[at + 2];
      if (x * (x > 0 ? max.x : min.x) + y * (y > 0 ? max.y : min.y) + z * (z > 0 ? max.z : min.z) + planes[at + 3] < 0) return false;
    }
    return true;
  }

  /** Broad phase for a unit ray. Visit candidates in tree order, with the
   * inclusive interval to test against the instance's geometry. A ray that
   * starts inside a box can hit geometry before it meets the box's exit. */
  raycast(ray: Ray, near: number, far: number, visit: (item: T, enter: number, exit: number) => void): void {
    if (!this.#root || !(near >= 0 && far >= near) || !Number.isFinite(near)) return;
    const { origin, direction } = ray;
    const lengthSq = direction.lengthSq();
    if (!(lengthSq > 0) || !Number.isFinite(lengthSq) || AXES.some(axis => !Number.isFinite(origin[axis]))) return;
    let enter = near, exit = far;
    const overlaps = (box: Box3) => {
      enter = near;
      exit = far;
      for (const axis of AXES) {
        const d = direction[axis], o = origin[axis];
        const lo = box.min[axis], hi = box.max[axis];
        if (d === 0) {
          if (o < lo || o > hi) return false;
        } else {
          const a = (lo - o) / d, b = (hi - o) / d;
          enter = Math.max(enter, Math.min(a, b));
          exit = Math.min(exit, Math.max(a, b));
          if (enter > exit) return false;
        }
      }
      return true;
    };
    this.#query(this.#root, overlaps, item => visit(item, enter, exit));
  }
}
