// The drawings of blocks, which their hosts publish as files: from this browser's own store if it has them, and otherwise from the nodes and their caches (`Network.requestExterior`). They come one
// after the other, those first that make the most of the picture: whatever is near by, and then what looks the largest from where the eye is.
import { WebClient } from '../../wasm/mv_client_web.js';
import { createBlobStore } from '../stores/BlobStore';
import { within } from '../stores/database';
import type { Network } from '../../systems/Network';

/** A block whose drawing is wanted: the corner that it is known by, where its middle is, how large it is, and the name of its drawing. */
export interface Wanted { id: string; corner: { x: number; z: number }; x: number; z: number; large: number; hash: string }
interface Want extends Wanted { attempts: number; from: number; flying?: () => void; bytes?: Uint8Array }

/**
 * How many are under way at once at most, and how often it is sorted anew which come first, in milliseconds. That many come over HTTP. On a connection a node sends one at a time and leaves the
 * others unanswered, so after each that does not come it is half as many, and one more after each that does.
 */
const AT_ONCE = 24, SORTS = 500;
/** Those within so many metres come before all others. */
const FIRST = 260;
/**
 * How long a drawing is waited for before it is asked for again, in milliseconds. The network may ask four places
 * for it over HTTP first, and one that gives no answer takes up to five seconds and is left out from then on. An answer
 * over a connection may take longer when many wait for theirs. It is taken all the same when it comes.
 */
const REQUEST_MS = 12_000;

export class Drawings {
  readonly #network: Network;
  readonly #wants = new Map<string, Want>();
  readonly #came: (id: string, hash: string, bytes: Uint8Array) => void;
  readonly #store = createBlobStore({ database: 'mv-exteriors', limits: { entries: 8192, bytes: 64 * 1024 * 1024, ownerBytes: 1024 * 1024 } });
  #order: Want[] = [];
  #sorted = -Infinity;
  #flying = 0;
  #pace = AT_ONCE;
  /** How many bytes come from the network at most while the page is open, but for what is near by. */
  most = Infinity;
  /** How many came from the network, how many bytes those had, and how many were in the store. */
  readonly stats = { fetched: 0, bytes: 0, kept: 0 };

  /** `came` is told of each drawing that is still wanted, once. It is the one that was asked for, but nobody has looked into it. */
  constructor(network: Network, came: (id: string, hash: string, bytes: Uint8Array) => void) {
    this.#network = network;
    this.#came = came;
    network.on('ready', () => { if (network.identity) this.#store.begin(network.identity); });
    network.on('exterior', ([x, z], hash, bytes) => {
      for (const want of this.#at(x, z, hash)) { want.bytes = bytes; if (want.flying) want.flying(); else this.#took(want, bytes); }
    });
    network.on('exteriorMissed', ([x, z], hash) => { for (const want of this.#at(x, z, hash)) want.flying?.(); });
  }

  *#at(x: number, z: number, hash: string): Generator<Want> {
    for (const want of this.#wants.values()) if (want.hash === hash && want.corner.x === x && want.corner.z === z) yield want;
  }

  /** Has this browser keep none of those that came before. */
  forget(): void { void this.#store.clear(); }

  /** How many are still to come. */
  get waiting(): number { return this.#wants.size; }

  want(wanted: Wanted): void {
    if (this.#wants.get(wanted.id)?.hash === wanted.hash) return;
    this.drop(wanted.id);
    this.#wants.set(wanted.id, { ...wanted, attempts: 0, from: 0 });
    this.#sorted = -Infinity;
  }

  drop(id: string): void {
    const want = this.#wants.get(id);
    this.#wants.delete(id);
    // The next one in line does not wait for a drawing that is gone.
    want?.flying?.();
  }

  /** Has more of them come, for an eye that is here. */
  next(eye: { x: number; z: number }, now = performance.now()): void {
    if (this.#flying >= this.#pace || !this.#wants.size) return;
    if (now - this.#sorted > SORTS) {
      this.#sorted = now;
      const by = new Map<Want, number>();
      for (const want of this.#wants.values()) { const away = Math.hypot(want.x - eye.x, want.z - eye.z) - want.large / 2; by.set(want, away < FIRST ? away / 1e4 : 1 + away / want.large); }
      this.#order = [...by.keys()].sort((a, b) => by.get(b)! - by.get(a)!);
    }
    const later: Want[] = [];
    while (this.#flying < this.#pace && this.#order.length) {
      const want = this.#order.pop()!;
      if (this.#wants.get(want.id) !== want || want.flying) continue;
      if (now < want.from) { later.push(want); continue; }
      const near = Math.hypot(want.x - eye.x, want.z - eye.z) - want.large / 2 < FIRST;
      this.#flying++;
      void this.#load(want, near).finally(() => { this.#flying--; });
    }
    this.#order.push(...later.reverse());
  }

  async #load(want: Want, near: boolean): Promise<void> {
    const { id, hash } = want, wanted = () => this.#wants.get(id) === want;
    // The public drawing has no host identity. Partition the store by viewer and distribute its per-owner allowance across hash prefixes.
    const bucket = hash.slice(0, 2);
    let bytes: Uint8Array | undefined;
    if (!want.attempts) {
      want.flying = () => {};
      bytes = await within(new Promise<Uint8Array | undefined>((done) => this.#store.recall(bucket, [hash], (_, data) => done(data))), undefined);
      want.flying = undefined;
      if (bytes && !WebClient.matches_exterior(hash, bytes)) { this.#store.drop(bucket, hash); bytes = undefined; }
      if (bytes) this.stats.kept++;
      if (!wanted()) return;
      if (!bytes && want.bytes) return this.#took(want, want.bytes);
    }
    if (!bytes) {
      // It is looked for again now and then, for the eye may come near.
      if (!near && this.stats.bytes > this.most) { want.from = performance.now() + 3000; want.attempts ||= 1; return; }
      bytes = await this.#request(want);
      if (!wanted()) return;
      if (!bytes) { want.from = performance.now() + Math.min(30_000, 500 * 2 ** Math.min(want.attempts, 6)); return; }
      return this.#took(want, bytes);
    }
    this.#wants.delete(id);
    this.#came(id, hash, bytes);
  }

  /** One has come from the network, whoever still waited for it. */
  #took({ id, hash }: Want, bytes: Uint8Array): void {
    this.#pace = Math.min(AT_ONCE, this.#pace + 1);
    this.stats.fetched++;
    this.stats.bytes += bytes.length;
    this.#store.keep(hash.slice(0, 2), hash, () => bytes);
    this.#wants.delete(id);
    this.#came(id, hash, bytes);
  }

  #request(want: Want): Promise<Uint8Array | undefined> {
    return new Promise((resolve) => {
      const timer = setTimeout(() => { this.#pace = Math.max(1, this.#pace >> 1); want.flying?.(); }, REQUEST_MS);
      want.flying = () => { clearTimeout(timer); want.flying = undefined; resolve(want.bytes); };
      this.#network.requestExterior(want.corner.x, want.corner.z, want.hash, want.attempts++ % 2 === 1);
    });
  }
}
