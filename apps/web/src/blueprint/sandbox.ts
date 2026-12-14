// Where a host's blueprints run at a visitor: a hidden frame with no origin and no network, ended
// by removing it (decision 42).
//
//   the page
//     posts to a hidden <iframe sandbox="allow-scripts" srcdoc>             ./inside/frame.js
//       its policy: default-src 'none'; script-src 'sha256-...' blob:; worker-src blob:
//       which starts a classic worker from a blob: URL                      ./inside/worker.js
//         writer.js and prelude.js, the host's own files (crates/blueprint/js)
//         import(blob: URL of the module's source), then mvBuild
//
// The frame's policy is the wall. A module in there has no origin, so no storage and none of the
// page's; no connection of any kind; no DOM; and no thread the page needs. The worker's script
// leaves it nothing to send, since a long message would hold the page's thread while it is
// copied. What a module can do is run and take memory, and the page cannot cap memory: about
// 2 GiB a second until the frame is gone. So the budgets are short clocks, and the worst case is
// a crashed tab (decision 18), which the crash guard below lets a host cause once and not on
// every reload.
//
// One sandbox belongs to one host. A **pass** is one frame's life: it opens with the first build
// asked after the last pass ended and is over when the page says so or when the frame is ended
// for cause. Its builds share the worker's realm, so a host's modules can disturb each other and
// nobody else, and a new pass gets a fresh frame.
//
// A pass ends in one of two ways. **Stopped**: the page says that the pass is over and sends
// 'stop', the worker's own script answers 'stopped' and closes the worker, and the frame is
// removed on that answer. The page then knows that nothing of the host runs any more. **Ended for
// cause**: a build ran over its clock, the protocol was broken, or no 'stopped' came in time. The
// frame is removed at once, and the page knows nothing: Chromium does not stop a worker that is
// inside one long call of the engine's own, so it may run on and take memory. The crash guard
// below treats the two differently. No frame is made while another one waits for its 'stopped',
// so that what one host left behind is ended before the next host's pass opens.
//
// The page believes nothing that comes out. Here only the shape and the length of an answer are
// checked, and anything else ends the frame, as does any message nobody asked for, should a
// module find a way to send one. Whether the bytes are a mesh is for the check (mv_mesh::place)
// in the page's own worker.

import preludeJs from '../../../../crates/blueprint/js/prelude.js?raw';
import writerJs from '../../../../crates/blueprint/js/writer.js?raw';
import frameJs from './inside/frame.js?raw';
import workerJs from './inside/worker.js?raw';
import type { Built, Job, PageLimits } from './protocol';

/** The sandbox of one host. */
export interface Sandbox {
  /** Whether the frame of the open pass was sent this blob. A new pass holds none. */
  holds(hash: string): boolean;
  /**
   * Runs one build and resolves with its answer, never rejects. `blobs` is `[hash, bytes]` for
   * each blob of the job that the frame does not hold; their buffers are moved away. One build at
   * a time: the next is asked when this one has answered.
   */
  build(job: Job, blobs: [string, Uint8Array][]): Promise<Built>;
  /**
   * The pass is over, or the host is gone. The frame is removed when its worker has said that it
   * stopped, which an honest one does within milliseconds, or when its time to say so is over.
   */
  end(): void;
}

/** What the keys the crash guard keeps its marks under in localStorage begin with. Each page has a key of its own. */
const GUARD_KEY = 'mv.blueprint-guard.';
/** The most characters kept of a failure's kind and of its message, which are a stranger's text. */
const MAX_KIND_CHARS = 32;
const MAX_MESSAGE_CHARS = 300;

// ---- the crash guard ----
//
// A page that starts and finds a mark knows that a page before it ended while that host's code
// ran, or may have run, and runs none of that host's code for ten minutes.
//
// Before a host's pass is given its frame the page writes the identity the bubble belongs to, and
// the time, to localStorage. What becomes of the mark depends on how the pass ends:
//
// - Stopped: the worker said so, and the mark is taken out at once. An honest host therefore
//   carries no mark into the next host's pass, and a crash during that pass is not put down to it.
// - Ended for cause: the worker may still run, so the mark is kept as a late mark for
//   `crashSkipMs`, ten minutes, after the frame was removed. No time is long enough for certain,
//   since one call of the engine's own can be made as slow as its module likes before it takes
//   memory. Ten minutes is the time a host that is caught is kept out, so a host that waits it
//   out kills the tab no more often than one that is caught does.
// - No job was sent: no code of the host ran, and the mark is taken out at once.
//
// A page that is left in the ordinary way did not crash. It takes the marks of its open passes
// with it and says in its key that it left. Its late marks stay, since after a reload the worker
// may live on in the same process of the browser: the next page takes them over as its own, and
// skips nobody for them unless it crashes in turn.
//
// Each page writes a key of its own, so two tabs never write over each other's marks. A page
// that starts reads every key. It cannot tell a tab that crashed from one that is still open, so
// a tab that starts while another holds a mark skips that host too: that is the price of using
// the one store that outlives a crashed tab. What it read it keeps in its own key and removes
// the other, so a mark is found once. A tab that is still open writes its key again with its
// next mark.

/** What a page keeps under its key. */
interface Marks {
  /** Whose pass is open since when. */
  building: Record<string, number>;
  /** Whose pass was ended for cause, and until when its worker is held to be able to kill the tab. */
  late: Record<string, number>;
  /** Whose mark a page found when it started, and when. */
  found: Record<string, number>;
  /** The page was left in the ordinary way. */
  left: boolean;
}

function readMarks(key: string): Marks {
  const times = (value: unknown): Record<string, number> =>
    typeof value === 'object' && value !== null
      ? Object.fromEntries(Object.entries(value).filter((entry): entry is [string, number] => typeof entry[1] === 'number'))
      : {};
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(key) ?? '{}');
    const marks = typeof stored === 'object' && stored !== null ? (stored as Record<string, unknown>) : {};
    return { building: times(marks.building), late: times(marks.late), found: times(marks.found), left: marks.left === true };
  } catch {
    return { building: {}, late: {}, found: {}, left: false };
  }
}

/** This page's own key. */
const ownKey = GUARD_KEY + Math.random().toString(36).slice(2) + Date.now().toString(36);
/** Whose mark this page found when it started, or an earlier page did, and when. */
const found = new Map<string, number>();
/** Who this page builds for now: how many passes hold the mark, and since when. */
const building = new Map<string, { holders: number; since: number }>();
/** Whose pass was ended for cause, and until when the mark is kept. */
const late = new Map<string, number>();
/** Whether this page was left in the ordinary way. A page that comes back from the browser's cache is there again. */
let left = false;

function writeMarks(): void {
  const marks: Marks = {
    building: Object.fromEntries(Array.from(building, ([owner, mark]) => [owner, mark.since])),
    late: Object.fromEntries(late),
    found: Object.fromEntries(found),
    left,
  };
  try {
    if (building.size + late.size + found.size === 0) localStorage.removeItem(ownKey);
    else localStorage.setItem(ownKey, JSON.stringify(marks));
  } catch {
    // A browser that keeps nothing has no identity to lose either, and no guard.
  }
}

/** Takes a late mark out when its time is over. */
function expire(owner: string, until: number): void {
  // A timer waits for at most 2^31 ms, which is more than any time a mark is kept for.
  setTimeout(() => {
    if (late.get(owner) !== until) return;
    late.delete(owner);
    writeMarks();
  }, Math.min(Math.max(0, until - Date.now()), 2 ** 31 - 1));
}

{
  const now = Date.now();
  let keys: string[] = [];
  try {
    keys = Array.from({ length: localStorage.length }, (_, at) => localStorage.key(at) ?? '').filter((key) => key.startsWith(GUARD_KEY));
  } catch {
    // No store, no guard.
  }
  for (const key of keys) {
    const marks = readMarks(key);
    for (const [owner, at] of Object.entries(marks.found)) found.set(owner, Math.max(found.get(owner) ?? 0, Math.min(at, now)));
    const lasting = Object.entries(marks.late).filter(([, until]) => until > now);
    if (marks.left) {
      // That page did not crash. A worker it ended for cause may still run, so its late marks are this page's now.
      for (const [owner, until] of lasting) late.set(owner, Math.max(late.get(owner) ?? 0, until));
    } else {
      // That page crashed, or is another tab that is still open: every host whose pass was open or was ended for cause is skipped.
      for (const owner of [...Object.keys(marks.building), ...lasting.map(([owner]) => owner)]) found.set(owner, now);
    }
    try {
      localStorage.removeItem(key);
    } catch {
      // It is read again by the next page, which skips the same hosts.
    }
  }
  for (const [owner, until] of late) expire(owner, until);
  if (keys.length > 0) writeMarks();
  addEventListener('pagehide', () => {
    building.clear();
    left = true;
    writeMarks();
  });
  addEventListener('pageshow', (event) => {
    if (!event.persisted) return;
    left = false;
    writeMarks();
  });
}

/** How long this owner's code is still skipped, in milliseconds. Zero: it is not. */
function skippedFor(owner: string, limits: PageLimits): number {
  const at = found.get(owner);
  if (at === undefined) return 0;
  const left = at + limits.crashSkipMs - Date.now();
  if (left > 0) return left;
  found.delete(owner);
  writeMarks();
  return 0;
}

/** The owners whose code is skipped now, each with the milliseconds left: what the panel says. */
export function skipped(limits: PageLimits): [string, number][] {
  return Array.from(found.keys(), (owner): [string, number] => [owner, skippedFor(owner, limits)]).filter(([, left]) => left > 0);
}

/** A pass of this owner opens: its mark is written before any of its code runs. */
function hold(owner: string): void {
  const mark = building.get(owner);
  if (mark) mark.holders += 1;
  else {
    building.set(owner, { holders: 1, since: Date.now() });
    writeMarks();
  }
}

/**
 * A pass of this owner is over. `stopped` says that its worker runs no more, or ran none of the
 * owner's code. Otherwise the mark is kept as a late one for `crashSkipMs` from now.
 */
function release(owner: string, stopped: boolean, limits: PageLimits): void {
  if (!stopped) {
    const until = Date.now() + limits.crashSkipMs;
    late.set(owner, until);
    expire(owner, until);
  }
  const mark = building.get(owner);
  if (mark && (mark.holders -= 1) <= 0) building.delete(owner);
  writeMarks();
}

// ---- a host's time ----

/** The passes each owner's sandboxes ran, as `[began, ended]` on the page's clock, oldest first. */
const spent = new Map<string, [number, number][]>();

/** How much sandbox time this owner used within the window that ends now, in milliseconds. */
function used(owner: string, limits: PageLimits): number {
  const from = performance.now() - limits.hostWindowMs;
  const spans = (spent.get(owner) ?? []).filter(([, ended]) => ended > from);
  spent.set(owner, spans);
  return spans.reduce((sum, [began, ended]) => sum + ended - Math.max(began, from), 0);
}

// ---- the frame ----

/** Text as a string literal that may stand in an inline script: no `<`, so nothing in it can close the script. */
const literal = (value: unknown) => JSON.stringify(value).replace(/</g, '\\u003c');

let html: Promise<string> | undefined;

/** The frame's document: its policy, and its one script, which the policy allows by hash. */
function frameHtml(): Promise<string> {
  html ??= (async () => {
    const worker = `const MV_SCRIPTS = ${JSON.stringify([writerJs, preludeJs])};\n${workerJs}`;
    const script = `const MV_WORKER = ${literal(worker)};\n${frameJs}`;
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(script));
    const hash = btoa(String.fromCharCode(...new Uint8Array(digest)));
    const policy = `default-src 'none'; script-src 'sha256-${hash}' blob:; worker-src blob:`;
    return `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${policy}"><script>${script}</script>`;
  })();
  return html;
}

/** Resolves when the page is shown again. */
function shown(): Promise<void> {
  return new Promise((done) => {
    const seen = () => {
      if (document.hidden) return;
      document.removeEventListener('visibilitychange', seen);
      done();
    };
    document.addEventListener('visibilitychange', seen);
  });
}

/** What a build that is out waits with. */
interface Waiting {
  id: number;
  message: unknown;
  moved: ArrayBuffer[];
  done(built: Built): void;
}

/** One frame's life. */
interface Pass {
  /**
   * `starting` until the worker inside says it is ready, `busy` while a build is out, `stopping`
   * once the worker was told to stop and until the frame is removed, which is `ended`.
   */
  state: 'starting' | 'idle' | 'busy' | 'stopping' | 'ended';
  frame: HTMLIFrameElement | undefined;
  /** When the frame was made, on the page's clock. Nothing until then. */
  began: number | undefined;
  /** The worker said that it is ready. A host is charged for no pass in which it did not: none of its code ran in it. */
  ready: boolean;
  /** A job was sent, so code of the host may have run. */
  ran: boolean;
  /** While `stopping`: the build that was out when the pass was ended still owes its answer, which nobody waits for. */
  owed: boolean;
  /** The hashes of the blobs the frame was sent. */
  held: Set<string>;
  passClock: number | undefined;
  /** The clock of the build that is out. While `stopping` it is the time the worker has left to say that it stopped. */
  buildClock: number | undefined;
  waiting: Waiting | undefined;
  /** Once ended: what every later build of the pass is answered. */
  why: { kind: string; message: string };
  /** Resolves when the frame is removed, and `gone` says that it is. */
  over: Promise<void>;
  gone(): void;
  listener: (event: MessageEvent) => void;
}

const count = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && value >= 0;

/**
 * Reads the answer to the build with this id. Gives a sentence in place of it when the message
 * is not an answer of one of the two shapes ./inside/worker.js posts. Structured data has no
 * getters, so reading it runs none of a stranger's code.
 */
function answer(data: unknown, id: number, limits: PageLimits): Built | string {
  if (typeof data !== 'object' || data === null || (data as { id?: unknown }).id !== id) return 'the sandbox posted a message nobody asked for';
  const { buffer, vertices, triangles, kind, message, line, column } = data as Record<string, unknown>;
  if (buffer !== undefined) {
    if (!(buffer instanceof ArrayBuffer) || !count(vertices) || !count(triangles)) return 'the sandbox posted an answer of the wrong shape';
    if (buffer.byteLength > limits.maxMeshLen) return `the sandbox posted ${buffer.byteLength} bytes, more than a mesh at its caps has`;
    return { ok: true, vertices, triangles, buffer };
  }
  if (typeof kind !== 'string' || typeof message !== 'string') return 'the sandbox posted an answer of the wrong shape';
  return {
    ok: false,
    kind: kind.slice(0, MAX_KIND_CHARS),
    message: message.slice(0, MAX_MESSAGE_CHARS),
    line: count(line) ? line : undefined,
    column: count(column) ? column : undefined,
    ended: false,
    retry: false,
  };
}

/** Resolves when no frame waits for its worker to say that it stopped. A new pass gets its frame after that. */
let quiet: Promise<unknown> = Promise.resolve();

/**
 * The sandbox of one host. `owner` is the identity its bubble belongs to, which the crash guard
 * and the host's budget of time are kept by.
 */
export function createSandbox(owner: string, limits: PageLimits): Sandbox {
  let pass: Pass | undefined;
  let nextId = 1;
  /** How often the page ended a pass: a build that waited for the page to be shown is not run if the pass it was asked in is over. */
  let ends = 0;

  /**
   * Removes a pass's frame, which is the only kill there is. `stopped` says that the worker said
   * so itself. If it did not, and was sent a job, it may run on, and the crash guard keeps its mark.
   */
  function remove(p: Pass, stopped: boolean): void {
    p.state = 'ended';
    clearTimeout(p.passClock);
    clearTimeout(p.buildClock);
    removeEventListener('message', p.listener);
    p.frame?.remove();
    p.frame = undefined;
    if (p.began === undefined) return;
    if (p.ready) spent.set(owner, [...(spent.get(owner) ?? []), [p.began, performance.now()]]);
    release(owner, stopped || !p.ran, limits);
    p.gone();
  }

  /**
   * Ends a pass. The build that is out is answered with `kind`, and every later build of the
   * pass with `later`. For `cause` the frame is removed at once. Without cause the worker is told
   * to stop and has the time of one build to say that it did: of the build that is out, which may
   * finish, or else of one from now.
   */
  function end(p: Pass, kind: string, message: string, cause: boolean, later = 'ended'): void {
    if (p.state === 'ended') return;
    if (p.state === 'stopping') {
      if (cause) remove(p, false);
      return;
    }
    const waiting = p.waiting;
    p.waiting = undefined;
    p.why = { kind: later, message };
    clearTimeout(p.passClock);
    if (cause || !p.ran) remove(p, false);
    else {
      p.owed = p.state === 'busy';
      if (!p.owed) p.buildClock = window.setTimeout(() => remove(p, false), limits.buildMs);
      p.state = 'stopping';
      quiet = Promise.all([quiet, p.over]);
      p.frame?.contentWindow?.postMessage('stop', '*');
    }
    // Only a build that ran over its own clock or broke the protocol is to blame. Anything else may be tried again.
    waiting?.done({ ok: false, kind, message, ended: true, retry: kind === later });
  }

  function send(p: Pass, waiting: Waiting): void {
    p.state = 'busy';
    p.ran = true;
    p.buildClock = window.setTimeout(() => end(p, 'clock', `the build ran over its ${limits.buildMs} ms`, true), limits.buildMs);
    // The frame has no origin, so no origin can be named. What goes in is the host's own content.
    p.frame?.contentWindow?.postMessage(waiting.message, '*', waiting.moved);
  }

  function heard(p: Pass, data: unknown): void {
    if (p.state === 'starting' && data === 'ready') {
      p.state = 'idle';
      p.ready = true;
      if (p.waiting) send(p, p.waiting);
      return;
    }
    if (p.state === 'stopping') {
      if (data === 'stopped') return remove(p, true);
      // The one answer that was still owed is let through unread. Anything more ends the frame as below.
      if (p.owed) {
        p.owed = false;
        return;
      }
      return remove(p, false);
    }
    // Exactly one answer is owed, for the one build that is out. Anything else ends the frame at
    // once: a flood of messages is stopped by its first, not by a timer the flood itself delays.
    const waiting = p.waiting;
    const built = p.state === 'busy' && waiting ? answer(data, waiting.id, limits) : 'the sandbox posted a message nobody asked for';
    if (typeof built === 'string') return end(p, 'protocol', built, true);
    clearTimeout(p.buildClock);
    p.state = 'idle';
    p.waiting = undefined;
    waiting?.done(built);
  }

  function begin(): Pass {
    let gone = () => {};
    const p: Pass = {
      state: 'starting',
      frame: undefined,
      began: undefined,
      ready: false,
      ran: false,
      owed: false,
      held: new Set(),
      passClock: undefined,
      buildClock: undefined,
      waiting: undefined,
      why: { kind: 'ended', message: '' },
      over: new Promise<void>((done) => (gone = done)),
      gone: () => gone(),
      // Only the frame's own window is heard: no other window can pass for it.
      listener: (event) => {
        if (p.frame && event.source === p.frame.contentWindow) heard(p, event.data);
      },
    };
    if (skippedFor(owner, limits) > 0) {
      end(p, 'skipped', 'the page ended while this host was built, so its code is not run for a while', false, 'skipped');
      return p;
    }
    // The frame is made once no other waits for its worker to stop, and the pass's time and the host's run from then.
    Promise.all([frameHtml(), quiet]).then(
      ([document_]) => {
        if (p.state === 'ended') return;
        const left = Math.min(limits.passMs, limits.hostBudgetMs - used(owner, limits));
        if (left <= 0) return end(p, 'ended', `the host used its ${limits.hostBudgetMs} ms of building in ${limits.hostWindowMs} ms`, false);
        hold(owner);
        p.began = performance.now();
        p.passClock = window.setTimeout(() => end(p, 'ended', `the pass ran over its ${left} ms`, false), left);
        addEventListener('message', p.listener);
        p.frame = document.createElement('iframe');
        // Never allow-same-origin: without it the frame has an origin of its own that nothing else has.
        p.frame.setAttribute('sandbox', 'allow-scripts');
        p.frame.style.display = 'none';
        p.frame.srcdoc = document_;
        document.body.append(p.frame);
      },
      (error) => end(p, 'ended', `the sandbox could not be made: ${error}`, false),
    );
    return p;
  }

  function build(job: Job, blobs: [string, Uint8Array][]): Promise<Built> {
    // A hidden page's timers are held back, up to a minute each once it has been hidden for long,
    // and the clocks are timers. So no pass is opened in a hidden page: the build waits until the
    // page is shown. A pass that is open is short and runs on.
    if (!pass && document.hidden) {
      const asked = ends;
      return shown().then(() => (asked === ends ? build(job, blobs) : { ok: false, kind: 'ended', message: 'the pass is over', ended: true, retry: true }));
    }
    const p = (pass ??= begin());
    if (p.state === 'ended' || p.state === 'stopping') return Promise.resolve({ ok: false, ...p.why, ended: true, retry: true });
    if (p.waiting) throw new Error('a sandbox runs one build at a time');
    return new Promise((done) => {
      for (const [hash] of blobs) p.held.add(hash);
      const moved = new Set<ArrayBuffer>();
      for (const [, bytes] of blobs) if (bytes.buffer instanceof ArrayBuffer) moved.add(bytes.buffer);
      const message = { id: nextId, cap: limits.maxMeshLen, module: job.module, assets: job.assets, blobs, params: job.params, size: job.size, seed: job.seed };
      p.waiting = { id: nextId++, message, moved: [...moved], done };
      if (p.state === 'idle') send(p, p.waiting);
    });
  }

  return {
    holds: (hash) => pass !== undefined && pass.state !== 'ended' && pass.state !== 'stopping' && pass.held.has(hash),
    build,
    end() {
      ends += 1;
      if (pass) end(pass, 'ended', 'the pass is over', false);
      pass = undefined;
    },
  };
}
