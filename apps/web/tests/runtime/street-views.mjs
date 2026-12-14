// Takes the street's views twice, from stage 1's program.js and from the port main.js run without the
// wall (street-shim.html), and says how far apart each pair of pictures is.
//
//   NODE_PATH=<where playwright is> node apps/web/tests/runtime/street-views.mjs [--out dir] [--webgl] [--url http://127.0.0.1:7701/]
//
// It needs a dev server that serves apps/web (the dev world's, on 127.0.0.1:7701, unless --url names
// another) and a browser with a GPU. Each picture is 1280 x 720 with the weather still at ten seconds.
// The two programs draw their rain, their splashes and the wear of the road markings from Math.random,
// so no two pictures are the same pixel for pixel: what is compared is the mean colour of the whole
// picture and of each cell of an 8 x 8 grid over it. The port passes when, for every view, each
// channel of the whole picture's mean is within 2 of 255 of stage 1's. Exits 0 then, 1 otherwise.
import { mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';

const { chromium } = createRequire(import.meta.url)('playwright');
const args = process.argv.slice(2);
const option = (name, standard) => (args.includes(name) ? args[args.indexOf(name) + 1] : standard);
const out = option('--out', null);
const base = option('--url', 'http://127.0.0.1:7701/');
const webgl = args.includes('--webgl');
const TIME = 10;
if (out) mkdirSync(out, { recursive: true });

const browser = await chromium.launch({ args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-angle=vulkan', '--ignore-gpu-blocklist', ...(process.env.CHROMIUM_ARGS?.split(' ') ?? [])] });
let bad = 0;
try {
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 });
  const shots = {};
  for (const mode of ['stage1', 'port']) {
    const page = await context.newPage();
    page.on('console', (message) => (message.type() === 'error' || message.type() === 'warning') && console.log(`  ${mode} ${message.type()}: ${message.text()}`));
    page.on('pageerror', (error) => console.log(`  ${mode} pageerror: ${error.message}`));
    await page.goto(`${base}tests/runtime/street-shim.html?t=${TIME}${mode === 'stage1' ? '&stage1' : ''}${webgl ? '&webgl' : ''}`);
    const about = await page.evaluate(async () => { const shim = await window.shim; return { views: shim.views, readyMs: Math.round(shim.readyMs), initMs: shim.initMs === null ? null : Math.round(shim.initMs) }; });
    console.log(`${mode}: ready after ${about.readyMs} ms${about.initMs === null ? '' : ` (init ${about.initMs} ms)`}`);
    await page.evaluate(() => { document.getElementById('say').style.visibility = 'hidden'; });
    shots[mode] = {};
    for (const view of about.views) {
      await page.evaluate(async ([name, time]) => (await window.shim).look(name, time), [view, TIME]);
      shots[mode][view] = await page.screenshot(out ? { path: join(out, `${view}-${mode}.png`) } : {});
    }
    const info = await page.evaluate(async () => { const shim = await window.shim; shim.leave(); return { ...shim.info(), did: shim.calls() }; });
    console.log(`${mode}: ${info.calls} draw calls, ${info.triangles} triangles in the last picture; flush ${info.did.flush}, audio.buffer ${info.did.buffer}, play ${info.did.play}, set ${info.did.set}, stop ${info.did.stop}`);
    await page.close();
  }

  // The means, worked out by the browser: it reads PNG.
  const page = await context.newPage();
  await page.goto('about:blank');
  const means = (png) => page.evaluate(async (data) => {
    const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob());
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height), g = canvas.getContext('2d');
    g.drawImage(bitmap, 0, 0);
    const { data: px, width, height } = g.getImageData(0, 0, bitmap.width, bitmap.height), N = 8;
    const cells = Array.from({ length: N * N }, () => [0, 0, 0, 0]), whole = [0, 0, 0];
    for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) { const i = (y * width + x) * 4, cell = cells[Math.floor((y * N) / height) * N + Math.floor((x * N) / width)]; for (let c = 0; c < 3; c += 1) { cell[c] += px[i + c]; whole[c] += px[i + c]; } cell[3] += 1; }
    return { whole: whole.map((v) => v / (width * height)), cells: cells.map(([r, g2, b, n]) => [r / n, g2 / n, b / n]) };
  }, png.toString('base64'));

  const table = {};
  console.log('\nview         stage 1 mean r g b       port mean r g b          apart     worst cell apart');
  for (const view of Object.keys(shots.stage1)) {
    const a = await means(shots.stage1[view]), b = await means(shots.port[view]);
    const apart = Math.max(...a.whole.map((v, c) => Math.abs(v - b.whole[c])));
    const worst = Math.max(...a.cells.map((cell, i) => Math.max(...cell.map((v, c) => Math.abs(v - b.cells[i][c])))));
    const f = (v) => v.map((x) => x.toFixed(2).padStart(6)).join(' ');
    const ok = apart <= 2;
    if (!ok) bad += 1;
    table[view] = { stage1: a.whole, port: b.whole, apart, worstCell: worst };
    console.log(`${view.padEnd(11)}  ${f(a.whole)}     ${f(b.whole)}     ${apart.toFixed(2).padStart(5)}     ${worst.toFixed(2).padStart(5)}   ${ok ? 'ok' : 'APART'}`);
  }
  if (out) writeFileSync(join(out, 'street-views.json'), JSON.stringify(table, null, 1));
  console.log(bad === 0 ? '\nthe port agrees with stage 1 in every view' : `\n${bad} view(s) apart`);
} finally {
  await browser.close();
}
process.exit(bad === 0 ? 0 : 1);
