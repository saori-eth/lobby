// Shows that the WebAssembly build of the mesh rule answers as the native build does, to the byte.
//
//   cargo run -q -p mv-mesh-web --example verdicts > verdicts.json
//   node crates/mesh-web/tests/same-as-native.mjs apps/web/src/wasm verdicts.json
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
/** Floats from their bits, which is how every float is written down. */
const floats = (bits) => new Float32Array(Uint32Array.from(bits).buffer);
const bits = (values) => Array.from(new Uint32Array(Float32Array.from(values).buffer));

function same(what, got, expected) {
  if (JSON.stringify(got) === JSON.stringify(expected)) return;
  const [a, b] = [JSON.stringify(got), JSON.stringify(expected)];
  let at = 0;
  while (a[at] === b[at]) at += 1;
  console.error(`DIFFERENT: ${what}\n  wasm:   ${a.slice(Math.max(0, at - 40), at + 80)}\n  native: ${b.slice(Math.max(0, at - 40), at + 80)}`);
  process.exit(1);
}

for (const [number, k] of native.keys.entries()) {
  const handed = wasm.handedSize(floats(k.size), floats([k.scale])[0]);
  same(`handed size ${number}`, bits(handed), k.handed);
  same(`build key ${number}`, hex(wasm.buildKey(k.module, k.assets, unhex(k.params), handed)), k.key);
}

const counts = { passed: 0 };
let [bytesCompared, merge] = [0, 0];
const bubble = new wasm.Bubble();
for (const [number, v] of native.verdicts.entries()) {
  const [bytes, entity] = [unhex(v.bytes), floats(v.entity)];
  const verdict = wasm.place(v.vertices, v.triangles, bytes, entity);
  if (v.placed === undefined) {
    same(`verdict ${number}`, [verdict.ok, verdict.code, verdict.message], [false, v.code, v.message]);
    counts[v.code] = (counts[v.code] ?? 0) + 1;
  } else {
    same(`verdict ${number}`, [verdict.ok, verdict.code, verdict.message], [true, undefined, undefined]);
    same(`placed bytes ${number}`, hex(verdict.take()), v.placed);
    same(`placed bytes ${number}, taken twice`, verdict.take(), undefined);
    counts.passed += 1;
    bytesCompared += v.placed.length / 2;
  }
  // The bubble's own check gives the same verdict and keeps what passed.
  const kept = bubble.place(number % 90, v.vertices, v.triangles, bytes, entity);
  same(`the bubble's verdict ${number}`, [kept.ok, kept.code, kept.message], [verdict.ok, verdict.code, verdict.message]);
  same(`the bubble's verdict ${number} keeps its mesh`, kept.take(), undefined);
  if (number % 7 === 0) bubble.remove(number % 13);
  if (number % 40 === 0) {
    const [merged, expected] = [bubble.merge(), native.merges[merge]];
    same(`merge after ${number}: which`, number, expected.after);
    same(`merge after ${number}: over`, Array.from(merged.over), expected.over);
    same(`merge after ${number}: again`, Array.from(merged.again), expected.again);
    const chunks = [];
    for (let at = 0; at < merged.chunks; at += 1) {
      const taken = merged.take(at);
      chunks.push({ index: merged.index(at), vertices: merged.vertices(at), triangles: merged.triangles(at), bytes: taken ? hex(taken) : null });
      bytesCompared += taken?.length ?? 0;
    }
    same(`merge after ${number}: chunks`, chunks, expected.chunks);
    merge += 1;
  }
}
same('how many merges', merge, native.merges.length);

const limits = wasm.limits();
console.log(
  `the same as native: ${native.keys.length} build keys, ${native.verdicts.length} verdicts ` +
    `(${Object.entries(counts).map(([code, count]) => `${count} ${code}`).join(', ')}), ${merge} merges, ` +
    `${bytesCompared} bytes of placed meshes and chunks`,
);
console.log(
  `limits: a mesh ${limits.maxMeshVertices} vertices and ${limits.maxMeshTriangles} triangles (${limits.maxMeshLen} bytes), ` +
    `a bubble ${limits.maxBubbleVertices} and ${limits.maxBubbleTriangles}, a chunk ${limits.maxChunkVertices}, ` +
    `${limits.buildMs} ms a build, ${limits.passMs} ms a pass, slack ${limits.boxSlackM} m`,
);
