// The page's transport: the I/O of the network as a browser does it (see ./types for what a transport is
// and promises). It holds the WebSocket to the node and one RTCPeerConnection per peer, reports what
// arrives on them and carries out what it is asked. It decides nothing about the protocol.
//
// The link rules it keeps are the ones mv-client-core sets for a link transport, the same ones
// apps/bot/src/links.rs keeps for the Rust transport:
//   * after `closeLink` nothing more is reported for that link;
//   * a link that takes the offer stays ready for a second offer (the other side may have given
//     its attempt up and started again);
//   * a signal that does not fit the current link is ignored.
//
// A link has three channels, as mv-rtc makes them: `ctl`, which is the reliable one, `pose` for the
// datagrams, and `blob` for the bytes of content. Of `blob` this file only moves bytes and reports how
// many are still queued; whether to send more is decided in the state machine (see *Content* in
// crates/client-web).
//
// What only a browser has is named in few places: the page's address and a request in `findNode`, the
// browser's storage in `browserSeed`, the page going away in `onLeaving`, and the two lines that make a
// WebSocket and an RTCPeerConnection. Everything else here works on what those give.

import type { Transport, TransportEvents } from './types';

/** Where a node is: the id it must prove, and its WebSocket address. */
interface NodeAddress {
  id: string;
  url: string;
}

type SignalMessage =
  | { type: 'offer' | 'answer'; sdp: string }
  | ({ type: 'candidate' } & RTCIceCandidateInit);

interface Link {
  peer: string;
  initiator: boolean;
  pc: RTCPeerConnection;
  ctl: RTCDataChannel;
  pose: RTCDataChannel;
  blob: RTCDataChannel;
  /** All three channels opened and the listener was told. */
  opened: boolean;
  /** An offer has been taken (only on the side that takes the offer). */
  offered: boolean;
  /** The other side's description is set, so its candidates can be added. */
  remoteSet: boolean;
  /** Candidates that arrived before the description. */
  candidates: RTCIceCandidateInit[];
}

/** How long after the node was not found, or the connection to it closed, the node is looked for again. */
const RECONNECT_MS = 2000;
/**
 * How long an offer kept for the state machine's next attempt at a link stays usable: its delay before it
 * tries again (`link_retry_ms`, two seconds) and three more, as in apps/bot/src/bot.rs.
 */
const KEEP_OFFER_MS = 5000;
const text = new TextEncoder();
const fromText = new TextDecoder();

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
  /** The mark `start` was given: how low the queue of a `blob` channel runs before the channel says so. */
  let blobLowMark = 0;
  let socket: WebSocket | null = null;
  /** The wait before the node is looked for again, while there is one. */
  let redial: ReturnType<typeof setTimeout> | undefined;
  /** Takes the listener for the page going away off again, once `start` has put it on. */
  let unhook: (() => void) | undefined;
  /** `stop` was called: nothing is reported and nothing is opened any more. */
  let stopped = false;
  const links = new Map<string, Link>();
  /**
   * An offer that ended an open link, and when it came, kept for the link the state machine opens next.
   * Ending the link makes the state machine report the peer left, so that report must not drop the offer.
   */
  const keptOffers = new Map<string, { offer: SignalMessage; at: number }>();
  /** The peers whose `blob` channel was written to since `takeBlobQueues` was last asked. */
  const wrote = new Set<string>();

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
    const ws = new WebSocket(address.url);
    ws.binaryType = 'arraybuffer';
    socket = ws;
    ws.onopen = () => events.nodeConnected(address.id);
    ws.onmessage = (event) => {
      if (event.data instanceof ArrayBuffer) events.nodeFrame(new Uint8Array(event.data));
    };
    ws.onclose = () => {
      if (socket === ws) socket = null;
      events.nodeDisconnected();
      if (!stopped) redial = setTimeout(dial, RECONNECT_MS);
    };
  }

  // ---- links ----

  function openLink(peer: string, initiator: boolean): void {
    if (stopped) return;
    dropLink(peer);
    const pc = new RTCPeerConnection();
    // All three channels are agreed in advance (the labels and ids are mv-rtc's), so neither side waits
    // for the other to announce them. `ctl` and `blob` are reliable and ordered, which is what a channel
    // is when nothing else is asked for.
    const ctl = pc.createDataChannel('ctl', { negotiated: true, id: 0 });
    const pose = pc.createDataChannel('pose', { negotiated: true, id: 1, ordered: false, maxRetransmits: 0 });
    const blob = pc.createDataChannel('blob', { negotiated: true, id: 2 });
    ctl.binaryType = 'arraybuffer';
    pose.binaryType = 'arraybuffer';
    blob.binaryType = 'arraybuffer';
    // The channel says when its queue has run down to the state machine's own mark, and not before.
    blob.bufferedAmountLowThreshold = blobLowMark;
    const link: Link = { peer, initiator, pc, ctl, pose, blob, opened: false, offered: false, remoteSet: false, candidates: [] };
    links.set(peer, link);
    const current = () => links.get(peer) === link;

    pc.onicecandidate = (event) => {
      if (current() && event.candidate) signal(link, { type: 'candidate', ...event.candidate.toJSON() });
    };
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'failed' || pc.connectionState === 'closed') failLink(link);
    };
    const channelOpened = () => {
      if (!current() || link.opened) return;
      if (ctl.readyState !== 'open' || pose.readyState !== 'open' || blob.readyState !== 'open') return;
      link.opened = true;
      events.linkOpened(peer);
    };
    for (const channel of [ctl, pose, blob]) {
      channel.onopen = channelOpened;
      channel.onclose = () => failLink(link);
    }
    ctl.onmessage = (event) => {
      if (current()) events.linkReliable(peer, messageBytes(event.data));
    };
    pose.onmessage = (event) => {
      if (current()) events.linkDatagram(peer, messageBytes(event.data));
    };
    blob.onmessage = (event) => {
      // A binary message is not copied here: the listener is handed a view of it as it arrived.
      if (current()) events.linkBlob(peer, messageBytes(event.data));
    };
    blob.onbufferedamountlow = () => {
      if (current() && link.opened) events.linkBlobQueued(peer, blob.bufferedAmount);
    };

    if (initiator) {
      void describe(link);
    } else {
      const kept = keptOffers.get(peer);
      keptOffers.delete(peer);
      if (kept && Date.now() - kept.at < KEEP_OFFER_MS) {
        void takeDescription(link, kept.offer as RTCSessionDescriptionInit);
      }
    }
  }

  /** Closes a link without a report: the state machine asked, or the link is being replaced. */
  function dropLink(peer: string): void {
    const link = links.get(peer);
    if (!link) return;
    links.delete(peer);
    link.pc.close();
  }

  /** A link ended on its own: report it, once. */
  function failLink(link: Link): void {
    if (links.get(link.peer) !== link) return;
    dropLink(link.peer);
    events.linkClosed(link.peer);
  }

  /** Reports one signalling payload for the peer, which reaches it through the state machine and the node. */
  function signal(link: Link, message: SignalMessage | RTCSessionDescription): void {
    events.linkSignal(link.peer, text.encode(JSON.stringify(message)));
  }

  /** Makes this side's description (the offer, or the answer to the offer just set) and sends it. */
  async function describe(link: Link): Promise<void> {
    try {
      await link.pc.setLocalDescription();
      if (links.get(link.peer) === link && link.pc.localDescription) signal(link, link.pc.localDescription);
    } catch {
      failLink(link);
    }
  }

  async function takeDescription(link: Link, description: RTCSessionDescriptionInit): Promise<void> {
    if (description.type === 'offer') link.offered = true;
    try {
      await link.pc.setRemoteDescription(description);
      link.remoteSet = true;
      for (const candidate of link.candidates.splice(0)) void link.pc.addIceCandidate(candidate).catch(() => {});
      if (description.type === 'offer') await describe(link);
    } catch {
      failLink(link);
    }
  }

  function takeSignal(peer: string, bytes: Uint8Array): void {
    const link = links.get(peer);
    if (!link) return;
    let message: SignalMessage;
    try {
      message = JSON.parse(fromText.decode(bytes));
    } catch {
      return;
    }
    // A peer may send anything that can be read: what is no object at all says nothing about a link.
    if (typeof message !== 'object' || message === null) return;
    switch (message.type) {
      case 'offer':
        if (link.initiator) return;
        if (!link.offered) {
          void takeDescription(link, message);
        } else if (!link.opened) {
          // The other side started again before this link opened. The state machine has seen
          // nothing of it, so replace it quietly and answer the new offer.
          openLink(peer, false);
          void takeDescription(links.get(peer)!, message);
        } else {
          // The other side started again on a link the state machine is using. It must start
          // again too; keep the offer for when it does. Offers nobody came for are dropped here, so
          // that the peers that have gone leave nothing behind.
          for (const [other, kept] of keptOffers) {
            if (Date.now() - kept.at >= KEEP_OFFER_MS) keptOffers.delete(other);
          }
          keptOffers.set(peer, { offer: message, at: Date.now() });
          failLink(link);
        }
        break;
      case 'answer':
        // An answer to an earlier attempt finds no offer waiting and is ignored.
        if (link.initiator && link.pc.signalingState === 'have-local-offer') void takeDescription(link, message);
        break;
      case 'candidate':
        if (!message.candidate) return;
        if (link.remoteSet) void link.pc.addIceCandidate(message).catch(() => {});
        else link.candidates.push(message);
        break;
    }
  }

  function send(channel: RTCDataChannel | undefined, bytes: Uint8Array): void {
    if (channel?.readyState !== 'open') return;
    try {
      channel.send(bytes as Uint8Array<ArrayBuffer>);
    } catch {
      // A full buffer or a channel closing under us: a pose is replaced by the next one, and a
      // lost reliable message shows up as the link closing.
    }
  }

  return {
    start(listener, settings) {
      events = listener;
      blobLowMark = settings.blobLowMark;
      unhook = onLeaving(() => events.leaving());
      void dial();
    },

    sendNode(bytes) {
      if (socket && socket.readyState === socket.OPEN) socket.send(bytes as Uint8Array<ArrayBuffer>);
    },

    disconnectNode() {
      socket?.close();
    },

    openLink,
    closeLink: dropLink,
    signal: takeSignal,

    sendReliable(peer, bytes) {
      send(links.get(peer)?.ctl, bytes);
    },

    sendDatagram(peer, bytes) {
      send(links.get(peer)?.pose, bytes);
    },

    // The state machine sends only what it counts the channel to have room for, so the channel takes it;
    // if it does not, the message is lost and the peer would take the gap for a broken protocol, so the
    // link is closed instead.
    sendBlob(peer, bytes) {
      const link = links.get(peer);
      if (!link?.opened) return;
      try {
        link.blob.send(bytes as Uint8Array<ArrayBuffer>);
        wrote.add(peer);
      } catch {
        failLink(link);
      }
    },

    takeBlobQueues() {
      if (wrote.size === 0) return undefined;
      const queues: [peer: string, queued: number][] = [];
      for (const peer of wrote) {
        const link = links.get(peer);
        if (link?.opened) queues.push([peer, link.blob.bufferedAmount]);
      }
      wrote.clear();
      return queues;
    },

    links() {
      let opening = 0;
      for (const link of links.values()) if (!link.opened) opening += 1;
      return { open: links.size - opening, opening };
    },

    stop() {
      stopped = true;
      clearTimeout(redial);
      unhook?.();
      if (socket) {
        // Taken off first, so that the close this causes is not reported and is not followed by a new look.
        socket.onopen = socket.onmessage = socket.onclose = null;
        socket.close();
        socket = null;
      }
      for (const peer of [...links.keys()]) dropLink(peer);
      keptOffers.clear();
      wrote.clear();
    },
  };
}

/**
 * The bytes of a message as a channel of a link delivered it. Every message is to be sent as binary, and
 * arrives as a buffer. One sent as text is taken for its UTF-8 bytes, as mv-rtc takes it (see *The three
 * channels* in crates/rtc), and the state machine makes of them what it makes of any bytes. A text must
 * never reach `new Uint8Array` as it is: that reads it as a number and makes that many bytes, so ten
 * characters from any peer a node introduces would take a gigabyte of the tab, which a tab cannot give back.
 */
function messageBytes(data: unknown): Uint8Array {
  return data instanceof ArrayBuffer ? new Uint8Array(data) : text.encode(String(data));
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
