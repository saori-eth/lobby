// Checks the interior's scene (packages/engine/sandbox/scene.ts) alone in a real browser with a real GPU.
//
// The page imports the scene's source as the dev server serves it, and this test answers the page's
// request for packages/engine/sandbox/materials.ts with tests/runtime/scene-standin-materials.js, so the scene runs
// under a stand-in mirror the page builds by hand (tests/runtime/scene-page.js) and needs nothing of the
// rest of the runtime. The test writes no file under the dev server's root: a file that changes there
// has the server reload every page it serves, the dev world's too.
//
// One part is not of the scene alone: `restless` runs whole programs behind the wall on the check page
// (runtime-check.html), since what is checked there is what packages/engine/sandbox/program.ts does with a scene
// that never becomes warm. The programs are texts in this file: the test answers the page's request
// for the text of tests/runtime/programs/calm/main.js with one of them.
//
// What it checks:
//   warm      warmStep admits at most one material a frame and has three build at most one shader of
//             the scene's materials a frame (one material, in one kind of picture: the scene, the
//             mirror's picture, the shadow maps); asks for the pipelines of the scene's materials in
//             the background and waits for none; leaves the renderer as it found it after every step;
//             and ends with everything admitted.
//   first     the first pictures after enter() build nothing of the scene and ask for no pipeline of
//             it: what is made then is the last steps for the screen, three builds at the most. How
//             long each took, beside the first picture of the same scene drawn with nothing got ready
//             (printed; judged only as "not above 50 ms").
//   state     the renderer after leave() is what it was before enter().
//   picture   four views drawn through the scene are the pictures a plain three setup draws that leaves
//             tone mapping and sRGB to the renderer: the largest and the mean difference of a channel.
//   mirror    with only the road and three bright things, from twelve places of a moving camera: the pixel
//             where the mirror image of each thing lies has that thing's colour, so the mirror shows the
//             scene the right way up and the right way round.
//   later     things and lights added later are warmed a unit a frame outside, and join one a frame
//             inside; textures go to the GPU ahead of their material, eight million texels a frame at
//             the most; a mirror that comes after everything else was warmed has the others built for
//             its picture one a frame, and the first picture inside builds nothing then either.
//   layouts   one material on twenty-four things whose geometries each have an attribute of another
//             name, which is twenty-four shaders for each kind of picture: no step builds more than one.
//   passes    with a depth pass that shows the main view's things too, and a colour pass through the eye in
//             which a thing shows the mirror: the warm pass builds at most one shader a step, waits for no
//             pipeline, and becomes warm; the first pictures inside build nothing, and the colour pass holds
//             what is drawn into it alone. With a floor in that pass that is all mirror, the pass shows a
//             bright thing where its mirror image lies, and the main view, whose road shows the mirror too,
//             is the picture it is without passes. A pass of three things that comes while a visitor is
//             inside and is drawn once holds all three when they have joined, one a picture.
//   hurry     a program that sends another final colour before every step has it built once, not every
//             step, and the scene is warm meanwhile; once it leaves the final colour alone the last one
//             is built, and the pictures inside build nothing. One sent in a hurry a single time is
//             waited for.
//   restless  while a program changes its lights before every step no step builds more than one
//             shader, and the scene is not warm; left alone it becomes warm and was never restless.
//             Through the wall: a program that goes on changing its lights, the kind of its fog or
//             its environment with a timer after `init` returned does not stay "starting": `create`
//             fails and says why, and its sandbox is gone. One that changes its lights a few times
//             and then stops becomes ready.
//   gone      a scene disposed while pipelines are still compiling in the background says nothing: no
//             error, no warning, no promise left rejected.
//   refused   a pipeline the GPU refuses in the background is said by three, once; the scene becomes
//             warm all the same, nothing is thrown and no promise is left rejected, and the pictures
//             inside do not ask for it again.
//   people    the other people inside, for the ghost and for the humanoid. With no tone mapping and an
//             exposure of 1 they look as on the street, before grounds from black to nearly white and
//             before a sky (the mean difference of a channel where somebody is drawn, and the share of
//             pixels that are far off), and exposure and tone mapping do to them what they do to all
//             else. Alone they give no glow. A wall hides them, a pane of glass before them tints them
//             and one behind them does not, fog takes them, and the planar mirror shows them. The first
//             of them to come has nothing built, for the picture or for the mirror's. `people` of the
//             world's numbers takes those the program knows out and brings them back while they are there,
//             and leaves whom it does not know. Nothing of them is left on the graphics card when the
//             interior is gone.
//   grain     on a flat background, grain varies across diagonals and from picture to picture.
//   depth     the distance and the place a table reads of the scene are the right ones, in the final colour
//             and on a clear surface, with contact shadows and smooth edges and without. A contact shadow
//             lies beside what stands before a wall and not on the open wall. Switching them on and off builds
//             no material anew and leaves nothing on the graphics card, and with both on a picture at
//             rest stays at rest.
//   limits    a second mirror at another height, glows beyond the most, sceneColor outside the final colour.
//   sound     a voice is heard between enter() and leave() only.
//
// Run beside the dev world, whose server serves this directory:
//
//   NODE_PATH=/path/to/node_modules/with/playwright node apps/web/tests/runtime/scene.mjs
//
// Environment:
//   MV_WEB_URL  the dev server of this tree, which must run (../web-url.mjs).
//   MV_SHOTS    a directory: the pictures are saved there as PNG, for looking at.
//
// Exits 0 if every check passes, 1 otherwise.

import { mkdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { webUrl } from '../web-url.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const BASE = await webUrl();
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
  /** What each page said that it should not have: errors, warnings, and what it threw or left rejected. */
  const said = new Map();
  const open = async (query) => {
    const page = await browser.newPage({ viewport: { width: WIDTH, height: HEIGHT }, deviceScaleFactor: 1 });
    const problems = [];
    said.set(page, problems);
    page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') { problems.push(m.text().slice(0, 300)); console.log(`  [page ${m.type()}] ${m.text().slice(0, 300)}`); } });
    await page.route(/\/sandbox\/materials\.ts/, (route) => route.fulfill({ contentType: 'text/javascript', body: STANDIN }));
    // A promise that is rejected and never handled comes here too.
    page.on('pageerror', (e) => { problems.push(String(e).slice(0, 300)); console.log(`  [page threw] ${String(e).slice(0, 400)}`); });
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
  check('warm: a step builds for at most one material in one kind of picture, and one shader of it', warm.mostUnits <= 1 && warm.mostBuilds <= 1 && warm.units >= warm.of, `${warm.units} units for ${warm.of} materials in ${warm.steps} steps, the most in one step ${warm.mostUnits}${warm.crowded.length ? `: ${warm.crowded.join(', ')}` : ''}; ${warm.builds} shaders, the most in one step ${warm.mostBuilds}`);
  check('warm: the pipelines of the scene’s materials are asked for in the background, none is waited for', warm.background > 0 && warm.waited === 0, `${warm.background} in the background, ${warm.waited} waited for`);
  check('warm: the renderer is as it was after every step', warm.stateKept);
  check('warm: the renderer is as it was before', JSON.stringify(await page.evaluate(() => window.t.state())) === JSON.stringify(before));

  // ---------- first pictures ----------
  const frames = await page.evaluate(async () => { window.t.enter(); return window.t.frames(6); });
  console.log(`     pictures after enter(), call/done ms: ${frames.map((f) => `${f.call}/${f.done}`).join('  ')}`);
  check('first: the first picture after the warm pass is not a long frame', frames[0].done < 50, `${frames[0].done} ms (later ones about ${frames.at(-1).done} ms)`);
  {
    const sum = (key) => frames.reduce((a, f) => a + f[key], 0), others = frames.flatMap((f) => f.others);
    check('first: the pictures after the warm pass build nothing of the scene and ask for no pipeline of it', sum('builds') === 0 && sum('waited') === 0 && sum('background') === 0, `${sum('builds')} builds, ${sum('waited') + sum('background')} pipelines`);
    // The last steps are drawn to the screen for the first time, and three sets the glow's two quads up again with them.
    check('first: what the first picture makes is the last steps for the screen, three builds at the most, and nothing after it', frames[0].others.length <= 3 && frames.slice(1).every((f) => f.others.length === 0 && f.builds === 0), `the first picture asked for ${frames[0].others.join(', ') || 'nothing'}; later ones for ${others.length - frames[0].others.length} more`);
  }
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
  {
    // Two of these textures are more than a frame's texels, so each goes in a step of its own; the material joins with the last one, or in the step after it if that one took the frame's share of time.
    const first = big.handed.indexOf('1'), joined = big.admits.indexOf('1');
    check('later: a material with three textures of 2048 x 2048 (12.6 million texels) waits two steps for them', big.warm && first >= 0 && big.handed.slice(first, first + 3) === '111' && !/[^0]/.test(big.handed.slice(first + 3)) && (joined === first + 2 || joined === first + 3), `textures handed over by step: ${big.handed}; admitted by step: ${big.admits}; steps (ms): ${big.list.join(' ')}`);
  }

  // ---------- a mirror that comes later ----------
  {
    const late = await open('mode=runtime');
    const without = await late.evaluate(async () => { window.t.add(false); return window.t.warm(); });
    const withRoad = await late.evaluate(async () => { window.t.addRoad(); return window.t.warm(); });
    check('later: a mirror that comes after everything else was warmed has every material built for its picture, one a step', without.warm && withRoad.warm && withRoad.mostUnits <= 1 && withRoad.units >= withRoad.of - 1 && withRoad.waited === 0, `before the road ${without.units} units in ${without.steps} steps; with it ${withRoad.units} more units in ${withRoad.steps} steps, the most in one step ${withRoad.mostUnits}, longest step ${withRoad.longestMs} ms`);
    const inside = await late.evaluate(async () => { window.t.enter(); return window.t.frames(3); });
    check('later: the first pictures after that build nothing of the scene', inside.every((f) => f.builds === 0 && f.waited === 0 && f.background === 0), `builds by picture: ${inside.map((f) => f.builds).join(' ')}; call/done ms ${inside.map((f) => `${f.call}/${f.done}`).join('  ')}`);
    await late.close();
  }

  // ---------- the passes of a block's materials ----------
  {
    /** The settings of a pass that is drawn through the eye, and of one drawn from above. */
    const VIEW = (slot, once) => [slot, 0, 0, 0, 0, 1, 0.1, 80, 0, once], ABOVE = [1, 256, 20, 5, 8, 5, 0.1, 40, 1, 0];
    const THINGS = [[[-2, 1.5, 0], [4, 0.1, 0.1]], [[0, 1.5, 0], [0.1, 4, 0.1]], [[2, 1.5, 0], [0.1, 0.1, 4]]];
    /** Whether the screen shows each of the three things where it is, in its colour. */
    const held = async (page) => {
      // three draws the scene once a frame: a view other than the last picture's is there from the next frame on.
      const px = bytes(await page.evaluate(async () => { await window.t.frames(1, 'screen'); return window.t.shot('screen'); }));
      const seen = (await page.evaluate((points) => window.t.where('screen', points), THINGS.map(([point]) => point))).map((point) => at(px, point));
      return { px, ok: seen.every((c, i) => c[i] > c[(i + 1) % 3] + 50 && c[i] > c[(i + 2) % 3] + 50), seen: seen.map((c) => c.join(',')).join('  ') };
    };
    /** Adds things to both passes, a floor that is all mirror and one thing that shows it in the colour pass or none, and the two screens that read the passes. */
    const add = (page, mirrored) => page.evaluate(([things, view, above, mirrored]) => {
      window.t.add();
      things.forEach(([point, color], i) => { window.t.addToPass(2, point, color, mirrored && i === 1); window.t.addToPass(1, point, color); });
      if (mirrored) window.t.addPoolToPass(2);
      window.t.addScreen(true, above);
      window.t.addScreen(false, view);
    }, [THINGS, VIEW(2, 0), ABOVE, mirrored]);
    for (const mirrored of [false, true]) {
      const made = await open('mode=runtime'), what = mirrored ? 'passes, one of which shows the mirror' : 'passes';
      await add(made, mirrored);
      const got = await made.evaluate(async () => { const warm = await window.t.warm(); window.t.enter(); return { warm, frames: await window.t.frames(4) }; });
      check(`${what}: what is drawn into them is built one shader a step, in the background, before the scene is warm`, got.warm.warm && got.warm.visible === got.warm.of && got.warm.mostBuilds <= 1 && got.warm.mostUnits <= 1 && got.warm.mostAdmitted <= 1 && got.warm.waited === 0 && got.warm.stateKept,
        `${got.warm.builds} shaders in ${got.warm.steps} steps, the most in one step ${got.warm.mostBuilds}, ${got.warm.waited} pipelines waited for; longest step ${got.warm.longestMs} ms`);
      check(`${what}: the first pictures inside build nothing of the scene, for a pass or for the main view`, got.frames.every((f) => f.builds === 0 && f.waited === 0 && f.background === 0) && got.frames[0].others.length <= 3 && got.frames.slice(1).every((f) => f.others.length === 0),
        `builds by picture: ${got.frames.map((f) => f.builds).join(' ')}; pipelines of other things in the first: ${got.frames[0].others.join(', ') || 'none'}; call/done ms ${got.frames.map((f) => `${f.call}/${f.done}`).join('  ')}`);
      const whole = await held(made);
      await save(made, mirrored ? 'passes-mirror' : 'passes');
      check(`${what}: a colour pass holds the things that are drawn into it alone`, whole.ok, whole.seen);
      if (mirrored) {
        // The red box is the one bright thing whose mirror image nothing stands before in this view.
        const { mirrored: place } = (await made.evaluate(() => window.t.marks('screen'))).red, shown = at(whole.px, place);
        check(`${what}: the mirror in the pass shows a bright thing where its mirror image lies`, shown[0] > shown[1] + 50 && shown[0] > shown[2] + 50, `the red box ${shown} at ${place}`);
      }
      // From here neither screen is seen: the picture is the one the same view gives without passes.
      const left = bytes(await made.evaluate(async () => { await window.t.frames(1, 'left'); return window.t.shot('left'); }));
      await save(made, `${mirrored ? 'passes-mirror' : 'passes'}-left`);
      let most = 0, over = 0;
      for (let i = 0; i < left.length; i += 4) for (let c = 0; c < 3; c++) { const d = Math.abs(left[i + c] - mine.left[i + c]); if (d > most) most = d; if (d > 3) over += 1; }
      check(`${what}: the main view is the picture it is without passes`, over <= 0.0001 * left.length * 0.75, `largest difference ${most} of 255, ${over} channel values differ by more than 3`);
      await made.close();
    }

    // Drawn once through the eye, it keeps the view it is drawn from: the one it is looked at from.
    const late = await open('mode=runtime');
    const joined = await late.evaluate(async ([things, view]) => {
      window.t.add(); await window.t.warm(); window.t.enter(); await window.t.frames(2, 'screen');
      for (const [point, color] of things) window.t.addToPass(2, point, color);
      window.t.addScreen(false, view);
      return window.t.frames(8, 'screen');
    }, [THINGS, VIEW(2, 1)]);
    const all = await held(late);
    check('passes: one that is drawn once and comes while a visitor is inside holds everything that was to be in it', all.ok && joined.at(-1).visible === joined.at(-1).of, `${all.seen}; still hidden after each picture: ${joined.map((f) => f.of - f.visible).join(' ')}`);
    await late.close();
  }

  // ---------- one material on things of many layouts, and a final colour sent in a hurry ----------
  {
    const many = await open('mode=runtime');
    const LAYOUTS = 24;
    const first = await many.evaluate(async (n) => { window.t.add(); window.t.scene.started(); const base = await window.t.warm(); window.t.addLayouts(n); return { base, layouts: await window.t.warm() }; }, LAYOUTS);
    const { base, layouts } = first;
    check('layouts: one material on things of twenty-four layouts is built one shader a step', base.warm && layouts.warm && layouts.mostBuilds <= 1 && layouts.builds >= LAYOUTS && layouts.waited === 0 && layouts.visible === layouts.of,
      `${layouts.builds} shaders in ${layouts.steps} steps, the most in one step ${layouts.mostBuilds}; longest step ${layouts.longestMs} ms`);

    // The scene's own final colour was sent seconds ago, so the first other one is built at once; the rest come in a hurry.
    // Then ninety steps with none: after a second of them the last one sent is built, which is one chain of shaders.
    const hurried = await many.evaluate(() => window.t.run(90, 'post'));
    const calmed = await many.evaluate(() => window.t.run(90));
    const chain = calmed.otherBuilds;
    check('hurry: a final colour sent anew before every step is built once, and the scene is warm meanwhile', chain >= 1 && hurried.otherBuilds <= chain && hurried.builds === 0 && hurried.warmSteps >= 60 && !hurried.restless,
      `${hurried.otherBuilds} shaders of the final colour in ${hurried.steps} steps (one chain is ${chain}), the most in one step ${hurried.mostOtherBuilds}; warm after ${hurried.warmSteps} of them`);
    check('hurry: left alone, the last final colour sent is built, once', calmed.warm && chain >= 1 && calmed.mostOtherBuilds === chain && calmed.builds === 0, `${chain} shaders in the ${calmed.steps} steps after, all in one step: ${calmed.mostOtherBuilds === chain}; warm at the end: ${calmed.warm}`);
    // Two more, a step apart: the first comes after a rest and is built at once, the second in a hurry, a single time. The scene waits for that one.
    const once = await many.evaluate(async () => { const two = await window.t.run(2, 'post'); const rest = await window.t.warm(); return { soon: two.warmSteps, first: two.otherBuilds, second: rest.otherBuilds, warm: rest.warm, steps: rest.steps }; });
    check('hurry: a final colour sent in a hurry a single time is waited for, and built before the scene is warm', once.soon === 0 && once.first === chain && once.second === chain && once.warm, `the first built at once (${once.first} shaders); not warm until the second was built ${once.steps} steps later (${once.second} shaders)`);
    const inside = await many.evaluate(async () => { window.t.enter(); return window.t.frames(3); });
    check('layouts, hurry: the first pictures inside build nothing of the scene, and no final colour', inside.every((f) => f.builds === 0 && f.waited === 0 && f.background === 0) && inside[0].otherBuilds <= 3 && inside.slice(1).every((f) => f.otherBuilds === 0),
      `shaders of the scene by picture: ${inside.map((f) => f.builds).join(' ')}; of other things: ${inside.map((f) => f.otherBuilds).join(' ')}; call/done ms ${inside.map((f) => `${f.call}/${f.done}`).join('  ')}`);

    // ---------- lights that change for ever ----------
    const turning = await many.evaluate(async () => { window.t.leave(); await window.t.warm(); window.t.scene.started(); return window.t.run(60, 'lights'); });
    const still = await many.evaluate(() => window.t.warm());
    check('restless: while the lights change before every step, no step builds more than one shader and the scene is not warm; left alone it becomes warm', turning.mostBuilds <= 1 && turning.mostUnits <= 1 && turning.warmSteps === 0 && !turning.restless && still.warm && !still.restless && still.mostBuilds <= 1,
      `changing: most shaders in a step ${turning.mostBuilds}, warm after ${turning.warmSteps} of ${turning.steps} steps; then warm after ${still.steps} steps`);
    await many.close();
  }

  // ---------- programs that never let their picture be ready, through the wall ----------
  {
    // Twenty lit things, and what `after` does once `init` has returned. A program gets no frame() while nobody is inside, so these use timers.
    const program = (after) => `import * as THREE from 'three';
import { scene, world, flush } from 'mv';
let n = 0, lamp = null;
export function init() {
  world.set({ toneMapping: 'none' });
  scene.add(new THREE.HemisphereLight(0xffffff, 0x404040, 2));
  const box = new THREE.BoxGeometry(0.5, 0.5, 0.5);
  for (let i = 0; i < 20; i++) { const m = new THREE.Mesh(box, new THREE.MeshStandardMaterial({ color: i * 0x0c0c0c })); m.position.set(i % 5 - 2, 1 + Math.floor(i / 5), 0); scene.add(m); }
  const env = new THREE.Scene();
  env.background = new THREE.Color(0x334455);
  env.add(new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2), new THREE.MeshBasicMaterial({ color: 0xffffff })));
  env.children[0].position.set(0, 5, 0);
  const lights = () => { if (lamp) scene.remove(lamp); lamp = new THREE.PointLight(0xffffff, 5); lamp.position.set(0, 4, 0); scene.add(lamp); };
  const fog = () => { scene.fog = n % 3 === 0 ? null : n % 3 === 1 ? new THREE.Fog(0x202020, 1, 50) : new THREE.FogExp2(0x202020, 0.01); };
  const environment = () => { world.set({ environment: env }); };
  ${after}
}
export function frame() {}
`;
    const PROGRAMS = {
      'lights for ever': program('setInterval(() => { n++; lights(); flush(); }, 16);'),
      'fog for ever': program('setInterval(() => { n++; fog(); flush(); }, 16);'),
      'environment for ever': program('setInterval(() => { n++; environment(); flush(); }, 16);'),
      'lights six times': program('const t = setInterval(() => { n++; lights(); flush(); if (n === 6) clearInterval(t); }, 150);'),
    };
    const through = async (text) => {
      const page = await browser.newPage({ viewport: { width: WIDTH, height: HEIGHT }, deviceScaleFactor: 1 });
      const unhandled = [];
      page.on('pageerror', (e) => unhandled.push(String(e).slice(0, 200)));
      await page.route(/\/tests\/runtime\/programs\/calm\/main\.js\?/, (route) => route.fulfill({ contentType: 'text/javascript', body: `export default ${JSON.stringify(text)}` }));
      await page.goto(`${BASE}runtime-check.html?test=calm&outside`);
      await page.waitForFunction(() => window.check !== undefined, null, { timeout: 60000 });
      // A restless program is given up after about twenty seconds of frames.
      const ended = await page.waitForFunction(() => window.check.state !== 'starting', null, { timeout: 90000 }).then(() => true, () => false);
      // A closed sandbox's frame goes a little later (tests/runtime/wall.mjs gives it five seconds too).
      await page.waitForFunction(() => window.check.state !== 'failed' || window.check.sandboxes() === 0, null, { timeout: 5000 }).catch(() => {});
      const got = await page.evaluate(() => ({ state: window.check.state, last: window.check.reports.at(-1), sandboxes: window.check.sandboxes() }));
      await page.close();
      return { ended, unhandled, ...got };
    };
    const names = Object.keys(PROGRAMS);
    const results = await Promise.all(names.map((name) => through(PROGRAMS[name])));
    names.forEach((name, i) => {
      const r = results[i], said = `${r.state} after ${r.last?.[0]} ms: ${String(r.last?.[1]).slice(0, 120)}; sandboxes left ${r.sandboxes}${r.unhandled.length ? `; the page threw ${r.unhandled.join(' / ')}` : ''}`;
      if (name.endsWith('for ever')) check(`restless: a program that changes its ${name} after init does not stay starting: create fails and says why, and the sandbox is gone`, r.ended && r.state === 'failed' && /never ready/.test(String(r.last?.[1])) && r.sandboxes === 0 && r.unhandled.length === 0, said);
      else check(`restless: a program that changes its ${name} and then stops becomes ready`, r.ended && r.state === 'ready' && r.unhandled.length === 0, said);
    });
  }

  // ---------- gone while compiling ----------
  {
    const gone = await open('mode=runtime');
    const was = await gone.evaluate(() => window.t.state());
    // After the environment's step, eight steps admit eight units: their pipelines are out when the scene goes.
    const out = await gone.evaluate(async () => { window.t.add(); const s = await window.t.steps(10); window.t.dispose(); return s; });
    await new Promise((done) => setTimeout(done, 1500));
    const still = await gone.evaluate(() => window.t.state());
    check('gone: a scene disposed while its pipelines compile says nothing, and the renderer is what it was', out.background > 0 && !out.warm && said.get(gone).length === 0 && JSON.stringify(still) === JSON.stringify(was), `${out.background} pipelines asked for in the background before it went; the page said ${said.get(gone).length ? said.get(gone).join(' / ') : 'nothing'}`);
    await gone.close();
  }

  // ---------- a pipeline the GPU refuses ----------
  {
    const bad = await open('mode=runtime');
    const got = await bad.evaluate(async () => { window.t.add(); window.t.refuse(6); const warm = await window.t.warm(); window.t.enter(); return { warm, frames: await window.t.frames(3) }; });
    const told = said.get(bad);
    check('refused: a pipeline the GPU refuses is said by three and nothing else is; the scene becomes warm, and the pictures inside ask for no pipeline of it',
      got.warm.warm && got.warm.visible === got.warm.of && told.length >= 1 && told.every((line) => line.includes('ender pipeline creation failed')) && got.frames.every((f) => f.builds === 0 && f.waited === 0 && f.background === 0),
      `warm after ${got.warm.steps} steps, ${got.warm.visible} of ${got.warm.of} admitted; the page said: ${told.join(' / ') || 'nothing'}`);
    await bad.close();
  }

  // ---------- the other people ----------
  for (const avatar of ['ghost', 'humanoid']) {
    const room = await open(`mode=runtime&count=0&lights=0&avatar=${avatar}`);
    const bare = await room.evaluate(async () => { await window.t.loadLand(); return window.t.holds(); });
    // One wall far off to the side, so that the program has something, and no light at all.
    const set = (over = {}) => room.evaluate((o) => window.t.world({ tone: 'none', fog: null, env: 0, post: null, background: [0, 0, 0], ...o, num: { exposure: 1, vignette: 0, ...o.num } }), over);
    await room.evaluate(() => { window.t.addPane(30, -30, 1, [1, 1, 1]); window.t.view('people', [0, 1.5, 3], [0, 1.3, 0], 40); });
    await set();
    const ready = await room.evaluate(() => window.t.warm('people'));
    await room.evaluate(() => window.t.enter());
    const alone = await room.evaluate(() => window.t.frames(3, 'people'));
    await room.evaluate(() => { window.t.addPerson(-0.6, 0, 2.7); window.t.addPerson(0.55, 0, 3.9, '1370a000'); window.t.addPerson(0.25, -1.5, 0.3, 'bdf03000'); });
    const came = await room.evaluate(() => window.t.frames(4, 'people'));
    const made = (frames) => frames.reduce((sum, f) => sum + f.builds + f.otherBuilds + f.waited + f.background + f.others.length, 0);
    check(`people: ${avatar}: the first to come has nothing built`, ready.warm && ready.mostBuilds <= 1 && made(alone.slice(1)) === 0 && made(came) === 0, `warm after ${ready.steps} steps, the most other shaders in one ${ready.mostOtherBuilds}; with nobody ${alone.map((f) => f.done).join(' ')} ms, with three ${came.map((f) => f.done).join(' ')} ms, ${made(came)} things made`);

    await room.evaluate(() => window.t.hold(5000));
    const shot = async () => bytes(await room.evaluate(() => window.t.shot('people')));
    const light = (v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
    /** Over the pixels where `of` is not the plain `ground`: how many those are, the mean difference of a channel, and the share of them where a channel is far off. */
    const apart = (one, two, of, ground = [0, 0, 0]) => {
      let sum = 0, n = 0, far = 0;
      for (let i = 0; i < of.length; i += 4) {
        if (![0, 1, 2].some((c) => Math.abs(of[i + c] - ground[c] * 255) > 3)) continue;
        const off = [0, 1, 2].map((c) => Math.abs(one[i + c] - two[i + c]));
        n += 1; sum += off[0] + off[1] + off[2]; if (Math.max(...off) > 48) far += 1;
      }
      return { mean: sum / n / 3, far: far / n, n };
    };
    const same = (one, two, most = 1) => one.every((v, i) => Math.abs(v - two[i]) <= most);
    // From black to nearly white, and a sky: one channel near white is where a trace of colour could take all of the ground.
    for (const ground of [[0, 0, 0], [0.25, 0.25, 0.25], [0.5, 0.5, 0.5], [0.8, 0.8, 0.8], [0.95, 0.95, 0.95], [0.45, 0.7, 0.98]]) {
      const name = ground[0] === ground[1] ? ground[0] : 'sky';
      await set({ background: ground.map(light) });
      const here = await shot(); await save(room, `people-${avatar}-${name}`);
      const there = bytes(await room.evaluate((g) => window.t.onStreet('people', g), ground)); await save(room, `people-${avatar}-${name}-street`);
      const { mean, far, n } = apart(here, there, there, ground);
      check(`people: ${avatar}: before a ground of ${name} they look as on the street`, n > 5000 && mean < 10 && far < 0.06, `mean difference ${mean.toFixed(2)} of 255 over ${n} pixels, more than 48 on ${(100 * far).toFixed(1)}% of them`);
    }
    // Reinhard's tone mapping makes x * e / (1 + x * e) of light x at exposure e, channel by channel.
    await set(); const full = await shot();
    for (const exposure of [0.25, 2]) {
      await set({ tone: 'reinhard', num: { exposure } }); const toned = await shot();
      let sum = 0, n = 0; for (let i = 0; i < full.length; i += 1) { if (i % 4 === 3 || full[i] < 60) continue; const x = light(full[i] / 255) * exposure; n += 1; sum += Math.abs(light(toned[i] / 255) - x / (1 + x)); }
      check(`people: ${avatar}: they go through the tone mapping at an exposure of ${exposure} as everything does`, n > 5000 && sum / n < 0.01, `the light is what it makes of theirs to within ${(sum / n).toFixed(4)} over ${n} channel values`);
    }
    await set({ num: { bloomStrength: 3, bloomRadius: 1 } });
    check(`people: ${avatar}: alone they give no glow at the threshold it has by itself`, same(await shot(), full), 'a glow of 3 changes nothing');

    // The switch, and back.
    await room.evaluate(() => window.t.removePeople()); await set(); const nobody = await shot();
    await room.evaluate(() => window.t.addPerson(0, 0, 2.7)); const one = await shot();
    await set({ num: { people: 0 } }); const off = await shot();
    await set(); const on = await shot();
    check(`people: ${avatar}: the program takes them out of the picture and brings them back`, same(off, nobody, 0) && same(on, one) && apart(one, nobody, one).n > 2000, `drawn on ${apart(one, nobody, one).n} pixels`);
    // Beside whom the program knows stands somebody it does not.
    await room.evaluate(() => { window.t.removePeople(); window.t.addPerson(0.5, 0, 2.7, '1370a000', false); }); const stranger = await shot();
    await room.evaluate(() => window.t.addPerson(-0.6, 0, 2.7));
    await set({ num: { people: 0 } }); const left = await shot();
    await room.evaluate(() => { window.t.removePeople(); window.t.addPerson(0, 0, 2.7); }); await set();
    check(`people: ${avatar}: whom the program does not know it cannot take out`, same(left, stranger) && apart(stranger, nobody, stranger).n > 2000, `drawn on ${apart(stranger, nobody, stranger).n} pixels`);

    // A pane behind them is tinted by nothing, one before them tints them, a wall hides them, fog takes them.
    const red = (px) => { let sum = 0; for (let i = 0; i < one.length; i += 4) if (one[i + 2] > 120) sum += px[i] - px[i + 2]; return sum; };
    await room.evaluate(() => window.t.addPane(0, -1, 8, [0.6, 0, 0], 0.5)); const behind = await shot(); await save(room, `people-${avatar}-behind`);
    await room.evaluate(() => window.t.addPane(0, 1, 8, [0.6, 0, 0], 0.5)); const before = await shot(); await save(room, `people-${avatar}-before`);
    check(`people: ${avatar}: glass before them tints them more than glass behind them`, red(before) > red(behind) + 0.25 * Math.abs(red(one)), `red over blue where the person is: nothing ${red(one)}, behind ${red(behind)}, both ${red(before)}`);
    await room.evaluate(() => { window.t.removePeople(); window.t.addPane(0, 1.2, 8, [0.1, 0.2, 0.1]); }); const wall = await shot();
    await room.evaluate(() => window.t.addPerson(0, 0, 2.7));
    check(`people: ${avatar}: a wall hides them`, same(await shot(), wall, 0));
    await room.evaluate(() => { window.t.removePeople(); window.t.view('people', [0, 1.5, -2], [0, 1.3, -8], 40); });
    for (const [name, fog] of [['thick fog', [2, 0.2, 0.2, 0.2, 1, 0]], ['a fog that ends', [1, 0.2, 0.2, 0.2, 1, 4]]]) {
      await set({ fog, background: [0.2, 0.2, 0.2] }); const empty = await shot();
      await room.evaluate(() => window.t.addPerson(0, -8, 2.7));
      check(`people: ${avatar}: ${name} takes them`, same(await shot(), empty));
      await room.evaluate(() => window.t.removePeople());
    }

    // The planar mirror: somebody over the road, looked for below it.
    await set(); await room.evaluate(() => { window.t.hold(null); window.t.leave(); window.t.addRoad(); window.t.view('people', [0, 1, 6], [0, 0.4, 3], 70); });
    const again = await room.evaluate(async () => { const w = await window.t.warm('people'); window.t.enter(); await window.t.frames(2, 'people'); window.t.hold(5000); return w; });
    const road = await shot();
    await room.evaluate(() => { window.t.hold(null); window.t.addPerson(0, 3, 2.7); });
    const inMirror = await room.evaluate(() => window.t.frames(3, 'people')); await room.evaluate(() => window.t.hold(5000));
    const shown = await shot(); await save(room, `people-${avatar}-mirror`);
    let below = 0; for (let y = HEIGHT * 0.62 | 0; y < HEIGHT; y++) for (let x = 0; x < WIDTH; x++) { const i = (y * WIDTH + x) * 4; if (shown[i + 2] > road[i + 2] + 12) below += 1; }
    check(`people: ${avatar}: the mirror shows them, and the first in it has nothing built`, again.warm && below > 300 && made(inMirror) === 0, `${below} pixels of the road; ${made(inMirror)} things made`);

    // As the page gives an interior up: whoever is in it is taken out first, or a tick later.
    const [drawn, after] = await room.evaluate(() => { const full = window.t.holds(); window.t.hold(null); window.t.leave(); window.t.dispose(); window.t.removePeople(); window.t.freeSpare(); return [full, window.t.holds()]; });
    check(`people: ${avatar}: nothing of them stays on the graphics card`, drawn.textures > bare.textures && after.textures === bare.textures && after.programs === bare.programs, `textures: ${bare.textures} at first, ${drawn.textures} with somebody there, ${after.textures} when the interior was freed; programs: ${bare.programs}, ${drawn.programs}, ${after.programs}`);
    await room.close();
  }

  // ---------- film grain on an empty scene ----------
  {
    const room = await open('mode=runtime&count=0&lights=0');
    const [plain, first, second] = (await room.evaluate(async () => {
      const t = window.t;
      const set = (grain) => t.world({ tone: 'none', background: [0.08, 0.1, 0.23], fog: null, env: 0, post: null, num: { grain, vignette: 0, shadows: 0 } });
      set(0);
      await t.warm();
      t.enter();
      const off = await t.shot('front');
      set(0.02);
      const frames = [off, await t.shot('front'), await t.shot('front')];
      t.leave();
      return frames;
    })).map(bytes);
    // At 640 × 360 the old UV seed repeated 22 pixels to the left and three rows down.
    let diagonal = 0, temporal = 0, samples = 0;
    for (let y = 0; y < HEIGHT - 3; y++) for (let x = 22; x < WIDTH; x++) {
      const i = 4 * (y * WIDTH + x);
      if (first[i] === first[i + 4 * (3 * WIDTH - 22)]) diagonal++;
      if (first[i] === second[i]) temporal++;
      samples++;
    }
    check('grain: zero leaves the background flat', plain.every((v, i) => v === plain[i % 4]));
    check('grain: pixels vary across diagonals and frames', Math.max(diagonal, temporal) < samples * 0.25,
      `identical red channel: ${(100 * diagonal / samples).toFixed(1)}% diagonal, ${(100 * temporal / samples).toFixed(1)}% between frames`);
    await room.close();
  }

  // ---------- the scene's depth, contact shadows, smooth edges ----------
  {
    const room = await open('mode=runtime&count=0&lights=0');
    const set = (over = {}) => room.evaluate(async (o) => { window.t.world({ tone: 'none', fog: null, env: 0, post: null, background: [0, 0, 0], ...o, num: { exposure: 1, vignette: 0, ...o.num } }); return window.t.frames(40, 'depth'); }, over);
    const shot = async () => bytes(await room.evaluate(() => window.t.shot('depth')));
    /** The linear colour at a place of the canvas, which has the screen's curve. */
    const value = (px, x, y) => at(px, [x, y]).map((v) => ((v / 255 + 0.055) / 1.055) ** 2.4);
    // A grey wall 5 m before the eye, a narrow one 0.3 m before it, and a clear pane nearer that shows how far off what is behind it is.
    await room.evaluate(async () => { const t = window.t; t.view('depth', [0, 2, 6], [0, 2, 1], 50); t.world({ tone: 'none', fog: null, env: 0, post: null, num: { vignette: 0 } }); t.addPane(0, 1, 30, [0.5, 0.5, 0.5]); t.addPane(0, 1.3, 1, [0.5, 0.5, 0.5]); t.addReader(1.2, 4, 0.5); await t.warm('depth'); t.enter(); });
    // Metres to pixels of the canvas, for a wall so far off.
    const pixel = (x, away) => Math.round(WIDTH / 2 + (x / away) * (HEIGHT / 2 / Math.tan((25 * Math.PI) / 180)));
    const MIDDLE = HEIGHT / 2, open_ = pixel(-3, 5), beside = pixel(-0.6, 5), pane = pixel(1.2, 2);
    await set(); const plain = await shot(), held = await room.evaluate(() => window.t.holds());
    check('depth: a clear surface reads how far off the wall behind it is', Math.abs(value(plain, pane, MIDDLE)[0] - 0.5) < 0.01, `${(value(plain, pane, MIDDLE)[0] * 10).toFixed(2)} m, and it is 5`);
    for (const [name, num] of Object.entries({ plain: {}, 'contact shadows': { ao: 1, aoRadius: 0.5 }, 'smooth edges': { antialias: 1 }, both: { ao: 1, aoRadius: 0.5, antialias: 1 } })) {
      const made = await set({ num, post: [{ o: 'standin', s: 'far' }] }); const far = await shot();
      await set({ num, post: [{ o: 'standin', s: 'place' }] }); const where = value(await shot(), open_, MIDDLE);
      const off = [value(far, open_, MIDDLE)[0] * 10 - 5, value(far, WIDTH / 2, MIDDLE)[0] * 10 - 4.7];
      check(`depth: ${name}: the final colour reads the distance of the scene`, off.every((d) => Math.abs(d) < 0.1), `off by ${off.map((d) => d.toFixed(3)).join(' and ')} m`);
      const wants = [-3, 2, 1], got = where.map((v) => (v - 0.5) * 10);
      check(`depth: ${name}: and the place`, got.every((v, i) => Math.abs(v - wants[i]) < 0.12), got.map((v) => v.toFixed(2)).join(', '));
      check(`depth: ${name}: no material of the scene is built anew for it`, made.every((f) => f.builds === 0), `${made.reduce((n, f) => n + f.builds, 0)} built`);
    }
    for (const [name, more] of Object.entries({ alone: {}, 'with smooth edges': { antialias: 1 } })) {
      await set({ num: { ao: 1, aoRadius: 0.5, ...more } }); const shaded = await shot(); await save(room, `depth-ao-${name.replaceAll(' ', '-')}`);
      const [near, away, was] = [value(shaded, beside, MIDDLE)[0], value(shaded, open_, MIDDLE)[0], value(plain, open_, MIDDLE)[0]];
      check(`depth: contact shadows ${name} lie beside what stands before the wall, and not on the open wall`, near < was * 0.93 && Math.abs(away - was) < was * 0.04, `${near.toFixed(3)} beside it, ${away.toFixed(3)} on the open wall, ${was.toFixed(3)} without`);
    }
    await set({ num: { ao: 1, aoRadius: 0.5, antialias: 1 } });
    { const one = await shot(); await room.evaluate(() => window.t.frames(5, 'depth')); const two = await shot();
      let most = 0, moved = 0; for (let i = 0; i < one.length; i += 4) { const d = Math.abs(one[i] - two[i]); most = Math.max(most, d); if (d > 8) moved += 1; }
      check('depth: a picture at rest stays at rest with both on, but for a pixel here and there on an outline', moved < one.length / 4 / 2000, `${moved} of ${one.length / 4} pixels differ by more than 8 of 255, the most by ${most}`); }
    await set(); const again = await shot(), after = await room.evaluate(() => window.t.holds());
    let most = 0; for (let i = 0; i < plain.length; i++) most = Math.max(most, Math.abs(plain[i] - again[i]));
    check('depth: switched off, the picture is what it was and nothing of them stays on the graphics card', most <= 1 && after.textures <= held.textures, `largest difference ${most}; textures ${held.textures} before, ${after.textures} after`);
    check('depth: the page said nothing of it', said.get(room).length === 0, said.get(room).join(' / '));
    await room.close();
  }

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

  const flies = await page.evaluate(() => [{}, { fly: 0 }, { fly: 1 }, { fly: 0 }, {}].map((num) => { window.t.world({ num }); return window.t.flies(); }));
  check('world: a visitor may fly unless the program forbids it', flies.join() === 'true,false,true,false,true', flies.join());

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
