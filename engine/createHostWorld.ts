// A host world: the world of a client that draws nothing and hosts one block. It is made of four
// systems, the ticker that drives it, the network, the hosting that claims the block and serves its
// folder, and the host's side of the block's program, which runs the program's host half and is what it
// and the visitors' copies talk through. Nothing here needs a page or Node: the transport, the folder,
// the keys and what starts a host half all come in with the options, so the same world can be made
// wherever those can be given. Beside ./createBrowserWorld this is the one file that imports systems'
// classes.

import { World } from './core/World';
import type { WorldOptions } from './core/World';
import { Hosting } from './systems/Hosting';
import type { HostingOptions } from './systems/Hosting';
import { HostPrograms } from './systems/HostPrograms';
import { Network } from './systems/Network';
import { Ticker } from './systems/Ticker';
import type { NodeAddress, Transport } from './transport/types';

/**
 * How often a host world is to be ticked for a program's host half to get the twenty ticks a second it is
 * promised, in milliseconds: the `tickMs` a host hands its world. A world ticked more slowly runs the same,
 * and its program's host half is ticked as often as the world is.
 */
export { HALF_TICK_MS as HOST_TICK_MS } from './systems/programs/host';

/**
 * What `init` of a host world is given: the options of its four systems, with those a host cannot do
 * without made required. `hosting` is read by `Hosting`, `hostPrograms` by `HostPrograms` and `tickMs`, of
 * `WorldOptions`, by the `Ticker`; everything else is the network's, and is described where the network
 * declares it. A host that leaves `hostPrograms` out, or gives it nothing to start a host half with,
 * serves its block with no host half: the program then runs at its visitors alone.
 */
export interface HostWorldOptions extends WorldOptions {
  /**
   * The connections to the nodes and the links to the peers: a transport that connects to a node when it
   * is told (`Transport.connectNode`). A host in Node brings its own.
   */
  transport: Transport;

  /**
   * Who hosts, as two secrets of 32 random bytes each: `rootSeed` is the person, the same in every client
   * of theirs, and `deviceSeed` is this host. A host that keeps its device seed takes its own session over
   * when it starts again.
   */
  identity: { rootSeed: Uint8Array; deviceSeed: Uint8Array };

  /** Says that the client is a host: it visits no block, keeps content by a host's budgets and holds a certificate for thirty days. */
  client: 'host';

  /** The nodes of the world, each by its id in hex and its WebSocket address. They are taken to be the world's whole list. */
  nodes: NodeAddress[];

  /** The block to host and the folder to serve in it. */
  hosting: HostingOptions;
}

/**
 * Makes a host world, not yet initialised: `await world.init(options)` with `HostWorldOptions` starts it,
 * and `world.destroy()` ends it (see `Hosting.left` for when the goodbye is over). `init` fails if the
 * client state machine cannot be made, and who the host is can be read from `world.network` once it is done.
 *
 * The order of the systems is part of the promise. The ticker comes first, so its first tick is waited for
 * only once everything has started. The network comes before the hosting, so that in a tick the hosting
 * finds what the network heard in that tick, and so that, when the world ends, the hosting gives its block
 * up and says goodbye while the network is still whole. The host's side of the program comes last: it
 * listens to both, and when the world ends it stops the program's host half before the block is given up.
 */
export function createHostWorld(): World {
  const world = new World();
  world.register('ticker', Ticker);
  world.register('network', Network);
  world.register('hosting', Hosting);
  world.register('hostPrograms', HostPrograms);
  return world;
}
