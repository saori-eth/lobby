// Shows that the WebAssembly build of the folder format reads a folder as the native build does:
// the same manifest to the byte, under the same name, and the same lines of what is wrong.
//
//   cargo run -q -p mv-folder-web --example readings -- dev/blocks/sample dev/blocks/street > readings.json
//   node crates/folder-web/tests/same-as-native.mjs apps/web/src/wasm readings.json
//
// The first argument is the directory scripts/build-wasm.sh wrote to, the second the native
// build's answers (examples/readings.rs, which says what the cases are). The folders named there
// are read again here, from disk, and the made-up folders are taken from the document. Every
// folder is read the way a host reads one, in two calls: folder_names on the scene file, then a
// FolderFiles with each file, then folder_load. It ends with status 1 and the first difference if
// there is one.

import { lstatSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const [dir, answers] = process.argv.slice(2);
if (!dir || !answers) {
  console.error('usage: node same-as-native.mjs <directory of mv_folder_web.js> <readings.json>');
  process.exit(2);
}
const wasm = await import(pathToFileURL(resolve(dir, 'mv_folder_web.js')).href);
wasm.initSync({ module: readFileSync(resolve(dir, 'mv_folder_web_bg.wasm')) });
const native = JSON.parse(readFileSync(answers, 'utf8'));

const SCENE_FILE = 'scene.json';
const unhex = (hex) => Uint8Array.from(hex.match(/../g) ?? [], (pair) => parseInt(pair, 16));
const hex = (bytes) => Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');

function same(what, got, expected) {
  const [a, b] = [JSON.stringify(got), JSON.stringify(expected)];
  if (a === b) return;
  let at = 0;
  while (a[at] === b[at]) at += 1;
  console.error(`DIFFERENT: ${what}\n  wasm:   ${a.slice(Math.max(0, at - 40), at + 80)}\n  native: ${b.slice(Math.max(0, at - 40), at + 80)}`);
  process.exit(1);
}

function throws(what, call) {
  try {
    call();
  } catch (error) {
    return String(error.message);
  }
  console.error(`DID NOT THROW: ${what}`);
  process.exit(1);
}

/**
 * Reads a folder in the two calls. `read(path)` gives a file's bytes as a Uint8Array, or
 * `{ unusable, len }` for one the host cannot use, or nothing for one that is not there and of
 * which the host says nothing.
 */
function readFolder(read) {
  const files = new wasm.FolderFiles();
  const put = (path) => {
    const found = read(path);
    if (found instanceof Uint8Array) files.file(path, found);
    else if (found) files.unusable(path, found.unusable, found.len);
    return found;
  };
  const sceneFile = put(SCENE_FILE);
  const names = sceneFile instanceof Uint8Array ? wasm.folder_names(sceneFile) : [];
  for (const name of names) if (name !== SCENE_FILE) put(name);
  const reading = wasm.folder_load(files);
  return { names, reading, files };
}

/** A reading as the native build's document carries it. */
function written(reading) {
  const manifest = reading.manifest;
  return {
    ok: reading.ok,
    files: reading.files,
    errors: reading.errors,
    manifest: manifest === undefined ? null : hex(manifest),
    name: reading.name ?? null,
    entities: reading.entities,
    modules: reading.modules,
  };
}

function compare(what, { names, reading }, expected) {
  const got = written(reading);
  for (const member of ['ok', 'errors', 'files', 'manifest', 'name', 'entities', 'modules']) {
    same(`${what}: ${member}`, got[member], expected[member]);
  }
  same(`${what}: every member`, Object.keys(got).sort(), Object.keys(expected).sort());
  // What folder_names gives is what a host watches, and it is what the reading lists.
  same(`${what}: the names of the first call`, names, expected.files);
  same(`${what}: a manifest or errors, not both`, [got.ok, got.errors.length === 0], [got.manifest !== null, got.manifest !== null]);
}

const limits = Array.from(wasm.limits());
same('the limits', limits, native.limits);
const [sceneFileLimit, fileLimit] = limits;

// The folders on disk, read here as a host reads them: no link is followed, nothing but a plain
// file is opened, and no file is read that is longer than its limit.
const kinds = { ENOENT: 'not-found', EISDIR: 'is-a-directory', ENOTDIR: 'not-a-directory', EACCES: 'permission-denied' };
function fromDisk(folder) {
  return (path) => {
    try {
      let at = folder;
      const parts = path.split('/');
      for (const [index, part] of parts.entries()) {
        at = resolve(at, part);
        const found = lstatSync(at);
        if (found.isSymbolicLink()) return { unusable: 'link', len: 0 };
        const last = index === parts.length - 1;
        if (!last && !found.isDirectory()) return { unusable: 'not-a-directory', len: 0 };
        if (last && found.isDirectory()) return { unusable: 'is-a-directory', len: 0 };
        if (last && !found.isFile()) return { unusable: 'not-a-file', len: 0 };
        const limit = path === SCENE_FILE ? sceneFileLimit : fileLimit;
        if (last && found.size > limit) return { unusable: 'too-long', len: found.size };
      }
      return new Uint8Array(readFileSync(at));
    } catch (error) {
      return { unusable: kinds[error.code] ?? 'unreadable', len: 0 };
    }
  };
}

let [manifestBytes, lines] = [0, 0];
const loaded = [];
for (const { dir: folder, reading: expected } of native.folders) {
  const read = readFolder(fromDisk(folder));
  compare(folder, read, expected);
  // The same files asked again give the same.
  compare(`${folder}, asked twice`, { names: read.names, reading: wasm.folder_load(read.files) }, expected);
  manifestBytes += (expected.manifest ?? '').length / 2;
  lines += expected.errors.length;
  loaded.push(`  ${folder}\n    ${expected.ok ? `manifest ${expected.name}, ${expected.manifest.length / 2} bytes, ${expected.entities} entities, ${expected.files.length} files` : `${expected.errors.length} errors`}`);
}

// The made-up folders.
const counts = { loaded: 0, refused: 0 };
for (const { what, files, reading: expected } of native.cases) {
  const given = new Map(files.map((file) => [file.path, file]));
  const read = readFolder((path) => {
    const file = given.get(path);
    if (file === undefined) return undefined;
    if (file.hex !== undefined) return unhex(file.hex);
    if (file.fill !== undefined) return new Uint8Array(file.len).fill(file.fill);
    return { unusable: file.unusable, len: file.len };
  });
  compare(what, read, expected);
  counts[expected.ok ? 'loaded' : 'refused'] += 1;
  manifestBytes += (expected.manifest ?? '').length / 2;
  lines += expected.errors.length;
}

// What only a caller's mistake gives is no reading: it throws, and the files are left as they were.
const files = new wasm.FolderFiles();
const kindsNamed = 'link, not-a-file, too-long, not-found, is-a-directory, not-a-directory, permission-denied, unreadable';
for (const kind of ['', 'symlink', 'Link', 'empty', 'too long']) {
  const message = throws(`a file unusable as ${JSON.stringify(kind)}`, () => files.unusable('a.js', kind, 0));
  same(`what is thrown for the kind ${JSON.stringify(kind)}`, message, `a file is unusable as one of: ${kindsNamed}`);
}
for (const [path, len] of [['a.js', fileLimit], ['a.js', sceneFileLimit + 1], ['a.js', 0], ['a.js', -1], ['a.js', fileLimit + 1.5], ['a.js', NaN], ['a.js', Infinity], [SCENE_FILE, sceneFileLimit]]) {
  const message = throws(`${path} too long at ${len} bytes`, () => files.unusable(path, 'too-long', len));
  same(`what is thrown for ${path} too long at ${len} bytes`, message, 'a file that is too long has a length in whole bytes over the limit for its kind');
}
same('files of which only mistakes were said', written(wasm.folder_load(files)).errors, ['scene.json: cannot be read: entity not found']);

console.log(
  `the same as native: ${native.folders.length} folders on disk and ${native.cases.length} made-up folders ` +
    `(${counts.loaded} that load, ${counts.refused} that do not), ${manifestBytes} bytes of manifests, ${lines} lines of what is wrong`,
);
console.log(loaded.join('\n'));
console.log(`limits: a scene file ${sceneFileLimit} bytes, every other file ${fileLimit}`);
