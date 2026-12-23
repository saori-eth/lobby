// WGSL texts of blocks (../sandbox/wgsl.ts): what the gate refuses, what the page writes, and that what it
// writes can never run without its counter. Drawn on a real GPU in apps/web/tests/runtime/nodes.mjs (wgsl).

import assert from 'node:assert/strict';
import { test } from 'node:test';
import './resolve-ts.mjs';

const { checkWgsl, rewriteWgsl, WGSL_BUDGET } = await import('../sandbox/wgsl.ts');

const MARCH = `
const STEPS = 64;
// the first function is the one that is called
fn march(o: vec3f, d: vec3<f32>) -> f32 {
  var t = 0.0;
  for (var i = 0; i < STEPS; i++) {
    let h = ball(o + d * t, 1.0);
    if (h < 0.001) { break; }
    t += h;
  }
  loop { if (t > 100.0) { break; } t = t * 2.0; continuing { break if t > 50.0; } }
  while (t > 1.0) { t = t * 0.5; }
  return t;
}
/* a ball, /* nested */ */
fn ball(p: vec3f, r: f32) -> f32 { return length(p) - r; }`;

test('a text that keeps to the rules passes, with its parameters and its cost', () => {
  assert.deepEqual(checkWgsl(MARCH), { params: ['vec3f', 'vec3<f32>'], result: 'f32', cost: WGSL_BUDGET });
  assert.deepEqual(checkWgsl('fn f(a: f32) -> f32 { return a * 2.0 + sin(a); }'), { params: ['f32'], result: 'f32', cost: 4 });
  // A text without a loop costs its whole work, what it calls included.
  const called = checkWgsl('fn f(a: f32) -> f32 { return g(a) + g(a); } fn g(a: f32) -> f32 { return a * a + a; }');
  assert.equal(called.cost, (checkWgsl('fn f(a: f32) -> f32 { return g(a) + g(a); } fn g(a: f32) -> f32 { return a; }').cost) + 4);
});

test('what the page does not know is refused, by line and by name', () => {
  const refused = {
    'fn f(a: f32) -> f32 { return render.cameraPosition.x; }': 'member is a swizzle',
    'fn f(a: f32) -> f32 { return a + nodeVar0; }': '`nodeVar0` is declared nowhere',
    '@group(0) @binding(0) var<storage> b: array<f32>; fn f() -> f32 { return 1.0; }': '`@`',
    'fn f() -> f32 { var<private> x: f32; return x; }': 'address space',
    'fn f(a: f32) -> f32 {\n return dpdx(a); }': 'line 2: `dpdx` is a derivative',
    'fn f(a: f32) -> f32 { return textureSample(t, s, vec2f(a)).x; }': 'a texture',
    'fn f(a: f32) -> f32 { var x: array<f32, 1000>; return x[0]; }': 'at most 256 numbers',
    'fn f(a: f32) -> f32 { var x: array<array<f32, 16>, 17>; return x[0][0]; }': 'at most 256 numbers',
    'struct S { a: f32 } fn f() -> f32 { return 1.0; }': '`struct` does',
    'enable f16; fn f() -> f32 { return 1.0; }': '`enable` does',
    'fn f(x: vec3) -> f32 { return 1.0; }': 'its element type',
    'fn f() { }': 'must return',
    'fn f(a: array<f32, 4>) -> f32 { return a[0]; }': 'its parameters are',
    'fn f() -> f32 { return 1.0; } // ‮': 'plain ASCII',
    'fn f() -> f32 { return 1.0; } /* /*': 'not closed',
    'fn f() -> f32 { return ((((((((((((((((((((((((((((((((((((((((((((((((((((((((((((((((((1.0)))))))))))))))))))))))))))))))))))))))))))))))))))))))))))))))))); }': 'nested',
    'fn f() -> f32 { return 1.0; } fn f() -> f32 { return 2.0; }': 'declared twice',
    'fn constructor() -> f32 { return 1.0; } fn f() -> f32 { return toString; }': 'declared nowhere',
    'fn f() -> f32 { return 1h; }': 'number',
    'const x = 1.0;': 'must have a function',
    [`fn f() -> f32 { return 1.0; }${' '.repeat(17000)}`]: 'characters',
  };
  for (const [text, part] of Object.entries(refused)) {
    const why = checkWgsl(text);
    assert.equal(typeof why, 'string', `passed: ${text.slice(0, 80)}`);
    assert.ok(why.includes(part), `"${why}" does not say "${part}"`);
  }
  for (const odd of [undefined, null, 5, {}, [], 'x'.repeat(1e6)]) assert.equal(typeof checkWgsl(odd), 'string');
});

test('the page writes every name anew and counts every function and every turn of a loop', () => {
  const { main, rest } = rewriteWgsl(MARCH, 7);
  assert.match(main, /^fn mv7_march\(mv7_o: vec3f, mv7_d: vec3<f32>\) -> f32 \{ mv7c = \d+u;/);
  assert.match(rest, /^var<private> mv7c: u32;/);
  assert.match(rest, /const mv7_STEPS = 64;/);
  assert.match(rest, new RegExp(`fn mv7_ball\\(mv7_p: vec3f, mv7_r: f32\\) -> f32 \\{ mv7c \\+= \\d+u; if \\(mv7c > ${WGSL_BUDGET}u\\) \\{ return f32\\(\\); \\}`));
  assert.ok(!/\/\/|\/\*/.test(main + rest), 'comments are gone');
  // Each of the three loops breaks on the counter at the top of its body.
  const turns = [...main.matchAll(/(for \([^{]*\)|loop|while [^{]*) \{ mv7c \+= \d+u; if \(mv7c > \d+u\) \{ break; \}/g)];
  assert.equal(turns.length, 3);
});

test('no name in what the page writes is one the text did not declare or the language does not have', () => {
  const texts = [MARCH, 'fn a(x: f32) -> f32 { var s = x; for (var i = 0u; i < 4u; i++) { s = b(s); } return s; } fn b(y: f32) -> f32 { let k: f32 = 2.0; return select(y, y * k, y > 0.5); }'];
  const ours = /^(mv\d+_[A-Za-z0-9_]+|mv\d+c)$/;
  const language = new Set(['fn', 'let', 'var', 'const', 'return', 'if', 'else', 'loop', 'for', 'while', 'break', 'continue', 'continuing', 'private', 'u32', 'f32', 'i32', 'bool', 'vec3f', 'vec3', 'length', 'select', 'true', 'false', 'x', 'y', 'z']);
  for (const text of texts) {
    const { main, rest } = rewriteWgsl(text, 0);
    for (const [name] of (main + rest).matchAll(/(?<![0-9A-Za-z_.])[A-Za-z_][A-Za-z0-9_]*/g)) assert.ok(ours.test(name) || language.has(name) || /^\d/.test(name), `\`${name}\` is neither ours nor the language's`);
  }
});

test('every way to run again passes the counter: a loop of any kind, and every function', () => {
  // Strip the counters away and nothing may be left that repeats: each loop keyword and each fn is followed by one.
  const text = 'fn a(x: f32) -> f32 { var s = x; loop { s = s + 1.0; } while (true) { s = s * 2.0; } for (;;) { s = c(s); } return s; } fn c(y: f32) -> f32 { loop { } return y; }';
  assert.equal(typeof checkWgsl(text), 'object');
  const { main, rest } = rewriteWgsl(text, 1), all = main + rest;
  const loops = [...all.matchAll(/\b(loop|while|for)\b/g)].length, functions = [...all.matchAll(/\bfn\b/g)].length;
  const counted = [...all.matchAll(/\{ mv1c (\+=|=) \d+u;/g)].length;
  assert.equal(loops, 3 + 1);
  assert.equal(counted, loops + functions);
});

test('a plain counted loop costs its turns times one turn, loops in loops multiplied', () => {
  const cost = (text) => { const shape = checkWgsl(text); assert.equal(typeof shape, 'object', shape); return shape.cost; };
  const counted = (header, body = 's = s * 1.5 + a;') => cost(`fn f(a: f32) -> f32 { var s = a; for (${header}) { ${body} } return s; }`);
  const [none, one, four] = [0, 1, 4].map((n) => counted(`var i = 0; i < ${n}; i++`));
  const turn = one - none;
  assert.ok(turn > 3 && none < turn, `one turn costs ${turn}, none ${none}`);
  assert.equal(four, none + 4 * turn);
  // The other tests, steps and types count the same four turns.
  for (const header of ['var i = 1; i <= 4; i++', 'var i = 4; i > 0; i--', 'var i = 3; i >= 0; i--', 'var i = 0; i < 8; i += 2', 'var i = 0u; i < 4u; i++',
    'var i: u32 = 0; i != 4; i++', 'var i = 0x0; i < 0x4; i++']) assert.equal(counted(header), four, header);
  // A minus sign in the header is one unit more in each turn.
  for (const header of ['var i = 7; i > -1; i -= 2', 'var i: i32 = -2; i < 2; i++', 'var i = -3; i <= 0; i++']) assert.equal(counted(header), four + 4, header);
  assert.equal(counted('var i = 0; i < 4; i++', 'if (s > 9.0) { break; } if (s < 0.0) { continue; } s = s * 1.5 + a;'), four + 4 * 4, 'break and continue only shorten it: two tests in each turn');
  assert.equal(counted('var i = 5; i < 5; i++'), none, 'a loop whose test fails at once');
  assert.ok(counted('var i = 0; i < 4; i++', 's = s + f32((i)) * a;') < WGSL_BUDGET, 'reading the variable through parentheses keeps it counted');
  const nested = (n, m) => cost(`fn f(a: f32) -> f32 { var s = a; for (var j = 0; j < ${n}; j++) { for (var i = 0; i < ${m}; i++) { s = s * 1.5 + a; } } return s; }`);
  assert.equal(nested(3, 3) - nested(3, 0), 9 * (nested(1, 1) - nested(1, 0)));
  // What the loop calls is counted in each turn.
  const calls = (n) => cost(`fn f(a: f32) -> f32 { var s = a; for (var i = 0; i < ${n}; i++) { s = g(s); } return s; } fn g(y: f32) -> f32 { return y * y + y; }`);
  assert.equal(calls(4) - calls(0), 4 * (calls(1) - calls(0)));
  assert.ok(calls(1) - calls(0) > 4);
});

test('a loop the page cannot count costs the whole budget, and no text costs more', () => {
  const body = '{ s = s * 1.5 + a; }';
  for (const loop of [
    `for (var i = 0; i < 4; i++) { i = i + 0; s = s + a; }`, `for (var i = 0; i < 4; i++) { i++; }`, `for (var i = 0; i < 4; i++) { let p = &i; s = s + a; }`,
    `while (s < 4.0) ${body}`, `loop { if (s > 4.0) { break; } s = s * 1.5 + a; }`, `for (;;) ${body}`, `for (var i = 0; i < 4; i = i + 1) ${body}`,
    `for (var i = 0; i < 4; i--) ${body}`, `for (var i = 0; i != 5; i += 2) ${body}`, `for (var i = 0; i < 4; i += 0) ${body}`, `for (var i = 4u; i >= 0u; i--) ${body}`,
    `for (var i = 0.0; i < 4.0; i += 1.0) ${body}`, `for (var i = 0; i < n; i++) ${body}`, `for (var i = 0; 4 > i; i++) ${body}`,
    `for (var i = 2147483640; i < 2147483647; i += 4) ${body}`, `for (var i = 0; i < 2000; i++) ${body}`,
    `for (var i = 0; i < 4; i++) { for (var j = 0; j < 4; j++) { loop { break; } } }`,
    `for (var i = 0; i < 4; i++) { (i) = 0; s = s + a; }`, `for (var i = 0; i < 4; i++) { (i)--; s = s + a; }`, `for (var i = 0; i < 4; i++) { ((i)) -= 1; s = s + a; }`,
    `for (var i = 0; i < 4; i++) { let p = &(i); s = s + a; }`,
  ]) {
    const shape = checkWgsl(`const n = 4; fn f(a: f32) -> f32 { var s = a; ${loop} return s; }`);
    assert.equal(typeof shape, 'object', shape);
    assert.equal(shape.cost, WGSL_BUDGET, loop);
  }
  assert.ok(checkWgsl(`fn f(a: f32) -> f32 { var s = a; for (var i = 0; i < 20; i++) ${body} return s; }`).cost < WGSL_BUDGET);
});

test('surface functions read explicit levels from live textures within the sampled budget', async () => {
  const { checkTable } = await import('../sandbox/ops.ts');
  const w = 'fn read(t: texture_2d<f32>, s: sampler) -> vec4f { return textureSampleLevel(t,s,vec2f(0.),0.); }';
  assert.ok(checkWgsl(w).cost >= 16);
  const table = [{o:'texture',r:1},{o:'wgsl',w,a:[0,0]}];
  const check = () => checkTable(table, {nodes:32,nodeCost:2048}, () => true, 'surface');
  assert.equal(check(), null);
  table[0] = {o:'positionWorld'};
  assert.match(check(), /texture\(map\)/);
  assert.match(checkWgsl(w.replace('texture_2d<f32>', 'texture_storage_2d')), /type/);
  assert.match(rewriteWgsl(w.replace('return', 'loop { break; } return'), 0).main, /8192u/);
});

test('sampled work has a separate allowance without lifting the ordinary node limit', async () => {
  const {checkTable, tableCost} = await import('../sandbox/ops.ts');
  const w = 'fn read(t: texture_2d<f32>) -> vec4f { loop { break; } return textureLoad(t,vec2i(0),0); }';
  const table = [{o:'texture',r:1},{o:'wgsl',w,a:[0]}];
  const check = (nodeCost, sampledWork) => checkTable(table,{nodes:8,nodeCost,sampledWork},()=>true,'surface');
  assert.match(check(16, 8191), /sampled WGSL/);
  assert.match(check(15, 8192), /costs more/);
  assert.equal(check(16, 8192), null);
  const sampled = {work:0};
  assert.equal(tableCost(table, sampled),16);
  assert.equal(tableCost(table, sampled),16);
  assert.equal(sampled.work,16384);
});

test('array views require matching WGSL texture dimensions', async () => {
  const { checkTable } = await import('../sandbox/ops.ts');
  const w = 'fn layer(t: texture_2d_array<f32>) -> vec4f { return textureLoad(t, vec2i(0), 2, 0); }';
  const table = [{o:'texture',r:1},{o:'wgsl',w,a:[0]}];
  const check = layers => checkTable(table, {nodes:32,nodeCost:2048}, () => true, 'surface', () => layers);
  assert.equal(check(true), null);
  assert.match(check(false), /dimension/);
});

test('only bounded depth passes supply a depth view', async () => {
  const { checkTable } = await import('../sandbox/ops.ts');
  const w = 'fn depth(t: texture_depth_2d) -> f32 { return textureLoad(t,vec2i(0),0); }';
  const table = [{o:'passDepth',v:[1,2048,20,1,1,1,0.1,100,1,0]}, {o:'wgsl',w,a:[0]}];
  const check = () => checkTable(table, {nodes:32,nodeCost:2048}, () => true, 'surface');
  assert.equal(check(), null);
  table[0].v[1]++;
  assert.match(check(), /invalid render pass/);
  table[0].v[1] = 512;
  table[0].o = 'passColor';
  assert.match(check(), /invalid render pass/);
  table[0].v[8] = 0;
  assert.match(check(), /texture/);
});
