// Measures a program through the wall on the check page (runtime-check.html), as scripts/look.mjs
// looks at one. Nothing is judged: it prints, for each run,
//
//   - from the page's address being asked for until the interior is ready, and the same from the
//     moment the page's own script started the program;
//   - the page's frames WHILE the program is being made (the page draws its outside meanwhile): how
//     many, the usual gap, the longest, how many above 33 ms and how long those were in all, how many
//     above 50 ms and above 20 ms. The modelling runs in the sandbox's worker; what is left on the
//     page's thread is making what arrives and the warm pass. The same again for the frames from the
//     first things the program sent, which leaves out the page's own start. A gap is the time from one
//     frame's start to the next: a frame whose work took 22 ms shows as 22 and then 11, and the screen
//     showed one picture for two of its refreshes, so the frames above 20 ms are counted too;
//   - the frames of the first two seconds after stepping in, the first of them by itself;
//   - the steady frames inside, from the first view, and how long one picture takes from the page's
//     call until the GPU has done it (on WebGL 2 the page waits for the GPU inside the frame to
//     know, which it does not do otherwise);
//   - what the gate counts for the program, against LIMITS;
//   - how much of the picture changes in a second (the weather moves).
//
//   NODE_PATH=/path/to/node_modules node apps/web/tests/runtime/measure.mjs [program] [--runs 3] [--webgl] [--out dir]
//
// Environment: MV_WEB_URL (the dev server of this tree, which must run: ../web-url.mjs).

import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { webUrl } from '../web-url.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const argv = process.argv.slice(2);
const value = (name) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : undefined);
const program = argv.find((arg, i) => !arg.startsWith('--') && !['--runs', '--out'].includes(argv[i - 1])) ?? 'street';
const runs = Number(value('--runs') ?? 3);
const out = value('--out');
if (out) mkdirSync(out, { recursive: true });
const BASE = await webUrl();
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const thousands = (n) => Math.round(n).toLocaleString('en-US');

const summary = (gaps) => {
  const sorted = [...gaps].sort((a, b) => a - b);
  const over33 = sorted.filter((gap) => gap > 33);
  return { count: sorted.length, median: sorted[sorted.length >> 1] ?? 0, longest: sorted[sorted.length - 1] ?? 0, over33: over33.length, sum33: Math.round(over33.reduce((sum, gap) => sum + gap, 0)), over50: sorted.filter((gap) => gap > 50).length, over20: sorted.filter((gap) => gap > 20).length };
};
const said = (f) => `${f.count} frames, usually ${f.median} ms apart, longest ${f.longest} ms, ${f.over33} above 33 ms`;
const more = (f) => `those above 33 ms took ${thousands(f.sum33)} ms in all; ${f.over50} above 50 ms, ${f.over20} above 20 ms`;

const browser = await chromium.launch({
  args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-angle=vulkan', '--ignore-gpu-blocklist', '--autoplay-policy=no-user-gesture-required'],
});
try {
  for (let run = 1; run <= runs; run += 1) {
    const context = await browser.newContext({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 });
    const page = await context.newPage();
    const problems = [];
    page.on('console', (line) => {
      if (line.type() === 'error' || line.type() === 'warning') problems.push(line.text().slice(0, 200));
    });
    page.on('pageerror', (error) => problems.push(`pageerror ${error.message}`));
    const asked = Date.now();
    await page.goto(`${BASE}runtime-check.html?program=${program}&outside${argv.includes('--webgl') ? '&webgl' : ''}`);
    let state = null;
    for (const end = Date.now() + 120_000; Date.now() < end; await sleep(20)) {
      state = await page.evaluate(() => window.check?.state ?? null).catch(() => null);
      if (state !== null && state !== 'starting') break;
    }
    const readyAfter = Date.now() - asked;
    const stats = await page.evaluate(() => window.check.stats());
    console.log(`run ${run}: ${program}, ${stats.backend}, ${state}`);
    if (state !== 'ready') {
      console.log(`   not ready: ${(await page.evaluate(() => window.check.reports.map(([, text]) => text))).at(-1)}`);
      for (const line of problems.slice(0, 12)) console.log(`   page: ${line}`);
      await context.close();
      continue;
    }
    console.log(`   ready ${thousands(readyAfter)} ms after the page was asked for, ${thousands(stats.readyMs)} ms after the page started the program`);
    const all = await page.evaluate(() => window.check.gaps());
    const making = summary(all.filter(([at], i) => i > 0 && at <= stats.readyMs).map(([, gap]) => gap));
    console.log(`   the page's frames while the program was made: ${said(making)}`);
    console.log(`      ${more(making)}`);
    console.log(`      those above 33 ms, as [when, ms]: ${JSON.stringify(all.filter(([at, gap], i) => i > 0 && at <= stats.readyMs && gap > 33))}`);
    // From the first things the program sent: what the page says then begins with "modelling".
    const began = (await page.evaluate(() => window.check.reports)).find(([, text]) => text.startsWith('modelling'))?.[0];
    if (began !== undefined) {
      const sent = summary(all.filter(([at]) => at > began && at <= stats.readyMs).map(([, gap]) => gap));
      console.log(`   of those, from the first things the program sent (${thousands(began)} ms) until it was ready: ${said(sent)}`);
      console.log(`      ${more(sent)}`);
    }

    // Stepping in.
    await page.evaluate(() => (document.getElementById('say').style.visibility = 'hidden'));
    const before = await page.evaluate(() => window.check.gaps().length);
    await page.evaluate(() => window.check.enter());
    await sleep(2000);
    const stepping = (await page.evaluate((from) => window.check.gaps().slice(from), before)).map(([, gap]) => gap);
    console.log(`   stepping in: the first frames ${stepping.slice(0, 6).join(', ')} ms; over two seconds ${said(summary(stepping))}`);
    console.log(`   the page is ${await page.evaluate(() => window.check.state)}`);

    // Steady.
    await sleep(1000);
    const from = await page.evaluate(() => window.check.gaps().length);
    await sleep(4000);
    const steady = summary((await page.evaluate((from) => window.check.gaps().slice(from), from)).map(([, gap]) => gap));
    const inside = await page.evaluate(() => window.check.stats());
    console.log(`   steady inside: ${said(steady)}; the page's own work in a frame ${inside.drawMs.median} ms (worst ${inside.drawMs.worst}); ${thousands(inside.drawCalls)} draw calls, ${thousands(inside.triangles)} triangles in the last pass`);
    const alone = (await page.evaluate(() => window.check.alone(120))).sort((a, b) => a - b);
    console.log(`   one picture at 1280 x 720, from the call until the GPU had done it: usually ${alone[alone.length >> 1]} ms, fastest ${alone[0]} ms, slowest ${alone[alone.length - 1]} ms (${alone.length} pictures)`);

    const held = await page.evaluate(() => window.check.held());
    console.log(`   the gate holds ${JSON.stringify(held)}`);

    // The weather moves: two pictures a second apart.
    await sleep(500);
    const first = await page.screenshot(out ? { path: join(out, `${program}-run${run}-a.png`) } : {});
    await sleep(1000);
    const second = await page.screenshot(out ? { path: join(out, `${program}-run${run}-b.png`) } : {});
    const moved = await page.evaluate(async ([a, b]) => {
      const read = async (data) => {
        const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob());
        const pen = new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d');
        pen.drawImage(bitmap, 0, 0);
        return pen.getImageData(0, 0, bitmap.width, bitmap.height).data;
      };
      const [x, y] = [await read(a), await read(b)];
      let changed = 0;
      let sum = 0;
      for (let i = 0; i < x.length; i += 4) {
        const d = Math.max(Math.abs(x[i] - y[i]), Math.abs(x[i + 1] - y[i + 1]), Math.abs(x[i + 2] - y[i + 2]));
        sum += d;
        if (d > 8) changed += 1;
      }
      return { share: changed / (x.length / 4), mean: sum / (x.length / 4) };
    }, [first.toString('base64'), second.toString('base64')]);
    console.log(`   two pictures a second apart: ${(moved.share * 100).toFixed(1)} % of the pixels changed by more than 8 of 255, mean change ${moved.mean.toFixed(2)}`);
    const unique = [...new Set(problems)];
    console.log(`   warnings and errors on the page's console: ${unique.length}`);
    for (const line of unique.slice(0, 12)) console.log(`      ${line}`);
    await context.close();
  }
} finally {
  await browser.close();
}
