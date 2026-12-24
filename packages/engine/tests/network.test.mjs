// What the network system promises a block's host, and that it still keeps what it promises a page. Run
// it with `node --test 'packages/engine/tests/*.test.mjs'`.
//
// The state machine here is the real one (../wasm), and it signs in to a real node: each test starts a
// private `mv-node` on a loopback port of its own (./node.mjs), and fails if the node is not built: only
// MV_NO_NODE=1 skips it.
// Only the links are faked (`FakeTransport` in ./fakes.mjs), so a host and its visitors are worlds in this
// one process that link through nothing, and what crosses between them is everything a real link carries.

import './resolve-ts.mjs';

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempDisposableSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { FakeFolder, FakeHub, FakeTransport } from './fakes.mjs';
import { NO_NODE, built, nodeId, startNode } from './node.mjs';

// Imported only now, so that the hook of ./resolve-ts.mjs is there for what these import in turn.
const { System } = await import('../systems/System.ts');
const { World } = await import('../World.ts');
const { HostBlock } = await import('../systems/HostBlock.ts');
const { HostPrograms } = await import('../systems/HostPrograms.ts');
const { Network } = await import('../systems/Network.ts');
const { HostTicker } = await import('../systems/HostTicker.ts');
const { createHostWorld } = await import('../createHostWorld.ts');
const { createNodeTransport } = await import('../extras/transport/NodeTransport.ts');
const { browserTransport } = await import('../extras/transport/BrowserTransport.ts');
const { createBlockFormat } = await import('../extras/host/HostFolder.ts');
const { MAX_VOICE_BYTES } = await import('../extras/voice/VoiceNetwork.ts');
const clientModule = await import('../wasm/mv_client_web.js');

/** The bytes of the client state machine's module, as a host hands them over. */
const WASM = new Uint8Array(readFileSync(new URL('../wasm/mv_client_web_bg.wasm', import.meta.url)));
clientModule.initSync({ module: WASM });

/** A host that leaves and lets its process end: see the file. */
const LEAVING_HOST = fileURLToPath(new URL('./fixtures/leaving-host.mjs', import.meta.url));

/** The times a test's networks wait before they connect again, short so that a test sees several attempts. */
const RECONNECT = { minMs: 20, maxMs: 80 };

/** The box every test's host claims, the cap it claims with, and a place inside the box. */
const BOX = [25, 25, 10, 10, 5];
const CAP = 4;
const INSIDE = [28, 30];

const DAY_MS = 24 * 60 * 60 * 1000;

/** A seed of 32 bytes that are all `byte`. */
const seed = (byte) => new Uint8Array(32).fill(byte);

/** The seeds of the client number `n` of a test: a person and a device of their own. */
const seeds = (n) => ({ rootSeed: seed(2 * n + 1), deviceSeed: seed(2 * n + 2) });

const hexOf = (bytes) => Buffer.from(bytes).toString('hex');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Resolves once `test()` is true, asked every 5 ms, or fails after `ms` saying `what` did not happen. */
async function until(what, test, ms = 15_000) {
  const end = Date.now() + ms;
  while (!test()) {
    if (Date.now() > end) throw new Error(`gave up waiting until ${what}`);
    await sleep(5);
  }
}

/** The pose of a figure that stands at `x`, `z`: 29 numbers, as the network takes them. */
function poseAt([x, z]) {
  const pose = new Float32Array(29);
  pose.set([x, 0, z]);
  pose.set([x, 1.6, z], 6);
  pose[12] = 1;
  return pose;
}

/**
 * Has the figure of `network` sway about `x`, `z` by two centimetres until the test is over, so that its
 * poses go out as often as those of somebody who walks: one that stands still sends one a second.
 */
function sway(t, network, [x, z]) {
  let aside = 0;
  const timer = setInterval(() => network.setPose(poseAt([x + (aside = 0.02 - aside), z])), 25);
  t.after(() => clearInterval(timer));
}

/** The same for a host, whose poses go out as often as that only to the `visitors` it has a section for. */
function swayAsHost(t, network, at, visitors) {
  sway(t, network, at);
  network.setSection(Uint8Array.of(1), visitors.map((visitor) => visitor.network.key));
}

/** Everything `system` emits under `names` from now on, each as its name and what came with it. */
function record(system, names) {
  const log = [];
  for (const name of names) {
    system.on(name, (...given) => log.push([name, ...given.map((each) => (ArrayBuffer.isView(each) ? Array.from(each) : each))]));
  }
  return log;
}

/**
 * A system that does nothing but write `['started']` to the log it is given when it is started. Registered
 * last, it marks in a log of the network's events the moment every system has been started.
 */
function marker(log, at = () => []) {
  return class Marker extends System {
    start() {
      log.push(['started', ...at()]);
    }
  };
}

/** The events named `name` of a log, without the name. */
const heard = (log, name) => log.filter(([called]) => called === name).map(([, ...given]) => given);

/** The names of a log, in order. */
const names = (log) => log.map(([name]) => name);

const NETWORK_EVENTS = [
  'ready', 'worldChanged', 'failed', 'nodeReady', 'nodeLost', 'nodeRetired', 'peerJoined', 'peerLeft', 'blockSeen', 'blockGone',
  'visitsChanged', 'blockLive', 'blockRefused', 'blockSuspended', 'visitorJoined', 'visitorLeft', 'sceneKnown',
  'sceneComplete', 'sceneGone',
];

/**
 * A world that is the network and nothing else, initialised and ended with the test: a client of the
 * nodes given, which is client number `n` of the test, a host if `host` and else a visitor's. A visitor
 * that is to stand somewhere is given `at`, and hands its pose over a few times a second from then on.
 */
async function client(t, { hub, nodes, n, host = false, at, options = {} }) {
  const world = new World();
  const network = world.register('network', Network);
  const transport = new FakeTransport(hub);
  const log = record(network, NETWORK_EVENTS);
  await world.init({
    transport,
    wasm: WASM,
    identity: seeds(n),
    nodes: nodes.map((node) => node.address),
    reconnect: RECONNECT,
    ...(host ? { client: 'host' } : {}),
    ...options,
  });
  let standing;
  if (at) standing = setInterval(() => network.setPose(poseAt(at)), 25);
  const end = () => {
    clearInterval(standing);
    world.destroy();
  };
  t.after(end);
  return { world, network, transport, log, end };
}

/**
 * The format of a block's folder (../extras/host/HostFolder.ts), packing with the real state machine's module as a
 * host does. The real state machine takes only a real manifest, so the tests that put a scene in force
 * use this and not the fake format.
 */
const FORMAT = createBlockFormat(clientModule.packProgram);

/** A block file for the box the tests claim, whose program is the one file `main`. */
const blockFile = (main) => JSON.stringify({ size: [BOX[2], BOX[4], BOX[3]], main });

/**
 * A host world made by `createHostWorld`, initialised and ended with the test: host number `n` of the
 * test, on the fake transport, serving a folder in memory with `files` in it. It ticks every 10 ms and
 * looks at its folder every 20.
 */
async function host(t, { hub, nodes, n = 0, files = {}, hosting = {}, options = {} }) {
  const world = createHostWorld();
  const transport = new FakeTransport(hub);
  const folder = new FakeFolder();
  for (const [path, text] of Object.entries(files)) folder.write(path, text);
  const log = record(world.network, NETWORK_EVENTS);
  const hosted = record(world.hosting, ['sceneLoaded', 'folderFailed', 'claimRefused']);
  world.register('marker', marker(log));
  await world.init({
    transport,
    wasm: WASM,
    identity: seeds(n),
    client: 'host',
    nodes: nodes.map((node) => node.address),
    reconnect: RECONNECT,
    tickMs: 10,
    hosting: { box: BOX, maxVisitors: CAP, at: [30, 30], folder, format: FORMAT, pollMs: 20, ...hosting },
    ...options,
  });
  let ended = false;
  const end = async () => {
    if (ended) return;
    ended = true;
    world.destroy();
    await world.hosting.left();
  };
  t.after(end);
  return { world, network: world.network, hosting: world.hosting, transport, folder, log, hosted, end };
}

// --- what a world has to give ---

test('a host world is the ticker, the network, the hosting and the host\'s side of the program, in that order, and takes no class', () => {
  const world = createHostWorld();
  assert.deepEqual(world.systems.map((system) => system.constructor), [HostTicker, Network, HostBlock, HostPrograms]);
  assert.deepEqual([world.ticker, world.network, world.hosting, world.hostPrograms], world.systems);
  assert.equal(createHostWorld.length, 0);
});

test('a network refuses options it cannot run with, and says nothing of a seed when it does', async () => {
  const told = new FakeTransport();
  const finding = { start() {}, stop() {} };
  const init = (options) => {
    const world = new World();
    world.register('network', Network);
    return world.init(options);
  };
  await assert.rejects(init({ seed: seed(1) }), /needs the option 'transport'/);
  await assert.rejects(init({ transport: finding }), /'seed' or 'identity'/);
  await assert.rejects(init({ transport: finding, seed: seed(1), nodes: [] }), /needs a transport that connects when it is told/);
  await assert.rejects(init({ transport: told, identity: seeds(0) }), /needs a network that is given 'nodes'/);

  // Seeds that are no seeds, and a node id that is none, fail `init` in a world that gives its identity.
  const [root, device] = [seed(0xc7), seed(0x5e)];
  const short = { rootSeed: root.subarray(0, 31), deviceSeed: device };
  const failed = await init({ transport: told, wasm: WASM, identity: short, nodes: [] }).catch((error) => error);
  assert.ok(failed instanceof Error, 'a short seed fails init');
  for (const text of [failed.message, failed.stack, String(failed)]) {
    assert.ok(!text.includes(hexOf(root).slice(0, 16)) && !text.includes(hexOf(device).slice(0, 16)), text);
    assert.ok(!text.includes('199,199') && !text.includes('94,94'), text);
  }
  await assert.rejects(
    init({ transport: told, wasm: WASM, identity: seeds(0), nodes: [{ id: 'not hex', url: 'ws://127.0.0.1:1' }] }),
    /64 hex digits/,
  );
  assert.deepEqual(told.log, [], 'nothing was asked of the transport');
});

test('who a client is follows from its seeds alone, is known when init is done, and a host is good for thirty days', async (t) => {
  const made = [];
  for (const [n, host] of [[0, true], [0, false], [1, true]]) {
    const world = new World();
    const network = world.register('network', Network);
    assert.equal(network.key, undefined);
    assert.equal(network.certificateExpires(), undefined);
    await world.init({ transport: new FakeTransport(), wasm: WASM, identity: seeds(n), nodes: [], ...(host ? { client: 'host' } : {}) });
    t.after(() => world.destroy());
    assert.match(network.key, /^[0-9a-f]{64}$/);
    assert.match(network.identity, /^[0-9a-f]{64}$/);
    made.push({ key: network.key, identity: network.identity, days: (network.certificateExpires() - Date.now()) / DAY_MS });
  }
  const [hostZero, pageZero, hostOne] = made;
  assert.deepEqual([pageZero.key, pageZero.identity], [hostZero.key, hostZero.identity], 'the same seeds are the same client');
  assert.notEqual(hostOne.key, hostZero.key);
  assert.notEqual(hostOne.identity, hostZero.identity);
  assert.ok(Math.abs(hostZero.days - 30) < 0.01, `a host's certificate lasts ${hostZero.days} days`);
  assert.ok(Math.abs(pageZero.days - 1) < 0.01, `a page's certificate lasts ${pageZero.days} days`);
});

test('before it is ready a network answers with nothing, and what it cannot do without a state machine it refuses', () => {
  const world = new World();
  const network = world.register('network', Network);
  assert.deepEqual([network.hosting(), network.visitors(), network.ownScene(), network.serving()], [undefined, [], undefined, 0]);
  assert.deepEqual(network.nodes(), []);
  assert.deepEqual(network.counters(), { scenesSent: 0, blobBytesSent: 0, blobBytesReceived: 0, blobSendsRefused: 0 });
  assert.deepEqual(network.stats(), { node: 'starting', links: 0, opening: 0 });
  for (const ask of [() => network.claim(BOX, CAP), () => network.release(), () => network.clearScene(), () => network.setScene(new Uint8Array(), [])]) {
    assert.throws(ask, /no state machine yet/);
  }
  network.setPose(poseAt(INSIDE));
  assert.equal(network.setSection(Uint8Array.of(1), ['ab'.repeat(32)]), false);
});

test('of a block that is held it says which of the two nodes hold it, and nothing of a second where there is none', async (t) => {
  const { network } = await client(t, { nodes: [], n: 0, host: true });
  let says;
  t.mock.method(clientModule.WebClient.prototype, 'hosting', () => Int32Array.of(...BOX, CAP, ...says));
  const held = { box: BOX, maxVisitors: CAP };
  for (const [numbers, expected] of [
    [[1, 1, 1], { live: true, first: true, second: true }],
    [[1, 1, 0], { live: true, first: true, second: false }],
    [[1, 0, 1], { live: true, first: false, second: true }],
    [[0, 0, 0], { live: false, first: false, second: false }],
    [[1, 1, -1], { live: true, first: true }],
  ]) {
    says = numbers;
    assert.deepEqual(network.hosting(), { ...held, ...expected });
  }
});

// --- a host and its node ---

test('a host world claims its box at once, signs in, and its block goes live', { skip: NO_NODE }, async (t) => {
  const node = await startNode(t);
  const { network, hosting, transport, log, world } = await host(t, { nodes: [node] });
  // The claim was made as the world started, before the network was ready, and is carried out once it is.
  // Nothing is emitted before every system has started.
  await until('the block is live', () => hosting.status().block.live);
  assert.deepEqual(names(log).slice(0, 4), ['started', 'ready', 'nodeReady', 'blockLive']);
  assert.deepEqual(log[1], ['ready', network.identity, network.key]);
  assert.deepEqual(log[2], ['nodeReady', node.id]);
  assert.deepEqual(log[3], ['blockLive', [...BOX, CAP]]);
  assert.deepEqual(network.nodes(), [{ ...node.address, ready: true, retired: false }]);
  assert.deepEqual(network.hosting(), { box: BOX, maxVisitors: CAP, live: true, first: true });
  assert.deepEqual(network.stats(), { node: 'signed in', links: 0, opening: 0 });
  assert.deepEqual(transport.connects(), [1]);
  assert.equal(world.frame > 0, true, 'the ticker ticks the world');

  network.release();
  assert.equal(network.hosting(), undefined);
});

test('a claim is refused in each of the four ways, with the box and the cap that were claimed', { skip: NO_NODE }, async (t) => {
  // The node is told of two more nodes on its world's list, which the clients are not: it then refuses
  // the districts it takes those two to arbitrate.
  const node = await startNode(t, { world: [nodeId(1), nodeId(2)] });
  const hub = new FakeHub();
  // What a claim came to: undefined once it is granted, or the box and the reason it was refused with.
  const answered = async (from, claim) => {
    const [live, refused] = [heard(from.log, 'blockLive').length, heard(from.log, 'blockRefused').length];
    claim();
    await until(
      'the claim is answered',
      () => heard(from.log, 'blockLive').length > live || heard(from.log, 'blockRefused').length > refused,
    );
    return heard(from.log, 'blockRefused')[refused];
  };
  // The districts along x, each claimed with a box at the same place within it, until the node has granted
  // one and has said of another that it is not its own.
  const first = await client(t, { hub, nodes: [node], n: 0, host: true });
  let granted;
  let notOwner;
  for (let district = 0; district < 24 && !(granted && notOwner); district += 1) {
    const box = [district * 256 + 16, 16, 10, 10, 5];
    const refused = await answered(first, () => first.network.claim(box, CAP));
    if (refused) notOwner ??= refused;
    else granted ??= box;
    if (first.network.hosting()) first.network.release();
  }
  assert.ok(granted && notOwner, 'the node arbitrates some districts and not others');
  assert.equal(notOwner[1], 'not-owner');
  assert.deepEqual(notOwner[0].slice(2), [10, 10, 5, CAP]);
  assert.equal(await answered(first, () => first.network.claim(granted, CAP)), undefined);
  assert.deepEqual(first.network.hosting(), { box: granted, maxVisitors: CAP, live: true, first: true });

  // A box that is no block's box: it reaches into the avenue at the edge of its district.
  const second = await client(t, { hub, nodes: [node], n: 1, host: true });
  const over = [granted[0] + 220, 16, 10, 10, 5];
  assert.deepEqual(await answered(second, () => second.network.claim(over, 7)), [[...over, 7], 'out-of-bounds']);
  assert.equal(second.network.hosting(), undefined);

  // Ground another host holds.
  const overlapping = [granted[0] + 5, 16 + 5, 10, 10, 5];
  assert.deepEqual(await answered(second, () => second.network.claim(overlapping, CAP)), [[...overlapping, CAP], 'taken']);

  // A second device of the identity that hosts already, somewhere else in the district.
  const third = await client(t, { hub, nodes: [node], n: 0, host: true, options: { identity: { ...seeds(0), deviceSeed: seed(99) } } });
  assert.equal(third.network.identity, first.network.identity);
  assert.notEqual(third.network.key, first.network.key);
  const elsewhere = [granted[0] + 40, 16 + 40, 10, 10, 5];
  assert.deepEqual(await answered(third, () => third.network.claim(elsewhere, CAP)), [[...elsewhere, CAP], 'identity-hosting']);

  // Once the ground is given up it is the second host's to have.
  first.network.release();
  assert.equal(await answered(second, () => second.network.claim(overlapping, CAP)), undefined);
  assert.deepEqual(heard(second.log, 'blockLive').at(-1), [[...overlapping, CAP]]);
});

test('a host world reports a refusal that cannot pass once, and claims again after one that can', { skip: NO_NODE }, async (t) => {
  const node = await startNode(t);
  const hub = new FakeHub();
  const holder = await client(t, { hub, nodes: [node], n: 1, host: true });
  holder.network.claim(BOX, CAP);
  await until('the holder is live', () => holder.network.hosting()?.live);

  const rival = await host(t, { hub, nodes: [node], n: 2, hosting: { claimRetryMs: 60 } });
  await until('the rival was refused twice', () => heard(rival.hosted, 'claimRefused').length >= 2);
  const [why, retryMs] = heard(rival.hosted, 'claimRefused')[0];
  assert.equal(why, 'taken');
  assert.ok(retryMs >= 60 && retryMs <= 90, `it claims again after ${retryMs} ms`);
  assert.deepEqual(rival.hosting.status().block, { box: BOX, maxVisitors: CAP, live: false, refused: 'taken' });
  holder.network.release();
  await until('the rival is live', () => rival.hosting.status().block.live);
  assert.deepEqual(rival.hosting.status().block, { box: BOX, maxVisitors: CAP, live: true, placed: { box: BOX, how: 'given' } });

  const lost = await host(t, { hub, nodes: [node], n: 3, hosting: { box: [240, 60, 10, 10, 5], claimRetryMs: 20 } });
  await until('the box is refused', () => heard(lost.hosted, 'claimRefused').length > 0);
  await sleep(150);
  assert.deepEqual(heard(lost.hosted, 'claimRefused'), [['out-of-bounds', undefined]]);
});

test('a host whose node goes away is suspended, connects again by itself and claims again', { skip: NO_NODE }, async (t) => {
  const node = await startNode(t);
  const { network, hosting, transport, log } = await host(t, { nodes: [node] });
  await until('the block is live', () => hosting.status().block.live);

  await node.stop();
  await until('the block is suspended', () => heard(log, 'blockSuspended').length === 1);
  assert.ok(names(log).indexOf('nodeLost') < names(log).indexOf('blockSuspended'), `${names(log)}`);
  assert.equal(heard(log, 'nodeLost')[0][1], node.id);
  assert.equal(hosting.status().block.live, false);
  assert.deepEqual(network.nodes(), [{ ...node.address, ready: false, retired: false }]);
  assert.deepEqual(network.hosting(), { box: BOX, maxVisitors: CAP, live: false, first: false }, 'the claim stands and is not held');

  // It keeps at the node, waiting longer each time: at most 20, 40, 80, 80... ms, each a quarter more or less.
  await until('it has tried four more times', () => transport.connects()[0] >= 5);
  const tries = transport.connects()[0];
  await sleep(200);
  const more = transport.connects()[0] - tries;
  assert.ok(more >= 1 && more <= 4, `in 200 ms it connected ${more} times, with 80 ms between two`);

  await node.again();
  await until('the block is live again', () => hosting.status().block.live);
  assert.equal(heard(log, 'blockLive').length, 2, 'the claim was granted twice');
  assert.deepEqual(heard(log, 'blockRefused'), []);
  assert.equal(heard(log, 'nodeReady').length, 2);
  assert.deepEqual(network.nodes(), [{ ...node.address, ready: true, retired: false }]);
  const settled = transport.connects()[0];
  await sleep(200);
  assert.equal(transport.connects()[0], settled, 'a node it is signed in to is not connected to again');
});

test('a host that another copy of itself replaces is retired by that node and does not connect to it again', { skip: NO_NODE }, async (t) => {
  const node = await startNode(t);
  const first = await host(t, { nodes: [node], n: 5 });
  await until('the first copy is live', () => first.hosting.status().block.live);

  const second = await host(t, { nodes: [node], n: 5 });
  assert.equal(second.network.key, first.network.key);
  await until('the first copy is retired', () => heard(first.log, 'nodeRetired').length === 1);
  const after = first.log.slice(names(first.log).indexOf('nodeLost'));
  assert.deepEqual(after.filter(([name]) => name.startsWith('node')), [['nodeLost', 'bye: Replaced', node.id], ['nodeRetired', node.id]]);
  assert.deepEqual(first.network.nodes(), [{ ...node.address, ready: false, retired: true }]);
  await until('the second copy is live', () => second.hosting.status().block.live);

  // Many times the longest wait later, it has still connected exactly once, and the second copy was left alone.
  await sleep(RECONNECT.maxMs * 6);
  assert.deepEqual(first.transport.connects(), [1]);
  assert.deepEqual(heard(second.log, 'nodeLost'), []);
  assert.equal(second.hosting.status().block.live, true);
  assert.equal(first.hosting.status().block.live, false);
});

test('a host of a world of two nodes claims at both, stays live while either holds the claim, and keeps at the one it loses', { skip: NO_NODE }, async (t) => {
  const one = await startNode(t, { id: nodeId(0), world: [nodeId(1)] });
  const two = await startNode(t, { id: nodeId(1), world: [nodeId(0)] });
  const { network, hosting, transport, log } = await host(t, { nodes: [one, two] });
  await until('it is signed in to both and live', () => network.nodes().every((node) => node.ready) && hosting.status().block.live);
  assert.deepEqual(heard(log, 'nodeReady').map(([id]) => id).sort(), [one.id, two.id]);
  assert.deepEqual(network.nodes(), [{ ...one.address, ready: true, retired: false }, { ...two.address, ready: true, retired: false }]);
  assert.deepEqual(transport.log.filter(([called]) => called === 'connectNode'), [['connectNode', 0, one.url], ['connectNode', 1, two.url]]);
  const sentTo = new Set(transport.log.filter(([called]) => called === 'sendNode').map(([, node]) => node));
  assert.deepEqual([...sentTo].sort(), [0, 1], 'each node is sent its own messages');
  assert.equal(heard(log, 'blockLive').length, 1);
  assert.deepEqual(network.hosting(), { box: BOX, maxVisitors: CAP, live: true, first: true, second: true });
  // Both nodes hold the claim: neither gives the ground to somebody who knows that one alone.
  for (const [n, node] of [one, two].entries()) {
    const asker = await client(t, { nodes: [node], n: 40 + n, host: true });
    asker.network.claim(BOX, 1);
    await until('the node answers', () => heard(asker.log, 'blockRefused').length > 0);
    assert.equal(heard(asker.log, 'blockRefused')[0][1], 'taken');
    asker.end();
  }

  // The first of the two goes away: the block stays, and only that node is connected to again.
  const lost = [one.id, two.id].indexOf(clientModule.district_nodes([one.id, two.id], BOX[0], BOX[1])[0]);
  const kept = 1 - lost;
  await [one, two][lost].stop();
  await until('the node is lost', () => heard(log, 'nodeLost').length === 1);
  assert.deepEqual(heard(log, 'nodeLost')[0][1], [one, two][lost].id);
  await until('it tries the lost node again', () => transport.connects()[lost] >= 3);
  assert.equal(transport.connects()[kept], 1);
  assert.equal(network.nodes()[kept].ready, true);
  assert.equal(network.nodes()[lost].ready, false);
  assert.equal(network.stats().node, 'signed in', 'one node is enough');
  assert.equal(hosting.status().block.live, true);
  assert.deepEqual(network.hosting(), { box: BOX, maxVisitors: CAP, live: true, first: false, second: true });

  // It comes back, having forgotten everything, and is given the claim again. Nothing is reported of either.
  await [one, two][lost].again();
  await until('the first node holds the claim again', () => network.hosting().first);
  assert.deepEqual([heard(log, 'blockLive').length, heard(log, 'blockSuspended'), heard(log, 'blockRefused')], [1, [], []]);
});

test('a network takes another list of nodes while it runs, and has one connection to each, whatever becomes of the list', { skip: NO_NODE }, async (t) => {
  const ids = [0, 1, 2].map(nodeId);
  const [one, two, three] = await Promise.all(ids.map((id) => startNode(t, { id, world: ids.filter((other) => other !== id) })));
  const { network, transport, log, end } = await client(t, { nodes: [one, two], n: 0 });
  const changes = () => heard(log, 'worldChanged');
  const listed = () => network.nodes().map(({ id, url, ready }) => [id, url, ready]);
  const ready = (...nodes) => nodes.map(({ id, url }) => [id, url, true]);
  const give = (...nodes) => network.setNodes(nodes.map(({ id, url }) => ({ id, url })));
  await until('it is signed in to both', () => network.nodes().every((node) => node.ready));

  // The same list, in whatever order and however it is written, is no news.
  network.setNodes([{ id: two.id.toUpperCase(), url: two.url }, one.address]);
  assert.deepEqual([changes(), listed()], [[], ready(one, two)]);

  give(three, one, two);
  assert.deepEqual(changes(), [[[three.id], [], []]]);
  await until('it is signed in to the new one', () => network.nodes()[2].ready);
  assert.deepEqual([listed(), transport.connects()], [ready(one, two, three), [1, 1, 1]]);

  // One that is taken away keeps its connection for a while, and has the same one if it comes back.
  give(one, three);
  assert.deepEqual([changes().at(-1), listed()], [[[], [two.id], []], ready(one, three)]);
  await sleep(200);
  give(one, two, three);
  assert.deepEqual([changes().at(-1), listed()], [[[two.id], [], []], ready(one, two, three)]);
  await sleep(200);
  assert.deepEqual([transport.connects(), heard(log, 'nodeLost')], [[1, 1, 1], []]);
  assert.deepEqual(ids.map((id) => network.nodeNumber(id)), [0, 1, 2]);

  // One that is switched off while it is off the list is not looked for, until it is on it again.
  give(one, three);
  await two.stop();
  await until('it is lost', () => heard(log, 'nodeLost').length === 1);
  assert.equal(heard(log, 'nodeLost')[0][1], two.id);
  await sleep(300);
  assert.deepEqual(transport.connects(), [1, 1, 1]);
  give(one, two, three);
  await until('it looks for it again', () => transport.connects()[1] >= 3);
  // Taken away between two attempts, it is not tried once more.
  give(one, three);
  const tried = transport.connects()[1];
  await sleep(300);
  assert.equal(transport.connects()[1], tried);

  // A node that moves keeps the connection there is, and is looked for at its new address after that.
  const moved = await startNode(t, { id: three.id, world: [one.id] });
  give(one, moved);
  assert.deepEqual([changes().at(-1), listed()], [[[], [], [three.id]], ready(one, moved)]);
  await sleep(200);
  assert.equal(transport.connects()[2], 1);
  await three.stop();
  await until('it is signed in at the new address', () => heard(log, 'nodeReady').filter(([id]) => id === three.id).length === 2);
  assert.deepEqual(transport.log.filter(([called, node]) => called === 'connectNode' && node === 2).map(([, , url]) => url), [three.url, moved.url]);
  assert.equal(transport.connects()[0], 1);

  end();
  const [events, calls] = [log.length, transport.log.length];
  give(one, two, three);
  await sleep(100);
  assert.deepEqual([log.length, transport.log.length], [events, calls], 'a network that has ended takes no list');
});

// --- a host and its visitors ---

test('a host takes a visitor, serves it the scene of its folder, counts what it sent, and loses the visitor', { skip: NO_NODE }, async (t) => {
  const node = await startNode(t);
  const hub = new FakeHub();
  const lamp = `export default function lamp() {}\n// ${'a line of filler\n// '.repeat(4000)}`;
  const served = await host(t, { hub, nodes: [node], files: { 'block.json': blockFile('lamp.js'), 'lamp.js': lamp } });
  await until('the folder is in force', () => served.network.ownScene() !== undefined);
  const scene = served.network.ownScene();
  assert.deepEqual(heard(served.hosted, 'sceneLoaded').map(([manifest]) => manifest), [scene]);
  assert.equal(served.network.serving(), 0);
  assert.deepEqual(served.network.counters(), { scenesSent: 0, blobBytesSent: 0, blobBytesReceived: 0, blobSendsRefused: 0 });

  const guest = await client(t, { hub, nodes: [node], n: 1, at: INSIDE });
  await until('the guest holds the whole scene', () => heard(guest.log, 'sceneComplete').length === 1);
  assert.deepEqual(heard(served.log, 'visitorJoined'), [[guest.network.key]]);
  assert.deepEqual(served.network.visitors(), [guest.network.key]);
  assert.deepEqual(served.hosting.status().visitors, [guest.network.key]);
  assert.equal(served.network.serving(), 1);
  const known = heard(guest.log, 'sceneKnown');
  assert.deepEqual(known.map(([from, sent]) => [from, sent.manifest]), [[served.network.key, scene]]);
  assert.deepEqual(guest.network.blob(known[0][1].blobs[0]), new TextEncoder().encode(lamp), 'the bytes are the file');

  // What one sent on the `blob` channel the other received, both ways: the content one way, the requests the other.
  const [sent, fetched] = [served.network.counters(), guest.network.counters()];
  assert.ok(sent.blobBytesSent > lamp.length, `${sent.blobBytesSent} bytes for a file of ${lamp.length}`);
  assert.equal(sent.blobBytesSent, fetched.blobBytesReceived);
  assert.ok(fetched.blobBytesSent > 0);
  assert.equal(sent.blobBytesReceived, fetched.blobBytesSent);
  assert.deepEqual([sent.scenesSent, sent.blobSendsRefused, fetched.scenesSent, fetched.blobSendsRefused], [1, 0, 0, 0]);
  // What went over the links counts the content and everything else.
  assert.ok(served.network.linkBytesSent > sent.blobBytesSent && sent.blobBytesSent > 0, `${served.network.linkBytesSent} of all, ${sent.blobBytesSent} of content`);
  assert.deepEqual(served.network.stats(), { node: 'signed in', links: 1, opening: 0 });

  // The guest says goodbye: the host is told at once, by the node and by the peer.
  await guest.network.leave();
  guest.end();
  await until('the visitor has left', () => heard(served.log, 'visitorLeft').length === 1);
  assert.deepEqual(heard(served.log, 'visitorLeft'), [[guest.network.key]]);
  await until('the link is gone', () => served.network.stats().links === 0);
  assert.deepEqual([served.network.visitors(), served.network.serving()], [[], 0]);
  assert.equal(served.network.ownScene(), scene, 'the scene stays in force');
});

test('a section goes behind every pose to the peers it names, and a host that has one sends eight poses a second', { skip: NO_NODE }, async (t) => {
  const node = await startNode(t);
  const hub = new FakeHub();
  // The host's figure is far from its block, so its visitors are sent its pose once a second.
  const served = await host(t, { hub, nodes: [node], hosting: { at: [-900, -900] } });
  const visitors = [];
  for (const n of [1, 2]) visitors.push(await client(t, { hub, nodes: [node], n, at: INSIDE }));
  const keys = visitors.map(({ network }) => network.key);
  await until('both visit', () => served.network.visitors().length === 2 && served.network.stats().links === 2);
  await until('the visitors are joined', () => visitors.every(({ log }) => heard(log, 'peerJoined').length === 2));
  const logs = [served, ...visitors].map(({ network }) => record(network, ['peerPose', 'peerSection']));
  const hostKey = served.network.key;
  /** What one of the three heard from `peer` since `from`: for each pose its interval, and the section after it. */
  const poses = (who, peer, from = 0) => {
    const out = [];
    for (const [name, sender, ...rest] of logs[who].slice(from)) {
      if (name === 'peerPose') out.push({ sender, interval: rest[2] });
      else {
        assert.ok(out.length > 0 && out.at(-1).sender === sender && !out.at(-1).section, 'a section comes right after its pose');
        out.at(-1).section = rest[0];
      }
    }
    return out.filter(({ sender }) => sender === peer);
  };

  await until('the host is heard without a section', () => poses(1, hostKey).length > 1);
  assert.ok(poses(1, hostKey).every(({ interval, section }) => interval === 1000 && !section));

  // The host has one for the first visitor, every byte there is in it, and as long as it may be.
  const longest = Uint8Array.from({ length: 888 }, (_, i) => i);
  const from = logs.map((log) => log.length);
  const since = Date.now();
  assert.equal(served.network.setSection(longest, [keys[0], 'nobody']), true);
  // The first visitor has one for the second and for the host.
  assert.equal(visitors[0].network.setSection(Uint8Array.of(7, 8), [keys[1], hostKey]), true);
  await sleep(2000);
  const seconds = (Date.now() - since) / 1000;
  const toAnn = poses(1, hostKey, from[1]);
  assert.ok(toAnn.length >= 6 * seconds && toAnn.length <= 8 * seconds + 2, `${toAnn.length} poses in ${seconds} s`);
  for (const { interval, section } of toAnn) {
    assert.equal(interval, 125);
    assert.deepEqual(section, Array.from(longest));
  }
  // The second is sent none of it, and no more poses for it.
  const toBob = poses(2, hostKey, from[2]);
  assert.ok(toBob.length <= 3 && toBob.every(({ interval, section }) => interval === 1000 && !section), JSON.stringify(toBob));
  for (const who of [0, 2]) {
    const ofAnn = poses(who, keys[0], from[who]);
    assert.ok(ofAnn.length > 6 && ofAnn.slice(1).every(({ section }) => section?.join() === '7,8'), JSON.stringify(ofAnn));
  }
  assert.ok(poses(0, keys[1]).every(({ section }) => !section) && poses(1, keys[1]).every(({ section }) => !section));

  // Null ends it, and so does one that is too long.
  assert.equal(visitors[0].network.setSection(new Uint8Array(889), [hostKey]), false);
  assert.equal(served.network.setSection(null, []), true);
  await sleep(200);
  const ended = logs.map((log) => log.length);
  await until('poses go on', () => poses(1, hostKey, ended[1]).length > 1 && poses(0, keys[0], ended[0]).length > 2);
  assert.ok(poses(1, hostKey, ended[1]).every(({ interval, section }) => interval === 1000 && !section));
  assert.ok(poses(0, keys[0], ended[0]).every(({ section }) => !section));

  await served.network.leave();
  assert.equal(served.network.setSection(longest, [keys[0]]), false, 'a network that has left takes none');
});

test('who sees the inside of a block and who is out on the street let go of each other, and the street is told how many are inside', { skip: NO_NODE }, async (t) => {
  const node = await startNode(t);
  const hub = new FakeHub();
  const served = await host(t, { hub, nodes: [node] });
  const places = [INSIDE, [BOX[0] - 1, INSIDE[1]]];
  const [ann, bob] = await Promise.all(places.map((at, n) => client(t, { hub, nodes: [node], n: n + 1, at })));
  const hears = record(bob.network, ['peopleInside', 'peerLeft']);
  const joined = (one, other) => heard(one.log, 'peerJoined').filter(([peer]) => peer === other.network.key).length;
  // One who stands in the box is on the street all the same while no inside of it is drawn.
  await until('the two are joined', () => joined(ann, bob) === 1 && joined(bob, ann) === 1);
  await until('both visit', () => served.network.visitors().length === 2);

  // Bob steps out of the doorway, where he was in both rooms, but keeps his visit.
  places[1][0] = BOX[0] - 3.5;
  ann.network.setInside(served.network.key);
  await until('the count is heard', () => heard(hears, 'peopleInside').length === 1);
  assert.deepEqual(heard(hears, 'peopleInside'), [[served.network.key, 1]]);
  await until('they are parted', () => heard(hears, 'peerLeft').length === 1);
  assert.deepEqual(heard(hears, 'peerLeft'), [[ann.network.key]]);
  assert.equal(served.network.visitors().length, 2, 'the host keeps its visitors all the while');

  ann.network.setInside(undefined);
  await until('they are joined again', () => joined(bob, ann) === 2);
  await until('the block is empty', () => heard(hears, 'peopleInside').at(-1)[1] === 0);
});

test('a world that keeps blobs asks its store before the host, under the identity the host proved, and the host for the rest', { skip: NO_NODE }, async (t) => {
  const node = await startNode(t);
  const hub = new FakeHub();
  const files = { 'block.json': JSON.stringify({ size: [BOX[2], BOX[4], BOX[3]], files: ['lamp.js', 'main.js'] }), 'lamp.js': '// a lamp', 'main.js': '// the main file' };
  const served = await host(t, { hub, nodes: [node], files });
  await until('the folder is in force', () => served.network.ownScene() !== undefined);

  // The store answers what is not kept at once, and what is kept a moment later, as one on a disk does.
  const kept = new Map();
  const log = [];
  const keptBlobs = {
    begin: (person) => log.push(['begin', person]),
    recall(owner, blobs, answer) {
      log.push(['recall', owner, ...blobs]);
      for (const blob of blobs) {
        const bytes = kept.get(`${owner}:${blob}`);
        if (bytes) setTimeout(() => answer(blob, bytes), 5);
        else answer(blob);
      }
    },
    keep: (owner, blob, bytes) => kept.set(`${owner}:${blob}`, bytes()),
    used: (owner, blob) => log.push(['used', owner, blob]),
    drop: (owner, blob) => log.push(['drop', owner, blob, kept.delete(`${owner}:${blob}`)]),
  };
  const visit = async (n) => {
    log.length = 0;
    const guest = await client(t, { hub, nodes: [node], n, at: INSIDE, options: { keptBlobs } });
    await until('the guest holds the whole scene', () => heard(guest.log, 'sceneComplete').length === 1);
    const { blobBytesSent, blobBytesReceived } = guest.network.counters();
    const [[, scene]] = heard(guest.log, 'sceneKnown');
    await guest.network.leave();
    guest.end();
    return { asked: blobBytesSent, received: blobBytesReceived, scene, person: guest.network.identity };
  };
  const owner = served.network.identity;
  const first = await visit(1);
  const { manifest, blobs } = first.scene;
  assert.ok(first.received > files['lamp.js'].length + files['main.js'].length);
  assert.deepEqual(log, [['begin', first.person], ['recall', owner, manifest], ['recall', owner, ...blobs]]);
  assert.deepEqual([...kept.keys()].sort(), [manifest, ...blobs].map((blob) => `${owner}:${blob}`).sort());
  assert.deepEqual(kept.get(`${owner}:${blobs[0]}`), new TextEncoder().encode(files['lamp.js']));

  const second = await visit(2);
  assert.deepEqual([second.asked, second.received], [0, 0], 'the host is asked for nothing');
  assert.deepEqual(second.scene, first.scene);

  // Bytes that are not the blob are dropped, and it alone is fetched, over the same link.
  kept.set(`${owner}:${blobs[0]}`, new TextEncoder().encode('// a lamb'));
  const third = await visit(3);
  assert.deepEqual(log.at(-1), ['drop', owner, blobs[0], true]);
  assert.ok(third.received > 0 && third.received < 60, `${third.received} bytes`);
  assert.deepEqual(heard(served.log, 'peerLeft').length, 3, 'no link was closed but by a guest that left');
  assert.deepEqual(kept.get(`${owner}:${blobs[0]}`), new TextEncoder().encode(files['lamp.js']));
});

test('a folder that stops loading keeps its last good scene in force, and a mended one reaches the visitor', { skip: NO_NODE }, async (t) => {
  const node = await startNode(t);
  const hub = new FakeHub();
  const served = await host(t, { hub, nodes: [node], files: { 'block.json': blockFile('lamp.js'), 'lamp.js': '// a lamp' } });
  const guest = await client(t, { hub, nodes: [node], n: 1, at: INSIDE });
  await until('the guest holds the first scene', () => heard(guest.log, 'sceneComplete').length === 1);
  const first = served.network.ownScene();

  // The block file comes to name a file that is not there.
  served.folder.write('block.json', blockFile('gone.js'));
  await until('the folder is found broken', () => heard(served.hosted, 'folderFailed').length === 1);
  const [lines, inForce] = heard(served.hosted, 'folderFailed')[0];
  assert.deepEqual(lines, ['gone.js: there is no such file in the folder']);
  assert.equal(inForce, first);
  assert.equal(served.network.ownScene(), first);
  assert.deepEqual(served.hosting.status().folderErrors, lines);
  assert.equal(await served.hosting.reload().then((outcome) => outcome.inForce), first);
  assert.deepEqual(heard(guest.log, 'sceneGone'), [], 'the visitor keeps what it has');

  // Mended, with another lamp: the new scene is in force and the visitor is sent it.
  served.folder.write('gone.js', '// another lamp');
  await until('the guest holds the second scene', () => heard(guest.log, 'sceneComplete').length === 2);
  const second = served.network.ownScene();
  assert.notEqual(second, first);
  assert.deepEqual(heard(served.hosted, 'sceneLoaded').map(([manifest]) => manifest), [first, second]);
  assert.deepEqual(heard(guest.log, 'sceneKnown').map(([, sent]) => sent.manifest), [first, second]);
  assert.deepEqual(served.hosting.status().folderErrors, []);
  assert.equal(served.network.counters().scenesSent, 2);
  const status = served.hosting.status();
  assert.deepEqual([status.sceneLoads, status.sceneLoadFailures], [2, 2], 'the reading that failed and the reload of it');

  // Without a scene the block is empty, and the visitor is told.
  served.network.clearScene();
  assert.equal(served.network.ownScene(), undefined);
  await until('the guest is told the block is empty', () => heard(guest.log, 'sceneGone').length === 1);
  assert.equal(served.network.serving(), 0);
});

test('a blob message the transport does not take is counted as refused and not as sent', { skip: NO_NODE }, async (t) => {
  const node = await startNode(t);
  const hub = new FakeHub();
  const served = await host(t, { hub, nodes: [node], files: { 'block.json': blockFile('lamp.js'), 'lamp.js': '// a lamp' } });
  await until('the folder is in force', () => served.network.ownScene() !== undefined);
  served.transport.refuseBlobs = true;
  const guest = await client(t, { hub, nodes: [node], n: 1, at: INSIDE });
  await until('a message was refused', () => served.network.counters().blobSendsRefused === 1);
  assert.equal(served.network.counters().blobBytesSent, 0);
  // The link ended over it, and the state machine was told: the visitor is joined no more.
  assert.equal(served.network.serving(), 0);
  assert.deepEqual(heard(served.log, 'peerLeft'), [[guest.network.key]]);
});

// --- leaving ---

test('a host that ends gives its block up and says goodbye before its transport is stopped, and others see it gone at once', { skip: NO_NODE }, async (t) => {
  const node = await startNode(t);
  const hub = new FakeHub();
  const served = await host(t, { hub, nodes: [node] });
  const guest = await client(t, { hub, nodes: [node], n: 1, at: INSIDE });
  await until('the guest has joined the host', () => heard(guest.log, 'peerJoined').length === 1 && heard(served.log, 'visitorJoined').length === 1);

  const before = served.log.length;
  served.world.destroy();
  // Everything the goodbye reports was emitted from inside `destroy`: the hosting gave the block up, then left.
  assert.deepEqual(names(served.log.slice(before)).sort(), ['peerLeft', 'visitorLeft']);
  assert.deepEqual(served.transport.log.filter(([called]) => called === 'stop'), [], 'the transport is not stopped yet');
  await served.hosting.left();
  await sleep(0);
  assert.deepEqual(served.transport.log.slice(-2), [['drained'], ['stop']]);
  await until('the guest sees the host and its block gone', () => heard(guest.log, 'peerLeft').length === 1 && heard(guest.log, 'blockGone').length === 1, 1000);

  // Nothing follows: no event, no connection, whatever is asked.
  const [events, asked] = [served.log.length, served.transport.log.length];
  served.network.setPose(poseAt(INSIDE));
  await served.network.leave();
  await sleep(RECONNECT.maxMs * 3);
  assert.deepEqual([served.log.length, served.transport.log.length], [events, asked]);
});

test('leave is done at once before a network is ready, and one goodbye serves every call', { skip: NO_NODE }, async (t) => {
  const node = await startNode(t);
  const world = new World();
  const network = world.register('network', Network);
  const transport = new FakeTransport();
  const starting = world.init({ transport, wasm: WASM, identity: seeds(0), nodes: [node.address], reconnect: RECONNECT });
  await network.leave();
  await starting;
  t.after(() => world.destroy());
  await until('it is signed in', () => network.nodes()[0].ready);
  const [once, twice] = [network.leave(), network.leave()];
  assert.equal(once, twice);
  await once;
  assert.deepEqual(transport.log.filter(([called]) => called === 'drained'), [['drained']]);
  assert.deepEqual(network.nodes(), [{ ...node.address, ready: false, retired: false }]);
  // Left but not ended, it connects to nothing again, though the node closes the connection on the goodbye.
  await sleep(RECONNECT.maxMs * 4);
  assert.deepEqual(transport.connects(), [1]);
});

test('a process whose host world has ended exits by itself: no timer and no connection is left', { skip: NO_NODE }, async (t) => {
  const node = await startNode(t);
  const child = spawn(process.execPath, [LEAVING_HOST, node.id, node.url], { stdio: ['ignore', 'pipe', 'pipe'] });
  t.after(() => void child.kill('SIGKILL'));
  let [out, err] = ['', ''];
  child.stdout.on('data', (chunk) => (out += chunk));
  child.stderr.on('data', (chunk) => (err += chunk));
  const { status, signal } = await new Promise((resolve) => {
    const patience = setTimeout(() => resolve({ status: 'still running', signal: null }), 20_000);
    child.on('close', (status, signal) => {
      clearTimeout(patience);
      resolve({ status, signal });
    });
  });
  assert.deepEqual({ status, signal }, { status: 0, signal: null }, `${out}\n${err}`);
  assert.deepEqual(out.trim().split('\n'), ['live', 'left'], err);
});

// --- a page ---

/**
 * A transport that finds its one node by itself, as a page's does: it reports the node as found, connects,
 * and looks again a moment after the connection closes, whatever the reason. Its connections and links are
 * a `FakeTransport`'s, and it leaves the node's number out of everything, as the page's transport does.
 */
function findingTransport(node, hub) {
  const inner = new FakeTransport(hub);
  let events;
  let stopped = false;
  let again;
  const dial = () => {
    if (stopped) return;
    try {
      events.nodeFound(node.id);
    } catch (error) {
      events.nodeNotFound(error.message);
      return;
    }
    events.nodeConnecting();
    inner.connectNode(0, node.address);
  };
  return {
    inner,
    start(listener, settings) {
      events = listener;
      inner.start(
        {
          ...listener,
          nodeConnected: (id) => listener.nodeConnected(id),
          nodeFrame: (bytes) => listener.nodeFrame(bytes),
          nodeDisconnected: () => {
            const atOnce = listener.nodeDisconnected();
            again = setTimeout(dial, atOnce ? 0 : 30);
          },
        },
        settings,
      );
      queueMicrotask(dial);
    },
    sendNode: (bytes) => inner.sendNode(bytes),
    disconnectNode: () => inner.disconnectNode(),
    openLink: (peer, initiator) => inner.openLink(peer, initiator),
    closeLink: (peer) => inner.closeLink(peer),
    signal: (peer, payload) => inner.signal(peer, payload),
    sendReliable: (peer, bytes) => inner.sendReliable(peer, bytes),
    sendDatagram: (peer, bytes) => inner.sendDatagram(peer, bytes),
    sendBlob: (peer, bytes) => inner.sendBlob(peer, bytes),
    takeBlobQueues: () => inner.takeBlobQueues(),
    links: () => inner.links(),
    stop() {
      stopped = true;
      clearTimeout(again);
      inner.stop();
    },
  };
}

test('a page gives a seed and a transport that finds its node, and the network runs as it always did', { skip: NO_NODE }, async (t) => {
  const node = await startNode(t);
  const hub = new FakeHub();
  const served = await host(t, { hub, nodes: [node], files: { 'block.json': blockFile('lamp.js'), 'lamp.js': '// a lamp' } });

  const world = new World();
  const network = world.register('network', Network);
  const transport = findingTransport(node, hub);
  const log = record(network, NETWORK_EVENTS);
  let read = 0;
  // What the network shows at the moment every system has been started: nothing has begun.
  world.register('marker', marker(log, () => [network.key, network.identity, read, network.stats(), network.visits()]));
  await world.init({ transport, wasm: WASM, seed: () => ((read += 1), seed(21)) });
  t.after(() => world.destroy());
  await until('it is ready', () => network.key !== undefined);
  assert.deepEqual(log[0], ['started', undefined, undefined, 0, { node: 'starting', links: 0, opening: 0 }, new Map()]);
  assert.equal(read, 1);
  assert.deepEqual(log[1], ['ready', network.identity, network.key]);
  assert.ok(Math.abs((network.certificateExpires() - Date.now()) / DAY_MS - 1) < 0.01);

  // It visits the block it stands in and is sent its scene, as a page is.
  const standing = setInterval(() => network.setPose(poseAt(INSIDE)), 25);
  t.after(() => clearInterval(standing));
  await until('it holds the scene', () => heard(log, 'sceneComplete').length === 1);
  assert.deepEqual(heard(log, 'nodeReady'), [[node.id]]);
  assert.deepEqual(network.nodes(), [{ id: node.id, url: '', ready: true, retired: false }]);
  assert.deepEqual(network.stats(), { node: 'signed in', links: 1, opening: 0 });
  assert.deepEqual([...network.visits()], [[served.network.key, 'visiting']]);
  assert.deepEqual(heard(served.log, 'visitorJoined'), [[network.key]]);

  // A second page of the same person is another device: another key, the same identity.
  const other = new World();
  const twin = other.register('network', Network);
  await other.init({ transport: findingTransport(node, hub), wasm: WASM, seed: seed(21) });
  t.after(() => other.destroy());
  await until('the twin is ready', () => twin.key !== undefined);
  assert.equal(twin.identity, network.identity);
  assert.notEqual(twin.key, network.key);

  // The node goes away and comes back: the transport finds it again, and the network never gives it up.
  await node.stop();
  await until('the node is lost', () => heard(log, 'nodeLost').length >= 1);
  assert.equal(heard(log, 'nodeLost')[0][1], node.id);
  assert.match(network.stats().node, /^(lost \(|disconnected)/);
  await node.again();
  await until('it is signed in again', () => heard(log, 'nodeReady').length === 2);
  assert.deepEqual(heard(log, 'nodeRetired'), []);
});

test('a page whose seed cannot be read is told so with an event, and nothing else of the network begins', async () => {
  const world = new World();
  const network = world.register('network', Network);
  const transport = { ...findingTransport({ id: nodeId(0), address: { id: nodeId(0), url: 'ws://127.0.0.1:1' } }), started: false };
  const start = transport.start;
  transport.start = (...given) => ((transport.started = true), start(...given));
  const log = record(network, NETWORK_EVENTS);
  await world.init({ transport, wasm: WASM, seed: () => { throw new Error('the storage is refused'); } });
  await until('it has failed', () => log.length > 0);
  assert.deepEqual(names(log), ['failed']);
  assert.match(String(log[0][1]), /the storage is refused/);
  assert.deepEqual([network.key, network.identity, transport.started], [undefined, undefined, false]);
  assert.equal(network.stats().node, 'failed to start: Error: the storage is refused');
  world.destroy();
});

// --- a node that is no use ---

/** Puts `values` in place of the global names they are under until the test is over. */
function stub(t, values) {
  for (const [name, value] of Object.entries(values)) {
    const before = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
    t.after(() => (before ? Object.defineProperty(globalThis, name, before) : delete globalThis[name]));
  }
}

/** How long the close of a `SilentSocket` takes. */
const SILENT_CLOSE_MS = 40;

/** A WebSocket to a node that takes every connection and never says a word. All that were made are in `made`. */
class SilentSocket {
  static OPEN = 1;
  static made = [];
  /** Whether the node answers a close. If not, the socket never says that it has closed. */
  static answersClose = true;
  OPEN = 1;
  readyState = 0;
  bufferedAmount = 0;
  opened = 0;
  closes = 0;

  constructor(url) {
    this.url = url;
    SilentSocket.made.push(this);
    setTimeout(() => {
      this.readyState = 1;
      this.opened = Date.now();
      this.onopen?.();
    }, 1);
  }

  send() {}

  close() {
    this.closes += 1;
    if (this.readyState >= 2) return;
    this.readyState = 2;
    if (SilentSocket.answersClose) setTimeout(() => {
      this.readyState = 3;
      this.onclose?.();
    }, SILENT_CLOSE_MS);
  }
}

/** A world that is a page's network on the page's own transport, its address ending in `search`. */
async function page(t, search, options = {}) {
  const world = new World();
  // Ended before the names below are taken away again: the transport takes its listener off the window then.
  t.after(() => world.destroy());
  stub(t, { location: { search, protocol: 'http:', hostname: '127.0.0.1' }, window: new EventTarget() });
  const network = world.register('network', Network);
  const log = record(network, NETWORK_EVENTS);
  await world.init({ transport: browserTransport(), wasm: WASM, seed: seed(31), ...options });
  return { world, network, log };
}

test('a page whose node has an address no WebSocket can be made for says so, with the reason, and goes on looking', async (t) => {
  let made = 0;
  const Real = WebSocket;
  stub(t, { WebSocket: class extends Real { constructor(url) { made += 1; super(url); } } });
  const { network, log } = await page(t, `?node=${nodeId(0)}@foo://bar`);
  await until('the address is found to be no use', () => network.stats().node.startsWith('not found'));
  assert.match(network.stats().node, /^not found \(no connection can be made to 'foo:\/\/bar': .+\)$/);
  // It looks again by itself, and what it says in between is never that it is connecting.
  const said = new Set();
  await until('it has looked again', () => (said.add(network.stats().node), made >= 2));
  said.add(network.stats().node);
  assert.equal(said.size, 1, [...said].join(' | '));
  assert.deepEqual(names(log), ['ready'], 'no node was lost, since none was connected to');
});

test('a node that accepts the connection and never answers the sign-in is given up, and connected to again with the usual waits', async (t) => {
  SilentSocket.made = [];
  stub(t, { WebSocket: SilentSocket });
  const url = 'ws://127.0.0.1:1';
  const { network, transport, log, end } = await client(t, { nodes: [{ address: { id: nodeId(0), url } }], n: 0, options: { signInMs: 100 } });
  await until('it waits for the node', () => network.stats().node === 'signing in');
  await until('the node is given up', () => heard(log, 'nodeLost').length === 1);
  const [first] = SilentSocket.made;
  assert.ok(Date.now() - first.opened >= 95, 'not before the limit');
  assert.deepEqual(heard(log, 'nodeLost'), [['no answer to the sign-in within 0.1 s', nodeId(0)]]);
  assert.equal(network.stats().node, 'lost (no answer to the sign-in within 0.1 s)');
  // An answer that comes while the connection is being closed comes too late: nothing is made of it.
  first.onmessage({ data: new Uint8Array([1, 2, 3]).buffer });
  assert.equal(first.readyState, 2);
  assert.equal(network.stats().node, 'lost (no answer to the sign-in within 0.1 s)');

  // Each connection is lost once and closed once, and the wait before the next grows: 20, 40, 80 ms, each a quarter more or less.
  await until('it was given up four times', () => heard(log, 'nodeLost').length === 4);
  const { made } = SilentSocket;
  assert.deepEqual(made.map((socket) => socket.closes), [1, 1, 1, 1]);
  assert.deepEqual(transport.connects(), [4]);
  const gap = (n) => made[n].opened - made[n - 1].opened;
  assert.ok(gap(3) >= 100 + SILENT_CLOSE_MS + 60 - 5, `the third wait was ${gap(3) - 100 - SILENT_CLOSE_MS} ms`);
  assert.deepEqual(names(log).filter((name) => name !== 'nodeLost'), ['ready']);

  // A network that has ended gives nothing up any more and connects to nothing.
  await until('it is connected again', () => network.stats().node === 'signing in');
  end();
  const [events, sockets] = [log.length, made.length];
  await sleep(250);
  assert.deepEqual([log.length, made.length], [events, sockets]);
});

test('a node that comes back to the list while its last connection is closing is connected to once that has closed', async (t) => {
  SilentSocket.made = [];
  const besides = [];
  stub(t, {
    WebSocket: class extends SilentSocket {
      constructor(url) {
        besides.push(SilentSocket.made.filter((other) => other.url === url && other.readyState < 3).length);
        super(url);
      }
    },
  });
  const [one, two] = [0, 1].map((n) => ({ id: nodeId(n), url: `ws://127.0.0.1:${n + 1}` }));
  const { network, log } = await client(t, { nodes: [{ address: one }, { address: two }], n: 0, options: { signInMs: 60 } });
  const of = ({ url }) => SilentSocket.made.filter((socket) => socket.url === url);
  await until('both are given up', () => heard(log, 'nodeLost').length === 2);
  assert.equal(of(two)[0].readyState, 2);
  network.setNodes([one]);
  network.setNodes([one, two]);
  assert.equal(of(two).length, 1);
  await until('it is connected to again', () => of(two).length === 3);
  assert.deepEqual(besides, besides.map(() => 0), 'a second connection beside one that was there');
});

test('a page that finds its node by itself takes no list of nodes', async (t) => {
  SilentSocket.made = [];
  stub(t, { WebSocket: SilentSocket });
  const { network } = await page(t, `?node=${nodeId(0)}@ws://127.0.0.1:1`);
  assert.throws(() => network.setNodes([{ id: nodeId(1), url: 'ws://127.0.0.1:2' }]), /finds its node by itself takes no list/);
});

test('a page gives up a node that never answers too, says why, and looks for it again', async (t) => {
  SilentSocket.made = [];
  SilentSocket.answersClose = false;
  t.after(() => (SilentSocket.answersClose = true));
  stub(t, { WebSocket: SilentSocket });
  const { network, log } = await page(t, `?node=${nodeId(0)}@ws://127.0.0.1:1`, { signInMs: 50 });
  await until('the node is given up', () => heard(log, 'nodeLost').length === 1);
  assert.equal(SilentSocket.made[0].readyState, 2, 'the close is never answered either');
  await sleep(1_000);
  assert.equal(network.stats().node, 'lost (no answer to the sign-in within 0.05 s)', 'the reason stands until it looks again');
  // Three seconds for the close that is not answered, and two until the node is looked for again.
  await until('it is given up again', () => heard(log, 'nodeLost').length === 2);
  assert.equal(SilentSocket.made.length, 2);
});

test('a node that signs the client in is not given up when the limit has passed', { skip: NO_NODE }, async (t) => {
  const node = await startNode(t);
  const { network, transport, log } = await client(t, { nodes: [node], n: 0, options: { signInMs: 1_000 } });
  await until('it is signed in', () => network.nodes()[0].ready);
  await sleep(1_200);
  assert.deepEqual([heard(log, 'nodeLost'), transport.connects(), network.stats().node], [[], [1], 'signed in']);
});

test('a connection that opens after the network has left is given no limit on its sign-in, which nobody would clear', async (t) => {
  SilentSocket.made = [];
  const real = setTimeout;
  const waits = [];
  stub(t, { WebSocket: SilentSocket, setTimeout: (call, ms, ...given) => (waits.push(ms), real(call, ms, ...given)) });
  const signInMs = 7_654;
  const { network, end } = await client(t, { nodes: [{ address: { id: nodeId(0), url: 'ws://127.0.0.1:1' } }], n: 0, options: { signInMs } });
  await until('it connects', () => SilentSocket.made.length === 1);
  assert.equal(SilentSocket.made[0].opened, 0, 'the connection has not opened yet');
  void network.leave();
  await until('the connection has opened', () => SilentSocket.made[0].opened > 0);
  assert.equal(waits.includes(signInMs), false);
  end();
});

/**
 * A WebSocket to a node that is made of nothing but its sign-in (shared/proto): it challenges, rejects an `Auth`
 * of a version above `newest`, welcomes any other, and says nothing after that but, if `alive`, `Alive` every five seconds. The node at port 1 is
 * `nodeId(0)`, the one at port 2 `nodeId(1)`, and so on. `offered` has the versions in the order they came, and
 * `opened` when each connection was asked for.
 */
class SigningSocket {
  static OPEN = 1;
  static newest = 1;
  static alive = false;
  static offered = [];
  static opened = [];
  OPEN = 1;
  readyState = 0;
  bufferedAmount = 0;

  constructor(url) {
    const name = 0xa0 + Number(new URL(url).port) - 1;
    SigningSocket.opened.push(Date.now());
    setTimeout(() => {
      this.readyState = 1;
      this.onopen?.();
      // `Challenge`: the node's name and 32 bytes to sign, each with its length before it.
      this.#say([0, 32, ...new Array(32).fill(name), 32, ...new Array(32).fill(7)]);
    }, 1);
  }

  #say(bytes) {
    setTimeout(() => this.onmessage?.({ data: Uint8Array.from(bytes).buffer }), 0);
  }

  send(bytes) {
    if (bytes[0] !== 0) return;
    SigningSocket.offered.push(bytes[1]);
    // `Reject(UnsupportedVersion)`, and the node closes; or `Welcome`, announces every 500 ms to 3 s, 10 s to live.
    if (bytes[1] > SigningSocket.newest) {
      this.#say([2, 0]);
      setTimeout(() => this.close(), 0);
    } else {
      this.#say([1, 0xf4, 0x03, 0xb8, 0x17, 0x90, 0x4e]);
      if (SigningSocket.alive) this.#alive();
    }
  }

  /** `Alive`, now and every five seconds while the connection is open. */
  #alive() {
    if (this.readyState !== 1) return;
    this.#say([17]);
    setTimeout(() => this.#alive(), 5_000);
  }

  close() {
    if (this.readyState >= 2) return;
    this.readyState = 2;
    setTimeout(() => {
      this.readyState = 3;
      this.onclose?.();
    }, 1);
  }
}

/** Puts `SigningSocket` in the place of WebSockets until the test is over, for nodes whose newest version is `newest`, which say they are there if `alive`. */
function signing(t, newest, alive = false) {
  Object.assign(SigningSocket, { newest, alive, offered: [], opened: [] });
  stub(t, { WebSocket: SigningSocket });
}

const OLD_NODE = { address: { id: nodeId(0), url: 'ws://127.0.0.1:1' } };

test('a node that does not speak the version the client offers refuses it, and is tried again with the usual waits', async (t) => {
  // Each version down to 1 at once, then a wait before starting again at the newest.
  signing(t, 0);
  const { network, transport, log } = await client(t, { nodes: [OLD_NODE], n: 0, options: { reconnect: { minMs: 300, maxMs: 300 } } });
  await until('all five versions were refused twice', () => heard(log, 'nodeLost').length === 10);
  assert.deepEqual(SigningSocket.offered, [5, 4, 3, 2, 1, 5, 4, 3, 2, 1]);
  const refused = ['older', 'older', 'older', 'older', 'rejected: UnsupportedVersion'];
  assert.deepEqual(heard(log, 'nodeLost').map(([why]) => why), [...refused, ...refused]);
  const gaps = SigningSocket.opened.slice(1).map((at, index) => at - SigningSocket.opened[index]);
  assert.ok(gaps[4] >= 225, `${gaps}`);
  assert.deepEqual(transport.connects(), [10]);
  assert.equal(network.nodes()[0].ready, false);
});

/** Stops the clock and the timers of a test, and gives what lets `ms` go by in steps of 50, with whatever waits for a promise run in between. */
function stopped(t) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.now() });
  return async (ms) => {
    for (let gone = 0; gone < ms; gone += 50) {
      t.mock.timers.tick(50);
      await new Promise((done) => setImmediate(done));
    }
  };
}

test('a node that is off the list is left five minutes later, with a reason of its own, and connected to again only if it comes back', async (t) => {
  // Nodes that say they are there every five seconds, so that they are not taken to be silent.
  signing(t, 1, true);
  const pass = stopped(t);
  const [one, two] = [0, 1].map((n) => ({ id: nodeId(n), url: `ws://127.0.0.1:${n + 1}` }));
  const { network, transport, log } = await client(t, { nodes: [{ address: one }, { address: two }], n: 0 });
  const lost = () => heard(log, 'nodeLost').filter(([why]) => why !== 'older');
  await pass(500);
  assert.deepEqual(network.nodes().map(({ ready }) => ready), [true, true]);
  const connects = transport.connects();
  network.setNodes([one]);
  await pass(5 * 60_000 - 1_000);
  assert.deepEqual(lost(), []);
  await pass(2_000);
  assert.deepEqual(lost(), [['removed', two.id]]);
  await pass(60_000);
  assert.deepEqual([transport.connects(), lost().length, network.nodes().map(({ id, ready }) => [id, ready])], [connects, 1, [[one.id, true]]]);
  network.setNodes([one, two]);
  await pass(500);
  assert.deepEqual(network.nodes().map(({ ready }) => ready), [true, true]);
  assert.equal(transport.connects()[0], connects[0]);
});

test('a node that falls silent is lost after fifteen seconds, and connected to again after the usual wait', async (t) => {
  signing(t, 5);
  const pass = stopped(t);
  const { network, transport, log } = await client(t, { nodes: [OLD_NODE], n: 0, options: { reconnect: { minMs: 1_000, maxMs: 10_000 } } });
  await pass(500);
  assert.equal(network.nodes()[0].ready, true);
  await pass(14_000);
  assert.deepEqual(heard(log, 'nodeLost'), []);
  await pass(1_000);
  assert.deepEqual(heard(log, 'nodeLost'), [['silent', nodeId(0)]]);
  assert.deepEqual(transport.connects(), [1]);
  await pass(1_500);
  assert.deepEqual(transport.connects(), [2]);
});

/**
 * Holds `transport`, which does not say `direct`, to making no direct connection and taking no signal for one: every
 * link it has goes through a node. The links beneath are never asked for a connection, and a peer's signal never
 * reaches them.
 */
function noDirect(transport) {
  assert.equal(transport.direct, undefined);
  transport.openLink = () => assert.fail('a relay-only transport is asked for a direct connection');
  transport.signal = () => assert.fail('a relay-only transport is handed a signal for a direct connection');
  return transport;
}

// These cases replace the fake transport with real WebSockets, WebRTC and Noise.
test('a page that cannot connect directly downloads from a tab host through the node', { skip: NO_NODE }, async (t) => {
  const node = await startNode(t);
  stub(t, { window: new EventTarget(), location: { search: '' } });
  const native = noDirect(createNodeTransport({ bind: '127.0.0.1' }));
  const page = noDirect(browserTransport({ nodes: [node.address] }));
  const files = { 'block.json': blockFile('lamp.js'), 'lamp.js': '// ' + 'x'.repeat(350000) };
  const served = await host(t, { nodes: [node], files, options: { transport: native } });
  t.after(() => native.close());
  const visitor = await client(t, { nodes: [node], at: INSIDE, n: 1, options: { transport: page, nodes: undefined } });
  await until('the relayed scene arrives', () => heard(visitor.log, 'sceneComplete').length === 1);
  assert.equal(native.links().open, 0);
  assert.equal(visitor.network.peerRoute(served.network.key), 'relay');
  assert.equal(served.network.stats().links, 1);
  assert.deepEqual(heard(served.log, 'visitorJoined'), [[visitor.network.key]]);
  const programs = record(visitor.network, ['peerProgram']);
  assert.equal(served.network.sendProgram(visitor.network.key, Uint8Array.of(7, 8)), 'queued');
  await until('the program message arrives', () => programs.length === 1);
  assert.deepEqual(programs, [['peerProgram', served.network.key, [7, 8]]]);
});

test('a standalone host delivers files and program messages directly and fails closed when UDP is blocked', { skip: NO_NODE }, async (t) => {
  const node = await startNode(t);
  const socket = () => {
    const transport = createNodeTransport({ bind: '127.0.0.1' });
    t.after(() => transport.close());
    return transport;
  };
  const files = { 'block.json': blockFile('lamp.js'), 'lamp.js': '// ' + 'x'.repeat(350000) };
  const served = await host(t, { nodes: [node], files, options: { transport: socket(), client: 'standalone' } });
  const key = served.network.key;
  const visitor = await client(t, { nodes: [node], at: INSIDE, n: 1, options: { transport: socket() } });
  await until('the direct download completes', () => heard(visitor.log, 'sceneComplete').length === 1);
  assert.equal(visitor.network.peerRoute(key), 'direct');
  assert.equal(served.network.peerRoute(visitor.network.key), 'direct');
  const programs = record(visitor.network, ['peerProgram']);
  assert.equal(served.network.sendProgram(visitor.network.key, Uint8Array.of(7)), 'queued');
  await until('the program message arrives directly', () => programs.length === 1);
  assert.deepEqual(programs, [['peerProgram', key, [7]]]);

  const statements = record(served.network, ['peerAbout']);
  visitor.network.setAbout(Uint8Array.of(5));
  visitor.network.setPresence(true);
  visitor.network.setInside(key);
  await until('the host hears the opted-in statement', () => statements.length === 1);
  visitor.network.setPresence(false);
  await until('the statement is withdrawn', () => statements.length === 2);
  assert.deepEqual(statements.map(([, , bytes]) => bytes), [[5], []]);
  visitor.network.setInside();

  const blocked = socket();
  let attempts = 0;
  blocked.openLink = () => { attempts++; };
  blocked.signal = () => {};
  const other = await client(t, { nodes: [node], at: INSIDE, n: 2, options: { transport: blocked } });
  await until('the other player joins over the relay', () => other.network.peerRoute(visitor.network.key) === 'relay' && attempts > 0);
  await sleep(2500);
  assert.equal(other.network.peerRoute(key), undefined);
  assert.equal(served.network.peerRoute(other.network.key), undefined);
  assert.equal(heard(other.log, 'sceneComplete').length, 0);
});

test('two that speak through a node that dies speak through another within a second, beside the direct attempt', { skip: NO_NODE }, async (t) => {
  const one = await startNode(t, { id: nodeId(0), world: [nodeId(1)] });
  const two = await startNode(t, { id: nodeId(1), world: [nodeId(0)] });
  const peers = [];
  const carried = [0, 0];
  let probes = 0;
  for (const n of [0, 1]) {
    const transport = createNodeTransport({ bind: '127.0.0.1', direct: true });
    const { openLink, sendNode } = transport;
    // The direct way is tried and never found, as behind two routers that let nothing in.
    transport.signal = () => {};
    transport.openLink = (...args) => ((probes += 1), openLink(...args));
    transport.sendNode = (bytes, slot) => ((carried[slot] += 1), sendNode(bytes, slot));
    peers.push(await client(t, { nodes: [one, two], n, at: INSIDE, options: { transport } }));
    sway(t, peers[n].network, INSIDE);
    t.after(() => transport.close());
  }
  await until('both join over a relay', () => peers.every(({ log, network }) =>
    heard(log, 'peerJoined').length === 1 && network.nodes().every((node) => node.ready)));
  carried.fill(0);
  await sleep(1_000);
  const carrier = carried[0] > carried[1] ? 0 : 1;
  probes = 0;
  await [one, two][carrier].stop();
  const lostAt = Date.now();
  await until('both join again', () => peers.every(({ log }) => heard(log, 'peerJoined').length === 2));
  assert.ok(Date.now() - lostAt < 1_000, `it took ${Date.now() - lostAt} ms`);
  assert.equal(probes, 2, 'each begins one direct attempt beside the relay');
  for (const n of [0, 1]) assert.equal(peers[n].network.peerRoute(peers[1 - n].network.key), 'relay');
});

test('two pages that cannot connect directly use a common node and rejoin after its death', { skip: NO_NODE }, async (t) => {
  const one = await startNode(t, { id: nodeId(0), world: [nodeId(1)] });
  const two = await startNode(t, { id: nodeId(1), world: [nodeId(0)] });
  stub(t, { window: new EventTarget(), location: { search: '' } });
  const pages = [];
  const requested = [];
  const request = Buffer.concat([Buffer.of(255), Buffer.from('mv-relay'), Buffer.of(1, 1)]);
  for (const n of [0, 1]) {
    const nodes = n ? [one, two] : [two, one];
    const transport = noDirect(browserTransport({ nodes: nodes.map((node) => node.address) }));
    const send = transport.sendNode;
    transport.sendNode = (bytes, slot) => {
      if (Buffer.from(bytes).includes(request)) requested.push(nodes[slot]);
      send(bytes, slot);
    };
    pages.push(await client(t, { nodes, n, options: { transport, nodes: undefined } }));
  }
  await until('both pages sign in to both nodes', () => pages.every(({ network }) => network.nodes().every((n) => n.ready)));
  for (const { network } of pages) network.setPose(poseAt(INSIDE));
  await until('both pages join', () => pages.every(({ log, network }) =>
    heard(log, 'peerJoined').length === 1 && network.nodes().every((n) => n.ready)));
  // Either introduction may arrive first, even after both sign-ins.
  assert.equal(requested.length, 1);
  await requested[0].stop();
  await until('both pages rejoin', () => pages.every(({ log }) => heard(log, 'peerJoined').length === 2));
  assert.notEqual(requested.at(-1), requested[0]);
  for (const { log } of pages) assert.equal(heard(log, 'peerLeft').length, 1);
});

test('delayed direct checks promote an active encrypted link without a second join', { skip: NO_NODE }, async (t) => {
  const node = await startNode(t);
  const peers = [];
  const delayed = [];
  let hold = true;
  let direct = 0;
  for (const n of [0, 1]) {
    const transport = createNodeTransport({ bind: '127.0.0.1', direct: true });
    const signal = transport.signal;
    const send = transport.sendDatagram;
    transport.signal = (...args) => hold ? delayed.push(() => signal(...args)) : signal(...args);
    transport.sendDatagram = (...args) => { direct++; send(...args); };
    peers.push(await client(t, { nodes: [node], n, at: INSIDE, options: { transport } }));
    t.after(() => transport.close());
  }
  await until('both peers join over relay', () => peers.every(({ log }) => heard(log, 'peerJoined').length === 1));
  assert.equal(direct, 0);
  assert.equal(peers[0].network.peerRoute(peers[1].network.key), 'relay');
  assert.ok(delayed.length);
  // Each has the longest section there is for the other. It arrives whole by either route.
  const longest = [0, 1].map((n) => Uint8Array.from({ length: 888 }, (_, i) => i + n));
  const sections = peers.map(({ network }) => {
    const got = [];
    network.on('peerSection', (_, bytes) => got.push(bytes));
    return got;
  });
  const whole = (got, n) => got.every((bytes) => Buffer.compare(bytes, longest[1 - n]) === 0);
  peers.forEach(({ network }, n) => assert.equal(network.setSection(longest[n], [peers[1 - n].network.key]), true));
  await until('sections through the node', () => sections.every((got) => got.length >= 4));
  assert.equal(direct, 0);
  hold = false;
  delayed.forEach((pass) => pass());
  await until('direct poses resume', () => direct >= 4);
  const onRelay = sections.map((got) => got.length);
  await until('sections on the direct link', () => sections.every((got, n) => got.length >= onRelay[n] + 8));
  assert.ok(sections.every(whole));
  for (const { log, network } of peers) {
    assert.equal(network.peerRoute(heard(log, 'peerJoined')[0][0]), 'direct');
    assert.equal(heard(log, 'peerJoined').length, 1);
    assert.equal(heard(log, 'peerLeft').length, 0);
  }
});

test('two relay-only pages speak on the channel for voice through the node, and their link stays as it was', { skip: NO_NODE }, async (t) => {
  const node = await startNode(t);
  let made = 0;
  const RTCPeerConnection = class { constructor() { made += 1; throw new Error('no connection is made'); } };
  stub(t, { window: new EventTarget(), location: { search: '' }, RTCPeerConnection });
  const pages = [];
  for (const n of [0, 1]) {
    const transport = noDirect(browserTransport({ nodes: [node.address] }));
    const page = await client(t, { nodes: [node], n, at: INSIDE, options: { transport, nodes: undefined } });
    const voice = { opened: [], closed: [], messages: [] };
    // Voice may ask for its channels before the network has begun or after: either way it is told of the relayed link.
    page.network.voice.start({
      opened: (peer) => voice.opened.push(peer),
      closed: (peer) => voice.closed.push(peer),
      message: (peer, bytes) => voice.messages.push([peer, Buffer.from(bytes)]),
    });
    pages.push({ ...page, voice });
  }
  await until('both join over the relay', () => pages.every(({ log }) => heard(log, 'peerJoined').length === 1));
  const keys = pages.map(({ network }) => network.key);
  await until('both are told the channel is open', () => pages.every(({ voice }, n) => voice.opened.includes(keys[1 - n])));
  for (const n of [0, 1]) {
    assert.equal(pages[n].network.peerRoute(keys[1 - n]), 'relay');
    assert.equal(pages[n].network.voice.open(keys[1 - n]), true);
  }
  const said = [Uint8Array.of(1, 2, 3), Uint8Array.of(0xfd, 0xfe, 0xff), new Uint8Array(MAX_VOICE_BYTES).fill(7)];
  for (const bytes of said) assert.equal(pages[0].network.voice.send(keys[1], bytes), true);
  assert.equal(pages[0].network.voice.send(keys[1], new Uint8Array(MAX_VOICE_BYTES + 1)), false);
  assert.equal(pages[1].network.voice.send(keys[0], Uint8Array.of(9)), true);
  await until('each message arrives whole', () => pages[1].voice.messages.length === 3 && pages[0].voice.messages.length === 1);
  assert.deepEqual(pages[1].voice.messages, said.map((bytes) => [keys[0], Buffer.from(bytes)]));
  assert.deepEqual(pages[0].voice.messages, [[keys[1], Buffer.of(9)]]);
  // None of it reached the client as a message of the link, which would have ended the link.
  await sleep(300);
  for (const { log, voice } of pages) {
    assert.equal(heard(log, 'peerLeft').length, 0);
    assert.deepEqual(voice.closed, []);
  }
  pages[1].end();
  await until('the channel is said to be gone with the link', () => pages[0].voice.closed.includes(keys[1]));
  assert.equal(made, 0, 'a relay-only page makes no RTCPeerConnection');
});

function twoBots(t, node, expected) {
  const bot = built('mv-bot', 'MV_BOT');
  assert.ok(bot, 'the built mv-bot (cargo build --release -p mv-bot), or MV_BOT');
  const bots = spawn(bot, [
    '--node', `${node.id}@${node.url}`, '--count', '2', '--seed', '77', '--area', '0', '--speed', '0',
    '--center', INSIDE.join(','), '--seconds', '12', '--stats', '0', '--expect-joined', String(expected),
  ], { stdio: ['ignore', 'pipe', 'pipe'] });
  const said = [];
  bots.stdout.on('data', (bytes) => said.push(String(bytes)));
  bots.stderr.on('data', (bytes) => said.push(String(bytes)));
  const exited = new Promise((done) => bots.on('exit', done));
  t.after(() => bots.kill('SIGKILL'));
  return { exited, said };
}

test('default bots visit a standalone host directly and stay linked to each other', { skip: NO_NODE }, async (t) => {
  const node = await startNode(t);
  const transport = createNodeTransport({ bind: '127.0.0.1' });
  t.after(() => transport.close());
  const files = { 'block.json': blockFile('lamp.js'), 'lamp.js': '// a block' };
  const served = await host(t, { nodes: [node], files, options: { transport, client: 'standalone' } });
  const { exited, said } = twoBots(t, node, 2);
  await until('both bots join the host', () => heard(served.log, 'peerJoined').length === 2);
  for (const [peer] of heard(served.log, 'peerJoined')) assert.equal(served.network.peerRoute(peer), 'direct');
  assert.equal(await exited, 0, said.join(''));
});

test('default bots reach players over the relay', { skip: NO_NODE }, async (t) => {
  const node = await startNode(t);
  let made = 0;
  const RTCPeerConnection = class { constructor() { made += 1; throw new Error('no connection is made'); } };
  stub(t, { window: new EventTarget(), location: { search: '' }, RTCPeerConnection });
  const page = await client(t, {
    nodes: [node], n: 0, at: INSIDE,
    options: { transport: noDirect(browserTransport({ nodes: [node.address] })), nodes: undefined },
  });
  const native = noDirect(createNodeTransport({ bind: '127.0.0.1' }));
  t.after(() => native.close());
  const hostAt = [INSIDE[0] + 1, INSIDE[1]];
  const host = await client(t, { nodes: [node], n: 1, at: hostAt, options: { transport: native } });
  // Two bots stand where the two are, and stay, and say at the end whether each had all three joined.
  const { exited, said } = twoBots(t, node, 3);
  await until('the page and the host each join both bots and each other', () =>
    [page, host].every(({ log }) => heard(log, 'peerJoined').length === 3), 20_000);
  for (const { log, network } of [page, host]) {
    for (const [peer] of heard(log, 'peerJoined')) assert.equal(network.peerRoute(peer), 'relay');
  }
  assert.equal(await exited, 0, said.join(''));
  assert.equal(made, 0, 'nobody made an RTCPeerConnection');
});

// Real node, client WASM and host worlds. Pace the downstream socket so that
// the receiver, rather than the loopback interface, determines delivery time.
async function relayDownload(t, index, nodes, box, at, areas) {
  const transport = noDirect(createNodeTransport({ bind: '127.0.0.1' }));
  t.after(() => transport.close());
  const files = { 'block.json': blockFile('m.js'), 'm.js': '// ' + String(index).repeat(3_000_000) };
  return host(t, { nodes, n: 10 + index, files, options: { transport, areas }, hosting: { box, at } });
}

async function downloadClient(t, nodes, at, areas) {
  const transport = noDirect(createNodeTransport({ bind: '127.0.0.1' }));
  t.after(() => transport.close());
  return client(t, { nodes, at, n: 1, options: { transport, areas } });
}

async function downloaded(visitor, count, timeout) {
  await until('all 3 MB files arrive without retries', () => {
    assert.equal(heard(visitor.log, 'peerLeft').length, 0, 'link was cut');
    assert.equal(heard(visitor.log, 'nodeLost').length, 0);
    return heard(visitor.log, 'sceneComplete').length === count;
  }, timeout);
  assert.equal(heard(visitor.log, 'peerJoined').length, count);
  const bytes = visitor.network.counters().blobBytesReceived;
  assert.ok(bytes >= count * 3000000 && bytes < count * 3100000, String(bytes));
}

test('two concurrent relayed downloads share a single visitor budget', { skip: NO_NODE }, async (t) => {
  // Cross a four metre lane so the first visit still stands when the second download begins.
  const id = nodeId(0);
  const areas = [{ name: 'lane', districts: [1, 0, 1, 0], nodes: [id], rules: { margin: 12, gap: 4, maxSide: 60 } }];
  using dir = mkdtempDisposableSync(join(tmpdir(), 'mv-lane-'));
  const file = join(dir.path, 'world.json');
  const ids = [id, nodeId(1)]; // The second node covers open ground.
  writeFileSync(file, JSON.stringify({ nodes: ids.map(id => ({ id })), areas }));
  const nodes = await Promise.all(ids.map(id => startNode(t, { id, file })));
  const hosts = [
    await relayDownload(t, 1, nodes, [281, 25, 10, 10, 5], [286, 30], areas),
    await relayDownload(t, 2, nodes, [295, 25, 10, 10, 5], [300, 30], areas),
  ];
  await until('both hosts serve their files', () => hosts.every(h => heard(h.log, 'blockLive').length));
  const at = [292, 30];
  const visitor = await downloadClient(t, nodes, at, areas);
  await until('the first visit starts', () => visitor.network.visits().get(hosts[0].network.key) === 'visiting');
  at[0] = 294;
  await downloaded(visitor, 2, 100000);
  for (const h of hosts) assert.equal(visitor.network.peerRoute(h.network.key), 'relay');
});

test('a 96 KiB/s visitor receives 3 MB and live poses on one relay', { skip: NO_NODE }, async (t) => {
  const node = await startNode(t);
  const served = await relayDownload(t, 1, [node], BOX, [30, 30]);
  const proxy = spawn('python3', [fileURLToPath(new URL('./fixtures/slow-reader.py', import.meta.url)), String(node.port)]);
  t.after(() => proxy.kill());
  const port = await new Promise((resolve, reject) => {
    proxy.once('error', reject);
    proxy.once('exit', () => reject(new Error('proxy failed to start')));
    proxy.stdout.once('data', (line) => resolve(Number(line)));
  });
  const visitor = await downloadClient(t, [{ address: { id: node.id, url: 'ws://127.0.0.1:' + port } }], INSIDE);
  swayAsHost(t, served.network, [30, 30], [visitor]);
  let worst = 0, last = 0, gap = 0, poses = 0;
  visitor.network.on('peerPose', (_, pose, time) => {
    const now = Date.now();
    worst = Math.max(worst, now - time);
    if (last) gap = Math.max(gap, now - last);
    last = now;
    poses++;
  });
  await downloaded(visitor, 1, 90000);
  t.diagnostic(`${poses} poses, worst age ${worst} ms, longest gap ${gap} ms`);
  assert.ok(poses > 50 && worst < 1500 && gap < 1500);
});

test('direct opening during the last handshake flight joins only once', { skip: NO_NODE }, async (t) => {
  const node = await startNode(t);
  const peers = [];
  const held = [];
  const opened = [];
  let release = false;
  let directAttempts = 0;
  let ready;
  const flight = (kind) => Buffer.concat([Buffer.of(255), Buffer.from('mv-relay'), Buffer.of(1, kind)]);
  for (const n of [0, 1]) {
    const transport = createNodeTransport({ bind: '127.0.0.1', direct: true });
    t.after(() => transport.close());
    const { start, signal, openLink } = transport;
    transport.openLink = (...args) => { directAttempts++; openLink(...args); };
    transport.signal = (peer, bytes) => {
      if (release) return signal(peer, bytes);
      const copy = bytes.slice();
      held.push(() => signal(peer, copy));
    };
    transport.start = (events, settings) => start({
      ...events,
      linkOpened(peer) { opened.push(() => events.linkOpened(peer)); },
      nodeFrame(bytes, slot) {
        const copy = Buffer.from(bytes);
        if (copy.includes(flight(2))) {
          release = true;
          held.splice(0).forEach((pass) => pass());
        }
        // Allow the signed WebRTC answer to precede the final handshake
        // flight. Keep READY and all later frames on that socket in order.
        if (copy.includes(flight(4))) ready = [];
        if (ready) ready.push(() => events.nodeFrame(copy, slot));
        else setTimeout(() => events.nodeFrame(copy, slot), 50);
      },
    }, settings);
    peers.push(await client(t, { nodes: [node], n, at: INSIDE, options: { transport } }));
  }
  await until('both channels open while READY is in transit', () => ready && opened.length === 2);
  opened.forEach((pass) => pass());
  const pending = ready;
  ready = undefined;
  pending.forEach((pass) => pass());
  await until('both peers joined on direct', () => peers.every(({ network, log }, i) =>
    network.peerRoute(peers[1 - i].network.key) === 'direct' && heard(log, 'peerJoined').length > 0));
  assert.equal(directAttempts, 2);
  for (const { log } of peers) {
    assert.equal(heard(log, 'peerJoined').length, 1);
    assert.equal(heard(log, 'peerLeft').length, 0);
  }
});

test('direct promotion during downloads preserves ordered programs and live poses', { skip: NO_NODE }, async (t) => {
  const node = await startNode(t);
  const count = Number(process.env.MV_SWITCH_VISITORS ?? 6);
  // Switch every host download at once. Let unrelated visitor-to-visitor
  // connections open normally. Otherwise 30 visitors would synchronously
  // negotiate another 435 native connections on the same JS thread.
  const held = [];
  let hold = true;
  function make(isHost = false) {
    const transport = createNodeTransport({ bind: '127.0.0.1', direct: true });
    t.after(() => transport.close());
    const signal = transport.signal;
    transport.signal = (peer, bytes) => {
      if (!hold || (!isHost && peer !== hostKey)) return signal(peer, bytes);
      const copy = bytes.slice();
      held.push(() => signal(peer, copy));
    };
    return transport;
  }
  const files = { 'block.json': blockFile('m.js'), 'm.js': '// ' + 'x'.repeat(3_000_000) };
  const served = await host(t, { nodes: [node], files, options: { transport: make(true) }, hosting: { maxVisitors: 32 } });
  const hostKey = served.network.key;
  const visitors = [];
  for (let n = 1; n <= count; n++) {
    const c = await client(t, { nodes: [node], n, at: INSIDE, options: { transport: make() } });
    const v = { ...c, sent: 0, returned: 0, toHost: [], toVisitor: [], last: 0, gap: 0 };
    c.network.on('peerPose', (p) => {
      if (p !== hostKey) return;
      const now = Date.now();
      if (v.last) v.gap = Math.max(v.gap, now - v.last);
      v.last = now;
    });
    c.network.on('peerProgram', (p, b) => { if (p === hostKey) v.toVisitor.push(b[0]); });
    visitors.push(v);
  }
  swayAsHost(t, served.network, [30, 30], visitors);
  served.network.on('peerProgram', (p, b) => visitors.find((v) => v.network.key === p)?.toHost.push(b[0]));
  await until('every visitor downloads over relay', () => visitors.every((v) =>
    v.network.peerRoute(hostKey) === 'relay' && v.network.counters().blobBytesReceived > 40000 && v.last), 40000);
  const talk = setInterval(() => {
    for (const v of visitors) {
      if (served.network.sendProgram(v.network.key, Uint8Array.of(v.sent)) === 'queued') v.sent++;
      if (v.network.sendProgram(hostKey, Uint8Array.of(v.returned)) === 'queued') v.returned++;
    }
  }, 45);
  t.after(() => clearInterval(talk));
  await sleep(1500);
  hold = false;
  held.splice(0).forEach((pass) => pass());
  await until('every visitor switches', () => visitors.every((v) => v.network.peerRoute(hostKey) === 'direct'), 15000);
  const switched = Date.now();
  await sleep(500);
  clearInterval(talk);
  await until('program traffic drains', () => visitors.every((v) =>
    v.toHost.length === v.returned && v.toVisitor.length === v.sent));
  const worst = Math.max(...visitors.map(v => v.gap));
  t.diagnostic(`${count} visitors, longest pose gap ${worst} ms`);
  for (const v of visitors) {
    assert.ok(v.sent && v.returned);
    assert.ok(v.last > switched, 'poses stopped on direct');
    assert.deepEqual(v.toVisitor, Array.from({ length: v.sent }, (_, i) => i % 256));
    assert.deepEqual(v.toHost, Array.from({ length: v.returned }, (_, i) => i % 256));
    assert.equal(heard(v.log, 'peerLeft').filter(([peer]) => peer === hostKey).length, 0);
  }
  assert.ok(worst < 1000);
});
