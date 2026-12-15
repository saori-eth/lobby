// The network: the client state machines (mv-client-core and mv-content, compiled to WASM in ../wasm)
// and the system that drives them. The state machines decide everything about the protocol and do no
// I/O themselves. The system hands them what a transport reports of the node and the peers (see
// ../transport/types) and carries out what they ask for: what is I/O it passes to the transport, and
// what is news it emits. It decides nothing about the protocol.
//
// Nothing in this file is a browser's. The transport and the person's seed are options of the world, so
// the same system runs in a page and in Node, each with a transport of its own.

import { System } from '../core/System';
import type { WorldOptions } from '../core/World';
import type { Transport, TransportEvents } from '../transport/types';
import init, { WebClient } from '../wasm/mv_client_web';

/** Why a node refused a visit to a block (`mv_proto::VisitRefusal`), as crates/client-web spells it. */
export type VisitRefusal = 'full' | 'too-many' | 'no-block';

/**
 * Where a visit stands (`mv_client_core::VisitStatus`), as crates/client-web spells it: asked for and not
 * answered yet, admitted, refused (the reason says so, and the state machine asks again by itself), or
 * waiting for the state machine to ask again because the node ended the visit or was asked too recently.
 */
export type VisitStatus = 'asking' | 'visiting' | VisitRefusal | 'waiting';

/** Where every visit stands, by the peer that hosts the block. */
export type Visits = ReadonlyMap<string, VisitStatus>;

/**
 * What is in a block this client visits, as its host's manifest declares it (`mv_proto::Manifest`, by way
 * of `Scene` in crates/client-web).
 */
export interface Scene {
  /** The manifest's name in hex. Another manifest is another scene. */
  manifest: string;
  /** The name in hex of every blob the scene is made of. `Network.blob` gives the bytes of one that has arrived. */
  blobs: string[];
  /** For each blueprint, its blobs as places in `blobs`: first the one that draws it, then the ones its code may read. */
  blueprints: Uint16Array[];
  /** The things in the block, in ascending order of their ids. */
  entities: SceneEntity[];
}

type Vec3 = [number, number, number];

/**
 * One thing in a block (`mv_proto::Entity`). Its place is in metres in the block's own frame, whose origin
 * is the corner of the block's box with the lowest x and z, on the ground.
 */
export interface SceneEntity {
  /** Its name within the block, which it keeps when the host reloads. */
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

/**
 * What the network reports, as the events of `Network`: for each name, what its listeners are given. An
 * event is emitted as the thing happens: from inside `setPose`, which carries out what the state machine
 * has queued, and at any other time, when something arrives from the node or a peer or a deadline of the
 * state machine comes due. None is emitted before every system has been started.
 */
export interface NetworkEvents {
  /**
   * The state machine is there, and with it who this client is: `identity` is the identity it acts for
   * and `key` this device's key, its name as a peer, both in hex. It comes once, before the node has been
   * reached, so before every event below.
   */
  ready: [identity: string, key: string];
  /**
   * The state machine could not be started, and `error` is what was thrown. It comes once, in place of
   * `ready`, and nothing follows it.
   */
  failed: [error: unknown];
  /** This client is signed in to the node. It comes again each time it has signed in anew. */
  nodeReady: [];
  /**
   * The connection to the node ended, and `reason` says why, in words for a person to read. Once the
   * transport has connected again the state machine signs in again by itself, and `nodeReady` follows.
   */
  nodeLost: [reason: string];
  /** A link to `peer` is open and the peer has proved whom it acts for: `identity`, in hex. It is someone to show from now on. */
  peerJoined: [peer: string, identity: string];
  /**
   * `pose` is the 29 floats described in crates/client-web. `time` is the peer's clock at that pose and
   * `interval` how often it is sending, both in milliseconds.
   */
  peerPose: [peer: string, pose: Float32Array, time: number, interval: number];
  /** `peer` is gone: its link closed, or the node no longer introduces it. It comes once for each `peerJoined`, after it. */
  peerLeft: [peer: string];
  /**
   * A node listed a block, new or changed. `host` is the peer that hosts it and names it, `owner` the
   * identity it belongs to, and `bounds` the six numbers described in crates/client-web.
   */
  blockSeen: [host: string, owner: string, bounds: Int32Array];
  /**
   * No node lists the block `host` hosted any more: it is gone, or too far away to be told of. It comes
   * only after a `blockSeen` for the same host.
   */
  blockGone: [host: string];
  /**
   * The state machine asks to visit the blocks the avatar is near by itself, and one of those visits
   * started, was refused, or is over (this client is no longer a visitor, or gave up a refused visit; the
   * state machine may ask again by itself while the avatar stays near). `visits` is where each stands now.
   * This is how apps/bot follows its visits too: the report says when to look, not what to believe.
   */
  visitsChanged: [visits: Visits];
  /**
   * What follows is about what is in the blocks this client visits, each named by its host. The state
   * machine fetches a host's scene by itself while the visit lasts and checks every byte.
   *
   * The host's manifest has arrived: this is what is in its block, in place of whatever was known of it.
   * `ready` says of each entity, in the order of `scene.entities`, whether every blob of its blueprint is
   * held (1) or not (0).
   */
  sceneKnown: [host: string, scene: Scene, ready: Uint8Array];
  /** More of the scene has arrived. */
  sceneProgress: [host: string, progress: SceneProgress];
  /** A blob of the scene has arrived whole, so `ready` may differ from what was last given. */
  entitiesReady: [host: string, ready: Uint8Array];
  /** Every blob of the scene has arrived. */
  sceneComplete: [host: string];
  /** The scene the host named is refused, and `why` says why: nothing of that block is to be shown, also not what was. */
  sceneRefused: [host: string, why: string];
  /**
   * The host has delivered nothing for a while. What is known stands, and the state machine goes on by
   * itself when the host does. It can come for a host no scene is known of yet.
   */
  sceneStalled: [host: string];
  /** There is no scene of this host any more: the visit is over, the link closed, or the block is empty. */
  sceneGone: [host: string];
}

/** The one node this client signs in to, as the state machine numbers its node connections. */
const NODE = 0;
/** How many numbers an entity of a scene crosses from the state machine as (`ENTITY_FLOATS` in crates/client-web). */
const ENTITY_FLOATS = 17;

/**
 * The network as a system: the client state machine, begun in `start` and driven from then on by what
 * the transport reports, by `setPose` and by its own deadlines. What it hears it emits (`NetworkEvents`),
 * and it calls no other system.
 */
export class Network extends System<NetworkEvents> {
  /** The I/O the state machine's messages go through, from `init` on. */
  #transport!: Transport;

  /** The person's root seed, or what gives it when the network begins, from `init` on. */
  #seed!: Uint8Array | (() => Uint8Array);

  /**
   * The state machine's module being loaded, from `init` on: from the bytes the world was given, or else
   * fetched. `#begin` waits for it.
   */
  #module!: Promise<unknown>;

  /** The state machine. It is made in `start`, and is there whenever the transport reports and from `ready` on. */
  #client!: WebClient;

  /** The identity the state machine acts for, in hex, from `ready` on: until then nothing is asked of it. */
  #identity: string | undefined;

  /** This device's key in hex, from `ready` on. */
  #key: string | undefined;

  /** How the client stands with the node, in the words `stats` gives. */
  #nodeState = 'starting';

  /** What runs the state machine when its next deadline comes, if it has one. */
  #timer: ReturnType<typeof setTimeout> | undefined;

  /** When `#timer` runs the state machine, if it is set. */
  #timerAt: number | undefined;

  /** The hosts a blob of whose scene arrived since the listeners were last told which of its entities are ready. */
  readonly #readied = new Set<string>();

  /** `destroy` was called. */
  #destroyed = false;

  /**
   * What the transport reports to. Each report is handed to the state machine with the time it came at,
   * and then everything the state machine has queued is carried out, so a report can be answered and
   * emitted as news before the transport's call returns. The two reports that are not for the state
   * machine, `nodeNotFound` and `nodeConnecting`, only change the words `stats` gives.
   */
  readonly #events: TransportEvents = {
    nodeFound: (id) => {
      // The node the transport found is taken to be the world's whole list, as apps/bot does with the nodes
      // it is given. With the list the state machine believes a block only from the node that arbitrates
      // its cell (see crates/client-web); an id that is not one is refused here, with a throw, which the
      // transport takes for a node that was not found.
      this.#client.set_world([id], Date.now());
      this.#pump();
    },
    nodeNotFound: (reason) => {
      this.#nodeState = `not found (${reason})`;
    },
    nodeConnecting: () => {
      this.#nodeState = 'connecting';
    },
    nodeConnected: (id) => {
      this.#nodeState = 'signing in';
      this.#client.node_connected(NODE, id, Date.now());
      this.#pump();
    },
    nodeFrame: (bytes) => {
      this.#client.node_frame(NODE, bytes, Date.now());
      this.#pump();
    },
    nodeDisconnected: () => {
      // Why the state machine gave the node up says more than that the connection then closed.
      if (!this.#nodeState.startsWith('lost')) this.#nodeState = 'disconnected';
      this.#client.node_disconnected(NODE, Date.now());
      this.#pump();
    },
    linkOpened: (peer) => {
      this.#client.link_opened(peer, Date.now());
      this.#pump();
    },
    linkClosed: (peer) => {
      this.#client.link_closed(peer, Date.now());
      this.#pump();
    },
    linkSignal: (peer, payload) => {
      this.#client.link_signal(peer, payload, Date.now());
      this.#pump();
    },
    linkReliable: (peer, bytes) => {
      this.#client.link_reliable(peer, bytes, Date.now());
      this.#pump();
    },
    linkDatagram: (peer, bytes) => {
      this.#client.link_datagram(peer, bytes, Date.now());
      this.#pump();
    },
    linkBlob: (peer, bytes) => {
      this.#client.link_blob(peer, bytes, Date.now());
      this.#pump();
    },
    linkBlobQueued: (peer, queued) => {
      // The second of the two moments the state machine hears of a queue at: see `#reportQueues`.
      this.#client.link_blob_queued(peer, queued, Date.now());
      this.#pump();
    },
    leaving: () => {
      // Say goodbye, so peers drop the avatar at once instead of timing it out.
      this.#client.leave(Date.now());
      this.#pump();
    },
  };

  /** This device's key in hex: its name as a peer. Undefined until `ready`. */
  get key(): string | undefined {
    return this.#key;
  }

  /** The identity this client acts for, in hex. Undefined until `ready`. */
  get identity(): string | undefined {
    return this.#identity;
  }

  /**
   * Keeps what `start` begins with, the world's `transport` and its `seed`, and has the state machine's
   * module begin to load (from `wasm`, if the world was given it), so that it loads while the systems
   * after this one are initialised. Nothing else begins here: the transport is not touched and nothing is
   * emitted before `start`, and a module that cannot be loaded is a failure to start, told of then. A
   * world that has a network has to be given `transport` and `seed`, and this throws if it was not.
   */
  init(options: WorldOptions): void {
    if (!options.transport || !options.seed) throw new Error("the network needs the options 'transport' and 'seed'");
    this.#transport = options.transport;
    this.#seed = options.seed;
    this.#module = init(options.wasm && { module_or_path: options.wasm });
    // Whether it loaded is asked in `#begin`. Until then a failure is nobody's, and is not to be reported as one.
    this.#module.catch(() => {});
  }

  /**
   * Begins: starts the state machine and has the transport look for the node. It emits nothing before
   * it returns, nor before every system after it has been started: the first event is `ready`, or `failed`.
   */
  start(): void {
    void this.#begin();
  }

  /**
   * Sets the local avatar's pose (29 floats), and carries out what the state machine has queued: what
   * that reports is emitted before this returns. Cheap: call it every tick. Until `ready` it does nothing,
   * and after `destroy` neither.
   */
  setPose(pose: Float32Array): void {
    if (this.#identity === undefined || this.#destroyed) return;
    this.#client.set_pose(pose, Date.now());
    this.#pump();
  }

  /**
   * Where each visit stands now: none until `ready`. A visit comes to be asked for, and to wait, without
   * `visitsChanged` saying so, so the panel reads this. It makes a new map each time: a few times a
   * second, not every tick.
   */
  visits(): Visits {
    return this.#identity === undefined ? new Map() : this.#readVisits();
  }

  /**
   * The bytes of the blob with this name in hex, if it has arrived whole. A blob of a scene that is known
   * stays held while the scene stands. The bytes are a copy: ask once and keep them.
   */
  blob(hash: string): Uint8Array | undefined {
    return this.#identity === undefined ? undefined : this.#client.blob(hash);
  }

  /**
   * Counters for the panel: how the client stands with the node, in words, and how many links to peers
   * are open and how many are on their way. `node` is `starting` until `ready`, or `failed to start: …`
   * with what `failed` gave; from `ready` on it is one of `finding the node`, `not found (…)`,
   * `connecting`, `signing in`, `signed in`, `lost (…)` and `disconnected`.
   */
  stats(): { node: string; links: number; opening: number } {
    const links = this.#identity === undefined ? { open: 0, opening: 0 } : this.#transport.links();
    return { node: this.#nodeState, links: links.open, opening: links.opening };
  }

  /**
   * Ends the network: the transport is stopped, which closes the connection to the node and every link,
   * and the state machine is run no more, so nothing is emitted from then on, also not if `setPose` is
   * called again. It says no goodbye first: the node and the peers find the connections closed.
   */
  destroy(): void {
    this.#destroyed = true;
    clearTimeout(this.#timer);
    this.#timerAt = undefined;
    this.#transport?.stop();
  }

  /**
   * Makes the state machine and starts the transport, then emits `ready`; or emits `failed` with what
   * went wrong on the way. Either is emitted after `start` has returned, since the module is awaited first.
   */
  async #begin(): Promise<void> {
    let client: WebClient;
    try {
      await this.#module;
      if (this.#destroyed) return;
      // A seed that is to be read first is read here, so that one that cannot be read is a failure to start.
      const seed = typeof this.#seed === 'function' ? this.#seed() : this.#seed;
      // The second seed is this device's own: each client that runs has another, whoever it acts for.
      client = new WebClient(seed, randomBytes(32), Date.now());
      this.#client = client;
      this.#transport.start(this.#events, { blobLowMark: WebClient.blob_low_mark() });
    } catch (error) {
      this.#nodeState = `failed to start: ${error}`;
      this.emit('failed', error);
      return;
    }
    // The transport reports nothing before its `start` has returned, so `ready` is ahead of all it causes.
    this.#identity = client.id;
    this.#key = client.key;
    this.#nodeState = 'finding the node';
    this.emit('ready', this.#identity, this.#key);
  }

  // ---- the state machine ----

  /** Where each visit stands, as the state machine has it now. */
  #readVisits(): Map<string, VisitStatus> {
    const pairs = this.#client.visits();
    const visits = new Map<string, VisitStatus>();
    for (let index = 0; index < pairs.length; index += 2) visits.set(pairs[index], pairs[index + 1] as VisitStatus);
    return visits;
  }

  /** Runs what has come due in the state machine: `#pump` sets the timer that calls it. */
  readonly #runDue = (): void => {
    this.#timerAt = undefined;
    this.#client.tick(Date.now());
    this.#pump();
  };

  /**
   * Carries out everything the state machine has queued, then sets the timer for its next deadline. After
   * `destroy` it does neither, so that no timer outlives the network.
   */
  #pump(): void {
    if (this.#destroyed) return;
    // What is sent on a `blob` channel is followed by a report of the channel's queue, which may let the
    // state machine send more: so round and round until it has nothing left.
    do {
      this.#carryOut();
    } while (this.#reportQueues());
    // This runs every tick, and most ticks move no deadline: the timer is only set again when one did.
    const deadline = this.#client.next_deadline();
    if (deadline !== this.#timerAt) {
      clearTimeout(this.#timer);
      this.#timerAt = deadline;
      if (deadline !== undefined) this.#timer = setTimeout(this.#runDue, Math.max(0, deadline - Date.now()));
    }
  }

  /**
   * Carries out every output the state machine has queued: one that asks for I/O is passed to the
   * transport, and one that tells of something is emitted.
   */
  #carryOut(): void {
    const client = this.#client;
    const transport = this.#transport;
    let visitsChanged = false;
    for (let output = client.poll(); output; output = client.poll()) {
      const { kind, peer } = output;
      switch (kind) {
        case 'send-node':
          transport.sendNode(output.bytes);
          break;
        case 'disconnect-node':
          transport.disconnectNode();
          break;
        case 'open-link':
          transport.openLink(peer, output.initiator);
          break;
        case 'close-link':
          transport.closeLink(peer);
          break;
        case 'signal':
          transport.signal(peer, output.bytes);
          break;
        case 'send-reliable':
          transport.sendReliable(peer, output.bytes);
          break;
        case 'send-datagram':
          transport.sendDatagram(peer, output.bytes);
          break;
        case 'send-blob':
          transport.sendBlob(peer, output.bytes);
          break;
        case 'node-ready':
          this.#nodeState = 'signed in';
          this.emit('nodeReady');
          break;
        case 'node-lost':
          this.#nodeState = `lost (${output.text})`;
          this.emit('nodeLost', output.text);
          break;
        case 'peer-joined':
          this.emit('peerJoined', peer, output.text);
          break;
        case 'peer-pose':
          if (output.pose) this.emit('peerPose', peer, output.pose, output.time, output.interval);
          break;
        case 'peer-left':
          this.emit('peerLeft', peer);
          break;
        case 'block-seen':
          if (output.bounds) this.emit('blockSeen', peer, output.text, output.bounds);
          break;
        case 'block-gone':
          this.emit('blockGone', peer);
          break;
        case 'visit-started':
        case 'visit-refused':
        case 'visit-over':
          visitsChanged = true;
          break;
        case 'scene-known':
          this.#sceneKnown(peer);
          break;
        case 'scene-progress': {
          const numbers = output.progress;
          if (numbers) {
            const [blobs, blobsTotal, bytes, bytesTotal] = numbers;
            this.emit('sceneProgress', peer, { blobs, blobsTotal, bytes, bytesTotal });
          }
          break;
        }
        case 'blob-ready':
          this.#readied.add(peer);
          break;
        case 'scene-complete':
          this.emit('sceneComplete', peer);
          break;
        case 'scene-refused':
          this.emit('sceneRefused', peer, output.text);
          break;
        case 'scene-stalled':
          this.emit('sceneStalled', peer);
          break;
        case 'scene-gone':
          this.emit('sceneGone', peer);
          break;
      }
      output.free();
    }
    if (visitsChanged) this.emit('visitsChanged', this.#readVisits());
    // Many blobs can arrive in one go (all of a scene that was held already), so the listeners are told
    // which entities are ready once for all of them, as things stand now.
    for (const host of this.#readied) {
      const ready = client.entities_ready(host);
      if (ready) this.emit('entitiesReady', host, ready);
    }
    this.#readied.clear();
  }

  // ---- content ----

  /**
   * The scene of the block `host` hosts became known. It is read as it stands now: if it is gone again
   * already, the output that says so follows, and if it is a newer one, so does a second report of it.
   */
  #sceneKnown(host: string): void {
    const scene = this.#client.scene(host);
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
    this.emit('sceneKnown', host, known, ready);
  }

  /**
   * Tells the state machine how much each `blob` channel that was written to still holds, which is the
   * first of the two moments it wants to hear it at; the other is when the channel says its queue has run
   * low (`linkBlobQueued` in `#events`). Returns whether anything was written to, since a report can
   * queue more outputs.
   */
  #reportQueues(): boolean {
    const queues = this.#transport.takeBlobQueues();
    if (!queues) return false;
    for (const [peer, queued] of queues) this.#client.link_blob_queued(peer, queued, Date.now());
    return true;
  }
}

function randomBytes(length: number): Uint8Array {
  return crypto.getRandomValues(new Uint8Array(length));
}

declare module '../core/World' {
  interface Systems {
    network: Network;
  }
  interface WorldOptions {
    /** The I/O the network does through (see ../transport/types). A world that has a network has to be given one. */
    transport?: Transport;
    /**
     * The person's root seed, 32 secret random bytes: who this client is. The same seed is always the same
     * person. A world that has a network has to be given one, or what reads it: that is called once, as the
     * network begins, and if it throws, the network fails to start with what it threw (`failed` in
     * `NetworkEvents`) while the rest of the world goes on.
     */
    seed?: Uint8Array | (() => Uint8Array);
    /**
     * The bytes of the client state machine's module (mv_client_web_bg.wasm in ../wasm). Left out, the
     * module is fetched from beside the file that loads it, which is what a page does. Where that cannot
     * be fetched, as in Node, the bytes are given here.
     */
    wasm?: BufferSource;
  }
}
