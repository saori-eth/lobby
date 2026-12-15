// A process that is a block's host for a moment: `node leaving-host.mjs <node id> <node url>`. It makes a
// host world on the fake transport, waits until its block is live, ends the world, waits for the goodbye,
// and then does nothing more. It prints `live` and `left` as it goes. It never calls for the process to
// end: a process that exits with status 0 after `left` had nothing left that held it open, no timer and
// no connection. If something does hold it open, it says `held open` two seconds later and exits with 3.

import '../resolve-ts.mjs';

import { readFileSync } from 'node:fs';
import { FakeFolder, FakeTransport, fakeFormat } from '../fakes.mjs';

const { createHostWorld } = await import('../../createHostWorld.ts');

/** How long the process may take to end by itself once the host has left, in milliseconds. */
const EXIT_WITHIN_MS = 2000;

const [id, url] = process.argv.slice(2);
const world = createHostWorld();
await world.init({
  transport: new FakeTransport(),
  wasm: new Uint8Array(readFileSync(new URL('../../wasm/mv_client_web_bg.wasm', import.meta.url))),
  identity: { rootSeed: new Uint8Array(32).fill(71), deviceSeed: new Uint8Array(32).fill(72) },
  client: 'host',
  nodes: [{ id, url }],
  tickMs: 10,
  // The folder is empty, so nothing is served: a host stands in its block all the same.
  hosting: { box: [25, 25, 10, 10, 5], maxVisitors: 4, at: [30, 30], folder: new FakeFolder(), format: fakeFormat({ size: [10, 5, 10] }), pollMs: 20 },
});
await new Promise((live) => world.network.on('blockLive', live));
console.log('live');
world.destroy();
await world.hosting.left();
console.log('left');
setTimeout(() => {
  console.log('held open');
  process.exit(3);
}, EXIT_WITHIN_MS).unref();
