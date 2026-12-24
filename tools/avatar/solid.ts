// What a character is sculpted with (HELP.md says how): solids that melt into each other, each told as how far a place is from its surface, in millimetres.
// +X is the character's right, +Y up from the ground, and they look towards -Z.
export type P3 = readonly [number, number, number];
type Far = (x: number, y: number, z: number) => number;
/** A solid: how far away its surface is, below 0 inside of it, and a box that it is within. */
export interface Solid {
  d: Far;
  lo: P3;
  hi: P3;
}
export interface Form {
  at: Float32Array;
  normal: Float32Array;
  index: Uint32Array;
}
const { min, max, abs, hypot, sqrt, PI, sin, cos } = Math, clamp = (x: number, a: number, b: number) => (x < a ? a : x > b ? b : x);
export const step = (a: number, b: number, x: number): number => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};
const smin = (a: number, b: number, k: number): number => {
  if (k <= 0) return min(a, b);
  const h = clamp(0.5 + (0.5 * (b - a)) / k, 0, 1);
  return b * (1 - h) + a * h - k * h * (1 - h);
};
const smax = (a: number, b: number, k: number) => -smin(-a, -b, k);
const all3 = (value: unknown, what: string): P3 => {
  if (!Array.isArray(value) || value.length !== 3 || !value.every(Number.isFinite))
    throw new Error(`${what} is three numbers, and not ${JSON.stringify(value)}.`);
  return value as unknown as P3;
};
const solid = (value: unknown, what: string): Solid => {
  if (!value || typeof (value as Solid).d !== 'function') throw new Error(`${what} takes solids, such as ball(...) or limb(...).`);
  return value as Solid;
};
const wider = ({ lo, hi }: { lo: P3; hi: P3 }, by: number) => ({ lo: lo.map((x) => x - by) as unknown as P3, hi: hi.map((x) => x + by) as unknown as P3 });

function ball(at: P3, size: number | P3): Solid {
  const [cx, cy, cz] = all3(at, 'The middle of a ball'), [a, b, c] = typeof size === 'number' ? [size, size, size] : all3(size, 'The size of a ball');
  return {
    d: (x, y, z) => {
      const p = (x - cx) / a, q = (y - cy) / b, r = (z - cz) / c, k = sqrt(p * p + q * q + r * r), g = sqrt((p / a) ** 2 + (q / b) ** 2 + (r / c) ** 2);
      return k < 1e-6 ? -min(a, b, c) : (k * (k - 1)) / max(g, 1e-9);
    },
    lo: [cx - a, cy - b, cz - c],
    hi: [cx + a, cy + b, cz + c],
  };
}
function limb(from: P3, to: P3, r0: number, r1: number = r0, { flat = 1, way = [0, 0, 1] as P3 } = {}): Solid {
  const [ax, ay, az] = all3(from, 'Where a limb begins');
  const [bx, by, bz] = all3(to, 'Where a limb ends');
  const [dx, dy, dz] = [bx - ax, by - ay, bz - az];
  const l2 = max(dx * dx + dy * dy + dz * dz, 1e-9);
  const wl = hypot(...all3(way, 'The way of a limb'));
  const [wx, wy, wz] = way.map((x) => x / wl);
  const k = 1 / flat - 1;
  const by_ = min(1, flat);
  const r = max(r0, r1);
  return {
    d: (x, y, z) => {
      let px = x - ax, py = y - ay, pz = z - az;
      const t = clamp((px * dx + py * dy + pz * dz) / l2, 0, 1);
      px -= dx * t;
      py -= dy * t;
      pz -= dz * t;
      if (k) {
        const s = (px * wx + py * wy + pz * wz) * k;
        px += wx * s;
        py += wy * s;
        pz += wz * s;
      }
      return (sqrt(px * px + py * py + pz * pz) - (r0 + (r1 - r0) * t)) * by_;
    },
    lo: [min(ax, bx) - r, min(ay, by) - r, min(az, bz) - r],
    hi: [max(ax, bx) + r, max(ay, by) + r, max(az, bz) + r],
  };
}
function box(at: P3, size: P3, { round = 3 } = {}): Solid {
  const [cx, cy, cz] = all3(at, 'The middle of a box'), [a, b, c] = all3(size, 'The size of a box').map((x) => x / 2), r = min(round, a, b, c);
  return {
    d: (x, y, z) => {
      const p = abs(x - cx) - a + r, q = abs(y - cy) - b + r, s = abs(z - cz) - c + r;
      return hypot(max(p, 0), max(q, 0), max(s, 0)) + min(max(p, q, s), 0) - r;
    },
    lo: [cx - a, cy - b, cz - c],
    hi: [cx + a, cy + b, cz + c],
  };
}
/** A ring that lies flat, or as `turn` has it: its middle, how far out it goes, and how thick it is. */
function hoop(at: P3, out: number, thick: number, high = thick): Solid {
  const [cx, cy, cz] = all3(at, 'The middle of a hoop'), t = thick / 2, h = max(0, high / 2 - t);
  return {
    d: (x, y, z) => hypot(hypot(x - cx, z - cz) - out, max(abs(y - cy) - h, 0)) - t,
    lo: [cx - out - t, cy - h - t, cz - out - t],
    hi: [cx + out + t, cy + h + t, cz + out + t],
  };
}
/** All of them as one, melting together over `soft` millimetres. */
function join(soft: number, ...of: Solid[]): Solid {
  if (typeof soft !== 'number') throw new Error('join begins with how softly they melt together, in millimetres: join(20, a, b).');
  of.forEach((one) => solid(one, 'join'));
  const ds = of.map(({ d }) => d);
  const n = ds.length;
  const [k0, k1, k2] = [0, 1, 2].map((k) => [min(...of.map(({ lo }) => lo[k])), max(...of.map(({ hi }) => hi[k]))]);
  const far = of.map(({ lo, hi }) => [...lo, ...hi]);
  const near = soft + 1;
  return {
    d: (x, y, z) => {
      let out = 1e9;
      for (let i = 0; i < n; i++) {
        const b = far[i];
        if (out < 1e8) {
          const px = max(b[0] - x, x - b[3], 0), py = max(b[1] - y, y - b[4], 0), pz = max(b[2] - z, z - b[5], 0);
          if (px + py + pz > (max(out, 0) + near) * 1.8 && sqrt(px * px + py * py + pz * pz) > max(out, 0) + near) continue;
        }
        const d = ds[i](x, y, z);
        out = out > 1e8 ? d : smin(out, d, soft);
      }
      return out;
    },
    ...wider({ lo: [k0[0], k1[0], k2[0]], hi: [k0[1], k1[1], k2[1]] }, soft / 4),
  };
}
/** The first without the others. */
const cut = (soft: number, from: Solid, ...of: Solid[]): Solid => {
  [from, ...of].forEach((one) => solid(one, 'cut'));
  return {
    d: (x, y, z) => {
      let out = from.d(x, y, z);
      for (const { d } of of) out = smax(out, -d(x, y, z), soft);
      return out;
    },
    lo: from.lo,
    hi: from.hi,
  };
};
/** What is in all of them. */
const keep = (soft: number, first: Solid, ...of: Solid[]): Solid => {
  [first, ...of].forEach((one) => solid(one, 'keep'));
  return {
    d: (x, y, z) => {
      let out = first.d(x, y, z);
      for (const { d } of of) out = smax(out, d(x, y, z), soft);
      return out;
    },
    lo: [0, 1, 2].map((k) => max(first.lo[k], ...of.map(({ lo }) => lo[k]))) as unknown as P3,
    hi: [0, 1, 2].map((k) => min(first.hi[k], ...of.map(({ hi }) => hi[k]))) as unknown as P3,
  };
};
/** Its surface moved out by so many millimetres, or in below 0: one number, or a function of the place. */
const grow = (of: Solid, ...by: (number | Far)[]): Solid => {
  solid(of, 'grow');
  const flat = by.reduce((s: number, x) => s + (typeof x === 'number' ? x : 0), 0), more = by.filter((x): x is Far => typeof x === 'function');
  return {
    d: (x, y, z) => {
      const d = of.d(x, y, z) - flat;
      if (!more.length || abs(d) > 45) return d;
      let out = d;
      for (const f of more) out -= f(x, y, z);
      return out;
    },
    ...wider(of, max(0, flat) + (more.length ? 25 : 0)),
  };
};
/** Only a skin of it, so thick, half of it inside of where its surface was. */
const shell = (of: Solid, thick: number): Solid => {
  solid(of, 'shell');
  return { d: (x, y, z) => abs(of.d(x, y, z)) - thick / 2, ...wider(of, thick / 2) };
};
/** It and its twin on the other side of the middle. What crosses the middle melts into it. */
const mirror = (of: Solid, soft = 0): Solid => {
  solid(of, 'mirror');
  const w = max(abs(of.lo[0]), abs(of.hi[0]));
  return {
    d: soft ? (x, y, z) => smin(of.d(x, y, z), of.d(-x, y, z), soft) : (x, y, z) => of.d(abs(x), y, z),
    lo: [-w, of.lo[1], of.lo[2]],
    hi: [w, of.hi[1], of.hi[2]],
  };
};
function turn(of: Solid, [ax, ay, az]: P3, about: P3 = [0, 0, 0]): Solid {
  solid(of, 'turn');
  const [a, b, c] = [ax, ay, az].map((x) => (x * PI) / 180);
  const [ca, sa, cb, sb, cc, sc] = [cos(a), sin(a), cos(b), sin(b), cos(c), sin(c)];
  const M = [
    [cc * cb, cc * sb * sa - sc * ca, cc * sb * ca + sc * sa],
    [sc * cb, sc * sb * sa + cc * ca, sc * sb * ca - cc * sa],
    [-sb, cb * sa, cb * ca],
  ];
  const [ox, oy, oz] = about;
  const corners = [0, 1, 2, 3, 4, 5, 6, 7].map((i) => {
    const p = [i & 1 ? of.hi[0] : of.lo[0], i & 2 ? of.hi[1] : of.lo[1], i & 4 ? of.hi[2] : of.lo[2]].map((x, k) => x - about[k]);
    return M.map((row, k) => row[0] * p[0] + row[1] * p[1] + row[2] * p[2] + about[k]);
  });
  return {
    d: (x, y, z) => {
      const p = x - ox, q = y - oy, r = z - oz;
      return of.d(M[0][0] * p + M[1][0] * q + M[2][0] * r + ox, M[0][1] * p + M[1][1] * q + M[2][1] * r + oy, M[0][2] * p + M[1][2] * q + M[2][2] * r + oz);
    },
    lo: [0, 1, 2].map((k) => min(...corners.map((c) => c[k]))) as unknown as P3,
    hi: [0, 1, 2].map((k) => max(...corners.map((c) => c[k]))) as unknown as P3,
  };
}
const move = (of: Solid, [mx, my, mz]: P3): Solid => ({
  d: (x, y, z) => solid(of, 'move').d(x - mx, y - my, z - mz),
  lo: [of.lo[0] + mx, of.lo[1] + my, of.lo[2] + mz],
  hi: [of.hi[0] + mx, of.hi[1] + my, of.hi[2] + mz],
});
const ALL = 1e5, half = (d: Far): Solid => ({ d, lo: [-ALL, -ALL, -ALL], hi: [ALL, ALL, ALL] });
/** Everything on one side of a height, a depth or a width. A slope is so much further for each millimetre to the right, ahead or up. */
const above = (y0: number, slope = 0): Solid => half((_x, y, z) => y0 + slope * -z - y);
const below = (y0: number, slope = 0): Solid => half((_x, y, z) => y - y0 - slope * -z);
const ahead = (z0: number): Solid => half((_x, _y, z) => z - z0);
const behind = (z0: number): Solid => half((_x, _y, z) => z0 - z);
const right = (x0: number): Solid => half((x) => x0 - x);
const left = (x0: number): Solid => half((x) => x - x0);
/** A solid of your own: how far away its surface is, and a box that it is within. */
const own = (d: Far, lo: P3, hi: P3): Solid => ({ d, lo: all3(lo, 'The low corner'), hi: all3(hi, 'The high corner') });

// FOR GROW: functions of a place that say how much further out it is there.
const segment = (x: number, y: number, z: number, [ax, ay, az]: P3, [bx, by, bz]: P3): [number, number] => {
  const dx = bx - ax;
  const dy = by - ay;
  const dz = bz - az;
  const t = clamp(((x - ax) * dx + (y - ay) * dy + (z - az) * dz) / max(dx * dx + dy * dy + dz * dz, 1e-9), 0, 1);
  return [hypot(x - ax - dx * t, y - ay - dy * t, z - az - dz * t), t];
};
/** Ridges of cloth, above 0, and creases, below: from, to, how wide, how high. They run out at both ends, and are on both sides unless `even` is false. */
const folds = (list: readonly [P3, P3, number, number][], { even = true } = {}): Far => {
  for (const [a, b, w, h] of list) {
    all3(a, 'Where a fold begins');
    all3(b, 'Where a fold ends');
    if (!(w > 0) || !Number.isFinite(h)) throw new Error('A fold is [from, to, how wide, how high].');
  }
  const boxes = list.map(([a, b, w]) => [0, 1, 2].flatMap((k) => [min(a[k], b[k]) - w * 2.6, max(a[k], b[k]) + w * 2.6]));
  return (x0, y, z) => {
    const x = even ? abs(x0) : x0;
    let out = 0;
    for (let i = 0; i < list.length; i++) {
      const b = boxes[i];
      if (x < b[0] || x > b[1] || y < b[2] || y > b[3] || z < b[4] || z > b[5]) continue;
      const [p, q, w, h] = list[i], [d, t] = segment(x, y, z, p, q);
      out += h * Math.exp(-((d / w) ** 2)) * sin(PI * clamp(t, 0.04, 0.96));
    }
    return out;
  };
};
/**
 * Wrinkles that go around a limb or a body, from `from` to `to`: how far along it each is, how wide, how high, where its middle is (0 is ahead, 90 to the
 * outside, 180 behind), how many degrees it reaches to each side of that, and how much further along its one end lies than the other.
 */
const wrinkles = (from: P3, to: P3, list: readonly (readonly number[])[], { even = true } = {}): Far => {
  const start = all3(from, 'Where wrinkles begin');
  const way = all3(to, 'Where wrinkles end').map((x, k) => x - start[k]);
  const long = hypot(...way) || 1;
  const [dx, dy, dz] = way.map((x) => x / long);
  if (list.some((one) => one.length < 3 || !(one[1] > 0) || !one.every(Number.isFinite)))
    throw new Error('A wrinkle is [how far along, how wide, how high, its middle, its reach, how much it leans].');
  // Ahead and to the outside, across the limb.
  const ahead = [dz * dx, dz * dy, dz * dz - 1];
  const size = hypot(...ahead) || 1;
  const [ax, ay, az] = ahead.map((x) => x / size);
  const outward = [ay * dz - az * dy, az * dx - ax * dz, ax * dy - ay * dx];
  const sign = outward[0] < 0 ? -1 : 1;
  const [ox, oy, oz] = outward.map((x) => x * sign);
  return (x0, y, z) => {
    const p = (even ? abs(x0) : x0) - start[0], q = y - start[1], r = z - start[2];
    const along = p * dx + q * dy + r * dz;
    if (along < -60 || along > long + 60) return 0;
    const angle = (Math.atan2(p * ox + q * oy + r * oz, p * ax + q * ay + r * az) * 180) / PI;
    let out = 0;
    for (const [at, wide, high, middle = 0, reach = 180, lean = 0] of list) {
      let off = angle - middle;
      off -= Math.round(off / 360) * 360;
      if (abs(off) >= reach) continue;
      const d = (along - at - (lean * off) / reach / 2) / wide;
      if (abs(d) < 2.6) out += high * Math.exp(-d * d) * (reach >= 180 ? 1 : cos((off / reach) * (PI / 2)) ** 2);
    }
    return out;
  };
};
type From = 'front' | 'back' | 'side' | 'top';
const seen = (from: From): ((x: number, y: number, z: number) => [number, number, boolean]) => {
  if (from === 'front') return (x, y, z) => [x, y, z < 0];
  if (from === 'back') return (x, y, z) => [x, y, z > 0];
  if (from === 'side') return (_x, y, z) => [z, y, true];
  if (from === 'top') return (x, _y, z) => [x, z, true];
  throw new Error('Choose front, back, side or top.');
};
/** A pocket, patch or badge that stands out by `high`: its middle and size as seen from that side. */
const patch = (
  from: From,
  [cx, cy]: readonly [number, number],
  [w, h]: readonly [number, number],
  high: number,
  { round = 6, soft = 2, lean = 0, even = true } = {},
): Far => {
  const at = seen(from), c = cos((lean * PI) / 180), s = sin((lean * PI) / 180);
  return (x, y, z) => {
    const [a0, b, ok] = at(x, y, z);
    if (!ok) return 0;
    const a = even && from !== 'side' ? abs(a0) : a0;
    const dx = a - cx;
    const dy = b - cy;
    const p = abs(dx * c + dy * s) - w / 2 + round;
    const q = abs(dy * c - dx * s) - h / 2 + round;
    const d = hypot(max(p, 0), max(q, 0)) + min(max(p, q), 0) - round;
    return high * step(soft, -soft, d);
  };
};
/** Anything flat that has an outline of its own, such as a lapel or a flap, which stands out by `high`. The outline is of places as seen from that side. */
const panel = (from: From, outline: readonly (readonly [number, number])[], high: number, { soft = 2, even = true } = {}): Far => {
  const at = seen(from);
  if (!Array.isArray(outline) || outline.length < 3) throw new Error('The outline of a panel is three or more places.');
  return (x, y, z) => {
    const [a0, b, ok] = at(x, y, z);
    if (!ok) return 0;
    const a = even && from !== 'side' ? abs(a0) : a0;
    let far = 1e9, inside = false;
    for (let i = 0, j = outline.length - 1; i < outline.length; j = i++) {
      const [p, q] = outline[i], [r, s] = outline[j];
      far = min(far, segment(a, b, 0, [p, q, 0], [r, s, 0])[0]);
      if (q > b !== s > b && a < ((r - p) * (b - q)) / (s - q) + p) inside = !inside;
    }
    return high * step(soft, -soft, inside ? -far : far);
  };
};
/** A seam, a strap or a welt along a line of places as seen from that side: so wide, and so high or below 0 deep. */
const line = (from: From, places: readonly (readonly [number, number])[], wide: number, high: number, { even = true, soft = 1.5 } = {}): Far => {
  const at = seen(from);
  return (x, y, z) => {
    const [a0, b, ok] = at(x, y, z);
    if (!ok) return 0;
    const a = even && from !== 'side' ? abs(a0) : a0;
    let far = 1e9;
    for (let i = 1; i < places.length; i++) far = min(far, segment(a, b, 0, [...places[i - 1], 0], [...places[i], 0])[0]);
    return high * step(wide / 2 + soft, max(0, wide / 2 - soft), far);
  };
};
/** A band around everything between two heights. */
const band =
  (low: number, high: number, out: number, soft = 1.5): Far =>
  (_x, y) =>
    out * step(low - soft, low + soft, y) * step(high + soft, high - soft, y);

/** Where the surface of a solid is, as seen from a side: a place for a button or a buckle. `out` is how far above it. */
const onto = (of: Solid, from: From | 'right' | 'left', [a, b]: readonly [number, number], out = 0): P3 => {
  solid(of, 'onto');
  const [axis, sign] = ({ front: [2, -1], back: [2, 1], side: [0, 1], right: [0, 1], left: [0, -1], top: [1, 1] } as const)[from] ?? [2, -1];
  const place = (depth: number): P3 => (axis === 2 ? [a, b, depth] : axis === 0 ? [depth, b, a] : [a, depth, b]);
  const [first, last] = sign > 0 ? [min(of.hi[axis], 3000), max(of.lo[axis], -3000)] : [max(of.lo[axis], -3000), min(of.hi[axis], 3000)];
  for (let depth = first; (last - depth) * sign < 0; depth -= sign * 0.5) if (of.d(...place(depth)) <= 0) return place(Math.round((depth + sign * out) * 100) / 100);
  throw new Error(`There is nothing at ${a}, ${b} as seen from the ${from}.`);
};

/** Places on a smooth line through all of these. */
function smooth(points: readonly (readonly number[])[], many: number): number[][] {
  const n = points.length;
  const w = points[0].length;
  const of = (i: number, k: number) => (i < 0 ? 2 * points[0][k] - points[1][k] : i >= n ? 2 * points[n - 1][k] - points[n - 2][k] : points[i][k]);
  return Array.from({ length: many }, (_, j) => {
    const t = (j / (many - 1)) * (n - 1 - 1e-9), i = Math.floor(t), u = t - i;
    return Array.from({ length: w }, (_, k) => {
      const [a, b, c, d] = [of(i - 1, k), of(i, k), of(i + 1, k), of(i + 2, k)];
      return 0.5 * (2 * b + (c - a) * u + (2 * a - 5 * b + 4 * c - d) * u * u + (3 * b - a - 3 * c + d) * u ** 3);
    });
  });
}
/**
 * A lock of hair, or anything flat that bends: places it goes through, each with how far it reaches to a side and how thick it is, and a place inside that
 * its flat side turns away from.
 */
function lock(entries: readonly (readonly [number, number, number, number, number])[], away: P3, { rows = 48, around = 24, ridge = 1.25 } = {}): Form {
  if (!Array.isArray(entries) || entries.length < 2 || entries.some((e) => !Array.isArray(e) || e.length !== 5 || !e.every(Number.isFinite)))
    throw new Error('A lock is a list of two or more [x, y, z, wide, thick].');
  const c = smooth(entries, rows);
  const at = new Float32Array(rows * around * 3);
  const normal = new Float32Array(rows * around * 3);
  const index: number[] = [];
  const sub = (a: number[], b: readonly number[]) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const dot = (a: number[], b: number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const unit = (a: number[]) => {
    const l = hypot(...a) || 1;
    return a.map((x) => x / l);
  };
  const cross = (a: number[], b: number[]) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const E = c.map((_, i) => unit(sub(c[min(rows - 1, i + 1)], c[max(0, i - 1)])));
  const square = (m: number[], e: number[]) => {
    const k = dot(m, e);
    return unit(m.map((x, j) => x - e[j] * k));
  };
  let M = c.map((p, i) => square(sub(p, away), E[i]));
  for (let r = 0; r < 8; r++)
    M = M.map((m, i) =>
      square(
        m.map((x, k) => (M[max(0, i - 1)][k] + 2 * x + M[min(rows - 1, i + 1)][k]) / 4),
        E[i],
      ),
    );
  c.forEach((p, i) => {
    const S = cross(E[i], M[i]), w = max(0.5, p[3]), h = max(0.5, p[4]);
    for (let j = 0; j < around; j++) {
      const a = (j / around) * 2 * PI, x = cos(a), up = sin(a) >= -1e-9, y = up ? 1 - abs(x) ** ridge : -(1 - x * x) * 0.5;
      for (let k = 0; k < 3; k++) at[(i * around + j) * 3 + k] = p[k] + S[k] * w * x + M[i][k] * h * y;
    }
  });
  const P = (i: number, j: number) => {
    const k = (i * around + ((j + around) % around)) * 3;
    return [at[k], at[k + 1], at[k + 2]];
  };
  for (let i = 0; i < rows; i++)
    for (let j = 0; j < around; j++) {
      let n = unit(cross(sub(P(i, j + 1), P(i, j - 1)), sub(P(min(rows - 1, i + 1), j), P(max(0, i - 1), j))));
      if (dot(n, sub(P(i, j), c[i])) < 0) n = n.map((x) => -x);
      normal.set(n, (i * around + j) * 3);
    }
  const face = (a: number, b: number, d: number) => {
    const [p, q, r] = [a, b, d].map((i) => [at[i * 3], at[i * 3 + 1], at[i * 3 + 2]]);
    const n = cross(sub(q, p), sub(r, p));
    const k = [normal[a * 3], normal[a * 3 + 1], normal[a * 3 + 2]];
    if (dot(n, k) < 0) index.push(a, d, b);
    else index.push(a, b, d);
  };
  for (let i = 0; i + 1 < rows; i++)
    for (let j = 0; j < around; j++) {
      const [a, b, d, e] = [i * around + j, i * around + ((j + 1) % around), (i + 1) * around + ((j + 1) % around), (i + 1) * around + j];
      face(a, b, d);
      face(a, d, e);
    }
  for (const i of [0, rows - 1]) for (let j = 1; j + 1 < around; j++) face(i * around, i * around + j, i * around + j + 1);
  return { at, normal, index: Uint32Array.from(index) };
}
/** The same on the other side of the middle. */
const twin = ({ at, normal, index }: Form): Form => {
  const flip = (of: Float32Array) => of.map((x, i) => (i % 3 ? x : -x));
  return { at: flip(at), normal: flip(normal), index: index.map((_, i) => index[i - (i % 3) + [0, 2, 1][i % 3]]) };
};

export const shapes = {
  ball, limb, box, hoop, own, join, cut, keep, grow, shell, mirror, turn, move, above,
  below, ahead, behind, right, left, folds, wrinkles, patch, panel, line, band, lock, twin, onto, step,
};
