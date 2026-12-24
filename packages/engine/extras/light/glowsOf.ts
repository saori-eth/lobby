// What of a building's lights glows in the air and in the ground (./Glows). No three.js here: the worker does it.

import type { Bright } from './LightSolids';

/**
 * How many numbers a glow is: its middle, how far it reaches, its colour, how bright it is, the way from its middle to its end if
 * it is of something long, and the way it faces or 0, 0, 0.
 */
export const GLOW = 14;

/** What is shorter than this glows together with what else of its kind is as near, in metres: letters and strings of bulbs, and panes. */
const NEAR = 2.5, PANES = 5;

/**
 * How much all glows of a building may cover, as a share of its four sides, with something to spare for a small one: a tower with a
 * thousand panes would be painted over many times otherwise. Lines and bulbs come first, and then what is brightest. Where the lines and
 * bulbs alone are too much, their glows are narrower, down to `NARROW`, so that a long low house has them on all of its sides.
 */
const COVER = 0.36, SPARE = 64, NARROW = 0.4;

const most = ({ r, g, b }: Bright) => Math.max(r, g, b);

/** The glows of what shines on a building, `GLOW` numbers for each. */
export function glowsOf(bright: readonly Bright[], box: ArrayLike<number>): Float32Array<ArrayBuffer> {
  const alone: Bright[] = [], cells = new Map<string, Bright[]>();
  for (const one of bright) {
    const oneWay = one.nx !== 0 || one.ny !== 0 || one.nz !== 0, side = oneWay ? PANES : NEAR;
    if (2 * (Math.hypot(one.ax, one.ay, one.az) + one.half) > side) {
      alone.push(one);
      continue;
    }
    const key = [one.x, one.y, one.z].map((n) => Math.floor(n / side)).concat([one.nx, one.ny, one.nz].map((n) => Math.round(n * 1.3))).join();
    const cell = cells.get(key);
    if (cell) cell.push(one);
    else cells.set(key, [one]);
  }
  for (const cell of cells.values()) {
    if (cell.length === 1) {
      alone.push(cell[0]);
      continue;
    }
    const total = (of: (one: Bright) => number) => cell.reduce((sum, one) => sum + of(one), 0);
    const whole = total(most) || 1, mean = (of: (one: Bright) => number) => total((one) => of(one) * most(one)) / whole;
    const middle = [mean(({ x }) => x), mean(({ y }) => y), mean(({ z }) => z)];
    // It is where one of them is: what lies between them may be nothing at all.
    const away = ({ x, y, z }: Bright) => Math.hypot(x - middle[0], y - middle[1], z - middle[2]);
    const nearest = cell.reduce((best, one) => (away(one) < away(best) ? one : best));
    alone.push({ ...nearest, ax: 0, ay: 0, az: 0, r: total(({ r }) => r), g: total(({ g }) => g), b: total(({ b }) => b), half: Math.max(nearest.half, mean(away)) });
  }
  const found: { pane: boolean; light: number; cover: number; glow: number[] }[] = [];
  for (const { x, y, z, ax, ay, az, nx, ny, nz, r, g, b, half } of alone) {
    const full = Math.max(r, g, b), long = Math.hypot(ax, ay, az), pane = nx !== 0 || ny !== 0 || nz !== 0;
    // What is around one place of a long one is only what comes from the part beside it. A pane hides half of what is around it.
    const light = full * Math.min(1, NEAR / (2 * (long + half))) * (pane ? 0.35 : 1);
    if (light < 0.3) continue;
    const reach = Math.min(2.1, 0.28 + 0.32 * half + 0.24 * light ** 0.4), bright = Math.min(0.42, 0.16 * light ** 0.27);
    // Deeper in colour than the light itself, or there would be a pale patch over what shines.
    const [red, green, blue] = [r, g, b].map((n) => (n / full) ** (pane ? 1 : 0.7));
    found.push({ pane, light, cover: 4 * (long + reach) * reach, glow: [x, y, z, reach, red, green, blue, bright, ax, ay, az, nx, ny, nz] });
  }
  found.sort((a, b) => Number(a.pane) - Number(b.pane) || b.light - a.light);
  let room = 2 * (box[3] - box[0] + box[5] - box[2]) * (box[4] - box[1]) * COVER + SPARE;
  const lines = found.reduce((sum, { pane, cover }) => (pane ? sum : sum + cover), 0);
  // A little less than would just fit, or the last of them may not for a rounding.
  const size = Math.min(1, Math.max(NARROW, room / lines * 0.999));
  return Float32Array.from(found.flatMap(({ pane, cover, glow }) => {
    const share = pane ? 1 : size;
    // One that does not fit takes no room from those after it.
    if (cover * share > room) return [];
    room -= cover * share;
    glow[3] *= share;
    return glow;
  }));
}
