// How the person's body walks, jumps, falls and flies (../extras/world/PlayerBody.ts), on the ground, among blocks
// and on the solid things of an inside, in the page's PhysX world (../systems/ClientPhysics.ts): steps up, rides,
// is carried by belts, pushed, and held by a program. Run it with `node --test 'packages/engine/tests/*.test.mjs'`.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as THREE from 'three';
import './resolve-ts.mjs';
import { IDLE, INSIDE, STREET, at, physicsWorld } from './physics-world.mjs';

const { CEILING, PLAYER, STEP_UP } = await import('../extras/world/PlayerBody.ts');

const ahead = { ...IDLE, z: -1 };
const jump = { ...IDLE, lift: 1 };
const near = (found, expected, within, said = 'a number') => assert.ok(Math.abs(found - expected) <= within, `${said}: ${found}, not ${expected}`);
/** How far PhysX's single floats and its thin walls leave a place from the one worked out, in metres. */
const MM = 2e-3;

/** A closed or open block of `size` from `min` on, as `ClientEntities` has it. */
const block = (x, z, width, depth, height, closed = true) => ({ host: `${x},${z}`, min: { x, z }, size: { x: width, y: height, z: depth }, closed });

test('it flies where it looks, brakes, boosts and is put somewhere else', async () => {
  const { body, tick } = await physicsWorld();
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
  tick(1, { ...IDLE, lift: -1 });
  near(body.velocity.y, -3, 0.01);
  near(body.velocity.length(), 3, 0.01);
});

test('it walks and runs on the ground, jumps, lands, and flies out of a fall', async () => {
  const { body, tick } = await physicsWorld();
  body.reset(at(0, 2, 0));
  body.pitch = 1;
  tick(1);
  near(body.position.y, 0, 1e-5);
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
  near(body.position.y, altitude, 1e-5);
  assert.equal(body.grounded, false);
  body.toggleFlying();
  tick(2);
  assert.equal(body.grounded, true);
});

test('it stops at walls and ceilings at the fastest flight there is', async () => {
  for (const fixedDelta of [1 / 30, 1 / 50, 1 / 144]) {
    const { body, tick, box } = await physicsWorld({ fixedDelta, blocks: [block(4, -20, 1, 40, 20)] });
    box([0, 8.5, 0], [40, 1, 40]);
    const speeds = { usual: 60, fast: 180 };
    body.toggleFlying(true);
    body.reset(at(0, 2, 0));
    tick(1, { ...IDLE, x: 1, boost: 1 }, { speeds });
    near(body.position.x, 4 - PLAYER.radius, MM, `the wall at ${fixedDelta}`);
    assert.ok(Math.abs(body.velocity.x) < 0.5, `it goes on into the wall at ${body.velocity.x}`);
    tick(1, { ...jump, boost: 1 }, { speeds });
    near(body.position.y, 8 - PLAYER.height, MM, `the ceiling at ${fixedDelta}`);
    tick(1, { ...IDLE, lift: -1, boost: 1 }, { speeds });
    near(body.position.y, 0, MM);
  }
});

test('a jump, a fall and a run are the same at 30, 50 and 144 steps a second', async () => {
  for (const rate of [30, 50, 144]) {
    const { body, tick } = await physicsWorld({ fixedDelta: 1 / rate });
    let top = 0;
    let air = 0;
    const run = { ...ahead, boost: 1 };
    tick(1, run, { speeds: STREET });
    const from = body.position.z;
    // 21.6 m a second from standing still, with what it takes to get there.
    near(from, -(21.6 - 2.16 * (1 - Math.exp(-10))), 1e-4, `the run at ${rate}`);
    tick(1 / rate, { ...run, lift: 1 }, { speeds: STREET });
    air += 1;
    top = body.position.y;
    while (!body.grounded) {
      tick(1 / rate, run, { speeds: STREET });
      air += 1;
      top = Math.max(top, body.position.y);
    }
    // The top lies between two steps, at most half of one away from it.
    near(top, 1.5, (20 * (1 / rate / 2) ** 2) / 2 + 1e-4, `the jump at ${rate}`);
    near(air / rate, 2 * Math.sqrt(3 / 20), 2 / rate, `the time in the air at ${rate}`);
    body.reset(at(0, 70, 0));
    tick(2, IDLE);
    // 1.5 s to the fastest, and half a second at it.
    near(body.position.y, 70 - 22.5 - 15, 1e-3, `the fall at ${rate}`);
    assert.equal(body.velocity.y, -30);
  }
});

test('a long step ends where many short ones do', async () => {
  const [long, short] = [await physicsWorld({ fixedDelta: 1 / 10 }), await physicsWorld({ fixedDelta: 1 / 1000 })];
  for (const { body } of [long, short]) body.reset(at(0, 60, 0), at(5, 3, -2));
  long.tick(0.1, ahead);
  short.tick(0.1, ahead);
  near(long.body.position.distanceTo(short.body.position), 0, 1e-4);
  near(long.body.velocity.distanceTo(short.body.velocity), 0, 1e-4);
});

test('half a push goes half as fast, two keys no faster than one, and crouching is slow whatever else is asked', async () => {
  const { tick, body } = await physicsWorld();
  tick(2, { ...ahead, z: -0.5 });
  near(body.velocity.length(), 1.5, 1e-3);
  tick(2, { ...ahead, x: 1 });
  near(body.velocity.length(), 3, 1e-3);
  tick(2, { ...ahead, boost: 0.5 });
  near(body.velocity.length(), 4.5, 1e-3);
  tick(2, { ...ahead, boost: 1, crouch: true }, { speeds: STREET });
  near(body.velocity.length(), 1.15, 1e-3);
});

test('nobody flies higher than the ceiling, which is over the highest block', async () => {
  const { body, tick } = await physicsWorld();
  body.toggleFlying(true);
  tick(40, { ...jump, boost: 1 }, { speeds: STREET });
  assert.ok(CEILING > 500);
  near(body.position.y, CEILING, 1e-4);
  assert.equal(body.velocity.y, 0);
});

test('no closed block is entered from any side or from above, and one that opens lets its roof go', async () => {
  const one = { host: 'one', min: { x: -3, z: -3 }, size: { x: 6, y: 4, z: 6 }, closed: true };
  const { body, tick } = await physicsWorld({ blocks: [one] });
  // Whether the capsule is in the box: some point of its middle line nearer to the box than its radius.
  const inside = ({ x, y, z }) => {
    const { radius, height } = PLAYER;
    for (let k = 0; k <= 32; k += 1) {
      const h = y + radius + ((height - 2 * radius) * k) / 32;
      const [dx, dy, dz] = [Math.max(Math.abs(x) - 3, 0), Math.max(h - 4, 0, -h), Math.max(Math.abs(z) - 3, 0)];
      if (Math.hypot(dx, dy, dz) < radius - MM) return true;
    }
    return false;
  };
  body.toggleFlying(true);
  // Flying at its middle from all around and above, as fast as anybody goes, and on along it.
  for (let turn = 0; turn < 360; turn += 20) {
    for (const pitch of [0, -0.3, -0.8, -1.4]) {
      const way = new THREE.Vector3(0, 0, -1).applyEuler(new THREE.Euler(pitch, (turn * Math.PI) / 180, 0, 'YXZ'));
      body.reset(at(0, 1, 0).addScaledVector(way, -12));
      [body.yaw, body.pitch] = [(turn * Math.PI) / 180, pitch];
      tick(2, { ...ahead, boost: 1 }, { speeds: STREET, each: () => assert.ok(!inside(body.position), `${turn}, ${pitch}: ${body.position.toArray()}`) });
    }
  }
  body.toggleFlying(false);
  body.reset(at(1, 12, 1));
  tick(2);
  near(body.position.y, 4, MM);
  assert.equal(body.grounded, true);
  tick(0.02, jump);
  tick(1);
  near(body.position.y, 4, MM);
  one.closed = false;
  tick(0.1);
  assert.equal(body.grounded, false);
  tick(1);
  near(body.position.y, 0, 1e-5);
  // It closes around them: they are not moved, jump about in it, and walk out, and not in again.
  one.closed = true;
  tick(0.1);
  near(body.position.distanceTo(at(1, 0, 1)), 0, MM);
  [body.yaw, body.pitch] = [0, 0];
  tick(0.02, jump);
  tick(0.2);
  assert.ok(body.position.y > 1);
  tick(1);
  tick(3, ahead);
  assert.ok(body.position.z < -3 - PLAYER.radius);
  tick(5, { ...IDLE, z: 1 });
  near(body.position.z, -3 - PLAYER.radius, MM);
});

test('off the edge of a roof it falls down along the wall', async () => {
  const { body, tick } = await physicsWorld({ blocks: [block(-3, -3, 6, 6, 4)] });
  body.reset(at(0, 4, 0));
  tick(2, ahead);
  near(body.position.y, 0, 1e-5);
  assert.ok(body.position.z <= -3 - PLAYER.radius + MM);
});

test('an open block is no roof and no wall: speed and fall go on through it', async () => {
  const { body, tick } = await physicsWorld({ blocks: [block(-3, -3, 6, 6, 4, false)] });
  body.reset(at(0, 4, 5), at(0, 0, -6));
  tick(1, { ...ahead, boost: 1 });
  near(body.position.y, 0, 1e-5);
  near(body.position.z, -1, 1e-4);
});

test(`it walks up onto a ledge of ${STEP_UP} m and no higher, and the picture rises after it`, async () => {
  const { body, tick, box } = await physicsWorld();
  box([0, 0.25, -5], [4, 0.5, 2]);
  box([10, 0.3, -5], [4, 0.6, 2]);
  body.reset(at(0, 0, 0));
  let below = false;
  tick(2, ahead, { each: () => (below ||= body.position.y < body.at.y - 0.01) });
  near(body.at.y, 0.5, MM, 'on the ledge');
  near(body.position.y, 0.5, MM, 'drawn on it');
  assert.ok(below, 'the picture came up after the body');
  assert.ok(body.position.z < -4.5);
  body.reset(at(10, 0, 0));
  tick(2, ahead);
  near(body.position.y, 0, 1e-5);
  // Pressed against the side of a mesh, a few millimetres into it.
  near(body.position.z, -4 + PLAYER.radius, 2 * MM, 'before the higher one');
  // A jump gets up there all the same.
  tick(0.02, jump);
  tick(0.8, ahead);
  tick(1);
  near(body.position.y, 0.6, MM);
  assert.ok(body.position.z < -4 && body.position.z > -6);
});

test('what moves under somebody carries them, and turns them with it', async () => {
  const { body, tick, solid, scene } = await physicsWorld();
  const floor = solid(new THREE.Mesh(new THREE.BoxGeometry(6, 0.5, 6)));
  floor.object.position.set(0, 0.25, 0);
  scene.updateMatrixWorld(true);
  body.reset(at(1, 0.5, 0));
  tick(0.5);
  near(body.position.y, 0.5, MM);
  // It goes along x at 2 m/s, and turns about its middle at a quarter turn a second.
  let turned = 0;
  const each = () => {
    floor.object.position.x += 2 / 50;
    floor.object.rotation.y += Math.PI / 2 / 50;
    turned += Math.PI / 2 / 50;
  };
  const yaw = body.yaw;
  for (let k = 0; k < 50; k += 1) {
    each();
    tick(1 / 50);
  }
  assert.equal(body.grounded, true);
  near(body.yaw - yaw, turned, 0.05, 'turned with it');
  // Where the point they stood on went: 1 m from its middle, a quarter turn on, and the middle 2 m on.
  const expected = new THREE.Vector3(1, 0.5, 0).applyAxisAngle(new THREE.Vector3(0, 1, 0), turned).add(at(2, 0, 0));
  near(body.position.distanceTo(expected), 0, 0.05, 'carried with it');
  // Whoever steps off keeps its speed for a moment.
  floor.object.rotation.y = 0;
  body.reset(at(1, 0.5, 0));
  tick(0.2);
  for (let k = 0; k < 10; k += 1) {
    floor.object.position.x += 4 / 50;
    tick(1 / 50);
  }
  tick(1 / 50, jump);
  assert.ok(body.thrown.x > 2, `it jumped off with ${body.thrown.x}`);
  // And goes on with it through the air, as far as its speed takes it in the jump.
  const off = body.position.x;
  tick(0.4);
  assert.ok(body.position.x - off > 1.4, `it went on ${body.position.x - off}`);
});

test('a lift carries whoever stands on it up 3 m in 3 s and down again', async () => {
  const { body, tick, solid } = await physicsWorld();
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(1.6, 0.12, 1.6));
  mesh.position.set(0, -0.06, 0);
  const lift = solid(mesh).object;
  body.reset(at(0.2, 0.05, -0.3));
  tick(0.5);
  near(body.position.y, 0, MM);
  const smooth = (t) => t * t * (3 - 2 * t);
  for (const [from, to] of [[0, 3], [3, 0]]) {
    for (let k = 1; k <= 150; k += 1) {
      lift.position.y = from + (to - from) * smooth(k / 150) - 0.06;
      tick(1 / 50);
      near(body.position.y, lift.position.y + 0.06, 0.05, `on the lift at ${lift.position.y + 0.06}`);
      assert.equal(body.grounded, true);
    }
    tick(0.5);
    near(body.position.y, to, MM, 'at the end');
    near(body.position.x, 0.2, MM, 'where they stood on it');
    near(body.position.z, -0.3, MM, 'where they stood on it');
  }
});

test('what comes down onto somebody does not push them through the floor', async () => {
  const { body, tick, solid, box } = await physicsWorld();
  box([0, -0.05, 0], [20, 0.1, 20]);
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(1.6, 0.12, 1.6));
  mesh.position.set(0, 2.94, 0);
  const lift = solid(mesh).object;
  body.reset(at(0.2, 0, -0.3));
  tick(0.5);
  let lowest = Infinity;
  for (let k = 1; k <= 150; k += 1) {
    lift.position.y = 2.94 - 3 * (k / 150);
    tick(1 / 50, IDLE, { each: () => (lowest = Math.min(lowest, body.at.y)) });
  }
  tick(0.5);
  assert.ok(lowest > -MM, `it went down to ${lowest}`);
  near(body.position.y, 0, MM, 'on the floor, and on the lift that came down to it');
});

test('a belt carries whoever stands on it at its speed, and they walk on it as on anything', async () => {
  const { body, tick, solid } = await physicsWorld();
  const belt = new THREE.Mesh(new THREE.BoxGeometry(40, 0.2, 4));
  belt.position.set(0, 0.1, 0);
  solid(belt, [2, 0, 0]);
  body.reset(at(0, 0.2, 0));
  tick(1);
  near(body.position.y, 0.2, MM);
  const from = body.position.x;
  tick(1);
  near(body.position.x - from, 2, 0.01, 'a second on the belt');
  // Walking against it at 3 m/s gets them on at 1 m/s.
  body.yaw = -Math.PI / 2;
  tick(1, { ...IDLE, z: 1 });
  const back = body.position.x;
  tick(1, { ...IDLE, z: 1 });
  near(body.position.x - back, -1, 0.02, 'walking against it');
});

test('a push throws the person: up under gravity, and along the ground until they stand and it rubs off', async () => {
  const { body, tick } = await physicsWorld();
  tick(0.2);
  body.push([0, 8, 0]);
  body.push([6, 0, 0]);
  tick(0.02);
  assert.equal(body.grounded, false);
  assert.ok(body.velocity.y > 7);
  near(body.thrown.x, 6 * Math.exp(-0.1 * 0.02), 1e-6);
  near(body.velocity.x, 0, 1e-9, 'the law has none of it');
  near(body.motion(new THREE.Vector3()).x, body.thrown.x, 1e-9, 'how fast they go');
  tick(2);
  near(body.position.y, 0, 1e-5);
  // 0.8 s in the air at almost 6 m/s, and what is left rubs off in 2/15 m.
  const air = (6 * (1 - Math.exp(-0.1 * 0.8))) / 0.1;
  near(body.position.x, air + (6 * Math.exp(-0.1 * 0.8)) / 8, 0.1, 'how far it went');
  assert.equal(body.thrown.x, 0);
  // Each part is held to 30 m/s, and what is no number is none.
  body.push([500, NaN, 0]);
  tick(0.02);
  assert.ok(body.thrown.x <= 30);
});

test('a push onto a deck lands there, and one into a wall loses what goes into it', async () => {
  const { body, tick, box } = await physicsWorld();
  // The playground's deck pad: from (-2, 0) with [6, 12, -5], onto a deck from x 3 to 8.9 and z -8.9 to -3, 3 m high.
  box([5.95, 2.9, -5.95], [5.9, 0.2, 5.9]);
  body.reset(at(-2, 0, 0));
  tick(0.2);
  body.push([6, 12, -5]);
  tick(2);
  near(body.position.y, 3, MM, 'on the deck');
  assert.ok(body.position.x > 3 && body.position.z < -3, `at ${body.position.x}, ${body.position.z}`);
  // Thrown at a wall along x: what goes into it is gone, and what goes along it goes on.
  box([12, 1.5, 3], [0.2, 3, 6]);
  body.reset(at(10, 0, 1));
  tick(0.2);
  body.push([20, 4, 3]);
  tick(0.3);
  near(body.thrown.x, 0, 1e-6, 'into the wall');
  assert.ok(body.thrown.z > 2, `along it ${body.thrown.z}`);
});

test('a program that holds the person places them, nothing stops the body then, and it goes on from there', async () => {
  const { body, tick, step, physics } = await physicsWorld({ blocks: [block(4, -5, 2, 10, 4)] });
  body.reset(at(0, 0, 0));
  tick(0.2);
  // Held, the rig is put where the program says, here in the closed block and in the air.
  body.position.set(5, 2, 0);
  for (let k = 0; k < 10; k += 1) step(() => body.hold());
  near(body.at.distanceTo(at(5, 2, 0)), 0, MM);
  assert.deepEqual(body.position.toArray(), [5, 2, 0]);
  // A push does nothing while they are held.
  body.push([0, 20, 0]);
  body.position.set(3, 2, 0);
  step(() => body.hold());
  physics.preUpdate(0.5);
  assert.deepEqual(body.position.toArray(), [3, 2, 0]);
  // Given back where the program left them, they fall from there.
  body.reset(body.position);
  tick(1);
  near(body.position.distanceTo(at(3, 0, 0)), 0, MM);
});

test('whoever else moves the rig moves the body there', async () => {
  const { body, tick, physics } = await physicsWorld();
  tick(0.1);
  body.position.set(7, 0, -2);
  tick(0.1);
  near(body.position.distanceTo(at(7, 0, -2)), 0, 1e-5);
  body.position.set(1, 0, 1);
  physics.preUpdate(0.5);
  near(body.position.distanceTo(at(1, 0, 1)), 0, 1e-5);
  tick(0.1);
  near(body.at.distanceTo(at(1, 0, 1)), 0, 1e-5);
});
