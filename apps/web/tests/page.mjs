// Checks the page in a real browser against what a peer and a changing world can do to it.
//
// Launches headless Chromium, a private node with nobody on it and a dev server of its own on a free port,
// and opens the page as that server serves it: the checks reach into the page through `window.mv`, which
// only a dev build has (see src/main.ts). The cases that need what a block holds start a host of their
// own, `mv-host` (apps/host), run with the Node that runs this test, and have it serve a copy of
// dev/blocks/sample, or of the folder the case names, so that a case can edit the folder.
//
// Cases:
//   text      A second page sends the first one text message on each channel of their link. Every message is
//             to be binary, and a text is taken for its UTF-8 bytes (engine/transport/browser.ts). It must
//             never be taken for a number of bytes to make: the first page's WASM memory may not grow by it,
//             and since the text decodes to nothing the link is closed and opened again.
//   player    Two visitors switch cameras, crouch and wave. The other sees the same pose.
//   fly       One visitor jumps and flies, by the keys and by the touch button, and a second page draws
//             them in the air and back on the ground. Whatever way they look, from the open street and with
//             each side against a block, they are drawn in the third person in every frame.
//   arrivals  An avatar, a block and its outside arrive in an empty world and leave again, three times. The
//             renderer builds nothing for them and gives nothing up (`Graphics.keep` in
//             engine/systems/Graphics.ts): its count of shader programs stays what it was before the first of
//             them came. The longest frame of each arrival is printed and not judged, since it depends on the
//             machine.
//   geometry  The sample block, served by a real host: its program's `outside` is run in the sandbox and
//             drawn as one mesh, of as many vertices and triangles as the authoring kit's own check
//             (dev/blocks/check-outside.mjs) counts for the same folder. The panel says so, and no sandbox
//             is left, since the sample has no inside. Told of a narrower box for the block, as a node
//             would tell it, the page draws nothing of a program that was made for another box. And
//             nothing is drawn outside a block: the same mesh, handed to a made-up block with a narrower
//             box, shows nothing beyond it. A picture of the part that is cut off is the same with the
//             mesh and without it.
//   reload    The host's folder is edited while the page is inside. In every frame until the new mesh is
//             in, the old one is still drawn, and afterwards no sandbox frame is left in the document.
//   cache     With `?webgl`: the first approach makes one sandboxed frame, which is gone within a second
//             of the outside being drawn. The person walks away and back: the outside is drawn again and
//             no frame is made. Nor is one made after the page is loaded anew.
//   returns   The files of a block are kept in the browser. Two real hosts serve the same folder, each as its
//             own owner, and the hosts' own counters say what was sent. The first visit to one is sent every
//             file. The page loaded anew is sent nothing and asks for nothing. Once the folder has changed while
//             the page was away, the manifest and the file that changed are sent. The other owner's block is
//             sent whole, although the same bytes are kept, and so is each again once the browser has become
//             somebody else and after `?forget`. Before the page is loaded at the other owner's block, the
//             person walks there, with the files in the page's memory: they are not kept for that owner then.
//   stores    A browser's store that is not to be had, refuses, never answers, or is full, and one whose bytes
//             are wrong: the block comes from its host every time, over the one link. Wrong bytes are
//             replaced, so that the visit after is sent nothing. A visit that brings nothing new costs a full
//             store nothing of what it has. And what the store holds of one owner and of all of them is
//             bounded, what was used longest ago going first, also with two tabs.
//   safemode  With `?safemode` no program runs: no worker, no frame, no mesh, and the panel says why.
//   hideip    Two pages, one with `?hideip`. They are linked over the node, and that page never makes a
//             peer connection, also not when direct links are due to be tried again.
//   plate     The two ends of a block's program talk. A real host serves dev/blocks/plate and runs its
//             host half, and three pages run their copies of it. Everything is read from what a page
//             draws (its own mirror of the program's scene: the lamp's light, the ring on the plate,
//             the small lights above the other people), from its panel, and from what the page says of
//             the copy's talk (`programs.list()`); the host is asked with `mv-host status`.
//             Two people stand in the room and each is shown the other. One walks onto the plate with
//             the keyboard, and both see the lamp come on. A third arrives and finds it on: the whole
//             state came with the welcome. The host is told to reload: every copy is told offline and
//             welcomed again with the next epoch, and the lamp is off, since the state belongs to one
//             run of the host half. Another person switches the lamp on and the process the host half
//             runs in is killed: every copy is told offline, and the half the host starts in its place
//             welcomes it with the next epoch and the lamp off. Then the host itself is killed, as a
//             fault would end it: its block goes, and a page gives up the interior of a block that
//             went, so the copies end there and the panel says so. The host is started again with the
//             same key: every page starts a copy anew, which the new host welcomes with its first
//             epoch. One person walks out of the box: the other two are shown one person fewer, and
//             so is the host half.
//             With WebGL 2 a page draws no inside (decision 34), so no copy runs in it and nothing of
//             the above can be seen: the case then shows only that the outside is drawn, that the page
//             asks the host half for nothing, and that the host half runs with nobody welcomed.
//   hidden    A page that gets no frames and only slow timers, as in a tab nobody looks at, while
//             somebody else goes on switching the lamp: its copy stays welcomed under its number and
//             drops nothing, and shows the state as it is once the page gets frames again.
//   steer     A program holds its visitor (runtime/programs/steer, served by a real host). It stands them
//             where it likes and they walk by its own rule; the page's one-key shortcuts do nothing, and its
//             button says how to get out. What is typed into a field of the page, and what goes with ctrl,
//             is never among the keys the program is given. Escape gives the visitor back and the program is
//             refused until they have left and come in again; so is the third silence of a visit, after two
//             that only pause it. A program walks its visitor out. Last, the page is made to hear numbers no
//             gate lets through: none of them reaches the rig or the pose. With WebGL 2 there is no inside.
//   endings   Every way out of being held, each with W down all the while: Escape, also where the
//             person has it on another key, the button by mouse and by a finger while another steers, a program
//             that throws, one that hangs, its host with an edited folder, the block gone. Each time the person
//             walks on at their own pace, on the floor, with their eye at its height, and stands still once W is up.
//             Somebody else sees them in the box and its margin, also while the program asks for a place past
//             the wall and a kilometre up. What a real Escape does to a locked pointer is not to be had here: a
//             browser under test is sent its keys past the part that ends the lock.
//   through   Somebody flies into a block through its top and out through a wall, and on (the same program).
//             They are in the third person all the while: in every frame their avatar is in the scene that is
//             drawn and shown there, and the camera, which is close to them when the picture goes from one to
//             the other, is on their side of the walls. The program takes them out of the air and lets them go:
//             their avatar is not shown while it has them, and they fall. It forbids flight: they fall, the key
//             does nothing, they jump, they fly outside, and their flight ends where they come in.
//   others    Two people inside blocks that real hosts serve (runtime/programs/people, twice)
//             are drawn to each other there, where they stand. In every frame of both pages the other one is
//             in the scene that is drawn and in no second one, or, seen from inside and standing outside, in
//             the world's: while one walks out through the wall and back, while the other does, and while they
//             go to the next block, one of them from one frame to the next. The first to come in has the
//             renderer build nothing. The program takes the others out of the picture, and not the
//             visitor, and brings them back while somebody is there. Last the host of the block goes with both inside, and then one of the two:
//             nobody is left behind.
//   unknown   The same block with three people inside: the host has welcomed ann and bob, and not cat, whose
//             page was opened with `?safemode` and runs no copy. When the program turns people off, ann's
//             page takes bob out of the picture and goes on drawing cat. Then the process the host half runs
//             in is killed: bob is drawn until the next one has welcomed them both, and then is not. The
//             program draws whom it is told of while people are off, and from the kill on each of the two is
//             drawn once in every frame, by the page or by the program.
//   capybaras Two visitors of dev/blocks/mulholland are capybaras to each other. Bob sits before ann comes
//             in, and she finds him sitting. He walks, and is up on her screen. She sits down, and he sees it.
//             From the first picture she has of his animal to the last, he is drawn once in each, by the program.
//             He walks out: no animal stays, and the page draws him on the street.
//   wall      Nobody is in a block before its inside is ready (runtime/programs/door, served by real
//             hosts). Somebody runs at a block whose inside takes three seconds: the wall stops them, the page
//             says that the block is loading, they slide along it, and with the key still down they are inside
//             as soon as it is ready. In no frame did they stand in the box before. The program is then edited
//             to one that fails: it fails around them, they are not moved, walk out, are not let in again and
//             are told why, until it is edited to one that works. When that one is edited while they are
//             inside they stay where they are, and are in again when the new one is ready. A block with one
//             place and somebody in it is closed and says that it is full, and lets the next one in once the
//             first has gone. The sample, which has no inside, is open, and so is everything with
//             `?safemode`. With WebGL 2 there is no inside.
//   closed    A block whose program fails lets nobody in who comes at it as fast as anybody goes: from each of
//             its sides, flying down on it, flying at it aslant and falling on it from 60 m. They stand on it
//             as on a roof, jump there and walk off it, and in no frame are they in the box.
//   start     With `?at=` in its address a page starts at that place, looks the way it says and walks that
//             way. One whose address names a place out of reach starts at 0,0.
//   world     A page with no node in its address signs in to those that world.json lists, one or several,
//             also where another of them is down. A node in the address goes before the list.
//
// What the page makes of a program is checked without a node and without a host, case by case, by
// tests/programs.mjs.
//
// Run from the repository root, after building the node and what the page runs as WebAssembly:
//
//   cargo build -p mv-node && scripts/build-wasm.sh
//   node apps/web/tests/page.mjs [case ...]
//
// With no case named, all of them run.
//
// Environment:
//   MV_WEB_URL    where a dev server of this tree that already runs serves the page, e.g.
//                 http://127.0.0.1:<port>/ (never the dev world's, which serves another tree). Without it
//                 the test starts a server of its own, which is the way to run it beside the dev world.
//   MV_WEB_QUERY  what to add to the page's address, e.g. `webgl` to have the page draw with WebGL 2 where
//                 the browser has WebGPU.
//   MV_NODE       path of the built node. Default: target/debug/mv-node under CARGO_TARGET_DIR or the
//                 repository root.
//   MV_SHOTS      a directory. If set, the case `geometry` saves pictures there, at two device pixels to a
//                 CSS pixel: from outside the block, from inside it, and of the mesh in a narrower box.
//                 The case `plate` saves what one of its people sees of the room with the lamp on, and
//                 after the reload with the lamp off.
//                 The cases `others` and `unknown` save what ann sees of the other people, on and off.
//                 The case `capybaras` saves what ann sees of bob, sitting.
//                 The case `through` saves what somebody sees who flies in the block, and who stands in it.
//                 The case `fly` saves what the person who flies sees, and what the other sees of them.
//                 The case `wall` saves what the page says at each closed wall.
//   NODE_PATH     must lead to a `playwright` package if Node cannot find one from this directory.
//   CHROMIUM_ARGS extra Chromium flags, space separated, e.g. --enable-unsafe-webgpu --use-angle=vulkan
//
// Exits 0 if every case passes, 1 otherwise.

import { spawn, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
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
const hostBin = resolve(root, 'apps/host/bin/mv-host.mjs');
const shots = process.env.MV_SHOTS;

// How long the page may take to come up, and a link to open.
const WAIT_MS = 30_000;
// How long the sandbox of a program without an inside may stay once its outside is drawn.
const SANDBOX_GONE_MS = 1000;
// Where the host's block lies: the corner of lowest x and z, in whole metres. The sample's box is 6 m
// wide and deep, so the block is around the middle of the cell the page starts at a corner of, which
// is where the host stands when it is not told where (`--at`).
const CORNER = '29,29';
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

/**
 * Where the page is served: by the dev server MV_WEB_URL names, or else by one started here, on a free
 * port and with a cache of its own, so that it shares nothing with a dev server that runs beside it. It
 * watches no files: nothing may reload the page in the middle of a case.
 */
async function startWeb() {
  const given = process.env.MV_WEB_URL;
  if (given) return { url: given, close: async () => {} };
  const { createServer: createVite } = await import('vite');
  const web = resolve(here, '..');
  const cacheDir = mkdtempSync(join(tmpdir(), 'mv-page-test-'));
  // A local tool probes loopback ports with a plain GET and publishes those that answer. Its probes get no answer.
  const unpublished = {
    name: 'mv-test-unpublished',
    configureServer(server) {
      server.middlewares.use((request, _response, next) => (request.headers['user-agent'] === 'devhub' ? request.socket.destroy() : next()));
    },
  };
  // Set here and not in the options below: Vite leaves an option that is null out when it merges them with the config file.
  const unwatched = {
    name: 'mv-test-unwatched',
    configResolved(config) {
      config.server.watch = null;
    },
  };
  const vite = await createVite({
    root: web,
    configFile: join(web, 'vite.config.ts'),
    cacheDir,
    logLevel: 'error',
    plugins: [unpublished, unwatched],
    server: { port: await freePort(), strictPort: true },
  });
  await vite.listen();
  const close = async () => {
    await vite.close();
    rmSync(cacheDir, { recursive: true, force: true });
  };
  return { url: `http://127.0.0.1:${vite.config.server.port}/`, close };
}

/** What the case that is running has started besides pages: each is a function that ends one of them. */
const started = [];
/** How the host of the case that is running ended, if it ended by itself: a case that waits for it in vain says so. */
let hostEnded;

/**
 * Starts `mv-host` on a copy of a folder, named as in dev/blocks or by its whole path, and gives the copy's directory (`dir`), which
 * the case may edit: the host watches it. The host claims the box the folder's block.json names, with
 * its corner at CORNER. Its key file, which it makes, and its control socket lie in a directory of
 * their own, which goes when the case ends. Its one UDP socket is bound on 127.0.0.1. A second host of a
 * case takes a `corner` of its own. `places` is how many visitors it takes at once.
 *
 * What it gives also asks the host that runs (`ask('status', '--json')` is `mv-host status <dir> --json`
 * and gives what it printed and what it exited with), kills it as a fault would, with no word to
 * anybody (`kill`, which resolves when the process is gone), and starts it again on the same folder
 * with the same key (`start`). `pid` is the process id of the host that runs.
 */
function startHostOf(node, folder, corner = CORNER, places = 8) {
  check(existsSync(hostBin), `the host is not at ${hostBin}`);
  const dir = mkdtempSync(join(tmpdir(), 'mv-page-test-block-'));
  cpSync(resolve(root, 'dev/blocks', folder), dir, { recursive: true });
  const own = mkdtempSync(join(tmpdir(), 'mv-page-test-host-'));
  const control = join(own, 'control.sock');
  const args = [
    hostBin, 'run', dir, '--node', node, '--corner', corner, '--max-visitors', String(places),
    '--key', join(own, 'host.key'), '--rtc-bind', '127.0.0.1', '--control', control,
  ];
  let child;
  // Whether the case has ended. A host that exits after that did not end by itself, and says nothing of the next case.
  let over = false;
  const start = () => {
    const mine = spawn(process.execPath, args, { cwd: root, stdio: ['ignore', 'ignore', 'inherit'] });
    child = mine;
    hostEnded = undefined;
    mine.on('exit', (code, signal) => {
      if (mine === child && !over) hostEnded ??= code ?? signal;
    });
  };
  const kill = () => {
    const mine = child;
    const gone = new Promise((done) => mine.once('exit', done));
    // The host that is killed here is no longer the one whose end is a finding.
    child = undefined;
    mine.kill('SIGKILL');
    return gone;
  };
  const ask = (...words) => {
    const { status, stdout, stderr } = spawnSync(process.execPath, [hostBin, ...words.slice(0, 1), dir, ...words.slice(1), '--control', control], { cwd: root, encoding: 'utf8' });
    return { status, stdout, stderr };
  };
  start();
  started.push(() => {
    over = true;
    child?.kill();
    rmSync(dir, { recursive: true, force: true });
    rmSync(own, { recursive: true, force: true });
  });
  return { dir, start, kill, ask, pid: () => child?.pid };
}

/** Starts `mv-host` on a copy of dev/blocks/sample (`startHostOf`), and gives the copy's directory. */
function startHost(node) {
  return startHostOf(node, 'sample').dir;
}

/** What the authoring kit's own check, run by Node, counts for a block folder: the vertices and triangles of its outside. */
function counted(dir) {
  const { status, stdout, stderr } = spawnSync(process.execPath, [resolve(root, 'dev/blocks/check-outside.mjs'), dir], { encoding: 'utf8' });
  const found = /(\d+) of \d+ vertices, (\d+) of \d+ triangles/.exec(stdout);
  check(status === 0 && found, `check-outside.mjs ${dir} ended with ${status}:\n${stdout}${stderr}`);
  return { vertices: Number(found[1]), triangles: Number(found[2]) };
}

// Runs in the page before anything of its own: keeps every data channel and the client's WASM memory within
// reach of the checks, and counts the sandboxes' frames.
function reachIn() {
  // Every key bit that went to a gate in a tick: the places CONTROL.KEYS of engine/sandbox/wire.ts.
  window.__ticked = [0, 0, 0, 0];
  const post = Worker.prototype.postMessage;
  Worker.prototype.postMessage = function (message, ...rest) {
    if (message?.t === 'frame') window.__ticked = window.__ticked.map((bits, at) => bits | message.f[35 + at]);
    return post.call(this, message, ...rest);
  };
  window.__links = [];
  window.__connections = 0;
  window.RTCPeerConnection = class extends RTCPeerConnection {
    constructor(...args) {
      super(...args);
      window.__connections++;
    }
  };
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
  // A sandbox's frame may come and go within one frame of the picture, so the document is watched for it:
  // how many were made since the page was loaded, how many are there now, and the most at once.
  window.__sandboxes = { made: 0, now: 0, most: 0 };
  new MutationObserver(() => {
    const now = document.querySelectorAll('iframe').length;
    if (now > window.__sandboxes.now) window.__sandboxes.made += now - window.__sandboxes.now;
    window.__sandboxes.now = now;
    window.__sandboxes.most = Math.max(window.__sandboxes.most, now);
  }).observe(document, { childList: true, subtree: true });
}

/** The browser contexts the case that is running has opened, which are closed when it ends. */
const opened = [];

/**
 * Opens the page on the private node, as a person of its own, and waits for its first frames. Collects what
 * it throws, and apart from that what it writes to the console as an error. `query` is added to its
 * address, and `scale` is how many device pixels its pictures have to a CSS pixel. With `world` it is served
 * a world.json that lists these nodes, and `node` may be left out.
 */
async function openPage(browser, node, { query = '', scale = 1, reducedMotion = 'no-preference', world } = {}) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: scale, reducedMotion });
  opened.push(context);
  const page = await context.newPage();
  const errors = [];
  const complaints = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => message.type() === 'error' && complaints.push(message.text()));
  await page.addInitScript(reachIn);
  if (world) {
    const body = `export const nodes = ${JSON.stringify(world)};`;
    await page.route(/\/world\.json/, (route) => route.fulfill({ contentType: 'text/javascript', body }));
  }
  const url = new URL(webUrl);
  for (const [name, value] of new URLSearchParams([process.env.MV_WEB_QUERY ?? '', query].join('&'))) url.searchParams.set(name, value);
  if (node) url.searchParams.set('node', node);
  await page.goto(url.href);
  await page.waitForFunction(() => window.mv && document.getElementById('hud').textContent.includes('fps'), null, {
    timeout: WAIT_MS,
  });
  return { page, errors, complaints, context, href: url.href };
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

/** What puts fingers on the page: `touch(type, points)`, each point with an `id`, and where the middle of an element is. */
async function fingers({ page, context }) {
  const cdp = await context.newCDPSession(page);
  return {
    touch: (type, touchPoints) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints }),
    middle: (id) => page.evaluate((id) => {
      const { left, top, width, height } = document.getElementById(id).getBoundingClientRect();
      return { x: left + width / 2, y: top + height / 2 };
    }, id),
  };
}

/** Both clients start at the origin. The eye, never the camera, drives the network pose. */
async function player(browser, node) {
  const actor = await openPage(browser, node);
  const observer = await openPage(browser, node);
  await Promise.all([linked(actor), linked(observer)]);
  const { page } = actor;
  // Sample after skinning. Height is measured from the floor, including the arm's parents.
  const atHeight = ([joint, threshold, above]) => {
    const root = window.mv.world.scene.children.find((part) => part.name.startsWith('avatar '));
    if (!root?.visible) return false;
    const bone = root.getObjectByName(joint);
    const height = bone.getWorldPosition(bone.position.clone()).y;
    return above ? height > threshold : height < threshold;
  };
  const waitFor = (joint, threshold, above) =>
    observer.page.waitForFunction(atHeight, [joint, threshold, above], { timeout: 10000 });
  const visible = (shown) => window.mv.world.scene.getObjectByName('local player')?.visible === shown;
  // Where the picture is drawn from, against where the person stands and which way they look.
  const camera = () => page.evaluate(() => {
    const { view, rig } = window.mv.world;
    const { x, y, z } = view.position.clone().sub(rig.position).applyQuaternion(rig.quaternion.clone().invert());
    return [x, y, z];
  });
  const stands = async (said, ...expected) => {
    const found = await camera();
    check(found.every((one, at) => Math.abs(one - expected[at]) < 0.02), `${said} the camera stands at ${found}, not ${expected}`);
  };
  await page.waitForFunction(visible, true);
  await waitFor('head', 1.47, true);
  await stands('behind somebody who has just come', 0.75, 1.44, 6);
  await page.keyboard.down('c');
  await waitFor('head', 1.2, false);
  await page.keyboard.up('c');
  await waitFor('head', 1.47, true);
  await page.keyboard.press('v');
  await page.waitForFunction(visible, false);
  await stands('in the first person', 0, 1.6, 0);
  await page.click('#wave');
  await waitFor('rightHand', 1.53, true);
  await waitFor('rightHand', 1.3, false);
  await page.click('#view');
  await page.waitForFunction(visible, true);
  await page.keyboard.down('q');
  const offset = await page.evaluate(() => {
    const { camera, rig } = window.mv.world;
    return camera.getWorldPosition(camera.position.clone()).distanceTo(rig.position);
  });
  check(Math.abs(offset - 1.6) < 0.01, 'the eye moved with the outside camera');
  await page.keyboard.up('q');
  // From a second client the head stays over the rig and the hips and feet
  // trail it to the right as the player glides left, then swing back under it.
  const trailing = (moving) => {
    const root = window.mv.world.scene.children.find((part) => part.name.startsWith('avatar '));
    const at = (name) => root.getObjectByName(name).getWorldPosition(root.position.clone()).sub(root.position);
    const head = at('head'), hips = at('hips'), foot = at('rightFoot');
    if (Math.abs(head.x) > 0.01 || foot.y < 0.18) return false;
    // Both ends of the glow follow the pose when the head leads the hips.
    const aura = root.getObjectByName('spirit aura');
    const halo = aura.localToWorld(root.position.clone().set(0, 0.56, 0));
    const skull = root.getObjectByName('head').localToWorld(root.position.clone().set(0, 0.09, 0));
    if (at('spirit aura').distanceTo(at('spine')) > 0.001 || halo.distanceTo(skull) > 0.001) return false;
    return moving ? hips.x > 0.15 && foot.x > hips.x + 0.25 : Math.abs(hips.x) < 0.04 && foot.x < 0.24;
  };
  await page.keyboard.down('a');
  await page.waitForFunction(() => window.mv.player.body.velocity.x < -8.6);
  await observer.page.waitForFunction(trailing, true, { timeout: 10000 });
  await page.keyboard.down('Shift');
  await page.waitForFunction(() => window.mv.player.body.velocity.x < -21.5);
  await page.keyboard.up('a');
  await page.keyboard.up('Shift');
  await page.waitForFunction(() => window.mv.player.body.velocity.lengthSq() === 0);
  await observer.page.waitForFunction(trailing, false, { timeout: 10000 });

  // In a block the camera stays behind them, and on their side of the wall, which is 2 m behind.
  await page.evaluate(() => {
    const { blocks, world } = window.mv;
    const x = Math.floor(world.rig.position.x) - 5;
    blocks.seen('bf'.padEnd(64, '0'), 'ee'.padEnd(64, '0'), Int32Array.from([x, -20, 10, 22, 4, 8]));
  });
  await page.waitForFunction(() => window.mv.world.view.position.z < 2);
  await stands('in a block', 0.75, 1.44, 1.8 - (await page.evaluate(() => window.mv.world.rig.position.z)));
  await page.keyboard.down('w');
  await page.waitForFunction(() => window.mv.world.rig.position.z < -3);
  const speed = await page.evaluate(() => window.mv.player.body.velocity.length());
  check(Math.abs(speed - 3) < 0.02, `inside a block one walks at ${speed} m/s`);
  check(await page.evaluate(visible, true), 'in a block the person does not see themselves');
  await page.keyboard.up('w');
  check(actor.errors.length + observer.errors.length === 0, [...actor.errors, ...observer.errors].join('; '));
  return 'third and first person, remote crouch and wave, head-led glide, boost, settle and land';
}

async function fly(browser, node) {
  const actor = await openPage(browser, node, { query: 'at=-20,20' });
  const observer = await openPage(browser, node, { query: 'at=-16,24' });
  await Promise.all([linked(actor), linked(observer)]);
  const { page } = actor;
  const until = (on, what, is, arg) => on.waitForFunction(is, arg, { timeout: 10_000 }).catch(async () => {
    throw new Error(`${what}: the body is at ${JSON.stringify(await page.evaluate(() => window.mv.player.body.position.toArray()))}`);
  });
  // How high the other page has drawn the person since this was last set to nothing.
  await observer.page.evaluate(() => {
    const { scene } = window.mv.world;
    window.drawn = { now: 0, top: 0 };
    const note = () => {
      requestAnimationFrame(note);
      const root = scene.children.find((part) => part.name.startsWith('avatar ') && part.visible);
      if (root) window.drawn = { now: root.position.y, top: Math.max(window.drawn.top, root.position.y) };
    };
    note();
  });
  const drawnUp = (from, to) => until(observer.page, `the other page did not draw them ${from} to ${to} m up`, ([from, to]) => window.drawn.top >= from && window.drawn.top <= to, [from, to]);
  const drawnDown = async () => {
    await until(observer.page, 'the other page did not draw them back on the ground', () => window.drawn.now < 0.01);
    await observer.page.evaluate(() => (window.drawn.top = 0));
  };
  const stands = () => until(page, 'they did not land', () => window.mv.player.body.grounded && window.mv.player.body.position.y === 0);
  // Every frame from here on, in which they are not to be in the first person.
  await page.evaluate(() => {
    const { player, world } = window.mv;
    const seen = (window.third = { frames: 0, first: 0, low: Infinity });
    const { commit } = world;
    world.commit = function () {
      commit.call(this);
      seen.frames += 1;
      seen.first += Number(!world.scene.getObjectByName('local player').visible || player.distance !== 6);
      seen.low = Math.min(seen.low, world.view.position.y);
    };
  });

  // A jump, also by somebody who has just clicked a button: it is no second click.
  await page.click('#stats');
  await page.keyboard.press('Space');
  await drawnUp(1.2, 1.6);
  await stands();
  await drawnDown();
  check(await page.evaluate(() => !document.getElementById('hud').hidden), 'Space pressed the button that was clicked before');
  await page.click('#stats');
  await page.keyboard.press('KeyF');
  await page.keyboard.down('Space');
  await drawnUp(5, 80);
  await page.keyboard.up('Space');
  if (shots) {
    mkdirSync(shots, { recursive: true });
    await page.screenshot({ path: join(shots, 'fly-self.png') });
    await observer.page.evaluate(() => {
      const { player, world } = window.mv;
      const { x, y, z } = world.scene.children.find((part) => part.name.startsWith('avatar ')).position.clone().sub(world.rig.position);
      player.face(Math.atan2(-x, -z), Math.atan2(y, Math.hypot(x, z)));
    });
    await observer.page.waitForTimeout(400);
    await observer.page.screenshot({ path: join(shots, 'fly-other.png') });
  }
  const held = await page.evaluate(() => window.mv.player.body.position.y);
  await page.waitForTimeout(500);
  check(await page.evaluate((held) => Math.abs(window.mv.player.body.position.y - held) < 1, held), 'whoever flies does not stay up');
  await page.keyboard.press('KeyF');
  await stands();
  await drawnDown();

  // The same with a finger on the button, which is there from the first touch on.
  const { touch, middle } = await fingers(actor);
  await touch('touchStart', [{ x: 600, y: 300, id: 1 }]);
  await touch('touchEnd', []);
  const on = { ...(await middle('jump')), id: 2 };
  check(on.x > 900 && on.y > 500, `the jump button is at ${on.x}, ${on.y}`);
  const tap = async () => {
    await touch('touchStart', [on]);
    await page.waitForTimeout(40);
    await touch('touchEnd', []);
  };
  await tap();
  await drawnUp(1.2, 1.6);
  await stands();
  await drawnDown();
  await page.waitForTimeout(400);
  await tap();
  await page.waitForTimeout(60);
  await tap();
  await until(page, 'two taps did not start flying', () => window.mv.player.body.flying);
  await touch('touchStart', [on]);
  await drawnUp(5, 80);
  await touch('touchEnd', []);
  await page.waitForTimeout(450);
  await tap();
  await page.waitForTimeout(60);
  await tap();
  await stands();
  await drawnDown();

  // Every way to look, in the open and against each side of a block.
  await page.evaluate(async () => {
    const { blocks, player, world } = window.mv;
    blocks.seen('bf'.padEnd(64, '0'), 'ee'.padEnd(64, '0'), Int32Array.from([-40, 0, 8, 8, 5, 8]));
    for (const [x, z] of [[-20, 20], [-40.31, 4], [-31.69, 4], [-36, -0.31], [-36, 8.31]]) {
      world.rig.position.set(x, 0, z);
      for (let way = 0; way < 40; way += 1) {
        player.face(way * 0.7, Math.sin(way) * 1.5);
        await new Promise(requestAnimationFrame);
      }
    }
  });
  const third = await page.evaluate(() => window.third);
  check(third.first === 0 && third.low > 0, `of ${third.frames} frames ${third.first} were in the first person, and the lowest from ${third.low} m`);
  check(actor.errors.length + observer.errors.length === 0, [...actor.errors, ...observer.errors].join('; '));
  return `jumped and flew by the keys and by the button, and a second page drew it; in the third person in all of ${third.frames} frames, none from lower than ${third.low.toFixed(2)} m`;
}

async function arrivals(browser, node) {
  const { page, errors } = await openPage(browser, node);
  const rounds = await page.evaluate(async () => {
    const { world, avatars, blocks, outsides } = window.mv;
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
    // A placed mesh as the sandbox hands one over (engine/outside/material.ts): a square a metre above
    // the ground, facing up. Twelve bytes of position a vertex, four of normal and kind, four of paint,
    // and then three indices a triangle.
    const square = () => {
      const [vertices, triangles] = [4, 2];
      const buffer = new ArrayBuffer(vertices * 20 + triangles * 6);
      new Float32Array(buffer, 0, vertices * 3).set([1, 1, 1, 3, 1, 1, 3, 1, 3, 1, 1, 3]);
      for (let vertex = 0; vertex < vertices; vertex += 1) new Int8Array(buffer, vertices * 12 + vertex * 4, 4).set([0, 127, 0, 0]);
      new Uint8Array(buffer, vertices * 16, vertices * 4).fill(255);
      new Uint16Array(buffer, vertices * 20, triangles * 3).set([0, 2, 1, 0, 3, 2]);
      return { vertices, triangles, buffer };
    };
    const rounds = [];
    for (let round = 0; round < 3; round += 1) {
      for (let count = 0; count < 30; count += 1) await frame();
      const empty = counts();
      avatars.join(hex('01'), hex('08'));
      avatars.pose(hex('01'), pose, performance.now(), 100);
      avatars.pose(hex('01'), pose, performance.now() + 100, 100);
      blocks.seen(hex('b1'), hex('10'), Int32Array.from([-6, -14, 12, 8, 4, 8]));
      outsides.set(hex('b1'), square());
      const drawn = outsides.list().length;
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
      outsides.gone(hex('b1'));
      blocks.gone(hex('b1'));
      for (let count = 0; count < 5; count += 1) await frame();
      rounds.push({ empty, full, after: counts(), drawn, left: outsides.list().length, longest: Math.round(longest) });
    }
    return rounds;
  });
  for (const [round, { empty, full, after, drawn, left }] of rounds.entries()) {
    check(drawn === 1 && left === 0, `in round ${round} ${drawn} outsides were drawn and ${left} left behind`);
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

// ---- a real host ----

/**
 * Puts the page's person in front of the one block there is, `back` metres outside its side of highest z
 * and `along` metres from its lowest x. The person faces -z as the page starts, which is into the block.
 */
async function standBefore(page, back, along) {
  await page.waitForFunction(() => window.mv.blocks.count() > 0, null, { timeout: WAIT_MS });
  await page.evaluate(
    ([back, along]) => {
      const [block] = window.mv.blocks.list();
      window.mv.world.rig.position.set(block.min.x + (along ?? block.size.x / 2), 0, block.min.z + block.size.z + back);
    },
    [back, along],
  );
}

/** Walks the page's person forward with the keyboard until they stand `depth` metres inside the block. */
async function walkIn(page, depth) {
  await page.keyboard.down('KeyW');
  const inside = (depth) => {
    const { blocks, world } = window.mv;
    const [block] = blocks.list();
    return blocks.at(world.rig.position) !== null && world.rig.position.z <= block.min.z + block.size.z - depth;
  };
  await page.waitForFunction(inside, depth, { timeout: WAIT_MS });
  await page.keyboard.up('KeyW');
}

/**
 * Waits until the outside of the host's program is drawn: every file has arrived, the outside was made
 * or found, and its mesh is in the scene. `not` is the name of a version that does not count: the one
 * before an edit.
 */
function outsideDrawn(page, not = '') {
  const done = (not) => {
    const { programs, outsides } = window.mv;
    const [program] = programs.list();
    return program !== undefined && program.name !== not && program.outside === 'drawn' && outsides.of(program.host) !== undefined;
  };
  return page.waitForFunction(done, not, { timeout: WAIT_MS });
}

/** Waits until no sandbox's frame is in the document, for at most `within` milliseconds, and gives how long it took. */
async function sandboxesGone(page, within = WAIT_MS) {
  const from = Date.now();
  await page.waitForFunction(() => window.__sandboxes.now === 0, null, { timeout: within });
  return Date.now() - from;
}

/** What the page knows and draws of the one visited block's program. */
function seenOutside(page) {
  return page.evaluate(() => {
    const { content, programs, outsides, blocks, world } = window.mv;
    const [info] = content.list();
    const [program] = programs.list();
    const [block] = blocks.list();
    const mesh = world.scene.getObjectByName(`outside ${block?.host}`)?.getObjectByName('mesh');
    // How far the mesh's vertices reach, in the block's frame.
    const low = [Infinity, Infinity, Infinity];
    const high = [-Infinity, -Infinity, -Infinity];
    if (mesh) {
      const { array, count } = mesh.geometry.getAttribute('position');
      for (let at = 0; at < count * 3; at += 1) {
        low[at % 3] = Math.min(low[at % 3], array[at]);
        high[at % 3] = Math.max(high[at % 3], array[at]);
      }
    }
    return {
      backend: world.backend,
      host: block?.host,
      complete: info?.complete ?? false,
      files: info?.files,
      filesTotal: info?.filesTotal,
      program,
      note: program ? programs.note(program.host) : '',
      outside: block ? outsides.of(block.host) : undefined,
      // What the renderer is handed: the mesh in the scene, by its own counts.
      drawn: mesh ? { vertices: mesh.geometry.getAttribute('position').count, triangles: mesh.geometry.getIndex().count / 3 } : null,
      low,
      high,
      size: block ? [block.size.x, block.size.y, block.size.z] : [],
      panel: document.getElementById('hud').textContent.split('\n').find((line) => line.startsWith('content')) ?? '',
      sandboxes: { ...window.__sandboxes },
    };
  });
}

/**
 * Counts the pixels in which two pictures of one size differ, left and right of `margin` pixels either side
 * of the middle. A browser page decodes the pictures, so that the test needs no package for it.
 */
async function differing(context, first, second, margin) {
  const page = await context.newPage();
  const counted = await page.evaluate(
    async ([first, second, margin]) => {
      const read = async (base64) => {
        const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${base64}`)).blob());
        const pen = new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d');
        pen.drawImage(bitmap, 0, 0);
        return pen.getImageData(0, 0, bitmap.width, bitmap.height);
      };
      const [a, b] = [await read(first), await read(second)];
      const counted = { left: 0, right: 0 };
      for (let at = 0; at < a.data.length; at += 4) {
        // A step of a few in 255 is the renderer's dither or the compositor, not a thing that is drawn.
        const differs = [0, 1, 2].some((channel) => Math.abs(a.data[at + channel] - b.data[at + channel]) > 8);
        if (!differs) continue;
        const x = (at / 4) % a.width;
        if (x < a.width / 2 - margin) counted.left += 1;
        else if (x >= a.width / 2 + margin) counted.right += 1;
      }
      return counted;
    },
    [first.toString('base64'), second.toString('base64'), margin],
  );
  await page.close();
  return counted;
}

async function geometry(browser, node) {
  const dir = startHost(node);
  const expected = counted(dir);
  // Keep the stars still for the exact pixel comparison across frames.
  const { page, errors, complaints, context } = await openPage(browser, node, { scale: shots ? 2 : 1, reducedMotion: 'reduce' });
  const shoot = async (name) => {
    if (!shots) return;
    mkdirSync(shots, { recursive: true });
    const backend = await page.evaluate(() => window.mv.world.backend);
    await page.screenshot({ path: join(shots, `${name}-${backend}.png`) });
  };
  await standBefore(page, 4);
  await outsideDrawn(page);
  // The sample has no inside, so its sandbox goes once that is known.
  await sandboxesGone(page);
  // The panel is written twice a second.
  await page.waitForFunction(() => /content.* outside \d+ vertices/.test(document.getElementById('hud').textContent), null, { timeout: WAIT_MS });
  const seen = await seenOutside(page);
  const { vertices, triangles } = expected;
  check(seen.complete && seen.files === seen.filesTotal, `${seen.files} of ${seen.filesTotal} files have arrived`);
  check(seen.program.from === 'sandbox', `the outside of a first visit came from: ${seen.program.from}`);
  check(seen.program.vertices === vertices && seen.program.triangles === triangles, `the outside has ${seen.program.vertices} vertices and ${seen.program.triangles} triangles, and the kit's check counts ${vertices} and ${triangles}`);
  check(seen.outside?.vertices === vertices && seen.outside.triangles === triangles, `the outside that is set has ${seen.outside?.vertices} vertices and ${seen.outside?.triangles} triangles`);
  check(seen.drawn?.vertices === vertices && seen.drawn.triangles === triangles, `the mesh in the scene has ${JSON.stringify(seen.drawn)}`);
  const within = seen.low.every((value) => value >= -0.001) && seen.high.every((value, axis) => value <= seen.size[axis] + 0.001);
  check(within, `the sample reaches from ${seen.low} to ${seen.high}, out of a block of ${seen.size}`);
  const line = new RegExp(`^content\\s+\\S+ ${seen.filesTotal} of ${seen.filesTotal} files, .* KiB, outside ${vertices} vertices$`);
  check(line.test(seen.panel), `the panel says: ${seen.panel}`);
  check(seen.sandboxes.made === 1 && seen.sandboxes.most === 1, `${seen.sandboxes.made} sandbox frames were made, ${seen.sandboxes.most} at once`);
  check(seen.program.inside === false, `the sample has no inside, and the page holds: ${seen.program.inside}`);
  await shoot('outside');

  await walkIn(page, 0.6);
  for (let count = 0; count < 20; count += 1) await page.evaluate(() => new Promise(requestAnimationFrame));
  const visiting = await page.evaluate(() => window.mv.blocks.at(window.mv.world.rig.position)?.visit);
  check(visiting === 'visiting', `the person walked in, and their visit stands at: ${visiting}`);
  await shoot('inside');

  // The page is told of a narrower box for the same block, as a node would tell it. The program was
  // made for the box its manifest names, so nothing of it is drawn or run while the two differ
  // (engine/systems/Programs.ts), and with the box it was made for it is drawn again, from the cache.
  const boxed = (wide) => page.evaluate((wide) => {
    const { blocks } = window.mv;
    const [block] = blocks.list();
    window.__whole ??= { ...block.size };
    const { x, y, z } = window.__whole;
    blocks.seen(block.host, block.owner, Int32Array.from([block.min.x, block.min.z, wide ?? x, z, y, block.maxVisitors]));
  }, wide);
  await boxed(3);
  await page.waitForFunction(() => window.mv.outsides.list().length === 0 && window.mv.programs.list()[0]?.waits === 'box', null, { timeout: WAIT_MS });
  const narrowed = await seenOutside(page);
  check(narrowed.drawn === null && narrowed.note === 'made for another box', `with a narrower box the page draws ${JSON.stringify(narrowed.drawn)} and says: ${narrowed.note}`);
  await boxed();
  await outsideDrawn(page);
  const again = await seenOutside(page);
  check(again.program.from === 'cache' && again.drawn?.vertices === vertices, `with its own box again the outside came from ${again.program.from}, as ${JSON.stringify(again.drawn)}`);
  check(again.sandboxes.made === 1, `${again.sandboxes.made - 1} sandbox frames were made for the change of box`);

  // Nothing is drawn outside a block's box, whatever the mesh holds. The placed mesh is handed to a
  // made-up block near where the page started, six metres wide and then three, as a fault of the page's
  // own might hand it over. The person stands before it and looks along the side of the narrower box:
  // all that is cut off lies right of the middle of the picture, and there the picture must be the same
  // with the mesh and without it. The panel changes by itself, so it is hidden, and so is the person's
  // own figure: the eye's view is used, which the figure is not drawn in.
  await page.keyboard.press('KeyV');
  await page.waitForFunction(() => !window.mv.world.scene.getObjectByName('local player').visible);
  const other = 'b7'.padEnd(64, '0');
  await page.evaluate((host) => {
    const { world, player } = window.mv;
    const mesh = world.scene.getObjectByName(`outside ${host}`).getObjectByName('mesh');
    const position = mesh.geometry.getAttribute('position');
    window.__placed = { vertices: position.count, triangles: mesh.geometry.getIndex().count / 3, buffer: position.array.buffer.slice(0) };
    // Away from the host's block, which ends the visit: its outside goes and its box is behind the eye.
    world.rig.position.set(0, 0, 0);
    player.body.velocity.set(0, 0, 0);
    for (const element of document.querySelectorAll('#hud, #hint, #notice, header')) element.style.visibility = 'hidden';
  }, seen.host);
  const made = (wide) => page.evaluate(([other, wide]) => {
    const { blocks, outsides } = window.mv;
    blocks.seen(other, 'c2'.padEnd(64, '0'), Int32Array.from([-3, -12, wide, 6, 3, 8]));
    if (!outsides.of(other)) outsides.set(other, { ...window.__placed, buffer: window.__placed.buffer.slice(0) });
  }, [other, wide]);
  const shown = (visible) => page.evaluate(([other, visible]) => {
    window.mv.world.scene.getObjectByName(`outside ${other}`).getObjectByName('mesh').visible = visible;
  }, [other, visible]);
  const picture = async () => {
    // A block's box takes on a new look over a moment, and the person comes to rest.
    await page.evaluate(async () => {
      for (let frame = 0; frame < 60; frame += 1) await new Promise(requestAnimationFrame);
    });
    return page.screenshot({ scale: 'css' });
  };
  await made(6);
  const whole = await picture();
  await shown(false);
  const wholeWithout = await picture();
  await made(3);
  const without = await picture();
  await shown(true);
  const cutOff = await picture();
  await shoot('cut');
  const MARGIN = 12;
  // The check can fail: in the whole box the mesh does show right of the middle.
  const control = await differing(context, whole, wholeWithout, MARGIN);
  const outside = await differing(context, cutOff, without, MARGIN);
  check(control.right > 500, `only ${control.right} pixels of the mesh show right of the middle in the whole box: the check sees nothing`);
  check(outside.left > 500, `only ${outside.left} pixels of the mesh show left of the cut`);
  check(outside.right === 0, `${outside.right} pixels of the mesh are drawn outside the narrower box`);

  check(errors.length === 0, `the page threw: ${errors.join('; ')}`);
  check(complaints.length === 0, `the page's console has errors: ${complaints.join('; ')}`);
  return `${seen.backend}: one mesh of ${seen.drawn.vertices} vertices and ${seen.drawn.triangles} triangles, as the kit's check counts; one sandbox made and gone; nothing drawn while the block's box is another; in a narrower box ${outside.left} pixels of the mesh show inside and 0 outside (${control.right} there in the whole box)`;
}

async function reload(browser, node) {
  const dir = startHost(node);
  const { page, errors, complaints } = await openPage(browser, node);
  await standBefore(page, 2);
  await walkIn(page, 0.6);
  await outsideDrawn(page);
  await sandboxesGone(page);
  const before = await seenOutside(page);
  const first = counted(dir);
  check(before.drawn?.vertices === first.vertices && before.drawn.triangles === first.triangles, `before the edit the mesh has ${JSON.stringify(before.drawn)}, and the kit's check counts ${JSON.stringify(first)}`);

  // Every frame from here on is written down: what is drawn of the block's outside.
  await page.evaluate((host) => {
    window.__frames = [];
    const note = (time) => {
      const mesh = window.mv.world.scene.getObjectByName(`outside ${host}`)?.getObjectByName('mesh');
      window.__frames.push({ time, vertices: mesh ? mesh.geometry.getAttribute('position').count : 0, triangles: mesh ? mesh.geometry.getIndex().count / 3 : 0 });
      requestAnimationFrame(note);
    };
    requestAnimationFrame(note);
  }, before.host);
  // The pillar gets a band around its middle: one more box in each of the four pillars.
  const file = join(dir, 'pillar.js');
  const source = readFileSync(file, 'utf8');
  const edited = source.replace('  mesh.push(0, 0, 0,', '  mesh.box(0, h / 2, 0, w, foot, d, { colour: 0xffb000, kind: \'glow\' });\n  mesh.push(0, 0, 0,');
  check(edited !== source, 'pillar.js of the sample is no longer what this case edits');
  writeFileSync(file, edited);
  const expected = counted(dir);
  check(expected.vertices > first.vertices, 'the edit adds no vertices');

  await outsideDrawn(page, before.program.name);
  // The sandbox's frame is taken away a moment after the mesh is placed.
  await sandboxesGone(page);
  const after = await seenOutside(page);
  const frames = await page.evaluate(() => window.__frames);
  check(after.program.from === 'sandbox', `the outside of the new version came from: ${after.program.from}`);
  check(after.drawn?.vertices === expected.vertices && after.drawn.triangles === expected.triangles, `after the edit the mesh has ${JSON.stringify(after.drawn)}, and the kit's check counts ${JSON.stringify(expected)}`);
  // The old mesh stays until the new one is in: no frame draws less than was drawn before, or less than the frame before it.
  let last = first;
  for (const [at, frame] of frames.entries()) {
    check(frame.vertices >= last.vertices && frame.triangles >= last.triangles, `frame ${at} of ${frames.length} after the edit draws ${frame.vertices} vertices, after ${last.vertices}`);
    last = frame;
  }
  const made = after.sandboxes.made - before.sandboxes.made;
  check(made === 1, `${made} sandbox frames were made for the edited program`);
  check(after.sandboxes.most <= 1, `${after.sandboxes.most} sandbox frames were in the document at once`);
  check(after.sandboxes.now === 0, `${after.sandboxes.now} frames are left in the document`);
  const steps = [...new Set(frames.map((frame) => frame.vertices))];
  const took = Math.round(frames[frames.length - 1].time - frames[0].time);
  check(errors.length === 0, `the page threw: ${errors.join('; ')}`);
  check(complaints.length === 0, `the page's console has errors: ${complaints.join('; ')}`);
  return `${after.backend}: over ${frames.length} frames (${took} ms) the vertices drawn went ${steps.join(', ')}, never fewer; ${made} sandbox frame made, none left`;
}

async function cache(browser, node) {
  startHost(node);
  const { page, errors, complaints } = await openPage(browser, node, { query: 'webgl' });
  await standBefore(page, 4);
  await outsideDrawn(page);
  // Under WebGL 2 the sandbox is opened for the outside alone, and is closed on its answer.
  const gone = await sandboxesGone(page, SANDBOX_GONE_MS).catch(() => undefined);
  check(gone !== undefined, `a sandbox frame is still in the document ${SANDBOX_GONE_MS} ms after the outside was drawn`);
  const first = await seenOutside(page);
  check(first.backend === 'webgl2', `the page draws with ${first.backend}, and was asked for WebGL 2`);
  check(first.program.from === 'sandbox', `the outside of a first visit came from: ${first.program.from}`);
  check(first.sandboxes.made === 1 && first.sandboxes.most === 1, `${first.sandboxes.made} sandbox frames were made for the first approach, ${first.sandboxes.most} at once`);

  // The person walks away, far enough for the visit to end, and comes back to where they stood.
  const stood = await page.evaluate(() => window.mv.world.rig.position.toArray());
  const away = () => page.evaluate(() => window.mv.world.rig.position.set(-300, 0, -300));
  const back = (stood) => page.evaluate((stood) => window.mv.world.rig.position.fromArray(stood), stood);
  await away();
  await page.waitForFunction(() => window.mv.content.list().length === 0 && window.mv.outsides.list().length === 0, null, { timeout: WAIT_MS });
  await back(stood);
  await outsideDrawn(page);
  const second = await seenOutside(page);
  check(second.program.from === 'cache', `the outside of the second visit came from: ${second.program.from}`);
  check(second.drawn?.vertices === first.drawn.vertices && second.drawn.triangles === first.drawn.triangles, `the second visit draws ${JSON.stringify(second.drawn)}, and the first drew ${JSON.stringify(first.drawn)}`);
  await page.waitForTimeout(500);
  const settled = await seenOutside(page);
  check(settled.sandboxes.made === 1, `${settled.sandboxes.made - 1} sandbox frames were made for the second visit`);

  // The page is loaded anew: what it remembered is gone, and what it stored is not.
  await page.reload();
  await page.waitForFunction(() => window.mv && document.getElementById('hud').textContent.includes('fps'), null, { timeout: WAIT_MS });
  await standBefore(page, 4);
  await outsideDrawn(page);
  await page.waitForTimeout(500);
  const third = await seenOutside(page);
  check(third.program.from === 'cache' && third.drawn?.vertices === first.drawn.vertices, `after the page was loaded anew the outside came from ${third.program.from}, as ${JSON.stringify(third.drawn)}`);
  check(third.sandboxes.made === 0, `${third.sandboxes.made} sandbox frames were made after the page was loaded anew`);
  check(errors.length === 0, `the page threw: ${errors.join('; ')}`);
  check(complaints.length === 0, `the page's console has errors: ${complaints.join('; ')}`);
  return `one sandbox frame for the first approach, gone ${gone} ms after the outside (${first.drawn.vertices} vertices) was drawn; away and back: drawn from the cache, no frame made; the page loaded anew: drawn from the store, no frame made`;
}

/** What the host has sent and been sent on its visitors' channels for content: `counters` of `mv-host status --json`. */
function contentOf(host) {
  const { status, stdout, stderr } = host.ask('status', '--json');
  check(status === 0, `mv-host status ended with ${status}: ${stdout}${stderr}`);
  const { blobBytesSent, blobBytesReceived, sceneLoads } = JSON.parse(stdout).counters;
  return { sent: blobBytesSent, received: blobBytesReceived, loads: sceneLoads };
}

/**
 * Loads the page anew with its person standing at `at`, beside one block alone, waits until that block's program is
 * whole, and gives what its host sent for that and was sent, in bytes, how many bytes the manifest has and
 * how many it has with the files (`all`), and how many links the page made.
 */
async function visitAnew({ page, href }, host, at, { forget = false } = {}) {
  const before = contentOf(host);
  const url = new URL(href);
  url.searchParams.set('at', at);
  if (forget) url.searchParams.set('forget', '');
  await page.goto('about:blank');
  await page.goto(url.href);
  await page.waitForFunction(() => window.mv?.content.list()[0]?.complete, null, { timeout: WAIT_MS }).catch(async () => {
    throw new Error(`the block did not arrive: ${JSON.stringify(await page.evaluate(() => window.mv?.content.list()))}`);
  });
  const { manifest, files, links } = await page.evaluate(() => {
    const { content, blob } = window.mv;
    const { scene } = content.list()[0];
    return { manifest: blob(scene.manifest).length, files: scene.blobs.reduce((sum, name) => sum + blob(name).length, 0), links: window.__connections };
  });
  const after = contentOf(host);
  return { sent: after.sent - before.sent, received: after.received - before.received, all: manifest + files, manifest, links };
}

/** Waits until the page has written to its store what it keeps, and gives how much that is. */
const keptIn = ({ page }) => page.evaluate(() => window.mv.keptBlobs.held());

async function returns(browser, node) {
  const [ours, theirs] = [startHostOf(node, 'sample', '29,29'), startHostOf(node, 'sample', '-40,29')];
  const [here, there] = ['32,38', '-37,38'];
  const visitor = await openPage(browser, node, { query: 'at=200,200' });
  const whole = (how, { sent, all }) => check(sent >= all && sent < all + 1500, `${how}: the host sent ${sent} bytes, and the block has ${all}`);
  const nothing = (how, { sent, received }) => check(sent === 0 && received === 0, `${how}: the host sent ${sent} bytes and was asked with ${received}`);

  const first = await visitAnew(visitor, ours, here);
  whole('the first visit', first);
  const held = await keptIn(visitor);
  check(held.entries === 7 && held.bytes === first.all + 7 * 256, `after it ${JSON.stringify(held)} are kept`);
  nothing('the page loaded anew', await visitAnew(visitor, ours, here));

  // From there to another owner's block with the very same files, in one life of the page, whose memory has
  // them all. Its host never sends one, so none is kept for that owner.
  const unsent = contentOf(theirs).sent;
  const walk = (x, z) => visitor.page.evaluate(([x, z]) => window.mv.world.rig.position.set(x, 0, z), [x, z]);
  await walk(-300, -300);
  await visitor.page.waitForFunction(() => window.mv.content.list().length === 0, null, { timeout: WAIT_MS });
  await walk(...there.split(',').map(Number));
  await visitor.page.waitForFunction(() => window.mv.content.list()[0]?.complete, null, { timeout: WAIT_MS });
  check(contentOf(theirs).sent === unsent, "the page's memory did not have the files");
  check((await keptIn(visitor)).entries === 7, 'files are kept for an owner whose host has not sent them');

  // So the page loaded anew there does not tell that host that the visitor knows them: it asks for all.
  const other = await visitAnew(visitor, theirs, there);
  whole("another owner's block", other);
  check((await keptIn(visitor)).entries === 14, 'the two owners do not each have their own');
  nothing('that block again', await visitAnew(visitor, theirs, there));

  // The folder changes while the page is elsewhere.
  await visitor.page.goto('about:blank');
  const file = join(ours.dir, 'floor.js');
  writeFileSync(file, `${readFileSync(file, 'utf8')}\n// changed\n`);
  for (const end = Date.now() + WAIT_MS; contentOf(ours).loads < 2; ) {
    check(Date.now() < end, 'the host does not serve the changed folder');
    await new Promise((done) => setTimeout(done, 200));
  }
  const changed = await visitAnew(visitor, ours, here);
  const due = changed.manifest + readFileSync(file).length;
  check(changed.sent >= due && changed.sent < due + 200, `after one file changed the host sent ${changed.sent} bytes, and the manifest and the file have ${due}`);
  await keptIn(visitor);
  nothing('the changed block again', await visitAnew(visitor, ours, here));

  // The same browser as somebody else, and then one that is to forget.
  await visitor.page.evaluate(() => localStorage.removeItem('mv.root-seed'));
  whole('the browser as somebody else', await visitAnew(visitor, ours, here));
  check((await keptIn(visitor)).entries === 7, `the store keeps what it kept for somebody else: ${JSON.stringify(await keptIn(visitor))}`);
  nothing('that person again', await visitAnew(visitor, ours, here));
  whole('with ?forget', await visitAnew(visitor, ours, here, { forget: true }));
  check(visitor.errors.length === 0, `the page threw: ${visitor.errors.join('; ')}`);
  return `of a block of ${first.all} bytes the host sent ${first.sent} at first, 0 to the page loaded anew, and ${changed.sent} after a file of ${readFileSync(file).length} changed; another owner's block with the same files ${other.sent}`;
}

/** Runs in the page before anything of its own: has IndexedDB fail in the way `how` names. */
function breakStore(how) {
  const full = () => {
    throw new DOMException('the disk is full', 'QuotaExceededError');
  };
  const mute = () => new EventTarget();
  if (how === 'none') Object.defineProperty(window, 'indexedDB', { value: undefined });
  if (how === 'refused') IDBFactory.prototype.open = () => { throw new DOMException('not here', 'SecurityError'); };
  if (how === 'never opens') IDBFactory.prototype.open = mute;
  if (how === 'never lists') IDBObjectStore.prototype.getAll = mute;
  if (how === 'never reads') IDBObjectStore.prototype.get = mute;
  if (how === 'full') IDBObjectStore.prototype.put = full;
}

/** Runs in the page: has every blob the store holds be other bytes than it was. */
async function spoilStore(how) {
  const open = indexedDB.open('mv-blobs');
  const database = await new Promise((done) => (open.onsuccess = () => done(open.result)));
  const blobs = database.transaction('blobs', 'readwrite').objectStore('blobs');
  let spoiled = 0;
  await new Promise((done) => {
    blobs.transaction.oncomplete = done;
    blobs.openCursor().onsuccess = ({ target: { result: cursor } }) => {
      if (!cursor) return;
      const bytes = new Uint8Array(cursor.value);
      bytes[bytes.length >> 1] ^= 1;
      cursor.update({ 'a bit': bytes.buffer, shorter: bytes.buffer.slice(1), empty: new ArrayBuffer(0), 'no bytes': 'a text' }[how]);
      spoiled += 1;
      cursor.continue();
    };
  });
  database.close();
  return spoiled;
}

async function stores(browser, node) {
  const host = startHostOf(node, 'sample');
  const said = [];
  for (const how of ['none', 'refused', 'never opens', 'never lists', 'never reads', 'full']) {
    const visitor = await openPage(browser, node, { query: 'at=200,200' });
    await visitAnew(visitor, host, '32,38');
    await keptIn(visitor);
    await visitor.page.addInitScript(breakStore, how);
    const from = Date.now();
    const { sent, all, links } = await visitAnew(visitor, host, '32,38', { forget: how === 'full' });
    said.push(`${how} ${Date.now() - from} ms`);
    check(sent >= all, `a store that is ${how}: the host sent ${sent} of ${all} bytes`);
    check(links === 1, `a store that is ${how}: ${links} links were made`);
    check(visitor.errors.length === 0, `a store that is ${how}: the page threw: ${visitor.errors.join('; ')}`);
    await visitor.context.close();
  }
  const visitor = await openPage(browser, node, { query: 'at=200,200' });
  await visitAnew(visitor, host, '32,38');
  for (const how of ['a bit', 'shorter', 'empty', 'no bytes']) {
    await keptIn(visitor);
    const spoiled = await visitor.page.evaluate(spoilStore, how);
    check(spoiled === 7, `${spoiled} blobs were spoiled`);
    const { sent, all, links } = await visitAnew(visitor, host, '32,38');
    check(sent >= all && links === 1, `kept bytes that are wrong (${how}): the host sent ${sent} of ${all} bytes over ${links} links`);
    await keptIn(visitor);
    const again = await visitAnew(visitor, host, '32,38');
    check(again.sent === 0, `wrong bytes (${how}) were not replaced: the host sent ${again.sent} once more`);
  }
  // A disk without room, and a visit that brings nothing new: what is kept stays.
  await keptIn(visitor);
  await visitor.page.addInitScript(breakStore, 'full');
  for (let visit = 0; visit < 2; visit += 1) {
    const { sent } = await visitAnew(visitor, host, '32,38');
    const held = await keptIn(visitor);
    check(sent === 0 && held.entries === 7, `a full store and nothing new: the host sent ${sent} bytes, and ${held.entries} of 7 blobs are kept`);
  }
  check(visitor.errors.length === 0, `the page threw: ${visitor.errors.join('; ')}`);
  await visitor.context.close();

  // The store by itself, with room for eight blobs of 1000 bytes, of which one owner has two.
  const file = `/@fs${resolve(root, 'engine/content/kept.ts')}`;
  const { page, errors } = await openPage(browser, node, { query: 'at=200,200' });
  const bounds = await page.evaluate(async (file) => {
    const { createBlobStore } = await import(file);
    const make = (person, limits = { entries: 8, bytes: 8 * 1256 }) => {
      const store = createBlobStore({ database: 'mv-test', limits });
      store.begin(person);
      return store;
    };
    const wait = (ms) => new Promise((done) => setTimeout(done, ms));
    const keep = async (store, owner, blob, length = 1000) => {
      store.keep(owner, blob, () => new Uint8Array(length).fill(7));
      await store.held();
      await wait(3);
    };
    const ask = (store, owner, blobs) => new Promise((done) => {
      const found = [];
      let left = blobs.length;
      store.recall(owner, blobs, (blob, bytes) => {
        if (bytes?.length === 1000 && bytes[999] === 7) found.push(blob);
        if ((left -= 1) === 0) done(found.sort().join());
      });
    });
    const out = {};
    const one = make('ann');
    await keep(one, 'p', 'a');
    await keep(one, 'p', 'b');
    await ask(one, 'p', ['a']);
    await keep(one, 'p', 'c');
    out.share = await ask(one, 'p', ['a', 'b', 'c']);
    await keep(one, 'q', 'large', 2600);
    out.large = (await one.held()).entries;
    out.otherOwner = await ask(one, 'q', ['a', 'c']);
    for (const owner of ['q', 'r', 's']) for (const blob of ['a', 'b']) await keep(one, owner, blob);
    await keep(one, 't', 'a');
    out.total = await one.held();
    out.oldest = await ask(one, 'p', ['a', 'c']);
    // A second tab sees what the first has kept, and each goes on when the other empties the store.
    const two = make('ann');
    out.secondTab = await ask(two, 's', ['a', 'b']);
    await two.clear();
    out.cleared = await ask(one, 's', ['a', 'b']);
    await keep(one, 's', 'a');
    await keep(two, 's', 'b');
    out.both = await ask(make('ann'), 's', ['a', 'b']);
    out.somebodyElse = await ask(make('bob'), 's', ['a', 'b']);
    out.gone = await ask(make('ann'), 's', ['a', 'b']);
    const brief = make('ann', { ageMs: 50 });
    await keep(brief, 's', 'a');
    await wait(80);
    out.aged = await ask(make('ann', { ageMs: 50 }), 's', ['a']);
    // What another owner's host sent is not kept for one whose host only named it.
    const cat = make('cat');
    cat.used('p', 'a');
    out.onlyNamed = (await cat.held()).entries;
    // The store takes a new blob at the second try. The older half of what is there goes for it, but not `a`,
    // the oldest, which was recalled for the same visit.
    for (const [owner, blob] of [['p', 'a'], ['p', 'b'], ['q', 'c'], ['q', 'd'], ['r', 'e']]) await keep(cat, owner, blob);
    const { put } = IDBObjectStore.prototype;
    const refuse = (times) => {
      IDBObjectStore.prototype.put = function () {
        if ((times -= 1) === 0) IDBObjectStore.prototype.put = put;
        throw new DOMException('the disk is full', 'QuotaExceededError');
      };
    };
    refuse(1);
    await ask(cat, 'p', ['a']);
    await keep(cat, 'r', 'f');
    out.room = (await Promise.all([['p', ['a', 'b']], ['q', ['c', 'd']], ['r', ['e', 'f']]].map(([owner, blobs]) => ask(cat, owner, blobs)))).join(' ');
    // For a note that something was used nothing goes, however often it is refused.
    await cat.held();
    refuse(Infinity);
    await ask(cat, 'p', ['a']);
    out.noted = (await cat.held()).entries;
    IDBObjectStore.prototype.put = put;
    // A store that opens later than it is waited for is emptied all the same.
    const { open } = IDBFactory.prototype;
    IDBFactory.prototype.open = function (...args) {
      const late = {};
      setTimeout(() => (open.apply(this, args).onsuccess = ({ target }) => late.onsuccess(Object.assign(late, { result: target.result }))), 2300);
      return late;
    };
    await createBlobStore({ database: 'mv-test' }).clear();
    IDBFactory.prototype.open = open;
    await wait(1000);
    out.late = (await make('cat').held()).entries;
    return out;
  }, file);
  const expected = { share: 'a,c', large: 2, otherOwner: '', total: { entries: 8, bytes: 8 * 1256 }, oldest: 'c', secondTab: 'a,b', cleared: '', both: 'a,b', somebodyElse: '', gone: '', aged: '', onlyNamed: 0, room: 'a d e,f', noted: 4, late: 0 };
  for (const [what, is] of Object.entries(expected)) check(JSON.stringify(bounds[what]) === JSON.stringify(is), `${what}: the store says ${JSON.stringify(bounds[what])}, not ${JSON.stringify(is)}`);
  check(errors.length === 0, `the page threw: ${errors.join('; ')}`);
  return `the block came from its host with each (${said.join(', ')}, from loading the page), and wrong bytes were replaced; shares, limits, two tabs and another person as they should be`;
}

async function safemode(browser, node) {
  startHost(node);
  const { page, errors, complaints } = await openPage(browser, node, { query: 'safemode' });
  await standBefore(page, 2);
  await walkIn(page, 0.6);
  await page.waitForFunction(() => window.mv.content.list()[0]?.complete, null, { timeout: WAIT_MS });
  await page.waitForFunction(() => /content.* safe mode/.test(document.getElementById('hud').textContent), null, { timeout: WAIT_MS });
  // Long enough for a sandbox to have been made, if one were.
  await page.waitForTimeout(1000);
  const seen = await seenOutside(page);
  check(seen.program?.outside === 'safemode', `in safe mode the program stands as: ${JSON.stringify(seen.program)}`);
  check(seen.drawn === null && seen.outside === undefined, `in safe mode a mesh is drawn: ${JSON.stringify(seen.drawn)}`);
  check(seen.sandboxes.made === 0 && page.workers().length === 0, `in safe mode ${seen.sandboxes.made} frames were made and the page has ${page.workers().length} workers`);
  check(/, safe mode$/.test(seen.panel), `the panel says: ${seen.panel}`);
  check(errors.length === 0, `the page threw: ${errors.join('; ')}`);
  check(complaints.length === 0, `the page's console has errors: ${complaints.join('; ')}`);
  return `all ${seen.filesTotal} files held, no mesh, no worker, no frame, and the panel ends "safe mode"`;
}

async function hideip(browser, node) {
  const one = await openPage(browser, node, { query: 'hideip' });
  const two = await openPage(browser, node);
  for (const { page } of [one, two]) {
    await page.waitForFunction(() => window.mv.engine.network.stats().links === 1, null, { timeout: WAIT_MS });
  }
  // Long enough for a direct connection to be tried again, were one ever to be.
  await one.page.waitForTimeout(16_000);
  const made = await one.page.evaluate(() => window.__connections);
  const other = await two.page.evaluate(() => window.__connections);
  const links = await one.page.evaluate(() => window.mv.engine.network.stats().links);
  check(made === 0, `with ?hideip the page made ${made} peer connections`);
  check(other > 0, 'the page without it never tried to connect directly, so the check shows nothing');
  check(links === 1, 'the link over the node did not last');
  for (const { errors } of [one, two]) check(errors.length === 0, `the page threw: ${errors.join('; ')}`);
  return `linked over the node with 0 peer connections, where the other page made ${other}`;
}

// ---- the two ends of a program ----

// Where things are in the plate's room, in the block's frame (dev/blocks/plate/main.js): the plate is a
// disc in the floor, and the room's box is 8 m wide and deep around the origin.
const PLATE = { x: 0, z: -1, radius: 0.7 };
// How bright the page draws the lamp's light when the program has it fully on, and the least that counts as on here.
const LAMP_ON = 30;
const LAMP_LIT = 20;

/** Puts the page's person at a place in the one block's frame: metres from the middle of its floor. */
function standAt(page, x, z) {
  return page.evaluate(([x, z]) => {
    const { blocks, world } = window.mv;
    const [block] = blocks.list();
    world.rig.position.set(block.min.x + block.size.x / 2 + x, 0, block.min.z + block.size.z / 2 + z);
  }, [x, z]);
}

/**
 * What a page shows of the plate's room and of its copy's talk with the host half: `lamp` is how bright
 * the lamp's light is in the page's own mirror of the program's scene (the room's one point light: the
 * mirror gives a light no name), `ring` whether the ring on the
 * plate is shown (the program shows it while a host half answers), `people` how many of the small lights
 * above other people's heads are shown, `panel` the panel's line `program`, and `channel` what the page
 * says of the copy's talk (`ChannelInfo` in engine/systems/programs/visitor.ts).
 */
function roomSeen(page) {
  return page.evaluate(() => {
    const { blocks, interiors, programs } = window.mv;
    const [block] = blocks.list();
    const scene = block ? interiors.of(block.host)?.scene : undefined;
    let people = 0;
    let lamp;
    scene?.traverse((thing) => {
      if (thing.name === 'person' && thing.visible) people += 1;
      if (thing.isPointLight) lamp = thing.intensity;
    });
    const program = programs.list()[0];
    return {
      interior: interiors.list()[0]?.state,
      lamp,
      ring: scene?.getObjectByName('plate ring')?.visible,
      people,
      panel: (document.getElementById('hud').textContent.split('\n').find((line) => line.startsWith('program')) ?? '').replace(/^program\s+/, ''),
      channel: program?.channel,
      running: program?.running,
    };
  });
}

/** Waits until what a page shows of the room passes `is`, and gives it. `what` says what is waited for, for the message if it does not come. */
async function roomUntil(one, what, is, within = WAIT_MS) {
  const end = Date.now() + within;
  let seen;
  for (;;) {
    seen = await roomSeen(one.page);
    if (is(seen)) return seen;
    if (Date.now() > end) throw new Error(`${one.name}: ${what}, and the page shows ${JSON.stringify(seen)}`);
    await new Promise((done) => setTimeout(done, 100));
  }
}

/** What the host says of its host half: `program` of `mv-host status --json`. */
function halfStatus(host) {
  const { status, stdout, stderr } = host.ask('status', '--json');
  check(status === 0, `mv-host status ended with ${status}: ${stdout}${stderr}`);
  return JSON.parse(stdout).program;
}

/**
 * The process a host runs its host half in, by its id: the one child of the host that was started with
 * `--frozen-intrinsics` (engine/sandbox/hostside/HostProgram.ts). The system lists a process's children
 * under the thread that started them, and the host starts this one from a thread of its own.
 */
function halfProcess(hostPid) {
  const children = readdirSync(`/proc/${hostPid}/task`).flatMap((thread) => readFileSync(`/proc/${hostPid}/task/${thread}/children`, 'utf8').split(' ').filter(Boolean));
  const found = children.filter((child) => readFileSync(`/proc/${child}/cmdline`, 'utf8').split('\0').includes('--frozen-intrinsics'));
  check(found.length === 1, `the host ${hostPid} has ${found.length} processes that run a host half, among its children ${children.join(', ')}`);
  return Number(found[0]);
}

/** Waits until the host says of its host half what passes `is`, and gives it. */
async function halfUntil(host, what, is, within = WAIT_MS) {
  const end = Date.now() + within;
  let program;
  for (;;) {
    program = halfStatus(host);
    if (is(program)) return program;
    if (Date.now() > end) throw new Error(`the host: ${what}, and it says ${JSON.stringify(program)}`);
    await new Promise((done) => setTimeout(done, 200));
  }
}

async function plate(browser, node) {
  const host = startHostOf(node, 'plate');
  const open = async (name) => ({ name, ...(await openPage(browser, node)) });
  const ann = await open('ann');
  const backend = await ann.page.evaluate(() => window.mv.world.backend);

  if (backend !== 'webgpu') {
    // No inside is drawn, so no copy of the program runs in this page and nothing is asked of the host half.
    await standBefore(ann.page, 2);
    await outsideDrawn(ann.page);
    await standAt(ann.page, PLATE.x, PLATE.z);
    const half = await halfUntil(host, 'its host half does not run', (program) => program.state === 'running');
    // Long enough for a copy to have joined, if one ran.
    await ann.page.waitForTimeout(3000);
    const seen = await roomSeen(ann.page);
    const outside = await seenOutside(ann.page);
    const after = halfStatus(host);
    check(seen.interior === undefined && seen.channel === undefined && seen.panel === 'none', `with ${backend} the page holds an interior or a copy: ${JSON.stringify(seen)}`);
    check(outside.program.outside === 'drawn' && outside.program.inside === true, `with ${backend} the program stands as ${JSON.stringify(outside.program)}`);
    check(after.welcomed === 0 && after.counters.framesIn === 0, `with ${backend} the host half heard from a copy: ${JSON.stringify(after)}`);
    check(ann.errors.length === 0, `the page threw: ${ann.errors.join('; ')}`);
    check(ann.complaints.length === 0, `the page's console has errors: ${ann.complaints.join('; ')}`);
    return `${backend}: the outside is drawn (${outside.drawn.vertices} vertices) and no inside, so no copy runs: the panel's program line is "none", the page stood on the plate and sent nothing, and the host half runs (epoch ${half.epoch}) with nobody welcomed. The lamp, the welcome, the reload, the restart and the people inside cannot be shown without an inside`;
  }

  const bob = await open('bob');
  const welcomed = (epoch) => (seen) => seen.interior === 'entered' && seen.channel?.state === 'welcomed' && seen.channel.epoch === epoch && seen.ring === true && new RegExp(`host half answers, epoch ${epoch},`).test(seen.panel);
  const told = (one, what, is, within) => roomUntil(one, what, is, within);

  // Two people in the room, neither on the plate: ann behind it, and bob by the open side, turned to look at the lamp.
  for (const one of [ann, bob]) await one.page.waitForFunction(() => window.mv.blocks.count() > 0, null, { timeout: WAIT_MS });
  await standAt(ann.page, 0, 1.2);
  await standAt(bob.page, 2.5, -3);
  await bob.page.evaluate(() => window.mv.player.face(Math.PI - 0.45, 0.1));
  const shoot = async (name) => {
    if (!shots) return;
    mkdirSync(shots, { recursive: true });
    await bob.page.screenshot({ path: join(shots, `plate-${name}.png`) });
  };
  for (const one of [ann, bob]) await told(one, 'the copy was not welcomed with epoch 1 inside the room', welcomed(1));
  const first = await Promise.all([ann, bob].map((one) => told(one, 'the other person in the room is not shown, or the lamp is on before anybody stepped on the plate', (seen) => seen.people === 1 && seen.lamp === 0)));
  check(first[0].channel.me !== first[1].channel.me && first.every((seen) => seen.channel.me >= 1), `the two go by ${first[0].channel.me} and ${first[1].channel.me}`);
  const numbers = `ann is ${first[0].channel.me}, bob ${first[1].channel.me}`;

  // Ann walks forward onto the plate, with the keyboard, and stops on it.
  await ann.page.keyboard.down('KeyW');
  await ann.page.waitForFunction((z) => {
    const { blocks, world } = window.mv;
    const [block] = blocks.list();
    return world.rig.position.z - (block.min.z + block.size.z / 2) <= z;
  }, PLATE.z + 0.3, { timeout: WAIT_MS });
  await ann.page.keyboard.up('KeyW');
  const lit = await Promise.all([ann, bob].map((one) => told(one, 'the lamp did not come on after ann stepped on the plate', (seen) => seen.lamp > LAMP_LIT)));
  check(lit[0].channel.up >= 1 && lit[1].channel.up === 0, `ann's copy sent ${lit[0].channel.up} messages up and bob's ${lit[1].channel.up}`);
  await told(bob, 'the lamp did not come fully on', (seen) => seen.lamp > LAMP_ON - 1);
  await shoot('on');

  // A third arrives, and finds the lamp on.
  const cat = await open('cat');
  await cat.page.waitForFunction(() => window.mv.blocks.count() > 0, null, { timeout: WAIT_MS });
  await standAt(cat.page, -2.5, 0);
  await told(cat, 'the third copy was not welcomed with epoch 1', welcomed(1));
  const late = await told(cat, 'the third did not find the lamp on', (seen) => seen.lamp > LAMP_LIT && seen.people === 2);
  check(late.channel.up === 0, `the third copy sent ${late.channel.up} messages up`);
  const all = [ann, bob, cat];
  for (const one of [ann, bob]) await told(one, 'the third person in the room is not shown', (seen) => seen.people === 2);
  const three = await halfUntil(host, 'its host half is not told of three people inside', (program) => program.welcomed === 3 && program.inside === 3);
  check(three.epoch === 1 && three.counters.framesRefused === 0, `the host half stands as ${JSON.stringify(three)}`);

  // The folder is touched and the host told to read it: the same version, a new run of the host half.
  const before = await Promise.all(all.map((one) => roomSeen(one.page)));
  const main = join(host.dir, 'main.js');
  writeFileSync(main, readFileSync(main));
  const reloaded = host.ask('reload');
  check(reloaded.status === 0, `mv-host reload ended with ${reloaded.status}: ${reloaded.stdout}${reloaded.stderr}`);
  const again = await Promise.all(all.map((one) => told(one, 'the copy was not welcomed with epoch 2 after the reload, or its lamp stayed on', (seen) => welcomed(2)(seen) && seen.lamp < 1)));
  for (const [at, seen] of again.entries()) {
    const was = before[at];
    check(seen.running === was.running, `${all[at].name}: the reload of an unchanged folder started another copy`);
    check(seen.channel.offlines === was.channel.offlines + 1 && seen.channel.welcomes === was.channel.welcomes + 1, `${all[at].name}: over the reload the copy was told offline ${seen.channel.offlines - was.channel.offlines} times and welcomed ${seen.channel.welcomes - was.channel.welcomes} times`);
    check(seen.channel.me === was.channel.me, `${all[at].name}: went by ${was.channel.me} before the reload and by ${seen.channel.me} after it, within one visit`);
  }
  await shoot('off');

  // Ann steps off the plate and cat onto it: the lamp is on again, for all three.
  await standAt(ann.page, 0, 1.2);
  await standAt(cat.page, PLATE.x, PLATE.z);
  await Promise.all(all.map((one) => told(one, 'the lamp did not come on after cat stepped on the plate', (seen) => seen.lamp > LAMP_LIT)));

  // The process the host half runs in is killed. The host starts another after a moment, which is a new epoch.
  process.kill(halfProcess(host.pid()), 'SIGKILL');
  const third = await Promise.all(all.map((one) => told(one, 'the copy was not welcomed with epoch 3 after the host half was killed, or its lamp stayed on', (seen) => welcomed(3)(seen) && seen.lamp < 1)));
  for (const [at, seen] of third.entries()) {
    const was = again[at];
    check(seen.running === was.running && seen.channel.me === was.channel.me, `${all[at].name}: another copy or another number after the host half was killed`);
    check(seen.channel.offlines === was.channel.offlines + 1 && seen.channel.welcomes === was.channel.welcomes + 1, `${all[at].name}: over the end of the host half the copy was told offline ${seen.channel.offlines - was.channel.offlines} times and welcomed ${seen.channel.welcomes - was.channel.welcomes} times`);
  }
  const ended = halfStatus(host).lastEnd;
  check(ended?.epoch === 2 && ended.why === 'exit', `the host says its host half last ended as ${JSON.stringify(ended)}`);

  // The host is killed, as a fault would end it, with nobody on the plate. Its block goes, and with it
  // the interior and the copy at every page.
  await standAt(cat.page, -2.5, 0);
  await host.kill();
  // The panel is written twice a second, so it says so a moment later.
  const lost = await Promise.all(all.map((one) => told(one, 'the page still holds a welcomed copy after its host was killed, or the panel still says that the host half answers', (seen) => seen.channel?.state !== 'welcomed' && !/host half answers/.test(seen.panel))));
  // It is started again with the same key, so it is the same block: every page starts a copy, and the new host welcomes it.
  host.start();
  const back = await Promise.all(all.map((one) => told(one, 'no copy was welcomed by the host that was started again', (seen) => welcomed(1)(seen) && seen.lamp < 1, 2 * WAIT_MS)));
  check(back.every((seen) => seen.channel.welcomes === 1 && seen.channel.offlines === 0), `after the host came back the copies stand as ${JSON.stringify(back.map((seen) => seen.channel))}`);
  for (const one of all) await told(one, 'the other two are not shown again after the host came back', (seen) => seen.people === 2);

  // Bob walks out of the box: the others are shown one person fewer, and the host half is told of two.
  await halfUntil(host, 'its host half is not told of three people inside again', (program) => program.inside === 3);
  await standAt(bob.page, 2.5, 6);
  for (const one of [ann, cat]) await told(one, 'bob walked out and is still shown inside', (seen) => seen.people === 1);
  const two = await halfUntil(host, 'its host half is still told of bob inside', (program) => program.inside === 2);
  check(two.counters.framesRefused === 0 && two.counters.framesUnsent === 0, `the host half stands as ${JSON.stringify(two)}`);

  const dropped = (seen) => Object.values(seen.channel?.dropped ?? {}).reduce((sum, count) => sum + count, 0);
  const last = await Promise.all(all.map((one) => roomSeen(one.page)));
  check(last.every((seen) => dropped(seen) === 0), `frames were dropped at a page: ${JSON.stringify(last.map((seen) => seen.channel?.dropped))}`);
  for (const one of all) {
    check(one.errors.length === 0, `${one.name}'s page threw: ${one.errors.join('; ')}`);
    check(one.complaints.length === 0, `${one.name}'s console has errors: ${one.complaints.join('; ')}`);
  }
  return `${backend}: two welcomed with epoch 1 (${numbers}), each shown the other; ann walked onto the plate and both saw the lamp come on (${lit.map((seen) => seen.lamp.toFixed(0)).join(' and ')} of ${LAMP_ON}); a third arrived and found it on; after a reload of the unchanged folder all three were told offline once and welcomed with epoch 2 by the same copies under the same numbers, the lamp off; cat stepped on the plate and all saw the lamp on, the host half's process was killed, and all three were told offline once and welcomed with epoch 3 by the same copies, the lamp off; the host was killed: no page held a welcomed copy any more (the panels said "${[...new Set(lost.map((seen) => seen.panel))].join('" or "')}"), and the host started again welcomed a new copy at all three with its epoch 1, the lamp off; bob walked out: the other two are shown 1 person and the host half is told of ${two.inside} inside; nothing dropped at a page, nothing refused or unsent at the host`;
}

/** How long the case `hidden` leaves a page without frames, in milliseconds. */
const HIDDEN_MS = 12_000;

async function hidden(browser, node) {
  const host = startHostOf(node, 'plate');
  const open = async (name) => ({ name, ...(await openPage(browser, node)) });
  const ann = await open('ann');
  const backend = await ann.page.evaluate(() => window.mv.world.backend);
  if (backend !== 'webgpu') return `${backend}: no inside is drawn, so there is no copy to leave without frames`;
  const bob = await open('bob');
  for (const one of [ann, bob]) await one.page.waitForFunction(() => window.mv.blocks.count() > 0, null, { timeout: WAIT_MS });
  await standAt(ann.page, 0, 1.2);
  await standAt(bob.page, 2.5, -3);
  for (const one of [ann, bob]) await roomUntil(one, 'the copy was not welcomed, or the other person is not shown', (seen) => seen.channel?.state === 'welcomed' && seen.ring === true && seen.people === 1 && seen.lamp === 0);
  const before = (await roomSeen(ann.page)).channel;

  // From now on ann's page gets no frames and its timers come once a second at the most: what a browser does to a tab that is not looked at.
  await ann.page.evaluate(() => {
    const kept = { frame: window.requestAnimationFrame, timeout: window.setTimeout, held: [] };
    window.keptFromPage = kept;
    window.requestAnimationFrame = (callback) => kept.held.push(callback);
    window.setTimeout = (callback, ms, ...rest) => kept.timeout.call(window, callback, Math.max(1000, ms ?? 0), ...rest);
    Object.defineProperty(Document.prototype, 'hidden', { get: () => true, configurable: true });
    Object.defineProperty(Document.prototype, 'visibilityState', { get: () => 'hidden', configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  // Bob switches the lamp again and again meanwhile, an odd number of times, so that it is on in the end.
  const end = Date.now() + HIDDEN_MS;
  let steps = 0;
  while (Date.now() < end || steps % 2 === 0) {
    await standAt(bob.page, PLATE.x, PLATE.z);
    await roomUntil(bob, `the lamp did not switch at step ${steps + 1}`, (seen) => (steps % 2 === 0 ? seen.lamp > LAMP_LIT : seen.lamp < 1));
    await standAt(bob.page, 2.5, -3);
    await bob.page.waitForTimeout(500);
    steps += 1;
  }
  const during = (await roomSeen(ann.page)).channel;
  const frames = await ann.page.evaluate(() => window.keptFromPage.held.length);
  check(frames >= 1, 'the page was not waiting for a frame, so nothing was held back');
  const lost = (channel) => Object.values(channel.dropped).reduce((sum, count) => sum + count, 0);
  check(during.state === 'welcomed' && during.me === before.me && during.epoch === before.epoch, `without frames the copy stands as ${JSON.stringify(during)}, and before as ${JSON.stringify(before)}`);
  check(during.welcomes === before.welcomes && during.offlines === before.offlines && lost(during) === 0, `without frames the copy was welcomed again, told offline or lost a frame: ${JSON.stringify(during)}`);
  check(during.down >= before.down + steps, `bob switched the lamp ${steps} times, and the page without frames took ${during.down - before.down} messages`);
  const half = halfStatus(host);
  check(half.welcomed === 2 && half.counters.welcomes === 2 && half.counters.framesUnsent === 0, `the host half stands as ${JSON.stringify(half)}`);

  // The page is looked at again: the picture is that of the state as it is now.
  await ann.page.evaluate(() => {
    const kept = window.keptFromPage;
    window.requestAnimationFrame = kept.frame;
    window.setTimeout = kept.timeout;
    delete Document.prototype.hidden;
    delete Document.prototype.visibilityState;
    document.dispatchEvent(new Event('visibilitychange'));
    for (const callback of kept.held.splice(0)) window.requestAnimationFrame(callback);
  });
  const after = await roomUntil(ann, 'the lamp is not on after the page got frames again', (seen) => seen.lamp > LAMP_LIT && seen.ring === true);
  check(after.channel.me === before.me && after.channel.offlines === 0 && lost(after.channel) === 0, `after it got frames again the copy stands as ${JSON.stringify(after.channel)}`);
  for (const one of [ann, bob]) {
    check(one.errors.length === 0, `${one.name}'s page threw: ${one.errors.join('; ')}`);
    check(one.complaints.length === 0, `${one.name}'s console has errors: ${one.complaints.join('; ')}`);
  }
  return `${backend}: for ${HIDDEN_MS / 1000} s a page got no frames and slow timers while somebody else switched the lamp ${steps} times: its copy stayed welcomed as ${before.me}, took ${during.down - before.down} messages and dropped none, and showed the lamp on as soon as it got frames again`;
}

async function steer(browser, node) {
  startHostOf(node, resolve(here, 'runtime/programs/steer'));
  const { page, errors, context } = await openPage(browser, node);
  if ((await page.evaluate(() => window.mv.world.backend)) !== 'webgpu') return 'not shown: without WebGPU no inside is drawn';
  await page.waitForFunction(() => window.mv.blocks.count() > 0, null, { timeout: WAIT_MS });
  const until = (what, is, arg) => page.waitForFunction(is, arg, { timeout: 10_000 }).catch(() => {
    throw new Error(what);
  });
  /** Stands the person in the block, waits until it is drawn, and notes from then on everything the page gives the program. */
  const comeIn = async (x, z) => {
    await standAt(page, x, z);
    await page.waitForFunction(() => window.mv.interiors.list()[0]?.state === 'entered', null, { timeout: WAIT_MS });
    await page.evaluate(() => {
      const { blocks, interiors } = window.mv;
      const interior = interiors.of(blocks.list()[0].host);
      window.given = { keys: new Set(), held: 0 };
      if (interior.watched) return;
      const give = interior.give;
      interior.watched = true;
      interior.give = (given) => {
        for (const key of given.keys) window.given.keys.add(key);
        window.given.held = given.held;
        give(given);
      };
    });
  };
  const goOut = async () => {
    await standAt(page, 0, 8);
    await until('the visitor is still inside', () => window.mv.interiors.list()[0]?.state === 'ready');
  };
  const press = (key) => page.keyboard.press(key, { delay: 50 });
  const held = (what, is) => until(what, (is) => window.mv.interiors.steering === is, is);
  const take = async () => {
    await press('KeyT');
    await held('the program was not given its visitor', true);
  };
  const look = () => page.evaluate(() => {
    const { blocks, interiors, player, world } = window.mv;
    const [block] = blocks.list();
    const { x, y, z } = world.rig.position;
    const control = document.getElementById('control');
    return {
      x: x - block.min.x - block.size.x / 2, y, z: z - block.min.z - block.size.z / 2, eye: world.camera.position.y,
      held: interiors.steering, velocity: player.body.velocity.toArray(), given: { keys: [...window.given.keys], held: window.given.held },
      chip: control.hidden ? '' : control.innerText.replace(/\s+/g, ' ').trim(), panel: !document.getElementById('hud').hidden,
    };
  });

  await comeIn(0, 2);
  await take();
  let seen = await look();
  check(seen.chip === 'This block is steering you · Esc Take back', `while it is held the page says "${seen.chip}"`);
  await page.evaluate(() => {
    const interior = window.mv.interiors.of(window.mv.blocks.list()[0].host);
    if (!interior.asked()) throw new Error('the program asks for nothing while it holds its visitor');
  });
  await page.keyboard.down('KeyD');
  await until('the program did not walk its visitor', () => window.mv.player.body.velocity.x > 1.8);
  seen = await look();
  check(seen.velocity[0] < 2.6 && seen.x > 0, `walked by the program at 2 m/s the person is told to others at ${seen.velocity}`);
  await page.keyboard.up('KeyD');
  await page.keyboard.down('KeyC');
  for (const key of ['KeyI', 'KeyV', 'KeyQ', 'KeyE']) await press(key);
  await page.waitForTimeout(400);
  seen = await look();
  check(Math.abs(seen.eye - 1.6) < 0.01 && !seen.panel, `shortcuts of the page worked while the program held the visitor: the eye is at ${seen.eye} and the panel is ${seen.panel ? 'open' : 'closed'}`);
  check(['KeyC', 'KeyI', 'KeyV', 'KeyQ', 'KeyE'].every((key) => seen.given.keys.includes(key)), `the program was given only ${seen.given.keys}`);
  await page.keyboard.up('KeyC');

  // The jump button of a touch screen is Space to it, and no flight, however often it is tapped.
  await page.evaluate(() => document.body.classList.add('touch'));
  const { touch, middle } = await fingers({ page, context });
  const on = { ...(await middle('jump')), id: 1 };
  check(!seen.given.keys.includes('Space'), 'the program was given a Space nobody pressed');
  for (let tap = 0; tap < 2; tap += 1) {
    await touch('touchStart', [on]);
    await page.waitForTimeout(50);
    await touch('touchEnd', []);
  }
  await page.waitForTimeout(50);
  await page.evaluate(() => document.body.classList.remove('touch'));
  seen = await look();
  check(seen.held && seen.given.keys.includes('Space') && !(await page.evaluate(() => window.mv.player.body.flying)), `the button told the program of ${seen.given.keys}`);

  // What is typed into the page, and what goes with ctrl, is nobody's but the page's.
  const ticked = () => page.evaluate(() => window.__ticked);
  check((await ticked()).some((bits) => bits !== 0), 'the keys the program had were seen in no tick');
  await page.waitForTimeout(100);
  const stood = await look();
  for (const kind of ['input', 'textarea', 'div']) {
    // One that leaves the field on Enter, as a field that sends what was written does.
    await page.evaluate((kind) => {
      const field = document.body.appendChild(Object.assign(document.createElement(kind), { id: 'typed' }));
      field.style.cssText = 'position:fixed;left:0;top:50%;min-width:9em';
      if (kind === 'div') field.contentEditable = 'true';
      field.addEventListener('keydown', (event) => event.key === 'Enter' && field.blur());
      field.focus();
      window.given.keys.clear();
      window.__ticked.fill(0);
    }, kind);
    await page.keyboard.type('my Password was 42\n', { delay: 25 });
    await page.waitForTimeout(100);
    seen = await look();
    const text = await page.evaluate(() => {
      const field = document.getElementById('typed');
      const text = field.value ?? field.textContent;
      field.remove();
      return text.trim().replace(/\s/g, ' ');
    });
    check(text === 'my Password was 42', `the ${kind} holds "${text}"`);
    const bits = await ticked();
    check(seen.given.keys.length === 0 && bits.every((bits) => bits === 0) && seen.x === stood.x && seen.z === stood.z, `the program was given ${seen.given.keys} of what was typed into a ${kind}, and its ticks ${bits}`);
  }
  for (const shortcut of ['ControlLeft', 'AltLeft', 'MetaLeft']) {
    await page.keyboard.down(shortcut);
    await press('KeyM');
    await page.keyboard.up(shortcut);
  }
  await page.waitForTimeout(100);
  seen = await look();
  check(seen.given.keys.length === 0 && (await ticked()).every((bits) => bits === 0), `the program was given ${seen.given.keys} of a shortcut`);

  // Escape, which the program is not told of, and which lasts until they have left.
  await press('Escape');
  seen = await look();
  check(!seen.held && seen.given.held === 2 && seen.chip === 'You have the controls again', `after Escape: ${JSON.stringify(seen)}`);
  check(seen.given.keys.length === 0 && (await ticked()).every((bits) => bits === 0), 'the program was given Escape');
  await press('KeyT');
  await page.waitForTimeout(700);
  check(!(await look()).held, 'the program took its visitor again after Escape');
  // Nor by where they stand does it hear of a shortcut: the keys of one walk nobody.
  const before = await look();
  for (const shortcut of ['ControlLeft', 'AltLeft', 'MetaLeft']) {
    await page.keyboard.down(shortcut);
    await page.keyboard.press('KeyA', { delay: 100 });
    await page.keyboard.up(shortcut);
  }
  seen = await look();
  check(seen.x === before.x && seen.z === before.z, `a shortcut walked the person from ${before.x} to ${seen.x}`);
  await goOut();
  await comeIn(0, 2);
  await take();
  await page.click('#control');
  check(!(await look()).held, 'the button did not give the visitor back');
  await until('the page goes on saying that the controls are back', () => document.getElementById('control').hidden);

  // Two silences pause it, the third refuses it.
  await goOut();
  await comeIn(0, 2);
  await take();
  for (const silence of [1, 2, 3]) {
    await press('KeyB');
    await held(`silence ${silence} did not give the visitor back`, false);
    if (silence < 3) await held(`the program was not given its visitor again after silence ${silence}`, true);
  }
  await page.waitForTimeout(700);
  seen = await look();
  check(!seen.held && seen.given.held === 2, `after the third silence: ${JSON.stringify(seen)}`);

  // Walked out by the program.
  await goOut();
  await comeIn(0, 3);
  await take();
  // They look elsewhere than the program has them face. The first picture of the world goes on from the last of the inside, and then gets to where they look.
  await page.evaluate(() => {
    const { engine, player } = window.mv;
    player.face(1, 0);
    const { commit } = engine.graphics;
    let before;
    engine.graphics.commit = function () {
      commit.call(this);
      const { position, quaternion } = this.view;
      if (!this.covered) {
        window.outwards = { moved: position.distanceTo(before.position), turned: quaternion.angleTo(before.quaternion) };
        delete this.commit;
      }
      before = { position: position.clone(), quaternion: quaternion.clone() };
    };
  });
  await page.keyboard.down('KeyS');
  await until('the program could not walk its visitor out', () => window.mv.interiors.list()[0]?.state === 'ready');
  await page.keyboard.up('KeyS');
  seen = await look();
  check(!seen.held && seen.z > 4.3 && seen.z <= 4.9, `walked out the person stands at ${seen.z}, and the wall is at 4`);
  const outwards = await page.evaluate(() => window.outwards);
  check(outwards.moved < 1 && outwards.turned < 0.3, `the first picture of the world after being walked out is ${JSON.stringify(outwards)} from the one before`);
  await until('the picture does not get to where the person looks', () => {
    const { elements } = window.mv.world.view.matrixWorld;
    return Math.abs(Math.atan2(elements[8], elements[10]) - 1) < 0.01;
  });

  // What no gate lets through.
  await comeIn(0, 2);
  await take();
  const odd = await page.evaluate(async () => {
    const { blocks, interiors, player, world } = window.mv;
    const [block] = blocks.list();
    const interior = interiors.of(block.host);
    const asked = interior.asked;
    const frames = async () => {
      for (let frame = 0; frame < 3; frame += 1) await new Promise(requestAnimationFrame);
    };
    const found = [];
    for (const bad of [NaN, Infinity, -Infinity]) {
      for (const spoil of [(a) => (a.player.position[1] = bad), (a) => (a.player.yaw = bad), (a) => (a.view.position[0] = bad), (a) => (a.view.rotation[3] = bad), (a) => (a.view.fov = bad)]) {
        interior.asked = () => {
          const one = structuredClone(asked());
          if (one) spoil(one);
          return one;
        };
        await frames();
        const numbers = [...world.rig.matrixWorld.elements, ...world.camera.matrixWorld.elements, ...player.body.velocity.toArray()];
        if (interiors.steering || !numbers.every(Number.isFinite)) found.push(`${spoil} with ${bad}`);
      }
    }
    interior.asked = () => ({ player: { position: [0, 1e9, -1e9], yaw: 9 }, view: { position: [1e9, 1e9, 1e9], rotation: [0, 0, 0, 5], fov: 900 } });
    await frames();
    const { x, y, z } = world.rig.position;
    const far = { x: x - block.min.x - block.size.x / 2, y, z: z - block.min.z - block.size.z / 2 };
    delete interior.asked;
    interior.asked = asked;
    return { found, far };
  });
  check(odd.found.length === 0, `a number that is none came through: ${odd.found.join('; ')}`);
  check(odd.far.y <= 2 && odd.far.z >= -4.5 - 1e-3, `asked for a place far away the rig was put at ${JSON.stringify(odd.far)}`);

  // Left in the air, the person comes down by themselves.
  await goOut();
  await comeIn(0, 2);
  await take();
  await page.evaluate(() => {
    const interior = window.mv.interiors.of(window.mv.blocks.list()[0].host);
    const asked = interior.asked;
    interior.asked = () => {
      const one = asked();
      if (one) one.player.position[1] = 1.5;
      return one;
    };
  });
  await until('the program did not lift its visitor', () => window.mv.world.rig.position.y === 1.5);
  await press('Escape');
  await until('the person stayed in the air', () => window.mv.world.rig.position.y === 0);
  check(errors.length === 0, `the page threw: ${errors.join('; ')}`);
  return 'held and walked by the program, its keys and no typed ones, Escape and the button, three silences, walked out, and nothing that is no number in the pose';
}

/** A person is held by a program and has themselves back in every way there is, while somebody else looks on from outside. */
async function endings(browser, node) {
  const host = startHostOf(node, resolve(here, 'runtime/programs/steer'));
  const { page, errors, context } = await openPage(browser, node);
  if ((await page.evaluate(() => window.mv.world.backend)) !== 'webgpu') return 'not shown: without WebGPU no inside is drawn';
  const other = await openPage(browser, node);
  for (const one of [page, other.page]) await one.waitForFunction(() => window.mv.blocks.count() > 0, null, { timeout: WAIT_MS });
  await standAt(other.page, 7, 5);
  // The two must be linked before anything is judged by what one sees of the other, who sees the block's host as well.
  await other.page.waitForFunction(() => window.mv.world.scene.children.filter((part) => part.name.startsWith('avatar ') && part.visible).length > 1, null, { timeout: WAIT_MS }).catch(() => {
    throw new Error('the two pages never saw each other');
  });
  const until = (what, is, arg) => page.waitForFunction(is, arg, { timeout: 15_000 }).catch(() => {
    throw new Error(what);
  });

  // Every frame of the other's page in which the avatar it draws of the person is in the air, where only the program puts them: where that is, against the box.
  await other.page.evaluate(() => {
    const { blocks, world } = window.mv;
    const { min, size } = blocks.list()[0];
    const seen = (window.seen = { frames: 0, odd: 0, past: -Infinity, top: -Infinity });
    const note = () => {
      requestAnimationFrame(note);
      const root = world.scene.children.find((part) => part.name.startsWith('avatar ') && part.visible && part.position.y >= 0.5);
      if (!root) return;
      const head = root.getObjectByName('head');
      const at = head.getWorldPosition(root.position.clone());
      const { x, z } = root.position;
      seen.frames += 1;
      if (![...root.matrixWorld.elements, ...head.matrixWorld.elements].every(Number.isFinite)) seen.odd += 1;
      seen.past = Math.max(seen.past, min.x - x, x - min.x - size.x, min.z - z, z - min.z - size.z);
      seen.top = Math.max(seen.top, at.y - size.y);
    };
    note();
  });

  const comeIn = async () => {
    await standAt(page, 0, 2);
    await page.waitForFunction(() => window.mv.interiors.list()[0]?.state === 'entered', null, { timeout: WAIT_MS });
  };
  const goOut = async () => {
    await standAt(page, 0, 8);
    await until('the visitor is still inside', () => window.mv.interiors.list().every(({ state }) => state !== 'entered'));
  };
  const take = async () => {
    await page.keyboard.press('KeyT', { delay: 50 });
    await until('the program was not given its visitor', () => window.mv.interiors.steering);
  };
  const place = () => page.evaluate(() => {
    const { x, y, z } = window.mv.world.rig.position;
    return { x, y, z, speed: window.mv.player.body.velocity.length(), at: performance.now() };
  });

  const edit = async () => {
    const file = join(host.dir, 'main.js');
    writeFileSync(file, `${readFileSync(file, 'utf8')}\n// edited\n`);
  };
  const ways = {
    escape: () => page.keyboard.press('Escape'),
    'escape on another key': () => page.evaluate(() => void document.body.dispatchEvent(new KeyboardEvent('keydown', { code: 'CapsLock', key: 'Escape', bubbles: true }))),
    button: () => page.click('#control'),
    async finger() {
      // One thumb stays on the stick, and another finger taps the button.
      const { touch, middle } = await fingers({ page, context });
      await page.evaluate(() => document.body.classList.add('touch'));
      const thumb = { ...(await middle('stick')), id: 1 };
      const tap = { ...(await middle('control')), id: 2 };
      await touch('touchStart', [thumb]);
      await touch('touchStart', [thumb, tap]);
      await page.waitForTimeout(60);
      await touch('touchEnd', [tap]);
      await page.waitForTimeout(300);
      const back = await page.evaluate(() => !window.mv.interiors.steering);
      await touch('touchEnd', []);
      await page.evaluate(() => document.body.classList.remove('touch'));
      check(back, 'a tap on the button did nothing while a thumb was on the stick');
    },
    throws: () => page.keyboard.press('KeyX', { delay: 50 }),
    edited: edit,
    hangs: () => page.keyboard.press('KeyH', { delay: 50 }),
    'edited again': edit,
    vanishes: () => host.kill(),
  };
  const took = [];
  for (const [name, end] of Object.entries(ways)) {
    await comeIn();
    if (end === edit) {
      // The program before broke for good: an edit brings one that did not, which then holds the visitor while it is edited once more.
      await end();
      await page.waitForFunction(() => !window.mv.interiors.list().some(({ state }) => state === 'entered'), null, { timeout: WAIT_MS });
      await comeIn();
    }
    await take();
    if (name === 'escape') {
      await page.keyboard.press('KeyG', { delay: 50 });
      await other.page.waitForFunction(() => window.seen.frames > 60, null, { timeout: 15_000 }).catch(async () => {
        const drawn = await other.page.evaluate(() => window.mv.world.scene.children.filter((part) => part.name.startsWith('avatar ')).map((part) => [part.name, part.visible, ...part.position.toArray()]));
        throw new Error(`nobody saw the person where the program put them: they are at ${JSON.stringify(await place())}, and the other's page has ${JSON.stringify(drawn)}`);
      });
    }
    await page.keyboard.down('KeyW');
    await page.waitForTimeout(150);
    const from = Date.now();
    await end();
    await until(`${name}: the person is still held`, () => !window.mv.interiors.steering);
    took.push(`${name} ${Date.now() - from}`);
    // Down on the floor, at their own pace, with their eye at its height.
    await until(`${name}: the person does not walk on the floor by themselves`, () => {
      const { interiors, player, world } = window.mv;
      const speed = player.body.velocity.length();
      const inside = interiors.list().some(({ state }) => state === 'entered');
      return !interiors.steering && world.rig.position.y === 0 && speed > 2.95 && speed < (inside ? 3.05 : 8.8)
        && Math.abs(world.rig.rotation.y) < 1e-6 && Math.abs(world.camera.position.y - (inside ? 1.6 : world.camera.position.y)) < 0.01 && world.camera.position.z === 0;
    });
    await page.keyboard.up('KeyW');
    await until(`${name}: the person walks on with no key down`, () => window.mv.player.body.velocity.length() === 0);
    const one = await place();
    await page.waitForTimeout(200);
    const two = await place();
    check(one.x === two.x && one.z === two.z, `${name}: the person went from ${JSON.stringify(one)} to ${JSON.stringify(two)} with no key down`);
    if (name !== 'vanishes') await goOut();
  }
  const seen = await other.page.evaluate(() => window.seen);
  check(seen.odd === 0, `the other's page drew numbers that are none: ${JSON.stringify(seen)}`);
  check(seen.past > 0.2 && seen.past < 0.5, `the person was seen ${seen.past} m past a wall`);
  check(seen.top <= 0, `the head was seen ${seen.top} m over the roof`);
  check(errors.length === 0 && other.errors.length === 0, `a page threw: ${[...errors, ...other.errors].join('; ')}`);
  return `ms until free: ${took.join(', ')}; seen by another ${seen.past.toFixed(2)} m past a wall and ${(-seen.top).toFixed(2)} m under the roof in ${seen.frames} frames`;
}

/**
 * Runs in a page: from now on notes, at the end of every tick, where the person's own avatar is drawn and
 * where they are seen from (`window.seen`). `wrong` counts the frames in which it was not in the scene that was
 * drawn, `unseen` those in which it was not shown or, held by a program, was. `away` is the farthest the camera
 * was from them in a frame on either side of each time the picture went from one scene to the other, and
 * `beyond` the farthest it was on the other side of the block's walls.
 */
function watchSelf() {
  const { blocks, interiors, player, world } = window.mv;
  const seen = (window.seen = { frames: 0, inside: 0, wrong: 0, unseen: 0, away: [], beyond: 0 });
  const { min, size } = blocks.list()[0];
  const { commit } = world;
  let before;
  world.commit = function () {
    commit.call(this);
    const covered = document.body.classList.contains('inside');
    const { object } = player.avatar;
    const { x, y, z } = world.view.position;
    const away = Math.hypot(x - world.rig.position.x, y - world.rig.position.y - 1.44, z - world.rig.position.z);
    let shown = object.visible;
    for (let part = object.parent; part; part = part.parent) shown &&= part.visible;
    seen.frames += 1;
    seen.inside += Number(covered);
    seen.wrong += Number(object.parent !== (covered ? interiors.of(interiors.drawn).people : world.scene));
    seen.unseen += Number(shown === interiors.steering);
    if (before && before.covered !== covered) seen.away.push(Math.max(away, before.away));
    if (!interiors.steering) {
      const within = Math.min(x - min.x, min.x + size.x - x, z - min.z, min.z + size.z - z, size.y - y);
      seen.beyond = Math.max(seen.beyond, covered ? -within : within);
    }
    before = { covered, away };
  };
}

/** A block is gone through in the air and in the third person, and its program has the last word on flight. */
async function through(browser, node) {
  startHostOf(node, resolve(here, 'runtime/programs/steer'));
  const { page, errors } = await openPage(browser, node);
  if ((await page.evaluate(() => window.mv.world.backend)) !== 'webgpu') return 'not shown: without WebGPU no inside is drawn';
  await standBefore(page, 8);
  await page.waitForFunction(() => window.mv.interiors.list()[0]?.state === 'ready', null, { timeout: WAIT_MS });
  const stands = () => page.evaluate(() => {
    const { blocks, interiors, player, world } = window.mv;
    const [block] = blocks.list();
    const { x, y, z } = world.rig.position;
    const { flying, grounded } = player.body;
    return { x: x - block.min.x - block.size.x / 2, y, z: z - block.min.z - block.size.z / 2, flying, grounded, told: window.told, inside: interiors.drawn !== undefined, held: interiors.steering };
  });
  /** Waits until what `stands` gives has all of `want`: a value, or the least and the most of a number. */
  const until = async (what, want) => {
    const end = Date.now() + 10_000;
    for (;;) {
      const now = await stands();
      if (Object.entries(want).every(([key, value]) => (Array.isArray(value) ? now[key] >= value[0] && now[key] <= value[1] : now[key] === value))) return now;
      if (Date.now() > end) throw new Error(`${what}: ${JSON.stringify(now)}`);
      await new Promise((done) => setTimeout(done, 10));
    }
  };
  const press = (key) => page.keyboard.press(key, { delay: 50 });
  const go = async (key, what, want) => {
    await page.keyboard.down(key);
    await until(what, want);
    await page.keyboard.up(key);
  };
  const shoot = async (name) => {
    if (!shots) return;
    mkdirSync(shots, { recursive: true });
    await page.waitForTimeout(800);
    await page.screenshot({ path: join(shots, `through-${name}.png`) });
  };
  // What the program is told of whether its visitor stands on something.
  await page.evaluate(() => {
    const { blocks, interiors } = window.mv;
    const interior = interiors.of(blocks.list()[0].host);
    const { give } = interior;
    interior.give = (given) => {
      window.told = given.grounded;
      give(given);
    };
  });
  await page.evaluate(watchSelf);

  // In through the top, and out through the wall on the far side.
  await press('KeyF');
  await go('Space', 'they do not fly up', { flying: true, y: [8, 80] });
  await go('KeyW', 'they do not fly over the block', { z: [-3, 1.5] });
  await page.waitForTimeout(400);
  await go('KeyC', 'they do not sink into the block', { inside: true, y: [0, 1.6] });
  await page.waitForTimeout(300);
  const within = await stands();
  check(within.flying && within.told === false && within.y > 0.1, `flown in through the top they are at ${JSON.stringify(within)}`);
  await shoot('flying');
  await go('KeyW', 'they do not fly out through the wall', { inside: false, z: [-40, -5] });
  const out = await stands();
  check(out.flying && Math.abs(out.y - within.y) < 0.05, `flown out through the wall they are at ${JSON.stringify(out)}, and were at ${JSON.stringify(within)}`);
  const seen = await page.evaluate(() => window.seen);
  check(seen.away.length === 2 && seen.away.every((far) => far < 1), `the picture went from one scene to the other with the camera ${seen.away} m away`);

  // The program takes them out of the air, keeps them there, and lets them go.
  await standAt(page, 0, 2);
  await go('Space', 'they do not fly up inside', { inside: true, flying: true, y: [1, 2] });
  await press('KeyT');
  const held = await until('the program was not given its visitor', { held: true });
  check(!held.flying && held.y > 0.9 && held.told === false, `taken out of the air they are at ${JSON.stringify(held)}`);
  await page.waitForTimeout(300);
  check((await stands()).y > 0.9, 'they fell while the program held them');
  await press('KeyT');
  await until('let go in the air they do not fall to the floor', { held: false, flying: false, grounded: true, y: 0, told: true });

  // No flight in here.
  await press('KeyF');
  await go('Space', 'they do not fly up inside', { flying: true, y: [1, 2] });
  await press('KeyL');
  await until('they fly on where the program forbids it', { flying: false, grounded: true, y: 0 });
  await shoot('standing');
  await press('KeyF');
  await page.waitForTimeout(200);
  check((await stands()).grounded, 'the key started a flight that the program forbids');
  await press('Space');
  await until('they cannot jump where flight is forbidden', { grounded: false, told: false, y: [0.3, 1.6] });
  await until('they did not land', { grounded: true, told: true });
  await go('KeyS', 'they did not walk out', { inside: false, z: [5, 40] });
  await press('KeyF');
  await go('Space', 'they cannot fly outside', { flying: true, y: [0.5, 2] });
  await page.waitForTimeout(400);
  await go('KeyW', 'they fly in where the program forbids it', { inside: true, flying: false });
  await until('they do not fall once they are in', { grounded: true, y: 0 });
  await press('KeyL');
  await page.waitForTimeout(200);
  check((await stands()).grounded, 'the flight was taken up again by itself');
  await press('KeyF');
  await until('they cannot fly after the program allowed it again', { flying: true });

  const all = await page.evaluate(() => window.seen);
  check(all.inside > 0 && all.inside < all.frames && all.wrong + all.unseen === 0, `of ${all.frames} frames their avatar was in a scene that was not drawn in ${all.wrong}, and not shown, or shown while they were held, in ${all.unseen}`);
  check(all.beyond < 0.001, `the camera was ${all.beyond} m on the other side of a wall`);
  check(errors.length === 0, `the page threw: ${errors.join('; ')}`);
  return `in through the top and out through a wall with the camera ${seen.away.map((far) => far.toFixed(2)).join(' and ')} m away; taken out of the air and dropped; no flight where it is forbidden; seen by themselves in all ${all.frames} frames, ${all.inside} of them inside`;
}

/**
 * Runs in a page: from now on notes, at the end of every tick, where the one other person is drawn and
 * whether that is right (`window.others`). A block's host has an avatar too, which is never to be inside, and
 * may be in the world for a moment before its block is.
 */
function watchOther() {
  const { interiors, blocks, world } = window.mv;
  const seen = (window.others = { frames: 0, inside: 0, missing: 0, twice: 0, wrong: [], at: null });
  const other = world.scene.children.find(({ name }) => name.startsWith('avatar ') && !blocks.list().some(({ host }) => name.endsWith(host))).name;
  const commit = world.commit;
  world.commit = function () {
    commit.call(this);
    const rooms = interiors.list().map(({ host, state }) => ({ host, state, room: interiors.of(host) })).filter(({ room }) => room);
    const here = rooms.find(({ state }) => state === 'entered');
    const found = [world.scene, ...rooms.map(({ room }) => room.scene)].flatMap((scene) => {
      const inIt = [];
      scene.traverse((thing) => (scene === world.scene ? thing.name === other : thing.name.startsWith('avatar ')) && inIt.push({ scene, thing }));
      return inIt;
    });
    seen.frames += 1;
    if (found.length === 0) seen.missing += 1;
    if (found.length > 1) seen.twice += 1;
    if (found.length !== 1) return;
    const [{ scene, thing }] = found;
    const place = thing.position;
    const covered = document.body.classList.contains('inside');
    const block = blocks.at(place)?.host;
    const right = covered && here && block === here.host ? here.room.scene : world.scene;
    if (scene !== right) seen.wrong.push([covered, block, scene === world.scene ? 'the world' : 'an interior']);
    if (scene !== world.scene) seen.inside += 1;
    // In the interior's frame, as it was drawn.
    seen.at = { inside: scene !== world.scene, visible: thing.visible && thing.parent.visible, x: thing.matrixWorld.elements[12], z: thing.matrixWorld.elements[14] };
  };
}

/** How many pixels of two pictures differ in their left halves and in their right ones. */
function halvesDiffer(page, one, two) {
  return page.evaluate(async (pictures) => {
    const [a, b] = await Promise.all(pictures.map(async (text) => {
      const bitmap = await createImageBitmap(new Blob([Uint8Array.from(atob(text), (c) => c.charCodeAt(0))]));
      const context = new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d');
      context.drawImage(bitmap, 0, 0);
      return context.getImageData(0, 0, bitmap.width, bitmap.height);
    }));
    const count = [0, 0];
    for (let i = 0; i < a.data.length; i += 4) {
      const off = Math.abs(a.data[i] - b.data[i]) + Math.abs(a.data[i + 1] - b.data[i + 1]) + Math.abs(a.data[i + 2] - b.data[i + 2]);
      if (off > 60) count[(i / 4) % a.width < a.width / 2 ? 0 : 1] += 1;
    }
    return count;
  }, [one.toString('base64'), two.toString('base64')]);
}

async function others(browser, node) {
  const folder = resolve(here, 'runtime/programs/people');
  const host = startHostOf(node, folder);
  const ann = { name: 'ann', ...(await openPage(browser, node)) };
  if ((await ann.page.evaluate(() => window.mv.world.backend)) !== 'webgpu') return 'not shown: without WebGPU no inside is drawn';
  const bob = { name: 'bob', ...(await openPage(browser, node)) };
  const both = [ann, bob];
  const until = (one, what, is, arg, timeout = 15_000) => one.page.waitForFunction(is, arg, { timeout }).catch(async () => {
    throw new Error(`${one.name}: ${what}; the page has ${JSON.stringify(await one.page.evaluate(() => [window.others, window.mv.interiors.list().map(({ state }) => state)]))}`);
  });
  const entered = (one) => until(one, 'the inside is not drawn', () => document.body.classList.contains('inside'), null, WAIT_MS);
  const sees = (one, what, want) => until(one, what, (want) => Object.entries(want).every(([key, value]) => (typeof value === 'number' ? Math.abs(window.others.at?.[key] - value) < 0.1 : window.others.at?.[key] === value)), want);
  for (const one of both) await one.page.waitForFunction(() => window.mv.blocks.count() > 0, null, { timeout: WAIT_MS });

  // Ann alone inside, looking at the middle from the far wall, through her own eyes. Bob waits by the road, and then walks in.
  await standAt(ann.page, 0, -2.5);
  await ann.page.evaluate(() => {
    const { player } = window.mv;
    player.face(Math.PI, 0);
    player.distance = 0;
  });
  await standAt(bob.page, 0.5, 6);
  await entered(ann);
  for (const one of both) {
    await until(one, 'the other did not join', () => window.mv.avatars.count() === 2, null, WAIT_MS);
    await one.page.evaluate(watchOther);
  }
  await sees(ann, 'bob is not in the world while he is outside', { inside: false });
  await until(bob, 'its interior is not ready', () => window.mv.interiors.list()[0]?.state === 'ready', null, WAIT_MS);
  await ann.page.waitForTimeout(500);
  const programs = () => Promise.all(both.map((one) => one.page.evaluate(() => window.mv.world.renderer.info.memory.programs)));
  const before = await programs();
  const walk = async (one, key, is, arg) => {
    await one.page.keyboard.down(key);
    await until(one, `did not get there with ${key}`, is, arg);
    await one.page.keyboard.up(key);
  };
  const zIs = ([way, z]) => {
    const { blocks, world } = window.mv;
    const [block] = blocks.list();
    return way * (world.rig.position.z - block.min.z - block.size.z / 2 - z) >= 0;
  };
  const zOf = (one) => one.page.evaluate(() => { const [block] = window.mv.blocks.list(); return window.mv.world.rig.position.z - block.min.z - block.size.z / 2; });
  const xOf = (one) => one.page.evaluate(() => { const [block] = window.mv.blocks.list(); return window.mv.world.rig.position.x - block.min.x - block.size.x / 2; });
  await walk(bob, 'KeyW', zIs, [-1, 0.5]);
  await entered(bob);
  const standing = { x: await xOf(bob), z: await zOf(bob) };
  await sees(ann, 'bob is not drawn inside where he stands', { inside: true, visible: true, ...standing });
  await sees(bob, 'ann is not drawn inside where she stands', { inside: true, visible: true, x: 0, z: -2.5 });
  const after = await programs();
  check(after[0] === before[0], `the first to come in had ann's renderer hold ${after[0]} programs in place of ${before[0]}`);

  // What ann sees, with him and without: the program takes him out and brings him back.
  await ann.page.waitForTimeout(300);
  const shoot = async (name) => {
    const path = shots && join(shots, `others-${name}.png`);
    if (shots) mkdirSync(shots, { recursive: true });
    return ann.page.screenshot({ path, clip: { x: 340, y: 100, width: 600, height: 520 } });
  };
  const shown = await shoot('shown');
  await ann.page.keyboard.press('KeyP', { delay: 50 });
  await sees(ann, 'bob is still shown after the program turned people off', { inside: true, visible: false });
  await ann.page.waitForTimeout(100);
  const hidden = await shoot('off');
  await ann.page.keyboard.press('KeyP', { delay: 50 });
  await sees(ann, 'bob is not shown after the program turned people on again', { inside: true, visible: true });
  await ann.page.waitForTimeout(100);
  const again = await shoot('on');
  const differ = async (one, two) => (await halvesDiffer(ann.page, one, two)).reduce((sum, half) => sum + half);
  const pixels = [await differ(shown, hidden), await differ(hidden, again)];
  check(pixels.every((count) => count > 2000), `bob takes ${pixels} pixels of ann's picture`);

  // What bob sees of himself is not the program's to take out.
  const himself = (shown) => until(bob, `the program ${shown ? 'shows' : 'takes out'} more or less than ann`, (shown) => {
    const { interiors, player } = window.mv;
    const { people, known } = interiors.of(interiors.drawn);
    const { object } = player.avatar;
    return object.visible && object.parent === people && people.visible && known.visible === shown;
  }, shown);
  for (const shown of [false, true]) {
    await himself(!shown);
    // Up and down again within one frame is no second press.
    await bob.page.waitForTimeout(100);
    await bob.page.keyboard.press('KeyP', { delay: 50 });
    await himself(shown);
  }

  // Bob walks out through the wall and back in, and then ann does through another.
  await walk(bob, 'KeyS', zIs, [1, 5]);
  await sees(ann, 'bob walked out and is still drawn inside', { inside: false });
  await sees(bob, 'ann is not in the world bob walked out to', { inside: false });
  await walk(bob, 'KeyW', zIs, [-1, 1]);
  await sees(ann, 'bob came back and is not drawn', { inside: true, visible: true });
  await sees(bob, 'bob came back and ann is not drawn', { inside: true, visible: true });
  await walk(ann, 'KeyS', zIs, [-1, -5]);
  await sees(ann, 'bob is not in the world ann walked out to', { inside: false });
  await walk(ann, 'KeyW', zIs, [1, -2]);
  await sees(ann, 'ann came back and bob is not drawn', { inside: true, visible: true });

  // Next door, over the 4 m that lie between any two blocks: ann walks there, and bob is there from one frame to the next.
  const [x, z] = CORNER.split(',').map(Number);
  startHostOf(node, folder, `${x + 12},${z}`);
  for (const one of both) {
    await until(one, 'the block next door is not ready', () => window.mv.interiors.list().filter(({ state }) => state === 'ready').length === 1, null, WAIT_MS);
    await one.page.evaluate(() => window.mv.player.face(-Math.PI / 2, 0));
  }
  const nextDoor = (corner) => window.mv.world.rig.position.x > corner + 14;
  await walk(ann, 'KeyW', nextDoor, x);
  await entered(ann);
  await sees(ann, 'bob stayed in the block ann left, and is drawn in the one she is in', { inside: false });
  await standAt(bob.page, 14, 0);
  await entered(bob);
  for (const one of both) await sees(one, 'the two are next door and not drawn to each other', { inside: true, visible: true });

  // Back to the first block, whose host goes with both of them inside.
  for (const one of both) await standAt(one.page, one === ann ? -1 : 1, 0);
  for (const one of both) await sees(one, 'the two are back and not drawn to each other', { inside: true, visible: true });
  await host.kill();
  for (const one of both) await until(one, 'the other did not come back to the world when the block went', () => !document.body.classList.contains('inside') && window.others.at?.inside === false, null, WAIT_MS);
  host.start();
  for (const one of both) await until(one, 'the two are not drawn to each other after the block came back', () => window.others.at?.inside === true, null, 2 * WAIT_MS);
  const seen = await Promise.all(both.map((one) => one.page.evaluate(() => window.others)));
  for (const [at, { missing, twice, wrong }] of seen.entries()) check(missing + twice + wrong.length === 0, `${both[at].name}: of ${seen[at].frames} frames the other was in no scene in ${missing}, in two in ${twice} and in the wrong one in ${wrong.length}: ${JSON.stringify(wrong.slice(0, 3))}`);

  // Bob goes for good, from inside.
  await bob.context.close();
  opened.splice(opened.indexOf(bob.context), 1);
  await until(ann, 'bob is gone and still drawn', () => {
    const { avatars, interiors, player } = window.mv;
    const { host } = interiors.list().find(({ state }) => state === 'entered');
    const { people, known } = interiors.of(host);
    // The two hosts have an avatar each. `known` hangs in `people`, and what is ann's own beside it.
    return avatars.count() === 2 && known.children.length === 0 && people.children.length === 2 && people.children.includes(player.avatar.object);
  }, null, WAIT_MS);
  for (const one of both) check(one.errors.length + one.complaints.length === 0, `${one.name}'s page: ${[...one.errors, ...one.complaints].join('; ')}`);
  return `each drawn to the other in all of ${seen.map(({ frames, inside }) => `${frames} frames (${inside} inside)`).join(' and ')}, ${pixels[0]} pixels of the picture; ${before[0]} programs before the first came in and after; off and on again by the program; out and back, into the next block, the block gone and back, and gone for good`;
}

/**
 * Runs in a page: from now on notes, at the end of every tick, how many ways each of the other people inside
 * is drawn (`window.drawnBy`): by the page, and by the program (a mark of runtime/programs/people).
 */
function watchBoth() {
  const { interiors, world } = window.mv;
  const seen = (window.drawnBy = { frames: 0, marked: 0, missing: 0, twice: 0 });
  const commit = world.commit;
  world.commit = function () {
    commit.call(this);
    const { scene, people } = interiors.of(interiors.list().find(({ state }) => state === 'entered').host);
    const place = ({ matrixWorld: { elements } }) => [elements[12], elements[14]];
    const marks = [], all = [], drawn = new Set();
    scene.traverseVisible((thing) => Math.abs(thing.matrixWorld.elements[13] + 1) < 1e-3 && marks.push(place(thing)));
    people.traverse((thing) => thing.name.startsWith('avatar ') && all.push(thing));
    people.traverseVisible((thing) => drawn.add(thing));
    const ways = all.map((one) => Number(drawn.has(one)) + marks.filter(([x, z]) => Math.hypot(x - place(one)[0], z - place(one)[1]) < 0.3).length);
    seen.frames += 1;
    if (marks.length > 0) seen.marked += 1;
    if (ways.includes(0)) seen.missing += 1;
    if (ways.some((count) => count > 1)) seen.twice += 1;
  };
}

async function unknown(browser, node) {
  const host = startHostOf(node, resolve(here, 'runtime/programs/people'));
  const open = async (name, query) => ({ name, ...(await openPage(browser, node, { query })) });
  const ann = await open('ann');
  if ((await ann.page.evaluate(() => window.mv.world.backend)) !== 'webgpu') return 'not shown: without WebGPU no inside is drawn';
  const bob = await open('bob'), cat = await open('cat', 'safemode');
  for (const one of [ann, bob, cat]) await one.page.waitForFunction(() => window.mv.blocks.count() > 0, null, { timeout: WAIT_MS });
  // Ann looks in from the far wall, through her own eyes: bob is on the left of her picture and cat on the right.
  await standAt(ann.page, 0, -3);
  await ann.page.evaluate(() => {
    const { player } = window.mv;
    player.face(Math.PI, 0);
    player.distance = 0;
  });
  await standAt(bob.page, 0.8, -1);
  await standAt(cat.page, -0.8, -1);

  /** Whom ann is shown, from the left: for each person drawn inside and seen, where they stand and whether her copy knows them. */
  const shown = () => {
    const { interiors, programs } = window.mv;
    const one = interiors.list().find(({ state }) => state === 'entered');
    if (!one) return null;
    const { people, known } = interiors.of(one.host);
    const list = [];
    people.traverseVisible((thing) => thing.name.startsWith('avatar ') && list.push({ x: thing.matrixWorld.elements[12], known: thing.parent === known }));
    return { list: list.sort((a, b) => b.x - a.x), welcomed: programs.list()[0].channel?.state === 'welcomed', epoch: programs.list()[0].channel?.epoch };
  };
  const until = (what, is, arg, timeout = WAIT_MS) => ann.page.waitForFunction(`((is, arg) => { const seen = (${shown})(); return seen && is(seen, arg) && seen; })(${is}, ${JSON.stringify(arg ?? null)})`, null, { timeout }).then((found) => found.jsonValue()).catch(async () => {
    throw new Error(`${what}; ann's page has ${JSON.stringify(await ann.page.evaluate(shown))}`);
  });
  const both = ({ list, welcomed }) => welcomed && list.length === 2 && list[0].known && list[0].x > 0 && !list[1].known && list[1].x < 0;
  const catAlone = ({ list, welcomed }) => welcomed && list.length === 1 && !list[0].known && list[0].x < 0;
  await until('bob, who is welcomed, and cat, who is not, are not both drawn', both);
  check(halfStatus(host).welcomed === 2, `the host half says it welcomed ${halfStatus(host).welcomed}, where only two pages run a copy`);

  const shoot = async (name) => {
    await ann.page.waitForTimeout(300);
    if (shots) mkdirSync(shots, { recursive: true });
    return ann.page.screenshot({ path: shots && join(shots, `unknown-${name}.png`), clip: { x: 340, y: 100, width: 600, height: 520 } });
  };
  const all = await shoot('all');
  await ann.page.keyboard.press('KeyP', { delay: 50 });
  await until('the program turned people off, and cat is not all who is drawn', catAlone);
  const one = await shoot('cat-alone');
  await ann.page.evaluate(watchBoth);

  // The host half ends while people are off: whom nobody knows any more the page draws, until the next half has named them.
  process.kill(halfProcess(host.pid()), 'SIGKILL');
  await until('bob is not drawn while there is no host half', ({ list, welcomed }) => !welcomed && list.length === 2 && list.every(({ known }) => !known));
  await until('bob is still drawn after the next host half named him', ({ list, welcomed, epoch }) => welcomed && epoch === 2 && list.length === 1 && !list[0].known && list[0].x < 0);

  await standAt(cat.page, 0, 8);
  await until('cat left and is still drawn inside', ({ list }) => list.length === 0);
  const none = await shoot('nobody');
  const { frames, marked, missing, twice } = await ann.page.evaluate(() => window.drawnBy);
  check(marked > 0 && marked < frames && missing + twice === 0, `of ${frames} frames somebody inside was drawn by nobody in ${missing}, and by the page and the program both in ${twice}; the program drew somebody in ${marked}`);
  await standAt(cat.page, -0.8, -1);
  await ann.page.keyboard.press('KeyP', { delay: 50 });
  await until('the program turned people on again and not both are drawn', both);
  const [bobs, cats] = [await halvesDiffer(ann.page, all, one), await halvesDiffer(ann.page, one, none)];
  check(bobs[0] > 1000 && cats[1] > 1000 && cats[0] === 0, `bob took ${bobs[0]} pixels of the left half with him; cat took ${cats[1]} of the right one, and ${cats[0]} of the left one`);
  for (const one of [ann, bob, cat]) check(one.errors.length + one.complaints.length === 0, `${one.name}'s page: ${[...one.errors, ...one.complaints].join('; ')}`);
  return `with people off the one who is welcomed is gone (${bobs[0]} pixels) and the one who is not is drawn (${cats[1]} pixels); while no host half ran both were drawn, and the next one hid the first again; each was drawn once in all of those ${frames} frames, the first by the program in ${marked} and else by the page`;
}

/**
 * Runs in a page: from now on notes at the end of every tick what is drawn of people in mulholland
 * (`window.herd`): the visitor's own animal and the others', each with where it stands and whether it sits (its
 * nose is up), and how many ghosts. `wrong` counts the pictures in which somebody was not one animal, from the
 * first that had an animal of somebody else's.
 */
function watchHerd() {
  const { interiors, world } = window.mv;
  const herd = (window.herd = { own: null, others: [], ghosts: 0, frames: 0, wrong: 0 });
  const commit = world.commit;
  world.commit = function () {
    commit.call(this);
    Object.assign(herd, { own: null, others: [], ghosts: 0 });
    const entered = interiors.list().find(({ state }) => state === 'entered');
    if (!entered) return;
    interiors.of(entered.host).scene.traverseVisible(({ name, matrixWorld: { elements: m } }) => {
      const animal = { x: m[12], z: m[14], sits: -m[9] / Math.hypot(m[8], m[9], m[10]) > 0.4 };
      if (name === 'capybara') herd.own = animal;
      if (name === 'another capybara') herd.others.push(animal);
      if (name.startsWith('avatar ')) herd.ghosts += 1;
    });
    if (herd.frames === 0 && herd.others.length === 0) return;
    herd.frames += 1;
    if (herd.others.length !== 1 || herd.ghosts !== 0) herd.wrong += 1;
  };
}

async function capybaras(browser, node) {
  startHostOf(node, 'mulholland');
  const bob = { name: 'bob', ...(await openPage(browser, node)) };
  if ((await bob.page.evaluate(() => window.mv.world.backend)) !== 'webgpu') return 'not shown: without WebGPU no inside is drawn';
  const ann = { name: 'ann', ...(await openPage(browser, node)) };
  const until = (one, what, is, arg) => one.page.waitForFunction(`((is, arg) => is(window.herd, arg))(${is}, ${JSON.stringify(arg ?? null)})`, null, { timeout: WAIT_MS }).catch(async () => {
    throw new Error(`${one.name}: ${what}; the page has ${JSON.stringify(await one.page.evaluate(() => window.herd))}`);
  });
  for (const one of [bob, ann]) {
    await one.page.waitForFunction(() => window.mv.blocks.count() > 0, null, { timeout: WAIT_MS });
    await one.page.evaluate(watchHerd);
  }
  await standAt(bob.page, 0, 3);
  await until(bob, 'he is no capybara', ({ own }) => own);
  await bob.page.keyboard.press('KeyE', { delay: 50 });
  await until(bob, 'he does not sit', ({ own }) => own.sits);

  await standAt(ann.page, 0, 6);
  await until(ann, 'she does not find bob sitting where he is', ({ others: [he] }) => he?.sits && Math.hypot(he.x, he.z - 3) < 0.5);
  await ann.page.waitForTimeout(500);
  if (shots) {
    mkdirSync(shots, { recursive: true });
    await ann.page.screenshot({ path: join(shots, 'capybaras-sits.png') });
  }
  await bob.page.keyboard.down('KeyW');
  await until(ann, 'bob does not get up and walk', ({ others: [he] }) => he && !he.sits && he.z < 1);
  await bob.page.keyboard.up('KeyW');
  await ann.page.keyboard.press('KeyE', { delay: 50 });
  await until(bob, 'ann does not sit down', ({ others: [she] }) => she?.sits);
  const { frames, wrong } = await ann.page.evaluate(() => window.herd);
  check(wrong === 0, `in ${wrong} of ${frames} pictures bob was not one capybara and no ghost`);

  await bob.page.evaluate(() => window.mv.player.face(Math.PI, 0));
  await bob.page.keyboard.down('KeyW');
  await until(ann, 'bob walked out and his animal is still there', ({ own, others, ghosts }) => own && others.length + ghosts === 0);
  await bob.page.keyboard.up('KeyW');
  await ann.page.waitForFunction(() => window.mv.world.scene.children.filter(({ name }) => name.startsWith('avatar ')).length === 2, null, { timeout: WAIT_MS })
    .catch(() => { throw new Error('bob is not drawn on the street, beside the host'); });
  for (const one of [ann, bob]) check(one.errors.length + one.complaints.length === 0, `${one.name}'s page: ${[...one.errors, ...one.complaints].join('; ')}`);
  return `bob sat before ann came and she found him sitting; he walked, she sat, he left and no animal stayed; one capybara and no ghost in all of her ${frames} pictures of him`;
}

/**
 * Runs in the page. Notes of every frame where the person stands, how the inside of the block nearest to
 * them stands and what the page says above the world, and how many frames they were in that block's box
 * without its inside being ready: `window.walked`.
 */
function watchWall() {
  const { blocks, interiors, world } = window.mv;
  const { position } = world.rig;
  const notice = document.getElementById('notice');
  const walked = (window.walked = { frames: 0, early: 0, says: [], z: position.z });
  const look = () => {
    const block = blocks.at(position);
    const state = block && interiors.list().find((one) => one.host === block.host)?.state;
    walked.frames += 1;
    walked.early += Number(block !== null && state !== 'ready' && state !== 'entered');
    if (walked.says.at(-1) !== notice.textContent) walked.says.push(notice.textContent);
    requestAnimationFrame(look);
  };
  look();
}

/** Edits the program of runtime/programs/door that a host serves, to one that gets ready like this. */
function getsReady(host, word) {
  const file = join(host.dir, 'main.js');
  writeFileSync(file, readFileSync(file, 'utf8').replace(/GETS_READY = '[^']*'/, `GETS_READY = '${word}'`));
}

/** Nobody is in a block before its inside is ready: what a wall does while it is closed, and when it is. */
async function wall(browser, node) {
  const BODY = 0.3; // engine/player/PlayerBody.ts
  const door = resolve(here, 'runtime/programs/door');
  const slow = startHostOf(node, door, '29,29');
  const { page, errors } = await openPage(browser, node);
  if ((await page.evaluate(() => window.mv.world.backend)) !== 'webgpu') return 'not shown: without WebGPU no inside is drawn, and no wall stops anybody';
  const until = (page, what, is, arg, within = 10_000) => page.waitForFunction(is, arg, { timeout: within }).catch(async () => {
    const now = await page.evaluate(() => ({ at: window.mv.world.rig.position.toArray(), says: document.getElementById('notice').textContent, interiors: window.mv.interiors.list() }));
    throw new Error(`${what}: ${JSON.stringify(now)}`);
  });
  const stands = (page) => page.evaluate(() => {
    const { blocks, world } = window.mv;
    const [block] = blocks.list();
    const { x, z } = world.rig.position;
    return { x: x - block.min.x, out: z - block.min.z - block.size.z, says: document.getElementById('notice').textContent };
  });
  const entered = (page, what, within) => until(page, what, () => window.mv.interiors.list()[0]?.state === 'entered' && document.getElementById('notice').textContent === '', null, within);
  /** Waits until the person presses against the wall they came at, with the page saying `says`, and gives where they stand. */
  const stopped = async (page, says) => {
    await until(page, `at the wall the page does not say "${says}"`, ([says, body]) => {
      const { blocks, world } = window.mv;
      const [block] = blocks.list();
      return Math.abs(world.rig.position.z - block.min.z - block.size.z - body) < 1e-6 && document.getElementById('notice').textContent.startsWith(says);
    }, [says, BODY], WAIT_MS);
    if (shots) await page.screenshot({ path: join(shots, `wall-${says.toLowerCase().replaceAll(/[^a-z]+/g, '-')}.png`) });
    return stands(page);
  };
  /** Whether the person is still held at the wall after `ms` of pressing on. */
  const holds = async (page, ms, why) => {
    await page.waitForTimeout(ms);
    const now = await stands(page);
    check(Math.abs(now.out - BODY) < 1e-6, `${why}: pressing on led to ${JSON.stringify(now)}`);
  };
  const rests = (page) => until(page, 'the person does not come to rest', () => window.mv.player.body.velocity.length() === 0);

  // From 20 m away and as fast as anybody goes, which is 0.4 m a frame.
  await standBefore(page, 20, 2);
  await page.evaluate(watchWall);
  await page.keyboard.down('ShiftLeft');
  await page.keyboard.down('KeyW');
  const pressed = await stopped(page, 'This block is loading');
  check(Math.abs(pressed.x - 2) < 1e-6, `the wall moved the person aside: ${JSON.stringify(pressed)}`);
  await page.keyboard.up('ShiftLeft');
  await page.keyboard.down('KeyD');
  await until(page, 'the person does not slide along the wall', (x) => window.mv.world.rig.position.x - window.mv.blocks.list()[0].min.x > x, pressed.x + 2);
  await page.keyboard.up('KeyD');
  await holds(page, 300, 'the block was still loading');
  await entered(page, 'the wall did not open by itself');
  await page.keyboard.up('KeyW');
  const first = await page.evaluate(() => window.walked);
  check(first.early === 0, `the person was in the box in ${first.early} of ${first.frames} frames before its inside was ready`);

  // The program fails around them. They stay where they are, and walk out backwards.
  await rests(page);
  const before = await stands(page);
  getsReady(slow, 'never');
  await until(page, 'nothing says that the program failed', () => document.getElementById('notice').textContent === 'This block is closed: its program failed', null, WAIT_MS);
  const after = await stands(page);
  check(after.x === before.x && after.out === before.out && after.out < -BODY, `the person was moved from ${JSON.stringify(before)} to ${JSON.stringify(after)}`);
  await page.keyboard.down('KeyS');
  await until(page, 'the person cannot walk out of a block that failed', () => {
    const [block] = window.mv.blocks.list();
    return window.mv.world.rig.position.z > block.min.z + block.size.z + 3;
  });
  await page.keyboard.up('KeyS');
  check((await stands(page)).says === '', 'the page speaks of a wall that nobody is at');
  await page.keyboard.down('KeyW');
  await stopped(page, 'This block is closed: its program failed');
  await holds(page, 1000, 'the program had failed');
  getsReady(slow, 'at once');
  await entered(page, 'a program that works did not open the wall', WAIT_MS);
  await page.keyboard.up('KeyW');

  // Another version that works is served while they are inside: they are not moved, and are in again when it is ready.
  await rests(page);
  const inside = await stands(page);
  getsReady(slow, 'slowly');
  await until(page, 'nothing says that the new version is loading', () => document.getElementById('notice').textContent.startsWith('This block is loading'), null, WAIT_MS);
  await entered(page, 'whoever stood in the box is not in the new version', WAIT_MS);
  const still = await stands(page);
  check(still.x === inside.x && still.out === inside.out, `a new version moved the person from ${JSON.stringify(inside)} to ${JSON.stringify(still)}`);

  // One place, and somebody in it.
  const small = `${29 + 64 * 3},29`;
  startHostOf(node, door, small, 1);
  const at = `at=${29 + 64 * 3 + 4},${29 + 8 + 4}`;
  const ann = await openPage(browser, node, { query: at });
  await ann.page.waitForFunction(() => window.mv.interiors.list()[0]?.state === 'ready', null, { timeout: WAIT_MS });
  const bob = await openPage(browser, node, { query: at });
  await bob.page.evaluate(watchWall);
  await bob.page.waitForFunction(() => window.mv.blocks.list()[0]?.visit === 'full', null, { timeout: WAIT_MS });
  await bob.page.keyboard.down('KeyW');
  await stopped(bob.page, 'This block is full');
  await holds(bob.page, 1000, 'the block was full');
  await ann.page.close();
  await entered(bob.page, 'the place that was given up let nobody in', WAIT_MS);
  await bob.page.keyboard.up('KeyW');
  const second = await bob.page.evaluate(() => window.walked);
  check(second.early === 0, `bob was in the box in ${second.early} of ${second.frames} frames before its inside was ready`);

  // No inside, and nothing that runs an inside.
  const open = `${29 + 64 * 6},29`;
  startHostOf(node, 'sample', open);
  const cat = await openPage(browser, node, { query: `at=${29 + 64 * 6 + 3},${29 + 6 + 4}` });
  await outsideDrawn(cat.page);
  await cat.page.waitForFunction(() => window.mv.programs.list()[0]?.inside === false, null, { timeout: WAIT_MS });
  await walkIn(cat.page, 1);
  check((await stands(cat.page)).says === '', 'the page says something of a block without an inside');
  const dan = await openPage(browser, node, { query: `safemode&at=${29 + 4},${29 + 8 + 4}` });
  await standBefore(dan.page, 4);
  await walkIn(dan.page, 1);
  for (const one of [{ errors }, ann, bob, cat, dan]) check(one.errors.length === 0, `the page threw: ${one.errors.join('; ')}`);
  return `stopped at 21.6 m/s, slid, let in with the key down, and in the box in none of ${first.frames} and ${second.frames} frames before its inside was ready; said: ${[...new Set(first.says)].filter(Boolean).join(' | ')}; failed around the visitor and walked out of; a new version came up around them; full until a place was given up; open without an inside and with safemode`;
}

/** Nobody gets into a closed block, however fast they come at it. */
async function closed(browser, node) {
  const host = startHostOf(node, resolve(here, 'runtime/programs/door'));
  getsReady(host, 'never');
  const { page, errors } = await openPage(browser, node);
  if ((await page.evaluate(() => window.mv.world.backend)) !== 'webgpu') return 'not shown: without WebGPU no inside is drawn, and no wall stops anybody';
  const until = (what, is, arg) => page.waitForFunction(is, arg, { timeout: WAIT_MS }).catch(async () => {
    throw new Error(`${what}: the person is at ${JSON.stringify(await page.evaluate(() => [window.mv.world.rig.position.toArray(), window.mv.player.body.velocity.toArray(), window.mv.blocks.list(), window.mv.interiors.list(), window.mv.programs.closed(window.mv.blocks.list()[0])]))}`);
  });
  await standBefore(page, 6);
  await until('the program did not fail', () => /failed/.test(window.mv.programs.closed(window.mv.blocks.list()[0]) ?? ''));
  await page.evaluate(watchWall);
  /** Puts them so many metres from the middle of the block's floor, looking this way, and has the keys down for what `act` does. */
  const come = async (x, y, z, yaw, pitch, keys, act) => {
    await page.evaluate(([x, y, z, yaw, pitch]) => {
      const { blocks, player } = window.mv;
      const [{ min, size }] = blocks.list();
      player.body.reset(player.body.position.clone().set(min.x + size.x / 2 + x, y, min.z + size.z / 2 + z));
      player.face(yaw, pitch);
    }, [x, y, z, yaw, pitch]);
    for (const key of keys) await page.keyboard.down(key);
    await act();
    for (const key of keys) await page.keyboard.up(key);
  };
  const onRoof = () => until('they do not stop at the roof', () => window.mv.player.body.position.y === window.mv.blocks.list()[0].size.y);
  const flies = (on) => page.evaluate((on) => window.mv.player.body.toggleFlying(on), on);

  for (const [x, z, yaw] of [[0, 24, 0], [24, 0, Math.PI / 2], [0, -24, Math.PI], [-24, 0, -Math.PI / 2]]) {
    await come(x, 0, z, yaw, 0, ['ShiftLeft', 'KeyW'], async () => {
      await until('they do not get up to speed', () => window.mv.player.body.velocity.length() > 21);
      await until('the wall does not stop them', () => {
        const { blocks, player } = window.mv;
        const [{ min, size }] = blocks.list();
        const { x, z } = player.body.position;
        // The radius of a body (engine/player/PlayerBody.ts).
        return Math.abs(Math.max(min.x - x, x - min.x - size.x, min.z - z, z - min.z - size.z) - 0.3) < 1e-6;
      });
      await page.waitForTimeout(300);
    });
  }
  await flies(true);
  await come(0, 40, 0, 0, 0, ['ShiftLeft', 'KeyC'], async () => {
    await until('they do not get up to speed', () => window.mv.player.body.velocity.y < -21);
    await onRoof();
    await page.waitForTimeout(300);
  });
  check(await page.evaluate(() => window.mv.player.body.flying), 'the roof ended their flight');
  // Aslant and at the edge, where the roof and a wall meet.
  await come(0, 24, 24, 0, -Math.PI / 4, ['ShiftLeft', 'KeyW'], async () => {
    await until('they do not get up to speed', () => window.mv.player.body.velocity.length() > 21);
    await until('they do not get past the block', () => window.mv.world.rig.position.z < window.mv.blocks.list()[0].min.z - 3);
  });
  await flies(false);
  await come(0, 60, 0, 0, 0, [], async () => {
    await until('they do not fall', () => window.mv.player.body.velocity.y < -29);
    await onRoof();
    await until('they do not stand on the roof', () => window.mv.player.body.grounded);
  });
  await page.keyboard.press('Space', { delay: 50 });
  await until('they cannot jump on the roof', () => window.mv.player.body.position.y > window.mv.blocks.list()[0].size.y + 1);
  await until('they do not land on the roof again', () => window.mv.player.body.grounded);
  await onRoof();
  await page.keyboard.down('KeyW');
  await until('they cannot walk off the roof', () => window.mv.player.body.grounded && window.mv.player.body.position.y === 0);
  await page.keyboard.up('KeyW');
  const { frames, early } = await page.evaluate(() => window.walked);
  check(early === 0, `they were in the box in ${early} of ${frames} frames`);
  check(errors.length === 0, `the page threw: ${errors.join('; ')}`);
  return `stopped at each side at 21.6 m/s, on the roof flying at 21.6 m/s and falling at 30, jumped there and walked off; in the box in none of ${frames} frames`;
}

/** What `?at=` makes of the start: the place, as the chip at the top left says it too, and the way to look. */
async function start(browser, node) {
  const stands = ({ page }) => page.evaluate(() => {
    const { position, rotation } = window.mv.world.rig;
    return { at: position.toArray(), yaw: rotation.y, says: document.getElementById('coords').textContent };
  });
  const placed = await openPage(browser, node, { query: 'at=12,-30.5,90' });
  const there = await stands(placed);
  check(JSON.stringify(there) === JSON.stringify({ at: [12, 0, -30.5], yaw: Math.PI / 2, says: 'X 12.0 · Z -30.5' }), `the page started at ${JSON.stringify(there)}`);
  // A quarter turn to the left of -Z is -X.
  await placed.page.keyboard.down('KeyW');
  await placed.page.waitForFunction(() => window.mv.world.rig.position.x < 10, null, { timeout: 10_000 });
  await placed.page.keyboard.up('KeyW');
  const gone = await stands(placed);
  check(Math.abs(gone.at[2] + 30.5) < 1e-6, `walking ahead led to ${JSON.stringify(gone)}`);
  const beyond = await openPage(browser, node, { query: 'at=1e9,0,90' });
  const here = await stands(beyond);
  check(JSON.stringify(here) === JSON.stringify({ at: [0, 0, 0], yaw: 0, says: 'X 0.0 · Z 0.0' }), `a place out of reach started the page at ${JSON.stringify(here)}`);
  for (const { errors } of [placed, beyond]) check(errors.length === 0, `the page threw: ${errors.join('; ')}`);
  return `${there.says} looking along -X, and 0,0 for a place out of reach`;
}

/** Which nodes a page signs in to: those of world.json, unless its address names one. */
async function world(browser, node) {
  const [id, url] = [node.slice(0, 64), node.slice(65)];
  const up = { id, url };
  const down = { id: 'ef'.repeat(32), url: `ws://127.0.0.1:${await freePort()}` };
  const ready = async (how, given, options, expected) => {
    const { page, errors } = await openPage(browser, given, options);
    await page.waitForFunction((id) => window.mv.engine.network.nodes().some((node) => node.id === id && node.ready), id, { timeout: WAIT_MS })
      .catch(() => { throw new Error(`${how}: the page did not sign in`); });
    const listed = await page.evaluate(() => window.mv.engine.network.nodes().map((node) => node.id));
    check(JSON.stringify(listed) === JSON.stringify(expected), `${how}: the page goes by the nodes ${listed.join(', ')}`);
    check(errors.length === 0, `${how}: the page threw: ${errors.join('; ')}`);
  };
  await ready('one node in the file', undefined, { world: [up] }, [id]);
  await ready('two nodes in the file', undefined, { world: [down, up] }, [down.id, id]);
  await ready('a node in the address', node, { world: [down] }, [id]);
  return 'signed in to the one node of the file, to the one of two that is up, and to the one of the address';
}

const cases = { text, player, fly, arrivals, geometry, reload, cache, returns, stores, safemode, hideip, plate, hidden, steer, endings, through, others, unknown, capybaras, wall, closed, start, world };
const named = process.argv.slice(2);
for (const name of named) {
  if (!(name in cases)) {
    console.error(`no case is called ${name}; there are: ${Object.keys(cases).join(', ')}`);
    process.exit(1);
  }
}

const node = await startNode();
const web = await startWeb();
const webUrl = web.url;
const browser = await chromium.launch({ args: (process.env.CHROMIUM_ARGS ?? '').split(' ').filter(Boolean) });
let failed = false;
for (const [name, run] of Object.entries(cases)) {
  if (named.length > 0 && !named.includes(name)) continue;
  try {
    console.log(`ok    ${name}: ${await run(browser, node.address)}`);
  } catch (error) {
    failed = true;
    const host = hostEnded === undefined ? '' : ` (the host ended by itself: ${hostEnded})`;
    console.log(`FAIL  ${name}: ${error.message}${host}`);
  }
  // A page left open goes on drawing, and would slow the frames of the next case.
  for (const context of opened.splice(0)) await context.close();
  for (const end of started.splice(0)) end();
  hostEnded = undefined;
}
await browser.close();
await web.close();
node.child.kill();
process.exit(failed ? 1 : 0);
