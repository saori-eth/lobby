// Checks the interior's scene (src/runtime/scene.ts) alone in a real browser with a real GPU.
//
// The page imports the scene's source as the dev server serves it, and this test answers the page's
// request for src/runtime/materials.ts with tests/runtime/scene-standin-materials.js, so the scene runs
// under a stand-in mirror the page builds by hand (tests/runtime/scene-page.js) and needs nothing of the
// rest of the runtime. The test writes no file under the dev server's root: a file that changes there
// has the server reload every page it serves, the dev world's too.
//
// What it checks:
//   warm      warmStep admits at most one material a frame, leaves the renderer as it found it after
//             every step, and ends with everything admitted.
//   first     the first pictures after enter(): how long each took, beside the first picture of the same
//             scene drawn with nothing got ready (printed; judged only as "not above 50 ms").
//   state     the renderer after leave() is what it was before enter().
//   picture   four views drawn through the scene are the pictures a plain three setup draws that leaves
//             tone mapping and sRGB to the renderer: the largest and the mean difference of a channel.
//   mirror    with only the road and three bright things, from twelve places of a moving camera: the pixel
//             where the mirror image of each thing lies has that thing's colour, so the mirror shows the
//             scene the right way up and the right way round.
//   later     things and lights added later are warmed one a frame outside, and join one a frame inside;
//             textures go to the GPU ahead of their material, eight million texels a frame.
//   limits    a second mirror at another height, glows beyond the most, sceneColor outside the final colour.
//   sound     a voice is heard between enter() and leave() only.
//
// Run beside the dev world, whose server serves this directory:
//
//   NODE_PATH=/path/to/node_modules/with/playwright node apps/web/tests/runtime/scene.mjs
//
// Environment:
//   MV_WEB_URL  the dev server. Default http://127.0.0.1:7701/
//   MV_SHOTS    a directory: the pictures are saved there as PNG, for looking at.
//
// Exits 0 if every check passes, 1 otherwise.

import { mkdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const BASE = process.env.MV_WEB_URL ?? 'http://127.0.0.1:7701/';
const SHOTS = process.env.MV_SHOTS;
const WIDTH = 640, HEIGHT = 360;
const VIEWS = ['front', 'left', 'low', 'high'];

const STANDIN = readFileSync(join(HERE, 'scene-standin-materials.js'), 'utf8');

let failed = 0;
const check = (name, ok, detail = '') => { if (!ok) failed += 1; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? `  ${detail}` : ''}`); };
const bytes = (b64) => new Uint8Array(Buffer.from(b64, 'base64'));
const at = (px, [x, y]) => { const i = (y * WIDTH + x) * 4; return [px[i], px[i + 1], px[i + 2]]; };
const inside = (p) => p && p[0] >= 2 && p[0] < WIDTH - 2 && p[1] >= 2 && p[1] < HEIGHT - 2;

const browser = await chromium.launch({ args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-angle=vulkan', '--ignore-gpu-blocklist', '--autoplay-policy=no-user-gesture-required'] });
try {
  const open = async (query) => {
    const page = await browser.newPage({ viewport: { width: WIDTH, height: HEIGHT }, deviceScaleFactor: 1 });
    page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') console.log(`  [page ${m.type()}] ${m.text().slice(0, 300)}`); });
    await page.route(/\/src\/runtime\/materials\.ts/, (route) => route.fulfill({ contentType: 'text/javascript', body: STANDIN }));
    page.on('pageerror', (e) => console.log(`  [page threw] ${String(e).slice(0, 400)}`));
    await page.goto(`${BASE}tests/runtime/scene.html?${query}`);
    await page.waitForFunction(() => window.t?.ready === true, null, { timeout: 60000 });
    return page;
  };
  const save = async (page, name) => { if (SHOTS) { mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: join(SHOTS, `${name}.png`) }); } };

  // ---------- warm ----------
  const page = await open('mode=runtime');
  const before = await page.evaluate(() => { window.t.add(); return window.t.state(); });
  const warm = await page.evaluate(() => window.t.warm());
  console.log(`     warm pass: ${warm.steps} steps, ${warm.totalMs} ms in all, longest ${warm.longestMs} ms; steps (ms): ${warm.list.join(' ')}`);
  check('warm: ends warm with every material admitted', warm.warm && warm.visible === warm.of, `${warm.visible} of ${warm.of}`);
  check('warm: at most one material a step', warm.mostAdmitted <= 1, `most ${warm.mostAdmitted}`);
  check('warm: the renderer is as it was after every step', warm.stateKept);
  check('warm: the renderer is as it was before', JSON.stringify(await page.evaluate(() => window.t.state())) === JSON.stringify(before));

  // ---------- first pictures ----------
  const frames = await page.evaluate(async () => { window.t.enter(); return window.t.frames(6); });
  console.log(`     pictures after enter(), call/done ms: ${frames.map((f) => `${f.call}/${f.done}`).join('  ')}`);
  check('first: the first picture after the warm pass is not a long frame', frames[0].done < 50, `${frames[0].done} ms (later ones about ${frames.at(-1).done} ms)`);
  const entered = await page.evaluate(() => window.t.state());
  check('state: inside, shadow maps are on and nothing else changed', entered.shadows === true && JSON.stringify({ ...entered, shadows: before.shadows, shadowType: before.shadowType }) === JSON.stringify(before), JSON.stringify(entered));

  // ---------- pictures, and the mirror ----------
  const mine = {};
  for (const view of VIEWS) {
    mine[view] = bytes(await page.evaluate((v) => window.t.shot(v), view));
    await save(page, `runtime-${view}`);
  }
  await page.evaluate(() => window.t.leave());
  check('state: after leave() the renderer is what it was before enter()', JSON.stringify(await page.evaluate(() => window.t.state())) === JSON.stringify(before), JSON.stringify(await page.evaluate(() => window.t.state())));

  const plain = await open('mode=plain');
  const first = await plain.evaluate(() => window.t.first);
  console.log(`     the same scene with nothing got ready: its first picture took ${first.call} ms in the call, ${first.done} ms until the GPU had done it`);
  for (const view of VIEWS) {
    const theirs = bytes(await plain.evaluate((v) => window.t.shot(v), view));
    await save(plain, `plain-${view}`);
    let most = 0, sum = 0, over = 0;
    for (let i = 0; i < theirs.length; i += 4) for (let c = 0; c < 3; c++) { const d = Math.abs(theirs[i + c] - mine[view][i + c]); sum += d; if (d > most) most = d; if (d > 3) over += 1; }
    check(`picture: ${view} is the plain setup's`, over <= 0.0001 * theirs.length * 0.75, `largest difference ${most} of 255, mean ${(sum / (theirs.length * 0.75)).toFixed(3)}, ${over} channel values differ by more than 3`);
  }
  await plain.close();

  // ---------- the mirror, from a camera that moves ----------
  // Only the road and three bright plain things, and no light: what the road shows is the mirror.
  {
    const bare = await open('mode=runtime&count=0&lights=0');
    await bare.evaluate(async () => { window.t.add(); window.t.world({ post: null }); await window.t.warm(); window.t.enter(); });
    const wants = { red: (c) => c[0] > c[1] + 50 && c[0] > c[2] + 50, blue: (c) => c[2] > c[0] + 50 && c[2] > c[1] + 50, top: (c) => c[0] > c[2] + 50 && c[1] > c[2] + 50 };
    // The things themselves are so bright that the screen shows them nearly white: only their leading colour is asked of them.
    const bright = { red: (c) => c[0] > 100 && c[0] >= c[1] && c[0] >= c[2], blue: (c) => c[2] > 100 && c[2] >= c[0] && c[2] >= c[1], top: (c) => c[0] > 100 && c[1] > 100 && c[0] >= c[2] };
    let looked = 0, wrong = 0;
    const said = [];
    for (let i = 0; i < 12; i++) {
      const angle = -0.9 + i * 0.16, radius = 8 + (i % 3), height = 0.6 + (i % 4) * 0.9, name = `orbit${i}`;
      const eye = [Math.sin(angle) * radius, height, Math.cos(angle) * radius - 3], look = [0, 1 + (i % 2) * 0.5, -3];
      const got = await bare.evaluate(async ([n, e, l]) => { window.t.view(n, e, l, 55); return { px: await window.t.shot(n), marks: window.t.marks(n) }; }, [name, eye, look]);
      const px = bytes(got.px);
      if (i % 4 === 1) await save(bare, `mirror-${name}`);
      for (const [mark, want] of Object.entries(wants)) {
        const { itself, mirrored } = got.marks[mark];
        if (!inside(itself) || !inside(mirrored)) continue;
        looked += 1;
        const seen = at(px, itself), shown = at(px, mirrored);
        if (!bright[mark](seen) || !want(shown)) { wrong += 1; said.push(`${name} ${mark}: itself ${seen} at ${itself}, in the mirror ${shown} at ${mirrored}`); }
      }
    }
    check('mirror: from twelve places of a moving camera, each bright thing is shown where its mirror image lies', looked >= 24 && wrong === 0, `${looked} looked at, ${wrong} wrong${said.length ? ': ' + said.slice(0, 4).join('; ') : ''}`);
    await bare.close();
  }

  // ---------- later ----------
  const more = await page.evaluate(async () => { window.t.addThing(-2); window.t.addThing(-1); window.t.addThing(0); const w = await window.t.warm(); return w; });
  check('later: three new materials outside are admitted one a step', more.warm && more.mostAdmitted === 1 && more.visible === more.of, `${more.steps} steps, longest ${more.longestMs} ms, ${more.visible} of ${more.of}`);
  const lit = await page.evaluate(async () => { window.t.addLight(); const w = await window.t.warm(); return w; });
  check('later: a new light outside has every material admitted again, one a step', lit.warm && lit.mostAdmitted === 1 && lit.steps >= lit.of && lit.visible === lit.of, `${lit.steps} steps, longest ${lit.longestMs} ms, ${lit.totalMs} ms in all`);
  const after = await page.evaluate(async () => { window.t.enter(); return window.t.frames(3); });
  console.log(`     pictures after a new light was warmed, call/done ms: ${after.map((f) => `${f.call}/${f.done}`).join('  ')}`);
  check('later: the first picture after a new light was warmed is not a long frame', after[0].done < 50, `${after[0].done} ms`);
  const joined = await page.evaluate(async () => { window.t.addThing(1); window.t.addThing(2); window.t.addThing(3); return window.t.frames(5); });
  check('later: three new materials inside join one a picture', joined.map((f) => f.of - f.visible).join('') === '21000', `still hidden after each picture: ${joined.map((f) => f.of - f.visible).join(' ')}; call/done ms ${joined.map((f) => `${f.call}/${f.done}`).join('  ')}`);
  const big = await page.evaluate(async () => { window.t.leave(); window.t.addTextured(2048, -3); const w = await window.t.warm(); return w; });
  check('later: a material with three textures of 2048 x 2048 (12.6 million texels) waits two steps for them', big.warm && big.admits.startsWith('001'), `admitted by step: ${big.admits}; steps (ms): ${big.list.join(' ')}`);

  // ---------- limits ----------
  const limits = await page.evaluate(async () => {
    const t = window.t, out = {};
    const n = t.reports.length;
    const a = t.scene.special.mirror(0.004, 0.5, null), b = t.scene.special.mirror(2, 0.5, null);
    out.secondMirror = t.reports.slice(n).map((r) => r.join('|'));
    out.sameMirror = a === b;
    try { t.scene.special.sceneColor(); out.sceneColor = 'given'; } catch (e) { out.sceneColor = e.message; }
    try { t.scene.special.bloom(null, 1, 1, 1); out.bloom = 'given'; } catch (e) { out.bloom = e.message; }
    const m = t.reports.length;
    t.world({ post: [{ o: 'standin', s: 'greedy' }] }); await t.warm();
    out.greedy = t.reports.slice(m).map((r) => r.join('|'));
    const k = t.reports.length;
    t.world({ post: [{ o: 'standin', s: 'looking' }] }); await t.warm();
    out.looking = t.reports.slice(k).map((r) => r.join('|'));
    return out;
  });
  check('limits: a second mirror at another height is reported and is the first', limits.sameMirror && limits.secondMirror.length === 1 && limits.secondMirror[0].startsWith('limit|'), limits.secondMirror.join(' / '));
  check('limits: sceneColor and bloom are refused outside the final colour', limits.sceneColor !== 'given' && limits.bloom !== 'given', `${limits.sceneColor} / ${limits.bloom}`);
  check('limits: glows beyond the most are reported', limits.greedy.length === 2 && limits.greedy.every((r) => r.startsWith('limit|')), limits.greedy.join(' / '));
  check('limits: a mirror in the final colour is refused, and the picture goes on plain', limits.looking.length === 1 && limits.looking[0].startsWith('material-failed|'), limits.looking.join(' / '));

  // ---------- other settings: looked at, and the state again ----------
  await page.evaluate(async () => { window.t.world({ post: [{ o: 'standin', s: 'inverted' }], tone: 'none', backgroundNode: [{ o: 'standin', s: 'sky' }], fog: null, num: { shadows: 0 } }); await window.t.warm(); window.t.enter(); await window.t.shot('front'); });
  await save(page, 'runtime-other-settings');
  const noShadows = await page.evaluate(() => window.t.state().shadows);
  const byTable = bytes(await page.evaluate(async () => { window.t.world(); return window.t.shot('front'); }));
  const byNumbers = bytes(await page.evaluate(async () => { window.t.world({ post: null, num: { bloomStrength: 0.38, bloomRadius: 0.6, bloomThreshold: 1.1 } }); return window.t.shot('front'); }));
  await save(page, 'runtime-bloom-by-numbers');
  { let most = 0; for (let i = 0; i < byNumbers.length; i += 4) for (let c = 0; c < 3; c++) most = Math.max(most, Math.abs(byNumbers[i + c] - byTable[i + c]));
    check('picture: glow by the numbers is the picture of the same glow as a table', most <= 3, `largest difference ${most} of 255`); }
  await page.evaluate(() => window.t.world({ num: { shadows: 0 } }));
  const noShadows2 = await page.evaluate(() => window.t.state().shadows);
  await page.evaluate(() => window.t.leave());
  check('state: shadows 0 is kept inside, and leave() puts the renderer back again', noShadows === false && noShadows2 === false && JSON.stringify(await page.evaluate(() => window.t.state())) === JSON.stringify(before));

  // ---------- sound ----------
  const sound = await page.evaluate(async () => {
    const t = window.t, log = [];
    const real = AudioContext.prototype.createBufferSource;
    AudioContext.prototype.createBufferSource = function () { const s = real.call(this); const start = s.start.bind(s), stop = s.stop.bind(s); s.start = (...a) => { log.push('start'); start(...a); }; s.stop = (...a) => { log.push('stop'); stop(...a); }; return s; };
    const samples = new Float32Array(24000).map((_, i) => Math.sin(i / 20) * 0.1);
    t.other({ k: 'sound', id: 1, rate: 48000, channels: [samples] });
    t.other({ k: 'voice', id: 1, sound: 1, loop: true, gain: 0.5, rate: 1 });
    const outside = log.join(',');
    t.enter(); const inside = log.join(',');
    t.other({ k: 'voice', id: 1, sound: 1, loop: true, gain: 5, rate: 1 });
    t.other({ k: 'voice', id: 2, sound: 1, loop: false, gain: 1, rate: 2 });
    const two = log.join(',');
    t.leave(); const left = log.join(',');
    t.enter(); const again = log.join(',');
    t.other({ k: 'drop', what: 'sound', ids: [1] }); const dropped = log.join(',');
    t.leave();
    AudioContext.prototype.createBufferSource = real;
    return { outside, inside, two, left, again, dropped };
  });
  check('sound: nothing is heard outside; a loop starts at enter(), stops at leave(), starts again; a single sound is not heard twice; a dropped sound stops',
    sound.outside === '' && sound.inside === 'start' && sound.two === 'start,start' && sound.left === 'start,start,stop,stop' && sound.again === 'start,start,stop,stop,start' && sound.dropped === 'start,start,stop,stop,start,stop', JSON.stringify(sound));

  await page.evaluate(() => window.t.dispose());
  check('state: after dispose() the renderer is what it was', JSON.stringify(await page.evaluate(() => window.t.state())) === JSON.stringify(before));
  await page.close();
} finally {
  await browser.close();
}
console.log(failed ? `${failed} failed` : 'all passed');
process.exit(failed ? 1 : 0);
