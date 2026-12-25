// What the host of a block keeps for the host half of its program, apart from the world it runs in:
// the shared state in force, the allowances that hold strangers to a pace, and the places of the
// visitors as a program is told them. ../../systems/HostPrograms.ts is the system that uses these; nothing here
// reaches a world, a network or a clock, and every time is handed in, in milliseconds.
//
// Everything here is written for text from strangers on both sides. A patch of the state comes from the
// program's child process, through the gate, which held it to a size and never read it: it may be no
// JSON at all. A visitor's key and the keys of a state are never used as the names of a plain object's
// members, only as the keys of a `Map`, so that a key named `__proto__` is a key like any other.

import { KEY_BYTES, MAX_PATCH_BYTES, MAX_PAYLOAD_BYTES, MAX_STATE_BYTES } from '../program/ProgramFrames';

/** How long the host half's tick is, in milliseconds: twenty a second. */
export const HALF_TICK_MS = 50;

/** How long a request of the host half to the web is given, in milliseconds: `FETCH_MS` of ../../sandbox/wire.ts, which a host's command line cannot read, as it holds a browser's types. */
export const HALF_FETCH_MS = 60_000;

/**
 * How far outside the block's box a visitor who was inside may stand and still be told to the program,
 * in metres. Without it somebody standing on the line would enter and leave with every pose. Where such
 * a visitor is told to be is held at the wall, so no place outside the box is ever told.
 */
export const BOX_HYSTERESIS_M = 0.3;

/** The most people one tick tells a program of (`MAX_PLAYERS` of ../../sandbox/wire, which this mirrors). */
export const MAX_PLAYERS = 64;

/**
 * The places in one person's floats in a tick, and in one hand's: `PLAYER` and `HAND` of
 * ../../sandbox/wire, which these mirror. That file describes a page's side of the wall and cannot be
 * loaded where there is no page, so the numbers are written again here, and
 * packages/engine/tests/programs.test.mjs holds the two against each other.
 */
export const PLAYER = { ID: 0, POSITION: 1, HEAD: 4, HEAD_ROTATION: 7, LEFT: 11, RIGHT: 19, LENGTH: 27 } as const;
export const HAND = { TRACKED: 0, POSITION: 1, ROTATION: 4, LENGTH: 8 } as const;

/**
 * The places in a pose as the network hands it over (packages/network/client-web, "A pose as numbers"): where the
 * feet are, the head's place and rotation, and for each hand whether it is tracked, where it is and how
 * it is turned. Everything is in the world's frame.
 */
export const POSE = { POSITION: 0, HEAD: 6, HEAD_ROTATION: 9, LEFT: 13, RIGHT: 21, LENGTH: 29 } as const;

/**
 * How long after a host half ended it is started again, in milliseconds: the first number after the
 * first end, the next after the one that follows, and the last after every one from then on. A program
 * that fails as it starts would otherwise be started in a tight loop, and each start is a process.
 * A half that ran for `STEADY_MS` before it ended begins at the first number again.
 */
export const RESTART_MS: readonly number[] = [1_000, 5_000, 30_000, 300_000];

/** How long a host half has to run, from the moment its `init` returned, for its end not to count as one more failure in a row. */
export const STEADY_MS = 60_000;

/**
 * How long nobody has to be at a block before the half of a program that `sleeps` is stopped, in milliseconds: long
 * enough that somebody who steps out and comes back finds the block as they left it.
 */
export const SLEEP_AFTER_MS = 300_000;

/**
 * How many events of one visitor wait for the host half at the most, and how many bytes their frames
 * are together. What a visitor sends beyond that is dropped. A visitor's own copy is held to twenty
 * sends and 8 KiB a second by its gate, and the protocol to sixty messages and 64 KiB a second, so an
 * honest visitor fills this only when the half is given events more slowly than it sends them.
 */
export const MAX_WAITING_EVENTS = 64;
export const MAX_WAITING_EVENT_BYTES = 32 * 1024;

/**
 * How many events of all visitors together the host half is handed in a second, and how many at once.
 * The protocol holds each visitor to sixty messages a second, and a block may have many visitors: this
 * is what keeps what reaches the one child process the same however many of them send as fast as they
 * may. It is the rate of sixteen copies that send at their gate's full rate. Visitors take turns, so
 * one that floods takes nothing from the others.
 */
export const HALF_EVENTS_A_SECOND = 320;
export const HALF_EVENTS_AT_ONCE = 64;

/**
 * How many bytes of events the host half is handed in a second, and how many at once. The child is
 * ended if a mebibyte waits for it unread, and a tick may stay unanswered for two seconds: at this rate
 * a program that is slow, and not stuck, is never ended for the first before it is for the second.
 */
export const HALF_EVENT_BYTES_A_SECOND = 256 * 1024;
export const HALF_EVENT_BYTES_AT_ONCE = 64 * 1024;

/**
 * How many claims about things one visitor may make in a second, and how many at once after a pause
 * (`CLAIMS` of ../../sandbox/wire for a visitor, which these mirror). A visitor's own copy is held to the
 * same, so more than that at once only bunched up on the way, and up to `MAX_WAITING_CLAIMS` of them wait
 * for their turn: a claim that is lost would leave its visitor with a thing that the host gives to another.
 */
export const CLAIMS_A_SECOND = 10;
export const CLAIMS_AT_ONCE = 20;
export const MAX_WAITING_CLAIMS = 20;

/**
 * How long a visitor's take waits for the pose that shows them inside, in milliseconds. It may overtake that
 * pose: a program may take a thing as its visitor steps in, and poses go out eight times a second and may be lost.
 */
export const TAKE_WAITS_MS = 500;

/**
 * How many times in a row one visit is welcomed, and how long it takes until it can be once more, in
 * milliseconds. A welcome carries the whole state, tells every other visitor, and shows the program
 * somebody entering: a visitor that joins and parts in a loop gets one of these in `WELCOME_EVERY_MS`
 * and no more. An honest copy joins again only after a new version, a lost link or its own restart.
 */
export const WELCOMES_AT_ONCE = 3;
export const WELCOME_EVERY_MS = 2_000;

/**
 * How many visits are welcomed for the first time in a second, and how many at once, whoever they are.
 * A first welcome uses up a number, and there are `MAX_NUMBER` of them for as long as the world lives:
 * at this rate strangers who come and go without pause need forty-eight days to use them up. An honest
 * crowd that arrives at once fits into what may come at once.
 */
export const FIRST_WELCOMES_A_SECOND = 4;
export const FIRST_WELCOMES_AT_ONCE = 64;

/**
 * For how many peers whose visit is over it is remembered how many welcomes they spent, so that
 * leaving and visiting again gives nobody a fresh allowance. The oldest is forgotten first.
 */
export const MAX_REMEMBERED_PACES = 256;

/**
 * How long after one change of the roster a welcomed visitor is sent the next, in milliseconds. What
 * came and went meanwhile goes as one frame, so that what the roster takes of a visitor's link (sixty
 * messages a second) does not grow with how many others come and go.
 */
export const ROSTER_EVERY_MS = 250;

/**
 * How long after a frame of the state or the roster did not go to a visitor the whole of both is sent
 * to it again, and the whole of the things after a frame of those did not, in milliseconds. As much
 * waits for a peer as the protocol's pace lets wait; a visitor that is owed more than that is behind,
 * and is brought up to date in one piece when there is room.
 */
export const RESEND_MS = 1_000;

/** How many visitors one frame of a roster names at the most. A longer roster goes as several frames. */
export const ROSTER_ENTRIES_A_FRAME = 256;

/**
 * How many numbers are remembered for one visitor as "its page may still hold these, and has to be
 * told that they left". They are remembered only for a visitor that could not be told at once.
 */
export const MAX_REMEMBERED_GONE = 1024;

const encoder = new TextEncoder();

/** How many bytes a text is as UTF-8. */
export function utf8Length(text: string): number {
  return encoder.encode(text).length;
}

/** The 32 bytes a key in hex stands for, or undefined if the text is not 64 hex digits. */
export function keyBytes(hex: string): Uint8Array | undefined {
  if (typeof hex !== 'string' || !/^[0-9a-fA-F]{64}$/.test(hex)) return undefined;
  const bytes = new Uint8Array(KEY_BYTES);
  for (let index = 0; index < KEY_BYTES; index += 1) bytes[index] = parseInt(hex.slice(index * 2, index * 2 + 2), 16);
  return bytes;
}

/** Bytes as lower-case hex. */
export function hexOf(bytes: Uint8Array): string {
  let hex = '';
  for (const byte of bytes) hex += byte.toString(16).padStart(2, '0');
  return hex;
}

/**
 * An allowance that fills with time: it holds at most `most`, starts full, and gains `aSecond` in every
 * second. Whoever spends from it says what time it is, in milliseconds on a clock that does not go back.
 */
export class Allowance {
  readonly #aSecond: number;
  readonly #most: number;
  #held: number;
  /** When it was last filled. Undefined until it is first asked. */
  #at: number | undefined;

  constructor(aSecond: number, most: number) {
    this.#aSecond = aSecond;
    this.#most = most;
    this.#held = most;
  }

  /** Whether `amount` is held at `now`. Nothing is taken. */
  has(amount: number, now: number): boolean {
    this.#fill(now);
    return this.#held >= amount;
  }

  /** Takes `amount` if that much is held at `now`, and says whether it did. */
  take(amount: number, now: number): boolean {
    if (!this.has(amount, now)) return false;
    this.#held -= amount;
    return true;
  }

  #fill(now: number): void {
    if (this.#at !== undefined && now > this.#at) {
      this.#held = Math.min(this.#most, this.#held + ((now - this.#at) / 1000) * this.#aSecond);
    }
    if (this.#at === undefined || now > this.#at) this.#at = now;
  }
}

/** A change of the shared state as a host half hands it over: `set` is the JSON of an object of the top-level keys that changed, `del` the keys that are gone. */
export interface Patch {
  set: string;
  del: string[];
}

/**
 * What came of laying a patch over the state: the patches to send every visitor's copy, each the text
 * of one `state` frame, in order (none if nothing changed), or the sentence that says why the patch
 * was not taken, in which case the state is as it was.
 */
export type Folded = { patches: string[] } | { refused: string };

/**
 * The shared state of one run of a host half, as its host keeps it: the latest value of every top-level
 * key, so that a visitor who joins later can be given the whole of it.
 *
 * The state begins empty. Each patch the host half makes is laid over it as a visitor's copy lays it
 * over its own (../../sandbox/inside/app.js): first every key of `set` takes its new value, then every
 * key of `del` is gone. The state is never read as an object: each value is kept as the JSON text it is
 * written as, under its key, and the whole is written by joining those texts.
 *
 * A patch comes from the program's child process and is a stranger's text. One that is no JSON, or no
 * object, or that would make the whole state longer than `MAX_STATE_BYTES`, is not taken: the state
 * stays as it was, no visitor is told, and the answer says why. The honest runtime in the child sends
 * no such patch, since it holds the state to the same length itself; this is for a child that is not
 * that runtime any more.
 *
 * What is sent on is written anew from what was read, and not passed on as it came: the keys of `set`
 * with their values as JSON writes them, and of `del` only the keys that were there. So no visitor is
 * sent text that this host could not read, and a welcome gives a late visitor the state that the
 * patches gave the early ones. (One difference stays: a number too large for JSON, written as 1e999,
 * reaches nobody as a number. It is `null` in what is sent on, as JSON writes it.)
 */
export class SharedState {
  /** Every top-level key with the JSON text of its value. */
  #values = new Map<string, string>();

  /** The whole state as the JSON of one object. It is at most `MAX_STATE_BYTES` bytes, and `{}` at the least. */
  whole(): string {
    return written(this.#values);
  }

  /** How many top-level keys the state has. */
  get size(): number {
    return this.#values.size;
  }

  /** Lays a patch over the state, or refuses it and changes nothing. */
  fold(patch: Patch): Folded {
    let set: unknown;
    try {
      set = JSON.parse(patch.set);
    } catch {
      return { refused: 'a change of the state was dropped: what was set is no JSON' };
    }
    if (typeof set !== 'object' || set === null || Array.isArray(set)) {
      return { refused: 'a change of the state was dropped: what was set is no object' };
    }
    if (!Array.isArray(patch.del)) return { refused: 'a change of the state was dropped: what was deleted is no list' };

    const next = new Map(this.#values);
    const changed: string[] = [];
    for (const key of Object.keys(set)) {
      // The value is read as an own member, which `__proto__` is too in what JSON.parse made.
      const value = JSON.stringify(Object.getOwnPropertyDescriptor(set, key)?.value);
      if (typeof value !== 'string') continue;
      if (next.get(key) !== value) changed.push(key);
      next.set(key, value);
    }
    const gone: string[] = [];
    for (const key of patch.del) {
      if (typeof key !== 'string' || !next.has(key)) continue;
      next.delete(key);
      gone.push(key);
    }
    if (changed.length === 0 && gone.length === 0) return { patches: [] };

    const whole = written(next);
    const bytes = utf8Length(whole);
    if (bytes > MAX_STATE_BYTES) {
      return { refused: `a change of the state was dropped: with it the state would be ${bytes} bytes as JSON, over the ${MAX_STATE_BYTES} it may have` };
    }
    // A key that was set and deleted in one patch is gone, and is not sent as set.
    const sets = changed.filter((key) => next.has(key)).map((key) => `${JSON.stringify(key)}:${next.get(key)!}`);
    const dels = gone.map((key) => JSON.stringify(key));
    const one = `{"set":{${sets.join(',')}},"del":[${dels.join(',')}]}`;
    let patches = [one];
    // What was set is no longer than the state, and neither are the keys that went, but the two together
    // can be longer than a frame takes: then they go as two patches, which come to the same. What went is
    // first, so that a visitor's copy is never over `MAX_STATE_BYTES` between the two: it would refuse the
    // patch that took it there.
    if (utf8Length(one) > MAX_PATCH_BYTES) patches = [`{"set":{},"del":[${dels.join(',')}]}`, `{"set":{${sets.join(',')}},"del":[]}`];
    if (patches.some((each) => utf8Length(each) > MAX_PATCH_BYTES)) {
      return { refused: 'a change of the state was dropped: it does not fit the frames that carry it' };
    }
    this.#values = next;
    return { patches };
  }
}

/** The JSON of one object, from the JSON text of each of its values. */
function written(values: ReadonlyMap<string, string>): string {
  const members: string[] = [];
  for (const [key, value] of values) members.push(`${JSON.stringify(key)}:${value}`);
  return `{${members.join(',')}}`;
}

/** The most entries a roster frame of this file ever names, checked against what a frame holds. */
const ROSTER_FRAME_BYTES = 7 + 4 * ROSTER_ENTRIES_A_FRAME + (4 + KEY_BYTES) * ROSTER_ENTRIES_A_FRAME;
if (ROSTER_FRAME_BYTES > MAX_PAYLOAD_BYTES) throw new Error('ROSTER_ENTRIES_A_FRAME is more than a frame holds');

/**
 * A change of a roster cut into pieces that each fit one frame: at most `ROSTER_ENTRIES_A_FRAME` numbers
 * that left and as many visitors that arrived in each. Those that left come first, as a receiver takes
 * them. Nothing to say is no piece at all.
 */
export function rosterPieces<Entry>(gone: readonly number[], here: readonly Entry[]): { gone: number[]; here: Entry[] }[] {
  const pieces: { gone: number[]; here: Entry[] }[] = [];
  for (let at = 0; at < gone.length; at += ROSTER_ENTRIES_A_FRAME) pieces.push({ gone: gone.slice(at, at + ROSTER_ENTRIES_A_FRAME), here: [] });
  for (let at = 0; at < here.length; at += ROSTER_ENTRIES_A_FRAME) {
    const part = here.slice(at, at + ROSTER_ENTRIES_A_FRAME);
    const last = pieces.at(-1);
    // The first visitors that arrived share a frame with the last numbers that left, if there is one.
    if (at === 0 && last !== undefined) last.here = part;
    else pieces.push({ gone: [], here: part });
  }
  return pieces;
}

/**
 * A block's box as a host claims it (`Box` of ../../systems/HostBlock.ts): the x and z of its corner with the lowest
 * x and z, its width along x, its depth along z and its height, in metres.
 */
export type BoxOfGround = readonly [x: number, z: number, width: number, depth: number, height: number];

/**
 * Whether somebody whose feet are at the start of `pose`, in the world's frame, counts as inside the
 * box. Somebody who was outside is inside once their feet are in the box, its walls and floor included.
 * Somebody who was inside stays so until their feet are more than `BOX_HYSTERESIS_M` outside it. A
 * place that is no number is outside.
 */
export function standsInside(pose: Float32Array, box: BoxOfGround, was: boolean): boolean {
  const [cornerX, cornerZ, width, depth, height] = box;
  const slack = was ? BOX_HYSTERESIS_M : 0;
  const x = pose[POSE.POSITION] - (cornerX + width / 2);
  const y = pose[POSE.POSITION + 1];
  const z = pose[POSE.POSITION + 2] - (cornerZ + depth / 2);
  // A comparison with a number that is none is false.
  return Math.abs(x) <= width / 2 + slack && y >= -slack && y <= height + slack && Math.abs(z) <= depth / 2 + slack;
}

/**
 * Writes one person into the floats of a tick, at `at`, as `PLAYER` lays a person out: the number they
 * go by, and their pose in the block's frame, which has its origin at the middle of the floor of the
 * box and the world's axes. `pose` is as the network handed it over, in the world's frame.
 *
 * No place outside the box is written, as at a visitor's wall (`withPeople` of ../../sandbox/program):
 * the feet, the head and each hand are held at the wall they reach over. A head whose place is no
 * number is put where the feet are, a rotation that is none is no turn at all, and a hand that is not
 * tracked, or whose numbers are none, is not there.
 */
export function writePlayer(out: Float32Array, at: number, number: number, pose: Float32Array, box: BoxOfGround): void {
  const [cornerX, cornerZ, width, depth, height] = box;
  const middleX = cornerX + width / 2;
  const middleZ = cornerZ + depth / 2;
  const held = (value: number, low: number, high: number, otherwise: number): number =>
    Number.isFinite(value) ? Math.min(high, Math.max(low, value)) : otherwise;
  /** Writes the place at `from` of the pose to `to`, in the block's frame and inside the box. */
  const place = (from: number, to: number, otherwise: readonly [number, number, number]): void => {
    out[to] = held(pose[from] - middleX, -width / 2, width / 2, otherwise[0]);
    out[to + 1] = held(pose[from + 1], 0, height, otherwise[1]);
    out[to + 2] = held(pose[from + 2] - middleZ, -depth / 2, depth / 2, otherwise[2]);
  };
  /** Writes the rotation at `from` of the pose to `to`. Says whether it was one. */
  const turn = (from: number, to: number): boolean => {
    const whole = [0, 1, 2, 3].every((index) => Number.isFinite(pose[from + index]));
    for (let index = 0; index < 4; index += 1) out[to + index] = whole ? pose[from + index] : index === 3 ? 1 : 0;
    return whole;
  };

  out[at + PLAYER.ID] = number;
  place(POSE.POSITION, at + PLAYER.POSITION, [0, 0, 0]);
  const feet: [number, number, number] = [out[at + PLAYER.POSITION], out[at + PLAYER.POSITION + 1], out[at + PLAYER.POSITION + 2]];
  place(POSE.HEAD, at + PLAYER.HEAD, feet);
  turn(POSE.HEAD_ROTATION, at + PLAYER.HEAD_ROTATION);
  for (const [from, to] of [[POSE.LEFT, at + PLAYER.LEFT], [POSE.RIGHT, at + PLAYER.RIGHT]] as const) {
    let there = pose[from] > 0.5;
    for (let index = 1; index < HAND.LENGTH; index += 1) if (!Number.isFinite(pose[from + index])) there = false;
    if (!there) {
      out.fill(0, to, to + HAND.LENGTH);
      continue;
    }
    out[to + HAND.TRACKED] = 1;
    place(from + 1, to + HAND.POSITION, feet);
    turn(from + 4, to + HAND.ROTATION);
  }
}
