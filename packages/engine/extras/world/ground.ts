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
// ground is solid and looks the sky up by itself, which gives the same picture for less.
//
// Where the world hands districts to areas with a margin of their own (./WorldList), the curb on each side of an
// avenue keeps to the margin of the district on that side. The ground knows the margins of the districts around
// the camera from a small texture, which `follow` writes anew when the camera comes into another district or the
// areas change.

import {
  Fn, If, abs, cameraPosition, exp, float, floor, fract, fwidth, max, min, mix, oneMinus,
  positionWorld, smoothstep, step, texture, time, uniform, varying, vec2, vec3, vec4,
} from 'three/tsl';
import * as THREE from 'three/webgpu';
import { BLOCK_MARGIN_M, rulesOf } from '../block/BlockPlace';
import type { AreaGround } from '../block/BlockPlace';
import { coverageGrain } from '../block/OutsideMaterial';
import { DISTRICT_SIZE, GROUND_SIZE } from './grid';
import { ending, fogFar, fogged, mirroring, onto } from './fog';
import { blurred, letThrough, paint, skyUV, unpainted } from './skyTexture';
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
 * In how many tiles along each side the sheet is drawn. In one piece it is cut off right before the eye, from corners
 * kilometres away, and how deep it lies then comes out wrong by a hand's breadth or more from some places: enough to
 * hide feet, wheels and what lies on the ground.
 *
 * The sheet goes along with the eye. A corner of a tile that is exactly beside or below the eye of somebody who looks
 * level leaves the graphics card nothing to go by, and the tiles around it come out blank. So the eye is over the middle
 * of one, which an odd number has, and the sheet is turned a little from the ways that people face.
 */
const GROUND_TILES = 49;
const GROUND_TURN = 0.4;

/** How far apart the lights that run along a curb are, in metres, and how fast they go, in metres a second. */
const RUN = 64, RUNS = 22;

/** How bright the avenues still are, seen from high up, where the fog hides all else that is on the ground. */
const BEYOND = 0.3;

/** The ground, and what keeps its curbs to the margins of the districts around the camera. */
export interface Ground {
  mesh: THREE.Mesh;
  /** Whether it lets through what hangs under it, or is solid and mirrors the sky alone. */
  mirrors: boolean;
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

/** Slabs of dark, wet stone, four metres wide, that mirror the street, and the avenues between the districts of 256 m. `still` keeps the mist from drifting, and the camera sees no farther than `far` metres. */
export function createGround(sky: THREE.Texture, light: StreetLight, haze: Haze, { still = false, far = 2000 } = {}): Ground {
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

  const make = (clear: boolean) => {
    const material = new THREE.NodeMaterial();
    material.fog = false;
    if (clear) letThrough(material);
    // What the ground ends in, worked out at the corners of its tiles: it changes little from one to the next where any of it is seen.
    const across = positionWorld.xz.sub(cameraPosition.xz);
    const horizon = varying(haze.horizon(across, across.length())) as THREE.Node<'vec3'>;
    material.fragmentNode = Fn(() => {
      const p = positionWorld.xz;
      const ray = positionWorld.sub(cameraPosition);
      const distance = ray.length().toVar();
      const pixel = fwidth(p).toVar();
      const near = oneMinus(smoothstep(14, 68, distance));
      // 1 straight down and 0 along the ground.
      const steep = cameraPosition.y.div(max(distance, 0.01)).clamp(0, 1);
      const flat = oneMinus(steep);
      const flat2 = flat.mul(flat);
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
      const joint = grid(seam, 0.017);
      const rim = grid(seam.add(0.033), 0.007);
      const whole = oneMinus(joint.mul(0.85));
      // The light on it (../light/StreetLight): the moon's, and as much of the rest as is more than the sky gives everywhere, the
      // stronger the more it counts, so that a sign or a lamp stands in a pool of its light and the open street stays dark.
      const lit = light.onGround(p, clear ? undefined : coverageGrain());
      const spill = max(lit.rgb.sub(0.2), 0).toVar();
      const dull = oneMinus(mirror.mul(0.6)).mul(oneMinus(water.mul(0.2))).mul(0.9);
      const most = max(max(spill.r, spill.g), spill.b).toVar();
      const pool = spill.mul(spill.add(most)).mul(most.mul(POOL[0] / 2).div(most.mul(most).add(POOL[1] ** 2))).toVar();
      // Wet stone throws light on the way it goes: the flatter one looks over a pool of it, the brighter that is.
      const sheen = flat2.mul(flat2).mul(water.mul(0.45).add(0.48)).mul(SHEEN);
      const stone = pool.mul(steep.mul(0.75).add(0.55)).add(vec3(...MOONLIT).mul(lit.a)).mul(dull).add(pool.mul(sheen)).add(vec3(...STONE));
      const color = stone.mul(whole).add(vec3(0.15, 0.28, 0.38).mul(rim.mul(0.72))).toVar();
      // What shines on it by itself: the pins, the curbs and the paint.
      const lines = vec3(0).toVar(), beyond = float(0).toVar();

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
      If(near.greaterThan(0).and(corner.lessThan(0.2)), () => {
        const pins = grid(seam, 0.012).mul(oneMinus(smoothstep(0.085, 0.2, corner))).mul(near);
        lines.addAssign(vec3(0.82, 0.97, 1).mul(pins.mul(0.66)));
      });

      // The curb and the light it gives, as far as that reaches: most of the ground has none of it.
      If(abs(curb).lessThan(curbPixel.add(3.2)), () => {
        const neon = glow(curb, 0.14).mul(0.41).add(glow(curb, 0.58).mul(0.13));
        const strip = stroke(curb, curbPixel, 0.019, 12);
        // Light runs along it, away from each crossing.
        const ahead = fract(along.div(RUN).sub(time.mul(RUNS / RUN))), run = still ? float(0) : ahead.pow(9).mul(smoothstep(1, 0.93, ahead)).mul(1.8).toVar();
        const second = stroke(curb.sub(0.12), curbPixel, 0.006, 12);
        const inlay = stroke(curb.add(0.16), curbPixel, 0.036, 12)
          .mul(oneMinus(smoothstep(0.23, 0.25, abs(repeat(along, 4))))).mul(near);
        lines.addAssign(vec3(0.17, 0.69, 0.95).mul(neon.mul(run.mul(1.1).add(1)).add(second.mul(0.68)))
          .add(vec3(0.82, 0.97, 1).mul(strip.mul(run.mul(0.4).add(still ? 1 : 0.75)).add(run.mul(neon).mul(0.5))))
          .add(vec3(1, 0.74, 0.4).mul(inlay)));
        // From high up the avenues go on as thin lines, and are gone before the ground ends.
        beyond.assign(oneMinus(smoothstep(0, curbPixel.mul(1.2), abs(curb))).mul(oneMinus(smoothstep(12, 50, curbPixel)))
          .mul(smoothstep(0.02, 0.08, steep)).mul(smoothstep(0.4, 1.1, distance.div(fogFar))).mul(smoothstep(far * 0.95, far * 0.45, distance)).mul(run.mul(1.5).add(1)).mul(BEYOND));
      });
      If(street.lessThan(breadth.add(0.1)), () => {
        // A broken line along the middle of an avenue, 6 m of it in every 12, which ends before a crossing.
        // Looking down the road, one pixel spans far more metres along a dash than across it. Filter the two
        // directions separately, averaging paint and gap when a whole repeat fits in a pixel.
        const half = max(length.mul(0.5), 0.0001);
        const dash = oneMinus(smoothstep(float(3).sub(half), half.add(3), abs(repeat(along, 12))));
        const start = off.add(3);
        const middle = stroke(street, breadth, 0.09, 12)
          .mul(mix(dash, float(0.5), smoothstep(6, 12, length)))
          .mul(smoothstep(start.sub(half), start.add(half), along));
        lines.addAssign(vec3(1, 0.74, 0.4).mul(middle.mul(0.8)));
      });
      // Along the ground the fog hides all of it. From above it leaves the mirror, so that the plain goes on, black, to the feet of the mountains.
      const away = ray.xz.length().toVar(), down = onto(steep).toVar(), end = ending(horizon, down).toVar();
      const fog = max(fogged(away), haze.before(away)).toVar(), hidden = fog.mul(oneMinus(down)).toVar();
      // A thin mist lies on the ground and drifts. One looks through the more of it the flatter one looks, and it has the light that is there.
      // From above there is next to none. Where the ground is solid it lies on the water, which has been looked up already.
      const mist = float(0).toVar();
      If(steep.lessThan(MIST_FLAT[0]), () => {
        const drift = clear ? texture(wet, p.div(MIST_WIDE).add(vec2(...WIND).mul(still ? 0 : time))).level(distance.div(40).min(5)).r : water;
        const through = min(float(MIST_HIGH).div(max(steep, 0.004)), 60).mul(smoothstep(MIST_FLAT[0], MIST_FLAT[1], steep));
        mist.assign(oneMinus(exp(through.mul(drift.mul(drift).mul(0.6).add(0.24)).mul(-MIST_THICK))));
        color.assign(mix(color, pool.mul(MIST_LIGHT).add(horizon.mul(MIST_SKY)), mist));
      });
      color.addAssign(lines.mul(oneMinus(mist.mul(MIST_LINES))));
      const distant = vec3(0.17, 0.69, 0.95).mul(beyond);
      const through = mirror.mul(whole).mul(oneMinus(hidden)).mul(oneMinus(mist.mul(oneMinus(fog)))).toVar();
      if (clear) return vec4(mix(color, end, fog).add(distant), oneMinus(through));
      const above = texture(sky, skyUV(ray.normalize().mul(vec3(1, -1, 1)))).level(blurred(steep)).rgb.add(haze.above(horizon, steep));
      return vec4(mix(color, end, fog).add(above.mul(through)).add(distant), 1);
    })();
    return material;
  };
  let mirrors = true;
  const glass: { clear?: THREE.NodeMaterial; solid?: THREE.NodeMaterial } = { clear: make(true) };
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(GROUND_SIZE, GROUND_SIZE, GROUND_TILES, GROUND_TILES), glass.clear);
  mesh.rotation.set(-Math.PI / 2, 0, GROUND_TURN);
  mesh.frustumCulled = false;
  // Before everything else that is seen through, the lowest of the panels (../panels/PanelMesh) among it. When it is
  // solid it comes after the buildings and before the sky (./skyTexture), which then is not drawn under it.
  const CLEAR = -10, SOLID = 0.5;
  mesh.renderOrder = CLEAR;
  return {
    mesh,
    rain(water) { paint(wet, water, WET_SIDE); },
    get mirrors() { return mirrors; },
    set mirrors(on) {
      if (on === mirrors) return;
      mirrors = on;
      mesh.material = on ? (glass.clear ??= make(true)) : (glass.solid ??= make(false));
      mesh.renderOrder = on ? CLEAR : SOLID;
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
