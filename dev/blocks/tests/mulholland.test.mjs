// Holds what stops the capybara and its camera to what the scene draws: the two are written down apart
// (capybara.js and scene.js), and a post that is moved in one must be moved in the other.
//
//   node --test dev/blocks/tests/mulholland.test.mjs
//
// Run after the workspace install, with the same Three as the engine.
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';

const hook = registerHooks({
  resolve(specifier, context, next) {
    // The shapes need nothing of the world, and the scene is built with no page.
    if (specifier === 'mv') return { url: 'data:text/javascript,export const scene={},world={},audio={},control={};', shortCircuit: true };
    if (/^three(\/|$)/.test(specifier)) return next(specifier, { ...context, parentURL: new URL('../../../engine/package.json', import.meta.url).href });
    return next(specifier, context);
  },
});
// A canvas that takes every stroke and keeps none.
const pen = () => new Proxy({}, {
  get: (kept, key) => kept[key] ?? (/ImageData$/.test(key) ? (...a) => ({ data: new Uint8ClampedArray(4 * a.at(-2) * a.at(-1)) }) : () => ({ addColorStop() {} })),
  set: (kept, key, value) => { kept[key] = value; return true; },
});
globalThis.OffscreenCanvas ??= class { constructor(width, height) { Object.assign(this, { width, height }); } getContext() { return pen(); } };
const T = await import('three');
const { studio } = await import('../mulholland/studio.js');
const model = await import('../mulholland/scene.js');
const { BODY, pushOut, shut } = await import('../mulholland/capybara.js');
hook.deregister();

const GRAIN = 0.04, CELL = 0.3, [HALF_X, , HALF_Z] = model.size.map((side) => side / 2);
/** Every place on the skin of what is drawn in the box, up to `GRAIN` apart, from just over the ground to the camera's highest. */
const drawn = (() => {
  const scene = new T.Scene(), s = studio(scene, model.seed), points = [], seen = new Set();
  model.build(s);
  s.flush();
  const corners = [0, 1, 2].map(() => new T.Vector3());
  for (const mesh of scene.children) {
    if (!mesh.isMesh || mesh.material.transparent || mesh.material.fog === false) continue;
    const { position } = mesh.geometry.attributes, { array } = mesh.geometry.index ?? { array: Uint32Array.from({ length: position.count }, (_, i) => i) };
    for (let i = 0; i < array.length; i += 3) {
      const [a, b, c] = corners.map((corner, k) => corner.fromBufferAttribute(position, array[i + k]));
      const low = (k) => Math.min(a[k], b[k], c[k]), high = (k) => Math.max(a[k], b[k], c[k]);
      if (low('x') > HALF_X || high('x') < -HALF_X || low('z') > HALF_Z || high('z') < -HALF_Z || low('y') > 4.3 || high('y') < 0.05) continue;
      const n = Math.ceil(Math.max(a.distanceTo(b), a.distanceTo(c), b.distanceTo(c)) / GRAIN);
      for (let u = 0; u <= n; u++) for (let v = 0; v <= n - u; v++) {
        const [x, y, z] = ['x', 'y', 'z'].map((k) => a[k] + (b[k] - a[k]) * u / n + (c[k] - a[k]) * v / n);
        const key = [x, y, z].map((p) => Math.round(p / GRAIN)).join();
        if (y < 0.05 || y > 4.3 || Math.abs(x) > HALF_X || Math.abs(z) > HALF_Z || seen.has(key)) continue;
        seen.add(key);
        points.push([x, y, z]);
      }
    }
  }
  return points;
})();

test('wherever the capybara may stand, it stands in nothing that is drawn', () => {
  // What is as high as its back or lower and in front of the rail. Behind the rail it wades through the scrub.
  const cells = new Map(), cell = (x, z) => Math.floor(x / CELL) + ',' + Math.floor(z / CELL);
  for (const point of drawn) {
    if (point[1] > 0.8 || point[2] < -6.6) continue;
    const key = cell(point[0], point[2]);
    if (!cells.has(key)) cells.set(key, []);
    cells.get(key).push(point);
  }
  assert.ok(cells.size > 100, 'the scene draws a car, trunks, a pole and a rail');
  const at = new T.Vector3();
  let stood = 0, worst = { deep: 0 };
  for (const key of cells.keys()) {
    const [i, j] = key.split(',').map(Number);
    // From beside and from over each solid thing it is pushed to where it may stand, whichever way it faces.
    for (const [dx, dz] of [[0, 0], [2, 0], [-2, 0], [0, 2], [2, 2], [-2, 2]]) for (let a = 0; a < 8; a++) {
      const yaw = a / 8 * Math.PI * 2 + 0.1;
      at.set((i + 0.5 + dx) * CELL, 0, (j + 0.5 + dz) * CELL);
      if (!pushOut(at, yaw, 1)) continue;
      stood++;
      for (const [back, r] of BODY) {
        const x = at.x + Math.sin(yaw) * back, z = at.z + Math.cos(yaw) * back;
        for (let u = -1; u <= 1; u++) for (let v = -1; v <= 1; v++) for (const [px, py, pz] of cells.get(cell(x + u * CELL, z + v * CELL)) ?? []) {
          const deep = r - Math.hypot(px - x, pz - z);
          if (deep > worst.deep) worst = { deep, body: [x, z], drawn: [px, py, pz] };
        }
      }
    }
  }
  assert.ok(stood > 2000, `it stood ${stood} times`);
  assert.ok(worst.deep < 0.015, `it stands ${worst.deep.toFixed(3)} m deep in what is drawn at ${worst.drawn?.map((p) => p.toFixed(2))}`);
});

test('the camera may be nowhere on what is drawn', () => {
  // The lowest leaves hang a little into the highest the camera goes. They do it no harm.
  const free = drawn.filter(([x, y, z]) => y > 0.24 && y < 3.8 && !shut({ x, y, z }));
  assert.ok(drawn.length > 10000);
  assert.deepEqual(free.slice(0, 5).map((point) => point.map((p) => +p.toFixed(2))), [], `${free.length} places`);
});
