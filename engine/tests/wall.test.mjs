// What a closed block's wall does to a step over the ground: the person's body (../player/PlayerBody.ts)
// among closed blocks (../systems/Physics.ts). Run it with `node --test 'engine/tests/*.test.mjs'`.

import assert from 'node:assert/strict';
import { test } from 'node:test';

import * as THREE from 'three';
import './resolve-ts.mjs';

const { PLAYER, PlayerBody } = await import('../player/PlayerBody.ts');
const { Physics } = await import('../systems/Physics.ts');
const { outside: outsideBox } = await import('../lib/boxes.ts');

const BODY = PLAYER.radius;
const box = (x, z, width, depth) => ({ min: { x, z }, size: { x: width, y: 8, z: depth } });
const outside = ({ x, y = 3, z }, one) => outsideBox({ x, y, z }, PLAYER.height, one);
const BOX = box(10, 20, 6, 8);
const close = (found, expected, said) => assert.ok(Math.abs(found - expected) < 1e-6, `${said ?? 'a number'}: ${found}, not ${expected}`);
/** The step from `from` by `way` with the blocks `closed` in its way: where it ended, and whether a wall stopped it along each axis. */
let closed = [];
const body = new PlayerBody(new Physics({ blocks: { list: () => closed }, programs: { closed: () => 'closed' } }));
const by = new THREE.Vector3();
function step(from, way, boxes) {
  closed = boxes;
  body.position.set(from.x, 0, from.z);
  body.velocity.set(way.x, 0, way.z);
  body.move(by.copy(body.velocity));
  const stopped = {};
  for (const axis of ['x', 'z']) if (way[axis] !== 0 && body.velocity[axis] === 0) stopped[axis] = true;
  return { x: body.position.x, z: body.position.z, stopped };
}

/** Walks `ticks` steps of `by` from `from`, and gives where it ended and which axes were stopped on the way. */
function walk(from, by, boxes, ticks) {
  let at = from;
  const stopped = { x: 0, z: 0 };
  for (let tick = 0; tick < ticks; tick += 1) {
    at = step(at, by, boxes);
    for (const axis of ['x', 'z']) stopped[axis] += Number(at.stopped[axis] !== undefined);
  }
  return { x: at.x, z: at.z, stopped };
}

test('a step with nothing in its way is the step itself', () => {
  assert.deepEqual(step({ x: 1, z: 2 }, { x: 0.25, z: -0.5 }, []), { x: 1.25, z: 1.5, stopped: {} });
  assert.deepEqual(step({ x: 1, z: 2 }, { x: 0.25, z: -0.5 }, [BOX]), { x: 1.25, z: 1.5, stopped: {} });
  assert.deepEqual(step({ x: 9, z: 24 }, { x: 0, z: 0 }, [BOX]), { x: 9, z: 24, stopped: {} });
});

test('how far outside a box a place is', () => {
  assert.equal(outside({ x: 8, z: 24 }, BOX), 2);
  assert.equal(outside({ x: 8, z: 31 }, BOX), 3);
  assert.equal(outside({ x: 16, z: 24 }, BOX), 0);
  assert.equal(outside({ x: 12, z: 24 }, BOX), -2);
  assert.equal(outside({ x: 12, y: 8, z: 24 }, BOX), 0);
  assert.equal(outside({ x: 8, y: 13, z: 24 }, BOX), 5);
});

test('every wall stops whoever walks straight at it, a body away from it', () => {
  for (const [from, by, axis, end] of [
    [{ x: 8, z: 24 }, { x: 3, z: 0 }, 'x', 10 - BODY],
    [{ x: 18, z: 24 }, { x: -3, z: 0 }, 'x', 16 + BODY],
    [{ x: 13, z: 18 }, { x: 0, z: 3 }, 'z', 20 - BODY],
    [{ x: 13, z: 30 }, { x: 0, z: -3 }, 'z', 28 + BODY],
  ]) {
    const found = step(from, by, [BOX]);
    const other = axis === 'x' ? 'z' : 'x';
    close(found[axis], end, axis);
    assert.equal(found[other], from[other]);
    assert.deepEqual(found.stopped, { [axis]: true });
  }
});

test('no step is long enough to jump over a thin box', () => {
  const thin = box(10, 20, 1, 1);
  for (const length of [0.1, 2.16, 50, 10_000]) {
    for (let from = 5; from < 9.7; from += 0.37) {
      const found = walk({ x: from, z: 20.5 }, { x: length, z: 0 }, [thin], Math.ceil(6 / length));
      close(found.x, 10 - BODY, `a step of ${length} from ${from}`);
    }
  }
});

test('pressed against a wall a person slides along it and off its end', () => {
  const pressed = { x: 10 - BODY, z: 21 };
  const found = step(pressed, { x: 0.1, z: 0.1 }, [BOX]);
  assert.equal(found.x, pressed.x);
  close(found.z, 21.1);
  assert.deepEqual(found.stopped, { x: true });
  // Beyond the corner nothing is in the way, so the step is whole again.
  const off = walk(pressed, { x: 0.1, z: 0.1 }, [BOX], 90);
  close(off.z, 30);
  assert.ok(off.x > 11, `it is past the corner at ${off.x}`);
  assert.equal(off.stopped.z, 0);
});

test('pressing on for an hour moves nobody into the wall, nor away from it', () => {
  let at = step({ x: 9, z: 24 }, { x: 2, z: 0 }, [BOX]);
  const there = at.x;
  for (let tick = 0; tick < 60 * 60 * 60; tick += 1) at = step(at, { x: 0.0123, z: 0 }, [BOX]);
  assert.equal(at.x, there);
});

test('along a wall, as near as one comes, nothing is in the way', () => {
  const found = walk({ x: 10 - BODY, z: 15 }, { x: 0, z: 0.5 }, [BOX], 40);
  assert.deepEqual(found, { x: 10 - BODY, z: 35, stopped: { x: 0, z: 0 } });
});

test('a corner catches nobody, however they come at it', () => {
  // Straight at the corner, and from a fan of ways and places around it: everybody gets past.
  for (let turn = 1; turn < 90; turn += 4) {
    const by = { x: Math.cos((turn * Math.PI) / 180) * 0.145, z: Math.sin((turn * Math.PI) / 180) * 0.145 };
    for (const aside of [-0.5, -BODY, -0.01, 0, 0.01, BODY, 0.5]) {
      const from = { x: 10 - BODY - 20 * by.x + aside, z: 20 - BODY - 20 * by.z };
      if (outside(from, BOX) < BODY) continue;
      const found = walk(from, by, [BOX], 4000);
      assert.ok(found.x > 17 || found.z > 29, `${turn} degrees, ${aside} aside: it ended at ${found.x}, ${found.z}`);
    }
  }
});

test('where two boxes stand side by side a person is stopped by both and can leave', () => {
  // An inner corner: one wall ahead, one beside.
  const boxes = [box(10, 0, 4, 20), box(0, 10, 9.5, 4)];
  const found = walk({ x: 8, z: 8 }, { x: 0.2, z: 0.2 }, boxes, 100);
  close(found.x, 10 - BODY);
  close(found.z, 10 - BODY);
  const away = step(found, { x: -0.2, z: -0.1 }, boxes);
  close(away.x, 9.8 - BODY);
  close(away.z, 9.9 - BODY);
});

test('whoever is inside a box goes about in it and out of it, and not in again', () => {
  const inside = { x: 11, z: 24 };
  assert.deepEqual(step(inside, { x: 1, z: 1 }, [BOX]), { x: 12, z: 25, stopped: {} });
  const out = step(inside, { x: -1.1, z: 0 }, [BOX]);
  close(out.x, 9.9);
  assert.deepEqual(out.stopped, {});
  // A tenth of a metre out, nearer than a body: they are not pushed, come no nearer, and walk away freely.
  assert.equal(step(out, { x: 0, z: 0 }, [BOX]).x, out.x);
  const back = step(out, { x: 1, z: 0.5 }, [BOX]);
  assert.equal(back.x, out.x);
  close(back.z, 24.5);
  close(step(out, { x: -1, z: 0 }, [BOX]).x, 8.9);
});

test('another box still stops whoever walks out of one', () => {
  const boxes = [box(0, 0, 10, 10), box(12, 0, 10, 10)];
  const found = step({ x: 5, z: 5 }, { x: 30, z: 0 }, boxes);
  close(found.x, 12 - BODY);
  assert.deepEqual(found.stopped, { x: true });
});

test('a walk of any kind ends in no box it did not start in', () => {
  // Steps of every length and way among boxes, with numbers that are the same in every run.
  let seed = 7;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const boxes = [box(0, 0, 8, 8), box(9, 0, 1, 12), box(0, 9.5, 8, 3), box(-6, -2, 4, 20), box(12, 3, 0.5, 0.5)];
  let at = { x: -10, z: -10 };
  for (let tick = 0; tick < 200_000; tick += 1) {
    const way = random() * 2 * Math.PI;
    const length = random() ** 3 * 4;
    const home = { x: (at.x > 4 ? -1 : 1) * 0.05, z: (at.z > 4 ? -1 : 1) * 0.05 };
    at = step(at, { x: Math.cos(way) * length + home.x, z: Math.sin(way) * length + home.z }, boxes);
    for (const one of boxes) assert.ok(outside(at, one) > BODY - 1e-5, `tick ${tick}: ${at.x}, ${at.z}`);
  }
});
