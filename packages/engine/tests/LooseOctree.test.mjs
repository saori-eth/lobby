import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Box3, Frustum, Matrix4, PerspectiveCamera, Ray, Vector3 } from 'three';
import { LooseOctree } from '../extras/world/LooseOctree.ts';

const v = (x, y, z) => new Vector3(x, y, z);
const box = (x, y, z, side = 1) => new Box3(v(x, y, z), v(x + side, y + side, z + side));
const forward = new Ray(v(0, 0, 0), v(0, 0, -1));
function hits(tree, ray = forward, near = 0, far = Infinity) {
  const result = [];
  tree.raycast(ray, near, far, (item, enter, exit) => result.push({ item, enter, exit }));
  return result.sort((a, b) => a.enter - b.enter);
}

test('each instance retains its own identity, even at shared bounds or after a buffer swap', () => {
  const tree = new LooseOctree();
  const a = { host: 'one', instance: 21, slot: 0 }, b = { host: 'two', instance: 13, slot: 1 };
  const scratch = box(-1, -1, -6, 2);
  const first = tree.insert(a, scratch), second = tree.insert(b, scratch);
  scratch.makeEmpty();
  assert.equal(hits(tree).length, 2);
  first.remove();
  first.remove();
  first.move(box(0, 0, -1));
  b.slot = 0;
  assert.equal(tree.size, 1);
  assert.equal(hits(tree)[0].item, b);
  const next = box(-1, -1, -5, 2);
  second.move(next);
  next.makeEmpty();
  assert.deepEqual(hits(tree), [{ item: b, enter: 3, exit: 5 }]);
  second.remove();
  assert.equal(tree.size, 0);
  assert.deepEqual(hits(tree), []);
});

test('exact ray intervals include grazing, flat geometry and the part before an exit', () => {
  const tree = new LooseOctree();
  tree.insert('inside', box(-2, -2, -2, 4));
  tree.insert('edge', box(0, 0, -7, 2));
  tree.insert('point', box(0, 0, -7, 0));
  tree.insert('behind', box(0, 0, 4));
  tree.insert('miss', box(0.001, 0, -4));
  assert.deepEqual(hits(tree, forward, 0.5, 1), [{ item: 'inside', enter: 0.5, exit: 1 }]);
  assert.deepEqual(hits(tree, forward, 2, 5), [
    { item: 'inside', enter: 2, exit: 2 }, { item: 'edge', enter: 5, exit: 5 },
  ]);
  assert.deepEqual(hits(tree, forward, 6), [
    { item: 'edge', enter: 6, exit: 7 }, { item: 'point', enter: 7, exit: 7 },
  ]);
  assert.deepEqual(hits(tree, new Ray(v(0, 0, 0), v(0, 0, 0))), []);
  assert.deepEqual(hits(tree, new Ray(v(0, 0, NaN), v(0, 0, -1))), []);
  assert.deepEqual(hits(tree, forward, 6, 5), []);
});

test('growth in all octants, removal, a large resize and reuse after emptying', () => {
  const tree = new LooseOctree();
  const original = tree.insert('near', box(0, 0, -2));
  const others = [];
  for (let i = 0; i < 8; i++) {
    const position = v(i & 1 ? 1 : -1, i & 2 ? 1 : -1, i & 4 ? 1 : -1).multiplyScalar(2 ** 30);
    others.push(tree.insert(i, new Box3(position, position.clone().addScalar(64))));
    const ray = new Ray(position.clone().addScalar(32), v(1, 0, 0));
    assert.deepEqual(hits(tree, ray, 0, 100), [{ item: i, enter: 0, exit: 32 }]);
  }
  original.move(box(-10000, -10000, -10000, 20000));
  for (const handle of others.reverse()) handle.remove();
  assert.deepEqual(hits(tree), [{ item: 'near', enter: 0, exit: 10000 }]);
  original.move(box(0, 0, -2));
  assert.deepEqual(hits(tree), [{ item: 'near', enter: 1, exit: 2 }]);
  original.remove();
  tree.insert('new', box(0, 0, -10));
  assert.deepEqual(hits(tree), [{ item: 'new', enter: 9, exit: 10 }]);
});

test('invalid bounds leave the tree and the old placement intact', () => {
  const tree = new LooseOctree();
  const handle = tree.insert('a', box(0, 0, -5));
  for (const invalid of [new Box3(), box(NaN, 0, 0), box(0, Infinity, 0), box(1e30, 0, 0)]) {
    assert.throws(() => tree.insert('b', invalid), RangeError);
    assert.throws(() => handle.move(invalid), RangeError);
  }
  assert.equal(tree.size, 1);
  assert.deepEqual(hits(tree), [{ item: 'a', enter: 4, exit: 5 }]);
});

test('clusters entirely inside or outside the view skip individual plane tests', () => {
  const tree = new LooseOctree();
  const camera = new PerspectiveCamera(70, 1, 0.05, 1950);
  const frustum = new Frustum().setFromProjectionMatrix(camera.projectionMatrix);
  let tested = 0;
  const intersects = frustum.intersectsBox.bind(frustum);
  frustum.intersectsBox = bounds => { tested++; return intersects(bounds); };
  for (let i = 0; i < 100; i++) tree.insert(i, box(i % 10, Math.floor(i / 10), -500));
  const seen = new Set();
  tree.visible(frustum, camera.position, item => seen.add(item));
  assert.equal(seen.size, 100);
  camera.rotation.y = Math.PI;
  camera.updateMatrixWorld();
  frustum.setFromProjectionMatrix(new Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
  tree.visible(frustum, camera.position, () => assert.fail('cluster is behind the camera'));
  assert.equal(tested, 0);
});

test('10,000 instances match a full scan as the camera turns and items move or disappear', () => {
  const tree = new LooseOctree();
  let seed = 411;
  const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32;
  const placement = () => box(random() * 4000 - 2000, random() * 80 - 40, random() * 4000 - 2000, random() * 64);
  const items = new Map();
  for (let id = 0; id < 10000; id++) {
    const bounds = placement();
    items.set(id, { bounds, handle: tree.insert(id, bounds) });
  }
  const camera = new PerspectiveCamera(70, 16 / 9, 0.05, 1950);
  const frustum = new Frustum();
  const start = v(0, 0, 0), hit = v(0, 0, 0);
  for (let frame = 0; frame < 24; frame++) {
    for (let i = 0; i < 200; i++) {
      const id = Math.floor(random() * 10000);
      const item = items.get(id);
      if (!item) continue;
      if (i % 4 === 0) {
        item.handle.remove();
        items.delete(id);
      } else {
        if (i % 2) item.bounds.translate(v(-0.75, 0, 0.5));
        else item.bounds.copy(placement());
        item.handle.move(item.bounds);
      }
    }
    camera.position.set(random() * 2000 - 1000, 20, random() * 2000 - 1000);
    camera.rotation.y = frame * Math.PI / 12;
    camera.updateMatrixWorld();
    frustum.setFromProjectionMatrix(new Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
    const ray = new Ray(camera.position, camera.getWorldDirection(new Vector3()));
    const near = frame * 3, far = 1400;
    ray.at(near, start);
    const visible = new Set(), picked = new Set();
    for (const [id, { bounds }] of items) {
      if (frustum.intersectsBox(bounds)) visible.add(id);
      if (bounds.containsPoint(start) || (ray.intersectBox(bounds, hit) && hit.distanceTo(ray.origin) <= far &&
          hit.distanceTo(ray.origin) >= near)) picked.add(id);
    }
    tree.visible(frustum, camera.position, id => assert.ok(visible.delete(id), 'unexpected or duplicate visible instance'));
    assert.equal(visible.size, 0);
    tree.raycast(ray, near, far, id => assert.ok(picked.delete(id), 'unexpected or duplicate ray candidate'));
    assert.equal(picked.size, 0);
    assert.equal(tree.size, items.size);
  }
});

test('what is in one cell of the tree is visited before what is in a cell behind it', () => {
  const tree = new LooseOctree();
  // Far apart and small, so that each is alone in its cell.
  for (let i = 0; i < 400; i++) tree.insert(i, box((i % 20) * 40 - 400, 0, Math.floor(i / 20) * 40 - 400, 1));
  const camera = new PerspectiveCamera(70, 1, 0.05, 1950);
  for (const [x, z, turn] of [[-390, -390, Math.PI], [5, 5, 0.4], [390, 100, 2]]) {
    camera.position.set(x, 0, z);
    camera.rotation.y = turn;
    camera.updateMatrixWorld();
    const frustum = new Frustum().setFromProjectionMatrix(new Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
    const order = [];
    tree.visible(frustum, camera.position, (i) => order.push([(i % 20) * 40 - 400 - x, Math.floor(i / 20) * 40 - 400 - z]));
    assert.ok(order.length > 40);
    // One hides another only if it is nearer along both axes, on the same side of the eye.
    const hides = ([ax, az], [bx, bz]) => ax * bx > 0 && az * bz > 0 && Math.abs(ax) + 80 < Math.abs(bx) && Math.abs(az) + 80 < Math.abs(bz);
    for (const [k, late] of order.entries()) for (const early of order.slice(0, k)) assert.ok(!hides(late, early), `${late} came after ${early}`);
  }
});
