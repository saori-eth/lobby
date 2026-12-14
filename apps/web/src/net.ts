// The page's side of the network: the I/O that the client state machines (mv-client-core and
// mv-content, compiled to WASM in ./wasm) cannot do themselves. This file holds the WebSocket to
// the node and one RTCPeerConnection per peer, feeds what arrives into the state machines and
// carries out what they ask for. It decides nothing about the protocol.
//
// The link rules it keeps are the ones mv-client-core sets for a link transport, the same ones
// apps/bot/src/links.rs keeps for the Rust transport:
//   * after `close-link` nothing more is reported for that link;
//   * a link that takes the offer stays ready for a second offer (the other side may have given
//     its attempt up and started again);
//   * a signal that does not fit the current link is ignored.
//
// A link has three channels, as mv-rtc makes them: `ctl` and `pose`, and `blob` for the bytes of
// content. Of `blob` this file only moves bytes and reports how many are still queued; whether to
// send more is decided in the state machine (see *Content* in crates/client-web).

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

/**
 * What is in a bubble this client visits, as its host's manifest declares it (`mv_proto::Manifest`, by way
 * of `Scene` in crates/client-web).
 */
export interface Scene {
  /** The manifest's name in hex. Another manifest is another scene. */
  manifest: string;
  /** The name in hex of every blob the scene is made of. `Net.blob` gives the bytes of one that has arrived. */
  blobs: string[];
  /** For each blueprint, its blobs as places in `blobs`: first the one that draws it, then the ones its code may read. */
  blueprints: Uint16Array[];
  /** The things in the bubble, in ascending order of their ids. */
  entities: SceneEntity[];
}

type Vec3 = [number, number, number];

/**
 * One thing in a bubble (`mv_proto::Entity`). Its place is in metres in the bubble's own frame, whose origin
 * is the corner of the bubble's box with the lowest x and z, on the ground.
 */
export interface SceneEntity {
  /** Its name within the bubble, which it keeps when the host reloads. */
  id: number;
  /** The blueprint that draws it, as its place in `Scene.blueprints`. */
  blueprint: number;
  position: Vec3;
  /** A quaternion `[x, y, z, w]`. */
  rotation: [number, number, number, number];
  scale: number;
  /** The sides of the box it is drawn in. */
  size: Vec3;
  /** That box as its lowest and its highest corner: it stands on `position` and does not turn with `rotation`. */
  low: Vec3;
  high: Vec3;
  /** Bytes for the blueprint's code. */
  params: Uint8Array;
}

/** How much of a scene has arrived (`mv_content::Progress`): whole blobs and checked bytes, and how many in all. */
export interface SceneProgress {
  blobs: number;
  blobsTotal: number;
  bytes: number;
  bytesTotal: number;
}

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
  /**
   * What follows is about what is in the bubbles this client visits, each named by its host. The state
   * machine fetches a host's scene by itself while the visit lasts and checks every byte.
   *
   * The host's manifest has arrived: this is what is in its bubble, in place of whatever was known of it.
   * `ready` says of each entity, in the order of `scene.entities`, whether every blob of its blueprint is
   * held (1) or not (0).
   */
  sceneKnown(host: string, scene: Scene, ready: Uint8Array): void;
  /** More of the scene has arrived. */
  sceneProgress(host: string, progress: SceneProgress): void;
  /** A blob of the scene has arrived whole, so `ready` may differ from what was last given. */
  entitiesReady(host: string, ready: Uint8Array): void;
  /** Every blob of the scene has arrived. */
  sceneComplete(host: string): void;
  /** The scene the host named is refused, and `why` says why: nothing of that bubble is to be shown, also not what was. */
  sceneRefused(host: string, why: string): void;
  /**
   * The host has delivered nothing for a while. What is known stands, and the state machine goes on by
   * itself when the host does. It can come for a host no scene is known of yet.
   */
  sceneStalled(host: string): void;
  /** There is no scene of this host any more: the visit is over, the link closed, or the bubble is empty. */
  sceneGone(host: string): void;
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
  /**
   * The bytes of the blob with this name in hex, if it has arrived whole. A blob of a scene that is known
   * stays held while the scene stands. The bytes are a copy: ask once and keep them.
   */
  blob(hash: string): Uint8Array | undefined;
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
  blob: RTCDataChannel;
  /** All three channels opened and the state machine was told. */
  opened: boolean;
  /** An offer has been taken (only on the side that takes the offer). */
  offered: boolean;
  /** The other side's description is set, so its candidates can be added. */
  remoteSet: boolean;
  /** Candidates that arrived before the description. */
  candidates: RTCIceCandidateInit[];
}

const NODE = 0;
/** How many numbers an entity of a scene crosses from the state machine as (`ENTITY_FLOATS` in crates/client-web). */
const ENTITY_FLOATS = 17;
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
  /** The peers whose `blob` channel was written to since its queue was last reported to the state machine. */
  const wrote = new Set<string>();
  /** The hosts a blob of whose scene arrived since the page was last told which of its entities are ready. */
  const readied = new Set<string>();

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
    // What is sent on a `blob` channel is followed by a report of the channel's queue, which may let the
    // state machine send more: so round and round until it has nothing left.
    do {
      carryOut();
    } while (reportQueues());
    // This runs every frame, and most frames move no deadline: the timer is only set again when one did.
    const deadline = client.next_deadline();
    if (deadline !== timerAt) {
      clearTimeout(timer);
      timerAt = deadline;
      if (deadline !== undefined) timer = setTimeout(tick, Math.max(0, deadline - Date.now()));
    }
  }

  /** Carries out every output the state machine has queued. */
  function carryOut(): void {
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
        case 'send-blob':
          sendBlob(peer, output.bytes);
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
        case 'scene-known':
          sceneKnown(peer);
          break;
        case 'scene-progress': {
          const numbers = output.progress;
          if (numbers) {
            const [blobs, blobsTotal, bytes, bytesTotal] = numbers;
            handlers.sceneProgress(peer, { blobs, blobsTotal, bytes, bytesTotal });
          }
          break;
        }
        case 'blob-ready':
          readied.add(peer);
          break;
        case 'scene-complete':
          handlers.sceneComplete(peer);
          break;
        case 'scene-refused':
          handlers.sceneRefused(peer, output.text);
          break;
        case 'scene-stalled':
          handlers.sceneStalled(peer);
          break;
        case 'scene-gone':
          handlers.sceneGone(peer);
          break;
      }
      output.free();
    }
    if (visitsChanged) handlers.visitsChanged(readVisits());
    // Many blobs can arrive in one go (all of a scene that was held already), so the page is told which
    // entities are ready once for all of them, as things stand now.
    for (const host of readied) {
      const ready = client.entities_ready(host);
      if (ready) handlers.entitiesReady(host, ready);
    }
    readied.clear();
  }

  // ---- content ----

  /**
   * The scene of the bubble `host` hosts became known. It is read as it stands now: if it is gone again
   * already, the output that says so follows, and if it is a newer one, so does a second report of it.
   */
  function sceneKnown(host: string): void {
    const scene = client.scene(host);
    if (!scene) return;
    const floats = scene.entity_floats;
    const blueprints = scene.entity_blueprints;
    const vec3 = (at: number): Vec3 => [floats[at], floats[at + 1], floats[at + 2]];
    const entities = Array.from(scene.entity_ids, (id, index): SceneEntity => {
      // The layout of an entity as numbers is described in crates/client-web.
      const at = index * ENTITY_FLOATS;
      return {
        id,
        blueprint: blueprints[index],
        position: vec3(at),
        rotation: [floats[at + 3], floats[at + 4], floats[at + 5], floats[at + 6]],
        scale: floats[at + 7],
        size: vec3(at + 8),
        low: vec3(at + 11),
        high: vec3(at + 14),
        params: scene.entity_params(index) ?? new Uint8Array(),
      };
    });
    const known: Scene = {
      manifest: scene.manifest,
      blobs: scene.blobs,
      blueprints: Array.from({ length: scene.blueprint_count }, (_, index) => scene.blueprint_blobs(index)!),
      entities,
    };
    const ready = scene.entities_ready;
    scene.free();
    handlers.sceneKnown(host, known, ready);
  }

  /**
   * Sends one message of the state machine's on the `blob` channel. The state machine sends only what it
   * counts the channel to have room for, so the channel takes it; if it does not, the message is lost and
   * the peer would take the gap for a broken protocol, so the link is closed instead.
   */
  function sendBlob(peer: string, bytes: Uint8Array): void {
    const link = links.get(peer);
    if (!link?.opened) return;
    try {
      link.blob.send(bytes as Uint8Array<ArrayBuffer>);
      wrote.add(peer);
    } catch {
      failLink(link);
    }
  }

  /**
   * Tells the state machine how much each `blob` channel that was written to still holds, which is the
   * first of the two moments it wants to hear it at; the other is when the channel says its queue has run
   * low (see `openLink`). Returns whether anything was reported, since a report can queue more outputs.
   */
  function reportQueues(): boolean {
    if (wrote.size === 0) return false;
    const peers = [...wrote];
    wrote.clear();
    for (const peer of peers) {
      const link = links.get(peer);
      if (link?.opened) client.link_blob_queued(peer, link.blob.bufferedAmount, Date.now());
    }
    return true;
  }

  // ---- the node ----

  async function dial(): Promise<void> {
    let address: NodeAddress;
    try {
      address = await findNode();
      // The node the page is given is taken to be the world's whole list, as apps/bot does with the nodes it
      // is given. With the list the state machine believes a bubble only from the node that arbitrates its
      // cell (see crates/client-web); an id that is not one is refused here.
      client.set_world([address.id], Date.now());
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
    blob.bufferedAmountLowThreshold = WebClient.blob_low_mark();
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
      client.link_opened(peer, Date.now());
      pump();
    };
    for (const channel of [ctl, pose, blob]) {
      channel.onopen = channelOpened;
      channel.onclose = () => failLink(link);
    }
    ctl.onmessage = (event) => {
      if (!current()) return;
      client.link_reliable(peer, messageBytes(event.data), Date.now());
      pump();
    };
    pose.onmessage = (event) => {
      if (!current()) return;
      client.link_datagram(peer, messageBytes(event.data), Date.now());
      pump();
    };
    blob.onmessage = (event) => {
      if (!current()) return;
      // A binary message is not copied here: the state machine is handed a view of it as it arrived.
      client.link_blob(peer, messageBytes(event.data), Date.now());
      pump();
    };
    blob.onbufferedamountlow = () => {
      if (!current() || !link.opened) return;
      client.link_blob_queued(peer, blob.bufferedAmount, Date.now());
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
    blob: (hash) => client.blob(hash),
    stats() {
      let opening = 0;
      for (const link of links.values()) if (!link.opened) opening += 1;
      return { node: nodeState, links: links.size - opening, opening };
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
