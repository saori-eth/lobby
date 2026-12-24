// Previews from afar in a world with areas (../systems/Network.ts and ../extras/transport/TransportSkyline.ts): a
// page that stands in one area sees the preview of a block in another over plain HTTP, from the node that holds
// it, with no session to that node, and asks again later with the tag of what it holds. Run it with
// `node --test 'packages/engine/tests/*.test.mjs'`.
//
// Three private `mv-node`s on loopback (./node.mjs) share a world file: A alone holds the area "far", B the area
// "here", and O the open ground. The state machine is the real one (../wasm), the links are faked (./fakes.mjs),
// and the requests go through the real global `fetch`, which the test only watches. A last test holds the
// requests itself, to see how many go at once and that nothing is handed over after the network ended.

import './resolve-ts.mjs';

import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { FakeTransport } from './fakes.mjs';
import { NO_NODE, freePort, nodeId, startNode } from './node.mjs';

const { World } = await import('../World.ts');
const { Network } = await import('../systems/Network.ts');
const { createBlockFormat } = await import('../extras/host/HostFolder.ts');
const { nodeUrl } = await import('../extras/transport/TransportSkyline.ts');
const clientModule = await import('../wasm/mv_client_web.js');

const WASM = new Uint8Array(readFileSync(new URL('../wasm/mv_client_web_bg.wasm', import.meta.url)));
clientModule.initSync({ module: WASM });

/** The block in district (2, 0), the area "far": its corner, its width and depth, and its height. */
const BOX = [560, 40, 10, 10, 5];
/** Its preview: six solids. */
const FACADE = new Uint8Array(Array.from({ length: 6 }, () => [0, 128, 255, 63, 0, 255]).flat());
/** Where the page stands: in district (-2, 0), the area "here", some 960 m from the block. */
const VIEWER = [-400, 128];
/** How far it watches previews, in cells of 64 m: 1 024 m. */
const WATCH_CELLS = 16;
/** The rules of both areas: those of open ground. */
const RULES = { margin: 12, gap: 10, maxSide: 232 };
/** A tile is asked for again after about a minute, give or take an eighth. */
const REFRESH_WITHIN_MS = 80_000;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(what, test, ms = 15_000) {
  for (const end = Date.now() + ms; !test(); await sleep(10)) if (Date.now() > end) throw new Error(`gave up waiting until ${what}`);
}

/** A pose that stands at `[x, z]`. */
function poseAt([x, z]) {
  const pose = new Float32Array(29);
  pose.set([x, 0, z]);
  pose.set([x, 1.6, z], 6);
  pose[12] = 1;
  return pose;
}

const seed = (byte) => new Uint8Array(32).fill(byte);

/** A network of the world's nodes and areas, that stands at `at` until the test is over. */
async function client(t, { nodes, areas, n, at, host = false }) {
  const world = new World();
  const network = world.register('network', Network);
  const transport = new FakeTransport();
  const facades = [];
  network.on('facade', (bounds, parts) => facades.push([Array.from(bounds), Array.from(parts)]));
  await world.init({
    transport, wasm: WASM, identity: { rootSeed: seed(2 * n + 1), deviceSeed: seed(2 * n + 2) },
    nodes, areas, reconnect: { minMs: 20, maxMs: 80 }, ...(host ? { client: 'host' } : {}),
  });
  const standing = setInterval(() => network.setPose(poseAt(at)), 25);
  t.after(() => {
    clearInterval(standing);
    world.destroy();
  });
  await until('it is ready', () => network.identity !== undefined);
  return { network, transport, facades };
}

test('the http address of a tile is that of the node\'s websocket, under the same path', () => {
  assert.equal(nodeUrl('ws://127.0.0.1:7/', '/skyline/0/-1'), 'http://127.0.0.1:7/skyline/0/-1');
  assert.equal(nodeUrl('wss://node.example', '/skyline/3/4'), 'https://node.example/skyline/3/4');
  assert.equal(nodeUrl('wss://example.org:8443/node/', '/skyline/3/4'), 'https://example.org:8443/node/skyline/3/4');
  assert.equal(nodeUrl('https://node.example', '/skyline/3/4'), undefined);
  assert.equal(nodeUrl('not an address', '/skyline/3/4'), undefined);
});

test('a page in one area sees a block of another over http from the node that holds it, with no session to it, and asks again with its tag', { skip: NO_NODE, timeout: 150_000 }, async (t) => {
  const [A, B, O] = [nodeId(0), nodeId(1), nodeId(2)];
  const ports = [await freePort(), await freePort(), await freePort()];
  const addresses = [A, B, O].map((id, index) => ({ id, url: `ws://127.0.0.1:${ports[index]}` }));
  const areas = [
    { name: 'far', districts: [2, 0, 2, 0], nodes: [A], rules: RULES },
    { name: 'here', districts: [-2, 0, -2, 0], nodes: [B], rules: RULES },
  ];
  const folder = mkdtempSync(join(tmpdir(), 'mv-skyline-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const file = join(folder, 'world.json');
  writeFileSync(file, JSON.stringify({ nodes: addresses, areas }));
  const nodes = await Promise.all([A, B, O].map((id, index) => startNode(t, { id, file, port: ports[index] })));

  // Every request for a tile, with what it sent and what came back.
  const asked = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    const answer = await realFetch(url, init);
    asked.push({ url: String(url), tag: new Headers(init.headers).get('If-None-Match'), status: answer.status, etag: answer.headers.get('ETag') });
    return answer;
  };
  t.after(() => void (globalThis.fetch = realFetch));

  // The block's host claims its box in the far area, which A alone arbitrates, and publishes its preview there.
  const host = await client(t, { nodes: addresses, areas, n: 0, at: [BOX[0] + 5, BOX[1] + 5], host: true });
  const format = createBlockFormat(clientModule.packProgram);
  const main = new TextEncoder().encode('export function outside() {}\n');
  const reading = format.load(new Map([
    ['block.json', new TextEncoder().encode(JSON.stringify({ size: [BOX[2], BOX[4], BOX[3]], main: 'main.js' }))],
    ['main.js', main],
  ]));
  assert.deepEqual(reading.errors, []);
  host.network.setScene(reading.manifest, [main], FACADE);
  host.network.claim(BOX, 4);
  await until('the block is live', () => host.network.hosting()?.live);

  // The page stands in the other area, signed in to its node and the open one, and watches previews 1 km around.
  const page = await client(t, { nodes: addresses, areas, n: 1, at: VIEWER });
  await until('the page is signed in to B and O', () => page.network.nodes().filter((node) => node.ready).length === 2);
  page.network.watchSkyline(WATCH_CELLS);
  await until('the preview arrives', () => page.facades.length > 0);
  assert.deepEqual(page.facades.map(([bounds, parts]) => [bounds.slice(0, 5), parts]), [[BOX, Array.from(FACADE)]]);
  const tile = `http://127.0.0.1:${nodes[0].port}/skyline/0/0`;
  assert.equal(asked.length, 1, 'one tile, of the one node without a session');
  assert.deepEqual(asked[0], { ...asked[0], url: tile, tag: null, status: 200 });
  assert.match(asked[0].etag, /^".+"$/);
  const status = Object.fromEntries(page.network.nodes().map(({ id, ready, wanted }) => [id, { ready, wanted }]));
  assert.deepEqual(status[A], { ready: false, wanted: false }, 'no session with A');
  assert.equal(page.transport.connects()[0], undefined, 'A was never connected to');

  // About a minute later the tile is asked for again with its tag, the node answers that nothing changed, and the
  // preview stays.
  await until('the tile is asked for again', () => asked.length > 1, REFRESH_WITHIN_MS);
  assert.deepEqual(asked[1], { ...asked[1], url: tile, tag: asked[0].etag, status: 304 });
  await sleep(200);
  assert.equal(page.facades.length, 1, 'nothing changed');
  assert.equal(page.transport.connects()[0], undefined);
});

test('no more tiles are asked for at once than the state machine asks, and nothing that comes after the network ended is handed over', async (t) => {
  const node = (byte) => ({ id: byte.repeat(32), url: `ws://127.0.0.1:1/${byte}` });
  const [FAR, FAR_2, OPEN] = ['a1', 'a2', 'c1'].map(node);
  const areas = [{ name: 'far', districts: [3, -2, 6, 2], nodes: [FAR.id, FAR_2.id], rules: RULES }];
  // Every request waits until the test answers it.
  const waiting = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (url, init) => new Promise((resolve) => waiting.push({ url: String(url), signal: init.signal, resolve }));
  t.after(() => void (globalThis.fetch = realFetch));
  const handed = t.mock.method(clientModule.WebClient.prototype, 'skyline_fetched');
  const failed = t.mock.method(clientModule.WebClient.prototype, 'skyline_fetch_failed');

  // A transport whose connections never open: the page is signed in nowhere, and asks the far area's nodes for tiles.
  const world = new World();
  const network = world.register('network', Network);
  const transport = new FakeTransport();
  transport.unreachable = true;
  await world.init({
    transport, wasm: WASM, identity: { rootSeed: seed(5), deviceSeed: seed(6) },
    nodes: [FAR, FAR_2, OPEN], areas, reconnect: { minMs: 1_000, maxMs: 1_000 },
  });
  const standing = setInterval(() => network.setPose(poseAt([10, 10])), 25);
  t.after(() => clearInterval(standing));
  await until('it is ready', () => network.identity !== undefined);
  network.watchSkyline(32);
  await until('tiles are asked for', () => waiting.length > 0);
  await sleep(300);
  assert.equal(waiting.length, 4, 'four at once');
  for (const { url } of waiting) assert.match(url, /^http:\/\/127\.0\.0\.1:1\/a[12]\/skyline\/-?\d+\/-?\d+$/);

  // One answer is handed over and makes room for another.
  const body = { getReader: () => ({ read: async () => ({ done: true }), cancel() {} }) };
  waiting[0].resolve({ status: 200, headers: new Headers({ ETag: '"e"' }), body });
  await until('the answer is handed over', () => handed.mock.callCount() === 1);
  assert.deepEqual(handed.mock.calls[0].arguments.slice(4, 5), ['"e"']);
  await until('another is asked for', () => waiting.length === 5);

  // The network ends: what is under way is aborted, and what comes after is not handed over.
  world.destroy();
  assert.ok(waiting.slice(1).every(({ signal }) => signal.aborted));
  for (const { resolve } of waiting.slice(1)) resolve({ status: 200, headers: new Headers(), body });
  await sleep(100);
  assert.equal(handed.mock.callCount(), 1);
  assert.equal(failed.mock.callCount(), 0);
});
