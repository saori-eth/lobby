// The lamps of the avenues: a slim post every 32 m on both curbs. They shine on the ground and the buildings with the
// rest of the street's light (../../systems/ClientLight). All of them are one draw call, their reflections in the ground among it.

import { Fn, attribute, cameraPosition, float, max, mix, oneMinus, positionGeometry, positionWorld, select, smoothstep, step, uniform, varying, vec3, vec4 } from 'three/tsl';
import * as THREE from 'three/webgpu';
import { rulesOf } from '../block/BlockPlace';
import type { AreaGround } from '../block/BlockPlace';
import { DISTRICT_SIZE } from './grid';
import { endingHere, fogged } from './fog';
import { PAVEMENT } from './ground';
import { land, raised } from './relief';
import { HORIZON } from './sky';

/** The lamps stand this far apart along an avenue, in metres. */
export const LAMP_SPACING = 32;

/**
 * How far lamps are seen, in metres, and how far without the ground's reflections, where triangles are dear. Over
 * the last third of it they grow shorter, so none comes or goes at once.
 */
const REACH = 240;
const PLAIN_REACH = 110;

/**
 * How far off a lamp may shine on what the light of the street is baked for, in metres: on the corner of the widest box
 * (../light/lightGrid), which goes 576 m each way, from as far beyond it as light goes, once the camera has gone a `STEP`.
 */
const LIT = 960;

/** How far the camera goes before the lamps around it are picked anew, in metres. */
const STEP = 32;

const HEIGHT = 5;
/** A place that nobody comes to, in metres. */
const NOWHERE = 1e7;
const WIDTH = 0.12;

/** The lamps and what keeps them around the camera. */
export interface Lamps {
  mesh: THREE.Mesh;
  /** Whether the ground mirrors them (`ClientGraphics.mirrors`). */
  mirrors: boolean;
  /** Has the lamps around the place `x`, `z` stand on the curbs that `areas` give, and says whether they were picked anew. Cheap until the camera has gone some way. */
  follow(x: number, z: number, areas: readonly AreaGround[]): boolean;
  /** Where the lamps stand that shine on the street around the camera, seen or not: x and z in turn. */
  places(): number[];
}

/** How much of an avenue there is at a place along it (`Relief.lies`). */
type Lies = (alongZ: boolean, line: number, along: number) => number;

/** Where the lamps within `reach` of `x`, `z` stand: x and z in turn, in metres. There are none where the avenue that they would stand at has ended. */
export function lampsAround(x: number, z: number, areas: readonly AreaGround[] = [], reach = REACH, lies: Lies = () => 1): number[] {
  const places: number[] = [];
  const put = (alongZ: boolean, line: number, px: number, pz: number) => {
    if (Math.hypot(px - x, pz - z) <= reach && lies(alongZ, line, alongZ ? pz : px) > 0.6) places.push(px, pz);
  };
  const first = (at: number) => Math.floor((at - reach) / DISTRICT_SIZE);
  const last = (at: number) => Math.floor((at + reach) / DISTRICT_SIZE);
  for (let i = first(x); i <= last(x); i++) {
    for (let k = first(z); k <= last(z); k++) {
      // An area may leave no room for a pavement, and then none for a lamp.
      const curb = rulesOf(i, k, areas).margin - PAVEMENT;
      if (curb <= 0) continue;
      const [lowX, lowZ] = [i * DISTRICT_SIZE, k * DISTRICT_SIZE];
      for (let along = LAMP_SPACING; along < DISTRICT_SIZE; along += LAMP_SPACING) {
        if (along <= curb || along >= DISTRICT_SIZE - curb) continue;
        for (const [far, across] of [curb, DISTRICT_SIZE - curb].entries()) {
          put(true, i + far, lowX + across, lowZ + along);
          put(false, k + far, lowX + along, lowZ + across);
        }
      }
    }
  }
  return places;
}

/** A post without its ends, standing, and hanging under the ground as its own reflection. */
function post(): THREE.InstancedBufferGeometry {
  const position: number[] = [], index: number[] = [];
  const corners = [[-1, -1], [1, -1], [1, 1], [-1, 1]];
  for (const up of [1, -1]) {
    const from = position.length / 3;
    for (const y of [0, HEIGHT * up]) for (const [x, z] of corners) position.push(x * WIDTH / 2, y, z * WIDTH / 2);
    for (let a = 0; a < 4; a++) {
      const b = (a + 1) % 4;
      const [p, q] = up > 0 ? [a, b] : [b, a];
      index.push(from + p, from + p + 4, from + q, from + q, from + p + 4, from + q + 4);
    }
  }
  const geometry = new THREE.InstancedBufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
  geometry.setIndex(index);
  return geometry;
}

export function createLamps(): Lamps {
  const geometry = post();
  const material = new THREE.NodeMaterial();
  material.fog = false;
  const at = attribute('place', 'vec2');
  const reach = uniform(REACH);
  let mirrors = true;
  const tall = oneMinus(smoothstep(reach.mul(0.65), reach, at.sub(cameraPosition.xz).length()));
  // Never thinner than the picture can show: a post far away would come and go from pixel to pixel.
  const wide = max(1, at.sub(cameraPosition.xz).length().div(110));
  material.positionNode = positionGeometry.mul(vec3(wide, tall, wide)).add(vec3(at.x, 0, at.y));
  const up = land.up(at as THREE.Node<'vec2'>, false);
  raised(material, up);
  const shown = varying(land.shows(at as THREE.Node<'vec2'>, positionGeometry.y.abs(), up)) as THREE.Node<'float'>;
  const height = varying(positionGeometry.y.abs().div(HEIGHT)) as THREE.Node<'float'>;
  material.fragmentNode = Fn(() => {
    const light = step(float(0.7), height);
    // Under the ground it is a reflection, and the ground is not a perfect mirror.
    const color = mix(vec3(0.05, 0.06, 0.085), vec3(1, 0.8, 0.55), light.mul(select(positionWorld.y.lessThan(0), 0.7, 1)));
    return vec4(mix(color, endingHere(vec3(...HORIZON)), fogged(positionWorld.xz.sub(cameraPosition.xz).length())), select(positionWorld.y.lessThan(0), oneMinus(shown), 1));
  })();
  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = 'Street lamps';
  mesh.frustumCulled = false;

  let from: [number, number] | undefined;
  let by: readonly AreaGround[] | undefined;
  let version = NaN;
  const lies: Lies = (alongZ, line, along) => land.lies(alongZ, line, along);
  // Room for as many as there are anywhere on open ground, so that they are told the graphics card once. Where there is none there is one that is nowhere,
  // so that what draws them is built with the first picture, and not when the first one comes near.
  let places = new THREE.InstancedBufferAttribute(new Float32Array(512).fill(NOWHERE), 2);
  geometry.setAttribute('place', places);
  geometry.instanceCount = 1;
  return {
    mesh,
    get mirrors() { return mirrors; },
    set mirrors(on) {
      if (on === mirrors) return;
      mirrors = on;
      reach.value = on ? REACH : PLAIN_REACH;
      geometry.setDrawRange(0, on ? Infinity : geometry.index!.count / 2);
      from = undefined;
    },
    places: () => (from ? lampsAround(from[0], from[1], by, LIT, lies) : []),
    follow(x, z, areas) {
      if (!Number.isFinite(x) || !Number.isFinite(z)) return false;
      const same = by === areas || (by?.length === 0 && areas.length === 0);
      if (from && same && version === land.version && Math.hypot(x - from[0], z - from[1]) < STEP) return false;
      from = [x, z];
      by = areas;
      version = land.version;
      const found = lampsAround(x, z, areas, reach.value + STEP, lies);
      if (found.length > places.array.length) {
        geometry.dispose();
        places = new THREE.InstancedBufferAttribute(new Float32Array(found.length), 2);
        geometry.setAttribute('place', places);
      }
      (places.array as Float32Array).set(found.length ? found : [NOWHERE, NOWHERE]);
      places.needsUpdate = true;
      geometry.instanceCount = Math.max(1, found.length / 2);
      return true;
    },
  };
}
