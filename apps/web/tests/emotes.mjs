// Two real pages on loopback. Build mv-node and the WASM first. CHROMIUM_ARGS as in people.mjs.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { once } from 'node:events';
import { chromium } from 'playwright-core';
import { createServer as vite } from 'vite';
import { TREE } from './web-url.mjs';

const id = 'ce'.repeat(32);
const socket = createServer().listen(0, '127.0.0.1');
await once(socket, 'listening');
const { port } = socket.address();
socket.close();
await once(socket, 'close');
const node = spawn(process.env.MV_NODE ?? join(process.env.CARGO_TARGET_DIR ?? join(TREE, 'target'), 'debug/mv-node'),
  ['--bind', '127.0.0.1:' + port, '--id', id, '--stats', '0'], { stdio: ['ignore', 'pipe', 'inherit'] });
let web, browser;
const errors = [];
try {
  for await (const line of createInterface({ input: node.stdout })) if (line.includes('listening')) break;
  process.env.MV_DEV_RELAYS = 'ws://127.0.0.1:1';
  const root = join(TREE, 'apps/web');
  web = await vite({ root, configFile: join(root, 'vite.config.ts'), server: { host: '127.0.0.1', port: 0, watch: null } });
  await web.listen();
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH, args: (process.env.CHROMIUM_ARGS ?? '').split(' ').filter(Boolean) });
  const url = web.resolvedUrls.local[0] + '?node=' + encodeURIComponent(id + '@ws://127.0.0.1:' + port);
  const open = async at => {
    const page = await browser.newPage({ viewport: { width: 980, height: 720 } });
    page.on('pageerror', error => { errors.push(error.message); console.error(error); });
    await page.goto(url + '&at=' + at);
    await page.waitForFunction(() => window.mv && !document.body.classList.contains('loading'), null, { timeout: 90000 });
    return page;
  };
  const first = await open('0,4,0'), other = await open('0,0,180');
  await other.waitForFunction(() => mv.entities.people.size === 1);
  await other.evaluate(() => {
    window.plays = [];
    mv.engine.network.on('peerEmote', (_, id, age, bytes) => plays.push([id, bytes.length]));
  });
  await first.keyboard.press('e');
  assert.equal(await first.evaluate(() => mv.player.avatar.gesturing), false);
  const shot = async name => {
    if (process.env.MV_EMOTE_SHOTS) await first.screenshot({ path: join(process.env.MV_EMOTE_SHOTS, name + '.png') });
  };
  await first.evaluate(() => {
    window.showDirectoryPicker = async () => (await navigator.storage.getDirectory()).getDirectoryHandle('user', { create: true });
    window.emotes = async () => (await showDirectoryPicker()).getDirectoryHandle('emotes');
    window.read = async path => {
      const handle = await emotes().then(folder => folder.getFileHandle(path)).catch(() => null);
      return handle ? (await handle.getFile()).text() : '';
    };
  });
  await first.click('#tablet');
  if (process.env.MV_EMOTE_SHOTS) {
    await first.waitForSelector('#face:not(.folding) #avatar-tab');
    await first.waitForTimeout(400);
    await shot('emotes-home');
  }
  await first.click('#avatar-tab');
  await first.click('.pages [aria-controls=emotes]');
  const upload = code => first.setInputFiles('#emote-file', { name: 'emotes.js', mimeType: 'text/javascript', buffer: Buffer.from(code) });
  await upload('emote({slot:3, name:"Wobble", duration:1, fullBody:true, loop:true, animate(p,t){p.set("spine",0,0,Math.sin(t*6.28))}})');
  await first.waitForFunction(() => mv.engine.emotes.library.custom.size || mv.engine.emotes.library.error);
  assert.equal(await first.evaluate(() => mv.engine.emotes.library.error), '');
  await first.click('#emote-slots button:nth-child(3)');
  await shot('emotes-tablet');
  if (process.env.MV_EMOTE_SHOTS) {
    await first.setViewportSize({ width: 390, height: 844 });
    await first.waitForTimeout(350);
    await shot('emotes-mobile-panel');
    await first.setViewportSize({ width: 980, height: 720 });
  }
  await upload('emote({slot:42})');
  await first.waitForSelector('#emote-error:visible');
  assert.equal(await first.textContent('#emote-name'), 'Wobble');
  await first.click('#emote-slots button:nth-child(4)');
  assert.equal(await first.textContent('#emote-name'), 'Sit');
  await first.selectOption('#emote-choice', { label: 'Salute' });
  assert.equal(await first.textContent('#emote-name'), 'Salute');
  await first.selectOption('#emote-choice', { label: 'Sit' });
  await first.click('#emote-folder');
  async function report(expected) {
    for (let tries = 0; tries < 100; tries++) {
      // A replacement between getFile and text invalidates this snapshot. Read the new file next poll.
      const text = await first.evaluate(() => read('emotes-status.txt').catch(error => {
        if (error.name === 'NotReadableError') return '';
        throw error;
      }));
      if (text.includes(expected)) return;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    throw Error(await first.evaluate(async () => [await read('emotes-status.txt'), document.getElementById('emote-said').textContent, mv.engine.emotes.library.warning].join(' ')));
  }
  await report('OK');
  assert.match(await first.evaluate(() => read('AGENTS.md')), /pose.set/);
  assert.ok(await first.evaluate(async () => (await read('emotes-preview.png')).length > 500));
  await first.evaluate(async () => {
    const handle = await (await emotes()).getFileHandle('emotes.js');
    const writer = await handle.createWritable();
    await writer.write((await read('emotes.js')).replace('Wobble', 'Sway'));
    await writer.close();
  });
  await report('Sway');
  await first.click('#close');
  await first.waitForFunction(() => !mv.player.grip);
  // An invalid live save should leave the last accepted file active and persisted.
  await first.evaluate(async () => {
    const handle = await (await emotes()).getFileHandle('emotes.js');
    const writer = await handle.createWritable();
    await writer.write('emote({slot: 9})');
    await writer.close();
  });
  await report('REJECTED');
  await first.keyboard.press('g');
  assert.equal(await first.evaluate(() => mv.player.avatar.gesturing), false);
  async function play() {
    await first.keyboard.down('g');
    await first.mouse.move(490, 360);
    await first.mouse.move(640, 360);
    assert.equal(await first.textContent('.emote-slot.chosen span'), 'Sway');
    if (process.env.MV_EMOTE_SHOTS) await first.waitForTimeout(200);
    await shot('emotes-wheel');
    await first.keyboard.up('g');
  }
  await play();
  await other.waitForFunction(() => [...mv.entities.people.values()][0].avatar.gesturing);
  await first.keyboard.down('w');
  await other.waitForFunction(() => ![...mv.entities.people.values()][0].avatar.gesturing);
  await first.keyboard.up('w');
  await play();
  await other.waitForFunction(() => plays.length >= 3);
  const plays = await other.evaluate(() => window.plays);
  assert.equal(plays[0][0], 11);
  assert.ok(plays[0][1] > 0);
  assert.deepEqual(plays.slice(1), [[0, 0], [11, 0]]);
  await first.keyboard.down('g');
  await first.keyboard.press('Escape');
  await first.keyboard.up('g');
  assert.equal(await first.isVisible('#emote-wheel'), false);
  await first.setViewportSize({ width: 390, height: 844 });
  await first.evaluate(() => document.body.classList.add('touch'));
  const pad = await first.locator('#emote-pad').boundingBox();
  const cdp = await first.context().newCDPSession(first);
  const finger = { x: pad.x + 20, y: pad.y + 20 };
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [finger] });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ ...finger, y: finger.y - 52 }] });
  await first.waitForSelector('.emote-slot.chosen', { timeout: 3000 });
  assert.equal(await first.textContent('.emote-slot.chosen span'), 'Wave');
  if (process.env.MV_EMOTE_SHOTS) await first.waitForTimeout(200);
  await shot('emotes-touch');
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await other.waitForFunction(() => window.plays.some(([id, len]) => id === 1 && len === 0));
  await first.setViewportSize({ width: 980, height: 720 });
  await first.bringToFront();
  async function choose(direction, name) {
    await first.keyboard.down('g');
    await first.mouse.move(490 + direction * 130, 490);
    assert.equal(await first.textContent('.emote-slot.chosen span'), name);
    await first.keyboard.up('g');
  }
  for (const [direction, name, id] of [[1, 'Sit', 17], [-1, 'Lay', 18]]) {
    await choose(direction, name);
    await other.waitForFunction(id => window.plays.at(-1)?.[0] === id, id);
    await other.waitForFunction(() => [...mv.entities.people.values()][0].avatar.rig.bones.hips.position.y < 0.17);
    if (name === 'Sit') await choose(direction, name);
    else await first.keyboard.press('w', { delay: 100 });
    await other.waitForFunction(() => window.plays.at(-1)?.[0] === 0 && ![...mv.entities.people.values()][0].avatar.gesturing);
  }
  await first.evaluate(() => mv.world.renderer.domElement.requestPointerLock());
  await first.waitForFunction(() => !!document.pointerLockElement, null, { timeout: 5000 });
  const yaw = await first.evaluate(() => mv.player.body.yaw);
  await first.keyboard.down('g');
  assert.equal(await first.isVisible('#emote-wheel'), true);
  await first.mouse.move(500, 360);
  await first.mouse.move(510, 450, { steps: 4 });
  await first.waitForSelector('.emote-slot.chosen', { timeout: 3000 });
  assert.equal(await first.textContent('.emote-slot.chosen span'), 'Dance');
  assert.equal(await first.evaluate(() => mv.player.body.yaw), yaw);
  await first.keyboard.press('Tab');
  await first.keyboard.up('g');
  assert.equal(await first.isVisible('#emote-wheel'), false);
  await first.reload();
  await first.waitForFunction(() => window.mv && !document.body.classList.contains('loading'));
  assert.equal(await first.evaluate(() => mv.engine.emotes.library.clips[2].name), 'Sway');
  assert.equal(await first.evaluate(() => mv.engine.emotes.library.choices[3]), 9);
  assert.deepEqual(errors, []);
  console.log('Custom emote, rejection, movement stop and cached playback passed', plays);
} finally {
  await browser?.close();
  await web?.close();
  node.kill();
}
