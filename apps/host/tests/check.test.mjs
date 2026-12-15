// The check: `mv-bot validate <folder>` as a subprocess, and what each way it can end is turned into.
// The real `mv-bot` is used where it is built, and programs made here stand in for the endings the real
// one does not have on demand.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { chmod, cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';

import { CHECK_TIMEOUT_MS, createCheck, failures, findBot, inheritable } from '../src/check.ts';
import { engineImports } from '../src/engine.ts';
import { Refusal } from '../src/errors.ts';
import { BIN, BOT, SAMPLE, run, tempDir, until } from './helpers.mjs';

/** Skips a test that needs the built bot, and says why. */
const needsBot = { skip: !existsSync(BOT) && `the bot is not built at ${BOT}` };
/** A reading, which the check does not look at: the subprocess reads the folder itself. */
const READING = { files: [], errors: [], entities: 0 };

/** A program in `dir` that is a shell script with the lines `body`. */
async function program(dir, body, name = 'mv-bot') {
  const path = join(dir, name);
  await writeFile(path, `#!/bin/sh\n${body}\n`);
  await chmod(path, 0o755);
  return path;
}

/** A copy of the sample folder with a lamp that throws and pillars that reach out of their boxes. */
async function brokenSample(t) {
  const dir = join(await tempDir(t), 'broken');
  await cp(SAMPLE, dir, { recursive: true });
  await writeFile(
    join(dir, 'parts', 'lamp.js'),
    'export function build(mesh, entity) {\n  console.log("before the fall");\n  throw new Error("first line\\nsecond line");\n}\n',
  );
  await writeFile(
    join(dir, 'pillar.js'),
    'export function build(mesh, entity) {\n  console.log("too tall");\n  mesh.rod([0, 0, 0], [0, entity.size[1] * 3, 0], 0.1, 0x808080);\n}\n',
  );
  return dir;
}

/** What `mv-bot validate` printed for the broken sample when this test was written. */
const REPORT = `\
entity 1 (floor.js): ok
  120 vertices, 60 triangles, 1 of 4096 steps
  reaches 5 x 0.1 x 5 m of its 5 x 0.1 x 5 m box

entity 10 (pillar.js): REFUSED after building (mesh-outside)
  34 vertices, 28 triangles, 1 of 4096 steps
  vertex 1, built at [0.0000, 7.5000, 0.1000], stands at [1.0000, 7.5000, 1.1000] in the block. Make "size" larger in scene.json, or the thing smaller
  log: too tall

entity 14 (pillar.js): REFUSED after building (block-budget)
  34 vertices, 28 triangles, 1 of 4096 steps
  the entities with lower ids leave no room for it in the block's budget of 131072 vertices and 262144 triangles. Draw coarser meshes or fewer entities

entity 20 (parts/lamp.js): FAILED while running (threw)
  parts/lamp.js:3:13: first line
second line
  after 1 of 4096 steps
  log: before the fall
  log: after 2 of 4096 steps

entity 21 (parts/slow.js): FAILED while running (out-of-steps)
  parts/slow.js: the build took more steps than it is given
  after 4096 of 4096 steps

entity 30 (parts/sign.js): ok
  264 vertices, 132 triangles, 2 of 4096 steps
  reaches 0.827 x 0.99 x 0.827 m of its 1.2 x 1 x 1.2 m box
  log: entity 99 (not.js): FAILED while running (a module's log is not a verdict)

7 entities: 2 ok, 2 failed while running, 2 built but refused. 5 builds. The block draws 384 of 131072 vertices and 192 of 262144 triangles.
`;

test('a report gives one line for each entity that is not ok: its first line and its reason', () => {
  assert.deepEqual(failures(REPORT), [
    'entity 10 (pillar.js): REFUSED after building (mesh-outside): vertex 1, built at [0.0000, 7.5000, 0.1000], stands at [1.0000, 7.5000, 1.1000] in the block. Make "size" larger in scene.json, or the thing smaller',
    "entity 14 (pillar.js): REFUSED after building (block-budget): the entities with lower ids leave no room for it in the block's budget of 131072 vertices and 262144 triangles. Draw coarser meshes or fewer entities",
    'entity 20 (parts/lamp.js): FAILED while running (threw): parts/lamp.js:3:13: first line\nsecond line',
    'entity 21 (parts/slow.js): FAILED while running (out-of-steps): parts/slow.js: the build took more steps than it is given',
  ]);
  assert.deepEqual(failures(''), []);
  assert.deepEqual(failures('entity 1 (floor.js): ok\n  1 vertices, 1 triangles, 1 of 4096 steps\n'), []);
  assert.deepEqual(failures('entity 2 (a.js): FAILED while running (threw)\n'), ['entity 2 (a.js): FAILED while running (threw)']);
});

test('the sample folder passes the real check', needsBot, async () => {
  assert.deepEqual(await createCheck({ bot: BOT, folder: SAMPLE })(READING), []);
});

test('a folder with a module that fails and one that is refused fails with the lines the bot gives', needsBot, async (t) => {
  const dir = await brokenSample(t);
  const lines = await createCheck({ bot: BOT, folder: dir })(READING);
  assert.equal(lines.length, 5, lines.join('\n'));
  assert.equal(lines[4], 'entity 20 (parts/lamp.js): FAILED while running (threw): parts/lamp.js:3:13: first line\nsecond line');
  for (const [at, id] of [10, 11, 12, 13].entries()) {
    assert.match(lines[at], new RegExp(`^entity ${id} \\(pillar\\.js\\): REFUSED after building \\(mesh-outside\\): vertex \\d+, built at .* Make "size" larger in scene\\.json, or the thing smaller$`));
  }
  // Each line is made of two lines the bot itself printed: the entity's first line, and its reason.
  const bot = spawnSync(BOT, ['validate', dir], { encoding: 'utf8' });
  assert.equal(bot.status, 1);
  for (const line of lines) {
    const cut = line.indexOf('): ', line.indexOf('): ') + 1) + 1;
    const [headline, reason] = [line.slice(0, cut), line.slice(cut + 2)];
    assert.ok(bot.stdout.split('\n').includes(headline), `the bot did not print ${headline}`);
    assert.ok(bot.stdout.includes(`${headline}\n`) && bot.stdout.includes(`\n  ${reason}\n`), `the bot did not print ${reason}`);
  }
  assert.equal(bot.stdout.split('\n').filter((line) => /^entity \d+ .*: (FAILED|REFUSED)/.test(line)).length, lines.length);
});

test('a folder that does not load fails the real check with what the bot wrote to standard error', needsBot, async (t) => {
  const dir = await brokenSample(t);
  await writeFile(join(dir, 'scene.json'), '{');
  const lines = await createCheck({ bot: BOT, folder: dir })(READING);
  const bot = spawnSync(BOT, ['validate', dir], { encoding: 'utf8' });
  assert.equal(bot.status, 2);
  assert.deepEqual(lines, bot.stderr.trimEnd().split('\n'));
  assert.equal(lines.length, 2);
  assert.ok(lines[0].startsWith(`${join(dir, 'scene.json')}: not a scene file: `), lines[0]);
  assert.equal(lines[1], 'the folder does not load, so nothing was built');
});

test('status 0 passes, whatever was printed', async (t) => {
  const dir = await tempDir(t);
  const bot = await program(dir, 'echo "entity 1 (a.js): FAILED while running (threw)"; echo "  a.js: no"; echo oops >&2; exit 0');
  assert.deepEqual(await createCheck({ bot, folder: dir })(READING), []);
});

test('status 1 gives the entities that are not ok, and fails even if none is named', async (t) => {
  const dir = await tempDir(t);
  await writeFile(join(dir, 'report.txt'), REPORT);
  const bot = await program(dir, `cat "${join(dir, 'report.txt')}"; exit 1`);
  assert.deepEqual(await createCheck({ bot, folder: dir })(READING), failures(REPORT));
  const mute = await program(dir, 'echo "all is well"; exit 1', 'mute');
  assert.deepEqual(await createCheck({ bot: mute, folder: dir })(READING), [
    'the check found an entity that is not ok and did not say which',
  ]);
});

test('status 2 gives the lines of standard error, and fails even if there are none', async (t) => {
  const dir = await tempDir(t);
  const bot = await program(
    dir,
    'echo "not this" ; echo "$2/scene.json: not a scene file: EOF while parsing an object at line 1 column 1" >&2; echo >&2; echo "the folder does not load, so nothing was built" >&2; exit 2',
  );
  assert.deepEqual(await createCheck({ bot, folder: dir })(READING), [
    `${dir}/scene.json: not a scene file: EOF while parsing an object at line 1 column 1`,
    'the folder does not load, so nothing was built',
  ]);
  const mute = await program(dir, 'exit 2', 'mute');
  assert.deepEqual(await createCheck({ bot: mute, folder: dir })(READING), [
    'the check says the folder does not load and did not say why',
  ]);
});

/** Whether the process `pid` is gone. */
const gone = (pid) => {
  try {
    process.kill(pid, 0);
    return false;
  } catch {
    return true;
  }
};
/** What a check that could not be made fails with: an error with exactly this message. */
const unmade = (message) => ({ name: 'Error', message });

test('a check that takes too long is stopped with all it started, and could not be made', async (t) => {
  const dir = await tempDir(t);
  // The program starts another and waits for it, so that ending the program alone would leave one behind.
  const bot = await program(dir, `sleep 30 &\necho $$ $! > "${join(dir, 'pids')}"\nwait`);
  const began = Date.now();
  await assert.rejects(
    createCheck({ bot, folder: dir, timeoutMs: 300 })(READING),
    unmade('it did not end within 0.3 s and was stopped'),
  );
  assert.ok(Date.now() - began < 5000, 'the check was waited for');
  const pids = (await readFile(join(dir, 'pids'), 'utf8')).trim().split(' ').map(Number);
  assert.equal(pids.length, 2);
  await until(() => pids.every(gone));
  assert.equal(CHECK_TIMEOUT_MS, 30_000);
});

test('a check whose program is missing, cannot be run, is ended by a signal or exits oddly could not be made', async (t) => {
  const dir = await tempDir(t);
  const absent = join(dir, 'absent', 'mv-bot');
  await assert.rejects(createCheck({ bot: absent, folder: dir })(READING), unmade(`${absent} could not be started (ENOENT)`));
  const plain = join(dir, 'plain');
  await writeFile(plain, '#!/bin/sh\nexit 0\n', { mode: 0o644 });
  await assert.rejects(createCheck({ bot: plain, folder: dir })(READING), unmade(`${plain} could not be started (EACCES)`));
  const killed = await program(dir, 'kill -TERM $$; sleep 5', 'killed');
  await assert.rejects(createCheck({ bot: killed, folder: dir })(READING), unmade('it was ended by the signal SIGTERM'));
  const odd = await program(dir, 'echo "thread main panicked" >&2; echo "more" >&2; exit 101', 'odd');
  await assert.rejects(
    createCheck({ bot: odd, folder: dir })(READING),
    unmade('it exited with status 101, and said: thread main panicked'),
  );
  const silent = await program(dir, 'exit 7', 'silent');
  await assert.rejects(createCheck({ bot: silent, folder: dir })(READING), unmade('it exited with status 7'));
});

test('stop ends the check that runs, with all it started, and no check is started after it', async (t) => {
  const dir = await tempDir(t);
  const bot = await program(dir, `sleep 30 &\necho $$ $! > "${join(dir, 'pids')}"\nwait`);
  const check = createCheck({ bot, folder: dir });
  const running = check(READING);
  running.catch(() => {});
  await until(() => existsSync(join(dir, 'pids')));
  const pids = (await readFile(join(dir, 'pids'), 'utf8')).trim().split(' ').map(Number);
  const began = Date.now();
  await check.stop();
  assert.ok(Date.now() - began < 3000, 'stop waited for the program to end by itself');
  await assert.rejects(running, unmade('the host is stopping'));
  await until(() => pids.every(gone));

  // From then on a call starts nothing, and a second stop is done at once.
  await writeFile(join(dir, 'pids'), '');
  await assert.rejects(check(READING), unmade('the host is stopping'));
  assert.equal(await readFile(join(dir, 'pids'), 'utf8'), '');
  await check.stop();
});

test('the check inherits nothing of the host but its three outputs: not the UDP socket of its links', async (t) => {
  // A transport as a host has it: its UDP socket is one the WebRTC library opened, which a program
  // started by this process would inherit.
  engineImports();
  const { createNodeTransport } = await import('../../../engine/transport/node.ts');
  const transport = createNodeTransport({ bind: '127.0.0.1' });
  t.after(() => transport.close());
  const open = inheritable();
  assert.ok(open.length > 0, 'this test needs a descriptor that would be inherited, and the transport gave none');

  const dir = await tempDir(t);
  // What each descriptor of the program is, one line each, as `<number> <what it is>`.
  const bot = await program(dir, `for each in /proc/$$/fd/*; do echo "\${each##*/} $(readlink "$each")" >> "${join(dir, 'open')}"; done`);
  assert.deepEqual(await createCheck({ bot, folder: dir })(READING), []);
  const had = (await readFile(join(dir, 'open'), 'utf8')).trim().split('\n').map((line) => line.split(' '));
  const beyond = had.filter(([descriptor]) => Number(descriptor) > 2);
  for (const [descriptor, what] of beyond) {
    assert.ok(!what.startsWith('socket:'), `the program held a socket of the host as its descriptor ${descriptor}`);
  }
  // Each one it would have inherited is there as nothing. (The shell's own, which it reads its script
  // through, is among those beyond the three.)
  for (const descriptor of open) {
    assert.deepEqual(had.find(([number]) => Number(number) === descriptor), [String(descriptor), '/dev/null']);
  }
});

test('the program is started without a shell: its arguments are validate and the folder as it is', async (t) => {
  const top = await tempDir(t);
  const dir = join(top, 'my block; touch $(echo pwned) `touch pwned2` && *');
  await mkdir(dir);
  const bot = await program(top, `printf '%s\\n' "$#" "$1" "$2" > "${join(top, 'args')}"; exit 0`);
  assert.deepEqual(await createCheck({ bot, folder: dir })(READING), []);
  assert.equal(await readFile(join(top, 'args'), 'utf8'), `2\nvalidate\n${dir}\n`);
  assert.ok(!existsSync(join(top, 'pwned')) && !existsSync(join(top, 'pwned2')) && !existsSync('pwned'));
});

test('the bot is the one --check names, or MV_BOT, or the first on PATH, and a host does not start without one', async (t) => {
  const dir = await tempDir(t);
  const bot = await program(dir, 'exit 0');
  await mkdir(join(dir, 'empty'));
  await mkdir(join(dir, 'folder', 'mv-bot'), { recursive: true });
  await mkdir(join(dir, 'plain'));
  await writeFile(join(dir, 'plain', 'mv-bot'), 'not a program', { mode: 0o644 });
  const other = await program(join(dir, 'empty'), 'exit 0', 'other-bot');

  assert.equal(await findBot({ kind: 'none' }, {}), undefined);
  assert.equal(await findBot({ kind: 'path', path: bot }, {}), bot);
  // What --check names wins over the environment.
  assert.equal(await findBot({ kind: 'path', path: other }, { MV_BOT: bot, PATH: dir }), other);
  assert.equal(await findBot({ kind: 'find' }, { MV_BOT: other, PATH: dir }), other);
  // A folder and a file that cannot be run are passed over, and so is a PATH entry that is not absolute.
  const path = ['', '.', 'relative', join(dir, 'empty'), join(dir, 'folder'), join(dir, 'plain'), dir, '/usr/bin'].join(':');
  assert.equal(await findBot({ kind: 'find' }, { PATH: path }), bot);

  const refused = async (choice, env, says) => {
    await assert.rejects(findBot(choice, env), (error) => {
      assert.ok(error instanceof Refusal);
      assert.equal(error.status, 2);
      assert.match(error.message, says);
      return true;
    });
  };
  await refused({ kind: 'path', path: join(dir, 'absent') }, { PATH: dir }, /^--check: .*absent is not a program that can be run$/);
  await refused({ kind: 'path', path: join(dir, 'plain', 'mv-bot') }, {}, /is not a program that can be run/);
  await refused({ kind: 'path', path: join(dir, 'folder', 'mv-bot') }, {}, /is not a program that can be run/);
  await refused({ kind: 'find' }, { MV_BOT: join(dir, 'absent'), PATH: dir }, /^MV_BOT names .*absent, which is not a program/);
  await refused({ kind: 'find' }, { PATH: join(dir, 'empty') }, /^mv-bot was not found, and the folder is checked with it: give --check <path of mv-bot>, or --no-check/);
  await refused({ kind: 'find' }, {}, /^mv-bot was not found/);
});

test('mv-host validate is mv-bot validate: the same output and the same status', needsBot, async (t) => {
  const broken = await brokenSample(t);
  const unloadable = join(await tempDir(t), 'unloadable');
  await mkdir(unloadable);
  for (const [words, status] of [[[SAMPLE], 0], [[broken], 1], [[unloadable], 2], [['--api'], 0]]) {
    const bot = spawnSync(BOT, ['validate', ...words], { encoding: 'utf8' });
    assert.equal(bot.status, status);
    for (const how of [{ args: ['--check', BOT], env: {} }, { args: [], env: { MV_BOT: BOT } }]) {
      const ended = await run(t, BIN, ['validate', ...words, ...how.args], how.env);
      assert.equal(ended.status, status, ended.err);
      assert.equal(ended.out, bot.stdout.replace(/\n$/, ''));
      assert.equal(ended.err, bot.stderr.replace(/\n$/, ''));
    }
  }
});

test('mv-host validate without an mv-bot exits with 2 and says how to name one', async (t) => {
  const dir = await tempDir(t);
  const none = await run(t, BIN, ['validate', dir], { PATH: join(dir, 'nothing-here') });
  assert.equal(none.status, 2);
  assert.match(none.err, /^mv-host: mv-bot was not found/);
  const absent = await run(t, BIN, ['validate', dir, '--check', join(dir, 'absent')]);
  assert.equal(absent.status, 2);
  assert.match(absent.err, /^mv-host: --check: .* is not a program that can be run$/);
  // Whatever status the program exits with is the command's.
  const seven = await run(t, BIN, ['validate', dir, '--check', await program(dir, 'echo "$1 $2"; exit 7')]);
  assert.equal(seven.status, 7);
  assert.equal(seven.out, `validate ${dir}`);
});
