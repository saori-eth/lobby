// A distant site has no peer identity. Join it to a local listing only at
// the same corner and with exactly the same dimensions. Visits, programs
// and physics only ever see the listing.
import type { World } from '../../World';
import { Frustum, Matrix4, type PerspectiveCamera, type Vector3 } from 'three/webgpu';
import initMesh from '../../wasm/mv_mesh_web.js';
import { WebClient } from '../../wasm/mv_client_web.js';
import { createBlobStore } from '../stores/BlobStore';
import { within } from '../stores/database';
import { expandExterior } from './ExteriorDetail';
import { readShapes } from './ExteriorShapes';
import type { Exterior, Site } from '../../entities/Exterior';
import { unpack } from './FacadePreview';

interface Preview {
  site: Site;
  bytes: Uint8Array;
  drawn?: string;
  hash: string;
  retry: number;
  attempts: number;
  /** Its whole exterior, if it came when nobody waited for it any more. */
  late?: Uint8Array;
  /** Ends the wait for its whole exterior, if it is waited for. */
  leave?: () => void;
}

/**
 * How long a whole exterior is waited for before it is asked for again, in milliseconds. The network may ask four places
 * for it over HTTP first, and one that gives no answer takes up to five seconds and is left out from then on. An answer
 * over a connection may take longer when many wait for theirs. It is kept, then, and drawn at the next turn.
 */
const REQUEST_MS = 12_000;

/** How long the view distance has to stay put before the node is asked for another radius, in milliseconds. */
const SUBSCRIBE_AFTER_MS = 400;

const key = ({ min }: Pick<Site, 'min'>) => `site:${min.x},${min.z}`;

export class ClientSkyline {
  readonly #world: World;
  readonly #sites = new Map<string, Preview>();
  readonly #hosts = new Map<string, string>();
  readonly #corners = new Map<string, string>();

  readonly #frustum = new Frustum();
  readonly #matrix = new Matrix4();
  readonly #store = createBlobStore({ database: 'mv-exteriors', limits: { entries: 2048, bytes: 16 * 1024 * 1024, ownerBytes: 1024 * 1024 } });
  readonly #recent = new Map<string, Uint8Array>();
  #loading = false;
  #next = 0;

  constructor(world: World, forget = false) {
    this.#world = world;
    if (forget) void this.#store.clear();
  }

  start(): void {
    const { network, graphics } = this.#world;
    network.on('ready', () => {
      if (network.identity) this.#store.begin(network.identity);
      let cells = 0;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const subscribe = () => {
        timer = undefined;
        const next = Math.ceil(graphics.viewDistance / 64);
        if (next === cells) return;
        cells = next;
        network.watchSkyline(cells);
      };
      subscribe();
      // A slider being dragged changes the distance on every step: the node hears of where it comes to rest.
      graphics.on('horizon', () => {
        clearTimeout(timer);
        timer = setTimeout(subscribe, SUBSCRIBE_AFTER_MS);
      });
    });
    network.on('facade', (bounds, bytes, hash) => {
      const [x, z, width, depth, height] = bounds;
      const site = { min: { x, z }, size: { x: width, y: height, z: depth } };
      const id = key(site);
      this.#remove(id);
      if (!bytes.length) return;
      this.#sites.set(id, { site, bytes, hash, retry: 0, attempts: 0 });
      this.#show(id);
    });
    network.on('exterior', ([x, z], hash, bytes) => {
      const item = this.#sites.get(key({ min: { x, z } }));
      if (!item || item.hash !== hash || item.leave) return;
      item.late = bytes;
      item.retry = 0;
    });
  }

  /** Consider only nearby, visible sites. One miss at a time, nearest first,
   * with a little slack as the viewer moves away. Limit decoded drawings
   * even on streets with many tiny blocks. */
  prepare(view: PerspectiveCamera, eye: Vector3, exteriors: ReadonlyMap<string, Exterior>): void {
    const now = performance.now();
    if (now < this.#next || this.#world.interiors?.drawn || globalThis.document?.hidden) return;
    this.#next = now + 80;
    this.#frustum.setFromProjectionMatrix(this.#matrix.multiplyMatrices(view.projectionMatrix, view.matrixWorldInverse), view.coordinateSystem);
    const near: { item: Preview; exterior: Exterior; distance: number }[] = [];
    for (const item of this.#sites.values()) {
      if (!item.hash || !item.drawn) continue;
      const exterior = exteriors.get(item.drawn);
      if (!exterior || exterior.description || exterior.previewSite !== item.site) continue;
      const distance = exterior.bounds.distanceToPoint(eye);
      if (exterior.inCloseRange(distance) && this.#frustum.intersectsBox(exterior.bounds)) {
        near.push({ item, exterior, distance });
      } else if (exterior.closeDetail) exterior.closeDetail = false;
    }
    near.sort((a, b) => a.distance - b.distance);
    for (const [i, { item, exterior }] of near.entries()) {
      if (exterior.closeDetail !== undefined) exterior.closeDetail = i < 16;
      else if (i < 16 && !this.#loading && now >= item.retry) {
        this.#loading = true;
        void this.#load(item, exterior).finally(() => { this.#loading = false; });
      }
    }
  }

  async #load(item: Preview, exterior: Exterior): Promise<void> {
    const { hash, site } = item;
    const current = () => this.#sites.get(key(site)) === item && exterior.previewSite === site && !exterior.description;
    // The public drawing has no host identity. Partition the store by viewer
    // and distribute its per-owner allowance across hash prefixes.
    const bucket = hash.slice(0, 2);
    try {
      let bytes = this.#recent.get(hash) ?? item.late;
      if (!bytes) {
        const read = new Promise<Uint8Array | undefined>(done => this.#store.recall(bucket, [hash], (_, data) => done(data)));
        bytes = await within(read, undefined);
        if (!current()) return;
        if (bytes && !WebClient.matches_exterior(hash, bytes)) {
          this.#store.drop(bucket, hash);
          bytes = undefined;
        }
      }
      if (!bytes) {
        bytes = item.late ?? await this.#request(item);
        if (!bytes) {
          item.retry = performance.now() + Math.min(30000, 500 * 2 ** Math.min(item.attempts, 6));
          return;
        }
      }
      if (!current()) return;
      const [{ shapes: raw }] = await Promise.all([expandExterior(bytes), initMesh()]);
      if (!current()) return;
      const { x, y, z } = site.size;
      const { shapes } = readShapes(raw, [x, y, z]);
      if (!this.#recent.has(hash)) {
        this.#store.keep(bucket, hash, () => bytes);
        if (this.#recent.size >= 128) this.#recent.delete(this.#recent.keys().next().value!);
        this.#recent.set(hash, bytes);
      }
      item.late = undefined;
      exterior.shapes(2, shapes);
      exterior.closeDetail = true;
    } catch {
      // Malformed or unsupported drawings leave the checked preview in place.
      item.retry = Infinity;
    }
  }

  #request(item: Preview): Promise<Uint8Array | undefined> {
    const { network } = this.#world;
    const { x, z } = item.site.min;
    return new Promise(resolve => {
      const end = (bytes?: Uint8Array): void => {
        clearTimeout(timer);
        off();
        item.leave = undefined;
        resolve(bytes);
      };
      const off = network.on('exterior', (bounds, hash, bytes) => {
        if (hash === item.hash && bounds[0] === x && bounds[1] === z) end(bytes);
      });
      const timer = setTimeout(end, REQUEST_MS);
      item.leave = end;
      network.requestExterior(x, z, item.hash, item.attempts++ % 2 === 1);
    });
  }

  #remove(id: string): void {
    const old = this.#sites.get(id);
    if (old?.drawn) {
      this.#world.outsides.invalidate(old.drawn);
      this.#world.outsides.withdraw(old.drawn);
    }
    this.#sites.delete(id);
    // The next one in line does not wait for a drawing that is gone.
    old?.leave?.();
  }

  #show(id: string): void {
    const item = this.#sites.get(id);
    if (!item) return;
    const { site, bytes } = item;
    const { x, y, z } = site.size;
    const host = this.#hosts.get(id);
    const block = host && this.#world.entities.blocks.get(host);
    if (block && (x !== block.size.x || y !== block.size.y || z !== block.size.z)) return;
    const shapes = unpack(bytes, [x, y, z]);
    item.drawn = host ?? id;
    this.#world.outsides.preview(item.drawn, site, shapes.slice(0, 6), shapes.length > 6 ? shapes : []);
  }

  unplace(host: string): void {
    const old = this.#corners.get(host);
    if (!old) return;
    this.#corners.delete(host);
    // Another block may have been listed there before this one was said to be gone.
    if (this.#hosts.get(old) !== host) return;
    this.#hosts.delete(old);
    const item = this.#sites.get(old);
    if (item?.drawn === host) {
      this.#world.outsides.withdraw(host);
      item.drawn = undefined;
    }
    this.#show(old);
  }

  place(host: string): void {
    const block = this.#world.entities.blocks.get(host);
    if (!block) return;
    const id = key(block);
    this.#hosts.set(id, host);
    this.#corners.set(host, id);
    const item = this.#sites.get(id);
    if (item?.drawn) {
      this.#world.outsides.withdraw(item.drawn);
      item.drawn = undefined;
    }
    this.#show(id);
  }
}
