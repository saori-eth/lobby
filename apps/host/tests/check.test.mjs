// The check a host makes of a reading before it serves it (`src/check.ts`): what it answers a host's world
// for each verdict, that a check that could not be made is no verdict, how it is stopped, and what the
// child that runs the program is given of the host, which is nothing: no descriptor, no argument, no
// environment and no line that holds anything of the host's. The child is the real one, so these tests
// need a system with `/proc`, as a host does. How the child is walled in is tested where the child is
// (`packages/engine/sandbox/hostside`); what `mv-host validate` prints is in `validate.test.mjs`.

import assert from 'node:assert/strict';
import { readFileSync, readdirSync, readlinkSync } from 'node:fs';
import { test } from 'node:test';

import { PROGRAM_API } from '../../../packages/engine/extras/host/HostFolder.ts';
import { createCheck, startCheck } from '../src/check.ts';
import { engineImports } from '../src/engine.ts';
import { loadFormat } from '../src/format.ts';
import { OVERSIZED, until } from './helpers.mjs';

engineImports();
const { inheritable } = await import('../../../packages/engine/sandbox/hostside/descriptors.ts');
const { CheckUnmade } = await import('../../../packages/engine/sandbox/hostside/OutsideCheck.ts');

const bytesOf = (text) => new TextEncoder().encode(text);
const format = await loadFormat();

/** A reading of a folder with these files in a block of 10 by 4 by 10 metres, and the bytes a check is handed with it. */
function reading(files, size = [10, 4, 10]) {
  const given = new Map([['block.json', bytesOf(JSON.stringify({ api: PROGRAM_API, size, files: Object.keys(files) }))]]);
  for (const [path, text] of Object.entries(files)) given.set(path, bytesOf(text));
  const read = format.load(given);
  assert.deepEqual(read.errors, []);
  if (!read.files.includes('block.json')) given.delete('block.json');
  return [read, given];
}

const outsideOf = (body) => `export function outside(mesh, block) {\n${body}\n}\n`;
/** An outside that draws a box after it has kept its thread for `ms` milliseconds. */
const slow = (ms) => outsideOf(`  const until = Date.now() + ${ms};\n  while (Date.now() < until) {}\n  mesh.box(0, 0.5, 0, 1, 1, 1);`);

/** What each open descriptor of the process `pid` is, by its number. */
function descriptors(pid) {
  const open = new Map();
  for (const name of readdirSync(`/proc/${pid}/fd`)) {
    try {
      open.set(Number(name), readlinkSync(`/proc/${pid}/fd/${name}`));
    } catch {
      // It was closed since it was listed.
    }
  }
  return open;
}

/** Whether a process is no more: it is not there, or it has ended and is only still listed for whoever started it. */
const gone = (pid) => {
  try {
    process.kill(pid, 0);
    return readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ').pop()[0] === 'Z';
  } catch {
    return true;
  }
};

test('a reading that passes is no line and what was drawn, or the word that nothing is', async () => {
  const check = createCheck();
  const { facade, exterior, ...drawn } = await check(...reading({ 'main.js': outsideOf('  mesh.box(0, 0.5, 0, 1, 1, 1);') }));
  assert.ok(exterior.length > 0 && exterior.length <= 16384);
  assert.equal(facade.length, 6, 'one checked box is one packed solid');
  // With them, whether the program has an inside, which is whether a host runs its host half.
  assert.deepEqual(Object.keys(drawn), ['errors', 'outside', 'inside']);
  assert.deepEqual({ ...drawn, outside: { ...drawn.outside, ms: 0 } }, {
    errors: [],
    outside: { compressedBytes: exterior.length, vertices: 24, triangles: 12, ms: 0, reach: [4.5, 0, 4.5, 5.5, 1, 5.5] },
    inside: false,
  });
  assert.ok(Array.isArray(drawn.outside.reach), 'the reach is a plain list, which is written as JSON as it is');
  assert.ok(drawn.outside.ms > 0 && drawn.outside.ms <= 500);
  assert.deepEqual(await check(...reading({ 'main.js': 'export function init() {}\n' })), { errors: [], outside: null, inside: true });
  await check.stop();
});

test('an oversized drawing is refused before publishing even the preview', async (t) => {
  const check = createCheck();
  t.after(() => check.stop());
  const drawn = await check(...reading({ 'main.js': outsideOf(OVERSIZED) }));
  assert.match(drawn.errors[0], /REFUSED.*Compressed exterior is \d+ bytes, over the 16384-byte limit/);
  assert.equal(drawn.outside, undefined);
  assert.equal(drawn.facade, undefined);
  assert.equal(drawn.exterior, undefined);
});

test('a reading that does not pass is one line: the verdict, its kind or code, and where and why', async () => {
  const check = createCheck();
  const lamp = 'export function lamp(mesh) {\n  const size = [1, 2, 1];\n  mesh.cylinder([0, 0, 0], [0, size.y, 0], 1, 1);\n}\n';
  const main = "import { lamp } from './parts/lamp.js';\nexport function outside(mesh) {\n  lamp(mesh);\n}\n";
  assert.deepEqual(await check(...reading({ 'main.js': main, 'parts/lamp.js': lamp })), {
    errors: ['outside: FAILED while running (not-finite): parts/lamp.js:3:8: cylinder(): each coordinate and dimension must be a finite number'],
  });
  const refused = await check(...reading({ 'main.js': outsideOf('  mesh.box(0, 3, 0, 1, 6, 1);') }));
  assert.equal(refused.errors.length, 1);
  assert.match(refused.errors[0], /^outside: REFUSED after building \(mesh-outside\): shape 1 \(box\) is [\d.]+ m beyond the high face of the block's box along y$/);
  assert.equal('outside' in refused, false);
  const clock = await check(...reading({ 'main.js': outsideOf('  for (;;) {}') }));
  assert.deepEqual(clock.errors.map((line) => line.replace(/\): .*$/, ')')), ['outside: FAILED while running (clock)']);
  await check.stop();
});

test('the check is handed the bytes that were read, and reads nothing else: the same reading is the same verdict wherever it came from', async () => {
  // No folder is behind this reading at all.
  const [read, files] = reading({ 'main.js': "import { n } from './n.js';\n" + outsideOf('  for (let at = 0; at < n; at += 1) mesh.box(at - 1, 0.5, 0, 0.5, 1, 0.5);'), 'n.js': 'export const n = 3;\n' });
  const check = createCheck();
  const first = await check(read, files);
  assert.deepEqual([first.errors, first.outside.vertices, first.outside.triangles], [[], 72, 36]);
  // A file that the reading names and that was not handed over is a file the program does not have.
  const without = new Map(files);
  without.delete('n.js');
  const missing = await check(read, without);
  assert.match(missing.errors[0], /^outside: FAILED while running \(file-missing\): main\.js:1:1: /);
  await check.stop();
});

test('a check that could not be made is no verdict: its promise fails, and says why', async () => {
  // A system that shows no process: no child is started, since its memory could not be watched.
  const [read, files] = reading({ 'main.js': outsideOf('  mesh.box(0, 0.5, 0, 1, 1, 1);') });
  const blind = createCheck({ proc: '/nonexistent-proc' });
  await assert.rejects(blind(read, files), (error) => {
    assert.ok(error instanceof CheckUnmade, String(error));
    assert.match(error.message, /\/nonexistent-proc/);
    return true;
  });
  // A reading that did not load is not a thing to check.
  await assert.rejects(createCheck()({ files: [], errors: ['block.json: it is not JSON'] }, new Map()), /did not load/);
  await blind.stop();
});

test('stop ends the check that runs, with its child, and no check is started after it', async () => {
  const [read, files] = reading({ 'main.js': outsideOf('  for (;;) {}') });
  const settings = { outsideMs: 60_000 };
  const check = createCheck(settings);
  const running = check(read, files);
  running.catch(() => {});
  // The child of the check is a child of one of this process's threads.
  const threads = () => readdirSync(`/proc/${process.pid}/task`).flatMap((task) => {
    try {
      return readFileSync(`/proc/${process.pid}/task/${task}/children`, 'utf8').trim().split(' ').filter(Boolean).map(Number);
    } catch {
      return [];
    }
  });
  let child;
  await until(() => {
    child = threads().find((pid) => {
      try {
        // The reaper of the engine's children is started so too: only a program's child has its intrinsics frozen.
        return !gone(pid) && readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0').includes('--frozen-intrinsics');
      } catch {
        return false;
      }
    });
    return child !== undefined;
  }, 20_000);
  // It runs the program by now or soon will: either way it is there, and stop ends it.
  const began = Date.now();
  await check.stop();
  assert.ok(Date.now() - began < 3000, 'stop waited for the program to end by itself');
  await assert.rejects(running, /the check was stopped|the host is stopping/);
  await until(() => gone(child), 10_000);

  // From then on a call starts nothing, and a second stop is done at once.
  const before = threads().filter((pid) => !gone(pid)).length;
  await assert.rejects(check(read, files), /the host is stopping/);
  assert.equal(threads().filter((pid) => !gone(pid)).length, before);
  await check.stop();
});

test('the child of a check holds no descriptor of the host: not the UDP socket of its links, and no file', { skip: process.platform !== 'linux' && 'the process is read from /proc' }, async (t) => {
  // A transport as a host has it: its UDP socket is one the WebRTC library opened, which a program
  // started by this process would inherit.
  const { createNodeTransport } = await import('../../../packages/engine/extras/transport/NodeTransport.ts');
  const transport = createNodeTransport({ bind: '127.0.0.1' });
  t.after(() => transport.close());
  const would = inheritable('/proc');
  assert.ok(would.length > 0, 'this test needs a descriptor that would be inherited, and the transport gave none');
  const own = descriptors(process.pid);
  const sockets = new Set([...own.values()].filter((what) => what.startsWith('socket:')));
  assert.ok(would.some((descriptor) => own.get(descriptor)?.startsWith('socket:')), 'none of what would be inherited is a socket');

  const [read, files] = reading({ 'main.js': slow(60_000) });
  const one = await startCheck(read, files, { outsideMs: 60_000 });
  one.done.catch(() => {});
  t.after(() => one.stop());
  await until(() => one.pid > 0, 20_000);
  // The child is looked at once it is past its start, when what it holds is what it will hold.
  await until(() => {
    try {
      return descriptors(one.pid).size >= 3 && readFileSync(`/proc/${one.pid}/cmdline`, 'utf8').includes('--permission');
    } catch {
      return false;
    }
  }, 20_000);
  await new Promise((resolve) => setTimeout(resolve, 300));
  const held = descriptors(one.pid);
  for (const [descriptor, what] of held) {
    assert.ok(!sockets.has(what), `the child holds the host's ${what} as its descriptor ${descriptor}`);
    assert.match(what, /^(pipe:|socket:|anon_inode:|\/dev\/null$)/, `the child holds ${what} as its descriptor ${descriptor}`);
  }
  // Each descriptor it would have inherited is there as nothing.
  for (const descriptor of would) assert.equal(held.get(descriptor), '/dev/null', `descriptor ${descriptor}`);
  assert.equal(held.get(2), '/dev/null');
  console.log(`      the host would have handed on ${would.map((descriptor) => `${descriptor} ${own.get(descriptor)}`).join(', ')}`);
  console.log(`      the child holds ${[...held].map(([descriptor, what]) => `${descriptor} ${what}`).join(', ')}`);
  one.stop();
});

test('the child of a check is given nothing of the host: its arguments are the engine\'s own, its environment is empty, and its start names no seed', { skip: process.platform !== 'linux' && 'the process is read from /proc' }, async (t) => {
  // What must not reach the child, put where a careless start would hand it on: the environment.
  const secrets = ['5a'.repeat(32), 'c3'.repeat(32)];
  process.env.MV_TEST_ROOT_SEED = secrets[0];
  process.env.MV_TEST_DEVICE_SEED = secrets[1];
  t.after(() => {
    delete process.env.MV_TEST_ROOT_SEED;
    delete process.env.MV_TEST_DEVICE_SEED;
  });
  const [read, files] = reading({ 'main.js': slow(60_000) });
  const one = await startCheck(read, files, { outsideMs: 60_000 });
  one.done.catch(() => {});
  t.after(() => one.stop());
  await until(() => {
    try {
      return one.pid > 0 && readFileSync(`/proc/${one.pid}/cmdline`, 'utf8').includes('--permission');
    } catch {
      return false;
    }
  }, 20_000);
  const line = readFileSync(`/proc/${one.pid}/cmdline`, 'utf8').split('\0');
  const bootstrap = readFileSync(new URL('../../../packages/engine/sandbox/hostside/bootstrap.mjs', import.meta.url), 'utf8');
  assert.deepEqual(line, ['node', '--permission', '--max-old-space-size=256', '--disallow-code-generation-from-strings', '--frozen-intrinsics', '--no-experimental-sqlite', '--disable-sigusr1', '--no-warnings', '--input-type=module', '-e', bootstrap, '']);
  assert.equal(readFileSync(`/proc/${one.pid}/environ`, 'utf8'), '', 'the environment of the child is not empty');
  one.stop();

  // Every line the child is written that is neither one of the engine's texts nor one of the program's
  // files, told by a child that stands in for the real one and says what it was sent.
  const raw = readFileSync(new URL('../../../packages/engine/tests/programs/raw.mjs', import.meta.url), 'utf8');
  const sent = [];
  const telling = createCheck({ texts: { child: raw }, sent: (name, json) => sent.push([name, json]) });
  const [said, bytes] = reading({ 'main.js': 'tells what it was sent\n' });
  const verdict = telling(said, bytes).catch((error) => ({ errors: [String(error)] }));
  await until(() => sent.some(([name]) => name === 'sent'), 20_000);
  const told = JSON.parse(sent.find(([name]) => name === 'sent')[1]);
  assert.deepEqual(Object.keys(told.start).sort(), ['api', 'job', 'line', 'main', 'mesh', 'name', 'piece', 'seed', 'size', 't']);
  assert.deepEqual([told.start.job, told.start.seed, told.start.main, told.start.size], ['outside', '', 'main.js', [10, 4, 10]]);
  assert.equal(Buffer.from(told.start.name, 'base64').toString('hex'), said.name, 'the name is the manifest\'s');
  assert.deepEqual(told.others, [{ t: 'go' }]);
  assert.equal(told.start.api, PROGRAM_API);
  assert.deepEqual(Object.keys(told.files).sort(), ['block.json', 'main.js']);
  const everything = JSON.stringify(told);
  for (const secret of secrets) {
    const bytesOfIt = Buffer.from(secret, 'hex');
    for (const form of [secret, bytesOfIt.toString('base64'), bytesOfIt.toString('latin1'), [...bytesOfIt].join(',')]) {
      assert.ok(!everything.includes(form), 'a seed is in what the child was written');
    }
  }
  await telling.stop();
  await verdict;
});
