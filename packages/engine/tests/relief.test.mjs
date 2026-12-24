// The rise and fall of the land and what is cut into it (../extras/world/relief). Run it with `node --test 'packages/engine/tests/*.test.mjs'`.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as THREE from 'three/webgpu';
import './resolve-ts.mjs';

const { Relief, STEEPEST } = await import('../extras/world/relief.ts');
const { CELL, CELLS, CITY, raiseCountry, spread } = await import('../extras/world/land.ts');
const { DISTRICT_SIZE: SIZE } = await import('../extras/world/grid.ts');

const site = (x, z, wide, deep = wide) => ({ min: { x, z }, size: { x: wide, z: deep } });
const COUNTRY = raiseCountry();
/** Blocks in the city, among the hills, at an avenue and on a mountain. */
const BLOCKS = new Map([['city', site(60, -200, 16)], ['hills', site(640, 380, 32)], ['door', site(524, 420, 12)], ['wide', site(-700, 300, 64, 16)], ['range', site(-2670, -720, 20)]]);

/** The land around somebody who has stood at each of the places in turn until it had settled. */
function landFrom(places, sites = BLOCKS, areas = []) {
  const land = new Relief();
  land.become(COUNTRY);
  for (const [x, z, y = 1.7] of places) {
    let pictures = 0;
    do land.follow(new THREE.Vector3(x, y, z), () => sites, areas, 0.1); while (!land.settled && ++pictures < 4000);
    assert.ok(land.settled, 'the land never settles');
  }
  return land;
}
const close = (is, wanted, by, what) => assert.ok(Math.abs(is - wanted) <= by, `${what}: ${is}, and not ${wanted}`);
const bare = (x, z) => spread(COUNTRY.high, CELLS, CELL, x, z);

test('the city is level, and so are the avenues around it', () => {
  const land = landFrom([[0, 0]]);
  for (let x = -CITY; x <= CITY; x += 11) for (let z = -CITY; z <= CITY; z += 13) close(land.at(x, z), 0, 1e-3, `${x}, ${z}`);
  assert.equal(land.under.value, 0);
});

test('a block stands on level ground, as high as the land under it is on average, whoever builds beside it', () => {
  const alone = landFrom([[640, 380]], new Map([['hills', BLOCKS.get('hills')]])), among = landFrom([[640, 380]]), mountain = landFrom([[-2670, -700]]);
  let highest = 0;
  for (const [name, one] of BLOCKS) {
    const { min, size } = one, land = name === 'range' ? mountain : among, high = land.stands(one);
    assert.equal(alone.stands(one), high, name);
    if (Math.abs(min.x - land.under.value) > 3000 || (name === 'city' || name === 'wide')) continue;
    // Where it is at an avenue the pavement of that begins before it.
    for (let x = min.x + (name === 'door' ? 2 : -2); x <= min.x + size.x + 2; x += 0.9) for (let z = min.z - 2; z <= min.z + size.z + 2; z += 0.9) close(land.at(x, z), high, 1e-3, `${name} at ${x}, ${z}`);
    highest = Math.max(highest, high);
  }
  assert.ok(highest > 100, `${highest}`);
  // It digs in as deep as it has to and no deeper, wherever no avenue is near.
  for (const [name, land] of [['hills', among], ['range', mountain]]) {
    const { min, size } = BLOCKS.get(name), under = [];
    for (let x = 0; x <= size.x; x += 2) for (let z = 0; z <= size.z; z += 2) under.push(bare(min.x + x, min.z + z));
    close(land.stands(BLOCKS.get(name)), under.reduce((sum, high) => sum + high) / under.length, 0.2 * (Math.max(...under) - Math.min(...under)), name);
  }
  // One at an avenue is as high as that is before its door.
  close(among.stands(BLOCKS.get('door')), among.avenue(true, 2, 426), 0.05, 'the door');
});

test('an avenue is level from curb to curb, and runs through cuttings and on embankments', () => {
  const land = landFrom([[700, 700]], new Map());
  let cuttings = 0, banks = 0;
  for (let line = 1; line <= 4; line++) for (let along = 0; along < 6 * SIZE; along += 9) {
    if (Math.max(Math.abs(line * SIZE - 700), Math.abs(along - 700)) > 800 || Math.abs((along % SIZE) - SIZE / 2) > 80 || land.lies(true, line, along) < 1) continue;
    const high = land.avenue(true, line, along);
    // Between two places of the texture it goes on straight.
    for (const off of [-11, -6, 6, 11]) close(land.at(line * SIZE + off, along), high, 0.02, `${off} m from the middle, at ${along}`);
    const beside = land.at(line * SIZE + 24, along) - high, open = bare(line * SIZE + 24, along) - high;
    if (Math.abs(open) > 1.5) assert.ok(beside / open > 0 && beside / open < 1.2 && Math.abs(beside) < 5.5, `${beside} where the land is ${open}`);
    if (beside > 2) cuttings++;
    if (beside < -2) banks++;
  }
  assert.ok(cuttings > 10 && banks > 10, `${cuttings} in cuttings, ${banks} on embankments`);
});

test('no block bends the road that it stands at, however steep that is', () => {
  const none = landFrom([[0, 0]], new Map());
  let steepest = 0, apart = 0;
  for (const alongZ of [true, false]) for (let line = -3; line <= 3; line += 2) for (let part = -3; part < 3; part += 2) {
    if (none.lies(alongZ, line, (part + 0.5) * SIZE) < 1) continue;
    const door = (along, side, wide, deep) => { const across = side > 0 ? line * SIZE + 12 : line * SIZE - 12 - deep; return alongZ ? site(across, along, deep, wide) : site(along, across, wide, deep); };
    const middle = (part + 0.5) * SIZE, sites = new Map([[1, door(middle - 80, 1, 64, 40)], [2, door(middle, 1, 24, 24)], [3, door(middle - 40, -1, 90, 60)]]);
    const land = landFrom([alongZ ? [line * SIZE, middle] : [middle, line * SIZE]], sites), at = (off, along) => alongZ ? land.at(line * SIZE + off, along) : land.at(along, line * SIZE + off);
    // From one place of the texture to the next, which is what is drawn.
    for (let along = middle - 98; along < middle + 98; along += 4) {
      const high = land.avenue(alongZ, line, along);
      for (const off of [-9, -4, 0, 4, 9]) close(at(off, along), high, 1e-3, `${off} m from the middle of ${line}, at ${along}`);
      steepest = Math.max(steepest, Math.abs(high - land.avenue(alongZ, line, along + 4)) / 4);
    }
    for (const one of sites.values()) apart = Math.max(apart, Math.abs(land.stands(one) - land.avenue(alongZ, line, alongZ ? one.min.z : one.min.x)));
  }
  assert.ok(steepest > 0.15 && apart > 2, `${steepest}, ${apart}`);
});

test('avenues are never steep, end where the mountains begin, and none leads up to a block there', () => {
  const land = landFrom([[0, 0]], new Map());
  let there = 0, gone = 0;
  for (let line = -16; line < 16; line++) for (let part = -16; part < 16; part++) for (const alongZ of [true, false]) {
    if (land.lies(alongZ, line, (part + 0.5) * SIZE) < 1) {
      gone++;
      continue;
    }
    there++;
    for (let n = 0; n < 32; n++) {
      const at = (part + n / 32) * SIZE, rise = Math.abs(land.avenue(alongZ, line, at + 8) - land.avenue(alongZ, line, at)) / 8;
      assert.ok(rise < STEEPEST * 1.4, `${rise} at ${line}, ${at}`);
    }
  }
  assert.ok(there > 400 && gone > 400, `${there} there, ${gone} gone`);
  // In the city and in the two districts around it on every side all of them are there.
  for (const alongZ of [true, false]) for (let line = -2; line <= 2; line++) for (let part = -3; part < 3; part++) assert.equal(land.lies(alongZ, line, (part + 0.5) * SIZE), 1, `${alongZ}, ${line}, ${part}`);
  const lived = landFrom([[-2670, -700]]);
  for (const one of [land, lived]) for (const [alongZ, line, along] of [[true, -11, -640], [true, -10, -640], [false, -3, -2690], [false, -2, -2690]]) assert.equal(one.lies(alongZ, line, along), 0);
  // Each leads on at both its ends, to another one.
  const runs = (alongZ, line, part) => land.lies(alongZ, line, (part + 0.5) * SIZE) === 1;
  for (let line = -16; line < 16; line++) for (let part = -16; part < 16; part++) for (const alongZ of [true, false]) if (runs(alongZ, line, part)) for (const at of [part, part + 1]) {
    assert.ok(runs(alongZ, line, at === part ? at - 1 : at) || runs(!alongZ, at, line - 1) || runs(!alongZ, at, line), `${alongZ}, ${line}, ${part}`);
  }
  // It goes out by and by, not at a stroke.
  let most = 0, least = 1;
  for (let line = -16; line < 16; line++) for (let along = -4000; along < 4000; along++) {
    const [is, next] = [land.lies(true, line, along), land.lies(true, line, along + 1)];
    most = Math.max(most, Math.abs(next - is));
    least = Math.min(least, is);
  }
  assert.equal(least, 0);
  assert.ok(most > 0 && most < 0.03, `${most}`);
});

test('crossings are level', () => {
  const land = landFrom([[700, 700]]);
  for (let i = 0; i <= 5; i++) for (let k = 0; k <= 5; k++) {
    if (land.lies(true, i, k * SIZE) < 1) continue;
    const middle = land.at(i * SIZE, k * SIZE);
    for (const [x, z] of [[13, 13], [-13, 13], [22, 0], [0, -22], [-20, 5]]) close(land.at(i * SIZE + x, k * SIZE + z), middle, 0.02, `the crossing ${i}, ${k}`);
  }
});

test('the bank around a block on a mountain meets the land soon, and goes around its corners', () => {
  const one = BLOCKS.get('range'), land = landFrom([[-2670, -700]], new Map([['range', one]])), without = landFrom([[-2670, -700]], new Map()), { min, size } = one;
  const cut = (x, z) => Math.abs(land.at(x, z) - without.at(x, z));
  let beside = 0;
  for (let turn = 0; turn < 6.28; turn += 0.1) {
    const at = (far) => cut(min.x + size.x / 2 + far * Math.cos(turn), min.z + size.z / 2 + far * Math.sin(turn));
    beside = Math.max(beside, at(18));
    assert.ok(at(90) < 8, `${at(90)} m of it are left 90 m off`);
  }
  assert.ok(beside > 2, `${beside}`);
});

test('nowhere among the hills is there a step', () => {
  const land = landFrom([[620, 420]]);
  let steepest = 0;
  for (let x = 280; x < 1000; x += 3.7) for (let z = 60; z < 800; z += 4.3) {
    const is = land.at(x, z);
    steepest = Math.max(steepest, Math.abs(land.at(x + 0.25, z) - is) * 4, Math.abs(land.at(x, z + 0.25) - is) * 4);
  }
  assert.ok(steepest < 0.8, `${steepest}`);
});

test('where the margins are wide the level ground of an avenue is as wide', () => {
  const areas = [{ name: 'wide', districts: [2, 0, 4, 1], rules: { margin: 22, gap: 4, maxSide: 64 } }], narrow = landFrom([[1024, 128]], new Map()), wide = landFrom([[1024, 128]], new Map(), areas);
  let more = 0;
  for (let along = 60; along < 200; along += 4) {
    const high = wide.avenue(true, 4, along);
    close(wide.at(4 * SIZE + 20, along), high, 0.02, 'within the margin');
    more = Math.max(more, Math.abs(narrow.at(4 * SIZE + 20, along) - high));
  }
  assert.ok(more > 0.1, 'it is as wide everywhere');
});

test('it is the same land whichever way somebody came', () => {
  const straight = landFrom([[560, 450]]), around = landFrom([[-3000, 900], [-700, -300], [0, 0], [400, 250], [560, 450]]);
  for (let x = 0; x < 1200; x += 13) for (let z = -100; z < 1000; z += 17) close(around.at(x, z), straight.at(x, z), 1e-3, `${x}, ${z}`);
});

test('what is far off is the bare country, and it goes over into that without a step', () => {
  const land = landFrom([[600, 400]], new Map());
  let most = 0;
  for (let far = 700; far < 1300; far += 5) for (const turn of [0.4, 2, 3.9, 5.1]) {
    const [x, z] = [600 + far * Math.cos(turn), 400 + far * Math.sin(turn)];
    if (far > 1280) close(land.at(x, z), bare(x, z), 1e-6, `${x}, ${z}`);
    most = Math.max(most, Math.abs(land.at(x + Math.cos(turn), z + Math.sin(turn)) - land.at(x, z)));
  }
  assert.ok(most < 12, `${most}`);
});

test('a block that comes has its place at once, the land around it changes by and by, and it all goes back when the block goes', () => {
  const land = landFrom([[640, 400]], new Map()), eye = new THREE.Vector3(640, 1.7, 400), one = site(560, 420, 40), sites = new Map([['new', one]]), beside = [550, 440];
  const before = land.at(580, 440), was = land.at(...beside), version = land.version;
  assert.ok(Math.abs(before - land.stands(one)) > 0.5, `${before} and ${land.stands(one)}`);
  let last = was, most = 0, pictures = 0;
  while (pictures++ < 1200 && !(pictures > 60 && land.settled)) {
    land.follow(eye, () => sites, [], 1 / 60);
    most = Math.max(most, Math.abs(land.at(...beside) - last));
    last = land.at(...beside);
    if (pictures === 60) close(land.at(580, 440), land.stands(one), 1e-3, 'under the block');
  }
  assert.ok(Math.abs(last - was) > 0.3 && most < 0.3, `${last - was}, ${most} m in one picture`);
  assert.equal(land.version, version, 'no other block stands higher or lower for it');
  do land.follow(eye, () => new Map(), [], 0.3); while (!land.settled || Math.abs(land.at(580, 440) - before) > 0.01);
});

test('who looks at the land meets the place that the plain has there', () => {
  const land = landFrom([[560, 420]]), eye = new THREE.Vector3(560, 1.9, 420);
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

test('a flight is calm, and goes neither into the ground nor past a building', () => {
  const land = new Relief(), eye = new THREE.Vector3(), feet = { x: 0, y: 30, z: 0 }, heights = [];
  land.become(COUNTRY);
  let nearest = Infinity;
  for (let n = 0; n < 6000; n++) {
    Object.assign(feet, { x: -300 - n * 0.5, z: 600 + n * 0.05 });
    land.follow(eye.set(feet.x + 5, feet.y + 2, feet.z), () => [], [], 1 / 60, feet);
    // One is drawn as high as the eye goes with one, but for a hair.
    if (n % 50 === 0) close(land.rise(feet.x, feet.z, feet.y), 0, 0.25, 'the one who flies, in the picture');
    nearest = Math.min(nearest, feet.y + land.under.value - land.at(feet.x, feet.z), eye.y + land.under.value - land.at(eye.x, eye.z));
    heights.push(land.under.value);
  }
  assert.ok(Math.max(...heights) > 100, 'it never went over a mountain');
  assert.ok(nearest > 7, `${nearest} m over the ground`);
  const speeds = heights.slice(1).map((high, n) => (high - heights[n]) * 60);
  // Only over the very edge of a summit does it go up and down as fast as that does.
  const jolts = speeds.slice(1).map((speed, n) => Math.abs(speed - speeds[n]) * 60).sort((a, b) => a - b);
  assert.ok(jolts[Math.floor(jolts.length * 0.98)] < 25 && jolts[Math.floor(jolts.length / 2)] < 4, `it jolts: ${jolts[Math.floor(jolts.length * 0.98)]}, ${jolts[Math.floor(jolts.length / 2)]}`);
  // On foot it is the ground, and beside a building what that stands on.
  const home = landFrom([[640, 380]]), one = BLOCKS.get('hills');
  close(home.ride(600, 300, 0), home.at(600, 300), 1e-9, 'on foot');
  close(home.ride(650, 390, 40), home.stands(one), 0.01, 'on the roof');
});

test('until there is a country it is the plain', () => {
  const land = new Relief(), eye = new THREE.Vector3(460, 1.7, 420), way = new THREE.Vector3(0.6, -0.1, 0.4).normalize();
  for (let n = 0; n < 40; n++) land.follow(eye, () => BLOCKS, [], 0.05);
  assert.deepEqual([land.amount.value, land.at(500, 470), land.rise(500, 470), land.stands(BLOCKS.get('hills'))], [0, 0, 0, 0]);
  assert.deepEqual(land.level(eye, way.clone()), way);
  assert.ok(land.still);
  // And then it is there at once around the eye, and the bare country behind that: this is under the loading screen.
  land.become(COUNTRY);
  land.follow(eye, () => BLOCKS, [], 1 / 60);
  assert.ok(land.amount.value === 1 && !land.settled);
  close(land.at(656, 396), land.stands(BLOCKS.get('hills')), 1e-3, 'under the block');
  assert.equal(land.at(1100, 420), bare(1100, 420));
  // What is cut into the rest comes within a second or two.
  let pictures = 0;
  while (!land.settled && pictures++ < 120) land.follow(eye, () => BLOCKS, [], 1 / 60);
  assert.ok(land.settled && pictures > 40, `${pictures}`);
  close(land.at(4 * SIZE, 420), land.avenue(true, 4, 420), 0.02, 'an avenue');
});

test('the ground knows how low and how high it gets', () => {
  const land = landFrom([[-2600, -600]]);
  for (const side of [256, 512, 1024]) for (let n = 0; n < 40; n++) {
    const x = -4000 + n * 97, z = -2000 + (n * 211) % 2500, [low, high] = land.range(x, z, side);
    for (let i = 0; i <= 12; i++) for (let k = 0; k <= 12; k++) {
      const is = land.at(x + side * i / 12, z + side * k / 12);
      assert.ok(is >= low && is <= high, `${is} is not between ${low} and ${high}`);
    }
  }
});

test('what is said to be hidden is never seen, not even after a few steps, and it is a good part of the land', () => {
  const land = landFrom([[0, 0]], new Map());
  const eye = new THREE.Vector3();
  let hidden = 0, all = 0, seen = 0;
  for (const [x, up, z] of [[0, 1.7, 0], [-1650, 1.7, -300], [-600, 1.7, 330], [500, 40, 900]]) {
    eye.set(x, up, z);
    do land.follow(eye, () => [], [], 0.1); while (!land.settled);
    land.watch(eye);
    for (let k = -24; k < 24; k++) for (let i = -24; i < 24; i++) {
      const [a, b] = [i * 256, k * 256];
      if (Math.hypot(a + 128 - x, b + 128 - z) < 700) continue;
      all++;
      if (!land.hidden(a, b, 256)) continue;
      hidden++;
      // From where the eye may get to before that is asked again: no place of the square is to be seen over what is before it.
      for (const [goes, rises, turns] of [[0, 0, 0], [8, 0, 1], [8, 0, -1], [0, 2.5, 0]]) for (let n = 0; n < 16; n++) {
        const [px, pz] = [a + (n % 4 + 0.5) * 64, b + (Math.floor(n / 4) + 0.5) * 64], [dx, dz] = [px - x, pz - z], far = Math.hypot(dx, dz), ex = x - dz / far * goes * turns, ez = z + dx / far * goes * turns, high = up + rises, slope = (land.rise(px, pz) - high) / far;
        let shows = true;
        for (let at = 40; at < far * 0.98 && shows; at *= 1.02) shows = land.rise(ex + (px - ex) * at / far, ez + (pz - ez) * at / far) <= high + slope * at;
        seen += Number(shows);
      }
    }
  }
  assert.equal(seen, 0);
  assert.ok(hidden > all * 0.25, `${hidden} of ${all}`);
});
