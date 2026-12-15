// Where a block goes: the free ground nearest to a wanted point, which side of a block faces the start of
// the world, and where to stand to look at it.
//
// Everything here is worked out from numbers alone. What ground is taken is the caller's to know, and no
// answer is proof that a claim will be granted: the node that arbitrates the cell decides that.

import type { Box } from '../systems/Hosting';

/** The side of a cell of the world's grid, in metres (`mv_proto::CELL_SIZE_M`). */
export const CELL_SIZE_M = 64;
/** How far a block stays from each edge of its cell, in metres (`mv_proto::BLOCK_MARGIN_M`). */
export const BLOCK_MARGIN_M = 2;
/** The least ground between two blocks, in metres (`mv_proto::BLOCK_GAP_M`). */
export const BLOCK_GAP_M = 4;
/** The longest side of a block along x and z, in metres (`mv_proto::BLOCK_MAX_SIDE_M`). */
const MAX_SIDE_M = CELL_SIZE_M - 2 * BLOCK_MARGIN_M;
/** How far from the start of the world, which is 0,0, a block that finds its own place stays, in metres: whoever arrives has room to stand. */
export const START_CLEAR_M = 8;

/** Ground on the plane: the corner with the lowest x and z, then the width along x and the depth along z. A `Box` is one, and so are the bounds a node lists. */
export type Ground = ArrayLike<number>;

/** The number of the cell that a place along x or z is in. */
const cellOf = (place: number): number => Math.floor(place / CELL_SIZE_M);

/** Whether two boxes leave `BLOCK_GAP_M` of ground between them along x or along z (`BlockBounds::clear_of` of crates/proto). */
export function clearOf(one: Ground, other: Ground): boolean {
  return (
    one[0] + one[2] + BLOCK_GAP_M <= other[0] || other[0] + other[2] + BLOCK_GAP_M <= one[0] ||
    one[1] + one[3] + BLOCK_GAP_M <= other[1] || other[1] + other[3] + BLOCK_GAP_M <= one[1]
  );
}

/** How far a box reaches beyond a place to either side along one axis: 0 if the place is within it. */
const outside = (start: number, side: number, place: number): number => Math.max(start - place, place - (start + side), 0);

/** The middle of a box's floor, as x and z. */
export function middleOf(box: Ground): [x: number, z: number] {
  return [box[0] + box[2] / 2, box[1] + box[3] / 2];
}

/** The largest block of the cell that `box` is in: ground that shuts the whole cell, and no other, when it is `taken`. */
export function wholeCell(box: Ground): Box {
  const corner = (place: number): number => cellOf(place) * CELL_SIZE_M + BLOCK_MARGIN_M;
  return [corner(box[0]), corner(box[1]), MAX_SIDE_M, MAX_SIDE_M, 1];
}

/**
 * The corner for a block of `size` (its width along x and its depth along z, whole metres from 1 to 60)
 * whose middle is nearest to the point `near`. The corner is in whole metres and is one a node can grant:
 * the box lies in one cell, `BLOCK_MARGIN_M` from its edges, and leaves `BLOCK_GAP_M` to everything in
 * `taken`. It also stays `START_CLEAR_M` away from the start of the world.
 *
 * Of two corners that are equally near, the one with the lower z is taken, which is the one in front of
 * somebody who arrives at the start looking along -z, and then the one with the lower x. So the answer
 * depends on the ground that is taken and not on the order it is given in.
 *
 * There always is an answer, since the plane has no end and only finitely much of it is taken. It throws
 * for a size no block has and for a point that is none.
 */
export function bestCorner(size: [width: number, depth: number], near: [x: number, z: number], taken: Iterable<Ground>): [x: number, z: number] {
  const [width, depth] = size;
  const fits = (side: number): boolean => Number.isInteger(side) && side >= 1 && side <= MAX_SIDE_M;
  if (!fits(width) || !fits(depth)) throw new RangeError(`no block is ${width} x ${depth} m`);
  if (!Number.isFinite(near[0]) || !Number.isFinite(near[1])) throw new RangeError('the wanted point is not a place');

  // A block only ever stands in the way of others in its own cell: the margins of two cells are the gap.
  const byCell = new Map<string, Ground[]>();
  for (const ground of taken) {
    const cell = `${cellOf(ground[0])},${cellOf(ground[1])}`;
    const there = byCell.get(cell);
    if (there) there.push(ground);
    else byCell.set(cell, [ground]);
  }

  let best: { x: number; z: number; far: number } | undefined;
  /** Looks at every corner in one cell. A corner that is no better than the best is not looked at closely. */
  const search = (cellX: number, cellZ: number): void => {
    const there = byCell.get(`${cellX},${cellZ}`) ?? [];
    const [lowX, lowZ] = [cellX * CELL_SIZE_M + BLOCK_MARGIN_M, cellZ * CELL_SIZE_M + BLOCK_MARGIN_M];
    for (let z = lowZ; z <= lowZ + MAX_SIDE_M - depth; z++) {
      for (let x = lowX; x <= lowX + MAX_SIDE_M - width; x++) {
        const far = (x + width / 2 - near[0]) ** 2 + (z + depth / 2 - near[1]) ** 2;
        if (best && (far > best.far || (far === best.far && (z > best.z || (z === best.z && x >= best.x))))) continue;
        if (outside(x, width, 0) ** 2 + outside(z, depth, 0) ** 2 < START_CLEAR_M ** 2) continue;
        const box = [x, z, width, depth];
        if (there.every((ground) => clearOf(box, ground))) best = { x, z, far };
      }
    }
  };

  // Outward, one ring of cells after the other, until nothing in the next ring can be nearer.
  const [homeX, homeZ] = [cellOf(near[0]), cellOf(near[1])];
  for (let ring = 0; ; ring++) {
    if (best && best.far <= (Math.max(0, ring - 1) * CELL_SIZE_M) ** 2) return [best.x, best.z];
    for (let z = -ring; z <= ring; z++) {
      // The rows at the two ends of a ring are whole, and those between have their two ends in it.
      const step = Math.abs(z) === ring ? 1 : 2 * ring;
      for (let x = -ring; x <= ring; x += step) search(homeX + x, homeZ + z);
    }
  }
}

/** How many cells away a peer is told of blocks (`block_view_cells` of crates/node-core, as a node has it unless it is set up otherwise). */
const VIEW_CELLS = 2;

/** Whether somebody who stands at `at` is told of the blocks in the cell `box` is in. */
export function inView(at: [x: number, z: number], box: Ground): boolean {
  return Math.abs(cellOf(at[0]) - cellOf(box[0])) <= VIEW_CELLS && Math.abs(cellOf(at[1]) - cellOf(box[1])) <= VIEW_CELLS;
}

/** A side of a block by the axis it faces along. A block is not turned, so these are the axes of its program too, whose origin is the middle of the floor. */
export type Side = '+x' | '-x' | '+z' | '-z';

/**
 * The side of `box` that faces the start of the world: of its four sides the one the start lies farthest
 * in front of, which is the one seen most squarely from there. Where two are equal it is the one along z.
 */
export function sideFacingStart(box: Ground): Side {
  const [x, z, width, depth] = [box[0], box[1], box[2], box[3]];
  const sides: [Side, number][] = [['+z', -(z + depth)], ['-z', z], ['+x', -(x + width)], ['-x', x]];
  return sides.reduce((most, side) => (side[1] > most[1] ? side : most))[0];
}

/**
 * How far from a block somebody who is to look at it is put, in metres: the nearest and the farthest. A
 * block is an empty box until one is `visit_enter_m` (8 m, crates/client-core) from it.
 */
const LOOK_NEAREST_M = 3;
export const LOOK_FARTHEST_M = 7;

/**
 * A place to stand in front of the middle of one side of `box` and look at it: x, z, and the yaw in
 * degrees, where 0 looks along -z and a positive one is a turn to the left. It is `LOOK_FARTHEST_M` off,
 * and nearer if something of `taken` stands there. At `LOOK_NEAREST_M` nothing can.
 */
export function lookAt(box: Ground, side: Side, taken: Iterable<Ground>): [x: number, z: number, yaw: number] {
  const [x, z, width, depth] = [box[0], box[1], box[2], box[3]];
  const [middleX, middleZ] = middleOf(box);
  const others = [...taken];
  const at = (far: number): [number, number] => {
    if (side === '+z') return [middleX, z + depth + far];
    if (side === '-z') return [middleX, z - far];
    return side === '+x' ? [x + width + far, middleZ] : [x - far, middleZ];
  };
  let far = LOOK_NEAREST_M;
  while (far < LOOK_FARTHEST_M) {
    const [nextX, nextZ] = at(far + 1);
    // A metre is kept to whatever stands there, so that nobody is put in a wall.
    if (others.some((other) => outside(other[0], other[2], nextX) < 1 && outside(other[1], other[3], nextZ) < 1)) break;
    far += 1;
  }
  return [...at(far), { '+z': 0, '+x': 90, '-z': 180, '-x': -90 }[side]];
}
