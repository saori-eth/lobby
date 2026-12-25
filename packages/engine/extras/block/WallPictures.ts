// The pictures of the painted walls near by (./WallSheets), on two pictures with layers whose size never changes: a few sheets that are fine, for the walls right beside whoever looks, and many that
// are coarse. So what they take up on the graphics card has a limit, however many blocks there are. They are painted by the one painter that avatars and mounts have (../paint/Painter), a
// little in each picture of the world, and never while one of those waits.
//
// WHERE EACH IS is told by a small table that the shader reads (./BuildingMaterial): so nothing of a building is written again when its walls have been painted.
import * as THREE from 'three/webgpu';
import { renderGroup, texture, uniform } from 'three/tsl';
import type { Painter } from '../paint/Painter';
import type { Sheet } from '../paint/Canvas';
import { SHEETS, type WallSheet } from './WallSheets';
import type { FromWalls, ToWalls } from './wallWorker';

/** From how far painted walls begin to be there, and up to where they are whole, in metres. */
export const SEEN = 170, WHOLE = 0.72;
/** How wide the sheets are in pixels, and how many there are: a phone has 62 MB of them, and a computer 129. Each takes two layers. */
const KINDS = { light: [[512, 10], [256, 48]], full: [[512, 28], [256, 72]] } as const;
/** Within so many metres of a block its sheets are fine, and another block takes their place once it is so much closer. */
const FINE = 26, CLOSER = 0.8;
/** How much is painted in one picture of the world (../paint/Pictures), on a computer and on a phone. */
const WORK = { full: 9000, light: 7000 };
/** So many sheets are told of in a row of the table, each in two places. */
export const TOLD = 128;
const ROW = TOLD * 2;

const looked = <Of extends THREE.Texture>(one: Of): Of => Object.assign(one, { colorSpace: THREE.NoColorSpace, wrapS: THREE.RepeatWrapping, wrapT: THREE.RepeatWrapping, magFilter: THREE.LinearFilter, minFilter: THREE.LinearMipmapLinearFilter, anisotropy: 4 });
/** One for each kind of sheet. Until there are any there is next to nothing to them. */
export const sheets = [0, 1].map(() => texture(looked(Object.assign(new THREE.DataArrayTexture(new Uint8Array(4), 1, 1, 1), { generateMipmaps: true, needsUpdate: true }))));
const table = new THREE.DataTexture(new Float32Array(ROW * 4), ROW, 1, THREE.RGBAFormat, THREE.FloatType);
table.needsUpdate = true;
/** Of each sheet of each block: its layer, with 1000 more if it is a coarse one, and -1 if it is not there; how wide and how high it is in metres, below 0 if it goes over a side once and if it has windows; and since when it is there. Then where the middle of its block is. */
export const told = texture(table), clock = uniform(0).setGroup(renderGroup);
/** How much of what is painted is seen: 0 has all walls be plain. */
export const seen = uniform(1).setGroup(renderGroup);

/** A block with painted walls: where its middle is, the number of its first sheet, and how far off it is. */
export interface Walled { id: string; first: number; sheets: readonly WallSheet[]; x: number; z: number; away: number }
interface One { block: Known; n: number; of: WallSheet; slot?: Slot; wanted: number; away: number }
interface Known extends Walled { ones: One[] }
interface Slot { kind: 0 | 1; layer: number; one?: One }

export class WallPictures {
  readonly #how: 'full' | 'light';
  readonly #known = new Map<string, Known>();
  readonly #slots: Slot[] = [];
  #worker?: Worker;
  #job?: { one: One; kind: 0 | 1; number: number; sheet?: Sheet; begun: boolean };
  #asked = 0;
  #dirty = false;
  /** Whether walls are painted at all. */
  on = true;
  /** How many were painted, how many are there now and how many of them are fine, and how long the worker took. */
  readonly stats = { painted: 0, there: 0, fine: 0, ms: 0 };

  constructor(light: boolean) {
    this.#how = light ? 'light' : 'full';
    for (const [kind, [, many]] of KINDS[this.#how].entries()) for (let i = 0; i < many; i++) this.#slots.push({ kind: kind as 0 | 1, layer: i * 2 });
  }

  /** How many MB they take up on the graphics card. */
  get megabytes(): number { return KINDS[this.#how].reduce((sum, [wide, many]) => sum + (wide * wide * 4 * 2 * many * 4) / 3, 0) / 2 ** 20; }
  /** Whether one is being painted, which has to be done before anything else is begun. */
  get busy(): boolean { return !!this.#job?.begun; }
  /** Whether all that are to be there are. */
  get idle(): boolean { return !this.on || (!this.#job && !this.#next()); }

  /** Has room in the table for so many sheets. */
  #hold(count: number): void {
    const rows = 2 ** Math.ceil(Math.log2(count / TOLD)), old = told.value as THREE.DataTexture;
    if (rows <= old.image.height) return;
    const numbers = new Float32Array(rows * ROW * 4).fill(-1);
    numbers.set(old.image.data as Float32Array);
    const next = new THREE.DataTexture(numbers, ROW, rows, THREE.RGBAFormat, THREE.FloatType);
    next.needsUpdate = true;
    told.value = next;
    setTimeout(() => old.dispose(), 1000);
  }

  /** These are the blocks with painted walls that are near by. A block whose sheets are others than before is painted anew. */
  near(blocks: readonly Walled[]): void {
    const gone = new Set(this.#known.values());
    for (const block of blocks) {
      let known = this.#known.get(block.id);
      if (known && (known.sheets !== block.sheets || known.first !== block.first)) { this.#forget(known); known = undefined; }
      if (!known) {
        const made: Known = known = { ...block, ones: [] };
        made.ones = block.sheets.slice(0, SHEETS).map((of, n) => ({ block: made, n, of, wanted: 1, away: block.away }));
        this.#known.set(block.id, made);
        this.#hold(block.first + SHEETS);
      }
      gone.delete(known);
      known.away = block.away;
      for (const one of known.ones) one.away = block.away;
    }
    for (const known of gone) this.#forget(known);
  }

  #forget(known: Known): void {
    if (this.#known.get(known.id) === known) this.#known.delete(known.id);
    for (const one of known.ones) if (one.slot) { one.slot.one = one.slot = undefined; this.#tell(one); }
    if (this.#job?.one.block === known && !this.#job.begun) this.#job = undefined;
  }

  #ask(sheet: WallSheet): number {
    if (!this.#worker) {
      this.#worker = new Worker(new URL('./wallWorker.ts', import.meta.url), { type: 'module', name: 'walls' });
      this.#worker.onmessage = ({ data }: MessageEvent<FromWalls>) => {
        this.stats.ms += data.ms;
        if (this.#job?.number === data.number) this.#job.sheet = data.sheet;
      };
    }
    this.#worker.postMessage({ number: ++this.#asked, sheet } satisfies ToWalls);
    return this.#asked;
  }

  /** The most urgent that there is room for: whoever has nothing yet, the nearest first, and then whoever is to be finer. */
  #next(): { one: One; kind: 0 | 1 } | undefined {
    const bare: One[] = [], coarse: One[] = [];
    for (const { ones, away } of this.#known.values()) if (away < SEEN) for (const one of ones) { if (!one.slot) bare.push(one); else if (one.slot.kind && away < FINE) coarse.push(one); }
    for (const [list, kind] of [[bare, 1], [coarse, 0]] as const) {
      list.sort((a, b) => a.away - b.away || a.n - b.n);
      if (list.length && this.#room(kind, list[0].away)) return { one: list[0], kind };
    }
    return undefined;
  }
  #room(kind: 0 | 1, away: number): Slot | undefined {
    let most: Slot | undefined;
    const far = ({ one }: Slot) => (one ? (one.block.away < SEEN ? one.away : 1e5) : 1e6);
    for (const slot of this.#slots) if (slot.kind === kind && !(most && far(most) >= far(slot))) most = slot;
    return most && far(most) * CLOSER > away ? most : undefined;
  }

  /** Goes on with the painting, if the painter has nobody else. */
  update(renderer: THREE.WebGPURenderer, painter: Painter): void {
    clock.value = performance.now() / 1000;
    seen.value = this.on ? 1 : 0;
    if (this.on && !this.#job) {
      const next = this.#next();
      if (next) this.#job = { ...next, number: this.#ask(next.one.of), begun: false };
    }
    const job = this.#job;
    if (job?.sheet) {
      const { one, kind, sheet } = job, [wide] = KINDS[this.#how][kind], painted = wide * 2;
      if (!job.begun) painter.begin(sheet, painted);
      job.begun = true;
      if (painter.step(renderer, WORK[this.#how])) {
        painter.end();
        this.#job = undefined;
        this.stats.painted++;
        const slot = this.#room(kind, one.away);
        if (slot && this.#known.get(one.block.id) === one.block) {
          if (slot.one) this.#leave(renderer, slot);
          this.#take(renderer, painter.sheet, painted, slot);
          const had = one.slot;
          if (had) had.one = undefined;
          one.slot = slot;
          slot.one = one;
          this.#tell(one, slot, !!had);
        }
      }
    }
    if (!this.#dirty) return;
    this.#dirty = false;
    told.value.needsUpdate = true;
    this.stats.there = this.#slots.filter(({ one }) => one).length;
    this.stats.fine = this.#slots.filter(({ one, kind }) => one && !kind).length;
  }

  dispose(): void {
    this.#worker?.terminate();
    this.#worker = this.#job = undefined;
    this.on = false;
  }

  /** Whoever loses a fine picture keeps the smaller sizes of it on a coarse one, if there is any for them. */
  #leave(renderer: THREE.WebGPURenderer, slot: Slot): void {
    const one = slot.one!, to = slot.kind === 0 && one.block.away < SEEN ? this.#room(1, one.away) : undefined;
    slot.one = one.slot = undefined;
    if (!to) return this.#tell(one);
    if (to.one) { to.one.slot = undefined; this.#tell(to.one); }
    const [wide] = KINDS[this.#how][1];
    for (const i of [0, 1]) for (let level = 0; wide >> level >= 1; level++) {
      const now = wide >> level;
      renderer.copyTextureToTexture(sheets[0].value, sheets[1].value, new THREE.Box3(new THREE.Vector3(0, 0, slot.layer + i), new THREE.Vector3(now, now, slot.layer + i + 1)), new THREE.Vector3(0, 0, to.layer + i), 1 + level, level);
    }
    to.one = one;
    one.slot = to;
    this.#tell(one, to, true);
  }

  /** Whoever had a picture already is not seen to get it. */
  #tell({ block, n, of }: One, slot?: Slot, had = false): void {
    const numbers = (told.value as THREE.DataTexture).image.data as Float32Array, at = (block.first + n) * 8;
    if (!slot) numbers[at] = -1;
    else numbers.set([slot.layer + slot.kind * 1000, (of.wide / 100) * (of.once ? -1 : 1), (of.high / 100) * (of.windows ? -1 : 1), had ? -100 : clock.value, block.x, block.z], at);
    this.#dirty = true;
  }

  /** Has what was painted be on a layer, with all its smaller sizes. */
  #take(renderer: THREE.WebGPURenderer, sheet: THREE.RenderTarget, painted: number, { kind, layer }: Slot): void {
    const [wide, many] = KINDS[this.#how][kind], node = sheets[kind];
    if ((node.value.image as { width: number }).width === 1) {
      const old = node.value, all = looked(new THREE.DataArrayTexture(null, wide, wide, many * 2));
      all.generateMipmaps = true;
      all.mipmapsAutoUpdate = false;
      all.source.dataReady = false;
      all.needsUpdate = true;
      node.value = all;
      setTimeout(() => old.dispose(), 1000);
    }
    const first = Math.log2(painted / wide);
    for (const [i, from] of sheet.textures.entries()) for (let level = 0; wide >> level >= 1; level++) {
      const now = wide >> level;
      renderer.copyTextureToTexture(from, node.value, new THREE.Box3(new THREE.Vector3(0, 0, 0), new THREE.Vector3(now, now, 1)), new THREE.Vector3(0, 0, layer + i), first + level, level);
    }
  }
}
