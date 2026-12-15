// The page of the gate's tests (gate.mjs drives it through `window.mvt`).
//
// It makes sandboxes as the real page does (engine/sandbox/sandboxes.ts: the real frame, the real
// policy, the real crash guard) with two stand-ins: the gate runs a stand-in table of operations
// (./gate-worker.ts), and the worker inside the frame is the few lines below in place of three.js and
// the runtime. That worker speaks the start-up words honestly and then runs the "program" it is sent
// as a function, with the port in its hand: so every test case is a few lines that say what a sandbox
// sends, honest or hostile, and they run where a real program would.

import { settled, skipped } from 'mv-engine/sandbox/guard';
import { createSandboxes } from 'mv-engine/sandbox/sandboxes';
import type { Batch, RuntimeHost } from 'mv-engine/sandbox/sandboxes';
import { LIMITS } from 'mv-engine/sandbox/wire';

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
const downs = [];
self.__down = (d) => downs.push(d);
const wait = (ms) => new Promise((ok) => setTimeout(ok, ms));
// Says what came down, then that the case is over.
const done = async () => { await wait(80); log('downs ' + JSON.stringify(downs.filter((d) => d.t === 'report').map((d) => d.kind + ':' + d.about))); log('done'); };
`;

interface Record_ { batches: Batch[]; at: number[]; ended: { why: string; message: string } | null }
const records = new Map<string, Record_>();
const record = (host: string): Record_ => {
  let found = records.get(host);
  if (!found) records.set(host, (found = { batches: [], at: [], ended: null }));
  return found;
};

const runtimes: { host: RuntimeHost; entered: string | null }[] = [];
/** When each animation frame of the page began. */
const beats: number[] = [];
let n = 1;
function beat(at: number): void {
  beats.push(at);
  if (beats.length > 100_000) beats.splice(0, 50_000);
  for (const runtime of runtimes) runtime.host.frame(n, runtime.entered, new Float32Array(32));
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
  if (typeof ImageBitmap !== 'undefined' && value instanceof ImageBitmap) return { bitmap: [value.width, value.height] };
  if (Array.isArray(value)) return value.slice(0, 5000).map(plain);
  if (typeof value === 'object' && value !== null) return Object.fromEntries(Object.entries(value).map(([key, one]) => [key, plain(one)]));
  return value;
}

const mvt = {
  settled: () => settled,
  skipped,
  /** Makes sandboxes with these limits laid over the wire's, and perhaps another worker script. Gives their number. */
  runtime(limits: Record<string, number> = {}, source?: string): number {
    const host = createSandboxes({ ...LIMITS, ...limits }, 'webgpu', {
      gate: () => new Worker(new URL('./gate-worker.ts', import.meta.url), { type: 'module' }),
      workerSource: () => source ?? STANDIN,
    });
    host.onbatch = (batch) => {
      const found = record(batch.host);
      found.batches.push(batch);
      found.at.push(performance.timeOrigin + performance.now());
    };
    host.onended = (name, why, message) => void (record(name).ended = { why, message });
    return runtimes.push({ host, entered: null }) - 1;
  },
  open(runtime: number, host: string, owner: string, code: string, size: [number, number, number] = [10, 4, 10]): boolean {
    records.delete(host);
    return runtimes[runtime].host.open(host, owner, { main: 'main.js', files: [['main.js', new TextEncoder().encode(PRELUDE + code)]] }, size);
  },
  openBytes(runtime: number, host: string, owner: string, bytes: number): boolean {
    return runtimes[runtime].host.open(host, owner, { main: 'main.js', files: [['main.js', new Uint8Array(bytes)]] }, [1, 1, 1]);
  },
  enter(runtime: number, host: string): void {
    runtimes[runtime].entered = host;
    runtimes[runtime].host.enter(host);
  },
  leave(runtime: number, host: string): void {
    runtimes[runtime].entered = null;
    runtimes[runtime].host.leave(host);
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
    return { ended: found.ended, at: found.at, batches: plain(found.batches) };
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
