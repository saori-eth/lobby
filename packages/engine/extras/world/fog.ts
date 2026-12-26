// The fog over the street's ground as the materials read it. The ground is clear up to `FOG_BEGINS` of the street's distance (./streetDistance) and the fog is whole at `FOG_WHOLE` of it. It is
// measured across the ground, so from high up it is where it is on the street, but there it is no veil: things go into the black of the ground instead (`onto`). It takes what lies on the ground
// and the boxes of blocks. Buildings, people and what they ride stand clear of it: the buildings end nowhere, and people where nobody tells of them any more (`leaving`).

import { cameraPosition, float, fract, fwidth, max, min, positionWorld, renderGroup, sin, smoothstep, time, uniform, vec3 } from 'three/tsl';
import type * as THREE from 'three/webgpu';

import { FOG_BEGINS, FOG_WHOLE, PEOPLE_END, PEOPLE_FADE, STREET_DISTANCE } from './streetDistance';

export { FOG_BEGINS, FOG_WHOLE };

/** Where the fog begins and where it is whole, in metres. ../../systems/ClientStage sets both before each picture. */
export const fogNear = uniform(FOG_BEGINS * STREET_DISTANCE.normal).setGroup(renderGroup);
export const fogFar = uniform(FOG_WHOLE * STREET_DISTANCE.normal).setGroup(renderGroup);

/** How far across the ground the eye is from the surface being drawn, in metres. */
export function groundDistance(): THREE.Node<'float'> {
  return positionWorld.xz.sub(cameraPosition.xz).length();
}

/** How much of the fog lies over what is on the ground `distance` metres off, 0 to 1. */
export function fogged(distance: THREE.Node<'float'> = groundDistance()): THREE.Node<'float'> {
  return smoothstep(fogNear, fogFar, distance);
}

/** How much of a person, or of what they leave behind them, is gone `distance` metres off, 0 to 1. */
export function leaving(distance: THREE.Node<'float'>): THREE.Node<'float'> {
  return smoothstep(PEOPLE_FADE, PEOPLE_END, distance);
}

/** Between which ways of looking at the ground one comes to look onto it, 1 being straight down and 0 along it, and how much of the haze is left then. */
const ONTO = [0.006, 0.045] as const, LEFT = 0.1;

/**
 * Whether one looks along the ground, which is 0, or onto it, which is 1. Along it the street ends in the haze. From above it goes on as far as there is
 * ground, black and a mirror. `steep` is 1 straight down, and 0 or less at the horizon and over it.
 */
export function onto(steep: THREE.Node<'float'>): THREE.Node<'float'> {
  return smoothstep(ONTO[0], ONTO[1], steep);
}

/** The colour that the fog passes into, out of that of the haze at the horizon there. */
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
