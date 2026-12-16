// Checks the page as it is built, served as the public page is: compressed files with strict headers, and
// the node behind the same port.
//
// Builds the page with vite into a directory of its own (never apps/web/dist), starts a private node, a
// server that gives out the built files and passes WebSocket upgrades on to the node, and where a case
// needs one a host, `mv-host`, with a copy of dev/blocks/plate. The host reaches the node through that server
// too. A built page has no `window.mv`, so everything is judged by what the page shows: its panel, its
// strip and its picture. A place is taken with `?at=` and walked to with the keyboard.
//
// No page may write an error to its console, and no request may be answered 404, but for what a case says.
//
// Cases:
//   visit     Two people sign in and see the plate's outside, which is another picture than the plain box a
//             page with `?safemode` draws. They walk in from two sides and each sees the other there. One
//             walks over the plate, and the lamp lights the wall the other looks at.
//   headers   A page of another origin cannot show this one in a frame. The page is loaded a second time,
//             and the server is asked for nothing but whether `/` has changed, and answers that it has not.
//   deploy    A new build takes the place of the one a page is open with, and the node is started again, as
//             when the machine is replaced. The page has not come near a block before, and the old build's
//             files are gone. It signs in again by itself and visits the block, and a page that is loaded
//             now is of the new build. Its connection to the node fails while the node is down, which is all
//             its console may say.
//   worker    A browser that still has the service worker of the app that was served at this address before
//             (a stand-in, written here) opens the page, which works. Then the browser has neither the worker
//             nor its cache, and a page of the old app that was open all the while was not loaded again.
//   nobody    What a stranger reads where there is no node to sign in to: "Offline" in the strip, within 20
//             seconds, and why in the panel. A node is not there; two are not there; one takes the connection
//             and says nothing; one speaks another version of the protocol (the page's own first message is
//             changed to say another one, and the node refuses it).
//   first     What a first visit loads, by file, and when the world's first picture is drawn, three times.
//             Printed and not judged, since it depends on the machine.
//
// Run from the repository root, after building the node (`cargo build -p mv-node`):
//
//   node apps/web/tests/built.mjs [case ...]
//
// Environment, all as tests/page.mjs has it: MV_NODE, NODE_PATH, CHROMIUM_ARGS, and MV_SHOTS, a directory where
// the case `visit` saves its pictures. The browser needs WebGPU, since the inside of a block does. Its servers
// listen on 127.0.0.1, on ports from 47900 to 47999.
//
// Exits 0 if every case passes, 1 otherwise.

import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { connect, createServer as createTcpServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, extname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

// ---- what the public page's web server has to send: its configuration is written from here ----

/** With every answer, also a 404. */
const EVERY = {
  // A file is what its type says it is, and nothing else.
  'X-Content-Type-Options': 'nosniff',
  // Nobody the page talks to is told its address, which may name a place and a node.
  'Referrer-Policy': 'no-referrer',
  // A page that opened this one, or was opened by it, has no hold on its window.
  'Cross-Origin-Opener-Policy': 'same-origin',
  // No other site may load the files into a page of its own.
  'Cross-Origin-Resource-Policy': 'same-origin',
};

/**
 * The policy of the page. The frame that a block's program runs in (engine/sandbox/sandboxes.ts) takes it
 * over and adds a stricter one of its own, so what that frame needs has to stand here too.
 */
const PAGE_POLICY = [
  "default-src 'none'", // what is not named below is not loaded: no picture, font, sound, frame or plugin from anywhere
  // 'self': the page's own files. 'unsafe-inline': the one script of the sandbox's frame, which the frame's own
  // policy allows by its hash; that hash changes with every change of the engine, and a wrong one here would
  // stop every block. 'unsafe-eval': a block's program may evaluate text, and the page compiles its
  // WebAssembly. blob: the program's files.
  "script-src 'self' 'unsafe-inline' 'unsafe-eval' blob:",
  "script-src-attr 'none'", // no script in an attribute (`onerror=`), which is how text from a stranger would run one
  "worker-src 'self' blob:", // 'self': the gate. blob: the worker a program runs in.
  "connect-src 'self' ws: wss:", // 'self': the WebAssembly. ws: and wss: any node, since the world's list and ?node= name them.
  "style-src 'unsafe-inline'", // the page's styles stand in index.html
  "base-uri 'none'", // nothing may move the page's addresses to another site
  "form-action 'none'", // there is no form
  "frame-ancestors 'none'", // nobody may show the page in a frame
];

/**
 * The policy of everything under /assets/. A worker that is loaded from a file has that file's policy and not
 * the page's, and the gate is one: it compiles its WebAssembly, fetches it from here and reaches nothing else.
 */
const ASSET_POLICY = ["default-src 'none'", "script-src 'wasm-unsafe-eval'", "connect-src 'self'"];

/**
 * `/`, /sw.js and whatever else is not under /assets/: kept, and asked for again every time. no-transform: the
 * proxy in front of the public page would otherwise write a script of its own into it, which the policy stops
 * and the console complains of.
 */
const PAGE = { 'Content-Security-Policy': PAGE_POLICY.join('; '), 'Cache-Control': 'no-cache, no-transform' };

/** What is under /assets/ has a hash of itself in its name and never changes. */
const ASSET = { 'Content-Security-Policy': ASSET_POLICY.join('; '), 'Cache-Control': 'public, max-age=31536000, immutable' };

/** A file that is not there is a 404 and never index.html in its place, and nobody may keep the answer. */
const MISSING = { 'Cache-Control': 'no-store' };

// ---- what the cases run against ----

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../../..');
const nodeBin = process.env.MV_NODE ?? resolve(process.env.CARGO_TARGET_DIR ?? resolve(root, 'target'), 'debug/mv-node');
if (!existsSync(nodeBin)) {
  console.error(`node not found at ${nodeBin}; run: cargo build -p mv-node`);
  process.exit(1);
}
const shots = process.env.MV_SHOTS;
if (shots) mkdirSync(shots, { recursive: true });
const own = mkdtempSync(join(tmpdir(), 'mv-built-test-'));

const WAIT_MS = 30_000;
const NODE_ID = 'cd'.repeat(32);
/** The lowest corner of the block: its box goes from 28 to 36 on both axes and is open to the street at z 28. Its plate is at 32, 31. */
const CORNER = '28,28';

function check(condition, message) {
  if (!condition) throw new Error(message);
}

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

/** The ports that were given out, so that none is given twice. */
const taken = new Set();

/** A port that nothing listens on. */
async function freePort() {
  for (let port = 47900; port < 48000; port += 1) {
    if (taken.has(port)) continue;
    const server = createTcpServer();
    const free = await new Promise((done) => {
      server.once('error', () => done(false));
      server.listen(port, '127.0.0.1', () => server.close(() => done(true)));
    });
    if (free) return taken.add(port) && port;
  }
  throw new Error('every port from 47900 to 47999 is taken');
}

/** Builds the page and gives the directory. Two builds of which one has `--minify false` have no script's name in common. */
async function build(name, ...options) {
  const dir = join(own, name);
  const web = resolve(here, '..');
  const child = spawn(process.execPath, [join(web, 'node_modules/vite/bin/vite.js'), 'build', '--outDir', dir, '--logLevel', 'error', ...options], { cwd: web, stdio: 'inherit' });
  const code = await new Promise((done) => child.once('exit', done));
  check(code === 0, `the build ended with ${code}`);
  return dir;
}

/** Starts the private node on `port` and waits until it listens. */
async function startNode(port) {
  const child = spawn(nodeBin, ['--bind', `127.0.0.1:${port}`, '--id', NODE_ID, '--stats', '0'], { stdio: ['ignore', 'pipe', 'inherit'] });
  await new Promise((done, failed) => {
    createInterface({ input: child.stdout }).on('line', (line) => line.includes('listening') && done());
    child.on('exit', (code) => failed(new Error(`the node exited with ${code} before it listened`)));
  });
  return child;
}

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.wasm': 'application/wasm' };

/**
 * Serves the files of a directory, `dir` of what this gives, which a case may change, with the headers above,
 * and passes every WebSocket upgrade on to the node. `asked` is every request for a file, as `200 /sw.js`.
 */
async function startWeb(dir, nodePort) {
  const web = { dir, asked: [] };
  const server = createServer((request, response) => {
    // A local tool probes loopback ports with a plain GET and publishes those that answer. Its probes get no answer.
    if (request.headers['user-agent'] === 'devhub') return request.socket.destroy();
    const { pathname } = new URL(request.url, 'http://127.0.0.1');
    const file = join(web.dir, pathname === '/' ? 'index.html' : pathname);
    const found = existsSync(file) && statSync(file).isFile();
    const body = found ? gzipSync(readFileSync(file)) : 'not found\n';
    const tag = `"${createHash('sha256').update(body).digest('base64url')}"`;
    const status = !found ? 404 : request.headers['if-none-match'] === tag ? 304 : 200;
    web.asked.push(`${status} ${pathname}`);
    response.writeHead(status, {
      ...EVERY,
      ...(pathname.startsWith('/assets/') ? ASSET : PAGE),
      ...(found ? { ETag: tag, 'Content-Encoding': 'gzip', 'Content-Type': TYPES[extname(file)] } : MISSING),
    });
    response.end(status === 304 ? undefined : body);
  });
  server.on('upgrade', (request, socket, head) => {
    const up = connect(nodePort, '127.0.0.1', () => {
      const lines = request.rawHeaders.reduce((text, word, at) => text + word + (at % 2 ? '\r\n' : ': '), '');
      up.write(`${request.method} ${request.url} HTTP/1.1\r\n${lines}\r\n`);
      up.write(head);
      socket.pipe(up).pipe(socket);
    });
    for (const [one, other] of [[up, socket], [socket, up]]) one.on('error', () => other.destroy()).on('close', () => other.destroy());
  });
  const port = await freePort();
  await new Promise((done) => server.listen(port, '127.0.0.1', done));
  web.url = `http://127.0.0.1:${port}/`;
  web.node = `${NODE_ID}@ws://127.0.0.1:${port}`;
  web.close = () => {
    server.close();
    server.closeAllConnections();
  };
  return web;
}

/** Serves `routes` (a path and its answer) from an origin of its own. */
async function startOther(routes) {
  const port = await freePort();
  const server = createServer((request, response) => {
    const [type, body] = routes[request.url] ?? [];
    response.writeHead(body ? 200 : 404, { 'Content-Type': type ?? 'text/plain' }).end(body);
  });
  await new Promise((done) => server.listen(port, '127.0.0.1', done));
  started.push(() => server.close());
  return `http://127.0.0.1:${port}/`;
}

/** What the case that is running has started besides pages: each is a function that ends one of them. */
const started = [];

/** Starts `mv-host` on a copy of dev/blocks/plate, with keys of its own. */
function startHost() {
  const dir = mkdtempSync(join(own, 'host-'));
  const block = join(dir, 'plate');
  cpSync(resolve(root, 'dev/blocks/plate'), block, { recursive: true });
  const child = spawn(process.execPath, [
    resolve(root, 'apps/host/bin/mv-host.mjs'), 'run', block, '--node', web.node, '--corner', CORNER, '--max-visitors', '8',
    '--key', join(dir, 'host.key'), '--rtc-bind', '127.0.0.1', '--control', join(dir, 'control.sock'),
  ], { cwd: root, stdio: ['ignore', 'ignore', 'inherit'] });
  started.push(() => child.kill());
}

// ---- a page, and what it shows ----

/** Opens the page in a browser of its own, or in `context`. `said` is every error it writes to its console or throws, and every file it did not get. */
async function open(query, { context, before } = {}) {
  context ??= await browser.newContext({ viewport: { width: 1280, height: 720 }, reducedMotion: 'reduce' });
  const page = await context.newPage();
  const said = [];
  page.on('pageerror', (error) => said.push(`thrown: ${error.message}`));
  page.on('console', (message) => message.type() === 'error' && said.push(message.text()));
  page.on('requestfailed', (request) => said.push(`${request.url()} ${request.failure()?.errorText}`));
  if (before) await page.addInitScript(before);
  await page.goto(`${web.url}?${query}`);
  return { page, said, context };
}

const panel = (page) => page.evaluate(() => document.getElementById('hud').textContent);

/** Waits until the page's panel has this in it. */
async function reads(page, what, pattern, ms = WAIT_MS) {
  await page.waitForFunction(({ source, flags }) => new RegExp(source, flags).test(document.getElementById('hud').textContent), { source: pattern.source, flags: pattern.flags }, { timeout: ms })
    .catch(async () => { throw new Error(`${what}: the panel does not say ${pattern} within ${ms / 1000} s but\n${await panel(page)}`); });
}

/** Waits until the page is signed in, draws the block's outside and has its inside ready. */
async function ready(page, who) {
  await reads(page, who, /^node +signed in$/m);
  await reads(page, who, /outside \d+ vertices/);
  await reads(page, who, /^interior .* ready$/m);
}

/** Walks straight on until the page is inside the block, and then for `further` milliseconds, at 3 m/s. */
async function walkIn(page, who, further = 0) {
  await page.keyboard.down('w');
  await page.waitForFunction(() => document.body.classList.contains('inside'), undefined, { timeout: WAIT_MS })
    .catch(async () => { throw new Error(`${who} did not get inside:\n${await panel(page)}`); });
  await sleep(further);
  await page.keyboard.up('w');
  await reads(page, who, /^program .* host half answers, /m);
}

/** A part of the page's picture, saved as `name`. */
async function picture(page, name, clip) {
  const path = shots && join(shots, `built-${name}.png`);
  return page.screenshot({ path, clip });
}

/**
 * Compares two pictures of one size: the number of pixels that differ, and how much lighter the second is, of
 * 255. A page of the browser decodes them, so that the test needs no package for it.
 */
async function compare(first, second) {
  const page = await browser.newPage();
  const found = await page.evaluate(async (pictures) => {
    const [a, b] = await Promise.all(pictures.map(async (base64) => {
      const bitmap = await createImageBitmap(new Blob([Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))]));
      const pen = new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d');
      pen.drawImage(bitmap, 0, 0);
      return pen.getImageData(0, 0, bitmap.width, bitmap.height).data;
    }));
    let [apart, lighter] = [0, 0];
    for (let at = 0; at < a.length; at += 4) {
      const steps = [0, 1, 2].map((channel) => b[at + channel] - a[at + channel]);
      // A step of a few in 255 is the renderer's dither, not a thing that is drawn.
      if (steps.some((step) => Math.abs(step) > 8)) apart += 1;
      lighter += (steps[0] + steps[1] + steps[2]) / 3;
    }
    return { apart, lighter: lighter / (a.length / 4) };
  }, [first.toString('base64'), second.toString('base64')]);
  await page.close();
  return found;
}

/** No page of the case has said anything, and the server had every file it was asked for. */
function quiet(...pages) {
  for (const { said } of pages) check(said.length === 0, `the console says:\n${said.join('\n')}`);
  const missing = web.asked.filter((line) => line.startsWith('404'));
  check(missing.length === 0, `answered ${missing.join(', ')}`);
}

// ---- the cases ----

async function visit() {
  // Everybody looks through their own eyes: their avatar, which is drawn anew in every picture, is in none.
  const eyes = ({ page }) => page.keyboard.press('v');
  startHost();
  const at = `node=${web.node}&at=32,22,180`;
  const ann = await open(at);
  await ready(ann.page, 'ann');
  await eyes(ann);
  const plain = await open(`${at}&safemode`);
  await reads(plain.page, 'the page in safe mode', /safe mode/);
  await eyes(plain);
  // The left half of the box.
  const box = { x: 430, y: 295, width: 130, height: 110 };
  const outside = await picture(ann.page, 'outside', box);
  const same = await compare(outside, await picture(ann.page, 'outside-again', box));
  const other = await compare(outside, await picture(plain.page, 'plain-box', box));
  check(same.apart < 100 && other.apart > 5000, `the block's outside: ${same.apart} pixels move by themselves, and ${other.apart} of ${box.width * box.height} are not those of the plain box`);
  await plain.context.close();

  await walkIn(ann.page, 'ann');
  // Where bob is to stand in ann's picture, under the small light that the program draws above him.
  const spot = { x: 400, y: 342, width: 110, height: 130 };
  await sleep(1000);
  const alone = await picture(ann.page, 'ann-alone', spot);
  const still = await compare(alone, await picture(ann.page, 'ann-alone-again', spot));
  const bob = await open(`node=${web.node}&at=34,42,0`);
  await ready(bob.page, 'bob');
  await eyes(bob);
  // Past the wall he comes in through, which would hide him.
  await walkIn(bob.page, 'bob', 500);
  await reads(ann.page, 'ann', /^peers +2 joined$/m);
  await sleep(1000);
  const seen = await compare(alone, await picture(ann.page, 'ann-sees-bob', spot));
  check(still.apart < 100 && seen.apart > 1000, `ann's picture: ${still.apart} pixels move by themselves, and ${seen.apart} are others since bob came in`);

  // The wall on the right, which ann is not in front of.
  const wall = { x: 960, y: 120, width: 300, height: 500 };
  const dark = await picture(bob.page, 'bob-dark', wall);
  await ann.page.keyboard.down('w');
  await reads(ann.page, 'ann on the plate', /^program .* [1-9]\d* up, /m);
  await ann.page.keyboard.up('w');
  await sleep(1500);
  const { lighter } = await compare(dark, await picture(bob.page, 'bob-lit', wall));
  check(lighter > 10, `bob's wall is ${lighter.toFixed(1)} of 255 lighter with the lamp on`);

  const both = await picture(bob.page, 'bob-sees-ann');
  for (const { page } of [ann, bob]) check((await page.textContent('#notice')) === '', `the page says: ${await page.textContent('#notice')}`);
  quiet(ann, bob, plain);
  await ann.context.close();
  await reads(bob.page, 'bob', /^peers +1 joined$/m);
  await sleep(500);
  const empty = await picture(bob.page, 'bob-alone');
  const left = await compare(both, empty);
  const rest = await compare(empty, await picture(bob.page, 'bob-alone-again'));
  check(rest.apart < 100 && left.apart > 5000, `bob's picture: ${rest.apart} pixels move by themselves, and ${left.apart} are others since ann went`);
  quiet(bob);
  return `the outside is ${other.apart} pixels from the plain box; ann saw bob in ${seen.apart} pixels and bob saw ann in ${left.apart}; the lamp made bob's wall ${lighter.toFixed(0)} of 255 lighter`;
}

async function headers() {
  const url = await startOther({ '/': ['text/html', `<iframe src="${web.url}"></iframe>`] });
  const thief = await browser.newPage();
  const refused = [];
  thief.on('console', (message) => refused.push(message.text()));
  await thief.goto(url);
  await sleep(500);
  check(refused.some((text) => /frame-ancestors/.test(text)) && !(await thief.frames()[1].$('#hud')), `a page of another origin shows this one in a frame; the console says: ${refused.join('; ')}`);
  await thief.close();

  const first = await open(`node=${web.node}`);
  await reads(first.page, 'the first load', /^node +signed in$/m);
  await fetchedAll(first.page);
  web.asked.length = 0;
  const second = await open(`node=${web.node}`, first);
  await reads(second.page, 'the second load', /^node +signed in$/m);
  await fetchedAll(second.page);
  check(web.asked.join() === '304 /', `the second load asked for ${web.asked.join(', ')}`);
  quiet(first, second);
  return 'not to be had in a frame, and the second load asked for / alone, which had not changed';
}

/** Waits until the page has fetched the files it does not need at once. */
async function fetchedAll(page) {
  await page.waitForFunction(() => {
    const later = [...document.querySelectorAll('link[data-later]')];
    return later.length > 0 && later.every((link) => performance.getEntriesByName(link.href).length > 0);
  }, undefined, { timeout: WAIT_MS }).catch(() => { throw new Error('the page did not fetch the files it does not need at once'); });
}

async function deploy() {
  const next = await build('next', '--minify', 'false');
  startHost();
  const old = await open(`node=${web.node}&at=32,0,180`);
  await reads(old.page, 'the open page', /^blocks +1 near$/m);
  await fetchedAll(old.page);
  const before = web.dir;
  try {
    web.dir = next;
    web.asked.length = 0;
    node.kill();
    await reads(old.page, 'the open page, its node gone', /^node +(lost|disconnected)/m);
    node = await startNode(nodePort);
    await reads(old.page, 'the open page, its node back', /^node +signed in$/m);
    await reads(old.page, 'the open page, its node back', /^blocks +1 near$/m);
    await old.page.keyboard.down('w');
    await old.page.waitForFunction(() => Number(document.getElementById('coords').textContent.split('Z ')[1]) > 18, undefined, { timeout: WAIT_MS });
    await old.page.keyboard.up('w');
    await ready(old.page, 'the open page at the block');
    await walkIn(old.page, 'the visitor with the old page');
    old.said.splice(0, Infinity, ...old.said.filter((text) => !text.startsWith('WebSocket connection to')));
    check(web.asked.length === 0, `the open page asked for ${web.asked.join(', ')}`);
    const fresh = await open(`node=${web.node}&at=32,22,180`);
    await ready(fresh.page, 'a page of the new build');
    quiet(old, fresh);
    const scripts = web.asked.filter((line) => line.endsWith('.js')).length;
    return `the open page visited the block without asking for a file, and a new page took ${scripts} scripts of the new build`;
  } finally {
    web.dir = before;
  }
}

async function worker() {
  const before = web.dir;
  const old = join(own, 'old');
  mkdirSync(old, { recursive: true });
  // The app as it was: pages from the network, and a page that says so when there is none.
  writeFileSync(join(old, 'index.html'), `<!doctype html><title>old</title><script>navigator.serviceWorker.register('/sw.js')</script>`);
  writeFileSync(join(old, 'offline.html'), 'offline\n');
  writeFileSync(join(old, 'sw.js'), `
    self.addEventListener('install', (event) => event.waitUntil(caches.open('lobby-shell-v1').then((cache) => cache.add('/offline.html')).then(() => self.skipWaiting())));
    self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));
    self.addEventListener('fetch', (event) => event.request.mode === 'navigate' && event.respondWith(fetch(event.request).catch(() => caches.match('/offline.html'))));
  `);
  const held = () => Promise.all([navigator.serviceWorker.getRegistrations(), caches.keys()]).then(([workers, kept]) => `${workers.length} workers, caches: ${kept.join()}`);
  try {
    web.dir = old;
    const left = await open('');
    await left.page.waitForFunction(() => navigator.serviceWorker.controller !== null, undefined, { timeout: WAIT_MS });
    check((await left.page.evaluate(held)) === '1 workers, caches: lobby-shell-v1', `the stand-in: ${await left.page.evaluate(held)}`);
    await left.page.evaluate(() => { window.untouched = true; });
    web.dir = before;
    const now = await open(`node=${web.node}`, left);
    const through = await now.page.evaluate(() => navigator.serviceWorker.controller !== null);
    check(through, 'the old worker did not answer for the page, so this case shows nothing');
    // The browser asks for the worker's file once the page has been up for a moment.
    for (const end = Date.now() + WAIT_MS; (await now.page.evaluate(held)) !== '0 workers, caches: '; await sleep(200)) {
      check(Date.now() < end, `the browser still has ${await now.page.evaluate(held)}`);
    }
    await reads(now.page, 'the new page', /^node +signed in$/m);
    check(await left.page.evaluate(() => window.untouched === true && document.title === 'old'), 'the open page of the old app was loaded again');
    quiet(left, now);
    for (const { page } of [left, now]) await page.close();
    const next = await open(`node=${web.node}`, left);
    check(await next.page.evaluate(() => navigator.serviceWorker.controller === null), 'a page that is opened afterwards still has a worker');
    return 'the page opened, and the old worker and its cache were gone';
  } finally {
    web.dir = before;
  }
}

async function nobody() {
  const nowhere = `${NODE_ID}@ws://127.0.0.1:${await freePort()}`;
  const silent = createTcpServer(() => {});
  const silentPort = await freePort();
  await new Promise((done) => silent.listen(silentPort, '127.0.0.1', done));
  started.push(() => silent.close());
  // A hello is the message's kind, 0, and the version of the protocol, and what follows is long.
  const otherVersion = () => {
    const { send } = WebSocket.prototype;
    WebSocket.prototype.send = function (message) {
      const bytes = new Uint8Array(message);
      if (bytes[0] === 0 && bytes.length > 1000) bytes[1] += 1;
      return send.call(this, bytes);
    };
  };
  const told = await Promise.all([
    ['a node that is not there', `node=${nowhere}`, /disconnected/],
    ['two nodes that are not there', `node=${nowhere}&node=${nowhere.replaceAll('cd', 'ef')}`, /disconnected/],
    ['a silent node', `node=${NODE_ID}@ws://127.0.0.1:${silentPort}`, /disconnected/],
    ['a node of another version', `node=${web.node}`, /lost \(rejected: UnsupportedVersion\)/, otherVersion],
  ].map(async ([what, query, why, before]) => {
    const { page, said } = await open(query, { before });
    const began = Date.now();
    await page.waitForFunction(() => document.getElementById('population').textContent === 'Offline', undefined, { timeout: 20_000 })
      .catch(async () => { throw new Error(`${what}: after 20 s the strip says ${await page.textContent('#population')}\n${await panel(page)}`); });
    const seconds = ((Date.now() - began) / 1000).toFixed(0);
    await reads(page, what, new RegExp(`^node +${why.source}`, 'm'));
    await reads(page, what, /^fps /m);
    const wrong = said.filter((text) => !text.startsWith('WebSocket connection to'));
    check(wrong.length === 0, `${what}: the console says:\n${wrong.join('\n')}`);
    return `${what} (${seconds} s)`;
  }));
  return `"Offline" and the world drawn with ${told.join(', ')}`;
}

async function first() {
  const drawn = () => {
    const { getCurrentTexture } = GPUCanvasContext.prototype;
    GPUCanvasContext.prototype.getCurrentTexture = function () {
      window.drawn ??= performance.now();
      return getCurrentTexture.call(this);
    };
  };
  const times = [];
  let files;
  for (let run = 0; run < 3; run += 1) {
    const { page, context, said } = await open(`node=${web.node}`, { before: drawn });
    await page.waitForFunction(() => window.drawn !== undefined, undefined, { timeout: WAIT_MS });
    await reads(page, 'the first visit', /^node +signed in$/m);
    await fetchedAll(page);
    const found = await page.evaluate(() => {
      const ahead = [...document.querySelectorAll('link[data-later]')].flatMap((link) => performance.getEntriesByName(link.href));
      // The network's WebAssembly is among them too, and the page has it by then.
      const began = Math.min(...ahead.filter((entry) => entry.name.endsWith('.js')).map((entry) => entry.startTime));
      const entries = [...performance.getEntriesByType('navigation'), ...performance.getEntriesByType('resource')];
      return {
        drawn: window.drawn,
        files: entries.filter((entry) => entry.transferSize > 0)
          .map((entry) => ({ name: new URL(entry.name).pathname, sent: entry.transferSize, size: entry.decodedBodySize, later: entry.startTime >= began })),
      };
    });
    check(said.length === 0, `the console says:\n${said.join('\n')}`);
    times.push(found.drawn);
    files = found.files;
    await context.close();
  }
  const kb = (bytes) => `${(bytes / 1000).toFixed(0)} kB`;
  const sum = (later) => files.filter((file) => file.later === later).reduce(([sent, size], file) => [sent + file.sent, size + file.size], [0, 0]).map(kb).join(' sent for ');
  for (const { name, sent, size, later } of files) console.log(`      ${later ? 'later' : 'first'} ${name}: ${kb(sent)} sent for ${kb(size)}`);
  return `${sum(false)} to begin with, then ${sum(true)} for the blocks to come; the first picture ${times.map((ms) => ms.toFixed(0)).join(', ')} ms after the page was asked for`;
}

const cases = { visit, headers, deploy, worker, nobody, first };
const named = process.argv.slice(2);
for (const name of named) {
  if (!(name in cases)) {
    console.error(`no case is called ${name}; there are: ${Object.keys(cases).join(', ')}`);
    process.exit(1);
  }
}

const nodePort = await freePort();
let node = await startNode(nodePort);
const web = await startWeb(await build('page'), nodePort);
const browser = await chromium.launch({ args: (process.env.CHROMIUM_ARGS ?? '').split(' ').filter(Boolean) });
let failed = false;
for (const [name, run] of Object.entries(cases)) {
  if (named.length > 0 && !named.includes(name)) continue;
  web.asked.length = 0;
  try {
    console.log(`ok    ${name}: ${await run()}`);
  } catch (error) {
    failed = true;
    console.log(`FAIL  ${name}: ${error.message}`);
  }
  for (const context of browser.contexts()) await context.close();
  for (const end of started.splice(0)) end();
}
await browser.close();
web.close();
node.kill();
rmSync(own, { recursive: true, force: true });
process.exit(failed ? 1 : 0);
