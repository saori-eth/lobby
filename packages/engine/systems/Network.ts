// The network: the client state machines (mv-client-core and mv-content, compiled to WASM in ../wasm)
// and the system that drives them. The state machines decide everything about the protocol and do no
// I/O themselves. The system hands them what a transport reports of the node and the peers (see
// ../extras/transport/Transport) and carries out what they ask for: what is I/O it passes to the transport, and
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
// connection to every node, connecting again when one is lost. Which nodes those are may change while it
// runs (`setNodes`). A page that was given the world's list connects to its nodes in the same way.
//
// In a world with areas (../extras/world/WorldList) a client is not connected to every node: only to those the state
// machine wants (`wanted_nodes` of packages/network/client-web), which are the nodes of the ground around it, of
// its own block and of the blocks it visits. One that is no longer wanted is let go after `UNWANTED_MS`. A world
// without areas wants every node, and nothing of this happens there.

import { System } from './System';
import type { WorldOptions } from '../World';
import { routes } from '../extras/transport/TransportRoutes';
import type { Routes } from '../extras/transport/TransportRoutes';
import { linkSockets } from '../extras/transport/TransportSockets';
import type { LinkSocketHears, SocketTransport } from '../extras/transport/TransportSockets';
import type { NodeAddress, Transport, TransportEvents } from '../extras/transport/Transport';
import { areaArgs, sameAreas, worldError } from '../extras/world/WorldList';
import type { Area } from '../extras/world/WorldList';
import type { VoiceChannels, VoiceChannelEvents } from '../extras/voice/VoiceNetwork';
import init, { ClientOptions, WebClient, blob_name, blob_path, max_avatar_len, max_exterior_len, skyline_path } from '../wasm/mv_client_web';

/**
 * Why the nodes refused a visit to a block (`mv_proto::VisitRefusal`), as packages/network/client-web spells it.
 * `incompatible` covers both mismatched peer versions and a visitor too old for a direct host.
 */
export type VisitRefusal = 'full' | 'too-many' | 'no-block' | 'incompatible';

/**
 * Where a visit stands (`mv_client_core::VisitStatus`), as packages/network/client-web spells it: asked for and not
 * answered yet, admitted, refused (the reason says so, and the state machine asks again by itself), or
 * waiting for the state machine to ask again because the node ended the visit or was asked too recently.
 */
export type VisitStatus = 'asking' | 'visiting' | VisitRefusal | 'waiting';

/** Where every visit stands, by the peer that hosts the block. A block is visited at both nodes that decide over its ground, and this is where the two together stand. */
export type Visits = ReadonlyMap<string, VisitStatus>;

/**
 * What is in a block this client visits, as its host's manifest declares it (`mv_proto::Manifest`, by way
 * of `Scene` in packages/network/client-web): one program, which is a list of files and the box it is written for.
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
 * What keeps blobs for longer than the page lives (../extras/stores/BlobStore is the page's, and says how). The state
 * machine decides what is asked of it, asks it before it asks a host, and checks every byte it gives.
 * None of its calls throws.
 *
 * `owner` is the identity in hex the block belongs to for which a blob is wanted or kept, as the host's own
 * certificate proved it. What was kept for one owner is never given for another: packages/network/client-web says
 * why, under *Content*. For avatar files, which come from the world's nodes and from no host, it is `AVATAR_FILES`.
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

/** What avatar files are kept for in place of an owner (`KeptBlobs`). It is no identity. */
export const AVATAR_FILES = 'avatars';

/** What a `BlobDownloads` says of the blobs it fetches, each named in hex. */
export interface DownloadHears {
  /** So many bytes of the blob have come so far. */
  some(blob: string, bytes: number): void;
  /** The blob has come whole, or could not be had. Nothing more is said of it. The bytes are the hearer's to keep. */
  done(blob: string, bytes?: Uint8Array): void;
}

/**
 * What fetches blobs over HTTPS from the address a block's host named (../extras/transport/FileDownloads is the
 * page's). The state machine decides what is fetched so, goes back to the link to the host when it does not work,
 * and checks every byte. None of its calls throws.
 */
export interface BlobDownloads {
  /**
   * Fetches each of these blobs, whose lengths are known, from `address`, a `/` and its name, for the block `host` hosts.
   * `hears` is told nothing before this returns, and then `done` once for each blob that was not left.
   */
  get(host: string, address: string, blobs: readonly { blob: string; length: number }[], hears: DownloadHears): void;
  /** Ends every fetch for `host`, or for every host, and says no more of them. */
  leave(host?: string): void;
}

/**
 * What the network reports, as the events of `Network`: for each name, what its listeners are given. An
 * event is emitted as the thing happens: from inside a call that asks something of the state machine
 * (`setPose`, `claim`, `setScene` and the like), which carries out what the state machine has queued, and
 * at any other time, when something arrives from a node or a peer or a deadline of the state machine
 * comes due. None is emitted before every system has been started.
 */
/**
 * Who a client is, given whole from outside. Either the person's root seed and the device's, both 32 secret
 * random bytes, from which the client makes its own certificate; or the device's seed and a certificate for the
 * key it makes, which a page that holds the root seed signed (`certify_device` of the client's WASM module), so
 * that a host acts for the person without the root seed. That certificate is used as it is, and runs out when it
 * says.
 */
export type GivenIdentity = { rootSeed: Uint8Array; deviceSeed: Uint8Array } | { certificate: Uint8Array; deviceSeed: Uint8Array };

/** One of the people out to the view distance, as a node tells of them (`Crowd` in shared/proto), in the world. */
export interface FarPerson {
  /** The node's number for them. */
  id: number;
  position: readonly [number, number, number];
  velocity: readonly [number, number, number];
  /** The two bytes of their identity their colours are taken from. */
  hue: readonly [number, number];
}

export interface NetworkEvents {
  /**
   * The state machine is there, and with it who this client is: `identity` is the identity it acts for
   * and `key` this device's key, its name as a peer, both in hex. It comes once, before the node has been
   * reached, so before every event below.
   */
  ready: [identity: string, key: string];
  /**
   * The world's list of nodes is another (`setNodes`): the ids of the nodes that were added to it, of those
   * that were taken away, and of those that stay at another address. From now on `nodes` gives the new ones, and
   * what is claimed is claimed by the new list. It also comes, with three empty lists, when only the areas changed.
   */
  worldChanged: [added: string[], removed: string[], moved: string[]];
  /**
   * The state machine could not be started, and `error` is what was thrown. It comes once, in place of
   * `ready`, and nothing follows it.
   */
  failed: [error: unknown];
  /** This client has said goodbye to everybody, by `leave` or because its page is going away. */
  left: [];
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
   * gave up because the node did not answer in time (`signInMs` in `WorldOptions`). Four reasons are single
   * words. `older`: the node is of an older version than this client, which connects to it again at once and
   * offers that version. `silent`: nothing came from a node this client was signed in to for too long
   * (`NODE_SILENT_MS` of shared/proto). `removed`: nothing went wrong. The node is no longer on the world's list,
   * and the state machine ended the connection once nothing needed it any more. A node that is off the list is
   * not connected to again, whatever the reason. `unwanted`: nothing went wrong either. In a world with areas the
   * node arbitrates no ground near this client any more, and was let go (`unwantedMs` in `WorldOptions`); it is
   * connected to again once it is wanted again.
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
   * `pose` is the 29 floats described in packages/network/client-web. `time` is the peer's clock at that pose and
   * `interval` how often it is sending, both in milliseconds.
   */
  peerPose: [peer: string, pose: Float32Array, time: number, interval: number];
  /**
   * The pose `peerPose` just told of came with a section behind it: the bytes the other end gave its own
   * `setSection`, 1 to 888 of them. It comes right after that `peerPose` and at no other time, and a pose
   * that came without one says nothing. A section may be lost, like the pose it goes with. It is passed
   * on from any peer that is joined, whether or not the two are in a block together, and the bytes are
   * whatever the far machine wrote: whoever hears them decides whom to believe.
   */
  peerSection: [peer: string, bytes: Uint8Array];
  /** `peer` is gone: its link closed, or the node no longer introduces it. It comes once for each `peerJoined`, after it. */
  peerLeft: [peer: string];
  /**
   * A node listed a block, new or changed. `host` is the peer that hosts it and names it, `owner` the
   * identity it belongs to, and `bounds` the six numbers described in packages/network/client-web.
   */
  blockSeen: [host: string, owner: string, bounds: Int32Array];
  /**
   * No node lists the block `host` hosted any more: it is gone, or too far away to be told of. It comes
   * only after a `blockSeen` for the same host.
   */
  blockGone: [host: string];
  /**
   * So many people are inside the block `host` hosts, none of whom is introduced to somebody on the street. It
   * comes after the `blockSeen` of the same host. A block is empty until this says otherwise, and once it is gone.
   */
  peopleInside: [host: string, people: number];
  /**
   * The state machine asks to visit the blocks the avatar is near by itself, and one of those visits
   * started, was refused, or is over (this client is no longer a visitor, or gave up a refused visit; the
   * state machine may ask again by itself while the avatar stays near). `visits` is where each stands now.
   * This is how tools/bot follows its visits too: the report says when to look, not what to believe.
   */
  visitsChanged: [visits: Visits];
  /**
   * What is known of the preview of the building at this corner has changed, after `watchSkyline`. Both nodes of
   * a block send its preview, over a session or, from afar in a world with areas, over plain HTTP by tiles
   * (`Transport.fetchSkyline`), and the state machine tells of the one that counts. `bounds` begins with the five
   * numbers of `blockSeen`, and `parts` is the whole preview (extras/block/FacadePreview), or empty when there is
   * none any more.
   */
  facade: [bounds: Int32Array, parts: Uint8Array, detail: string];
  /** A requested compressed drawing. Only the hash that `facade` or `farBlock` told of last can answer. */
  exterior: [bounds: Int32Array, hash: string, bytes: Uint8Array];
  /** No place gave a requested drawing, and no node can be asked for it on a connection. Ask again after a while. */
  exteriorMissed: [bounds: Int32Array, hash: string];
  /**
   * What is known of the block at this corner has changed, after `watchBlocks`: every block out to there is told of,
   * near and far, however it became known. `hash` names its drawing, for `requestExterior`, and `length` says how many
   * bytes that has, or 0 if nobody said. Without a drawing `hash` is empty and `solids` are the first of its preview. With
   * neither the block is gone.
   */
  farBlock: [bounds: Int32Array, hash: string, length: number, solids: Uint8Array];
  /**
   * The node with this id has sent `percent` of the previews around the place where the visitor arrived. One
   * too old to have any says 100 as soon as it is signed in to. It starts again after `nodeLost`.
   */
  skylineProgress: [node: string, percent: number];
  /**
   * The node asked with `watchCrowd` told of the people on the street out to the view distance who are no peers
   * here (`Crowd` in shared/proto). If `whole` they are everybody, and whoever was told of before and is not
   * among them is gone; else they are those near, and the others stay as they were. When that node is lost or
   * another is asked, an empty whole crowd comes first.
   */
  crowd: [whole: boolean, people: FarPerson[]];
  /**
   * What follows is about the block this client hosts itself, after `claim`.
   *
   * The block is live: the claim is granted, also when it is granted again after `blockSuspended`. Two nodes
   * decide over the ground of a block, and it stays live while either of them holds the claim, so nothing is
   * reported when one of them comes or goes: `hosting` says which of the two hold it. `bounds` is the
   * block as the nodes hold it: the six numbers of `blockSeen`, the sixth being the cap on visitors that
   * was claimed.
   */
  blockLive: [bounds: Int32Array];
  /**
   * The claim does not stand and the state machine has stopped asking. It can come while the block is live,
   * after somebody else has held the ground at the first of its two nodes for half a minute. `bounds` is the
   * box and the cap that were claimed, and `why` is `out-of-bounds`, `not-owner`, `identity-hosting` or `taken`.
   */
  blockRefused: [bounds: Int32Array, why: string];
  /**
   * No node holds the claim any more: the block is lost with the connection to the last one that did. The
   * state machine claims it again by itself once it is signed in to one of its two nodes, and `blockLive` or
   * `blockRefused` follows then.
   */
  blockSuspended: [];
  /**
   * It is time to tell the others of the person's avatar file with this name in hex (`setAvatarFile`): a node has it, or
   * none will and they can have it of this page alone. It comes once for each file, and may come before `setAvatarFile`
   * has returned.
   */
  avatarFileReady: [name: string];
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
   * they are whatever the far machine wrote (see ../extras/program/ProgramFrames for what an engine writes).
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
  /**
   * Who the person at `peer` says they are, in place of what they said before: the bytes the other end gave its own
   * `setAbout`, or none when they took it back. Nobody has looked at them: whoever hears them decides what to believe.
   * It comes only while `peer` is joined, and never from the host of a block.
   */
  peerAbout: [peer: string, statement: Uint8Array];
  /** A file that was wanted of the person at `peer` (`wantPersonFile`) has come: its name in hex, and its bytes, which are that file and a stranger's. */
  personFile: [peer: string, name: string, bytes: Uint8Array];
  /** It could not be had of them now, and is not wanted any more. */
  personFileMissed: [peer: string, name: string];
  peerEmote: [peer: string, id: number, elapsed: number, clip: Uint8Array];
  /**
   * The avatar file with this name in hex is here, after `wantAvatarFile`: from what this browser keeps, or from a node or
   * its cache. `bytes` are the file, by their length and hash, and nothing else is known of them: whoever made the file is
   * a stranger. It comes once for each time a file was wanted, and may come before `wantAvatarFile` has returned.
   */
  avatarFile: [name: string, bytes: Uint8Array];
  /**
   * No node gave the avatar file with this name in hex, which is wanted (`wantAvatarFile`). They are asked again after a
   * while, and this comes again, until the file is here or forgotten. It may come before `wantAvatarFile` has returned.
   */
  avatarFileMissed: [name: string];
  /**
   * The person at `peer` wrote `text` to whoever sees what they see, and this person does: it is to be shown as text and
   * nothing else. It comes only while `peer` is joined.
   */
  peerSaid: [peer: string, text: string];
  /**
   * Somebody whom the person follows (`setFollowing`), and who follows them back, is signed in at `peer` as `identity`,
   * in the cell `cell` of 64 m (x, then z), as a node said: new, or moved to another cell.
   */
  friendSeen: [peer: string, identity: string, cell: Int32Array];
  /** The friend at `peer` is gone: signed out, or one of the two follows the other no longer. It comes after a `friendSeen`. */
  friendGone: [peer: string];
}

/**
 * The node connection of a transport that finds its node by itself, as the state machine numbers its node
 * connections: such a transport has one, and leaves the number out of what it reports.
 */
const NODE = 0;
/**
 * How long a network that connects to its nodes itself waits before it connects again to one it lost, in
 * milliseconds, if the world says nothing else: `RECONNECT_MIN_MS` at first, and twice as long after each
 * attempt that did not end in a sign-in, up to `RECONNECT_MAX_MS`. They are tools/bot's times.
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
 * seconds (`auth_timeout_ms` in apps/node/core); this is longer, so that a node that works is always the
 * one to decide, and only one that says nothing at all is given up here.
 */
const SIGN_IN_MS = 15_000;
/**
 * What `nodeLost` gives as its reason when the node ended the connection because another client with the
 * same device key signed in there (`ByeReason::Replaced`, as packages/network/client-web writes it).
 */
const REPLACED = 'bye: Replaced';
/**
 * What `nodeLost` gives as its reason when the node does not speak the version the state machine offered it,
 * and there is a lower one to offer next (`NodeLostReason::Older`, as packages/network/client-web writes it).
 */
const OLDER = 'older';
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
/**
 * How long a node that is connected to may go unwanted in a world with areas before its connection is closed, in
 * milliseconds, if the world says nothing else: so that whoever walks along the edge of two areas does not
 * connect and close again and again.
 */
const UNWANTED_MS = 30_000;
/** What `nodeLost` gives as its reason when this network let a node go that was no longer wanted. */
const UNWANTED = 'unwanted';
/**
 * How often, at the most, the state machine is asked which nodes it wants, in milliseconds. It is asked after
 * every step it takes, which is many times a second, and what it wants changes with whole districts.
 */
const WANTED_EVERY_MS = 250;

/**
 * How long a fetch of a tile of previews may take before it is given up and reported as failed, in milliseconds:
 * well within the time after which the state machine takes it for failed by itself.
 */
const SKYLINE_FETCH_MS = 12_000;

/**
 * How long a fetch of an avatar file or of a block's exterior may go on with nothing coming before the next place is
 * asked, and how long either may take in all, in milliseconds: both less than the state machine waits for an avatar file
 * by itself. The frame a cache is asked through may take three seconds to load the first time.
 */
const FILE_SILENT_MS = 5_000;
const AVATAR_FETCH_MS = 25_000;
const EXTERIOR_FETCH_MS = 10_000;
/** The same for a list of blocks. */
const LIST_FETCH_MS = 25_000;

/** A fetch of a file under way: its name in hex, or its path if it has none, and what ends it. */
interface FileFetch { name: string; controller: AbortController }

/** Where a file is asked for: at the cache at `cache`, or else at the node with the id `node`. */
interface FilePlace { node: string; cache: string | undefined }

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
  /**
   * `false` for a node that this client is not to be connected to now, in a world with areas: it arbitrates no
   * ground near it. There only for such a node.
   */
  wanted?: false;
}

/** The block this client hosts, as `Network.hosting` gives it. */
export interface HeldBlock {
  /** The box that is claimed: the x and z of its corner with the lowest x and z, its width along x, its depth along z and its height, in metres. */
  box: [x: number, z: number, width: number, depth: number, height: number];
  /** The cap on visitors that is claimed. */
  maxVisitors: number;
  /** Whether the block is live: at least one of the two nodes that decide over its ground holds the claim. */
  live: boolean;
  /**
   * Whether the first of the two holds it, and whether the second does, which is not there in a world of one node.
   * A live block that one of them does not hold is gone as soon as the other loses it. Just after the world's
   * list of nodes has changed it can be live with neither: a node of the list before holds it.
   */
  first: boolean;
  second?: boolean;
}

/** What the network counts, each a total since it began. They are named after tools/bot's counters of the same things. */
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
 * (`ProgramSend` in packages/network/client-core, as packages/network/client-web spells it):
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

/** The bytes of program payload a peer is sent in a second (shared/proto, `PROGRAM_BYTES_PER_S`). */
const PROGRAM_BYTES_A_SECOND = 64 * 1024;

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
  /** Whether the node is on the world's list: one that is not keeps the connection it has for a while and is given no other. */
  listed: boolean;
  /** Whether a connection to it is being made, is there or is closing: there is never a second. */
  connected: boolean;
  /** Whether the node said that another client with this device's key took the session: it is not connected to again. */
  retired: boolean;
  /** Whether the connection that is ending was refused as `OLDER`: the next one is made at once. */
  older: boolean;
  /** How long to wait before the next attempt to connect, before it is varied, in milliseconds. */
  waitMs: number;
  /** The wait before the next attempt, while one runs. */
  timer: ReturnType<typeof setTimeout> | undefined;
  /** What gives the connection up if it is not signed in by then: set while it is open and not signed in. */
  signIn: ReturnType<typeof setTimeout> | undefined;
  /**
   * Whether the node is to be connected to: always in a world without areas, and in one with areas while the
   * state machine wants it, or has not stopped wanting it for `#unwantedMs` while it was connected.
   */
  wanted: boolean;
  /** Since when the state machine has not wanted the node while it was connected, in milliseconds since 1970. */
  unwantedSince: number | undefined;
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
  #sockets?: SocketTransport;
  /** What `setLinkAddress` was told, for a network that has yet to begin. */
  #linkAddress?: string;
  /** Who voice told to be told of its channels, kept for the transport that takes the links over as the network begins. */
  #voiceEvents?: VoiceChannelEvents;
  /**
   * The channels for voice as they are handed out, from `init` on: each call goes to the transport of the moment, so
   * that voice, which may ask for them before the network has begun, is told of relayed links too.
   */
  readonly #voice: VoiceChannels = {
    start: (events) => {
      this.#voiceEvents = events;
      this.#transport.voice?.start(events);
    },
    stop: () => {
      this.#voiceEvents = undefined;
      this.#transport.voice?.stop();
    },
    open: (peer) => this.#transport.voice?.open(peer) ?? false,
    link: (peer) => this.#transport.voice?.link(peer),
    send: (peer, bytes) => this.#transport.voice?.send(peer, bytes) ?? false,
  };

  /**
   * The person's root seed, or what gives it when the network begins, from `init` on. Undefined in a
   * world that gave `identity`: its seeds are handed to the state machine in `init` and not kept here.
   */
  #seed: Uint8Array | (() => Uint8Array) | undefined;

  /** Whether the state machine is made with a host's settings, and its upload rate if the world named one. */
  #role: 'page' | 'host' | 'standalone' = 'page';
  #uploadBytesPerSecond: number | undefined;

  /** What keeps blobs for the next time, if the world has it. */
  #kept: KeptBlobs | undefined;
  /** What fetches blobs over HTTPS, if the world has something that does. */
  #downloads: BlobDownloads | undefined;

  /**
   * Whether this network connects to its nodes itself, because the world gave `nodes`, and the node
   * connections by their numbers: one for each node given, or the one node a transport found by itself. A
   * number belongs to its node for good, also while the node is off the world's list.
   */
  #dials = false;
  readonly #nodes: NodeLink[] = [];

  /** The areas of the world, the same array for as long as they are the same. None if it has none. */
  #areas: readonly Area[] = [];
  /** How long a node may go unwanted while it is connected, and when the state machine was last asked which nodes it wants. */
  #unwantedMs = UNWANTED_MS;
  #wantedAt = -Infinity;
  /** Whether `setPose` has been called: the state machine wants no node around the person before. */
  #posed = false;
    /** Whether `#keepWanted` is running, so that what it causes does not run it again. */
  #keeping = false;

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
  /** What `setInside` last said. */
  #inside: string | undefined;
  /** Who the person says they are and whom they follow, to be given to the state machine as soon as there is one. */
  #about: Uint8Array = new Uint8Array();
  #following: string[] = [];

  /** The peers that are joined now: those `peerJoined` told of and `peerLeft` has not. */
  readonly #joined = new Set<string>();

  /**
   * The fetches of tiles of previews under way, by node id, x and z of the tile, each with what aborts it. An
   * answer is handed to the state machine only while its fetch is the one here: not after the network ended,
   * nor once another fetch of the same tile took its place.
   */
  readonly #skylineFetches = new Map<string, AbortController>();

  /** The avatar files that are wanted and have not come, by name, and the fetches under way by their numbers. */
  readonly #avatarsWanted = new Set<string>();
  readonly #avatarFetches = new Map<number, FileFetch>();

  /** The fetches of blocks' exteriors under way, by their numbers. */
  readonly #exteriorFetches = new Map<number, FileFetch>();
  /** And those of lists of blocks. */
  readonly #listFetches = new Map<number, FileFetch>();

  /** What `counters` gives, but for what the state machine counts itself. */
  #blobBytesSent = 0;
  #linkBytesSent = 0;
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
    nodeFound: (id, url = '') => {
      // The node the transport found is taken to be the world's whole list, as tools/bot does with the nodes
      // it is given. With the list the state machine believes a block only from a node that arbitrates
      // its cell (see packages/network/client-web); an id that is not one is refused here, with a throw, which the
      // transport takes for a node that was not found.
      this.#client.set_world([id], ...areaArgs([]), Date.now());
      this.#nodes[NODE] = this.#newLink(id, url);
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
        link.connected = false;
        clearTimeout(link.signIn);
      }
      this.#client.node_disconnected(node, Date.now());
      this.#pump();
      // The state machine offers a node that is older a lower version next, and there is nothing to wait for.
      const atOnce = link !== undefined && link.older;
      if (link) link.older = false;
      // A transport that was told its node does nothing more for it: connecting again is decided here. A node
      // that was let go because nobody wants it is connected to again when it is wanted.
      if (this.#dials && link && link.wanted) {
        if (atOnce) this.#connect(node, link);
        else this.#connectLater(node, link);
      }
      return atOnce;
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
      this.emit('left');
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
   * The loading of the state machine's module, from `init` on: settled once it is loaded, or could not be. What
   * checks the rules of a world's areas (../extras/world/WorldList) waits for it.
   */
  get loaded(): Promise<unknown> {
    return this.#module;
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
    this.#role = options.client ?? 'page';
    this.#uploadBytesPerSecond = options.uploadBytesPerSecond;
    this.#kept = options.keptBlobs;
    this.#downloads = options.downloads;
    this.#signInMs = options.signInMs ?? SIGN_IN_MS;
    this.#unwantedMs = options.unwantedMs ?? UNWANTED_MS;
    if (nodes) {
      this.#areas = options.areas ?? transport.areas ?? [];
      this.#dials = true;
      const minMs = Math.max(RECONNECT_FLOOR_MS, options.reconnect?.minMs ?? RECONNECT_MIN_MS);
      this.#reconnectMinMs = minMs;
      this.#reconnectMaxMs = Math.max(minMs, options.reconnect?.maxMs ?? RECONNECT_MAX_MS);
      for (const { id, url } of nodes) this.#nodes.push(this.#newLink(id, url));
    }
    this.#module = init(options.wasm && { module_or_path: options.wasm });
    if (identity) return this.#makeGiven(identity);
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
    // In a world with areas the nodes to connect to are those around the pose, and before the first there are
    // none of those: they are asked for at once once there is one.
    if (!this.#posed) {
      this.#posed = true;
      this.#wantedAt = -Infinity;
    }
    this.#pump();
  }

  /**
   * What the person sees from now on: the inside of the block this peer hosts, or the street if it is left out.
   * It may be called in every tick. Only who sees the same is introduced to each other.
   */
  setInside(host?: string): void {
    if (host === this.#inside || !this.#ready || this.#left || this.#destroyed) return;
    this.#inside = host;
    this.#client.set_inside(host, Date.now());
    this.#pump();
  }

  /**
   * Who the person says they are, from now on, to everybody they are joined with and whoever joins later: at most
   * 2,048 bytes for the engine at the other end, or none to take it back. Returns whether they were taken. Before
   * `ready` they are kept until then.
   */
  setAbout(statement: Uint8Array): boolean {
    if (statement.length > 2048 || this.#left || this.#destroyed) return false;
    this.#about = statement;
    if (!this.#ready) return true;
    const taken = this.#client.set_about(statement, Date.now());
    this.#pump();
    return taken;
  }

  /**
   * The file of this kind that everybody this client is joined with can have of its person from now on, in place of the one
   * before, or none: at most 4,096 bytes for a mount and 65,536 for an avatar. Returns its name in hex, by which the person's
   * statement (`setAbout`) names it to them, or undefined if there is none, it is too long, or the network has not begun or
   * has ended.
   */
  setPersonFile(kind: 'mount' | 'avatar', file?: Uint8Array): string | undefined {
    if (!this.#ready || this.#left || this.#destroyed) return undefined;
    const name = this.#client.set_person_file(kind, file, Date.now());
    this.#pump();
    return name;
  }

  /**
   * The file of this kind, name in hex and length is wanted of the person at `peer` from now on, in place of the one before,
   * or none. `personFile` or `personFileMissed` follows once, unless another is wanted before or the peer leaves.
   */
  wantPersonFile(kind: 'mount' | 'avatar', peer: string, file?: { name: string; length: number }): void {
    if (!this.#ready || this.#left || this.#destroyed) return;
    this.#client.want_person_file(peer, kind, file?.name, file?.length ?? 0, Date.now());
    this.#pump();
  }

  /**
   * The avatar file of the person from now on, or none any more: 1 to 262,144 bytes, which two of the world's nodes hold
   * for the others (`avatars.rs` in shared/proto), beside `setPersonFile`, by which this page has it for them itself.
   * Returns its name in hex, or undefined for none, which bytes of another length are too, and before `ready` and after
   * `leave`. What the others are told of it is for `setAbout`, once `avatarFileReady` says that it is time.
   */
  setAvatarFile(bytes?: Uint8Array): string | undefined {
    if (!this.#ready || this.#left || this.#destroyed) return undefined;
    const name = this.#client.set_avatar(bytes, Date.now());
    this.#pump();
    return name;
  }

  /** The ids of the nodes that say they have the person's avatar file now. */
  avatarFileHolders(): string[] {
    if (!this.#ready || this.#left || this.#destroyed) return [];
    return [...this.#client.avatar_holders()].map((node) => this.#nodes[node]?.address.id ?? '');
  }

  /**
   * Has the avatar file with this name in hex and this length found, for `avatarFile` to tell of: among what this browser
   * keeps, then at its two nodes, again and again until it comes or `forgetAvatarFile` is called. Returns whether there can
   * be such a file; before `ready` and after `leave` it finds none. Wanting it twice changes nothing.
   */
  wantAvatarFile(name: string, length: number): boolean {
    if (!this.#ready || this.#left || this.#destroyed || !blob_path(name) || !(length >= 1 && length <= max_avatar_len())) return false;
    if (this.#avatarsWanted.has(name)) return true;
    this.#avatarsWanted.add(name);
    /** Whether the state machine was asked, or the file was here: whichever comes first of the store and the wait for it. */
    let settled = false;
    const fetching = (): boolean => {
      if (settled || !this.#avatarsWanted.has(name)) return true;
      settled = true;
      const can = this.#client.want_avatar(name, length, Date.now());
      if (!can) this.#avatarsWanted.delete(name);
      this.#pump();
      return can;
    };
    if (!this.#kept) return fetching();
    const wait = setTimeout(fetching, RECALL_WAIT_MS);
    this.#kept.recall(AVATAR_FILES, [name], (_, bytes) => {
      clearTimeout(wait);
      if (settled || !this.#avatarsWanted.has(name)) return;
      if (bytes?.length === length && blob_name(bytes) === name) {
        settled = true;
        this.#avatarsWanted.delete(name);
        this.emit('avatarFile', name, bytes);
        return;
      }
      // The store is believed no more than a stranger is.
      if (bytes) this.#kept?.drop(AVATAR_FILES, name);
      fetching();
    });
    return true;
  }

  /** Nobody needs this avatar file any more: it is looked for no longer. */
  forgetAvatarFile(name: string): void {
    if (!this.#avatarsWanted.delete(name) || this.#left || this.#destroyed) return;
    this.#client.forget_avatar(name, Date.now());
    for (const fetching of this.#avatarFetches.values()) if (fetching.name === name) fetching.controller.abort();
    this.#pump();
  }

  /** Slot zero stops playback. Custom slots supply a packed clip on every local play. */
  setEmote(id: number, clip: Uint8Array = new Uint8Array()): void {
    if (!this.#ready || this.#left || this.#destroyed) return;
    this.#client.set_emote(id, clip, Date.now());
    this.#pump();
  }

  /** A page has entered. Include its account statement only with the person's permission. */
  setPresence(shareName: boolean): void {
    if (!this.#ready || this.#left || this.#destroyed || this.#role !== 'page') return;
    this.#client.set_presence(shareName, Date.now());
    this.#pump();
  }

  /**
   * Writes `text` to everybody who sees what the person sees. The answer is `sent`, `too-fast` (five in a row, then one a
   * second) or `bad-length` (none, or more than 1,000 bytes of UTF-8); before `ready` and after `leave` it is `not-linked`.
   */
  say(text: string): 'sent' | 'too-fast' | 'bad-length' | 'not-linked' {
    if (!this.#ready || this.#left || this.#destroyed) return 'not-linked';
    const answer = this.#client.say(text, Date.now()) as 'sent' | 'too-fast' | 'bad-length';
    this.#pump();
    return answer;
  }

  /**
   * Whom the person follows, by their identities in hex, in place of whom they followed before: the nodes then tell
   * where those are who follow back (`friendSeen`), and only them. At most 1,000 count. Before `ready` they are kept.
   */
  setFollowing(identities: string[]): void {
    if (this.#left || this.#destroyed) return;
    this.#following = identities;
    if (!this.#ready) return;
    this.#client.set_following(identities, Date.now());
    this.#pump();
  }

  /**
   * Sets the section: the bytes that go behind the pose of the local figure from now on, to the peers
   * `to` names by their keys in hex and to nobody else. They are kept until the next call replaces them
   * and are sent again with every pose to those peers, so whoever calls this each tick sends no more for
   * it. `null`, no bytes or no peers is no section. A peer that is not joined yet is sent it once it is.
   *
   * How often depends on the pose: a section does not make one go out, with two exceptions. A host sends
   * the visitors of its block that it has a section for eight poses a second for as long as it has one. And
   * whoever there is a section for is sent poses as often while the local figure stands still as while it
   * moves, where others hear of it once a second then. `rests` takes that second one back: these bytes say
   * what those of the call before did, so half a second later they go out as seldom as the pose.
   *
   * The answer is whether the bytes were taken. They are not if there are more than 888 of them, and
   * there is no section then; nor before `ready`, or after `leave` or `destroy`.
   */
  setSection(bytes: Uint8Array | null, to: string[], rests = false): boolean {
    if (!this.#ready || this.#left || this.#destroyed) return false;
    const taken = this.#client.set_section(bytes ?? new Uint8Array(), to, rests, Date.now());
    this.#pump();
    return taken;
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
   * `disconnected`. With several nodes it is `signed in` while any of them is, and the words are else about
   * the one that was last heard of; `nodes` says how each stands.
   */
  stats(): { node: string; links: number; opening: number } {
    const links = this.#ready ? this.#transport.links() : { open: 0, opening: 0 };
    const signedIn = this.#nodes.some((link) => link?.ready);
    return { node: signedIn ? 'signed in' : this.#nodeState, links: links.open, opening: links.opening };
  }

  /** The channels that voice is agreed on over, from `init` on, where the transport has them: a page's does. */
  get voice(): VoiceChannels | undefined {
    return this.#transport.voice && this.#voice;
  }

  /** The path carrying messages to a peer, including while probing a direct upgrade. */
  peerRoute(peer: string): 'direct' | 'relay' | undefined {
    return this.#routes?.peerRoute(peer);
  }

  /** Whether a node has let this client in with a standalone host and the link to it is not open: not yet, or not at all. */
  unlinked(host: string): boolean {
    return this.#ready && this.#client.direct_only(host) && this.peerRoute(host) === undefined;
  }

  /**
   * Every node of the world's list, in the order of their numbers: the nodes the world gave, in the order given,
   * and after them those `setNodes` brought; or the one node the transport found, once it has found it.
   */
  nodes(): NodeStatus[] {
    return this.#nodes
      .filter((link) => link.listed)
      .map(({ address, ready, retired, wanted }) => ({ id: address.id, url: address.url, ready, retired, ...(wanted ? {} : { wanted: false as const }) }));
  }

  /** The areas of the world (../extras/world/WorldList), as `init` or `setNodes` gave them: the same array until they change. None in a world without. */
  areas(): readonly Area[] {
    return this.#areas;
  }

  /** The number of the connection to the node with this id, as the transport knows it: the same for as long as the network lasts. */
  nodeNumber(id: string): number {
    return this.#nodes.findIndex((link) => link.address.id === id);
  }

  /**
   * Gives the network another list of the world's nodes, whole, in place of the one it has, from `init` on, and
   * the world's areas with it: none if they are left out. The order of the nodes says nothing. A node that is new
   * is connected to at once, if it is wanted (see the top of this file). One that is gone from the list keeps the
   * connection it has until the state machine ends it, which is when nothing needs it any more
   * (packages/network/client-core), and is not connected to again unless it comes back. Another address is used
   * when the node is next connected to. `worldChanged` is emitted before this returns, unless the list and the
   * areas are the same. It throws in a world whose transport finds its node by itself, and, changing nothing, for
   * areas that break a rule of a world (`worldError` of ../extras/world/WorldList) once the state machine is there. After
   * `leave` or `destroy` it does nothing.
   */
  setNodes(nodes: readonly NodeAddress[], areas: readonly Area[] = []): void {
    if (!this.#dials) throw new Error('a network whose transport finds its node by itself takes no list of nodes');
    if (this.#left || this.#destroyed) return;
    const wrong = this.#made ? worldError(nodes.map(({ id }) => id.toLowerCase()), areas) : undefined;
    if (wrong !== undefined) throw new Error(wrong);
    const changedAreas = !sameAreas(this.#areas, areas);
    if (changedAreas) this.#areas = areas;
    const given = new Map(nodes.map(({ id, url }) => [id.toLowerCase(), url]));
    const added: string[] = [];
    const removed: string[] = [];
    const moved: string[] = [];
    for (const link of this.#nodes) {
      const { id, url } = link.address;
      const now = given.get(id);
      given.delete(id);
      if (now === undefined) {
        if (!link.listed) continue;
        link.listed = false;
        clearTimeout(link.timer);
        removed.push(id);
        continue;
      }
      if (!link.listed) {
        link.listed = true;
        link.waitMs = this.#reconnectMinMs;
        added.push(id);
      } else if (now !== url) {
        moved.push(id);
      }
      link.address = { id, url: now };
    }
    for (const [id, url] of given) {
      this.#nodes.push(this.#newLink(id, url));
      added.push(id);
    }
    if (added.length + removed.length + moved.length === 0 && !changedAreas) return;
    if (this.#made) {
      this.#client.set_world(this.#listed(), ...areaArgs(this.#areas), Date.now());
      this.#pump();
    }
    // One that comes back while its last connection is still there is connected to again once that has closed.
    if (this.#ready) {
      this.#keepWanted(true);
      this.#nodes.forEach((link, node) => added.includes(link.address.id) && this.#connect(node, link));
    }
    this.emit('worldChanged', added, removed, moved);
  }

  /**
   * Hosts a block in this box of ground, for at most `maxVisitors` visitors at once, or changes the block
   * this client hosts to that. `box` is five whole numbers in metres: the x and z of the corner with the
   * lowest x and z, the width along x, the depth along z, and the height. The answer is an event:
   * `blockLive`, or `blockRefused` with the reason. The state machine asks the two nodes that arbitrate the
   * box's cell as soon as it is signed in there, the second before the first, and again by itself whenever
   * one of them was lost. While one is down the answer takes up to ten seconds longer, which is how long the
   * state machine waits for it. It throws only for numbers that are no box at all: not five of them, or a side or the height or the cap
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
   * The block this client hosts, as the state machine has it at this moment. Undefined while nothing is
   * claimed, which is also after a refusal. No event tells of a change of `first` or `second`, so whoever shows them asks.
   */
  hosting(): HeldBlock | undefined {
    const numbers = this.#made ? this.#client.hosting() : undefined;
    if (!numbers) return undefined;
    const [x, z, width, depth, height, maxVisitors, live, first, second] = numbers;
    const held = { box: [x, z, width, depth, height] as HeldBlock['box'], maxVisitors, live: live === 1, first: first === 1 };
    return second === 1 || second === 0 ? { ...held, second: second === 1 } : held;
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
  setScene(manifest: Uint8Array, blobs: Uint8Array[], facade: Uint8Array = new Uint8Array(), exterior: Uint8Array = new Uint8Array()): string {
    const name = this.#machine().set_scene(manifest, blobs, Date.now());
    this.#machine().set_exterior(facade, exterior, Date.now());
    this.#pump();
    return name;
  }

  /**
   * The bytes of a blob that the scene in force for the block this client hosts lists, by its name in hex, or nothing
   * for any other name: what a host may serve another way than on its links. The bytes are a copy.
   */
  servedBlob(hash: string): Uint8Array | undefined {
    return this.#machine().served_blob(hash);
  }

  /**
   * Says where the blobs of the block this standalone host serves can be had over HTTPS too, or that they no longer
   * can. A visitor is told with the next scene it is named. False if the state machine does not take the address.
   */
  setFilesAddress(address: string | undefined): boolean {
    return this.#machine().set_files_address(address);
  }

  /**
   * Says where visitors reach this standalone host over HTTPS for their links, or that they do not. Whoever serves that
   * address asks `admitSocket` of each WebSocket that is opened there.
   */
  setLinkAddress(address: string | undefined): void {
    this.#linkAddress = address;
    this.#sockets?.setLinkAddress(address);
  }

  /** Who hears of the WebSocket of a visitor who came with this secret, or `undefined` if nobody with it is waited for. */
  admitSocket(secret: string): LinkSocketHears | undefined {
    return this.#left || this.#destroyed ? undefined : this.#sockets?.admit(secret);
  }

  /** How many links between a standalone host and its visitors are open over a WebSocket. */
  get overSockets(): number {
    return this.#sockets?.overSockets() ?? 0;
  }

  /** Has one node tell of the people on the street out to `metres` from now on (`crowd`), or of nobody with 0. */
  watchCrowd(metres: number): void {
    this.#machine().watch_crowd(Math.max(0, Math.min(65535, Math.round(metres))), Date.now());
    this.#pump();
  }

  /**
   * Has the whole exterior of the block at this corner looked for, by the name that came with `facade` or `farBlock`, for
   * `exterior` to tell of: at its nodes over HTTP and at their caches, and then on a node's connection. If there is none
   * to ask on, `exteriorMissed` says so, and else nothing says that it did not come. Asking again gives up the place that
   * is asked now, and `retry` has the other node send it.
   */
  requestExterior(x: number, z: number, hash: string, retry: boolean): void {
    this.#machine().request_exterior(x, z, hash, retry, Date.now());
    this.#pump();
  }

  /**
   * Has every block out to `metres` told of (`farBlock`), of at most 8192, from lists that nodes give out over HTTP and
   * their caches keep. It takes some requests a minute. With 0 it ends, and all that was told is taken back.
   */
  watchBlocks(metres: number): void {
    this.#machine().watch_blocks(Math.max(0, Math.min(65535, Math.round(metres))), Date.now());
    this.#pump();
  }

  /** Update the static architecture subscription after ready. */
  watchSkyline(cells: number): void {
    this.#machine().watch_skyline(cells, Date.now());
    this.#pump();
  }

  /** Takes the scene in force out, so that the block has no content. Every visitor is told. */
  clearScene(): void {
    this.#machine().clear_scene(Date.now());
    this.#machine().set_facade(new Uint8Array(), Date.now());
    this.#pump();
  }

  /** The name in hex of the scene in force for the block this client hosts, or undefined if there is none. */
  ownScene(): string | undefined {
    return this.#made ? this.#client.own_scene() : undefined;
  }

  /**
   * The bytes of every message that was given to a link with a peer since the network began: poses, what programs say, and
   * content. What the way of the link adds to them is not counted, nor what goes through the nodes.
   */
  get linkBytesSent(): number {
    return this.#linkBytesSent;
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
   * (shared/proto, at `PeerReliable::Program`), so a payload answered `queued` may leave a moment later;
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

  /**
   * How many bytes of program payload the state machine sends a peer in a second (shared/proto,
   * `PROGRAM_BYTES_PER_S`): 64 KiB, the same for every peer and at any time.
   */
  programBytesASecond(): number {
    return PROGRAM_BYTES_A_SECOND;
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
    this.emit('left');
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

  /**
   * Gives up the timer of the state machine's next deadline, every wait before connecting to a node again and
   * every limit on a sign-in, and every fetch of a tile of previews, an avatar file, an exterior, a list or a blob.
   */
  #stopTimers(): void {
    for (const fetching of this.#skylineFetches.values()) fetching.abort();
    this.#skylineFetches.clear();
    for (const fetches of [this.#avatarFetches, this.#exteriorFetches, this.#listFetches]) {
      for (const { controller } of fetches.values()) controller.abort();
      fetches.clear();
    }
    this.#avatarsWanted.clear();
    this.#downloads?.leave();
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
   * Makes the state machine for `identity`, with a host's settings or a page's as the world said, and gives
   * it the world's list of nodes if the world named them. No seed is kept, and an error it throws says
   * nothing of them.
   */
  #make(identity: GivenIdentity): WebClient {
    let client: WebClient;
    const settings = this.#role === 'standalone' ? ClientOptions.standalone() : this.#role === 'host' ? ClientOptions.host() : new ClientOptions();
    try {
      if (this.#uploadBytesPerSecond !== undefined) settings.upload_bytes_per_s = this.#uploadBytesPerSecond;
      if (this.#kept) settings.recall_wait_ms = RECALL_WAIT_MS;
      if (this.#downloads) settings.downloads = true;
      client = 'certificate' in identity
        ? WebClient.with_certificate(identity.deviceSeed, identity.certificate, settings, Date.now())
        : WebClient.with_options(identity.rootSeed, identity.deviceSeed, settings, Date.now());
    } finally {
      settings.free();
    }
    this.#kept?.begin(client.id);
    // With the list the state machine believes a block only from the two nodes that arbitrate its cell, and
    // sends a claim to those (see packages/network/client-web).
    if (this.#dials) client.set_world(this.#listed(), ...areaArgs(this.#areas), Date.now());
    this.#client = client;
    this.#made = true;
    return client;
  }

  /** The rest of `init` in a world that gave `identity`: waits for the module and makes the state machine. */
  async #makeGiven(identity: GivenIdentity): Promise<void> {
    await this.#module;
    const client = this.#make(identity);
    this.#identity = client.id;
    this.#key = client.key;
  }

  /** A node of the world's list that nothing has been done about yet. */
  #newLink(id: string, url: string): NodeLink {
    return {
      address: { id: id.toLowerCase(), url }, listed: true, connected: false, ready: false, retired: false, older: false,
      waitMs: this.#reconnectMinMs, timer: undefined, signIn: undefined, wanted: true, unwantedSince: undefined,
    };
  }

  /** The ids of the world's list of nodes. */
  #listed(): string[] {
    return this.#nodes.filter((link) => link.listed).map((link) => link.address.id);
  }

  /** Connects to the node with this number, unless it is connected to already, off the list, unwanted or given up, or the network is ending. */
  #connect(node: number, link: NodeLink): void {
    if (link.connected || !link.listed || !link.wanted || link.retired || this.#left || this.#destroyed) return;
    link.connected = true;
    this.#nodeState = 'connecting';
    this.#transport.connectNode!(node, link.address);
  }

  /**
   * Has the node with this number connected to again after its wait, varied by `RECONNECT_JITTER`. The
   * wait after that is twice as long, up to the longest, until a sign-in makes it the shortest again.
   */
  #connectLater(node: number, link: NodeLink): void {
    if (!link.listed || !link.wanted || link.retired || this.#left || this.#destroyed) return;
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
   * In a world with areas, keeps the connections to the nodes the state machine wants (`wanted_nodes`), at most
   * every `WANTED_EVERY_MS` unless it is told to `now`: connects to one that has come to be wanted, at once,
   * gives up waiting to connect to one that is not wanted, and closes the connection to one that has not been
   * wanted for `#unwantedMs`. In a world without areas every node is wanted.
   */
  #keepWanted(now = false): void {
    if (!this.#dials || !this.#ready || this.#keeping || this.#left || this.#destroyed) return;
    const time = Date.now();
    if (!now && time - this.#wantedAt < WANTED_EVERY_MS) return;
    this.#wantedAt = time;
    this.#keeping = true;
    try {
      const wanted = this.#areas.length === 0 ? undefined : new Set(this.#client.wanted_nodes());
      this.#nodes.forEach((link, node) => {
        if (!link.listed) return;
        if (!wanted || wanted.has(link.address.id)) {
          link.unwantedSince = undefined;
          if (link.wanted) return;
          link.wanted = true;
          link.waitMs = this.#reconnectMinMs;
          return this.#connect(node, link);
        }
        if (!link.wanted) return;
        if (link.connected) {
          link.unwantedSince ??= time;
          if (time - link.unwantedSince < this.#unwantedMs) return;
        }
        link.wanted = false;
        link.unwantedSince = undefined;
        clearTimeout(link.timer);
        link.timer = undefined;
        if (link.connected) this.#letGo(node, link);
      });
    } finally {
      this.#keeping = false;
    }
  }

  /**
   * Closes the connection to a node that is no longer wanted. The state machine is told at once that it ended, so
   * that it reports the loss as `unwanted` and takes nothing more from it; then the transport closes it.
   */
  #letGo(node: number, link: NodeLink): void {
    clearTimeout(link.signIn);
    this.#lostWhy = UNWANTED;
    this.#client.node_disconnected(node, Date.now());
    this.#pump();
    this.#lostWhy = undefined;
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
        client = this.#make({ rootSeed: seed, deviceSeed: randomBytes(32) });
      }
      if (this.#transport.relay) {
        this.#sockets = linkSockets(this.#transport, client, this.#role === 'standalone');
        this.#sockets.setLinkAddress(this.#linkAddress);
        this.#routes = routes(this.#sockets, client, () => this.#pump());
        this.#transport = this.#routes;
        if (this.#voiceEvents) this.#routes.voice?.start(this.#voiceEvents);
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
    if (this.#about.length) client.set_about(this.#about, Date.now());
    if (this.#following.length) client.set_following(this.#following, Date.now());
    // In a world with areas only the nodes that are wanted where the client begins.
    this.#keepWanted(true);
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
    this.#keepWanted();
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
        case 'relay-voice':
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
          this.#linkBytesSent += output.bytes.length;
          transport.sendReliable(peer, output.bytes);
          break;
        case 'send-datagram':
          this.#linkBytesSent += output.bytes.length;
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
        case 'fetch-skyline':
          if (output.cell) this.#fetchSkyline(output.text, output.cell[0]!, output.cell[1]!, output.etag);
          break;
        case 'fetch-avatar':
          this.#fetchAvatar(output.request, { node: output.text, cache: output.address }, output.blobs[0]!, output.lengths[0]!);
          break;
        case 'fetch-exterior':
          this.#fetchExterior(output.request, { node: output.text, cache: output.address }, output.blobs[0]!, output.lengths[0]!);
          break;
        case 'fetch-list':
          this.#fetchList(output.request, { node: output.text, cache: output.address }, output.path, output.length, output.most);
          break;
        case 'skyline-progress':
          this.emit('skylineProgress', this.#nodes[output.node]?.address.id ?? '', output.bytes[0]);
          break;
        case 'facade':
          if (output.bounds) this.emit('facade', output.bounds, output.bytes, output.text);
          break;
        case 'exterior':
          if (output.bounds) this.emit('exterior', output.bounds, output.text, output.bytes);
          break;
        case 'exterior-missed':
          if (output.bounds) this.emit('exteriorMissed', output.bounds, output.text);
          break;
        case 'far-block':
          if (output.bounds) this.emit('farBlock', output.bounds, output.text, output.length ?? 0, output.bytes);
          break;
        case 'crowd': {
          // Nine numbers for each person: the node's number, where their feet are, their velocity and two bytes of colour.
          const numbers = output.crowd ?? new Float64Array();
          const people: FarPerson[] = [];
          for (let at = 0; at + 9 <= numbers.length; at += 9) {
            const [id, x, y, z, vx, vy, vz, hue0, hue1] = numbers.subarray(at, at + 9);
            people.push({ id, position: [x, y, z], velocity: [vx, vy, vz], hue: [hue0, hue1] });
          }
          this.emit('crowd', output.whole, people);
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
        case 'peer-section':
          this.emit('peerSection', peer, output.bytes);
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
        case 'people-inside':
          this.emit('peopleInside', peer, output.people);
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
        case 'avatar-ready':
          this.emit('avatarFileReady', output.text);
          break;
        case 'avatar-missed':
          if (this.#avatarsWanted.has(output.text)) this.emit('avatarFileMissed', output.text);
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
        case 'peer-emote': {
          const bytes = output.bytes;
          this.emit('peerEmote', peer, bytes[0], output.time / 1000, bytes.subarray(1));
          break;
        }
        case 'peer-about':
          this.emit('peerAbout', peer, output.bytes);
          break;
        case 'person-file':
          this.emit('personFile', peer, output.text, output.bytes);
          break;
        case 'person-file-missed':
          this.emit('personFileMissed', peer, output.text);
          break;
        case 'peer-said':
          this.emit('peerSaid', peer, output.text);
          break;
        case 'friend-seen':
          if (output.cell) this.emit('friendSeen', peer, output.text, output.cell);
          break;
        case 'friend-gone':
          this.emit('friendGone', peer);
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
        case 'download-blobs':
          this.#download(peer, output.text, output.blobs, output.lengths);
          break;
        case 'leave-downloads':
          this.#downloads?.leave(peer);
          break;
      }
      output.free();
    }
    if (visitsChanged) this.emit('visitsChanged', this.#readVisits());
  }

  /**
   * Has the transport fetch the tile `x`, `z` of previews from the node with the id `node`, as `fetch-skyline`
   * asks, and hands the answer, or that there was none, to the state machine. The state machine keeps how many
   * are under way; a fetch of a tile that is still under way is given up for the new one. A node with no address
   * the network knows, and a transport that does not fetch, fail at once.
   */
  #fetchSkyline(node: string, x: number, z: number, etag: string): void {
    const key = `${node}/${x}/${z}`;
    this.#skylineFetches.get(key)?.abort();
    const controller = new AbortController();
    this.#skylineFetches.set(key, controller);
    const timer = setTimeout(() => controller.abort(), SKYLINE_FETCH_MS);
    /** Hands over what came, unless the fetch is no longer the one asked for or the network has ended. */
    const settle = (report: (now: number) => void): void => {
      clearTimeout(timer);
      if (this.#skylineFetches.get(key) !== controller) return;
      this.#skylineFetches.delete(key);
      if (this.#left || this.#destroyed) return;
      report(Date.now());
      this.#pump();
    };
    const failed = (): void => settle((now) => this.#client.skyline_fetch_failed(node, x, z, now));
    const address = this.#nodes.find((link) => link.address.id === node && link.address.url)?.address;
    const fetching = address && this.#transport.fetchSkyline?.(address, skyline_path(x, z), etag, controller.signal);
    // Never at once: this is called while the state machine's outputs are carried out.
    if (!fetching) return void queueMicrotask(failed);
    fetching.then(
      (answer) => settle((now) => this.#client.skyline_fetched(node, x, z, answer.status, answer.etag, answer.body, now)),
      failed,
    );
  }

  /**
   * Has an avatar file fetched, as the `fetch-avatar` with this number asks, and hands what came to the state machine. A
   * file that is right is kept for the next time and told of.
   */
  #fetchAvatar(request: number, place: FilePlace, name: string, length: number): void {
    const file = { path: blob_path(name)!, length, most: max_avatar_len() };
    this.#fetchFile(this.#avatarFetches, request, name, place, file, AVATAR_FETCH_MS, (status, body) => {
      if (this.#client.avatar_fetched(request, status, body, Date.now()) && this.#avatarsWanted.delete(name)) {
        this.#kept?.keep(AVATAR_FILES, name, () => body);
        this.emit('avatarFile', name, body);
      }
    });
  }

  /** The same for a block's exterior, as `fetch-exterior` asks. The state machine tells of one that is right (`exterior`). */
  #fetchExterior(request: number, place: FilePlace, name: string, length: number): void {
    const file = { path: blob_path(name)!, length, most: max_exterior_len() };
    this.#fetchFile(this.#exteriorFetches, request, name, place, file, EXTERIOR_FETCH_MS, (status, body) =>
      this.#client.exterior_fetched(request, status, body, Date.now()));
  }

  /** The same for a list of blocks, or an index of those, as `fetch-list` asks. Of an index nobody knows the `length`. */
  #fetchList(request: number, place: FilePlace, path: string, length: number | undefined, most: number): void {
    this.#fetchFile(this.#listFetches, request, path, place, { path, length, most }, LIST_FETCH_MS, (status, body) =>
      this.#client.list_fetched(request, status, body, Date.now()));
  }

  /**
   * Has the transport fetch a file, and hands `report` what came: the status and the body, or 0 and nothing if no answer
   * came within `fetchMs`. `report` is not called for a fetch that is no longer among `fetches`. A node with no address the
   * network knows, and a transport that does not fetch so, fail at once.
   */
  #fetchFile(
    fetches: Map<number, FileFetch>, request: number, name: string, { node, cache }: FilePlace,
    file: { path: string; length: number | undefined; most: number }, fetchMs: number, report: (status: number, body: Uint8Array) => void,
  ): void {
    const controller = new AbortController();
    fetches.set(request, { name, controller });
    const { signal } = controller;
    const whole = setTimeout(() => controller.abort(), fetchMs);
    let silence: ReturnType<typeof setTimeout> | undefined;
    const came = (): void => {
      clearTimeout(silence);
      silence = setTimeout(() => controller.abort(), FILE_SILENT_MS);
    };
    came();
    const settle = (status: number, body: Uint8Array): void => {
      clearTimeout(whole);
      clearTimeout(silence);
      if (!fetches.delete(request) || this.#left || this.#destroyed) return;
      report(status, body);
      this.#pump();
    };
    const failed = (): void => settle(0, new Uint8Array());
    const wanted = { ...file, signal, came };
    const address = this.#nodes.find((link) => link.address.id === node && link.address.url)?.address;
    const fetching = cache === undefined ? address && this.#transport.fetchAvatar?.(address, wanted) : this.#transport.fetchCached?.(cache, wanted);
    // Never at once: this is called while the state machine's outputs are carried out.
    if (!fetching) return void queueMicrotask(failed);
    fetching.then(({ status, body }) => settle(status, body), failed);
  }

  /**
   * The state machine lost a node connection, and `said` is its reason. Where this system ended the
   * connection itself it knows better why, and `#lostWhy` is reported in its place. After `REPLACED` a network that
   * connects to its nodes itself gives the node up: the connection is closed by what the state machine
   * asks next, and is not opened again. After `OLDER` the next connection follows the close at once.
   */
  #nodeLost(node: number, said: string): void {
    const link = this.#nodes[node];
    const reason = this.#lostWhy ?? said;
    if (link) {
      link.ready = false;
      clearTimeout(link.signIn);
    }
    this.#nodeState = `lost (${reason})`;
    if (link) link.older = reason === OLDER;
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
    else {
      this.#blobBytesSent += bytes.length;
      this.#linkBytesSent += bytes.length;
    }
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

  /** Has these blobs of the block `host` hosts fetched over HTTPS, and tells the state machine what comes as it does. */
  #download(host: string, address: string, blobs: string[], lengths: Uint32Array): void {
    const tell = (say: (now: number) => void): void => {
      if (this.#left || this.#destroyed) return;
      say(Date.now());
      this.#pump();
    };
    this.#downloads?.get(host, address, blobs.map((blob, at) => ({ blob, length: lengths[at] })), {
      some: (blob, bytes) => tell((now) => this.#client.downloading(host, blob, bytes, now)),
      done: (blob, bytes) => tell((now) => this.#client.downloaded(host, blob, bytes, now)),
    });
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

declare module '../World' {
  interface Systems {
    network: Network;
  }
  interface WorldOptions {
    /** The I/O the network does through (see ../extras/transport/Transport). A world that has a network has to be given one. */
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
     * The state machine is then made in `init` (see `Network.init`). A host that was given a certificate in
     * place of the root seed gives that (`GivenIdentity`).
     */
    identity?: GivenIdentity;
    /**
     * Which settings the state machine is made with. `host` is a block's host: it visits no block, keeps
     * content by a host's budgets and holds a certificate for thirty days. Its links may go through a
     * node, as those of a page that hosted a block did: nothing here hosts so any more but tests.
     * `standalone` is what `mv-host` is, a host with direct links alone. `page`, or nothing, is a
     * visitor's page: it visits the blocks its figure is near and holds a certificate for a day.
     */
    client?: 'page' | 'host' | 'standalone';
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
     * What fetches the files of visited blocks over HTTPS where a host offers that (`BlobDownloads`). Left out, every
     * file comes over the link to the host.
     */
    downloads?: BlobDownloads;
    /**
     * The nodes of the world, each by its id in hex and its WebSocket address, taken to be the world's
     * whole list until `Network.setNodes` gives another. A network that is given them connects to every one
     * itself, the first as node connection 0 and so on, through a transport that connects when told
     * (`Transport.connectNode`), and connects again to one it lost. Left out, the transport finds the one node
     * by itself, which is what a page's does if it was given no list.
     */
    nodes?: NodeAddress[];
    /**
     * How long a network that was given `nodes` waits before it connects again to a node it lost, in
     * milliseconds: `minMs` at first and twice as long each time up to `maxMs`, each wait varied by a
     * quarter either way. From 500 to 10000 if left out. A node that refused the version it was offered is
     * connected to again without a wait, with a lower version, and that makes no later wait longer.
     */
    reconnect?: { minMs: number; maxMs: number };
    /**
     * How long a node may take from when the connection to it opens until this client is signed in, in
     * milliseconds. A connection that takes longer is given up (`nodeLost`) and made again like one that
     * was lost. 15000 if left out, which is more than a node itself gives a client.
     */
    signInMs?: number;
    /**
     * The areas of the world whose list `nodes` is (../extras/world/WorldList), until `Network.setNodes` gives others. Left
     * out, they are the transport's, if it has any, and else there are none. Only with `nodes`.
     */
    areas?: Area[];
    /**
     * How long a node that this client is connected to may go unwanted in a world with areas before the
     * connection is closed, in milliseconds. 30000 if left out.
     */
    unwantedMs?: number;
    /**
     * The bytes of the client state machine's module (mv_client_web_bg.wasm in ../wasm). Left out, the
     * module is fetched from beside the file that loads it, which is what a page does. Where that cannot
     * be fetched, as in Node, the bytes are given here.
     */
    wasm?: ArrayBuffer | ArrayBufferView<ArrayBuffer>;
  }
}
