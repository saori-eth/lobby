// Which nodes the page's transport signs in to (../extras/transport/BrowserTransport.ts): those of the page's address, those it was
// given, or the one of the development world. Run it with `node --test 'packages/engine/tests/*.test.mjs'`.

import './resolve-ts.mjs';

import assert from 'node:assert/strict';
import { test } from 'node:test';

const { browserTransport } = await import('../extras/transport/BrowserTransport.ts');

const ONE = { id: '11'.repeat(32), url: 'ws://one.example' };
const TWO = { id: '22'.repeat(32), url: 'ws://two.example' };
/** The node that the development world's rule finds: the one on port 7700 of the host that served the page. */
const DEV = { id: 'ab'.repeat(32), url: 'ws://127.0.0.1:7700' };

/** A node as `?node=` names it. */
const named = ({ id, url }) => `node=${id}@${url}`;

/**
 * Makes and starts the transport of a page whose address ends in `search`, given these nodes, and gives
 * what the transport looked for by itself: the node it found, or why it found none. It is undefined for
 * one that has a list, which is in `listed`, and waits to be told.
 */
async function looked(t, search, nodes, protocol = 'http:') {
  const sockets = [];
  const values = {
    location: { search, protocol, hostname: '127.0.0.1' },
    window: new EventTarget(),
    WebSocket: class { constructor(url) { sockets.push(url); } close() {} },
    fetch: async (url) => ({ json: async () => (assert.equal(url, 'http://127.0.0.1:7700/'), { id: DEV.id }) }),
  };
  for (const [name, value] of Object.entries(values)) {
    const before = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
    t.after(() => (before ? Object.defineProperty(globalThis, name, before) : delete globalThis[name]));
  }
  const transport = browserTransport({ nodes });
  t.after(() => transport.stop());
  let found, where;
  transport.start({ nodeFound: (id, url) => ([found, where] = [id, url]), nodeNotFound: (why) => (found = why), nodeConnecting() {} }, { blobLowMark: 1 });
  await new Promise((done) => setTimeout(done, 5));
  // Whoever hears of a node hears where it is, and that is where it is connected to.
  assert.deepEqual(sockets, where === undefined ? [] : [where]);
  return { listed: transport.nodes, found, sockets };
}

test('the nodes it was given are the world, one or several', async (t) => {
  assert.deepEqual(await looked(t, '', [ONE]), { listed: [ONE], found: undefined, sockets: [] });
  assert.deepEqual(await looked(t, '?webgl', [ONE, TWO]), { listed: [ONE, TWO], found: undefined, sockets: [] });
});

test('the nodes of the address go before them', async (t) => {
  assert.deepEqual(await looked(t, `?${named(TWO)}`, [ONE]), { listed: undefined, found: TWO.id, sockets: [TWO.url] });
  assert.deepEqual(await looked(t, `?${named(TWO)}&${named(ONE)}`, [ONE]), { listed: [TWO, ONE], found: undefined, sockets: [] });
  assert.deepEqual(await looked(t, `?${named(TWO)}`, []), { listed: undefined, found: TWO.id, sockets: [TWO.url] });
});

test('on a page that came over https a link cannot lead a node of the world elsewhere', async (t) => {
  const away = (node) => named({ ...node, url: 'wss://elsewhere.example' });
  const ab = { id: DEV.id, url: 'wss://ab.example' };
  assert.deepEqual(await looked(t, `?${away(ab)}`, [ONE, ab], 'https:'), { listed: undefined, found: ab.id, sockets: [ab.url] });
  const shouted = away({ id: ab.id.toUpperCase() });
  assert.deepEqual(await looked(t, `?${shouted}`, [ab], 'https:'), { listed: undefined, found: ab.id, sockets: [ab.url] });
  assert.deepEqual((await looked(t, `?${away(ab)}&${away(TWO)}`, [ab], 'https:')).listed, [ab, { id: TWO.id, url: 'wss://elsewhere.example' }]);
  assert.deepEqual((await looked(t, `?${away(ab)}`, [ab])).sockets, ['wss://elsewhere.example']);
});

test('a world without a node is said, and nothing else is looked for', async (t) => {
  assert.deepEqual(await looked(t, '', []), { listed: undefined, found: 'the world file names no node', sockets: [] });
});

test('a node that is found by itself is looked for again two seconds after a close, or at once if the listener says so', async (t) => {
  const sockets = [];
  const before = Object.getOwnPropertyDescriptor(globalThis, 'WebSocket');
  Object.defineProperty(globalThis, 'WebSocket', { value: class { constructor() { sockets.push(this); } close() {} }, configurable: true, writable: true });
  t.after(() => Object.defineProperty(globalThis, 'WebSocket', before));
  for (const [name, value] of [['location', { search: `?${named(ONE)}`, protocol: 'http:' }], ['window', new EventTarget()]]) {
    Object.defineProperty(globalThis, name, { value, configurable: true });
    t.after(() => delete globalThis[name]);
  }
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const transport = browserTransport();
  t.after(() => transport.stop());
  let atOnce = false;
  transport.start({ nodeFound() {}, nodeConnecting() {}, nodeDisconnected: () => atOnce }, { blobLowMark: 1 });
  const turn = () => new Promise((done) => setImmediate(done));
  await turn();
  assert.equal(sockets.length, 1);
  sockets[0].onclose();
  t.mock.timers.tick(1999);
  await turn();
  assert.equal(sockets.length, 1);
  t.mock.timers.tick(1);
  await turn();
  assert.equal(sockets.length, 2);
  atOnce = true;
  sockets[1].onclose();
  t.mock.timers.tick(0);
  await turn();
  assert.equal(sockets.length, 3);
});

test("a node that the page's policy refuses is not found, and nothing waits for its socket", async (t) => {
  // Chromium makes a socket for an address the policy does not allow closed already, and reports nothing of it.
  const refused = class { constructor(url) { this.url = url; } get readyState() { return 3; } close() {} };
  const before = Object.getOwnPropertyDescriptor(globalThis, 'WebSocket');
  Object.defineProperty(globalThis, 'WebSocket', { value: refused, configurable: true, writable: true });
  t.after(() => Object.defineProperty(globalThis, 'WebSocket', before));
  for (const [name, value] of [['location', { search: `?${named(ONE)}`, protocol: 'http:' }], ['window', new EventTarget()]]) {
    Object.defineProperty(globalThis, name, { value, configurable: true });
    t.after(() => delete globalThis[name]);
  }
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const transport = browserTransport();
  t.after(() => transport.stop());
  const said = [];
  transport.start({ nodeFound() {}, nodeConnecting: () => said.push('connecting'), nodeNotFound: (why) => said.push(why) }, { blobLowMark: 1 });
  await new Promise((done) => setImmediate(done));
  assert.deepEqual(said, [`no connection can be made to '${ONE.url}': the page may not connect to ${ONE.url}`]);
});

test('given no list it finds the node of the development world', async (t) => {
  assert.deepEqual(await looked(t, '', undefined), { listed: undefined, found: DEV.id, sockets: [DEV.url] });
});
