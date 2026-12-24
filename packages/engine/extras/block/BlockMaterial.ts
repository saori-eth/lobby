// What the box of a block is drawn with: its walls, its floor and its edges, in its owner's colour and by
// how this client stands with the block (../../entities/Block says which look is which).

import { Fn, abs, cameraPosition, exp, fract, fwidth, max, min, mix, oneMinus, positionLocal, positionWorld, pow, saturate, smoothstep, step, userData, vec3, vec4 } from 'three/tsl';
import * as THREE from 'three/webgpu';
import { HORIZON } from '../world/sky';
import { endingHere, fogged } from '../world/fog';
import { display } from '../world/display';
import { footing, land, raised } from '../world/relief';

/**
 * What the materials read of the box they are drawing. Every box is drawn with the same three
 * materials, so that the renderer builds their shaders once and not again for each block that comes
 * into view; what differs between boxes is this, which each of a box's objects carries as its `userData`.
 */
export interface Look {
  /** The owner's colour. */
  tint: THREE.Color;
  /** The box's size in metres. */
  size: THREE.Vector3;
  /** How far the box has gone towards the look of a visited one, and of a closed one, from 0 to 1. */
  visiting: number;
  closed: number;
}

type Float = THREE.Node<'float'>;

/** One value of the box being drawn, by its name in `Look`. three.js does not say what type such a node has, so it is said here. */
const look = <T extends string>(name: keyof Look, type: T) => userData(name, type) as unknown as THREE.Node<T>;
const tint = look('tint', 'color');
const size = look('size', 'vec3');
const visiting = look('visiting', 'float');
const closed = look('closed', 'float');

// What the walls, the floor and the edges share: how far the pixel is from the eye, the colour of
// a box for its state, and the pattern of the breaks in a closed one.

const distance = positionWorld.sub(cameraPosition).length();

/** A closed box keeps only a trace of its owner's colour. */
const stateColor = mix(tint, mix(vec3(0.34, 0.37, 0.42), tint, 0.12), closed);

/**
 * 1 in the breaks of a broken line and 0 on its strokes, which are a metre long and a metre apart;
 * `along` counts metres along the line. Too far away to tell strokes from breaks, it is one half
 * everywhere instead of a shimmer.
 */
function breaks(along: Float): Float {
  return mix(step(0.5, fract(along.mul(0.5))), 0.5, smoothstep(70, 160, distance));
}

/**
 * How strongly a line at each whole number of `value` covers the pixel. Lines that would be less
 * than a few pixels apart fade out, since they could only shimmer. Along a wall one of x and z does
 * not change at all; the change is kept above nothing so that dividing by it still gives a number
 * (without that, walls came out with dark bars).
 */
function lines(value: Float): Float {
  const pixel = max(fwidth(value), 1e-5);
  const d = abs(fract(value.sub(0.5)).sub(0.5)).div(pixel);
  return oneMinus(min(d, 1)).mul(oneMinus(smoothstep(0.12, 0.4, pixel)));
}

/** How strongly a band `width` metres wide covers the pixel, `offset` metres from its middle. */
function band(offset: Float, width: number): Float {
  const pixel = max(fwidth(offset), 1e-5);
  return oneMinus(smoothstep(pixel.negate().add(width * 0.5), pixel.add(width * 0.5), abs(offset)));
}

/**
 * The walls of a box, or its floor: light added to what is behind it, strongest at the ground and
 * fading upwards, with a faint line every metre so the surfaces read as surfaces and their size can
 * be judged.
 */
function surface(isFloor: boolean): THREE.NodeMaterial {
  const material = new THREE.NodeMaterial();
  material.transparent = true;
  material.blending = THREE.AdditiveBlending;
  material.depthWrite = false;
  material.side = THREE.DoubleSide;
  // Light that is only added looks the same whichever side is drawn first, so both go in one pass.
  material.forceSinglePass = true;
  material.fog = false;
  raised(material, land.below(footing));
  material.fragmentNode = Fn(() => {
    // Gone where the street's fog is whole, at the view distance like everything else outside (../world/fog).
    const far = oneMinus(fogged());
    const near = oneMinus(smoothstep(10, 70, distance));
    const open = oneMinus(closed);
    // A box one visits steps back: what its host put in it is the thing to see, and light added over
    // all of that would wash it out. The frame below is what says that one is a visitor.
    const opened = mix(1, 0.15, visiting);

    // In metres: how far in from the box's sides along x and along z, and how far up.
    const inset = abs(positionLocal.xz).negate().add(0.5).mul(size.xz);
    const post = max(inset.x, inset.y);
    const height = saturate(positionLocal.y);
    const up = height.mul(size.y);

    let light: Float;
    // How far this point of a wall is from the nearest edge of that wall, and this point of the
    // floor from the nearest wall.
    let rim: Float;
    let corner: Float;
    if (isFloor) {
      rim = min(inset.x, inset.y);
      corner = post;
      light = opened
        .mul(0.07)
        .mul(mix(1, 0.3, closed))
        .add(max(lines(positionWorld.x), lines(positionWorld.z)).mul(0.1).mul(near).mul(open).mul(opened));
    } else {
      const horizontal = min(up, size.y.sub(up));
      rim = min(horizontal, post);
      corner = max(horizontal, post);
      // A wall right in front of the eye covers the whole view, so there it is thinner: what is
      // inside the box, and beyond it, must stay easy to see.
      const thin = mix(0.3, 1, smoothstep(3, 30, distance));
      const fade = mix(0.21, 0.016, pow(height, 0.32));
      // The rail of a closed box.
      const rail = band(up.sub(1.05), 0.05).mul(oneMinus(breaks(positionWorld.x.add(positionWorld.z))));
      light = fade
        .mul(thin)
        .mul(opened)
        .mul(mix(1, 0.7, closed))
        .add(lines(positionWorld.y).mul(0.046).mul(near).mul(open).mul(opened))
        .add(rail.mul(0.55).mul(closed));
    }
    // Bright corner brackets keep an empty claim legible without tinting the
    // view through it. The footprint becomes a continuous rail on visiting.
    const bracket = oneMinus(smoothstep(0.48, 0.54, corner)).mul(band(rim, 0.1)).mul(open);
    const frame = band(rim, 0.055).mul(0.46).add(exp(rim.mul(-6)).mul(0.19)).mul(visiting);
    const rail = exp(rim.mul(-3.8)).mul(0.12).mul(open).mul(oneMinus(smoothstep(0, 0.12, height)));
    const color = stateColor.mul(light.add(frame).add(rail))
      .add(mix(stateColor, vec3(1), 0.45).mul(bracket).mul(0.73));
    return vec4(color.mul(far), 1);
  })();
  return material;
}

export const WALLS_MATERIAL = surface(false);
export const FLOOR_MATERIAL = surface(true);

// The twelve edges of the box, a pixel wide: whole in the owner's colour, brighter for a
// visitor, grey and broken when the block is closed. They fade with distance as the scene's fog
// fades everything else, and are not drawn past it.
export const EDGES_MATERIAL = new THREE.NodeMaterial();
EDGES_MATERIAL.fog = false;
raised(EDGES_MATERIAL, land.below(footing));
EDGES_MATERIAL.fragmentNode = Fn(() => {
  const fog = fogged();
  fog.greaterThanEqual(1).discard();
  const whole = mix(stateColor.mul(0.46), mix(tint, vec3(1), 0.44), visiting);
  // Every edge runs along one axis, so the sum of the coordinates counts metres along it.
  const along = positionWorld.x.add(positionWorld.y).add(positionWorld.z);
  const color = whole.mul(oneMinus(closed.mul(breaks(along))));
  return vec4(mix(display(color), endingHere(vec3(...HORIZON)), fog), 1);
})();
