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
