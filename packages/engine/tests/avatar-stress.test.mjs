import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as THREE from 'three';
import './resolve-ts.mjs';

globalThis.location = { search: '' };
const { budgets, stressDesign } = await import('../extras/avatar/AvatarStress.ts');
const { AvatarBatches } = await import('../extras/avatar/AvatarBatches.ts');
const { compileAvatar, TRIANGLES, unpackAvatar } = await import('../extras/avatar/AvatarDesign.ts');
const { samples } = await import('../extras/avatar/AvatarSamples.ts');

test('the triangle sweep subdivides real faces without changing their area or rig', () => {
  const area = geometry => {
    const triangle = new THREE.Triangle();
    const { index, attributes: { position, skinIndex } } = geometry;
    let sum = 0;
    for (let i = 0; i < index.count; i += 3) {
      const a = index.getX(i), b = index.getX(i + 1), c = index.getX(i + 2);
      assert.equal(skinIndex.getX(a), skinIndex.getX(b));
      assert.equal(skinIndex.getX(a), skinIndex.getX(c));
      triangle.a.fromBufferAttribute(position, a);
      triangle.b.fromBufferAttribute(position, b);
      triangle.c.fromBufferAttribute(position, c);
      const value = triangle.getArea();
      assert.ok(value > 0);
      sum += value;
    }
    return sum;
  };
  const original = compileAvatar(samples[0]);
  const expected = area(original.geometry);
  original.geometry.dispose();
  assert.equal(TRIANGLES, 5000);
  for (const n of budgets) {
    const design = stressDesign(0, n);
    assert.equal(design.geometry.index.count, 3 * n);
    assert.equal(unpackAvatar(design.code), undefined);
    assert.ok(Math.abs(area(design.geometry) - expected) < 1e-5);
    design.geometry.dispose();
  }
  assert.throws(() => stressDesign(0, 1e9));
});

test('32 different 5k meshes fill one animated batch and compact drawings keep their own page', () => {
  const people = samples.map((_, i) => ({
    where: 'street', object: new THREE.Group(), rows: new THREE.Vector3(), lift: 0, gone: 0, design: stressDesign(i, 5000),
  }));
  const positions = people.map(p => Buffer.from(p.design.geometry.attributes.position.array.buffer).toString('base64'));
  assert.equal(new Set(positions).size, 32);
  const street = new THREE.Group();
  const batches = new AvatarBatches();
  batches.draw(people, new THREE.Vector3(), street);
  assert.equal(street.children.length, 1);
  const mesh = street.children[0];
  assert.equal(mesh.geometry.drawRange.count, 15000);
  assert.equal(mesh.geometry.instanceCount, 32);
  assert.equal(mesh.geometry.attributes.pose.getW(31), 31);
  people.push({ ...people[0], design: compileAvatar(samples[0]) });
  batches.draw(people, new THREE.Vector3(), street);
  assert.deepEqual(street.children.map(m => m.geometry.instanceCount), [32, 1]);
  assert.equal(street.children[1].geometry.drawRange.count, people[32].design.triangles * 3);
  const large = compileAvatar([['head', '#123456', 'oval', 0, 0, 0, 200, 200, 200, 32, 16]]);
  people.push({ ...people[0], design: large });
  batches.draw(people, new THREE.Vector3(), street);
  assert.deepEqual(street.children.map(m => m.geometry.instanceCount), [32, 1, 1]);
  assert.equal(street.children[2].geometry.drawRange.count, large.triangles * 3);
  batches.draw([people[32]], new THREE.Vector3(), street);
  assert.equal(street.children.length, 1);
  batches.dispose();
  assert.equal(street.children.length, 0);
  for (const p of people) p.design.geometry.dispose();
});
