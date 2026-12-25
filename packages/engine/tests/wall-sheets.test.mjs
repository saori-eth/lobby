// What the walls of a block are painted with: from what an author writes to what a page paints.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import './resolve-ts.mjs';
import '../sandbox/inside/writer.js';

const { WALL_BYTES, packWalls, sheetsOf, unpackWalls } = await import('../extras/block/WallSheets.ts');
const { compressExterior, expandExterior } = await import('../extras/block/ExteriorDetail.ts');
const { MeshBuilder } = globalThis.__mv_writer;

const BRICK = {
  size: [2.4, 1.2], color: '#7a4436', finish: 'satin',
  paint: [
    { ribs: [30, 2, 90], color: '#c9b8a0', raise: -1 },
    { line: [[60, 0], [60, 120]], width: 2, marks: [2, 28], every: 60, color: '#c9b8a0', raise: -1 },
  ],
};
const PANES = { size: [3.1, 3.15], far: 'windows', color: '#2c363b', finish: 'metal', paint: [{ area: [[20, 60], [135, 60], [135, 250], [20, 250]], color: '#ffffff', finish: 'glow' }] };
const SIGN = { size: [4, 1], once: true, far: 'emissive', color: '#101418', paint: [{ text: ['OPEN', 40, 20, 60], color: '#ff3355', finish: 'glow' }] };
const said = (...sheets) => sheetsOf(JSON.stringify(sheets));

test('what an author writes comes out of the drawing as it went in', async () => {
  const mesh = new MeshBuilder(8), [brick, panes, sign] = [BRICK, PANES, SIGN].map((look) => mesh.sheet(look));
  mesh.box(0, 4, 0, 8, 8, 8, 0x7a4436, brick).box(0, 4, 4, 6, 6, 0.2, 0xffd9a0, panes).box(0, 7, 4.2, 4, 1, 0.1, 0xff3355, sign);
  const { exterior, compressedBytes } = await compressExterior(new Uint8Array(mesh.finish().buffer));
  assert.equal(exterior.length, compressedBytes);
  assert.ok(compressedBytes < 300, `three sheets and three shapes take ${compressedBytes} bytes`);
  const { shapes, sheets } = await expandExterior(exterior);
  assert.equal(shapes.length, 3 * 18);
  assert.deepEqual(sheets, said(BRICK, PANES, SIGN));
  assert.deepEqual(sheets.map(({ wide, high, once, windows, made }) => [wide, high, once, windows, made]), [[240, 120, false, false, 'satin'], [310, 315, false, true, 'metal'], [400, 100, true, false, 'paint']]);
});

test('each mistake in a sheet is told in words, with where it is', async () => {
  for (const [sheet, message] of [
    [{ ...BRICK, size: undefined }, /the size of sheet 1 is how wide and how high it is in metres, each from 0.1 to 25/],
    [{ ...BRICK, size: [2, 26] }, /the size of sheet 1/],
    [{ ...BRICK, colour: '#000000' }, /sheet 1 has no field colour: use size, once, far, color, finish, paint/],
    [{ ...BRICK, color: 'red' }, /the color of sheet 1 is a colour like/],
    [{ ...BRICK, once: 1 }, /the once of sheet 1/],
    [{ ...BRICK, far: 'brick' }, /choose the far of sheet 1/],
    [{ ...BRICK, finish: 'skin' }, /choose the finish of sheet 1/],
    [{ ...BRICK, paint: 'red' }, /The paint is a list of strokes/],
    [{ ...BRICK, paint: [{ ribs: [30, 2], color: '#ffffff' }, { from: 'top', color: '#ffffff' }] }, /stroke 2 of sheet 1 has no from: a sheet is flat/],
    [{ ...BRICK, paint: [{ line: [[0, 0], [10, 10]], color: '#ffffff' }] }, /stroke 1 of sheet 1 is a line, so say its width/],
    [{ ...BRICK, paint: [7] }, /stroke 1 of sheet 1 is an object/],
  ]) assert.throws(() => said(sheet), message);
  assert.throws(() => said(...Array(6).fill(BRICK)), /at most 5 sheets/);
  const many = { ...BRICK, paint: Array(90).fill(BRICK.paint[0]) };
  assert.throws(() => said(many, many), /at most 160 strokes together, and not 180/);
  // A host says it in its verdict, and publishes nothing.
  const mesh = new MeshBuilder(8);
  mesh.box(0, 1, 0, 1, 1, 1, 0, mesh.sheet({ ...BRICK, color: 'red' }));
  const { compressedBytes, exterior, wrong } = await compressExterior(new Uint8Array(mesh.finish().buffer));
  assert.deepEqual([compressedBytes, exterior], [null, undefined]);
  assert.match(wrong, /the color of sheet 1/);
});

test('sheets that take more room than there is are refused', async () => {
  const random = (n) => Math.floor(Math.random() * n), look = (seed) => ({
    size: [25, 25], color: '#000000',
    paint: Array.from({ length: 32 }, () => ({ area: Array.from({ length: 24 }, () => [random(2500), random(2500)]), color: `#${random(2 ** 24).toString(16).padStart(6, '0')}`, note: undefined, soft: seed })),
  });
  const mesh = new MeshBuilder(8);
  for (let i = 0; i < 5; i++) mesh.box(0, 1, 0, 1, 1, 1, 0, mesh.sheet(look(i)));
  const { wrong } = await compressExterior(new Uint8Array(mesh.finish().buffer));
  assert.match(wrong, new RegExp(`the sheets take \\d+ bytes, and at most ${WALL_BYTES} are allowed`));
});

test('bytes of a stranger never throw, and give sheets that can be painted or none', () => {
  const good = packWalls(said(BRICK, PANES, SIGN));
  assert.equal(unpackWalls(good).length, 3);
  let read = 0;
  for (let n = 0; n < 4000; n++) {
    const bad = good.slice(0, 1 + Math.floor(Math.random() * good.length));
    for (let k = 0; k < 3; k++) bad[Math.floor(Math.random() * bad.length)] = Math.random() * 256;
    const sheets = unpackWalls(bad);
    read += sheets.length > 0;
    for (const { wide, high, strokes } of sheets) assert.ok(wide >= 10 && wide <= 2500 && high >= 10 && high <= 2500 && strokes.length <= 160);
  }
  assert.ok(read > 0, 'some of them are sheets still');
  assert.deepEqual([unpackWalls(new Uint8Array()), unpackWalls(new Uint8Array(WALL_BYTES + 1)), packWalls([]).length], [[], [], 0]);
});
