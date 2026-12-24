// The recipe of somebody's own mount, which is a file, from the page that they ride it on to the pages of whoever is linked with
// them (packages/engine/systems/ClientPersonFiles.ts), over a node and the links that people have, and what they are seen on
// until it is there (packages/engine/extras/avatar/MountRiders.ts): every picture of a page is looked at from its first one on.
//
// It launches headless Chromium, a private node and a dev server of its own, each on a free port of 127.0.0.1.
//
// Cases:
//   ridden    Bob opens a page where Ann rides a changed copy of the motorbike, and Eve comes riding on another. Neither is
//             there until their own mount is painted, and then they are in the saddle: never on the motorbike and never
//             getting on. Whoever he saw on foot gets on once, and whoever changes mounts is on one or the other. Ann goes
//             far away and comes back, and reloads her page, and somebody else rides the same: each look is asked for once.
//   hostile   Somebody says the names of files that are no mount, one that is longer than a mount may be, and one that they
//             never bring. They float along, at once and after three seconds, and are never on a motorbike. The file comes
//             after all, and they are on it.
//   many      32 come at once, who each ride a mount and wear a sculpted avatar of their own. Their poses and files are made up
//             in the page, and take as long as tools/sim/tests/content.rs says of 32 pages that meet.
//   older     With a page of an earlier release at the same node, whose tree MV_OLD_TREE names: each sees the other on the
//             motorbike, a small mount that is no recipe goes both ways, whoever flies the aircraft floats along on the older
//             page, and nothing is thrown. If the older page knows sculpted avatars, each sees the other in theirs. Left out
//             without that.
//
// Run from the repository root, after building the node and what the page runs as WebAssembly:
//
//   cargo build -p mv-node && scripts/build-wasm.sh
//   node apps/web/tests/mounts.mjs [case ...]
//
// MV_NODE, MV_SHOTS and CHROMIUM_ARGS are as in page.mjs, CHROMIUM_PATH is the browser if it is not Playwright's own, and
// MV_SCULPT=<file> has them wear another avatar than the plain figure of the tests. Exits 0 if every case passes, 1 otherwise.

import '../../../packages/engine/tests/resolve-ts.mjs';

import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { chromium } from 'playwright-core';
import { freePort } from '../../../packages/engine/tests/node.mjs';
import { plainFile } from '../../../packages/engine/tests/sculpts.mjs';
import { TREE } from './web-url.mjs';

globalThis.location = { search: '' };
const { KIT, mountText } = await import('../../../packages/engine/extras/avatar/MountKit.ts');
const { compileMount } = await import('../../../packages/engine/extras/avatar/MountDesign.ts');
const { compileRecipe } = await import('../../../packages/engine/extras/avatar/MountRecipe.ts');
const { packSculpt, unpackSculpt } = await import('../../../packages/engine/extras/sculpt/SculptCode.ts');
const nodeBin = process.env.MV_NODE ?? resolve(process.env.CARGO_TARGET_DIR ?? join(TREE, 'target'), 'debug/mv-node');
const NODE_ID = 'cf'.repeat(32);
const WAIT_MS = 30_000;
/** Nobody is waited for longer than this, and a picture may take a while where others work too. */
const HELD_MS = 3000, LATE_MS = 700;
const shots = process.env.MV_SHOTS;

/** The motorbike in another colour, as its owner has it in their two files, and what it packs to. */
const painted = (color) => {
  const look = structuredClone(KIT.motorbike.look), worn = look.parts[0].color;
  for (const one of [...look.parts, ...look.paint]) if (one.color === worn) one.color = color;
  return { files: { look: mountText(look), code: KIT.motorbike.ride }, code: Buffer.from(compileRecipe(look).bytes).toString('base64') };
};
const GREEN = painted('#11cc55'), BLUE = painted('#1155ee'), PINK = painted('#ee55aa');
const BOARD = { parts: [['body', '#33ddaa', 'hull', 0, 500, -900, 100, 100, 0, 500, 900, 900, 200]], rider: { seat: [0, 700, 0] } };
const PLAIN = { files: { look: JSON.stringify(BOARD), code: KIT.motorbike.ride }, code: compileMount(BOARD).code };
/** A sculpted avatar, and as many in other colours. */
const FIGURE = process.env.MV_SCULPT ? new Uint8Array(readFileSync(process.env.MV_SCULPT)) : await plainFile();
const figures = (count) => {
  const one = unpackSculpt(FIGURE);
  return Array.from({ length: count }, (_, i) => packSculpt({ ...one, parts: one.parts.map((part, k) => ({ ...part, dye: k % 3 ? part.dye : (Math.imul(i * 97 + k + 1, 0x9e3779b1) >>> 8) & 0xffffff })) }));
};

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

/** A dev server of this tree, or of another one, that watches no files and has its own cache, as in page.mjs. */
async function startWeb(tree) {
  const root = join(tree, 'apps/web'), { createServer: createVite } = await import(join(root, 'node_modules/vite/dist/node/index.js'));
  const cacheDir = mkdtempSync(join(tmpdir(), 'mv-mounts-test-'));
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

const contexts = [];
const errors = [];

const ready = (page) => page.waitForFunction(() => window.mv && !document.body.classList.contains('loading') && mv.engine.network.nodes().some((node) => node.ready), null, { timeout: 90_000 });

/** Somebody with a browser of their own. */
async function person(at, { url = web.url } = {}) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 }, reducedMotion: 'reduce' });
  contexts.push(context);
  await context.addInitScript(() => { if (window.top === window) localStorage.setItem('lobby.tour', 'done'); });
  await context.addInitScript(watches);
  const page = await context.newPage();
  page.on('pageerror', (error) => errors.push(error.message));
  const to = new URL(url);
  to.searchParams.set('node', node);
  to.searchParams.set('at', at);
  await page.goto(to.href);
  await ready(page);
  return page;
}

/**
 * Runs in a page before its own code. Notes of everybody what they are seen on in each picture, with a row for each thing
 * (`watched`, by their key), whose mounts the page asks for (`asked`) and is brought (`brought`), and what it is told (`heard`).
 * Whoever is in `silent` is never really asked.
 */
function watches() {
  const watched = (window.watched = new Map()), asked = (window.asked = []), brought = (window.brought = []), heard = (window.heard = []), silent = (window.silent = new Set());
  const looks = ({ network, entities, crowd }) => {
    const { wantPersonFile } = network;
    // A page of 1.61 asks for none.
    if (wantPersonFile) network.wantPersonFile = (kind, peer, file) => {
      if (kind === 'mount' && file) asked.push([peer, file.text]);
      if (!silent.has(peer)) wantPersonFile.call(network, kind, peer, file);
    };
    network.on('personFile', (peer, name, bytes) => { if (asked.some(([, text]) => text === `${name}:${bytes.length}`)) brought.push([peer, name, bytes.length]); });
    network.on('peerJoined', (peer) => watched.set(peer, { joined: performance.now(), seen: [] }));
    network.on('peerAbout', (peer, bytes) => {
      const one = watched.get(peer), said = new TextDecoder().decode(bytes);
      heard.push(said);
      if (!one || !said.includes('"mountFile"')) return;
      one.told = performance.now();
      one.said ??= one.told;
    });
    const { postTick } = crowd;
    // Whoever the crowd hid for this picture alone is shown again by then.
    crowd.postTick = () => {
      postTick.call(crowd);
      const now = performance.now();
      for (const [peer, person] of entities.people) {
        const one = watched.get(peer), { avatar, root } = person, { mount } = avatar;
        if (!one || !person.drawn()) continue;
        one.posed ??= now;
        if (avatar.design?.sculpt) one.worn ??= now;
        const on = avatar.object.visible ? mount?.design.code ?? (avatar.floats ? 'floating' : 'on foot') : root.active || mount?.object.visible ? 'half there' : 'nobody';
        let last = one.seen.at(-1);
        if (last?.on !== on) one.seen.push((last = { on, from: now, pictures: 0, plain: 0, up: [] }));
        last.pictures++;
        last.to = now;
        if (mount?.design.model && !mount.design.model.painted) last.plain++;
        // How far up they are, where that changes.
        if (last.up.at(-1) !== avatar.up) last.up.push(avatar.up);
      }
    };
  };
  let mv;
  Object.defineProperty(window, 'mv', { configurable: true, get: () => mv, set: (value) => { mv = value; looks(mv.engine); } });
}

const until = (page, what, test, argument, ms = WAIT_MS) => page.waitForFunction(test, argument, { timeout: ms }).catch(async () => {
  const how = await page.evaluate(() => JSON.stringify({ asked: window.asked, brought: window.brought, heard: window.heard, people: [...mv.entities.people.values()].map(({ id, avatar }) => [id.slice(0, 8), avatar.mount?.design.code.slice(0, 40)]) })).catch(String);
  throw new Error(`${what}: not within ${ms / 1000} s: ${how}`);
});

const keyOf = (page) => page.evaluate(() => mv.engine.network.key);
const counts = (page) => page.evaluate(() => [asked.length, brought.length].join());
/** Has them ride this mount of theirs. */
const rides = async (page, { files }) => {
  await page.evaluate((files) => {
    mv.engine.mounts.write(files);
    mv.engine.mounts.ride(true);
  }, files);
  await until(page, 'they ride', () => mv.engine.mounts.riding && mv.engine.mounts.ready);
};
/** Waits for a picture with the person at `key` on the mount that packs to `code`, or on their feet. */
const seenOn = (page, key, code, what) => until(page, what, ([key, on]) => mv.entities.people.has(key) && watched.get(key)?.seen.at(-1)?.on === on, [key, code ?? 'on foot']);
const goes = (page, x, z) => page.evaluate(([x, z]) => mv.player.body.reset(mv.player.body.position.clone().set(x, 0, z)), [x, z]);
const looksAt = (page, key) => page.evaluate((key) => {
  const { position: at } = mv.entities.people.get(key).drawn(), { position } = mv.player.body;
  mv.player.face(Math.atan2(position.x - at.x, position.z - at.z), -0.2);
}, key);

/** What the person at `key` has been seen on since they were linked. */
const watched = (page, key) => page.evaluate((key) => watched.get(key), key);
const names = new Map([[GREEN.code, 'green'], [BLUE.code, 'blue'], [PINK.code, 'pink']]);
/** Checks that this and nothing else was seen of them, one after the other. */
function saw(one, what, on) {
  const rows = one.seen.map((row) => `${names.get(row.on) ?? row.on.slice(0, 20)} (${row.pictures} pictures)`);
  check(one.seen.map((row) => row.on).join() === on.join(), `${what}: ${rows.join(', ')}`);
}
/** Checks that they were in the saddle in every picture of these rows. */
const sat = (rows, what) => check(rows.every(({ up }) => up.length === 1 && up[0] === 1), `${what} was seen getting there: ${JSON.stringify(rows.map(({ up }) => up.slice(0, 8)))}`);
const ms = (value) => `${Math.round(value)} ms`;
/** Checks somebody who came riding, and says how long it took. */
async function came(page, key, { code }, what) {
  const one = await watched(page, key), there = one.seen.at(-1), before = one.seen.length > 1 ? one.seen[0].pictures : 0;
  // On a mount that is known they may be there with their first pose.
  saw(one, what, before ? ['nobody', code] : [code]);
  sat([there], what);
  check(there.plain === 0, `${what} was seen in plain colours in ${there.plain} pictures`);
  const known = Math.max(one.joined, one.said), held = there.from - known;
  check(held < HELD_MS + LATE_MS, `${what} was held back for ${ms(held)}`);
  return `${what} seen ${ms(held)} after she was known, ${before} pictures without her`;
}

async function shot(page, name) {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await page.waitForTimeout(700);
  await page.screenshot({ path: join(shots, `${name}.png`) });
}

async function ridden() {
  const ann = await person('0,-52'), key = await keyOf(ann), said = [];
  await rides(ann, GREEN);
  const bob = await person('0,48');
  await seenOn(bob, key, GREEN.code, 'she is on her own');
  await bob.waitForTimeout(500);
  said.push(await came(bob, key, GREEN, 'Ann, there before him, 100 m away:'));
  check(await counts(bob) === '1,1', `she was asked and answered ${await counts(bob)} times`);
  const told = await bob.evaluate(() => [JSON.parse(heard.at(-1)), brought[0]]);
  check(told[0].mount === 'motorbike' && told[0].mountFile === told[1].slice(1).join(':') && told[1][2] > 1000, `she said ${JSON.stringify(told)}`);

  // Somebody who comes riding, from beyond where people are linked.
  const eve = await person('3,-300,180'), hers = await keyOf(eve);
  await rides(eve, BLUE);
  await bob.waitForTimeout(1500);
  check(!await watched(bob, hers), 'Eve is linked from where she starts');
  await eve.keyboard.down('KeyW');
  await until(bob, 'Eve comes', (key) => mv.entities.people.get(key)?.drawn(), hers);
  await seenOn(bob, hers, BLUE.code, 'Eve is on her own');
  await until(bob, 'Eve is near', (key) => mv.entities.people.get(key).drawn().position.z > 0, hers);
  const fast = await bob.evaluate((key) => mv.entities.people.get(key).avatar.mount.forward, hers);
  await eve.keyboard.up('KeyW');
  said.push(`${await came(bob, hers, BLUE, 'Eve, at speed:')}, at ${fast.toFixed(1)} m/s`);
  check(fast > 10, `she came at ${fast} m/s`);
  check(await counts(bob) === '2,2', `the two were asked ${await counts(bob)}`);
  await goes(ann, 0, 41);
  await goes(eve, 3, 41);
  await until(bob, 'both are near', (keys) => keys.every((key) => mv.entities.people.get(key).drawn().position.z > 40), [key, hers]);
  await looksAt(bob, key);
  await shot(bob, 'mounts-ridden');

  // Off, and on another that he does not know: he sees her get on, once and only then.
  await ann.evaluate(() => mv.engine.mounts.ride(false));
  await seenOn(bob, key, undefined, 'she is on her feet');
  await bob.waitForTimeout(1000);
  await rides(ann, PINK);
  await seenOn(bob, key, PINK.code, 'she is on the pink one');
  await bob.waitForTimeout(1000);
  let one = await watched(bob, key);
  saw(one, 'getting on', ['nobody', GREEN.code, 'on foot', PINK.code]);
  const { up, plain } = one.seen.at(-1);
  check(up.length > 2 && up[0] < 0.7 && up.at(-1) === 1 && up.every((at, i) => !i || at > up[i - 1]) && !plain, `she got on: ${JSON.stringify([up, plain])}`);
  said.push(`Ann, seen on foot: gets on ${ms(one.seen.at(-1).from - one.told)} after she said so`);

  // Another one while she rides, and the first again: that one is known. Then what everybody has, and hers.
  const RED = painted('#cc1122');
  names.set(RED.code, 'red');
  for (const next of [RED, GREEN]) {
    await rides(ann, next);
    await seenOn(bob, key, next.code, 'she is on another one');
  }
  await ann.evaluate(() => mv.engine.mounts.choose('motorbike'));
  await seenOn(bob, key, 'motorbike', 'she is on what everybody has');
  await ann.evaluate(() => mv.engine.mounts.choose('own'));
  await seenOn(bob, key, GREEN.code, 'she is on her own again');
  await bob.waitForTimeout(300);
  one = await watched(bob, key);
  saw(one, 'changing', ['nobody', GREEN.code, 'on foot', PINK.code, RED.code, GREEN.code, 'motorbike', GREEN.code]);
  sat(one.seen.slice(4), 'one after the other');
  check(await counts(bob) === '4,4', `for two others she was asked ${await counts(bob)}`);

  // Far away and back, which makes her somebody new to him, as does loading her page again. And others have the same files.
  await goes(ann, 0, -300);
  await until(bob, 'she is gone', (key) => !mv.entities.people.has(key), key);
  await goes(ann, 0, 41);
  await seenOn(bob, key, GREEN.code, 'she is back on her own');
  said.push(await came(bob, key, GREEN, 'Ann, back on what he knows:'));
  await ann.reload();
  await ready(ann);
  const anew = await keyOf(ann);
  check(anew !== key, 'the page has the key that it had');
  await ann.evaluate(() => mv.engine.mounts.ride(true));
  await seenOn(bob, anew, GREEN.code, 'she is on her own after a reload');
  await rides(eve, GREEN);
  await seenOn(bob, hers, GREEN.code, 'Eve is on the same');
  check(await counts(bob) === '4,4', `for the same look somebody was asked ${await counts(bob)}`);
  // Eve has it as it is her own.
  await seenOn(eve, anew, GREEN.code, 'Eve sees her on it');
  for (const page of [bob, eve]) {
    const wrong = await page.evaluate(() => [...watched.values()].flatMap(({ seen }) => seen.map(({ on }) => on)).filter((on) => on === 'floating' || on === 'half there'));
    check(!wrong.length, `somebody was seen ${wrong}`);
  }
  return `\n      ${said.join('\n      ')}`;
}

async function hostile() {
  const bob = await person('0,48'), mal = await person('0,43');
  const key = await keyOf(mal);
  await until(bob, 'they are there', (key) => watched.get(key)?.seen.length, key);
  for (const [n, bytes] of [[1, [5, 255, 255, 255, 255]], [2, new Array(4096).fill(5)], [3, [1, 2, 3]]]) {
    await mal.evaluate((bytes) => mv.engine.account.setMount('motorbike', mv.engine.personFiles.set('mount', Uint8Array.from(bytes))), bytes);
    await until(bob, 'the bytes are there', (n) => brought.length === n, n);
    const at = await bob.evaluate(() => performance.now());
    await until(bob, 'they float', (key) => watched.get(key).seen.at(-1).on === 'floating', key);
    check((await watched(bob, key)).seen.at(-1).from < at + LATE_MS, 'whoever has no mount to be seen on is waited for');
    // They say it again, for another reason.
    await mal.evaluate((n) => mv.engine.account.setAvatar(`no avatar ${n}`), n);
    await until(bob, 'they said it again', (n) => heard.at(-1).includes(`no avatar ${n}`), n);
    await bob.waitForTimeout(500);
    check(await counts(bob) === `${n},${n}`, `look ${n} was asked for ${await counts(bob)}`);
  }
  saw(await watched(bob, key), 'bytes that are no mount', ['on foot', 'floating']);
  await looksAt(bob, key);
  await shot(bob, 'mounts-floating');

  // One that is too long for a mount is not asked for.
  await mal.evaluate(() => mv.engine.account.setMount());
  await until(bob, 'they are on their feet', (key) => watched.get(key).seen.at(-1).on === 'on foot', key);
  await mal.evaluate(() => mv.engine.account.setMount('motorbike', `${'ab'.repeat(32)}:4097`));
  await until(bob, 'they float', (key) => watched.get(key).seen.at(-1).on === 'floating', key);
  await bob.waitForTimeout(500);
  check(await counts(bob) === '3,3', `one that is too long was asked for: ${await counts(bob)}`);

  // The name of a file that they do not have, of somebody who was on foot, and of somebody who came with it and gives no answer.
  const bytes = [...Buffer.from(GREEN.code, 'base64')], name = 'cd'.repeat(32), file = `${name}:${bytes.length}`;
  await mal.evaluate(() => mv.engine.account.setMount());
  await until(bob, 'they are on their feet', (key) => watched.get(key).seen.at(-1).on === 'on foot', key);
  const eve = await person('0,-300'), hers = await keyOf(eve);
  await bob.evaluate((key) => silent.add(key), hers);
  for (const page of [mal, eve]) await page.evaluate((said) => mv.engine.account.setMount('motorbike', said), file);
  const at = await bob.evaluate(() => performance.now());
  await until(bob, 'they float', (key) => watched.get(key).seen.at(-1).on === 'floating', key);
  check((await watched(bob, key)).seen.at(-1).from < at + LATE_MS, 'whoever says they do not have it is waited for');
  await goes(eve, 3, 43);
  for (const peer of [key, hers]) await until(bob, 'they float', (key) => watched.get(key)?.seen.at(-1)?.on === 'floating', peer);
  const [walked, came] = [await watched(bob, key), await watched(bob, hers)];
  saw(walked, 'no answer, on foot', ['on foot', 'floating', 'on foot', 'floating', 'on foot', 'floating']);
  saw(came, 'no answer, riding', ['nobody', 'floating']);
  const held = came.seen[1].from - came.seen[0].from;
  check(held > HELD_MS - 200 && held < HELD_MS + LATE_MS, `Eve was held back for ${ms(held)}`);
  // It comes after all.
  await bob.evaluate(([peer, name, bytes]) => mv.engine.network.emit('personFile', peer, name, Uint8Array.from(bytes)), [key, name, bytes]);
  for (const peer of [key, hers]) {
    await seenOn(bob, peer, GREEN.code, 'they are on it');
    const { seen } = await watched(bob, peer);
    check(seen.at(-2).on === 'floating' && !seen.at(-1).plain, 'they were seen on it before it was painted');
    sat([seen.at(-1)], 'whoever floated');
    check(!seen.some(({ on }) => on === 'motorbike'), 'they were seen on a motorbike');
  }
  return `floating ${ms(held)} after her first pose, where nobody answers`;
}

/** How long the others have to be there, in milliseconds after they are linked: the mounts one after the other, and an avatar after it is asked for. */
const MOUNTS_MS = [60, 1_200], AVATAR_MS = 640;

async function many() {
  const COUNT = 32, bob = await person('0,48'), looks = Array.from({ length: COUNT }, (_, i) => painted(`#${(0x204060 + i * 0x050301).toString(16)}`).code), wear = figures(COUNT);
  check(new Set(looks).size === COUNT, 'some look the same');
  // They ride in circles, from 6 to 130 m away.
  await bob.evaluate(([looks, wear, [first, last], slow]) => {
    const { network } = mv.engine, { wantPersonFile } = network, bytes = (code) => Uint8Array.from(atob(code), (one) => one.charCodeAt(0));
    const mine = new Map(looks.map((look, i) => [`ff${i.toString(16).padStart(2, '0')}`.repeat(16), i]));
    const files = { mount: looks.map(bytes), avatar: wear.map(bytes) }, name = (kind, i) => (i + (kind === 'mount' ? 1 : 1_001)).toString(16).padStart(64, '0');
    const text = (kind, i) => `${name(kind, i)}:${files[kind][i].length}`;
    window.most = 0;
    window.wanted = [];
    network.wantPersonFile = (kind, peer, file) => {
      if (!mine.has(peer)) return wantPersonFile.call(network, kind, peer, file);
      if (!file) return;
      const i = mine.get(peer);
      if (kind === 'mount') asked.push([peer, file.text]);
      wanted.push([kind, peer]);
      // In another order than they are near.
      const after = kind === 'mount' ? first + ((i * 13) % looks.length) / (looks.length - 1) * (last - first) : slow;
      setTimeout(() => network.emit('personFile', peer, file.name, files[kind][i]), after);
    };
    const poses = () => {
      const now = performance.now();
      for (const [peer, i] of mine) {
        const pose = new Float32Array(29), away = 6 + i * 4, turn = i * 2.4 + (now / 1000) * (12 / away), x = Math.sin(turn) * away, z = 48 + Math.cos(turn) * away, yaw = turn - Math.PI / 2;
        pose.set([x, 0, z, Math.cos(turn) * 12, 0, -Math.sin(turn) * 12, x, 1.5, z, 0, Math.sin(yaw / 2), 0, Math.cos(yaw / 2)]);
        network.emit('peerPose', peer, pose, now, 125);
      }
    };
    for (const [peer, i] of mine) {
      network.emit('peerJoined', peer, peer);
      network.emit('peerAbout', peer, new TextEncoder().encode(JSON.stringify({ mount: 'motorbike', mountFile: text('mount', i), avatarFile: text('avatar', i) })));
    }
    poses();
    setInterval(poses, 125);
    window.made = [...mine.keys()];
    let before = performance.now();
    requestAnimationFrame(function next(now) {
      most = Math.max(most, now - before);
      before = now;
      requestAnimationFrame(next);
    });
  }, [looks, wear.map((file) => Buffer.from(file).toString('base64')), MOUNTS_MS, AVATAR_MS]);
  await until(bob, 'everybody is seen', () => made.every((key) => watched.get(key).worn && watched.get(key).seen.at(-1)?.on.length > 100 && mv.entities.people.get(key).avatar.mount.design.model.painted));
  await shot(bob, 'mounts-many');
  const all = await bob.evaluate(() => made.map((key) => watched.get(key))), times = [], worn = all.map((one) => one.worn - one.joined);
  let plain = 0, floated = 0;
  for (const [i, one] of all.entries()) {
    const [nobody, first] = one.seen, late = first.on === 'floating';
    saw(one, `rider ${i}`, late ? ['nobody', 'floating', looks[i]] : ['nobody', looks[i]]);
    sat([one.seen.at(-1)], `rider ${i}`);
    const held = first.from - one.joined;
    check(nobody.on === 'nobody' && held < HELD_MS + LATE_MS, `rider ${i} was held back for ${ms(held)}`);
    times.push(held);
    if (late) floated++;
    else if (first.plain) plain++;
  }
  const [most, wanted] = await bob.evaluate(() => [most, wanted.map(([kind]) => kind)]);
  check(wanted.join() === ['mount', 'avatar'].flatMap((kind) => Array(COUNT).fill(kind)).join(), `they were asked for ${wanted}`);
  const when = (times) => {
    const sorted = times.toSorted((a, b) => a - b);
    return `after ${ms(sorted[0])}, half of them within ${ms(sorted[COUNT / 2 - 1])}, the last after ${ms(sorted.at(-1))}`;
  };
  return `seen ${when(times)}; ${plain} in plain colours at first, ${floated} floating; the longest picture ${ms(most)}
      in their avatars of ${wear[0].length} bytes ${when(worn)}
      by distance: ${times.map((time) => Math.round(time)).join(' ')}`;
}

async function older() {
  if (!process.env.MV_OLD_TREE) return 'left out: MV_OLD_TREE is not set';
  const old = await startWeb(resolve(process.env.MV_OLD_TREE));
  try {
    const bob = await person('0,48', { url: old.url }), ann = await person('0,43');
    // A page may know the files of avatars and not those of mounts.
    const sculpts = await bob.evaluate(() => !!mv.engine.avatarFiles);
    check(await bob.evaluate(() => !mv.engine.personFiles), 'the older page knows the files of mounts');
    const [his, hers] = [await keyOf(bob), await keyOf(ann)];
    await rides(ann, GREEN);
    await until(bob, 'he sees her on the motorbike that he has', (key) => {
      const design = mv.entities.people.get(key)?.avatar.mount?.design;
      return design && design.code === mv.engine.mounts.design.code && mv.engine.mounts.kind === 'motorbike';
    }, hers);
    const said = JSON.parse(await bob.evaluate(() => heard.at(-1)));
    check(said.mount === 'motorbike' && /^[0-9a-f]{64}:[1-9][0-9]*$/.test(said.mountFile), `she said ${JSON.stringify(said)}`);
    await looksAt(bob, hers);
    await shot(bob, 'mounts-older-sees');

    await bob.evaluate(() => mv.engine.mounts.ride(true));
    await seenOn(ann, his, 'motorbike', 'she sees him on the motorbike that she has');
    await looksAt(ann, his);
    await shot(ann, 'mounts-newer-sees');
    if (sculpts) {
      const [mine, yours] = figures(2);
      for (const [page, file] of [[ann, mine], [bob, yours]]) await page.evaluate(async (bytes) => {
        const { avatars } = mv.engine;
        await avatars.importFile(new File([Uint8Array.from(bytes)], 'avatar.sculpt'));
        avatars.wear(avatars.draft);
      }, [...file]);
      for (const [page, key, file] of [[bob, hers, mine], [ann, his, yours]]) await until(page, 'they see each other in their avatars', ([key, first]) => {
        const { avatar } = mv.entities.people.get(key), bytes = avatar.design?.sculpt?.bytes;
        return bytes?.join() === first && !!avatar.mount;
      }, [key, file.join()]);
      await shot(bob, 'mounts-older-wears');
    }
    // A small one of the older kind goes in the statement, both ways.
    await rides(ann, PLAIN);
    await seenOn(bob, hers, PLAIN.code, 'he sees her small one');
    await rides(bob, PLAIN);
    await seenOn(ann, his, PLAIN.code, 'she sees his small one');
    await ann.evaluate(() => mv.engine.mounts.ride(false));
    await seenOn(bob, hers, undefined, 'he sees her on her feet');
    // The aircraft goes by a name that the older page has not heard of. It has her float along, up there and back on the street, as a ghost does who has nothing under it.
    await ann.evaluate(() => {
      mv.engine.mounts.choose('aircraft');
      mv.engine.mounts.ride(true);
    });
    await until(bob, 'he hears of her aircraft', () => JSON.parse(heard.at(-1)).mount === 'aircraft');
    await ann.keyboard.down('Space');
    await until(bob, 'he sees her float', (key) => {
      const { avatar, root } = mv.entities.people.get(key);
      return !avatar.mount && root.position.y > 2 && avatar.locomotion.floating === 1;
    }, hers);
    await ann.keyboard.up('Space');
    await looksAt(bob, hers);
    await shot(bob, 'mounts-older-aircraft');
    await ann.keyboard.down('KeyC');
    await until(bob, 'he sees her on the street again', (key) => {
      const { avatar, root } = mv.entities.people.get(key);
      return !avatar.mount && root.position.y < 0.02;
    }, hers);
    await ann.keyboard.up('KeyC');
    await shot(bob, 'mounts-older-landed');
    await ann.evaluate(() => mv.engine.mounts.ride(false));
    check(await counts(ann) === '0,0', `she asked him ${await counts(ann)}`);
    if (sculpts) check(await ann.evaluate((key) => !!mv.entities.people.get(key).avatar.design.sculpt, his), 'he does not wear his avatar any more');
    await bob.waitForTimeout(1000);
    for (const page of [ann, bob]) check(await page.evaluate(() => mv.entities.people.size === 1 && mv.engine.network.nodes().every((node) => node.ready)), 'they are not joined any more');
    return sculpts ? 'with sculpted avatars' : 'without sculpted avatars';
  } finally {
    await old.close();
  }
}

const cases = { ridden, hostile, many, older };
const asked = process.argv.slice(2);
for (const name of asked) check(cases[name], `no case is called ${name}`);
check(existsSync(nodeBin), `node not found at ${nodeBin}; run: cargo build -p mv-node`);

const web = await startWeb(TREE);
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH, args: (process.env.CHROMIUM_ARGS ?? '').split(' ').filter(Boolean) });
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
