// A host's transport: the I/O of the network as a Node process does it (see ./Transport for what a transport
// is and promises). It holds one WebSocket for each node connection it is told to make (./TransportSocket) and one
// RTCPeerConnection per peer (./TransportLinks, which keeps the rules of a link), reports what arrives on them and
// carries out what it is asked. It decides nothing about the protocol.
//
// It is a transport that is told its nodes: it looks for nothing, connects when `connectNode` asks, and
// says once how each connection ended. It cannot notice that its process is about to go away, so it never
// reports `leaving`: whoever ends the host says goodbye, waits for `drained`, and then closes it.
//
// This is the only file that knows the WebRTC library of a Node host, node-datachannel, and it uses the
// library's own stand-in for a browser's RTCPeerConnection. What it adds to that:
//
//   * Every link goes over one UDP socket, bound to the one address the transport was given. Nothing is
//     ever bound to an address that stands for every interface, and an address that is not this
//     machine's own is refused before any socket exists.
//   * The socket is there from the moment the transport is made until it is stopped, whether or not
//     there is a link, so a socket that cannot be bound is found out at once and its port is the same for
//     every link.
//   * A connection describes itself only when it is asked to, as a browser's does (see `RtcPlatform`).
//   * A candidate the library hands over begins with `a=`, as a line of a description does. A browser
//     takes it either way and tools/bot/rtc does not, so the prefix is taken off before it is signalled.
//   * It asks the library for no report that nobody listens to, since the library can crash the process on
//     one as a connection closes (see `UNHEARD`).
//   * When it answers an offer it leaves the opening of the DTLS handshake to the side that offered (see
//     `asOfferToAnswerSecond`).
//   * It has links send faster than the library would by itself, for visitors far away (see `SENDING`).

/// <reference types="node" />

import { BlockList, isIP } from 'node:net';
import { networkInterfaces } from 'node:os';
import { cleanup, PeerConnection, setSctpSettings } from 'node-datachannel';
import { RTCPeerConnection as LibraryConnection } from 'node-datachannel/polyfill';
import { stunUrl } from './TransportStun';
import type { PeerOptions } from './TransportStun';
import { rtcLinks } from './TransportLinks';
import { fetchAvatar } from './TransportAvatars';
import { fetchTile } from './TransportSkyline';
import type { SignalMessage } from './TransportLinks';
import { nodeSocket } from './TransportSocket';
import type { NodeSocket } from './TransportSocket';
import type { NodeAddress, Transport, TransportEvents } from './Transport';

/** What a host's transport is made with. */
export interface NodeTransportOptions extends PeerOptions {
  /**
   * The address the one UDP socket for links is bound to: an IPv4 or IPv6 address of one of this
   * machine's interfaces, written as numbers. `0.0.0.0`, `::` and an empty value are refused, as is every
   * address no interface of this machine has.
   */
  bind: string;

  /**
   * The UDP port of that socket, from 1 to 65535. Left out, the transport takes a free one from
   * `CHOSEN_PORTS` and keeps it.
   */
  port?: number;

  /**
   * The address this machine is reached at from outside, if that is known and leads `port` here under the
   * same number, as at a provider that puts a public address in front of a machine. Peers are told it
   * beside the one of `bind`, and no node is asked for it. Asking would not always find it: the library
   * asks one server of those it is given, by chance, and a node on this very machine sees only the inside.
   */
  announce?: string;
}

/** A host's transport: a `Transport` that is told its nodes, and that can be closed for good. */
export interface NodeTransport extends Transport {
  connectNode(node: number, address: NodeAddress): void;

  /**
   * Done when every node connection has sent what `sendNode` gave it, every link has sent what
   * `sendReliable` gave it, and the last of that has had `LAST_WORDS_MS` to leave; or when the transport
   * was stopped. It waits as long as that takes: a link whose peer has gone silent holds it up until
   * that link ends, so whoever waits for a goodbye sets its own limit.
   */
  drained(): Promise<void>;

  /**
   * How the connection to the node with this number stands: being made (`connecting`), or `open`, which
   * says nothing of whether the node has answered on it. `undefined` while there is none.
   */
  nodeConnection(node: number): 'connecting' | 'open' | undefined;

  /** Where the one UDP socket for links is bound: the address the transport was given, and its port. */
  readonly bound: { address: string; port: number };

  /**
   * Ends the transport for good: `stop`, if that was not called yet, and then, once every connection the
   * transport made has closed, the WebRTC library is told to free its threads if no other transport of
   * this process is still in use. When the promise is done the transport holds nothing that keeps the
   * process running.
   */
  close(): Promise<void>;
}

/**
 * The ports a transport chooses from when it was given none: the range the system itself hands out
 * from (49152 to 65535). The transport names the port, and does not leave the choice to the library,
 * because the library has every connection of a process that names no port share the first socket it
 * finds, whichever transport and address that socket belongs to.
 */
const CHOSEN_PORTS = { first: 49152, last: 65535 };
/** How many ports a transport that was given none tries before it gives up. */
const CHOSEN_PORT_TRIES = 16;
/**
 * How long after the last reliable message was handed to a link `drained` still waits. The library
 * passes a message on to the network at once and counts it as sent, but a receiver that hears the link
 * close in the same instant may drop the message it has just received: a goodbye followed at once by a
 * close is lost at a peer that runs this very library.
 */
const LAST_WORDS_MS = 30;
/**
 * How long a connection to a node may take to open, in milliseconds. Node's WebSocket waits for minutes
 * for a machine that takes the connection and then says nothing. After this the connection is dropped
 * and reported as one that could not be opened.
 */
const OPEN_WAIT_MS = 15_000;
/** How often `drained` and `close` look whether what they wait for has happened. */
const LOOK_MS = 5;
/** How long `close` waits for the connections it closed to be gone before it frees the library regardless. */
const CLOSE_WAIT_MS = 1000;

/**
 * How long a link that this side closed is left to its peer to close first (`RtcPlatform.lingerMs`), in
 * milliseconds. When both sides close a link in the same instant, as they do whenever a visitor says
 * goodbye, the SCTP code inside the library can crash the whole process: it did once in some ten thousand
 * such links, and not once in three hundred thousand that this side closed after the peer had. The time
 * is the longest a peer's close should come behind the goodbye that made this side close too.
 */
const LINGER_MS = 250;
/**
 * The reports of a connection that the library's stand-in for a browser's connection asks for and
 * nothing here listens to. They are never asked of the library. It frees what it would report them
 * through in the same moment a connection is closed, while a thread of its own may be reporting the
 * last change of state on its way down: it then uses what was freed, and the whole process dies. A
 * visitor that hangs up is enough for that, once in some tens of thousands of links.
 *
 * `onDataChannel` is not among them. A channel that a peer opened and nobody is told of is read by
 * nobody: the library keeps what comes in on it, tens of megabytes for a link, and then stands still,
 * and closing that link stops this process with it. ./TransportLinks.ts ends the link of a peer that opens one.
 */
const UNHEARD = ['onIceStateChange', 'onGatheringStateChange', 'onSignalingStateChange', 'onLocalDescription'] as const;

/**
 * How a link sends, where the library's own values are too careful for a block's files to reach a visitor far away.
 * They hold for every link this process opens after they are set.
 *
 *   * `maxBurst`: the library cuts what may be on its way back to what is on its way now and this many packets, each
 *     time it sends. On a long way the acknowledgements come in clumps, so little is on its way when it looks,
 *     and with its own 10 packets a link of 240 ms often stays at a tenth of what it could carry. It is
 *     not left without a bound, since what is sent in one go can overrun a small buffer on the way.
 *   * `initialCongestionWindow`: how many packets a link begins with, 10 by itself.
 *   * `minRetransmitTimeout`: how long at least, in milliseconds, a packet goes unacknowledged before it counts as
 *     lost and the link starts again from a single one. The library's own 200 ms is about what an
 *     acknowledgement takes on a long way, so links started again although nothing more was lost. A reliable
 *     message that is lost with nothing sent behind it waits this long to be sent again.
 */
const SENDING = { maxBurst: 64, initialCongestionWindow: 32, minRetransmitTimeout: 1000 };

/** The transports of this process that were made and not yet closed, each with the port it holds. */
const inUse = new Map<object, number>();

/**
 * Makes a host's transport, and binds its UDP socket: `bound` says where. It reports nothing and
 * connects to nothing until it is started and told its nodes.
 *
 * It throws if `bind` is not an address of one of this machine's interfaces, if `port` is not a port, or
 * if the socket cannot be bound there (the port is taken). When it throws, no socket is left behind, and
 * nothing was bound anywhere else instead.
 */
export function createNodeTransport(options: NodeTransportOptions): NodeTransport {
  const bind = interfaceAddress(options.bind);
  if (options.port !== undefined && !(Number.isInteger(options.port) && options.port >= 1 && options.port <= 65535)) {
    throw new Error(`the UDP port must be a whole number from 1 to 65535, and ${options.port} is not`);
  }

  if (options.announce !== undefined && (isIP(options.announce) === 0 || isIP(options.announce) !== isIP(bind))) {
    throw new Error(`the address to announce must be one of the same kind as ${bind}, and '${options.announce}' is not`);
  }

  setSctpSettings(SENDING);

  /** Every connection made here that has not closed yet. `close` waits for it to empty. */
  const connections = new Set<PeerConnection>();

  const servers = new Map<number, string>();
  function connect(port: number, describesItself: boolean): { native: PeerConnection; pc: LibraryConnection } {
    const native = new PeerConnection('link', {
      // The holder never gathers a mapping. Only real links query the node.
      iceServers: describesItself || options.announce !== undefined ? [] : [...(options.stun ?? servers.values())],
      bindAddress: bind,
      // One socket for every connection that names the same port.
      enableIceUdpMux: true,
      portRangeBegin: port,
      portRangeEnd: port,
      disableAutoNegotiation: !describesItself,
    });
    connections.add(native);
    // The library's methods cannot be assigned to, so the connection is given members of its own in their place.
    for (const unheard of UNHEARD) Object.defineProperty(native, unheard, { value: () => {} });
    const pc = new LibraryConnection({ peerConnection: native });
    pc.addEventListener('connectionstatechange', () => {
      if (native.state() === 'closed') connections.delete(native);
    });
    return { native, pc };
  }

  /**
   * Binds the socket on `port` and holds it: a connection that is never linked to anyone, which keeps the
   * socket the library shares among the links there for as long as the transport lasts. It throws if
   * the socket cannot be bound, or turns out to be bound elsewhere than asked.
   */
  function hold(port: number): LibraryConnection {
    // This one connection describes itself as soon as it has a channel, which is when the library binds
    // the socket; a failure to bind is thrown from there as an error that can be caught.
    const { native, pc } = connect(port, true);
    try {
      pc.createDataChannel('hold', { negotiated: true, id: 0 });
      const lines = (native.localDescription()?.sdp ?? '').split(/\r?\n/).filter((line) => line.startsWith('a=candidate:'));
      const at = lines.map((line) => line.split(' ')).map((fields) => `${fields[4]} ${fields[5]}`);
      if (at.length !== 1 || !sameAddress(at[0].split(' ')[0], bind) || at[0].split(' ')[1] !== String(port)) {
        throw new Error(`the socket is at [${at.join(', ')}] and not at ${bind} port ${port}`);
      }
      return pc;
    } catch (error) {
      pc.close();
      connections.delete(native);
      throw error;
    }
  }

  const taken = new Set(inUse.values());
  let port = options.port;
  let holder: LibraryConnection | undefined;
  if (port !== undefined) {
    if (taken.has(port)) throw new Error(`UDP port ${port} is held by another transport of this process`);
    try {
      holder = hold(port);
    } catch (error) {
      throw new Error(`no UDP socket could be bound at ${bind} port ${port}: ${message(error)}`);
    }
  } else {
    let failure: unknown;
    for (let tries = 0; tries < CHOSEN_PORT_TRIES && !holder; tries += 1) {
      port = CHOSEN_PORTS.first + Math.floor(Math.random() * (CHOSEN_PORTS.last - CHOSEN_PORTS.first + 1));
      if (taken.has(port)) continue;
      try {
        holder = hold(port);
      } catch (error) {
        failure = error;
      }
    }
    if (!holder) throw new Error(`no UDP socket could be bound at ${bind}: ${message(failure)}`);
  }
  const bound = { address: bind, port: port! };
  /** What stands for this transport in `inUse`. */
  const self = {};
  inUse.set(self, bound.port);

  /** Who is told what happens, from `start` on. */
  let events!: TransportEvents;
  /** `stop` was called: nothing is reported and nothing is opened any more. */
  let stopped = false;
  /** `close` was called, and this is what it gave back. */
  let closing: Promise<void> | undefined;
  /** The node connections that have not ended, by their numbers. */
  const sockets = new Map<number, NodeSocket>();
  /** What gives up each of them that has not opened yet, by the same numbers. */
  const openings = new Map<number, ReturnType<typeof setTimeout>>();
  /** When `sendReliable` was last called. */
  let lastReliableAt = 0;

  const links = rtcLinks({
    connection() {
      const { native, pc } = connect(bound.port, false);
      /** Whether this connection has described itself: it does so once. */
      let described = false;
      // The library's stand-in describes nothing when it is asked to without being told what. Here it is
      // told: the answer if an offer was just set, and the offer if nothing was set or described yet.
      // Nothing else is ever asked of the library, because it ends the whole process, and throws nothing
      // that could be caught, when it is asked for a description that does not fit the state it is in.
      pc.setLocalDescription = async () => {
        const state = native.signalingState();
        if (described || (state !== 'have-remote-offer' && state !== 'stable')) {
          throw new Error(`the connection cannot describe itself ${described ? 'twice' : `while it is ${state}`}`);
        }
        described = true;
        native.setLocalDescription(state === 'have-remote-offer' ? 'answer' : 'offer');
      };
      return pc as unknown as RTCPeerConnection;
    },
    outgoing: (message) => withoutLinePrefix(withAddress(message, options.announce, bound.port)),
    incoming: asOfferToAnswerSecond,
    lingerMs: LINGER_MS,
  });

  function connectNode(node: number, address: NodeAddress): void {
    if (stopped) return;
    servers.delete(node);
    sockets.get(node)?.drop();
    sockets.delete(node);
    opened(node);
    let made: NodeSocket;
    try {
      made = nodeSocket(address.url, {
        opened: () => {
          opened(node);
          servers.set(node, stunUrl(address.url));
          events.nodeConnected(address.id, node);
        },
        frame: (bytes) => events.nodeFrame(bytes, node),
        closed: () => {
          servers.delete(node);
          if (sockets.get(node) === made) sockets.delete(node);
          opened(node);
          events.nodeDisconnected(node);
        },
      });
    } catch {
      // No connection can be made to this address at all, which is one more way of not getting connected.
      events.nodeDisconnected(node);
      return;
    }
    sockets.set(node, made);
    openings.set(node, setTimeout(() => {
      openings.delete(node);
      sockets.delete(node);
      made.drop();
      events.nodeDisconnected(node);
    }, OPEN_WAIT_MS));
  }

  /** The connection to this node has opened, or is no more: its opening is waited for no longer. */
  function opened(node: number): void {
    clearTimeout(openings.get(node));
    openings.delete(node);
  }

  function stop(): void {
    if (stopped) return;
    stopped = true;
    for (const node of [...openings.keys()]) opened(node);
    for (const socket of sockets.values()) socket.drop();
    sockets.clear();
    links.stop();
    holder?.close();
  }

  /** Whether everything handed over to be sent reliably has gone out, as far as this side can tell. */
  function isDrained(): boolean {
    for (const socket of sockets.values()) if (socket.queued() > 0) return false;
    return links.reliableQueued() === 0 && Date.now() - lastReliableAt >= LAST_WORDS_MS;
  }

  return {
    bound,

    relay: true,
    ...(options.direct ? { direct: true } : {}),
    nodeBuffered: (node) => sockets.get(node)?.queued() ?? 0,
    start(listener, settings) {
      events = listener;
      links.start(listener, settings);
    },

    connectNode,

    fetchSkyline: fetchTile,

    fetchAvatar,

    nodeConnection: (node) => (openings.has(node) ? 'connecting' : sockets.has(node) ? 'open' : undefined),

    sendNode(bytes, node = 0) {
      sockets.get(node)?.send(bytes);
    },

    disconnectNode(node = 0) {
      sockets.get(node)?.close();
    },

    openLink: links.openLink,
    closeLink: links.closeLink,
    signal: links.signal,

    sendReliable(peer, bytes) {
      lastReliableAt = Date.now();
      links.sendReliable(peer, bytes);
    },

    sendDatagram: links.sendDatagram,
    sendBlob: links.sendBlob,
    takeBlobQueues: links.takeBlobQueues,
    links: links.links,

    async drained() {
      while (!stopped && !isDrained()) await pause(LOOK_MS);
    },

    stop,

    close() {
      closing ??= (async () => {
        stop();
        const giveUpAt = Date.now() + CLOSE_WAIT_MS;
        while (connections.size > 0 && Date.now() < giveUpAt) await pause(LOOK_MS);
        inUse.delete(self);
        // The library's threads are the whole process's: they are freed with the last transport.
        if (inUse.size === 0) cleanup();
      })();
      return closing;
    },
  };
}

/**
 * `bind` as the address of one of this machine's interfaces, or a throw that says why it is not one. An
 * address that stands for every interface is refused by name, so that the refusal says what was wrong.
 */
function interfaceAddress(bind: string): string {
  const family = typeof bind === 'string' ? isIP(bind) : 0;
  if (family === 0) throw new Error(`the address to bind must be an IP address written as numbers, and '${bind}' is not`);
  const every = new BlockList();
  every.addAddress('0.0.0.0', 'ipv4');
  every.addAddress('::', 'ipv6');
  if (every.check(bind, family === 4 ? 'ipv4' : 'ipv6')) {
    throw new Error(`'${bind}' stands for every interface of this machine: name the address of one`);
  }
  for (const addresses of Object.values(networkInterfaces())) {
    for (const one of addresses ?? []) if (sameAddress(one.address, bind)) return bind;
  }
  throw new Error(`'${bind}' is not an address of an interface of this machine`);
}

/** Whether two IP addresses written as numbers are the same address, however each is written. */
function sameAddress(one: string, other: string): boolean {
  const family = isIP(one);
  if (family === 0 || family !== isIP(other)) return false;
  const kind = family === 4 ? 'ipv4' : 'ipv6';
  const list = new BlockList();
  list.addAddress(one, kind);
  return list.check(other, kind);
}

/**
 * An offer or an answer that also names `address` as a place this side is reached at, if there is one; any
 * other message as it is. The description has one section, for the channels, so its end is that section's.
 */
function withAddress(message: SignalMessage, address: string | undefined, port: number): SignalMessage {
  if (address === undefined || message.type === 'candidate' || !message.sdp) return message;
  const sdp = message.sdp.replace(/^a=end-of-candidates\r?\n/gm, '');
  return { ...message, sdp: `${sdp}a=candidate:public 1 UDP 2122317823 ${address} ${port} typ host\r\n` };
}

/** A candidate without the `a=` the library begins it with; any other message as it is. */
function withoutLinePrefix(message: SignalMessage): SignalMessage {
  if (message.type !== 'candidate' || !message.candidate?.startsWith('a=')) return message;
  return { ...message, candidate: message.candidate.slice(2) };
}

/**
 * An offer as one whose sender insists on opening the DTLS handshake itself; any other message as it is.
 *
 * An offer says `a=setup:actpass`: whoever answers chooses which side opens the handshake. The library
 * always chooses to open it itself, and does so the moment its own check of the offer's candidate has
 * succeeded, which is before its answer has reached the other side. A peer that runs tools/bot/rtc does
 * not take that first message, since it knows nothing of the sender yet, and the library says it again
 * only a second later: such a link opened after a second instead of at once. Taken as `a=setup:active`,
 * the offer makes the library answer `a=setup:passive` and wait for the other side to open the
 * handshake, which that side does once it has the answer. Either answer is one the offer allowed.
 */
function asOfferToAnswerSecond(message: SignalMessage): SignalMessage {
  if (message.type !== 'offer' || typeof message.sdp !== 'string') return message;
  return { ...message, sdp: message.sdp.replace(/^a=setup:actpass\r?$/gm, (line) => line.replace('actpass', 'active')) };
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function pause(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
