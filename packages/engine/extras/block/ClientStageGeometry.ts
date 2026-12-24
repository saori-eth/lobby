// The outside stage's one index of solids. A handle identifies an instance for
// its lifetime. Visible instances get fresh, dense GPU slots as the view changes.
import * as T from 'three/webgpu';
import { LooseOctree, type SpatialHandle } from '../world/LooseOctree';
import { MIRRORED, ShapeGeometry, reflected } from './ClientShapeGeometry';
import type { Shape } from './ExteriorShapes';
import { fogNear } from '../world/fog';
import { land } from '../world/relief';

export interface StageHit {
  host: string;
  instance: number;
  distance: number;
  point: T.Vector3;
}

export interface StageHandle {
  /** Move the origin and replace the clipping box, both in world coordinates. */
  move(origin: T.Vector3, box: T.Box3): void;
  remove(): void;
}

/**
 * Which pixels a level of detail of a building has, of all: every one from 0 to 1. All of its solids share the one object, and
 * nothing else does: `update` and `cut` are the stage's own notes on the level, made once in an update.
 */
export interface Coverage { start: number; end: number; update?: number; cut?: boolean }

interface Entry {
  host: string;
  instance: number;
  clip: T.Box3;
  matrix: T.Matrix4;
  coverage: Coverage;
  /** Whether it sticks out of its box, which cuts it off. */
  out: boolean;
  source: { shape: Shape; batch: Batch; geometry: T.BufferGeometry; taper: readonly [base: number, top: number] };
  /** How high its block stands. */
  stands: number;
  /** Whether it has been taken away. */
  gone?: boolean;
  /** The search that last found it in view. */
  seen: number;
}

/** The instances of a template that one of the two materials draws. */
interface Part {
  /** What is drawn: the template and its reflection, and what `FIELDS` says of each instance. */
  drawn: T.InstancedBufferGeometry;
  visible: Entry[];
  /** The instances in the buffer of `mesh`, in their order. */
  written: Entry[];
  buffer?: T.InstancedInterleavedBuffer;
  /** When its nearest instance was come upon, among all parts. */
  turn: number;
  mesh?: T.Mesh;
}

interface Batch {
  bytes: number;
  references: number;
  /**
   * What stands whole, and what is cut (`facadeMaterial`). Boxes are nearly all there is to see, and the two are worth a draw call each. Of
   * anything else all is drawn as if it were cut, which looks the same, as soon as one of it is.
   */
  parts: [whole: Part, cut: Part];
  boxes: boolean;
}

interface Owner {
  add(object: T.Object3D): void;
  remove(object: T.Object3D): void;
}

/** Whether two lists hold the same instances in the same order. */
const same = (a: readonly Entry[], b: readonly Entry[]) => a.length === b.length && a.every((entry, i) => entry === b[i]);

/** How high a block stands, by its box. */
const standsAt = ({ min, max }: T.Box3): number => land.stands({ min, size: { x: max.x - min.x, z: max.z - min.z } });

/** How far a shape may be out of its box by rounding, in metres, and still count as within it. */
const SLACK = 0.002;

/** Which plane of a frustum is the far one. */
const FAR = 4;

/**
 * While the camera moves, what is in view is looked for in a view this much wider and higher, and so many metres larger on every side, and that holds
 * until the camera sees past it. So a walk or a turn does not have every solid of the street looked at for every picture.
 */
const WIDER = 1.16, AROUND = 2;
const WIDENED = new T.Matrix4().makeScale(1 / WIDER, 1 / WIDER, 1);

/**
 * What the material (./OutsideMaterial) is told of each instance, and in how many numbers: the rows of its matrix, the box that cuts it off
 * with the two ends of its coverage, its colour and finish, and how wide a drum is at its lower and its upper end. It is one buffer.
 */
const FIELDS = { rowX: 4, rowY: 4, rowZ: 4, blockLow: 4, blockHigh: 4, finish: 4, taper: 2 };
const STRIDE = Object.values(FIELDS).reduce((sum, size) => sum + size);

export class StageGeometry {
  readonly #owner: Owner;
  readonly #materials: readonly [whole: T.Material, cut: T.Material];
  readonly #templates = new ShapeGeometry();
  /** By the template they are drawn from. */
  readonly #batches = new Map<T.BufferGeometry, Batch>();
  /** How many instances are picked by a template. */
  readonly #picked = new Map<T.BufferGeometry, number>();
  readonly #tree = new LooseOctree<Entry>();
  readonly #frustum = new T.Frustum();
  readonly #clip = new T.Matrix4();
  readonly #last = new T.Matrix4();
  /** What has come since what is in view was looked for, and whether some of that is gone. */
  readonly #came: Entry[] = [];
  #gone = false;
  /** What was found, the near before the far. It may have no pixel to show right now. */
  readonly #found: Entry[] = [];
  readonly #below = new T.Frustum();
  readonly #eye = new T.Vector3();
  readonly #corner = new T.Vector3();
  /** Where the camera was when what is in view was looked for, whether that was in a wider view, and whether the ground was looked into. */
  readonly #from = new T.Vector3();
  #wide = false;
  #around = 0;
  /**
   * THE BLOCKS STAND AS HIGH AS THE LAND HAS THEM (../world/relief), and what is looked for in here is looked for as it stands: `#view` is the camera as high over the middle of the world as
   * it is drawn, and all that is in the tree is there as high as its block. `#over` is how high the camera is over the ground, `#version` which land that was, and `#places` puts each instance anew.
   */
  readonly #view = new T.PerspectiveCamera();
  readonly #places = new Set<() => void>();
  #over = 0;
  #version = 0;
  #down = false;
  /** For how many updates the camera has been moving. */
  #moving = 0;
  readonly #shrunk = new T.Box3();
  #fog = NaN;
  #update = 0;
  readonly #drawn = new Set<string>();
  #dirty = true;
  /** Whether reflections are drawn right now: never from as high up as the ground mirrors nothing any more. */
  #mirrored = true;

  /** Whether the ground mirrors what stands on it. */
  mirrors = true;

  /** The reflections are the second half of every shape's triangles (`reflected`). */
  #half(drawn: T.BufferGeometry): void {
    drawn.setDrawRange(0, this.#mirrored ? Infinity : drawn.index!.count / 2);
  }

  /** Geometry and instance buffer bytes only, and how many times what is in view has been looked for. */
  readonly stats = { drawn: 0, allocated: 0, active: 0, searches: 0 };

  constructor(owner: Owner, whole: T.Material, cut = whole) {
    this.#owner = owner;
    this.#materials = [whole, cut];
  }

  spares(): T.Mesh[] {
    return this.#materials.map((material) => {
      const geometry = reflected(new T.BoxGeometry());
      instances(geometry, 1);
      return new T.Mesh(geometry, material);
    });
  }

  get size() { return this.#tree.size; }

  instance(host: string, instance: number, shape: Shape, origin: T.Vector3, box: T.Box3,
    full: boolean, coverage: Coverage): StageHandle {
    const { geometry, matrix, drawn: template, taper } = this.#templates.place(shape, origin, full);
    let batch = this.#batches.get(template);
    if (!batch) {
      const part = (): Part => {
        const drawn = reflected(template);
        this.#half(drawn);
        return { drawn, visible: [], written: [], turn: 0 };
      };
      const parts: Batch['parts'] = [part(), part()];
      const [{ drawn }] = parts;
      const bytes = drawn.attributes.position.array.byteLength + drawn.index!.array.byteLength;
      batch = { bytes, parts, references: 0, boxes: template.name === 'box' };
      this.#batches.set(template, batch);
    }
    batch.references++;
    this.#picked.set(geometry, (this.#picked.get(geometry) ?? 0) + 1);
    return this.#track({ host, instance, clip: box.clone(), matrix, coverage, out: false, source: { batch, shape, geometry, taper }, seen: 0, stands: 0 }, origin);
  }

  #track(entry: Entry, origin: T.Vector3): StageHandle {
    const { source, matrix, clip } = entry;
    const offset = new T.Vector3().setFromMatrixPosition(matrix).sub(origin);
    let spatial: SpatialHandle | undefined;
    let removed = false;
    const move = (next: T.Vector3, box: T.Box3) => {
      if (removed) return;
      this.#dirty = true;
      at.copy(next);
      place(next, box);
    };
    const place = (next: T.Vector3, box: T.Box3) => {
      matrix.setPosition(next.x + offset.x, next.y + offset.y, next.z + offset.z);
      clip.copy(box);
      const bounds = source.geometry.boundingBox!.clone().applyMatrix4(matrix);
      entry.out = !clip.containsBox(this.#shrunk.copy(bounds).expandByScalar(-SLACK));
      bounds.intersect(clip);
      entry.stands = standsAt(clip);
      if (!bounds.isEmpty()) bounds.translate(this.#corner.set(0, entry.stands, 0));
      if (bounds.isEmpty()) {
        spatial?.remove();
        spatial = undefined;
      } else if (spatial) spatial.move(bounds);
      else spatial = this.#tree.insert(entry, bounds);
    };
    place(origin, clip);
    const at = origin.clone(), again = () => place(at, clip);
    this.#places.add(again);
    this.#came.push(entry);
    return {
      move,
      remove: () => {
        if (removed) return;
        removed = true;
        spatial?.remove();
        this.#places.delete(again);
        this.#gone = entry.gone = true;
        source.batch.references--;
        this.#picked.set(source.geometry, this.#picked.get(source.geometry)! - 1);
      },
    };
  }

  /** Exact triangle test after the broad phase. A clipped front face must not
   * hide a later valid intersection. Pick the dominant level during a fade. The ray is one as it is drawn, and
   * what it meets is a place on the plain. */
  raycast(ray: T.Ray, near = 0, far = Infinity): StageHit | undefined {
    const caster = new T.Raycaster(ray.origin.clone().setY(ray.origin.y + land.under.value), ray.direction.clone().normalize(), near, far);
    const hits: T.Intersection[] = [];
    let best: StageHit | undefined;
    let probe: T.Mesh | undefined;
    this.#tree.raycast(caster.ray, near, far, ({ host, instance, source, clip, coverage, matrix, stands }, enter) => {
      if (enter > caster.far || coverage.start > .5 || coverage.end <= .5) return;
      const { geometry } = source;
      probe ??= new T.Mesh(geometry, this.#materials[0]);
      probe.geometry = geometry;
      probe.matrixWorld.copy(matrix).elements[13] += stands;
      hits.length = 0;
      probe.raycast(caster, hits);
      for (const { point, distance } of hits) {
        point.y -= stands;
        if (distance > caster.far || !clip.containsPoint(point)) continue;
        best = { host, instance, point, distance };
        caster.far = distance;
      }
    });
    return best;
  }

  /** One pass after the camera and exterior levels settle, before either scene is drawn. */
  update(seen: T.PerspectiveCamera, changed: boolean): void {
    if (this.#version !== land.version) {
      this.#version = land.version;
      this.#dirty = true;
      for (const place of this.#places) place();
    }
    const camera = this.#view, under = land.under.value;
    camera.matrixWorld.copy(seen.matrixWorld).elements[13] += under;
    camera.matrixWorldInverse.copy(camera.matrixWorld).invert();
    camera.projectionMatrix.copy(seen.projectionMatrix);
    [camera.far, camera.coordinateSystem] = [seen.far, seen.coordinateSystem];
    (camera as unknown as { _reversedDepth: boolean })._reversedDepth = seen.reversedDepth;
    this.#clip.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    const eye = this.#eye.setFromMatrixPosition(camera.matrixWorld);
    this.#over = eye.y - under;
    const mirrored = this.mirrors && this.#over < MIRRORED;
    if (mirrored !== this.#mirrored) {
      this.#mirrored = mirrored;
      this.#dirty = true;
      for (const { parts } of this.#batches.values()) for (const { drawn } of parts) this.#half(drawn);
    }
    this.#moving = this.#clip.equals(this.#last) ? 0 : this.#moving + 1;
    this.#last.copy(this.#clip);
    const looksDown = camera.matrixWorld.elements[9];
    // Once the camera stands still, what is just out of view is left out again.
    const holds = (this.#wide ? this.#moving > 0 && (looksDown <= 0.02 || this.#down) && this.#covers(camera, eye) : !this.#moving);
    const others = this.#dirty || this.#gone || this.#came.length > 0;
    if (holds && !others && !changed && this.#fog === fogNear.value) return;
    this.#fog = fogNear.value;
    // A part that shows the same instances as before is left as it is, unless one of them stands elsewhere or passes from one drawing to another.
    const moved = this.#dirty;
    // Buildings that pass from one drawing to another are among what was found already.
    if (!holds || this.#dirty) this.#search(camera);
    else if (others) this.#amend();
    this.#dirty = this.#gone = false;
    this.#came.length = 0;
    this.#drawn.clear();
    for (const { parts } of this.#batches.values()) for (const part of parts) part.visible.length = 0;
    const now = ++this.#update;
    let parts = 0;
    for (const entry of this.#found) {
      const { coverage, clip, source: { batch } } = entry;
      if (coverage.start >= coverage.end) continue;
      if (coverage.update !== now) {
        coverage.update = now;
        this.#drawn.add(entry.host);
        coverage.cut = coverage.start > 0 || coverage.end < 1 || this.#dissolves(clip);
      }
      const part = batch.parts[entry.out || coverage.cut ? 1 : 0];
      if (part.visible.push(entry) === 1) part.turn = ++parts;
    }

    for (const { boxes, parts: [whole, cut] } of this.#batches.values()) {
      if (boxes || !whole.visible.length || !cut.visible.length) continue;
      const { visible } = whole;
      for (const entry of cut.visible) visible.push(entry);
      whole.visible = cut.visible;
      whole.visible.length = 0;
      cut.visible = visible;
      cut.turn = Math.min(whole.turn, cut.turn);
    }

    const stats = this.stats;
    stats.drawn = this.#drawn.size;
    stats.active = stats.allocated = 0;
    for (const [template, batch] of this.#batches) {
      if (!batch.references) {
        for (const part of batch.parts) {
          this.#discard(part);
          part.drawn.dispose();
        }
        this.#batches.delete(template);
        // One that is picked by, too, goes below.
        if (!this.#picked.has(template)) this.#templates.release(template);
        continue;
      }
      for (const [i, part] of batch.parts.entries()) {
        const count = part.visible.length;
        if (count) {
          if (moved || (changed && i === 1) || !same(part.visible, part.written)) this.#write(part, this.#materials[i], batch.references);
          part.mesh!.renderOrder = part.turn / 1e6 - 1;
          stats.active += batch.bytes + STRIDE * 4 * count;
        } else if (part.mesh) {
          part.mesh.visible = false;
          part.written.length = 0;
        }
        if (part.buffer) stats.allocated += batch.bytes + part.buffer.array.byteLength;
      }
    }
    if (others) for (const [geometry, count] of this.#picked) {
      if (count) continue;
      this.#picked.delete(geometry);
      if (!this.#batches.has(geometry)) this.#templates.release(geometry);
    }
  }

  /** Finds what is in view and what the ground shows of it. What is near comes first, the instances of a part and the parts alike: what it hides then costs no shading. */
  #search(camera: T.PerspectiveCamera): void {
    const eye = this.#from.copy(this.#eye), found = this.#found, now = ++this.stats.searches, m = camera.matrixWorld.elements;
    this.#wide = this.#moving > 1;
    const around = this.#around = this.#wide ? AROUND : 0;
    this.#clip.copy(camera.projectionMatrix);
    if (this.#wide) this.#clip.premultiply(WIDENED);
    this.#frustum.setFromProjectionMatrix(this.#clip.multiply(camera.matrixWorldInverse), camera.coordinateSystem, camera.reversedDepth);
    // The far plane swings out by more than that as the camera turns, and nothing is as far as it.
    if (this.#wide) this.#frustum.planes.forEach((plane, i) => { plane.constant += i === FAR ? camera.far / 2 : around; });
    found.length = 0;
    const find = (entry: Entry) => {
      if (entry.seen === now) return;
      entry.seen = now;
      found.push(entry);
    };
    this.#tree.visible(this.#frustum, eye, find);
    // Looking down, the ground shows what stands above the picture: whatever the same view would see that is
    // turned over at the ground, as far as the ground mirrors.
    this.#down = this.#mirrored && m[9] > (this.#wide ? -0.05 : 0.02);
    if (!this.#down) return;
    // Each block is turned over at the ground that it stands on, which may be higher or lower than that under the eye.
    const ground = eye.y - this.#over, apart = land.apart(eye.x, eye.z, MIRRORED + around);
    for (const [i, plane] of this.#frustum.planes.entries()) {
      const { normal, constant } = this.#below.planes[i].copy(plane);
      this.#below.planes[i].constant = constant + 2 * (normal.y * ground + Math.abs(normal.y) * apart);
      normal.y *= -1;
    }
    this.#below.planes[FAR].setComponents(m[8], 0, m[10], (MIRRORED + around) * Math.hypot(m[8], m[10]) - m[8] * m[12] - m[10] * m[14]);
    this.#tree.visible(this.#below, eye, find);
  }

  /** Has what was found be without what is gone, and with what has come into the view that was looked through. A street that is still loading is so not looked through for every building. */
  #amend(): void {
    const found = this.#found;
    if (this.#gone) {
      let kept = 0;
      for (const entry of found) if (!entry.gone) found[kept++] = entry;
      found.length = kept;
    }
    for (const entry of this.#came) {
      if (entry.gone) continue;
      const bounds = this.#shrunk.copy(entry.source.geometry.boundingBox!).applyMatrix4(entry.matrix).intersect(entry.clip);
      if (!bounds.isEmpty() && bounds.translate(this.#corner.set(0, entry.stands, 0)) && (this.#frustum.intersectsBox(bounds) || (this.#down && this.#below.intersectsBox(bounds)))) found.push(entry);
    }
  }

  /** Whether all that the camera sees is in the view that was last looked through: its eye is, and the four corners of its picture as far off as it sees. */
  #covers(camera: T.PerspectiveCamera, eye: T.Vector3): boolean {
    if (this.#from.distanceToSquared(eye) > AROUND * AROUND) return false;
    const { planes } = this.#frustum, m = camera.projectionMatrix.elements, corner = this.#corner;
    for (const plane of planes) if (plane.distanceToPoint(eye) < 0) return false;
    for (let i = 0; i < 4; i++) {
      corner.set(((i & 1 ? 1 : -1) + m[8]) / m[0], ((i & 2 ? 1 : -1) + m[9]) / m[5], -1).multiplyScalar(camera.far).applyMatrix4(camera.matrixWorld);
      for (const plane of planes) if (plane.distanceToPoint(corner) < 0) return false;
    }
    return true;
  }

  /** Whether the fog or the end of what the ground mirrors runs through a block's box, so that single pixels of it are left out, or would before what is in view is looked for again. */
  #dissolves({ min, max }: T.Box3): boolean {
    const eye = this.#from, around = this.#around;
    const near = Math.hypot(Math.max(min.x - eye.x, 0, eye.x - max.x), Math.max(min.z - eye.z, 0, eye.z - max.z));
    const far = Math.hypot(Math.max(max.x - eye.x, eye.x - min.x), Math.max(max.z - eye.z, eye.z - min.z));
    return far + around > fogNear.value || (this.#mirrored && Math.hypot(near, this.#over) - around <= MIRRORED && Math.hypot(far, this.#over) + around >= MIRRORED);
  }

  #discard(part: Part): void {
    if (!part.mesh) return;
    this.#owner.remove(part.mesh);
    // The renderer lets go of all it has made for it.
    part.mesh.dispose();
    part.mesh = part.buffer = undefined;
  }

  /** Puts what is visible of a part into its buffer, which has room for no more than four times `most`, all there are of the template. */
  #write(part: Part, material: T.Material, most: number): void {
    const { drawn: geometry, visible } = part;
    const count = visible.length;
    if (!part.buffer || part.buffer.count < count || part.buffer.count > 4 * most) {
      if (part.mesh) {
        this.#discard(part);
        // Release the old buffer before replacing it.
        geometry.dispose();
      }
      part.buffer = instances(geometry, T.MathUtils.ceilPowerOfTwo(count));
      part.mesh = new T.Mesh(geometry, material);
      part.mesh.frustumCulled = false;
      this.#owner.add(part.mesh);
    }
    const { buffer } = part, to = buffer.array;
    // The lists take turns, so that nothing is made and thrown away in each frame.
    part.visible = part.written;
    part.written = visible;
    part.mesh!.visible = true;
    geometry.instanceCount = count;
    let at = 0;
    for (const { source: { shape: { colour, finish }, taper }, matrix: { elements: m }, clip: { min, max }, coverage } of visible) {
      for (let row = 0; row < 3; row++) for (let column = 0; column < 4; column++) to[at++] = m[column * 4 + row];
      to[at++] = min.x; to[at++] = min.y; to[at++] = min.z; to[at++] = coverage.start;
      to[at++] = max.x; to[at++] = max.y; to[at++] = max.z; to[at++] = coverage.end;
      to[at++] = (colour >> 16) / 255; to[at++] = (colour >> 8 & 255) / 255; to[at++] = (colour & 255) / 255; to[at++] = finish;
      to[at++] = taper[0]; to[at++] = taper[1];
    }
    buffer.clearUpdateRanges();
    buffer.addUpdateRange(0, at);
    buffer.needsUpdate = true;
  }
}

/** Gives what is drawn a buffer with room for so many instances. */
function instances(geometry: T.InstancedBufferGeometry, room: number): T.InstancedInterleavedBuffer {
  const buffer = new T.InstancedInterleavedBuffer(new Float32Array(room * STRIDE), STRIDE);
  let at = 0;
  for (const [name, size] of Object.entries(FIELDS)) {
    geometry.setAttribute(name, new T.InterleavedBufferAttribute(buffer, size, at));
    at += size;
  }
  return buffer;
}
