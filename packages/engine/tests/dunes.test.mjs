// The land around the street: that the mountains stand on the horizon without a gap, that the dunes of glass keep off what is
// claimed and off the avenues, meet each other and are the same for everybody, and what the page does for them from frame to frame. Run
// it with `node --test 'packages/engine/tests/*.test.mjs'`.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as T from 'three/webgpu';
import './resolve-ts.mjs';

const { bakeLand } = await import('../extras/world/land.ts');
const { HORIZON } = await import('../extras/world/sky.ts');
const { bakeWet } = await import('../extras/world/wet.ts');
const { CLEAR, CURB_CLEAR, DATA, DUNES_REACH, Dunes, EASES, FIRST, RISES, SLAB, SLABS, SQUARE, TALL, dunesIn } = await import('../extras/world/dunes.ts');
const { ClientDunes } = await import('../systems/ClientDunes.ts');
const { StreetLight } = await import('../extras/light/StreetLight.ts');
const { Haze } = await import('../extras/light/Haze.ts');

const water = bakeWet();
/** Every slab in a list: its lowest corner, which way it is cut, the heights of its corners and the light in its edges. */
const slabsOf = (list) => Array.from({ length: list.length / DATA }, (_, i) => {
  const [x, z, cut, , a, b, c, d, ...lit] = list.slice(i * DATA, (i + 1) * DATA);
  return { x, z, falls: cut >= 1, across: (cut % 1) * 2, corners: [[x, z, a], [x + SLAB, z, b], [x, z + SLAB, c], [x + SLAB, z + SLAB, d]], lit };
});
/** All slabs of the squares from one number to another, both ways. */
const land = (from, to, claimed = [], areas = []) => {
  const all = [];
  for (let z = from; z < to; z++) for (let x = from; x < to; x++) all.push(...slabsOf(dunesIn(x, z, water, claimed, areas)));
  return all;
};
/** How high every corner stands. */
const heights = (slabs) => new Map(slabs.flatMap(({ corners }) => corners.map(([x, z, tall]) => [`${x},${z}`, tall])));

test('the mountains rise out of the haze all around, and none is cut off', () => {
  const { width, height, pixels } = bakeLand(300, 0.2, HORIZON), tops = [];
  assert.equal(width, Math.round(2 * Math.PI * 300));
  for (let i = 0; i < width; i++) {
    const hides = (y) => pixels[(i * height + y) * 4 + 3];
    let top = 0;
    while (top < height && hides(top) >= 250) top++;
    // Over a ridge there is its lit edge and then sky.
    for (let y = top + 4; y < height; y++) assert.ok(hides(y) === 0, `sky below land at ${i}, ${y}`);
    tops.push(top / 300);
  }
  const highest = Math.max(...tops);
  assert.ok(highest > 0.09 && highest < 0.19, `${highest}`);
  assert.ok(tops.filter((n) => n > 0.01).length > width * 0.85, `${tops.filter((n) => n > 0.01).length / width}`);
  assert.ok(Buffer.from(pixels.buffer).equals(Buffer.from(bakeLand(300, 0.2, HORIZON).pixels.buffer)), 'everybody sees the same');
});

test('the rivers in the mountains shine, and what is between them is dark', () => {
  const { pixels } = bakeLand(1003, 0.2, HORIZON);
  let land = 0, bright = 0, dark = 0;
  for (let i = 0; i < pixels.length; i += 4) {
    if (pixels[i + 3] < 250) continue;
    land++;
    if (pixels[i + 2] > 130 && pixels[i + 2] > pixels[i] * 1.4) bright++;
    if (pixels[i + 2] < 70) dark++;
  }
  assert.ok(bright > land * 0.001 && bright < land * 0.05, `${bright / land}`);
  assert.ok(dark > land * 0.5, `${dark / land}`);
});

test('the slabs lie on the grid of the ground, off the avenues, meet at their corners, and are the same for everybody', () => {
  const all = land(-8, 8), known = new Map();
  assert.ok(all.length > 800, `${all.length}`);
  for (const { x, z, corners } of all) {
    assert.ok((x - FIRST) % SLAB === 0 && (z - FIRST) % SLAB === 0);
    assert.ok(corners.some(([, , tall]) => tall > 0), 'a slab that lies flat is the ground\'s');
    for (const [cx, cz, tall] of corners) {
      assert.ok(tall >= 0 && tall <= TALL);
      const name = `${cx},${cz}`;
      assert.ok(!known.has(name) || known.get(name) === tall, `a gap at ${name}`);
      known.set(name, tall);
      // The districts are 256 m wide, and the curb is 9 m from the middle of an avenue.
      const off = (n) => Math.min(((n % 256) + 256) % 256, 256 - ((n % 256) + 256) % 256);
      if (tall) assert.ok(Math.min(off(cx), off(cz)) > 9 + CURB_CLEAR, `on the avenue at ${name}`);
    }
  }
  const x = (all[0].x - FIRST) / SQUARE, z = (all[0].z - FIRST) / SQUARE, one = dunesIn(Math.floor(x), Math.floor(z), water, []);
  assert.ok(one.length && one.length / DATA <= SLABS ** 2);
  assert.deepEqual(dunesIn(Math.floor(x), Math.floor(z), water, [[5000, 5000, 10, 10]]), one);
});

test('the light runs from each corner to the lowest beside it, and both slabs on an edge have the same', () => {
  const all = land(-8, 8), stands = heights(all), edges = new Map();
  let lit = 0;
  for (const { corners: [a, b, c, d], falls, across, lit: [ab, cd, ac, bd] } of all) {
    for (const [p, q, light] of [[a, b, ab], [c, d, cd], [a, c, ac], [b, d, bd], falls ? [a, d, across] : [b, c, across]]) {
      const name = `${p} ${q}`;
      assert.ok(!edges.has(name) || edges.get(name) === light, name);
      edges.set(name, light);
      if (!light) continue;
      lit++;
      const [high, low] = p[2] > q[2] ? [p, q] : [q, p];
      assert.ok(high[2] > low[2]);
      const drop = (to) => (high[2] - (stands.get(`${to[0]},${to[1]}`) ?? high[2])) / Math.hypot(high[0] - to[0], high[1] - to[1]);
      for (const x of [-SLAB, 0, SLAB]) for (const z of [-SLAB, 0, SLAB]) if (x || z) assert.ok(drop([high[0] + x, high[1] + z]) <= drop(low) + 1e-6);
    }
  }
  assert.ok(lit > all.length * 0.5, `${lit}`);
});

test('they make room for a block, and for the curbs of an area', () => {
  const block = [40, 44, 30, 22], before = heights(land(0, 8)), after = heights(land(0, 8, [block]));
  const away = (name) => { const [x, z] = name.split(',').map(Number); return Math.hypot(Math.max(block[0] - x, x - block[0] - block[2], 0), Math.max(block[1] - z, z - block[1] - block[3], 0)); };
  assert.ok([...before].some(([name, tall]) => tall && away(name) === 0));
  // No slab that lifts a corner reaches the block, and farther off nothing has changed.
  for (const [name, tall] of after) assert.ok(!tall || away(name) > CLEAR + SLAB, name);
  for (const [name, tall] of before) assert.ok((after.get(name) ?? 0) <= tall && (away(name) < CLEAR + SLAB + EASES || after.get(name) === tall), name);
  const area = { name: 'wide', districts: [0, 0, 0, 0], rules: { margin: 40, gap: 10, maxSide: 60 } };
  for (const [name, tall] of heights(land(0, 8, [], [area]))) assert.ok(!tall || Math.min(...name.split(',').map(Number)) > 37 + CURB_CLEAR);
});

/** How often what is drawn was written, by any page here, and which dunes were the last. */
let writes = 0, latest;
const show = Dunes.prototype.show;
Dunes.prototype.show = function (...of) { writes++; latest = this; return show.apply(this, of); };

/** The system in a page that has no renderer. The camera looks along -z. */
function page({ safemode = false } = {}) {
  globalThis.window = Object.assign(globalThis.window ?? {}, { matchMedia: () => ({ matches: false }) });
  const view = new T.PerspectiveCamera(60, 16 / 9, 0.05, 2000), rig = new T.Group(), scene = new T.Scene();
  view.position.set(100, 1.7, 100);
  rig.position.set(100, 0, 100);
  const blocks = new Map(), sites = [], people = new Map();
  const world = {
    graphics: { view, rig, mirrors: true }, interiors: { drawn: false }, arrival: { ready: true }, network: { areas: () => [] }, outsides: { sites: () => sites },
    entities: { blocks, people }, stage: { light: new StreetLight(1), haze: new Haze(), sky: new T.DataTexture(new Uint8Array(4), 1, 1), wet: new T.DataTexture(new Uint8Array(4), 1, 1), water, add: (one) => scene.add(one), remove: (one) => scene.remove(one) },
  };
  const dunes = new ClientDunes(world);
  dunes.init({ safemode });
  const step = (times = 1) => { for (let i = 0; i < times; i++) { view.updateMatrixWorld(); dunes.postLateUpdate(1 / 60); } };
  const mesh = scene.children[0], slabs = () => slabsOf(mesh.geometry.getAttribute('slab').data.array.slice(0, mesh.geometry.instanceCount * DATA));
  /** For whom the ground lies flat: x, the height over it, z, and how much. */
  const walkers = () => { step(); return latest.walkers.map((one) => one.toArray()); };
  return { world, view, rig, dunes, mesh, blocks, sites, people, step, slabs, walkers, scene };
}

test('they are there within two seconds, and whoever stands still has nothing written', () => {
  const { step, slabs, view, rig, dunes } = page();
  step(1);
  assert.ok(slabs().length <= 4 * SLABS ** 2, 'a few squares in a frame');
  step(120);
  const all = slabs();
  assert.ok(all.length > 200 && all.length < 3000, `${all.length}`);
  assert.equal(all.length, dunes.count);
  assert.ok(all.every(({ z }) => z < 100 + 2 * SQUARE), 'none that is well behind the camera');
  const before = writes;
  step(120);
  assert.equal(writes, before);
  // On by a few steps: written now and then, and not in each frame.
  for (let i = 0; i < 120; i++) {
    view.position.z -= 0.05;
    rig.position.z -= 0.05;
    step();
  }
  assert.ok(writes - before < 15, `${writes - before} times`);
});

test('what the camera comes to see is drawn in the same frame', () => {
  const { step, slabs, view } = page();
  step(120);
  const all = land(-4, 16);
  for (const turn of [1, 2.2, 3.1, 4.5]) {
    view.rotation.y = turn;
    step();
    const ahead = new T.Vector3(0, 0, -1).applyEuler(view.rotation), drawn = new Set(slabs().map(({ x, z }) => `${x},${z}`));
    for (const { x, z } of all) {
      const to = new T.Vector3(x + 2 - 100, 0, z + 2 - 100), away = to.length();
      if (away > 8 && away < DUNES_REACH && to.normalize().dot(ahead) > 0.8) assert.ok(drawn.has(`${x},${z}`), `${x}, ${z} is missing after a turn to ${turn}`);
    }
  }
});

test('a block that is claimed or seen from afar has its ground laid flat, and given back', () => {
  const { step, slabs, blocks, sites } = page();
  step(120);
  const site = { min: { x: 90, z: 50 }, size: { x: 24, y: 8, z: 24 } };
  const within = () => slabs().filter(({ x, z }) => x + SLAB > 90 && x < 114 && z + SLAB > 50 && z < 74).length, before = within();
  assert.ok(before > 3, `${before}`);
  blocks.set('one', site);
  step(60);
  assert.equal(within(), 0);
  blocks.clear();
  sites.push(site);
  step(60);
  assert.equal(within(), 0);
  sites.length = 0;
  step(60);
  assert.equal(within(), before);
});

test('the ground lies flat for the visitor and the people nearest to the camera, and changes smoothly', () => {
  const { walkers, people, world, step } = page(), at = (x, y = 0, z = 100) => ({ x, y, z });
  const places = {};
  const put = (name, place) => { places[name] = place; people.set(name, { drawn: () => ({ position: places[name] }) }); };
  for (let i = 9; i > 0; i--) put(`${i}`, at(100 + i));
  put('far', at(100, 0, 400));
  people.set('gone', { drawn: () => undefined });
  const now = () => walkers().filter(([, , , much]) => much > 0).map(([x, y, , much]) => [x, y, much]).sort(([a], [b]) => a - b);
  assert.ok(now().every(([, , much]) => much < 0.1), 'it does not lie down at once');
  step(90);
  assert.deepEqual(now(), [100, 101, 102, 103, 104].map((x) => [x, 0, 1]));
  // Another comes nearer than the last of them, who had the place, and nothing jumps in any frame.
  places['9'] = at(99.5);
  let before = walkers();
  for (let i = 0; i < 90; i++) {
    const after = walkers();
    after.forEach(([x, , , much], n) => {
      assert.ok(Math.abs(much - before[n][3]) < 0.05);
      assert.ok(x === before[n][0] || before[n][3] === 0, 'a place goes to another only when it is empty');
    });
    before = after;
  }
  assert.deepEqual(now(), [99.5, 100, 101, 102, 103].map((x) => [x, 0, 1]));
  people.clear();
  put('high', at(90, 12));
  step(90);
  assert.deepEqual(now(), [[90, 12, 1], [100, 0, 1]]);
  world.interiors.drawn = true;
  places.high = at(80, 12);
  assert.deepEqual(now(), [[90, 12, 1], [100, 0, 1]], 'inside a block nobody sees them');
});

test('the ground lies flat when the visitor arrives, and rises in a wave from there', () => {
  const { step, world } = page();
  world.arrival.ready = false;
  step(200);
  assert.ok(latest.risen.value === 0, 'as flat as on the loading screen');
  world.arrival.ready = true;
  step(60);
  assert.ok(latest.risen.value > 40 && latest.risen.value < 70);
  step(300);
  assert.equal(latest.risen.value, DUNES_REACH + RISES);
});

test('when an area gets other rules the ground around the camera is made anew', () => {
  const { step, slabs, world } = page(), area = [{ name: 'wide', districts: [0, 0, 0, 0], rules: { margin: 40, gap: 10, maxSide: 60 } }];
  step(120);
  const near = () => slabs().filter(({ corners }) => corners.some(([x, z, tall]) => tall && x > 0 && z > 0 && Math.min(x, z) < 37)).length;
  assert.ok(near() > 3);
  world.network.areas = () => area;
  step(120);
  assert.equal(near(), 0);
});

test('their mirror image is left out where the ground mirrors nothing, there are none in safe mode, and they go with the world', () => {
  const { step, mesh, world, dunes, scene } = page(), [standing, hanging] = mesh.material;
  step(3);
  assert.deepEqual([standing.visible, hanging.visible], [true, true]);
  world.graphics.mirrors = false;
  step(1);
  assert.deepEqual([standing.visible, hanging.visible], [true, false]);
  let disposed = 0;
  for (const one of [mesh.geometry, standing, hanging]) one.addEventListener('dispose', () => disposed++);
  dunes.destroy();
  assert.equal(disposed, 3);
  assert.equal(scene.children.length, 0);
  const safe = page({ safemode: true });
  assert.equal(safe.scene.children.length, 0);
  safe.step(3);
});
