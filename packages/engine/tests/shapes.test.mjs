import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { initSync, checkShapes } from '../wasm/mv_mesh_web.js';
import '../sandbox/inside/writer.js';
const { MeshBuilder } = globalThis.__mv_writer;
import './resolve-ts.mjs';
const { cutPaint, readShapes } = await import('../extras/block/ExteriorShapes.ts'), { pack, unpack } = await import('../extras/block/FacadePreview.ts');

initSync({ module: readFileSync(new URL('../wasm/mv_mesh_web_bg.wasm', import.meta.url)) });
const size = [20, 32, 20];

test('the writer, binary check and reader agree on all five shapes', () => {
  const made = new MeshBuilder()
    .box(0, 1, 0,20, 2, 20,0x244080,'matte')
    .beam([-5, 3, 0], [5, 15, 0], 1, 1,0x334455,'metal')
    .cylinder([2, 0, 3], [2, 10, 3], 2, 0,0xabcdef,'glass')
    .ellipsoid([-2, 9, 2], [2, 4, 1],0x007788,'emissive')
    .extrusion([[-4, 1], [3, -4], [1, 3]], 1, 12,0x855411,'windows')
    .finish();
  const bytes = new Uint8Array(made.buffer);
  const { shapes, triangles } = readShapes(bytes, size);
  assert.deepEqual(shapes.map(s => [s.kind, s.finish]), [[0,0],[1,1],[2,2],[3,3],[4,4]]);
  assert.equal(triangles, 12 + 12 + 32 + 288 + 8);
  assert.equal(shapes[2].colour, 0xabcdef);
  assert.deepEqual(shapes[4].values, [1,12,-4,1,3,-4,1,3]);
  assert.equal(checkShapes(bytes, ...size), triangles);
});

test('a forged record is refused independently of the writer', () => {
  const made = new MeshBuilder().box(0,1,0,1,1,1,0,'matte').finish();
  const bytes = new Uint8Array(made.buffer);
  assert.throws(() => readShapes(bytes, [20, 32.01, 20]));
  for (const i of [0,1,5,9,13]) {
    const bad = bytes.slice();
    bad[i] = 127;
    assert.throws(() => readShapes(bad, size));
  }
  assert.throws(() => readShapes(bytes.subarray(0, -1), size));
  const excess = new Uint8Array(4097 * bytes.length);
  for (let i = 0; i < 4097; i++) excess.set(bytes, i * bytes.length);
  assert.throws(() => readShapes(excess, size));
});

test('the heights of a tall block come through on all five shapes', () => {
  const tall = [50, 500, 50];
  const made = new MeshBuilder(tall[1])
    .box(0.125, 250, 0, 20, 500, 20)
    .beam([-5, 3, 0], [5, 415.5, 0], 1, 1)
    .cylinder([2, 0, 3], [2, 499, 3], 2, 1)
    .ellipsoid([-2, 300, 2], [2, 180.25, 1])
    .extrusion([[-4, 1], [3, -4], [1, 3]], 1, 499.984375)
    .finish();
  const bytes = new Uint8Array(made.buffer);
  assert.deepEqual(readShapes(bytes, tall).shapes.map(({ values }) => values), [
    [0.125, 250, 0, 20, 500, 20], [-5, 3, 0, 5, 415.5, 0, 1, 1], [2, 0, 3, 2, 499, 3, 2, 1], [-2, 300, 2, 2, 180.25, 1], [1, 499.984375, -4, 1, 3, -4, 1, 3],
  ]);
  // One line decides, and the writer, the rule and the reader all go by it.
  for (const height of [127, 128]) {
    const bytes = new Uint8Array(new MeshBuilder(height).box(0, height / 2, 0, 1, height, 1).finish().buffer);
    assert.equal(readShapes(bytes, [20, height, 20]).shapes[0].values[4], height);
  }
});

test('a box can be a stack of open rooms, and nothing else can', () => {
  const bytes = new Uint8Array(new MeshBuilder(32).box(0, 14, 0, 16, 28, 16, 0xffffff, 'rooms').finish().buffer);
  const { shapes, triangles } = readShapes(bytes, size);
  assert.deepEqual([shapes[0].finish, triangles], [5, 12]);
  // Whoever has only the preview of it sees windows, which a node lets through.
  assert.deepEqual(unpack(pack(shapes, size), size).map(({ kind, finish }) => [kind, finish]), [[0, 4]]);
  for (const draw of [(mesh) => mesh.beam([0, 0, 0], [0, 9, 0], 1, 1, 0, 'rooms'), (mesh) => mesh.cylinder([0, 0, 0], [0, 9, 0], 1, 1, 0, 'rooms'), (mesh) => mesh.ellipsoid([0, 5, 0], [1, 1, 1], 0, 'rooms')]) assert.throws(() => draw(new MeshBuilder(32)), /only a box can be made of rooms/);
  assert.throws(() => new MeshBuilder(32).sheet({ size: [1, 1], color: '#405060', far: 'rooms' }), /unknown far, choose matte, metal, glass, emissive, windows$/);
  const forged = bytes.slice();
  forged[0] = 3;
  assert.throws(() => readShapes(forged, size));
});

test('a shape is painted with a sheet of its own mesh, and what is on it comes after the shapes', () => {
  const mesh = new MeshBuilder(6), other = new MeshBuilder(6);
  const look = { size: [2, 3], color: '#102030', paint: [{ text: ['A', 1, 1, 90], color: '#ffffff' }], note: 'caf\u00e9 \u{1f600}' };
  const plain = mesh.sheet({ size: [1, 1], color: '#405060' }), panes = mesh.sheet({ ...look, far: 'windows' });
  mesh.box(0, 1, 0, 2, 2, 2, 0x405060, plain).box(0, 1, 0, 1, 1, 1, 0xffffff, panes).box(0, 1, 0, 1, 1, 1, 0xffffff, 'metal');
  const bytes = new Uint8Array(mesh.finish().buffer);
  assert.deepEqual(readShapes(bytes, [20, 6, 20]).shapes.map(({ finish, sheet = 0 }) => [finish, sheet]), [[0, 1], [4, 2], [1, 0]]);
  const { shapes, text } = cutPaint(bytes);
  assert.equal(shapes.length, 3 * 18);
  assert.deepEqual(JSON.parse(text), [{ size: [1, 1], color: '#405060' }, { ...look, far: 'windows' }]);
  assert.equal(cutPaint(shapes).text, undefined);

  const refused = (draw, message) => { const mesh = new MeshBuilder(6); assert.throws(() => draw(mesh), message); assert.throws(() => mesh.finish(), message, 'the drawing is spoilt'); };
  refused((mesh) => mesh.box(0, 1, 0, 1, 1, 1, 0, other.sheet(look)), /unknown finish, choose .* or a sheet of this mesh/);
  refused((mesh) => mesh.sheet('brick'), /expected an object/);
  refused((mesh) => mesh.sheet({ ...look, far: 'brick' }), /unknown far/);
  refused((mesh) => { for (let i = 0; i < 6; i++) mesh.sheet(look); }, /at most 5 sheets/);
  refused((mesh) => mesh.sheet({ ...look, note: 'x'.repeat(65536) }), /at most 65536 characters/);
  // A mesh without a shape has no paint either, for then there is nothing to draw.
  const empty = new MeshBuilder(6);
  empty.sheet(look);
  assert.equal(empty.finish().buffer.byteLength, 0);
});
