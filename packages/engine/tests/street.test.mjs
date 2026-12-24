// The street's mirror and its lamps: what is drawn twice in one geometry, what is written to the GPU, and where lamps
// stand. Run it with `node --test 'packages/engine/tests/*.test.mjs'`.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as T from 'three/webgpu';
import './resolve-ts.mjs';

const { reflected } = await import('../extras/block/ClientShapeGeometry.ts');
const { StageGeometry } = await import('../extras/block/ClientStageGeometry.ts');
const { createLamps, lampsAround } = await import('../extras/world/lamps.ts');
const { ClientGraphics } = await import('../systems/ClientGraphics.ts');
const { REACH, RINGS, TILE } = await import('../extras/light/lightGrid.ts');
const { StreetLight } = await import('../extras/light/StreetLight.ts');
const { Haze } = await import('../extras/light/Haze.ts');
const { Ranges } = await import('../extras/world/skyTexture.ts');
const { createGround } = await import('../extras/world/ground.ts');
const { raiseCountry } = await import('../extras/world/land.ts');
const { land } = await import('../extras/world/relief.ts');

const pairs = (list) => list.flatMap((v, i) => (i % 2 ? [] : [[v, list[i + 1]]]));

test('a shape is drawn with its reflection, whose triangles face outwards once turned over', () => {
  for (const template of [new T.BoxGeometry(), new T.CylinderGeometry(1, .5, 1, 8), new T.BoxGeometry().toNonIndexed()]) {
    const { attributes: { position, normal, side }, index } = reflected(template);
    const corners = template.index?.count ?? template.attributes.position.count;
    assert.equal(index.count, 2 * corners);
    const at = (i) => new T.Vector3().fromBufferAttribute(position, i).multiply(new T.Vector3(1, side.getX(i), 1));
    for (let i = 0; i < index.count; i += 3) {
      const [a, b, c] = [0, 1, 2].map((k) => index.getX(i + k));
      const below = i >= corners;
      for (const k of [a, b, c]) assert.equal(side.getX(k), below ? -1 : 1);
      const face = at(b).sub(at(a)).cross(at(c).sub(at(a)));
      const out = new T.Vector3().fromBufferAttribute(normal, a).multiply(new T.Vector3(1, side.getX(a), 1));
      if (face.length() > 1e-6) assert.ok(face.dot(out) > 0, `triangle ${i / 3} faces inwards`);
    }
  }
});

const count = (mesh) => mesh.geometry.instanceCount;
/** What is written of the instances: of each, the rows of its matrix first. */
const written = (mesh) => mesh.geometry.attributes.rowX.data;

function street() {
  const meshes = new Set();
  const geometry = new StageGeometry({ add: (o) => meshes.add(o), remove: (o) => meshes.delete(o) }, new T.MeshBasicMaterial());
  const view = new T.PerspectiveCamera(60, 1, .05, 2000);
  view.position.y = 2;
  const put = (x, y, z) => geometry.instance(`${x},${y},${z}`, 0, { kind: 0, finish: 0, colour: 0, values: [0, 0, 0, 1, 1, 1] },
    new T.Vector3(x, y, z), new T.Box3(new T.Vector3(-500, 0, -500), new T.Vector3(500, 100, 500)), true, { start: 0, end: 1 });
  const look = (pitch, yaw = 0, height = 2) => {
    view.position.y = height;
    view.rotation.set(pitch, yaw, 0, 'YXZ');
    view.updateMatrixWorld();
    geometry.update(view, false);
    const drawn = [...meshes].filter(({ visible }) => visible);
    assert.ok(drawn.length <= 1);
    return drawn[0];
  };
  return { geometry, put, look };
}

test('looking down, what the ground mirrors from above the picture is drawn, and only while it mirrors', () => {
  const { geometry, put, look } = street();
  put(0, 1, -20);
  put(0, 20, -20);
  assert.equal(count(look(-.5)), 2, 'the high one shows in the ground alone');
  put(0, 80, -80);
  assert.equal(count(look(-.5)), 3);
  put(0, 95, -95);
  assert.equal(count(look(-.5)), 3, 'too far off for the ground to mirror');
  geometry.mirrors = false;
  const mesh = look(-.5);
  assert.equal(count(mesh), 1);
  assert.equal(mesh.geometry.drawRange.count, mesh.geometry.index.count / 2);
  geometry.mirrors = true;
  const mirrored = look(-.5);
  assert.equal(count(mirrored), 3);
  assert.equal(mirrored.geometry.drawRange.count, Infinity);
});

test('from high up the ground mirrors nothing, and the reflections are not drawn', () => {
  const { put, look } = street();
  put(0, 1, -20);
  const half = ({ geometry }) => geometry.drawRange.count === geometry.index.count / 2;
  assert.ok(!half(look(-.5)));
  assert.ok(!half(look(-1.2, 0, 60)));
  assert.ok(half(look(-1.3, 0, 95)));
  assert.ok(!half(look(-.5)));
});

test('the camera alone writes nothing anew while the same instances are in view', () => {
  const { put, look } = street();
  const handle = put(0, 1, -20);
  put(60, 1, 0);
  const { version } = written(look(0));
  assert.equal(written(look(.01)).version, version);
  handle.move(new T.Vector3(1, 1, -20), new T.Box3(new T.Vector3(-500, 0, -500), new T.Vector3(500, 100, 500)));
  const moved = written(look(.01));
  assert.ok(moved.version > version);
  assert.equal(moved.array[3], 1);
  // Another one in the same place of the buffer.
  const other = written(look(0, -Math.PI / 2));
  assert.equal(other.array[3], 60);
});

test('lamps stand on both curbs every 32 m, off the crossings, and by the margin of an area', () => {
  const open = pairs(lampsAround(0, 0, [], 60));
  assert.deepEqual(open.filter(([x, z]) => Math.abs(x) === 9).map(String).sort(), ['-9,-32', '-9,32', '9,-32', '9,32']);
  assert.equal(open.length, 8);
  assert.equal(new Set(open.map(String)).size, open.length);
  assert.ok(pairs(lampsAround(1000, -700, [], 240)).every(([x, z]) => Math.hypot(x - 1000, z + 700) <= 240));
  // And none where the avenue has ended that they would stand at.
  const some = pairs(lampsAround(0, 0, [], 60, (alongZ, line, along) => Number(alongZ && line === 0 && along > 0)));
  assert.deepEqual(some.map(String).sort(), ['-9,32', '9,32']);
});

test('the lamps that are told around the camera are all that shine on the light of the street', () => {
  const lamps = createLamps();
  lamps.follow(300, -500, []);
  // As far as the camera goes before they are picked anew, and the widest box in the worst place about it.
  const [x, z] = [300 + 22, -500 + 22], { cell } = RINGS.at(-1), out = (new StreetLight().tiles / 2 + 0.5) * cell * TILE + REACH;
  const told = new Set(pairs(lamps.places()).map(String));
  const count = pairs(lampsAround(x, z, [], 2000)).filter(([px, pz]) => Math.max(Math.abs(px - x), Math.abs(pz - z)) <= out);
  assert.ok(count.length > 400);
  assert.ok(count.every((place) => told.has(String(place))));
});

test('the lamps are picked anew only when the camera has gone some way or the mirror changes', () => {
  const lamps = createLamps(), none = [];
  lamps.follow(0, 0, none);
  const { place } = lamps.mesh.geometry.attributes, { version } = place, count = lamps.mesh.geometry.instanceCount;
  assert.ok(count > 40 && count < 256, `${count} lamps`);
  lamps.follow(10, 10, none);
  assert.equal(place.version, version);
  lamps.follow(40, 0, none);
  assert.ok(place.version > version);
  lamps.mirrors = false;
  lamps.follow(40, 0, none);
  assert.ok(lamps.mesh.geometry.instanceCount < count / 2);
  assert.equal(lamps.mesh.geometry.drawRange.count, lamps.mesh.geometry.index.count / 2);
});

test('buildings are mirrored by themselves with WebGPU and a mouse alone, and as the graphics quality says', () => {
  const was = globalThis.matchMedia;
  try {
    for (const [backend, touch, auto] of [['webgpu', false, true], ['webgpu', true, false], ['webgl2', false, false]]) {
      globalThis.matchMedia = () => ({ matches: touch });
      const graphics = new ClientGraphics({});
      graphics.backend = backend;
      assert.equal(graphics.mirrors, auto, `${backend} ${touch}`);
      graphics.setQuality('high');
      assert.equal(graphics.mirrors, true);
      graphics.setQuality('low');
      assert.equal(graphics.mirrors, false);
    }
  } finally {
    globalThis.matchMedia = was;
  }
});

/** What the ground is laid of: what is near and mirrors, what of that is in the city, and what is far off, each drawn in one call. */
const partsOf = ({ mesh }) => [...new Set([mesh, ...mesh.children].map(({ geometry }) => geometry))];

test('the ground is laid wherever one looks, once, and stays as it is while one hardly moves', () => {
  land.become(raiseCountry());
  const still = new T.Texture(), ground = createGround(still, new Ranges(), new StreetLight(), new Haze()), view = new T.PerspectiveCamera(70, 16 / 9, 0.05, 10_000);
  const parts = partsOf(ground);
  let dice = 7, met = 0, most = 0;
  const random = () => (dice = Math.imul(dice, 48271) >>> 0) / 2 ** 32, laid = () => parts.reduce((sum, { attributes: { piece } }) => sum + piece.version + piece.count * 1000, 0);
  for (const [x, up, z] of [[0, 1.7, 0], [700, 1.7, 460], [600, 78, 300], [-2700, 1.7, -640], [-3300, 30, -600], [-1700, 600, -300]]) for (let n = 0; n < 8; n++) {
    // Large pages and small ones, for which it is cut wider far off.
    const height = n % 2 ? 2160 : 900;
    view.position.set(x, up, z);
    view.rotation.set((random() - 0.6) * 0.9, n * 0.8, 0, 'YXZ');
    view.updateMatrixWorld();
    do land.follow(view.position, () => [], [], 0.1); while (!land.settled);
    ground.under(view, height);
    const version = laid();
    // Somebody goes on a little and turns a little.
    view.position.x += 1;
    view.position.z -= 1;
    view.rotation.y += 0.02;
    view.rotation.x -= 0.02;
    view.updateMatrixWorld();
    ground.under(view, height);
    assert.equal(laid(), version, 'it is laid anew at once');
    const pieces = parts.flatMap(({ attributes, instanceCount }) => [...attributes.piece.array.subarray(0, instanceCount * 4)]), { x: mx, z: mz } = ground.mesh.position;
    most = Math.max(most, pieces.length / 4);
    for (let ray = 0; ray < 60; ray++) {
      const way = new T.Vector3(random() * 1.98 - 0.99, random() * 1.98 - 0.99, 0.5).unproject(view).sub(view.position).normalize(), at = new T.Vector3();
      let far = 0.5;
      while (far < 7500 && at.copy(view.position).addScaledVector(way, far).y > land.rise(at.x, at.z)) far += Math.max(0.2, far * 0.004);
      if (far >= 7500) continue;
      met++;
      let over = 0;
      for (let i = 0; i < pieces.length; i += 4) over += Number(at.x - mx >= pieces[i] && at.x - mx < pieces[i] + pieces[i + 2] * 16 && at.z - mz >= pieces[i + 1] && at.z - mz < pieces[i + 1] + pieces[i + 2] * 16);
      assert.equal(over, 1, `${over} pieces at ${at.x}, ${at.z}, seen from ${view.position.toArray()}`);
    }
    view.position.x += 3;
    view.updateMatrixWorld();
    ground.under(view, height);
    assert.ok(laid() > version, 'it does not go along');
  }
  assert.ok(met > 1000 && most < 700, `${met} looks, ${most} pieces`);
});

test('a photo from elsewhere has all the ground that it shows, and the page then has its own again', () => {
  land.become(raiseCountry());
  const ground = createGround(new T.Texture(), new Ranges(), new StreetLight(), new Haze()), view = new T.PerspectiveCamera(60, 16 / 9, 0.05, 10_000), photo = new T.PerspectiveCamera(60, 4 / 3, 0.45, 10_000), parts = partsOf(ground);
  const pieces = () => parts.map(({ attributes: { piece: { array } }, instanceCount }) => [...array.subarray(0, instanceCount * 4)]);
  let met = 0, behind = 0;
  // In a valley, where nearer land hides much of what is seen from high above it.
  for (const [x, z] of [[3190, -650], [3440, 1900], [-3776, 1170]]) for (let n = 0; n < 4; n++) {
    view.position.set(x, 1.7, z);
    view.rotation.set(0, n * 1.57, 0, 'YXZ');
    view.updateMatrixWorld();
    do { land.follow(view.position, () => [], [], 0.1); ground.under(view, 1080); } while (!land.settled);
    view.position.x += 4;
    view.updateMatrixWorld();
    ground.under(view, 1080);
    const own = pieces();
    photo.position.set(x - 100, land.rise(x - 100, z + 15) + 150, z + 15);
    photo.rotation.set(-0.2, n * 1.57 + 2, 0, 'YXZ');
    photo.updateMatrixWorld();
    ground.under(photo, 384, true);
    const laid = pieces().flat(), { x: mx, z: mz } = ground.mesh.position;
    const over = (all, at) => { let count = 0; for (let i = 0; i < all.length; i += 4) count += Number(at.x - mx >= all[i] && at.x - mx < all[i] + all[i + 2] * 16 && at.z - mz >= all[i + 1] && at.z - mz < all[i + 1] + all[i + 2] * 16); return count; };
    for (let i = 0; i < 12; i++) for (let k = 0; k < 9; k++) {
      const way = new T.Vector3(i / 6 - 0.92, k / 4.5 - 0.9, 0.5).unproject(photo).sub(photo.position).normalize(), at = new T.Vector3();
      let far = 0.5;
      while (far < 7000 && at.copy(photo.position).addScaledVector(way, far).y > land.rise(at.x, at.z)) far += Math.max(0.2, far * 0.004);
      if (far >= 7000) continue;
      met++;
      assert.equal(over(laid, at), 1, `${at.x}, ${at.z}`);
      behind += Number(!over(own.flat(), at));
    }
    ground.under(view, 1080);
    assert.deepEqual(pieces(), own);
  }
  assert.ok(met > 400 && behind > 100, `${met} places, ${behind} that the page has no ground at`);
});

test('the land far off is cut the wider the fewer pixels the page has, and near by as ever', () => {
  land.become(raiseCountry());
  const ground = createGround(new T.Texture(), new Ranges(), new StreetLight(), new Haze()), view = new T.PerspectiveCamera(70, 16 / 9, 0.05, 10_000), parts = partsOf(ground);
  for (const [x, up, z] of [[0, 1.7, 0], [600, 78, 300], [-3300, 30, -600]]) {
    view.position.set(x, up, z);
    view.updateMatrixWorld();
    do land.follow(view.position, () => [], [], 0.1); while (!land.settled);
    const [large, small, tiny, again] = [2160, 1000, 300, 2160].map((height) => {
      ground.under(view, height);
      const meshes = parts.flatMap(({ attributes: { piece: { array } }, instanceCount }) => Array.from({ length: instanceCount }, (_, i) => array[i * 4 + 2]));
      return { all: meshes.length, fine: meshes.filter((mesh) => mesh < 8).length };
    });
    assert.ok(small.all < large.all * 0.85, `${small.all} of ${large.all} pieces`);
    assert.equal(small.fine, large.fine);
    // No wider than that, however small the page is.
    assert.deepEqual([tiny, again], [small, large]);
  }
});

test('the city is laid of a few wide pieces, and wherever one is said to be level the land is', () => {
  land.become(raiseCountry());
  const ground = createGround(new T.Texture(), new Ranges(), new StreetLight(), new Haze()), view = new T.PerspectiveCamera(70, 16 / 9, 0.05, 10_000), parts = partsOf(ground);
  const one = { min: { x: 560, z: 300 }, size: { x: 90, z: 90 } }, sites = new Map([['wide', one]]);
  let level = 0, most = 0;
  for (const [x, up, z] of [[0, 1.7, 0], [-200, 1.7, 230], [40, 70, 90], [600, 1.7, 280], [-900, 300, -200], [2400, 1.7, 0]]) for (let n = 0; n < 6; n++) {
    view.position.set(x, up, z);
    view.rotation.set(-0.1, n, 0, 'YXZ');
    view.updateMatrixWorld();
    do land.follow(view.position, () => sites, [], 0.1); while (!land.settled);
    ground.under(view, 2160);
    const { x: mx, z: mz } = ground.mesh.position;
    for (const { attributes: { piece: { array } }, instanceCount } of parts) for (let i = 0; i < instanceCount * 4; i += 4) {
      if (!array[i + 3]) continue;
      level++;
      const [a, b, side] = [array[i] + mx, array[i + 1] + mz, array[i + 2] * 16];
      for (let j = 0; j <= 16; j++) for (let k = 0; k <= 16; k++) assert.ok(Math.abs(land.at(a + side * j / 16, b + side * k / 16)) < 0.002, `${a}, ${b}, ${side} m`);
    }
    // Who stands in the middle of the city has hardly anything but it nearby.
    if (n && !x) most = Math.max(most, parts[0].instanceCount + parts[1].instanceCount);
    // As long as one is in or over it the city is drawn by itself and first, and it is before all that is around it. From elsewhere a hill may be before it.
    const inside = Math.max(Math.abs(x), Math.abs(z)) < 256;
    assert.equal(parts[1].instanceCount > 0, inside, `${x}, ${z}`);
    if (inside) assert.ok([...parts[0].attributes.piece.array.subarray(0, parts[0].instanceCount * 4)].every((is, i) => i % 4 !== 3 || !is), 'some of the city is with the hills');
  }
  const [stone, town] = [ground.mesh, ground.mesh.children.find(({ geometry }) => geometry === parts[1])], order = () => [town.children[0], ground.mesh.children[0], town, stone].map(({ renderOrder }) => renderOrder);
  assert.deepEqual(order(), order().toSorted((a, b) => a - b));
  ground.mirrors = false;
  assert.ok(town.renderOrder < stone.renderOrder && !town.children[0].visible && !ground.mesh.children[0].visible);
  assert.ok(level > 40 && most < 40, `${level} level, ${most} pieces around the middle`);
});
