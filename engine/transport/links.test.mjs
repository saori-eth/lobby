// The link rules of ./links.ts that are about how much a peer may make a transport hold, judged on
// connections made of nothing: the platform handed to `rtcLinks` here counts what is asked of it and
// links to nobody. A peer is whoever a node introduces, so every case is a stranger doing its worst with
// signalling alone, and what is counted is what the stranger made the transport keep or make.
//
// Run it with `node --test 'engine/transport/*.test.mjs'`.

import '../tests/resolve-ts.mjs';

import assert from 'node:assert/strict';
import { test } from 'node:test';

const { rtcLinks } = await import('./links.ts');

/** The limits of ./links.ts, as they are written there under these names. */
const MAX_CANDIDATES = 64;
const MAX_CANDIDATE_BYTES = 1024;
const CONNECTIONS_AT_ONCE = 4;
const CONNECTION_EVERY_MS = 2000;

const STRANGER = 'a'.repeat(64);
const OTHER = 'b'.repeat(64);
const bytes = (message) => new TextEncoder().encode(JSON.stringify(message));
const settled = () => new Promise((resolve) => setImmediate(resolve));

/** A connection made of nothing. It takes every description but one whose `sdp` is `bad`. */
class Connection {
  closed = false;
  described = [];
  candidates = [];
  signalingState = 'stable';
  connectionState = 'new';
  localDescription = null;
  channels = [];
  createDataChannel(label) {
    const channel = { label, readyState: 'connecting', bufferedAmount: 0, send() {}, close() {} };
    this.channels.push(channel);
    return channel;
  }
  /** The peer closes the link: every channel says so. */
  peerCloses() {
    for (const channel of this.channels) channel.onclose?.();
  }
  async setLocalDescription() {
    this.localDescription = { type: this.signalingState === 'have-remote-offer' ? 'answer' : 'offer', sdp: 'local' };
    this.signalingState = this.localDescription.type === 'offer' ? 'have-local-offer' : 'stable';
  }
  async setRemoteDescription(description) {
    if (description.sdp === 'bad') throw new Error('a description that cannot be read');
    this.described.push(description);
    this.signalingState = description.type === 'offer' ? 'have-remote-offer' : 'stable';
  }
  async addIceCandidate(candidate) {
    this.candidates.push(candidate);
  }
  close() {
    this.closed = true;
  }
}

/** Links on a platform that counts, started, with what they reported kept as `[name, ...arguments]`. */
function made(platform = {}) {
  const connections = [];
  const events = [];
  const links = rtcLinks({
    ...platform,
    connection() {
      const connection = new Connection();
      connections.push(connection);
      return connection;
    },
  });
  const names = ['linkOpened', 'linkClosed', 'linkSignal', 'linkReliable', 'linkDatagram', 'linkBlob', 'linkBlobQueued'];
  links.start(Object.fromEntries(names.map((name) => [name, (...given) => events.push([name, ...given])])), { blobLowMark: 65_536 });
  return { links, connections, events, of: (name) => events.filter((event) => event[0] === name) };
}

const candidate = (index) => ({ type: 'candidate', candidate: `candidate:${index} 1 udp 2113937151 192.0.2.7 ${50000 + index} typ host`, sdpMid: '0' });

test('candidates that come before the offer are kept only up to the limit, and a candidate too long to be one is not kept', async () => {
  const { links, connections } = made();
  links.openLink(STRANGER, false);
  // One as long as a signal may be, which is no candidate, and then more candidates than a link takes.
  links.signal(STRANGER, bytes({ type: 'candidate', candidate: `candidate:${'x'.repeat(16_000)}`, sdpMid: '0' }));
  const over = bytes({ type: 'candidate', candidate: `candidate:${'y'.repeat(MAX_CANDIDATE_BYTES)}` });
  assert.ok(over.length > MAX_CANDIDATE_BYTES);
  links.signal(STRANGER, over);
  for (let index = 0; index < MAX_CANDIDATES + 10; index += 1) links.signal(STRANGER, bytes(candidate(index)));
  links.signal(STRANGER, bytes({ type: 'offer', sdp: 'good' }));
  await settled();

  assert.equal(connections.length, 1);
  const added = connections[0].candidates;
  assert.equal(added.length, MAX_CANDIDATES, 'exactly the limit was kept and handed on');
  assert.deepEqual(added.map((each) => each.candidate), Array.from({ length: MAX_CANDIDATES }, (_, index) => candidate(index).candidate));

  // The link has taken all it takes: what comes after the description is not handed on either.
  for (let index = 0; index < 10; index += 1) links.signal(STRANGER, bytes(candidate(1000 + index)));
  await settled();
  assert.equal(added.length, MAX_CANDIDATES);
});

test('candidates that come after the offer are handed on only up to the limit, counted with those before it', async () => {
  const { links, connections } = made();
  links.openLink(STRANGER, false);
  for (let index = 0; index < 10; index += 1) links.signal(STRANGER, bytes(candidate(index)));
  links.signal(STRANGER, bytes({ type: 'offer', sdp: 'good' }));
  await settled();
  for (let index = 10; index < MAX_CANDIDATES + 50; index += 1) links.signal(STRANGER, bytes(candidate(index)));
  links.signal(STRANGER, bytes({ type: 'candidate', candidate: 7 }));
  await settled();
  assert.equal(connections[0].candidates.length, MAX_CANDIDATES);
});

test('offers in a row for a link that has not opened make only as many connections as a peer is allowed at once', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
  const { links, connections, of } = made();
  links.openLink(STRANGER, false);
  for (let index = 0; index < 500; index += 1) links.signal(STRANGER, bytes({ type: 'offer', sdp: 'good' }));
  await settled();

  assert.equal(connections.length, CONNECTIONS_AT_ONCE, 'the one the link began with and the replacements the allowance covers');
  assert.equal(connections.filter((connection) => !connection.closed).length, 1, 'every connection that was replaced is closed');
  assert.deepEqual(links.links(), { open: 0, opening: 1 }, 'the link stands, as the last offer taken left it');
  assert.deepEqual(of('linkClosed'), [], 'an offer that is not taken is ignored, and ends nothing');
  assert.equal(connections.at(-1).described.length, 1);

  // The allowance comes back one connection at a time.
  t.mock.timers.tick(CONNECTION_EVERY_MS);
  for (let index = 0; index < 50; index += 1) links.signal(STRANGER, bytes({ type: 'offer', sdp: 'good' }));
  await settled();
  assert.equal(connections.length, CONNECTIONS_AT_ONCE + 1);
});

test('a peer whose every offer fails, and whose link is opened again at once each time, costs no more connections than its allowance', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
  const { links, connections, of } = made();
  // What the state machine does for a peer that makes the offer: a signal from it while its link waits to
  // be tried again opens the link at once, and the signal is then handed to the transport.
  let open = false;
  const signalled = async (message) => {
    const ended = of('linkClosed').length;
    if (!open) links.openLink(STRANGER, false);
    links.signal(STRANGER, bytes(message));
    await settled();
    open = of('linkClosed').length === ended;
  };
  for (let round = 0; round < 200; round += 1) await signalled({ type: 'offer', sdp: 'bad' });

  assert.equal(connections.length, CONNECTIONS_AT_ONCE);
  assert.ok(connections.every((connection) => connection.closed));
  assert.equal(of('linkClosed').length, 200, 'each time the link is reported as ended, which is what makes the state machine wait');
  assert.deepEqual(links.links(), { open: 0, opening: 0 });

  // Once the peer has been quiet for long enough, it has its whole allowance again.
  t.mock.timers.tick(CONNECTIONS_AT_ONCE * CONNECTION_EVERY_MS);
  for (let round = 0; round < 20; round += 1) await signalled({ type: 'offer', sdp: 'bad' });
  assert.equal(connections.length, 2 * CONNECTIONS_AT_ONCE);

  // Another peer is not held to what this one used up.
  links.openLink(OTHER, false);
  assert.equal(connections.length, 2 * CONNECTIONS_AT_ONCE + 1);
  assert.deepEqual(links.links(), { open: 0, opening: 1 });
});

test('a link asked for when its peer has no connection left is reported as ended, and nothing is made for it', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
  const { links, connections, of } = made();
  for (let round = 0; round < CONNECTIONS_AT_ONCE; round += 1) links.openLink(STRANGER, true);
  assert.equal(connections.length, CONNECTIONS_AT_ONCE);
  assert.deepEqual(of('linkClosed'), []);

  links.openLink(STRANGER, true);
  assert.equal(connections.length, CONNECTIONS_AT_ONCE, 'no connection was made');
  assert.ok(connections.every((connection) => connection.closed), 'and the link there was is closed, as for any link that is replaced');
  assert.deepEqual(of('linkClosed'), [['linkClosed', STRANGER]]);
  assert.deepEqual(links.links(), { open: 0, opening: 0 });

  t.mock.timers.tick(CONNECTION_EVERY_MS);
  links.openLink(STRANGER, true);
  assert.equal(connections.length, CONNECTIONS_AT_ONCE + 1);
  assert.deepEqual(links.links(), { open: 0, opening: 1 });
});

test('a link this side closes is gone at once, and its connection is left to the peer to close first', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { links, connections, events } = made({ lingerMs: 250 });
  const opened = (peer) => { links.openLink(peer, false); return connections.at(-1); };

  // The peer closes it: then this side does, at once, and reports nothing.
  const first = opened(STRANGER);
  links.closeLink(STRANGER);
  assert.deepEqual([first.closed, links.links()], [false, { open: 0, opening: 0 }]);
  first.peerCloses();
  assert.equal(first.closed, true);

  // The peer does not: it is closed when the time is over.
  const second = opened(STRANGER);
  links.closeLink(STRANGER);
  t.mock.timers.tick(249);
  assert.equal(second.closed, false);
  t.mock.timers.tick(1);
  assert.equal(second.closed, true);

  // A new link to the same peer, and the end of the links, wait for nothing.
  const third = opened(STRANGER);
  links.closeLink(STRANGER);
  const fourth = opened(STRANGER);
  assert.deepEqual([third.closed, fourth.closed], [true, false]);
  const other = opened(OTHER);
  links.closeLink(OTHER);
  links.stop();
  assert.deepEqual([fourth.closed, other.closed], [true, true]);
  assert.deepEqual(events, []);
});

test('on a platform that names no time, a link this side closes has its connection closed at once', () => {
  const { links, connections } = made();
  links.openLink(STRANGER, false);
  links.closeLink(STRANGER);
  assert.equal(connections[0].closed, true);
});

test('a peer that opens a channel of its own has its link ended, and that is reported once', () => {
  const { links, connections, events } = made({ lingerMs: 250 });
  links.openLink(STRANGER, false);
  connections[0].ondatachannel({ channel: {} });
  connections[0].ondatachannel({ channel: {} });
  assert.equal(connections[0].closed, true);
  assert.deepEqual(links.links(), { open: 0, opening: 0 });
  assert.deepEqual(events, [['linkClosed', STRANGER]]);
});
