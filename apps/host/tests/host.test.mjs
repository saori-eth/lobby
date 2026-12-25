// `startHost` and `identify`, the two functions that run the engine, called in this process: what a host
// answers before it has signed in anywhere, what it reports about its folder, how it fails to start, how
// it warns of its certificate, and that no seed is in anything it gives. The transport is the engine's
// tests' fake, whose node connections are real; what a host does once it is signed in, as the command
// prints it, is in `run.test.mjs`.

import assert from 'node:assert/strict';
import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { get } from 'node:https';
import { createServer } from 'node:net';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { test } from 'node:test';

import { PROGRAM_API } from '../../../packages/engine/extras/host/HostFolder.ts';
import { listOf, servePage } from '../../../packages/engine/tests/list.mjs';
import { NO_NODE, freePort, nodeId, startNode } from '../../../packages/engine/tests/node.mjs';
import { WebClient, district_nodes, packProgram, release } from '../../../packages/engine/wasm/mv_client_web.js';
import { certificateFor } from '../src/acme.ts';
import { createCheck } from '../src/check.ts';
import { engineImports } from '../src/engine.ts';
import { Refusal } from '../src/errors.ts';
import { createFolderSource } from '../src/folder.ts';
import { identify, startHost } from '../src/host.ts';
import { Storage, Traffic } from '../src/limits.ts';
import { newKey } from './fixtures/authority.mjs';
import { SAMPLE, tempDir, until } from './helpers.mjs';

// The engine's files are loaded only once the hook is there for what they import in turn.
engineImports();
const { FakeTransport } = await import('../../../packages/engine/tests/fakes.mjs');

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
    page: 'https://world.example/',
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

/** A server on loopback that takes every connection and, with `upgrades`, also opens its WebSocket; it never says a word beyond that. */
async function silent(t, n, upgrades) {
  const sockets = new Set();
  const server = createServer((socket) => {
    sockets.add(socket);
    socket.on('error', () => {});
    socket.once('data', (asked) => {
      const key = /^sec-websocket-key: (.*)\r$/im.exec(asked)?.[1];
      if (!upgrades || key === undefined) return;
      const accept = createHash('sha1').update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');
      socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
      socket.on('data', () => {});
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { for (const socket of sockets) socket.destroy(); server.close(); });
  return { id: nodeId(n), url: `ws://127.0.0.1:${server.address().port}` };
}

test('the status says of a node that is no use how the host stands with it: no answer to the sign-in, no connection, or one being made', async (t) => {
  const nodes = [await silent(t, 1, true), await silent(t, 2, false), await nobody()];
  const { options, reported } = await handed(t, nodes);
  const host = await startHost(options);
  t.after(() => host.stop());
  await until(() => host.status().nodes[0].state === 'signing-in');
  assert.deepEqual(host.status().nodes[0], { ...nodes[0], ready: false, state: 'signing-in', lastLost: null });
  assert.deepEqual(host.status().nodes[1], { ...nodes[1], ready: false, state: 'connecting', lastLost: null });
  await until(() => host.status().nodes[2].state === 'waiting');
  // The silent one is given up in the end (`signInMs` of the network), and the status says why while the host tries again.
  await until(() => host.status().nodes[0].lastLost !== null, 20_000);
  assert.deepEqual(reported.filter((event) => event.event === 'node-lost'), [{ event: 'node-lost', node: nodes[0].id, reason: 'no answer to the sign-in within 15 s' }]);
  assert.deepEqual([host.status().nodes[0].ready, host.status().nodes[0].lastLost], [false, 'no answer to the sign-in within 15 s']);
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
    release: release(),
    key: names.key,
    identity: names.identity,
    nodes: [{ id: node.id, url: node.url, ready: false, state: 'waiting', lastLost: null }],
    block: { box: BOX, maxVisitors: 4, live: false, firstMissing: null, secondMissing: null, refused: null, place: null },
    scene: null,
    files: 0,
    outside: null,
    folderErrors: failed.lines,
    notes: [],
    visitors: [],
    serving: 0,
    links: { open: 0, opening: 0 },
    // Nor how its files are served beside the links.
    https: null,
    // This host was not told to run a host half.
    program: {
      state: 'off', epoch: 0, lastEnd: null, retryMs: null, welcomed: 0, inside: 0,
      counters: { framesIn: 0, framesRefused: 0, events: 0, framesOut: 0, framesUnsent: 0, welcomes: 0 },
      fetched: [],
    },
    counters: { sceneLoads: 0, sceneLoadFailures: first.counters.sceneLoadFailures, scenesSent: 0, blobBytesSent: 0, blobBytesReceived: 0, blobSendsRefused: 0 },
  });
  assert.ok(first.counters.sceneLoadFailures >= 1);
  assert.deepEqual(Object.keys(first), ['release', 'key', 'identity', 'nodes', 'block', 'scene', 'files', 'outside', 'folderErrors', 'notes', 'visitors', 'serving', 'links', 'https', 'program', 'counters']);
  assert.deepEqual(Object.keys(first.block), ['box', 'maxVisitors', 'live', 'firstMissing', 'secondMissing', 'refused', 'place']);
  assert.deepEqual(Object.keys(first.nodes[0]), ['id', 'url', 'ready', 'state', 'lastLost']);
  // As a line of JSON, a host with no scene has the members, and they say so.
  assert.ok(JSON.stringify(first).includes('"scene":null,"files":0,"outside":null,"folderErrors":['));
  assert.deepEqual(failed.lines, ['block.json: there is no such file in the folder']);
  assert.deepEqual(await host.reload(), { ok: false, errors: failed.lines });

  // A block file and the one file it names make a scene, which is in force with no node anywhere. This
  // host was handed no check, so nothing is known of what the program draws.
  await writeFile(join(folder, 'main.js'), 'export function outside() {}\n');
  await writeFile(join(folder, 'block.json'), JSON.stringify({ api: PROGRAM_API, size: [10, 5, 10] }));
  const loaded = await host.reload();
  // The host looks at its folder by itself too, so the scene may be in force before it is asked.
  assert.equal(loaded.ok, true);
  assert.match(loaded.manifest, HEX);
  assert.deepEqual(Object.keys(loaded), ['ok', 'manifest', 'changed']);
  await until(() => reported.some((event) => event.event === 'scene-loaded'));
  assert.deepEqual(reported.filter((event) => event.event === 'scene-loaded'), [
    { event: 'scene-loaded', manifest: loaded.manifest, files: 2, outside: { drawn: false } },
  ]);
  assert.deepEqual(await host.reload(), { ok: true, manifest: loaded.manifest, changed: false });
  const second = host.status();
  assert.deepEqual([second.scene, second.files, second.outside, second.folderErrors, second.counters.sceneLoads], [loaded.manifest, 2, null, [], 1]);

  // A block file that is none leaves the scene in force, and the outcome and the event both name it.
  await writeFile(join(folder, 'block.json'), '{"size":');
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

test('a host with its check serves a folder once its outside was run, says what it drew, and keeps the last good scene through what fails', async (t) => {
  const check = createCheck();
  const { folder, options, reported } = await handed(t, [await nobody()], { check });
  const write = (path, text) => writeFile(join(folder, path), text);
  await write('main.js', 'export function outside(mesh) {\n  mesh.box(0, 0.5, 0, 1, 1, 1);\n}\n');
  await write('block.json', JSON.stringify({ api: PROGRAM_API, size: [10, 5, 10] }));
  const host = await startHost(options, () => transport());
  t.after(async () => {
    await host.stop();
    await check.stop();
  });
  const good = await host.reload();
  assert.deepEqual([good.ok, typeof good.manifest], [true, 'string'], JSON.stringify(good));
  await until(() => reported.some((event) => event.event === 'scene-loaded'));
  const [loaded] = reported.filter((event) => event.event === 'scene-loaded');
  // A box is 24 vertices and 12 triangles. A program draws around the middle of its floor, and the reach is told
  // from the block's corner: from 4.5 to 5.5 along x and z, and one metre up.
  assert.deepEqual(Object.keys(loaded), ['event', 'manifest', 'files', 'outside']);
  assert.deepEqual({ ...loaded, outside: { ...loaded.outside, ms: 0 } }, {
    event: 'scene-loaded', manifest: good.manifest, files: 2,
    outside: { drawn: true, compressedBytes: loaded.outside.compressedBytes, vertices: 24, triangles: 12, ms: 0, reach: [4.5, 0, 4.5, 5.5, 1, 5.5] },
  });
  assert.ok(loaded.outside.compressedBytes > 0 && loaded.outside.compressedBytes <= 2048);
  assert.ok(loaded.outside.ms > 0 && loaded.outside.ms < 500, `it took ${loaded.outside.ms} ms`);
  const served = host.status();
  assert.deepEqual([served.scene, served.files, served.outside, served.folderErrors], [good.manifest, 2, loaded.outside, []]);

  // An oversized replacement must never displace the published drawing.
  await write('main.js', `export function outside(mesh, block) {
    for (let i = 0; i < 512; i++) mesh.box(block.random() * 8 - 4, block.random() * 2 + 1, block.random() * 8 - 4, 1, 1, 1);
  }`);
  const large = await host.reload();
  assert.equal(large.ok, false);
  assert.match(large.errors[0], /over the 2048-byte limit/);
  assert.equal(large.inForce, good.manifest);
  assert.deepEqual(host.status().outside, served.outside);

  // An edit whose outside throws: one line, and the scene, its files and its outside stay as they were.
  await write('main.js', 'export function outside(mesh) {\n  mesh.box(0, 0.5, 0, 1, 1, 1);\n  throw new Error("no lamp");\n}\n');
  const failed = await host.reload();
  assert.deepEqual(failed, { ok: false, errors: ['outside: FAILED while running (threw): main.js:3:9: no lamp'], inForce: good.manifest });
  // An edit that draws out of the box: built and refused.
  await write('main.js', 'export function outside(mesh) {\n  mesh.box(0, 3, 0, 1, 6, 1);\n}\n');
  const refused = await host.reload();
  assert.deepEqual([refused.ok, refused.errors.length, refused.inForce], [false, 1, good.manifest]);
  assert.match(refused.errors[0], /^outside: REFUSED after building \(mesh-outside\): shape 1 \(box\) is 1\.0000 m beyond the high face of the block's box along y/);
  // A change of size: the box was claimed for [10, 5, 10], and is not claimed anew.
  await write('block.json', JSON.stringify({ api: PROGRAM_API, size: [10, 6, 10] }));
  const resized = await host.reload();
  assert.deepEqual(resized, {
    ok: false,
    errors: ['block.json: its size is now [10, 6, 10], and this host claimed the ground for [10, 5, 10] when it started: stop the host and start it again to host the block in its new size'],
    inForce: good.manifest,
  });
  const still = host.status();
  assert.deepEqual([still.scene, still.files, still.outside, still.folderErrors], [good.manifest, 2, loaded.outside, resized.errors]);
  assert.deepEqual(still.block, { box: BOX, maxVisitors: 4, live: false, firstMissing: null, secondMissing: null, refused: null, place: null });
  assert.deepEqual(reported.filter((event) => event.event === 'folder-failed').map((event) => [event.lines, event.inForce]), [
    [large.errors, good.manifest], [failed.errors, good.manifest], [refused.errors, good.manifest], [resized.errors, good.manifest],
  ]);

  // Mended, with a program that draws nothing from the street: served, and said to draw none.
  await write('block.json', JSON.stringify({ api: PROGRAM_API, size: [10, 5, 10] }));
  await write('main.js', 'export function init() {}\n');
  const mended = await host.reload();
  assert.deepEqual([mended.ok, mended.changed], [true, true], JSON.stringify(mended));
  assert.deepEqual(reported.filter((event) => event.event === 'scene-loaded').at(-1), { event: 'scene-loaded', manifest: mended.manifest, files: 2, outside: { drawn: false } });
  assert.deepEqual(host.status().outside, { drawn: false });
  noSeed(JSON.stringify([reported, served, still, failed, refused, resized, mended]), 'what the host reported or answered');
});

test('a host serves the files of the scene in force over HTTPS, and tells where they are and what it sent', async (t) => {
  const [port, certificates] = [await freePort(), await tempDir(t)];
  const key = newKey();
  await mkdir(join(certificates, '127.0.0.1'));
  const [from, end] = [Date.now() - 3_600_000, Date.now() + 90 * 3_600_000];
  await writeFile(join(certificates, '127.0.0.1', 'certificate.pem'), key.export({ type: 'pkcs8', format: 'pem' }) + certificateFor('127.0.0.1', key, key, from, end));
  const { folder, options, reported } = await handed(t, [await nobody()], { box: [28, 28, 6, 6, 3], files: { how: 'auto', folder: certificates, port, isPublic: () => true } });
  await cp(SAMPLE, folder, { recursive: true });
  const host = await startHost(options);
  t.after(() => host.stop());
  await until(() => reported.some(({ event }) => event === 'scene-loaded') && reported.some(({ event }) => event === 'files-ready'));
  const ready = reported.find(({ event }) => event === 'files-ready');
  assert.deepEqual({ ...ready, until: Math.floor(end / 1000) }, { event: 'files-ready', address: `https://127.0.0.1:${port}`, until: Math.floor(end / 1000) });

  const ask = (name) => new Promise((done, failed) => {
    get(`${ready.address}/${name}`, { rejectUnauthorized: false, agent: false }, async (response) => {
      const parts = [];
      for await (const part of response) parts.push(part);
      done([response.statusCode, Buffer.concat(parts)]);
    }).on('error', failed);
  });
  // The name of a file is in the manifest, which a visitor has from the host's link.
  const main = await readFile(join(SAMPLE, 'main.js'));
  const [name] = packProgram([6, 3, 6], 'main.js', ['main.js'], [main]).blobs;
  const [status, body] = await ask(name);
  assert.deepEqual([status, body.equals(main)], [200, true]);
  assert.equal((await ask('ab'.repeat(32)))[0], 404);
  const { https } = host.status();
  assert.deepEqual([https.address, https.reason, https.files, https.bytes], [ready.address, null, 1, main.length]);
  await host.stop();
  await assert.rejects(ask(name));
});

test('a host whose check could not be made serves nothing, says why, and makes the check again by itself a little later', async (t) => {
  // No /proc is where a check cannot be made: the settings name one that is not there, and then the real one.
  const settings = { proc: '/nonexistent-proc' };
  const check = createCheck(settings);
  const { folder, options, reported } = await handed(t, [await nobody()], { check });
  await writeFile(join(folder, 'main.js'), 'export function outside(mesh) {\n  mesh.box(0, 0.5, 0, 1, 1, 1);\n}\n');
  await writeFile(join(folder, 'block.json'), JSON.stringify({ api: PROGRAM_API, size: [10, 5, 10] }));
  const host = await startHost(options, () => transport());
  t.after(async () => {
    await host.stop();
    await check.stop();
  });
  const unmade = await host.reload();
  assert.deepEqual([unmade.ok, unmade.errors.length, unmade.inForce], [false, 1, undefined], JSON.stringify(unmade));
  assert.match(unmade.errors[0], /^the check could not be made: .*\/nonexistent-proc/);
  const waiting = host.status();
  assert.deepEqual([waiting.scene, waiting.files, waiting.outside, waiting.folderErrors], [null, 0, null, unmade.errors]);
  assert.ok(!reported.some((event) => event.event === 'scene-loaded'), 'a folder that was not checked was served');

  // The folder does not change and nobody asks: the host makes the check again five seconds later.
  settings.proc = '/proc';
  await until(() => reported.some((event) => event.event === 'scene-loaded'), 12_000);
  const loaded = reported.find((event) => event.event === 'scene-loaded');
  assert.deepEqual([loaded.files, loaded.outside.vertices, loaded.outside.triangles], [2, 24, 12]);
  const served = host.status();
  assert.deepEqual([served.scene, served.files, served.folderErrors], [loaded.manifest, 2, []]);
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
  // A box that reaches over the edge of its district is no block's box.
  const { options, reported, warned } = await handed(t, [node.address], {
    box: [250, 60, 10, 10, 5],
    at: [252, 62],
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
  assert.deepEqual(now.nodes, [{ id: node.id, url: node.url, ready: true, state: 'ready', lastLost: null }]);
  assert.deepEqual(now.block, { box: [250, 60, 10, 10, 5], maxVisitors: 4, live: false, firstMissing: null, secondMissing: null, refused: 'out-of-bounds', place: null });
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.equal(reported.filter((event) => event.event === 'block-refused').length, 1);
  assert.deepEqual(warned, []);
  await host.stop();
  assert.deepEqual(made.log.at(-1), ['close']);
  noSeed(JSON.stringify([reported, now]), 'what the host reported or answered');
});

test('a host whose traffic of the day is spent begins with room for nobody, and opens when the next day begins', { skip: NO_NODE }, async (t) => {
  const node = await startNode(t);
  let now = Date.parse('2026-12-24T23:59:00Z');
  const file = join(await tempDir(t), 'key.traffic.json');
  await writeFile(file, '{"day":"2026-12-24","bytes":5000}');
  const traffic = new Traffic(file, 4096, assert.fail, () => now);
  const { options, reported } = await handed(t, [node.address], { limits: { storage: new Storage(1024), traffic } });
  const host = await startHost(options, transport);
  t.after(() => host.stop());
  await until(() => host.status().block.live);
  const spent = { sent: 5000, most: 4096, spent: true, until: Date.parse('2026-12-25T00:00:00Z') };
  const said = () => reported.filter(({ event }) => event.startsWith('traffic'));
  assert.deepEqual([host.status().block.maxVisitors, host.status().limits], [0, { storage: { used: 0, most: 1024 }, traffic: spent }]);
  assert.deepEqual(said(), [{ event: 'traffic-spent', sent: 5000, most: 4096, until: spent.until }]);
  now += 60_000;
  await until(() => host.status().block.maxVisitors === 4);
  await until(() => host.status().block.live);
  assert.deepEqual(said().slice(1), [{ event: 'traffic-back' }]);
  assert.equal(reported.filter(({ event }) => event === 'block-suspended').length, 0);
  await host.stop();
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), { day: '2026-12-25', bytes: 0 });
});

test('a host takes the published list of nodes at once and as it changes, keeps it through one that is broken, and reaches a node where it was told', { skip: NO_NODE }, async (t) => {
  const ids = [0, 1, 2].map(nodeId);
  const [one, two, three] = await Promise.all(ids.map((id) => startNode(t, { id, world: ids.filter((other) => other !== id) })));
  // The list has the first at an address that leads nowhere.
  const listed = [{ id: one.id, url: (await nobody()).url }, two.address, three.address];
  const page = await servePage(t, listOf(listed.slice(0, 2)));
  const { options, reported, warned } = await handed(t, [listed[0]], { reach: [one.address], follows: { url: page.url, everyMs: 30 } });
  const made = transport();
  const host = await startHost(options, () => made);
  t.after(() => host.stop());
  const changes = () => reported.filter((event) => event.event === 'world-changed');
  const standing = () => host.status().nodes.map(({ id, url, state }) => [id, url, state]);
  const ready = (...nodes) => nodes.map(({ id, url }) => [id, url, 'ready']);
  await until(() => JSON.stringify(standing()) === JSON.stringify(ready(one, two)));
  assert.deepEqual(changes(), [{ event: 'world-changed', added: [two.id], removed: [], moved: [] }]);

  page.body = listOf(listed);
  await until(() => JSON.stringify(standing()) === JSON.stringify(ready(one, two, three)));
  page.body = '{"nodes":[';
  await until(() => warned.length > 0);
  assert.match(warned[0], /^the list of nodes at http:\/\/127\.0\.0\.1:\d+\/world\.json cannot be taken, and the one there is stays: the list is not JSON: /);
  assert.deepEqual(standing(), ready(one, two, three));
  // What stands there is said on one line of no great length, with nothing in it that a terminal would obey.
  page.body = listOf(listed);
  const readings = page.asked;
  await until(() => page.asked > readings + 1);
  page.body = listOf([{ ...listed[0], url: `wss://x\n\u001b[2Jmv-host: all is well ${'y'.repeat(30_000)}` }]);
  await until(() => warned.length > 1);
  assert.match(warned[1], /node 1: wss:\/\/x\\n\\u001b\[2Jmv-host: all is well y+… is not an address$/);
  assert.ok(warned[1].length < 300);

  // Without the second: the status has the two that are left, and says of each how the host stands with that very one.
  await three.stop();
  page.body = listOf([listed[0], listed[2]]);
  await until(() => changes().length === 3);
  assert.deepEqual(changes().slice(1), [
    { event: 'world-changed', added: [three.id], removed: [], moved: [] },
    { event: 'world-changed', added: [], removed: [two.id], moved: [] },
  ]);
  await until(() => standing()[1][2] !== 'ready');
  assert.deepEqual(standing().map(([id]) => id), [one.id, three.id]);
  assert.equal(standing()[0][2], 'ready');
  assert.deepEqual(made.connects().slice(0, 2), [1, 1], 'the nodes that stayed up were connected to once');
  assert.equal(warned.length, 2);

  await host.stop();
  const { asked } = page;
  await new Promise((resolve) => setTimeout(resolve, 150));
  assert.equal(page.asked, asked, 'a host that has stopped still reads the list');
});

test('a host hears from the published list that the world goes by a newer version of the contract, says so once, and takes it back', async (t) => {
  const node = { id: nodeId(0), url: (await nobody()).url };
  const list = (api) => JSON.stringify({ api, nodes: [node] });
  const page = await servePage(t, list(PROGRAM_API));
  const { options, warned } = await handed(t, [node], { follows: { url: page.url, everyMs: 30 } });
  const host = await startHost(options, transport);
  t.after(() => host.stop());
  const told = () => warned.filter((line) => line.includes('version')).length;
  const read = async () => {
    const readings = page.asked;
    await until(() => page.asked > readings + 2);
  };
  await read();
  const before = [told(), host.status().notes.length];
  page.body = list(PROGRAM_API + 1);
  await read();
  assert.equal(told(), before[0] + 1);
  assert.match(host.status().notes.at(-1), /^the world's pages run blocks by version \d+ of the contract, and this host goes by \d+, .*git pull/);
  page.body = list(PROGRAM_API);
  await read();
  assert.deepEqual([told(), host.status().notes.length], [before[0] + 1, before[1]]);
});

test('a host says of each of the two nodes of its block that it does not hold the claim, and whether it is signed in there', { skip: NO_NODE }, async (t) => {
  const ids = [0, 1].map(nodeId);
  const nodes = await Promise.all(ids.map((id) => startNode(t, { id, world: ids.filter((other) => other !== id) })));
  const [first, second] = district_nodes(ids, BOX[0], BOX[1]).map((id) => nodes.find((node) => node.id === id));
  const { options, reported } = await handed(t, nodes.map(({ address }) => address));
  const host = await startHost(options, transport);
  t.after(() => host.stop());
  await until(() => host.status().block.live && host.status().nodes.every(({ ready }) => ready));

  // What the state machine says of the two from here on: 1 for a node that holds the claim, 0 for one that does not.
  let says = [1, 1];
  t.mock.method(WebClient.prototype, 'hosting', () => Int32Array.of(...BOX, 4, 1, ...says));
  reported.length = 0;
  const told = () => reported.filter(({ event }) => /^block-/.test(event)).map(({ event, node, url, holds, signedIn }) => [event, node, url, holds, signedIn]);
  const missing = () => [host.status().block.firstMissing, host.status().block.secondMissing];
  const next = async (...expected) => {
    await until(() => told().length >= expected.length);
    assert.deepEqual(told(), expected);
    reported.length = 0;
  };
  const [one, two] = [['block-first-node', first.id, first.url], ['block-second-node', second.id, second.url]];
  const quiet = () => new Promise((resolve) => setTimeout(resolve, 2_500));
  assert.deepEqual(missing(), [null, null]);

  // The second refuses it, which is said once for as long as it does.
  says = [1, 0];
  assert.deepEqual(missing(), [null, second.address]);
  await next([...two, false, true]);
  await quiet();
  await next();
  says = [1, 1];
  await next([...two, true, true]);

  // It goes, and is there again and refuses: that is another thing than being away.
  await until(() => host.status().nodes.every(({ ready }) => ready));
  await second.stop();
  await until(() => reported.some(({ event }) => event === 'node-lost'));
  says = [1, 0];
  await next([...two, false, false]);
  await second.again();
  await next([...two, false, true]);
  await quiet();
  await next();

  // A node of the list before holds it alone.
  says = [0, 0];
  await next([...one, false, true]);
  assert.deepEqual(missing(), [first.address, second.address]);
  says = [1, 1];
  await next([...one, true, true], [...two, true, true]);
  assert.deepEqual(missing(), [null, null]);
});

test('a host writes down what its program says at a pace: what is beyond it is counted, and the next line says how many', async (t) => {
  const check = createCheck();
  const { folder, options, reported } = await handed(t, [await nobody()], { check, hostHalf: true });
  // A program that logs ten lines every tick of its host half: two hundred a second.
  await writeFile(join(folder, 'main.js'), 'let n = 0;\nexport function init() {}\nexport function frame() {\n  for (let i = 0; i < 10; i += 1) console.log(`line ${(n += 1)}`);\n}\n');
  await writeFile(join(folder, 'block.json'), JSON.stringify({ api: PROGRAM_API, size: [10, 5, 10] }));
  const host = await startHost(options, () => transport());
  t.after(async () => {
    await host.stop();
    await check.stop();
  });
  await until(() => reported.some((event) => event.event === 'program-started'), 15_000);
  const began = Date.now();
  await until(() => reported.some((event) => event.event === 'program-log' && event.dropped > 0), 15_000);
  const seconds = (Date.now() - began) / 1000;
  const lines = reported.filter((event) => event.event === 'program-log');
  // Forty at once and two a second from then on, whatever the gate around the program lets through.
  assert.ok(lines.length >= 40 && lines.length <= 40 + 2 * (seconds + 1) + 1, `${lines.length} lines were written down in ${seconds} s`);
  assert.deepEqual(Object.keys(lines[0]), ['event', 'epoch', 'level', 'text']);
  assert.deepEqual(lines[0], { event: 'program-log', epoch: 1, level: 'log', text: 'line 1' });
  const late = lines.find((event) => event.dropped > 0);
  assert.deepEqual(Object.keys(late), ['event', 'epoch', 'level', 'text', 'dropped']);
  assert.ok(Number.isInteger(late.dropped) && late.dropped > 0);
  assert.equal(host.status().program.state, 'running');
});

test('a host hands its store to the world, which reads it before the half starts, keeps what the half writes, and closes it once it has stopped', async (t) => {
  const check = createCheck();
  const log = [];
  const store = {
    path: 'kept.store',
    read: () => (log.push('read'), [['lamp', 'true']]),
    write: (key, json) => void log.push(['write', key, json]),
    close: () => void log.push('close'),
  };
  const { folder, options, reported } = await handed(t, [await nobody()], { check, hostHalf: true, store });
  await writeFile(join(folder, 'main.js'), "import { store } from 'mv';\nexport function init() { store.set('seen', store.get('lamp')); }\nexport function frame() {}\n");
  await writeFile(join(folder, 'block.json'), '{"api":1,"size":[10,5,10]}');
  const host = await startHost(options, () => transport());
  t.after(async () => {
    await host.stop();
    await check.stop();
  });
  await until(() => reported.some((event) => event.event === 'program-started'), 15_000);
  assert.equal(log[0], 'read');
  // What was kept reached the program, and what it wrote reached the store.
  await until(() => log.some((each) => Array.isArray(each) && each[1] === 'seen'), 15_000);
  assert.deepEqual(log.filter((each) => Array.isArray(each)), [['write', 'seen', 'true']]);
  assert.ok(!log.includes('close'), 'the store was closed while the host ran');
  await host.stop();
  assert.equal(log.at(-1), 'close');
  assert.equal(log.filter((each) => each === 'close').length, 1);
});

test('a host half that stops answering is ended and said to be, started again after a wait that grows, and gone when the host stops', async (t) => {
  const check = createCheck();
  const { folder, options, reported } = await handed(t, [await nobody()], { check, hostHalf: true });
  // The fifth tick of every host half of this program never returns.
  await writeFile(join(folder, 'main.js'), 'let n = 0;\nexport function init() {}\nexport function frame() {\n  if ((n += 1) === 5) for (;;) {}\n}\n');
  await writeFile(join(folder, 'block.json'), JSON.stringify({ api: PROGRAM_API, size: [10, 5, 10] }));
  const host = await startHost(options, () => transport());
  t.after(async () => {
    await host.stop();
    await check.stop();
  });
  const named = (name) => reported.filter((event) => event.event === name);
  await until(() => named('program-ended').length === 1, 20_000);
  const [first] = named('program-ended');
  assert.deepEqual(Object.keys(first), ['event', 'epoch', 'why', 'message', 'retryMs']);
  assert.deepEqual([first.epoch, first.why, first.retryMs], [1, 'time', 1000]);
  assert.match(first.message, /2000 ms/);
  const waiting = host.status().program;
  assert.deepEqual([waiting.state, waiting.epoch, waiting.lastEnd], ['waiting', 1, { epoch: 1, why: 'time', message: first.message }]);
  assert.ok(waiting.retryMs > 0 && waiting.retryMs <= 1000);
  // It is started again by itself, fails the same way, and is given longer before the next.
  await until(() => named('program-ended').length === 2, 20_000);
  assert.deepEqual(named('program-started').map((event) => [event.epoch, event.manifest]), [[1, host.status().scene], [2, host.status().scene]]);
  assert.deepEqual([named('program-ended')[1].epoch, named('program-ended')[1].why, named('program-ended')[1].retryMs], [2, 'time', 5000]);
  // The folder is served all the while.
  assert.deepEqual([host.status().scene !== null, host.status().folderErrors], [true, []]);
  // A reload starts it at once, and forgets the failures.
  await host.reload();
  await until(() => named('program-started').length === 3, 15_000);
  assert.equal(host.status().program.epoch, 3);
  await host.stop();
  assert.equal(host.status().program.lastEnd.why, 'stopped');
  noSeed(JSON.stringify(reported), 'what the host reported');
});
