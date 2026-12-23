// How the light of the street is laid out: three boxes of cells around the camera, one within the other, each four times
// as coarse as the one before. No three.js here: the worker that fills them (./lightWorker) reads it too.
//
// The cells of all three are in one texture of three dimensions, x across, z down and the height deep, the boxes one
// upon the other. A place always has the same cell, by its remainder, so nothing moves when the camera does: a tile of
// cells that the camera has left behind is written over with the one that came into reach on the other side.

/** One of the boxes: how large its cells are, in metres, how many layers of them it has, and at which layer of the texture they begin. */
export interface Ring { cell: number; layers: number; from: number }

export const RINGS: readonly Ring[] = [
  { cell: 0.5, layers: 48, from: 0 },
  { cell: 2, layers: 32, from: 48 },
  { cell: 8, layers: 8, from: 80 },
];

/** The layers of the texture. */
export const LAYERS = 88;

/** How many cells a tile has along x and along z. It is baked and handed over as one, from the ground to the top. */
export const TILE = 16;

/** The most light a cell holds: its red, green and blue are the square roots of shares of it, and its alpha is how much of the moon it sees. */
export const FULL = 4;

/** The moon: where its light comes from, which is where the sky has it (../world/sky). */
export const MOON = (() => {
  const [x, y, z] = [0.48, 0.77, 0.42], length = Math.hypot(x, y, z);
  return [x / length, y / length, z / length] as const;
})();

/** The light of the open sky, without the moon, on a surface that nothing is near: 0.27 squared, in the colour of the night. */
export const OPEN = [0.066, 0.073, 0.088] as const;

/** The light of a lamp of the avenues (../world/lamps) times its area, and how high up it is, in metres. */
export const LAMP = [300, 172, 72] as const, LAMP_HEIGHT = 4.3;

/** How far light goes, in metres: what is farther off is of no account, and past this a ray meets the sky. */
export const REACH = 70;

/** The least light that counts. A light is taken down to nothing where this is all there would be of it, so that none ends at an edge. */
export const LEAST = 0.012;

/** The height a layer is lit at, in metres above the ground: the middle of its cells, but the lowest is the light on the ground itself, under the lines of light that some buildings stand on. */
export function heightOf(ring: Ring, layer: number): number {
  return layer === 0 ? 0.08 : (layer + 0.5) * ring.cell;
}

/** The map of the haze (./Haze): how many pixels it has along each side, and how much a full one adds to a colour. */
export const HAZE_SIDE = 48, HAZE_FULL = 0.5;

/**
 * The haze over a street with nothing in it but the lamps of the avenues, which is the same nearly everywhere and all around: what it adds to
 * a colour at the horizon, and how fast that is gone going up. The street begins with it, and the loading screen has it.
 */
export const LAMP_HAZE = [14 / 255, 6.8 / 255, 0.2 / 255] as const, LAMP_HAZE_THIN = 11;

/** After how many metres the haze begins to hide what is behind it, over how many more it would hide everything if it went on so, and how much it hides at most. */
export const HAZE_BEGINS = 30, HAZE_THICK = 1050, HAZE_HIDES = 0.34;
