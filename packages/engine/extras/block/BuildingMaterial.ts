// Where the corners of the parts of many buildings are (./buildingParts). Each part goes from one place to another, and is drawn as long as the eye is near enough: over the last of that way its
// thinnest side grows from nothing, so that no part is there at once. What shines is never thinner than a pixel, and as much dimmer for it, so that a line of light far off neither breaks
// up nor flickers.
//
// WHAT MOVES has its poses in a table (`Motions`), and each of its corners finds by the clock of the world between which two of them it is. How far off it is, what is on its walls and what is in its
// rooms go by where it was drawn: the eye is moved there instead (`Corners.rest`).

import { abs, attribute, cameraPosition, clamp, cross, dot, floor, fract, int, ivec2, max, min, mix, normalGeometry, normalize, positionGeometry, renderGroup, select, smoothstep, texture, uniform, userData, varying, vec2, vec3, vec4 } from 'three/tsl';
import * as THREE from 'three/webgpu';
import { TOLD, told } from './WallPictures';
import { land } from '../world/relief';
import { reflected } from './ClientShapeGeometry';
import { CIRCLES, FORMS, MIDDLE, MOVES, POINTS, ROW, type Footprint } from './buildingParts';
import { POSE, type Motion } from './ExteriorShapes';
import type { Corners } from './OutsideMaterial';

type Float = THREE.Node<'float'>;
type Vec2 = THREE.Node<'vec2'>;
type Vec3 = THREE.Node<'vec3'>;
type Vec4 = THREE.Node<'vec4'>;

const NAMES = ['partFrom', 'partTo', 'partIs'] as const;
/** What the numbers of a form are called, four at a time. */
const namesOf = ({ corners, moves }: (typeof FORMS)[number]) => [...NAMES, ...(corners ? ['partGoes'] : []), ...(moves ? ['partMoves', 'partAround'] : [])];
/** At what share of the way a part has all of its size. */
const WHOLE = 0.72;
/** From how far off the ground mirrors them. */
export const MIRRORS = 1500;
/** It mirrors a part from this share of the way that the part is seen from. */
export const MIRRORED = 0.5;

/** How far the parts are drawn as the budget has it, 1 being as `drawnFrom` says, and how large a pixel is a metre away. */
export const reach = uniform(1).setGroup(renderGroup), pixel = uniform(0.0013).setGroup(renderGroup);
/** How far off blocks have all of their detail, 1 being as usual, and what `steep` in ./buildingParts makes of it. */
export const detail = uniform(1).setGroup(renderGroup), steepness = uniform(1).setGroup(renderGroup);

/** So many footprints are in a row of their table, and so many there may be. */
const SIDE = 16, MOST = SIDE * 4096;
const plans = (rows: number, was?: Float32Array) => {
  const numbers = new Float32Array(rows * SIDE * ROW);
  if (was) numbers.set(was);
  const table = new THREE.DataTexture(numbers, SIDE * POINTS, rows, THREE.RGBAFormat, THREE.FloatType);
  table.needsUpdate = true;
  return table;
};
const footprints = texture(plans(4));

/** The footprints that are drawn, each once however many parts have it. A building brings its own and takes them away again. */
export class Footprints {
  readonly #known = new Map<string, { at: number; uses: number }>();
  readonly #free: number[] = [];
  #used = 0;

  constructor() { for (const row of CIRCLES) this.take(row); }

  /** All of them, `ROW` numbers each. */
  get rows(): Float32Array { return (footprints.value as THREE.DataTexture).image.data as Float32Array; }

  /** The number of a footprint, for as long as nobody has let go of it as often as it was taken. When there is no room for it any more it is a circle. */
  take(row: Footprint): number {
    const key = row.join();
    let one = this.#known.get(key);
    if (!one) {
      const at = this.#free.pop() ?? this.#used++;
      if (at >= MOST) { this.#used--; return 1; }
      const table = footprints.value as THREE.DataTexture;
      if (at >= table.image.height * SIDE) {
        footprints.value = plans(table.image.height * 2, this.rows);
        setTimeout(() => table.dispose(), 1000);
      }
      this.rows.set(row, at * ROW);
      footprints.value.needsUpdate = true;
      this.#known.set(key, (one = { at, uses: 0 }));
    }
    one.uses++;
    return one.at;
  }

  leave(row: Footprint): void {
    const key = row.join(), one = this.#known.get(key);
    if (!one || --one.uses) return;
    this.#known.delete(key);
    this.#free.push(one.at);
  }
}

/** So many texels a row of the table of motions has, three for a pose, and so much of the hour of the world is over, by which all of them go. */
const PACE = 129 * POSE / 4;
export const hour = uniform(0).setGroup(renderGroup);
const paces = (rows: number, was?: Float32Array) => {
  const numbers = new Float32Array(rows * PACE * 4);
  if (was) numbers.set(was);
  const table = new THREE.DataTexture(numbers, PACE, rows, THREE.RGBAFormat, THREE.FloatType);
  table.needsUpdate = true;
  return table;
};
const motions = texture(paces(8));

/** The motions that something is drawn with, each once however many parts and buildings have it. */
export class Motions {
  /** By their keys. Two may have one key and not be the same, and anybody could write such poses: then each has a row of its own. */
  readonly #known = new Map<string, { poses: Float32Array; at: number; uses: number }[]>();
  readonly #free: number[] = [];
  #used = 0;

  /** All of them, `long` numbers each. */
  get rows(): Float32Array { return (motions.value as THREE.DataTexture).image.data as Float32Array; }
  readonly long = PACE * 4;

  /** The number of a motion, for as long as nobody has let go of it as often as it was taken. */
  take(motion: Motion): number {
    const { key, poses } = motion;
    let one = this.#find(motion);
    if (!one) {
      const at = this.#free.pop() ?? this.#used++, table = motions.value as THREE.DataTexture;
      if (at >= table.image.height) {
        motions.value = paces(table.image.height * 2, this.rows);
        setTimeout(() => table.dispose(), 1000);
      }
      this.rows.set(poses, at * this.long);
      motions.value.needsUpdate = true;
      this.#known.set(key, [...this.#known.get(key) ?? [], (one = { poses, at, uses: 0 })]);
    }
    one.uses++;
    return one.at;
  }

  leave(motion: Motion): void {
    const one = this.#find(motion);
    if (!one || --one.uses) return;
    const rest = this.#known.get(motion.key)!.filter((other) => other !== one);
    if (rest.length) this.#known.set(motion.key, rest); else this.#known.delete(motion.key);
    this.#free.push(one.at);
  }

  #find({ key, poses }: Motion) { return this.#known.get(key)?.find((one) => one.poses.length === poses.length && one.poses.every((n, i) => n === poses[i])); }
}

/** Where a part is that moves, as `poseAt` in ./buildingParts has it. */
function posed(up: Float) {
  const moves = attribute('partMoves', 'vec4') as Vec4, around = attribute('partAround', 'vec4').xyz as Vec3;
  const count = abs(moves.w), way = fract(hour.mul(moves.z).sub(moves.y)).mul(count).toVar(), n = floor(way).min(count.sub(1)).toVar(), u = select(moves.w.lessThan(0), 0, way.sub(n)).toVar();
  const texel = (which: number) => motions.load(ivec2(int(n.mul(3).add(which + .5)), int(moves.x.add(.5)))) as unknown as Vec4, between = (which: number) => mix(texel(which), texel(which + 3), u).toVar() as unknown as Vec4;
  const place = between(0), first = texel(1).toVar() as unknown as Vec4, next = texel(4).toVar() as unknown as Vec4;
  const turn = normalize(mix(first, next.mul(select(dot(first, next).lessThan(0), -1, 1)), u)).toVar() as unknown as Vec4, scale = max(between(2).xyz, .001).toVar() as unknown as Vec3;
  const turned = (v: Vec3, q: Vec3) => v.add(cross(q, cross(q, v).add(v.mul(turn.w))).mul(2)) as Vec3;
  return {
    glow: place.w as Float,
    /** Where a place on it is, and the way it faces there. */
    world: (at: Vec3) => around.add(place.xyz).add(turned(at.sub(around).mul(scale) as Vec3, turn.xyz as Vec3)) as Vec3,
    faces: (way: Vec3) => normalize(turned(way.div(scale) as Vec3, turn.xyz as Vec3)) as Vec3,
    /** Where something in the world would be if the part were where it was drawn. In the ground all of this is upside down. */
    rest: (at: Vec3) => around.add(turned(at.sub(around).sub(place.xyz) as Vec3, turn.xyz.negate() as Vec3).div(scale)) as Vec3,
    up,
  };
}

/** The corners of what is drawn from a form: a bar and a ball are a box between two places, and what goes around a footprint has its corners from the table. */
export function parted(goesAround: boolean, goes = false): Corners {
  const [from, to, is] = NAMES.map((name) => attribute(name, 'vec4') as Vec4);
  const span = to.xyz.sub(from.xyz), long = span.length().max(0.0001) as Float, along = span.div(long) as Vec3;
  // As `ShapeGeometry.place` turns a beam.
  const x = select(abs(along.x).add(abs(along.z)).lessThan(0.0001), vec3(1, 0, 0), normalize(vec3(along.z, 0, along.x.negate()))) as Vec3, z = cross(x, along) as Vec3;
  const up = land.over(is.w as Float), moved = goes ? posed(up as Float) : undefined, seenFrom = vec3(cameraPosition.x, cameraPosition.y.abs().sub(up), cameraPosition.z) as Vec3;
  const eye = (moved ? moved.rest(seenFrom) : seenFrom).sub(from.xyz) as Vec3;
  const beside = max(vec3(abs(dot(eye, x)).sub(from.w.div(2)), abs(dot(eye, along).sub(long.div(2))).sub(long.div(2)), abs(dot(eye, z)).sub(to.w.div(2))), 0) as Vec3, away = beside.length();
  const seen = max(is.z.mul(detail), min(is.z, is.z.sub(MIDDLE).mul(steepness).add(MIDDLE))), far = seen.mul(reach).mul(select(attribute('side', 'float').lessThan(0), MIRRORED, 1)), grown = smoothstep(far, far.mul(WHOLE), away).mul(userData('grown', 'float') as unknown as Float) as Float;
  const sheet = floor(is.y.div(32)), rest = is.y.sub(sheet.mul(32)), thinnest = floor(rest.div(8)), finish = rest.sub(thinnest.mul(8)), light = finish.equal(3), least = away.mul(pixel);
  const size = (side: Float, n: number) => { const now = side.mul(select(thinnest.equal(n), grown, 1)); return select(light, max(now, least.mul(grown)), now) as Float; };
  // What a light is made larger by it is dimmed by, though never to nothing. How thick it is seen is in how far off it is drawn (`farOf`), which for a short one is less.
  const [wide, deep] = [from.w, to.w], most = max(wide, long, deep), middle = wide.add(long).add(deep).sub(most).sub(wide.min(long).min(deep));
  const dim = select(light, clamp(is.z.div(3600).div(most.div(12).clamp(0.001, 1)).min(middle).div(max(least, 0.0001)), 0.3, 1), 1) as Float;
  const colour = vec3(floor(is.x.div(65536)), floor(is.x.div(256)).mod(256), is.x.mod(256)).div(255).mul(dim);
  const { at, faces, spot, run } = goesAround ? footprinted(from.w as Float, to.w as Float, long) : boxed(from.w as Float, to.w as Float, long);
  const table = (n: number) => varying(select(sheet.greaterThan(0), told.load(ivec2(int(sheet.mod(TOLD).mul(2).add(n + .5)), int(floor(sheet.div(TOLD)).add(.5)))), vec4(-1))).setInterpolation(THREE.InterpolationSamplingType.FLAT) as unknown as Vec4;
  // What is not drawn is a point.
  const placed = select(grown.lessThanEqual(0), from.xyz, from.xyz.add(along.mul(long.div(2).add(at.y.mul(size(long, 1))))).add(x.mul(at.x.mul(size(from.w as Float, 0)))).add(z.mul(at.z.mul(size(to.w as Float, 2))))) as Vec3;
  const facing = x.mul(faces.x).add(along.mul(faces.y)).add(z.mul(faces.z)) as Vec3;
  return {
    placed: moved ? moved.world(placed) : placed,
    facing: moved ? moved.faces(facing) : facing,
    ...(moved && { rest: { placed, facing, eye: moved.rest, turn: moved.faces, glow: moved.glow } }),
    tint: varying(vec4(colour, finish)).setInterpolation(THREE.InterpolationSamplingType.FLAT) as unknown as Vec4,
    // What is high up on a tower is not mirrored: its body is, down at the street.
    away: away as Float,
    up,
    within: from.xz.add(to.xz).div(2) as Vec2,
    far: MIRRORS,
    // Where its painted sheet is, if it has one, and where on the side that is seen a corner is, from 0 to 1.
    wall: { at: table(0), from: table(1), spot: varying(spot) as unknown as Vec2, run: run && (varying(run) as unknown as Float) },
  };
}

/** A corner in the frame of its part, from -.5 to .5 along each side; how its surface faces there; where on its side it is; and how many metres around it that is, if it goes around. */
interface Corner { at: Vec3; faces: Vec3; spot: Vec2; run?: Float }

function boxed(wide: Float, deep: Float, long: Float): Corner {
  const at = positionGeometry as unknown as Vec3, n = normalGeometry as unknown as Vec3;
  return {
    at,
    // A ball leans as it is stretched. On a box this changes nothing.
    faces: normalize(vec3(n.x.div(max(wide, 0.001)), n.y.div(max(long, 0.001)), n.z.div(max(deep, 0.001)))) as Vec3,
    spot: vec2(at.x.mul(n.z).sub(at.z.mul(n.x)).add(.5), at.y.add(.5)) as Vec2,
  };
}

/** `ringOf` says which corner of the footprint it is, at which end, and what of the part it is on. */
function footprinted(wide: Float, deep: Float, long: Float): Corner {
  const place = positionGeometry, kind = normalGeometry, goes = attribute('partGoes', 'vec4') as Vec4;
  const point = (n: Float) => footprints.load(ivec2(int(goes.x.mod(SIDE).mul(POINTS).add(n).add(.5)), int(floor(goes.x.div(SIDE)).add(.5)))) as unknown as Vec4;
  const first = point(place.x as Float).toVar() as unknown as Vec4, next = point(kind.z as Float).toVar() as unknown as Vec4;
  const spot = mix(first.xy, next.xy, place.z) as Vec2, taper = mix(goes.y, goes.z, place.y.add(.5)), round = goes.x.lessThan(CIRCLES.length);
  const edge = next.xy.sub(first.xy).mul(vec2(wide, deep)).toVar() as unknown as Vec2, out = spot.div(max(spot.length(), 0.0001)) as Vec2;
  // A drum is smooth, and leans up where it grows narrower. Anything else has edges.
  const side = select(round, vec3(out.x, goes.y.sub(goes.z).mul(wide).div(2).div(long), out.y), vec3(edge.y.negate(), 0, edge.x)) as Vec3;
  const run = first.z.add(first.w.mul(place.z)).toVar() as unknown as Float;
  return {
    at: vec3(spot.x.mul(taper), place.y, spot.y.mul(taper)) as Vec3,
    faces: select(kind.x.greaterThan(.5), side.div(max(side.length(), 0.0001)), vec3(0, kind.y, 0)) as Vec3,
    spot: vec2(select(round, run.div(2 * Math.PI), place.z), place.y.add(.5)) as Vec2,
    run: run.mul(goes.w) as Float,
  };
}

/** What goes around a footprint with so many corners: its sides and its two ends. A corner says which of the footprint's it is, its height, and whether it is the next one along instead; and whether it is on a side or on which end, and which the next one is. */
function ringOf(corners: number): THREE.BufferGeometry {
  const position: number[] = [], normal: number[] = [], index: number[] = [];
  for (let i = 0; i < corners; i++) {
    const at = position.length / 3;
    for (const [end, y] of [[0, -.5], [1, -.5], [1, .5], [0, .5]]) { position.push(i, y, end); normal.push(1, 0, (i + 1) % corners); }
    index.push(at, at + 1, at + 2, at, at + 2, at + 3);
  }
  for (const y of [.5, -.5]) {
    const at = position.length / 3;
    for (let i = 0; i < corners; i++) { position.push(i, y, 0); normal.push(0, y * 2, i); }
    for (let i = 1; i < corners - 1; i++) index.push(at, at + (y > 0 ? i : i + 1), at + (y > 0 ? i + 1 : i));
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(normal, 3));
  geometry.setIndex(index);
  return geometry;
}

const SOLIDS: readonly THREE.BufferGeometry[] = [new THREE.BoxGeometry(), ringOf(8), ringOf(16), new THREE.SphereGeometry(.5, 8, 6), new THREE.SphereGeometry(.5, 16, 10), new THREE.BoxGeometry()];

export type PartsMesh = THREE.Mesh<THREE.InstancedBufferGeometry>;
export interface Drawn { form: number; mesh: PartsMesh; under: PartsMesh; buffer: THREE.InstancedInterleavedBuffer }

/** Room for so many parts of a form as something in the scene: what stands, and what the ground mirrors of it, which is less. */
export function partsMesh(form: number, room: number, material: THREE.Material): Drawn {
  const { numbers } = FORMS[form], names = namesOf(FORMS[form]), buffer = new THREE.InstancedInterleavedBuffer(new Float32Array(room * numbers), numbers);
  const half = (mirrored: boolean): PartsMesh => {
    const geometry = reflected(SOLIDS[form % MOVES]), count = geometry.index!.count / 2;
    geometry.setDrawRange(mirrored ? count : 0, count);
    for (let i = 0; i < numbers / 4; i++) geometry.setAttribute(names[i], new THREE.InterleavedBufferAttribute(buffer, 4, i * 4));
    geometry.instanceCount = room;
    const mesh = new THREE.Mesh(geometry, material);
    mesh.name = mirrored ? 'Building parts in the ground' : 'Building parts';
    mesh.userData.grown = 1;
    mesh.frustumCulled = mesh.matrixAutoUpdate = false;
    return mesh;
  };
  return { form, mesh: half(false), under: half(true), buffer };
}
