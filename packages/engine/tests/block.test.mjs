// Every rule of a block's folder (../extras/host/HostFolder.ts): what a block.json may say, which files it may name,
// what each file may be, and what a folder that keeps the rules is packed as. Run it with
// `node --test 'packages/engine/tests/*.test.mjs'`. The packing is the real one (../wasm/mv_client_web), and the
// folders at the end are the starter (dev/blocks/starter) and the tests' own (./blocks).

import './resolve-ts.mjs';

import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { test } from 'node:test';

const block = await import('../extras/host/HostFolder.ts');
const client = await import('../wasm/mv_client_web.js');
client.initSync({ module: readFileSync(new URL('../wasm/mv_client_web_bg.wasm', import.meta.url)) });

const { BLOCK_FILE, BLOCK_FILE_LIMIT, DEFAULT_MAIN, MAX_FILES, MAX_FILE_BYTES, MAX_HEIGHT_M, MAX_PATH_BYTES, MAX_PROGRAM_BYTES, MAX_SIDE_M, mostHeight } = block;

const bytesOf = (text) => new TextEncoder().encode(text);

/** How often the packing was asked, so that a test can say it was not. */
let packs = 0;
const FORMAT = block.createBlockFormat((...given) => {
  packs += 1;
  return client.packProgram(...given);
});

/** What the format makes of a folder: `said` is its block.json, as text or as what is written as JSON, and `files` its other files as text, bytes or why they have none. */
function load(said, files = {}) {
  const given = new Map([[BLOCK_FILE, typeof said === 'string' ? bytesOf(said) : said instanceof Uint8Array ? said : bytesOf(JSON.stringify(said))]]);
  for (const [path, file] of Object.entries(files)) given.set(path, typeof file === 'string' ? bytesOf(file) : file);
  return FORMAT.load(given);
}

/** The lines a block.json alone is refused with. */
const refused = (said) => {
  const before = packs;
  const reading = load(said, { 'main.js': '// main' });
  assert.equal(packs, before, 'a block.json that is refused reached the packing');
  assert.equal(reading.manifest, undefined);
  assert.deepEqual(reading.files, [], 'a block.json that is refused names files to watch');
  assert.deepEqual(FORMAT.names(bytesOf(typeof said === 'string' ? said : JSON.stringify(said))), [], 'a block.json that is refused names files to read');
  return reading.errors;
};

const SIZE_RULE = `[x, y, z] in whole metres, each at least 1, x and z at most ${MAX_SIDE_M}, and y at most 64 or 10 times the longer of x and z, whichever is more, up to ${MAX_HEIGHT_M}`;

test('the page holds a box that somebody draws to the height a host takes', async () => {
  const place = await import('../extras/block/BlockPlace.ts');
  for (const name of ['MAX_SIDE_M', 'MAX_HEIGHT_M', 'ANY_HEIGHT_M', 'MAX_SLENDER']) assert.equal(place[name], block[name], name);
  for (const [width, depth] of [[1, 1], [6, 6], [7, 3], [3, 7], [20, 12], [50, 50], [51, 8], [MAX_SIDE_M, MAX_SIDE_M]]) {
    assert.equal(place.mostHeight(width, depth), mostHeight(width, depth), `${width} by ${depth}`);
  }
});

test('the limits are the ones the manifest and the node hold a block to', () => {
  assert.deepEqual(
    [BLOCK_FILE, DEFAULT_MAIN, BLOCK_FILE_LIMIT, MAX_FILES, MAX_PATH_BYTES, MAX_FILE_BYTES, MAX_PROGRAM_BYTES, MAX_SIDE_M, MAX_HEIGHT_M],
    ['block.json', 'main.js', 262144, 1024, 128, 16777216, 67108864, 232, 500],
  );
  assert.deepEqual([[1, 1], [6, 7], [30, 12], [50, 1], [232, 232]].map(([x, z]) => mostHeight(x, z)), [64, 70, 300, 500, 500]);
  assert.deepEqual(
    [FORMAT.blockFile, FORMAT.blockFileLimit, FORMAT.fileLimit, FORMAT.totalLimit],
    ['block.json', BLOCK_FILE_LIMIT, MAX_FILE_BYTES, MAX_PROGRAM_BYTES],
  );
});

test('a block.json that is not text, not JSON or not one object is refused in one line', () => {
  assert.deepEqual(refused(Uint8Array.of(0x7b, 0xff, 0xfe, 0x7d)), ['block.json: it is not text in UTF-8']);
  const [line] = refused('{ "size": [6, 4, 6], ');
  assert.match(line, /^block\.json: it is not JSON: /);
  for (const said of ['[]', 'null', '7', '"main.js"', 'true']) {
    assert.deepEqual(refused(said), ['block.json: it must hold one object, as in { "size": [6, 4, 6], "main": "main.js", "files": ["main.js"] }'], said);
  }
  assert.match(refused('')[0], /^block\.json: it is not JSON: /);
});

test('a member a block.json does not have is refused by its name', () => {
  assert.deepEqual(refused({ size: [6, 4, 6], parts: [], name: 'a lamp' }), [
    'block.json: "parts" is not a member a block.json has, which are "size", "main", "files", "api" and "sleeps"',
    'block.json: "name" is not a member a block.json has, which are "size", "main", "files", "api" and "sleeps"',
  ]);
});

test('size is needed, and is three whole numbers in range before anything is packed', () => {
  assert.deepEqual(refused({ main: 'main.js' }), [`block.json: it has no "size", which is needed: the block's box as ${SIZE_RULE}`]);
  const wrong = [
    [6, 4],
    [6, 4, 6, 6],
    [0, 4, 6],
    [6, 0, 6],
    [6, 4, 0],
    [-6, 4, 6],
    [6.5, 4, 6],
    [6, 4, '6'],
    [6, null, 6],
    [MAX_SIDE_M + 1, 4, 6],
    [60, MAX_HEIGHT_M + 1, 60],
    [6, 65, 6],
    [7, 201, 20],
    [6, 4, MAX_SIDE_M + 1],
    // What 16 bits would cut to a box a block can have: 65542 is 6, and 65540 is 4.
    [65542, 4, 6],
    [6, 65540, 6],
    [6, 4, 1e300],
    '6x4x6',
    { x: 6, y: 4, z: 6 },
    6,
  ];
  for (const size of wrong) {
    const said = JSON.stringify(size);
    const shown = said.length > 80 ? `${said.slice(0, 77)}...` : said;
    assert.deepEqual(refused({ size }), [`block.json: "size" must be ${SIZE_RULE}, and is ${shown}`], said);
  }
  assert.deepEqual(refused('{ "size": [6, 4, NaN] }').length, 1, 'JSON has no NaN');

  // The largest box and the smallest are boxes, and y may be higher than x and z may be long.
  for (const size of [[1, 1, 1], [MAX_SIDE_M, MAX_HEIGHT_M, MAX_SIDE_M], [7, 200, 20], [6, 64, 6], [6, 4, 6]]) {
    const reading = load({ size }, { 'main.js': '// main' });
    assert.deepEqual([reading.errors, reading.size], [[], size]);
  }
});

test('main is main.js unless it is named, and files is the main file alone unless they are listed', () => {
  const plain = load({ size: [6, 4, 6] }, { 'main.js': '// main' });
  assert.deepEqual([plain.errors, plain.files, plain.main], [[], ['main.js'], 'main.js']);
  const named = load({ size: [6, 4, 6], main: 'src/lamp.js' }, { 'src/lamp.js': '// a lamp' });
  assert.deepEqual([named.errors, named.files, named.main], [[], ['src/lamp.js'], 'src/lamp.js']);
  assert.deepEqual(FORMAT.names(bytesOf(JSON.stringify({ size: [6, 4, 6], main: 'src/lamp.js' }))), ['src/lamp.js']);

  for (const main of [7, null, ['main.js'], { path: 'main.js' }, true]) {
    assert.deepEqual(refused({ size: [6, 4, 6], main }), [`block.json: "main" must be the path of the file that is run, and is ${JSON.stringify(main)}`]);
  }
  // What is wrong with main is said once, also beside a list of files.
  assert.deepEqual(refused({ size: [6, 4, 6], main: 7, files: ['a.js'] }), ['block.json: "main" must be the path of the file that is run, and is 7']);
});

test('files is a list of 1 to 1024 paths, each once, with the main file among them', () => {
  const size = [6, 4, 6];
  assert.deepEqual(refused({ size, files: [] }), ['block.json: "files" must be a list of 1 to 1024 paths, and is a list of 0']);
  assert.deepEqual(refused({ size, files: 'main.js' }), ['block.json: "files" must be a list of 1 to 1024 paths, and is "main.js"']);
  assert.deepEqual(refused({ size, files: ['main.js', 7] }), ['block.json: "files" must be a list of 1 to 1024 paths, and is a list of 2 that are not all text']);
  const many = Array.from({ length: MAX_FILES + 1 }, (_, at) => (at === 0 ? 'main.js' : `f${at}.js`));
  assert.deepEqual(refused({ size, files: many }), ['block.json: "files" must be a list of 1 to 1024 paths, and is a list of 1025']);
  assert.deepEqual(refused({ size, files: ['main.js', 'a.js', 'a.js'] }), ['block.json: "files" names "a.js" twice']);
  assert.deepEqual(refused({ size, files: ['a.js'] }), [
    'block.json: "files" must hold the main file, "main.js", which is the main file because "main" names no other',
  ]);
  assert.deepEqual(refused({ size, main: 'b.js', files: ['a.js'] }), ['block.json: "files" must hold the main file, "b.js"']);

  // The files are named in the order block.json lists them, and that is the order they are read in.
  const said = { size, main: 'b.js', files: ['c.js', 'b.js', 'a/a.js'] };
  assert.deepEqual(FORMAT.names(bytesOf(JSON.stringify(said))), ['c.js', 'b.js', 'a/a.js']);
  // 1024 files are a program as far as block.json goes.
  assert.equal(FORMAT.names(bytesOf(JSON.stringify({ size, files: many.slice(0, MAX_FILES) }))).length, MAX_FILES);
});

test('a path starts in the folder, stays in it and is at most 128 bytes, and no other is ever handed on', () => {
  const size = [6, 4, 6];
  const long = `${'a'.repeat(MAX_PATH_BYTES - 3)}.js`;
  const wrong = [
    ['', 'is empty'],
    ['a\\b.js', 'holds a \\, and a path uses / alone'],
    ['c:lamp.js', 'holds a :, which no path of a program may'],
    ['node:fs', 'holds a :, which no path of a program may'],
    ['a\nb.js', 'holds a control character'],
    ['a\u0000.js', 'holds a control character'],
    ['a\u007f.js', 'holds a control character'],
    ['a\u0085.js', 'holds a control character'],
    ['/etc/passwd', 'starts with /, and a path starts in the folder'],
    ['a//b.js', 'has an empty part (two / in a row, or a / at its end)'],
    ['parts/', 'has an empty part (two / in a row, or a / at its end)'],
    ['../secret.js', 'has a part that is . or .., and a path names a file in the folder plainly'],
    ['parts/../../secret.js', 'has a part that is . or .., and a path names a file in the folder plainly'],
    ['./main.js', 'has a part that is . or .., and a path names a file in the folder plainly'],
    ['parts/.', 'has a part that is . or .., and a path names a file in the folder plainly'],
    [`${long}s`, `is ${MAX_PATH_BYTES + 1} bytes long, and a path has at most ${MAX_PATH_BYTES}`],
    // The limit is in bytes of UTF-8: 43 letters of three bytes each are 129.
    ['€'.repeat(43), `is 129 bytes long, and a path has at most ${MAX_PATH_BYTES}`],
  ];
  for (const [path, why] of wrong) {
    assert.equal(block.pathProblem(path), why, JSON.stringify(path));
    const shown = JSON.stringify(path).length > 80 ? `${JSON.stringify(path).slice(0, 77)}...` : JSON.stringify(path);
    assert.deepEqual(refused({ size, files: ['main.js', path] }), [`block.json: the path ${shown} ${why}`]);
    assert.deepEqual(refused({ size, main: path }), [`block.json: the path ${shown} ${why}`]);
  }
  for (const path of ['main.js', 'parts/lamp.js', 'a b.js', '.hidden', '..a', 'a..', 'lämpchen.js', long, 'x', 'data.bin']) {
    assert.equal(block.pathProblem(path), null, path);
  }
  const reading = load({ size, main: long }, { [long]: '// a long name' });
  assert.deepEqual(reading.errors, []);
});

test('everything wrong with a block.json is said at once', () => {
  assert.deepEqual(refused({ size: [6, 4], main: 3, files: ['../a.js', '../a.js'], lights: 2 }), [
    'block.json: "lights" is not a member a block.json has, which are "size", "main", "files", "api" and "sleeps"',
    `block.json: "size" must be ${SIZE_RULE}, and is [6,4]`,
    'block.json: "main" must be the path of the file that is run, and is 3',
    'block.json: "files" names "../a.js" twice',
    'block.json: the path "../a.js" has a part that is . or .., and a path names a file in the folder plainly',
  ]);
});

test('a block.json that cannot be used is the one line of the reading, and names nothing to watch', () => {
  const why = {
    link: 'it is a link, or lies in a folder that is one, and a link is not followed wherever it leads: put a copy in its place',
    'not-a-file': 'it is not a plain file',
    'not-found': 'there is no such file in the folder',
    'is-a-directory': 'it is a folder, and not a file',
    'not-a-directory': 'a part of its path that has to be a folder is something else',
    'permission-denied': 'the system does not let this host read it',
    unreadable: 'it cannot be read',
  };
  for (const [kind, said] of Object.entries(why)) {
    assert.deepEqual(FORMAT.load(new Map([[BLOCK_FILE, { kind }]])), { files: [], errors: [`block.json: ${said}`] });
  }
  assert.deepEqual(FORMAT.load(new Map([[BLOCK_FILE, { kind: 'too-long', length: 300_000 }]])), {
    files: [],
    errors: ['block.json: it is 300000 bytes long, and may be at most 262144'],
  });
  assert.deepEqual(FORMAT.load(new Map()), { files: [], errors: ['block.json: it was not read'] });
});

test('every file that cannot be used is a line that begins with its path, and all of them are watched', () => {
  const said = { size: [6, 4, 6], files: ['main.js', 'a.js', 'b.js', 'c.js', 'd.js', 'e.js', 'f.js', 'g.js', 'h.js', 'i.js', 'j.js', 'k.js'] };
  const before = packs;
  const reading = load(said, {
    'main.js': '// main',
    'a.js': { kind: 'link' },
    'b.js': { kind: 'not-a-file' },
    'c.js': { kind: 'not-found' },
    'd.js': { kind: 'is-a-directory' },
    'e.js': { kind: 'not-a-directory' },
    'f.js': { kind: 'permission-denied' },
    'g.js': { kind: 'unreadable' },
    'h.js': { kind: 'too-long', length: MAX_FILE_BYTES + 1 },
    'i.js': { kind: 'not-read' },
    'j.js': '',
    // k.js was not handed over at all.
  });
  assert.deepEqual(reading, {
    files: said.files,
    errors: [
      'a.js: it is a link, or lies in a folder that is one, and a link is not followed wherever it leads: put a copy in its place',
      'b.js: it is not a plain file',
      'c.js: there is no such file in the folder',
      'd.js: it is a folder, and not a file',
      'e.js: a part of its path that has to be a folder is something else',
      'f.js: the system does not let this host read it',
      'g.js: it cannot be read',
      'h.js: it is 16777217 bytes long, and may be at most 16777216',
      'i.js: it was not read: the files before it are more than 67108864 bytes together already',
      'j.js: the file has 0 bytes, and a file of a program has 1 to 16777216',
      'k.js: it was not read',
    ],
  });
  assert.equal(packs, before, 'files that cannot be used reached the packing');
});

test('the files are at most 64 MiB together, counted as the folder holds them', () => {
  const most = new Uint8Array(MAX_FILE_BYTES).fill(47);
  const said = { size: [6, 4, 6], files: ['main.js', 'a.bin', 'b.bin', 'c.bin', 'd.bin'] };
  const before = packs;
  // Two files with the same bytes are one blob of a manifest, and two files of a folder.
  const over = load(said, { 'main.js': '/', 'a.bin': most, 'b.bin': most, 'c.bin': most, 'd.bin': most });
  assert.deepEqual(over.errors, [`block.json: the files it names are ${MAX_PROGRAM_BYTES + 1} bytes together, and a program has at most ${MAX_PROGRAM_BYTES}`]);
  assert.deepEqual(over.files, said.files);
  assert.equal(packs, before);

  // A reading that stopped at the budget says how far it got.
  const stopped = load({ size: [6, 4, 6], files: ['a.bin', 'main.js', 'b.bin'] }, { 'a.bin': most, 'main.js': most.subarray(1), 'b.bin': { kind: 'not-read' } });
  assert.deepEqual(stopped.errors, ['b.bin: it was not read: the files before it are more than 67108864 bytes together already']);

  // Exactly the budget is a program.
  const whole = load({ size: [6, 4, 6], files: ['main.js', 'a.bin', 'b.bin', 'c.bin'] }, { 'main.js': most, 'a.bin': most.map(() => 48), 'b.bin': most.map(() => 49), 'c.bin': most.map(() => 50) });
  assert.deepEqual(whole.errors, []);
});

test('what the packing itself refuses is a line about block.json', () => {
  // 1000 files with long paths are more than a manifest can list, though each rule of block.json is kept.
  const files = Array.from({ length: 1000 }, (_, at) => `${'p'.repeat(MAX_PATH_BYTES - 8)}${String(at).padStart(5, '0')}.js`);
  const given = Object.fromEntries(files.map((path, at) => [path, `// ${at}`]));
  const reading = load({ size: [6, 4, 6], main: files[0], files }, given);
  assert.equal(reading.manifest, undefined);
  assert.equal(reading.errors.length, 1);
  assert.match(reading.errors[0], /^block\.json: /);
  assert.deepEqual(reading.files, files);
  console.log(`      the packing's own line: ${reading.errors[0]}`);
});

test('a folder that keeps the rules is one manifest with one name, whatever order its files are listed in', () => {
  const files = { 'main.js': "import './parts/lamp.js';\nexport function outside() {}\n", 'parts/lamp.js': '// a lamp\n', 'notes.txt': 'amber' };
  const one = load({ size: [6, 4, 6], files: ['main.js', 'parts/lamp.js', 'notes.txt'] }, files);
  const other = load({ size: [6, 4, 6], main: 'main.js', files: ['notes.txt', 'parts/lamp.js', 'main.js'] }, files);
  assert.deepEqual(one.errors, []);
  assert.match(one.name, /^[0-9a-f]{64}$/);
  assert.equal(one.name, other.name);
  assert.deepEqual(one.manifest, other.manifest);
  assert.deepEqual([one.size, one.main, one.files], [[6, 4, 6], 'main.js', ['main.js', 'parts/lamp.js', 'notes.txt']]);

  // It is the packing's own answer, bytes for bytes.
  const paths = Object.keys(files);
  const packed = client.packProgram([6, 4, 6], 'main.js', paths, paths.map((path) => bytesOf(files[path])));
  assert.deepEqual([one.manifest, one.name], [packed.manifest, packed.name]);
  packed.free();

  // Another size, another main file and another byte are each another scene.
  const names = new Set([
    one.name,
    load({ size: [6, 5, 6], files: paths }, files).name,
    load({ size: [6, 4, 6], main: 'parts/lamp.js', files: paths }, files).name,
    load({ size: [6, 4, 6], files: paths }, { ...files, 'notes.txt': 'ambeR' }).name,
  ]);
  assert.equal(names.size, 4);
  // A file the folder holds and block.json does not name is no part of the program.
  assert.equal(load({ size: [6, 4, 6], files: paths }, { ...files, 'stray.js': '// stray' }).name, one.name);
});

/** The block folders of the repository: the starter, and the tests' own. */
const FOLDERS = {
  starter: new URL('../../../dev/blocks/starter/', import.meta.url),
  ...Object.fromEntries(readdirSync(new URL('./blocks/', import.meta.url)).map((name) => [name, new URL(`./blocks/${name}/`, import.meta.url)])),
};

test('the starter and the tests\' block folders are programs', () => {
  const sizes = {};
  for (const [name, folder] of Object.entries(FOLDERS)) {
    const blockFile = new Uint8Array(readFileSync(new URL(BLOCK_FILE, folder)));
    const given = new Map([[BLOCK_FILE, blockFile]]);
    for (const path of FORMAT.names(blockFile)) given.set(path, new Uint8Array(readFileSync(new URL(path, folder))));
    const reading = FORMAT.load(given);
    assert.deepEqual(reading.errors, [], name);
    assert.match(reading.name, /^[0-9a-f]{64}$/);
    assert.ok(reading.files.includes(reading.main));
    sizes[name] = reading.size;
  }
  assert.deepEqual(sizes.starter, [12, 6, 12]);
  assert.deepEqual(sizes.sample, [6, 3, 6]);
});

test('a folder says which version of the contract it is written for', async () => {
  const { PROGRAM_API, apiNote } = await import('../extras/host/HostFolder.ts');
  const files = { 'main.js': '// nothing' };
  const size = [6, 4, 6];
  assert.equal(load({ api: PROGRAM_API, size }, files).api, PROGRAM_API);
  // None at all is read, and it is the author who is told.
  assert.deepEqual([load({ size }, files).errors, load({ size }, files).api], [[], undefined]);
  assert.equal(apiNote(PROGRAM_API), undefined);
  assert.match(apiNote(undefined), /does not say which version /);
  // It is no part of the program: the same files are the same version of it.
  assert.equal(load({ api: 1, size }, files).name, load({ size }, files).name);
  assert.match(load({ api: PROGRAM_API + 1, size }, files).errors[0], /this copy knows \d+\b.*bring this copy up to date/);
  for (const api of [0, 1.5, '2', null]) assert.match(load({ api, size }, files).errors[0], /"api" must be the version/);
});

test('the version is the same in the engine, in world.json and in every block folder of the repository', async () => {
  const { PROGRAM_API } = await import('../extras/host/HostFolder.ts');
  assert.equal(JSON.parse(readFileSync(new URL('../../../world.json', import.meta.url), 'utf8')).api, PROGRAM_API);
  for (const [name, folder] of Object.entries(FOLDERS)) {
    assert.ok(existsSync(new URL(BLOCK_FILE, folder)), name);
    assert.equal(JSON.parse(readFileSync(new URL(BLOCK_FILE, folder), 'utf8')).api, PROGRAM_API, name);
  }
});
