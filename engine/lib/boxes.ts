// What is in the way among boxes: the arithmetic of ../systems/Physics, which decides for whom a box is
// solid. Everything here is in metres, a box lies along the axes of the world, and a direction is of length 1.

import * as THREE from 'three';

/** Three numbers along the axes of the world. */
export interface Point {
  x: number;
  y: number;
  z: number;
}

/** A box: its lowest corner and its sides. One whose corner has no height stands on the ground, as a block does. */
export interface Box {
  min: { x: number; y?: number; z: number };
  size: Point;
}

/** Something upright that is moved about, as wide along x as along z: how far its sides are from its middle, and how tall it is. Its place is the middle of its foot. */
export interface Geometry {
  radius: number;
  height: number;
}

/** The first thing a movement meets: how far it is until then, and which way the side it meets faces. */
export interface Hit {
  distance: number;
  normal: THREE.Vector3;
}

const AXES = ['x', 'y', 'z'] as const;

/** Distances smaller than this are none: what is left over when one place is worked out in two ways. */
const NOTHING = 1e-6;

/** A distance, or none where it is as good as none. */
const settle = (distance: number): number => (Math.abs(distance) < NOTHING ? 0 : distance);

/** How far `at` is beside the box, along x or along z, whichever is more: 0 on a wall, less than 0 over the box's footprint. */
const aside = (at: Point, { min, size }: Box): number => Math.max(min.x - at.x, at.x - min.x - size.x, min.z - at.z, at.z - min.z - size.z);

/** How far something `height` tall that stands at `at` is above the box or below it: 0 on its top, less than 0 level with any of it. */
const apart = (at: Point, height: number, { min: { y = 0 }, size }: Box): number => settle(Math.max(at.y - y - size.y, y - at.y - height));

/** How far something `height` tall, of no width, that stands at `at` is outside the box, along the axis on which it is farthest out: less than 0 inside. */
export const outside = (at: Point, height: number, box: Box): number => Math.max(aside(at, box), apart(at, height, box));

/** Whether something that stands at `at` is in the box with any part of it. To touch it is not to be in it. */
export const overlaps = ({ radius, height }: Geometry, at: Point, box: Box): boolean => settle(aside(at, box) - radius) < 0 && apart(at, height, box) < 0;

/**
 * Where something that goes from `from` along `direction` meets the box, if it does within `distance`.
 *
 * - The whole way is swept, so a long one ends at a thin box and does not jump over it.
 * - Whoever starts nearer to a wall than their `radius` is not in its way there already: they come no nearer.
 * - A box whose inside they start in, by the middle of their body, is not in their way at all.
 */
export function sweep({ radius, height }: Geometry, from: Point, direction: Point, distance: number, box: Box): Hit | undefined {
  const gap = apart(from, height, box) < 0 ? Math.min(radius, aside(from, box)) : radius;
  if (gap < 0) return undefined;
  const way = cross(from, direction, box, gap, height);
  if (!way || way.enter < 0 || way.enter >= distance) return undefined;
  const normal = new THREE.Vector3();
  normal[way.axis] = -Math.sign(direction[way.axis]);
  return { distance: way.enter, normal };
}

/** How far a ray goes from `from` along `direction` until it meets a side of the box, from without or from within, if it does within `distance`. */
export function ray(from: Point, direction: Point, distance: number, box: Box): number | undefined {
  const way = cross(from, direction, box, 0, 0);
  if (!way) return undefined;
  const met = way.enter < 0 ? way.leave : way.enter;
  return met < distance ? met : undefined;
}

/**
 * How far it is from `from` along `direction` into the box and out of it again, less than 0 for what lies
 * behind, and the axis the side that is gone in by stands across. The box is taken to be larger by `gap` on
 * its four sides and by `height` below. Undefined if the way does not lead through it, or only touches it.
 */
function cross(from: Point, direction: Point, { min, size }: Box, gap: number, height: number): { enter: number; leave: number; axis: 'x' | 'y' | 'z' } | undefined {
  let enter = -Infinity;
  let leave = Infinity;
  let axis: 'x' | 'y' | 'z' = 'x';
  for (const one of AXES) {
    const corner = min[one] ?? 0;
    const [below, above] = one === 'y' ? [height, 0] : [gap, gap];
    const low = settle(corner - below - from[one]);
    const high = settle(corner + size[one] + above - from[one]);
    if (direction[one] === 0) {
      if (low >= 0 || high <= 0) return undefined;
      continue;
    }
    const [near, far] = direction[one] > 0 ? [low, high] : [high, low];
    if (near / direction[one] > enter) [enter, axis] = [near / direction[one], one];
    leave = Math.min(leave, far / direction[one]);
  }
  return enter < leave && leave > 0 ? { enter, leave, axis } : undefined;
}
