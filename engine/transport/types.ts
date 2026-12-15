// The I/O of the network: what the client state machine (mv-client-core, compiled to WASM and driven by
// the network system) cannot do itself. A transport holds the one connection to the node and one link
// to each peer, moves bytes over them and reports what happens to them. It reads none of the bytes and
// decides nothing about the protocol: the state machine decides, and the transport carries out what it
// is asked. A page's transport is made of a WebSocket and one RTCPeerConnection for each peer; a host
// brings its own.
//
// The transport finds the node by itself and keeps at it: whenever the node is not found, or the
// connection to it closes, it looks again a moment later.
//
// A link has three channels, as mv-rtc makes them: a reliable one, on which messages arrive whole and in
// the order sent; one for datagrams, which may be lost or arrive out of order; and `blob`, reliable too,
// for the bytes of content. Of `blob` a transport only moves bytes and says how many are still queued:
// whether to send more is decided in the state machine. Every message is sent as binary, and one that a
// peer sent as text is reported as its UTF-8 bytes, as mv-rtc takes it.
//
// The link rules a transport keeps are the ones mv-client-core sets for a link transport, the same ones
// apps/bot/src/links.rs keeps:
//   * after `closeLink` nothing more is reported for that link;
//   * a link that takes the offer stays ready for a second offer (the other side may have given its
//     attempt up and started again);
//   * a signal that does not fit the current link is ignored.
//
// A peer is named by its key in hex, and a node by its id in hex. Bytes that are handed over, either way,
// are the receiver's for the length of the call: whoever wants them afterwards copies them.

/**
 * What a transport reports, to the listener `Transport.start` was given. A report is made as the thing
 * happens: at any time once `start` has returned, and also from inside a call into the transport (a
 * `sendBlob` that the channel does not take ends the link and says so before it returns).
 */
export interface TransportEvents {
  /**
   * The node to sign in to is found, and `id` is the id it will have to prove. It comes before the
   * transport connects, every time it has looked for the node. The listener may throw to refuse the id:
   * the transport then connects to nothing, reports `nodeNotFound` with the error's message and looks
   * again as after any other failure to find the node.
   */
  nodeFound(id: string): void;

  /**
   * The node was not found, or `nodeFound` refused its id. `reason` says why, for a person to read. The
   * transport looks again by itself in a moment.
   */
  nodeNotFound(reason: string): void;

  /** The transport has begun to connect to the node it found. */
  nodeConnecting(): void;

  /**
   * The connection to the node is open, and `id` is the id `nodeFound` was given. What `sendNode` is given
   * goes out from now on.
   */
  nodeConnected(id: string): void;

  /** One binary message from the node, whole. A message that is not binary is dropped and not reported. */
  nodeFrame(bytes: Uint8Array): void;

  /**
   * The connection to the node has closed, or could not be opened: it comes with or without a
   * `nodeConnected` before it, and also when `disconnectNode` closed the connection. The transport looks
   * for the node again by itself in a moment.
   */
  nodeDisconnected(): void;

  /**
   * Every channel of the link to `peer` is open, so what is sent to the peer goes out from now on. It is
   * reported once for a link.
   */
  linkOpened(peer: string): void;

  /**
   * The link to `peer` ended on its own, whether it had opened or not: its connection failed or one of its
   * channels closed, it could not be set up, a `sendBlob` was not taken, or the peer started again on a link
   * that was open. It is reported once and the link is gone, so that only `openLink` makes another. It is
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
   * This client is about to go away (the page is being closed). It is the last moment to say goodbye, so
   * that peers drop the avatar at once instead of timing it out, and the transport still sends what it is
   * given while the listener runs.
   */
  leaving(): void;
}

/** The connection to the node and the links to peers, for the network system to drive. */
export interface Transport {
  /**
   * Begins: the transport looks for the node, connects to it, and reports to `events` from then on. It
   * reports nothing before this has returned. `blobLowMark` is in bytes: when the queue of a `blob` channel
   * runs down to it, the transport reports `linkBlobQueued`. Call it once.
   */
  start(events: TransportEvents, settings: { blobLowMark: number }): void;

  /** Sends one binary message to the node. While no connection to the node is open the message is dropped. */
  sendNode(bytes: Uint8Array): void;

  /**
   * Closes the connection to the node, if there is one. `nodeDisconnected` follows as for any other close,
   * and the transport looks for the node again.
   */
  disconnectNode(): void;

  /**
   * Starts a link to `peer`, in place of the one there is to that peer, if any, which is closed without a
   * report. The side that is `initiator` makes the offer and the other side waits for it. What follows is
   * reported: `linkSignal` for what the peer's transport has to hear, then `linkOpened`, or `linkClosed`
   * if the link ends first. A side that waits and for which `signal` has kept the peer's offer takes that
   * offer at once.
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
   * at once, so the two sides do not wait out a link's timeout before they try again.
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

  /** How many links there are: `open` with every channel open, and `opening` not there yet. */
  links(): { open: number; opening: number };

  /**
   * Ends the transport: it closes the connection to the node and every link, and stops looking for the
   * node. It reports nothing from then on, also not what this closes.
   */
  stop(): void;
}
