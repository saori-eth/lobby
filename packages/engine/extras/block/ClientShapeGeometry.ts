import * as T from 'three/webgpu';
import type { Shape } from './ExteriorShapes';

/** How far from the camera the ground mirrors buildings, in metres: along the ground, and up to the camera. In a dense city the ones
 * behind would cost more than they show, and who looks down from high up sees next to nothing of any. */
export const MIRRORED = 90;

/**
 * What the street draws of a template: its triangles, and once more those the ground mirrors, in one geometry, so
 * that a reflection costs no draw call of its own. `side` is 1 for a corner that stands and -1 for one that hangs
 * under the ground, which ./OutsideMaterial turns over. Turned over, a triangle runs the other way round, so the
 * hanging ones are listed backwards. Picking goes by the template alone.
 */
export function reflected(template: T.BufferGeometry): T.InstancedBufferGeometry {
  const { position, normal } = template.attributes;
  const count = position.count, corner = new T.InterleavedBuffer(new Float32Array(count * 2 * 7), 7);
  for (let i = 0; i < count * 2; i++) {
    const k = i % count;
    corner.array.set([position.getX(k), position.getY(k), position.getZ(k), normal.getX(k), normal.getY(k), normal.getZ(k), i < count ? 1 : -1], i * 7);
  }
  const geometry = new T.InstancedBufferGeometry();
  geometry.name = template.name;
  geometry.setAttribute('position', new T.InterleavedBufferAttribute(corner, 3, 0));
  geometry.setAttribute('normal', new T.InterleavedBufferAttribute(corner, 3, 3));
  geometry.setAttribute('side', new T.InterleavedBufferAttribute(corner, 1, 6));
  const corners = template.index?.array ?? Array.from({ length: count }, (_, i) => i);
  const index: number[] = Array.from(corners);
  for (let i = 0; i < corners.length; i += 3) index.push(corners[i] + count, corners[i + 2] + count, corners[i + 1] + count);
  geometry.setIndex(index);
  // Of what stands, as the template has it.
  geometry.boundingBox = template.boundingBox;
  return geometry;
}

/** Share unit geometry between finishes, block owners and detail levels. */
export class ShapeGeometry {
  private readonly templates = new Map<string, T.BufferGeometry>();

  private template(key: string, make: () => T.BufferGeometry) {
    let geometry = this.templates.get(key);
    if (!geometry) {
      geometry = make();
      geometry.name = key;
      geometry.computeBoundingBox();
      this.templates.set(key, geometry);
    }
    return geometry;
  }

  /**
   * Checked shapes only. The basis for beams is part of the bounds rule in Rust. `geometry` is the very shape before `matrix`, which
   * picking goes by, and `drawn` the template it is drawn from: all drums with as many sides are drawn from one, whose
   * lower and upper end ./OutsideMaterial makes as wide as `taper` says, so that they are one draw call. One that ends in a
   * point has fewer triangles and stays its own.
   */
  place({kind, values: v}: Shape, origin: T.Vector3, full: boolean) {
    const matrix = new T.Matrix4();
    let geometry: T.BufferGeometry, drawn: T.BufferGeometry | undefined;
    let taper: readonly [base: number, top: number] = [1, 1];
    const sides = full ? 16 : 8;
    const box = () => this.template('box', () => new T.BoxGeometry());
    if (kind === 4) {
      // Unit rise allows one footprint to be reused for the entire tower.
      geometry = this.template('profile/' + v.slice(2).join(','), () => {
        const points = [];
        for (let i = 2; i < v.length; i += 2) points.push(new T.Vector2(v[i], -v[i+1]));
        return new T.ExtrudeGeometry(new T.Shape(points), {depth: 1, bevelEnabled: false}).rotateX(-Math.PI / 2);
      });
      matrix.makeScale(1, v[1] - v[0], 1).setPosition(0, v[0], 0);
    } else if (kind === 1 || kind === 2) {
      const a = new T.Vector3().fromArray(v);
      const b = new T.Vector3().fromArray(v, 3);
      const y = b.clone().sub(a);
      const length = y.length();
      const x = new T.Vector3(y.z, 0, -y.x);
      if (!x.lengthSq()) x.set(1, 0, 0);
      x.normalize();
      y.normalize();
      matrix.makeBasis(x, y, x.clone().cross(y)).setPosition(a.lerp(b, .5));
      if (kind === 1) {
        geometry = box();
        matrix.scale(new T.Vector3(v[6], length, v[7]));
      } else {
        const radius = Math.max(v[6], v[7]);
        const base = v[6] / radius, top = v[7] / radius;
        geometry = this.template(['drum', sides, top, base].join('/'),
          () => new T.CylinderGeometry(top, base, 1, sides));
        if (base && top) {
          drawn = this.template('drum/' + sides, () => new T.CylinderGeometry(1, 1, 1, sides));
          taper = [base, top];
        }
        matrix.scale(new T.Vector3(radius, length, radius));
      }
    } else {
      geometry = kind === 0 ? box() : this.template('sphere/' + sides, () => new T.SphereGeometry(1, sides, full ? 10 : 5));
      matrix.makeScale(v[3], v[4], v[5]).setPosition(v[0], v[1], v[2]);
    }
    matrix.elements[12] += origin.x;
    matrix.elements[13] += origin.y;
    matrix.elements[14] += origin.z;
    return { geometry, matrix, drawn: drawn ?? geometry, taper };
  }

  release(geometry: T.BufferGeometry): void {
    this.templates.delete(geometry.name);
    geometry.dispose();
  }

  dispose() {
    for (const geometry of this.templates.values()) geometry.dispose();
    this.templates.clear();
  }
}
