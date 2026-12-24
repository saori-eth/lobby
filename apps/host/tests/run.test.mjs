// The whole command line with the engine behind it, and no network but the loopback connection to a
// private node. The host is `fixtures/engine-host.mjs`: the real `main`, the real `startHost`, the real
// client state machine, folder format and check of the outside, and a transport whose links are made of
// nothing. It is started with the words the bot's tests start a host with
// (`tools/bot/tests/common/node_host.rs`), and what it prints and answers is read here member for member
// as those tests read it.
//
// Each test starts a private `mv-node` on a loopback port of its own, and fails if the node is not
// built: only MV_NO_NODE=1 skips it (packages/engine/tests/node.mjs). The check of the folder runs its program in the real child, which needs a system with `/proc`.

import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { cp, lstat, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { listOf, servePage } from '../../../packages/engine/tests/list.mjs';
import { NO_NODE, nodeId, startNode } from '../../../packages/engine/tests/node.mjs';
import { initSync, release } from '../../../packages/engine/wasm/mv_client_web.js';
import { BIN, SAMPLE, run, start, tempDir, until } from './helpers.mjs';

/** The command with the real host on a transport that needs no network: see the file. */
const ENGINE_HOST = fileURLToPath(new URL('./fixtures/engine-host.mjs', import.meta.url));

/** What a test that needs the node is skipped with, or false if it is to run (packages/engine/tests/node.mjs: it is skipped only when asked). */
const NOT_BUILT = NO_NODE;

/** The box of a host of the sample folder at the corner the tests give: the sample's block.json says [6, 3, 6]. */
const BOX = [25, 25, 6, 6, 3];
/** What a host says of that place. */
const PLACED = {
  how: 'given', faces: '-z', metres: 40, look: 'http://localhost:7701/?at=28,18,180',
  text: 'The block stands at 25,25, where --corner puts it. That is its corner with the lowest x and z; it is 6 m along x, 6 m along z and 3 m high. '
    + 'Its -z side faces the start of the world, 40 m away. To view the block from that side, open http://localhost:7701/?at=28,18,180',
};
/** The sample sends its six program files and the API 2 manifest. */
const FILES = 7;
/** What the sample's outside draws. */
const DRAWN = { vertices: 1071, triangles: 800 };
const HEX = /^[0-9a-f]{64}$/;
const exists = (path) => lstat(path).then(() => true, () => false);
const said = (...runs) => runs.map((each) => `${[each.out].flat().join('\n')}\n${[each.err].flat().join('\n')}`).join('\n');

/** The seeds of a key file, as the hex they are written in. */
const seedsOf = async (key) => (await readFile(key, 'utf8')).match(/[0-9a-f]{64}/g);

/** A copy of the sample block folder, a key file's path, a control socket's path and an environment. */
async function world(t) {
  const top = await tempDir(t);
  const folder = join(top, 'block');
  await cp(SAMPLE, folder, { recursive: true });
  await mkdir(join(top, 'run'), { mode: 0o700 });
  return { top, folder, key: join(top, 'host.key'), control: join(top, 'run', 'host.sock'), env: { HOME: top } };
}

/** The words the bot's tests start a host with, for `nodes`, with `rest` after them. */
function words({ folder, key, control }, nodes, ...rest) {
  return [
    'run', folder,
    ...nodes.flatMap((node) => ['--node', `${node.id}@${node.url}`]),
    '--corner', '25,25', '--at', '28,28', '--max-visitors', '4', '--key', key, '--rtc-bind', '127.0.0.1',
    '--json', '--control', control,
    ...rest,
  ];
}

/** The events a host has printed so far. Every line of its standard output must be one. */
const events = (host) => host.out.map((line) => JSON.parse(line));
/** The first event named `name` that the host prints, waited for. */
const event = async (host, name, ms = 15_000) => JSON.parse(await host.line((line) => JSON.parse(line).event === name, ms));
/** The host's status, asked through its control socket by the command itself. */
async function status(t, place) {
  const asked = await run(t, BIN, ['status', '--json', '--control', place.control]);
  assert.equal(asked.status, 0, asked.err);
  return JSON.parse(asked.out);
}

/** Why a host of these tests serves no files over HTTPS. */
const LOOPBACK_ONLY = "this machine's address, 127.0.0.1, is not a public one of IPv4, as at home behind a router. On a rented server whose provider leads a public address to it, name that one with --rtc-public";

test('the command runs a host as the bot\'s tests start it: its events, its status, its control socket and its end', { skip: NOT_BUILT }, async (t) => {
  const node = await startNode(t);
  const place = await world(t);
  const host = start(t, ENGINE_HOST, words(place, [node]), { ...place.env, ENGINE_HOST_VISITOR: '28,30' });

  // `started` is the first line, and the socket answers `status` from then on, signed in or not.
  const started = await event(host, 'started');
  assert.deepEqual(Object.keys(started), ['t', 'event', 'folder', 'key', 'identity', 'box', 'maxVisitors', 'control']);
  assert.equal(JSON.parse(host.out[0]).event, 'started');
  assert.match(started.key, HEX);
  assert.match(started.identity, HEX);
  assert.notEqual(started.key, started.identity);
  assert.deepEqual([started.folder, started.box, started.maxVisitors, started.control], [place.folder, BOX, 4, place.control]);
  const socket = await lstat(place.control);
  assert.ok(socket.isSocket());
  assert.equal((socket.mode & 0o777).toString(8), '600');
  const first = await status(t, place);
  assert.deepEqual(Object.keys(first), ['release', 'key', 'identity', 'nodes', 'block', 'scene', 'files', 'outside', 'folderErrors', 'notes', 'visitors', 'serving', 'links', 'https', 'program', 'counters']);
  assert.deepEqual([first.key, first.identity], [started.key, started.identity]);

  // It signs in, its block goes live, and the folder is in force once its outside was run and passed.
  assert.deepEqual(await event(host, 'node-ready'), { t: (await event(host, 'node-ready')).t, event: 'node-ready', node: node.id });
  const live = await event(host, 'block-live');
  assert.deepEqual(Object.keys(live), ['t', 'event']);
  const placed = await event(host, 'block-placed');
  assert.deepEqual(placed, { t: placed.t, event: 'block-placed', box: BOX, ...PLACED });
  const loaded = await event(host, 'scene-loaded');
  assert.deepEqual(Object.keys(loaded), ['t', 'event', 'manifest', 'files', 'outside']);
  assert.match(loaded.manifest, HEX);
  assert.equal(loaded.files, FILES);
  assert.deepEqual(Object.keys(loaded.outside), ['drawn', 'vertices', 'triangles', 'ms', 'reach', 'compressedBytes']);
  assert.ok(loaded.outside.compressedBytes > 0 && loaded.outside.compressedBytes <= 16384);
  assert.deepEqual([loaded.outside.drawn, loaded.outside.vertices, loaded.outside.triangles], [true, DRAWN.vertices, DRAWN.triangles]);
  assert.ok(loaded.outside.ms > 0 && loaded.outside.ms <= 500 && loaded.outside.reach.length === 6);

  // A visitor walks in and is served the scene.
  const joined = await event(host, 'visitor-joined');
  const visitor = (await until(() => host.err.some((line) => line.startsWith('visitor '))), host.err.find((line) => line.startsWith('visitor '))).slice('visitor '.length);
  assert.deepEqual(joined, { t: joined.t, event: 'visitor-joined', peer: visitor });
  let now;
  await until(async () => {
    now = await status(t, place);
    return now.serving === 1 && now.counters.scenesSent >= 1 && now.counters.blobBytesSent > 0;
  }, 15_000);
  // Member for member, in the order and of the kinds the bot's tests read, with the release of this copy's client module.
  initSync({ module: readFileSync(new URL('../../../packages/engine/wasm/mv_client_web_bg.wasm', import.meta.url)) });
  assert.deepEqual(now, {
    release: release(),
    key: started.key,
    identity: started.identity,
    nodes: [{ id: node.id, url: node.url, ready: true, state: 'ready', lastLost: null }],
    block: { box: BOX, maxVisitors: 4, live: true, firstMissing: null, secondMissing: null, refused: null, place: PLACED },
    scene: loaded.manifest,
    files: FILES,
    outside: loaded.outside,
    folderErrors: [],
    notes: [],
    visitors: [visitor],
    serving: 1,
    links: { open: 1, opening: 0 },
    https: { address: null, until: null, reason: LOOPBACK_ONLY, files: 0, bytes: 0, links: 0 },
    // The sample folder's program has no inside, so there is nothing for a host half to run.
    program: {
      state: 'none', epoch: 0, lastEnd: null, retryMs: null, welcomed: 0, inside: 0,
      counters: { framesIn: 0, framesRefused: 0, events: 0, framesOut: 0, framesUnsent: 0, welcomes: 0 },
      fetched: [],
    },
    counters: {
      sceneLoads: 1, sceneLoadFailures: 0, scenesSent: now.counters.scenesSent, blobBytesSent: now.counters.blobBytesSent,
      blobBytesReceived: now.counters.blobBytesReceived, blobSendsRefused: 0,
    },
  });
  assert.deepEqual(Object.keys(now.counters), ['sceneLoads', 'sceneLoadFailures', 'scenesSent', 'blobBytesSent', 'blobBytesReceived', 'blobSendsRefused']);
  assert.ok(now.counters.blobBytesReceived > 0, 'the visitor asked for content');
  const text = await run(t, BIN, ['status', '--control', place.control]);
  assert.equal(text.status, 0, text.err);
  assert.ok(text.out.split('\n').includes('visitors   1, serving 1'));
  assert.ok(text.out.split('\n').includes(`visitor    ${visitor}`));
  assert.ok(text.out.split('\n').includes(`https      off, visitors link over UDP: ${LOOPBACK_ONLY}`), text.out);
  assert.equal((await event(host, 'files-linked')).reason, LOOPBACK_ONLY);
  assert.ok(text.out.split('\n').includes('program    none: nothing in force has an inside to run, epoch 0, 0 welcomed, 0 inside'), text.out);

  // reload: unchanged, then a file that throws as it loads, which leaves the scene in force, then a mended folder.
  const unchanged = await run(t, BIN, ['reload', '--control', place.control]);
  assert.deepEqual([unchanged.status, unchanged.out], [0, `unchanged ${loaded.manifest}`]);
  const pillar = await readFile(join(place.folder, 'pillar.js'), 'utf8');
  await writeFile(join(place.folder, 'pillar.js'), 'throw new Error("not today");\n');
  const failed = await run(t, BIN, ['reload', '--control', place.control]);
  assert.equal(failed.status, 1, said(failed));
  const failedLines = failed.out.split('\n');
  assert.equal(failedLines.at(-1), `not loaded, in force: ${loaded.manifest}`);
  assert.deepEqual(failedLines.slice(0, -1), ['outside: FAILED while running (threw): pillar.js:1:7: not today'], failed.out);
  const folderFailed = await event(host, 'folder-failed');
  assert.deepEqual(Object.keys(folderFailed), ['t', 'event', 'lines', 'inForce']);
  assert.deepEqual(folderFailed.lines, failedLines.slice(0, -1));
  assert.equal(folderFailed.inForce, loaded.manifest);
  const broken = await status(t, place);
  assert.equal(broken.scene, loaded.manifest);
  assert.deepEqual(broken.folderErrors, folderFailed.lines);
  // The outside shown is the one of the scene in force. Its milliseconds are those of the last check that passed
  // it, which the reload that changed nothing made anew.
  assert.deepEqual([broken.files, { ...broken.outside, ms: 0 }], [FILES, { ...loaded.outside, ms: 0 }], 'the scene in force is no longer shown as it is');
  // Two if the host had looked at the broken folder by itself before it was asked to.
  assert.ok([1, 2].includes(broken.counters.sceneLoadFailures), `${broken.counters.sceneLoadFailures} failures`);
  assert.deepEqual(broken.visitors, [visitor]);

  await writeFile(join(place.folder, 'pillar.js'), `${pillar}\n// mended\n`);
  const mended = await run(t, BIN, ['reload', '--control', place.control]);
  assert.equal(mended.status, 0, said(mended));
  // The host looks at its folder by itself too, so the mended folder may be in force before it is asked.
  assert.match(mended.out, /^(loaded|unchanged) [0-9a-f]{64}$/);
  const second = mended.out.split(' ')[1];
  assert.notEqual(second, loaded.manifest);
  await until(() => events(host).filter((each) => each.event === 'scene-loaded').length === 2);
  assert.equal(events(host).filter((each) => each.event === 'scene-loaded')[1].manifest, second);
  const after = await status(t, place);
  assert.deepEqual([after.scene, after.folderErrors, after.counters.sceneLoads], [second, [], 2]);

  // logs gives back what run printed.
  const logs = await run(t, BIN, ['logs', '--json', '-n', '3', '--control', place.control]);
  assert.equal(logs.status, 0, logs.err);
  assert.deepEqual(logs.out.split('\n'), host.out.slice(-3));
  const all = await run(t, BIN, ['logs', '--json', '--control', place.control]);
  assert.deepEqual(all.out.split('\n'), host.out);

  // The visitor goes.
  host.child.kill('SIGUSR2');
  const left = await event(host, 'visitor-left');
  assert.deepEqual(left, { t: left.t, event: 'visitor-left', peer: visitor });
  await until(async () => (await status(t, place)).visitors.length === 0);
  const empty = await status(t, place);
  assert.deepEqual([empty.visitors, empty.serving], [[], 0]);

  // The key file's two public names are what the host said it is.
  const named = await run(t, BIN, ['key', '--key', place.key]);
  assert.deepEqual([named.status, named.out, named.err], [0, `identity ${started.identity}\ndevice ${started.key}`, '']);
  assert.equal(((await lstat(place.key)).mode & 0o777).toString(8), '600');

  // Told to stop, it says `stopping` last, exits with 0 by itself, and leaves no socket.
  host.child.kill('SIGTERM');
  const ended = await host.ended;
  assert.deepEqual([ended.status, ended.signal], [0, null], ended.err);
  const last = JSON.parse(host.out.at(-1));
  assert.deepEqual(last, { t: last.t, event: 'stopping', reason: 'signal', signal: 'SIGTERM' });
  assert.ok(!host.err.includes('held open'), 'something held the process open after the host had left');
  assert.equal(await exists(place.control), false, 'the control socket was left behind');
  for (const each of events(host)) {
    assert.ok(Number.isInteger(each.t) && typeof each.event === 'string', JSON.stringify(each));
  }
  let before = 0;
  for (const each of events(host)) {
    assert.ok(each.t >= before, 'the times go back');
    before = each.t;
  }
  assert.deepEqual(host.err.filter((line) => line.startsWith('mv-host:')), [`mv-host: made the key file ${place.key}`]);

  // No seed is in anything the run printed, answered or logged.
  const everything = [
    said(host), JSON.stringify([first, now, broken, after, empty]), said(text, unchanged, failed, mended, logs, all, named),
  ].join('\n');
  const seeds = await seedsOf(place.key);
  assert.equal(seeds.length, 2);
  for (const seed of seeds) assert.ok(!everything.includes(seed), 'a seed was printed');
});

test('a second host with the same key file takes the place of the first, which says so and exits with 3', { skip: NOT_BUILT }, async (t) => {
  const node = await startNode(t);
  const place = await world(t);
  const first = start(t, ENGINE_HOST, words(place, [node]), place.env);
  await event(first, 'block-live');

  const elsewhere = { ...place, control: join(place.top, 'run', 'second.sock') };
  const second = start(t, ENGINE_HOST, words(elsewhere, [node]), place.env);
  const ended = await first.ended;
  assert.deepEqual([ended.status, ended.signal], [3, null], ended.err);
  const printed = events(first);
  const lost = printed.find((each) => each.event === 'node-lost');
  assert.deepEqual(lost, { t: lost.t, event: 'node-lost', node: node.id, reason: 'bye: Replaced' });
  assert.deepEqual(printed.at(-1), { t: printed.at(-1).t, event: 'stopping', reason: 'retired' });
  assert.ok(!first.err.includes('held open'), 'something held the process open after the host was retired');
  assert.equal(await exists(place.control), false);

  // The one that took its place is the same host to everyone else, and runs on.
  const started = await event(second, 'started');
  assert.equal(started.key, printed[0].key);
  assert.equal((await status(t, elsewhere)).key, started.key);
  second.child.kill('SIGTERM');
  assert.equal((await second.ended).status, 0);
  for (const seed of await seedsOf(place.key)) assert.ok(!said(first, second).includes(seed), 'a seed was printed');
});

test('a host whose tick throws says so, leaves nothing behind and exits with 4', { skip: NOT_BUILT }, async (t) => {
  const node = await startNode(t);
  const place = await world(t);
  const host = start(t, ENGINE_HOST, words(place, [node]), { ...place.env, ENGINE_HOST_BREAK_MS: '1500' });
  await event(host, 'block-live');
  assert.equal(await exists(place.control), true);

  const ended = await host.ended;
  assert.deepEqual([ended.status, ended.signal], [4, null], ended.err);
  const printed = events(host);
  assert.deepEqual(printed.at(-1), {
    t: printed.at(-1).t, event: 'stopping', reason: 'crashed', error: 'the transport broke, as the test asked',
  });
  assert.equal(printed.filter((each) => each.event === 'stopping').length, 1);
  // What was thrown is on standard error for whoever runs the host, with where it came from.
  assert.match(ended.err, /^mv-host: the host failed: Error: the transport broke, as the test asked\n\s+at /m);
  assert.equal(await exists(place.control), false, 'the control socket was left behind');
  assert.ok(!host.err.includes('held open'), 'something held the process open after the host broke');
  // The node was let go of, so the block is gone from it and the next host has the ground at once.
  const next = start(t, ENGINE_HOST, words(place, [node]), place.env);
  await event(next, 'block-live');
  assert.equal(events(next).filter((each) => each.event === 'block-refused').length, 0);
  next.child.kill('SIGTERM');
  assert.equal((await next.ended).status, 0);
  for (const seed of await seedsOf(place.key)) assert.ok(!said(host, next).includes(seed), 'a seed was printed');
});

/** The children of a process, of all its threads, that run a program: started as the engine starts the child of a check. */
function checking(pid) {
  const found = [];
  let tasks = [];
  try {
    tasks = readdirSync(`/proc/${pid}/task`);
  } catch {
    return found;
  }
  for (const task of tasks) {
    try {
      for (const child of readFileSync(`/proc/${pid}/task/${task}/children`, 'utf8').trim().split(' ').filter(Boolean)) {
        const line = readFileSync(`/proc/${child}/cmdline`, 'utf8').split('\0');
        if (line.includes('--frozen-intrinsics')) found.push({ pid: Number(child), line, environment: readFileSync(`/proc/${child}/environ`, 'utf8') });
      }
    } catch {
      // It ended meanwhile.
    }
  }
  return found;
}

test('a host that is told to stop while its folder is being checked ends the check and leaves at once, and the check\'s child was handed nothing of the host', { skip: NOT_BUILT }, async (t) => {
  const node = await startNode(t);
  const place = await world(t);
  // The key file is the test's own, so that its seeds are known before the host has run: they are looked
  // for in everything the child of the check is started with.
  const seeds = ['5a'.repeat(32), 'c3'.repeat(32)];
  await writeFile(place.key, `root ${seeds[0]}\ndevice ${seeds[1]}\n`, { mode: 0o600 });
  const host = start(t, ENGINE_HOST, words(place, [node]), { ...place.env, MV_TEST_SECRET: seeds[0] });
  await event(host, 'scene-loaded');
  await event(host, 'block-live');
  assert.deepEqual(checking(host.child.pid), [], 'a check that has answered left its child behind');

  // An outside that never returns: its check runs until the clock ends it, half a second after it began.
  await writeFile(join(place.folder, 'pillar.js'), 'export function pillar() {\n  for (;;) {}\n}\n');
  let children = [];
  await until(() => (children = checking(host.child.pid)).length > 0, 15_000);
  assert.equal(children.length, 1);
  const [child] = children;
  t.after(() => { try { process.kill(child.pid, 'SIGKILL'); } catch { /* It is gone, as it should be. */ } });
  // The child's arguments are the engine's own and its environment is empty: no seed, no key file's
  // path, no folder's path, and nothing of the environment the host was started in.
  assert.equal(child.environment, '');
  assert.deepEqual(child.line.slice(0, 10), ['node', '--permission', '--max-old-space-size=256', '--disallow-code-generation-from-strings', '--frozen-intrinsics', '--no-experimental-sqlite', '--disable-sigusr1', '--no-warnings', '--input-type=module', '-e']);
  const started = child.line.join('\n');
  for (const secret of [...seeds, place.key, place.folder, place.top]) {
    assert.ok(!started.includes(secret), `the child of the check was started with ${secret === place.key || secret === place.folder || secret === place.top ? secret : 'a seed'}`);
  }

  const told = Date.now();
  host.child.kill('SIGTERM');
  const ended = await host.ended;
  assert.deepEqual([ended.status, ended.signal], [0, null], ended.err);
  assert.equal(JSON.parse(host.out.at(-1)).event, 'stopping');
  assert.ok(!host.err.includes('held open'), 'the check held the process open after the host had left');
  assert.ok(Date.now() - told < 1900, `the host took ${Date.now() - told} ms to leave`);
  const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
  await until(() => !alive(child.pid), 3000);
  assert.equal(await exists(place.control), false);
  for (const seed of seeds) assert.ok(!said(host).includes(seed), 'a seed was printed');
});

/** A program with an inside: its host half counts the events named `add`, says so, and logs. */
const COUNTER = `import { world, app } from 'mv';
export function outside(mesh) {
  mesh.box(0, 0.5, 0, 1, 1, 1);
}
export function init() {
  if (!world.isHost) return;
  app.state.count = 0;
  console.log('the counter is ready');
  console.warn('x'.repeat(2000));
  app.on('add', (data, from) => {
    app.state.count += 1;
    app.send('added', { count: app.state.count, from, data });
  });
}
`;

test('a host runs the host half of a program with an inside: a visitor\'s event comes back counted, and the half ends with the host', { skip: NOT_BUILT }, async (t) => {
  const node = await startNode(t);
  const place = await world(t);
  for (const name of readdirSync(place.folder)) await rm(join(place.folder, name), { recursive: true });
  await writeFile(join(place.folder, 'main.js'), COUNTER);
  await writeFile(join(place.folder, 'block.json'), '{"api":1,"size":[6,3,6]}');
  const seeds = ['5a'.repeat(32), 'c3'.repeat(32)];
  await writeFile(place.key, `root ${seeds[0]}\ndevice ${seeds[1]}\n`, { mode: 0o600 });
  const host = start(t, ENGINE_HOST, words(place, [node]), { ...place.env, ENGINE_HOST_VISITOR: '28,28', ENGINE_HOST_VISITOR_SENDS: 'add' });
  const frames = () => host.err.filter((line) => line.startsWith('frame ')).map((line) => JSON.parse(line.slice('frame '.length)));

  // The scene is in force once its outside passed, and then its host half is started: `program-started` says that its `init` has returned.
  const loaded = await event(host, 'scene-loaded');
  const begun = await event(host, 'program-started');
  assert.deepEqual(Object.keys(begun), ['t', 'event', 'epoch', 'manifest', 'ms']);
  assert.deepEqual([begun.epoch, begun.manifest], [1, loaded.manifest]);
  assert.ok(begun.ms >= 0 && begun.ms < 10_000, `the half took ${begun.ms} ms to start`);
  // What the program logged is in the journal as its own words, a long line cut.
  const logged = await event(host, 'program-log');
  assert.deepEqual(logged, { t: logged.t, event: 'program-log', epoch: 1, level: 'log', text: 'the counter is ready' });
  await until(() => events(host).filter((each) => each.event === 'program-log').length >= 2);
  const long = events(host).filter((each) => each.event === 'program-log')[1];
  // (The gate around the program cuts a line too, and may cut it shorter.)
  assert.equal(long.level, 'warn');
  assert.match(long.text, /^x{100,500}…?$/);

  // It runs in a child of its own, started as the child of a check is: with an empty environment and nothing of the host.
  const [child, ...more] = checking(host.child.pid);
  assert.deepEqual(more, []);
  assert.equal(child.environment, '');
  for (const secret of [...seeds, place.key, place.folder, place.top]) assert.ok(!child.line.join('\n').includes(secret), 'the child of the host half was started with something of the host');
  const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
  t.after(() => { try { process.kill(child.pid, 'SIGKILL'); } catch { /* It is gone, as it should be. */ } });

  // The visitor's copy is welcomed with the state, told who is there, and its event comes back counted, with its number as the sender.
  await until(() => frames().some((frame) => frame.kind === 'send'), 15_000);
  const visitor = host.err.find((line) => line.startsWith('visitor ')).slice('visitor '.length);
  assert.deepEqual(frames().slice(0, 2), [
    { kind: 'welcome', session: 1, epoch: 1, you: 1, state: '{"count":0}' },
    { kind: 'roster', epoch: 1, gone: [], here: [{ number: 1, key: visitor }] },
  ]);
  // (The program shares no things, and the visitor is told that with the first tick after the welcome.)
  await until(() => ['state', 'things'].every((kind) => frames().some((frame) => frame.kind === kind)));
  assert.deepEqual(frames().slice(2).sort((one, other) => one.kind.localeCompare(other.kind)), [
    { kind: 'send', to: 'visitor', epoch: 1, name: 'added', data: '{"count":1,"from":1,"data":{"by":"the visitor"}}' },
    { kind: 'state', epoch: 1, rev: 2, patch: '{"set":{"count":1},"del":[]}' },
    { kind: 'things', epoch: 1, shape: 0, list: [] },
  ]);
  const now = await status(t, place);
  assert.deepEqual(now.program, {
    state: 'running', epoch: 1, lastEnd: null, retryMs: null, welcomed: 1, inside: 1,
    counters: { framesIn: now.program.counters.framesIn, framesRefused: 0, events: 1, framesOut: 5, framesUnsent: 0, welcomes: 1 },
    fetched: [],
  });
  assert.ok(now.program.counters.framesIn >= 2);
  const text = (await run(t, BIN, ['status', '--control', place.control])).out.split('\n');
  assert.ok(text.includes('program    running, epoch 1, 1 welcomed, 1 inside'), text.join('\n'));
  assert.ok(text.includes(`messages   ${now.program.counters.framesIn} in, 0 refused, 1 events, 5 out, 0 unsent, 1 welcomes`), text.join('\n'));

  // A reload, though nothing changed, begins the program again: the old half is gone, the visitor is told, and welcomed to the next epoch without asking.
  const reloaded = await run(t, BIN, ['reload', '--control', place.control]);
  assert.deepEqual([reloaded.status, reloaded.out], [0, `unchanged ${loaded.manifest}`]);
  const ended = await event(host, 'program-ended');
  assert.deepEqual(ended, { t: ended.t, event: 'program-ended', epoch: 1, why: 'reloaded', message: 'a reload was asked for', retryMs: null });
  await until(() => events(host).filter((each) => each.event === 'program-started').length === 2, 15_000);
  assert.equal(events(host).filter((each) => each.event === 'program-started')[1].epoch, 2);
  await until(() => !alive(child.pid), 3000);
  await until(() => frames().filter((frame) => frame.kind === 'send').length === 2, 15_000);
  const second = frames().slice(5);
  assert.deepEqual(second.slice(0, 3), [
    { kind: 'roster', epoch: 1, gone: [1], here: [] },
    { kind: 'welcome', session: 1, epoch: 2, you: 1, state: '{"count":0}' },
    { kind: 'roster', epoch: 2, gone: [], here: [{ number: 1, key: visitor }] },
  ]);
  assert.ok(second.some((frame) => frame.kind === 'send' && frame.data === '{"count":1,"from":1,"data":{"by":"the visitor"}}'));
  const after = await status(t, place);
  assert.deepEqual([after.program.state, after.program.epoch, after.program.lastEnd], ['running', 2, { epoch: 1, why: 'reloaded', message: 'a reload was asked for' }]);

  // Told to stop, the host leaves no child behind and nothing that holds the process open.
  const [next] = checking(host.child.pid);
  assert.ok(next && next.pid !== child.pid);
  t.after(() => { try { process.kill(next.pid, 'SIGKILL'); } catch { /* It is gone, as it should be. */ } });
  host.child.kill('SIGTERM');
  const left = await host.ended;
  assert.deepEqual([left.status, left.signal], [0, null], left.err);
  assert.equal(JSON.parse(host.out.at(-1)).event, 'stopping');
  assert.ok(!host.err.includes('held open'), 'the host half held the process open after the host had left');
  await until(() => !alive(next.pid), 3000);
  // No key of anybody is in an event of the program, and no seed in anything.
  for (const each of events(host).filter((one) => one.event.startsWith('program-'))) assert.ok(!JSON.stringify(each).includes(visitor));
  for (const seed of seeds) assert.ok(!said(host).includes(seed), 'a seed was printed');
});

test('a host that is told to run no host half serves its block and starts no child for the program', { skip: NOT_BUILT }, async (t) => {
  const node = await startNode(t);
  const place = await world(t);
  for (const name of readdirSync(place.folder)) await rm(join(place.folder, name), { recursive: true });
  await writeFile(join(place.folder, 'main.js'), COUNTER);
  await writeFile(join(place.folder, 'block.json'), '{"api":1,"size":[6,3,6]}');
  const host = start(t, ENGINE_HOST, words(place, [node], '--no-host-half'), { ...place.env, ENGINE_HOST_VISITOR: '28,28', ENGINE_HOST_VISITOR_SENDS: 'add' });
  await event(host, 'scene-loaded');
  await event(host, 'visitor-joined');
  await until(async () => (await status(t, place)).serving === 1, 15_000);
  // The visitor's copy asks to be let in, and nobody answers.
  await new Promise((resolve) => setTimeout(resolve, 1500));
  const now = await status(t, place);
  assert.deepEqual(now.program, {
    state: 'off', epoch: 0, lastEnd: null, retryMs: null, welcomed: 0, inside: 0,
    counters: { framesIn: 0, framesRefused: 0, events: 0, framesOut: 0, framesUnsent: 0, welcomes: 0 },
    fetched: [],
  });
  assert.deepEqual(checking(host.child.pid), []);
  assert.deepEqual(host.err.filter((line) => line.startsWith('frame ')), []);
  assert.deepEqual(events(host).filter((each) => each.event.startsWith('program-')), []);
  assert.ok((await run(t, BIN, ['status', '--control', place.control])).out.split('\n').includes('program    off: this host runs no host half'));
  host.child.kill('SIGTERM');
  assert.equal((await host.ended).status, 0);
});

test('a host of a world of two nodes signs in to both, and a claim another host holds is refused with its reason', { skip: NOT_BUILT }, async (t) => {
  const [one, two] = [await startNode(t, { id: nodeId(0), world: [nodeId(1)] }), await startNode(t, { id: nodeId(1), world: [nodeId(0)] })];
  const place = await world(t);
  const host = start(t, ENGINE_HOST, words(place, [one, two]), place.env);
  await until(() => events(host).filter((each) => each.event === 'node-ready').length === 2, 15_000);
  assert.deepEqual(events(host).filter((each) => each.event === 'node-ready').map((each) => each.node).sort(), [one.id, two.id]);
  await event(host, 'block-live');
  const now = await status(t, place);
  // The nodes are listed in the order they were given, whichever answered first.
  assert.deepEqual(now.nodes, [{ id: one.id, url: one.url, ready: true, state: 'ready', lastLost: null }, { id: two.id, url: two.url, ready: true, state: 'ready', lastLost: null }]);
  assert.equal(now.block.live, true);

  // Another person's host claims the same ground.
  const top = await tempDir(t);
  await mkdir(join(top, 'run'), { mode: 0o700 });
  const rival = { ...place, key: join(top, 'rival.key'), control: join(top, 'run', 'rival.sock') };
  const other = start(t, ENGINE_HOST, words(rival, [one, two]), place.env);
  const refused = await event(other, 'block-refused');
  assert.deepEqual(Object.keys(refused), ['t', 'event', 'reason', 'retryMs']);
  assert.equal(refused.reason, 'taken');
  assert.ok(refused.retryMs >= 10_000 && refused.retryMs <= 15_000, `it claims again after ${refused.retryMs} ms`);
  const waiting = await status(t, rival);
  assert.deepEqual(waiting.block, { box: BOX, maxVisitors: 4, live: false, firstMissing: null, secondMissing: null, refused: 'taken', place: null });
  assert.notEqual(waiting.key, now.key);

  for (const each of [host, other]) each.child.kill('SIGTERM');
  for (const each of [host, other]) {
    const ended = await each.ended;
    assert.deepEqual([ended.status, JSON.parse(each.out.at(-1)).event], [0, 'stopping'], ended.err);
    assert.ok(!each.err.includes('held open'));
  }
  for (const key of [place.key, rival.key]) {
    for (const seed of await seedsOf(key)) assert.ok(!said(host, other).includes(seed), 'a seed was printed');
  }
});

test('a host with a world file that names its page takes the list that is published there, and still reaches a node where --reach says', { skip: NOT_BUILT }, async (t) => {
  const [one, two] = [await startNode(t, { id: nodeId(0), world: [nodeId(1)] }), await startNode(t, { id: nodeId(1), world: [nodeId(0)] })];
  // Nothing listens at the address both lists have of the first.
  const listed = { id: one.id, url: 'ws://127.0.0.1:1' };
  const page = await servePage(t, listOf([listed, two.address]));
  const place = await world(t);
  const file = join(place.top, 'world.json');
  await writeFile(file, listOf([listed], page.page));
  const host = start(t, ENGINE_HOST, words(place, [], '--world', file, '--reach', `${one.id}=${one.url}`), place.env);
  await event(host, 'block-live');
  await until(() => events(host).filter((each) => each.event === 'node-ready').length === 2, 15_000);
  const { t: _, ...changed } = await event(host, 'world-changed');
  assert.deepEqual(changed, { event: 'world-changed', added: [two.id], removed: [], moved: [] });
  const now = await status(t, place);
  assert.deepEqual(now.nodes.map(({ id, url, state }) => [id, url, state]), [[one.id, one.url, 'ready'], [two.id, two.url, 'ready']]);
  host.child.kill('SIGTERM');
  assert.deepEqual([(await host.ended).status, page.asked, events(host).filter((each) => each.event === 'node-lost')], [0, 1, []]);
});
