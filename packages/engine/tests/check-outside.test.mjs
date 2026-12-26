// Holds ./check-outside.mjs, the check that draws a folder's outside with Node, to the block folders the tests use
// (./blocks) and to folders that are wrong on purpose. Each fixture draws the outside it is known to draw, for any
// numbers of block.random(), stays inside its box and names only plain files. Other tests count on these outsides:
// the host's check is held to the same bytes (hostside-outside.test.mjs), and so is `mv-host validate`
// (apps/host/tests/validate.test.mjs). Run it with `node --test 'packages/engine/tests/*.test.mjs'`.

import assert from 'node:assert/strict';
import { lstatSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { checkFolder, readBlock } from './check-outside.mjs';

const BLOCKS = fileURLToPath(new URL('./blocks', import.meta.url));

/** What each fixture is: its box, the full geometry costs of its outside, and whether it has an inside. */
const FOLDERS = {
  sample: { size: [6, 3, 6], vertices: 1071, triangles: 800, inside: false },
  plate: { size: [8, 4, 8], vertices: 483, triangles: 464, inside: true },
  tower: { size: [10, 14, 10], vertices: 552, triangles: 276, inside: true },
};

/** Every entry under a folder, as its path from the folder, without following a link. */
function entries(dir, under = '') {
  return readdirSync(join(dir, under), { withFileTypes: true }).flatMap((entry) => {
    const path = under ? `${under}/${entry.name}` : entry.name;
    return entry.isDirectory() ? [path, ...entries(dir, path)] : [path];
  });
}

test('the fixtures are the folders named here', () => {
  assert.deepEqual(readdirSync(BLOCKS).sort(), Object.keys(FOLDERS).sort());
});

for (const [name, expected] of Object.entries(FOLDERS)) {
  const dir = join(BLOCKS, name);

  test(`${name}: block.json names plain files that exist, and the folder holds no link and nothing but the program`, () => {
    const block = readBlock(dir);
    assert.deepEqual(block.size, expected.size);
    assert.equal(block.main, 'main.js');
    for (const path of block.files) assert.ok(lstatSync(join(dir, path)).isFile(), `${path} is a plain file`);
    for (const path of entries(dir)) assert.ok(!lstatSync(join(dir, path)).isSymbolicLink(), `${path} is not a link`);
    assert.deepEqual(entries(dir).filter((path) => lstatSync(join(dir, path)).isFile()).sort(), ['block.json', ...block.files].sort());
  });

  test(`${name}: the outside has ${expected.vertices} vertices and ${expected.triangles} triangles and stays inside its box, for any numbers of block.random()`, async () => {
    const [w, h, d] = expected.size;
    // At a visitor the generator starts from the name of the program's version, which this check does not know.
    for (const seed of [undefined, [0, 0, 0, 0], [255, 255, 255, 255], [1, 2, 3, 4], [0x9e, 0x37, 0x79, 0xb9]]) {
      const found = await checkFolder(dir, { seed });
      assert.equal(found.failed, null, found.failed?.message);
      assert.equal(found.refused, null, `seed ${seed}: ${found.refused?.message}`);
      assert.deepEqual([found.outside.vertices, found.outside.triangles], [expected.vertices, expected.triangles]);
      const { min, max } = found.outside.reach;
      assert.ok(min[0] >= -w / 2 && max[0] <= w / 2 && min[1] >= 0 && max[1] <= h && min[2] >= -d / 2 && max[2] <= d / 2, `reach ${min} to ${max}`);
      assert.ok(found.exports.includes('outside'), 'main.js exports outside');
      assert.equal(found.exports.includes('init'), expected.inside, expected.inside ? 'main.js exports init' : 'main.js exports no init');
    }
  });
}

// ---- the check itself ----

/** A folder of its own for one test, with a block.json and the files given. All of them are removed at the end. */
const made = [];
after(() => { for (const dir of made) rmSync(dir, { recursive: true, force: true }); });
function folder(block, files) {
  const dir = mkdtempSync(join(tmpdir(), 'mv-check-outside-'));
  made.push(dir);
  if (block !== null) writeFileSync(join(dir, 'block.json'), JSON.stringify(block));
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  return dir;
}

test('the check: a folder that cannot be read is said so, by file', () => {
  assert.throws(() => readBlock(folder(null, {})), /block\.json: there is none/);
  assert.throws(() => readBlock(folder({ size: [4, 4, 4], things: [] }, { 'main.js': '' })), /"things" is not a member/);
  assert.throws(() => readBlock(folder({ main: 'main.js' }, { 'main.js': '' })), /"size" must be/);
  assert.throws(() => readBlock(folder({ size: [4, 4, 4], files: ['other.js'] }, { 'main.js': '', 'other.js': '' })), /must hold the main file/);
  assert.throws(() => readBlock(folder({ size: [4, 4, 4], files: ['main.js', '../x.js'] }, { 'main.js': '' })), /holds an empty part, \. or \.\./);
  assert.throws(() => readBlock(folder({ size: [4, 4, 4], files: ['main.js', 'gone.js'] }, { 'main.js': '' })), /gone\.js: there is no such file/);
  const linked = folder({ size: [4, 4, 4], files: ['main.js', 'lib.js'] }, { 'main.js': '', 'real.js': '' });
  symlinkSync('real.js', join(linked, 'lib.js'));
  assert.throws(() => readBlock(linked), /lib\.js: it is a link/);
});

test('the check: an outside that fails or is refused is said so, by its kind', async () => {
  const run = async (main, files = {}) => {
    const all = { 'main.js': main, ...files };
    return checkFolder(folder({ size: [4, 4, 4], files: Object.keys(all) }, all));
  };
  const kind = (found) => found.failed?.kind ?? found.refused?.code ?? 'ok';

  assert.equal(kind(await run('export function outside(mesh) { mesh.box(0, 1, 0, 2, 2, 2); }')), 'ok');
  // The origin is the middle of the floor: a box 2 m wide, with its middle 2 m along x, ends 1 m outside.
  assert.equal(kind(await run('export function outside(mesh) { mesh.box(2, 1, 0, 2, 2, 2); }')), 'mesh-outside');
  assert.equal(kind(await run('export function outside(mesh) { mesh.box(0, -1, 0, 1, 1, 1); }')), 'mesh-outside');
  assert.equal(kind(await run('export function outside(mesh) { mesh.box(0, 1, 0, NaN, 2, 2); }')), 'not-finite');
  assert.equal(kind(await run('export function outside(mesh) { mesh.extrusion([],0,1); }')), 'argument');
  assert.equal(kind(await run('export async function outside(mesh) { mesh.box(0, 1, 0, 2, 2, 2); }')), 'async');
  assert.equal(kind(await run('export function outside() { throw new Error("no"); }')), 'threw');
  assert.equal(kind(await run('export function outside(mesh) { for (let i = 0; i < 5000; i++) mesh.box(0, 1, 0, 1, 1, 1); }')), 'shapes');
  assert.equal(kind(await run('export const nothing = 1;')), 'no-program');
  assert.equal(kind(await run('export function outside(mesh) { mesh.box(0, 1, 0, 1 + (globalThis.__draw = (globalThis.__draw ?? 0) + 1) / 10, 1, 1); }')), 'threw');
  assert.equal(kind(await run('import "node:fs"; export function outside() {}')), 'import-unknown');
  assert.equal(kind(await run('import "./unlisted.js"; export function outside() {}')), 'file-missing');
  assert.equal(kind(await run('const canvas = new OffscreenCanvas(4, 4); export function outside() {}')), 'threw');

  // The inside's modules do not stand in the way: they are stand-ins, and init is never called.
  const both = await run(
    `import * as THREE from 'three'; import { uniform, float } from 'three/tsl'; import { scene, world } from 'mv'; import { half } from './lib/half.js';
     const time = uniform(0), up = new THREE.Vector3(0, 1, 0), tint = float(1).mul(time);
     export function init() { scene.add(new THREE.Mesh()); world.set({ exposure: 1 }); throw new Error('init is not run here'); }
     export function outside(mesh, block) { const [w, h, d] = block.size; mesh.box(0, half(h), 0, w * block.random(), h, d); }`,
    { 'lib/half.js': 'export const half = (n) => n / 2;' },
  );
  assert.equal(kind(both), 'ok');
  assert.deepEqual(both.exports, ['outside', 'init']);
  assert.equal(both.outside.vertices, 24);
});
