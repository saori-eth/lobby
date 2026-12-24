// The rise and fall of the land and the avenues built into it (../extras/world/relief). Run it with `node --test 'packages/engine/tests/*.test.mjs'`.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as THREE from 'three/webgpu';
import './resolve-ts.mjs';

const { Relief, STEEPEST, avenue, landAmong, wild } = await import('../extras/world/relief.ts');
const { DISTRICT_SIZE: SIZE } = await import('../extras/world/grid.ts');

const site = (x, z, wide, deep = wide) => ({ min: { x, z }, size: { x: wide, z: deep } });
const BLOCKS = new Map([['a', site(300, 300, 32)], ['b', site(-220, 40, 64, 16)], ['c', site(60, -600, 16)]]), SITES = [...BLOCKS.values()];

/** The land around somebody who has stood at each of the places in turn until it had settled. */
function landFrom(places, sites = BLOCKS, areas = []) {
  const land = new Relief();
  for (const [x, z, y = 1.7] of places) {
    let pictures = 0;
    do land.follow(new THREE.Vector3(x, y, z), () => sites, areas, 350, 0.1); while (!land.settled && ++pictures < 4000);
    assert.ok(land.settled, 'the land never settles');
  }
  return land;
}
const close = (is, wanted, by, what) => assert.ok(Math.abs(is - wanted) <= by, `${what}: ${is}, and not ${wanted}`);

test('open land rises and falls, and never abruptly', () => {
  let low = Infinity, high = -Infinity, steepest = 0;
  for (let x = -4000; x < 4000; x += 37) for (let z = -4000; z < 4000; z += 41) {
    const is = wild(x, z);
    [low, high] = [Math.min(low, is), Math.max(high, is)];
    steepest = Math.max(steepest, Math.hypot(wild(x + 1, z) - is, wild(x, z + 1) - is));
  }
  assert.ok(high - low > 20 && high - low < 60, `${low} to ${high}`);
  assert.ok(steepest < 0.4, `${steepest}`);
});

test('a block stands on level ground at 0, and so does who arrives', () => {
  const land = landFrom([[280, 280]]);
  for (const { min, size } of SITES) for (let x = min.x - 3; x <= min.x + size.x + 3; x += 1.5) for (let z = min.z - 3; z <= min.z + size.z + 3; z += 1.5) close(landAmong(x, z, SITES), 0, 1e-4, `${x}, ${z}`);
  for (let x = 297; x <= 335; x += 0.7) for (let z = 297; z <= 335; z += 0.7) close(land.at(x, z), 0, x > 300 && x < 332 && z > 300 && z < 332 ? 1e-4 : 0.02, `${x}, ${z}`);
  for (let turn = 0; turn < 6.3; turn += 0.3) close(landAmong(20 * Math.cos(turn), 20 * Math.sin(turn), []), 0, 1e-9, 'the start');
});

test('an avenue is level from curb to curb, and its banks are steeper than the hills', () => {
  let cuttings = 0, banks = 0;
  for (let line = 2; line < 7; line++) for (let along = 0; along < 8 * SIZE; along += 9) {
    const high = avenue(true, line, along, []), away = Math.abs(((along % SIZE) + SIZE) % SIZE - SIZE / 2);
    for (const off of [-12, -6, 6, 12]) close(landAmong(line * SIZE + off, along, []), high, 1e-9, `${off} m from the middle, at ${along}`);
    if (away > 80) continue;
    // Beside it the land is as it would be without it as soon as a bank can reach that.
    const beside = landAmong(line * SIZE + 24, along, []) - high, open = wild(line * SIZE + 24, along) - high;
    if (Math.abs(open) > 1) assert.ok(beside / open > 0 && beside / open < 1.05 && Math.abs(beside) <= 5, `${beside} where the land is ${open}`);
    if (beside > 3) cuttings++;
    if (beside < -3) banks++;
  }
  assert.ok(cuttings > 20 && banks > 20, `${cuttings} in cuttings, ${banks} on embankments`);
});

test('an avenue goes up and down by no more than it may, and crossings are level', () => {
  let steepest = 0;
  for (const alongZ of [true, false]) for (let line = -8; line <= 8; line++) for (let along = 3 * SIZE; along < 12 * SIZE; along += 2) {
    steepest = Math.max(steepest, Math.abs(avenue(alongZ, line, along + 1, []) - avenue(alongZ, line, along, [])));
  }
  assert.ok(steepest <= STEEPEST + 1e-6 && steepest > STEEPEST / 3, `${steepest}`);
  // Near blocks it has to come down to them, which takes a little more.
  steepest = 0;
  for (const line of [-1, 0, 1, 2]) for (let along = -4 * SIZE; along < 4 * SIZE; along += 1) steepest = Math.max(steepest, Math.abs(avenue(true, line, along + 1, SITES) - avenue(true, line, along, SITES)));
  assert.ok(steepest < 0.12, `${steepest}`);
  for (let i = -3; i <= 3; i++) for (let k = -3; k <= 3; k++) {
    const middle = landAmong(i * SIZE, k * SIZE, SITES);
    for (const [x, z] of [[14, 14], [-14, 14], [22, 0], [0, -22], [-20, 5]]) close(landAmong(i * SIZE + x, k * SIZE + z, SITES), middle, 1e-9, `the crossing ${i}, ${k}`);
  }
});

test('nowhere is there a step', () => {
  let steepest = 0;
  for (let x = -400; x < 700; x += 3.7) for (let z = -700; z < 500; z += 4.3) {
    const is = landAmong(x, z, SITES);
    steepest = Math.max(steepest, Math.abs(landAmong(x + 0.25, z, SITES) - is) * 4, Math.abs(landAmong(x, z + 0.25, SITES) - is) * 4);
  }
  assert.ok(steepest < 0.75, `${steepest}`);
});

test('where the margins are wide the level ground of an avenue is as wide', () => {
  const areas = [{ name: 'wide', districts: [2, 0, 4, 1], rules: { margin: 22, gap: 4, maxSide: 64 } }], high = avenue(true, 3, 128, []);
  close(landAmong(3 * SIZE + 20, 128, [], areas), high, 1e-9, 'within the margin');
  assert.ok(Math.abs(landAmong(3 * SIZE + 20, 128, []) - high) > 0.1, 'it is as wide everywhere');
});

test('it is the same land whichever way somebody came', () => {
  const straight = landFrom([[260, 250]]), around = landFrom([[-3000, 900], [-700, -300], [0, 0], [200, 150], [260, 250]]);
  for (let x = -300; x < 900; x += 13) for (let z = -300; z < 900; z += 17) close(around.at(x, z), straight.at(x, z), 1e-3, `${x}, ${z}`);
});

test('a block that comes levels the land under it by and by, and gives it back when it goes', () => {
  const land = landFrom([[640, 400]], new Map()), eye = new THREE.Vector3(640, 1.7, 400), before = land.at(640, 400), sites = new Map([['new', site(632, 392, 16)]]);
  assert.ok(Math.abs(before) > 1, `${before}`);
  land.follow(eye, () => sites, [], 350, 0.3);
  let last = land.at(640, 400), most = 0;
  for (let n = 0; n < 1200 && !(n > 200 && land.settled); n++) {
    land.follow(eye, () => sites, [], 350, 1 / 60);
    most = Math.max(most, Math.abs(land.at(640, 400) - last));
    last = land.at(640, 400);
  }
  close(last, 0, 1e-4, 'under the block');
  assert.ok(most < 0.6, `${most} m in one picture`);
  do land.follow(eye, () => new Map(), [], 350, 0.3); while (!land.settled || Math.abs(land.at(640, 400) - before) > 0.01);
});

test('who looks at the land meets the place that the plain has there', () => {
  const land = landFrom([[460, 420]]), eye = new THREE.Vector3(460, 1.9, 420);
  let met = 0;
  for (let turn = 0; turn < 6.28; turn += 0.17) for (const down of [-0.5, -0.2, -0.08, -0.03]) {
    const way = new THREE.Vector3(Math.cos(turn), down, Math.sin(turn)).normalize(), plain = land.level(eye, way.clone());
    if (plain.y >= 0) continue;
    const far = eye.y / -plain.y, [x, z] = [eye.x + plain.x * far, eye.z + plain.z * far];
    // The place is drawn where the look goes.
    const drawn = new THREE.Vector3(x - eye.x, land.rise(x, z) - eye.y, z - eye.z);
    if (drawn.length() > 400) continue;
    met++;
    assert.ok(drawn.normalize().angleTo(way) < 2e-3, `${turn}, ${down}: ${drawn.angleTo(way)}`);
  }
  assert.ok(met > 60, `${met}`);
});

test('until somebody has arrived it is the plain, and after a far jump the land rises anew', () => {
  const land = new Relief(), eye = new THREE.Vector3(460, 1.7, 420);
  for (let n = 0; n < 400; n++) land.follow(eye, () => BLOCKS, [], 350, 0.05, false);
  assert.equal(land.amount.value, 0);
  assert.equal(land.rise(500, 470), 0);
  const way = new THREE.Vector3(0.6, -0.1, 0.4).normalize();
  assert.deepEqual(land.level(eye, way.clone()), way);
  for (let n = 0, last = 0; n < 200; n++) {
    land.follow(eye, () => BLOCKS, [], 350, 0.05);
    assert.ok(land.amount.value - last < 0.03, 'it rises at once');
    last = land.amount.value;
  }
  assert.equal(land.amount.value, 1);
  // Riding on is no jump.
  land.follow(eye.setX(eye.x + 70), () => BLOCKS, [], 350, 0.05);
  assert.equal(land.amount.value, 1);
  land.follow(eye.set(9000, 1.7, -7000), () => BLOCKS, [], 350, 0.05);
  assert.equal(land.amount.value, 0);
});
