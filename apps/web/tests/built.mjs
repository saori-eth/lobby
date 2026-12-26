// Checks the page as it is built, served as the public page is: compressed files with strict headers, and
// the node behind the same port.
//
// Builds the page with vite into a directory of its own (never apps/web/dist), starts a private node, a
// server that gives out the built files and passes WebSocket upgrades on to the node, and where a case
// needs one a host, `mv-host`, with a copy of the plate (packages/engine/tests/blocks/plate). The host reaches the
// node through that server too. A built page has no `window.mv`, so everything is judged by what the page shows:
// its panel, its strip and its picture. A place is taken with `?at=` and walked to with the keyboard.
//
// No page may write an error to its console, and no request may be answered 404, but for what a case says.
//
// Cases:
//   agent     The public skill, building guide and program contract are all served as text.
//   visit     Two people sign in and see the plate's outside, which is another picture than the plain box a
//             page with `?safemode` draws. They walk in from two sides and each sees the other there. One
//             walks over the plate, and the lamp lights the wall the other looks at.
//   place     Somebody draws the place of their block on the ground, and gets the key and the message for their agent. The
//             page hosts nothing: nobody else sees a block there, and the check page is not in the build.
//   sculpt    Somebody whose browser has the file of a sculpted avatar comes back: a worker works it out, the graphics card
//             paints it, and the tablet shows it. They stand on the street and inside a block in it.
//   files     The host serves the block's files over HTTPS too: a visitor gets them there, through the frame that may
//             connect to any address, and walks in, on a link that goes there too. Another host tells of an address where
//             nothing is, and its visitor gets the same files over a WebRTC link and walks in too.
//   several   One `mv-host serve` hosts two blocks behind one address over HTTPS, and somebody walks into each: files and
//             links are the right block's. The host of one leaves the list, and whoever is in the other stays there.
//   blocked   In a browser that sends no UDP, as behind some VPNs, a visitor walks into the block of a host with an
//             address over HTTPS. At one without, the page says what is in the way.
//   avatars   A node names a cache in front of it, which is this file's, over HTTPS. A visitor's page has the avatar file of
//             a person in sight from the cache, through the frame that may connect to any address, and asks the node for
//             nothing. When the cache alters a file, the page asks the node itself next.
//   headers   A page of another origin cannot show this one in a frame. The page is loaded a second time,
//             and the server is asked for nothing but whether `/` has changed, and answers that it has not. A script
//             on it can open no WebSocket and fetch nothing at an address the world file beside it does not name,
//             evaluates no text and makes none into HTML. The frame block programs run in has no origin, even
//             opened by itself.
//   deploy    A new build takes the place of the one a page is open with, and the node is started again, as
//             when the machine is replaced. The page has not come near a block before, and the old build's
//             files are gone. It signs in again by itself and visits the block, and a page that is loaded
//             now is of the new build and walks in too. Its connection to the node fails while the node is
//             down, which is all its console may say.
//   list      The world's list of nodes is beside the page as it is in the repository. A page that was made with a
//             list of which no node is there any more takes the one that is served beside it, and signs in to the
//             node that one names: the policy, written from the list served, refuses the others. That page is a
//             copy of the build with nodes of this machine in its list, so nobody speaks to the world's own.
//   worker    A browser that still has the service worker of the app that was served at this address before
//             (a stand-in, written here) opens the page, which works. Then the browser has neither the worker
//             nor its cache, and a page of the old app that was open all the while was not loaded again.
//   nobody    What a stranger reads where there is no node to sign in to: "Offline" in the strip, within 20
//             seconds, and why in the panel. A node is not there; two are not there; one takes the connection
//             and says nothing; one speaks another version of the protocol (the page's own first message is
//             changed to say another one, and the node refuses it); one that the policy refuses, since the world
//             file beside the page does not name it.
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

import { execFileSync, spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer, get } from 'node:http';
import { createServer as createSecureServer } from 'node:https';
import { createRequire } from 'node:module';
import { connect, createServer as createTcpServer } from 'node:net';
import { createServer as createTlsServer } from 'node:tls';
import { tmpdir } from 'node:os';
import { dirname, extname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { FILES_FRAME_PATH, FRAME_PATH, filesFramePolicy, framePolicy, pagePolicy } from '../../../deploy/page-policy.mjs';

// The engine's sources, which some cases run here, import each other without an extension.
import '../../../packages/engine/tests/resolve-ts.mjs';
import { figure, paint } from '../../../packages/engine/tests/sculpts.mjs';
import { newKey } from '../../host/tests/fixtures/authority.mjs';

const { groupNames, packSculpt, strokesOf } = await import('../../../packages/engine/extras/sculpt/SculptCode.ts');
const { certificateFor } = await import('../../host/src/acme.ts');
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
 * The policy of the page is ../../../deploy/page-policy.mjs's, written from the world file served beside it, as the
 * public page's is. The frame that a block's program runs in (FRAME_PATH, packages/engine/sandbox/sandboxes.ts) is a
 * file with a policy of its own from there, and does not take the page's over.
 */
/**
 * The policy of everything under /assets/. A worker that is loaded from a file has that file's policy and not
 * the page's, and the gate is one: it compiles its WebAssembly, fetches it from here and reaches nothing else.
 */
const ASSET_POLICY = ["default-src 'none'", "script-src 'wasm-unsafe-eval'", "connect-src 'self'"];

/**
 * `/`, /sw.js and whatever else is not under /assets/ (`pageHeaders`): kept, and asked for again every time. no-transform: the
 * proxy in front of the public page would otherwise write a script of its own into it, which the policy stops
 * and the console complains of.
 */
function pageHeaders({ dir, before }, pathname) {
  // The app that was served here before (the case `worker`) had no policy: its page registers its worker in a script
  // of its own, which this policy would refuse.
  if (before === dir) return { 'Cache-Control': 'no-cache, no-transform' };
  const listed = join(dir, 'world.json');
  const world = existsSync(listed) ? JSON.parse(readFileSync(listed, 'utf8')) : {};
  // The frame a block's program runs in and the one that fetches files have policies of their own, and not the page's.
  const policy = pathname === FRAME_PATH ? framePolicy() : pathname === FILES_FRAME_PATH ? filesFramePolicy() : pagePolicy(world);
  return { 'Content-Security-Policy': policy.join('; '), 'Cache-Control': 'no-cache, no-transform' };
}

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
async function startNode(port, ...words) {
  const child = spawn(nodeBin, ['--bind', `127.0.0.1:${port}`, '--id', NODE_ID, '--stats', '0', ...words], { stdio: ['ignore', 'pipe', 'inherit'] });
  await new Promise((done, failed) => {
    createInterface({ input: child.stdout }).on('line', (line) => line.includes('listening') && done());
    child.on('exit', (code) => failed(new Error(`the node exited with ${code} before it listened`)));
  });
  return child;
}

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.wasm': 'application/wasm', '.json': 'application/json', '.ico': 'image/x-icon', '.png': 'image/png', '.svg': 'image/svg+xml' };

/**
 * Serves the files of a directory, `dir` of what this gives, which a case may change, with the headers above,
 * and passes every WebSocket upgrade and every request for an avatar file, an exterior or an index of blocks on to the node. `asked` is every request for a file, as `200 /sw.js`.
 */
async function startWeb(dir, nodePort) {
  const web = { dir, asked: [] };
  const server = createServer((request, response) => {
    // A local tool probes loopback ports with a plain GET and publishes those that answer. Its probes get no answer.
    if (request.headers['user-agent'] === 'devhub') return request.socket.destroy();
    const { pathname } = new URL(request.url, 'http://127.0.0.1');
    if (pathname.startsWith('/blobs/') || pathname.startsWith('/blocks/')) {
      get(`http://127.0.0.1:${nodePort}${pathname}`, (answer) => {
        web.asked.push(`${answer.statusCode} ${pathname}`);
        answer.pipe(response.writeHead(answer.statusCode, answer.headers));
      }).on('error', () => response.destroy());
      return;
    }
    const file = join(web.dir, pathname === '/' ? 'index.html' : pathname);
    const found = existsSync(file) && statSync(file).isFile();
    const body = found ? gzipSync(readFileSync(file)) : 'not found\n';
    const tag = `"${createHash('sha256').update(body).digest('base64url')}"`;
    const status = !found ? 404 : request.headers['if-none-match'] === tag ? 304 : 200;
    web.asked.push(`${status} ${pathname}`);
    response.writeHead(status, {
      ...EVERY,
      ...(pathname.startsWith('/assets/') ? ASSET : pageHeaders(web, pathname)),
      ...(found ? { ETag: tag, 'Content-Encoding': 'gzip', 'Content-Type': pathname.startsWith('/agent/') ? 'text/plain; charset=utf-8' : TYPES[extname(file)] } : MISSING),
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

/**
 * Starts `mv-host` on a copy of the plate, with keys of its own and `words` after its own. With `filesPort` it serves the
 * files over HTTPS at that port of 127.0.0.1, with a certificate it signed itself. What it gives asks the host for its status.
 */
function startHost({ filesPort, words = [] } = {}) {
  const dir = mkdtempSync(join(own, 'host-'));
  const block = join(dir, 'plate');
  cpSync(resolve(root, 'packages/engine/tests/blocks/plate'), block, { recursive: true });
  const command = resolve(root, 'apps/host/bin/mv-host.mjs');
  const control = join(dir, 'control.sock');
  const child = spawn(process.execPath, [
    ...(filesPort === undefined ? [command] : [resolve(root, 'apps/host/tests/fixtures/files-host.mjs'), String(filesPort), join(dir, 'https')]), 'run', block, '--node', web.node, '--corner', CORNER, '--max-visitors', '8',
    '--key', join(dir, 'host.key'), '--rtc-bind', '127.0.0.1', '--control', control, ...words,
  ], { cwd: root, stdio: ['ignore', 'ignore', 'inherit'] });
  started.push(() => child.kill());
  return {
    stop: () => new Promise((done) => (child.once('exit', done), child.kill())),
    status: () => JSON.parse(execFileSync(process.execPath, [command, 'status', '--control', control, '--json'], { encoding: 'utf8' })),
  };
}

// ---- a page, and what it shows ----

/** Opens the page in a browser of its own, or in `context`. `said` is every error it writes to its console or throws, and every file it did not get. */
async function open(query, { context, before, url = web.url } = {}) {
  context ??= await browser.newContext({ viewport: { width: 1280, height: 720 }, reducedMotion: 'reduce' });
  const page = await context.newPage();
  const said = [];
  page.on('pageerror', (error) => said.push(`thrown: ${error.message}`));
  page.on('console', (message) => message.type() === 'error' && said.push(/^Failed to load resource/.test(message.text()) ? `${message.text()} ${message.location().url}` : message.text()));
  page.on('requestfailed', (request) => said.push(`${request.url()} ${request.failure()?.errorText}`));
  if (before) await page.addInitScript(before);
  await page.goto(`${url}?${query}`);
  return { page, said, context };
}

const panel = (page) => page.evaluate(() => document.getElementById('hud').textContent);

/** Waits until the page's panel has this in it. */
async function reads(page, what, pattern, ms = WAIT_MS) {
  await page.waitForFunction(({ source, flags }) => new RegExp(source, flags).test(document.getElementById('hud').textContent), { source: pattern.source, flags: pattern.flags }, { timeout: ms })
    .catch(async () => { throw new Error(`${what}: the panel does not say ${pattern} within ${ms / 1000} s but\n${await panel(page)}`); });
}

/**
 * Waits until the page is signed in at the wall and draws the block's outside.
 */
async function drawn(page, who) {
  await reads(page, who, /^node +signed in$/m);
  await reads(page, who, /outside \d+ vertices/);
}

/**
 * Walks straight on (or back, with `key` 's') until the page is inside the block, and then for `further`
 * milliseconds, at 3 m/s. The inside gets ready as the person heads for the wall, which lets them through once it is.
 */
async function walkIn(page, who, further = 0, key = 'w') {
  await page.keyboard.down(key);
  await page.waitForFunction(() => document.body.classList.contains('inside'), undefined, { timeout: WAIT_MS })
    .catch(async () => { throw new Error(`${who} did not get inside:\n${await panel(page)}`); });
  await sleep(further);
  await page.keyboard.up(key);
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

/**
 * What was said, or asked of the server, but for the drawings of blocks that cases before this one hosted: a node names a
 * block in its list for some seconds after it has gone, and a browser keeps that for half a minute (shared/proto/src/lists.rs).
 * For a case that hosts no block itself.
 */
const sinceGone = (lines) => lines.filter((line) => !(/\/blobs\/[0-9a-f]{64}\.bin/.test(line) && /404|ERR_ABORTED/.test(line)));
/** An index of blocks, which a page asks every node for whenever it is opened. */
const INDEX = /\/blocks\/-?\d+\/-?\d+\.bin/;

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
  // Look through the open front from six metres away, before starting a visit.
  const at = `node=${web.node}&at=32,22,180`;
  const boxes = { before: () => { if (window === top) localStorage.setItem('lobby.outlines', 'on'); } };
  const ann = await open(at, boxes);
  await ann.page.waitForSelector('#arrival', { state: 'detached', timeout: WAIT_MS });
  await reads(ann.page, 'the block before a visit', /^blocks +1 near$/m);
  await eyes(ann);
  const plain = await open(`${at}&safemode`, boxes);
  await reads(plain.page, 'the page in safe mode', /^blocks +1 near$/m);
  await plain.page.waitForSelector('#arrival', { state: 'detached', timeout: WAIT_MS });
  await eyes(plain);
  await sleep(500);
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
  // Bob faces ann and the street, and comes in backwards by the open front, since the room's other walls are solid,
  // past her to near the back wall.
  const bob = await open(`node=${web.node}&at=34,27,0`);
  await drawn(bob.page, 'bob');
  await eyes(bob);
  await walkIn(bob.page, 'bob', 2100, 's');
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

async function place() {
  const ann = await open(`node=${web.node}&at=32,58,0`);
  await reads(ann.page, 'ann', /^node +signed in$/m);
  await ann.page.waitForSelector('#arrival', { state: 'detached', timeout: WAIT_MS });
  await ann.page.keyboard.press('Tab');
  await ann.page.click('#own-tab');
  await ann.page.click('#own-place');
  await ann.page.waitForFunction(() => document.pointerLockElement !== null && !document.getElementById('placing').hidden, undefined, { timeout: WAIT_MS });
  // The first move after the mouse was given is not heard.
  await ann.page.mouse.move(640, 360);
  await ann.page.mouse.move(540, 360);
  await ann.page.mouse.down();
  await ann.page.mouse.move(760, 300, { steps: 8 });
  await sleep(300);
  await ann.page.mouse.up();
  await ann.page.keyboard.press('Enter');
  await ann.page.keyboard.press('Tab');
  await ann.page.waitForFunction(() => document.getElementById('own-state').textContent === 'Not online yet', undefined, { timeout: WAIT_MS });
  // The tablet opens on its home screen.
  if (await ann.page.isVisible('#own-tab')) await ann.page.click('#own-tab');
  const said = await ann.page.locator('#own-note').textContent();
  const [download] = await Promise.all([ann.page.waitForEvent('download'), ann.page.click('#own-online')])
    .catch(async (error) => { throw new Error(`no key file: ${error.message}; the tablet says "${await ann.page.locator('#own-said').textContent()}", the console ${ann.said.join('; ')}`); });
  check(download.suggestedFilename() === 'lobby-host.key', `the key file is called ${download.suggestedFilename()}`);
  check(/--corner -?\d+,-?\d+ every time/.test(await ann.page.locator('#own-message').inputValue()), 'the message names no corner');
  const bob = await open(`node=${web.node}&at=32,50,0`);
  await reads(bob.page, 'bob', /^blocks +none near$|^blocks +0 near$/m);
  check(!existsSync(join(page, 'runtime-check.html')), 'the check page is in the build');
  quiet(ann, bob);
  return said;
}

async function sculpt() {
  startHost();
  const plain = figure(), file = packSculpt({ ...plain, paint: strokesOf(paint, groupNames(plain.parts)) }), triangles = (plain.index.length / 3).toString();
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 }, reducedMotion: 'reduce' });
  await context.addInitScript((kept) => { if (window === top) localStorage.setItem('lobby.avatar.sculpt', kept); }, Buffer.from(file).toString('base64'));
  const ann = await open(`node=${web.node}&at=32,22,180`, { context });
  await reads(ann.page, 'ann', /^blocks +1 near$/m);
  await ann.page.waitForSelector('#arrival', { state: 'detached', timeout: WAIT_MS });
  await ann.page.keyboard.press('Tab');
  await ann.page.click('#avatar-tab');
  await ann.page.waitForFunction((triangles) => document.getElementById('avatar-preview').getAttribute('aria-label').startsWith(`Wearing · sculpted · ${triangles} `), triangles, { timeout: WAIT_MS })
    .catch(async () => { throw new Error(`the tablet says "${await ann.page.getAttribute('#avatar-preview', 'aria-label')}", the console ${ann.said.join('; ')}`); });
  // The preview is of the figure as it was painted: its coat, its skin and its boots are in it.
  const shown = () => {
    const canvas = document.querySelector('#avatar-preview canvas'), data = canvas?.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data, has = [0, 0, 0];
    for (let i = 0; data && i < data.length; i += 4) {
      const [red, green, blue, there] = data.subarray(i, i + 4);
      if (there < 200) continue;
      if (blue > red + 30) has[0]++;
      if (red > 190 && red > blue + 40) has[1]++;
      if (red > blue + 20 && red < 130) has[2]++;
    }
    return has.every((count) => count > 60);
  };
  await ann.page.waitForFunction(shown, undefined, { timeout: WAIT_MS });
  await picture(ann.page, 'sculpt-tablet');
  await ann.page.keyboard.press('Tab');
  await sleep(800);
  await picture(ann.page, 'sculpt-street');
  await walkIn(ann.page, 'ann', 600);
  await sleep(800);
  await picture(ann.page, 'sculpt-inside');
  quiet(ann);
  return `an avatar of ${file.length} bytes and ${triangles} triangles`;
}

async function files() {
  const at = `node=${web.node}&at=32,22,180`;
  // The certificate is the test's own, which no browser takes by itself.
  const trusting = () => browser.newContext({ viewport: { width: 1280, height: 720 }, reducedMotion: 'reduce', ignoreHTTPSErrors: true });
  const host = startHost({ filesPort: await freePort() });
  const ann = await open(at, { context: await trusting() });
  await reads(ann.page, 'ann', /^blocks +1 near$/m);
  await walkIn(ann.page, 'ann');
  const { https, counters } = host.status();
  check(/^https:\/\/127\.0\.0\.1:\d+$/.test(https.address) && https.files > 0 && https.links === 1, `the files and the link did not come over HTTPS: ${JSON.stringify(https)}`);
  check(web.asked.includes(`200 ${FILES_FRAME_PATH}`), 'the page did not load the frame that fetches files');
  quiet(ann);
  await ann.context.close();
  await host.stop();

  // Nothing listens at the address this one tells of.
  const [nothing, behind] = [await freePort(), await freePort()];
  const alone = startHost({ words: ['--files', `${behind}@https://127.0.0.1:${nothing}/plate`] });
  const bob = await open(at, { context: await trusting() });
  await reads(bob.page, 'bob', /^blocks +1 near$/m);
  await walkIn(bob.page, 'bob');
  const { https: unused, counters: linked } = alone.status();
  check(unused.files === 0 && unused.links === 0 && linked.blobBytesSent > counters.blobBytesSent, `the files did not come over the link: ${JSON.stringify({ unused, linked })}`);
  const other = bob.said.filter((line) => !line.includes('ERR_CONNECTION_REFUSED'));
  check(bob.said.length > other.length && other.length === 0, `bob's console says:\n${bob.said.join('\n')}`);
  await bob.context.close();
  return `${https.files} files of ${https.bytes} bytes over HTTPS, and ${linked.blobBytesSent} bytes over the link where that did not work`;
}

async function several() {
  const dir = mkdtempSync(join(own, 'several-'));
  const command = resolve(root, 'apps/host/bin/mv-host.mjs');
  const [port, address] = [await freePort(), await freePort()];
  const [id, url] = web.node.split('@');
  writeFileSync(join(dir, 'world.json'), JSON.stringify({ nodes: [{ id, url }] }));
  const [x, z] = CORNER.split(',').map(Number);
  const entries = ['first', 'second'].map((name, index) => {
    cpSync(resolve(root, 'packages/engine/tests/blocks/plate'), join(dir, name), { recursive: true });
    const key = join(dir, `${name}.key`);
    const owner = /^identity (\S+)/.exec(execFileSync(process.execPath, [command, 'key', '--key', key], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }))[1];
    return { name, owner, folder: name, key, corner: [x + index * 40, z] };
  });
  const list = join(dir, 'list.json');
  const write = (blocks) => writeFileSync(list, JSON.stringify({ 'world': 'world.json', 'rtc-bind': '127.0.0.1', 'files': `${port}@https://127.0.0.1:${address}/blocks`, blocks }));
  write(entries);
  // The owner's web server in front of the host, with a certificate of its own that no browser takes by itself.
  const key = newKey();
  const front = createTlsServer({ key: key.export({ type: 'pkcs8', format: 'pem' }), cert: certificateFor('127.0.0.1', key, key, Date.now() - 86_400_000, Date.now() + 86_400_000), ALPNProtocols: ['http/1.1'] }, (socket) => {
    const to = connect(port, '127.0.0.1');
    socket.on('error', () => to.destroy()).pipe(to).on('error', () => socket.destroy()).pipe(socket);
  });
  await new Promise((done) => front.listen(address, '127.0.0.1', done));
  started.push(() => front.close());
  const control = join(dir, 'list.sock');
  const child = spawn(process.execPath, [command, 'serve', list, '--control', control], { cwd: root, stdio: ['ignore', 'ignore', 'inherit'] });
  started.push(() => child.kill());
  const ask = (word, ...words) => execFileSync(process.execPath, [command, word, '--control', control, ...words], { encoding: 'utf8' });

  const inside = await Promise.all(entries.map(async ({ name }, index) => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 720 }, reducedMotion: 'reduce', ignoreHTTPSErrors: true });
    const person = await open(`node=${web.node}&at=${x + 4 + index * 40},${z - 6},180`, { context });
    await reads(person.page, name, /^blocks +2 near$/m);
    await walkIn(person.page, name);
    return person;
  }));
  const { blocks } = JSON.parse(ask('status', '--json'));
  const each = blocks.map(({ name, host: { https, visitors, links } }) => [name, https.address, https.files > 0, https.links, visitors.length, links.open]);
  const wanted = entries.map(({ name }) => [name, `https://127.0.0.1:${address}/blocks/${name}`, true, 1, 1, 1]);
  check(JSON.stringify(each) === JSON.stringify(wanted), `the blocks stand as ${JSON.stringify(each)}`);

  write(entries.slice(1));
  check(ask('reload').trim() === 'stopped: first', 'the first block was not stopped');
  await inside[0].page.waitForFunction(() => !document.body.classList.contains('inside'), undefined, { timeout: WAIT_MS });
  await sleep(1000);
  check(await inside[1].page.evaluate(() => document.body.classList.contains('inside')), 'whoever was in the other block is out');
  await reads(inside[1].page, 'second', /^program .* host half answers, /m);
  quiet(inside[1]);
  return `two blocks at https://127.0.0.1:${address}/blocks/<name>, and one stays when the other goes`;
}

/** Somebody with no page, who stands at `at` and looks around: their network, over the node's address `node`. */
async function startPerson(node, at) {
  const { World } = await import('../../../packages/engine/World.ts');
  const { Network } = await import('../../../packages/engine/systems/Network.ts');
  const { createNodeTransport } = await import('../../../packages/engine/extras/transport/NodeTransport.ts');
  const world = new World();
  const network = world.register('network', Network);
  const transport = createNodeTransport({ bind: '127.0.0.1' });
  const [id, url] = node.split('@');
  await world.init({ transport, wasm: readFileSync(resolve(root, 'packages/engine/wasm/mv_client_web_bg.wasm')), identity: { rootSeed: randomBytes(32), deviceSeed: randomBytes(32) }, nodes: [{ id, url }] });
  const pose = new Float32Array(29);
  pose.set([at[0], 0, at[1]]);
  pose.set([at[0], 1.6, at[1]], 6);
  pose[12] = 1;
  const standing = setInterval(() => network.setPose(pose), 50);
  started.push(() => (clearInterval(standing), world.destroy(), transport.close()));
  return network;
}

async function avatars() {
  const [behind, port] = [await freePort(), await freePort()];
  const own = await startNode(behind, '--cdn-url', `https://127.0.0.1:${port}`);
  started.push(() => own.kill());
  const site = await startWeb(page, behind);
  started.push(site.close);

  // The cache asks the node each time, which is all the same to the page, and alters a byte of an avatar file if it is told to. It has the indexes of blocks too, which are not counted here.
  const cache = { asked: [], altered: false };
  const key = newKey();
  const day = 24 * 60 * 60 * 1000;
  const server = createSecureServer({ key: key.export({ type: 'pkcs8', format: 'pem' }), cert: certificateFor('127.0.0.1', key, key, Date.now() - day, Date.now() + 6 * day) }, async (request, response) => {
    const file = request.url.startsWith('/blobs/');
    if (!file && !request.url.startsWith('/blocks/')) return request.socket.destroy();
    const answer = await fetch(`http://127.0.0.1:${behind}${request.url}`);
    const body = Buffer.from(await answer.arrayBuffer());
    if (file && cache.altered) body[0] ^= 1;
    if (file) cache.asked.push({ line: `${answer.status} ${request.url}`, control: request.headers['cache-control'], origin: request.headers.origin, referer: request.headers.referer });
    response.writeHead(answer.status, Object.fromEntries(answer.headers)).end(body);
  });
  await new Promise((done) => server.listen(port, '127.0.0.1', done));
  started.push(() => (server.closeAllConnections(), server.close()));

  const ann = await startPerson(site.node, [32, 20]);
  const until = async (what, met) => {
    for (const end = Date.now() + WAIT_MS; !met(); await sleep(50)) check(Date.now() < end, `gave up waiting until ${what}: ${JSON.stringify({ cache, direct: direct() })}`);
  };
  const direct = () => site.asked.filter((line) => line.includes('/blobs/'));
  /** Has ann's file be these bytes, and tells the others when a page does (ClientPersonFiles). */
  const show = async (bytes) => {
    let ready;
    ann.on('avatarFileReady', (name) => (ready = name));
    const name = ann.setAvatarFile(bytes);
    await until('others can have the file', () => ready === name);
    ann.setAbout(new TextEncoder().encode(JSON.stringify({ avatarFile: `${name}:${bytes.length}` })));
    return `200 /blobs/${name}.bin`;
  };
  await until('ann is signed in', () => ann.nodes()[0]?.ready);
  const first = await show(randomBytes(60_000));

  // The certificate is the test's own, which no browser takes by itself.
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 }, ignoreHTTPSErrors: true });
  const bob = await open(`node=${site.node}&at=32,24,0`, { context, url: site.url });
  await until('the cache was asked', () => cache.asked.length === 1);
  await sleep(1_500);
  check(cache.asked.length === 1 && cache.asked[0].line === first, `the cache was asked ${JSON.stringify(cache.asked)}`);
  check(direct().length === 0, `the node was asked for what the cache gave: ${direct()}`);
  check(site.asked.includes(`200 ${FILES_FRAME_PATH}`), 'the page did not load the frame that fetches files');
  const { control, origin, referer } = cache.asked[0];
  check(origin === 'null' && referer === undefined, `the cache was told where the page is: ${JSON.stringify(cache.asked[0])}`);

  cache.altered = true;
  const second = await show(randomBytes(60_000));
  await until('the node was asked', () => direct().length === 1);
  await sleep(1_500);
  check(cache.asked.at(-1).line === second && cache.asked.length === 2 && direct().length === 1 && direct()[0] === second, `asked for the second file: ${JSON.stringify({ cache: cache.asked, direct: direct() })}`);
  check(bob.said.length === 0, `the console says:\n${bob.said.join('\n')}`);
  await bob.context.close();
  return `a file from the cache, asked with Cache-Control: ${control}, and one from the node when the cache altered it`;
}

async function blocked() {
  const at = `node=${web.node}&at=32,22,180`;
  const silent = await launch('--force-webrtc-ip-handling-policy=disable_non_proxied_udp');
  started.push(() => silent.close());
  const enter = async () => open(at, { context: await silent.newContext({ viewport: { width: 1280, height: 720 }, reducedMotion: 'reduce', ignoreHTTPSErrors: true }) });
  const host = startHost({ filesPort: await freePort() });
  const ann = await enter();
  await reads(ann.page, 'ann', /^blocks +1 near$/m);
  await walkIn(ann.page, 'ann');
  const { https, links } = host.status();
  check(https.links === 1 && links.open === 1, `the link is not over HTTPS: ${JSON.stringify({ https, links })}`);
  quiet(ann);
  await ann.context.close();
  await host.stop();

  const alone = startHost({ words: ['--files', 'off'] });
  const bob = await enter();
  await reads(bob.page, 'bob', /^blocks +1 near$/m);
  await bob.page.keyboard.down('w');
  const said = /VPN or your network/;
  await bob.page.waitForFunction((source) => new RegExp(source).test(document.getElementById('notice').textContent), said.source, { timeout: WAIT_MS })
    .catch(async () => { throw new Error(`the page says: '${await bob.page.textContent('#notice')}'\n${await panel(bob.page)}`); });
  check(alone.status().links.open === 0, 'a link opened without UDP');
  return `in over HTTPS with ${https.files} files, and where there is none: ${await bob.page.textContent('#notice')}`;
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
  await first.page.waitForSelector('#arrival', { state: 'detached', timeout: WAIT_MS });
  check(await first.page.title() === 'lobby', 'wrong page title');
  for (const tag of ['meta[property="og:title"]', 'meta[name="twitter:title"]']) {
    check(await first.page.getAttribute(tag, 'content') === 'lobby | the spatial web', `wrong link preview title for ${tag}`);
  }
  check(await first.page.isVisible('#tablet'), 'missing Lobby tablet');
  await first.page.keyboard.press('Tab');
  await first.page.waitForSelector('#launcher', { timeout: WAIT_MS });
  await first.page.keyboard.press('Tab');
  check(!await first.page.isVisible('#holder'), 'Tab left the tablet open');
  web.asked.length = 0;
  const second = await open(`node=${web.node}`, first);
  await reads(second.page, 'the second load', /^node +signed in$/m);
  await fetchedAll(second.page);
  // The spare sandbox (packages/engine/sandbox/sandboxes.ts) loads the frame's file once the page is idle, and that file,
  // like the page, is asked for again on every load: it had not changed either. So are the two pictures of the tablet's
  // Home, which is laid out behind the arrival screen (`.loading #holder` in index.html).
  const unchanged = ['304 /sandbox.html', '304 /orbit.svg', '304 /icon-512.png'];
  const files = web.asked.filter((line) => !(line.startsWith('200') && INDEX.test(line)));
  const again = files.filter((line) => !unchanged.includes(line));
  check(again.join() === '304 /' && files.length - again.length <= unchanged.length, `the second load asked for ${web.asked.join(', ')}`);
  quiet(first, second);

  // A script on the page reaches no address that the world file beside it does not name: neither a WebSocket nor
  // fetch, so that what it may read does not leave (deploy/page-policy.mjs).
  const elsewhere = new URL(url);
  const blocked = await second.page.evaluate(async (http) => {
    const seen = [];
    document.addEventListener('securitypolicyviolation', (event) => seen.push(`${event.violatedDirective} ${event.blockedURI}`));
    try {
      new WebSocket(http.replace(/^http/, 'ws'));
    } catch (error) {
      seen.push(`thrown ${error.name}`);
    }
    await fetch(http).catch(() => {});
    await new Promise((later) => setTimeout(later, 500));
    return seen;
  }, elsewhere.href);
  check(blocked.filter((line) => /^connect-src /.test(line)).length === 2, `a script on the page reached ${elsewhere.host}: ${blocked.join('; ')}`);

  // Nothing on the page makes text into script or HTML: no eval, and innerHTML throws (Trusted Types).
  const made = await second.page.evaluate(() => {
    const tried = (doing) => {
      try {
        doing();
        return 'ran';
      } catch (error) {
        return error.name;
      }
    };
    // In a timer: what the test itself evaluates is let through, and only the page's own calls show the policy.
    return new Promise((done) => setTimeout(() => done({ evaluated: tried(() => (0, eval)('1')), html: tried(() => { document.createElement('div').innerHTML = '<b>x</b>'; }), frame: tried(() => { document.createElement('iframe').srcdoc = '<b>x</b>'; }) })));
  });
  check(made.evaluated === 'EvalError' && made.html === 'TypeError' && made.frame === 'TypeError', `the page made text into script or HTML: ${JSON.stringify(made)}`);

  // The frame's file opened by itself has no origin, and its script does nothing there.
  const alone = await browser.newPage();
  await alone.goto(new URL(FRAME_PATH, web.url).href);
  const origin = await alone.evaluate(() => self.origin);
  check(origin === 'null', `the frame's file opened by itself has the origin ${origin}`);
  await alone.close();
  return 'in a frame of its own alone, the second load asked for /, the frame file and the two pictures of Home alone, which had not changed, nothing elsewhere, no text made into script or HTML, and the frame has no origin even by itself';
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
    await old.page.waitForFunction(() => Number(document.getElementById('coords').textContent.split('Z ')[1]) >= 27, undefined, { timeout: WAIT_MS });
    await old.page.keyboard.up('w');
    await drawn(old.page, 'the open page at the block');
    await walkIn(old.page, 'the visitor with the old page');
    old.said.splice(0, Infinity, ...old.said.filter((text) => !text.startsWith('WebSocket connection to')));
    // The frame a program runs in is a file that every build has, at the same address and speaking the same way
    // (packages/engine/sandbox/inside/frame.js), so the open page takes the new build's.
    const others = web.asked.filter((line) => !/^(200|304) \/sandbox\.html$/.test(line));
    check(others.length === 0, `the open page asked for ${others.join(', ')}`);
    const fresh = await open(`node=${web.node}&at=32,27,180`);
    await drawn(fresh.page, 'a page of the new build');
    await walkIn(fresh.page, 'a page of the new build');
    quiet(old, fresh);
    const scripts = web.asked.filter((line) => line.endsWith('.js')).length;
    return `the open page visited the block without asking for a file, and a new page took ${scripts} scripts of the new build`;
  } finally {
    web.dir = before;
  }
}

async function list() {
  const before = web.dir;
  const file = readFileSync(resolve(root, 'world.json'), 'utf8');
  const answer = await fetch(`${web.url}world.json`);
  check(await answer.text() === file, 'the list beside the page is not that of the repository');
  const { nodes } = JSON.parse(file);
  check(nodes.length > 0, 'the repository lists no node, so this case shows nothing');

  const dir = join(own, 'list');
  cpSync(before, dir, { recursive: true });
  const gone = await Promise.all(nodes.map(async (_, n) => ({ id: (0xe0 + n).toString(16).repeat(32), url: `ws://127.0.0.1:${await freePort()}` })));
  let changed = 0;
  for (const name of readdirSync(join(dir, 'assets')).filter((name) => name.endsWith('.js'))) {
    const path = join(dir, 'assets', name);
    const text = readFileSync(path, 'utf8');
    const other = nodes.reduce((now, { id, url }, n) => now.replaceAll(id, gone[n].id).replaceAll(url, gone[n].url), text);
    if (other !== text) changed += 1;
    writeFileSync(path, other);
  }
  check(changed === 1, `${changed} files of the page have the world's nodes in them`);
  const [id, url] = web.node.split('@');
  writeFileSync(join(dir, 'world.json'), JSON.stringify({ page: 'https://elsewhere.example', nodes: [{ id, url }] }));
  try {
    web.dir = dir;
    web.asked.length = 0;
    const { page, said } = await open('');
    await reads(page, 'the page', /^node +signed in$/m);
    const asked = web.asked.filter((line) => line.endsWith('/world.json'));
    check(asked.join() === '200 /world.json', `the page asked for the list so: ${asked.join(', ')}`);
    // The nodes it was made with are not in the list beside it, so its policy refuses them, and a browser says so of
    // every connection.
    const wrong = sinceGone(said).filter((text) => !gone.some((node) => text.startsWith(`Connecting to '${node.url}/' violates`)));
    check(wrong.length === 0, `the console says:\n${wrong.join('\n')}`);
    return `a page made with ${nodes.length} nodes that are gone signed in to the one that the list beside it names`;
  } finally {
    web.dir = before;
  }
}

async function worker() {
  const before = web.dir;
  const old = join(own, 'old');
  mkdirSync(old, { recursive: true });
  web.before = old;
  // The app as it was: pages from the network, and a page that says so when there is none.
  // An icon of nothing, or the browser asks for /favicon.ico, which is not there.
  writeFileSync(join(old, 'index.html'), `<!doctype html><title>old</title><link rel="icon" href="data:,"><script>navigator.serviceWorker.register('/sw.js')</script>`);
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
    for (const lines of [now.said, web.asked]) lines.splice(0, Infinity, ...sinceGone(lines));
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
      // The version that is offered, also the lower ones the page goes down to: one that nobody speaks.
      if (bytes[0] === 0 && bytes.length > 1000) bytes[1] = 99;
      return send.call(this, bytes);
    };
  };
  const silentNode = `${NODE_ID}@ws://127.0.0.1:${silentPort}`;
  // The world file beside the page names these, or its policy would refuse them before the network could fail. One
  // that it does not name is refused so, and the page reads that as a node that is not there.
  const listed = [nowhere, nowhere.replaceAll('cd', 'ef'), silentNode, web.node].map((named) => named.split('@')[1]);
  const served = web.dir;
  const dir = join(own, 'nobody');
  cpSync(served, dir, { recursive: true });
  writeFileSync(join(dir, 'world.json'), JSON.stringify({ nodes: listed.map((url, n) => ({ id: (0xa0 + n).toString(16).repeat(32), url })) }));
  const refused = `${NODE_ID}@ws://127.0.0.1:${await freePort()}`;
  web.dir = dir;
  const told = await Promise.all([
    ['a node that is not there', `node=${nowhere}`, /disconnected/],
    ['two nodes that are not there', `node=${nowhere}&node=${nowhere.replaceAll('cd', 'ef')}`, /disconnected/],
    ['a silent node', `node=${silentNode}`, /disconnected/],
    ['a node of another version', `node=${web.node}`, /lost \(rejected: UnsupportedVersion\)/, otherVersion],
    ['a node the policy refuses', `node=${refused}`, /not found \(no connection can be made .*the page may not connect/],
  ].map(async ([what, query, why, before]) => {
    const { page, said } = await open(query, { before });
    const began = Date.now();
    await page.waitForFunction(() => !document.getElementById('offline').hidden && document.getElementById('population').textContent === 'Offline', undefined, { timeout: 20_000 })
      .catch(async () => { throw new Error(`${what}: after 20 s the strip says ${await page.textContent('#population')}\n${await panel(page)}`); });
    const seconds = ((Date.now() - began) / 1000).toFixed(0);
    await reads(page, what, new RegExp(`^node +${why.source}`, 'm'));
    await reads(page, what, /^fps /m);
    check(await page.evaluate(() => document.body.classList.contains('loading') && !!document.getElementById('arrival')),
      `${what}: a missing reply was treated as an empty neighbourhood`);
    if (what === 'a silent node') {
      await page.locator('#startup a[href*="safemode"]').click({ timeout: 15_000 });
      await page.waitForFunction(() => location.search.includes('safemode') && !document.body.classList.contains('loading'),
        undefined, { timeout: 15_000 });
    }
    const wrong = said.filter((text) => !text.startsWith('WebSocket connection to') && !text.startsWith(`Connecting to '${refused.split('@')[1]}/' violates`) && !INDEX.test(text));
    check(wrong.length === 0, `${what}: the console says:\n${wrong.join('\n')}`);
    return `${what} (${seconds} s)`;
  })).finally(() => {
    web.dir = served;
  });
  return `arrival held with offline diagnostics and safe mode available, tested with ${told.join(', ')}`;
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

async function agent() {
  for (const [name, source] of [
    ['SKILL.md', 'skills/lobby/SKILL.md'],
    ['AGENTS.md', 'docs/build.md'],
    ['program.d.ts', 'packages/engine/program.d.ts'],
  ]) {
    const response = await fetch(new URL(`agent/${name}`, web.url));
    check(response.ok && response.headers.get('content-type')?.startsWith('text/plain'), `${name} was not served as text`);
    const expected = readFileSync(join(root, source), 'utf8');
    const actual = await response.text();
    // Only the two generated guides carry a release header. The skill starts with its YAML front matter.
    check(name === 'SKILL.md' ? actual === expected : actual.endsWith(expected), `wrong contents for ${name}`);
  }
  return 'the skill and both guides match this release';
}

const cases = { agent, visit, place, sculpt, files, several, avatars, blocked, headers, deploy, list, worker, nobody, first };
const named = process.argv.slice(2);
for (const name of named) {
  if (!(name in cases)) {
    console.error(`no case is called ${name}; there are: ${Object.keys(cases).join(', ')}`);
    process.exit(1);
  }
}

const nodePort = await freePort();
let node = await startNode(nodePort);
const page = await build('page');
const web = await startWeb(page, nodePort);
const launch = (...more) => chromium.launch({ args: [...(process.env.CHROMIUM_ARGS ?? '').split(' ').filter(Boolean), ...more] });
const browser = await launch();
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
