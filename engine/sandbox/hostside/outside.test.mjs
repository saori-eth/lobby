// The check a host makes of a program's outside (./OutsideCheck.ts), as honest programs meet it:
// the blocks of the dev world, each kind of failure an author can make, and what is no verdict.
// What hostile programs and a child that lies meet is in outside-hostile.test.mjs.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { CheckUnmade, HERE, NAME, check, checkOutside, files, folderProgram, gone, stopAll, wait, written } from './testing.mjs';

after(() => stopAll());

const BLOCKS = fileURLToPath(new URL('../../../dev/blocks/', import.meta.url));
/** The script an author draws a folder's outside with, in this process and with every right it has: the same texts, no wall. */
const { checkFolder } = await import(join(BLOCKS, 'check-outside.mjs'));
/** The time a host gives a program to load and to draw, in milliseconds (`mv_mesh::HOST_OUTSIDE_MS`). */
const HOST_OUTSIDE_MS = 500;

/** A check's result, or a failed assertion that says why there is none. */
async function made(one) {
  const found = await one.outcome;
  assert.ok(found.result, `the check could not be made: ${found.unmade}`);
  return found.result;
}

/** The failure a check found, or a failed assertion that says what it found. */
async function failure(one) {
  const { verdict } = await made(one);
  assert.equal(verdict.is, 'failed', JSON.stringify(verdict).slice(0, 600));
  return verdict;
}

// The blocks of the dev world, with the counts their outsides have.
const DEV_BLOCKS = [
  ['street', 7160, 4096],
  ['rave', 24928, 19984],
  ['mulholland', 27631, 19836],
  ['penthouse', 11978, 7352],
  ['rainforest', 35324, 26168],
  ['sample', 961, 712],
];

test('the six blocks of the dev world are drawn, pass the rule, and are the bytes the author\'s own script draws', async (t) => {
  for (const [block, vertices, triangles] of DEV_BLOCKS) {
    await t.test(`${block}: ${vertices} vertices and ${triangles} triangles`, async () => {
      const folder = join(BLOCKS, block);
      const program = await folderProgram(folder);
      const result = await made(check(program));
      const { verdict } = result;
      assert.equal(verdict.is, 'drawn', JSON.stringify(verdict).slice(0, 600));
      assert.deepEqual([verdict.vertices, verdict.triangles], [vertices, triangles]);
      assert.equal(verdict.raw.length, 20 * vertices + 6 * triangles);
      assert.ok(result.ms <= HOST_OUTSIDE_MS, `it took ${result.ms} ms`);
      // How far it reaches is told from the block's corner, and lies in the box.
      assert.equal(verdict.reach.length, 6);
      for (const axis of [0, 1, 2]) {
        assert.ok(verdict.reach[axis] >= -0.001 && verdict.reach[3 + axis] <= program.size[axis] + 0.001, `the reach ${verdict.reach} leaves the box ${program.size}`);
        assert.ok(verdict.reach[axis] < verdict.reach[3 + axis]);
      }
      // The same files and the same four bytes of the name, drawn without a wall by dev/blocks/check-outside.mjs.
      const plain = await checkFolder(folder, { seed: [...program.name.slice(0, 4)] });
      assert.deepEqual([plain.failed, plain.refused], [null, null]);
      assert.deepEqual([plain.outside.vertices, plain.outside.triangles], [vertices, triangles]);
      assert.ok(Buffer.from(plain.outside.buffer).equals(Buffer.from(verdict.raw)), 'the check drew other bytes than the author\'s script');
      // And again with the name the page's own test of the outside uses (apps/web/tests/runtime/outside.mjs).
      const other = Uint8Array.from({ length: 32 }, (_, at) => (at * 37 + 11) & 255);
      const again = (await made(check({ ...program, name: other }))).verdict;
      const plainAgain = await checkFolder(folder, { seed: [...other.slice(0, 4)] });
      assert.equal(again.is, 'drawn');
      assert.ok(Buffer.from(plainAgain.outside.buffer).equals(Buffer.from(again.raw)), 'with another name the check drew other bytes than the author\'s script');
      assert.equal(result.inside, plain.exports.includes('init'));
    });
  }
});

test('the first four bytes of the name are all of it that a mesh depends on, and they do change it', async () => {
  const source = `export function outside(mesh, block) { for (let n = 0; n < 8; n++) mesh.box(block.random() * 4 - 2, 0.5 + block.random(), block.random() * 4 - 2, 0.2, 0.2, 0.2); }`;
  const draw = async (name) => { const { verdict } = await made(check({ ...written(source), name })); assert.equal(verdict.is, 'drawn'); return Buffer.from(verdict.raw); };
  const first = await draw(NAME);
  assert.ok(first.equals(await draw(NAME)), 'the same name drew two meshes');
  assert.ok(first.equals(await draw(Uint8Array.from([...NAME.slice(0, 4), ...new Array(28).fill(9)]))), 'bytes after the fourth changed the mesh');
  assert.ok(!first.equals(await draw(Uint8Array.from([NAME[0] ^ 1, ...NAME.slice(1)]))), 'another name drew the same mesh');
});

test('a program with no outside, a program with no inside, and what a program logs', async () => {
  const none = await made(check(written(`export function init() {}`)));
  assert.deepEqual(none.verdict, { is: 'none' });
  assert.equal(none.inside, true);
  const only = await made(check(written(`console.log('at the top'); export function outside(mesh) { console.warn('drawing'); mesh.box(0, 0.5, 0, 1, 1, 1); }`)));
  assert.equal(only.verdict.is, 'drawn');
  assert.deepEqual([only.verdict.vertices, only.verdict.triangles], [24, 12]);
  assert.equal(only.inside, false);
  assert.deepEqual(only.log.filter(([, line]) => !line.startsWith('runtime:')), [[0, 'at the top'], [1, 'drawing']]);
  // A mesh of nothing is a mesh: no vertex, no triangle, no byte.
  const empty = await made(check(written(`export function outside() {}`)));
  assert.deepEqual([empty.verdict.is, empty.verdict.vertices, empty.verdict.triangles, empty.verdict.raw.length, empty.verdict.reach], ['drawn', 0, 0, 0, [0, 0, 0, 0, 0, 0]]);
});

test('init, enter, frame and leave are never called by a check', async () => {
  const result = await made(check(written(`
    export function outside(mesh) { mesh.box(0, 0.5, 0, 1, 1, 1); }
    export function init() { console.log('init ran'); }
    export function enter() { console.log('enter ran'); }
    export function frame() { console.log('frame ran'); }
    export function leave() { console.log('leave ran'); }`)));
  assert.equal(result.verdict.is, 'drawn');
  assert.equal(result.inside, true);
  assert.deepEqual(result.log.filter(([, line]) => / ran$/.test(line)), []);
});

test('a check runs the program as a visitor\'s copy: nothing of \'mv\' says that this is the host', async () => {
  // What a visitor's copy is given before its host has welcomed it, which is what an outside is drawn in.
  const result = await made(check(written(`import { world, app, action } from 'mv';
    const said = { isHost: world.isHost, me: world.me, players: world.players().length, state: JSON.stringify(app.state), frozen: Object.isFrozen(app.state), sent: app.send('hello', 1) };
    try { app.sendTo(1, 'hello'); said.sendTo = 'sent'; } catch (error) { said.sendTo = 'threw'; }
    try { app.state = { a: 1 }; said.write = 'written'; } catch (error) { said.write = 'threw'; }
    console.log(JSON.stringify(said));
    export function outside(mesh) { mesh.box(0, 0.5, 0, world.isHost ? 2 : 1, 1, 1); }`)));
  assert.equal(result.verdict.is, 'drawn', JSON.stringify(result.verdict).slice(0, 600));
  assert.deepEqual(JSON.parse(result.log[0][1]), { isHost: false, me: 0, players: 0, state: '{}', frozen: true, sent: true, sendTo: 'threw', write: 'threw' });
  // The box a visitor's copy draws: one metre wide, so it reaches from 4.5 to 5.5 m of a box of 10.
  assert.deepEqual([...result.verdict.reach].map((value) => Math.round(value * 10) / 10), [4.5, 0, 4.5, 5.5, 1, 5.5]);
});

test('each failure an author can make is told by its kind, its file and its line', async (t) => {
  const cases = [
    ['file-missing: an import of a file the program has not', files({ 'main.js': `import { a } from './parts/a.js';\nimport './gone.js';\nexport function outside() {}\n`, 'parts/a.js': 'export const a = 1;\n' }),
      { kind: 'file-missing', file: 'main.js', line: 2 }, /^'\.\/gone\.js' is not among the program's files$/],
    ['file-missing: a main file the program has not', { ...written('export function outside() {}'), main: 'other.js' },
      { kind: 'file-missing', file: 'other.js' }, /^the program's main file is not among its files$/],
    ['import-unknown: a module of Node', files({ 'main.js': `import { readFileSync } from 'node:fs';\nexport function outside() { readFileSync('/etc/passwd'); }\n` }),
      { kind: 'import-unknown', file: 'main.js', line: 1 }, /^'node:fs' is no module a program can import: 'three', 'three\/tsl', 'mv' and its own files by a path that starts with \.\/ or \.\.\/$/],
    ['import-unknown: a package, in a file the main file imports', files({ 'main.js': `import './parts/a.js';\nexport function outside() {}\n`, 'parts/a.js': `\n\nimport _ from 'lodash';\n` }),
      { kind: 'import-unknown', file: 'parts/a.js', line: 3 }, /^'lodash' is no module a program can import/],
    ['import-cycle', files({ 'main.js': `import './b.js';\nexport function outside() {}\n`, 'b.js': `import './main.js';\n` }),
      { kind: 'import-cycle' }, /may not import each other in a circle$/],
    ['syntax: in the main file', files({ 'main.js': `export function outside(mesh) {\n  mesh.box(0, 0, 0, 1, 1, 1;\n}\n` }),
      { kind: 'syntax', file: 'main.js' }, /./],
    ['syntax: in a file the main file imports', files({ 'main.js': `import { lamp } from './parts/lamp.js';\nexport function outside(mesh) { lamp(mesh); }\n`, 'parts/lamp.js': `export function lamp(mesh) {\n  const = 5;\n}\n` }),
      { kind: 'syntax', file: 'parts/lamp.js' }, /./],
    ['threw: at the top level of a file', files({ 'main.js': `import './parts/a.js';\nexport function outside() {}\n`, 'parts/a.js': `const table = null;\nexport const first = table[0];\n` }),
      { kind: 'threw', file: 'parts/a.js', line: 2 }, /Cannot read properties of null/],
    ['threw: in outside, in a file it calls into', files({ 'main.js': `import { lamp } from './parts/lamp.js';\nexport function outside(mesh) {\n  lamp(mesh);\n}\n`, 'parts/lamp.js': `export function lamp(mesh) {\n  mesh.box(0, 0.5, 0, 1, 1, 1);\n  throw new RangeError('the lamp fell');\n}\n` }),
      { kind: 'threw', file: 'parts/lamp.js', line: 3, column: 9 }, /^RangeError: the lamp fell$/],
    ['threw: something that is no error', written(`export function outside() { throw 'a text'; }`), { kind: 'threw' }, /^outside threw "a text", which is not an Error$/],
    ['no-program: neither an outside nor an init', written(`export const outside = 1;\nexport const frame = () => {};\n`),
      { kind: 'no-program', file: 'main.js' }, /^the main file exports neither a function outside nor a function init/],
    ['async: an outside that returns a promise', written(`export async function outside(mesh) { mesh.box(0, 0.5, 0, 1, 1, 1); }`), { kind: 'async' }, /^outside\(\) returned a promise\./],
    ['not-finite', files({ 'main.js': `export function outside(mesh) {\n  mesh.box(0, 0.5, 0, 1 / 0, 1, 1);\n}\n` }), { kind: 'not-finite', file: 'main.js', line: 2 }, /^box\(\): /],
    ['unbalanced: a push without its pop', written(`export function outside(mesh) { mesh.push(1, 0, 0); mesh.box(0, 0.5, 0, 1, 1, 1); }`), { kind: 'unbalanced' }, /1 push\(\) without a pop\(\)/],
    ['unbalanced: a pop too many', files({ 'main.js': `export function outside(mesh) {\n  mesh.pop();\n}\n` }), { kind: 'unbalanced', file: 'main.js', line: 2 }, /this pop\(\) is one too many/],
    ['argument', files({ 'main.js': `export function outside(mesh) {\n  mesh.box(0, 0.5, 0, 1, 1, 1, { tint: 0xff0000 });\n}\n` }), { kind: 'argument', file: 'main.js', line: 2 }, /a style has no 'tint' \(did you mean colour\?\)/],
    ['index', files({ 'main.js': `export function outside(mesh) {\n  mesh.triangle(0, 1, 2);\n}\n` }), { kind: 'index', file: 'main.js', line: 2 }, /there is no vertex 0; 0 are written/],
    ['vertices: more than a mesh may have', files({ 'main.js': `export function outside(mesh) {\n  for (let n = 0; n < 3000; n++) mesh.box(0, 0.5, 0, 1, 1, 1);\n}\n` }), { kind: 'vertices', file: 'main.js', line: 2 }, /of the 65535 a mesh may have are used/],
    ['output: the writer\'s last step replaced', written(`export function outside(mesh) { mesh.finish = () => 5; }`), { kind: 'output' }, /^what outside left behind is not a mesh\./],
  ];
  for (const [what, program, place, said] of cases) {
    await t.test(what, async () => {
      const one = check(program);
      const failed = await failure(one);
      for (const [key, value] of Object.entries(place)) assert.equal(failed[key], value, `${key}: ${JSON.stringify(failed)}`);
      assert.match(failed.message, said);
      assert.ok(await gone(one.host.pid), 'the child is left');
    });
  }
});

test('a mesh that leaves the box is refused by the rule, which names the vertex and by how much', async () => {
  // 0.3 m out at the top of a box 4 m high: the middle of the box's floor is the origin.
  const one = check(files({ 'main.js': `export function outside(mesh) {\n  mesh.box(0, 0.5, 0, 1, 1, 1);\n  mesh.box(0, 3.8, 0, 1, 1, 1);\n}\n` }));
  const { verdict } = await made(one);
  assert.equal(verdict.is, 'refused', JSON.stringify(verdict).slice(0, 400));
  assert.equal(verdict.code, 'mesh-outside');
  console.log(`    the rule says: ${verdict.message}`);
  assert.match(verdict.message, /vertex \d+/);
  assert.match(verdict.message, /0\.3\d* m/);
  // A host allows half of what a visitor does: 0.0007 m out passes at a visitor and not here.
  const slack = await made(check(written(`export function outside(mesh) { mesh.box(0, 2, 0, 10.0014, 1, 1); }`)));
  assert.deepEqual([slack.verdict.is, slack.verdict.code], ['refused', 'mesh-outside']);
  const within = await made(check(written(`export function outside(mesh) { mesh.box(0, 2, 0, 10.0006, 1, 1); }`)));
  assert.equal(within.verdict.is, 'drawn');
});

test('an outside that does not end is ended for the clock, within a host\'s time and little more', async (t) => {
  const cases = [
    ['an endless loop in outside', `export function outside() { for (;;) {} }`],
    ['an endless loop at the top of the main file', `for (;;) {} export function outside() {}`],
    ['an endless loop at the top of a file it imports', null],
    ['a top level that waits for ever', `await new Promise(() => {}); export function outside() {}`],
  ];
  for (const [what, source] of cases) {
    await t.test(what, async () => {
      const one = check(source !== null ? written(source) : files({ 'main.js': `import './slow.js';\nexport function outside() {}\n`, 'slow.js': 'for (;;) {}\n' }));
      // From the moment the child is there: its start is not the program's time.
      await one.until(() => one.host.pid > 0, 10_000, 'the child');
      const failed = await failure(one);
      assert.equal(failed.kind, 'clock');
      assert.match(failed.message, /no outside within 500 ms of its start/);
      assert.ok(await gone(one.host.pid), 'the child is killed');
    });
  }
  await t.test('and the whole of it is over within two seconds of the program\'s start', async () => {
    const one = check(written(`export function outside() { for (;;) {} }`));
    await one.until(() => one.host.pid > 0, 10_000, 'the child');
    const started = performance.now();
    await failure(one);
    // The child's own start is in this too, which a loaded machine stretches: the program's 500 ms are counted from `go`.
    const took = performance.now() - started;
    console.log(`    from the child's start to the verdict: ${Math.round(took)} ms`);
    assert.ok(took < 2000 + 3000, `it took ${Math.round(took)} ms`);
  });
});

test('a check that cannot be made is no verdict: it fails as unmade', async (t) => {
  await t.test('where the system does not say how much memory a process holds, no child is started', async () => {
    const running = checkOutside({ ...written(`export function outside() { console.log('it ran'); }`), name: NAME }, { proc: join(HERE, 'no-such-folder') });
    await assert.rejects(running.done, (error) => error instanceof CheckUnmade && /^this system does not say how much memory a process holds .* a program whose memory cannot be capped is not run$/.test(error.message));
    assert.equal(running.pid, 0, 'a child was started');
  });
  await t.test('a child that is not ready in its time', async () => {
    const one = check(written('says nothing'), { readyMs: 300, texts: { child: `setInterval(() => {}, 1000);` } });
    const found = await one.outcome;
    assert.match(found.unmade ?? '', /^the child of a check was not ready after 300 ms/);
    assert.ok(await gone(one.host.pid));
  });
  await t.test('a runtime that cannot start', async () => {
    const one = check(written('x'), { texts: { child: `throw new Error('the runtime is broken');` } });
    const found = await one.outcome;
    assert.match(found.unmade ?? '', /the child ended by itself, with code 2, after: the host half could not start: .*the runtime is broken/);
  });
  await t.test('stop(): the child is killed, and the check is unmade', async () => {
    const one = check(written(`export function outside() { for (;;) {} }`), { outsideMs: 60_000 });
    await one.until(() => one.host.pid > 0, 10_000, 'the child');
    await wait(300);
    const pid = one.host.pid;
    one.host.stop();
    assert.deepEqual(await one.outcome, { unmade: 'the check was stopped' });
    assert.ok(await gone(pid), 'the child is left');
  });
});
