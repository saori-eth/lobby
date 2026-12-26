import * as THREE from 'three/webgpu';
import {
  Fn, If, abs, attribute, cameraPosition, clamp, cross, dFdx, dFdy, dot, float, floor, fract, fwidth, int, max, mix,
  normalGeometry, positionGeometry, positionWorld, reflect, renderGroup, screenCoordinate, select, sin, smoothstep, texture, uniform, varying, vec2, vec3, vec4,
} from 'three/tsl';
import { endingHere } from '../world/distance';
import { land, raised } from '../world/relief';
import { skyUV } from '../world/skyTexture';
import type { Ranges } from '../world/skyTexture';
import { MIRRORED } from './ClientShapeGeometry';
import type { Haze } from '../light/Haze';
import { MOON } from '../light/lightGrid';
import { moonlight } from '../light/StreetLight';
import type { StreetLight } from '../light/StreetLight';
import { WHOLE, clock, seen, sees, sheets } from './WallPictures';

/** How far over the box of its block something is drawn still, in metres. */
const EDGE = 0.002;

/** What stands in this rectangle of the ground (its low x and z and its high x and z) is left out, for whoever looks out of a window of it (../../systems/ClientWindows). Without any extent nothing is. */
export const hole = uniform(new THREE.Vector4()).setGroup(renderGroup);

/** Both sides of an LOD transition must sample the same screen-space mask. */
export function coverageGrain() {
  return fract(dot(floor(screenCoordinate.xy), vec2(.06711056, .00583715))).mul(52.982).fract();
}

/** Where the corners of what is drawn are. */
export interface Corners {
  /** The place of a corner in the world before the ground turns it over, and the way it faces. */
  placed: THREE.Node<'vec3'>;
  facing: THREE.Node<'vec3'>;
  /** The colour and the finish, the same all over a triangle. */
  tint: THREE.Node<'vec4'>;
  /** How far what it belongs to is from the eye along the ground, and how much higher it stands than on the plain. */
  away: THREE.Node<'float'>;
  up: THREE.Node<'float'>;
  /** A place in the box of its block, the same for all of it that is drawn at once. */
  within: THREE.Node<'vec2'>;
  /** From how far off the ground mirrors it, if it is seen from kilometres away. Then its windows stay windows however far they are, and the glass around them grows darker with the distance. */
  far?: number;
  /** For what moves: where a corner is and faces as it was drawn, where something in the world, such as the eye, would be then, how a way on it is turned now, and how bright it is. What is on its walls goes by the first. */
  rest?: { placed: THREE.Node<'vec3'>; facing: THREE.Node<'vec3'>; eye(at: THREE.Node<'vec3'>): THREE.Node<'vec3'>; turn(way: THREE.Node<'vec3'>): THREE.Node<'vec3'>; glow: THREE.Node<'float'> };
  /** What the wall is painted with (./WallPictures): what the table says of its sheet and of its block, where on its side a corner is, and how many metres around it that is if the wall goes around something. */
  wall?: { at: THREE.Node<'vec4'>; from: THREE.Node<'vec4'>; spot: THREE.Node<'vec2'>; run?: THREE.Node<'float'> };
}

/** Those of an instance of a template, as `FIELDS` in ./ClientStageGeometry has them. */
function instanced(): Corners {
  // Where a corner of the template is in the world, once a drum has the width of its two ends.
  const rows = [attribute('rowX', 'vec4'), attribute('rowY', 'vec4'), attribute('rowZ', 'vec4')] as const;
  const taper = attribute('taper', 'vec2') as THREE.Node<'vec2'>, wide = mix(taper.x, taper.y, positionGeometry.y.add(.5));
  const corner = vec4(positionGeometry.x.mul(wide), positionGeometry.y, positionGeometry.z.mul(wide), 1);
  // The way it faces, which leans up where a drum grows narrower.
  const lean = normalGeometry.xz.dot(normalGeometry.xz).mul(taper.x.sub(taper.y));
  const [x, y, z] = rows.map((row) => row.xyz);
  const upright = vec3(normalGeometry.x, normalGeometry.y.add(lean), normalGeometry.z).div(x.mul(x).add(y.mul(y)).add(z.mul(z)));
  const low = attribute('blockLow', 'vec4').xz, high = attribute('blockHigh', 'vec4').xz;
  return {
    placed: vec3(rows[0].dot(corner), rows[1].dot(corner), rows[2].dot(corner)) as THREE.Node<'vec3'>,
    facing: vec3(x.dot(upright), y.dot(upright), z.dot(upright)) as THREE.Node<'vec3'>,
    tint: varying(attribute('finish', 'vec4')).setInterpolation(THREE.InterpolationSamplingType.FLAT) as unknown as THREE.Node<'vec4'>,
    away: vec2(max(low.sub(cameraPosition.xz), cameraPosition.xz.sub(high), 0)).length() as THREE.Node<'float'>,
    // All of a building stands as high as the land is at its middle.
    up: land.below(low.add(high).div(2) as THREE.Node<'vec2'>),
    within: low.add(high).div(2) as THREE.Node<'vec2'>,
  };
}

/** Two opaque shaders. Instance attributes carry the block's clipping box,
 * its finish, colour, and the coverage interval used during detail changes.
 * Only the one that is `cut` heeds that box and that interval. A shader
 * that may leave a pixel out keeps the graphics card from sorting out early what is hidden, so what stands whole,
 * which is nearly everything nearby, is drawn by the other (./ClientStageGeometry says which is which).
 *
 * Half of the corners hang under the ground (`reflected` in ./ClientShapeGeometry): the ground lets some of what is
 * under it through (../world/ground), which makes it the mirror of the street. Such a pixel is worked out
 * for the place that is mirrored in it and for an eye as deep under the ground as the real one is above. */
export function facadeMaterial(sky: THREE.Texture, ranges: Ranges, light: StreetLight, haze: Haze, cut: boolean, corners: Corners = instanced()) {
  const { far: seenFrom, wall, rest } = corners, mirrors = seenFrom ?? MIRRORED;
  const material = new THREE.NodeMaterial();
  material.fog = false;
  // What is the same all over a triangle is handed on as it is.
  const flat = <N extends 'float' | 'vec4'>(name: string, type: N) => varying(attribute(name, type)).setInterpolation(THREE.InterpolationSamplingType.FLAT) as unknown as THREE.Node<N>;
  const side = attribute('side', 'float');
  const over = vec3(1, side, 1), { placed } = corners;
  const tint = rest ? vec4(corners.tint.rgb.mul(varying(rest.glow).setInterpolation(THREE.InterpolationSamplingType.FLAT) as unknown as THREE.Node<'float'>), corners.tint.w) as unknown as THREE.Node<'vec4'> : corners.tint;
  const still = rest && { p: varying(rest.placed) as unknown as THREE.Node<'vec3'>, n: varying(rest.facing) as unknown as THREE.Node<'vec3'>, up: varying(rest.turn(vec3(0, 1, 0))) as unknown as THREE.Node<'vec3'> };
  const facing = varying(corners.facing) as THREE.Node<'vec3'>;
  // What hangs under a block out of reach shrinks to a point, so that nothing of it is drawn.
  const out = side.lessThan(0).and(vec2(corners.away, cameraPosition.y).length().greaterThan(mirrors));
  const { within } = corners, left = within.x.greaterThan(hole.x).and(within.y.greaterThan(hole.y)).and(within.x.lessThan(hole.z)).and(within.y.lessThan(hole.w));
  material.positionNode = select(out.or(left), vec3(0), placed.mul(over));
  const { up } = corners;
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

    const n = facing.normalize().toVar();
    // Where this is on what is drawn, which for what moves is not where it is in the world.
    const q = still ? still.p : p, m = still ? still.n.normalize().toVar() as unknown as THREE.Node<'vec3'> : n;
    const view = cameraPosition.mul(vec3(1, side, 1)).sub(p);
    // All the light there is on this surface (../light/StreetLight), as what its colour is multiplied by on the screen: display
    // colours are near enough the square roots of linear ones, so the square root of the light goes with them.
    // Glass, what shines and the front of a wall of windows show none of it, and do not look it up.
    const shade = vec3(0).toVar();
    If(tint.w.lessThan(1.5).or(tint.w.greaterThan(3.5).and(abs(m.y).greaterThan(.45))), () => {
      const lit = light.at(p, n, grain);
      shade.assign(lit.rgb.mul(lit.rgb).add(moonlight(max(dot(n, vec3(...MOON)), 0)).mul(lit.a)).sqrt());
    });

    // Vertical bands wrap each face in world metres. Fade subpixel mullions
    // towards the mean light of a floor to prevent sparkling at a distance.
    // A 45-degree bevel needs one stable projection. Tiny differences
    // between interpolated normals would swap the window grid per pixel.
    const along = select(abs(m.x).greaterThan(abs(m.z).add(.001)), q.z, q.x);
    const grid = vec2(along.div(1.55), q.y.div(3.15));
    // Everything that asks the neighbouring pixels stands before the first branch.
    const pixel = clamp(fwidth(grid).mul(.5), .004, .3).toVar();
    /** How much light is in the windows of a wall. From afar two of them become one, and again two of those, so that each is some pixels large. */
    const foot = fwidth(grid).max(.0005).toVar();
    // WHAT IS PAINTED ON IT: how much of that is seen here, which is nothing far off and until it is painted, and where on its sheet this is.
    const wide = wall && (() => {
      // It lies to the right of whoever stands before it, from the middle of its block and from the floor.
      const { at, from, spot, run } = wall, right = vec3(m.z, 0, m.x.negate()).div(vec2(m.x, m.z).length().max(.001)).toVar() as unknown as THREE.Node<'vec3'>, size = abs(at.yz).max(.01), once = at.y.lessThan(0);
      const place = vec2(run ?? dot(q.sub(vec3(from.x, 0, from.y)), right), q.y);
      const [px, py, sx, sy] = [vec2(run ? dFdx(run) : dot(dFdx(q), right), dFdx(q.y)), vec2(run ? dFdy(run) : dot(dFdy(q), right), dFdy(q.y)), dFdx(spot), dFdy(spot)];
      const on = select(once, spot, place.div(size)).toVar(), along = select(once, sx, px.div(size)).toVar(), below = select(once, sy, py.div(size)).toVar();
      const much = select(at.x.greaterThanEqual(0).and(abs(m.y).lessThan(.45)), smoothstep(sees, sees.mul(WHOLE), view.length()).mul(smoothstep(0, .6, clock.sub(at.w))).mul(seen), 0).toVar() as unknown as THREE.Node<'float'>;
      const look = (which: 0 | 1, blur = 1) => {
        const all = vec4(0).toVar(), one = (k: 0 | 1) => sheets[k].sample(on as THREE.Node<'vec2'>).depth(int(at.x.sub(k * 1000).add(.5)).add(which)).grad(along.mul(blur) as THREE.Node<'vec2'>, below.mul(blur) as THREE.Node<'vec2'>);
        If(at.x.greaterThan(999), () => { all.assign(one(1)); }).Else(() => { all.assign(one(0)); });
        return all;
      };
      /** How bright the light behind a window is: it is the same ones that are lit on a wall that is not painted. */
      const lamp = select(at.z.lessThan(0), (() => { const seed = fract(sin(dot(floor(grid), vec2(12.83, 37.57))).mul(2381.9)); return smoothstep(.63, .74, seed).mul(seed.mul(.75).add(.2)); })(), 1);
      // Which ways the right and the upper side of the sheet are in the world.
      const upper = still ? still.up.normalize() : vec3(0, 1, 0);
      return { right: still ? cross(upper, n).normalize() : right, upper, much, look, lamp, windows: at.z.lessThan(0) };
    })();
    const windows = Fn(() => {
      const often = vec2(foot.x.mul(2.2).log2(), foot.y.mul(2.6).log2()).max(0).toVar(), least = floor(often).toVar(), passed = smoothstep(.55, 1, fract(often)).toVar();
      const panes = (more: THREE.Node<'vec2'>) => {
        const times = more.exp2().toVar(), cell = floor(grid.div(times)).toVar(), off = abs(fract(grid.div(times)).sub(.5)), soft = clamp(foot.div(times).mul(.5), .004, .3);
        const open = float(1).sub(smoothstep(vec2(.435, .30).sub(soft), vec2(.435, .30).add(soft), off)), seed = fract(sin(dot(cell.add(more.mul(17)), vec2(12.83, 37.57))).mul(2381.9));
        return smoothstep(.63, .74, seed).mul(seed.mul(.65).add(.13)).mul(open.x).mul(open.y) as THREE.Node<'float'>;
      };
      const all = panes(least as unknown as THREE.Node<'vec2'>).toVar();
      If(passed.x.add(passed.y).greaterThan(0), () => {
        all.assign(mix(mix(all, panes(least.add(vec2(1, 0)) as unknown as THREE.Node<'vec2'>), passed.x), mix(panes(least.add(vec2(0, 1)) as unknown as THREE.Node<'vec2'>), panes(least.add(1) as unknown as THREE.Node<'vec2'>), passed.x), passed.y));
      });
      return all;
    });

    // Every finish is worked out and one is taken, but for the lookups and the windows. That is a shorter shader than one with a
    // branch for each, and short counts: with the longer one a whole picture took up to a fifth more, even one that is nearly all ground.
    const color = vec3(0).toVar(), gone = float(1).toVar();
    If(side.lessThan(0), () => {
      // In the ground: the finishes with one colour for what they mirror themselves of the sky, and the higher over the ground, the more is
      // lost, since it is not a perfect mirror: that much of the sky there comes in instead (`glaze` in ../world/ground).
      const dye = select(tint.w.lessThan(.5), shade, select(tint.w.lessThan(1.5), shade.mul(.64), vec3(select(tint.w.lessThan(2.5), .23, select(tint.w.lessThan(3.5), .91, .3)))));
      const paint = tint.rgb.mul(dye).add(vec3(.075, .12, .165).mul(select(abs(tint.w.sub(1.5)).lessThan(1), 1, select(tint.w.lessThan(3.5), 0, .7)))).toVar();
      if (seenFrom) If(tint.w.greaterThan(3.5).and(wide ? wide.much.lessThan(1) : true), () => { paint.assign(tint.rgb.mul(windows().mul(.9).add(.05)).add(vec3(.01, .02, .026))); });
      if (wide) If(wide.much.greaterThan(0), () => {
        const ground = wide.look(0, 2), glow = smoothstep(.88, .98, ground.a);
        paint.assign(mix(paint, mix(ground.rgb.mul(.3), select(wide.windows, ground.rgb.mul(tint.rgb).mul(wide.lamp).mul(1.3), ground.rgb.mul(.92)), glow).add(vec3(.01, .02, .026)), wide.much));
      });
      const far = smoothstep(mirrors * .5, mirrors, vec3(view.x, cameraPosition.y, view.z).length());
      const lost = (seenFrom ? smoothstep(420, 0, p.y).mul(.72).add(.12).oneMinus() : smoothstep(0, 26, p.y).mul(.8)).max(far).oneMinus().mul(land.shows(p.xz, p.y, stands)).oneMinus();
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
      If(tint.w.greaterThan(3.5).and(wide ? wide.much.lessThan(1) : true), () => {
        const cell = floor(grid);
        const delta = abs(fract(grid).sub(.5));
        const opening = float(1).sub(smoothstep(vec2(.435,.30).sub(pixel), vec2(.435,.30).add(pixel), delta));
        const seed = fract(sin(dot(cell, vec2(12.83, 37.57))).mul(2381.9));
        const lit = smoothstep(.63,.74,seed).mul(seed.mul(.65).add(.13));
        const light = mix(lit.mul(opening.x).mul(opening.y), .15, smoothstep(.15,.68,pixel.x.mul(2)));
        const near = glass.mul(.63), front = seenFrom ? mix(near, tint.rgb.mul(.05).add(mirrored.mul(.4)).add(rim.mul(.32)), smoothstep(60, 300, view.length())).add(glow.mul(windows())) : near.add(glow.mul(light));
        color.assign(mix(front, metal.mul(.35), smoothstep(.45,.86,abs(m.y))));
      });
      if (wide) If(wide.much.greaterThan(0), () => {
        const ground = wide.look(0), lies = wide.look(1), lean = lies.xy.mul(2).sub(1).toVar(), rough = lies.z, metal = lies.w;
        // Lacquer and glass are told by their metal, as on what people wear and ride (../world/finish).
        const coat = smoothstep(.02, .16, abs(metal.sub(.3))).oneMinus().toVar(), hard = select(coat.greaterThan(.5), 0, metal).toVar(), open = ground.a.div(.8).min(1).toVar(), glow = smoothstep(.88, .98, ground.a).toVar();
        const lie = wide.right.mul(lean.x).add(wide.upper.mul(lean.y)).add(n.mul(dot(lean, lean).oneMinus().max(.01).sqrt())).normalize().toVar() as unknown as THREE.Node<'vec3'>;
        const lit = light.at(p, lie, grain), falls = lit.rgb.mul(lit.rgb).add(moonlight(max(dot(lie, vec3(...MOON)), 0)).mul(lit.a)).sqrt();
        const dull = smoothstep(.12, .5, rough), way = reflect(eye.negate(), lie), up = vec3(way.x, way.y.abs().add(dull.mul(.22)), way.z).normalize(), sees = texture(sky, skyUV(up as unknown as THREE.Node<'vec3'>)).level(dull.mul(3.8).add(1.2)).rgb;
        const shine = sees.mul(mix(vec3(coat.mul(.5).add(.03)), ground.rgb.mul(.8).add(.1), hard)).mul(open);
        const body = ground.rgb.mul(falls).mul(hard.mul(.36).oneMinus()).mul(open).add(shine).add(rim.mul(hard.max(coat).mul(.4).add(.2)).mul(open)).add(smoothstep(0, 48, p.y).mul(.025).mul(open));
        // Behind a window that is not lit it is dark, and either way the pane mirrors the sky.
        const pane = ground.rgb.mul(tint.rgb).mul(wide.lamp.mul(1.6).add(.05)).add(sees.mul(.34)).add(rim.mul(.3));
        color.assign(mix(color, mix(body, select(wide.windows, pane, ground.rgb.mul(.96)), glow), wide.much));
      });
      color.assign(mix(clamp(color, 0, .94), horizon, air));
    });
    return vec4(color, gone);
  })();
  return material;
}
