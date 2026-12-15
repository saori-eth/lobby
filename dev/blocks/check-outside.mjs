#!/usr/bin/env node
// Draws the outside of a block folder with Node and says what came of it. A DEVELOPMENT CHECK, and
// not the host's wall: it runs the folder's code in this process with every right this process has,
// so run it only on folders you trust. The check a host makes before it serves a folder runs the
// same code with no rights at all and passes the mesh through the rule every visitor applies; this
// script is what an author has until that exists, and it answers the same questions.
//
//   node dev/blocks/check-outside.mjs <folder> [<folder> ...] [--seed <8 hex digits>] [--dump <file.json>]
//
// For each folder it
//
// 1. reads block.json by the rules of the contract (engine/program.d.ts): `size` is needed, `main`
//    is "main.js" if left out, `files` is the main file alone if left out and must hold it, and no
//    other member is known. Every file named must be a plain file inside the folder. A link is
//    refused wherever it leads;
// 2. imports the main file from disk. A file may import 'three', 'three/tsl', 'mv' and the folder's
//    own files by a path that starts with ./ or ../, and only files block.json names: anything else
//    fails here as it fails at a visitor;
// 3. calls `outside(mesh, block)` with a mesh writer and `{ size, random }`, twice, and compares the
//    two meshes: an outside must draw the same mesh every time;
// 4. prints the vertices, the triangles and the reach (the least and the greatest position along
//    each axis), and fails if a count is over its limit or a position lies outside the box.
//
// WHAT STANDS IN FOR 'three' AND 'mv'. A main file imports 'three', 'three/tsl' and 'mv' at its top
// for its inside, and Node has none of them. So this script serves a stand-in for each (and for
// 'three/webgpu', which the preview's files import): a module whose every export is one object that
// may be read, called and constructed and always gives itself back. That is enough for the code at
// the top level of a file to run, and for nothing more: `init`, `enter`, `frame` and `leave` are
// never called here. The contract says the same of the real thing: `outside` is handed the writer
// and the box and has no canvas, no renderer and no network, so a canvas or a texture made at the
// top level of a file fails here, as it should. The names a stand-in exports are the ones the
// importing file asks for: its named imports, and `NS.name` wherever it uses `import * as NS`.
// A stand-in computes nothing. An outside that did its arithmetic with three's own vectors would
// work at a visitor and draw nonsense here; the contract tells an outside to draw with the mesh
// writer and with nothing of these modules.
//
// THE SEED. `block.random` is the generator of the contract, started here from four fixed bytes
// (or from --seed). At a visitor it is started from the name of the program's version, so the
// numbers differ, and a mesh that only fits its box for some of them is a mistake this check finds
// only by trying several seeds.
//
// It exits 0 if every folder's outside was drawn and fits, 1 if one failed or was refused, and 2 if
// a folder could not be read.
import { lstatSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { compileFunction } from 'node:vm';

/** The limits of one outside, as the contract's table has them. */
export const LIMITS = Object.freeze({
  vertices: 65_535,
  triangles: 131_070,
  /** Metres a position may lie outside the box, at the host. */
  slack: 0.0005,
  /** Milliseconds the host and a visitor allow, from the start of loading to the finished mesh. Printed, not enforced: this machine is neither. */
  hostMs: 500,
  visitorMs: 4000,
  /** The longest sides of a box, in whole metres. */
  maxSide: 60,
  maxHeight: 64,
  files: 1024,
  pathBytes: 128,
  programBytes: 16 * 1024 * 1024,
});

const KNOWN = ['size', 'main', 'files'];
const STAND_INS = ['three', 'three/tsl', 'three/webgpu', 'mv'];
const HERE = dirname(fileURLToPath(import.meta.url));

/** An error of this check: `kind` is a failure kind of the contract, or 'folder' for a folder that cannot be read. */
class CheckError extends Error {
  constructor(kind, message, file) {
    super(message);
    this.kind = kind;
    this.file = file;
  }
}

// ---- the folder ----

/** Why block.json may not name this path, or null if it may. */
function pathProblem(path) {
  if (typeof path !== 'string' || path === '') return 'is not a path';
  if (/[\\:]/.test(path)) return 'holds \\ or :, and a path uses / alone';
  if (path.startsWith('/')) return 'starts at the root, and a path starts in the folder';
  if (path.split('/').some((part) => part === '' || part === '.' || part === '..')) return 'holds an empty part, . or ..';
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(path)) return 'holds a control character';
  if (Buffer.byteLength(path) > LIMITS.pathBytes) return `is longer than ${LIMITS.pathBytes} bytes`;
  return null;
}

/**
 * Reads a folder's block.json and the files it names. Returns `{ dir, size, main, files, bytes }`,
 * where `files` is the sorted paths and `bytes` the bytes of all of them together. Throws a
 * CheckError of kind 'folder' with one line for each thing that is wrong.
 */
export function readBlock(folder) {
  const dir = resolve(folder);
  const wrong = [];
  let json;
  try {
    json = JSON.parse(readFileSync(join(dir, 'block.json'), 'utf8'));
  } catch (error) {
    throw new CheckError('folder', `block.json: ${error.code === 'ENOENT' ? 'there is none in the folder' : error.message}`, 'block.json');
  }
  if (json === null || typeof json !== 'object' || Array.isArray(json)) throw new CheckError('folder', 'block.json: it must hold one object', 'block.json');
  for (const key of Object.keys(json)) if (!KNOWN.includes(key)) wrong.push(`block.json: "${key}" is not a member a block.json has, which are ${KNOWN.join(', ')}`);
  const size = json.size;
  const most = [LIMITS.maxSide, LIMITS.maxHeight, LIMITS.maxSide];
  if (!(Array.isArray(size) && size.length === 3 && size.every((side, axis) => Number.isInteger(side) && side >= 1 && side <= most[axis]))) {
    wrong.push(`block.json: "size" must be [x, y, z] in whole metres, each at least 1, x and z at most ${LIMITS.maxSide} and y at most ${LIMITS.maxHeight}`);
  }
  const main = json.main ?? 'main.js';
  const files = json.files ?? [main];
  if (!Array.isArray(files) || files.length === 0 || files.length > LIMITS.files) wrong.push(`block.json: "files" must be a list of 1 to ${LIMITS.files} paths`);
  else {
    if (new Set(files).size !== files.length) wrong.push('block.json: "files" names a file twice');
    if (!files.includes(main)) wrong.push(`block.json: "files" must hold the main file, "${main}"`);
  }
  let bytes = 0;
  for (const path of Array.isArray(files) ? files : []) {
    const problem = pathProblem(path);
    if (problem) { wrong.push(`block.json: the path ${JSON.stringify(path)} ${problem}`); continue; }
    // Every part of the path is looked at without following it, so a link is found wherever it stands.
    let at = dir;
    let plain = true;
    for (const part of path.split('/')) {
      at = join(at, part);
      let stat;
      try { stat = lstatSync(at); } catch (_) { wrong.push(`${path}: there is no such file in the folder`); plain = false; break; }
      if (stat.isSymbolicLink()) { wrong.push(`${path}: ${at === join(dir, path) ? 'it' : `its folder ${part}`} is a link, and a link is not followed wherever it leads. Put a copy in its place`); plain = false; break; }
    }
    if (!plain) continue;
    const stat = lstatSync(at);
    if (!stat.isFile()) wrong.push(`${path}: it is not a plain file`);
    else bytes += stat.size;
  }
  if (bytes > LIMITS.programBytes) wrong.push(`the files are ${bytes} bytes together, and a program is at most ${LIMITS.programBytes}`);
  if (wrong.length) throw new CheckError('folder', wrong.join('\n'), 'block.json');
  return { dir, size, main, files: [...files].sort(), bytes };
}

// ---- the stand-ins and the loader ----

/** The one object every export of a stand-in is. Reading, calling and constructing it give it back. */
const standIn = new Proxy(function standIn() {}, {
  get(target, key) {
    // Not a promise (so `await` hands it back), and no iterator, no primitive but 0.
    if (key === 'then') return undefined;
    if (key === Symbol.toPrimitive) return () => 0;
    if (typeof key === 'symbol') return undefined;
    // A class may extend it: that reads `prototype`, which must be a plain object.
    if (key === 'prototype') return target.prototype;
    return standIn;
  },
  set: () => true,
  has: () => true,
  apply: () => standIn,
  construct: () => standIn,
});
const STAND_IN_KEY = Symbol.for('mv.check-outside.stand-in');
globalThis[STAND_IN_KEY] = standIn;

/** The folders being checked: for each, its URL (ending in /) and the paths block.json names. */
const open = new Map();
const folderOf = (url) => {
  if (typeof url !== 'string') return null;
  for (const [base, block] of open) if (url.startsWith(base)) return { base, block };
  return null;
};

/** The names a file's text asks of the module `specifier`: its named imports and re-exports, and `NS.name` for `import * as NS`. */
function namesAsked(source, specifier) {
  const names = new Set();
  const quoted = specifier.replace(/[/.]/g, '\\$&');
  const clause = (text) => {
    for (const part of text.split(',')) {
      const name = part.trim().split(/\s+as\s+/)[0].trim();
      if (/^[A-Za-z_$][\w$]*$/.test(name)) names.add(name);
    }
  };
  for (const hit of source.matchAll(new RegExp(`import\\s+([^'";]*?)\\s*from\\s*['"]${quoted}['"]`, 'g'))) {
    const braces = /\{([^}]*)\}/.exec(hit[1]);
    if (braces) clause(braces[1]);
    const space = /\*\s*as\s+([A-Za-z_$][\w$]*)/.exec(hit[1]);
    if (space) for (const use of source.matchAll(new RegExp(`(?<![\\w$.])${space[1].replace(/\$/g, '\\$')}\\s*\\.\\s*([A-Za-z_$][\\w$]*)`, 'g'))) names.add(use[1]);
  }
  for (const hit of source.matchAll(new RegExp(`export\\s*\\{([^}]*)\\}\\s*from\\s*['"]${quoted}['"]`, 'g'))) clause(hit[1]);
  names.delete('default');
  return [...names].sort();
}

registerHooks({
  resolve(specifier, context, next) {
    const from = folderOf(context.parentURL);
    if (!from) return next(specifier, context);
    const importer = decodeURIComponent(context.parentURL.slice(from.base.length));
    if (STAND_INS.includes(specifier)) {
      if (specifier === 'three/webgpu') from.block.notes.add(`${importer} imports 'three/webgpu', which a program cannot import at a visitor: 'three', 'three/tsl' and 'mv' are what it has`);
      const names = namesAsked(readFileSync(fileURLToPath(context.parentURL), 'utf8'), specifier);
      return { url: `mv-stand-in:///${specifier}?${names.join(',')}`, format: 'module', shortCircuit: true };
    }
    if (!specifier.startsWith('./') && !specifier.startsWith('../')) {
      throw new CheckError('import-unknown', `'${specifier}' is no module a program can import: 'three', 'three/tsl', 'mv' and its own files by a path that starts with ./ or ../`, importer);
    }
    const url = new URL(specifier, context.parentURL).href;
    const path = url.startsWith(from.base) ? decodeURIComponent(url.slice(from.base.length)) : null;
    if (path === null || !from.block.files.includes(path)) {
      throw new CheckError('file-missing', `'${specifier}' is not among the files block.json names`, importer);
    }
    return { url, format: 'module', shortCircuit: true };
  },
  load(url, context, next) {
    if (url.startsWith('mv-stand-in:///')) {
      const names = url.slice(url.indexOf('?') + 1).split(',').filter(Boolean);
      const source = `const it = globalThis[Symbol.for('mv.check-outside.stand-in')];\nexport { ${['it as default', ...names.map((name) => `it as ${name}`)].join(', ')} };\n`;
      return { format: 'module', source, shortCircuit: true };
    }
    // A file of a folder being checked is a module, whatever a package.json above it says.
    if (folderOf(url)) return { format: 'module', source: readFileSync(fileURLToPath(url)), shortCircuit: true };
    return next(url, context);
  },
});

// ---- the writer and the generator ----

let writerParts = null;
/**
 * The mesh writer, from the file every sandbox evaluates. The file is a plain script that leaves one
 * name behind on its global object; here the object is one of this function's own, so nothing is
 * left on Node's.
 */
function loadWriter() {
  if (writerParts) return writerParts;
  const place = join(HERE, '../../engine/sandbox/inside/writer.js');
  const text = readFileSync(place, 'utf8');
  const holder = {};
  compileFunction(text, ['globalThis', 'self'], { filename: place })(holder, holder);
  const parts = holder.__mv_writer;
  if (!parts || typeof parts.MeshBuilder !== 'function') throw new Error(`${place} left no mesh writer behind`);
  return (writerParts = parts);
}

/** The generator `block.random` is: a row of numbers from 0 up to 1 that depends on four bytes alone. */
export function random(seed) {
  let s = seed[0] | (seed[1] << 8) | (seed[2] << 16) | (seed[3] << 24);
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), s | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** The four bytes `block.random` starts from here, if --seed gives no others. */
export const SEED = Object.freeze([0x6d, 0x76, 0x00, 0x01]);

// ---- one folder ----

/** The first place in an error's stack that lies in a file of the folder, as "file:line:column". */
function placeOf(error, base) {
  let stack = '';
  try { stack = `${error && error.stack}`; } catch (_) { return null; }
  const at = stack.indexOf(base);
  if (at < 0) return null;
  const hit = /^([^\s:()]+):(\d+):(\d+)/.exec(stack.slice(at + base.length));
  return hit ? `${decodeURIComponent(hit[1])}:${hit[2]}:${hit[3]}` : null;
}

/** One run of `outside`: the finished mesh. Throws a CheckError of the contract's kind. */
function draw(outside, size, seed, base) {
  const { MeshBuilder, MeshError } = loadWriter();
  const writer = new MeshBuilder();
  const block = Object.freeze({ size: Object.freeze([...size]), random: random(seed) });
  const thrown = (error) => {
    const told = new CheckError(error instanceof MeshError ? error.code : 'threw', error instanceof Error ? error.message : `outside threw ${String(error)}, which is not an Error`);
    told.place = placeOf(error, base);
    return told;
  };
  let result;
  try { result = outside(writer, block); } catch (error) { throw thrown(error); }
  if (result !== undefined && result !== null && typeof result.then === 'function') {
    throw new CheckError('async', 'outside() returned a promise. It runs in one go and returns nothing: remove async and await');
  }
  try { return writer.finish(); } catch (error) { throw thrown(error); }
}

/**
 * Checks one folder. Resolves to what was found:
 *
 *   { folder, size, main, files, bytes, exports, notes,
 *     outside: null | { vertices, triangles, ms, reach: { min: [x, y, z], max: [x, y, z] }, buffer },
 *     failed: null | { kind, message, place },     the outside did not run to its end
 *     refused: null | { code, message } }          it did, and the mesh breaks a rule
 *
 * `outside` is null if the main file exports none, or if it failed. Rejects with a CheckError of
 * kind 'folder' if the folder cannot be read.
 */
export async function checkFolder(folder, options = {}) {
  const block = readBlock(folder);
  const seed = options.seed ?? SEED;
  // The folder's real place, so that the URLs Node gives its files begin with this one.
  const base = pathToFileURL(realpathSync(block.dir) + sep).href;
  block.notes = new Set();
  open.set(base, block);
  const found = { folder: block.dir, size: block.size, main: block.main, files: block.files, bytes: block.bytes, exports: [], notes: [], outside: null, failed: null, refused: null };
  const fail = (kind, message, place) => { found.failed = { kind, message, place: place ?? null }; return found; };
  try {
    const began = performance.now();
    let namespace;
    try {
      namespace = await import(new URL(block.main.split('/').map(encodeURIComponent).join('/'), base).href);
    } catch (error) {
      if (error instanceof CheckError) return fail(error.kind, error.message, error.file);
      const kind = error instanceof SyntaxError ? 'syntax' : 'threw';
      return fail(kind, `${error && error.name && error.name !== 'Error' ? `${error.name}: ` : ''}${error && error.message}${kind === 'threw' ? '. This ran while the files were loaded: code at the top level of a file runs before outside is called, with no canvas and no renderer' : ''}`, placeOf(error, base));
    }
    found.exports = ['outside', 'init', 'enter', 'frame', 'leave'].filter((name) => typeof namespace[name] === 'function');
    if (!found.exports.includes('outside')) {
      if (!found.exports.includes('init')) return fail('no-program', `${block.main} exports neither a function outside nor a function init`, block.main);
      return found;
    }
    let mesh;
    try {
      mesh = draw(namespace.outside, block.size, seed, base);
      found.outside = { vertices: mesh.vertices, triangles: mesh.triangles, ms: Math.round(performance.now() - began), reach: null, buffer: mesh.buffer };
      const again = draw(namespace.outside, block.size, seed, base);
      if (Buffer.compare(Buffer.from(mesh.buffer), Buffer.from(again.buffer)) !== 0) {
        found.outside = null;
        return fail('threw', 'outside drew two different meshes from the same box and the same numbers of block.random(). An outside must draw the same mesh every time and everywhere: no Math.random(), no clock, nothing kept from an earlier call');
      }
    } catch (error) {
      if (error instanceof CheckError) return fail(error.kind, error.message, error.place);
      throw error;
    }

    // The mesh, by the rule a visitor applies to it: whole numbers, known kinds of surface, corners that exist, and nothing outside the box.
    const v = mesh.vertices;
    const t = mesh.triangles;
    const refuse = (code, message) => { found.refused = { code, message }; return found; };
    if (v > LIMITS.vertices) return refuse('mesh-vertices', `${v} vertices, and a mesh has at most ${LIMITS.vertices}`);
    if (t > LIMITS.triangles) return refuse('mesh-triangles', `${t} triangles, and a mesh has at most ${LIMITS.triangles}`);
    if (mesh.buffer.byteLength !== 20 * v + 6 * t) return refuse('mesh-length', `the mesh is ${mesh.buffer.byteLength} bytes, and ${v} vertices and ${t} triangles are ${20 * v + 6 * t}`);
    const position = new Float32Array(mesh.buffer, 0, 3 * v);
    const normal = new Int8Array(mesh.buffer, 12 * v, 4 * v);
    const index = new Uint16Array(mesh.buffer, 20 * v, 3 * t);
    const min = [Infinity, Infinity, Infinity];
    const max = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < v; i++) {
      for (let axis = 0; axis < 3; axis++) {
        const value = position[3 * i + axis];
        if (!Number.isFinite(value)) return refuse('mesh-not-finite', `vertex ${i} is at [${position.slice(3 * i, 3 * i + 3).join(', ')}]`);
        if (value < min[axis]) min[axis] = value;
        if (value > max[axis]) max[axis] = value;
      }
      if (normal[4 * i + 3] !== 0 && normal[4 * i + 3] !== 1) return refuse('mesh-kind', `vertex ${i} has the kind ${normal[4 * i + 3]}, and there are two: 0 (matte) and 1 (glow)`);
    }
    for (let i = 0; i < 3 * t; i++) if (index[i] >= v) return refuse('mesh-index', `triangle ${Math.floor(i / 3)} names vertex ${index[i]}, and there are ${v}`);
    found.outside.reach = v ? { min, max } : { min: [0, 0, 0], max: [0, 0, 0] };
    const low = [-block.size[0] / 2, 0, -block.size[2] / 2];
    const high = [block.size[0] / 2, block.size[1], block.size[2] / 2];
    for (let i = 0; i < v; i++) {
      for (let axis = 0; axis < 3; axis++) {
        const value = position[3 * i + axis];
        const by = Math.max(low[axis] - value, value - high[axis]);
        if (by > LIMITS.slack) {
          const at = [...position.slice(3 * i, 3 * i + 3)].map((n) => n.toFixed(4)).join(', ');
          return refuse('mesh-outside', `vertex ${i} is at [${at}], ${by.toFixed(4)} m beyond the ${value < low[axis] ? 'low' : 'high'} face of the box along ${'xyz'[axis]}. The box reaches from ${low[axis]} to ${high[axis]} there: its origin is the middle of its floor`);
        }
      }
    }
    return found;
  } finally {
    found.notes = [...block.notes];
    open.delete(base);
  }
}

// ---- the command ----

const round = (n) => String(Math.round(n * 1000) / 1000);

/** What `checkFolder` found, as the lines this command prints. */
export function report(found) {
  const lines = [];
  const [w, h, d] = found.size;
  const counts = (o) => `  ${o.vertices} of ${LIMITS.vertices} vertices, ${o.triangles} of ${LIMITS.triangles} triangles, ${o.ms} ms here (a host allows ${LIMITS.hostMs}, a visitor ${LIMITS.visitorMs})`;
  if (found.failed) {
    lines.push(`outside: FAILED while running (${found.failed.kind})`, `  ${found.failed.place ? `${found.failed.place}: ` : ''}${found.failed.message}`);
  } else if (found.refused) {
    lines.push(`outside: REFUSED after drawing (${found.refused.code})`, counts(found.outside), `  ${found.refused.message}`);
  } else if (found.outside) {
    const { min, max } = found.outside.reach;
    lines.push('outside: ok', counts(found.outside));
    lines.push(`  reaches ${[0, 1, 2].map((axis) => `${'xyz'[axis]} ${round(min[axis])} to ${round(max[axis])}`).join(', ')}: ${[0, 1, 2].map((axis) => round(max[axis] - min[axis])).join(' x ')} m of its ${w} x ${h} x ${d} m box`);
  } else {
    lines.push('outside: none. The block is a plain box to everyone who has not stepped in');
  }
  lines.push(`program: ${found.files.length} file${found.files.length === 1 ? '' : 's'}, ${found.bytes} bytes; ${found.main} exports ${found.exports.join(', ') || 'none of outside, init, enter, frame, leave'}`);
  if (found.exports.includes('init')) lines.push('  this check runs the outside alone: init, enter, frame and leave were not run. apps/web/scripts/look.mjs shows the inside.');
  for (const note of found.notes) lines.push(`  note: ${note}`);
  return lines;
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const option = (name) => { const at = args.indexOf(name); return at < 0 ? undefined : args.splice(at, 2)[1]; };
  const seedText = option('--seed');
  const dump = option('--dump');
  if (args.length === 0 || args.some((arg) => arg.startsWith('--')) || (seedText !== undefined && !/^[0-9a-fA-F]{8}$/.test(seedText))) {
    console.error('usage: node check-outside.mjs <folder> [<folder> ...] [--seed <8 hex digits>] [--dump <file.json>]');
    process.exit(2);
  }
  const seed = seedText ? seedText.match(/../g).map((byte) => parseInt(byte, 16)) : SEED;
  let status = 0;
  for (const folder of args) {
    console.log(`${folder}:`);
    try {
      const found = await checkFolder(folder, { seed });
      for (const line of report(found)) console.log(line);
      if (found.failed || found.refused) status = Math.max(status, 1);
      if (dump && found.outside) {
        const { vertices: v, triangles: t, buffer } = found.outside;
        writeFileSync(dump, JSON.stringify({
          vertices: v, triangles: t, size: found.size,
          positions: [...new Float32Array(buffer, 0, 3 * v)], normals: [...new Int8Array(buffer, 12 * v, 4 * v)],
          paint: [...new Uint8Array(buffer, 16 * v, 4 * v)], index: [...new Uint16Array(buffer, 20 * v, 3 * t)],
        }));
      }
    } catch (error) {
      if (!(error instanceof CheckError)) throw error;
      for (const line of error.message.split('\n')) console.log(`  ${line}`);
      status = 2;
    }
    console.log('');
  }
  process.exit(status);
}
