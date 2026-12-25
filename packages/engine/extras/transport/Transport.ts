// The I/O of the network: what the client state machine (mv-client-core, compiled to WASM and driven by
// the network system) cannot do itself. A transport holds the connections to the nodes and one link
// to each peer, moves bytes over them and reports what happens to them. It reads none of the bytes and
// decides nothing about the protocol: the state machine decides, and the transport carries out what it
// is asked. A page's transport is made of a WebSocket and one RTCPeerConnection for each peer; a host
// brings its own.
//
// How a transport comes to its nodes is one of two ways, and a transport keeps to one of them.
//
//   * It finds its node by itself and keeps at it, which is what a page's does: whenever the node is not
//     found, or the connection to it closes, it looks again a moment later, or at once if it is told that
//     there is nothing to wait for (`TransportEvents.nodeDisconnected`). It has one node connection, and
//     that is number 0.
//   * It is told (`Transport.connectNode`), which is what a host's does, whose nodes are named on its
//     command line. It looks for nothing: it connects when it is asked, says once how each connection
//     ended, and whoever drives it decides whether and when to connect again. It has as many node
//     connections as it is asked for, each under the number it was asked for with.
//
// A link has three channels, as mv-rtc makes them: a reliable one, on which messages arrive whole and in
// the order sent; one for datagrams, which may be lost or arrive out of order; and `blob`, reliable too,
// for the bytes of content. Of `blob` a transport only moves bytes and says how many are still queued:
// whether to send more is decided in the state machine. Every message is sent as binary, and one that a
// peer sent as text is reported as its UTF-8 bytes, as mv-rtc takes it. A page's link has a fourth channel, for
// voice, which is not meant where this file says every channel: a link is open, and stays so, without it.
//
// The link rules a transport keeps are the ones mv-client-core sets for a link transport, the same ones
// tools/bot/src/links.rs keeps:
//   * after `closeLink` nothing more is reported for that link;
//   * a link that takes the offer stays ready for a second offer (the other side may have given its
//     attempt up and started again);
//   * a signal that does not fit the current link is ignored.
//
// A peer is whoever a node introduces, and signalling costs it nothing. So a transport bounds what a peer
// can make it keep or make with signalling alone: it takes only so many candidates for a link and none
// that is too long to be one, and it makes only so many links to one peer in a given time. What is beyond
// that is ignored, or, where a link was asked for, reported as a link that ended.
//
// A peer is named by its key in hex, and a node by its id in hex. A node connection is named by a small
// whole number, the one the state machine knows it by; wherever that number is left out, it is 0. Bytes
// that are handed over, either way, are the receiver's for the length of the call: whoever wants them
// afterwards copies them.

import type { VoiceChannels } from '../voice/VoiceNetwork';
import type { AvatarAnswer, AvatarRequest } from './TransportAvatars';
import type { SkylineAnswer } from './TransportSkyline';
import type { ReachHost } from './TransportSockets';
import type { Area } from '../world/WorldList';

/** Where a node is: the id it has to prove, as 64 hex digits, and its WebSocket address. */
export interface NodeAddress {
  id: string;
  url: string;
}

/**
 * What a transport reports, to the listener `Transport.start` was given. A report is made as the thing
 * happens: at any time once `start` has returned, and also from inside a call into the transport (a
 * `sendBlob` that the channel does not take ends the link and says so before it returns).
 */
export interface TransportEvents {
  /**
   * The node to sign in to is found: `id` is the id it will have to prove, and `url` its WebSocket address, without which
   * nothing can be fetched from it (`fetchAvatar`). This and the two reports
   * after it are made only by a transport that finds its node by itself. It comes before the
   * transport connects, every time it has looked for the node. The listener may throw to refuse the id:
   * the transport then connects to nothing, reports `nodeNotFound` with the error's message and looks
   * again as after any other failure to find the node.
   */
  nodeFound(id: string, url?: string): void;

  /**
   * The node was not found, `nodeFound` refused its id, or no connection can be made to its address at all
   * (one that is not a ws: or wss: address). `reason` says why, for a person to read. The transport looks
   * again by itself in a moment.
   */
  nodeNotFound(reason: string): void;

  /** The transport has begun to connect to the node it found. */
  nodeConnecting(): void;

  /**
   * The node connection `node` is open, and `id` is the id `nodeFound` or `connectNode` was given for it.
   * What `sendNode` is given for that connection goes out from now on.
   */
  nodeConnected(id: string, node?: number): void;

  /**
   * One binary message from the node at connection `node`, whole. A message that is not binary is dropped
   * and not reported.
   */
  nodeFrame(bytes: Uint8Array, node?: number): void;

  /**
   * The node connection `node` has closed, or could not be opened: it comes with or without a
   * `nodeConnected` before it, and also when `disconnectNode` closed the connection. It comes once for a
   * connection. A transport that finds its node by itself looks for it again in a moment, or at once if
   * this returns true, which says that the node is there and only has to be spoken to otherwise. One that was
   * told with `connectNode` does nothing more for that number until it is told again, whatever this returns.
   */
  nodeDisconnected(node?: number): boolean | void;

  /**
   * Every channel of the link to `peer` is open, so what is sent to the peer goes out from now on. It is
   * reported once for a link.
   */
  linkOpened(peer: string): void;

  /**
   * The link to `peer` ended on its own, whether it had opened or not: its connection failed or one of its
   * channels closed, it could not be set up or was not made because too many were made for the peer of
   * late, a `sendBlob` was not taken, or the peer started again on a link that was open. It is reported once and the link is gone, so that only `openLink` makes another. It is
   * never reported for a link that `closeLink` closed or that `openLink` replaced.
   */
  linkClosed(peer: string): void;

  /**
   * This side's transport has something to tell the one at `peer` about the link they are making: a
   * description of its end, or a way to reach it. `payload` is to be carried to the peer, whose transport
   * takes it with `signal`. Only the two transports read it.
   */
  linkSignal(peer: string, payload: Uint8Array): void;

  /** One message from `peer` on the reliable channel of its link. */
  linkReliable(peer: string, bytes: Uint8Array): void;

  /** One datagram from `peer`. */
  linkDatagram(peer: string, bytes: Uint8Array): void;

  /** One message from `peer` on the `blob` channel of its link. */
  linkBlob(peer: string, bytes: Uint8Array): void;

  /**
   * The queue of the `blob` channel to `peer` has run down to the mark `Transport.start` was given, and
   * holds `queued` bytes that are not sent yet. It is reported only for a link that is open. This is one
   * of the two moments at which the state machine hears of a queue; the other is after the channel was
   * written to (see `Transport.takeBlobQueues`).
   */
  linkBlobQueued(peer: string, queued: number): void;

  /**
   * This client is about to go away, as far as the transport is the one to notice: a page's transport
   * reports it when its page is being closed. It is the last moment to say goodbye, so that peers drop
   * the figure at once instead of timing it out, and the transport still sends what it is given while the
   * listener runs. A transport that cannot notice, as a host's, never reports it: whoever ends such a
   * client says goodbye before it stops the transport.
   */
  leaving(): void;
}

/** The connections to the nodes and the links to peers, for the network system to drive. */
export interface Transport {
  /** Opt in to the shared WebRTC and encrypted relay driver. */
  readonly relay?: true;

  /**
   * Also try direct links to players and to hosts that are reached through a node, exposing addresses to those peers.
   * Links to standalone hosts go through no node regardless of this test option.
   */
  readonly direct?: boolean;
  /**
   * Opens a WebSocket at the address of a standalone host, for the link of a visitor (./TransportSockets). Without it links
   * to such hosts use WebRTC.
   */
  readonly reachHost?: ReachHost;
  /** Explicit node list when supplied by the transport itself. */
  readonly nodes?: readonly NodeAddress[];
  /** The areas of the world whose list `nodes` is, if it has any (../world/WorldList). Only with `nodes`. */
  readonly areas?: readonly Area[];
  /**
   * Begins: the transport reports to `events` from now on, and one that finds its node by itself begins
   * to look for it. It reports nothing before this has returned. `blobLowMark` is in bytes: when the queue
   * of a `blob` channel runs down to it, the transport reports `linkBlobQueued`. Call it once.
   */
  start(events: TransportEvents, settings: { blobLowMark: number }): void;

  /**
   * Connects to the node at `address`, as the node connection `node`. Only a transport that is told its
   * nodes has this member, and it is called after `start`. What follows is reported with that number:
   * `nodeConnected` with `address.id` once the connection is open, `nodeFrame` for what arrives, and
   * `nodeDisconnected`, once, when the connection has closed or could not be opened. An address that no
   * connection can be made to is reported in that way too, and is not thrown. The report may come before
   * this has returned. After it the transport does nothing more for that number until this is called
   * again. A call for a number whose connection has not ended replaces that connection, which is closed
   * without a report.
   */
  connectNode?(node: number, address: NodeAddress): void;

  /**
   * Asks the node at `address` over plain HTTP for `path`, a tile of previews (`fetch-skyline` of the state
   * machine), at the address of its WebSocket with `http://` for `ws://` and `https://` for `wss://`, sending
   * `If-None-Match: etag` if `etag` is not empty, and gives the status, the `ETag` and the body that came
   * (./TransportSkyline). It fails for a request that got no answer or was aborted with `signal`. It needs no
   * connection to the node. A transport without it sees no previews from afar: each request counts as failed.
   */
  fetchSkyline?(address: NodeAddress, path: string, etag: string, signal: AbortSignal): Promise<SkylineAnswer>;

  /**
   * Asks the node at `address` for an avatar file, a block's exterior or a list of blocks (`fetch-avatar`, `fetch-exterior`
   * and `fetch-list` of the state machine), as `fetchSkyline` does for a tile (./TransportAvatars). A transport without it has
   * no file from any node: each request counts as failed.
   */
  fetchAvatar?(address: NodeAddress, request: AvatarRequest): Promise<AvatarAnswer>;

  /**
   * Asks the cache in front of a node for one of those. The node named its `address`, which the state machine has looked
   * at no further than for its form. Without it every file comes from a node itself.
   */
  readonly fetchCached?: (address: string, request: AvatarRequest) => Promise<AvatarAnswer>;

  /**
   * Sends one binary message to the node at connection `node`. While that connection is not open the
   * message is dropped.
   */
  sendNode(bytes: Uint8Array, node?: number): void;

  /** Bytes queued locally on a node WebSocket. */
  nodeBuffered?(node: number): number;

  /**
   * Closes the node connection `node`, if there is one. What it was given to send before goes out first.
   * `nodeDisconnected` follows as for any other close.
   */
  disconnectNode(node?: number): void;

  /**
   * Starts a link to `peer`, in place of the one there is to that peer, if any, which is closed without a
   * report. The side that is `initiator` makes the offer and the other side waits for it. What follows is
   * reported: `linkSignal` for what the peer's transport has to hear, then `linkOpened`, or `linkClosed`
   * if the link ends first. A side that waits and for which `signal` has kept the peer's offer takes that
   * offer at once. If more links to the peer were made of late than the transport makes for one peer, none
   * is made now: `linkClosed` is reported before this returns, and a moment later a link can be asked for
   * again.
   */
  openLink(peer: string, initiator: boolean): void;

  /** Closes the link to `peer`, if there is one, without a report: nothing more is reported for that link. */
  closeLink(peer: string): void;

  /**
   * Takes what the transport at `peer` reported with `linkSignal`. A payload that cannot be read, that comes
   * while there is no link to the peer, or that does not fit the link there is, is ignored.
   *
   * A second offer for a link that waits for one says that the peer gave its attempt up and started again.
   * If the link has not opened yet, the transport replaces it without a report and takes the new offer. If
   * the link is open, the transport ends it and reports `linkClosed` before this returns, and keeps the
   * offer for a few seconds: the `openLink` that follows the report makes a link that takes the kept offer
   * at once, so the two sides do not wait out a link's timeout before they try again. A second offer that
   * would have the transport make more links to the peer than it makes for one peer in a given time is
   * ignored, and so is every candidate beyond the number a link takes.
   */
  signal(peer: string, payload: Uint8Array): void;

  /**
   * Sends one message to `peer` on the reliable channel of its link. It is dropped while there is no link
   * to the peer or the channel is not open. A message that is lost on an open link shows as the link closing.
   */
  sendReliable(peer: string, bytes: Uint8Array): void;

  /**
   * Sends one datagram to `peer`. It may not arrive, and it is dropped here while there is no link to the
   * peer, or its channel is not open or is full: the next one replaces it.
   */
  sendDatagram(peer: string, bytes: Uint8Array): void;

  /**
   * Sends one message to `peer` on the `blob` channel of its link, and nothing while the link is not open.
   * The caller sends only what it counts the channel to have room for. If the channel does not take the
   * message, the peer would take the gap for a broken protocol, so the transport ends the link instead and
   * reports `linkClosed` before this returns.
   */
  sendBlob(peer: string, bytes: Uint8Array): void;

  /**
   * For each `blob` channel that was written to since the last call, the peer and the bytes its queue
   * still holds; undefined if none was written to. A channel whose link is no longer open is left out, so
   * the list can be empty.
   */
  takeBlobQueues(): [peer: string, queued: number][] | undefined;

  /** The channels two pages agree on voice over, one on each link that has it. A host's transport has none. */
  readonly voice?: VoiceChannels;

  /** How many links there are: `open` with every channel open, and `opening` not there yet. */
  links(): { open: number; opening: number };

  /**
   * Done when everything `sendNode` and `sendReliable` were given so far has gone out, or will not go
   * out any more because its connection or link has ended. It is how whoever is about to stop the
   * transport knows that a goodbye it handed over is on its way. A transport whose connections send what
   * they hold before they close, whatever `stop` does to them, may leave this member out.
   */
  drained?(): Promise<void>;

  /**
   * Ends the transport: it closes every node connection and every link, and stops looking for a node. It
   * reports nothing from then on, also not what this closes.
   */
  stop(): void;
}
