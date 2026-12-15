// The directories that hosts which died without a word left behind are removed by their reaper
// (./reaper.mjs) or by a later host (./directories.ts), and nothing else is.

import '../../tests/resolve-ts.mjs';

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const { DIRECTORY_PREFIX, LEFT_AFTER_MS, LOOK_AGAIN_MS, clearUp, removeLeft } = await import('./directories.ts');
const linux = process.platform === 'linux';

const folder = mkdtempSync(join(realpathSync(tmpdir()), 'mv-left-'));
const started = [];
after(() => {
  for (const one of started) one.kill('SIGKILL');
  for (const name of readdirSync(folder)) { try { chmodSync(join(folder, name), 0o700); } catch { /* a link */ } }
  rmSync(folder, { recursive: true, force: true });
});

/** A directory in the test's folder as a child's is made: empty, mode 0500, last changed `ago` milliseconds ago. */
function directory(name, ago, mode = 0o500) {
  const path = join(folder, name);
  mkdirSync(path);
  chmodSync(path, mode);
  const at = (Date.now() - ago) / 1000;
  utimesSync(path, at, at);
  return path;
}

test('a host removes the empty directories that hosts before it left, and nothing else', { skip: !linux && 'working directories are read from /proc' }, async () => {
  const long = 2 * LEFT_AFTER_MS;
  const left = directory(`${DIRECTORY_PREFIX}left01`, long);
  const young = directory(`${DIRECTORY_PREFIX}young1`, LEFT_AFTER_MS / 2);
  const stoodIn = directory(`${DIRECTORY_PREFIX}stood1`, long);
  const otherName = directory('mv-other-left01', long);
  const full = directory(`${DIRECTORY_PREFIX}full01`, 0, 0o700);
  writeFileSync(join(full, 'kept'), 'x');
  utimesSync(full, (Date.now() - long) / 1000, (Date.now() - long) / 1000);
  const link = join(folder, `${DIRECTORY_PREFIX}link01`);
  symlinkSync(otherName, link);

  // A process that stands in one of them, as a child of a host that still runs does.
  const standing = spawn(process.execPath, ['-e', 'process.stdout.write("up"); setInterval(() => {}, 1000);'], { cwd: stoodIn, stdio: ['ignore', 'pipe', 'ignore'] });
  started.push(standing);
  await new Promise((ok) => standing.stdout.once('data', ok));

  // Where the system does not tell of this process, nothing is removed.
  assert.deepEqual(removeLeft(join(folder, 'no-proc'), folder), []);
  assert.ok(existsSync(left));

  assert.deepEqual(removeLeft('/proc', folder), [left]);
  assert.ok(!existsSync(left), 'the directory that was left is still there');
  for (const [what, path] of [['one that is young', young], ['one a process stands in', stoodIn], ['one of another name', otherName], ['one that is not empty', full], ['a link', link]]) {
    assert.ok(existsSync(path), `${what} was removed`);
  }

  // Once the process that stood in it is gone, that one was left too.
  standing.kill('SIGKILL');
  await new Promise((ok) => standing.once('exit', ok));
  assert.deepEqual(removeLeft('/proc', folder), [stoodIn]);
  // And the young one is left once it is old.
  assert.deepEqual(removeLeft('/proc', folder, Date.now() + LEFT_AFTER_MS), [young]);
});

test('a host that is started again at once removes what the one before it left a moment ago, when that is old enough', { skip: !linux && 'working directories are read from /proc' }, (t) => {
  const young = directory(`${DIRECTORY_PREFIX}again1`, 1000);
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
  clearUp('/proc', folder);
  assert.ok(existsSync(young), 'a directory that may be in use was removed');
  t.mock.timers.tick(LEFT_AFTER_MS + LOOK_AGAIN_MS);
  assert.ok(!existsSync(young), 'the directory is still there');
});

test('the reaper removes the empty directory of a child that is gone, and may remove nothing that is not named as one', async () => {
  const left = directory(`${DIRECTORY_PREFIX}reaped`, 0);
  const full = directory(`${DIRECTORY_PREFIX}reapfull`, 0, 0o700);
  writeFileSync(join(full, 'kept'), 'x');
  const otherName = directory('mv-other-reaped', 0);
  // Three processes that are no more, so that the reaper has nothing to kill.
  const gone = await Promise.all([left, full, otherName].map(async (path) => {
    const one = spawn(process.execPath, ['-e', '']);
    await new Promise((ok) => one.once('exit', ok));
    return `+${one.pid} ${JSON.stringify(path)}\n`;
  }));
  const path = fileURLToPath(new URL('./reaper.mjs', import.meta.url));
  const reaper = spawn(process.execPath, ['--permission', `--allow-fs-read=${path}`, `--allow-fs-write=${join(folder, DIRECTORY_PREFIX)}*`, path], { env: {}, stdio: ['pipe', 'ignore', 'inherit'] });
  started.push(reaper);
  reaper.stdin.end(gone.join(''));
  assert.equal(await new Promise((ok) => reaper.once('exit', ok)), 0);
  assert.deepEqual([left, full, otherName].map((one) => existsSync(one)), [false, true, true]);
});
