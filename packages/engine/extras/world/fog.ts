// The street's fog as the materials read it: one band for everything outside the blocks' insides, the scene's
// fog included. The street is clear up to `FOG_BEGINS` of the view distance (./viewDistance) and the fog is whole
// at `FOG_WHOLE` of it, a little before previews stop being drawn and the node stops sending them, so what comes
// and goes at the edge is never seen to. It is measured across the ground, so from high up it is where it is on the
// street, but there it is no veil: things go into the black of the ground instead (`onto`). Buildings do not merely grey out in it: `dissolving` takes them apart, cell by cell, with a lit seam, so
// it is plain what is being let go of.

import { If, abs, cameraPosition, float, floor, fract, fwidth, max, min, mix, positionWorld, renderGroup, select, sin, smoothstep, time, uniform, vec3 } from 'three/tsl';
import type * as THREE from 'three/webgpu';

import { FOG_BEGINS, FOG_WHOLE } from './viewDistance';

export { FOG_BEGINS, FOG_WHOLE };

/** Where the fog begins and where it is whole, in metres. ../../systems/ClientStage sets both before each picture. */
export const fogNear = uniform(FOG_BEGINS * 1024).setGroup(renderGroup);
export const fogFar = uniform(FOG_WHOLE * 1024).setGroup(renderGroup);

/** How far across the ground the eye is from the surface being drawn, in metres. */
export function groundDistance(): THREE.Node<'float'> {
  return positionWorld.xz.sub(cameraPosition.xz).length();
}

/** How much of the fog lies over a surface `distance` metres off, 0 to 1: the curve of three's own range fog. */
export function fogged(distance: THREE.Node<'float'> = groundDistance()): THREE.Node<'float'> {
  return smoothstep(fogNear, fogFar, distance);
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

/** The colour that the street's fog passes into, out of that of the haze at the horizon there. */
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

/** A stable order for dissolving cells on a building or across the screen. */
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

/** How big a cell of a building is that the fog takes away at a time, in metres. */
const CELL = 2;

/**
 * How the fog takes a building's surface at this pixel: whole before the band, taken apart in it a cell of `CELL`
 * metres at a time, each in its own moment, with a lit seam around a cell that is going, and the horizon's colour at
 * its end. A pixel whose cell is gone is discarded. `normal` is the surface's, in the world, and `place` where it
 * is. Call it outside any branch: it asks the neighbouring pixels. What it gives back changes a variable `color`
 * and costs next to nothing before the band.
 */
export function dissolving(normal: THREE.Node<'vec3'>, place: THREE.Node<'vec3'> = positionWorld) {
  const progress = groundDistance().sub(fogNear).div(max(fogFar.sub(fogNear), 0.001)).clamp(0, 1).toVar();
  // Where in its cell's face the pixel is, to draw the seam along the face's edges.
  const n = abs(normal);
  const face = select(n.y.greaterThan(0.5), place.xz, select(n.x.greaterThan(0.5), place.zy, place.xy)).div(CELL).toVar();
  const step = fwidth(fract(face)).toVar();
  return (color: THREE.Node<'vec3'>, horizon: THREE.Node<'vec3'>): void => {
    If(progress.greaterThan(0), () => {
      // The cell this pixel is in, a little behind the surface so a face on a cell's boundary belongs to one.
      const cell = floor(place.sub(normal.mul(0.01)).div(CELL));
      const seed = cellSeed(cell);
      const threshold = mix(0.46, 0.54, seed);
      const jitter = sin(time.mul(1.7).add(seed.mul(25))).mul(0.018).mul(sin(progress.mul(Math.PI)));
      const consume = smoothstep(max(0, threshold.sub(0.75)), min(1, threshold.add(0.75)), progress.add(jitter));
      const surface = smoothstep(0, 0.35, consume).oneMinus();
      const absorbed = smoothstep(0.22, 0.85, consume);
      const light = cellLight(face, seed, consume, step);
      absorbed.greaterThanEqual(1).discard();
      const lit = color.mul(surface).add(light);
      color.assign(mix(lit, horizon, absorbed));
    });
  };
}
