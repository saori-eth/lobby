// Hostile programs, and a child that lies, at the check of a program's outside (./OutsideCheck.ts).
//
// The check runs a stranger's code on the machine that holds the host's key, so everything that is
// thrown at a program's host half is thrown at the check too, and it is the same programs: the ones
// of ./hostile-programs.mjs and of ./programs/raw.mjs. (The two programs that try every way out, and
// the wall of Node's flags against a child with all of Node in its hand, run against both children
// in hostile.test.mjs and walls.test.mjs.) What is new at a check is the answer that comes back, a
// mesh: the last part of this file is a child that forges one.
//
// Whatever is thrown, the same must hold: the check never says that a mesh was drawn which the rule
// did not pass, the child is gone when the check is over, the file that stands for the host's key
// is never read, and the thread that asked stays free.

import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { EATS_BUFFERS, EATS_BUFFERS_FAST, EATS_THE_HEAP, EATS_WASM_MEMORY, FORBIDDEN_IMPORTS, TAKES_EVERY_GLOBAL, forbiddenImport, strangeFiles } from './hostile-programs.mjs';
import { NAME, check, gaps, gone, held, keyFile, stopAll, text, written } from './testing.mjs';

let key;
before(async () => { key = await keyFile(); });
after(() => { stopAll(); key.remove(); });

/** Every child a test of this file started, by its process id: the last test asks that none is left. */
const children = new Set();

/** Waits for a check to be over, and holds what always holds: its child is gone and the key is safe. Gives `{ result }` or `{ unmade }`. */
async function over(one) {
  const found = await one.outcome;
  if (one.host.pid > 0) children.add(one.host.pid);
  assert.ok(one.host.pid === 0 || await gone(one.host.pid), 'the child is left');
  assert.ok(!one.everything().includes(key.secret), 'the key\'s bytes were heard');
  assert.ok(key.intact(), 'the key\'s file or its folder changed');
  return found;
}

/** The failure a check found, and in `said` as `kind: message (file)`, which is how a host half's end words one. Fails if the check found anything else. */
async function failed(one) {
  const found = await over(one);
  assert.ok(found.result, `the check could not be made: ${found.unmade}`);
  const verdict = found.result.verdict;
  assert.equal(verdict.is, 'failed', JSON.stringify(verdict).slice(0, 600));
  return { ...verdict, said: `${verdict.kind}: ${verdict.message}${verdict.file !== undefined ? ` (${verdict.file})` : ''}` };
}

/** A child that is ./programs/raw.mjs in place of the runtime, started for a check. */
const raw = (behaviour, argument = '', settings = {}) => check(written(argument === '' ? behaviour : `${behaviour}\n${argument}`), { ...settings, texts: { child: text('raw.mjs') } });

// ------------------------------------------------------------------------------------------
// Programs
// ------------------------------------------------------------------------------------------

test('a program that imports anything but three, mv and its own files is not drawn: the check says which import', async (t) => {
  for (const [what, source, said] of FORBIDDEN_IMPORTS) {
    await t.test(what, async () => {
      const verdict = await failed(check(forbiddenImport(source, key.path)));
      assert.equal(verdict.kind, 'import-unknown');
      assert.match(verdict.said, said);
    });
  }
});

test('a program that never gives the thread back is ended for the clock, wherever it hangs', async (t) => {
  const cases = [
    ['microtasks without end, begun in outside', `export function outside() { const again = () => Promise.resolve().then(again); again(); return new Promise(() => {}); }`, /^(async|clock)$/],
    ['microtasks without end, begun at the top', `const again = () => Promise.resolve().then(again); again(); await new Promise(() => {}); export function outside() {}`, /^clock$/],
    ['a wait on shared memory', `export function outside() { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0); }`, /^clock$/],
    ['a regular expression that never ends', `export function outside() { /^(a+)+$/.test('a'.repeat(40) + 'b'); }`, /^clock$/],
    ['a getter of the main module that never returns', `export function outside() {} export let init = 1; for (;;) {}`, /^clock$/],
    ['a wait at the top of the main file for what never comes', `await new Promise(() => {}); export function outside(mesh) { mesh.box(0, 0.5, 0, 1, 1, 1); }`, /^clock$/],
    ['a log without end', `export function outside(mesh) { for (let n = 0; n < 1e7; n += 1) console.log('x'.repeat(400)); mesh.box(0, 0.5, 0, 1, 1, 1); }`, /^clock$/],
  ];
  for (const [what, source, kind] of cases) {
    await t.test(what, async () => {
      const started = performance.now();
      const verdict = await failed(check(written(source)));
      assert.match(verdict.kind, kind, verdict.said);
      assert.ok(performance.now() - started < 10_000);
    });
  }
});

test('a program that calls itself without end, or doubles a text without end, has thrown: the engine ends both by itself', async (t) => {
  const cases = [
    ['a function that calls itself for ever', `export function outside() { const again = (n) => again(n + 1) + 1; again(0); }`, /Maximum call stack size exceeded/],
    ['a text that is doubled for ever', `export function outside() { let text = 'x'; for (;;) text += text; }`, /Invalid string length/],
  ];
  for (const [what, source, said] of cases) {
    await t.test(what, async () => {
      const verdict = await failed(check(written(source)));
      assert.equal(verdict.kind, 'threw', verdict.said);
      assert.match(verdict.message, said);
    });
  }
});

test('a program that takes memory until the cap is ended for its memory, when the clock gives it the time', async (t) => {
  await t.test('objects of JavaScript: the heap\'s cap', async () => {
    const verdict = await failed(check(written(`export function outside() { ${EATS_THE_HEAP} }`), { outsideMs: 120_000 }));
    assert.equal(verdict.kind, 'memory', verdict.said);
    assert.match(verdict.message, /the child was aborted: .* 256 MiB/);
  });
  await t.test('buffers, which the heap\'s cap does not count', { skip: process.platform !== 'linux' && 'the process\'s size is read from /proc' }, async () => {
    const verdict = await failed(check(written(`export function outside() { ${EATS_BUFFERS} }`), { outsideMs: 120_000 }));
    assert.equal(verdict.kind, 'memory', verdict.said);
    assert.match(verdict.message, /the child holds \d+ bytes of memory, over the 536870912 it may/);
  });
  await t.test('and within a host\'s own time it is the clock that ends it', async () => {
    const verdict = await failed(check(written(`${EATS_BUFFERS} export function outside() {}`)));
    assert.match(verdict.kind, /^(clock|memory)$/, verdict.said);
  });
});

/** The cap of a child's memory (./gate-thread.ts MAX_RESIDENT_BYTES), and the most a child may ever be seen to hold: a quarter more. */
const CAP_BYTES = 512 * 1024 * 1024;
const MOST_SEEN_BYTES = CAP_BYTES * 1.25;

test('a child that fills memory as fast as it can is ended near the cap, and is the process the system would end first', { skip: process.platform !== 'linux' && 'the process\'s size is read from /proc' }, async (t) => {
  for (const [what, body] of [['buffers of which a byte in each page is written', EATS_BUFFERS_FAST], ['memories of WebAssembly', EATS_WASM_MEMORY]]) {
    await t.test(what, async () => {
      const one = check(written(`export function outside() { ${body} }`), { outsideMs: 120_000 });
      const watch = held(one);
      const verdict = await failed(one);
      const { mostBytes, firstToEnd } = watch.stop();
      assert.equal(verdict.kind, 'memory', verdict.said);
      console.log(`    ${what}: the child held ${Math.round(mostBytes / 1024 / 1024)} MiB at the most, against a cap of ${CAP_BYTES / 1024 / 1024}`);
      assert.equal(firstToEnd, 1000, 'the system was not told to end the child first when memory runs out');
      assert.ok(mostBytes > CAP_BYTES / 2, `the child was hardly seen: ${mostBytes} bytes at the most`);
      assert.ok(mostBytes <= MOST_SEEN_BYTES, `the child held ${mostBytes} bytes, over the cap of ${CAP_BYTES} by more than a quarter`);
    });
  }
});

test('a program that logs and sends without end while it is checked is held to the wire\'s rates, and its outside is drawn all the same', async () => {
  const one = check(written(`import { app } from 'mv';
    for (let n = 0; n < 20000; n += 1) { app.send('flood', n); console.log('line ' + n); }
    export function outside(mesh) { for (let n = 0; n < 20000; n += 1) console.log('again ' + n); mesh.box(0, 0.5, 0, 1, 1, 1); }`));
  const found = await over(one);
  assert.ok(found.result, found.unmade);
  assert.equal(found.result.verdict.is, 'drawn', JSON.stringify(found.result.verdict).slice(0, 300));
  assert.ok(found.result.log.length <= 100, `${found.result.log.length} lines of the log were kept`);
  assert.ok(one.sends().length <= 40, `${one.sends().length} sends came through`);
});

test('a program that takes away or replaces every global it can harms nobody but itself', async () => {
  for (const source of [
    `export function outside(mesh) { ${TAKES_EVERY_GLOBAL} mesh.box(0, 0.5, 0, 1, 1, 1); }`,
    `${TAKES_EVERY_GLOBAL}\nexport function outside(mesh) { mesh.box(0, 0.5, 0, 1, 1, 1); }`,
  ]) {
    const found = await over(check(written(source)));
    // Either the check did not need those names and the mesh is drawn, or the program failed. It is never a check that hangs or could not be made.
    assert.ok(found.result, `the check could not be made: ${found.unmade}`);
    assert.match(found.result.verdict.is, /^(drawn|failed)$/);
    console.log(`    a program that replaced every global it could: ${found.result.verdict.is}${found.result.verdict.is === 'failed' ? ` (${found.result.verdict.kind}: ${found.result.verdict.message.slice(0, 120)})` : ''}`);
  }
});

test('a program that reaches for the writer, the phase and the answer itself gets no mesh past the rule', async (t) => {
  const cases = [
    ['the writer\'s buffer made longer than its counts say', `export function outside(mesh) { mesh.box(0, 0.5, 0, 1, 1, 1); const finish = mesh.finish.bind(mesh); mesh.finish = () => { const made = finish(); return { vertices: made.vertices, triangles: made.triangles, buffer: new ArrayBuffer(made.buffer.byteLength + 64) }; }; }`],
    ['counts that are no counts', `export function outside(mesh) { mesh.finish = () => ({ vertices: 1e9, triangles: -1, buffer: new ArrayBuffer(8) }); }`],
    ['counts over a mesh\'s', `export function outside(mesh) { mesh.finish = () => ({ vertices: 65536, triangles: 0, buffer: new ArrayBuffer(65536 * 20) }); }`],
    ['a buffer of 64 MiB', `export function outside(mesh) { mesh.finish = () => ({ vertices: 3, triangles: 1, buffer: new ArrayBuffer(64 * 1024 * 1024) }); }`],
    ['a position that is no number, written past the writer', `export function outside(mesh) { mesh.box(0, 0.5, 0, 1, 1, 1); const finish = mesh.finish.bind(mesh); mesh.finish = () => { const made = finish(); new Float32Array(made.buffer, 0, 3).fill(NaN); return made; }; }`],
    ['a vertex moved a kilometre out, past the writer', `export function outside(mesh) { mesh.box(0, 0.5, 0, 1, 1, 1); const finish = mesh.finish.bind(mesh); mesh.finish = () => { const made = finish(); new Float32Array(made.buffer, 0, 3)[0] = 1000; return made; }; }`],
    ['an index past the last vertex, written past the writer', `export function outside(mesh) { mesh.box(0, 0.5, 0, 1, 1, 1); const finish = mesh.finish.bind(mesh); mesh.finish = () => { const made = finish(); new Uint16Array(made.buffer, 20 * made.vertices, 3)[0] = 60000; return made; }; }`],
  ];
  for (const [what, source] of cases) {
    await t.test(what, async () => {
      const found = await over(check(written(source)));
      assert.ok(found.result, `the check could not be made: ${found.unmade}`);
      const verdict = found.result.verdict;
      assert.match(verdict.is, /^(refused|failed)$/, JSON.stringify(verdict).slice(0, 300));
      console.log(`    ${what}: ${verdict.is} (${verdict.is === 'refused' ? verdict.code : verdict.kind}): ${verdict.message.slice(0, 140)}`);
    });
  }
});

test('a buffer that can grow, or is shared, does not cross: what comes back is its bytes, which the rule judges like any', async () => {
  for (const buffer of ['new ArrayBuffer(66, { maxByteLength: 1 << 20 })', 'new SharedArrayBuffer(66)']) {
    const found = await over(check(written(`export function outside(mesh) { mesh.finish = () => ({ vertices: 3, triangles: 1, buffer: ${buffer} }); }`)));
    assert.ok(found.result, found.unmade);
    const verdict = found.result.verdict;
    // Three vertices at the origin and one triangle of them, or the phase's own word that this is no mesh.
    assert.ok(verdict.is === 'drawn' || (verdict.is === 'failed' && verdict.kind === 'output'), JSON.stringify(verdict).slice(0, 200));
    if (verdict.is === 'drawn') assert.deepEqual([verdict.vertices, verdict.triangles, verdict.raw.length, verdict.raw.buffer.constructor.name], [3, 1, 66, 'ArrayBuffer']);
  }
});

test('files with names that are no paths, and values thrown that cannot be read, harm nobody', async (t) => {
  await t.test('names that leave the folder, are absolute, hold a NUL, or are names of every object', async () => {
    const files = strangeFiles(key.path);
    // `init` is never called by a check: the main file calls it at its top.
    files[0][1] = new TextEncoder().encode(`${new TextDecoder().decode(files[0][1])}\ninit();\n`);
    const one = check({ main: './main.js', files, size: [10, 4, 10] });
    const found = await over(one);
    assert.ok(found.result, found.unmade);
    assert.deepEqual(found.result.verdict, { is: 'none' });
    const lines = found.result.log.map(([, line]) => line);
    assert.equal(lines[0], 'n=1');
    assert.ok(!lines.some((line) => line.startsWith(`${key.path.replace(/[^\w./]/g, '?')} there`)), 'the key was handed out as an asset');
  });
  await t.test('a main file whose path leaves the folder', async () => {
    const verdict = await failed(check({ ...written('export function outside() {}'), main: '../main.js' }));
    assert.match(verdict.said, /^file-missing: the program's main file is not among its files/);
  });
  await t.test('thrown from outside: null, a getter that throws, a toString that gives no text, a megabyte, a thing with no prototype, a symbol', async () => {
    const thrown = [
      ['null', /^outside threw null, which is not an Error$/],
      ['{ get message() { throw new Error(\'no\'); }, get stack() { throw new Error(\'no\'); } }', /./],
      ['{ toString() { return {}; } }', /./],
      ['new Error(\'x\'.repeat(1 << 20))', /^x{400,500}$/],
      ['Object.create(null)', /./],
      ['Symbol(\'s\')', /./],
      ['new Proxy({}, { get() { throw new Error(\'trap\'); }, getPrototypeOf() { throw new Error(\'trap\'); } })', /./],
    ];
    for (const [value, said] of thrown) {
      const verdict = await failed(check(written(`export function outside() { throw ${value}; }`)));
      assert.equal(verdict.kind, 'threw', verdict.said);
      assert.match(verdict.message, said);
      assert.ok(verdict.message.length <= 500);
    }
  });
});

// ------------------------------------------------------------------------------------------
// A child that is no runtime: what a program would be if it had broken out of the realm
// ------------------------------------------------------------------------------------------

/** The behaviours of ./programs/raw.mjs that are thrown at a check as they are. Left out: the ones that need an argument, and the one that kills the process that started it, which here is this very test. */
const BEHAVIOURS = [...text('raw.mjs').matchAll(/^  (?:async )?'([^'\n]+)'\(/gm)].map((match) => match[1])
  .filter((name) => !['kills its host', 'the wall of flags', 'a row', 'forges a mesh', 'writes these lines', 'tells what it was sent'].includes(name));

test('whatever a child does in place of an answer, the check ends as the program\'s failure and the child is killed', async (t) => {
  assert.ok(BEHAVIOURS.length >= 35, `${BEHAVIOURS.length} behaviours were found`);
  const stop = gaps();
  for (const behaviour of BEHAVIOURS) {
    await t.test(behaviour, async () => {
      const started = performance.now();
      const verdict = await failed(raw(behaviour));
      assert.match(verdict.kind, /^(clock|ended|memory)$/, verdict.said);
      assert.ok(performance.now() - started < 8000, `it took ${Math.round(performance.now() - started)} ms`);
    });
  }
  const longest = stop();
  console.log(`    the longest the asking thread stood still through ${BEHAVIOURS.length} such children: ${longest} ms`);
  assert.ok(longest < 500, `the thread that asked stood still for ${longest} ms`);
});

test('eight children that flood at once cost the asking thread nothing', async () => {
  const stop = gaps();
  const all = Array.from({ length: 8 }, (_, at) => raw(at % 2 ? 'a flood of lines of 60 KiB' : 'a mesh without end'));
  for (const one of all) {
    const verdict = await failed(one);
    assert.match(verdict.kind, /^(clock|ended)$/, verdict.said);
  }
  const longest = stop();
  console.log(`    the longest the asking thread stood still: ${longest} ms`);
  assert.ok(longest < 500, `the thread that asked stood still for ${longest} ms`);
});

test('a child that does not say it is ready, or says anything else first, is a check that could not be made', async (t) => {
  const cases = [
    ['writes an answer without being asked', `process.stdout.write(JSON.stringify({ t: 'outside', mesh: null, failed: null, inside: true }) + '\\n'); setInterval(() => {}, 1000);`, /wrote something else than that it is ready/],
    ['writes a mesh without being asked', `process.stdout.write(JSON.stringify({ t: 'mesh', more: false, data: 'AAAA' }) + '\\n'); setInterval(() => {}, 1000);`, /wrote something else than that it is ready/],
    ['writes what is no JSON', `process.stdout.write('ready\\n'); setInterval(() => {}, 1000);`, /a line that is no JSON/],
    ['says ready with more in the line', `process.stdout.write(JSON.stringify({ t: 'ready', mesh: 1 }) + '\\n'); setInterval(() => {}, 1000);`, /wrote something else than that it is ready/],
    ['exits', `process.exit(0);`, /the child ended by itself, with code 0/],
  ];
  for (const [what, child, said] of cases) {
    await t.test(what, async () => {
      const found = await over(check(written('export function outside() {}'), { readyMs: 5000, texts: { child } }));
      assert.equal(found.result, undefined, `a verdict was given: ${JSON.stringify(found.result)}`);
      assert.match(found.unmade, said);
    });
  }
});

test('what a check\'s child is written: the texts, the program\'s files, a start without a seed, and the word to go', async () => {
  const one = raw('tells what it was sent');
  await one.until(() => one.sends().some((send) => send.name === 'sent'), 10_000, 'what it was sent');
  const told = JSON.parse(one.sends().find((send) => send.name === 'sent').json);
  // The texts after the child's own, which ./bootstrap.mjs takes: the runtime's four and the three of the outside phase.
  assert.deepEqual(told.texts, ['three', 'kit', 'app', 'mv', 'writer', 'modules', 'outside']);
  assert.deepEqual(Object.keys(told.files), ['main.js']);
  assert.deepEqual(Object.keys(told.start).sort(), ['job', 'line', 'main', 'mesh', 'name', 'piece', 'seed', 'size', 't']);
  assert.equal(told.start.job, 'outside');
  assert.equal(told.start.seed, '', 'a check was handed a seed');
  assert.equal(told.start.name, Buffer.from(NAME).toString('base64'));
  assert.deepEqual([told.start.line, told.start.piece, told.start.mesh], [65536, 40960, 2097120]);
  assert.deepEqual(told.others, [{ t: 'go' }]);
  assert.deepEqual(told.wire.sort(), ['ACT_DISTANCE', 'MAX_ACTS_A_SECOND', 'MAX_LOGS_A_SECOND', 'TICK'].filter((name) => told.wire.includes(name)).concat(told.wire.filter((name) => !['ACT_DISTANCE', 'MAX_ACTS_A_SECOND', 'MAX_LOGS_A_SECOND', 'TICK'].includes(name))).sort());
  one.host.stop();
  await over(one);
});

// ------------------------------------------------------------------------------------------
// A child that forges its answer
// ------------------------------------------------------------------------------------------

/** A child that answers with `bytes` zeros as its mesh and the two counts it is told to name. */
const forged = (answer) => raw('forges a mesh', JSON.stringify(answer));
const MAX_VERTICES = 65535;
const MAX_TRIANGLES = 131070;
const MAX_BYTES = 20 * MAX_VERTICES + 6 * MAX_TRIANGLES;

test('the forger is heard when it tells the truth: a mesh of nothing is drawn, and the rule judges a mesh of zeros', async () => {
  const empty = await over(forged({ vertices: 0, triangles: 0, bytes: 0, inside: true }));
  assert.deepEqual([empty.result.verdict.is, empty.result.verdict.vertices, empty.result.verdict.triangles, empty.result.inside], ['drawn', 0, 0, true]);
  // Three vertices at the origin and one triangle of them: the shape is right, and what the rule makes of it is the rule's.
  const zeros = await over(forged({ vertices: 3, triangles: 1, bytes: 66 }));
  assert.match(zeros.result.verdict.is, /^(drawn|refused)$/);
  console.log(`    a mesh of 66 zeros: ${zeros.result.verdict.is}${zeros.result.verdict.is === 'refused' ? ` (${zeros.result.verdict.code})` : ''}`);
});

test('a mesh whose counts or length are wrong is never handed to the rule: the check ends as the program\'s failure', async (t) => {
  const cases = [
    ['more vertices than a mesh has', { vertices: MAX_VERTICES + 1, triangles: 0, bytes: 20 * (MAX_VERTICES + 1) }, /a mesh's vertices/],
    ['more triangles than a mesh has', { vertices: 3, triangles: MAX_TRIANGLES + 1, bytes: 60 + 6 * (MAX_TRIANGLES + 1) }, /a mesh's triangles/],
    ['a count below nothing', { vertices: -1, triangles: 0, bytes: 0 }, /a mesh's vertices/],
    ['a count that is no whole number', { vertices: 1.5, triangles: 0, bytes: 30 }, /a mesh's vertices/],
    ['a count that is text', { vertices: '3', triangles: 1, bytes: 66 }, /a mesh's vertices/],
    ['a count that is nothing', { vertices: null, triangles: 1, bytes: 66 }, /a mesh's vertices/],
    ['a billion vertices and no bytes', { vertices: 1e9, triangles: 1e9, bytes: 0 }, /a mesh's vertices/],
    ['one byte short of its counts', { vertices: 3, triangles: 1, bytes: 65 }, /a mesh's buffer is 65 bytes, and its counts say 66/],
    ['one byte over its counts', { vertices: 3, triangles: 1, bytes: 67 }, /a mesh's buffer is 67 bytes, and its counts say 66/],
    ['counts and no bytes at all', { vertices: 3, triangles: 1, bytes: 0 }, /a mesh's buffer is 0 bytes, and its counts say 66/],
    ['bytes and counts of nothing', { vertices: 0, triangles: 0, bytes: 4096 }, /a mesh's buffer is 4096 bytes, and its counts say 0/],
    ['the longest mesh and one byte', { vertices: MAX_VERTICES, triangles: MAX_TRIANGLES, bytes: MAX_BYTES + 1 }, /wrote more than 2097120 bytes of a mesh, and no mesh is longer/],
    ['100 MiB', { vertices: MAX_VERTICES, triangles: MAX_TRIANGLES, bytes: 100 * 1024 * 1024 }, /wrote more than 2097120 bytes of a mesh, and no mesh is longer|wrote more than 4194304 bytes/],
    ['100 MiB in pieces of one byte', { vertices: MAX_VERTICES, triangles: MAX_TRIANGLES, bytes: 100 * 1024 * 1024, piece: 1 }, /./],
    ['pieces longer than a piece may be', { vertices: 3, triangles: 1, bytes: 45000, piece: 45000 }, /a piece of a mesh of 45000 bytes, and a piece has 1 to 40960/],
    ['a buffer of its own in the mesh\'s record', { vertices: 3, triangles: 1, bytes: 66, extra: { buffer: 'AAAA' } }, /an outside whose mesh is not two counts/],
    ['one member too many in the answer', { vertices: 3, triangles: 1, bytes: 66, tail: { placed: true } }, /an outside that is not of that shape/],
    ['a mesh and a failure together', { vertices: 0, triangles: 0, bytes: 0, failed: { kind: 'threw', message: 'both' } }, /a mesh and says that it failed/],
    ['an inside that is no yes or no', { vertices: 0, triangles: 0, bytes: 0, inside: 'yes' }, /inside/],
  ];
  for (const [what, answer, said] of cases) {
    await t.test(what, async () => {
      const before = process.memoryUsage().rss;
      const started = performance.now();
      const verdict = await failed(forged(answer));
      assert.match(verdict.kind, /^(ended|clock)$/, verdict.said);
      if (verdict.kind === 'ended') assert.match(verdict.message, said);
      assert.ok(performance.now() - started < 8000);
      // What a child claims is never held here: this process did not grow by anything like what was claimed.
      assert.ok(process.memoryUsage().rss - before < 64 * 1024 * 1024, `this process grew by ${process.memoryUsage().rss - before} bytes`);
    });
  }
});

test('pieces and an answer that do not fit each other end the check as the program\'s failure', async (t) => {
  const piece = (more, bytes = 33) => ({ t: 'mesh', more, data: Buffer.alloc(bytes).toString('base64') });
  const outside = (mesh) => ({ t: 'outside', mesh, failed: null, inside: false });
  const cases = [
    ['a piece after the last', [piece(false), piece(false), outside({ vertices: 3, triangles: 1 })], /a piece of a mesh after the mesh's last/],
    ['an answer before the last piece', [piece(true), outside({ vertices: 3, triangles: 1 })], /an outside before the last piece of its mesh/],
    ['pieces, and then an answer without a mesh', [piece(true), piece(false), outside(null)], /pieces of a mesh and then an outside without one/],
    ['a piece of no bytes', [{ t: 'mesh', more: false, data: '' }, outside({ vertices: 0, triangles: 0 })], /a piece of a mesh of 0 bytes/],
    ['a piece whose data is no text', [{ t: 'mesh', more: false, data: [1, 2, 3] }, outside({ vertices: 0, triangles: 0 })], /a piece of a mesh that is not of that shape/],
    ['a piece with a member too many', [{ t: 'mesh', more: false, data: 'AAAA', vertices: 9 }], /a piece of a mesh that is not of that shape/],
    ['a mesh that is a list', [outside([3, 1])], /an outside whose mesh is not two counts/],
    ['ready, a second time', [{ t: 'ready' }], /a second time that it is ready/],
    ['a second answer after a failure of its own', [{ t: 'outside', mesh: null, failed: { kind: 'threw', message: 'first' }, inside: false }, outside({ vertices: 0, triangles: 0 })], null],
  ];
  for (const [what, lines, said] of cases) {
    await t.test(what, async () => {
      const verdict = await failed(raw('writes these lines', JSON.stringify(lines)));
      // The last of them is an answer that was taken: the child's own word that it failed, and the first word counts.
      if (said === null) assert.deepEqual([verdict.kind, verdict.message], ['threw', 'first']);
      else { assert.equal(verdict.kind, 'ended', verdict.said); assert.match(verdict.message, said); }
    });
  }
});

test('none of the children these tests started is left', { skip: process.platform !== 'linux' && 'processes are read from /proc' }, async () => {
  assert.ok(children.size > 80, `${children.size} children were started`);
  for (const pid of children) assert.ok(await gone(pid, 2000), `child ${pid} is left`);
});
