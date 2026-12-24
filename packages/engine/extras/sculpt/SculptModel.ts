// A sculpted avatar as the page has it, one for everybody who wears the same: its mesh for the graphics card, its bones, and where its pictures are.
import * as THREE from 'three';
import type { Sheet } from '../paint/Canvas';
import { planned } from '../paint/Crew';
import type { Sitter } from '../paint/Pictures';
import type { Spot } from '../paint/Pool';
import type { SculptMesh } from './SculptPlan';
import { SculptFrame } from './SculptSkeleton';

/** How many pixels wide the colours are that a page keeps of everybody, for whoever draws them without the graphics card. */
export const STILL = 256;

/** What there is to paint of those that have just come, who mostly are painted once more in a moment. It is large, so only a few are kept, and not for long. */
const fresh = new Map<SculptModel, Sheet>(), FRESH = 6, FRESH_MS = 5000;

export class SculptModel implements Sitter {
  readonly kind = 'avatar';
  readonly bytes: Uint8Array;
  readonly mesh: SculptMesh;
  readonly frame: SculptFrame;
  readonly geometry = new THREE.BufferGeometry();
  readonly triangles: number;
  /** How high it reaches as it is worn, in metres: as high as it was sculpted, for what the bones make larger or smaller is drawn at its own size again (./SculptFigure). */
  readonly tall: number;
  /** Where it is on the pictures that everybody's are on (../paint/Pool): the corner and the size, in parts of a layer, and which pair of layers. Below 0 it is on none, and each point has a colour of its own. */
  readonly spot = new THREE.Vector4(0, 0, 0, -1);
  /** The colours of its picture, `STILL` pixels wide, and how much light comes there. */
  still: Uint8Array = new Uint8Array(STILL * STILL * 4);

  constructor(bytes: Uint8Array, mesh: SculptMesh, sheet?: Sheet) {
    this.bytes = bytes;
    this.mesh = mesh;
    if (sheet) this.#keep(sheet);
    this.frame = new SculptFrame(mesh.joints);
    this.triangles = mesh.index.length / 3;
    this.tall = mesh.place.reduce((most, n, i) => (i % 3 === 1 && n > most ? n : most), 0);
    const { place, normal, spot, bones, much, index, part } = mesh, count = part.length, { geometry } = this, put = (name: string, data: THREE.TypedArray, wide: number, whole = false) => geometry.setAttribute(name, new THREE.BufferAttribute(data, wide, whole));
    const facing = new Int8Array(count * 4), dye = new Uint8Array(count * 4);
    for (let i = 0; i < count; i++) {
      for (let k = 0; k < 3; k++) facing[i * 4 + k] = Math.round(normal[i * 3 + k] * 127);
    }
    put('position', place, 3);
    put('normal', facing, 4, true);
    put('uv', Uint16Array.from(spot, (n) => Math.round(Math.min(1, Math.max(0, n)) * 65535)), 2, true);
    put('dye', dye, 4, true);
    put('skinIndex', bones, 4);
    put('skinWeight', much, 4, true);
    geometry.setIndex(new THREE.BufferAttribute(Uint16Array.from(index), 1));
  }

  #keep(sheet: Sheet): void {
    fresh.set(this, sheet);
    if (fresh.size > FRESH) fresh.delete(fresh.keys().next().value!);
    setTimeout(() => fresh.delete(this), FRESH_MS);
  }
  /** What there is to paint. */
  async sheet(): Promise<Sheet> { return fresh.get(this) ?? (await planned('sculpt', this.bytes)).sheet; }

  /** Has it be drawn with what is painted there, or with the colours of its points. */
  wear(at?: Spot): void { this.spot.set(at?.x ?? 0, at?.y ?? 0, at?.size ?? 0, at?.pair ?? -1); }

  /** Takes the colours of its picture, and has each point have its own of them. */
  colour(still: Uint8Array): void {
    this.still = still;
    const { spot } = this.mesh, { dye } = this.geometry.attributes, to = dye.array;
    for (let i = 0; i < dye.count; i++) {
      const at = (Math.min(STILL - 1, Math.floor(spot[i * 2 + 1] * STILL)) * STILL + Math.min(STILL - 1, Math.floor(spot[i * 2] * STILL))) * 4;
      for (let k = 0; k < 4; k++) to[i * 4 + k] = still[at + k];
    }
    dye.needsUpdate = true;
  }
}
