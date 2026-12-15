// The command `mv-host` as it is, except for where its transport comes from: `main` is given the real
// `startHost` with a transport whose node connections are real and whose links are made of nothing
// (`FakeTransport` of the engine's tests). It is what `run.test.mjs` runs, with the words a person would
// give, to see the whole command line work with the engine behind it and no network but the loopback
// connection to a private node.
//
// It never calls for the process to end. A run that exits had nothing left that held it open, no timer
// and no connection; one that is held open says `held open` on standard error two seconds after `main`
// returned and exits with 9, which no command of `mv-host` exits with.
//
// With `ENGINE_HOST_VISITOR=<x>,<z>` it also runs a visitor in the same process, since a fake link
// crosses no process: a client of the same nodes that stands at that place from the moment the host
// has started, and that goes away when the process is sent SIGUSR2. Its key is on standard error as
// `visitor <hex>`.
//
// With `ENGINE_HOST_VISITOR_SENDS=<name>` as well, the visitor speaks to the program's host half as a
// visitor's copy of the program does (the frames of `engine/systems/programs/frames.ts`), with no
// program of its own behind it: it joins for whatever scene the host names, and after every welcome it
// sends one event of that name. Every frame it is sent is on standard error as `frame <JSON>`, a key in
// it as hex, and bytes that are no frame as `frame null`.
//
// With `ENGINE_HOST_BREAK_MS=<ms>` the transport breaks that long after the host has started: from then
// on it throws whenever it is asked which `blob` channels were written to, which the network asks at
// every step it takes. So the next tick of the host's world throws, out of the timer that runs it, and
// so does everything after it.

import { readFileSync } from 'node:fs';

import { engineImports } from '../../src/engine.ts';
import { identify, startHost } from '../../src/host.ts';
import { main } from '../../src/main.ts';

// The engine's files are loaded only once the command's own hook is there for what they import in turn.
engineImports();
const { FakeHub, FakeTransport } = await import('../../../../engine/tests/fakes.mjs');

/** How long the process may take to end by itself once `main` has returned, in milliseconds. */
const EXIT_WITHIN_MS = 2000;
/** How often the visitor says where it stands, in milliseconds. */
const VISITOR_POSE_MS = 25;

const hub = new FakeHub();

/** A visitor that stands at `x`, `z` in the world of `nodes`, and leaves on SIGUSR2. */
async function visit(nodes, [x, z]) {
  const { World } = await import('../../../../engine/core/World.ts');
  const { Network } = await import('../../../../engine/systems/Network.ts');
  const world = new World();
  const network = world.register('network', Network);
  await world.init({
    transport: new FakeTransport(hub),
    wasm: new Uint8Array(readFileSync(new URL('../../../../engine/wasm/mv_client_web_bg.wasm', import.meta.url))),
    // Not a secret: a visitor of a test, whose seeds are the same in every run.
    identity: { rootSeed: new Uint8Array(32).fill(201), deviceSeed: new Uint8Array(32).fill(202) },
    nodes,
  });
  console.error(`visitor ${network.key}`);
  const sends = process.env.ENGINE_HOST_VISITOR_SENDS;
  /** The timer of a join that is asked again and again, while there is one. */
  let asking;
  if (sends) {
    const frames = await import('../../../../engine/systems/programs/frames.ts');
    let session = 0;
    // The host names a scene: a copy of that program would ask to be let in, and ask again until it is.
    network.on('sceneKnown', (host, scene) => {
      clearInterval(asking);
      session += 1;
      const join = frames.encode({ kind: 'join', session, program: Uint8Array.from(scene.manifest.match(/../g), (pair) => parseInt(pair, 16)) });
      const ask = () => void network.sendProgram(host, join);
      asking = setInterval(ask, 200);
      ask();
    });
    network.on('peerProgram', (host, bytes) => {
      const frame = frames.decode(bytes);
      console.error(`frame ${JSON.stringify(frame, (name, value) => (value instanceof Uint8Array ? Buffer.from(value).toString('hex') : value))}`);
      if (frame?.kind !== 'welcome' || frame.session !== session) return;
      clearInterval(asking);
      network.sendProgram(host, frames.encode({ kind: 'send', to: 'host', epoch: frame.epoch, name: sends, data: '{"by":"the visitor"}' }));
    });
  }
  const pose = new Float32Array(29);
  pose.set([x, 0, z]);
  pose.set([x, 1.6, z], 6);
  pose[12] = 1;
  const standing = setInterval(() => network.setPose(pose), VISITOR_POSE_MS);
  const leave = () => {
    clearInterval(standing);
    clearInterval(asking);
    world.destroy();
  };
  process.once('SIGUSR2', leave);
  return leave;
}

let visitorLeaves = () => {};
const status = await main(process.argv.slice(2), {
  identify,
  startHost: async (options) => {
    const transport = new FakeTransport(hub);
    const host = await startHost(options, () => transport);
    const breakMs = Number(process.env.ENGINE_HOST_BREAK_MS);
    if (breakMs > 0) {
      const broken = () => {
        throw new Error('the transport broke, as the test asked');
      };
      setTimeout(() => void (transport.takeBlobQueues = broken), breakMs).unref();
    }
    const at = process.env.ENGINE_HOST_VISITOR;
    if (at) visitorLeaves = await visit(options.nodes, at.split(',').map(Number));
    return host;
  },
});
visitorLeaves();
process.removeAllListeners('SIGUSR2');
process.exitCode = status;
setTimeout(() => {
  console.error('held open');
  process.exit(9);
}, EXIT_WITHIN_MS).unref();
