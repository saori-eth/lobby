// The page's transport: the I/O of the network as a browser does it (see ./types for what a transport is
// and promises). It holds the WebSocket to the node (./socket) and one RTCPeerConnection per peer
// (./links, which keeps the rules of a link), reports what arrives on them and carries out what it is
// asked. It decides nothing about the protocol.
//
// The nodes named in the page's address come first, then those the page was given. An explicit list uses
// Network's multi-node dialler. With no list we discover one node.
//
// What only a browser has is named in few places: the page's address and a request in `findNode`, the
// browser's storage in `browserSeed`, the page going away in `onLeaving`, and the line that makes an
// RTCPeerConnection. Everything else here works on what those give.

import { stunUrl } from './stun';
import type { PeerOptions } from './stun';
import { rtcLinks } from './links';
import { nodeSocket } from './socket';
import type { NodeSocket, SocketEvents } from './socket';
import type { NodeAddress, Transport, TransportEvents } from './types';

/** How long after the node was not found or could not be connected to, or the connection to it closed, the node is looked for again. */
const RECONNECT_MS = 2000;

/**
 * Makes the page's transport (`Transport` in ./types, which says what each member promises). It does
 * nothing until it is started.
 *
 * `nodes` is the world's list of nodes. `?node=<id>@<ws url>` in the page's address, once or several times,
 * goes before it, but on a page that came over https a node of the list stays where the list says it is (see
 * `namedNode`). An empty list is a world without a node, which is said like a node that was not found. Left
 * out, this is the development world (see `findNode`).
 */
export function browserTransport(options: PeerOptions & { nodes?: readonly NodeAddress[] } = {}): Transport {
  const names = new URLSearchParams(globalThis.location?.search).getAll('node');
  const listed = names.length > 1 ? names.map((name) => namedNode(name, options.nodes)) : names.length === 0 ? options.nodes : undefined;
  const nodes = listed?.length ? listed : undefined;
  const servers = new Map<number, string>();
  const sockets = new Map<number, NodeSocket>();
  /** Who is told what happens, from `start` on. */
  let events!: TransportEvents;
  /** The wait before the node is looked for again, while there is one. */
  let redial: ReturnType<typeof setTimeout> | undefined;
  /** Takes the listener for the page going away off again, once `start` has put it on. */
  let unhook: (() => void) | undefined;
  /** `stop` was called: nothing is reported and nothing is opened any more. */
  let stopped = false;
  /** The links to the peers, each on a connection as the browser makes it and signalled as the browser words it. */
  const links = rtcLinks({
    connection() {
      const urls = [...(options.stun ?? servers.values())];
      return new RTCPeerConnection({ iceServers: urls.length ? [{ urls }] : [] });
    },
  });

  // ---- the node ----

  /** Looks for the node and connects to it. Whatever way that ends, it is called again `RECONNECT_MS` later. */
  async function dial(): Promise<void> {
    try {
      if (listed) throw new Error('the world file names no node');
      const address = await findNode(options.nodes);
      if (stopped) return;
      // The listener refuses the id by throwing, which ends here like a node that was not found.
      events.nodeFound(address.id);
      if (stopped) return;
      connect(address, 0);
    } catch (error) {
      if (stopped) return;
      redial = setTimeout(dial, RECONNECT_MS);
      events.nodeNotFound(error instanceof Error ? error.message : String(error));
      return;
    }
    // The socket reports nothing before this, so `nodeConnecting` comes ahead of all it has to say.
    events.nodeConnecting();
  }

  /** Opens the connection to the node at `address`. It throws, saying why, if no WebSocket can be made for that address. */
  function connect(address: NodeAddress, slot: number): void {
    sockets.get(slot)?.drop();
    sockets.delete(slot);
    servers.delete(slot);
    const reports: SocketEvents = {
      opened: () => {
        servers.set(slot, stunUrl(address.url));
        events.nodeConnected(address.id, slot);
      },
      frame: (bytes) => events.nodeFrame(bytes, slot),
      closed: () => {
        sockets.delete(slot);
        servers.delete(slot);
        events.nodeDisconnected(slot);
        if (!stopped && !nodes) redial = setTimeout(dial, RECONNECT_MS);
      },
    };
    try {
      sockets.set(slot, nodeSocket(address.url, reports));
    } catch (error) {
      throw new Error(`no connection can be made to '${address.url}': ${error instanceof Error ? error.message : error}`);
    }
  }

  return {
    ...(nodes ? {
      nodes,
      connectNode(slot: number, address: NodeAddress) {
        if (stopped) return;
        try {
          connect(address, slot);
        } catch {
          events.nodeDisconnected(slot);
        }
      },
    } : {}),
    relay: { hideIp: !!options.hideIp },
    nodeBuffered: (node) => sockets.get(node)?.queued() ?? 0,
    start(listener, settings) {
      events = listener;
      links.start(listener, settings);
      unhook = onLeaving(() => events.leaving());
      if (!nodes) void dial();
    },

    sendNode(bytes, slot = 0) {
      sockets.get(slot)?.send(bytes);
    },

    disconnectNode(slot = 0) {
      sockets.get(slot)?.close();
    },

    openLink: options.hideIp ? () => {} : links.openLink,
    closeLink: links.closeLink,
    signal: options.hideIp ? () => {} : links.signal,
    sendReliable: links.sendReliable,
    sendDatagram: links.sendDatagram,
    sendBlob: links.sendBlob,
    takeBlobQueues: links.takeBlobQueues,
    links: links.links,

    stop() {
      stopped = true;
      clearTimeout(redial);
      unhook?.();
      // Without a report, so that the close this causes is not followed by a new look either.
      for (const socket of sockets.values()) socket.drop();
      sockets.clear();
      links.stop();
    },
  };
}

/**
 * Reads the `<id>@<ws url>` of `?node=`. A node's name is public and what the visitor signs for it holds
 * the name alone, so a link with the name of a true node and the address of somebody else would have them
 * sign in through that somebody, who can then speak as them at the node. On a page that came over https, a
 * node of the world's list is therefore connected to where the list says. A page that was served at home
 * takes the address as it is named: a home may reach its own node only at an address inside it (docs/node.md).
 */
function namedNode(named: string, world: readonly NodeAddress[] = []): NodeAddress {
  const at = named.indexOf('@');
  if (at !== 64) throw new Error('?node= must be <64 hex digits>@<ws url>');
  const id = named.slice(0, at).toLowerCase();
  const listed = location.protocol === 'https:' ? world.find((node) => node.id.toLowerCase() === id) : undefined;
  return listed ?? { id, url: named.slice(at + 1) };
}

/**
 * Finds the node to sign in to. `?node=<id>@<ws url>` names one outright. Without it this is the
 * development world: the node is on port 7700 of whatever host served the page, and it is asked
 * for its own id, which proves nothing about it and is only good enough for development.
 */
async function findNode(world?: readonly NodeAddress[]): Promise<NodeAddress> {
  const named = new URLSearchParams(location.search).get('node');
  if (named) return namedNode(named, world);
  const secure = location.protocol === 'https:';
  const host = `${location.hostname}:7700`;
  const response = await fetch(`${secure ? 'https' : 'http'}://${host}/`, { headers: { Accept: 'application/json' } });
  const info = (await response.json()) as { id?: string };
  if (typeof info.id !== 'string') throw new Error('the node did not say its id');
  return { id: info.id, url: `${secure ? 'wss' : 'ws'}://${host}` };
}

/**
 * Has `leaving` called when the page goes away (its tab is closed, or it is left for another page), and
 * returns what takes that off again.
 */
function onLeaving(leaving: () => void): () => void {
  const page = window;
  page.addEventListener('pagehide', leaving);
  return () => page.removeEventListener('pagehide', leaving);
}

/**
 * The person's root seed: made once and kept in this browser, so they stay the same person. It throws in
 * a browser that refuses its storage.
 */
export function browserSeed(): Uint8Array {
  const stored = localStorage.getItem('mv.root-seed');
  if (stored && /^[0-9a-f]{64}$/.test(stored)) {
    return Uint8Array.from(stored.match(/../g)!, (byte) => parseInt(byte, 16));
  }
  const seed = crypto.getRandomValues(new Uint8Array(32));
  localStorage.setItem('mv.root-seed', Array.from(seed, (byte) => byte.toString(16).padStart(2, '0')).join(''));
  return seed;
}
