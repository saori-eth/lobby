// What mounts are written with: a skin over rows of places, whose edges are sharp where it turns sharply and smooth elsewhere (`FormWriter.grid`),
// a flat lid, and the two shapes that most of a machine is made of, a section along a bend (`bent`) and a profile turned about an axis (`turned`).
//
// THERE ARE FEW TRIANGLES TO SPEND, and they are for the outline: what is round is round by its normals, what lies inside of something
// else is not written, and what is small is a darker corner (`occlude`). A mesh has what an avatar's has, and each corner follows one joint.
import * as THREE from 'three';
import { GLOW, MeshWriter } from './AvatarWriter';
import { kindOf, type Finish } from './MountFinish';

export type Place = readonly [x: number, y: number, z: number];
export type Pair = readonly [number, number];
/** What a face is made of: a finish and a colour. `glow` is light. */
export type Coat = readonly [finish: Finish | 'glow', dye: number];

export const plus = (a: Place, b: Place, by = 1): Place => [a[0] + b[0] * by, a[1] + b[1] * by, a[2] + b[2] * by];
export const minus = (a: Place, b: Place): Place => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const dot = (a: Place, b: Place): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a: Place, b: Place): Place => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const long = (a: Place): number => Math.hypot(a[0], a[1], a[2]);
export const unit = (a: Place): Place => {
  const by = 1 / (long(a) || 1);
  return [a[0] * by, a[1] * by, a[2] * by];
};
export const middle = (row: readonly Place[]): Place => {
  const sum = row.reduce<Place>((all, at) => plus(all, at), [0, 0, 0]);
  return [sum[0] / row.length, sum[1] / row.length, sum[2] / row.length];
};
/** A round thing of few sides is thinner than it should be from most of them. This much makes up for it. */
const swell = (sides: number) => 2 / (1 + Math.cos(Math.PI / sides));

/** How a grid is closed, and where it has edges. */
export interface Grid {
  /** Its rows are rings. */
  around?: boolean;
  /** Faces that meet at less than so many degrees go over into each other. */
  soft?: number;
  /** The places in a row at which there is an edge however little it turns. */
  hard?: readonly number[];
  /** What each face is made of, if not of what is worn. None leaves it out. */
  wear?: (row: number, column: number) => Coat | undefined;
}

const at = new THREE.Vector3(), facing = new THREE.Vector3();

export class FormWriter extends MeshWriter {
  #coat: Coat = ['paint', 0];
  #joint = 0;

  /** What is written from here on is made of this, and goes with this joint. */
  wear(joint: number, ...coat: Coat): void {
    this.#joint = joint;
    this.#coat = coat;
  }

  protected corner(place: Place, normal: Place, [finish, dye]: Coat = this.#coat): number {
    return this.add(at.set(...place), facing.set(...normal), dye, this.#joint, 1, finish === 'glow' ? GLOW : kindOf(finish));
  }

  /** Is told of the corner `index` of a grid as it is written. The last column of what is closed around comes after the others, and stands where the first one does. */
  protected wrote(_index: number, _row: number, _column: number): void {}

  /**
   * A skin over rows of as many places each, whose light is worked out from how it lies. Its faces look away from the middle of it
   * all, be it closed or a sheet that is bent around something.
   */
  grid(rows: readonly (readonly Place[])[], { around = false, soft = 50, hard = [], wear }: Grid = {}): void {
    const tall = rows.length, wide = rows[0].length, across = around ? wide : wide - 1, low = Math.cos((soft * Math.PI) / 180);
    const faces: Place[] = [], areas: number[] = [];
    let out = 0;
    for (let i = 0; i + 1 < tall; i++) {
      const center = plus(middle(rows[i]), middle(rows[i + 1]));
      for (let j = 0; j < across; j++) {
        const k = (j + 1) % wide, [a, b, c, d] = [rows[i][j], rows[i][k], rows[i + 1][k], rows[i + 1][j]];
        const by = cross(minus(c, a), minus(d, b)), area = long(by);
        faces.push(area > 1e-12 ? [by[0] / area, by[1] / area, by[2] / area] : [0, 0, 0]);
        areas.push(area);
        out += dot(by, minus(plus(a, c), center));
      }
    }
    const turns = out < 0 ? -1 : 1, made = new Map<number, [normal: Place, dye: number, index: number][]>();
    const corner = (i: number, j: number, face: number, coat: Coat): number => {
      const own = faces[face], edge = hard.includes(j % wide);
      let sum: Place = [0, 0, 0];
      for (const di of [-1, 0]) for (const dj of [-1, 0]) {
        const row = i + di, column = around ? (j + dj + wide) % wide : j + dj;
        if (row < 0 || row >= tall - 1 || column < 0 || column >= across || (edge && column !== face % across)) continue;
        const other = row * across + column;
        if (dot(faces[other], own) > low) sum = plus(sum, faces[other], areas[other]);
      }
      const normal = unit(sum), key = i * (wide + 1) + j, there = made.get(key) ?? [];
      const same = there.find(([was, dye]) => dye === coat[1] && dot(was, normal) > 0.999);
      if (same) return same[2];
      const index = this.corner(rows[i][j % wide], turns < 0 ? [-normal[0], -normal[1], -normal[2]] : normal, coat);
      this.wrote(index, i, j);
      there.push([normal, coat[1], index]);
      made.set(key, there);
      return index;
    };
    const three = (p: number, q: number, r: number) => (turns < 0 ? this.triangle(p, r, q) : this.triangle(p, q, r));
    for (let i = 0; i + 1 < tall; i++) for (let j = 0; j < across; j++) {
      const face = i * across + j, coat = wear ? wear(i, j) : this.#coat, k = (j + 1) % wide;
      if (!coat || areas[face] <= 1e-12) continue;
      const [a, b, c, d] = [corner(i, j, face, coat), corner(i, j + 1, face, coat), corner(i + 1, j + 1, face, coat), corner(i + 1, j, face, coat)];
      // Two that stand at one place make a face of three sides, and any other is cut along its shorter way across.
      const [below, above] = [long(minus(rows[i][j], rows[i][k])) < 1e-6, long(minus(rows[i + 1][j], rows[i + 1][k])) < 1e-6];
      const first = below || (!above && long(minus(rows[i][j], rows[i + 1][k])) <= long(minus(rows[i][k], rows[i + 1][j])));
      if (!below) three(a, b, first ? c : d);
      if (!above) three(first ? a : b, c, d);
    }
  }

  /** A flat lid on `rim`, none of whose corners lean in. It faces the way `out`. */
  lid(rim: readonly Place[], out: Place, coat?: Coat): void {
    const count = rim.length, turn = dot(cross(minus(rim[1], rim[0]), minus(rim[2], rim[0])), out) < 0;
    const spots = rim.map((place, i) => {
      const index = this.corner(place, unit(out), coat);
      this.wrote(index, i, -1);
      return index;
    });
    // From side to side, for none of them to be a sliver.
    for (let low = 0, high = count - 1; high - low > 1;) {
      const next = low + 1, three = [spots[low], spots[next], spots[high]];
      if (turn) three.reverse();
      this.triangle(three[0], three[1], three[2]);
      low = next;
      if (high - low < 2) break;
      const more = [spots[low], spots[high - 1], spots[high]];
      if (turn) more.reverse();
      this.triangle(more[0], more[1], more[2]);
      high--;
    }
  }
}

/** A place on a bend, with how wide the section is there to its side and up, in half. */
export type Knot = readonly [x: number, y: number, z: number, wide: number, high?: number];

/** The rows of a section along the bend through `knots`: a pipe, or a bar with edges (`square`). `up` is where its height goes. */
export function bent(knots: readonly Knot[], sides = 4, { square = false, up = [0, 1, 0] }: { square?: boolean; up?: Place } = {}): Place[][] {
  const by = square ? 1 : swell(sides), ring = Array.from({ length: sides }, (_, i): Pair => {
    const angle = ((i + 0.5) / sides) * Math.PI * 2, [x, y] = [Math.cos(angle), Math.sin(angle)];
    return square ? [Math.sign(x), Math.sign(y)] : [x * by, y * by];
  });
  const place = ([x, y, z]: Knot): Place => [x, y, z];
  let height = up;
  return knots.map((here, i) => {
    const ahead = unit(minus(place(knots[Math.min(knots.length - 1, i + 1)]), place(knots[Math.max(0, i - 1)])));
    // What was up a moment ago still is, but at a right angle to the way.
    const side = unit(cross(ahead, height));
    height = unit(cross(side, ahead));
    return ring.map(([a, b]) => plus(plus(place(here), side, a * here[3]), height, b * (here[4] ?? here[3])));
  });
}

/** The rows of `profile`, each so far out from the axis and so far along it from `from`, turned about `axis`. */
export function turned(from: Place, axis: Place, profile: readonly Pair[], sides: number): Place[][] {
  const ahead = unit(axis), side = unit(Math.abs(ahead[1]) > 0.95 ? cross(ahead, [0, 0, 1]) : cross(ahead, [0, 1, 0])), high = cross(side, ahead), by = swell(sides);
  return profile.map(([out, along]) => Array.from({ length: sides }, (_, i): Place => {
    const angle = ((i + 0.5) / sides) * Math.PI * 2;
    return plus(plus(plus(from, side, Math.cos(angle) * out * by), high, Math.sin(angle) * out * by), ahead, along);
  }));
}

/** The size of a cell in which something is or is not, in metres, how many of them light is followed through, and how many are left free around it all. */
const CELL = 0.02, FAR = 11, SPARE = FAR + 3;
/** The ways that light comes from, spread evenly. */
const RAYS = 30, WAYS = Array.from({ length: RAYS }, (_, i): Place => {
  const y = 1 - (2 * i + 1) / RAYS, out = Math.sqrt(1 - y * y), angle = i * 2.39996;
  return [Math.cos(angle) * out, y, Math.sin(angle) * out];
});
/** What light that is stopped after so many cells still counts for. */
const PAST = Array.from({ length: FAR + 1 }, (_, step) => ((step - 1) / FAR) ** 1.5);

/**
 * Darkens a mesh in its corners: from each of its places light is followed for some 20 cm, through cells that something is in or not. What `turns` goes
 * with throws a shadow and gets none but its own, and what glows does neither.
 */
export function occlude(geometry: THREE.BufferGeometry, turns: (joint: number) => boolean): void {
  const { position, normal, surface, skinIndex } = geometry.attributes, index = geometry.index!.array, p = position.array, n = normal.array;
  const { min, max } = new THREE.Box3().setFromBufferAttribute(position as THREE.BufferAttribute), by = 1 / CELL;
  const [wide, tall, deep] = [max.x - min.x, max.y - min.y, max.z - min.z].map((far) => Math.ceil(far * by) + SPARE * 2), cells = new Uint8Array(wide * tall * deep);
  // From metres to cells, with the spare ones before. 1 is what stands still, 2 is what turns.
  const [ox, oy, oz] = [min.x, min.y, min.z].map((from) => SPARE - from * by), mark = (i: number) => (turns(skinIndex.getX(i)) ? 2 : 1);
  for (let t = 0; t < index.length; t += 3) {
    if (surface.getX(index[t]) === GLOW) continue;
    const [a, b, c] = [0, 1, 2].map((k): Place => [p[index[t + k] * 3], p[index[t + k] * 3 + 1], p[index[t + k] * 3 + 2]]), [u, v] = [minus(b, a), minus(c, a)], what = mark(index[t]);
    const steps = Math.min(120, Math.ceil(Math.max(long(u), long(v), long(minus(c, b))) * by * 1.25));
    for (let i = 0; i <= steps; i++) for (let j = 0; j <= steps - i; j++) {
      const s = i / steps, r = j / steps;
      cells[((((a[2] + u[2] * s + v[2] * r) * by + oz) | 0) * tall + (((a[1] + u[1] * s + v[1] * r) * by + oy) | 0)) * wide + (((a[0] + u[0] * s + v[0] * r) * by + ox) | 0)] |= what;
    }
  }
  for (let i = 0; i < position.count; i++) {
    if (surface.getX(i) === GLOW) continue;
    const at = i * 3, [nx, ny, nz] = [n[at], n[at + 1], n[at + 2]], sees = mark(i) === 2 ? 2 : 3;
    // It begins clear of the surface itself.
    const [sx, sy, sz] = [p[at] * by + ox + nx * 1.1, p[at + 1] * by + oy + ny * 1.1, p[at + 2] * by + oz + nz * 1.1];
    let open = 0, all = 0;
    for (const [wx, wy, wz] of WAYS) {
      const faces = wx * nx + wy * ny + wz * nz;
      if (faces < 0.12) continue;
      all += faces;
      let step = 1;
      while (step <= FAR && !(cells[(((sz + wz * step) | 0) * tall + ((sy + wy * step) | 0)) * wide + ((sx + wx * step) | 0)] & sees)) step++;
      open += step > FAR ? faces : faces * PAST[step];
    }
    surface.setY(i, surface.getY(i) * (0.12 + 0.88 * (open / all) ** 0.9));
  }
}
