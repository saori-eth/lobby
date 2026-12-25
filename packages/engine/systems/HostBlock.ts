// HostBlock: what makes a world the host of one block. It claims the block's box of ground, which it is
// told or finds by itself, and stands the host's figure in it; that part is ../extras/host/HostGround. And it serves a
// folder as the block's scene, which is one program: it watches the folder, reads it again when one of its
// files has changed, has what it read checked, and puts it in force only if it passed. A folder that cannot
// be used changes nothing, so the last scene that was good stays in force.
//
// This file touches no file system and no clock of its own. The folder is reached only through the
// `FolderSource` it is given, what a folder's files mean is asked of the `FolderFormat` it is given, and
// time is the world's, so it is paced by the world's ticks.
//
// It reaches the network system as `world.network` and needs of it exactly what `HostingNet` says.

import type { AreaGround, Box } from '../extras/block/BlockPlace';
import { System } from './System';
import type { WorldOptions } from '../World';
import { OwnGround } from '../extras/host/HostGround';

export type { Box };

/**
 * What a file of a folder looks like without being read: when it was last written, in milliseconds, and
 * how many bytes long it is. `null` if it is not there, cannot be looked at, or is not a file that is read
 * (see `FolderSource`).
 *
 * A file that looks the same before and after it was read was not written in between, as far as its
 * source can tell: a writer that leaves both the time and the length as they were is not seen.
 */
export type Look = { modified: number; length: number } | null;

/**
 * Why a file has no bytes to give.
 *
 *   * `link`: it is a symbolic link, or lies in a folder that is one. A link is not followed.
 *   * `not-a-file`: it is a pipe, a socket or a device, which is not opened.
 *   * `not-found`: it is not there.
 *   * `is-a-directory`: it is a folder.
 *   * `not-a-directory`: a part of its path that has to be a folder is something else.
 *   * `permission-denied`: the system refuses to show or open it.
 *   * `unreadable`: it cannot be read for any other reason.
 *   * `too-long`: it is longer than the limit it was read with, and `length` is its length in bytes as far
 *     as that is known: the length it had when it was opened, or the bytes that were read of it if it grew
 *     past the limit while it was read.
 *   * `not-read`: nobody tried, because the files read before it were already more bytes together than
 *     a folder's files may be (`FolderFormat.totalLimit`).
 */
export type Unusable =
  | { kind: 'link' | 'not-a-file' | 'not-found' | 'is-a-directory' | 'not-a-directory' | 'permission-denied' | 'unreadable' | 'not-read' }
  | { kind: 'too-long'; length: number };

/**
 * A folder, as the host reaches it. A path is a path within the folder, with `/` between its parts, as a
 * block file names its files; the host hands on the paths the format gives and makes up none.
 *
 * The rules for which files are read are the source's to keep, and they are these. Every file read is a
 * plain file that lies in the folder itself. A symbolic link is not followed, whether it stands for the
 * file or for a folder on the way to it, and whether it points out of the folder or not: a folder made by
 * somebody else could otherwise have its host serve any file the host can read. The folder itself is the
 * host's own choice and may be reached through a link. A pipe, a socket or a device is not opened, because
 * opening one can wait for ever. No file is read beyond the limit it is read with, so a folder with a huge
 * file in it costs no more to refuse than any other.
 *
 * Neither call fails: whatever goes wrong with a file is a `Look` of `null` or an `Unusable`.
 */
export interface FolderSource {
  /** What the folder is called when a person is told about it: its path, or whatever else names it. */
  readonly label: string;

  /**
   * How the file at `path` looks now. `null` if it is not there or is not a file that `read` would give
   * the bytes of for the rules above, whatever a link points to: a link looks like a file that is not there.
   */
  look(path: string): Promise<Look>;

  /**
   * Reads the file at `path`, of at most `limit` bytes. `look` is how the file looked just before it was
   * opened, taken by the same rules as `look` takes it, and the file is opened only if that found a file
   * to read. With it come the file's bytes, or why it has none. A file that is longer than `limit` is
   * `too-long` and none of it is given. At most `limit` bytes and one more are read, so that a file that
   * grows while it is read is found too long and still not read beyond the limit.
   */
  read(path: string, limit: number): Promise<{ look: Look; bytes: Uint8Array } | { look: Look; unusable: Unusable }>;
}

/** What a folder's files amount to: the program they are, or everything that is wrong with them. */
export interface FolderReading {
  /**
   * The files the block file names, each once, whether or not they could be used. They and the block file
   * are what a host watches for changes. There are none if the block file itself could not be used.
   */
  files: string[];

  /** One line for each thing wrong with the folder, each naming the file it is about. None if it loaded. */
  errors: string[];

  /** The scene's manifest as the bytes a host publishes, if the folder loaded. */
  manifest?: Uint8Array;

  /** The manifest's name in hex, if the folder loaded. */
  name?: string;

  /**
   * The box the block file says the block has, along x, y and z in whole metres: its width, its height and
   * its depth. There if the folder loaded.
   */
  size?: [x: number, y: number, z: number];

  /** The path of the program's main file, if the folder loaded. */
  main?: string;

  /** The version of the contract the block file says the program is written for, if the folder loaded and it says one. */
  api?: number;

  /** Whether the block file says that the program's host half may be stopped while nobody is at the block. */
  sleeps?: boolean;
}

/**
 * What a folder's files mean. The host reads the files and understands none of them: it asks the format
 * which files a block file names and what they all amount to. Neither call reads anything or throws, and
 * what each gives depends on the bytes alone.
 */
export interface FolderFormat {
  /** The path of the block file, the one file every folder has. */
  blockFile: string;

  /** The longest a block file may be, in bytes. The host reads the block file with this limit. */
  blockFileLimit: number;

  /** The longest any other file may be, in bytes. The host reads every file a block file names with this limit. */
  fileLimit: number;

  /**
   * The most bytes the files a block file names may be together. The host reads them in the order `names`
   * gave them, and once those read are more than this together it reads no further: each file after that
   * is handed to `load` as `not-read`. So a folder costs at most this and one file more to refuse.
   */
  totalLimit: number;

  /**
   * The files a block file with these bytes names, each once: the files `load` will want beside it. None
   * if the bytes are no block file. Only paths that a folder may hold are given: no path that leaves the
   * folder is ever handed to a source.
   */
  names(blockFile: Uint8Array): string[];

  /**
   * Turns files into a reading. `files` holds the block file under `blockFile`, and every file `names` gave
   * for it under its path, each as its bytes or as why it has none.
   */
  load(files: Map<string, Uint8Array | Unusable>): FolderReading;
}

/**
 * What the block looks like from the street, as a check found it: the counts of the one mesh the program
 * drew, the milliseconds the program took to load and to draw it, and how far the mesh reaches, as the
 * lowest corner of the box around its vertices and the highest, six numbers in metres from the block's corner.
 */
export interface Outside {
  /** Size before applying the node limit. Null if compression failed, absent if not measured. */
  compressedBytes?: number | null;
  vertices: number;
  triangles: number;
  ms: number;
  reach: number[];
}

/** What a check found of one reading. */
export interface Checked {
  /** Static records from the same checked outside, if drawn. */
  facade?: Uint8Array;
  exterior?: Uint8Array;
  /** One line for each thing wrong, and none if the reading passes. */
  errors: string[];

  /**
   * The block's outside, if the reading passes: what its program drew, or null if the program draws none
   * and the block has no look from the street. Left out by a check that does not look at it.
   */
  outside?: Outside | null;

  /**
   * Whether the program has an inside, which is whether its main file exports an `init`: the program's own
   * word, as the check heard it. A program without one is run nowhere but for its outside, so it has no
   * host half either. Left out by a check that does not look, and for a reading that does not pass.
   */
  inside?: boolean;
}

/**
 * The program in force, for whoever runs it at the host: the reading that was last put in force, with the
 * bytes it was checked as. It is what every visitor is served, file for file.
 */
export interface ProgramInForce {
  /** The scene's name in hex: the name of the manifest the files were packed as. */
  manifest: string;

  /**
   * The box the block is claimed with now, in which the program runs. It is another one after the host had
   * to move its block, of the same size. While a host still looks for ground it is one of that size around
   * where the host stands, and nobody visits the block then.
   */
  readonly box: Box;

  /** The box the program is written for, along x, y and z in whole metres: the width, the height and the depth of `box`. */
  size: [x: number, y: number, z: number];

  /** The path of the program's main file. */
  main: string;

  /** Every file of the program by its path, with the bytes that were read, checked and put in force. Nobody changes them. */
  files: [path: string, bytes: Uint8Array][];

  /** Whether the program has an inside, as the check found it. Undefined if there was no check, or it did not look. */
  inside: boolean | undefined;

  /**
   * Whether its host half may be stopped while nobody is at the block, as the block file said at the last reading that was
   * put in force. It may be another than before though the scene is the same, since not every scene holds its block file.
   */
  readonly sleeps: boolean;
}

/**
 * A check that a folder which loaded is also fit to serve: whether its program can be run and what it
 * draws is within the rules. It is handed the reading and the bytes of the files the reading names, as
 * they were read, and checks those and nothing else: it does not read the folder for itself.
 *
 * A check whose promise fails says that the check could not be made, and its error's message says why: what
 * makes it could not be started, or was ended, or took too long. That is no verdict on the folder. The
 * host does not serve the reading, since nothing unchecked is served, and has the folder checked again a
 * little later (see `HostingOptions.checkRetryMs`).
 */
export type FolderCheck = (reading: FolderReading, files: ReadonlyMap<string, Uint8Array>) => Promise<Checked>;

/** What a host goes by that finds the ground for its block by itself: see `OwnGround` of ../extras/host/HostGround. */
export interface Placing {
  /** The box the block needs, in whole metres: its width along x, its depth along z, and its height. */
  size: [width: number, depth: number, height: number];

  /** The point the block is to stand as near to as it can, x and z in metres. It is not read if `before` is given. */
  near: [x: number, z: number];

  /**
   * Where the block stood when this host last ran. If it has the same size the host claims that very box
   * first, and otherwise, or if that is taken, the ground nearest to its middle.
   */
  before?: Box;
}

/** Where the block stands, and how it came to stand there. */
export interface Placed {
  box: Box;

  /**
   * `given`: the host was told the box. `new`: the host found the ground. `back`: it is where the block
   * stood when the host last ran. `moved`: it is other ground than the block stood on, and `from` and
   * `why` say which and why.
   */
  how: 'given' | 'new' | 'back' | 'moved';

  /** With `moved`: where the block stood. */
  from?: Box;

  /**
   * With `moved`: `taken`, somebody else's block is there now; `size`, the block has another size now;
   * `silent`, neither of the two nodes that decide over that ground answers; or `rules`, the rules of the
   * ground no longer allow a block there.
   */
  why?: 'taken' | 'size' | 'silent' | 'rules';
}

/** What a host world is told about its block. It is given `box` and `at`, or `place`. */
export interface HostingOptions {
  /**
   * The box of ground to claim, and no other. The block file's size has to be this box's width, height and
   * depth, at the start and for as long as the host runs: see `HostBlock` for what happens to a reading that
   * says another.
   */
  box?: Box;

  /** With `box`: where the host's figure stands, x and z in metres, in the world's frame. The middle of the box if left out. */
  at?: [x: number, z: number];

  /** Has the host find its ground by itself. The figure stands in the middle of the block. */
  place?: Placing;

  /** How many visitors the block takes at once. */
  maxVisitors: number;

  /** The folder to serve. */
  folder: FolderSource;

  /** What the folder's files mean. */
  format: FolderFormat;

  /** The check every reading that loaded has to pass before it is put in force. Without one, loading is enough. */
  check?: FolderCheck;

  /** How long after a look at the folder began the next one is due, in milliseconds. 1000 if left out. */
  pollMs?: number;

  /** How long after a refusal that may pass the block is claimed again at the earliest, in milliseconds, and at the latest half as much later. 10000 if left out. */
  claimRetryMs?: number;

  /**
   * How long after a check that could not be made the folder is read and checked again, in milliseconds:
   * the first number after the first such check, the next after the one that follows it, and the last
   * for every one after that, until a check is made. `CHECK_RETRY_MS` if left out.
   */
  checkRetryMs?: number[];
}

/**
 * What became of one reading of the folder. `ok`: it is in force, `manifest` is its name in hex, and
 * `changed` says whether another scene, or none, was in force before. Not `ok`: it was not put in force,
 * `errors` holds a line for each reason, and `inForce` is the name of the scene that stays in force, left
 * out if there is none.
 */
export type Outcome = { ok: true; manifest: string; changed: boolean } | { ok: false; errors: string[]; inForce?: string };

/** How the hosting stands, for whoever shows it to a person. */
export interface HostingStatus {
  /** The label of the folder served. */
  folder: string;

  /**
   * The block: the box and the cap that are claimed, whether the claim is granted at this moment, and, while
   * a claim stands refused, why. There is no `box` while a host that finds its own ground has chosen none.
   * `placed` is there from when a claim was granted until the ground is lost for good.
   */
  block: { box?: Box; maxVisitors: number; live: boolean; refused?: string; placed?: Placed };

  /** The name in hex of the scene in force, left out if there is none. */
  scene?: string;

  /** How many files the scene in force has. 0 if there is none. */
  files: number;

  /**
   * The outside of the scene in force, as the check found it the last time a reading of that scene passed:
   * the counts of its mesh, or null if its program draws none. Left out if there is no scene in force, or
   * no check.
   */
  outside?: Outside | null;

  /** What was wrong with the folder at its last reading, one line for each. Empty if that reading is in force. */
  folderErrors: string[];

  /** The visitors of the block, each by its key in hex. */
  visitors: string[];

  /** How many times another scene was put in force. */
  sceneLoads: number;

  /** How many readings were not put in force. */
  sceneLoadFailures: number;
}

/** What `HostBlock` emits. */
export interface HostingEvents {
  /**
   * Another scene is in force: `manifest` is its name in hex, `reading` is what the folder gave, and
   * `outside` is what the check found of its outside, undefined if there is no check or it did not look. A
   * reading whose scene is the one in force already is not announced.
   */
  sceneLoaded: [manifest: string, reading: FolderReading, outside: Outside | null | undefined];

  /**
   * A reading that a reload asked for found the folder to be the scene in force already: `manifest` is
   * that scene's name in hex. Nothing changes for what the visitors are served. Whoever runs the program
   * at the host starts it anew, since that is what whoever asked for the reload wants of a program that
   * runs: a reload begins the program again, whether or not a file changed. A reading nobody asked for
   * that finds the scene unchanged is announced by nothing, and neither is a reload that changed the
   * scene, which is a `sceneLoaded`.
   */
  sceneReloaded: [manifest: string];

  /**
   * A reading of the folder was not put in force. `lines` says why, a line for each reason, and `inForce`
   * is the name of the scene that stays in force, if there is one.
   */
  folderFailed: [lines: string[], inForce: string | undefined];

  /**
   * The claim was refused, and `why` is the node's reason. `retryMs` is how long from now the block is
   * claimed again, or undefined if this refusal cannot pass by itself and the block is not claimed again, which
   * after `not-owner` holds until the world's list of nodes is another. A host that finds its own ground claims
   * other ground then, if `why` is `taken`.
   */
  claimRefused: [why: string, retryMs: number | undefined];

  /** The block stands on ground it did not stand on before in this run: its first claim was granted, or the first after it had to move. */
  placed: [placed: Placed];
}

/** What the network system emits that a host world goes by: for each name, what its listeners are given. */
export interface HostingNetEvents {
  /**
   * The claim is granted, also when it is granted again after a suspension. It stays granted while either of
   * the two nodes that decide over the ground holds it. `bounds` is the block as they hold it: the five
   * numbers of the box, then the cap on visitors.
   */
  blockLive: [bounds: Int32Array];

  /**
   * The claim does not stand and the client has stopped asking, also after it was granted. `bounds` is what was claimed, and `why` is
   * `out-of-bounds`, `not-owner`, `identity-hosting` or `taken`.
   */
  blockRefused: [bounds: Int32Array, why: string];

  /** The block was lost with the last node that held it. The client claims it again by itself once a node of the two is back. */
  blockSuspended: [];

  /** The peer with this key in hex has become a visitor of the own block. */
  visitorJoined: [peer: string];

  /** The peer with this key in hex is no longer a visitor of the own block. */
  visitorLeft: [peer: string];

  /** The host is signed in to a node. From then on that node tells of the blocks near where the host stands. */
  nodeReady: [node: string];
  /** The world's list of nodes is another: the ids of those that were added, taken away, and given another address. */
  worldChanged: [added: string[], removed: string[], moved: string[]];

  /** A node listed the block that the peer `host` hosts, new or changed. `bounds` begins with the five numbers of its box. */
  blockSeen: [host: string, owner: string, bounds: Int32Array];

  /** No node lists the block `host` hosted any more: it is gone, or out of view of where this host stands. */
  blockGone: [host: string];
}

/**
 * What `HostBlock` needs of the network system. Each member is one call of the client state machine with
 * the time filled in, or one kind of its outputs as an event, and nothing is worked out in between.
 * The ground of `HostBlock` (../extras/host/HostGround) listens to all the events but the two about visitors, which are
 * named here because a host goes by them too.
 */
export interface HostingNet {
  /**
   * The nodes on the world's list now, and whether the host is signed in to each at this moment. In a world with
   * areas, `wanted` is false for one that the host is not connected to, since it arbitrates no ground near it.
   */
  nodes(): { ready: boolean; wanted?: false }[];

  /** The areas of the world, whose rules a block keeps in their districts (../extras/block/BlockPlace). None if left out. */
  areas?(): readonly AreaGround[];

  /**
   * Asks the nodes that decide over it for this box of ground, for at most `maxVisitors` visitors at once. It answers nothing:
   * `blockLive` or `blockRefused` follows. Claiming the box that is held again, with another cap, changes
   * the cap.
   */
  claim(box: Box, maxVisitors: number): void;

  /** Gives the block up. Nothing is reported about the block itself, only each visitor as having left. */
  release(): void;

  /**
   * Puts a scene in force for the own block, in place of the one before, and returns its manifest's name
   * in hex. `manifest` is the encoded manifest. `blobs` holds the bytes of the blobs it lists, in any
   * order: one that is held from the scene in force may be left out, and one may be given more than once.
   * Every visitor is told of the new scene. A manifest that is the one in force already changes nothing.
   * It throws if the manifest cannot be read, a blob is given that it does not list, or one it lists is
   * neither given nor held; nothing has changed then.
   */
  setScene(manifest: Uint8Array, blobs: Uint8Array[], facade?: Uint8Array, exterior?: Uint8Array): string;

  /**
   * Takes the scene in force out, so that the block has no content. `HostBlock` does not call it as things
   * stand: a folder that stops loading keeps its last good scene.
   */
  clearScene(): void;

  /** The name in hex of the scene in force for the own block, or undefined if there is none. */
  ownScene(): string | undefined;

  /**
   * Sets the pose of the local figure, as the 29 numbers a pose crosses as: the position, the velocity, the
   * head's position and rotation, and for each hand whether it is tracked and where it is. The numbers are
   * read before this returns, so the caller may use the array again.
   */
  setPose(pose: Float32Array): void;

  /**
   * Says goodbye to every node and peer, so that they drop this client at once instead of timing it out.
   * The promise is done when the goodbyes have gone out, or when it is clear that they will not.
   */
  leave(): Promise<void>;

  /** The visitors of the own block at this moment, each by its key in hex. */
  visitors(): string[];

  /** Calls `heard` whenever the network emits `name`. Returns what takes the listener off again. */
  on<K extends keyof HostingNetEvents>(name: K, heard: (...args: HostingNetEvents[K]) => void): () => void;
}

/**
 * How long after a check that could not be made the folder is checked again, in milliseconds, if the world
 * says nothing else: five seconds after the first, which is enough for a program that was being replaced
 * or a machine that was busy for a moment, and thirty after each one that follows, so that a check that
 * stays broken costs little.
 */
const CHECK_RETRY_MS = [5_000, 30_000];

/** What a reading that reached an end gave: what the folder amounts to, or why it could not be read at all. */
type Read =
  | {
      reading: FolderReading;
      files: Map<string, Uint8Array | Unusable>;
      lines: string[];
      /** What the check found of the outside, if it passed and looked. */
      outside: Outside | null | undefined;
      facade?: Uint8Array;
      exterior?: Uint8Array;
      /** Whether the check found the program to have an inside, if it passed and looked. */
      inside: boolean | undefined;
      /** The lines say that the check could not be made, and not what is wrong with the folder. */
      unmade: boolean;
    }
  | { broken: string[] };

/** What reading a folder gave: every file that was asked for, as its bytes or why it has none, and how each looked just before it was opened. */
export interface FolderFiles {
  files: Map<string, Uint8Array | Unusable>;
  looks: Map<string, Look>;
}

/**
 * Reads a folder's files once: the block file, and then every file it names, in the order the format
 * names them, each with its limit. Once the files read are more bytes together than a folder's may be
 * (`FolderFormat.totalLimit`) no further file is opened: each one after that is looked at and is
 * `not-read`. What comes back is what `FolderFormat.load` takes. This is the one way a folder is read,
 * by a `HostBlock` at every reading and by whoever checks a folder without hosting it.
 */
export async function readFolder(folder: FolderSource, format: FolderFormat): Promise<FolderFiles> {
  const looks = new Map<string, Look>();
  const files = new Map<string, Uint8Array | Unusable>();
  const read = async (path: string, limit: number): Promise<void> => {
    const got = await folder.read(path, limit);
    looks.set(path, got.look);
    files.set(path, 'bytes' in got ? got.bytes : got.unusable);
  };
  await read(format.blockFile, format.blockFileLimit);
  const blockFile = files.get(format.blockFile);
  if (blockFile instanceof Uint8Array) {
    let total = 0;
    for (const name of format.names(blockFile)) {
      if (files.has(name)) continue;
      if (total > format.totalLimit) {
        looks.set(name, await folder.look(name));
        files.set(name, { kind: 'not-read' });
        continue;
      }
      await read(name, format.fileLimit);
      const bytes = files.get(name);
      if (bytes instanceof Uint8Array) total += bytes.length;
    }
  }
  return { files, looks };
}

/** The bytes of the files a reading names, as a check is handed them: those that were read, by their paths. */
export function bytesOf(reading: FolderReading, files: ReadonlyMap<string, Uint8Array | Unusable>): Map<string, Uint8Array> {
  const bytes = new Map<string, Uint8Array>();
  for (const file of reading.files) {
    const had = files.get(file);
    if (had instanceof Uint8Array) bytes.set(file, had);
  }
  return bytes;
}

function sameLook(one: Look, other: Look): boolean {
  if (one === null || other === null) return one === other;
  return one.modified === other.modified && one.length === other.length;
}

function sameLines(one: string[], other: string[]): boolean {
  return one.length === other.length && one.every((line, index) => line === other[index]);
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * The host of one block. Once the world has started it does the following.
 *
 *   * It holds the ground of its block through its `OwnGround` (../extras/host/HostGround), which claims the box it was
 *     given or finds one, claims again after a refusal, and stands the figure there. This system starts it,
 *     calls it every tick, emits what it tells of, and ends it. It has it claim nothing before the first
 *     reading of the folder has reached a verdict: a block that stands while its folder is still being
 *     checked says that nothing is in it, and visitors would walk in before its inside is ready.
 *   * It looks at the folder whenever a look is due and none runs. The first is due at the first tick, and
 *     each next one `pollMs` after the one before began, or as soon as that one is over if it took longer.
 *     A look reads the folder only if the block file, or a file the last reading named, looks different
 *     from how it looked then; so a folder that stays as it is costs nothing but the looks, and a folder
 *     that fails is not read, checked and reported again and again.
 *   * A reading reads the block file, then every file it names, has the format load them, and, if they
 *     loaded, has the check run on the bytes that were read. Then it looks at every file once more. If one
 *     looks different from how it looked just before it was read, what was read may be half of what was
 *     being written: nothing is put in force, nothing is reported, and the next look reads again.
 *   * A reading whose size is not the size of the box that was claimed is not put in force, and is reported
 *     as a folder that failed, with a line that says to stop the host and start it again. Every box a
 *     host claims has the size it started with, and no other is claimed while it runs: a claim is this host's
 *     word to the node and to its neighbours about which ground is taken, a larger box can be refused
 *     where the smaller one was granted, and giving up one box to ask for another would throw every
 *     visitor out in between. So the last good scene stays in force, in the box it was checked for, until
 *     the person who changed the size starts the host again.
 *   * A reading that loaded and passed is put in force, and `sceneLoaded` is emitted if that changed the
 *     scene. Any other is reported with `folderFailed`, and the scene in force stays.
 *   * What was put in force is kept as `program()` gives it, bytes and all, for whoever runs the program
 *     at the host (./HostPrograms.ts). A reload that finds the scene unchanged is told with
 *     `sceneReloaded`, so that a program that runs can be begun again.
 *   * A reading whose check could not be made is not a folder that failed, though it is reported as one,
 *     with a line that says so. The folder is read and checked again `checkRetryMs` later although it
 *     looks the same, and again after that for as long as the check cannot be made. It is reported once,
 *     and again only when the reason is another, or when a reload asked.
 *
 * Looking and reading wait for the folder and the check, and the world ticks on meanwhile.
 */
export class HostBlock extends System<HostingEvents> {
  /** What `init` was given, with the times of the folder filled in. Undefined before `init`. */
  #options: (HostingOptions & { pollMs: number; checkRetryMs: number[] }) | undefined;

  /** The ground of the block. Undefined before `init`. */
  #ground: OwnGround | undefined;

  /** Whether `start` has run, and whether `destroy` has. */
  #started = false;
  #ended = false;

  /** When the next look is due, in milliseconds on the world's clock. */
  #lookDue = 0;

  /** Whether a look runs. */
  #looking = false;

  /**
   * When the folder is to be read and checked again although it looks the same, in milliseconds on the
   * world's clock, because its check could not be made. Undefined while no such reading is owed.
   */
  #recheckDue: number | undefined;

  /** How many checks in a row could not be made. */
  #unmade = 0;

  /** The files the last reading named. */
  #files: string[] = [];

  /**
   * How the block file and then each of `#files` looked when the folder was last read. Undefined before the
   * first reading, and after a reading during which one of them changed.
   */
  #seen: Look[] | undefined;

  /** The reloads that wait for a reading to begin: one that begins after they asked. */
  #asked: ((outcome: Outcome) => void)[] = [];

  /** The reloads that the next reading to reach a verdict answers. */
  #owed: ((outcome: Outcome) => void)[] = [];

  /** What was wrong at the last reading that reached a verdict. */
  #folderErrors: string[] = [];

  #sceneLoads = 0;
  #sceneLoadFailures = 0;

  /** How many files the scene in force has, and what the check found of its outside. */
  #sceneFiles = 0;
  #outside: Outside | null | undefined;

  /** The program in force: the reading that was last put in force, with its bytes. Undefined while there is none. And whether its host half may sleep. */
  #program: ProgramInForce | undefined;
  #sleeps = false;

  /** The goodbye that `destroy` began. */
  #left: Promise<void> | undefined;

  /**
   * The network system, as far as this system needs it. The network's own file is what adds `network` to
   * `Systems`, so this compiles only while the network gives what `HostingNet` asks for.
   */
  get #net(): HostingNet {
    return this.world.network;
  }

  /** The world's clock in whole milliseconds. */
  get #now(): number {
    return Math.round(this.world.time * 1000);
  }

  /** Takes the `hosting` options. It throws if the world was given none, or neither a box nor how to find one. */
  override init(options: WorldOptions): void {
    const hosting = options.hosting;
    if (!hosting) throw new Error('a world that hosts needs the `hosting` options');
    this.#ground = new OwnGround(this.#net, hosting, () => this.#now, {
      placed: (placed) => this.emit('placed', placed),
      claimRefused: (why, retryMs) => this.emit('claimRefused', why, retryMs),
    });
    const checkRetryMs = hosting.checkRetryMs?.length ? hosting.checkRetryMs : CHECK_RETRY_MS;
    this.#options = { ...hosting, pollMs: hosting.pollMs ?? 1000, checkRetryMs };
  }

  /** Makes the first look at the folder due, and starts the ground, which listens to the network and claims nothing yet. */
  override start(): void {
    this.#started = true;
    this.#lookDue = -Infinity;
    this.#ground!.start();
  }

  /** The tick's step: the ground's, and then a look at the folder is started if one is due and none runs. */
  override update(_delta: number): void {
    const ground = this.#ground;
    if (!ground || !this.#started || this.#ended) return;
    ground.update();
    if (!this.#looking && (this.#asked.length > 0 || this.#now >= this.#lookDue)) this.#beginLook();
  }

  /**
   * Reads the folder now, whether or not it looks changed, and gives what became of the reading. The
   * reading begins after this is called: at once, with no tick in between, or as soon as the look that
   * runs is over. It counts as a look, so the next one is due `pollMs` after it began. It is reported as
   * any reading is, so a folder that fails is told with `folderFailed` each time it is asked for. If a
   * file changes while the folder is read, the answer is that of the next reading none changes during,
   * which the next look makes. On a host that is not running, the answer is that it is not, and nothing
   * is read.
   */
  reload(): Promise<Outcome> {
    if (!this.#started || this.#ended) return Promise.resolve(this.#failure(['the host is not running']));
    return new Promise((resolve) => {
      this.#asked.push(resolve);
      if (!this.#looking) this.#beginLook();
    });
  }

  /** How the hosting stands at this moment. Only for a world that was initialised. */
  status(): HostingStatus {
    const options = this.#options!;
    const scene = this.#net.ownScene();
    return {
      folder: options.folder.label,
      block: this.#ground!.status(),
      ...(scene === undefined ? {} : { scene }),
      files: scene === undefined ? 0 : this.#sceneFiles,
      ...(scene === undefined || this.#outside === undefined ? {} : { outside: this.#outside }),
      folderErrors: [...this.#folderErrors],
      visitors: this.#net.visitors(),
      sceneLoads: this.#sceneLoads,
      sceneLoadFailures: this.#sceneLoadFailures,
    };
  }

  /**
   * Takes at most this many visitors from now on. If that is fewer than before, everybody's visit ends first. With 0 the
   * block keeps its ground and is seen from the street, and nobody can come in.
   */
  limitVisitors(maxVisitors: number): void {
    this.#ground!.limit(maxVisitors);
  }

  /** The boxes of other blocks that this host has heard of, near where it stands. */
  neighbours(): Box[] {
    return this.#ground?.neighbours() ?? [];
  }

  /**
   * The program in force, with the bytes of its files, or undefined while no reading has been put in
   * force. It is the same object until another reading is put in force, which `sceneLoaded` announces;
   * a reload that finds the scene unchanged (`sceneReloaded`) leaves it as it is.
   */
  program(): ProgramInForce | undefined {
    return this.#program;
  }

  /**
   * Ends the hosting: gives the block up, then says goodbye to the network. Reloads that still wait are
   * answered that the host is not running, and a look that runs puts nothing in force any more. The
   * goodbye takes a moment longer than this call: `left` says when it is over.
   */
  override destroy(): void {
    if (this.#ended) return;
    const started = this.#started;
    this.#ended = true;
    const waiting = [...this.#owed, ...this.#asked];
    this.#owed = [];
    this.#asked = [];
    if (waiting.length > 0) {
      const outcome = this.#failure(['the host is not running']);
      for (const resolve of waiting) resolve(outcome);
    }
    if (!started) return;
    this.#ground!.end();
    this.#left = this.#net.leave().catch(() => {});
  }

  /**
   * Done when the goodbye that `destroy` began is over, whether or not it went out. Whoever ends a host
   * waits for this before it lets the program end. Before `destroy` it is done at once.
   */
  left(): Promise<void> {
    return this.#left ?? Promise.resolve();
  }

  /** Starts a look. The next is due `pollMs` after this moment. */
  #beginLook(): void {
    this.#looking = true;
    this.#lookDue = this.#now + this.#options!.pollMs;
    // Whoever asked for a reading before now is answered by this one, or by the next that reaches a verdict.
    this.#owed.push(...this.#asked);
    this.#asked = [];
    // A folder whose check could not be made is read again when that is due, though it looks the same.
    const again = this.#recheckDue !== undefined && this.#now >= this.#recheckDue;
    if (again) this.#recheckDue = undefined;
    void this.#read(this.#owed.length > 0 || again).then((read) => this.#over(read));
  }

  /**
   * Looks at the folder, and reads it if it has changed since it was last read or if `forced`. Gives what
   * the reading came to, or undefined if there is nothing to put in force or report: the folder had not
   * changed, or a file changed while it was read.
   */
  async #read(forced: boolean): Promise<Read | undefined> {
    const { folder, format, check } = this.#options!;
    try {
      if (!forced && this.#seen !== undefined) {
        const now = await this.#looks(this.#files);
        if (this.#seen.length === now.length && this.#seen.every((look, index) => sameLook(look, now[index]!))) {
          return undefined;
        }
      }

      // Each file's look is the one its source took just before it opened the file, and each is looked at
      // once more after the reading and the check. A file that looks the same at both was read as it is
      // now, and was checked as it was read. That holds for a file the block file names for the first time
      // as for any other, which is why the look before is the source's own and not one taken here from the
      // files the last reading named.
      const { files, looks: readAs } = await readFolder(folder, format);
      const reading = format.load(files);
      let lines = reading.errors;
      let unmade = false;
      let outside: Outside | null | undefined;
      let facade: Uint8Array | undefined;
      let exterior: Uint8Array | undefined;
      let inside: boolean | undefined;
      if (lines.length === 0 && (reading.manifest === undefined || reading.size === undefined)) lines = [`${format.blockFile}: gave no manifest`];
      if (lines.length === 0) {
        const [, , width, depth, height] = this.#ground!.box;
        const [x, y, z] = reading.size!;
        if (x !== width || y !== height || z !== depth) {
          lines = [`${format.blockFile}: its size is now [${x}, ${y}, ${z}], and this host claimed the ground for [${width}, ${height}, ${depth}] when it started: stop the host and start it again to host the block in its new size`];
        }
      }
      if (lines.length === 0 && check && !this.#ended) {
        try {
          const checked = await check(reading, bytesOf(reading, files));
          lines = checked.errors;
          if (lines.length === 0) {
            outside = checked.outside;
            facade = checked.facade;
            exterior = checked.exterior;
            inside = checked.inside;
          }
        } catch (error) {
          lines = [`the check could not be made: ${messageOf(error)}`];
          unmade = true;
        }
      }

      const after = await this.#looks(reading.files);
      const steady = [format.blockFile, ...reading.files].every(
        (file, index) => readAs.has(file) && sameLook(readAs.get(file)!, after[index]!),
      );
      this.#seen = steady ? after : undefined;
      this.#files = reading.files;
      return steady ? { reading, files, lines, outside, inside, facade, exterior, unmade } : undefined;
    } catch (error) {
      // A source or a format that keeps its word does not get here. The folder is read again at the next look.
      this.#seen = undefined;
      return { broken: [`${folder.label}: ${messageOf(error)}`] };
    }
  }

  /** How the block file and then each of `files` look now. */
  #looks(files: string[]): Promise<Look[]> {
    const { folder, format } = this.#options!;
    return Promise.all([format.blockFile, ...files].map((file) => folder.look(file)));
  }

  /**
   * The end of a look: puts what was read in force or reports it, answers the reloads, has the ground
   * claimed if this is the first verdict, and starts the look that was asked for meanwhile. A listener that
   * throws is not caught here either, and nobody called this who could catch it: the throw ends up wherever
   * the platform takes a promise that failed unheard.
   */
  #over(read: Read | undefined): void {
    this.#looking = false;
    if (this.#ended) return;
    try {
      if (read !== undefined) this.#judge(read);
    } finally {
      if (read !== undefined && !this.#ended) this.#ground!.begin();
      if (this.#asked.length > 0 && !this.#looking && !this.#ended) this.#beginLook();
    }
  }

  /** Puts a reading in force if it loaded and passed, and tells the reloads and the listeners what became of it. */
  #judge(read: Read): void {
    // A folder that could not be read at all is read again at every look, and is not reported again and
    // again for it: only when what is wrong is something else than at the reading before.
    if ('broken' in read) return this.#fail(read.broken, sameLines(read.broken, this.#folderErrors));
    if (read.unmade) {
      // No verdict: the folder is checked again later, sooner the first time than after that. It is told
      // again only if the reason is another than last time, or if somebody asked for this reading.
      const waits = this.#options!.checkRetryMs;
      this.#recheckDue = this.#now + waits[Math.min(this.#unmade, waits.length - 1)]!;
      this.#unmade += 1;
      return this.#fail(read.lines, this.#owed.length === 0 && sameLines(read.lines, this.#folderErrors));
    }
    this.#recheckDue = undefined;
    this.#unmade = 0;
    if (read.lines.length > 0) return this.#fail(read.lines, false);

    const { reading, files } = read;
    const blobs: Uint8Array[] = [];
    const programFiles: [string, Uint8Array][] = [];
    for (const file of reading.files) {
      const bytes = files.get(file);
      if (!(bytes instanceof Uint8Array)) continue;
      blobs.push(bytes);
      programFiles.push([file, bytes]);
    }
    const before = this.#net.ownScene();
    let manifest: string;
    try {
      manifest = this.#net.setScene(reading.manifest!, blobs, read.facade, read.exterior);
    } catch (error) {
      // The format gives only what the network takes, so this is not expected.
      return this.#fail([messageOf(error)], false);
    }
    const changed = manifest !== before;
    this.#folderErrors = [];
    this.#sceneFiles = reading.files.length;
    this.#outside = read.outside;
    this.#sleeps = reading.sleeps === true;
    if (changed) this.#sceneLoads += 1;
    // The program in force is the reading that made the scene. A reading that came to the same scene is the
    // same program, file for file, so what is held stays.
    if (changed || this.#program === undefined) {
      const ground = this.#ground!;
      const sleeps = (): boolean => this.#sleeps;
      this.#program = {
        manifest,
        get box() {
          return ground.box;
        },
        get sleeps() {
          return sleeps();
        },
        size: reading.size!,
        main: reading.main ?? programFiles[0]?.[0] ?? '',
        files: programFiles,
        inside: read.inside,
      };
    }
    const asked = this.#takeOwed();
    for (const resolve of asked) resolve({ ok: true, manifest, changed });
    if (changed) this.emit('sceneLoaded', manifest, reading, read.outside);
    else if (asked.length > 0) this.emit('sceneReloaded', manifest);
  }

  /** A reading was not put in force: answers the reloads and, unless it is `repeated`, counts and reports it. */
  #fail(lines: string[], repeated: boolean): void {
    this.#folderErrors = lines;
    const outcome = this.#failure(lines);
    for (const resolve of this.#takeOwed()) resolve(outcome);
    if (repeated) return;
    this.#sceneLoadFailures += 1;
    this.emit('folderFailed', lines, outcome.inForce);
  }

  /** The reloads that the verdict now reached answers. They are owed nothing after it. */
  #takeOwed(): ((outcome: Outcome) => void)[] {
    const owed = this.#owed;
    this.#owed = [];
    return owed;
  }

  /** The outcome of a reading that was not put in force. */
  #failure(errors: string[]): Outcome & { ok: false } {
    const inForce = this.#started ? this.#net.ownScene() : undefined;
    return inForce === undefined ? { ok: false, errors } : { ok: false, errors, inForce };
  }
}

declare module '../World' {
  interface Systems {
    hosting: HostBlock;
  }
  interface WorldOptions {
    /** What a world that hosts is told about its block. A world without the `HostBlock` system reads none. */
    hosting?: HostingOptions;
  }
}
