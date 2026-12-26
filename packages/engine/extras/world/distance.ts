// What the distance does to the street as the materials read it. There is no fog over it: the ground, the buildings and the mountains are seen as far as there are any, with nothing before them but the
// thin haze of ../light/Haze (`ending`). What is small fades out before that (`ended`), and people do as far off as is chosen in the tablet (`leaving`).

import { cameraPosition, float, fract, fwidth, max, min, positionWorld, renderGroup, screenCoordinate, sin, smoothstep, time, uniform, vec2, vec3 } from 'three/tsl';
import type * as THREE from 'three/webgpu';

import { PEOPLE_DISTANCE, PEOPLE_FADE, SMALL_ENDS, SMALL_FADES, STREET_DISTANCE } from './streetDistance';

/** Where what is small ends, in metres (`STREET_DISTANCE`). ../../systems/ClientStage sets it before each picture. */
export const streetEnd = uniform(STREET_DISTANCE.normal).setGroup(renderGroup);

/** Where people end, in metres (`PEOPLE_DISTANCE`). ../../systems/ClientCrowd sets it before each picture. */
export const peopleEnd = uniform(PEOPLE_DISTANCE.normal as number).setGroup(renderGroup);

/** How far across the ground the eye is from the surface being drawn, in metres. */
export function groundDistance(): THREE.Node<'float'> {
  return positionWorld.xz.sub(cameraPosition.xz).length();
}

/** How much of what is small is gone `distance` metres off across the ground, 0 to 1. */
export function ended(distance: THREE.Node<'float'> = groundDistance()): THREE.Node<'float'> {
  return smoothstep(streetEnd.mul(SMALL_FADES), streetEnd.mul(SMALL_ENDS), distance);
}

/** How much of a person who is made of light, or of what anybody leaves behind them, is gone `distance` metres off across the ground, 0 to 1 (`gone` in ./streetDistance). */
export function leaving(distance: THREE.Node<'float'>): THREE.Node<'float'> {
  return smoothstep(peopleEnd.mul(PEOPLE_FADE), peopleEnd, distance);
}

// Whoever is not made of light goes bit by bit, or the renderer would have to blend them.

/** Whether the triangle `n` of a mesh is gone, of which `much` is, 0 to 1: they go all over it, one after the other. All three corners have to be put in one place then, and it costs no pixel. */
export function without(n: THREE.Node<'float'>, much: THREE.Node<'float'>): THREE.Node<'bool'> {
  return fract(n.add(0.5).mul(0.618034)).lessThan(much);
}

/** The same for the pixel that is being drawn. */
export function bare(much: THREE.Node<'float'>): THREE.Node<'bool'> {
  return fract(fract(screenCoordinate.xy.dot(vec2(0.06711056, 0.00583715))).mul(52.9829189)).lessThan(much);
}

/** Between which ways of looking at the ground one comes to look onto it, 1 being straight down and 0 along it, and how much of the haze is left then. */
const ONTO = [0.006, 0.045] as const, LEFT = 0.1;

/** Whether one looks along the ground, through the haze that lies on it, which is 0, or onto it, which is 1: from above it is black, and a mirror. `steep` is 1 straight down, and 0 or less at the horizon and over it. */
export function onto(steep: THREE.Node<'float'>): THREE.Node<'float'> {
  return smoothstep(ONTO[0], ONTO[1], steep);
}

/** The colour of the haze before a place on the ground, out of that at the horizon there. */
export function ending(horizon: THREE.Node<'vec3'>, onto: THREE.Node<'float'>): THREE.Node<'vec3'> {
  return horizon.mul(onto.mul(LEFT - 1).add(1));
}

/**
 * How much of what is over it the ground mirrors, `steep` being 1 straight down and 0 along it, and `water` how wet it is there, from 0 to 1. Along it that is nearly all,
 * dry or wet, or there would be a dark band under the horizon.
 */
export function mirroring(steep: THREE.Node<'float'>, water: THREE.Node<'float'> = float(0.5)): THREE.Node<'float'> {
  const flat = steep.oneMinus(), square = flat.mul(flat), wet = water.mul(0.5).add(0.8);
  return square.mul(square).mul(flat).mul(wet.mul(0.3).add(0.46)).add(wet.mul(0.2)).min(0.96);
}

/** `ending` for what stands on the street: what there would be to see in its place, which from above is the ground behind it and about what that mirrors of the sky. */
export function endingHere(horizon: THREE.Node<'vec3'>): THREE.Node<'vec3'> {
  const ray = cameraPosition.sub(positionWorld), steep = ray.y.div(max(ray.length(), 0.01)).clamp(0, 1), down = onto(steep);
  return ending(horizon, down).add(horizon.mul(mirroring(steep).mul(steep.mul(-5).exp()).mul(down)));
}

/** A stable order for cells that dissolve across the screen (../../systems/ClientEntry). */
export function cellSeed(cell: THREE.Node<'vec3'>): THREE.Node<'float'> {
  const hash = fract(cell.mul(0.1031)).toVar();
  hash.addAssign(hash.dot(hash.yzx.add(33.33)));
  return fract(hash.x.add(hash.y).mul(hash.z));
}

/** The cyan seam of a dissolving cell. The face coordinates are in cells, and `step` is how far they go in a pixel. */
export function cellLight(face: THREE.Node<'vec2'>, seed: THREE.Node<'float'>, consume: THREE.Node<'float'>, step: THREE.Node<'vec2'> = fwidth(fract(face))): THREE.Node<'vec3'> {
  const uv = fract(face);
  const edge = min(min(uv.x, uv.y), min(uv.x.oneMinus(), uv.y.oneMinus()));
  const pixel = max(max(step.x, step.y), 0.001);
  const pulse = smoothstep(0, 0.1, consume).mul(float(0.85).add(sin(time.mul(1.5).add(seed.mul(12))).mul(0.15)));
  const width = max(0.012, pixel.mul(0.5));
  const seam = smoothstep(width.sub(pixel.mul(0.5)), width.add(pixel.mul(0.5)), edge).oneMinus().mul(min(1, float(0.012).div(width)));
  return vec3(0.015, 0.75, 1).mul(pulse).mul(seam).mul(2.5);
}
