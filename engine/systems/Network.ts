// The network: the client state machines (mv-client-core and mv-content, compiled to WASM in ../wasm)
// and the system that drives them. The state machines decide everything about the protocol and do no
// I/O themselves. The system hands them what a transport reports of the node and the peers (see
// ../transport/types) and carries out what they ask for: what is I/O it passes to the transport, and
// what is news it emits. It decides nothing about the protocol.
//
// Nothing in this file is a browser's. The transport and who the client is are options of the world, so
// the same system runs in a page and in Node, each with a transport of its own.
//
// It runs in two kinds of world, and the options say which. A page gives a `seed` and a transport that
// finds its node by itself: the state machine is made as the network begins, a failure to make it is an
// event (`failed`) while the rest of the page goes on, and the transport keeps the one node connection
// up. A block's host gives its `identity`, the `nodes` of its world and a transport that connects when
// told: the state machine is made in `init`, which fails if it cannot be made, and this system keeps a
// connection to every node, connecting again when one is lost.

import { System } from '../core/System';
import type { WorldOptions } from '../core/World';
import { routes } from '../transport/routes';
import type { Routes } from '../transport/routes';
import type { NodeAddress, Transport, TransportEvents } from '../transport/types';
import init, { ClientOptions, WebClient } from '../wasm/mv_client_web';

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
 * of `Scene` in crates/client-web): one program, which is a list of files and the box it is written for.
 */
export interface Scene {
  /**
   * The manifest's name in hex. Another manifest is another scene, and the same name is the same program
   * for the same box, whoever hosts it.
   */
  manifest: string;
  /**
   * The box the program is written for, in whole metres: its sides along x, y (up) and z. A host claims a
   * block of exactly this box, and a page shows nothing of the program while the block's box, as
   * `blockSeen` gave it, is another.
   */
  size: [x: number, y: number, z: number];
  /** The path of the file that is run. It is the path of one of `files`. */
  main: string;
  /**
   * Every file of the program, in ascending order of the bytes of their paths, each with the name in hex
   * of the blob that holds it. Two files with the same bytes have the same blob. No path is there twice.
   */
  files: SceneFile[];
  /** The name in hex of every blob the scene is made of, each once. `Network.blob` gives the bytes of one that has arrived. */
  blobs: string[];
}

/** One file of a program: its path within the program, and the name in hex of the blob that holds its bytes. */
export interface SceneFile {
  path: string;
  blob: string;
}

/** How much of a scene has arrived (`mv_content::Progress`): whole blobs and checked bytes, and how many in all. */
export interface SceneProgress {
  blobs: number;
  blobsTotal: number;
  bytes: number;
  bytesTotal: number;
}

/**
 * What keeps blobs for longer than the page lives (../content/kept is the page's, and says how). The state
 * machine decides what is asked of it, asks it before it asks a host, and checks every byte it gives.
 * None of its calls throws.
 *
 * `owner` is the identity in hex the block belongs to for which a blob is wanted or kept, as the host's own
 * certificate proved it. What was kept for one owner is never given for another: crates/client-web says
 * why, under *Content*.
 */
export interface KeptBlobs {
  /** Called once, before every other: `person` is the identity this client acts for, in hex. What was kept for somebody else is not given. */
  begin(person: string): void;
  /**
   * Has `answer` called once for each of these blobs, in any order: with its bytes, or without if it is not kept.
   * It may be called before this returns. Whoever asks does not wait for ever.
   */
  recall(owner: string, blobs: readonly string[], answer: (blob: string, bytes?: Uint8Array) => void): void;
  /** Keeps a blob, which this owner's host has just sent. `bytes` gives a copy of its bytes for as long as they are held, and is called later or not at all. */
  keep(owner: string, blob: string, bytes: () => Uint8Array | undefined): void;
  /** Notes that a blob was used, if it is kept for this owner. If it is not, nothing is kept: it may have come from another's host. */
  used(owner: string, blob: string): void;
  /** Drops what is kept under this name: it was not the blob. */
  drop(owner: string, blob: string): void;
}

/**
 * What the network reports, as the events of `Network`: for each name, what its listeners are given. An
 * event is emitted as the thing happens: from inside a call that asks something of the state machine
 * (`setPose`, `claim`, `setScene` and the like), which carries out what the state machine has queued, and
 * at any other time, when something arrives from a node or a peer or a deadline of the state machine
 * comes due. None is emitted before every system has been started.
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
  /**
   * This client is signed in to a node, and `node` is that node's id in hex. It comes again each time it
   * has signed in anew.
   */
  nodeReady: [node: string];
  /**
   * The connection to the node with the id `node` ended, and `reason` says why, in words for a person to
   * read. Once the node is connected to again the state machine signs in again by itself, and
   * `nodeReady` follows. After the reason `bye: Replaced` that depends on who connects: see `nodeRetired`.
   * It also comes for a connection that was opened and never signed in, among them one that this network
   * gave up because the node did not answer in time (`signInMs` in `WorldOptions`).
   */
  nodeLost: [reason: string, node: string];
  /**
   * The node with the id `node` ended the connection because another client with this device's key
   * signed in there (`bye: Replaced`), and this network, which was given its nodes and connects to them
   * itself, does not connect to that node again: two copies of one host would otherwise take the session
   * from each other for ever. It comes right after the `nodeLost` that says so. A network whose
   * transport finds its node by itself never emits it, because that transport connects again whatever
   * the reason.
   */
  nodeRetired: [node: string];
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
   * What follows is about the block this client hosts itself, after `claim`.
   *
   * The claim is granted, also when it is granted again after `blockSuspended`. `bounds` is the block as
   * the node holds it: the six numbers of `blockSeen`, the sixth being the cap on visitors that was claimed.
   */
  blockLive: [bounds: Int32Array];
  /**
   * The claim does not stand and the state machine has stopped asking. `bounds` is the box and the cap
   * that were claimed, and `why` is `out-of-bounds`, `not-owner`, `identity-hosting` or `taken`.
   */
  blockRefused: [bounds: Int32Array, why: string];
  /**
   * The block is lost with the connection to the node that held it. The state machine claims it again by
   * itself once it is signed in to that node again, and `blockLive` or `blockRefused` follows then.
   */
  blockSuspended: [];
  /** `peer` has become a visitor of the block this client hosts. */
  visitorJoined: [peer: string];
  /** `peer` is no longer a visitor of the block this client hosts. It comes once for each `visitorJoined`, after it. */
  visitorLeft: [peer: string];
  /**
   * `peer` handed over bytes of the program of the block the two share: a payload the other end gave its
   * own `sendProgram`, whole and as it was. It comes only while `peer` is joined and the other end of a
   * visit: the host of a block this client visits, or a visitor of the block this client hosts. What a
   * peer sends at any other time the state machine drops, and says nothing of. The payloads of one peer
   * come in the order that peer handed them over. Nothing here reads the bytes; they may be none, and
   * they are whatever the far machine wrote (see ./programs/frames for what an engine writes).
   */
  peerProgram: [peer: string, bytes: Uint8Array];
  /**
   * What follows is about what is in the blocks this client visits, each named by its host. The state
   * machine fetches a host's scene by itself while the visit lasts and checks every byte.
   *
   * The host's manifest has arrived: this is what is in its block, in place of whatever was known of it.
   * Which of its blobs are held is not said here: `blob` gives one that is, and `blobReady` follows for
   * each one that arrives.
   */
  sceneKnown: [host: string, scene: Scene];
  /** More of the scene has arrived. */
  sceneProgress: [host: string, progress: SceneProgress];
  /**
   * A blob of the scene has arrived whole and checked, and `blob` is its name in hex: `Network.blob` gives
   * its bytes from now on. It can come for a blob that was held already when the scene became known.
   */
  blobReady: [host: string, blob: string];
  /** Every blob of the scene has arrived, so every file of its program is held. */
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

/**
 * The node connection of a transport that finds its node by itself, as the state machine numbers its node
 * connections: such a transport has one, and leaves the number out of what it reports.
 */
const NODE = 0;
/**
 * How long a network that connects to its nodes itself waits before it connects again to one it lost, in
 * milliseconds, if the world says nothing else: `RECONNECT_MIN_MS` at first, and twice as long after each
 * attempt that did not end in a sign-in, up to `RECONNECT_MAX_MS`. They are apps/bot's times.
 */
const RECONNECT_MIN_MS = 500;
const RECONNECT_MAX_MS = 10_000;
/** The shortest wait before connecting again that the world can ask for, in milliseconds: less would be a busy loop at a node that is down. */
const RECONNECT_FLOOR_MS = 10;
/**
 * By how much each wait before connecting again is varied, as a part of itself, either way: a quarter, so
 * that the hosts a node lost when it went down do not all come back in the same instant.
 */
const RECONNECT_JITTER = 0.25;
/**
 * How long a node may take from when the connection to it opens until this client is signed in, in
 * milliseconds, if the world says nothing else. The state machine waits for the node's messages without a
 * limit of its own, so it is kept here. A node itself ends a connection that has not signed in after ten
 * seconds (`auth_timeout_ms` in crates/node-core); this is longer, so that a node that works is always the
 * one to decide, and only one that says nothing at all is given up here.
 */
const SIGN_IN_MS = 15_000;
/**
 * What `nodeLost` gives as its reason when the node ended the connection because another client with the
 * same device key signed in there (`ByeReason::Replaced`, as crates/client-web writes it).
 */
const REPLACED = 'bye: Replaced';
/**
 * The longest `leave` waits for the transport to say that the goodbyes have gone out, in milliseconds. A
 * node or a peer that takes nothing any more must not keep a host from ending.
 */
const LEAVE_WAIT_MS = 2_000;
/**
 * How long the store of a world that has one (`keptBlobs` in `WorldOptions`) may say nothing before what it
 * was asked for is fetched from the host, in milliseconds. It answers within a few, unless it hangs.
 */
const RECALL_WAIT_MS = 1_000;

/** One node as `Network.nodes` gives it. */
export interface NodeStatus {
  /** The node's id in hex. */
  id: string;
  /** The node's WebSocket address, or an empty text for a node the transport found by itself. */
  url: string;
  /** Whether this client is signed in to the node at this moment. */
  ready: boolean;
  /** Whether the network has given the node up for good (see `nodeRetired` in `NetworkEvents`). */
  retired: boolean;
}

/** What the network counts, each a total since it began. They are named after apps/bot's counters of the same things. */
export interface NetworkCounters {
  /** How many times a visitor of the own block was told the name of the scene in force. */
  scenesSent: number;
  /** The bytes of the messages for a `blob` channel that the transport was handed and did not end the link over. */
  blobBytesSent: number;
  /** The bytes of the messages that arrived on a `blob` channel. */
  blobBytesReceived: number;
  /** How many messages for a `blob` channel the transport did not take, each of which ended its link. */
  blobSendsRefused: number;
}

/**
 * What became of a payload handed to `Network.sendProgram`, in the state machine's own words
 * (`ProgramSend` in crates/client-core, as crates/client-web spells it):
 *
 * - `queued`: it is taken, and goes out now or as soon as the protocol's rates allow, behind everything
 *   taken for that peer before it. It is lost if the link closes or the visit ends first.
 * - `not-linked`: the peer may not be sent one now. It is not joined, or it is not the other end of a
 *   visit, or the text names no peer at all, or the network has not begun or has ended.
 * - `too-long`: the payload is longer than the protocol carries (16 KiB), whoever it is for.
 * - `full`: as much waits for that peer as may. Whoever sends tries again later or gives up.
 *
 * Only a payload answered `queued` is kept: with any other word nothing of it is held anywhere.
 */
export type ProgramSend = 'queued' | 'not-linked' | 'too-long' | 'full';

/** What the network counts of the payloads of programs, each a total since it began. */
export interface ProgramCounters {
  /** The payloads handed to `sendProgram` that were answered `queued`, and their bytes together. */
  sent: number;
  bytesSent: number;
  /** The payloads handed to `sendProgram` that were not taken: answered `not-linked`, `too-long` or `full`. */
  refused: number;
  /** The payloads that peers handed over (`peerProgram`), and their bytes together. */
  received: number;
  bytesReceived: number;
}

/** One node connection this network keeps up, or knows the node of. */
interface NodeLink {
  /** Where the node is. The address is empty for a node the transport found by itself. */
  address: NodeAddress;
  /** Whether the state machine is signed in there. */
  ready: boolean;
  /** Whether the node said that another client with this device's key took the session: it is not connected to again. */
  retired: boolean;
  /** How long to wait before the next attempt to connect, before it is varied, in milliseconds. */
  waitMs: number;
  /** The wait before the next attempt, while one runs. */
  timer: ReturnType<typeof setTimeout> | undefined;
  /** What gives the connection up if it is not signed in by then: set while it is open and not signed in. */
  signIn: ReturnType<typeof setTimeout> | undefined;
}

/**
 * The network as a system: the client state machine, begun in `start` and driven from then on by what
 * the transport reports, by what it is asked (`setPose`, `claim`, `setScene` and the like) and by its
 * own deadlines. What it hears it emits (`NetworkEvents`), and it calls no other system.
 *
 * The state machine's deadlines are kept by a timer of this system's own, so nobody has to call it for
 * time to pass: a world that never calls `setPose` still signs in, announces, serves and times out. What
 * `setPose` adds is the pose itself and its time. A host, whose figure stands still, hands over the same
 * pose every tick, and that is all it needs to do to be seen standing there at the present moment.
 */
export class Network extends System<NetworkEvents> {
  /** The I/O the state machine's messages go through, from `init` on. */
  #transport!: Transport;
  #routes?: Routes;

  /**
   * The person's root seed, or what gives it when the network begins, from `init` on. Undefined in a
   * world that gave `identity`: its seeds are handed to the state machine in `init` and not kept here.
   */
  #seed: Uint8Array | (() => Uint8Array) | undefined;

  /** Whether the state machine is made with a host's settings, and its upload rate if the world named one. */
  #host = false;
  #uploadBytesPerSecond: number | undefined;

  /** What keeps blobs for the next time, if the world has it. */
  #kept: KeptBlobs | undefined;

  /**
   * Whether this network connects to its nodes itself, because the world gave `nodes`, and the node
   * connections by their numbers: one for each node given, or the one node a transport found by itself.
   */
  #dials = false;
  readonly #nodes: NodeLink[] = [];

  /** The shortest and the longest wait before connecting again to a node that was lost, in milliseconds. */
  #reconnectMinMs = RECONNECT_MIN_MS;
  #reconnectMaxMs = RECONNECT_MAX_MS;

  /** How long a node may take to sign this client in, in milliseconds. */
  #signInMs = SIGN_IN_MS;

  /**
   * The state machine's module being loaded, from `init` on: from the bytes the world was given, or else
   * fetched. `#begin` waits for it.
   */
  #module!: Promise<unknown>;

  /**
   * The state machine. It is made as the network begins, or in `init` in a world that gave `identity`,
   * and is there whenever the transport reports and from `ready` on. `#made` says whether it is there.
   */
  #client!: WebClient;
  #made = false;

  /** The identity the state machine acts for, in hex: from `ready` on, or from `init` on in a world that gave `identity`. */
  #identity: string | undefined;

  /** This device's key in hex, from when `#identity` is there. */
  #key: string | undefined;

  /** `ready` has been emitted: the transport is started, and what the state machine queues is carried out. */
  #ready = false;

  /** Something was asked of the state machine before `ready`, so it may have queued what is carried out then. */
  #owed = false;

  /** The goodbye that `leave` began, and whether it was begun: from then on the state machine is run no more. */
  #leaving: Promise<void> | undefined;
  #left = false;

  /** The peers that are joined now: those `peerJoined` told of and `peerLeft` has not. */
  readonly #joined = new Set<string>();

  /** What `counters` gives, but for what the state machine counts itself. */
  #blobBytesSent = 0;
  #blobBytesReceived = 0;
  #blobSendsRefused = 0;

  /** What `programCounters` gives. */
  #programsSent = 0;
  #programBytesSent = 0;
  #programsRefused = 0;
  #programsReceived = 0;
  #programBytesReceived = 0;

  /**
   * The peer whose `blob` channel is being handed a message at this moment, and whether the transport
   * reported that link closed meanwhile, which is how it says that it did not take the message.
   */
  #blobTo: string | undefined;
  #blobRefused = false;

  /** Why this system is giving a node connection up, while it tells the state machine so: see `#unanswered`. */
  #lostWhy: string | undefined;

  /** How the client stands with the node, in the words `stats` gives. */
  #nodeState = 'starting';

  /** What runs the state machine when its next deadline comes, if it has one. */
  #timer: ReturnType<typeof setTimeout> | undefined;

  /** When `#timer` runs the state machine, if it is set. */
  #timerAt: number | undefined;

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
      this.#nodes[NODE] = { address: { id, url: '' }, ready: false, retired: false, waitMs: 0, timer: undefined, signIn: undefined };
      this.#pump();
    },
    nodeNotFound: (reason) => {
      this.#nodeState = `not found (${reason})`;
    },
    nodeConnecting: () => {
      this.#nodeState = 'connecting';
    },
    nodeConnected: (id, node = NODE) => {
      this.#nodeState = 'signing in';
      const link = this.#nodes[node];
      // None once the network is ending: a wait begun now would be cleared by nobody.
      if (link && !this.#left && !this.#destroyed) {
        clearTimeout(link.signIn);
        link.signIn = setTimeout(() => this.#unanswered(node), this.#signInMs);
      }
      this.#client.node_connected(node, id, Date.now());
      this.#pump();
    },
    nodeFrame: (bytes, node = NODE) => {
      this.#client.node_frame(node, bytes, Date.now());
      this.#pump();
    },
    nodeDisconnected: (node = NODE) => {
      // Why the state machine gave the node up says more than that the connection then closed.
      if (!this.#nodeState.startsWith('lost')) this.#nodeState = 'disconnected';
      const link = this.#nodes[node];
      if (link) {
        link.ready = false;
        clearTimeout(link.signIn);
      }
      this.#client.node_disconnected(node, Date.now());
      this.#pump();
      // A transport that was told its node does nothing more for it: connecting again is decided here.
      if (this.#dials && link) this.#connectLater(node, link);
    },
    linkOpened: (peer) => {
      this.#client.link_opened(peer, Date.now());
      this.#pump();
    },
    linkClosed: (peer) => {
      if (peer === this.#blobTo) this.#blobRefused = true;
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
      this.#blobBytesReceived += bytes.length;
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

  /**
   * This device's key in hex: its name as a peer. Undefined until `ready`, or until `init` is done in a
   * world that gave `identity`.
   */
  get key(): string | undefined {
    return this.#key;
  }

  /**
   * The identity this client acts for, in hex. Undefined until `ready`, or until `init` is done in a
   * world that gave `identity`.
   */
  get identity(): string | undefined {
    return this.#identity;
  }

  /**
   * Keeps what `start` begins with and has the state machine's module begin to load (from `wasm`, if the
   * world was given it). The transport is not touched and nothing is emitted before `start`. A world that
   * has a network has to be given `transport`, and `seed` or `identity`; one that gives `nodes` has to
   * give a transport that connects when told, and one that does not a transport that finds its node by
   * itself. This throws if that does not hold.
   *
   * In a world that gave `seed` nothing else begins here: the module loads while the systems after this
   * one are initialised, and a module that cannot be loaded is a failure to start, told of then.
   *
   * In a world that gave `identity` this waits for the module and makes the state machine, so that who
   * the client is (`key`, `identity`) is known when `init` is done and what is asked of the state machine
   * from then on (`claim`, `setScene`) is taken. A module that cannot be loaded, seeds that are not 32
   * bytes each and a node id that is not 64 hex digits fail it, and the world's `init` with it.
   */
  override init(options: WorldOptions): void | Promise<void> {
    const { transport, seed, identity } = options;
    const nodes = options.nodes ?? transport?.nodes;
    if (!transport || (!seed && !identity)) {
      throw new Error("the network needs the option 'transport', and 'seed' or 'identity'");
    }
    if (nodes && !transport.connectNode) {
      throw new Error("a network that is given 'nodes' needs a transport that connects when it is told");
    }
    if (!nodes && transport.connectNode) {
      throw new Error("a transport that connects when it is told needs a network that is given 'nodes'");
    }
    this.#transport = transport;
    this.#host = options.client === 'host';
    this.#uploadBytesPerSecond = options.uploadBytesPerSecond;
    this.#kept = options.keptBlobs;
    this.#signInMs = options.signInMs ?? SIGN_IN_MS;
    if (nodes) {
      this.#dials = true;
      const minMs = Math.max(RECONNECT_FLOOR_MS, options.reconnect?.minMs ?? RECONNECT_MIN_MS);
      this.#reconnectMinMs = minMs;
      this.#reconnectMaxMs = Math.max(minMs, options.reconnect?.maxMs ?? RECONNECT_MAX_MS);
      for (const { id, url } of nodes) {
        this.#nodes.push({ address: { id, url }, ready: false, retired: false, waitMs: minMs, timer: undefined, signIn: undefined });
      }
    }
    this.#module = init(options.wasm && { module_or_path: options.wasm });
    if (identity) return this.#makeGiven(identity.rootSeed, identity.deviceSeed);
    this.#seed = seed;
    // Whether it loaded is asked in `#begin`. Until then a failure is nobody's, and is not to be reported as one.
    this.#module.catch(() => {});
  }

  /**
   * Begins: starts the state machine and has the transport look for the node. It emits nothing before
   * it returns, nor before every system after it has been started: the first event is `ready`, or `failed`.
   */
  override start(): void {
    void this.#begin();
  }

  /**
   * Sets the pose of the local figure (29 floats), and carries out what the state machine has queued:
   * what that reports is emitted before this returns. Cheap: call it every tick. Until `ready` it does
   * nothing, and after `leave` or `destroy` neither.
   */
  setPose(pose: Float32Array): void {
    if (!this.#ready || this.#left || this.#destroyed) return;
    this.#client.set_pose(pose, Date.now());
    this.#pump();
  }

  /**
   * Where each visit stands now: none until `ready`. A visit comes to be asked for, and to wait, without
   * `visitsChanged` saying so, so whoever shows the visits reads this. It makes a new map each time: a
   * few times a second, not every tick.
   */
  visits(): Visits {
    return this.#ready ? this.#readVisits() : new Map();
  }

  /** Whether `host` says that there is nothing in its block, which this client visits. False while it has said nothing yet. */
  saysEmpty(host: string): boolean {
    return this.#ready && this.#client.says_empty(host);
  }

  /**
   * The bytes of the blob with this name in hex, if it has arrived whole. A blob of a scene that is known
   * stays held while the scene stands. The bytes are a copy: ask once and keep them.
   */
  blob(hash: string): Uint8Array | undefined {
    return this.#ready ? this.#client.blob(hash) : undefined;
  }

  /**
   * How the network stands, for whoever shows it to a person: how the client stands with its node, in
   * words, and how many links to peers are open and how many are on their way. `node` is `starting`
   * until `ready`, or `failed to start: …` with what `failed` gave; from `ready` on it is one of
   * `finding the node`, `not found (…)`, `connecting`, `signing in`, `signed in`, `lost (…)` and
   * `disconnected`. With several nodes the words are about the one that was last heard of, and `nodes`
   * says how each stands.
   */
  stats(): { node: string; links: number; opening: number } {
    const links = this.#ready ? this.#transport.links() : { open: 0, opening: 0 };
    return { node: this.#nodeState, links: links.open, opening: links.opening };
  }

  /** The path carrying messages to a peer, including while probing a direct upgrade. */
  peerRoute(peer: string): 'direct' | 'relay' | undefined {
    return this.#routes?.peerRoute(peer);
  }

  /**
   * Every node connection, in the order of their numbers: the nodes the world gave, in the order given,
   * or the one node the transport found, once it has found it.
   */
  nodes(): NodeStatus[] {
    return this.#nodes.map(({ address, ready, retired }) => ({ id: address.id, url: address.url, ready, retired }));
  }

  /**
   * Hosts a block in this box of ground, for at most `maxVisitors` visitors at once, or changes the block
   * this client hosts to that. `box` is five whole numbers in metres: the x and z of the corner with the
   * lowest x and z, the width along x, the depth along z, and the height. The answer is an event:
   * `blockLive`, or `blockRefused` with the reason. The state machine asks the node that arbitrates the
   * box's cell as soon as it is signed in there, and again by itself whenever that node was lost. It
   * throws only for numbers that are no box at all: not five of them, or a side or the height or the cap
   * outside 0 to 65535.
   */
  claim(box: ArrayLike<number>, maxVisitors: number): void {
    this.#machine().claim(Int32Array.from(box), maxVisitors, Date.now());
    this.#pump();
  }

  /**
   * Gives the block up. Nothing is reported about the block itself, only each of its visitors as having
   * left. The scene in force stays in force, for the next claim.
   */
  release(): void {
    this.#machine().release(Date.now());
    this.#pump();
  }

  /**
   * The block this client hosts, as the state machine has it: the five numbers of the box, the cap on
   * visitors, and 1 if a node holds the claim at this moment or else 0. Undefined while nothing is
   * claimed, which is also after a refusal.
   */
  hosting(): Int32Array | undefined {
    return this.#made ? this.#client.hosting() : undefined;
  }

  /** The visitors of the block this client hosts at this moment, each by its key in hex. */
  visitors(): string[] {
    return this.#made ? this.#client.visitors() : [];
  }

  /**
   * How many visitors the scene in force is served to at this moment: the visitors that are joined, which
   * is those a link is open to and that have proved who they are, or none while no scene is in force.
   */
  serving(): number {
    if (!this.#made || this.#client.own_scene() === undefined) return 0;
    return this.#client.visitors().filter((peer) => this.#joined.has(peer)).length;
  }

  /**
   * Puts a scene in force for the block this client hosts, in place of the one before, and returns its
   * manifest's name in hex. `manifest` is the encoded manifest (`mv_proto::Manifest`). `blobs` holds the
   * bytes of the blobs it lists, in any order: one that is held from the scene in force may be left out,
   * and one may be given more than once. Every visitor is told of the new scene, and fetches of it what
   * it does not hold. A manifest that is the one in force already changes nothing. It throws if the
   * manifest cannot be read, a blob is given that it does not list, or one it lists is neither given nor
   * held; nothing has changed then. The scene does not depend on the claim: it can be set before the
   * block is live and stays in force while the block is suspended.
   */
  setScene(manifest: Uint8Array, blobs: Uint8Array[]): string {
    const name = this.#machine().set_scene(manifest, blobs, Date.now());
    this.#pump();
    return name;
  }

  /** Takes the scene in force out, so that the block has no content. Every visitor is told. */
  clearScene(): void {
    this.#machine().clear_scene(Date.now());
    this.#pump();
  }

  /** The name in hex of the scene in force for the block this client hosts, or undefined if there is none. */
  ownScene(): string | undefined {
    return this.#made ? this.#client.own_scene() : undefined;
  }

  /** What the network has counted since it began. */
  counters(): NetworkCounters {
    return {
      scenesSent: this.#made ? this.#client.scenes_sent() : 0,
      blobBytesSent: this.#blobBytesSent,
      blobBytesReceived: this.#blobBytesReceived,
      blobSendsRefused: this.#blobSendsRefused,
    };
  }

  /**
   * Hands the state machine `bytes` to send `peer`, named by its key in hex, as bytes of the program of
   * the block the two share, and says what became of them (`ProgramSend`). The two must be the two ends
   * of a visit and joined: this client visits the block `peer` hosts, or `peer` visits the block this
   * client hosts. The same call serves both. Nothing here reads the bytes.
   *
   * The state machine keeps to the protocol's rates towards each peer and holds what waits for them
   * (crates/proto, at `PeerReliable::Program`), so a payload answered `queued` may leave a moment later;
   * the network's own timer sees to that, and nobody has to call again. What this causes is carried
   * out, and what the state machine reports meanwhile is emitted, before this returns. It never throws
   * for what it is handed: before `ready`, and after `leave` or `destroy`, the answer is `not-linked`.
   */
  sendProgram(peer: string, bytes: Uint8Array): ProgramSend {
    if (!this.#ready || this.#left || this.#destroyed) {
      this.#programsRefused += 1;
      return 'not-linked';
    }
    const answer = this.#client.send_program(peer, bytes, Date.now()) as ProgramSend;
    if (answer === 'queued') {
      this.#programsSent += 1;
      this.#programBytesSent += bytes.length;
    } else {
      this.#programsRefused += 1;
    }
    this.#pump();
    return answer;
  }

  /** What the network has counted of the payloads of programs since it began. */
  programCounters(): ProgramCounters {
    return {
      sent: this.#programsSent,
      bytesSent: this.#programBytesSent,
      refused: this.#programsRefused,
      received: this.#programsReceived,
      bytesReceived: this.#programBytesReceived,
    };
  }

  /**
   * When this device's certificate runs out, in milliseconds since 1970, or undefined while the state
   * machine is not made yet. A certificate does not change while the state machine lives: a page's is
   * good for a day and a host's for thirty, each counted from when the state machine was made. Once it
   * has run out, nodes refuse the client's sign-in and peers its links, and only a client that is started
   * again has another.
   */
  certificateExpires(): number | undefined {
    return this.#made ? this.#client.certificate_expires : undefined;
  }

  /**
   * Says goodbye to every node and every peer, so that they drop this client at once instead of timing
   * it out, and is done when the goodbyes have gone out or it is clear that they will not: when the
   * transport says so (`Transport.drained`), at once with a transport that does not say, and after
   * `LEAVE_WAIT_MS` at the latest. What the state machine reports while it leaves is emitted before this
   * returns: every visitor and every peer as having left, every block as gone.
   *
   * From then on the state machine is run no more and no node is connected to again, so all that is
   * left to do with this network is `destroy`. `destroy` may be called at once: the transport is then
   * stopped when this is done. Whoever gives a block up for good calls `release` first. A second call
   * gives the promise of the first, and before `ready` or after `destroy` there is nobody to say goodbye
   * to and the promise is done at once.
   */
  leave(): Promise<void> {
    if (this.#leaving) return this.#leaving;
    if (!this.#ready || this.#destroyed) return Promise.resolve();
    this.#client.leave(Date.now());
    this.#pump();
    this.#left = true;
    this.#stopTimers();
    for (const link of this.#nodes) link.ready = false;
    const drained = this.#transport.drained?.() ?? Promise.resolve();
    this.#leaving = new Promise((done) => {
      const timer = setTimeout(done, LEAVE_WAIT_MS);
      const over = (): void => {
        clearTimeout(timer);
        done();
      };
      drained.then(over, over);
    });
    return this.#leaving;
  }

  /**
   * Ends the network: the transport is stopped, which closes every node connection and every link, and
   * the state machine is run no more, so nothing is emitted from then on, also not if `setPose` is called
   * again. It says no goodbye first: the nodes and the peers find the connections closed. Whoever wants
   * the goodbye calls `leave` before; the transport is then stopped once that is done, and not before.
   */
  override destroy(): void {
    this.#destroyed = true;
    this.#stopTimers();
    if (this.#leaving) void this.#leaving.then(() => this.#transport.stop());
    else this.#transport?.stop();
  }

  /** Gives up the timer of the state machine's next deadline, every wait before connecting to a node again and every limit on a sign-in. */
  #stopTimers(): void {
    clearTimeout(this.#timer);
    this.#timerAt = undefined;
    for (const link of this.#nodes) {
      clearTimeout(link.timer);
      clearTimeout(link.signIn);
      link.timer = undefined;
    }
  }

  /** The state machine, for what cannot be done without it. It throws while there is none. */
  #machine(): WebClient {
    if (!this.#made) {
      throw new Error("the network has no state machine yet: before 'ready' there is one only in a world that gave 'identity'");
    }
    return this.#client;
  }

  /**
   * Makes the state machine for the identity `rootSeed` names, on the device key `deviceSeed` gives, with
   * a host's settings or a page's as the world said, and gives it the world's list of nodes if the world
   * named them. Neither seed is kept, and an error it throws says nothing of them.
   */
  #make(rootSeed: Uint8Array, deviceSeed: Uint8Array): WebClient {
    let client: WebClient;
    const settings = this.#host ? ClientOptions.host() : new ClientOptions();
    try {
      if (this.#uploadBytesPerSecond !== undefined) settings.upload_bytes_per_s = this.#uploadBytesPerSecond;
      if (this.#kept) settings.recall_wait_ms = RECALL_WAIT_MS;
      client = WebClient.with_options(rootSeed, deviceSeed, settings, Date.now());
    } finally {
      settings.free();
    }
    this.#kept?.begin(client.id);
    // With the list the state machine believes a block only from the node that arbitrates its cell, and
    // sends a claim to that node (see crates/client-web).
    if (this.#dials) client.set_world(this.#nodes.map((link) => link.address.id), Date.now());
    this.#client = client;
    this.#made = true;
    return client;
  }

  /** The rest of `init` in a world that gave `identity`: waits for the module and makes the state machine. */
  async #makeGiven(rootSeed: Uint8Array, deviceSeed: Uint8Array): Promise<void> {
    await this.#module;
    const client = this.#make(rootSeed, deviceSeed);
    this.#identity = client.id;
    this.#key = client.key;
  }

  /** Connects to the node with this number, unless it is given up or the network is ending. */
  #connect(node: number, link: NodeLink): void {
    if (link.retired || this.#left || this.#destroyed) return;
    this.#nodeState = 'connecting';
    this.#transport.connectNode!(node, link.address);
  }

  /**
   * Has the node with this number connected to again after its wait, varied by `RECONNECT_JITTER`. The
   * wait after that is twice as long, up to the longest, until a sign-in makes it the shortest again.
   */
  #connectLater(node: number, link: NodeLink): void {
    if (link.retired || this.#left || this.#destroyed) return;
    const varied = link.waitMs * (1 - RECONNECT_JITTER + 2 * RECONNECT_JITTER * Math.random());
    link.waitMs = Math.min(link.waitMs * 2, this.#reconnectMaxMs);
    clearTimeout(link.timer);
    link.timer = setTimeout(() => {
      link.timer = undefined;
      this.#connect(node, link);
    }, varied);
  }

  /**
   * The node with this number has had `#signInMs` since its connection opened and has not signed this
   * client in: the connection is given up. The state machine is told at once that it ended, so it reports
   * the loss (`#nodeLost`) and takes nothing more from that connection, however late an answer comes and
   * however long the close takes with a node that does not answer that either. Then the transport closes
   * it, and what follows is what follows any other close: the transport reports it, and the node is
   * connected to again after the usual wait.
   */
  #unanswered(node: number): void {
    this.#lostWhy = `no answer to the sign-in within ${this.#signInMs / 1000} s`;
    this.#client.node_disconnected(node, Date.now());
    this.#pump();
    this.#lostWhy = undefined;
    // Whoever heard of the loss may have ended the network, and its transport with it.
    if (!this.#left && !this.#destroyed) this.#transport.disconnectNode(node);
  }

  /**
   * Makes the state machine, unless `init` made it, and starts the transport, then emits `ready`; or
   * emits `failed` with what went wrong on the way. Either is emitted after `start` has returned, since
   * the module is awaited first. A network that connects to its nodes itself does so right after `ready`,
   * and then carries out what the state machine was asked before.
   */
  async #begin(): Promise<void> {
    let client: WebClient;
    try {
      await this.#module;
      if (this.#destroyed) return;
      if (this.#made) {
        client = this.#client;
      } else {
        // A seed that is to be read first is read here, so that one that cannot be read is a failure to start.
        const seed = typeof this.#seed === 'function' ? this.#seed() : this.#seed!;
        // The second seed is this device's own: each client that runs has another, whoever it acts for.
        client = this.#make(seed, randomBytes(32));
      }
      if (this.#transport.relay) {
        this.#routes = routes(this.#transport, client, () => this.#pump());
        this.#transport = this.#routes;
      }
      this.#transport.start(this.#events, { blobLowMark: WebClient.blob_low_mark() });
    } catch (error) {
      this.#nodeState = `failed to start: ${error}`;
      this.emit('failed', error);
      return;
    }
    // The transport reports nothing before its `start` has returned, so `ready` is ahead of all it causes.
    this.#identity = client.id;
    this.#key = client.key;
    this.#ready = true;
    this.#nodeState = 'finding the node';
    this.emit('ready', this.#identity, this.#key);
    if (this.#dials) this.#nodes.forEach((link, node) => this.#connect(node, link));
    if (this.#owed) this.#pump();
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
   * `leave` and after `destroy` it does neither, so that no timer outlives the network. Before `ready` it
   * does neither either, and what is queued then is carried out as the network begins.
   */
  #pump(): void {
    if (this.#left || this.#destroyed) return;
    if (!this.#ready) {
      this.#owed = true;
      return;
    }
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
          transport.sendNode(output.bytes, output.node);
          break;
        case 'disconnect-node':
          transport.disconnectNode(output.node);
          break;
        case 'relay-open':
        case 'relay-closed':
        case 'relay-control':
        case 'relay-pose':
        case 'relay-blob':
          this.#routes?.relayEvent(peer, kind, output.bytes);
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
          this.#sendBlob(peer, output.bytes);
          break;
        case 'node-ready': {
          const link = this.#nodes[output.node];
          if (link) {
            clearTimeout(link.signIn);
            link.ready = true;
            link.waitMs = this.#reconnectMinMs;
          }
          this.#nodeState = 'signed in';
          this.emit('nodeReady', link?.address.id ?? '');
          break;
        }
        case 'node-lost':
          this.#nodeLost(output.node, output.text);
          break;
        case 'peer-joined':
          this.#joined.add(peer);
          this.emit('peerJoined', peer, output.text);
          break;
        case 'peer-pose':
          if (output.pose) this.emit('peerPose', peer, output.pose, output.time, output.interval);
          break;
        case 'peer-left':
          this.#joined.delete(peer);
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
        case 'block-live':
          if (output.bounds) this.emit('blockLive', output.bounds);
          break;
        case 'block-refused':
          if (output.bounds) this.emit('blockRefused', output.bounds, output.text);
          break;
        case 'block-suspended':
          this.emit('blockSuspended');
          break;
        case 'visitor-joined':
          this.emit('visitorJoined', peer);
          break;
        case 'visitor-left':
          this.emit('visitorLeft', peer);
          break;
        case 'peer-program': {
          // The bytes are a copy of the state machine's, so they are whoever hears them's to keep.
          const bytes = output.bytes;
          this.#programsReceived += 1;
          this.#programBytesReceived += bytes.length;
          this.emit('peerProgram', peer, bytes);
          break;
        }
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
          this.emit('blobReady', peer, output.text);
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
        case 'recall-blobs':
          this.#recall(peer, output.text, output.blobs);
          break;
        case 'keep-blob': {
          const [blob] = output.blobs;
          this.#kept?.keep(output.text, blob, () => this.blob(blob));
          break;
        }
        case 'used-blob':
          this.#kept?.used(output.text, output.blobs[0]);
          break;
        case 'drop-blob':
          this.#kept?.drop(output.text, output.blobs[0]);
          break;
      }
      output.free();
    }
    if (visitsChanged) this.emit('visitsChanged', this.#readVisits());
  }

  /**
   * The state machine lost a node connection, and `said` is its reason. Where this system ended the
   * connection itself it knows better why, and `#lostWhy` is reported in its place. After `REPLACED` a network that
   * connects to its nodes itself gives the node up: the connection is closed by what the state machine
   * asks next, and is not opened again.
   */
  #nodeLost(node: number, said: string): void {
    const link = this.#nodes[node];
    const reason = this.#lostWhy ?? said;
    if (link) {
      link.ready = false;
      clearTimeout(link.signIn);
    }
    this.#nodeState = `lost (${reason})`;
    const id = link?.address.id ?? '';
    const retires = this.#dials && link !== undefined && reason === REPLACED && !link.retired;
    if (retires) {
      link.retired = true;
      clearTimeout(link.timer);
      link.timer = undefined;
    }
    this.emit('nodeLost', reason, id);
    if (retires) this.emit('nodeRetired', id);
  }

  /**
   * Hands the transport one message for the `blob` channel to `peer`, and counts it: as sent, or as
   * refused if the transport reported the link closed before it returned, which is how it says that the
   * channel did not take the message.
   */
  #sendBlob(peer: string, bytes: Uint8Array): void {
    this.#blobTo = peer;
    this.#blobRefused = false;
    try {
      this.#transport.sendBlob(peer, bytes);
    } finally {
      this.#blobTo = undefined;
    }
    if (this.#blobRefused) this.#blobSendsRefused += 1;
    else this.#blobBytesSent += bytes.length;
  }

  // ---- content ----

  /**
   * The scene of the block `host` hosts became known. It is read as it stands now: if it is gone again
   * already, the output that says so follows, and if it is a newer one, so does a second report of it.
   */
  #sceneKnown(host: string): void {
    const scene = this.#client.scene(host);
    if (!scene) return;
    const [x, y, z] = scene.size;
    const blobs = scene.file_blobs;
    const known: Scene = {
      manifest: scene.manifest,
      size: [x, y, z],
      main: scene.main,
      files: scene.paths.map((path, index): SceneFile => ({ path, blob: blobs[index] })),
      blobs: scene.blobs,
    };
    scene.free();
    this.emit('sceneKnown', host, known);
  }

  /** Asks the world's store for these blobs of the block `host` hosts, and tells the state machine each answer as it comes. */
  #recall(host: string, owner: string, blobs: string[]): void {
    // What an answer causes is carried out by `#carryOut`, which called this, for as long as this runs.
    let asking = true;
    this.#kept?.recall(owner, blobs, (blob, bytes) => {
      if (this.#left || this.#destroyed) return;
      this.#client.recalled(host, blob, bytes, Date.now());
      if (!asking) this.#pump();
    });
    asking = false;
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
     * person. A world that has a network has to be given one, or what reads it, or else `identity`. What
     * reads it is called once, as the network begins, and if it throws, the network fails to start with
     * what it threw (`failed` in `NetworkEvents`) while the rest of the world goes on. The device's key is
     * then made anew each time the network begins, which is what a page does.
     */
    seed?: Uint8Array | (() => Uint8Array);
    /**
     * Who the client is, given whole from outside, as two secrets of 32 random bytes each: `rootSeed` is
     * the person, the same in every client of theirs, and `deviceSeed` is this device. A client that keeps
     * its device seed has the same key each time it runs, so a node takes it for the same device and lets
     * it take its own session over. It is what a block's host gives, and it is read in place of `seed`.
     * The state machine is then made in `init` (see `Network.init`).
     */
    identity?: { rootSeed: Uint8Array; deviceSeed: Uint8Array };
    /**
     * Which settings the state machine is made with. `host` is a block's host: it visits no block, keeps
     * content by a host's budgets and holds a certificate for thirty days. `page`, or nothing, is a
     * visitor's page: it visits the blocks its figure is near and holds a certificate for a day.
     */
    client?: 'page' | 'host';
    /**
     * How many bytes of content a second the client sends to all its visitors together. The state
     * machine's own rate if left out.
     */
    uploadBytesPerSecond?: number;
    /**
     * What keeps the files of visited blocks for the next time this world is made, so that a host is asked
     * for nothing but what has changed (`KeptBlobs`). Left out, everything is fetched again.
     */
    keptBlobs?: KeptBlobs;
    /**
     * The nodes of the world, each by its id in hex and its WebSocket address, taken to be the world's
     * whole list. A network that is given them connects to every one itself, the first as node connection
     * 0 and so on, through a transport that connects when told (`Transport.connectNode`), and connects
     * again to one it lost. Left out, the transport finds the one node by itself, which is what a page's
     * does.
     */
    nodes?: NodeAddress[];
    /**
     * How long a network that was given `nodes` waits before it connects again to a node it lost, in
     * milliseconds: `minMs` at first and twice as long each time up to `maxMs`, each wait varied by a
     * quarter either way. From 500 to 10000 if left out.
     */
    reconnect?: { minMs: number; maxMs: number };
    /**
     * How long a node may take from when the connection to it opens until this client is signed in, in
     * milliseconds. A connection that takes longer is given up (`nodeLost`) and made again like one that
     * was lost. 15000 if left out, which is more than a node itself gives a client.
     */
    signInMs?: number;
    /**
     * The bytes of the client state machine's module (mv_client_web_bg.wasm in ../wasm). Left out, the
     * module is fetched from beside the file that loads it, which is what a page does. Where that cannot
     * be fetched, as in Node, the bytes are given here.
     */
    wasm?: ArrayBuffer | ArrayBufferView<ArrayBuffer>;
  }
}
