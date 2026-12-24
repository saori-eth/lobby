// A cache in front of a node, for the tests of what comes through one: avatar files and the exteriors of blocks. It fetches
// from its node when it is first asked for a file, keeps what it may, remembers a miss it is not told to forget, and counts.
// The nodes name it as `CACHE`, and the script of the page's frame, which is the real one
// (../extras/transport/filesFrame.js), is run here with a `fetch` that knows where that is.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import vm from 'node:vm';

/** Where the nodes say their cache is. */
export const CACHE = 'https://cdn.test';

/** The fetches of a tab that is no browser go out from wherever the page is served. */
globalThis.location ??= { hostname: 'lobby.ws' };

/**
 * A cache on loopback in front of the node at `origin`, which it asks once for a file however many ask it at the same time.
 * It keeps an answer unless that says `no-store`, a miss too. `mode` has it be down, or alter a byte of all it gives.
 */
export async function cacheOf(t, origin) {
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
    if (!/^\/blobs\//.test(request.url)) return void response.writeHead(404).end();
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
export function frameTo(url) {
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
