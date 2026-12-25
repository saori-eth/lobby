// `mv-host run`, around the one function that runs the engine: what it hands to `startHost`, what it
// prints, how it stops and what it exits with. The host is `fixtures/fake-host.mjs`, which is the real
// command with a `startHost` that needs no engine; the last tests run the command as it is. What the
// command does with the engine behind it is in `run.test.mjs` and `host.test.mjs`.

import assert from 'node:assert/strict';
import { chmod, lstat, mkdir, readFile, rename, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';

import { PROGRAM_API } from '../../../packages/engine/extras/host/HostFolder.ts';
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
  await writeFile(join(folder, 'block.json'), JSON.stringify({ api: PROGRAM_API, size: [10, 10, 10] }));
  await writeFile(join(folder, 'main.js'), MAIN);
  const env = { XDG_RUNTIME_DIR: runtime, HOME: top };
  const place = await controlPlace(folder, env);
  /** The words of `run` for this folder, with `rest` after them. */
  const words = (...rest) => ['run', folder, '--node', NODE, '--corner', '12,12', '--key', key, ...rest];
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
    t: started.t, event: 'started', folder, key: KEY, identity: IDENTITY, box: [12, 12, 10, 10, 10], maxVisitors: 16,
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
    box: [12, 12, 10, 10, 10],
    at: [17, 17],
    maxVisitors: 16,
    rtc: { bind: '127.0.0.1' },
    // The certificates of the machine's address are beside the store.
    files: { how: 'auto', folder: join(top, '.local', 'share', 'metaverse', 'https') },
    hostHalf: true,
    // The host half's store is named by the identity, in the data folder of HOME, as XDG_DATA_HOME is not set.
    store: join(top, '.local', 'share', 'metaverse', `${IDENTITY.slice(0, 16)}.store`),
    label: folder,
    check: true,
    seeds: [32, 32],
  });
  plain.child.kill('SIGINT');
  assert.equal((await plain.ended).status, 0);
  // It is a line of text for a person when --json is not given.
  assert.match(plain.out[0], new RegExp(`^\\d{4}-\\d\\d-\\d\\dT\\d\\d:\\d\\d:\\d\\d\\.\\d{3}Z started folder="${folder}" key=${KEY} identity=${IDENTITY} box=\\[12,12,10,10,10\\] maxVisitors=16 control=\\S+\\.sock$`));
  assert.match(plain.out.at(-1), /Z stopping reason=signal signal=SIGINT$/);

  const other = `${'cd'.repeat(32)}@wss://node.example/ws`;
  const full = start(
    t,
    FAKE_HOST,
    words('--node', other, '--at', '13.5,14', '--max-visitors', '2', '--rtc-bind', '127.0.0.1:47711', '--upload', '512', '--files', 'off', '--no-host-half', '--control', join(top, 'c.sock')),
    { HOME: top },
  );
  await full.line((line) => line.includes('started'));
  assert.deepEqual(handed(full), {
    folder,
    nodes: [{ id: ID, url: 'ws://127.0.0.1:7700' }, { id: 'cd'.repeat(32), url: 'wss://node.example/ws' }],
    page: 'http://localhost:7701/',
    box: [12, 12, 10, 10, 10],
    at: [13.5, 14],
    maxVisitors: 2,
    rtc: { bind: '127.0.0.1', port: 47711 },
    files: { how: 'off', folder: join(top, '.local', 'share', 'metaverse', 'https') },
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
    release: '1.1',
    key: KEY,
    identity: IDENTITY,
    nodes: [{ id: ID, url: 'ws://127.0.0.1:7700', ready: true, state: 'ready', lastLost: null }],
    block: { box: [12, 12, 10, 10, 10], maxVisitors: 16, live: true },
    scene: null,
    files: 0,
    outside: null,
    folderErrors: [],
    notes: [],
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
  assert.ok(first.outside.compressedBytes > 0 && first.outside.compressedBytes <= 16384);
  assert.ok(first.outside.ms > 0);
  assert.deepEqual([{ ...first, outside: { ...first.outside, ms: 0 } }, second], [
    { event: 'scene-loaded', manifest: scene, files: 2, outside: { drawn: true, compressedBytes: first.outside.compressedBytes, vertices: 24, triangles: 12, ms: 0, reach: [4.5, 0, 4.5, 5.5, 1, 5.5] } },
    { event: 'folder-failed', lines: [link], inForce: scene },
  ]);
  // What `logs` prints is what `run` printed.
  assert.deepEqual(logs.out.split('\n'), host.out.slice(-2));
  const now = JSON.parse((await run(t, BIN, ['status', folder, '--json'], env)).out);
  // The outside is as the last check that passed found it, which was the reload that changed nothing: its time is its own.
  assert.deepEqual([now.scene, now.files, { ...now.outside, ms: 0 }, now.folderErrors], [scene, 2, { ...first.outside, ms: 0 }, [link]]);
  // And as text, for a person.
  const text = (await run(t, BIN, ['status', folder], env)).out.split('\n');
  assert.ok(text.includes(`scene      ${scene}, 2 files`), text.join('\n'));
  assert.ok(text.includes(`cache      Compressed exterior uses ${now.outside.compressedBytes} of 16384 bytes.`));
  assert.ok(text.includes(`outside    24 vertices, 12 triangles, ${Math.ceil(now.outside.ms)} ms`), text.join('\n'));
  assert.deepEqual(text.slice(-2), ['folder errors:', `  ${link}`]);
});

test('a status says in words which of its two nodes holds a block alone, and why the other does not', async (t) => {
  const { top, folder, env, words } = await world(t);
  const file = join(top, 'status.json');
  await writeFile(file, '{}');
  const host = start(t, FAKE_HOST, words(), { ...env, FAKE_STATUS: file });
  await host.line((line) => line.includes('block-live'));
  const [one, two] = ['ab', 'cd'].map((digits) => ({ id: digits.repeat(32), url: `wss://${digits}.example` }));
  const held = async (block, readyAtTwo = true) => {
    const nodes = [{ ...one, ready: false, state: 'waiting', lastLost: null }, { ...two, ready: readyAtTwo, state: readyAtTwo ? 'ready' : 'waiting', lastLost: null }];
    await writeFile(file, JSON.stringify({ nodes, block: { box: [12, 12, 10, 10, 10], maxVisitors: 16, live: true, ...block } }));
    return (await run(t, BIN, ['status', folder], env)).out.split('\n').filter((line) => line.startsWith('held by'));
  };
  const away = 'the host is not signed in there';
  const refuses = 'it has not granted it: another block may stand there, or it goes by another list of nodes or is of an older version';
  assert.deepEqual(await held({ firstMissing: null, secondMissing: null }), []);
  assert.deepEqual(await held({}), [], 'a host of another version says nothing of it');
  assert.deepEqual(await held({ firstMissing: one, secondMissing: null }), [`held by    the second node only: the first, ${one.id} ${one.url}, does not hold the claim (${away})`]);
  assert.deepEqual(await held({ firstMissing: null, secondMissing: two }), [`held by    the first node only: the second, ${two.id} ${two.url}, does not hold the claim (${refuses})`]);
  assert.deepEqual(await held({ firstMissing: null, secondMissing: two }, false), [`held by    the first node only: the second, ${two.id} ${two.url}, does not hold the claim (${away})`]);
  assert.deepEqual(await held({ firstMissing: one, secondMissing: two }), [
    `held by    a node of the list before only: the first, ${one.id} ${one.url}, does not hold the claim (${away}); the second, ${two.id} ${two.url}, does not hold the claim (${refuses})`,
  ]);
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
  assert.match(refused.out, /^outside: REFUSED after building \(mesh-outside\): shape 1 \(box\) is 2\.0000 m beyond the high face of the block's box along y/);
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

test('a host of a world with a page is told where its list is published and which nodes to reach elsewhere, and one given its nodes is not', async (t) => {
  const { top, folder, key, env, words } = await world(t);
  const worldFile = join(top, 'world.json');
  const listed = { id: ID, url: 'wss://node.example' };
  const start_ = async (page, ...rest) => {
    await writeFile(worldFile, JSON.stringify({ ...(page ? { page } : {}), nodes: [listed] }));
    const host = start(t, FAKE_HOST, rest.length ? rest : ['run', folder, '--world', worldFile, '--key', key, '--rtc-bind', '127.0.0.1'], env);
    await host.line((line) => line.includes('block-live'));
    host.child.kill('SIGTERM');
    await host.ended;
    const { nodes, page: said, follows, reach } = handed(host);
    return { nodes, page: said, follows, reach, err: host.err };
  };
  const { err: _, ...follows } = await start_('https://world.example');
  assert.deepEqual(follows, { nodes: [listed], page: 'https://world.example/', follows: { url: 'https://world.example/world.json' }, reach: undefined });
  assert.equal((await start_(undefined)).follows, undefined);
  assert.equal((await start_('https://world.example', ...words())).follows, undefined);

  const [near, nowhere] = [{ id: ID, url: 'ws://127.0.0.1:7700' }, { id: 'cd'.repeat(32), url: 'ws://127.0.0.1:1' }];
  // `auto` finds its way to where the node is reached, and not to a name that nobody has.
  const reach = await start_('https://world.example', 'run', folder, '--world', worldFile, '--key', key, '--rtc-bind', 'auto', ...[near, nowhere].flatMap(({ id, url }) => ['--reach', `${id}=${url}`]));
  assert.deepEqual([reach.nodes, reach.reach], [[listed], [near, nowhere]]);
  assert.deepEqual(reach.err.filter((line) => line.startsWith('mv-host: --')), [
    `mv-host: --reach: the node ${nowhere.id} is not on the list of nodes. Its address is used if it comes onto it`,
  ]);
});

test('a host of a world with areas is handed them, its corner keeps the rules of its area, and a file that breaks a rule of areas is refused', async (t) => {
  const { top, folder, key, env } = await world(t);
  const worldFile = join(top, 'world.json');
  const other = { id: 'cd'.repeat(32), url: 'ws://127.0.0.1:7700' };
  const area = { name: 'harbour', districts: [2, 0, 5, 3], nodes: [other.id], rules: { margin: 20 } };
  await writeFile(worldFile, JSON.stringify({ nodes: [{ id: ID, url: 'ws://127.0.0.1:7700' }, other], areas: [area] }));
  const words = (corner) => ['run', folder, '--world', worldFile, '--key', key, '--corner', corner];
  const host = start(t, FAKE_HOST, words('532,20'), env);
  await host.line((line) => line.includes('block-live'));
  host.child.kill('SIGTERM');
  await host.ended;
  const given = handed(host);
  assert.deepEqual(given.areas, [{ ...area, rules: { margin: 20, gap: 10, maxSide: 216 } }]);
  assert.deepEqual(given.box, [532, 20, 10, 10, 10]);
  // 12 m inside a district of the harbour is too near its avenue there.
  const near = await run(t, FAKE_HOST, words('524,20'), env);
  assert.equal(near.status, 2, said(near));
  assert.match(near.err, /^mv-host: --corner: a block must stay 20 m inside one district of 256 m in the area harbour, and along x this one would run from 12 to 22 m/);
  // Areas that break a rule refuse the whole file, before anything is started.
  await writeFile(worldFile, JSON.stringify({ nodes: [{ id: ID, url: 'ws://127.0.0.1:7700' }, other], areas: [{ ...area, districts: [-1, 0, 5, 3] }] }));
  const broken = await run(t, FAKE_HOST, words('532,20'), env);
  assert.equal(broken.status, 2, said(broken));
  assert.match(broken.err, new RegExp(`^mv-host: the world file ${worldFile}: harbour: the four districts around the start of the world are in no area`));
  assert.ok(!broken.err.includes('options '), 'the host was started');
  await writeFile(worldFile, JSON.stringify({ nodes: [{ id: ID, url: 'ws://127.0.0.1:7700' }], areas: [{ ...area, size: 2 }] }));
  const shape = await run(t, FAKE_HOST, words('532,20'), env);
  assert.equal(shape.status, 2, said(shape));
  assert.match(shape.err, /^mv-host: the world file .*, area 1 has "size", which an area does not have/);
});

test('--rtc-bind auto goes by the next node of the list if the name of the first leads nowhere any more', async (t) => {
  const { top, folder, key, env } = await world(t);
  const worldFile = join(top, 'world.json');
  await writeFile(worldFile, JSON.stringify({ nodes: [{ id: ID, url: 'wss://gone.invalid' }, { id: 'cd'.repeat(32), url: 'ws://127.0.0.1:7700' }] }));
  const host = start(t, FAKE_HOST, ['run', folder, '--world', worldFile, '--key', key, '--rtc-bind', 'auto'], env);
  await host.line((line) => line.includes('block-live'));
  assert.equal(handed(host).rtc.bind, '127.0.0.1');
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

  // The box is the corner and block.json's size: it is held to its district, and the host stands in it.
  const at = (corner, ...rest) => ['run', folder, '--node', NODE, '--corner', corner, '--key', key, ...rest];
  await refused(at('240,12'), env, /^mv-host: --corner: a block must stay 12 m inside one district of 256 m, and along x this one would run from 240 to 250 m of its district \(the corner is at 240, and block\.json makes it 10 m long there\)$/);
  await refused(at('12,11'), env, /along z this one would run from 11 to 21 m of its district/);
  await refused(at('12,12', '--at', '23,17'), env, /^mv-host: --at: a host stands in its own block, and 23,17 is not in its box, which runs from 12,12 to 22,22$/);
  // A folder that does not say how large its block is cannot be claimed any ground for.
  const empty = join(top, 'empty');
  await mkdir(empty);
  await refused(['run', empty, '--node', NODE, '--corner', '12,12', '--key', key], env, new RegExp(`^mv-host: ${empty} cannot be hosted, because the size of its block is not known:\n  block\\.json: there is no such file in the folder$`));
  await writeFile(join(empty, 'block.json'), JSON.stringify({ api: PROGRAM_API, size: [10, 101, 10], lights: 2 }));
  await refused(['run', empty, '--node', NODE, '--corner', '12,12', '--key', key], env, /is not known:\n  block\.json: "lights" is not a member a block\.json has, which are "size", "main", "files", "api" and "sleeps"\n  block\.json: "size" must be \[x, y, z\] in whole metres, each at least 1, x and z at most 232, and y at most 64 or 10 times the longer of x and z, whichever is more, up to 500, and is \[10,101,10\]$/);

  await refused(words(), { HOME: top }, /^mv-host: XDG_RUNTIME_DIR is not set/);
  await refused(['run', join(top, 'absent'), '--node', NODE, '--corner', '12,12', '--key', key], env, /absent is not a folder$/);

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

test('the host half\'s store is where --store or XDG_DATA_HOME says, and one that cannot be read stops the start with 2', async (t) => {
  const { top, env, words } = await world(t);
  const storeOf = async (args, environment) => {
    const host = start(t, FAKE_HOST, args, environment);
    await host.line((line) => line.includes('block-live'));
    const { store } = handed(host);
    host.child.kill('SIGTERM');
    assert.equal((await host.ended).status, 0);
    return store;
  };
  const data = join(top, 'data');
  assert.equal(await storeOf(words(), { ...env, XDG_DATA_HOME: data }), join(data, 'metaverse', `${IDENTITY.slice(0, 16)}.store`));
  assert.ok(await exists(join(data, 'metaverse', `${IDENTITY.slice(0, 16)}.store`)), 'the store was not made');
  assert.equal(await storeOf(words('--store', join(top, 'kept.store')), env), join(top, 'kept.store'));
  // A host that runs no host half keeps nothing.
  assert.equal(await storeOf(words('--no-host-half', '--store', join(top, 'none.store')), env), undefined);
  assert.equal(await exists(join(top, 'none.store')), false);

  const broken = join(top, 'broken.store');
  await writeFile(broken, 'this is no database, and a host that started empty would write over it '.repeat(20));
  const ended = await run(t, FAKE_HOST, words('--store', broken), env);
  assert.equal(ended.status, 2, said(ended));
  assert.equal(ended.out, '');
  assert.match(ended.err, new RegExp(`^mv-host: the store ${broken} cannot be used: file is not a database$`, 'm'));
  assert.ok(!ended.err.includes('options '), 'the host was started');
  assert.match(await readFile(broken, 'utf8'), /^this is no database/);
});

test('the host half\'s secrets are read from --secrets when it runs, and a file that is not in order stops the start with 2, saying no value', async (t) => {
  const { top, env, words } = await world(t);
  const value = 'sk-proj-never-printed-0123';
  const file = join(top, 'secrets.json');
  await writeFile(file, JSON.stringify({ OPENAI_KEY: { site: 'api.openai.com', value } }), { mode: 0o600 });
  const handedWith = async (args) => {
    const host = start(t, FAKE_HOST, args, env);
    await host.line((line) => line.includes('block-live'));
    host.child.kill('SIGTERM');
    const ended = await host.ended;
    assert.equal(ended.status, 0);
    assert.ok(!said(ended).includes(value), 'a value was printed');
    return { handed: handed(host), err: host.err };
  };
  const plain = await handedWith(words('--secrets', file));
  assert.deepEqual(plain.handed.secrets, [['OPENAI_KEY', 'api.openai.com']]);
  assert.ok(!plain.err.some((line) => line.includes('secrets file')), plain.err.join('\n'));
  assert.equal((await handedWith(words())).handed.secrets, undefined);
  // A host that runs no host half reads no secrets, and so is not stopped by a file that is none.
  assert.equal((await handedWith(words('--no-host-half', '--secrets', join(top, 'none.json')))).handed.secrets, undefined);
  // A file that others may read is used, and warned of.
  await chmod(file, 0o644);
  const open = await handedWith(words('--secrets', file));
  assert.deepEqual(open.handed.secrets, [['OPENAI_KEY', 'api.openai.com']]);
  assert.ok(open.err.includes(`mv-host: the secrets file ${file} can be read by others than its owner (mode 0644): chmod 600 it`), open.err.join('\n'));

  for (const [text, says] of [
    [JSON.stringify({ OPENAI_KEY: { site: 'api.openai.com', value: `${value}\n` } }), `the secrets file ${file} has a secret OPENAI_KEY whose value is not text on one line`],
    [`{"OPENAI_KEY": "${value}`, `the secrets file ${file} is not JSON`],
  ]) {
    await writeFile(file, text);
    const ended = await run(t, FAKE_HOST, words('--secrets', file), env);
    assert.equal(ended.status, 2, said(ended));
    assert.ok(ended.err.includes(`mv-host: ${says}`), ended.err);
    assert.ok(!said(ended).includes(value), 'a value was printed');
    assert.ok(!ended.err.includes('options '), 'the host was started');
  }
  const missing = await run(t, FAKE_HOST, words('--secrets', join(top, 'none.json')), env);
  assert.equal(missing.status, 2);
  assert.match(missing.err, /^mv-host: the secrets file .*none\.json cannot be read \(ENOENT\)$/m);
});

test('a status says which sites the host half asked of the web, when it asked any', async (t) => {
  const { top, folder, env, words } = await world(t);
  const file = join(top, 'status.json');
  const program = {
    state: 'running', epoch: 1, lastEnd: null, retryMs: null, welcomed: 0, inside: 0,
    counters: { framesIn: 0, framesRefused: 0, events: 0, framesOut: 0, framesUnsent: 0, welcomes: 0 },
  };
  await writeFile(file, JSON.stringify({ program: { ...program, fetched: [] } }));
  const host = start(t, FAKE_HOST, words(), { ...env, FAKE_STATUS: file });
  await host.line((line) => line.includes('block-live'));
  const lines = async () => (await run(t, BIN, ['status', folder], env)).out.split('\n');
  const none = await lines();
  assert.ok(none.some((line) => line.startsWith('program    running')), none.join('\n'));
  assert.ok(!none.some((line) => line.startsWith('fetched')), none.join('\n'));
  // A host of an older version says nothing of it.
  await writeFile(file, JSON.stringify({ program }));
  assert.ok(!(await lines()).some((line) => line.startsWith('fetched')));
  // One that sleeps says so, and a host that was given limits how much of them is used.
  await writeFile(file, JSON.stringify({
    program: { ...program, state: 'asleep' },
    limits: { storage: { used: 1536 * 1024, most: 64 * 1024 * 1024 }, traffic: { sent: 4096 * 1024 * 1024, most: 4096 * 1024 * 1024, spent: true, until: Date.parse('2026-12-25T00:00:00Z') } },
  }));
  const limited = (await lines()).filter((line) => /^(program|storage|traffic) /.test(line));
  assert.deepEqual(limited, ['program    asleep until somebody comes, epoch 1, 0 welcomed, 0 inside', 'storage    1.5 MiB of 64.0 MiB', 'traffic    4096.0 MiB of 4096.0 MiB today, so nobody can come in before 2026-12-25T00:00:00.000Z']);
  await writeFile(file, JSON.stringify({
    program: { ...program, fetched: [{ site: 'api.openai.com', requests: 12, failed: 1 }, { site: 'example.com', requests: 3, failed: 0 }, { site: 'bad\u001b[2J.example', requests: 1, failed: 1 }] },
  }));
  const some = await lines();
  const at = some.findIndex((line) => line.startsWith('program    running'));
  assert.equal(some[at + 1], 'fetched    api.openai.com 12 (1 failed), example.com 3, bad\\u001b[2J.example 1 (1 failed)', some.join('\n'));
});

test('mv-host --help prints the usage and exits with 0, and a call that is refused points to it', async (t) => {
  const help = await run(t, BIN, ['--help']);
  assert.equal(help.status, 0);
  assert.match(help.out, /^mv-host: a block's host\./);
  for (const command of ['run', 'serve', 'validate', '--api', 'reload', 'logs', 'status', 'key']) {
    assert.ok(help.out.includes(`mv-host ${command}`));
  }
  // What a host cannot do without is said where a person looks first.
  assert.match(help.out, /reads process memory on Linux, macOS and Windows/);
  assert.match(help.out, /watch memory, it refuses to run the program/);
  // And that a program runs at the host, how to switch that off, and whose words its lines are.
  assert.match(help.out, /--no-host-half {11}Run no host half of the program/);
  assert.match(help.out, /printed as program-log events: its words, not the host's\./);
  assert.equal(help.err, '');
  const none = await run(t, BIN, []);
  assert.deepEqual([none.status, none.out, none.err], [2, '', 'mv-host: no command was given\nmv-host: see mv-host --help']);
  const unknown = await run(t, BIN, ['host']);
  assert.deepEqual([unknown.status, unknown.err], [2, 'mv-host: unknown command host\nmv-host: see mv-host --help']);
});

test('mv-host --api prints the contract a program is written against, as its one file holds it', async (t) => {
  const printed = await run(t, BIN, ['--api']);
  assert.deepEqual([printed.status, printed.err], [0, '']);
  const contract = await readFile(new URL('../../../packages/engine/program.d.ts', import.meta.url), 'utf8');
  assert.equal(printed.out, contract.trimEnd());
  assert.match(printed.out, /^\/\*\*\n \* THE CONTRACT between a block's program and the world that runs it\./);
  const extra = await run(t, BIN, ['--api', 'x']);
  assert.deepEqual([extra.status, extra.out], [2, '']);
});
