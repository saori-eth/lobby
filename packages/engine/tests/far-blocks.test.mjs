// The blocks far away (../systems/Network.ts, `watchBlocks`): which there are and what they look like, by the lists that real
// `mv-node`s give out over plain HTTP, through a cache in front of one (./cache.mjs), and their exteriors after that. When a
// list is asked for again, and what counts more than one, is tested in packages/network/client-core and tools/sim.

import './resolve-ts.mjs';

import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { CACHE, cacheOf, frameTo } from './cache.mjs';
import { FakeTransport } from './fakes.mjs';
import { NO_NODE, nodeId, startNode } from './node.mjs';

const { World } = await import('../World.ts');
const { Network } = await import('../systems/Network.ts');
const { avatarCache } = await import('../extras/transport/AvatarCache.ts');
const { createBlockFormat } = await import('../extras/host/HostFolder.ts');
const clientModule = await import('../wasm/mv_client_web.js');

const WASM = new Uint8Array(readFileSync(new URL('../wasm/mv_client_web_bg.wasm', import.meta.url)));
clientModule.initSync({ module: WASM });

/** Three blocks: one beside the viewers, who stand at 30, 30, one 1.5 km off, and one 3.6 km off in another region. */
const BOXES = [[40, 40, 10, 10, 5], [1550, 40, 10, 10, 5], [-3030, -2010, 10, 10, 5]];
const SOLID = [0, 128, 255, 63, 0, 255];
/** The most an exterior may be. */
const MOST = clientModule.max_exterior_len();
const opts = { skip: NO_NODE, timeout: 60_000 };
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const random = (length) => new Uint8Array(randomBytes(length));

async function until(what, check, ms = 20_000) {
  for (const end = Date.now() + ms; !check(); await sleep(10)) if (Date.now() > end) throw new Error(`gave up waiting until ${what}`);
}

let clients = 0;

/** The page's frame as it was before it knew of files whose length nobody knows. */
function frameBefore(url) {
  const frame = frameTo(url);
  return { ...frame, post: ({ upTo, ...message }) => frame.post(message) };
}

/** A network signed in to these nodes that stands at x, z. */
async function client(t, nodes, { cache, frame = frameTo, at: [x, z] = [30, 30], host = false } = {}) {
  const n = ++clients;
  const world = new World();
  const network = world.register('network', Network);
  const transport = new FakeTransport();
  if (cache) transport.fetchCached = avatarCache(frame(cache.url));
  const exteriors = [], missed = [], blocks = new Map();
  network.on('farBlock', (bounds, hash, length, solids) => {
    const [x, z] = bounds;
    if (hash || solids.length) blocks.set(`${x},${z}`, { bounds: [...bounds.slice(0, 5)], hash, length, solids: [...solids] });
    else blocks.delete(`${x},${z}`);
  });
  network.on('exterior', (bounds, hash, bytes) => exteriors.push({ bounds: [...bounds.slice(0, 5)], hash, bytes }));
  network.on('exteriorMissed', (bounds, hash) => missed.push({ bounds: [...bounds.slice(0, 5)], hash }));
  const seed = (byte) => new Uint8Array(32).fill(byte).fill(n, 0, 1);
  await world.init({
    transport, wasm: WASM, identity: { rootSeed: seed(1), deviceSeed: seed(2) },
    nodes: nodes.map(({ address }) => address), reconnect: { minMs: 20, maxMs: 300 }, ...(host ? { client: 'host' } : {}),
  });
  const pose = new Float32Array(29);
  pose.set([x, 0, z]);
  pose.set([x, 1.6, z], 6);
  pose[12] = 1;
  const standing = setInterval(() => network.setPose(pose), 25);
  t.after(() => (clearInterval(standing), world.destroy()));
  await until('it is signed in', () => network.identity !== undefined && network.nodes().every((node) => node.ready));
  return {
    network, blocks, exteriors, missed,
    /** The paths that nodes were asked for themselves. */
    asked: () => transport.log.filter(([what]) => what === 'fetchAvatar').map(([, , path]) => path),
  };
}

const reading = createBlockFormat(clientModule.packProgram).load(new Map([
  ['block.json', new TextEncoder().encode(JSON.stringify({ size: [10, 5, 10], main: 'main.js' }))],
  ['main.js', new TextEncoder().encode('export function outside() {}\n')],
]));
assert.deepEqual(reading.errors, []);

/** The hosts of the three blocks, live at both nodes, with these exteriors, or none for one that is empty. */
async function hosting(t, nodes, exteriors) {
  return Promise.all(BOXES.map(async (box, index) => {
    const { network } = await client(t, nodes, { host: true, at: [box[0] - 10, box[1] - 10] });
    const shows = (bytes) => void network.setScene(reading.manifest, [new TextEncoder().encode('export function outside() {}\n')], new Uint8Array([...SOLID, ...SOLID]), bytes);
    shows(exteriors[index]);
    network.claim(box, 4);
    await until('the block is live at both nodes', () => network.hosting()?.first && network.hosting().second);
    return { network, shows };
  }));
}

/** Two nodes that know of each other, started with these arguments. */
function nodesOf(t, args = []) {
  const ids = [nodeId(0), nodeId(1)];
  return Promise.all(ids.map((id, index) => startNode(t, { id, world: [ids[1 - index]], args })));
}

/** What a viewer is to be told of the blocks with these exteriors. */
const told = (exteriors) => BOXES.map((bounds, index) => {
  const bytes = exteriors[index];
  return { bounds, hash: clientModule.blob_name(bytes) ?? '', length: bytes.length, solids: bytes.length ? [] : [...SOLID, ...SOLID] };
});
const known = (viewer) => BOXES.map(([x, z]) => viewer.blocks.get(`${x},${z}`));
const isTold = (viewer, exteriors) => until('it is told of the blocks', () => JSON.stringify(known(viewer)) === JSON.stringify(told(exteriors)));

/** Has a viewer get the exterior of block `index`. */
async function gets(viewer, index, bytes) {
  const before = viewer.exteriors.length;
  viewer.network.requestExterior(BOXES[index][0], BOXES[index][1], clientModule.blob_name(bytes), false);
  await until('the exterior comes', () => viewer.exteriors.length > before);
  const { bounds, bytes: came } = viewer.exteriors.at(-1);
  assert.deepEqual(bounds, BOXES[index]);
  assert.equal(Buffer.compare(came, bytes), 0);
}

test('every block for kilometres is told of, near and far, and its exterior comes from the nodes', opts, async (t) => {
  const nodes = await nodesOf(t);
  const exteriors = [random(500), random(MOST), new Uint8Array()];
  await hosting(t, nodes, exteriors);
  const viewer = await client(t, nodes);
  viewer.network.watchSkyline(4);
  viewer.network.watchBlocks(8000);
  await isTold(viewer, exteriors);
  assert.equal(viewer.blocks.size, 3);
  await gets(viewer, 0, exteriors[0]);
  await gets(viewer, 1, exteriors[1]);

  // No node gives the next any more, and no connection told of it.
  for (const node of nodes) await node.stop();
  viewer.network.requestExterior(BOXES[1][0], BOXES[1][1], clientModule.blob_name(exteriors[1]), false);
  await until('it is said that nobody gave it', () => viewer.missed.length);
  assert.deepEqual(viewer.missed, [{ bounds: BOXES[1], hash: clientModule.blob_name(exteriors[1]) }]);
  // What is known stays until somebody says otherwise, and goes when nobody wants to know it.
  assert.equal(viewer.blocks.size, 3);
  viewer.network.watchBlocks(0);
  assert.equal(viewer.blocks.size, 0);
});

test('with a cache in front the nodes give each list once, and what goes wrong there costs nobody the blocks', opts, async (t) => {
  const nodes = await nodesOf(t, ['--cdn-url', CACHE]);
  const cache = await cacheOf(t, nodes[0]);
  const exteriors = [random(500), random(MOST), new Uint8Array()];
  const hosts = await hosting(t, nodes, exteriors);
  const watching = async (frame) => {
    const viewer = await client(t, nodes, { cache, frame });
    viewer.network.watchBlocks(4000);
    await isTold(viewer, exteriors);
    return viewer;
  };
  const viewers = await Promise.all([watching(), watching(), watching(), watching()]);
  assert.deepEqual(viewers.flatMap((viewer) => viewer.asked()), []);
  // Four regions meet where they stand, and there is a list for each of three tiles.
  const { length } = cache.paths.filter((path) => path.startsWith('/blocks/'));
  assert.deepEqual([new Set(cache.paths).size, cache.paths.length, length], [7, 7, 4]);
  await Promise.all(viewers.map((viewer) => gets(viewer, 1, exteriors[1])));
  assert.equal(cache.paths.length, 8);
  assert.deepEqual(viewers.flatMap((viewer) => viewer.asked()), []);

  // Of an index such a frame gives nothing, and the lists come from the cache all the same.
  const asked = (await watching(frameBefore)).asked();
  assert.ok(asked.length > 0 && asked.every((path) => path.startsWith('/blocks/')), asked.join());

  for (const mode of ['altered', 'old', 'down']) {
    cache.mode = mode;
    const viewer = await watching();
    assert.ok(viewer.asked().some((path) => path.startsWith('/blocks/')), mode);
  }

  // A block that changes has a new list, which whoever comes after is told of.
  cache.mode = 'down';
  exteriors[1] = random(700);
  hosts[1].shows(exteriors[1]);
  await sleep(10_500);
  await gets(await watching(), 1, exteriors[1]);
});

test('nodes that give nothing over http leave a page with the blocks near it', opts, async (t) => {
  const nodes = await nodesOf(t, ['--exterior-traffic', '0']);
  const exteriors = [random(500), random(500), new Uint8Array()];
  await hosting(t, nodes, exteriors);
  const viewer = await client(t, nodes);
  viewer.network.watchSkyline(4);
  viewer.network.watchBlocks(4000);
  await until('it is told of the block', () => viewer.blocks.size);
  await until('it asked for lists', () => viewer.asked().length);
  await sleep(500);
  assert.deepEqual([...viewer.blocks.values()], [told(exteriors)[0]]);
  await gets(viewer, 0, exteriors[0]);
});
