// A host's transport (./node.ts) against the Rust side: a private node (mv-node) and four bots (mv-bot,
// whose links are crates/rtc) on 127.0.0.1, with the client state machine, as WebAssembly, driving the
// transport the way the network system does. It shows the node connection carrying the sign-in, a link
// opening in each direction (the transport offers to two bots and answers the other two), poses arriving
// over every link, the bots taking the transport's side for a peer, and their leaving being seen.
//
// It needs what the page's tests need, built: the node, the bot and the state machine.
//
//   cargo build --release -p mv-node -p mv-bot && scripts/build-wasm.sh
//   node --test 'engine/transport/*.test.mjs'
//
// MV_NODE and MV_BOT name the two programs; without them they are looked for in `release` and then
// `debug` under CARGO_TARGET_DIR, or else under `target` of the repository.

import '../tests/resolve-ts.mjs';

import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { createInterface } from 'node:readline';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const { createNodeTransport } = await import('./node.ts');
const { default: init, WebClient } = await import('../wasm/mv_client_web.js');

/** Longer than anything here should take, so that a loaded machine fails nothing and a hang still ends. */
const PATIENCE_MS = 60_000;
/** How many bots there are. The transport offers to half of them and answers the others. */
const BOTS = 4;
/** What decides the bots' identities. */
const BOT_SEED = 7;
/** How long the bots stay, in seconds. They leave by themselves, and say then whether everyone had joined. */
const BOT_SECONDS = 6;
/** How often the driver gives the state machine its pose, as a host does, in milliseconds. */
const POSE_MS = 100;
/**
 * How long the faster link of each direction may take to open, in milliseconds. A link opens in well
 * under a tenth of this; a link whose DTLS handshake has to be said twice takes a full second (see
 * `asOfferToAnswerSecond` in ./node.ts), and that is what this is here to catch.
 */
const OPEN_MS = 800;
const NODE_ID = 'ab'.repeat(32);

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Waits until `done` returns something truthy and returns it, or fails with `what` and what `describe` says. */
async function until(what, done, describe = () => '') {
  const started = Date.now();
  for (;;) {
    const result = done();
    if (result) return result;
    assert.ok(Date.now() - started < PATIENCE_MS, `gave up waiting until ${what} ${describe()}`);
    await pause(5);
  }
}

/** Where a built program is, or a failure that says how to build it. */
function program(name, given) {
  const root = fileURLToPath(new URL('../..', import.meta.url));
  const target = process.env.CARGO_TARGET_DIR ?? `${root}target`;
  const found = given ? [given] : [`${target}/release/${name}`, `${target}/debug/${name}`];
  const path = found.find((candidate) => existsSync(candidate));
  assert.ok(path, `${name} was not found at ${found.join(' or ')}: run cargo build --release -p mv-node -p mv-bot, or set MV_NODE and MV_BOT`);
  return path;
}

/** A TCP port of 127.0.0.1 nothing listens on, for the private node. */
function freePort() {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

/**
 * The smallest thing that drives a transport with the client state machine: every report of the
 * transport goes into the state machine, and every output of the state machine that asks for I/O goes
 * to the transport, as `Network` does it. What the state machine tells of is kept in `told`.
 */
function drive(client, transport) {
  const told = [];
  /** When each link was asked for and whether this side offered, and how long it took to open. */
  const links = new Map();
  let timer;
  let timerAt;
  let stopped = false;
  const now = () => Date.now();

  function pump() {
    if (stopped) return;
    for (;;) {
      for (let output = client.poll(); output; output = client.poll()) {
        const { kind, peer } = output;
        if (kind === 'send-node') transport.sendNode(output.bytes, output.node);
        else if (kind === 'disconnect-node') transport.disconnectNode(output.node);
        else if (kind === 'open-link') {
          links.set(peer, { askedAt: now(), initiator: output.initiator });
          transport.openLink(peer, output.initiator);
        } else if (kind === 'close-link') transport.closeLink(peer);
        else if (kind === 'signal') transport.signal(peer, output.bytes);
        else if (kind === 'send-reliable') transport.sendReliable(peer, output.bytes);
        else if (kind === 'send-datagram') transport.sendDatagram(peer, output.bytes);
        else if (kind === 'send-blob') transport.sendBlob(peer, output.bytes);
        else told.push({ kind, peer, text: output.text });
        output.free();
      }
      const queues = transport.takeBlobQueues();
      if (!queues) break;
      for (const [peer, queued] of queues) client.link_blob_queued(peer, queued, now());
    }
    const deadline = client.next_deadline();
    if (deadline === timerAt) return;
    clearTimeout(timer);
    timerAt = deadline;
    if (deadline !== undefined) {
      timer = setTimeout(() => {
        timerAt = undefined;
        client.tick(now());
        pump();
      }, Math.max(0, deadline - now()));
    }
  }

  /** What the transport reported, each as `[name, ...arguments]` without the bytes. */
  const reported = [];
  const into = (name, feed) => (...parts) => {
    reported.push([name, ...parts.filter((part) => !(part instanceof Uint8Array))]);
    if (stopped) return;
    feed(...parts);
    pump();
  };
  transport.start(
    {
      nodeFound: into('nodeFound', () => {}),
      nodeNotFound: into('nodeNotFound', () => {}),
      nodeConnecting: into('nodeConnecting', () => {}),
      leaving: into('leaving', () => {}),
      nodeConnected: into('nodeConnected', (id, node = 0) => client.node_connected(node, id, now())),
      nodeFrame: into('nodeFrame', (bytes, node = 0) => client.node_frame(node, bytes, now())),
      nodeDisconnected: into('nodeDisconnected', (node = 0) => client.node_disconnected(node, now())),
      linkOpened: into('linkOpened', (peer) => {
        const link = links.get(peer);
        link.openedIn = now() - link.askedAt;
        client.link_opened(peer, now());
      }),
      linkClosed: into('linkClosed', (peer) => client.link_closed(peer, now())),
      linkSignal: into('linkSignal', (peer, payload) => client.link_signal(peer, payload, now())),
      linkReliable: into('linkReliable', (peer, bytes) => client.link_reliable(peer, bytes, now())),
      linkDatagram: into('linkDatagram', (peer, bytes) => client.link_datagram(peer, bytes, now())),
      linkBlob: into('linkBlob', (peer, bytes) => client.link_blob(peer, bytes, now())),
      linkBlobQueued: into('linkBlobQueued', (peer, queued) => client.link_blob_queued(peer, queued, now())),
    },
    { blobLowMark: WebClient.blob_low_mark() },
  );

  // It stands in the middle of the bots: position, then the head 1.6 m above it, and no hands.
  const pose = new Float32Array(29);
  pose.set([32, 0, 32], 0);
  pose.set([32, 1.6, 32], 6);
  pose[12] = pose[20] = pose[28] = 1;
  const poser = setInterval(() => {
    client.set_pose(pose, now());
    pump();
  }, POSE_MS);

  return {
    told,
    links,
    reported,
    of: (kind) => told.filter((one) => one.kind === kind),
    /** Says goodbye and carries it out; the state machine is not run after this. */
    leave() {
      clearInterval(poser);
      client.leave(now());
      pump();
      stopped = true;
      clearTimeout(timer);
    },
  };
}

test('a transport in Node signs in to a node, links with bots in both directions, hears their poses and sees them leave', async () => {
  const nodeProgram = program('mv-node', process.env.MV_NODE);
  const botProgram = program('mv-bot', process.env.MV_BOT);
  await init({ module_or_path: readFileSync(new URL('../wasm/mv_client_web_bg.wasm', import.meta.url)) });

  // The bots' keys, worked out from the key files `mv-bot key` prints for them.
  const botKeys = [];
  for (let index = 0; index < BOTS; index += 1) {
    const file = execFileSync(botProgram, ['key', '--seed', String(BOT_SEED), '--index', String(index)], { encoding: 'utf8' });
    const seed = (name) => Uint8Array.from(file.match(new RegExp(`^${name} ([0-9a-f]{64})$`, 'm'))[1].match(/../g), (byte) => parseInt(byte, 16));
    const bot = new WebClient(seed('root'), seed('device'), Date.now());
    botKeys.push(bot.key);
    bot.free();
  }
  botKeys.sort();
  // The side with the smaller key offers. A key between the bots' keys offers to half of them.
  const random = () => crypto.getRandomValues(new Uint8Array(32));
  const root = random();
  let client;
  for (;;) {
    client = new WebClient(root, random(), Date.now());
    if (client.key > botKeys[BOTS / 2 - 1] && client.key < botKeys[BOTS / 2]) break;
    client.free();
  }
  const offeredTo = botKeys.slice(BOTS / 2);
  const answered = botKeys.slice(0, BOTS / 2);

  const port = await freePort();
  const node = spawn(nodeProgram, ['--bind', `127.0.0.1:${port}`, '--id', NODE_ID, '--stats', '0'], { stdio: ['ignore', 'pipe', 'inherit'] });
  let bots;
  let botsExit;
  const transport = createNodeTransport({ bind: '127.0.0.1' });
  try {
    await new Promise((resolve, reject) => {
      createInterface({ input: node.stdout }).on('line', (line) => line.includes('listening') && resolve());
      node.on('exit', (code) => reject(new Error(`the node exited with ${code} before it listened`)));
    });
    const address = { id: NODE_ID, url: `ws://127.0.0.1:${port}` };
    client.set_world([NODE_ID], Date.now());
    const driver = drive(client, transport);
    const state = () => `(told: ${JSON.stringify(driver.told.map((one) => one.kind))}; links ${JSON.stringify(transport.links())})`;

    // The node connection: connected under the number asked for, and the sign-in goes over it both ways.
    transport.connectNode(0, address);
    await until('the node took the sign-in', () => driver.of('node-ready').length === 1, state);
    assert.deepEqual(driver.reported.filter(([name]) => name === 'nodeConnected'), [['nodeConnected', NODE_ID, 0]]);
    assert.ok(driver.reported.some(([name, node]) => name === 'nodeFrame' && node === 0));

    // The bots stand around the transport's figure and stay for a while.
    const botArguments = ['--node', `${NODE_ID}@${address.url}`, '--count', String(BOTS), '--seed', String(BOT_SEED), '--area', '10', '--center', '32,32'];
    botArguments.push('--speed', '0', '--stats', '0', '--seconds', String(BOT_SECONDS), '--expect-joined', String(BOTS));
    let botWords = '';
    bots = spawn(botProgram, botArguments, { stdio: ['ignore', 'ignore', 'pipe'] });
    bots.stderr.on('data', (chunk) => (botWords += chunk));
    bots.on('exit', (code, signal) => (botsExit = { code, signal }));

    // Every link opens, in the direction the keys decide, and each bot proves over it whom it acts for.
    await until('every bot has joined', () => driver.of('peer-joined').length === BOTS, state);
    assert.deepEqual(driver.of('peer-joined').map((one) => one.peer).sort(), botKeys);
    assert.deepEqual(transport.links(), { open: BOTS, opening: 0 });
    for (const key of offeredTo) assert.equal(driver.links.get(key).initiator, true);
    for (const key of answered) assert.equal(driver.links.get(key).initiator, false);
    const times = (keys) => keys.map((key) => driver.links.get(key).openedIn).sort((one, other) => one - other);
    console.log(`# a link to a bot opened in ${times(offeredTo).join(' and ')} ms where the transport offered, and in ${times(answered).join(' and ')} ms where it answered`);
    assert.ok(times(offeredTo)[0] < OPEN_MS, `the faster link the transport offered took ${times(offeredTo)[0]} ms to open`);
    assert.ok(times(answered)[0] < OPEN_MS, `the faster link the transport answered took ${times(answered)[0]} ms to open`);

    // Poses arrive over every link, and go on arriving.
    const poses = (key) => driver.told.filter((one) => one.kind === 'peer-pose' && one.peer === key).length;
    await until('ten poses arrived from every bot', () => botKeys.every((key) => poses(key) >= 10), state);

    // The bots leave by themselves. Each exits content only if it had the transport's side and every
    // other bot joined, which it has only if what the transport sent it over the reliable channel arrived.
    await until('the bots have exited', () => botsExit, state);
    assert.deepEqual(botsExit, { code: 0, signal: null }, `the bots say: ${botWords}`);
    await until('every bot was seen to leave and no link is left', () => driver.of('peer-left').length === BOTS && transport.links().open + transport.links().opening === 0, state);
    assert.equal(driver.of('node-lost').length, 0);

    // The goodbye: the state machine says it to the node and has the connection closed, which is
    // reported once. From here on the state machine is not run, and the reports are only counted.
    driver.leave();
    await transport.drained();
    const ends = () => driver.reported.filter(([name]) => name === 'nodeDisconnected');
    const connects = () => driver.reported.filter(([name]) => name === 'nodeConnected');
    await until('the connection the goodbye closed was reported', () => ends().length === 1);
    assert.deepEqual(ends(), [['nodeDisconnected', 0]]);

    // The node connection once more: a connection that is replaced ends without a report, one that
    // is closed reports it once, and so does one the node ends.
    transport.connectNode(0, address);
    await until('the node is connected to again', () => connects().length === 2);
    transport.connectNode(0, address);
    await until('the connection that replaced it is open', () => connects().length === 3);
    transport.connectNode(1, address);
    await until('a second connection is open beside it', () => connects().length === 4);
    assert.deepEqual(connects().slice(1), [['nodeConnected', NODE_ID, 0], ['nodeConnected', NODE_ID, 0], ['nodeConnected', NODE_ID, 1]]);
    assert.equal(ends().length, 1, 'the replaced connection ended without a report');
    transport.disconnectNode(1);
    await until('the closed connection was reported', () => ends().length === 2);
    assert.deepEqual(ends().at(-1), ['nodeDisconnected', 1]);
    // The node ends a connection that says what it cannot read.
    transport.sendNode(new Uint8Array([0xff, 0xff, 0xff, 0xff]), 0);
    await until('the node closed the other connection', () => ends().length === 3);
    assert.deepEqual(ends().at(-1), ['nodeDisconnected', 0]);
    await pause(200);
    assert.equal(ends().length, 3);
  } finally {
    await transport.close();
    client.free();
    if (bots && !botsExit) bots.kill('SIGKILL');
    node.kill('SIGTERM');
  }
});
