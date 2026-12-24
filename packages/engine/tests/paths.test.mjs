// The paths between the blocks of a district (../extras/world/paths) and how they lie in the land (../extras/world/relief). Run it with `node --test 'packages/engine/tests/*.test.mjs'`.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as THREE from 'three/webgpu';
import './resolve-ts.mjs';

const { ACROSS, CUT, crossingAt, pathsOf } = await import('../extras/world/paths.ts');
const { CELL, CELLS, raiseCountry, spread } = await import('../extras/world/land.ts');
const { Relief } = await import('../extras/world/relief.ts');

const country = raiseCountry(), plain = () => 0, hills = (x, z) => spread(country.high, CELLS, CELL, x, z);
const block = (x, z, width, depth) => ({ min: { x, z }, size: { x: width, z: depth } });
const CITY = [block(40, 40, 24, 24), block(120, 60, 16, 32), block(60, 150, 32, 16), block(180, 180, 20, 20), block(150, 110, 8, 8)];
const find = (blocks, land = plain, x = 0, z = 0, avenues = undefined) => pathsOf(x, z, blocks, 9, 12, land, avenues);
/** On a mountain. */
const NONE = [false, false, false, false];

/** The joints with light in them, as the two crossings that each is between. */
function joints({ alongX, alongZ }) {
  const all = [];
  for (let n = 0; n < ACROSS * ACROSS; n++) {
    if (alongX[n]) all.push([n, n + 1, alongX[n]]);
    if (alongZ[n]) all.push([n, n + ACROSS, alongZ[n]]);
  }
  return all;
}
const place = (n, x0 = 0, z0 = 0) => [crossingAt(x0, n % ACROSS), crossingAt(z0, Math.floor(n / ACROSS))];
const outside = ([x, z], { min, size }) => Math.max(min.x - x, x - min.x - size.x, min.z - z, z - min.z - size.z);

test('the paths are the same whichever block became known first', () => {
  const paths = find(CITY);
  assert.deepEqual(find([...CITY].reverse()), paths);
  assert.deepEqual(find([CITY[2], CITY[4], CITY[0], CITY[3], CITY[1]]), paths);
});

test('every block is joined with the avenue, over the paths and the other blocks', () => {
  const paths = find(CITY), all = joints(paths);
  assert.ok(all.length > 10 && all.length < 150, `${all.length} joints`);
  // Who has come to a crossing has come to the blocks right at it, and from those to every crossing right at them.
  const edge = (n) => { const [x, z] = place(n); return Math.min(x, z, 256 - x, 256 - z) < 12; };
  const at = new Set(all.flatMap(([from, to]) => [from, to]).filter(edge)), blocks = new Set();
  for (let before = -1; before !== at.size + blocks.size;) {
    before = at.size + blocks.size;
    for (const [from, to] of all) if (at.has(from) || at.has(to)) at.add(from).add(to);
    for (const n of at) for (const one of CITY) if (outside(place(n), one) < 4) blocks.add(one);
    for (const [from, to] of all) for (const n of [from, to]) for (const one of blocks) if (outside(place(n), one) < 4) at.add(n);
  }
  assert.equal(blocks.size, CITY.length);
});

test('no path goes through a block or along the pavement, and a lone block at the avenue has none', () => {
  for (const [from, to] of joints(find(CITY))) {
    const middle = place(from).map((n, i) => (n + place(to)[i]) / 2);
    for (const one of CITY) assert.ok(outside(middle, one) >= 0, `${middle}`);
    const [x, z] = middle, side = Math.min(x, z, 256 - x, 256 - z);
    assert.ok(side >= 10, `${middle}`);
  }
  assert.equal(find([block(12, 12, 16, 16)]), undefined);
  assert.equal(find([]), undefined);
});

test('where there is no avenue the blocks are only joined with each other, and one that is alone with nothing', () => {
  assert.equal(find([CITY[0]], plain, 0, 0, NONE), undefined);
  const paths = find(CITY, plain, 0, 0, NONE), all = joints(paths), far = all.flatMap(([from, to]) => [paths.far[from], paths.far[to]]);
  for (const [from, to] of all) for (const n of [from, to]) { const [x, z] = place(n); assert.ok(Math.min(x, z, 256 - x, 256 - z) > 12, `${x}, ${z}`); }
  const at = new Set([CITY[0]]);
  for (let before = 0; before !== at.size;) {
    before = at.size;
    const on = new Set();
    for (let more = -1; more !== on.size;) {
      more = on.size;
      for (const [from, to] of all) if (on.has(from) || on.has(to) || [...at].some((one) => [from, to].some((n) => outside(place(n), one) < 4))) on.add(from).add(to);
    }
    for (const n of on) for (const one of CITY) if (outside(place(n), one) < 4) at.add(one);
  }
  assert.equal(at.size, CITY.length);
  assert.ok(Math.min(...far) === 0 && Math.max(...far) > 5);
  // With an avenue on one side alone they set out from there.
  const west = find([CITY[3]], plain, 0, 0, [true, false, false, false]), crossings = joints(west).flatMap(([from, to]) => [from, to]).map((n) => place(n)[0]);
  assert.ok(Math.min(...crossings) < 13 && Math.max(...crossings) < 182, `${crossings}`);
});

test('light runs along a path from the avenue on: a crossing is one joint farther than the one before it', () => {
  const paths = find(CITY);
  for (const [low, next, way] of joints(paths)) assert.equal(paths.far[way === 1 ? next : low] - paths.far[way === 1 ? low : next], 1);
});

test('a path goes around a steep place, and straight on where it is level', () => {
  const blocks = [block(112, 200, 32, 16)], hill = (x, z) => 60 * Math.exp(-(((x - 128) / 26) ** 2) - ((z - 232) / 14) ** 2);
  const steepest = (paths, land) => Math.max(...joints(paths).map(([a, b]) => Math.abs(land(...place(a)) - land(...place(b))) / 4));
  const straight = find(blocks), around = find(blocks, hill);
  assert.ok(steepest(straight, hill) > 0.9 && steepest(around, hill) < 0.5, `${steepest(straight, hill)} and ${steepest(around, hill)}`);
  assert.equal(new Set(joints(straight).map(([a, b]) => b - a)).size, 1, 'no turn on the plain');
});

test('a path goes evenly up and down, and is never cut deeper into the land than it may be', () => {
  const [x0, z0] = [-2816, -768], blocks = [block(-2776, -754, 20, 20), block(-2660, -720, 24, 24), block(-2756, -638, 32, 32), block(-2690, -590, 16, 16)];
  const paths = find(blocks, hills, x0, z0), rough = [], even = [];
  let cut = 0;
  for (const [a, b] of joints(paths)) {
    for (const n of [a, b]) cut = Math.max(cut, Math.abs(paths.high[n] - hills(...place(n, x0, z0))));
    const next = joints(paths).find(([from]) => from === b);
    if (!next || next[1] - b !== b - a) continue;
    const bend = (of) => Math.abs(of(a) - 2 * of(b) + of(next[1]));
    even.push(bend((n) => paths.high[n]));
    rough.push(bend((n) => hills(...place(n, x0, z0))));
  }
  const sum = (list) => list.reduce((all, n) => all + n, 0);
  assert.ok(cut > 0.05 && cut <= CUT + 1e-3, `${cut}`);
  assert.ok(sum(even) < sum(rough) * 0.8, `${sum(even)} against ${sum(rough)}`);
});

test('the land has the paths cut into it, and no block stands higher or lower for them', () => {
  const [x0, z0] = [-2816, -768], blocks = [block(-2776, -754, 20, 20), block(-2660, -720, 24, 24), block(-2756, -638, 32, 32)];
  const land = new Relief(), eye = new THREE.Vector3(-2700, 2, -660), own = find(blocks, hills, x0, z0, NONE);
  land.become(country);
  const alone = blocks.map((one) => land.stands(one));
  land.follow(eye, () => blocks.map((one, n) => [`${n}`, one]), [], 1 / 60);
  assert.deepEqual(blocks.map((one) => land.stands(one)), alone);
  // The graphics card has each joint where the crossing is, by the remainder of its number.
  const { data, width } = land.lanes.image;
  let lit = 0;
  for (let i = 0; i < data.length; i += 4) lit += Number(data[i] > 0) + Number(data[i + 1] > 0);
  assert.equal(lit, joints(own).length);
  for (const [a, b, way] of joints(own)) {
    const [x, z] = place(a, x0, z0).map((n) => Math.floor(n / 4) & width - 1);
    assert.equal(data[(z * width + x) * 4 + Number(b - a !== 1)], way * 100);
    assert.equal(data[(z * width + x) * 4 + 3], 255, 'what is there from the start has all of its light');
  }
  // One that is only being placed has level ground, but no path: what is between the two is what the path has cut.
  const [x1, z1] = [512, 256], one = block(624, 366, 16, 16), by = new THREE.Vector3(640, 2, 400), with_ = new Relief(), without = new Relief(), path = new Set(joints(find([one], hills, x1, z1)).flatMap(([a, b]) => [a, b]));
  for (const [relief, name] of [[with_, 'a'], [without, '']]) {
    relief.become(country);
    relief.follow(by, () => [[name, one]], [], 1 / 60);
  }
  let most = 0;
  for (let n = 0; n < ACROSS * ACROSS; n++) {
    const at = place(n, x1, z1), cut = Math.abs(with_.at(...at) - without.at(...at));
    if ([n, n - 1, n + 1, n - ACROSS, n + ACROSS].some((near) => path.has(near))) most = Math.max(most, cut);
    else assert.ok(cut < 1e-6, `${at} is ${cut} m off, and no path is near`);
  }
  assert.ok(most > 0.05 && most < 2 * CUT, `${most}`);
});

test('a path is found once the blocks around it have come, and its light comes little by little', () => {
  const land = new Relief(), eye = new THREE.Vector3(100, 2, 100), sites = [];
  land.become(country);
  const go = (seconds) => { for (let t = 0; t < seconds; t += 0.05) land.follow(eye, () => sites, [], 0.05); };
  const light = () => { const { data } = land.lanes.image; let [lit, most] = [0, 0]; for (let i = 0; i < data.length; i += 4) if (data[i] || data[i + 1]) { lit++; most = Math.max(most, data[i + 3]); } return [lit, most]; };
  go(0.5);
  assert.deepEqual(light(), [0, 0]);
  const stills = land.lanes.version;
  for (const [n, one] of CITY.entries()) {
    sites.push([`${n}`, one]);
    go(0.3);
    assert.deepEqual(light(), [0, 0], 'not while there is more to come');
  }
  assert.equal(land.lanes.version, stills);
  go(0.8);
  const [lit, most] = light();
  assert.ok(lit > 10 && most > 0 && most < 200, `${lit}, ${most}`);
  go(2);
  assert.equal(light()[1], 255);
  const version = land.lanes.version;
  go(1);
  assert.equal(land.lanes.version, version, 'nothing is sent while nothing changes');
  // One that is only being placed is led to by none.
  sites.push(['', block(200, 60, 16, 16)]);
  go(3);
  assert.equal(light()[0], lit);
});
