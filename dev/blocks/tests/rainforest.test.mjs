// Run after the workspace install, with the same Three as the engine.
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';

const hook = registerHooks({
  resolve(specifier, context, next) {
    if (specifier === 'three') return next(specifier, { ...context, parentURL: new URL('../../../engine/package.json', import.meta.url).href });
    return next(specifier, context);
  },
});
const T = await import('three');
const { buildField } = await import('../rainforest/field.js');
const { studio } = await import('../rainforest/studio.js');
const { makeGame } = await import('../rainforest/game.js');
hook.deregister();

const forward = new T.Vector3(0, 0, -1);
const hit = (field, y, radius) => field.impact(new T.Vector3(0, y, -2.42), radius, 0xff2070, () => {});

test('a precise shot opens a sight line but leaves the surrounding cells solid', () => {
  const field = buildField(new T.Scene());
  const from = new T.Vector3(0, 1.42, 6);
  assert.ok(Math.abs(field.trace(from, forward, 20) - 8.42) < 0.001);
  assert.ok(hit(field, 1.42, 0.24) > 0);
  assert.ok(field.trace(from, forward, 20) > 8.5);
  hit(field, 1.42, 0.54);
  assert.equal(field.trace(from, forward, 20), 20);
  assert.equal(field.overlaps(0, 0, -2.6), true);
  assert.ok(field.trace(from.setX(0.75), forward, 20) < 8.5);
});

test('a floor-level breach admits the player, and reset restores the wall', () => {
  const scene = new T.Scene();
  const field = buildField(scene);
  const initial = scene.children.map(mesh => mesh.count).sort((a, b) => a - b);
  assert.equal(field.overlaps(0, 0, -2.6), true);
  const count = hit(field, 0.87, 1.09);
  assert.ok(count > 10000 && count < field.total);
  for (let z = -2; z > -3.2; z -= 0.02) assert.equal(field.overlaps(0, 0, z), false);
  assert.equal(field.overlaps(1.45, 0, -2.6), true);
  field.reset();
  assert.equal(field.overlaps(0, 0, -2.6), true);
  assert.equal(field.cover.reduce((total, p) => total + p.count, 0), field.total);
  assert.deepEqual(scene.children.map(mesh => mesh.count).sort((a, b) => a - b), initial);
});

test('severing both supports drops the top of the wall', () => {
  const field = buildField(new T.Scene());
  const from = new T.Vector3(0, 2.3, 6);
  for (const x of [-0.84, 0.84]) {
    field.impact(new T.Vector3(x, 0.25, -2.6), 1.09, 0xff2070, () => {});
    assert.equal(field.trace(from, forward, 20) === 20, x > 0);
  }
  assert.equal(field.overlaps(0, 0, -2.6), false);
});

// The game without a page: what it draws goes to a scene nobody sees, and its canvases take any call.
function play(t) {
  const pen = new Proxy(() => pen, { get: (_, key) => key === Symbol.toPrimitive ? () => 1 : pen, set: () => true });
  globalThis.OffscreenCanvas = class { getContext() { return pen; } };
  t.after(() => { delete globalThis.OffscreenCanvas; });
  const scene = new T.Scene(), field = buildField(scene);
  const game = makeGame(studio(scene, 1), field, { buffer: () => 1, play: () => ({ stop() {} }) });
  const hold = { held: true, player: { position: new T.Vector3(), yaw: 0 }, camera: new T.PerspectiveCamera() };
  const feet = hold.player.position;
  return {
    scene, field, hold, feet,
    enter(x, z) { feet.set(x, 0, z); game.enter(hold); },
    step(seconds, { look = [0, 0, -1], move = [0, 0], keys = [], delta = 1 / 60 } = {}) {
      for (let i = 0; i < seconds / delta; i++) {
        game.frame({ delta, me: { position: feet.toArray(), ray: { direction: look } },
          input: { move, down: key => keys.includes(key), pressed: key => i === 0 && keys.includes(key) } });
      }
    },
  };
}

test('flying chips change no count of instances, and have their colours from the start', t => {
  const { scene, step, enter } = play(t);
  const chips = scene.children.find(o => o.isInstancedMesh && o.name !== 'paintable cover');
  const count = chips.count;
  assert.equal(chips.instanceColor.count, count);
  enter(0, 9.7);
  let drawn = 0;
  for (let i = 0; i < 150; i++) {
    step(1 / 60, { keys: i === 0 ? ['KeyF'] : [] });
    assert.equal(chips.count, count);
    if (chips.visible) drawn++;
  }
  assert.ok(drawn > 30 && !chips.visible);
});

test('whoever stands where a wall comes back is put on free ground', t => {
  const { field, feet, step, enter } = play(t);
  enter(0, 9.7);
  step(0.1);
  hit(field, 0.87, 1.09);
  step(2, { move: [0.1, 1] });
  assert.ok(Math.abs(feet.z + 2.6) < 0.4, `stands at ${feet.z}`);
  step(0.1, { keys: ['KeyR'] });
  assert.equal(field.overlaps(...feet), false);
  assert.ok(feet.z > 5);
});

test('the player walks out of the box on every side, also with ten frames a second, and the camera stays in', t => {
  const { hold, feet, step, enter } = play(t);
  for (const [x, z] of [[0, 1], [1, 0], [0, -1], [-1, 0]]) for (const delta of [1 / 60, 0.1]) {
    enter(x * 9.6, z * 9.6);
    for (let i = 0; i < 60 && Math.max(Math.abs(feet.x), Math.abs(feet.z)) < 10.4; i++) {
      step(delta, { look: [x, 0, z], move: [0, 1], keys: ['ShiftLeft'], delta });
      const { position } = hold.camera;
      assert.ok(Math.max(Math.abs(position.x), Math.abs(position.z)) < 10 && position.y > 0);
    }
    assert.ok(feet.x * x + feet.z * z >= 10.3, `${x}, ${z}: ${feet.toArray()}`);
  }
});
