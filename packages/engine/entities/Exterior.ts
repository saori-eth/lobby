import * as T from 'three/webgpu';
import { Entity } from './Entity';
import type { BlockInfo } from './Block';
import type { Shape } from '../extras/block/ExteriorShapes';
import { BULK, bulkOf } from '../extras/block/buildingParts';
import type { Coverage, StageHandle } from '../extras/block/ClientStageGeometry';
import type { PlacedMesh } from '../sandbox/wire';

export type Site = Pick<BlockInfo, 'min' | 'size'>;
type Level = 0 | 1 | 2;

export const CLOSE_DETAIL_M = 50;
export const KEEP_DETAIL_M = 54;

interface Layer extends Coverage {
  shapes?: Shape[];
  handles: StageHandle[];
}

function layer(): Layer {
  return { start: 0, end: 0, handles: [] };
}

/** One visible building. Its preview alone is enough to stand in the world.
 * Local instance numbers are stable within a representation, independent of GPU slots. */
export class Exterior extends Entity {
  readonly bounds = new T.Box3();
  readonly center = new T.Vector3();
  readonly #origin = new T.Vector3();
  readonly #layers = [layer(), layer(), layer()];
  #level?: Level;
  #site?: Site;
  #edges = [0, 0, 0, 1];
  #covered = false;
  #bulk?: readonly Shape[];
  #most?: { of: Shape[]; bulk: Shape[] };
  previewSite?: Site;
  owner?: string;
  retained = false;
  description?: PlacedMesh;
  bytes = 0;
  vertices = 0;
  triangles = 0;

  get site() { return this.#site; }
  /** What is drawn of it, 2 being all of it, either here or by ../systems/ClientBuildings. */
  get level() { return this.#covered ? 2 : this.#level; }
  inCloseRange(distance: number): boolean {
    return distance <= (this.#level === 2 ? KEEP_DETAIL_M : CLOSE_DETAIL_M);
  }

  get hasFull() { return !!(this.#layers[2].shapes?.length); }

  place(site: Site): void {
    this.#site = { min: site.min, size: site.size };
    const { min, size } = site;
    this.bounds.min.set(min.x, 0, min.z);
    this.bounds.max.set(min.x + size.x, size.y, min.z + size.z);
    this.bounds.getCenter(this.center);
    this.#origin.set(this.center.x, 0, this.center.z);
    for (const layer of this.#layers) {
      for (const handle of layer.handles) handle.move(this.#origin, this.bounds);
    }
    this.world.light?.touch(this);
  }

  /** The solids that a level is lit by, if it is there: of all of it no more than the light takes. */
  drawing(level: Level): readonly Shape[] | undefined {
    const { shapes } = this.#layers[level];
    if (level < 2) return shapes;
    if (this.#bulk) return this.#bulk;
    if (shapes && this.#most?.of !== shapes) this.#most = { of: shapes, bulk: bulkOf(shapes, BULK) };
    return shapes && this.#most!.bulk;
  }

  /** Whether ../systems/ClientBuildings draws it, so that nothing of it is drawn from here, and the solids that it is lit by then if somebody is near. Gives back whether that is new. */
  cover(covered: boolean, bulk?: readonly Shape[]): boolean {
    if (bulk !== this.#bulk) {
      this.#bulk = bulk;
      this.world.light?.touch(this);
    }
    if (covered) this.hide();
    if (covered === this.#covered) return false;
    this.#covered = covered;
    return true;
  }

  shapes(level: Level, shapes: Shape[]): void {
    this.clear(level);
    const layer = this.#layers[level];
    layer.shapes = shapes;
    this.world.light?.touch(this);
  }

  /** Unused levels cost only their descriptions. Both levels are in the
   * octree during a fade. Release the outgoing handles as soon as it ends. */
  #sync(index: number, layer: Layer): void {
    if (!layer.shapes) return;
    if (layer.start === layer.end) {
      for (const handle of layer.handles) handle.remove();
      layer.handles.length = 0;
    } else if (!layer.handles.length) {
      const stage = this.world.stage.geometry;
      for (const [instance, shape] of layer.shapes.entries()) {
        layer.handles.push(stage.instance(this.id, instance, shape, this.#origin, this.bounds, index === 2, layer));
      }
    }
  }

  clear(level: Level): void {
    const layer = this.#layers[level];
    for (const handle of layer.handles) handle.remove();
    layer.handles.length = 0;
    layer.shapes = undefined;
    if (layer.start !== layer.end) this.#level = undefined;
    this.world.light?.touch(this);
    if (level !== 2) return;
    this.#most = undefined;
    this.description = undefined;
    this.vertices = this.triangles = this.bytes = 0;
    this.retained = false;
  }

  #available(index: number) {
    // ../systems/ClientBuildings draws all of it in a moment, and the preview will do until then.
    return index === 2 ? this.hasFull && !this.world.buildings?.works : !!this.#layers[index].shapes?.length;
  }

  /** Fall back to a present representation. Hysteresis stops swaying at a
   * threshold from constantly restarting the 190 ms coverage transition. */
  choose(pixels: number, delta: number, auto: boolean, distance = Infinity): boolean {
    const previous = this.#level;
    const full = previous === 2 ? 220 : 255;
    const medium = previous !== undefined && previous >= 1 ? 69 : 82;
    let next: Level = !auto || pixels >= full ? 2 : pixels >= medium ? 1 : 0;
    if (this.description && this.inCloseRange(distance)) next = 2;
    while (next > 0 && !this.#available(next)) next--;
    while (next < 2 && !this.#available(next)) next++;
    this.#level = next;
    let changed = previous !== next;
    const step = previous === undefined ? 1 : delta / .19;
    for (let i = 1; i <= 2; i++) {
      const difference = Number(next < i) - this.#edges[i];
      if (difference) {
        changed = true;
        this.#edges[i] += T.MathUtils.clamp(difference, -step, step);
      }
    }
    for (let i = 0; i < 3; i++) {
      this.#layers[i].start = this.#edges[i];
      this.#layers[i].end = this.#edges[i+1];
      this.#sync(i, this.#layers[i]);
    }
    return changed;
  }

  /** Keep prefetched descriptions without allocating instances beyond the horizon. */
  hide(): boolean {
    if (this.#level === undefined && this.#layers.every(layer => !layer.handles.length)) return false;
    this.#level = undefined;
    this.#layers.forEach((layer, index) => {
      layer.start = layer.end = 0;
      this.#sync(index, layer);
    });
    return true;
  }

  destroy(): void {
    this.clear(0);
    this.clear(1);
    this.clear(2);
  }
}
