// Looks at a program through the wall: opens the runtime check page (runtime-check.html, see
// src/runtime-check.ts) in a headless browser with a GPU, waits until the program's interior is ready,
// steps in, takes one picture from each view, and prints what an author needs to know: the state, how
// long it took to get ready, every line the page reported, every line the page and the program
// logged, and how long frames take. The start of the design's `mv host look`.
//
// It looks at the INSIDE of a block's program. The folder is read here, from disk: its block.json says
// which files are the program and how large its box is, and those files are handed to the page, which
// runs them behind the wall and reads nothing of the program through the dev server. So the folder
// may lie anywhere.
//
//   NODE_PATH=<where playwright is> node apps/web/scripts/look.mjs <program> [--view name ...] [--eye x,y,z,yaw,pitch[,fov]]
//       [--out dir] [--webgl] [--scale 2] [--size x,y,z] [--serve | --url http://127.0.0.1:7701/] [--page runtime-check.html] [--wait seconds]
//
//   <program>   a folder with a block.json: its name under dev/blocks, e.g. street, or a path to it
//   --view      a view of the program by name, as often as wanted. Without --view and --eye: every view
//               the check page knows for the program, or where the page starts if it knows none
//   --eye       a place of your own in the box's frame: metres, then degrees (yaw to the left of -Z, pitch up)
//   --out       where the pictures go, <view>.png each   [a new folder under the system's temporary one]
//   --webgl     draw with WebGL 2
//   --scale     device pixels to a CSS pixel; the picture is 1280 x 720 CSS pixels   [1]
//   --size      the block's box in metres, if not the one the folder's block.json says
//   --serve     start a dev server of this tree for the pictures alone, on a free port of 127.0.0.1, and end
//               it afterwards: for a machine where no world runs
//   --url       the dev server that serves apps/web, if one runs already   [the dev world's, http://127.0.0.1:7701/]
//   --wait      how long to wait for the interior to be ready, in seconds   [120]
//
// Without --serve it starts no server: the page comes from a dev server that already runs. Nothing else
// is asked of any network. Exits 0 if the interior got ready and every picture was taken, 1 otherwise.
//
// Environment: NODE_PATH must lead to a `playwright` package if Node cannot find one from here;
// CHROMIUM_ARGS adds Chromium flags, space separated.
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const args = process.argv.slice(2);
/** Every value given for an option that takes one. */
const values = (name) => args.flatMap((arg, i) => (arg === name && args[i + 1] !== undefined ? [args[i + 1]] : []));
const TAKING = ['--view', '--eye', '--out', '--scale', '--size', '--url', '--page', '--wait'];
const asked = args.find((arg, i) => !arg.startsWith('--') && !TAKING.includes(args[i - 1]));
if (!asked) {
  console.error('usage: node look.mjs <program> [--view name ...] [--eye x,y,z,yaw,pitch] [--out dir] [--webgl] [--scale 2] [--size x,y,z] [--serve | --url http://127.0.0.1:7701/]');
  process.exit(1);
}

/**
 * Reads a block folder as the contract says (engine/program.d.ts): block.json's `size` is needed,
 * `main` is "main.js" if left out, `files` is the main file alone if left out and must hold it, and no
 * other member is known. Every file named is a plain file inside the folder: a link is not followed.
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
  const { size, main = 'main.js', files = [main], ...unknown } = json;
  const wrong = Object.keys(unknown).map((key) => `block.json: "${key}" is not a member a block.json has, which are size, main and files`);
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

// A name is a folder under dev/blocks of this repository; anything else is a path.
const named = join(dirname(fileURLToPath(import.meta.url)), '../../../dev/blocks', asked);
const folder = !/[\\/]/.test(asked) && existsSync(join(named, 'block.json')) ? named : resolve(asked);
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
const out = values('--out')[0] ? resolve(values('--out')[0]) : mkdtempSync(join(tmpdir(), `mv-look-${program}-`));
mkdirSync(out, { recursive: true });

let chromium;
try {
  ({ chromium } = createRequire(import.meta.url)('playwright'));
} catch (error) {
  if (error.code !== 'MODULE_NOT_FOUND') throw error;
  console.error('no pictures: the package playwright, which drives the browser, is not found from here (NODE_PATH can say where it is), so look at the block in the live world instead, by walking up to it in the page while its host runs.');
  process.exit(1);
}
const thousands = (n) => Math.round(n).toLocaleString('en-US');
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

/** Starts a dev server of this tree on a port the system picks, with a cache of its own, so that it shares nothing with one that runs beside it. */
async function serve() {
  const { createServer } = await import('vite');
  const root = join(dirname(fileURLToPath(import.meta.url)), '..');
  const cacheDir = mkdtempSync(join(tmpdir(), 'mv-look-cache-'));
  const vite = await createServer({ root, configFile: join(root, 'vite.config.ts'), cacheDir, logLevel: 'error', server: { port: 0 } });
  await vite.listen();
  const close = async () => {
    await vite.close();
    rmSync(cacheDir, { recursive: true, force: true });
  };
  return { url: `http://127.0.0.1:${vite.httpServer.address().port}/`, close };
}

const served = args.includes('--serve') ? await serve() : undefined;
const base = served?.url ?? values('--url')[0] ?? 'http://127.0.0.1:7701/';
let browser;
let ok = true;
try {
  browser = await chromium.launch({
    args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-angle=vulkan', '--ignore-gpu-blocklist', '--autoplay-policy=no-user-gesture-required', ...(process.env.CHROMIUM_ARGS?.split(' ').filter(Boolean) ?? [])],
  });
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

  const query = new URLSearchParams({ program });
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
  if (state === 'ready' || state === 'entered') console.log(`state: ${state}, ready to draw after ${thousands(first.readyMs)} ms`);
  else {
    ok = false;
    console.log(state === null ? 'FAILED: the check page did not load (see the lines below)' : state === 'starting' ? `FAILED: not ready after ${waitMs / 1000} s` : `FAILED: ${state}`);
  }

  if (ok) {
    await page.evaluate(() => (document.getElementById('say').style.visibility = 'hidden'));
    const known = await page.evaluate(() => Object.keys(window.check.views));
    const eyes = values('--eye');
    const wanted = values('--view').length || eyes.length ? values('--view') : known.length ? known : [null];
    const shots = [...wanted.map((view) => ({ view })), ...eyes.map((eye, i) => ({ view: `eye-${i + 1}`, eye: eye.split(',').map(Number) }))];
    for (const { view, eye } of shots) {
      const placed = await page.evaluate(([name, at]) => {
        if (at) window.check.setEye(...at);
        else if (name !== null && !window.check.setView(name)) return false;
        return true;
      }, [view, eye ?? null]);
      if (!placed) {
        ok = false;
        console.log(`view ${view}: the check page knows no such view of ${program} (it knows ${known.join(', ') || 'none'})`);
        continue;
      }
      // Inside and drawn some frames over: shadows, the mirror and the glow each take a frame or two to settle.
      const entered = await page.waitForFunction(() => window.check.state === 'entered', null, { timeout: 10_000 }).then(() => true, () => false);
      const from = await page.evaluate(() => window.check.stats().frames);
      await page.waitForFunction((n) => window.check.stats().frames >= n + 20, from, { timeout: 15_000 }).catch(() => {});
      await sleep(200);
      const path = join(out, `${view ?? 'start'}.png`);
      await page.screenshot({ path });
      console.log(`view ${view ?? 'start'}: ${path}${entered ? '' : `   (NOT inside: ${await page.evaluate(() => window.check.state)})`}`);
      if (!entered) ok = false;
    }
  }

  const last = await page.evaluate(() => (window.check ? { stats: window.check.stats(), reports: window.check.reports, state: window.check.state } : null)).catch(() => null);
  if (last) {
    const { frameMs, drawMs, drawCalls, triangles, pixelRatio } = last.stats;
    if (last.state !== state) console.log(`state: ${last.state}`);
    if (last.state === 'failed') ok = false;
    console.log(`frames: ${frameMs.median} ms from one to the next (worst ${frameMs.worst}), of which the page's own work ${drawMs.median} ms (worst ${drawMs.worst}); ${thousands(drawCalls)} draw calls, ${thousands(triangles)} triangles, ${pixelRatio} device pixels to one`);
    for (const [ms, text] of last.reports) console.log(`report ${thousands(ms).padStart(7)} ms: ${text}`);
  }
  for (const [ms, type, text] of lines) console.log(`${type === 'log' || type === 'info' || type === 'debug' ? 'log' : type} ${thousands(ms).padStart(7)} ms: ${text}`);
} finally {
  await browser?.close();
  await served?.close();
}
process.exit(ok ? 0 : 1);
