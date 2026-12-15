// `startHost` and `identify`, the two functions that run the engine, called in this process: what a host
// answers before it has signed in anywhere, what it reports about its folder, how it fails to start, how
// it warns of its certificate, and that no seed is in anything it gives. The transport is the engine's
// tests' fake, whose node connections are real; what a host does once it is signed in, as the command
// prints it, is in `run.test.mjs`.

import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';

import { NO_NODE, freePort, nodeId, startNode } from '../../../engine/tests/node.mjs';
import { engineImports } from '../src/engine.ts';
import { Refusal } from '../src/errors.ts';
import { createFolderSource } from '../src/folder.ts';
import { identify, startHost } from '../src/host.ts';
import { tempDir, until } from './helpers.mjs';

// The engine's files are loaded only once the hook is there for what they import in turn.
engineImports();
const { FakeTransport } = await import('../../../engine/tests/fakes.mjs');

const BOX = [25, 25, 10, 10, 5];
const HEX = /^[0-9a-f]{64}$/;
const DAY_MS = 24 * 60 * 60 * 1000;

/** A seed of 32 bytes that are all `byte`, and the same as the hex a key file would hold. */
const seed = (byte) => new Uint8Array(32).fill(byte);
const hexOf = (bytes) => Buffer.from(bytes).toString('hex');
/** The seeds of the tests' host. */
const SEEDS = { rootSeed: seed(0x5a), deviceSeed: seed(0xc3) };

/** A fake transport that also has a `close`, and writes `['close']` to its log when it is called. */
function transport() {
  const made = new FakeTransport();
  made.close = async () => void made.log.push(['close']);
  return made;
}

/**
 * What `mv-host run` would hand to `startHost` for a new empty folder and the nodes given, with `over`
 * in place of what it names, and what the host reported and warned of so far.
 */
async function handed(t, nodes, over = {}) {
  const folder = join(await tempDir(t), 'block');
  await mkdir(folder);
  const reported = [];
  const warned = [];
  const options = {
    folder,
    source: createFolderSource(folder),
    check: undefined,
    nodes,
    box: BOX,
    at: [30, 30],
    maxVisitors: 4,
    identity: SEEDS,
    rtc: { bind: '127.0.0.1', port: undefined },
    uploadBytesPerSecond: undefined,
    report: (event) => void reported.push(event),
    warn: (line) => void warned.push(line),
    ...over,
  };
  return { folder, options, reported, warned };
}

/** A node's address at a loopback port where nothing listens. */
const nobody = async () => ({ id: nodeId(7), url: `ws://127.0.0.1:${await freePort()}` });

/** Fails if `text` holds one of the tests' seeds, in either case of hex. */
function noSeed(text, what) {
  for (const each of Object.values(SEEDS)) {
    assert.ok(!text.toLowerCase().includes(hexOf(each)), `${what} holds a seed`);
  }
}

test('identify gives the two public names of two seeds, the same each time, and refuses seeds that are none without quoting them', async () => {
  const names = await identify(SEEDS);
  assert.deepEqual(Object.keys(names), ['identity', 'key']);
  assert.match(names.identity, HEX);
  assert.match(names.key, HEX);
  assert.notEqual(names.identity, names.key);
  assert.deepEqual(await identify(SEEDS), names);
  noSeed(JSON.stringify(names), 'what identify gives');

  // The identity follows from the root seed and the key from the device seed.
  const otherDevice = await identify({ ...SEEDS, deviceSeed: seed(1) });
  assert.deepEqual([otherDevice.identity === names.identity, otherDevice.key === names.key], [true, false]);
  assert.notEqual((await identify({ ...SEEDS, rootSeed: seed(1) })).identity, names.identity);

  const short = { rootSeed: SEEDS.rootSeed.slice(0, 31), deviceSeed: SEEDS.deviceSeed };
  await assert.rejects(identify(short), (error) => {
    noSeed(`${error}\n${error?.stack}`, 'what identify threw');
    assert.ok(!String(error).includes(hexOf(short.rootSeed)), 'what identify threw quotes the seed it was given');
    return true;
  });
});

test('a host that has signed in nowhere yet says who it is, answers status and reload, and stops', async (t) => {
  const node = await nobody();
  const { folder, options, reported } = await handed(t, [node]);
  const made = transport();
  const host = await startHost(options, (rtc) => {
    assert.deepEqual(rtc, { bind: '127.0.0.1', port: undefined });
    return made;
  });
  const names = await identify(SEEDS);

  // The folder is empty: its first reading fails, with nothing in force.
  await until(() => reported.some((event) => event.event === 'folder-failed'));
  const failed = reported.find((event) => event.event === 'folder-failed');
  assert.deepEqual(Object.keys(failed), ['event', 'lines', 'inForce']);
  assert.equal(failed.inForce, null);
  assert.ok(failed.lines.length > 0 && failed.lines.every((line) => typeof line === 'string'));
  const first = host.status();
  assert.deepEqual(first, {
    key: names.key,
    identity: names.identity,
    nodes: [{ id: node.id, url: node.url, ready: false }],
    block: { box: BOX, maxVisitors: 4, live: false },
    scene: null,
    folderErrors: failed.lines,
    visitors: [],
    serving: 0,
    links: { open: 0, opening: 0 },
    counters: { sceneLoads: 0, sceneLoadFailures: first.counters.sceneLoadFailures, scenesSent: 0, blobBytesSent: 0, blobBytesReceived: 0, blobSendsRefused: 0 },
  });
  assert.ok(first.counters.sceneLoadFailures >= 1);
  assert.deepEqual(Object.keys(first), ['key', 'identity', 'nodes', 'block', 'scene', 'folderErrors', 'visitors', 'serving', 'links', 'counters']);
  assert.deepEqual(Object.keys(first.block), ['box', 'maxVisitors', 'live']);
  assert.deepEqual(Object.keys(first.nodes[0]), ['id', 'url', 'ready']);
  // As a line of JSON, a host with no scene has the member, and it is null.
  assert.ok(JSON.stringify(first).includes('"scene":null,"folderErrors":['));
  assert.deepEqual(await host.reload(), { ok: false, errors: failed.lines });

  // A scene file makes a scene, which is in force with no node anywhere.
  await writeFile(join(folder, 'scene.json'), '{"entities":[]}');
  const loaded = await host.reload();
  // The host looks at its folder by itself too, so the scene may be in force before it is asked.
  assert.equal(loaded.ok, true);
  assert.match(loaded.manifest, HEX);
  assert.deepEqual(Object.keys(loaded), ['ok', 'manifest', 'changed']);
  await until(() => reported.some((event) => event.event === 'scene-loaded'));
  assert.deepEqual(reported.filter((event) => event.event === 'scene-loaded'), [
    { event: 'scene-loaded', manifest: loaded.manifest, entities: 0, files: 0 },
  ]);
  assert.deepEqual(await host.reload(), { ok: true, manifest: loaded.manifest, changed: false });
  const second = host.status();
  assert.deepEqual([second.scene, second.folderErrors, second.counters.sceneLoads], [loaded.manifest, [], 1]);

  // A scene file that is none leaves the scene in force, and the outcome and the event both name it.
  await writeFile(join(folder, 'scene.json'), '{"entities":');
  const broken = await host.reload();
  assert.deepEqual(Object.keys(broken), ['ok', 'errors', 'inForce']);
  assert.deepEqual([broken.ok, broken.inForce], [false, loaded.manifest]);
  assert.deepEqual(reported.filter((event) => event.event === 'folder-failed').at(-1), { event: 'folder-failed', lines: broken.errors, inForce: loaded.manifest });
  assert.equal(host.status().scene, loaded.manifest);

  // It was told its one node, and tries it again by itself; nothing it reported is an event the command line does not know.
  assert.deepEqual(made.log[0], ['connectNode', 0, node.url]);
  for (const event of reported) assert.ok(['folder-failed', 'scene-loaded', 'node-lost'].includes(event.event), event.event);

  const stopped = host.stop();
  assert.equal(host.stop(), stopped);
  await stopped;
  const ends = made.log.map(([called]) => called).filter((called) => called === 'stop' || called === 'close');
  assert.deepEqual(ends, ['stop', 'close']);
  const connects = made.connects()[0];
  await new Promise((resolve) => setTimeout(resolve, 700));
  assert.equal(made.connects()[0], connects, 'a host that has stopped connected again');
  noSeed(JSON.stringify([reported, first, second, broken, loaded]), 'what the host reported or answered');
});

test('a transport that cannot be made is a refusal with status 2, and a host that does not start leaves nothing running', async (t) => {
  const node = await nobody();
  const { options, reported } = await handed(t, [node], { rtc: { bind: '127.0.0.1', port: 47875 } });
  await assert.rejects(
    startHost(options, () => {
      throw new Error('bind: address in use');
    }),
    (error) => {
      assert.ok(error instanceof Refusal);
      assert.deepEqual([error.status, error.message], [2, 'no transport on 127.0.0.1:47875: bind: address in use']);
      return true;
    },
  );
  const refusal = new Refusal('not here', 2);
  await assert.rejects(startHost(options, async () => Promise.reject(refusal)), (error) => error === refusal);

  // Seeds that are none: the world does not start, the transport is stopped and closed, and the error quotes nothing.
  const made = transport();
  const short = { rootSeed: SEEDS.rootSeed.slice(0, 31), deviceSeed: SEEDS.deviceSeed };
  await assert.rejects(startHost({ ...options, identity: short }, () => made), (error) => {
    noSeed(`${error}\n${error?.stack}`, 'what startHost threw');
    assert.ok(!String(error).includes(hexOf(short.rootSeed)), 'what startHost threw quotes the seed it was given');
    return true;
  });
  assert.deepEqual(made.log.at(-1), ['close']);
  assert.deepEqual(made.connects(), [], 'a host that did not start connected to a node');
  assert.deepEqual(reported, []);
});

test('a host whose certificate has three days left or fewer says so once, on the way a person reads', async (t) => {
  const realNow = Date.now;
  t.after(() => void (Date.now = realNow));
  // A host makes its certificate when it starts, for thirty days. The clock is moved on between that and
  // the host's first look at it, which is when the transport is started.
  const started = async (days) => {
    const node = await nobody();
    const { options, reported, warned } = await handed(t, [node]);
    const made = transport();
    const start = made.start.bind(made);
    made.start = (events) => {
      const moved = realNow() + days * DAY_MS;
      Date.now = () => moved;
      start(events);
    };
    const host = await startHost(options, () => made);
    await host.stop();
    Date.now = realNow;
    return { warned, reported };
  };
  assert.deepEqual((await started(26)).warned, []);
  const soon = await started(28);
  assert.equal(soon.warned.length, 1);
  assert.match(soon.warned[0], /^the host's certificate runs out in 4[78] hours: start the host again before then, which makes a new one$/);
  const over = await started(31);
  assert.deepEqual(over.warned, ["the host's certificate has run out, and nodes and visitors refuse it: start the host again"]);
  for (const line of [...soon.warned, ...over.warned]) assert.ok(!line.includes('\n'));
  noSeed(JSON.stringify([soon, over]), 'a warning');
});

test('a claim that cannot pass is reported once with its reason and no time to try again, and the transport is asked for the address and port given', { skip: NO_NODE }, async (t) => {
  const node = await startNode(t);
  // A box that reaches over the edge of its cell is no block's box.
  const { options, reported, warned } = await handed(t, [node.address], {
    box: [60, 60, 10, 10, 5],
    at: [62, 62],
    // The limit is only handed on here: nothing in this test measures what it does.
    uploadBytesPerSecond: 64 * 1024,
    rtc: { bind: '127.0.0.1', port: 47876 },
  });
  const made = transport();
  let asked;
  const host = await startHost(options, (rtc) => {
    asked = rtc;
    return made;
  });
  t.after(() => host.stop());
  assert.deepEqual(asked, { bind: '127.0.0.1', port: 47876 });
  // The state machine refuses such a box by itself, whether or not it has signed in.
  await until(() => ['block-refused', 'node-ready'].every((name) => reported.some((event) => event.event === name)));
  const ready = reported.find((event) => event.event === 'node-ready');
  assert.deepEqual(ready, { event: 'node-ready', node: node.id });
  const refused = reported.find((event) => event.event === 'block-refused');
  assert.deepEqual(Object.keys(refused), ['event', 'reason', 'retryMs']);
  assert.deepEqual(refused, { event: 'block-refused', reason: 'out-of-bounds', retryMs: null });
  assert.equal(JSON.stringify(refused), '{"event":"block-refused","reason":"out-of-bounds","retryMs":null}');
  const now = host.status();
  assert.deepEqual(now.nodes, [{ id: node.id, url: node.url, ready: true }]);
  assert.deepEqual(now.block, { box: [60, 60, 10, 10, 5], maxVisitors: 4, live: false });
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.equal(reported.filter((event) => event.event === 'block-refused').length, 1);
  assert.deepEqual(warned, []);
  await host.stop();
  assert.deepEqual(made.log.at(-1), ['close']);
  noSeed(JSON.stringify([reported, now]), 'what the host reported or answered');
});
