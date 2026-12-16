// Measures how long it takes from a key, and from a turn of the mouse, to the picture that shows it,
// while a block's program holds the visitor and while it does not.
//
// Held, a key goes down to the program in a tick, the program moves its visitor, and the page draws by
// the answer: through the gate, into the sandbox and back. Not held, the page's own controls do it. The
// program is programs/steer, served by a host of its own to the real page, whose person stands a few
// millimetres left of the line between a black and a white wall: the first picture that has moved or
// turned is white in its middle.
//
// For each press and each turn it takes
//   - the whole frames between the event and the picture that shows it: 0 is the very next one;
//   - the milliseconds from the event until the page had handed that picture to the GPU.
// The keyboard, the mouse and the screen add their own time to both. A key is pressed through the browser.
// A turn is an event the page makes itself at no particular moment of a frame: what a browser under test
// reports of a driven mouse while the pointer is locked goes there and back at once. A real mouse's turn
// waits for the next frame in the browser, where this one waits for it in the page.
//
//   NODE_PATH=/path/to/node_modules node apps/web/tests/runtime/control-lag.mjs [times]
//
// Environment: MV_WEB_URL (the dev server of this tree, which must run: ../web-url.mjs); MV_NODE or
// CARGO_TARGET_DIR (the built node, as for ../page.mjs). Nothing is judged but that every event is seen.

import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { TREE, webUrl } from '../web-url.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const TIMES = Number(process.argv[2] ?? 60);
const WAIT_MS = 30_000;
/** How long one event may take to the picture. */
const SEEN_MS = 2000;
const BASE = await webUrl();
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const pause = () => sleep(60 + Math.random() * 40);

const port = await new Promise((done) => {
  const server = createServer().listen(0, '127.0.0.1', () => {
    const { port } = server.address();
    server.close(() => done(port));
  });
});
const ID = 'cd'.repeat(32);
const address = `${ID}@ws://127.0.0.1:${port}`;
const own = mkdtempSync(join(tmpdir(), 'mv-lag-'));
const node = spawn(process.env.MV_NODE ?? join(process.env.CARGO_TARGET_DIR ?? join(TREE, 'target'), 'debug/mv-node'), ['--bind', `127.0.0.1:${port}`, '--id', ID, '--stats', '0'], { stdio: ['ignore', 'pipe', 'inherit'] });
let host;
let browser;
let failed = false;

/** Runs in the page: listens to the events and looks at the middle of every picture. */
function probe() {
  const { engine, world } = window.mv;
  const pen = new OffscreenCanvas(1, 1).getContext('2d', { willReadFrequently: true });
  const lag = (window.lag = { armed: null, open: null, seen: null, looking: false, white: false });
  const heard = (event) => {
    if (lag.armed === event.type && !event.repeat && (event.type === 'keydown' || event.movementX !== 0)) {
      lag.armed = null;
      lag.open = { at: event.timeStamp, frame: engine.frame };
    }
  };
  window.addEventListener('keydown', heard, true);
  window.addEventListener('mousemove', heard, true);
  // One more system, after all others: it is called when the tick has drawn its picture.
  const System = Object.getPrototypeOf(Object.getPrototypeOf(engine.hud));
  const eye = Object.create(System);
  eye.postTick = () => {
    const drawn = performance.now();
    // Reading a picture back holds the page up until the GPU is done, which no event is to wait for: it is only done where it is needed.
    if (!lag.open && !lag.looking) return;
    const canvas = world.renderer.domElement;
    pen.drawImage(canvas, canvas.width >> 1, canvas.height >> 1, 1, 1, 0, 0, 1, 1);
    lag.white = pen.getImageData(0, 0, 1, 1).data[0] > 127;
    if (!lag.open || !lag.white) return;
    lag.seen = { frames: engine.frame - lag.open.frame - 1, ms: drawn - lag.open.at };
    lag.open = null;
  };
  engine.systems.push(eye);
}

/** Puts the person back, just left of the line and facing it, and waits until the picture's middle is black. */
async function reset(page, held) {
  await page.waitForFunction(() => window.mv.player.body.velocity.lengthSq() === 0, null, { timeout: WAIT_MS });
  if (held) await page.keyboard.press('KeyR', { delay: 40 });
  await page.evaluate((held) => {
    const { blocks, player, world } = window.mv;
    const [block] = blocks.list();
    player.face(0, 0);
    if (!held) world.rig.position.set(block.min.x + block.size.x / 2 - 0.004, 0, block.min.z + block.size.z / 2 + 0.35);
    Object.assign(window.lag, { seen: null, looking: true, white: true });
  }, held);
  await page.waitForFunction(() => !window.lag.white, null, { timeout: WAIT_MS });
  await page.evaluate(() => (window.lag.looking = false));
  await pause();
}

/** Measures `TIMES` events of one kind, each begun by `go` and ended by `end`, and prints them. */
async function measure(page, held, what, type, go, end) {
  const all = [];
  let missed = 0;
  for (let time = 0; time < TIMES; time += 1) {
    await reset(page, held);
    await page.evaluate((type) => (window.lag.armed = type), type);
    await go();
    const seen = await page.waitForFunction(() => window.lag.seen, null, { timeout: SEEN_MS, polling: 20 }).then((handle) => handle.jsonValue(), () => null);
    if (seen) all.push(seen);
    else missed += 1;
    await end();
  }
  const count = {};
  for (const { frames } of all) count[frames] = (count[frames] ?? 0) + 1;
  const ms = all.map((one) => one.ms).sort((a, b) => a - b);
  const at = (part) => ms[Math.min(ms.length - 1, Math.floor(ms.length * part))]?.toFixed(1);
  console.log(`${held ? 'held by the program' : 'not held'}, ${what}: ${all.length} of ${TIMES} seen; whole frames before the picture that shows it ${JSON.stringify(count)}; ms to that picture: least ${at(0)}, usual ${at(0.5)}, nine of ten under ${at(0.9)}, most ${at(1)}`);
  if (missed) failed = true;
}

try {
  await new Promise((done, no) => {
    createInterface({ input: node.stdout }).on('line', (line) => line.includes('listening') && done());
    node.on('error', no);
    node.on('exit', (code) => no(new Error(`the node exited with ${code} before it listened`)));
  });
  host = spawn(process.execPath, [
    join(TREE, 'apps/host/bin/mv-host.mjs'), 'run', join(TREE, 'apps/web/tests/runtime/programs/steer'), '--node', address, '--corner', '28,28',
    '--max-visitors', '8', '--key', join(own, 'host.key'), '--rtc-bind', '127.0.0.1', '--control', join(own, 'control.sock'),
  ], { cwd: TREE, stdio: ['ignore', 'ignore', 'inherit'] });

  browser = await chromium.launch({ args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-angle=vulkan', '--ignore-gpu-blocklist'] });
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 })).newPage();
  page.on('pageerror', (error) => {
    failed = true;
    console.log(`the page threw: ${error.message}`);
  });
  await page.goto(`${BASE}?node=${encodeURIComponent(address)}`);
  await page.waitForFunction(() => window.mv?.blocks.count() > 0, null, { timeout: WAIT_MS });
  await page.evaluate(() => {
    const { blocks, player, world } = window.mv;
    const [block] = blocks.list();
    // The program shows the visitor's own eyes, so the page is to as well.
    player.distance = 0;
    world.rig.position.set(block.min.x + block.size.x / 2 - 0.004, 0, block.min.z + block.size.z / 2 + 0.35);
  });
  await page.waitForFunction(() => window.mv.interiors.list()[0]?.state === 'entered', null, { timeout: WAIT_MS });
  await page.evaluate(probe);
  await page.mouse.click(640, 360);
  await page.waitForFunction(() => document.pointerLockElement !== null, null, { timeout: WAIT_MS });
  const gaps = await page.evaluate(async () => {
    const at = [];
    for (let frame = 0; frame < 121; frame += 1) at.push(await new Promise(requestAnimationFrame));
    return at.slice(1).map((time, index) => time - at[index]).sort((a, b) => a - b);
  });
  console.log(`a frame is usually ${gaps[60].toFixed(1)} ms, at most ${gaps[119].toFixed(1)} ms, on ${await page.evaluate(() => window.mv.world.backend)}`);

  for (const held of [false, true]) {
    if (held) {
      await reset(page, false);
      await page.keyboard.press('KeyT', { delay: 40 });
      await page.waitForFunction(() => window.mv.interiors.steering, null, { timeout: WAIT_MS });
    }
    await measure(page, held, 'a key', 'keydown', () => page.keyboard.down('KeyD'), () => page.keyboard.up('KeyD'));
    const turn = () => page.evaluate(() => document.dispatchEvent(new MouseEvent('mousemove', { movementX: 100, bubbles: true })));
    await measure(page, held, 'a turn of the mouse', 'mousemove', turn, () => {});
    if ((await page.evaluate(() => window.mv.interiors.steering)) !== held) throw new Error(held ? 'the program lost its visitor while it was measured' : 'the program held its visitor while the page was measured');
  }
} catch (error) {
  failed = true;
  console.log(`failed: ${error.message}`);
} finally {
  await browser?.close();
  host?.kill();
  node.kill();
  rmSync(own, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
