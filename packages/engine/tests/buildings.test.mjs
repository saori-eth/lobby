// The drawing of all buildings by their parts (../systems/ClientBuildings), with its worker's work done in turn here and without a graphics card, and what fetches the drawings.
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import * as THREE from 'three/webgpu';
import './resolve-ts.mjs';

const { CIRCLES, FORMS, MIDDLE, NEAR, ROOMS, ROW, drawnFrom, hit, many, packed, partsOf, seenFrom, steep } = await import('../extras/block/buildingParts.ts');
const { buildings } = await import('../extras/block/buildingWorker.ts');
const { ClientBuildings } = await import('../systems/ClientBuildings.ts');
const { Drawings } = await import('../extras/block/Drawings.ts');
const { StreetLight } = await import('../extras/light/StreetLight.ts');
const { Haze } = await import('../extras/light/Haze.ts');
const { Ranges, unpainted } = await import('../extras/world/skyTexture.ts');
const { compressExterior } = await import('../extras/block/ExteriorDetail.ts');
const mesh = await import('../wasm/mv_mesh_web.js');
mesh.initSync({ module: readFileSync(new URL('../wasm/mv_mesh_web_bg.wasm', import.meta.url)) });

const solid = (kind, values, finish = 0) => ({ kind, finish, colour: 0x445566, values });
const close = (a, b, by = 1e-4) => assert.ok(Math.abs(a - b) < by, `${a} is not ${b}`);

/** Boxes as the bytes that a program draws: the middle of each and its sides, in metres. */
function rawOf(boxes) {
  const raw = new Uint8Array(18 * boxes.length), data = new DataView(raw.buffer);
  boxes.forEach((box, i) => box.forEach((metres, k) => data.setInt16(18 * i + 6 + 2 * k, metres * 256, true)));
  return raw;
}
const BODY = [0, 6, 0, 10, 12, 10], SILL = [0, 3, 5.2, 1, 0.1, 0.2];

test('the parts of a building are in the order in which they come into view', () => {
  const parts = partsOf([solid(0, [0, 1, 0, 0.1, 0.1, 1]), solid(0, [0, 20, 0, 10, 40, 10]), solid(0, [0, 1, 0, 1, 1, 1])], 100, 50, 7);
  const { batches: [{ form, fars, numbers }], box } = packed(parts);
  assert.equal(form, 0);
  assert.deepEqual([...fars], [...fars].sort((a, b) => b - a));
  assert.ok(fars[0] > 1000 && fars[2] < 170);
  assert.deepEqual([many(fars, 0), many(fars, fars[1]), many(fars, 1e6)], [3, 1, 0]);
  // The tower's body goes from the ground up, around the middle of its block, which stands 7 m high.
  assert.deepEqual([...numbers.subarray(0, 8)], [100, 0, 50, 10, 100, 40, 50, 10]);
  assert.equal(numbers[11], 7);
  assert.ok(box[1] <= 7 && box[4] >= 47 && box[0] <= 95 && box[3] >= 105);
});

test('a ray meets a bar, a ball, a cylinder, a cone and an outline where they are', () => {
  const meets = (shape, from, way) => {
    const { batches: [{ form, numbers, footprints }] } = packed(partsOf([shape], 0, 0, 2)), rows = [...CIRCLES, ...footprints];
    return hit(form, numbers, 0, FORMS[form].corners ? rows[numbers[12]] : undefined, from, way);
  };
  // All stand on land that is 2 m high.
  close(meets(solid(0, [0, 1, 0, 2, 2, 2]), [0, 3, 10], [0, 0, -1]), 9);
  close(meets(solid(0, [0, 1, 0, 2, 2, 2]), [0, 10, 0], [0, -1, 0]), 6);
  assert.equal(meets(solid(0, [0, 1, 0, 2, 2, 2]), [1.1, 3, 10], [0, 0, -1]), undefined);
  assert.equal(meets(solid(0, [0, 1, 0, 2, 2, 2]), [0, 3, 10], [0, 0, 1]), undefined);
  assert.equal(meets(solid(0, [0, 1, 0, 2, 2, 2]), [0, 3, 0], [0, 0, 1]), 0);
  close(meets(solid(3, [0, 1, 0, 1, 1, 1]), [0, 3, 10], [0, 0, -1]), 9);
  close(meets(solid(2, [0, 0, 0, 0, 4, 0, 2, 2]), [0, 4, 10], [0, 0, -1]), 8);
  close(meets(solid(2, [0, 0, 0, 0, 4, 0, 2, 2]), [0, 10, 0], [0, -1, 0]), 4);
  // Half way up a cone is half as wide.
  close(meets(solid(2, [0, 0, 0, 0, 4, 0, 2, 0]), [0, 4, 10], [0, 0, -1]), 9);
  const corner = [0, 4, -2, -2, 2, -2, 2, 0, 0, 0, 0, 2, -2, 2];
  close(meets(solid(4, [0, 4, -2, -2, 2, -2, 2, 2, -2, 2]), [0, 4, 10], [0, 0, -1]), 8);
  assert.ok(meets(solid(4, corner), [-1, 4, 10], [0, 0, -1]) > 0);
});

test('open rooms are bars that are drawn by themselves, and are seen from as far', () => {
  const values = [0, 14, 0, 16, 28, 16], [rooms, wall] = partsOf([solid(0, values, 5), solid(0, values, 0)], 0, 0, 0);
  assert.deepEqual([rooms.form, wall.form], [ROOMS, 0]);
  assert.equal(rooms.far, wall.far);
  const { batches } = packed([rooms, wall]);
  assert.deepEqual(batches.map(({ form }) => form), [0, ROOMS]);
  // What of them is the thinnest side leaves the finish as it is.
  assert.equal(batches[1].numbers[9] % 8, 5);
  close(hit(ROOMS, batches[1].numbers, 0, undefined, [0, 3, 20], [0, 0, -1]), 12);
});

test('footprints go along with the parts that have them, each once', () => {
  const outline = [0, 4, -2, -2, 2, -2, 2, 2, -2, 2], other = [0, 4, -3, -2, 1, -2, 2, 3];
  const { batches } = packed(partsOf([solid(4, outline), solid(4, [4, 8, ...outline.slice(2)]), solid(4, other), solid(2, [0, 0, 0, 0, 4, 0, 2, 1])], 0, 0, 0));
  const [post, drum] = [1, 2].map((form) => batches.find((batch) => batch.form === form));
  assert.equal(post.footprints.length, 2);
  assert.equal(post.footprints[0].length, ROW);
  assert.deepEqual([...new Set([0, 1, 2].map((n) => post.numbers[n * 16 + 12]))].sort(), [2, 3]);
  assert.deepEqual([drum.footprints.length, drum.numbers[12], drum.numbers[14]], [0, 0, 0.5]);
});

test('what is said of a block is of its newest drawing, and what it had before stays until that is known', async () => {
  const said = [], work = buildings((message) => said.push(message), Promise.resolve());
  const take = () => { work.hand(); return said.splice(0); };
  const block = (version, raw, more = {}) => ({ say: 'block', id: 'a', version, x: 10, z: 10, size: [12, 14, 12], stands: 0, drawing: { raw }, ...more });
  await work.hear(block(1, rawOf([BODY, SILL])));
  let [first, square, ...rest] = take();
  assert.deepEqual([first.say, first.version, rest.length], ['block', 1, 0]);
  assert.deepEqual([square.say, square.key, square.holds], ['square', first.squares[0], [['a', 1]]]);
  assert.equal(square.parts.batches[0].fars.length, 1);
  assert.deepEqual(take(), []);
  await work.hear({ say: 'near', id: 'a' });
  const [near] = take();
  assert.deepEqual([near.say, near.version, near.shapes, near.bulk.length], ['near', 1, 2, 2]);
  assert.equal(near.storeys.reduce((sum, { batches }) => sum + batches.reduce((all, { fars }) => all + fars.length, 0), 0), 1);
  // While the next one is read the first is still there.
  const second = work.hear(block(2, rawOf([BODY, [0, 13, 0, 8, 2, 8]])));
  assert.deepEqual(take(), []);
  await second;
  // A square that it is no longer on is empty, and it may be on two: one for what is seen the farthest, and one for the rest.
  const [now, ...squares] = take();
  assert.equal(now.version, 2);
  for (const { holds } of squares) assert.deepEqual(holds, [['a', 2]]);
  assert.deepEqual([squares.length, squares.reduce((sum, { parts }) => sum + parts.batches[0].fars.length, 0)], [2, 2]);
  // One that nobody can read is told of, and nothing is left of the block.
  await work.hear(block(3, new Uint8Array(17)));
  const [bad, ...none] = take();
  assert.deepEqual([bad.say, bad.version, none.length], ['bad', 3, 2]);
  assert.ok(none.every(({ parts, holds }) => !parts && !holds.length));
  await work.hear(block(4, rawOf([BODY])));
  take();
  work.hear({ say: 'gone', id: 'a' });
  const [gone] = take();
  assert.deepEqual([gone.say, gone.parts], ['square', undefined]);
});

/** A page with nothing but its buildings, whose worker does its work when `turn` is called, and a network that says what a test has it say. */
function page() {
  const events = new EventEmitter(), asked = [], hanging = new Set(), view = new THREE.PerspectiveCamera(60, 1, 0.05, 8000);
  view.position.set(0, 1.7, 30);
  const network = { identity: 'viewer', watched: 0, on(name, hears) { events.on(name, hears); return () => events.off(name, hears); }, emit: events.emit.bind(events), watchBlocks(metres) { this.watched = metres; }, requestExterior: (...what) => asked.push(what) };
  const stage = { heaven: { sky: unpainted(), ranges: new Ranges() }, light: new StreetLight(), haze: new Haze(), keep() {}, add: (one) => hanging.add(one), remove: (one) => hanging.delete(one) };
  const walls = { blocks: [], near(blocks) { this.blocks = blocks; } };
  const world = { stage, network, paint: { light: false, walls }, graphics: { view, streetDistance: 350 } };
  let work, doing = [];
  globalThis.Worker = class {
    constructor() { work = buildings((data) => this.onmessage({ data }), Promise.resolve()); }
    postMessage(message) { doing.push(work.hear(message)); }
    terminate() {}
  };
  const all = (world.buildings = new ClientBuildings(world));
  all.init({});
  all.start();
  network.emit('ready');
  const turn = async (times = 6) => {
    for (let i = 0; i < times; i++) {
      view.updateMatrixWorld();
      all.prepare(view, 0.3);
      all.draw(view, 900, 0.3);
      // The store and the opening of a file take a moment of their own.
      await new Promise((done) => setTimeout(done, 4));
      await Promise.all(doing.splice(0));
      work.hand();
    }
  };
  return { all, network, asked, hanging, view, turn, walls };
}
const BOUNDS = Int32Array.of(-6, -6, 12, 12, 14), SITE = { min: { x: -6, z: -6 }, size: { x: 12, y: 14, z: 12 } };
const hash = (n) => n.toString(16).padStart(2, '0').repeat(32);

test('a block is drawn from its file, its own program and its preview, whichever is known best', async () => {
  const { all, network, asked, hanging, turn, view } = page();
  assert.ok(network.watched > 1000);
  const { exterior } = await compressExterior(rawOf([BODY, SILL]));
  network.emit('farBlock', BOUNDS, hash(1), exterior.length, new Uint8Array());
  assert.equal(all.at(SITE), undefined);
  await turn();
  assert.deepEqual(asked, [[-6, -6, hash(1), false]]);
  network.emit('exterior', BOUNDS, hash(1), exterior);
  await turn();
  assert.equal(all.at(SITE).bulk.length, 2);
  assert.equal(all.at({ ...SITE, size: { x: 12, y: 15, z: 12 } }), undefined);
  assert.equal(all.stats.parts, 4, 'two parts, and each once more in the ground');
  // What nobody can see is not drawn.
  view.lookAt(0, 1.7, 60);
  await turn(1);
  assert.equal(all.stats.parts, 0);
  view.lookAt(0, 1.7, 0);
  const before = all.at(SITE).bulk;
  all.visited(SITE, rawOf([BODY, SILL, [0, 3, -5.2, 1, 0.1, 0.2]]));
  assert.equal(all.at(SITE).bulk, before, 'the one before stays until the next is there');
  await turn();
  assert.equal(all.at(SITE).bulk.length, 3);
  all.left(SITE);
  await turn();
  assert.equal(all.at(SITE).bulk.length, 2);
  // Its host has no drawing any more, and only a preview.
  network.emit('farBlock', BOUNDS, '', 0, Uint8Array.of(0, 128, 255, 63, 0, 255));
  await turn();
  assert.equal(all.at(SITE).bulk.length, 1);
  network.emit('farBlock', BOUNDS, '', 0, new Uint8Array());
  assert.equal(all.at(SITE), undefined);
  await turn();
  assert.deepEqual([hanging.size, all.known.blocks, asked.length], [0, 0, 1]);
});

test('the fine parts of a block come as somebody nears it and go again', async () => {
  const { all, network, view, turn } = page();
  view.position.z = NEAR + 200;
  network.emit('farBlock', BOUNDS, hash(1), 1, new Uint8Array());
  network.emit('exterior', BOUNDS, hash(1), (await compressExterior(rawOf([BODY, SILL]))).exterior);
  await turn();
  assert.ok(all.at(SITE));
  assert.equal(all.stats.near, 0);
  const far = all.stats.parts;
  assert.ok(far > 0);
  view.position.z = 30;
  await turn();
  assert.equal(all.stats.near, 1);
  assert.ok(all.at(SITE).bulk);
  assert.ok(all.stats.parts > far);
  view.position.z = NEAR + 200;
  await turn();
  assert.deepEqual([all.stats.near, all.stats.parts, all.at(SITE).bulk], [0, far, undefined]);
});

test('a ray meets a building as it is drawn, and no more parts are drawn than the budget has', async () => {
  const { all, network, turn } = page();
  network.emit('farBlock', BOUNDS, hash(1), 1, new Uint8Array());
  network.emit('exterior', BOUNDS, hash(1), (await compressExterior(rawOf([BODY, ...Array.from({ length: 200 }, (_, i) => [0, 1 + i / 20, 5.1, 4, 0.02, 0.1])]))).exterior);
  await turn();
  const met = all.raycast(new THREE.Ray(new THREE.Vector3(4, 1.7, 30), new THREE.Vector3(0, 0, -1)));
  close(met.distance, 25);
  assert.deepEqual(met.point.toArray().map((n) => Math.round(n * 10) / 10), [4, 1.7, 5]);
  assert.equal(all.raycast(new THREE.Ray(new THREE.Vector3(4, 1.7, 30), new THREE.Vector3(0, 0, -1)), 0, 20), undefined);
  assert.ok(all.stats.parts > 100);
  all.budget = 50;
  await turn(2);
  assert.ok(all.stats.parts <= 50 && all.stats.parts > 0);
});

test('the block distance brings detail nearer or takes it farther off, and never takes a building out of the skyline', async () => {
  for (const detail of [50 / NEAR, 0.5, 1, 1000 / NEAR]) {
    let before = -1;
    for (let far = 1; far < 20_000; far *= 1.07) {
      const drawn = drawnFrom(far, detail);
      assert.ok(drawn > before, `${far} at ${detail}`);
      close(seenFrom(drawn, detail) / far, 1);
      // As the shader has it.
      close(drawn / Math.max(far * detail, Math.min(far, (far - MIDDLE) * steep(detail) + MIDDLE)), 1);
      before = drawn;
      if (far >= MIDDLE) assert.ok(drawn >= far * 0.999);
    }
    close(drawnFrom(NEAR, detail), NEAR * detail);
  }
  const { all, network, view, turn } = page();
  network.emit('farBlock', BOUNDS, hash(1), 1, new Uint8Array());
  network.emit('exterior', BOUNDS, hash(1), (await compressExterior(rawOf([BODY, SILL]))).exterior);
  view.position.z = 100;
  await turn();
  assert.equal(all.stats.near, 1);
  all.see(50);
  await turn();
  const body = all.stats.parts;
  assert.deepEqual([all.distance, all.stats.near, body > 0], [50, 1, true]);
  view.position.z = NEAR;
  await turn();
  assert.deepEqual([all.stats.near, all.stats.parts], [0, body]);
  all.see(400);
  await turn();
  assert.equal(all.stats.near, 1);
  assert.deepEqual([null, 10, 5000, NaN].map((metres) => { all.see(metres); return all.distance; }), [NEAR, 50, 1000, NEAR]);
});

test('drawings come nearest first, late ones count, and a node that sends one at a time is asked for fewer', async (t) => {
  const later = setTimeout, events = new EventEmitter(), asked = [], came = [];
  const network = { identity: 'viewer', on: (name, hears) => events.on(name, hears), requestExterior: (x, _, name, retry) => asked.push([x, name, retry]) };
  const drawings = new Drawings(network, (id, name) => came.push([id, name]));
  const turns = async (now) => { for (let i = 0; i < 2; i++) { await new Promise((done) => later(done, 10)); drawings.next({ x: 0, z: 0 }, now); } await new Promise((done) => later(done, 10)); };
  events.emit('ready');
  for (let i = 40; i > 0; i--) drawings.want({ id: `${i}`, corner: { x: i * 10, z: 0 }, x: i * 10, z: 0, large: 10, hash: hash(i) });
  t.mock.timers.enable({ apis: ['setTimeout'] });
  await turns(performance.now());
  assert.deepEqual(asked.map(([x]) => x), Array.from({ length: 24 }, (_, i) => (i + 1) * 10));
  events.emit('exterior', [10, 0], hash(1), new Uint8Array(3));
  events.emit('exterior', [20, 0], hash(9), new Uint8Array(3));
  await turns(performance.now());
  assert.deepEqual(came, [['1', hash(1)]]);
  assert.equal(asked.length, 25);
  asked.length = 0;
  t.mock.timers.tick(12_000);
  await turns(performance.now() + 60_000);
  assert.equal(asked.length, 1);
  // One that comes after its wait is over is taken as it comes.
  events.emit('exterior', [50, 0], hash(5), new Uint8Array(3));
  t.mock.timers.tick(12_000);
  await turns(performance.now() + 120_000);
  assert.deepEqual(came.at(-1), ['5', hash(5)]);
  assert.equal(drawings.stats.fetched, 2);
  drawings.drop('3');
  events.emit('exterior', [30, 0], hash(3), new Uint8Array(3));
  await turns(performance.now() + 180_000);
  assert.ok(!came.some(([id]) => id === '3'));
});
