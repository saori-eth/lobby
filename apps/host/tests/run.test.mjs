// The whole command line with the engine behind it, and no network but the loopback connection to a
// private node. The host is `fixtures/engine-host.mjs`: the real `main`, the real `startHost`, the real
// client state machine and folder format, and a transport whose links are made of nothing. It is started
// with the words the bot's tests start a host with (`apps/bot/tests/common/node_host.rs`), and what it
// prints and answers is read here member for member as those tests read it.
//
// Each test starts a private `mv-node` on a loopback port of its own and is skipped if the node is not
// built. The check of the folder is the built `mv-bot`.

import assert from 'node:assert/strict';
import { cp, lstat, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { BOT_BIN, NO_NODE, nodeId, startNode } from '../../../engine/tests/node.mjs';
import { BIN, SAMPLE, run, start, tempDir, until } from './helpers.mjs';

/** The command with the real host on a transport that needs no network: see the file. */
const ENGINE_HOST = fileURLToPath(new URL('./fixtures/engine-host.mjs', import.meta.url));

/** What a test that needs the node and the bot is skipped with, or false if both are built. */
const NOT_BUILT = NO_NODE || (BOT_BIN ? false : 'needs the built mv-bot (cargo build --release -p mv-bot), or MV_BOT');

const BOX = [25, 25, 10, 10, 5];
/** How many files the sample folder's scene file names: three modules at its top, and two and an asset in `parts`. */
const FILES = 5;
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
    '--box', BOX.join(','), '--at', '30,30', '--max-visitors', '4', '--key', key, '--rtc-bind', '127.0.0.1',
    '--check', BOT_BIN, '--json', '--control', control,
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
  assert.deepEqual(Object.keys(first), ['key', 'identity', 'nodes', 'block', 'scene', 'folderErrors', 'visitors', 'serving', 'links', 'counters']);
  assert.deepEqual([first.key, first.identity], [started.key, started.identity]);

  // It signs in, its block goes live, and the folder is in force once the bot has passed it.
  assert.deepEqual(await event(host, 'node-ready'), { t: (await event(host, 'node-ready')).t, event: 'node-ready', node: node.id });
  const live = await event(host, 'block-live');
  assert.deepEqual(Object.keys(live), ['t', 'event']);
  const loaded = await event(host, 'scene-loaded');
  assert.deepEqual(Object.keys(loaded), ['t', 'event', 'manifest', 'entities', 'files']);
  assert.match(loaded.manifest, HEX);
  assert.equal(loaded.entities, 7);
  assert.equal(loaded.files, FILES);

  // A visitor walks in and is served the scene.
  const joined = await event(host, 'visitor-joined');
  const visitor = (await until(() => host.err.some((line) => line.startsWith('visitor '))), host.err.find((line) => line.startsWith('visitor '))).slice('visitor '.length);
  assert.deepEqual(joined, { t: joined.t, event: 'visitor-joined', peer: visitor });
  let now;
  await until(async () => {
    now = await status(t, place);
    return now.serving === 1 && now.counters.scenesSent >= 1 && now.counters.blobBytesSent > 0;
  }, 15_000);
  // Member for member, in the order and of the kinds the bot's tests read.
  assert.deepEqual(now, {
    key: started.key,
    identity: started.identity,
    nodes: [{ id: node.id, url: node.url, ready: true }],
    block: { box: BOX, maxVisitors: 4, live: true },
    scene: loaded.manifest,
    folderErrors: [],
    visitors: [visitor],
    serving: 1,
    links: { open: 1, opening: 0 },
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

  // reload: unchanged, then a module the bot fails, which leaves the scene in force, then a mended folder.
  const unchanged = await run(t, BIN, ['reload', '--control', place.control]);
  assert.deepEqual([unchanged.status, unchanged.out], [0, `unchanged ${loaded.manifest}`]);
  const pillar = await readFile(join(place.folder, 'pillar.js'), 'utf8');
  await writeFile(join(place.folder, 'pillar.js'), 'throw new Error("not today");\n');
  const failed = await run(t, BIN, ['reload', '--control', place.control]);
  assert.equal(failed.status, 1, said(failed));
  const failedLines = failed.out.split('\n');
  assert.equal(failedLines.at(-1), `not loaded, in force: ${loaded.manifest}`);
  assert.ok(failedLines.length > 1 && failedLines[0].includes('pillar.js'), failed.out);
  const folderFailed = await event(host, 'folder-failed');
  assert.deepEqual(Object.keys(folderFailed), ['t', 'event', 'lines', 'inForce']);
  assert.deepEqual(folderFailed.lines, failedLines.slice(0, -1));
  assert.equal(folderFailed.inForce, loaded.manifest);
  const broken = await status(t, place);
  assert.equal(broken.scene, loaded.manifest);
  assert.deepEqual(broken.folderErrors, folderFailed.lines);
  assert.equal(broken.counters.sceneLoadFailures, 1);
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

test('a host that is told to stop while its folder is being checked ends the check and leaves at once', { skip: NOT_BUILT }, async (t) => {
  const node = await startNode(t);
  const place = await world(t);
  // A check that takes far longer than the test, and that starts a program of its own.
  const slow = join(place.top, 'slow-bot');
  await writeFile(slow, `#!/bin/sh\nsleep 60 &\necho $$ $! > "${join(place.top, 'pids')}"\nwait\n`, { mode: 0o755 });
  const host = start(t, ENGINE_HOST, words(place, [node]).map((word, at, all) => (all[at - 1] === '--check' ? slow : word)), place.env);
  await event(host, 'block-live');
  await until(() => exists(join(place.top, 'pids')), 15_000);
  const pids = (await readFile(join(place.top, 'pids'), 'utf8')).trim().split(' ').map(Number);
  assert.equal(pids.length, 2);
  t.after(() => pids.forEach((pid) => { try { process.kill(pid, 'SIGKILL'); } catch { /* It is gone, as it should be. */ } }));

  const told = Date.now();
  host.child.kill('SIGTERM');
  const ended = await host.ended;
  assert.deepEqual([ended.status, ended.signal], [0, null], ended.err);
  assert.equal(JSON.parse(host.out.at(-1)).event, 'stopping');
  assert.ok(!host.err.includes('held open'), 'the check held the process open after the host had left');
  assert.ok(Date.now() - told < 1900, `the host took ${Date.now() - told} ms to leave`);
  const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
  await until(() => !pids.some(alive), 2000);
  assert.equal(await exists(place.control), false);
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
  assert.deepEqual(now.nodes, [{ id: one.id, url: one.url, ready: true }, { id: two.id, url: two.url, ready: true }]);
  assert.equal(now.block.live, true);

  // Another person's host claims the same ground.
  const top = await tempDir(t);
  await mkdir(join(top, 'run'), { mode: 0o700 });
  const rival = { ...place, key: join(top, 'rival.key'), control: join(top, 'run', 'rival.sock') };
  const other = start(t, ENGINE_HOST, words(rival, [one, two]), place.env);
  const refused = await event(other, 'block-refused');
  assert.deepEqual(Object.keys(refused), ['t', 'event', 'reason', 'retryMs']);
  assert.deepEqual([refused.reason, refused.retryMs], ['taken', 10_000]);
  const waiting = await status(t, rival);
  assert.deepEqual(waiting.block, { box: BOX, maxVisitors: 4, live: false });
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
