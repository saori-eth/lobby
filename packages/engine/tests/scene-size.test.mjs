// A program may draw as many things as it likes: what its writer (../sandbox/inside/remote.js) sends of a very
// large scene, taken by the real gate (../sandbox/checks.ts, with the real ../sandbox/ops.ts), comes to the page
// whole, however many messages it takes. And the gate of a host's copy, which draws nothing, holds nothing. Run it
// with `node --test packages/engine/tests/scene-size.test.mjs`.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import './resolve-ts.mjs';

const wire = await import('../sandbox/wire.ts');
const ops = await import('../sandbox/ops.ts');
const { runGate } = await import('../sandbox/checks.ts');
const { LIMITS, MAX_DROP_IDS, MAX_ITEMS, OBJ } = wire;

globalThis.self ??= globalThis;
await import('../sandbox/kit/tsl.js');
await import('../sandbox/inside/mv.js');
await import('../sandbox/inside/remote.js');
const THREE = await import('three');

/** The most matrices of one state: a quarter of its bytes, 4 a slot and 64 a matrix. */
const MATRICES = Math.floor(LIMITS.frameBytes / 4 / 68);

/** The real gate, and what the page knows of its sandbox after each of its frames. */
function gate(role = 'visitor') {
  const port = { onmessage: null, postMessage() {}, close() {} };
  const ended = [];
  const page = { objs: new Map(), slots: new Map(), at: new Map(), mats: new Set(), sounds: new Set(), reports: [], held: null, states: 0, ended };
  const scope = {
    onmessage: null,
    postMessage(m) {
      if (m.t !== 'batch') { ended.push(m); return; }
      page.held = m.held;
      page.reports.push(...m.reports);
      for (const item of m.items) {
        if (item.k === 'obj') { page.objs.set(item.id, item); page.slots.set(item.slot, item.id); }
        if (item.k === 'mat') page.mats.add(item.id);
        if (item.k === 'sound') page.sounds.add(item.id);
        if (item.k === 'drop' && item.what === 'obj') for (const id of item.ids) { page.at.delete(id); page.objs.delete(id); }
      }
      if (!m.state) return;
      page.states += 1;
      m.state.slots.forEach((slot, n) => page.at.set(page.slots.get(slot), m.state.m[n * 16 + 12]));
    },
  };
  let clock = 0;
  runGate(scope, ops, () => clock);
  const tell = (data) => scope.onmessage({ data });
  tell({ t: 'open', host: 'h', opening: 1, port, start: { t: 'start', role, main: 'main.js', files: [], size: [32, 32, 32], limits: LIMITS, backend: 'none', immersive: false, seed: new Uint8Array(32), outside: false, init: true, name: new Uint8Array(32), api: 1 } });
  return {
    page,
    up(data) { port.onmessage({ data, ports: [] }); },
    frame() { clock += 16; tell({ t: 'frame', n: 0, entered: null, f: new Float32Array(wire.TICK.LENGTH) }); },
  };
}

/** A program's copy as far as drawing goes, before a real gate. `sync()` is the end of one of its frames, and gives what was sent. */
function program() {
  const made = self.__mv_mv(THREE, { files: new Map(), flush() {}, role: 'visitor', wire: wire.APP_TABLES, log() {}, isStep: () => false });
  const { page, up, frame } = gate();
  const logs = [];
  let sent = [];
  const remote = self.__mv_remote(THREE, self.__mv_tsl, { ...wire, ATTRIBUTE_NAME: wire.ATTRIBUTE_NAME.source }, {
    limits: LIMITS, size: [32, 32, 32], send: (message) => { sent.push(message); up(message); }, log: (level, text) => logs.push(text), now: () => 0,
    mv: made.state, scene: made.mv.scene, solidity: { dynamic: null },
  });
  const sync = () => {
    sent = [];
    remote.sync(0);
    frame();
    return sent;
  };
  return { mv: made.mv, page, logs, remote, sync };
}

/** `count` meshes in a row, each named by where it stands along x. */
function row(scene, count, material = new THREE.MeshBasicMaterial(), geometry = new THREE.PlaneGeometry(1, 1)) {
  return Array.from({ length: count }, (_, n) => {
    const mesh = new THREE.Mesh(geometry, material);
    mesh.position.x = n + 1;
    mesh.name = `${n + 1}`;
    mesh.userData.passable = true;
    scene.add(mesh);
    return mesh;
  });
}
/** What stands elsewhere on the page than the program put it, or is not there. */
const misplaced = (page) => [...page.objs.values()].filter((obj) => page.at.get(obj.id) !== Number(obj.name)).length;

test('invalid renderPass values warn once and leave the mesh in the main view', () => {
  for (const bad of [3, '1']) {
    const { mv, page, sync, logs } = program();
    const [mesh] = row(mv.scene, 1);
    mesh.userData.renderPass = 1;
    sync();
    mesh.userData.renderPass = bad;
    sync();
    sync();
    assert.deepEqual(page.ended, []);
    assert.equal([...page.objs.values()][0].pass, undefined);
    assert.equal(logs.filter(line => line.includes('renderPass')).length, 1);
  }
});

test('color and depth share one sampled result but separate inputs exceed the material budget', () => {
  const { texture, wgslFn } = self.__mv_tsl.exports;
  const read = wgslFn('fn read(t: texture_2d<f32>) -> vec4f { loop { break; } return textureLoad(t,vec2i(0),0); }');
  const sample = () => read(texture(new THREE.DataTexture(new Uint8Array(4), 1, 1)));
  for (const shared of [true, false]) {
    const { mv, page, sync } = program();
    const material = new THREE.MeshBasicMaterial();
    const hit = sample();
    material.colorNode = hit.rgb;
    material.depthNode = (shared ? hit : sample()).w;
    row(mv.scene, 1, material);
    sync();
    assert.deepEqual(page.ended, []);
    if (shared) {
      assert.deepEqual(page.reports, []);
      assert.equal(page.mats.size, 1);
    } else assert.match(JSON.stringify(page.reports), /sampled WGSL calls cost 16384 together, over the limit of 8192/);
  }
});

test('a scene of 40,000 things comes whole, over as many makes and states as it takes', () => {
  const { mv, page, logs, remote, sync } = program();
  const count = 40_000;
  assert.ok(count > 2 * MAX_ITEMS && count > 2 * MATRICES, 'the scene fits in fewer messages than this is about');
  const meshes = row(mv.scene, count);
  const first = sync();
  const makes = first.filter((message) => message.t === 'make');
  assert.ok(makes.length > 2 && makes.every((message) => message.items.length <= MAX_ITEMS), `makes of ${makes.map((message) => message.items.length)} items`);
  assert.equal(first.filter((message) => message.t === 'state').length, 1);
  assert.equal(page.objs.size, count);
  assert.equal(page.at.size, MATRICES);
  let frames = 1;
  for (; remote.behind(); frames += 1) sync();
  assert.equal(frames, Math.ceil(count / MATRICES));
  assert.equal(misplaced(page), 0);
  assert.equal(page.held.objects, count);
  assert.equal(page.held.triangles, 2 * count);
  assert.deepEqual(sync(), [], 'a scene that stands still is sent again');

  // All of them move at once: what moved first is told first, and each is right in the end.
  for (const mesh of meshes) { mesh.position.x += 0.5; }
  sync();
  meshes[0].position.x = 7;
  do sync(); while (remote.behind());
  const at = (n) => page.at.get([...page.objs.values()].find((obj) => obj.name === `${n + 1}`).id);
  assert.deepEqual([at(0), at(1), at(count - 1)], [7, 2.5, count + 0.5]);

  // And all of them go.
  mv.scene.clear();
  const last = sync();
  for (const { items } of last.filter((message) => message.t === 'make')) for (const item of items) assert.ok(item.k !== 'drop' || item.ids.length <= MAX_DROP_IDS);
  assert.equal(page.objs.size, 0);
  assert.deepEqual([page.held.objects, page.held.triangles, page.held.bytes], [0, 0, 0]);
  assert.deepEqual([page.reports, logs, page.ended], [[], [], []]);
});

test('what is taken away while its matrix still waits is not told of, and its place can be taken at once', () => {
  const { mv, page, logs, remote, sync } = program();
  const meshes = row(mv.scene, MATRICES + 100);
  sync();
  assert.ok(remote.behind());
  // The last hundred wait. They go before their matrices were sent, and others take their slots.
  for (const mesh of meshes.slice(MATRICES)) mv.scene.remove(mesh);
  sync();
  assert.ok(!remote.behind());
  const others = row(mv.scene, 200);
  do sync(); while (remote.behind());
  assert.equal(page.objs.size, MATRICES + others.length);
  assert.equal(misplaced(page), 0);
  assert.deepEqual([page.reports, logs, page.ended], [[], [], []]);
});

test('however much moves, a number that changes and an array that is sent again are not kept waiting', () => {
  const { mv, page, remote, sync } = program();
  const geometry = new THREE.PlaneGeometry(1, 1);
  const meshes = row(mv.scene, 3 * MATRICES, new THREE.MeshBasicMaterial(), geometry);
  do sync(); while (remote.behind());
  for (const mesh of meshes) mesh.position.y = 1;
  geometry.attributes.position.needsUpdate = true;
  const [state] = sync().filter((message) => message.t === 'state');
  assert.equal(state.s.slots.length, MATRICES);
  assert.equal(state.s.attrs.length, 1);
  assert.deepEqual(page.reports, []);
});

test('10 million triangles, 500,000 instances, 600 materials and four minutes of sound are taken', () => {
  const { up, page, frame } = gate();
  const vertices = 3 * 1_000_000;
  const position = (count) => ({ a: new Float32Array(3 * count), n: 3, norm: false, inst: false });
  const geom = (id, count, more = {}) => ({ k: 'geom', id, attrs: { position: position(count), ...more }, index: null, range: null, sphere: [0, 0, 0, 1] });
  const mat = (id) => ({ k: 'mat', id, name: '', type: 'basic', num: {}, colors: {}, flags: 0, maps: {}, nodes: {} });
  const obj = (id, geomId, matId, kind = 'mesh', count = 1) => ({ k: 'obj', id, name: '', kind, geom: geomId, mat: matId, slot: id - 1, flags: OBJ.VISIBLE, order: 0, count, belt: null });
  const instances = 500_000;
  up({ t: 'make', items: [
    geom(1, vertices), geom(2, 3, { instanceMatrix: { a: new Float32Array(16 * instances), n: 16, norm: false, inst: true } }),
    ...Array.from({ length: 600 }, (_, n) => mat(n + 1)),
    ...Array.from({ length: 10 }, (_, n) => obj(n + 1, 1, n + 1)), obj(11, 2, 11, 'inst', instances),
    { k: 'sound', id: 1, rate: 8000, channels: [new Float32Array(240 * 8000)] },
  ] });
  frame();
  assert.deepEqual([page.reports, page.ended], [[], []]);
  assert.deepEqual([page.held.triangles, page.held.instances, page.held.materials, page.sounds.size], [10_500_000, instances, 600, 1]);
});

test('the gate of a host\'s copy holds nothing of what is drawn', () => {
  const { up, page, frame } = gate('host');
  const mat = { k: 'mat', id: 1, name: '', type: 'sprite', num: {}, colors: {}, flags: 0, maps: {}, nodes: {} };
  const sprite = { k: 'obj', id: 1, name: '', kind: 'sprite', geom: 0, mat: 1, slot: 0, flags: OBJ.VISIBLE, order: 0, count: 1, belt: null };
  up({ t: 'make', items: [mat, sprite] });
  frame();
  assert.deepEqual(page.held, { bytes: 0, objects: 0, triangles: 0, instances: 0, materials: 0, lights: 0 });
  assert.deepEqual([page.objs.size, page.mats.size, page.ended], [0, 0, []]);
  assert.match(page.reports[0].message, /the host's copy of a program draws nothing/);
});

test('layered RG textures cross the gate, charge each layer and release on removal', () => {
  function draw(layers) {
    const { mv, page, sync } = program();
    const map = new THREE.DataArrayTexture(new Uint8Array(8 * 8 * layers * 2), 8, 8, layers);
    map.format = THREE.RGFormat;
    const material = new THREE.MeshBasicMaterial();
    const { texture, wgslFn } = self.__mv_tsl.exports;
    material.colorNode = wgslFn('fn layer(t: texture_2d_array<f32>) -> vec4f { return textureLoad(t, vec2i(0), 0, 0); }')(texture(map));
    const [mesh] = row(mv.scene, 1, material);
    const sent = sync();
    const item = sent.flatMap(m => m.items ?? []).find(i => i.k === 'tex');
    assert.equal(item.layers, layers);
    assert.equal(item.format, 'rg8');
    assert.deepEqual([page.reports, page.ended], [[], []]);
    const used = page.held.bytes;
    mesh.removeFromParent();
    sync();
    assert.equal(page.held.bytes, 0);
    return used;
  }
  assert.equal(draw(6) - draw(3), 512);
});

test('pass geometry keeps its slot through the gate and can return to the main picture', () => {
  const { mv, page, sync } = program();
  const [mesh] = row(mv.scene, 1);
  mesh.userData.renderPass = 2;
  sync();
  assert.equal([...page.objs.values()][0].pass, 2);
  delete mesh.userData.renderPass;
  sync();
  assert.equal([...page.objs.values()][0].pass, undefined);
  assert.deepEqual([page.reports, page.ended], [[], []]);
});

test('a visit reserves pass memory once, shares identical requests and rejects conflicting sizes', () => {
  function draw(side, conflict) {
    const { mv, page, sync } = program();
    const { passDepth, wgslFn } = self.__mv_tsl.exports;
    for (const size of [side, conflict ? side + 1 : side]) {
      const material = new THREE.MeshBasicMaterial();
      material.colorNode = wgslFn('fn z(t: texture_depth_2d) -> f32 { return textureLoad(t, vec2i(0), 0); }')(passDepth(1,{size}));
      row(mv.scene,1,material);
    }
    sync();
    assert.deepEqual(page.ended,[]);
    if (conflict) assert.match(page.reports[0].message,/conflicting/);
    else assert.deepEqual(page.reports,[]);
    return page.held.bytes;
  }
  assert.equal(draw(32,false) - draw(16,false), 8 * (32**2 - 16**2));
  draw(32,true);
});
