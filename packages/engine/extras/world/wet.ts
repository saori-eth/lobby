// Where water stands on the ground of the street after the rain, and the mist over it (./ground). It is baked with the sky (./sky), off the page's own
// thread, so that the loading screen (apps/web/src/arrival.ts) has the same puddles as the street that it passes into. No three.js here.

/** After how many metres the water repeats, and how many pixels its map has along each side. */
export const WET = 37, WET_SIDE = 256;

/** The stone where nothing shines on it, and what the moon adds, as they are shown: next to nothing, so that whatever shines stands on black. */
export const STONE = [0.002, 0.004, 0.008] as const, MOONLIT = [0.006, 0.0095, 0.017] as const;

/**
 * What the stone gives back of the light on it: at most so much, and half of that where the light is as strong as the second. Of weaker light it soon gives back next to
 * nothing, so that it stays black from one lamp to the next. It makes the colour of the light a little deeper.
 */
export const POOL = [1, 0.6] as const;

/**
 * How far the sky is out of focus in the glass, in steps of its picture: at the horizon, where the land has to be told in it, and overhead, where the
 * stars run together; and from where to where it passes from the one to the other, as the height of what is mirrored.
 */
export const BLUR = [0.5, 2.6] as const, BLURS = [0.1, 0.4] as const;

/** How much light the wet stone throws on towards who looks over it flatly. */
export const SHEEN = 0.9;

/**
 * The mist that lies on the ground, whose drifts are the water's map drawn larger: how high it is and after how many metres it repeats, how
 * much of what is behind a metre of it it hides where it is thickest, how much of the light around it and of the horizon shows in it, and how far it drifts
 * in a second, in repeats.
 */
export const MIST_HIGH = 0.7, MIST_WIDE = 100, MIST_THICK = 0.035, MIST_LIGHT = 0.5, MIST_SKY = 0.25, WIND = [0.0021, 0.0013] as const;

/**
 * Between which ways of looking at the ground the mist comes in, 1 being straight down and 0 along it: for one who stands there it begins 14 m
 * away. Right around one the glass is clear.
 */
export const MIST_FLAT = [0.12, 0.04] as const;

/** How much of what the mist hides of the stone it hides of the lines on it: they shine, and people go by them. */
export const MIST_LINES = 0.4;

/** How wet the ground is, from 0 to 255: smooth noise of several scales that goes on across its edges. */
export function bakeWet(): Uint8Array<ArrayBuffer> {
  const side = WET_SIDE, field = new Float32Array(side * side);
  let seed = 41;
  const random = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
  const from = new Int32Array(side), next = new Int32Array(side), share = new Float32Array(side);
  for (const [n, strength] of [[5, 1], [11, 0.6], [23, 0.36], [47, 0.2], [97, 0.1]]) {
    const lattice = Float32Array.from({ length: n * n }, () => random() * 2 - 1);
    for (let i = 0; i < side; i++) {
      const at = i * n / side, t = at % 1;
      from[i] = Math.floor(at);
      next[i] = (from[i] + 1) % n;
      share[i] = t * t * (3 - 2 * t);
    }
    for (let y = 0; y < side; y++) {
      const a = from[y] * n, b = next[y] * n, t = share[y];
      for (let x = 0; x < side; x++) {
        const i = from[x], k = next[x], s = share[x];
        field[y * side + x] += strength * ((lattice[a + i] * (1 - s) + lattice[a + k] * s) * (1 - t) + (lattice[b + i] * (1 - s) + lattice[b + k] * s) * t);
      }
    }
  }
  return Uint8Array.from(field, (n) => 255 * Math.min(1, Math.max(0, n * 1.5 + 0.5)));
}
