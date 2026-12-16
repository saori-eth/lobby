// How the person's body walks, jumps, falls and flies (../player/PlayerBody.ts), on the ground and among
// boxes (../systems/Physics.ts). Run it with `node --test 'engine/tests/*.test.mjs'`.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as THREE from 'three';
import './resolve-ts.mjs';

const { PLAYER, PlayerBody } = await import('../player/PlayerBody.ts');
const { Physics } = await import('../systems/Physics.ts');

const at = (x, y, z) => new THREE.Vector3(x, y, z);
const idle = { x: 0, z: 0, lift: 0, boost: 0, crouch: false };
const ahead = { ...idle, z: -1 };
const jump = { ...idle, lift: 1 };
const INSIDE = { usual: 3, fast: 6 };
const STREET = { usual: 8.7, fast: 21.6 };
const near = (found, expected, within, said = 'a number') => assert.ok(Math.abs(found - expected) <= within, `${said}: ${found}, not ${expected}`);

/** A body with boxes around it, each given by its middle and its sides, and the blocks nearby. */
function setup(boxes = [], blocks = []) {
  const physics = new Physics({ blocks: { list: () => blocks }, programs: { closed: ({ closed }) => (closed ? 'It is closed' : null) } });
  for (const [[x, y, z], [width, height, depth]] of boxes) {
    physics.add({ min: { x: x - width / 2, y: y - height / 2, z: z - depth / 2 }, size: { x: width, y: height, z: depth } });
  }
  const body = new PlayerBody(physics);
  /** Goes on for `seconds` with the same input, at `rate` steps a second. */
  const tick = (seconds, input = idle, { rate = 50, speeds = INSIDE, each } = {}) => {
    for (let i = 0; i < Math.round(seconds * rate); i += 1) {
      body.step(1 / rate, input, speeds);
      each?.();
    }
  };
  return { body, tick };
}

test('there is room to stand, or a wall, a ceiling or a solid thing is in the way', () => {
  const { body } = setup([[[4, 2, 0], [1, 4, 4]], [[-4, 1.8, 0], [4, 1, 4]], [[0, 2, 6], [4, 4, 4]]]);
  assert.equal(body.canStandAt(at(0, 0.1, 0)), true);
  assert.equal(body.canStandAt(at(3.4, 0.1, 0)), false);
  assert.equal(body.canStandAt(at(-4, 0.1, 0)), false);
  assert.equal(body.canStandAt(at(0, 0.1, 6)), false);
});

test('it flies where it looks, brakes, boosts and is put somewhere else', () => {
  const { body, tick } = setup();
  body.toggleFlying(true);
  body.reset(at(0, 20, 0));
  body.yaw = -Math.PI / 2;
  tick(1, ahead, { speeds: { usual: 6, fast: 18 } });
  assert.ok(body.position.x > 5);
  near(body.position.z, 0, 0.01);
  tick(2, { ...ahead, boost: 1 }, { speeds: { usual: 30, fast: 90 } });
  near(body.velocity.length(), 90, 0.1);
  tick(2);
  assert.equal(body.velocity.length(), 0);
  body.reset(at(1, 2, 3));
  assert.deepEqual(body.position.toArray(), [1, 2, 3]);
  assert.equal(body.flying, true);
  body.reset(at(1, 20, 3), at(0, 0, -5));
  assert.deepEqual(body.velocity.toArray(), [0, 0, -5]);
  // Looking up, ahead is up; and what asks for up or down goes before that.
  body.reset(at(0, 20, 0));
  [body.yaw, body.pitch] = [0, Math.PI / 4];
  tick(1, ahead);
  near(body.velocity.y, 3 * Math.SQRT1_2, 0.01);
  near(body.velocity.z, -3 * Math.SQRT1_2, 0.01);
  tick(1, { ...idle, lift: -1 });
  near(body.velocity.y, -3, 0.01);
  near(body.velocity.length(), 3, 0.01);
});

test('it walks and runs on the ground, jumps, lands, and flies out of a fall', () => {
  const { body, tick } = setup();
  body.reset(at(0, 2, 0));
  body.pitch = 1;
  tick(1);
  assert.equal(body.position.y, 0);
  assert.equal(body.grounded, true);
  tick(1, ahead);
  near(body.velocity.z, -3, 0.05);
  tick(1, { ...ahead, boost: 1 });
  near(body.velocity.z, -6, 0.05);
  tick(0.02, jump);
  assert.equal(body.grounded, false);
  tick(0.3);
  assert.ok(body.position.y > 1);
  tick(1);
  assert.equal(body.grounded, true);
  assert.deepEqual(body.velocity.toArray(), [0, 0, 0]);
  body.reset(at(0, 10, 0));
  tick(0.2);
  assert.ok(body.velocity.y < -3);
  body.toggleFlying(true);
  assert.equal(body.velocity.y, 0);
  const altitude = body.position.y;
  tick(0.2);
  assert.equal(body.position.y, altitude);
  assert.equal(body.grounded, false);
  body.toggleFlying();
  tick(2);
  assert.equal(body.grounded, true);
});

test('it stops at walls and ceilings at the fastest flight there is', () => {
  const { body, tick } = setup([[[4.5, 4, 0], [1, 20, 40]], [[0, 8.5, 0], [40, 1, 40]]]);
  const speeds = { usual: 60, fast: 180 };
  for (const rate of [10, 30, 144]) {
    body.toggleFlying(true);
    body.reset(at(0, 2, 0));
    tick(1, { ...idle, x: 1, boost: 1 }, { rate, speeds });
    near(body.position.x, 4 - PLAYER.radius, 1e-6, 'the wall');
    assert.equal(body.velocity.x, 0);
    tick(1, { ...jump, boost: 1 }, { rate, speeds });
    near(body.position.y, 8 - PLAYER.height, 1e-6, 'the ceiling');
    tick(1, { ...idle, lift: -1, boost: 1 }, { rate, speeds });
    assert.equal(body.position.y, 0);
  }
});

test('a jump, a fall and a run are the same at 30, 60 and 144 steps a second', () => {
  for (const rate of [30, 60, 144]) {
    const { body, tick } = setup();
    let top = 0;
    let air = 0;
    const run = { ...ahead, boost: 1 };
    tick(1, run, { rate, speeds: STREET });
    const from = body.position.z;
    // 21.6 m a second from standing still, with what it takes to get there.
    near(from, -(21.6 - 2.16 * (1 - Math.exp(-10))), 1e-9, `the run at ${rate}`);
    tick(1 / rate, { ...run, lift: 1 }, { rate, speeds: STREET });
    air += 1;
    top = body.position.y;
    while (!body.grounded) {
      tick(1 / rate, run, { rate, speeds: STREET });
      air += 1;
      top = Math.max(top, body.position.y);
    }
    // The top lies between two steps, at most half of one away from it.
    near(top, 1.5, (20 * (1 / rate / 2) ** 2) / 2 + 1e-9, `the jump at ${rate}`);
    near(air / rate, 2 * Math.sqrt(3 / 20), 1 / rate, `the time in the air at ${rate}`);
    body.reset(at(0, 70, 0));
    tick(2, idle, { rate });
    // 1.5 s to the fastest, and half a second at it.
    near(body.position.y, 70 - 22.5 - 15, 1e-9, `the fall at ${rate}`);
    assert.equal(body.velocity.y, -30);
  }
});

test('a step as long as they get ends where a thousand short ones do', () => {
  const [long, short] = [setup(), setup()];
  for (const { body } of [long, short]) body.reset(at(0, 60, 0), at(5, 3, -2));
  long.tick(0.1, ahead, { rate: 10 });
  short.tick(0.1, ahead, { rate: 10_000 });
  near(long.body.position.distanceTo(short.body.position), 0, 1e-9);
  near(long.body.velocity.distanceTo(short.body.velocity), 0, 1e-9);
});

test('half a push goes half as fast, two keys no faster than one, and crouching is slow whatever else is asked', () => {
  const { body, tick } = setup();
  tick(2, { ...ahead, z: -0.5 });
  near(body.velocity.length(), 1.5, 1e-3);
  tick(2, { ...ahead, x: 1 });
  near(body.velocity.length(), 3, 1e-3);
  tick(2, { ...ahead, boost: 0.5 });
  near(body.velocity.length(), 4.5, 1e-3);
  tick(2, { ...ahead, boost: 1, crouch: true }, { speeds: STREET });
  near(body.velocity.length(), 1.15, 1e-3);
});

test('nobody flies higher than 80 m', () => {
  const { body, tick } = setup();
  body.toggleFlying(true);
  tick(6, { ...jump, boost: 1 }, { speeds: STREET });
  assert.equal(body.position.y, 80);
  assert.equal(body.velocity.y, 0);
});

test('no closed block is entered from any side or from above, and one that opens lets its roof go', () => {
  const block = { min: { x: -3, z: -3 }, size: { x: 6, y: 4, z: 6 }, closed: true };
  const { body, tick } = setup([], [block]);
  const inside = ({ x, y, z }) => Math.abs(x) < 3 + PLAYER.radius - 1e-5 && Math.abs(z) < 3 + PLAYER.radius - 1e-5 && y < 4 - 1e-5;
  body.toggleFlying(true);
  // Flying at its middle from all around and above, as fast as anybody goes, and on along it.
  for (let turn = 0; turn < 360; turn += 10) {
    for (const pitch of [0, -0.3, -0.8, -1.4]) {
      const way = new THREE.Vector3(0, 0, -1).applyEuler(new THREE.Euler(pitch, (turn * Math.PI) / 180, 0, 'YXZ'));
      body.reset(at(0, 1, 0).addScaledVector(way, -12));
      [body.yaw, body.pitch] = [(turn * Math.PI) / 180, pitch];
      tick(2, { ...ahead, boost: 1 }, { rate: 30, speeds: STREET, each: () => assert.ok(!inside(body.position), `${turn}, ${pitch}: ${body.position.toArray()}`) });
    }
  }
  body.toggleFlying(false);
  body.reset(at(1, 12, 1));
  tick(2);
  assert.equal(body.position.y, 4);
  assert.equal(body.grounded, true);
  tick(0.02, jump);
  tick(1);
  assert.equal(body.position.y, 4);
  block.closed = false;
  tick(0.1);
  assert.equal(body.grounded, false);
  tick(1);
  assert.equal(body.position.y, 0);
  // It closes around them: they are not moved, jump about in it, and walk out.
  block.closed = true;
  tick(0.1);
  assert.deepEqual(body.position.toArray(), [1, 0, 1]);
  [body.yaw, body.pitch] = [0, 0];
  tick(0.02, jump);
  tick(0.2);
  assert.ok(body.position.y > 1);
  tick(1);
  tick(3, ahead);
  assert.ok(body.position.z < -3 - PLAYER.radius);
  tick(5, { ...idle, z: 1 });
  near(body.position.z, -3 - PLAYER.radius, 1e-6);
});

test('off the edge of a roof it falls down along the wall', () => {
  const { body, tick } = setup([], [{ min: { x: -3, z: -3 }, size: { x: 6, y: 4, z: 6 }, closed: true }]);
  body.reset(at(0, 4, 0));
  tick(2, ahead);
  assert.equal(body.position.y, 0);
  assert.ok(body.position.z <= -3 - PLAYER.radius);
});

test('an open block is no roof and no wall: speed and fall go on through it', () => {
  const { body, tick } = setup([], [{ min: { x: -3, z: -3 }, size: { x: 6, y: 4, z: 6 }, closed: false }]);
  body.reset(at(0, 4, 5), at(0, 0, -6));
  tick(1, { ...ahead, boost: 1 });
  assert.equal(body.position.y, 0);
  near(body.position.z, -1, 1e-9);
});
