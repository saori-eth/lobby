// A page of its own that answers one question on the device it is opened on: do blueprints still
// build in the sandboxed frame here, and do they while a VR session runs (decision 42)?
//
// Nobody has run the sandbox on a headset. Once a second this page builds a few modules in the
// real sandbox (mv-engine/blueprint/sandbox.ts: a fresh frame for each round, as a block's pass gets),
// has the real check judge each mesh (mv_mesh::place) and says what happened: as text, and on a
// panel in the world that is green or red and counts the rounds, since a page's text is not seen
// in VR. "Enter VR" is offered where the browser has immersive VR, and the rounds go on inside.
//
// The panel is drawn with three's WebGLRenderer, which has WebXR on every headset today.

import * as THREE from 'three';
import type { PageLimits } from 'mv-engine/blueprint/protocol';
import { createSandbox, skipped } from 'mv-engine/blueprint/sandbox';
import init, { limits as meshLimits, place } from 'mv-engine/wasm/mv_mesh_web.js';

/** How long the page waits between two rounds, in milliseconds. */
const ROUND_EVERY_MS = 1_000;
/** How many rounds the text keeps. */
const ROUNDS_SHOWN = 8;

/** What is built each round: a name, the module and the entity's params. Each fills a box of 1 by 2 by 1 m or less. */
const MODULES: [string, string, string][] = [
  ['pillar', `export function build(mesh, entity) { const [w, h, d] = entity.size; mesh.rod([0, 0, 0], [0, h, 0], Math.min(w, d) / 2, { colour: 0x88ccff }, { sides: entity.params.sides }); }`, '{"sides":12}'],
  ['lamp', `export function build(mesh, entity) { const [w, h] = entity.size; mesh.box(0, h / 4, 0, w / 4, h / 2, w / 4, 0x444444); mesh.sphere(0, h * 0.75, 0, w / 2, h / 4, w / 2, { colour: '#ffcc00', kind: 'glow' }, 24, 16); }`, ''],
  ['scatter', `export function build(mesh, entity) { const [w, h, d] = entity.size; for (let n = 0; n < 200; n++) mesh.box((entity.random() - 0.5) * w * 0.9, 0.05 + entity.random() * h * 0.9, (entity.random() - 0.5) * d * 0.9, 0.05, 0.05, 0.05, [entity.random(), 0.5, 1]); }`, ''],
];
/** The entity each is built for: at the block's corner, not turned, scale 1, a box of 1 by 2 by 1 m. */
const ENTITY = Float32Array.of(0, 0, 0, 0, 0, 0, 1, 1, 1, 2, 1);
const SIZE: [number, number, number] = [1, 2, 1];
const SEED = Uint8Array.from({ length: 32 }, (_, at) => at * 7 + 1);

const utf8 = (text: string) => new TextEncoder().encode(text);
const element = (id: string) => document.getElementById(id) as HTMLElement;

// ---- the panel in the world ----

const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.xr.enabled = true;
renderer.setSize(320, 180, false);
element('xr').append(renderer.domElement);
const scene = new THREE.Scene();
scene.background = new THREE.Color(0x0a0a12);
const camera = new THREE.PerspectiveCamera(60, 320 / 180, 0.1, 50);
camera.position.set(0, 1.5, 0);
const sign = document.createElement('canvas');
sign.width = 1024;
sign.height = 512;
const signTexture = new THREE.CanvasTexture(sign);
const panel = new THREE.Mesh(new THREE.PlaneGeometry(2.4, 1.2), new THREE.MeshBasicMaterial({ map: signTexture }));
// Two metres in front of somebody who stands at the origin, at eye height.
panel.position.set(0, 1.5, -2);
scene.add(panel);
renderer.setAnimationLoop(() => renderer.render(scene, camera));

/** Paints the panel: green or red, the round's number large, and a line under it. */
function paint(good: boolean, round: number, line: string): void {
  const pen = sign.getContext('2d');
  if (!pen) return;
  pen.fillStyle = good ? '#0a7a3a' : '#a01818';
  pen.fillRect(0, 0, sign.width, sign.height);
  pen.fillStyle = '#ffffff';
  pen.textAlign = 'center';
  pen.font = 'bold 260px sans-serif';
  pen.fillText(String(round), sign.width / 2, 290);
  pen.font = '48px sans-serif';
  pen.fillText(line.slice(0, 40), sign.width / 2, 430);
  signTexture.needsUpdate = true;
}

// ---- the rounds ----

/** Builds every module once in a pass of its own and has the check judge each mesh. Says, for each, what happened. */
async function round(owner: string, limits: PageLimits): Promise<{ good: boolean; lines: string[] }> {
  const sandbox = createSandbox(owner, limits);
  const lines: string[] = [];
  let good = true;
  for (const [name, source, params] of MODULES) {
    const began = performance.now();
    const built = await sandbox.build({ module: name, assets: [], params: utf8(params), size: SIZE, seed: SEED }, sandbox.holds(name) ? [] : [[name, utf8(source)]]);
    const ms = (performance.now() - began).toFixed(1);
    let failed: string | undefined;
    if (built.ok) {
      const verdict = place(built.vertices, built.triangles, new Uint8Array(built.buffer), ENTITY);
      if (!verdict.ok) failed = `${verdict.code}: ${verdict.message}`;
      verdict.free();
    } else failed = `${built.kind}: ${built.message}`;
    good &&= failed === undefined;
    lines.push(failed === undefined && built.ok ? `${name} ok, ${built.vertices} vertices, ${ms} ms` : `${name} FAILED after ${ms} ms: ${failed}`);
  }
  sandbox.end();
  return { good, lines };
}

async function run(): Promise<void> {
  await init();
  const mesh = meshLimits();
  const limits: PageLimits = {
    maxMeshLen: mesh.maxMeshLen,
    maxModuleSourceLen: mesh.maxModuleSourceLen,
    maxBlueprintAssetsLen: mesh.maxBlueprintAssetsLen,
    buildMs: mesh.buildMs,
    passMs: mesh.passMs,
    // This page builds all the time, which a host may not: its rounds are not held to a host's share of a minute.
    hostBudgetMs: mesh.hostWindowMs,
    hostWindowMs: mesh.hostWindowMs,
    crashSkipMs: mesh.crashSkipMs,
  };
  mesh.free();
  // A name of its own for every load, so that a load that died in a round does not keep the next from building. It is told instead.
  const died = skipped(limits).filter(([owner]) => owner.startsWith('sandbox-check ')).length;
  const owner = `sandbox-check ${Date.now()}`;
  const shown: string[] = [];
  for (let number = 1; ; number++) {
    const inVr = renderer.xr.isPresenting;
    const { good, lines } = await round(owner, limits);
    shown.unshift(`round ${number}${inVr ? ' (in VR)' : ''}: ${lines.join('; ')}`);
    shown.length = Math.min(shown.length, ROUNDS_SHOWN);
    const verdict = element('verdict');
    verdict.textContent = `${good ? 'ok' : 'FAILED'}, round ${number}${inVr ? ', in VR' : ''}${died ? `, and ${died} earlier load(s) of this page ended in the middle of a round` : ''}`;
    verdict.className = good ? 'ok' : 'bad';
    element('rounds').textContent = shown.join('\n');
    paint(good, number, good ? `${lines.length} modules built` : (lines.find((line) => line.includes('FAILED')) ?? ''));
    await new Promise((done) => setTimeout(done, ROUND_EVERY_MS));
  }
}

// ---- VR ----

const enter = element('enter') as HTMLButtonElement;
void navigator.xr?.isSessionSupported('immersive-vr').then((offered) => {
  enter.hidden = !offered;
});
enter.onclick = async () => {
  const session = await navigator.xr?.requestSession('immersive-vr', { optionalFeatures: ['local-floor'] });
  if (session) await renderer.xr.setSession(session);
};

paint(false, 0, 'starting');
run().catch((error) => {
  element('verdict').textContent = `FAILED to start: ${error}`;
  element('verdict').className = 'bad';
  paint(false, 0, String(error));
});
