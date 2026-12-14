// How a surface that a mesh writer made is lit: the one formula for avatars (avatar/material.ts) and
// for what stands in a block (blueprint/material.ts), so that a person and a thing beside them are
// in the same light. It needs no textures and no lights in the scene.
//
// Three kinds of surface (avatar/writer.ts): matte, lit by a fixed key light from above and in front,
// a little from the sky, and a rim in the world's cyan; glow, unlit; and spirit, a shadow with a lit
// edge, used on the explorer’s visor.
//
// It is written in TSL, so the one description runs under WebGPU and under the WebGL 2 the renderer
// falls back to (world.ts). The renderer hands it the surface's normal in the world, turned to face the
// eye on the back of a sheet.

import { cameraPosition, dot, max, normalWorld, oneMinus, positionWorld, pow, select, smoothstep, vec3 } from 'three/tsl';
import * as THREE from 'three/webgpu';
import { GLOW, MATTE, SPIRIT } from './avatar/writer';

/** Where the key light comes from: above, a little to the right and in front. */
const KEY_LIGHT = new THREE.Vector3(0.35, 0.8, -0.45).normalize();

/**
 * The colour of the surface at this pixel in linear light, before the scene's fog. `dye` is its own
 * colour in linear light, `kind` one of the kinds of surface and `shade` what the writer baked in,
 * where 1 leaves the colour alone. A material ends with `display` (world.ts) over what this gives.
 */
export function surface(dye: THREE.Node<'vec3'>, kind: THREE.Node<'float'>, shade: THREE.Node<'float'>): THREE.Node<'vec3'> {
  const view = cameraPosition.sub(positionWorld).normalize();
  // 0 where the surface faces the eye, 1 where it turns away from it.
  const away = oneMinus(max(dot(normalWorld, view), 0));

  const key = max(dot(normalWorld, vec3(KEY_LIGHT)), 0);
  const sky = normalWorld.y.mul(0.5).add(0.5);
  const lit = sky.mul(0.26).add(key.mul(0.5)).add(0.34);
  const matte = dye.mul(shade).mul(lit).add(vec3(0, 0.5, 0.7).mul(pow(away, 3)).mul(0.22));
  const glow = dye.mul(1.25);
  // A spirit: nearly black where it faces you, lit in its own colour where it turns away.
  const horizon = smoothstep(0.06, 0.32, normalWorld.y).mul(oneMinus(smoothstep(0.32, 0.65, normalWorld.y)));
  const spirit = dye.mul(0.012).add(vec3(0.002, 0.004, 0.007))
    .add(dye.mul(pow(away, 3.2)).mul(shade).mul(1.3)).add(vec3(0.06, 0.09, 0.23).mul(horizon));

  // A vertex's kind is a whole number, and what lies between two vertices is one kind or the other.
  return select(kind.greaterThan((GLOW + SPIRIT) / 2), spirit, select(kind.greaterThan((MATTE + GLOW) / 2), glow, matte));
}
