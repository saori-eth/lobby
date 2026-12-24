// Takes the pictures of ./avatar.mjs: it opens ./page in a browser that nobody sees, hands it what there is to show, and lays all views out on one picture.
import { existsSync, readdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

const HERE = import.meta.dirname, WEB = resolve(HERE, '../../apps/web'), need = createRequire(join(WEB, 'package.json'));

/** What may be a browser, the best first: the one that was asked for, Playwright's own, another that Playwright once fetched, and what the person has. */
function* browsers() {
  if (process.env.MV_CHROMIUM) {
    yield { executablePath: process.env.MV_CHROMIUM };
    return;
  }
  yield {};
  const kept = process.env.PLAYWRIGHT_BROWSERS_PATH ?? join(homedir(), '.cache/ms-playwright'), all = existsSync(kept) ? readdirSync(kept) : [];
  for (const [kind, program] of [[/^chromium_headless_shell-(\d+)$/, 'chrome-headless-shell-linux64/chrome-headless-shell'], [/^chromium-(\d+)$/, 'chrome-linux64/chrome']]) {
    for (const name of all.filter((one) => kind.test(one)).sort((a, b) => Number(kind.exec(b)[1]) - Number(kind.exec(a)[1]))) {
      const executablePath = join(kept, name, program);
      if (existsSync(executablePath)) yield { executablePath };
    }
  }
  for (const channel of ['chrome', 'msedge', 'chromium']) yield { channel };
}
async function open(chromium) {
  const args = ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist', '--enable-unsafe-swiftshader', ...(process.platform === 'linux' ? ['--enable-features=Vulkan', '--use-angle=vulkan'] : [])];
  for (const which of browsers()) try { return await chromium.launch({ ...which, args }); } catch { /* The next one. */ }
  throw new Error('There is no browser to take pictures with. Install Chrome, say with MV_CHROMIUM where another Chromium is, or fetch one: pnpm --dir apps/web exec playwright-core install chromium');
}

/** Where one looks from and to in each view, in metres. */
function viewsOf({ neck, head, shoulder, elbow, wrist, hip, ankle }, tall) {
  const eyes = head[1] + 0.35 * (tall - head[1]), chest = shoulder[1] * 0.55 + hip[1] * 0.45, middle = tall / 2, whole = tall * 2.75, close = Math.max(1050, (tall - neck[1]) * 3.6);
  /** Around a place: from how many degrees off the front, how far, and how much higher. */
  const around = (degrees, far, [x, y, z], up = 0) => { const a = (degrees * Math.PI) / 180; return [[x + Math.sin(a) * far, y + up, z - Math.cos(a) * far], [x, y, z]]; };
  const hand = wrist.map((n, k) => n + (n - elbow[k]) * 0.35), foot = [ankle[0], 60, ankle[2] - 50];
  return {
    front: around(0, whole, [0, middle, 0]), quarter: around(35, whole, [0, middle, 0], 150), side: around(90, whole, [0, middle, 0]), left: around(-90, whole, [0, middle, 0]), back: around(180, whole, [0, middle, 0]), 'back-quarter': around(215, whole, [0, middle, 0], 200),
    above: around(20, whole * 0.55, [0, middle * 1.3, 0], whole * 0.75), chest: around(20, 2100, [0, chest, 0]),
    face: around(0, close, [0, eyes, 0]), 'face-quarter': around(38, close, [0, eyes, 0], 40), 'face-side': around(90, close, [0, eyes, 0]), hair: around(205, close * 1.15, [0, eyes, 0], 160),
    hand: around(60, 560, hand), 'hand-back': around(-60, 560, hand), waist: around(15, 1300, [0, hip[1] + 40, 0]), feet: around(40, 900, foot, 260), 'feet-back': around(200, 900, foot, 200),
  };
}
const USUAL = { sculpt: ['front', 'quarter', 'side', 'back', 'back-quarter', 'chest', 'face', 'face-quarter'], cut: ['front', 'quarter', 'side', 'back', 'chest', 'face'], paint: ['front', 'quarter', 'side', 'back', 'chest', 'face', 'face-quarter'], creases: ['front', 'back', 'side', 'left'] };
/** What it does, from where, and at which moment. */
const MOVES = [['idle', 20, 1], ['walk', 60, 0.3], ['walk', 90, 0.75], ['run', 60, 0.25], ['run', 215, 0.5], ['wave', 10, 0.8], ['clap', 20, 0.5], ['dance', 15, 0.9], ['cheer', 10, 0.7], ['sit', 55, 1.5]];
/** What a view goes along with while they move, the first that fits: a joint of the sculpt, and the bone that begins there. */
const ALONG = [[/^(face|hair)/, 'head', 'head'], [/^hand/, 'wrist', 'rightHand'], [/^feet/, 'ankle', 'rightFoot'], [/^chest/, 'neck', 'neck'], [/^waist/, 'hip', 'rightUpperLeg']];
const NAMES = { sculpt: 'sculpt', cut: 'cut down', wire: 'its triangles', paint: 'painted' };

/** `marks` are words that stand on the avatar, each at its place and only as seen from its side. `poses` are those that it shows of `move`, or all. */
export async function pictures({ file, work, show, high, joints, tall, views, own, move, poses, bare, painted, marks }) {
  const all = viewsOf(joints, tall), metres = ([from, to]) => [from, to].map((place) => place.map((n) => n / 1000)), known = Object.keys(all);
  const unknown = views?.find((name) => !known.includes(name));
  if (unknown) throw new Error(`There is no view ${unknown}. Use ${known.join(', ')}.`);
  const missing = poses?.find((name) => !MOVES.some(([pose]) => pose === name));
  if (missing) throw new Error(`There is no pose ${missing}. Use ${[...new Set(MOVES.map(([pose]) => pose))].join(', ')}.`);
  const shots = [], close = !!(views || own.length), chosen = [...(views ?? []).map((name) => [name, all[name]]), ...own.map((view, i) => [`view ${i + 1}`, view])], moves = MOVES.filter(([pose]) => !poses || poses.includes(pose)), [wide, tallness] = close ? [820, 820] : marks ? [780, 1140] : [520, 760];
  if (move && close) for (const [pose, , time] of moves) for (const [name, view] of chosen) {
    const [, joint, bone] = ALONG.find(([like]) => like.test(name)) ?? [], [near, to] = metres(view), more = joint === 'wrist' ? 1.7 : !joint && name in all ? 1.3 : 1, from = near.map((n, k) => to[k] + (n - to[k]) * more);
    shots.push({ kind: 'paint', label: `${pose}, ${name}`, from, to, pose, time, along: joint && { bone, at: joints[joint].map((n) => n / 1000) } });
  } else if (move) for (const [pose, degrees, time] of moves) {
    const a = (degrees * Math.PI) / 180, far = (tall * 3.25) / 1000, at = (tall * 0.53) / 1000;
    shots.push({ kind: 'paint', label: pose, from: [Math.sin(a) * far, at + 0.15, -Math.cos(a) * far], to: [0, at, 0], pose, time });
  } else for (const [name, view] of close ? chosen : USUAL[marks ? 'creases' : show.includes('paint') ? 'paint' : show.includes('cut') ? 'cut' : 'sculpt'].map((name) => [name, all[name]])) {
    const [from, to] = metres(view);
    for (const kind of show) {
      // From in between it has those of both sides.
      const [x, , z] = from.map((n, k) => n - to[k]), far = Math.hypot(x, z), sides = { front: -z / far, back: z / far, right: x / far, left: -x / far };
      shots.push({ kind: kind === 'creases' ? 'paint' : kind, label: show.length > 1 ? `${name}, ${NAMES[kind]}` : name, from, to, marks: marks?.filter((one) => sides[one.from] > 0.5).map(({ text, dye, at }) => ({ text, dye, at: at.map((n) => n / 1000) })) });
    }
  }
  const across = move ? (close ? Math.max(2, Math.min(4, chosen.length)) : 5) : close ? Math.max(show.length, Math.min(3, shots.length)) : show.length === 3 ? 6 : 4;

  // The sculpt goes over as it is: it is far too large for words.
  const served = { info: JSON.stringify({ parts: high ? high.map(({ dye, at, index }) => ({ dye, points: at.length / 3, corners: index.length })) : [], bare: !!bare, painted: !!painted }), bare, painted };
  if (high) for (const row of ['at', 'normal', 'index']) served[row] = Buffer.concat(high.map((form) => Buffer.from(form[row].buffer, form[row].byteOffset, form[row].byteLength)));
  const { createServer } = await import(need.resolve('vite')), { chromium } = need('playwright-core'), three = join(WEB, 'node_modules/three/build');
  const server = await createServer({
    root: join(HERE, 'page'), configFile: false, logLevel: 'error', cacheDir: join(work, 'vite'), build: { target: 'esnext' }, optimizeDeps: { noDiscovery: true, include: [] },
    server: { port: 0, host: '127.0.0.1', hmr: false, watch: null, fs: { allow: [resolve(HERE, '../..')] } },
    plugins: [{ name: 'served', configureServer: ({ middlewares }) => void middlewares.use('/served', (ask, answer) => answer.end(served[ask.url.slice(1)])) }],
    resolve: { alias: [{ find: /^three$/, replacement: join(three, 'three.webgpu.js') }, { find: /^three\/webgpu$/, replacement: join(three, 'three.webgpu.js') }, { find: /^three\/tsl$/, replacement: join(three, 'three.tsl.js') }] },
  });
  let browser;
  try {
    await server.listen();
    browser = await open(chromium);
    const page = await browser.newPage({ viewport: { width: 900, height: 900 } });
    let wrong = '';
    page.on('pageerror', (error) => { wrong ||= error.message; });
    if (process.env.MV_MORE) page.on('console', (one) => console.log('page:', one.text().slice(0, 600)));
    await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/${process.env.MV_WEBGL ? '?webgl' : ''}`);
    const end = Date.now() + 90000;
    while (!wrong && !(await page.evaluate(() => !!globalThis.take))) {
      if (Date.now() > end) throw new Error('The page that takes the pictures does not start.');
      await new Promise((done) => setTimeout(done, 50));
    }
    if (wrong) throw new Error(wrong);
    const url = await page.evaluate((what) => globalThis.take(what), { shots, across, wide, high: tallness });
    writeFileSync(file, Buffer.from(url.split(',')[1], 'base64'));
  } finally {
    await browser?.close();
    await server.close();
  }
}
