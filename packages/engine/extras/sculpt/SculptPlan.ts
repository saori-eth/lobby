// What a page works out of the file of a sculpted avatar (./SculptCode) to draw and to paint it: numbers alone, so that a worker can do it (./SculptWorker)
// while the page goes on. For a file of the most triangles that takes a computer a quarter of a second.
import { weights, type Joints, type Place } from './SculptBones';
import { canvas, type Group, type Painted, type Sheet } from './SculptCanvas';
import { groupsOf, unpackSculpt, type Part, type Sculpt } from './SculptCode';
import { layout } from './SculptLayout';
import { UNIT } from './SculptStrokes';

/** The mesh as it is drawn: each piece of its picture has points of its own. */
export interface SculptMesh {
  joints: Joints;
  parts: Part[];
  /** Metres. */
  place: Float32Array;
  normal: Float32Array;
  /** Where it is on its picture, from 0 to 1. */
  spot: Float32Array;
  part: Uint8Array;
  /** The four bones that move each point the most, and how much, which adds up to 255. */
  bones: Uint8Array;
  much: Uint8Array;
  index: Uint32Array;
  strokes: number;
  pieces: number;
  used: number;
}
export interface SculptPlan { mesh: SculptMesh; sheet: Sheet }

/** How much more of the picture a face gets than all else, on which everybody looks. */
const FACE = 2.4;

export function planSculpt({ joints, parts, place, normal, index, part, paint }: Sculpt): SculptPlan {
  const [, high, deep] = joints.head;
  const laid = layout({ place, normal, index, part }, (which, [, y, z]: Place, [, , ahead]: Place) => {
    const { made, moves } = parts[which];
    return made === 'skin' && moves.includes('head') && y > high - 20 && ahead < -0.2 && z < deep ? FACE : 1;
  });
  const { from } = laid, points = from.length, of = <Of extends Float32Array | Uint8Array>(source: Of, wide: number, by = 1): Of => {
    const out = new (source.constructor as new (length: number) => Of)(points * wide);
    for (let i = 0; i < points; i++) for (let k = 0; k < wide; k++) out[i * wide + k] = source[from[i] * wide + k] * by;
    return out;
  };
  const { bones, much, arms } = weights(joints, parts, place, part), all = groupsOf(parts), groups = all.map((which, g): Group => ({ ...parts[which], arms: g >= parts.length }));
  const mesh: SculptMesh = { joints, parts, place: of(place, 3, 0.001), normal: of(normal, 3), spot: laid.spot, part: of(part, 1), bones: of(bones, 4), much: of(much, 4), index: laid.index, strokes: paint.length, pieces: laid.pieces, used: laid.used };
  return { mesh, sheet: canvas(paint, groups, joints, sleeves(all, parts.length, mesh, of(arms, 1), of(place, 3, UNIT))) };
}

/** The mesh as it is painted: the triangles that are all on an arm are of the group of their part's arms. The corners of each triangle are of one group, so some points are there once more. */
function sleeves(groups: readonly number[], parts: number, { normal, spot, part, index }: SculptMesh, arms: Uint8Array, place: Float32Array): Painted {
  const own = groups.slice(parts), corners = index.slice(), extra: number[] = [], group = Uint8Array.from(part), more = new Map<number, number>();
  for (let t = 0; t < index.length; t += 3) {
    const which = own.indexOf(part[index[t]]);
    if (which < 0 || ![0, 1, 2].every((k) => arms[index[t + k]])) continue;
    for (let k = 0; k < 3; k++) {
      const i = index[t + k];
      let at = more.get(i);
      if (at === undefined) {
        more.set(i, (at = part.length + extra.length));
        extra.push(i);
      }
      corners[t + k] = at;
    }
  }
  const longer = (source: Float32Array, wide: number) => {
    const out = new Float32Array(source.length + extra.length * wide);
    out.set(source);
    extra.forEach((i, n) => out.set(source.subarray(i * wide, (i + 1) * wide), source.length + n * wide));
    return out;
  };
  const all = new Uint8Array(group.length + extra.length);
  all.set(group);
  extra.forEach((i, n) => { all[group.length + n] = parts + own.indexOf(part[i]); });
  return { place: longer(place, 3), normal: longer(normal, 3), group: all, laid: { spot: longer(spot, 2), index: corners } };
}

/** The same of a file, or nothing if it is none. */
export function planFile(bytes: Uint8Array): SculptPlan | undefined {
  const sculpt = unpackSculpt(bytes);
  return sculpt && planSculpt(sculpt);
}
