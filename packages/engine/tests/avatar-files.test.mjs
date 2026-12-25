// Avatar files that the nodes hold (../systems/Network.ts), and that come from their person when no node gives them
// (../systems/ClientPersonFiles.ts, whose way from page to page ./person-files.test.mjs has): through real
// `mv-node`s on loopback (./node.mjs), and through a cache in front of one, which is this file's: it fetches from its node
// when it is first asked for a file, keeps what it may, remembers a miss it is not told to forget, and counts. The nodes
// name it as https://cdn.test, and the script of the page's frame, which is the real one (../extras/transport/filesFrame.js),
// is run here with a `fetch` that knows where that is. Files are random bytes: nobody looks into them here.
//
// `MV_OLD_TREE` names a checkout of an earlier version, as for apps/host/tests/updates.test.mjs, with its WASM in place
// (packages/engine/wasm): then nodes and pages of that version are put beside these.

import './resolve-ts.mjs';

import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import vm from 'node:vm';
import * as THREE from 'three/webgpu';
import { FakeHub, FakeTransport } from './fakes.mjs';
import { NO_NODE, nodeId, startNode } from './node.mjs';

const { World } = await import('../World.ts');
const { System } = await import('../systems/System.ts');
const { Network, AVATAR_FILES } = await import('../systems/Network.ts');
const { ClientAccount } = await import('../systems/ClientAccount.ts');
const { ClientPersonFiles, fileText } = await import('../systems/ClientPersonFiles.ts');
const { avatarCache } = await import('../extras/transport/AvatarCache.ts');
const clientModule = await import('../wasm/mv_client_web.js');

const WASM = new Uint8Array(readFileSync(new URL('../wasm/mv_client_web_bg.wasm', import.meta.url)));
clientModule.initSync({ module: WASM });

const OLD_TREE = process.env.MV_OLD_TREE;
const NO_OLD = NO_NODE || (OLD_TREE ? false : 'MV_OLD_TREE names no checkout of an earlier version');

/** How large a file is that the nodes are tried with, and one that somebody wears here: about as large as they are, and the largest. */
const SIZE = 186_000, WORN = 18_300, MOST = 65_536;
/** Where the nodes say their cache is. */
const CACHE = 'https://cdn.test';
const opts = { skip: NO_NODE, timeout: 120_000 };
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const same = (a, b) => a !== undefined && Buffer.compare(a, b) === 0;

async function until(what, check, ms = 20_000) {
  for (const end = Date.now() + ms; !check(); await sleep(10)) if (Date.now() > end) throw new Error(`gave up waiting until ${what}`);
}

/** The fetches of a tab that is no browser go out from wherever the page is served. */
globalThis.location ??= { hostname: 'lobby.ws' };

/**
 * A cache on loopback in front of the node at `origin`, which it asks once for a file however many ask it at the same time.
 * It keeps an answer unless that says `no-store`, a miss too. `mode` has it be down, or alter a byte of all it gives.
 */
async function cacheOf(t, origin) {
  const kept = new Map();
  const it = { asked: 0, fetched: 0, mode: 'well', kept };
  const get = async (path) => {
    it.fetched += 1;
    const answer = await fetch(origin.url.replace(/^ws/, 'http') + path);
    const body = Buffer.from(await answer.arrayBuffer());
    if (/no-store/.test(answer.headers.get('Cache-Control') ?? '')) kept.delete(path);
    return { status: answer.status, body, headers: Object.fromEntries(['cache-control', 'content-type', 'access-control-allow-origin'].map((name) => [name, answer.headers.get(name) ?? ''])) };
  };
  const server = createServer(async (request, response) => {
    // It passes on nothing but files. Whatever else looks at a port on loopback is not counted.
    if (!request.url.startsWith('/blobs/')) return void response.writeHead(404).end();
    it.asked += 1;
    if (it.mode === 'down') return void request.socket.destroy();
    if (!kept.has(request.url)) kept.set(request.url, get(request.url));
    try {
      const { status, body, headers } = await kept.get(request.url);
      const sent = Buffer.from(body);
      if (it.mode === 'altered' && sent.length) sent[sent.length >> 1] ^= 1;
      response.writeHead(status, headers).end(sent);
    } catch {
      kept.delete(request.url);
      response.writeHead(502).end();
    }
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  t.after(() => (server.closeAllConnections(), server.close()));
  it.url = `http://127.0.0.1:${server.address().port}`;
  return it;
}

/** The page's frame with its own script, whose requests to `CACHE` go to the cache at `url`. */
function frameTo(url) {
  const hears = new Map();
  const listeners = [];
  const page = { postMessage: (said) => said !== 'ready' && queueMicrotask(() => hears.get(said.id)?.(said)) };
  const self = { origin: 'null' };
  const context = vm.createContext({
    self, parent: page, performance, WebSocket, AbortController, Map, Uint8Array, Error, Infinity, setTimeout,
    addEventListener: (_, heard) => listeners.push(heard),
    fetch: (address, options) => {
      assert.deepEqual([options.mode, options.credentials, options.redirect, options.cache], ['cors', 'omit', 'error', 'no-store']);
      assert.ok(address.startsWith(`${CACHE}/blobs/`), address);
      return fetch(address.replace(CACHE, url), options);
    },
  });
  vm.runInContext(readFileSync(new URL('../extras/transport/filesFrame.js', import.meta.url), 'utf8'), context);
  let last = 0;
  return {
    broken: false,
    hear: (heard) => (hears.set(++last, heard), last),
    forget: (id) => void hears.delete(id),
    post: (data) => listeners.forEach((heard) => heard({ source: page, data })),
  };
}

/** What a browser would keep between visits, for one page or for several in turn. */
function store() {
  const blobs = new Map();
  return {
    blobs,
    begin() {},
    recall: (owner, names, answer) => names.forEach((name) => setTimeout(() => answer(name, blobs.get(`${owner}/${name}`)), 1)),
    keep: (owner, name, bytes) => void blobs.set(`${owner}/${name}`, bytes()),
    used() {},
    drop: (owner, name) => void blobs.delete(`${owner}/${name}`),
  };
}

/** The people around, as far as an account asks for them. */
class People extends System {
  people = new Map();
  start() {
    this.world.network.on('peerJoined', (peer, identity) => this.people.set(peer, { identity, root: new THREE.Group() }));
    this.world.network.on('peerLeft', (peer) => this.people.delete(peer));
  }
}
class Graphics extends System {
  rig = new THREE.Group();
}

let clients = 0;

const NOW = { World, Network, ClientAccount, ClientPersonFiles, wasm: WASM };

/** A page signed in to these nodes: the network, the account and the files of people, and nothing drawn. `of` is its version. */
async function page(t, nodes, { cache, hub, at, keptBlobs, wait = true, of = NOW } = {}) {
  const n = ++clients;
  const world = new of.World();
  world.register('graphics', Graphics);
  const network = world.register('network', of.Network);
  const entities = world.register('entities', People);
  const account = world.register('account', of.ClientAccount);
  const files = world.register('personFiles', of.ClientPersonFiles);
  let code;
  // As ../systems/ClientAvatars.ts tells of it.
  files.on('ready', (text) => account.setAvatar(code, text));
  const transport = new FakeTransport(hub);
  // How many bytes went to others for the files they asked this page for.
  let given = 0;
  const sendBlob = transport.sendBlob.bind(transport);
  transport.sendBlob = (peer, bytes) => (given += bytes.length, sendBlob(peer, bytes));
  if (cache) transport.fetchCached = avatarCache(frameTo(cache.url));
  const came = [];
  network.on('avatarFile', (name, bytes) => came.push([name, bytes]));
  const seed = (byte) => new Uint8Array(32).fill(byte).fill(n >> 8, 0, 1).fill(n & 255, 1, 2);
  await world.init({
    transport, wasm: of.wasm, identity: { rootSeed: seed(1), deviceSeed: seed(2) },
    nodes: nodes.map(({ address }) => address), reconnect: { minMs: 20, maxMs: 300 }, keptBlobs,
  });
  if (at) {
    let aside = 0;
    const pose = () => {
      const pose = new Float32Array(29);
      pose.set([at[0] + (aside = 0.02 - aside), 0, at[1]]);
      pose.set([at[0], 1.6, at[1]], 6);
      pose[12] = 1;
      return pose;
    };
    const standing = setInterval(() => (network.setPose(pose()), world.tick()), 20);
    t.after(() => clearInterval(standing));
  }
  t.after(() => world.destroy());
  await until('it is ready', () => network.identity !== undefined);
  if (wait) await until('it is signed in', () => network.nodes().every((node) => node.ready));
  return {
    world, network, entities, account, files, transport, came, given: () => given,
    asked: () => transport.log.filter(([what]) => what === 'fetchAvatar').map(([, id]) => id),
    of: (one) => files.of('avatar', one.network.key),
    /** They wear this file, beside a drawing for whoever knows no files. Returns what is said of it. */
    wears(bytes, drawing) {
      code = drawing;
      const text = files.set('avatar', bytes);
      if (!text) account.setAvatar(code);
      return text;
    },
  };
}

/** Nodes that know of each other and say each second what they do. `caches` names those that have one. */
async function nodesOf(t, count, args = () => []) {
  const ids = Array.from({ length: count }, (_, index) => nodeId(index));
  return Promise.all(ids.map((id, index) => startNode(t, { id, world: ids.filter((other) => other !== id), args: ['--stats', '1', ...args(index)] })));
}

/** What the node counted of its avatar files since it started, asked once it has surely said so again. */
async function counted({ out }) {
  await sleep(1_300);
  const line = out.findLast((line) => line.includes('| avatars '));
  const [held, bytes, asked, missing, refused, sent] = /\| avatars (\d+) held (\d+) B (\d+) asked (\d+) missing (\d+) refused (\d+) B sent/.exec(line).slice(1).map(Number);
  return { held, bytes, asked, missing, refused, sent };
}

/** The two nodes of a file, the first first: the order in which a page that reaches none of them asks. */
async function ranked(t, nodes, name) {
  const { network, transport, world } = await page(t, nodes.map(({ id }) => ({ address: { id, url: 'ws://127.0.0.1:9' } })), { wait: false });
  const order = [];
  transport.fetchAvatar = async ({ id }) => (order.push(id), { status: 404, body: new Uint8Array() });
  network.wantAvatarFile(name, 1);
  await until('both were asked', () => order.length >= Math.min(2, nodes.length));
  world.destroy();
  return order.slice(0, 2).map((id) => nodes.find((node) => node.id === id));
}

/** An owner whose file both of its nodes have. */
async function owned(t, nodes, options = {}, size = SIZE) {
  const bytes = new Uint8Array(randomBytes(size));
  const owner = await page(t, nodes, options);
  const name = owner.network.setAvatarFile(bytes);
  await until('its nodes have the file', () => owner.network.avatarFileHolders().length === Math.min(2, nodes.length));
  return { owner, bytes, name };
}

/** Has everybody want the file, and resolves when all have it. Each has to have been told of it once, with its true bytes. */
async function everybodyGets(viewers, name, bytes, ms) {
  for (const { network } of viewers) assert.equal(network.wantAvatarFile(name, bytes.length), true);
  await until('everybody has the file', () => viewers.every(({ came }) => came.length > 0), ms);
  for (const { came } of viewers) {
    assert.deepEqual(came.map(([of]) => of), [name]);
    assert.ok(same(came[0][1], bytes));
  }
}

const many = (count, make) => Promise.all(Array.from({ length: count }, make));

test('with a cache in front the node sends a file once to 100 viewers, and without one a hundred times', opts, async (t) => {
  const nodes = await nodesOf(t, 2, () => ['--cdn-url', CACHE]);
  const { bytes, name } = await owned(t, nodes);
  const [first, second] = await ranked(t, nodes, name);
  const cache = await cacheOf(t, first);
  await everybodyGets(await many(100, () => page(t, nodes, { cache })), name, bytes);
  assert.deepEqual([cache.asked, cache.fetched], [100, 1]);
  const [one, other] = [await counted(first), await counted(second)];
  assert.deepEqual([one.asked, one.sent, other.asked], [1, SIZE, 0]);

  // Others who come later take nothing more from the node.
  await everybodyGets(await many(20, () => page(t, nodes, { cache })), name, bytes);
  assert.equal((await counted(first)).sent, SIZE);

  // The same with nodes that name no cache.
  const plain = await nodesOf(t, 2);
  const direct = await owned(t, plain);
  await everybodyGets(await many(100, () => page(t, plain)), direct.name, direct.bytes);
  const [first2, second2] = await Promise.all((await ranked(t, plain, direct.name)).map(counted));
  assert.deepEqual([first2.asked, first2.sent, second2.asked], [100, 100 * SIZE, 0]);
  t.diagnostic(`the node sent ${one.sent} bytes with the cache and ${first2.sent} without, for 100 viewers of ${SIZE} bytes`);
});

test('a cache that is down, alters bytes or answers with an error is passed over, and the node itself gives the file', opts, async (t) => {
  const nodes = await nodesOf(t, 2, () => ['--cdn-url', CACHE]);
  const { bytes, name } = await owned(t, nodes);
  const [first, second] = await ranked(t, nodes, name);
  const cache = await cacheOf(t, first);
  let direct = 0;
  for (const mode of ['down', 'altered']) {
    cache.mode = mode;
    const viewer = await page(t, nodes, { cache });
    await everybodyGets([viewer], name, bytes);
    assert.deepEqual(viewer.asked(), [first.id], `${mode}: the cache's own node, once`);
    direct += 1;
  }
  assert.equal((await counted(first)).asked, direct + cache.fetched);
  assert.equal((await counted(second)).asked, 0);

  // A page whose frame does not load, and one that has none, go to the node at once.
  const broken = await page(t, nodes);
  broken.transport.fetchCached = avatarCache({ broken: true });
  await everybodyGets([broken, await page(t, nodes)], name, bytes, 3_000);
});

test('with the first node down the file comes from the second, with both down it does not come, and then it does', opts, async (t) => {
  const nodes = await nodesOf(t, 3);
  const { bytes, name } = await owned(t, nodes);
  const [first, second] = await ranked(t, nodes, name);
  await first.stop();
  const viewer = await page(t, nodes, { wait: false });
  await everybodyGets([viewer], name, bytes);
  assert.deepEqual(viewer.asked(), [first.id, second.id]);

  await second.stop();
  const late = await page(t, nodes, { wait: false });
  late.network.wantAvatarFile(name, bytes.length);
  await until('both were asked', () => late.asked().length === 2);
  await sleep(300);
  assert.deepEqual(late.came, []);
  // The second comes back with nothing, the owner's page gives it the file again, and whoever waits has it.
  await second.again();
  await until('the file came', () => late.came.length === 1);
  assert.ok(same(late.came[0][1], bytes));
});

test('nodes that start again with nothing have the file back from its owner, and a miss is not remembered by the cache', opts, async (t) => {
  // Only the file's first node has a cache.
  const nodes = await nodesOf(t, 2, (index) => (index === 0 ? ['--cdn-url', CACHE] : []));
  let bytes, name;
  do {
    bytes = new Uint8Array(randomBytes(SIZE));
    name = clientModule.blob_name(bytes);
  } while ((await ranked(t, nodes, name))[0] !== nodes[0]);
  const cache = await cacheOf(t, nodes[0]);
  // Asked for before anybody has it: the cache is told that it is missing, and to forget that.
  const viewer = await page(t, nodes, { cache });
  viewer.network.wantAvatarFile(name, SIZE);
  await until('both nodes were asked', () => viewer.asked().length === 2);
  assert.deepEqual([cache.asked, cache.fetched, cache.kept.size, viewer.came.length], [1, 1, 0, 0]);

  const owner = await page(t, nodes);
  assert.equal(owner.network.setAvatarFile(bytes), name);
  await until('the file came', () => viewer.came.length === 1);
  assert.ok(same(viewer.came[0][1], bytes));
  await until('both nodes have it', () => owner.network.avatarFileHolders().length === 2);
  // The cache asks its node again, and from then on it has the file.
  const next = [await page(t, nodes, { cache }), await page(t, nodes, { cache })];
  for (const one of next) await everybodyGets([one], name, bytes);
  assert.deepEqual([next.map((one) => one.asked().length), cache.kept.size], [[0, 0], 1]);
  assert.ok(cache.fetched < cache.asked);

  // Both start again. The owner's page connects again and gives them the file without being asked to by anybody.
  const again = await Promise.all(nodes.map(async (node) => (await node.stop(), node.again())));
  await until('the owner is known to have none there', () => owner.network.nodes().every(({ ready }) => ready) && owner.network.avatarFileHolders().length === 2);
  for (const node of again) assert.equal((await counted(node)).held, 1);
  const fresh = await page(t, again);
  await everybodyGets([fresh], name, bytes);
});

test('a node that has sent as much as it may says so, and the page goes on to the other', opts, async (t) => {
  // 1 GB a month is 1.39 MB an hour, which is what a node begins with: seven files of this size.
  const all = await nodesOf(t, 2, (index) => ['--avatar-traffic', index === 0 ? '1' : '100']);
  let owner;
  do owner = await owned(t, all); while ((await ranked(t, all, owner.name))[0] !== all[0]);
  const { bytes, name } = owner;
  const viewers = await many(12, () => page(t, all));
  await everybodyGets(viewers, name, bytes);
  const [one, other] = [await counted(all[0]), await counted(all[1])];
  assert.deepEqual([one.sent, one.refused, other.sent], [7 * SIZE, 5, 5 * SIZE]);
  assert.equal((await fetch(`${all[0].url.replace('ws', 'http')}/blobs/${name}.bin`)).status, 503);
});

test('a cache goes on giving out what it has when its node has sent as much as it may', opts, async (t) => {
  // Both name a cache, and there is only one here, which gets everything from the first.
  const all = await nodesOf(t, 2, (index) => ['--cdn-url', CACHE, '--avatar-traffic', index === 0 ? '1' : '100']);
  const cache = await cacheOf(t, all[0]);
  // Two people whose files the same node holds first.
  const theirs = async () => {
    for (;;) {
      const owner = await owned(t, all, {}, WORN);
      if ((await ranked(t, all, owner.name))[0] === all[0]) return owner;
    }
  };
  const [known, unknown] = [await theirs(), await theirs()];
  await everybodyGets([await page(t, all, { cache })], known.name, known.bytes);
  assert.equal(cache.kept.size, 1);
  // The rest of what the node may send goes to others, who ask it itself.
  const address = `${all[0].url.replace('ws', 'http')}/blobs/${known.name}.bin`;
  while ((await fetch(address)).status === 200);

  // Someone wants the file that the cache does not have, and then the one it has.
  const viewer = await page(t, all, { cache });
  viewer.network.wantAvatarFile(unknown.name, WORN);
  await until('the other node gave the file', () => viewer.came.length === 1);
  assert.deepEqual(viewer.asked(), [all[0].id, all[1].id]);
  const { asked, fetched } = cache;
  viewer.network.wantAvatarFile(known.name, WORN);
  await until('the cache gave the file', () => viewer.came.length === 2);
  assert.ok(same(viewer.came[1][1], known.bytes));
  assert.deepEqual([viewer.asked().length, cache.asked - asked, cache.fetched - fetched], [2, 1, 0]);
});

test('a node that holds none is left out by everybody', opts, async (t) => {
  const all = await nodesOf(t, 2, (index) => ['--avatar-traffic', index === 0 ? '0' : '100']);
  const owner = await page(t, all);
  const bytes = new Uint8Array(randomBytes(SIZE));
  const name = owner.network.setAvatarFile(bytes);
  await until('the other has it', () => owner.network.avatarFileHolders().length === 1);
  const viewer = await page(t, all);
  await everybodyGets([viewer], name, bytes);
  assert.deepEqual(viewer.asked(), [all[1].id]);
});

test('a page keeps what it fetched, believes no more of it than of a stranger, and has every file of its own size refused', opts, async (t) => {
  const nodes = await nodesOf(t, 1);
  const { owner, bytes, name } = await owned(t, nodes);
  const keptBlobs = store();
  const first = await page(t, nodes, { keptBlobs });
  await everybodyGets([first], name, bytes);
  assert.deepEqual([...keptBlobs.blobs.keys()], [`${AVATAR_FILES}/${name}`]);
  const second = await page(t, nodes, { keptBlobs });
  await everybodyGets([second], name, bytes);
  assert.deepEqual(second.asked(), []);
  // What is kept is not the file any more.
  keptBlobs.blobs.set(`${AVATAR_FILES}/${name}`, new Uint8Array(SIZE));
  const third = await page(t, nodes, { keptBlobs });
  await everybodyGets([third], name, bytes);
  assert.equal(third.asked().length, 1);
  assert.ok(same(keptBlobs.blobs.get(`${AVATAR_FILES}/${name}`), bytes));
  // A store that never answers is not waited for.
  const fourth = await page(t, nodes, { keptBlobs: { ...keptBlobs, recall() {} } });
  await everybodyGets([fourth], name, bytes);

  // Nobody asks for what can be no file, and one that is not wanted any more is not told of.
  assert.equal(third.network.wantAvatarFile('no name', 1), false);
  for (const length of [0, NaN, 256 * 1024 + 1]) assert.equal(third.network.wantAvatarFile(name, length), false);
  third.network.wantAvatarFile(name, SIZE);
  third.network.forgetAvatarFile(name);
  await sleep(200);
  assert.equal(third.came.length, 1);

  assert.equal(owner.network.setAvatarFile(new Uint8Array(256 * 1024 + 1)), undefined);
  assert.ok(owner.network.setAvatarFile(new Uint8Array(randomBytes(256 * 1024))));
  await until('the largest is held', () => owner.network.avatarFileHolders().length === 1);
});

/** Two people who see each other, with what the second hears of the first and sees of them. */
async function meeting(t, nodes, second) {
  const hub = new FakeHub(), changes = [], heard = [];
  const [ann, bob] = [await page(t, nodes, { hub, at: [10, 10] }), await page(t, nodes, { hub, at: [12, 10], ...second })];
  bob.files.on('changed', () => changes.push(bob.of(ann)?.length));
  bob.network.on('peerAbout', (_, statement) => heard.push(statement.length ? JSON.parse(new TextDecoder().decode(statement)) : {}));
  await until('they meet', () => bob.entities.people.size === 1 && ann.entities.people.size === 1);
  return { hub, ann, bob, changes, heard };
}

/** No node can be reached for a file from this page. */
const cut = ({ transport }) => {
  transport.fetchAvatar = async (address, { path }) => {
    transport.log.push(['fetchAvatar', address.id, path]);
    throw new Error('there is no way there');
  };
};

test('people who meet have each other\'s files from the nodes, and of the person themselves where no node gives them', opts, async (t) => {
  const nodes = await nodesOf(t, 2);
  const { ann, bob, changes, heard } = await meeting(t, nodes);
  const file = new Uint8Array(randomBytes(WORN));
  const text = ann.wears(file, 'code of ann');
  await until('bob has the file', () => bob.of(ann));
  assert.ok(same(bob.of(ann), file));
  assert.deepEqual([changes, bob.asked().length, ann.given()], [[WORN], 1, 0]);
  assert.deepEqual(heard.at(-1), { avatar: 'code of ann', avatarFile: text });

  // Bob puts on the same. Ann has it already, and asks nobody for it.
  bob.wears(file);
  await until('ann sees it', () => ann.of(bob));
  assert.ok(same(ann.of(bob), file));
  assert.deepEqual([ann.asked(), bob.given()], [[], 0]);
  bob.wears();
  await until('ann sees that it is gone', () => !ann.of(bob));

  // Another in its place, which bob can have from no node: ann gives it, and until then the one before is seen.
  cut(bob);
  const next = new Uint8Array(randomBytes(MOST));
  ann.wears(next, 'code of ann');
  await until('bob has the next', () => same(bob.of(ann), next));
  assert.deepEqual([changes, bob.asked().length], [[WORN, MOST], 3], 'both nodes were asked, once');
  assert.ok(ann.given() >= MOST && ann.given() < MOST + 1_000, `${ann.given()} bytes`);

  // One that nobody has: the drawing stands for it.
  const none = fileText('cd'.repeat(32), 100);
  ann.account.setAvatar('code of ann', none);
  await until('it is known that nobody has it', () => bob.files.missed('avatar', ann.network.key));
  assert.deepEqual([bob.of(ann), changes, heard.at(-1)], [undefined, [WORN, MOST, undefined], { avatar: 'code of ann', avatarFile: none }]);
  ann.wears();
  await until('it is taken back', () => !heard.at(-1).avatarFile);
});

test('whoever is there already is told of a file once a node has it, and has it with the first request', opts, async (t) => {
  const nodes = await nodesOf(t, 2);
  const { ann, bob } = await meeting(t, nodes);
  const waits = [];
  let before, ready, seen;
  ann.network.on('avatarFileReady', () => ([ready, seen] = [performance.now(), bob.of(ann)]));
  // Of one part, of two and of many: which node asks for it first must not matter. A node takes five in a row.
  for (const size of [900, 18_000, 1_000, MOST, 40_000]) {
    const file = new Uint8Array(randomBytes(size));
    ready = undefined;
    const asked = bob.asked().length;
    ann.wears(file);
    await until('a node has it', () => ready !== undefined);
    assert.ok(ann.network.avatarFileHolders().length > 0);
    // Until then bob saw the one before.
    assert.ok(before === undefined ? seen === undefined : same(seen, before));
    await until('bob has it', () => same(bob.of(ann), file));
    waits.push(performance.now() - ready);
    assert.deepEqual(bob.asked().length - asked, 1);
    before = file;
  }
  const [one, other] = await Promise.all(nodes.map(counted));
  assert.equal(one.missing + other.missing, 0);
  assert.equal(ann.given(), 0, 'nobody had to have one of ann');
  assert.ok(Math.max(...waits) < 1_000, `${waits}`);
  t.diagnostic(`bob had each ${waits.map(Math.round).join(', ')} ms after a node did`);
});

test('where the nodes hold none, are gone or say nothing, files go from page to page', opts, async (t) => {
  // Nodes that hold none: ann tells at once, and bob asks her and nobody else.
  const none = await meeting(t, await nodesOf(t, 2, () => ['--avatar-traffic', '0']));
  const file = new Uint8Array(randomBytes(WORN));
  let ready = false;
  none.ann.network.on('avatarFileReady', () => (ready = true));
  none.ann.wears(file);
  assert.ok(ready, 'it is told of at once');
  await until('bob has it', () => same(none.bob.of(none.ann), file));
  assert.deepEqual([none.bob.asked(), none.ann.given() >= WORN], [[], true]);

  // A node that has sent all it may for now.
  const nodes = await nodesOf(t, 1, () => ['--avatar-traffic', '1']);
  const spent = await meeting(t, nodes);
  const { name } = await owned(t, nodes, {}, WORN);
  let status;
  do ({ status } = await fetch(`${nodes[0].url.replace('ws', 'http')}/blobs/${name}.bin`)); while (status === 200);
  assert.equal(status, 503);
  spent.ann.wears(file);
  await until('bob has it', () => same(spent.bob.of(spent.ann), file));
  assert.deepEqual([spent.ann.network.avatarFileHolders().length, spent.bob.asked().length, spent.ann.given() >= WORN], [1, 1, true]);

  // A node that takes a request and never answers: after three seconds the person is asked as well.
  const slow = await meeting(t, await nodesOf(t, 1));
  slow.bob.transport.fetchAvatar = async ({ id }, { signal }) => {
    slow.bob.transport.log.push(['fetchAvatar', id]);
    return new Promise((_, fail) => signal.addEventListener('abort', () => fail(new Error('given up'))));
  };
  const since = performance.now();
  slow.ann.wears(file);
  await until('bob has it', () => same(slow.bob.of(slow.ann), file));
  const took = performance.now() - since;
  assert.ok(took > 2_900 && took < 5_000, `${took} ms`);
  assert.equal(slow.bob.asked().length, 1);
});

test('whoever says a wrong length of somebody else\'s file has nobody leave the nodes or their cache alone', opts, async (t) => {
  const nodes = await nodesOf(t, 2, () => ['--cdn-url', CACHE]);
  const cache = await cacheOf(t, nodes[0]);
  const { hub, ann, bob } = await meeting(t, nodes, { cache });
  const carl = await page(t, nodes, { hub, at: [14, 10] });
  await until('all see each other', () => bob.entities.people.size === 2);
  const [name] = ann.wears(new Uint8Array(randomBytes(WORN))).split(':');
  await until('bob has the file, and both nodes', () => bob.of(ann) && ann.network.avatarFileHolders().length === 2);
  for (const length of [100, WORN - 1, WORN + 1, MOST]) {
    carl.account.setAvatar(undefined, fileText(name, length));
    await until('it is known that there is none', () => bob.files.said('avatar', carl.network.key) === fileText(name, length) && bob.files.missed('avatar', carl.network.key));
  }
  // The next file comes from where files come from, and not from ann.
  const [next, asked] = [new Uint8Array(randomBytes(WORN)), cache.asked];
  ann.wears(next);
  await until('bob has the next', () => same(bob.of(ann), next));
  assert.ok(cache.asked > asked);
  // What ann sent is what she asked carl for herself.
  assert.ok(ann.given() < 1_000, `${ann.given()} bytes`);
});

test('nodes and pages of the version before go on as they did beside these', { ...opts, skip: NO_OLD }, async (t) => {
  const [file, theirs] = [WORN, WORN].map((size) => new Uint8Array(randomBytes(size)));
  const oldNode = join(OLD_TREE, 'target/release/mv-node');
  const from = (path) => import(pathToFileURL(join(OLD_TREE, 'packages/engine', path)).href);
  const old = {
    ...await from('World.ts'), ...await from('systems/Network.ts'), ...await from('systems/ClientAccount.ts'), ...await from('systems/ClientPersonFiles.ts'),
    wasm: new Uint8Array(readFileSync(join(OLD_TREE, 'packages/engine/wasm/mv_client_web_bg.wasm'))),
  };

  // One node of each version. The new one gives the file, and the old one is asked for nothing.
  const ids = [nodeId(0), nodeId(1)];
  const mixed = [
    await startNode(t, { id: ids[0], world: [ids[1]], args: ['--stats', '1'] }),
    await startNode(t, { id: ids[1], world: [ids[0]], bin: oldNode }),
  ];
  const { hub, ann, bob } = await meeting(t, mixed);
  ann.wears(file);
  await until('bob has the file', () => same(bob.of(ann), file));
  assert.deepEqual([ann.network.avatarFileHolders(), bob.asked(), ann.given()], [[ids[0]], [ids[0]], 0]);

  // A page of the version before meets them, through the same nodes: it has the file of ann, and they have its.
  const carl = await page(t, mixed, { hub, at: [14, 10], of: old });
  await until('all see each other', () => [ann, bob, carl].every(({ entities }) => entities.people.size === 2));
  await until('it has the file of ann', () => same(carl.of(ann), file));
  assert.ok(ann.given() >= WORN);
  carl.account.setAvatar(undefined, carl.files.set('avatar', theirs));
  await until('they have the file of the old page', () => [ann, bob].every((one) => same(one.of(carl), theirs)));

  // With old nodes alone everything is as it was: people have files of each other, and ask no node.
  const alone = await meeting(t, [await startNode(t, { id: nodeId(2), bin: oldNode })]);
  const since = performance.now();
  alone.ann.wears(file);
  await until('the other has the file', () => same(alone.bob.of(alone.ann), file));
  t.diagnostic(`with an old node alone it took ${Math.round(performance.now() - since)} ms`);
  assert.deepEqual([alone.bob.asked(), alone.ann.network.avatarFileHolders()], [[], []]);
});
