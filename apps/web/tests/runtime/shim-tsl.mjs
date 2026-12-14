// The shim's 'three/tsl' (see street-shim.mjs): all of three's own TSL, and the four names of the
// contract that three does not have, each carried out here with three's own means and on this page's
// renderer: `mirror` is three's reflector, `sceneColor` is the picture of a real pass, `bloom` is
// three's bloom, and `discard` is three's `Discard` as an expression.
import { bloom as glow } from 'three/addons/tsl/display/BloomNode.js';
import { Discard, Fn, float, reflector } from 'three/tsl';
import { state } from './shim-state.mjs';

export * from 'three/tsl';

/** The scene's colour before tone mapping. */
export const sceneColor = state.scenePass.getTextureNode('output');

/** The glow of a node. */
export const bloom = (node, strength = 1, radius = 0.5, threshold = 1) => glow(node, strength, radius, threshold);

/**
 * What a flat mirror at height `y`, facing up, shows: three's reflector, laid flat in the scene.
 * `distort` is added to where its picture is read.
 */
export function mirror({ y = 0, resolution = 1, distort = null } = {}) {
  const node = reflector({ resolutionScale: resolution });
  node.target.rotateX(-Math.PI / 2);
  node.target.position.y = y;
  state.scene.add(node.target);
  if (distort) node.uvNode = node.uvNode.add(distort);
  return node;
}

/** Draws nothing where `test` holds, and is `otherwise` elsewhere. The street uses none: this is not exercised. */
export const discard = (test, otherwise = 1) => Fn(() => { Discard(test); return float(otherwise); })();
