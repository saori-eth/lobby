// A program that runs behind the wall, as the page takes a program: `InteriorSource` and `Interior` of
// ../systems/ClientInteriors. It is the one way a block's program runs, and what stands behind that seam is always
// what this file makes.
//
// Here the parts of the runtime meet. ./runtime runs the stranger's code in the worker of a sandboxed
// frame and hands over, in batches, what passed the gate; ./mirror makes three objects of it; ./scene
// draws them with the page's renderer. Nothing in this file reads what a program sent except through
// those: an item goes to the mirror as it came from the gate, and the only words of a program that
// are shown (a log, a failure) are shown as text, cut short.
//
// WHAT GOES DOWN to a program is written here and nowhere else: one tick for each picture while the
// visitor is inside, laid out as `TICK` of ./wire says. It holds the time since the program started,
// and where the visitor's head and feet are inside the box. A place outside the box is never sent:
// a program may take its visitor a little beyond the wall before they are out (see STEP in
// ../systems/ClientInteriors), and until then the place that goes down is held at the wall. While nobody is inside nothing of the visitor goes down at all.
// The head is the visitor's own (`eye` of the interior's host), never the camera the picture is drawn
// from, which may be the program's. What the visitor steers and presses is what the page last gave
// (`give`), and it goes down in every tick, whether or not the program holds the visitor. So is whether they
// stand on something.
//
// WHAT A PROGRAM ASKS OF ITS VISITOR (control, ./wire rule 10) comes up in the answers to the ticks.
// Here it is only kept, as the gate let it through, for the page to ask for (`asked`), and so is how
// long the program has left its ticks unanswered (`silent`). Whether the visitor is given, and when
// they are taken back, is the page's to decide: nothing here moves them or the camera.
//
// The same tick tells of the other people inside the box, if whoever made the program hands their
// poses in (`people`). They are the caller's to choose and this file's to hold to the box: a record
// whose feet are not inside it is left out, what reaches over a wall (a head, a hand) is held at the
// wall, and a record is a number and a pose and nothing else (`PLAYER` of ./wire).
//
// THE TWO SEAMS to the rest of the engine, and nothing of the network is here:
//
// - Up, `hooks`: what the program said to the other end of its block (`sends`, `share`), in the order
//   it said it, and the actions it declares (`acts`). All of it passed the gate. The JSON in it is a
//   stranger's text that nothing on this thread parses: it is handed on as it is.
// - Down, `net` and `act` of the `SandboxedProgram`: a message of the other end, and the visitor's
//   use of an action. Both go to the gate, which passes on what holds (./wire, rules 7 and 8).
//
// SHARED THINGS (./wire, rule 11) take the same two ways. Up: what the program declared, what it did
// with a thing, and the bytes that go with the visitor's next packets (`declares`, `claims`, `own`).
// Down: whose the things are and what has happened (`net`), and with each tick what the others said
// (`near`). Nothing here reads a byte of any of it.
//
// THE OUTSIDE of a block, the one mesh it is seen as from the street, is drawn by the same program in
// the same sandbox, before its `init` (./wire, rule 9). Three calls of this file reach it:
//
// - `sandboxedProgram` with `outside` set runs the phase first, and `onOutside` hears what came of
//   it before `create` settles.
// - `runOutside` runs the phase alone, for a page that cannot draw an inside, or whose visitor is not at
//   the block's door yet, and closes the sandbox on the answer.
// - `place` holds a raw mesh that was kept from an earlier visit to the rule again, in the gate, so
//   that the page believes its own store no more than a stranger.
//
// What they give is an `Outside`. Its `placed` mesh has passed the rule and is the page's to draw;
// its `raw` mesh is what the program handed over, for whoever keeps it for the next visit, and is
// never drawn. Whether a version's outside is run again is not decided here: every call runs it.
// The time an outside has (`LIMITS.outsideMs`) is the gate's to keep. It looks at its clock when it
// is told of a frame, which `pump` does for as long as any sandbox of this file runs, also in a tab
// that is not looked at; so a phase that never answers ends within that time and a frame.
//
// That holds while the gate lives. A gate that says nothing at all (its worker never came up, or
// died without a word) would leave `runOutside` and `place` waiting for ever, so each keeps a clock
// of its own, longer than anything an honest start takes (`OUTSIDE_WAIT_MS`, `PLACE_WAIT_MS`), and
// answers for the gate when it runs out. `sandboxedProgram` has one already: a program that is not
// ready after START_SECONDS is given up, and its outside is said to have failed.
//
// WHO SAYS WHY THERE IS NO MESH. An `Outside` that `failed` says who spoke (`by`). What the page
// found itself (the gate's clock ran out, the sandbox was ended, the guard skips the owner) is `by`
// the page, and its `kind` is one of three words that only this file writes. Everything else is the
// word of the runtime inside the sandbox, which shares its realm with the stranger's code: it is
// `by` the program, whatever it says, also if it says one of the page's three words. Whoever keeps
// or tries again by these kinds goes by `by` first.
//
// A program that never finishes its `init` would keep its sandbox running for as long as the page
// waits for it, and the page may never give a waiting program up (`stop`). So the wait has an end:
// after START_SECONDS without `built` the sandbox is closed and `create` fails.
//
// A program whose `init` has returned can keep the page waiting as well: a timer of its own that
// changes its lights, the kind of its fog, its environment or its things faster than the page gets
// its picture ready sets that work back, or adds to it, for ever (the warm pass in ./scene). That
// wait has an end too, counted in the work done and not in seconds, since a slow GPU and a tab that
// gets no frames are not the program's doing: once the scene says the program is restless, the
// sandbox is closed and `create` fails.
//
// WHAT STANDS IN THE WAY OF PEOPLE (./wire rule 14) is what the mirror keeps as solid (`solids`), and
// what the program asked to add to its visitor's speed (`push` items) is added up here until the page
// asks for it (`pushed`), while the visitor is inside. Whether they are pushed is the page's choice.

import * as THREE from 'three/webgpu';
import type { Interior, InteriorHost, InteriorSource } from '../systems/ClientInteriors';
import { CONTROL_SILENCE_MS, NOTHING, QUIET_FRAME_MS, readAsked, writeGiven } from './control';
import type { Asked, Given } from './control';
import { createRuntimeHost } from './runtime';
import type { Batch, ProgramFiles, RuntimeHost } from './runtime';
import { buildMaterial, buildUniform } from './materials';
import { createMirror } from './mirror';
import { createInteriorScene } from './scene';
import { START_MS } from './sandboxes';
import { HAND, LIMITS, MAX_NUMBER, MAX_PLAYERS, PLAYER, RULE_LOAD_MS, TICK } from './wire';
import type { Act, ActDrop, Claim, Declare, Failure, FromGate, Held, Item, Near, NetDown, PanelTick, PlacedMesh, RawMesh, ReportKind, WalletRequest } from './wire';
import { PanelBook } from '../extras/program/PanelBook';

/** How long a program may take from its start until its `init` has returned, in seconds. */
const START_SECONDS = 60;

/** What is added to the times below for the way to the gate and back, and for the frame the gate's clock waits for, in milliseconds. */
const ANSWER_SLACK_MS = 1000;
/**
 * How long `runOutside` waits for a gate that says nothing, in milliseconds: the time a sandbox has
 * to start or the gate's rule to load, whichever is longer, then the time an outside has, and the
 * slack. A gate that lives has ended the sandbox or answered well before.
 */
const OUTSIDE_WAIT_MS = Math.max(START_MS, RULE_LOAD_MS) + LIMITS.outsideMs + ANSWER_SLACK_MS;
/** How long `place` waits for a gate that says nothing, in milliseconds: the time its rule has to load, and the slack. Judging a mesh takes a few milliseconds. */
const PLACE_WAIT_MS = RULE_LOAD_MS + ANSWER_SLACK_MS;

/** How high the eye of the camera stands that the interior is got ready from, in metres: a visitor's. */
const EYE_HEIGHT = 1.6;

/** The most characters of a program's own words in the panel's line. */
const LINE_CHARS = 100;

/** What the page's one runtime host calls for one block. */
interface Running {
  batch(batch: Batch): void;
  ended(why: string, message: string): void;
  /** Once for each animation frame of the page. With `warm` it does one unit of getting its picture ready (WARMING, below). */
  frame(warm: boolean): void;
  /** How far the visitor is from the block's box, in metres, while its picture is to be got ready; Infinity while it is not. */
  warmth(): number;
  /** The answer of the outside phase, if the sandbox was asked for one. */
  outside(message: Answer): void;
}

/** The answer of a sandbox's outside phase, and of a mesh that was placed again, as the gate posts them. */
type Answer = Extract<FromGate, { t: 'outside' }>;
type Placed = Extract<FromGate, { t: 'placed' }>;

/** The page's one runtime host, made when the first program is, and what runs on it by host. */
let runtime: RuntimeHost | null = null;
const running = new Map<string, Running>();
/** What the gate last counted for each host whose program runs. */
const counted = new Map<string, Held>();
/** The meshes handed to the gate to be placed again and not answered yet, by the number each went under. */
const placing = new Map<number, (message: Placed) => void>();
let placings = 0;
/** The count of the page's animation frames, as the gate is told them. */
let frames = 0;
/** True when the interior the visitor is inside has told the gate of this animation frame, with the visitor's place. */
let told = false;
let pumping = false;

/**
 * WARMING. Getting an interior's picture ready happens on the page's thread, in the frames of the street:
 * a unit of it can build a material's shader, hand a texture to the GPU or draw the whole interior once,
 * and costs from a millisecond to tens of them. Of all interiors that are being got ready, only the one
 * nearest the visitor does a unit in a frame, so that walking past many blocks costs no more than walking
 * past one, and the block the visitor walks into is ready first. After a unit that took longer than
 * `HEAVY_WARM_MS`, the next frame does none, so that two long frames never come one after the other.
 */
const HEAVY_WARM_MS = 8;
/** True when the last frame's unit was heavy, and this frame does none. */
let resting = false;

/**
 * The next frame of the page. A hidden tab gets no frames, so a timer stands in after a while: what a
 * program sends is taken and made into things also while the tab is not looked at. Its picture is got
 * ready when the tab has frames again, since three draws a scene once for each of them (see the warm
 * pass in ./scene).
 */
function nextFrame(): Promise<void> {
  return new Promise((resolve) => {
    let went = false;
    const go = (): void => {
      if (went) return;
      went = true;
      resolve();
    };
    requestAnimationFrame(go);
    setTimeout(go, 120);
  });
}

/**
 * Runs for as long as a program lives: once for each animation frame the gate is told of the frame (it
 * hands over at most one batch for each block between two of them), and each block that nobody is
 * inside does one piece of getting ready. The frame of the block the visitor is inside is told by
 * its own `update`, which has the visitor's place.
 */
async function pump(): Promise<void> {
  if (pumping) return;
  pumping = true;
  try {
    while (running.size > 0) {
      await nextFrame();
      if (!told && runtime) runtime.frame((frames += 1), null, new Float32Array(TICK.LENGTH));
      told = false;
      const all = [...running.values()];
      let warm: Running | null = null;
      if (!resting) {
        let nearest = Infinity;
        for (const one of all) {
          const distance = one.warmth();
          if (distance < nearest) [warm, nearest] = [one, distance];
        }
      }
      resting = false;
      for (const one of all) {
        if (one !== warm) {
          one.frame(false);
          continue;
        }
        const began = performance.now();
        one.frame(true);
        resting = performance.now() - began > HEAVY_WARM_MS;
      }
    }
  } finally {
    pumping = false;
  }
}

/**
 * The page's one runtime host. `backend` is what the page draws with, if the caller knows: programs
 * started from now on are told it. A mesh may be placed before anybody knows, which needs the gate
 * and no backend, so until somebody says otherwise it is the lesser one.
 */
function theRuntime(backend?: 'webgpu' | 'webgl2'): RuntimeHost {
  if (!runtime) {
    runtime = createRuntimeHost({ ...LIMITS }, backend ?? 'webgl2');
    runtime.onbatch = (batch: Batch) => running.get(batch.host)?.batch(batch);
    runtime.onended = (host: string, why: string, message: string) => running.get(host)?.ended(why, message);
    runtime.onoutside = (host: string, message: Answer) => running.get(host)?.outside(message);
    runtime.onplaced = (message: Placed) => placing.get(message.id)?.(message);
  }
  if (backend) runtime.backend = backend;
  return runtime;
}

const backendOf = (renderer: THREE.WebGPURenderer): 'webgpu' | 'webgl2' => ((renderer.backend as unknown as { isWebGPUBackend?: boolean }).isWebGPUBackend ? 'webgpu' : 'webgl2');

const line = (text: string): string => String(text).split('\n')[0].slice(0, LINE_CHARS);

/** What the gate holds a host's program to account for right now (./wire Held), or null if none runs. For the author's tools and the tests. */
export function heldFor(host: string): Held | null {
  return counted.get(host) ?? null;
}

/**
 * A program behind the wall, as `sandboxedProgram` gives it: the seam's `InteriorSource`, but that a program
 * with no inside fails its `create` with a `NoInside`. `stop` closes the sandbox and fails the `create` that
 * waits; on a program that is ready it does nothing (its interior's `dispose` ends it).
 *
 * `net` and `act` are the way down to the program (`RuntimeHost.net` and `.act` for this block's
 * host). They do nothing while no sandbox of this program runs.
 */
export interface SandboxedProgram extends InteriorSource {
  create(host: InteriorHost): Promise<Interior>;
  /** Hands the program a message of the other end of its block: `welcome`, `patch`, `event`, `things`, `past` or `offline`. The gate passes it down only if it is as the wire says. */
  net(down: NetDown): void;
  /** The visitor used the action `id`. The gate passes it down only for an action that is there, while the visitor is inside. */
  act(id: number): void;
  /** The number of the newest tick the program has answered (0 before the first): what is drawn of it now is what it made of that one. */
  answered(): number;
}

/**
 * What a program says that is not drawn, handed on as it passed the gate. A hook that throws is the
 * page's own fault: it is written to the console and the program goes on.
 */
export interface ProgramHooks {
  wallet?(request: WalletRequest): void;
  leaveWallet?(): void;
  /**
   * What the program sent to the other end of its block, in order. `json` is the data as JSON text
   * (empty: none), a stranger's text that the page never parses. `to` is 0 from a visitor's copy,
   * which speaks to its host alone.
   */
  sends(list: { name: string; json: string; to: number; epoch: number }[]): void;
  /** A change of the shared state. It comes from a host's copy only, so never from a program this page runs for a visit. */
  share(patch: { set: string; del: string[] }): void;
  /**
   * The actions the program declares, sent again when one changes, and the drops of those it took
   * back, in order. A drop names only actions this hook was told of. When the program is freed,
   * whatever is still there is dropped through this hook.
   */
  acts(items: (Act | ActDrop)[]): void;
  /** What the program declared of shared things, once, before its `init` is called. Never for a program that declares none. */
  declares?(said: Declare): void;
  /** What the program did with its things, in order, and in order with `sends`. */
  claims?(list: Claim[]): void;
  /**
   * What this copy says of its visitor and its things from now on: the body that goes with every packet
   * to the others who are in this block, and the number of the tick that it answers. Null for nothing.
   * Called for each answer that brings a body, once with null when there is none any more, and once
   * with null and tick 0 when the visitor leaves or the program is freed while it had one.
   */
  own?(tick: number, body: Uint8Array | null): void;
}

/** A place brought inside a box of this size, in the box's frame. A coordinate that is no number becomes `otherwise`. */
function intoBox(f: Float32Array, at: number, size: [number, number, number], otherwise: [number, number, number]): void {
  const [sizeX, sizeY, sizeZ] = size;
  const held = (value: number, low: number, high: number, other: number): number => (Number.isFinite(value) ? Math.min(high, Math.max(low, value)) : other);
  f[at] = held(f[at], -sizeX / 2, sizeX / 2, otherwise[0]);
  f[at + 1] = held(f[at + 1], 0, sizeY, otherwise[1]);
  f[at + 2] = held(f[at + 2], -sizeZ / 2, sizeZ / 2, otherwise[2]);
}

/** A rotation as it may go down: the quaternion at `at`, or no turn at all if one of its numbers is none. */
function turned(f: Float32Array, at: number): void {
  if (Number.isFinite(f[at]) && Number.isFinite(f[at + 1]) && Number.isFinite(f[at + 2]) && Number.isFinite(f[at + 3])) return;
  f[at] = 0;
  f[at + 1] = 0;
  f[at + 2] = 0;
  f[at + 3] = 1;
}

/**
 * Writes the other people into a tick: `records` is `PLAYER` records one after the other, in the
 * block's frame. Gives the tick's floats, which are `local` alone if nobody is taken. A record is
 * taken only if its number is one (1 to `MAX_NUMBER`), no record before it has that number, and its
 * feet are inside the box; its head and its hands are held at the wall, and a hand whose numbers are
 * none is not there. At most `MAX_PLAYERS` are taken.
 */
export function withPeople(local: Float32Array, records: Float32Array | null | undefined, size: [number, number, number]): Float32Array {
  if (!records || records.length < PLAYER.LENGTH) return local;
  const [sizeX, sizeY, sizeZ] = size;
  const most = Math.min(MAX_PLAYERS, Math.floor(records.length / PLAYER.LENGTH));
  const f = new Float32Array(TICK.OTHERS + 1 + most * PLAYER.LENGTH);
  f.set(local.subarray(0, TICK.LENGTH));
  const seen = new Set<number>();
  let count = 0;
  for (let n = 0; n < Math.floor(records.length / PLAYER.LENGTH) && count < most; n += 1) {
    const from = n * PLAYER.LENGTH;
    const id = records[from + PLAYER.ID];
    const x = records[from + PLAYER.POSITION];
    const y = records[from + PLAYER.POSITION + 1];
    const z = records[from + PLAYER.POSITION + 2];
    if (!Number.isInteger(id) || id < 1 || id > MAX_NUMBER || seen.has(id)) continue;
    // Nobody outside the box goes down. (A comparison with a number that is none is false.)
    if (!(Math.abs(x) <= sizeX / 2 && y >= 0 && y <= sizeY && Math.abs(z) <= sizeZ / 2)) continue;
    seen.add(id);
    const to = TICK.OTHERS + 1 + count * PLAYER.LENGTH;
    f.set(records.subarray(from, from + PLAYER.LENGTH), to);
    intoBox(f, to + PLAYER.HEAD, size, [x, y, z]);
    turned(f, to + PLAYER.HEAD_ROTATION);
    for (const hand of [to + PLAYER.LEFT, to + PLAYER.RIGHT]) {
      let there = f[hand + HAND.TRACKED] > 0.5;
      for (let k = 1; k < HAND.LENGTH; k += 1) if (!Number.isFinite(f[hand + k])) there = false;
      if (!there) {
        f.fill(0, hand, hand + HAND.LENGTH);
        continue;
      }
      f[hand + HAND.TRACKED] = 1;
      intoBox(f, hand + HAND.POSITION, size, [x, y, z]);
    }
    count += 1;
  }
  f[TICK.OTHERS] = count;
  return count === most ? f : f.slice(0, TICK.OTHERS + 1 + count * PLAYER.LENGTH);
}

/**
 * What came of a block's outside.
 *
 * - `drawn`: the program drew a mesh and it passed the rule. `placed` is the mesh to draw, in the
 *   frame of the block's corner; `raw` is the mesh as the program handed it over, for whoever keeps
 *   it for the next visit (it goes through `place` again then, and is never drawn as it is).
 * - `none`: the program's main file exports no `outside`. The block is the plain box.
 * - `refused`: the program drew a mesh and the rule refused it. `code` is the rule's fixed name for
 *   why (`mesh-outside` and its kin, or `no-box`: see `Refused` in ./wire) and `message` its sentence.
 * - `failed`: there is no mesh to judge, and `by` says who found that.
 *   - `by: 'program'`: the runtime inside the sandbox said so, in the answer of the phase. `kind`
 *     is the failure kind it named (`threw`, `async`, `syntax`, `no-program`, a code of the writer
 *     and so on). It is a stranger's word like `message`: text to show, and nothing the page found.
 *     A program can make it say anything, also one of the three words below.
 *   - `by: 'page'`: the page found it, and `kind` is one of three words only this file writes.
 *     `clock`: the gate ended the sandbox because no answer came in the time an outside has.
 *     `ended`: the sandbox was ended for another cause or given up before it answered, or the gate
 *     failed or did not answer (also for `place`, and for a mesh that could not be handed to the
 *     gate). `skipped`: it was never started: the crash guard skips the owner for now, or the
 *     block's program runs already.
 */
export type Outside =
  | { state: 'drawn'; raw: RawMesh; placed: PlacedMesh }
  | { state: 'none' }
  | { state: 'refused'; code: string; message: string }
  | { state: 'failed'; by: 'program'; kind: string; message: string; at?: string }
  | { state: 'failed'; by: 'page'; kind: 'clock' | 'ended' | 'skipped'; message: string };

/**
 * A program to start: its `files`, the `name` of its version (the manifest's name, 32 bytes, which
 * starts the numbers its `outside` is given in place of chance), the peer that hosts the block, the
 * identity the block belongs to, and the block's box in metres along x, y, z. The sandbox is kept by
 * `host` and the crash guard keeps its mark by `owner`. A mesh is held to the box only if its sides
 * are whole metres, as a version's manifest declares them.
 */
export interface ProgramStart { files: ProgramFiles; name: Uint8Array; host: string; owner: string; size: [number, number, number] }

/** How a program is run behind the wall, beyond what it is. More may be added without another change of the call. */
export interface ProgramOptions {
  /** Whether the outside phase is run first: the program's `outside` is called before its `init`. */
  outside: boolean;
  /**
   * Hears what came of the outside phase, once for each `create`, before that `create` settles: also
   * when the guard skips the owner (`failed` by the page, `skipped`) and when the program is given
   * up with `stop` or ended before it answered (`failed` by the page, `ended` or `clock`). Never
   * called when `outside` is false, nor for a `create` that is refused at once because the block's
   * program runs already. An outside that failed or was refused does not stop the inside.
   */
  onOutside(outside: Outside): void;
  /** What the program says that is not drawn (see `ProgramHooks`). */
  hooks: ProgramHooks;
  /**
   * Asked once for each tick for the other people inside this block's box, as `PLAYER` records one
   * after the other in the block's frame (./wire); without it a program is told of nobody. What it
   * gives is held to the box here (`withPeople`). It is handed the tick's number (`SandboxedProgram.answered`).
   */
  people?: (tick: number) => Float32Array | null;
  /** Asked once for each tick, after `people`, for what the other copies said since the last (`Near` in ./wire); without it a program hears nothing of their things. Null for nothing. */
  near?: (tick: number) => Near[] | null;
}

/**
 * Why `create` failed for a program that is none of the page's trouble: its main file exports no
 * `init`, so the block has no inside. Whether a program has an inside is the program's own word (the
 * runtime inside its sandbox says so), and a program that says it has none is taken at it.
 */
export class NoInside extends Error {}

/** The answer of the gate as an `Outside`. A failure in it is the sandbox's own word for why there is no mesh. */
function outsideOf(message: Answer): Outside {
  if (message.raw && message.placed) return { state: 'drawn', raw: message.raw, placed: message.placed };
  if (message.refused) return { state: 'refused', code: message.refused.code, message: message.refused.message };
  if (message.failed) {
    const { kind, message: why, file, line, column } = message.failed;
    const at = file && [file, line, line && column].filter(Boolean).join(':');
    return { state: 'failed', by: 'program', kind, message: why, ...(at ? { at } : {}) };
  }
  return { state: 'none' };
}

/** What the page itself found of an outside that gave no answer: one of its three words, and a sentence. */
const pageFailed = (kind: 'clock' | 'ended' | 'skipped', message: string): Outside => ({ state: 'failed', by: 'page', kind, message });

/** The outside of a sandbox that was ended before it answered: `clock` as the gate said it, else `ended`. */
const endedOutside = (why: string, message: string): Outside => pageFailed(why === 'clock' ? 'clock' : 'ended', message);

/** A failure of a program's runtime as the console shows it, with its place if it names one. */
const failureLine = (failed: Failure): string => `${failed.kind}: ${failed.message}${failed.file ? ` (${failed.file}:${failed.line ?? 0}:${failed.column ?? 0})` : ''}`;

/** Why `create` fails for a failure that came up before the program's `init` had returned. */
const startFailure = (failed: Failure): Error => (failed.kind === 'no-init' ? new NoInside('its program has no inside: its main file exports no function init') : new Error(`its program failed as it started: ${line(failed.message)}`));

/** A program's files as a sandbox takes them: their buffers are moved into it, and the caller may ask for this program again. */
const copied = (files: ProgramFiles): ProgramFiles => ({ main: files.main, files: files.files.map(([path, bytes]: [string, Uint8Array]): [string, Uint8Array] => [path, bytes.slice()]) });

/**
 * Runs a program's outside phase alone: its files are loaded, its `outside` is called once, and the
 * sandbox is closed on the answer. `init` is never called. Resolves to what came of it and whether
 * the program has an inside (its main file exports `init`), which is false whenever the phase did
 * not get as far as knowing. Never rejects: whatever goes wrong is an `Outside` of state `failed`.
 * Always settles and always closes its sandbox: if the gate neither answers nor ends the sandbox
 * within `OUTSIDE_WAIT_MS`, the outside has `failed` by the page, as `ended`.
 *
 * `backend` is what the page draws with. An outside is not told it; it is asked for because the
 * page's one runtime may be made by this call.
 */
export function runOutside(start: ProgramStart, backend: 'webgpu' | 'webgl2'): Promise<{ outside: Outside; inside: boolean }> {
  const { host, owner, size } = start;
  return new Promise((resolve) => {
    const failed = (kind: 'ended' | 'skipped', message: string): void => resolve({ outside: pageFailed(kind, message), inside: false });
    if (running.has(host)) return failed('skipped', 'this block’s program is running already');
    const dev = import.meta.env.DEV;
    const name = `block ${owner.slice(0, 8)}`;
    let sandbox: RuntimeHost;
    try {
      sandbox = theRuntime(backend);
    } catch (error) {
      return failed('ended', `the sandbox could not be made: ${line(String(error))}`);
    }
    let over = false;
    let clock: ReturnType<typeof setTimeout> | undefined;
    const finish = (outside: Outside, inside: boolean): void => {
      if (over) return;
      over = true;
      clearTimeout(clock);
      running.delete(host);
      counted.delete(host);
      sandbox.close(host);
      resolve({ outside, inside });
    };
    running.set(host, {
      batch(batch) {
        // A sandbox that was opened for its outside alone has no inside to be made: what it sends of one all the same is let go here.
        for (const item of batch.items) if (item.k === 'tex') item.bitmap?.close();
        if (dev) {
          for (const log of batch.logs) (log.level === 2 ? console.error : log.level === 1 ? console.warn : console.log)(`${name}: ${log.text}`);
          for (const one of batch.reports) console.warn(`${name}: ${one.kind}${one.about ? ` (${one.about})` : ''}: ${one.message}`);
          for (const one of batch.fails) console.error(`${name}: ${failureLine(one)}`);
        }
      },
      ended(why, message) {
        finish(endedOutside(why, message), false);
      },
      frame() {},
      warmth: () => Infinity,
      outside(message) {
        if (dev && message.failed) console.error(`${name}: its outside: ${failureLine(message.failed)}`);
        finish(outsideOf(message), message.inside);
      },
    });
    let opened = false;
    try {
      opened = sandbox.open(host, owner, copied(start.files), size, { outside: true, init: false, name: start.name });
    } catch (error) {
      return finish(pageFailed('ended', `the sandbox could not be made: ${line(String(error))}`), false);
    }
    if (!opened) return finish(pageFailed('skipped', 'its program is skipped for now: it ended a tab not long ago, or another tab is still getting it ready'), false);
    // The gate ends a sandbox that does not answer. This clock is for a gate that says nothing either.
    clock = setTimeout(() => finish(pageFailed('ended', `the gate neither answered nor ended the sandbox within ${OUTSIDE_WAIT_MS} ms`), false), OUTSIDE_WAIT_MS);
    void pump();
  });
}

/**
 * Has the page's runtime keep one sandbox started ahead of need, so that the next block's program starts
 * without waiting for the sandbox's own script to be evaluated (THE SPARE, ./sandboxes.ts). No code of
 * anybody's runs in it until a program is started.
 */
export function spare(): void {
  theRuntime().spare();
}

/**
 * Holds a raw mesh to the rule of a block's outside again, for a box of this `size`: the mesh a
 * program handed over on an earlier visit (`raw` of an `Outside` that was `drawn`), kept by whoever
 * keeps such things. The check is made in the gate, by the same rule and with the same limits as for
 * a mesh that has just come out of a sandbox. No sandbox is started and no code of anybody's runs.
 * `raw` is copied to the gate and stays the caller's. Never rejects and always settles: `drawn` with
 * the caller's `raw` and the placed mesh, `refused`, or `failed` by the page with the kind `ended`:
 * the gate failed before it answered, it did not answer within `PLACE_WAIT_MS`, or what was handed
 * in could not be copied to it at all (a buffer that was moved away, a thing that is no data).
 */
export function place(raw: RawMesh, size: [number, number, number]): Promise<Outside> {
  return new Promise((resolve) => {
    const id = (placings += 1);
    let clock: ReturnType<typeof setTimeout> | undefined;
    /** Settles once, and keeps nothing of this mesh afterwards. */
    const settle = (outside: Outside): void => {
      if (!placing.delete(id)) return;
      clearTimeout(clock);
      resolve(outside);
    };
    placing.set(id, (message) => {
      if (message.placed) settle({ state: 'drawn', raw, placed: message.placed });
      else if (message.refused) settle({ state: 'refused', code: message.refused.code, message: message.refused.message });
      else settle(pageFailed('ended', 'the gate failed before it had judged the mesh'));
    });
    try {
      theRuntime().place(id, raw, size);
    } catch (error) {
      return settle(pageFailed('ended', `the mesh could not be handed to the gate: ${line(String(error))}`));
    }
    clock = setTimeout(() => settle(pageFailed('ended', `the gate did not judge the mesh within ${PLACE_WAIT_MS} ms`)), PLACE_WAIT_MS);
  });
}

/**
 * A program that runs behind the wall, as the seam takes one (`InteriorSource` in ../systems/ClientInteriors). The
 * interior's frame is the box's (`start.size`).
 *
 * `create` resolves once the program's `init` has returned, everything it sent is made and has been
 * through the warm pass. It fails, with an Error that says why, when `init` throws, when the guard
 * skips the owner for now, when the sandbox is ended for cause, when `init` has not returned after a
 * minute, and when the program goes on changing what it shows so that its picture is never ready
 * (`restless` in ./scene). It fails with a `NoInside` when the program loaded and its main file
 * exports no `init`: such a block has no inside, which is no mistake.
 *
 * With `options.outside` the outside phase runs first, and `options.onOutside` hears what came of
 * it before `create` settles: also when the sandbox is ended or given up before it answered, as an
 * `Outside` of state `failed`.
 *
 * WHICH FAILURE STOPS THE INSIDE is one rule, whether the outside was asked for or not. A failure
 * of the outside phase itself (its `outside` threw, the rule refused its mesh) never does: it comes
 * in the answer of the phase and `init` follows. Any other failure that comes up before `init` has
 * returned does: the program did not load, `init` threw, or something of the program threw where
 * nobody caught it (a timer of the top level, say). While the outside is awaited such a failure is
 * held, so that the outside is heard as it truly came, and `create` fails with it right after.
 */
export function sandboxedProgram(start: ProgramStart, options: ProgramOptions): SandboxedProgram {
  const { files, host, owner, size } = start;
  const { hooks, people, near } = options;
  const [sizeX, sizeY, sizeZ] = size;
  /** Gives up the `create` that waits, if one does. */
  let giveUp: (() => void) | null = null;
  /** The way down to the sandbox that runs, while one does. */
  let way: { net(down: NetDown): void; act(id: number): void } | null = null;
  let answered = 0;
  return {
    answered: () => answered,
    stop() {
      giveUp?.();
    },
    net(down) {
      way?.net(down);
    },
    act(id) {
      way?.act(id);
    },
    create(page: InteriorHost): Promise<Interior> {
      if (running.has(host)) return Promise.reject(new Error('this block’s program is running already'));
      const { renderer } = page;
      const sandbox = theRuntime(backendOf(renderer));
      const dev = import.meta.env.DEV;
      const name = `block ${owner.slice(0, 8)}`;

      /** What the page refused or could not do: down to the program for its author's tools, and to the console here. */
      const report = (kind: ReportKind, about: number, message: string): void => {
        if (dev) console.warn(`${name}: ${kind}${about ? ` (${about})` : ''}: ${message}`);
        if (alive) sandbox.report(host, kind, about, message);
      };

      let alive = true;
      let entered = false;
      let built = false;
      let ready = false;
      /** True once the sandbox was opened: only then is there one to close. */
      let opened = false;
      /** Why the sandbox is no more, once it is not. */
      let ended: Error | null = null;
      let settle: { resolve(interior: Interior): void; reject(error: Error): void } | null = null;
      const startedAt = performance.now();
      /** True while the outside phase was asked for and `onOutside` has not heard of it. */
      let awaited = options.outside === true;
      /** The first failure that came up while the outside phase was awaited. It is not the outside's own, which comes in the answer: it stops the inside once the outside is heard. */
      let early: Failure | null = null;

      const scene = createInteriorScene(renderer, report, page.spare, page.onPipelines, page.street);
      // What the program shows on its panels is kept apart from the scene, for the page to draw while the visitor is inside.
      const panels = new PanelBook();
      const other = (item: Item): void => {
        if (item.k === 'panel' || item.k === 'panelset' || (item.k === 'drop' && item.what === 'panel')) panels.apply(item);
        else scene.other(item);
      };
      const mirror = createMirror({ buildMaterial, buildUniform, special: scene.special, other, report });
      scene.attach(mirror);

      // The interior is got ready from where a visitor comes in: the middle of the +Z wall, looking in.
      const from = new THREE.PerspectiveCamera();
      from.position.set(0, Math.min(EYE_HEIGHT, sizeY / 2), sizeZ / 2);
      from.updateMatrixWorld(true);
      const lens = (): void => {
        const { camera } = page;
        if (from.fov === camera.fov && from.aspect === camera.aspect && from.near === camera.near && from.far === camera.far) return;
        from.fov = camera.fov;
        from.aspect = camera.aspect;
        from.near = camera.near;
        from.far = camera.far;
        from.updateProjectionMatrix();
      };

      /** The actions that the program declared and has not taken back, as the hooks were told of them. */
      const actions = new Set<number>();
      /** Calls a hook. One that throws is the page's own fault and stops nothing. */
      const hooked = (call: () => void): void => {
        try {
          call();
        } catch (error) {
          console.error(`${name}: a hook of its program threw`, error);
        }
      };

      /** Whether the last `own` the hook heard was a body. */
      let speaks = false;
      const saying = (tick: number, body: Uint8Array | null): void => {
        if (!body && !speaks) return;
        speaks = body !== null;
        hooked(() => hooks.own?.(tick, body));
      };

      /** Closes the sandbox and frees everything. Safe to call twice. */
      const free = (): void => {
        if (!alive) return;
        alive = false;
        way = null;
        hooks.leaveWallet?.();
        if (actions.size > 0) {
          const ids = [...actions];
          actions.clear();
          hooked(() => hooks.acts([{ k: 'drop', what: 'act', ids }]));
        }
        saying(0, null);
        if (entered) {
          entered = false;
          try {
            scene.leave();
          } catch (error) {
            console.error(`${name}: failed as the visitor left`, error);
          }
        }
        running.delete(host);
        counted.delete(host);
        if (opened) sandbox.close(host);
        scene.dispose();
        mirror.dispose();
      };

      /** Tells `onOutside` what came of the outside phase, once. */
      const answer = (outside: Outside): void => {
        if (!awaited) return;
        awaited = false;
        hooked(() => options.onOutside(outside));
      };

      const fail = (error: Error): void => {
        // Whoever asked for the outside hears of it before `create` settles, also when it never answered.
        answer(pageFailed('ended', error.message));
        ended ??= error;
        // Before the interior is handed over, nobody else would free it.
        if (!ready) free();
        settle?.reject(error);
        settle = null;
        giveUp = null;
      };
      giveUp = () => fail(new Error('its program was given up before it was ready'));

      // The tick's floats, and what they are made from.
      const head = new THREE.Vector3();
      const turn = new THREE.Quaternion();
      const scale = new THREE.Vector3();
      const feet = new THREE.Vector3();
      const last = new THREE.Vector3();
      const low = new THREE.Vector3(-sizeX / 2, 0, -sizeZ / 2);
      const high = new THREE.Vector3(sizeX / 2, sizeY, sizeZ / 2);
      let moved = false;
      /** True when the program sent something since the last unit of getting its picture ready: `scene.warm` is as that unit found it. */
      let fresh = true;
      const needsWarming = (): boolean => fresh || !scene.warm;
      const standing = new THREE.Vector3();

      // Control: what the page gives, and what the newest answer of this visit asked, read into `wish`.
      let given: Given = NOTHING;
      const wish: Asked = { player: { position: [0, 0, 0], yaw: 0 }, view: { position: [0, 0, 0], rotation: [0, 0, 0, 1], fov: 50 } };
      let asked: Asked | null = null;
      /** The door the program asked its visitor to leave by since the page last looked, -1 for the one they came in by. */
      let leaveBy: number | null = null;
      /** What the program asked to add to its visitor's speed since the page last looked, added up, or null. */
      let push: [number, number, number] | null = null;
      /** How long no tick was answered, in milliseconds of the page's frames. */
      let quiet = 0;
      /** The number of the page's frame this visit began after: an answer to an older tick is of the visit before. */
      let since = 0;
      const freshControl = (): void => {
        given = NOTHING;
        asked = null;
        quiet = 0;
        since = frames;
      };

      /** What the next tick says of panels, as the page last said it. */
      let panelTick: PanelTick | null = null;

      const interior: Interior = {
        panels,
        panelAt: (id) => mirror.panel(id),
        pointer(id, h, type) {
          if (alive && entered) sandbox.pointer(host, id, h, type);
        },
        ui(tick) {
          panelTick = tick;
        },
        // The scene's own THREE.Scene: the mirror's root hangs in it since `attach`.
        scene: mirror.root.parent as THREE.Scene,
        people: scene.people,
        known: scene.known,
        get flies() {
          return scene.flies;
        },
        get walls() {
          return scene.walls;
        },
        get doors() {
          return scene.doors;
        },
        leaving() {
          const door = leaveBy;
          leaveBy = null;
          return alive && entered && !ended ? door : null;
        },

        solids: mirror.solids,
        get solidsVersion() {
          return mirror.solidsVersion;
        },
        pushed() {
          const asked = push;
          push = null;
          return alive && entered && !ended ? asked : null;
        },

        update(_time, delta) {
          // A sandbox that was ended has no program to go on with: the page takes the visitor back to the world.
          if (ended) throw ended;
          if (!alive || !entered) return;
          page.eye.updateWorldMatrix(true, false);
          page.eye.matrixWorld.decompose(head, turn, scale);
          // Nothing outside the box goes down.
          head.clamp(low, high);
          feet.copy(page.feet).clamp(low, high);
          const seconds = Math.min(0.1, Math.max(0, Number.isFinite(delta) ? delta : 0));
          const f = new Float32Array(TICK.LENGTH);
          f[TICK.TIME] = (performance.now() - startedAt) / 1000;
          f[TICK.DELTA] = seconds;
          feet.toArray(f, TICK.FEET);
          if (moved && seconds > 0) {
            f[TICK.VELOCITY] = (feet.x - last.x) / seconds;
            f[TICK.VELOCITY + 1] = (feet.y - last.y) / seconds;
            f[TICK.VELOCITY + 2] = (feet.z - last.z) / seconds;
          }
          last.copy(feet);
          moved = true;
          head.toArray(f, TICK.HEAD);
          turn.toArray(f, TICK.HEAD_ROTATION);
          // The page tracks no hands: both stay at 0, which says that they are not there.
          writeGiven(f, given);
          quiet += Math.min(QUIET_FRAME_MS, seconds * 1000);
          told = true;
          frames += 1;
          sandbox.frame(frames, host, people ? withPeople(f, people(frames), size) : f, near?.(frames) ?? undefined, panelTick ?? undefined);
        },

        render() {
          return scene.render(page.camera);
        },

        windows: () => scene.windows(),

        overlay(map) {
          scene.overlay(map);
        },

        resize(width, height, pixelRatio) {
          scene.resize(width, height, pixelRatio);
        },

        enter() {
          if (!alive || entered) return;
          entered = true;
          moved = false;
          leaveBy = null;
          push = null;
          freshControl();
          scene.enter();
          sandbox.enter(host);
        },

        leave() {
          if (!alive || !entered) return;
          entered = false;
          push = null;
          freshControl();
          saying(0, null);
          scene.leave();
          hooks.leaveWallet?.();
          sandbox.leave(host);
        },

        give(now) {
          given = { held: now.held, move: [now.move[0], now.move[1]], keys: new Set(now.keys), grounded: now.grounded };
        },

        asked: () => (alive && entered && !ended ? asked : null),

        silent: () => quiet >= CONTROL_SILENCE_MS,

        dispose: free,
      };

      running.set(host, {
        batch(batch) {
          if (!alive) return;
          counted.set(host, batch.held);
          fresh = true;
          if (batch.tick > 0) answered = batch.tick;
          if (entered && batch.tick > since) {
            quiet = 0;
            asked = batch.ctl ? readAsked(batch.ctl, wish) : null;
            saying(batch.tick, batch.own);
          }
          // Actions are no things of the scene: they are taken out before the mirror sees the batch. Nor are leaving and pushes, which wait for the page.
          let items = batch.items;
          if (items.some((item) => item.k === 'leave' || item.k === 'push')) {
            for (const item of items) {
              if (item.k === 'leave' && entered) leaveBy = item.door;
              if (item.k === 'push' && entered) push = push ? [push[0] + item.v[0], push[1] + item.v[1], push[2] + item.v[2]] : [item.v[0], item.v[1], item.v[2]];
            }
            items = items.filter((item) => item.k !== 'leave' && item.k !== 'push');
          }
          if (items.some((item) => item.k === 'act' || (item.k === 'drop' && item.what === 'act'))) {
            const acts: (Act | ActDrop)[] = [];
            items = [];
            for (const item of batch.items) {
              if (item.k === 'leave' || item.k === 'push') continue;
              if (item.k === 'act') {
                actions.add(item.id);
                acts.push(item);
              } else if (item.k === 'drop' && item.what === 'act') {
                // An action declared and taken back between two frames was never handed on, and its drop names nothing the hook knows.
                const ids = item.ids.filter((id) => actions.delete(id));
                if (ids.length > 0) acts.push({ k: 'drop', what: 'act', ids });
              } else items.push(item);
            }
            if (acts.length > 0) hooked(() => hooks.acts(acts));
          }
          // What the program said to the other end, in the order it said it: each run of sends, and of claims, as one list.
          let sends: { name: string; json: string; to: number; epoch: number }[] = [];
          let claims: Claim[] = [];
          const runs = (): void => {
            const [said, made] = [sends, claims];
            sends = [];
            claims = [];
            if (said.length > 0) hooked(() => hooks.sends(said));
            if (made.length > 0) hooked(() => hooks.claims?.(made));
          };
          for (const one of batch.out) {
            if ((one.t === 'send' ? claims : sends).length > 0) runs();
            if (one.t === 'send') sends.push({ name: one.name, json: one.json, to: one.to, epoch: one.epoch });
            else if (one.t === 'claim') claims.push(one);
            else {
              runs();
              if (one.t === 'wallet' && entered) {
                if (hooks.wallet) hooks.wallet(one);
                else sandbox.net(host, { t: 'walletResult', id: one.id, result: '', error: 'Wallet unavailable in preview.', address: '', chainId: 0 });
              } else if (one.t === 'share') hooked(() => hooks.share({ set: one.set, del: one.del }));
              else if (one.t === 'declare') hooked(() => hooks.declares?.(one));
            }
          }
          runs();
          // Made in the order sent: the things, then where they stand.
          try {
            if (items.length > 0) mirror.apply(items);
            if (batch.state) mirror.applyState(batch.state);
          } catch (error) {
            // What passed the gate is to be makeable: this is a fault of the page's own.
            console.error(`${name}: the page could not make what its program sent`, error);
          }
          if (dev) {
            for (const log of batch.logs) (log.level === 2 ? console.error : log.level === 1 ? console.warn : console.log)(`${name}: ${log.text}`);
            for (const one of batch.reports) console.warn(`${name}: ${one.kind}${one.about ? ` (${one.about})` : ''}: ${one.message}`);
            for (const one of batch.fails) console.error(`${name}: ${failureLine(one)}`);
          }
          const failed = batch.fails[0];
          if (failed && !built && !batch.built) {
            // While the outside is awaited the program is not given up yet: its outside is heard first (see `outside` below).
            if (awaited) early ??= failed;
            else {
              fail(startFailure(failed));
              return;
            }
          }
          if (batch.built && !built) {
            built = true;
            // From here on the picture is to come to rest (see `restless`).
            scene.started();
          }
          const said = failed ? `failed: ${line(failed.message)}` : batch.logs.length > 0 ? line(batch.logs[batch.logs.length - 1].text) : '';
          if (!ready) page.report(said || (built ? 'getting the picture ready' : `modelling, ${batch.held.objects} things`));
        },

        ended(why, message) {
          if (dev) console.error(`${name}: its sandbox was ended (${why}): ${message}`);
          answer(endedOutside(why, message));
          fail(new Error(`its program was ended (${why}): ${line(message)}`));
        },

        outside(message) {
          if (!alive || !awaited) return;
          if (dev && message.failed) console.error(`${name}: its outside: ${failureLine(message.failed)}`);
          answer(outsideOf(message));
          const before = early;
          early = null;
          // A failure that was not the outside's came up while it was awaited: it stops the inside, as at any start.
          if (before) fail(startFailure(before));
          // No inside follows: because the program did not load or is none, or because it has no init.
          else if (!message.inside) fail(message.failed ? new Error(`its program failed as it started: ${line(message.failed.message)}`) : new NoInside('its program has no inside: its main file exports no function init'));
        },

        warmth() {
          if (!alive || entered || !needsWarming() || page.canWarm?.() === false) return Infinity;
          return standing.copy(page.feet).clamp(low, high).distanceTo(page.feet);
        },

        frame(warm) {
          if (!alive) return;
          if (!built && performance.now() - startedAt > START_SECONDS * 1000) {
            fail(new Error(`its program was not ready after ${START_SECONDS} seconds`));
            return;
          }
          // Inside, the picture itself lets what is new join, one material a frame (see ./scene).
          if (entered || page.canWarm?.() === false) return;
          // One that is warm still looks every frame, which costs next to nothing: last steps it put off may be due by now.
          if (!warm && needsWarming()) return;
          lens();
          fresh = false;
          try {
            scene.warmStep(from);
            if (built && !ready) page.onWarm?.(scene.warmProgress);
          } catch (error) {
            fail(error instanceof Error ? error : new Error(String(error)));
            return;
          }
          if (!ready && built && scene.warm) {
            ready = true;
            giveUp = null;
            page.report('ready');
            settle?.resolve(interior);
            settle = null;
          } else if (!ready && scene.restless) {
            fail(new Error('its picture was never ready: its program keeps changing its lights, its fog, its environment or its things'));
          }
        },
      });

      return new Promise<Interior>((resolve, reject) => {
        settle = { resolve, reject };
        page.report('starting');
        try {
          // The files' buffers are moved into the sandbox, and the page may ask for this program again.
          opened = sandbox.open(host, owner, copied(files), size, { outside: options.outside === true, init: true, name: start.name });
        } catch (error) {
          fail(error instanceof Error ? error : new Error(String(error)));
          return;
        }
        if (!opened) {
          const why = 'its program is skipped for now: it ended a tab not long ago, or another tab is still getting it ready';
          answer(pageFailed('skipped', why));
          fail(new Error(why));
          return;
        }
        way = {
          net: (down) => {
            if (alive) sandbox.net(host, down);
          },
          act: (id) => {
            if (alive) sandbox.act(host, id);
          },
        };
        void pump();
      });
    },
  };
}
