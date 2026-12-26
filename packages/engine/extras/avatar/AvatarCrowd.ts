// Many ghosts on the street, drawn together: one mesh for each level of detail, whose instances are people, one
// for their shadows and one for their veils. So a crowd costs a handful of draws however many are in it, and
// somebody far off is drawn with fewer particles than somebody near.
//
// A level is a subset of the particles of a whole cloud (./AvatarGhost), taken evenly from each kind and kept
// in the order they are drawn in, each particle a little bigger and brighter for those left out: a cloud seen
// from afar shines as much as it would whole. Each person's instance carries what their own mesh would read
// from its `userData`, packed into eleven vectors (`CROWD_STRIDE`).
//
// Each frame `draw` takes the ghosts that stand on the street, leaves out those the camera does not see or that
// are too far off, gives each a level by its distance (with some room before it changes back, so that nobody
// flickers between two), and writes them densely, the farthest first, since what is in front is drawn over
// what is behind.

import * as THREE from 'three/webgpu';
import type { Avatar } from './Avatar';
import { crowdParticleMaterial, seedParticles, GHOST_SCALE, KIND } from './AvatarGhost';
import { contactGeometry, crowdMaterials } from './AvatarMaterial';
import { land } from '../world/relief';
import { gone } from '../world/streetDistance';

/** Numbers in one person's record of the particles' instances. */
export const CROWD_STRIDE = 44;
/** In the records of the shadows and the veils. */
const CONTACT_STRIDE = 8;
const AURA_STRIDE = 12;

/** Each level: how many particles a cloud has in it, and the farthest it is used at, in metres. */
export const CROWD_LEVELS = [
  { particles: Infinity, upTo: 14 },
  { particles: 2000, upTo: 40 },
  { particles: 600, upTo: 110 },
  { particles: 180, upTo: Infinity },
] as const;
/** A person goes back to a nearer level only this much inside its edge. */
const RETURN = 0.85;
/** Past this the veil is gone (./AvatarMaterial fades it out from 12 to 36 m). */
const AURA_GONE = 37;
/** The least of each kind of particle a level keeps: the eyes stay two eyes. */
const LEAST: Record<number, number> = { [KIND.EYES]: 24, [KIND.LEFT]: 12, [KIND.RIGHT]: 12, [KIND.HEART]: 8, [KIND.PLUME]: 1 };
/** A sphere round a cloud, in the cloud's own axes (as the whole field's bound in ./AvatarGhost), for culling. */
const BOUND_CENTER = new THREE.Vector3(0, 1.25, 0);
const BOUND_RADIUS = 3.8 * GHOST_SCALE;

/** The level `distance` metres from the eye takes, for somebody who had `was` (-1 if they had none). */
export function crowdLevel(distance: number, was: number): number {
  let level = CROWD_LEVELS.findIndex((each) => distance <= each.upTo);
  // Going nearer, keep the farther level until well inside the nearer one's edge.
  if (was > level && distance > CROWD_LEVELS[level].upTo * RETURN) level = was;
  return level;
}

/**
 * Which particles of a whole cloud a level of `count` keeps, in the order they are drawn, and for each how much
 * of its kind was left out (the kind's whole count over what is kept). `kinds` is the kind of every particle.
 */
export function crowdSubset(kinds: ArrayLike<number>, count: number): { keep: number[]; thinned: number[] } {
  const total = kinds.length;
  const byKind = new Map<number, number[]>();
  for (let i = 0; i < total; i++) {
    const kind = kinds[i];
    if (!byKind.has(kind)) byKind.set(kind, []);
    byKind.get(kind)!.push(i);
  }
  const chosen = new Map<number, number>();
  for (const [kind, members] of byKind) {
    const share = Math.round((members.length * count) / total);
    const take = Math.min(members.length, Math.max(share, LEAST[kind] ?? 1));
    const thin = members.length / take;
    // Evenly through the kind, so a prefix of the plume's ages and of a hand's shape both stay spread out.
    for (let j = 0; j < take; j++) chosen.set(members[Math.floor(j * thin)], thin);
  }
  const keep = [...chosen.keys()].sort((a, b) => a - b);
  return { keep, thinned: keep.map((i) => chosen.get(i)!) };
}

/** The geometry of one level: four corners for each particle it keeps, with that particle's seeds on each. */
function levelGeometry(count: number): THREE.InstancedBufferGeometry {
  const { source, style } = seedParticles();
  const kinds = Array.from({ length: source.length / 4 }, (_, i) => source[i * 4 + 3]);
  const { keep, thinned } = crowdSubset(kinds, Math.min(count, kinds.length));
  const corners = [-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0];
  const position = new Float32Array(keep.length * 12);
  const seeded = new Float32Array(keep.length * 16);
  const styled = new Float32Array(keep.length * 16);
  const index = new Uint32Array(keep.length * 6);
  keep.forEach((particle, n) => {
    // Bigger and brighter by as much as was left out, so that the level gives off the light of the whole:
    // a quarter of it as size (which is squared on the screen) and the rest as strength.
    const thin = thinned[n];
    for (let c = 0; c < 4; c++) {
      position.set(corners.slice(c * 3, c * 3 + 3), n * 12 + c * 3);
      seeded.set(source.subarray(particle * 4, particle * 4 + 4), n * 16 + c * 4);
      const at = n * 16 + c * 4;
      styled.set(style.subarray(particle * 4, particle * 4 + 4), at);
      styled[at] *= thin ** 0.25;
      styled[at + 1] *= thin ** 0.5;
    }
    index.set([0, 1, 2, 0, 2, 3].map((corner) => n * 4 + corner), n * 6);
  });
  const geometry = new THREE.InstancedBufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(position, 3));
  geometry.setAttribute('source', new THREE.BufferAttribute(seeded, 4));
  geometry.setAttribute('style', new THREE.BufferAttribute(styled, 4));
  geometry.setIndex(new THREE.BufferAttribute(index, 1));
  return geometry;
}

/** A shape, drawn once for each of up to some number of instances whose records are `stride` numbers under the names `names`. */
class Batch {
  readonly mesh: THREE.Mesh<THREE.InstancedBufferGeometry, THREE.Material>;
  /** The records, written by whoever draws and then uploaded. */
  records = new Float32Array(0);
  #buffer: THREE.InstancedInterleavedBuffer | null = null;
  #capacity = 0;
  readonly #template: THREE.BufferGeometry;

  readonly stride: number;
  readonly names: string[];

  constructor(template: THREE.BufferGeometry, material: THREE.Material, stride: number, names: string[]) {
    this.#template = template;
    this.stride = stride;
    this.names = names;
    this.mesh = new THREE.Mesh(new THREE.InstancedBufferGeometry(), material);
    this.mesh.frustumCulled = false;
    this.reserve(1);
    this.show(0);
  }

  /** Has room for at least `count` records. Growing makes a new geometry: a buffer on the GPU never changes its size. */
  reserve(count: number): void {
    if (count <= this.#capacity) return;
    const capacity = Math.max(8, 2 ** Math.ceil(Math.log2(count)));
    const geometry = new THREE.InstancedBufferGeometry();
    for (const [name, attribute] of Object.entries(this.#template.attributes)) geometry.setAttribute(name, attribute);
    geometry.setIndex(this.#template.index);
    const records = new Float32Array(capacity * this.stride);
    records.set(this.records);
    this.#buffer = new THREE.InstancedInterleavedBuffer(records, this.stride).setUsage(THREE.DynamicDrawUsage);
    this.names.forEach((name, i) => geometry.setAttribute(name, new THREE.InterleavedBufferAttribute(this.#buffer!, 4, i * 4)));
    this.mesh.geometry.dispose();
    this.mesh.geometry = geometry;
    this.records = records;
    this.#capacity = capacity;
  }

  /** Draws the first `count` records, which were just written. */
  show(count: number): void {
    this.mesh.geometry.instanceCount = count;
    this.mesh.visible = count > 0;
    if (count === 0) return;
    const buffer = this.#buffer!;
    buffer.clearUpdateRanges();
    buffer.addUpdateRange(0, count * this.stride);
    buffer.needsUpdate = true;
  }

  dispose(): void {
    this.mesh.geometry.dispose();
  }
}

/** What the crowd keeps of one person between frames. */
interface Member {
  level: number;
  distance: number;
}

const names = (prefix: string, count: number) => Array.from({ length: count }, (_, i) => `${prefix}${i}`);
const frustum = new THREE.Frustum();
const viewProjection = new THREE.Matrix4();
const sphere = new THREE.Sphere();
const at = new THREE.Vector3();
const axis = new THREE.Vector3();

export class AvatarCrowd {
  /** Put this in the street's scene. */
  readonly object = new THREE.Group();
  /** How many people each level drew in the last frame, the nearest level first. */
  readonly drawn = CROWD_LEVELS.map(() => 0);
  readonly #levels: Batch[];
  readonly #contacts: Batch;
  readonly #auras: Batch;
  readonly #members = new Map<Avatar, Member>();
  readonly #sorted: Avatar[][] = CROWD_LEVELS.map(() => []);

  constructor() {
    const particles = crowdParticleMaterial();
    this.#levels = CROWD_LEVELS.map(({ particles: count }) => new Batch(levelGeometry(count), particles, CROWD_STRIDE, names('crowd', 11)));
    const { aura, contact } = crowdMaterials();
    this.#contacts = new Batch(contactGeometry(), contact, CONTACT_STRIDE, names('crowdContact', 2));
    this.#auras = new Batch(new THREE.PlaneGeometry(1.28, 2.2), aura, AURA_STRIDE, names('crowdAura', 3));
    // Drawn in the order they are put in: the shadows on the ground, then the clouds from the farthest level to
    // the nearest, and last the veils, whose light only adds.
    this.object.add(this.#contacts.mesh, ...[...this.#levels].reverse().map((level) => level.mesh), this.#auras.mesh);
    this.object.name = 'crowd';
  }

  /**
   * A mesh for each batch, with the batch's own geometry and material, for ../systems/ClientStage's `keep` to build
   * before anybody is drawn: the shaders, and the geometry itself, which is never disposed of while the page lives
   * and so would otherwise stay behind from whoever was drawn first. A spare is never drawn itself.
   */
  spares(): THREE.Object3D[] {
    return [...this.#levels, this.#contacts, this.#auras].map((batch) => new THREE.Mesh(batch.mesh.geometry, batch.mesh.material));
  }

  /**
   * Draws `people`, the ghosts that stand on the street and are to be seen, from `camera`.
   * Those farther than `far` across the ground are left out, and they fade out just before.
   */
  draw(people: Iterable<Avatar>, camera: THREE.Camera, far: number): void {
    camera.updateWorldMatrix(true, false);
    viewProjection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    frustum.setFromProjectionMatrix(viewProjection, camera.coordinateSystem, camera.reversedDepth);
    const eye = camera.getWorldPosition(new THREE.Vector3());
    const seen = new Set<Avatar>();
    for (const list of this.#sorted) list.length = 0;
    let contacts = 0;
    let auras = 0;
    for (const avatar of people) {
      const { points } = avatar.ghost!;
      points.updateWorldMatrix(true, false);
      sphere.center.copy(BOUND_CENTER).applyMatrix4(points.matrixWorld);
      sphere.center.y += avatar.stands - land.under.value;
      sphere.radius = BOUND_RADIUS;
      if (Math.hypot(sphere.center.x - eye.x, sphere.center.z - eye.z) > far + sphere.radius) continue;
      if (!frustum.intersectsSphere(sphere)) continue;
      const distance = sphere.center.distanceTo(eye);
      const member = this.#members.get(avatar) ?? { level: -1, distance };
      member.level = crowdLevel(distance, member.level);
      member.distance = distance;
      this.#members.set(avatar, member);
      seen.add(avatar);
      this.#sorted[member.level].push(avatar);
      this.#contacts.reserve(contacts + 1);
      this.#writeContact(avatar, contacts++, 1 - gone(Math.hypot(sphere.center.x - eye.x, sphere.center.z - eye.z), far));
      if (distance < AURA_GONE) {
        this.#auras.reserve(auras + 1);
        this.#writeAura(avatar, auras++);
      }
    }
    for (const avatar of this.#members.keys()) if (!seen.has(avatar)) this.#members.delete(avatar);
    this.#levels.forEach((batch, level) => {
      const list = this.#sorted[level];
      // The farthest first: what is in front is drawn over what is behind.
      list.sort((a, b) => this.#members.get(b)!.distance - this.#members.get(a)!.distance);
      batch.reserve(list.length);
      list.forEach((avatar, i) => this.#writeCloud(avatar, batch.records, i * CROWD_STRIDE));
      batch.show(list.length);
      this.drawn[level] = list.length;
    });
    this.#contacts.show(contacts);
    this.#auras.show(auras);
  }

  /** How many people were drawn in the last frame. */
  get members(): number {
    return this.#members.size;
  }

  /** One person's cloud, as ./AvatarGhost's `crowdParticleMaterial` reads it. */
  #writeCloud(avatar: Avatar, out: Float32Array, at: number): void {
    const ghost = avatar.ghost!;
    const { data } = ghost;
    const world = ghost.points.matrixWorld.elements;
    const head = data.head.elements;
    const hx = head[12], hy = head[13], hz = head[14];
    // The cloud's axes in the world, and where its head is there.
    const wx = world[0] * hx + world[4] * hy + world[8] * hz + world[12];
    const wy = world[1] * hx + world[5] * hy + world[9] * hz + world[13];
    const wz = world[2] * hx + world[6] * hy + world[10] * hz + world[14];
    const headWorld = [wx, wy, wz];
    for (let c = 0; c < 3; c++) {
      out[at + c * 4] = world[c * 4];
      out[at + c * 4 + 1] = world[c * 4 + 1];
      out[at + c * 4 + 2] = world[c * 4 + 2];
      out[at + c * 4 + 3] = headWorld[c];
    }
    // The head's turn, and the left palm from the head.
    const left = [data.left.x - hx, data.left.y - hy, data.left.z - hz];
    for (let c = 0; c < 3; c++) {
      out[at + 12 + c * 4] = head[c * 4];
      out[at + 12 + c * 4 + 1] = head[c * 4 + 1];
      out[at + 12 + c * 4 + 2] = head[c * 4 + 2];
      out[at + 12 + c * 4 + 3] = left[c];
    }
    // The wake, and the right palm from the head.
    const right = [data.right.x - hx, data.right.y - hy, data.right.z - hz];
    [data.nearWake, data.midWake, data.farWake].forEach((wake, c) => {
      out[at + 24 + c * 4] = wake.x;
      out[at + 24 + c * 4 + 1] = wake.y;
      out[at + 24 + c * 4 + 2] = wake.z;
      out[at + 24 + c * 4 + 3] = right[c];
    });
    out[at + 36] = data.tint.r;
    out[at + 37] = data.tint.g;
    out[at + 38] = data.tint.b;
    out[at + 39] = data.clock;
    out[at + 40] = data.accent.r;
    out[at + 41] = data.accent.g;
    out[at + 42] = data.accent.b;
    out[at + 43] = avatar.stands;
  }

  /** One person's shadow, of which `left` is still there: where it lies and how big it is, its tint and how strong it is. */
  #writeContact(avatar: Avatar, i: number, left: number): void {
    const contact = avatar.contact!;
    contact.updateWorldMatrix(false, false);
    at.setFromMatrixPosition(contact.matrixWorld);
    const out = this.#contacts.records, o = i * CONTACT_STRIDE;
    const tint = contact.userData.tint as THREE.Color;
    out.set([at.x, at.y, at.z, contact.scale.x, tint.r, tint.g, tint.b, contact.userData.strength as number * left], o);
  }

  /** One person's veil: its centre and scale, the way up it reaches (with its length), how high the land is that they stand on, and its tint. */
  #writeAura(avatar: Avatar, i: number): void {
    const aura = avatar.aura!;
    aura.updateWorldMatrix(true, false);
    at.setFromMatrixPosition(aura.matrixWorld);
    axis.setFromMatrixColumn(aura.matrixWorld, 1);
    const out = this.#auras.records, o = i * AURA_STRIDE;
    const tint = aura.userData.tint as THREE.Color;
    out.set([at.x, at.y, at.z, aura.userData.scale as number, axis.x, axis.y, axis.z, avatar.stands, tint.r, tint.g, tint.b, 0], o);
  }

  dispose(): void {
    for (const batch of [...this.#levels, this.#contacts, this.#auras]) batch.dispose();
  }
}
