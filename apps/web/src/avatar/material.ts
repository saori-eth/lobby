// The one material that paints every avatar surface, from what the mesh writer stored per vertex:
// a colour, a kind of surface and a baked shade. How those are lit is in ../surface.ts, which what
// stands in a block is lit by too.
//
// It is a node material written in TSL, so the one description runs under WebGPU and under the WebGL 2
// the renderer falls back to (world.ts). The renderer moves the vertices with their bones itself for a
// skinned mesh.

import { Fn, attribute, exp, mix, oneMinus, positionLocal, smoothstep, userData, vec3, vec4 } from 'three/tsl';
import * as THREE from 'three/webgpu';
import { surface } from '../surface';
import { display } from '../world';

export const avatarMaterial = new THREE.NodeMaterial();
// Ribbons and patches are single sheets, seen from both sides.
avatarMaterial.side = THREE.DoubleSide;
// The scene's fog is laid over what this gives (`fog` is on for a node material).
avatarMaterial.fragmentNode = Fn(() => {
  // The writer's `dye` is the colour in linear light, and its `surface` the kind and the shade.
  const stored = attribute('surface', 'vec2');
  return vec4(display(surface(attribute('dye', 'vec3'), stored.x, stored.y)), 1);
})();

// One translucent quad per avatar. The dark centre anchors the feet, and the
// wider pool picks up the avatar's colour even on the unlit parts of the grid.
export const contactMaterial = new THREE.NodeMaterial();
contactMaterial.transparent = true;
contactMaterial.depthWrite = false;
contactMaterial.fragmentNode = Fn(() => {
  const color = userData('tint', 'color') as unknown as THREE.Node<'vec3'>;
  const p = positionLocal.xz;
  const d2 = p.dot(p);
  const shadow = exp(d2.mul(-14)).mul(0.95);
  const pool = oneMinus(smoothstep(0.015, 0.45, d2)).mul(0.21);
  return vec4(mix(color, vec3(0.002, 0.003, 0.014), shadow), shadow.add(pool.mul(oneMinus(shadow))));
})();
