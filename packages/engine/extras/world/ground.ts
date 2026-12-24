// The ground of the outside world: dark stone after rain, a slab of it every four metres, and avenues between the districts
// with a lit curb on both sides and a broken line along the middle. What shines on it is the light of the street
// (../light/StreetLight): pools of it under the lamps and before the signs, and the shadows that buildings have of the moon.
//
// THE MIRROR. The ground is as smooth as glass where water stands, and duller between. It is drawn last of what is
// solid, and lets what is under it through: the lower half of the sky, which is the upper half turned over
// (../../systems/ClientStage), and the buildings and lamps hanging under the ground. So the street is mirrored without
// being drawn a second time. The flatter one looks, the more comes through, as with real water, up to the horizon, where
// the ground passes into the haze (../light/Haze). From above it is black out to the mountains, which it mirrors, and only the
// avenues still show on it (`onto` in ./fog).
//
// Where the buildings are not mirrored (`ClientGraphics.mirrors`), nothing but the sky would come through. There the
// ground is solid and looks the sky up by itself, which gives the same picture for less. The ground that is far off is
// always so: nothing hangs under it that far away, and most of it is the land on the horizon.
//
// Where the world hands districts to areas with a margin of their own (./WorldList), the curb on each side of an
// avenue keeps to the margin of the district on that side. The ground knows the margins of the districts around
// the camera from a small texture, which `follow` writes anew when the camera comes into another district or the
// areas change.

import {
  Fn, If, abs, attribute, cameraPosition, dFdx, dFdy, exp, float, floor, fract, fwidth, max, min, mix, normalize, oneMinus,
  positionGeometry, positionWorld, select, smoothstep, step, texture, time, uniform, varying, vec2, vec3, vec4,
} from 'three/tsl';
import * as THREE from 'three/webgpu';
import { BLOCK_MARGIN_M, rulesOf } from '../block/BlockPlace';
import type { AreaGround } from '../block/BlockPlace';
import { coverageGrain } from '../block/OutsideMaterial';
import { DISTRICT_SIZE, GROUND_SIZE } from './grid';
import { ending, fogFar, fogged, mirroring, onto } from './fog';
import { land, raised, seenAt } from './relief';
import { blurred, letThrough, paint, skyUV, unpainted } from './skyTexture';
import type { Ranges } from './skyTexture';
import { CITY, FILL, LOOK, LOW, RANGE, RUGGED } from './land';
import { MIST_FLAT, MIST_HIGH, MIST_LIGHT, MIST_LINES, MIST_SKY, MIST_THICK, MIST_WIDE, MOONLIT, POOL, SHEEN, STONE, WET, WET_SIDE, WIND } from './wet';
import type { Haze } from '../light/Haze';
import type { StreetLight } from '../light/StreetLight';

/** How wide the pavement in front of a block is, in metres: the curb is that much short of the district's margin. */
export const PAVEMENT = 3;

/**
 * How far the curb of an avenue is from its middle on open ground, in metres: a block stays `BLOCK_MARGIN_M` (12) from
 * the edge of its district, and the pavement in front of it is 3 m wide.
 */
const CURB = BLOCK_MARGIN_M - PAVEMENT;

/**
 * How many districts the ground knows the curbs of along each side, with the camera's in the middle: eight to each
 * side, more than 2 km, which is farther than anybody sees. Beyond them the curb is that of open ground.
 */
const KNOWN = 17;
const HALF = (KNOWN - 1) / 2;

/**
 * THE SHEET is laid out of square pieces of `PIECE` by `PIECE` meshes, which are the smaller the nearer they are: `FINEST` metres a mesh around the eye, and
 * twice as much from each of the distances `ENDS` on. Far off they are as small as the land has shapes, or a mountain would have straight edges before the sky. Every corner of it stands at a place of the world and stays there while one moves, and
 * from 4 m on those are the places that the land is known at (./relief). A sheet that went along with the eye would cut each hill somewhere else in every picture, and
 * the edge of it before the sky would run like a wave.
 *
 * Before a piece gives way to one twice as wide, the corners that this one does not have move over to their neighbours (`cornerOf`), so there is neither a jump nor
 * a crack between the two. The pieces are drawn from the nearest outwards, so what is nearer hides what is behind a hill.
 *
 * A corner that is exactly beside or below the eye of somebody who looks level leaves the graphics card nothing to go by, and what is around it comes
 * out blank. So all of it is a millimetre or so off the whole metres.
 */
const PIECE = 16, FINEST = 1, ENDS = [48, 96, 192, 640, 2200, 5000], WIDEST = 64;
/**
 * That is for a page so many of whose pixels go to a radian of what is seen, or more. On a smaller one the land would be cut finer than anybody sees, and that is not for nothing: a triangle that is a few
 * pixels small has the graphics card work out most of them twice. So there the distances from `FAR_OFF` metres on come nearer, down to `CLOSEST` of what they are. What is nearer stays, for the banks of the avenues.
 */
const PIXELS = 1100, FAR_OFF = 640, CLOSEST = 0.7;
/**
 * Pieces that begin nearer than where the fog is whole, but at least and at most so many metres away, are the near ones, and mirror what hangs under them. The others are so far off that there is nothing but the sky for
 * them to mirror (`FAR`): the lamps are the last to go, at 240 m, and the streaks of the lights go in the fog.
 */
const HANGS = [250, 640] as const;
const OFF = [2.0013, 2.0017] as const;
/**
 * The city is level (`CITY`), so there a square that is so many metres wide is one piece however near it is. All that small meshes do there is to cost: right before the horizon they are slivers thinner than a pixel, and
 * each of them has the graphics card go over it once more. Nor is it asked there how the land lies, or whether it is rock.
 */
const PLAIN = 256;
/** Whether a square is in the city. The sheet is not laid on the whole metres (`OFF`), and the city is level a few of them farther than it goes. */
const inCity = (x: number, z: number, side: number) => Math.max(Math.abs(x), Math.abs(x + side), Math.abs(z), Math.abs(z + side)) < CITY + 4;
/**
 * It stays as it was laid until the eye has gone so many metres or turned so far, as the sine of that, and so it is laid for a little more than is seen. Nobody sees a piece give way that
 * much late: by then all of its corners have gone over (`cornerOf`).
 */
const STAYS = 2, TURNS = 0.045;

/** The land goes over into the sky between these distances, in metres, before the sheet ends. */
const GONE = [7600, 8900] as const;
/** How far off the avenues are still seen from high above, in metres. */
const SEEN = 3600;

/** The hills around a place are looked at for what they hide of the mirrored sky as far from the eye as this, in metres. Beyond, what is painted of the horizon is all there is. */
const HIDES = 700;

/**
 * When the ground is drawn: before everything else that is seen through, the lowest of the panels (../panels/PanelMesh) among it; or, when it is solid,
 * after the buildings and before the sky (./skyTexture), which then is not drawn under it. The part that is far off is always solid. It comes right after the near one,
 * which hides much of it on a slope.
 */
const CLEAR = -10, SOLID = 0.5, FAR = -9.5;
/** And by how much sooner the city is, for who is in it: whichever way one looks from there, it comes before the land around it. */
const SOONER = 0.2;

/** So near, in metres, the corners stand at most two metres apart, and none of them moves yet to where it is four (`cornerOf`). */
const CLOSELY = 66;

/** Within so much of the edge of the hills in the mirror, as the rise over the length of a look, that edge is worked out for each pixel, unless they hardly stand over the horizon at all. */
const CLOSE = 0.045, STANDS = 0.008;

/** How far apart the lights that run along a curb are, in metres, and how fast they go, in metres a second. */
const RUN = 64, RUNS = 22;

/** How far off the light in the paths is still drawn, in metres, how far apart the sparks are that go along them, and how fast those are, in metres a second: somebody on foot keeps up with them. */
const PATHS = 420, SPARK = 48, SPARKS = 5;

/** How bright the avenues still are, seen from high up, where the fog hides all else that is on the ground. */
const BEYOND = 0.3;

/** The ground, and what keeps its curbs to the margins of the districts around the camera. */
export interface Ground {
  mesh: THREE.Mesh;
  /** Whether it lets through what hangs under it, or is solid and mirrors the sky alone. */
  mirrors: boolean;
  /** Has it lie around the eye of this camera, as far as that sees it, in a picture `height` pixels high. `apart` is a camera that is not the page's, for one picture. */
  under(view: THREE.PerspectiveCamera, height: number, apart?: boolean): void;
  /** Has this water stand on it (./wet). Until then it is dry. */
  rain(water: Uint8Array<ArrayBuffer>): void;
  /** Has the curbs go by `areas` around the place `x`, `z`. Cheap while neither the district there nor the areas change. */
  follow(x: number, z: number, areas: readonly AreaGround[]): void;
}

/** Metres to the nearest of the marks that stand `spacing` apart, less than 0 on the near side of it. */
function repeat(value: THREE.Node<'float'>, spacing: number) {
  return fract(value.div(spacing).add(0.5)).sub(0.5).mul(spacing);
}

/**
 * How much of the pixel a line covers whose middle is `distance` away. One thinner than a pixel is drawn a
 * pixel wide and as much fainter, and lines `pitch` apart are gone before they run into each other.
 */
function stroke(distance: THREE.Node<'float'>, pixel: THREE.Node<'float'>, radius: number, pitch: number) {
  const half = max(pixel.mul(0.5), float(0.0001));
  const width = max(half, radius);
  const coverage = oneMinus(smoothstep(width.sub(half), width.add(half), abs(distance)));
  return coverage.mul(float(radius).div(width)).mul(oneMinus(smoothstep(pitch * 0.24, pitch * 0.6, pixel)));
}

function glow(distance: THREE.Node<'float'>, width: number) {
  return exp(abs(distance).mul(-1 / width));
}

/** Pieces of the sheet that are drawn in one call. Each says where its first corner is, how wide its meshes are, and with a 1 that it is level. */
class Pieces {
  readonly geometry = new THREE.InstancedBufferGeometry();
  #all = new THREE.InstancedBufferAttribute(new Float32Array(4 * 256), 4).setUsage(THREE.DynamicDrawUsage);
  count = 0;

  constructor(corners: THREE.BufferAttribute, index: THREE.BufferAttribute) {
    this.geometry.setAttribute('position', corners);
    this.geometry.setIndex(index);
    this.geometry.setAttribute('piece', this.#all);
  }

  take(x: number, z: number, mesh: number, level: boolean): void {
    if (this.count === this.#all.count) {
      const more = new Float32Array(this.#all.array.length * 2);
      more.set(this.#all.array);
      this.#all = new THREE.InstancedBufferAttribute(more, 4).setUsage(THREE.DynamicDrawUsage);
      this.geometry.setAttribute('piece', this.#all);
    }
    this.#all.setXYZW(this.count++, x, z, mesh, Number(level));
  }

  done(): void {
    this.#all.needsUpdate = true;
    this.geometry.instanceCount = this.count;
  }
}

/** The sheet, and how it is laid (`pieces`). */
class Sheet {
  /** What is near and in the city, as long as the eye is in or over it, what else is near, and the rest. */
  readonly city: Pieces;
  readonly near: Pieces;
  readonly far: Pieces;
  /** Where the sheet has its middle: always a multiple of the widest piece, so that a corner is the same number of meshes from it as from the middle of the world. */
  readonly middle = new THREE.Vector3();
  #laid = false;
  readonly #seen = new THREE.Frustum();
  readonly #clip = new THREE.Matrix4();
  /** How the camera stood and what it was like when the sheet was laid, and how high the eye was over 0. */
  readonly #stood = new THREE.Matrix4();
  readonly #lens = new THREE.Matrix4();
  #high = NaN;
  readonly #eye = new THREE.Vector3();
  /** The sides of what is seen, as the numbers of their planes, from the middle of the sheet and as high as the land is counted. */
  readonly #sides = new Float64Array(6 * 4);
  #version = NaN;
  /** Up to where the near ones go. */
  #hangs = 0;
  /** Whether the eye is in or over the city. */
  #inside = false;
  /** Whether it lies for another camera than the page's. */
  #apart = false;
  /** How much nearer than `ENDS` the meshes far off give way to wider ones. */
  readonly nearer = uniform(1);

  constructor() {
    const corners: number[] = [], index: number[] = [], row = PIECE + 1;
    for (let k = 0; k <= PIECE; k++) for (let i = 0; i <= PIECE; i++) corners.push(i, 0, k);
    for (let k = 0; k < PIECE; k++) for (let i = 0; i < PIECE; i++) {
      const a = k * row + i;
      index.push(a, a + row, a + 1, a + 1, a + row, a + row + 1);
    }
    const of = [new THREE.Float32BufferAttribute(corners, 3), new THREE.Uint16BufferAttribute(index, 1)] as const;
    this.city = new Pieces(...of);
    this.near = new Pieces(...of);
    this.far = new Pieces(...of);
  }

  /** Lays it as `view` sees it in a picture `height` pixels high. What nearer land hides is known for the page's own camera alone, not for one `apart`. */
  lay(view: THREE.PerspectiveCamera, height: number, apart = false): void {
    const eye = this.#eye.setFromMatrixPosition(view.matrixWorld), wide = WIDEST * PIECE, reach = GROUND_SIZE / 2, under = land.under.value;
    if (!Number.isFinite(eye.x + eye.y + eye.z)) return;
    const hangs = Math.min(HANGS[1], Math.max(HANGS[0], fogFar.value));
    const nearer = Math.min(1, Math.max(CLOSEST, height / 2 * view.projectionMatrix.elements[5] / PIXELS));
    if (this.#laid && apart === this.#apart && nearer === this.nearer.value && hangs === this.#hangs && land.version === this.#version && this.#lens.equals(view.projectionMatrix) && this.#stays(view.matrixWorld, eye.y + under)) return;
    this.#hangs = hangs;
    this.#version = land.version;
    this.#stood.copy(view.matrixWorld);
    this.#lens.copy(view.projectionMatrix);
    this.nearer.value = nearer;
    this.#high = eye.y + under;
    this.#clip.multiplyMatrices(view.projectionMatrix, view.matrixWorldInverse);
    this.#seen.setFromProjectionMatrix(this.#clip, view.coordinateSystem, view.reversedDepth);
    this.middle.set(Math.round(eye.x / wide) * wide + OFF[0], 0, Math.round(eye.z / wide) * wide + OFF[1]);
    this.#seen.planes.forEach(({ normal, constant }, n) => this.#sides.set([normal.x, normal.z, constant + normal.x * this.middle.x + normal.z * this.middle.z - normal.y * under, normal.y], n * 4));
    this.#laid = true;
    this.#apart = apart;
    if (!apart) land.watch(eye);
    this.#inside = inCity(eye.x, eye.z, 0);
    this.city.count = this.near.count = this.far.count = 0;
    // Outwards from the piece that the eye is over, ring by ring, and of each piece the nearest quarter first.
    const x = Math.floor((eye.x - this.middle.x) / wide), z = Math.floor((eye.z - this.middle.z) / wide), around = Math.ceil(reach / wide);
    for (let ring = 0; ring <= around; ring++) for (let k = -ring; k <= ring; k++) for (let i = -ring; i <= ring; i += Math.abs(k) === ring || !ring ? 1 : 2 * ring) {
      if (this.#away((x + i) * wide, (z + k) * wide, wide) < reach) this.#choose((x + i) * wide, (z + k) * wide, WIDEST, 0, 0);
    }
    this.city.done();
    this.near.done();
    this.far.done();
  }

  /** Whether the camera stands and looks nearly as it did when the sheet was laid. Going up shows more than going along. */
  #stays({ elements: now }: THREE.Matrix4, high: number): boolean {
    const was = this.#stood.elements, dx = now[12] - was[12], dy = 2 * (high - this.#high), dz = now[14] - was[14];
    if (dx * dx + dy * dy + dz * dz > STAYS * STAYS) return false;
    // Two of its axes, up and ahead. The third turns with them.
    for (const n of [4, 8]) {
      const x = now[n] - was[n], y = now[n + 1] - was[n + 1], z = now[n + 2] - was[n + 2];
      if (x * x + y * y + z * z > TURNS * TURNS) return false;
    }
    return true;
  }

  /** How far away meshes this wide give way to those twice as wide. */
  #ends(mesh: number): number {
    const at = ENDS[Math.log2(mesh / FINEST)] ?? Infinity;
    return at < FAR_OFF ? at : at * this.nearer.value;
  }

  /** How far the eye is from the nearest place of a square, as `cornerOf` has it: straight through the air. */
  #away(x: number, z: number, side: number): number {
    const ex = this.#eye.x - this.middle.x, ez = this.#eye.z - this.middle.z, dx = Math.max(x - ex, 0, ex - x - side), dz = Math.max(z - ez, 0, ez - z - side);
    return Math.sqrt(dx * dx + dz * dz + this.#eye.y * this.#eye.y);
  }

  /** Takes a square with meshes this wide, or the four quarters of it if some of it is so near that they are to be finer. */
  #choose(x: number, z: number, mesh: number, low: number, high: number): void {
    const side = mesh * PIECE, half = side / 2, sides = this.#sides;
    // How low and how high the land gets in it. In a small one that is as in the one that it is a quarter of.
    if (side >= RANGE) [low, high] = land.range(x + this.middle.x, z + this.middle.z, side);
    const more = STAYS + TURNS * 1.5 * (Math.abs(x + half + this.middle.x - this.#eye.x) + Math.abs(z + half + this.middle.z - this.#eye.z) + Math.abs(this.#eye.y) + half);
    for (let n = 0; n < 24; n += 4) {
      const a = sides[n], b = sides[n + 1], up = sides[n + 3];
      if (a * (x + half) + b * (z + half) + sides[n + 2] + (Math.abs(a) + Math.abs(b)) * half + up * (up > 0 ? high : low) + more < 0) return;
    }
    const away = this.#away(x, z, side), city = side <= PLAIN && inCity(x + this.middle.x, z + this.middle.z, side);
    if (city || mesh <= FINEST || away >= this.#ends(mesh / 2)) {
      if (away < this.#hangs) (city && this.#inside ? this.city : this.near).take(x, z, mesh, city);
      else if (this.#apart || !land.hidden(x + this.middle.x, z + this.middle.z, side)) this.far.take(x, z, mesh, city);
      return;
    }
    const i = this.#eye.x - this.middle.x > x + half ? half : 0, k = this.#eye.z - this.middle.z > z + half ? half : 0;
    this.#choose(x + i, z + k, mesh / 2, low, high);
    this.#choose(x + half - i, z + k, mesh / 2, low, high);
    this.#choose(x + i, z + half - k, mesh / 2, low, high);
    this.#choose(x + half - i, z + half - k, mesh / 2, low, high);
  }
}

/** Where a corner of a piece is, from the middle of the sheet. One that the next wider meshes do not have goes over to its neighbour as those come nearer, and then the same once more. */
function cornerOf(middle: THREE.Node<'vec2'>, nearer: THREE.Node<'float'>): THREE.Node<'vec2'> {
  const piece = attribute('piece', 'vec4');
  const ends = (mesh: THREE.Node<'float'>) => ENDS.reduceRight<THREE.Node<'float'>>((wider, at, n) => select(mesh.lessThan(FINEST * 2 ** n * 1.5), at < FAR_OFF ? float(at) : nearer.mul(at), wider), float(1e9)) as THREE.Node<'float'>;
  const over = (at: THREE.Node<'vec2'>, mesh: THREE.Node<'float'>) => {
    const away = vec3(at.x.add(middle.x).sub(cameraPosition.x), cameraPosition.y, at.y.add(middle.y).sub(cameraPosition.z)).length();
    const odd = fract(at.div(mesh).mul(0.5).add(0.25)).sub(0.25).mul(2).round();
    return at.sub(odd.mul(mesh).mul(smoothstep(0.7, 0.95, away.div(ends(mesh)))));
  };
  const own = over(piece.xy.add(positionGeometry.xz.mul(piece.z)) as THREE.Node<'vec2'>, piece.z as THREE.Node<'float'>).toVar();
  return over(own as unknown as THREE.Node<'vec2'>, piece.z.mul(2) as THREE.Node<'float'>) as THREE.Node<'vec2'>;
}

/** Slabs of dark, wet stone, four metres wide, that mirror the street, and the avenues between the districts of 256 m. `still` keeps the mist from drifting. */
export function createGround(sky: THREE.Texture, ranges: Ranges, light: StreetLight, haze: Haze, { still = false } = {}): Ground {
  // How far the curb is from the middle of the avenue in each district known, in whole metres, the row of the
  // districts with the lowest z first; and the numbers of the district in the first column of the first row.
  const curbs = new Uint8Array(KNOWN * KNOWN).fill(CURB);
  const known = new THREE.DataTexture(curbs, KNOWN, KNOWN, THREE.RedFormat, THREE.UnsignedByteType);
  known.minFilter = known.magFilter = THREE.NearestFilter;
  known.generateMipmaps = false;
  known.needsUpdate = true;
  const wet = unpainted(THREE.RedFormat);
  wet.wrapS = wet.wrapT = THREE.RepeatWrapping;
  const first = uniform(new THREE.Vector2(-HALF, -HALF));
  // 1 where the texture says anything but the curb of open ground. It is not read otherwise.
  const varied = uniform(0);
  let at: string | undefined;
  let by: readonly AreaGround[] | undefined;

  const sheet = new Sheet(), middle = uniform(new THREE.Vector2(...OFF));
  /** What the ground is drawn with: in the city, where it is level and without rock, and elsewhere. Even what is not done there would cost, for the graphics card has the fewer pixels in hand at a time the more there is to remember for each. */
  const cut = (city: boolean) => {
    // How the land lies. How high is worked out at the corners, and how steep for each pixel.
    const place = positionWorld.xz as THREE.Node<'vec2'>, across = place.sub(cameraPosition.xz);
    const up = city ? land.over(float(0)) : land.up(place), seen = varying(seenAt(up)) as THREE.Node<'vec3'>;
    /** Whether the piece that a pixel is in is anything but level. */
    const bends = varying(attribute('piece', 'vec4').w).lessThan(0.5);
    /** How it lies, near the eye as it is at the corners, which stand so close there that nothing is lost between them, and farther off as it is at each pixel: there they are wide apart, and move. */
    const corners = varying(land.lie(place)) as THREE.Node<'vec3'>;
    const lying = (distance: THREE.Node<'float'>) => Fn(() => {
      const is = corners.toVar();
      If(distance.greaterThan(CLOSELY).and(bends), () => { is.assign(land.lie(place)); });
      return is;
    })() as THREE.Node<'vec3'>;
    /** What the bare country has at a place. Where the land is level nobody asks for it: there is no rock. */
    const country = () => Fn(() => {
      const is = vec4(0, 0, 0, 1).toVar();
      If(bends, () => { is.assign(land.country(place)); });
      return is;
    })() as THREE.Node<'vec4'>;
    /** Has what a material draws be the sheet. */
    const laid = (material: THREE.NodeMaterial) => {
      const piece = attribute('piece', 'vec4'), corner = city ? piece.xy.add(positionGeometry.xz.mul(piece.z)) : cornerOf(middle, sheet.nearer);
      material.positionNode = vec3(corner.x, 0, corner.y);
      return raised(material, up);
    };
    const upright = (lies: THREE.Node<'vec3'>) => normalize(vec3(lies.x.negate(), 1, lies.y.negate()));
    /** How high the land is, over 0, and how high the eye. */
    const tall = seen.y.add(cameraPosition.y).add(land.under), over = cameraPosition.y.add(land.under).max(0);
    /** How much of a place is rock, and no longer glass, by what the bare country has there: on what is steep, and high up. */
    const rocks = (bare: THREE.Node<'vec4'>) => max(smoothstep(LOOK.steep[0], LOOK.steep[1], bare.yz.length()), smoothstep(LOOK.high[0], LOOK.high[1], bare.r)) as THREE.Node<'float'>;
    /** The way that a look which goes `way` is thrown on by the land, whose upright is `n`. It does not go into the land again. */
    const thrown = (way: THREE.Node<'vec3'>, n: THREE.Node<'vec3'>) => {
      const on = way.sub(n.mul(way.dot(n).mul(2)));
      return normalize(vec3(on.x, max(on.y, 0.002), on.z));
    };

    // The haze changes slowly from place to place, so it is looked up at the corners.
    const level = vec3(0, 1, 0), goes = thrown(normalize(seenAt(up)), city ? level : upright(land.lie(place)));
    // The hills stand in the mirror too, as high as they stand before the sky from there: black, with the haze at their feet. Close to where they end that is asked for each
    // pixel, since between two corners there may be the foot of a bank.
    const crest = varying(Fn(() => {
      const most = float(-1).toVar();
      If(across.length().lessThan(HIDES), () => { most.assign(land.crest(place, up, normalize(goes.xz) as THREE.Node<'vec2'>)); });
      return most;
    })()) as THREE.Node<'float'>;
    /** The colour of the sky in the direction `on`, or of the hill that stands before it there, `horizon` being what the haze is like behind that. */
    const behind = (on: THREE.Node<'vec3'>, heaven: THREE.Node<'vec3'>, horizon: THREE.Node<'vec3'>) => {
      const rise = on.y.div(max(on.xz.length(), 0.01)).toVar(), hill = horizon.mul(rise.mul(-9).exp().mul(0.55).add(0.12)), ends = crest.toVar();
      If(crest.greaterThan(STANDS).and(rise.sub(crest).abs().lessThan(CLOSE)), () => {
        ends.assign(land.crest(place, seen.y.add(cameraPosition.y) as THREE.Node<'float'>, normalize(on.xz) as THREE.Node<'vec2'>));
      });
      return mix(hill, heaven, smoothstep(ends.sub(0.004), ends.add(0.004), rise)) as THREE.Node<'vec3'>;
    };

    /**
     * THE SKY IN THE LAND, which comes before the stone. The sky itself is not drawn below the horizon, for on a hillside another part of it is mirrored than on the plain. What hangs under the
     * ground has drawn itself already and left a note of that in the alpha of the picture, which is 0 there: the sky comes in everywhere else,
     * and leaves the same note, so that a hill behind the first does not show through it.
     */
    const glaze = () => {
      const material = laid(new THREE.NodeMaterial());
      material.fog = false;
      material.transparent = true;
      material.depthWrite = false;
      material.blending = THREE.CustomBlending;
      material.blendSrc = THREE.DstAlphaFactor;
      material.blendDst = THREE.OneMinusDstAlphaFactor;
      material.blendSrcAlpha = material.blendDstAlpha = THREE.ZeroFactor;
      const glow = varying(haze.at(skyUV(goes))) as THREE.Node<'vec3'>, horizon = varying(haze.horizon(goes.xz, goes.xz.length())) as THREE.Node<'vec3'>;
      material.fragmentNode = Fn(() => {
        // Rock mirrors nothing.
        if (!city) rocks(country()).greaterThanEqual(1).discard();
        const on = thrown(normalize(seen), city ? level : upright(lying(seen.length() as THREE.Node<'float'>).toVar()).toVar() as unknown as THREE.Node<'vec3'>).toVar();
        const heaven = ranges.before(texture(sky, skyUV(on)).bias(blurred(on.y).add(0.6)).rgb as THREE.Node<'vec3'>, on as unknown as THREE.Node<'vec3'>).add(glow);
        return vec4(behind(on as unknown as THREE.Node<'vec3'>, heaven as THREE.Node<'vec3'>, horizon), 1);
      })();
      return material;
    };

    /** The stone: `CLEAR` it lets through what hangs under it, `SOLID` it mirrors the sky by itself, and so it does `FAR` off, where nothing but that is mirrored, with as many looks as it needs. */
    const make = (kind: typeof CLEAR | typeof SOLID | typeof FAR) => {
      const clear = kind === CLEAR, material = laid(new THREE.NodeMaterial());
      material.fog = false;
      if (clear) letThrough(material);
      if (kind === FAR) {
        // It hides all that is behind it, but takes its turn among what is seen through.
        material.transparent = true;
        material.blending = THREE.NoBlending;
      }
      // What the ground ends in, worked out at its corners: it changes little from one to the next where any of it is seen.
      const horizon = varying(haze.horizon(across, across.length())) as THREE.Node<'vec3'>;
      /** How much of the mist in the valleys there is on the way to a place, by the metre, if that is `high`. */
      const mists = (high: THREE.Node<'float'>, eye: THREE.Node<'float'>, rises: THREE.Node<'float'>) => {
        const deep = eye.div(-LOOK.mist).exp();
        return select(rises.abs().lessThan(0.5), deep, deep.sub(high.max(0).div(-LOOK.mist).exp()).mul(LOOK.mist).div(rises)).mul(-LOOK.thick) as THREE.Node<'float'>;
      };
      material.fragmentNode = Fn(() => {
        const p = positionWorld.xz;
        const ray = seen;
        const distance = ray.length().toVar();
        const pixel = fwidth(p).toVar();
        // The far ground begins where neither the small things between the slabs are seen any more nor the paths, so it is not asked for them.
        const near = kind === FAR ? float(0) : oneMinus(smoothstep(14, 68, distance));
        // 1 straight down and 0 along the ground, for one who looks at the land as it lies here, and against the horizon.
        const bare = city ? vec4(0, 0, 0, 1) : country().toVar() as unknown as THREE.Node<'vec4'>, rocky = city ? float(0) : rocks(bare).toVar();
        const lies = city ? vec3(0, 0, 1) : vec3(bare.yz, 0).toVar(), way = ray.div(max(distance, 0.01)).toVar();
        if (!city) If(rocky.lessThan(1).or(land.left(place).greaterThan(0)), () => {
          // Far off the bare country will do, which has been looked up already.
          if (kind === FAR) If(land.left(place).greaterThan(0), () => { lies.assign(lying(distance)); });
          else lies.assign(lying(distance));
        });
        const n = city ? level : upright(lies as unknown as THREE.Node<'vec3'>).toVar() as unknown as THREE.Node<'vec3'>;
        const steep = way.dot(n).negate().clamp(0, 1).toVar(), below = way.y.negate().clamp(0, 1).toVar();
        const flat = oneMinus(steep);
        const flat2 = flat.mul(flat);
        // Along the ground the fog hides all of it. From above it leaves the mirror, so that the plain goes on, black, to the feet of the mountains; and what rises over the horizon stands out of it, the
        // higher the more, but for the mist that lies in the valleys (`Painter` in ./land paints it by the same rules).
        const high = city ? float(0) : tall.toVar();
        const out = city ? varying(over.div(-LOOK.low).exp().oneMinus()) : way.y.max(0).div(LOOK.feet).pow(1.5).negate().exp().mul(over.div(-LOOK.low).exp()).oneMinus().toVar();
        const clears = distance.mul(city ? varying(mists(float(0), over, over.negate())) : mists(high, over, high.max(0).sub(over).toVar())).exp().toVar();
        const away = ray.xz.length().toVar(), down = max(onto(below), out.mul(clears)).toVar(), end = ending(horizon, down).toVar();
        const fog = max(fogged(away), haze.before(away)).toVar(), hidden = fog.mul(oneMinus(down)).toVar();
        /** Does it where anything of the stone is left to see. Most of what is far off is only the haze and what it mirrors, and is not asked for more. */
        const left = fog.lessThan(1).or(rocky.greaterThan(0)).toVar(), where = (is: THREE.Node<'bool'>, then: () => void) => { If(kind === FAR ? left.and(is) : is, then); };
        // It has rained: water stands in the hollows of the stone, and what is dry between them mirrors less and is paler.
        // From far above one would see that the map repeats.
        const water = mix(texture(wet, p.div(WET)).r, float(0.5), smoothstep(80, 320, distance)).toVar();
        const mirror = mirroring(steep, water).toVar();

        // A slab's joints stand two metres off the middle of the streets. The lit rim is on one side of each. These are strokes as
        // below, along both ways at once.
        const seam = fract(p.div(4)).sub(0.5).mul(4).toVar();
        const reach = max(pixel.mul(0.5), 0.0001).toVar(), faint = oneMinus(smoothstep(0.96, 2.4, pixel)).toVar();
        const grid = (from: THREE.Node<'vec2'>, radius: number) => {
          const width = max(reach, radius);
          const both = width.add(reach).sub(abs(from)).div(reach.mul(2)).clamp(0, 1).mul(vec2(radius).div(width)).mul(faint);
          return max(both.x, both.y);
        };
        const joint = grid(seam, 0.017).toVar();
        const rim = grid(seam.add(0.033), 0.007).toVar();
        const whole = oneMinus(joint.mul(0.85)).toVar(), pool = vec3(0).toVar(), color = vec3(0).toVar();
        const lightUp = () => {
          // The light on it (../light/StreetLight): the moon's, and as much of the rest as is more than the sky gives everywhere, the
          // stronger the more it counts, so that a sign or a lamp stands in a pool of its light and the open street stays dark.
          const lit = light.onGround(p, kind === SOLID ? coverageGrain() : undefined);
          const spill = max(lit.rgb.sub(0.2), 0).toVar();
          const dull = oneMinus(mirror.mul(0.6)).mul(oneMinus(water.mul(0.2))).mul(0.9);
          const most = max(max(spill.r, spill.g), spill.b).toVar();
          pool.assign(spill.mul(spill.add(most)).mul(most.mul(POOL[0] / 2).div(most.mul(most).add(POOL[1] ** 2))));
          // Wet stone throws light on the way it goes: the flatter one looks over a pool of it, the brighter that is.
          const sheen = flat2.mul(flat2).mul(water.mul(0.45).add(0.48)).mul(SHEEN);
          const stone = pool.mul(steep.mul(0.75).add(0.55)).add(vec3(...MOONLIT).mul(lit.a)).mul(dull).add(pool.mul(sheen)).add(vec3(...STONE));
          color.assign(stone.mul(whole).add(vec3(0.15, 0.28, 0.38).mul(rim.mul(0.72))));
        };
        if (kind === FAR) If(left, lightUp);
        else lightUp();
        // What shines on it by itself: the pins, the curbs and the paint.
        const lines = vec3(0).toVar(), beyond = float(0).toVar(), runs = float(0).toVar();

        // How far this district's curb is from the middle of its avenues: as the texture has it, or that of open
        // ground beyond the districts it knows, and everywhere in a world without areas.
        const curbOf = (cell: THREE.Node<'vec2'>) => {
          const inside = step(0, cell.x).mul(step(cell.x, KNOWN - 1)).mul(step(0, cell.y)).mul(step(cell.y, KNOWN - 1));
          const kept = texture(known, cell.add(vec2(0.5, 0.5)).div(KNOWN)).level(float(0)).r.mul(255);
          return mix(float(CURB), kept, inside);
        };
        const cell = floor(p.div(DISTRICT_SIZE)).sub(first);
        const off = float(CURB).toVar();
        If(varied.greaterThan(0), () => {
          off.assign(curbOf(cell));
        });

        // The curb, in metres from the avenue to the district. Its corners are cut back equally along both avenues,
        // so that it turns there and does not run across the crossing.
        const x = abs(repeat(p.x, DISTRICT_SIZE)), z = abs(repeat(p.y, DISTRICT_SIZE));
        const street = min(x, z).toVar(), along = max(x, z).toVar();
        const curb = min(street.sub(off), x.add(z).sub(off.mul(2.3)).mul(Math.SQRT1_2)).toVar();
        // Everything that asks the neighbouring pixels stands before the first branch that differs from pixel to pixel.
        const curbPixel = max(fwidth(curb), 0.0001).toVar();
        const alongZ = step(x, z);
        const breadth = mix(pixel.y, pixel.x, alongZ).toVar();
        const length = mix(pixel.x, pixel.y, alongZ).toVar();

        // Between the slabs near the eye: a pin where four of them meet.
        const corner = max(abs(seam.x), abs(seam.y));
        if (kind !== FAR) If(near.greaterThan(0).and(corner.lessThan(0.2)), () => {
          const pins = grid(seam, 0.012).mul(oneMinus(smoothstep(0.085, 0.2, corner))).mul(near);
          lines.addAssign(vec3(0.82, 0.97, 1).mul(pins.mul(0.66)));
        });

        // The paths between the blocks: a thread of light in the joints that they go along (./paths), and sparks on their way from the avenue to the doors.
        const beside = min(abs(seam.x), abs(seam.y));
        if (kind !== FAR) If(beside.lessThan(max(pixel.x, pixel.y).add(0.7)).and(distance.lessThan(PATHS)), () => {
          const [alongX, alongZ] = land.paths(p as THREE.Node<'vec2'>), dims = smoothstep(PATHS, PATHS * 0.5, distance);
          for (const [way, off, wide] of [[alongX, seam.y, pixel.y], [alongZ, seam.x, pixel.x]] as const) {
            const gone = fract(way.x.div(SPARK).sub(time.mul(SPARKS / SPARK))), spark = still ? float(0) : gone.pow(14).mul(smoothstep(1, 0.97, gone));
            const thread = stroke(off as THREE.Node<'float'>, wide as THREE.Node<'float'>, 0.036, 9), shine = glow(off as THREE.Node<'float'>, 0.16);
            lines.addAssign(vec3(0.62, 0.93, 1).mul(thread.mul(spark.mul(1.4).add(0.6))).add(vec3(0.2, 0.66, 0.9).mul(shine.mul(spark.mul(1.1).add(0.24)))).mul(way.y).mul(dims));
          }
        });

        // The curb and the light it gives, as far as that reaches: most of the ground has none of it, and where an avenue ends both go out.
        If(abs(curb).lessThan(curbPixel.add(3.2)), () => {
          runs.assign(city ? 1 : land.runs(p as THREE.Node<'vec2'>, lies.z as THREE.Node<'float'>));
          const neon = glow(curb, 0.14).mul(0.41).add(glow(curb, 0.58).mul(0.13));
          const strip = stroke(curb, curbPixel, 0.019, 12);
          // Light runs along it, away from each crossing.
          const ahead = fract(along.div(RUN).sub(time.mul(RUNS / RUN))), run = still ? float(0) : ahead.pow(9).mul(smoothstep(1, 0.93, ahead)).mul(1.8).toVar();
          const second = stroke(curb.sub(0.12), curbPixel, 0.006, 12);
          const inlay = stroke(curb.add(0.16), curbPixel, 0.036, 12)
            .mul(oneMinus(smoothstep(0.23, 0.25, abs(repeat(along, 4))))).mul(near);
          lines.addAssign(vec3(0.17, 0.69, 0.95).mul(neon.mul(run.mul(1.1).add(1)).add(second.mul(0.68)))
            .add(vec3(0.82, 0.97, 1).mul(strip.mul(run.mul(0.4).add(still ? 1 : 0.75)).add(run.mul(neon).mul(0.5))))
            .add(vec3(1, 0.74, 0.4).mul(inlay)).mul(runs));
          // From high up the avenues go on as thin lines, and are gone before the ground ends.
          beyond.assign(oneMinus(smoothstep(0, curbPixel.mul(1.2), abs(curb))).mul(oneMinus(smoothstep(12, 50, curbPixel)))
            .mul(smoothstep(0.02, 0.08, below)).mul(smoothstep(0.4, 1.1, distance.div(fogFar))).mul(smoothstep(SEEN * 0.95, SEEN * 0.45, distance)).mul(run.mul(1.5).add(1)).mul(runs).mul(BEYOND));
        });
        where(street.lessThan(breadth.add(0.1)), () => {
          // A broken line along the middle of an avenue, 6 m of it in every 12, which ends before a crossing.
          // Looking down the road, one pixel spans far more metres along a dash than across it. Filter the two
          // directions separately, averaging paint and gap when a whole repeat fits in a pixel.
          const half = max(length.mul(0.5), 0.0001);
          const dash = oneMinus(smoothstep(float(3).sub(half), half.add(3), abs(repeat(along, 12))));
          const start = off.add(3);
          const middle = stroke(street, breadth, 0.09, 12)
            .mul(mix(dash, float(0.5), smoothstep(6, 12, length)))
            .mul(smoothstep(start.sub(half), start.add(half), along));
          lines.addAssign(vec3(1, 0.74, 0.4).mul(middle.mul(0.8)).mul(lies.z));
        });
        // A thin mist lies on the ground and drifts. One looks through the more of it the flatter one looks, and it has the light that is there.
        // From above there is next to none. Where the ground is solid it lies on the water, which has been looked up already.
        const mist = float(0).toVar();
        where(steep.lessThan(MIST_FLAT[0]), () => {
          const drift = clear ? texture(wet, p.div(MIST_WIDE).add(vec2(...WIND).mul(still ? 0 : time))).level(distance.div(40).min(5)).r : water;
          const through = min(float(MIST_HIGH).div(max(steep, 0.004)), 60).mul(smoothstep(MIST_FLAT[0], MIST_FLAT[1], steep));
          mist.assign(oneMinus(exp(through.mul(drift.mul(drift).mul(0.6).add(0.24)).mul(-MIST_THICK))));
          color.assign(mix(color, pool.mul(MIST_LIGHT).add(horizon.mul(MIST_SKY)), mist));
        });
        color.addAssign(lines.mul(oneMinus(mist.mul(MIST_LINES))));
        const distant = vec3(0.17, 0.69, 0.95).mul(beyond);
        const through = mirror.mul(whole).mul(oneMinus(hidden)).mul(oneMinus(mist.mul(oneMinus(fog)))).toVar();
        color.assign(mix(color, end, fog));
        // THE MOUNTAINS: rock and snow under the moon, as they are painted from afar, with more and more of the same small shapes in them the nearer they are.
        if (!city) If(rocky.greaterThan(0), () => {
          const breadth = max(pixel.x, pixel.y).toVar(), small = (times: number) => land.country(place.mul(times) as THREE.Node<'vec2'>, breadth.mul(times) as THREE.Node<'float'>).yz;
          // Closer still a plain would leave it bare, so that goes to and fro over what is rugged everywhere.
          const rugged = (times: number) => land.country(fract(place.mul(times / (2 * RUGGED[2]))).mul(2).sub(1).abs().mul(RUGGED[2]).add(vec2(RUGGED[0], RUGGED[1])) as THREE.Node<'vec2'>, breadth.mul(times) as THREE.Node<'float'>).yz;
          const steep = lies.xy.add(small(LOOK.finer).mul(rocky.mul(LOOK.rough).mul(min(1, float(LOOK.softer).div(distance))))).toVar();
          If(breadth.lessThan(4), () => { steep.addAssign(rugged(9).mul(rocky.mul(0.3))); });
          If(breadth.lessThan(0.6), () => { steep.addAssign(rugged(41).mul(rocky.mul(0.3)).add(rugged(190).mul(rocky.mul(0.3)))); });
          const n = normalize(vec3(steep.x.mul(-LOOK.steeper), 1, steep.y.mul(-LOOK.steeper))).toVar(), facing = max(0, n.dot(vec3(...LOW))).toVar(), fill = max(0, n.dot(vec3(...FILL))).mul(LOOK.fill);
          const white = smoothstep(LOOK.snowy - 96, LOOK.snowy + 120, high.add(n.y.sub(0.6).mul(386)));
          const lights = n.y.mul(0.6).add(0.4).mul(LOOK.shadow).add(fill).add(facing.mul(facing.sqrt()).mul(bare.a).mul(1 - LOOK.shadow));
          const airy = min(1, float(LOOK.clear).sub(distance).div(LOOK.airy).exp());
          const rock = mix(vec3(...LOOK.air.map((c) => c / 255)), mix(vec3(...LOOK.rock.map((c) => c / 255)), vec3(...LOOK.snow.map((c) => c / 255)), white).mul(lights).mul(water.mul(0.9).add(0.55)).mul(smoothstep(20, 900, distance).mul(0.5).add(0.5)).add(pool.mul(0.5)), airy)
            // The grid climbs up it, as far as one sees it by oneself.
            .mul(oneMinus(joint.mul(near).mul(0.6))).add(vec3(0.15, 0.28, 0.38).mul(rim.mul(near).mul(0.5))).add(lines);
          // What of it the haze of the street leaves, where the fog is whole.
          const stays = max(onto(below).mul(clears), out.mul(clears));
          color.assign(mix(color, mix(rock, mix(horizon, rock, stays), fogged(away)), rocky));
          through.mulAssign(oneMinus(rocky));
        });
        if (clear) return vec4(color.add(distant), oneMinus(through));
        const on = thrown(way, n).toVar(), at = skyUV(on).toVar(), all = color.add(distant).toVar();
        const [dx, dy] = [dFdx(at).toVar(), dFdy(at).toVar()];
        If(through.greaterThan(0.001), () => {
          const blur = blurred(on.y as THREE.Node<'float'>), looked = kind === FAR ? texture(sky, at).grad(...[dx, dy].map((d) => d.mul(blur.add(0.6).exp2())) as [THREE.Node<'vec2'>, THREE.Node<'vec2'>]) : texture(sky, at).level(blur);
          const heaven = ranges.before(looked.rgb as THREE.Node<'vec3'>, on as unknown as THREE.Node<'vec3'>).add(haze.above(horizon, on.y));
          const above = kind === FAR ? behind(on as unknown as THREE.Node<'vec3'>, heaven as THREE.Node<'vec3'>, horizon) : heaven;
          all.addAssign(above.mul(through));
        });
        // At the very end it goes over into the sky.
        if (kind === FAR) If(distance.greaterThan(GONE[0]), () => {
          const past = vec3(way.x, way.y.abs(), way.z).toVar() as unknown as THREE.Node<'vec3'>;
          all.assign(mix(all, texture(sky, skyUV(past)).level(float(0)).rgb.add(haze.above(horizon, past.y as THREE.Node<'float'>)), smoothstep(GONE[0], GONE[1], distance)));
        });
        return vec4(all, 1);
      })();
      return material;
    };
    return { glaze, make };
  };
  /** The ground near by, with the sky that is mirrored in it. `before` is by how much sooner it is drawn than the rest. */
  const part = ({ glaze, make }: ReturnType<typeof cut>, { geometry }: Pieces, before: number) => {
    const stone: { [kind: number]: THREE.NodeMaterial } = {}, mesh = new THREE.Mesh<THREE.BufferGeometry, THREE.Material>(geometry), mirror = new THREE.Mesh(geometry, glaze());
    mesh.frustumCulled = mirror.frustumCulled = false;
    // Before the streaks of the lights (../light/Glows), which come upon it.
    mirror.renderOrder = CLEAR - 2 - before;
    mesh.add(mirror);
    const mirroring = (on: boolean) => {
      const kind = on ? CLEAR : SOLID;
      mirror.visible = on;
      mesh.renderOrder = kind - before;
      mesh.material = stone[kind] ??= make(kind);
    };
    mirroring(true);
    return { mesh, mirroring };
  };
  let mirrors = true;
  const outside = cut(false), near = part(outside, sheet.near, 0), city = part(cut(true), sheet.city, SOONER), far = new THREE.Mesh(sheet.far.geometry, outside.make(FAR)), { mesh } = near;
  far.frustumCulled = false;
  far.renderOrder = FAR;
  mesh.add(city.mesh, far);
  return {
    mesh,
    under(view, height, apart) {
      sheet.lay(view, height, apart);
      mesh.position.copy(sheet.middle);
      middle.value.set(sheet.middle.x, sheet.middle.z);
    },
    rain(water) { paint(wet, water, WET_SIDE); },
    get mirrors() { return mirrors; },
    set mirrors(on) {
      if (on === mirrors) return;
      mirrors = on;
      for (const { mirroring } of [near, city]) mirroring(on);
    },
    follow(x, z, areas) {
      const [middleX, middleZ] = [Math.floor(x / DISTRICT_SIZE), Math.floor(z / DISTRICT_SIZE)];
      const here = `${middleX},${middleZ}`;
      if (!Number.isFinite(middleX) || !Number.isFinite(middleZ) || (here === at && areas === by)) return;
      // A world without areas has the curbs of open ground everywhere, which the texture has from the start.
      if (areas.length === 0 && (by === undefined || by.length === 0)) return void ((at = here), (by = areas));
      at = here;
      by = areas;
      first.value.set(middleX - HALF, middleZ - HALF);
      varied.value = Number(areas.length > 0);
      for (let row = 0; row < KNOWN; row++) {
        for (let column = 0; column < KNOWN; column++) {
          curbs[row * KNOWN + column] = Math.max(0, rulesOf(middleX - HALF + column, middleZ - HALF + row, areas).margin - PAVEMENT);
        }
      }
      known.needsUpdate = true;
    },
  };
}
