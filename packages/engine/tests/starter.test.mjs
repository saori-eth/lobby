// Holds the starter (dev/blocks/starter), the folder every new block begins as: whoever makes one copies it. It draws the outside it is known to draw, stays
// inside its box at every size it may be given, names only plain files, and its light is what it says. The outsides
// are drawn by ./check-outside.mjs. Run it with `node --test 'packages/engine/tests/*.test.mjs'`.

import assert from 'node:assert/strict';
import { lstatSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { checkFolder, readBlock } from './check-outside.mjs';
import './resolve-ts.mjs';

const { decodeShapes } = await import('../extras/block/ExteriorShapes.ts');

const STARTER = fileURLToPath(new URL('../../../dev/blocks/starter', import.meta.url));
/** Its box, and the full geometry costs of its outside. */
const KNOWN = { size: [12, 6, 12], vertices: 6504, triangles: 3252 };

/** Every entry under a folder, as its path from the folder, without following a link. */
function entries(dir, under = '') {
  return readdirSync(join(dir, under), { withFileTypes: true }).flatMap((entry) => {
    const path = under ? `${under}/${entry.name}` : entry.name;
    return entry.isDirectory() ? [path, ...entries(dir, path)] : [path];
  });
}

const made = [];
after(() => { for (const dir of made) rmSync(dir, { recursive: true, force: true }); });
/** A folder of its own for one test, with a block.json and the files given. All of them are removed at the end. */
function folder(block, files) {
  const dir = mkdtempSync(join(tmpdir(), 'mv-starter-'));
  made.push(dir);
  writeFileSync(join(dir, 'block.json'), JSON.stringify(block));
  for (const [path, text] of Object.entries(files)) writeFileSync(join(dir, path), text);
  return dir;
}

test('starter: block.json names plain files that exist, and the folder holds no link and no description but block.json', () => {
  const block = readBlock(STARTER);
  assert.deepEqual(block.size, KNOWN.size);
  assert.equal(block.main, 'main.js');
  for (const path of block.files) assert.ok(lstatSync(join(STARTER, path)).isFile(), `${path} is a plain file`);
  for (const path of entries(STARTER)) assert.ok(!lstatSync(join(STARTER, path)).isSymbolicLink(), `${path} is not a link`);
  assert.deepEqual(entries(STARTER).filter((path) => path.endsWith('.json')), ['block.json'], 'block.json is the only description in the folder');
});

test(`starter: the outside has ${KNOWN.vertices} vertices and ${KNOWN.triangles} triangles and stays inside its box, for any numbers of block.random()`, async () => {
  const [w, h, d] = KNOWN.size;
  // At a visitor the generator starts from the name of the program's version, which this check does not know.
  for (const seed of [undefined, [0, 0, 0, 0], [255, 255, 255, 255], [1, 2, 3, 4], [0x9e, 0x37, 0x79, 0xb9]]) {
    const found = await checkFolder(STARTER, { seed });
    assert.equal(found.failed, null, found.failed?.message);
    assert.equal(found.refused, null, `seed ${seed}: ${found.refused?.message}`);
    assert.deepEqual([found.outside.vertices, found.outside.triangles], [KNOWN.vertices, KNOWN.triangles]);
    const { min, max } = found.outside.reach;
    assert.ok(min[0] >= -w / 2 && max[0] <= w / 2 && min[1] >= 0 && max[1] <= h && min[2] >= -d / 2 && max[2] <= d / 2, `reach ${min} to ${max}`);
    assert.ok(found.exports.includes('outside') && found.exports.includes('init'), 'main.js exports outside and init');
  }
});

test('starter: at any size the outside stays in its box and looks the same from all four sides', async () => {
  const files = Object.fromEntries(['main.js', 'room.js', 'light.js'].map((name) => [name, readFileSync(join(STARTER, name), 'utf8')]));
  assert.ok(files['main.js'].includes("const FRONT = '+z';"), 'main.js has the line a page writes the front into');
  for (const size of [[6, 4, 6], [6, 20, 60], [60, 4, 6], [13, 7, 31], [60, 64, 60]]) {
    const found = await checkFolder(folder({ size, files: Object.keys(files) }, files));
    assert.equal(found.failed?.message ?? found.refused?.message, undefined, String(size));
    const shapes = decodeShapes(new Uint8Array(found.outside.buffer), size[1]);
    const [body, ...rest] = shapes;
    assert.ok(body.values.slice(3).every((side, axis) => side > (size[axis] * 28) / 31), `${size}: the body fills its box`);
    // A box by its middle and sides, a beam by its two ends in either order. Places are kept in steps of 1/256 m,
    // so two that are across from each other may be a step off.
    const near = (a, b) => a.every((n, at) => Math.abs(n - b[at]) <= 1 / 128);
    const same = (one, { kind, values }) => one.kind === kind && (kind !== 1 ? near(one.values, values)
      : near(one.values, values) || near([...one.values.slice(3, 6), ...one.values.slice(0, 3), ...one.values.slice(6)], values));
    const turned = ({ kind, values: v }, sx, sz) => ({ kind, values: kind !== 1 ? [sx * v[0], v[1], sz * v[2], ...v.slice(3)] : [sx * v[0], v[1], sz * v[2], sx * v[3], v[4], sz * v[5], ...v.slice(6)] });
    for (const shape of rest) {
      for (const [sx, sz] of [[-1, 1], [1, -1]]) assert.ok(rest.some((other) => same(turned(shape, sx, sz), other)), `${size}: the ${shape.kind === 1 ? 'beam' : 'solid'} at ${shape.values.slice(0, 3)} has one across from it`);
    }
  }
});

test('starter: its light is what a closed box gives, round after round', async () => {
  const { bake } = await import(pathToFileURL(join(STARTER, 'light.js')).href);
  // Every place glows 1 and sees nothing but other places: it receives 1, and with half thrown back 1 + 1/2 + 1/4 ...
  for (const [back, rounds, expected] of [[0, 1, 1], [0.5, 5, 1.9375]]) {
    const { texels, at } = bake([12, 6, 9], () => [1, 1, 1], () => [back, back, back], { N: 8, rounds });
    for (let i = 0; i < texels.length; i += 4) assert.ok(Math.abs(texels[i] - expected) < 1e-4, `${back}: a place receives ${texels[i]}`);
    assert.ok(Math.abs(at(1, 0)[1] - (1 + back * expected)) < 1e-4, `${back}: the floor gives ${at(1, 0)}`);
  }
});
