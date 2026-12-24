// The whole exterior of a block, from its host to somebody near it who does not visit it (../systems/Network.ts): over
// plain HTTP from the real `mv-node`s that hold its claim, through a cache in front of one (./cache.mjs), and on a node's
// connection where nothing else gives it. Its bytes are random here: what is in them, and when the page asks for one, is
// for ./exterior.test.mjs.
//
// `MV_OLD_TREE` names a checkout of an earlier version, as for ./avatar-files.test.mjs, with its WASM and its node in
// place: then nodes, hosts and pages of that version are put beside these.

import './resolve-ts.mjs';

import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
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

const OLD_TREE = process.env.MV_OLD_TREE;
const NO_OLD = NO_NODE || (OLD_TREE ? false : 'MV_OLD_TREE names no checkout of an earlier version');
const NOW = { World, Network, wasm: WASM };

/** The most an exterior may be, and what it was before node version 5. */
const MOST = clientModule.max_exterior_len(), BEFORE = 2048;
/** The block: its corner, its width and depth, and its height. */
const BOX = [40, 40, 10, 10, 5];
/** Its preview: six solids. */
const FACADE = new Uint8Array(Array.from({ length: 6 }, () => [0, 128, 255, 63, 0, 255]).flat());
const opts = { skip: NO_NODE, timeout: 60_000 };
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const random = (length) => new Uint8Array(randomBytes(length));

async function until(what, check, ms = 15_000) {
  for (const end = Date.now() + ms; !check(); await sleep(10)) if (Date.now() > end) throw new Error(`gave up waiting until ${what}`);
}

let clients = 0;

/** A network signed in to these nodes that stands beside the block. `of` is its version. */
async function client(t, nodes, { cache, of = NOW, host = false } = {}) {
  const n = ++clients;
  const world = new of.World();
  const network = world.register('network', of.Network);
  const transport = new FakeTransport();
  if (cache) transport.fetchCached = avatarCache(frameTo(cache.url));
  const facades = [], exteriors = [];
  network.on('facade', (bounds, parts, hash) => facades.push({ bounds: [...bounds.slice(0, 5)], parts: [...parts], hash }));
  network.on('exterior', (bounds, hash, bytes) => exteriors.push({ bounds: [...bounds], hash, bytes }));
  const seed = (byte) => new Uint8Array(32).fill(byte).fill(n, 0, 1);
  await world.init({
    transport, wasm: of.wasm, identity: { rootSeed: seed(1), deviceSeed: seed(2) },
    nodes: nodes.map(({ address }) => address), reconnect: { minMs: 20, maxMs: 300 }, ...(host ? { client: 'host' } : {}),
  });
  const pose = new Float32Array(29);
  pose.set([30, 0, 30]);
  pose.set([30, 1.6, 30], 6);
  pose[12] = 1;
  const standing = setInterval(() => network.setPose(pose), 25);
  t.after(() => (clearInterval(standing), world.destroy()));
  await until('it is signed in', () => network.identity !== undefined && network.nodes().every((node) => node.ready));
  if (!host) network.watchSkyline(4);
  return {
    network, facades, exteriors,
    /** The requests to nodes for exteriors over HTTP: the ids of the nodes. */
    asked: () => transport.log.filter(([what, , path]) => what === 'fetchAvatar' && path.startsWith('/blobs/')).map(([, id]) => id),
    /** Waits until it is told of this exterior, asks for it, and resolves once it has come. */
    async gets(bytes, retry = false) {
      const hash = clientModule.blob_name(bytes);
      await until('it is told of the exterior', () => facades.at(-1)?.hash === hash);
      assert.deepEqual([facades.at(-1).bounds, facades.at(-1).parts], [BOX, [...FACADE]]);
      const before = exteriors.length;
      network.requestExterior(BOX[0], BOX[1], hash, retry);
      await until('the exterior comes', () => exteriors.length > before);
      assert.equal(exteriors.at(-1).hash, hash);
      assert.ok(Buffer.compare(exteriors.at(-1).bytes, bytes) === 0);
    },
  };
}

const reading = createBlockFormat(clientModule.packProgram).load(new Map([
  ['block.json', new TextEncoder().encode(JSON.stringify({ size: [BOX[2], BOX[4], BOX[3]], main: 'main.js' }))],
  ['main.js', new TextEncoder().encode('export function outside() {}\n')],
]));
assert.deepEqual(reading.errors, []);

/** The host of the block, live at both of these nodes. `shows` puts another exterior in the place of the one it has. */
async function hosting(t, nodes, bytes, of = NOW) {
  const { network } = await client(t, nodes, { host: true, of });
  const shows = (next) => void network.setScene(reading.manifest, [new TextEncoder().encode('export function outside() {}\n')], FACADE, next);
  shows(bytes);
  network.claim(BOX, 4);
  await until('the block is live at both nodes', () => network.hosting()?.first && network.hosting().second);
  return { network, shows };
}

/** Two nodes that know of each other, started with these arguments. `bins` names other programs for them. */
function nodesOf(t, args = [], bins = [undefined, undefined]) {
  const ids = bins.map((_, index) => nodeId(index));
  return Promise.all(ids.map((id, index) => startNode(t, { id, world: ids.filter((other) => other !== id), args, ...(bins[index] ? { bin: bins[index] } : {}) })));
}

test('an exterior comes from a node over http, and the next in its place', opts, async (t) => {
  const nodes = await nodesOf(t);
  const first = random(MOST);
  const host = await hosting(t, nodes, first);
  const viewer = await client(t, nodes);
  await viewer.gets(first);
  assert.equal(viewer.asked().length, 1);
  const next = random(300);
  host.shows(next);
  await viewer.gets(next);
  assert.equal(viewer.asked().length, 2);
  // One that is longer than any may be is not published, and the block keeps its preview.
  host.shows(random(MOST + 1));
  await until('there is no exterior', () => viewer.facades.at(-1).hash === '');
  assert.deepEqual(viewer.facades.at(-1).parts, [...FACADE]);
});

test('a cache in front of the nodes gives it to everybody, and what goes wrong there costs nobody the exterior', opts, async (t) => {
  const nodes = await nodesOf(t, ['--cdn-url', CACHE]);
  const cache = await cacheOf(t, nodes[0]);
  let bytes = random(MOST);
  const host = await hosting(t, nodes, bytes);
  const viewers = [await client(t, nodes, { cache }), await client(t, nodes, { cache }), await client(t, nodes, { cache })];
  await Promise.all(viewers.map((viewer) => viewer.gets(bytes)));
  assert.deepEqual([cache.asked, cache.fetched, viewers.flatMap((viewer) => viewer.asked())], [3, 1, []]);
  for (const mode of ['altered', 'down']) {
    cache.mode = mode;
    host.shows(bytes = random(5000));
    const viewer = await client(t, nodes, { cache });
    await viewer.gets(bytes);
    assert.equal(viewer.asked().length, 1, mode);
  }
});

test('where no node gives any over http it comes on a connection', opts, async (t) => {
  const nodes = await nodesOf(t, ['--exterior-traffic', '0']);
  const bytes = random(MOST);
  await hosting(t, nodes, bytes);
  const viewer = await client(t, nodes);
  await viewer.gets(bytes);
  assert.ok(viewer.asked().length > 0, 'it was looked for over http first');
  // With `retry` the other node sends it. One that gave none over HTTP is left alone for a while.
  await viewer.gets(bytes, true);
  assert.equal(new Set(viewer.asked()).size, viewer.asked().length);
});

test('nodes, hosts and pages of the version before have what they had', { ...opts, skip: NO_OLD }, async (t) => {
  const from = (path) => import(pathToFileURL(join(OLD_TREE, 'packages/engine', path)).href);
  const old = {
    ...await from('World.ts'), ...await from('systems/Network.ts'),
    wasm: new Uint8Array(readFileSync(join(OLD_TREE, 'packages/engine/wasm/mv_client_web_bg.wasm'))),
  };
  const oldNode = join(OLD_TREE, 'target/release/mv-node');
  const [short, long] = [random(BEFORE), random(BEFORE + 1)];

  // One node of each version. A page of this one has the long exterior from the new node, whichever is asked first, and
  // one of the version before has the preview of it, and all of a short one.
  for (const bins of [[undefined, oldNode], [oldNode, undefined]]) {
    const nodes = await nodesOf(t, [], bins);
    const host = await hosting(t, nodes, long);
    const [page, before] = [await client(t, nodes), await client(t, nodes, { of: old })];
    await page.gets(long);
    assert.deepEqual(page.asked(), [nodes[bins.indexOf(undefined)].id]);
    await until('the page before has the preview', () => before.facades.length);
    await sleep(500);
    assert.deepEqual([before.facades.at(-1).parts, before.facades.at(-1).hash], [[...FACADE], '']);
    host.shows(short);
    await page.gets(short);
    await before.gets(short);
  }

  // Two old nodes have the preview of a block whose exterior is too long for them, and short ones on a connection.
  const both = await nodesOf(t, [], [oldNode, oldNode]);
  const host = await hosting(t, both, long);
  const page = await client(t, both);
  await until('the preview is there', () => page.facades.length);
  assert.deepEqual([page.facades.at(-1).parts, page.facades.at(-1).hash], [[...FACADE], '']);
  host.shows(short);
  await page.gets(short);
  assert.deepEqual(page.asked(), []);

  // A host of the version before at new nodes.
  const nodes = await nodesOf(t);
  await hosting(t, nodes, short, old);
  await (await client(t, nodes)).gets(short);
});
