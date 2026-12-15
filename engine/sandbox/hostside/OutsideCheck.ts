// The check a block's host makes of a program before it serves it: the program's outside, drawn once.
//
// What a block looks like from the street is one mesh that its program draws (`outside(mesh, block)`
// in its main file). Every visitor draws it for themselves and holds the mesh to one rule
// (`mv_mesh::place`): the counts that exist, nothing outside the block's box. A host that served a
// program whose outside fails or breaks the rule would serve a block nobody can see, so it draws the
// outside once itself, by the same texts a visitor's sandbox runs, and serves only what passed.
//
// Drawing is running a stranger's code, on the machine that holds the host's key. So the check is
// made exactly as the host half of a program is run (./HostProgram.ts): in a child process under
// Node's permission model with nothing allowed, with the names taken away (./child.mjs), behind the
// gate's thread (./gate-thread.ts), held through ./ChildRun.ts so that it outlives neither this check
// nor this process. Nothing weaker stands beside it: there is no other way a host runs a line of a
// program. What crosses back is bytes on the child's output, and not one of them is believed: the
// gate holds the answer's shape and the bytes to the counts, and the rule, which is in this process
// and never in the child, judges the mesh with a host's limits (less slack outside the box than a
// visitor allows, so that whatever passed here passes there).
//
// ONE CHECK is one child, started for it and killed when it has answered or its time is up:
//
// 1. The child is started and written the runtime's texts and the program's files. It prepares
//    itself and says that it is ready. It has `readyMs` for that, and no line of the program runs.
// 2. It is told to go, and from that moment the program has the rule's time for a host
//    (`hostOutsideMs` of ../../wasm/mv_mesh_web, 500 ms) to load every file and to return from
//    `outside`. Code at the top level of a file runs in that time too.
// 3. The answer is one of four (`OutsideVerdict`): the mesh was drawn and passed the rule; the main
//    file exports no `outside` (and an `init`, so it is a program); the mesh broke the rule; or there
//    is no mesh because the program failed.
//
// WHAT COUNTS AS THE PROGRAM'S FAILURE. Everything that ends the child after it was told to go: no
// answer in time (`clock`), more memory than a child may hold (`memory`), and a child that ended by
// itself, wrote what is no line of the channel or wrote too much (`ended`). A program that does any
// of these is not served, and asking again would give the same.
//
// WHAT IS NO VERDICT. A check that could not be made says nothing about the program: the child could
// not be started or was not ready in time, the rule could not be loaded, the gate's thread failed,
// the check was stopped. `done` then fails with a `CheckUnmade`, and whoever asked asks again later.
// A host serves nothing on the strength of a check that was not made.
//
// ONLY WHERE A CHILD'S MEMORY CAN BE READ, which is where the system has `/proc` (Linux). Elsewhere no
// child is started (./gate-thread.ts says why), so every check is unmade and a host serves no folder.

import { ChildRun } from './ChildRun';
import type { EndedWhy, Failed } from './messages';

/** A program to check: its files by path, the path of its main file, the block's box along x, y, z in whole metres, and the name of this version of it (the manifest's name, 32 bytes). */
export interface OutsideProgram {
  main: string;
  files: [string, Uint8Array][];
  size: [number, number, number];
  name: Uint8Array;
}

/**
 * What a check found.
 *
 * - `drawn`: `outside` drew a mesh and the rule passed it. `vertices` and `triangles` are its counts,
 *   `raw` its bytes as the program's writer finished them, and `reach` how far the rule found it to
 *   reach: the lowest corner of the box around its vertices and the highest, six numbers in metres
 *   from the block's corner.
 * - `none`: the main file exports no `outside`. The block has no look from the street.
 * - `refused`: a mesh was drawn and broke the rule. `code` is the rule's fixed name for what it broke
 *   (`mesh-outside`, `mesh-vertices`, ...) and `message` one sentence that says where and by how much.
 * - `failed`: there is no mesh because the program failed. `kind` is a failure kind of the contract
 *   (../../program.d.ts): in the runtime's words, or one of the three this check says itself, `clock`,
 *   `memory` and `ended` (the top of this file). `file`, `line` and `column` are the place in the
 *   program's files, where one is known.
 */
export type OutsideVerdict =
  | { is: 'drawn'; vertices: number; triangles: number; raw: Uint8Array; reach: number[] }
  | { is: 'none' }
  | { is: 'refused'; code: string; message: string }
  | ({ is: 'failed' } & Failed);

/** A check that was made: its verdict, whether the main file exports an `init`, how long the program took from being told to go until its answer was whole, and what it logged meanwhile. */
export interface OutsideResult {
  verdict: OutsideVerdict;
  inside: boolean;
  ms: number;
  /** At most `MAX_LOG_LINES` lines: 0 a log, 1 a warning, 2 an error. A stranger's text, cut by the gate. */
  log: [level: number, text: string][];
}

/** A check that could not be made. It says nothing about the program. */
export class CheckUnmade extends Error {
  override name = 'CheckUnmade';
}

/**
 * For tests: other times, a text that stands in for ./child.mjs, a folder that stands in for `/proc`,
 * and somebody to hear what the program sent to the visitors' copies while it was checked, which a
 * check hands to nobody.
 */
export interface OutsideSettings {
  /** The milliseconds the program has. Without it, the rule's own number for a host. */
  outsideMs?: number;
  readyMs?: number;
  texts?: { child?: string };
  proc?: string;
  sent?: (name: string, json: string) => void;
}

/**
 * The kind of failure a check says of a child that was ended after it was told to go, by why it was
 * ended (`EndedWhy`). These three kinds are the check's own words; every other kind is the runtime's.
 * The contract lists them (`FailureKind` of ../../program.d.ts), and engine/tests/contract.test.mjs
 * holds the two against each other.
 */
export const ENDED_KINDS: Readonly<Record<EndedWhy, 'clock' | 'memory' | 'ended'>> = {
  clock: 'clock',
  memory: 'memory',
  protocol: 'ended',
  flood: 'ended',
  time: 'ended',
  exit: 'ended',
};

/** How long the child of a check has from its start until it says that it is ready, in milliseconds. A loaded machine takes a second or two. */
export const READY_MS = 20_000;
/** The most lines of a program's log that a check keeps. */
export const MAX_LOG_LINES = 100;
/** Where the system tells of its processes, a child's memory among it. */
const PROC = '/proc';

/** A check that runs: its result once it is made, a way to end it now, and its child's process id (0 until it has one). */
export interface RunningCheck {
  done: Promise<OutsideResult>;
  /** Kills the child. `done` fails with a `CheckUnmade`, unless it was settled before. */
  stop(): void;
  readonly pid: number;
}

/** Starts one check of one program. The files' bytes are copied for the child, and stay the caller's. */
export function checkOutside(program: OutsideProgram, settings: OutsideSettings = {}): RunningCheck {
  const log: [number, string][] = [];
  let settle: (result: OutsideResult) => void = () => {};
  let refuse: (error: Error) => void = () => {};
  const done = new Promise<OutsideResult>((resolve, reject) => {
    settle = resolve;
    refuse = reject;
  });
  const run = new ChildRun({
    job: 'outside', main: program.main, files: program.files, size: program.size, seed: new Uint8Array(0), name: program.name,
    builtMs: 0, tickMs: 0, readyMs: settings.readyMs ?? READY_MS, outsideMs: settings.outsideMs ?? 0,
    texts: settings.texts ?? {}, proc: settings.proc ?? PROC,
  }, {
    heard(message) {
      if (message.t === 'batch') {
        for (const line of message.logs) if (log.length < MAX_LOG_LINES) log.push(line);
        for (const one of message.out) if (one.t === 'send') settings.sent?.(one.name, one.json);
        return;
      }
      // An answer and an end are each the last word: the child is killed whether or not it was already.
      run.stop();
      if (message.t === 'ended') {
        if (!message.begun) return refuse(new CheckUnmade(message.message));
        return settle({ verdict: { is: 'failed', kind: ENDED_KINDS[message.why], message: message.message }, inside: false, ms: 0, log });
      }
      const verdict: OutsideVerdict = message.failed
        ? { is: 'failed', ...message.failed }
        : message.refused
          ? { is: 'refused', code: message.refused.code, message: message.refused.message }
          : message.mesh
            ? { is: 'drawn', vertices: message.mesh.vertices, triangles: message.mesh.triangles, raw: message.mesh.raw, reach: message.mesh.reach }
            : { is: 'none' };
      settle({ verdict, inside: message.inside, ms: message.ms, log });
    },
    failed(message) {
      refuse(new CheckUnmade(message));
    },
  });
  return {
    done,
    stop() {
      run.stop();
      refuse(new CheckUnmade('the check was stopped'));
    },
    get pid() {
      return run.pid;
    },
  };
}
