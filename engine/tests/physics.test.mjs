// What is solid for whom, and where a ray or something upright meets it (../systems/Physics.ts). Run it
// with `node --test 'engine/tests/*.test.mjs'`.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as THREE from 'three';
import './resolve-ts.mjs';

const { Layers, Physics } = await import('../systems/Physics.ts');

const at = (x, y, z) => new THREE.Vector3(x, y, z);
const way = (x, y, z) => at(x, y, z).normalize();
const close = (found, expected) => assert.ok(Math.abs(found - expected) < 1e-9, `${found}, not ${expected}`);
const PERSON = { radius: 0.3, height: 1.8 };

/** A block of 6 by 8 m that is 5 m tall, from 10,20 on, as `Blocks` lists it. */
const block = (closed) => ({ min: { x: 10, z: 20 }, size: { x: 6, y: 5, z: 8 }, closed });
/** The physics of a world with these blocks nearby. */
const among = (...blocks) => new Physics({ blocks: { list: () => blocks }, programs: { closed: ({ closed }) => (closed ? 'It is closed' : null) }, interiors: { box: (one) => one } });

test('a ray meets the ground, and nothing above it', () => {
  const physics = among();
  close(physics.raycast(at(3, 2, 4), way(0, -1, 0), 10), 2);
  close(physics.raycast(at(3, 2, 4), way(1, -1, 0), 10), Math.SQRT2 * 2);
  assert.equal(physics.raycast(at(3, 2, 4), way(0, -1, 0), 1.9), undefined);
  assert.equal(physics.raycast(at(3, 2, 4), way(1, 0, 0), 1000), undefined);
  assert.equal(physics.raycast(at(3, 2, 4), way(0, 1, 0), 1000), undefined);
  assert.equal(physics.raycast(at(3, 0, 4), way(0, -1, 0), 1), 0);
});

test('a ray meets every block from outside, open or closed, on each of its sides and its top', () => {
  for (const closed of [true, false]) {
    const physics = among(block(closed));
    close(physics.raycast(at(7, 2, 24), way(1, 0, 0), 10), 3);
    close(physics.raycast(at(20, 2, 24), way(-1, 0, 0), 10), 4);
    close(physics.raycast(at(13, 2, 18), way(0, 0, 1), 10), 2);
    close(physics.raycast(at(13, 2, 30), way(0, 0, -1), 10), 2);
    close(physics.raycast(at(13, 9, 24), way(0, -1, 0), 10), 4);
    assert.equal(physics.raycast(at(7, 5.1, 24), way(1, 0, 0), 100), undefined);
    assert.equal(physics.raycast(at(7, 2, 24), way(1, 0, 0), 2.9), undefined);
    assert.equal(physics.raycast(at(7, 2, 24), way(-1, 0, 0), 100), undefined);
  }
});

test('a ray from inside a block meets its walls, its top and the ground', () => {
  const physics = among(block(false), { ...block(false), min: { x: 16, z: 20 } });
  close(physics.raycast(at(12, 2, 24), way(1, 0, 0), 100), 4);
  close(physics.raycast(at(12, 2, 24), way(-1, 0, 0), 100), 2);
  close(physics.raycast(at(12, 2, 24), way(0, 1, 0), 100), 3);
  close(physics.raycast(at(12, 2, 24), way(0, -1, 0), 100), 2);
});

test('somebody who goes by meets the ground, closed blocks and what was added, and no open block', () => {
  const ahead = [PERSON, at(7, 0, 24), way(1, 0, 0), 10];
  assert.equal(among(block(false)).sweep(...ahead), undefined);
  const hit = among(block(true)).sweep(...ahead);
  close(hit.distance, 2.7);
  assert.deepEqual(hit.normal.toArray(), [-1, 0, 0]);
  const physics = among(block(false));
  const remove = physics.add({ min: { x: 9, y: 1, z: 23 }, size: { x: 0.1, y: 0.1, z: 2 } });
  close(physics.sweep(...ahead).distance, 1.7);
  // The ray of a camera meets it too.
  close(physics.raycast(at(7, 1.05, 24), way(1, 0, 0), 10), 2);
  remove();
  assert.equal(physics.sweep(...ahead), undefined);
  close(physics.sweep(...ahead, Layers.block).distance, 2.7);
});

test('a block that closes or opens is as it is when one asks', () => {
  const one = block(true);
  const physics = among(one);
  const ahead = [PERSON, at(7, 0, 24), way(1, 0, 0), 10];
  assert.ok(physics.sweep(...ahead));
  one.closed = false;
  assert.equal(physics.sweep(...ahead), undefined);
});

test('a person is 1.8 m tall: over a roof they pass, and under a thing in the air only if they fit', () => {
  const physics = among(block(true));
  assert.equal(physics.sweep(PERSON, at(7, 5, 24), way(1, 0, 0), 100), undefined);
  close(physics.sweep(PERSON, at(7, 4.9, 24), way(1, 0, 0), 100).distance, 2.7);
  const down = physics.sweep(PERSON, at(13, 9, 24), way(0, -1, 0), 100);
  close(down.distance, 4);
  assert.deepEqual(down.normal.toArray(), [0, 1, 0]);
  physics.add({ min: { x: 0, y: 1.8, z: 0 }, size: { x: 1, y: 1, z: 1 } });
  assert.equal(physics.sweep(PERSON, at(-2, 0, 0.5), way(1, 0, 0), 4), undefined);
  close(physics.sweep(PERSON, at(-2, 0.1, 0.5), way(1, 0, 0), 4).distance, 1.7);
  const up = physics.sweep({ ...PERSON, height: 1.7 }, at(0.5, 0, 0.5), way(0, 1, 0), 4);
  close(up.distance, 0.1);
  assert.deepEqual(up.normal.toArray(), [0, -1, 0]);
});

test('whoever starts inside is not held, and nearer than a body is not met before they go nearer', () => {
  const physics = among(block(true));
  for (const [x, y, z] of [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [1, 1, 1]]) assert.equal(physics.sweep(PERSON, at(13, 1, 24), way(x, y, z), 100), undefined);
  // With the head through the roof they are still in it.
  assert.equal(physics.sweep(PERSON, at(13, 4, 24), way(0, -1, 0), 3), undefined);
  const near = at(9.9, 0, 24);
  assert.equal(physics.sweep(PERSON, near, way(-1, 0, 0), 5), undefined);
  assert.equal(physics.sweep(PERSON, near, way(0, 0, 1), 1), undefined);
  assert.equal(physics.sweep(PERSON, near, way(1, 0, 0), 5).distance, 0);
});

test('what something stands in', () => {
  const physics = among(block(true));
  for (const place of [at(13, 1, 24), at(9.8, 0, 24), at(13, 4.9, 24), at(0, -0.1, 0)]) assert.equal(physics.overlap(PERSON, place), true, place.toArray().join());
  for (const place of [at(9.7, 0, 24), at(13, 5, 24), at(0, 0, 0)]) assert.equal(physics.overlap(PERSON, place), false, place.toArray().join());
  assert.equal(among(block(false)).overlap(PERSON, at(13, 1, 24)), false);
});
