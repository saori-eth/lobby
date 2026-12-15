// No child outlives its host half, nor the process of its host: by stop(), by that process's own
// exit, by an error nobody caught in it, and by its death without a word (a signal).
//
// Three things end a child whose host process is going or gone, and each is shown to do it alone:
//
// - the `exit` handler of ./HostProgram.ts, when the process ends by itself: shown with a child that
//   would never end on its own, while the reaper is held still (SIGSTOP), so that it cannot have
//   been the reaper;
// - the child's own runtime, when its input closes: shown with an honest child, the host's process
//   killed and the reaper held still;
// - the reaper (./reaper.mjs), when the host's process was killed and the child reads nothing:
//   shown with children that hang and ignore every signal they can.
//
// The host's process is a stand-in here (./programs/parent.mjs), since this one must outlive it.

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, readlinkSync, rmdirSync } from 'node:fs';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { alive, gone, processes, raw, run, stopAll, wait, written } from './testing.mjs';

const linux = process.platform === 'linux';
const PARENT = fileURLToPath(new URL('./programs/parent.mjs', import.meta.url));
/** Every process a test started, so that none is left whatever the test did. */
const startedHere = new Set();
const leftBehind = new Set();

after(() => {
  stopAll();
  for (const pid of startedHere) { try { process.kill(pid, 'SIGCONT'); process.kill(pid, 'SIGKILL'); } catch { /* it is gone, as it should be */ } }
  for (const directory of leftBehind) { try { rmdirSync(directory); } catch { /* it is gone already */ } }
});

/** The process that started this one, as the system tells it. */
const parentOf = (pid) => { try { return +readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ').pop().split(' ')[1]; } catch { return 0; } };

/**
 * Starts the stand-in for the host's process and waits for its children. Gives the process, its
 * children's ids and its reaper's.
 */
async function host(end, kind, count = 1) {
  const parent = spawn(process.execPath, [PARENT, end, kind, String(count)], { stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env } });
  startedHere.add(parent.pid);
  let out = '';
  let errors = '';
  const lines = [];
  const waiting = [];
  parent.stdout.setEncoding('utf8').on('data', (chunk) => {
    out += chunk;
    for (let cut = out.indexOf('\n'); cut >= 0; cut = out.indexOf('\n')) { lines.push(JSON.parse(out.slice(0, cut))); out = out.slice(cut + 1); }
    for (const look of waiting.splice(0)) look();
  });
  parent.stderr.setEncoding('utf8').on('data', (chunk) => { errors += chunk; });
  const exited = new Promise((ok) => parent.on('exit', (code, signal) => ok({ code, signal })));
  const line = async () => {
    for (const until = Date.now() + 30_000; lines.length === 0;) {
      if (Date.now() > until) throw new Error(`the stand-in said nothing in 30 s: ${errors}`);
      await Promise.race([new Promise((ok) => waiting.push(ok)), wait(200)]);
    }
    return lines.shift();
  };
  const { children } = await line();
  const dirs = children.map((pid) => readlinkSync(`/proc/${pid}/cwd`));
  for (const pid of children) startedHere.add(pid);
  for (const directory of dirs) leftBehind.add(directory);
  const reapers = processes('reaper.mjs').filter((pid) => parentOf(pid) === parent.pid);
  assert.equal(reapers.length, 1, 'the host\'s process has one reaper');
  startedHere.add(reapers[0]);
  for (const pid of children) assert.ok(alive(pid), 'the child runs');
  return { parent, children, dirs, reaper: reapers[0], exited, line, errors: () => errors };
}

/** Every one of these processes is gone within `ms`. */
async function allGone(pids, ms = 5000) {
  const results = await Promise.all(pids.map((pid) => gone(pid, ms)));
  return results.every(Boolean);
}

test('stop(): the child is gone, and its directory with it', { skip: !linux && 'processes are read from /proc' }, async () => {
  const one = run(written(`export function init() {} export function frame() { for (;;) {} }`), { tickMs: 600_000 });
  await one.built();
  one.host.tick(1, 0, 0.05, new Float32Array(0));
  await wait(200);
  const pid = one.host.pid;
  const directory = readlinkSync(`/proc/${pid}/cwd`);
  assert.ok(alive(pid) && existsSync(directory));
  const started = performance.now();
  one.host.stop();
  assert.ok(await gone(pid, 2000));
  console.log(`    a child in an endless loop was gone ${Math.round(performance.now() - started)} ms after stop()`);
  for (const until = Date.now() + 3000; existsSync(directory) && Date.now() < until;) await wait(20);
  assert.ok(!existsSync(directory), 'the child\'s directory is removed');
  assert.equal(one.of('ended').length, 0);
});

test('the host\'s process exits by itself: the exit handler kills a child that would never end', { skip: !linux && 'processes are read from /proc' }, async (t) => {
  for (const [end, code] of [['exit', 0], ['throw', 1]]) {
    await t.test(end === 'exit' ? 'process.exit(0)' : 'an error nobody caught', async () => {
      const one = await host(end, 'deaf', 2);
      // The reaper is held still before the process ends, so it cannot be what kills the children.
      process.kill(one.reaper, 'SIGSTOP');
      await wait(100);
      one.parent.stdin.write('end\n');
      assert.deepEqual(await one.exited, { code, signal: null });
      assert.ok(await allGone(one.children), 'the children outlived the exit of their host\'s process');
      assert.deepEqual(one.dirs.filter((directory) => existsSync(directory)), [], 'a child\'s directory was left behind');
      assert.ok(alive(one.reaper), 'the reaper was not held still');
      // Let go, it finds its input closed and ends.
      process.kill(one.reaper, 'SIGCONT');
      assert.ok(await gone(one.reaper), 'the reaper outlived the host\'s process');
      if (end === 'throw') assert.match(one.errors(), /the host's process fails/);
    });
  }
});

test('the host\'s process is killed: an honest child ends itself when its input closes', { skip: !linux && 'processes are read from /proc' }, async () => {
  const one = await host('wait', 'honest', 2);
  process.kill(one.reaper, 'SIGSTOP');
  await wait(100);
  one.parent.kill('SIGKILL');
  assert.equal((await one.exited).signal, 'SIGKILL');
  assert.ok(await allGone(one.children), 'the children outlived their host\'s process');
  assert.ok(alive(one.reaper), 'the reaper was not held still');
  process.kill(one.reaper, 'SIGCONT');
  assert.ok(await gone(one.reaper), 'the reaper outlived the host\'s process');
  assert.deepEqual(one.dirs.filter((directory) => existsSync(directory)), [], 'a child\'s directory was left behind');
});

test('the host\'s process is killed: the reaper kills the children that would never end', { skip: !linux && 'processes are read from /proc' }, async (t) => {
  const cases = [
    ['SIGKILL, and a child that hangs in a frame', 'SIGKILL', 'hung', 1],
    ['SIGKILL, and three children that ignore every signal and read nothing', 'SIGKILL', 'deaf', 3],
    ['SIGTERM, which ends Node without a handler', 'SIGTERM', 'deaf', 2],
    ['SIGINT', 'SIGINT', 'deaf', 1],
    ['SIGHUP', 'SIGHUP', 'deaf', 1],
  ];
  for (const [what, signal, kind, count] of cases) {
    await t.test(what, async () => {
      const one = await host('wait', kind, count);
      const started = performance.now();
      one.parent.kill(signal);
      assert.equal((await one.exited).signal, signal);
      assert.ok(await allGone(one.children), 'the children outlived their host\'s process');
      console.log(`    ${what}: ${count} of ${count} children were gone ${Math.round(performance.now() - started)} ms after the signal`);
      assert.ok(await gone(one.reaper), 'the reaper outlived the host\'s process');
      assert.deepEqual(one.dirs.filter((directory) => existsSync(directory)), [], 'a child\'s directory was left behind');
    });
  }
});

test('the reaper itself: it ignores the signals that end a session, and one that is killed is replaced', { skip: !linux && 'processes are read from /proc' }, async (t) => {
  await t.test('SIGTERM, SIGINT and SIGHUP do not end it', async () => {
    const one = await host('wait', 'deaf', 1);
    for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.kill(one.reaper, signal);
    await wait(300);
    assert.ok(alive(one.reaper), 'the reaper ended for a signal');
    one.parent.kill('SIGKILL');
    await one.exited;
    assert.ok(await allGone([...one.children, one.reaper]));
  });
  await t.test('killed, the next child starts another, which knows the children there are', async () => {
    const one = await host('wait', 'deaf', 2);
    process.kill(one.reaper, 'SIGKILL');
    assert.ok(await gone(one.reaper));
    one.parent.stdin.write('more\n');
    const { children: [third] } = await one.line();
    startedHere.add(third);
    const dirs = [...one.dirs, readlinkSync(`/proc/${third}/cwd`)];
    for (const directory of dirs) leftBehind.add(directory);
    const [reaper] = processes('reaper.mjs').filter((pid) => parentOf(pid) === one.parent.pid);
    assert.ok(reaper > 0 && reaper !== one.reaper, 'no new reaper was started');
    startedHere.add(reaper);
    one.parent.kill('SIGKILL');
    await one.exited;
    assert.ok(await allGone([...one.children, third, reaper]), 'a child outlived its host\'s process');
    assert.deepEqual(dirs.filter((directory) => existsSync(directory)), [], 'a child\'s directory was left behind');
  });
});

test('what the wall does not hold: a child that has left the runtime can kill its host\'s process, and nothing of it outlives the host', { skip: !linux && 'processes are read from /proc' }, async () => {
  // Node's permission model stops no signal. Only the runtime keeps `process.kill` from a program
  // (hostile.test.mjs, walls.test.mjs); this child is no runtime, and does what a program could do
  // if that failed. The host's process dies. The key is not read by this, and the child goes too.
  const one = await host('wait', 'killer', 1);
  const { signal } = await one.exited;
  assert.equal(signal, 'SIGKILL', 'the child did not kill the stand-in for its host: Node now stops this, and the top of child.mjs says it does not');
  assert.ok(await allGone([...one.children, one.reaper]), 'the child or the reaper outlived the host\'s process');
});

test('stop() at once, before the child is there: it is killed as soon as it is', { skip: !linux && 'processes are read from /proc' }, async () => {
  const one = run(written(`export function init() {} export function frame() { for (;;) {} }`), { tickMs: 600_000 });
  one.host.stop();
  one.host.stop();
  let pid = 0;
  for (const until = Date.now() + 5000; pid === 0 && Date.now() < until; await wait(5)) pid = one.host.pid;
  assert.ok(pid > 0, 'the child was never started');
  startedHere.add(pid);
  assert.ok(await gone(pid, 3000), 'a child that was stopped before it was there runs on');
  await wait(300);
  assert.deepEqual(one.heard, [], 'something was heard after stop()');
});

test('the gate\'s thread is ended by force while its child hangs: the child is killed all the same, and the end is told as exit', { skip: !linux && 'processes are read from /proc' }, async () => {
  // A child that ignores every signal it can and reads nothing: only SIGKILL ends it, and its thread is not there to send it.
  const one = raw('ignores every signal and hangs', '', { builtMs: 600_000 });
  let pid = 0;
  for (const until = Date.now() + 5000; pid === 0 && Date.now() < until; await wait(5)) pid = one.host.pid;
  assert.ok(pid > 0, 'the child was never started');
  startedHere.add(pid);
  await wait(400);
  assert.ok(alive(pid), 'the child does not run');
  const directory = readlinkSync(`/proc/${pid}/cwd`);
  leftBehind.add(directory);
  // The thread is a field that TypeScript keeps private and JavaScript does not.
  const started = performance.now();
  await one.host.worker.terminate();
  const [, why, message] = await one.ended(5000);
  assert.equal(why, 'exit');
  assert.match(message, /^the gate's thread ended$/);
  assert.ok(await gone(pid, 2000), 'the child outlived its gate');
  const took = Math.round(performance.now() - started);
  assert.ok(!existsSync(directory), 'the child\'s directory is left');
  // The child was started by the thread, and with the thread gone nobody of this process waits for
  // it: the system keeps the dead child's entry until this process ends. That is a line in a
  // table, not a process: it runs nothing and holds no memory.
  let entry = 'none';
  try { entry = readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ').pop()[0] === 'Z' ? 'a dead one that nobody waited for' : 'a live one'; } catch { /* none */ }
  assert.notEqual(entry, 'a live one');
  console.log(`    a hung child whose gate's thread was ended by force was gone ${took} ms later; its entry in the system's table of processes: ${entry}`);
  await wait(300);
  assert.equal(one.of('ended').length, 1);
  one.host.stop();
});

test('a program the gate cannot be started with has no child left: the end is told as exit', async (t) => {
  const cases = [
    ['files that are no list', { main: 'main.js', files: 5, size: [10, 4, 10], seed: new Uint8Array(4) }, /./],
    ['a seed of 2000 bytes', { ...written('export function init() {}'), seed: new Uint8Array(2000) }, /the seed is 2000 bytes, and a host half takes 1024/],
    ['a file whose path is 2000 bytes', { main: 'main.js', files: [['main.js', new Uint8Array(0)], ['x'.repeat(2000), new Uint8Array(0)]], size: [10, 4, 10], seed: new Uint8Array(4) }, /a file whose path is longer than 1024 bytes/],
  ];
  for (const [what, options, said] of cases) {
    await t.test(what, async () => {
      const one = run(options);
      const [, why, message] = await one.ended();
      assert.equal(why, 'exit');
      assert.match(message, said);
      console.log(`    ${what}: ${message.slice(0, 160)}`);
      const pid = one.host.pid;
      if (pid > 0) { startedHere.add(pid); assert.ok(await gone(pid, 3000), 'the child runs on'); }
      assert.equal(one.of('ended').length, 1);
    });
  }
});

test('none of the processes these tests started is left', { skip: !linux && 'processes are read from /proc' }, async () => {
  await wait(300);
  assert.deepEqual([...startedHere].filter((pid) => alive(pid)), []);
  assert.ok(startedHere.size >= 30, `${startedHere.size} processes were started`);
});
