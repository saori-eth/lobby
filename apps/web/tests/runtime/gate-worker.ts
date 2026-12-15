// The gate as the tests run it: every check of engine/sandbox/checks.ts, with the stand-in table of
// operations and the real rule for the mesh of a block's outside (engine/sandbox/rule.ts), started as
// the real gate starts (`afterLoading`). Three messages more than the real gate hears:
//
//   bench   measures what the checks cost on this thread, with no sandbox and no copying in between:
//           the items are made here and handed to a gate of their own through a port that is none.
//   early   answers with the kinds of the messages that came before the rule was loaded, in the order
//           they came, and with the kinds of those that were handed to the gate once it ran
//           (`replayed`). A worker that is made with the name 'slow' does not load its rule until it is
//           told `load`, so that a test can say a good deal before the gate runs. One made with the
//           name 'broken' never gets its rule: its loading fails, as a file that is not there would.
//           One made with the name 'stuck' waits for a rule that neither loads nor fails, as a
//           request that is never answered would, and has STUCK_MS for it.
//   moves   hands an honest outside to a gate of its own and answers with what that gate posted for
//           it: which buffers it named to be moved, which is nothing a page can see from its side.
//   echo    the same with a rule that passes the mesh by answering with the very bytes it was handed,
//           and with a scope that posts as a worker's does, so that one buffer named twice throws.
//   timeless the same gate started with limits that name no time for the outside, and told of one
//           frame: what it posted for a sandbox that owes its outside.

import { runGate } from 'mv-engine/sandbox/checks';
import type { GateScope } from 'mv-engine/sandbox/checks';
import { afterLoading, place } from 'mv-engine/sandbox/rule';
import { LIMITS, TICK } from 'mv-engine/sandbox/wire';
import init from 'mv-engine/wasm/mv_mesh_web.js';
import * as standin from './standin-ops';

const ops = { ...standin, place };
const scope = self as unknown as GateScope;
const named = (self as unknown as { name: string }).name;
const slow = named === 'slow';
/** How long a worker named 'stuck' gives its rule, in milliseconds: long enough to say a few things to it first, short enough for a test. */
const STUCK_MS = 700;
/** The kinds of the messages that came before the gate ran, in the order they came, and of those that were handed to the gate when it ran. */
const early: string[] = [];
const replayed: string[] = [];
/** True while `afterLoading` hands the gate what it kept, which it does in one go right after the gate was put in the scope. */
let replaying = false;
let gate: (event: MessageEvent) => void = () => {};
/** Lets a slow worker load its rule. */
let release = (): void => {};
const told = new Promise<void>((done) => (release = done));
afterLoading(
  scope,
  () => {
    runGate(scope, ops);
    gate = scope.onmessage!;
    scope.onmessage = heard;
    replaying = true;
    queueMicrotask(() => (replaying = false));
  },
  async () => {
    if (slow) await told;
    if (named === 'stuck') await new Promise(() => {});
    if (named === 'broken') throw new Error('the rule is not there');
    await init();
  },
  named === 'stuck' ? STUCK_MS : undefined,
);
// Until the rule is loaded the scope's listener is the one that keeps: this one writes down what it is handed.
const keep = scope.onmessage!;
scope.onmessage = (event: MessageEvent) => {
  // The word that lets a slow worker load is the test's own: the gate never hears it.
  if (event.data?.t === 'load') return release();
  early.push(String(event.data?.t === 'net' ? `net ${event.data.down?.t}` : event.data?.t));
  keep(event);
};

/** The street's first make in size: `objects` meshes over `bytes` of attributes, a material and a texture each tenth. */
function firstMake(bytes: number, objects: number): unknown {
  const items: unknown[] = [];
  const each = Math.floor(bytes / objects / 144) * 9;
  for (let n = 1; n <= objects; n += 1) {
    const attr = () => ({ a: new Float32Array(each), n: 3, norm: false, inst: false });
    items.push({ k: 'geom', id: n, attrs: { position: attr(), normal: attr(), color: attr(), tangent: attr() }, index: null, range: null, sphere: [0, 0, 0, 10] });
    items.push({ k: 'mat', id: n, name: 'surface', type: 'standard', num: { roughness: 0.5, metalness: 0 }, colors: { color: [1, 1, 1] }, flags: 0, maps: {}, nodes: { colorNode: [{ o: 'const', v: [1] }, { o: 'const', v: [2] }, { o: 'add', a: [0, 1] }] } });
    items.push({ k: 'obj', id: n, name: 'thing', kind: 'mesh', geom: n, mat: n, slot: n - 1, flags: 7, order: 0, count: 1 });
  }
  return { t: 'make', items };
}

function bench(): Record<string, number> {
  const out: Record<string, number> = {};
  const fake = { onmessage: null as ((event: unknown) => void) | null, postMessage() {}, close() {} };
  let posted = 0;
  const inner: GateScope = { postMessage: () => void (posted += 1), onmessage: null };
  runGate(inner, ops);
  const start = { t: 'start', main: 'm', files: [], size: [1, 1, 1], limits: { ...LIMITS, triangles: 1e9 }, backend: 'webgpu', immersive: false, seed: new Uint8Array(32), outside: false, init: true, name: new Uint8Array(32) };
  inner.onmessage!({ data: { t: 'open', host: 'bench', port: fake, start } } as MessageEvent);
  const send = (data: unknown) => fake.onmessage!({ data, ports: [] });
  const frame = () => inner.onmessage!({ data: { t: 'frame', n: 0, entered: null, f: new Float32Array(TICK.LENGTH) } } as MessageEvent);

  const make = firstMake(31 * 1024 * 1024, 25);
  let t = performance.now();
  send(make);
  out.firstMakeMs = performance.now() - t;
  // 975 more objects, so that a state moves a thousand.
  const more: unknown[] = [];
  for (let n = 26; n <= 1000; n += 1) more.push({ k: 'obj', id: n, name: '', kind: 'mesh', geom: 1, mat: 1, slot: n - 1, flags: 1, order: 0, count: 1 });
  frame();
  t = performance.now();
  send({ t: 'make', items: more });
  out.make975ObjectsMs = performance.now() - t;
  const state = () => ({ t: 'state', n: 0, s: { slots: Uint32Array.from({ length: 1000 }, (_, at) => at), m: new Float32Array(16000), inst: new Uint32Array(0), im: new Float32Array(0), vis: new Uint32Array(0), uni: new Uint32Array(0), uv: new Float32Array(0), attrs: [] } });
  const states = Array.from({ length: 200 }, state);
  // One state between two frames: checked and handed on as it came.
  t = performance.now();
  for (const one of states.slice(0, 100)) {
    frame();
    send(one);
  }
  out.state1000MatricesMs = (performance.now() - t) / 100;
  // Two between two frames: the second waits and the two are folded.
  t = performance.now();
  for (let at = 100; at < 200; at += 2) {
    frame();
    send(states[at]);
    send(states[at + 1]);
  }
  out.twoStatesFoldedMs = (performance.now() - t) / 50;
  out.batches = posted;
  return out;
}

/**
 * An honest outside through a gate of its own: one triangle in a box of 10 by 4 by 10. Gives, for
 * each message that gate posted, its kind and how many buffers it named to be moved, and for the
 * outside whether those were the raw mesh's and the placed mesh's, two different ones; for a
 * sandbox that was ended, why.
 *
 * `how` bends one thing. 'echo': the rule passes the mesh by answering with the very bytes it was
 * handed, which a rule may, and the scope posts through a channel as a worker's scope does, so
 * that a buffer named twice to be moved throws as it would there. 'timeless': the limits name no
 * time for the outside, the sandbox says nothing, and the gate is told of one frame.
 */
function moves(how: 'moves' | 'echo' | 'timeless'): unknown {
  const fake = { onmessage: null as ((event: unknown) => void) | null, postMessage() {}, close() {} };
  const posted: { t: string; moved: number; raw: boolean; placed: boolean; two: boolean; why?: string; message?: string }[] = [];
  const channel = how === 'echo' ? new MessageChannel() : null;
  const inner: GateScope = {
    postMessage: (message: { t: string; raw?: { buffer: ArrayBuffer } | null; placed?: { buffer: ArrayBuffer } | null; why?: string; message?: string }, transfer: Transferable[] = []) => {
      const seen = {
        t: message.t, moved: transfer.length,
        raw: !!message.raw && transfer.includes(message.raw.buffer), placed: !!message.placed && transfer.includes(message.placed.buffer),
        two: !!message.raw && !!message.placed && message.raw.buffer !== message.placed.buffer,
        ...(message.t === 'ended' ? { why: message.why, message: message.message } : {}),
      };
      // As a worker's own postMessage: it throws for what cannot be moved, and then nothing was posted.
      channel?.port1.postMessage(message, transfer);
      posted.push(seen);
    },
    onmessage: null,
  } as unknown as GateScope;
  runGate(inner, how === 'echo' ? { ...ops, place: (_vertices: number, _triangles: number, bytes: Uint8Array) => ({ ok: true, bytes, reach: [0, 0, 0, 1, 1, 0] }) } : ops);
  const limits: Record<string, number> = { ...LIMITS };
  if (how === 'timeless') delete limits.outsideMs;
  const start = { t: 'start', main: 'm', files: [], size: [10, 4, 10], limits, backend: 'webgpu', immersive: false, seed: new Uint8Array(32), outside: true, init: false, name: new Uint8Array(32) };
  inner.onmessage!({ data: { t: 'open', host: 'moves', port: fake, start } } as MessageEvent);
  if (how === 'timeless') {
    // No time is no time: the first frame the gate is told of, however soon, finds the answer late.
    const until = performance.now() + 5;
    while (performance.now() < until) { /* the clock moves on */ }
    inner.onmessage!({ data: { t: 'frame', n: 1, entered: null, f: new Float32Array(TICK.LENGTH) } } as MessageEvent);
    return posted;
  }
  const buffer = new ArrayBuffer(3 * 20 + 6);
  new Float32Array(buffer, 0, 9).set([0, 0, 0, 1, 0, 0, 0, 1, 0]);
  new Int8Array(buffer, 36, 12).set([0, 0, 127, 0, 0, 0, 127, 0, 0, 0, 127, 0]);
  new Uint16Array(buffer, 60, 3).set([0, 1, 2]);
  fake.onmessage!({ data: { t: 'outside', mesh: { vertices: 3, triangles: 1, buffer }, failed: null, inside: false }, ports: [] });
  channel?.port1.close();
  channel?.port2.close();
  return posted;
}

function heard(event: MessageEvent): void {
  const post = (message: unknown) => (self as unknown as Worker).postMessage(message);
  if (event.data && event.data.t === 'bench') return post({ t: 'bench', result: bench() });
  if (event.data && event.data.t === 'early') return post({ t: 'early', kinds: early, replayed });
  if (event.data && (event.data.t === 'moves' || event.data.t === 'echo' || event.data.t === 'timeless')) return post({ t: event.data.t, result: moves(event.data.t) });
  if (event.data && event.data.t === 'load') return;
  if (replaying) replayed.push(String(event.data?.t === 'net' ? `net ${event.data.down?.t}` : event.data?.t));
  gate(event);
}
