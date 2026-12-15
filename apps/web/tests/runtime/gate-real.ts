// The page of gate.mjs's case `real`: one small program through createRuntimeHost, which is the real
// sandbox worker (engine/sandbox/inside), the real frame and the real gate with the real table of
// operations. It shows that the parts of several builders speak one wire: nothing the runtime inside
// sends for an honest program may be a breach.

import { createRuntimeHost } from 'mv-engine/sandbox/host';
import type { Batch } from 'mv-engine/sandbox/host';
import { settled } from 'mv-engine/sandbox/guard';
import { LIMITS } from 'mv-engine/sandbox/wire';

const PROGRAM = `
import * as THREE from 'three';
import { color, positionWorld, sin, time, uniform } from 'three/tsl';
import { scene } from 'mv';
let box;
const heat = uniform(0.5);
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

const batches: Batch[] = [];
let ended: unknown = null;
let n = 1;
let entered: string | null = null;
const host = createRuntimeHost(LIMITS, 'webgpu');
host.onbatch = (batch) => void batches.push(batch);
host.onended = (name, why, message) => void (ended = { name, why, message });
const beat = () => {
  host.frame(n, entered, new Float32Array(32));
  n += 1;
  requestAnimationFrame(beat);
};
requestAnimationFrame(beat);

(window as unknown as { real: unknown }).real = {
  async open(): Promise<boolean> {
    await settled;
    return host.open('real', 'real-owner', { main: 'main.js', files: [['main.js', new TextEncoder().encode(PROGRAM)]] }, [10, 4, 10]);
  },
  enter() {
    entered = 'real';
    host.enter('real');
  },
  close: () => host.close('real'),
  frames: () => document.querySelectorAll('iframe').length,
  seen: () => ({
    ended,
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
