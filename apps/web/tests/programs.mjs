// Checks what the page makes of a block's program, with no node and no host: the world's own systems
// (packages/engine/systems/ClientContent.ts, ClientPrograms.ts, ClientOutsides.ts, ClientInteriors.ts and the panel) and the cache of
// outsides (packages/engine/extras/block/OutsideCache.ts), with the REAL sandbox behind them, on a page whose network is
// played by this test (tests/programs.html, see tests/programs-page.ts). The program is the tests' sample block
// (packages/engine/tests/blocks/sample), or a small one written here.
//
// Cases:
//   first     A block is listed and visited and its files arrive, the last one late. Nothing is started
//             before the program is whole. Then one sandboxed frame is made, the block's outside is set
//             as one mesh of 1071 vertices and 800 triangles, the frame is gone again, and the panel says so.
//   again     The visit ends and the checked mesh stays. A second visit is served from the cache, and so is one
//             after the page was loaded anew: no sandboxed frame is made either time.
//   version   The host names a new version while the block is visited. In every picture until the new
//             mesh is placed the old one is still drawn, and then the new one is. Its sandbox is
//             started no sooner after the first than one host's sandboxes are apart. A version whose
//             outside fails takes the mesh away.
//   refused   An outside that reaches out of its box: the block stays its plain box, the panel says
//             `outside refused`, and the next visit does not run it again.
//   failed    An outside that throws: likewise, `outside failed`.
//   clock     An outside that never returns is ended by the page's clock, which is the page's finding
//             and not the program's. Nothing is started for that version at the next visit, nor for
//             another version of that host, until a while has passed; then it is run once more, and
//             after that the while is longer. Another host's block is run meanwhile.
//   same      Where the browser has WebGPU: a program that notes whether its `outside` ran before its
//             `init` finds the same at the first visit, whose outside was run alone before the visitor
//             came to the door, and at one that is drawn from the cache, so it cannot tell whether this
//             browser has drawn its version before.
//   hidden    A program that is whole while the page is not looked at is not started until it is.
//   box       The node lists the block with another box than the program's: nothing of it is drawn.
//             With the program's box again, it is drawn from the cache.
//   safemode  With `?safemode` nothing runs: no frame, no worker, no mesh, and the panel says why.
//   full      A store that takes nothing (every write fails as a full disk does), one the browser
//             refuses to open, and one that never answers: the outside is made and drawn all the same,
//             the page throws nothing, and what could not be kept is made again after a reload.
//   bounds    A store that keeps two outsides is handed three: the one used longest ago is out.
//   share     One host that names version after version pushes out its own older versions and not
//             what is kept of another host's block.
//   age       An outside that was not used for longer than the store keeps one is made again.
//   forget    With `?forget` what the browser kept is gone, and the outside is made again.
//   cut       A mesh that is handed to ClientOutsides for a block with a narrower box: nothing of it is
//             drawn beyond the box. A picture of the part that is cut off is the same with the mesh
//             and without it.
//   instances Two previews share one draw. Pixels and picks stop at each claim.
//   inside    Where the browser has WebGPU: a program with an outside and an inside, visited from six
//             metres away, has its outside made alone and no inside, until the visitor stands at its
//             door; where they stand at the door already, it is started once for both; a new version
//             ends the old interior, also when nothing is started in its place, and one sandbox is left;
//             a visit that comes back within the time an interior is kept starts nothing; with another
//             box no sandbox is left. The sample, which has no inside, leaves no sandbox, and that it
//             has none is remembered.
//   closed    Where the browser has WebGPU: what the page says of a block that lets nobody in, from the
//             moment it is listed: loading, and how far; full; refused by the node; of content that is
//             refused; of a program that fails, is for another box, or takes too long here. It is open
//             once the inside is ready, if the program has none, and if the host says that nothing is in
//             it. With WebGL 2 and with `?safemode` it is open from the start. The visitor stands at the
//             block's door throughout.
//
//   NODE_PATH=/path/to/node_modules node apps/web/tests/programs.mjs [case ...]
//
// Environment: MV_WEB_URL (the dev server of this tree, which must run: ./web-url.mjs), CHROMIUM_ARGS (extra
// Chromium flags, space separated: the case `inside` needs the ones that give WebGPU), MV_DEBUG (print
// the page's console). Exits 0 if every case passes, 1 otherwise.

import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { webUrl } from './web-url.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const BASE = await webUrl();
const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../../..');
/** The tests' sample block: an outside of six files, and no inside. */
const SAMPLE_FOLDER = resolve(root, 'packages/engine/tests/blocks/sample');
const wanted = process.argv.slice(2);

/** How long anything on the page is waited for, in milliseconds. */
const WAIT_MS = 30_000;
/** The block of every case: who hosts it, whose it is, where it stands and the sample's box. */
const HOST = 'b1'.padEnd(64, '0');
const OWNER = 'c2'.padEnd(64, '0');
const CORNER = [-3, -12];
const SIZE = [6, 3, 6];
/** The least time between two sandboxes of one host, in milliseconds, as the page has it (PROGRAM_TIMES in packages/engine/systems/ClientPrograms.ts). */
const PACE_MS = 2000;
/** What the sample's outside is, as every check of it counts. */
const SAMPLE = { vertices: 1071, triangles: 800 };

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
function check(condition, message) {
  if (!condition) throw new Error(message);
}

const browser = await chromium.launch({ args: (process.env.CHROMIUM_ARGS ?? '').split(' ').filter(Boolean) });
/** The browser contexts the case that is running has opened, which are closed when it ends. */
const opened = [];

/**
 * A browser of its own (nothing kept from another case) with the stage page open in it. `query` is
 * added to the address and `before` runs in the page before anything of its own. Gives the page, what
 * it threw, what it wrote to the console as an error and every line of the console (`lines`), and
 * `again`, which loads the page anew in the same browser, so with what it kept, with another query
 * if one is given.
 */
async function open(query = '', { before, reducedMotion = 'no-preference' } = {}) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 }, reducedMotion });
  opened.push(context);
  if (before) await context.addInitScript(before);
  const page = await context.newPage();
  const errors = [];
  const complaints = [];
  const lines = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (process.env.MV_DEBUG) console.log(`      [${message.type()}] ${message.text()}`);
    if (message.type() === 'error') complaints.push(message.text());
    lines.push(message.text());
  });
  const load = async (other = query) => {
    await page.goto(`${BASE}tests/programs.html?${other}`);
    await page.waitForFunction(() => window.stage !== undefined, null, { timeout: WAIT_MS });
  };
  await load();
  return { page, context, errors, complaints, lines, again: load };
}

/** What the page made of the block of `host`. */
const seen = ({ page }, host = HOST) => page.evaluate((host) => window.stage.seen(host), host);

/** Waits until what the page made of the block is as `is` says, and gives it. `what` names it for the failure. */
async function until(stage, what, is, host = HOST) {
  const end = Date.now() + WAIT_MS;
  let last;
  while (Date.now() < end) {
    last = await seen(stage, host);
    if (is(last)) return last;
    await sleep(50);
  }
  throw new Error(`${what} was waited for in vain; the page has: ${JSON.stringify({ ...last, content: undefined })}`);
}

/** Waits until the street's land is there, before pictures of it are compared: what is far off comes in over the first seconds. */
const landed = ({ page }) => page.waitForFunction(() => window.stage.landed(), null, { timeout: WAIT_MS });

const drawnFrom = (from, counts) => (s) => s.program?.outside === 'drawn' && s.program.from === from && (!counts || s.program.vertices === counts.vertices);
const bare = (state) => (s) => s.program?.outside === state && !s.outside && !s.drawn;

/** Lists the block and has the visit stand. */
const arrive = ({ page }, host = HOST, size = SIZE, corner = CORNER) =>
  page.evaluate(([host, owner, corner, size]) => {
    window.stage.list(host, owner, corner, size);
    window.stage.visit(host);
  }, [host, OWNER, corner, size]);

/** The host names the program `files` (the sample if left out) for a box of `size`, and all of it arrives. Gives the version's name. */
const serve = ({ page }, files, host = HOST, size = SIZE) =>
  page.evaluate(([host, files, size]) => window.stage.serve(host, files ?? window.stage.sample(), size), [host, files, size]);

const leave = ({ page }, host = HOST) => page.evaluate((host) => window.stage.leave(host), host);

/**
 * Has the visitor stand still at the door of the blocks at CORNER and at [-5, -16], one metre from their walls
 * along z = -6 (packages/engine/extras/block/Doorstep.ts), or where they start, six metres from them, which is
 * not at their door.
 */
const stand = ({ page }, where) => page.evaluate((z) => void window.stage.world.graphics.rig.position.set(0, 0, z), where === 'door' ? -5 : 0);

/** The sample's files with a band around each pillar: one more box in each of the four. */
function banded(files) {
  const edited = files['pillar.js'].replace('  mesh.cylinder(', "  mesh.box(x, 1.3, z, .45, .1, .45, 0xffb000, 'emissive');\n  mesh.cylinder(");
  check(edited !== files['pillar.js'], 'pillar.js of the sample is no longer what this test edits');
  return { ...files, 'pillar.js': edited };
}

/** What the check run by Node (packages/engine/tests/check-outside.mjs) counts for the sample with these files in place of its own. */
function counted(files) {
  const dir = mkdtempSync(join(tmpdir(), 'mv-programs-test-'));
  try {
    cpSync(SAMPLE_FOLDER, dir, { recursive: true });
    for (const [path, text] of Object.entries(files)) writeFileSync(join(dir, path), text);
    const { status, stdout, stderr } = spawnSync(process.execPath, [resolve(root, 'packages/engine/tests/check-outside.mjs'), dir], { encoding: 'utf8' });
    const found = /(\d+) of \d+ vertices, (\d+) of \d+ triangles/.exec(stdout);
    check(status === 0 && found, `check-outside.mjs ended with ${status}:\n${stdout}${stderr}`);
    return { vertices: Number(found[1]), triangles: Number(found[2]) };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const sampleFiles = () => {
  const { files } = JSON.parse(readFileSync(resolve(SAMPLE_FOLDER, 'block.json'), 'utf8'));
  return Object.fromEntries(files.map((path) => [path, readFileSync(resolve(SAMPLE_FOLDER, path), 'utf8')]));
};

/** Small programs of this test's own. */
const PROGRAMS = {
  /** Reaches a metre out of its box on either side along x. */
  reaches: { 'main.js': 'export function outside(mesh, block) {\n  mesh.box(0, 1, 0, block.size[0] + 2, 1, 1, 0xff0000);\n}\n' },
  throws: { 'main.js': "export function outside() {\n  throw new Error('this outside always fails');\n}\n" },
  forever: { 'main.js': 'export function outside() {\n  for (;;);\n}\n' },
  /** An outside and no inside, for a box of any size. */
  slab: { 'main.js': 'export function outside(mesh, block) {\n  mesh.box(0, 0.25, 0, block.size[0] - 2, 0.5, block.size[2] - 2, 0x993366);\n}\n' },
  /** An outside and an inside. The inside says how often the outside was called before it. */
  telling: {
    'main.js': `import * as THREE from 'three';
import { scene } from 'mv';
let drew = 0;
export function outside(mesh, block) {
  drew += 1;
  mesh.box(0, 0.5, 0, block.size[0] - 2, 1, block.size[2] - 2, 0x669933);
}
export function init() {
  console.log('told: outside ran ' + drew + ' times before init');
  scene.add(new THREE.HemisphereLight(0xffffff, 0x404040, 2));
}
`,
  },
  /** An outside whose slab is `high` metres thick, and an inside. */
  both: (high) => ({
    'main.js': `import * as THREE from 'three';
import { scene } from 'mv';
export function outside(mesh, block) {
  const [w, , d] = block.size;
  mesh.box(0, ${high} / 2, 0, w - 1, ${high}, d - 1, 0x336699);
  mesh.cylinder([0, ${high}, 0], [0, ${high} + 1, 0], 0.2, 0.2, 0xffcc66, 'emissive');
}
export function init() {
  scene.add(new THREE.HemisphereLight(0xffffff, 0x404040, 2));
  const box = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial({ color: 0xffaa33 }));
  box.position.set(0, 1, 0);
  scene.add(box);
}
`,
  }),
};

/** Fails the case if the page threw or wrote an error to its console. */
function quiet({ errors, complaints }) {
  check(errors.length === 0, `the page threw: ${errors.join('; ')}`);
  check(complaints.length === 0, `the page's console has errors: ${complaints.join('; ')}`);
}

// ---- the cases ----

async function first() {
  const stage = await open('webgl');
  await arrive(stage);
  // All but the last blob arrive.
  await stage.page.evaluate(([host, size]) => window.stage.serve(host, window.stage.sample(), size, 'main.js', true), [HOST, SIZE]);
  const partly = await until(stage, 'the panel\'s line about a program that is not whole', (s) => / 5 of 6 files, /.test(s.panel));
  check(!partly.content.complete && partly.content.files === 5, `with one file to come the content holds ${partly.content.files} of ${partly.content.filesTotal}`);
  check(partly.frames.made === 0 && !partly.program && !partly.outside, `before the program is whole a frame was made or something was started: ${JSON.stringify(partly.program)}`);
  // The spare sandbox (packages/engine/sandbox/sandboxes.ts) may be there already, with its worker and the page's gate: no other worker is.
  const workers = stage.page.workers().map((worker) => worker.url()).filter((url) => !/\/sandbox\/gate\.ts|\/buildingWorker\.ts/.test(url));
  const spares = await stage.page.evaluate(() => document.querySelectorAll('iframe[data-spare]').length);
  check(spares <= 1 && workers.length === spares, `before the program is whole the page has ${workers.length} workers (${workers.join(', ')}) and ${spares} spare sandboxes`);

  const before = Date.now();
  await stage.page.evaluate(() => window.stage.deliver());
  const drawn = await until(stage, 'the outside of the sample', drawnFrom('sandbox'));
  const took = Date.now() - before;
  check(drawn.backend === 'webgl2', `the page draws with ${drawn.backend}, and was asked for WebGL 2`);
  check(drawn.program.vertices === SAMPLE.vertices && drawn.program.triangles === SAMPLE.triangles, `the program's outside has ${drawn.program.vertices} vertices and ${drawn.program.triangles} triangles`);
  check(drawn.outside.vertices === SAMPLE.vertices && drawn.outside.triangles === SAMPLE.triangles, `ClientOutsides was set ${drawn.outside.vertices} vertices and ${drawn.outside.triangles} triangles`);
  check(drawn.drawn?.vertices === SAMPLE.vertices && drawn.drawn.triangles === SAMPLE.triangles, `the mesh in the scene has ${JSON.stringify(drawn.drawn)}`);
  check(drawn.outside.corner.x === CORNER[0] && drawn.outside.corner.z === CORNER[1], `the mesh stands at ${JSON.stringify(drawn.outside.corner)}`);
  check(drawn.program.inside === false, `the sample has no inside, and the page holds: ${drawn.program.inside}`);
  // The sandbox was opened for the outside alone, and is closed on its answer.
  const closed = await until(stage, 'the sandbox\'s frame to go', (s) => s.frames.now === 0);
  check(closed.frames.made === 1 && closed.frames.most === 1, `${closed.frames.made} frames were made, ${closed.frames.most} at once`);
  const said = await until(stage, 'the panel\'s line', (s) => /outside \d+ vertices$/.test(s.panel));
  check(/^content\s+c2000000's 6 of 6 files, \d+\.\d of \d+\.\d KiB, outside 1071 vertices$/.test(said.panel), `the panel says: ${said.panel}`);
  quiet(stage);
  return `nothing started with 5 of 6 files; whole, one frame made and gone, one mesh of ${drawn.drawn.vertices} vertices and ${drawn.drawn.triangles} triangles after ${took} ms; the panel: "${said.panel.replace(/\s+/, ' ')}"`;
}

async function again() {
  const stage = await open('webgl');
  await arrive(stage);
  const name = await serve(stage);
  await until(stage, 'the outside of the sample', drawnFrom('sandbox', SAMPLE));
  await until(stage, 'the sandbox\'s frame to go', (s) => s.frames.now === 0);

  await leave(stage);
  const left = await seen(stage);
  check(left.outside?.triangles === SAMPLE.triangles && left.drawn?.vertices === SAMPLE.vertices && !left.program, `expected a checked exterior alone after leaving: ${JSON.stringify({ outside: left.outside, drawn: left.drawn, program: left.program })}`);

  await stage.page.evaluate((host) => window.stage.visit(host), HOST);
  check((await serve(stage)) === name, 'the same files gave another name');
  const second = await until(stage, 'the outside at the second visit', drawnFrom('cache', SAMPLE));
  check(second.drawn?.vertices === SAMPLE.vertices && second.drawn.triangles === SAMPLE.triangles, `the mesh of the second visit has ${JSON.stringify(second.drawn)}`);
  check(second.frames.made === 1, `${second.frames.made - 1} frames were made for the second visit`);
  check(second.program.inside === false, 'that the sample has no inside was not kept');

  // The store has it, once it is written.
  const kept = await stage.page.evaluate(async () => {
    for (let tries = 0; tries < 100; tries += 1) {
      const held = await window.stage.cache.held();
      if (held.store?.entries === 1) return held;
      await new Promise((done) => setTimeout(done, 50));
    }
    return window.stage.cache.held();
  });
  check(kept.store?.entries === 1 && kept.store.bytes === 256 + 424, `the store holds ${JSON.stringify(kept.store)}`);

  // The page is loaded anew: memory is empty, the store is not.
  await stage.again();
  await arrive(stage);
  await serve(stage);
  const third = await until(stage, 'the outside after a reload', drawnFrom('cache', SAMPLE));
  check(third.drawn?.vertices === SAMPLE.vertices, `the mesh after the reload has ${JSON.stringify(third.drawn)}`);
  await sleep(300);
  const after = await seen(stage);
  check(after.frames.made === 0, `${after.frames.made} frames were made after the reload`);
  quiet(stage);
  return `the visit over, checked mesh retained; the second visit drawn from the cache with no frame made; after a reload drawn from the store (${kept.store.bytes} bytes) with no frame made`;
}

async function version() {
  const stage = await open('webgl');
  const files = sampleFiles();
  const edited = banded(files);
  const expected = counted({ 'pillar.js': edited['pillar.js'] });
  check(expected.vertices > SAMPLE.vertices, 'the edit adds no vertices');
  await arrive(stage);
  const old = await serve(stage, files);
  await until(stage, 'the outside of the first version', drawnFrom('sandbox', SAMPLE));
  await until(stage, 'the sandbox\'s frame to go', (s) => s.frames.now === 0);

  // Every picture from here on is written down: how many vertices are in the scene.
  await stage.page.evaluate((host) => {
    window.__pictures = [];
    const note = () => {
      const mesh = window.stage.world.outsides.description(host);
      window.__pictures.push(mesh ? mesh.vertices : 0);
      requestAnimationFrame(note);
    };
    requestAnimationFrame(note);
  }, HOST);
  // The new version is named, and its last file comes a moment later: until then nothing changes.
  const next = await stage.page.evaluate(([host, files, size]) => window.stage.serve(host, files, size, 'main.js', true), [HOST, edited, SIZE]);
  check(next !== old, 'the edit gave the same name');
  await sleep(300);
  const between = await seen(stage);
  check(between.program.name === old && between.drawn?.vertices === SAMPLE.vertices && between.frames.made === 1, `while the new version arrives the page has ${JSON.stringify(between.program)}`);
  await stage.page.evaluate(() => window.stage.deliver());
  const placed = await until(stage, 'the outside of the new version', (s) => s.program?.name === next && s.program.outside === 'drawn');
  check(placed.program.from === 'sandbox' && placed.drawn?.vertices === expected.vertices && placed.drawn.triangles === expected.triangles, `the new version is drawn as ${JSON.stringify(placed.drawn)}, and the kit's check counts ${JSON.stringify(expected)}`);
  const closed = await until(stage, 'the sandbox\'s frame to go', (s) => s.frames.now === 0);
  check(closed.frames.made === 2 && closed.frames.most === 1, `${closed.frames.made} frames were made, ${closed.frames.most} at once`);
  // One host's sandboxes are started no sooner after each other than the page's pace (PROGRAM_TIMES in
  // packages/engine/systems/ClientPrograms.ts). What is measured here is when their frames were made, and a page's first
  // frame is made a moment after it was asked for, since the page's runtime is made with it: so a little less.
  const apart = closed.frames.at[1] - closed.frames.at[0];
  check(apart >= PACE_MS - 200, `the sandbox of the new version was started ${apart} ms after the one before, and one host's are ${PACE_MS} ms apart`);
  // The new mesh is in the scene; the list is read once a picture was noted after that, and one more.
  const pictures = await stage.page.evaluate(async () => {
    for (let frame = 0; frame < 2; frame += 1) await new Promise(requestAnimationFrame);
    return window.__pictures.splice(0);
  });
  let last = SAMPLE.vertices;
  for (const [at, vertices] of pictures.entries()) {
    check(vertices >= last, `picture ${at} of ${pictures.length} after the edit draws ${vertices} vertices, after ${last}`);
    last = vertices;
  }
  check(last === expected.vertices, `the last picture draws ${last} vertices`);
  const steps = [...new Set(pictures)];

  // A version whose outside fails: the mesh stays until that is known, and then goes.
  await serve(stage, { ...edited, 'main.js': `${edited['main.js']}\nthrow new Error('this version does not load');\n` });
  const failed = await until(stage, 'the failure of the third version', bare('failed'));
  // The scene can lose the mesh between pictures. Let the recorder observe the next frame.
  const went = await stage.page.evaluate(async () => {
    await new Promise(requestAnimationFrame);
    return window.__pictures.splice(0);
  });
  check(went.includes(expected.vertices) && went.at(-1) === 0, `through the failing version the pictures drew ${[...new Set(went)].join(', ')} vertices`);
  check(/, outside failed$/.test((await until(stage, 'the panel\'s line', (s) => /outside failed$/.test(s.panel))).panel), 'the panel does not say that the outside failed');
  if (failed.frames.now !== 0) await until(stage, 'the last frame to go', (s) => s.frames.now === 0);
  check(stage.errors.length === 0, `the page threw: ${stage.errors.join('; ')}`);
  return `over ${pictures.length} pictures the vertices drawn went ${steps.join(', ')}, never fewer; one frame made for the new version, ${apart} ms after the first, none left; a version that fails took the mesh away after it was known`;
}

/** A program whose outside comes to nothing: it is `state`, the panel says `words`, and a second visit runs nothing. */
async function comesToNothing(files, state, words) {
  const stage = await open('webgl');
  // The sample first, so that there is a mesh to take away.
  await arrive(stage);
  await serve(stage);
  await until(stage, 'the outside of the sample', drawnFrom('sandbox', SAMPLE));
  await serve(stage, files);
  const now = await until(stage, `an outside that is ${state}`, bare(state));
  const said = await until(stage, 'the panel\'s line', (s) => s.panel.endsWith(words));
  await until(stage, 'the sandbox\'s frame to go', (s) => s.frames.now === 0);
  check(now.frames.made === 2, `${now.frames.made} frames were made`);

  await leave(stage);
  await stage.page.evaluate((host) => window.stage.visit(host), HOST);
  await serve(stage, files);
  const second = await until(stage, `an outside that is ${state} at the second visit`, bare(state));
  await sleep(300);
  check((await seen(stage)).frames.made === 2, 'the second visit ran the outside again');
  check(stage.errors.length === 0, `the page threw: ${stage.errors.join('; ')}`);
  return { stage, text: `the mesh before it is gone and the block is its plain box; the panel: "${said.panel.replace(/\s+/, ' ')}"; the second visit made no frame (${second.program.outside})` };
}

async function refused() {
  return (await comesToNothing(PROGRAMS.reaches, 'refused', ', outside refused')).text;
}

async function failed() {
  return (await comesToNothing(PROGRAMS.throws, 'failed', ', outside failed')).text;
}

/** The visit ends and stands again, and the host names `files` once more. */
async function comeBack(stage, files, host = HOST) {
  await leave(stage, host);
  await stage.page.evaluate((host) => window.stage.visit(host), host);
  return serve(stage, files, host);
}

async function clock() {
  // Nothing is started for 8 s after the first outside that ran out of time, and for 20 s after the second.
  const [FIRST_MS, SECOND_MS] = [8000, 20_000];
  const stage = await open(`webgl&backoff=${FIRST_MS},${SECOND_MS}`);
  await arrive(stage);
  await serve(stage, PROGRAMS.forever);
  const ended = await until(stage, 'the page\'s clock to end an outside that never returns', bare('unmade'));
  const at = Date.now();
  check(ended.frames.made === 1, `${ended.frames.made} frames were made for it`);
  const said = await until(stage, 'the panel\'s line', (s) => s.panel.endsWith(', outside not made'));
  await until(stage, 'the sandbox\'s frame to go', (s) => s.frames.now === 0);
  // Nothing of it is kept for the next page.
  const held = await stage.page.evaluate(() => window.stage.cache.held());
  check(held.memory.entries === 0 && (held.store?.entries ?? 0) === 0, `of an outside the clock ended the cache holds ${JSON.stringify(held)}`);

  // The next visit, a moment later: the same version is not run again.
  await comeBack(stage, PROGRAMS.forever);
  await sleep(1500);
  const second = await seen(stage);
  check(second.frames.made === 1 && second.program.outside === 'unmade' && !second.drawn, `at the second visit: ${JSON.stringify({ frames: second.frames, program: second.program })}`);
  // Nor is another version of the same host, which costs a host nothing to name.
  await comeBack(stage, { 'main.js': `${PROGRAMS.forever['main.js']}// another version\n` });
  await sleep(1500);
  const other = await seen(stage);
  check(other.frames.made === 1 && other.program.outside === 'unmade', `another version of the same host: ${JSON.stringify({ frames: other.frames, program: other.program })}`);
  // Another host's block is run as ever.
  const neighbour = 'b3'.padEnd(64, '0');
  await arrive(stage, neighbour, SIZE, [8, -12]);
  await serve(stage, undefined, neighbour);
  await until(stage, 'the outside of another host\'s block', drawnFrom('sandbox', SAMPLE), neighbour);
  check(Date.now() - at < FIRST_MS, 'the checks of the first while took longer than the while');

  // Once the while has passed, the next visit runs it once more, and the clock ends it again.
  await sleep(Math.max(0, at + FIRST_MS + 500 - Date.now()));
  const before = (await seen(stage)).frames.made;
  await comeBack(stage, PROGRAMS.forever);
  await until(stage, 'the second run of an outside that never returns', (s) => s.frames.made === before + 1);
  await until(stage, 'the page\'s clock to end it again', (s) => s.program?.outside === 'unmade' && s.frames.now === 0);
  const again = Date.now();
  // The second while is the longer one: after the first while has passed again, still nothing is started.
  await sleep(FIRST_MS + 1500);
  await comeBack(stage, PROGRAMS.forever);
  await sleep(1500);
  const third = await seen(stage);
  check(Date.now() - again < SECOND_MS, 'the checks of the second while took longer than the while');
  check(third.frames.made === before + 1 && third.program.outside === 'unmade', `${Math.round((Date.now() - again) / 1000)} s after the second time: ${JSON.stringify({ frames: third.frames, program: third.program })}`);
  check(stage.errors.length === 0, `the page threw: ${stage.errors.join('; ')}`);
  return `an outside that never returns is ended by the page's clock ("${said.note}") and nothing of it is kept; for ${FIRST_MS / 1000} s neither it nor another version of its host is run again, while another host's block is; then it is run once more, and ${Math.round((Date.now() - again) / 1000)} s after that second time it is still not run a third`;
}

async function hidden() {
  // A headless browser hides no page, so the page is told that it is hidden: what ClientPrograms asks is `document.hidden`.
  const stage = await open('webgl', { before: () => {
    window.__hidden = false;
    Object.defineProperty(Document.prototype, 'hidden', { get: () => window.__hidden, configurable: true });
    Object.defineProperty(Document.prototype, 'visibilityState', { get: () => (window.__hidden ? 'hidden' : 'visible'), configurable: true });
  } });
  const show = (shown) => stage.page.evaluate((shown) => {
    window.__hidden = !shown;
    document.dispatchEvent(new Event('visibilitychange'));
  }, shown);
  await arrive(stage);
  await show(false);
  await serve(stage);
  await sleep(2000);
  const waiting = await seen(stage);
  check(waiting.content.complete, 'the files did not arrive while the page was hidden');
  // The page's clock keeps time in a worker of its own while the page is hidden (packages/engine/extras/tab/TabTicks.ts).
  const started = stage.page.workers().map((worker) => worker.url()).filter((url) => !/TabTicksWorker|\/buildingWorker\.ts/.test(url));
  check(waiting.frames.made === 0 && started.length === 0 && !waiting.drawn, `while the page was hidden: ${JSON.stringify({ frames: waiting.frames, drawn: waiting.drawn, workers: started })}`);
  check(waiting.program.outside === 'waiting' && waiting.program.waits === 'shown', `while the page was hidden the program stood as ${JSON.stringify(waiting.program)}`);
  await show(true);
  const drawn = await until(stage, 'the outside once the page is shown', drawnFrom('sandbox', SAMPLE));
  check(drawn.frames.made === 1, `${drawn.frames.made} frames were made once the page was shown`);
  quiet(stage);
  return `whole while the page was hidden: no frame, no worker, no mesh for 2 s (it waits for "${waiting.program.waits}"); shown: one frame made and the outside drawn`;
}

async function same() {
  const stage = await open('');
  const { backend } = await stage.page.evaluate(() => ({ backend: window.stage.world.graphics.backend }));
  check(backend === 'webgpu', `the browser gave the page ${backend}: this case needs WebGPU (CHROMIUM_ARGS)`);
  const size = [10, 4, 10];
  const corner = [-5, -16];
  // The program says in its `init` how often its `outside` ran before: what it could send its host.
  const told = () => stage.lines.filter((line) => line.includes('told: ')).map((line) => line.slice(line.indexOf('told: ') + 6));
  const ready = (from) => (s) => s.program?.outside === 'drawn' && s.program.from === from && s.interior?.state === 'ready';
  await arrive(stage, HOST, size, corner);
  const name = await serve(stage, PROGRAMS.telling, HOST, size);
  // Away from the door its outside is run alone, and then its inside once the visitor is at the door.
  await until(stage, 'the outside alone at the first visit', (s) => s.program?.outside === 'drawn' && s.program.door && s.frames.now === 0 && !s.interior);
  await stand(stage, 'door');
  const first = await until(stage, 'the outside and the interior at the first visit', ready('sandbox'));
  await until(stage, 'the program\'s word at the first visit', () => told().length === 1);
  check(first.frames.made === 2, `at the first visit ${first.frames.made} frames were made`);
  // The store has it before the page is loaded anew.
  await stage.page.evaluate(async () => {
    for (let tries = 0; tries < 100 && (await window.stage.cache.held()).store?.entries !== 1; tries += 1) await new Promise((done) => setTimeout(done, 50));
  });
  await stage.again();
  await stand(stage, 'door');
  await arrive(stage, HOST, size, corner);
  check((await serve(stage, PROGRAMS.telling, HOST, size)) === name, 'the same files gave another name');
  const second = await until(stage, 'the outside and the interior after a reload', ready('cache'));
  await until(stage, 'the program\'s word after the reload', () => told().length === 2);
  check(second.frames.made === 1 && second.drawn.vertices === first.drawn.vertices, `after the reload: ${JSON.stringify({ frames: second.frames, drawn: second.drawn })}`);
  check(told()[0] === told()[1], `the program found "${told()[0]}" at the first visit and "${told()[1]}" at one drawn from the cache: it can tell them apart`);
  check(told()[0] === 'outside ran 1 times before init', `the program found "${told()[0]}"`);
  check(stage.errors.length === 0, `the page threw: ${stage.errors.join('; ')}`);
  return `made alone in a sandbox and then at the door, and drawn from the cache, the program finds the same both times ("${told()[1]}"), and the mesh drawn from the cache stays (${second.drawn.vertices} vertices)`;
}

async function box() {
  const stage = await open('webgl');
  await arrive(stage);
  await serve(stage);
  await until(stage, 'the outside of the sample', drawnFrom('sandbox', SAMPLE));
  await until(stage, 'the sandbox\'s frame to go', (s) => s.frames.now === 0);
  // The node lists the block a metre narrower.
  await stage.page.evaluate(([host, owner, corner]) => window.stage.list(host, owner, corner, [5, 3, 6]), [HOST, OWNER, CORNER]);
  const narrow = await until(stage, 'the outside to go with the box', (s) => s.program?.outside === 'waiting' && !s.outside && !s.drawn);
  check(narrow.program.waits === 'box' && narrow.note === 'made for another box', `with another box the program waits for: ${narrow.program.waits} ("${narrow.note}")`);
  await sleep(500);
  check((await seen(stage)).frames.made === 1, 'something was run for the other box');
  // A program that arrives while the box is another is not started either.
  await serve(stage, banded(sampleFiles()));
  await sleep(800);
  const other = await seen(stage);
  check(other.program.outside === 'waiting' && other.program.waits === 'box' && other.frames.made === 1 && !other.drawn, `a version that arrived while the box was another: ${JSON.stringify(other.program)}`);
  await serve(stage);
  await stage.page.evaluate(([host, owner, corner, size]) => window.stage.list(host, owner, corner, size), [HOST, OWNER, CORNER, SIZE]);
  const back = await until(stage, 'the outside with the program\'s box again', drawnFrom('cache', SAMPLE));
  check(back.frames.made === 1, `${back.frames.made - 1} frames were made when the box was the program's again`);
  quiet(stage);
  return `with a box of 5 by 3 by 6 m nothing is drawn and nothing is run ("${narrow.note}"); with the program's box again the mesh is drawn from the cache`;
}

async function safemode() {
  const stage = await open('webgl&safemode');
  await arrive(stage);
  await serve(stage);
  const said = await until(stage, 'the panel\'s line', (s) => s.panel.endsWith(', safe mode'));
  // Long enough for something to have been started, if anything were.
  await sleep(1500);
  const now = await seen(stage);
  check(now.program.outside === 'safemode' && !now.outside && !now.drawn, `in safe mode the page has ${JSON.stringify(now.program)}`);
  check(now.frames.made === 0 && stage.page.workers().length === 0, `in safe mode ${now.frames.made} frames were made and the page has ${stage.page.workers().length} workers`);
  check(now.content.complete && now.content.files === 6, 'in safe mode the files are not held');
  quiet(stage);
  return `no frame, no worker and no mesh; the panel: "${said.panel.replace(/\s+/, ' ')}"`;
}

/** Runs in the page before anything of its own: every write to an IndexedDB store fails as a full disk makes it fail. */
function fullStore() {
  IDBObjectStore.prototype.put = function () {
    throw new DOMException('the quota has been exceeded', 'QuotaExceededError');
  };
}
/** The browser refuses the page its store. */
function refusedStore() {
  IDBFactory.prototype.open = function () {
    throw new DOMException('the operation is insecure', 'SecurityError');
  };
}
/** The store never answers: neither that it opened nor that it did not. */
function silentStore() {
  IDBFactory.prototype.open = function () {
    return {};
  };
}

async function full() {
  const told = [];
  for (const [name, before] of [['a store that is full', fullStore], ['a store the browser refuses', refusedStore], ['a store that never answers', silentStore]]) {
    const stage = await open('webgl', { before });
    await arrive(stage);
    const start = Date.now();
    await serve(stage);
    const drawn = await until(stage, `the outside with ${name}`, drawnFrom('sandbox', SAMPLE));
    const took = Date.now() - start;
    check(drawn.drawn?.vertices === SAMPLE.vertices && drawn.drawn.triangles === SAMPLE.triangles, `with ${name} the mesh has ${JSON.stringify(drawn.drawn)}`);
    // Within the page it is remembered all the same.
    await leave(stage);
    await stage.page.evaluate((host) => window.stage.visit(host), HOST);
    await serve(stage);
    const second = await until(stage, `the second visit with ${name}`, drawnFrom('cache', SAMPLE));
    check(second.frames.made === 1, `with ${name} the second visit made a frame`);
    const held = await stage.page.evaluate(() => window.stage.cache.held());
    check(held.memory.entries === 1 && (held.store === null || held.store.entries === 0), `with ${name} the cache holds ${JSON.stringify(held)}`);
    // After a reload nothing was kept, and it is made again.
    await stage.again();
    await arrive(stage);
    await serve(stage);
    const third = await until(stage, `the outside after a reload with ${name}`, drawnFrom('sandbox', SAMPLE));
    check(third.frames.made === 1, `with ${name} ${third.frames.made} frames were made after the reload`);
    quiet(stage);
    told.push(`${name}: drawn after ${took} ms, remembered for the page's life, made again after a reload`);
  }
  return told.join('; ');
}

async function bounds() {
  const stage = await open('webgl&entries=2');
  const files = sampleFiles();
  const versions = [files, banded(files), { ...files, 'floor.js': files['floor.js'].replace('0x243649', '0x729aaa') }];
  check(versions[2]['floor.js'] !== files['floor.js'], 'floor.js of the sample is no longer what this test edits');
  await arrive(stage);
  const names = [];
  for (const [at, version] of versions.entries()) {
    names.push(await serve(stage, version));
    await until(stage, `the outside of version ${at + 1}`, (s) => s.program?.name === names[at] && s.program.outside === 'drawn');
    // Each is kept a moment after the one before, so that which was used longest ago is not in doubt.
    await sleep(200);
  }
  const held = await stage.page.evaluate(async () => {
    for (let tries = 0; tries < 100; tries += 1) {
      const held = await window.stage.cache.held();
      if (held.store?.entries === 2 && held.memory.entries === 2) return held;
      await new Promise((done) => setTimeout(done, 50));
    }
    return window.stage.cache.held();
  });
  check(held.store?.entries === 2 && held.memory.entries === 2, `a cache of two entries holds ${JSON.stringify(held)} after three versions`);
  // After a reload the two that were used last are served from the store, and the first is made again.
  await stage.again();
  await arrive(stage);
  const from = [];
  for (const [at, version] of [[2, versions[2]], [1, versions[1]], [0, versions[0]]]) {
    await serve(stage, version);
    from[at] = (await until(stage, `version ${at + 1} after the reload`, (s) => s.program?.name === names[at] && s.program.outside === 'drawn')).program.from;
  }
  check(from[2] === 'cache' && from[1] === 'cache' && from[0] === 'sandbox', `after the reload the three versions came from ${from.join(', ')}`);
  quiet(stage);
  return `three versions handed to a store of two: it holds ${held.store.entries} (${held.store.bytes} bytes), and after a reload the first is made again while the other two are served from it`;
}

/** Waits until the cache holds what `is` says, and gives what it holds. */
const cached = ({ page }, is) => page.evaluate(async (is) => {
  const fits = new Function('held', `return (${is})(held);`);
  for (let tries = 0; tries < 100; tries += 1) {
    const held = await window.stage.cache.held();
    if (fits(held)) return held;
    await new Promise((done) => setTimeout(done, 50));
  }
  return window.stage.cache.held();
}, is.toString());

async function share() {
  // One host may have two entries; sandboxes are started without a pause, since this is about what is kept.
  const stage = await open('webgl&hostEntries=2&pace=0');
  const files = sampleFiles();
  const versions = [files, banded(files), { ...files, 'floor.js': files['floor.js'].replace('0x243649', '0x729aaa') }];
  check(versions[2]['floor.js'] !== files['floor.js'], 'floor.js of the sample is no longer what this test edits');
  // Another host's block is drawn and kept first.
  const neighbour = 'b3'.padEnd(64, '0');
  await arrive(stage, neighbour, [8, 3, 8], [8, -12]);
  const theirs = await serve(stage, PROGRAMS.slab, neighbour, [8, 3, 8]);
  await until(stage, 'the outside of the other host\'s block', (s) => s.program?.name === theirs && s.program.outside === 'drawn', neighbour);
  await sleep(200);
  // Then one host names three versions, one after the other.
  await arrive(stage);
  const names = [];
  for (const [at, version] of versions.entries()) {
    names.push(await serve(stage, version));
    await until(stage, `the outside of version ${at + 1}`, (s) => s.program?.name === names[at] && s.program.outside === 'drawn');
    await sleep(200);
  }
  const held = await cached(stage, (held) => held.store?.entries === 3 && held.memory.entries === 3);
  check(held.store?.entries === 3 && held.memory.entries === 3, `after one version of one host and three of another, of which a host may have two, the cache holds ${JSON.stringify(held)}`);
  // After a reload: the other host's is kept, and of the three versions the first is not.
  await stage.again();
  await arrive(stage, neighbour, [8, 3, 8], [8, -12]);
  await serve(stage, PROGRAMS.slab, neighbour, [8, 3, 8]);
  const kept = await until(stage, 'the other host\'s block after the reload', (s) => s.program?.name === theirs && s.program.outside === 'drawn', neighbour);
  await arrive(stage);
  const from = [];
  for (const [at, version] of [[2, versions[2]], [1, versions[1]], [0, versions[0]]]) {
    await serve(stage, version);
    from[at] = (await until(stage, `version ${at + 1} after the reload`, (s) => s.program?.name === names[at] && s.program.outside === 'drawn')).program.from;
  }
  check(kept.program.from === 'cache', `the other host's outside came from the ${kept.program.from} after the reload: the host that named three versions pushed it out`);
  check(from[2] === 'cache' && from[1] === 'cache' && from[0] === 'sandbox', `after the reload the three versions came from ${from.join(', ')}`);
  quiet(stage);
  return `a host that may have two entries named three versions: the cache holds its last two and the one of another host's block (${held.store.entries} entries), and after a reload that one is still drawn from it`;
}

async function age() {
  const AGE_MS = 1500;
  const stage = await open(`webgl&age=${AGE_MS}`);
  await arrive(stage);
  await serve(stage);
  await until(stage, 'the outside of the sample', drawnFrom('sandbox', SAMPLE));
  const held = await cached(stage, (held) => held.store?.entries === 1);
  check(held.store?.entries === 1, `the store holds ${JSON.stringify(held.store)}`);
  // Loaded anew at once it is drawn from the store, as the case `again` holds; loaded anew when it is too old, it is made again.
  await sleep(AGE_MS + 500);
  await stage.again();
  await arrive(stage);
  await serve(stage);
  const second = await until(stage, 'the outside after a reload', (s) => s.program?.outside === 'drawn');
  check(second.program.from === 'sandbox' && second.frames.made === 1, `an outside that was not used for ${AGE_MS + 500} ms, where the store keeps one for ${AGE_MS} ms, came from the ${second.program.from}`);
  quiet(stage);
  return `not used for longer than the store keeps an outside (${AGE_MS} ms here), it is made again after a reload`;
}

async function forget() {
  const stage = await open('webgl');
  await arrive(stage);
  await serve(stage);
  await until(stage, 'the outside of the sample', drawnFrom('sandbox', SAMPLE));
  const held = await cached(stage, (held) => held.store?.entries === 1);
  check(held.store?.entries === 1, `the store holds ${JSON.stringify(held.store)}`);
  await stage.again('webgl&forget');
  const emptied = await stage.page.evaluate(() => window.stage.cache.held());
  check(emptied.memory.entries === 0 && emptied.store?.entries === 0, `with ?forget the cache holds ${JSON.stringify(emptied)}`);
  await arrive(stage);
  await serve(stage);
  const second = await until(stage, 'the outside after the page forgot', (s) => s.program?.outside === 'drawn');
  check(second.program.from === 'sandbox' && second.frames.made === 1, `after ?forget the outside came from the ${second.program.from}`);
  quiet(stage);
  return 'loaded anew with ?forget, the store is empty and the outside is made again';
}

/**
 * Counts the pixels in which two pictures of one size differ, left and right of `margin` pixels either side
 * of the middle. A browser page decodes the pictures, so that the test needs no package for it.
 */
async function differing(context, one, two, margin) {
  const page = await context.newPage();
  const counted = await page.evaluate(
    async ([one, two, margin]) => {
      const read = async (base64) => {
        const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${base64}`)).blob());
        const pen = new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d');
        pen.drawImage(bitmap, 0, 0);
        return pen.getImageData(0, 0, bitmap.width, bitmap.height);
      };
      const [a, b] = [await read(one), await read(two)];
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
    [one.toString('base64'), two.toString('base64'), margin],
  );
  await page.close();
  return counted;
}

async function cut() {
  // The stars stand still, so that two pictures of the same things are the same picture.
  const stage = await open('webgl', { reducedMotion: 'reduce' });
  const { page } = stage;
  await arrive(stage);
  await serve(stage);
  await until(stage, 'the outside of the sample', drawnFrom('sandbox', SAMPLE));
  await until(stage, 'the sandbox\'s frame to go', (s) => s.frames.now === 0);
  // A second block, which no program was made for: this test hands ClientOutsides the sample's placed mesh
  // for it, as a fault of the page's own might. Its box begins where the eye looks along its side: the
  // eye stands at x = 0 and looks along -z, and the box runs from x = -3, three metres wide or six.
  const other = 'b7'.padEnd(64, '0');
  await page.evaluate(([host, other]) => {
    const { world } = window.stage;
    window.__placed = world.outsides.description(host);
    // The first block and its mesh go: only the other is looked at.
    window.stage.leave(host);
    window.stage.unlist(host);
    world.graphics.rig.position.set(0, 0, 0);
    window.__other = other;
  }, [HOST, other]);
  const boxed = (wide) => page.evaluate(([other, owner, wide]) => {
    const { world } = window.stage;
    window.stage.list(other, owner, [-3, -12], [wide, 3, 6]);
    if (!world.outsides.of(other)) world.outsides.set(other, { ...window.__placed, buffer: window.__placed.buffer.slice(0) });
  }, [other, OWNER, wide]);
  const shown = (visible) => page.evaluate(([other, visible]) => {
    window.stage.world.outsides.set(other, visible ? window.__placed : null);
  }, [other, visible]);
  const picture = async () => {
    // A block's box takes on a new look over a moment.
    await page.evaluate(async () => {
      for (let frame = 0; frame < 60; frame += 1) await new Promise(requestAnimationFrame);
    });
    return page.screenshot({ scale: 'css' });
  };
  await boxed(6);
  await landed(stage);
  const whole = await picture();
  await shown(false);
  const wholeWithout = await picture();
  await boxed(3);
  await shown(false);
  const without = await picture();
  await shown(true);
  const cutOff = await picture();
  const MARGIN = 12;
  // The check can fail: in the whole block the mesh does show right of the middle.
  const control = await differing(stage.context, whole, wholeWithout, MARGIN);
  const narrowed = await differing(stage.context, cutOff, without, MARGIN);
  check(control.right > 500 && control.left > 500, `only ${control.left} and ${control.right} pixels of the mesh show left and right of the middle in the whole block: the check sees nothing`);
  check(narrowed.left > 500, `only ${narrowed.left} pixels of the mesh show left of the cut`);
  check(narrowed.right === 0, `${narrowed.right} pixels of the mesh are drawn outside the narrower box`);
  quiet(stage);
  return `in a box half as wide ${narrowed.left} pixels of the mesh show inside it and 0 beyond it (${control.right} there in the whole box)`;
}

async function instances() {
  const results = [];
  for (const query of ['webgl', '']) {
    const stage = await open(query,{ reducedMotion:'reduce' });
    const { page } = stage;
    const change = async (left,right) => {
      const seen = await page.evaluate(async ([left,right]) => {
        const { graphics,outsides,stage } = window.stage.world;
        graphics.rig.position.set(0,0,0);
        // Two deliberately oversized solids in one batch. Neither is a visit.
        for (const [host,x,visible,colour] of [['left',-3,left,0xff0000],['right',0,right,0x00ff00]]) {
          if (!visible) outsides.withdraw(host);
          else if (!outsides.of(host)) {
            const shape = {kind:0,finish:3,colour,values:[0,1.5,0,8,3,4]};
            outsides.preview(host,{min:{x,z:-12},size:{x:3,y:3,z:6}},[shape],[shape]);
          }
        }
        // The street lays its paths of light anew a moment after blocks have come or gone. A picture is to have all of them.
        for (let still=0; still<90; still=window.stage.landed() ? still+1 : 0) await new Promise(requestAnimationFrame);
        const pick = x => stage.raycast({
          origin:graphics.view.position.clone().set(x,1.5,0),
          direction:graphics.view.position.clone().set(0,0,-1),
        })?.host;
        return {backend:graphics.backend, left:pick(-1),right:pick(1),beyond:pick(4),
          draws:stage.scene.children.filter(o => o.geometry?.attributes.blockLow && o.visible).map(o => o.geometry.instanceCount)};
      },[left,right]);
      check(seen.left === (left ? 'left' : undefined) && seen.right === (right ? 'right' : undefined) &&
        !seen.beyond && seen.draws.join() === (left || right ? String(Number(left)+Number(right)) : ''), JSON.stringify(seen));
      return {image:await page.screenshot({scale:'css'}),backend:seen.backend};
    };
    await change(false,false);
    await landed(stage);
    // The hills far off still change a little for a moment after that.
    await page.waitForTimeout(3000);
    const empty = await change(false,false);
    const both = await change(true,true);
    const left = await change(true,false);
    const a = await differing(stage.context,empty.image,left.image,12);
    const b = await differing(stage.context,both.image,left.image,12);
    check(a.left > 500 && !a.right && b.right > 500 && !b.left,
      'per-instance clipping failed '+JSON.stringify({a,b}));
    await change(false,false);
    quiet(stage);
    results.push(both.backend+' '+a.left+' left, '+b.right+' right, zero across');
  }
  return results.join(' / ');
}

async function inside() {
  const stage = await open('');
  const { backend } = await stage.page.evaluate(() => ({ backend: window.stage.world.graphics.backend }));
  check(backend === 'webgpu', `the browser gave the page ${backend}: this case needs WebGPU (CHROMIUM_ARGS)`);
  const size = [10, 4, 10];
  const corner = [-5, -16];
  await arrive(stage, HOST, size, corner);
  // A version without an inside comes first, so that it is remembered as one.
  const plain = await serve(stage, PROGRAMS.slab, HOST, size);
  const alone = await until(stage, 'the outside of a version without an inside', (s) => s.program?.name === plain && s.program.outside === 'drawn' && s.program.inside === false && s.frames.now === 0);
  check(alone.frames.made === 1 && !alone.interior, `a version without an inside left ${JSON.stringify({ frames: alone.frames, interior: alone.interior })}`);
  // Six metres from its door the outside is made alone, and nothing of the inside is started.
  const one = await serve(stage, PROGRAMS.both(0.5), HOST, size);
  const outsideAlone = await until(stage, 'the outside of the first version, alone', (s) => s.program?.name === one && s.program.outside === 'drawn' && s.program.inside === true && s.frames.now === 0);
  await sleep(500);
  const away = await seen(stage);
  check(outsideAlone.frames.made === 2 && away.frames.made === 2 && away.program.door && !away.interior && away.program.running === undefined, `away from the door the first version left ${JSON.stringify({ frames: away.frames, interior: away.interior, program: away.program })}`);
  await stand(stage, 'door');
  const ready = await until(stage, 'the outside and the interior of the first version', (s) => s.program?.outside === 'drawn' && s.interior?.state === 'ready');
  check(ready.program.from === 'sandbox' && ready.program.inside === true && ready.program.running === one && !ready.program.door, `the first version stands as ${JSON.stringify(ready.program)}`);
  check(ready.frames.made === 3 && ready.frames.now === 1, `${ready.frames.made} frames were made and ${ready.frames.now} are there`);
  // The host goes back to the version without an inside, which the cache knows: the interior of the
  // version that ran is ended, though nothing is started in its place.
  await serve(stage, PROGRAMS.slab, HOST, size);
  const ended = await until(stage, 'the interior to end with its version', (s) => s.program?.name === plain && s.program.outside === 'drawn' && !s.interior && s.frames.now === 0);
  check(ended.program.from === 'cache' && ended.frames.made === 3 && ended.program.running === undefined, `back at the version without an inside: ${JSON.stringify({ program: ended.program, frames: ended.frames })}`);
  await serve(stage, PROGRAMS.both(0.5), HOST, size);
  const anew = await until(stage, 'the interior of the first version again', (s) => s.program?.name === one && s.program.outside === 'drawn' && s.interior?.state === 'ready');
  check(anew.program.from === 'cache' && anew.frames.made === 4 && anew.frames.now === 1, `the first version again: ${JSON.stringify({ program: anew.program, frames: anew.frames })}`);
  const vertices = anew.drawn.vertices;

  // A new version: the old interior is dropped, the old mesh stays until the new one is placed.
  await stage.page.evaluate((host) => {
    window.__pictures = [];
    const note = () => {
      const mesh = window.stage.world.outsides.description(host);
      window.__pictures.push(mesh ? mesh.vertices : 0);
      requestAnimationFrame(note);
    };
    requestAnimationFrame(note);
  }, HOST);
  const two = await serve(stage, PROGRAMS.both(1.5), HOST, size);
  const next = await until(stage, 'the outside and the interior of the second version', (s) => s.program?.name === two && s.program.outside === 'drawn' && s.interior?.state === 'ready' && s.program.running === two);
  const pictures = await stage.page.evaluate(() => window.__pictures.splice(0));
  check(pictures.every((count) => count === vertices), `through the change of version the pictures drew ${[...new Set(pictures)].join(', ')} vertices`);
  await sleep(1200);
  const settled = await seen(stage);
  check(settled.frames.made === 5 && settled.frames.now === 1 && settled.frames.most <= 2, `after the change ${settled.frames.made} frames were made and ${settled.frames.now} are there`);

  // The visit ends and comes back while the interior is still kept: nothing is started.
  await leave(stage);
  const over = await seen(stage);
  check(over.outside?.triangles === next.outside.triangles && over.drawn?.vertices === next.drawn.vertices && over.interior?.state === 'ready' && over.frames.now === 1, `with the visit over the page has ${JSON.stringify({ outside: over.outside, interior: over.interior, frames: over.frames })}`);
  await stage.page.evaluate((host) => window.stage.visit(host), HOST);
  await serve(stage, PROGRAMS.both(1.5), HOST, size);
  const back = await until(stage, 'the outside at the second visit', drawnFrom('cache'));
  await sleep(500);
  const still = await seen(stage);
  check(still.frames.made === 5 && still.frames.now === 1 && still.interior?.state === 'ready', `the second visit: ${JSON.stringify({ frames: still.frames, interior: still.interior })}`);
  check(back.program.running === two, 'the page no longer knows which version runs inside');

  // With another box nothing of it runs.
  await stage.page.evaluate(([host, owner, corner]) => window.stage.list(host, owner, corner, [10, 5, 10]), [HOST, OWNER, corner]);
  const halted = await until(stage, 'the sandbox to go with the box', (s) => s.frames.now === 0 && !s.interior && !s.outside);
  check(halted.program.waits === 'box', `with another box the program waits for: ${halted.program.waits}`);

  // The sample has no inside: its sandbox goes when that is known, and it is remembered.
  const other = 'b9'.padEnd(64, '0');
  await arrive(stage, other, SIZE, [8, -12]);
  await serve(stage, undefined, other);
  const sample = await until(stage, 'the outside of the sample', (s) => s.program?.outside === 'drawn' && s.program.inside === false && s.frames.now === 0, other);
  check(sample.drawn.vertices === SAMPLE.vertices && sample.program.from === 'sandbox' && !sample.interior && sample.frames.made === 6, `the sample under WebGPU: ${JSON.stringify({ drawn: sample.drawn, program: sample.program, interior: sample.interior, frames: sample.frames })}`);
  await leave(stage, other);
  await stage.page.evaluate((host) => window.stage.visit(host), other);
  await serve(stage, undefined, other);
  await until(stage, 'the sample at its second visit', drawnFrom('cache', SAMPLE), other);
  await sleep(500);
  const last = await seen(stage, other);
  check(last.frames.made === 6 && last.frames.now === 0 && !last.interior, `the sample's second visit under WebGPU: ${JSON.stringify(last.frames)}`);
  check(stage.errors.length === 0, `the page threw: ${stage.errors.join('; ')}`);
  return `away from the door the outside alone and no inside; at the door the inside; at the door already one sandbox for outside and inside (${vertices} vertices, interior ready); back at a version without an inside that the cache knows: the interior ended, nothing started; a new version: a mesh in each of the ${pictures.length} pictures until the new one was placed, one sandbox left; back within the linger: nothing started; another box: no sandbox; the sample: its sandbox gone, no inside remembered`;
}

async function closed() {
  const size = [10, 4, 10];
  const corner = [-5, -16];
  const said = [];
  /** A page on which `host`'s block is listed, and what waits until the page says `words` of it, or that it is open (null). */
  const at = async (query = '') => {
    const stage = await open(query);
    await stand(stage, 'door');
    await stage.page.evaluate(([host, owner, corner, size]) => window.stage.list(host, owner, corner, size), [HOST, OWNER, corner, size]);
    const tell = (name, ...given) => stage.page.evaluate(([name, host, given]) => void window.stage[name](host, ...given), [name, HOST, given]);
    const says = async (when, words) => {
      const now = await until(stage, `${when}, "${words}"`, (s) => s.closed === words).catch(async (error) => {
        throw new Error(`${error.message.split(':')[0]}; it says "${(await seen(stage)).closed}"`);
      });
      if (words) said.push(words);
      return now;
    };
    return { stage, tell, says };
  };
  const { stage, tell, says } = await at();
  const { backend } = await seen(stage);
  check(backend === 'webgpu', `the browser gave the page ${backend}: this case needs WebGPU (CHROMIUM_ARGS)`);
  await says('listed', 'This block is loading');
  await tell('visit', 'asking');
  await says('asked for', 'This block is loading');
  await tell('visit', 'full');
  await says('with no place left', 'This block is full');
  await tell('visit', 'no-block');
  await says('refused by the node', 'This block is closed: its node did not let you in');
  await tell('visit', 'incompatible');
  await says('with a host of another version', 'This block is closed: this page or the block is out of date. Try to load the page again');
  await tell('visit');
  await says('before the host has said a word', 'This block is loading');
  // Half of its bytes arrive, and then nothing for a while.
  const files = { ...PROGRAMS.both(0.5), 'more.js': '//' };
  files['more.js'] = files['more.js'].padEnd(files['main.js'].length, '/');
  await stage.page.evaluate(([host, files, size]) => void window.stage.serve(host, files, size, 'main.js', true), [HOST, files, size]);
  await says('with half of it here', 'This block is loading: 50%');
  await tell('stall');
  await says('with the host gone quiet', 'This block is loading: stuck at 50%');
  await stage.page.evaluate(() => window.stage.deliver());
  await says('with all of it here', 'This block is loading: building its inside');
  const ready = await says('with its inside ready', null);
  check(ready.interior?.state === 'ready', `the wall opened while the inside was ${JSON.stringify(ready.interior)}`);
  // The place is gone although the inside is still here: it is closed again, and open once there is room.
  await tell('visit', 'full');
  await says('full, with its inside still here', 'This block is full');
  await tell('visit');
  await says('with room again', null);
  // Other versions: one that fails, one with no inside, and one for another box.
  await serve(stage, { 'main.js': "export function init() {\n  throw new Error('boom');\n}\n" }, HOST, size);
  await says('with a program that fails', 'This block is closed: its program failed');
  await serve(stage, PROGRAMS.slab, HOST, size);
  await says('with a program that has no inside', null);
  await serve(stage, PROGRAMS.both(1), HOST, SIZE);
  await says('with a program for another box', 'This block is closed: its program is for another box');
  await tell('refuse', 'the manifest does not decode');
  await says('with content that is refused', 'This block is closed: its content was refused');
  await tell('empties');
  const empty = await says('with nothing in it', null);
  check(!empty.content && !empty.interior, 'the empty block holds something');
  check(stage.errors.length === 0, `the page threw: ${stage.errors.join('; ')}`);

  // One that never gets its outside done fails, and is not started again at the next visit.
  const slow = await at('backoff=600000');
  await slow.tell('visit');
  await serve(slow.stage, PROGRAMS.forever, HOST, size);
  await slow.says('with a program that takes too long', 'This block is closed: its program failed');
  await slow.stage.page.evaluate((host) => window.stage.world.interiors.drop(host), HOST);
  await leave(slow.stage);
  await slow.tell('visit');
  await serve(slow.stage, PROGRAMS.forever, HOST, size);
  await slow.says('at the next visit', 'This block is closed for now: it is too slow on this device');

  // Where no inside is run nobody waits for one.
  for (const query of ['webgl', 'safemode']) {
    const open = await at(query);
    await open.says(`listed, with ?${query}`, null);
    await open.tell('visit', 'full');
    await open.says(`full, with ?${query}`, null);
  }
  return [...new Set(said)].join(' | ');
}

const CASES = { first, again, version, refused, failed, clock, hidden, box, safemode, full, bounds, share, age, forget, cut, instances, inside, same, closed };
const names = wanted.length ? wanted : Object.keys(CASES);
let failures = 0;
try {
  for (const name of names) {
    if (!CASES[name]) {
      console.log(`FAIL  ${name}: no such case (there are ${Object.keys(CASES).join(', ')})`);
      failures += 1;
      continue;
    }
    try {
      console.log(`ok    ${name}: ${await CASES[name]()}`);
    } catch (error) {
      failures += 1;
      console.log(`FAIL  ${name}: ${error.message}`);
    }
    for (const context of opened.splice(0)) await context.close();
  }
} finally {
  await browser.close();
}
console.log(failures ? `${failures} of ${names.length} FAILED` : `${names.length} of ${names.length} ok`);
process.exit(failures ? 1 : 0);
