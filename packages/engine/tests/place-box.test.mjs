// The box somebody draws for a block of their own (packages/engine/extras/block/PlaceBox.ts): whatever is drawn, what comes
// out is ground a node can grant.

import './resolve-ts.mjs';

import assert from 'node:assert/strict';
import { test } from 'node:test';

const { LEAST_SIDE_M, MOST_SIDE_M, REACH_M, boxAt, drawnBox, groundAt, heightOf, lawful, sideOf, sideTowards, usualHeight } = await import('../extras/block/PlaceBox.ts');
const BLOCK_PLACE = await import('../extras/block/BlockPlace.ts');
const { BLOCK_GAP_M, START_CLEAR_M, clearOf } = BLOCK_PLACE;

/** Numbers from 0 to 1 that are the same in every run. */
function random(seed) {
  let state = seed;
  return () => ((state = (Math.imul(state, 1664525) + 1013904223) >>> 0) / 2 ** 32);
}

/** The rules, written a second time: whole metres, 12 m inside one district, no side over 60 m around the start, the lane, and the start kept clear. */
function granted([x, z, w, d], taken) {
  const into = (start) => ((start % 256) + 256) % 256;
  const fits = (start, side) => Number.isInteger(start) && Number.isInteger(side) && into(start) >= 12 && into(start) + side <= 244;
  const central = [x, z].every((start) => start >= -256 && start < 256);
  const start = Math.hypot(Math.max(x, -(x + w), 0), Math.max(z, -(z + d), 0));
  return fits(x, w) && fits(z, d) && (!central || Math.max(w, d) <= 60) && start >= START_CLEAR_M && taken.every((ground) => clearOf([x, z, w, d], ground, BLOCK_GAP_M));
}

test('a box on open ground is the one that was drawn, whichever corner it began at', () => {
  assert.deepEqual(drawnBox([100, 100], [120, 112], []), [100, 100, 20, 12]);
  assert.deepEqual(drawnBox([120, 112], [100, 100], []), [100, 100, 20, 12]);
  assert.deepEqual(drawnBox([100, 112], [120, 100], []), [100, 100, 20, 12]);
  assert.deepEqual(drawnBox([100.4, 99.6], [119.6, 112.4], []), [100, 100, 20, 12]);
});

test('a press without a drag, or one along a line, is as large as a box has to be', () => {
  assert.deepEqual(drawnBox([100, 100], [100, 100], []), [100, 100, LEAST_SIDE_M, LEAST_SIDE_M]);
  assert.deepEqual(drawnBox([100, 100], [97, 120], []), [94, 100, LEAST_SIDE_M, 20]);
  // At the end of a district it grows the other way.
  assert.deepEqual(drawnBox([244, 100], [245, 120], []), [238, 100, LEAST_SIDE_M, 20]);
});

test('it stays in the district it was begun in, and around the start it is no larger than a block may be there', () => {
  assert.deepEqual(drawnBox([100, 100], [400, 400], []), [100, 100, 60, 60]);
  assert.deepEqual(drawnBox([100, 100], [-400, -400], []), [40, 40, 60, 60]);
  assert.deepEqual(drawnBox([60, -70], [-400, 400], []), [12, -70, 48, 58]);
  assert.deepEqual(drawnBox([600, 100], [2000, 2000], []), [600, 100, 156, 144]);
  assert.deepEqual(drawnBox([600, 300], [-2000, -2000], []), [524, 268, 76, 32]);
});

test('a block in the way cuts it off at the lane, and leaves the most it can', () => {
  // The block stands to the right.
  assert.deepEqual(drawnBox([70, 70], [120, 80], [[100, 70, 10, 10]]), [70, 70, 100 - BLOCK_GAP_M - 70, 10]);
  // It stands in the far corner: the cut that costs less is made.
  assert.deepEqual(drawnBox([70, 70], [110, 120], [[108, 100, 10, 10]]), [70, 70, 28, 50]);
  // Two of them, one along each axis.
  assert.deepEqual(drawnBox([70, 70], [120, 120], [[100, 66, 10, 20], [66, 100, 20, 10]]), [70, 70, 20, 20]);
});

test('the start of the world stays clear', () => {
  const [x, z, w, d] = drawnBox([30, 10], [-30, 40], []);
  assert.ok(granted([x, z, w, d], []), `${[x, z, w, d]}`);
  assert.ok(z >= START_CLEAR_M || x >= START_CLEAR_M);
});

test('whatever is drawn, a node can grant it', () => {
  const chance = random(7);
  const whole = (low, high) => low + Math.floor(chance() * (high - low + 1));
  let moved = 0;
  for (let round = 0; round < 4000; round += 1) {
    const taken = [];
    for (let tries = 0; tries < 12; tries += 1) {
      const [w, d] = [whole(1, 30), whole(1, 30)];
      const box = [whole(-1, 1) * 256 + whole(12, 244 - w), whole(-1, 1) * 256 + whole(12, 244 - d), w, d];
      if (taken.every((ground) => clearOf(box, ground))) taken.push(box);
    }
    const point = () => [chance() * 600 - 300, chance() * 600 - 300];
    const [from, to] = [point(), point()];
    const box = drawnBox(from, to, taken);
    assert.ok(granted(box, taken), `round ${round}: ${box} from ${from} to ${to}`);
    assert.ok(lawful(box, taken));
    assert.ok(box[2] >= LEAST_SIDE_M && box[3] >= LEAST_SIDE_M && box[2] <= MOST_SIDE_M && box[3] <= MOST_SIDE_M);
    // The ground is where somebody pointed, unless that was not free.
    if (Math.max(box[0] - from[0], from[0] - box[0] - box[2], box[1] - from[1], from[1] - box[1] - box[3]) > 3) moved += 1;
  }
  assert.ok(moved < 2400, `${moved} of 4000 were moved away`);
});

test('what is lawful is what a node grants with a lane around it', () => {
  const chance = random(11);
  for (let round = 0; round < 4000; round += 1) {
    const box = [Math.floor(chance() * 800 - 400), Math.floor(chance() * 800 - 400), Math.floor(chance() * 100 + 1), Math.floor(chance() * 100 + 1)];
    const taken = [[20, 20, 10, 10]];
    assert.equal(lawful(box, taken), granted(box, taken), `${box}`);
  }
});

test('a box that is put down goes to the ground nearest to the point', () => {
  assert.deepEqual(boxAt([100, 100], [12, 12], []), [94, 94, 12, 12]);
  const there = boxAt([100, 100], [12, 12], [[94, 94, 12, 12]]);
  assert.ok(granted(there, [[94, 94, 12, 12]]));
});

test('a look meets the ground, and one at the sky as far off as one may point', () => {
  const down = Math.SQRT1_2;
  const [x, z] = groundAt({ x: 5, y: 10, z: 5 }, { x: down, y: -down, z: 0 });
  assert.ok(Math.abs(x - 15) < 1e-9 && z === 5);
  assert.deepEqual(groundAt({ x: 0, y: 2, z: 0 }, { x: 0, y: 0.6, z: -0.8 }), [0, -REACH_M]);
  assert.deepEqual(groundAt({ x: 3, y: 2, z: 4 }, { x: 0, y: -1, z: 0 }), [3, 4]);
  const far = groundAt({ x: 0, y: 2, z: 0 }, { x: 1, y: -0.0001, z: 0 });
  assert.ok(Math.abs(far[0] - REACH_M) < 1e-6);
});

test('the front faces the person placing the block', () => {
  const box = [10, 10, 20, 10];
  assert.equal(sideTowards(box, [20, 30]), '+z');
  assert.equal(sideTowards(box, [20, 0]), '-z');
  assert.equal(sideTowards(box, [50, 15]), '+x');
  assert.equal(sideTowards(box, [-20, 15]), '-x');
});

test('sides and heights are whole and within a block\'s', () => {
  assert.deepEqual([sideOf(1), sideOf(12.4), sideOf(999)], [LEAST_SIDE_M, 12, MOST_SIDE_M]);
  assert.equal(MOST_SIDE_M, 232);
  assert.deepEqual([heightOf(0, 6, 6), heightOf(7.6, 6, 6), heightOf(900, 6, 6), heightOf(900, 12, 20), heightOf(900, 60, 6)], [4, 8, 64, 200, 500]);
  assert.deepEqual([usualHeight(6, 60), usualHeight(16, 24), usualHeight(60, 60)], [5, 8, 20]);
});

test('in an area what is drawn keeps the area\'s margin, lane and longest side', () => {
  const areas = [{ name: 'harbour', districts: [2, 0, 5, 3], nodes: [], rules: { margin: 20, gap: 30, maxSide: 100 } }];
  const { inDistrict, clearIn } = BLOCK_PLACE;
  // Drawn over the margin of the district, it stops 20 m from its edge, where open ground would let it go to 12.
  assert.deepEqual(drawnBox([600, 100], [760, 120], [], areas), [600, 100, 100, 20]);
  assert.deepEqual(drawnBox([600, 100], [520, 120], [], areas), [532, 100, 68, 20]);
  assert.deepEqual(drawnBox([600, 100], [520, 120], []), [524, 100, 76, 20]);
  // A block 30 m away is in the way, where on open ground 10 m would do.
  const taken = [[650, 100, 10, 10]];
  const box = drawnBox([600, 100], [640, 110], taken, areas);
  assert.deepEqual(box, [600, 100, 20, 10]);
  assert.ok(lawful(box, taken, areas) && inDistrict(box, areas) && clearIn(box, taken[0], areas));
  assert.ok(!lawful([600, 100, 21, 10], taken, areas) && lawful([600, 100, 21, 10], taken));
  // Wherever it is drawn, it is ground a node of that world grants.
  const next = random(5);
  for (let round = 0; round < 300; round++) {
    const from = [512 + next() * 1024 - 128, next() * 1024 - 128];
    const drawn = drawnBox(from, [from[0] + next() * 240 - 120, from[1] + next() * 240 - 120], taken, areas);
    assert.ok(lawful(drawn, taken, areas), `${from} gave ${drawn}`);
  }
});
