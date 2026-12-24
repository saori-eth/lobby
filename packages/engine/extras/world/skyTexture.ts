import * as THREE from 'three/webgpu';
import { Fn, If, cameraPosition, cameraProjectionMatrix, cameraViewMatrix, dot, float, mix, normalize, positionGeometry, select, sin, step, texture, time, varying, vec3, vec4 } from 'three/tsl';
import type { Node } from 'three/webgpu';
import { SKY_DISC, bakeSky } from './sky';
import type { SkyPixels } from './sky';
import type { Haze } from '../light/Haze';

/** Where in the sky's texture the light from `direction` is, which goes up and has a length of 1 (THE MAP in ./sky). */
export function skyUV(direction: Node<'vec3'>) {
  return direction.xz.div(direction.y.add(1)).mul(SKY_DISC / 2).add(0.5);
}

export function makeSky({ data, width, height }: SkyPixels = bakeSky()): THREE.DataTexture {
  const map = new THREE.DataTexture(data, width, height);
  map.magFilter = THREE.LinearFilter;
  map.minFilter = THREE.LinearMipmapLinearFilter;
  map.generateMipmaps = true;
  map.needsUpdate = true;
  return map;
}

/**
 * The sky as something in the scene, at the far end of the depth buffer and drawn after all else that is solid, so
 * that it costs nothing where a building stands before it. (The scene's own background is drawn first, over the
 * whole picture.) `reversed` says that depth runs from far to near, and `still` keeps the stars from flickering.
 *
 * Below the horizon it is the sky turned over and out of focus, which the ground lets through as its mirror (./ground). The camera sees no
 * farther than `far` metres, so from high up the ground ends short of the horizon: from there on it is the haze that the ground ends in.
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
  const end = varying(haze.horizon(positionGeometry.xz, positionGeometry.xz.length())) as Node<'vec3'>;
  material.fragmentNode = Fn(() => {
    const straight = normalize(looking);
    const ray = vec3(straight.x, straight.y.abs(), straight.z);
    const light = texture(map, skyUV(ray)).bias(select(straight.y.lessThan(0), 3.2, 0)).mul(vec4(1, 1, 1, straight.y.sign())).toVar();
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
    // A little beyond where the ground ends, which is all haze by then.
    const under = step(straight.y, 0).mul(step(cameraPosition.y.div(far * -0.9), straight.y));
    return vec4(mix(color, end, under), 1);
  })();
  const mesh = new THREE.Mesh(ball(), material);
  mesh.name = 'Sky';
  mesh.frustumCulled = false;
  mesh.renderOrder = 1;
  return mesh;
}

/**
 * A ball with a row of corners all along the horizon, where the haze is brightest, and the more rows the nearer to it. It has no more
 * corners than the haze needs: the graphics card does the pixels along the edge of two triangles twice.
 */
function ball(): THREE.BufferGeometry {
  const around = 40, above = 8, below = 5, corners: number[] = [], index: number[] = [];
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
