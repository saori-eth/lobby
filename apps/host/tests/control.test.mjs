// The control socket, between two processes: a server in a child, and this process or the commands
// `mv-host status`, `reload` and `logs` as its callers.

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { chmod, lstat, mkdir, readFile, realpath, stat, symlink, writeFile } from 'node:fs/promises';
import { createConnection, createServer } from 'node:net';
import { basename, join } from 'node:path';
import { test } from 'node:test';

import { ask, controlPlace, serveControl } from '../src/control.ts';
import { Refusal } from '../src/errors.ts';
import { STATUS } from './fixtures/control-server.mjs';
import { BIN, CONTROL_SERVER, run, start, tempDir, until } from './helpers.mjs';

/** Holds a process just before it removes a file: see the file. */
const HOLD_UNLINK = new URL('./fixtures/hold-unlink.mjs', import.meta.url).href;

const mode = async (path) => ((await lstat(path)).mode & 0o777).toString(8);
const exists = (path) => lstat(path).then(() => true, () => false);

/** A runtime folder, a block folder and the place of the control socket of the block folder's host. */
async function places(t) {
  const top = await tempDir(t);
  const [runtime, folder] = [join(top, 'run'), join(top, 'my block')];
  await mkdir(runtime, { mode: 0o700 });
  await mkdir(folder);
  const env = { XDG_RUNTIME_DIR: runtime };
  return { top, runtime, folder, env, place: await controlPlace(folder, env) };
}

/** A control server in a child process, once it serves. */
async function server(t, place, env = {}) {
  const child = start(t, CONTROL_SERVER, [place.path, ...(place.folder === undefined ? [] : [place.folder])], env);
  await child.line((line) => line === `listening ${place.path}`);
  return child;
}

/** Sends lines over one connection and gives the lines that come back, one for each. */
function converse(path, lines) {
  return new Promise((resolve, reject) => {
    const socket = createConnection({ path });
    let unread = '';
    socket.setEncoding('utf8');
    socket.on('connect', () => socket.write(lines.map((line) => `${line}\n`).join('')));
    socket.on('data', (chunk) => {
      unread += chunk;
      const answers = unread.split('\n').slice(0, -1);
      if (answers.length < lines.length) return;
      socket.destroy();
      resolve(answers.map((answer) => JSON.parse(answer)));
    });
    socket.on('error', reject);
    socket.on('close', () => reject(new Error(`the connection closed after ${unread}`)));
  });
}

async function refused(promise, status, says) {
  await assert.rejects(promise, (error) => {
    assert.ok(error instanceof Refusal, String(error));
    assert.equal(error.status, status);
    assert.match(error.message, says);
    return true;
  });
}

test('the socket of a folder is in XDG_RUNTIME_DIR, named by the hash of the folder\'s real path', async (t) => {
  const { top, runtime, folder, env, place } = await places(t);
  const name = createHash('sha256').update(await realpath(folder)).digest('hex').slice(0, 16);
  assert.deepEqual(place, { path: join(runtime, 'mv-host', `${name}.sock`), folder: join(runtime, 'mv-host') });
  assert.match(name, /^[0-9a-f]{16}$/);

  // However the folder is written, it is the same host; another folder is another.
  await symlink(folder, join(top, 'link'));
  assert.deepEqual(await controlPlace(join(top, 'link'), env), place);
  assert.deepEqual(await controlPlace(`${folder}/../my block/.`, env), place);
  await mkdir(join(top, 'other'));
  assert.notEqual((await controlPlace(join(top, 'other'), env)).path, place.path);
  // Finding the place makes nothing.
  assert.equal(await exists(join(runtime, 'mv-host')), false);
});

test('without XDG_RUNTIME_DIR there is no place, and what is no folder has no host', async (t) => {
  const { top, folder, env } = await places(t);
  const unset = /^XDG_RUNTIME_DIR is not set, and the control socket is not put where others could reach it: set it, or give --control <path>$/;
  await refused(controlPlace(folder, {}), 2, unset);
  await refused(controlPlace(folder, { XDG_RUNTIME_DIR: '' }), 2, unset);
  await refused(controlPlace(folder, { XDG_RUNTIME_DIR: 'relative/run' }), 2, unset);
  await refused(controlPlace(join(top, 'absent'), env), 2, /absent is not a folder$/);
  await writeFile(join(top, 'file'), '');
  await refused(controlPlace(join(top, 'file'), env), 2, /file is not a folder$/);
});

test('a server in another process answers status, reload and logs, one line for one line', async (t) => {
  const { runtime, place } = await places(t);
  await server(t, place);
  assert.equal(await mode(join(runtime, 'mv-host')), '700');
  assert.equal(await mode(place.path), '600');
  assert.ok((await lstat(place.path)).isSocket());

  assert.deepEqual(await ask(place.path, { cmd: 'status' }), STATUS);
  const events = [
    { t: 1000, event: 'node-ready', node: 'ab'.repeat(32) },
    { t: 2000, event: 'block-live' },
    { t: 3000, event: 'visitor-joined', peer: 'cd'.repeat(32) },
  ];
  assert.deepEqual(await ask(place.path, { cmd: 'logs' }), { events, next: 3 });
  assert.deepEqual(await ask(place.path, { cmd: 'logs', n: 1 }), { events: events.slice(2), next: 3 });
  assert.deepEqual(await ask(place.path, { cmd: 'logs', after: 1 }), { events: events.slice(1), next: 3 });
  assert.deepEqual(await ask(place.path, { cmd: 'logs', after: 3 }), { events: [], next: 3 });

  assert.deepEqual(await ask(place.path, { cmd: 'reload' }), { ok: true, manifest: '44'.repeat(32), changed: true });
  assert.deepEqual(await ask(place.path, { cmd: 'reload' }), { ok: true, manifest: '44'.repeat(32), changed: false });
  const later = await ask(place.path, { cmd: 'logs', after: 3 });
  assert.equal(later.next, 5);
  assert.deepEqual(later.events.map(({ t, ...rest }) => rest), Array(2).fill({ event: 'scene-loaded', manifest: '44'.repeat(32), files: 5, outside: { drawn: false } }));

  // The members of each answer, in the order they are written.
  const [status, reload, logs] = await converse(place.path, ['{"cmd":"status"}', '{"cmd":"reload"}', '{"cmd":"logs","n":0}']);
  assert.deepEqual(Object.keys(status), ['key', 'identity', 'nodes', 'block', 'scene', 'files', 'outside', 'folderErrors', 'visitors', 'serving', 'links', 'program', 'counters']);
  assert.deepEqual(Object.keys(status.block), ['box', 'maxVisitors', 'live']);
  assert.deepEqual(Object.keys(status.counters), ['sceneLoads', 'sceneLoadFailures', 'scenesSent', 'blobBytesSent', 'blobBytesReceived', 'blobSendsRefused']);
  assert.deepEqual(Object.keys(reload), ['ok', 'manifest', 'changed']);
  assert.deepEqual(logs, { events: [], next: 6 });
});

test('a request that cannot be answered gets an error and the connection goes on', async (t) => {
  const { place } = await places(t);
  await server(t, place);
  const object = { error: 'a request is one JSON object on one line' };
  const unknown = { error: 'unknown command: "cmd" is "status", "reload" or "logs"' };
  assert.deepEqual(
    await converse(place.path, [
      'status', '{"cmd":', '[]', '"status"', 'null', '{}', '{"cmd":"stop"}', '{"cmd":["status"]}',
      '{"cmd":"logs","n":-1}', '{"cmd":"logs","after":1.5}', '{"cmd":"logs","n":"2"}', '{"cmd":"logs","n":1}',
    ]),
    [
      object, object, object, object, object, unknown, unknown, unknown,
      { error: '"n" must be a whole number, 0 or more' }, { error: '"after" must be a whole number, 0 or more' },
      { error: '"n" must be a whole number, 0 or more' },
      { events: [{ t: 3000, event: 'visitor-joined', peer: 'cd'.repeat(32) }], next: 3 },
    ],
  );
  // A request that is too long is not read as one, and the next one on the connection is answered.
  const tooLong = { error: 'a request is at most 64 KiB long' };
  const long = `{"cmd":"status","pad":"${'x'.repeat(70 * 1024)}"}`;
  assert.deepEqual(await converse(place.path, [long, '{"cmd":"logs","n":0}']), [tooLong, { events: [], next: 3 }]);
  // A caller that never ends its line is told so and hung up on.
  const endless = await new Promise((resolve, reject) => {
    const socket = createConnection({ path: place.path });
    let said = '';
    socket.setEncoding('utf8');
    socket.on('connect', () => socket.write('x'.repeat(70 * 1024)));
    socket.on('data', (chunk) => void (said += chunk));
    socket.on('error', reject);
    socket.on('close', () => resolve(said));
  });
  assert.equal(endless, `${JSON.stringify(tooLong)}\n`);
  assert.deepEqual(await ask(place.path, { cmd: 'status' }), STATUS);
});

test('a second server for the same folder is refused while the first one answers', async (t) => {
  const { place } = await places(t);
  await server(t, place);
  const second = await run(t, CONTROL_SERVER, [place.path, place.folder]);
  assert.equal(second.status, 2);
  assert.equal(second.err, `a host already runs for this folder: its control socket ${place.path} answers`);
  assert.equal(second.out, '');
  // The first is untouched.
  assert.deepEqual(await ask(place.path, { cmd: 'status' }), STATUS);
  await refused(serveControl(place, {}), 2, /^a host already runs for this folder/);
});

test('the socket a dead server left behind is replaced, and one that was closed is gone', async (t) => {
  const { place } = await places(t);
  const first = await server(t, place);
  first.child.kill('SIGKILL');
  await first.ended;
  assert.equal(await exists(place.path), true, 'a killed server leaves its socket');
  await refused(ask(place.path, { cmd: 'status' }), 3, /^no host runs for this folder/);

  const second = await server(t, place);
  assert.deepEqual(await ask(place.path, { cmd: 'status' }), STATUS);
  assert.equal(await mode(place.path), '600');
  second.child.kill('SIGTERM');
  assert.equal((await second.ended).status, 0);
  assert.equal(await exists(place.path), false, 'a server that closed left its socket');
  await refused(ask(place.path, { cmd: 'status' }), 3, /^no host runs for this folder \(nothing answers at /);
});

test('of two servers that find the same dead socket at once, exactly one runs, and the other is refused', async (t) => {
  const { top, place } = await places(t);
  const dead = await server(t, place);
  dead.child.kill('SIGKILL');
  await dead.ended;

  // The first has found that nobody answers, and is held just before it removes the socket, until `go` is there.
  const go = join(top, 'go');
  const env = { NODE_OPTIONS: `--import=${HOLD_UNLINK}`, HOLD_UNLINK: go };
  const first = start(t, CONTROL_SERVER, [place.path, place.folder], env);
  await first.line((line) => line === 'holding');
  const second = start(t, CONTROL_SERVER, [place.path, place.folder]);
  // The second has the time to find the dead socket too, and to take its place if nothing stops it.
  await new Promise((resolve) => setTimeout(resolve, 500));
  await writeFile(go, '');
  await first.line((line) => line === `listening ${place.path}`);
  const ended = await Promise.race([second.ended, new Promise((resolve) => setTimeout(resolve, 3000, 'both run'))]);
  assert.notEqual(ended, 'both run');
  assert.equal(ended.status, 2);
  assert.equal(ended.out, '');
  assert.equal(ended.err, `a host already runs for this folder: its control socket ${place.path} answers`);
  assert.deepEqual(await ask(place.path, { cmd: 'status' }), STATUS);
});

test('a server whose turn somebody else keeps starts all the same, late', async (t) => {
  const { place } = await places(t);
  const name = createHash('sha256').update(join(await realpath(place.folder).catch(() => place.folder), basename(place.path))).digest('hex');
  const squatter = createServer().listen(`\0mv-host-turn-${name}`);
  t.after(() => squatter.close());
  await new Promise((resolve) => squatter.once('listening', resolve));
  const started = Date.now();
  const control = await serveControl(place, { status: async () => STATUS });
  t.after(() => control.close());
  assert.ok(Date.now() - started >= 4_900, 'it did not wait for its turn');
  assert.deepEqual(await ask(place.path, { cmd: 'status' }), STATUS);
});

test('what is in the way and is no socket is not replaced', async (t) => {
  const { place } = await places(t);
  await mkdir(place.folder, { mode: 0o700 });
  await writeFile(place.path, 'a file of somebody');
  await refused(serveControl(place, {}), 2, /is in the way of the control socket and is not a socket$/);
  assert.equal(await readFile(place.path, 'utf8'), 'a file of somebody');
  const child = await run(t, CONTROL_SERVER, [place.path, place.folder]);
  assert.equal(child.status, 2);
});

test('the folder for the sockets is held at 0700, and is not taken if it is a link', async (t) => {
  const { top, runtime, place } = await places(t);
  await mkdir(place.folder, { mode: 0o755 });
  await chmod(place.folder, 0o755);
  const control = await serveControl(place, { status: async () => STATUS });
  assert.equal(await mode(place.folder), '700');
  assert.equal(await mode(place.path), '600');
  assert.deepEqual(await ask(place.path, { cmd: 'status' }), STATUS);
  await control.close();
  assert.equal(await exists(place.path), false);
  await control.close();

  const other = join(top, 'run2');
  await mkdir(other);
  await mkdir(join(top, 'elsewhere'));
  await symlink(join(top, 'elsewhere'), join(other, 'mv-host'));
  await refused(
    serveControl({ path: join(other, 'mv-host', 'x.sock'), folder: join(other, 'mv-host') }, {}),
    2,
    /is not a folder of this user's, so the control socket is not put there$/,
  );
  // A runtime folder that is not there is not made.
  await refused(
    serveControl({ path: join(top, 'absent', 'mv-host', 'x.sock'), folder: join(top, 'absent', 'mv-host') }, {}),
    2,
    /cannot be made \(ENOENT\)$/,
  );
  assert.equal((await stat(runtime)).isDirectory(), true);
});

test('a socket at a path the caller chose is made at 0600 in a folder that is left as it is', async (t) => {
  const { top } = await places(t);
  await mkdir(join(top, 'mine'), { mode: 0o755 });
  await chmod(join(top, 'mine'), 0o755);
  const path = join(top, 'mine', 'c.sock');
  const control = await serveControl({ path, folder: undefined }, { status: async () => STATUS });
  assert.equal(await mode(path), '600');
  assert.equal(await mode(join(top, 'mine')), '755');
  assert.equal(control.path, path);
  control.closeNow();
  assert.equal(await exists(path), false);
  await refused(
    serveControl({ path: join(top, 'x'.repeat(120)), folder: undefined }, {}),
    2,
    /is longer than the 107 bytes a socket's path may have: give a shorter one with --control <path>$/,
  );
});

test('a caller is told when the host goes away or does not answer in time', async (t) => {
  const { top } = await places(t);
  const path = join(top, 'slow.sock');
  let control;
  const stuck = new Promise(() => {});
  control = await serveControl({ path, folder: undefined }, { status: () => stuck, reload: () => stuck });
  await assert.rejects(ask(path, { cmd: 'status' }, 200), { message: 'the host did not answer within 0.2 s' });
  const asked = ask(path, { cmd: 'reload' });
  const told = refused(asked, 3, /^the host went away before it answered$/);
  await new Promise((resolve) => setTimeout(resolve, 100));
  await control.close();
  await told;
});

test('mv-host status prints what the host answers, as JSON or as text', async (t) => {
  const { folder, env, place } = await places(t);
  await server(t, place);
  const json = await run(t, BIN, ['status', folder, '--json'], env);
  assert.equal(json.status, 0, json.err);
  assert.equal(json.out, JSON.stringify(STATUS));
  assert.equal(json.err, '');

  const text = await run(t, BIN, ['status', folder], env);
  assert.equal(text.status, 0, text.err);
  assert.equal(text.out, [
    `key        ${'11'.repeat(32)}`,
    `identity   ${'22'.repeat(32)}`,
    `node       ${'ab'.repeat(32)} ws://127.0.0.1:7700 ready`,
    `node       ${'ba'.repeat(32)} ws://127.0.0.1:7702 not ready: connected, and the node has not answered the sign-in yet (last lost: no answer to the sign-in within 15 s)`,
    `node       ${'bc'.repeat(32)} ws://127.0.0.1:7703 not ready: no connection, tries again in a moment`,
    'block      2,2,10,10,10, at most 16 visitors, live',
    `scene      ${'33'.repeat(32)}, 6 files`,
    'outside    961 vertices, 712 triangles, 14 ms',
    'visitors   2, serving 1',
    `visitor    ${'cd'.repeat(32)}`,
    `visitor    ${'ef'.repeat(32)}`,
    'links      3 open, 1 opening',
    'program    waiting, starts again in 5 s, epoch 4, 0 welcomed, 0 inside',
    'last end   epoch 4, time: a tick was not answered within 2000 ms\\u001b[2J',
    'messages   120 in, 3 refused, 96 events, 480 out, 1 unsent, 5 welcomes',
    'counters   sceneLoads 1, sceneLoadFailures 0, scenesSent 2, blobBytesSent 4096, blobBytesReceived 0, blobSendsRefused 0',
  ].join('\n'));

  // By the socket's path, with no folder and no XDG_RUNTIME_DIR.
  const byPath = await run(t, BIN, ['status', '--json', '--control', place.path]);
  assert.equal(byPath.out, JSON.stringify(STATUS));
});

test('mv-host reload prints the verdict and exits with 0 when the folder is in force', async (t) => {
  const { folder, env, place } = await places(t);
  await server(t, place);
  const first = await run(t, BIN, ['reload', folder], env);
  assert.deepEqual([first.status, first.out, first.err], [0, `loaded ${'44'.repeat(32)}`, '']);
  const second = await run(t, BIN, ['reload', '--control', place.path]);
  assert.deepEqual([second.status, second.out, second.err], [0, `unchanged ${'44'.repeat(32)}`, '']);
});

test('mv-host reload prints what is wrong and exits with 1 when the folder is not in force', async (t) => {
  const { folder, env, place } = await places(t);
  await server(t, place, { CONTROL_RELOAD: 'fail' });
  const ended = await run(t, BIN, ['reload', folder], env);
  assert.equal(ended.status, 1);
  assert.equal(ended.out, [
    'outside: FAILED while running (threw): parts/lamp.js:3:13: no',
    `not loaded, in force: ${'33'.repeat(32)}`,
  ].join('\n'));
  assert.equal(ended.err, '');
});

test('mv-host logs prints the last events as lines or as JSON, and -f goes on until it is stopped', async (t) => {
  const { folder, env, place } = await places(t);
  const host = await server(t, place);
  const lines = [
    `1970-01-01T00:00:01.000Z node-ready node=${'ab'.repeat(32)}`,
    '1970-01-01T00:00:02.000Z block-live',
    `1970-01-01T00:00:03.000Z visitor-joined peer=${'cd'.repeat(32)}`,
  ];
  const all = await run(t, BIN, ['logs', folder], env);
  assert.deepEqual([all.status, all.out, all.err], [0, lines.join('\n'), '']);
  const two = await run(t, BIN, ['logs', folder, '-n', '2'], env);
  assert.equal(two.out, lines.slice(1).join('\n'));
  const none = await run(t, BIN, ['logs', folder, '-n', '0'], env);
  assert.deepEqual([none.status, none.out], [0, '']);
  const json = await run(t, BIN, ['logs', '--control', place.path, '--json', '-n', '2']);
  assert.equal(json.out, `{"t":2000,"event":"block-live"}\n{"t":3000,"event":"visitor-joined","peer":"${'cd'.repeat(32)}"}`);

  // Following: the last event, and then each new one as it happens.
  const follower = start(t, BIN, ['logs', folder, '-f', '-n', '1', '--json'], env);
  await follower.line((line) => line.includes('visitor-joined'));
  await ask(place.path, { cmd: 'reload' });
  await follower.line((line) => line.includes('scene-loaded'));
  await ask(place.path, { cmd: 'reload' });
  await until(() => follower.out.length === 3);
  assert.deepEqual(follower.out.map((line) => JSON.parse(line).event), ['visitor-joined', 'scene-loaded', 'scene-loaded']);
  follower.child.kill('SIGTERM');
  assert.equal((await follower.ended).status, 0);

  // A follower whose host goes away has come to the end of the log.
  const left = start(t, BIN, ['logs', folder, '-f', '-n', '1'], env);
  await left.line((line) => line.includes('scene-loaded'));
  await ask(place.path, { cmd: 'reload' });
  await until(() => left.out.length === 2);
  host.child.kill('SIGTERM');
  assert.equal((await left.ended).status, 0);
});

test('status, reload and logs exit with 3 when no host runs for the folder, and with 2 when they cannot know', async (t) => {
  const { top, folder, env, place } = await places(t);
  for (const command of ['status', 'reload', 'logs']) {
    const none = await run(t, BIN, [command, folder], env);
    assert.equal(none.status, 3, none.err);
    assert.equal(none.out, '');
    assert.equal(none.err, `mv-host: no host runs for this folder (nothing answers at ${place.path})`);
    const byPath = await run(t, BIN, [command, '--control', join(top, 'none.sock')]);
    assert.equal(byPath.status, 3);

    const noRuntime = await run(t, BIN, [command, folder]);
    assert.equal(noRuntime.status, 2);
    assert.match(noRuntime.err, /^mv-host: XDG_RUNTIME_DIR is not set/);
    const noFolder = await run(t, BIN, [command, join(top, 'absent')], env);
    assert.equal(noFolder.status, 2);
    assert.match(noFolder.err, /absent is not a folder$/);
  }
  // Asking made nothing.
  assert.equal(await exists(place.folder), false);

  // A path no socket can have is refused as `run` refuses it, and is not tried.
  const long = join(top, 'x'.repeat(110), 'c.sock');
  for (const command of ['status', 'reload', 'logs']) {
    const tooLong = await run(t, BIN, [command, '--control', long]);
    assert.equal(tooLong.status, 2, tooLong.err);
    assert.equal(tooLong.err, `mv-host: the control socket's path ${long} is longer than the 107 bytes a socket's path may have: give a shorter one with --control <path>`);
  }
});
