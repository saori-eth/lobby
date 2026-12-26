// How far off there is what on the street. Buildings are seen as far as there are any (../../systems/ClientBuildings), and people as far as a node tells of them. What lies on the ground, its lines and
// its lights, goes into the fog sooner, and the blocks' boxes and what stands in for a building that has not come yet end there too. The insides of blocks keep their own.
// No three.js here: the loading screen reads it before the world is loaded. The fog itself is ./fog.

/** Where what lies on the ground ends, in metres, which each graphics quality has its own of. `WatchSkyline` asks for a cell of 64 m at least and 32 at most, which this stays within. */
export const STREET_DISTANCE = { low: 200, normal: 350 } as const;

/** How far off people are seen, in metres across the ground: as far as a node tells of them (`Crowd::RADIUS_M` in shared/proto). They fade out just before, where one is hardly a pixel wide. */
export const PEOPLE_FADE = 900;
export const PEOPLE_END = 1000;

/** Where the fog over the ground begins and where it is whole, as shares of the street's distance (./fog). */
export const FOG_BEGINS = 0.78;
export const FOG_WHOLE = 0.9;

/** The street's distance at a graphics quality, also as ../../ui/Tablet saved it. */
export function streetDistance(quality: string | null): number { return quality === 'low' ? STREET_DISTANCE.low : STREET_DISTANCE.normal; }
