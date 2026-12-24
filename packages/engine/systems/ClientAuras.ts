// The one-metre band around a nearby block. One rounded strip for the
// approach and one thin blue rim for the detailed exterior. Per block only
// the footprint and colour change. Neither drawing asks for any content.
import * as T from 'three/webgpu';
import { attribute, cameraPosition, mix, positionGeometry, smoothstep, varying, vec3, vec4 } from 'three/tsl';
import { CLOSE_DETAIL_M, KEEP_DETAIL_M } from '../entities/Exterior';
import { DOORSTEP_M } from '../extras/block/Doorstep';
import { land, raised } from '../extras/world/relief';
import { System } from './System';

const colors = {
  request: new T.Color('#ffb441'),
  build: new T.Color('#b487ff'),
  gpu: new T.Color('#ff579d'),
  ready: new T.Color('#4bf4aa'),
};

/** A cross-section is a row of [radius, height, brightness] stops. Emit the
 * offset from each corner separately so instances can share the same strip. */
function strip(indices: number[], first: number, steps: number, stops: number[][],
  vertex: (u: number, v: number, x: number, y: number, z: number, light: number) => void): void {
  const width = stops.length;
  for (let corner = 0; corner < 4; corner++) {
    const u = corner === 0 || corner === 3 ? 1 : 0;
    const v = corner < 2 ? 1 : 0;
    for (let step = 0; step <= steps; step++) {
      const angle = (corner + step / steps) * Math.PI / 2;
      for (const [r, height, light] of stops) {
        vertex(u, v, r * Math.cos(angle), height, r * Math.sin(angle), light);
      }
    }
  }
  const end = first + 4 * (steps + 1) * width;
  for (let i = first; i < end; i += width) {
    const next = i + width === end ? first : i + width;
    for (let k = 0; k < width - 1; k++) {
      indices.push(i+k, next+k, i+k+1, i+k+1, next+k, next+k+1);
    }
  }
}

function template() {
  const position: number[] = [], corners: number[] = [], indices: number[] = [];
  const band = (steps: number, detail: number, stops: number[][]) => {
    strip(indices, position.length / 3, steps, stops, (u, v, x, y, z, light) => {
      position.push(x, y, z);
      corners.push(u, v, light, detail);
    });
  };
  const d = DOORSTEP_M;
  band(8, 0, [
    [.025, 1.6, 0], [.025, .03, .38], [d - .12, .03, .15],
    [d - .04, .03, .88], [d, .03, .88], [d, .42, 0],
  ]);
  band(4, 1, [[.045, .04, .9], [.045, .13, .9], [.045, .45, 0]]);
  const geometry = new T.InstancedBufferGeometry();
  geometry.setAttribute('position', new T.Float32BufferAttribute(position, 3));
  geometry.setAttribute('corner', new T.Float32BufferAttribute(corners, 4));
  geometry.setIndex(indices);
  return geometry;
}

function material() {
  const surface = new T.NodeMaterial();
  surface.transparent = surface.forceSinglePass = true;
  surface.side = T.DoubleSide;
  surface.blending = T.AdditiveBlending;
  surface.fog = surface.depthWrite = false;
  const corner = attribute('corner', 'vec4');
  const bounds = attribute('footprint', 'vec4');
  const tint = attribute('aura', 'vec4');
  const base = bounds.xy.add(bounds.zw.mul(corner.xy));
  const place = positionGeometry.add(vec3(base.x, 0, base.y));
  surface.positionNode = place;
  raised(surface, land.below(bounds.xy.add(bounds.zw.div(2)) as T.Node<'vec2'>));
  // It says how far a block is with loading, which matters to whoever is about to walk in. From farther off the
  // building is the thing to see.
  const near = varying(mix(1, .3, smoothstep(5, 18, place.sub(cameraPosition).length())));
  const { r, g, b } = new T.Color('#39deff');
  const blue = vec3(r, g, b).mul(tint.w);
  const rgb = tint.rgb.mul(corner.w.oneMinus()).add(blue.mul(corner.w));
  surface.fragmentNode = vec4(rgb.mul(corner.z).mul(near), 1);
  return surface;
}

// A busy street normally fits in one batch. Keep the buffers across changes
// to the set of visible blocks, and upload only when the contents change.
const CAPACITY = 64;
class Batch {
  readonly mesh = new T.Mesh(template(), material());
  readonly bounds = new T.InstancedBufferAttribute(new Float32Array(4 * CAPACITY), 4);
  readonly tint = new T.InstancedBufferAttribute(new Float32Array(4 * CAPACITY), 4);
  #dirty = false;
  count = 0;

  constructor() {
    this.mesh.name = 'Block auras';
    this.mesh.frustumCulled = false;
    this.mesh.visible = false;
    this.mesh.geometry.setAttribute('footprint', this.bounds);
    this.mesh.geometry.setAttribute('aura', this.tint);
    this.mesh.geometry.instanceCount = 0;
  }

  add(x: number, z: number, width: number, depth: number, color: T.Color, full: boolean): void {
    const i = this.count++;
    const { bounds, tint } = this;
    if (bounds.getX(i) === x && bounds.getY(i) === z && bounds.getZ(i) === width && bounds.getW(i) === depth &&
        tint.getX(i) === Math.fround(color.r) && tint.getY(i) === Math.fround(color.g) &&
        tint.getZ(i) === Math.fround(color.b) && tint.getW(i) === Number(full)) return;
    bounds.setXYZW(i, x, z, width, depth);
    tint.setXYZW(i, color.r, color.g, color.b, Number(full));
    this.#dirty = true;
  }

  finish(): void {
    if (this.#dirty) this.bounds.needsUpdate = this.tint.needsUpdate = true;
    this.#dirty = false;
    this.mesh.geometry.instanceCount = this.count;
    this.mesh.visible = this.count > 0;
    this.count = 0;
  }
}

export class ClientAuras extends System {
  readonly #batches: Batch[] = [];
  readonly #frustum = new T.Frustum();
  readonly #matrix = new T.Matrix4();
  readonly #box = new T.Box3();
  #warming?: string;

  init(): void {
    const batch = this.#add();
    this.world.stage.keep(batch.mesh.clone());
  }

  #add(): Batch {
    const batch = new Batch();
    this.world.stage.add(batch.mesh);
    this.#batches.push(batch);
    return batch;
  }

  start(): void {
    this.world.interiors.on('pipelines', host => { this.#warming = host; });
    this.world.interiors.on('dropped', () => { this.#warming = undefined; });
  }

  #color(host: string): T.Color {
    const state = this.world.interiors.state(host);
    if (state === 'starting') return this.#warming === host ? colors.gpu : colors.build;
    return state === 'ready' || state === 'entered' ? colors.ready : colors.request;
  }

  postLateUpdate(): void {
    const { graphics, entities, outsides, interiors } = this.world;
    const { view } = graphics;
    const eye = view.position;
    let index = 0;
    let batch = this.#batches[index];
    if (!interiors.drawn) {
      this.#frustum.setFromProjectionMatrix(this.#matrix.multiplyMatrices(view.projectionMatrix, view.matrixWorldInverse),
        view.coordinateSystem, view.reversedDepth);
      for (const block of entities.blocks.values()) {
        const { min, size, host } = block;
        const full = outsides.level(host) === 2;
        const range = Math.min(graphics.viewDistance, full ? KEEP_DETAIL_M : CLOSE_DETAIL_M);
        this.#box.min.set(min.x, 0, min.z);
        this.#box.max.set(min.x + size.x, size.y, min.z + size.z);
        if (this.#box.distanceToPoint(eye) > range) continue;
        this.#box.max.y = 1.6;
        const up = land.rise(min.x + size.x / 2, min.z + size.z / 2);
        this.#box.min.y += up;
        this.#box.max.y += up;
        if (!this.#frustum.intersectsBox(this.#box.expandByScalar(DOORSTEP_M))) continue;
        if (batch.count === CAPACITY) batch = this.#batches[++index] ?? this.#add();
        batch.add(min.x, min.z, size.x, size.z, this.#color(host), full);
      }
    }
    for (const one of this.#batches) one.finish();
  }
}

declare module '../World' {
  interface Systems { auras: ClientAuras }
}
