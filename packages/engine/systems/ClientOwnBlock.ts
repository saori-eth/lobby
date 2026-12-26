// The person's own block, as far as the page has to do with it. A page hosts nothing: a block is served by a host of its
// owner's, on a computer or a server (apps/host). What the page does is the part that takes somebody walking around and
// the key that says who they are:
//
// * They draw the place on the ground (./ClientPlacing). The page remembers it, and claims nothing.
// * It makes the key file their host acts for them with (`hostKey`).
// * It says where their block stands, once a host of theirs serves it nearby.
// * Pages used to host blocks, and kept their files in the browser. Those are still there to be taken along
//   (../extras/stores/OwnBlockStore).
//
// The tablet shows it (../ui/OwnBlockPanel).

import { System } from './System';
import { certify_device } from '../wasm/mv_client_web';
import type { WorldOptions } from '../World';
import type { Box, Side } from '../extras/block/BlockPlace';
import { forgetSaved, savedBlocks, savedData, savedFiles } from '../extras/stores/OwnBlockStore';
import type { BlockEntry } from '../extras/stores/OwnBlockStore';

/**
 * How the person's block stands for this page:
 *
 * * `none`: they have picked no place, and this browser has seen no block of theirs.
 * * `picked`: they picked a place, and no host of theirs has been seen to serve a block there.
 * * `stands`: a host of theirs serves it, and it is in sight.
 * * `stood`: it was seen before, and is not in sight now. The person may be far away, or their host is off.
 */
export type OwnBlockState = 'none' | 'picked' | 'stands' | 'stood';

/** How the own block stands, for whoever shows it. */
export interface OwnBlockStatus {
  state: OwnBlockState;
  /** Where it is to stand, stands or was seen last. Left out where there is none. */
  box?: Box;
  /** The side people were to come from as the place was picked. */
  side?: Side;
}

/** What `ClientOwnBlock` emits. */
export interface OwnBlockEvents {
  /** `status` or `saved` is another. */
  changed: [];
}

/** How long a key file from `hostKey` lets a host act for the person, in milliseconds: 90 days. */
export const HOST_KEY_MS = 90 * 24 * 60 * 60 * 1000;

/** What a block's program kept lies under this name among the files of `backup`. No block names it, so no host serves it. */
export const DATA_FILE = 'saved-data.json';

/** Where the browser keeps the place. */
const PLACE = 'mv.own-place';
/** How often this looks whether the block is in sight, in seconds. */
const LOOK_SECONDS = 0.5;

/** The place as the browser keeps it: one the person picked, with the side, or one where their block was seen. */
interface Place {
  box: Box;
  side?: Side;
}

function readPlace(): Place | undefined {
  try {
    const kept = JSON.parse(localStorage.getItem(PLACE) ?? 'null') as Place | null;
    return kept && Array.isArray(kept.box) && kept.box.length === 5 && kept.box.every(Number.isFinite) ? kept : undefined;
  } catch {
    return undefined;
  }
}

/** The own block as a system of the page. A world that was given no seed has nobody whose block it could be. */
export class ClientOwnBlock extends System<OwnBlockEvents> {
  #seed: WorldOptions['seed'];
  #place: Place | undefined;
  /** Whether a block of the person's stood here at the last look. */
  #stands = false;
  #saved: readonly BlockEntry[] = [];
  #since = 0;

  /** Whether the page knows who the person is. */
  get possible(): boolean {
    return this.#seed !== undefined;
  }

  /** The blocks this browser still holds from when pages hosted them. */
  get saved(): readonly BlockEntry[] {
    return this.#saved;
  }

  override init(options: WorldOptions): void {
    this.#seed = options.seed;
  }

  override start(): void {
    if (!this.possible) return;
    this.#place = readPlace();
    void this.#read();
  }

  status(): OwnBlockStatus {
    if (!this.#place) return { state: 'none' };
    const { box, side } = this.#place;
    return { state: this.#stands ? 'stands' : side ? 'picked' : 'stood', box, ...(side ? { side } : {}) };
  }

  /** Remembers the place the person picked, with the side people are to come from. */
  place(box: Box, side: Side): void {
    this.#keep({ box, side });
    this.emit('changed');
  }

  /** Forgets the place for good, as the browser is somebody else when the page has loaded again, whose block it is not. */
  forgetPlace(): void {
    // Without a seed this looks for no block any more, which could write the place anew.
    this.#seed = undefined;
    this.#place = undefined;
    localStorage.removeItem(PLACE);
  }

  /**
   * A key file for a host of the person's own (apps/host/src/key.ts): a new device seed, and a certificate for its key
   * signed with the person's root seed, good for `HOST_KEY_MS`. A host started with it is the person, and the root seed
   * stays in this page. Whoever has the file can act as the person until it runs out, so it goes to nobody else.
   */
  hostKey(): { text: string; expires: number } {
    const deviceSeed = crypto.getRandomValues(new Uint8Array(32));
    const expires = Date.now() + HOST_KEY_MS;
    const certificate = certify_device(this.#rootSeed(), deviceSeed, expires);
    const hex = Array.from(deviceSeed, (byte) => byte.toString(16).padStart(2, '0')).join('');
    let base64 = '';
    for (let at = 0; at < certificate.length; at += 0x8000) base64 += String.fromCharCode(...certificate.subarray(at, at + 0x8000));
    const day = new Date(expires).toISOString().slice(0, 10);
    const text = [
      `# A key for a host of yours, made on ${location.host}. It acts as you until ${day}.`,
      '# Keep it secret. Whoever has it can take your block. The default path is ~/.config/metaverse/host.key.',
      '# Use mode 600 on Linux and macOS or private NTFS permissions on Windows.',
      `device ${hex}`,
      `certificate ${btoa(base64)}`,
      '',
    ].join('\n');
    return { text, expires };
  }

  /** The files of a saved block as a zip, with what its program kept in `DATA_FILE`. */
  async backup(id: string): Promise<Blob> {
    const files = new Map(await savedFiles(id));
    const data = await savedData(this.#rootSeed(), id);
    if (data !== undefined) files.set(DATA_FILE, new TextEncoder().encode(data));
    const { zipSync } = await import('three/addons/libs/fflate.module.js');
    return new Blob([new Uint8Array(zipSync(Object.fromEntries(files), { level: 0 }))], { type: 'application/zip' });
  }

  /** Takes a saved block out of this browser, with what its program kept. */
  async forget(id: string): Promise<void> {
    await forgetSaved(this.#rootSeed(), id);
    await this.#read();
  }

  /** Looks twice a second whether a block of the person's is in sight, and remembers where. */
  override postTick(): void {
    this.#since += this.world.delta;
    if (this.#since < LOOK_SECONDS || !this.possible) return;
    this.#since = 0;
    const box = this.#inSight();
    if (!!box === this.#stands && (!box || String(box) === String(this.#place?.box))) return;
    this.#stands = !!box;
    if (box) this.#keep({ box });
    this.emit('changed');
  }

  #rootSeed(): Uint8Array {
    const seed = typeof this.#seed === 'function' ? this.#seed() : this.#seed;
    if (!seed) throw new Error('This page does not know who you are');
    return seed;
  }

  /** Where a block of this person stands, as the nodes list what is nearby. */
  #inSight(): Box | undefined {
    const me = this.world.network.identity;
    if (me === undefined) return undefined;
    for (const { owner, min, size } of this.world.entities.blocks.values()) {
      if (owner === me) return [min.x, min.z, size.x, size.z, size.y];
    }
    return undefined;
  }

  #keep(place: Place): void {
    this.#place = place;
    try {
      localStorage.setItem(PLACE, JSON.stringify(place));
    } catch {
      // A browser that keeps nothing has the place for as long as the page is open.
    }
  }

  async #read(): Promise<void> {
    // A browser that gives no storage holds no block either.
    this.#saved = await savedBlocks().catch(() => []);
    this.emit('changed');
  }
}

declare module '../World' {
  interface Systems {
    ownBlock: ClientOwnBlock;
  }
}
