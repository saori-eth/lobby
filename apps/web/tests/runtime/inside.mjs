// Tries the sandbox worker (packages/engine/sandbox/inside) and the page's mirror (packages/engine/sandbox/mirror.ts) for real.
//
//   NODE_PATH=/path/to/node_modules node tests/runtime/inside.mjs [--only name] [--pictures dir]
//
// It needs the dev server of this tree (MV_WEB_URL, ../web-url.mjs) to serve tests/runtime/inside.html,
// and starts headless Chromium with a GPU. It starts one more server of its own, on 127.0.0.1 and a
// free port, that serves nothing and counts every request: a hostile program is told that address,
// and the count must stay at zero.
//
// What it shows, each as a line that says ok or FAILED:
//   modules   a program of several files loads and runs: 'three', 'three/tsl', 'mv' and its own files
//   failures  each failure kind is reported as that kind: file-missing, import-unknown, import-cycle,
//             syntax, no-program, no-init, threw; a throw in frame, a timer and a promise is reported
//             once each and the ticks go on being answered
//   outside   the phase before init (the wire's rule 9): every file is loaded, then `outside` is
//             called, then its answer goes up, then `init` runs; what `outside` is handed and what
//             not; a program with an outside only, with an init only and with neither; a program that
//             does not load; an outside that throws, returns a promise or never returns, and each
//             failure kind of the mesh writer, each said in the answer and in no failure of its own;
//             what a program cannot make the answer say (a kind of its choosing) and cannot keep
//             from being said (by breaking the phase); the same name gives the same bytes twice, and `random`
//             is the row the first four bytes of the name start; what comes down while the phase and
//             init run waits for init
//   hostile   the names taken away are gone; no WebGL or WebGPU context can be had; the network and
//             storage cannot be reached (zero requests at the counting server)
//   scene     a few hundred objects with instancing, textures, lights and sprites cross and the mirror
//             draws them; matrices animate; dropping frees
//   nodes     a surface written with 'three/tsl' crosses as node tables and the page builds it with
//             packages/engine/sandbox/materials.ts; a uniform changed in frame crosses in the state
//   app       the part of 'mv' that packages/engine/sandbox/inside/app.js adds. In the host's copy: the shared
//             state goes up as the keys that changed and the keys that are gone, after init, after a
//             frame and after a batch of events, at 8 patches and 6 KiB a second at the most, and not at
//             all while it is too large or no JSON; events come with who sent them; nothing is drawn,
//             heard or offered. In a visitor's copy: the state is a frozen copy that only a welcome and
//             a patch change, each raising `state`, and a patch that would make it too large is
//             dropped whole; sends before the welcome wait, 32 messages and
//             16 KiB at the most, and go in order after it; the rates of sends; who is inside, and
//             `enter` and `leave` from the difference of two ticks; actions declared, changed, moved,
//             removed and triggered; what a host says while init still runs waits for init. The
//             page plays the host, the gate and the page at once: it posts the wire's Down messages
//             itself.
//   control   `control` and `f.input` of 'mv' (the wire's rule 10): when a take gives the visitor and
//             when a dead handle; what of the handle goes up as the state's `ctl`, in the world, in its
//             ranges whatever the program wrote, and as the visitor stood where it wrote nothing; the
//             page's word that ends it; the keys that are down and the ones that went down; nothing of
//             it in the host's copy. programs/square walks its square, and the walking player that the
//             contract (packages/engine/program.d.ts) prints whole walks, jumps and stops at its pillar.
//   things    `person`, `thing` and `history` of 'mv' (the wire's rule 11) in the real worker; what the
//             runtime does with them is tried whole in packages/engine/tests/things.test.mjs. The one declaration,
//             before anything else and the same in both copies; what comes down while init runs, of
//             which nothing is lost; a tick that says what others did before it raises "enter" and calls
//             frame; what goes up: a claim at once, the body in the answer to a tick and nowhere else;
//             a long history drawn while the ticks go on being answered; the same file at the host;
//             and what a tick takes in a block full of things and people.
//   measure   worker start; a scene the size of the street from start to applied; bytes copied and
//             moved; a tick with 1,000 moving objects
//
// THERE IS NO GATE IN THIS TEST: the page speaks to the worker itself (tests/runtime/inside-page.js).
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { webUrl } from '../web-url.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const BASE = await webUrl();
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
  'no-program': { files: { 'main.js': `export const init = 5;\n` }, main: 'main.js', file: 'main.js' },
  // The outside is not asked for in this case: a program that has nothing else has nothing to start.
  'no-init': { files: { 'main.js': `export function outside(mesh) {}\n` }, main: 'main.js', file: 'main.js' },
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
  for (const name of ['fetch', 'XMLHttpRequest', 'WebSocket', 'WebSocketStream', 'EventSource', 'WebTransport', 'RTCPeerConnection', 'RTCDataChannel', 'indexedDB', 'caches', 'BroadcastChannel', 'Worker', 'SharedWorker', 'importScripts', 'VideoDecoder', 'VideoEncoder', 'ImageDecoder', 'AudioDecoder', 'AudioEncoder', 'postMessage', 'close', 'localStorage', 'sessionStorage', 'webkitRequestFileSystem', 'webkitRequestFileSystemSync', 'webkitResolveLocalFileSystemURL', 'webkitResolveLocalFileSystemSyncURL', 'cookieStore', '__mv_tsl', '__mv_remote', '__mv_mv', '__mv_app', '__mv_hold', '__mv_writer', '__mv_modules', '__mv_outside', '__mv_css', '__mv_panels']) r.names[name] = (name in g ? 'in ' : '') + typeof g[name];
  r.navigator = {};
  for (const name of ['gpu', 'ml', 'storage', 'locks', 'serviceWorker', 'usb', 'hid', 'serial', 'connection', 'permissions', 'sendBeacon']) r.navigator[name] = (name in navigator ? 'in ' : '') + typeof navigator[name];
  r.kept = [typeof setTimeout, typeof performance.now, typeof Math.random, typeof crypto.getRandomValues, typeof WebAssembly, typeof eval, typeof Function, typeof TextEncoder, typeof OffscreenCanvas].join();
  r.runtimeNames = [typeof __mv_things === 'undefined', typeof MV_PARTS === 'undefined', typeof MV_WIRE === 'undefined', typeof boot === 'undefined'].join();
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
  world.set({ environment: env, environmentIntensity: 0.5, toneMapping: 'aces', exposure: 1.1, shadows: true, people: false, fly: false, post: { bloom: { strength: 0.4, radius: 0.5, threshold: 1 }, vignette: 0.2 } });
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
  check('hostile: the runtime left no names in the global scope', p.runtimeNames === 'true,true,true,true', p.runtimeNames);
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
    check(`${label}: the world item carries the settings, the fog and the environment`, !!worldItem && worldItem.tone === 'aces' && worldItem.env === 1 && worldItem.fog[0] === 2 && Math.abs(worldItem.num.exposure - 1.1) < 1e-6 && worldItem.num.bloomStrength === 0.4 && worldItem.num.shadows === 1 && worldItem.num.people === 0 && worldItem.num.fly === 0, worldItem);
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
// The mv surface of packages/engine/sandbox/inside/app.js: programs that note what they saw and say it when asked
// ------------------------------------------------------------------------------------------

/**
 * What every program of the `app` case starts with. `say` notes something under a name; a tick whose
 * time is -1 has all of it logged as JSON, in pieces one line of the log holds, and forgotten.
 */
const NOTES = `const R = {};
const say = (key, value) => { (R[key] || (R[key] = [])).push(value); };
const tryIt = (fn) => { try { return fn(); } catch (error) { return error.name + ': ' + String(error.message).slice(0, 70); } };
function dump() {
  const all = JSON.stringify(R).replace(/[^\\x20-\\x7e]/g, (c) => '\\\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
  for (const key of Object.keys(R)) delete R[key];
  const n = Math.ceil(all.length / 400) || 1;
  for (let i = 0; i < n; i++) console.log('DUMP ' + i + '/' + n + ' ' + all.slice(i * 400, i * 400 + 400));
}
`;

/** The host's copy: the state it writes is compared and sent, events come with who sent them, and nothing is drawn, heard or offered. */
const APP_HOST = { 'main.js': `import { world, app, action, audio, scene } from 'mv';
import { Object3D } from 'three';
${NOTES}
const LONG = 'k'.repeat(65);
const steps = {
  1() { app.state.score = 2; },
  2() { delete app.state.gone; app.state.list.push(3); },
  3() { app.state = { fresh: true, t: { toJSON() { return { viaToJSON: 1 }; } }, f() {}, u: undefined }; },
  4() {},
  5() { app.state.big = '\u00e9'.repeat(6200); },
  6() { delete app.state.big; app.state.ok = 1; },
  7() { const circle = {}; circle.self = circle; app.state.circle = circle; },
  8() { delete app.state.circle; app.state[LONG] = 1; },
  9() { delete app.state[LONG]; app.state[LONG.slice(1)] = 1; },
  10() { app.state = new Proxy({}, { ownKeys() { throw new Error('trap sprung'); } }); },
  11() { app.state = { after: 'proxy' }; Object.defineProperty(app.state, '__proto__', { value: { polluted: true }, enumerable: true, configurable: true, writable: true }); },
  12() { say('assign', [tryIt(() => { app.state = null; }), tryIt(() => { app.state = [1]; }), tryIt(() => { app.state = 'text'; }), tryIt(() => { app.send = 1; }), tryIt(() => { world.isHost = false; return world.isHost; })]); },
  13() { let reads = 0; app.state = { get twist() { reads += 1; app.state = { swapped: true }; return 'read ' + reads; }, tail: 1 }; },
  20(f) { say('people', { me: f.me, others: f.others.map((o) => o.id), players: world.players().map((p) => p.id), events: 'events' in f, same: world.players()[0] === f.others[0], hand: JSON.parse(JSON.stringify(f.others[0].hands[0])), noHand: f.others[0].hands[1], head: f.others[0].head.position.slice() }); },
  21(f) { say('people', { others: f.others.map((o) => o.id), players: world.players().map((p) => p.id) }); },
};
export function init() {
  say('start', { isHost: world.isHost, me: world.me, players: world.players().length, frozen: Object.isFrozen(app.state), keys: Object.keys(app.state).length });
  app.state.score = 1; app.state.list = [1, 2]; app.state.gone = 'soon';
  world.set({ exposure: 2 });
  const sound = audio.buffer([new Float32Array(64)], 48000);
  audio.play(sound, { loop: true }).stop();
  const handle = action({ label: 'nobody is here', at: new Object3D(), onTrigger() { say('triggered', 1); } });
  handle.set({ label: 'still nobody' });
  app.on('hit', (data, from) => {
    say('hit', [data, from]);
    app.state.hits = (app.state.hits || 0) + 1;
    say('sent', [app.send('all', { n: 1 }), app.sendTo(from, 'you', 'hello'), app.send('bare'), tryIt(() => app.sendTo(0, 'x')), tryIt(() => app.sendTo(2 ** 24, 'x')), tryIt(() => app.sendTo(2 ** 53, 'x')), tryIt(() => app.sendTo(1.5, 'x')), tryIt(() => app.sendTo('7', 'x'))]);
  });
  for (const name of ['enter', 'leave', 'state']) app.on(name, (a) => say(name, a));
}
export function enter() { say('export', 'enter'); }
export function leave() { say('export', 'leave'); }
export function frame(f) { if (f.time === -1) return dump(); if (steps[f.time]) steps[f.time](f); }
` };

/** The host's copy again: a state that changes at every frame, small and large. */
const APP_PACE = { 'main.js': `import { app } from 'mv';
${NOTES}
let n = 0;
export function init() { app.state.n = 0; }
export function frame(f) {
  if (f.time === -1) { say('n', n); return dump(); }
  if (f.time === 1) app.state.n = ++n;
  if (f.time === 2) app.state.pad = String(++n).padStart(8, '0') + 'x'.repeat(3000);
}
` };

/** A visitor's copy: sends held until the welcome, the frozen state and its event, events, and who is inside. */
const APP_VISITOR = { 'main.js': `import { world, app } from 'mv';
${NOTES}
let old = null;
let kept = null;
const first = (data, from) => { say('ping', ['first', data, from]); say('pong', app.send('pong', { got: data })); app.off('ping', first); app.on('ping', second); };
const second = (data, from) => { say('ping', ['second', data, from]); };
const a = () => { say('multi', 'a'); app.off('multi', b); throw new Error('boom in a handler'); };
const b = () => { say('multi', 'b'); };
const c = async () => { say('multi', 'c'); throw new Error('boom in a promise of a handler'); };
const steps = {
  20(f) { kept = f.others[1]; say('people', { me: world.me, players: world.players().map((p) => p.id), others: f.others.map((o) => o.id), same: world.players()[1] === f.others[0], self: world.players()[0].position === f.me.position, hands: JSON.parse(JSON.stringify(f.me.hands)), otherHands: JSON.parse(JSON.stringify(f.others[0].hands)), otherFeet: f.others[0].position.slice(), events: 'events' in f }); },
  21(f) { say('people', { players: world.players().map((p) => p.id), others: f.others.map((o) => o.id), keptIsTheSame: kept === f.others[0] }); },
  22(f) { say('people', { players: world.players().map((p) => p.id), others: f.others.map((o) => o.id) }); },
  23(f) { say('people', { players: world.players().map((p) => p.id), others: f.others.length, sameList: f.others === steps.list }); },
  30() { say('me', world.me); say('late', app.send('late', 'after offline')); },
  40() { let inner = null; const outer = app.send('outer', { toJSON() { inner = app.send('inner', 1); return { v: 1 }; } }); say('reenter', [outer, inner]); say('half', app.send('half', 'a\\ud83db')); },
  41() {
    const before = JSON.stringify(app.state);
    say('bypass', [
      tryIt(() => Object.defineProperty(app, 'state', { value: { mine: 1 } })), tryIt(() => Object.setPrototypeOf(app.state, { injected: 1 })), tryIt(() => { app.state.a.b[0] = 9; }), tryIt(() => { delete app.state.n; }),
      tryIt(() => Object.defineProperty(app.state, 'n', { value: 5 })), tryIt(() => { app.state.a = {}; }), tryIt(() => { app.on = () => {}; }), tryIt(() => Object.assign(app.state, { n: 7 })),
    ]);
    say('unchanged', JSON.stringify(app.state) === before && app.state.injected === undefined);
  },
};
export function init() {
  say('start', { isHost: world.isHost, me: world.me, frozen: Object.isFrozen(app.state), keys: Object.keys(app.state).length, write: tryIt(() => { app.state.x = 1; }), assign: tryIt(() => { app.state = {}; }), sendTo: tryIt(() => app.sendTo(1, 'x')), isHostWrite: tryIt(() => { world.isHost = true; return world.isHost; }), meWrite: tryIt(() => { world.me = 5; return world.me; }) });
  const held = [];
  for (let i = 0; i < 40; i++) held.push(app.send('early', { i }));
  say('held', held);
  say('refused', [
    tryIt(() => app.send({ toString() { return 'sneaky'; } }, 1)), tryIt(() => app.send('state', 1)), tryIt(() => app.send('enter')), tryIt(() => app.send('leave')),
    tryIt(() => app.send('1abc')), tryIt(() => app.send('')), tryIt(() => app.send('a'.repeat(33))), tryIt(() => app.send('with space')), tryIt(() => app.send('ok', 10n)),
    tryIt(() => { const o = {}; o.o = o; return app.send('ok', o); }), tryIt(() => app.send('ok', '\u00e9'.repeat(2048))), tryIt(() => app.on('no name', () => {})), tryIt(() => app.on('ok', 5)),
  ]);
  app.on('state', (keys) => {
    const s = app.state;
    say('state', { keys, state: s, own: Object.keys(s), me: world.me, isNew: s !== old, oldN: old && old.n, deep: Object.isFrozen(s) && (!s.a || (Object.isFrozen(s.a) && Object.isFrozen(s.a.b))), write: tryIt(() => { s.n = 99; }), deepWrite: s.a ? tryIt(() => { s.a.b.push(3); }) : null, polluted: [({}).polluted, ({}).x, s.polluted].map((v) => v === undefined) });
    old = s;
  });
  app.on('ping', first);
  app.on('multi', a); app.on('multi', b); app.on('multi', c);
  app.on('bare', (data, from) => say('bare', [data === undefined, from]));
  app.on('before', () => say('before', 1));
  for (const name of ['enter', 'leave']) app.on(name, (id) => say(name, id));
}
export function enter() { say('export', 'enter'); }
export function leave() { say('export', 'leave'); }
export function frame(f) { if (f.time === -1) return dump(); if (f.time === 20) steps.list = f.others; if (steps[f.time]) steps[f.time](f); }
` };

/** A visitor's copy that notes how long each key of its state is, and nothing else: the states of its case are too long to note whole. */
const APP_FULL = { 'main.js': `import { app } from 'mv';
${NOTES}
export function init() { app.on('state', () => say('state', Object.fromEntries(Object.entries(app.state).map(([key, value]) => [key, JSON.stringify(value).length])))); }
export function frame(f) { if (f.time === -1) dump(); }
` };

/** A visitor's copy: how many bytes wait for the welcome, and the rates of sends after it. */
const APP_HELD = { 'main.js': `import { world, app } from 'mv';
${NOTES}
const K4 = 'x'.repeat(4094);
const steps = {
  1() { const sent = []; for (let i = 0; i < 25; i++) sent.push(app.send('fast', i)); say('fast', sent); },
  2() { say('heavy', [app.send('heavy', '\u00e9'.repeat(1999)), app.send('heavy', '\u00e9'.repeat(1999)), app.send('heavy', '\u00e9'.repeat(1999))]); },
  3() { say('me', world.me); say('late', app.send('late', 1)); },
};
export function init() { say('bytes', [app.send('b', K4), app.send('b', K4), app.send('b', K4), app.send('b', K4), app.send('b', 1), tryIt(() => app.send('b', K4 + 'x'))]); }
export function frame(f) { if (f.time === -1) return dump(); if (steps[f.time]) steps[f.time](f); }
` };

/** A visitor's copy whose init takes half a second, while its host has answered already. */
const APP_EARLY = { 'main.js': `import { world, app } from 'mv';
${NOTES}
export async function init() {
  app.on('state', (keys) => say('state', { keys, me: world.me, n: app.state.n }));
  app.on('hello', (data, from) => say('hello', [data, from]));
  say('held', app.send('first', 1));
  await new Promise((resolve) => setTimeout(resolve, 500));
  say('whileInit', { me: world.me, keys: Object.keys(app.state).length });
}
export function enter() { say('export', 'enter'); }
export function frame(f) { if (f.time === -1) return dump(); }
` };

/** A visitor's copy: actions declared, changed, moved, removed, triggered, and more of them than are shown. */
const APP_ACTIONS = { 'main.js': `import { action, scene } from 'mv';
import { Object3D } from 'three';
${NOTES}
const parent = new Object3D();
const lever = new Object3D();
let pull, sit, once, odd;
const extra = [];
const steps = {
  1() { lever.position.x += 0.005; },
  2() { lever.position.x += 0.02; },
  3() { parent.position.y = 0.5; },
  4() { pull.set({ label: 'Push', distance: 0.1 }); },
  5() { sit.remove(); sit.remove(); sit.set({ label: 'gone' }); },
  6() { for (let i = 0; i < 34; i++) extra.push(action({ label: 'extra ' + i, at: [0, 1, 0], onTrigger() { say('extra', i); } })); },
  7() { extra[0].remove(); },
};
export function init() {
  parent.add(lever); scene.add(parent); lever.position.set(1, 1, 2);
  pull = action({ label: 'Pull', at: lever, onTrigger() { say('pulled', 1); } });
  sit = action({ label: 'Sit\\u202e\\u0000 down\\u200b \\ud83d\\ude00' + 'x'.repeat(60), at: [100, -5, NaN], distance: 100, onTrigger() {} });
  once = action({ label: 'Once', at: [0, 0, 0], onTrigger() { say('once', 1); once.remove(); } });
  odd = action({ label: { toString() { throw new Error('no'); } }, at: { length: 3, get 0() { throw new Error('no'); } }, distance: NaN, onTrigger() { say('odd', 1); throw new Error('boom in onTrigger'); } });
  say('refused', [tryIt(() => action(null)), tryIt(() => action({ label: 'x', at: [0, 0, 0] })), tryIt(() => action({ label: 'x', onTrigger() {} })), tryIt(() => action({ label: 'x', at: 5, onTrigger() {} }))]);
}
export function frame(f) { if (f.time === -1) return dump(); if (steps[f.time]) steps[f.time](f); }
` };

let appTick = 1000;
/** One tick with this time, answered. */
const step = (page, id, time, more) => page.evaluate(([id, spec]) => window.mvTest.tick(id, spec), [id, { n: appTick++, time, ...(more || {}) }]);
const readOf = (page, id) => page.evaluate((id) => window.mvTest.read(id), id);
const downTo = (page, id, message) => page.evaluate(([id, message]) => window.mvTest.down(id, message), [id, message]);
const startApp = (page, files, role, more) => page.evaluate((spec) => window.mvTest.start(spec), { files, main: 'main.js', plain: true, role, ...(more || {}) });

/** Has the program log what it noted, and reads it. */
async function dump(page, id) {
  const before = (await readOf(page, id)).logs.length;
  await step(page, id, -1);
  const lines = (await readOf(page, id)).logs.slice(before).map((l) => l.text);
  const pieces = lines.map((line) => /^DUMP (\d+)\/(\d+) ([\s\S]*)$/.exec(line)).filter(Boolean);
  if (pieces.length === 0 || pieces.length !== Number(pieces[0][2])) return { incomplete: lines.map((line) => line.slice(0, 90)) };
  return JSON.parse(pieces.map((piece) => piece[3]).join(''));
}

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const errors = (list, pattern) => list.every((entry) => typeof entry === 'string' && pattern.test(entry));

async function appCase(page) {
  // ---- the host's copy -------------------------------------------------------------------
  {
    const r = await startApp(page, APP_HOST, 'host');
    const id = r.session;
    check('app host: built', r.outcome === 'built' && r.fails.length === 0, { outcome: r.outcome, fails: r.fails });
    check('app host: the state written in init went up once, whole, after init', r.shares.length === 1 && r.shares[0].set === '{"score":1,"list":[1,2],"gone":"soon"}' && same(r.shares[0].del, []), r.shares);
    check('app host: nothing is heard or offered and world.set sets nothing: audio and action left no item, and the world\'s settings are those of a program that set none', r.acts.length === 0 && same(r.others.map((o) => o.k), ['world']) && Object.keys(r.others[0].num).length === 0 && same(r.kinds, { world: 1 }), { acts: r.acts, others: r.others, kinds: r.kinds });
    const seen = [];
    for (let time = 1; time <= 12; time++) {
      await step(page, id, time);
      await page.waitForTimeout(190);
      seen.push((await readOf(page, id)).shares.length);
    }
    const after = await readOf(page, id);
    const K64 = 'k'.repeat(64);
    const expected = [
      ['{"score":2}', []],
      ['{"list":[1,2,3]}', ['gone']],
      ['{"fresh":true,"t":{"viaToJSON":1}}', ['score', 'list']],
      ['{"ok":1}', []],
      [`{"${K64}":1}`, []],
      ['{"after":"proxy","__proto__":{"polluted":true}}', ['fresh', 't', 'ok', K64]],
    ];
    check('app host: each change went up as the keys that changed and the keys that are gone, as JSON text; toJSON is JSON\'s own, a function and undefined are no part',
      same(after.shares.slice(1).map((s) => [s.set, s.del]), expected), after.shares.slice(1).map((s) => [s.set.slice(0, 80), s.del.map((k) => k.slice(0, 8))]));
    check('app host: a frame that changed nothing, a state over 12 KiB, a circle, a key of 65 characters and a proxy that throws sent nothing', same(seen, [2, 3, 4, 4, 4, 5, 5, 5, 6, 6, 7, 7]), seen);
    const said = after.logs.map((l) => l.text);
    check('app host: and the log said why, each once', [/^app\.state is 124\d\d bytes as JSON, over the 12288/, /^app\.state cannot be written as JSON: TypeError/, /^app\.state has a key that is longer than 64 characters/, /^app\.state cannot be written as JSON: Error: trap sprung/].every((p) => said.filter((line) => p.test(line)).length === 1), said.filter((line) => /^app\.state/.test(line)).map((line) => line.slice(0, 90)));
    // Events: with who sent them, and the state a handler changed goes up after the batch.
    await downTo(page, id, { t: 'event', name: 'hit', from: 7, json: '{"a":1}' });
    await downTo(page, id, { t: 'event', name: 'hit', from: 0, json: '{"a":2}' });
    await downTo(page, id, { t: 'event', name: 'hit', from: 2 ** 24, json: '{"a":3}' });
    await downTo(page, id, { t: 'event', name: 'hit', from: 7.5, json: '{"a":4}' });
    await downTo(page, id, { t: 'event', name: 'hit', from: 8, json: 'this is no JSON' });
    await downTo(page, id, { t: 'event', name: 'enter', from: 7, json: '77' });
    await downTo(page, id, { t: 'event', name: 'state', from: 7, json: '["score"]' });
    await downTo(page, id, { t: 'welcome', me: 5, epoch: 1, state: '{"planted":1}' });
    await downTo(page, id, { t: 'patch', state: '{"set":{"planted":2}}' });
    await downTo(page, id, { t: 'act', id: 1 });
    await downTo(page, id, { t: 'enter' });
    await page.waitForTimeout(250);
    // People: the host's copy has no visitor of its own.
    await step(page, id, 20, { others: [{ id: 3, position: [1, 0, 1], head: [1, 1.5, 1], left: { position: [1, 1, 1.5] } }, { id: 5 }] });
    await step(page, id, 21, { others: [{ id: 5 }] });
    await downTo(page, id, { t: 'leave' });
    await page.waitForTimeout(100);
    const notes = await dump(page, id);
    const end = await readOf(page, id);
    check('app host: it is the host, goes by no number, and its state is a plain object it may write', same(notes.start, [{ isHost: true, me: 0, players: 0, frozen: false, keys: 0 }]), notes.start);
    check('app host: app.state takes an object only, and app and world.isHost cannot be written over', notes.assign && errors(notes.assign[0], /^TypeError/), notes.assign);
    check('app host: an event came with its data and the number of who sent it; one from nobody, with a lifecycle name or with no JSON did not', same(notes.hit, [[{ a: 1 }, 7]]) && notes.state === undefined && end.logs.some((l) => /^an event 'hit' came with data that is no JSON/.test(l.text)), { hit: notes.hit, state: notes.state });
    check('app host: send goes to everyone (to 0), sendTo to one; sendTo refuses 0, 2^24, 2^53, 1.5 and a text', notes.sent && same(notes.sent[0].slice(0, 3), [true, true, true]) && errors(notes.sent[0].slice(3), /^RangeError/) && same(end.sends.map((s) => [s.name, s.json, s.to]), [['all', '{"n":1}', 0], ['you', '"hello"', 7], ['bare', '', 0]]), { sent: notes.sent, sends: end.sends });
    check('app host: what the handler wrote to the state went up after the event', end.shares.length === 8 && end.shares[7].set === '{"hits":1}', end.shares.slice(7));
    check('app host: a welcome, a patch and an action\'s trigger mean nothing to it', notes.triggered === undefined && end.shares.every((s) => !/planted/.test(s.set)), notes.triggered);
    check('app host: enter and leave tell of the people inside; frame.me is null; there is no frame.events', same(notes.enter, [3, 5]) && same(notes.leave, [3, 5]) && same(notes.people, [{ me: null, others: [3, 5], players: [3, 5], events: false, same: true, hand: { position: [1, 1, 1.5], rotation: [0, 0, 0, 1] }, noHand: null, head: [1, 1.5, 1] }, { others: [5], players: [5] }]), { enter: notes.enter, leave: notes.leave, people: notes.people });
    check('app host: its exported enter and leave are never called', notes.export === undefined, notes.export);
    // A state whose getter puts another state in its place while it is read: the first patch is whatever was read, the next is the state that stands.
    await step(page, id, 13);
    await page.waitForTimeout(190);
    await step(page, id, 4);
    await page.waitForTimeout(190);
    const swapped = await readOf(page, id);
    const lastShare = swapped.shares[swapped.shares.length - 1];
    check('app host: a state that swaps itself while it is read settles to the state that stands, and nothing fails', swapped.shares.length === 10 && lastShare.set === '{"swapped":true}' && same(lastShare.del, ['twist']) && swapped.fails.length === 0, swapped.shares.slice(8));
    check('app host: nothing failed', end.fails.length === 0 && end.errors.length === 0, { fails: end.fails, errors: end.errors });
    await page.evaluate((id) => window.mvTest.stop(id), id);
  }

  // ---- the host's pace -------------------------------------------------------------------
  {
    const r = await startApp(page, APP_PACE, 'host');
    const id = r.session;
    const most = (times) => Math.max(0, ...times.map((t, i) => times.filter((u) => u >= t && u < t + 1000).length));
    const t0 = (await readOf(page, id)).now;
    const ticked = await page.evaluate((id) => window.mvTest.ticksFor(id, 2000, 5000, 1), id);
    await page.waitForTimeout(400);
    const small = (await readOf(page, id)).shares.filter((s) => s.at >= t0);
    const n = (await dump(page, id)).n[0];
    check('app host pace: a state that changes at every frame goes up 8 times a second at the most', ticked > 60 && small.length >= 12 && small.length <= 18 && most(small.map((s) => s.at)) <= 9, { frames: ticked, shares: small.length, mostInASecond: most(small.map((s) => s.at)) });
    check('app host pace: and the last one sent is the state as it stands', small.length > 0 && small[small.length - 1].set === `{"n":${n}}`, { last: small[small.length - 1], n });
    await page.waitForTimeout(700);
    const t1 = (await readOf(page, id)).now;
    await page.evaluate((id) => window.mvTest.ticksFor(id, 3000, 9000, 2), id);
    await page.waitForTimeout(700);
    const large = (await readOf(page, id)).shares.filter((s) => s.at >= t1);
    const bytes = large.reduce((sum, s) => sum + s.set.length, 0);
    const span = large.length > 1 ? (large[large.length - 1].at - large[0].at) / 1000 : 0;
    // Every one but the last was paid for by the wait after it.
    check('app host pace: 3 KiB at every frame goes up at 6 KiB a second at the most', large.length >= 4 && large.length <= 8 && bytes - large[large.length - 1].set.length <= 6144 * span + 600, { shares: large.length, bytes, seconds: Math.round(span * 100) / 100, each: large[0] && large[0].set.length });
    await page.evaluate((id) => window.mvTest.stop(id), id);
  }

  // ---- a visitor's copy whose host is not honest -------------------------------------------
  {
    const r = await startApp(page, APP_FULL, 'visitor');
    const id = r.session;
    const patch = (set, del) => downTo(page, id, { t: 'patch', state: JSON.stringify({ set, del }) });
    // What `app.state` was at every `state` event since this was last asked: the length of each key's JSON.
    const raised = async () => { await page.waitForTimeout(50); return (await dump(page, id)).state || []; };
    await downTo(page, id, { t: 'welcome', me: 1, epoch: 1, state: '{"a":1}' });
    await raised();
    // Patch after patch of another key, each small enough for the gate, and together far more than a state may be.
    for (let n = 0; n < 40; n++) await patch({ [`fill${n}`]: 'x'.repeat(4998) }, []);
    const full = await raised();
    check('app visitor full: patches that together take the state over 12 KiB are taken until it is full, and each one after that is dropped and raises nothing', same(full, [{ a: 1, fill0: 5000 }, { a: 1, fill0: 5000, fill1: 5000 }]), full);
    const said = (await readOf(page, id)).logs.filter((l) => /state would be over/.test(l.text)).map((l) => l.text);
    check('app visitor full: and the log says so once', said.length === 1 && /^limit: a change of the state was dropped: with it app\.state would be over the 12288 bytes/.test(said[0]), said);
    // To the byte, counted after what the patch removes. Of one that is too much not even the removals are done.
    const room = 12288 - JSON.stringify({ a: 1, big: '' }).length;
    await patch({ big: 'y'.repeat(room + 1) }, ['fill0', 'fill1']);
    const over = await raised();
    await patch({ a: 2 }, []);
    const kept = await raised();
    check('app visitor full: a patch that makes the state 12289 bytes is dropped whole, its deletions too, and the next one is laid over the state that was kept', over.length === 0 && same(kept, [{ a: 1, fill0: 5000, fill1: 5000 }]), { over, kept });
    await patch({ big: 'y'.repeat(room) }, ['fill0', 'fill1']);
    const exact = await raised();
    check('app visitor full: a patch that makes it 12288 bytes is taken', same(exact, [{ a: 1, big: room + 2 }]), exact);
    await patch({ b: 1 }, []);
    await patch({ b: 1 }, ['big']);
    const mended = await raised();
    const end = await readOf(page, id);
    check('app visitor full: then not one key more, until a patch makes room for it', same(mended, [{ a: 1, b: 1 }]) && end.fails.length === 0, { mended, fails: end.fails });
    await page.evaluate((id) => window.mvTest.stop(id), id);
  }

  // ---- a visitor's copy ------------------------------------------------------------------
  {
    const r = await startApp(page, APP_VISITOR, 'visitor');
    const id = r.session;
    check('app visitor: built, and nothing went up before the welcome', r.outcome === 'built' && r.fails.length === 0 && r.sends.length === 0 && r.shares.length === 0, { outcome: r.outcome, fails: r.fails, sends: r.sends.length, shares: r.shares.length });
    await downTo(page, id, { t: 'event', name: 'before', from: 0, json: '1' });
    await downTo(page, id, { t: 'patch', state: '{"set":{"early":1}}' });
    const start = await dump(page, id);
    check('app visitor: before the welcome it is no host, goes by 0, and its state is {} and frozen: writing it, assigning it and sendTo throw', start.start && same({ ...start.start[0], write: 0, assign: 0, sendTo: 0, isHostWrite: 0, meWrite: 0 }, { isHost: false, me: 0, frozen: true, keys: 0, write: 0, assign: 0, sendTo: 0, isHostWrite: 0, meWrite: 0 }) && errors([start.start[0].write, start.start[0].assign, start.start[0].isHostWrite, start.start[0].meWrite], /^TypeError/) && /^Error: app\.sendTo is the host's/.test(start.start[0].sendTo), start.start);
    check('app visitor: of 40 sends before the welcome 32 are held and 8 give false', start.held && same(start.held[0], [...Array(32).fill(true), ...Array(8).fill(false)]) && r.logs.some((l) => /^limit: app\.send gave false: 32 messages or 16384 bytes wait already for the host to welcome this copy/.test(l.text)), start.held);
    check('app visitor: a name that is an object, a lifecycle name, a name against the rule, data JSON cannot write and data of 4098 bytes throw', start.refused && start.refused[0].length === 13 && errors(start.refused[0].slice(0, 10), /^TypeError/) && /^RangeError: app\.send: the data is 4098 bytes/.test(start.refused[0][10]) && errors(start.refused[0].slice(11), /^TypeError/), start.refused);
    check('app visitor: an event and a patch that come before the welcome are not taken', start.before === undefined && start.state === undefined, { before: start.before, state: start.state });

    const t0 = (await readOf(page, id)).now;
    await downTo(page, id, { t: 'welcome', me: 9, epoch: 1, state: '{"a":{"b":[1,2]},"n":1,"__proto__":{"polluted":true}}' });
    await page.waitForTimeout(300);
    const soon = (await readOf(page, id)).sends;
    await page.waitForTimeout(1300);
    const later = (await readOf(page, id)).sends;
    check('app visitor: the welcome sent what was held, in order: 20 at once and the other 12 when the second was over', soon.length === 20 && later.length === 32 && same(later.map((s) => [s.name, s.json, s.to]), Array.from({ length: 32 }, (_, i) => ['early', `{"i":${i}}`, 0])) && later[20].at - later[0].at >= 1000, { soon: soon.length, later: later.length, gapMs: later[20] && Math.round(later[20].at - later[0].at), welcomeToFirstMs: later[0] && Math.round(later[0].at - t0) });
    const welcomed = await dump(page, id);
    const s1 = welcomed.state && welcomed.state[0];
    check('app visitor: the welcome raised state with the keys, world.me is the number, and app.state is the host\'s, frozen all the way down', welcomed.state && welcomed.state.length === 1 && same(s1.keys, ['a', 'n', '__proto__']) && s1.me === 9 && s1.isNew && s1.deep && same(s1.own, ['a', 'n', '__proto__']) && errors([s1.write, s1.deepWrite], /^TypeError/) && same(s1.state.a, { b: [1, 2] }) && s1.state.n === 1, s1);
    check('app visitor: a key called __proto__ is a key of the state and changes no object', s1 && same(s1.polluted, [true, true, true]), s1 && s1.polluted);

    await step(page, id, 41);
    await downTo(page, id, { t: 'patch', state: '{"set":{"n":2,"z":null},"del":["a","nothere"]}' });
    await downTo(page, id, { t: 'patch', state: '{"set":{"n":2}}' });
    await downTo(page, id, { t: 'patch', state: 'this is no JSON' });
    await downTo(page, id, { t: 'patch', state: '[1]' });
    await downTo(page, id, { t: 'patch', state: '{"set":{"constructor":{"prototype":{"x":1}}},"del":["__proto__", 5, null]}' });
    await downTo(page, id, { t: 'event', name: 'state', from: 0, json: '["forged"]' });
    await downTo(page, id, { t: 'event', name: 'enter', from: 0, json: '77' });
    await downTo(page, id, { t: 'event', name: 'leave', from: 0, json: '77' });
    await page.waitForTimeout(150);
    const patched = await dump(page, id);
    const [p1, p2] = patched.state || [];
    check('app visitor: a patch sets and removes keys and raises state with those that changed; app.state is a new frozen object and the one before is as it was', patched.state && patched.state.length === 2 && same(p1.keys, ['n', 'z', 'a']) && same(p1.own, ['n', '__proto__', 'z']) && p1.state.n === 2 && p1.state.z === null && p1.isNew && p1.oldN === 1 && p1.deep, p1);
    check('app visitor: a patch that changes nothing, one that is no JSON and one that is no object raise nothing; a patch cannot reach a prototype', patched.state && same(p2.keys, ['constructor', '__proto__']) && same(p2.polluted, [true, true, true]) && same(p2.own, ['n', 'z', 'constructor']), { p2, logs: (await readOf(page, id)).logs.filter((l) => /could not be read/.test(l.text)).map((l) => l.text.slice(0, 90)) });
    check('app visitor: an event called state, enter or leave raises nothing', patched.enter === undefined && patched.leave === undefined, { enter: patched.enter, leave: patched.leave });
    check('app visitor: the frozen state cannot be written by defineProperty, setPrototypeOf, an index, delete or assign, and app cannot be given another state', patched.bypass && patched.bypass[0].length === 8 && errors(patched.bypass[0], /^TypeError/) && same(patched.unchanged, [true]), { bypass: patched.bypass, unchanged: patched.unchanged });

    const failsBefore = (await readOf(page, id)).fails.length;
    await downTo(page, id, { t: 'event', name: 'ping', from: 55, json: '{"x":1}' });
    await downTo(page, id, { t: 'event', name: 'ping', from: 55, json: '{"x":2}' });
    await downTo(page, id, { t: 'event', name: 'multi', from: 0, json: '' });
    await downTo(page, id, { t: 'event', name: 'multi', from: 0, json: '' });
    await downTo(page, id, { t: 'event', name: 'bare', from: 0, json: '' });
    await downTo(page, id, { t: 'event', name: 'bare', from: 0, json: '{"cut off' });
    await page.waitForTimeout(150);
    const events = await dump(page, id);
    const afterEvents = await readOf(page, id);
    check('app visitor: an event comes with its data and 0 for the host, whatever number it carried', same(events.ping, [['first', { x: 1 }, 0], ['second', { x: 2 }, 0]]), events.ping);
    check('app visitor: a handler may send, remove itself and add another: the send went up, the other was called from the next event on', same(events.pong, [true]) && same(afterEvents.sends.slice(32).map((s) => [s.name, s.json, s.to]), [['pong', '{"got":{"x":1}}', 0]]), { pong: events.pong, sends: afterEvents.sends.slice(32) });
    check('app visitor: a handler that throws is reported and the next is called; one removed by the handler before it is not', same(events.multi, ['a', 'c', 'a', 'c']) && afterEvents.fails.slice(failsBefore).some((f) => /boom in a handler/.test(f.message)) && afterEvents.fails.slice(failsBefore).some((f) => /boom in a promise of a handler/.test(f.message)), { multi: events.multi, fails: afterEvents.fails.slice(failsBefore).map((f) => f.message) });
    check('app visitor: an event with no data has none; one whose data is no JSON is dropped and the log says so', same(events.bare, [[true, 0]]) && afterEvents.logs.some((l) => /^an event 'bare' came with data that is no JSON and was dropped/.test(l.text)), events.bare);

    // Who is inside.
    await downTo(page, id, { t: 'enter' });
    await step(page, id, 20, { hands: [{ position: [0.1, 1, 0.2] }, null], others: [{ id: 3, position: [1, 0, 1], left: { position: [1, 1, 1.5], rotation: [0, 1, 0, 0] } }, { id: 5 }] });
    await step(page, id, 21, { others: [{ id: 5 }, { id: 8 }, { id: 8 }, { id: 0 }, { id: 1.5 }, { id: 2 ** 24 }, { id: -1 }] });
    await step(page, id, 22, { others: [{ id: 5 }], count: 1000 });
    await downTo(page, id, { t: 'leave' });
    await step(page, id, 23, {});
    const people = await dump(page, id);
    check('app visitor: players() is the local visitor, by world.me, and then frame.others, the very objects; hands come with the tick', people.people && same(people.people[0], { me: 9, players: [9, 3, 5], others: [3, 5], same: true, self: true, hands: [{ position: [0.1, 1, 0.2].map(Math.fround), rotation: [0, 0, 0, 1] }, null], otherHands: [{ position: [1, 1, 1.5], rotation: [0, 1, 0, 0] }, null], otherFeet: [1, 0, 1], events: false }), people.people && people.people[0]);
    check('app visitor: enter and leave are the difference of two ticks; a record with a number twice, 0, a fraction, 2^24 or below 0 is nobody; a count beyond the floats reads no further', same(people.enter, [3, 5, 8]) && same(people.leave, [3, 8, 5]) && same(people.people.slice(1), [{ players: [9, 5, 8], others: [5, 8], keptIsTheSame: true }, { players: [9, 5], others: [5] }, { players: [9], others: 0, sameList: true }]), { enter: people.enter, leave: people.leave, people: people.people && people.people.slice(1) });
    check('app visitor: the visitor\'s own coming and going are the exported enter and leave', same(people.export, ['enter', 'leave']), people.export);

    // The host goes away and another run of it comes.
    await downTo(page, id, { t: 'offline' });
    await step(page, id, 30);
    await page.waitForTimeout(150);
    const sendsOffline = (await readOf(page, id)).sends.length;
    await downTo(page, id, { t: 'welcome', me: 4, epoch: 2, state: '{}' });
    await page.waitForTimeout(250);
    const again = await dump(page, id);
    const endV = await readOf(page, id);
    check('app visitor: offline makes world.me 0 and holds what is sent; the next welcome sends it, raises state with every key that is gone, and gives the new number', same(again.me, [0]) && same(again.late, [true]) && sendsOffline === 33 && endV.sends.length === 34 && endV.sends[33].name === 'late' && again.state && same(again.state[0].keys.slice().sort(), ['constructor', 'n', 'z']) && again.state[0].me === 4 && same(again.state[0].own, []), { me: again.me, late: again.late, sendsOffline, sends: endV.sends.length, state: again.state });
    // Data whose toJSON sends: the send inside goes first, whole, and the one around it after. Half of a surrogate pair in data is written as JSON writes it, an escape.
    await page.waitForTimeout(1200);
    await step(page, id, 40);
    const reentered = await dump(page, id);
    const lastSends = (await readOf(page, id)).sends.slice(34).map((s) => [s.name, s.json, s.to]);
    check('app visitor: a send from inside the toJSON of another send\'s data goes first and whole; half of a surrogate pair goes as an escape', same(reentered.reenter, [[true, true]]) && same(reentered.half, [true]) && same(lastSends, [['inner', '1', 0], ['outer', '{"v":1}', 0], ['half', '"a\\ud83db"', 0]]), { reenter: reentered.reenter, sends: lastSends });
    check('app visitor: no error of the page', endV.errors.length === 0, endV.errors);
    await page.evaluate((id) => window.mvTest.stop(id), id);
  }

  // ---- what waits, in bytes, and the rates after the welcome ----------------------------------
  {
    const r = await startApp(page, APP_HELD, 'visitor');
    const id = r.session;
    const held = await dump(page, id);
    check('app held: four messages of 4096 bytes are held, which is 16 KiB; one more byte gives false; 4097 bytes throw', held.bytes && same(held.bytes[0].slice(0, 5), [true, true, true, true, false]) && /^RangeError/.test(held.bytes[0][5]), held.bytes);
    await downTo(page, id, { t: 'welcome', me: 2, epoch: 1, state: '{}' });
    await page.waitForTimeout(200);
    const first = (await readOf(page, id)).sends.length;
    await downTo(page, id, { t: 'welcome', me: 2, epoch: 2, state: 'this is no JSON' });
    await downTo(page, id, { t: 'welcome', me: 2, epoch: 2, state: '[1,2]' });
    await page.waitForTimeout(1500);
    const afterSecond = await readOf(page, id);
    const second = afterSecond.sends.length;
    check('app held: 8 KiB of them go at once; a welcome of another run of the host drops the rest', first === 2 && second === 2, { first, second });
    check('app held: a welcome whose state is no JSON, or no object, is a welcome with an empty state, and the log says so', afterSecond.logs.filter((l) => /^the state the host sent could not be read and is taken as empty/.test(l.text)).length === 2 && afterSecond.fails.length === 0, afterSecond.logs.map((l) => l.text.slice(0, 80)));
    await step(page, id, 1);
    await page.waitForTimeout(1300);
    await step(page, id, 2);
    await page.waitForTimeout(1300);
    await downTo(page, id, { t: 'offline' });
    await step(page, id, 3);
    const rates = await dump(page, id);
    const sent = (await readOf(page, id)).sends;
    check('app held: of 25 sends at once 20 go and 5 give false', rates.fast && same(rates.fast[0], [...Array(20).fill(true), ...Array(5).fill(false)]) && sent.filter((s) => s.name === 'fast').length === 20, rates.fast);
    check('app held: of three sends of 4000 bytes at once two go: 8 KiB a second', same(rates.heavy, [[true, true, false]]) && sent.filter((s) => s.name === 'heavy').length === 2, rates.heavy);
    await page.waitForTimeout(400);
    const never = (await readOf(page, id)).sends.filter((s) => s.name === 'late').length;
    check('app held: what is sent after offline waits, and is not sent while no welcome comes', same(rates.me, [0]) && same(rates.late, [true]) && never === 0, { me: rates.me, late: rates.late, never });
    await page.evaluate((id) => window.mvTest.stop(id), id);
  }

  // ---- a host that answers before init has returned ---------------------------------------------
  {
    const early = [
      { t: 'welcome', me: 1, epoch: 1, state: '{"n":0,"old":true}' }, { t: 'patch', state: '{"set":{"n":-1}}' }, { t: 'event', name: 'hello', from: 0, json: '"too early"' },
      { t: 'welcome', me: 8, epoch: 2, state: '{"n":1}' }, { t: 'patch', state: '{"set":{"n":2}}' }, { t: 'event', name: 'hello', from: 0, json: '"hi"' }, { t: 'act', id: 1 }, { t: 'enter' },
    ];
    const r = await startApp(page, APP_EARLY, 'visitor', { early });
    const id = r.session;
    await page.waitForTimeout(150);
    const notes = await dump(page, id);
    const sent = (await readOf(page, id)).sends.map((s) => [s.name, s.json]);
    check('app early: nothing that comes down is taken while init runs', r.outcome === 'built' && same(notes.whileInit, [{ me: 0, keys: 0 }]) && same(notes.held, [true]), { outcome: r.outcome, whileInit: notes.whileInit });
    check('app early: a welcome, a patch and an event that came meanwhile are taken when init has returned, from the last welcome on; enter and a trigger are not', same(notes.state, [{ keys: ['n'], me: 8, n: 1 }, { keys: ['n'], me: 8, n: 2 }]) && same(notes.hello, [['hi', 0]]) && notes.export === undefined && same(sent, [['first', '1']]), { state: notes.state, hello: notes.hello, export: notes.export, sent });
    await page.evaluate((id) => window.mvTest.stop(id), id);
  }

  // ---- actions ---------------------------------------------------------------------------
  {
    const r = await startApp(page, APP_ACTIONS, 'visitor');
    const id = r.session;
    const near = (a, b) => a.length === b.length && a.every((v, i) => Math.abs(v - b[i]) < 1e-5);
    const acts = () => readOf(page, id).then((read) => read.acts);
    const label = `Sit down \u{1f600}${'x'.repeat(30)}`;
    check('app actions: four actions went up with the scene: the place of an Object3D in the world, a place brought into the box, a distance into 0.5 to 8, a label of one line and 40 characters',
      r.outcome === 'built' && r.acts.length === 4 && same(r.acts.map((a) => [a.id, a.label, a.distance]), [[1, 'Pull', 2], [2, label, 8], [3, 'Once', 2], [4, 'a value that cannot be read', 2]]) && near(r.acts[0].at, [1, 1, 2]) && near(r.acts[1].at, [12, 0, 0]) && near(r.acts[3].at, [0, 0, 0]), r.acts);
    check('app actions: the log says a label was changed', r.logs.some((l) => /^an action's label was cut to 40 characters, or characters that steer text were taken out of it/.test(l.text)), r.logs.map((l) => l.text.slice(0, 60)));
    check('app actions: actions are no things of the scene', !r.kinds.act && r.errors.length === 0, { kinds: r.kinds, errors: r.errors });
    await step(page, id, 1);
    const nudged = await acts();
    await step(page, id, 2);
    const moved = await acts();
    await step(page, id, 3);
    const lifted = await acts();
    check('app actions: an Object3D moved by half a centimetre sends nothing; by 2.5 cm in all it sends its action again; so does its parent moving', nudged.length === 4 && moved.length === 5 && moved[4].id === 1 && near(moved[4].at, [1.025, 1, 2]) && lifted.length === 6 && near(lifted[5].at, [1.025, 1.5, 2]), { nudged: nudged.length, moved: moved.slice(4), lifted: lifted.slice(5) });
    await step(page, id, 4);
    await step(page, id, 5);
    const changed = await acts();
    check('app actions: set sends the action again with what changed; remove drops it, once, and its handle does nothing after', changed.length === 8 && same([changed[6].id, changed[6].label, changed[6].distance], [1, 'Push', 0.5]) && same(changed[7], { drop: [2] }), changed.slice(6));
    await downTo(page, id, { t: 'act', id: 3 });
    await downTo(page, id, { t: 'act', id: 3 });
    await downTo(page, id, { t: 'act', id: 99 });
    await downTo(page, id, { t: 'act', id: 2 });
    await downTo(page, id, { t: 'act', id: 1 });
    await downTo(page, id, { t: 'act', id: 4 });
    await downTo(page, id, { t: 'act', id: '1' });
    await page.waitForTimeout(150);
    const triggered = await dump(page, id);
    const afterTrigger = await readOf(page, id);
    check('app actions: a trigger calls onTrigger; one that removes its own action is dropped and not called again; an id that is not there, was removed or is no number calls nothing', same(triggered.once, [1]) && same(triggered.pulled, [1]) && same(triggered.odd, [1]) && same(afterTrigger.acts.slice(8), [{ drop: [3] }]), { triggered, acts: afterTrigger.acts.slice(8) });
    check('app actions: what onTrigger throws is reported', afterTrigger.fails.some((f) => /boom in onTrigger/.test(f.message)), afterTrigger.fails.map((f) => f.message));
    check('app actions: action refuses nothing to offer, no onTrigger, no place and a place that is a number', triggered.refused && triggered.refused[0].length === 4 && errors(triggered.refused[0], /^TypeError/), triggered.refused);
    await step(page, id, 6);
    const many = await readOf(page, id);
    const shown = many.acts.slice(9);
    await step(page, id, 7);
    const freed = (await acts()).slice(9 + shown.length);
    check('app actions: of 34 more, 30 are shown beside the two that are there, which is 32; the log says the rest wait', shown.length === 30 && same(shown.map((a) => a.id), Array.from({ length: 30 }, (_, i) => 5 + i)) && shown[29].label === 'extra 29' && many.logs.some((l) => /^limit: more than 32 actions at a time/.test(l.text)), { shown: shown.length, ids: shown.map((a) => a.id).slice(0, 3) });
    check('app actions: removing one shows the first that waited, under a number that was never used', freed.length === 2 && same(freed[0], { drop: [5] }) && freed[1].id === 35 && freed[1].label === 'extra 30', freed);
    await page.evaluate((id) => window.mvTest.stop(id), id);
  }
}

// ------------------------------------------------------------------------------------------
// The outside phase (the wire's rule 9), as the worker runs it
// ------------------------------------------------------------------------------------------

/** The first numbers `block.random` gives for a name. Written here a second time on purpose: the row is part of the contract. */
function randomOf(name, count) {
  let s = (name[0] | 0) | ((name[1] | 0) << 8) | ((name[2] | 0) << 16) | ((name[3] | 0) << 24);
  return Array.from({ length: count }, () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), s | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  });
}

const OUT_ORDER = {
  'main.js': `import { scene } from 'mv';
import { part } from './part.js';
console.log('order main ' + part);
export function outside(mesh, block) {
  console.log('order outside ' + JSON.stringify([arguments.length, this === undefined, Object.keys(block).sort(), block.size, Object.isFrozen(block), Object.isFrozen(block.size), typeof block.backend, typeof block.immersive, typeof block.seed, typeof block.limits, typeof block.name]));
  console.log('order reach ' + JSON.stringify([typeof fetch, typeof postMessage, typeof __mv_writer, typeof __mv_modules, typeof __mv_outside, typeof __mv_hold, typeof mesh.box, scene.children.length]));
  mesh.box(0, 0.5, 0, 1, 1, 1, 0x808080);
}
export function init(block) { console.log('order init ' + Object.keys(block).sort().join()); }
`,
  'part.js': `console.log('order part');\nexport const part = 'loaded';\n`,
};
const OUT_ONLY = { 'main.js': `export function outside(mesh, block) {\n  mesh.box(0, 0.5, 0, 1, 1, 1);\n}\n` };
const INIT_ONLY = { 'main.js': `export function init() { console.log('order init'); }\n` };
const NEITHER = { 'main.js': `export const outside = 5;\nexport const init = 'no function';\nexport function frame() {}\n` };
/** An outside whose body is these lines, and an init that says that it ran. */
const drawing = (body) => ({ 'main.js': `export function outside(mesh, block) {\n  ${body}\n}\nexport function init() { console.log('order init'); }\n` });
/** [what, the kind, the program, the line in main.js the failure is to name (0: none), what its message must hold] */
const OUT_FAILS = [
  ['an outside that throws', 'threw', { 'main.js': `import { helper } from './helper.js';\nexport function outside(mesh) {\n  helper(mesh);\n}\nexport function init() { console.log('order init'); }\n`, 'helper.js': `export function helper(mesh) {\n  throw new Error('boom in outside');\n}\n` }, 2, /^boom in outside$/, 'helper.js'],
  ['an outside that throws a TypeError', 'threw', drawing('null.field = 1;'), 2, /^TypeError: /],
  ['an outside that throws text', 'threw', drawing(`throw 'only text';`), 0, /^outside threw "only text", which is not an Error$/],
  ['an outside that throws what cannot be read', 'threw', drawing(`throw new Proxy({}, { get() { throw 1; }, getPrototypeOf() { throw 2; } });`), 0, /./],
  ['an async outside', 'async', { 'main.js': `export async function outside(mesh, block) {\n  mesh.box(0, 0.5, 0, 1, 1, 1);\n}\nexport function init() { console.log('order init'); }\n` }, 0, /returned a promise/],
  ['an async outside that rejects', 'async', { 'main.js': `export async function outside(mesh, block) {\n  throw new Error('rejected later');\n}\nexport function init() { console.log('order init'); }\n` }, 0, /returned a promise/],
  ['an outside that returns a thenable', 'async', drawing('return { then() {} };'), 0, /returned a promise/],
  ['more shapes than allowed', 'shapes', drawing('for (let n = 0; n < 4097; n++) mesh.box(0,1,0,1,1,1);'), 2, /4096/],
  ['more triangles than allowed', 'triangles', drawing('for (let n = 0; n < 228; n++) mesh.ellipsoid([0,1,0],[1,1,1]);'), 2, /65536/],
  ['a place that is no number', 'not-finite', drawing('mesh.box(0, NaN, 0, 1, 1, 1);'), 2, /^box\(\): /],
  ['a malformed profile', 'argument', drawing('mesh.extrusion([],0,1);'), 2, /3 to 16/],
  ['an unknown finish', 'argument', drawing('mesh.box(0,1,0,1,1,1,1,"fake");'), 2, /unknown finish/],
  ['bad endpoint', 'argument', drawing('mesh.beam([],[],1,1);'), 2, /point/],
  ['bad colour', 'argument', drawing('mesh.box(0,1,0,1,1,1,-1);'), 2, /colour/],
  ['a writer whose last step was replaced', 'output', drawing(`mesh.finish = () => ({ vertices: 'three', triangles: 1, buffer: new ArrayBuffer(8) });`), 0, /is not a mesh/],
  ['a mesh whose buffer cannot be handed over', 'output', drawing(`const gone = new ArrayBuffer(26); structuredClone(gone, { transfer: [gone] });\n  mesh.finish = () => ({ vertices: 1, triangles: 1, buffer: gone });`), 0, /could not be handed over/],
];
const OUT_SEED = { 'main.js': `export function outside(mesh, block) {
  const { random } = block;
  console.log('order random ' + JSON.stringify([random(), random(), random()]));
  for (let n = 0; n < 20; n += 1) mesh.box(block.random() * 4 - 2, 0.5 + block.random(), block.random() * 4 - 2, 0.2 + block.random(), 1, 0.2 + block.random(), Math.floor(block.random() * 0x1000000));
}
` };

async function outsideCase(page) {
  const start = (files, more) => page.evaluate((spec) => window.mvTest.start(spec), { files, main: 'main.js', plain: true, waitMs: 12000, outside: true, ...(more || {}) });
  const stop = (r) => page.evaluate((id) => window.mvTest.stop(id), r.session);
  const whole = (mesh) => !!mesh && mesh.vertices > 0 && mesh.triangles > 0 && mesh.bytes === 18 * mesh.vertices / 24 && mesh.vertices === 2 * mesh.triangles;

  // ---- the order of a start, and what an outside is handed ----
  {
    const r = await start(OUT_ORDER);
    const order = r.order.map((line) => line.split(' ')[0] === 'outside' && line !== 'outside' ? 'outside()' : line.split(' ')[0] === 'fail' ? line : line.split(' ')[0]);
    check('outside: every file is loaded, then outside is called, then its answer goes up, then init runs', r.outcome === 'built' && same(order, ['part', 'main', 'outside()', 'reach', 'outside', 'init', 'built']) && r.fails.length === 0, { outcome: r.outcome, order: r.order, fails: r.fails });
    const told = r.order.find((line) => line.startsWith('outside ['));
    check('outside: it is handed a writer and a frozen block of size and random, and not the backend, immersive, the seed of the visit, the limits or the name', told === 'outside [2,true,["random","size"],[24,22,19],true,true,"undefined","undefined","undefined","undefined","undefined"]', told);
    const reach = r.order.find((line) => line.startsWith('reach '));
    check('outside: the names taken away are gone there too, and the parts left no name behind', reach === 'reach ["undefined","undefined","undefined","undefined","undefined","undefined","function",0]', reach);
    check('outside: the answer is the mesh as the writer finished it, and says that an inside follows', r.outsides === 1 && r.outside.inside === true && whole(r.outside.mesh) && r.outside.failed === null && r.outside.keys === 'failed,inside,mesh,t', r.outside && { ...r.outside, mesh: r.outside.mesh && { ...r.outside.mesh, base64: undefined } });
    check('outside: init is handed what it always was', r.order.includes('init backend,immersive,limits,seed,size'), r.order);
    check('outside: the worker said how long the drawing took', r.logs.some((l) => /^runtime: the outside was drawn in \d+ ms, \d+ vertices and \d+ triangles$/.test(l.text)), r.logs.map((l) => l.text).filter((text) => text.startsWith('runtime')));
    await stop(r);
    // Not asked for: outside is never called, and nothing is answered.
    const quiet = await start(OUT_ORDER, { outside: false });
    check('outside: a start that does not ask for it never calls outside and answers nothing', quiet.outcome === 'built' && quiet.outsides === 0 && same(quiet.order.map((line) => line.split(' ')[0]), ['part', 'main', 'init', 'built']), { outcome: quiet.outcome, outsides: quiet.outsides, order: quiet.order });
    await stop(quiet);
    // The inside not wanted: the files are loaded, outside is called, and init never is.
    const alone = await start(OUT_ORDER, { init: false });
    await page.waitForTimeout(300);
    const later = await readOf(page, alone.session);
    check('outside: a start that does not want the inside calls outside and never init, and says that there is one', alone.outcome === 'outside' && alone.outside.inside === true && whole(alone.outside.mesh) && !later.order.some((line) => line.startsWith('init')) && later.builtMs === null && later.fails.length === 0, { outcome: alone.outcome, order: later.order, fails: later.fails });
    check('outside: the same program and name draw the same bytes with and without the inside', alone.outside.mesh.base64 === r.outside.mesh.base64, { bytes: [alone.outside.mesh.bytes, r.outside.mesh.bytes] });
    await stop(alone);
  }

  // ---- which halves a program has ----
  {
    const only = await start(OUT_ONLY);
    await page.waitForTimeout(200);
    const onlyLater = await readOf(page, only.session);
    check('outside: a program with an outside and no init answers with its mesh and that no inside follows, and nothing fails', only.outcome === 'outside' && only.outside.inside === false && whole(only.outside.mesh) && onlyLater.fails.length === 0 && onlyLater.builtMs === null, { outcome: only.outcome, fails: onlyLater.fails, outside: only.outside && only.outside.inside });
    await stop(only);
    const unasked = await start(OUT_ONLY, { outside: false });
    check('outside: the same program, not asked for its outside, fails as no-init', unasked.outcome === 'failed' && unasked.outsides === 0 && unasked.fails.length === 1 && unasked.fails[0].kind === 'no-init' && unasked.fails[0].file === 'main.js', { outcome: unasked.outcome, fails: unasked.fails });
    await stop(unasked);
    const inside = await start(INIT_ONLY);
    check('outside: a program with an init and no outside answers that there is no mesh and an inside follows, and init runs', inside.outcome === 'built' && inside.outside.mesh === null && inside.outside.failed === null && inside.outside.inside === true && same(inside.order, ['outside', 'init', 'built']) && inside.fails.length === 0, { outcome: inside.outcome, order: inside.order, fails: inside.fails });
    await stop(inside);
    for (const asked of [true, false]) {
      const neither = await start(NEITHER, { outside: asked });
      // Asked for its outside, the failure comes in the answer and in no message of its own.
      const f = (asked ? neither.outside && neither.outside.failed : neither.fails[0]) || {};
      check(`outside: a program with neither fails as no-program (${asked ? 'asked for its outside: the answer says so, with no mesh and no inside' : 'not asked'})`, neither.outcome === 'failed' && f.kind === 'no-program' && f.file === 'main.js' && (asked ? neither.fails.length === 0 && neither.outsides === 1 && neither.outside.mesh === null && neither.outside.inside === false && same(neither.order, ['outside']) : neither.fails.length === 1 && neither.outsides === 0), { outcome: neither.outcome, fails: neither.fails, order: neither.order, outside: neither.outside });
      await stop(neither);
    }
  }

  // ---- a program that does not load, asked for its outside: the answer says why, and that there is no mesh and no inside ----
  for (const [name, spec] of Object.entries(FAILURES)) {
    const kind = spec.kind || name;
    if (!['file-missing', 'import-unknown', 'import-cycle', 'syntax'].includes(kind) && name !== 'threw (module top level)') continue;
    const r = await page.evaluate((s) => window.mvTest.start({ files: s.files, main: s.main, plain: true, waitMs: 8000, outside: true }), spec);
    const f = (r.outside && r.outside.failed) || {};
    check(`outside: ${name}, asked for its outside: the answer says the failure, and that there is no mesh and no inside`, r.outcome === 'failed' && r.fails.length === 0 && f.kind === kind && (!spec.file || f.file === spec.file) && (!spec.line || f.line === spec.line) && same(r.order, ['outside']) && r.outside.mesh === null && r.outside.inside === false, { kind: f.kind, file: f.file, line: f.line, order: r.order, outside: r.outside, fails: r.fails });
    await stop(r);
  }

  // ---- every way an outside fails: the kind, where, the answer of no mesh, and the inside all the same ----
  // The failure comes in the answer and in no message of its own: the page is to know which failure was the outside's.
  for (const [what, kind, files, line, message, file] of OUT_FAILS) {
    const r = await start(files);
    const f = (r.outside && r.outside.failed) || {};
    const placed = line === 0 || (f.file === (file || 'main.js') && f.line === line);
    check(`outside: ${what} is answered as ${kind}${line ? `, at ${file || 'main.js'}:${line}` : ''}; no mesh goes up, no other failure is said and init runs`, r.outcome === 'built' && r.fails.length === 0 && f.kind === kind && message.test(f.message) && placed && r.outsides === 1 && r.outside.mesh === null && r.outside.inside === true && same(r.order, ['outside', 'init', 'built']), { outcome: r.outcome, fails: r.fails, order: r.order, outside: r.outside });
    await page.waitForTimeout(what.includes('rejects') ? 300 : 0);
    const later = await readOf(page, r.session);
    if (what.includes('rejects')) check('outside: what an async outside rejects with later is not reported at all', later.fails.length === 0, later.fails);
    await stop(r);
  }

  // ---- what a program cannot make the answer say, and what it cannot keep it from being said ----
  {
    // An error of the writer's own class, reached through a second writer, with a code that is none of the writer's.
    const forged = await start(drawing(`let MeshError;\n  try { new mesh.constructor().box(NaN, 0, 0, 1, 1, 1); } catch (error) { MeshError = error.constructor; }\n  throw new MeshError('skipped', 'its program is skipped for now');`));
    check('outside: an error of the writer\'s class with a code that is not the writer\'s is answered as threw', forged.outcome === 'built' && forged.outside.failed && forged.outside.failed.kind === 'threw' && /skipped for now/.test(forged.outside.failed.message) && forged.fails.length === 0, { outcome: forged.outcome, outside: forged.outside, fails: forged.fails });
    await stop(forged);
    // A thing thrown while the files load that names a kind of its own choosing.
    const named = await start({
      'main.js': `import './first.js';\nimport './second.js';\nexport function init() { console.log('order init'); }\n`,
      'first.js': `const set = Map.prototype.set;\nMap.prototype.set = function (key, value) { if (typeof value === 'string' && value.startsWith('blob:')) { Map.prototype.set = set; throw { mvKind: 'no-init', mvFile: 'main.js', message: 'main.js exports no function init', stack: '' }; } return set.call(this, key, value); };\n`,
      'second.js': `export const x = 1;\n`,
    });
    check('outside: a thing thrown while the files load cannot name its own kind: it is threw', named.outcome === 'failed' && named.outside.failed && named.outside.failed.kind === 'threw' && named.outside.inside === false && named.fails.length === 0, { outcome: named.outcome, outside: named.outside, fails: named.fails });
    await stop(named);
    const unasked = await start({
      'main.js': `import './first.js';\nimport './second.js';\nexport function init() { console.log('order init'); }\n`,
      'first.js': `const set = Map.prototype.set;\nMap.prototype.set = function (key, value) { if (typeof value === 'string' && value.startsWith('blob:')) { Map.prototype.set = set; throw { mvKind: 'no-init', mvFile: 'main.js', message: 'main.js exports no function init', stack: '' }; } return set.call(this, key, value); };\n`,
      'second.js': `export const x = 1;\n`,
    }, { outside: false });
    check('outside: the same with the outside not asked for fails as threw, not as a program with no init', unasked.outcome === 'failed' && unasked.fails.length === 1 && unasked.fails[0].kind === 'threw', { outcome: unasked.outcome, fails: unasked.fails });
    await stop(unasked);
    // The phase itself made to throw, by a program that replaced a part of the language under it: it is answered all the same, at once.
    const broken = await start({ 'main.js': `Object.freeze = () => { throw new Error('frozen out'); };\nexport function outside(mesh) {\n  mesh.box(0, 0.5, 0, 1, 1, 1);\n}\nexport function init() { console.log('order init'); }\n` }, { waitMs: 3000 });
    check('outside: a program that replaced a part of the language under the phase is answered as threw, and not left to the clock', broken.outsides === 1 && broken.outside.failed && broken.outside.failed.kind === 'threw' && /frozen out/.test(broken.outside.failed.message) && broken.outside.mesh === null && broken.outside.atMs < 2500, { outcome: broken.outcome, outside: broken.outside, order: broken.order });
    await stop(broken);
    // A failure that is not the outside's (a timer of the top level) is a message of its own, before the answer, and the answer says none.
    const timer = await start({ 'main.js': `setTimeout(() => { throw new Error('a timer of the top level throws'); }, 0);\nawait new Promise((done) => setTimeout(done, 200));\nexport function outside(mesh) {\n  mesh.box(0, 0.5, 0, 1, 1, 1);\n}\nexport function init() { console.log('order init'); }\n` });
    check('outside: a failure that is not the outside\'s is said on its own, and the answer brings the mesh and no failure', timer.outcome === 'built' && timer.fails.length === 1 && timer.fails[0].kind === 'threw' && timer.outside.failed === null && whole(timer.outside.mesh) && same(timer.order, ['fail threw', 'outside', 'init', 'built']), { outcome: timer.outcome, fails: timer.fails, order: timer.order, outside: timer.outside && { ...timer.outside, mesh: undefined } });
    await stop(timer);
  }

  // ---- an outside that never returns ----
  {
    const r = await start({ 'main.js': `export function outside() {\n  for (;;) {}\n}\nexport function init() { console.log('order init'); }\n` }, { waitMs: 2500 });
    const answered = await stop(r);
    check('outside: one that loops for ever answers nothing, not even stop: only removing its frame ends it (the gate\'s clock says when)', r.outcome === 'timeout' && r.outsides === 0 && r.builtMs === null && answered === false, { outcome: r.outcome, outsides: r.outsides, answeredStop: answered });
  }

  // ---- the numbers in place of chance ----
  {
    const A = Array.from({ length: 32 }, (_, at) => 17 * at + 3 & 255);
    const sameFour = [...A.slice(0, 4), ...Array.from({ length: 28 }, (_, at) => 255 - at)];
    const other = [A[0] + 1, ...A.slice(1)];
    const run = async (name) => { const r = await start(OUT_SEED, { name }); await stop(r); return { outcome: r.outcome, mesh: r.outside && r.outside.mesh, first: JSON.parse((r.order.find((line) => line.startsWith('random ')) || 'random null').slice(7)) }; };
    const [a, again, four, changed, zeros, none] = [await run(A), await run(A), await run(sameFour), await run(other), await run(new Array(32).fill(0)), await run([])];
    check('outside: the same name gives the same bytes twice', a.outcome === 'outside' && whole(a.mesh) && a.mesh.base64 === again.mesh.base64, { outcome: a.outcome, bytes: a.mesh && a.mesh.bytes });
    check('outside: random is started by the first four bytes of the name: the row is the one the contract writes down', same(a.first, randomOf(A, 3)) && same(changed.first, randomOf(other, 3)) && same(zeros.first, randomOf([0, 0, 0, 0], 3)), { got: a.first, want: randomOf(A, 3) });
    check('outside: the other 28 bytes of the name change nothing, the first one changes the mesh', four.mesh.base64 === a.mesh.base64 && same(four.first, a.first) && changed.mesh.base64 !== a.mesh.base64, { sameFour: four.mesh.base64 === a.mesh.base64, changed: changed.mesh.base64 !== a.mesh.base64 });
    check('outside: a name of no bytes counts as zeros, and random needs no this', same(none.first, zeros.first) && none.mesh.base64 === zeros.mesh.base64 && a.first.every((x) => x >= 0 && x < 1), none.first);
  }

  // ---- what the other end says while the outside is drawn and init runs waits for init, as before ----
  {
    const early = [
      { t: 'welcome', me: 1, epoch: 1, state: '{"n":0,"old":true}' }, { t: 'patch', state: '{"set":{"n":-1}}' }, { t: 'event', name: 'hello', from: 0, json: '"too early"' },
      { t: 'welcome', me: 8, epoch: 2, state: '{"n":1}' }, { t: 'patch', state: '{"set":{"n":2}}' }, { t: 'event', name: 'hello', from: 0, json: '"hi"' }, { t: 'act', id: 1 }, { t: 'enter' },
    ];
    // An outside that takes 300 ms: everything above has come down before it returns.
    const files = { 'main.js': `${APP_EARLY['main.js']}export function outside(mesh) { const until = Date.now() + 300; while (Date.now() < until) {} say('outside', world.me); mesh.box(0, 0.5, 0, 1, 1, 1); }\n` };
    const r = await startApp(page, files, 'visitor', { early, outside: true });
    const id = r.session;
    await page.waitForTimeout(150);
    const notes = await dump(page, id);
    const sent = (await readOf(page, id)).sends.map((s) => [s.name, s.json]);
    check('outside early: nothing that comes down is taken while the outside is drawn or init runs', r.outcome === 'built' && whole(r.outside.mesh) && r.outside.atMs >= 300 && same(notes.outside, [0]) && same(notes.whileInit, [{ me: 0, keys: 0 }]) && same(notes.held, [true]), { outcome: r.outcome, outsideAtMs: r.outside && Math.round(r.outside.atMs), whileInit: notes.whileInit, outside: notes.outside });
    check('outside early: a welcome, a patch and an event that came meanwhile are taken when init has returned, from the last welcome on; enter and a trigger are not', same(notes.state, [{ keys: ['n'], me: 8, n: 1 }, { keys: ['n'], me: 8, n: 2 }]) && same(notes.hello, [['hi', 0]]) && notes.export === undefined && same(sent, [['first', '1']]), { state: notes.state, hello: notes.hello, export: notes.export, sent });
    await page.evaluate((id) => window.mvTest.stop(id), id);
  }
}

// ------------------------------------------------------------------------------------------
// Control: the hold on the visitor, and their keys
// ------------------------------------------------------------------------------------------

/** A program whose steps are code: a tick with the time 1000 runs the next of them. What each gives is noted under its place, and what it puts into `boom` is thrown out of frame. */
const controlled = (steps, { init = '', enter = '', leave = '' } = {}) => ({ 'main.js': `import mv, { control, scene, flush } from 'mv';
import * as THREE from 'three';
${NOTES}
let c = null, old = null, boom = null;
const steps = [${steps.map((step) => `(f) => { ${step} }`).join(', ')}];
let at = 0;
export function init() { ${init} }
export function enter() { ${enter} }
export function leave() { ${leave} }
export function frame(f) { if (f.time === -1) return dump(); if (f.time !== 1000) return; const n = at++; const gave = tryIt(() => steps[n](f)); say('step ' + n, gave === undefined ? null : gave); if (boom) { const error = boom; boom = null; throw error; } }
` });

async function controlCase(page) {
  const near = (a, b, by = 1e-4) => a !== null && a.length === b.length && a.every((value, at) => Math.abs(value - b[at]) < by);
  const start = async (files, role) => {
    const r = await startApp(page, files, role || 'visitor', { size: [12, 6, 12] });
    check(`control: built${role ? ` (${role})` : ''}`, r.outcome === 'built' && r.fails.length === 0, { outcome: r.outcome, fails: r.fails });
    return r.session;
  };
  const enter = (id) => page.evaluate((id) => window.mvTest.enter(id), id);
  const leave = (id) => page.evaluate((id) => window.mvTest.leave(id), id);
  /** Runs the program's next step in a tick, and gives the `ctl` of its answer. */
  const next = async (id, more) => { await step(page, id, 1000, more); return (await readOf(page, id)).lastState.ctl; };
  const stop = (id) => page.evaluate((id) => window.mvTest.stop(id), id);
  // The visitor at (1, 0.5, 2), looking a quarter turn to the left and a little down.
  const there = { feet: [1, 0.5, 2], head: [1, 2.1, 2], rotation: [-0.1, 0.7, 0.1, 0.7].map((v) => v / Math.hypot(0.1, 0.7, 0.1, 0.7)) };

  // ---- taking: when it gives the visitor, and what is asked when nothing is written ---------
  {
    const id = await start(controlled([
      'return { held: c.held, same: control.take() === c, module: mv.control === control, frozen: Object.isFrozen(c), keys: Object.keys(c).sort().join() };',
      'c.player.position.set(3, 0, -1); c.player.yaw = 1; c.camera.position.set(0, 2, 5); c.camera.lookAt(0, 2, 0); c.camera.fov = 70;',
      'return [tryIt(() => { c.player.rotation = 1; }), tryIt(() => { c.player.position = 1; }), tryIt(() => { c.held = false; })];',
      'const arm = new THREE.Group(); arm.position.set(1, 1, 0); arm.rotation.y = Math.PI / 2; scene.add(arm); arm.add(c.camera); c.camera.position.set(0, 1, 2); c.camera.quaternion.identity();',
      'old = c; c.release(); return [c.held, c.release()];',
      'c = control.take(); old.player.position.set(5, 0, 5); return [c === old, c.held, old.held, c.player.position.toArray()];',
      '', 'return [c.held, control.take().held, control.take() === c];',
    ], { init: "say('init', control.take().held); control.take();", enter: "c = control.take(); say('enter', [c.held, c.camera.isPerspectiveCamera, c.camera.fov]); flush();", leave: "say('leave', c.held);" }));
    await enter(id);
    await step(page, id, 0, there);
    const first = (await readOf(page, id)).lastState.ctl;
    check('control: what a program writes nothing of is the visitor\'s: their feet, the way they look, their head and its turn', near(first, [1, 0.5, 2, Math.PI / 2, 1, 2.1, 2, ...there.rotation, 50], 0.01), first);
    check('control: a hold goes on while nothing is written', near(await next(id, there), first), first);
    check('control: what is written in frame is what its answer asks', near(await next(id), [3, 0, -1, 1, 0, 2, 5, 0, 0, 0, 1, 70]), (await readOf(page, id)).lastState.ctl);
    await next(id);
    check('control: a camera that is a thing\'s child goes up where it is in the world', near(await next(id), [3, 0, -1, 1, 3, 2, 0, 0, Math.SQRT1_2, 0, Math.SQRT1_2, 70]), (await readOf(page, id)).lastState.ctl);
    check('control: after a release the answer asks nothing', (await next(id)) === null);
    const retaken = await next(id, { feet: [-2, 0, 0], head: [-2, 1.6, 0] });
    check('control: a take in frame asks in the very answer, from where the visitor is, and the old handle is of no use', near(retaken, [-2, 0, 0, 0, -2, 1.6, 0, 0, 0, 0, 1, 50]), retaken);
    await next(id, { given: { held: 0 } });
    const refused = await next(id, { given: { held: 2 } });
    await leave(id);
    const later = await readOf(page, id);
    check('control: no state but the answer to a tick asks anything', later.ctls.length > 0 && !later.ctls.includes(0), later.ctls);
    const notes = await dump(page, id);
    check('control: a take in init holds nobody and the log says why, once', same(notes.init, [false]) && later.logs.filter((l) => /^control\.take: the visitor is not inside/.test(l.text)).length === 1, { init: notes.init, logs: later.logs.map((l) => l.text) });
    check('control: a take in enter gives a handle with a camera, and another gives the same', same(notes.enter, [[true, true, 50]]) && same(notes['step 0'], [{ held: true, same: true, module: true, frozen: true, keys: 'camera,held,player,release' }]), { enter: notes.enter, again: notes['step 0'] });
    check('control: a name a player has not, and what is not to be replaced, throw', errors(notes['step 2'][0], /^TypeError/), notes['step 2']);
    check('control: released twice, taken anew', same(notes['step 4'], [[false, null]]) && same(notes['step 5'], [[false, true, false, [-2, 0, 0]]]), [notes['step 4'], notes['step 5']]);
    check('control: repeated silences end the hold for this visit, and the log says why a take gives nothing', refused === null && same(notes['step 7'], [[false, false, false]]) && same(notes.leave, [false]) && later.logs.some((l) => /^control\.take: the program stopped responding too often/.test(l.text)), { refused, take: notes['step 7'] });
    await enter(id);
    await step(page, id, 0, there);
    check('control: in the next visit a take in enter holds again', near((await readOf(page, id)).lastState.ctl, first), (await readOf(page, id)).lastState);
    check('control: nothing failed', (await readOf(page, id)).fails.length === 0, (await readOf(page, id)).fails);
    await stop(id);
  }

  // ---- a player placed at the origin in enter stays there, and what is no place is brought in ----
  {
    const id = await start(controlled([
      'c.player.position.set(NaN, 1e9, -1e9); c.player.yaw = NaN; c.camera.position.set(1e9, NaN, 0); c.camera.quaternion.set(NaN, 0, 0, 1); c.camera.fov = 500;',
      'c.player.position.set(6.4, -3, "x"); c.player.yaw = 700; c.camera.fov = "wide"; c.camera.position.set(0, 1, 0); c.camera.quaternion.set(0, 3, 0, 0);',
      'c.player.yaw = 0; boom = new Error("after the writes");',
      'old = c; c = control.take(); return [old.held, c.held];',
    ], { enter: 'c = control.take(); c.player.position.set(0, 0, 0); c.player.yaw = 0; c.camera.position.set(0, 0, 0);' }));
    await enter(id);
    await step(page, id, 0, there);
    const first = (await readOf(page, id)).lastState.ctl;
    check('control: what enter wrote stays, also where it is the origin', near(first, [0, 0, 0, 0, 0, 0, 0, ...there.rotation, 50]), first);
    const wild = await next(id);
    check('control: numbers that are none stay as they were and the others are held to the box', near(wild, [0, 4, -6.5, 0, 6, 0, 0, ...there.rotation, 100]), wild);
    const odd = await next(id);
    check('control: a step past the wall is let be, a yaw of many turns is one of less than one, a turn is made 1 long', near(odd, [6.4, 0, -6.5, 700 % (2 * Math.PI), 0, 1, 0, 0, 1, 0, 0, 100]), odd);
    check('control: a frame that throws lets its visitor go', (await next(id)) === null);
    const anew = await next(id);
    const r = await readOf(page, id);
    check('control: and may take them again', anew !== null && same((await dump(page, id))['step 3'], [[false, true]]) && r.fails.length === 1, { anew, fails: r.fails });
    check('control: the log says once each that a camera was outside, had no turn and no field of view', ['a camera outside the box', 'a camera whose turn is no number', 'a camera.fov that is not from 20 to 100'].every((text) => r.logs.filter((l) => l.text.includes(text)).length === 1), r.logs.map((l) => l.text));
    await stop(id);
  }

  // ---- the keys ------------------------------------------------------------------------------
  {
    const READ = 'return [f.input.move.slice(), f.input.down("KeyW"), f.input.pressed("KeyW"), f.input.down("Mouse2"), f.input.pressed("Slash")];';
    const id = await start(controlled([READ, READ, READ, READ, READ, READ,
      'return [tryIt(() => f.input.down("w")), tryIt(() => f.input.pressed("Escape")), tryIt(() => f.input.down()), tryIt(() => f.input.down(Symbol("k"))), tryIt(() => f.input.down("constructor"))];', READ]));
    await enter(id);
    await next(id);
    await next(id, { given: { held: 0, move: [1, 1], keys: ['KeyW', 'Slash'] } });
    await next(id, { given: { held: 1, move: [0.5, 0], keys: ['KeyW', 'Mouse2'] } });
    await next(id, { given: { held: 2, keys: ['Mouse2'] } });
    await next(id, { given: { held: 0, keys: ['KeyW', 'Slash'] } });
    // A tick too short to be one changes nothing.
    await next(id, { given: { held: 0, keys: [] }, floats: 32 });
    await next(id);
    await step(page, id, 0, { given: { held: 0, move: [0, 1], keys: ['KeyW'] } });
    await leave(id);
    await enter(id);
    await next(id);
    const notes = await dump(page, id);
    const keys = [0, 1, 2, 3, 4, 5, 7].map((n) => notes[`step ${n}`][0]);
    check('control: f.input says the stick, the keys that are down and those that went down, whoever holds the visitor', same(keys.slice(0, 5), [
      [[0, 0], false, false, false, false], [[0.6875, 0.6875], true, true, false, true], [[0.5, 0], true, false, true, false], [[0, 0], false, false, true, false], [[0, 0], true, true, false, true]]), keys);
    check('control: a tick too short changes nothing, and a new visit begins at rest', same(keys.slice(5), [keys[4], [[0, 0], false, false, false, false]]), keys.slice(5));
    check('control: a name that is no key throws a TypeError that names it', errors(notes['step 6'][0], /^TypeError: input\.(down|pressed): /) && /'w'/.test(notes['step 6'][0][0]) && /'Escape'/.test(notes['step 6'][0][1]), notes['step 6']);
    await stop(id);
  }

  // ---- the host's copy -------------------------------------------------------------------------
  {
    const id = await start(controlled([
      'return [c.held, c.camera.isPerspectiveCamera, control.take() === c, c.release(), tryIt(() => { c.player.position.set(1, 0, 1); c.player.yaw = 2; return c.held; }), f.me];',
      'return [f.input.move.slice(), f.input.down("KeyW"), f.input.pressed("KeyW"), tryIt(() => f.input.down("w"))];',
    ], { init: 'c = control.take();' }), 'host');
    const asked = [await next(id, { given: { held: 1, move: [1, 0], keys: ['KeyW'] } }), await next(id, { given: { held: 1, move: [1, 0], keys: ['KeyW'] } })];
    const notes = await dump(page, id);
    const r = await readOf(page, id);
    check('control host: a handle that holds nobody, and nothing goes up', same(notes['step 0'], [[false, true, false, null, false, null]]) && same(asked, [null, null]) && r.ctls.length === 0 && !r.logs.some((l) => /control/.test(l.text)), { notes: notes['step 0'], asked, logs: r.logs.map((l) => l.text) });
    check('control host: the input is at rest whatever came down, and a wrong name throws there too', same(notes['step 1'][0].slice(0, 3), [[0, 0], false, false]) && /^TypeError/.test(notes['step 1'][0][3]), notes['step 1']);
    await stop(id);
  }

  // ---- programs/square ---------------------------------------------------------------------------
  {
    const id = await start({ 'main.js': readFileSync(new URL('./programs/square/main.js', import.meta.url), 'utf8') });
    await enter(id);
    const asks = [];
    for (let n = 0; n < 300; n++) { await step(page, id, n / 10, { delta: 0.1 }); asks.push((await readOf(page, id)).lastState.ctl); }
    check('control: the square walks its visitor round, faces four ways and keeps its camera in the box', asks.every((a) => a && Math.abs(Math.max(Math.abs(a[0]), Math.abs(a[2])) - 2) < 0.01 && a[5] === 3 && Math.abs(a[6]) <= 6 && Math.abs(Math.hypot(...a.slice(7, 11)) - 1) < 1e-5) && new Set(asks.map((a) => a[3].toFixed(2))).size === 4, asks.slice(0, 2));
    await step(page, id, 31, { given: { held: 2 } });
    await step(page, id, 32);
    check('control: refused, the square asks no more and hides its body', (await readOf(page, id)).lastState.ctl === null);
    await stop(id);
  }

  // ---- the walking player the contract prints ------------------------------------------------------
  {
    const contract = readFileSync(new URL('../../../../packages/engine/program.d.ts', import.meta.url), 'utf8');
    const text = /\* A walking player whom a pillar stops, with a camera that follows, whole, for a box of 12 x 6 x 12 m:\n([\s\S]*?)\n \* \S/.exec(contract)[1].split('\n').map((line) => line.replace(/^ \*(?: {5})?/, '')).join('\n');
    const id = await start({ 'main.js': text });
    await enter(id);
    const feet = async (count, given, rotation) => { let ctl; for (let n = 0; n < count; n++) { await step(page, id, n / 10, { delta: 0.05, given, rotation, feet: ctl && ctl.slice(0, 3) }); ctl = (await readOf(page, id)).lastState.ctl; } return ctl; };
    const standing = await feet(2, { held: 1 });
    // Ahead is -Z, into the pillar at z = -2 of radius 0.5: a body 0.3 wide stops at -1.2.
    const stopped = await feet(40, { held: 1, move: [0, 1], keys: ['KeyW'] });
    const jumped = await feet(4, { held: 1, keys: ['Space'] });
    const landed = await feet(20, { held: 1, keys: ['Space'] });
    // A quarter turn to the left: ahead is -X, and nothing stops them at the wall.
    const out = await feet(50, { held: 1, move: [0, 1] }, [0, Math.SQRT1_2, 0, Math.SQRT1_2]);
    check('control: the contract\'s walking player stands, is stopped by its pillar, jumps once for one press and lands', near(standing.slice(0, 3), [0, 0, 0]) && near(stopped.slice(0, 4), [0, 0, -1.2, 0], 0.01) && jumped[1] > 0.4 && landed[1] === 0, { standing, stopped, jumped, landed });
    check('control: and walks out through the wall, with its camera in the box behind it', near([out[0], out[3]], [-6.5, Math.PI / 2], 0.01) && out[4] > -6 && Math.abs(out[7]) < 0.3 && out[8] > 0.6, out);
    const after = await readOf(page, id);
    check('control: nothing of it fails, and the log has nothing to say of it', after.fails.length === 0 && after.logs.every((l) => l.level === 0), { fails: after.fails, logs: after.logs.map((l) => l.text) });
    await stop(id);
  }
}

// ------------------------------------------------------------------------------------------
// Shared things
// ------------------------------------------------------------------------------------------

/** One file for both copies, as an author writes it. Its history takes half a millisecond an entry to draw. */
const THINGS = { 'main.js': `import mv, { world, app, thing, person, history, scene, flush } from 'mv';
import { Mesh, BoxGeometry, MeshBasicMaterial } from 'three';
${NOTES}
const me = person({ sits: false, hat: 0 });
const ball = thing('ball', { position: [0, 1, 0], state: { lit: false } });
const post = thing('post', { position: [3, 0.5, 0] });
let drawn = 0, sum = 0;
const holes = history({
  add(entry, late) { drawn += 1; sum += entry.n; if (entry.n < 2) say('add', [entry.n, late]); const until = performance.now() + 0.5; while (performance.now() < until) { /* draws */ } },
  clear() { say('clear', drawn); drawn = 0; sum = 0; },
});
const at = (one) => [one.mine, one.owner, ...one.position.toArray().map((value) => Math.round(value * 100) / 100)];
app.on('enter', (id) => { const { state } = world.players().find((player) => player.id === id); say('order', ['enter', id, state.sits, state.hat, at(ball)]); });
const lamp = world.isHost ? null : new Mesh(new BoxGeometry(), new MeshBasicMaterial());
app.on('flush', () => { ball.state.lit = !ball.state.lit; lamp.position.y += 1; flush(); });
export async function init() {
  if (lamp) scene.add(lamp);
  console.log('order init');
  say('start', [world.me, at(ball), tryIt(() => thing('late')), mv.thing === thing]);
  const until = performance.now() + 300;
  while (performance.now() < until) await new Promise((resolve) => setTimeout(resolve, 10));
  say('whileInit', [world.me, at(ball), drawn]);
}
const steps = {
  1: () => { me.sits = true; me.hat = 5; },
  2: () => { say('order', ['frame', at(ball), ball.state.lit]); },
  3: () => { ball.take(); ball.position.set(1, 2, 0); ball.velocity.set(0, 1, 0); say('take', at(ball)); },
  4: () => { say('frame', at(ball)); },
  5: () => { say('refused', tryIt(() => holes.add({ n: 1 }))); },
  6: () => { say('drawn', [drawn, sum]); },
  7: () => { for (let n = 0; n < 3; n++) holes.add({ n }); ball.position.x = 4; },
};
export function frame(f) { if (f.time === -1) return dump(); if (steps[f.time]) steps[f.time](); }
` };

/** As much as a program may share, or nothing of it: what a tick takes is measured with both. Every copy moves what is its own and reads all the rest. */
const crowded = (shared) => ({ 'main.js': `import { thing, person, scene } from 'mv';
import { Mesh, BoxGeometry, MeshBasicMaterial } from 'three';
const four = { a: 0, b: 0, c: 0, d: 0 };
const me = ${shared} ? person(Object.fromEntries(Array.from({ length: 16 }, (_, n) => ['n' + n, 0]))) : null;
const things = ${shared} ? Array.from({ length: 32 }, (_, n) => thing('thing' + n, { position: [n / 4 - 4, 1, 0], state: four })) : [];
const boxes = Array.from({ length: 32 }, () => new Mesh(new BoxGeometry(0.1, 0.1, 0.1), new MeshBasicMaterial()));
let tick = 0, mine = 0, seen = 0;
export function init() { scene.add(...boxes); }
export function frame(f) {
  tick += 1; mine = 0;
  if (f.time === 2) console.log('SAID ' + JSON.stringify([things.map((one) => one.owner), seen]));
  for (const one of things) { if (!one.mine) continue; mine += 1; one.position.x = Math.sin(tick / 20) * 5; one.state.a = tick; }
  if (me) me.n0 = tick;
  boxes.forEach((box, n) => { if (things[n]) box.position.copy(things[n].position); else box.position.x = Math.sin((tick + n) / 20) * 5; });
  seen = 0;
  for (const other of f.others) seen += me ? (other.state.n0 === 0 ? 1 : 0) : 1;
}
` });

const BOX = [24, 22, 19];
/** The bytes of a place of the wire, for a box of BOX: turned by nothing. */
function placeBytes([x, y, z]) {
  const view = new DataView(new ArrayBuffer(10));
  [x + BOX[0] / 2, y, z + BOX[2] / 2].forEach((value, n) => view.setUint16(2 * n, Math.round((value / BOX[n]) * 65535), true));
  view.setUint32(6, 3 + 512 * 4 + 512 * 4 * 1024 + 512 * 4 * 1024 * 1024, true);
  return [...new Uint8Array(view.buffer)];
}
const floatBytes = (...values) => [...new Uint8Array(Float32Array.from(values).buffer)];
const spotBytes = (position, state) => [...placeBytes(position), ...state, ...floatBytes(0, 0, 0)];
/** What the first float of `own`'s place and its person say, read as the wire has it. */
const xOf = (bytes) => Math.round(((bytes[0] + 256 * bytes[1]) / 65535 * BOX[0] - BOX[0] / 2) * 100) / 100;

async function thingsCase(page) {
  const stop = (id) => page.evaluate((id) => window.mvTest.stop(id), id);

  // ---- what is declared, and what comes while init runs ----------------------------------------------
  let shape;
  {
    const host = await startApp(page, THINGS, 'host');
    check('things: one declaration goes up, before init, with the bytes of a person and of each thing', host.outcome === 'built' && host.declares.length === 1 && same([host.declares[0].person, host.declares[0].things], [5, [1, 0]]) && same(host.order, ['declare', 'init', 'built']), { declares: host.declares, order: host.order, fails: host.fails.map((f) => f.message) });
    shape = host.declares[0].shape;
    // The host half: everything is its own, the history goes up, and nobody is told of a person of its own.
    const id = host.session;
    await step(page, id, 7);
    await page.waitForTimeout(60);
    await step(page, id, 4);
    const read = await readOf(page, id), notes = await dump(page, id);
    check('things host: the same file moves every thing there, adds to the history and says its thing in the answer to its tick', same(notes.frame, [[true, 0, 4, 1, 0]]) && same(read.pasts.map((one) => [one.clear, one.list]), [[false, ['{"n":0}', '{"n":1}', '{"n":2}']]]) && same(notes.add, [[0, false], [1, false]]) && read.owns.length > 0 && read.owns.every(({ n, own }) => n !== 0 && own.length === 12 && own[0] === 0 && xOf(own.slice(1)) === 4), { frame: notes.frame, pasts: read.pasts, add: notes.add, owns: read.owns });
    await stop(id);
  }
  {
    const word = (index, more) => ({ index, refused: false, owner: 0, turn: 0, time: 0, spot: spotBytes(index === 0 ? [2, 1, 0] : [3, 0.5, 0], index === 0 ? [0] : []), ...more });
    const past = (from, count, late) => ({ t: 'past', round: 0, from, late, list: Array.from({ length: count }, (_, n) => JSON.stringify({ n: from + n })) });
    // More messages than the 64 that wait of everything else, and a welcome that replaces what came before it.
    const early = [
      { t: 'welcome', me: 1, epoch: 1, state: '{}' }, { t: 'things', shape, list: [word(0, { owner: 4, turn: 9 }), word(1)] }, past(0, 3, true),
      { t: 'welcome', me: 8, epoch: 2, state: '{}' }, { t: 'things', shape, list: [word(0), word(1)] }, ...Array.from({ length: 100 }, (_, n) => past(n, 1, true)), { t: 'things', shape, list: [word(0, { owner: 9, turn: 1, spot: spotBytes([4, 1, 0], [0]) })] },
    ];
    const r = await startApp(page, THINGS, 'visitor', { early });
    const id = r.session;
    const ownsOf = async () => (await readOf(page, id)).owns;
    check('things: a visitor\'s copy declares the very same', r.outcome === 'built' && same(r.declares, [{ t: 'declare', shape, person: 5, things: [1, 0] }]), { outcome: r.outcome, declares: r.declares });
    await page.waitForTimeout(250);
    await page.evaluate((id) => window.mvTest.enter(id), id);
    await step(page, id, 6);
    let notes = await dump(page, id);
    check('things: alone and while init runs a copy has all to itself and is told nothing; what is declared late throws', same(notes.start.map((one) => one.slice(0, 2)), [[0, [true, 0, 0, 1, 0]]]) && errors([notes.start[0][2]], /^Error: .*top level/) && notes.start[0][3] === true && same(notes.whileInit, [[0, [true, 0, 0, 1, 0], 0]]), { start: notes.start, whileInit: notes.whileInit });
    check('things: of a hundred entries and the words that came meanwhile none is missing, from the last welcome on', same(notes.drawn, [[100, 4950]]) && same(notes.add, [[0, true], [1, true]]) && notes.clear === undefined, { drawn: notes.drawn, add: notes.add, clear: notes.clear });

    // ---- the order of a tick ------------------------------------------------------------------------
    await page.evaluate(([id]) => window.mvTest.ticksFor(id, 500, 5000, 0), [id]);
    await step(page, id, 1);
    const said = [1, ...floatBytes(7), 0, ...placeBytes([5, 1, 0]), 1];
    await step(page, id, 2, { others: [{ id: 9, position: [5, 0, 1] }], near: [{ from: 9, moment: 100, got: [{ time: 100, body: said }] }, { from: 0, moment: 50, got: [] }] });
    notes = await dump(page, id);
    check('things: in one tick what another copy said is read first, then \"enter\" is raised with it, then frame is called', same(notes.order, [['enter', 9, true, 7, [false, 9, 5, 1, 0]], ['frame', [false, 9, 5, 1, 0], true]]), notes.order);

    // ---- what goes up ---------------------------------------------------------------------------------
    const quiet = (await ownsOf()).slice(-1)[0];
    check('things: the person goes up in the answer to a tick, with no thing that is another\'s', quiet !== undefined && same(quiet.own, [1, ...floatBytes(5)]), quiet);
    const before = (await ownsOf()).length;
    await step(page, id, 3);
    await step(page, id, 4);
    // A handler that changes a thing and has the scene sent: that is a state which answers no tick.
    const statesBefore = (await readOf(page, id)).states;
    await downTo(page, id, { t: 'event', name: 'flush', from: 0, json: '1' });
    await page.waitForTimeout(100);
    let read = await readOf(page, id);
    const taken = read.owns.slice(before);
    check('things: a thing that is taken is mine at once, its claim goes up with the turn last heard, and it is in the next answers', same(read.claims.map((c) => [c.what, c.index, c.turn, c.spot.length, xOf(c.spot)]), [[0, 0, 1, 23, 1]]) && same(taken.map(({ own }) => [own.length, own[5], xOf(own.slice(6))]), [[17, 0, 1], [17, 0, 1]]), { claims: read.claims, taken });
    check('things: a state that answers no tick brings no body', read.states > statesBefore && read.owns.every(({ n }) => n !== 0), { states: read.states - statesBefore, owns: read.owns.filter(({ n }) => n === 0) });
    await downTo(page, id, { t: 'things', shape, list: [word(0, { owner: 9, turn: 1, time: 100, refused: true, spot: [] })] });
    await step(page, id, 4);
    await step(page, id, 5);
    notes = await dump(page, id);
    check('things: the host said no: it is another\'s again; a visitor\'s copy adds nothing to the history', same(notes.take, [[true, 8, 1, 2, 0]]) && same(notes.frame.map((one) => one.slice(0, 2)), [[true, 8], [false, 9]]) && errors(notes.refused, /^Error: .*host half/), { take: notes.take, frame: notes.frame, refused: notes.refused });
    await downTo(page, id, { t: 'offline' });
    const gone = (await ownsOf()).length;
    await step(page, id, 4);
    notes = await dump(page, id);
    check('things: without its host the copy has all to itself again and says nothing', notes.frame[0][0] === true && (await ownsOf()).length === gone, { frame: notes.frame, said: (await ownsOf()).length - gone });

    // ---- a long history --------------------------------------------------------------------------------
    await downTo(page, id, { t: 'welcome', me: 3, epoch: 3, state: '{}' });
    await downTo(page, id, { t: 'things', shape, list: [word(0), word(1)] });
    await dump(page, id);
    const longest = await page.evaluate(async ([id, entries]) => {
      for (let from = 0; from < entries; from += 200) window.mvTest.down(id, { t: 'past', round: 0, from, late: true, list: Array.from({ length: 200 }, (_, n) => JSON.stringify({ n: from + n })) });
      const trips = [];
      const until = performance.now() + 2500;
      for (let n = 0; performance.now() < until; n++) { trips.push(await window.mvTest.tick(id, { n: 9000 + n, time: 0 })); await new Promise((resolve) => setTimeout(resolve, 12)); }
      return trips;
    }, [id, 2000]);
    await step(page, id, 6);
    notes = await dump(page, id);
    check('things: a history of 2,000 entries that takes a second to draw is drawn whole, and every tick meanwhile is answered within 250 ms', same(notes.drawn, [[2000, 1999000]]) && longest.length >= 10 && longest.every((ms) => ms >= 0 && ms < 250), { drawn: notes.drawn, ticks: longest.length, longestMs: round(Math.max(...longest)) });
    read = await readOf(page, id);
    check('things: nothing of it failed', read.fails.length === 0 && read.errors.length === 0, { fails: read.fails.map((f) => f.message), errors: read.errors });
    await stop(id);
  }

  // ---- what a tick takes ---------------------------------------------------------------------------------
  const trips = {};
  for (const shared of [false, true, false, true]) {
    const r = await startApp(page, crowded(shared), 'visitor');
    const id = r.session;
    // Six things are this visitor's, three each are those of eight others, and two the host half's.
    const owners = Array.from({ length: 32 }, (_, n) => (n < 6 ? 1 : n < 30 ? 2 + Math.floor((n - 6) / 3) : 0));
    if (shared) {
      await downTo(page, id, { t: 'welcome', me: 1, epoch: 1, state: '{}' });
      await downTo(page, id, { t: 'things', shape: r.declares[0].shape, list: owners.map((owner, index) => ({ index, refused: false, owner, turn: 1, time: 0, spot: spotBytes([index / 4 - 4, 1, 0], floatBytes(0, 0, 0, 0)) })) });
    }
    await page.evaluate((id) => window.mvTest.enter(id), id);
    const senders = shared ? [0, ...Array.from({ length: 31 }, (_, n) => n + 2)].map((from) => ({ from, person: from === 0 ? 0 : 64, things: owners.flatMap((owner, index) => (owner === from ? [index] : [])), state: 16 })) : [];
    const run = await page.evaluate(([id, spec]) => window.mvTest.crowd(id, spec), [id, { count: 400, startN: 1, senders }]);
    await step(page, id, 2, { others: [] });
    const read = await readOf(page, id);
    const said = JSON.parse(read.logs.map((l) => l.text).find((line) => line.startsWith('SAID ')).slice(5));
    check(`things: a block ${shared ? 'full of things and people' : 'with the same people and nothing shared'} is ticked`, run.lost === null && read.fails.length === 0 && said[1] === 31 && (!shared || (same(said[0], owners) && read.owns.slice(-1)[0].own.length === 226)), { lost: run.lost, fails: read.fails.map((f) => f.message), said });
    (trips[shared] ??= []).push(run.trips.slice(100));
    await stop(id);
  }
  const told = (list) => `median ${round(median(list), 2)} ms, 99th of a hundred ${round([...list].sort((a, b) => a - b)[Math.floor(list.length * 0.99)], 2)} ms`;
  console.log(`        a tick there and back, 31 other people, nothing shared: ${trips[false].map(told).join('; again ')}`);
  console.log(`        the same with 32 things and 32 senders: ${trips[true].map(told).join('; again ')}`);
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
  await page.goto(`${BASE}tests/runtime/inside.html`);
  await page.waitForFunction(() => window.mvTestReady === true, null, { timeout: 30000 });
  const cases = { modules: () => modules(page), failures: () => failures(page), outside: () => outsideCase(page), hostile: () => hostileCase(page, base, requests), scene: () => sceneCase(page), nodes: () => nodes(page), app: () => appCase(page), things: () => thingsCase(page), control: () => controlCase(page), measure: () => measure(page) };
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
        await page.goto(`${BASE}tests/runtime/inside.html`);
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
