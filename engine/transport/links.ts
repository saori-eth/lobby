// The links of a transport: one RTCPeerConnection for each peer, as a browser has it and as a host in
// Node has it too (see ./types for what a transport is and promises). This file holds what is the same
// for both. What differs is handed in as an `RtcPlatform`: who makes a connection, and how a signalling
// message is adjusted on its way out and on its way in.
//
// The link rules kept here are the ones mv-client-core sets for a link transport, the same ones
// apps/bot/src/links.rs keeps for the Rust transport:
//   * after `closeLink` nothing more is reported for that link;
//   * a link that takes the offer stays ready for a second offer (the other side may have given
//     its attempt up and started again);
//   * a signal that does not fit the current link is ignored.
//
// A peer is whoever a node introduces, and signalling costs it nothing, so what a peer can make this
// side keep or make with signalling alone is bounded here, whatever the peer sends and however fast:
//   * a link takes only so many candidates of its peer, each only so long (`MAX_CANDIDATES`,
//     `MAX_CANDIDATE_BYTES`), and ignores the rest;
//   * only so many connections are made for one peer in a given time (`CONNECTIONS_AT_ONCE`,
//     `CONNECTION_EVERY_MS`), whether the state machine asks for the link or an offer replaces it.
//
// A link has three channels, as mv-rtc makes them: `ctl`, which is the reliable one, `pose` for the
// datagrams, and `blob` for the bytes of content. Of `blob` this file only moves bytes and reports how
// many are still queued; whether to send more is decided in the state machine (see *Content* in
// crates/client-web).
//
// A signalling payload is JSON, in the shapes crates/rtc documents: an offer or an answer is what
// `JSON.stringify(pc.localDescription)` gives, and a candidate is
// `JSON.stringify({type: "candidate", ...event.candidate.toJSON()})`.

import type { Transport, TransportEvents } from './types';

/** One signalling message, as it is read from a payload and as it is written into one. */
export type SignalMessage =
  | { type: 'offer' | 'answer'; sdp: string }
  | ({ type: 'candidate' } & RTCIceCandidateInit);

/**
 * What the links need of the place they run in. A connection it makes has to behave as a browser's
 * RTCPeerConnection does in the members this file uses, and in this above all: `setLocalDescription()`
 * without an argument makes the offer, or the answer to the offer that was just set, and nothing is
 * described or gathered before it is called.
 */
export interface RtcPlatform {
  /**
   * Makes the connection of one link, with no channel on it yet. If it throws, the link ends before it
   * began, which is reported as `linkClosed`.
   */
  connection(): RTCPeerConnection;

  /**
   * Adjusts a message this side is about to signal, and returns what is sent in its place. Left out, a
   * message is sent as the connection gave it.
   */
  outgoing?(message: SignalMessage): SignalMessage;

  /**
   * Adjusts a message the peer signalled, before the link looks at it, and returns what is taken in its
   * place. Left out, a message is taken as it was read.
   */
  incoming?(message: SignalMessage): SignalMessage;

  /**
   * How long the connection of a link that this side closed is kept for the peer to close it first, in
   * milliseconds. The link is gone for everybody else from the moment it is closed: nothing is reported
   * of it and nothing is sent on it. Its connection is closed when the peer has closed it, when a link to
   * the same peer is begun, when the links are stopped, or after this time, whichever comes first. Left
   * out, a connection is closed at once.
   */
  lingerMs?: number;
}

/** What links report: the reports of `TransportEvents` that are about a link. */
export type LinkEvents = Pick<
  TransportEvents,
  'linkOpened' | 'linkClosed' | 'linkSignal' | 'linkReliable' | 'linkDatagram' | 'linkBlob' | 'linkBlobQueued'
>;

/**
 * The half of a `Transport` that is about links, each member with the promise ./types gives for it, and
 * a start and a stop of its own.
 */
export interface Links
  extends Pick<
    Transport,
    'openLink' | 'closeLink' | 'signal' | 'sendReliable' | 'sendDatagram' | 'sendBlob' | 'takeBlobQueues' | 'links'
  > {
  /**
   * Says who is told what happens to the links, and the mark of `Transport.start`: how low the queue of
   * a `blob` channel runs before the channel says so, in bytes. Call it once, before any other member.
   */
  start(events: LinkEvents, settings: { blobLowMark: number }): void;

  /**
   * How many bytes the reliable channels of all links together still hold to send. A channel that is not
   * open counts as none: what it held will not go out any more.
   */
  reliableQueued(): number;

  /** Closes every link without a report. Nothing is reported and no link is opened from then on. */
  stop(): void;
}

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
  /** How many candidates of the peer the link has taken so far, those that still wait among them. */
  taken: number;
}

/**
 * How long an offer kept for the state machine's next attempt at a link stays usable: its delay before it
 * tries again (`link_retry_ms`, two seconds) and three more, as in apps/bot/src/bot.rs.
 */
const KEEP_OFFER_MS = 5000;
/**
 * The longest signalling payload that is taken for a candidate, in bytes. A candidate is one line of a
 * description with a few short members around it, some 200 to 350 bytes as a browser writes it; a payload
 * may be sixteen thousand (`MAX_SIGNAL_PAYLOAD_LEN` in crates/proto).
 */
const MAX_CANDIDATE_BYTES = 1024;
/**
 * How many candidates a link takes of its peer in all, whether they come before its description or after.
 * A peer tells one for each way each of its addresses can be reached, which is a dozen or two on a
 * machine with many interfaces. Those beyond are ignored: a link that could have opened has an address
 * that works among the first.
 */
const MAX_CANDIDATES = 64;
/**
 * How many connections are made for one peer in a row, and how long it takes until one more may be made,
 * in milliseconds. A connection is the costly thing here: it is made and torn down in the library beneath,
 * which takes far longer to give one back than a peer takes to ask for the next. An honest peer starts a
 * link again when its attempt has failed and its state machine has waited out `link_retry_ms`, two
 * seconds, so it never asks for more than one in that time; the few at once are for the starts that do
 * follow each other closely, as when a peer starts again on a link that was open.
 */
const CONNECTIONS_AT_ONCE = 4;
const CONNECTION_EVERY_MS = 2000;
const text = new TextEncoder();
const fromText = new TextDecoder();

/** Makes the links of a transport on `platform`. They do nothing until they are started. */
export function rtcLinks(platform: RtcPlatform): Links {
  /** Who is told what happens, from `start` on. */
  let events!: LinkEvents;
  /** The mark `start` was given: how low the queue of a `blob` channel runs before the channel says so. */
  let blobLowMark = 0;
  /** `stop` was called: nothing is reported and nothing is opened any more. */
  let stopped = false;
  const links = new Map<string, Link>();
  /**
   * An offer that ended an open link, and when it came, kept for the link the state machine opens next.
   * Ending the link makes the state machine report the peer left, so that report must not drop the offer.
   */
  const keptOffers = new Map<string, { offer: SignalMessage; at: number }>();
  /** The connections that are kept for their peer to close first (`RtcPlatform.lingerMs`), at most one for a peer. */
  const lingering = new Map<string, { link: Link; timer: ReturnType<typeof setTimeout> }>();
  /** The peers whose `blob` channel was written to since `takeBlobQueues` was last asked. */
  const wrote = new Set<string>();
  /**
   * For each peer a connection was made for of late, the moment from which it has all of
   * `CONNECTIONS_AT_ONCE` again. Each connection made moves it `CONNECTION_EVERY_MS` on. A peer whose
   * moment has passed is forgotten, so that the peers that have gone leave nothing behind.
   */
  const wholeAgainAt = new Map<string, number>();

  /**
   * Whether one more connection may be made for `peer` now, and if so, counts it as made. It may not when
   * that would be more than `CONNECTIONS_AT_ONCE` on top of the one every `CONNECTION_EVERY_MS` allows.
   */
  function mayConnect(peer: string): boolean {
    const now = Date.now();
    for (const [other, at] of wholeAgainAt) if (at <= now) wholeAgainAt.delete(other);
    const at = Math.max(wholeAgainAt.get(peer) ?? now, now) + CONNECTION_EVERY_MS;
    if (at - now > CONNECTIONS_AT_ONCE * CONNECTION_EVERY_MS) return false;
    wholeAgainAt.set(peer, at);
    return true;
  }

  /** Makes the connection of a link and its three channels, or throws and leaves nothing behind. */
  function connect(): { pc: RTCPeerConnection; ctl: RTCDataChannel; pose: RTCDataChannel; blob: RTCDataChannel } {
    const pc = platform.connection();
    try {
      // All three channels are agreed in advance (the labels and ids are mv-rtc's), so neither side waits
      // for the other to announce them. `ctl` and `blob` are reliable and ordered, which is what a channel
      // is when nothing else is asked for.
      const ctl = pc.createDataChannel('ctl', { negotiated: true, id: 0 });
      const pose = pc.createDataChannel('pose', { negotiated: true, id: 1, ordered: false, maxRetransmits: 0 });
      const blob = pc.createDataChannel('blob', { negotiated: true, id: 2 });
      return { pc, ctl, pose, blob };
    } catch (error) {
      pc.close();
      throw error;
    }
  }

  function openLink(peer: string, initiator: boolean): void {
    if (stopped) return;
    dropLink(peer);
    // A peer that has had every connection it is allowed for now gets no link: this one ends before it
    // began. The state machine tries again after its own wait, by when one more is allowed.
    if (!mayConnect(peer)) {
      events.linkClosed(peer);
      return;
    }
    begin(peer, initiator);
  }

  /** Makes the link to `peer`, to whom there is none, with a connection that `mayConnect` has counted. */
  function begin(peer: string, initiator: boolean): void {
    // Two connections between the same two addresses get in each other's way, so the last one goes first.
    endLingering(peer);
    let made: ReturnType<typeof connect>;
    try {
      made = connect();
    } catch {
      // The link could not be set up at all: it ends before it began, and that is reported as any other end.
      events.linkClosed(peer);
      return;
    }
    const { pc, ctl, pose, blob } = made;
    ctl.binaryType = 'arraybuffer';
    pose.binaryType = 'arraybuffer';
    blob.binaryType = 'arraybuffer';
    // The channel says when its queue has run down to the state machine's own mark, and not before.
    blob.bufferedAmountLowThreshold = blobLowMark;
    const link: Link = { peer, initiator, pc, ctl, pose, blob, opened: false, offered: false, remoteSet: false, candidates: [], taken: 0 };
    links.set(peer, link);
    const current = () => links.get(peer) === link;

    pc.onicecandidate = (event) => {
      if (current() && event.candidate) signal(link, { type: 'candidate', ...event.candidate.toJSON() });
    };
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'failed' || pc.connectionState === 'closed') failLink(link);
    };
    // The three channels are all a link has. A peer that opens one of its own breaks the protocol, and what
    // it sends there would have to be taken in and thrown away for as long as the link stands.
    pc.ondatachannel = () => failLink(link);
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

  /**
   * Closes a link without a report and leaves its connection to the peer to close first, as
   * `RtcPlatform.lingerMs` says.
   */
  function leaveLink(peer: string): void {
    const link = links.get(peer);
    if (!link || platform.lingerMs === undefined) return dropLink(peer);
    links.delete(peer);
    endLingering(peer);
    lingering.set(peer, { link, timer: setTimeout(() => endLingering(peer), platform.lingerMs) });
  }

  /** Closes the connection that is kept for `peer` to close first, if there is one. */
  function endLingering(peer: string): void {
    const kept = lingering.get(peer);
    if (!kept) return;
    lingering.delete(peer);
    clearTimeout(kept.timer);
    kept.link.pc.close();
  }

  /** A link ended on its own: report it, once. One that this side had closed already is only let go. */
  function failLink(link: Link): void {
    if (lingering.get(link.peer)?.link === link) endLingering(link.peer);
    if (links.get(link.peer) !== link) return;
    dropLink(link.peer);
    events.linkClosed(link.peer);
  }

  /** Reports one signalling payload for the peer, which reaches it through the state machine and the node. */
  function signal(link: Link, message: SignalMessage | RTCSessionDescription): void {
    // A platform that adjusts nothing has the message written as the connection gave it. One that does is
    // handed a description as the two members a payload carries of it.
    const adjusted = platform.outgoing
      ? platform.outgoing(message.type === 'candidate' ? message : ({ type: message.type, sdp: message.sdp } as SignalMessage))
      : message;
    events.linkSignal(link.peer, text.encode(JSON.stringify(adjusted)));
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
    if (platform.incoming) message = platform.incoming(message);
    switch (message.type) {
      case 'offer':
        if (link.initiator) return;
        if (!link.offered) {
          void takeDescription(link, message);
        } else if (!link.opened) {
          // The other side started again before this link opened. The state machine has seen
          // nothing of it, so replace it quietly and answer the new offer. A peer that has no
          // connection left is not answered: the link stays as its last offer that was taken left it.
          if (!mayConnect(peer)) return;
          dropLink(peer);
          begin(peer, false);
          const again = links.get(peer);
          if (again) void takeDescription(again, message);
        } else {
          // The other side started again on a link the state machine is using. It must start
          // again too; keep the offer for when it does. Offers nobody came for are dropped here, so
          // that the peers that have gone leave nothing behind.
          for (const [other, kept] of keptOffers) {
            if (Date.now() - kept.at >= KEEP_OFFER_MS) keptOffers.delete(other);
          }
          keptOffers.set(peer, { offer: message, at: Date.now() });
          leaveLink(peer);
          events.linkClosed(peer);
        }
        break;
      case 'answer':
        // An answer to an earlier attempt finds no offer waiting and is ignored.
        if (link.initiator && link.pc.signalingState === 'have-local-offer') void takeDescription(link, message);
        break;
      case 'candidate':
        // An empty candidate is a browser's mark that no more follow. One that is no text, is too long to
        // be a candidate, or comes when the link has taken all it takes, is ignored like it.
        if (!message.candidate || typeof message.candidate !== 'string') return;
        if (bytes.length > MAX_CANDIDATE_BYTES || link.taken >= MAX_CANDIDATES) return;
        link.taken += 1;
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
    },

    openLink,
    closeLink: leaveLink,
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

    reliableQueued() {
      let queued = 0;
      for (const link of links.values()) if (link.ctl.readyState === 'open') queued += link.ctl.bufferedAmount;
      return queued;
    },

    stop() {
      stopped = true;
      for (const peer of [...links.keys()]) dropLink(peer);
      for (const peer of [...lingering.keys()]) endLingering(peer);
      keptOffers.clear();
      wholeAgainAt.clear();
      wrote.clear();
    },
  };
}

/**
 * The bytes of a message as a channel of a link delivered it. Every message is to be sent as binary, and
 * arrives as a buffer. One sent as text is taken for its UTF-8 bytes, as mv-rtc takes it (see *The three
 * channels* in crates/rtc), and the state machine makes of them what it makes of any bytes. A text must
 * never reach `new Uint8Array` as it is: that reads it as a number and makes that many bytes, so ten
 * characters from any peer a node introduces would take a gigabyte of memory, which a tab cannot give back.
 */
function messageBytes(data: unknown): Uint8Array {
  return data instanceof ArrayBuffer ? new Uint8Array(data) : text.encode(String(data));
}
