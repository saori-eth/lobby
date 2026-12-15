// Writes a mesh vertex by vertex. There are no model files: an avatar is code that calls this.
// The base humanoid (base.ts) is written with it, and it is what a generated avatar is written with.
//
// A shape is drawn with four calls: a loft through cross-sections, an oval, a flat patch and a ribbon.
// Every vertex carries where it is, which way it faces, its colour, what kind of surface it is, a baked
// shade, and the one or two joints it follows. One shader (material.ts) paints every surface from those.
//
// Everything is in bind space (see skeleton.ts): metres, T-pose, facing −Z.
//
// The four calls are adapted from the `Pattern` class of swing (MIT licence, Copyright (c) 2026 Thompson
// Labs LLC).

import * as THREE from 'three';

/** The joint a vertex follows: one joint, or `[a, b, t]` for a blend that is `t` of the way from a to b. */
export type Binding = number | readonly [number, number, number];
/** A binding, or a function that gives one from where the vertex is, so that weights follow from position. */
export type Joint = Binding | ((p: THREE.Vector3) => Binding);

/** Kinds of surface. */
export const MATTE = 0;
/** Unlit and bright: screens, lights, trim that should read in the dark. */
export const GLOW = 1;
/** A shadow with a lit edge: dark where it faces the viewer and its own colour where it turns away. The base humanoid is this. */
export const SPIRIT = 2;

/**
 * One horizontal cross-section of a loft: its height, half-width and half-depth, then how far its
 * centre is moved along z (negative is forward) and x, and a shade from 0 to 1 baked into it. A
 * darker row reads as a fold or a hem without any geometry.
 */
export type Row = readonly [y: number, halfWidth: number, halfDepth?: number, z?: number, x?: number, shade?: number];

/** A point of a loft, handed to `shape` to be nudged before it is written. */
export class LoftPoint extends THREE.Vector3 {
  shade = 1;
  /** Set to give this point a colour other than the loft's. */
  dye?: number;
}

export interface LoftOptions {
  /**
   * How square the cross-section is: 2 is an ellipse, larger is a box with rounder or sharper
   * corners (a superellipse).
   */
  round?: number;
  /** Whether the ends are closed. Both are by default. */
  top?: boolean;
  bottom?: boolean;
  kind?: number;
  /** Called for every point, to move it or change its shade or colour: `sin` and `cos` say where on the ring it is (cos −1 is the front). */
  shape?: (p: LoftPoint, row: number, sin: number, cos: number) => void;
}

const along = new THREE.Vector3();
const across = new THREE.Vector3();
const scratch = new THREE.Vector3();
const linear = new THREE.Color();

export class MeshWriter {
  private positions: number[] = [];
  private normals: number[] = [];
  private dyes: number[] = [];
  private surfaces: number[] = [];
  private skinIndices: number[] = [];
  private skinWeights: number[] = [];
  private indices: number[] = [];
  private count = 0;
  private matrix: THREE.Matrix4 | null = null;
  private readonly turn = new THREE.Matrix3();

  /**
   * Writes one vertex and returns its number. `dye` is a colour as 0xRRGGBB. `shade` darkens it
   * (1 leaves it alone): bake occlusion and folds here.
   */
  add(p: THREE.Vector3, n: THREE.Vector3, dye: number, joint: Joint, shade = 1, kind = MATTE): number {
    const position = scratch.copy(p);
    const normal = across.copy(n);
    if (this.matrix) {
      position.applyMatrix4(this.matrix);
      normal.applyMatrix3(this.turn).normalize();
    }
    const binding = typeof joint === 'function' ? joint(position) : joint;
    const [a, b, t] = typeof binding === 'number' ? [binding, binding, 0] : binding;
    linear.setHex(dye);
    this.positions.push(position.x, position.y, position.z);
    this.normals.push(normal.x, normal.y, normal.z);
    this.dyes.push(linear.r, linear.g, linear.b);
    this.surfaces.push(kind, shade);
    this.skinIndices.push(a, b, 0, 0);
    this.skinWeights.push(1 - t, t, 0, 0);
    return this.count++;
  }

  triangle(a: number, b: number, c: number): void {
    this.indices.push(a, b, c);
  }

  /** Runs `write` with everything it writes moved by `matrix` (a rotation and a translation). */
  within(matrix: THREE.Matrix4, write: () => void): void {
    const outer = this.matrix;
    this.matrix = outer ? outer.clone().multiply(matrix) : matrix;
    this.turn.setFromMatrix4(this.matrix);
    write();
    this.matrix = outer;
    if (outer) this.turn.setFromMatrix4(outer);
  }

  /**
   * A tube through horizontal cross-sections, from the lowest row to the highest: the dressmaker's
   * way of making a limb, a torso, a head or a sleeve. Returns the points, row by row.
   */
  loft(dye: number, joint: Joint, sides: number, rows: readonly Row[], options: LoftOptions = {}): LoftPoint[][] {
    const { round = 2, shape, kind = MATTE } = options;
    const last = rows.length - 1;
    const power = 2 / round;
    const grid: LoftPoint[][] = [];
    for (let i = 0; i <= last; i++) {
      const [y, w, d = w, z = 0, x = 0, shade = 1] = rows[i];
      const ring: LoftPoint[] = (grid[i] = []);
      for (let j = 0; j < sides; j++) {
        const angle = (Math.PI * 2 * j) / sides - Math.PI;
        const s = Math.sin(angle);
        const c = Math.cos(angle);
        const p = new LoftPoint(x + Math.sign(s) * Math.abs(s) ** power * w, y, z + Math.sign(c) * Math.abs(c) ** power * d);
        p.shade = shade;
        shape?.(p, i, s, c);
        ring.push(p);
      }
    }

    const cap = (i: number, sign: number) => {
      const first = this.count;
      along.set(0, sign, 0);
      for (const p of grid[i]) this.add(p, along, p.dye ?? dye, joint, p.shade * 0.86, kind);
      for (let j = 2; j < sides; j++) this.triangle(first, first + j - (sign > 0 ? 1 : 0), first + j - (sign < 0 ? 1 : 0));
    };
    if (options.bottom !== false) cap(0, -1);

    const first = this.count;
    const normal = new THREE.Vector3();
    for (let i = 0; i <= last; i++) {
      for (let j = 0; j <= sides; j++) {
        const p = grid[i][j % sides];
        const before = grid[i][(j - 1 + sides) % sides];
        const after = grid[i][(j + 1) % sides];
        const down = grid[Math.max(0, i - 1)][j % sides];
        const up = grid[Math.min(i + 1, last)][j % sides];
        normal.crossVectors(along.subVectors(after, before), across.subVectors(up, down));
        // Where a ring has closed to a point there is no surface to measure: face away from the centre.
        if (normal.lengthSq() < 1e-12) normal.set(p.x - (rows[i][4] ?? 0), 1e-6, p.z - (rows[i][3] ?? 0));
        normal.normalize();
        this.add(p, normal, p.dye ?? dye, joint, p.shade, kind);
        if (i === last || j === sides) continue;
        const k = first + i * (sides + 1) + j;
        const h = k + sides + 1;
        this.triangle(k, k + 1, h + 1);
        this.triangle(k, h + 1, h);
      }
    }
    if (options.top !== false) cap(last, 1);
    return grid;
  }

  /** An ellipsoid centred on (x, y, z) with these half-sizes: a lofted ball. */
  oval(dye: number, joint: Joint, x: number, y: number, z: number, w: number, h: number, d: number, sides = 10, rings = 5, options: LoftOptions = {}): void {
    const rows: Row[] = [];
    for (let i = 0; i <= rings; i++) {
      const angle = (i / rings - 0.5) * Math.PI;
      const t = Math.max(0.03, Math.cos(angle));
      rows.push([y + Math.sin(angle) * h, t * w, t * d, z, x, i === 0 ? 0.8 : 1]);
    }
    this.loft(dye, joint, sides, rows, { top: false, bottom: false, ...options });
  }

  /** A flat triangle or quad through three or four points, given in order around it. */
  patch(dye: number, joint: Joint, points: readonly (readonly [number, number, number])[], shade = 1, kind = MATTE): void {
    const p = points.map((point) => new THREE.Vector3(...point));
    const normal = new THREE.Vector3().crossVectors(along.subVectors(p[1], p[0]), across.subVectors(p[p.length - 1], p[0])).normalize();
    const first = this.count;
    for (const point of p) this.add(point, normal, dye, joint, shade, kind);
    this.triangle(first, first + 1, first + 2);
    if (p.length === 4) this.triangle(first, first + 2, first + 3);
  }

  /** A strip along `points`, reaching `reach` to either side: straps, piping, drawstrings, a mouth. */
  ribbon(dye: number, joint: Joint, points: readonly (readonly [number, number, number])[], reach: readonly [number, number, number], shade = 1, kind = MATTE): void {
    const edge = (p: readonly [number, number, number], sign: number): [number, number, number] => [p[0] + reach[0] * sign, p[1] + reach[1] * sign, p[2] + reach[2] * sign];
    for (let j = 1; j < points.length; j++) {
      const a = points[j - 1];
      const b = points[j];
      this.patch(dye, joint, [edge(a, -1), edge(a, 1), edge(b, 1), edge(b, -1)], shade, kind);
    }
  }

  /** The finished mesh. Its attributes are the ones material.ts reads, and three's own for skinning. */
  finish(): THREE.BufferGeometry {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(this.positions, 3));
    geometry.setAttribute('normal', new THREE.Float32BufferAttribute(this.normals, 3));
    geometry.setAttribute('dye', new THREE.Float32BufferAttribute(this.dyes, 3));
    geometry.setAttribute('surface', new THREE.Float32BufferAttribute(this.surfaces, 2));
    geometry.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(this.skinIndices, 4));
    geometry.setAttribute('skinWeight', new THREE.Float32BufferAttribute(this.skinWeights, 4));
    geometry.setIndex(this.indices);
    return geometry;
  }
}
