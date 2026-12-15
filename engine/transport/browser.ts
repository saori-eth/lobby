// The page's transport: the I/O of the network as a browser does it (see ./types for what a transport is
// and promises). It holds the WebSocket to the node (./socket) and one RTCPeerConnection per peer
// (./links, which keeps the rules of a link), reports what arrives on them and carries out what it is
// asked. It decides nothing about the protocol.
//
// It is a transport that finds its node by itself: it has the one node connection, number 0, and takes
// every call about a node to be about that one.
//
// What only a browser has is named in few places: the page's address and a request in `findNode`, the
// browser's storage in `browserSeed`, the page going away in `onLeaving`, and the line that makes an
// RTCPeerConnection. Everything else here works on what those give.

import { rtcLinks } from './links';
import { nodeSocket } from './socket';
import type { NodeSocket } from './socket';
import type { NodeAddress, Transport, TransportEvents } from './types';

/** How long after the node was not found, or the connection to it closed, the node is looked for again. */
const RECONNECT_MS = 2000;

/**
 * Makes the page's transport (`Transport` in ./types, which says what each member promises). It does
 * nothing until it is started.
 *
 * It keeps one of those promises short. It is to keep looking for the node whatever happens, and it
 * gives up in one case: a node address that no WebSocket can be made for (`?node=` with something that
 * is not a ws: or wss: address). It then reports `nodeConnecting`, the error goes unhandled, and it
 * neither reports again nor looks again (see `dial`).
 */
export function browserTransport(): Transport {
  /** Who is told what happens, from `start` on. */
  let events!: TransportEvents;
  let socket: NodeSocket | null = null;
  /** The wait before the node is looked for again, while there is one. */
  let redial: ReturnType<typeof setTimeout> | undefined;
  /** Takes the listener for the page going away off again, once `start` has put it on. */
  let unhook: (() => void) | undefined;
  /** `stop` was called: nothing is reported and nothing is opened any more. */
  let stopped = false;
  /** The links to the peers, each on a connection as the browser makes it and signalled as the browser words it. */
  const links = rtcLinks({ connection: () => new RTCPeerConnection() });

  // ---- the node ----

  /**
   * Looks for the node and connects to it. Whatever way that ends, it is called again `RECONNECT_MS`
   * later, with one exception: an address that a WebSocket cannot be made for at all throws out of
   * here after `nodeConnecting` was reported, and the node is then not looked for again.
   */
  async function dial(): Promise<void> {
    let address: NodeAddress;
    try {
      address = await findNode();
      if (stopped) return;
      // The listener refuses the id by throwing, which ends here like a node that was not found.
      events.nodeFound(address.id);
    } catch (error) {
      if (stopped) return;
      redial = setTimeout(dial, RECONNECT_MS);
      events.nodeNotFound(error instanceof Error ? error.message : String(error));
      return;
    }
    if (stopped) return;
    events.nodeConnecting();
    if (stopped) return;
    const made: NodeSocket = nodeSocket(address.url, {
      opened: () => events.nodeConnected(address.id),
      frame: (bytes) => events.nodeFrame(bytes),
      closed: () => {
        if (socket === made) socket = null;
        events.nodeDisconnected();
        if (!stopped) redial = setTimeout(dial, RECONNECT_MS);
      },
    });
    socket = made;
  }

  return {
    start(listener, settings) {
      events = listener;
      links.start(listener, settings);
      unhook = onLeaving(() => events.leaving());
      void dial();
    },

    sendNode(bytes) {
      socket?.send(bytes);
    },

    disconnectNode() {
      socket?.close();
    },

    openLink: links.openLink,
    closeLink: links.closeLink,
    signal: links.signal,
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
      socket?.drop();
      socket = null;
      links.stop();
    },
  };
}

/**
 * Finds the node to sign in to. `?node=<id>@<ws url>` names one outright. Without it this is the
 * development world: the node is on port 7700 of whatever host served the page, and it is asked
 * for its own id, which proves nothing about it and is only good enough for development.
 */
async function findNode(): Promise<NodeAddress> {
  const named = new URLSearchParams(location.search).get('node');
  if (named) {
    const at = named.indexOf('@');
    if (at !== 64) throw new Error('?node= must be <64 hex digits>@<ws url>');
    return { id: named.slice(0, at), url: named.slice(at + 1) };
  }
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
  window.addEventListener('pagehide', leaving);
  return () => window.removeEventListener('pagehide', leaving);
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
