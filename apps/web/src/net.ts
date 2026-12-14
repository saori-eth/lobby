// The page's side of the network: the I/O that the client state machine (mv-client-core, compiled
// to WASM in ./wasm) cannot do itself. This file holds the WebSocket to the node and one
// RTCPeerConnection per peer, feeds what arrives into the state machine and carries out what it
// asks for. It decides nothing about the protocol.
//
// The link rules it keeps are the ones mv-client-core sets for a link transport, the same ones
// apps/bot/src/links.rs keeps for the Rust transport:
//   * after `close-link` nothing more is reported for that link;
//   * a link that takes the offer stays ready for a second offer (the other side may have given
//     its attempt up and started again);
//   * a signal that does not fit the current link is ignored.

import init, { WebClient } from './wasm/mv_client_web';

/** Why a node refused a visit to a bubble (`mv_proto::VisitRefusal`), as crates/client-web spells it. */
export type VisitRefusal = 'full' | 'too-many' | 'no-bubble';

/**
 * Where a visit stands (`mv_client_core::VisitStatus`), as crates/client-web spells it: asked for and not
 * answered yet, admitted, refused (the reason says so, and the state machine asks again by itself), or
 * waiting for the state machine to ask again because the node ended the visit or was asked too recently.
 */
export type VisitStatus = 'asking' | 'visiting' | VisitRefusal | 'waiting';

/** Where every visit stands, by the peer that hosts the bubble. */
export type Visits = ReadonlyMap<string, VisitStatus>;

/** What the page hears about. */
export interface NetHandlers {
  nodeReady(): void;
  nodeLost(reason: string): void;
  peerJoined(peer: string, identity: string): void;
  /**
   * `pose` is the 29 floats described in crates/client-web. `time` is the peer's clock at that pose and
   * `interval` how often it is sending, both in milliseconds.
   */
  peerPose(peer: string, pose: Float32Array, time: number, interval: number): void;
  peerLeft(peer: string): void;
  /**
   * A node listed a bubble, new or changed. `host` is the peer that hosts it and names it, `owner` the
   * identity it belongs to, and `bounds` the six numbers described in crates/client-web.
   */
  bubbleSeen(host: string, owner: string, bounds: Int32Array): void;
  bubbleGone(host: string): void;
  /**
   * The state machine asks to visit the bubbles the avatar is near by itself, and one of those visits
   * started, was refused, or is over (this client is no longer a visitor, or gave up a refused visit; the
   * state machine may ask again by itself while the avatar stays near). `visits` is where each stands now.
   * This is how apps/bot follows its visits too: the report says when to look, not what to believe.
   */
  visitsChanged(visits: Visits): void;
}

export interface Net {
  /** This device's key in hex: its name as a peer. */
  key: string;
  /** The identity it acts for, in hex. */
  identity: string;
  /** Sets the local avatar's pose (29 floats). Cheap: call it every frame. */
  setPose(pose: Float32Array): void;
  /**
   * Where each visit stands now. A visit comes to be asked for, and to wait, without `visitsChanged`
   * saying so, so the panel reads this. It makes a new map each time: a few times a second, not every frame.
   */
  visits(): Visits;
  /** Counters for the panel. */
  stats(): { node: string; links: number; opening: number };
}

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
  /** Both channels opened and the state machine was told. */
  opened: boolean;
  /** An offer has been taken (only on the side that takes the offer). */
  offered: boolean;
  /** The other side's description is set, so its candidates can be added. */
  remoteSet: boolean;
  /** Candidates that arrived before the description. */
  candidates: RTCIceCandidateInit[];
}

const NODE = 0;
const RECONNECT_MS = 2000;
/**
 * How long an offer kept for the state machine's next attempt at a link stays usable: its delay before it
 * tries again (`link_retry_ms`, two seconds) and three more, as in apps/bot/src/bot.rs.
 */
const KEEP_OFFER_MS = 5000;
const text = new TextEncoder();
const fromText = new TextDecoder();

export async function connect(handlers: NetHandlers): Promise<Net> {
  await init();
  const client = new WebClient(rootSeed(), randomBytes(32), Date.now());

  let socket: WebSocket | null = null;
  let nodeState = 'finding the node';
  let timer: ReturnType<typeof setTimeout> | undefined;
  /** When `timer` runs the state machine, if it is set. */
  let timerAt: number | undefined;
  const links = new Map<string, Link>();
  /**
   * An offer that ended an open link, and when it came, kept for the link the state machine opens next.
   * Ending the link makes the state machine report the peer left, so that report must not drop the offer.
   */
  const keptOffers = new Map<string, { offer: SignalMessage; at: number }>();

  // ---- the state machine ----

  function readVisits(): Map<string, VisitStatus> {
    const pairs = client.visits();
    const visits = new Map<string, VisitStatus>();
    for (let index = 0; index < pairs.length; index += 2) visits.set(pairs[index], pairs[index + 1] as VisitStatus);
    return visits;
  }

  function tick(): void {
    timerAt = undefined;
    client.tick(Date.now());
    pump();
  }

  /** Carries out everything the state machine has queued, then sets the timer for its next tick. */
  function pump(): void {
    let visitsChanged = false;
    for (let output = client.poll(); output; output = client.poll()) {
      const { kind, peer } = output;
      switch (kind) {
        case 'send-node':
          if (socket?.readyState === WebSocket.OPEN) socket.send(output.bytes as Uint8Array<ArrayBuffer>);
          break;
        case 'disconnect-node':
          socket?.close();
          break;
        case 'open-link':
          openLink(peer, output.initiator);
          break;
        case 'close-link':
          dropLink(peer);
          break;
        case 'signal':
          takeSignal(peer, output.bytes);
          break;
        case 'send-reliable':
          send(links.get(peer)?.ctl, output.bytes);
          break;
        case 'send-datagram':
          send(links.get(peer)?.pose, output.bytes);
          break;
        case 'node-ready':
          nodeState = 'signed in';
          handlers.nodeReady();
          break;
        case 'node-lost':
          nodeState = `lost (${output.text})`;
          handlers.nodeLost(output.text);
          break;
        case 'peer-joined':
          handlers.peerJoined(peer, output.text);
          break;
        case 'peer-pose':
          if (output.pose) handlers.peerPose(peer, output.pose, output.time, output.interval);
          break;
        case 'peer-left':
          handlers.peerLeft(peer);
          break;
        case 'bubble-seen':
          if (output.bounds) handlers.bubbleSeen(peer, output.text, output.bounds);
          break;
        case 'bubble-gone':
          handlers.bubbleGone(peer);
          break;
        case 'visit-started':
        case 'visit-refused':
        case 'visit-over':
          visitsChanged = true;
          break;
      }
      output.free();
    }
    if (visitsChanged) handlers.visitsChanged(readVisits());
    // This runs every frame, and most frames move no deadline: the timer is only set again when one did.
    const deadline = client.next_deadline();
    if (deadline !== timerAt) {
      clearTimeout(timer);
      timerAt = deadline;
      if (deadline !== undefined) timer = setTimeout(tick, Math.max(0, deadline - Date.now()));
    }
  }

  // ---- the node ----

  async function dial(): Promise<void> {
    let address: NodeAddress;
    try {
      address = await findNode();
      // The node the page is given is taken to be the world's whole list, as apps/bot does with the nodes it
      // is given. With the list the state machine believes a bubble only from the node that arbitrates its
      // cell (see crates/client-web); an id that is not one is refused here.
      client.set_world([address.id]);
      pump();
    } catch (error) {
      nodeState = `not found (${error instanceof Error ? error.message : error})`;
      setTimeout(dial, RECONNECT_MS);
      return;
    }
    nodeState = 'connecting';
    const ws = new WebSocket(address.url);
    ws.binaryType = 'arraybuffer';
    socket = ws;
    ws.onopen = () => {
      nodeState = 'signing in';
      client.node_connected(NODE, address.id, Date.now());
      pump();
    };
    ws.onmessage = (event) => {
      if (!(event.data instanceof ArrayBuffer)) return;
      client.node_frame(NODE, new Uint8Array(event.data), Date.now());
      pump();
    };
    ws.onclose = () => {
      if (socket === ws) socket = null;
      if (!nodeState.startsWith('lost')) nodeState = 'disconnected';
      client.node_disconnected(NODE, Date.now());
      pump();
      setTimeout(dial, RECONNECT_MS);
    };
  }

  // ---- links ----

  function openLink(peer: string, initiator: boolean): void {
    dropLink(peer);
    const pc = new RTCPeerConnection();
    // Both channels are agreed in advance (the ids are the protocol's), so neither side waits for
    // the other to announce them.
    const ctl = pc.createDataChannel('ctl', { negotiated: true, id: 0 });
    const pose = pc.createDataChannel('pose', { negotiated: true, id: 1, ordered: false, maxRetransmits: 0 });
    ctl.binaryType = 'arraybuffer';
    pose.binaryType = 'arraybuffer';
    const link: Link = { peer, initiator, pc, ctl, pose, opened: false, offered: false, remoteSet: false, candidates: [] };
    links.set(peer, link);
    const current = () => links.get(peer) === link;

    pc.onicecandidate = (event) => {
      if (current() && event.candidate) signal(link, { type: 'candidate', ...event.candidate.toJSON() });
    };
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'failed' || pc.connectionState === 'closed') failLink(link);
    };
    const channelOpened = () => {
      if (!current() || link.opened || ctl.readyState !== 'open' || pose.readyState !== 'open') return;
      link.opened = true;
      client.link_opened(peer, Date.now());
      pump();
    };
    for (const channel of [ctl, pose]) {
      channel.onopen = channelOpened;
      channel.onclose = () => failLink(link);
    }
    ctl.onmessage = (event) => {
      if (!current()) return;
      client.link_reliable(peer, new Uint8Array(event.data as ArrayBuffer), Date.now());
      pump();
    };
    pose.onmessage = (event) => {
      if (!current()) return;
      client.link_datagram(peer, new Uint8Array(event.data as ArrayBuffer), Date.now());
      pump();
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

  /** Closes a link without telling the state machine: it asked, or it is being replaced. */
  function dropLink(peer: string): void {
    const link = links.get(peer);
    if (!link) return;
    links.delete(peer);
    link.pc.close();
  }

  /** A link ended on its own: tell the state machine, once. */
  function failLink(link: Link): void {
    if (links.get(link.peer) !== link) return;
    dropLink(link.peer);
    client.link_closed(link.peer, Date.now());
    pump();
  }

  /** Sends one signalling payload to the peer, through the state machine and the node. */
  function signal(link: Link, message: SignalMessage | RTCSessionDescription): void {
    client.link_signal(link.peer, text.encode(JSON.stringify(message)), Date.now());
    pump();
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

  // Say goodbye when the tab goes away, so peers drop the avatar at once instead of timing it out.
  window.addEventListener('pagehide', () => {
    client.leave(Date.now());
    pump();
  });

  void dial();

  return {
    key: client.key,
    identity: client.id,
    setPose(pose) {
      client.set_pose(pose, Date.now());
      pump();
    },
    visits: readVisits,
    stats() {
      let opening = 0;
      for (const link of links.values()) if (!link.opened) opening += 1;
      return { node: nodeState, links: links.size - opening, opening };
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

/** The person's root seed: made once and kept in this browser, so they stay the same person. */
function rootSeed(): Uint8Array {
  const stored = localStorage.getItem('mv.root-seed');
  if (stored && /^[0-9a-f]{64}$/.test(stored)) {
    return Uint8Array.from(stored.match(/../g)!, (byte) => parseInt(byte, 16));
  }
  const seed = randomBytes(32);
  localStorage.setItem('mv.root-seed', Array.from(seed, (byte) => byte.toString(16).padStart(2, '0')).join(''));
  return seed;
}

function randomBytes(length: number): Uint8Array {
  return crypto.getRandomValues(new Uint8Array(length));
}
