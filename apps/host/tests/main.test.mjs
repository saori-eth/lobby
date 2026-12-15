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
const HEX = /^[0-9a-f]{64}$/;

/** A program of one file: a box of one metre in the middle of the floor. */
const MAIN = 'export function outside(mesh) {\n  mesh.box(0, 0.5, 0, 1, 1, 1);\n}\n';
const exists = (path) => lstat(path).then(() => true, () => false);

/** A block folder, a runtime folder, a key file's path and the environment a host is run with. */
async function world(t) {
  const top = await tempDir(t);
  const [folder, runtime, key] = [join(top, 'my block'), join(top, 'run'), join(top, 'cfg', 'host.key')];
  await mkdir(folder);
  await mkdir(runtime, { mode: 0o700 });
  await writeFile(join(folder, 'block.json'), '{"size":[10,10,10]}');
  await writeFile(join(folder, 'main.js'), MAIN);
  const env = { XDG_RUNTIME_DIR: runtime, HOME: top };
  const place = await controlPlace(folder, env);
  /** The words of `run` for this folder, with `rest` after them. */
  const words = (...rest) => ['run', folder, '--node', NODE, '--corner', '2,2', '--key', key, ...rest];
  return { top, folder, runtime, key, env, place, words };
}

/** What the fake host says it was handed. */
const handed = (host) => JSON.parse(host.err.find((line) => line.startsWith('options ')).slice('options '.length));
const said = (ended) => `${ended.out}\n${ended.err}`;

test('run prints started first, then every event as one JSON object a line', async (t) => {
  const { folder, key, env, place, words } = await world(t);
  const host = start(t, FAKE_HOST, words('--json'), env);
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
  const plain = start(t, FAKE_HOST, words(), env);
  await plain.line((line) => line.includes('block-live'));
  assert.deepEqual(handed(plain), {
    folder,
    nodes: [{ id: ID, url: 'ws://127.0.0.1:7700' }],
    page: 'http://localhost:7701/',
    box: [2, 2, 10, 10, 10],
    at: [7, 7],
    maxVisitors: 16,
    rtc: { bind: '127.0.0.1' },
    hostHalf: true,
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
    words('--node', other, '--at', '3.5,4', '--max-visitors', '2', '--rtc-bind', '127.0.0.1:47711', '--upload', '512', '--no-host-half', '--control', join(top, 'c.sock')),
    { HOME: top },
  );
  await full.line((line) => line.includes('started'));
  assert.deepEqual(handed(full), {
    folder,
    nodes: [{ id: ID, url: 'ws://127.0.0.1:7700' }, { id: 'cd'.repeat(32), url: 'wss://node.example/ws' }],
    page: 'http://localhost:7701/',
    box: [2, 2, 10, 10, 10],
    at: [3.5, 4],
    maxVisitors: 2,
    rtc: { bind: '127.0.0.1', port: 47711 },
    uploadBytesPerSecond: 524288,
    hostHalf: false,
    label: folder,
    check: true,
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
  const host = start(t, FAKE_HOST, words('--json'), env);
  await host.line((line) => line.includes('"block-live"'));

  const before = await run(t, BIN, ['status', folder, '--json'], env);
  assert.equal(before.status, 0, before.err);
  assert.deepEqual(JSON.parse(before.out), {
    key: KEY,
    identity: IDENTITY,
    nodes: [{ id: ID, url: 'ws://127.0.0.1:7700', ready: true, state: 'ready', lastLost: null }],
    block: { box: [2, 2, 10, 10, 10], maxVisitors: 16, live: true },
    scene: null,
    files: 0,
    outside: null,
    folderErrors: [],
    visitors: [],
    serving: 0,
    links: { open: 0, opening: 0 },
    counters: { sceneLoads: 0, sceneLoadFailures: 0, scenesSent: 0, blobBytesSent: 0, blobBytesReceived: 0, blobSendsRefused: 0 },
  });

  const loaded = await run(t, BIN, ['reload', folder], env);
  assert.equal(loaded.status, 0, said(loaded));
  const [, scene] = /^loaded ([0-9a-f]{64})$/.exec(loaded.out) ?? [];
  assert.match(scene ?? loaded.out, HEX);
  const again = await run(t, BIN, ['reload', folder], env);
  assert.deepEqual([again.status, again.out], [0, `unchanged ${scene}`]);

  // The block file becomes a link, which the folder source the host was handed does not follow.
  await rename(join(folder, 'block.json'), join(folder, 'real.json'));
  await symlink('real.json', join(folder, 'block.json'));
  const link = 'block.json: it is a link, or lies in a folder that is one, and a link is not followed wherever it leads: put a copy in its place';
  const failed = await run(t, BIN, ['reload', folder], env);
  assert.deepEqual([failed.status, failed.out], [1, `${link}\nnot loaded, in force: ${scene}`]);

  const logs = await run(t, BIN, ['logs', folder, '--json', '-n', '2'], env);
  const [first, second] = logs.out.split('\n').map((line) => JSON.parse(line)).map(({ t, ...rest }) => rest);
  assert.ok(first.outside.ms > 0);
  assert.deepEqual([{ ...first, outside: { ...first.outside, ms: 0 } }, second], [
    { event: 'scene-loaded', manifest: scene, files: 1, outside: { drawn: true, vertices: 24, triangles: 12, ms: 0, reach: [4.5, 0, 4.5, 5.5, 1, 5.5] } },
    { event: 'folder-failed', lines: [link], inForce: scene },
  ]);
  // What `logs` prints is what `run` printed.
  assert.deepEqual(logs.out.split('\n'), host.out.slice(-2));
  const now = JSON.parse((await run(t, BIN, ['status', folder, '--json'], env)).out);
  // The outside is as the last check that passed found it, which was the reload that changed nothing: its time is its own.
  assert.deepEqual([now.scene, now.files, { ...now.outside, ms: 0 }, now.folderErrors], [scene, 1, { ...first.outside, ms: 0 }, [link]]);
  // And as text, for a person.
  const text = (await run(t, BIN, ['status', folder], env)).out.split('\n');
  assert.ok(text.includes(`scene      ${scene}, 1 file`), text.join('\n'));
  assert.ok(text.includes(`outside    24 vertices, 12 triangles, ${Math.ceil(now.outside.ms)} ms`), text.join('\n'));
  assert.deepEqual(text.slice(-2), ['folder errors:', `  ${link}`]);
});

test('the check run hands over is the outside, run on the bytes that were read: a reload fails with its one line', async (t) => {
  const { folder, env, words } = await world(t);
  const host = start(t, FAKE_HOST, words(), env);
  await host.line((line) => line.includes('started'));
  assert.equal(handed(host).check, true);
  const good = await run(t, BIN, ['reload', folder], env);
  assert.equal(good.status, 0, said(good));
  const scene = good.out.replace('loaded ', '');

  // The outside is run, in the child, with the writer a visitor's sandbox has: a slip in a call is named with its place.
  await writeFile(join(folder, 'main.js'), 'export function outside(mesh) {\n  mesh.box(0, 0.5, 0, 1, NaN, 1);\n}\n');
  const bad = await run(t, BIN, ['reload', folder], env);
  assert.equal(bad.status, 1, said(bad));
  const [line, last] = bad.out.split('\n');
  assert.match(line, /^outside: FAILED while running \(not-finite\): main\.js:2:8: box\(\): /);
  assert.equal(last, `not loaded, in force: ${scene}`);

  // What the program logs and what it throws reach a terminal as one line with nothing a terminal acts on.
  await writeFile(join(folder, 'main.js'), 'export function outside() {\n  throw new Error("first\\nsecond \\u001b[2J");\n}\n');
  const thrown = await run(t, BIN, ['reload', folder], env);
  assert.deepEqual(thrown.out.split('\n'), [
    'outside: FAILED while running (threw): main.js:2:9: first\\nsecond \\u001b[2J',
    `not loaded, in force: ${scene}`,
  ]);

  // A mesh that leaves the box is refused after it was drawn.
  await writeFile(join(folder, 'main.js'), 'export function outside(mesh) {\n  mesh.box(0, 6, 0, 1, 12, 1);\n}\n');
  const refused = await run(t, BIN, ['reload', folder], env);
  assert.equal(refused.status, 1);
  assert.match(refused.out, /^outside: REFUSED after building \(mesh-outside\): vertex \d+, drawn at \[.*\], is 2\.0000 m beyond the high face of the block's box along y/);
});

test('a host that is retired says so, stops and exits with 3', async (t) => {
  const { env, place, words } = await world(t);
  const host = start(t, FAKE_HOST, words('--json'), { ...env, FAKE_HOST: 'retire' });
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
  const first = start(t, FAKE_HOST, words(), env);
  await first.line((line) => line.includes('started'));
  const second = await run(t, FAKE_HOST, words(), env);
  assert.equal(second.status, 2);
  assert.equal(second.out, '');
  assert.equal(second.err, `mv-host: a host already runs for this folder: its control socket ${place.path} answers`);
  assert.equal((await run(t, BIN, ['status', folder], env)).status, 0);
});

test('a host that is told to stop while it is still starting exits with 0, and status waits for one that starts', async (t) => {
  const { folder, env, place, words } = await world(t);
  const host = start(t, FAKE_HOST, words(), { ...env, FAKE_HOST: 'never' });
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
  const host = start(t, FAKE_HOST, words(), { ...env, FAKE_HOST: 'slow' });
  // The socket is there a moment before the signals are listened for, so the start itself is waited for.
  await until(() => host.err.some((line) => line.startsWith('options ')));
  host.child.kill('SIGTERM');
  const ended = await host.ended;
  assert.equal(ended.status, 0, ended.err);
  assert.equal(ended.out, '');
  assert.ok(host.err.includes('stopped'), 'the host that started was left running');
  assert.equal(await exists(place.path), false);
});

test('a terminal that is closed stops the host as a terminate signal does', async (t) => {
  const { env, place, words } = await world(t);
  const host = start(t, FAKE_HOST, words('--json'), env);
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
  await refused(words('--rtc-bind', '0.0.0.0'), env, /^mv-host: --rtc-bind: 0\.0\.0\.0 is every interface at once, and a host binds one address\nmv-host: see mv-host --help$/);
  await refused(words('--rtc-bind', '::'), env, /is every interface at once/);
  await refused(words('--rtc-bind', ''), env, /--rtc-bind must not be empty/);
  await refused(words('--rtc-bind', '192.0.2.7'), env, /is not an address of one of this machine's interfaces/);
  // Without --node the world file names the nodes, and the repository's own may name none.
  const worldFile = join(top, 'world.json');
  await writeFile(worldFile, '{ "nodes": [] }');
  await refused(['run', folder, '--world', worldFile], env, new RegExp(`^mv-host: the world file ${worldFile} lists no node, so there is nobody to ask for ground: write the world's nodes into it, name another file with --world <file>, or give each node with --node <id>@<ws url>$`));
  await refused(['run', folder, '--world', join(top, 'absent.json')], env, /^mv-host: the world file .*absent\.json cannot be read \(ENOENT\)$/);
  await refused(words('--corner', '1,1'), env, /--corner is given twice/);
  // A host cannot be started without its check, and the flags that once chose one are gone.
  await refused(words('--no-check'), env, /^mv-host: unknown argument --no-check/);
  await refused(words('--check', '/bin/true'), env, /^mv-host: unknown argument --check/);

  // The box is the corner and block.json's size: it is held to its cell, and the host stands in it.
  const at = (corner, ...rest) => ['run', folder, '--node', NODE, '--corner', corner, '--key', key, ...rest];
  await refused(at('56,2'), env, /^mv-host: --corner: a block must stay 2 m inside one cell of 64 m, and along x this one would run from 56 to 66 m of its cell \(the corner is at 56, and block\.json makes it 10 m long there\)$/);
  await refused(at('2,1'), env, /along z this one would run from 1 to 11 m of its cell/);
  await refused(at('2,2', '--at', '13,7'), env, /^mv-host: --at: a host stands in its own block, and 13,7 is not in its box, which runs from 2,2 to 12,12$/);
  // A folder that does not say how large its block is cannot be claimed any ground for.
  const empty = join(top, 'empty');
  await mkdir(empty);
  await refused(['run', empty, '--node', NODE, '--corner', '2,2', '--key', key], env, new RegExp(`^mv-host: ${empty} cannot be hosted, because the size of its block is not known:\n  block\\.json: there is no such file in the folder$`));
  await writeFile(join(empty, 'block.json'), '{"size":[10,65,10],"lights":2}');
  await refused(['run', empty, '--node', NODE, '--corner', '2,2', '--key', key], env, /is not known:\n  block\.json: "lights" is not a member a block\.json has, which are "size", "main" and "files"\n  block\.json: "size" must be \[x, y, z\] in whole metres, each at least 1, x and z at most 60 and y at most 64, and is \[10,65,10\]$/);

  await refused(words(), { HOME: top }, /^mv-host: XDG_RUNTIME_DIR is not set/);
  await refused(['run', join(top, 'absent'), '--node', NODE, '--corner', '2,2', '--key', key], env, /absent is not a folder$/);

  // None of these made a key file or a socket.
  assert.equal(await exists(key), false);
  assert.equal(await exists(join(runtime, 'mv-host')), false);

  await mkdir(join(top, 'cfg'));
  await writeFile(key, `root ${'ab'.repeat(32)}\ndevice ${'cd'.repeat(32)}\n`, { mode: 0o644 });
  await chmod(key, 0o644);
  await refused(words(), env, /^mv-host: the key file .* can be read or written by others \(mode 0644\)/);
  for (const script of [BIN, FAKE_HOST]) {
    const ended = await run(t, script, words(), env);
    assert.ok(!said(ended).includes('ab'.repeat(32)) && !said(ended).includes('cd'.repeat(32)), 'a seed was printed');
  }
});

test('mv-host --help prints the usage and exits with 0, and a call that is refused points to it', async (t) => {
  const help = await run(t, BIN, ['--help']);
  assert.equal(help.status, 0);
  assert.match(help.out, /^mv-host: a block's host\./);
  for (const command of ['run', 'validate', '--api', 'reload', 'logs', 'status', 'key']) {
    assert.ok(help.out.includes(`mv-host ${command}`));
  }
  // What a host cannot do without is said where a person looks first.
  assert.match(help.out, /where the system shows a process under \/proc, which is Linux: anywhere else no program is\nrun, so no folder passes its check and the host serves nothing\./);
  // And that a program runs at the host, how to switch that off, and whose words its lines are.
  assert.match(help.out, /--no-host-half {11}Run no host half of the program/);
  assert.match(help.out, /printed as program-log events: its words, not the host's\./);
  assert.equal(help.err, '');
  const none = await run(t, BIN, []);
  assert.deepEqual([none.status, none.out, none.err], [2, '', 'mv-host: no command was given\nmv-host: see mv-host --help']);
  const unknown = await run(t, BIN, ['serve']);
  assert.deepEqual([unknown.status, unknown.err], [2, 'mv-host: unknown command serve\nmv-host: see mv-host --help']);
});

test('mv-host --api prints the contract a program is written against, as its one file holds it', async (t) => {
  const printed = await run(t, BIN, ['--api']);
  assert.deepEqual([printed.status, printed.err], [0, '']);
  const contract = await readFile(new URL('../../../engine/program.d.ts', import.meta.url), 'utf8');
  assert.equal(printed.out, contract.trimEnd());
  assert.match(printed.out, /^\/\*\*\n \* THE CONTRACT between a block's program and the world that runs it\./);
  const extra = await run(t, BIN, ['--api', 'x']);
  assert.deepEqual([extra.status, extra.out], [2, '']);
});
