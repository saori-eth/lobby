// The host's half of a block's program, as the host's engine holds it.
//
// A block's program is a stranger's code. At a visitor it runs in the worker of a sandboxed frame
// (../program.ts). At the block's host, which is a Node process on somebody's own computer and holds
// that person's key, its other half runs in a child process: no renderer, no visitor in front of it,
// `world.isHost` true (./child.mjs says what a program is given there). A thread would share the
// process that holds the key, and Node cannot hold one thread to fewer permissions than another.
//
// One `HostProgram` is one run of one program's host half:
//
//   this thread (the engine's)   this file: starts the gate's thread, and hears what passed
//   the gate's thread            ./gate-thread.ts: starts the child, reads every byte it writes and
//                                holds it to ../checks.ts, with the role `host`
//   the child process            ./bootstrap.mjs, ./child.mjs, ../inside/app.js, and the program
//
// Nothing the child wrote is ever read on this thread before the gate's thread checked it, and a
// child that floods costs that thread only. What comes here is what `ProgramHooks` of ../program.ts
// gets from a visitor's sandbox: sends and patches of the shared state, in the order the program
// made them, and the JSON in them is a stranger's text that nothing here parses.
//
// WHAT THE CHILD MAY NOT REACH: the key (it lives in this process only, and the child is allowed to
// read no file at all), the network, the disk, other processes. ./gate-thread.ts says how the child
// is started and ./child.mjs what holds inside it. Node documents its permission model as a seat
// belt and not as a guard against hostile code, and that is all this is: a child process under that
// model, with a realm that has the names taken away, behind a gate. The key file can be read by
// whoever runs as the same user of the machine, and a program that broke out of Node's model would.
//
// THE END OF A CHILD is always SIGKILL, and it comes for: a line that is not the wire's (`protocol`),
// more lines or bytes in a second than the wire allows (`flood`), an `init` that has not returned
// after `builtMs` or a tick that was not answered within `tickMs` (`time`), memory over the cap
// (`memory`), the process ending by itself, whatever its code (`exit`). A program that fails to load,
// has no `init`, or whose `init` throws, has no host half: its child says why (a line of the log)
// and ends itself, which is `exit`. `ended` is called once, and nothing is called after it.
//
// ONLY WHERE A CHILD'S MEMORY CAN BE READ. The cap on what a child holds beside its JavaScript heap
// is read from /proc, which Linux has. On a system that does not tell how much memory a process
// holds, no child is ever started: `ended` is called with `memory` and a message that says so, for
// every program, each time. A program has no host half on such a machine (./gate-thread.ts says why).
//
// NO CHILD OUTLIVES its `HostProgram`, nor this process: ./ChildRun.ts, which holds the child for this
// class, says how that is kept, and what of it is less than it sounds.
//
// WHAT THE ENGINE DOES WITH ONE (the host half of `Programs`):
//
// 1. `new HostProgram(...)`, once for each run of the program: when the block is hosted, and again
//    when the program is loaded anew or ended. Each run begins with an empty shared state, so each
//    is a new epoch for the visitors.
// 2. `share` may be called before `built` (a program sets its state in `init`): the engine keeps the
//    state from the first patch on. `sends` may be called before `built` too, and has nobody to go to.
// 3. After `built`, `tick` twenty times a second for as long as the program runs, with everyone
//    whose pose is inside the box, or with nobody. The ticks are also what shows that the program
//    still answers. A tick before `built` does nothing.
// 4. `event` for every message a visitor's copy sent, with the number that visitor goes by, which
//    the engine knows from the link the message came on.
// 5. The host's copy is told nothing else. It is not welcomed and has no epoch and no number
//    (`world.me` is 0): it learns who is inside from the ticks, and ../inside/app.js raises its
//    'enter' and 'leave' events from the difference between two of them.
// 6. `stop()` when the block is not hosted any more.

import { ChildRun } from './ChildRun';
import type { EndedWhy, FromThread } from './messages';

/** A program for its host half: its files by path, the path of the one that exports `init`, the block's box along x, y, z in metres, and the block's seed. */
export interface HostProgramOptions {
  main: string;
  files: [string, Uint8Array][];
  size: [number, number, number];
  seed: Uint8Array;
}

/** What a host half says. All of it passed the gate; none of it is called after `ended`, nor after `stop()`. */
export interface HostProgramEvents {
  /** The program's `init` has returned. Once. */
  built(): void;
  /** Events for the visitors' copies, in the order they were sent. `to` is the number of one visitor, or 0 for every visitor. `json` is the data as a stranger's JSON text, empty for none. */
  sends(list: { name: string; json: string; to: number }[]): void;
  /** A change of the shared state: `set` is the JSON of an object of the top-level keys that changed, `del` the keys that are gone. A stranger's text, as it is. */
  share(patch: { set: string; del: string[] }): void;
  /** A line for the author: 0 a log, 1 a warning, 2 an error. Also what the gate dropped and what the program threw. */
  log(level: number, text: string): void;
  /** The child is ended, and was killed if it had not ended itself. */
  ended(why: EndedWhy, message: string): void;
}

/**
 * The two times a child is held to, in milliseconds, and for tests what stands in for a text the
 * child is sent (`child` for ./child.mjs, `app` for ../inside/app.js) and for the folder in which
 * the system tells of its processes.
 */
export interface HostProgramSettings {
  builtMs?: number;
  tickMs?: number;
  texts?: { child?: string; app?: string };
  proc?: string;
}

/** How long a program may take from its start until its `init` has returned. */
export const BUILT_MS = 60_000;
/** How long a tick may stay unanswered. */
export const TICK_MS = 2_000;
/** Where the system tells of its processes, a child's memory among it. */
const PROC = '/proc';
export class HostProgram {
  readonly #run: ChildRun;
  readonly #on: HostProgramEvents;

  /** Starts the child at once. `on.built` follows when the program's `init` has returned, or `on.ended`. */
  constructor(options: HostProgramOptions, on: HostProgramEvents, settings: HostProgramSettings = {}) {
    this.#on = on;
    this.#run = new ChildRun({
      job: 'half', main: options.main, files: options.files, size: options.size, seed: options.seed, name: new Uint8Array(0),
      builtMs: settings.builtMs ?? BUILT_MS, tickMs: settings.tickMs ?? TICK_MS, readyMs: 0, outsideMs: 0,
      texts: settings.texts ?? {}, proc: settings.proc ?? PROC,
    }, {
      heard: (message) => this.#heard(message),
      failed: (message) => this.#on.ended('exit', message),
    });
  }

  /** The child's process id, 0 until it has one. */
  get pid(): number {
    return this.#run.pid;
  }

  /** The gate's thread. A test ends it by force to see that the child goes with it. */
  get worker(): ChildRun['worker'] {
    return this.#run.worker;
  }

  /**
   * One tick, twenty times a second after `built`. `n` is a whole number above 0 that rises with
   * every call. `time` is seconds since the program started and `delta` seconds since the tick
   * before. `players` is everyone inside the box at this moment, one record of `PLAYER` (../wire.ts)
   * after the other, at most `MAX_PLAYERS`: exactly these the program is told of, and nothing else
   * about anyone. The array is copied.
   */
  tick(n: number, time: number, delta: number, players: Float32Array): void {
    if (this.#run.silent) return;
    const copy = players.slice();
    this.#run.say({ t: 'tick', n, time, delta, players: copy }, [copy.buffer as ArrayBuffer]);
  }

  /** A message of a visitor's copy for the host's: `from` is the number that visitor goes by, `json` its data as it came. The gate holds it to the wire (`NetDown`) and drops what does not hold, with a line of the log. */
  event(name: string, from: number, json: string): void {
    this.#run.say({ t: 'event', name, from, json });
  }

  /** Kills the child, now. Nothing is called afterwards, `ended` neither. */
  stop(): void {
    this.#run.stop();
  }

  #heard(message: Extract<FromThread, { t: 'batch' | 'outside' | 'ended' }>): void {
    if (message.t === 'ended') return this.#on.ended(message.why, message.message);
    // A half is asked for no outside.
    if (message.t === 'outside') return;
    for (const [level, text] of message.logs) this.#on.log(level, text);
    // Runs of sends, then each patch, in the order the program made them.
    let sends: { name: string; json: string; to: number }[] = [];
    for (const one of message.out) {
      if (one.t === 'send') {
        sends.push({ name: one.name, json: one.json, to: one.to });
        continue;
      }
      if (sends.length > 0) this.#on.sends(sends);
      sends = [];
      this.#on.share({ set: one.set, del: one.del });
    }
    if (sends.length > 0) this.#on.sends(sends);
    if (message.built) this.#on.built();
  }
}
