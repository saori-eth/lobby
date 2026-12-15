import '../tests/resolve-ts.mjs';
import assert from 'node:assert/strict';
import { test } from 'node:test';

const { routes } = await import('./routes.ts');
const peer = 'a'.repeat(64);
const end = Uint8Array.of(255);

// The real handshake, scheduler and data paths run in network.test.mjs. Here
// each path can be advanced on its own, even halfway through a handoff.
function setup(t, hideIp = false, overrides = {}, nodeBuffered = () => 0) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 100000 });
  const log = [];
  const record = (name) => (...args) => log.push([name, ...args]);
  let direct;
  const transport = routes({
    relay: { hideIp },
    nodeBuffered,
    start(events) { direct = events; },
    openLink: record('probe'),
    closeLink: record('stop-probe'),
    signal: record('signal'),
    sendReliable: record('control'),
    sendDatagram: record('pose'),
    sendBlob: record('blob'),
    takeBlobQueues() {},
    stop() {},
  }, {
    relay_routes: () => Uint16Array.of(3, 0, 1),
    relay_start(key, node) { log.push(['start', node]); return true; },
    relay_close: record('close'),
    relay_send(key, lane, bytes) { log.push(['send', lane, bytes]); return true; },
    relay_queued: () => 0,
    relay_node: () => 3,
    relay_committing: () => false,
    take_relay_upload: () => [],
    ...overrides,
  }, () => {});
  transport.start({
    linkOpened: record('opened'),
    linkClosed: record('closed'),
    linkReliable: record('received'),
    linkBlob: record('download'),
    linkSignal: record('outgoing'),
  }, { blobLowMark: 65536 });
  t.after(() => transport.stop());
  const relay = (what, bytes = new Uint8Array()) => transport.relayEvent(peer, 'relay-' + what, bytes);
  transport.openLink(peer, true);
  return { transport, direct, log, relay };
}

test('direct wins before the relay deadline and closing cancels all probes', (t) => {
  const { direct, log, transport } = setup(t);
  direct.linkOpened(peer);
  t.mock.timers.tick(60000);
  assert.deepEqual(log, [['probe', peer, true], ['opened', peer]]);
  transport.closeLink(peer);
  t.mock.timers.tick(60000);
  assert.equal(log.length, 3);
});

test('a refused relay rotates among live nodes without leaking candidates in hidden mode', (t) => {
  const { transport, log, relay, direct } = setup(t, true);
  for (let i = 0; i < 3; i++) {
    relay('closed');
    t.mock.timers.tick(2000);
    transport.openLink(peer, true);
    transport.signal(peer, end);
    direct.linkSignal(peer, end);
  }
  assert.deepEqual(log, [['start', 3], ['closed', peer], ['start', 0], ['closed', peer], ['start', 1], ['closed', peer], ['start', 3]]);
});

test('a fresh direct probe can take over only after both ordered streams and the peer ACK', (t) => {
  const { transport, direct, log, relay } = setup(t);
  t.mock.timers.tick(2000);
  relay('open');
  t.mock.timers.tick(13000);
  assert.deepEqual(log.splice(0), [['probe', peer, true], ['start', 3], ['opened', peer], ['probe', peer, true]]);
  direct.linkOpened(peer);
  assert.deepEqual(log.splice(0), [['send', 0, end], ['send', 2, end]]);
  const data = Uint8Array.of(3, 4);
  transport.sendReliable(peer, data);
  transport.sendBlob(peer, data);
  assert.deepEqual(transport.takeBlobQueues(), [[peer, 2]]);
  relay('control', end);
  direct.linkReliable(peer, end); // The other direction finished first.
  relay('blob', data);
  assert.deepEqual(log.splice(0), [['download', peer, data]]);
  relay('blob', end);
  assert.deepEqual(log.splice(0), [['control', peer, end], ['close', peer, Date.now()], ['control', peer, data], ['blob', peer, data]]);
  relay('closed');
  transport.sendDatagram(peer, data);
  assert.deepEqual(log, [['pose', peer, data]]);
});

test('the old route may close ahead of the direct acknowledgement', (t) => {
  const { direct, transport, log, relay } = setup(t);
  direct.linkClosed(peer);
  relay('open');
  t.mock.timers.tick(15000);
  direct.linkOpened(peer);
  relay('blob', end);
  relay('control', end);
  relay('closed');
  log.length = 0;
  transport.sendReliable(peer, Uint8Array.of(9));
  assert.deepEqual(log, []);
  direct.linkReliable(peer, end);
  assert.deepEqual(log.at(-1), ['control', peer, Uint8Array.of(9)]);
});

test('a missing boundary times out and reopens through the client instead of skipping a message', (t) => {
  const { direct, log, relay } = setup(t);
  t.mock.timers.tick(2000);
  relay('open');
  direct.linkOpened(peer);
  relay('control', end);
  t.mock.timers.tick(10000);
  assert.deepEqual(log.at(-1), ['closed', peer]);
});

// A failed fallback must not reset the physical connection at the two-second deadline.
for (const reason of ['missing', 'busy', 'refused']) {
  test('a three-second direct path survives a ' + reason + ' relay', (t) => {
    const { transport, direct, log, relay } = setup(t, false, {
      relay_routes: () => reason === 'missing' ? [] : [0],
      relay_start: () => reason !== 'refused',
    });
    t.mock.timers.tick(2000);
    if (reason === 'busy') relay('closed');
    t.mock.timers.tick(1000);
    direct.linkOpened(peer);
    t.mock.timers.tick(15000);
    assert.equal(transport.peerRoute(peer), 'direct');
    assert.deepEqual(log, [['probe', peer, true], ['opened', peer]]);
  });
}

test('buffered WebSocket and outstanding bytes both count until they drain', (t) => {
  let buffered = 4096;
  let outstanding = 65536;
  const { transport, relay } = setup(t, true, { relay_queued: () => outstanding }, () => buffered);
  relay('open');
  transport.sendBlob(peer, new Uint8Array(65536));
  assert.deepEqual(transport.takeBlobQueues(), [[peer, 69632]]);
  buffered = 0;
  t.mock.timers.tick(25);
  assert.deepEqual(transport.takeBlobQueues(), [[peer, 65536]]);
  outstanding = 0;
  assert.deepEqual(transport.takeBlobQueues(), [[peer, 0]]);
});

test('unsealed bytes follow END on direct while poses switch immediately', (t) => {
  const tail = Uint8Array.of(9);
  const { transport, direct, log, relay } = setup(t, false, {
    take_relay_upload: () => [tail],
    relay_committing: () => true,
  });
  t.mock.timers.tick(2000);
  direct.linkOpened(peer);
  assert.equal(transport.peerRoute(peer), undefined);
  relay('open');
  assert.deepEqual(log.slice(-2), [['send', 0, end], ['send', 2, end]]);
  transport.sendBlob(peer, Uint8Array.of(10));
  transport.sendDatagram(peer, Uint8Array.of(1));
  assert.deepEqual(log.at(-1), ['pose', peer, Uint8Array.of(1)]);
  relay('control', end);
  relay('blob', end);
  direct.linkReliable(peer, end);
  assert.deepEqual(log.slice(-2), [['blob', peer, tail], ['blob', peer, Uint8Array.of(10)]]);
});
