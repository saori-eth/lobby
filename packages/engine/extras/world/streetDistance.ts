// How far off there is what on the street. The ground goes on to the mountains, buildings are seen as far as there are any (../../systems/ClientBuildings), and people as far as is chosen in the tablet.
// How far off blocks have all of their detail is chosen there too; what makes up the skyline stays. There is no fog. Only what is small ends sooner: the streaks of the lights, the blocks' boxes, and what stands in for a building that has not come yet. The insides of blocks keep their own.
// How that looks is in ./distance.

import { NEAR } from '../block/buildingParts';

/** Where what is small ends, in metres, which each graphics quality has its own of. `WatchSkyline` asks for a cell of 64 m at least and 32 at most, which this stays within. */
export const STREET_DISTANCE = { low: 200, normal: 350 } as const;

/**
 * How far off people are seen with what they ride, in metres across the ground: the least and the most that a person may choose (../../ui/Tablet), and what it is before they do. The most is as far as a
 * node tells of anybody (`Crowd::RADIUS_M` in shared/proto).
 */
export const PEOPLE_DISTANCE = { min: 50, max: 1000, normal: 1000 } as const;

/** From which share of that on they fade out. */
export const PEOPLE_FADE = 0.9;

/** `metres` within what a person may choose, or what it is before they do if that is no distance. */
export function peopleDistance(metres: number | null): number {
  return metres && Number.isFinite(metres) ? Math.max(PEOPLE_DISTANCE.min, Math.min(PEOPLE_DISTANCE.max, Math.round(metres))) : PEOPLE_DISTANCE.normal;
}

/**
 * How far off blocks have all of their detail, in metres: the least and the most that a person may choose, and what it is before they do. Most of it is too small to be seen long before that
 * (`farOf` in ../block/buildingParts).
 */
export const BLOCK_DISTANCE = { min: 50, max: 1000, normal: NEAR } as const;

/** `metres` within what a person may choose, or what it is before they do if that is no distance. */
export function blockDistance(metres: number | null): number {
  return metres && Number.isFinite(metres) ? Math.max(BLOCK_DISTANCE.min, Math.min(BLOCK_DISTANCE.max, Math.round(metres))) : BLOCK_DISTANCE.normal;
}

/** How much of a person is gone `distance` metres off across the ground, 0 to 1, where people are seen as far as `end` (`leaving` in ./distance). */
export function gone(distance: number, end: number): number {
  const t = Math.max(0, Math.min(1, (distance / end - PEOPLE_FADE) / (1 - PEOPLE_FADE)));
  return t * t * (3 - 2 * t);
}

/** From where to where what is small fades out, as shares of the street's distance. */
export const SMALL_FADES = 0.78;
export const SMALL_ENDS = 0.9;

/** The street's distance at a graphics quality, also as ../../ui/Tablet saved it. */
export function streetDistance(quality: string | null): number { return quality === 'low' ? STREET_DISTANCE.low : STREET_DISTANCE.normal; }
