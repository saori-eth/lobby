// What is solid for whom, and where a ray or something upright meets it, in the page's PhysX world
// (../systems/ClientPhysics.ts), including the solid things of an inside cooked a few at a time.
// Run it with `node --test 'packages/engine/tests/*.test.mjs'`.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as THREE from 'three';
import './resolve-ts.mjs';
import { IDLE, STAGE, at, physicsWorld } from './physics-world.mjs';

const { Layers } = await import('../systems/ClientPhysics.ts');
const { decomposeAffine, MeshCache } = await import('../extras/physics/cooking.ts');
const { loadPhysX } = await import('../extras/physics/loadPhysX.ts');
const { entryDirection } = await import('../extras/block/Doors.ts');

const way = (x, y, z) => at(x, y, z).normalize();
/** How far PhysX's single floats and the thin sides of a box leave a distance from the one worked out, in metres. */
const MM = 2e-3;
const close = (found, expected, within = MM) => assert.ok(found !== undefined && Math.abs(found - expected) <= within, `${found}, not ${expected}`);
const PERSON = { radius: 0.3, height: 1.8 };
const normal = (hit) => hit.normal.toArray().map((n) => Math.round(n * 1000) / 1000 + 0);

/** A block of 6 by 8 m that is 5 m tall, from 10,20 on, as `ClientEntities` has it. */
const block = (closed, more = {}) => ({ host: `b${Math.random()}`, min: { x: 10, z: 20 }, size: { x: 6, y: 5, z: 8 }, closed, ...more });
/** The physics of a world with these blocks nearby, brought up to date. */
async function among(...blocks) {
  const world = await physicsWorld({ blocks, stage: false });
  world.step();
  return world;
}

test('what is under somebody is the floor, step or ground they stand on or would come down on', async () => {
  const { physics, box } = await physicsWorld();
  box([0, 14.5, 0], [10, 1, 10]);
  box([3, 15.1, 0], [1, 0.2, 10]);
  const under = (x, y) => physics.under(new THREE.Vector3(x, y, 0)), near = (found, expected, by = 0.01) => assert.ok(Math.abs(found - expected) < by, `${found}, not ${expected}`);
  assert.equal(under(0, 0), 0);
  near(under(0, 15), 15);
  near(under(0, 16.2), 15);
  near(under(3, 15.2), 15.2);
  // Over the edge they stand still with part of a foot, which is round, and past it there is nothing but the ground, which is too far down to tell.
  near(under(5.1, 15), 15, 0.03);
  assert.equal(under(6, 15), 0);
  near(under(6, 3), 0);
  // Under the floor.
  near(under(0, 5), 0);
});

test('a floor of many boxes is one floor, also exactly where they meet', async () => {
  const { physics, box } = await physicsWorld();
  for (let x = -3; x < 3; x += 1) for (let z = -3; z < 3; z += 1) box([2 * x + 1, 15.5, 2 * z + 1], [2, 1, 2]);
  for (const x of [-2, 0, 0.7, 1]) for (const z of [-4, 0, 0.3, 1]) for (const high of [0, 0.05, 0.4, 2, 6]) {
    const found = physics.under(at(x, 16 + high, z));
    assert.ok(Math.abs(found - 16) < 0.01, `${found}, not 16, under ${x}, ${16 + high}, ${z}`);
  }
});

test('a ray meets the ground, and nothing above it', async () => {
  const { physics } = await among();
  close(physics.raycast(at(3, 2, 4), way(0, -1, 0), 10), 2);
  close(physics.raycast(at(3, 2, 4), way(1, -1, 0), 10), Math.SQRT2 * 2);
  assert.equal(physics.raycast(at(3, 2, 4), way(0, -1, 0), 1.9), undefined);
  assert.equal(physics.raycast(at(3, 2, 4), way(1, 0, 0), 1000), undefined);
  assert.equal(physics.raycast(at(3, 2, 4), way(0, 1, 0), 1000), undefined);
  close(physics.raycast(at(3, 0, 4), way(0, -1, 0), 1), 0);
});

test('a ray meets every block from outside, open or closed, on each of its sides and its top', async () => {
  for (const closed of [true, false]) {
    const { physics } = await among(block(closed));
    close(physics.raycast(at(7, 2, 24), way(1, 0, 0), 10), 3);
    close(physics.raycast(at(20, 2, 24), way(-1, 0, 0), 10), 4);
    close(physics.raycast(at(13, 2, 18), way(0, 0, 1), 10), 2);
    close(physics.raycast(at(13, 2, 30), way(0, 0, -1), 10), 2);
    close(physics.raycast(at(13, 9, 24), way(0, -1, 0), 10), 4);
    assert.equal(physics.raycast(at(7, 5.1, 24), way(1, 0, 0), 100), undefined);
    assert.equal(physics.raycast(at(7, 2, 24), way(1, 0, 0), 2.9), undefined);
    assert.equal(physics.raycast(at(7, 2, 24), way(-1, 0, 0), 100), undefined);
    // The sides of every block are there for a camera's ray; what stops people is there only while it is closed.
    close(physics.raycast(at(7, 2, 24), way(1, 0, 0), 10, Layers.block), 3);
    if (!closed) assert.equal(physics.raycast(at(7, 2, 24), way(1, 0, 0), 10, Layers.environment), undefined);
  }
});

test('a ray from inside an open block meets its walls, its top and the ground', async () => {
  const { physics } = await among(block(false), block(false, { min: { x: 16, z: 20 } }));
  close(physics.raycast(at(12, 2, 24), way(1, 0, 0), 100), 4);
  close(physics.raycast(at(12, 2, 24), way(-1, 0, 0), 100), 2);
  close(physics.raycast(at(12, 2, 24), way(0, 1, 0), 100), 3);
  close(physics.raycast(at(12, 2, 24), way(0, -1, 0), 100), 2);
});

test('somebody who goes by meets the ground and closed blocks, and an open block only if they ask for blocks', async () => {
  const ahead = [PERSON, at(7, 0.01, 24), way(1, 0, 0), 10];
  assert.equal((await among(block(false))).physics.sweep(...ahead), undefined);
  const hit = (await among(block(true))).physics.sweep(...ahead);
  close(hit.distance, 2.7);
  assert.deepEqual(normal(hit), [-1, 0, 0]);
  close((await among(block(false))).physics.sweep(...ahead, Layers.block).distance, 2.7);
  // Down onto the ground.
  close((await among()).physics.sweep(PERSON, at(0, 2, 0), way(0, -1, 0), 10).distance, 2);
});

test('a block that closes or opens is so from the next step on, and only while somebody is near it', async () => {
  const one = block(true);
  const { physics, step, body } = await among(one);
  const ahead = [PERSON, at(7, 0.01, 24), way(1, 0, 0), 10];
  assert.ok(physics.sweep(...ahead));
  one.closed = false;
  step();
  assert.equal(physics.sweep(...ahead), undefined);
  one.closed = true;
  body.reset(at(-100, 0, 0));
  step();
  assert.equal(physics.sweep(...ahead), undefined);
  body.reset(at(0, 0, 0));
  step();
  assert.ok(physics.sweep(...ahead));
});

test('a closed block stops nobody while somebody is in it by the middle of their body, and they are put out of it once they are not', async () => {
  const one = block(true);
  const { physics, step, body, tick } = await among(one);
  const ahead = [PERSON, at(7, 0.01, 24), way(1, 0, 0), 10];
  body.reset(at(13, 0, 24));
  step();
  assert.equal(physics.sweep(...ahead), undefined);
  body.reset(at(10.1, 0, 24));
  step();
  assert.equal(physics.sweep(...ahead), undefined);
  body.reset(at(9.9, 0, 24));
  step();
  assert.ok(physics.sweep(...ahead));
  // Out of it, by a little at a time.
  tick(0.5);
  close(body.position.x, 9.7);
});

test('a person is 1.8 m tall: over a roof they pass, and under a thing in the air only if they fit', async () => {
  const { physics } = await among(block(true));
  assert.equal(physics.sweep(PERSON, at(7, 5.01, 24), way(1, 0, 0), 100), undefined);
  // Their feet are round: over the edge of the roof the foot meets it nearer than a body in.
  close(physics.sweep(PERSON, at(7, 4.9, 24), way(1, 0, 0), 100).distance, 3 - Math.sqrt(0.3 ** 2 - 0.2 ** 2));
  close(physics.sweep(PERSON, at(7, 4.5, 24), way(1, 0, 0), 100).distance, 2.7);
  const down = physics.sweep(PERSON, at(13, 9, 24), way(0, -1, 0), 100);
  close(down.distance, 4);
  assert.deepEqual(normal(down), [0, 1, 0]);
  const { physics: inside, box } = await physicsWorld();
  box([0.5, 2.32, 0.5], [1, 1, 1]);
  assert.equal(inside.sweep(PERSON, at(-2, 0.01, 0.5), way(1, 0, 0), 4), undefined);
  // The top of the head is round too.
  close(inside.sweep(PERSON, at(-2, 0.1, 0.5), way(1, 0, 0), 4).distance, 2 - Math.sqrt(0.3 ** 2 - 0.22 ** 2));
  const up = inside.sweep({ ...PERSON, height: 1.7 }, at(0.5, 0.01, 0.5), way(0, 1, 0), 4);
  close(up.distance, 0.11);
  assert.deepEqual(normal(up), [0, -1, 0]);
});

test('whoever starts in a closed block is in its way at once, and what something stands in', async () => {
  const { physics } = await among(block(true));
  close(physics.sweep(PERSON, at(9.9, 0.01, 24), way(1, 0, 0), 5).distance, 0);
  assert.equal(physics.sweep(PERSON, at(9.69, 0.01, 24), way(-1, 0, 0), 5), undefined);
  for (const place of [at(13, 1, 24), at(9.8, 0.01, 24), at(13, 4.9, 24), at(0, -0.1, 0)]) assert.equal(physics.overlap(PERSON, place), true, place.toArray().join());
  for (const place of [at(9.69, 0.01, 24), at(13, 5.01, 24), at(0, 0.01, 0)]) assert.equal(physics.overlap(PERSON, place), false, place.toArray().join());
  assert.equal((await among(block(false))).physics.overlap(PERSON, at(13, 1, 24)), false);
});

test('the walls and roof of a block whose walls are solid stop whoever is in it, and whoever is not', async () => {
  const walled = block(false, { enclosed: true });
  const { physics, step } = await among(walled);
  // From the street it is as a closed block.
  close(physics.sweep(PERSON, at(7, 0.01, 24), way(1, 0, 0), 10).distance, 2.7);
  close(physics.sweep(PERSON, at(13, 9, 24), way(0, -1, 0), 10).distance, 4);
  // From within, each wall a body away from it, and the roof a body's height under it.
  const from = at(13, 0.01, 24);
  for (const [x, z, far, side] of [[1, 0, 2.7, [-1, 0, 0]], [-1, 0, 2.7, [1, 0, 0]], [0, 1, 3.7, [0, 0, -1]], [0, -1, 3.7, [0, 0, 1]]]) {
    const hit = physics.sweep(PERSON, from, way(x, 0, z), 10);
    close(hit.distance, far);
    assert.deepEqual(normal(hit), side);
  }
  const up = physics.sweep(PERSON, from, way(0, 1, 0), 10);
  close(up.distance, 3.19);
  assert.deepEqual(normal(up), [0, -1, 0]);
  // Along a wall, as near as one comes, nothing is in the way; nearer than a body, they go no farther that way.
  assert.equal(physics.sweep(PERSON, at(15.69, 0.01, 24), way(0, 0, 1), 3), undefined);
  close(physics.sweep(PERSON, at(15.9, 0.01, 24), way(1, 0, 0), 1).distance, 0);
  // Inside, nobody stands in it; across a wall, they do.
  for (const place of [at(13, 0.01, 24), at(10.31, 0.01, 21), at(9.69, 0.01, 24), at(13, 5.01, 24)]) assert.equal(physics.overlap(PERSON, place), false, place.toArray().join());
  for (const place of [at(10.2, 0.01, 24), at(15.8, 0.01, 24), at(13, 3.3, 24), at(9.8, 0.01, 24)]) assert.equal(physics.overlap(PERSON, place), true, place.toArray().join());
  // It stops nobody once it has no inside with solid walls.
  walled.enclosed = false;
  step();
  assert.equal(physics.sweep(PERSON, from, way(1, 0, 0), 10), undefined);
});

test('pressing into any solid wall counts even after contact stops the body, and never from inside', async () => {
  const walled = block(false, { enclosed: true });
  const { body, tick } = await among(walled);
  const pressing = () => entryDirection({ x: body.position.x - 13, y: body.position.y, z: body.position.z - 24 }, walled.size, body.requested);
  const walk = (from, yaw) => {
    body.reset(from);
    body.yaw = yaw;
    tick(2, { ...IDLE, z: -1 });
    return pressing();
  };
  assert.ok(walk(at(20, 0, 26.5), Math.PI / 2));
  close(body.position.x, 16 + 0.3, 3e-3);
  tick(0.1);
  assert.ok(!pressing());
  assert.ok(walk(at(14, 0, 15), Math.PI));
  assert.ok(walk(at(12, 0, 32), 0));
  assert.ok(walk(at(7, 0, 22), -Math.PI / 2));
  assert.ok(!walk(at(13, 0, 25), -Math.PI / 2));
  close(body.position.x, 16 - 0.3, 3e-3);
});

test('the solid things of an inside are cooked a few at a time, the nearest inside first, and stop rays where they stand', async () => {
  const { physics, scene, inside } = await physicsWorld();
  const meshes = [0, 1, 2, 3].map((k) => {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1));
    mesh.position.set(3 * k, 0.5, -5);
    scene.add(mesh);
    return mesh;
  });
  scene.updateMatrixWorld(true);
  meshes.forEach((object, k) => inside.solids.set(k + 1, { object, belt: null }));
  inside.solidsVersion += 1;
  assert.equal(physics.cooked(STAGE), false);
  // Within no time at all, one is cooked all the same.
  physics.cook(0);
  assert.equal(physics.cooked(STAGE), false);
  close(physics.raycast(at(0, 0.5, 0), way(0, 0, -1), 10), 4.5);
  assert.equal(physics.raycast(at(9, 0.5, 0), way(0, 0, -1), 10), undefined);
  physics.cook(Infinity);
  assert.equal(physics.cooked(STAGE), true);
  for (let k = 0; k < 4; k += 1) close(physics.raycast(at(3 * k, 0.5, 0), way(0, 0, -1), 10), 4.5);
  // A block whose inside is held by nobody has nothing to cook.
  assert.equal(physics.cooked('nobody'), true);
  // One taken away is gone, and the others stay.
  inside.solids.delete(2);
  inside.solidsVersion += 1;
  physics.cook(0);
  assert.equal(physics.raycast(at(3, 0.5, 0), way(0, 0, -1), 10), undefined);
  close(physics.raycast(at(6, 0.5, 0), way(0, 0, -1), 10), 4.5);
});

test('a block whose inside is ready but not cooked is closed to whoever comes, and opens once it is', async () => {
  const solids = new Map();
  const scene = new THREE.Scene();
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1));
  mesh.position.set(0, 0.5, 0);
  scene.add(mesh);
  scene.updateMatrixWorld(true);
  solids.set(1, { object: mesh, belt: null });
  const one = block(false, { state: 'ready', inside: { scene, doors: [], solids, solidsVersion: 1, pushed: () => null } });
  const { physics, body, step } = await physicsWorld({ blocks: [one], stage: false });
  step();
  const ahead = [PERSON, at(7, 0.01, 21), way(1, 0, 0), 10];
  assert.equal(physics.cooked(one.host), false);
  assert.ok(physics.sweep(...ahead));
  physics.cook(Infinity);
  step();
  assert.equal(physics.cooked(one.host), true);
  assert.equal(physics.sweep(...ahead), undefined);
  // In the world it stands in the block, its floor's middle the inside's origin, once somebody is in the block.
  body.reset(at(11, 0, 21));
  step();
  close(physics.raycast(at(13, 0.5, 30), way(0, 0, -1), 10, Layers.environment), 5.5);
});

test('the solid things of an inside are there only for whoever is at or in its block, however far they are drawn', async () => {
  const solids = new Map();
  const scene = new THREE.Scene();
  // A wall 20 m long through the middle of a block 8 m deep: 6 m of it on the street at each end.
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 2, 20));
  mesh.position.set(0, 1, 0);
  scene.add(mesh);
  scene.updateMatrixWorld(true);
  solids.set(1, { object: mesh, belt: null });
  const one = block(false, { state: 'entered', inside: { scene, doors: [], solids, solidsVersion: 1, pushed: () => null } });
  const { physics, body, step } = await physicsWorld({ blocks: [one], stage: false });
  physics.cook(Infinity);
  // On the street past the block's end, walking across where the wall is drawn: nothing stops them.
  body.reset(at(8, 0, 31));
  step();
  assert.equal(physics.sweep(PERSON, at(9, 0.01, 31), way(1, 0, 0), 10), undefined);
  assert.equal(physics.raycast(at(9, 1, 24), way(1, 0, 0), 10, Layers.environment), undefined);
  // In the block it stops them, and a ray.
  body.reset(at(11, 0, 24));
  step();
  close(physics.sweep(PERSON, at(11, 0.01, 24), way(1, 0, 0), 10).distance, 1.2);
  close(physics.raycast(at(9, 1, 24), way(1, 0, 0), 10, Layers.environment), 3.5);
  // Walking out of the block's end along the wall, it is a wall to them for as long as they are at the box.
  body.reset(at(12, 0, 28.35));
  step();
  assert.ok(physics.sweep(PERSON, at(11, 0.01, 28.35), way(1, 0, 0), 10));
  body.reset(at(12, 0, 28.5));
  step();
  assert.equal(physics.sweep(PERSON, at(11, 0.01, 28.5), way(1, 0, 0), 10), undefined);
});

test('a solid thing that moves is moved in the steps, with what it stretches to, and each copy of an instanced one stands', async () => {
  const { physics, solid, scene, step } = await physicsWorld();
  const moving = solid(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1)));
  moving.object.position.set(0, 0.5, -5);
  scene.updateMatrixWorld(true);
  step();
  close(physics.raycast(at(0, 0.5, 0), way(0, 0, -1), 10), 4.5);
  moving.object.position.set(0, 0.5, -3);
  moving.object.rotation.y = Math.PI / 4;
  step();
  close(physics.raycast(at(0, 0.5, 0), way(0, 0, -1), 10), 3 - Math.SQRT1_2);
  moving.object.scale.set(1, 1, 3);
  moving.object.rotation.y = 0;
  step();
  close(physics.raycast(at(0, 0.5, 0), way(0, 0, -1), 10), 1.5);
  const many = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial(), 2);
  many.setMatrixAt(0, new THREE.Matrix4().makeTranslation(10, 0.5, -5));
  many.setMatrixAt(1, new THREE.Matrix4().compose(at(20, 0.5, -5), new THREE.Quaternion(), at(-2, 1, 1)));
  solid(many);
  close(physics.raycast(at(10, 0.5, 0), way(0, 0, -1), 10), 4.5);
  close(physics.raycast(at(20, 0.5, 0), way(0, 0, -1), 10), 4.5);
  close(physics.raycast(at(21, 0.5, -5), way(-1, 0, 0), 10), 0);
  close(physics.raycast(at(22, 0.5, -5), way(-1, 0, 0), 10), 1);
});

test('one geometry is cooked once however many draw it, and let go when the last of them does', async () => {
  const realm = await loadPhysX();
  const cache = new MeshCache(realm);
  const geometry = new THREE.BoxGeometry(1, 2, 3);
  assert.equal(cache.has(geometry), false);
  const [a, b] = [cache.take(geometry), cache.take(geometry)];
  assert.ok(a.mesh);
  assert.equal(a.mesh, b.mesh);
  assert.equal(a.mesh.getNbTriangles(), 12);
  a.release();
  a.release();
  assert.equal(cache.has(geometry), true);
  b.release();
  assert.equal(cache.has(geometry), false);
  // A geometry whose points change is another mesh, and one of no triangles none.
  const held = cache.take(geometry);
  geometry.attributes.position.needsUpdate = true;
  assert.equal(cache.has(geometry), false);
  held.release();
  assert.equal(cache.take(new THREE.BufferGeometry()).mesh, null);
});

test('a matrix is taken apart into a place, a turn, and a stretch along turned axes, mirrored or not', () => {
  const turn = new THREE.Quaternion().setFromEuler(new THREE.Euler(0.3, -1.1, 0.7));
  const lean = new THREE.Quaternion().setFromEuler(new THREE.Euler(-0.5, 0.2, 1.3));
  for (const stretch of [at(1, 1, 1), at(2, 0.5, 3), at(-1, 1, 1), at(2, -3, 0.25)]) {
    // A stretch along leaned axes, and then a turn: shears as a drawing may.
    const matrix = new THREE.Matrix4().compose(at(4, -5, 6), turn, at(1, 1, 1))
      .multiply(new THREE.Matrix4().makeRotationFromQuaternion(lean))
      .multiply(new THREE.Matrix4().makeScale(stretch.x, stretch.y, stretch.z))
      .multiply(new THREE.Matrix4().makeRotationFromQuaternion(lean.clone().invert()));
    const { position, rotation, scale, axes } = decomposeAffine(matrix);
    const again = new THREE.Matrix4().compose(position, rotation, at(1, 1, 1))
      .multiply(new THREE.Matrix4().makeRotationFromQuaternion(axes))
      .multiply(new THREE.Matrix4().makeScale(scale.x, scale.y, scale.z))
      .multiply(new THREE.Matrix4().makeRotationFromQuaternion(axes.clone().invert()));
    for (let k = 0; k < 16; k += 1) assert.ok(Math.abs(again.elements[k] - matrix.elements[k]) < 1e-9, `${stretch.toArray()}: ${k}`);
    // The turn is a turn and no mirror: what mirrors is in the stretch.
    assert.ok(Math.abs(rotation.length() - 1) < 1e-9);
    assert.equal(scale.x * scale.y * scale.z < 0, stretch.x * stretch.y * stretch.z < 0);
  }
});
