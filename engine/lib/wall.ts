// A step over the ground that some boxes do not let in: the arithmetic of a block's wall while it is
// closed (../systems/Interiors, which decides whose is).
//
// A step is swept along its whole way, so one of any length stops at a box and does not jump over it. What
// is left of it then goes on along the wall, as far as another wall allows.

/** A box's footprint on the ground: its lowest corner and its sides, in metres. */
export interface Footprint {
  min: { x: number; z: number };
  size: { x: number; z: number };
}

/** How near the middle of a person comes to a wall that stops them, in metres: their body and their eye stay out of the box. */
export const BODY = 0.3;

/** Distances smaller than this are none, in metres: what is left over when one place is worked out in two ways. */
const NOTHING = 1e-6;

/** Where a step ended, and the box that stopped it along each axis, if one did. */
export interface Step<Box> {
  x: number;
  z: number;
  stopped: { x?: Box; z?: Box };
}

const AXES = ['x', 'z'] as const;

/** How far `at` is outside the box, in metres along the axis on which it is farthest out: 0 on the wall, less than 0 inside. */
export function outside(at: { x: number; z: number }, { min, size }: Footprint): number {
  return Math.max(...AXES.map((axis) => Math.max(min[axis] - at[axis], at[axis] - min[axis] - size[axis])));
}

/**
 * The step from `from` by `by`, both in metres, with `closed` in its way.
 *
 * - Whoever starts outside a box stays out of it, `BODY` from its walls. They keep what the step has
 *   along the wall, also past a corner and where two boxes meet.
 * - Whoever starts nearer than `BODY` is not pushed away, and comes no nearer.
 * - A box somebody starts inside does not hold them: they go about in it, and out of it.
 */
export function step<Box extends Footprint>(from: { x: number; z: number }, by: { x: number; z: number }, closed: readonly Box[]): Step<Box> {
  const at = { x: from.x, z: from.z };
  const left = { x: by.x, z: by.z };
  const stopped: Step<Box>['stopped'] = {};
  const walls = closed.map((box) => ({ box, gap: Math.min(BODY, outside(from, box)) })).filter(({ gap }) => gap >= 0);
  // A wall ends the step along its own axis, so there are at most two stops.
  for (;;) {
    let first: { part: number; axis: 'x' | 'z'; box: Box } | undefined;
    for (const { box, gap } of walls) {
      const hit = meet(at, left, box, gap);
      if (hit && (!first || hit.part < first.part)) first = { ...hit, box };
    }
    if (!first) return { x: at.x + left.x, z: at.z + left.z, stopped };
    for (const axis of AXES) {
      const gone = left[axis] * first.part;
      at[axis] += gone;
      left[axis] -= gone;
    }
    left[first.axis] = 0;
    stopped[first.axis] = first.box;
  }
}

/**
 * Where the way from `at` by `by` first meets the box with `gap` metres around it, as the part of the
 * way that is gone by then, and the axis its wall stands across. Undefined if it does not go in. `at` is
 * not inside that larger box.
 */
function meet(at: { x: number; z: number }, by: { x: number; z: number }, { min, size }: Footprint, gap: number): { part: number; axis: 'x' | 'z' } | undefined {
  let enter = -Infinity;
  let leave = Infinity;
  let axis: 'x' | 'z' = 'x';
  for (const one of AXES) {
    // From `at` to the wall on either side, and no distance at all if it is as good as there.
    const low = settle(min[one] - gap - at[one]);
    const high = settle(min[one] + size[one] + gap - at[one]);
    if (by[one] === 0) {
      if (low >= 0 || high <= 0) return undefined;
      continue;
    }
    const [near, far] = by[one] > 0 ? [low, high] : [high, low];
    if (near / by[one] > enter) [enter, axis] = [near / by[one], one];
    leave = Math.min(leave, far / by[one]);
  }
  return enter >= 0 && enter < 1 && enter < leave ? { part: enter, axis } : undefined;
}

/** A distance, or none where it is as good as none. */
const settle = (distance: number): number => (Math.abs(distance) < NOTHING ? 0 : distance);
