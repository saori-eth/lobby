// The page of gate.mjs's case `real`: one small program through createRuntimeHost, which is the real
// sandbox worker (engine/sandbox/inside), the real frame and the real gate with the real table of
// operations. It shows that the parts of several builders speak one wire: nothing the runtime inside
// sends for an honest program may be a breach. The program has an outside too, which is asked for:
// the real writer draws it, and the real rule in the real gate places it.
//
// A second program runs as a block's HOST would (the same parts, with the sandboxes told that role):
// it writes the shared state and sends at every frame, far faster than the wire lets through. The
// runtime inside (engine/sandbox/inside/app.js) holds it to the pace, and the gate, which counts
// again with a clock of its own, must find nothing to drop.

import { createRuntimeHost } from 'mv-engine/sandbox/host';
import type { Batch } from 'mv-engine/sandbox/host';
import { settled } from 'mv-engine/sandbox/guard';
import { workerSource } from 'mv-engine/sandbox/inside/index';
import { createSandboxes } from 'mv-engine/sandbox/sandboxes';
import { LIMITS, TICK } from 'mv-engine/sandbox/wire';
import type { NetDown } from 'mv-engine/sandbox/wire';

const PROGRAM = `
import * as THREE from 'three';
import { color, positionWorld, sin, time, uniform } from 'three/tsl';
import { scene } from 'mv';
let box;
const heat = uniform(0.5);
export function outside(mesh, block) {
  const [w, h, d] = block.size;
  mesh.box(0, 0.25, 0, w, 0.5, d, 0x334455);
  mesh.rod([0, 0.5, 0], [0, 0.5 + block.random() * (h - 0.5), 0], 0.2, { colour: 0xffcc66, kind: 'glow' });
}
export function init() {
  const material = new THREE.MeshStandardMaterial({ roughness: 0.4 });
  material.colorNode = color(0x336699).mul(sin(time.add(positionWorld.y)).mul(heat));
  box = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), material);
  box.position.set(0, 1, 0);
  scene.add(box);
  const lamp = new THREE.PointLight(0xffffff, 20);
  lamp.position.set(2, 3, 1);
  scene.add(lamp);
}
export function frame(tick) {
  box.rotation.y += 0.1;
  heat.value = 0.75;
}
`;

/** The host's copy of a program that talks more than the wire lets through: three sends and a change of the state at every frame, 3 KiB of it at every other. */
const TALK = `
import { app } from 'mv';
let n = 0;
let owed = null;
export function init() {
  app.state.n = 0;
  app.on('hit', (data, from) => { owed = [from, data]; });
}
export function frame() {
  n += 1;
  app.state.n = n;
  if (n % 2 === 0) app.state.pad = String(n).padStart(3000, 'y');
  // A send gives false while the rate is used up: an answer that matters is tried again, before anything else.
  if (owed) { if (app.sendTo(owed[0], 'ack', owed[1])) owed = null; }
  else for (let k = 0; k < 3; k += 1) app.send('tick', n);
}
`;

/** The name of the program's version, as a manifest would name it: any 32 bytes do here. */
const NAME = Uint8Array.from({ length: 32 }, (_, at) => at + 1);
const batches: Batch[] = [];
/** What the gate said of the program's outside, each time, and how many batches had come by then. */
const outsides: { vertices: number; triangles: number; rawBytes: number; placedBytes: number; refused: unknown; inside: boolean; lowest: number[]; highest: number[]; batchesBefore: number }[] = [];
let ended: unknown = null;
let n = 1;
let entered: string | null = null;
const host = createRuntimeHost(LIMITS, 'webgpu');
host.onbatch = (batch) => void batches.push(batch);
host.onoutside = (_name, message) => {
  // The placed mesh's vertices are in the frame of the block's corner: the box around them says so.
  const at = message.placed ? new Float32Array(message.placed.buffer, 0, message.placed.vertices * 3) : new Float32Array(0);
  const lowest = [Infinity, Infinity, Infinity];
  const highest = [-Infinity, -Infinity, -Infinity];
  at.forEach((value, n) => {
    lowest[n % 3] = Math.min(lowest[n % 3], value);
    highest[n % 3] = Math.max(highest[n % 3], value);
  });
  outsides.push({
    vertices: message.placed?.vertices ?? 0, triangles: message.placed?.triangles ?? 0, rawBytes: message.raw?.buffer.byteLength ?? -1, placedBytes: message.placed?.buffer.byteLength ?? -1,
    refused: message.refused, inside: message.inside, lowest, highest, batchesBefore: batches.length,
  });
};
host.onended = (name, why, message) => void (ended = { name, why, message });
// The same parts as createRuntimeHost joins, for sandboxes that are held to the rules of a block's host.
const asHost = createSandboxes(LIMITS, 'webgpu', { gate: () => new Worker(new URL('../../../../engine/sandbox/gate.ts', import.meta.url), { type: 'module' }), workerSource, role: 'host' });
const talk: { batches: Batch[]; at: number[]; ended: unknown; entered: string | null } = { batches: [], at: [], ended: null, entered: null };
asHost.onbatch = (batch) => {
  talk.batches.push(batch);
  talk.at.push(performance.now());
};
asHost.onended = (name, why, message) => void (talk.ended = { name, why, message });
const beat = () => {
  host.frame(n, entered, new Float32Array(TICK.LENGTH));
  asHost.frame(n, talk.entered, new Float32Array(TICK.LENGTH));
  n += 1;
  requestAnimationFrame(beat);
};
requestAnimationFrame(beat);

(window as unknown as { real: unknown }).real = {
  async open(): Promise<boolean> {
    await settled;
    return host.open('real', 'real-owner', { main: 'main.js', files: [['main.js', new TextEncoder().encode(PROGRAM)]] }, [10, 4, 10], { outside: true, init: true, name: NAME });
  },
  enter() {
    entered = 'real';
    host.enter('real');
  },
  close: () => host.close('real'),
  frames: () => document.querySelectorAll('iframe').length,
  /** The talking program, as a host's copy. Its frames come with the ticks of a visit, so the test enters it. */
  async openTalk(): Promise<boolean> {
    await settled;
    return asHost.open('talk', 'talk-owner', { main: 'main.js', files: [['main.js', new TextEncoder().encode(TALK)]] }, [10, 4, 10], { outside: false, init: true, name: new Uint8Array(32) });
  },
  enterTalk() {
    talk.entered = 'talk';
    asHost.enter('talk');
  },
  netTalk: (down: unknown) => asHost.net('talk', down as NetDown),
  closeTalk: () => asHost.close('talk'),
  talked: () => ({
    ended: talk.ended,
    built: talk.batches.some((batch) => batch.built),
    fails: talk.batches.flatMap((batch) => batch.fails),
    reports: talk.batches.flatMap((batch) => batch.reports),
    logs: talk.batches.flatMap((batch) => batch.logs),
    /** Every send and share that was handed on, with when: a share as the bytes of its set. */
    out: talk.batches.flatMap((batch, at) => batch.out.map((one) => (one.t === 'send' ? { t: 'send', name: one.name, json: one.json, to: one.to, at: talk.at[at] } : { t: 'share', bytes: one.set.length, n: Number(/"n":(\d+)/.exec(one.set)?.[1] ?? -1), del: one.del.length, at: talk.at[at] }))),
  }),
  seen: () => ({
    ended,
    outsides: outsides.slice(),
    batches: batches.length,
    built: batches.some((batch) => batch.built),
    items: batches.flatMap((batch) => batch.items.map((item) => item.k)),
    states: batches.filter((batch) => batch.state).length,
    moved: batches.filter((batch) => batch.state && batch.state.slots.length > 0).length,
    uniforms: batches.filter((batch) => batch.state && batch.state.uni.length > 0).length,
    fails: batches.flatMap((batch) => batch.fails),
    reports: batches.flatMap((batch) => batch.reports),
    logs: batches.flatMap((batch) => batch.logs),
    held: batches.length > 0 ? batches[batches.length - 1].held : null,
  }),
};
