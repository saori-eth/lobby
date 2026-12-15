// A stranger with signalling alone, against the command as it is: the real `mv-host run` with its real
// transport, signed in at a private node on loopback. Whoever a node introduces to a host can signal to
// it as much as it likes, through the node and for nothing, so what such signalling makes the host keep
// has to stay small however much of it comes. Each case floods the host and reads how much memory the
// host's process holds before and after, from the system.
//
// The stranger is a client of the same node whose links are made of nothing: its state machine signs in,
// is introduced to the host and asks for a link, and the test then has it signal whatever it is given. Its
// key is below the host's, which makes it the side that offers: the side whose signals a host takes at
// any time. So that it is, the host is given a key file made here, of seeds that are no secret: of a
// handful of seeds, the host has those with the highest key and the stranger those with the lowest.
//
// Each test starts a private `mv-node`, and fails if the node is not built: only MV_NO_NODE=1 skips it
// (engine/tests/node.mjs).

import assert from 'node:assert/strict';
import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';

import { NO_NODE, startNode } from '../../../engine/tests/node.mjs';
import { engineImports } from '../src/engine.ts';
import { identify } from '../src/host.ts';
import { BIN, SAMPLE, run, start, tempDir, until } from './helpers.mjs';

// The engine's files are loaded only once the command's own hook is there for what they import in turn.
engineImports();
const { World } = await import('../../../engine/core/World.ts');
const { Network } = await import('../../../engine/systems/Network.ts');
const { FakeTransport } = await import('../../../engine/tests/fakes.mjs');
const { createNodeTransport } = await import('../../../engine/transport/node.ts');

/** The longest a signalling payload may be, in bytes (`MAX_SIGNAL_PAYLOAD_LEN` in crates/proto). */
const MAX_SIGNAL = 16 * 1024;
/**
 * How much more memory the host may hold after a flood than before it, in MiB. A host that keeps what it
 * is sent, or makes a connection for each offer, grows by a hundred and more in each of these cases; one
 * that does not grows by what a process grows by when it has run a path of its code for the first time.
 */
const MAY_GROW_MIB = 40;
/** Where the host's block stands. The sample folder it serves makes the block 6 m along x and z. */
const CORNER = [27, 27];

/** The seeds of the host and of the stranger: of eight that are no secret, the two whose keys lie furthest apart. */
const SEEDS = await (async () => {
  const all = [];
  for (let index = 1; index <= 8; index += 1) {
    const seeds = { rootSeed: new Uint8Array(32).fill(index), deviceSeed: new Uint8Array(32).fill(100 + index) };
    all.push({ seeds, key: (await identify(seeds)).key });
  }
  all.sort((one, other) => (one.key < other.key ? -1 : 1));
  return { stranger: all[0], host: all.at(-1) };
})();

const hex = (seed) => Buffer.from(seed).toString('hex');
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const bytes = (message) => new TextEncoder().encode(JSON.stringify(message));

/** The memory the process `pid` holds now, in MiB, as the system counts it. */
async function held(pid) {
  return Number(/VmRSS:\s+(\d+)/.exec(await readFile(`/proc/${pid}/status`, 'utf8'))[1]) / 1024;
}

/** A host on the sample folder at `node`: the child, its key, and `status()`, asked through its control socket. */
async function host(t, node) {
  const top = await tempDir(t);
  const folder = join(top, 'block');
  await cp(SAMPLE, folder, { recursive: true });
  await mkdir(join(top, 'run'), { mode: 0o700 });
  const control = join(top, 'run', 'host.sock');
  const { rootSeed, deviceSeed } = SEEDS.host.seeds;
  await writeFile(join(top, 'host.key'), `root ${hex(rootSeed)}\ndevice ${hex(deviceSeed)}\n`, { mode: 0o600 });
  const running = start(t, BIN, [
    'run', folder, '--node', `${node.id}@${node.url}`, '--corner', CORNER.join(','), '--key', join(top, 'host.key'),
    '--rtc-bind', '127.0.0.1', '--json', '--control', control,
  ], { HOME: top });
  const started = JSON.parse(await running.line((line) => JSON.parse(line).event === 'started', 15_000));
  assert.equal(started.key, SEEDS.host.key);
  await running.line((line) => JSON.parse(line).event === 'scene-loaded', 15_000);
  const status = async () => {
    const began = Date.now();
    const asked = await run(t, BIN, ['status', '--json', '--control', control]);
    assert.equal(asked.status, 0, asked.err);
    return { ...JSON.parse(asked.out), tookMs: Date.now() - began };
  };
  return { ...running, key: started.key, status };
}

/**
 * A stranger that stands in the host's block and makes the offer to it: once this resolves, the host has
 * a link to it that waits for the offer. `signal(payload)` has it signal that to the host.
 */
async function stranger(t, node, hostKey) {
  assert.ok(SEEDS.stranger.key < hostKey, 'the stranger would not be the side that offers');
  const transport = new FakeTransport();
  let events;
  const asked = new Set();
  const begin = transport.start.bind(transport);
  transport.start = (listener, settings) => {
    events = listener;
    begin(listener, settings);
  };
  // Its links are asked for and never made.
  transport.openLink = (peer) => void asked.add(peer);
  transport.closeLink = (peer) => void asked.delete(peer);
  transport.signal = () => {};

  const world = new World();
  const network = world.register('network', Network);
  await world.init({
    transport,
    wasm: new Uint8Array(await readFile(new URL('../../../engine/wasm/mv_client_web_bg.wasm', import.meta.url))),
    identity: SEEDS.stranger.seeds,
    nodes: [node.address],
  });
  const pose = new Float32Array(29);
  pose.set([30, 0, 30]);
  pose.set([30, 1.6, 30], 6);
  pose[12] = 1;
  const standing = setInterval(() => network.setPose(pose), 50);
  t.after(() => {
    clearInterval(standing);
    world.destroy();
  });
  await until(() => asked.has(hostKey), 15_000);
  assert.equal(network.key, SEEDS.stranger.key);
  return { key: network.key, signal: (payload) => events.linkSignal(hostKey, payload) };
}

/** Has `from` signal `payload` to the host `count` times, as fast as a node passes signals on. */
async function flood(from, payload, count) {
  for (let sent = 0; sent < count; sent += 50) {
    for (let index = 0; index < 50; index += 1) from.signal(payload);
    await pause(5);
  }
}

test('a stranger that only sends candidates, each as long as a signal may be, leaves the host\'s memory as it was', { skip: NO_NODE }, async (t) => {
  const node = await startNode(t);
  const served = await host(t, node);
  const from = await stranger(t, node, served.key);
  await until(async () => (await served.status()).links.opening === 1, 15_000);
  const before = await held(served.child.pid);

  const candidate = bytes({ type: 'candidate', candidate: `candidate:${'x'.repeat(MAX_SIGNAL - 60)}`, sdpMid: '0' });
  assert.ok(candidate.length <= MAX_SIGNAL && candidate.length > MAX_SIGNAL - 100);
  await flood(from, candidate, 8000);
  await pause(500);

  const after = await held(served.child.pid);
  const now = await served.status();
  t.diagnostic(`the host held ${before.toFixed(0)} MiB before 8000 candidates of ${candidate.length} bytes and ${after.toFixed(0)} MiB after; status took ${now.tookMs} ms`);
  assert.ok(after - before < MAY_GROW_MIB, `the host grew by ${(after - before).toFixed(0)} MiB`);
  assert.deepEqual(now.links, { open: 0, opening: 1 });
  served.child.kill('SIGTERM');
  assert.equal((await served.ended).status, 0);
});

test('a stranger that sends one offer again and again has the host make no more connections than it allows a peer', { skip: NO_NODE }, async (t) => {
  // An offer as a transport makes it, so that the host takes it and answers.
  const maker = createNodeTransport({ bind: '127.0.0.1' });
  t.after(() => maker.close());
  let offer;
  const quiet = new Proxy({}, {
    get: (_, kind) => (kind === 'linkSignal' ? (_to, payload) => void (JSON.parse(new TextDecoder().decode(payload)).type === 'offer' && (offer = Uint8Array.from(payload))) : () => {}),
  });
  maker.start(quiet, { blobLowMark: 65_536 });
  maker.openLink('e'.repeat(64), true);
  await until(() => offer !== undefined, 15_000);
  maker.stop();

  const node = await startNode(t);
  const served = await host(t, node);
  const from = await stranger(t, node, served.key);
  await until(async () => (await served.status()).links.opening === 1, 15_000);
  const before = await held(served.child.pid);

  await flood(from, offer, 6000);
  await pause(500);

  const after = await held(served.child.pid);
  const now = await served.status();
  t.diagnostic(`the host held ${before.toFixed(0)} MiB before 6000 offers of ${offer.length} bytes and ${after.toFixed(0)} MiB after; status took ${now.tookMs} ms`);
  assert.ok(after - before < MAY_GROW_MIB, `the host grew by ${(after - before).toFixed(0)} MiB`);
  assert.equal(now.block.live, true);
  served.child.kill('SIGTERM');
  assert.equal((await served.ended).status, 0);
});
