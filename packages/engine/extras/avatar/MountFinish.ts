// What the parts of a mount are made of. A part ends in the name of its finish, as it does in "mirror" and "glow". What a
// finish looks like is known to every page (../world/finish), so that only its number is sent, in the half of a byte that the
// number of a colour leaves over: a finish costs nothing.
import { SPIRIT } from './AvatarWriter';

/** The places in this are on the wire, one up, since 0 is a part that names none: append only, and at most 15. */
export const FINISHES = ['paint', 'satin', 'metal', 'chrome', 'rubber', 'leather', 'carbon', 'glass'] as const;
export type Finish = typeof FINISHES[number];
export const isFinish = (name: unknown): name is Finish => FINISHES.includes(name as Finish);

/** The first of the kinds of surface that are finishes. They come after an avatar's own (./AvatarWriter). */
export const FINISHED = SPIRIT + 1;
/** The kind of surface that a finish is. */
export const kindOf = (finish: Finish): number => FINISHED + FINISHES.indexOf(finish);

/** What has pictures that this page painted (../paint/Pool): its colours are where on them it is, across and down, and on which pair of layers. */
export const PAINTED = FINISHED + FINISHES.length;

/** How each of them takes the light, from 0 to 1. */
export const LOOKS: Record<Finish, {
  /** How rough it is: 0 is a mirror. */
  rough: number;
  /** Whether it shines in its own colour, as metal does. */
  metal: number;
  /** How much of a clear, smooth coat lies over it. */
  coat: number;
}> = {
  paint: { rough: 0.42, metal: 0.3, coat: 1 },
  satin: { rough: 0.55, metal: 0, coat: 0 },
  metal: { rough: 0.42, metal: 0.92, coat: 0 },
  chrome: { rough: 0.16, metal: 1, coat: 0 },
  rubber: { rough: 0.8, metal: 0, coat: 0 },
  leather: { rough: 0.6, metal: 0, coat: 0.15 },
  carbon: { rough: 0.4, metal: 0.55, coat: 0.9 },
  glass: { rough: 0.08, metal: 0, coat: 1 },
};

/**
 * What a part is made of that names no finish, by its colour: what is nearly black is satin, what is grey is metal, and
 * all else is paint. Every mount that was made before there were finishes is drawn so.
 */
export function finishOf(dye: number): Finish {
  const [r, g, b] = [dye >> 16, (dye >> 8) & 255, dye & 255], most = Math.max(r, g, b), least = Math.min(r, g, b);
  if (most < 0x34) return 'satin';
  return most < 0xd8 && most - least < most * 0.26 ? 'metal' : 'paint';
}
