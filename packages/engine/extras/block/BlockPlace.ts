// Where a block goes: the free ground nearest to a wanted point, which side of a block faces the start of
// the world, and where to stand to look at it.
//
// Everything here is worked out from numbers alone. What ground is taken is the caller's to know, and no
// answer is proof that a claim will be granted: the nodes that arbitrate the district decide that.
//
// The rules of a district are the open ones (`BLOCK_MARGIN_M`, `BLOCK_GAP_M`, `MAX_SIDE_M`), unless the world
// hands it to an area with rules of its own (../world/WorldList, and `World` in shared/proto/src/world.rs). Whatever
// takes `areas` goes by the rules of the area a district is in; left out, there are none, and every district
// keeps the open rules.

/**
 * The box of ground a block claims: the x and z of its corner with the lowest x and z, then its width
 * along x, its depth along z and its height, all in whole metres.
 */
export type Box = [x: number, z: number, width: number, depth: number, height: number];

/** The side of a district, the square of ground whose two nodes decide the claims in it, in metres (`mv_proto::DISTRICT_SIZE_M`). */
export const DISTRICT_SIZE_M = 256;
/** How far a block stays from each edge of its district, in metres (`mv_proto::BLOCK_MARGIN_M`): half of an avenue. */
export const BLOCK_MARGIN_M = 12;
/** The least ground between two blocks, in metres (`mv_proto::BLOCK_GAP_M`): a lane, wide enough that whoever runs out of one block does not end up in the next. */
export const BLOCK_GAP_M = 10;
/** The longest side of a block along x and z, in metres (`mv_proto::BLOCK_MAX_SIDE_M`). */
export const MAX_SIDE_M = DISTRICT_SIZE_M - 2 * BLOCK_MARGIN_M;
/**
 * How tall a block may be, in whole metres (`BLOCK_MAX_HEIGHT_M`, `BLOCK_ANY_HEIGHT_M`, `BLOCK_MAX_SLENDER`): any may be
 * `ANY_HEIGHT_M`, and one that is wide enough `MAX_SLENDER` times the longer of its sides, up to `MAX_HEIGHT_M`.
 */
export const MAX_HEIGHT_M = 500, ANY_HEIGHT_M = 64, MAX_SLENDER = 10;
/** The most metres that a block of these sides may be tall (`mv_proto::most_height`). A host reads its folder by the same rule in ../host/HostFolder, which can take nothing from here. */
export const mostHeight = (width: number, depth: number): number => Math.min(MAX_HEIGHT_M, Math.max(ANY_HEIGHT_M, MAX_SLENDER * Math.max(width, depth)));
/** The longest side of a block in the four districts around the start of the world, in metres (`mv_proto::BLOCK_MAX_SIDE_CENTRAL_M`). */
export const MAX_SIDE_CENTRAL_M = 60;
/** The side of a cell, by which a node chooses what a peer is told of, in metres (`mv_proto::CELL_SIZE_M`). It says nothing about the ground. */
export const CELL_SIZE_M = 64;
/** How far from the start of the world, which is 0,0, a block that finds its own place stays, in metres: whoever arrives has room to stand. */
export const START_CLEAR_M = 8;

/** Ground on the plane: the corner with the lowest x and z, then the width along x and the depth along z. A `Box` is one, and so are the bounds a node lists. */
export type Ground = ArrayLike<number>;

/** The rules a block keeps in a district, in whole metres (`GroundRules` of shared/proto). */
export interface GroundRules {
  /** How far a block keeps from every edge of its district. */
  margin: number;
  /** The least ground between two blocks of the same district. */
  gap: number;
  /** The longest a block may be along x or along z. */
  maxSide: number;
}

/** An area as far as the ground goes: the districts it spans, both corners in it, and its rules. An `Area` of ../world/WorldList is one. */
export interface AreaGround {
  name: string;
  districts: readonly [x0: number, z0: number, x1: number, z1: number];
  rules: GroundRules;
}

/** The rules of the districts that are in no area. */
export const OPEN_RULES: Readonly<GroundRules> = Object.freeze({ margin: BLOCK_MARGIN_M, gap: BLOCK_GAP_M, maxSide: MAX_SIDE_M });

/** The area that the district of these numbers is in, if it is in one. */
export function areaOf(districtX: number, districtZ: number, areas: readonly AreaGround[] = []): AreaGround | undefined {
  return areas.find(({ districts: [x0, z0, x1, z1] }) => districtX >= x0 && districtX <= x1 && districtZ >= z0 && districtZ <= z1);
}

/** The rules of the district of these numbers. */
export function rulesOf(districtX: number, districtZ: number, areas: readonly AreaGround[] = []): Readonly<GroundRules> {
  return areaOf(districtX, districtZ, areas)?.rules ?? OPEN_RULES;
}

/** The rules of the district that holds the place `x`, `z`. */
export function rulesAt(x: number, z: number, areas: readonly AreaGround[] = []): Readonly<GroundRules> {
  return rulesOf(districtOf(x), districtOf(z), areas);
}

/** The number of the district that a place along x or z is in. */
export function districtOf(place: number): number {
  return Math.floor(place / DISTRICT_SIZE_M);
}
/** The number of the cell that a place along x or z is in. */
const cellOf = (place: number): number => Math.floor(place / CELL_SIZE_M);

/** Whether the district of these numbers is one of the four that meet at the start of the world (`District::is_central`). */
export const isCentral = (districtX: number, districtZ: number): boolean => districtX >= -1 && districtX <= 0 && districtZ >= -1 && districtZ <= 0;

/** The longest side a block may have in the district that holds the place `x`, `z` (`World::max_side_at`). */
export function mostSideAt(x: number, z: number, areas: readonly AreaGround[] = []): number {
  return isCentral(districtOf(x), districtOf(z)) ? MAX_SIDE_CENTRAL_M : rulesAt(x, z, areas).maxSide;
}

/**
 * The lowest and the highest place along one axis that a block may cover in the district that holds `place`, if
 * the district keeps `margin` from its edges: `BLOCK_MARGIN_M` if it is left out (see `rulesAt`).
 */
export function districtSpan(place: number, margin = BLOCK_MARGIN_M): [low: number, high: number] {
  const start = districtOf(place) * DISTRICT_SIZE_M;
  return [start + margin, start + DISTRICT_SIZE_M - margin];
}

/** Whether two boxes leave `gap` metres of ground between them along x or along z: what a node asks for (`BlockBounds::clear_of` of shared/proto) if it is left out. */
export function clearOf(one: Ground, other: Ground, gap = BLOCK_GAP_M): boolean {
  return (
    one[0] + one[2] + gap <= other[0] || other[0] + other[2] + gap <= one[0] ||
    one[1] + one[3] + gap <= other[1] || other[1] + other[3] + gap <= one[1]
  );
}

/**
 * How much ground `clearIn` keeps between two boxes: the gap of the district of `one` if the corners of both are in
 * it, and else the open gap, or the two districts' margins together if they are less. A node asks nothing of two
 * blocks in two districts (`World::clear`), and two that keep their districts' margins have those margins between
 * them; ground that does not keep them, such as a block from before there were districts, is kept clear of anyway.
 */
export function laneBetween(one: Ground, other: Ground, areas: readonly AreaGround[] = []): number {
  if (areas.length === 0) return BLOCK_GAP_M;
  const [x, z, otherX, otherZ] = [districtOf(one[0]), districtOf(one[1]), districtOf(other[0]), districtOf(other[1])];
  const rules = rulesOf(x, z, areas);
  if (x === otherX && z === otherZ) return rules.gap;
  return Math.min(BLOCK_GAP_M, rules.margin + rulesOf(otherX, otherZ, areas).margin);
}

/** Whether two boxes leave the ground between them that the world asks for (`laneBetween`). */
export function clearIn(one: Ground, other: Ground, areas: readonly AreaGround[] = []): boolean {
  return clearOf(one, other, laneBetween(one, other, areas));
}

/**
 * Whether the rules of the ground allow this box by itself (`World::check` of shared/proto): whole metres, in one
 * district and its margin from its edges, and no longer a side than that district allows.
 */
export function inDistrict(box: Ground, areas: readonly AreaGround[] = []): boolean {
  const [x, z, width, depth] = [box[0], box[1], box[2], box[3]];
  if (![x, z, width, depth].every(Number.isInteger) || width < 1 || depth < 1) return false;
  const { margin } = rulesAt(x, z, areas);
  const [lowX, highX] = districtSpan(x, margin);
  const [lowZ, highZ] = districtSpan(z, margin);
  if (x < lowX || x + width > highX || z < lowZ || z + depth > highZ) return false;
  const most = mostSideAt(x, z, areas);
  return width <= most && depth <= most;
}

/** How far a box reaches beyond a place to either side along one axis: 0 if the place is within it. */
const outside = (start: number, side: number, place: number): number => Math.max(start - place, place - (start + side), 0);

/** How far a box of ground is from the start of the world, in metres. */
export const fromStart = (box: Ground): number => Math.hypot(outside(box[0], box[2], 0), outside(box[1], box[3], 0));

/** The middle of a box's floor, as x and z. */
export function middleOf(box: Ground): [x: number, z: number] {
  return [box[0] + box[2] / 2, box[1] + box[3] / 2];
}

/** The largest ground of the district that `box` is in: ground that shuts the whole district, and no other, when it is `taken`. */
export function wholeDistrict(box: Ground, areas: readonly AreaGround[] = []): Box {
  const { margin } = rulesAt(box[0], box[1], areas);
  const [x, highX] = districtSpan(box[0], margin);
  const [z] = districtSpan(box[1], margin);
  return [x, z, highX - x, highX - x, 1];
}

/**
 * The corner for a block of `size` (its width along x and its depth along z, whole metres from 1 to the longest
 * side any district of the world allows) whose middle is nearest to the point `near`. The corner is in whole
 * metres and is one a node can grant: the box lies in one district, that district's margin from its edges, is no
 * larger than that district allows, and leaves the lane to everything in `taken` (`clearIn`). It also stays
 * `START_CLEAR_M` away from the start of the world. The districts keep the rules of their `areas`.
 *
 * Of two corners that are equally near, the one with the lower z is taken, which is the one in front of
 * somebody who arrives at the start looking along -z, and then the one with the lower x. So the answer
 * depends on the ground that is taken and not on the order it is given in.
 *
 * There always is an answer, since the plane has no end and only finitely much of it is taken. It throws
 * for a size no block has and for a point that is none.
 */
export function bestCorner(
  size: [width: number, depth: number],
  near: [x: number, z: number],
  taken: Iterable<Ground>,
  areas: readonly AreaGround[] = [],
): [x: number, z: number] {
  const [width, depth] = size;
  // Somewhere a side this long is allowed, and the plane has open ground without end, so there is an answer.
  const longest = Math.max(MAX_SIDE_M, ...areas.map(({ rules }) => rules.maxSide));
  const fits = (side: number): boolean => Number.isInteger(side) && side >= 1 && side <= longest;
  if (!fits(width) || !fits(depth)) throw new RangeError(`no block is ${width} x ${depth} m`);
  if (!Number.isFinite(near[0]) || !Number.isFinite(near[1])) throw new RangeError('the wanted point is not a place');

  // The margins keep blocks in two districts apart, so mostly only a block's own district counts. Ground given
  // that breaks the rules is looked at in every district it reaches into, and that many metres around.
  const byDistrict = new Map<string, Ground[]>();
  for (const ground of taken) {
    for (let x = districtOf(ground[0] - BLOCK_GAP_M); x <= districtOf(ground[0] + ground[2] + BLOCK_GAP_M); x++) {
      for (let z = districtOf(ground[1] - BLOCK_GAP_M); z <= districtOf(ground[1] + ground[3] + BLOCK_GAP_M); z++) {
        const there = byDistrict.get(`${x},${z}`);
        if (there) there.push(ground);
        else byDistrict.set(`${x},${z}`, [ground]);
      }
    }
  }

  let best: { x: number; z: number; far: number } | undefined;
  const better = (x: number, z: number, far: number): boolean =>
    !best || far < best.far || (far === best.far && (z < best.z || (z === best.z && x < best.x)));

  /**
   * Finds the best corner in one district. The free ground in it is a union of rectangles whose edges are the
   * district's own and those of the ground in the way, so the best corner along each axis is one of those edges or
   * the whole metre on either side of the wanted one. Only near the start, where the ground kept clear is round,
   * every whole metre is looked at.
   */
  const search = (districtX: number, districtZ: number): void => {
    const { margin } = rulesOf(districtX, districtZ, areas);
    const most = isCentral(districtX, districtZ) ? MAX_SIDE_CENTRAL_M : rulesOf(districtX, districtZ, areas).maxSide;
    if (width > most || depth > most) return;
    const room = DISTRICT_SIZE_M - 2 * margin;
    const [lowX, lowZ] = [districtX * DISTRICT_SIZE_M + margin, districtZ * DISTRICT_SIZE_M + margin];
    const [highX, highZ] = [lowX + room - width, lowZ + room - depth];
    // What is taken there, each with the lane a block of this district keeps to it.
    const there = (byDistrict.get(`${districtX},${districtZ}`) ?? []).map((ground) => ({ ground, lane: laneBetween([lowX, lowZ], ground, areas) }));
    const places = (low: number, high: number, wanted: number, side: number, along: 0 | 1): number[] => {
      const all = [low, high, Math.floor(wanted), Math.ceil(wanted)];
      for (const { ground, lane } of there) all.push(ground[along] - side - lane, ground[along] + ground[along + 2] + lane);
      if (isCentral(districtX, districtZ)) for (let at = -START_CLEAR_M - side; at <= START_CLEAR_M; at++) all.push(at);
      return [...new Set(all.map((at) => Math.min(high, Math.max(low, at))))];
    };
    const xs = places(lowX, highX, near[0] - width / 2, width, 0);
    const zs = places(lowZ, highZ, near[1] - depth / 2, depth, 1);
    const corners: { x: number; z: number; far: number }[] = [];
    for (const z of zs) {
      for (const x of xs) {
        const far = (x + width / 2 - near[0]) ** 2 + (z + depth / 2 - near[1]) ** 2;
        if (better(x, z, far)) corners.push({ x, z, far });
      }
    }
    corners.sort((one, other) => one.far - other.far || one.z - other.z || one.x - other.x);
    for (const corner of corners) {
      if (!better(corner.x, corner.z, corner.far)) return;
      const box = [corner.x, corner.z, width, depth];
      if (outside(corner.x, width, 0) ** 2 + outside(corner.z, depth, 0) ** 2 < START_CLEAR_M ** 2) continue;
      if (there.every(({ ground, lane }) => clearOf(box, ground, lane))) return void (best = corner);
    }
  };

  // Outward, one ring of districts after the other, until nothing in the next ring can be nearer.
  const [homeX, homeZ] = [districtOf(near[0]), districtOf(near[1])];
  for (let ring = 0; ; ring++) {
    if (best && best.far <= (Math.max(0, ring - 1) * DISTRICT_SIZE_M) ** 2) return [best.x, best.z];
    for (let z = -ring; z <= ring; z++) {
      // The rows at the two ends of a ring are whole, and those between have their two ends in it.
      const step = Math.abs(z) === ring ? 1 : 2 * ring;
      for (let x = -ring; x <= ring; x += step) search(homeX + x, homeZ + z);
    }
  }
}

/** How many cells away a peer is told of blocks (`block_view_cells` of apps/node/core, as a node has it unless it is set up otherwise). */
const VIEW_CELLS = 2;

/** Whether somebody who stands at `at` is told of a block on this ground: whether any cell it reaches into is near enough. */
export function inView(at: [x: number, z: number], box: Ground): boolean {
  const off = (place: number, start: number, side: number): number => {
    const [here, first, last] = [cellOf(place), cellOf(start), cellOf(start + Math.max(side, 1) - 1)];
    return Math.max(first - here, here - last, 0);
  };
  return off(at[0], box[0], box[2]) <= VIEW_CELLS && off(at[1], box[1], box[3]) <= VIEW_CELLS;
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
 * Viewing distance in metres. The street drawing lets somebody see the block from here without visiting it.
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
