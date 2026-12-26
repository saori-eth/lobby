// What the lights of the street do to the air and to the wet ground: a halo around each, and under the ground a long streak,
// which the glass lets through as it does the buildings that hang there (../world/ground). They are the very lights that the
// street is lit by (./LightSolids), as the workers report them, so whatever shines on a wall has a glow of its own.
//
// All halos are one draw call and all streaks are another. ../../systems/ClientLight has those near the camera picked anew
// when it has gone some way or a building has changed. None comes or goes at once: a glow fades out as it grows small,
// before it is let go of.

import { Fn, attribute, cameraPosition, cross, float, max, min, mix, normalize, positionGeometry, renderGroup, select, smoothstep, uniform, varying, vec2, vec3, vec4 } from 'three/tsl';
import * as THREE from 'three/webgpu';
import { ended } from '../world/distance';
import { land, raised } from '../world/relief';
import { GLOW } from './glowsOf';
import { LAMP_HEIGHT } from './lightGrid';

/** A glow that looks smaller than this, its reach over its distance, is not there, and one that looks twice as large is there whole. */
const SMALLEST = 0.007;

/** The most glows there are at a time. */
const MOST = 1024;

/** How far the camera may go before the glows around it are picked anew, in metres: those that would come near enough meanwhile are there too. */
const STEP = 7;

/** The glow of a lamp of the avenues: how far it reaches, its colour and how bright it is. */
const POST = [1.12, 1, 0.74, 0.45, 0.44] as const;

/**
 * How much all halos may cover together, whichever way the camera looks, as a solid angle: 12.6 would be everything around it
 * once. Where there would be more, those of the buildings that cover the most are smaller (`shares`), so that however many lights
 * an author puts up, the graphics card has no more to do and the neighbours keep theirs. Without the ground's reflections, where the card is taken for a weak one, it is less.
 */
const COVER = 1.2, PLAIN_COVER = 0.6;

/** How long the glows take to come to another size, in seconds. */
const COMING = 0.8;

/** What is left of every glow's strength when this much of it is taken away is what there is of it. */
const DIM = 0.05;

export class Glows {
  readonly halos: THREE.Mesh;
  readonly streaks: THREE.Mesh;
  /** How large the glows of each building are against how large they would be, and those of the lamps of the avenues, which are under `POST`: when they were last picked, and what they are coming to since. */
  #sizes = new Map<ArrayLike<number>, readonly [was: number, to: number]>();
  /** How far they have come, from 0 to 1. */
  readonly #come = uniform(1).setGroup(renderGroup);
  readonly #place = instanced(4);
  readonly #tint = instanced(4);
  /** With the size that they were, and the one they come to. */
  readonly #along = instanced(4);
  readonly #facing = instanced(4);

  constructor() {
    const make = (name: string, material: THREE.Material, order: number, end: number) => {
      const geometry = new THREE.InstancedBufferGeometry();
      geometry.setAttribute('position', new THREE.Float32BufferAttribute(outline(end), 3));
      geometry.setIndex([1, 2, 3, 4, 5, 6].flatMap((k) => [0, k, k + 1]));
      geometry.setAttribute('place', this.#place);
      geometry.setAttribute('tint', this.#tint);
      geometry.setAttribute('along', this.#along);
      geometry.setAttribute('facing', this.#facing);
      geometry.instanceCount = 1;
      const mesh = new THREE.Mesh(geometry, material);
      mesh.name = name;
      mesh.frustumCulled = false;
      mesh.renderOrder = order;
      return mesh;
    };
    this.halos = make('Street halos', glowing(false, this.#come), 2, 0.9);
    // Right before the ground, which goes over them.
    this.streaks = make('Street streaks', glowing(true, this.#come), -11, 0.95);
  }

  /** Has at hand what glows around the camera at `eye`: the lights of the buildings, `GLOW` numbers each, and the lamps of the avenues, x and z in turn. */
  pick(eye: THREE.Vector3, buildings: Iterable<Float32Array>, posts: ArrayLike<number>): void {
    const found: [size: number, from: ArrayLike<number>, at: number][] = [];
    /** What the glows of each building cover, as round ones and as what they are longer than that: the one goes by the square of their size, the other by the size. */
    const covers = new Map<ArrayLike<number>, [round: number, long: number]>();
    const look = (from: ArrayLike<number>, at: number, x: number, y: number, z: number, reach: number, long: number, cover: [round: number, long: number]) => {
      const far = Math.hypot(x - eye.x, y - eye.y, z - eye.z), size = reach / Math.max(1, far - STEP);
      if (size <= SMALLEST) return;
      found.push([size, from, at]);
      const each = 4 * reach / Math.max(far, 2 * reach) ** 2;
      cover[0] += each * reach;
      cover[1] += each * long;
    };
    const of = (which: ArrayLike<number>) => {
      const cover: [round: number, long: number] = [0, 0];
      covers.set(which, cover);
      return cover;
    };
    for (const all of buildings) {
      const cover = of(all);
      for (let at = 0; at < all.length; at += GLOW) look(all, at, all[at], all[at + 1], all[at + 2], all[at + 3], Math.hypot(all[at + 8], all[at + 9], all[at + 10]), cover);
    }
    const cover = of(POST);
    for (let at = 0; at < posts.length; at += 2) look(posts, at, posts[at], LAMP_HEIGHT, posts[at + 1], POST[0], 0.5, cover);
    const share = shares([...covers.values()], this.streaks.visible ? COVER : PLAIN_COVER), sizes = new Map<ArrayLike<number>, readonly [was: number, to: number]>();
    [...covers.keys()].forEach((which, i) => {
      const before = this.#sizes.get(which);
      sizes.set(which, [before ? before[0] + (before[1] - before[0]) * this.#come.value : share[i], share[i]]);
    });
    this.#sizes = sizes;
    this.#come.value = 0;
    if (found.length > MOST) found.sort((a, b) => b[0] - a[0]).length = MOST;
    const [place, tint, along, facing] = [this.#place, this.#tint, this.#along, this.#facing];
    found.forEach(([, from, at], i) => {
      const [was, to] = sizes.get(from === posts ? POST : from)!;
      if (from === posts) {
        place.setXYZW(i, from[at], LAMP_HEIGHT, from[at + 1], POST[0]);
        tint.setXYZW(i, POST[1], POST[2], POST[3], POST[4]);
        along.setXYZW(i, 0, 0.5, 0, was);
        facing.setXYZW(i, 0, 0, 0, to);
      } else {
        place.setXYZW(i, from[at], from[at + 1], from[at + 2], from[at + 3]);
        tint.setXYZW(i, from[at + 4], from[at + 5], from[at + 6], from[at + 7]);
        along.setXYZW(i, from[at + 8], from[at + 9], from[at + 10], was);
        facing.setXYZW(i, from[at + 11], from[at + 12], from[at + 13], to);
      }
    });
    // One that is nowhere, so that what draws them is built with the first picture and not when the first light comes near.
    if (!found.length) place.setXYZW(0, 0, -9999, 0, 0);
    for (const attribute of [place, tint, along, facing]) {
      attribute.clearUpdateRanges();
      attribute.addUpdateRange(0, Math.max(1, found.length) * attribute.itemSize);
      attribute.needsUpdate = true;
    }
    for (const { geometry } of [this.halos, this.streaks]) (geometry as THREE.InstancedBufferGeometry).instanceCount = Math.max(1, found.length);
  }

  /** Has the glows come to the size they are to have, without a jump. */
  update(delta: number): void {
    this.#come.value = Math.min(1, this.#come.value + delta / COMING);
  }

  dispose(): void {
    for (const { geometry, material } of [this.halos, this.streaks]) {
      geometry.dispose();
      (material as THREE.Material).dispose();
    }
  }
}

/**
 * How large the glows of each building are to be against how large they would be, so that all of them cover no more than `room`: those that
 * cover little stay as they are, and of the others each covers as much as the next.
 */
export function shares(covers: readonly (readonly [round: number, long: number])[], room: number): number[] {
  let most = Infinity, left = room, others = covers.length;
  for (const cover of covers.map(([round, long]) => round + long).sort((a, b) => a - b)) {
    if (cover * others > left) {
      most = left / others;
      break;
    }
    left -= cover;
    others--;
  }
  // The size at which `round` times its square and `long` times it are `most` together.
  return covers.map(([round, long]) => (round + long <= most ? 1 : 2 * most / (long + Math.sqrt(long * long + 4 * round * most))));
}

/**
 * Eight corners around a glow, which touch it where it is as good as over: `end` of the way out. A square would have the
 * graphics card fill half as much again for nothing. Of each corner, how far it is from the nearer end of the light's line, along and
 * across, and which end that is.
 */
function outline(end: number): number[] {
  return Array.from({ length: 8 }, (_, k) => (k + 0.5) * Math.PI / 4).flatMap((turn) => {
    const [x, y] = [Math.cos(turn), Math.sin(turn)].map((n) => n * end / Math.cos(Math.PI / 8));
    return [x, y, Math.sign(x)];
  });
}

function instanced(size: number): THREE.InstancedBufferAttribute {
  // Not marked as dynamic: that would have all of it sent to the graphics card with every picture, changed or not.
  return new THREE.InstancedBufferAttribute(new Float32Array(MOST * size), size);
}

/** Light upon what is behind it: a halo in the air, or a streak in the ground (`hanging`), which has `come` so far to its new size. */
function glowing(hanging: boolean, come: THREE.Node<'float'>): THREE.NodeMaterial {
  const material = new THREE.NodeMaterial();
  material.fog = false;
  material.transparent = true;
  material.depthWrite = false;
  material.blending = THREE.CustomBlending;
  // As much less upon what is bright already, so that a sign keeps the colour its author gave it.
  material.blendSrc = THREE.OneMinusDstColorFactor;
  material.blendDst = THREE.OneFactor;
  const place = attribute('place', 'vec4') as THREE.Node<'vec4'>, tint = attribute('tint', 'vec4') as THREE.Node<'vec4'>, facingTo = attribute('facing', 'vec4') as THREE.Node<'vec4'>, alongWas = attribute('along', 'vec4') as THREE.Node<'vec4'>;
  const facing = facingTo.xyz, lying = alongWas.xyz;
  const at = hanging ? place.xyz.mul(vec3(1, -1, 1)) : place.xyz;
  const away = cameraPosition.sub(at);
  const distance = max(away.length(), 0.01);
  const eye = away.div(distance);
  const reach = place.w.mul(mix(alongWas.w, facingTo.w, come));
  // One that shines one way is seen from there, whichever side of the ground it is looked at from.
  const seen = place.xyz.sub(cameraPosition).normalize().negate();
  // In the ground it has none: the mirror shows all of it already, as large as it is.
  const shown = select(facing.dot(facing).lessThan(0.25), 1, hanging ? 0 : smoothstep(-0.1, 0.7, facing.dot(seen)));
  const size = reach.div(distance);
  // Right before the eye it would fill the picture, and there is little air in between.
  const whole = shown.mul(smoothstep(SMALLEST, SMALLEST * 2, size)).mul(smoothstep(0.75, 0.3, size)).mul(ended(at.xz.sub(cameraPosition.xz).length()).oneMinus()).mul(tint.w)
    // The higher it is, the less the ground has of it, as of the buildings (../block/OutsideMaterial).
    .mul(hanging ? smoothstep(0, 26, place.y).mul(0.85).oneMinus() : 1)
    // Who looks down on wet ground sees little in it but the ground.
    .mul(hanging ? smoothstep(0.62, 0.36, eye.y.abs()) : 1)
    .mul(hanging ? land.shows(place.xz, place.y, land.up(place.xz, false)) : 1);
  // One that is hardly seen covers as much of the picture as any, so what is dim goes.
  const strength = whole.sub(DIM).max(0).mul(1 / (1 - DIM));
  const corner = positionGeometry;
  /** Of a place on the light: the way to the eye, and how much smaller something is to be to look as large as there when it is drawn some way before it. */
  const seenFrom = (place: THREE.Node<'vec3'>) => {
    const toEye = cameraPosition.sub(place), far = max(toEye.length(), 0.01), way = toEye.div(far);
    // Some way before the light, so that the wall a sign hangs on does not cut it in two.
    const before = min(reach.mul(0.7), far.mul(0.4));
    return { way, middle: place.add(way.mul(before)), near: float(1).sub(before.div(far)) };
  };
  const level = normalize(cross(vec3(0, 1, 0.001), eye));
  let where: THREE.Node<'vec3'>, face: THREE.Node<'vec2'>, ends: THREE.Node<'float'>;
  if (hanging) {
    const { middle, near } = seenFrom(at), long = lying.mul(vec3(1, -1, 1)), flat = long.sub(eye.mul(long.dot(eye)));
    // As rough as the ground is, a light is drawn out in it towards who looks, the more so the farther it is.
    const wide = flat.dot(level).abs();
    const tall = reach.mul(0.5).add(flat.y.abs()).add(place.y.mul(0.25)).add(distance.mul(0.035));
    const across = reach.mul(0.36);
    const y = min(middle.y.add(corner.y.mul(tall).mul(near)), -0.01);
    const aside = corner.z.mul(wide).add(corner.x.mul(across));
    where = vec3(middle.x, y, middle.z).add(level.mul(aside.mul(near)));
    face = vec2(aside.div(across), y.sub(middle.y).div(tall.mul(near)));
    ends = wide.div(across);
  } else {
    // Something long is followed from end to end: a card that stood at its middle would go into the wall that a tall line is on.
    const { way: toEye, middle, near } = seenFrom(at.add(lying.mul(corner.z)));
    const flat = lying.sub(toEye.mul(lying.dot(toEye))), half = flat.length();
    const way = select(half.greaterThan(0.01), flat.div(max(half, 0.001)), level);
    where = middle.add(way.mul(corner.x).add(cross(toEye, way).mul(corner.y)).mul(reach.mul(near)));
    ends = lying.length().div(reach);
    face = vec2(corner.z.mul(ends).add(corner.x), corner.y);
  }
  material.positionNode = select(strength.greaterThan(0), where, vec3(0, -9999, 0));
  raised(material, land.up(place.xz as THREE.Node<'vec2'>, false));
  // Across, and along from the middle, with how long it is in the same measure.
  const spot = varying(vec3(face, ends)) as THREE.Node<'vec3'>;
  const light = varying(tint.xyz.mul(strength)) as THREE.Node<'vec3'>;
  material.fragmentNode = Fn(() => {
    const past = spot.x.abs().sub(spot.z).max(0);
    const d = past.mul(past).add(spot.y.mul(spot.y)).toVar();
    const edge = d.oneMinus().max(0);
    const fall = hanging ? edge.mul(edge) : edge.mul(edge).div(d.mul(3.2).add(1));
    return vec4(light.mul(fall), 0);
  })();
  return material;
}
