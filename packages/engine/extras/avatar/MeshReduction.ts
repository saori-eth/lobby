// A mesh of fewer triangles that looks the same from afar, for the crowd's batches: of an avatar (./AvatarBatches) and of a mount
// (./MountBatches). One edge after the other is drawn together to a point, always the one that takes the surface least far from
// where it was. How far that is, each corner knows by the sum of the planes it has been part of.
//
// WHAT IS THIN would be the first to go by that: a bar comes together to a line for as little as it is thick, and then there is nothing of it, from however far
// one looks. A mount is made of many pieces, some of them bars, so of one that is to keep them (`thin`) every piece counts by itself (`weigh`). What glows
// counts for more still.
//
// Every corner follows one joint, so only corners of the same joint come together: all of it still bends where it did. Each corner of
// what is left keeps the surface and the joint that it had. Its dye goes along with it, for that may be a place in a picture: where two corners
// of a face come together, it is what it was at that spot of the edge between them.
//
// It takes longer than a picture has, so it is done a little in each one, and whoever asks has none until it is done.
import * as THREE from 'three';
import { GLOW } from './AvatarWriter';

/** An edge that is an end of the mesh, or where its dye changes, is held this much harder than a face. */
const BORDER = 4;
/** The same for one that is to keep what is thin: what it has around each of its many pieces of a picture takes no more than its shape does. */
const SEAM = 1;
/** What goes less than this around, in metres, counts for more, by the square of how much less it is. */
const THIN = 0.15;
/** What glows counts for this many times as much: it is seen from the farthest, and most of it is small. */
const BRIGHT = 20;
/** How far a face may turn over as a corner of it moves, as the cosine. */
const TURN = 0.2;
/** Edges to go through before the time is looked at. */
const STRIDE = 32;

type Work = Generator<void, THREE.BufferGeometry>;
/** What came of a mesh with the dyes it had then. */
interface Made { version: number; simple?: THREE.BufferGeometry }
const made = new WeakMap<THREE.BufferGeometry, Made>();
let waiting: { geometry: THREE.BufferGeometry; into: Made; work: Work }[] = [];

/**
 * `geometry` with at most `triangles` triangles, or undefined while it is worked out, which it is again once its dyes have changed. Ask for
 * one number for each alone, and either always or never to keep what is `thin` in it.
 */
export function reduced(geometry: THREE.BufferGeometry, triangles: number, thin = false): THREE.BufferGeometry | undefined {
  const { version } = geometry.attributes.dye as THREE.BufferAttribute, last = made.get(geometry);
  if (last?.version === version) return last.simple;
  const into: Made = { version };
  made.set(geometry, into);
  waiting = [...waiting.filter((one) => one.geometry !== geometry), { geometry, into, work: reduce(geometry, triangles, thin) }];
  // The small ones first: they take the least time for each triangle that is saved.
  waiting.sort((a, b) => cornersOf(a.geometry) - cornersOf(b.geometry));
  return;
}

/** Goes on for some `milliseconds` with those that were asked for, one after the other. */
export function reduceFor(milliseconds: number): void {
  if (!waiting.length) return;
  const until = performance.now() + milliseconds;
  while (waiting.length && performance.now() < until) {
    const [{ into, work }] = waiting, { done, value } = work.next();
    if (!done) continue;
    into.simple = value as THREE.BufferGeometry;
    waiting.shift();
  }
}

const cornersOf = ({ index, attributes: { position } }: THREE.BufferGeometry) => index?.count ?? position.count;

/** Edges by what drawing them together costs, the cheapest first: four numbers each, the cost, its two points and when that was so. */
class Heap {
  readonly #items: number[] = [];

  push(cost: number, a: number, b: number, stamp: number): void {
    const items = this.#items;
    let i = items.length;
    items.length += 4;
    while (i) {
      const up = ((i / 4 - 1) >> 1) * 4;
      if (items[up] <= cost) break;
      for (let n = 0; n < 4; n++) items[i + n] = items[up + n];
      i = up;
    }
    items[i] = cost; items[i + 1] = a; items[i + 2] = b; items[i + 3] = stamp;
  }

  /** Takes the cheapest off into `out`. */
  pop(out: number[]): boolean {
    const items = this.#items, end = items.length - 4;
    if (end < 0) return false;
    for (let n = 0; n < 4; n++) out[n] = items[n];
    const cost = items[end];
    let i = 0;
    for (;;) {
      let next = i * 2 + 4;
      if (next >= end) break;
      if (next + 4 < end && items[next + 4] < items[next]) next += 4;
      if (items[next] >= cost) break;
      for (let n = 0; n < 4; n++) items[i + n] = items[next + n];
      i = next;
    }
    for (let n = 0; n < 4; n++) items[i + n] = items[end + n];
    items.length = end;
    return true;
  }
}

function* reduce(geometry: THREE.BufferGeometry, most: number, thin: boolean): Work {
  const { index, attributes } = geometry, { position, skinIndex, dye, surface } = attributes;
  const total = cornersOf(geometry), corners = new Uint32Array(total), at = new Uint32Array(total), dyes = new Float32Array(total * 3);

  // Corners at one place that follow one joint are one point.
  const places = new Map<string, number>(), points: number[] = [], joints: number[] = [];
  for (let i = 0; i < total; i++) {
    const v = (corners[i] = index ? index.getX(i) : i), joint = skinIndex.getX(v), x = position.getX(v), y = position.getY(v), z = position.getZ(v);
    const key = `${joint},${Math.round(x * 5000)},${Math.round(y * 5000)},${Math.round(z * 5000)}`;
    let point = places.get(key);
    if (point === undefined) {
      places.set(key, (point = joints.length));
      points.push(x, y, z);
      joints.push(joint);
    }
    at[i] = point;
    for (let c = 0; c < 3; c++) dyes[i * 3 + c] = dye.getComponent(v, c);
    if (i % 512 === 511) yield;
  }
  const count = joints.length, planes = new Float64Array(count * 10), stamps = new Float64Array(count);
  const faces: number[][] = Array.from({ length: count }, () => []), dead = new Uint8Array(total / 3);

  /** How much more than its surface what is at a point counts for. */
  const heavy = new Float64Array(count).fill(1), border = thin ? SEAM : BORDER;
  /** Adds the plane through a point, `weight` strong, to what that point knows. */
  const learn = (point: number, x: number, y: number, z: number, weight: number) => {
    const w = -(x * points[point * 3] + y * points[point * 3 + 1] + z * points[point * 3 + 2]), q = point * 10;
    planes[q] += weight * x * x; planes[q + 1] += weight * x * y; planes[q + 2] += weight * x * z; planes[q + 3] += weight * x * w;
    planes[q + 4] += weight * y * y; planes[q + 5] += weight * y * z; planes[q + 6] += weight * y * w;
    planes[q + 7] += weight * z * z; planes[q + 8] += weight * z * w; planes[q + 9] += weight * w * w;
  };
  const faced = [0, 0, 0], turned = [0, 0, 0], to = [0, 0, 0], corner = [0, 0, 0, 0, 0, 0, 0, 0, 0];
  /** The normal of a face into `out`, with its point `moved` at `to`, and how long that is: twice its area. */
  const facing = (face: number, moved: number, out: number[]): number => {
    for (let i = 0; i < 3; i++) for (let n = 0; n < 3; n++) corner[i * 3 + n] = at[face * 3 + i] === moved ? to[n] : points[at[face * 3 + i] * 3 + n];
    const [ax, ay, az, bx, by, bz, cx, cy, cz] = corner, ux = bx - ax, uy = by - ay, uz = bz - az, vx = cx - ax, vy = cy - ay, vz = cz - az;
    out[0] = uy * vz - uz * vy; out[1] = uz * vx - ux * vz; out[2] = ux * vy - uy * vx;
    return Math.hypot(out[0], out[1], out[2]);
  };

  /**
   * Has each piece, which is what hangs together, count for how long it is by how little there is around it. A step that takes a surface so far from where it
   * was is seen all along the piece, and the planes know only how much surface that is, which is little on a bar.
   */
  function* weigh(): Generator<void> {
    const next = Int32Array.from({ length: count }, (_, i) => i), first = (i: number): number => { while (next[i] !== i) i = next[i] = next[next[i]]; return i; };
    for (let i = 0; i < total; i += 3) {
      next[first(at[i + 1])] = next[first(at[i + 2])] = first(at[i]);
      if (i % 1536 === 1533) yield;
    }
    const pieces = new Map<number, { area: number; bright: number; low: number[]; high: number[] }>();
    for (let i = 0; i < total; i++) {
      const at0 = first(at[i]), piece = pieces.get(at0) ?? { area: 0, bright: 1, low: [Infinity, Infinity, Infinity], high: [-Infinity, -Infinity, -Infinity] };
      pieces.set(at0, piece);
      if (i % 3 === 0) piece.area += facing(i / 3, -1, faced) / 2;
      if (surface.getX(corners[i]) === GLOW) piece.bright = BRIGHT;
      for (let n = 0; n < 3; n++) {
        const place = points[at[i] * 3 + n];
        piece.low[n] = Math.min(piece.low[n], place);
        piece.high[n] = Math.max(piece.high[n], place);
      }
      if (i % 512 === 511) yield;
    }
    for (let i = 0; i < count; i++) {
      const { area, bright, low, high } = pieces.get(first(i))!, long = Math.hypot(high[0] - low[0], high[1] - low[1], high[2] - low[2]), around = Math.max(area, 1e-6) / Math.max(long, 1e-3);
      heavy[i] = bright * (long / around) * Math.max(1, THIN / around) ** 2;
    }
    yield;
  }
  if (thin) yield* weigh();

  // Which faces an edge is between: the first two, and how many.
  const sides = new Map<number, [number, number, number]>();
  let alive = 0;
  for (let face = 0; face * 3 < total; face++) {
    const a = at[face * 3], b = at[face * 3 + 1], c = at[face * 3 + 2], area = facing(face, -1, faced);
    if (a === b || b === c || a === c || area < 1e-10) {
      dead[face] = 1;
      continue;
    }
    alive++;
    for (const point of [a, b, c]) {
      faces[point].push(face);
      learn(point, faced[0] / area, faced[1] / area, faced[2] / area, area * heavy[point]);
    }
    for (const [p, q] of [[a, b], [b, c], [c, a]]) {
      const key = Math.min(p, q) * count + Math.max(p, q), side = sides.get(key);
      if (!side) sides.set(key, [face, -1, 1]);
      else if (++side[2] === 2) side[1] = face;
    }
    if (face % 256 === 255) yield;
  }
  /** Which corner of a face is at a point that it has. */
  const cornerAt = (face: number, point: number) => (at[face * 3] === point ? face * 3 : at[face * 3 + 1] === point ? face * 3 + 1 : face * 3 + 2);
  const sameDye = (i: number, k: number) => dyes[i * 3] === dyes[k * 3] && dyes[i * 3 + 1] === dyes[k * 3 + 1] && dyes[i * 3 + 2] === dyes[k * 3 + 2];
  /** Whether two faces go over into each other at two points that both have. */
  const alike = (one: number, other: number, a: number, b: number) => surface.getX(corners[one * 3]) === surface.getX(corners[other * 3])
    && sameDye(cornerAt(one, a), cornerAt(other, a)) && sameDye(cornerAt(one, b), cornerAt(other, b));
  let done = 0;
  for (const [key, [one, other, among]] of sides) {
    if (++done % 256 === 0) yield;
    const a = Math.floor(key / count), b = key % count;
    if (among === 2 && alike(one, other, a, b)) continue;
    const x = points[b * 3] - points[a * 3], y = points[b * 3 + 1] - points[a * 3 + 1], z = points[b * 3 + 2] - points[a * 3 + 2];
    facing(one, -1, faced);
    const [nx, ny, nz] = faced, px = ny * z - nz * y, py = nz * x - nx * z, pz = nx * y - ny * x, long = Math.hypot(px, py, pz);
    if (long < 1e-9) continue;
    for (const point of [a, b]) learn(point, px / long, py / long, pz / long, border * heavy[point] * (x * x + y * y + z * z));
  }
  yield;

  const sum = new Float64Array(10);
  const strays = (x: number, y: number, z: number) => sum[0] * x * x + sum[4] * y * y + sum[7] * z * z + sum[9]
    + 2 * (sum[1] * x * y + sum[2] * x * z + sum[5] * y * z + sum[3] * x + sum[6] * y + sum[8] * z);
  /** How far `to` is from the first of two points to the second, from 0 to 1. */
  let share = 0;
  /** Finds where two points come together best, which is `to`, and what it costs. Of what costs nothing the short edges are first. */
  const meet = (a: number, b: number): number => {
    for (let i = 0; i < 10; i++) sum[i] = planes[a * 10 + i] + planes[b * 10 + i];
    const ax = points[a * 3], ay = points[a * 3 + 1], az = points[a * 3 + 2], bx = points[b * 3], by = points[b * 3 + 1], bz = points[b * 3 + 2];
    const first = strays(ax, ay, az), second = strays(bx, by, bz), between = strays((ax + bx) / 2, (ay + by) / 2, (az + bz) / 2);
    const least = Math.min(first, second, between);
    share = least === first ? 0 : least === second ? 1 : 0.5;
    to[0] = ax + (bx - ax) * share; to[1] = ay + (by - ay) * share; to[2] = az + (bz - az) * share;
    return Math.max(0, least) + 1e-6 * ((ax - bx) ** 2 + (ay - by) ** 2 + (az - bz) ** 2);
  };
  const heap = new Heap(), next = [0, 0, 0, 0];
  const offer = (a: number, b: number) => {
    if (joints[a] === joints[b]) heap.push(meet(a, b), a, b, stamps[a] + stamps[b]);
  };
  for (const key of sides.keys()) {
    offer(Math.floor(key / count), key % count);
    if (++done % 512 === 0) yield;
  }

  const has = (face: number, point: number) => at[face * 3] === point || at[face * 3 + 1] === point || at[face * 3 + 2] === point;
  /** Whether a face of `point` would turn over if it and `other` came together. */
  const flips = (point: number, other: number) => {
    for (const face of faces[point]) {
      if (dead[face] || has(face, other)) continue;
      const was = facing(face, -1, faced), is = facing(face, point, turned);
      if (faced[0] * turned[0] + faced[1] * turned[1] + faced[2] * turned[2] < TURN * was * is) return true;
    }
    return false;
  };
  const was = [0, 0, 0], is = [0, 0, 0];
  /** Has the dyes at two points that come together be what they are at `share` between them, on each side of the edge. */
  const blend = (a: number, b: number) => {
    for (const face of faces[a]) {
      if (dead[face] || !has(face, b)) continue;
      const i = cornerAt(face, a), k = cornerAt(face, b);
      if (sameDye(i, k)) continue;
      for (let c = 0; c < 3; c++) {
        was[c] = dyes[i * 3 + c];
        is[c] = dyes[k * 3 + c];
      }
      for (const [point, old] of [[a, was], [b, is]] as const) for (const one of faces[point]) {
        const i = cornerAt(one, point) * 3;
        // What has another dye there is on another picture, or another part of one.
        if (!dead[one] && dyes[i] === old[0] && dyes[i + 1] === old[1] && dyes[i + 2] === old[2]) for (let c = 0; c < 3; c++) dyes[i + c] = was[c] + (is[c] - was[c]) * share;
      }
    }
  };
  while (alive > most && heap.pop(next)) {
    if (++done % STRIDE === 0) yield;
    const a = next[1], b = next[2];
    // One of the two has moved since, or is gone, and what is there now has been offered again.
    if (stamps[a] + stamps[b] !== next[3]) continue;
    meet(a, b);
    if (flips(a, b) || flips(b, a)) continue;
    blend(a, b);
    for (let n = 0; n < 3; n++) points[b * 3 + n] = to[n];
    for (let n = 0; n < 10; n++) planes[b * 10 + n] += planes[a * 10 + n];
    for (const face of faces[a]) {
      if (dead[face]) continue;
      if (has(face, b)) {
        dead[face] = 1;
        alive--;
      } else {
        for (let i = 0; i < 3; i++) if (at[face * 3 + i] === a) at[face * 3 + i] = b;
        faces[b].push(face);
      }
    }
    faces[a] = [];
    faces[b] = faces[b].filter((face) => !dead[face]);
    stamps[a] = NaN;
    stamps[b]++;
    const around = new Set<number>();
    for (const face of faces[b]) for (let i = 0; i < 3; i++) if (at[face * 3 + i] !== b) around.add(at[face * 3 + i]);
    for (const point of around) offer(point, b);
  }
  yield;

  let left: number[] = [];
  for (let face = 0; face < dead.length; face++) if (!dead[face]) left.push(face);
  // What is made of many small pieces has nothing left to draw together. The smallest go.
  if (left.length > most) {
    const sized = left.map((face) => [face, facing(face, -1, faced) * heavy[at[face * 3]]]).sort((a, b) => b[1] - a[1]);
    left = sized.slice(0, most).map(([face]) => face);
  }
  return written(geometry, left, corners, at, points, dyes);
}

/** The mesh of the faces that are left. */
function written(geometry: THREE.BufferGeometry, left: number[], corners: Uint32Array, at: Uint32Array, points: number[], dyes: Float32Array): THREE.BufferGeometry {
  const out = new THREE.BufferGeometry(), kept = left.flatMap((face) => [face * 3, face * 3 + 1, face * 3 + 2]);
  for (const [name, from] of Object.entries(geometry.attributes)) {
    const to = new THREE.BufferAttribute(new Float32Array(kept.length * from.itemSize), from.itemSize);
    kept.forEach((corner, i) => { for (let c = 0; c < from.itemSize; c++) to.setComponent(i, c, from.getComponent(corners[corner], c)); });
    out.setAttribute(name, to);
  }
  const { normal } = geometry.attributes, { position: places, normal: faces, dye } = out.attributes, [a, b, c, n] = Array.from({ length: 4 }, () => new THREE.Vector3());
  const facing = (from: THREE.BufferAttribute | THREE.InterleavedBufferAttribute, v: number[]) =>
    a.fromBufferAttribute(from, v[0]).sub(c.fromBufferAttribute(from, v[2])).cross(b.fromBufferAttribute(from, v[1]).sub(c)).normalize().clone();
  for (let i = 0; i < kept.length; i += 3) {
    const now = [i, i + 1, i + 2], then = now.map((one) => corners[kept[one]]);
    const was = facing(geometry.attributes.position, then);
    for (const one of now) {
      places.setXYZ(one, points[at[kept[one]] * 3], points[at[kept[one]] * 3 + 1], points[at[kept[one]] * 3 + 2]);
      dye.setXYZ(one, dyes[kept[one] * 3], dyes[kept[one] * 3 + 1], dyes[kept[one] * 3 + 2]);
    }
    const is = facing(places, now);
    // A face that was flat is flat again, and one that was part of something round still is. One that has become a line keeps what it had.
    if (is.lengthSq() > 0.5) now.forEach((one, k) => { if (n.fromBufferAttribute(normal, then[k]).dot(was) > 0.99) faces.setXYZ(one, is.x, is.y, is.z); });
  }
  return out.setIndex(kept.map((_, i) => i));
}
