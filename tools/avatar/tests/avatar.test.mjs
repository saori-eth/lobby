// What people sculpt avatars with (../): its shapes, how what is wrong is told, and the way of the starter from millions of triangles to a file that
// Lobby takes. The pictures need a browser and are not looked at here.
//
//   node --test tools/avatar/tests/*.test.mjs
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import '../node.mjs';

const { shapes } = await import('../solid.ts'), { meshed } = await import('../net.ts'), { formOf, jointed, listed } = await import('../sculpt.ts'), { cut } = await import('../cut.ts'), { creases } = await import('../creases.ts'), { laidOut } = await import('../sets.ts');
const { groupNames, packSculpt, TRIANGLES } = await import('../../../packages/engine/extras/sculpt/SculptCode.ts'), { strokesOf, UNIT } = await import('../../../packages/engine/extras/sculpt/SculptStrokes.ts'), { planFile } = await import('../../../packages/engine/extras/sculpt/SculptPlan.ts');
const { avatarSteps, sculptGuide } = await import('../../../packages/engine/extras/avatar/AvatarSteps.ts');
const HERE = import.meta.dirname, TOOL = resolve(HERE, '../avatar.mjs'), near = (a, b, by, what) => assert.ok(Math.abs(a - b) <= by, `${what}: ${a} is not ${b}`);

test('a solid becomes a closed surface where it is', () => {
  const { at, normal, index } = meshed(shapes.ball([10, 100, 0], 40), 2), edges = new Map();
  for (let i = 0; i < at.length; i += 3) {
    const out = [at[i] - 10, at[i + 1] - 100, at[i + 2]], far = Math.hypot(...out);
    near(far, 40, 0.5, 'how far out a point is');
    assert.ok(out.reduce((sum, n, k) => sum + (n / far) * normal[i + k], 0) > 0.99, 'a point faces outwards');
  }
  for (let t = 0; t < index.length; t += 3) for (let k = 0; k < 3; k++) {
    const [a, b] = [index[t + k], index[t + ((k + 1) % 3)]];
    edges.set(`${a} ${b}`, (edges.get(`${a} ${b}`) ?? 0) + 1);
  }
  assert.ok([...edges].every(([edge, count]) => count === 1 && edges.has(edge.split(' ').reverse().join(' '))), 'every edge has a triangle on each side');
});

test('what grow is handed stands out where it says, and on both sides', () => {
  const { wrinkles, panel, patch, onto, ball, grow } = shapes, high = wrinkles([100, 1000, 0], [100, 600, 0], [[200, 10, 8, 0, 90]]);
  near(high(100, 800, -60), 8, 0.1, 'a wrinkle in its middle');
  near(high(-100, 800, -60), 8, 0.1, 'and on the left');
  assert.equal(high(100, 800, 60), 0, 'and behind');
  assert.ok(high(160, 800, -1) < 1 && high(140, 800, -40) > 2, 'it runs out to the sides');
  assert.ok(high(100, 750, -60) < 0.1, 'and is only so wide');
  const lapel = panel('front', [[-5, 1300], [60, 1300], [-5, 1100]], 4);
  near(lapel(20, 1270, -50), 4, 0.01, 'inside an outline');
  near(lapel(-20, 1270, -50), 4, 0.01, 'and on the left');
  assert.equal(lapel(55, 1120, -50), 0, 'outside of it');
  assert.equal(lapel(20, 1270, 50), 0, 'and on the back');
  near(patch('side', [0, 500], [40, 60], 3)(80, 500, 0), 3, 0.01, 'a patch from the side');
  assert.deepEqual(onto(ball([0, 1000, 0], 100), 'front', [0, 1000], 2).map(Math.round), [0, 1000, -102]);
  near(onto(grow(ball([0, 1000, 0], 100), 10), 'right', [0, 1000])[0], 110, 0.6, 'the surface of what was grown');
  assert.throws(() => onto(ball([0, 1000, 0], 100), 'front', [300, 1000]), /nothing at 300, 1000/);
});

test('what is wrong with a sculpt is told in words', () => {
  const one = (...rest) => () => listed(({ part, ball }) => part('hat', '#d5273a', ...rest, ball([0, 1000, 0], 100)));
  assert.throws(one('wool', { with: 'head' }), /Choose the finish of hat from/);
  assert.throws(one('cloth', {}), /Say what hat moves with/);
  assert.throws(one('cloth', { with: 'tail' }), /from head, body, arms, legs/);
  assert.throws(one('cloth', { with: 'head', size: 3 }), /has no option size/);
  assert.throws(() => listed(({ part }) => part('hat', 'red', 'cloth', { with: 'head' }, shapes.ball([0, 0, 0], 1))), /colour like #d5273a/);
  assert.throws(() => listed(({ part }) => part('hat', '#d5273a', 'cloth', { with: 'head' })), /solids or locks/);
  assert.throws(() => jointed({ neck: [0, 1400, 0] }), /no head in it/);
  assert.doesNotThrow(one('cloth', { with: 'head' }));
});

test('the starter goes all the way to a file that Lobby takes', async () => {
  const { default: make, joints } = await import('../starter.mjs'), parts = listed(make).map((part) => ({ ...part, fine: 4 })), forms = parts.map(formOf);
  const { report, ...mesh } = await cut(parts, forms, TRIANGLES, jointed(joints).head[1]);
  assert.ok(mesh.index.length / 3 <= TRIANGLES && mesh.index.length / 3 > TRIANGLES * 0.7, `${mesh.index.length / 3} triangles are left`);
  assert.ok(report.every(({ after, off }) => after > 100 && off < 12), 'every part is still there, and nearly where it was');
  for (let t = 0; t < mesh.index.length; t += 3) {
    const three = [0, 1, 2].map((k) => mesh.index[t + k]), [a, b, c] = three.map((v) => mesh.place.subarray(v * 3, v * 3 + 3)), [u, v] = [b, c].map((one) => [0, 1, 2].map((k) => one[k] - a[k]));
    const way = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    for (const corner of three) assert.ok(way.reduce((sum, n, k) => sum + n * mesh.normal[corner * 3 + k], 0) >= -0.01 * Math.hypot(...way), 'a corner faces the way of its triangle, also where something is thin');
  }
  const lost = creases(parts, forms, 20, () => false), paint = laidOut(JSON.parse(readFileSync(resolve(HERE, '../starter-paint.json'), 'utf8'))).strokes;
  assert.ok(lost.length > 3 && lost.every(({ on, line }) => parts.some(({ name }) => name === on) && line.length > 1), 'there are folds to paint');
  const file = packSculpt({ joints, parts, ...mesh, paint: strokesOf([...lost, ...paint], groupNames(parts)) }), plan = planFile(file);
  assert.ok(file.length < 20000, `${file.length} bytes`);
  assert.equal(plan.mesh.index.length, mesh.index.length);
  assert.deepEqual(plan.sheet.lost, []);
  assert.ok(plan.sheet.missed.every((stroke) => stroke < lost.length), 'every stroke of the starter paints something');
});

test('cut down, small things and light hold, and nothing is left of what is covered', async () => {
  const { ball, box, grow, limb } = shapes, ripple = (x, y) => 4 * Math.sin(y / 6), parts = listed(({ part }) => {
    part('coat', '#1f3158', 'cloth', { with: 'body', fine: 3 }, grow(limb([0, 900, 0], [0, 1300, 0], 150, 150), 0, ripple));
    part('vest', '#dcc9a0', 'cloth', { with: 'body', fine: 3 }, limb([0, 950, 0], [0, 1250, 0], 110, 110));
    part('buckle', '#966920', 'metal', { with: 'body', fine: 1.5 }, box([0, 1100, -165], [60, 40, 12], { round: 3 }));
    part('hands', '#bd7c52', 'skin', { with: 'arms', fine: 2 }, ball([400, 900, 0], 40));
  });
  assert.deepEqual(parts.map(({ keep }) => keep), [1, 1, 1, 2]);
  const { report, place, normal, part } = await cut(parts, parts.map(formOf), 600, 1500), [coat, vest, buckle, hands] = report;
  assert.equal(vest.after, 0, 'the vest under a closed coat takes nothing from the others');
  assert.ok(buckle.off < coat.off && hands.off < coat.off, `${buckle.off}, ${hands.off} and ${coat.off} mm`);
  // The folds are gone, and so is their light: what is left faces straight out of the coat.
  for (let v = 0; v < part.length; v++) if (part[v] === 0 && place[v * 3 + 1] > 950 && place[v * 3 + 1] < 1250) {
    const [x, , z] = place.subarray(v * 3, v * 3 + 3), out = (x * normal[v * 3] + z * normal[v * 3 + 2]) / Math.hypot(x, z);
    assert.ok(out > 0.9, `a point of the coat faces ${Math.round((Math.acos(out) * 180) / Math.PI)} degrees aside`);
  }
});

test('what is worn close under something else gives way by what the two are off, and no more', async () => {
  const { ball, keep, above, below, limb } = shapes, parts = listed(({ part }) => {
    part('head', '#d9a283', 'skin', { with: 'head', fine: 3 }, ball([0, 1500, 0], 100));
    part('hair', '#3a2a26', 'cloth', { with: 'head', fine: 3 }, keep(2, ball([0, 1500, 0], 108), above(1500)));
    part('leg', '#4a5a78', 'cloth', { with: 'legs', fine: 3 }, keep(0, limb([100, 0, 0], [100, 500, 0], 60, 60), above(0), below(450)));
  }), { place, part, index, report } = await cut(parts, parts.map(formOf), 900, 1450);
  const most = (report[0].off + report[1].off) / 2;
  let deepest = 0;
  for (const v of new Set(index)) if (part[v] === 0) deepest = Math.max(deepest, 100 - Math.hypot(place[v * 3], place[v * 3 + 1] - 1500, place[v * 3 + 2]));
  assert.ok(report[0].hidden > 0.3, 'what the hair covers is gone');
  const skin = [...new Set(index)].filter((v) => part[v] === 0), highest = Math.max(...skin.map((v) => place[v * 3 + 1]));
  assert.ok(highest > 1501 && highest < 1525, `the skin goes on under the edge of the hair at 1500, but only to ${highest}`);
  assert.ok(deepest < Math.max(1.5, most + 0.5), `the skin at the edge of the hair lies ${deepest.toFixed(1)} mm deep, and the two are ${most.toFixed(1)} mm off`);
});

test('a set is moved, sized and turned as one, and on the left as in a mirror', () => {
  const eye = [{ from: 'front', disc: [35, 100, 9], color: '#5a7d9a', mirror: true }, { from: 'front', disc: [-38, 105, 2], color: '#ffffff' }, { from: 'front', line: [[30, 100], [50, 100]], width: 2, color: '#000000' }], other = { from: 'back', disc: [0, 900, 4], color: '#ffffff' };
  const same = (got, wanted) => got.flat().forEach((n, i) => near(n, wanted.flat()[i], 1e-9, `number ${i + 1} of ${JSON.stringify(got)}`));
  const { strokes, names } = laidOut([other, { set: eye, about: [35, 100], move: [2, -4], size: [1.5, 0.5] }, { set: [eye[2]], about: [30, 100], turn: 90 }]);
  assert.deepEqual(names, ['Stroke 1', 'Stroke 1 of set 2', 'Stroke 2 of set 2', 'Stroke 3 of set 2', 'Stroke 1 of set 3']);
  assert.equal(strokes[0], other);
  same(strokes[1].disc, [37, 96, 4.5]);
  same(strokes[2].disc, [-(35 + 2 + 3 * 1.5), 100 - 4 + 2.5, 1]);
  same(strokes[3].line, [[29.5, 96], [59.5, 96]]);
  assert.equal(strokes[3].width, 1);
  same(strokes[4].line, [[30, 100], [30, 120]]);
  assert.deepEqual(eye[0].disc, [35, 100, 9], 'the strokes of the file are left alone');
  assert.equal(strokesOf(strokes, []).length, 5);
  for (const [set, says] of [[{ set: [] }, /Set 1 is a list/], [{ set: eye, size: 2 }, /say with about/], [{ set: eye, move: 3 }, /move of Set 1/], [{ set: eye, by: 1 }, /no field by/], [{ set: [{ set: eye }] }, /and not a set/]]) assert.throws(() => laidOut([set]), says);
});

test('where too much paint lies on top of each other is told, and what is left out there', async () => {
  const { ball, limb } = shapes, parts = listed(({ part }) => part('head', '#d9a283', 'skin', { with: ['head', 'body'], fine: 5 }, ball([0, 1500, 0], 100), limb([0, 100, 0], [0, 1300, 0], 100, 100))), { report: _, ...mesh } = await cut(parts, parts.map(formOf), 500, 1450);
  const { joints } = await import('../starter.mjs'), swirl = { on: 'head', from: 'front', color: '#5a7d9a', smooth: true, area: Array.from({ length: 14 }, (_, i) => [Math.cos(i * 0.45) * 20, 1500 + Math.sin(i * 0.45) * 20]) };
  const sheetOf = (count) => planFile(packSculpt({ joints, parts, ...mesh, paint: strokesOf(Array(count).fill(swirl), groupNames(parts)) })).sheet;
  assert.deepEqual(sheetOf(2).lost, []);
  const { lost, missed } = sheetOf(30), [first] = lost, [x, y, z] = first.at.map((n) => n / UNIT);
  assert.deepEqual(missed, []);
  assert.ok(lost.length > 5 && lost.every(({ stroke }) => stroke > 2), 'the last of them are left out');
  assert.equal(first.group, 0);
  assert.ok(Math.hypot(x, y - 1500) < 60 && z < -60, `at ${[x, y, z]}`);
});

test('the command says what it takes, and what is missing', () => {
  mkdirSync(tmpdir(), { recursive: true });
  const folder = mkdtempSync(join(tmpdir(), 'avatar-')), run = (...args) => {
    try { return execFileSync(process.execPath, [TOOL, ...args], { cwd: folder, encoding: 'utf8' }); } catch (error) { return error.stdout; }
  };
  try {
    assert.match(run(), /avatar\.mjs sculpt/);
    for (const page of ['sculpt', 'joints', 'paint']) assert.match(run('--help', page), new RegExp(`^# ${page}`, 'i'));
    assert.match(run('sculpt'), /WRONG: There is no sculpt\.mjs in this folder/);
    assert.match(run('bake'), /WRONG: There is no step bake/);
    writeFileSync(join(folder, 'sculpt.mjs'), 'export const joints = {};\nexport default ({ part, ball }) => {\n  part("hat", "red", "cloth", { with: "head" }, ball([0, 0, 0], 9));\n};\n');
    assert.match(run('sculpt'), /WRONG: sculpt\.mjs, line 3: The colour of hat/);
  } finally { rmSync(folder, { recursive: true, force: true }); }
});

test('the help has every shape, and the steps speak of what there is', () => {
  const help = readFileSync(resolve(HERE, '../HELP.md'), 'utf8'), usage = readFileSync(TOOL, 'utf8').split('\nimport ')[0];
  for (const name of Object.keys(shapes)) assert.ok(help.includes(`${name}(`), `${name} is not in HELP.md`);
  const said = [sculptGuide, ...avatarSteps.map(({ prompt }) => prompt)].join('\n');
  for (const [, step] of said.matchAll(/\bstep (sculpt|cut|creases|paint|move|look)\b/g)) assert.ok(usage.includes(`avatar.mjs ${step}`), `there is no step ${step}`);
  for (const [, views] of said.matchAll(/--view ([a-z,-]+)/g)) for (const view of views.split(',')) assert.ok(usage.includes(view), `there is no view ${view}`);
  for (const file of ['HELP.md', 'starter.mjs', 'starter-paint.json']) assert.ok(said.includes(file) && readFileSync(resolve(HERE, '..', file)).length, `${file} is not spoken of`);
});
