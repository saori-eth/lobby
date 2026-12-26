// Distant linked people. A single quad per instance faces the viewer.
import * as THREE from 'three/webgpu';
import { attribute, float, floor, fract, select, texture, uv, varying, vec3, vec4 } from 'three/tsl';
import type { Avatar } from './Avatar';
import type { Design } from './AvatarDesign';
import { paintPortrait, PORTRAIT_METRES } from './AvatarPortrait';
import { AvatarSheets, PART, SLOTS, type Sheet } from './AvatarSheets';
import { bare } from '../world/distance';
import { standing } from '../world/relief';

const SIDE = Math.sqrt(SLOTS);
const TILE = 128;
const WIDTH = SIDE * TILE;
const matrix = new THREE.Matrix4();

class Sprites implements Sheet {
  readonly pixels = new Uint8ClampedArray(WIDTH * WIDTH * 4);
  readonly map = new THREE.DataTexture(new Uint8Array(this.pixels.buffer), WIDTH, WIDTH);
  readonly material = new THREE.MeshBasicNodeMaterial();
  readonly parent: THREE.Object3D;
  mesh?: THREE.InstancedMesh;

  constructor(parent: THREE.Object3D, inside: boolean) {
    this.parent = parent;
    this.map.magFilter = this.map.minFilter = THREE.LinearFilter;
    if (inside) this.map.colorSpace = THREE.SRGBColorSpace;
    // The first number of a slot has with it how much of the person is gone.
    const slot = attribute('slot', 'vec3'), tile = varying(vec3(floor(slot.x), slot.y, fract(slot.x))) as THREE.Node<'vec3'>;
    const seen = texture(this.map, uv().add(tile.xy).div(SIDE));
    this.material.colorNode = vec4(seen.rgb, select(bare(tile.z), float(0), seen.a));
    this.material.alphaTest = 0.45;
    if (!inside) standing(this.material, attribute('slot', 'vec3').z);
  }

  paint(slot: number, design: Design): void {
    const start = (slot % SIDE) * TILE + Math.floor(slot / SIDE) * TILE * WIDTH;
    for (let i = 0; i < TILE; i++) {
      const row = (start + i * WIDTH) * 4;
      this.pixels.fill(0, row, row + TILE * 4);
    }
    // Show all four legs and the tail on a distant quadruped.
    paintPortrait(design, design.body === 'quadruped' ? 0.78 : 0, TILE, this.pixels, start + (TILE - 1) * WIDTH, -WIDTH);
    this.map.needsUpdate = true;
  }

  draw(people: Avatar[], slots: Map<string, number>, eye: THREE.Vector3): void {
    if (!this.mesh || people.length > this.mesh.instanceMatrix.count) {
      this.clear();
      const count = THREE.MathUtils.ceilPowerOfTwo(Math.max(SLOTS, people.length));
      const geometry = new THREE.PlaneGeometry(PORTRAIT_METRES, PORTRAIT_METRES);
      geometry.setAttribute('slot', new THREE.InstancedBufferAttribute(new Float32Array(count * 3), 3));
      this.mesh = new THREE.InstancedMesh(geometry, this.material, count);
      this.mesh.name = 'avatar sprites';
      this.mesh.frustumCulled = false;
      this.parent.add(this.mesh);
    }
    const mesh = this.mesh;
    const tiles = mesh.geometry.getAttribute('slot') as THREE.InstancedBufferAttribute;
    mesh.count = people.length;
    for (let i = 0; i < people.length; i++) {
      const p = people[i].object.position, slot = slots.get(people[i].design!.code)!;
      tiles.setXYZ(i, slot % SIDE + people[i].gone * PART, Math.floor(slot / SIDE), people[i].stands);
      matrix.makeRotationY(Math.atan2(eye.x - p.x, eye.z - p.z)).setPosition(p.x, p.y + 1.05, p.z);
      mesh.setMatrixAt(i, matrix);
    }
    for (const buffer of [tiles, mesh.instanceMatrix]) {
      buffer.clearUpdateRanges();
      buffer.addUpdateRange(0, people.length * buffer.itemSize);
      buffer.needsUpdate = true;
    }
  }

  clear(): void {
    this.mesh?.removeFromParent();
    this.mesh?.dispose();
    this.mesh?.geometry.dispose();
  }

  dispose(): void {
    this.clear();
    this.material.dispose();
    this.map.dispose();
  }
}

export class AvatarSprites extends AvatarSheets {
  constructor() { super((parent, inside) => new Sprites(parent, inside)); }
}
