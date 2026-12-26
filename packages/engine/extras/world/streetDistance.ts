// How far off there is what on the street. The ground goes on to the mountains, buildings are seen as far as there are any (../../systems/ClientBuildings), and people as far as a node tells of them. There is
// no fog. Only what is small ends sooner: the streaks of the lights, the blocks' boxes, and what stands in for a building that has not come yet. The insides of blocks keep their own.
// How that looks is in ./distance.

/** Where what is small ends, in metres, which each graphics quality has its own of. `WatchSkyline` asks for a cell of 64 m at least and 32 at most, which this stays within. */
export const STREET_DISTANCE = { low: 200, normal: 350 } as const;

/** How far off people are seen, in metres across the ground: as far as a node tells of them (`Crowd::RADIUS_M` in shared/proto). They fade out just before, where one is hardly a pixel wide. */
export const PEOPLE_FADE = 900;
export const PEOPLE_END = 1000;

/** From where to where what is small fades out, as shares of the street's distance. */
export const SMALL_FADES = 0.78;
export const SMALL_ENDS = 0.9;

/** The street's distance at a graphics quality, also as ../../ui/Tablet saved it. */
export function streetDistance(quality: string | null): number { return quality === 'low' ? STREET_DISTANCE.low : STREET_DISTANCE.normal; }
