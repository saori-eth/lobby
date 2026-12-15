// Checks the node tables of the block runtime in a real browser with a real GPU.
//
// A surface a program writes with the sandbox's 'three/tsl' (engine/sandbox/kit/tsl.js) crosses as a
// table (engine/sandbox/wire.ts NodeTable), is checked (engine/sandbox/ops.ts) and is rebuilt by the page
// (engine/sandbox/nodes.ts, materials.ts). This drives tests/runtime/nodes.html, where the kit runs in
// the page itself: what is tested is the table and both its ends, not the sandbox.
//
// Cases:
//   check      The kit writes only operations of OPS, nodes.ts builds every one of them and the kit
//              can write every one. checkTable refuses some sixty hostile tables and throws on none.
//              buildMaterial makes a material of each of the six types with every switch, number,
//              colour, texture and node the wire has for it, and refuses one that reads what is gone.
//              The kit says by name what it does not have. A chain of 200,000 is encoded.
//   surfaces   Every surface of the street (the materials dev/blocks/street/main.js makes, written
//              once in nodes-surfaces.js against whatever 'three/tsl' is): encoded by the kit, checked,
//              rebuilt, drawn, and drawn again from the same text read by three's own TSL. The two
//              pictures are compared byte by byte (8 bits a channel, sRGB) and laid side by side in
//              a picture. The wet ground is done twice: with a constant colour for the mirror, and
//              with three's reflector. Eight more (`x ...`) are not the street's: they draw the
//              operations it does not use (select, the noises, discard, bumpMap, normalMap,
//              derivatives and others) and a sky as a `background` table.
//              Prints each table's length and cost. Fails on a difference
//              above 2/255, on a picture that is one flat colour, and on anything three reports.
//              A control at the end changes one constant of one table and must see the difference.
//   measure    Times the first draw of materials made from tables written to be as bad as they can
//              be (long chains, wide fans, many texture reads, many noises) at several sizes. Judges
//              only this: a chain of 2,048 sines must draw with nothing reported, and the pixel read
//              back must hold what 2,048 sines computed in JavaScript give. The times are printed for
//              whoever sets LIMITS.nodes and LIMITS.nodeCost.
//   cold       A page that has drawn nothing yet has three's code at its slowest and its stack frames at
//              their largest. Each row is a table on a page of its own: tables as deep as checkTable
//              lets through (MAX_DEPTH in ops.ts) must draw with nothing reported. Deeper ones are
//              printed and not judged: they show how far three's own stack goes.
//
// Run, with the dev server of the dev world up (it serves the working tree):
//
//   NODE_PATH=/home/patrick/projects/browser/node_modules node apps/web/tests/runtime/nodes.mjs [case ...] [--gl] [--out=dir]
//
// --gl draws with WebGL 2 (a WebGPURenderer made with forceWebGL). --only=kind,kind measures only those
// kinds of table. --out is where the picture goes
// (default: the system's temporary directory). MV_WEB_URL is the dev server of this tree,
// which must run (../web-url.mjs).
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { webUrl } from '../web-url.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const args = process.argv.slice(2), GL = args.includes('--gl');
const out = (args.find((a) => a.startsWith('--out=')) ?? `--out=${tmpdir()}`).slice(6);
const cases = args.filter((a) => !a.startsWith('--')); if (cases.length === 0) cases.push('check', 'surfaces', 'measure', 'cold');
const base = await webUrl();
let failed = 0; const fail = (text) => { failed++; console.log(`FAIL ${text}`); };

const browser = await chromium.launch({ args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-angle=vulkan', '--ignore-gpu-blocklist'] });
const page = await browser.newPage({ viewport: { width: 1000, height: 800 } });
page.on('pageerror', (e) => console.log(`page error: ${String(e).slice(0, 300)}`));
await page.goto(`${base}tests/runtime/nodes.html${GL ? '?gl' : ''}`);
await page.waitForFunction(() => window.api !== undefined, null, { timeout: 60000 });
const backend = await page.evaluate(() => window.api.backend);
console.log(`backend: ${backend}`);
if ((backend === 'webgl2') !== GL) fail(`asked for ${GL ? 'webgl2' : 'webgpu'}, got ${backend}`);
// What three says while this file's own page loads is nobody's surface.
await page.evaluate(() => window.api.errors());

if (cases.includes('check')) {
  const r = await page.evaluate(() => window.api.check());
  console.log(`check: ${r.operations} operations, ${r.exports} exports, ${r.refused} hostile tables refused`);
  for (const f of r.failures) fail(f);
}

if (cases.includes('surfaces')) {
  const names = await page.evaluate(() => window.api.names());
  const runs = names.flatMap((n) => n === 'ground' ? [[n, 'constant'], [n, 'reflector']] : [[n, 'constant']]); runs.push(['finish tile', 'spoiled']);
  let most = { entries: 0, cost: 0 };
  console.log('surface                     worst/255  mean     >2   level range      tables: entries/cost/depth');
  for (const [name, mode] of runs) {
    let r; try { r = await page.evaluate(([n, m]) => window.api.surface(n, m === 'spoiled' ? 'constant' : m, m === 'spoiled'), [name, mode]); } catch (e) { fail(`${name}: ${String(e).slice(0, 400)}`); continue; }
    if (mode === 'spoiled') { await page.evaluate(() => window.api.errors()); console.log(`control: finish tile with one constant of its table changed differs by ${r.worst}/255`); if (r.worst < 8) fail('the control shows no difference: the comparison sees nothing'); continue; }
    const errs = await page.evaluate(() => window.api.errors());
    const sizes = Object.entries(r.sizes).map(([k, s]) => { if (!name.startsWith('x ')) most = { entries: Math.max(most.entries, s.entries), cost: Math.max(most.cost, s.cost) }; return `${k.replace('Node', '')} ${s.entries}/${s.cost}/${s.depth}`; }).join(', ');
    console.log(`${(name + (name === 'ground' ? ` [${mode}]` : '')).padEnd(27)} ${String(r.worst).padStart(5)}  ${String(r.mean).padStart(8)} ${String(r.over2).padStart(5)} ${String(r.level).padStart(6)} ${`${r.range[0]}..${r.range[1]}`.padEnd(9)}  ${sizes}`);
    if (r.worst > 2) fail(`${name}: the two pictures differ by ${r.worst}/255`);
    if (r.range[1] - r.range[0] < 8) fail(`${name}: the picture is flat (${r.range[0]}..${r.range[1]}), so it shows nothing`);
    for (const e of errs) fail(`${name}: three said: ${e}`);
  }
  console.log(`the longest table of the street has ${most.entries} entries; the dearest costs ${most.cost}`);
  const file = join(out, `nodes-surfaces-${backend}.png`);
  await page.locator('#atlas').screenshot({ path: file }); console.log(`picture: ${file}`);
}

if (cases.includes('measure')) {
  const rows = [['chain', 128], ['chain', 512], ['chain', 2048], ['opchain', 500], ['opchain', 1020], ['opchain', 2040], ['diamond', 1023], ['square', 500], ['square', 1020], ['square', 2040],
    ['fan', 510], ['select', 8], ['select', 250], ['varying', 8], ['varying', 400],
    ['texture', 16], ['texture', 64], ['texture', 256], ['pow', 128], ['pow', 512], ['normalize', 512], ['hash', 16], ['hash', 64], ['hash', 200], ['hash', 500],
    ['mx_noise_float', 1], ['mx_noise_float', 4], ['mx_noise_float', 8], ['mx_noise_float', 16], ['mx_noise_float', 64], ['fractal8', 1], ['fractal8', 4], ['fractal8', 16], ['fractal1', 16],
    ['mx_worley_noise_float', 1], ['mx_worley_noise_float', 2], ['mx_worley_noise_float', 4], ['mx_worley_noise_float', 16],
    // A standard material with all seven of its tables as bad as this, each a little different so that none is shared.
    ['chain', 500, { type: 'standard', all: true }], ['hash', 200, { type: 'standard', all: true }], ['mx_noise_float', 7, { type: 'standard', all: true }], ['texture', 200, { type: 'standard', all: true }]];
  const only = args.find((x) => x.startsWith('--only='))?.slice(7).split(',');
  if (only) for (let i = rows.length - 1; i >= 0; i--) if (!only.includes(rows[i][0])) rows.splice(i, 1);
  console.log('kind                     n  entries   cost depth  in LIMITS  build ms  call ms  first ms  frame ms  said');
  for (const [kind, n, extra] of rows) {
    let r; try { r = await Promise.race([page.evaluate(([k, m, x]) => window.api.measure(k, m, x ?? {}), [kind, n, extra]), new Promise((_, no) => setTimeout(() => no(new Error('no answer in 120 s')), 120000))]); } catch (e) { fail(`measure ${kind} ${n}: ${String(e).slice(0, 200)}`); break; }
    if (r.refused || (r.threw && r.entries === undefined)) { console.log(`${kind} ${n}: ${r.refused ?? r.threw}`); fail(`measure ${kind} ${n} was not built`); continue; }
    const said = [...(r.threw ? [`THREW ${r.threw}`] : []), ...r.errors];
    console.log(`${(kind + (extra?.all ? ' x7' : '')).padEnd(22)} ${String(n).padStart(4)}  ${String(r.entries).padStart(7)} ${String(r.cost).padStart(6)} ${String(r.depth).padStart(5)}  ${(r.within === null ? 'yes' : 'no').padEnd(9)}  ${String(r.buildMs).padStart(8)} ${String(r.callMs).padStart(8)} ${String(r.firstMs).padStart(9)} ${String(r.frameMs).padStart(9)}  ${said.length ? said[0].slice(0, 110) : '-'}`);
    if (kind === 'chain' && said.length > 0) fail(`a chain of ${n} did not draw clean`);
    if (r.expected !== null) { console.log(`   the pixel read back holds ${r.pixel[0]}; ${n} sines computed here give ${r.expected}`); if (Math.abs(r.pixel[0] - r.expected) > 2) fail(`a chain of ${n} drew the wrong value`); }
  }
}

if (cases.includes('cold')) {
  console.log('cold: each table on a page that has drawn nothing yet');
  for (const [kind, n, judged] of [['chain', 505, true], ['opchain', 505, true], ['square', 505, true], ['diamond', 252, true], ['select', 250, true], ['square', 1020, false], ['square', 1500, false], ['square', 2040, false], ['chain', 2048, false]]) {
    const fresh = await browser.newPage();
    await fresh.goto(`${base}tests/runtime/nodes.html${GL ? '?gl' : ''}`);
    await fresh.waitForFunction(() => window.api !== undefined, null, { timeout: 60000 });
    await fresh.evaluate(() => window.api.errors());
    const r = await fresh.evaluate(([k, m]) => window.api.measure(k, m), [kind, n]);
    const said = [...(r.threw ? [`THREW ${r.threw}`] : []), ...r.errors].map((e) => e.replace(/\s+/g, ' ').slice(0, 110));
    console.log(`${kind.padEnd(8)} ${String(n).padStart(5)}  depth ${String(r.depth).padStart(5)}  ${r.within === null ? 'passes checkTable' : 'refused by checkTable'}  first ${String(r.firstMs).padStart(6)} ms  ${said[0] ?? '-'}`);
    if (judged && r.within !== null) fail(`cold ${kind} ${n} was meant to pass checkTable: ${r.within}`);
    if (judged && said.length > 0) fail(`cold ${kind} ${n}: a table checkTable lets through did not draw clean`);
    await fresh.close();
  }
}

await browser.close();
console.log(failed === 0 ? 'ok' : `${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
