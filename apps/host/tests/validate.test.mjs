// `mv-host validate <folder>` and the host's check behind it (`src/check.ts`, `src/validate.ts`): the one
// verdict a folder gets, as it is printed and as the status says it. The command is run as a person runs
// it, in a process of its own, on the repository's own block folders (the starter and the tests' own) and on
// folders made here. The child that runs a program is the real one: these tests need a system with `/proc`, as a
// host does.

import assert from 'node:assert/strict';
import { mkdir, readFile, symlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { API_UNSAID, PROGRAM_API } from '../../../packages/engine/extras/host/HostFolder.ts';
import { checkedOf, notPassed, printable } from '../src/check.ts';
import { UNMADE_STATUS, report, validateFolder } from '../src/validate.ts';
import { BIN, OVERSIZED, run, tempDir } from './helpers.mjs';

/** The block folders of the repository: the starter, and the tests' own (packages/engine/tests/blocks). */
const FOLDERS = {
  starter: fileURLToPath(new URL('../../../dev/blocks/starter', import.meta.url)),
  sample: fileURLToPath(new URL('../../../packages/engine/tests/blocks/sample', import.meta.url)),
  plate: fileURLToPath(new URL('../../../packages/engine/tests/blocks/plate', import.meta.url)),
  tower: fileURLToPath(new URL('../../../packages/engine/tests/blocks/tower', import.meta.url)),
};

/** A folder with these files in it: each a text, or what block.json holds as a value to be written as JSON. */
async function folderOf(t, files) {
  const folder = join(await tempDir(t), 'block');
  for (const [path, said] of Object.entries(files)) {
    await mkdir(dirname(join(folder, path)), { recursive: true });
    await writeFile(join(folder, path), typeof said === 'string' ? said : JSON.stringify(said));
  }
  return folder;
}

/** `mv-host validate` on a folder of these files, with a block of 10 by 4 by 10 metres unless block.json is given. */
async function validate(t, files) {
  const folder = await folderOf(t, { 'block.json': { api: PROGRAM_API, size: [10, 4, 10] }, ...files });
  const ended = await run(t, BIN, ['validate', folder]);
  return { ...ended, lines: ended.out.split('\n'), folder };
}

const outsideOf = (body) => `export function outside(mesh, block) {\n${body}\n}\n`;

test('the block folders of the repository pass, each with the counts of its outside', async (t) => {
  const counts = {
    starter: [6504, 3252],
    sample: [1071, 800],
    plate: [483, 464],
    tower: [552, 276],
  };
  for (const [name, [vertices, triangles]] of Object.entries(counts)) {
    const ended = await run(t, BIN, ['validate', FOLDERS[name]]);
    assert.deepEqual([ended.status, ended.err], [0, ''], `${name}: ${ended.out}\n${ended.err}`);
    const lines = ended.out.split('\n');
    const block = JSON.parse(await readFile(join(FOLDERS[name], 'block.json'), 'utf8'));
    assert.equal(lines[0], 'outside: ok');
    const counted = new RegExp(`^  ${vertices} of 131072 vertices, ${triangles} of 65536 triangles, (\\d+) of 500 ms$`).exec(lines[1]);
    assert.ok(counted, `${name}: ${lines[1]}`);
    assert.ok(Number(counted[1]) >= 1 && Number(counted[1]) <= 500);
    const reach = new RegExp(`^  reaches ([0-9.]+) x ([0-9.]+) x ([0-9.]+) m of its ${block.size.join(' x ')} m box$`).exec(lines[2]);
    assert.ok(reach, `${name}: ${lines[2]}`);
    reach.slice(1).forEach((side, axis) => assert.ok(Number(side) > 0 && Number(side) <= block.size[axis], `${name}: ${lines[2]}`));
    // A program whose api is newer than a copy takes one that says none for carries its block.json.
    const files = block.files.length + (block.api > API_UNSAID && !block.files.includes('block.json') ? 1 : 0);
    assert.match(lines[3], /^  Compressed exterior uses \d+ of 16384 bytes\.$/);
    assert.match(lines[4], new RegExp(`^program: ${files} files?, \\d+ bytes; main\\.js exports outside( and init)?$`));
    assert.equal(lines.length, 6, ended.out);
    console.log(`      ${name}: ${lines[1].trim()}; ${lines[2].trim()}`);
  }
});

test('validate refuses a drawing above the compressed limit and says how much to remove', async (t) => {
  const result = await validate(t, { 'main.js': outsideOf(OVERSIZED) });
  assert.deepEqual([result.status, result.err], [1, ''], result.out);
  assert.equal(result.lines[0], 'outside: REFUSED after building (exterior-size)');
  const [, size, excess] = /Compressed exterior is (\d+) bytes, over the 16384-byte limit\. Reduce it by at least (\d+) bytes/.exec(result.out);
  assert.equal(Number(size) - Number(excess), 16384);
});

test('validate says what is wrong with a sheet that a wall is painted with', async (t) => {
  const result = await validate(t, { 'main.js': outsideOf("  mesh.box(0, 1, 0, 1, 1, 1, 0, mesh.sheet({ size: [2, 1], color: 'red' }));") });
  assert.deepEqual([result.status, result.lines[0]], [1, 'outside: REFUSED after building (sheet)'], result.out);
  assert.match(result.lines[1], /the color of sheet 1 is a colour like #/);
});

test('a program that draws is ok, with its counts, its reach and what its main file exports', async (t) => {
  const drawn = await validate(t, { 'main.js': outsideOf('  mesh.box(0, 0.5, 0, 1, 1, 1);') });
  assert.deepEqual([drawn.status, drawn.err], [0, '']);
  assert.match(drawn.lines[1], /^ {2}24 of 131072 vertices, 12 of 65536 triangles, \d+ of 500 ms$/);
  assert.match(drawn.lines[3], /^  Compressed exterior uses \d+ of 16384 bytes\.$/);
  assert.deepEqual([drawn.lines[0], drawn.lines[2], ...drawn.lines.slice(4)], [
    'outside: ok',
    '  reaches 1 x 1 x 1 m of its 10 x 4 x 10 m box',
    'program: 2 files, 99 bytes; main.js exports outside',
    '  main.js exports no init: the block has no inside',
  ]);

  // With an inside, which this check does not run, and with what the program logged while it drew.
  const both = await validate(t, {
    'block.json': { api: PROGRAM_API, size: [10, 4, 10], files: ['main.js', 'parts/lamp.js'] },
    'main.js': "import { lamp } from './parts/lamp.js';\nexport function outside(mesh) {\n  console.log('drawing', 1);\n  console.warn('a\\nb \\u001b[2J');\n  lamp(mesh);\n}\nexport function init() { throw new Error('never run'); }\nexport function frame() { throw new Error('never run'); }\n",
    'parts/lamp.js': 'export function lamp(mesh) {\n  mesh.box(0, 0.5, 0, 1, 1, 1);\n}\n',
  });
  assert.equal(both.status, 0, both.out);
  assert.match(both.lines[4], /^program: 3 files, \d+ bytes; main\.js exports outside and init$/);
  assert.deepEqual(both.lines.slice(5), [
    '  this check runs the outside alone: init, enter, frame and leave were not run',
    '  log: drawing 1',
    '  warn: a\\nb \\u001b[2J',
  ]);
});

test('a program with an inside and no outside is said to draw none, and passes', async (t) => {
  const none = await validate(t, { 'main.js': 'export function init() {}\n' });
  assert.deepEqual([none.status, none.err, none.lines], [0, '', [
    'outside: none',
    '  main.js exports no outside: the block has no look from the street',
    'program: 2 files, 52 bytes; main.js exports init',
    '  this check runs the outside alone: init, enter, frame and leave were not run',
  ]]);
});

test('each way an outside fails is status 1, with the kind in brackets and the place and reason under it', async (t) => {
  const cases = [
    ['not-finite', { 'main.js': outsideOf('  mesh.cylinder([0, 0, 0], [0, NaN, 0], 0.5, 0.5);') }, /^ {2}main\.js:2:8: cylinder\(\): .*finite/],
    ['threw', { 'main.js': outsideOf('  throw new Error("no lamp");') }, /^ {2}main\.js:2:9: no lamp$/],
    ['threw', { 'main.js': 'throw new Error("at the top");\nexport function outside() {}\n' }, /^ {2}main\.js:1:7: at the top$/],
    ['async', { 'main.js': 'export async function outside(mesh) {\n  mesh.box(0, 0.5, 0, 1, 1, 1);\n}\n' }, /^ {2}(main\.js(:\d+:\d+)?: )?.*promise/],
    ['import-unknown', { 'main.js': "import 'node:fs';\nexport function outside() {}\n" }, /^ {2}main\.js:1:1: .*node:fs/],
    ['import-unknown', { 'main.js': "import { readFileSync } from 'fs';\nexport function outside() {}\n" }, /^ {2}main\.js:1:1: .*'fs'|"fs"|fs/],
    ['file-missing', { 'main.js': "import './gone.js';\nexport function outside() {}\n" }, /^ {2}main\.js:1:1: .*gone\.js/],
    ['syntax', { 'main.js': 'export function outside( {\n' }, /^ {2}main\.js: /],
    ['no-program', { 'main.js': 'export const size = 3;\n' }, /^ {2}/],
    ['shapes', { 'main.js': outsideOf('  for(let i=0;i<4097;i++) mesh.box(0,1,0,1,1,1);') }, /^ {2}/],
    ['argument', { 'main.js': outsideOf('  mesh.sheet({ far: "brick" });') }, /^ {2}main\.js:2:8: sheet\(\): unknown far/],
    ['argument', { 'main.js': outsideOf("  mesh.box(0, 0.5, 0, 1, 1, 1, { sparkle: true });") }, /^ {2}main\.js:2:8: box\(\): /],
  ];
  for (const [kind, files, reason] of cases) {
    const ended = await validate(t, files);
    assert.deepEqual([ended.status, ended.err, ended.lines[0]], [1, '', `outside: FAILED while running (${kind})`], ended.out);
    assert.match(ended.lines[1], reason, ended.out);
    assert.equal(ended.lines.length, 2, ended.out);
    console.log(`      ${kind}: ${ended.lines[1].trim()}`);
  }
});

test('an outside that does not end is ended by the clock within two seconds, and so is a file that never finishes loading', async (t) => {
  for (const files of [
    { 'main.js': outsideOf('  for (;;) {}') },
    { 'main.js': 'for (;;) {}\nexport function outside() {}\n' },
    { 'main.js': 'await new Promise(() => {});\nexport function outside() {}\n' },
  ]) {
    const started = performance.now();
    const ended = await validate(t, files);
    const took = performance.now() - started;
    assert.deepEqual([ended.status, ended.lines[0]], [1, 'outside: FAILED while running (clock)'], ended.out);
    assert.match(ended.lines[1], /^ {2}\S/);
    console.log(`      the command took ${Math.round(took)} ms in all: ${ended.lines[1].trim()}`);
    assert.ok(took < 4000, `the command took ${Math.round(took)} ms`);
  }
});

test('a mesh that leaves the box is refused, including a single step over', async (t) => {
  const refused = await validate(t, { 'main.js': outsideOf('  mesh.box(0, 2.15, 0, 1, 4.3, 1);') });
  assert.deepEqual([refused.status, refused.err, refused.lines[0]], [1, '', 'outside: REFUSED after building (mesh-outside)'], refused.out);
  assert.match(refused.lines[1], /^ {2}shape 1 \(box\) is 0\.\d{4} m beyond the high face of the block's box along y$/);
  assert.equal(refused.lines.length, 2, 'the refusal was said twice');
  console.log(`      ${refused.lines[1].trim()}`);
  // Rounding the height up to the next fixed-point step takes it outside.
  const hair = await validate(t, { 'main.js': outsideOf('  mesh.box(0, 2.001, 0, 1, 4.002, 1);') });
  assert.deepEqual([hair.status, hair.lines[0]], [1, 'outside: REFUSED after building (mesh-outside)'], hair.out);
});

test('a folder that cannot be used is status 2: a line for each thing wrong, each with its file, and no program is run', async (t) => {
  const marker = join(await tempDir(t), 'ran');
  const main = outsideOf('  mesh.box(0, 0.5, 0, 1, 1, 1);');
  const two = { api: PROGRAM_API, size: [10, 4, 10], files: ['main.js', 'parts/lamp.js'] };

  const missing = await validate(t, { 'block.json': two, 'main.js': main });
  assert.deepEqual([missing.status, missing.err, missing.lines], [2, '', ['parts/lamp.js: there is no such file in the folder']]);

  const linked = await folderOf(t, { 'block.json': two, 'main.js': main, 'elsewhere.js': 'export const lamp = 1;\n' });
  await mkdir(join(linked, 'parts'));
  await symlink(join(linked, 'elsewhere.js'), join(linked, 'parts/lamp.js'));
  const link = await run(t, BIN, ['validate', linked]);
  assert.deepEqual([link.status, link.err, link.out], [2, '', 'parts/lamp.js: it is a link, or lies in a folder that is one, and a link is not followed wherever it leads: put a copy in its place']);

  const empty = await validate(t, { 'block.json': two, 'main.js': main, 'parts/lamp.js': '' });
  assert.deepEqual([empty.status, empty.lines], [2, ['parts/lamp.js: the file has 0 bytes, and a file of a program has 1 to 16777216']]);

  const none = await run(t, BIN, ['validate', await folderOf(t, { 'main.js': main })]);
  assert.deepEqual([none.status, none.out], [2, 'block.json: there is no such file in the folder']);

  const several = await validate(t, { 'block.json': { size: [10, 4], main: '../main.js', scene: 1 }, 'main.js': main });
  assert.deepEqual([several.status, several.lines], [2, [
    'block.json: "scene" is not a member a block.json has, which are "size", "main", "files", "api" and "sleeps"',
    'block.json: "size" must be [x, y, z] in whole metres, each at least 1, x and z at most 232, and y at most 64 or 10 times the longer of x and z, whichever is more, up to 500, and is [10,4]',
    'block.json: the path "../main.js" has a part that is . or .., and a path names a file in the folder plainly',
  ]]);

  // A path that is no folder is a call that is refused, which is said as every refusal is.
  const absent = await run(t, BIN, ['validate', marker]);
  assert.deepEqual([absent.status, absent.out, absent.err], [2, '', `mv-host: ${marker} is not a folder`]);
});

test('a check that could not be made is no verdict: it is said on standard error and the status is 4', async (t) => {
  const folder = await folderOf(t, { 'block.json': { api: PROGRAM_API, size: [10, 4, 10] }, 'main.js': outsideOf('  mesh.box(0, 0.5, 0, 1, 1, 1);') });
  const [out, err] = [[], []];
  const unmade = async () => ({ done: Promise.reject(new Error('this system shows no process under /proc, and a child that cannot be watched is not started')), stop() {}, pid: 0 });
  const status = await validateFolder(folder, (line) => out.push(line), (line) => err.push(line), unmade);
  assert.deepEqual([status, UNMADE_STATUS, out], [4, 4, []]);
  assert.deepEqual(err, ['mv-host: the check could not be made: this system shows no process under /proc, and a child that cannot be watched is not started']);
});

test('what comes out of the child is printed as what it should be or not at all', () => {
  // A kind that is no kind, a file and a message with what a terminal acts on, and a place that is half known.
  const hostile = { is: 'failed', kind: 'threw)\u001b[2J (x', message: 'one\ntwo\u0007\u009b31m\u2028', file: 'a\u001b.js', line: 3 };
  assert.deepEqual(notPassed(hostile), {
    verdict: 'outside: FAILED while running (ended)',
    reason: 'a\\u001b.js:3: one\\ntwo\\u0007\\u009b31m\\u2028',
  });
  assert.deepEqual(notPassed({ is: 'failed', kind: 'clock', message: 'no answer in 500 ms' }), { verdict: 'outside: FAILED while running (clock)', reason: 'no answer in 500 ms' });
  assert.deepEqual(notPassed({ is: 'failed', kind: 'syntax', message: 'Unexpected token', file: 'main.js' }).reason, 'main.js: Unexpected token');
  assert.deepEqual(notPassed({ is: 'refused', code: 'mesh-length', message: 'the mesh is 7 bytes' }), { verdict: 'outside: REFUSED after building (mesh-length)', reason: 'the mesh is 7 bytes' });
  assert.equal(notPassed({ is: 'none' }), undefined);
  assert.equal(printable('plain text, with ü and €'), 'plain text, with ü and €');

  // What a host is told: one line, or what was drawn.
  assert.deepEqual(checkedOf({ verdict: hostile, inside: false, ms: 0, log: [] }), { errors: ['outside: FAILED while running (ended): a\\u001b.js:3: one\\ntwo\\u0007\\u009b31m\\u2028'] });
  assert.deepEqual(checkedOf({ verdict: { is: 'none' }, inside: true, ms: 3, log: [] }), { errors: [], outside: null, inside: true });
  const reach = new Float32Array([4.5, 0, 4.5, 5.5, 1, 5.5]);
  assert.deepEqual(
    checkedOf({ verdict: { is: 'drawn', vertices: 24, triangles: 12, raw: new Uint8Array(552), reach }, inside: false, ms: 12.5, log: [] }),
    { errors: [], outside: { vertices: 24, triangles: 12, ms: 12.5, reach: [4.5, 0, 4.5, 5.5, 1, 5.5] }, inside: false },
  );

  // The lines of a verdict that ran over the time are whole milliseconds, rounded up, and a log line is printable.
  const lines = report(
    { files: ['main.js'], errors: [], size: [10, 4, 10], main: 'main.js' },
    1,
    { verdict: { is: 'drawn', vertices: 0, triangles: 0, raw: new Uint8Array(0), reach: [0, 0, 0, 0, 0, 0] }, inside: false, ms: 0.2, log: [[2, 'x\u001by'], [7, 'odd level']] },
    { vertices: 131072, triangles: 65536, ms: 500 },
  );
  assert.deepEqual(lines, [
    'outside: ok',
    '  0 of 131072 vertices, 0 of 65536 triangles, 1 of 500 ms',
    '  reaches 0 x 0 x 0 m of its 10 x 4 x 10 m box',
    'program: 1 file, 1 byte; main.js exports outside',
    '  main.js exports no init: the block has no inside',
    '  error: x\\u001by',
    '  log: odd level',
  ]);
});

test('whoever does not say for which version of the contract they wrote is told so, and the folder is served all the same', async (t) => {
  const main = outsideOf('  mesh.box(0, 0.5, 0, 1, 1, 1);');
  const ended = await validate(t, { 'block.json': { size: [10, 4, 10] }, 'main.js': main });
  // It is served all the same: the check decides.
  assert.deepEqual([ended.status, ended.lines[0]], [0, 'outside: ok']);
  assert.match(ended.out.trimEnd().split('\n').at(-1), /^note: block\.json does not say which version /);
});
