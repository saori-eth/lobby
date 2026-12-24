// Shows a mount as others see it, and a sculpt of one in the same light, without a page of the world:
//
//   node tools/mount/look.mjs <mount.json>    the mount, painted, from eight sides, with its bytes and triangles and what in it does nothing
//   node tools/mount/look.mjs <sculpt.mjs>    a sculpt from the same sides, with how large each of its parts is and how much of it is seen
//   node tools/mount/look.mjs <mount.json> --sculpt <sculpt.mjs>
//                                             both beside each other, their outlines over each other, and in words where they are the furthest apart
//
// It begins with a check, so what is wrong is told at once. Of a mount, words alone and no picture:
//
//   --check             the check
//   --list              the check, and what each part takes of the bytes and the triangles, how many millimetres its shape is off for want of more of them ("off": what is
//                       no larger than that is not there, such as a notch) and how much of it is seen, and what each stroke takes
//
// What is in the pictures:
//
//   --views right,ride  only these: right, left, front, back, quarter, rear, top, ride (as its rider's camera has it), and closer middle, nose, seat, wheel, tail
//   --from 1.5,1,-1 --to 0,0.6,0
//                       from one place to another in metres, with +X right, +Y up and -Z ahead, to see something close by
//   --rider             with somebody on it, to see whether they fit. A sculpt says where they sit as a mount does: export const rider = {"seat": [0,690,180], ...};
//   --turn 1 --push 1 --brake 1 --speed 1 --slide 1 --time 1
//                       a mount as it moves with so much of each, from -1 (0 for push and brake) to 1: "moves" go by them, and a rider holds on
//   --away              a mount as small and as plain as it is drawn 22, 40 and 80 metres away, and all of it beside that, enlarged
//   --part <name>       compares only what has this name in both, in the words and the outlines
//   --sheets            its painted textures too
//
// Where they go:
//
//   --out <folder>      if not to a folder "pictures" beside the file. They are called after the file, and after what is in them: mount.png, mount-rider.png,
//                       mount-moving.png, mount-close.png (--from), mount-away.png, and with --sculpt mount-beside.png and mount-outline.png
//   --apart             a picture for each view, and not one of them all
//   --size 1000         how many pixels wide each view is
//   --webgl             with WebGL 2 instead of WebGPU
//   --help              this, and what a sculpt is written with
//
// A sculpt that has not changed since the last time is not built again. The "lamps" of a mount are lit with --rider and as it moves.
//
// node tools/mount/reduce.mjs proposes the entries of a recipe for the parts of a sculpt, and ride.mjs tries a ride.js.
//
// It needs what `pnpm install` in apps/web brings, and a Chromium: MV_CHROMIUM says where, if it is not where Playwright keeps its own.
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { readSculpt, recipeSoup, soupOf, twice } from './node.mjs';

// Whoever pipes this into something that stops reading has seen enough.
process.stdout.on('error', () => process.exit(0));
const HERE = import.meta.dirname, WEB = resolve(HERE, '../../apps/web'), from = createRequire(join(WEB, 'package.json'));
const args = process.argv.slice(2), option = (name) => { const at = args.indexOf(`--${name}`); return at < 0 ? undefined : args.splice(at, 2)[1] ?? ''; }, flag = (name) => { const at = args.indexOf(`--${name}`); return at >= 0 && !!args.splice(at, 1); };
const stop = (why, code = 2) => { console.error(why); process.exit(code); }, usage = readFileSync(import.meta.filename, 'utf8').split('\nimport ')[0].split('\n').map((line) => line.slice(3)).join('\n');
if (flag('help')) {
  console.log(`${usage}\n${(await import('./help.mjs')).help}`);
  process.exit(0);
}
/** What a mount goes by as it moves, and the least there may be of each. */
const DRIVEN = { turn: -1, push: 0, brake: 0, speed: -1, slide: -1, time: -1 }, going = Object.fromEntries(Object.keys(DRIVEN).map((name) => [name, option(name)]).filter(([, value]) => value !== undefined)), moving = Object.keys(going).length > 0;
const beside = option('sculpt'), part = option('part'), given = option('out'), asked = option('views'), size = option('size'), eye = option('from')?.split(',').map(Number), at = option('to')?.split(',').map(Number) ?? [0, 0.6, 0];
const webgl = flag('webgl'), apart = flag('apart'), sheets = flag('sheets'), ridden = flag('rider'), bare = flag('plain'), away = flag('away'), list = flag('list'), only = flag('check') || list, unknown = args.find((one) => one.startsWith('--')), [file, more] = args;
if (unknown) stop(`There is no option ${unknown}. --help tells of all.`);
if (!file || more) stop(usage);
const isSculpt = (name) => /\.[mc]?[jt]s$/.test(name), alone = isSculpt(file), out = resolve(given || join(dirname(file), 'pictures')), wide = Number(size ?? (beside ? 700 : 1000)), VIEWS = ['right', 'left', 'front', 'back', 'quarter', 'rear', 'top', 'ride', 'middle', 'nose', 'seat', 'wheel', 'tail'], wrong = asked?.split(',').find((view) => !VIEWS.includes(view));
for (const [name, value] of Object.entries(going)) {
  going[name] = value === '' ? NaN : Number(value);
  if (!(going[name] >= DRIVEN[name] && going[name] <= 1)) stop(`--${name} is a number from ${DRIVEN[name]} to 1.`);
}
if (wrong !== undefined) stop(`There is no view ${wrong}. Use ${VIEWS.join(', ')}.`);
if (!(wide >= 100 && wide <= 4000)) stop('--size is how many pixels wide a view is, from 100 to 4000.');
if (existsSync(out) && !statSync(out).isDirectory()) stop(`--out is a folder, and ${out} is a file.`);
if ([...(eye ?? []), ...at].some((n) => !Number.isFinite(n)) || (eye && eye.length !== 3) || at.length !== 3) stop('--from and --to are three metres each, such as 1.5,1,-1.');
if (alone && beside) stop('Give the mount.json first, and the sculpt with --sculpt.');
if (part && !beside) stop('--part goes with --sculpt.');
if ((alone || beside) && (moving || away)) stop(`A sculpt has no joints and is never far away: look at the mount.json alone with --${moving ? Object.keys(going)[0] : 'away'}.`);
if (away && (eye || asked || ridden || moving)) stop('--away has views of its own.');
if (alone && (list || sheets)) stop(`--${list ? 'list' : 'sheets'} is of a mount.json. A sculpt is always told with all of its parts.`);
for (const one of [file, beside]) if (one && !existsSync(one)) stop(`There is no file ${one}.`);

const failed = (error) => stop(`WRONG: ${error.message}`, 1);
/** What something is made of, those first that are seen the most. Of a mount, `bytes` are those of each name, and `offs` how far each is off for want of triangles. */
async function table(soup, bytes, offs) {
  const { bounds, shares } = await import('./measure.ts'), seen = shares(soup), head = ['part', 'triangles', 'x', 'y', 'z', ...(bytes ? ['bytes', 'off'] : []), 'seen'], many = soup.names.map(() => []);
  for (let t = 0; t < soup.index.length; t++) many[soup.part[(t / 3) | 0]].push(soup.index[t]);
  const rows = soup.names.map((name, i) => { const mine = many[i], [l, h] = bounds({ ...soup, index: mine }); return [name, (mine.length / 3).toLocaleString('en'), ...[0, 1, 2].map((k) => (mine.length ? `${Math.round(l[k])}..${Math.round(h[k])}` : '')), ...(bytes ? [`${Math.round(bytes[i])}`, `${Math.round(offs[i])} mm`] : []), `${(seen[i] * 100).toFixed(1)} %`]; });
  const widths = head.map((title, k) => Math.max(title.length, ...rows.map((row) => row[k].length)));
  for (const row of [head, ...rows.sort((a, b) => parseFloat(b.at(-1)) - parseFloat(a.at(-1)))]) console.log(`  ${row.map((cell, k) => (k ? cell.padStart(widths[k]) : cell.padEnd(widths[k]))).join('  ')}`);
}
/** What a mount's strokes take of its bytes, and all that is neither a part nor one of them. */
function costs(spent, all) {
  const sum = (some) => some.reduce((sum, [, bytes]) => sum + bytes, 0), strokes = spent.filter(([what]) => what.startsWith('paint ')), rest = sum(spent), lines = [''];
  for (const [what, bytes] of strokes.toSorted((a, b) => b[1] - a[1])) {
    const one = `${what.slice(6)} ${Math.round(bytes)}`;
    if (lines.at(-1).length + one.length > 150) lines.push('');
    lines[lines.length - 1] += `${lines.at(-1) && '; '}${one}`;
  }
  console.log(`Bytes: ${Math.round(rest - sum(strokes))} in the parts, ${Math.round(sum(strokes))} in the paint and ${Math.round(all - rest)} in all else.`);
  if (strokes.length) console.log(`What each stroke of the paint takes, by its number:\n${lines.map((line) => `  ${line}`).join('\n')}`);
}
async function told(sculpt) {
  const { bounds } = await import('./measure.ts'), soup = soupOf(sculpt), [low, high] = bounds(soup), whole = [0, 1, 2].map((k) => Math.round(high[k] - low[k]));
  console.log(`OK: ${sculpt.triangles.toLocaleString('en')} triangles in ${soup.names.length} parts. ${whole[0]} mm wide, ${whole[1]} high and ${whole[2]} long.`);
  if (low[1] < -20 || low[1] > 400) console.log(`Its lowest place is at y ${Math.round(low[1])}: the ground is at 0.`);
  if (whole[2] < 300 && whole[1] < 300) console.log('It is very small: lengths are in millimetres.');
  await table(soup);
}

let source, sculpt, offs, recipe, build;
if (alone || beside) sculpt = await readSculpt(alone ? file : beside).catch(failed);
if (alone && ridden && !sculpt.rider) stop('The sculpt does not say where its rider sits. Add this to it, with your numbers, as "rider" of a mount.json: export const rider = { seat: [0, 690, 180], hands: ["body", 290, 945, -290], feet: ["body", 150, 470, -420] };', 1);
if (alone) await told(sculpt);
else {
  const text = readFileSync(file, 'utf8');
  try { source = JSON.parse(text); } catch (error) { stop(`${file} is not JSON: ${error.message}`, 1); }
  const { compileMount, unpackMount } = await import('../../packages/engine/extras/avatar/MountDesign.ts'), { compileRecipe } = await import('../../packages/engine/extras/avatar/MountRecipe.ts');
  try {
    const design = compileMount(source), { bytes, triangles, model, code } = design, limit = model ? 4096 : 320;
    if (unpackMount(code)?.code !== code) throw new Error('It is another one after it was packed.');
    console.log(`OK: ${bytes} / ${limit} bytes, ${triangles} / 2000 triangles.`);
    if (!model) console.log('It is of the older kind, whose parts are lists: it has no paint.');
    else {
      build = new (await import('../../packages/engine/extras/avatar/MountBuild.ts')).Build(model.recipe);
      for (const note of (await model.sheet()).notes) console.log(note);
      for (const { part, at } of build.holes()) console.log(`There is a hole in part ${part + 1}${source.parts[part].name ? ` "${source.parts[part].name}"` : ''} near ${at.map(Math.round).join(', ')}: a piece of it was taken for hidden and shows through a gap. Close the gap, or make it wider.`);
    }
    for (const one of twice(text)) console.log(`${one} is there twice in one object, and only the last of the two counts.`);
    // Two wheels, each with a tyre on both sides, are four that lean like a bike's.
    for (const wheel of Object.keys(source.wheels ?? {})) if (source.parts.some(({ joint, mirror, at }) => joint === wheel && mirror && Math.abs(at?.[0] ?? 0) > 60)) console.log(`Wheel "${wheel}" has a tyre on both sides and is still one wheel. Give each side a wheel of its own.`);
    if (model) recipe = recipeSoup(source, model.mesh);
    if (list && recipe) {
      const { spent } = compileRecipe(source), { off } = build, of = (name) => source.parts.flatMap((one, i) => ((one.name ?? `part ${i + 1}`) === name ? [i] : []));
      await table(recipe, recipe.names.map((name) => of(name).reduce((sum, i) => sum + spent[i][1], 0)), recipe.names.map((name) => Math.max(...of(name).map((i) => off[i]))));
      costs(spent, bytes);
    }
  } catch (error) {
    // One that is too large is told of as well as one that fits.
    if (list && Array.isArray(error.cause)) { for (const [what, bytes] of error.cause) if (what.startsWith('part ')) console.log(`  ${what} ${Math.round(bytes)}`); costs(error.cause, parseInt(error.message)); }
    failed(error);
  }
  if (beside && !recipe) stop('Only a recipe can be compared with a sculpt.');
}
if (beside) {
  const { outlines, surfaces } = await import('./measure.ts'), mine = (soup, what) => {
    if (!part) return soup;
    const some = soup.names.indexOf(part);
    if (some < 0) stop(`The ${what} has no part ${part}. It has ${soup.names.join(', ')}.`, 1);
    return { ...soup, index: soup.index.filter((_, t) => soup.part[(t / 3) | 0] === some), part: soup.part.filter((one) => one === some) };
  }, [a, b] = [mine(soupOf(sculpt), 'sculpt'), mine(recipe, 'mount')];
  offs = ['side', 'front', 'top'].map((view) => outlines(a, b, view));
  console.log(`The outline of ${part ?? 'the recipe'} against the sculpt's:`);
  for (const { view, off, closed, worst } of offs) console.log([`  ${view}: ${off.toFixed(1)} mm off on average${closed > 0.005 ? `, and it closes gaps of ${(closed * 100).toFixed(0)} % of its size` : ''}`, ...worst.map(({ words }) => `    ${words}`)].join('\n'));
  console.log('How deep its surface lies, inside of the outline:');
  for (const { view, off, worst } of ['right', 'front', 'back', 'top'].map((view) => surfaces(a, b, view))) console.log([`  ${view}: ${off.toFixed(1)} mm off on average`, ...worst.map(({ words }) => `    ${words}`)].join('\n'));
}
if (only) process.exit(0);

/** The Chromium that Playwright has brought, or on Linux the newest that is there. */
function chromium(brought) {
  if (process.env.MV_CHROMIUM) return process.env.MV_CHROMIUM;
  if (existsSync(brought)) return brought;
  const kept = process.env.PLAYWRIGHT_BROWSERS_PATH ?? join(homedir(), '.cache/ms-playwright');
  const all = existsSync(kept) ? readdirSync(kept).filter((name) => /^chromium-\d+$/.test(name)).sort((a, b) => Number(b.slice(9)) - Number(a.slice(9))) : [];
  return all.map((name) => join(kept, name, 'chrome-linux64/chrome')).find(existsSync) ?? stop('There is no Chromium. Fetch one with: pnpm --dir apps/web exec playwright-core install chromium');
}
/** What the page fetches of a sculpt, in pieces. */
const { FINISHES } = await import('./sculpt.ts'), pieces = {};
if (sculpt) {
  const count = sculpt.parts.reduce((sum, { dye }) => sum + dye.length, 0), many = sculpt.triangles * 3, all = { at: new Float32Array(count * 3), normal: new Float32Array(count * 3), dye: new Uint32Array(count), kind: new Uint8Array(count), index: new Uint32Array(many) };
  let first = 0, begun = 0;
  for (const { finish, form, dye } of sculpt.parts) {
    all.at.set(form.at, first * 3);
    all.normal.set(form.normal, first * 3);
    all.dye.set(dye, first);
    all.kind.fill(FINISHES.indexOf(finish), first, first + dye.length);
    for (const i of form.index) all.index[begun++] = i + first;
    first += dye.length;
  }
  for (const [name, { buffer }] of Object.entries(all)) pieces[name] = Buffer.from(buffer);
}
const { createServer } = await import(from.resolve('vite')), { chromium: browsers } = from('playwright-core'), cache = join(tmpdir(), `mount-look-${process.pid}`), program = chromium(browsers.executablePath());
const server = await createServer({
  root: join(HERE, 'page'), configFile: false, logLevel: 'error', cacheDir: cache, server: { port: 0, host: '127.0.0.1', hmr: false, watch: null, fs: { allow: [resolve(HERE, '../..')] } },
  plugins: [{ name: 'sculpt', configureServer: ({ middlewares }) => void middlewares.use('/sculpt', (request, answer) => answer.end(pieces[request.url.slice(1)])) }],
  resolve: { alias: [{ find: /^three$/, replacement: join(WEB, 'node_modules/three/build/three.webgpu.js') }, { find: /^three\/webgpu$/, replacement: join(WEB, 'node_modules/three/build/three.webgpu.js') }, { find: /^three\/tsl$/, replacement: join(WEB, 'node_modules/three/build/three.tsl.js') }] },
});
let browser, code = 0;
try {
  await server.listen();
  browser = await browsers.launch({ executablePath: program, args: ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist', ...(process.platform === 'linux' ? ['--enable-features=Vulkan', '--use-angle=vulkan'] : [])] });
  const page = await browser.newPage({ viewport: { width: 1000, height: 750 } });
  page.on('pageerror', (error) => console.error('page:', error.message));
  page.on('console', (message) => ['error', 'warning'].includes(message.type()) && !/GPU stall|favicon|404|CONTEXT_LOST_WEBGL: loseContext/.test(message.text()) && console.error('page:', message.text().slice(0, 3000)));
  await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/${webgl ? '?webgl' : ''}`);
  await page.waitForFunction(() => window.look);
  const made = await page.evaluate(async ([source, finishes, rider, going, ridden]) => { try { if (finishes) await window.look.sculpt(finishes, rider); return source ? await window.look.make(source, going, ridden) : {}; } catch (error) { return { wrong: error.message, stack: error.stack }; } }, [source, sculpt && FINISHES, alone && ridden ? sculpt.rider : undefined, going, ridden]);
  if (made.wrong) {
    console.log(`WRONG: ${made.wrong}\n${made.stack}`);
    code = 1;
  } else {
    if (process.env.MV_MORE) console.log(JSON.stringify(made));
    mkdirSync(out, { recursive: true });
    const name = [basename(file).replace(/\.[^.]+$/, ''), away && 'away', moving && 'moving', ridden && 'rider', eye && 'close'].filter(Boolean).join('-'), views = away ? [] : eye ? [''] : asked ? asked.split(',') : VIEWS.slice(0, 8), shots = [], names = [];
    const kinds = alone ? ['sculpt'] : beside ? ['sculpt', 'mount'] : ['mount'];
    // Five times as large as it is on a screen 1080 pixels high at 22 metres, and more the farther off it is.
    if (away) for (const metres of [22, 40, 80]) for (const [side, turn] of [['side', 90], ['quarter', 43], ['behind', 163]]) for (const most of [undefined, 0]) {
      shots.push(await page.evaluate((all) => window.look.away(...all), [metres, (turn * Math.PI) / 180, ...[120, 90].map((n) => Math.round((n * 11) / metres) * 2), most]));
      names.push(`${side}, ${metres} m${most === 0 ? ', all of it' : ''}`);
    }
    for (const view of views) for (const kind of kinds) {
      shots.push(await page.evaluate(([view, wide, plain, kind]) => window.look.view(view, wide, wide * 0.75, plain, kind), [eye ? [eye, at, 35] : view, wide, bare, kind]));
      names.push(beside ? `${view} ${kind === 'mount' ? 'recipe' : kind}`.trim() : view);
    }
    const save = (path, url) => { writeFileSync(path, Buffer.from(url.split(',')[1], 'base64')); console.log(path); };
    if (sheets && !alone) for (const [i, one] of (await page.evaluate(() => window.look.sheets())).entries()) save(join(out, `${name}-map-${i}.png`), one);
    if (apart) shots.forEach((one, i) => save(join(out, `${name}-${names[i].replaceAll(' ', '-')}.png`), one));
    else save(join(out, `${name}${beside ? '-beside' : ''}.png`), await page.evaluate(async ([shots, names, wide, pairs, away]) => {
      const across = away ? 6 : pairs ? (shots.length < 4 ? 2 : 4) : shots.length < 5 ? Math.min(shots.length, 2) : 3, high = wide * 0.75, canvas = document.createElement('canvas'), pen = canvas.getContext('2d');
      [canvas.width, canvas.height] = [across * wide, Math.ceil(shots.length / across) * high];
      for (const [i, url] of shots.entries()) {
        const image = new Image();
        image.src = url;
        await image.decode();
        const [x, y] = [(i % across) * wide, Math.floor(i / across) * high];
        pen.imageSmoothingEnabled = !away;
        pen.drawImage(image, x, y, wide, high);
        pen.font = '600 22px sans-serif';
        pen.fillStyle = '#fff';
        pen.fillText(names[i], x + 14, y + 30);
      }
      return canvas.toDataURL('image/png');
    }, [shots, names, away ? 600 : wide, !!beside, away]));
    if (offs) {
      const { onOverlay, overlay } = await import('./measure.ts');
      const drawn = offs.map((off) => { const { pixels, wide, high } = overlay(off); return { view: off.view, off: off.off, wide, high, pixels: Buffer.from(pixels).toString('base64'), worst: off.worst.map((spot) => ({ far: spot.far, at: onOverlay(off, spot.at) })) }; });
      save(join(out, `${name}-outline.png`), await page.evaluate((all) => {
        const WIDE = 900, tall = all.map(({ wide, high }) => Math.round((WIDE * high) / wide)), scale = all.map((_, i) => Math.min(1, 900 / tall[i])), canvas = document.createElement('canvas'), pen = canvas.getContext('2d');
        canvas.width = all.reduce((sum, _, i) => sum + WIDE * scale[i], 0);
        canvas.height = Math.max(...tall.map((high, i) => high * scale[i])) + 44;
        pen.fillStyle = '#14161b';
        pen.fillRect(0, 0, canvas.width, canvas.height);
        let x = 0;
        all.forEach(({ view, off, wide, high, pixels, worst }, i) => {
          const one = document.createElement('canvas'), image = new ImageData(Uint8ClampedArray.from(atob(pixels), (c) => c.charCodeAt(0)), wide, high), [w, h] = [WIDE * scale[i], tall[i] * scale[i]];
          [one.width, one.height] = [wide, high];
          one.getContext('2d').putImageData(image, 0, 0);
          pen.drawImage(one, x, 44, w, h);
          pen.fillStyle = '#fff';
          pen.font = '600 22px sans-serif';
          pen.fillText(`${view}: ${off.toFixed(1)} mm off`, x + 14, 30);
          pen.font = '600 18px sans-serif';
          pen.strokeStyle = '#ffe14a';
          pen.lineWidth = 2;
          for (const { far, at: [s, t] } of worst) {
            pen.beginPath();
            pen.arc(x + s * w, 44 + t * h, 13, 0, 7);
            pen.stroke();
            pen.fillStyle = '#ffe14a';
            pen.fillText(`${far}`, x + s * w + 17, 44 + t * h + 6);
          }
          x += w;
        });
        return canvas.toDataURL('image/png');
      }, drawn));
      console.log('In the outlines grey is where both are, red where only the sculpt is and blue where only the recipe is.');
    }
  }
} finally {
  await browser?.close();
  await server.close();
  rmSync(cache, { recursive: true, force: true });
}
process.exit(code);
