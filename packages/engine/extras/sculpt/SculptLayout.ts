// Lays the mesh of a sculpted avatar out flat, so that it can be painted: it is cut into pieces that each face one way, and those are put side by side on
// a square. Nothing about this is ever sent. Whoever looks works it out by themselves (./SculptPlan), and it may be another one on another device, since
// the strokes are told by where they are on the character and not by where they come to lie here.
export interface Bare {
  /** Millimetres. */
  place: ArrayLike<number>;
  normal: ArrayLike<number>;
  index: ArrayLike<number>;
  /** Which part each point is of. */
  part: ArrayLike<number>;
}
export interface Laid {
  /** Which point of the mesh each one is: a point on the edge of a piece is there once for each piece. */
  from: Uint32Array;
  /** Where each is on the square, from 0 to 1, and the triangles of these. */
  spot: Float32Array;
  index: Uint32Array;
  pieces: number;
  /** How much of the square is covered. */
  used: number;
}
type Place = [number, number, number];
type Pair = [number, number];

/** How many places the square is measured in, and how many are left free around each piece. */
const WIDE = 1024, GAP = 3;
/** A piece has what faces no farther from its own way than this, as a cosine. */
const BEND = 0.5;
/** Into how many steps of facing the rim of a piece is sorted: what lies the straightest is taken first. */
const LEVELS = 64;

const minus = (a: Place, b: Place): Place => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: Place, b: Place): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Place, b: Place): Place => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a: Place): Place => { const by = 1 / (Math.sqrt(dot(a, a)) || 1); return [a[0] * by, a[1] * by, a[2] * by]; };
/** The two ways of a plane that faces `facing`: to the right as it is looked at, and up. */
const plane = (facing: Place): [Place, Place] => {
  const right = unit(Math.abs(facing[1]) > 0.9 ? [1, 0, 0] : cross([0, 1, 0], facing));
  return [right, cross(facing, right)];
};

interface Piece { triangles: number[]; facing: Place }
/** One that was flattened: its points, where they are, and its box. */
interface Flat { triangles: number[]; points: number[]; at: Pair[]; wide: number; high: number }

/** `finer` says how much more of the square a triangle of that part gets, by where its middle is and how it faces. */
export function layout({ place, normal, index, part }: Bare, finer: (part: number, middle: Place, facing: Place) => number): Laid {
  const count = index.length / 3, points = part.length, at = (i: number): Place => [place[i * 3], place[i * 3 + 1], place[i * 3 + 2]];
  const facing: Place[] = [], middle: Place[] = [], area = new Float64Array(count), edges = new Map<number, number[]>();
  for (let t = 0; t < count; t++) {
    const [a, b, c] = [at(index[t * 3]), at(index[t * 3 + 1]), at(index[t * 3 + 2])], out = cross(minus(b, a), minus(c, a));
    area[t] = Math.sqrt(dot(out, out)) / 2;
    // One that has no area faces as its points do.
    facing.push(area[t] > 1e-6 ? unit(out) : unit([0, 1, 2].map((k) => normal[index[t * 3] * 3 + k]) as Place));
    middle.push([0, 1, 2].map((k) => (a[k] + b[k] + c[k]) / 3) as Place);
    for (let k = 0; k < 3; k++) {
      const i = index[t * 3 + k], j = index[t * 3 + ((k + 1) % 3)], key = Math.min(i, j) * points + Math.max(i, j), of = edges.get(key);
      if (of) of.push(t);
      else edges.set(key, [t]);
    }
  }
  const beside: number[][] = Array.from({ length: count }, () => []);
  for (const of of edges.values()) if (of.length > 1) for (const t of of) for (const u of of) if (t !== u) beside[t].push(u);

  // PIECES grow from their largest triangle.
  const done = new Uint8Array(count), pieces: Piece[] = [], mark = new Int32Array(count).fill(-1);
  let marks = 0;
  /** All that can be reached from `seed` without facing too far from `way`, the straightest first, and which way that faces all in all. */
  const grown = (seed: number, way: Place): { taken: number[]; sum: Place } => {
    const mine = ++marks, taken: number[] = [], sum: Place = [0, 0, 0], rims: number[][] = Array.from({ length: LEVELS + 1 }, () => []);
    let level = LEVELS;
    rims[LEVELS].push(seed);
    while (level >= 0) {
      const t = rims[level].pop();
      if (t === undefined) { level--; continue; }
      if (mark[t] === mine) continue;
      mark[t] = mine;
      taken.push(t);
      for (let k = 0; k < 3; k++) sum[k] += facing[t][k] * area[t];
      for (const u of beside[t]) {
        if (done[u] || mark[u] === mine) continue;
        const straight = dot(facing[u], way);
        if (straight < BEND) continue;
        const to = Math.min(LEVELS, Math.floor(((straight - BEND) / (1 - BEND)) * LEVELS));
        rims[to].push(u);
        level = Math.max(level, to);
      }
    }
    return { taken, sum };
  };
  /** What of `taken` lies beside each other once it is flat, and not one over the other. */
  const spread = (seed: number, taken: number[], way: Place): number[] => {
    const [right, up] = plane(way), cell = Math.max(1.5, Math.sqrt(taken.reduce((sum, t) => sum + area[t], 0)) / 60), covered = new Set<number>(), kept: number[] = [], within = new Set(taken), line = [seed], seen = new Set(line);
    for (const t of line) {
      const [p, q, r] = [0, 1, 2].map((k): Pair => { const a = at(index[t * 3 + k]); return [dot(a, right) / cell, dot(a, up) / cell]; });
      const beyond = (a: Pair, b: Pair, x: number, y: number) => (b[0] - a[0]) * (y - a[1]) - (b[1] - a[1]) * (x - a[0]), side = Math.sign(beyond(p, q, r[0], r[1])) || 1;
      const [x1, y1] = [Math.max(p[0], q[0], r[0]), Math.max(p[1], q[1], r[1])], y0 = Math.floor(Math.min(p[1], q[1], r[1])), cells: number[] = [];
      let over = false;
      for (let x = Math.floor(Math.min(p[0], q[0], r[0])); x <= x1 && !over; x++) for (let y = y0; y <= y1; y++) {
        if (beyond(p, q, x + 0.5, y + 0.5) * side <= 0 || beyond(q, r, x + 0.5, y + 0.5) * side <= 0 || beyond(r, p, x + 0.5, y + 0.5) * side <= 0) continue;
        const key = (x + 16384) * 32768 + y + 16384;
        if (covered.has(key)) { over = true; break; }
        cells.push(key);
      }
      if (over) continue;
      for (const key of cells) covered.add(key);
      kept.push(t);
      for (const u of beside[t]) if (within.has(u) && !seen.has(u)) { seen.add(u); line.push(u); }
    }
    return kept;
  };
  for (const seed of [...area.keys()].sort((a, b) => area[b] - area[a] || a - b)) {
    if (done[seed]) continue;
    // Which way it faces is what most of it does, so it is grown anew as that gets known.
    let way = facing[seed], { taken, sum } = grown(seed, way);
    for (let turn = 0; turn < 2; turn++) {
      const next = unit(sum);
      if (dot(next, way) > 0.999 || dot(facing[seed], next) < BEND) break;
      way = next;
      ({ taken, sum } = grown(seed, way));
    }
    const triangles = spread(seed, taken, way);
    for (const t of triangles) done[t] = 1;
    pieces.push({ triangles, facing: way });
  }

  // Each is turned so that it takes up the least room.
  const flats = pieces.map(({ triangles, facing: way }): Flat => {
    const [right, up] = plane(way), own = [...new Set(triangles.flatMap((t) => [index[t * 3], index[t * 3 + 1], index[t * 3 + 2]]))];
    let big = 0, more = 0;
    for (const t of triangles) {
      big += area[t];
      more += area[t] * finer(part[index[t * 3]], middle[t], facing[t]);
    }
    const by = more / Math.max(big, 1e-6) || 1, flat = own.map((i): Pair => { const p = at(i); return [dot(p, right) * by, dot(p, up) * by]; });
    let best: { room: number; turn: number; box: [number, number, number, number] } | undefined;
    const turned = (turn: number) => { const c = Math.cos((turn * Math.PI) / 180), s = Math.sin((turn * Math.PI) / 180); return ([x, y]: Pair): Pair => [x * c - y * s, x * s + y * c]; };
    for (let turn = 0; turn < 90; turn += 7.5) {
      const spin = turned(turn), box: [number, number, number, number] = [1e9, 1e9, -1e9, -1e9];
      for (const one of flat) {
        const [x, y] = spin(one);
        if (x < box[0]) box[0] = x;
        if (y < box[1]) box[1] = y;
        if (x > box[2]) box[2] = x;
        if (y > box[3]) box[3] = y;
      }
      const room = (box[2] - box[0]) * (box[3] - box[1]);
      if (!best || room < best.room * 0.97) best = { room, turn, box };
    }
    const { box: [x0, y0, x1, y1], turn } = best!, spin = turned(turn);
    return { triangles, points: own, at: flat.map((one) => { const [x, y] = spin(one); return [x - x0, y - y0]; }), wide: x1 - x0, high: y1 - y0 };
  });

  const { spots, scale } = packed(flats), from: number[] = [], spot: number[] = [], corners = new Uint32Array(count * 3), slot = new Int32Array(points);
  flats.forEach((flat, i) => {
    const { x, y, turned } = spots[i];
    flat.points.forEach((p, k) => {
      const [u, v] = flat.at[k];
      slot[p] = from.length;
      from.push(p);
      spot.push((x + GAP + (turned ? v : u) * scale) / WIDE, (y + GAP + (turned ? flat.wide - u : v) * scale) / WIDE);
    });
    for (const t of flat.triangles) for (let k = 0; k < 3; k++) corners[t * 3 + k] = slot[index[t * 3 + k]];
  });
  let used = 0;
  for (let t = 0; t < count; t++) {
    const [a, b, c] = [corners[t * 3], corners[t * 3 + 1], corners[t * 3 + 2]];
    used += Math.abs((spot[b * 2] - spot[a * 2]) * (spot[c * 2 + 1] - spot[a * 2 + 1]) - (spot[b * 2 + 1] - spot[a * 2 + 1]) * (spot[c * 2] - spot[a * 2])) / 2;
  }
  return { from: Uint32Array.from(from), spot: Float32Array.from(spot), index: corners, pieces: pieces.length, used };
}

interface Spot { x: number; y: number; turned: boolean }
/** Where each goes on the square, as large as they all fit. The longest are put down first, each at the lowest place there is for it. */
function packed(flats: readonly Flat[]): { spots: Spot[]; scale: number } {
  const order = [...flats.keys()].sort((a, b) => Math.max(flats[b].wide, flats[b].high) - Math.max(flats[a].wide, flats[a].high) || a - b);
  const put = (scale: number): Spot[] | undefined => {
    // How high what lies there already reaches: the places where that changes, from the left, and how high it is from there on.
    let starts = [0], heights = [0];
    const spots: Spot[] = [];
    for (const i of order) {
      const wide = Math.ceil(flats[i].wide * scale) + GAP * 2, high = Math.ceil(flats[i].high * scale) + GAP * 2;
      let best: (Spot & { w: number; h: number; waste: number }) | undefined;
      for (let turn = 0; turn < (wide === high ? 1 : 2); turn++) {
        const [w, h] = turn ? [high, wide] : [wide, high];
        for (let k = 0; k < starts.length; k++) {
          const x = starts[k], end = x + w;
          if (end > WIDE) break;
          let y = 0, under = 0;
          for (let m = k; m < starts.length && starts[m] < end; m++) if (heights[m] > y) y = heights[m];
          if (y + h > WIDE || (best && y + h >= best.waste)) continue;
          for (let m = k; m < starts.length && starts[m] < end; m++) under += (y - heights[m]) * (Math.min(end, starts[m + 1] ?? WIDE) - starts[m]);
          const waste = y + h + (under / w) * 1.6;
          if (!best || waste < best.waste) best = { x, y, turned: turn === 1, w, h, waste };
        }
      }
      if (!best) return;
      const { x, y, w, h } = best, end = x + w, first = starts.findIndex((at) => at >= x);
      let last = first;
      while (last < starts.length && starts[last] < end) last++;
      const after = heights[last - 1], ends = end < WIDE && (last === starts.length || starts[last] !== end);
      starts = [...starts.slice(0, first), x, ...(ends ? [end] : []), ...starts.slice(last)];
      heights = [...heights.slice(0, first), y + h, ...(ends ? [after] : []), ...heights.slice(last)];
      spots[i] = best;
    }
    return spots;
  };
  let high = Math.sqrt(WIDE ** 2 / flats.reduce((sum, { wide, high }) => sum + wide * high, 1)) * 1.1, low = high * 0.3, spots = put(low);
  while (!spots && low > 1e-6) spots = put((low *= 0.7));
  if (!spots) throw new Error('This mesh comes in too many pieces to be laid out.');
  for (let i = 0; i < 9; i++) {
    const middle = (low + high) / 2, found = put(middle);
    if (found) [low, spots] = [middle, found];
    else high = middle;
  }
  return { spots, scale: low };
}
