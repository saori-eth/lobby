// Where a block goes (engine/host/place.ts): the best corner is held against a search of every corner there
// is, and against the rules of a box as crates/proto writes them.

import './resolve-ts.mjs';

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const { BLOCK_GAP_M, BLOCK_MARGIN_M, CELL_SIZE_M, LOOK_FARTHEST_M, START_CLEAR_M, bestCorner, clearOf, inView, lookAt, middleOf, sideFacingStart, wholeCell } = await import(
  '../host/place.ts'
);

/** Numbers from 0 to 1 that are the same in every run. */
function random(seed) {
  let state = seed;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
}

/** Whether a node can grant this box, by `BlockBounds::check`: whole metres, and 2 m inside one cell. */
function granted([x, z, width, depth]) {
  const fits = (start, side) => Number.isInteger(start) && ((start % 64) + 64) % 64 >= 2 && (((start % 64) + 64) % 64) + side <= 62;
  return fits(x, width) && fits(z, depth);
}

/** How far the start of the world is from a box: 0 in it. */
const fromStart = ([x, z, width, depth]) => Math.hypot(Math.max(x, -(x + width), 0), Math.max(z, -(z + depth), 0));

/** The best corner found by looking at every one in reach of `cells` cells around the wanted point, by the rules of the doc comment. */
function everyCorner([width, depth], near, taken, cells) {
  const [homeX, homeZ] = near.map((place) => Math.floor(place / 64) * 64);
  let best;
  for (let z = homeZ - cells * 64; z < homeZ + (cells + 1) * 64; z++) {
    for (let x = homeX - cells * 64; x < homeX + (cells + 1) * 64; x++) {
      // The lowest z comes first and then the lowest x, so only what is nearer takes the place of the best.
      const far = Math.hypot(x + width / 2 - near[0], z + depth / 2 - near[1]);
      if (best && far >= best.far - 1e-9) continue;
      const box = [x, z, width, depth];
      if (granted(box) && fromStart(box) >= START_CLEAR_M && taken.every((other) => clearOf(box, other))) best = { x, z, far };
    }
  }
  return [best.x, best.z];
}

test('the rules of a box are those of the protocol, and the view is the one a node has', () => {
  const proto = readFileSync(new URL('../../crates/proto/src/lib.rs', import.meta.url), 'utf8');
  const said = (name) => Number(new RegExp(`pub const ${name}: \\w+ = (\\d+)`).exec(proto)?.[1]);
  assert.deepEqual([CELL_SIZE_M, BLOCK_MARGIN_M, BLOCK_GAP_M], [said('CELL_SIZE_M'), said('BLOCK_MARGIN_M'), said('BLOCK_GAP_M')]);
  const node = readFileSync(new URL('../../crates/node-core/src/lib.rs', import.meta.url), 'utf8');
  const cells = Number(/block_view_cells: (\d+),/.exec(node)?.[1]);
  assert.ok(inView([1, 1], [cells * 64 + 2, -cells * 64 + 2, 8, 8]));
  assert.ok(!inView([1, 1], [(cells + 1) * 64 + 2, 2, 8, 8]) && !inView([1, 1], [2, -(cells + 1) * 64 + 2, 8, 8]));
  // Whoever is sent to look at a block stands where the block shows itself, with a metre to spare.
  const client = readFileSync(new URL('../../crates/client-core/src/lib.rs', import.meta.url), 'utf8');
  assert.equal(LOOK_FARTHEST_M, Number(/visit_enter_m: ([\d.]+),/.exec(client)?.[1]) - 1);
});

test('two boxes are clear of each other with 4 m between them along x or along z', () => {
  const box = [10, 10, 8, 8];
  for (const [other, clear] of [
    [[22, 10, 8, 8], true], [[21, 10, 8, 8], false], [[-2, 10, 8, 8], true], [[-1, 10, 8, 8], false],
    [[10, 22, 8, 8], true], [[10, 21, 8, 8], false], [[21, 21, 8, 8], false], [[22, 21, 8, 8], true], [[12, 12, 1, 1], false], [box, false],
  ]) {
    assert.equal(clearOf(box, other), clear, String(other));
    assert.equal(clearOf(other, box), clear, String(other));
  }
});

test('in an empty world a block stands beside the start, in front of whoever arrives, and off the clear ground', () => {
  assert.deepEqual(bestCorner([8, 8], [0, 0], []), [-10, -16]);
  for (const size of [[1, 1], [8, 8], [16, 5], [40, 40], [60, 60], [60, 1]]) {
    const corner = bestCorner(size, [0, 0], []);
    assert.ok(granted([...corner, ...size]), `${size} at ${corner}`);
    assert.ok(fromStart([...corner, ...size]) >= START_CLEAR_M, `${size} at ${corner}`);
    assert.deepEqual(corner, everyCorner(size, [0, 0], [], 2));
  }
  // Away from the start the block's middle is on the point, or as near as whole metres and its cell allow.
  assert.deepEqual(bestCorner([8, 6], [100, -30], []), [96, -33]);
  assert.deepEqual(bestCorner([7, 7], [100.5, -30.5], []), [97, -34]);
  assert.deepEqual(bestCorner([8, 8], [128, 128.2], []), [118, 130], 'the edge of a cell keeps it off along both, and x is a tie');
  assert.deepEqual(bestCorner([8, 8], [-90_000, 90_000], []), [-90_004, 89_996]);
});

test('the best corner is the best of every corner there is', () => {
  const next = random(7);
  const whole = (low, high) => low + Math.floor(next() * (high - low + 1));
  for (let round = 0; round < 150; round++) {
    // A neighbourhood as it comes to be: blocks of every size, each where a node could have granted it.
    const taken = [];
    const middle = [whole(-150, 150), whole(-150, 150)];
    for (let tries = whole(0, 60); tries > 0; tries--) {
      const box = [middle[0] + whole(-100, 100), middle[1] + whole(-100, 100), whole(1, 24), whole(1, 24), 5];
      if (granted(box) && taken.every((other) => clearOf(box, other))) taken.push(box);
    }
    const size = round % 10 === 0 ? [60, 60] : [whole(1, 40), whole(1, 40)];
    const near = round % 3 === 0 ? [0, 0] : [middle[0] + next() * 40, middle[1] - next() * 40];
    const corner = bestCorner(size, near, taken);
    assert.deepEqual(corner, everyCorner(size, near, taken, 3), `round ${round}: ${size} near ${near}, ${JSON.stringify(taken)}`);
    // It is the ground that counts, not the order it is told in.
    assert.deepEqual(bestCorner(size, near, new Set(taken.reverse())), corner);
  }
});

test('there is always a place, and with hundreds of blocks around it is found at once', () => {
  const next = random(11);
  const taken = [];
  const began = performance.now();
  let longest = 0;
  for (let count = 0; count < 600; count++) {
    const size = [6 + Math.floor(next() * 30), 6 + Math.floor(next() * 30)];
    const asked = performance.now();
    const corner = bestCorner(size, [0, 0], taken);
    longest = Math.max(longest, performance.now() - asked);
    const box = [...corner, ...size, 5];
    assert.ok(granted(box) && fromStart(box) >= START_CLEAR_M, String(box));
    assert.ok(taken.every((other) => clearOf(box, other)), String(box));
    taken.push(box);
  }
  const spent = performance.now() - began;
  console.log(`600 blocks placed one after the other in ${Math.round(spent)} ms, the slowest in ${longest.toFixed(1)} ms`);
  assert.ok(spent < 20_000, `${spent} ms for 600 blocks`);
  // Cells that are shut are passed over, however many lie around the point.
  const shut = [];
  for (let x = -4; x <= 4; x++) for (let z = -4; z <= 4; z++) shut.push(wholeCell([x * 64 + 2, z * 64 + 2, 1, 1]));
  const [x, z] = bestCorner([8, 8], [30, 30], shut);
  assert.ok(Math.max(Math.abs(Math.floor(x / 64)), Math.abs(Math.floor(z / 64))) === 5, `${x},${z}`);
});

test('a size no block has and a point that is none are refused', () => {
  for (const size of [[0, 8], [8, 61], [8.5, 8], [NaN, 8], [-1, 8]]) assert.throws(() => bestCorner(size, [0, 0], []), /no block is/);
  for (const near of [[NaN, 0], [0, Infinity]]) assert.throws(() => bestCorner([8, 8], near, []), /not a place/);
});

test('a cell that is shut is that cell whole and no other', () => {
  assert.deepEqual(wholeCell([-10, 70, 8, 8]), [-62, 66, 60, 60, 1]);
  assert.ok(granted(wholeCell([-10, 70, 8, 8])));
  assert.ok(clearOf(wholeCell([-10, 70, 8, 8]), wholeCell([2, 70, 8, 8])));
});

test('the side that faces the start is the one seen from there, and somebody is put in front of it and looks at it', () => {
  for (const [box, side, look] of [
    [[-4, -20, 8, 8, 5], '+z', [0, -5, 0]],
    [[-4, 12, 8, 8, 5], '-z', [0, 5, 180]],
    [[-20, -4, 8, 8, 5], '+x', [-5, 0, 90]],
    [[12, -4, 8, 8, 5], '-x', [5, 0, -90]],
    // On a corner the side that is farther from the start is the one seen squarely, and of two equal ones it is the one along z.
    [[20, -60, 8, 8, 5], '+z', [24, -45, 0]],
    [[60, -30, 8, 8, 5], '-x', [53, -26, -90]],
    [[20, 20, 8, 8, 5], '-z', [24, 13, 180]],
  ]) {
    assert.equal(sideFacingStart(box), side, String(box));
    assert.deepEqual(lookAt(box, side, []), look, String(box));
    // Looking along the yaw (0 is along -z, a positive one turned left) one sees the middle of the block.
    const [x, z, yaw] = look;
    const [toX, toZ] = [-Math.sin((yaw * Math.PI) / 180), -Math.cos((yaw * Math.PI) / 180)];
    const [middleX, middleZ] = middleOf(box);
    const far = Math.hypot(middleX - x, middleZ - z);
    assert.ok(Math.abs(x + toX * far - middleX) < 1e-9 && Math.abs(z + toZ * far - middleZ) < 1e-9, String(box));
  }
});

test('whoever looks at a block is near enough to see what is in it however large it is, and never in another block', () => {
  assert.deepEqual(lookAt([-30, -100, 60, 60, 64], '+z', []), [0, -33, 0]);
  // A block 4 m in front leaves 3 m to stand in.
  assert.deepEqual(lookAt([2, -60, 8, 8, 5], '+z', [[2, -48, 8, 8, 5]]), [6, -49, 0]);
  assert.deepEqual(lookAt([2, -60, 8, 8, 5], '+z', [[2, -46, 8, 8, 5]]), [6, -47, 0]);
  const next = random(3);
  const whole = (low, high) => low + Math.floor(next() * (high - low + 1));
  const taken = [];
  for (let count = 0; count < 120; count++) {
    const size = [whole(2, 20), whole(2, 20)];
    taken.push([...bestCorner(size, [0, 0], taken), ...size, whole(2, 30)]);
  }
  for (const box of taken) {
    const [x, z] = lookAt(box, sideFacingStart(box), taken);
    assert.ok(taken.every((other) => x < other[0] || x > other[0] + other[2] || z < other[1] || z > other[1] + other[3]), `${x},${z} in front of ${box}`);
    const off = Math.hypot(Math.max(box[0] - x, x - box[0] - box[2], 0), Math.max(box[1] - z, z - box[1] - box[3], 0));
    assert.ok(off >= 3 && off <= LOOK_FARTHEST_M, `${off} m before ${box}`);
  }
});
