// The street has its own lifetime. A preview does not open a visit, and a
// visit ending need not remove a checked exterior while the claim remains.
import { Vector3, type PerspectiveCamera } from 'three/webgpu';
import { System } from './System';
import type { WorldOptions } from '../World';
import { ClientSkyline } from '../extras/block/ClientSkyline';
import { Exterior, type Site } from '../entities/Exterior';
import { decodeShapes, type Shape } from '../extras/block/ExteriorShapes';
import { pack, unpack } from '../extras/block/FacadePreview';
import type { PlacedMesh } from '../sandbox/wire';

export interface OutsideInfo {
  host: string;
  vertices: number;
  triangles: number;
  corner: { x: number; z: number } | undefined;
}

// Only the cache of ended visits. Live visits have their own limits.
const MAX_BYTES = 32 * 1024 * 1024;
const MAX_TRIANGLES = 500_000;
const MAX_RETAINED = 128;
/** The land is made level for the blocks within so many metres of the eye, which is as far as its texture goes. */
const AROUND = 1100;

const same = (a: Site, b: Site) => a.min.x === b.min.x && a.min.z === b.min.z && a.size.x === b.size.x && a.size.y === b.size.y && a.size.z === b.size.z;

export class ClientOutsides extends System {
  readonly #exteriors = new Map<string, Exterior>();
  #trim = false;
  /** Where the blocks stand whose own drawing ./ClientBuildings has been given. */
  readonly #visits = new Map<string, Site>();
  readonly #eye = new Vector3();

  #skyline?: ClientSkyline;

  init(options: WorldOptions): void {
    if (options.safemode) return;
    this.#skyline = new ClientSkyline(this.world);
  }

  start(): void {
    this.world.entities.on('placed', host => {
      this.#skyline?.unplace(host);
      this.placed(host);
      this.#skyline?.place(host);
    });
    this.#skyline?.start();
  }

  #get(host: string, site: Site): Exterior {
    let exterior = this.#exteriors.get(host);
    if (!exterior) {
      exterior = new Exterior(this.world, host);
      this.#exteriors.set(host, exterior);
      const block = this.world.entities.blocks.get(host);
      exterior.owner = block?.owner;
      exterior.place(block ?? site);
    }
    return exterior;
  }

  /** Where every building stands that is known, by its host, and every block nearby, those of ./ClientBuildings around the eye, and the box that somebody is placing. */
  *places(): Generator<readonly [host: string, site: Site]> {
    for (const [host, { site }] of this.#exteriors) if (site) yield [host, site];
    for (const [host, block] of this.world.entities.blocks) if (!this.#exteriors.has(host)) yield [host, block];
    if (this.world.buildings) {
      const { x, z } = this.world.graphics.view.position;
      yield* this.world.buildings.around(x, z, AROUND);
    }
    const placed = this.world.placing?.site;
    if (placed) yield ['', placed];
  }

  /** Engine-owned decoded levels. A nearby claim always wins over a preview's bounds. */
  preview(host: string, site: Site, silhouette: Shape[], medium: Shape[]): void {
    const exterior = this.#get(host, site);
    exterior.previewSite = site;
    if (!this.world.entities.blocks.has(host)) exterior.place(site);
    exterior.shapes(0, silhouette);
    exterior.shapes(1, medium);
  }

  /** A changed publication supersedes any full drawing from an ended visit. */
  invalidate(host: string): void {
    const exterior = this.#exteriors.get(host);
    if (exterior?.retained) this.gone(host);
  }

  withdraw(host: string): void {
    const exterior = this.#exteriors.get(host);
    if (!exterior) return;
    exterior.previewSite = undefined;
    exterior.clear(0);
    exterior.clear(1);
    if (!this.world.entities.blocks.has(host) || !exterior.hasFull) this.gone(host);
  }

  /** Takes the checked full description, in the centre-of-floor frame. */
  shapes(host: string, shapes: Shape[]): void {
    const block = this.world.entities.blocks.get(host);
    const exterior = block ? this.#get(host, block) : this.#exteriors.get(host);
    exterior?.shapes(2, shapes);
  }

  /** Its own program's drawing of it counts no longer. */
  #leave(host: string): void {
    const site = this.#visits.get(host);
    this.#visits.delete(host);
    if (site) this.world.buildings?.left(site);
  }

  /** A program hands over its checked mesh, or explicitly retracts it. */
  set(host: string, placed: PlacedMesh | null): void {
    const block = this.world.entities.blocks.get(host);
    if (!placed || !block) return this.gone(host);
    const exterior = this.#get(host, block);
    const full = decodeShapes(new Uint8Array(placed.buffer), block.size.y);
    if (!exterior.previewSite) {
      const { x, y, z } = block.size;
      const size = [x, y, z];
      const preview = pack(full, size);
      exterior.shapes(0, unpack(preview.subarray(0, 36), size));
      exterior.shapes(1, unpack(preview, size));
    }
    exterior.shapes(2, full);
    exterior.description = placed;
    exterior.vertices = placed.vertices;
    exterior.triangles = placed.triangles;
    exterior.bytes = placed.buffer.byteLength;
    const { min, size } = block, before = this.#visits.get(host);
    if (before && !same(before, block)) this.#leave(host);
    this.#visits.set(host, { min, size });
    this.world.buildings?.visited({ min, size }, new Uint8Array(placed.buffer));
  }

  description(host: string): PlacedMesh | undefined {
    const placed = this.#exteriors.get(host)?.description;
    return placed && { ...placed, buffer: placed.buffer.slice(0) };
  }

  /** End a visit without retaining its program, interior or network connection. */
  release(host: string): void {
    const exterior = this.#exteriors.get(host);
    if (!exterior) return;
    if (!exterior.triangles || !this.world.entities.blocks.has(host)) return this.gone(host);
    exterior.retained = true;
    this.#trim = true;
  }

  gone(host: string): void {
    const exterior = this.#exteriors.get(host);
    this.#leave(host);
    if (!exterior) return;
    if (exterior.previewSite) exterior.clear(2);
    else {
      exterior.destroy();
      this.#exteriors.delete(host);
    }
  }

  placed(host: string): void {
    const exterior = this.#exteriors.get(host);
    if (!exterior) return;
    const block = this.world.entities.blocks.get(host);
    if (!block) {
      this.gone(host);
      if (exterior.previewSite) exterior.place(exterior.previewSite);
      return;
    }
    const visit = this.#visits.get(host);
    if (visit && !same(visit, block)) this.#leave(host);
    if (exterior.owner && exterior.owner !== block.owner) {
      this.#leave(host);
      exterior.destroy();
      this.#exteriors.delete(host);
      return;
    }
    const size = exterior.site?.size;
    if (exterior.retained && size && (block.size.x !== size.x || block.size.y !== size.y || block.size.z !== size.z)) {
      this.gone(host);
      if (!exterior.previewSite) return;
    }
    exterior.owner = block.owner;
    exterior.place(block);
  }

  /** Called by the stage once the view is final. */
  prepare(view: PerspectiveCamera, height: number, delta: number, auto = true): boolean {
    const eye = view.getWorldPosition(this.#eye);
    if (this.#trim) {
      this.#trim = false;
      const kept = [...this.#exteriors.values()].filter(item => item.retained);
      kept.sort((a,b) => a.bounds.distanceToPoint(eye) - b.bounds.distanceToPoint(eye));
      let bytes = 0, triangles = 0;
      for (const [i,item] of kept.entries()) {
        bytes += item.bytes;
        triangles += item.triangles;
        if (i >= MAX_RETAINED || bytes > MAX_BYTES || triangles > MAX_TRIANGLES) this.gone(item.id);
      }
    }
    const focal = height * .5 * view.projectionMatrix.elements[5];
    let changed = false;
    for (const exterior of this.#exteriors.values()) {
      const building = this.world.buildings?.at(exterior.site!);
      if (exterior.cover(!!building, building?.bulk)) changed = true;
      if (building) continue;
      // A low pavilion can fill the screen horizontally. Measure the largest
      // span at the near side so approaching a wide facade resolves its trim.
      const size = exterior.site!.size;
      const span = Math.max(size.x, size.y, size.z);
      const distance = exterior.bounds.distanceToPoint(eye);
      if (distance > this.world.graphics.streetDistance) {
        if (exterior.hide()) changed = true;
        continue;
      }
      const pixels = focal * span / Math.max(.01, distance);
      if (exterior.choose(pixels, delta, auto, distance)) changed = true;
    }
    return changed;
  }

  /** The detail level chosen for this frame, including the target of a fade. */
  level(host: string) {
    return this.#exteriors.get(host)?.level;
  }

  of(host: string): OutsideInfo | undefined {
    const drawn = this.#exteriors.get(host);
    return drawn && { host, vertices: drawn.vertices, triangles: drawn.triangles, corner: drawn.site?.min };
  }

  /** Where every building stands that this page knows of, its block nearby or not. */
  *sites(): Iterable<Site> {
    for (const { site } of this.#exteriors.values()) if (site) yield site;
  }

  list(): OutsideInfo[] {
    return [...this.#exteriors.keys()].map(host => this.of(host)!);
  }
}

declare module '../World' {
  interface Systems {
    outsides: ClientOutsides;
  }
}
