// The two layouts of control (rule 10 of ./wire) in one place: what the page writes into a tick of
// the visitor's holder, their keys and whether they stand, and what it reads out of a program's `ctl`. The page and the tests
// write and read them with this one text. It imports the wire and nothing else.

import { CONTROL, CTL, KEY_BITS, KEY_CODES, TICK } from './wire';

/** What the page gives a program of its visitor, and what the visitor steers and presses, for the ticks from now on. */
export interface Given {
  /** `CONTROL.HELD`: 0, the program does not hold the visitor; 1, it does; 2, they were taken back for this visit. */
  held: 0 | 1 | 2;
  /** x to the visitor's right, y forwards, each -1 to 1. */
  move: readonly [number, number];
  /** The names of `KEY_CODES` that are down. A name that is none of them is not told. */
  keys: ReadonlySet<string>;
  /** Whether the visitor stands on something: not in a jump, a fall or in flight. */
  grounded: boolean;
}

/** Nothing is given and nothing is pressed, by somebody who stands there. */
export const NOTHING: Given = Object.freeze({ held: 0, move: Object.freeze([0, 0] as const), keys: new Set<string>(), grounded: true });

/** What a program asks of its visitor, as it passed the gate, in the interior's frame. It is written over at the next answer: read it, do not keep it. */
export interface Asked {
  /** Where the visitor's feet are to stand, at most `EXIT_MARGIN` past a wall, and their yaw, -PI to PI. */
  player: { position: [number, number, number]; yaw: number };
  /** Where the picture is drawn from, inside the box: the place, the turn (1 long) and the field of view in degrees (`CTL_FOV`). */
  view: { position: [number, number, number]; rotation: [number, number, number, number]; fov: number };
}

/** How long a program may leave its ticks unanswered before it counts as silent, and the most that one frame of the page counts towards it (a long frame of the page's own is not the program's silence), in milliseconds. */
export const CONTROL_SILENCE_MS = 250;
export const QUIET_FRAME_MS = 50;

/** The stick's steps: a move goes down in parts of 1/32. */
const MOVE_STEPS = 32;

/** Writes the floats of `TICK.CONTROL` and `TICK.GROUNDED`. A move that is no number is 0, and one longer than 1 is made 1 long. */
export function writeGiven(f: Float32Array, given: Given): void {
  const at = TICK.CONTROL;
  f[at + CONTROL.HELD] = given.held;
  f[TICK.GROUNDED] = Number(given.grounded);
  const x = Number.isFinite(given.move[0]) ? given.move[0] : 0;
  const y = Number.isFinite(given.move[1]) ? given.move[1] : 0;
  const longest = Math.max(1, Math.hypot(x, y));
  f[at + CONTROL.MOVE] = Math.trunc((x / longest) * MOVE_STEPS) / MOVE_STEPS;
  f[at + CONTROL.MOVE + 1] = Math.trunc((y / longest) * MOVE_STEPS) / MOVE_STEPS;
  f.fill(0, at + CONTROL.KEYS, at + CONTROL.LENGTH);
  KEY_CODES.forEach((code, bit) => {
    if (given.keys.has(code)) f[at + CONTROL.KEYS + Math.floor(bit / KEY_BITS)] += 2 ** (bit % KEY_BITS);
  });
}

/** Reads a `ctl` that passed the gate into `into`, and gives it. */
export function readAsked(ctl: Float32Array, into: Asked): Asked {
  const { player, view } = into;
  for (let k = 0; k < 3; k += 1) {
    player.position[k] = ctl[CTL.PLAYER + k];
    view.position[k] = ctl[CTL.CAMERA + k];
  }
  player.yaw = ctl[CTL.YAW];
  for (let k = 0; k < 4; k += 1) view.rotation[k] = ctl[CTL.ROTATION + k];
  view.fov = ctl[CTL.FOV];
  return into;
}
