// The one material that paints every avatar surface, from what the mesh writer stored per vertex:
// a colour, a kind of surface and a baked shade. It needs no textures and no lights in the scene.
//
// Three kinds of surface (writer.ts): matte, lit by a fixed key light from above and in front, a
// little from the sky, and a rim in the world's cyan; glow, unlit; and spirit, a shadow with a lit
// edge, which is what the base humanoid is made of.
//
// It is a node material written in TSL, so the one description runs under WebGPU and under the WebGL 2
// the renderer falls back to (world.ts). The renderer moves the vertices with their bones itself for a
// skinned mesh, and hands this the surface's normal in the world, turned to face the eye on the back of a sheet.

import { Fn, attribute, cameraPosition, dot, max, normalWorld, oneMinus, positionWorld, pow, select, vec3, vec4 } from 'three/tsl';
import * as THREE from 'three/webgpu';
import { display } from '../world';
import { GLOW, MATTE, SPIRIT } from './writer';

/** Where the key light comes from: above, a little to the right and in front. */
const KEY_LIGHT = new THREE.Vector3(0.35, 0.8, -0.45).normalize();

export const avatarMaterial = new THREE.NodeMaterial();
// Ribbons and patches are single sheets, seen from both sides.
avatarMaterial.side = THREE.DoubleSide;
// The scene's fog is laid over what this gives (`fog` is on for a node material).
avatarMaterial.fragmentNode = Fn(() => {
  const dye = attribute('dye', 'vec3');
  const surface = attribute('surface', 'vec2');
  const kind = surface.x;
  const shade = surface.y;
  const view = cameraPosition.sub(positionWorld).normalize();
  // 0 where the surface faces the eye, 1 where it turns away from it.
  const away = oneMinus(max(dot(normalWorld, view), 0));

  const key = max(dot(normalWorld, vec3(KEY_LIGHT)), 0);
  const sky = normalWorld.y.mul(0.5).add(0.5);
  const lit = sky.mul(0.26).add(key.mul(0.5)).add(0.34);
  const matte = dye.mul(shade).mul(lit).add(vec3(0, 0.5, 0.7).mul(pow(away, 3)).mul(0.22));
  const glow = dye.mul(1.25);
  // A spirit: nearly black where it faces you, lit in its own colour where it turns away.
  const spirit = dye.mul(0.012).add(vec3(0.002, 0.004, 0.007)).add(dye.mul(pow(away, 3.2)).mul(shade).mul(1.3));

  // A vertex's kind is a whole number, and what lies between two vertices is one kind or the other.
  const color = select(kind.greaterThan((GLOW + SPIRIT) / 2), spirit, select(kind.greaterThan((MATTE + GLOW) / 2), glow, matte));
  return vec4(display(color), 1);
})();
