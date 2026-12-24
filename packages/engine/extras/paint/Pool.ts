// THE PICTURES of everybody who wears a sculpted avatar and of all mounts, in one that has layers, of a size that never changes. So what they take up on the
// graphics card has a limit, however many come by, and each kind goes on being drawn with one material. It is a single picture since whoever is drawn with it
// pays a little for each that they have. What somebody has on it is twice there: the colour and the light on one layer, and on the next the way it leans, how
// rough it is and how much metal (./Painter).
//
// There are places of a few widths on it, each twice as wide as the next. Who gets which is settled by ./Pictures.
import * as THREE from 'three/webgpu';
import { texture } from 'three/tsl';
import type { Sitter } from './Pictures';

/** Where somebody's pictures are: on which pair of layers, where on those they begin and how much of them they take, from 0 to 1. */
export interface Spot { pair: number; x: number; y: number; size: number }
/** `wide` is in pixels. */
export interface Place extends Spot { wide: number; of?: Sitter }

/** How wide the places are, and how many pairs of layers have those: on a computer 90 MB of them, and on a phone 39. */
const KINDS = { full: [[1024, 2], [512, 3], [256, 2], [128, 1]], light: [[512, 4], [256, 7], [128, 3]] } as const;
/** How wide the smallest are. There are 80 places on a phone, for 32 people around who each have an avatar and a mount of their own, and more on a computer. */
export const LEAST = 128;

/** How it is looked up. It is the same for the ones that take each other's place: the renderer keeps to how the first was. */
const looked = <Of extends THREE.Texture>(one: Of): Of => Object.assign(one, { colorSpace: THREE.NoColorSpace, wrapS: THREE.ClampToEdgeWrapping, wrapT: THREE.ClampToEdgeWrapping, magFilter: THREE.LinearFilter, minFilter: THREE.LinearMipmapLinearFilter, anisotropy: 4 });
/** What the materials look up. Until the first of them comes by there is next to nothing to it. */
export const pictures = texture(looked(Object.assign(new THREE.DataArrayTexture(new Uint8Array(4), 1, 1, 1), { generateMipmaps: true, needsUpdate: true })));

export class Pool {
  readonly places: Place[] = [];
  /** How many pixels wide a layer is, and how many there are. */
  readonly #wide: number;
  readonly #layers: number;

  constructor(light: boolean) {
    const kinds = KINDS[light ? 'light' : 'full'];
    this.#wide = kinds[0][0];
    let pair = 0;
    for (const [wide, pairs] of kinds) for (const end = pair + pairs; pair < end; pair++) {
      const each = this.#wide / wide;
      for (let i = 0; i < each * each; i++) this.places.push({ wide, pair, x: (i % each) / each, y: Math.floor(i / each) / each, size: 1 / each });
    }
    this.#layers = pair * 2;
  }

  /** Has what was painted `wide` pixels wide on `sheet` be at a place, with all its smaller sizes. */
  take(renderer: THREE.WebGPURenderer, sheet: THREE.RenderTarget, wide: number, { wide: to, pair, x, y }: Place): void {
    if ((pictures.value.image as { width: number }).width === 1) {
      // What it holds comes from the painter alone, so nothing is sent for it.
      const old = pictures.value, all = looked(new THREE.DataArrayTexture(null, this.#wide, this.#wide, this.#layers));
      all.generateMipmaps = true;
      all.mipmapsAutoUpdate = false;
      all.source.dataReady = false;
      all.needsUpdate = true;
      pictures.value = all;
      setTimeout(() => old.dispose(), 1000);
    }
    for (const [i, from] of sheet.textures.entries()) this.#copy(renderer, from, Math.log2(wide / to), 0, 0, 0, { wide: to, pair, x, y }, i);
  }

  /** Has what is at a place be at a smaller one too, as far as it is not finer than that. */
  move(renderer: THREE.WebGPURenderer, { wide, pair, x, y }: Place, to: Place): void {
    for (const i of [0, 1]) this.#copy(renderer, pictures.value, Math.log2(wide / to.wide), x * this.#wide, y * this.#wide, pair * 2 + i, to, i);
  }

  /** `first` is the size of what is copied that fills the place, `left` and `up` are where that begins in the largest, and `on` is its layer. */
  #copy(renderer: THREE.WebGPURenderer, from: THREE.Texture, first: number, left: number, up: number, on: number, { wide, pair, x, y }: Omit<Place, 'size'>, i: number): void {
    for (let level = 0; wide >> level >= 1; level++) {
      const now = wide >> level, at = new THREE.Vector3(left >> (first + level), up >> (first + level), on);
      renderer.copyTextureToTexture(from, pictures.value, new THREE.Box3(at, at.clone().add(new THREE.Vector3(now, now, 1))), new THREE.Vector3((x * this.#wide) >> level, (y * this.#wide) >> level, pair * 2 + i), first + level, level);
    }
  }
}
