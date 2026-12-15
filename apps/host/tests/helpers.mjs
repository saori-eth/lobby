// What the tests of `apps/host` share: folders that are removed again, and child processes whose
// output is read line by line.

import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { BOT_BIN } from '../../../engine/tests/node.mjs';

/** The command `mv-host` as a script. */
export const BIN = fileURLToPath(new URL('../bin/mv-host.mjs', import.meta.url));
/** `main` with a host that needs no engine: see the file. */
export const FAKE_HOST = fileURLToPath(new URL('./fixtures/fake-host.mjs', import.meta.url));
/** A control socket served by itself: see the file. */
export const CONTROL_SERVER = fileURLToPath(new URL('./fixtures/control-server.mjs', import.meta.url));
/** The repository's sample block folder. */
export const SAMPLE = fileURLToPath(new URL('../../../dev/blocks/sample', import.meta.url));
/**
 * The built `mv-bot` the check is tested against: the one `MV_BOT` names, or the release build and then
 * the debug build under `CARGO_TARGET_DIR` and then under `target` of the repository. If none is built
 * it is where the release build would be, so that a test that is skipped for it can say where it looked.
 */
export const BOT = BOT_BIN ?? fileURLToPath(new URL('../../../target/release/mv-bot', import.meta.url));

/** A new empty folder under the system's temp folder, removed when the test `t` is over. */
export async function tempDir(t, name = 'mv-host-test-') {
  const dir = await mkdtemp(join(tmpdir(), name));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

/**
 * Starts `node script ...args` with exactly the environment `env` and the system's PATH. What it
 * gives: the child, its lines so far (`out`, `err`), `line(test)` which resolves with the first line of
 * standard output that passes `test`, whether it came already or comes within five seconds, and
 * `ended`, which resolves with `{ status, signal, out, err }` when the child has exited.
 */
export function start(t, script, args, env = {}) {
  const child = spawn(process.execPath, [script, ...args], {
    env: { PATH: process.env.PATH, ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const out = [];
  const err = [];
  const waiting = [];
  const read = (stream, lines, each) => {
    let unread = '';
    stream.setEncoding('utf8');
    stream.on('data', (chunk) => {
      unread += chunk;
      for (let end = unread.indexOf('\n'); end >= 0; end = unread.indexOf('\n')) {
        lines.push(unread.slice(0, end));
        each(unread.slice(0, end));
        unread = unread.slice(end + 1);
      }
    });
  };
  read(child.stdout, out, (line) => {
    for (const each of [...waiting]) {
      if (!each.test(line)) continue;
      waiting.splice(waiting.indexOf(each), 1);
      each.found(line);
    }
  });
  read(child.stderr, err, () => {});
  const ended = new Promise((resolve) => {
    child.on('close', (status, signal) => resolve({ status, signal, out: out.join('\n'), err: err.join('\n') }));
  });
  t.after(() => void child.kill('SIGKILL'));
  const line = (test, ms = 5000) => {
    const seen = out.find(test);
    if (seen !== undefined) return Promise.resolve(seen);
    return new Promise((found, failed) => {
      const timer = setTimeout(() => {
        failed(new Error(`no such line within ${ms} ms.\nstdout:\n${out.join('\n')}\nstderr:\n${err.join('\n')}`));
      }, ms);
      waiting.push({ test, found: (seen) => (clearTimeout(timer), found(seen)) });
      ended.then(() => {
        clearTimeout(timer);
        failed(new Error(`the child exited without such a line.\nstdout:\n${out.join('\n')}\nstderr:\n${err.join('\n')}`));
      });
    });
  };
  return { child, out, err, line, ended };
}

/** Runs `node script ...args` to its end: `{ status, signal, out, err }`. */
export function run(t, script, args, env = {}) {
  return start(t, script, args, env).ended;
}

/** Resolves once `test()` is true, asked every 20 ms, or fails after `ms`. */
export async function until(test, ms = 5000) {
  const end = Date.now() + ms;
  while (!(await test())) {
    if (Date.now() > end) throw new Error('it did not come true in time');
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}
