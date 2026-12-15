// `mv-host run`, around the one function that runs the engine: what it hands to `startHost`, what it
// prints, how it stops and what it exits with. The host is `fixtures/fake-host.mjs`, which is the real
// command with a `startHost` that needs no engine; the last tests run the command as it is. What the
// command does with the engine behind it is in `run.test.mjs` and `host.test.mjs`.

import assert from 'node:assert/strict';
import { chmod, lstat, mkdir, readFile, rename, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';

import { controlPlace } from '../src/control.ts';
import { BIN, FAKE_HOST, run, start, tempDir, until } from './helpers.mjs';

const ID = 'ab'.repeat(32);
const NODE = `${ID}@ws://127.0.0.1:7700`;
const KEY = '11'.repeat(32);
const IDENTITY = '22'.repeat(32);
const SCENE = '33'.repeat(32);
const exists = (path) => lstat(path).then(() => true, () => false);

/** A block folder, a runtime folder, a key file's path and the environment a host is run with. */
async function world(t) {
  const top = await tempDir(t);
  const [folder, runtime, key] = [join(top, 'my block'), join(top, 'run'), join(top, 'cfg', 'host.key')];
  await mkdir(folder);
  await mkdir(runtime, { mode: 0o700 });
  await writeFile(join(folder, 'scene.json'), '{"entities":[]}');
  const env = { XDG_RUNTIME_DIR: runtime, HOME: top };
  const place = await controlPlace(folder, env);
  /** The words of `run` for this folder, with `rest` after them. */
  const words = (...rest) => ['run', folder, '--node', NODE, '--box', '2,2,10,10,10', '--key', key, ...rest];
  return { top, folder, runtime, key, env, place, words };
}

/** A program in `dir` that is a shell script with the lines `body`. */
async function program(dir, body, name = 'mv-bot') {
  const path = join(dir, name);
  await writeFile(path, `#!/bin/sh\n${body}\n`);
  await chmod(path, 0o755);
  return path;
}

/** What the fake host says it was handed. */
const handed = (host) => JSON.parse(host.err.find((line) => line.startsWith('options ')).slice('options '.length));
const said = (ended) => `${ended.out}\n${ended.err}`;

test('run prints started first, then every event as one JSON object a line', async (t) => {
  const { folder, key, env, place, words } = await world(t);
  const host = start(t, FAKE_HOST, words('--no-check', '--json'), env);
  await host.line((line) => line.includes('"block-live"'));
  const events = host.out.map((line) => JSON.parse(line));
  assert.deepEqual(events.map((event) => event.event), ['started', 'node-ready', 'block-live']);
  const [started, ready, live] = events;
  assert.deepEqual(started, {
    t: started.t, event: 'started', folder, key: KEY, identity: IDENTITY, box: [2, 2, 10, 10, 10], maxVisitors: 16,
    control: place.path,
  });
  assert.deepEqual(Object.keys(started), ['t', 'event', 'folder', 'key', 'identity', 'box', 'maxVisitors', 'control']);
  assert.deepEqual(ready, { t: ready.t, event: 'node-ready', node: ID });
  assert.deepEqual(live, { t: live.t, event: 'block-live' });
  // The times are milliseconds since 1970 and do not go back, also for what was reported while starting.
  assert.ok(Number.isInteger(started.t) && Math.abs(started.t - Date.now()) < 60_000);
  assert.ok(started.t <= ready.t && ready.t <= live.t);
  assert.deepEqual(host.err.filter((line) => line.startsWith('mv-host:')), [`mv-host: made the key file ${key}`]);

  host.child.kill('SIGTERM');
  const ended = await host.ended;
  assert.equal(ended.status, 0, ended.err);
  assert.deepEqual(JSON.parse(host.out.at(-1)), { t: JSON.parse(host.out.at(-1)).t, event: 'stopping', reason: 'signal', signal: 'SIGTERM' });
  assert.equal(host.out.length, 4);
  assert.ok(host.err.includes('stopped'), 'the host was not told to stop');
  assert.equal(await exists(place.path), false, 'the control socket was left behind');
});

test('run hands startHost everything the command line decided', async (t) => {
  const { top, folder, key, env, words } = await world(t);
  const bot = await program(top, 'exit 0');
  const plain = start(t, FAKE_HOST, words('--check', bot), env);
  await plain.line((line) => line.includes('block-live'));
  assert.deepEqual(handed(plain), {
    folder,
    nodes: [{ id: ID, url: 'ws://127.0.0.1:7700' }],
    box: [2, 2, 10, 10, 10],
    at: [7, 7],
    maxVisitors: 16,
    rtc: { bind: '127.0.0.1' },
    label: folder,
    check: true,
    seeds: [32, 32],
  });
  plain.child.kill('SIGINT');
  assert.equal((await plain.ended).status, 0);
  // It is a line of text for a person when --json is not given.
  assert.match(plain.out[0], new RegExp(`^\\d{4}-\\d\\d-\\d\\dT\\d\\d:\\d\\d:\\d\\d\\.\\d{3}Z started folder="${folder}" key=${KEY} identity=${IDENTITY} box=\\[2,2,10,10,10\\] maxVisitors=16 control=\\S+\\.sock$`));
  assert.match(plain.out.at(-1), /Z stopping reason=signal signal=SIGINT$/);

  const other = `${'cd'.repeat(32)}@wss://node.example/ws`;
  const full = start(
    t,
    FAKE_HOST,
    words('--node', other, '--at', '3.5,4', '--max-visitors', '2', '--rtc-bind', '127.0.0.1:47711', '--upload', '512', '--no-check', '--control', join(top, 'c.sock')),
    { HOME: top },
  );
  await full.line((line) => line.includes('started'));
  assert.deepEqual(handed(full), {
    folder,
    nodes: [{ id: ID, url: 'ws://127.0.0.1:7700' }, { id: 'cd'.repeat(32), url: 'wss://node.example/ws' }],
    box: [2, 2, 10, 10, 10],
    at: [3.5, 4],
    maxVisitors: 2,
    rtc: { bind: '127.0.0.1', port: 47711 },
    uploadBytesPerSecond: 524288,
    label: folder,
    check: false,
    seeds: [32, 32],
  });
  assert.match(full.out[0], new RegExp(`control=${join(top, 'c.sock')}$`));
  assert.ok((await lstat(join(top, 'c.sock'))).isSocket());

  // The key file was made once, at 0600, and both hosts were handed its seeds and printed neither.
  assert.equal(((await lstat(key)).mode & 0o777).toString(8), '600');
  full.child.kill('SIGTERM');
  await full.ended;
  for (const seed of (await readFile(key, 'utf8')).match(/[0-9a-f]{64}/g)) {
    assert.ok(![...plain.out, ...plain.err, ...full.out, ...full.err].join('\n').includes(seed), 'a seed was printed');
  }
});

test('status, reload and logs reach the running host through its folder', async (t) => {
  const { folder, env, words } = await world(t);
  const host = start(t, FAKE_HOST, words('--no-check', '--json'), env);
  await host.line((line) => line.includes('"block-live"'));

  const before = await run(t, BIN, ['status', folder, '--json'], env);
  assert.equal(before.status, 0, before.err);
  assert.deepEqual(JSON.parse(before.out), {
    key: KEY,
    identity: IDENTITY,
    nodes: [{ id: ID, url: 'ws://127.0.0.1:7700', ready: true }],
    block: { box: [2, 2, 10, 10, 10], maxVisitors: 16, live: true },
    scene: null,
    folderErrors: [],
    visitors: [],
    serving: 0,
    links: { open: 0, opening: 0 },
    counters: { sceneLoads: 0, sceneLoadFailures: 0, scenesSent: 0, blobBytesSent: 0, blobBytesReceived: 0, blobSendsRefused: 0 },
  });

  const loaded = await run(t, BIN, ['reload', folder], env);
  assert.deepEqual([loaded.status, loaded.out], [0, `loaded ${SCENE}`]);
  const again = await run(t, BIN, ['reload', folder], env);
  assert.deepEqual([again.status, again.out], [0, `unchanged ${SCENE}`]);

  // The scene file becomes a link, which the folder source the host was handed does not follow.
  await rename(join(folder, 'scene.json'), join(folder, 'real.json'));
  await symlink('real.json', join(folder, 'scene.json'));
  const failed = await run(t, BIN, ['reload', folder], env);
  assert.deepEqual([failed.status, failed.out], [1, `scene.json: link\nnot loaded, in force: ${SCENE}`]);

  const logs = await run(t, BIN, ['logs', folder, '--json', '-n', '2'], env);
  assert.deepEqual(logs.out.split('\n').map((line) => JSON.parse(line)).map(({ t, ...rest }) => rest), [
    { event: 'scene-loaded', manifest: SCENE, entities: 1, files: 1 },
    { event: 'folder-failed', lines: ['scene.json: link'], inForce: SCENE },
  ]);
  // What `logs` prints is what `run` printed.
  assert.deepEqual(logs.out.split('\n'), host.out.slice(-2));
  assert.equal(JSON.parse((await run(t, BIN, ['status', folder, '--json'], env)).out).scene, SCENE);
});

test('the check run hands over is mv-bot validate on the folder, and a reload fails with its lines', async (t) => {
  const { top, folder, env, words } = await world(t);
  const bot = await program(
    top,
    `printf '%s\\n' "$1" "$2" > "${join(top, 'asked')}"
if [ -e "${join(top, 'broken')}" ]; then
  printf 'entity 3 (lamp.js): FAILED while running (threw)\\n  lamp.js:1:1: no\\n  after 1 of 4096 steps\\n\\n1 entities: 0 ok, 1 failed while running, 0 built but refused.\\n'
  exit 1
fi
exit 0`,
  );
  // The bot is found on PATH, as it is when neither --check nor --no-check is given.
  const host = start(t, FAKE_HOST, words(), { ...env, PATH: `${top}:${process.env.PATH}` });
  await host.line((line) => line.includes('started'));
  assert.equal(handed(host).check, true);
  const good = await run(t, BIN, ['reload', folder], env);
  assert.deepEqual([good.status, good.out], [0, `loaded ${SCENE}`]);
  assert.equal(await readFile(join(top, 'asked'), 'utf8'), `validate\n${folder}\n`);

  await writeFile(join(top, 'broken'), '');
  const bad = await run(t, BIN, ['reload', folder], env);
  assert.deepEqual([bad.status, bad.out], [
    1,
    `entity 3 (lamp.js): FAILED while running (threw): lamp.js:1:1: no\nnot loaded, in force: ${SCENE}`,
  ]);
});

test('a host that is retired says so, stops and exits with 3', async (t) => {
  const { env, place, words } = await world(t);
  const host = start(t, FAKE_HOST, words('--no-check', '--json'), { ...env, FAKE_HOST: 'retire' });
  const ended = await host.ended;
  assert.equal(ended.status, 3, ended.err);
  const events = host.out.map((line) => JSON.parse(line));
  assert.deepEqual(events.map((event) => event.event), ['started', 'node-ready', 'block-live', 'node-lost', 'stopping']);
  assert.deepEqual(events[3], { t: events[3].t, event: 'node-lost', node: ID, reason: 'bye: Replaced' });
  assert.deepEqual(events[4], { t: events[4].t, event: 'stopping', reason: 'retired' });
  assert.ok(host.err.includes('stopped'));
  assert.equal(await exists(place.path), false);
});

test('a second host for the same folder exits with 2 and leaves the first one running', async (t) => {
  const { folder, env, place, words } = await world(t);
  const first = start(t, FAKE_HOST, words('--no-check'), env);
  await first.line((line) => line.includes('started'));
  const second = await run(t, FAKE_HOST, words('--no-check'), env);
  assert.equal(second.status, 2);
  assert.equal(second.out, '');
  assert.equal(second.err, `mv-host: a host already runs for this folder: its control socket ${place.path} answers`);
  assert.equal((await run(t, BIN, ['status', folder], env)).status, 0);
});

test('a host that is told to stop while it is still starting exits with 0, and status waits for one that starts', async (t) => {
  const { folder, env, place, words } = await world(t);
  const host = start(t, FAKE_HOST, words('--no-check'), { ...env, FAKE_HOST: 'never' });
  await until(() => exists(place.path));
  // The socket is there before the host runs, so that a second host is refused; who asks is kept waiting.
  const asked = run(t, BIN, ['status', folder], env);
  await new Promise((resolve) => setTimeout(resolve, 300));
  host.child.kill('SIGTERM');
  const ended = await host.ended;
  assert.equal(ended.status, 0, ended.err);
  assert.equal(ended.out, '');
  assert.equal(await exists(place.path), false);
  assert.equal((await asked).status, 3);
});

test('a host that comes up after it was told to stop is stopped as any other, and nothing is printed of it', async (t) => {
  const { env, place, words } = await world(t);
  const host = start(t, FAKE_HOST, words('--no-check'), { ...env, FAKE_HOST: 'slow' });
  await until(() => exists(place.path));
  host.child.kill('SIGTERM');
  const ended = await host.ended;
  assert.equal(ended.status, 0, ended.err);
  assert.equal(ended.out, '');
  assert.ok(host.err.includes('stopped'), 'the host that started was left running');
  assert.equal(await exists(place.path), false);
});

test('a terminal that is closed stops the host as a terminate signal does', async (t) => {
  const { env, place, words } = await world(t);
  const host = start(t, FAKE_HOST, words('--no-check', '--json'), env);
  await host.line((line) => line.includes('"block-live"'));
  host.child.kill('SIGHUP');
  const ended = await host.ended;
  assert.deepEqual([ended.status, ended.signal], [0, null], ended.err);
  assert.deepEqual(JSON.parse(host.out.at(-1)), { t: JSON.parse(host.out.at(-1)).t, event: 'stopping', reason: 'signal', signal: 'SIGHUP' });
  assert.ok(host.err.includes('stopped'));
  assert.equal(await exists(place.path), false);
});

test('run exits with 2 for a call, a key file, a folder or a surrounding that is not in order', async (t) => {
  const { top, folder, runtime, key, env, words } = await world(t);
  const refused = async (args, environment, says) => {
    for (const script of [BIN, FAKE_HOST]) {
      const ended = await run(t, script, args, environment);
      assert.equal(ended.status, 2, said(ended));
      assert.equal(ended.out, '');
      assert.match(ended.err, says);
      assert.ok(!ended.err.includes('options '), 'the host was started');
    }
  };
  await refused(words('--no-check', '--rtc-bind', '0.0.0.0'), env, /^mv-host: --rtc-bind: 0\.0\.0\.0 is every interface at once, and a host binds one address\nmv-host: see mv-host --help$/);
  await refused(words('--no-check', '--rtc-bind', '::'), env, /is every interface at once/);
  await refused(words('--no-check', '--rtc-bind', ''), env, /--rtc-bind must not be empty/);
  await refused(words('--no-check', '--rtc-bind', '192.0.2.7'), env, /is not an address of one of this machine's interfaces/);
  await refused(['run', folder, '--box', '2,2,10,10,10'], env, /^mv-host: at least one --node is needed/);
  await refused(words('--no-check', '--box', '1,1,1,1,1'), env, /--box is given twice/);

  // Decision 47 fails closed: no mv-bot and no --no-check is no host.
  await refused(words(), { ...env, PATH: join(top, 'nothing-here') }, /^mv-host: mv-bot was not found, and the folder is checked with it: give --check <path of mv-bot>, or --no-check/);
  await refused(words('--check', join(top, 'absent')), env, /^mv-host: --check: .*absent is not a program that can be run$/);

  await refused(words('--no-check'), { HOME: top }, /^mv-host: XDG_RUNTIME_DIR is not set/);
  await refused(['run', join(top, 'absent'), '--node', NODE, '--box', '2,2,10,10,10', '--key', key, '--no-check'], env, /absent is not a folder$/);

  // None of these made a key file or a socket.
  assert.equal(await exists(key), false);
  assert.equal(await exists(join(runtime, 'mv-host')), false);

  await mkdir(join(top, 'cfg'));
  await writeFile(key, `root ${'ab'.repeat(32)}\ndevice ${'cd'.repeat(32)}\n`, { mode: 0o644 });
  await chmod(key, 0o644);
  await refused(words('--no-check'), env, /^mv-host: the key file .* can be read or written by others \(mode 0644\)/);
  for (const script of [BIN, FAKE_HOST]) {
    const ended = await run(t, script, words('--no-check'), env);
    assert.ok(!said(ended).includes('ab'.repeat(32)) && !said(ended).includes('cd'.repeat(32)), 'a seed was printed');
  }
});

test('mv-host --help prints the usage and exits with 0, and a call that is refused points to it', async (t) => {
  const help = await run(t, BIN, ['--help']);
  assert.equal(help.status, 0);
  assert.match(help.out, /^mv-host: a block's host\./);
  for (const command of ['run', 'validate', 'reload', 'logs', 'status', 'key']) {
    assert.ok(help.out.includes(`mv-host ${command}`));
  }
  assert.equal(help.err, '');
  const none = await run(t, BIN, []);
  assert.deepEqual([none.status, none.out, none.err], [2, '', 'mv-host: no command was given\nmv-host: see mv-host --help']);
  const unknown = await run(t, BIN, ['serve']);
  assert.deepEqual([unknown.status, unknown.err], [2, 'mv-host: unknown command serve\nmv-host: see mv-host --help']);
});
