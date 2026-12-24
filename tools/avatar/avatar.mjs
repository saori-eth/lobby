#!/usr/bin/env node
// Makes an avatar for Lobby in the folder that it is run in, one step after the other:
//
//   node tools/avatar/avatar.mjs sculpt         builds sculpt.mjs in full detail, and takes its picture from eight sides
//   node tools/avatar/avatar.mjs cut [5000]     brings it down to so many triangles, and shows both beside each other
//   node tools/avatar/avatar.mjs creases [40]   finds the folds that were lost by that, writes them down as strokes, in creases.json, and shows which is which
//   node tools/avatar/avatar.mjs paint          paints it with creases.json and then paint.json, and writes avatar.sculpt, which is what Lobby takes
//   node tools/avatar/avatar.mjs move           shows it standing, walking, running, waving, dancing and sitting
//   node tools/avatar/avatar.mjs look           takes more pictures of what there is, without making anything anew
//
//   --part hair,head      sculpt: builds these alone, which is faster. The others stay as they were built last
//   --only hair,head      sculpt and look: shows these parts of the sculpt alone
//   --view face,hand      other views than the usual ones: front, quarter, side, back, back-quarter, above, chest, face, face-quarter, face-side,
//                         hair, hand, hand-back, waist, feet, feet-back
//   --pose sit,walk       move: these alone, and with --view or --from close up. idle, walk, run, wave, clap, dance, cheer and sit
//   --from 300,1600,-900 --to 0,1550,0      a view of your own, from one place to another in millimetres. Give both again for one more
//   --of sculpt,paint     look: which of sculpt, cut and paint it shows. All that there are, if you say nothing. creases has the numbers of creases.json on it
//   --out face.png        what the picture is called. They are all in the folder pictures
//   --help sculpt         what sculpt.mjs is written with. There is also --help joints and --help paint
//
// It needs what `pnpm install` in apps/web brings, and Chrome or another Chromium: MV_CHROMIUM says where, if it does not find one.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { availableParallelism, totalmem } from 'node:os';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import './node.mjs';
import { readSculpt, stop, Work } from './files.mjs';
import { pictures } from './look.mjs';

// Whoever pipes this into something that stops reading has seen enough.
process.stdout.on('error', () => process.exit(0));
const { groupNames, packSculpt, TRIANGLES } = await import('../../packages/engine/extras/sculpt/SculptCode.ts');
const { LIMITS, strokesOf, UNIT } = await import('../../packages/engine/extras/sculpt/SculptStrokes.ts');
const { laidOut } = await import('./sets.ts');

const args = process.argv.slice(2), folder = process.cwd(), STEPS = ['sculpt', 'cut', 'creases', 'paint', 'move', 'look'];
const option = (name) => { const at = args.indexOf(`--${name}`); return at < 0 ? undefined : args.splice(at, 2)[1] ?? ''; };
const list = (name) => option(name)?.split(',').filter(Boolean);
const said = (number) => Math.round(number).toLocaleString('en');

// WHAT IS ASKED FOR.
const help = option('help'), usage = () => readFileSync(import.meta.filename, 'utf8').split('\nimport ')[0].split('\n').slice(1).map((line) => line.slice(3)).join('\n');
if (help !== undefined) {
  const page = help && readFileSync(join(import.meta.dirname, 'HELP.md'), 'utf8').split(/^# /m).find((one) => one.toLowerCase().startsWith(help));
  console.log(page ? `# ${page.trim()}` : usage());
  process.exit(0);
}
const only = list('only'), some = list('part'), views = list('view'), kinds = list('of'), poses = list('pose'), out = option('out'), own = [];
for (let from = list('from'); from; from = list('from')) own.push([from, list('to') ?? []].map((place) => place.map(Number)));
const [step, many, more] = args;
if (!step) {
  console.log(usage());
  process.exit(0);
}
if (!STEPS.includes(step)) stop(`There is no step ${step}. Use ${STEPS.join(', ')}.`);
if (more || args.some((one) => one.startsWith('--'))) stop(`This does not say anything to ${step}: ${args.slice(1).join(' ')}. See --help.`);
if (own.some((places) => places.some((place) => place.length !== 3 || !place.every(Number.isFinite)))) stop('--from and --to are three numbers each, in millimetres: --from 300,1600,-900 --to 0,1550,0.');
if (some && step !== 'sculpt') stop('--part goes with sculpt.');
if (poses && step !== 'move') stop('--pose goes with move.');

const { parts, joints } = await readSculpt(folder).catch((error) => stop(error.message)), work = new Work(folder);
for (const name of [...(some ?? []), ...(only ?? [])]) if (!parts.some((one) => one.name === name)) stop(`There is no part ${name}. There are ${parts.map((one) => one.name).join(', ')}.`);
mkdirSync(join(folder, 'pictures'), { recursive: true });
const formsNow = () => parts.map(({ name }) => (work.has(`${name}.part`) ? work.read(`${name}.part`) : stop(`${name} was not built yet: run the step sculpt.`)));

/** Has the parts built that are to be, several at once. Gives how many seconds each took. */
async function build() {
  const todo = [...parts.keys()].filter((i) => !some || some.includes(parts[i].name) || !work.has(`${parts[i].name}.part`)), seconds = new Map();
  const hands = Math.max(1, Math.min(8, availableParallelism() - 1, todo.length, Math.floor(totalmem() / 2 ** 31)));
  await Promise.all(Array.from({ length: hands }, () => new Promise((done) => {
    const worker = new Worker(join(import.meta.dirname, 'builder.mjs'), { workerData: { folder }, resourceLimits: { maxOldGenerationSizeMb: 6000 } });
    worker.on('error', (error) => stop(error.message));
    worker.on('message', ({ error, part, form, seconds: took }) => {
      if (error) stop(error);
      if (form) {
        work.write(`${parts[part].name}.part`, form);
        seconds.set(part, took);
      }
      if (todo.length) worker.postMessage(todo.shift());
      else void worker.terminate().then(done);
    });
  })));
  return seconds;
}
const boxOf = ({ at }) => {
  const low = [1e9, 1e9, 1e9], high = [-1e9, -1e9, -1e9];
  for (let i = 0; i < at.length; i++) {
    low[i % 3] = Math.min(low[i % 3], at[i]);
    high[i % 3] = Math.max(high[i % 3], at[i]);
  }
  return low.map((n, k) => [n, high[k]]);
};
const table = (head, rows, left) => {
  const wide = head.map((title, k) => Math.max(title.length, ...rows.map((row) => row[k].length)));
  for (const row of [head, ...rows]) console.log(`  ${row.map((cell, k) => (left.includes(k) ? cell.padEnd(wide[k]) : cell.padStart(wide[k]))).join('  ').trimEnd()}`);
};

/** The strokes of a file, or none if there is no such file. */
const strokesIn = (name) => {
  if (!existsSync(join(folder, name))) return [];
  try {
    const all = JSON.parse(readFileSync(join(folder, name), 'utf8'));
    if (!Array.isArray(all)) throw new Error('it is a list of strokes.');
    return all;
  } catch (error) { return stop(`${name}: ${error.message}`); }
};
/** What is shown of creases.json: each in a colour that is nowhere else, and where its number goes, on what is left of the part there. */
const BRIGHT = ['#ff2d6f', '#00b7ff', '#ffd400', '#2fe05a', '#ff8a00', '#c95cff'];
const creased = () => {
  const all = strokesIn('creases.json').filter((one) => one?.line && one.from in SIDE), { place, normal, part } = work.read('mesh');
  if (!all.length) stop('There is nothing in creases.json: run the step creases.');
  const marks = all.map(({ on, from, line }, i) => {
    const [x, y, deep, near] = SIDE[from], [u, v] = line[line.length >> 1], names = [on].flat();
    let least = 1e9, spot = [0, 0, 0];
    part.forEach((p, k) => {
      if (!names.some((name) => name === parts[p].name || name === `${parts[p].name}-arms`) || normal[k * 3 + deep] * near < 0) return;
      const far = Math.hypot(place[k * 3 + x] - u, place[k * 3 + y] - v);
      if (far < least) [least, spot] = [far, [...place.subarray(k * 3, k * 3 + 3)]];
    });
    [spot[x], spot[y]] = [u, v];
    return { text: String(i + 1), dye: BRIGHT[i % BRIGHT.length], from, at: spot };
  });
  return { marks, bytes: fileOf(strokesOf(all.map((one, i) => ({ ...one, color: BRIGHT[i % BRIGHT.length], strength: 100, soft: 1, raise: 0 })), groupNames(parts))) };
};
/** What is across, up and deep from a side, and which way of that is near. */
const SIDE = { front: [0, 1, 2, -1], back: [0, 1, 2, 1], right: [2, 1, 0, 1], left: [2, 1, 0, -1] };
/** The file of the avatar: the mesh that was cut, with these strokes. */
const fileOf = (paint) => packSculpt({ joints, parts, ...work.read('mesh'), paint });
/** One stroke that changes nothing, for what has no paint yet. */
const BARE = strokesOf([{ color: '#000000', strength: 0 }], []);

// THE STEPS.
const show = [];
if (step === 'sculpt') {
  const from = performance.now(), seconds = await build(), forms = formsNow(), total = forms.reduce((sum, { index }) => sum + index.length / 3, 0);
  if (!some) work.sign('built');
  console.log(`OK: ${said(total)} triangles in ${parts.length} parts, in ${((performance.now() - from) / 1000).toFixed(1)} s. All in millimetres:`);
  table(['part', 'triangles', 'seconds', 'x', 'y', 'z', 'moves with'], parts.map(({ name, moves }, i) => [name, said(forms[i].index.length / 3), seconds.get(i)?.toFixed(1) ?? '', ...boxOf(forms[i]).map((range) => range.map(Math.round).join('..')), moves.join(' ')]), [0, 6]);
  if (total > 6e6) console.log('  That is more than anybody will see: give the parts with the most triangles a larger fine.');
  show.push('sculpt');
} else if (step !== 'look' && step !== 'move' && work.old('built')) console.log('NOTE: sculpt.mjs has changed since all of it was built. Run the step sculpt first to have that in here, unless you have built all that changed with --part.');

if (step === 'cut') {
  const most = Number(many ?? TRIANGLES), { cut } = await import('./cut.ts');
  if (!(most >= 500 && most <= TRIANGLES)) stop(`Cut it down to 500 to ${TRIANGLES} triangles. ${TRIANGLES} is what an avatar may have.`);
  const { report, ...mesh } = await cut(parts, formsNow(), most, joints.head[1]);
  work.write('mesh', mesh);
  work.sign('mesh');
  console.log(`OK: ${said(mesh.index.length / 3)} triangles. How far each part is off, in millimetres, and how much of it nobody could see and is gone:`);
  table(['part', 'before', 'after', 'off', 'hidden'], report.map(({ name, before, after, hidden, off }) => [name, said(before), said(after), off.toFixed(1), hidden > 0.05 ? `${Math.round(hidden * 100)} %` : '']), [0]);
  for (const { name, after } of report) if (!after) console.log(`  Nothing is left of ${name}: something else covers it, or it is too small.`);
  show.push('sculpt', 'cut', 'wire');
}
if (step !== 'sculpt' && step !== 'look' && !work.has('mesh')) stop('It was not cut down yet: run the step cut.');
if (step === 'creases') {
  const { creases } = await import('./creases.ts'), { BONES, weigh } = await import('../../packages/engine/extras/sculpt/SculptBones.ts'), { JOINT } = await import('../../packages/engine/extras/avatar/AvatarSkeleton.ts');
  const much = new Float32Array(BONES), armed = (part, place) => {
    weigh(joints, parts[part].moves, place, much);
    return much.slice(JOINT.leftUpperArm, JOINT.rightHand + 1).reduce((sum, n) => sum + n, 0) > 0.5;
  };
  const all = creases(parts, formsNow(), Number(many ?? 40), armed), { planFile } = await import('../../packages/engine/extras/sculpt/SculptPlan.ts');
  // What is left of the part may have nothing where a fold was, and then its stroke would paint nothing.
  const missed = all.length ? planFile(fileOf(strokesOf(all, groupNames(parts)))).sheet.missed : [], found = all.filter((_, i) => !missed.includes(i));
  writeFileSync(join(folder, 'creases.json'), `[\n${found.map((one) => `  ${JSON.stringify(one)}`).join(',\n')}\n]\n`);
  console.log(`OK: ${found.length} strokes in creases.json, the strongest first. The picture has the number of each. Take out what looks like dirt, and paint what is missing.`);
  if (found.length) show.push('creases');
  else process.exit(0);
}
if (step === 'paint') {
  const [first, second] = ['creases.json', 'paint.json'].map((name) => {
    try { return laidOut(strokesIn(name)); } catch (error) { return stop(`${name}: ${error.message}`); }
  });
  const called = (i) => (i < first.names.length ? `${first.names[i]} of creases.json` : `${second.names[i - first.names.length]} of paint.json`), few = (all) => (all.length > 6 ? `${all.slice(0, 6).join(', ')} and ${all.length - 6} more` : all.join(', ')).toLowerCase();
  if (!second.strokes.length) stop('There is no paint yet: write paint.json. tools/avatar/starter-paint.json is one to begin from, and --help paint says what it is written with.');
  const most = LIMITS.paint, both = [first, second].map(({ strokes }) => strokes.length);
  if (both[0] + both[1] > most) stop(`There may be ${most} strokes in all, and there are ${both[0]} in creases.json and ${both[1]} in paint.json. Take out the weakest of the creases, which are the last ones.`);
  if (work.old('mesh')) console.log('NOTE: sculpt.mjs has changed since it was cut down. Run the steps sculpt and cut first to have that in here.');
  try {
    const { planFile } = await import('../../packages/engine/extras/sculpt/SculptPlan.ts'), bytes = fileOf(strokesOf([...first.strokes, ...second.strokes], groupNames(parts), called)), bare = fileOf(BARE).length;
    const { mesh, sheet } = planFile(bytes) ?? stop('Lobby could not read what was written. That is a fault of this tool.');
    writeFileSync(join(folder, 'avatar.sculpt'), bytes);
    console.log(`OK: avatar.sculpt has ${said(bytes.length)} bytes: ${said(bare)} for ${said(mesh.index.length / 3)} triangles, and ${said(bytes.length - bare)} for ${mesh.strokes} strokes.`);
    if (sheet.missed.length) console.log(`  These paint nothing, for there is none of what they are on where they are, or it faces another way: ${few(sheet.missed.map(called))}.`);
    const crowded = Map.groupBy(sheet.lost, ({ group }) => group);
    for (const [group, all] of crowded) {
      const names = few(all.map(({ stroke }) => called(stroke)));
      if (group === undefined) console.log(`  There is too much paint in all, so there is no room for ${names}.`);
      else console.log(`  On ${groupNames(parts)[group]}, around [${all[0].at.map((n) => Math.round(n / UNIT)).join(',')}], too much lies on top of each other, so there these are left out: ${names}. What costs are the places of lines and areas: use fewer of them, or a disc or a ring.`);
    }
  } catch (error) { stop(error.message); }
  show.push('sculpt', 'paint');
}
if (step === 'move') {
  if (!existsSync(join(folder, 'avatar.sculpt'))) stop('It is not painted yet: run the step paint.');
  show.push('paint');
}
if (step === 'look') {
  const there = { sculpt: parts.every(({ name }) => work.has(`${name}.part`)), cut: work.has('mesh'), paint: existsSync(join(folder, 'avatar.sculpt')), creases: work.has('mesh') && existsSync(join(folder, 'creases.json')) }, wanted = kinds ?? Object.keys(there).filter((kind) => there[kind] && kind !== 'creases' && (kind !== 'cut' || !there.paint));
  for (const kind of wanted) if (!there[kind]) stop(kind in there ? `There is none of ${kind} yet.` : `--of is one or several of ${Object.keys(there).join(', ')}.`);
  if (!wanted.length) stop('There is nothing to look at yet: run the step sculpt.');
  if (wanted.includes('creases') && wanted.length > 1) stop('The numbers of the creases are a picture of their own: --of creases.');
  show.push(...wanted);
}

// THE PICTURES.
const forms = formsNow(), tall = Math.max(...forms.map((form) => boxOf(form)[1][1]));
const high = show.includes('sculpt') && forms.map((form, i) => ({ ...form, dye: parts[i].dye })).filter((_, i) => !only || only.includes(parts[i].name));
const file = join(folder, 'pictures', `${(out ?? `${step}${step !== 'look' && (views || own.length || poses) ? '-close' : ''}`).replace(/\.png$/, '')}.png`);
try {
  const numbered = show.includes('creases') ? creased() : undefined;
  await pictures({
    file, marks: numbered?.marks, work: work.path('.'), show, high, joints, tall, views, own, move: step === 'move', poses,
    bare: show.includes('cut') || show.includes('wire') ? fileOf(BARE) : undefined,
    painted: numbered?.bytes ?? (show.includes('paint') ? readFileSync(join(folder, 'avatar.sculpt')) : undefined),
  });
  console.log(`Look at ${file}`);
} catch (error) { stop(error.message.split('\n')[0]); }
process.exit(0);
