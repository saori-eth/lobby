// THE PICTURES of everybody who wears a sculpted avatar, in one that has layers, of a size that never changes. So all of them are drawn with one material
// (./SculptMaterial), and what they take up on the graphics card has a limit, however many come by. What somebody has on it is twice there: the colour
// and the light on one layer, and on the next the way it leans, how rough it is and how much metal.
//
// Whoever is close has a layer of their own, others a quarter of one, and those farther off a sixteenth. Each avatar is painted once
// (./SculptPainter), however many wear it: the nearest first, a little in each picture of the world. Whoever comes closer is painted once more, finer,
// and keeps what they have until that is done.
import * as THREE from 'three/webgpu';
import type { Sheet } from './SculptCanvas';
import { looked, pictures } from './SculptMaterial';
import { STILL, type SculptModel } from './SculptModel';
import { SculptPainter } from './SculptPainter';

/** The kinds of places: how many pairs of layers they have, what part of the width of one each takes, and up to how many metres off somebody is to have one. */
const KINDS = [{ pairs: 2, size: 1, metres: 4.5 }, { pairs: 2, size: 0.5, metres: 12 }, { pairs: 1, size: 0.25, metres: Infinity }];
const PAIRS = KINDS.reduce((sum, { pairs }) => sum + pairs, 0);
/** How many can be on it at a time. */
export const ROOM = KINDS.reduce((sum, { pairs, size }) => sum + pairs / size ** 2, 0);
/** Whoever has a place keeps it until another one is so much closer. */
const CLOSER = 0.75;
/** How much is painted in one picture of the world, in thousands of segments of a line for the finest there is. */
const WORK = 8000;
/** How long nobody else is painted once more for having come closer, in milliseconds. */
const CALM = 1200;

interface Place { kind: number; pair: number; x: number; y: number; of?: SculptModel; /** It is being painted for somebody. */ taken?: boolean }
/** What there is to paint. Without a model it is the colours alone of somebody who has none yet. */
interface Job { sheet?: Sheet; model?: SculptModel; place?: Place; begun?: boolean; done?(still?: Uint8Array): void }

export class SculptPictures {
  /** How many pixels wide a layer is. */
  readonly wide: number;
  readonly #places = KINDS.flatMap(({ pairs, size }, kind) => Array.from({ length: pairs / size ** 2 }, (_, i): Place => {
    const each = 1 / size, before = KINDS.slice(0, kind).reduce((sum, { pairs }) => sum + pairs, 0), on = i % (each * each);
    return { kind, pair: before + Math.floor(i / (each * each)), x: (on % each) * size, y: Math.floor(on / each) * size };
  }));
  readonly #sheetOf: (model: SculptModel) => Promise<Sheet | undefined>;
  readonly #jobs: Job[] = [];
  #painter?: SculptPainter;
  #near = new Map<SculptModel, number>();
  #calm = 0;
  /** Whether something is read back from the graphics card, which the painter waits for. */
  #reading = false;
  /** How many pictures were painted, for whoever measures. */
  painted = 0;

  /** `sheetOf` has what there is to paint of somebody worked out. */
  constructor(wide: number, sheetOf: (model: SculptModel) => Promise<Sheet | undefined>) {
    this.wide = wide;
    this.#sheetOf = sheetOf;
  }

  /** Whether all of those near are painted as fine as they are to be. */
  get idle(): boolean { return !this.#jobs.length; }

  /** Has the renderer build what it paints with. */
  prepare(renderer: THREE.WebGPURenderer): void {
    if (this.#painter) return;
    this.#painter = new SculptPainter(this.wide, STILL);
    this.#painter.prepare(renderer);
  }

  /** The colours of somebody's picture, `STILL` pixels wide, and nothing if they cannot be had. */
  still(sheet: Sheet): Promise<Uint8Array | undefined> {
    return new Promise((done) => { this.#jobs.push({ sheet, done }); });
  }

  /** Goes on painting. `near` says how many metres off each avatar is that is drawn from its mesh. */
  update(renderer: THREE.WebGPURenderer, near: Map<SculptModel, number>): void {
    this.#near = near;
    if (this.#jobs.length < 2) this.#find();
    if (this.#reading) return;
    this.prepare(renderer);
    const painter = this.#painter!;
    // Somebody who came by comes before all that is only to be finer, unless that has begun.
    const now = this.#jobs.find(({ begun }) => begun) ?? this.#jobs.find(({ sheet, done }) => sheet && done) ?? this.#jobs.find(({ sheet }) => sheet);
    if (!now?.sheet) return;
    if (!now.begun) painter.begin(now.sheet);
    now.begun = true;
    if (now.done) {
      this.#reading = true;
      void painter.colours(renderer).catch(() => undefined).then((still) => {
        this.#reading = false;
        this.#drop(now);
        now.done!(still);
      });
      return;
    }
    if (!painter.step(renderer, WORK)) return;
    this.#copy(renderer, now.place!);
    this.#give(now.place!, now.model!);
    this.#drop(now);
    painter.end();
    this.painted++;
  }

  #drop(job: Job): void { this.#jobs.splice(this.#jobs.indexOf(job), 1); }

  /** `model` is painted at `place`, and leaves the others that it had. */
  #give(place: Place, model: SculptModel): void {
    for (const other of this.#places) if (other.of === model) other.of = undefined;
    place.of = model;
    place.taken = false;
    const { size } = KINDS[place.kind];
    model.spot.set(place.x, place.y, size, place.pair);
  }

  /** A place of that kind for somebody so far off: one that nobody has, or that somebody has who is not around any more, or is farther off by enough. */
  #room(kind: number, metres: number): Place | undefined {
    const away = ({ of, taken }: Place) => (taken ? -1 : of ? this.#near.get(of) ?? 1e6 : 1e7), [most] = this.#places.filter((one) => one.kind === kind).sort((a, b) => away(b) - away(a));
    return away(most) * CLOSER > metres ? most : undefined;
  }

  /** Finds who is to be painted next, the nearest first, and has what there is to paint of them worked out. */
  #find(): void {
    const now = performance.now();
    for (const [model, metres] of [...this.#near].sort(([, a], [, b]) => a - b)) {
      if (this.#jobs.some((job) => job.model === model)) continue;
      const has = this.#places.find(({ of }) => of === model)?.kind ?? KINDS.length, wanted = KINDS.findIndex((kind) => metres < kind.metres * (has === KINDS.indexOf(kind) ? 1.2 : 1));
      if (has <= wanted || (has < KINDS.length && now < this.#calm)) continue;
      let place: Place | undefined;
      for (let kind = wanted; kind < has && !place; kind++) place = this.#room(kind, metres);
      if (!place) continue;
      if (has < KINDS.length) this.#calm = now + CALM;
      // Whoever had it has the colours of their points until they are painted once more.
      place.of?.spot.set(0, 0, 0, -1);
      place.of = undefined;
      place.taken = true;
      const job: Job = { model, place };
      this.#jobs.push(job);
      void this.#sheetOf(model).catch(() => undefined).then((sheet) => {
        job.sheet = sheet;
        if (sheet) return;
        place.taken = false;
        this.#drop(job);
      });
      return;
    }
  }

  /** Has what was painted be at its place, with all its smaller sizes. */
  #copy(renderer: THREE.WebGPURenderer, { kind, pair, x, y }: Place): void {
    const { sheet } = this.#painter!, { size } = KINDS[kind], first = Math.log2(1 / size), wide = this.wide * size;
    if ((pictures.value.image as { width: number }).width === 1) {
      // What it holds comes from the painter alone, so nothing is sent for it.
      const old = pictures.value, all = looked(new THREE.DataArrayTexture(null, this.wide, this.wide, PAIRS * 2));
      all.generateMipmaps = true;
      all.mipmapsAutoUpdate = false;
      all.source.dataReady = false;
      all.needsUpdate = true;
      pictures.value = all;
      setTimeout(() => old.dispose(), 1000);
    }
    for (const [i, from] of sheet.textures.entries()) for (let level = 0; wide >> level >= 1; level++) {
      const now = wide >> level;
      renderer.copyTextureToTexture(from, pictures.value, new THREE.Box2(new THREE.Vector2(), new THREE.Vector2(now, now)), new THREE.Vector3((x * this.wide) >> level, (y * this.wide) >> level, pair * 2 + i), first + level, level);
    }
  }

  dispose(): void {
    for (const { done } of this.#jobs.splice(0)) done?.();
    for (const { of } of this.#places) of?.spot.set(0, 0, 0, -1);
    this.#painter?.dispose();
  }
}
