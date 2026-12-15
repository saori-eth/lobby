// What is inside the blocks this client visits, as far as it has arrived: for each block, the files
// of its program.
//
// A block's host declares its content in a manifest (see `Manifest` in crates/proto): one program,
// which is a list of files and the box it is written for. The state machine fetches it while this
// client is a visitor, checks every byte against the manifest, and reports it as a scene (see
// *Content* in crates/client-web). This system keeps, for every visited block, the scene that was
// reported last and the bytes of each of its files from the moment the file's blob has arrived. When
// every file is held the program is whole, and it says so (`complete`).
//
// It draws nothing and runs nothing. What becomes of a whole program is decided in ./Programs, which
// listens here: what the block looks like from the street is drawn by ./Outsides, and its inside by
// ./Interiors.

import { System } from '../core/System';
import type { Scene, SceneProgress } from './Network';

/** What the panel and a check from outside read of one visited block's content. */
export interface ContentInfo {
  /** The peer that hosts the block, in hex. */
  host: string;
  /** The identity the block belongs to, in hex, while a node lists the block. */
  owner: string | undefined;
  /** The scene, while one is known: its manifest's name, its box, its files and its blobs. */
  scene: Scene | undefined;
  /** Why the scene the host named is refused, if it is. Nothing of the block's program is kept then. */
  refused: string | undefined;
  /** The host has delivered nothing for a while, and nothing has arrived since. */
  stalled: boolean;
  /** Every blob of the scene has arrived: the program is whole. */
  complete: boolean;
  /** How many blobs and bytes of the scene have arrived, of how many. */
  progress: SceneProgress;
  /** How many of the scene's files are held, and how many it has. */
  files: number;
  filesTotal: number;
}

/**
 * A program that is whole: one version of what a block's host serves, with every file's bytes. The
 * bytes are this system's own. Whoever takes them hands a sandbox a copy.
 */
export interface WholeProgram {
  /** The manifest's name in hex: the name of this version. */
  name: string;
  /** The box the program is written for, in whole metres along x, y (up) and z. */
  size: [x: number, y: number, z: number];
  /** The path of the file that is run. */
  main: string;
  /** Every file by its path, in the manifest's order. */
  files: [path: string, bytes: Uint8Array][];
  /** The bytes of all the files together. */
  bytes: number;
}

/** What `Content` emits, each about the block one host hosts. */
export interface ContentEvents {
  /**
   * The host named a scene, new or in place of the one before: `scene` is what its block holds now.
   * Its files are still arriving, and the program of the scene before is whole no more.
   */
  known: [host: string, scene: Scene];
  /** Every file of the host's scene is held: `program(host)` gives the program from now on, until the next `known`, `refused` or `gone`. */
  complete: [host: string];
  /** The scene the host named is refused: nothing of that block is to be shown or run, also not what was. */
  refused: [host: string];
  /** There is no scene of this host any more: the visit is over, the link closed, or the block is empty. */
  gone: [host: string];
}

/** What is known of one host's content. */
interface Entry {
  host: string;
  scene: Scene | undefined;
  /** The bytes of each file of `scene`, in the order of `scene.files`, as far as its blob has arrived. */
  held: (Uint8Array | undefined)[];
  refused: string | undefined;
  stalled: boolean;
  complete: boolean;
  progress: SceneProgress;
}

const NOTHING: SceneProgress = { blobs: 0, blobsTotal: 0, bytes: 0, bytesTotal: 0 };

/**
 * The content of the visited blocks, as a system. It hears from the network what is known of each
 * host's scene, keeps the files as they arrive, and has no work in a tick.
 */
export class Content extends System<ContentEvents> {
  /** What is known of the content of every host a scene was reported for, by host. */
  readonly #entries = new Map<string, Entry>();

  /** Begins to listen to the network for what is known of each host's scene. */
  start(): void {
    const { network } = this.world;
    network.on('sceneKnown', (host, scene) => this.known(host, scene));
    network.on('sceneProgress', (host, progress) => this.progress(host, progress));
    network.on('blobReady', (host, blob) => this.arrived(host, blob));
    network.on('sceneComplete', (host) => this.complete(host));
    network.on('sceneRefused', (host, why) => this.refused(host, why));
    network.on('sceneStalled', (host) => this.stalled(host));
    network.on('sceneGone', (host) => this.gone(host));
  }

  // What the network reports of a host's scene: see `NetworkEvents` in ./Network, whose events of a
  // scene the next seven mirror.

  /**
   * The host's manifest has arrived: `scene` is what is in its block, in place of whatever was known of
   * it. The files whose blobs are held already are taken at once. Emits `known`.
   */
  known(host: string, scene: Scene): void {
    const known = this.#entry(host);
    Object.assign(known, { scene, held: new Array(scene.files.length).fill(undefined), refused: undefined, stalled: false, complete: false, progress: NOTHING });
    this.#take(known);
    this.emit('known', host, scene);
  }

  /** More of the host's scene has arrived. */
  progress(host: string, progress: SceneProgress): void {
    const known = this.#entries.get(host);
    if (known) Object.assign(known, { progress, stalled: false });
  }

  /** The blob with this name in hex has arrived whole: every file of the host's scene that it holds is taken. */
  arrived(host: string, blob: string): void {
    const known = this.#entries.get(host);
    if (known) this.#take(known, blob);
  }

  /**
   * Every blob of the host's scene has arrived. The files that are not held yet are taken, and if that
   * is all of them, the program is whole: emits `complete`. A blob the network says it has and does not
   * give leaves the program not whole, which nothing but a fault of the page's own can cause.
   */
  complete(host: string): void {
    const known = this.#entries.get(host);
    if (!known?.scene || known.complete) return;
    this.#take(known);
    if (known.held.some((bytes) => bytes === undefined)) {
      console.error(`the scene of ${host.slice(0, 8)} is said to be complete, and ${known.held.filter((bytes) => bytes === undefined).length} of its files are not held`);
      return;
    }
    known.complete = true;
    this.emit('complete', host);
  }

  /** The scene the host named is refused, and `why` says why: nothing of that block's program is kept. Emits `refused`. */
  refused(host: string, why: string): void {
    const known = this.#entry(host);
    Object.assign(known, { scene: undefined, held: [], refused: why, stalled: false, complete: false, progress: NOTHING });
    this.emit('refused', host);
  }

  /** The host has delivered nothing for a while. What is known stands. */
  stalled(host: string): void {
    // A host that has named a manifest and not delivered it is not listed, so there is nothing to mark.
    const known = this.#entries.get(host);
    if (known) known.stalled = true;
  }

  /** There is no scene of this host any more: what was kept of it is let go. Emits `gone`, if anything was known of the host. */
  gone(host: string): void {
    if (this.#entries.delete(host)) this.emit('gone', host);
  }

  /** The program of the block `host` hosts, if every file of its scene is held. */
  program(host: string): WholeProgram | undefined {
    const known = this.#entries.get(host);
    if (!known?.scene || !known.complete) return undefined;
    const { manifest, size, main, files } = known.scene;
    const held = files.map(({ path }, index): [string, Uint8Array] => [path, known.held[index]!]);
    return { name: manifest, size, main, files: held, bytes: held.reduce((sum, [, bytes]) => sum + bytes.length, 0) };
  }

  /** Every visited block whose scene is known or refused. */
  list(): ContentInfo[] {
    const owners = new Map(this.world.blocks.list().map((block) => [block.host, block.owner]));
    return [...this.#entries.values()].map((known) => ({
      host: known.host,
      owner: owners.get(known.host),
      scene: known.scene,
      refused: known.refused,
      stalled: known.stalled,
      complete: known.complete,
      progress: known.progress,
      files: known.held.reduce((count, bytes) => count + Number(bytes !== undefined), 0),
      filesTotal: known.scene?.files.length ?? 0,
    }));
  }

  /** What is known of a host's content, which is nothing yet if the host is new. */
  #entry(host: string): Entry {
    let known = this.#entries.get(host);
    if (!known) {
      known = { host, scene: undefined, held: [], refused: undefined, stalled: false, complete: false, progress: NOTHING };
      this.#entries.set(host, known);
    }
    return known;
  }

  /**
   * Takes from the network the bytes of the files that are not held yet: those in the blob `only`, or
   * all of them. A file whose blob has not arrived stays as it is. Two files in one blob share the
   * bytes, which nobody changes.
   */
  #take(known: Entry, only?: string): void {
    const { network } = this.world;
    const taken = new Map<string, Uint8Array | undefined>();
    known.scene?.files.forEach(({ blob }, index) => {
      if (known.held[index] !== undefined || (only !== undefined && blob !== only)) return;
      if (!taken.has(blob)) taken.set(blob, network.blob(blob));
      known.held[index] = taken.get(blob);
    });
  }
}

declare module '../core/World' {
  interface Systems {
    content: Content;
  }
}
