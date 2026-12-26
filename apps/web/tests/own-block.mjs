// What a person has of their own from the page they walk around in: the place they pick for their block and the key its
// host acts for them with (packages/engine/systems/ClientPlacing.ts and ClientOwnBlock.ts), their avatar and its mount,
// with nothing called that a person could not press.
//
// It launches headless Chromium, a private node and a dev server of its own, each on a free port of 127.0.0.1.
//
// Cases:
//   avatar    A guest edits a private folder, wears the result and is seen by a second page at both levels of detail.
//   avatarBefore  A folder from before there was one for each thing is sorted, and its avatar and mount are there. What is
//             saved at the top after that is told of in the tablet.
//   avatarImport  A browser without live folders can import an avatar once.
//   avatarSteps   The tablet hands out five prompts, one after the other, with what the person said of themselves in the first. A
//             sculpted avatar that is saved in the folder shows up in the tablet, is worn, and is there again when the page is.
//   mount     The folder beside it has the files of a mount: each save is ridden at once and seen by a second page, a bad one is
//             explained in the folder and on the tablet, and the mount is there again when the page is.
//   mountImport   A browser without live folders can import the two files.
//   draw      Somebody opens the tablet's page, draws a box on the ground with the mouse, makes it higher with the
//             wheel and takes it with Enter. The tablet has it as the place of their block, also after a reload, and
//             nothing stands there: the page hosts no block.
//   touch     The same on a phone, with the buttons of the bar.
//   cancel    Escape and the button end it, and nothing is left in the scene nor of the keys.
//   online    From a place that was picked, the tablet gives a key file and a message for the agent. What the message says
//             has apps/host/bin/mv-host.mjs serve the starter there, as the same person, and the page says so. Somebody else
//             sees it there. From far away the page still knows where it was, and another key is for the same person.
//   saved     A browser that hosted blocks with an earlier page lists them. Each is downloaded whole, with what its program
//             kept, can be put online, and goes only when that is confirmed.
//   first     The same for a browser from before there was a list, which has one block under a key of its own.
//
// The browser asks nobody for a folder here: `showDirectoryPicker` gives a directory of the browser's own file system.
//
// Run from the repository root, after building the node and what the page runs as WebAssembly:
//
//   cargo build -p mv-node && scripts/build-wasm.sh
//   node apps/web/tests/own-block.mjs [case ...]
//
// MV_NODE, MV_WEB_URL, MV_SHOTS, NODE_PATH and CHROMIUM_ARGS are as in page.mjs. An inside needs WebGPU.
// Exits 0 if every case passes, 1 otherwise.

import { execFileSync, spawn } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { freePort } from '../../../packages/engine/tests/node.mjs';
import '../../../packages/engine/tests/resolve-ts.mjs';
import { plainFile } from '../../../packages/engine/tests/sculpts.mjs';
import { TREE, webUrl } from './web-url.mjs';

const { chromium } = createRequire(import.meta.url)('playwright');
const nodeBin = process.env.MV_NODE ?? resolve(process.env.CARGO_TARGET_DIR ?? join(TREE, 'target'), 'debug/mv-node');
const NODE_ID = 'cd'.repeat(32);
const WAIT_MS = 30_000;
const shots = process.env.MV_SHOTS;

const children = [];
process.on('exit', () => children.forEach((child) => child.kill()));
setTimeout(() => {
  console.error('The test took over ten minutes');
  process.exit(1);
}, 600_000).unref();

function check(condition, message) {
  if (!condition) throw new Error(message);
}

async function startNode() {
  const port = await freePort();
  const child = spawn(nodeBin, ['--bind', `127.0.0.1:${port}`, '--id', NODE_ID, '--stats', '0'], { stdio: ['ignore', 'pipe', 'inherit'] });
  children.push(child);
  await new Promise((done, failed) => {
    createInterface({ input: child.stdout }).on('line', (line) => line.includes('listening') && done());
    child.on('error', failed);
    child.on('exit', (code) => failed(new Error(`the node exited with ${code} before it listened`)));
  });
  return `${NODE_ID}@ws://127.0.0.1:${port}`;
}

/** The dev server MV_WEB_URL names, or one of its own that watches no files and has its own cache, as in page.mjs. */
async function startWeb() {
  if (process.env.MV_WEB_URL) return { url: await webUrl(), close: async () => {} };
  const { createServer: createVite } = await import('vite');
  const root = join(TREE, 'apps/web');
  const cacheDir = mkdtempSync(join(tmpdir(), 'mv-own-block-test-'));
  const vite = await createVite({
    root, configFile: join(root, 'vite.config.ts'), cacheDir, logLevel: 'error',
    plugins: [{
      name: 'mv-test-alone',
      configResolved(config) { config.server.watch = null; },
      // A local tool publishes the loopback ports that answer it.
      configureServer(server) {
        server.middlewares.use((request, _response, next) => (request.headers['user-agent'] === 'devhub' ? request.socket.destroy() : next()));
      },
    }],
    server: { port: await freePort(), strictPort: true },
  });
  await vite.listen();
  return { url: `http://127.0.0.1:${vite.config.server.port}/`, close: async () => {
    await vite.close();
    rmSync(cacheDir, { recursive: true, force: true });
  } };
}

/** The browser contexts the case that is running has opened, and what their pages threw. */
const contexts = [];
const errors = [];

/** A person with a browser of their own. */
async function person({ phone = false } = {}) {
  const context = await browser.newContext({
    viewport: phone ? { width: 390, height: 844 } : { width: 1280, height: 720 }, hasTouch: phone, isMobile: phone,
    reducedMotion: 'reduce', deviceScaleFactor: shots ? 2 : 1, permissions: ['clipboard-read', 'clipboard-write'],
  });
  contexts.push(context);
  // What stands for the folder the person picks: one of the browser's own, which a page may read without being asked.
  await context.addInitScript(() => {
    // A block's program runs in a frame that has no storage.
    if (window.top !== window) return;
    localStorage.setItem('lobby.tour', 'done');
    window.showDirectoryPicker = async () => (await navigator.storage.getDirectory()).getDirectoryHandle('garden', { create: true });
  });
  return context;
}

const ready = (page) => page.waitForFunction(() => window.mv && !document.body.classList.contains('loading') && mv.engine.network.nodes().some((node) => node.ready), null, { timeout: WAIT_MS });

async function open(context, at) {
  const page = await context.newPage();
  page.on('pageerror', (error) => errors.push(error.message));
  const url = new URL(web.url);
  for (const [name, value] of new URLSearchParams(process.env.MV_WEB_QUERY ?? '')) url.searchParams.set(name, value);
  url.searchParams.set('node', node);
  url.searchParams.set('at', at);
  await page.goto(url.href);
  await ready(page);
  return page;
}

async function shot(page, name) {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  // Once the outside of the block has faded in.
  await page.waitForTimeout(700);
  await page.screenshot({ path: join(shots, `${name}.png`) });
}

const until = (page, what, test, argument, ms = WAIT_MS) => page.waitForFunction(test, argument, { timeout: ms }).catch(async () => {
  const how = await page.evaluate(() => JSON.stringify({ own: mv.engine.ownBlock.status(), placing: mv.engine.placing.status(), interiors: mv.interiors.list(), panel: document.getElementById('hud').textContent })).catch(String);
  throw new Error(`${what}: not within ${ms / 1000} s: ${how}`);
});

const status = (page) => page.evaluate(() => mv.engine.ownBlock.status());
const placed = async (page) => {
  await until(page, 'the place is picked', () => mv.engine.ownBlock.status().state === 'picked');
  return (await status(page)).box;
};
/**
 * Somebody sees a block, comes to its door and is let into it: its inside is ready. `box` says which block it has
 * to be. They stand still one metre in front of its wall at the highest z, where its inside is got ready
 * (packages/engine/extras/block/Doorstep.ts).
 */
async function seen(page, box) {
  const listed = (box) => [...mv.entities.blocks.values()].some(({ min, size }) => String([min.x, min.z, size.x, size.z, size.y]) === String(box));
  await until(page, `a block at ${box} is seen`, listed, box);
  await page.evaluate((box) => {
    const { min, size } = [...mv.entities.blocks.values()].find(({ min, size }) => String([min.x, min.z, size.x, size.z, size.y]) === String(box));
    mv.player.body.reset(mv.player.body.position.clone().set(min.x + size.x / 2, 0, min.z + size.z + 1));
  }, box);
  await until(page, `a block at ${box} is seen and its inside ready`, (box) => {
    const block = [...mv.entities.blocks.values()].find(({ min, size }) => String([min.x, min.z, size.x, size.z, size.y]) === String(box));
    return block && mv.outsides.list().some(({ host }) => host === block.host) && mv.interiors.list().some(({ host, state }) => host === block.host && ['ready', 'entered'].includes(state));
  }, box);
}

async function panel(page) {
  // Whoever has their mouse in the world has no pointer to press a button with.
  const [there, locked] = await page.evaluate(() => [document.getElementById('holder').open, document.pointerLockElement !== null]);
  if (!there) await (locked ? page.keyboard.press('Tab') : page.click('#tablet'));
  if (await page.isVisible('#home')) await page.click('#home');
  await page.click('nav [aria-controls=own]');
}

const face = (page, yaw, pitch) => page.evaluate(([yaw, pitch]) => mv.player.face(yaw, pitch), [yaw, pitch]);

/** Draws a box with the mouse, as somebody does who holds it and turns their look. */
async function drawn(page, from, to) {
  await panel(page);
  await page.click('#own-place');
  await until(page, 'the page has the mouse', () => document.pointerLockElement !== null && mv.engine.placing.active);
  await face(page, ...from);
  await page.waitForTimeout(700);
  await page.mouse.down();
  await page.waitForTimeout(50);
  await face(page, ...to);
  await page.waitForTimeout(400);
}

async function draw() {
  const ann = await open(await person(), '32,58');
  await drawn(ann, [0.3, -0.55], [-0.35, -0.25]);
  check((await ann.evaluate(() => mv.engine.placing.status().phase)) === 'draw', 'the box is not being drawn while the mouse is held');
  await shot(ann, 'drawing');
  await ann.mouse.up();
  await ann.waitForTimeout(100);
  const before = await ann.evaluate(() => mv.engine.placing.status());
  check(before.phase === 'stands', `the box does not stand once the mouse is let go: ${before.phase}`);
  // The look goes on, and the box stays.
  await face(ann, 1.2, -0.1);
  await ann.waitForTimeout(100);
  check(String((await ann.evaluate(() => mv.engine.placing.status())).size) === String(before.size), 'the box that stands follows the look');
  await face(ann, 0, -0.3);
  await ann.waitForTimeout(600);
  const distance = () => ann.evaluate(() => mv.world.view.position.distanceTo(mv.world.rig.position));
  const zoomed = await distance();
  for (let turn = 0; turn < 3; turn++) await ann.mouse.wheel(0, -100);
  await ann.waitForTimeout(200);
  const higher = await ann.evaluate(() => mv.engine.placing.status());
  check(higher.size[2] > before.size[2], `the wheel did not make it higher: ${before.size} and ${higher.size}`);
  check(Math.abs((await distance()) - zoomed) < 0.1, `the wheel moved the camera as well, from ${zoomed} m to ${await distance()} m`);
  await shot(ann, 'stands');
  await ann.keyboard.press('Enter');
  const box = await placed(ann);
  check(String([box[2], box[3], box[4]]) === String(higher.size), `it was drawn as ${higher.size} and is kept as ${box}`);
  check(box[2] >= 8 && box[3] >= 8, `what was drawn came out small: ${box}`);
  check((await status(ann)).side === '+z', `they stood before the side ${(await status(ann)).side}`);
  await panel(ann);
  await shot(ann, 'picked');
  const said = () => ann.evaluate(() => ['own-state', 'own-note', 'own-place', 'own-online'].map((id) => document.getElementById(id).textContent).join(' | '));
  const told = await said();
  check(/^Not online yet \| X .*Nothing stands there until your host runs.* \| Pick another place \| Get the key and the message$/.test(told), `the tablet says ${told}`);
  await ann.reload();
  await ready(ann);
  await placed(ann);
  check(String((await status(ann)).box) === String(box), 'the place is another after a reload');
  await ann.waitForTimeout(3000);
  check(await ann.evaluate(() => mv.entities.blocks.size) === 0, 'a block stands, though no host runs');
  return `drawn and kept as ${box.slice(2).join(' x ')} m at ${box.slice(0, 2)}`;
}

async function touch() {
  const ann = await open(await person({ phone: true }), '32,58');
  await panel(ann);
  await shot(ann, 'phone-tablet');
  await ann.tap('#own-place');
  await until(ann, 'the bar is there', () => !document.getElementById('placing').hidden);
  await face(ann, 0.3, -0.55);
  await ann.waitForTimeout(700);
  await ann.tap('#placing-draw');
  await face(ann, -0.35, -0.25);
  await ann.waitForTimeout(400);
  await shot(ann, 'phone-drawing');
  check(await ann.locator('#placing-take').isDisabled(), 'a box that is being drawn can be taken');
  await ann.tap('#placing-draw');
  await ann.tap('#placing-higher');
  const { size } = await ann.evaluate(() => mv.engine.placing.status());
  await ann.tap('#placing-take');
  const box = await placed(ann);
  check(String([box[2], box[3], box[4]]) === String(size), `it was drawn as ${size} and is kept as ${box}`);
  await panel(ann);
  await shot(ann, 'phone-picked');
  return `${size.join(' x ')} m`;
}

async function cancel() {
  const ann = await open(await person(), '32,58');
  const left = () => ann.evaluate(() => ({ active: mv.engine.placing.active, ghosts: mv.stage.scene.children.filter(({ name }) => name === 'placing').length, bar: !document.getElementById('placing').hidden, own: mv.engine.ownBlock.status().state }));
  const none = JSON.stringify({ active: false, ghosts: 0, bar: false, own: 'none' });
  await panel(ann);
  await ann.click('#own-place');
  check((await left()).active, 'placing did not begin');
  // A browser under test is sent its keys past the part that ends the lock.
  await ann.evaluate(() => document.exitPointerLock());
  await ann.waitForTimeout(400);
  check(JSON.stringify(await left()) === none, `Escape left ${JSON.stringify(await left())}`);
  await panel(ann);
  await ann.click('#own-place');
  await ann.waitForTimeout(100);
  // A press without a drawing leaves the box that followed the look, and the mouse can then be had for the buttons.
  await ann.evaluate(() => mv.player.face(0, -0.4));
  await ann.waitForTimeout(100);
  await ann.evaluate(() => { mv.engine.placing.press(); mv.engine.placing.press(); });
  check(String((await ann.evaluate(() => mv.engine.placing.status().size)).slice(0, 2)) === '12,12', 'a press without a drawing made another box');
  await ann.evaluate(() => document.exitPointerLock());
  await ann.waitForTimeout(400);
  check((await left()).active, 'the Escape that gives the mouse back ended a box that stood');
  await ann.click('#placing-cancel');
  check(JSON.stringify(await left()) === none, `the button left ${JSON.stringify(await left())}`);
  await ann.keyboard.down('w');
  await until(ann, 'the keys are the person\'s again', () => mv.player.body.position.z < 57);
  await ann.keyboard.up('w');
}

/** The files of the folder that `page` has open, each by its path in there. */
const garden = (page) => ({
  read: (path) => page.evaluate(async (path) => {
    let folder = await (await navigator.storage.getDirectory()).getDirectoryHandle('garden');
    const parts = path.split('/');
    for (const part of parts.slice(0, -1)) folder = await folder.getDirectoryHandle(part);
    return (await (await folder.getFileHandle(parts.at(-1))).getFile()).text();
  }, path),
  /** `text`, or the bytes in it if it is base64. */
  edit: (path, text, coded = false) => page.evaluate(async ({ path, text, coded }) => {
    let folder = await (await navigator.storage.getDirectory()).getDirectoryHandle('garden', { create: true });
    const parts = path.split('/');
    for (const part of parts.slice(0, -1)) folder = await folder.getDirectoryHandle(part);
    const out = await (await folder.getFileHandle(parts.at(-1), { create: true })).createWritable();
    await out.write(coded ? Uint8Array.from(atob(text), (letter) => letter.charCodeAt(0)) : text);
    await out.close();
  }, { path, text, coded }),
});

async function avatarBefore() {
  const ann = await open(await person(), '32,43'), { read, edit } = garden(ann), gone = (path) => read(path).then(() => false, () => true);
  const drawing = JSON.stringify([['head', '#ff9922', 'gem', 0, 100, 0, 250, 250, 250]]);
  for (const [path, text] of Object.entries({
    'avatar.json': drawing, 'avatar-status.txt': 'OK', 'AGENTS.md': '# Make a Lobby avatar\n', 'MOUNT.md': '# Make a Lobby mount\n\nMy own notes.', 'sculpt.mjs': '// whose?',
    'mount.json': JSON.stringify(BOARD), 'ride.js': HOVER,
  })) await edit(path, text);
  await ann.click('#tablet');
  await ann.click('#avatar-tab');
  await ann.click('#avatar-folder');
  await until(ann, 'the folder is open', () => document.querySelector('#avatar-said').textContent.includes('ready'));
  await until(ann, 'the avatar and the mount are found', () => mv.engine.avatars.draft?.triangles === 8 && mv.engine.mounts.kind === 'own' && mv.engine.mounts.design.triangles === 28);
  check(await read('avatar/avatar.json') === drawing && await read('mount/ride.js') === HOVER && await read('sculpt.mjs') === '// whose?', 'a file was changed');
  for (const path of ['avatar.json', 'mount.json', 'ride.js', 'MOUNT.md']) check(await gone(path), `${path} is still at the top`);
  check((await read('AGENTS.md')).includes('(mount/AGENTS.md)'), 'the old guide is still at the top');
  check((await read('MOUNT.before.md')).includes('My own notes.') && !(await gone('AGENTS.before.md')), 'what was written into the old guides is lost');
  await shot(ann, 'avatar-before');
  // An agent that goes on as the old guide said saves at the top, and the tablet tells of it for as long as it lies there.
  check(await ann.isHidden('#avatar-error'), 'something is wrong before anything is');
  await edit('avatar.sculpt', 'by an agent of before');
  await until(ann, 'the tablet tells of the file at the top', () => /avatar\.sculpt at the top of .*garden\/avatar/.test(document.querySelector('#avatar-error').textContent));
  check(await ann.isVisible('#avatar-wear') && await ann.evaluate(() => mv.engine.avatars.draft.triangles === 8), 'it takes the avatar that is there away');
  await ann.evaluate(() => document.querySelector('#avatar-error').scrollIntoView({ block: 'center' }));
  await shot(ann, 'avatar-misplaced');
  await ann.evaluate(async () => (await (await navigator.storage.getDirectory()).getDirectoryHandle('garden')).removeEntry('avatar.sculpt'));
  await until(ann, 'the tablet is content again', () => document.querySelector('#avatar-error').hidden);
  // Somebody who then chooses one of the folders in it is told.
  await ann.evaluate(() => { const top = window.showDirectoryPicker; window.showDirectoryPicker = async () => (await top()).getDirectoryHandle('avatar'); });
  await ann.click('#avatar-folder');
  await until(ann, 'the tablet says which to choose', () => document.querySelector('#avatar-said').textContent.includes('is in'));
  check(await ann.evaluate(() => mv.engine.userFolder.folder === 'garden'), 'the folder that was open is not any more');
}

async function avatarImport() {
  const context = await person({ phone: true });
  await context.addInitScript(() => { delete window.showDirectoryPicker; });
  const page = await open(context, '32,43');
  await page.click('#tablet');
  await page.click('#avatar-tab');
  check(await page.textContent('#avatar-folder') === 'Import avatar.sculpt', 'no one-time import option');
  await page.click('#avatar-quick');
  const guide = await page.inputValue('#avatar-message');
  check(guide.includes('triangle') && guide.includes('rightHand') && guide.includes('32 KiB') && !guide.includes('build.mjs') && !guide.includes('avatar-status.txt'), 'missing stand-alone prompt');
  const file = json => page.setInputFiles('#avatar-file', {
    name: 'avatar.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(json)),
  });
  await file([['head', '#ff9922', 'gem', 0, 100, 0, 250, 250, 250]]);
  await page.click('#avatar-wear');
  await until(page, 'one-time import worn', () => mv.player.avatar?.design?.triangles === 8);
  await file([['head', '#ff9922', 'invalid']]);
  await until(page, 'bad import explained', () => document.querySelector('#avatar-said').textContent.includes('shape'));
  check(await page.evaluate(() => mv.player.avatar?.design?.triangles === 8), 'bad import replaced worn avatar');
  await shot(page, 'avatar-import');
}

async function avatarSteps() {
  const ann = await open(await person(), '32,43'), who = 'A heron in a rain coat, with wellingtons', steps = [];
  await ann.click('#tablet');
  await ann.click('#avatar-tab');
  await ann.click('#avatar-folder');
  await until(ann, 'the folder is open', () => document.querySelector('#avatar-said').textContent.includes('ready'));
  await ann.click('#avatar-who');
  await ann.keyboard.type(who);
  await shot(ann, 'avatar-steps');
  for (let i = 0; i < 5; i += 1) {
    if (i) await ann.click('#avatar-next');
    await ann.click('#avatar-copy');
    await until(ann, 'the prompt was copied', () => document.querySelector('#avatar-said').textContent.includes('copied'));
    steps.push(await ann.evaluate(() => navigator.clipboard.readText()));
  }
  check(steps.every((text, i) => text.includes(`This is step ${i + 1}`) && text.includes('"garden"') && text.includes('tools/avatar/avatar.mjs')), 'a prompt lacks what every one of them says');
  check(steps[0].includes(who) && steps.slice(1).every((text) => !text.includes(who)), 'who they are is not in the first prompt alone');
  check(await ann.isHidden('#avatar-next'), 'there is a step after the last');
  await ann.click('#avatar-fix');
  check((await ann.evaluate(() => navigator.clipboard.readText())).includes('…'), 'no gap for what is wrong');

  const file = process.env.MV_SCULPT ? readFileSync(process.env.MV_SCULPT) : Buffer.from(await plainFile());
  await garden(ann).edit('avatar/avatar.sculpt', file.toString('base64'), true);
  await until(ann, 'the sculpted one is in the preview', () => mv.engine.avatars.draft?.sculpt && document.querySelector('#avatar-preview.sculpted canvas'));
  check((await ann.textContent('#avatar-state')).includes('sculpted'), 'the tablet does not say what it is');
  await ann.evaluate(() => document.querySelector('#avatar-preview').scrollIntoView());
  await shot(ann, 'avatar-sculpted');
  await ann.click('#avatar-wear');
  await until(ann, 'it is worn', () => !!mv.player.avatar?.design?.sculpt);
  await ann.reload();
  await ready(ann);
  await until(ann, 'it is worn again', () => !!mv.player.avatar?.design?.sculpt);
  await ann.click('#tablet');
  await ann.click('#avatar-tab');
  check(await ann.inputValue('#avatar-who') === who && (await ann.textContent('#avatar-step')) === 'Let it move', 'how far they are is not kept');
}

const BOARD = { parts: [['body', '#33ddaa', 'hull', 0, 500, -900, 100, 100, 0, 500, 900, 900, 200]], rider: { seat: [0, 700, 0] } };
/** One that is told as a recipe, which others ask for. */
const PAINTED = {
  parts: [{ name: 'hull', color: '#33ddaa', loft: [[0, 500, -900, 100, 100], [0, 500, 0, 500, 260], [0, 500, 900, 300, 200]] }, { name: 'fin', color: '#223344', plate: [[500, 550], [900, 550], [950, 900], [800, 900]], between: [-20, 20], bevel: 5 }],
  paint: [{ on: 'hull', line: [[-800, 520], [800, 540]], width: 40, color: '#ffffff', smooth: true }, { on: 'fin', text: ['7', 860, 600, 150], color: '#ff8800', finish: 'glow' }, { on: 'hull', from: 'top', ribs: [60, 20, 90], raise: -5 }],
  rider: { seat: [0, 700, 0] },
};
const HOVER = 'function ride(me, keys, dt) { me.fly = true; me.velocity.y = damp(me.velocity.y, 3 - me.position.y, 4, dt); }';

async function mount() {
  const ann = await open(await person(), '32,43');
  const bob = await open(await person(), '32,48');
  await ann.click('#tablet');
  await ann.click('#avatar-tab');
  check(await ann.locator('#mount-preview canvas').count() === 0, 'the mount is drawn before anybody looks at it');
  await ann.click('.pages [aria-controls=mount]');
  await until(ann, 'there is a picture of the mount', () => document.querySelectorAll('#mount-preview canvas').length === 1);
  check(await ann.isHidden('#mount-kinds button:nth-child(3)'), 'a mount of their own is offered before there is one');
  check(await ann.getAttribute('#mount-kinds button:nth-child(1)', 'aria-pressed') === 'true' && await ann.isVisible('#mount-kinds button:nth-child(2)'), 'the aircraft is not what they have, or the motorbike not offered');
  await ann.click('#mount-folder');
  await until(ann, 'the prompt was copied', () => document.querySelector('#mount-said').textContent.includes('copied'));
  const prompt = await ann.evaluate(() => navigator.clipboard.readText());
  check(['"garden"', 'AGENTS.md', 'folder "mount"', 'five stages', 'look.mjs', 'mount-status.txt', 'me.velocity'].every((word) => prompt.includes(word)), 'missing prompt');
  const { edit } = garden(ann), read = (path) => garden(ann).read(path).catch(() => '');
  /** What the folder says of the files, once that has these words in it. */
  const told = async (...words) => {
    let text = '';
    for (let tries = 0; tries < 60; tries += 1) {
      text = await read('mount/mount-status.txt');
      if (words.every((word) => text.includes(word))) return text;
      await ann.waitForTimeout(250);
    }
    throw new Error(`the folder does not say ${words.join(' and ')}: ${text}`);
  };
  for (let tries = 0; tries < 40 && !(await read('mount/ride.js')); tries += 1) await ann.waitForTimeout(250);
  check((await read('avatar/avatar.json')).includes('parts') && (await read('mount/mount.json')).includes('rotor') && (await read('mount/ride.js')).includes('function ride') && (await read('mount/AGENTS.md')).includes('mount-status.txt'), 'the folder lacks a file');
  await ann.waitForTimeout(1500);
  check(await ann.evaluate(() => mv.engine.mounts.kind === 'aircraft' && !mv.engine.mounts.own), 'opening a folder changed what they ride');

  await edit('mount/mount.json', JSON.stringify(BOARD));
  await edit('mount/ride.js', HOVER);
  await until(ann, 'the save is what they ride', () => mv.engine.mounts.kind === 'own' && mv.engine.mounts.design.triangles < 100 && mv.engine.mounts.ready);
  await told('OK', ' 28 /', 'ride.js: runs');
  for (const view of ['front', 'side', 'back']) check((await read(`mount/mount-${view}.png`)).includes('PNG'), `no picture of the ${view}`);
  check(await ann.getAttribute('#mount-kinds button:nth-child(3)', 'aria-pressed') === 'true', 'the tablet does not say that it is theirs');
  await shot(ann, 'mount');
  await ann.click('#close');
  await ann.keyboard.press('f');
  await until(ann, 'they hover', () => mv.player.body.position.y > 2);
  await until(bob, 'somebody else sees it', () => [...mv.entities.people.values()].some(({ avatar }) => avatar?.mount && avatar.mount.design.triangles < 100));

  // One that is painted, by each page for itself.
  await edit('mount/mount.json', JSON.stringify(PAINTED));
  await told('OK', '/ 4096 packed bytes');
  await until(bob, 'somebody else has it painted', () => [...mv.entities.people.values()].some(({ avatar }) => avatar?.mount?.design.model?.painted));
  check(await ann.evaluate(() => mv.engine.mounts.design.model.painted), 'their own is not painted');
  await shot(ann, 'mount-painted');
  await edit('mount/mount.json', JSON.stringify(BOARD));

  // A change while they are on it, a ride that throws, a look that is no good, and the repair of both.
  await edit('mount/ride.js', HOVER.replace('3 - me', '6 - me'));
  await until(ann, 'the new ride goes on', () => mv.player.body.position.y > 5);
  await edit('mount/ride.js', 'function ride(me) {\n  me.nothing.there = 1;\n}');
  await told('REJECTED', 'ride.js: TypeError', 'line 2');
  await until(ann, 'they are off it', () => !mv.engine.mounts.riding);
  await edit('mount/mount.json', '{"parts":[["body","#33ddaa","wing"]]}');
  await told('REJECTED', 'mount.json: Part 1: choose a shape');
  await ann.click('#tablet');
  await ann.click('#avatar-tab');
  await ann.click('.pages [aria-controls=mount]');
  await until(ann, 'the tablet says why', () => /mount\.json: Part 1/.test(document.querySelector('#mount-error').textContent));
  check(await ann.evaluate(() => mv.engine.mounts.design.triangles < 100), 'the last good look is gone');
  await edit('mount/mount.json', JSON.stringify({ ...BOARD, parts: [['body', '#ff5511', 'box', 0, 500, 0, 800, 200, 1200]] }));
  await edit('mount/ride.js', HOVER);
  await told('OK', ' 12 /', 'ride.js: runs');
  check(await ann.isHidden('#mount-error'), 'the error stays');
  check((await read('avatar/avatar-status.txt')).startsWith('OK'), 'the avatar in the folder is no longer looked at');

  // Everybody's is there too, and theirs is kept without the folder.
  await ann.click('#mount-kinds button:nth-child(2)');
  check(await ann.evaluate(() => mv.engine.mounts.kind === 'motorbike'), 'the motorbike is not chosen');
  await ann.click('#mount-kinds button:nth-child(3)');
  await ann.reload();
  await ready(ann);
  check(await ann.evaluate(() => mv.engine.mounts.kind === 'own' && mv.engine.mounts.design.triangles === 12), 'their mount is not kept');
}

async function mountImport() {
  const context = await person({ phone: true });
  await context.addInitScript(() => { delete window.showDirectoryPicker; });
  const page = await open(context, '32,43');
  await page.click('#tablet');
  await page.click('#avatar-tab');
  await page.click('.pages [aria-controls=mount]');
  check(await page.textContent('#mount-folder') === 'Import files', 'no import option');
  await page.click('#mount-copy');
  await until(page, 'the prompt was copied', () => document.querySelector('#mount-said').textContent.includes('opied') || !document.querySelector('#mount-message').hidden);
  const prompt = await page.inputValue('#mount-message');
  check(['to import', 'five stages', 'look.mjs', 'me.velocity'].every((word) => prompt.includes(word)) && !prompt.includes('mount-status.txt'), 'the prompt for files to import is another');
  const file = (name, text) => ({ name, mimeType: 'text/plain', buffer: Buffer.from(text) });
  await page.setInputFiles('#mount-file', [file('mount.json', JSON.stringify(BOARD)), file('ride.js', HOVER)]);
  await until(page, 'the import is what they ride', () => mv.engine.mounts.kind === 'own' && mv.engine.mounts.design.triangles < 100 && mv.engine.mounts.ready);
  await page.setInputFiles('#mount-file', [file('mount.json', '{}')]);
  await until(page, 'a bad import is explained', () => /parts/.test(document.querySelector('#mount-said').textContent));
  check(await page.evaluate(() => mv.engine.mounts.design.triangles < 100 && !mv.engine.mounts.lookError), 'a bad import changed the mount');
  await shot(page, 'mount-import');
}

async function avatar() {
  const ann = await open(await person(), '32,43');
  const bob = await open(await person(), '32,46');
  await face(ann, Math.PI, 0);
  await face(bob, 0, -0.2);
  await ann.click('#tablet');
  await ann.click('#avatar-tab');
  await ann.click('#avatar-folder');
  await until(ann, 'the folder is open', () => document.querySelector('#avatar-said').textContent.includes('ready'));
  await ann.click('#avatar-quick');
  await until(ann, 'the prompt was copied', () => document.querySelector('#avatar-said').textContent.includes('copied'));
  const prompt = await ann.evaluate(() => navigator.clipboard.readText());
  check(prompt.includes('"garden"') && prompt.includes('avatar.json') && prompt.includes('AGENTS.md') && prompt.includes('legless') && prompt.includes('quadruped'), 'missing prompt');
  await ann.click('#avatar-turn');
  const { read } = garden(ann), edit = (text, path = 'avatar/avatar.json') => garden(ann).edit(path, text);
  const starter = await read('avatar/avatar.json');
  const guide = await read('avatar/AGENTS.md');
  const root = await read('AGENTS.md');
  check(['avatar', 'mount', 'emotes', 'apartment'].every((part) => root.includes(`(${part}/AGENTS.md)`)) && (await read('CLAUDE.md')).includes('@AGENTS.md'), 'the guide at the top does not lead to the folders');
  check((await read('avatar/CLAUDE.md')).includes('@AGENTS.md') && guide.includes('5000 triangles') && guide.includes('tools/avatar/avatar.mjs') && guide.includes('oval') && guide.includes('cross-sections'), 'missing modeling guide');
  check(prompt.includes('node build.mjs --write') && (await read('avatar/build.mjs')).includes('function loft('), 'missing builder');
  await edit('// player edits', 'avatar/build.mjs');
  await edit('# player instructions', 'avatar/AGENTS.md');
  await ann.click('#avatar-folder');
  await until(ann, 'the reopened folder is ready', () => document.querySelector('#avatar-said').textContent.includes('ready'));
  check((await read('avatar/build.mjs')) === '// player edits' && (await read('avatar/AGENTS.md')) === '# player instructions' &&
    (await read('avatar/avatar.json')) === starter, 'reopening replaced avatar files');
  for (const angle of ['front', 'side', 'back']) check((await read('avatar/preview-' + angle + '.png')).includes('PNG'), 'missing preview');
  check((await read('avatar/avatar-status.txt')).startsWith('OK'), 'missing status');
  await ann.click('#avatar-turn');
  await ann.click('#avatar-turn');
  await ann.click('#avatar-turn');
  await shot(ann, 'menu');
  await until(bob, 'guest has a ghost before Wear', () => [...mv.entities.people.values()].some(p => p.avatar.ghost));
  await ann.click('#avatar-wear');
  await until(bob, 'guest sees the new body', () => [...mv.entities.people.values()].some(p => p.avatar.design && !p.avatar.sprite));
  await bob.keyboard.press('v');
  // The open tablet keeps the wearer live from any distance, so that alone does not say that the key was taken. Two
  // presses in one frame are one, and the camera would stay near.
  await until(bob, 'nearby wearer uses a live rig', () => mv.player.distance < 1 &&
    [...mv.entities.people.values()].some(p => p.avatar.design && p.avatar.rigged));
  await shot(bob, 'near');
  await bob.keyboard.press('v');
  // The tablet tracks a wrist, keeping the wearer live until it is put away.
  await ann.click('#close');
  await until(bob, 'the same mesh joins the baked crowd', () => [...mv.entities.people.values()].some(p => p.avatar.baked && !p.avatar.rigged) &&
    mv.engine.stage.scene.getObjectByName('avatar bodies')?.geometry.instanceCount === 1);
  await shot(bob, 'baked');
  await ann.click('#tablet');
  await ann.click('#avatar-tab');
  const original = await bob.evaluate(() => [...mv.entities.people.values()][0].avatar.design.code);
  await ann.evaluate(() => mv.account.createWithKey('Ann'));
  await until(bob, 'the signed name and avatar together', code => [...mv.entities.people].some(([id, p]) =>
    mv.account.known(id)?.name === 'Ann' && p.avatar.design?.code === code), original);
  const full = [
    ['head', '#16b6a6', 'oval', 0, 100, 0, 320, 360, 300, 32, 16],
    ['chest', '#20516a', 'oval', 0, 0, 0, 410, 530, 260, 32, 16],
    ['hips', '#20516a', 'oval', 0, 40, 0, 360, 330, 230, 32, 16],
    ['leftHand', '#16b6a6', 'oval', 0, 0, 0, 125, 125, 125, 32, 16],
    ['rightHand', '#16b6a6', 'oval', 0, 0, 0, 125, 125, 125, 32, 16],
    ['head', '#28243c', 'oval', 0, 105, -135, 220, 80, 70, 10, 11],
  ];
  await edit(JSON.stringify([...full, ['head', '#ffffff', 'triangle', 0, 0, 0, 10, 0, 0, 0, 10, 0]]));
  await until(ann, 'bad edit is private', () => mv.engine.avatars.error.includes('5001') && document.querySelector('#avatar-wear').hidden);
  check(await bob.evaluate(code => [...mv.entities.people.values()][0].avatar.design.code === code, original), 'a bad edit replaced the skin');
  // A file handle read while the browser replaces the old report can go stale.
  for (let tries = 0; tries < 60; tries++) {
    if ((await read('avatar/avatar-status.txt').catch(() => '')).includes('5001')) break;
    await ann.waitForTimeout(250);
  }
  check((await read('avatar/avatar-status.txt')).includes('5001'), 'the agent did not get the triangle error');
  await edit(JSON.stringify(full));
  await until(ann, 'the page takes a repair', () => !document.querySelector('#avatar-wear').hidden &&
    document.querySelector('#avatar-state').textContent.includes('5000 / 5000'));
  await ann.click('#avatar-wear');
  await until(bob, 'full avatar received on a live rig', () => [...mv.entities.people.values()].some(p =>
    p.avatar.rigged && p.avatar.design?.triangles === 5000 && p.avatar.design.bytes === 79));
  await ann.click('#close');
  await until(bob, 'the full mesh joins the baked crowd', () =>
    mv.engine.stage.scene.getObjectByName('avatar bodies')?.geometry.drawRange.count === 15000);
  await bob.evaluate(() => mv.world.rig.position.set(32, 0, 69));
  await face(bob, 0, 0);
  await until(bob, 'full avatar becomes a sprite', () => mv.engine.stage.scene.getObjectByName('avatar sprites')?.count === 1);
  await bob.evaluate(() => mv.world.rig.position.set(32, 0, 46));
  await ann.click('#tablet');
  await ann.click('#avatar-tab');
  await until(bob, 'the full rig returns', () => [...mv.entities.people.values()].some(p =>
    p.avatar.rigged && p.avatar.design?.triangles === 5000));
  for (const body of ['quadruped', 'humanoid']) {
    const look = body === 'humanoid' ? { legs: 'none', cut: 'long' } : undefined;
    const parts = look ? [] : [['head', '#009999', 'box', 0, 100, 0, 400, 340, 330],
      ['leftHand', '#ff5511', 'gem', 0, 0, 0, 160, 150, 160]];
    await edit(JSON.stringify({ body, scale: [110, 90, 100], look, parts }));
    await until(ann, 'new body preview', name => mv.engine.avatars.draft?.body === name, body);
    await ann.click('#avatar-wear');
    await until(bob, 'remote body with scaled rig', name => [...mv.entities.people.values()].some(({ avatar }) =>
      avatar.design?.body === name && avatar.design.legless === (name === 'humanoid') &&
      avatar.design.scale.x === 1.1 && avatar.rigged), body);
  }
  await bob.evaluate(() => mv.world.rig.position.set(32, 0, 69));
  await face(bob, 0, 0);
  await until(bob, 'far avatar is a sprite', () => [...mv.entities.people.values()].some(p => p.avatar.sprite) &&
    mv.engine.stage.scene.getObjectByName('avatar sprites')?.count === 1);
  await shot(bob, 'sprite');
  await bob.evaluate(() => mv.world.rig.position.set(32, 0, 46));
  await until(bob, 'near body returns', () => [...mv.entities.people.values()].some(p => p.avatar.design && !p.avatar.sprite));
  await ann.reload();
  await ready(ann);
  await until(ann, 'wear survives reload', () => mv.player.avatar?.design?.legless);
  await ann.click('#tablet');
  await ann.click('#avatar-tab');
  await until(bob, 'the returning player is wearing the avatar', () => [...mv.entities.people].some(([id, p]) =>
    mv.account.known(id)?.name === 'Ann' && p.avatar.design));
  await ann.click('#avatar-reset');
  await until(bob, 'reset restores the ghost without losing the name', () => [...mv.entities.people].some(([id, p]) =>
    mv.account.known(id)?.name === 'Ann' && p.avatar.ghost));
}

/** Presses `button` and gives the text of the file the browser is handed, and what the agent is told. */
async function handed(page, button) {
  const [download] = await Promise.all([page.waitForEvent('download'), button.click()]);
  check(download.suggestedFilename() === 'lobby-host.key', `the key file is called ${download.suggestedFilename()}`);
  await until(page, 'the message was copied', () => document.getElementById('own-said').textContent.includes('is copied'));
  const message = await page.locator('#own-message').inputValue();
  check(message === await page.evaluate(() => navigator.clipboard.readText()), 'what the agent is told was not copied');
  const key = readFileSync(await download.path(), 'utf8');
  check(!/^root /m.test(key) && /^device [0-9a-f]{64}$/m.test(key) && /^certificate [A-Za-z0-9+/=]+$/m.test(key), 'the key file holds a root seed, or is not one');
  return { key, message };
}

async function online() {
  const ann = await open(await person(), '32,43');
  const bob = await open(await person(), '34,44');
  await ann.evaluate(() => mv.engine.ownBlock.place([26, 26, 12, 14, 6], '-x'));
  const box = await placed(ann);
  await panel(ann);
  const { key, message } = await handed(ann, ann.locator('#own-online'));
  await shot(ann, 'message');
  const skill = new URL('/agent/SKILL.md', ann.url());
  check(message.includes(skill.href), 'the agent was not given the public hosting skill');
  const response = await fetch(skill);
  check(response.ok && response.headers.get('content-type')?.startsWith('text/plain'), 'the skill is not served as text');
  check(await response.text() === readFileSync(join(TREE, 'skills/lobby/SKILL.md'), 'utf8'), 'the page served another skill');
  const said = (pattern) => (pattern.exec(message) ?? check(false, `the message lacks ${pattern}: ${message}`))[1];
  const [size, front, corner] = [said(/"size": (\[[\d, ]+\])/), said(/FRONT in main\.js to '([^']+)'/), said(/--corner (-?\d+,-?\d+)/)];

  // The agent's part, by the message: the key in place at 0600, a copy of the starter, and the host started at the corner.
  const dir = mkdtempSync('/tmp/mv-online-');
  const block = join(dir, 'block');
  writeFileSync(join(dir, 'host.key'), key, { mode: 0o600 });
  cpSync(join(TREE, 'dev/blocks/starter'), block, { recursive: true });
  writeFileSync(join(block, 'block.json'), JSON.stringify({ ...JSON.parse(readFileSync(join(block, 'block.json'), 'utf8')), size: JSON.parse(size) }));
  const main = readFileSync(join(block, 'main.js'), 'utf8');
  check(/^const FRONT = '.*';/m.test(main), 'the starter has no FRONT');
  writeFileSync(join(block, 'main.js'), main.replace(/^const FRONT = '.*';/m, `const FRONT = '${front}';`));
  const host = spawn(process.execPath, [join(TREE, 'apps/host/bin/mv-host.mjs'), 'run', block, '--node', node, '--key', join(dir, 'host.key'), '--corner', corner, '--store', join(dir, 'store'), '--control', join(dir, 'c.sock')], { stdio: ['ignore', 'pipe', 'pipe'] });
  children.push(host);
  let lines = '';
  host.stdout.on('data', (bytes) => (lines += bytes));
  host.stderr.on('data', (bytes) => (lines += bytes));
  try {
    await until(ann, 'the page says that a host of the person serves it', () => mv.engine.ownBlock.status().state === 'stands').catch((error) => { throw new Error(`${error.message}; the host said: ${lines}`); });
    check(String((await status(ann)).box) === String(box), `picked at ${box}, the block stands at ${(await status(ann)).box}`);
    check(await ann.textContent('#own-state') === 'Online' && await ann.isHidden('#own-place'), 'the tablet does not say that it is online');
    await shot(ann, 'online');
    const renewal = await handed(ann, ann.locator('#own-online'));
    check(renewal.message.includes(skill.href) && renewal.message.includes('renew the key') && !renewal.message.includes('--corner'), 'renewal should keep the existing host setup');
    writeFileSync(join(dir, 'next.key'), renewal.key, { mode: 0o600 });
    const identity = (file) => /identity\s+([0-9a-f]{64})/.exec(execFileSync(process.execPath, [join(TREE, 'apps/host/bin/mv-host.mjs'), 'key', '--key', join(dir, file)], { encoding: 'utf8' }))?.[1];
    check(identity('host.key') && identity('host.key') === identity('next.key'), 'the new key is somebody else');
    await seen(bob, box);
    check((await status(bob)).state === 'none', 'bob is told that the block is his');

    // Far away it is not in sight, and the page still knows where it was.
    await ann.goto(ann.url().replace(/at=[^&]*/, 'at=2032,43'));
    await ready(ann);
    await until(ann, 'the page remembers the block', () => mv.engine.ownBlock.status().state === 'stood');
    check(String((await status(ann)).box) === String(box), 'the page remembers another place');
    await panel(ann);
    check(await ann.textContent('#own-online') === 'A new key for your host' && await ann.isVisible('#own-place'), 'from afar there is no new key, or no new place');
    await shot(ann, 'far');
  } finally {
    host.kill('SIGINT');
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Puts into the browser what a page that hosted blocks left there: the records in its database, and what the program of block `id` kept. */
const leave = (page, records, id) => page.evaluate(async ([records, id]) => {
  const write = async (name, table, puts) => {
    const database = await new Promise((resolve, reject) => {
      const request = indexedDB.open(name, 1);
      request.onupgradeneeded = () => request.result.createObjectStore(table);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const transaction = database.transaction(table, 'readwrite');
    for (const [key, value] of puts) transaction.objectStore(table).put(value, key);
    await new Promise((resolve) => { transaction.oncomplete = resolve; });
    database.close();
  };
  const bytes = (text) => new TextEncoder().encode(text);
  for (const [, record] of records) if (record.files) record.files = record.files.map(([path, text]) => [path, bytes(text)]);
  await write('mv.own-block', 'block', records);
  const seed = Uint8Array.from(localStorage.getItem('mv.root-seed').match(/../g), (byte) => parseInt(byte, 16));
  const label = bytes('mv block store\0');
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', new Uint8Array([...label, ...seed])));
  const owner = Array.from(hash.subarray(0, 16), (byte) => byte.toString(16).padStart(2, '0')).join('');
  const name = id === 'own' ? owner : `${owner}/${id}`;
  await write('mv.block-store', 'kept', [[[name, 'visits'], '12'], [[name, 'notes'], '["hi"]'], [['another', 'visits'], '99']]);
}, [records, id]);

/** The files of the zip a row's button gives, as texts by their names. */
async function unzipped(page, row) {
  const [download] = await Promise.all([page.waitForEvent('download'), row.locator('[name=files]').click()]);
  const zip = readFileSync(await download.path());
  const { unzipSync, strFromU8 } = await import('three/addons/libs/fflate.module.js').catch(() => import(new URL('../node_modules/three/examples/jsm/libs/fflate.module.js', import.meta.url).href));
  return { name: download.suggestedFilename(), files: Object.fromEntries(Object.entries(unzipSync(zip)).map(([path, bytes]) => [path, strFromU8(bytes)])) };
}

const BLOCK = '{ "size": [12, 6, 12], "main": "main.js" }';

async function saved() {
  const ann = await open(await person(), '32,43');
  await panel(ann);
  check(await ann.isHidden('#own-saved'), 'a browser that never hosted is shown saved blocks');
  const [garden, attic] = [{ id: 'garden', name: 'Roof garden', box: [26, 26, 12, 12, 6], label: 'garden-files' }, { id: 'attic', name: 'Attic' }];
  await leave(ann, [
    ['library', { selected: 'garden', blocks: [garden, attic] }],
    ['garden', { ...garden, up: true, files: [['block.json', BLOCK], ['main.js', '// roses']] }],
    ['attic', { ...attic, up: false, files: [['block.json', BLOCK], ['main.js', '// dust']] }],
  ], 'garden');
  await ann.reload();
  await ready(ann);
  await panel(ann);
  await until(ann, 'the saved blocks are listed', () => document.querySelectorAll('.own-row').length === 2);
  await ann.waitForTimeout(2000);
  check(await ann.evaluate(() => mv.entities.blocks.size) === 0 && (await status(ann)).state === 'none', 'the page put a saved block up');
  const row = (name) => ann.locator('.own-row', { hasText: name });
  check((await row('Roof garden').textContent()).includes('Stood at X 32 · Z 32') && (await row('Attic').textContent()).includes('Never placed'), 'the rows do not say where they stood');
  await row('Attic').scrollIntoViewIfNeeded();
  await shot(ann, 'saved');

  const zip = await unzipped(ann, row('Roof garden'));
  check(zip.name === 'Roof garden.zip' && zip.files['block.json'] === BLOCK && zip.files['main.js'] === '// roses', `the zip is ${JSON.stringify(zip)}`);
  check(JSON.stringify(JSON.parse(zip.files['saved-data.json'])) === '{"notes":["hi"],"visits":12}', `what its program kept came as ${zip.files['saved-data.json']}`);
  check(Object.keys((await unzipped(ann, row('Attic'))).files).join() === 'block.json,main.js', 'the zip of a block that kept nothing has more than its files');
  const { message } = await handed(ann, row('Roof garden').locator('[name=online]'));
  check(message.includes('"Roof garden.zip"') && message.includes('"garden-files"') && message.includes('--corner 26,26'), `the agent is told ${message}`);
  check((await handed(ann, row('Attic').locator('[name=online]'))).message.includes('ask me where it should stand'), 'the agent is told a place for a block that had none');

  // Forgetting is asked twice, and takes that block alone.
  await row('Roof garden').locator('[name=forget]').click();
  await row('Roof garden').locator('[name=keep]').click();
  check(await row('Roof garden').locator('.own-sure').isHidden(), 'the question stays');
  await row('Roof garden').locator('[name=forget]').click();
  await row('Roof garden').locator('[name=sure]').click();
  await until(ann, 'it is gone', () => document.querySelectorAll('.own-row').length === 1);
  await ann.reload();
  await ready(ann);
  await until(ann, 'the other is still there', () => mv.engine.ownBlock.saved.length === 1 && mv.engine.ownBlock.saved[0].name === 'Attic');
  const left = await ann.evaluate(async () => {
    const all = (name, table) => new Promise((resolve) => {
      const request = indexedDB.open(name);
      request.onsuccess = () => { request.result.transaction(table).objectStore(table).getAllKeys().onsuccess = ({ target }) => (request.result.close(), resolve(target.result)); };
    });
    return { blocks: await all('mv.own-block', 'block'), kept: await all('mv.block-store', 'kept') };
  });
  check(JSON.stringify(left) === '{"blocks":["attic","library"],"kept":[["another","visits"]]}', `the browser still has ${JSON.stringify(left)}`);
}

async function first() {
  const ann = await open(await person({ phone: true }), '32,43');
  await leave(ann, [['own', { up: true, box: [26, 26, 12, 12, 6], label: 'Original', files: [['block.json', BLOCK], ['main.js', '// one']] }]], 'own');
  await ann.reload();
  await ready(ann);
  await panel(ann);
  await until(ann, 'the block is listed', () => document.querySelectorAll('.own-row').length === 1);
  await shot(ann, 'phone-saved');
  check(await ann.evaluate(() => document.getElementById('own').scrollWidth <= document.getElementById('own').clientWidth), 'the list is too wide for a phone');
  const { name, files } = await unzipped(ann, ann.locator('.own-row'));
  check(name === 'Original.zip' && files['main.js'] === '// one' && JSON.parse(files['saved-data.json']).visits === 12, `the zip is ${name}: ${JSON.stringify(files)}`);
  await ann.locator('[name=forget]').click();
  await ann.locator('[name=sure]').click();
  await until(ann, 'it is gone', () => document.getElementById('own-saved').hidden);
  await ann.reload();
  await ready(ann);
  await ann.waitForTimeout(500);
  check(await ann.evaluate(() => mv.engine.ownBlock.saved.length) === 0, 'the forgotten block came back');
}

const cases = { avatar, avatarBefore, avatarImport, avatarSteps, mount, mountImport, draw, touch, cancel, online, saved, first };
const asked = process.argv.slice(2);
for (const name of asked) check(cases[name], `no case is called ${name}`);
check(existsSync(nodeBin), `node not found at ${nodeBin}; run: cargo build -p mv-node`);

const web = await startWeb();
const browser = await chromium.launch({ args: (process.env.CHROMIUM_ARGS ?? '').split(' ').filter(Boolean) });
let node;
let failed = 0;
for (const name of asked.length ? asked : Object.keys(cases)) {
  const begun = performance.now();
  node = await startNode();
  try {
    const said = await cases[name]();
    check(errors.length === 0, `a page threw: ${errors.join('; ')}`);
    console.log(`ok    ${name}  ${((performance.now() - begun) / 1000).toFixed(1)} s${said ? `  ${said}` : ''}`);
  } catch (error) {
    failed++;
    console.log(`FAIL  ${name}  ${error.message}${errors.length ? `\n      the pages threw: ${errors.join('; ')}` : ''}`);
  }
  for (const context of contexts.splice(0)) await context.close().catch(() => {});
  errors.length = 0;
  children.pop()?.kill();
}
await browser.close();
await web.close();
process.exit(failed ? 1 : 0);
