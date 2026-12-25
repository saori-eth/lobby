// Looks at a block as a visitor sees it, from the street and from inside: opens the runtime check page
// (runtime-check.html, see src/runtime-check.ts) in a headless browser with a GPU, has the program's
// `outside` drawn and its interior made, takes the pictures, and prints what an author needs to know: what
// became of the outside, how long the inside took to get ready, every line the page reported, every line
// the page and the program logged, and how long frames take.
//
// The program runs in the sandbox as in the world, and the street is the world's own stage. The folder is
// read here, from disk: its block.json says which files are the program and how large its box is, and those
// files are handed to the page, which reads nothing of the program through the dev server. So the folder
// may lie anywhere.
//
//   node apps/web/scripts/look.mjs <program> [--view name ...] [--eye x,y,z,yaw,pitch[,fov] ...]
//       [--out dir] [--webgl] [--scale 2] [--size x,y,z] [--url http://127.0.0.1:7701/] [--page runtime-check.html] [--wait seconds]
//       [--settle seconds] [--walk metres-a-second]
//
//   <program>   a folder with a block.json: its name under blocks/ at the top of the checkout (the author's own),
//               else under dev/blocks, e.g. starter, or a path to it
//   --view      a view by name, as often as wanted: one of the nine below, or one the check page knows for the program
//   --eye       a place of your own in the box's frame: metres, then degrees (yaw to the left of -Z, pitch up). It
//               may lie outside the box, and then the picture is of the street
//   --out       where the pictures go, <view>.png each   [a new folder under the system's temporary one]
//   --webgl     draw with WebGL 2
//   --scale     device pixels to a CSS pixel; the picture is 1280 x 720 CSS pixels   [1]
//   --size      the block's box in metres, if not the one the folder's block.json says
//   --url       a dev server that serves apps/web and runs already   [one of this tree is started for the
//               pictures alone, on a free port of 127.0.0.1, and ended afterwards; --serve says the same]
//   --wait      how long to wait for the interior to be ready, in seconds   [120]
//   --settle    how long to keep drawing at each view before its picture, in seconds, so that what the program
//               starts moving in frame (spray, particles, a simulation) is under way. It waits for that time and
//               for at least 10 of the page's frames a second over it   [0: some 20 frames and 0.2 s more, about half
//               a second]
//   --walk      at each view inside the box, after --settle, walk the eye ahead at this pace (1.4 is a person's
//               walk) for up to two seconds, as far as the box allows, and back to its place, looking ahead all
//               the while; the picture is taken as it arrives. Without it the eye stands still, so the program's
//               f.me.velocity is 0 and what it does when a visitor walks (footsteps, a wake, a door) never shows
//
// Without --view and --eye it takes nine pictures and puts them on one sheet, sheet.png:
//
//   street-north, -east, -south, -west   that side of the block, from where a standing person has all of it before them
//   street-above                         the block from above its south-east corner
//   inside-north, -east, -south, -west   the inside, from just within the middle of that wall, looking at the middle
//
// North is -z, east is +x, south is +z and west is -x.
//
// Exits 0 if the outside and the inside, as far as the program has them, were made and every picture was
// taken, 1 otherwise.
//
// Environment: CHROMIUM_ARGS adds Chromium flags, space separated.
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const args = process.argv.slice(2);
/** Every value given for an option that takes one. */
const values = (name) => args.flatMap((arg, i) => (arg === name && args[i + 1] !== undefined ? [args[i + 1]] : []));
const TAKING = ['--view', '--eye', '--out', '--scale', '--size', '--url', '--page', '--wait', '--settle', '--walk'];
const asked = args.find((arg, i) => !arg.startsWith('--') && !TAKING.includes(args[i - 1]));
if (!asked) {
  console.error('usage: node look.mjs <program> [--view name ...] [--eye x,y,z,yaw,pitch] [--out dir] [--webgl] [--scale 2] [--size x,y,z] [--url http://127.0.0.1:7701/] [--settle seconds] [--walk metres-a-second]');
  process.exit(1);
}

/**
 * Reads a block folder as the contract says (packages/engine/program.d.ts): block.json's `size` is needed,
 * `main` is "main.js" if left out, `files` is the main file alone if left out and must hold it, and no
 * member but those, `api` and `sleeps` is known. Every file named is a plain file inside the folder: a link is not followed.
 * Returns what the check page takes as `window.mvProgram`, each file's bytes in base64. Throws with one
 * line for each thing that is wrong.
 */
function readFolder(dir) {
  let json;
  try {
    json = JSON.parse(readFileSync(join(dir, 'block.json'), 'utf8'));
  } catch (error) {
    throw new Error(`block.json: ${error.code === 'ENOENT' ? 'there is none in the folder' : error.message}`);
  }
  if (json === null || typeof json !== 'object' || Array.isArray(json)) throw new Error('block.json: it must hold one object');
  const { size, main = 'main.js', files = [main], api, sleeps, ...unknown } = json;
  const wrong = Object.keys(unknown).map((key) => `block.json: "${key}" is not a member a block.json has, which are size, main, files, api and sleeps`);
  if (sleeps !== undefined && typeof sleeps !== 'boolean') wrong.push('block.json: "sleeps" must be true or false');
  if (api !== undefined && !(Number.isInteger(api) && api >= 1)) wrong.push('block.json: "api" must be a whole number from 1');
  if (!(Array.isArray(size) && size.length === 3 && size.every((side) => Number.isInteger(side) && side >= 1))) wrong.push('block.json: "size" must be [x, y, z] in whole metres');
  if (typeof main !== 'string' || !Array.isArray(files) || !files.includes(main)) wrong.push('block.json: "files" must be a list of paths that holds the main file');
  const read = [];
  for (const path of Array.isArray(files) ? files : []) {
    if (typeof path !== 'string' || path === '' || /[\\:]/.test(path) || path.split('/').some((part) => part === '' || part === '.' || part === '..')) {
      wrong.push(`block.json: ${JSON.stringify(path)} is not a path inside the folder`);
      continue;
    }
    // Every part of the path is looked at without following it, so a link is found wherever it stands.
    let at = dir;
    const parts = path.split('/');
    const bad = parts.find((part) => {
      at = join(at, part);
      return !existsSync(at) || lstatSync(at).isSymbolicLink();
    });
    if (bad !== undefined) wrong.push(existsSync(at) ? `${path}: it is a link or lies behind one, and a link is not followed. Put a copy in its place` : `${path}: there is no such file in the folder`);
    else if (!lstatSync(at).isFile()) wrong.push(`${path}: it is not a plain file`);
    else read.push([path, readFileSync(at).toString('base64')]);
  }
  if (wrong.length) throw new Error(wrong.join('\n'));
  return { size, main, files: read };
}

// A name is a folder under blocks/ of this checkout, else under dev/blocks; anything else is a path.
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../../..');
const named = /[\\/]/.test(asked) ? undefined : [join(ROOT, 'blocks', asked), join(ROOT, 'dev/blocks', asked)].find((at) => existsSync(join(at, 'block.json')));
const folder = named ?? resolve(asked);
const program = basename(folder);
let given;
try {
  given = readFolder(folder);
} catch (error) {
  console.log(`FAILED: ${folder} is not a block folder that can be read`);
  for (const line of error.message.split('\n')) console.log(`  ${line}`);
  process.exit(1);
}
const scale = Number(values('--scale')[0] ?? 1);
const waitMs = Number(values('--wait')[0] ?? 120) * 1000;
const settleMs = Number(values('--settle')[0] ?? 0) * 1000;
const walkSpeed = Number(values('--walk')[0] ?? 0);
if (!(walkSpeed >= 0 && walkSpeed <= 10)) {
  console.error('--walk: a pace in metres a second from 0 to 10, such as 1.4');
  process.exit(1);
}
/** The longest a walk away from a view lasts, in seconds: as long again back. */
const WALK_SECONDS = 2;
/** How near a wall a walk comes, in metres: the page steps out of the box when the eye leaves it. */
const WALL = 0.3;
if (!(settleMs >= 0 && settleMs <= 600_000)) {
  console.error('--settle: a number of seconds from 0 to 600');
  process.exit(1);
}
const out = values('--out')[0] ? resolve(values('--out')[0]) : mkdtempSync(join(tmpdir(), `mv-look-${program}-`));
mkdirSync(out, { recursive: true });

/** Where a Chromium may be that neither Playwright nor its channels find. */
const ELSEWHERE = ['/usr/bin/chromium', '/usr/bin/chromium-browser', '/snap/bin/chromium'];

/** Opens the first browser that is there: Playwright's own Chromium, Chrome, Edge, or the system's Chromium. Undefined if none is. */
async function open() {
  const args = ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-angle=vulkan', '--ignore-gpu-blocklist', '--autoplay-policy=no-user-gesture-required', ...(process.env.CHROMIUM_ARGS?.split(' ').filter(Boolean) ?? [])];
  const which = [{}, { channel: 'chrome' }, { channel: 'msedge' }, ...ELSEWHERE.filter(existsSync).map((executablePath) => ({ executablePath }))];
  for (const one of which) {
    try {
      return await chromium.launch({ ...one, args });
    } catch (error) {
      // Anything but a browser that is not there is a fault to be seen.
      if (!/Executable doesn't exist|is not found at/.test(error.message)) throw error;
    }
  }
  return undefined;
}

/** The sides of a block, each with the way from the middle to it along x and z, and the yaw of somebody who looks from it at the middle. */
const SIDES = { north: [0, -1, 180], east: [1, 0, 90], south: [0, 1, 0], west: [-1, 0, -90] };
const HEAD = 1.6;
const FOV = 60;
const ASPECT = 1280 / 720;

/** The nine standard views of a box, by name, as places for `--eye`. */
function standard([x, y, z]) {
  const degrees = (radians) => (radians * 180) / Math.PI;
  const views = {};
  for (const [side, [dx, dz, yaw]] of Object.entries(SIDES)) {
    const [wide, deep] = dx ? [z, x] : [x, z];
    // Step back until the whole side fits, with a little around it.
    const low = (away) => Math.atan(HEAD / away);
    const high = (away) => Math.atan((y - HEAD) / away);
    let away = 3;
    while (degrees(low(away) + high(away)) > FOV * 0.85 || wide / 2 / away > Math.tan((FOV * Math.PI) / 360) * ASPECT * 0.85) away += 0.5;
    const far = deep / 2 + away;
    views[`street-${side}`] = [dx * far, HEAD, dz * far, yaw, degrees(high(away) - low(away)) / 2, FOV];
    const near = deep / 2 - Math.min(0.5, deep / 4);
    views[`inside-${side}`] = [dx * near, Math.min(HEAD, y * 0.8), dz * near, yaw, 0, 70];
  }
  const far = (Math.hypot(x, y, z) / 2) * 2.1;
  views['street-above'] = [far * 0.5, y / 2 + far * 0.71, far * 0.5, 45, -45, FOV];
  return Object.fromEntries(Object.entries(views).sort(([a], [b]) => a.startsWith('inside') - b.startsWith('inside')));
}

const thousands = (n) => Math.round(n).toLocaleString('en-US');
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

/** Starts a dev server of this tree on a port the system picks, with a cache of its own, so that it shares nothing with one that runs beside it. */
async function serve() {
  const { createServer } = await import('vite');
  const root = join(dirname(fileURLToPath(import.meta.url)), '..');
  const cacheDir = mkdtempSync(join(tmpdir(), 'mv-look-cache-'));
  const vite = await createServer({ root, configFile: join(root, 'vite.config.ts'), cacheDir, logLevel: 'error', server: { port: 0, forwardConsole: false } });
  await vite.listen();
  const close = async () => {
    await vite.close();
    rmSync(cacheDir, { recursive: true, force: true });
  };
  return { url: `http://127.0.0.1:${vite.httpServer.address().port}/`, close };
}

const browser = await open();
if (!browser) {
  console.error('no pictures: there is no Chrome, Edge or Chromium here. From the top of the repository, this fetches one into ~/.cache, some 200 MB:');
  console.error('  pnpm --dir apps/web exec playwright-core install chromium');
  process.exit(1);
}
const served = values('--url')[0] ? undefined : await serve();
const base = served?.url ?? values('--url')[0];
let ok = true;
try {
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: scale })).newPage();
  // The folder's files, there before the page's own code runs.
  await page.addInitScript((handed) => {
    window.mvProgram = handed;
  }, given);
  console.log(`folder: ${folder}, ${given.files.length} file${given.files.length === 1 ? '' : 's'} as its block.json names them`);
  // Every line of the page's console, with when it came: the program's own logs arrive here as the page prints them.
  const began = Date.now();
  const lines = [];
  page.on('console', (message) => lines.push([Date.now() - began, message.type(), message.text()]));
  page.on('pageerror', (error) => lines.push([Date.now() - began, 'pageerror', error.message]));
  page.on('requestfailed', (request) => lines.push([Date.now() - began, 'request failed', `${request.url()} ${request.failure()?.errorText ?? ''}`]));

  const query = new URLSearchParams({ program, street: '' });
  if (args.includes('--webgl')) query.set('webgl', '');
  if (values('--size')[0]) query.set('size', values('--size')[0]);
  await page.goto(`${base}${values('--page')[0] ?? 'runtime-check.html'}?${query}`);

  // Ready, failed, or never there at all (the page itself did not load). Asked again and again, and not
  // waited for in the page: a dev server reloads the page when a file of it is saved meanwhile.
  let state = null;
  for (const until = Date.now() + waitMs; Date.now() < until; await sleep(100)) {
    state = await page.evaluate(() => window.check?.state ?? null).catch(() => null);
    if (state !== null && state !== 'starting') break;
  }
  const first = await page.evaluate(() => window.check?.stats() ?? null).catch(() => null);
  if (first) console.log(`program: ${first.program} in ${first.size.join(' x ')} m, ${first.backend}`);
  // What came of the two halves. A block may have one of them alone, so that is no fault.
  const halves = await page.evaluate(() => ({ outside: window.check?.outside ?? null, empty: window.check?.empty ?? false })).catch(() => null);
  const { outside } = halves ?? {};
  if (outside?.state === 'drawn') console.log(`outside: ok, ${outside.shape}`);
  else if (outside?.state === 'none') console.log('outside: none, the main file exports no function outside: from the street the block is an empty box');
  else if (outside) {
    ok = false;
    console.log(`outside: ${outside.state.toUpperCase()}, ${outside.why}`);
  }
  const inside = state === 'ready' || state === 'entered';
  if (inside) console.log(`inside: ok, ready to draw after ${thousands(first.readyMs)} ms`);
  else if (halves?.empty) console.log('inside: none, the main file exports no function init');
  else {
    ok = false;
    console.log(state === null ? 'FAILED: the check page did not load (see the lines below)' : state === 'starting' ? `inside: FAILED, not ready after ${waitMs / 1000} s` : `inside: FAILED, ${await page.evaluate(() => window.check.reports.at(-1)?.[1].replace(/^failed: (Error: )?/, ''))}`);
  }

  if (first) {
    await page.evaluate(() => (document.getElementById('say').style.visibility = 'hidden'));
    const known = await page.evaluate(() => Object.keys(window.check.views));
    const nine = standard(first.size);
    const eyes = values('--eye');
    const all = values('--view').length === 0 && eyes.length === 0;
    const shots = [...(all ? Object.keys(nine) : values('--view')).map((view) => ({ view, eye: nine[view] })), ...eyes.map((eye, i) => ({ view: `eye-${i + 1}`, eye: eye.split(',').map(Number) }))];
    const [x, y, z] = first.size;
    const sheet = [];
    for (const { view, eye } of shots) {
      // Where the picture is of: the page steps in by itself when the eye is within the box.
      const within = !eye || (Math.abs(eye[0]) < x / 2 && eye[1] >= 0 && eye[1] < y && Math.abs(eye[2]) < z / 2);
      if (within && !inside) continue;
      const placed = await page.evaluate(([name, at]) => (at ? (window.check.setEye(...at), true) : window.check.setView(name)), [view, eye ?? null]);
      if (!placed) {
        ok = false;
        console.log(`view ${view}: there is no such view of ${program} (there are ${[...Object.keys(nine), ...known].join(', ')})`);
        continue;
      }
      // There and drawn some frames over: shadows, the mirror and the glow each take a frame or two to settle.
      const there = await page.waitForFunction((want) => (window.check.state === 'entered') === want, within, { timeout: 10_000 }).then(() => true, () => false);
      const from = await page.evaluate(() => window.check.stats().frames);
      await page.waitForFunction((n) => window.check.stats().frames >= n + 20, from, { timeout: 15_000 }).catch(() => {});
      // The street's light comes from workers, near the eye first, and is let in over a moment.
      if (!within) {
        await page.waitForFunction(() => window.check.lit !== false, null, { timeout: 30_000 }).catch(() => {});
        await sleep(1000);
      }
      // Then as long as asked, in the page's own time and with frames drawn all along, for a timer alone
      // would also run on while the page draws nothing.
      let settled = '';
      if (settleMs > 0) {
        const start = await page.evaluate(() => ({ at: performance.now(), frames: window.check.stats().frames })).catch(() => null);
        const done = start && (await page.waitForFunction(([begun, ms]) => performance.now() - begun.at >= ms && window.check.stats().frames >= begun.frames + ms / 100, [start, settleMs], { timeout: settleMs + 15_000 }).then(() => true, () => false));
        const end = start && (await page.evaluate(() => ({ at: performance.now(), frames: window.check.stats().frames })).catch(() => null));
        settled = end ? `   (settled ${((end.at - start.at) / 1000).toFixed(1)} s over ${thousands(end.frames - start.frames)} frames${done ? '' : ', fewer than asked'})` : '   (NOT settled: the page went away)';
      }
      // Walked ahead and back, as a visitor walks: the program sees the feet move all the way.
      let walked = '';
      if (walkSpeed > 0 && within && there) {
        const e = await page.evaluate(() => window.check.stats().eye).catch(() => null);
        const ahead = [-Math.sin(e?.yaw ?? 0), -Math.cos(e?.yaw ?? 0)];
        /** How far the eye may go along `f` from `p` and stay WALL within the walls at +-half. */
        const room = (p, f, half) => (f > 1e-6 ? (half - WALL - p) / f : f < -1e-6 ? (-half + WALL - p) / f : Infinity);
        const far = e ? Math.max(0, Math.min(walkSpeed * WALK_SECONDS, room(e.x, ahead[0], x / 2), room(e.z, ahead[1], z / 2))) : 0;
        if (far < 0.5) walked = '   (NOT walked: no room ahead)';
        else {
          const timeout = (far / walkSpeed) * 1000 + 15_000;
          const go = async (to) => {
            await page.evaluate(([gx, gz, speed]) => window.check.walkTo(gx, gz, speed), [...to, walkSpeed]);
            return page.waitForFunction(() => !window.check.walking, null, { timeout, polling: 'raf' }).then(() => true, () => false);
          };
          const went = (await go([e.x + ahead[0] * far, e.z + ahead[1] * far])) && (await go([e.x, e.z]));
          walked = went ? `   (walked ${far.toFixed(1)} m ahead and back at ${walkSpeed} m/s)` : '   (NOT walked: the eye did not arrive)';
        }
      }
      await sleep(walked && !walked.includes('NOT') ? 0 : 200);
      const path = join(out, `${view}.png`);
      const png = await page.screenshot({ path });
      sheet.push([view, png.toString('base64')]);
      console.log(`view ${view}: ${path}${settled}${walked}${there ? '' : `   (NOT ${within ? 'inside' : 'outside'}: ${await page.evaluate(() => window.check.state)})`}`);
      if (!there) ok = false;
    }
    if (all) {
      const path = join(out, 'sheet.png');
      const paper = await browser.newPage({ viewport: { width: 1920, height: 100 } });
      await paper.setContent(`<style>body{margin:0;background:#111;color:#eee;font:20px sans-serif;display:grid;grid-template-columns:repeat(3,1fr);gap:4px}figure{margin:0}img{width:100%;display:block}</style>${sheet.map(([view, png]) => `<figure>${view}<img src="data:image/png;base64,${png}"></figure>`).join('')}`);
      await paper.screenshot({ path, fullPage: true });
      console.log(`SHEET: ${path}   (all of the above in one picture: look at this first)`);
    }
  }

  const last = await page.evaluate(() => (window.check ? { stats: window.check.stats(), reports: window.check.reports, state: window.check.state } : null)).catch(() => null);
  if (last) {
    const { frameMs, drawMs, drawCalls, triangles, pixelRatio } = last.stats;
    if (inside && last.state === 'failed') {
      ok = false;
      console.log('inside: FAILED while it ran (see the lines below)');
    }
    console.log(`frames: ${frameMs.median} ms from one to the next (worst ${frameMs.worst}), of which the page's own work ${drawMs.median} ms (worst ${drawMs.worst}); ${thousands(drawCalls)} draw calls, ${thousands(triangles)} triangles, ${pixelRatio} device pixels to one`);
    for (const [ms, text] of last.reports) console.log(`report ${thousands(ms).padStart(7)} ms: ${text}`);
  }
  for (const [ms, type, text] of lines) console.log(`${type === 'log' || type === 'info' || type === 'debug' ? 'log' : type} ${thousands(ms).padStart(7)} ms: ${text}`);
} finally {
  await browser.close();
  await served?.close();
}
process.exit(ok ? 0 : 1);
