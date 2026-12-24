// The light of the street as the materials read it: one texture of three boxes of cells around the camera (./lightGrid),
// which ../../systems/ClientLight has filled by workers. A surface looks up the cell just in front of it and has all
// the light that comes there: the glow of the signs, windows and lamps around, what their light does on its way from wall
// to wall, the open sky, and whether the moon is seen from there. It costs a wall one lookup a pixel, and the ground one flat
// one, or three far from the camera, however many lights and buildings there are, since all of the work is done before, once, off the frame.
//
// There is no branch in what the walls read: these lines are in the shaders that fill the picture, which have to be short (../block/OutsideMaterial).
//
// Where nothing is known yet, and past the last box, a surface stands in the open: the sky's light and the moon's, which
// together are what every surface of the street was lit by before there was any of this.

import { If, abs, clamp, float, int, max, mix, renderGroup, select, texture, texture3D, uniform, vec2, vec3, vec4 } from 'three/tsl';
import * as THREE from 'three/webgpu';
import { FULL, LAYERS, OPEN, RINGS, TILE } from './lightGrid';

type Float = THREE.Node<'float'>;
type Vec3 = THREE.Node<'vec3'>;

/** Over how many cells before its end one box gives way to the next. */
const FADE = 5;

/** What `write` needs of WebGPU, which three.js keeps to itself. */
interface WebGPU {
  /** WebGL has none. */
  device?: { queue: { writeTexture(to: { texture: unknown; origin: number[] }, bytes: Uint8Array<ArrayBuffer>, layout: { bytesPerRow: number; rowsPerImage: number }, size: number[]): void } };
  get(texture: THREE.Texture): { texture: unknown };
}

export class StreetLight {
  /** How many tiles each box has along x and along z. */
  readonly tiles: number;
  readonly texture: THREE.Data3DTexture;
  /** Where the camera is on the ground, and how far around it each box can be read, in metres. */
  readonly centre = uniform(new THREE.Vector2()).setGroup(renderGroup);
  readonly reach = uniform(new THREE.Vector3()).setGroup(renderGroup);
  /** The lowest layer of each box once more, one upon the other: the ground needs no other, and a flat texture is read for half as much. */
  readonly floor: THREE.DataArrayTexture;
  /** A tile on its way to WebGL, one for each box, since they differ in height, and its lowest layer. */
  readonly #carriers: THREE.Data3DTexture[];
  readonly #sheet: THREE.DataTexture;
  readonly #region = new THREE.Box3();
  readonly #to = new THREE.Vector3();

  constructor(tiles = 8) {
    this.tiles = tiles;
    const side = tiles * TILE;
    this.texture = volume(new Uint8Array(side * side * LAYERS * 4), side, LAYERS);
    this.texture.wrapS = this.texture.wrapT = THREE.RepeatWrapping;
    this.texture.minFilter = this.texture.magFilter = THREE.LinearFilter;
    this.#carriers = RINGS.map(({ layers }) => volume(new Uint8Array(TILE * TILE * layers * 4), TILE, layers));
    this.floor = new THREE.DataArrayTexture(new Uint8Array(side * side * RINGS.length * 4), side, side, RINGS.length);
    this.floor.wrapS = this.floor.wrapT = THREE.RepeatWrapping;
    this.floor.minFilter = this.floor.magFilter = THREE.LinearFilter;
    this.floor.needsUpdate = true;
    this.#sheet = new THREE.DataTexture(new Uint8Array(TILE * TILE * 4), TILE, TILE);
  }

  /** Puts the cells of a tile where they belong (`LightBaker.bake`). */
  write(renderer: THREE.WebGPURenderer, ring: number, tx: number, tz: number, bytes: Uint8Array<ArrayBuffer>): void {
    const { layers, from } = RINGS[ring], to = this.#to;
    const slot = (n: number) => ((n % this.tiles) + this.tiles) % this.tiles * TILE;
    to.set(slot(tx), slot(tz), from);
    const backend = renderer.backend as unknown as WebGPU;
    if (backend.device) {
      // All of it at once. three.js would write each layer by itself to a texture of its own, and copy that.
      const put = (texture: THREE.Texture, depth: number): void => {
        renderer.initTexture(texture);
        backend.device!.queue.writeTexture({ texture: backend.get(texture).texture, origin: [to.x, to.y, to.z] }, bytes, { bytesPerRow: TILE * 4, rowsPerImage: TILE }, [TILE, TILE, depth]);
      };
      put(this.texture, layers);
      to.z = ring;
      return put(this.floor, 1);
    }
    const carrier = this.#carriers[ring];
    (carrier.image.data as unknown as Uint8Array).set(bytes);
    carrier.needsUpdate = true;
    this.#region.min.setScalar(0);
    this.#region.max.set(TILE, TILE, layers);
    renderer.copyTextureToTexture(carrier, this.texture, this.#region, to);
    (this.#sheet.image.data as unknown as Uint8Array).set(bytes.subarray(0, TILE * TILE * 4));
    this.#sheet.needsUpdate = true;
    this.#region.max.z = 1;
    renderer.copyTextureToTexture(this.#sheet, this.floor, this.#region, to.setZ(ring));
  }

  /**
   * The light at `place` on a surface that faces `normal`: in `rgb` the square root of what comes from everywhere but the
   * moon, and in `a` how much of the moon is seen. It is one lookup, wherever it is: where a box gives way to the next, some of
   * the pixels have the one and some the other, as `grain` has it, from 0 to 1.
   */
  at(place: Vec3, normal: Vec3, grain: Float): THREE.Node<'vec4'> {
    const [{ cell, layers }] = RINGS, span = this.tiles * TILE, within = this.#within(place.xz as THREE.Node<'vec2'>);
    // The finest box is not as high as the others.
    const fine = within.x.mul(float(layers * cell).sub(place.y).div(cell * 4)).greaterThan(grain), middle = within.y.greaterThan(grain);
    // How many cells a metre has, how high the light is read at most, and at which layer the box begins.
    const [a, b, c] = RINGS.map(({ cell, layers, from }) => vec3(1 / cell, layers - 0.5, from));
    const box = select(fine, a, select(middle, b, c)).toVar() as Vec3;
    // A little off the surface, so that the cells within the wall behind it do not count.
    const p = place.mul(box.x).add(normal.mul(0.6)).toVar();
    const found = texture3D(this.texture, vec3(p.xz.div(span), clamp(p.y, 0.5, box.y).add(box.z).div(LAYERS))).level(float(0)) as unknown as THREE.Node<'vec4'>;
    return full(mix(open(), found, select(fine.or(middle), 1, within.z)));
  }

  /**
   * The same on the ground, at x and z. Every pixel has what is between two boxes, with a lookup for each box, which is little since they are flat.
   * With a `grain` it is one lookup here too, for a graphics card that is a weak one.
   */
  onGround(place: THREE.Node<'vec2'>, grain?: Float): THREE.Node<'vec4'> {
    const within = this.#within(place), spans = RINGS.map(({ cell }) => 1 / (cell * this.tiles * TILE));
    const read = (scale: number | Float, ring: THREE.Node<'int'>) => texture(this.floor, place.mul(scale)).depth(ring).level(float(0)) as unknown as THREE.Node<'vec4'>;
    if (!grain) {
      // Close by the finest box has it all.
      const [near, ...others] = spans, found = read(near, int(0)).toVar() as THREE.Node<'vec4'>;
      If(within.x.lessThan(1), () => {
        const [b, c] = others.map((scale, ring) => read(scale, int(ring + 1)));
        found.assign(mix(mix(mix(open(), c, within.z), b, within.y), found, within.x));
      });
      return full(found);
    }
    const fine = within.x.greaterThan(grain), middle = within.y.greaterThan(grain);
    const box = select(fine, vec2(spans[0], 0), select(middle, vec2(spans[1], 1), vec2(spans[2], 2))).toVar() as THREE.Node<'vec2'>;
    return full(mix(open(), read(box.x, box.y.toInt()), select(fine.or(middle), 1, within.z)));
  }

  /** How far a place on the ground is within each box: 0 at its end, or where it can be read no more, and 1 from `FADE` cells before that on. */
  #within(place: THREE.Node<'vec2'>): Vec3 {
    const off = abs(place.sub(this.centre));
    return this.reach.sub(max(off.x, off.y)).mul(vec3(...RINGS.map(({ cell }) => 1 / (cell * FADE)) as [number, number, number])).clamp(0, 1).toVar();
  }

  dispose(): void {
    this.texture.dispose();
    this.floor.dispose();
    this.#sheet.dispose();
    for (const carrier of this.#carriers) carrier.dispose();
  }
}

/** What a cell of the open street would have. */
function open(): THREE.Node<'vec4'> {
  return vec4(...OPEN.map((n) => Math.sqrt(n / FULL)) as [number, number, number], 1);
}

/** The light in a cell as the materials use it. */
function full(cell: THREE.Node<'vec4'>): THREE.Node<'vec4'> {
  return cell.mul(vec4(Math.sqrt(FULL), Math.sqrt(FULL), Math.sqrt(FULL), 1));
}

function volume(data: Uint8Array<ArrayBuffer>, side: number, depth: number): THREE.Data3DTexture {
  const texture = new THREE.Data3DTexture(data, side, side, depth);
  texture.format = THREE.RGBAFormat;
  texture.type = THREE.UnsignedByteType;
  texture.generateMipmaps = false;
  texture.unpackAlignment = 1;
  texture.needsUpdate = true;
  return texture;
}

/** What the moon gives a surface that faces it by `facing`, as `moonlight` in ./LightBake: with the open sky's light, what the street's one light gave before. */
export function moonlight(facing: Float): Float {
  return facing.mul(facing.mul(0.4096).add(0.3456));
}
