// What panels are drawn with (../../nodes/UI): one mesh, whose every instance is a rectangle of some panel, so a
// hundred panels are one draw call, and one that moves or turns is a few numbers written anew.
//
// A rectangle is one of a few kinds, and the one shader works out each pixel of it by its kind: a box filled with a
// colour or a gradient, a border, a shadow outside a box or one inside it, or a letter of one of the two atlases. Each
// has round corners of its own, is drawn only within a rectangle that may have round corners too (`clip`), and has
// the opacity of whatever it is in laid on its colours already. A box with a shadow, a gradient and a border is so
// several rectangles, painted one after the other as CSS paints them.
//
// The same mesh draws panels in the world, from where their corner stands and their two sides go, and panels on the
// screen, whose corner and sides are in CSS pixels of the screen (../../systems/ClientPanels).
//
// On the street panels are painted over everything else that is seen through, as names over people should be. Inside
// a block they come first of what is seen through, and a second draw of the same rectangles leaves the depth of
// what of them is mostly solid: whoever and whatever is seen through and stands behind a panel is hidden by it, and
// what stands in front of one is painted over it.

import * as THREE from 'three/webgpu';
import {
  Discard, Fn, If, abs, attribute, clamp, dot, exp, float, fwidth, length, max, min, mix, positionGeometry, positionView, select, sign, smoothstep,
  sqrt, step, texture, varying, vec2, vec3, vec4,
} from 'three/tsl';
import { blendsLight, clearness, ground, over } from '../avatar/AvatarInside';
import type { PanelColor } from './panelColor';

type Scalar = THREE.Node<'float'>;
type Vec2 = THREE.Node<'vec2'>;
type Vec4 = THREE.Node<'vec4'>;

export type Four = readonly [number, number, number, number];

/** What a rectangle is, as the shader tells it apart. */
export const QUAD = {
  /** A box filled with `color`. */
  fill: 0,
  /** A box filled with a gradient along `vector`, or out from its middle by it: its stops' colours are `color` and `more`, their places `params`. */
  linear: 1,
  radial: 2,
  /** A border: `params` are its widths (top, right, bottom, left), `color` and `more` the colours of those sides. */
  border: 3,
  /** A shadow outside a box: the rectangle is the shadow with its blur, `params` the box in it (left, top, right, bottom), `more[0]` the shadow's offset, spread and sigma. */
  shadow: 4,
  /** A shadow inside a box: the rectangle is the box within its border, `more[0]` the shadow's offset, spread and sigma. */
  inset: 5,
  /** A letter of the page's atlas, or of the programs' (`shape` is its place there): `params` are how far it is grown and blurred, in pixels of the panel, how many of those one of the atlas is, and how far the atlas keeps distances, in its own. */
  letter: 6,
  programLetter: 7,
} as const;

/** Where a rectangle is drawn at all, in pixels of the panel, with round corners of `radius`. */
export interface Clip {
  left: number;
  top: number;
  right: number;
  bottom: number;
  radius: number;
}

/** A rectangle of a panel, in its pixels, y down. What its numbers mean is by its kind: see `QUAD`. */
export interface PanelQuad {
  kind: number;
  x: number;
  y: number;
  width: number;
  height: number;
  color: PanelColor;
  /** The radii of its corners (top left, top right, bottom right, bottom left), or a letter's place in the atlas. */
  shape: Four;
  clip: Clip | null;
  params: Four;
  /** Three more colours, or a shadow's numbers and nothing else. */
  more: readonly [Four, Four?, Four?] | null;
  /** A gradient's way: across it, what moves a pixel by `vector` · its move from the middle, from -0.5 to 0.5; out from it, what scales each side to 1. */
  vector: readonly [number, number] | null;
}

/**
 * Four numbers each. The corner, and the kind; the two sides, and the rectangle's width and height in pixels of the
 * panel; then what the shader reads (see `QUAD`): its colour, its corners or place in the atlas, its clip from its top
 * left, its params, three more, and the radius of the clip with a gradient's way.
 *
 * WebGPU promises no more than 8 vertex buffers to a draw, so all but the corner are in one buffer, one rectangle after
 * the other (`REST`, at `STRIDE` numbers each). The corner has one of its own, as the square's own corners have.
 */
const NAMES = ['panelCorner', 'panelRight', 'panelDown', 'panelColor', 'panelShape', 'panelClip', 'panelParams', 'panelMore', 'panelMore2', 'panelMore3', 'panelExtra'] as const;
const REST = NAMES.slice(1);
const STRIDE = REST.length * 4;
const [RIGHT, DOWN, COLOR, SHAPE, CLIP, PARAMS, MORE, MORE2, MORE3, EXTRA] = REST.map((_, i) => i * 4);

/** Nothing is clipped this far out, in pixels. */
const NOWHERE = 1e6;
/** How many rows of a box a blurred shadow is summed from. */
const ROWS = 5;

/** The distance of `p`, from a box's middle, to a box of half size `half` with corners of these radii (top left, top right, bottom right, bottom left): negative within. y is down. */
function roundBox(p: Vec2, half: Vec2, radii: Vec4): Scalar {
  const r = select(p.x.lessThan(0), select(p.y.lessThan(0), radii.x, radii.w), select(p.y.lessThan(0), radii.y, radii.z));
  const q = abs(p).sub(half).add(r);
  return length(max(q, vec2(0))).add(min(max(q.x, q.y), float(0))).sub(r) as Scalar;
}

/** How much of a pixel a distance from an outline covers, where `aa` is how many of the outline's pixels a pixel of the screen is. */
const cover = (distance: Scalar, aa: Scalar): Scalar => clamp(float(0.5).sub(distance.div(aa)), 0, 1) as Scalar;

/** The error function, to within 5e-4 (Abramowitz and Stegun, 7.1.27). */
function erf(x: Scalar): Scalar {
  const s = sign(x);
  const a = abs(x);
  const t = a.mul(a.mul(a.mul(a.mul(0.078108)).add(0.230389)).add(0.278393)).add(1);
  const t2 = t.mul(t);
  return s.sub(s.div(t2.mul(t2))) as Scalar;
}

/**
 * How much of a box with round corners a Gaussian blur of `sigma` pixels lays on the pixel at `p`: a row of the box
 * blurred along itself is exact, by error functions, and the rows within three sigmas of the pixel are summed, each
 * by how much the blur across them weighs. `rect` is left, top, right and bottom; the radii are those of `roundBox`.
 */
function blurredBox(p: Vec2, rect: Vec4, radii: Vec4, sigma: Scalar): Scalar {
  const middle = rect.xy.add(rect.zw).mul(0.5);
  const half = rect.zw.sub(rect.xy).mul(0.5);
  const q = p.sub(middle);
  const low = max(q.y.sub(sigma.mul(3)), half.y.negate());
  const high = min(q.y.add(sigma.mul(3)), half.y);
  const step = max(high.sub(low), float(0)).div(ROWS);
  const across = float(Math.SQRT1_2).div(sigma);
  const weight = float(1 / Math.sqrt(2 * Math.PI)).div(sigma).mul(step);
  let sum: Scalar = float(0);
  for (let row = 0; row < ROWS; row += 1) {
    const y = low.add(step.mul(row + 0.5));
    const top = y.lessThan(0);
    // How far the row reaches to either side of the middle, round where it goes through the corners.
    const reach = (radius: Scalar) => {
      const into = max(abs(y).sub(half.y.sub(radius)), float(0));
      return half.x.sub(radius).add(sqrt(max(radius.mul(radius).sub(into.mul(into)), float(0))));
    };
    const right = reach(select(top, radii.y, radii.z) as Scalar);
    const left = reach(select(top, radii.x, radii.w) as Scalar);
    const row_ = max(erf(q.x.add(left).mul(across)).sub(erf(q.x.sub(right).mul(across))).mul(0.5), float(0));
    const off = q.y.sub(y).div(sigma);
    sum = sum.add(row_.mul(exp(off.mul(off).mul(-0.5))).mul(weight)) as Scalar;
  }
  return clamp(sum, 0, 1) as Scalar;
}

/** From how solid a pixel of a panel is inside a block it hides what is seen through behind it. */
const SOLID = 0.5;

/**
 * The material for the street's picture, for that of a block's inside (see ../avatar/AvatarInside for what differs) or
 * for the screen over either, which is drawn as the street's is but with nothing in front of it and no fog. `atlas` is
 * the page's letters and `programAtlas` the programs'. 'depth' writes no colour, only the depth of the inside's panels
 * where they are solid.
 */
export function panelMaterial(atlas: THREE.Texture, programAtlas: THREE.Texture, where: 'street' | 'inside' | 'screen' | 'depth'): THREE.NodeMaterial {
  const material = new THREE.NodeMaterial();
  material.name = `panels, ${where}`;
  material.transparent = true;
  material.depthWrite = where === 'depth';
  material.colorWrite = where !== 'depth';
  material.depthTest = where !== 'screen';
  material.side = THREE.DoubleSide;
  material.fog = false;
  const [corner, right, down, color, shape, clip, params, more, more2, more3, extra] = NAMES.map((name) => attribute(name, 'vec4') as unknown as Vec4);
  // From the top left, y down, as the pixels of a panel go.
  const at = vec2(positionGeometry.x.add(0.5), float(0.5).sub(positionGeometry.y));
  material.positionNode = corner.xyz.add(right.xyz.mul(at.x)).add(down.xyz.mul(at.y));
  // What is the same all over a rectangle is not interpolated.
  const flat = <T extends THREE.Node>(node: T) => varying(node).setInterpolation('flat', 'either') as unknown as T;
  const place = varying(vec4(at, right.w, down.w)) as unknown as Vec4;
  const kind = flat(corner.w as unknown as Scalar);
  const [paint, form, within, numbers, second, third, fourth, rest] = [color, shape, clip, params, more, more2, more3, extra].map(flat);
  material.fragmentNode = Fn(() => {
    const size = place.zw;
    const pixel = place.xy.mul(size);
    // How many pixels of the panel a pixel of the screen is: what an outline is smoothed over.
    const aa = max(length(fwidth(pixel)).mul(Math.SQRT1_2), 1e-4) as Scalar;
    // Both atlases, read where a letter would be, before anything else: what reads a texture must not wait on a branch.
    const uv = mix(form.xy, form.zw, place.xy);
    const pageField = texture(atlas, uv).level(float(0)).r;
    const programField = texture(programAtlas, uv).level(float(0)).r;
    const rgb = vec3(0).toVar();
    const alpha = float(0).toVar();
    const half = size.mul(0.5);
    If(kind.lessThan(0.5), () => {
      rgb.assign(paint.rgb);
      alpha.assign(paint.a.mul(cover(roundBox(pixel.sub(half), half, form), aa)));
    })
      .ElseIf(kind.lessThan(2.5), () => {
        // Where the pixel is along the gradient, and its colour there: the stops are mixed as CSS mixes them, by their alpha.
        const from = pixel.sub(half);
        const along = select(kind.lessThan(1.5), dot(from, rest.yz).add(0.5), length(from.mul(rest.yz))).clamp(0, 1);
        const stop = (c: Vec4) => vec4(c.rgb.mul(c.a), c.a);
        const between = (a: Scalar, b: Scalar) => clamp(along.sub(a).div(max(b.sub(a), 1e-5)), 0, 1);
        const mixed = mix(mix(mix(stop(paint), stop(second), between(numbers.x, numbers.y)), stop(third), between(numbers.y, numbers.z)), stop(fourth), between(numbers.z, numbers.w));
        rgb.assign(mixed.rgb.div(max(mixed.a, 1e-5)));
        alpha.assign(mixed.a.mul(cover(roundBox(from, half, form), aa)));
      })
      .ElseIf(kind.lessThan(3.5), () => {
        // Between the box's outline and that of what is within the border, whose corners are rounder by less.
        const outer = roundBox(pixel.sub(half), half, form);
        const inner = vec4(numbers.w, numbers.x, size.x.sub(numbers.y), size.y.sub(numbers.z));
        const innerHalf = inner.zw.sub(inner.xy).mul(0.5);
        const innerRadii = max(form.sub(vec4(max(numbers.w, numbers.x), max(numbers.y, numbers.x), max(numbers.y, numbers.z), max(numbers.w, numbers.z))), vec4(0));
        const hole = roundBox(pixel.sub(inner.xy).sub(innerHalf), innerHalf, innerRadii);
        // Each side has the part nearer to it than to the others, by its width: the sides meet on the line from a corner outside to the one within.
        const far = float(1e9);
        const toTop = select(numbers.x.greaterThan(0), pixel.y.div(numbers.x), far);
        const toRight = select(numbers.y.greaterThan(0), size.x.sub(pixel.x).div(numbers.y), far);
        const toBottom = select(numbers.z.greaterThan(0), size.y.sub(pixel.y).div(numbers.z), far);
        const toLeft = select(numbers.w.greaterThan(0), pixel.x.div(numbers.w), far);
        const side = paint.toVar();
        const nearest = toTop.toVar();
        If(toRight.lessThan(nearest), () => {
          side.assign(second);
          nearest.assign(toRight);
        });
        If(toBottom.lessThan(nearest), () => {
          side.assign(third);
          nearest.assign(toBottom);
        });
        If(toLeft.lessThan(nearest), () => {
          side.assign(fourth);
        });
        rgb.assign(side.rgb);
        alpha.assign(side.a.mul(cover(outer, aa)).mul(float(1).sub(cover(hole, aa))));
      })
      .ElseIf(kind.lessThan(4.5), () => {
        // The box moved and grown by the shadow, its corners grown with it where it has any, blurred, and none of it under the box.
        const spread = second.z;
        const sigma = max(second.w, aa.mul(0.4)) as Scalar;
        const cast = vec4(numbers.xy.add(second.xy).sub(spread), numbers.zw.add(second.xy).add(spread));
        const castRadii = max(form.add(spread), vec4(0)).mul(step(vec4(1e-6), form)) as unknown as Vec4;
        const boxHalf = numbers.zw.sub(numbers.xy).mul(0.5);
        const under = cover(roundBox(pixel.sub(numbers.xy).sub(boxHalf), boxHalf, form), aa);
        rgb.assign(paint.rgb);
        alpha.assign(paint.a.mul(blurredBox(pixel, cast, castRadii, sigma)).mul(float(1).sub(under)));
      })
      .ElseIf(kind.lessThan(5.5), () => {
        // Within the box, all but a hole of its shape, moved and shrunk by the shadow and blurred.
        const spread = second.z;
        const sigma = max(second.w, aa.mul(0.4)) as Scalar;
        const hole = vec4(second.xy.add(spread), size.add(second.xy).sub(spread));
        const holeRadii = max(form.sub(spread), vec4(0)) as unknown as Vec4;
        const open = select(hole.z.greaterThan(hole.x).and(hole.w.greaterThan(hole.y)), blurredBox(pixel, hole, holeRadii, sigma), float(0));
        rgb.assign(paint.rgb);
        alpha.assign(paint.a.mul(cover(roundBox(pixel.sub(half), half, form), aa)).mul(float(1).sub(open)));
      })
      .Else(() => {
        // The atlas has one half on a letter's outline, and a step of a half for every `reach` pixels of it away.
        const field = select(kind.lessThan(6.5), pageField, programField);
        const away = float(0.5).sub(field).mul(numbers.w.mul(2)).mul(numbers.z).sub(numbers.x);
        const soft = aa.mul(0.7).add(numbers.y);
        rgb.assign(paint.rgb);
        alpha.assign(paint.a.mul(smoothstep(soft.negate(), soft, away.negate())));
      });
    // Nothing past the clip.
    const clipHalf = within.zw.sub(within.xy).mul(0.5);
    const clipRadius = vec4(rest.x);
    alpha.mulAssign(cover(roundBox(pixel.sub(within.xy).sub(clipHalf), clipHalf, clipRadius), aa));
    if (where === 'depth') {
      If(alpha.lessThan(SOLID), () => {
        Discard();
      });
      return vec4(0);
    }
    if (where === 'inside') return over(ground(), rgb.mul(alpha) as THREE.Node<'vec3'>, alpha as unknown as Scalar);
    if (where === 'screen') return vec4(rgb, alpha);
    return vec4(rgb, alpha.mul(clearness(positionView.z.negate() as Scalar)));
  })();
  if (where === 'inside') blendsLight(material);
  return material;
}

/** Where a panel's pixels are: its top left corner, and what a pixel to the right and a pixel down are, in the world or on the screen. */
export interface PanelFrame {
  readonly corner: THREE.Vector3Like;
  readonly right: THREE.Vector3Like;
  readonly down: THREE.Vector3Like;
  readonly quads: readonly PanelQuad[];
  /** How much higher it is drawn than it stands, in metres (../world/relief). */
  readonly up?: number;
  /** How much of it is seen, laid on every colour as it is written. */
  readonly opacity: number;
}

/** Writes four numbers at `i`, the last of them times `alpha`. */
function put(to: Float32Array, i: number, four: Four | PanelColor, alpha: number): void {
  to[i] = four[0];
  to[i + 1] = four[1];
  to[i + 2] = four[2];
  to[i + 3] = four[3] * alpha;
}

export class PanelMesh {
  readonly object: THREE.Mesh;
  /** The second draw of the rectangles, which leaves their depth (`panelMaterial`'s 'depth'), if there is one. */
  readonly depth: THREE.Mesh | null = null;
  readonly #geometry = new THREE.InstancedBufferGeometry();
  #corners!: THREE.InstancedBufferAttribute;
  #rest!: THREE.InstancedInterleavedBuffer;

  /** The materials are the caller's. With `depth` the panels come before what else is seen through, else after it. */
  constructor(material: THREE.NodeMaterial, depth?: THREE.NodeMaterial) {
    const square = new THREE.PlaneGeometry(1, 1);
    this.#geometry.setIndex(square.index);
    this.#geometry.setAttribute('position', square.getAttribute('position'));
    this.#geometry.instanceCount = 0;
    this.#reserve(1);
    this.object = new THREE.Mesh(this.#geometry, material);
    this.object.name = 'panels';
    // Its instances are all over the world.
    this.object.frustumCulled = false;
    // Over whatever else is seen through, the walls of blocks and the veils of people, or with their depth before it.
    this.object.renderOrder = depth ? -2 : 2;
    this.object.visible = false;
    if (depth) {
      this.depth = new THREE.Mesh(this.#geometry, depth);
      this.depth.name = 'panels, depth';
      this.depth.frustumCulled = false;
      this.depth.renderOrder = -1;
      this.object.add(this.depth);
    }
  }

  /** Draws these panels from now on, the first of them first, so the farthest is to come first. */
  write(panels: readonly PanelFrame[]): void {
    let count = 0;
    for (const { quads } of panels) count += quads.length;
    this.#reserve(count);
    const corners = this.#corners.array as Float32Array;
    const rest = this.#rest.array as Float32Array;
    let i = 0;
    let at = 0;
    for (const { corner, right, down, quads, opacity, up = 0 } of panels) {
      for (const quad of quads) {
        const { kind, x, y, width, height, color, shape, clip, more, vector } = quad;
        corners[i] = corner.x + right.x * x + down.x * y;
        corners[i + 1] = corner.y + right.y * x + down.y * y + up;
        corners[i + 2] = corner.z + right.z * x + down.z * y;
        corners[i + 3] = kind;
        rest[at + RIGHT] = right.x * width;
        rest[at + RIGHT + 1] = right.y * width;
        rest[at + RIGHT + 2] = right.z * width;
        rest[at + RIGHT + 3] = width;
        rest[at + DOWN] = down.x * height;
        rest[at + DOWN + 1] = down.y * height;
        rest[at + DOWN + 2] = down.z * height;
        rest[at + DOWN + 3] = height;
        put(rest, at + COLOR, color, opacity);
        put(rest, at + SHAPE, shape, 1);
        if (clip) {
          rest[at + CLIP] = clip.left - x;
          rest[at + CLIP + 1] = clip.top - y;
          rest[at + CLIP + 2] = clip.right - x;
          rest[at + CLIP + 3] = clip.bottom - y;
        } else {
          rest[at + CLIP] = rest[at + CLIP + 1] = -NOWHERE;
          rest[at + CLIP + 2] = rest[at + CLIP + 3] = NOWHERE;
        }
        put(rest, at + PARAMS, quad.params, 1);
        // The colours of a gradient and a border are seen as the rest is; a shadow's numbers are not colours.
        const colours = kind === QUAD.linear || kind === QUAD.radial || kind === QUAD.border ? opacity : 1;
        if (more) {
          put(rest, at + MORE, more[0], colours);
          if (more[1]) put(rest, at + MORE2, more[1], colours);
          if (more[2]) put(rest, at + MORE3, more[2], colours);
        }
        rest[at + EXTRA] = clip?.radius ?? 0;
        rest[at + EXTRA + 1] = vector?.[0] ?? 0;
        rest[at + EXTRA + 2] = vector?.[1] ?? 0;
        i += 4;
        at += STRIDE;
      }
    }
    for (const buffer of [this.#corners, this.#rest]) {
      buffer.clearUpdateRanges();
      buffer.addUpdateRange(0, buffer === this.#corners ? i : at);
      buffer.needsUpdate = true;
    }
    this.#geometry.instanceCount = count;
    this.object.visible = count > 0;
  }

  /** Makes room for so many rectangles, at least twice what there was if that is not enough. */
  #reserve(count: number): void {
    const room = this.#corners?.count ?? 0;
    if (count <= room) return;
    // What the renderer holds for the buffers that go is given up with them.
    this.#geometry.dispose();
    const size = Math.max(256, room * 2, count);
    this.#corners = new THREE.InstancedBufferAttribute(new Float32Array(size * 4), 4).setUsage(THREE.DynamicDrawUsage);
    this.#geometry.setAttribute(NAMES[0], this.#corners);
    this.#rest = new THREE.InstancedInterleavedBuffer(new Float32Array(size * STRIDE), STRIDE).setUsage(THREE.DynamicDrawUsage);
    REST.forEach((name, k) => this.#geometry.setAttribute(name, new THREE.InterleavedBufferAttribute(this.#rest, 4, k * 4)));
  }

  /** Has the renderer give up what it made for the meshes, for a scene they leave. The buffers stay. */
  release(): void {
    this.object.dispose();
    this.depth?.dispose();
  }

  /** The renderer keeps what it made for the object for as long as the material lives, unless the object is disposed of too. */
  dispose(): void {
    this.#geometry.dispose();
    this.release();
  }
}
