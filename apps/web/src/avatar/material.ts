// The one material that paints every avatar surface, from what the mesh writer stored per vertex:
// a colour, a kind of surface and a baked shade. How those are lit is in ../surface.ts, which what
// stands in a bubble is lit by too.
//
// It is a node material written in TSL, so the one description runs under WebGPU and under the WebGL 2
// the renderer falls back to (world.ts). The renderer moves the vertices with their bones itself for a
// skinned mesh.

import { Fn, attribute, vec4 } from 'three/tsl';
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
