// Has all sculpted avatars and all mounts painted that are around (../extras/paint): with one painter, on one picture that has room for the nearest of both,
// a little of it in each picture of the world. Who is around is said by those who draw them (./ClientSculpts, ./ClientMounts), every time anew.
// The painted walls of the blocks near by (../extras/block/WallPictures, ./ClientBuildings) have pictures of their own, which the same painter paints once everybody has theirs.
import { System } from './System';
import { WallPictures } from '../extras/block/WallPictures';
import { Pictures, type Sitter } from '../extras/paint/Pictures';
import { Press } from '../extras/paint/Press';

export class ClientPaint extends System {
  #pictures!: Pictures;
  #ready = false;
  walls!: WallPictures;
  /** Whether this is a phone, or can do no more than one. */
  light = false;

  /** How many were painted, and whether there is nothing to be painted now. */
  get painted(): number { return this.#pictures.painted; }
  get idle(): boolean { return this.#pictures.idle; }

  init(): void {
    this.light = matchMedia('(pointer: coarse)').matches || this.world.graphics.backend !== 'webgpu';
    this.#pictures = new Pictures(this.light);
    this.walls = new WallPictures(this.light);
  }

  /** The renderer takes some tenths of a second to build what it paints with, so that is done before anybody comes by. Nothing is painted before it is known how it is kept. */
  start(): void {
    const { renderer } = this.world.graphics;
    this.#pictures.prepare(renderer);
    void Press.prepare(renderer).then(() => { this.#ready = true; });
  }

  /** Somebody is to be seen in the next picture, so many metres off. */
  near(sitter: Sitter, metres: number): void { this.#pictures.near(sitter, metres); }
  /** The colours of somebody's picture, `wide` pixels wide, or nothing if they cannot be painted. */
  colours(sitter: Sitter, wide: number): Promise<Uint8Array | undefined> { return this.#pictures.colours(sitter, wide); }
  /** Whether this one cannot be painted, and stays in its plain colours. */
  failed(sitter: Sitter): boolean { return this.#pictures.failed(sitter); }

  /** Everybody has said by now who is around, and nothing is drawn yet. */
  postLateUpdate(): void {
    const { renderer } = this.world.graphics;
    if (!this.#ready) return;
    // The painter ends what it has begun before it goes on to another.
    if (!this.walls.busy) this.#pictures.update(renderer);
    // Nobody sees a wall from the inside of a block, but through a window.
    if (this.walls.busy || (this.#pictures.idle && (!this.world.interiors?.drawn || this.world.windows?.awake))) this.walls.update(renderer, this.#pictures.painter(renderer));
  }

  destroy(): void {
    this.#pictures?.dispose();
    this.walls?.dispose();
  }
}

declare module '../World' {
  interface Systems {
    paint: ClientPaint;
  }
}
