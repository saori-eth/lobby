// Where a host gets its transport: the connections to its nodes and the links to its visitors.
//
// Everything else in `apps/host` is written against the engine's `Transport` (`engine/transport/types.ts`)
// and takes whatever this file gives. `mv-host run` gets the transport for Node,
// `engine/transport/node.ts`, which is the one file that needs the WebRTC library; a test hands
// `startHost` a transport of its own instead, and then the library is never loaded.

import { engineImports } from './engine.ts';
import type { Transport } from '../../../engine/transport/types.ts';

/**
 * A transport as a host uses it: one that connects to a node when it is told (`connectNode`), and that
 * may have a `close` of its own for what outlives `stop`. `stop` ends the connections and the links;
 * `close` is called after it, once, and its promise is done when nothing of the transport is left that
 * would keep the process from ending. `nodeConnection` says how the connection to the node with a number
 * stands (see `NodeTransport` in `engine/transport/node.ts`), which is for the host's status alone: without
 * it a node the host is not signed in to is said to have no connection.
 */
export type HostTransport = Transport & {
  close?(): Promise<void> | void;
  nodeConnection?(node: number): 'connecting' | 'open' | undefined;
};

/**
 * Makes the transport of a host. `bind` is the address of one of this machine's interfaces and never one
 * that stands for all of them, and `port` is the UDP port to bind there, or `undefined` for a free one the
 * transport takes. Nothing is bound anywhere else instead. It throws if the socket cannot be bound there.
 */
export type MakeTransport = (rtc: { bind: string; port: number | undefined }) => HostTransport | Promise<HostTransport>;

/**
 * The transport of `mv-host run`: the engine's transport for Node, with its one UDP socket bound at
 * `rtc.bind`, on `rtc.port` or on a free port the transport picks. It throws what that transport throws:
 * for an address that is not one of this machine's interfaces or that stands for all of them, and for a
 * port that is taken. The engine's file is loaded here and not at the top, so that a command that starts
 * no host loads no WebRTC library.
 */
export const createTransport: MakeTransport = async (rtc) => {
  engineImports();
  const { createNodeTransport } = await import('../../../engine/transport/node.ts');
  return createNodeTransport(rtc.port === undefined ? { bind: rtc.bind } : { bind: rtc.bind, port: rtc.port });
};
