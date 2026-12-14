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
// It follows ../blueprint/sandbox.ts, which holds the reasons for the frame and its policy. What is
// different for a program: it lives for the whole visit instead of one short pass, it may evaluate
// code ('unsafe-eval') and keeps its timers, and it speaks over a port that ends in the gate, so that
// the page's thread hears nothing a stranger sent but the two words of the start and the end.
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
//   breach the gate found. For cause means: the frame is removed at once, which is the only kill
//   there is, and since a worker inside one long call may run on regardless, the guard keeps the
//   host's mark as a late one for ten minutes.
//
// What `onended` says: `protocol` and `flood` as the gate found them, or `protocol` for a wrong
// window message, a sandbox that did not start, or a gate that failed; `limit` for a program larger
// than `programBytes`, which is never started. A sandbox the page closed itself ends without a word.

import { skipped as blueprintsSkipped } from '../blueprint/sandbox';
import type { PageLimits } from '../blueprint/protocol';
import { CRASH_SKIP_MS, hold, release, skippedFor } from './guard';
import frameJs from './inside/frame.js?raw';
import type { FromGate, LimitName, ReportKind, ToGate } from './wire';

/** A program's files by path, and the path of the one that is run. Their buffers are moved away by `open`. */
export interface ProgramFiles { main: string; files: [path: string, bytes: Uint8Array][] }
export type Batch = Extract<FromGate, { t: 'batch' }>;

/** The sandboxes of the blocks being visited, and the gate between them and the page. */
export interface RuntimeHost {
  /** Starts a host's program. `owner` is the identity the crash guard keeps its mark by. False: the guard skips this owner for now. */
  open(host: string, owner: string, program: ProgramFiles, size: [number, number, number]): boolean;
  enter(host: string): void;
  leave(host: string): void;
  close(host: string): void;
  /** Once for each animation frame, before drawing. `f` is the tick's floats (wire.ts TICK); it is copied. */
  frame(n: number, entered: string | null, f: Float32Array): void;
  report(host: string, kind: ReportKind, about: number, message: string): void;
  onbatch: (batch: Batch) => void;
  onended: (host: string, why: string, message: string) => void;
}

/** What differs between the real thing and a test. */
export interface Parts {
  /** Makes the gate's worker (./gate.ts). */
  gate(): Worker;
  /** The whole text of the sandbox worker's script (./inside). */
  workerSource(): string;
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
  /** `starting` until the frame says 'ready', `stopping` once it was told to stop and until it is removed, which is `ended`. */
  state: 'starting' | 'running' | 'stopping' | 'ended';
  frame: HTMLIFrameElement | undefined;
  program: ProgramFiles | undefined;
  size: [number, number, number];
  inside: boolean;
  clock: number | undefined;
  listener: (event: MessageEvent) => void;
}

/** The sandboxes and their gate, made of these parts. */
export function createSandboxes(limits: Record<LimitName, number>, backend: 'webgpu' | 'webgl2', parts: Parts): RuntimeHost {
  const boxes = new Map<string, Box>();
  let gate: Worker | undefined;
  let html: Promise<string> | undefined;

  const toGate = (message: ToGate, transfer: Transferable[] = []) => gate?.postMessage(message, transfer);

  function theGate(): Worker {
    if (gate) return gate;
    const made = parts.gate();
    made.onmessage = (event: MessageEvent<FromGate>) => {
      // The gate is the page's own: what it posts is believed.
      const message = event.data;
      const box = boxes.get(message.host);
      if (!box || box.state !== 'running') return;
      if (message.t === 'batch') return api.onbatch(message);
      cause(box, message.why, message.message);
    };
    made.onerror = () => {
      if (gate !== made) return;
      gate = undefined;
      made.terminate();
      for (const box of [...boxes.values()]) cause(box, 'protocol', 'the gate failed');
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
      const moved = new Set<Transferable>([channel.port2, seed.buffer]);
      for (const [, bytes] of program.files) moved.add(bytes.buffer as ArrayBuffer);
      toGate(
        { t: 'open', host: box.host, port: channel.port2, start: { t: 'start', main: program.main, files: program.files, size: box.size, limits, backend, immersive: false, seed } },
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
    open(host, owner, program, size) {
      if (skippedFor(owner) > 0) return false;
      // A host whose blueprint was running when a page died is not given a program either.
      if (blueprintsSkipped({ crashSkipMs: CRASH_SKIP_MS } as PageLimits).some(([skipped]) => skipped === owner)) return false;
      const before = boxes.get(host);
      if (before) api.close(host);
      const box: Box = {
        host, owner, state: 'starting', frame: undefined, program, size, inside: false, clock: undefined,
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
    onbatch: () => {},
    onended: () => {},
  };
  return api;
}
