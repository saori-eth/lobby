// The pictures of the painted walls near by (./WallSheets), on two pictures with layers whose size never changes: a few sheets that are fine, for the walls right beside whoever looks, and many that
// are coarse. So what they take up on the graphics card has a limit, however many blocks there are. They are painted by the one painter that avatars and mounts have (../paint/Painter), a
// little in each picture of the world, and never while one of those waits.
//
// WHERE EACH IS is told by a small table that the shader reads (./BuildingMaterial): so nothing of a building is written again when its walls have been painted.
import * as THREE from 'three/webgpu';
import { renderGroup, texture, uniform } from 'three/tsl';
import type { Painter } from '../paint/Painter';
import type { Sheet } from '../paint/Canvas';
import { Layers } from '../paint/Layers';
import { Press, type Part } from '../paint/Press';
import { SHEETS, type WallSheet } from './WallSheets';
import type { FromWalls, ToWalls } from './wallWorker';

/** From how far painted walls begin to be there, and up to where they are whole, in metres. */
export const SEEN = 170, WHOLE = 0.72;
/** That distance as it is now: nearer where a person has the detail of blocks end nearer (../../systems/ClientBuildings), and never farther off, since there is only so much room for sheets. */
export const sees = uniform(SEEN).setGroup(renderGroup);
/**
 * How wide the sheets are in pixels, and how many there are. Each takes two layers, of which WebGPU has 256 at the most. A phone has 29 MB of them, and a computer 40. Where the graphics card
 * cannot press them (../paint/Press) there are fewer, which take up 59 and 123 MB.
 */
const KINDS = { light: { pressed: [[512, 16], [256, 112]], plain: [[512, 10], [256, 48]] }, full: { pressed: [[512, 28], [256, 128]], plain: [[512, 28], [256, 72]] } } as const;
/** Within so many metres of a block its sheets are fine, and another block takes their place once it is so much closer. */
const FINE = 26, CLOSER = 0.8;
/** How much is painted in one picture of the world, on a computer and on a phone. Nothing of a wall is in the shade of anything, so its pixels cost less than is counted for them. */
const WORK = { full: 14000, light: 11000 };
/** The worker gets so many ahead, so that nothing waits for it. */
const AHEAD = 3;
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
interface Job { one: One; kind: 0 | 1; number: number; sheet?: Sheet; begun: boolean }

export class WallPictures {
  readonly #how: 'full' | 'light';
  readonly #known = new Map<string, Known>();
  /** How many sheets there are of each kind, once it is known what the graphics card can do, and where they are kept. */
  #kinds?: readonly (readonly [wide: number, many: number])[];
  #layers: Layers[] = [];
  #slots: Slot[] = [];
  #pressed = false;
  #worker?: Worker;
  /** What is being painted, and what comes after it. */
  #jobs: Job[] = [];
  #asked = 0;
  #dirty = false;
  /** Whether walls are painted at all. */
  on = true;
  /** How many were painted, how many are there now and how many of them are fine, and how long the worker took. */
  readonly stats = { painted: 0, there: 0, fine: 0, ms: 0 };

  constructor(light: boolean) {
    this.#how = light ? 'light' : 'full';
  }

  #open(renderer: THREE.WebGPURenderer): void {
    if (this.#kinds) return;
    this.#pressed = !!Press.of(renderer);
    this.#kinds = KINDS[this.#how][this.#pressed ? 'pressed' : 'plain'];
    this.#layers = this.#kinds.map(([wide, many], kind) => new Layers(sheets[kind], wide, many * 2));
    this.#slots = this.#kinds.flatMap(([, many], kind) => Array.from({ length: many }, (_, i): Slot => ({ kind: kind as 0 | 1, layer: i * 2 })));
  }

  /** How many MB they take up on the graphics card. */
  get megabytes(): number { return (this.#kinds ?? []).reduce((sum, [wide, many]) => sum + Layers.megabytes(wide, many * 2, this.#pressed), 0); }
  /** Whether one is being painted, which has to be done before anything else is begun. */
  get busy(): boolean { return !!this.#jobs[0]?.begun; }
  /** Whether all that are to be there are. */
  get idle(): boolean { return !this.on || (!!this.#kinds && !this.#jobs.length && !this.#next()); }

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
    this.#jobs = this.#jobs.filter(({ one, begun }) => begun || one.block !== known);
  }

  #ask(sheet: WallSheet): number {
    if (!this.#worker) {
      this.#worker = new Worker(new URL('./wallWorker.ts', import.meta.url), { type: 'module', name: 'walls' });
      this.#worker.onmessage = ({ data }: MessageEvent<FromWalls>) => {
        this.stats.ms += data.ms;
        const job = this.#jobs.find(({ number }) => number === data.number);
        if (job) job.sheet = data.sheet;
      };
    }
    this.#worker.postMessage({ number: ++this.#asked, sheet } satisfies ToWalls);
    return this.#asked;
  }

  /** The most urgent that there is room for: whoever has nothing yet, the nearest first, and then whoever is to be finer. */
  #next(): { one: One; kind: 0 | 1 } | undefined {
    const bare: One[] = [], coarse: One[] = [];
    for (const { ones, away } of this.#known.values()) if (away < SEEN) for (const one of ones) { if (this.#jobs.some((job) => job.one === one)) continue; if (!one.slot) bare.push(one); else if (one.slot.kind && away < FINE) coarse.push(one); }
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
    this.#open(renderer);
    clock.value = performance.now() / 1000;
    seen.value = this.on ? 1 : 0;
    for (let next; this.on && this.#jobs.length < AHEAD && (next = this.#next()); ) this.#jobs.push({ ...next, number: this.#ask(next.one.of), begun: false });
    const [job] = this.#jobs;
    if (job?.sheet) {
      const { one, kind, sheet } = job, [wide] = this.#kinds![kind], painted = wide * 2;
      if (!job.begun) painter.begin(sheet, painted);
      job.begun = true;
      if (painter.step(renderer, WORK[this.#how])) {
        painter.end();
        this.#jobs.shift();
        this.stats.painted++;
        const slot = this.#room(kind, one.away);
        if (slot && this.#known.get(one.block.id) === one.block) {
          if (slot.one) this.#leave(renderer, slot);
          this.#layers[kind].take(renderer, painter.sheet, painted, this.#part(slot));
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
    this.#worker = undefined;
    this.#jobs = [];
    this.on = false;
  }

  /** Whoever loses a fine picture keeps the smaller sizes of it on a coarse one, if there is any for them. */
  #leave(renderer: THREE.WebGPURenderer, slot: Slot): void {
    const one = slot.one!, to = slot.kind === 0 && one.block.away < SEEN ? this.#room(1, one.away) : undefined;
    slot.one = one.slot = undefined;
    if (!to) return this.#tell(one);
    if (to.one) { to.one.slot = undefined; this.#tell(to.one); }
    this.#layers[0].move(renderer, this.#part(slot), this.#layers[1], this.#part(to));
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

  #part({ kind, layer }: Slot): Part { return { layer, x: 0, y: 0, wide: this.#kinds![kind][0] }; }
}
