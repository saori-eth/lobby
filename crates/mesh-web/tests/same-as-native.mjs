// Shows that the WebAssembly build of the mesh rule answers as the native build does, to the byte.
//
//   cargo run -q -p mv-mesh-web --example verdicts > verdicts.json
//   node crates/mesh-web/tests/same-as-native.mjs engine/wasm verdicts.json
//
// The first argument is the directory scripts/build-wasm.sh wrote to, the second the native
// build's answers (examples/verdicts.rs, which says what the cases are). It ends with status 1 and
// the first difference if there is one.

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const [dir, answers] = process.argv.slice(2);
if (!dir || !answers) {
  console.error('usage: node same-as-native.mjs <directory of mv_mesh_web.js> <verdicts.json>');
  process.exit(2);
}
const wasm = await import(pathToFileURL(resolve(dir, 'mv_mesh_web.js')).href);
wasm.initSync({ module: readFileSync(resolve(dir, 'mv_mesh_web_bg.wasm')) });
const native = JSON.parse(readFileSync(answers, 'utf8'));

const unhex = (hex) => Uint8Array.from(hex.match(/../g) ?? [], (pair) => parseInt(pair, 16));
const hex = (bytes) => Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
/** The bits of floats, which is how every float is written down. */
const bits = (values) => Array.from(new Uint32Array(Float32Array.from(values).buffer));

function same(what, got, expected) {
  if (JSON.stringify(got) === JSON.stringify(expected)) return;
  const [a, b] = [JSON.stringify(got) ?? 'undefined', JSON.stringify(expected) ?? 'undefined'];
  let at = 0;
  while (at < a.length && a[at] === b[at]) at += 1;
  console.error(`DIFFERENT: ${what}\n  wasm:   ${a.slice(Math.max(0, at - 40), at + 80)}\n  native: ${b.slice(Math.max(0, at - 40), at + 80)}`);
  process.exit(1);
}

const limits = wasm.limits();
same(
  'the limits',
  {
    maxMeshVertices: limits.maxMeshVertices,
    maxMeshTriangles: limits.maxMeshTriangles,
    maxMeshLen: limits.maxMeshLen,
    hostOutsideMs: limits.hostOutsideMs,
    visitorOutsideMs: limits.visitorOutsideMs,
    hostBoxSlackM: bits([limits.hostBoxSlackM])[0],
    visitorBoxSlackM: bits([limits.visitorBoxSlackM])[0],
  },
  native.limits,
);

const CODES = ['mesh-vertices', 'mesh-triangles', 'mesh-length', 'mesh-not-finite', 'mesh-kind', 'mesh-index', 'mesh-outside'];
const counts = Object.fromEntries(['ok', ...CODES].map((verdict) => [verdict, 0]));
const named = [];
let bytesCompared = 0;
for (const [number, v] of native.verdicts.entries()) {
  const what = `verdict ${number}${v.name ? ` (${v.name})` : ''}`;
  const verdict = wasm.place(v.vertices, v.triangles, unhex(v.bytes), Uint16Array.from(v.size), v.host);
  if (v.placed === undefined) {
    same(what, [verdict.ok, verdict.code, verdict.message, verdict.reach], [false, v.code, v.message, undefined]);
    same(`${what}: nothing to take`, verdict.take(), undefined);
    counts[v.code] += 1;
  } else {
    same(what, [verdict.ok, verdict.code, verdict.message], [true, undefined, undefined]);
    same(`${what}: reach`, bits(verdict.reach), v.reach);
    same(`${what}: placed bytes`, hex(verdict.take()), v.placed);
    same(`${what}: placed bytes, taken twice`, verdict.take(), undefined);
    counts.ok += 1;
    bytesCompared += v.placed.length / 2;
  }
  // A case with a name must get the verdict its name says, from both builds.
  if (v.name) {
    same(`${what}: what it is a case of`, verdict.ok ? 'ok' : verdict.code, v.expect);
    named.push(`  ${(verdict.ok ? 'ok' : verdict.code).padEnd(16)} ${v.host ? 'host   ' : 'visitor'}  ${v.name}`);
  }
  verdict.free();
}
// The cases reach every verdict there is, or the comparison says little.
for (const [verdict, count] of Object.entries(counts)) {
  if (count === 0) {
    console.error(`NOT REACHED: no case was ${verdict}`);
    process.exit(1);
  }
}
// A size that is not three numbers is the caller's fault.
for (const size of [[], [4, 3], [4, 3, 4, 4]]) {
  let threw = false;
  try {
    wasm.place(0, 0, new Uint8Array(0), Uint16Array.from(size), false);
  } catch {
    threw = true;
  }
  same(`a size of ${size.length} numbers throws`, threw, true);
}

console.log(named.join('\n'));
console.log(
  `the same as native: ${native.verdicts.length} verdicts ` +
    `(${Object.entries(counts).map(([verdict, count]) => `${count} ${verdict}`).join(', ')}), ` +
    `${bytesCompared} bytes of placed meshes`,
);
console.log(
  `limits: a mesh ${limits.maxMeshVertices} vertices and ${limits.maxMeshTriangles} triangles (${limits.maxMeshLen} bytes), ` +
    `${limits.hostOutsideMs} ms at the host and ${limits.visitorOutsideMs} ms at a visitor, ` +
    `slack ${limits.hostBoxSlackM} m at the host and ${limits.visitorBoxSlackM} m at a visitor`,
);
