// Sculpted avatars (packages/engine/systems/ClientSculpts.ts) in real pages: one person puts one on from its file, and another sees them wear it.
//
// It launches headless Chromium, and a node and a dev server of its own, each on a free port of loopback. It checks that the file gets from the one page to
// the others (ClientPersonFiles.ts), over the links that the node passes on, also to somebody who comes later; that the graphics card paints the
// avatar (extras/paint/Painter.ts) as the page without one does (SculptPortrait.ts), that it is drawn from its mesh nearby and as a small
// picture far off, that a crowd of them stays within its share of the graphics card and comes to rest, and that the browser has it again the next time.
// How they walk, run, crouch, jump and ride is for whoever looks at the pictures. The longest frame while one comes is printed and not judged, since it
// depends on the machine.
//
// Run from the repository root, after building the node and what the page runs as WebAssembly:
//
//   cargo build -p mv-node && scripts/build-wasm.sh
//   CHROMIUM_ARGS='--enable-unsafe-webgpu --enable-features=Vulkan --use-angle=vulkan --ignore-gpu-blocklist' node apps/web/tests/sculpts.mjs
//
// With MV_WEB_QUERY=webgl the pages draw with WebGL 2. MV_SHOTS=<folder> keeps pictures there, and MV_SCULPT=<file> has them wear another avatar than the
// plain figure of the tests. MV_NODE and MV_WEB_URL are as in page.mjs, and CHROMIUM_PATH is the browser if it is not
// Playwright's own. Exits 0 if it passes, 1 otherwise.

import '../../../packages/engine/tests/resolve-ts.mjs';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as wait } from 'node:timers/promises';
import { TREE } from './web-url.mjs';
import { figure, paint } from '../../../packages/engine/tests/sculpts.mjs';

const { groupNames, packSculpt, strokesOf, unpackSculpt } = await import('../../../packages/engine/extras/sculpt/SculptCode.ts');
const require = createRequire(import.meta.url);
const { chromium } = (() => {
  try {
    return require('playwright');
  } catch {
    return require('playwright-core');
  }
})();
const nodeBin = process.env.MV_NODE ?? resolve(process.env.CARGO_TARGET_DIR ?? join(TREE, 'target'), 'debug/mv-node'), NODE_ID = 'cf'.repeat(32);
const shots = process.env.MV_SHOTS, query = process.env.MV_WEB_QUERY;
const children = [], errors = [];
process.on('exit', () => children.forEach((child) => child.kill()));
setTimeout(() => {
  console.error('The test took over ten minutes');
  process.exit(1);
}, 600_000).unref();

const check = (condition, message) => {
  if (!condition) throw new Error(message);
};

const freePort = () => new Promise((done, failed) => {
  const server = createServer();
  server.on('error', failed);
  server.listen(0, '127.0.0.1', () => {
    const { port } = server.address();
    server.close(() => done(port));
  });
});

async function startNode() {
  const port = await freePort(), child = spawn(nodeBin, ['--bind', `127.0.0.1:${port}`, '--id', NODE_ID, '--stats', '0'], { stdio: ['ignore', 'pipe', 'inherit'] });
  children.push(child);
  await new Promise((done, failed) => {
    createInterface({ input: child.stdout }).on('line', (line) => line.includes('listening') && done());
    child.on('error', failed);
    child.on('exit', (code) => failed(new Error(`the node exited with ${code} before it listened`)));
  });
  return `${NODE_ID}@ws://127.0.0.1:${port}`;
}

/** A dev server of its own, which watches no files. */
async function startWeb() {
  if (process.env.MV_WEB_URL) return { url: process.env.MV_WEB_URL, close: async () => {} };
  const { createServer: createVite } = await import('vite'), root = join(TREE, 'apps/web'), cacheDir = mkdtempSync(join(tmpdir(), 'mv-sculpts-test-'));
  const vite = await createVite({
    root, configFile: join(root, 'vite.config.ts'), cacheDir, logLevel: 'error',
    plugins: [{
      name: 'mv-test-alone',
      configResolved(config) { config.server.watch = null; },
      configureServer(server) { server.middlewares.use((request, _response, next) => (request.headers['user-agent'] === 'devhub' ? request.socket.destroy() : next())); },
    }],
    server: { port: await freePort(), strictPort: true },
  });
  await vite.listen();
  return { url: `http://127.0.0.1:${vite.config.server.port}/`, close: async () => {
    await vite.close();
    rmSync(cacheDir, { recursive: true, force: true });
  } };
}

async function open(browser, url, node, at, name, more = '') {
  const context = await browser.newContext({ viewport: { width: 1100, height: 800 } }), page = await context.newPage();
  page.on('pageerror', (error) => errors.push(`${name}: ${error.stack ?? error.message}`));
  page.on('console', (line) => { if (line.type() === 'error' || /WebGPU|WGSL|GLSL|THREE\./.test(line.text())) errors.push(`${name} said: ${line.text().slice(0, 1500)}`); });
  await page.goto(`${url}?node=${encodeURIComponent(node)}&at=${at}${query ? `&${query}` : ''}${more}`);
  await ready(page);
  return page;
}
const ready = (page) => page.waitForFunction(() => window.mv && !document.body.classList.contains('loading'), null, { timeout: 120_000 });

const shot = async (page, name) => {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: join(shots, `${name}.png`) });
};
/** Whether somebody whom this page sees wears a sculpted avatar, or whether nobody does. */
const wears = (page, some = true) => page.waitForFunction((some) => [...window.mv.entities.people.values()].some(({ avatar }) => avatar?.design?.sculpt) === some, some, { timeout: 30_000 });
/** Whether all that is worn near is painted. */
const painted = (page) => page.waitForFunction(() => window.mv.engine.sculpts.painting.idle && window.mv.engine.sculpts.count > 0, null, { timeout: 60_000 });

const CROWD = 40, plain = figure(24);
const file = process.env.MV_SCULPT ? readFileSync(process.env.MV_SCULPT) : packSculpt({ ...plain, paint: strokesOf(paint, groupNames(plain.parts)) });
const bytes = [...file], kept = unpackSculpt(file);
const node = await startNode(), web = await startWeb(), browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH, args: (process.env.CHROMIUM_ARGS ?? '').split(' ').filter(Boolean) });
let failed = false;
try {
  const [one, two] = await Promise.all([open(browser, web.url, node, '0,0', 'one'), open(browser, web.url, node, '0,-4', 'two')]);
  console.log(`drawn with ${await one.evaluate(() => window.mv.world.backend)}, a file of ${file.length} bytes`);

  // Somebody puts it on, while somebody else stands two and a half metres in front of where they will and has their frames counted.
  await two.waitForFunction(() => window.mv.entities.people.size === 1, null, { timeout: 30_000 });
  await two.evaluate(() => {
    let last = performance.now();
    const seen = window.seen = { frames: [], going: true }, frame = () => {
      const now = performance.now();
      seen.frames.push(now - last);
      last = now;
      if (seen.going) requestAnimationFrame(frame);
    };
    window.mv.player.distance = 0;
    window.mv.player.goTo(0, 4, 0);
    requestAnimationFrame(frame);
  });
  const begun = performance.now();
  const took = await one.evaluate(async (bytes) => {
    const { avatars } = window.mv.engine, begun = performance.now();
    await avatars.importFile(new File([Uint8Array.from(bytes)], 'avatar.sculpt'));
    const loaded = performance.now() - begun;
    avatars.wear(avatars.draft);
    return { loaded, triangles: avatars.worn.triangles, scale: avatars.worn.scale.x, error: avatars.error };
  }, bytes);
  console.log('worn', took);
  await wears(two);
  console.log(`the other sees it after ${Math.round(performance.now() - begun)} ms`);
  await two.waitForFunction(() => [...window.mv.entities.people.values()][0].avatar.figure && window.mv.engine.sculpts.painting.idle, null, { timeout: 30_000 });
  const longest = await two.evaluate(() => {
    window.seen.going = false;
    return window.seen.frames.sort((a, b) => b - a).slice(0, 6).map(Math.round);
  });
  console.log(`the longest frames while it came: ${longest.join(', ')} ms`);
  await painted(one);
  await wait(500);
  await shot(one, 'own');

  // The graphics card's picture is that of the page without one, or nearly.
  const same = await one.evaluate(async () => {
    const { avatars, sculpts } = window.mv.engine, { portrait, PORTRAIT_METRES: metres, PORTRAIT_TOP: top } = await import(performance.getEntriesByType('resource').map(({ name }) => name).find((name) => /AvatarPortrait\.ts/.test(name)));
    const size = 512, out = [];
    for (const yaw of [0, Math.PI / 2, Math.PI]) {
      const [drawn, plain] = [await sculpts.picture(avatars.worn, yaw, size, metres, top), portrait(avatars.worn, yaw, size, metres, top)].map((canvas) => ({ canvas, data: canvas.getContext('2d').getImageData(0, 0, size, size).data }));
      let [both, either, apart] = [0, 0, 0];
      for (let i = 0; i < drawn.data.length; i += 4) {
        const [a, b] = [drawn.data[i + 3] > 127, plain.data[i + 3] > 127];
        either += a || b;
        if (!a || !b) continue;
        both++;
        for (let k = 0; k < 3; k++) apart += Math.abs(drawn.data[i + k] - plain.data[i + k]) / 3;
      }
      out.push({ outline: both / either, apart: apart / both, drawn: drawn.canvas.toDataURL(), plain: plain.canvas.toDataURL() });
    }
    // The picture of all of them, as the tablet shows it, has some air over their head and under their feet.
    const rows = ((data) => Array.from({ length: size }, (_, y) => data.subarray(y * size * 4, (y + 1) * size * 4).some((n, i) => i % 4 === 3 && n > 127)))((await sculpts.picture(avatars.worn, 0, size)).getContext('2d').getImageData(0, 0, size, size).data);
    window.air = [rows.indexOf(true), size - 1 - rows.lastIndexOf(true)].map((n) => n / size);
    return out;
  });
  const air = await one.evaluate(() => window.air);
  check(air.every((part) => part > 0.01 && part < 0.12), `the picture of all of them has ${air.map((part) => (part * 100).toFixed(1)).join('% over them and ')}% under them`);
  for (const [i, { outline, apart, drawn, plain }] of same.entries()) {
    console.log(`view ${i}: outline ${(outline * 100).toFixed(1)}% the same, colours ${apart.toFixed(1)} of 255 apart`);
    if (shots) for (const [name, data] of [['drawn', drawn], ['plain', plain]]) writeFileSync(join(shots, `view-${i}-${name}.png`), Buffer.from(data.split(',')[1], 'base64'));
    check(outline > 0.93 && apart < 14, `view ${i} is not what it should be`);
  }

  /** One stands at `x`, `z` and looks at the other, who stands at 0, 4 and looks at them. */
  const stand = async (x, z) => {
    await one.evaluate(([x, z]) => { window.mv.player.goTo(x, z, Math.atan2(x, z - 4)); }, [x, z]);
    await two.evaluate(([x, z]) => { window.mv.player.goTo(0, 4, Math.atan2(-x, 4 - z)); window.mv.player.face(Math.atan2(-x, 4 - z), -0.18); }, [x, z]);
    await wait(700);
  };
  await stand(0, 1.8);
  await painted(two);
  await wait(300);
  await shot(two, 'other');
  const does = async (name, keys, after = 900) => {
    for (const key of keys) await one.keyboard.down(key);
    await wait(after);
    await shot(two, name);
    for (const key of keys) await one.keyboard.up(key);
    await wait(400);
  };
  await stand(-2, 0);
  await does('walking', ['d']);
  await stand(-4, -1);
  await does('running', ['d', 'Shift']);
  await stand(0, 1);
  await does('crouched', ['c']);
  await does('jumping', [' '], 350);
  await one.keyboard.press('f');
  await wait(1200);
  await shot(two, 'riding');
  await one.keyboard.press('f');
  await wait(900);

  // Far off they are a small picture, and from their mesh again once they are back.
  const drawn = () => two.evaluate(() => {
    const [{ avatar }] = window.mv.entities.people.values();
    return { sprite: avatar.sprite, figure: !!avatar.figure, spot: avatar.design.sculpt.spot.toArray(), near: window.mv.engine.sculpts.count };
  });
  await stand(0, -30);
  await shot(two, 'far');
  const far = await drawn();
  check(far.sprite && !far.figure && !far.near, `30 m off they are ${JSON.stringify(far)}`);
  await stand(0, 1);
  const back = await drawn();
  check(!back.sprite && back.figure && back.near === 1 && back.spot[3] >= 0, `back again they are ${JSON.stringify(back)}`);

  // The next time they come they wear it, for the others too, and for somebody who comes later. Once they take it off nobody sees it.
  await one.reload();
  await wears(two, false);
  await ready(one);
  await one.waitForFunction(() => window.mv.engine.avatars.worn?.sculpt && window.mv.player.avatar.figure, null, { timeout: 30_000 });
  const three = await open(browser, web.url, node, '2,-5', 'three');
  await Promise.all([wears(two), wears(three)]);
  await one.evaluate(() => window.mv.engine.avatars.wear());
  await Promise.all([wears(two, false), wears(three, false)]);
  await three.close();

  // A crowd where nobody wears the same.
  await one.close();
  await two.close();
  const many = Array.from({ length: CROWD }, (_, i) => [...packSculpt({ ...kept, parts: kept.parts.map((part, k) => ({ ...part, dye: k % 3 ? part.dye : (Math.imul(i * 97 + k + 1, 0x9e3779b1) >>> 8) & 0xffffff })) })]);
  const crowd = await open(browser, web.url, node, '0,0', 'crowd', `&crowd=${CROWD}&crowdavatars=near`);
  const all = await crowd.evaluate(async (many) => {
    const { sculpts } = window.mv.engine, begun = performance.now(), took = [], people = [...window.mv.entities.people.values()];
    for (const [i, bytes] of many.entries()) {
      const at = performance.now();
      people[i].avatar.wear(await sculpts.load(Uint8Array.from(bytes)));
      took.push(performance.now() - at);
    }
    return { people: people.length, whole: performance.now() - begun, longest: Math.max(...took) };
  }, many);
  await painted(crowd);
  await wait(4000);
  await painted(crowd);
  await shot(crowd, 'crowd');
  const calm = await crowd.evaluate(async () => {
    const { sculpts } = window.mv.engine, before = sculpts.painting.painted;
    await new Promise((done) => setTimeout(done, 8000));
    return sculpts.painting.painted - before;
  });
  console.log(`painted again in eight seconds of a crowd that stays: ${calm}`);
  const settled = await crowd.evaluate(() => ({ near: window.mv.engine.sculpts.count, reach: window.mv.engine.sculpts.reach, painted: window.mv.engine.sculpts.painting.painted, stats: document.getElementById('avatar-bench')?.innerText.slice(0, 110) }));
  console.log('crowd', all, settled);
  check(settled.near <= 24, `${settled.near} are drawn from their mesh`);
  check(calm <= 6, 'the crowd is painted over and over');
  check(errors.length === 0, 'a page complained');
  for (const line of errors) console.log(line);
} catch (error) {
  failed = true;
  console.error(error);
  for (const line of errors) console.error(line);
}
await browser.close();
await web.close();
children.forEach((child) => child.kill());
process.exit(failed ? 1 : 0);
