// A host's transport (./node.ts) and the link rules it shares with the page's (./links.ts), judged with
// real connections on 127.0.0.1: transports of this process link to each other, and what one signals is
// carried to the other by the test itself, which stands in for the state machines and the node between
// them. The test can hold a message back, say it twice or say it late, which is how the rules about a
// second offer and a late answer are reached.
//
// Run it with `node --test 'engine/transport/*.test.mjs'`. The last case starts this file again as a child process
// (MV_TRANSPORT_TEST_CHILD says so): a process that holds one transport and nothing else, so that its
// sockets can be counted and its exit judged.

import '../tests/resolve-ts.mjs';

import assert from 'node:assert/strict';
import { execFileSync, fork } from 'node:child_process';
import { createSocket } from 'node:dgram';
import { startNode } from '../tests/node.mjs';
import { createServer } from 'node:net';
import { test } from 'node:test';

const { createNodeTransport } = await import('./node.ts');

/** Longer than anything here should take, so that a loaded machine fails nothing and a hang still ends. */
const PATIENCE_MS = 30_000;
/** How long nothing may happen for the test to say that it did not happen. */
const QUIET_MS = 300;
/** The mark the transports are started with: the state machine's own is this many bytes too. */
const BLOB_LOW_MARK = 65_536;
/** The address every transport of this test binds. */
const BIND = '127.0.0.1';
/** The UDP ports this test names. The others are chosen by the transports. */
const PORTS = { child: 47870, taken: 47871, pinned: 47872 };
/** How long ./node.ts waits for a connection to a node to open. */
const OPEN_WAIT_MS = 15_000;
/** How long a process may take to exit once its transport is closed. */
const EXIT_MS = 2000;

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Waits until `done` returns something truthy and returns it, or fails with `what`. */
async function until(what, done) {
  const started = Date.now();
  for (;;) {
    const result = done();
    if (result) return result;
    assert.ok(Date.now() - started < PATIENCE_MS, `gave up waiting until ${what}`);
    await pause(2);
  }
}

/** The UDP sockets of process `pid`, each as `address:port`, as `ss` lists them. */
function udpSockets(pid) {
  const lines = execFileSync('ss', ['-H', '-lunp'], { encoding: 'utf8' }).split('\n');
  return lines.filter((line) => line.includes(`pid=${pid},`)).map((line) => line.trim().split(/\s+/)[3]);
}

/**
 * The transports of one case and the path their signals take. Each transport is named by a letter, and
 * its name as a peer is that letter 64 times, like a key in hex.
 */
class Net {
  peers = new Map();
  /** Every signal that was reported, in order, whether it was carried or not: `{ from, to, message, bytes }`. */
  signals = [];
  /** Asked for each signal: if it returns true the signal is not carried. */
  hold = () => false;
  /** The transports whose names were taken over by others (see `again`). */
  others = [];

  /** Makes a transport and starts it. What it reports is kept in `events`, each as `[name, ...arguments]`. */
  add(letter, options = {}) {
    const name = letter.repeat(64);
    const transport = createNodeTransport({ bind: BIND, ...options });
    const events = [];
    const keep = (kind) => (...parts) => {
      // Bytes are the receiver's only while it is called, so they are copied to be looked at later.
      events.push([kind, ...parts.map((part) => (part instanceof Uint8Array ? Uint8Array.from(part) : part))]);
    };
    const kinds = ['nodeFound', 'nodeNotFound', 'nodeConnecting', 'nodeConnected', 'nodeFrame', 'nodeDisconnected', 'leaving'];
    kinds.push('linkOpened', 'linkClosed', 'linkReliable', 'linkDatagram', 'linkBlob', 'linkBlobQueued');
    const listener = Object.fromEntries(kinds.map((kind) => [kind, keep(kind)]));
    listener.linkSignal = (to, payload) => {
      const bytes = Uint8Array.from(payload);
      const signal = { from: peer.name, to, message: JSON.parse(new TextDecoder().decode(bytes)), bytes };
      this.signals.push(signal);
      // Carried a moment later, as a node would, and never from inside the call that reported it.
      if (!this.hold(signal)) setImmediate(() => this.carry(signal));
    };
    transport.start(listener, { blobLowMark: BLOB_LOW_MARK });
    const peer = { name, transport, events, of: (kind) => events.filter((event) => event[0] === kind) };
    this.peers.set(name, peer);
    return peer;
  }

  /**
   * Makes a transport that is `peer` started again, as a process that was killed and started anew would
   * be: it has the same name, what is signalled for that name goes to it from now on, and the transport
   * that had the name before is told nothing and closes nothing.
   */
  again(peer) {
    const next = this.add('-');
    this.peers.delete(next.name);
    next.name = peer.name;
    this.peers.set(peer.name, next);
    this.others.push(peer);
    return next;
  }

  /** Hands a signal to the transport it is for, if that still exists. */
  carry({ from, to, bytes }) {
    this.peers.get(to)?.transport.signal(from, bytes);
  }

  /** The signals of one type that `from` reported for `to`. */
  sent(from, to, type) {
    return this.signals.filter((signal) => signal.from === from.name && signal.to === to.name && signal.message.type === type);
  }

  /** Has `one` offer a link to `other`, and waits until both say it is open. */
  async link(one, other) {
    const before = [one.of('linkOpened').length, other.of('linkOpened').length];
    one.transport.openLink(other.name, true);
    other.transport.openLink(one.name, false);
    await until('both ends of the link are open', () => one.of('linkOpened').length > before[0] && other.of('linkOpened').length > before[1]);
  }

  async close() {
    await Promise.all([...this.peers.values(), ...this.others].map((peer) => peer.transport.close()));
  }
}

/** `length` bytes that say which message they are and differ from byte to byte. */
function numbered(index, length) {
  const bytes = new Uint8Array(length);
  for (let at = 0; at < length; at += 1) bytes[at] = (index * 31 + at * 7) & 0xff;
  new DataView(bytes.buffer).setUint32(0, index);
  return bytes;
}

if (process.env.MV_TRANSPORT_TEST_CHILD) {
  await child();
} else {
  cases();
}

function cases() {
  test('four simultaneous links gather mapped candidates through one host socket', async (t) => {
    // Translate the source port on loopback. The real node sees the forwarder's
    // port. A candidate with that port proves the reply reached the right ICE agent.
    const { port } = await startNode(t);
    const net = new Net();
    const proxy = createSocket('udp4');
    const transactions = new Set();
    try {
      await new Promise((resolve) => proxy.bind(0, BIND, resolve));
      const mapping = proxy.address().port;
      const host = net.add('a', { stun: ['stun:' + BIND + ':' + mapping] });
      const visitors = [...'bcde'].map((letter) => net.add(letter));
      proxy.on('message', (packet, remote) => {
        if (remote.port === port) {
          proxy.send(packet, host.transport.bound.port, BIND);
        } else if (packet.readUInt16BE() === 1 && packet.readUInt32BE(4) === 0x2112a442) {
          assert.equal(remote.address, BIND);
          assert.equal(remote.port, host.transport.bound.port);
          transactions.add(packet.subarray(8, 20).toString('hex'));
          proxy.send(packet, port, BIND);
        }
      });
      // Don't send connectivity checks to the translation fixture.
      net.hold = ({ message }) => message.candidate?.includes('typ srflx');
      await Promise.all(visitors.map((visitor, i) => i % 2 ? net.link(host, visitor) : net.link(visitor, host)));
      await until('each link signalled the translated port', () => visitors.every((v) =>
        net.sent(host, v, 'candidate').some(({ message }) => message.candidate.includes('127.0.0.1 ' + mapping + ' typ srflx'))));
      assert.ok(transactions.size >= visitors.length);
      // `net.link` counts whoever opened at the host first for each of the four.
      await until('all four are open at the host', () => host.transport.links().open === visitors.length);
      assert.equal(udpSockets(process.pid).length, visitors.length + 2);
    } finally {
      proxy.close();
      await net.close();
    }
  });

  test('two transports link, talk on all three channels both ways, heed the blob low mark, and close', async () => {
    const net = new Net();
    const a = net.add('a');
    const b = net.add('b');
    try {
      const started = Date.now();
      await net.link(a, b);
      const took = Date.now() - started;
      assert.deepEqual(a.of('linkOpened'), [['linkOpened', b.name]]);
      assert.deepEqual(b.of('linkOpened'), [['linkOpened', a.name]]);
      assert.deepEqual(a.transport.links(), { open: 1, opening: 0 });
      assert.deepEqual(b.transport.links(), { open: 1, opening: 0 });
      // What was signalled is what crates/rtc and a browser read: one offer, one answer, and candidates
      // that begin with `candidate:`.
      assert.equal(net.sent(a, b, 'offer').length, 1);
      assert.equal(net.sent(b, a, 'answer').length, 1);
      const candidates = net.signals.filter((signal) => signal.message.type === 'candidate');
      assert.ok(candidates.length > 0, 'candidates are signalled');
      for (const { message } of candidates) assert.match(message.candidate, /^candidate:\S+ 1 UDP \d+ 127\.0\.0\.1 \d+ typ host$/);
      // The side that answers leaves the DTLS handshake to the side that offered.
      assert.match(net.sent(a, b, 'offer')[0].message.sdp, /^a=setup:actpass\r?$/m);
      assert.match(net.sent(b, a, 'answer')[0].message.sdp, /^a=setup:passive\r?$/m);

      // Reliable: whole, in order, both ways. The bytes are the sender's again once the call returned.
      for (const [from, to] of [[a, b], [b, a]]) {
        for (let index = 0; index < 200; index += 1) {
          const bytes = numbered(index, 50 + index);
          from.transport.sendReliable(to.name, bytes);
          bytes.fill(0xee);
        }
        await until('200 reliable messages arrived', () => to.of('linkReliable').length === 200);
        to.of('linkReliable').forEach(([, peer, bytes], index) => {
          assert.equal(peer, from.name);
          assert.deepEqual(bytes, numbered(index, 50 + index));
        });
      }

      // Datagrams: on loopback every one arrives, each whole.
      for (const [from, to] of [[a, b], [b, a]]) {
        for (let index = 0; index < 50; index += 1) from.transport.sendDatagram(to.name, numbered(index, 120));
        await until('50 datagrams arrived', () => to.of('linkDatagram').length === 50);
        const seen = to.of('linkDatagram').map(([, peer, bytes]) => {
          assert.equal(peer, from.name);
          const index = new DataView(bytes.buffer).getUint32(0);
          assert.deepEqual(bytes, numbered(index, 120));
          return index;
        });
        assert.equal(new Set(seen).size, 50);
      }

      // Blob: far more than the queue's mark at once. The queue is told after the writing, runs down to
      // the mark, says so once it has, and every byte arrives in order.
      const MESSAGES = 120;
      const LENGTH = 60_000;
      for (const [from, to] of [[a, b], [b, a]]) {
        assert.equal(from.transport.takeBlobQueues(), undefined, 'nothing was written yet');
        const heard = to.of('linkBlobQueued').length;
        for (let index = 0; index < MESSAGES; index += 1) from.transport.sendBlob(to.name, numbered(index, LENGTH));
        const queues = from.transport.takeBlobQueues();
        assert.equal(queues.length, 1);
        assert.equal(queues[0][0], to.name);
        assert.ok(queues[0][1] > BLOB_LOW_MARK, `the queue holds ${queues[0][1]} bytes right after ${MESSAGES * LENGTH} were written`);
        assert.ok(queues[0][1] <= MESSAGES * LENGTH);
        assert.equal(from.transport.takeBlobQueues(), undefined, 'the queue is told once for a writing');
        await until('every blob message arrived', () => to.of('linkBlob').length === MESSAGES);
        to.of('linkBlob').forEach(([, peer, bytes], index) => {
          assert.equal(peer, from.name);
          assert.ok(bytes.length === LENGTH && Buffer.compare(bytes, numbered(index, LENGTH)) === 0, `blob message ${index} arrived as it was sent`);
        });
        // The queue may run down to the mark while it is still being written to, and says so each
        // time: the last time is after all was written, and the queue is at the mark or under it then.
        const low = await until('the queue ran down to the mark', () => from.of('linkBlobQueued').findLast(([, , queued]) => queued <= BLOB_LOW_MARK));
        assert.equal(low[1], to.name);
        assert.equal(to.of('linkBlobQueued').length, heard, 'only the side that wrote hears of its queue');
      }
      const lows = a.of('linkBlobQueued').length;

      // Closing: the side that closes reports nothing, the other side reports it once, and what is sent
      // to a link that is gone is dropped.
      a.transport.closeLink(b.name);
      assert.deepEqual(a.transport.links(), { open: 0, opening: 0 });
      await until('the other side saw the link close', () => b.of('linkClosed').length === 1);
      assert.deepEqual(b.of('linkClosed'), [['linkClosed', a.name]]);
      assert.deepEqual(b.transport.links(), { open: 0, opening: 0 });
      a.transport.sendReliable(b.name, numbered(0, 10));
      a.transport.sendDatagram(b.name, numbered(0, 10));
      a.transport.sendBlob(b.name, numbered(0, 10));
      b.transport.sendReliable(a.name, numbered(0, 10));
      assert.equal(a.transport.takeBlobQueues(), undefined, 'a blob for a link that is gone was not written');
      await pause(QUIET_MS);
      assert.equal(a.of('linkClosed').length, 0, 'after closeLink nothing is reported for that link');
      assert.equal(a.of('linkReliable').length, 200);
      assert.equal(b.of('linkReliable').length, 200);
      assert.equal(a.of('linkBlobQueued').length, lows);
      assert.equal(b.of('linkClosed').length, 1);
      console.log(`# two transports of one process: the link opened ${took} ms after it was asked for`);
    } finally {
      await net.close();
    }
  });

  test('a second offer replaces a link that has not opened, and nobody is told', async () => {
    const net = new Net();
    const a = net.add('a');
    const b = net.add('b');
    try {
      // Nothing the side that answers says arrives, so the first attempt cannot open.
      net.hold = (signal) => signal.from === b.name;
      a.transport.openLink(b.name, true);
      b.transport.openLink(a.name, false);
      await until('the first offer was answered', () => net.sent(b, a, 'answer').length === 1);
      assert.deepEqual(b.transport.links(), { open: 0, opening: 1 });

      // The side that offered gives its attempt up and starts again.
      net.hold = () => false;
      a.transport.openLink(b.name, true);
      await until('the second attempt opened', () => a.of('linkOpened').length === 1 && b.of('linkOpened').length === 1);
      assert.equal(net.sent(a, b, 'offer').length, 2);
      assert.equal(net.sent(b, a, 'answer').length, 2);
      a.transport.sendReliable(b.name, numbered(1, 20));
      await until('a message crossed the new link', () => b.of('linkReliable').length === 1);
      await pause(QUIET_MS);
      assert.equal(a.of('linkClosed').length, 0);
      assert.equal(b.of('linkClosed').length, 0, 'the replaced link was never reported');
      assert.equal(b.of('linkOpened').length, 1);
      assert.deepEqual(b.transport.links(), { open: 1, opening: 0 });
    } finally {
      await net.close();
    }
  });

  test('a second offer on an open link ends it at once, and is kept for the link that is opened next', async () => {
    const net = new Net();
    const a = net.add('a');
    const b = net.add('b');
    try {
      await net.link(a, b);

      // The side that offered starts again while the other side still has the link open: nothing has
      // told it that the first attempt is over. Its offer is handed over by hand, to see what is reported
      // before `signal` returns.
      const restarted = net.again(a);
      net.hold = (signal) => signal.message.type === 'offer';
      restarted.transport.openLink(b.name, true);
      const second = await until('the second offer was made', () => net.sent(restarted, b, 'offer')[1]);
      net.hold = () => false;
      assert.equal(b.of('linkClosed').length, 0);
      b.transport.signal(a.name, second.bytes);
      assert.deepEqual(b.of('linkClosed'), [['linkClosed', a.name]], 'the end is reported before signal returns');
      assert.deepEqual(b.transport.links(), { open: 0, opening: 0 });
      await pause(QUIET_MS);
      assert.equal(net.sent(b, a, 'answer').length, 1, 'the offer is not answered before the link is asked for');

      // Nothing but this side's own `openLink` makes the new link, and it takes the kept offer at once.
      b.transport.openLink(a.name, false);
      await until('the kept offer was answered and the link opened', () => restarted.of('linkOpened').length === 1 && b.of('linkOpened').length === 2);
      assert.equal(net.sent(restarted, b, 'offer').length, 2, 'the offer was not said again');
      b.transport.sendReliable(a.name, numbered(2, 20));
      await until('a message crossed the new link', () => restarted.of('linkReliable').length === 1);
      assert.deepEqual(b.events.filter(([kind]) => kind === 'linkOpened' || kind === 'linkClosed').map(([kind]) => kind), ['linkOpened', 'linkClosed', 'linkOpened']);

      // A kept offer is taken by one link only.
      b.transport.closeLink(a.name);
      b.transport.openLink(a.name, false);
      await pause(QUIET_MS);
      assert.equal(net.sent(b, a, 'answer').length, 2);
      assert.deepEqual(b.transport.links(), { open: 0, opening: 1 });
    } finally {
      await net.close();
    }
  });

  test('a kept offer is not used after five seconds', async (t) => {
    const net = new Net();
    const a = net.add('a');
    const b = net.add('b');
    try {
      await net.link(a, b);
      const restarted = net.again(a);
      restarted.transport.openLink(b.name, true);
      await until('the open link was ended by the second offer', () => b.of('linkClosed').length === 1);

      // Only the clock that is read is moved: the timers stay real, so the connections go on as they are.
      t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
      t.mock.timers.tick(5000);
      b.transport.openLink(a.name, false);
      t.mock.timers.reset();
      await pause(QUIET_MS);
      assert.equal(net.sent(b, a, 'answer').length, 1, 'an offer kept for five seconds is not taken any more');
      assert.deepEqual(b.transport.links(), { open: 0, opening: 1 });

      // The link that waits takes the next offer, as any link that waits does.
      restarted.transport.openLink(b.name, true);
      await until('the link opened on a new offer', () => restarted.of('linkOpened').length === 1 && b.of('linkOpened').length === 2);
    } finally {
      await net.close();
    }
  });

  test('a late answer, and every signal that does not fit the link, is ignored', async () => {
    const net = new Net();
    const a = net.add('a');
    const b = net.add('b');
    try {
      await net.link(a, b);
      const offer = net.sent(a, b, 'offer')[0];
      const answer = net.sent(b, a, 'answer')[0];
      const candidate = net.signals.find((signal) => signal.from === b.name && signal.message.type === 'candidate');
      const text = (words) => new TextEncoder().encode(words);

      // The answer again, when no offer waits for one; an answer for the side that answers; an offer for
      // the side that offers; a candidate again; and what cannot be read as a signal at all.
      a.transport.signal(b.name, answer.bytes);
      b.transport.signal(a.name, answer.bytes);
      a.transport.signal(b.name, offer.bytes);
      a.transport.signal(b.name, candidate.bytes);
      for (const junk of ['', 'not json', 'null', '7', '"offer"', '[]', '{}', '{"type":"bye"}', '{"type":"candidate"}', '{"type":"candidate","candidate":""}']) {
        a.transport.signal(b.name, text(junk));
        b.transport.signal(a.name, text(junk));
      }
      a.transport.signal(b.name, text('{"type":"candidate","candidate":"candidate:1 1 UDP 1 not an address","sdpMid":"0"}'));
      a.transport.signal(b.name, new Uint8Array([0xff, 0xfe, 0x00]));
      // A signal from a peer there is no link to.
      a.transport.signal('c'.repeat(64), offer.bytes);
      b.transport.signal('c'.repeat(64), answer.bytes);

      await pause(QUIET_MS);
      a.transport.sendReliable(b.name, numbered(3, 20));
      b.transport.sendReliable(a.name, numbered(4, 20));
      await until('the link still carries messages both ways', () => a.of('linkReliable').length === 1 && b.of('linkReliable').length === 1);
      assert.equal(a.of('linkClosed').length + b.of('linkClosed').length, 0);
      assert.deepEqual(a.transport.links(), { open: 1, opening: 0 });
      assert.deepEqual(b.transport.links(), { open: 1, opening: 0 });
      assert.equal(net.signals.filter((signal) => signal.message.type !== 'candidate').length, 2, 'nothing was offered or answered again');

      // An answer that is late for good: the side that offered has started again and waits for the
      // answer to its new offer, and a link that waits for an offer gets an answer. Neither is taken
      // for a reason to end anything by itself.
      b.transport.closeLink(a.name);
      await until('the link closed', () => a.of('linkClosed').length === 1);
      b.transport.openLink(a.name, false);
      b.transport.signal(a.name, answer.bytes);
      b.transport.signal(a.name, candidate.bytes);
      await pause(QUIET_MS);
      assert.equal(b.of('linkClosed').length, 0);
      assert.deepEqual(b.transport.links(), { open: 0, opening: 1 });
      a.transport.openLink(b.name, true);
      await until('the link opened again', () => a.of('linkOpened').length === 2 && b.of('linkOpened').length === 2);
    } finally {
      await net.close();
    }
  });

  test('what was sent before drained() is done arrives although the transport is stopped right after', async () => {
    const net = new Net();
    let a = net.add('a');
    const b = net.add('b');
    try {
      // A message that is followed by the stop at once is lost at this library's receiving end about
      // one time in eight, so one round would say little: thirty rounds, each with a transport of its own.
      // Each has a name of its own too: a transport makes only so many links to one peer in a row.
      const ROUNDS = 30;
      const NAMES = 'cdefghijklmnopqrstuvwxyzCDEFGHIJ';
      for (let round = 1; round <= ROUNDS; round += 1) {
        await net.link(a, b);
        a.transport.sendReliable(b.name, numbered(round, 30));
        await a.transport.drained();
        a.transport.stop();
        await until('the link closed at the other side', () => b.of('linkClosed').length === round);
        if (round < ROUNDS) a = net.add(NAMES[round]);
      }
      await pause(QUIET_MS);
      assert.deepEqual(b.of('linkReliable').map(([, , bytes]) => new DataView(bytes.buffer).getUint32(0)), Array.from({ length: ROUNDS }, (_, index) => index + 1));

      // A transport that was stopped is drained: there is nothing it could still send. It does nothing
      // and reports nothing any more.
      await a.transport.drained();
      const before = a.events.length;
      a.transport.openLink(b.name, true);
      a.transport.connectNode(0, { id: 'ab'.repeat(32), url: 'ws://127.0.0.1:1' });
      a.transport.sendReliable(b.name, numbered(0, 10));
      await pause(QUIET_MS);
      assert.deepEqual(a.transport.links(), { open: 0, opening: 0 });
      assert.equal(a.events.length, before);
    } finally {
      await net.close();
    }
  });

  test('a node that cannot be connected to is reported as a connection that ended, once, and never thrown', async () => {
    const net = new Net();
    const a = net.add('a');
    try {
      // Nothing listens on port 1 of this machine; the second is no address at all.
      a.transport.connectNode(0, { id: 'ab'.repeat(32), url: 'ws://127.0.0.1:1' });
      a.transport.connectNode(3, { id: 'cd'.repeat(32), url: 'this is no address' });
      a.transport.connectNode(4, { id: 'cd'.repeat(32), url: 'http://127.0.0.1:1' });
      await until('all three were reported', () => a.of('nodeDisconnected').length === 3);
      a.transport.sendNode(numbered(0, 10));
      a.transport.sendNode(numbered(0, 10), 3);
      a.transport.disconnectNode(0);
      a.transport.disconnectNode(9);
      await pause(QUIET_MS);
      assert.deepEqual(a.of('nodeDisconnected').map(([, node]) => node).sort(), [0, 3, 4]);
      assert.equal(a.of('nodeConnected').length, 0);
      // A transport that is told its nodes looks for none, and cannot notice that its process ends.
      for (const kind of ['nodeFound', 'nodeNotFound', 'nodeConnecting', 'leaving']) assert.equal(a.of(kind).length, 0);
      // A connection that was replaced before it ended is closed without a report.
      a.transport.connectNode(5, { id: 'ab'.repeat(32), url: 'ws://127.0.0.1:1' });
      a.transport.connectNode(5, { id: 'ab'.repeat(32), url: 'ws://127.0.0.1:1' });
      await until('the one that replaced it was reported', () => a.of('nodeDisconnected').length === 4);
      await pause(QUIET_MS);
      assert.equal(a.of('nodeDisconnected').length, 4);
    } finally {
      await net.close();
    }
  });

  test('a node that takes the connection and never opens the WebSocket is given up after a while, and reported once', async (t) => {
    const net = new Net();
    const a = net.add('a');
    const taken = [];
    const server = createServer((socket) => void taken.push(socket.on('error', () => {})));
    await new Promise((resolve) => server.listen(0, BIND, resolve));
    try {
      const address = { id: 'ab'.repeat(32), url: `ws://${BIND}:${server.address().port}` };
      assert.equal(a.transport.nodeConnection(0), undefined);
      t.mock.timers.enable({ apis: ['setTimeout'] });
      a.transport.connectNode(0, address);
      assert.equal(a.transport.nodeConnection(0), 'connecting');
      t.mock.timers.tick(OPEN_WAIT_MS - 1);
      assert.deepEqual(a.of('nodeDisconnected'), []);
      // One that replaces it has all of the time again.
      a.transport.connectNode(0, address);
      t.mock.timers.tick(OPEN_WAIT_MS - 1);
      assert.deepEqual(a.of('nodeDisconnected'), []);
      t.mock.timers.tick(1);
      assert.deepEqual(a.of('nodeDisconnected'), [['nodeDisconnected', 0]]);
      assert.equal(a.transport.nodeConnection(0), undefined);
      t.mock.timers.reset();
      await pause(QUIET_MS);
      assert.equal(a.of('nodeDisconnected').length, 1);
    } finally {
      t.mock.timers.reset();
      for (const socket of taken) socket.destroy();
      server.close();
      await net.close();
    }
  });

  test('only an address of one of this machine\'s interfaces is bound, and a refusal leaves no socket', async () => {
    assert.deepEqual(udpSockets(process.pid), [], 'no transport is in use when this case begins');
    for (const bind of ['0.0.0.0', '::', '', '0:0:0:0:0:0:0:0', '::0', 'localhost', '*', '127.0.0.2', '192.0.2.7', '2001:db8::7', '127.0.0.1:47870', undefined, null, 7]) {
      assert.throws(() => createNodeTransport({ bind }), Error, `'${bind}' is refused`);
      assert.throws(() => createNodeTransport({ bind, port: PORTS.pinned }), Error, `'${bind}' is refused with a port`);
    }
    for (const port of [0, -1, 65536, 1.5, '47872', NaN]) {
      assert.throws(() => createNodeTransport({ bind: BIND, port }), /UDP port/, `port ${port} is refused`);
    }
    assert.deepEqual(udpSockets(process.pid), [], 'no socket exists after the refusals');

    // A port that something else holds: refused, and nothing is bound elsewhere instead.
    const other = createSocket('udp4');
    await new Promise((resolve) => other.bind(PORTS.taken, BIND, resolve));
    try {
      assert.throws(() => createNodeTransport({ bind: BIND, port: PORTS.taken }), /no UDP socket could be bound at 127\.0\.0\.1 port 47871/);
      assert.deepEqual(udpSockets(process.pid), [`${BIND}:${PORTS.taken}`], 'only the socket that held the port is there');
    } finally {
      await new Promise((resolve) => other.close(resolve));
    }

    // A transport holds its one socket from the moment it is made, where it was told to, and two
    // transports of a process never share one.
    const pinned = createNodeTransport({ bind: BIND, port: PORTS.pinned });
    const chosen = createNodeTransport({ bind: BIND });
    try {
      assert.deepEqual(pinned.bound, { address: BIND, port: PORTS.pinned });
      assert.equal(chosen.bound.address, BIND);
      assert.ok(chosen.bound.port >= 49152 && chosen.bound.port <= 65535 && chosen.bound.port !== PORTS.pinned);
      assert.deepEqual(udpSockets(process.pid).sort(), [`${BIND}:${PORTS.pinned}`, `${BIND}:${chosen.bound.port}`].sort());
      assert.throws(() => createNodeTransport({ bind: BIND, port: PORTS.pinned }), /held by another transport/);
      assert.throws(() => createNodeTransport({ bind: BIND, port: chosen.bound.port }), /held by another transport/);
      assert.equal(udpSockets(process.pid).length, 2);
    } finally {
      await Promise.all([pinned.close(), chosen.close()]);
    }
    assert.deepEqual(udpSockets(process.pid), [], 'a closed transport leaves no socket');

    // The port is free again, and the library can be used again after it was freed. `stop` alone gives
    // the socket up: `close` only waits for that and frees the library.
    const again = createNodeTransport({ bind: BIND, port: PORTS.pinned });
    assert.deepEqual(udpSockets(process.pid), [`${BIND}:${PORTS.pinned}`]);
    again.stop();
    await until('the stopped transport gave its socket up', () => udpSockets(process.pid).length === 0);
    again.stop();
    await again.close();
    await again.close();
    assert.deepEqual(udpSockets(process.pid), []);
  });

  test('a process with one transport has exactly one UDP socket, on the bind address, and exits by itself after close()', async () => {
    const name = 'c'.repeat(64);
    // The same file again, as a process that holds one transport: see `child` below. It is started
    // before this process has a transport, because a process inherits the sockets its parent had open
    // when it was started, and the library's are among them: they would be counted as the child's.
    const environment = { ...process.env, MV_TRANSPORT_TEST_CHILD: '1' };
    // Without this the child would take itself for a test file that a test runner started.
    delete environment.NODE_TEST_CONTEXT;
    const process_ = fork(new URL(import.meta.url).pathname, [], { env: environment, stdio: ['ignore', 'inherit', 'inherit', 'ipc'] });
    const net = new Net();
    const one = net.add('1');
    const two = net.add('2');
    const told = [];
    let exited;
    process_.on('message', (message) => {
      if (message.kind === 'signal') net.peers.get(message.to)?.transport.signal(name, Uint8Array.from(message.bytes));
      else told.push(message);
    });
    process_.on('exit', (code, signal) => {
      exited = { code, signal, at: Date.now() };
    });
    const said = (kind) => told.filter((message) => message.kind === kind);
    try {
      // What the two transports here signal for the child goes to it, and nowhere else.
      net.carry = ({ from, to, bytes }) => {
        if (to === name && process_.connected) process_.send({ kind: 'signal', from, bytes: [...bytes] });
      };
      const bound = (await until('the child made its transport', () => said('bound')[0])).bound;
      assert.deepEqual(bound, { address: BIND, port: PORTS.child });
      assert.deepEqual(udpSockets(process_.pid), [`${BIND}:${PORTS.child}`], 'one socket before any link');

      process_.send({ kind: 'open', peer: one.name, initiator: true });
      one.transport.openLink(name, false);
      process_.send({ kind: 'open', peer: two.name, initiator: false });
      two.transport.openLink(name, true);
      await until('both links of the child are open at both ends', () => said('opened').length === 2 && one.of('linkOpened').length === 1 && two.of('linkOpened').length === 1);
      assert.deepEqual(udpSockets(process_.pid), [`${BIND}:${PORTS.child}`], 'one socket for two links');
      const tcp = execFileSync('ss', ['-H', '-ltnp'], { encoding: 'utf8' }).split('\n').filter((line) => line.includes(`pid=${process_.pid},`));
      assert.deepEqual(tcp, [], 'the transport listens on no TCP port');

      process_.send({ kind: 'close' });
      const closed = await until('the child closed its transport', () => said('closed')[0]);
      const closedAt = Date.now();
      await until('the child exited', () => exited);
      assert.deepEqual({ code: exited.code, signal: exited.signal }, { code: 0, signal: null });
      const took = exited.at - closedAt;
      assert.ok(took < EXIT_MS, `the process exited ${took} ms after close() was done`);
      await until('both links closed at this end', () => one.of('linkClosed').length === 1 && two.of('linkClosed').length === 1);
      console.log(`# close() took ${closed.ms} ms in the child, and the process exited ${took} ms after it`);
    } finally {
      if (!exited) process_.kill('SIGKILL');
      await net.close();
    }
  });
}

/**
 * The child of the last case: one transport, driven over the channel to the test. It ends by closing
 * the transport and hanging the channel up, and by nothing else: no `process.exit`, no signal.
 */
async function child() {
  const transport = createNodeTransport({ bind: BIND, port: PORTS.child });
  const nothing = () => {};
  transport.start(
    {
      nodeFound: nothing,
      nodeNotFound: nothing,
      nodeConnecting: nothing,
      nodeConnected: nothing,
      nodeFrame: nothing,
      nodeDisconnected: nothing,
      leaving: nothing,
      linkOpened: (peer) => process.send({ kind: 'opened', peer }),
      linkClosed: nothing,
      linkSignal: (peer, payload) => process.send({ kind: 'signal', to: peer, bytes: [...payload] }),
      linkReliable: nothing,
      linkDatagram: nothing,
      linkBlob: nothing,
      linkBlobQueued: nothing,
    },
    { blobLowMark: BLOB_LOW_MARK },
  );
  // A node connection that never comes about is part of what must not keep the process.
  transport.connectNode(0, { id: 'ab'.repeat(32), url: 'ws://127.0.0.1:1' });
  process.on('message', async (message) => {
    if (message.kind === 'open') transport.openLink(message.peer, message.initiator);
    else if (message.kind === 'signal') transport.signal(message.from, Uint8Array.from(message.bytes));
    else if (message.kind === 'close') {
      const started = Date.now();
      await transport.close();
      process.send({ kind: 'closed', ms: Date.now() - started }, () => process.disconnect());
    }
  });
  process.send({ kind: 'bound', bound: transport.bound });
}
