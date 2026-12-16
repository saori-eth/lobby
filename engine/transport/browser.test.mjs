// Which nodes the page's transport signs in to (./browser.ts): those of the page's address, those it was
// given, or the one of the development world. Run it with `node --test 'engine/transport/*.test.mjs'`.

import '../tests/resolve-ts.mjs';

import assert from 'node:assert/strict';
import { test } from 'node:test';

const { browserTransport } = await import('./browser.ts');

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
  let found;
  transport.start({ nodeFound: (id) => (found = id), nodeNotFound: (why) => (found = why), nodeConnecting() {} }, { blobLowMark: 1 });
  await new Promise((done) => setTimeout(done, 5));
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

test('given no list it finds the node of the development world', async (t) => {
  assert.deepEqual(await looked(t, '', undefined), { listed: undefined, found: DEV.id, sockets: [DEV.url] });
});
