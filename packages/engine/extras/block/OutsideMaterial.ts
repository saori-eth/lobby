import * as THREE from 'three/webgpu';
import {
  Fn, If, abs, attribute, cameraPosition, clamp, dot, float, floor, fract, fwidth, max, mix,
  normalGeometry, positionGeometry, positionWorld, reflect, screenCoordinate, select, sin, smoothstep, texture, varying, vec2, vec3, vec4,
} from 'three/tsl';
import { dissolving, endingHere, fogged } from '../world/fog';
import { land, raised } from '../world/relief';
import { skyUV } from '../world/skyTexture';
import type { Ranges } from '../world/skyTexture';
import { MIRRORED } from './ClientShapeGeometry';
import type { Haze } from '../light/Haze';
import { MOON } from '../light/lightGrid';
import { moonlight } from '../light/StreetLight';
import type { StreetLight } from '../light/StreetLight';

/** How far over the box of its block something is drawn still, in metres. */
const EDGE = 0.002;

/** Both sides of an LOD transition must sample the same screen-space mask. */
export function coverageGrain() {
  return fract(dot(floor(screenCoordinate.xy), vec2(.06711056, .00583715))).mul(52.982).fract();
}

/** Two opaque shaders. Instance attributes carry the block's clipping box,
 * its finish, colour, and the coverage interval used during detail changes.
 * Only the one that is `cut` heeds that box and that interval, and is taken apart by the fog. A shader
 * that may leave a pixel out keeps the graphics card from sorting out early what is hidden, so what stands whole,
 * which is nearly everything nearby, is drawn by the other (./ClientStageGeometry says which is which).
 *
 * Half of the corners hang under the ground (`reflected` in ./ClientShapeGeometry): the ground lets some of what is
 * under it through (../world/ground), which makes it the mirror of the street. Such a pixel is worked out
 * for the place that is mirrored in it and for an eye as deep under the ground as the real one is above. */
export function facadeMaterial(sky: THREE.Texture, ranges: Ranges, light: StreetLight, haze: Haze, cut: boolean) {
  const material = new THREE.NodeMaterial();
  material.fog = false;
  // What is the same all over a triangle is handed on as it is.
  const flat = <N extends 'float' | 'vec4'>(name: string, type: N) => varying(attribute(name, type)).setInterpolation(THREE.InterpolationSamplingType.FLAT) as unknown as THREE.Node<N>;
  const side = attribute('side', 'float');
  const over = vec3(1, side, 1);
  // Where a corner of the template is in the world, once a drum has the width of its two ends (`FIELDS` in ./ClientStageGeometry).
  const rows = [attribute('rowX', 'vec4'), attribute('rowY', 'vec4'), attribute('rowZ', 'vec4')] as const;
  const taper = attribute('taper', 'vec2') as THREE.Node<'vec2'>, wide = mix(taper.x, taper.y, positionGeometry.y.add(.5));
  const corner = vec4(positionGeometry.x.mul(wide), positionGeometry.y, positionGeometry.z.mul(wide), 1);
  const placed = vec3(rows[0].dot(corner), rows[1].dot(corner), rows[2].dot(corner));
  // The way it faces, which leans up where a drum grows narrower.
  const lean = normalGeometry.xz.dot(normalGeometry.xz).mul(taper.x.sub(taper.y));
  const [x, y, z] = rows.map((row) => row.xyz);
  const upright = vec3(normalGeometry.x, normalGeometry.y.add(lean), normalGeometry.z).div(x.mul(x).add(y.mul(y)).add(z.mul(z)));
  const facing = varying(vec3(x.dot(upright), y.dot(upright), z.dot(upright))) as THREE.Node<'vec3'>;
  // What hangs under a block out of reach shrinks to a point, so that nothing of it is drawn.
  const from = attribute('blockLow', 'vec4').xz.sub(cameraPosition.xz), to = cameraPosition.xz.sub(attribute('blockHigh', 'vec4').xz);
  const out = side.lessThan(0).and(vec3(max(from, to, 0), cameraPosition.y).length().greaterThan(MIRRORED));
  material.positionNode = select(out, vec3(0), placed.mul(over));
  // All of a building stands as high as the land is at its middle.
  const middle = attribute('blockLow', 'vec4').xz.add(attribute('blockHigh', 'vec4').xz).div(2) as THREE.Node<'vec2'>;
  const up = land.below(middle);
  raised(material, up);
  const stands = varying(up).setInterpolation(THREE.InterpolationSamplingType.FLAT) as unknown as THREE.Node<'float'>;
  // The haze in between, worked out at the corners: it changes little over a wall. In the ground it is that of the building above.
  const across = positionWorld.xz.sub(cameraPosition.xz), away = across.length();
  const horizon = varying(endingHere(haze.horizon(across, away))) as THREE.Node<'vec3'>;
  const air = varying(haze.before(away).mul(haze.thinner(positionWorld.y))) as THREE.Node<'float'>;
  material.fragmentNode = Fn(() => {
    const side = flat('side', 'float');
    const p = positionWorld.mul(vec3(1, side, 1));
    const grain = coverageGrain().toVar();
    if (cut) {
      const low = flat('blockLow', 'vec4'), high = flat('blockHigh', 'vec4');
      // A wall may stand right on the edge of its block's box, where the last digit of a number would say which pixels are over it.
      p.lessThan(low.xyz.sub(EDGE)).any().or(p.greaterThan(high.xyz.add(EDGE)).any()).discard();
      // Complementary masks keep depth writes and avoid transparent sorting.
      grain.lessThan(low.w).or(grain.greaterThanEqual(high.w)).discard();
    }

    const tint = flat('finish', 'vec4');
    const n = facing.normalize().toVar();
    const view = cameraPosition.mul(vec3(1, side, 1)).sub(p);
    // All the light there is on this surface (../light/StreetLight), as what its colour is multiplied by on the screen: display
    // colours are near enough the square roots of linear ones, so the square root of the light goes with them.
    // Glass, what shines and the front of a wall of windows show none of it, and do not look it up.
    const shade = vec3(0).toVar();
    If(tint.w.lessThan(1.5).or(tint.w.greaterThan(3.5).and(abs(n.y).greaterThan(.45))), () => {
      const lit = light.at(p, n, grain);
      shade.assign(lit.rgb.mul(lit.rgb).add(moonlight(max(dot(n, vec3(...MOON)), 0)).mul(lit.a)).sqrt());
    });

    // Vertical bands wrap each face in world metres. Fade subpixel mullions
    // towards the mean light of a floor to prevent sparkling at a distance.
    // A 45-degree bevel needs one stable projection. Tiny differences
    // between interpolated normals would swap the window grid per pixel.
    const along = select(abs(n.x).greaterThan(abs(n.z).add(.001)), p.z, p.x);
    const grid = vec2(along.div(1.55), p.y.div(3.15));
    // Everything that asks the neighbouring pixels stands before the first branch.
    const pixel = clamp(fwidth(grid).mul(.5), .004, .3).toVar();
    const melt = cut && dissolving(n, p);

    // Every finish is worked out and one is taken, but for the lookups and the windows. That is a shorter shader than one with a
    // branch for each, and short counts: with the longer one a whole picture took up to a fifth more, even one that is nearly all ground.
    const color = vec3(0).toVar(), gone = float(1).toVar();
    If(side.lessThan(0), () => {
      // In the ground: the finishes with one colour for what they mirror themselves of the sky, and the higher over the ground, the more is
      // lost, since it is not a perfect mirror: that much of the sky there comes in instead (`glaze` in ../world/ground).
      const dye = select(tint.w.lessThan(.5), shade, select(tint.w.lessThan(1.5), shade.mul(.64), vec3(select(tint.w.lessThan(2.5), .23, select(tint.w.lessThan(3.5), .91, .3)))));
      const paint = tint.rgb.mul(dye).add(vec3(.075, .12, .165).mul(select(abs(tint.w.sub(1.5)).lessThan(1), 1, select(tint.w.lessThan(3.5), 0, .7))));
      const far = smoothstep(MIRRORED * .5, MIRRORED, vec3(view.x, cameraPosition.y, view.z).length());
      const lost = smoothstep(0, 26, p.y).mul(.8).max(far, cut ? fogged() : 0).oneMinus().mul(land.shows(p.xz, p.y, stands)).oneMinus();
      if (cut) lost.greaterThanEqual(1).discard();
      color.assign(paint);
      gone.assign(lost);
    }).Else(() => {
      const eye = view.normalize();
      const rim = vec3(.16, .29, .44).mul(float(1).sub(max(dot(n, eye), 0)).pow(3)).toVar();
      // What metal, glass and the front of a wall of windows mirror of the sky.
      const mirrored = vec3(0).toVar();
      If(tint.w.greaterThan(.5).and(abs(tint.w.sub(3)).greaterThan(.5)), () => {
        // Metal and the front of a wall of windows mirror nothing with an edge to it, so they look over the mountains.
        const dull = abs(tint.w.sub(2)).greaterThan(.5), way = reflect(eye.negate(), n).toVar();
        const up = vec3(way.x, way.y.abs().add(select(dull, .22, 0)), way.z).normalize().toVar() as unknown as THREE.Node<'vec3'>;
        mirrored.assign(texture(sky, skyUV(up)).level(select(dull, float(5), float(1.2))).rgb);
        If(dull.not(), () => { mirrored.assign(ranges.before(mirrored, up)); });
      });
      const matte = tint.rgb.mul(shade).add(rim.mul(.23)).add(smoothstep(0, 48, p.y).mul(.035)).toVar();
      const metal = matte.mul(.64).add(mirrored.mul(.62)).add(rim.mul(.75)).toVar();
      const glass = tint.rgb.mul(.23).add(mirrored.mul(.73)).add(rim.mul(.54)).toVar();
      const glow = clamp(tint.rgb, 0, .91).toVar();
      color.assign(select(tint.w.lessThan(.5), matte, select(tint.w.lessThan(1.5), metal, select(tint.w.lessThan(2.5), glass, glow))));
      If(tint.w.greaterThan(3.5), () => {
        const cell = floor(grid);
        const delta = abs(fract(grid).sub(.5));
        const opening = float(1).sub(smoothstep(vec2(.435,.30).sub(pixel), vec2(.435,.30).add(pixel), delta));
        const seed = fract(sin(dot(cell, vec2(12.83, 37.57))).mul(2381.9));
        const lit = smoothstep(.63,.74,seed).mul(seed.mul(.65).add(.13));
        const light = mix(lit.mul(opening.x).mul(opening.y), .15, smoothstep(.15,.68,pixel.x.mul(2)));
        color.assign(mix(glass.mul(.63).add(glow.mul(light)), metal.mul(.35), smoothstep(.45,.86,abs(n.y))));
      });
      color.assign(mix(clamp(color, 0, .94), horizon, air));
      // The street's fog takes the building apart as it is let go of (./fog).
      if (melt) melt(color, horizon);
    });
    return vec4(color, gone);
  })();
  return material;
}
