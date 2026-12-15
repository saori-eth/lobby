// What a block's program is carried by, with as little faked as a test without a page can do. Run it
// with `node --test engine/systems/programs/link.test.mjs`.
//
// Both ends here are the network system (../Network.ts) with the real client state machine (../../wasm),
// signed in to a real private `mv-node` on a loopback port of the test's own (../../tests/node.mjs).
// Only the links are faked (`FakeTransport` of ../../tests/fakes.mjs), so what crosses between a host
// and its visitor is everything a real link carries. Two things are pinned:
//
//   * `sendProgram` and `peerProgram` of the network, for a visitor and for a host alike: what each
//     answer means, that the bytes arrive as they were sent and in order, and what is counted.
//   * the whole way of one message, with nothing of the program's side faked but the page: the
//     visitor's end (./visitor.ts) on the visitor's network, and on the host's the real host's side
//     (../HostPrograms.ts) with the real host half, a child process behind its gate. A copy is
//     welcomed, its send reaches the half, the half's event and patch come back, and the half is told
//     where the visitor stands, which the host hears at the pace the state machine sends a host poses.
//
// It fails where the node is not built; only MV_NO_NODE=1 skips it. The second test also needs a
// system that shows a process's memory under /proc, as every host half does.

import '../../tests/resolve-ts.mjs';

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { FakeFolder, FakeHub, FakeTransport } from '../../tests/fakes.mjs';
import { NO_NODE, startNode } from '../../tests/node.mjs';

const { World } = await import('../../core/World.ts');
const { Network } = await import('../Network.ts');
const { createHostWorld } = await import('../../createHostWorld.ts');
const { createBlockFormat } = await import('../../host/block.ts');
const { HostProgram } = await import('../../sandbox/hostside/HostProgram.ts');
const clientModule = await import('../../wasm/mv_client_web.js');
const frames = await import('./frames.ts');
const { VisitorChannel } = await import('./visitor.ts');

/** The bytes of the client state machine's module, as a host hands them over. */
const WASM = new Uint8Array(readFileSync(new URL('../../wasm/mv_client_web_bg.wasm', import.meta.url)));
clientModule.initSync({ module: WASM });

/** The box the test's host claims, its cap, and a place inside the box and one far outside it. */
const BOX = [25, 25, 10, 10, 5];
const CAP = 4;
const INSIDE = [28, 31];
const OUTSIDE = [200, 200];
const FORMAT = createBlockFormat(clientModule.packProgram);

/** The program of the second test. Its host half counts, answers, and keeps in the state who it sees and where. */
const PROGRAM = `
import { world, app } from 'mv';
let told = '';
export function init() {
  if (!world.isHost) return;
  app.state.count = 0;
  app.on('add', (data, from) => {
    app.state.count += 1;
    app.send('added', { count: app.state.count, from, data });
  });
}
export function frame(f) {
  if (!world.isHost) return;
  const seen = f.others.map((p) => [p.id, p.position.map((v) => Math.round(v))]);
  const now = JSON.stringify(seen);
  if (now === told) return;
  told = now;
  app.state.seen = seen;
}
`;

const seed = (byte) => new Uint8Array(32).fill(byte);
const seeds = (n) => ({ rootSeed: seed(2 * n + 1), deviceSeed: seed(2 * n + 2) });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(what, test, ms = 20_000) {
  const end = Date.now() + ms;
  while (!test()) {
    if (Date.now() > end) throw new Error(`gave up waiting until ${what}`);
    await sleep(5);
  }
}

function poseAt([x, z]) {
  const pose = new Float32Array(29);
  pose.set([x, 0, z]);
  pose.set([x, 1.6, z], 6);
  pose[12] = 1;
  return pose;
}

/** Every payload `network` hears from now on, as `[peer, bytes]`. */
function heardBy(network) {
  const heard = [];
  network.on('peerProgram', (peer, bytes) => heard.push([peer, Array.from(bytes)]));
  return heard;
}

/** A visitor's world: the network alone, client number `n` of the test, standing at `at`. */
async function visitor(t, { hub, node, n, at }) {
  const world = new World();
  const network = world.register('network', Network);
  await world.init({ transport: new FakeTransport(hub), wasm: WASM, identity: seeds(n), nodes: [node.address], reconnect: { minMs: 20, maxMs: 80 } });
  const standing = setInterval(() => network.setPose(poseAt(at)), 25);
  t.after(() => {
    clearInterval(standing);
    world.destroy();
  });
  return network;
}

/** A host world serving a folder with the test's program, with a real host half if `half`. */
async function host(t, { hub, node, half }) {
  const world = createHostWorld();
  const folder = new FakeFolder();
  folder.write('block.json', JSON.stringify({ size: [BOX[2], BOX[4], BOX[3]], main: 'main.js' }));
  folder.write('main.js', PROGRAM);
  await world.init({
    transport: new FakeTransport(hub),
    wasm: WASM,
    identity: seeds(0),
    client: 'host',
    nodes: [node.address],
    reconnect: { minMs: 20, maxMs: 80 },
    tickMs: 25,
    hosting: { box: BOX, maxVisitors: CAP, at: [30, 30], folder, format: FORMAT, pollMs: 20 },
    ...(half ? { hostPrograms: { start: (program, on) => new HostProgram(program, on, {}) } } : {}),
  });
  let ended = false;
  t.after(async () => {
    if (ended) return;
    ended = true;
    world.destroy();
    await world.hosting.left();
  });
  return world;
}

test('a payload crosses between a visitor and its host, both ways, as it was sent; every other answer is given for its reason and counted', { skip: NO_NODE }, async (t) => {
  const node = await startNode(t);
  const hub = new FakeHub();
  const served = await host(t, { hub, node, half: false });
  await until('the folder is in force', () => served.network.ownScene() !== undefined);
  const guest = await visitor(t, { hub, node, n: 1, at: INSIDE });
  const stranger = await visitor(t, { hub, node, n: 2, at: OUTSIDE });
  const [atHost, atGuest] = [heardBy(served.network), heardBy(guest)];
  const hostKey = served.network.key;
  assert.deepEqual(guest.programCounters(), { sent: 0, bytesSent: 0, refused: 0, received: 0, bytesReceived: 0 });

  // No visit, no link: nothing is taken, for a peer that is known or one that is not.
  await until('the stranger knows the block', () => stranger.stats().node === 'signed in');
  assert.equal(stranger.sendProgram(hostKey, Uint8Array.of(200, 1)), 'not-linked');
  assert.equal(stranger.sendProgram('ab'.repeat(32), Uint8Array.of(200, 1)), 'not-linked');
  assert.deepEqual(stranger.programCounters(), { sent: 0, bytesSent: 0, refused: 2, received: 0, bytesReceived: 0 });

  await until('the visit stands and the link is joined', () => guest.visits().get(hostKey) === 'visiting' && served.network.visitors().includes(guest.key) && served.network.stats().links === 1 && guest.stats().links === 1);
  // Bytes that are no frame of a program: the network reads none of them. (The host's side of the program drops them, which is its business.)
  const up = Uint8Array.from({ length: 300 }, (_, at) => 200 + (at % 56));
  await until('the visitor\'s payload is taken', () => guest.sendProgram(hostKey, up) === 'queued', 5_000);
  await until('the host hears it', () => atHost.length === 1);
  assert.deepEqual(atHost[0], [guest.key, Array.from(up)]);
  const refusedSoFar = guest.programCounters().refused;
  assert.deepEqual(guest.programCounters(), { sent: 1, bytesSent: 300, refused: refusedSoFar, received: 0, bytesReceived: 0 });
  assert.deepEqual(served.network.programCounters(), { sent: 0, bytesSent: 0, refused: 0, received: 1, bytesReceived: 300 });

  // The other way, and the longest payload there is.
  const down = Uint8Array.from({ length: frames.MAX_PAYLOAD_BYTES }, (_, at) => at % 251);
  assert.equal(served.network.sendProgram(guest.key, down), 'queued');
  await until('the visitor hears it', () => atGuest.length === 1);
  assert.deepEqual(atGuest[0], [hostKey, Array.from(down)]);
  assert.deepEqual(served.network.programCounters(), { sent: 1, bytesSent: frames.MAX_PAYLOAD_BYTES, refused: 0, received: 1, bytesReceived: 300 });
  assert.equal(guest.programCounters().received, 1);
  assert.equal(guest.programCounters().bytesReceived, frames.MAX_PAYLOAD_BYTES);

  // One byte more is too long, and a peer that is no visitor of the block is not linked.
  assert.equal(served.network.sendProgram(guest.key, new Uint8Array(frames.MAX_PAYLOAD_BYTES + 1)), 'too-long');
  assert.equal(served.network.sendProgram(stranger.key, Uint8Array.of(1)), 'not-linked');
  assert.equal(served.network.programCounters().refused, 2);

  // More in one go than may wait: the first are taken, the rest are answered `full`, and what was taken arrives, in order, and nothing else.
  const answers = [];
  for (let n = 0; n < 200; n += 1) answers.push(guest.sendProgram(hostKey, Uint8Array.of(201, n)));
  const taken = answers.filter((answer) => answer === 'queued').length;
  assert.ok(taken >= 30 && taken < 200, `${taken} of 200 in one go were taken`);
  assert.deepEqual(answers.slice(0, taken).every((answer) => answer === 'queued') && answers.slice(taken).every((answer) => answer === 'full'), true, `the answers were ${[...new Set(answers)].join(', ')}, and not first all taken and then all full`);
  await until('what was taken arrives', () => atHost.length === 1 + taken, 30_000);
  await sleep(300);
  assert.deepEqual(atHost.slice(1).map(([peer, bytes]) => [peer === guest.key, ...bytes]), Array.from({ length: taken }, (_, n) => [true, 201, n]));
  assert.equal(served.network.programCounters().received, 1 + taken);
  // The link is still there: a visitor that was told `full` and stopped has done nothing wrong.
  assert.equal(guest.stats().links, 1);
  t.diagnostic(`${taken} of 200 payloads in one go were taken, the rest answered full`);

  // After the goodbye nothing is taken.
  await guest.leave();
  assert.equal(guest.sendProgram(hostKey, Uint8Array.of(1)), 'not-linked');
});

test('one copy and the real host half, through two real networks: welcomed, heard with its number, answered, patched, and seen where it stands', { skip: NO_NODE }, async (t) => {
  const node = await startNode(t);
  const hub = new FakeHub();
  const served = await host(t, { hub, node, half: true });
  await until('the folder is in force', () => served.network.ownScene() !== undefined);
  const guest = await visitor(t, { hub, node, n: 1, at: INSIDE });
  const hostKey = served.network.key;

  // What a page's Programs system does with a channel, without a page: open it while the visit stands and the scene is the copy's.
  const down = [];
  const state = {};
  const channel = new VisitorChannel(Uint8Array.from(served.network.ownScene().match(/../g), (pair) => parseInt(pair, 16)), {
    send: (bytes) => guest.sendProgram(hostKey, bytes),
    down: (message) => {
      down.push(message);
      if (message.t === 'welcome') Object.assign(state, JSON.parse(message.state));
      if (message.t === 'patch') {
        const patch = JSON.parse(message.state);
        Object.assign(state, patch.set);
        for (const key of patch.del) delete state[key];
      }
    },
    report: (text) => t.diagnostic(`the channel reported: ${text}`),
  }, performance.now());
  guest.on('peerProgram', (peer, bytes) => peer === hostKey && channel.receive(bytes, performance.now()));
  guest.on('peerJoined', (peer) => peer === hostKey && channel.linkUp(performance.now()));
  guest.on('peerLeft', (peer) => peer === hostKey && channel.linkLost(performance.now()));
  const ticking = setInterval(() => {
    channel.setOpen(guest.visits().get(hostKey) === 'visiting', performance.now());
    channel.tick(performance.now());
  }, 16);
  t.after(() => clearInterval(ticking));

  await until('the copy is welcomed', () => channel.info().state === 'welcomed', 30_000);
  assert.equal(down[0].t, 'welcome');
  assert.deepEqual([down[0].me, down[0].epoch, JSON.parse(down[0].state).count], [1, 1, 0]);
  await until('the roster names the visitor by its key', () => channel.numbers().get(guest.key) === 1);

  // Up: the half hears it with the number of the visit. Down: its event, and the patch of what it wrote.
  channel.sends([{ name: 'add', json: '{"n":5}', to: 0, epoch: 1 }], performance.now());
  await until('the event and the patch', () => down.some((message) => message.t === 'event') && state.count === 1);
  const event = down.find((message) => message.t === 'event');
  assert.deepEqual([event.name, event.from, JSON.parse(event.json)], ['added', 0, { count: 1, from: 1, data: { n: 5 } }]);

  // The host hears where its visitor stands, with nothing asked of the visitor's page: the half is told, in the block's frame.
  await until('the half has seen the visitor', () => Array.isArray(state.seen) && state.seen.length === 1, 10_000);
  assert.deepEqual(state.seen, [[1, [INSIDE[0] - 30, 0, INSIDE[1] - 30]]]);

  const info = channel.info();
  assert.deepEqual(info.dropped, { rate: 0, unreadable: 0, misdirected: 0, session: 0, early: 0, stale: 0, roster: 0, unsent: 0 });
  assert.equal(served.hostPrograms.status().counters.framesRefused, 0);
  assert.equal(guest.programCounters().sent, info.asked + info.up);
  assert.equal(guest.programCounters().received, info.down);
  t.diagnostic(`asked ${info.asked} times, ${info.up} up, ${info.down} down; the visitor's network: ${JSON.stringify(guest.programCounters())}`);
});
