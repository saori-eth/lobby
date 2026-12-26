// One instanced draw for a page of drawings, even when every wearer is unique.
// A drawing occupies three planes: position and joint, normal and shade, dye and
// surface type. Each triangle corner follows exactly one joint (AvatarDesign).
//
// Whoever rides is on pages of their own. They lean with their mount, so they have a whole
// rotation, and each has a pose of their own (RidingPose) in place of two rows of the
// table that everybody on foot shares. Those on foot are drawn as if there were no riders.
import * as THREE from 'three/webgpu';
import {
  Fn, attribute, cos, cross, dot, float, fract, int, ivec2, mat3, mat4, mix, normalLocal, select, sin, texture,
  varyingProperty, vec3, vec4, vertexIndex,
} from 'three/tsl';
import type { Avatar } from './Avatar';
import { bakePoses } from './AvatarBake';
import { TRIANGLES, type Design } from './AvatarDesign';
import { AvatarSheets, PART, SLOTS, type Sheet } from './AvatarSheets';
import { JOINTS } from './AvatarSkeleton';
import { reduceFor, reduced } from './MeshReduction';
import { RIDING_STRIDE, type RidingPose } from './RidingPose';
import { surface } from '../world/surface';
import { display } from '../world/display';
import { without } from '../world/distance';
import { standing } from '../world/relief';

const COMPACT = 500;
const WIDTH = 4096;
/** How long a picture may take over simpler meshes for those who ride far off, in milliseconds. */
const REDUCING = 1;
const half = THREE.DataUtils.toHalfFloat;

type Vector = THREE.Node<'vec3'>;
/** Where a corner is in the world and which way it faces, from where it rests. */
type Placed = (rest: Vector, faces: Vector, joint: THREE.Node<'int'>) => { at: Vector; normal: Vector };

/** `slot` says which drawing an instance has, with how much of it is gone (`PART`), and `placed` where it stands and how. */
function crowdMaterial(inside: boolean, atlas: THREE.DataTexture, rows: number, slot: () => THREE.Node<'float'>, placed: Placed) {
  const material = new THREE.NodeMaterial();
  material.side = THREE.DoubleSide;
  const drawings = texture(atlas);
  const dye = varyingProperty('vec4', 'avatarDye');
  const shade = varyingProperty('float', 'avatarShade');
  material.positionNode = Fn(() => {
    // The ordinary 500-triangle page keeps its single row per plane.
    const vertex = int(vertexIndex);
    const xAt = rows === 1 ? vertex : vertex.mod(int(WIDTH));
    const base = int(slot()).mul(3 * rows);
    const row = rows === 1 ? base : base.add(vertex.div(int(WIDTH)));
    const p = drawings.load(ivec2(xAt, row)).toConst();
    const n = drawings.load(ivec2(xAt, row.add(rows))).toConst();
    dye.assign(drawings.load(ivec2(xAt, row.add(rows * 2))));
    shade.assign(n.w);
    const { at, normal } = placed(p.xyz, n.xyz, int(p.w));
    normalLocal.assign(normal);
    return select(without(float(vertex.div(int(3))), fract(slot())), vec3(0), at);
  })();
  if (!inside) standing(material, attribute('stands', 'float'));
  material.fragmentNode = Fn(() => {
    const color = surface(dye.xyz, dye.w, shade);
    return vec4(inside ? color.clamp(0, 1) : display(color), 1);
  })();
  return material;
}

/** On foot: upright, between two rows of the table that all of them share. */
const walking = (poses: THREE.DataTexture): Placed => {
  const joints = texture(poses);
  return (rest, faces, joint) => {
    const place = attribute('place', 'vec4');
    const pose = attribute('pose', 'vec4');
    const size = attribute('bodyScale', 'vec3');
    const x = joint.mul(4);
    const sample = (frame: THREE.Node<'float'>) => {
      const y = int(frame);
      return mat4(joints.load(ivec2(x, y)), joints.load(ivec2(x.add(1), y)),
        joints.load(ivec2(x.add(2), y)), joints.load(ivec2(x.add(3), y)));
    };
    const a = sample(pose.x).toConst(), b = sample(pose.y).toConst();
    const c = cos(place.w), s = sin(place.w);
    const yaw = mat3(vec3(c, 0, s.negate()), vec3(0, 1, 0), vec3(s, 0, c));
    const point = vec4(rest, 1);
    return {
      normal: yaw.mul(mix(mat3(a).mul(faces), mat3(b).mul(faces), pose.z).div(size)),
      at: yaw.mul(mix(a.mul(point).xyz, b.mul(point).xyz, pose.z).mul(size)).add(place.xyz),
    };
  };
};

/** On a mount: turned any way, in the pose of their own row. */
const riding = (joints: THREE.TextureNode): Placed => (rest, faces, joint) => {
  const place = attribute('place', 'vec4');
  const turn = attribute('turn', 'vec4');
  const size = attribute('bodyScale', 'vec4');
  const row = (n: number) => joints.load(ivec2(joint.mul(3).add(n), int(size.w))).toConst();
  const [x, y, z] = [row(0), row(1), row(2)], point = vec4(rest, 1);
  const turned = (v: Vector) => v.add(cross(turn.xyz, cross(turn.xyz, v).add(v.mul(turn.w))).mul(2));
  return {
    normal: turned(vec3(dot(x.xyz, faces), dot(y.xyz, faces), dot(z.xyz, faces)).div(size.xyz)),
    at: turned(vec3(dot(x, point), dot(y, point), dot(z, point)).mul(size.xyz)).add(place.xyz),
  };
};

class Bodies implements Sheet {
  readonly capacity: number;
  readonly plane: number;
  readonly data: Uint16Array;
  readonly atlas: THREE.DataTexture;
  readonly material: THREE.NodeMaterial;
  readonly parent: THREE.Object3D;
  readonly triangles: number;
  /** What each person is told apart by, and how many numbers of it there are. The last is how high the land is that they stand on. */
  readonly attributes: readonly (readonly [string, number])[] = [['place', 4], ['pose', 4], ['bodyScale', 3], ['stands', 1]];
  mesh?: THREE.Mesh<THREE.InstancedBufferGeometry, THREE.NodeMaterial>;
  buffer?: THREE.InstancedInterleavedBuffer;

  constructor(parent: THREE.Object3D, inside: boolean, triangles: number, slot: () => THREE.Node<'float'>, placed: Placed) {
    this.parent = parent;
    this.triangles = triangles;
    const width = Math.min(triangles * 3, WIDTH);
    const rows = Math.ceil(triangles * 3 / width);
    this.capacity = triangles > COMPACT ? 32 : SLOTS;
    this.plane = width * rows * 4;
    this.data = new Uint16Array(this.plane * this.capacity * 3);
    this.atlas = new THREE.DataTexture(this.data, width, rows * this.capacity * 3, THREE.RGBAFormat, THREE.HalfFloatType);
    this.material = crowdMaterial(inside, this.atlas, rows, slot, placed);
  }

  protected geometry(design: Design): THREE.BufferGeometry {
    return design.geometry;
  }

  /** Writes one person from `i` on. */
  protected write(data: THREE.TypedArray, i: number, { object, rows, design, lift, gone }: Avatar, slot: number, _at: number): void {
    const p = object.position;
    data[i++] = p.x;
    data[i++] = p.y + lift;
    data[i++] = p.z;
    data[i++] = object.rotation.y;
    data[i++] = rows.x;
    data[i++] = rows.y;
    data[i++] = rows.z;
    data[i++] = slot + gone * PART;
    design!.scale.toArray(data as Float32Array, i);
  }

  paint(slot: number, design: Design): void {
    const { index, attributes: { position, skinIndex, normal, surface, dye } } = this.geometry(design);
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
      const stride = this.attributes.reduce((sum, [, size]) => sum + size, 0);
      const buffer = this.buffer = new THREE.InstancedInterleavedBuffer(new Float32Array(count * stride), stride);
      buffer.setUsage(THREE.DynamicDrawUsage);
      let at = 0;
      for (const [name, size] of this.attributes) {
        geometry.setAttribute(name, new THREE.InterleavedBufferAttribute(buffer, size, at));
        at += size;
      }
      this.mesh = new THREE.Mesh(geometry, this.material);
      this.mesh.name = 'avatar bodies';
      this.mesh.frustumCulled = false;
      this.parent.add(this.mesh);
    }
    const { array: data, stride } = this.buffer;
    let max = 0;
    for (let i = 0; i < people.length; i++) {
      const design = people[i].design!;
      this.write(data, i * stride, people[i], slots.get(design.code)!, i);
      data[(i + 1) * stride - 1] = people[i].stands;
      max = Math.max(max, design.triangles);
    }
    this.mesh.geometry.setDrawRange(0, Math.min(max, this.triangles) * 3);
    this.mesh.geometry.instanceCount = people.length;
    this.buffer.clearUpdateRanges();
    this.buffer.addUpdateRange(0, people.length * stride);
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

const poseTexture = (rows: number) => {
  const map = new THREE.DataTexture(new Float32Array(RIDING_STRIDE * rows), JOINTS.length * 3, rows, THREE.RGBAFormat, THREE.FloatType);
  map.needsUpdate = true;
  return map;
};

/** A page of people who ride. */
class Riders extends Bodies {
  override readonly attributes = [['place', 4], ['turn', 4], ['bodyScale', 4], ['stands', 1]] as const;
  readonly #joints: THREE.TextureNode;
  #poses: THREE.DataTexture;
  /** The pose that each row has. */
  #has: (RidingPose | undefined)[] = [];
  #versions: number[] = [];

  constructor(parent: THREE.Object3D, inside: boolean, triangles: number) {
    const poses = poseTexture(16), joints = texture(poses);
    super(parent, inside, triangles, () => attribute('place', 'vec4').w, riding(joints));
    this.#poses = poses;
    this.#joints = joints;
  }

  /** Far off a drawing of many triangles is on the page of those of few, by a mesh made for it. */
  protected override geometry(design: Design): THREE.BufferGeometry {
    return (design.triangles > this.triangles && reduced(design.geometry, this.triangles)) || design.geometry;
  }

  override draw(people: Avatar[], slots: Map<string, number>): void {
    if (people.length > this.#poses.image.height) {
      this.#poses.dispose();
      this.#poses = this.#joints.value = poseTexture(THREE.MathUtils.ceilPowerOfTwo(people.length));
      this.#has = [];
    }
    super.draw(people, slots);
  }

  protected override write(data: THREE.TypedArray, i: number, { object, design, riding, gone }: Avatar, slot: number, at: number): void {
    object.position.toArray(data as Float32Array, i);
    data[i + 3] = slot + gone * PART;
    object.quaternion.toArray(data as Float32Array, i + 4);
    design!.scale.toArray(data as Float32Array, i + 8);
    data[i + 11] = at;
    // Most have sat as they do for a while.
    if (this.#has[at] === riding && this.#versions[at] === riding!.version) return;
    (this.#poses.image.data as Float32Array).set(riding!.joints, at * RIDING_STRIDE);
    this.#has[at] = riding;
    this.#versions[at] = riding!.version;
    this.#poses.needsUpdate = true;
  }

  override dispose(): void {
    super.dispose();
    this.#poses.dispose();
  }
}

// A draw visits as many corners per instance as the largest mesh on its page.
// Keep compact drawings on their small pages even when a detailed wearer arrives.
export class AvatarBatches {
  #poses?: THREE.DataTexture;
  readonly #compact: AvatarSheets;
  readonly #large: AvatarSheets;
  readonly #compactRiders = new AvatarSheets((parent, inside) => new Riders(parent, inside, COMPACT));
  readonly #largeRiders: AvatarSheets;
  readonly #smallPeople: Avatar[] = [];
  readonly #largePeople: Avatar[] = [];
  readonly #smallRiders: Avatar[] = [];
  readonly #bigRiders: Avatar[] = [];

  constructor(triangles = TRIANGLES) {
    const sheets = (limit: number) => new AvatarSheets((parent, inside) =>
      new Bodies(parent, inside, limit, () => attribute('pose', 'vec4').w, walking(this.#poses ??= bakePoses())));
    this.#compact = sheets(COMPACT);
    this.#large = sheets(Math.max(TRIANGLES, triangles));
    this.#largeRiders = new AvatarSheets((parent, inside) => new Riders(parent, inside, Math.max(TRIANGLES, triangles)));
  }

  draw(people: Avatar[], eye: THREE.Vector3, street: THREE.Group): void {
    this.#smallPeople.length = this.#largePeople.length = this.#smallRiders.length = this.#bigRiders.length = 0;
    for (const person of people) {
      const design = person.design!, small = design.triangles <= COMPACT;
      if (person.riding) (small || (person.simpler && reduced(design.geometry, COMPACT)) ? this.#smallRiders : this.#bigRiders).push(person);
      else (small ? this.#smallPeople : this.#largePeople).push(person);
    }
    reduceFor(REDUCING);
    // The nearest first, so that nothing behind them is lit in vain.
    for (const riders of [this.#smallRiders, this.#bigRiders]) riders.sort((a, b) => a.distance - b.distance);
    this.#compact.draw(this.#smallPeople, eye, street);
    this.#large.draw(this.#largePeople, eye, street);
    this.#compactRiders.draw(this.#smallRiders, eye, street);
    this.#largeRiders.draw(this.#bigRiders, eye, street);
  }

  dispose(): void {
    this.#compact.dispose();
    this.#large.dispose();
    this.#compactRiders.dispose();
    this.#largeRiders.dispose();
    this.#poses?.dispose();
    this.#poses = undefined;
  }
}
