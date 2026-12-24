// What the painter gets of a sculpted avatar (../paint/Canvas): the triangles of its mesh as they lie flat (./SculptLayout), and what is around each part of it.
//
// Lengths are in the units of the strokes, quarters of a millimetre.
import { Canvas, FINEST, TILE, type Corner, type Put, type Sheet } from '../paint/Canvas';
import { Cells, TAKEN } from '../paint/Cells';
import type { Made, Pair, Stroke } from '../paint/Strokes';
import type { Joints, Place, With } from './SculptBones';
import { UNIT } from './SculptCode';
import type { Laid } from './SculptLayout';

/** The triangles are painted so far beyond the edges of their pieces, in pixels, so that nothing of what lies beside them shows there. */
const RIM = 1.6;

/** Something that strokes are put on: a part, or the arms of one. */
export interface Group { dye: number; made: Made; moves: readonly With[]; /** Whether it is the arms alone of a part that has more. */ arms: boolean }
/** A mesh to be painted. */
export interface Painted {
  /** In the units of the strokes, for each point of the flat mesh, with the way it faces and the group it is of. */
  place: Float32Array;
  normal: Float32Array;
  group: Uint8Array;
  laid: Pick<Laid, 'spot' | 'index'>;
}

/** What "around" goes around for a group: places that its middle goes through, and how far around it is there. One on the left side is the mirror of the one on the right. */
interface Axis { places: Place[]; girth: number; mirror: boolean; /** From where to where along it there is anything. */ from: number; to: number }
const minus = (a: Place, b: Place): Place => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: Place, b: Place): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const unit = (a: Place): Place => { const by = 1 / (Math.hypot(...a) || 1); return [a[0] * by, a[1] * by, a[2] * by]; };

/** How far around its axis a place is, from 0 to 1 with a quarter straight ahead and a half outward, how far along it, and how far from it. */
function around({ places, mirror }: Pick<Axis, 'places' | 'mirror'>, at: Place): [turn: number, along: number, off: number] {
  const p: Place = mirror && at[0] < 0 ? [-at[0], at[1], at[2]] : at;
  let best = 1e12, along = 0, off: Place = [0, 0, 1], way: Place = [0, 1, 0], sum = 0;
  for (let i = 1; i < places.length; i++) {
    const next = minus(places[i], places[i - 1]), long = Math.hypot(...next), from = minus(p, places[i - 1]);
    // Before its first place and after its last one it goes on straight.
    const t = Math.min(i === places.length - 1 ? 1e9 : long, Math.max(i === 1 ? -1e9 : 0, dot(from, next) / long)), aside = minus(from, next.map((n) => (n * t) / long) as Place), far = Math.hypot(...aside);
    if (far < best) [best, along, off, way] = [far, sum + t, aside, unit(next)];
    sum += long;
  }
  // Ahead, and to the right of that, across the axis.
  const ahead = unit([-way[0] * -way[2], -way[1] * -way[2], -1 - way[2] * -way[2]]), up = way[1] < 0 ? (way.map((n) => -n) as Place) : way;
  const right: Place = [ahead[1] * up[2] - ahead[2] * up[1], ahead[2] * up[0] - ahead[0] * up[2], ahead[0] * up[1] - ahead[1] * up[0]];
  return [(Math.atan2(dot(off, right), dot(off, ahead)) / (2 * Math.PI) + 1.25) % 1, along, best];
}

/** The axes of all groups. Arms go along the joints of the arm, and everything else straight up. */
function axesOf(groups: readonly Group[], joints: Joints, { place, group }: Painted): Axis[] {
  const at = (name: keyof Joints) => joints[name].map((n) => n * UNIT) as Place, arm = [at('shoulder'), at('elbow'), at('wrist')];
  const sums = groups.map(() => ({ z: 0, off: 0, count: 0 }));
  group.forEach((g, i) => { sums[g].z += place[i * 3 + 2]; sums[g].count++; });
  const axes = groups.map(({ moves, arms }, g): Axis => {
    const only = (what: With) => moves.length === 1 && moves[0] === what, z = sums[g].z / Math.max(1, sums[g].count), x = only('legs') ? at('knee')[0] : 0;
    return arms || only('arms') ? { places: arm, girth: 0, mirror: true, from: 1e9, to: -1e9 } : { places: [[x, 0, z], [x, 9000, z]], girth: 0, mirror: only('legs'), from: 1e9, to: -1e9 };
  });
  group.forEach((g, i) => {
    const axis = axes[g], [, along, off] = around(axis, [place[i * 3], place[i * 3 + 1], place[i * 3 + 2]]);
    sums[g].off += off;
    axis.from = Math.min(axis.from, along);
    axis.to = Math.max(axis.to, along);
  });
  axes.forEach((axis, g) => { axis.girth = Math.round(2 * Math.PI * Math.max(40, sums[g].off / Math.max(1, sums[g].count))); });
  return axes;
}

const NOWHERE: Pair = [0, 0], FREE = [0, 0, 0, 0] as const;
const between = (a: Corner, b: Corner, t: number): Corner => {
  const of = <Of extends readonly number[]>(p: Of, q: Of): Of => p.map((n, i) => n + (q[i] - n) * t) as unknown as Of;
  return { spot: of(a.spot, b.spot), at: of(a.at, b.at), normal: of(a.normal, b.normal), way: of(a.way, b.way), piece: NOWHERE, off: FREE };
};
/** Something flat to be painted, of four corners or three. `by` is how many pixels a unit has there. */
interface Patch { corners: Corner[]; group: number; by: number }

/** The triangles of a mesh, and before them a little beyond every edge of theirs that is the end of a piece. */
function patches({ place, normal, group, laid: { spot, index } }: Painted, axes: readonly Axis[], cells: Cells): Patch[] {
  const rims: Patch[] = [], insides: Patch[] = [], shared = new Map<number, number>(), count = group.length;
  const key = (a: number, b: number) => Math.min(a, b) * count + Math.max(a, b), of = (from: Float32Array, i: number): Place => [from[i * 3], from[i * 3 + 1], from[i * 3 + 2]];
  for (let t = 0; t < index.length; t += 3) for (let k = 0; k < 3; k++) { const edge = key(index[t + k], index[t + ((k + 1) % 3)]); shared.set(edge, (shared.get(edge) ?? 0) + 1); }
  for (let t = 0; t < index.length; t += 3) {
    const three = [index[t], index[t + 1], index[t + 2]], at = three.map((i) => of(place, i)), flat = three.map((i): Pair => [spot[i * 2] * FINEST, spot[i * 2 + 1] * FINEST]);
    const [u, v] = [minus(at[1], at[0]), minus(at[2], at[0])], big = Math.hypot(u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]);
    const room = (flat[1][0] - flat[0][0]) * (flat[2][1] - flat[0][1]) - (flat[1][1] - flat[0][1]) * (flat[2][0] - flat[0][0]), own = group[three[0]], axis = axes[own];
    cells.fill(at[0], at[1], at[2]);
    if (big < 1e-6 || Math.abs(room) < 1e-9) continue;
    const by = Math.sqrt(Math.abs(room) / big), ways = at.map((p) => around(axis, p));
    // Where a triangle lies over the seam it goes on beyond it.
    for (const way of ways) way[0] -= Math.round(way[0] - ways[0][0]);
    const corner = (i: number, spot = flat[i]): Corner => ({ spot, at: at[i], normal: of(normal, three[i]), way: [ways[i][0] * axis.girth, ways[i][1]], piece: NOWHERE, off: FREE });
    for (let a = 0; a < 3; a++) {
      const b = (a + 1) % 3;
      if (shared.get(key(three[a], three[b])) !== 1) continue;
      const [x, y] = [flat[b][0] - flat[a][0], flat[b][1] - flat[a][1]], out = RIM / (Math.hypot(x, y) || 1) * Math.sign(room), beyond = ([u, v]: Pair): Pair => [u + y * out, v - x * out];
      rims.push({ corners: [corner(a), corner(b), corner(b, beyond(flat[b])), corner(a, beyond(flat[a]))], group: own, by });
    }
    insides.push({ corners: [corner(0), corner(1), corner(2)], group: own, by });
  }
  return [...rims, ...insides];
}

/** All that there is to paint of a mesh whose points are of these groups. */
export function canvas(paint: readonly Stroke[], groups: readonly Group[], joints: Joints, mesh: Painted): Sheet {
  const cells = new Cells(mesh.place, TAKEN.avatar, UNIT), axes = axesOf(groups, joints, mesh), all = new Canvas(paint, mesh.place, mesh.group);
  const own = groups.map((group, g) => {
    const { girth, from, to } = axes[g], strokes = paint.flatMap(({ on, from: side }, i): Put[] => (
      on && !on.includes(g) ? [] : side === 'around' ? all.around(i, g, [0, from, girth, to], (around, along) => [around * girth, along], true, [girth * -0.5, girth * 1.5]) : all.seen(i)));
    return { strokes, thing: all.thing(group) };
  });
  for (const { corners, group, by } of patches(mesh, axes, cells)) {
    const [a, b, c, d = c] = corners, size = ({ spot: [x, y] }: Corner, { spot: [u, v] }: Corner) => Math.hypot(u - x, v - y), wide = Math.max(size(a, b), size(d, c)), high = Math.max(size(a, d), size(b, c));
    const [n, m] = [wide, high].map((long) => Math.min(24, Math.max(1, Math.ceil(long / TILE)))), at = (s: number, t: number) => between(between(a, b, s), between(d, c, s), t), { strokes, thing } = own[group];
    for (let y = 0; y < m; y++) for (let x = 0; x < n; x++) {
      const some = n * m === 1 ? corners : [at(x / n, y / m), at((x + 1) / n, y / m), at((x + 1) / n, (y + 1) / m), at(x / n, (y + 1) / m)];
      all.tile([some], thing, group, strokes, [by, by], (wide * high) / (n * m));
    }
  }
  return all.sheet(cells);
}
