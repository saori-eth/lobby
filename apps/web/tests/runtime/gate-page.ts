// The page of the gate's tests (gate.mjs drives it through `window.mvt`).
//
// It makes sandboxes as the real page does (engine/sandbox/sandboxes.ts: the real frame, the real
// policy, the real crash guard) with two stand-ins: the gate runs a stand-in table of operations
// (./gate-worker.ts), and the worker inside the frame is the few lines below in place of three.js and
// the runtime. That worker speaks the start-up words honestly and then runs the "program" it is sent
// as a function, with the port in its hand: so every test case is a few lines that say what a sandbox
// sends, honest or hostile, and they run where a real program would.

import { NOTHING, writeGiven } from 'mv-engine/sandbox/control';
import type { Given } from 'mv-engine/sandbox/control';
import { settled, skipped } from 'mv-engine/sandbox/guard';
import { createSandboxes } from 'mv-engine/sandbox/sandboxes';
import type { Batch, RuntimeHost } from 'mv-engine/sandbox/sandboxes';
import { LIMITS, TICK } from 'mv-engine/sandbox/wire';
import type { FromGate, NetDown, RawMesh, Role } from 'mv-engine/sandbox/wire';

/** The stand-in for the sandbox worker's script: 'ready', the port, then the program, and 'stopped' on 'stop' unless the program made it deaf. */
const STANDIN = `(() => {
  'use strict';
  const post = self.postMessage.bind(self);
  let port = null;
  self.onmessage = (event) => {
    const data = event.data;
    if (data && data.t === 'port') {
      port = event.ports[0];
      port.onmessage = (e) => {
        const d = e.data;
        if (d.t === 'start') new Function('port', 'start', 'post', new TextDecoder().decode(d.files[0][1]))(port, d, post);
        else if (self.__down) self.__down(d);
      };
    } else if (data === 'stop' && !self.__deaf) post('stopped');
  };
  post('ready');
})();`;

/** What stands in front of every test program: the shortest honest things, to be bent by each case. */
const PRELUDE = `
const up = (message, transfer) => port.postMessage(message, transfer || []);
const make = (...items) => up({ t: 'make', items });
const log = (text) => up({ t: 'log', level: 0, text: String(text) });
const attr = (a, n = 3, inst = false) => ({ a, n, norm: false, inst });
const tri = (id, vertices = 3) => ({ k: 'geom', id, attrs: { position: attr(new Float32Array(vertices * 3)) }, index: null, range: null, sphere: [0, 0, 0, 1] });
const mat = (id, type = 'basic') => ({ k: 'mat', id, name: 'm', type, num: {}, colors: {}, flags: 0, maps: {}, nodes: {} });
const obj = (id, slot, geom = 1, m = 1) => ({ k: 'obj', id, name: 'o', kind: 'mesh', geom, mat: m, slot, flags: 1, order: 0, count: 1 });
const light = (id, slot, shadow = null) => ({ k: 'light', id, kind: 'point', slot, color: [1, 1, 1], ground: [0, 0, 0], num: new Float32Array([1, 0, 2, 1, 0]), shadow });
const shadow = (side = 512) => new Float32Array([side, 0, 0, 1, 0.5, 100, -5, 5, 5, -5]);
const tex = (id, w = 2, h = 2) => ({ k: 'tex', id, w, h, format: 'rgba8', data: new Uint8Array(w * h * 4), bitmap: null, wrap: ['repeat', 'repeat'], filter: ['linear', 'linear'], mips: false, aniso: 1, srgb: true, flip: false, repeat: [1, 1], offset: [0, 0] });
const uni = (id) => ({ k: 'uni', id, type: 'float', count: 1, value: new Float32Array(1) });
const world = () => ({ k: 'world', num: {}, tone: 'aces', fog: null, background: [0, 0, 0], envBackground: [0, 0, 0], backgroundNode: null, env: 0, post: null });
const sound = (id, samples = 8000) => ({ k: 'sound', id, rate: 8000, channels: [new Float32Array(samples)] });
const voice = (id, of = 1) => ({ k: 'voice', id, sound: of, loop: true, gain: 1, rate: 1 });
const inst = (id, instances = 4) => { const g = tri(id); g.attrs.instanceMatrix = attr(new Float32Array(instances * 16), 16, true); return g; };
const state = (over = {}) => ({ slots: new Uint32Array(0), m: new Float32Array(0), inst: new Uint32Array(0), im: new Float32Array(0), vis: new Uint32Array(0), uni: new Uint32Array(0), uv: new Float32Array(0), attrs: [], ...over });
const base = () => make(tri(1), mat(1), obj(1, 0));
// The channel and actions (the wire's rules 7 and 8).
const send = (name, json = '', to = 0, epoch = downs.filter((d) => d.t === 'welcome').pop()?.epoch ?? 0) => up({ t: 'send', name, json, to, epoch });
const share = (set = '{}', del = []) => up({ t: 'share', set, del });
const act = (id, over = {}) => ({ k: 'act', id, label: 'Use', at: [0, 1, 0], distance: 2, ...over });
const downs = [];
self.__down = (d) => downs.push(d);
const wait = (ms) => new Promise((ok) => setTimeout(ok, ms));
// Says what came down, then that the case is over.
const done = async () => { await wait(80); log('downs ' + JSON.stringify(downs.filter((d) => d.t === 'report').map((d) => d.kind + ':' + d.about))); log('done'); };
// Asks the test to play the page: it does what this word stands for in the case's own table (gate.mjs), once.
const ask = (what) => log('ask ' + what);
// Resolves once \`count\` messages of this kind have come down.
const came = (t, count = 1) => new Promise((ok) => { const look = () => (downs.filter((d) => d.t === t).length >= count ? ok() : setTimeout(look, 5)); look(); });
// What came down of the channel and of actions, each as a few words: the kind, its numbers, the length of its text and its fields.
const cameDown = () => downs.filter((d) => ['welcome', 'patch', 'event', 'offline', 'act', 'start'].includes(d.t)).map((d) => (d.t === 'welcome' ? ['welcome', d.me, d.epoch, d.state.length] : d.t === 'patch' ? ['patch', d.state.length] : d.t === 'event' ? ['event', d.name, d.from, d.json.length] : d.t === 'act' ? ['act', d.id] : [d.t]).join(' ') + ' {' + Object.keys(d).sort().join() + '}');
// Says what came down of the channel, and then what \`done\` says.
const finish = async (ms = 80) => { await wait(ms); log('got ' + JSON.stringify(cameDown())); done(); };
// The outside (the wire's rule 9). A raw mesh of these points and triangles: 20 bytes a vertex (the place, a normal that points up, grey paint) and 6 a triangle.
const meshOf = (points, corners) => {
  const v = points.length / 3, t = corners.length / 3;
  const buffer = new ArrayBuffer(20 * v + 6 * t);
  new Float32Array(buffer, 0, 3 * v).set(points);
  const normal = new Int8Array(buffer, 12 * v, 4 * v);
  for (let n = 0; n < v; n += 1) normal[4 * n + 1] = 127;
  new Uint8Array(buffer, 16 * v, 4 * v).fill(128);
  new Uint16Array(buffer, 20 * v, 3 * t).set(corners);
  return { vertices: v, triangles: t, buffer };
};
// One triangle on the floor of the box, and the answer of the outside phase with it or with whatever a case bends.
const one = (x = 0) => meshOf([x, 0, 0, x + 1, 0, 0, x, 1, 0], [0, 1, 2]);
const out = (mesh, inside = false) => up({ t: 'outside', mesh, failed: null, inside }, mesh && mesh.buffer instanceof ArrayBuffer ? [mesh.buffer] : []);
// The answer of an outside phase that drew no mesh and says why, in whatever words a case chooses.
const outFailed = (failed, inside = false) => up({ t: 'outside', mesh: null, failed, inside });
// Control (the wire's rule 10). A good ctl, with some of its floats replaced by their place; the answer to a tick, with a ctl or without; and what is done at each tick that comes down.
const ctl = (over = {}) => { const f = new Float32Array([1, 0, -2, 0.5, 1, 3, 2, 0, 0, 0, 1, 60]); for (const at in over) f[at] = over[at]; return f; };
const reply = (n, asked = null, over = {}) => up({ t: 'state', n, s: state(asked === null ? over : { ...over, ctl: asked }) });
const onTick = (fn) => { let nth = 0; self.__down = (d) => { downs.push(d); if (d.t === 'tick') fn(d, (nth += 1)); }; };
`;

type Outside = Extract<FromGate, { t: 'outside' }>;
type Placed = Extract<FromGate, { t: 'placed' }>;
/** What came of one sandbox. `order` is the kind of everything the gate posted for it, as it came: a batch as its number in `batches`. */
interface Record_ { batches: Batch[]; at: number[]; ended: { why: string; message: string; at: number } | null; outsides: Outside[]; order: string[]; opened: number }
const records = new Map<string, Record_>();
const record = (host: string): Record_ => {
  let found = records.get(host);
  if (!found) records.set(host, (found = { batches: [], at: [], ended: null, outsides: [], order: [], opened: 0 }));
  return found;
};

/**
 * A gate that is no worker. It stands in for one that still had words of a host's last sandbox on
 * their way when the page opened the next one for the same host: for every sandbox it is handed it
 * posts a batch, an outside and an end under the number of the sandbox before, and then an outside
 * and a batch that says 'done' under the sandbox's own number.
 */
function staleGate(): Worker {
  const fake = {
    onmessage: null as ((event: MessageEvent) => void) | null,
    onerror: null,
    postMessage(message: { t: string; host?: string; opening?: number }): void {
      if (message.t !== 'open' || typeof message.opening !== 'number') return;
      const { host, opening } = message;
      const say = (data: unknown): void => void setTimeout(() => fake.onmessage?.({ data } as MessageEvent));
      const batch = (of: number, text: string): unknown => ({ t: 'batch', host, opening: of, items: [], state: null, built: false, logs: [{ level: 0, text }], fails: [], reports: [], held: { bytes: 0, objects: 0, triangles: 0, instances: 0, materials: 0, lights: 0 }, out: [], tick: 0, ctl: null });
      const outside = (of: number, kind: string): unknown => ({ t: 'outside', host, opening: of, raw: null, placed: null, refused: null, failed: { kind, message: kind }, inside: true });
      say(batch(opening - 1, 'of the sandbox before'));
      say(outside(opening - 1, 'of the sandbox before'));
      say({ t: 'ended', host, opening: opening - 1, why: 'protocol', message: 'of the sandbox before' });
      say(outside(opening, 'its own'));
      say(batch(opening, 'done'));
    },
    terminate(): void {},
  };
  return fake as unknown as Worker;
}

const runtimes: { host: RuntimeHost; entered: string | null; paused: boolean; gate: Worker | null; placed: Placed[]; given: Given }[] = [];
/** How many sandboxes said 'ready' so far: from then on the page has handed each to its gate. */
let readies = 0;
addEventListener('message', (event) => void (event.data === 'ready' && (readies += 1)));
/** A mesh as JSON can carry it whole: its counts and every byte. */
const whole = (mesh: { vertices: number; triangles: number; buffer: ArrayBuffer } | null): unknown => mesh && { vertices: mesh.vertices, triangles: mesh.triangles, bytes: Array.from(new Uint8Array(mesh.buffer)), detached: (mesh.buffer as ArrayBuffer & { detached?: boolean }).detached === true };
/** When each animation frame of the page began. */
const beats: number[] = [];
let n = 1;
function beat(at: number): void {
  beats.push(at);
  if (beats.length > 100_000) beats.splice(0, 50_000);
  for (const runtime of runtimes) {
    if (runtime.paused) continue;
    const f = new Float32Array(TICK.LENGTH);
    writeGiven(f, runtime.given);
    runtime.host.frame(n, runtime.entered, f);
  }
  n += 1;
  requestAnimationFrame(beat);
}
requestAnimationFrame(beat);

/** A value as JSON can carry it: a typed array as its kind, its length and its first numbers. */
function plain(value: unknown): unknown {
  if (ArrayBuffer.isView(value)) {
    const array = value as unknown as ArrayLike<number> & { constructor: { name: string } };
    return { T: array.constructor.name, n: array.length, head: Array.from({ length: Math.min(array.length, 40) }, (_, at) => array[at]) };
  }
  if (value instanceof ArrayBuffer) return { buffer: value.byteLength };
  if (typeof ImageBitmap !== 'undefined' && value instanceof ImageBitmap) return { bitmap: [value.width, value.height] };
  if (Array.isArray(value)) return value.slice(0, 5000).map(plain);
  if (typeof value === 'object' && value !== null) return Object.fromEntries(Object.entries(value).map(([key, one]) => [key, plain(one)]));
  return value;
}

const mvt = {
  settled: () => settled,
  skipped,
  /**
   * Makes sandboxes with these limits laid over the wire's, and perhaps another worker script. Gives their number.
   * `role` is given only to try the rules of the host's sandbox: the page itself leaves it out, and its sandboxes are visitors'.
   * `gate` makes their gate one that loads its rule only when `loadGate` says so ('slow'), one whose rule fails to load ('broken'),
   * or one whose rule neither loads nor fails and has little time to ('stuck'). With 'stale' the gate is no worker at all
   * but `staleGate` above, which says things of a sandbox that is gone.
   */
  runtime(limits: Record<string, number> = {}, source?: string, role?: Role, gate?: 'slow' | 'broken' | 'stuck' | 'stale'): number {
    const made = { host: null as unknown as RuntimeHost, entered: null, paused: false, gate: null as Worker | null, placed: [] as Placed[], given: NOTHING };
    const host = createSandboxes({ ...LIMITS, ...limits }, 'webgpu', {
      // A gate named 'slow' loads its rule when it is told to, one named 'broken' never, and one named 'stuck' waits for ever (./gate-worker.ts). Each worker's options are written out: the dev server reads them as text.
      gate: () => (made.gate = gate === 'stale' ? staleGate()
        : gate === 'slow' ? new Worker(new URL('./gate-worker.ts', import.meta.url), { type: 'module', name: 'slow' })
        : gate === 'broken' ? new Worker(new URL('./gate-worker.ts', import.meta.url), { type: 'module', name: 'broken' })
        : gate === 'stuck' ? new Worker(new URL('./gate-worker.ts', import.meta.url), { type: 'module', name: 'stuck' })
        : new Worker(new URL('./gate-worker.ts', import.meta.url), { type: 'module' })),
      workerSource: () => source ?? STANDIN,
      ...(role ? { role } : {}),
    });
    made.host = host;
    host.onbatch = (batch) => {
      const found = record(batch.host);
      found.order.push(`batch ${found.batches.length}`);
      found.batches.push(batch);
      found.at.push(performance.timeOrigin + performance.now());
    };
    host.onoutside = (name, message) => {
      const found = record(name);
      found.order.push('outside');
      found.outsides.push(message);
    };
    host.onplaced = (message) => void made.placed.push(message);
    host.onended = (name, why, message) => {
      const found = record(name);
      found.order.push('ended');
      found.ended = { why, message, at: performance.now() - found.opened };
    };
    return runtimes.push(made) - 1;
  },
  /** `run` is what the sandbox is started for (Run in engine/sandbox/sandboxes.ts), its name as plain numbers; without it, as before there was an outside: `init` alone. */
  open(runtime: number, host: string, owner: string, code: string, size: [number, number, number] = [10, 4, 10], run?: { outside: boolean; init: boolean; name?: number[] }): boolean {
    records.delete(host);
    record(host).opened = performance.now();
    return runtimes[runtime].host.open(host, owner, { main: 'main.js', files: [['main.js', new TextEncoder().encode(PRELUDE + code)]] }, size, { outside: run?.outside === true, init: run ? run.init : true, name: Uint8Array.from(run?.name ?? new Array(32).fill(0)) });
  },
  /** What the gate said of a sandbox's outside, every time it said so, with every byte of the two meshes; and the order of everything the gate posted for the sandbox. */
  outsides(host: string): unknown {
    const found = record(host);
    return { order: found.order.slice(), list: found.outsides.map((one) => ({ raw: whole(one.raw), placed: whole(one.placed), refused: one.refused, failed: one.failed, inside: one.inside, two: !!one.raw && !!one.placed && one.raw.buffer !== one.placed.buffer })) };
  },
  /**
   * Hands a mesh to the gate to be placed, as the page does with one it kept (`place` of the
   * runtime host). `mesh` is what is handed over: with `bytes` it is made a raw mesh of those bytes,
   * and anything else goes as it is, to try what the gate makes of what is no mesh. Gives whether
   * the caller's buffer is still whole afterwards.
   */
  place(runtime: number, id: number, mesh: unknown, size: unknown): boolean {
    const given = mesh as { vertices: number; triangles: number; bytes?: number[] } | null;
    const raw = given && Array.isArray(given.bytes) ? { vertices: given.vertices, triangles: given.triangles, buffer: Uint8Array.from(given.bytes).buffer } : given;
    runtimes[runtime].host.place(id, raw as RawMesh, size as [number, number, number]);
    const buffer = (raw as { buffer?: unknown } | null)?.buffer;
    return !(buffer instanceof ArrayBuffer) || buffer.byteLength === (given?.bytes?.length ?? buffer.byteLength);
  },
  /** The answers to `place` so far, in the order they came. */
  placed: (runtime: number) => runtimes[runtime].placed.map((one) => ({ id: one.id, placed: whole(one.placed), refused: one.refused })),
  readies: () => readies,
  /** Tells a gate that was made slow to load its rule now (./gate-worker.ts). */
  loadGate: (runtime: number) => runtimes[runtime].gate?.postMessage({ t: 'load' }),
  /** Asks a runtime's gate something its tests alone ask (./gate-worker.ts): `early`, `moves`, `echo` or `timeless`. Makes the gate if there is none yet. */
  askGate(runtime: number, what: 'early' | 'moves' | 'echo' | 'timeless'): Promise<unknown> {
    if (!runtimes[runtime].gate) runtimes[runtime].host.place(0, { vertices: 0, triangles: 0, buffer: new ArrayBuffer(0) }, [1, 1, 1]);
    const gate = runtimes[runtime].gate!;
    return new Promise((done) => {
      const listener = (event: MessageEvent) => {
        if (event.data?.t !== what) return;
        gate.removeEventListener('message', listener);
        done(what === 'early' ? { kinds: event.data.kinds, replayed: event.data.replayed } : event.data.result);
      };
      gate.addEventListener('message', listener);
      gate.postMessage({ t: what });
    });
  },
  /** A message of the channel for a sandbox, as it came from the other end of its block. Nothing here holds it to the wire: that is the gate's to do. */
  net: (runtime: number, host: string, down: unknown) => runtimes[runtime].host.net(host, down as NetDown),
  /** The visitor used an action. */
  act: (runtime: number, host: string, id: unknown) => runtimes[runtime].host.act(host, id as number),
  /** Stops and starts telling these sandboxes' gate of the page's frames: while it is not told, at most one more batch comes. */
  pause(runtime: number, paused: boolean): void {
    runtimes[runtime].paused = paused;
  },
  /** What a sandbox asked the test to do so far, in order. */
  asks: (host: string) => (records.get(host)?.batches ?? []).flatMap((batch) => batch.logs).filter((line) => line.text.startsWith('ask ')).map((line) => line.text.slice(4)),
  openBytes(runtime: number, host: string, owner: string, bytes: number): boolean {
    return runtimes[runtime].host.open(host, owner, { main: 'main.js', files: [['main.js', new Uint8Array(bytes)]] }, [1, 1, 1], { outside: false, init: true, name: new Uint8Array(32) });
  },
  enter(runtime: number, host: string): void {
    runtimes[runtime].entered = host;
    runtimes[runtime].host.enter(host);
  },
  leave(runtime: number, host: string): void {
    runtimes[runtime].entered = null;
    runtimes[runtime].host.leave(host);
  },
  /** What goes down in every tick of this runtime from now on, the keys as a list of their names. With `frames`, for so many of the page's frames only, and nothing after them. */
  give(runtime: number, given: { held: 0 | 1 | 2; move: [number, number]; keys: string[] }, frames?: number): void {
    const made = runtimes[runtime];
    made.given = { ...given, keys: new Set(given.keys) };
    if (frames === undefined) return;
    const until = n + frames;
    const look = (): void => void (n >= until ? (made.given = NOTHING) : requestAnimationFrame(look));
    requestAnimationFrame(look);
  },
  close: (runtime: number, host: string) => runtimes[runtime].host.close(host),
  report: (runtime: number, host: string, message: string) => runtimes[runtime].host.report(host, 'material-failed', 7, message),
  /** Whether a case is over: its sandbox was ended, or its program said 'done'. */
  over(host: string): boolean {
    const found = records.get(host);
    return !!found && (found.ended !== null || found.batches.some((batch) => batch.logs.some((line) => line.text === 'done')));
  },
  events(host: string): unknown {
    const found = record(host);
    return { ended: found.ended && { why: found.ended.why, message: found.ended.message }, endedAfterMs: found.ended?.at ?? null, at: found.at, batches: plain(found.batches) };
  },
  /** The batches as they are, for a check that needs every number. */
  raw: (host: string) => record(host),
  frames: () => document.querySelectorAll('iframe').length,
  beats: () => beats.slice(),
  marks: () => Object.fromEntries(Array.from({ length: localStorage.length }, (_, at) => localStorage.key(at) ?? '').map((key) => [key, localStorage.getItem(key)])),
  /** What the checks cost on the gate's own thread. */
  bench(): Promise<unknown> {
    return new Promise((done) => {
      const worker = new Worker(new URL('./gate-worker.ts', import.meta.url), { type: 'module' });
      worker.onmessage = (event) => {
        worker.terminate();
        done(event.data.result);
      };
      worker.postMessage({ t: 'bench' });
    });
  },
};
(window as unknown as { mvt: typeof mvt }).mvt = mvt;
