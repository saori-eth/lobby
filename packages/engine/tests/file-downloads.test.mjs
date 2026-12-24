// The page's side of blocks' files over HTTPS (extras/transport/FileDownloads.ts): what it asks its frame for, what it does
// with what comes back, and when it leaves an address alone. The frame is this test; the real one, with its policy and a
// real host, is the case `files` of apps/web/tests/built.mjs.

import assert from 'node:assert/strict';
import { test } from 'node:test';

import './resolve-ts.mjs';

const { createFileDownloads } = await import('../extras/transport/FileDownloads.ts');
const { FILES_FRAME_PATH, createFilesFrame, hostAddress, hostReach } = await import('../extras/transport/FilesFrame.ts');

const ADDRESS = 'https://1.2.3.4';
const name = (n) => n.toString(16).padStart(64, '0');
const blobs = (from, count) => Array.from({ length: count }, (_, i) => ({ blob: name(from + i), length: 4 }));

/** A page with one frame, whose clock the test turns. */
function page(t) {
  const kept = Object.fromEntries(['document', 'addEventListener', 'removeEventListener', 'performance', 'setTimeout', 'location'].map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  t.after(() => { for (const [key, value] of Object.entries(kept)) value ? Object.defineProperty(globalThis, key, value) : delete globalThis[key]; });
  const given = (key, value) => Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  const it = { now: 1000, sent: [], frames: [], listeners: new Set(), timers: [] };
  it.at = (hostname) => given('location', { hostname });
  it.at('example.com');
  given('performance', { now: () => it.now });
  given('setTimeout', (run, ms) => void it.timers.push({ run, at: it.now + ms }));
  given('addEventListener', (_, heard) => it.listeners.add(heard));
  given('removeEventListener', (_, heard) => it.listeners.delete(heard));
  given('document', {
    createElement: () => {
      const frame = { attributes: {}, contentWindow: { postMessage: (message) => it.sent.push(message) }, setAttribute: (key, value) => (frame.attributes[key] = value), remove: () => it.frames.splice(it.frames.indexOf(frame), 1) };
      return frame;
    },
    body: { append: (frame) => it.frames.push(frame) },
  });
  it.say = (data, source = it.frames[0]?.contentWindow) => { for (const heard of [...it.listeners]) heard({ source, data }); };
  it.wait = (ms) => {
    it.now += ms;
    for (const timer of it.timers.splice(0)) timer.at <= it.now ? timer.run() : it.timers.push(timer);
  };
  it.asked = () => it.sent.splice(0).filter(({ t: what }) => what === 'get');
  return it;
}

/** Who hears of files: what came of each, in order. */
function ears() {
  const heard = [];
  return { heard, hears: { some: (blob, bytes) => heard.push([blob, bytes]), done: (blob, bytes) => heard.push([blob, bytes && [...bytes]]) } };
}

test('an address is one of HTTPS with a path at most, and is taken without the slash at its end', () => {
  assert.equal(hostAddress('https://1.2.3.4', false), 'https://1.2.3.4');
  assert.equal(hostAddress('https://1.2.3.4:47700/', false), 'https://1.2.3.4:47700');
  assert.equal(hostAddress('https://Example.com/blocks/lamp//', false), 'https://example.com/blocks/lamp');
  for (const none of ['', 'lamp', 'http://1.2.3.4', 'wss://1.2.3.4', 'javascript:alert(1)', 'https://me@example.com', 'https://:pw@example.com', 'https://example.com/?a', 'https://example.com/#a']) {
    assert.equal(hostAddress(none, false), undefined, none);
  }
});

test('no host has the page of a visitor knock at that visitor\'s own network, but where the page is served from there', (t) => {
  const near = ['127.0.0.1', '0x7f.1', '2130706433', '0.0.0.0', '10.1.2.3', '172.16.0.1', '172.31.0.1', '192.168.1.1', '169.254.1.1', '100.64.0.1', '224.0.0.1', '[::1]', '[::ffff:192.168.1.1]', '[fd00::1]', '[fe80::1]', 'localhost', 'localhost.', 'a.localhost', 'router', 'printer.local', 'nas.lan', 'x.home.arpa'];
  for (const host of near) {
    assert.equal(hostAddress(`https://${host}`, false), undefined, host);
    assert.ok(hostAddress(`https://${host}`, true), host);
  }
  for (const host of ['1.2.3.4', '172.32.0.1', '100.128.0.1', '192.169.1.1', '[2606:4700::1]', 'example.com', 'local.example.com']) assert.ok(hostAddress(`https://${host}`, false), host);

  const it = page(t);
  const { heard, hears } = ears();
  createFileDownloads().get('host', 'https://192.168.1.1', blobs(1, 1), hears);
  assert.equal(it.frames.length, 0);
  it.at('192.168.1.7');
  createFileDownloads().get('host', 'https://192.168.1.1', blobs(1, 1), hears);
  assert.equal(it.frames.length, 1);
  assert.deepEqual(heard, []);
});

test('files are fetched by one frame with no origin, 64 at a time, and each is handed over once', (t) => {
  const it = page(t);
  const downloads = createFileDownloads();
  const { heard, hears } = ears();
  assert.equal(it.frames.length, 0);
  downloads.get('ann', `${ADDRESS}/`, blobs(0, 70), hears);
  assert.deepEqual([it.frames.length, it.frames[0].src, it.frames[0].attributes, it.sent.length], [1, FILES_FRAME_PATH, { sandbox: 'allow-scripts' }, 0]);
  it.say('ready');
  const first = it.asked();
  assert.equal(first.length, 64);
  assert.deepEqual({ ...first[0], id: 0 }, { t: 'get', id: 0, url: `${ADDRESS}/${name(0)}`, length: 4 });

  // What a later frame says besides is nothing to a page that does not know it: a page may be older than its frame.
  it.say({ t: 'status', id: first[0].id, status: 200 });
  it.say({ t: 'status', id: first[1].id, status: 404 });
  it.say({ t: 'something new', id: first[0].id });
  it.say({ t: 'some', id: first[0].id, bytes: 2 });
  it.say({ t: 'whole', id: first[0].id, buffer: Uint8Array.of(1, 2, 3, 4).buffer });
  it.say({ t: 'whole', id: first[0].id, buffer: Uint8Array.of(9, 9, 9, 9).buffer });
  it.say({ t: 'none', id: first[1].id });
  assert.deepEqual(heard, [[name(0), 2], [name(0), [1, 2, 3, 4]], [name(1), undefined]]);
  assert.equal(it.asked().length, 2);

  // Whoever is not the frame is not heard, and what the frame says of nothing it was asked for is nothing.
  it.say({ t: 'none', id: first[2].id }, {});
  it.say({ t: 'none', id: 1e6 });
  it.say(null);
  assert.equal(heard.length, 3);

  // Another block's files go by the same frame.
  downloads.get('bob', 'https://5.6.7.8', blobs(100, 1), hears);
  assert.equal(it.frames.length, 1);
});

test('what is left is neither fetched nor heard of any more, and makes room for others', (t) => {
  const it = page(t);
  const downloads = createFileDownloads();
  const [ann, bob] = [ears(), ears()];
  downloads.get('ann', ADDRESS, blobs(0, 70), ann.hears);
  downloads.get('bob', 'https://5.6.7.8', blobs(100, 3), bob.hears);
  it.say('ready');
  const [one] = it.asked();
  downloads.leave('ann');
  assert.equal(it.sent.filter(({ t: what }) => what === 'leave').length, 64);
  assert.equal(it.asked().length, 3);
  it.say({ t: 'whole', id: one.id, buffer: new ArrayBuffer(4) });
  assert.deepEqual(ann.heard, []);
  // Without a name, everybody's.
  downloads.leave();
  assert.equal(it.sent.filter(({ t: what }) => what === 'leave').length, 3);
  assert.deepEqual(bob.heard, []);
});

test('an address that brought nothing for three seconds is left alone for ten minutes, and one that failed at once is tried again', async (t) => {
  const it = page(t);
  const downloads = createFileDownloads();
  const { heard, hears } = ears();
  const round = (address, ms) => {
    downloads.get('ann', address, blobs(0, 1), hears);
    it.say('ready');
    const asked = it.asked();
    it.wait(ms);
    for (const { id } of asked) it.say({ t: 'none', id });
    return asked.length;
  };
  assert.equal(round(ADDRESS, 100), 1);
  assert.equal(round(ADDRESS, 4000), 1);
  assert.equal(round(ADDRESS, 0), 0);
  assert.equal(round('https://5.6.7.8', 0), 1);
  // It is said a moment later that the file did not come, as of any other.
  await Promise.resolve();
  assert.deepEqual(heard, [[name(0), undefined], [name(0), undefined], [name(0), undefined], [name(0), undefined]]);
  it.wait(10 * 60_000);
  assert.equal(round(ADDRESS, 0), 1);
});

test('without its frame the page gets no file so, and says it of each at once from then on', async (t) => {
  const it = page(t);
  const downloads = createFileDownloads();
  const { heard, hears } = ears();
  downloads.get('ann', ADDRESS, blobs(0, 2), hears);
  it.wait(3000);
  assert.deepEqual([heard, it.frames.length, it.listeners.size], [[[name(0), undefined], [name(1), undefined]], 0, 0]);
  downloads.get('ann', ADDRESS, blobs(2, 1), hears);
  assert.equal(heard.length, 2);
  await Promise.resolve();
  assert.deepEqual([heard.length, it.frames.length], [3, 0]);
});
