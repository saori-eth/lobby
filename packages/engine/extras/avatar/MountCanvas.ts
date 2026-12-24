// What the painter gets of a mount (../paint/Canvas): the pieces of its picture (./MountBuild), which are cut into cells that fall off at their edges, and
// what is around each part of it. Lengths are millimetres.
import { Canvas, FINEST, TILE, type Corner, type Put, type Sheet } from '../paint/Canvas';
import type { Pair } from '../paint/Strokes';
import { PIXELS, pixel, type Build, type Corner as Bend } from './MountBuild';

/** Its picture is laid out in pixels of its own (./MountBuild), of which there are so many when it is painted at its finest. */
const FINER = FINEST / PIXELS;

const between = (a: number, b: number, t: number) => a + (b - a) * t;
const across = (a: Bend, b: Bend, t: number): Bend => {
  const of = <Of extends readonly number[]>(p: Of, q: Of): Of => p.map((n, i) => between(n, q[i], t)) as unknown as Of;
  return { at: of(a.at, b.at), normal: of(a.normal, b.normal), spot: of(a.spot, b.spot), way: of(a.way, b.way), off: of(a.off, b.off) };
};
/** From the corner `a` so much of the way to `b` and so much of that to `c`. */
const from2 = (a: Bend, b: Bend, c: Bend, u: number, v: number): Bend => {
  const of = <Of extends readonly number[]>(p: Of, q: Of, r: Of): Of => p.map((n, i) => n + (q[i] - n) * u + (r[i] - n) * v) as unknown as Of;
  return { at: of(a.at, b.at, c.at), normal: of(a.normal, b.normal, c.normal), spot: of(a.spot, b.spot, c.spot), way: of(a.way, b.way, c.way), off: of(a.off, b.off, c.off) };
};
/** What of an outline is where `over` is not below 0. */
function halved(outline: readonly Pair[], over: (at: Pair) => number): Pair[] {
  const out: Pair[] = [];
  outline.forEach((at, i) => {
    const next = outline[(i + 1) % outline.length], [p, q] = [over(at), over(next)];
    if (p > -1e-9) out.push(at);
    if ((p > 1e-9 && q < -1e-9) || (p < -1e-9 && q > 1e-9)) { const t = p / (p - q); out.push([at[0] + (next[0] - at[0]) * t, at[1] + (next[1] - at[1]) * t]); }
  });
  return out;
}

/** All that there is to paint of a mount. */
export function canvas(build: Build): Sheet {
  const { recipe: { parts, paint, wear, dust }, charts, solids, mesh } = build, all = new Canvas(paint, mesh.place, mesh.part.map((part) => parts[part].group ?? 255));
  /** What goes around a part is told anew for each, and once more where it goes over its seam. */
  const rolled = (i: number, s: number): Put[] => {
    const { along, rows, seam, around, even, repeat } = solids[s], girth = solids[s].girth / repeat, { at: last } = rows[0], total = along(last[last.length - 1]);
    // Of a sheet that is told by its right half alone the middle is where the other half would end.
    const moved = (u: number) => (!around ? (even ? u - 0.5 : u) : even || repeat > 1 ? u : u - seam) * girth;
    return all.around(i, s, [0, 0, girth, total], (u, v) => [moved(u), (v / 100) * total], around, [-10, girth * (even && around ? 0.5 : 1) + 10]);
  };
  charts.forEach((chart, i) => {
    // Of what goes around a part its flat ends get what covers it all, and nothing that lies somewhere along it.
    const { solid, piece } = chart, end = piece < 0, { dye, made } = parts[solid], strokes = build.strokes[solid].flatMap((stroke) => { const n = paint.indexOf(stroke); return stroke.from !== 'around' ? all.seen(n) : end && (stroke.place !== 'whole' || stroke.ribs) ? [] : rolled(n, solid); });
    const rim = end ? all.outline(build.outline(i)) : undefined, by = chart.by.map((n) => n * FINER), fine: Pair = chart.turned ? [by[1], by[0]] : [by[0], by[1]];
    const soft = Math.min(4.5, Math.max(1.4, Math.min(chart.wide, chart.high) * 0.05), Math.max(...chart.by.map((by) => 1.6 / by)) * 3);
    for (const cell of build.drawn(i)) {
      const [a, b, c, d] = cell.corners, size = (p: Bend, q: Bend) => { const [[x, y], [u, v]] = [pixel(chart, p.spot), pixel(chart, q.spot)]; return Math.hypot(u - x, v - y) * FINER; };
      // The two triangles of a cell that is not flat take what is on them each its own way, so it is cut in two here as it is there.
      const bent = !chart.plane && [0, 1, 2].some((k) => Math.abs(a.at[k] + c.at[k] - b.at[k] - d.at[k]) > 0.5), corner = (s: number, t: number, upper: boolean): Bend =>
        !bent ? across(across(a, b, s), across(d, c, s), t) : cell.other ? (upper ? from2(c, d, b, 1 - s, 1 - t) : from2(a, b, d, s, t)) : upper ? from2(d, a, c, 1 - t, s) : from2(b, a, c, 1 - s, t);
      const thing = all.thing({ dye, made, turns: build.turns(i), edge: { falls: cell.falls, soft, rim } });
      const wide = Math.max(size(a, b), size(d, c)), high = Math.max(size(a, d), size(b, c)), [n, m] = [Math.ceil(wide / TILE), Math.ceil(high / TILE)].map((k) => Math.min(24, Math.max(1, k)));
      for (let y = 0; y < m; y++) for (let x = 0; x < n; x++) {
        const whole: Pair[] = [[x / n, y / m], [(x + 1) / n, y / m], [(x + 1) / n, (y + 1) / m], [x / n, (y + 1) / m]], beyond = ([s, t]: Pair) => (cell.other ? s + t - 1 : t - s);
        const halves = bent ? [halved(whole, (at) => -beyond(at)), halved(whole, beyond)] : [whole];
        all.tile(halves.map((half, k) => half.map(([s, t]): Corner => {
          const { at, normal, spot, way, off } = corner(s, t, k > 0), [u, v] = pixel(chart, spot);
          return { spot: [u * FINER, v * FINER], at, normal, way, piece: spot, off };
        })).filter(({ length }) => length > 2), thing, solid, strokes, fine, (wide * high) / (n * m), rim !== undefined);
      }
    }
  });
  return all.sheet(build.cells, wear / 100, dust / 100);
}
