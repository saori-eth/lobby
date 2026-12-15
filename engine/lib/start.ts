// Where a person starts, as the page's address says it: `?at=<x>,<z>` or `?at=<x>,<z>,<yaw>`.

/** A place to start at: metres along x and z, and which way to look in radians to the left of -Z. */
export interface Start {
  x: number;
  z: number;
  yaw: number;
}

/**
 * The farthest from 0,0 a person can start, in metres along x and along z. A place travels as 32-bit
 * numbers, which still tell a centimetre apart this far out.
 */
const FARTHEST = 100_000;

/**
 * Reads a place to start at: `x` and `z` in metres, and a yaw in degrees, which is 0 if it is left out,
 * looks along -Z and turns left as it grows. Undefined if there is no text, or one that does not say a
 * place in reach.
 */
export function parseStart(text: string | null): Start | undefined {
  // A part that is empty is no number, though `Number` takes it for 0.
  const parts = (text ?? '').split(',').map((part) => (part.trim() ? Number(part) : NaN));
  const [x, z, yaw = 0] = parts;
  if (parts.length < 2 || parts.length > 3 || !parts.every(Number.isFinite)) return undefined;
  if (Math.max(Math.abs(x), Math.abs(z)) > FARTHEST) return undefined;
  return { x, z, yaw: (yaw * Math.PI) / 180 };
}
