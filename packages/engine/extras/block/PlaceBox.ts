// The box somebody draws on the ground for a block of their own: from where they point to a box that a
// node can grant.
//
// Whatever is asked for, the answer is ground that is free and lawful as far as `taken` tells: in one
// district, with its margin, a lane to other blocks and the start of the world kept clear (./BlockPlace has
// the rules, which are those of the area a district is in where the world has `areas`). So there is no box to be shown in red and none to be refused for its place, but for ground
// that somebody else takes in the same moment.
//
// Everything here is worked out from numbers alone.

import { MAX_SIDE_M, START_CLEAR_M, bestCorner, clearIn, districtSpan, fromStart, inDistrict, laneBetween, mostSideAt, rulesAt } from './BlockPlace';
import type { AreaGround, Ground, Side } from './BlockPlace';
import { mostHeight } from '../host/HostFolder';

/** The shortest side and the least height of a box somebody draws, in metres. Less is no room to be in, and the starter needs as much. */
export const LEAST_SIDE_M = 6;
export const LEAST_HEIGHT_M = 4;
/**
 * The longest side a block has, in metres, on open ground. Around the start of the world a
 * side is shorter (`MAX_SIDE_CENTRAL_M`), and an area may allow another (`mostSideAt`).
 */
export const MOST_SIDE_M = MAX_SIDE_M;

/** How far off somebody may point, in metres. A node tells of the blocks two cells of 64 m around, so what is taken is known that far. */
export const REACH_M = 90;

/** A point on the ground. */
export type Point = readonly [x: number, z: number];
/** A box on the ground: its corner with the lowest x and z, its width along x and its depth along z. */
export type Floor = [x: number, z: number, width: number, depth: number];

const held = (value: number, low: number, high: number): number => Math.min(high, Math.max(low, value));

/** A side as a whole number of metres that a drawn box may have, and a height that one of these sides may. */
export const sideOf = (metres: number): number => held(Math.round(metres), LEAST_SIDE_M, MOST_SIDE_M);
export const heightOf = (metres: number, width: number, depth: number): number => held(Math.round(metres), LEAST_HEIGHT_M, mostHeight(width, depth));

/** The height a box gets that nobody gave one: half its shorter side, from that of a room to that of a hall. */
export const usualHeight = (width: number, depth: number): number => held(Math.round(Math.min(width, depth) / 2), 5, 20);

/**
 * Where a look meets the ground: from `eye`, along `ahead`, which is one metre long. A look at the sky or
 * past `reach` is taken for one at the ground that far off, in the same direction.
 */
export function groundAt(eye: { x: number; y: number; z: number }, ahead: { x: number; y: number; z: number }, reach = REACH_M): Point {
  const flat = Math.hypot(ahead.x, ahead.z);
  if (flat < 1e-6) return [eye.x, eye.z];
  const far = ahead.y < 0 ? Math.min(reach, (Math.max(eye.y, 0) / -ahead.y) * flat) : reach;
  return [eye.x + (ahead.x / flat) * far, eye.z + (ahead.z / flat) * far];
}

/** Whether a node can grant this box, and it leaves a lane to every other block, as far as `taken` tells. */
export function lawful(box: Floor, taken: Iterable<Ground>, areas: readonly AreaGround[] = []): boolean {
  if (!inDistrict(box, areas) || fromStart(box) < START_CLEAR_M) return false;
  for (const ground of taken) if (!clearIn(box, ground, areas)) return false;
  return true;
}

/** A box of this size with its middle as near to `at` as the ground allows. */
export function boxAt(at: Point, [width, depth]: readonly [number, number], taken: readonly Ground[], areas: readonly AreaGround[] = []): Floor {
  const [x, z] = bestCorner([width, depth], [at[0], at[1]], taken, areas);
  return [x, z, width, depth];
}

/**
 * The box drawn from the point `from` to the point `to`. It has a corner at `from` and reaches towards `to`
 * as far as the district of `from`, the longest side there and the blocks in the way let it, and is at least `LEAST_SIDE_M` a side. Where
 * nothing lawful reaches that far it is the free ground nearest to what was drawn, of the same size.
 */
export function drawnBox(from: Point, to: Point, taken: readonly Ground[], areas: readonly AreaGround[] = []): Floor {
  // Each axis by itself first: from the corner, held to the district, to as far as was drawn.
  const most = mostSideAt(from[0], from[1], areas);
  const { margin } = rulesAt(from[0], from[1], areas);
  const span = (start: number, end: number): [low: number, high: number] => {
    const [low, high] = districtSpan(start, margin);
    const corner = held(Math.round(start), low, high);
    const other = held(held(Math.round(end), low, high), corner - most, corner + most);
    if (Math.abs(other - corner) >= LEAST_SIDE_M) return [Math.min(corner, other), Math.max(corner, other)];
    // Too short: it grows the way it was drawn, or the other way where the district ends.
    const up = other >= corner ? corner + LEAST_SIDE_M <= high : corner - LEAST_SIDE_M < low;
    return up ? [corner, corner + LEAST_SIDE_M] : [corner - LEAST_SIDE_M, corner];
  };
  let [x0, x1] = span(from[0], to[0]);
  let [z0, z1] = span(from[1], to[1]);
  const asked = [x1 - x0, z1 - z0] as const;

  // Then everything in the way cuts it off on one side, whichever leaves the most of it with its corner.
  const corner: Point = [held(Math.round(from[0]), x0, x1), held(Math.round(from[1]), z0, z1)];
  const ways = [...taken].map((ground) => {
    const lane = laneBetween([x0, z0], ground, areas);
    return [ground[0] - lane, ground[1] - lane, ground[0] + ground[2] + lane, ground[1] + ground[3] + lane];
  });
  ways.push([-START_CLEAR_M, -START_CLEAR_M, START_CLEAR_M, START_CLEAR_M]);
  for (const [wx0, wz0, wx1, wz1] of ways) {
    if (x1 <= wx0 || x0 >= wx1 || z1 <= wz0 || z0 >= wz1) continue;
    const cuts: [number, number, number, number][] = [];
    if (corner[0] <= wx0) cuts.push([x0, wx0, z0, z1]);
    if (corner[0] >= wx1) cuts.push([wx1, x1, z0, z1]);
    if (corner[1] <= wz0) cuts.push([x0, x1, z0, wz0]);
    if (corner[1] >= wz1) cuts.push([x0, x1, wz1, z1]);
    const area = ([a, b, c, d]: number[]): number => (b - a) * (d - c);
    const best = cuts.sort((one, other) => area(other) - area(one))[0];
    if (!best) break;
    [x0, x1, z0, z1] = best;
  }
  const box: Floor = [x0, z0, x1 - x0, z1 - z0];
  if (box[2] >= LEAST_SIDE_M && box[3] >= LEAST_SIDE_M && lawful(box, taken, areas)) return box;
  return boxAt([x0 + asked[0] / 2, z0 + asked[1] / 2], asked, taken, areas);
}

/** The side of a box that somebody at `at` stands in front of. Of two that are equal it is the one along z. */
export function sideTowards(box: Ground, at: Point): Side {
  const [x, z, width, depth] = [box[0], box[1], box[2], box[3]];
  const sides: [Side, number][] = [['+z', at[1] - (z + depth)], ['-z', z - at[1]], ['+x', at[0] - (x + width)], ['-x', x - at[0]]];
  return sides.reduce((most, side) => (side[1] > most[1] ? side : most))[0];
}
