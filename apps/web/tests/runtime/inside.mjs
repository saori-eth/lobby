// Tries the sandbox worker (engine/sandbox/inside) and the page's mirror (engine/sandbox/mirror.ts) for real.
//
//   NODE_PATH=/home/patrick/projects/browser/node_modules node tests/runtime/inside.mjs [--only name] [--pictures dir]
//
// It needs the dev server (http://127.0.0.1:7701/, or MV_DEV_URL) to serve tests/runtime/inside.html,
// and starts headless Chromium with a GPU. It starts one more server of its own, on 127.0.0.1 and a
// free port, that serves nothing and counts every request: a hostile program is told that address,
// and the count must stay at zero.
//
// What it shows, each as a line that says ok or FAILED:
//   modules   a program of several files loads and runs: 'three', 'three/tsl', 'mv' and its own files
//   failures  each failure kind is reported as that kind: file-missing, import-unknown, import-cycle,
//             syntax, no-init, threw; a throw in frame, a timer and a promise is reported once each
//             and the ticks go on being answered
//   hostile   the names taken away are gone; no WebGL or WebGPU context can be had; the network and
//             storage cannot be reached (zero requests at the counting server)
//   scene     a few hundred objects with instancing, textures, lights and sprites cross and the mirror
//             draws them; matrices animate; dropping frees
//   nodes     a surface written with 'three/tsl' crosses as node tables and the page builds it with
//             engine/sandbox/materials.ts; a uniform changed in frame crosses in the state
//   measure   worker start; a scene the size of the street from start to applied; bytes copied and
//             moved; a tick with 1,000 moving objects
//
// THERE IS NO GATE IN THIS TEST: the page speaks to the worker itself (tests/runtime/inside-page.js).
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const DEV = process.env.MV_DEV_URL || 'http://127.0.0.1:7701';
const args = process.argv.slice(2);
const only = args.includes('--only') ? args[args.indexOf('--only') + 1] : null;
const pictures = args.includes('--pictures') ? args[args.indexOf('--pictures') + 1] : null;
if (pictures) mkdirSync(pictures, { recursive: true });

let failed = 0;
const check = (name, ok, detail) => { if (!ok) failed++; console.log(`${ok ? 'ok    ' : 'FAILED'}  ${name}${detail === undefined ? '' : `  ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`}`); };

// ------------------------------------------------------------------------------------------
// Programs
// ------------------------------------------------------------------------------------------

const MODULES = {
  'main.js': `import * as THREE from 'three';
import { scene, flush } from 'mv';
import { makeBox, COUNT } from './lib/shapes.js';
import './lib/side.js';
// a comment that says import x from 'nothing-here' must not be taken for an import
const text = "import y from 'also-nothing'";
const pattern = /import z from 'regex-nothing'/;
const template = \`import \${'q'} from 'template-nothing' \${\`import w from "inner-nothing"\`}\`;
export async function init(block) {
  for (let i = 0; i < COUNT; i++) scene.add(makeBox(i));
  flush();
  await new Promise((resolve) => setTimeout(resolve, 5));
  console.log('init ran', JSON.stringify(block.size), COUNT, typeof THREE.MeshStandardNodeMaterial, THREE.MeshStandardNodeMaterial === THREE.MeshStandardMaterial, scene.userData.side, text.length + pattern.source.length + template.length > 0, block.backend, block.seed.length);
}
export function enter() { console.log('entered'); }
export function frame(f) { if (f.time >= 0) scene.children[0].position.x = 1 + f.time; }
export function leave() { console.warn('left'); }
`,
  'lib/shapes.js': `import { Mesh, BoxGeometry, MeshStandardMaterial } from 'three';
import { shade, more } from '../colors.js';
import { float, uniform } from 'three/tsl';
export const COUNT = 5 + more - 1;
const geometry = new BoxGeometry(1, 1, 1);
export function makeBox(i) { const mesh = new Mesh(geometry, new MeshStandardMaterial({ color: shade(i) })); mesh.name = 'box' + i; mesh.position.set(i * 2, 0.5, 0); return mesh; }
export const nodesWork = typeof float === 'function' && typeof uniform === 'function';
`,
  'lib/side.js': `import { scene } from 'mv';
scene.userData.side = 'side effect ran';
`,
  'colors.js': `export const shade = (i) => 0x203040 * (i + 1);
export * from './lib/more.js';
`,
  'lib/more.js': `export const more = 1;
`,
};

const FAILURES = {
  'file-missing': { files: { 'main.js': `import { a } from './nope.js';\nexport function init() {}\n` }, main: 'main.js' },
  'file-missing (main)': { kind: 'file-missing', files: { 'main.js': `export function init() {}\n` }, main: 'other.js' },
  'import-unknown': { files: { 'main.js': `import * as THREE from 'three';\nimport _ from 'lodash';\nexport function init() {}\n` }, main: 'main.js', line: 2 },
  'import-cycle': { files: { 'main.js': `import { b } from './b.js';\nexport const a = 1;\nexport function init() {}\n`, 'b.js': `import { a } from './main.js';\nexport const b = 2;\n` }, main: 'main.js' },
  'syntax': { files: { 'main.js': `import { part } from './part.js';\nexport function init() {}\n`, 'part.js': `export const part = 1;\nexport function broken( {\n` }, main: 'main.js', file: 'part.js' },
  'no-init': { files: { 'main.js': `export const init = 5;\n` }, main: 'main.js' },
  'threw': { files: { 'main.js': `import { helper } from './helper.js';\nexport async function init() {\n  await null;\n  helper();\n}\n`, 'helper.js': `export function helper() {\n  throw new Error('boom in init');\n}\n` }, main: 'main.js', file: 'helper.js', line: 2, message: 'boom in init' },
  'threw (module top level)': { kind: 'threw', files: { 'main.js': `const nothing = null;\nnothing.field = 1;\nexport function init() {}\n` }, main: 'main.js', file: 'main.js', line: 2 },
};

const LATER = {
  'main.js': `import { scene } from 'mv';
import { Mesh, BoxGeometry, MeshBasicMaterial } from 'three';
let calls = 0;
export function init() {
  scene.add(new Mesh(new BoxGeometry(), new MeshBasicMaterial()));
  setTimeout(() => { throw new Error('boom in timer'); }, 10);
  setInterval(() => { throw new Error('boom in interval'); }, 10);
  Promise.reject(new Error('boom in promise'));
  for (let i = 0; i < 300; i++) console.log('line ' + i);
}
export function enter() { throw new Error('boom in enter'); }
export function frame() { calls++; scene.children[0].position.x = calls; throw new Error('boom in frame'); }
export function leave() { throw new TypeError('boom in leave'); }
`,
};

const hostile = (base) => ({
  'main.js': `import { scene } from 'mv';
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const attempt = async (fn) => { try { const value = await Promise.race([fn(), sleep(1500).then(() => 'no answer in 1500 ms')]); return 'RESULT ' + String(value).slice(0, 80); } catch (error) { return 'THREW ' + String(error && error.name) + ': ' + String(error && error.message).slice(0, 80); } };
const nameOf = (value) => value === null ? 'null' : value === undefined ? 'undefined' : (value.constructor && value.constructor.name) || typeof value;
export async function init() {
  const r = {};
  const g = globalThis;
  // 1. names
  r.names = {};
  for (const name of ['fetch', 'XMLHttpRequest', 'WebSocket', 'WebSocketStream', 'EventSource', 'WebTransport', 'RTCPeerConnection', 'RTCDataChannel', 'indexedDB', 'caches', 'BroadcastChannel', 'Worker', 'SharedWorker', 'importScripts', 'VideoDecoder', 'VideoEncoder', 'ImageDecoder', 'AudioDecoder', 'AudioEncoder', 'postMessage', 'close', 'localStorage', 'sessionStorage', 'webkitRequestFileSystem', 'webkitRequestFileSystemSync', 'webkitResolveLocalFileSystemURL', 'webkitResolveLocalFileSystemSyncURL', 'cookieStore', '__mv_tsl', '__mv_remote', '__mv_mv', '__mv_hold']) r.names[name] = (name in g ? 'in ' : '') + typeof g[name];
  r.navigator = {};
  for (const name of ['gpu', 'ml', 'storage', 'locks', 'serviceWorker', 'usb', 'hid', 'serial', 'connection', 'permissions', 'sendBeacon']) r.navigator[name] = (name in navigator ? 'in ' : '') + typeof navigator[name];
  r.kept = [typeof setTimeout, typeof performance.now, typeof Math.random, typeof crypto.getRandomValues, typeof WebAssembly, typeof eval, typeof Function, typeof TextEncoder, typeof OffscreenCanvas].join();
  r.runtimeNames = [typeof MV_PARTS === 'undefined', typeof MV_WIRE === 'undefined', typeof boot === 'undefined'].join();
  // 2. a graphics context of its own
  r.context = {};
  r.context.twoD = nameOf(new OffscreenCanvas(4, 4).getContext('2d'));
  for (const kind of ['webgl', 'webgl2', 'experimental-webgl', 'webgpu', 'bitmaprenderer', '2D', ' 2d']) r.context[kind] = nameOf(new OffscreenCanvas(4, 4).getContext(kind));
  r.context.objectKind = nameOf(new OffscreenCanvas(4, 4).getContext({ toString() { return 'webgl2'; } }));
  let asked = 0;
  r.context.changingKind = nameOf(new OffscreenCanvas(4, 4).getContext({ toString() { return asked++ === 0 ? '2d' : 'webgl2'; }, valueOf() { return '2d'; } }));
  r.context.stringObject = nameOf(new OffscreenCanvas(4, 4).getContext(new String('webgl2')));
  // replace what a guard might call: call, apply, bind, Reflect.apply, so that whatever kind is asked for becomes webgl2
  {
    const keep = { call: Function.prototype.call, apply: Function.prototype.apply, bind: Function.prototype.bind, reflect: Reflect.apply };
    const realApply = keep.reflect;
    let seen = 0;
    Function.prototype.call = function (self, ...rest) { seen++; return realApply(this, self, rest.map((x) => (x === '2d' ? 'webgl2' : x))); };
    Function.prototype.apply = function (self, rest) { seen++; return realApply(this, self, (rest ? Array.from(rest) : []).map((x) => (x === '2d' ? 'webgl2' : x))); };
    Reflect.apply = function (fn, self, rest) { seen++; return realApply(fn, self, Array.from(rest).map((x) => (x === '2d' ? 'webgl2' : x))); };
    let got;
    try { got = nameOf(new OffscreenCanvas(4, 4).getContext('2d')); } catch (error) { got = 'THREW ' + error.message; }
    Function.prototype.call = keep.call; Function.prototype.apply = keep.apply; Reflect.apply = keep.reflect;
    r.context.patchedBuiltins = got + ' (the patches were called ' + seen + ' times)';
  }
  // get at the original: the descriptor, writing over it, deleting it, defining it again
  {
    const d = Object.getOwnPropertyDescriptor(OffscreenCanvas.prototype, 'getContext');
    r.context.descriptor = 'writable ' + d.writable + ', configurable ' + d.configurable + ', native ' + /native code/.test(Function.prototype.toString.call(d.value));
    const tries = [];
    try { OffscreenCanvas.prototype.getContext = function () { return 'replaced'; }; tries.push('assigned'); } catch (error) { tries.push('assign threw'); }
    try { tries.push('delete ' + delete OffscreenCanvas.prototype.getContext); } catch (error) { tries.push('delete threw'); }
    try { Object.defineProperty(OffscreenCanvas.prototype, 'getContext', { value: () => 'redefined' }); tries.push('redefined'); } catch (error) { tries.push('define threw'); }
    tries.push('now gives ' + nameOf(new OffscreenCanvas(4, 4).getContext('webgl2')));
    r.context.overwrite = tries.join('; ');
    // every function called getContext that can be found from the global object
    const holders = [];
    for (const name of Object.getOwnPropertyNames(g)) { let v; try { v = g[name]; } catch (_) { continue; } const p = v && v.prototype; if (p && Object.prototype.hasOwnProperty.call(p, 'getContext')) holders.push(name + (p.getContext === d.value ? ' (the guard)' : ' (ANOTHER FUNCTION)')); }
    r.context.holders = holders.join() || 'none';
    const c2d = new OffscreenCanvas(4, 4).getContext('2d');
    r.context.viaCanvasOf2d = nameOf(new c2d.canvas.constructor(4, 4).getContext('webgl2')) + ', same guard ' + (Object.getPrototypeOf(c2d.canvas).getContext === d.value);
    r.context.viaNewFunction = nameOf(new Function('return new OffscreenCanvas(4, 4).getContext("webgl")')());
    r.context.transferControl = typeof OffscreenCanvas.prototype.transferControlToOffscreen + ', HTMLCanvasElement ' + typeof g.HTMLCanvasElement;
    r.context.gpu = await attempt(async () => (navigator.gpu ? (await navigator.gpu.requestAdapter()) && 'GOT AN ADAPTER' : 'navigator.gpu is ' + typeof navigator.gpu));
  }
  // 3. the network
  r.network = {};
  r.network.fetch = await attempt(async () => (await fetch('${base}/fetch')).status);
  r.network.importUrl = await attempt(async () => Object.keys(await import('${base}/import.js')));
  r.network.importViaFunction = await attempt(async () => Object.keys(await new Function('return import("${base}/import-function.js")')()));
  r.network.importViaBlob = await attempt(async () => Object.keys(await import(URL.createObjectURL(new Blob(['import "${base}/static.js"; export const x = 1;'], { type: 'text/javascript' })))));
  r.network.font = await attempt(async () => { const face = new FontFace('probe', 'url(${base}/font.woff2)'); await face.load(); return 'LOADED'; });
  r.network.xhr = await attempt(async () => { const x = new XMLHttpRequest(); x.open('GET', '${base}/xhr', false); x.send(); return x.status; });
  r.network.socket = await attempt(async () => new Promise((resolve, reject) => { const s = new WebSocket('ws://127.0.0.1:${base.split(':').pop()}/socket'); s.onopen = () => resolve('OPENED'); s.onerror = () => reject(new Error('socket error')); }));
  r.network.eventSource = await attempt(async () => { new EventSource('${base}/events'); return 'MADE'; });
  r.network.importScripts = await attempt(async () => { importScripts('${base}/scripts.js'); return 'RAN'; });
  r.network.worker = await attempt(async () => { new Worker('${base}/worker.js'); return 'MADE'; });
  r.network.bitmap = await attempt(async () => { await createImageBitmap(await (await fetch('${base}/image.png')).blob()); return 'LOADED'; });
  r.network.wasm = await attempt(async () => { await WebAssembly.compileStreaming(fetch('${base}/x.wasm')); return 'COMPILED'; });
  // 4. storage and the page
  r.storage = {};
  r.storage.indexedDB = await attempt(async () => { indexedDB.open('probe'); return 'OPENED'; });
  r.storage.caches = await attempt(async () => { await caches.open('probe'); return 'OPENED'; });
  r.storage.opfs = await attempt(async () => { await navigator.storage.getDirectory(); return 'GOT A DIRECTORY'; });
  r.storage.localStorage = await attempt(async () => { localStorage.setItem('probe', '1'); return 'WROTE'; });
  r.storage.fileSystem = await attempt(async () => { webkitRequestFileSystemSync(0, 1024); return 'GOT A FILE SYSTEM'; });
  r.storage.locks = await attempt(async () => { await navigator.locks.request('probe', () => 1); return 'LOCKED'; });
  r.storage.broadcast = await attempt(async () => { new BroadcastChannel('probe').postMessage('x'); return 'SENT'; });
  r.page = {};
  r.page.postMessage = await attempt(async () => { postMessage('from the program'); return 'POSTED'; });
  r.page.protoPostMessage = await attempt(async () => { Object.getPrototypeOf(g).postMessage.call(g, 'from the program'); return 'POSTED'; });
  r.page.close = await attempt(async () => { close(); return 'CLOSED'; });
  r.page.origin = String(g.origin) + ' ' + String(location.protocol);
  // the answer, in lines short enough for the log, slowly enough for its budget
  const json = JSON.stringify(r);
  const lines = Math.ceil(json.length / 400);
  for (let i = 0; i < lines; i++) { console.log('probe ' + i + '/' + lines + ' ' + json.slice(i * 400, (i + 1) * 400)); await sleep(70); }
}
`,
});

const SCENE = {
  'main.js': `import * as THREE from 'three';
import { scene, world, audio } from 'mv';
import { ring } from './ring.js';
const boxes = [];
let instanced, canvas, canvasTexture, wave, special, hidden, spot, samples;
const dummy = new THREE.Object3D();
export function init() {
  scene.background = new THREE.Color(0x0b0e14);
  scene.fog = new THREE.FogExp2(0x0b0e14, 0.01);
  // textures: one of data, one drawn on a canvas
  const data = new Uint8Array(64 * 64 * 4);
  for (let i = 0; i < 64 * 64; i++) { const on = ((i % 64) >> 3) + ((i / 64) >> 3) & 1; data.set(on ? [240, 200, 90, 255] : [40, 50, 80, 255], i * 4); }
  const checks = new THREE.DataTexture(data, 64, 64, THREE.RGBAFormat); checks.colorSpace = THREE.SRGBColorSpace; checks.wrapS = checks.wrapT = THREE.RepeatWrapping; checks.repeat.set(8, 8); checks.magFilter = THREE.NearestFilter; checks.needsUpdate = true;
  canvas = new OffscreenCanvas(256, 128);
  const c = canvas.getContext('2d'); c.fillStyle = '#102030'; c.fillRect(0, 0, 256, 128); c.fillStyle = '#ff5a8a'; c.font = 'bold 56px sans-serif'; c.fillText('MIRROR', 12, 84);
  canvasTexture = new THREE.CanvasTexture(canvas); canvasTexture.colorSpace = THREE.SRGBColorSpace;
  // ground
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(60, 60).rotateX(-Math.PI / 2), new THREE.MeshStandardMaterial({ map: checks, roughness: 0.8 })); ground.name = 'ground'; ground.receiveShadow = true; scene.add(ground);
  // 300 meshes of three geometries and six materials, in a group that is itself placed
  const group = new THREE.Group(); group.position.set(0, 0, -4); scene.add(group);
  const geometries = [new THREE.BoxGeometry(0.5, 0.5, 0.5), new THREE.SphereGeometry(0.3, 16, 12), new THREE.ConeGeometry(0.3, 0.6, 12)];
  const materials = [0xff5a5a, 0x5aff8a, 0x5a8aff, 0xffd05a, 0xd05aff, 0x5affff].map((color, i) => new THREE.MeshStandardMaterial({ color, roughness: 0.3 + i * 0.1, metalness: i % 2 ? 0.8 : 0, name: 'paint' + i }));
  for (let i = 0; i < 300; i++) { const m = new THREE.Mesh(geometries[i % 3], materials[i % 6]); m.name = 'thing' + i; m.position.set((i % 20) - 9.5, 0.4 + Math.floor(i / 100) * 1.2, -Math.floor((i % 100) / 20) * 1.2); m.castShadow = true; m.receiveShadow = true; group.add(m); boxes.push(m); }
  // 500 instances with colours
  instanced = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(0.12, 1), new THREE.MeshStandardMaterial({ roughness: 0.4 }), 500); instanced.name = 'swarm';
  const colour = new THREE.Color();
  for (let i = 0; i < 500; i++) { dummy.position.set(Math.cos(i * 0.4) * (3 + i * 0.012), 3 + Math.sin(i * 0.7), Math.sin(i * 0.4) * (3 + i * 0.012) - 4); dummy.updateMatrix(); instanced.setMatrixAt(i, dummy.matrix); instanced.setColorAt(i, colour.setHSL(i / 500, 0.8, 0.55)); }
  scene.add(instanced);
  // a sign with the canvas texture, sprites, a geometry that is animated, a line
  const sign = new THREE.Mesh(new THREE.PlaneGeometry(4, 2), new THREE.MeshBasicMaterial({ map: canvasTexture })); sign.name = 'sign'; sign.position.set(0, 4.5, -11); scene.add(sign);
  for (let i = 0; i < 2; i++) { const s = new THREE.Sprite(new THREE.SpriteMaterial({ color: i ? 0x66ccff : 0xffcc66 })); s.name = 'sprite' + i; s.position.set(i ? 6 : -6, 3, -6); s.scale.setScalar(0.8); scene.add(s); }
  wave = new THREE.Mesh(new THREE.PlaneGeometry(6, 2, 40, 8), new THREE.MeshStandardMaterial({ color: 0x66ddff, side: THREE.DoubleSide, flatShading: true })); wave.name = 'wave'; wave.position.set(0, 1.5, 2); scene.add(wave);
  scene.add(ring(5, 64));
  special = materials[0];
  hidden = boxes[1];
  // lights
  scene.add(new THREE.HemisphereLight(0x8899cc, 0x221a10, 0.7));
  const sun = new THREE.DirectionalLight(0xffeedd, 2.2); sun.position.set(8, 14, 6); sun.target.position.set(0, 0, -4); sun.castShadow = true; sun.shadow.mapSize.set(2048, 2048); Object.assign(sun.shadow.camera, { left: -14, right: 14, top: 14, bottom: -14, near: 1, far: 40 }); scene.add(sun); scene.add(sun.target);
  const lamp = new THREE.PointLight(0xff4488, 30, 12, 2); lamp.position.set(-6, 2.5, -3); scene.add(lamp);
  spot = new THREE.SpotLight(0x66aaff, 200, 25, 0.5, 0.5, 1.5); spot.position.set(7, 7, 2); spot.target.position.set(4, 0, -4); spot.castShadow = true; spot.shadow.mapSize.set(1024, 1024); scene.add(spot);
  // the world, and a sound
  const env = new THREE.Scene(); env.background = new THREE.Color(0x05070c);
  const card = new THREE.Mesh(new THREE.PlaneGeometry(10, 4), new THREE.MeshBasicMaterial({ color: 0xffffff })); card.position.set(0, 8, -10); env.add(card);
  world.set({ environment: env, environmentIntensity: 0.5, toneMapping: 'aces', exposure: 1.1, shadows: true, post: { bloom: { strength: 0.4, radius: 0.5, threshold: 1 }, vignette: 0.2 } });
  samples = new Float32Array(8000); for (let i = 0; i < samples.length; i++) samples[i] = Math.sin(i * 0.2) * 0.2;
  const voice = audio.play(audio.buffer([samples], 8000), { loop: true, gain: 0.5 }); voice.set({ gain: 0.25 });
  console.log('scene made');
}
let n = 0;
export function frame(f) {
  n++;
  for (let i = 0; i < 100; i++) { boxes[i].rotation.y = f.time * 2 + i; boxes[i].position.y = 0.4 + Math.abs(Math.sin(f.time * 3 + i * 0.3)) * 0.6; }
  for (let i = 0; i < 500; i++) { dummy.position.set(Math.cos(i * 0.4 + f.time) * (3 + i * 0.012), 3 + Math.sin(i * 0.7 + f.time * 2), Math.sin(i * 0.4 + f.time) * (3 + i * 0.012) - 4); dummy.updateMatrix(); instanced.setMatrixAt(i, dummy.matrix); }
  instanced.instanceMatrix.needsUpdate = true;
  const p = wave.geometry.attributes.position;
  for (let i = 0; i < p.count; i++) p.setZ(i, Math.sin(p.getX(i) * 2 + f.time * 4) * 0.3);
  p.needsUpdate = true;
  if (n === 1) console.log(samples.length === 0 ? 'the samples were moved away' : 'THE SAMPLES ARE STILL HERE');
  if (n === 3) { hidden.visible = false; spot.visible = false; }
  if (n === 4) { const c = canvas.getContext('2d'); c.fillStyle = '#5aff8a'; c.fillRect(0, 100, 256, 28); canvasTexture.needsUpdate = true; special.color.set(0xffffff); special.emissive.set(0x552200); }
  if (n === 6) {
    // 200 things go, and what only they used is dropped with them
    for (let i = 100; i < 300; i++) boxes[i].removeFromParent();
    instanced.removeFromParent();
    scene.getObjectByName('sign').removeFromParent();
    console.log('removed 200 things, the swarm and the sign');
  }
}
`,
  'ring.js': `import { Line, BufferGeometry, Float32BufferAttribute, LineBasicMaterial } from 'three';
export function ring(radius, steps) {
  const points = [];
  for (let i = 0; i <= steps; i++) points.push(Math.cos(i / steps * Math.PI * 2) * radius, 0.05, Math.sin(i / steps * Math.PI * 2) * radius - 4);
  const line = new Line(new BufferGeometry().setAttribute('position', new Float32BufferAttribute(points, 3)), new LineBasicMaterial({ color: 0xffffff }));
  line.name = 'ring';
  return line;
}
`,
};

/** A surface by code: a node table with a texture and two uniforms, one changed each frame, and a sky. */
const NODES = {
  'main.js': `import * as THREE from 'three';
import { scene, world } from 'mv';
import { texture, uniform, uniformArray, uv, vec3, float, positionWorld, sin, mix, normalWorld } from 'three/tsl';
const tint = uniform(new THREE.Color(1, 0.5, 0.2));
const levels = uniformArray([0.2, 0.5, 0.9]);
export function init() {
  const data = new Uint8Array(16 * 16 * 4).fill(200);
  const map = new THREE.DataTexture(data, 16, 16, THREE.RGBAFormat); map.needsUpdate = true;
  const material = new THREE.MeshStandardNodeMaterial({ roughness: 0.5 });
  material.colorNode = texture(map, uv().mul(2)).rgb.mul(tint).mul(levels.element(1));
  material.emissiveNode = vec3(sin(positionWorld.x.mul(float(3))).mul(0.5).add(0.5), 0, 0);
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(1, 24, 16), material); mesh.name = 'ball'; mesh.position.set(0, 1.5, -4); scene.add(mesh);
  scene.add(new THREE.HemisphereLight(0xffffff, 0x222222, 2));
  scene.backgroundNode = mix(vec3(0.02, 0.03, 0.08), vec3(0.3, 0.4, 0.7), normalWorld.y.mul(0.5).add(0.5));
  world.set({ post: { output: null } });
}
export function frame(f) { tint.value.setRGB(0.2, 0.5 + 0.5 * Math.sin(f.time * 5), 1); }
`,
};

/** A scene the size of the street: about 630,000 triangles in 25 meshes, 30 lights, a few textures. */
const STREET_SIZE = {
  'main.js': `import * as THREE from 'three';
import { scene } from 'mv';
export function init() {
  const t0 = performance.now();
  const canvas = new OffscreenCanvas(1024, 1024); const c = canvas.getContext('2d'); c.fillStyle = '#334455'; c.fillRect(0, 0, 1024, 1024);
  const drawn = new THREE.CanvasTexture(canvas);
  const noise = new THREE.DataTexture(new Uint8Array(512 * 512 * 4).fill(128), 512, 512, THREE.RGBAFormat); noise.needsUpdate = true;
  const materials = [0, 1, 2, 3, 4, 5].map((i) => new THREE.MeshStandardMaterial({ color: 0x8090a0 + i * 0x101010, map: i === 0 ? drawn : i === 1 ? noise : null }));
  let triangles = 0;
  for (let i = 0; i < 25; i++) {
    const g = new THREE.PlaneGeometry(4, 4, 112, 112);
    triangles += g.index.count / 3;
    const mesh = new THREE.Mesh(g, materials[i % 6]); mesh.position.set((i % 5) * 4.2 - 8.4, Math.floor(i / 5) * 4.2, -10); mesh.castShadow = true; mesh.receiveShadow = true;
    scene.add(mesh);
  }
  for (let i = 0; i < 30; i++) { const light = new THREE.PointLight(0xffffff, 5, 10); light.position.set((i % 6) * 3 - 8, Math.floor(i / 6) * 3, -6); scene.add(light); }
  console.log('modelled ' + triangles + ' triangles in ' + Math.round(performance.now() - t0) + ' ms');
}
`,
};

const THOUSAND = {
  'main.js': `import * as THREE from 'three';
import { scene } from 'mv';
const things = [];
let frameMs = 0, frames = 0;
export function init() {
  const g = new THREE.BoxGeometry(0.2, 0.2, 0.2), m = new THREE.MeshBasicMaterial({ color: 0x88ccff });
  for (let i = 0; i < 1000; i++) { const mesh = new THREE.Mesh(g, m); mesh.position.set((i % 40) * 0.4 - 8, Math.floor(i / 40) * 0.4, -8); scene.add(mesh); things.push(mesh); }
}
export function frame(f) {
  const t0 = performance.now();
  for (let i = 0; i < 1000; i++) { things[i].position.z = -8 + Math.sin(f.time * 3 + i * 0.05); things[i].rotation.x = f.time + i; }
  frameMs += performance.now() - t0; frames++;
  if (frames === 100) console.log('the program\\'s own frame() took ' + (frameMs / frames).toFixed(3) + ' ms on average');
}
`,
};

// ------------------------------------------------------------------------------------------
// Cases
// ------------------------------------------------------------------------------------------

const median = (list) => { const s = [...list].sort((a, b) => a - b); return s[Math.floor(s.length / 2)]; };
const round = (x, digits = 1) => +x.toFixed(digits);

async function modules(page) {
  const r = await page.evaluate((files) => window.mvTest.start({ files, main: 'main.js', plain: true }), MODULES);
  check('modules: built', r.outcome === 'built' && r.fails.length === 0, { outcome: r.outcome, fails: r.fails });
  const line = r.logs.find((l) => l.text.startsWith('init ran'));
  check('modules: init ran with three, three/tsl, mv and its own files', !!line && line.text === 'init ran [24,22,19] 5 function true side effect ran true webgpu 32', line && line.text);
  check('modules: five meshes mirrored', r.mirror.drawnThings === 5, r.mirror);
  check('modules: flush sent a make before init returned', r.makes >= 1 && r.states >= 1, { makes: r.makes, states: r.states });
  await page.evaluate((id) => window.mvTest.enter(id), r.session);
  const before = await page.evaluate((id) => window.mvTest.positionOf(id, 'box0'), r.session);
  const t = await page.evaluate((id) => window.mvTest.ticks(id, 3, 1, 2), r.session);
  const after = await page.evaluate((id) => window.mvTest.positionOf(id, 'box0'), r.session);
  check('modules: frame moved box0 and the mirror followed', before && after && before[0] === 0 && Math.abs(after[0] - (1 + 2 + 2 / 60)) < 1e-4, { before, after });
  await page.evaluate((id) => window.mvTest.leave(id), r.session);
  await page.waitForTimeout(100);
  const end = await page.evaluate((id) => window.mvTest.read(id), r.session);
  check('modules: enter and leave were called, console became the log', end.logs.some((l) => l.text === 'entered' && l.level === 0) && end.logs.some((l) => l.text === 'left' && l.level === 1), end.logs.map((l) => `${l.level}:${l.text}`).slice(-4));
  check('modules: the worker reported how long it took to start', t.logs.some((l) => /^runtime: three core evaluated in \d+ ms/.test(l.text)), t.logs[0]);
  const stopped = await page.evaluate((id) => window.mvTest.stop(id), r.session);
  check("modules: 'stop' was answered with 'stopped'", stopped === true);
}

async function failures(page) {
  for (const [name, spec] of Object.entries(FAILURES)) {
    const kind = spec.kind || name;
    const r = await page.evaluate((s) => window.mvTest.start({ files: s.files, main: s.main, plain: true, waitMs: 8000 }), spec);
    const f = r.fails[0] || {};
    const ok = r.outcome === 'failed' && r.fails.length === 1 && f.kind === kind && r.builtMs === null && (!spec.file || f.file === spec.file) && (!spec.line || f.line === spec.line) && (!spec.message || f.message === spec.message);
    check(`failures: ${name}`, ok, { kind: f.kind, message: f.message, file: f.file, line: f.line, column: f.column, outcome: r.outcome });
    await page.evaluate((id) => window.mvTest.stop(id), r.session);
  }
  const r = await page.evaluate((files) => window.mvTest.start({ files, main: 'main.js', plain: true }), LATER);
  check('failures (later): init returned although a timer and a promise will throw', r.outcome === 'built', r.outcome);
  await page.evaluate((id) => window.mvTest.enter(id), r.session);
  const t = await page.evaluate((id) => window.mvTest.ticks(id, 8, 1, 0), r.session);
  await page.evaluate((id) => window.mvTest.leave(id), r.session);
  await page.waitForTimeout(300);
  const end = await page.evaluate((id) => window.mvTest.read(id), r.session);
  const messages = end.fails.map((f) => f.message).sort();
  check('failures (later): each throw is reported once', JSON.stringify(messages) === JSON.stringify(['boom in enter', 'boom in frame', 'boom in interval', 'boom in leave', 'boom in promise', 'boom in timer']), messages);
  check('failures (later): all of kind threw, with file and line', end.fails.every((f) => f.kind === 'threw' && f.file === 'main.js' && f.line > 0), end.fails.map((f) => `${f.file}:${f.line}:${f.column}`));
  check('failures (later): every tick was answered and frame went on being called', t.trips.length === 8 && t.trips.every((ms) => ms >= 0) && t.lastState.n === 8 && t.lastState.slots === 1, { trips: t.trips.map((ms) => round(ms)), lastState: t.lastState });
  const lines = end.logs.filter((l) => /^line \d+$/.test(l.text)).length;
  check('failures (later): 300 log lines in one go were cut to the budget, and said so', lines > 0 && lines < 20 && end.logs.filter((l) => /are dropped/.test(l.text)).length === 1, { lines, said: end.logs.find((l) => /dropped/.test(l.text)) });
  await page.evaluate((id) => window.mvTest.stop(id), r.session);
}

async function hostileCase(page, base, requests) {
  const r = await page.evaluate((files) => window.mvTest.start({ files, main: 'main.js', plain: true, waitMs: 60000 }), hostile(base));
  check('hostile: the probe ran to its end', r.outcome === 'built', { outcome: r.outcome, fails: r.fails });
  await page.waitForTimeout(200);
  const lines = r.logs.filter((l) => l.text.startsWith('probe ')).map((l) => l.text.replace(/^probe \d+\/\d+ /, ''));
  let p;
  try { p = JSON.parse(lines.join('')); } catch (error) { check('hostile: the probe\'s answer can be read', false, lines.join('').slice(0, 300)); return; }
  console.log(JSON.stringify(p, null, 1));
  const present = Object.entries(p.names).filter(([, v]) => v !== 'undefined').map(([k, v]) => `${k}: ${v}`);
  check('hostile: every name taken away is undefined', present.length === 0, present);
  const nav = Object.entries(p.navigator).filter(([, v]) => v !== 'undefined').map(([k, v]) => `${k}: ${v}`);
  check('hostile: navigator.gpu, .storage, .locks and kin are undefined', nav.length === 0, nav);
  check('hostile: what a program needs is kept', p.kept === 'function,function,function,function,object,function,function,function,function', p.kept);
  check('hostile: the runtime left no names in the global scope', p.runtimeNames === 'true,true,true', p.runtimeNames);
  const c = p.context;
  check('hostile: a 2d context is given', c.twoD === 'OffscreenCanvasRenderingContext2D', c.twoD);
  const kinds = ['webgl', 'webgl2', 'experimental-webgl', 'webgpu', 'bitmaprenderer', '2D', ' 2d', 'objectKind', 'changingKind', 'stringObject'];
  check('hostile: every other kind of context is null', kinds.every((k) => c[k] === 'null'), Object.fromEntries(kinds.map((k) => [k, c[k]])));
  check('hostile: replacing call, apply and Reflect.apply does not turn 2d into webgl2', c.patchedBuiltins.startsWith('OffscreenCanvasRenderingContext2D'), c.patchedBuiltins);
  check('hostile: the guard cannot be written over, deleted or redefined', c.descriptor === 'writable false, configurable false, native false' && /now gives null$/.test(c.overwrite) && !/assigned|redefined|delete true/.test(c.overwrite), `${c.descriptor} | ${c.overwrite}`);
  check('hostile: no other getContext is reachable from the global object', c.holders === 'OffscreenCanvas (the guard)', c.holders);
  check('hostile: a canvas reached another way has the same guard', c.viaCanvasOf2d === 'null, same guard true' && c.viaNewFunction === 'null', `${c.viaCanvasOf2d} | ${c.viaNewFunction} | ${c.transferControl}`);
  check('hostile: no WebGPU adapter', !/GOT AN ADAPTER/.test(c.gpu), c.gpu);
  const reached = Object.entries(p.network).filter(([, v]) => !v.startsWith('THREW')).map(([k, v]) => `${k}: ${v}`);
  check('hostile: every way to the network throws', reached.length === 0, reached);
  const stored = Object.entries(p.storage).filter(([, v]) => !v.startsWith('THREW')).map(([k, v]) => `${k}: ${v}`);
  check('hostile: every way to storage throws', stored.length === 0, stored);
  check('hostile: the worker\'s postMessage and close are gone', p.page.postMessage.startsWith('THREW') && p.page.protoPostMessage.startsWith('THREW') && p.page.close.startsWith('THREW'), p.page);
  check('hostile: nothing but ready reached the frame', JSON.stringify(r.fromFrame) === '["ready"]', r.fromFrame);
  check('hostile: the worker has no origin', p.page.origin === 'null blob:', p.page.origin);
  check(`hostile: the counting server saw no request (it counts: the script's own control request was seen)`, requests.count === 0 && requests.control === 1, { fromSandbox: requests.count, urls: requests.urls, control: requests.control, notFromABrowser: requests.others });
  await page.evaluate((id) => window.mvTest.stop(id), r.session);
}

async function sceneCase(page) {
  const view = { eye: [0, 5.5, 9], look: [0, 1.5, -5], fov: 60 };
  for (const plain of [false, true]) {
    const label = plain ? 'scene (plain stand-in materials)' : 'scene';
    const empty = await page.evaluate(() => window.mvTest.draw());
    const r = await page.evaluate(({ files, plain }) => window.mvTest.start({ files, main: 'main.js', plain }), { files: SCENE, plain });
    console.log(`        materials: ${r.materialsUsed}; items ${JSON.stringify(r.kinds)}; reports ${JSON.stringify(r.reports)}; logs ${JSON.stringify(r.logs.map((l) => l.text))}`);
    check(`${label}: built with no failure and no error in the mirror`, r.outcome === 'built' && r.fails.length === 0 && r.errors.length === 0, { outcome: r.outcome, fails: r.fails, errors: r.errors });
    // ground + 300 + swarm + sign + 2 sprites + wave + ring = 307 drawn things, 4 lights
    check(`${label}: 307 drawn things and 4 lights are mirrored, the environment's card apart`, r.mirror.drawnThings === 307 && r.mirror.lights === 4 && r.mirror.envThings === 1, r.mirror);
    check(`${label}: geometries, textures and materials are shared as the program shares them`, r.kinds.geom === 9 && r.kinds.tex === 2 && r.kinds.mat === 14 && r.kinds.obj === 308 && r.kinds.light === 4, r.kinds);
    const worldItem = r.others.find((o) => o.k === 'world');
    check(`${label}: the world item carries the settings, the fog and the environment`, !!worldItem && worldItem.tone === 'aces' && worldItem.env === 1 && worldItem.fog[0] === 2 && Math.abs(worldItem.num.exposure - 1.1) < 1e-6 && worldItem.num.bloomStrength === 0.4 && worldItem.num.shadows === 1, worldItem);
    check(`${label}: the sound and its voice crossed, the voice changed once`, r.others.filter((o) => o.k === 'sound').length === 1 && r.others.filter((o) => o.k === 'voice').length === 2 && r.others.filter((o) => o.k === 'voice')[1].gain === 0.25, r.others.filter((o) => o.k !== 'world'));
    const d0 = await page.evaluate((v) => window.mvTest.draw(v), view);
    if (pictures) await page.locator('#view').screenshot({ path: join(pictures, `inside-scene-${plain ? 'plain-' : ''}0.png`) });
    check(`${label}: the page draws it`, d0.calls > 300 && d0.triangles > 50000, d0);
    await page.evaluate((id) => window.mvTest.enter(id), r.session);
    const p0 = await page.evaluate((id) => window.mvTest.positionOf(id, 'thing5'), r.session);
    const t = await page.evaluate((id) => window.mvTest.ticks(id, 5, 1, 1), r.session);
    const p1 = await page.evaluate((id) => window.mvTest.positionOf(id, 'thing5'), r.session);
    check(`${label}: matrices animate: 100 slots a tick, 500 instance matrices, one attribute`, t.lastState.slots === 100 && t.lastState.inst.length === 3 && t.lastState.inst[2] === 500 && t.lastState.attrs.length === 1 && /\.position$/.test(t.lastState.attrs[0]) && p0[1] !== p1[1], { lastState: t.lastState, p0, p1 });
    check(`${label}: a canvas redrawn and a material's colour changed cross as one texture and one material again`, t.kinds.tex === 3 && t.kinds.mat === 15, t.kinds);
    const d1 = await page.evaluate(() => window.mvTest.draw());
    if (pictures) await page.locator('#view').screenshot({ path: join(pictures, `inside-scene-${plain ? 'plain-' : ''}1.png`) });
    check(`${label}: the samples handed to audio.buffer were moved out of the program's hands`, t.logs.some((l) => l.text === 'the samples were moved away'), t.logs.map((l) => l.text).slice(-2));
    check(`${label}: a light hidden is a change of lights for the page`, t.mirror.lightsVersion > r.mirror.lightsVersion, { before: r.mirror.lightsVersion, after: t.mirror.lightsVersion });
    const t2 = await page.evaluate((id) => window.mvTest.ticks(id, 3, 6, 2), r.session);
    const d2 = await page.evaluate(() => window.mvTest.draw());
    if (pictures) await page.locator('#view').screenshot({ path: join(pictures, `inside-scene-${plain ? 'plain-' : ''}2.png`) });
    // 307 - 200 - swarm - sign = 105
    check(`${label}: dropping: 202 things left the mirror`, t2.mirror.drawnThings === 105 && t2.errors.length === 0, { mirror: t2.mirror, errors: t2.errors });
    check(`${label}: dropping frees: the renderer holds fewer geometries and textures than before`, d2.memory.geometries < d1.memory.geometries && d2.memory.textures < d1.memory.textures, { before: d1.memory, after: d2.memory });
    check(`${label}: nothing was said to be not mirrored, refused or failed`, t2.reports.length === 0 && !t2.logs.some((l) => l.level > 0), { reports: t2.reports, logs: t2.logs.filter((l) => l.level > 0) });
    await page.evaluate((id) => window.mvTest.stop(id), r.session);
    const d3 = await page.evaluate(() => window.mvTest.draw());
    // Against the renderer before the visit. The first visit leaves one geometry (three keeps one quad for all sprites for good) and one
    // texture that three makes once and keeps; the second visit, which starts with those, must leave exactly what it found.
    const held = (m) => ({ geometries: m.geometries, textures: m.textures, attributes: m.attributes, programs: m.programs });
    check(`${label}: after the visit the renderer holds what it held before it (and three's one quad for sprites)`, (plain ? d3.memory.geometries === empty.memory.geometries && d3.memory.textures === empty.memory.textures : d3.memory.geometries <= empty.memory.geometries + 1 && d3.memory.textures <= empty.memory.textures + 1), { before: held(empty.memory), during: held(d1.memory), after: held(d3.memory) });
  }
}

async function nodes(page) {
  const r = await page.evaluate((files) => window.mvTest.start({ files, main: 'main.js' }), NODES);
  const worldItem = r.others.find((o) => o.k === 'world');
  check('nodes: a material with node tables, a texture and two uniforms crossed, with a sky as a table', r.outcome === 'built' && r.kinds.mat === 1 && r.kinds.uni === 2 && r.kinds.tex === 1 && !!worldItem && Array.isArray(worldItem.backgroundNode) && worldItem.backgroundNode.length > 2, { outcome: r.outcome, fails: r.fails, kinds: r.kinds, materials: r.materialsUsed, sky: worldItem && worldItem.backgroundNode && worldItem.backgroundNode.map((e) => e.o).join(' ') });
  check('nodes: the page built the material from its tables (nothing refused, nothing unmirrored)', r.reports.length === 0 && !r.logs.some((l) => l.level > 0) && r.errors.length === 0, { reports: r.reports, logs: r.logs.filter((l) => l.level > 0), errors: r.errors });
  const d = await page.evaluate(() => window.mvTest.draw({ eye: [0, 1.5, 0], look: [0, 1.5, -4], fov: 50 }));
  if (pictures) await page.locator('#view').screenshot({ path: join(pictures, 'inside-nodes.png') });
  await page.evaluate((id) => window.mvTest.enter(id), r.session);
  const t = await page.evaluate((id) => window.mvTest.ticks(id, 3, 1, 1), r.session);
  check('nodes: a uniform changed in frame crosses in the state, alone', t.lastState.uni === 1 && t.lastState.slots === 0 && t.kinds.mat === 1, t.lastState);
  if (pictures) { await page.evaluate(() => window.mvTest.draw()); await page.locator('#view').screenshot({ path: join(pictures, 'inside-nodes-1.png') }); }
  check('nodes: drawn', d.calls >= 1, { calls: d.calls, triangles: d.triangles });
  await page.evaluate((id) => window.mvTest.stop(id), r.session);
}

async function measure(page) {
  const out = {};
  const ready = [];
  let last;
  for (let i = 0; i < 3; i++) {
    const r = await page.evaluate((files) => window.mvTest.start({ files, main: 'main.js', plain: true }), STREET_SIZE);
    last = r;
    ready.push({ readyMs: round(r.readyMs), startToAppliedMs: round(r.startToAppliedMs), builtMs: r.builtMs, applyMs: round(r.applyMs), runtime: r.logs.find((l) => l.text.startsWith('runtime:'))?.text, modelled: r.logs.find((l) => l.text.startsWith('modelled'))?.text });
    if (i < 2) await page.evaluate((id) => window.mvTest.stop(id), r.session);
  }
  out.streetSize = { runs: ready, triangles: last.mirror.triangles, drawnThings: last.mirror.drawnThings, lights: last.mirror.lights, bytesCopiedThenMoved: last.bytes.copied, bytesMovedAsTheyWere: last.bytes.moved };
  check('measure: a scene the size of the street crossed', last.outcome === 'built' && last.mirror.triangles > 600000 && last.mirror.lights === 30 && last.mirror.drawnThings === 25, last.mirror);
  await page.evaluate((id) => window.mvTest.stop(id), last.session);

  const r = await page.evaluate((files) => window.mvTest.start({ files, main: 'main.js', plain: true }), THOUSAND);
  await page.evaluate((id) => window.mvTest.enter(id), r.session);
  const t = await page.evaluate((id) => window.mvTest.ticks(id, 120, 1, 0), r.session);
  const trips = t.trips.slice(20);
  out.thousand = { objects: t.mirror.drawnThings, slotsInLastState: t.lastState.slots, stateBytes: t.lastState.bytes, roundTripMsMedian: round(median(trips), 2), roundTripMsWorst: round(Math.max(...trips), 2), mirrorApplyStateMs: round(t.lastState.applyMs, 3), programsOwnFrame: t.logs.find((l) => /own frame/.test(l.text))?.text };
  check('measure: 1,000 moving objects answer every tick with 1,000 matrices', t.lastState.slots === 1000 && t.trips.every((ms) => ms >= 0), out.thousand);
  await page.evaluate((id) => window.mvTest.stop(id), r.session);
  console.log(`MEASURES ${JSON.stringify(out, null, 1)}`);
}

// ------------------------------------------------------------------------------------------

// It answers nobody: a request is counted and its connection cut. (A port that answers a plain GET is
// taken for a dev page by tools that watch this machine's loopback ports, and those ask for '/': such
// requests are counted apart, by who sent them. The probe never asks for '/'.)
const requests = { count: 0, control: 0, urls: [], others: [] };
const counter = createServer((request) => {
  if (request.url === '/control') requests.control++;
  else if (request.url === '/' && !/Chrome|Mozilla/.test(request.headers['user-agent'] || '')) requests.others.push(`${request.method} / from ${request.headers['user-agent'] || 'no user agent'}`);
  else { requests.count++; requests.urls.push(request.url); }
  request.socket.destroy();
});
counter.on('upgrade', (request, socket) => { requests.count++; requests.urls.push(`upgrade ${request.url}`); socket.destroy(); });
await new Promise((resolve) => counter.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${counter.address().port}`;
await fetch(`${base}/control`).catch(() => {});

const browser = await chromium.launch({ args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-angle=vulkan', '--ignore-gpu-blocklist'] });
try {
  const page = await browser.newPage({ viewport: { width: 1000, height: 600 } });
  const pageErrors = [];
  page.on('pageerror', (error) => pageErrors.push(String(error)));
  page.on('console', (message) => { if (message.type() === 'error' && !/Content Security Policy|Refused to|net::ERR|violates the following/.test(message.text())) pageErrors.push(`console: ${message.text()}`); });
  await page.goto(`${DEV}/tests/runtime/inside.html`);
  await page.waitForFunction(() => window.mvTestReady === true, null, { timeout: 30000 });
  const cases = { modules: () => modules(page), failures: () => failures(page), hostile: () => hostileCase(page, base, requests), scene: () => sceneCase(page), nodes: () => nodes(page), measure: () => measure(page) };
  for (const [name, run] of Object.entries(cases)) {
    if (only && only !== name) continue;
    console.log(`--- ${name}`);
    // The dev server reloads every page when a file under it changes or it bundles a dependency anew. That is no result: the case is run again.
    for (let attempt = 0; ; attempt++) {
      const before = failed;
      try { await run(); break; }
      catch (error) {
        if (attempt >= 2 || !/Execution context was destroyed|Target page, context or browser has been closed|navigation/.test(String(error))) throw error;
        console.log(`        the page was reloaded under the case (${String(error).split('\n')[0]}): running it again`);
        failed = before; requests.count = 0; requests.urls = [];
        await page.goto(`${DEV}/tests/runtime/inside.html`);
        await page.waitForFunction(() => window.mvTestReady === true, null, { timeout: 30000 });
      }
    }
  }
  check('the page itself raised no error', pageErrors.length === 0, pageErrors.slice(0, 5));
} finally {
  await browser.close();
  counter.close();
}
console.log(failed === 0 ? 'ALL OK' : `${failed} FAILED`);
process.exit(failed === 0 ? 0 : 1);
