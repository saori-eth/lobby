// The previews of the blocks out to the street's distance (../world/streetDistance). They stand in the place of a block until ../../systems/ClientBuildings has its drawing.
//
// A distant site has no peer identity. Join it to a local listing only at
// the same corner and with exactly the same dimensions. Visits, programs
// and physics only ever see the listing.
import type { World } from '../../World';
import type { Site } from '../../entities/Exterior';
import { unpack } from './FacadePreview';

interface Preview {
  site: Site;
  bytes: Uint8Array;
  drawn?: string;
}

/** How long the street's distance has to stay put before the node is asked for another radius, in milliseconds. */
const SUBSCRIBE_AFTER_MS = 400;

const key = ({ min }: Pick<Site, 'min'>) => `site:${min.x},${min.z}`;

export class ClientSkyline {
  readonly #world: World;
  readonly #sites = new Map<string, Preview>();
  readonly #hosts = new Map<string, string>();
  readonly #corners = new Map<string, string>();

  constructor(world: World) { this.#world = world; }

  start(): void {
    const { network, graphics } = this.#world;
    network.on('ready', () => {
      let cells = 0;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const subscribe = () => {
        timer = undefined;
        const next = Math.ceil(graphics.streetDistance / 64);
        if (next === cells) return;
        cells = next;
        network.watchSkyline(cells);
      };
      subscribe();
      // Somebody who tries one graphics quality after the other changes it several times: the node hears of where it comes to rest.
      graphics.on('horizon', () => {
        clearTimeout(timer);
        timer = setTimeout(subscribe, SUBSCRIBE_AFTER_MS);
      });
    });
    network.on('facade', (bounds, bytes) => {
      const [x, z, width, depth, height] = bounds;
      const site = { min: { x, z }, size: { x: width, y: height, z: depth } };
      const id = key(site);
      this.#remove(id);
      if (!bytes.length) return;
      this.#sites.set(id, { site, bytes });
      this.#show(id);
    });
  }

  #remove(id: string): void {
    const old = this.#sites.get(id);
    if (old?.drawn) {
      this.#world.outsides.invalidate(old.drawn);
      this.#world.outsides.withdraw(old.drawn);
    }
    this.#sites.delete(id);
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
