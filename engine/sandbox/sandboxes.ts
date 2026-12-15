// Where blocks' programs run: for each host a hidden frame with no origin and no network, alive for
// as long as the visit lasts, and one worker of the page's own, the gate, between all of them and the
// page. ./host.ts is this file with the real worker script and the real gate put in; the tests put
// in stand-ins, hostile ones among them.
//
//   the page (this file)
//     a hidden <iframe sandbox="allow-scripts" srcdoc>                      ./inside/frame.js
//       its policy: default-src 'none'; script-src 'sha256-...' 'unsafe-eval' blob:; worker-src blob:
//       which starts a classic worker from a blob: URL                      ./inside (workerSource)
//         three.js core, the node kit, and the host's program
//     a MessageChannel: one end through the frame to that worker, the other to the gate
//   the gate (./gate.ts, ./checks.ts): every message of the program is checked there
//
// THE FRAME'S POLICY IS THE WALL. A program in there has no origin, so no storage and none of the
// page's; no connection of any kind; no DOM; and no thread the page needs. It may evaluate code
// ('unsafe-eval') and keeps its timers, and it lives for as long as the visit does. It speaks over a
// port that ends in the gate, so that the page's thread hears nothing a stranger sent but the two
// words of the start and the end: a long message would hold the page's thread while it is copied.
// What a program can do is run and take memory, and the page cannot cap memory: about 2 GiB a second
// until the frame is gone. So the worst case is a crashed tab, which the crash guard (./guard.ts)
// lets an owner cause once and not on every reload.
//
// One sandbox belongs to one host, and it is the only kind there is: the block's outside is drawn in
// it before the inside is made (./wire.ts, rule 9), and a sandbox that was opened for the outside
// alone is closed by whoever opened it when the answer has come (./program.ts).
//
// A sandbox ends in one of two ways. **Stopped**: the page sends 'stop', the worker's own script
// answers 'stopped' and closes the worker, and the frame is removed on that answer. The page then
// knows that nothing of the host runs any more. **Ended for cause**: the protocol was broken, a
// clock ran out, or no 'stopped' came in time. The frame is removed at once, and the page knows
// nothing: a browser does not stop a worker that is inside one long call of the engine's own, so it
// may run on and take memory. The crash guard treats the two differently.
//
// A sandbox's life, as the page sees it:
//
// - `open`: the crash guard's mark is written (./guard.ts), then the frame is made.
// - The frame's window says 'ready', once: the worker's own script runs. The page makes the channel,
//   posts { t: 'port' } with one end into the frame, which moves it on to the worker, and hands the
//   other end to the gate with the program's files. Only now does any code of the host run.
// - `close`: the page posts 'stop' into the frame; the worker's own script answers 'stopped' and
//   does nothing more; the frame is removed and the mark is taken out. No 'stopped' within
//   `STOP_MS`: the frame is removed for cause.
// - Any other window message from the frame, at any time, ends the sandbox for cause; so does a
//   breach the gate found, and an outside that did not come in time. For cause means: the frame is
//   removed at once, which is the only kill there is, and since a worker inside one long call may run
//   on regardless, the guard keeps the host's mark as a late one for ten minutes.
//
// The channel. What a program says to the other end of its block comes up in its batches (`out`), and
// what the other end says goes down through `net`; the visitor's use of an action goes down through
// `act`. Both are handed to the gate and to nothing else: the gate decides what reaches the sandbox
// (./wire.ts, rules 7 and 8), and nothing is passed to a sandbox that is not running.
//
// The outside. `open` says whether the program's outside phase is wanted and whether its inside is
// (`run`). The answer of the phase comes through `onoutside`, apart from the batches. `place` holds a
// raw mesh the page kept to the same rule, in the gate, with no sandbox: its answer comes through
// `onplaced`.
//
// One host, one sandbox after the other. A block's program that is started again gets a new sandbox
// under the same host's name, while the gate may still have a word of the old one on its way to the
// page. So each sandbox is opened under a number of its own, the gate writes that number into
// everything it posts of the sandbox, and the page takes a batch, an outside or an end only if it
// carries the number of the sandbox that runs for the host now. Without it the outside of the old
// version, placed for the old box, could be taken for the new one's.
//
// What `onended` says: `protocol`, `flood` and `clock` as the gate found them, or `protocol` for a
// wrong window message, a sandbox that did not start, or a gate that failed; `limit` for a program
// larger than `programBytes`, which is never started. A sandbox the page closed itself ends without
// a word.

import { hold, release, skippedFor } from './guard';
import frameJs from './inside/frame.js?raw';
import type { FromGate, LimitName, NetDown, RawMesh, ReportKind, Role, ToGate } from './wire';

/** A program's files by path, and the path of the one that is run. Their buffers are moved away by `open`. */
export interface ProgramFiles { main: string; files: [path: string, bytes: Uint8Array][] }
export type Batch = Extract<FromGate, { t: 'batch' }>;
/** What of a program is run: its outside phase, its inside, or both, and the name of its version (the manifest's name, 32 bytes), which starts the numbers its `outside` is given in place of chance. */
export interface Run { outside: boolean; init: boolean; name: Uint8Array }

/** The sandboxes of the blocks being visited, and the gate between them and the page. */
export interface RuntimeHost {
  /**
   * Starts a host's program. `owner` is the identity the crash guard keeps its mark by. `run` says
   * what of the program is wanted (wire.ts, the `start`): with `outside`, its `outside` is called
   * before anything else and `onoutside` hears the answer; without `init`, nothing follows that, and
   * the caller closes the sandbox. `run.name` is copied. False: the guard skips this owner for now.
   */
  open(host: string, owner: string, program: ProgramFiles, size: [number, number, number], run: Run): boolean;
  enter(host: string): void;
  leave(host: string): void;
  close(host: string): void;
  /** Once for each animation frame, before drawing. `f` is the tick's floats (wire.ts TICK); it is copied. */
  frame(n: number, entered: string | null, f: Float32Array): void;
  report(host: string, kind: ReportKind, about: number, message: string): void;
  /**
   * Hands a message of the other end of the block to this host's sandbox: `welcome`, `patch`, `event`
   * or `offline` (wire.ts NetDown). The gate passes it down only if it is as the wire says, so this
   * may be called with what a far machine wrote. Nothing happens for a host whose sandbox is not running.
   */
  net(host: string, down: NetDown): void;
  /**
   * The visitor used the action `id` of this host's program. The gate passes it down only for an
   * action that is there, while the visitor is inside, and a few times a second (wire.ts ToGate).
   */
  act(host: string, id: number): void;
  /**
   * Holds a raw mesh to the rule of a block's outside for a box of this `size`, in the gate, with no
   * sandbox (wire.ts ToGate `place`). `id` is the caller's, and `onplaced` answers with it. The mesh
   * is copied to the gate: the caller keeps its own. Throws, and answers nothing, if the mesh cannot
   * be copied at all.
   */
  place(id: number, raw: RawMesh, size: [number, number, number]): void;
  /** What the page draws with, as every program started from now on is told (`block.backend`). */
  backend: 'webgpu' | 'webgl2';
  onbatch: (batch: Batch) => void;
  /** The answer of a host's outside phase (wire.ts FromGate `outside`), once for a sandbox opened with `run.outside`. */
  onoutside: (host: string, message: Extract<FromGate, { t: 'outside' }>) => void;
  /** The answer to a `place`. One whose gate failed before it answered comes with neither a mesh nor a refusal. */
  onplaced: (message: Extract<FromGate, { t: 'placed' }>) => void;
  onended: (host: string, why: string, message: string) => void;
}

/** What differs between the real thing and a test. */
export interface Parts {
  /** Makes the gate's worker (./gate.ts). */
  gate(): Worker;
  /** The whole text of the sandbox worker's script (./inside). */
  workerSource(): string;
  /**
   * Which end of their blocks these sandboxes are. The page leaves it out: every program it runs is a
   * visitor's copy, and a block's host half runs in the host's own process. A test names `host` to
   * try that role's rules in a browser.
   */
  role?: Role;
}

/** How long a worker has to answer 'stop', and how long a frame has to say 'ready', in milliseconds. */
export const STOP_MS = 1000;
export const START_MS = 10_000;

/** Text as a string literal that may stand in an inline script: no `<`, so nothing in it can close the script. */
const literal = (value: unknown) => JSON.stringify(value).replace(/</g, '\\u003c');

/** The frame's document: its policy, and its one script, which the policy allows by hash. */
async function frameHtml(workerSource: string): Promise<string> {
  const script = `const MV_WORKER = ${literal(workerSource)};\n${frameJs}`;
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(script)));
  let binary = '';
  for (const byte of digest) binary += String.fromCharCode(byte);
  const policy = `default-src 'none'; script-src 'sha256-${btoa(binary)}' 'unsafe-eval' blob:; worker-src blob:`;
  return `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${policy}"><script>${script}</script>`;
}

/** One host's sandbox. */
interface Box {
  host: string;
  owner: string;
  /** The number this sandbox is opened under at the gate, and no other sandbox of this page is. */
  opening: number;
  /** `starting` until the frame says 'ready', `stopping` once it was told to stop and until it is removed, which is `ended`. */
  state: 'starting' | 'running' | 'stopping' | 'ended';
  frame: HTMLIFrameElement | undefined;
  program: ProgramFiles | undefined;
  run: Run;
  size: [number, number, number];
  inside: boolean;
  clock: number | undefined;
  listener: (event: MessageEvent) => void;
}

/** The sandboxes and their gate, made of these parts. */
export function createSandboxes(limits: Record<LimitName, number>, backend: 'webgpu' | 'webgl2', parts: Parts): RuntimeHost {
  const boxes = new Map<string, Box>();
  /** The meshes handed to the gate to be placed and not answered yet, by the caller's id. */
  const placing = new Set<number>();
  /** How many sandboxes were made so far: the next one's number at the gate. */
  let openings = 0;
  let gate: Worker | undefined;
  let html: Promise<string> | undefined;

  const toGate = (message: ToGate, transfer: Transferable[] = []) => gate?.postMessage(message, transfer);

  function theGate(): Worker {
    if (gate) return gate;
    const made = parts.gate();
    made.onmessage = (event: MessageEvent<FromGate>) => {
      // The gate is the page's own: what it posts is believed.
      const message = event.data;
      if (message.t === 'placed') {
        if (placing.delete(message.id)) api.onplaced(message);
        return;
      }
      const box = boxes.get(message.host);
      // A word of a sandbox that is gone, also one whose host has a new sandbox by now, is dropped.
      if (!box || box.state !== 'running' || message.opening !== box.opening) return;
      if (message.t === 'batch') return api.onbatch(message);
      if (message.t === 'outside') return api.onoutside(message.host, message);
      cause(box, message.why, message.message);
    };
    made.onerror = () => {
      if (gate !== made) return;
      gate = undefined;
      made.terminate();
      for (const box of [...boxes.values()]) cause(box, 'protocol', 'the gate failed');
      // Nobody will answer these any more.
      for (const id of [...placing]) {
        placing.delete(id);
        api.onplaced({ t: 'placed', id, placed: null, refused: null });
      }
    };
    return (gate = made);
  }

  /** Removes a sandbox's frame, which is the only kill there is. `stopped`: its worker said so itself, or no code of the host ran. */
  function remove(box: Box, stopped: boolean): void {
    if (box.state === 'ended') return;
    box.state = 'ended';
    clearTimeout(box.clock);
    removeEventListener('message', box.listener);
    box.frame?.remove();
    box.frame = undefined;
    box.program = undefined;
    if (boxes.get(box.host) === box) boxes.delete(box.host);
    release(box.owner, stopped);
  }

  /** Ends a sandbox for cause and says so. */
  function cause(box: Box, why: string, message: string): void {
    if (box.state === 'ended') return;
    const told = box.state !== 'stopping';
    const ran = box.state !== 'starting';
    if (ran) toGate({ t: 'close', host: box.host });
    remove(box, !ran);
    if (told) api.onended(box.host, why, message);
  }

  function heard(box: Box, data: unknown): void {
    if (box.state === 'starting' && data === 'ready') {
      clearTimeout(box.clock);
      box.state = 'running';
      const program = box.program;
      box.program = undefined;
      if (!program || !box.frame?.contentWindow) return cause(box, 'protocol', 'the sandbox lost its frame');
      const channel = new MessageChannel();
      // The frame has no origin, so none can be named. Its script moves the port on to the worker.
      box.frame.contentWindow.postMessage({ t: 'port' }, '*', [channel.port1]);
      const seed = crypto.getRandomValues(new Uint8Array(32));
      const { outside, init, name } = box.run;
      const moved = new Set<Transferable>([channel.port2, seed.buffer, name.buffer as ArrayBuffer]);
      for (const [, bytes] of program.files) moved.add(bytes.buffer as ArrayBuffer);
      toGate(
        { t: 'open', host: box.host, opening: box.opening, port: channel.port2, start: { t: 'start', main: program.main, files: program.files, size: box.size, limits, backend: api.backend, immersive: false, seed, role: parts.role ?? 'visitor', outside, init, name } },
        [...moved],
      );
      if (box.inside) toGate({ t: 'enter', host: box.host });
      return;
    }
    if (box.state === 'stopping' && data === 'stopped') return remove(box, true);
    // 'ready' once and 'stopped' once are all a frame says. Anything else ends it at its first message.
    cause(box, 'protocol', 'the sandbox posted a message nobody asked for');
  }

  const api: RuntimeHost = {
    open(host, owner, program, size, run) {
      if (skippedFor(owner) > 0) return false;
      const before = boxes.get(host);
      if (before) api.close(host);
      const box: Box = {
        // The name is the caller's to keep: the sandbox gets a copy, whose buffer is moved away.
        host, owner, opening: (openings += 1), state: 'starting', frame: undefined, program, run: { outside: run.outside === true, init: run.init === true, name: Uint8Array.from(run.name) }, size, inside: false, clock: undefined,
        // Only the frame's own window is heard: no other window can pass for it.
        listener: (event) => {
          if (box.frame && event.source === box.frame.contentWindow) heard(box, event.data);
        },
      };
      // The mark is held from before the frame is made until the worker says that it stopped.
      hold(owner);
      boxes.set(host, box);
      const bytes = program.files.reduce((sum, [, file]) => sum + file.byteLength, 0);
      if (bytes > limits.programBytes) {
        queueMicrotask(() => cause(box, 'limit', `the program is ${bytes} bytes, over the limit of ${limits.programBytes}`));
        return true;
      }
      theGate();
      (html ??= frameHtml(parts.workerSource())).then(
        (document_) => {
          if (box.state !== 'starting') return;
          box.clock = window.setTimeout(() => cause(box, 'protocol', `the sandbox did not start within ${START_MS} ms`), START_MS);
          addEventListener('message', box.listener);
          box.frame = document.createElement('iframe');
          // Never allow-same-origin: without it the frame has an origin of its own that nothing else has.
          box.frame.setAttribute('sandbox', 'allow-scripts');
          box.frame.style.display = 'none';
          box.frame.srcdoc = document_;
          document.body.append(box.frame);
        },
        (error) => cause(box, 'protocol', `the sandbox could not be made: ${error}`),
      );
      return true;
    },
    enter(host) {
      const box = boxes.get(host);
      if (!box) return;
      box.inside = true;
      if (box.state === 'running') toGate({ t: 'enter', host });
    },
    leave(host) {
      const box = boxes.get(host);
      if (!box) return;
      box.inside = false;
      if (box.state === 'running') toGate({ t: 'leave', host });
    },
    close(host) {
      const box = boxes.get(host);
      if (!box) return;
      boxes.delete(host);
      // No 'ready' yet: no code of the host ran, and the frame goes at once.
      if (box.state !== 'running') return remove(box, true);
      toGate({ t: 'close', host });
      box.state = 'stopping';
      box.clock = window.setTimeout(() => remove(box, false), STOP_MS);
      box.frame?.contentWindow?.postMessage('stop', '*');
    },
    frame(n, entered, f) {
      toGate({ t: 'frame', n, entered, f });
    },
    report(host, kind, about, message) {
      if (boxes.get(host)?.state === 'running') toGate({ t: 'report', host, kind, about, message });
    },
    net(host, down) {
      if (boxes.get(host)?.state === 'running') toGate({ t: 'net', host, down });
    },
    act(host, id) {
      if (boxes.get(host)?.state === 'running') toGate({ t: 'act', host, id });
    },
    place(id, raw, size) {
      theGate();
      // A mesh that cannot be copied to the gate (a buffer that was moved away, a thing that is no
      // data) throws here, to the caller, and nobody will answer it: it is not written down.
      toGate({ t: 'place', id, size, mesh: raw });
      placing.add(id);
    },
    backend,
    onbatch: () => {},
    onoutside: () => {},
    onplaced: () => {},
    onended: () => {},
  };
  return api;
}
