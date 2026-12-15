// Guards the look of the street: takes its seven views through the wall and compares each picture
// with numbers recorded beside this file (street-views.json).
//
//   NODE_PATH=<where playwright is> node apps/web/tests/runtime/street-views.mjs [--webgl] [--out dir] [--url http://127.0.0.1:7701/] [--record [loads]]
//
//   --webgl     draw with WebGL 2. The pictures are compared with the same recorded numbers, which
//               were taken on WebGPU, within the same limits
//   --out       keep the pictures (<view>.png) and what was measured (measured.json) in this folder
//   --url       the dev server that serves apps/web   [the dev world's, http://127.0.0.1:7701/]
//   --record    compare nothing: take the views `loads` times over [8], each time on a page loaded
//               anew, print how far the loads are from their mean, and write the means to
//               street-views.json as the new recorded numbers
//
// It starts no server: it needs a dev server that already serves apps/web, and a browser with a GPU.
// Exits 0 if every view is within the limits (or, with --record, if every picture was taken), 1
// otherwise. CHROMIUM_ARGS adds Chromium flags, space separated.
//
// HOW A PICTURE IS TAKEN. The check page (runtime-check.html?program=street, see src/runtime-check.ts)
// runs dev/blocks/street/main.js behind the wall, as the world's page runs every program, and steps
// in. For each view the eye is put there (`check.setView`), the page draws twenty frames, so that the
// shadows, the mirror in the road and the glow have settled, and the picture is taken: 1280 x 720, one
// device pixel to a CSS pixel.
//
// THE WEATHER STANDS STILL at ten seconds. The mist drifts, and the means below drift with it (by up
// to 1.6 for a whole picture between 2 s and 333 s), so the pictures are taken at the time the
// recorded ones were. The time a program is told is the page's clock since the program was started
// (engine/sandbox/program.ts). So this test puts a stand-in for `performance.now` into the page before
// the page's own scripts run, and once the page is inside holds it ten seconds after the page's script
// began. The program starts when the page has read its files, a few hundredths of a second later.
// Nothing else of the page is changed, and nothing behind the wall.
//
// WHAT IS COMPARED. The street draws its rain, its splashes and the wear of its road markings from
// Math.random, so no two pictures are the same pixel for pixel. What is compared is the mean colour of
// the whole picture and of each cell of an 8 x 8 grid over it, each channel from 0 to 255, as the
// screen shows it. A view passes when every channel of the whole picture's mean is within WHOLE of the
// recorded one, and every channel of every cell's mean within CELL.
//
// THE RECORDED NUMBERS (street-views.json: for each view the mean of the whole picture and of the 64
// cells, row by row from the top left) are those of the street as it was first written: a program
// that drew itself with the page's renderer and three's own tone mapping, bloom, reflector and
// environment map, before the street ran behind the wall. They are the means over 23 loads of that
// program on WebGPU, each with the weather still at ten seconds. So the street behind the wall is
// held to the picture its author made, and what the runtime does in three's place (the mirror, the
// glow, the environment, the tone mapping) is held to it too.
//
// THE LIMITS come from measuring. Against the recorded numbers:
//
//                                                   whole picture   one cell
//   the 23 loads the numbers are the means of            0.44          5.8
//   through the wall, WebGPU, 40 loads                   ....          ...
//   through the wall, WebGL 2, 10 loads                  ....          ...
//   exposure 0.9 or 1.1 for 1                             5.4          8.6
//   no tone mapping, or another than ACES                13.3         24.5
//   no glow / half the glow                              13.8 / 6.5   70.6 / 26.0
//   no mirror in the road                                 3.7         51.3
//   one street lamp missing                               6.9         67.0
//   the lamps cast no shadows                             4.2         29.4
//   no environment map                                   10.4         66.8
//   no vignette                                           6.0         30.9
//
// (each line the largest over the seven views). Two things are too faint for these numbers to see:
// the fog (0.8 and 5.9 without it) and the hemisphere light (0.6 and 3.8).
//
// TO RECORD AGAIN, when the street is changed on purpose: look at the pictures (--out, or
// scripts/look.mjs), and when they are what is meant run this file with --record. It writes
// street-views.json from what the street behind the wall then draws.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** How far a channel of a whole picture's mean may be from the recorded one, of 255. */
const WHOLE = 1.5;
/** How far a channel of one cell's mean may be from the recorded one, of 255. */
const CELL = 12;
/** The time of the weather the recorded numbers are of, in seconds. */
const TIME = 10;
/** The times of the weather each view is taken at, in seconds: about TIME, and far enough apart that the rain and the splashes are elsewhere in each. */
const TIMES = [9.91, 9.97, 10.03, 10.09];
/** The views, by the names the check page has for them. All are inside the block's box. */
const VIEWS = ['hero', 'alley', 'konbini', 'izakaya', 'vending', 'bicycle', 'silhouette'];
/** The cells along each side of the grid. */
const GRID = 8;
const RECORDED = fileURLToPath(new URL('./street-views.json', import.meta.url));

const { chromium } = createRequire(import.meta.url)('playwright');
const args = process.argv.slice(2);
const option = (name, standard) => (args.includes(name) ? args[args.indexOf(name) + 1] : standard);
const out = option('--out', null);
const base = option('--url', 'http://127.0.0.1:7701/');
const webgl = args.includes('--webgl');
const record = args.includes('--record');
const loads = record ? Number(option('--record', '')) || 8 : 1;
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const numbers = (list) => list.map((x) => x.toFixed(2).padStart(6)).join(' ');
if (out) mkdirSync(out, { recursive: true });

/** Runs in the page before its own scripts: the page's clock, with a call that holds it. The sandbox's frame keeps its own. */
const clock = () => {
  if (window.top !== window) return;
  const real = performance.now.bind(performance);
  let held = null;
  performance.now = () => held ?? real();
  window.holdClock = (at) => (held = at);
};

/** The mean colour of a PNG's whole picture and of each cell of the grid, worked out in a page: the browser reads PNG. */
const measure = (page, png) =>
  page.evaluate(async ([data, N]) => {
    const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob());
    const pen = new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d');
    pen.drawImage(bitmap, 0, 0);
    const { data: px, width, height } = pen.getImageData(0, 0, bitmap.width, bitmap.height);
    const cells = Array.from({ length: N * N }, () => [0, 0, 0, 0]);
    const whole = [0, 0, 0];
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const i = (y * width + x) * 4;
        const cell = cells[Math.floor((y * N) / height) * N + Math.floor((x * N) / width)];
        for (let c = 0; c < 3; c += 1) {
          cell[c] += px[i + c];
          whole[c] += px[i + c];
        }
        cell[3] += 1;
      }
    }
    return { whole: whole.map((v) => v / (width * height)), cells: cells.map(([r, g, b, n]) => [r / n, g / n, b / n]) };
  }, [png.toString('base64'), GRID]);

/** The mean of measured pictures: of their whole pictures and of each cell. */
const mean = (pictures) => {
  const over = (pick) => [0, 1, 2].map((c) => pictures.reduce((sum, picture) => sum + pick(picture)[c], 0) / pictures.length);
  return { whole: over((picture) => picture.whole), cells: pictures[0].cells.map((_, i) => over((picture) => picture.cells[i])) };
};

/** How far two measured pictures are apart: the largest difference of a channel of the whole, and of a channel of a cell. */
const apart = (a, b) => ({
  whole: Math.max(...a.whole.map((v, c) => Math.abs(v - b.whole[c]))),
  cell: Math.max(...a.cells.map((cell, i) => Math.max(...cell.map((v, c) => Math.abs(v - b.cells[i][c]))))),
});

/** Loads the check page, steps in, and measures every view: the mean of its pictures at TIMES. */
async function take(context, meter, load) {
  const page = await context.newPage();
  const said = [];
  page.on('console', (message) => (message.type() === 'error' || message.type() === 'warning') && said.push(`${message.type()}: ${message.text().slice(0, 200)}`));
  page.on('pageerror', (error) => said.push(`pageerror: ${error.message}`));
  try {
    await page.goto(`${base}runtime-check.html?program=street&view=${VIEWS[0]}${webgl ? '&webgl' : ''}`);
    let state = null;
    for (const until = Date.now() + 120_000; Date.now() < until; await sleep(100)) {
      state = await page.evaluate(() => window.check?.state ?? null).catch(() => null);
      if (state === 'entered' || state === 'failed') break;
    }
    if (state !== 'entered') {
      const last = await page.evaluate(() => window.check?.reports.at(-1)?.[1] ?? null).catch(() => null);
      throw new Error(state === null ? 'the check page did not load' : `the street is ${state}, not entered${last ? `: ${last}` : ''}`);
    }
    const known = await page.evaluate(() => Object.keys(window.check.views));
    const unknown = VIEWS.filter((view) => !known.includes(view));
    if (unknown.length) throw new Error(`the check page knows no view ${unknown.join(', ')} of the street (it knows ${known.join(', ')})`);
    await page.evaluate(() => (document.getElementById('say').style.visibility = 'hidden'));
    // When the page's script began, by the page's clock: the clock's reading in a frame, less how long after its start the page says that frame was.
    const began = await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => done(performance.now() - window.check.gaps().at(-1)[0]))));
    /** Lets the page draw so many frames, and the last of them reach the screen. */
    const drawn = async (frames) => {
      const from = await page.evaluate(() => window.check.stats().frames);
      await page.waitForFunction(([n, more]) => window.check.stats().frames >= n + more, [from, frames], { timeout: 30_000 });
      await sleep(150);
    };
    const pictures = {};
    for (const view of VIEWS) {
      await page.evaluate((name) => window.check.setView(name), view);
      const taken = [];
      for (const [k, time] of TIMES.entries()) {
        await page.evaluate((at) => window.holdClock(at), began + time * 1000);
        // A new view takes some frames to settle: the shadows, the mirror in the road, the glow. A new time is told the program with the next frame and drawn with the one after its answer.
        await drawn(k === 0 ? 20 : 8);
        const now = await page.evaluate(() => window.check.state);
        if (now !== 'entered') throw new Error(`at ${view} the street is ${now}, not entered`);
        taken.push(await measure(meter, await page.screenshot(out && k === 0 ? { path: join(out, loads > 1 ? `${view}-${load}.png` : `${view}.png`) } : {})));
      }
      pictures[view] = mean(taken);
    }
    const { backend, readyMs } = await page.evaluate(() => window.check.stats());
    return { backend, readyMs, pictures, said: [...new Set(said)] };
  } finally {
    await page.close();
  }
}

/** `take`, again if the dev server reloaded the page meanwhile, as it does when a file of the page is saved. */
async function taken(context, meter, load) {
  for (let tries = 1; ; tries += 1) {
    try {
      return await take(context, meter, load);
    } catch (error) {
      if (tries === 3 || !/navigat|context was destroyed/i.test(String(error))) throw error;
      console.log('the page was loaded anew while its pictures were taken: starting again');
    }
  }
}

/** The recorded numbers as the file holds them: a line for each whole picture, a line for each row of the grid. */
function written(about, views) {
  const row = (cells) => `[${cells.map((cell) => `[${cell.map((v) => +v.toFixed(2)).join(', ')}]`).join(', ')}]`;
  const one = ([name, { whole, cells }]) =>
    `    ${JSON.stringify(name)}: {\n      "whole": ${row([whole]).slice(1, -1)},\n      "cells": [\n${Array.from({ length: GRID }, (_, y) => `        ${row(cells.slice(y * GRID, (y + 1) * GRID)).slice(1, -1)}`).join(',\n')}\n      ]\n    }`;
  return `{\n  "about": ${JSON.stringify(about)},\n  "picture": [1280, 720],\n  "grid": ${GRID},\n  "weatherSeconds": ${TIME},\n  "views": {\n${Object.entries(views).map(one).join(',\n')}\n  }\n}\n`;
}

const browser = await chromium.launch({
  args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-angle=vulkan', '--ignore-gpu-blocklist', '--autoplay-policy=no-user-gesture-required', ...(process.env.CHROMIUM_ARGS?.split(' ').filter(Boolean) ?? [])],
});
let bad = 0;
try {
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 });
  await context.addInitScript(clock);
  const meter = await context.newPage();
  await meter.goto('about:blank');
  const runs = [];
  for (let load = 1; load <= loads; load += 1) {
    const run = await taken(context, meter, load);
    runs.push(run);
    console.log(`${loads > 1 ? `load ${load}: ` : ''}the street behind the wall, ${run.backend}, ready after ${Math.round(run.readyMs)} ms`);
    for (const line of run.said.slice(0, 12)) console.log(`  the page said ${line}`);
  }

  if (record) {
    const views = {};
    console.log('\nview         mean r g b               farthest load from it: whole, one cell');
    for (const view of VIEWS) {
      const all = runs.map((run) => run.pictures[view]);
      views[view] = mean(all);
      const far = all.map((picture) => apart(picture, views[view]));
      console.log(`${view.padEnd(11)}  ${numbers(views[view].whole)}     ${Math.max(...far.map((d) => d.whole)).toFixed(2).padStart(5)}  ${Math.max(...far.map((d) => d.cell)).toFixed(2).padStart(5)}`);
    }
    const about = `The street's views as street-views.mjs measures them: mean colours of the whole picture and of each cell of the grid. Recorded through the wall by street-views.mjs --record on ${new Date().toISOString().slice(0, 10)}: the means of ${loads} loads on ${runs[0].backend}.`;
    writeFileSync(RECORDED, written(about, views));
    console.log(`\nwritten to ${RECORDED}`);
  } else {
    const recorded = JSON.parse(readFileSync(RECORDED, 'utf8')).views;
    const [{ pictures }] = runs;
    const table = {};
    console.log(`\nview         mean r g b               recorded r g b           apart (${WHOLE})   worst cell apart (${CELL})`);
    for (const view of VIEWS) {
      const d = apart(pictures[view], recorded[view]);
      const ok = d.whole <= WHOLE && d.cell <= CELL;
      if (!ok) bad += 1;
      table[view] = { ...pictures[view], apart: d.whole, worstCell: d.cell, ok };
      console.log(`${view.padEnd(11)}  ${numbers(pictures[view].whole)}     ${numbers(recorded[view].whole)}     ${d.whole.toFixed(2).padStart(5)}         ${d.cell.toFixed(2).padStart(5)}   ${ok ? 'ok' : 'APART'}`);
    }
    if (out) writeFileSync(join(out, 'measured.json'), JSON.stringify({ backend: runs[0].backend, views: table }));
    console.log(bad === 0 ? '\nthe street looks as recorded in every view' : `\n${bad} view(s) apart from the recorded look`);
  }
} catch (error) {
  bad += 1;
  console.log(`FAILED: ${error.message ?? error}`);
} finally {
  await browser.close();
}
process.exit(bad === 0 ? 0 : 1);
