// The open ground: where nobody has claimed it, the slabs of the street (./ground) lift their corners and lean against each other as
// low dunes of black glass, each cut into two panes as the mountains are (./land). Every pane mirrors a piece of the sky of its own.
//
// NOBODY SENDS THEM. How high a corner stands follows from its place alone, by a map that every page bakes for itself (./wet)
// and a number drawn from the coordinates. So everybody sees the same dunes and no node and no host knows of them.
//
// THEY GIVE WAY. The slabs lie flat around a block as soon as it is claimed, along the avenues, and around whoever walks there
// (`walkers`), so nobody has to climb anything and nothing is hidden behind them that one is close to: the ground is as flat as it always
// was, and only looks as if it were not. From where a corner stands the water would run to the lowest one beside it. Those edges
// are lit, and light runs down them.
//
// WHAT THEY COST. One draw call for them and one for their mirror image under the ground, of a few large panes, which are drawn
// before the ground: what they cover of it is not drawn. A slab that lies flat is not drawn either. Right under the ground it would
// be drawn a second time all over the picture, which cost more than all that stand.
import {
  Fn, abs, attribute, cameraPosition, float, fract, fwidth, max, mix, normalize, positionGeometry, reflect, renderGroup, select, smoothstep, sqrt, texture, time,
  uniform, uniformArray, varyingProperty, vec2, vec3, vec4,
} from 'three/tsl';
import * as THREE from 'three/webgpu';
import { rulesOf } from '../block/BlockPlace';
import type { AreaGround } from '../block/BlockPlace';
import { MOON } from '../light/lightGrid';
import type { Haze } from '../light/Haze';
import type { StreetLight } from '../light/StreetLight';
import { fogFar, fogged } from './fog';
import { DISTRICT_SIZE } from './grid';
import { PAVEMENT } from './ground';
import { skyUV } from './skyTexture';
import { POOL, SHEEN, WET, WET_SIDE } from './wet';

type Float = THREE.Node<'float'>;
type Vec4 = THREE.Node<'vec4'>;

/** The side of a slab in metres, as the ground has it, and where the first one begins. The dunes are kept in squares of so many slabs along each side. */
export const SLAB = 4, FIRST = 2, SLABS = 4, SQUARE = SLAB * SLABS;

/** The ground a block has claimed: its lowest corner, x and z, its width along x and its depth along z. */
export type Claimed = readonly [x: number, z: number, width: number, depth: number];

/** How far the dunes are seen, and how high a corner stands at most, in metres. */
export const DUNES_REACH = 150, TALL = 1.25;

/** How far they keep from a claimed block and from the curb of an avenue, in metres, and over how much more they come to their full height. */
export const CLEAR = 3, CURB_CLEAR = 1, EASES = 24;

/** For how many people the ground lies flat, besides the camera, and from where to where it rises again around them, in metres. */
export const WALKERS = 5, FLAT = 5, RISEN = 22;

/** Over how many metres the wave rises in which they come up. */
export const RISES = 45;

/**
 * What there is of a slab: x and z of its lowest corner, which way its diagonal runs with half its light after the point, and nothing;
 * the heights of its corners; and the light in its four sides.
 */
export const DATA = 12;

/** How many corners around a square are worked out with it. */
const MORE = 3;

/** A number from 0 to 1 that belongs to a corner, another for each `salt`. */
function drawn(x: number, z: number, salt: number): number {
  let n = Math.imul(x, 374761393) ^ Math.imul(z, 668265263) ^ Math.imul(salt, 1274126177);
  n = Math.imul(n ^ n >>> 15, 2246822519);
  n = Math.imul(n ^ n >>> 13, 3266489917);
  return ((n ^ n >>> 16) >>> 0) / 4294967296;
}

const smooth = (x: number, low: number, high: number) => { const t = Math.min(1, Math.max(0, (x - low) / (high - low))); return t * t * (3 - 2 * t); };

/** What the map of the water (./wet) has at a place, from 0 to 1, if it is repeated after `wide` metres. */
export function wetAt(water: Uint8Array, x: number, z: number, wide = WET): number {
  const u = x / wide * WET_SIDE - 0.5, v = z / wide * WET_SIDE - 0.5, i = Math.floor(u), k = Math.floor(v), s = u - i, t = v - k, mask = WET_SIDE - 1;
  const a = (k & mask) * WET_SIDE, b = (k + 1 & mask) * WET_SIDE, c = i & mask, d = i + 1 & mask;
  return ((water[a + c] * (1 - s) + water[a + d] * s) * (1 - t) + (water[b + c] * (1 - s) + water[b + d] * s) * t) / 255;
}

/** How high the corner with these numbers stands, in metres. */
function heightOf(i: number, k: number, water: Uint8Array, claimed: readonly Claimed[], areas: readonly AreaGround[]): number {
  const x = i * SLAB + FIRST, z = k * SLAB + FIRST;
  const districtX = Math.floor(x / DISTRICT_SIZE), districtZ = Math.floor(z / DISTRICT_SIZE);
  const inX = x - districtX * DISTRICT_SIZE, inZ = z - districtZ * DISTRICT_SIZE;
  let room = Math.min(inX, inZ, DISTRICT_SIZE - inX, DISTRICT_SIZE - inZ) - Math.max(0, rulesOf(districtX, districtZ, areas).margin - PAVEMENT) - CURB_CLEAR;
  for (const [cx, cz, width, depth] of claimed) {
    const offX = Math.max(cx - x, x - cx - width, 0), offZ = Math.max(cz - z, z - cz - depth, 0);
    room = Math.min(room, Math.hypot(offX, offZ) - CLEAR - SLAB);
  }
  if (room <= 0) return 0;
  const swell = smooth(wetAt(water, x, z, 613) * 0.7 + wetAt(water, x, z, 257) * 0.3, 0.38, 0.72);
  const tall = TALL * swell * (0.25 + 0.75 * drawn(i, k, 1)) * smooth(room, 0, EASES);
  return tall < 0.05 ? 0 : tall;
}

/** The slabs that lift a corner in the square with these numbers: `DATA` numbers each. `claimed` is the ground of the blocks around it. */
export function dunesIn(squareX: number, squareZ: number, water: Uint8Array, claimed: readonly Claimed[], areas: readonly AreaGround[] = []): Float32Array {
  // The corners of the square, and three more on each side: what those next to it have drain to them.
  const wide = SLABS + 1 + 2 * MORE, firstI = squareX * SLABS - MORE, firstK = squareZ * SLABS - MORE;
  const reach = EASES + CLEAR + SLAB, lowX = firstI * SLAB + FIRST - reach, lowZ = firstK * SLAB + FIRST - reach, far = wide * SLAB + 2 * reach;
  const near = claimed.filter(([x, z, width, depth]) => x < lowX + far && x + width > lowX && z < lowZ + far && z + depth > lowZ);
  const tall = Float32Array.from({ length: wide * wide }, (_, n) => heightOf(firstI + n % wide, firstK + Math.floor(n / wide), water, near, areas));
  const below = Int32Array.from({ length: wide * wide }, (_, n) => {
    const x = n % wide, z = Math.floor(n / wide);
    let to = n, most = 0;
    if (!tall[n] || x < 1 || z < 1 || x > wide - 2 || z > wide - 2) return to;
    for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) {
      const drop = (tall[n] - tall[n + b * wide + a]) * (a && b ? Math.SQRT1_2 : 1);
      if (drop > most) [most, to] = [drop, n + b * wide + a];
    }
    return to;
  });
  // Faint where it begins, and the brighter the more of the corners beside one drain there.
  const drains = new Uint8Array(wide * wide);
  for (let n = 0; n < below.length; n++) if (below[n] !== n) drains[below[n]]++;
  const lit = (a: number, b: number) => below[a] === b ? Math.min(1, 0.3 + 0.24 * drains[a]) : below[b] === a ? Math.min(1, 0.3 + 0.24 * drains[b]) : 0;
  const found: number[] = [];
  for (let z = MORE; z < SLABS + MORE; z++) {
    for (let x = MORE; x < SLABS + MORE; x++) {
      const a = z * wide + x, b = a + 1, c = a + wide, d = c + 1;
      if (tall[a] + tall[b] + tall[c] + tall[d] === 0) continue;
      const falls = below[a] === d || below[d] === a || (below[b] !== c && below[c] !== b && Math.abs(tall[a] - tall[d]) < Math.abs(tall[b] - tall[c]));
      found.push((firstI + x) * SLAB + FIRST, (firstK + z) * SLAB + FIRST, falls ? 1 + lit(a, d) / 2 : lit(b, c) / 2, 0);
      found.push(tall[a], tall[b], tall[c], tall[d], lit(a, b), lit(c, d), lit(a, c), lit(b, d));
    }
  }
  return Float32Array.from(found);
}

export class Dunes {
  readonly mesh: THREE.Mesh<THREE.InstancedBufferGeometry, THREE.NodeMaterial[]>;
  readonly #hanging: THREE.NodeMaterial;
  #data: THREE.InstancedInterleavedBuffer;
  /** How far around the camera they have risen, in metres: they come up in a wave when a visitor arrives. It is through at `RISES` beyond their reach. */
  readonly risen = uniform(DUNES_REACH + RISES).setGroup(renderGroup);
  /** For whom the ground lies flat: x, y over the ground and z, and how much, from 0 to 1. */
  readonly walkers = Array.from({ length: WALKERS }, () => new THREE.Vector4(0, 0, 0, 0));

  constructor(sky: THREE.Texture, wet: THREE.Texture, light: StreetLight, haze: Haze, still = false) {
    const geometry = new THREE.InstancedBufferGeometry(), walkers = uniformArray<'vec4'>(this.walkers, 'vec4').setGroup(renderGroup);
    // Of each corner of the two panes: which of the slab's it is if the diagonal runs from the first to the last, and if it runs the other way; and which pane.
    geometry.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 3, 2, 0, 1, 1, 0, 0, 1, 1, 2, 2, 1, 3, 3, 1], 3));
    geometry.setIndex([0, 1, 2, 3, 4, 5]);
    geometry.addGroup(0, 6, 0);
    geometry.addGroup(0, 6, 1);
    geometry.instanceCount = 0;
    this.#hanging = this.#material(sky, wet, light, haze, walkers, still, true);
    this.mesh = new THREE.Mesh(geometry, [this.#material(sky, wet, light, haze, walkers, still, false), this.#hanging]);
    this.mesh.name = 'Dunes';
    this.mesh.frustumCulled = false;
    this.#data = this.#room(1);
  }

  /** Room for so many slabs. */
  #room(count: number): THREE.InstancedInterleavedBuffer {
    const { geometry } = this.mesh;
    if (this.#data) geometry.dispose();
    const data = this.#data = new THREE.InstancedInterleavedBuffer(new Float32Array(count * DATA), DATA);
    data.setUsage(THREE.DynamicDrawUsage);
    ['slab', 'tall', 'lit'].forEach((name, i) => geometry.setAttribute(name, new THREE.InterleavedBufferAttribute(data, 4, i * 4)));
    return data;
  }

  /** What they are drawn with: those that stand, or their mirror image under the ground. */
  #material(
    sky: THREE.Texture, wet: THREE.Texture, light: StreetLight, haze: Haze, walkers: THREE.UniformArrayNode<'vec4'>, still: boolean, hangs: boolean,
  ): THREE.NodeMaterial {
    const material = new THREE.NodeMaterial();
    material.fog = false;
    material.side = hangs ? THREE.BackSide : THREE.FrontSide;
    const property = <T extends 'vec2' | 'vec3' | 'vec4'>(type: T, name: string) => varyingProperty(type, name) as unknown as THREE.Node<T>;
    const facing = property('vec3', 'duneFacing'), ray = property('vec3', 'duneRay'), off = property('vec4', 'duneOff'), runs = property('vec3', 'duneRuns');
    const pool = property('vec3', 'dunePool'), ends = property('vec4', 'duneEnds'), air = property('vec2', 'duneAir');
    material.positionNode = Fn(() => {
      const slab = attribute('slab', 'vec4') as Vec4, tall = attribute('tall', 'vec4') as Vec4, lit = attribute('lit', 'vec4') as Vec4;
      const falls = slab.z.greaterThanEqual(1), upper = positionGeometry.z.greaterThan(0.5), at = select(falls, positionGeometry.x, positionGeometry.y).toVar();
      // How high its four corners stand now. They lie down around the camera and the walkers, and far off, where they end.
      const xs = vec4(0, SLAB, 0, SLAB).add(slab.x), zs = vec4(0, 0, SLAB, SLAB).add(slab.y);
      const from = (x: Float, y: Float, z: Float) => { const [a, b] = [xs.sub(x), zs.sub(z)]; return sqrt(a.mul(a).add(b.mul(b)).add(y.mul(y))) as unknown as Vec4; };
      const eye = from(cameraPosition.x, cameraPosition.y.sub(1.7).max(0), cameraPosition.z).toVar();
      const rise = smoothstep(vec4(FLAT), vec4(RISEN), eye).mul(smoothstep(vec4(DUNES_REACH), vec4(DUNES_REACH * 0.7), eye)).toVar();
      rise.mulAssign(smoothstep(vec4(0), vec4(RISES), vec4(this.risen).sub(eye)));
      for (let i = 0; i < WALKERS; i++) {
        const one = walkers.element(i) as unknown as Vec4;
        rise.mulAssign(max(smoothstep(vec4(FLAT * 0.4), vec4(RISEN * 0.6), from(one.x, one.y, one.z)), one.w.oneMinus()));
      }
      // Where none of them stands they go under the ground, and a slab of which nothing is left over it has no size.
      const now = tall.mul(rise).sub(0.02).toVar();
      const one = vec4(at.equal(0), at.equal(1), at.equal(2), at.equal(3)), u = one.y.add(one.w).toVar(), v = one.z.add(one.w).toVar(), height = now.dot(one).toVar();
      const there = max(max(now.x, now.y), max(now.z, now.w)).greaterThan(0.05);
      const place = slab.xy.add(vec2(u, v).mul(select(there, float(SLAB), float(0)))).toVar(), along = select(falls, upper, upper.not()).toVar();
      const slopeX = select(upper, now.w.sub(now.z), now.y.sub(now.x)), slopeZ = select(along, now.z.sub(now.x), now.w.sub(now.y));
      facing.assign(normalize(vec3(slopeX.negate(), SLAB, slopeZ.negate())));
      // How far it is to the three edges of the pane, and what runs in them.
      off.assign(vec4(select(upper, v.oneMinus(), v), select(along, u, u.oneMinus()), select(falls, u.sub(v), u.add(v).sub(1)).mul(Math.SQRT1_2), height));
      runs.assign(vec3(select(upper, lit.y, lit.x), select(along, lit.z, lit.w), fract(slab.z).mul(2)));
      const across = place.sub(cameraPosition.xz).toVar(), away = across.length().toVar();
      const here = light.onGround(place, float(0.5)), spill = max(here.rgb.sub(0.2), 0);
      pool.assign(spill.mul(spill.mul(POOL[0]).add(POOL[1])));
      const steep = cameraPosition.y.div(max(sqrt(away.mul(away).add(cameraPosition.y.mul(cameraPosition.y))), 0.01)).clamp(0, 1).toVar();
      const pale = smoothstep(0.25, 1, away.div(fogFar)).mul(smoothstep(0.03, 0.12, steep)).mul(0.8);
      ends.assign(vec4(haze.horizon(across, away), max(max(fogged(away), pale), haze.before(away))));
      // Their feet stand in the mist that lies on the ground (./ground), of which there is next to none from above. And how the moon meets them.
      air.assign(vec2(
        smoothstep(6, 70, away).mul(smoothstep(0.24, 0.07, steep)).mul(0.55),
        here.a.mul(max(facing.dot(vec3(...MOON)), 0).div(MOON[1]).pow(5).min(4)),
      ));
      // From under the ground the eye is mirrored as they are.
      ray.assign(vec3(across.x, hangs ? height.add(cameraPosition.y) : height.sub(cameraPosition.y), across.y));
      return vec3(place.x, hangs ? height.negate() : height, place.y);
    })();
    material.fragmentNode = Fn(() => {
      const looks = normalize(ray).toVar(), back = reflect(looks, facing).toVar();
      // It is the ground's own stone (./ground), wet in the same places, so that the one goes over into the other.
      const steep = looks.dot(facing).abs().toVar(), flat = steep.oneMinus(), flat2 = flat.mul(flat).toVar(), flat4 = flat2.mul(flat2).toVar();
      const water = texture(wet, ray.xz.add(cameraPosition.xz).div(WET)).r.toVar();
      const mirror = flat4.mul(flat).mul(0.66).add(0.2).mul(water.mul(0.8).add(0.65)).min(0.94).toVar();
      const dull = mirror.mul(0.6).oneMinus().mul(water.mul(0.2).oneMinus()).mul(0.9);
      const stone = pool.mul(steep.mul(0.75).add(0.55)).add(vec3(0.014, 0.021, 0.034).mul(air.y)).mul(dull)
        .add(pool.mul(flat4.mul(water.mul(0.45).add(0.48)).mul(SHEEN))).add(vec3(0.004, 0.007, 0.013));
      const above = texture(sky, skyUV(vec3(back.x, back.y.abs(), back.z))).level(mix(2.6, 0.8, smoothstep(0.02, 0.2, facing.xz.length()))).rgb;
      const color = above.add(haze.above(ends.rgb, back.y.abs())).mul(mirror).add(stone).toVar();
      // The lit edges, no thinner than a pixel, and the light that runs down them.
      const metres = abs(off.xyz).mul(SLAB).toVar(), pixel = max(fwidth(metres), 0.0001).toVar(), wide = max(pixel.mul(0.6), 0.014).toVar();
      const line = wide.add(pixel.mul(0.5)).sub(metres).div(pixel).clamp(0, 1).mul(vec3(0.014).div(wide).add(0.12).min(1)).toVar();
      const beat = fract(off.w.mul(0.55).add(still ? 0 : time.mul(0.16))).toVar(), pulse = beat.mul(beat).mul(beat).mul(beat);
      const glow = metres.mul(-3.2).exp().dot(runs).mul(pulse.mul(0.2).add(0.05));
      // They sink into the ground where the dunes begin.
      const light = line.dot(runs.mul(pulse.mul(0.9).add(0.85)).add(0.2)).mul(smoothstep(0, 0.16, off.w)).toVar();
      color.addAssign(mix(vec3(0.17, 0.69, 0.95), vec3(0.82, 0.97, 1), smoothstep(0.5, 1.4, light)).mul(light.add(glow)));
      color.assign(mix(color, ends.rgb.mul(0.6), air.x.mul(off.w.max(0).mul(-3).exp())));
      return vec4(mix(color, ends.rgb, ends.w), 1);
    })();
    return material;
  }

  /** Whether the ground mirrors them (`ClientGraphics.mirrors`). */
  set mirrors(on: boolean) { this.#hanging.visible = on; }

  /** Has all the slabs of these squares be what is drawn. */
  show(squares: readonly { slabs: Float32Array }[]): void {
    const { geometry } = this.mesh, count = squares.reduce((sum, { slabs }) => sum + slabs.length, 0) / DATA;
    if (count > this.#data.count) this.#room(Math.max(256, Math.ceil(count * 1.5)));
    geometry.instanceCount = count;
    this.mesh.visible = count > 0;
    let at = 0;
    for (const { slabs } of squares) {
      this.#data.array.set(slabs, at);
      at += slabs.length;
    }
    this.#data.clearUpdateRanges();
    this.#data.addUpdateRange(0, at);
    this.#data.needsUpdate = count > 0;
  }

  dispose(): void {
    this.mesh.geometry.dispose();
    for (const material of this.mesh.material) material.dispose();
  }
}
