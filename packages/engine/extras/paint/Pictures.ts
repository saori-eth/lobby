// Has everybody's pictures painted (./Painter) who wears a sculpted avatar or rides a mount, once for each however many have the same, and settles who gets
// how fine a place on the one that they are all on (./Pool). A little is painted in each picture of the world, never more than `WORK`, whoever comes by.
//
// WHO IS FIRST: a mount that has no picture yet, for its rider is not seen before it has (../avatar/MountRiders). Then the avatars that nobody can put on
// yet, since their colours are asked for, then whoever has lost their place, and only once all of those are through, the nearest who is to be finer.
// Whoever is painted once more keeps what they have until that is done. Everybody has one place, and whoever loses it to somebody closer moves to a smaller
// one with the smaller sizes of what they have, for which nothing is painted.
import type * as THREE from 'three/webgpu';
import { FINEST, type Sheet } from './Canvas';
import { Painter } from './Painter';
import { LEAST, Pool, type Place, type Spot } from './Pool';

/** Somebody who is painted. */
export interface Sitter {
  readonly kind: 'mount' | 'avatar';
  /** What there is to paint. */
  sheet(): Promise<Sheet>;
  /** Has it be drawn with what is painted at a spot from now on, or without any. */
  wear(spot?: Spot): void;
}

/** How many pixels wide somebody's pictures are to be, and up to how many metres off. Beyond that the least will do. */
const FINE = {
  full: { mount: [[512, 14], [256, 30]], avatar: [[1024, 4.5], [512, 12], [256, Infinity]] },
  light: { mount: [[512, 14], [256, 30]], avatar: [[512, 4.5], [256, 12]] },
} as const;
/** As fine as they are painted at first where many come at once. */
const FIRST = 256;
/** Whoever has a place keeps it a little farther off, and until another one is so much closer. */
const LONGER = 1.2, CLOSER = 0.75;
/** How long nobody else takes a place from another, in milliseconds. */
const CALM = 1200;
/**
 * How much is painted in one picture of the world, in thousands of segments of a line for each pixel, on a computer and on a phone. All of a tile is counted, but only what somebody has on it is
 * painted, and that is little of an avatar: so for as many of these an avatar takes the graphics card a third as long as a mount does.
 */
const WORK = { full: { mount: 14000, avatar: 36000 }, light: { mount: 11000, avatar: 28000 } } as const;
/** What there is to paint is on its way for so many at a time, of each rank: where many come at once, nobody waits for the one before to be painted, and nobody for those who are less urgent. */
const AHEAD = 4;

/** What there is to paint: for a place, or to somebody who wants the colours alone. */
interface Job { sitter: Sitter; /** How wide it is kept, and how wide it is painted. */ kept: number; wide: number; rank: number; sheet?: Sheet; begun?: boolean; take?(colours?: Uint8Array): void }

export class Pictures {
  readonly #how: 'full' | 'light';
  readonly #pool: Pool;
  #painter?: Painter;
  readonly #jobs: Job[] = [];
  /** How many metres off each of them is, as of now. */
  readonly #near = new Map<Sitter, number>();
  readonly #failed = new WeakSet<Sitter>();
  /** Until when nobody takes a place from another. */
  #calm = 0;
  /** How many were painted, for whoever measures. */
  painted = 0;

  /** `light` is for a phone, and for whoever has no more than one. */
  constructor(light: boolean) {
    this.#how = light ? 'light' : 'full';
    this.#pool = new Pool(light);
  }

  /** Whether all that there is room for are painted as fine as they are to be. */
  get idle(): boolean { return !this.#jobs.length; }
  /** What was painted last. */
  get sheet(): THREE.RenderTarget | undefined { return this.#painter?.sheet; }

  /** The painter, for whoever has something else painted while there is nothing to do here. */
  painter(renderer: THREE.WebGPURenderer): Painter { this.prepare(renderer); return this.#painter!; }

  /** Whether this one cannot be painted. */
  failed(sitter: Sitter): boolean { return this.#failed.has(sitter); }

  /** Has the renderer build what it paints with, before there is anything to paint. */
  prepare(renderer: THREE.WebGPURenderer): void {
    if (this.#painter) return;
    this.#painter = new Painter();
    this.#painter.prepare(renderer);
  }

  /** Somebody is to be seen in the next picture, so many metres off. This is said once more for each picture of the world. */
  near(sitter: Sitter, metres: number): void { this.#near.set(sitter, Math.min(metres, this.#near.get(sitter) ?? Infinity)); }

  /** The colours of somebody's picture, `wide` pixels wide, for whoever draws them without the graphics card. There are none if they cannot be painted. */
  colours(sitter: Sitter, wide: number): Promise<Uint8Array | undefined> {
    return new Promise((take) => this.#bring({ sitter, kept: LEAST, wide, rank: 1, take }));
  }

  /** Goes on with the painting. */
  update(renderer: THREE.WebGPURenderer): void {
    while (this.#find()) { /* One more. */ }
    const now = this.#jobs.reduce<Job | undefined>((a, b) => (!b.sheet || a?.begun || (a && !b.begun && a.rank <= b.rank) ? a : b), undefined);
    if (now) this.#paint(renderer, now);
    this.#near.clear();
  }

  #paint(renderer: THREE.WebGPURenderer, job: Job): void {
    this.prepare(renderer);
    const painter = this.#painter!, { sitter, kept, wide, take } = job;
    if (!job.begun) painter.begin(job.sheet!, wide);
    job.begun = true;
    if (!painter.step(renderer, WORK[this.#how][sitter.kind])) return;
    painter.end();
    this.#drop(job);
    this.painted++;
    // It goes to as fine a place as there is for it now.
    const has = this.#has(sitter), to = this.#fits(sitter, kept);
    const place = to > (has?.wide ?? 0) ? this.#room(to, this.#away(sitter)) : undefined;
    if (place) {
      if (has) has.of = undefined;
      this.#clear(renderer, place);
      this.#pool.take(renderer, painter.sheet, wide, place);
      place.of = sitter;
      sitter.wear(place);
    }
    if (take) void painter.colours(renderer, wide).then(take, () => take());
  }

  /** Has whoever is at a place move to the finest of the smaller ones that there is for them, or wear nothing. */
  #clear(renderer: THREE.WebGPURenderer, place: Place): void {
    const { of } = place;
    if (!of) return;
    let to: Place | undefined;
    for (let wide = place.wide / 2; wide >= LEAST && !to && this.#near.has(of); wide /= 2) to = this.#room(wide, this.#away(of));
    if (to) {
      this.#clear(renderer, to);
      this.#pool.move(renderer, place, to);
      to.of = of;
    }
    place.of = undefined;
    of.wear(to);
  }

  #has(sitter: Sitter): Place | undefined { return this.#pool.places.find(({ of }) => of === sitter); }
  /** How many metres off somebody is, and a lot if they are not around: they may be in a moment. */
  #away(sitter: Sitter): number { return this.#near.get(sitter) ?? 1e6; }

  /** A place so wide for somebody so far off: one that nobody has, or that somebody has who is not around any more, or is farther off by enough. */
  #room(wide: number, metres: number): Place | undefined {
    const away = ({ of }: Place) => (of ? this.#near.get(of) ?? 1e7 : 1e8);
    let most: Place | undefined;
    for (const place of this.#pool.places) if (place.wide === wide && !(most && away(most) >= away(place))) most = place;
    return most && away(most) * CLOSER > metres ? most : undefined;
  }

  /** How wide a place there is for somebody so far off who is to have one of this width. */
  #fits(sitter: Sitter, wide: number): number {
    const has = this.#has(sitter)?.wide ?? 0;
    for (; wide > Math.max(has, LEAST); wide /= 2) if (this.#room(wide, this.#away(sitter))) break;
    return Math.max(wide, LEAST);
  }

  #full(rank: number): boolean { return this.#jobs.filter((job) => job.rank === rank).length >= AHEAD; }

  /** Finds who is to be painted next. Says whether there is anybody. */
  #find(): boolean {
    const all = [...this.#near].filter(([sitter]) => !this.#failed.has(sitter) && !this.#jobs.some((job) => job.sitter === sitter)).sort(([, a], [, b]) => a - b), bare = all.filter(([sitter]) => !this.#has(sitter));
    const first = bare.find(([{ kind }]) => kind === 'mount') ?? bare[0], waits = bare.length + this.#jobs.filter(({ rank }) => rank < 3).length;
    if (first) {
      const [sitter, metres] = first, rank = sitter.kind === 'mount' ? 0 : 2;
      if (this.#full(rank)) return false;
      const kept = this.#fits(sitter, Math.min(this.#wanted(sitter, metres, 0), waits > 2 ? FIRST : FINEST));
      if (!this.#room(kept, metres)) return false;
      this.#bring({ sitter, kept, wide: painted(kept), rank });
      return true;
    }
    if (waits || this.#full(3)) return false;
    const now = performance.now();
    for (const [sitter, metres] of all) {
      const has = this.#has(sitter)!.wide, kept = this.#fits(sitter, this.#wanted(sitter, metres, has));
      if (kept <= has) continue;
      const { of } = this.#room(kept, metres)!;
      if (of && this.#near.has(of)) {
        if (now < this.#calm) continue;
        this.#calm = now + CALM;
      }
      this.#bring({ sitter, kept, wide: painted(kept), rank: 3 });
      return true;
    }
    return false;
  }

  /** How wide somebody's pictures are to be who is so far off and has some this wide. */
  #wanted({ kind }: Sitter, metres: number, has: number): number {
    return FINE[this.#how][kind].find(([wide, far]) => metres < far * (has === wide ? LONGER : 1))?.[0] ?? LEAST;
  }

  /** Has what is to be painted come. */
  #bring(job: Job): void {
    this.#jobs.push(job);
    void job.sitter.sheet().then((sheet) => { job.sheet = sheet; }, () => {
      this.#failed.add(job.sitter);
      this.#drop(job);
      job.take?.();
    });
  }
  #drop(job: Job): void {
    const i = this.#jobs.indexOf(job);
    if (i >= 0) this.#jobs.splice(i, 1);
  }

  dispose(): void {
    for (const { take } of this.#jobs.splice(0)) take?.();
    for (const { of } of this.#pool.places) of?.wear();
    this.#painter?.dispose();
  }
}

/** Everybody is painted twice as fine as they are kept, up to the finest that there is. */
const painted = (wide: number): number => Math.min(FINEST, wide * 2);
