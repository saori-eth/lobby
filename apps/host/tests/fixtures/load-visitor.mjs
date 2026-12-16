// One visitor with no page, for tests/load.mjs: the engine's own network on the real transport for
// Node, which stands at one place inside a block and talks to the block's host half as a visitor's copy
// of the plate's program would (dev/blocks/plate). There is no sandbox and no program here: the talk
// is kept by the page's own `VisitorChannel` (engine/systems/programs/visitor.ts), and what a copy
// would send is sent by this file.
//
//   node load-visitor.mjs <node id>@<ws url> <x,z>
//
// It stands at x, z in the world, a little restless, and takes one word a line on its standard input:
//
//   toggle   send 'toggle' as often as a copy behind the wall may send (`MAX_SENDS_A_SECOND` of
//            engine/sandbox/wire.ts), until told otherwise
//   flood    be hostile: send an event called 'flood' as fast as this process can hand them over,
//            and have the transport put each program message on the link `FLOOD_TIMES` times, which
//            is what a client that was changed to ignore the protocol's pace would do. The plate's
//            host half listens for no such event, so a flood changes nothing a test counts
//   rest     send nothing more
//   end      leave and end the process
//
// Once a second, and after `end`, it writes one line of JSON to its standard output: how the channel
// stands (`ChannelInfo`), how many events it handed the channel (`sent`), how often the link to the
// host opened and closed (`linksUp`, `linksLost`), and the last `toggles` the shared state said.

import { readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';

import { engineImports } from '../../src/engine.ts';

engineImports();
const { World } = await import('../../../../engine/core/World.ts');
const { Network } = await import('../../../../engine/systems/Network.ts');
const { Ticker } = await import('../../../../engine/systems/Ticker.ts');
const { createNodeTransport } = await import('../../../../engine/transport/node.ts');
const { VisitorChannel } = await import('../../../../engine/systems/programs/visitor.ts');
const { MAX_SENDS_A_SECOND } = await import('../../../../engine/sandbox/wire.ts');

/** How many times a flooding visitor puts each program message on the link. */
const FLOOD_TIMES = 40;
/** How many events a flooding visitor hands over in one turn of its timer, which comes every millisecond or so. */
const FLOOD_AT_ONCE = 10;
/** The first byte of a reliable message that carries a program's bytes: the place of `Program` among the protocol's reliable messages (crates/proto). */
const PROGRAM_MESSAGE = 2;
/** How often the visitor says where it stands, and how often the channel gets its turn, in milliseconds. */
const POSE_MS = 100;
const CHANNEL_MS = 50;

const [node, at] = process.argv.slice(2);
const [id, url] = node.split('@');
const [x, z] = at.split(',').map(Number);

let flooding = false;
const transport = createNodeTransport({ bind: '127.0.0.1' });
const sendReliable = transport.sendReliable.bind(transport);
transport.sendReliable = (peer, bytes) => {
  const times = flooding && bytes[0] === PROGRAM_MESSAGE ? FLOOD_TIMES : 1;
  for (let n = 0; n < times; n += 1) sendReliable(peer, bytes);
};

const world = new World();
world.register('ticker', Ticker);
const network = world.register('network', Network);
await world.init({
  transport,
  wasm: new Uint8Array(readFileSync(new URL('../../../../engine/wasm/mv_client_web_bg.wasm', import.meta.url))),
  // Not a secret: a visitor of a test, who is somebody else in every run.
  identity: { rootSeed: crypto.getRandomValues(new Uint8Array(32)), deviceSeed: crypto.getRandomValues(new Uint8Array(32)) },
  nodes: [{ id, url }],
});

const pose = new Float32Array(29);
pose.set([x, 0, z]);
pose.set([x, 1.6, z], 6);
pose[12] = 1;
// It shifts its weight, two centimetres and back: somebody who stood quite still would be sent to the host once
// a second and not as often as anybody is, and the host is to be at its limit.
const standing = setInterval(() => {
  pose[0] = pose[0] === Math.fround(x) ? x + 0.02 : x;
  network.setPose(pose);
}, POSE_MS);

/** The block's host and the copy's channel to its host half, once the host's scene is known. */
let host;
let channel;
/** Whether this client visits the host's block now. */
let visiting = false;
let sent = 0;
let linksUp = 0;
let linksLost = 0;
/** The shared state as a copy would hold it: the welcome's, with every patch laid over it. */
let state = {};

const heard = (message) => {
  if (message.t === 'welcome') state = JSON.parse(message.state || '{}');
  if (message.t === 'patch') {
    const { set = {}, del = [] } = JSON.parse(message.state);
    state = { ...state, ...set };
    for (const key of del) delete state[key];
  }
};

network.on('sceneKnown', (peer, scene) => {
  // One block is visited, with one version of its program.
  if (channel) return;
  host = peer;
  const name = Uint8Array.from(scene.manifest.match(/../g), (pair) => parseInt(pair, 16));
  channel = new VisitorChannel(name, { send: (bytes) => network.sendProgram(peer, bytes), down: heard, report: () => {} }, performance.now());
});
network.on('visitsChanged', (visits) => {
  visiting = [...visits.values()].some((status) => status === 'visiting');
});
network.on('peerProgram', (peer, bytes) => peer === host && channel?.receive(bytes, performance.now()));
network.on('peerJoined', (peer) => {
  if (peer !== host) return;
  linksUp += 1;
  channel?.linkUp(performance.now());
});
network.on('peerLeft', (peer) => {
  if (peer !== host) return;
  linksLost += 1;
  channel?.linkLost(performance.now());
});

const turns = setInterval(() => {
  const now = performance.now();
  channel?.setOpen(visiting, now);
  channel?.tick(now);
}, CHANNEL_MS);

/** Hands the channel one event, as a copy's `app.send(name)` comes through the wall. */
const hand = (name) => {
  if (!channel || channel.info().state !== 'welcomed') return;
  sent += 1;
  channel.sends([{ name, json: '', to: 0, epoch: channel.info().epoch }], performance.now());
};
let sending;
const send = (name, every, atOnce) => {
  clearInterval(sending);
  if (name !== undefined) sending = setInterval(() => { for (let n = 0; n < atOnce; n += 1) hand(name); }, every);
};

const say = () => console.log(JSON.stringify({ ...(channel?.info() ?? { state: 'none' }), sent, linksUp, linksLost, toggles: state.toggles ?? null }));
const saying = setInterval(say, 1000);

for await (const word of createInterface({ input: process.stdin })) {
  if (word === 'toggle') { flooding = false; send('toggle', 1000 / MAX_SENDS_A_SECOND, 1); }
  if (word === 'flood') { flooding = true; send('flood', 1, FLOOD_AT_ONCE); }
  if (word === 'rest') { flooding = false; send(); }
  if (word === 'end') break;
}
for (const timer of [standing, turns, sending, saying]) clearInterval(timer);
say();
await network.leave();
world.destroy();
transport.stop();
process.exit(0);
