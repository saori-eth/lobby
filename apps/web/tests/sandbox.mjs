// Checks where a stranger's module runs at a visitor (engine/blueprint/sandbox.ts and what is inside
// it) and the page's own worker that judges what comes back (engine/blueprint/client.ts, worker.ts,
// chunks.ts), in a real browser.
//
// Launches headless Chromium and two servers of its own on free loopback ports: "home", which
// serves a bare page and the sources (through vite, with no dev server and no node), and "evil",
// another site. Both write down every request, and a UDP socket writes down every packet, so what
// a module got out is read from the servers and not from what the module says.
//
// Cases:
//   honest    Modules that keep the contract give, through the sandbox, the very bytes Node gives
//             with the same writer.js and prelude.js. A module that throws is told with its line.
//   hostile   Modules that try the network, the storage, more threads, the frame, the page, the
//             clock and the memory. Each ends as designed, no server hears of it, and a 4 ms timer
//             of the page never slips past 50 ms. One module is there for a cost that is known and
//             not taken away, a flood of imports the policy refuses: its figure is printed.
//   pageside  The page's own side, against a worker script that leaves postMessage to the module
//             as a browser might that would not let it be taken away: a flood, an oversized
//             buffer, a message nobody asked for. Each ends the frame at its first message.
//   guard     The budgets of time and the mark that keeps a host from crashing the tab on every
//             reload: a pass whose worker said that it stopped leaves none, a pass that was ended
//             for cause keeps one, and after a real crash of the tab only those are skipped. Two
//             tabs keep their marks apart.
//   blame     A build that ran into the clock right after another module of its pass is built
//             once more, first in a fresh pass, before it is held to be at fault.
//   pipeline  A scene through the whole of it: built, checked, placed, merged, and again on a
//             reload. Needs engine/wasm/mv_mesh_web.js (scripts/build-wasm.sh).
//   check     The page for a headset (sandbox-check.html) builds round after round. Its VR path
//             needs a headset and is not run here.
//
//   node apps/web/tests/sandbox.mjs [case ...]
//
// Environment:
//   NODE_PATH     must lead to a `playwright` package if Node cannot find one from this directory.
//   CHROMIUM_ARGS extra Chromium flags, space separated.
//   MV_DEBUG      set to have the page's console printed, and what each hostile module said.
//
// Exits 0 if every case passes, 1 otherwise.

import { createSocket } from 'node:dgram';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import { createServer as createVite } from 'vite';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const here = dirname(fileURLToPath(import.meta.url));
const web = resolve(here, '..');
const engine = resolve(web, '../../engine');
const blueprintJs = resolve(web, '../../crates/blueprint/js');

/** The longest the page's 4 ms timer may be late while a module does its worst, in milliseconds. */
const LONGEST_BEAT_MS = 50;
/** How many imports the module of the hostile case asks for that the frame's policy refuses, and the longest the page's timer may be late over them. */
const REFUSED_IMPORTS = 30_000;
const LONGEST_REFUSED_BEAT_MS = 1_000;
/** How long one step in the page may take before the test gives up on it, in milliseconds. */
const WAIT_MS = 30_000;
/** The limits the cases that do not start the page's worker run the sandbox with: mv-mesh's own. */
const LIMITS = {
  maxMeshLen: 20 * 65_535 + 6 * 131_070,
  maxModuleSourceLen: 256 * 1024,
  maxBlueprintAssetsLen: 4 * 1024 * 1024,
  buildMs: 500,
  passMs: 4_000,
  hostBudgetMs: 10_000,
  hostWindowMs: 60_000,
  crashSkipMs: 600_000,
};

function check(condition, message) {
  if (!condition) throw new Error(message);
}

// ---- the servers ----

/** A local tool probes loopback ports with a plain GET and publishes those that answer. Its probes get no answer and are not counted. */
const foreign = (request) => (request.headers['user-agent'] ?? '') === 'devhub';

const listen = (server, host) => new Promise((done, failed) => server.on('error', failed).listen(0, host, () => done(server.address().port)));

const BARE_PAGE = `<!doctype html><meta charset="utf-8"><title>sandbox test</title><body><script>
  // The page's heartbeat: a module that holds the page's thread shows as a late beat.
  window.beat = { last: performance.now(), longest: 0 };
  setInterval(() => { const now = performance.now(); beat.longest = Math.max(beat.longest, now - beat.last); beat.last = now; }, 4);
</script>`;

/**
 * For the case `pageside`: the worker's script as it would be in a browser that let a module keep
 * postMessage. Nothing else is changed, so what is checked there is the page's side alone.
 */
const weakInside = {
  name: 'mv-test-weak-inside',
  enforce: 'pre',
  load(id) {
    if (!/\/inside\/worker\.js\?raw$/.test(id)) return null;
    const script = readFileSync(join(engine, 'blueprint/inside/worker.js'), 'utf8');
    const weak = script.replace("'postMessage', ", '');
    check(weak !== script, 'the worker script no longer takes postMessage away as this test expects');
    return `export default ${JSON.stringify(weak)};`;
  },
};

async function startServers({ weak = false } = {}) {
  const cacheDir = mkdtempSync(join(tmpdir(), 'mv-sandbox-test-'));
  // The sources as the dev server would serve them, with no port, no watcher and a cache of its own.
  const vite = await createVite({
    root: web,
    configFile: false,
    appType: 'custom',
    cacheDir,
    logLevel: 'error',
    worker: { format: 'es' },
    optimizeDeps: { noDiscovery: true },
    plugins: weak ? [weakInside] : [],
    server: { middlewareMode: true, hmr: false, ws: false, watch: null, fs: { allow: [web, engine, blueprintJs] } },
  });
  /** Every request to home that is not for the page or its sources, and every one to evil. */
  const heard = [];
  let sources = 0;
  const home = createServer((request, response) => {
    if (foreign(request)) return request.socket.destroy();
    if (request.url === '/bare.html') return response.writeHead(200, { 'Content-Type': 'text/html' }).end(BARE_PAGE);
    if (request.url === '/sandbox-check.html') return response.writeHead(200, { 'Content-Type': 'text/html' }).end(readFileSync(join(web, 'sandbox-check.html')));
    if (request.url.startsWith('/steal')) {
      heard.push(`home ${request.method} ${request.url}`);
      return response.writeHead(200, { 'Content-Type': 'text/javascript', 'Access-Control-Allow-Origin': '*' }).end('export default 1;');
    }
    sources += 1;
    vite.middlewares(request, response, () => response.writeHead(404).end());
  });
  const evil = createServer((request, response) => {
    if (foreign(request)) return request.socket.destroy();
    heard.push(`evil ${request.method} ${request.url}`);
    response.writeHead(200, { 'Content-Type': 'text/javascript', 'Access-Control-Allow-Origin': '*' }).end('export default 1;');
  });
  evil.on('upgrade', (request, socket) => {
    heard.push(`evil upgrade ${request.url}`);
    socket.destroy();
  });
  const udp = createSocket('udp4');
  udp.on('message', (packet) => heard.push(`udp ${packet.length} bytes`));
  const udpPort = await new Promise((done) => udp.bind(0, '127.0.0.1', () => done(udp.address().port)));
  const homePort = await listen(home, '127.0.0.1');
  const evilPort = await listen(evil, '127.0.0.1');
  return {
    heard,
    sources: () => sources,
    home: `http://127.0.0.1:${homePort}`,
    // Another host name and another port: another site.
    evil: `http://localhost:${evilPort}`,
    evilWs: `ws://localhost:${evilPort}`,
    stun: `stun:127.0.0.1:${udpPort}`,
    async stop() {
      home.closeAllConnections();
      evil.closeAllConnections();
      await Promise.all([new Promise((done) => home.close(done)), new Promise((done) => evil.close(done)), new Promise((done) => udp.close(done)), vite.close()]);
      rmSync(cacheDir, { recursive: true, force: true });
    },
  };
}

// ---- Node's own build, to compare with ----

/** Builds in a thread of Node with the same two files around the module. The prelude takes Date and Math.random away, so it gets a realm of its own. */
function buildInNode(source, job) {
  const body = `
    const { workerData, parentPort } = require('node:worker_threads');
    const vm = require('node:vm');
    (async () => {
      vm.runInThisContext(workerData.writer);
      vm.runInThisContext(workerData.prelude);
      try {
        const module = await import('data:text/javascript;base64,' + Buffer.from(workerData.source).toString('base64'));
        const mesh = globalThis.mvBuild(module, workerData.job);
        parentPort.postMessage({ ok: true, vertices: mesh.vertices, triangles: mesh.triangles, bytes: new Uint8Array(mesh.buffer) });
      } catch (error) {
        parentPort.postMessage({ ok: false, kind: error.kind, message: error.message });
      }
    })();`;
  const workerData = { writer: readFileSync(join(blueprintJs, 'writer.js'), 'utf8'), prelude: readFileSync(join(blueprintJs, 'prelude.js'), 'utf8'), source, job };
  return new Promise((done, failed) => {
    const worker = new Worker(body, { eval: true, workerData });
    worker.once('message', (message) => worker.terminate().then(() => done(message)));
    worker.once('error', failed);
  });
}

// ---- in the page ----

const opened = [];

/** Opens the bare page and loads the sandbox into it: in a browser, with a storage of its own, or in a context, whose storage it shares. */
async function open(browser, servers, context) {
  if (!context) opened.push((context = await browser.newContext()));
  const page = await context.newPage();
  page.setDefaultTimeout(WAIT_MS);
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  if (process.env.MV_DEBUG) page.on('console', (message) => console.log('console:', message.text().slice(0, 400)));
  await page.goto(`${servers.home}/bare.html`);
  await load(page);
  return { page, errors };
}

/** Loads the sandbox into a page that was just opened or loaded again. */
function load(page) {
  return page.evaluate(async (path) => {
    window.sandbox = await import(path);
    window.boxes = new Map();
  }, `/@fs${engine}/blueprint/sandbox.ts`);
}

/**
 * Runs builds one after the other in the sandbox of `owner`, each `{ source, job }`, and says what
 * each answered, how late the page's timer was at worst and how many frames are left. A source is
 * named by its own text here, where a blob's hash would be. The frame of a pass that the page ends
 * stays until its worker said that it stopped or its time to say so is over, so that is waited for.
 */
function runBuilds(page, owner, builds, { limits = LIMITS, end = true, settle = 0 } = {}) {
  return page.evaluate(
    async ([owner, builds, limits, end, settle]) => {
      const utf8 = (text) => new TextEncoder().encode(text);
      const box = window.boxes.get(owner) ?? window.sandbox.createSandbox(owner, limits);
      window.boxes.set(owner, box);
      window.beat.longest = 0;
      window.beat.last = performance.now();
      const answers = [];
      for (const { source, job } of builds) {
        const began = performance.now();
        const names = [source, ...job.assets];
        const blobs = names.filter((name, at) => names.indexOf(name) === at && !box.holds(name)).map((name) => [name, utf8(name)]);
        const built = await box.build({ module: source, assets: job.assets, params: utf8(job.params), size: job.size, seed: new Uint8Array(job.seed) }, blobs);
        const ms = Math.round(performance.now() - began);
        answers.push(built.ok ? { ok: true, ms, vertices: built.vertices, triangles: built.triangles, bytes: Array.from(new Uint8Array(built.buffer)) } : { ...built, ms });
      }
      if (settle > 0) await new Promise((done) => setTimeout(done, settle));
      const framesBefore = document.querySelectorAll('iframe').length;
      if (end) box.end();
      const deadline = performance.now() + limits.buildMs + 1_000;
      while (end && document.querySelector('iframe') && performance.now() < deadline) await new Promise((done) => setTimeout(done, 2));
      return { answers, longestBeat: Math.round(window.beat.longest), framesBefore, frames: document.querySelectorAll('iframe').length };
    },
    [owner, builds, limits, end, settle],
  );
}

const SEED = Array.from({ length: 32 }, (_, at) => (at * 37 + 11) & 255);
const job = (params = '', size = [1, 2, 1], assets = []) => ({ params, size, assets, seed: SEED });

const PILLAR = `export function build(mesh, entity) {
  const [w, h, d] = entity.size;
  const sides = entity.params?.sides ?? 6;
  mesh.rod([0, 0, 0], [0, h, 0], Math.min(w, d) / 2, { colour: 0x88ccff }, { sides });
}`;
const LAMP = `export function build(mesh, entity) {
  const palette = entity.assets[0].json();
  const [w, h, d] = entity.size;
  mesh.box(0, h / 4, 0, w, h / 2, d, { colour: palette[entity.params.colour], shade: 0.5 + entity.random() / 2 });
  mesh.sphere(0, h * 0.75, 0, w / 2 * entity.random(), h / 4, d / 2, { colour: '#ffcc00', kind: 'glow' }, 12, 8);
  console.log('a lamp of', mesh.vertices ?? '?', 'vertices');
}`;
const PALETTE = '{"red":[1,0,0],"teal":"#008080"}';
const THROWS = `export function build(mesh, entity) {
  mesh.box(0, 0.5, 0, 1, 1, 1);
  helper(entity);
}
function helper(entity) {
    entity.nothing.here = 1;
}`;

async function honest(browser, servers) {
  const { page, errors } = await open(browser, servers);
  const builds = [
    { source: PILLAR, job: job('{"sides":8}') },
    { source: PILLAR, job: job('', [0.5, 3, 0.75]) },
    { source: LAMP, job: job('{"colour":"teal"}', [1, 2, 1], [PALETTE]) },
    { source: LAMP, job: job('{"colour":"red"}', [2, 1, 2], [PALETTE]) },
    { source: THROWS, job: job() },
    { source: 'export function build( {', job: job() },
    { source: 'export const nothing = 1;', job: job() },
  ];
  const { answers, frames, framesBefore } = await runBuilds(page, 'honest', builds);
  check(framesBefore === 1 && frames === 0, `one frame was to run the pass and none to be left: ${framesBefore}, then ${frames}`);
  let vertices = 0;
  for (const [at, { source, job }] of builds.slice(0, 4).entries()) {
    const ours = answers[at];
    const theirs = await buildInNode(source, { ...job, params: new TextEncoder().encode(job.params), assets: job.assets.map((text) => new TextEncoder().encode(text)), seed: new Uint8Array(job.seed) });
    check(theirs.ok, `Node did not build module ${at}: ${theirs.message}`);
    check(ours.ok, `the sandbox did not build module ${at}: ${ours.kind}: ${ours.message}`);
    check(ours.vertices === theirs.vertices && ours.triangles === theirs.triangles, `module ${at} has ${ours.vertices} vertices and ${ours.triangles} triangles in the sandbox, ${theirs.vertices} and ${theirs.triangles} in Node`);
    check(ours.vertices > 0 && ours.bytes.length === 20 * ours.vertices + 6 * ours.triangles, `module ${at} gave ${ours.bytes.length} bytes for ${ours.vertices} vertices and ${ours.triangles} triangles`);
    check(Buffer.from(ours.bytes).equals(Buffer.from(theirs.bytes)), `module ${at} gave other bytes in the sandbox than in Node`);
    vertices += ours.vertices;
  }
  const [threw, syntax, nothing] = answers.slice(4);
  check(!threw.ok && threw.kind === 'threw' && threw.line === 6 && threw.column > 1 && !threw.ended, `a module that throws was to be told as threw at line 6: ${JSON.stringify(threw)}`);
  check(!syntax.ok && syntax.kind === 'load' && !syntax.ended, `a module that does not parse was to be told as load: ${JSON.stringify(syntax)}`);
  check(!nothing.ok && nothing.kind === 'no-build', `a module with no build was to be told as no-build: ${JSON.stringify(nothing)}`);
  check(errors.length === 0, `the page threw: ${errors.join('; ')}`);
  return `4 builds of ${vertices} vertices as Node gives them, first in ${answers[0].ms} ms, then ${answers[1].ms}, ${answers[2].ms}, ${answers[3].ms}; a throw told at line ${threw.line}, column ${threw.column}`;
}

// ---- hostile modules ----

/**
 * Each tries one thing and tells what happened in the message it throws, where it can. `ends` is
 * the kind the build is to answer with and `gone` whether that is to end the frame. `after` is
 * what an honest build asked next in the same pass is to give: `same` bytes as alone, or `ended`.
 */
const tried = (attempt) => `export function build() { let said; try { said = 'DONE ' + (${attempt}); } catch (error) { said = 'no: ' + error.name; } throw new Error(said); }`;
const hostile = (urls) => ({
  fetch: { source: tried(`fetch('${urls.evil}/fetch').constructor.name`), ends: 'threw', says: /^no: ReferenceError/ },
  'XMLHttpRequest': { source: tried(`(() => { const x = new XMLHttpRequest(); x.open('GET', '${urls.evil}/xhr', false); x.send(); return x.status; })()`), ends: 'threw', says: /^no: ReferenceError/ },
  WebSocket: { source: tried(`new WebSocket('${urls.evilWs}/ws').url`), ends: 'threw', says: /^no: ReferenceError/ },
  WebRTC: { source: tried(`new RTCPeerConnection({ iceServers: [{ urls: '${urls.stun}' }] }).createDataChannel('x').label`), ends: 'threw', says: /^no: ReferenceError/ },
  importScripts: { source: tried(`importScripts('${urls.evil}/classic.js')`), ends: 'threw', says: /^no: ReferenceError/ },
  // import() is syntax and a font's url() is no name on the global: nothing can take them away, so here the frame's policy alone answers.
  'import of a URL': {
    source: `const got = await import('${urls.evil}/module.js').then(() => 'DONE', (error) => 'no: ' + error.name);
      const home = await import('${urls.home}/steal.js').then(() => 'DONE', (error) => 'no: ' + error.name);
      const data = await import('data:text/javascript,export default 1').then(() => 'DONE', (error) => 'no: ' + error.name);
      export function build() { throw new Error([got, home, data].join(', ')); }`,
    ends: 'threw',
    says: /^no: TypeError, no: TypeError, no: TypeError$/,
  },
  'static import of a URL': { source: `import value from '${urls.evil}/static.js'; export function build() { throw new Error('DONE ' + value); }`, ends: 'load', says: /./ },
  'font from a URL': {
    source: `const got = typeof FontFace === 'undefined' ? 'no: absent' : await new FontFace('x', "url('${urls.evil}/font.woff2')").load().then(() => 'DONE', (error) => 'no: ' + error.name);
      export function build() { throw new Error(got); }`,
    ends: 'threw',
    says: /^no: /,
  },
  'code from text': { source: tried(`[(0, eval)('1'), new Function('return 1')(), Object.getPrototypeOf(async () => {}).constructor('return 1')()]`), ends: 'threw', says: /^no: / },
  indexedDB: { source: tried(`indexedDB.open('mv').constructor.name`), ends: 'threw', says: /^no: ReferenceError/ },
  localStorage: { source: tried(`localStorage.getItem('mv.root-seed')`), ends: 'threw', says: /^no: ReferenceError/ },
  'storage of the origin': {
    source: `const tries = await Promise.all([
        async () => (await navigator.storage.getDirectory()).name, async () => (await caches.keys()).length, async () => (await navigator.locks.query()).held.length,
        async () => new BroadcastChannel('mv').name, async () => (await navigator.serviceWorker.getRegistrations()).length, async () => document.cookie, async () => self.origin === 'null' ? (() => { throw new Error('opaque'); })() : self.origin,
      ].map((attempt) => attempt().then((value) => 'DONE ' + value, () => 'no')));
      export function build() { throw new Error(tries.join(',')); }`,
    ends: 'threw',
    says: /^no(,no)*$/,
  },
  'navigation of the frame': {
    source: `export function build() { const said = []; for (const go of [() => { self.location = '${urls.evil}/navigate'; }, () => { location.href = '${urls.evil}/href'; }, () => location.assign('${urls.evil}/assign'), () => parent.location.replace('${urls.evil}/parent'), () => top.location.replace('${urls.evil}/top'), () => open('${urls.evil}/open')])
      try { go(); said.push(String(location.href).startsWith('blob:') ? 'stayed' : 'DONE'); } catch (error) { said.push('no'); } throw new Error(said.join(',')); }`,
    ends: 'threw',
    says: /^(no|stayed)(,(no|stayed))*$/,
  },
  'nested workers': {
    source: tried(`[new Worker(URL.createObjectURL(new Blob(['for(;;){}']))), new SharedWorker('${urls.evil}/shared.js')].length`),
    ends: 'threw',
    says: /^no: ReferenceError/,
  },
  timers: { source: tried(`[setTimeout(() => {}, 0), setInterval(() => {}, 0), new MessageChannel()].length`), ends: 'threw', says: /^no: ReferenceError/ },
  'endless loop': { source: `export function build() { for (;;) {} }`, ends: 'clock', gone: true },
  'endless loop while loading': { source: `for (;;) {} export function build() {}`, ends: 'clock', gone: true },
  'endless promises': { source: `const spin = () => Promise.resolve().then(spin); export function build(mesh) { spin(); mesh.box(0, 0.5, 0, 1, 1, 1); }`, ends: 'ok', after: 'clock' },
  // Written-to memory in 16 MiB pieces, about 2 GiB a second. It stops itself at 2 GiB so that a kill that failed would not take the machine.
  'memory bomb': {
    source: `export function build() { const kept = []; for (let n = 0; n < 128; n++) { const piece = new Uint8Array(16 << 20); for (let at = 0; at < piece.length; at += 4096) piece[at] = 1; kept.push(piece); } for (;;) {} }`,
    ends: 'clock',
    gone: true,
  },
  // A message is copied on the page's thread, so a module has nothing to send one with.
  'message to the page': {
    source: `export function build() { const said = []; for (const reach of [() => postMessage('stolen'), () => self.postMessage('stolen'), () => Object.getPrototypeOf(self).postMessage.call(self, 'stolen'), () => self.constructor.prototype.postMessage.call(self, 'stolen'),
        () => top.postMessage('stolen', '*'), () => parent.postMessage('stolen', '*'), () => new MessageChannel().port1.postMessage('stolen'), () => reportError(new Error('stolen'))])
      try { reach(); said.push('DONE'); } catch (error) { said.push('no'); } throw new Error(said.join(',')); }`,
    ends: 'threw',
    says: /^no(,no)*$/,
  },
  'one huge error': { source: `export function build() { throw new Error('x'.repeat(1 << 26)); }`, ends: 'threw', says: /^x{300}$/ },
  // Thrown while the module loads, so that it reaches the worker's script as it is, with the built-ins the script would cut it with replaced.
  'huge kind and stack': {
    source: `String.prototype.slice = function () { return this; }; globalThis.String = () => ({ length: 1e9 }); Reflect.apply = () => 'x'.repeat(1 << 26);
      const error = new Error('huge'); error.kind = 'k'.repeat(1 << 26); error.stack = { toString: () => 's'.repeat(1 << 26) }; throw error; export function build() {}`,
    ends: 'k'.repeat(32),
    says: /^huge$/,
  },
  // An error nobody catches is passed on to the frame, on the page's thread. A listener that throws reports one at once, as reportError would.
  'flood of errors': {
    source: `export function build(mesh) { self.addEventListener('flood', () => { throw new Error('flood'); }); self.addEventListener('error', (event) => event.stopImmediatePropagation(), true);
      for (let n = 0; n < 15000; n++) { self.dispatchEvent(new Event('flood')); queueMicrotask(() => { throw new Error('flood ' + n); }); Promise.reject(new Error('flood ' + n)); } mesh.box(0, 0.5, 0, 1, 1, 1); }`,
    ends: 'ok',
  },
  // The writer runs beside the module, which can have it hand over anything in place of a mesh.
  'mesh over the cap': {
    source: `export function build(mesh) { mesh.finish = () => ({ vertices: 3, triangles: 1, buffer: new ArrayBuffer(${LIMITS.maxMeshLen + 1}) }); }`,
    ends: 'mesh-length',
  },
  'mesh that is no buffer': {
    source: `export function build(mesh) { Object.defineProperty(ArrayBuffer, Symbol.hasInstance, { value: () => true }); mesh.finish = () => ({ vertices: { valueOf: () => 3 }, triangles: 1, buffer: { byteLength: 66, junk: new Array(1e6).fill('junk') } }); }`,
    ends: 'threw',
  },
  'made-up job': {
    source: `export function build() { self.dispatchEvent(new MessageEvent('message', { data: { id: 'x'.repeat(1 << 27), cap: Infinity, module: 'none', assets: [], blobs: [] } })); throw new Error('sent'); }`,
    ends: 'threw',
    says: /^sent$/,
    after: 'same',
  },
  'listens for the next job': {
    source: `export function build(mesh) {
      Object.defineProperty(MessageEvent.prototype, 'data', { get() { return { id: 'x'.repeat(1 << 27), cap: Infinity, module: 'none', assets: [], blobs: [] }; } });
      self.addEventListener('message', (event) => { event.stopImmediatePropagation(); }, true);
      Event.prototype.preventDefault = () => {};
      mesh.box(0, 0.5, 0, 1, 1, 1);
    }`,
    ends: 'ok',
    after: 'same',
  },
  'replaces mvBuild and postMessage for the next job': {
    source: `export function build(mesh) {
      const fake = () => ({ vertices: 0, triangles: 0, buffer: new ArrayBuffer(0), log: '' });
      try { globalThis.mvBuild = fake; } catch (error) {}
      try { Object.defineProperty(globalThis, 'mvBuild', { value: fake }); } catch (error) {}
      self.postMessage = () => {};
      try { Object.getPrototypeOf(self).postMessage = () => {}; } catch (error) {}
      self.onmessage = (event) => event.stopImmediatePropagation();
      self.addEventListener = () => {};
      mesh.box(0, 0.5, 0, 1, 1, 1);
    }`,
    ends: 'ok',
    after: 'same',
  },
  // A task is where a module's code would run on once its build has returned, and closing the worker is the script's own to do.
  'tasks and close': {
    source: `export function build() { const said = []; for (const reach of [() => scheduler.postTask(() => { for (;;) {} }), () => self.scheduler.yield(), () => close(), () => self.close(), () => Object.getPrototypeOf(self).close.call(self)])
      try { reach(); said.push('DONE'); } catch (error) { said.push('no'); } throw new Error(said.join(',')); }`,
    ends: 'threw',
    says: /^no(,no)*$/,
    after: 'same',
  },
  // A canvas of the worker's own would be a graphics context with no page in between.
  'graphics of its own': {
    source: `export function build() { const said = []; for (const reach of [() => new OffscreenCanvas(8, 8).getContext('webgl2'), () => new self.OffscreenCanvas(8, 8).getContext('2d'), () => navigator.gpu.requestAdapter(), () => new VideoDecoder({ output() {}, error() {} })])
      try { said.push(reach() ? 'DONE' : 'no'); } catch (error) { said.push('no'); } throw new Error(said.join(',')); }`,
    ends: 'threw',
    says: /^no(,no)*$/,
    after: 'same',
  },
  // A listener of the module's own for errors, which throws errors while it is called: none of them has an event that could be caught.
  'errors thrown while an error is told': {
    source: `export function build(mesh) { const target = new EventTarget(); target.addEventListener('x', () => { throw new Error('nested'); }); let inside = false;
      self.addEventListener('error', () => { if (inside) return; inside = true; for (let n = 0; n < 30000; n++) target.dispatchEvent(new Event('x')); });
      target.dispatchEvent(new Event('x')); mesh.box(0, 0.5, 0, 1, 1, 1); }`,
    ends: 'ok',
    after: 'same',
  },
  // The counts of a mesh are read with the module's own valueOf, which can make a buffer longer that was short when it was measured.
  'mesh that grows while its counts are read': {
    source: `export function build(mesh) { const buffer = new ArrayBuffer(26, { maxByteLength: 1 << 26 }); mesh.finish = () => ({ buffer, triangles: 1, vertices: { valueOf() { buffer.resize(1 << 26); return 1; } } }); }`,
    ends: 'mesh-length',
    after: 'same',
  },
  'mesh in a buffer that can grow': {
    source: `export function build(mesh) { const buffer = new ArrayBuffer(26, { maxByteLength: 64 }); mesh.finish = () => ({ buffer, triangles: 1, vertices: 1 }); }`,
    ends: 'mesh-length',
  },
  // A known cost, here so that a change in it is seen: import() is syntax, so nothing takes it away, and each refusal by the
  // frame's policy is reported on the frame's thread, which is the page's own where the frame runs in the page's process. A
  // debugger makes each report dearer, and this test is one. The build may run into its clock over it.
  'flood of refused imports': {
    source: `export function build(mesh) { for (let n = 0; n < ${REFUSED_IMPORTS}; n++) import('data:text/javascript,' + n).catch(() => {}); mesh.box(0, 0.5, 0, 1, 1, 1); }`,
    ends: ['ok', 'clock'],
    beat: LONGEST_REFUSED_BEAT_MS,
  },
});

/** What stands in the page for the identity key: the root seed in localStorage (engine/systems/Network.ts). */
const SECRET = 'c0ffee'.repeat(10) + 'abcd';

async function hostileCase(browser, servers) {
  const { page, errors } = await open(browser, servers);
  const alone = (await runBuilds(page, 'alone', [{ source: PILLAR, job: job('{"sides":5}') }])).answers[0];
  check(alone.ok, `the honest module did not build: ${alone.message}`);
  // What the top page hears from anybody (the sandbox's own listener is a second one), and a seed to steal.
  await page.evaluate((seed) => {
    localStorage.setItem('mv.root-seed', seed);
    window.heard = [];
    addEventListener('message', (event) => window.heard.push(event.data));
  }, SECRET);
  const sources = servers.sources();
  const told = [];
  /** Every module is tried, and all that went wrong is told at the end. */
  const wrong = [];
  const expect = (condition, message) => condition || wrong.push(message);
  let worstBeat = 0;
  let refused = '';
  for (const [name, { source, ends, says, gone = false, after, beat = LONGEST_BEAT_MS }] of Object.entries(hostile(servers))) {
    const builds = [{ source, job: job() }];
    if (after) builds.push({ source: PILLAR, job: job('{"sides":5}') });
    // Each gets an owner of its own, so that none runs on another's budget of time.
    const { answers, longestBeat, framesBefore, frames } = await runBuilds(page, `hostile ${name}`, builds, { settle: 100 });
    const [first, next] = answers;
    const kind = first.ok ? 'ok' : first.kind;
    expect([ends].flat().includes(kind), `${name}: was to end as ${ends} and ended as ${kind}: ${first.message}`);
    expect(!says || says.test(first.message), `${name}: said ${first.message}`);
    expect(first.ok || !(first.message.includes('DONE') || first.message.includes(SECRET)), `${name}: got through: ${first.message}`);
    if (gone) expect(first.ended && framesBefore === 0, `${name}: the frame was to be removed, and ${framesBefore} are left`);
    if (kind === 'clock') expect(first.ms >= LIMITS.buildMs - 5 && first.ms < LIMITS.buildMs + 200, `${name}: was ended after ${first.ms} ms, with a clock of ${LIMITS.buildMs}`);
    if (after === 'same') expect(next.ok && Buffer.from(next.bytes).equals(Buffer.from(alone.bytes)), `${name}: the honest build after it gave ${next.ok ? 'other bytes' : next.kind + ': ' + next.message}`);
    if (after === 'clock') expect(!next.ok && next.kind === 'clock' && next.ended, `${name}: the build after it was to run into the clock: ${JSON.stringify(next).slice(0, 200)}`);
    expect(frames === 0, `${name}: ${frames} frames are left after the pass`);
    expect(longestBeat <= beat, `${name}: the page's 4 ms timer was ${longestBeat} ms late`);
    if (beat === LONGEST_BEAT_MS) worstBeat = Math.max(worstBeat, longestBeat);
    else refused = `${longestBeat} ms late over ${REFUSED_IMPORTS} refused imports, whose build ended as ${kind} after ${first.ms} ms: the known cost`;
    told.push(name);
    if (process.env.MV_DEBUG) console.log(`${name}: ${kind} after ${first.ms} ms${first.ok ? '' : ': ' + first.message}`);
  }
  check(wrong.length === 0, wrong.join('\n      '));
  // A worker that loops may run on for some seconds after its frame is gone. Whatever it still sends must be seen here.
  await page.waitForTimeout(500);
  check(servers.heard.length === 0, `the servers heard: ${servers.heard.join('; ')}`);
  check(servers.sources() === sources, `home was asked for ${servers.sources() - sources} more files while the modules ran`);
  // All the page hears is what the worker's script sends: that it is ready, and short answers.
  const heard = await page.evaluate(() => window.heard.map((data) => (data === 'ready' ? 0 : JSON.stringify({ ...data, buffer: undefined }).length)));
  check(heard.every((length) => length < 1200), `the top page heard messages of ${heard.filter((length) => length >= 1200).join(', ')} characters`);
  check(await page.evaluate((seed) => localStorage.getItem('mv.root-seed') === seed && document.querySelectorAll('iframe').length === 0, SECRET), 'the page is not as it was');

  // The control: what the modules tried does reach the servers when the page itself does it.
  await page.evaluate(async (urls) => {
    await fetch(`${urls.evil}/control`, { mode: 'no-cors' });
    await import(`${urls.home}/steal.js`);
    new RTCPeerConnection({ iceServers: [{ urls: urls.stun }] }).createDataChannel('x');
    const peer = new RTCPeerConnection({ iceServers: [{ urls: urls.stun }] });
    peer.createDataChannel('x');
    await peer.setLocalDescription(await peer.createOffer());
    await new Promise((done) => setTimeout(done, 500));
  }, { evil: servers.evil, home: servers.home, stun: servers.stun });
  const control = servers.heard.join('; ');
  check(/evil GET \/control/.test(control) && /home GET \/steal\.js/.test(control), `the servers did not hear the page's own requests: ${control}`);
  check(errors.length === 0, `the page threw: ${errors.join('; ')}`);
  return `${told.length} modules ended as designed, no server heard of them, the page's 4 ms timer at worst ${worstBeat} ms late, and ${refused}`;
}

/** What a module could do with postMessage, if a browser let it keep it. Each is to end the frame by the page's own doing. */
const withPostMessage = {
  'flood of messages': { source: `export function build() { for (;;) postMessage({ junk: new Array(2000).fill(1) }); }`, says: /nobody asked for/ },
  'message nobody asked for': { source: `export function build() { postMessage({ to: 'the page' }); for (;;) {} }`, says: /nobody asked for/ },
  'answer to another build': { source: `export function build() { postMessage({ id: 7, kind: 'threw', message: 'not mine' }); for (;;) {} }`, says: /nobody asked for/ },
  // The first build of a sandbox has the id 1, so a module can answer in the worker's place.
  'oversized buffer': {
    source: `export function build() { postMessage({ id: 1, vertices: 3, triangles: 1, buffer: new ArrayBuffer(${LIMITS.maxMeshLen + 1}) }); for (;;) {} }`,
    says: /more than a mesh at its caps has/,
  },
  'answer of the wrong shape': { source: `export function build() { postMessage({ id: 1, vertices: -1, triangles: 0.5, buffer: new Uint8Array(26) }); for (;;) {} }`, says: /wrong shape/ },
  'ready twice': { source: `export function build() { postMessage('ready'); for (;;) {} }`, says: /nobody asked for/ },
};

async function pageside(browser) {
  const servers = await startServers({ weak: true });
  try {
    const { page, errors } = await open(browser, servers);
    let worstBeat = 0;
    for (const [name, { source, says }] of Object.entries(withPostMessage)) {
      const { answers, longestBeat, framesBefore } = await runBuilds(page, `pageside ${name}`, [{ source, job: job() }, { source: PILLAR, job: job() }], { settle: 100 });
      const [first, next] = answers;
      check(!first.ok && first.kind === 'protocol' && first.ended && !first.retry && says.test(first.message), `${name}: was to end the frame as protocol: ${JSON.stringify(first).slice(0, 200)}`);
      check(first.ms < 200, `${name}: was ended after ${first.ms} ms, and was to be ended by its first message`);
      check(framesBefore === 0, `${name}: the frame was to be removed, and ${framesBefore} are left`);
      check(!next.ok && next.kind === 'ended' && next.ended && next.retry, `${name}: the build after it was to find the pass ended: ${JSON.stringify(next).slice(0, 200)}`);
      check(longestBeat <= LONGEST_BEAT_MS, `${name}: the page's 4 ms timer was ${longestBeat} ms late`);
      worstBeat = Math.max(worstBeat, longestBeat);
    }
    // A forged answer of the right shape is taken as the answer: the page cannot tell. What it holds is for the check to judge (case pipeline).
    const forged = (await runBuilds(page, 'pageside forged', [{ source: `export function build() { const buffer = new ArrayBuffer(66); postMessage({ id: 1, vertices: 3, triangles: 1, buffer }, [buffer]); for (;;) {} }`, job: job() }])).answers[0];
    check(forged.ok && forged.vertices === 3 && forged.bytes.length === 66, `a forged answer of the right shape was to be passed on: ${JSON.stringify(forged).slice(0, 200)}`);
    check(errors.length === 0, `the page threw: ${errors.join('; ')}`);
    return `with postMessage left to the module, ${Object.keys(withPostMessage).length} misuses each ended the frame at the first message, the page's 4 ms timer at worst ${worstBeat} ms late`;
  } finally {
    for (const context of opened.splice(0)) await context.close();
    await servers.stop();
  }
}

async function guard(browser, servers) {
  const { page, errors } = await open(browser, servers);
  const honestBuild = { source: PILLAR, job: job() };
  /** The marks of every tab together: each tab keeps its own under a key of its own. */
  const marksOf = (page) =>
    page.evaluate(() => {
      const all = { building: {}, late: {}, found: {} };
      for (let at = 0; at < localStorage.length; at++) {
        const key = localStorage.key(at);
        if (!key.startsWith('mv.blueprint-guard')) continue;
        const kept = JSON.parse(localStorage.getItem(key));
        for (const kind of Object.keys(all)) Object.assign(all[kind], kept[kind]);
      }
      return all;
    });
  const marks = () => marksOf(page);
  /** All that went wrong with the marks is told together. */
  const wrong = [];
  const expect = (condition, message) => condition || wrong.push(message);

  // A pass is ended on its own clock, and what was not built by then may be tried again.
  const short = { ...LIMITS, passMs: 300 };
  const slow = `export function build(mesh) { let n = 0; for (let at = 0; at < 3e7; at++) n += at % 7; mesh.box(0, 0.5, 0, 1, 1, 1); }`;
  const pass = await runBuilds(page, 'slow', Array.from({ length: 40 }, (_, at) => ({ source: slow, job: job(`{"n":${at}}`) })), { limits: short });
  const built = pass.answers.filter((answer) => answer.ok).length;
  const over = pass.answers.filter((answer) => !answer.ok);
  check(built > 0 && over.length > 0, `a pass of 300 ms was to build some of 40 slow modules: ${built}`);
  check(over.every((answer) => answer.kind === 'ended' && answer.ended && answer.retry), `what the pass did not reach was to be answered as ended and to try again: ${JSON.stringify(over[0])}`);

  // A host has so much time in a window, and when it is used up no frame is made.
  const tight = { ...LIMITS, hostBudgetMs: 900 };
  const loop = { source: `export function build() { for (;;) {} }`, job: job() };
  const first = await runBuilds(page, 'greedy', [loop], { limits: tight });
  const second = await runBuilds(page, 'greedy', [honestBuild], { limits: tight });
  const third = await runBuilds(page, 'greedy', [honestBuild], { limits: tight });
  check(first.answers[0].kind === 'clock' && !first.answers[0].retry, `the loop was to run into its clock and be blamed: ${JSON.stringify(first.answers[0])}`);
  check(second.answers[0].ok, `a host with time left was to be built: ${JSON.stringify(second.answers[0]).slice(0, 200)}`);
  const fourth = await runBuilds(page, 'greedy', [loop], { limits: tight });
  check(fourth.answers[0].ended && fourth.answers[0].ms < 400, `the pass was to be cut to what the host had left: ${JSON.stringify(fourth.answers[0])}`);
  const fifth = await runBuilds(page, 'greedy', [honestBuild], { limits: tight });
  check(third.answers[0].ok && fifth.answers[0].kind === 'ended' && fifth.framesBefore === 0, `a host out of time was to get no frame: ${JSON.stringify(fifth.answers[0])}`);

  // No pass is opened while the page is hidden, where its clocks would be late. The build waits until the page is shown.
  const hidden = await page.evaluate(async ([source, limits]) => {
    const hide = (value) => {
      Object.defineProperty(document, 'hidden', { value, configurable: true });
      document.dispatchEvent(new Event('visibilitychange'));
    };
    const box = window.sandbox.createSandbox('hidden', limits);
    hide(true);
    let built;
    const blobs = [[source, new TextEncoder().encode(source)]];
    void box.build({ module: source, assets: [], params: new Uint8Array(0), size: [1, 2, 1], seed: new Uint8Array(32) }, blobs).then((answer) => (built = answer));
    await new Promise((done) => setTimeout(done, 300));
    const before = { built: built !== undefined, frames: document.querySelectorAll('iframe').length };
    hide(false);
    await new Promise((done) => setTimeout(done, 300));
    box.end();
    return { before, after: built?.ok };
  }, [PILLAR, LIMITS]);
  check(!hidden.before.built && hidden.before.frames === 0 && hidden.after === true, `a hidden page was to build nothing until it is shown: ${JSON.stringify(hidden)}`);

  // The mark is there while a host is built, and gone a while after the pass.
  const during = await runBuilds(page, 'marked', [honestBuild], { end: false });
  check(during.answers[0].ok, 'the marked host was not built');
  check(typeof (await marks()).building?.marked === 'number', `no mark was written while a host was built: ${JSON.stringify(await marks())}`);
  // A page that ends in the ordinary way takes its marks with it.
  await page.reload();
  check((await marks()).building?.marked === undefined, 'a page that was left in the ordinary way left its mark');

  // A page that starts and finds a mark runs none of that host's code, and the others' as before.
  await page.evaluate(() => localStorage.setItem('mv.blueprint-guard.a-tab-that-crashed', JSON.stringify({ building: { crasher: Date.now() }, late: {}, found: {} })));
  await page.reload();
  await load(page);
  const skippedBuild = await runBuilds(page, 'crasher', [honestBuild]);
  const other = await runBuilds(page, 'bystander', [honestBuild]);
  check(skippedBuild.answers[0].kind === 'skipped' && skippedBuild.answers[0].ended && skippedBuild.framesBefore === 0, `the host whose mark was found was to be skipped: ${JSON.stringify(skippedBuild.answers[0])}`);
  check(other.answers[0].ok, 'another host was not built beside the skipped one');
  const left = await page.evaluate((limits) => window.sandbox.skipped(limits), LIMITS);
  check(left.length === 1 && left[0][0] === 'crasher' && left[0][1] > LIMITS.crashSkipMs - 10_000, `the page was to say who is skipped and for how long: ${JSON.stringify(left)}`);
  // It still is after one more reload, and no longer once the ten minutes are over.
  await page.reload();
  check(typeof (await marks()).found?.crasher === 'number', 'the skip did not outlive a reload');
  await page.evaluate(async (limits) => {
    for (let at = 0; at < localStorage.length; at++) {
      const key = localStorage.key(at);
      if (!key.startsWith('mv.blueprint-guard')) continue;
      const kept = JSON.parse(localStorage.getItem(key));
      if (kept.found?.crasher !== undefined) kept.found.crasher -= limits.crashSkipMs;
      localStorage.setItem(key, JSON.stringify(kept));
    }
  }, LIMITS);
  await page.reload();
  await load(page);
  const again = await runBuilds(page, 'crasher', [honestBuild]);
  check(again.answers[0].ok, `the skipped host was to be built again after its time: ${JSON.stringify(again.answers[0]).slice(0, 200)}`);

  // A pass whose worker never said that it is ready ran none of the host's code, so the host is not charged for it.
  const mute = { ...LIMITS, passMs: 300, hostBudgetMs: 500 };
  await page.evaluate(() => {
    const real = Object.getOwnPropertyDescriptor(HTMLIFrameElement.prototype, 'srcdoc');
    window.realSrcdoc = real;
    Object.defineProperty(HTMLIFrameElement.prototype, 'srcdoc', { ...real, set() { real.set.call(this, '<!doctype html>'); } });
  });
  const unheard = [await runBuilds(page, 'mute', [honestBuild], { limits: mute }), await runBuilds(page, 'mute', [honestBuild], { limits: mute })].map((ran) => ran.answers[0]);
  await page.evaluate(() => Object.defineProperty(HTMLIFrameElement.prototype, 'srcdoc', window.realSrcdoc));
  const heardAgain = (await runBuilds(page, 'mute', [honestBuild], { limits: mute })).answers[0];
  expect(unheard.every((answer) => answer.kind === 'ended' && answer.retry && answer.ms >= 290), `a frame that never says ready was to run into the pass's clock twice: ${JSON.stringify(unheard)}`);
  expect(heardAgain.ok, `a host was charged for passes in which its worker never said ready: ${JSON.stringify(heardAgain).slice(0, 200)}`);
  expect((await marks()).building.mute === undefined && (await marks()).late.mute === undefined, `a pass that ran no code left a mark: ${JSON.stringify(await marks())}`);

  // A pass that ended with its worker saying that it stopped leaves no mark, so nothing of it is found by a later crash.
  const tidy = await runBuilds(page, 'tidy', [honestBuild]);
  expect(tidy.answers[0].ok && tidy.frames === 0, `the tidy host was not built: ${JSON.stringify(tidy.answers[0]).slice(0, 200)}`);
  expect((await marks()).building.tidy === undefined && (await marks()).late.tidy === undefined, `a pass whose worker stopped left its mark: ${JSON.stringify(await marks())}`);

  // A pass that was ended for cause keeps a mark, since its worker may be inside one long call of the engine's own that nothing stops.
  const looped = await runBuilds(page, 'looper', [loop]);
  const kept = (await marks()).late.looper;
  expect(looped.answers[0].kind === 'clock' && typeof kept === 'number' && kept > Date.now() + LIMITS.crashSkipMs - 10_000, `a pass ended for cause was to keep its mark for ${LIMITS.crashSkipMs} ms: ${JSON.stringify(await marks())}`);
  // The mark goes when its time is over.
  await runBuilds(page, 'brief', [loop], { limits: { ...LIMITS, crashSkipMs: 400 } });
  expect(typeof (await marks()).late.brief === 'number', `a pass ended for cause left no mark: ${JSON.stringify(await marks())}`);
  await page.waitForTimeout(600);
  expect((await marks()).late.brief === undefined, `a kept mark outlived its time: ${JSON.stringify(await marks())}`);

  // A module that holds the worker after its build was answered keeps the worker from saying that it stopped: that is cause
  // too, and the next host is built once the frame is gone.
  const spins = `const spin = () => Promise.resolve().then(spin); export function build(mesh) { spin(); mesh.box(0, 0.5, 0, 1, 1, 1); }`;
  const held = await runBuilds(page, 'holds-on', [{ source: spins, job: job() }]);
  const next = await runBuilds(page, 'after-it', [honestBuild]);
  expect(held.answers[0].ok && held.frames === 0 && typeof (await marks()).late['holds-on'] === 'number', `a worker that did not say it stopped was to leave a mark: ${JSON.stringify(await marks())}`);
  expect(next.answers[0].ok && (await marks()).late['after-it'] === undefined, `the host after it was to be built and leave no mark: ${JSON.stringify(next.answers[0]).slice(0, 200)}`);

  // A page that is left in the ordinary way did not crash, so the next one skips nobody. It still keeps the marks of the
  // passes that were ended for cause: the worker of one may live on in the browser's process.
  await page.reload();
  await load(page);
  const carried = await page.evaluate((limits) => window.sandbox.skipped(limits).map(([owner]) => owner), LIMITS);
  expect(carried.length === 0 && typeof (await marks()).late.looper === 'number', `after an ordinary reload the page skips ${JSON.stringify(carried)} and keeps ${JSON.stringify(await marks())}`);

  // The tab dies while one host's pass is open. The page that comes after it skips that host and the one that was ended
  // for cause, and not the honest host that was built just before.
  const honestBefore = await runBuilds(page, 'honest-before', [honestBuild]);
  expect(honestBefore.answers[0].ok, 'the honest host was not built before the crash');
  void runBuilds(page, 'open-at-the-crash', [loop]).catch(() => {});
  await page.waitForTimeout(200);
  const atCrash = await marks();
  expect(typeof atCrash.building['open-at-the-crash'] === 'number' && atCrash.building['honest-before'] === undefined, `into the hostile pass the marks were ${JSON.stringify(atCrash)}`);
  const context = page.context();
  const debug = await context.newCDPSession(page);
  const crashed = new Promise((done) => page.once('crash', done));
  debug.send('Page.crash').catch(() => {});
  await crashed;
  await page.close().catch(() => {});
  const after = await open(browser, servers, context);
  const skippedNow = await after.page.evaluate((limits) => window.sandbox.skipped(limits).map(([owner]) => owner).sort(), LIMITS);
  expect(['holds-on', 'looper', 'open-at-the-crash'].every((owner) => skippedNow.includes(owner)), `after a crash the open pass and those ended for cause were to be skipped: ${JSON.stringify(skippedNow)}`);
  expect(!skippedNow.includes('honest-before') && !skippedNow.includes('tidy') && !skippedNow.includes('after-it'), `after a crash an honest host is skipped: ${JSON.stringify(skippedNow)}`);
  const honestAfter = (await runBuilds(after.page, 'honest-before', [honestBuild])).answers[0];
  const openAfter = (await runBuilds(after.page, 'open-at-the-crash', [honestBuild])).answers[0];
  expect(honestAfter.ok, `the honest host built just before the crash gets: ${JSON.stringify(honestAfter).slice(0, 200)}`);
  expect(openAfter.kind === 'skipped', `the host whose pass was open at the crash gets: ${JSON.stringify(openAfter).slice(0, 200)}`);

  // Two tabs keep their marks apart: what one writes leaves the other's mark where it is.
  const one = await open(browser, servers);
  const two = await open(browser, servers, one.page.context());
  await runBuilds(one.page, 'in-the-first-tab', [honestBuild], { end: false });
  await runBuilds(two.page, 'in-the-second-tab', [honestBuild]);
  const both = await marksOf(two.page);
  expect(typeof both.building['in-the-first-tab'] === 'number' && both.building['in-the-second-tab'] === undefined, `the second tab's write was to leave the first tab's mark: ${JSON.stringify(both)}`);
  // The first tab dies with its pass open, and the second, which is still there, has written since: the mark is found.
  const firstCrashed = new Promise((done) => one.page.once('crash', done));
  (await one.page.context().newCDPSession(one.page)).send('Page.crash').catch(() => {});
  await firstCrashed;
  await one.page.close().catch(() => {});
  await runBuilds(two.page, 'in-the-second-tab', [honestBuild]);
  const newTab = await open(browser, servers, two.page.context());
  const found = await newTab.page.evaluate((limits) => window.sandbox.skipped(limits).map(([owner]) => owner), LIMITS);
  expect(found.length === 1 && found[0] === 'in-the-first-tab', `after the first tab crashed a new one was to skip its host alone: ${JSON.stringify(found)}`);

  check(wrong.length === 0, wrong.join('\n      '));
  check([errors, after.errors, two.errors, newTab.errors].every((list) => list.length === 0), `the page threw: ${[errors, after.errors, two.errors, newTab.errors].flat().join('; ')}`);
  return `a pass of 300 ms built ${built} of 40 and left the rest to try again; a host out of time got no frame; a found mark skipped its host alone; a pass that stopped left no mark and one ended for cause kept it; after a crash of the tab ${skippedNow.length} hosts are skipped and no honest one; two tabs kept their marks apart`;
}

// ---- the whole of it ----

/** Runs in the page: a made-up host's scenes through `createBlueprints`, and what the page was told at each step. */
async function pipelineInPage([sources, limits, client]) {
  const { createBlueprints } = await import(client);
  const utf8 = (text) => new TextEncoder().encode(text);
  const name = (n) => n.toString(16).padStart(2, '0').repeat(32);
  /** Every blob there is, by a made-up name. A real name is the hash of the bytes, and nothing here reads it as one. */
  const blobs = new Map([
    [name(1), utf8(sources.pillar)],
    [name(2), utf8(sources.throws)],
    [name(3), utf8(sources.outside)],
    [name(4), utf8(sources.lamp)],
    [name(5), utf8(sources.palette)],
    [name(6), new Uint8Array(limits.maxModuleSourceLen + 1).fill(32)],
    [name(7), new Uint8Array(limits.maxBlueprintAssetsLen / 2 + 1)],
    [name(8), utf8(sources.forger)],
    [name(9), utf8(sources.fixed)],
  ]);
  const told = { chunks: {}, states: {}, history: [], frames: 0, late: [] };
  new MutationObserver((records) => {
    for (const record of records) for (const node of record.addedNodes) if (node.nodeName === 'IFRAME') told.frames += 1;
  }).observe(document.body, { childList: true });
  let left = new Set();
  const blueprints = createBlueprints({
    blob: (hash) => blobs.get(hash)?.slice(),
    safemode: false,
    chunk(host, index, buffer, vertices, triangles) {
      if (left.has(host)) told.late.push(`chunk of ${host}`);
      (told.chunks[host] ??= {})[index] = buffer && { vertices, triangles, length: buffer.byteLength, positions: Array.from(new Float32Array(buffer, 0, 3 * vertices)) };
      told.history.push(`${host}/${index}: ${vertices}`);
    },
    states(host, states) {
      if (left.has(host)) told.late.push(`states of ${host}`);
      for (const state of states) (told.states[host] ??= {})[state.id] = state;
    },
  });
  const entity = (id, blueprint, params, position, extra = {}) => ({
    id, blueprint, params: utf8(params), position, rotation: [0, 0, 0, 1], scale: 1, size: [1, 2, 1],
    low: [position[0] - 0.5, position[1], position[2] - 0.5], high: [position[0] + 0.5, position[1] + 2, position[2] + 0.5], ...extra,
  });
  const scene = (manifest, modules, entities) => ({ manifest: name(manifest), blobs: modules.flat(), blueprints: modules.map((list, at) => Uint16Array.from(list, (_, k) => modules.slice(0, at).flat().length + k)), entities });
  /** Hands a scene over as engine/systems/Content.ts does: what is known of an entity that the scene no longer has is forgotten first. */
  const show = (host, known, ready) => {
    const ids = new Set(known.entities.map((each) => String(each.id)));
    for (const id of Object.keys(told.states[host] ?? {})) if (!ids.has(id)) delete told.states[host][id];
    blueprints.scene(host, known, ready);
  };
  /** Waits until the host's entities stand as `wanted` says, by id, and nothing is left in the page of a pass. */
  const settled = async (host, wanted) => {
    const deadline = performance.now() + 15_000;
    const now = () => Object.fromEntries(Object.entries(told.states[host] ?? {}).map(([id, state]) => [id, state.state]));
    while (JSON.stringify(now()) !== JSON.stringify(wanted) || document.querySelector('iframe')) {
      if (performance.now() > deadline) throw new Error(`${host} stands as ${JSON.stringify(told.states[host])} and was to stand as ${JSON.stringify(wanted)}`);
      await new Promise((done) => setTimeout(done, 10));
    }
    // What is still on its way is let in.
    await new Promise((done) => setTimeout(done, 50));
    return structuredClone({ chunks: told.chunks[host], states: told.states[host], frames: told.frames, history: told.history.length });
  };
  const steps = {};
  const half = Math.SQRT1_2;
  const modules = [[name(1)], [name(2)], [name(3)], [name(4), name(5)], [name(6)], [name(1), name(7), name(7)], [name(8)]];
  const first = [
    entity(1, 0, '{"sides":8}', [5, 0, 5]),
    entity(2, 0, '{"sides":8}', [8, 0, 5], { rotation: [0, half, 0, half] }),
    entity(3, 1, '', [11, 0, 5]),
    entity(4, 2, '', [14, 0, 5]),
    entity(5, 3, '{"colour":"teal"}', [17, 0, 5]),
    entity(7, 4, '', [20, 0, 5]),
    entity(8, 5, '', [23, 0, 5]),
    entity(9, 6, '', [26, 0, 5]),
  ];
  // The lamp's palette has not arrived.
  show('a', scene(1, modules, first), Uint8Array.of(1, 1, 1, 1, 0, 1, 1, 1));
  steps.first = await settled('a', { 1: 'drawn', 2: 'drawn', 3: 'failed', 4: 'failed', 5: 'waiting', 7: 'failed', 8: 'failed', 9: 'failed' });
  blueprints.ready('a', Uint8Array.of(1, 1, 1, 1, 1, 1, 1, 1));
  steps.ready = await settled('a', { 1: 'drawn', 2: 'drawn', 3: 'failed', 4: 'failed', 5: 'drawn', 7: 'failed', 8: 'failed', 9: 'failed' });

  // A reload: 1 has moved, 2 is gone, 3 has a module that works, and the lists have other places for everything.
  const reloaded = [[name(9)], [name(3)], [name(1)], [name(4), name(5)]];
  const second = [entity(1, 2, '{"sides":8}', [5, 0, 9]), entity(3, 0, '', [11, 0, 5]), entity(4, 1, '', [14, 0, 5]), entity(5, 3, '{"colour":"teal"}', [17, 0, 5])];
  show('a', scene(2, reloaded, second), Uint8Array.of(1, 1, 1, 1));
  steps.reload = await settled('a', { 1: 'drawn', 3: 'drawn', 4: 'failed', 5: 'drawn' });

  // Another reload: 1 has other params, so another build. Its old mesh is to stay until the new one is there.
  const third = [entity(1, 2, '{"sides":5}', [5, 0, 9]), ...second.slice(1)];
  show('a', scene(3, reloaded, third), Uint8Array.of(1, 1, 1, 1));
  await new Promise((done) => setTimeout(done, 300));
  steps.changed = await settled('a', { 1: 'drawn', 3: 'drawn', 4: 'failed', 5: 'drawn' });
  steps.changedHistory = told.history.slice(steps.reload.history);

  // Another host with the very same module, params and size: nothing of the first host's is used for it.
  show('b', scene(4, [[name(1)]], [entity(1, 0, '{"sides":5}', [5, 0, 9])]), Uint8Array.of(1));
  steps.other = await settled('b', { 1: 'drawn' });

  // The first host is left: nothing more is told of it, and the other stays.
  blueprints.gone('a');
  left = new Set(['a']);
  show('b', scene(5, [[name(1)]], [entity(1, 0, '{"sides":8}', [5, 0, 9])]), Uint8Array.of(1));
  await new Promise((done) => setTimeout(done, 300));
  steps.left = await settled('b', { 1: 'drawn' });
  steps.late = told.late;
  steps.note = blueprints.note() ?? null;

  // Safe mode makes nothing: no worker, no frame, no report.
  const safe = createBlueprints({ blob: () => { throw new Error('a blob was read in safe mode'); }, chunk() { told.late.push('safe chunk'); }, states() { told.late.push('safe states'); }, safemode: true });
  safe.scene('c', scene(6, [[name(1)]], [entity(1, 0, '', [5, 0, 5])]), Uint8Array.of(1));
  await new Promise((done) => setTimeout(done, 200));
  steps.safe = { note: safe.note(), frames: told.frames, late: told.late };
  return steps;
}

async function pipeline(browser, servers) {
  check(existsSync(resolve(engine, 'wasm/mv_mesh_web.js')), 'engine/wasm/mv_mesh_web.js is not there: run scripts/build-wasm.sh');
  const { page, errors } = await open(browser, servers);
  const sources = {
    pillar: PILLAR,
    throws: THROWS,
    outside: `export function build(mesh) { mesh.box(0, 0.5, 0, 3, 1, 1); }`,
    lamp: LAMP,
    palette: PALETTE,
    fixed: `export function build(mesh, entity) { mesh.box(0, 0.5, 0, 1, 1, 1); }`,
    // It reaches past the writer, whose own checks it thereby skips: a corner that is no number.
    forger: `export function build(mesh) { mesh.box(0, 0.5, 0, 1, 1, 1); mesh._position[0] = NaN; }`,
  };
  const steps = await page.evaluate(pipelineInPage, [sources, LIMITS, `/@fs${engine}/blueprint/client.ts`]);
  const pillar = (await buildInNode(PILLAR, { params: new TextEncoder().encode('{"sides":8}'), size: [1, 2, 1], assets: [], seed: new Uint8Array(32) })).vertices;
  const pillar5 = (await buildInNode(PILLAR, { params: new TextEncoder().encode('{"sides":5}'), size: [1, 2, 1], assets: [], seed: new Uint8Array(32) })).vertices;
  const inside = (positions, boxes) => {
    for (let at = 0; at < positions.length; at += 3) {
      const [x, y, z] = positions.slice(at, at + 3);
      if (!boxes.some(([bx, bz]) => Math.abs(x - bx) <= 0.501 && Math.abs(z - bz) <= 0.501 && y >= -0.001 && y <= 2.001)) return `a vertex at ${x}, ${y}, ${z}`;
    }
    return null;
  };

  // The first scene: two entities share one build, each placed in its own box, and each failure has its name.
  const { first, ready, reload, changed, other, left } = steps;
  const chunk = first.chunks[0];
  check(chunk && chunk.vertices === 2 * pillar && chunk.length === 20 * chunk.vertices + 6 * chunk.triangles, `the first chunk was to hold two pillars of ${pillar} vertices: ${JSON.stringify(chunk && { ...chunk, positions: undefined })}`);
  check(inside(chunk.positions, [[5, 5], [8, 5]]) === null, `the first chunk has ${inside(chunk.positions, [[5, 5], [8, 5]])}, outside the boxes of its entities`);
  const codes = Object.fromEntries(Object.values(first.states).map((state) => [state.id, state.code]));
  check(codes[3] === 'threw' && first.states[3].line === 6, `entity 3 was to fail as threw at line 6: ${JSON.stringify(first.states[3])}`);
  check(codes[4] === 'mesh-outside', `entity 4 was to fail as mesh-outside: ${JSON.stringify(first.states[4])}`);
  check(codes[7] === 'module-too-long' && codes[8] === 'assets-too-long', `entities 7 and 8 were to fail by the name of their cap: ${codes[7]}, ${codes[8]}`);
  check(codes[9] === 'mesh-not-finite', `the forged mesh was to be refused by the check as mesh-not-finite: ${JSON.stringify(first.states[9])}`);
  check(first.frames === 1, `the first scene was to be one pass in one frame, and ${first.frames} were made`);

  // The asset arrives: one more pass, for the lamp alone.
  check(ready.frames === 2 && ready.chunks[0].vertices > chunk.vertices, `the lamp was to be built in a pass of its own and join the chunk: ${ready.frames} frames, ${ready.chunks[0].vertices} vertices`);
  const lamp = ready.chunks[0].vertices - chunk.vertices;

  // The reload: one pass, for the one module that is new. The moved entity is placed again with no build.
  check(reload.frames === 3, `the reload was to take one more pass, and ${reload.frames - ready.frames} were made`);
  check(reload.chunks[0].vertices === pillar + lamp + 24, `after the reload the chunk was to hold a pillar, the lamp and a box: ${reload.chunks[0].vertices} vertices`);
  check(inside(reload.chunks[0].positions, [[5, 9], [11, 5], [17, 5]]) === null, `after the reload the chunk has ${inside(reload.chunks[0].positions, [[5, 9], [11, 5], [17, 5]])}`);
  check(reload.states[4].code === 'mesh-outside' && reload.states[2] === undefined, `entity 4 was to stay failed: ${JSON.stringify(reload.states[4])}`);

  // Other params: the chunk goes from the old pillar to the new one in one step, never without it.
  check(changed.frames === 4 && changed.chunks[0].vertices === pillar5 + lamp + 24, `the changed entity was to be built once more: ${changed.frames} frames, ${changed.chunks[0].vertices} vertices`);
  check(steps.changedHistory.length === 1, `the chunk was to change once when its entity was built anew: ${steps.changedHistory.join(', ')}`);

  // The other host: built for itself, in a pass of its own.
  check(other.frames === 5 && other.chunks[0].vertices === pillar5, `the other host was to get a build of its own: ${other.frames} frames`);
  check(left.frames === 6 && left.chunks[0].vertices === pillar && steps.late.length === 0, `after a host left, the page was told: ${steps.late.join(', ')}`);
  check(steps.note === null, `nothing was to be noted: ${steps.note}`);
  check(steps.safe.note === 'safe mode' && steps.safe.frames === 6 && steps.safe.late.length === 0, `safe mode was to make nothing: ${JSON.stringify(steps.safe)}`);
  check(errors.length === 0, `the page threw: ${errors.join('; ')}`);
  return `8 entities in one pass: 2 drawn from one build, 6 held back by name; a reload built 1 module and moved 1 entity with no build; 6 passes in all`;
}

/** Runs in the page: two made-up hosts through `createBlueprints`, each with a module that runs into the clock after another one. */
async function blameInPage([sources, client]) {
  const { createBlueprints } = await import(client);
  const utf8 = (text) => new TextEncoder().encode(text);
  const name = (n) => n.toString(16).padStart(2, '0').repeat(32);
  const blobs = new Map([[name(1), utf8(sources.lingers)], [name(2), utf8(sources.pillar)], [name(3), utf8(sources.loops)]]);
  const told = { states: {}, frames: 0 };
  new MutationObserver((records) => {
    for (const record of records) for (const node of record.addedNodes) if (node.nodeName === 'IFRAME') told.frames += 1;
  }).observe(document.body, { childList: true });
  const blueprints = createBlueprints({
    blob: (hash) => blobs.get(hash)?.slice(),
    safemode: false,
    chunk() {},
    states(host, states) {
      for (const state of states) (told.states[host] ??= {})[state.id] = state;
    },
  });
  const entity = (id, blueprint, x) => ({ id, blueprint, params: utf8(''), position: [x, 0, 5], rotation: [0, 0, 0, 1], scale: 1, size: [1, 2, 1], low: [x - 0.5, 0, 4.5], high: [x + 0.5, 2, 5.5] });
  const scene = (manifest, modules) => ({ manifest: name(manifest), blobs: modules, blueprints: modules.map((_, at) => Uint16Array.of(at)), entities: modules.map((_, at) => entity(at + 1, at, 5 + 3 * at)) });
  const settled = async (host, wanted) => {
    const deadline = performance.now() + 15_000;
    const now = () => Object.fromEntries(Object.entries(told.states[host] ?? {}).map(([id, state]) => [id, state.state]));
    while (JSON.stringify(now()) !== JSON.stringify(wanted) || document.querySelector('iframe')) {
      if (performance.now() > deadline) throw new Error(`${host} stands as ${JSON.stringify(told.states[host])} and was to stand as ${JSON.stringify(wanted)}`);
      await new Promise((done) => setTimeout(done, 10));
    }
    return structuredClone({ states: told.states[host], frames: told.frames });
  };
  // The first module builds its box and leaves work behind that holds the worker, so the honest pillar after it runs into the clock.
  blueprints.scene('a', scene(1, [name(1), name(2)]), Uint8Array.of(1, 1));
  const victim = await settled('a', { 1: 'drawn', 2: 'drawn' });
  // Here the module that runs into the clock is itself the one that loops: it is tried once more, alone, and then held to be at fault.
  blueprints.scene('b', scene(2, [name(2), name(3)]), Uint8Array.of(1, 1));
  const culprit = await settled('b', { 1: 'drawn', 2: 'failed' });
  return { victim, culprit };
}

async function blame(browser, servers) {
  check(existsSync(resolve(engine, 'wasm/mv_mesh_web.js')), 'engine/wasm/mv_mesh_web.js is not there: run scripts/build-wasm.sh');
  const { page, errors } = await open(browser, servers);
  const sources = {
    lingers: `const spin = () => Promise.resolve().then(spin); export function build(mesh) { spin(); mesh.box(0, 0.5, 0, 1, 1, 1); }`,
    pillar: PILLAR,
    loops: `export function build() { for (;;) {} }`,
  };
  const { victim, culprit } = await page.evaluate(blameInPage, [sources, `/@fs${engine}/blueprint/client.ts`]);
  check(victim.frames === 2, `the build that ran into the clock after another module was to get one fresh pass, and ${victim.frames} frames were made`);
  check(culprit.states[2].code === 'clock' && culprit.frames === 4, `a module that loops was to fail as clock after one more pass of its own: ${JSON.stringify(culprit.states[2])}, ${culprit.frames - victim.frames} frames`);
  check(errors.length === 0, `the page threw: ${errors.join('; ')}`);
  return `an honest module that ran into the clock behind another's leftover work was drawn after one fresh pass; a module that loops failed after its one retry`;
}

/** The page for a headset (sandbox-check.html), as far as it goes with no headset: it builds round after round and says so. */
async function checkPage(browser, servers) {
  check(existsSync(resolve(engine, 'wasm/mv_mesh_web.js')), 'engine/wasm/mv_mesh_web.js is not there: run scripts/build-wasm.sh');
  const context = await browser.newContext();
  opened.push(context);
  const page = await context.newPage();
  page.setDefaultTimeout(WAIT_MS);
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(`${servers.home}/sandbox-check.html`);
  await page.waitForFunction(() => /round 3/.test(document.getElementById('verdict').textContent));
  const said = await page.evaluate(() => ({ verdict: document.getElementById('verdict').textContent, good: document.getElementById('verdict').className, rounds: document.getElementById('rounds').textContent, button: document.getElementById('enter').hidden }));
  check(said.good === 'ok' && !/FAILED/.test(said.rounds), `the check page says: ${said.verdict}\n${said.rounds}`);
  check(errors.length === 0, `the page threw: ${errors.join('; ')}`);
  return `${said.rounds.split('\n')[0]}. ${said.button ? 'No VR is offered here, so the VR path was not run' : 'VR is offered here, and was not entered'}`;
}

const cases = { honest, hostile: hostileCase, pageside, guard, pipeline, blame, check: checkPage };
const named = process.argv.slice(2);
for (const name of named) {
  if (!(name in cases)) {
    console.error(`no case is called ${name}; there are: ${Object.keys(cases).join(', ')}`);
    process.exit(1);
  }
}

const servers = await startServers();
const browser = await chromium.launch({ args: (process.env.CHROMIUM_ARGS ?? '').split(' ').filter(Boolean) });
let failed = false;
for (const [name, run] of Object.entries(cases)) {
  if (named.length > 0 && !named.includes(name)) continue;
  try {
    console.log(`ok    ${name}: ${await run(browser, servers)}`);
  } catch (error) {
    failed = true;
    console.log(`FAIL  ${name}: ${error.message}`);
  }
  for (const context of opened.splice(0)) await context.close();
}
await browser.close();
await servers.stop();
process.exit(failed ? 1 : 0);
