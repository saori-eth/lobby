// The mounts that are some way off, all of them in one draw: however many there are, whichever each one is, and however near.
//
// EVERY CORNER OF A MOUNT FOLLOWS ONE JOINT (./MountDesign), so nothing has to be skinned: a mount is a dozen rigid parts at most,
// and where they are this picture is a row of a small texture. Its mesh is in a layer of a second texture, corner by
// corner, once for everybody who rides the same one.
//
// WHAT AN INSTANCE IS is not a mount but `CHUNK` triangles of one. A draw visits as many corners for each of its instances as for
// any other, and mounts have from a few triangles to a few thousand, near and far: so the large ones are more instances, and
// not all of them as large as the largest.
//
// The nearest are left to their own meshes (./Mount). They look the same: it is the same mesh, by the same joints, in the same light.
//
// THE FARTHEST HAVE A SIMPLER MESH, which is made from the one they have (./MeshReduction) once somebody is that far off. Until it is there,
// and from near by, they are drawn whole.
import {
  Fn, attribute, dot, float, fract, int, ivec2, normalLocal, select, texture, varyingProperty, vec3, vec4, vertexIndex,
} from 'three/tsl';
import * as THREE from 'three/webgpu';
import { display } from '../world/display';
import { without } from '../world/distance';
import { land, standing } from '../world/relief';
import { gone } from '../world/streetDistance';
import { surface } from '../world/surface';
import { PART } from './AvatarSheets';
import { reduced } from './MeshReduction';
import type { Mount } from './Mount';
import { MOUNT_JOINTS, MOUNT_WHEELS } from './MountDesign';

/** Triangles to an instance. */
const CHUNK = 128;
const CORNERS = CHUNK * 3;
/** Triangles that a mount has far away: whole instances, for a part of one costs as much. */
export const SIMPLE = CHUNK * 5;
/** Instances that one look may come to: 2,000 triangles as it is near, and `SIMPLE` as it is far, each rounded up to whole ones, and some to spare. */
const CHUNKS = 24;
/** Three texels for each corner: where it is and the joint it follows, which way it faces and its shade, its dye and what it is made of. */
const PLANES = 3;
/** Each joint is the first three rows of its matrix. */
const JOINTS = 1 + MOUNT_JOINTS + MOUNT_WHEELS;
/** The looks there is room for at first, and at most: a device has at least this many layers. */
const LAYERS = 4;
const MOST = 256;
/** This much inside of an edge a mount stays as it was, so that nobody who goes along it changes over and over. */
const STAYS = 0.9;
/** Leaned, sprung and with its front up, a mount reaches this much farther from where it stands than its mesh does, in metres. */
const REACH = 0.6;
const half = THREE.DataUtils.toHalfFloat;

/**
 * How a mount is lit. The last one asks for the kinds of surface that only mounts have, which `surface` leaves out for everybody else;
 * where it knows of none it pays that no heed.
 */
const lit: (dye: THREE.Node<'vec3'>, kind: THREE.Node<'float'>, shade: THREE.Node<'float'>, finishes: boolean) => THREE.Node<'vec3'> = surface;

function mountsMaterial() {
  const meshes = texture(meshTexture(LAYERS)), joints = texture(jointTexture(1));
  const material = new THREE.NodeMaterial();
  material.side = THREE.DoubleSide;
  const dye = varyingProperty('vec4', 'mountDye'), shade = varyingProperty('float', 'mountShade');
  material.positionNode = Fn(() => {
    const chunk = attribute('chunk', 'vec4');
    const plane = (n: number) => meshes.load(ivec2(int(vertexIndex), int(chunk.y).mul(PLANES).add(n))).depth(int(chunk.x));
    const p = plane(0).toConst(), n = plane(1).toConst();
    dye.assign(plane(2));
    shade.assign(n.w);
    const row = (n: number) => joints.load(ivec2(int(p.w).mul(3).add(n), int(chunk.z))).toConst();
    const [x, y, z] = [row(0), row(1), row(2)], rest = vec4(p.xyz, 1);
    normalLocal.assign(vec3(dot(x.xyz, n.xyz), dot(y.xyz, n.xyz), dot(z.xyz, n.xyz)));
    // The layer has with it how much of the mount is gone.
    const triangle = int(vertexIndex).div(int(3)).add(int(chunk.y).mul(CHUNK));
    return select(without(float(triangle), fract(chunk.x)), vec3(0), vec3(dot(x, rest), dot(y, rest), dot(z, rest)));
  })();
  material.fragmentNode = Fn(() => {
    // The three numbers of a dye, the kind of surface and the shade come here as the mesh has them. A kind whose dye is no colour, but a
    // place in a texture and which one, needs no more than to be told apart here, or in `surface`. One draw has one set of
    // textures, so those of all the mounts have to be layers of one.
    return vec4(display(lit(dye.xyz, dye.w, shade, true)), 1);
  })();
  // Each stands as high as the land has it, which is the last number of its instances.
  standing(material, attribute('chunk', 'vec4').w);
  return { material, meshes, joints };
}

function meshTexture(layers: number): THREE.DataArrayTexture {
  const map = new THREE.DataArrayTexture(new Uint16Array(CORNERS * CHUNKS * PLANES * 4 * layers), CORNERS, CHUNKS * PLANES, layers);
  map.type = THREE.HalfFloatType;
  map.needsUpdate = true;
  return map;
}

function jointTexture(rows: number): THREE.DataTexture {
  const map = new THREE.DataTexture(new Float32Array(JOINTS * 3 * 4 * rows), JOINTS * 3, rows, THREE.RGBAFormat, THREE.FloatType);
  map.needsUpdate = true;
  return map;
}

/** The first of its chunks, and how many there are. */
type Range = readonly [number, number];
interface Look {
  layer: number;
  /** The mesh that is there, and what it was like then (`stampOf`). */
  mesh: THREE.BufferGeometry;
  stamp: readonly number[];
  near: Range;
  /** Undefined until the simpler one is there. */
  far?: Range;
  reach: number;
}

export class MountBatches {
  /** Put this in the street's scene. */
  readonly object: THREE.Mesh<THREE.InstancedBufferGeometry, THREE.NodeMaterial>;
  /** Beyond this from the eye, in metres, a mount is drawn by its simpler mesh. */
  far = 22;
  /** How many mounts are in it, and how many of those by their simpler mesh. */
  readonly counts = { mounts: 0, far: 0 };
  readonly #material = mountsMaterial();
  /** The looks that have a layer, by their code, and those too large for one. */
  readonly #looks = new Map<string, Look | undefined>();
  readonly #free: number[] = Array.from({ length: LAYERS }, (_, i) => i);
  #meshes = this.#material.meshes.value as THREE.DataArrayTexture;
  #joints = this.#material.joints.value as THREE.DataTexture;
  #chunks!: THREE.InstancedBufferAttribute;
  /** Those that were drawn here in the last picture, and those that were by their simpler mesh. */
  #batched = new Set<Mount>();
  #simpler = new Set<Mount>();
  readonly #drawn: { mount: Mount; look: Look; range: Range; distance: number; less: number }[] = [];
  readonly #sphere = new THREE.Sphere();
  readonly #matrix = new THREE.Matrix4();

  constructor() {
    const geometry = new THREE.InstancedBufferGeometry();
    // Its count is that of the corners. Where they are is in the texture.
    for (const name of ['position', 'normal']) geometry.setAttribute(name, new THREE.BufferAttribute(new Float32Array(CORNERS * 3), 3));
    this.object = new THREE.Mesh(geometry, this.#material.material);
    this.object.name = 'mounts';
    this.object.frustumCulled = false;
    this.object.visible = false;
    this.#room(16);
  }

  /** What it draws from, for a test. */
  get textures(): { meshes: THREE.DataArrayTexture; joints: THREE.DataTexture } {
    return { meshes: this.#meshes, joints: this.#joints };
  }

  /** What `ClientStage.keep` has built before anybody rides by. */
  spares(): THREE.Object3D[] {
    return [new THREE.Mesh(this.object.geometry, this.object.material)];
  }

  #room(chunks: number): void {
    this.#chunks = new THREE.InstancedBufferAttribute(new Float32Array(chunks * 4), 4);
    this.#chunks.setUsage(THREE.DynamicDrawUsage);
    this.object.geometry.setAttribute('chunk', this.#chunks);
    this.object.geometry.instanceCount = 0;
  }

  /**
   * Draws those of `mounts` that are farther than `near` from the eye, and says which of all of them their own meshes are not to
   * draw: these, and those that are out of the picture. Beyond `end` metres across the ground nobody is seen, and they fade out just before.
   */
  draw(mounts: Iterable<Mount>, eye: THREE.Vector3, frustum: THREE.Frustum, near: number, hide: (mount: Mount) => void, end = Infinity): void {
    const batched = new Set<Mount>(), simpler = new Set<Mount>(), drawn = this.#drawn;
    drawn.length = 0;
    for (const mount of mounts) {
      const { position } = mount.object, distance = position.distanceTo(eye);
      if (distance <= (this.#batched.has(mount) ? near * STAYS : near)) continue;
      const look = this.#look(mount);
      if (!look) continue;
      batched.add(mount);
      const far = distance > (this.#simpler.has(mount) ? this.far * STAYS : this.far);
      if (far) simpler.add(mount);
      hide(mount);
      this.#sphere.set(position, look.reach * mount.object.scale.x);
      // Where it is seen, as against where it is counted to be.
      this.#sphere.center.y += mount.stands - land.under.value;
      const less = gone(Math.hypot(position.x - eye.x, position.z - eye.z), end);
      if (less === 1 || !frustum.intersectsSphere(this.#sphere)) continue;
      drawn.push({ mount, look, range: (far && this.#far(look)) || look.near, distance, less });
    }
    // The nearest first, as the renderer has it with meshes of their own: what is behind them is then not even lit.
    drawn.sort((a, b) => a.distance - b.distance);
    this.#batched = batched;
    this.#simpler = simpler;
    this.#write();
  }

  #write(): void {
    const drawn = this.#drawn;
    this.counts.mounts = drawn.length;
    this.counts.far = 0;
    this.object.visible = drawn.length > 0;
    if (!drawn.length) return;
    let count = 0;
    for (const { range } of drawn) count += range[1];
    if (count > this.#chunks.count) {
      // Attributes of another size are a geometry's own.
      this.object.geometry.dispose();
      this.#room(THREE.MathUtils.ceilPowerOfTwo(count));
    }
    if (drawn.length > this.#joints.image.height) {
      this.#joints.dispose();
      this.#joints = this.#material.joints.value = jointTexture(THREE.MathUtils.ceilPowerOfTwo(drawn.length));
    }
    const chunks = this.#chunks.array, joints = this.#joints.image.data as Float32Array;
    let i = 0;
    drawn.forEach(({ mount, look, range: [first, many], less }, row) => {
      if (first) this.counts.far++;
      for (let chunk = first; chunk < first + many; chunk++) {
        chunks[i++] = look.layer + less * PART;
        chunks[i++] = chunk;
        chunks[i++] = row;
        chunks[i++] = mount.stands;
      }
      const bones = mount.matrices();
      mount.object.updateWorldMatrix(false, false);
      let at = row * JOINTS * 12;
      for (let bone = 0; bone * 16 < bones.length; bone++) {
        const { elements } = this.#matrix.fromArray(bones, bone * 16).premultiply(mount.object.matrixWorld);
        for (let r = 0; r < 3; r++) for (let c = 0; c < 4; c++) joints[at++] = elements[c * 4 + r];
      }
    });
    this.object.geometry.instanceCount = count;
    this.#chunks.clearUpdateRanges();
    this.#chunks.addUpdateRange(0, i);
    this.#chunks.needsUpdate = true;
    this.#joints.needsUpdate = true;
  }

  /** Where the mesh of a mount is, which is put there if it is not, or has changed. Undefined if there is no room for it. */
  #look({ design: { code }, geometry }: Mount): Look | undefined {
    const old = this.#looks.get(code);
    if (old ? stampOf(geometry).every((n, i) => n === old.stamp[i]) : this.#looks.has(code)) return old;
    const near = chunksOf(geometry);
    if (near > CHUNKS) {
      if (old) this.#free.push(old.layer);
      this.#looks.set(code, undefined);
      return;
    }
    const layer = old?.layer ?? this.#layer();
    if (layer === undefined) return;
    const look: Look = { layer, mesh: geometry, stamp: stampOf(geometry), near: [0, near], reach: this.#paint(layer, 0, geometry) };
    this.#looks.set(code, look);
    return look;
  }

  /** Where its simpler mesh is, once there is one. A mesh that is as simple already is its own. */
  #far(look: Look): Range | undefined {
    if (look.far || cornersOf(look.mesh) <= SIMPLE * 3) return look.far;
    const { layer, near: [, near] } = look, simple = reduced(look.mesh, SIMPLE, true);
    if (!simple) return;
    const far = chunksOf(simple);
    // One that there is no room for beside the whole one is drawn whole.
    if (near + far > CHUNKS) return (look.far = look.near);
    look.reach = Math.max(look.reach, this.#paint(layer, near, simple));
    return (look.far = [near, far]);
  }

  /** Writes a mesh to a layer, from the chunk `first` on. Says how far one goes that is drawn from it. */
  #paint(layer: number, first: number, geometry: THREE.BufferGeometry): number {
    const size = CORNERS * CHUNKS * PLANES * 4, data = (this.#meshes.image.data as Uint16Array).subarray(layer * size, (layer + 1) * size);
    this.#meshes.addLayerUpdate(layer);
    this.#meshes.needsUpdate = true;
    return paint(data.fill(0, first * CORNERS * PLANES * 4), first, geometry) + REACH;
  }

  /** A layer that nobody uses: a free one, one of somebody who is gone, or one more. */
  #layer(): number | undefined {
    if (this.#free.length) return this.#free.pop();
    const ridden = new Set([...this.#batched].map(({ design }) => design.code));
    for (const { mount } of this.#drawn) ridden.add(mount.design.code);
    for (const [code, look] of this.#looks) {
      if (ridden.has(code)) continue;
      this.#looks.delete(code);
      if (look) this.#free.push(look.layer);
    }
    if (this.#free.length) return this.#free.pop();
    const { depth, data } = this.#meshes.image;
    if (depth >= MOST) return;
    const larger = meshTexture(depth * 2);
    (larger.image.data as Uint16Array).set(data as Uint16Array);
    this.#meshes.dispose();
    this.#meshes = this.#material.meshes.value = larger;
    // Only the layers it is told of are uploaded, and `#look` tells it of one.
    for (const look of this.#looks.values()) if (look) larger.addLayerUpdate(look.layer);
    for (let layer = depth * 2 - 1; layer > depth; layer--) this.#free.push(layer);
    return depth;
  }

  dispose(): void {
    this.object.geometry.dispose();
    this.#material.material.dispose();
    this.#meshes.dispose();
    this.#joints.dispose();
  }
}

const cornersOf = ({ index, attributes: { position } }: THREE.BufferGeometry) => index?.count ?? position.count;
const chunksOf = (geometry: THREE.BufferGeometry) => Math.ceil(cornersOf(geometry) / CORNERS);
/** What is another once a mesh has come, or its dyes have been written anew, or it is that of another who has the same code. */
const stampOf = (geometry: THREE.BufferGeometry) => {
  const { dye, surface } = geometry.attributes;
  return [cornersOf(geometry), (dye as THREE.BufferAttribute).version, dye.getX(0), dye.getY(0), dye.getZ(0), surface.getX(0)];
};

/** Writes a mesh, corner by corner, from the chunk `first` on. Says how far from its origin the farthest one is. */
function paint(data: Uint16Array, first: number, geometry: THREE.BufferGeometry): number {
  const { index, attributes: { position, normal, dye, surface, skinIndex } } = geometry, plane = CORNERS * 4;
  let reach = 0;
  for (let i = 0; i < cornersOf(geometry); i++) {
    const v = index ? index.getX(i) : i;
    let at = (first + Math.floor(i / CORNERS)) * PLANES * plane + (i % CORNERS) * 4;
    for (const [from, last] of [[position, skinIndex.getX(v)], [normal, surface.getY(v)], [dye, surface.getX(v)]] as const) {
      data[at] = half(from.getX(v));
      data[at + 1] = half(from.getY(v));
      data[at + 2] = half(from.getZ(v));
      data[at + 3] = half(last);
      at += plane;
    }
    reach = Math.max(reach, Math.hypot(position.getX(v), position.getY(v), position.getZ(v)));
  }
  return reach;
}
