// One child process of a host, as the thread that wanted it holds it: its gate's thread, its end, and
// the promise that it outlives neither its holder nor this process.
//
// A stranger's program runs at a host in a child process, for one of two jobs: as the host half of a
// block's program (./HostProgram.ts) or once, to draw the block's outside for the host's check
// (./OutsideCheck.ts). Both hold their child through this class, so that there is one way a child is
// started, watched and ended:
//
//   the holder's thread     this file: starts the gate's thread, and hears what passed
//   the gate's thread       ./gate-thread.ts: starts the child, reads every byte it writes and holds
//                           it to ../checks.ts
//   the child process       ./bootstrap.mjs, ./child.mjs, and the program
//
// Nothing the child wrote is read on the holder's thread before the gate's thread checked it.
//
// NO CHILD OUTLIVES its holder, nor this process:
//
// - `stop()` kills it at once, by its process id, without waiting for any thread.
// - When this process exits, by `process.exit` or an error nobody caught, every child is killed in
//   the `exit` handler, and its directory removed.
// - When this process is killed with no chance to run a handler, a child that still reads its input
//   ends itself, because the input closes; and one that does not (an endless loop) is killed by the
//   reaper, a small process of ours that is told every child's id and kills them all once its own
//   input closes, which the system does when this process is no more (./reaper.mjs). The reaper then
//   removes the child's directory too. Only if the reaper was killed as well is the directory, which
//   is empty, left behind, until a later host of this user removes it (./directories.ts).
//
// Two things about this are less than they sound, and are left so:
//
// - Every kill goes by the child's process id, which is all Node gives. A child that ended a moment
//   before, whose id the system handed to another process of the same user in that very moment,
//   would be hit in its place. Nothing is killed once the gate's thread has said that the child is
//   gone, which makes the moment short and does not close it.
// - The child is started by the gate's thread, so that thread is the one that waits for it. When the
//   thread itself is ended by force (it failed, or stopped answering), the child is killed from
//   here all the same, but nobody waits for it any more: the system keeps the dead child's entry
//   in its table of processes until this process ends. An entry runs nothing and holds no memory.

import { spawn } from 'node:child_process';
import { rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import { covered } from './descriptors';
import { DIRECTORY_PREFIX, clearUp } from './directories';
import type { FromThread, ThreadStart, ToThread } from './messages';

/** How long the gate's thread may say nothing before it is taken for stuck, and how often that is looked at. */
const BEAT_LOST_MS = 5_000;
const BEAT_CHECK_MS = 1_000;
/** How long the gate's thread has to say that a stopped child is gone, before the thread is ended without it. */
const STOP_WAIT_MS = 2_000;

/** What the holder of a child hears. Neither is called after `stop()`, nor after an `ended` was handed over or `failed` was called. */
export interface ChildRunEvents {
  /** What the gate's thread said of the child: a `batch`, an `outside` or the one `ended`. */
  heard(message: Extract<FromThread, { t: 'batch' | 'outside' | 'ended' }>): void;
  /** The gate's thread is no more, or is stuck. The child is killed, since nothing it writes can be believed without the thread. */
  failed(message: string): void;
}

/** Every child that may still run. */
const live = new Set<ChildRun>();
let hooked = false;

/** The input of the process that kills the children if this one dies without a word (./reaper.mjs). */
interface Reaper {
  stdin: { write(text: string): boolean; on(event: 'error', listener: () => void): void };
  on(event: 'error' | 'exit', listener: () => void): void;
  unref(): void;
}
let reaper: Reaper | null = null;
/** Whether this process has cleared up after the hosts before it, or has begun to. */
let cleared = false;

/** Lets a timer not keep the process alive. */
const quiet = (timer: unknown) => { (timer as { unref?: () => void }).unref?.(); };

/** The line that tells the reaper of a child: its process id and the directory it stands in. */
const there = (pid: number, dir: string) => `+${pid} ${JSON.stringify(dir)}\n`;

/** Tells the reaper of a child and its directory, or, with no directory, that the child is gone. It is started when the first child is. */
function tellReaper(pid: number, dir: string | null, proc: string): void {
  if (reaper === null) {
    if (dir === null) return;
    const path = fileURLToPath(new URL('./reaper.mjs', import.meta.url));
    // What this process holds open is not the reaper's: it lives until this process is gone, and a little longer.
    const given = covered(['pipe', 'ignore', 'ignore'], proc);
    let started: Reaper;
    try {
      // Detached: a signal meant for this process and those it started does not end the reaper with them.
      const directories = join(tmpdir(), `${DIRECTORY_PREFIX}*`);
      started = spawn(process.execPath, ['--permission', `--allow-fs-read=${path}`, `--allow-fs-write=${directories}`, path], { env: {}, stdio: given.stdio, detached: true, windowsHide: true }) as unknown as Reaper;
    } finally {
      given.close();
    }
    started.on('error', () => { if (reaper === started) reaper = null; });
    started.on('exit', () => { if (reaper === started) reaper = null; });
    started.stdin.on('error', () => { /* it is gone: the next child starts another */ });
    // It must not keep this process alive: it ends when this one does.
    started.unref();
    (started.stdin as unknown as { unref?: () => void }).unref?.();
    reaper = started;
    // The first child of this process: what hosts that died without a word left behind is removed now.
    if (!cleared) clearUp(proc);
    cleared = true;
    for (const other of live) if (other.pid > 0 && other.pid !== pid && other.directory !== '') started.stdin.write(there(other.pid, other.directory));
  }
  reaper.stdin.write(dir === null ? `-${pid}\n` : there(pid, dir));
}

export class ChildRun {
  /** The gate's thread. A test ends it by force to see that the child goes with it. */
  readonly worker: Worker;
  readonly #shared = new Int32Array(new SharedArrayBuffer(4));
  readonly #on: ChildRunEvents;
  readonly #proc: string;
  /** `stop()` was called, an `ended` handed over or `failed` called: nothing is called any more. */
  #silent = false;
  /** The child process is no more. */
  #gone = false;
  #dir = '';
  #beatAt = Date.now();
  #stale = false;
  readonly #beats: unknown;

  /** Starts the gate's thread at once, which starts the child. */
  constructor(start: Omit<ThreadStart, 'pid'>, on: ChildRunEvents) {
    this.#on = on;
    this.#proc = start.proc;
    live.add(this);
    if (!hooked) {
      hooked = true;
      process.on('exit', () => { for (const run of live) run.#atExit(); });
    }
    const workerData: ThreadStart = { ...start, pid: this.#shared };
    this.worker = new Worker(new URL('./gate-thread.ts', import.meta.url), { workerData });
    this.worker.on('message', (message: FromThread) => this.#heard(message));
    this.worker.on('error', (error: unknown) => this.#failed(`the gate's thread failed: ${String(error instanceof Error ? error.message : error)}`));
    this.worker.on('exit', () => this.#failed('the gate\'s thread ended'));
    this.#beats = setInterval(() => this.#watch(), BEAT_CHECK_MS);
    quiet(this.#beats);
  }

  /** The child's process id, 0 until it has one. */
  get pid(): number {
    return Atomics.load(this.#shared, 0);
  }

  /** The directory the child stands in, empty until it has one. */
  get directory(): string {
    return this.#dir;
  }

  /** Whether nothing is called any more. */
  get silent(): boolean {
    return this.#silent;
  }

  /** Tells the gate's thread something. Nothing is told once the holder hears nothing any more. */
  say(message: ToThread, transfer: ArrayBuffer[] = []): void {
    if (this.#silent && message.t !== 'stop') return;
    try { this.worker.postMessage(message, transfer); } catch { /* the thread is gone, and its `exit` says so */ }
  }

  /** Kills the child, now. Nothing is called afterwards. */
  stop(): void {
    if (this.#silent && this.#gone) return;
    this.#silent = true;
    this.#kill();
    if (this.#gone) return;
    this.say({ t: 'stop' });
    // The thread says `gone` when the process is no more. If it does not, it is ended without that.
    quiet(setTimeout(() => { this.#kill(); this.#forget(); }, STOP_WAIT_MS));
  }

  /** This process ends: the child is killed and its directory removed here, since the gate's thread will not get to it. */
  #atExit(): void {
    this.#kill();
    if (this.#dir !== '') { try { rmdirSync(this.#dir); } catch { /* it is gone already */ } }
  }

  /** SIGKILL by the process id, from this thread: it waits for nothing. */
  #kill(): void {
    const pid = this.pid;
    if (this.#gone || pid <= 0) return;
    try { process.kill(pid, 'SIGKILL'); } catch { /* it is gone already */ }
  }

  #heard(message: FromThread): void {
    this.#beatAt = Date.now();
    this.#stale = false;
    if (message.t === 'spawned') {
      this.#dir = message.dir;
      if (message.pid > 0) tellReaper(message.pid, message.dir, this.#proc);
      // Stopped before the child was there: it is killed now that it is.
      if (this.#silent) this.#kill();
      return;
    }
    if (message.t === 'gone') return this.#forget();
    if (message.t === 'beat' || this.#silent) return;
    if (message.t === 'ended') this.#silent = true;
    this.#on.heard(message);
  }

  /** The gate's thread is no more, or is stuck: without it nothing the child writes can be believed, so the child goes too. */
  #failed(message: string): void {
    if (this.#gone) return;
    this.#kill();
    if (!this.#silent) {
      this.#silent = true;
      this.#on.failed(message);
    }
    this.#forget();
  }

  #watch(): void {
    if (Date.now() - this.#beatAt < BEAT_LOST_MS) return;
    // Twice in a row: a process that slept (a closed lid) finds old news once, and hears the thread before it looks again.
    if (!this.#stale) {
      this.#stale = true;
      return;
    }
    this.#failed('the gate\'s thread stopped answering');
  }

  /** The child is no more: the thread is ended, and what was kept for the child is let go. */
  #forget(): void {
    if (this.#gone) return;
    const pid = this.pid;
    this.#gone = true;
    live.delete(this);
    clearInterval(this.#beats as number);
    if (pid > 0) tellReaper(pid, null, this.#proc);
    void this.worker.terminate();
    // The thread removes the child's directory itself, unless it was ended before it could.
    if (this.#dir !== '') { try { rmdirSync(this.#dir); } catch { /* it is gone already */ } }
  }
}
