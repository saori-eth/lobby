// Pictures that the graphics card presses (packages/engine/extras/paint/Press.ts), in a real browser: only a graphics card can say whether a block is written as it
// reads it. Every way to write one is tried, then parts that lie beside each other, that move and that are made anew, and all sizes down to a pixel.
//
// Run from the repository root, with a dev server of the same tree in MV_WEB_URL (./web-url.mjs):
//
//   MV_WEB_URL=http://127.0.0.1:<port> CHROMIUM_ARGS='--enable-unsafe-webgpu --enable-features=Vulkan --use-angle=vulkan --ignore-gpu-blocklist' node apps/web/tests/press.mjs
//
// That tries the kind of block that the graphics card has, which on a computer is mostly BC7. The kind that phones have, ASTC, is tried without a graphics card:
//
//   CHROMIUM_ARGS='--enable-unsafe-webgpu --use-webgpu-adapter=swiftshader --use-angle=swiftshader --enable-unsafe-swiftshader'
//
// CHROMIUM_PATH is the browser if it is not Playwright's own. Exits 0 if it passes, 1 if not, and 2 if there is nothing to press with.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { NOT_RUN, webUrl } from './web-url.mjs';

const require = createRequire(import.meta.url), url = await webUrl();
const { chromium } = (() => { try { return require('playwright'); } catch { return require('playwright-core'); } })();
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH, args: (process.env.CHROMIUM_ARGS ?? '').split(' ').filter(Boolean) });
try {
  const page = await browser.newPage();
  page.setDefaultTimeout(300_000);
  page.on('pageerror', (error) => console.error(error.message));
  await page.goto(`${url}tests/press.html`);
  await page.waitForFunction(() => document.title === 'ready');
  const format = await page.evaluate(() => window.test?.format);
  if (format === undefined) {
    console.error('not run: this browser has no WebGPU that can press');
    process.exitCode = NOT_RUN;
  } else {
    const ask = (what) => page.evaluate((name) => window.test[name](), what), off = await ask('blocks');
    console.log('the most that a number is off, by kind of block:', off);
    // Between two colours there are sixteen places on a computer and eight on a phone, so a pixel may be half of one step away, and its colours a little more. Where one number goes its own
    // way, a block that is off by less than `ALONE` stays as it is, which one number by itself may be as many as 14 of.
    for (const [kind, most] of Object.entries(off)) assert.ok(most <= (kind === 'between two colours' ? 24 : kind.endsWith('way') ? 14 : 2), `${kind}: ${most}`);
    assert.deepEqual(await ask('parts'), [0, 0, 0], 'pixels of a wrong colour beside each other, once some moved, and once others were made anew');
    assert.ok(await ask('moves') < 8);
    assert.ok(await ask('whole') <= 2);
    assert.deepEqual(await page.evaluate(() => window.test.errors), []);
    console.log(`all of it holds (${{ 36492: 'BC7', 37808: 'ASTC' }[format] ?? format})`);
  }
} finally {
  await browser.close();
}
