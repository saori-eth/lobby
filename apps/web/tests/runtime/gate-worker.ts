// The gate as the tests run it: every check of engine/sandbox/checks.ts, with the stand-in table of
// operations. One message more than the real gate hears, `bench`, measures what the checks cost on
// this thread, with no sandbox and no copying in between: the items are made here and handed to a
// gate of their own through a port that is none.

import { runGate } from 'mv-engine/sandbox/checks';
import type { GateScope } from 'mv-engine/sandbox/checks';
import { LIMITS } from 'mv-engine/sandbox/wire';
import * as ops from './standin-ops';

const scope = self as unknown as GateScope;
runGate(scope, ops);
const gate = scope.onmessage!;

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
  const start = { t: 'start', main: 'm', files: [], size: [1, 1, 1], limits: { ...LIMITS, triangles: 1e9 }, backend: 'webgpu', immersive: false, seed: new Uint8Array(32) };
  inner.onmessage!({ data: { t: 'open', host: 'bench', port: fake, start } } as MessageEvent);
  const send = (data: unknown) => fake.onmessage!({ data, ports: [] });
  const frame = () => inner.onmessage!({ data: { t: 'frame', n: 0, entered: null, f: new Float32Array(32) } } as MessageEvent);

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

scope.onmessage = (event: MessageEvent) => {
  if (event.data && event.data.t === 'bench') return (self as unknown as Worker).postMessage({ t: 'bench', result: bench() });
  gate(event);
};
