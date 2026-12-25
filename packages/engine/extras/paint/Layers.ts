// A picture with layers that what is painted is put into (./Painter), for whoever keeps some of that: the pictures of people and mounts (./Pool) and those of
// walls (../block/WallPictures). It is pressed there if the graphics card can do that (./Press), and lies there as it was painted if not. Each has two layers, one after the other: the
// colour and its light, and the way it leans with how rough it is and how much metal.
import * as THREE from 'three/webgpu';
import type { texture } from 'three/tsl';
import { Press, type Part } from './Press';

export class Layers {
  readonly #node: ReturnType<typeof texture>;
  readonly #wide: number;
  readonly #count: number;
  readonly #least: number;

  /**
   * `node` is what the materials look up. It has next to nothing in it until the first is put here, and says how all of it is looked up. The picture is `wide` pixels wide, has `count` layers, and
   * `least` is how wide its smallest part is.
   */
  constructor(node: ReturnType<typeof texture>, wide: number, count: number, least = wide) {
    this.#node = node;
    this.#wide = wide;
    this.#count = count;
    this.#least = least;
  }

  /** What it takes up on the graphics card, in MB. */
  static megabytes(wide: number, count: number, pressed: boolean): number { return (wide * wide * (pressed ? 1 : 4) * count * 4) / 3 / 2 ** 20; }

  /** Has what was painted `painted` pixels wide be at a part, with all its smaller sizes. */
  take(renderer: THREE.WebGPURenderer, sheet: THREE.RenderTarget, painted: number, part: Part): void {
    const press = Press.of(renderer);
    if ((this.#node.value.image as { width: number }).width !== this.#wide) this.#open(press);
    if (press) return press.press(sheet.textures, painted, this.#node.value as THREE.CompressedArrayTexture, part);
    for (const [i, from] of sheet.textures.entries()) this.#copy(renderer, from, { layer: 0, x: 0, y: 0, wide: painted }, this.#node.value, part, 0, i);
  }

  /** Has what is at a part be at a smaller part of `to` as well, as far as it is not finer than that. */
  move(renderer: THREE.WebGPURenderer, from: Part, to: Layers, part: Part): void {
    const press = Press.of(renderer);
    if (press) return press.copy(this.#node.value as THREE.CompressedArrayTexture, from, to.#node.value as THREE.CompressedArrayTexture, part);
    for (const i of [0, 1]) this.#copy(renderer, this.#node.value, from, to.#node.value, part, i, i);
  }

  #open(press?: Press): void {
    const { value: old } = this.#node, all = press?.picture(this.#wide, this.#count, this.#least) ?? new THREE.DataArrayTexture(null, this.#wide, this.#wide, this.#count);
    const { colorSpace, wrapS, wrapT, magFilter, minFilter, anisotropy } = old;
    // What it holds comes from the painter alone, so nothing is sent for it.
    Object.assign(all, { colorSpace, wrapS, wrapT, magFilter, minFilter, anisotropy, generateMipmaps: !press, mipmapsAutoUpdate: false });
    all.source.dataReady = false;
    all.needsUpdate = true;
    this.#node.value = all;
    setTimeout(() => old.dispose(), 1000);
  }

  #copy(renderer: THREE.WebGPURenderer, from: THREE.Texture, { layer, x, y, wide }: Part, to: THREE.Texture, part: Part, i: number, k: number): void {
    const first = Math.log2(wide / part.wide);
    for (let level = 0; part.wide >> level >= 1; level++) {
      const now = part.wide >> level, at = new THREE.Vector3(x >> (first + level), y >> (first + level), layer + i);
      renderer.copyTextureToTexture(from, to, new THREE.Box3(at, at.clone().add(new THREE.Vector3(now, now, 1))), new THREE.Vector3(part.x >> level, part.y >> level, part.layer + k), first + level, level);
    }
  }
}
