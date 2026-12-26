// When the street is drawn for the windows of an inside, and when it rests (../systems/ClientWindows.ts). What draws it is a stand-in here: how it looks is for a browser. Run it with
// `node --test packages/engine/tests/windows.test.mjs`.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as THREE from 'three/webgpu';
import './resolve-ts.mjs';

const { ClientWindows } = await import('../systems/ClientWindows.ts');
const { hole } = await import('../extras/block/OutsideMaterial.ts');

const TICK = 1 / 60;
const BLOCK = { host: 'home', min: { x: 100, y: 0, z: 40 }, size: { x: 20, y: 30, z: 10 } };

/** A visitor inside of a block, with one window before them and the street all there. */
function inside({ windowed = true } = {}) {
  const drawn = [], heard = {}, shadowMap = { enabled: true }, busy = { light: false };
  const own = new THREE.Object3D(), crowd = new THREE.Object3D(), names = new THREE.Object3D();
  const world = {
    time: 0,
    interiors: { drawn: 'home', on: (name, tell) => { heard[name] = tell; } },
    graphics: {
      hidden: false,
      view: new THREE.PerspectiveCamera(),
      renderer: { shadowMap, getDrawingBufferSize: (to) => to.set(800, 600) },
      drawStreet: (camera, target) => { drawn.push({ camera, target, at: camera.position.toArray(), hole: hole.value.toArray(), seen: [own, crowd, names].map((one) => one.visible), shadows: shadowMap.enabled }); },
    },
    stage: { painted: true },
    entities: { people: new Map([['home', { avatar: { object: own } }]]) },
    crowd: { crowd: { object: crowd } },
    panels: { street: names },
    buildings: { busy: false, known: { waiting: false } },
    light: { get settled() { return !busy.light; } },
    paint: { walls: { idle: true, busy: false } },
  };
  const windows = new ClientWindows(world), camera = new THREE.PerspectiveCamera(60, 800 / 600, 0.1, 1000);
  camera.position.set(0, 1.6, 3);
  windows.init();
  // A surface of the program reads the street.
  if (windowed) windows.node(null);
  const boxes = windowed ? [new THREE.Box3(new THREE.Vector3(-1, 1, -3), new THREE.Vector3(1, 2, -2.9))] : [];
  /** So many seconds of pictures, and how many of them had the street drawn. */
  const pass = (seconds, each = () => {}) => {
    const before = drawn.length;
    for (let n = Math.round(seconds / TICK); n > 0; n--) {
      world.time += TICK;
      each();
      windows.update();
      if (!world.interiors.drawn) continue;
      camera.updateMatrixWorld();
      windows.draw(BLOCK, { camera, boxes });
    }
    return drawn.length - before;
  };
  return { world, windows, camera, boxes, drawn, heard, pass, busy, shadowMap, hidden: [own, crowd, names] };
}

test('the street is drawn while the visitor moves and a second longer, and then rests', () => {
  const { windows, camera, pass } = inside();
  pass(3);
  assert.equal(pass(2), 0);
  assert.equal(windows.awake, false);

  assert.equal(pass(.5, () => { camera.position.x += .02; }), 30);
  assert.equal(windows.awake, true);
  const after = pass(2);
  assert.ok(after >= 58 && after <= 61, `${after} pictures after the visitor stood still`);
  assert.equal(windows.awake, false);

  assert.equal(pass(TICK, () => { camera.rotation.y += .01; }), 1);
  pass(2);
  assert.equal(pass(2), 0);
});

test('a window that moves wakes the street too, and one out of view does not', () => {
  const { windows, camera, boxes, pass } = inside();
  pass(3);
  assert.equal(pass(TICK, () => { boxes[0].translate(new THREE.Vector3(.1, 0, 0)); }), 1);
  pass(2);
  camera.rotation.y = Math.PI;
  assert.equal(pass(1, () => { camera.position.x += .02; }), 0);
  assert.equal(windows.awake, false);
});

test('walking, turning and another lens wake the street where the windows fill the screen, and so stay in the same place on it', () => {
  const { camera, boxes, drawn, pass } = inside();
  boxes[0].set(new THREE.Vector3(-5, 0, -5), new THREE.Vector3(5, 5, 5));
  pass(3);
  assert.equal(pass(1), 0);
  assert.equal(pass(TICK, () => { camera.rotation.y += .01; }), 1);
  assert.deepEqual([drawn.at(-1).target.viewport.z, drawn.at(-1).target.viewport.w], [800, 600]);
  pass(2);
  assert.equal(pass(TICK, () => { camera.position.x += .02; }), 1);
  pass(2);
  assert.equal(pass(TICK, () => { camera.fov = 50; camera.updateProjectionMatrix(); }), 1);
});

test('whoever stands still sees the street come in as it loads, and is not kept waiting for one that never does', () => {
  const { windows, busy, pass } = inside();
  busy.light = true;
  pass(3);
  assert.equal(windows.awake, true);
  const loading = pass(10);
  assert.ok(loading >= 9 && loading <= 11, `${loading} pictures in ten seconds of loading`);
  pass(15);
  assert.equal(pass(5), 0);
  assert.equal(windows.awake, false);
});

test('the street is drawn from the eye of the visitor, without their block, its host, the crowd, the names and shadows', () => {
  const { drawn, pass, hidden, shadowMap } = inside();
  hidden[2].visible = false;
  pass(TICK);
  assert.deepEqual(drawn[0].at, [110, 1.6, 48]);
  assert.deepEqual(drawn[0].hole, [100, 40, 120, 50]);
  assert.deepEqual(drawn[0].seen, [false, false, false]);
  assert.equal(drawn[0].shadows, false);
  assert.deepEqual(hole.value.toArray(), [0, 0, 0, 0]);
  // What was hidden before stays so.
  assert.deepEqual(hidden.map((one) => one.visible), [true, true, false]);
  assert.equal(shadowMap.enabled, true);
});

test('the street is itself again when drawing it fails', () => {
  const { world, pass, hidden, shadowMap } = inside();
  world.graphics.drawStreet = () => { throw new Error('the device is gone'); };
  assert.throws(() => pass(TICK), /the device is gone/);
  assert.deepEqual(hole.value.toArray(), [0, 0, 0, 0]);
  assert.deepEqual(hidden.map((one) => one.visible), [true, true, true]);
  assert.equal(shadowMap.enabled, true);
});

test('a block without windows has nothing drawn and nothing kept', () => {
  const { world, windows, camera, drawn, pass } = inside({ windowed: false });
  windows.prepare(BLOCK);
  pass(2, () => { camera.position.x += .02; });
  assert.equal(drawn.length, 0);
  assert.equal(windows.megabytes, 0);
  assert.equal(windows.awake, false);
  world.interiors.drawn = null;
  assert.equal(pass(1), 0);
});

test('the picture is let go of some seconds after the visitor has left, or at once with the block', () => {
  const { world, windows, heard, pass } = inside();
  pass(1);
  assert.ok(windows.megabytes > 0);
  world.interiors.drawn = null;
  pass(3);
  assert.equal(windows.awake, false);
  assert.ok(windows.megabytes > 0);
  pass(2);
  assert.equal(windows.megabytes, 0);

  world.interiors.drawn = 'home';
  pass(1);
  assert.ok(windows.megabytes > 0);
  heard.dropped('home');
  assert.equal(windows.megabytes, 0);
  assert.equal(windows.awake, false);
});
