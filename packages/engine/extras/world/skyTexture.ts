import * as THREE from 'three/webgpu';
import { Fn, If, atan, cameraPosition, cameraProjectionMatrix, cameraViewMatrix, dot, float, max, mix, normalize, oneMinus, positionGeometry, select, sin, smoothstep, texture, time, varying, vec2, vec3, vec4 } from 'three/tsl';
import type { Node } from 'three/webgpu';
import { HORIZON_TOP, SKY_DISC } from './sky';
import type { Horizon } from './sky';
import { land } from './relief';
import { ending, mirroring, onto } from './fog';
import { BLUR, BLURS } from './wet';
import type { Haze } from '../light/Haze';

/** Where in the sky's texture the light from `direction` is, which goes up and has a length of 1 (THE MAP in ./sky). */
export function skyUV(direction: Node<'vec3'>) {
  return direction.xz.div(direction.y.add(1)).mul(SKY_DISC / 2).add(0.5);
}

/** Has a material let through what is drawn already, by as much as its alpha leaves over, and add its own colour to that. */
export function letThrough(material: THREE.NodeMaterial): void {
  material.transparent = true;
  material.blending = THREE.CustomBlending;
  material.blendSrc = THREE.OneFactor;
  material.blendDst = THREE.OneMinusSrcAlphaFactor;
}

/** The land that stands all around, as the ground and the glass of the street mirror it (`Horizon` in ./sky). */
export class Ranges {
  readonly #map = unpainted();

  constructor() {
    this.#map.wrapT = THREE.RepeatWrapping;
    this.#map.minFilter = THREE.LinearFilter;
    this.#map.generateMipmaps = false;
  }

  /** From now on it is this. */
  become({ data, width, height }: Horizon): void { paint(this.#map, data, width, height); }

  /** Puts it before `heaven`, the colour of the sky in a direction that goes up and has a length of 1. */
  before(heaven: Node<'vec3'>, way: Node<'vec3'>): Node<'vec3'> {
    return Fn(() => {
      const color = vec3(heaven).toVar(), rise = way.y.div(max(way.xz.length(), 0.001).mul(HORIZON_TOP)).toVar();
      If(rise.lessThan(1), () => {
        const seen = texture(this.#map, vec2(rise, atan(way.z, way.x).div(2 * Math.PI))).level(float(0));
        color.assign(color.mul(seen.a.oneMinus()).add(seen.rgb));
      });
      return color;
    })() as Node<'vec3'>;
  }
}

/** Which of the smaller pictures of the sky's texture the ground mirrors in the direction that goes up by `up`. */
export function blurred(up: Node<'float'>): Node<'float'> {
  return mix(float(BLUR[0]), float(BLUR[1]), smoothstep(BLURS[0], BLURS[1], up)) as Node<'float'>;
}

/** A texture without its picture, which `paint` gives it once. Until then it is drawn as nothing. */
export function unpainted(format: THREE.PixelFormat = THREE.RGBAFormat): THREE.DataTexture {
  const map = new THREE.DataTexture(null, 1, 1, format);
  map.magFilter = THREE.LinearFilter;
  map.minFilter = THREE.LinearMipmapLinearFilter;
  map.generateMipmaps = true;
  return map;
}

export function paint(map: THREE.DataTexture, data: Uint8Array<ArrayBuffer>, width: number, height = width): void {
  map.image = { data, width, height };
  map.needsUpdate = true;
}

/**
 * The sky as something in the scene, at the far end of the depth buffer and drawn after all else that is solid, so
 * that it costs nothing where a building stands before it. (The scene's own background is drawn first, over the
 * whole picture.) `reversed` says that depth runs from far to near, and `still` keeps the stars from flickering.
 *
 * Below the horizon it is the sky turned over and out of focus, as the ground mirrors it (./ground), which is seen where that ends: `far` metres away,
 * so from high up that is short of the horizon, and from there on it is the haze that the ground ends in. No more of it is
 * drawn than the ground leaves (`trimSky`).
 */
export function createSky(map: THREE.Texture, haze: Haze, { still = false, reversed = false, far = 2000 } = {}): THREE.Mesh {
  const material = new THREE.NodeMaterial();
  material.fog = false;
  material.depthWrite = false;
  material.side = THREE.BackSide;
  // A ball around the eye: only the direction to a corner counts, and not how far away it is.
  const corner = cameraProjectionMatrix.mul(vec4(cameraViewMatrix.mul(vec4(positionGeometry, 0)).xyz, 1));
  material.vertexNode = vec4(corner.xy, reversed ? float(0) : corner.w, corner.w);
  const looking = varying(positionGeometry) as Node<'vec3'>;
  // The haze changes slowly from place to place, so it is looked up at the corners.
  const glow = varying(haze.at(skyUV(vec3(positionGeometry.x, positionGeometry.y.abs(), positionGeometry.z)))) as Node<'vec3'>;
  material.fragmentNode = Fn(() => {
    const straight = normalize(looking);
    const ray = vec3(straight.x, straight.y.abs(), straight.z);
    // On a common screen a pixel of the sky's picture is a little larger than one of the screen, which the bias is on top of.
    const light = texture(map, skyUV(ray)).bias(select(straight.y.lessThan(0), blurred(ray.y).add(0.6), 0)).mul(vec4(1, 1, 1, straight.y.sign())).toVar();
    const color = light.rgb.add(glow).toVar();
    // Only the star contribution flickers, and only in the sky itself. Two slow waves keep nearby stars
    // out of sync while their positions stay fixed when the camera turns.
    if (!still) {
      If(light.a.greaterThan(0), () => {
        const phase = dot(ray, vec3(91, 147, 61));
        const pulse = sin(phase.add(time.mul(3.6))).mul(0.17)
          .add(sin(dot(ray, vec3(-167, 83, 42)).sub(time.mul(5.2))).mul(0.11));
        color.addAssign(light.a.mul(pulse));
      });
    }
    return vec4(color, 1);
  })();
  const mesh = new THREE.Mesh(ball(), material);
  mesh.name = 'Sky';
  mesh.frustumCulled = false;
  mesh.renderOrder = 1;
  mesh.add(createRim(haze, reversed, far));
  return mesh;
}

/** Has the sky be drawn as far below the horizon as may be seen by an eye so many metres up. */
export function trimSky(sky: THREE.Mesh, up: number): void {
  // The ground ends at a quarter of the way down from there, or less. The rows are from the lowest on.
  sky.geometry.setDrawRange(up > 400 ? 0 : (BELOW - 2) * AROUND * 6, Infinity);
}

/**
 * What there is between the horizon and where the ground ends, drawn over the sky: haze, and from high up what the ground is by then (./ground), so that one does
 * not see it end. From the street it is thinner than a pixel.
 */
function createRim(haze: Haze, reversed: boolean, far: number): THREE.Mesh {
  const around = 40, geometry = new THREE.BufferGeometry(), corners: number[] = [], index: number[] = [];
  for (let k = 0; k <= around; k++) {
    const turn = (k % around) * 2 * Math.PI / around;
    for (const below of [0, 1]) corners.push(Math.cos(turn), below, Math.sin(turn));
    if (k < around) index.push(k * 2, k * 2 + 1, k * 2 + 2, k * 2 + 2, k * 2 + 1, k * 2 + 3);
  }
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(corners, 3));
  geometry.setIndex(index);
  const material = new THREE.NodeMaterial();
  material.fog = false;
  material.depthWrite = false;
  material.side = THREE.DoubleSide;
  letThrough(material);
  // A little farther down than the ground ends, which is all haze by then.
  const direction = vec3(positionGeometry.x, positionGeometry.y.mul(cameraPosition.y.add(land.under).max(0).add(20)).div(far * -0.9), positionGeometry.z);
  const corner = cameraProjectionMatrix.mul(vec4(cameraViewMatrix.mul(vec4(direction, 0)).xyz, 1));
  material.vertexNode = vec4(corner.xy, reversed ? float(0) : corner.w, corner.w);
  const horizon = varying(haze.horizon(positionGeometry.xz, float(1))) as Node<'vec3'>;
  material.fragmentNode = Fn(() => {
    const steep = (varying(direction) as Node<'vec3'>).normalize().y.negate().toVar(), down = onto(steep).toVar();
    return vec4(ending(horizon, down), oneMinus(mirroring(steep).mul(down)));
  })();
  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = 'Rim';
  mesh.frustumCulled = false;
  // Right after the ground, and before all else that is seen through.
  mesh.renderOrder = -9;
  return mesh;
}

/** How many corners a row of the ball has, and how many rows of them there are below the horizon. */
const AROUND = 40, BELOW = 5;

/**
 * A ball with a row of corners all along the horizon, where the haze is brightest, and the more rows the nearer to it. It has no more
 * corners than the haze needs: the graphics card does the pixels along the edge of two triangles twice.
 */
function ball(): THREE.BufferGeometry {
  const around = AROUND, above = 8, below = BELOW, corners: number[] = [], index: number[] = [];
  for (let row = -below; row <= above; row++) {
    const up = row / (row < 0 ? below : above), rise = up * Math.abs(up) * Math.PI / 2;
    for (let k = 0; k <= around; k++) {
      const turn = (k % around) * 2 * Math.PI / around;
      corners.push(Math.cos(turn) * Math.cos(rise), Math.sin(rise), Math.sin(turn) * Math.cos(rise));
      if (row === above || k === around) continue;
      const a = (row + below) * (around + 1) + k, b = a + around + 1;
      index.push(a, b, a + 1, a + 1, b, b + 1);
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(corners, 3));
  geometry.setIndex(index);
  return geometry;
}
