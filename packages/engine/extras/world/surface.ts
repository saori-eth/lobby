// How a surface that a mesh writer made is lit: the one formula for avatars (../avatar/AvatarMaterial.ts) and
// for what stands in a block (../block/OutsideMaterial.ts), so that a person and a thing beside them are
// in the same light. It needs no lights in the scene.
//
// Three kinds of surface (../avatar/AvatarWriter.ts): matte, lit by a fixed key light from above and in front,
// a little from the sky, and a rim in the world's cyan; glow, unlit; and spirit, a shadow with a lit
// edge, which is what the base humanoid is made of. What people ride is of more kinds beside these, which ./finish has.
//
// It is written in TSL, so the one description runs under WebGPU and under the WebGL 2 the renderer
// falls back to (../../systems/ClientGraphics.ts). The renderer hands it the surface's normal in the world, turned to face the
// eye on the back of a sheet.

import { If, cameraPosition, dot, max, normalWorld, oneMinus, positionWorld, pow, select, vec3 } from 'three/tsl';
import * as THREE from 'three/webgpu';
import { GLOW, MATTE, SPIRIT } from '../avatar/AvatarWriter';
import { FINISHED } from '../avatar/MountFinish';
import { finish, steps } from './finish';

/** Where the key light comes from: above, a little to the right and in front. */
const KEY_LIGHT = new THREE.Vector3(0.35, 0.8, -0.45).normalize();

/**
 * The colour of the surface at this pixel in linear light, before the scene's fog. `dye` is its own
 * colour in linear light, `kind` one of the kinds of surface and `shade` what the writer baked in,
 * where 1 leaves the colour alone. A material ends with `display` (./display.ts) over what this gives.
 *
 * With `finishes` it may be one of those of a mount, or have pictures. They are behind a branch, so that whoever draws none pays for none. Call it within an `Fn`.
 */
export function surface(dye: THREE.Node<'vec3'>, kind: THREE.Node<'float'>, shade: THREE.Node<'float'>, finishes = false): THREE.Node<'vec3'> {
  const view = cameraPosition.sub(positionWorld).normalize();
  if (!finishes) return plain(dye, kind, shade, view);
  const out = vec3(0).toVar(), [normal, eye] = [normalWorld.toVar(), view.toVar()], change = steps(dye);
  If(kind.greaterThan(FINISHED - 0.5), () => {
    out.assign(finish(dye, kind, shade, normal, eye, change));
  }).Else(() => {
    out.assign(plain(dye, kind, shade, view));
  });
  return out;
}

/** What an avatar is made of. */
function plain(dye: THREE.Node<'vec3'>, kind: THREE.Node<'float'>, shade: THREE.Node<'float'>, view: THREE.Node<'vec3'>): THREE.Node<'vec3'> {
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
  return select(kind.greaterThan((GLOW + SPIRIT) / 2), spirit, select(kind.greaterThan((MATTE + GLOW) / 2), glow, matte));
}
