// One instanced draw for a page of drawings, even when every wearer is unique.
// A drawing occupies three planes: position and joint, normal and shade, dye and
// surface type. Each triangle corner follows exactly one joint (AvatarDesign).
import * as THREE from 'three/webgpu';
import {
  Fn, attribute, cos, int, ivec2, mat3, mat4, mix, normalLocal, sin, texture,
  varyingProperty, vec3, vec4, vertexIndex,
} from 'three/tsl';
import type { Avatar } from './Avatar';
import { bakePoses } from './AvatarBake';
import { TRIANGLES, type Design } from './AvatarDesign';
import { AvatarSheets, SLOTS, type Sheet } from './AvatarSheets';
import { surface } from '../world/surface';
import { display } from '../world/display';
import { standing } from '../world/relief';

const COMPACT = 500;
const WIDTH = 4096;
const half = THREE.DataUtils.toHalfFloat;

function crowdMaterial(inside: boolean, atlas: THREE.DataTexture, poses: THREE.DataTexture, rows: number) {
  const material = new THREE.NodeMaterial();
  material.side = THREE.DoubleSide;
  const drawings = texture(atlas), joints = texture(poses);
  const dye = varyingProperty('vec4', 'avatarDye');
  const shade = varyingProperty('float', 'avatarShade');
  material.positionNode = Fn(() => {
    const place = attribute('place', 'vec4');
    const pose = attribute('pose', 'vec4');
    const size = attribute('bodyScale', 'vec3');
    // The ordinary 500-triangle page keeps its single row per plane.
    const vertex = int(vertexIndex);
    const xAt = rows === 1 ? vertex : vertex.mod(int(WIDTH));
    const base = int(pose.w).mul(3 * rows);
    const row = rows === 1 ? base : base.add(vertex.div(int(WIDTH)));
    const p = drawings.load(ivec2(xAt, row)).toConst();
    const n = drawings.load(ivec2(xAt, row.add(rows))).toConst();
    dye.assign(drawings.load(ivec2(xAt, row.add(rows * 2))));
    shade.assign(n.w);
    const x = int(p.w).mul(4);
    const sample = (frame: THREE.Node<'float'>) => {
      const y = int(frame);
      return mat4(joints.load(ivec2(x, y)), joints.load(ivec2(x.add(1), y)),
        joints.load(ivec2(x.add(2), y)), joints.load(ivec2(x.add(3), y)));
    };
    const a = sample(pose.x).toConst(), b = sample(pose.y).toConst();
    const c = cos(place.w), s = sin(place.w);
    const yaw = mat3(vec3(c, 0, s.negate()), vec3(0, 1, 0), vec3(s, 0, c));
    normalLocal.assign(yaw.mul(mix(mat3(a).mul(n.xyz), mat3(b).mul(n.xyz), pose.z).div(size)));
    const rest = vec4(p.xyz, 1);
    return yaw.mul(mix(a.mul(rest).xyz, b.mul(rest).xyz, pose.z).mul(size)).add(place.xyz);
  })();
  if (!inside) standing(material, attribute('stands', 'float'), attribute('place', 'vec4').xz as THREE.Node<'vec2'>);
  material.fragmentNode = Fn(() => {
    const color = surface(dye.xyz, dye.w, shade);
    return vec4(inside ? color.clamp(0, 1) : display(color), 1);
  })();
  return material;
}

class Bodies implements Sheet {
  readonly capacity: number;
  readonly plane: number;
  readonly data: Uint16Array;
  readonly atlas: THREE.DataTexture;
  readonly material: THREE.NodeMaterial;
  readonly parent: THREE.Object3D;
  mesh?: THREE.Mesh<THREE.InstancedBufferGeometry, THREE.NodeMaterial>;
  buffer?: THREE.InstancedInterleavedBuffer;

  constructor(parent: THREE.Object3D, inside: boolean, poses: THREE.DataTexture, triangles: number) {
    this.parent = parent;
    const width = Math.min(triangles * 3, WIDTH);
    const rows = Math.ceil(triangles * 3 / width);
    this.capacity = triangles > COMPACT ? 32 : SLOTS;
    this.plane = width * rows * 4;
    this.data = new Uint16Array(this.plane * this.capacity * 3);
    this.atlas = new THREE.DataTexture(this.data, width, rows * this.capacity * 3, THREE.RGBAFormat, THREE.HalfFloatType);
    this.material = crowdMaterial(inside, this.atlas, poses, rows);
  }

  paint(slot: number, design: Design): void {
    const { index, attributes: { position, skinIndex, normal, surface, dye } } = design.geometry;
    const plane = this.plane;
    if (index!.count * 4 > plane) throw new Error('Drawing exceeds the avatar batch size.');
    const start = slot * plane * 3;
    const data = this.data;
    // Unused triangles have three identical corners and cover no pixels.
    data.fill(0, start, start + plane * 3);
    for (let i = 0; i < index!.count; i++) {
      const v = index!.getX(i);
      let at = start + i * 4;
      for (const attr of [position, normal, dye]) {
        data[at] = half(attr.getX(v));
        data[at + 1] = half(attr.getY(v));
        data[at + 2] = half(attr.getZ(v));
        at += plane;
      }
      const w = start + i * 4 + 3;
      data[w] = half(skinIndex.getX(v));
      data[w + plane] = half(surface.getY(v));
      data[w + plane * 2] = half(surface.getX(v));
    }
    this.atlas.needsUpdate = true;
  }

  draw(people: Avatar[], slots: Map<string, number>): void {
    if (!this.mesh || !this.buffer || people.length > this.buffer.count) {
      this.clear();
      const count = THREE.MathUtils.ceilPowerOfTwo(Math.max(16, people.length));
      const geometry = new THREE.InstancedBufferGeometry();
      // Three uses the position count for non-indexed draws. The shader fetches the actual vertices.
      geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(this.plane / 4 * 3), 3));
      geometry.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(this.plane / 4 * 3), 3));
      const buffer = this.buffer = new THREE.InstancedInterleavedBuffer(new Float32Array(count * 12), 12);
      buffer.setUsage(THREE.DynamicDrawUsage);
      geometry.setAttribute('place', new THREE.InterleavedBufferAttribute(buffer, 4, 0));
      geometry.setAttribute('pose', new THREE.InterleavedBufferAttribute(buffer, 4, 4));
      geometry.setAttribute('bodyScale', new THREE.InterleavedBufferAttribute(buffer, 3, 8));
      geometry.setAttribute('stands', new THREE.InterleavedBufferAttribute(buffer, 1, 11));
      this.mesh = new THREE.Mesh(geometry, this.material);
      this.mesh.name = 'avatar bodies';
      this.mesh.frustumCulled = false;
      this.parent.add(this.mesh);
    }
    const data = this.buffer.array;
    let max = 0, i = 0;
    for (const avatar of people) {
      const { object, rows, design, lift } = avatar;
      const p = object.position;
      data[i++] = p.x;
      data[i++] = p.y + lift;
      data[i++] = p.z;
      data[i++] = object.rotation.y;
      data[i++] = rows.x;
      data[i++] = rows.y;
      data[i++] = rows.z;
      data[i++] = slots.get(design!.code)!;
      design!.scale.toArray(data, i);
      i += 3;
      data[i++] = avatar.stands;
      max = Math.max(max, design!.triangles);
    }
    this.mesh.geometry.setDrawRange(0, max * 3);
    this.mesh.geometry.instanceCount = people.length;
    this.buffer.clearUpdateRanges();
    this.buffer.addUpdateRange(0, i);
    this.buffer.needsUpdate = true;
  }

  clear(): void {
    this.mesh?.removeFromParent();
    this.mesh?.dispose();
    this.mesh?.geometry.dispose();
  }

  dispose(): void {
    this.clear();
    this.atlas.dispose();
    this.material.dispose();
  }
}

// A draw visits as many corners per instance as the largest mesh on its page.
// Keep compact drawings on their small pages even when a detailed wearer arrives.
export class AvatarBatches {
  #poses?: THREE.DataTexture;
  readonly #compact: AvatarSheets;
  readonly #large: AvatarSheets;
  readonly #smallPeople: Avatar[] = [];
  readonly #largePeople: Avatar[] = [];

  constructor(triangles = TRIANGLES) {
    const sheets = (limit: number) => new AvatarSheets((parent, inside) =>
      new Bodies(parent, inside, this.#poses ??= bakePoses(), limit));
    this.#compact = sheets(COMPACT);
    this.#large = sheets(Math.max(TRIANGLES, triangles));
  }

  draw(people: Avatar[], eye: THREE.Vector3, street: THREE.Group): void {
    this.#smallPeople.length = this.#largePeople.length = 0;
    for (const person of people) {
      const group = person.design!.triangles <= COMPACT ? this.#smallPeople : this.#largePeople;
      group.push(person);
    }
    this.#compact.draw(this.#smallPeople, eye, street);
    this.#large.draw(this.#largePeople, eye, street);
  }

  dispose(): void {
    this.#compact.dispose();
    this.#large.dispose();
    this.#poses?.dispose();
    this.#poses = undefined;
  }
}
