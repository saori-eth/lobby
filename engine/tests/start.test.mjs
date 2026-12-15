// What the page makes of `?at=` in its address (../lib/start.ts). Run it with
// `node --test 'engine/tests/*.test.mjs'`.

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { parseStart } from '../lib/start.ts';

test('a place is two numbers, or three with the way to look in degrees', () => {
  assert.deepEqual(parseStart('12,-30.5'), { x: 12, z: -30.5, yaw: 0 });
  assert.deepEqual(parseStart(' 12.0, -30.5, 90 '), { x: 12, z: -30.5, yaw: Math.PI / 2 });
  assert.deepEqual(parseStart('-100000,100000,-180'), { x: -100_000, z: 100_000, yaw: -Math.PI });
});

test('what says no place in reach is ignored', () => {
  for (const text of [
    null, '', '5', ',', '5,', ',5', '5,6,', '5,6,7,8', 'x,z', '5;6', 'NaN,5', '5,Infinity', '5,6,1e999', '100001,0', '0,-100001', '1e300,0',
  ]) {
    assert.equal(parseStart(text), undefined, String(text));
  }
});
