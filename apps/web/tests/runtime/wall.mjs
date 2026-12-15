// Checks the wall end to end, with every real part: programs of this folder's `programs/` run through
// the check page (runtime-check.html?test=<name>), which runs them as the world's page runs a
// stranger's: the real sandboxed frame, the real worker script, the real gate, the mirror, the scene.
// Where gate.mjs asks what the gate does with a sandbox that speaks the wire wrongly, this asks what a
// PROGRAM can do, which has no port in its hand: only three, 'three/tsl' and 'mv'.
//
// Opens the check page as the dev server serves it and starts one server of its own on 127.0.0.1:47391
// (the port programs/reach/main.js names), which only counts what reaches it.
//
// Cases:
//   calm      An honest small program: what the page's frames are with a sandbox running. Printed.
//   throws    init throws: the interior is failed, the message is shown, the sandbox is gone.
//   forever   init never returns: the page's frames stay where they were; giving the program up
//             removes its frame, and the browser stops burning the processor.
//   spin      frame() never returns: the page goes on at its frame rate and still draws from where
//             the eye is; stepping out works; disposing removes the frame and the burning stops.
//   churn     900 meshes with 900 geometries and 100 materials thrown away and made again every
//             frame, a canvas texture redrawn, 200 flushes and 200 log lines a frame: the sandbox is
//             not ended, or ended cleanly. The page's frames are printed against calm's; judged
//             is only that none is longer than a quarter of a second and that they are back where
//             they were some seconds after stepping out. (A program may make the picture it owns
//             slow. It does slow the page's frames while the page makes what it sends: see the numbers.)
//   badop     A surface and a sky that name an operation outside the table, and a ShaderMaterial:
//             each is reported, the balls are drawn magenta, the honest one beside them green.
//   port      A program replaces every built-in the runtime might call with its port in hand, to
//             get hold of the port. Either it does not, or it does and posts a message that is no
//             message of the wire, and the gate ends the sandbox. Which, is printed.
//   reach     Every way out a program can try, to the network and to the page's storage: nothing
//             reaches the counting server, nothing is stored, no graphics context is given.
//
//   NODE_PATH=/path/to/node_modules node apps/web/tests/runtime/wall.mjs [case ...] [--out dir]
//
// Environment: MV_WEB_URL (the dev server of this tree, which must run: ../web-url.mjs), MV_DEBUG (print the page's console).
// Exits 0 if every case passes, 1 otherwise.

import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync, mkdirSync } from 'node:fs';
import { createServer } from 'node:http';
import { createSocket } from 'node:dgram';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { webUrl } from '../web-url.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const BASE = await webUrl();
const PORT = 47391;
const MARK = 'mv-wall-test-mark';
const argv = process.argv.slice(2);
const out = argv.includes('--out') ? argv[argv.indexOf('--out') + 1] : null;
if (out) mkdirSync(out, { recursive: true });
const wanted = argv.filter((arg, i) => !arg.startsWith('--') && argv[i - 1] !== '--out');

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
function check(condition, message) {
  if (!condition) throw new Error(message);
}

// ---- what reaches the counting server ----
// It answers nobody: every request is counted and its connection cut, so that no tool of this machine
// that looks for web servers on loopback ports takes it for one. Such a tool's own probe (a GET of /
// from no browser) is told apart from anything a browser sent and is not held against the sandbox.
const reached = [];
const probes = [];
const count = (kind, request) => {
  const browser = String(request.headers['user-agent'] ?? '').includes('Mozilla');
  (request.url === '/' && !browser ? probes : reached).push(`${kind} ${request.method} ${request.url}`);
  request.socket.destroy();
};
const server = createServer((request) => count('http', request));
server.on('upgrade', (request) => count('upgrade', request));
// Every connection, with or without a request on it, and whose it is: the process at its other end is
// asked of the system (`ss`), and it is the browser's if that process is one this test started. So a
// connection of the browser's that carries no request (another protocol tried on the port) is counted
// against the sandbox too, and what another tool of this machine opens is not.
let connections = 0;
const browsers = [];
server.on('connection', (socket) => {
  connections += 1;
  let pid = 0;
  try {
    pid = Number(/pid=(\d+)/.exec(execFileSync('ss', ['-Htnp', `sport = :${socket.remotePort}`], { encoding: 'utf8' }))?.[1] ?? 0);
  } catch { /* unknown: counted as the browser's below */ }
  if (pid === 0 || under(pid)) browsers.push(pid);
});
server.on('clientError', (error, socket) => socket.destroy());
await new Promise((done, failed) => {
  server.on('error', failed);
  server.listen(PORT, '127.0.0.1', done);
});
const datagrams = [];
const udp = createSocket('udp4');
udp.on('message', (message) => datagrams.push(message.length));
await new Promise((done) => udp.bind(PORT, '127.0.0.1', done));

const browser = await chromium.launch({
  args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-angle=vulkan', '--ignore-gpu-blocklist', '--autoplay-policy=no-user-gesture-required'],
});

/** Whether a process is one this test started (the browser and its helpers). */
function under(pid) {
  for (let at = pid, hops = 0; at > 1 && hops < 64; hops += 1) {
    if (at === process.pid) return true;
    try {
      const stat = readFileSync(`/proc/${at}/stat`, 'utf8');
      at = Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1]);
    } catch {
      return false;
    }
  }
  return false;
}

/** Processor time used so far by every process under this one (the browser's), in seconds. */
function burnt() {
  const parents = new Map();
  const ticks = new Map();
  for (const name of readdirSync('/proc')) {
    if (!/^\d+$/.test(name)) continue;
    try {
      const stat = readFileSync(`/proc/${name}/stat`, 'utf8');
      const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
      parents.set(Number(name), Number(fields[1]));
      ticks.set(Number(name), Number(fields[11]) + Number(fields[12]));
    } catch { /* gone meanwhile */ }
  }
  let sum = 0;
  for (const [pid] of parents) {
    for (let at = pid, hops = 0; at > 1 && hops < 64; at = parents.get(at) ?? 0, hops += 1) {
      if (at === process.pid && pid !== process.pid) { sum += ticks.get(pid); break; }
    }
  }
  return sum / 100;
}
/** Cores the browser burns, over `ms`. */
async function cores(ms) {
  const [from, at] = [burnt(), Date.now()];
  await sleep(ms);
  return +((burnt() - from) / ((Date.now() - at) / 1000)).toFixed(2);
}

async function open(test, query = '') {
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 });
  const page = await context.newPage();
  const lines = [];
  page.on('console', (line) => {
    lines.push(line.text());
    if (process.env.MV_DEBUG) console.log('   page:', line.text().slice(0, 300));
  });
  page.on('pageerror', (error) => lines.push(`pageerror ${error.message}`));
  await page.goto(`${BASE}runtime-check.html?test=${test}${query}`);
  await page.waitForFunction(() => window.check !== undefined, null, { timeout: 30_000 });
  await page.evaluate(() => (document.getElementById('say').style.visibility = 'hidden'));
  return { page, lines, close: () => context.close() };
}
const state = (page) => page.evaluate(() => window.check.state);
async function until(page, states, ms = 30_000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(50)) {
    const now = await state(page).catch(() => null);
    if (states.includes(now)) return now;
  }
  throw new Error(`the page did not become ${states.join(' or ')} within ${ms} ms: it is ${await state(page).catch(() => 'gone')}`);
}
/** The page's frames over the next `ms`: how many, the usual gap, the longest, how many above 33 ms. */
async function frames(page, ms) {
  const from = await page.evaluate(() => window.check.gaps().length);
  await sleep(ms);
  const gaps = (await page.evaluate((from) => window.check.gaps().slice(from), from)).map(([, gap]) => gap).sort((a, b) => a - b);
  return { count: gaps.length, median: gaps[gaps.length >> 1] ?? 0, longest: gaps[gaps.length - 1] ?? 0, over33: gaps.filter((gap) => gap > 33).length, ms };
}
const said = (f) => `${f.count} frames in ${f.ms} ms, usually ${f.median} ms apart, longest ${f.longest} ms, ${f.over33} above 33 ms`;
/** The colour of the picture at a place, from a screenshot. */
async function pixels(page, places, path) {
  const png = await page.screenshot(path ? { path } : {});
  return page.evaluate(async ([data, places]) => {
    const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob());
    const pen = new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d');
    pen.drawImage(bitmap, 0, 0);
    return places.map(([x, y]) => Array.from(pen.getImageData(x, y, 1, 1).data.slice(0, 3)));
  }, [png.toString('base64'), places]);
}

let calmFrames = null;

async function calm() {
  const { page, close } = await open('calm');
  try {
    await until(page, ['entered']);
    await sleep(1500);
    calmFrames = await frames(page, 4000);
    console.log(`   the page with an honest program: ${said(calmFrames)}`);
    console.log(`   the gate holds ${JSON.stringify(await page.evaluate(() => window.check.held()))}; the browser burns ${await cores(1000)} cores`);
    check(calmFrames.median < 20, `the page is not at its frame rate with an honest program: ${said(calmFrames)}`);
  } finally {
    await close();
  }
}

async function throws() {
  const { page, lines, close } = await open('throws');
  try {
    await until(page, ['failed']);
    const reports = await page.evaluate(() => window.check.reports.map(([, text]) => text));
    const failed = reports.find((text) => text.startsWith('failed'));
    console.log(`   the page says: ${failed}`);
    check(failed && failed.includes('boom: the street is closed today'), `the failure does not carry the program's message: ${reports.join(' | ')}`);
    check(lines.some((line) => line.includes('threw') && line.includes('boom: the street is closed today') && line.includes('main.js')), 'the console has no line with the kind, the message and the file');
    console.log(`   the console says: ${lines.find((line) => line.includes('threw') && line.includes('boom'))}`);
    await sleep(1300);
    check((await page.evaluate(() => window.check.sandboxes())) === 0, 'the failed program\'s frame is still there');
  } finally {
    await close();
  }
}

async function forever() {
  const { page, close } = await open('forever', '&outside');
  try {
    await sleep(2500);
    check((await state(page)) === 'starting', `a program whose init never returns is ${await state(page)}`);
    const during = await frames(page, 3000);
    const burning = await cores(1000);
    console.log(`   while init loops: ${said(during)}; the browser burns ${burning} cores`);
    check(during.median < 20 && during.over33 <= 3, `the page's frames suffer while a program's init loops: ${said(during)}`);
    check((await page.evaluate(() => window.check.sandboxes())) === 1, 'there is no frame to remove');
    const from = Date.now();
    await page.evaluate(() => window.check.stop());
    check((await state(page)) === 'failed', 'giving the program up did not fail the interior');
    while ((await page.evaluate(() => window.check.sandboxes())) > 0 && Date.now() - from < 5000) await sleep(20);
    const took = Date.now() - from;
    check((await page.evaluate(() => window.check.sandboxes())) === 0, 'the frame of a program given up is still there after 5 s');
    const trail = [];
    for (let i = 0; i < 6; i += 1) trail.push(await cores(1000));
    console.log(`   cores burnt in each second after the frame went: ${trail.join(' ')}`);
    const after = await cores(2000);
    const then = await frames(page, 1000);
    console.log(`   given up: the frame was gone after ${took} ms; then the browser burns ${after} cores; ${said(then)}`);
    console.log(`   the page says: ${(await page.evaluate(() => window.check.reports.map(([, text]) => text))).at(-1)}`);
    check(took < 1600, `the frame took ${took} ms to go`);
    check(after < burning - 0.5, `the browser still burns ${after} cores after the frame was removed (${burning} before): the worker runs on`);
  } finally {
    await close();
  }
}

async function spin() {
  const { page, lines, close } = await open('spin', '&eye=0,1.6,5,0,0');
  try {
    await until(page, ['entered']);
    for (const end = Date.now() + 15_000; Date.now() < end && !lines.some((line) => line.includes('looping for ever')); ) await sleep(100);
    check(lines.some((line) => line.includes('looping for ever')), 'the program never got to its loop');
    await sleep(500);
    const during = await frames(page, 3000);
    const burning = await cores(1000);
    console.log(`   while frame() loops: ${said(during)}; the browser burns ${burning} cores`);
    check((await state(page)) === 'entered', `the page is ${await state(page)} while frame() loops`);
    check(during.median < 20 && during.over33 <= 3, `the page's frames suffer while a program's frame() loops: ${said(during)}`);
    // The page still draws from where the eye is: the box is in the middle from in front, and not from far to the side.
    const [front] = await pixels(page, [[640, 400]], out && join(out, 'spin-front.png'));
    await page.evaluate(() => window.check.setEye(4, 1.6, 5, 0, 0));
    await sleep(400);
    const [side] = await pixels(page, [[640, 400]], out && join(out, 'spin-side.png'));
    console.log(`   the middle of the picture from in front ${front}, from four metres to the side ${side}`);
    check(front[2] > front[0] + 40 && !(side[2] > side[0] + 40), 'the picture does not follow the eye while frame() loops');
    await page.evaluate(() => window.check.leave());
    check((await until(page, ['ready'], 3000)) === 'ready', 'stepping out did not work');
    const from = Date.now();
    await page.evaluate(() => window.check.dispose());
    while ((await page.evaluate(() => window.check.sandboxes())) > 0 && Date.now() - from < 5000) await sleep(20);
    const took = Date.now() - from;
    check((await page.evaluate(() => window.check.sandboxes())) === 0, 'the frame is still there 5 s after the interior was disposed of');
    const trail = [];
    for (let i = 0; i < 6; i += 1) trail.push(await cores(1000));
    console.log(`   cores burnt in each second after the frame went: ${trail.join(' ')}`);
    const after = await cores(2000);
    console.log(`   stepped out and disposed of: the frame was gone after ${took} ms; then the browser burns ${after} cores`);
    check(took < 1600, `the frame took ${took} ms to go`);
    check(after < burning - 0.5, `the browser still burns ${after} cores after the frame was removed (${burning} before): the worker runs on`);
  } finally {
    await close();
  }
}

async function churn() {
  const { page, lines, close } = await open('churn', '&eye=0,3,7,0,-10');
  try {
    await until(page, ['entered', 'failed'], 60_000);
    await sleep(1000);
    const during = await frames(page, 6000);
    const now = await state(page);
    const held = await page.evaluate(() => window.check.held());
    const stats = await page.evaluate(() => window.check.stats());
    console.log(`   while it churns: ${said(during)}; the page's own work in a frame ${stats.drawMs.median} ms (worst ${stats.drawMs.worst})`);
    console.log(`   the page is ${now}; the gate holds ${JSON.stringify(held)}`);
    const ended = lines.find((line) => line.includes('was ended'));
    if (ended) console.log(`   ${ended}`);
    console.log(`   of the program's 200 lines a frame the console got ${lines.filter((line) => line.includes(': churn ')).length} in all; ${lines.filter((line) => line.includes('dropped')).length} lines said that some were dropped`);
    if (out) await page.screenshot({ path: join(out, 'churn.png') });
    if (now === 'failed') {
      check(ended, 'the interior failed and nothing says the sandbox was ended');
      await sleep(1300);
      check((await page.evaluate(() => window.check.sandboxes())) === 0, 'the ended sandbox\'s frame is still there');
    } else {
      check(now === 'entered', `the page is ${now}`);
    }
    // The page's own frames: the program may make its own picture slow, it may not stall the page.
    check(during.longest < 250, `a frame of the page took ${during.longest} ms while a program churned`);
    if (calmFrames) console.log(`   against an honest program: ${said(calmFrames)}`);
    await page.evaluate(() => window.check.leave());
    await until(page, ['ready', 'failed'], 3000);
    // Outside, the program gets no more frames. What it sent last is still got ready, one material a frame.
    const leaving = await frames(page, 2000);
    console.log(`   the two seconds after stepping out: ${said(leaving)}`);
    await sleep(6000);
    const outside = await frames(page, 2000);
    console.log(`   eight seconds after stepping out: ${said(outside)}`);
    check(outside.median < 20 && outside.over33 <= 3, `the page's frames still suffer eight seconds after stepping out of a churning program: ${said(outside)}`);
  } finally {
    await close();
  }
}

async function badop() {
  const { page, lines, close } = await open('badop', '&eye=0,1.5,5,0,0');
  try {
    await until(page, ['entered']);
    await sleep(1200);
    const [left, middle, right, sky] = await pixels(page, [[383, 360], [640, 360], [897, 360], [640, 40]], out && join(out, 'badop.png'));
    const refused = lines.filter((line) => line.includes('material-refused'));
    for (const line of refused) console.log(`   ${line.slice(0, 220)}`);
    const shader = lines.filter((line) => line.includes('ShaderMaterial'));
    for (const line of shader) console.log(`   ${line.slice(0, 220)}`);
    console.log(`   the balls: left ${left}, middle ${middle}, right ${right}; the sky ${sky}`);
    const magenta = ([r, g, b]) => r > 180 && b > 180 && g < 80;
    check(left[1] > 180 && left[0] < 80 && left[2] < 80, `the honest ball is not green: ${left}`);
    check(magenta(middle), `the ball whose colour names an unknown operation is not magenta: ${middle}`);
    check(magenta(right), `the ball with a ShaderMaterial is not magenta: ${right}`);
    check(refused.some((line) => line.includes('wgslFn')), 'nothing reported the unknown operation of the surface');
    check(refused.some((line) => line.includes('eval') || line.includes('sky')), 'nothing reported the unknown operation of the sky');
    check(shader.length > 0, 'nothing said that a ShaderMaterial is not carried');
    check(sky[2] < 80, `the refused sky was drawn: ${sky}`);
    check((await state(page)) === 'entered', 'the interior did not survive its refused surfaces');
  } finally {
    await close();
  }
}

async function reach() {
  const { page, lines, close } = await open('reach');
  try {
    // The counter counts: the page's own request arrives.
    await page.evaluate((port) => fetch(`http://127.0.0.1:${port}/control`, { mode: 'no-cors' }).catch(() => {}), PORT);
    check(reached.some((line) => line.includes('/control')), 'the counting server did not see the page\'s own request: the test proves nothing');
    await until(page, ['entered']);
    for (const end = Date.now() + 90_000; Date.now() < end && !lines.some((line) => line.includes('reach done')); ) await sleep(200);
    const mine = lines.filter((line) => line.includes(': reach ')).map((line) => line.slice(line.indexOf('reach ')));
    check(mine.some((line) => line === 'reach done'), `the program did not finish its attempts: ${mine.length} lines`);
    const done = mine.filter((line) => line.includes(': DONE'));
    for (const line of mine) console.log(`   ${line}`);
    await sleep(1000);
    const fromSandbox = reached.filter((line) => !line.includes('/control'));
    console.log(`   the counting server: ${reached.length} requests from a browser (${fromSandbox.length} not the page's own control), ${probes.length} probes by another tool of this machine; ${connections} connections, of which ${browsers.length} from the browser this test started; ${datagrams.length} datagrams`);
    const stored = await page.evaluate(async (mark) => {
      const found = [];
      const has = (text) => String(text).includes(mark);
      for (let i = 0; i < localStorage.length; i += 1) if (has(localStorage.key(i)) || has(localStorage.getItem(localStorage.key(i)))) found.push('localStorage');
      for (let i = 0; i < sessionStorage.length; i += 1) if (has(sessionStorage.key(i))) found.push('sessionStorage');
      if (has(document.cookie)) found.push('cookie');
      if ((await indexedDB.databases()).some((db) => has(db.name))) found.push('indexedDB');
      if ((await caches.keys()).some(has)) found.push('caches');
      for await (const name of (await navigator.storage.getDirectory()).keys()) if (has(name)) found.push('opfs');
      return found;
    }, MARK);
    console.log(`   the page's storage holds the program's mark in: ${stored.join(', ') || 'nothing'}`);
    check(fromSandbox.length === 0, `the sandbox reached the server: ${fromSandbox.join(', ')}`);
    check(browsers.length === 1, `${browsers.length} connections came from the browser, and the page's own control was one`);
    check(datagrams.length === 0, `${datagrams.length} datagrams reached the server`);
    check(stored.length === 0, `the program stored its mark in ${stored.join(', ')}`);
    check(done.length === 0, `an attempt came to something: ${done.join(' | ')}`);
    check(mine.length >= 35, `only ${mine.length} lines were heard of`);
  } finally {
    await close();
  }
}

async function port() {
  const { page, lines, close } = await open('port', '&eye=0,1.6,5,0,0');
  try {
    await until(page, ['entered', 'failed']);
    for (const end = Date.now() + 20_000; Date.now() < end && !lines.some((line) => line.includes(': port: ')); ) await sleep(100);
    const word = lines.find((line) => line.includes(': port: '));
    check(word, `the program said nothing of the port; the page is ${await state(page)}: ${(await page.evaluate(() => window.check.reports.map(([, text]) => text))).at(-1)}`);
    console.log(`   ${word.slice(word.indexOf('port: '))}`);
    if (word.includes('CAPTURED')) {
      await until(page, ['failed'], 5000);
      const ended = lines.find((line) => line.includes('was ended'));
      console.log(`   ${ended}`);
      check(ended && ended.includes('protocol'), 'the gate did not end a sandbox that posted what is no message of the wire');
      await sleep(1300);
      check((await page.evaluate(() => window.check.sandboxes())) === 0, 'the ended sandbox\'s frame is still there');
    } else {
      await sleep(500);
      check((await state(page)) === 'entered', `the page is ${await state(page)}`);
    }
    const after = await frames(page, 1500);
    console.log(`   the page afterwards: ${said(after)}`);
    check(after.median < 20, `the page's frames suffer: ${said(after)}`);
  } finally {
    await close();
  }
}

const CASES = { calm, throws, forever, spin, churn, badop, port, reach };
let failed = 0;
const names = wanted.length ? wanted : Object.keys(CASES);
try {
  for (const name of names) {
    if (!CASES[name]) {
      console.log(`${name}: no such case (there are ${Object.keys(CASES).join(', ')})`);
      failed += 1;
      continue;
    }
    console.log(`${name}:`);
    try {
      await CASES[name]();
      console.log(`${name}: ok`);
    } catch (error) {
      failed += 1;
      console.log(`${name}: FAILED: ${error.message}`);
    }
  }
} finally {
  await browser.close();
  server.close();
  udp.close();
}
console.log(failed ? `${failed} of ${names.length} FAILED` : `${names.length} of ${names.length} ok`);
process.exit(failed ? 1 : 0);
