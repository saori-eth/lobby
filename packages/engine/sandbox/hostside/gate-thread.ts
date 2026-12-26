// The gate of a block's host half: a worker thread of the host's own process, between the process a
// stranger's program runs in and the thread that holds the host's key.
//
// ./ChildRun.ts starts one of these threads for every child a host runs: for each run of a program's
// host half (./HostProgram.ts) and for each check of a program's outside (./OutsideCheck.ts). The
// thread starts the child process (./bootstrap.mjs, ./child.mjs), owns its two pipes, and is the only
// code of the host's process that ever reads a byte the child wrote. So a child that floods costs this
// thread and nothing else: the engine's thread hears a batch of what passed forty times a second at
// the most, and one `ended`.
//
//     the engine's thread   ./ChildRun.ts            <- holds the key; `ToThread`, `FromThread` (./messages.ts)
//       |  postMessage to our own thread: shapes are believed
//     this thread           ../checks.ts             <- every check of the wire is made here
//       ||  two pipes: lines of JSON (the top of ./child.mjs lists them)
//     the child process     ./child.mjs, the program
//
// THE CHECKS are those of a visitor's sandbox: `runGate` of ../checks.ts, the very function the
// page's gate worker runs, with the role `host`. This file gives it a scope and a port that are
// plain objects: what the gate posts to its "page" comes here (`fromGate`), what it posts down its
// "port" is written to the child as a line (`toChild`), and every line the child writes is handed
// to it as one message of the wire's `Up`. The limits it is started with are all 0 and its table of
// node operations is empty, since the host's copy of a program draws nothing: a `make` that is of
// the wire's shape is dropped and reported, and nothing of it is ever held.
//
// THE CHILD is started as
//
//   node --permission --max-old-space-size=256 --disallow-code-generation-from-strings
//        --frozen-intrinsics --no-experimental-sqlite --disable-sigusr1 --no-warnings
//        --input-type=module -e <the text of ./bootstrap.mjs>
//
// under the name `node` (so that its own command line does not say where Node is installed), in a
// new, empty directory that nobody may write into, with an empty environment, its input and output
// as pipes and its error output thrown away. Every other open file of the host's process that a child
// would be handed unasked, the UDP socket of the host's links among them, is covered with one of
// nothing (./descriptors.ts). `--permission` is given no allowance: the child may read and write no
// file, open no connection, and start no process, thread, addon, WASI or inspector. It needs no
// file, because every text it runs comes down its input: ./child.mjs, three core, ../kit/tsl.js,
// ../inside/app.js, ../inside/things.js, ../inside/mv.js, ../inside/css.js, ../inside/panels.js, and the program's files, cut into pieces that
// fit a line.
// `--frozen-intrinsics` is there because a program shares its realm with Node's own JavaScript:
// with JavaScript's own objects left open, a setter put on `Object.prototype` is handed whatever
// Node's code assigns to a new object of its own, the pipe of the output among it. Frozen, nothing
// can be put there. A program that changes JavaScript's own objects therefore fails at a host.
// `--no-warnings` is there because Node writes its warnings to the error output, which ./child.mjs
// takes off `process` with everything else that writes.
//
// Two more things are there because the permission model has holes that a child with a module of
// Node in its hand would walk through (walls.test.mjs tries them): `--no-experimental-sqlite`, since
// `node:sqlite` opens and creates files without asking the model, and the directory that cannot be
// written into, since `node:trace_events` writes its file into the working directory without asking
// either. `--disable-sigusr1` keeps a signal from starting Node's debugger in the child. A program
// has no module of Node in its hand (./child.mjs); these are for the day that fails.
//
// THE CHANNEL. A line is at most MAX_LINE_BYTES long, both ways. What the child writes is hostile:
//
// - a line that is longer, or MAX_LINE_BYTES of output without a line feed: `protocol`. Never more
//   than a line and one read of the pipe is held.
// - a line that is no UTF-8, or no JSON: `protocol`. A line that is JSON and not a message of the
//   wire: `protocol`, by ../checks.ts.
// - more than MAX_MESSAGES_A_SECOND lines in a second: `flood`, by ../checks.ts. More than
//   MAX_BYTES_A_SECOND bytes in a second, in lines or not: `flood`.
// - a `state` is the answer to a tick: it carries the tick's number and, if something of the host
//   half's moves, the body that says where (`own`). It is handed to the checks with a state that moves
//   nothing, since that is what the host's copy draws.
// - bytes are base64 on a line: those of an `own`, of a claim's `spot` and of a request's `body` are made
//   bytes again here and checked by ../checks.ts. One that is no text (or, for a body, no null) ends the
//   child (`protocol`).
//
// What goes down is ours, and goes as fast as the child reads it, with one exception: the answer to a
// request to the web is up to a mebibyte, so its pieces wait in a queue of their own and are written
// only while less than QUEUED_INPUT_BYTES waits in the pipe. A child that does not read is then ended
// by MAX_WAITING_INPUT_BYTES as before, and one that reads is never ended for an answer it was sent.
// - the output closed while the process lives on: `exit`.
// - after the first of these, or any other end, nothing the child wrote is read any more.
//
// THE END. Whatever ends a child, it is killed with SIGKILL, never asked: `protocol` and `flood`
// above; `time` when `init` has not returned after `builtMs`, when a tick was not answered within
// `tickMs`, or when the child has stopped reading what it is sent; `memory` when Node gave up for
// the heap's cap (it aborts: SIGABRT, so a child that aborts itself is told the same way) or the
// process grew past MAX_RESIDENT_BYTES, as measured by the OS, because the heap's cap does not
// count buffers; `exit` when the process ended by itself, whatever its code. The engine's thread
// hears `ended` once, at the moment the cause is known, and `gone` when the process is no more and
// its directory is removed.
//
// PHYSICS (the wire's rule 14). A half's program that starts its physics asks with one `physics` line,
// which the gate takes as it takes a sandbox's (once). The gate asks this thread for PhysX's two files,
// which are read from the engine's own dependency once for the life of the thread, and they go down
// as pieces of lines (`physx`) and then one `physics` line, as ./child.mjs lists them. They are some
// 14 MB of lines, written as the pipe takes them, in the queue an answer from the web goes in. The
// child's memory is read as before: PhysX's heap and code are some tens of megabytes of MAX_RESIDENT_BYTES.
//
// THE CHECK OF AN OUTSIDE (`job: 'outside'`) is the same child, started the same way, held to the
// same channel and ended the same way. What differs:
//
// - The rule a mesh is held to (`mv_mesh::place`, ../../wasm/mv_mesh_web) is loaded into this thread
//   before a child is started, and is never in the child. If it does not load, no child is started.
// - The child is written everything at once: the texts, with the three of the outside phase
//   (../inside/writer.js, modules.js, outside.js), the files, and a start that names the job. It
//   prepares itself, which runs no stranger's code, says `ready` and waits. It has `readyMs` for
//   that, and whatever goes wrong until then says nothing about the program (`begun` false).
// - On `ready` the gate is opened with a `start` that asks for the outside and no inside, the role
//   `host` and the rule's own time for a host (`hostOutsideMs`), and what the gate sends down as its
//   start goes to the child as the one line `go`. From that line the gate's clock runs: no answer
//   within the time ends the child with `clock`, by the gate, which is told of a frame every
//   CLOCK_MS for exactly that.
// - The mesh comes up as bytes in pieces (`mesh`), which this thread puts together: more than the
//   longest mesh there is (`maxMeshLen` of the rule), a piece after the last, or an `outside` that
//   does not fit its pieces is `protocol`. The whole is handed to the gate as the wire's `outside`,
//   over a buffer of exactly the bytes that came, and ../checks.ts holds it as it holds a visitor's
//   sandbox's: the shape, the counts within the wire's, the length cap, and then the rule,
//   which is asked here with a host's limits. Not a byte of the mesh is believed before that.
// - Everything the child writes in its whole life is counted, not what it writes in a second: at most
//   MAX_CHECK_BYTES, which is a mesh of the longest kind and its lines.
// - The gate's answer goes to the engine's thread as `outside` and the child is killed at once.
//
// The trusted gate reads resident memory from the OS (./memory.ts). The JS heap limit alone
// misses buffers and WebAssembly. If the monitor cannot run, neither can a program.
//
// WHAT A QUIET HALF COSTS. A half runs day and night, so this thread sleeps whenever it can. It has one
// timer (`look`), and a second only while something waits to be handed on (`handing`).
//
// HOW TIGHT THE CAP IS. MAX_RESIDENT_BYTES is not a wall of the system's: it is a reading taken
// every MEMORY_WATCH_MS near the cap, and a program fills memory at gigabytes a second. Far from the
// cap the next reading is as far off as the way there takes at FILL_BYTES_A_MS, some three times as
// fast as any program was seen to fill memory, so that none gets there between two readings. A child is
// over the cap by what it can fill between the last two readings and until the kill lands when it is ended:
// some tens of megabytes on the machine this was measured on (outside-hostile.test.mjs prints what
// it sees, and fails over MAX_RESIDENT_BYTES and a quarter more). A reading that comes late, on a
// machine with no core to spare, is later by as much. For the case that memory runs out before a
// reading does, Linux is told at the child's start that the child is the first process to end
// (FIRST_TO_END in /proc/<pid>/oom_score_adj, which a process may raise for its own child, and
// which the child, having no file it may write, cannot lower): then it is the stranger's program
// that goes, not the host that holds the key. A hard limit of the system's (a control group's, or
// one set before the child's program is loaded) would be a wall, and is not built.
//
// ../checks.ts is TypeScript that imports without extensions. The hook below makes it loadable in this
// thread: a relative import that names no file is tried with `.ts`.

import { spawn } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmdirSync, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parentPort, workerData } from 'node:worker_threads';
import type { GateScope, Ops, Placing } from '../checks';
import type { Down, FromGate, LimitName, ToGate, Up } from '../wire';
import type { EndedWhy, FromThread, ThreadStart, ToThread } from './messages';

/**
 * The most bytes of one line of the channel, either way, without its line feed. The longest line an
 * honest runtime writes is a `store`: changes that count MAX_STORE_MESSAGE_BYTES (../wire.ts), 66 KiB,
 * which a line's own quoting can double, and the brackets and quotes of each change, which take less
 * than the STORE_ENTRY_BYTES it counts. That is under 133 KiB. The longest line it is written is a
 * piece of a file.
 */
const MAX_LINE_BYTES = 136 * 1024;
/** The most bytes the child may write in any one second. An honest runtime writes a few thousand. */
const MAX_BYTES_A_SECOND = 2 * 1024 * 1024;
/**
 * The most bytes the child of a check may write in its whole life. The largest shape description
 * fits in one piece. The remaining allowance covers the child's log and framing.
 */
const MAX_CHECK_BYTES = 4 * 1024 * 1024;
/** The bytes of a text or a file that go in one line: as base64 they are a third more, and a file's path goes with each. */
const PIECE_BYTES = 40 * 1024;
/** The most bytes of a file's path, and of the seed. A program that is over either has no host half. */
const MAX_PATH_BYTES = 1024;
const MAX_SEED_BYTES = 1024;
/** The most bytes that may wait to be written to a child that has started: one that reads nothing is ended. */
const MAX_WAITING_INPUT_BYTES = 1024 * 1024;
/** The most bytes in the pipe to the child below which the pieces of an answer to a request are written (the channel, above). */
const QUEUED_INPUT_BYTES = 256 * 1024;
/** The cap of the child's JavaScript heap, in megabytes. */
const HEAP_MEGABYTES = 256;
/** The most memory the child process may hold, heap, buffers and all. */
const MAX_RESIDENT_BYTES = 512 * 1024 * 1024;
/** How long after the gate was last told of a frame what waits at it is handed on to the engine's thread, whether or not the engine ticks. */
const HAND_ON_MS = 25;
/** How often the gate's clock is looked at in a check. */
const CLOCK_MS = 50;
/** How often the times are looked at, at least, and how often this thread says that it runs. */
const WATCH_MS = 100;
const BEAT_MS = 500;
/** How often the child's memory is looked at near the cap, which is as tight as this is short, and the longest that is waited far from it (HOW TIGHT THE CAP IS, above). */
const MEMORY_WATCH_MS = 10;
const MEMORY_REST_MS = 50;
/** More than a program can fill in a millisecond: 10 GiB a second. */
const FILL_BYTES_A_MS = 10 * 1024 * 1024;
/** What the system is told of a child, so that it ends the child first when memory runs out: the most `oom_score_adj` takes. */
const FIRST_TO_END = 1000;
/** How long a child whose output closed has to end by itself before it is taken for one that closed it and went on. */
const CLOSED_WAIT_MS = 200;
/** What the child's working directory allows: its owner may list and enter it, and nobody may write into it. */
const DIRECTORY_MODE = 0o500;
/** The most characters of an `ended`'s message. */
const MAX_MESSAGE_CHARS = 500;
/** The most bodies of visitors in one line: each is at most 226 bytes, so a line of them stays under 40 KiB. */
const BODIES_A_LINE = 100;

/** What Node is started with for the child. No `--allow-...` is among them. */
const CHILD_FLAGS = [
  '--permission', `--max-old-space-size=${HEAP_MEGABYTES}`, '--disallow-code-generation-from-strings', '--frozen-intrinsics',
  '--no-experimental-sqlite', '--disable-sigusr1', '--no-warnings', '--input-type=module',
];

// ------------------------------------------------------------------------------------------
// Loading the checks
// ------------------------------------------------------------------------------------------

registerHooks({
  resolve(specifier, context, nextResolve) {
    try {
      return nextResolve(specifier, context);
    } catch (error) {
      if ((error as { code?: string }).code !== 'ERR_MODULE_NOT_FOUND' || !/^\.{1,2}\//.test(specifier)) throw error;
      return nextResolve(`${specifier}.ts`, context);
    }
  },
});

const { runGate } = await import('../checks');
const { APP_TABLES, LIMITS, MAX_LOGS_A_SECOND, MAX_PLAYERS, PLAYER, TICK, programApi } = await import('../wire');
const { covered } = await import('./descriptors');
const { DIRECTORY_PREFIX } = await import('./directories');

// ------------------------------------------------------------------------------------------
// The child process
// ------------------------------------------------------------------------------------------

const given = workerData as ThreadStart;
/** Whether the child is started for a check of an outside, and not as a host half. */
const checking = given.job === 'outside';
const post = (message: FromThread) => parentPort!.postMessage(message);
const now = () => performance.now();
const read = (path: string) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8');

/** No child is started: the engine's thread is told why, and this thread waits to be ended, which the engine's thread does when it hears `gone`. */
async function never(why: EndedWhy, message: string): Promise<never> {
  post({ t: 'ended', why, message: message.slice(0, MAX_MESSAGE_CHARS), begun: false });
  post({ t: 'gone' });
  return new Promise<never>(() => { parentPort!.on('message', () => { /* nothing is left to tell a child */ }); });
}

const { memoryReader } = await import('./memory');
const residentBytes = await memoryReader(given.proc);
if (!residentBytes(process.pid)) {
  await never('memory', `this system does not say how much memory a process holds (${given.proc.slice(0, 200)} or native process counters unavailable), and a program whose memory cannot be capped is not run`);
}

/**
 * The rule a mesh is held to, with a host's limits, and the numbers of it that a check reads. Loaded
 * for a check alone, into this thread: the child never has it.
 */
interface Rule {
  place: Ops['place'];
  /** The milliseconds a host gives a program to load and to draw (`mv_mesh::HOST_OUTSIDE_MS`). */
  outsideMs: number;
  /** The longest buffer a mesh can have (`mv_mesh::MAX_MESH_LEN`). */
  maxMeshLen: number;
}

/** How far the rule found the last mesh it passed to reach: what `Placing` says, kept for the answer. */
let reach: number[] = [0, 0, 0, 0, 0, 0];

async function loadRule(): Promise<Rule> {
  const rule = await import('../../wasm/mv_mesh_web.js');
  rule.initSync({ module: readFileSync(fileURLToPath(new URL('../../wasm/mv_mesh_web_bg.wasm', import.meta.url))) });
  const limits = rule.limits();
  const numbers = { outsideMs: limits.hostOutsideMs, maxMeshLen: limits.maxMeshLen };
  limits.free();
  return {
    ...numbers,
    place(vertices, triangles, bytes, size): Placing {
      // What goes into the module is cut to 16 bits without a word: ../checks.ts asks only with a box of whole metres that fit.
      const verdict = rule.place(vertices, triangles, bytes, Uint16Array.from(size));
      try {
        const placed = verdict.ok ? verdict.take() : undefined;
        if (placed) {
          reach = Array.from(verdict.reach ?? [0, 0, 0, 0, 0, 0]);
          return { ok: true, bytes: placed, reach };
        }
        return { ok: false, code: verdict.code ?? 'mesh-length', message: verdict.message ?? 'the rule gave no mesh and no reason' };
      } finally {
        verdict.free();
      }
    },
  };
}

let rule: Rule | null = null;
if (checking) {
  try {
    rule = await loadRule();
  } catch (error) {
    await never('exit', `the rule a mesh is held to could not be loaded, and no program is checked without it: ${String(error instanceof Error ? error.message : error)}`);
  }
}

/** What a child process is to this thread: its id, its two pipes and its end. */
interface Child {
  readonly pid: number | undefined;
  readonly stdin: {
    write(text: string): boolean;
    on(event: 'error', listener: (error: Error) => void): void;
    on(event: 'drain', listener: () => void): void;
    readonly writableLength: number;
  };
  readonly stdout: { on(event: 'data', listener: (chunk: Buffer) => void): void; on(event: 'end', listener: () => void): void; destroy(): void };
  kill(signal: string): boolean;
  on(event: 'error', listener: (error: Error) => void): void;
  on(event: 'exit' | 'close', listener: (code: number | null, signal: string | null) => void): void;
}

const dir = mkdtempSync(join(tmpdir(), DIRECTORY_PREFIX));
// Read and enter, for its owner alone: the child runs as the same user, and is allowed no call that would change this.
if (process.platform === 'win32') {
  const { windowsAccess } = await import('./windows');
  try { windowsAccess(dir, 'sandbox'); } catch (error) {
    rmdirSync(dir);
    throw error;
  }
} else {
  chmodSync(dir, DIRECTORY_MODE);
}
// Its input and its output are pipes, its error output is nothing, and so is every other open file of this process that it would inherit.
const handed = covered(['pipe', 'pipe', 'ignore'], given.proc);
let child: Child;
try {
  // Under the name `node`: the path of the program is the one thing of a process that it cannot be kept from reading back.
  child = spawn(process.execPath, [...CHILD_FLAGS, '-e', read('./bootstrap.mjs')], { cwd: dir, env: {}, argv0: 'node', stdio: handed.stdio, windowsHide: true }) as unknown as Child;
} finally {
  handed.close();
}
// Before anything of a program is written to it: if memory runs out, the child is what the system ends (HOW TIGHT THE CAP IS, above).
if (process.platform === 'linux' && child.pid !== undefined) {
  try { writeFileSync(`${given.proc}/${child.pid}/oom_score_adj`, String(FIRST_TO_END)); } catch { /* a system that does not take it: the readings stand alone */ }
}
Atomics.store(given.pid, 0, child.pid ?? 0);
post({ t: 'spawned', pid: child.pid ?? 0, dir });

/** Why the child is being ended, once it is. Nothing it writes is read from then on. */
let ending: { why: EndedWhy; message: string } | null = null;
let exited = false;
let built = false;
/** Whether a stranger's code was started: a half's with its start, a check's with its `go`. */
let begun = false;
/** When a check's program was told to begin. */
let beganAt = 0;
const startedAt = now();
/** The last failure the child told of: why a program has no host half, if it ends itself. */
let lastFailure = '';

function kill(): void {
  if (exited) return;
  try { child.kill('SIGKILL'); } catch { /* it is gone already */ }
  child.stdout.destroy();
}

/** Ends the child for cause. The engine's thread hears it once. */
function end(why: EndedWhy, message: string): void {
  if (ending) return;
  ending = { why, message };
  post({ t: 'ended', why, message: message.slice(0, MAX_MESSAGE_CHARS), begun });
  kill();
}

child.on('error', (error) => {
  end('exit', `the child process could not be started: ${error.message}`);
  if (child.pid === undefined) gone();
});

// Process counters can disappear before Node delivers the exit status, even for a normal
// exit or a heap abort. Only blame a lost monitor if its kill actually ended the process.
let monitorKill = false;
/** The process has ended, and what it wrote last may still have to be read. */
let over = false;
child.on('exit', (_code, signal) => {
  over = true;
  if (monitorKill && signal === 'SIGKILL') end('memory', 'the system stopped reporting the memory of the child');
});

// `close` comes when the process has ended and all it wrote is read.
child.on('close', (code, signal) => {
  if (!ending) {
    // What the child said last still waits at the gate: it is handed on before the end is told.
    handOn();
    // Node ends a process whose heap is over its cap by aborting it.
    if (signal === 'SIGABRT') end('memory', `the child was aborted: this is how Node ends a process whose JavaScript heap is over its ${HEAP_MEGABYTES} MiB`);
    else end('exit', `the child ended by itself, ${signal ? `by ${signal}` : `with code ${code}`}${lastFailure ? `, after: ${lastFailure}` : ''}`);
  }
  gone();
});

function gone(): void {
  if (exited) return;
  exited = true;
  clearTimeout(looking);
  if (handing !== null) clearTimeout(handing);
  if (clock !== null) clearInterval(clock);
  try { rmdirSync(dir); } catch { /* it is left behind, empty, for the next host to remove (./directories.ts) */ }
  post({ t: 'gone' });
}

// ------------------------------------------------------------------------------------------
// Down: lines to the child
// ------------------------------------------------------------------------------------------

child.stdin.on('error', () => { /* the child is gone: its exit says so */ });

function write(line: string): void {
  if (ending || exited) return;
  child.stdin.write(`${line}\n`);
  if (built && child.stdin.writableLength > MAX_WAITING_INPUT_BYTES) end('time', `the child takes nothing of what it is sent: more than ${MAX_WAITING_INPUT_BYTES} bytes wait`);
}

/** The lines of bytes in pieces, as many as there are: a text's, a file's or an answer's. The last also carries `last`. */
function* pieceLines(head: Record<string, unknown>, bytes: Uint8Array, last: Record<string, unknown> = {}): Generator<string> {
  const whole = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let from = 0; from === 0 || from < whole.length; from += PIECE_BYTES) {
    const more = from + PIECE_BYTES < whole.length;
    yield JSON.stringify({ ...head, more, data: whole.subarray(from, from + PIECE_BYTES).toString('base64'), ...(more ? {} : last) });
  }
}

/** Writes bytes as the pieces of one text or one file, each in a line of its own. */
function pieces(head: Record<string, string>, bytes: Uint8Array): void {
  for (const line of pieceLines(head, bytes)) write(line);
}

/** The lines of answers to requests that wait to be written, in order (the channel, above): an answer from the web, and PhysX. */
const queued: Generator<string>[] = [];

/** Writes what is queued while the pipe holds little. */
function pump(): void {
  while (queued.length > 0 && !ending && !exited && child.stdin.writableLength < QUEUED_INPUT_BYTES) {
    const next = queued[0].next();
    if (next.done) queued.shift();
    else write(next.value);
  }
}

child.stdin.on('drain', pump);

/** What the host keeps of a half's store as the bytes ./child.mjs reads: for each key, the key and then its value's JSON, each as its length in four bytes (little end first) and its UTF-8. */
function packSaved(saved: [string, string][]): Uint8Array {
  const parts: Buffer[] = [];
  for (const pair of saved) {
    for (const text of pair) {
      const bytes = Buffer.from(text, 'utf8');
      const length = Buffer.alloc(4);
      length.writeUInt32LE(bytes.length);
      parts.push(length, bytes);
    }
  }
  return Buffer.concat(parts);
}

/** PhysX's two files, read once from the engine's own dependency (PHYSICS, above). */
let physx: Promise<{ glue: Uint8Array; wasm: Uint8Array }> | null = null;
function readPhysics(): Promise<{ glue: Uint8Array; wasm: Uint8Array }> {
  physx ??= (async () => {
    const file = (name: string) => new Uint8Array(readFileSync(fileURLToPath(new URL(`../../node_modules/physx-js-webidl/${name}`, import.meta.url))));
    return { glue: file('physx-js-webidl.mjs'), wasm: file('physx-js-webidl.wasm') };
  })();
  return physx;
}

/**
 * Everything the child runs, and its start: the first lines it is written. A half is handed the
 * block's seed. A check is handed none, and the name of the program's version in its place.
 */
function start(program: { main: string; files: [string, Uint8Array][]; size: [number, number, number]; seed: Uint8Array; saved?: [string, string][] }): void {
  // Reading our own counters does not guarantee access to the child's counters.
  if (child.pid !== undefined && residentBytes(child.pid) === null) {
    return end('memory', 'the system cannot report the memory of the child');
  }
  if (program.seed.byteLength > MAX_SEED_BYTES) return end('exit', `the seed is ${program.seed.byteLength} bytes, and a host half takes ${MAX_SEED_BYTES}`);
  if (program.files.some(([path]) => Buffer.byteLength(path, 'utf8') > MAX_PATH_BYTES)) return end('exit', `the program has a file whose path is longer than ${MAX_PATH_BYTES} bytes`);
  const text = (name: string, source: string) => pieces({ t: 'text', name }, Buffer.from(source, 'utf8'));
  text('child', given.texts.child ?? read('./child.mjs'));
  text('three', read('../../node_modules/three/build/three.core.js'));
  text('kit', read('../kit/tsl.js'));
  text('app', given.texts.app ?? read('../inside/app.js'));
  text('things', read('../inside/things.js'));
  text('mv', read('../inside/mv.js'));
  text('css', read('../inside/css.js'));
  text('panels', read('../inside/panels.js'));
  // A half's program may start its physics. A check's draws its outside alone.
  if (!checking) {
    let physics: string | null = null;
    try { physics = read('../inside/physics.js'); } catch { /* a runtime without physics: start() says so */ }
    if (physics !== null) text('physics', physics);
  }
  if (checking) {
    text('writer', read('../inside/writer.js'));
    text('modules', read('../inside/modules.js'));
    text('outside', read('../inside/outside.js'));
  }
  for (const [path, bytes] of program.files) pieces({ t: 'file', path }, bytes);
  if (!checking && program.saved && program.saved.length > 0) pieces({ t: 'saved' }, packSaved(program.saved));
  write(JSON.stringify({
    t: 'start', job: given.job, main: program.main, size: program.size,
    seed: checking ? '' : Buffer.from(program.seed).toString('base64'),
    name: checking ? Buffer.from(given.name).toString('base64') : '',
    wire: { ...APP_TABLES, TICK, MAX_LOGS_A_SECOND }, line: MAX_LINE_BYTES, piece: PIECE_BYTES, mesh: rule?.maxMeshLen ?? 0,
    api: programApi(program.files),
  }));
}

/** The ticks that went to the child and are not answered, oldest first, and the tick the engine asked for last with its exact time and delta. */
const unanswered: { n: number; at: number }[] = [];
let asked: { n: number; time: number; delta: number } | null = null;

const base64 = (bytes: Uint8Array | Float32Array) => Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64');

/** What the gate posts down its port: written to the child as the lines ./child.mjs lists. */
function toChild(message: Down): void {
  if (message.t === 'start') {
    // A check's child has everything already and waits for this word; a half is written everything now.
    if (checking) return write('{"t":"go"}');
    begun = true;
    return start(message);
  }
  if (message.t === 'tick') {
    const exact = asked !== null && asked.n === message.n ? asked : null;
    unanswered.push({ n: message.n, at: now() });
    // What the visitors' copies said goes before the tick, so that a child that skips a tick has heard it all the same.
    const bodies = (message.near ?? []).flatMap(({ from, got }) => got.map(({ time, body }) => [from, time, base64(body)]));
    for (let from = 0; from < bodies.length; from += BODIES_A_LINE) write(JSON.stringify({ t: 'near', list: bodies.slice(from, from + BODIES_A_LINE) }));
    const f = base64(message.f);
    return write(JSON.stringify({ t: 'tick', n: message.n, time: exact ? exact.time : message.f[TICK.TIME], delta: exact ? exact.delta : message.f[TICK.DELTA], f }));
  }
  if (message.t === 'event') return write(JSON.stringify({ t: 'event', name: message.name, from: message.from, json: message.json }));
  if (message.t === 'things') return write(JSON.stringify({ t: 'things', shape: message.shape, list: message.list.map((one) => ({ ...one, spot: base64(one.spot) })) }));
  if (message.t === 'physics') {
    // Ten megabytes and more: in pieces as the pipe takes them, as an answer from the web is.
    if (message.glue && message.wasm) queued.push(pieceLines({ t: 'physx', name: 'glue' }, message.glue), pieceLines({ t: 'physx', name: 'wasm' }, message.wasm));
    queued.push((function* () { yield JSON.stringify({ t: 'physics', failed: message.failed }); })());
    return pump();
  }
  if (message.t === 'fetched') {
    queued.push('error' in message
      ? pieceLines({ t: 'fetched', id: message.id }, new Uint8Array(0), { error: message.error })
      : pieceLines({ t: 'fetched', id: message.id }, message.body, { status: message.status, url: message.url, headers: message.headers }));
    return pump();
  }
  // `enter` and `leave` are not the host's: nobody stands in front of its copy. A `report` is in the batch, for the log.
}

// ------------------------------------------------------------------------------------------
// The gate
// ------------------------------------------------------------------------------------------

/** The one sandbox this gate has, by the name the checks know it by, and the number of its one opening. */
const NAME = 'host';
const OPENING = 1;
/** The bytes of the name of a program's version (the manifest's name). */
const NAME_BYTES = 32;
/** The host's copy draws nothing: no table of a material is taken. A mesh is judged for a check alone, by the rule this thread loaded for it. */
const NO_TABLES: Ops = {
  OPS: {}, checkTable: () => 'the host\'s copy of a program draws nothing', tableTextures: () => [],
  place: (vertices, triangles, bytes, size) => (rule ? rule.place(vertices, triangles, bytes, size) : { ok: false, code: 'no-rule', message: 'a host half is asked for no outside, and none is judged' }),
  physics: readPhysics,
};
const NO_LIMITS = Object.fromEntries(Object.keys(LIMITS).map((name) => [name, 0])) as Record<LimitName, number>;

const scope: GateScope = { onmessage: null, postMessage: (message) => fromGate(message) };
const port = { onmessage: null as ((event: MessageEvent) => void) | null, postMessage: (message: Down) => toChild(message), close() {} };
runGate(scope, NO_TABLES, now);
const toGate = (message: ToGate) => scope.onmessage!({ data: message } as MessageEvent);

/** Whether the last `own` that went to the engine's thread was a body. */
let speaks = false;

/** Whether the child wrote something since the gate handed on last: it may wait there for the next frame. */
let waits = false;
/** When the gate was told of a frame last, after which it hands on once without being asked. */
let framedAt = -Infinity;
let handing: ReturnType<typeof setTimeout> | null = null;

/** What the gate hands its page: here it goes to the engine's thread, as far as the engine has a use for it. */
function fromGate(message: FromGate): void {
  if (message.t === 'batch') waits = false;
  if (message.t === 'ended') return end(message.why, message.message);
  if (ending) return;
  if (message.t === 'outside') return answered(message);
  if (message.t !== 'batch') return;
  const logs: [number, string][] = message.logs.map((line) => [line.level, line.text]);
  for (const fail of message.fails) {
    lastFailure = `${fail.kind}: ${fail.message}${fail.file !== undefined ? ` (${fail.file}${fail.line !== undefined ? `:${fail.line}${fail.column !== undefined ? `:${fail.column}` : ''}` : ''})` : ''}`;
    logs.push([2, lastFailure]);
  }
  for (const report of message.reports) {
    // A check's answer says that the mesh was refused, and why: the gate's report of the same is not said twice.
    if (checking && report.kind === 'outside-refused') continue;
    logs.push([1, `${report.kind}: ${report.message}`]);
  }
  if (message.built && !built && !checking) {
    built = true;
    // From now on the child is ticked. Not from inside the gate's own call.
    setImmediate(() => { if (!ending) toGate({ t: 'enter', host: NAME }); });
  }
  // A body that says nothing is handed on only after one that said something, so a half of which nothing moves costs the engine's thread nothing.
  const own = message.tick > 0 && (message.own !== null || speaks);
  if (own) speaks = message.own !== null;
  const out = message.out.filter((item) => item.t !== 'wallet');
  if (checking) {
    // A check builds nothing. What its program logged is handed on, and what it sent, which goes to nobody.
    if (logs.length > 0 || message.out.length > 0) post({ t: 'batch', logs, out, built: false, tick: 0, own: null });
    return;
  }
  if (logs.length > 0 || message.out.length > 0 || message.built || own) post({ t: 'batch', logs, out, built: message.built, tick: own ? message.tick : 0, own: own ? message.own : null });
}

/** The gate's answer of a check: handed to the engine's thread, and the child is killed, since nothing more is asked of it. */
function answered(message: Extract<FromGate, { t: 'outside' }>): void {
  const ms = Math.round(now() - beganAt);
  const mesh = message.raw && message.placed
    ? { vertices: message.raw.vertices, triangles: message.raw.triangles, raw: new Uint8Array(message.raw.buffer), reach }
    : null;
  post({ t: 'outside', mesh, refused: message.refused, failed: message.failed, inside: message.inside, ms });
  ending = { why: 'exit', message: 'answered' };
  kill();
}

/** Opens the gate for the one sandbox it has. For a half that writes the child its start; for a check it starts the clock and tells the child to go. */
function open(): void {
  // The files are copied when the thread is started, so the gate may move them as it does for a worker.
  toGate({
    t: 'open', host: NAME, port: port as unknown as MessagePort,
    start: checking
      ? {
        t: 'start', main: given.main, files: [], size: given.size, seed: new Uint8Array(0), role: 'host',
        // The one time the gate keeps for a check: how long the rule gives a host's program to load and to draw.
        limits: { ...NO_LIMITS, outsideMs: given.outsideMs > 0 ? given.outsideMs : rule!.outsideMs },
        backend: 'webgl2', immersive: false,
        // The outside alone: `init` is never called in a check.
        outside: true, init: false, name: new Uint8Array(NAME_BYTES), api: programApi(given.files),
      }
      : {
        t: 'start', main: given.main, files: given.files, size: given.size, limits: NO_LIMITS, seed: given.seed, role: 'host', saved: given.saved ?? [],
        // The gate reads neither of these, and ./child.mjs tells the program what they are at a host.
        backend: 'webgl2', immersive: false,
        // A host half is the inside alone: no outside is asked of it, so the name that would start its numbers is none.
        outside: false, init: true, name: new Uint8Array(NAME_BYTES), api: programApi(given.files),
      },
    opening: OPENING,
  });
}

// A half is started at once. A check's child is written everything now and told to go once it is ready (`takeLine`).
if (checking) start({ main: given.main, files: given.files, size: given.size, seed: new Uint8Array(0) });
else open();

// ------------------------------------------------------------------------------------------
// Up: lines from the child
// ------------------------------------------------------------------------------------------

const utf8 = new TextDecoder('utf-8', { fatal: true });
/** The bytes of a line that is not whole yet. */
let held: Buffer[] = [];
let heldBytes = 0;
/** The second the child's bytes are counted in, and how many came in it. */
let countedFrom = -Infinity;
let counted = 0;

/** The pieces of a check's mesh that came, how many bytes they are, and whether the last of them has come. */
let meshPieces: Buffer[] = [];
let meshBytes = 0;
let meshLast = false;

/** Whether a value is a record with exactly these keys. */
function shaped(value: unknown, keys: string[]): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const has = Object.keys(value);
  return has.length === keys.length && keys.every((key) => has.includes(key));
}

/**
 * A line of a check's child that is not the wire's own: `ready`, a piece of the mesh, and the
 * `outside` whose mesh names counts and brings no bytes. Gives the wire's message to hand to the
 * gate, or null when the line was taken here or ended the child.
 */
function takeCheckLine(value: unknown): Up | null {
  const t = typeof value === 'object' && value !== null ? (value as { t?: unknown }).t : undefined;
  if (!begun) {
    // Until it is ready the child runs our own texts alone: it says `ready`, or why it cannot start.
    if (t === 'ready' && shaped(value, ['t'])) {
      begun = true;
      beganAt = now();
      open();
      return null;
    }
    const said = value as { text?: unknown; message?: unknown };
    if (t === 'log' && typeof said.text === 'string') lastFailure = said.text.slice(0, MAX_MESSAGE_CHARS);
    else if (t === 'fail' && typeof said.message === 'string') lastFailure = said.message.slice(0, MAX_MESSAGE_CHARS);
    else end('protocol', 'the child of a check wrote something else than that it is ready');
    return null;
  }
  if (t === 'ready') { end('protocol', 'the child wrote a second time that it is ready'); return null; }
  if (t === 'mesh') {
    if (!shaped(value, ['t', 'more', 'data']) || typeof value.more !== 'boolean' || typeof value.data !== 'string') { end('protocol', 'the child wrote a piece of a mesh that is not of that shape'); return null; }
    if (meshLast) { end('protocol', 'the child wrote a piece of a mesh after the mesh\'s last'); return null; }
    const bytes = Buffer.from(value.data, 'base64');
    if (bytes.length === 0 || bytes.length > PIECE_BYTES) { end('protocol', `the child wrote a piece of a mesh of ${bytes.length} bytes, and a piece has 1 to ${PIECE_BYTES}`); return null; }
    if (meshBytes + bytes.length > rule!.maxMeshLen) { end('protocol', `the child wrote more than ${rule!.maxMeshLen} bytes of a mesh, and no mesh is longer`); return null; }
    meshPieces.push(bytes);
    meshBytes += bytes.length;
    // After the last piece nothing but the `outside` may follow of the mesh.
    if (!value.more) meshLast = true;
    return null;
  }
  if (t === 'outside') {
    if (!shaped(value, ['t', 'mesh', 'failed', 'inside'])) { end('protocol', 'the child wrote an outside that is not of that shape'); return null; }
    if (value.mesh === null) {
      if (meshPieces.length > 0) { end('protocol', 'the child wrote pieces of a mesh and then an outside without one'); return null; }
      return value as unknown as Up;
    }
    if (!shaped(value.mesh, ['vertices', 'triangles'])) { end('protocol', 'the child wrote an outside whose mesh is not two counts'); return null; }
    if (meshPieces.length > 0 && !meshLast) { end('protocol', 'the child wrote an outside before the last piece of its mesh'); return null; }
    // The gate bounds the buffer and the rule recomputes both counts from its records.
    const whole = new Uint8Array(meshBytes);
    let at = 0;
    for (const piece of meshPieces) { whole.set(piece, at); at += piece.length; }
    meshPieces = [];
    return { t: 'outside', mesh: { vertices: value.mesh.vertices as number, triangles: value.mesh.triangles as number, buffer: whole.buffer }, failed: value.failed as null, inside: value.inside as boolean };
  }
  return value as Up;
}

/** A state that moves nothing: what the host's copy, which draws nothing, answers a tick with. */
const still = () => ({
  slots: new Uint32Array(0), m: new Float32Array(0), inst: new Uint32Array(0), im: new Float32Array(0), vis: new Uint32Array(0),
  uni: new Uint32Array(0), uv: new Float32Array(0), attrs: [],
});

/** The bytes of a base64 text, over a buffer of their own. What in it is no base64 is passed over: ../checks.ts holds what is left to its length. */
const bytesOf = (text: string) => new Uint8Array(Buffer.from(text, 'base64'));

function takeLine(bytes: Buffer): void {
  let value: unknown;
  try {
    value = JSON.parse(utf8.decode(bytes));
  } catch {
    return end('protocol', 'the child wrote a line that is no JSON');
  }
  if (checking) {
    const taken = takeCheckLine(value);
    if (taken === null) return;
    value = taken;
  }
  // The answer to a tick is not the wire's own shape on a line, and neither are bytes.
  const t = typeof value === 'object' && value !== null ? (value as { t?: unknown }).t : undefined;
  if (t === 'state') {
    const { n, own } = value as { n?: unknown; own?: unknown };
    if (!shaped(value, own === undefined ? ['t', 'n'] : ['t', 'n', 'own'])) return end('protocol', 'the child wrote a state that carries more or less than its tick');
    if (own !== undefined && typeof own !== 'string') return end('protocol', 'the child wrote a state whose own is no text');
    const at = unanswered.findIndex((tick) => tick.n === n);
    // An answer to a tick answers every older one.
    if (at >= 0) unanswered.splice(0, at + 1);
    value = { t: 'state', n, s: own === undefined ? still() : { ...still(), own: bytesOf(own) } };
  } else if (t === 'claim') {
    const { spot } = value as { spot?: unknown };
    if (typeof spot !== 'string') return end('protocol', 'the child wrote a claim whose spot is no text');
    value = { ...(value as object), spot: bytesOf(spot) };
  } else if (t === 'fetch') {
    const { body } = value as { body?: unknown };
    if (body !== null && typeof body !== 'string') return end('protocol', 'the child wrote a request whose body is neither text nor null');
    if (typeof body === 'string') value = { ...(value as object), body: bytesOf(body) };
  }
  waits = true;
  port.onmessage?.({ data: value, ports: [] } as unknown as MessageEvent);
  if (waits && !ending) handing ??= setTimeout(handOn, Math.max(0, framedAt + HAND_ON_MS - now()));
}

child.stdout.on('data', (chunk: Buffer) => {
  if (ending) return;
  const at = now();
  // A check's child is counted over its whole life, a half's over each second.
  if (!checking && at - countedFrom >= 1000) { countedFrom = at; counted = 0; }
  counted += chunk.length;
  if (checking && counted > MAX_CHECK_BYTES) return end('flood', `the child of a check wrote more than ${MAX_CHECK_BYTES} bytes`);
  if (counted > MAX_BYTES_A_SECOND && !checking) return end('flood', `the child wrote more than ${MAX_BYTES_A_SECOND} bytes in a second`);
  let from = 0;
  for (let feed = chunk.indexOf(10, from); feed >= 0; feed = chunk.indexOf(10, from)) {
    const last = chunk.subarray(from, feed);
    if (heldBytes + last.length > MAX_LINE_BYTES) return end('protocol', `the child wrote a line of more than ${MAX_LINE_BYTES} bytes`);
    takeLine(heldBytes === 0 ? last : Buffer.concat([...held, last]));
    if (ending) return;
    held = [];
    heldBytes = 0;
    from = feed + 1;
  }
  if (from < chunk.length) {
    held.push(chunk.subarray(from));
    heldBytes += chunk.length - from;
    if (heldBytes > MAX_LINE_BYTES) return end('protocol', `the child wrote more than ${MAX_LINE_BYTES} bytes without ending a line`);
  }
});

child.stdout.on('end', () => {
  // A process that ended closes its output too: its exit says more, so it is waited for a moment.
  setTimeout(() => { if (!exited) end('exit', 'the child closed its output and went on running'); }, CLOSED_WAIT_MS);
});

// ------------------------------------------------------------------------------------------
// The engine's thread
// ------------------------------------------------------------------------------------------

let lastTick = 0;

parentPort!.on('message', (message: ToThread) => {
  if (message.t === 'stop') {
    // The engine asked for the end: it hears no `ended`, only `gone`.
    ending ??= { why: 'exit', message: 'stopped' };
    kill();
    if (child.pid === undefined) gone();
    return;
  }
  if (ending) return;
  if (message.t === 'event') return toGate({ t: 'net', host: NAME, down: { t: 'event', name: message.name, from: message.from, json: message.json } });
  if (message.t === 'things') return toGate({ t: 'net', host: NAME, down: { t: 'things', shape: message.shape, list: message.list } });
  if (message.t === 'fetched') return toGate({ t: 'net', host: NAME, down: message });
  // A tick's number rises: the gate tells an answer from a late one by it.
  if (!Number.isSafeInteger(message.n) || message.n <= lastTick) return;
  lastTick = message.n;
  const count = Math.min(MAX_PLAYERS, Math.floor(message.players.length / PLAYER.LENGTH));
  const f = new Float32Array(TICK.OTHERS + 1 + count * PLAYER.LENGTH);
  f[TICK.TIME] = message.time;
  f[TICK.DELTA] = message.delta;
  f[TICK.OTHERS] = count;
  f.set(message.players.subarray(0, count * PLAYER.LENGTH), TICK.OTHERS + 1);
  asked = { n: message.n, time: message.time, delta: message.delta };
  framedAt = now();
  // Nothing is smoothed at a host: whatever came is drawn on, which is what a moment without end says.
  toGate({ t: 'frame', n: message.n, entered: NAME, f, near: message.near.map(({ from, got }) => ({ from, moment: Infinity, got })) });
});

/** What waits at the gate is handed on, as a page's frame makes it: no tick goes out with it. */
function handOn(): void {
  handing = null;
  if (ending) return;
  framedAt = now();
  toGate({ t: 'frame', n: 0, entered: null, f: new Float32Array(0) });
}

const clock = checking ? setInterval(handOn, CLOCK_MS) : null;

let watchedAt = -Infinity;
let beatAt = -Infinity;

/** Looks at the times, and says that this thread runs. */
function watch(at: number): void {
  if (at - beatAt >= BEAT_MS) { beatAt = at; post({ t: 'beat' }); }
  if (ending) return;
  if (checking) {
    if (!begun && at - startedAt > given.readyMs) return end('time', `the child of a check was not ready after ${Math.round(given.readyMs)} ms${lastFailure ? `: ${lastFailure}` : ''}`);
  } else if (!built && at - startedAt > given.builtMs) return end('time', `the program's init had not returned after ${Math.round(given.builtMs)} ms`);
  if (unanswered.length > 0 && at - unanswered[0].at > given.tickMs) return end('time', `tick ${unanswered[0].n} was not answered within ${Math.round(given.tickMs)} ms`);
}

// Kill on the second consecutive miss. Keep the pipe open for a process already exiting
// so its final diagnostic reaches the gate before `close` reports the cause.
let missed = false;

/** Looks at the child's memory. Returns how long that can wait now, in milliseconds. */
function measure(): number {
  if (ending || monitorKill || over || child.pid === undefined) return MEMORY_REST_MS;
  const resident = residentBytes(child.pid);
  if (resident === null && missed) {
    try { monitorKill = child.kill('SIGKILL'); } catch { end('memory', 'the system stopped reporting the memory of the child'); }
    return MEMORY_REST_MS;
  }
  missed = resident === null;
  if (resident === null) return MEMORY_WATCH_MS;
  if (resident > MAX_RESIDENT_BYTES) end('memory', `the child holds ${resident} bytes of memory, over the ${MAX_RESIDENT_BYTES} it may`);
  return Math.min(MEMORY_REST_MS, Math.max(MEMORY_WATCH_MS, (MAX_RESIDENT_BYTES - resident) / FILL_BYTES_A_MS));
}

let looking: ReturnType<typeof setTimeout>;

(function look(): void {
  const wait = measure();
  const at = now();
  if (at - watchedAt >= WATCH_MS) {
    watchedAt = at;
    watch(at);
  }
  looking = setTimeout(look, wait);
})();
