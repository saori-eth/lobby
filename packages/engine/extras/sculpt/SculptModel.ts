// A sculpted avatar as the page has it, one for everybody who wears the same: its mesh for the graphics card, its bones, and where its pictures are.
import * as THREE from 'three';
import type { SculptMesh } from './SculptPlan';
import { SculptFrame } from './SculptSkeleton';

/** How many pixels wide the colours are that a page keeps of everybody, for whoever draws them without the graphics card. */
export const STILL = 256;

export class SculptModel {
  readonly bytes: Uint8Array;
  readonly mesh: SculptMesh;
  readonly frame: SculptFrame;
  readonly geometry = new THREE.BufferGeometry();
  readonly triangles: number;
  /** How high it reaches as it is worn, in metres. */
  readonly tall: number;
  /** Where it is on the pictures that everybody's are on (./SculptPictures): the corner and the size, in parts of a layer, and which pair of layers. Below 0 it is on none, and each point has a colour of its own. */
  readonly spot = new THREE.Vector4(0, 0, 0, -1);
  /** The colours of its picture, `STILL` pixels wide, and how much light comes there. */
  readonly still: Uint8Array;

  constructor(bytes: Uint8Array, mesh: SculptMesh, still: Uint8Array) {
    this.bytes = bytes;
    this.mesh = mesh;
    this.still = still;
    this.frame = new SculptFrame(mesh.joints);
    this.triangles = mesh.index.length / 3;
    this.tall = mesh.place.reduce((most, n, i) => (i % 3 === 1 && n > most ? n : most), 0) * this.frame.scale;
    const { place, normal, spot, bones, much, index, part } = mesh, count = part.length, { geometry } = this, put = (name: string, data: THREE.TypedArray, wide: number, whole = false) => geometry.setAttribute(name, new THREE.BufferAttribute(data, wide, whole));
    const facing = new Int8Array(count * 4), dye = new Uint8Array(count * 4);
    for (let i = 0; i < count; i++) {
      for (let k = 0; k < 3; k++) facing[i * 4 + k] = Math.round(normal[i * 3 + k] * 127);
      const at = (Math.min(STILL - 1, Math.floor(spot[i * 2 + 1] * STILL)) * STILL + Math.min(STILL - 1, Math.floor(spot[i * 2] * STILL))) * 4;
      for (let k = 0; k < 4; k++) dye[i * 4 + k] = still[at + k];
    }
    put('position', place, 3);
    put('normal', facing, 4, true);
    put('uv', Uint16Array.from(spot, (n) => Math.round(Math.min(1, Math.max(0, n)) * 65535)), 2, true);
    put('dye', dye, 4, true);
    put('skinIndex', bones, 4);
    put('skinWeight', much, 4, true);
    geometry.setIndex(new THREE.BufferAttribute(Uint16Array.from(index), 1));
  }
}
