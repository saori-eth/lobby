// Checks the page in a real browser against what a peer and a changing world can do to it.
//
// Launches headless Chromium and a private node with nobody on it, and opens the page as a dev server serves
// it: the checks reach into the page through `window.mv`, which only a dev build has (see src/main.ts).
//
// Cases:
//   text      A second page sends the first one text message on each channel of their link. Every message is
//             to be binary, and a text is taken for its UTF-8 bytes (src/net.ts). It must never be taken for
//             a number of bytes to make: the first page's WASM memory may not grow by it, and since the text
//             decodes to nothing the link is closed and opened again.
//   boxes     A made-up scene in a made-up bubble (src/content.ts): a thing lying flat on the ground still
//             gets a box, nothing is drawn outside the bubble, and when no node lists the bubble any more no
//             box counts as drawn.
//   arrivals  An avatar, a bubble and its content arrive in an empty world and leave again, three times. The
//             renderer builds nothing for them and gives nothing up (`World.keep` in src/world.ts): its count
//             of shader programs stays what it was before the first of them came. The longest frame of each
//             arrival is printed and not judged, since it depends on the machine.
//
// Run from the repository root, with the web client's dev server running (scripts/dev.sh runs one), after
// building the node:
//
//   cargo build -p mv-node
//   node apps/web/tests/page.mjs [case ...]
//
// With no case named, all of them run.
//
// Environment:
//   MV_WEB_URL    where the dev server serves the page. Default: http://127.0.0.1:7701/. Add `?webgl` to have
//                 the page draw with WebGL 2 where the browser has WebGPU.
//   MV_NODE       path of the built node. Default: target/debug/mv-node under CARGO_TARGET_DIR or the
//                 repository root.
//   NODE_PATH     must lead to a `playwright` package if Node cannot find one from this directory.
//   CHROMIUM_ARGS extra Chromium flags, space separated, e.g. --enable-unsafe-webgpu --use-angle=vulkan
//
// Exits 0 if every case passes, 1 otherwise.

import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { dirname, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../../..');
const targetDir = process.env.CARGO_TARGET_DIR ?? resolve(root, 'target');
const nodeBin = process.env.MV_NODE ?? resolve(targetDir, 'debug/mv-node');
if (!existsSync(nodeBin)) {
  console.error(`node not found at ${nodeBin}; run: cargo build -p mv-node`);
  process.exit(1);
}
const webUrl = process.env.MV_WEB_URL ?? 'http://127.0.0.1:7701/';

// How long the page may take to come up, and a link to open.
const WAIT_MS = 30_000;
const NODE_ID = 'cd'.repeat(32);

function check(condition, message) {
  if (!condition) throw new Error(message);
}

/** A port nothing listens on, for the private node. */
function freePort() {
  return new Promise((done, failed) => {
    const server = createServer();
    server.on('error', failed);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => done(port));
    });
  });
}

/** Starts the private node and waits until it listens. */
async function startNode() {
  const port = await freePort();
  const child = spawn(nodeBin, ['--bind', `127.0.0.1:${port}`, '--id', NODE_ID, '--stats', '0'], {
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  const lines = createInterface({ input: child.stdout });
  await new Promise((done, failed) => {
    lines.on('line', (line) => line.includes('listening') && done());
    child.on('exit', (code) => failed(new Error(`the node exited with ${code} before it listened`)));
  });
  return { child, address: `${NODE_ID}@ws://127.0.0.1:${port}` };
}

// Runs in the page before anything of its own: keeps every data channel and the client's WASM memory within
// reach of the checks.
function reachIn() {
  window.__links = [];
  const make = RTCPeerConnection.prototype.createDataChannel;
  RTCPeerConnection.prototype.createDataChannel = function (label, options) {
    const channel = make.call(this, label, options);
    let link = window.__links.find((known) => known.pc === this);
    if (!link) window.__links.push((link = { pc: this, channels: {} }));
    link.channels[label] = channel;
    return channel;
  };
  const stash = (result) => {
    const memory = (result.instance ?? result).exports?.memory;
    if (memory) window.__memory = memory;
    return result;
  };
  for (const name of ['instantiateStreaming', 'instantiate']) {
    const original = WebAssembly[name];
    WebAssembly[name] = (...args) => original.apply(WebAssembly, args).then(stash);
  }
}

/** The browser contexts the case that is running has opened, which are closed when it ends. */
const opened = [];

/**
 * Opens the page on the private node, as a person of its own, and waits for its first frames. Collects what
 * it throws.
 */
async function openPage(browser, node) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  opened.push(context);
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.addInitScript(reachIn);
  const url = new URL(webUrl);
  url.searchParams.set('node', node);
  await page.goto(url.href);
  await page.waitForFunction(() => window.mv && document.getElementById('hud').textContent.includes('fps'), null, {
    timeout: WAIT_MS,
  });
  return { page, errors };
}

/** Waits until the page's panel says it has one open link and one joined peer. */
function linked({ page }) {
  const one = () => {
    const panel = document.getElementById('hud').textContent;
    return /links\s+1 open/.test(panel) && /peers\s+1 joined/.test(panel);
  };
  return page.waitForFunction(one, null, { timeout: WAIT_MS });
}

async function text(browser, node) {
  const taker = await openPage(browser, node);
  const sender = await openPage(browser, node);
  const memory = () => taker.page.evaluate(() => window.__memory.buffer.byteLength);
  const report = [];
  for (const channel of ['blob', 'ctl', 'pose']) {
    await Promise.all([linked(taker), linked(sender)]);
    const before = await memory();
    // Read as a number of bytes to make, this would be a gigabyte.
    await sender.page.evaluate((label) => {
      const link = window.__links.find((known) => known.channels[label]?.readyState === 'open');
      link.channels[label].send('1000000000');
    }, channel);
    // The bytes decode to nothing, so the taker's state machine closes the link.
    const closed = await taker.page
      .waitForFunction(() => /links\s+0 open/.test(document.getElementById('hud').textContent), null, { timeout: WAIT_MS })
      .then(() => true, () => false);
    const grown = (await memory()) - before;
    check(grown < 1024 * 1024, `a text message on ${channel} grew the WASM memory by ${grown} bytes`);
    check(closed, `a text message on ${channel} did not close the link`);
    report.push(`${channel}: memory grew by ${grown} bytes`);
  }
  // And the link is opened again, as after any other broken message.
  await Promise.all([linked(taker), linked(sender)]);
  check(taker.errors.length === 0, `the page threw: ${taker.errors.join('; ')}`);
  return report.join(', ');
}

async function boxes(browser, node) {
  const { page, errors } = await openPage(browser, node);
  const seen = await page.evaluate(async () => {
    const { content, bubbles, world } = window.mv;
    const frames = async (count) => {
      for (let frame = 0; frame < count; frame += 1) await new Promise(requestAnimationFrame);
    };
    const host = 'b1'.padEnd(64, '0');
    // A bubble of 10 by 8 metres, 4 high, with its lowest corner at (2, -12).
    bubbles.seen(host, '10'.padEnd(64, '0'), Int32Array.from([2, -12, 10, 8, 4, 8]));
    const entity = (id, low, high) => ({
      id,
      blueprint: 0,
      position: [(low[0] + high[0]) / 2, low[1], (low[2] + high[2]) / 2],
      rotation: [0, 0, 0, 1],
      scale: 1,
      size: high.map((value, axis) => value - low[axis]),
      low,
      high,
      params: new Uint8Array(),
    });
    const entities = [
      entity(1, [1, 0, 1], [2, 1, 2]), // inside
      entity(2, [1, 0, 3], [6, 0.02, 7]), // a rug two centimetres thick, on the ground
      entity(3, [1, 0, 3], [6, 0.01, 7]), // one a centimetre thick
      entity(4, [8, 0, 6], [14, 9, 12]), // reaches out of the bubble on three sides
      entity(5, [20, 0, 20], [21, 1, 21]), // wholly outside
    ];
    content.known(host, { manifest: '1'.padStart(64, '0'), blobs: [], blueprints: [], entities }, new Uint8Array(5));
    await frames(3);
    const object = world.scene.getObjectByName(`content ${host}`);
    object.geometry.computeBoundingBox();
    const { min, max } = object.geometry.boundingBox;
    const drawn = {
      count: content.list()[0].drawn,
      corners: object.geometry.getAttribute('position').count,
      low: min.toArray(),
      high: max.toArray(),
    };
    // The node no longer lists the bubble while the scene is still known, as src/main.ts passes it on.
    bubbles.gone(host);
    content.placed(host);
    await frames(2);
    const unlisted = { count: content.list()[0].drawn, object: Boolean(world.scene.getObjectByName(`content ${host}`)) };
    content.gone(host);
    return { drawn, unlisted, left: content.list().length };
  });
  const { drawn, unlisted } = seen;
  check(drawn.count === 4, `4 of the 5 entities lie in the bubble, and ${drawn.count} have a box`);
  check(drawn.corners === 4 * 24, `4 boxes are 96 corners, and ${drawn.corners} are drawn`);
  const inside = drawn.low.every((value) => value >= 0) && drawn.high.every((value, axis) => value <= [10, 4, 8][axis]);
  check(inside, `the boxes reach from ${drawn.low} to ${drawn.high}, out of a bubble of 10, 4, 8`);
  check(Math.abs(drawn.low[1] - 0.02) < 1e-6, `the lowest edges are at ${drawn.low[1]} m, not lifted off the ground`);
  check(unlisted.count === 0 && !unlisted.object, `with the bubble unlisted, ${unlisted.count} boxes count as drawn`);
  check(seen.left === 0, 'a scene that is gone is still listed');
  check(errors.length === 0, `the page threw: ${errors.join('; ')}`);
  return `${drawn.count} boxes from ${drawn.low} to ${drawn.high}, none once the bubble is unlisted`;
}

async function arrivals(browser, node) {
  const { page, errors } = await openPage(browser, node);
  const rounds = await page.evaluate(async () => {
    const { world, avatars, bubbles, content } = window.mv;
    const frame = () => new Promise(requestAnimationFrame);
    const hex = (head) => head.padEnd(64, '0');
    const counts = () => {
      const { programs, geometries } = world.renderer.info.memory;
      return { programs, geometries };
    };
    // In front of the camera as the page starts.
    const pose = new Float32Array(29);
    pose.set([0, 0, -4], 0);
    pose.set([0, 1.6, -4], 6);
    pose[12] = 1;
    const thing = { id: 1, blueprint: 0, position: [1.5, 0, 1.5], rotation: [0, 0, 0, 1], scale: 1 };
    const entity = { ...thing, size: [1, 1, 1], low: [1, 0, 1], high: [2, 1, 2], params: new Uint8Array() };
    const scene = { manifest: hex('5c'), blobs: [], blueprints: [], entities: [entity] };
    const rounds = [];
    for (let round = 0; round < 3; round += 1) {
      for (let count = 0; count < 30; count += 1) await frame();
      const empty = counts();
      avatars.join(hex('01'), hex('08'));
      avatars.pose(hex('01'), pose, performance.now(), 100);
      avatars.pose(hex('01'), pose, performance.now() + 100, 100);
      bubbles.seen(hex('b1'), hex('10'), Int32Array.from([-6, -14, 12, 8, 4, 8]));
      content.known(hex('b1'), scene, new Uint8Array([1]));
      let longest = 0;
      let last = performance.now();
      for (let count = 0; count < 20; count += 1) {
        await frame();
        const now = performance.now();
        longest = Math.max(longest, now - last);
        last = now;
      }
      const full = counts();
      avatars.leave(hex('01'));
      content.gone(hex('b1'));
      bubbles.gone(hex('b1'));
      for (let count = 0; count < 5; count += 1) await frame();
      rounds.push({ empty, full, after: counts(), longest: Math.round(longest) });
    }
    return rounds;
  });
  for (const [round, { empty, full, after }] of rounds.entries()) {
    check(
      full.programs === empty.programs && after.programs === empty.programs,
      `in round ${round} the renderer held ${empty.programs} programs, ${full.programs} with the arrivals and ${after.programs} after them`,
    );
    check(full.geometries > empty.geometries, `in round ${round} nothing was drawn of the arrivals`);
    check(after.geometries === empty.geometries, `round ${round} left ${after.geometries - empty.geometries} geometries behind`);
  }
  check(errors.length === 0, `the page threw: ${errors.join('; ')}`);
  return `${rounds[0].empty.programs} programs throughout, longest frames ${rounds.map((round) => round.longest).join(', ')} ms`;
}

const cases = { text, boxes, arrivals };
const named = process.argv.slice(2);
for (const name of named) {
  if (!(name in cases)) {
    console.error(`no case is called ${name}; there are: ${Object.keys(cases).join(', ')}`);
    process.exit(1);
  }
}

const node = await startNode();
const browser = await chromium.launch({ args: (process.env.CHROMIUM_ARGS ?? '').split(' ').filter(Boolean) });
let failed = false;
for (const [name, run] of Object.entries(cases)) {
  if (named.length > 0 && !named.includes(name)) continue;
  try {
    console.log(`ok    ${name}: ${await run(browser, node.address)}`);
  } catch (error) {
    failed = true;
    console.log(`FAIL  ${name}: ${error.message}`);
  }
  // A page left open goes on drawing, and would slow the frames of the next case.
  for (const context of opened.splice(0)) await context.close();
}
await browser.close();
node.child.kill();
process.exit(failed ? 1 : 0);
