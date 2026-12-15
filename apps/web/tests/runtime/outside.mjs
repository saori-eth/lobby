// Shows that a block's outside is the same mesh wherever it is drawn: in the worker of a visitor's
// sandbox, and in a process with no browser at all, which is where a block's host checks a folder.
//
//   NODE_PATH=/home/patrick/projects/browser/node_modules node tests/runtime/outside.mjs [--blocks dir]
//
// Three files of engine/sandbox/inside are plain script text that both evaluate: writer.js (the mesh
// writer), modules.js (which file imports which) and outside.js (the one call of `outside`). Here
// they are evaluated under Node in a node:vm context that holds NOTHING but the language and the
// one name `self`: no console, no timers, no TextDecoder, no fetch. A text that reached for anything
// of a worker or of Node would throw there. Then one program (tests/runtime/programs/outside, of
// several files) is planned by modules.js, loaded as modules of that context, and its `outside` is
// run by outside.js; and the same files with the same name are started in the real sandbox worker
// (tests/runtime/inside.html, as inside.mjs uses it). The two meshes must be the same bytes.
//
// What stands in for 'three', 'three/tsl' and 'mv' under Node: a module whose every export is one
// object that can be called, built and read for ever and computes nothing. That is enough for a main
// file that imports them at its top for the sake of its `init`, which is never run here.
//
// It also holds the mesh to the rule under Node (engine/wasm/mv_mesh_web, with the slack a host has)
// and checks that the wire's numbers for a mesh are the rule's.
//
// --blocks dir runs every folder of `dir` that has a main.js the same two ways, with the box its
// block.json names, and prints the counts: for the blocks of the dev world.
//
// It needs the dev server of this tree (MV_WEB_URL, ../web-url.mjs) for the sandbox's half, and Node's
// --experimental-vm-modules for its own, which it gives itself by starting again with it.
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { webUrl } from '../web-url.mjs';

if (typeof vm.SourceTextModule !== 'function') {
  const again = spawnSync(process.execPath, ['--experimental-vm-modules', '--disable-warning=ExperimentalWarning', fileURLToPath(import.meta.url), ...process.argv.slice(2)], { stdio: 'inherit' });
  process.exit(again.status ?? 1);
}

const require = createRequire(import.meta.url);
const HERE = dirname(fileURLToPath(import.meta.url));
const ENGINE = join(HERE, '../../../../engine');
const INSIDE = join(ENGINE, 'sandbox/inside');
const BASE = await webUrl();
const args = process.argv.slice(2);
const blocks = args.includes('--blocks') ? args[args.indexOf('--blocks') + 1] : null;

let failed = 0;
const check = (name, ok, detail) => { if (!ok) failed++; console.log(`${ok ? 'ok    ' : 'FAILED'}  ${name}${detail === undefined ? '' : `  ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`}`); };
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// ------------------------------------------------------------------------------------------
// The three texts under Node, in a context that has nothing but the language
// ------------------------------------------------------------------------------------------

/** The names a context has before anything is evaluated in it: the language's own. */
const LANGUAGE = new Set(vm.runInContext('Object.getOwnPropertyNames(globalThis)', vm.createContext({})));

/** A context with `self` and nothing else, and the three texts evaluated in it. Gives what each left behind, taken and removed as the worker does. */
function bare() {
  const scope = {};
  scope.self = scope;
  const context = vm.createContext(scope);
  const parts = {};
  for (const [file, name] of [['writer.js', '__mv_writer'], ['modules.js', '__mv_modules'], ['outside.js', '__mv_outside']]) {
    const before = vm.runInContext('Object.getOwnPropertyNames(globalThis)', context);
    vm.runInContext(readFileSync(join(INSIDE, file), 'utf8'), context, { filename: `inside/${file}` });
    const left = vm.runInContext('Object.getOwnPropertyNames(globalThis)', context).filter((key) => !before.includes(key));
    parts[file] = { left, value: scope[name] };
    delete scope[name];
  }
  return { context, scope, parts };
}

/** The one object that stands in for everything 'three', 'three/tsl' and 'mv' export under Node. It is made in the context, so that nothing of Node's realm is reachable through it. */
const STAND_IN = `(() => { const standIn = new Proxy(function () {}, { get: (target, key) => (key === Symbol.toPrimitive ? () => 0 : key === 'prototype' ? target.prototype : standIn), apply: () => standIn, construct: () => ({}) }); return standIn; })()`;
const BUILTIN = ['three', 'three/tsl', 'mv'];

/** The names an import clause takes from its module: `a` and `b` of `import x, { a, b as c } from`, and `default`. */
function namesOf(clause) {
  const names = new Set();
  const braces = /\{([^}]*)\}/.exec(clause);
  if (braces) for (const one of braces[1].split(',')) { const name = one.trim().split(/\s+as\s+/)[0].trim(); if (name) names.add(name); }
  const rest = clause.replace(/\{[^}]*\}/, '').replace(/\*\s*as\s+[\w$]+/, '');
  if (/[\w$]/.test(rest)) names.add('default');
  return names;
}

/**
 * Runs a program's outside under Node: plans its files with modules.js, loads them as modules of a
 * bare context, and hands the main file's namespace to outside.js. `files` is a Map from each
 * file's path to its bytes. Gives what outside.js gives, or { planFailed } with the error the plan threw.
 */
async function underNode(files, main, size, name) {
  const { context, scope, parts } = bare();
  const writer = parts['writer.js'].value;
  const modules = parts['modules.js'].value;
  const outside = parts['outside.js'].value;
  const keyed = new Map([...files].map(([path, bytes]) => [modules.normal(path), bytes]));
  let plan;
  // How bytes become text is the caller's: this context has no TextDecoder.
  try { plan = modules.plan(keyed, modules.normal(main), (specifier) => BUILTIN.includes(specifier), (bytes) => new TextDecoder().decode(bytes)); }
  catch (error) { return { planFailed: { kind: error.mvKind, file: error.mvFile, line: error.mvLine, message: error.message } }; }
  // A program may write to the console, which is no part of the language: a quiet one is put in now, after the three texts were evaluated without.
  scope.console = vm.runInContext('({ log() {}, warn() {}, error() {}, info() {}, debug() {} })', context);
  // What each file takes from the modules the runtime provides, so that a stand-in exports those names.
  const wanted = new Map(BUILTIN.map((specifier) => [specifier, new Set()]));
  for (const [path, imports] of plan.imports) {
    const source = plan.sources.get(path);
    for (const one of imports) {
      if (one.target !== null) continue;
      const clause = /(?:import|export)\s*([^'"]*?)\s*from\s*$/.exec(source.slice(Math.max(0, one.from - 400), one.from - 1));
      for (const found of namesOf(clause ? clause[1] : '')) wanted.get(one.name).add(found);
    }
  }
  const standIn = vm.runInContext(STAND_IN, context);
  const made = new Map();
  for (const [specifier, names] of wanted) made.set(specifier, new vm.SyntheticModule([...names], function () { for (const one of names) this.setExport(one, standIn); }, { context, identifier: specifier }));
  for (const path of plan.order) made.set(`file:${path}`, new vm.SourceTextModule(plan.sources.get(path), { context, identifier: `mv-program:///${path}` }));
  const linker = (specifier, from) => {
    const path = from.identifier.slice('mv-program:///'.length);
    const found = plan.imports.get(path).find((one) => one.name === specifier);
    return made.get(found.target === null ? found.name : `file:${found.target}`);
  };
  const entry = made.get(`file:${modules.normal(main)}`);
  await entry.link(linker);
  await entry.evaluate();
  return { ...outside.run(entry.namespace, writer, { size, name }), exports: outside.exportsOf(entry.namespace), order: plan.order };
}

/** Every .js file under a folder, by its path from the folder, as bytes. A link is read as what it leads to. */
function folder(dir) {
  const files = new Map();
  const walk = (at) => {
    for (const entry of readdirSync(at).sort()) {
      const full = join(at, entry);
      if (statSync(full).isDirectory()) walk(full);
      else if (entry.endsWith('.js')) files.set(relative(dir, full).split('\\').join('/'), new Uint8Array(readFileSync(full)));
    }
  };
  walk(dir);
  return files;
}

// ------------------------------------------------------------------------------------------
// Under Node alone
// ------------------------------------------------------------------------------------------

const NAME = Array.from({ length: 32 }, (_, at) => (at * 37 + 11) & 255);
const SIZE = [24, 22, 19];
const program = folder(join(HERE, 'programs/outside'));

{
  const { scope, parts } = bare();
  check('node: each of the three texts evaluates with nothing but the language and `self`, and leaves its one name behind', same(parts['writer.js'].left, ['__mv_writer']) && same(parts['modules.js'].left, ['__mv_modules']) && same(parts['outside.js'].left, ['__mv_outside']), Object.fromEntries(Object.entries(parts).map(([file, part]) => [file, part.left])));
  const here = Object.getOwnPropertyNames(scope).filter((key) => !LANGUAGE.has(key));
  check('node: the context they ran in holds `self` and nothing more once the names are taken', same(here, ['self']), here);
  check('node: what they left is what the worker takes: the writer\'s two classes, normal and plan, exportsOf and run', typeof parts['writer.js'].value.MeshBuilder === 'function' && typeof parts['writer.js'].value.MeshError === 'function' && typeof parts['modules.js'].value.normal === 'function' && typeof parts['modules.js'].value.plan === 'function' && typeof parts['outside.js'].value.exportsOf === 'function' && typeof parts['outside.js'].value.run === 'function');
}

const drawn = await underNode(program, 'main.js', SIZE, Uint8Array.from(NAME));
check('node: the program of three files is planned so that each file comes after the ones it imports, and its outside is drawn', !drawn.planFailed && drawn.fail === null && same(drawn.order, ['fence.js', 'parts/tower.js', 'main.js']) && drawn.inside === true && same(drawn.exports, { outside: true, init: true }) && drawn.mesh.buffer.byteLength === 20 * drawn.mesh.vertices + 6 * drawn.mesh.triangles && drawn.mesh.vertices > 300, drawn.planFailed || { fail: drawn.fail, order: drawn.order, vertices: drawn.mesh && drawn.mesh.vertices, triangles: drawn.mesh && drawn.mesh.triangles });
const bytes = Buffer.from(drawn.mesh.buffer);
{
  const again = await underNode(program, 'main.js', SIZE, Uint8Array.from(NAME));
  const sameFour = await underNode(program, 'main.js', SIZE, Uint8Array.from([...NAME.slice(0, 4), ...new Array(28).fill(9)]));
  const other = await underNode(program, 'main.js', SIZE, Uint8Array.from([NAME[0] ^ 1, ...NAME.slice(1)]));
  check('node: the same name draws the same bytes in a context of its own, the first four bytes of the name are all that count, and another name draws another mesh', bytes.equals(Buffer.from(again.mesh.buffer)) && bytes.equals(Buffer.from(sameFour.mesh.buffer)) && !bytes.equals(Buffer.from(other.mesh.buffer)));
}

// The failures, as the same two texts say them under Node.
{
  const text = (source) => new TextEncoder().encode(source);
  const one = (source, more) => underNode(new Map([['main.js', text(source)], ...Object.entries(more || {}).map(([path, value]) => [path, text(value)])]), 'main.js', SIZE, Uint8Array.from(NAME));
  const kinds = [];
  for (const [want, source, more] of [
    ['threw', `export function outside() {\n  throw new Error('boom');\n}\n`],
    ['async', `export async function outside() {}\n`],
    ['unbalanced', `export function outside(mesh) {\n  mesh.push();\n}\n`],
    ['not-finite', `export function outside(mesh) {\n  mesh.box(0, 0, 0, 1 / 0, 1, 1);\n}\n`],
    ['no-program', `export const outside = 1;\n`],
    ['output', `export function outside(mesh) {\n  mesh.finish = () => 5;\n}\n`],
  ]) {
    const got = await one(source, more);
    kinds.push([want, got.fail && got.fail.kind, got.mesh === null]);
  }
  for (const [want, source, more] of [
    ['file-missing', `import './gone.js';\nexport function outside() {}\n`],
    ['import-unknown', `import _ from 'lodash';\nexport function outside() {}\n`],
    ['import-cycle', `import './b.js';\nexport function outside() {}\n`, { 'b.js': `import './main.js';\n` }],
  ]) {
    const got = await one(source, more);
    kinds.push([want, got.planFailed && got.planFailed.kind, true]);
  }
  check('node: each failure is the kind the worker names it: thrown, async, the writer\'s, no program, a wrong output, and the three of the plan', kinds.every(([want, got, none]) => want === got && none), kinds);
  const none = await one(`export function init() {}\n`);
  const only = await one(`export function outside(mesh) {\n  mesh.box(0, 0.5, 0, 1, 1, 1);\n}\n`);
  check('node: a program with an init only gives no mesh and no failure; one with an outside only says that it has no inside', none.mesh === null && none.fail === null && none.inside === true && only.mesh !== null && only.inside === false, { none: [none.fail, none.inside], only: [only.fail, only.inside] });
}

// The rule, under Node, with the slack a host has; and the wire's numbers against the rule's.
{
  const rule = await import(join(ENGINE, 'wasm/mv_mesh_web.js'));
  rule.initSync({ module: readFileSync(join(ENGINE, 'wasm/mv_mesh_web_bg.wasm')) });
  const wire = await import(join(ENGINE, 'sandbox/wire.ts'));
  const limits = rule.limits();
  check('node: the wire\'s numbers for a mesh are the rule\'s', wire.MAX_MESH_VERTICES === limits.maxMeshVertices && wire.MAX_MESH_TRIANGLES === limits.maxMeshTriangles && wire.MESH_VERTEX_BYTES * wire.MAX_MESH_VERTICES + wire.MESH_TRIANGLE_BYTES * wire.MAX_MESH_TRIANGLES === limits.maxMeshLen && wire.LIMITS.outsideMs === limits.visitorOutsideMs && limits.visitorBoxSlackM >= limits.hostBoxSlackM,
    { wire: [wire.MAX_MESH_VERTICES, wire.MAX_MESH_TRIANGLES, wire.MESH_VERTEX_BYTES, wire.MESH_TRIANGLE_BYTES, wire.LIMITS.outsideMs], rule: [limits.maxMeshVertices, limits.maxMeshTriangles, limits.maxMeshLen, limits.visitorOutsideMs, limits.hostOutsideMs, limits.hostBoxSlackM, limits.visitorBoxSlackM] });
  limits.free();
  const verdict = rule.place(drawn.mesh.vertices, drawn.mesh.triangles, new Uint8Array(drawn.mesh.buffer), Uint16Array.from(SIZE), true);
  const reach = verdict.reach ? Array.from(verdict.reach).map((value) => Math.round(value * 100) / 100) : null;
  check('node: the mesh drawn under Node passes the rule with a host\'s slack, and reaches no further than the box', verdict.ok && reach.slice(0, 3).every((low) => low >= -0.001) && reach.slice(3).every((high, at) => high <= SIZE[at] + 0.001), verdict.ok ? { reach } : { code: verdict.code, message: verdict.message });
  verdict.free();
}

// ------------------------------------------------------------------------------------------
// The same program in the sandbox worker
// ------------------------------------------------------------------------------------------

const { chromium } = require('playwright');
const browser = await chromium.launch({ args: (process.env.CHROMIUM_ARGS || '--enable-unsafe-webgpu --enable-features=Vulkan --use-angle=vulkan --ignore-gpu-blocklist').split(' ').filter(Boolean) });
try {
  const page = await browser.newPage({ viewport: { width: 1000, height: 600 } });
  const pageErrors = [];
  page.on('pageerror', (error) => pageErrors.push(String(error)));
  await page.goto(`${BASE}tests/runtime/inside.html`);
  await page.waitForFunction(() => window.mvTestReady === true, null, { timeout: 30000 });
  /** Starts a program for its outside alone in a sandbox of its own, and gives the answer: the mesh's counts and its bytes. */
  const inSandbox = async (files, main, size, name) => {
    const texts = Object.fromEntries([...files].map(([path, value]) => [path, new TextDecoder().decode(value)]));
    const r = await page.evaluate((spec) => window.mvTest.start(spec), { files: texts, main, size, name, plain: true, outside: true, init: false, waitMs: 30000 });
    await page.evaluate((id) => window.mvTest.stop(id), r.session);
    return { outcome: r.outcome, fails: r.fails, inside: r.outside && r.outside.inside, mesh: r.outside && r.outside.mesh && { vertices: r.outside.mesh.vertices, triangles: r.outside.mesh.triangles, bytes: Buffer.from(r.outside.mesh.base64, 'base64') } };
  };

  const there = await inSandbox(program, 'main.js', SIZE, NAME);
  check('sandbox: the same program and name are drawn in the worker', there.outcome === 'outside' && there.fails.length === 0 && !!there.mesh && there.inside === true, { outcome: there.outcome, fails: there.fails });
  check(`the mesh drawn under Node and the mesh drawn in the sandbox are the same ${bytes.length} bytes (${drawn.mesh.vertices} vertices, ${drawn.mesh.triangles} triangles)`, !!there.mesh && there.mesh.vertices === drawn.mesh.vertices && there.mesh.triangles === drawn.mesh.triangles && bytes.equals(there.mesh.bytes), there.mesh && { vertices: there.mesh.vertices, triangles: there.mesh.triangles, bytes: there.mesh.bytes.length, firstDifference: [...bytes].findIndex((byte, at) => byte !== there.mesh.bytes[at]) });
  const other = Uint8Array.from([NAME[0] ^ 1, ...NAME.slice(1)]);
  const [otherHere, otherThere] = [await underNode(program, 'main.js', SIZE, other), await inSandbox(program, 'main.js', SIZE, [...other])];
  check('with another name the two are the same bytes again, and not the bytes of the first name', !!otherThere.mesh && Buffer.from(otherHere.mesh.buffer).equals(otherThere.mesh.bytes) && !bytes.equals(otherThere.mesh.bytes));

  if (blocks) {
    for (const entry of readdirSync(blocks).sort()) {
      const dir = join(blocks, entry);
      if (!statSync(dir).isDirectory() || !existsSync(join(dir, 'main.js'))) continue;
      // A dev block's folder holds the entry of the author's preview beside its program, which is no part of it.
      const files = new Map([...folder(dir)].filter(([path]) => path !== 'program.js'));
      const size = existsSync(join(dir, 'block.json')) ? JSON.parse(readFileSync(join(dir, 'block.json'), 'utf8')).size : SIZE;
      let here;
      try { here = await underNode(files, 'main.js', size, Uint8Array.from(NAME)); } catch (error) { here = { fail: { kind: 'threw', message: String(error) }, mesh: null }; }
      if (here.planFailed || here.fail || !here.mesh) { check(`block ${entry}: its outside is drawn under Node`, false, here.planFailed || here.fail || 'its main file exports no outside'); continue; }
      const inThere = await inSandbox(files, 'main.js', size, NAME);
      const mine = Buffer.from(here.mesh.buffer);
      check(`block ${entry}: ${here.mesh.vertices} vertices and ${here.mesh.triangles} triangles for a box of ${size.join(' x ')} m, the same ${mine.length} bytes under Node and in the sandbox`, !!inThere.mesh && mine.equals(inThere.mesh.bytes), inThere.mesh ? { sandbox: [inThere.mesh.vertices, inThere.mesh.triangles, inThere.mesh.bytes.length] } : { outcome: inThere.outcome, fails: inThere.fails });
    }
  }
  check('the page itself raised no error', pageErrors.length === 0, pageErrors.slice(0, 5));
} finally {
  await browser.close();
}
console.log(failed === 0 ? 'ALL OK' : `${failed} FAILED`);
process.exit(failed === 0 ? 0 : 1);
