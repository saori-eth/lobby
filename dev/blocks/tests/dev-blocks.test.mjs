// Holds the eight development folders to what they are meant to be: each draws the outside it is
// known to draw (for the six oldest, the one it drew before it became one program), stays inside
// its box, names only plain files, and carries copies of the shared files that are equal to their
// masters in ../lib. The starter, which is copied and then given another size, is held to more sizes.
//
//   node --test dev/blocks/tests/dev-blocks.test.mjs
//
// The outsides are drawn by ../check-outside.mjs, which is a development check and not the host's
// wall. The last tests here hold that check itself to a few folders that are wrong on purpose.
import assert from 'node:assert/strict';
import { lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { checkFolder, readBlock } from '../check-outside.mjs';

const BLOCKS = join(dirname(fileURLToPath(import.meta.url)), '..');

/**
 * What each folder is: its box, the vertices and triangles of its outside (for the six oldest as
 * they were counted before the folders became programs), whether it has an inside, and the files of
 * ../lib it carries a copy of.
 */
const FOLDERS = {
  street: { size: [19, 22, 24], vertices: 7160, triangles: 4096, inside: true, copies: [] },
  rave: { size: [18, 8, 24], vertices: 24928, triangles: 19984, inside: true, copies: ['sandbox.js', 'studio.js'] },
  mulholland: { size: [24, 14, 16], vertices: 27631, triangles: 19836, inside: true, copies: ['sandbox.js', 'sound.js', 'studio.js'] },
  penthouse: { size: [16, 6, 12], vertices: 11978, triangles: 7352, inside: true, copies: ['sandbox.js', 'sound.js', 'studio.js'] },
  rainforest: { size: [20, 22, 20], vertices: 33808, triangles: 25036, inside: true, copies: ['sandbox.js', 'sound.js', 'studio.js'] },
  sample: { size: [6, 3, 6], vertices: 961, triangles: 712, inside: false, copies: [] },
  plate: { size: [8, 4, 8], vertices: 415, triangles: 456, inside: true, copies: [] },
  starter: { size: [12, 6, 12], vertices: 3083, triangles: 3712, inside: true, copies: [] },
};

/** Every entry under a folder, as its path from the folder, without following a link. */
function entries(dir, under = '') {
  return readdirSync(join(dir, under), { withFileTypes: true }).flatMap((entry) => {
    const path = under ? `${under}/${entry.name}` : entry.name;
    return entry.isDirectory() ? [path, ...entries(dir, path)] : [path];
  });
}

test('the folders under dev/blocks are the eight, lib and tests', () => {
  const folders = readdirSync(BLOCKS, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort();
  assert.deepEqual(folders, [...Object.keys(FOLDERS), 'lib', 'tests'].sort());
});

for (const [name, expected] of Object.entries(FOLDERS)) {
  const dir = join(BLOCKS, name);

  test(`${name}: block.json names plain files that exist, and the folder holds no link and no description but block.json`, () => {
    const block = readBlock(dir);
    assert.deepEqual(block.size, expected.size);
    assert.equal(block.main, 'main.js');
    for (const path of block.files) assert.ok(lstatSync(join(dir, path)).isFile(), `${path} is a plain file`);
    for (const path of entries(dir)) assert.ok(!lstatSync(join(dir, path)).isSymbolicLink(), `${path} is not a link`);
    assert.deepEqual(entries(dir).filter((path) => path.endsWith('.json')), ['block.json'], 'block.json is the only description in the folder');
    // The preview's entry is in the folder and is no part of the program.
    assert.ok(!block.files.includes('program.js'));
  });

  test(`${name}: every copy of a file of lib is equal to its master`, () => {
    const block = readBlock(dir);
    for (const file of expected.copies) {
      assert.ok(block.files.includes(file), `block.json names ${file}`);
      assert.ok(readFileSync(join(dir, file)).equals(readFileSync(join(BLOCKS, 'lib', file))), `${name}/${file} is not equal to lib/${file}: copy the master over it`);
    }
    // A file with a master's name that is not meant to be a copy would drift unseen.
    for (const file of readdirSync(join(BLOCKS, 'lib'))) {
      if (!expected.copies.includes(file)) assert.ok(!entries(dir).includes(file), `${name}/${file} has the name of a file of lib and is not held equal to it`);
    }
  });

  test(`${name}: the outside has ${expected.vertices} vertices and ${expected.triangles} triangles and stays inside its box`, async () => {
    const found = await checkFolder(dir);
    assert.equal(found.failed, null, found.failed?.message);
    assert.equal(found.refused, null, found.refused?.message);
    assert.equal(found.outside.vertices, expected.vertices);
    assert.equal(found.outside.triangles, expected.triangles);
    const [w, h, d] = expected.size;
    const { min, max } = found.outside.reach;
    assert.ok(min[0] >= -w / 2 && max[0] <= w / 2 && min[1] >= 0 && max[1] <= h && min[2] >= -d / 2 && max[2] <= d / 2, `reach ${min} to ${max}`);
    assert.deepEqual(found.exports.includes('outside'), true, 'main.js exports outside');
    assert.equal(found.exports.includes('init'), expected.inside, expected.inside ? 'main.js exports init' : 'main.js exports no init');
  });

  test(`${name}: the outside has the same counts and stays inside its box for other numbers of block.random()`, async () => {
    // At a visitor the generator starts from the name of the program's version, which this check does not know.
    for (const seed of [[0, 0, 0, 0], [255, 255, 255, 255], [1, 2, 3, 4], [0x9e, 0x37, 0x79, 0xb9]]) {
      const found = await checkFolder(dir, { seed });
      assert.equal(found.failed, null, found.failed?.message);
      assert.equal(found.refused, null, `seed ${seed}: ${found.refused?.message}`);
      assert.equal(found.outside.vertices, expected.vertices);
      assert.equal(found.outside.triangles, expected.triangles);
    }
  });
}

// ---- the starter at other sizes ----

/** Whether a wall stands in the middle of one side of a box: whether the mesh has a triangle there, 1 m up and at most 1 m in. */
function walled({ vertices, triangles, buffer }, size, side) {
  const position = new Float32Array(buffer, 0, 3 * vertices);
  const index = new Uint16Array(buffer, 20 * vertices, 3 * triangles);
  const along = side.endsWith('x') ? 0 : 2;
  const way = side.startsWith('+') ? 1 : -1;
  for (let t = 0; t < triangles; t++) {
    const corners = [0, 1, 2].map((n) => 3 * index[3 * t + n]);
    if (!corners.every((at) => way * position[at + along] > size[along] / 2 - 1)) continue;
    // Seen along the axis, the point is in the triangle if it lies on the same side of all three edges.
    // It is a hand's breadth beside the middle, where no edge of a wall runs.
    const turns = corners.map((at, n) => {
      const next = corners[(n + 1) % 3];
      const [ax, ay, bx, by] = [position[at + 2 - along] - 0.1, position[at + 1] - 1, position[next + 2 - along] - 0.1, position[next + 1] - 1];
      return Math.sign(ax * by - bx * ay);
    });
    if (turns[0] !== 0 && turns[0] === turns[1] && turns[1] === turns[2]) return true;
  }
  return false;
}

test('starter: at any size, and with its gate in any side, the outside stays in its box and is open on that side alone', async () => {
  const main = readFileSync(join(BLOCKS, 'starter', 'main.js'), 'utf8');
  const line = "const FRONT = '+z';";
  assert.ok(main.includes(line), `main.js has the line ${line}`);
  for (const size of [[6, 4, 6], [6, 20, 60], [60, 4, 6], [13, 7, 31], [60, 20, 60]]) {
    for (const front of ['+z', '-z', '+x', '-x']) {
      const found = await checkFolder(folder({ size }, { 'main.js': main.replace(line, `const FRONT = '${front}';`) }));
      assert.equal(found.failed?.message ?? found.refused?.message, undefined, `${size}, gate in ${front}`);
      assert.deepEqual(['+z', '-z', '+x', '-x'].filter((side) => !walled(found.outside, size, side)), [front], `${size}, gate in ${front}`);
    }
  }
});

// ---- the check itself ----

/** A folder of its own for one test, with a block.json and the files given. All of them are removed at the end. */
const made = [];
after(() => { for (const dir of made) rmSync(dir, { recursive: true, force: true }); });
function folder(block, files) {
  const dir = mkdtempSync(join(tmpdir(), 'mv-dev-blocks-'));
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
  assert.equal(kind(await run('export function outside(mesh) { mesh.push(); }')), 'unbalanced');
  assert.equal(kind(await run('export async function outside(mesh) { mesh.box(0, 1, 0, 2, 2, 2); }')), 'async');
  assert.equal(kind(await run('export function outside() { throw new Error("no"); }')), 'threw');
  assert.equal(kind(await run('export function outside(mesh) { for (let i = 0; i < 3000; i++) mesh.box(0, 1, 0, 1, 1, 1); }')), 'vertices');
  assert.equal(kind(await run('export const nothing = 1;')), 'no-program');
  assert.equal(kind(await run('export function outside(mesh) { mesh.box(0, 1, 0, 1 + Math.random(), 1, 1); }')), 'threw');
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
