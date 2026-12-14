// kernel.js -- a small modelling kernel. No dependency (three is only used by the caller).
// A Part is a polygon soup with shared indices: v = [[x,y,z],...], f = [[i,j,k] or [i,j,k,l],...].
// Front faces are anticlockwise. Parts are transformed, then added to a Builder under a finish
// name; the Builder merges everything with one finish into one indexed buffer (one draw call),
// recomputing normals with an angle limit so hard edges stay hard and curved surfaces smooth.

const TAU = Math.PI * 2;
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const mul = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len = (a) => Math.hypot(a[0], a[1], a[2]);
const norm = (a) => { const l = len(a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
const lerp3 = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
export const V = { sub, add, mul, dot, cross, len, norm, lerp: lerp3 };

// deterministic random
export function rng(seed = 1) {
  let s = seed >>> 0 || 1;
  const r = () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; };
  r.range = (a, b) => a + (b - a) * r();
  r.pick = (arr) => arr[Math.floor(r() * arr.length)];
  r.chance = (p) => r() < p;
  return r;
}

export class Part {
  constructor(v = [], f = []) { this.v = v; this.f = f; this.solid = false; this.uv = null; this.angle = 40; }
  clone() { const p = new Part(this.v.map((a) => a.slice()), this.f.map((a) => a.slice())); p.solid = this.solid; p.angle = this.angle; if (this.uv) p.uv = this.uv.map((a) => a.slice()); return p; }
  apply(fn) { for (let i = 0; i < this.v.length; i++) this.v[i] = fn(this.v[i], i); return this; }
  translate(x, y, z) { for (const p of this.v) { p[0] += x; p[1] += y; p[2] += z; } return this; }
  scale(sx, sy = sx, sz = sx) { for (const p of this.v) { p[0] *= sx; p[1] *= sy; p[2] *= sz; } if (sx * sy * sz < 0) this.flip(); return this; }
  rotX(a) { const c = Math.cos(a), s = Math.sin(a); for (const p of this.v) { const y = p[1], z = p[2]; p[1] = y * c - z * s; p[2] = y * s + z * c; } return this; }
  rotY(a) { const c = Math.cos(a), s = Math.sin(a); for (const p of this.v) { const x = p[0], z = p[2]; p[0] = x * c + z * s; p[2] = -x * s + z * c; } return this; }
  rotZ(a) { const c = Math.cos(a), s = Math.sin(a); for (const p of this.v) { const x = p[0], y = p[1]; p[0] = x * c - y * s; p[1] = x * s + y * c; } return this; }
  flip() { for (const f of this.f) f.reverse(); return this; }
  smooth(deg) { this.angle = deg; return this; }
  merge(o) { const n = this.v.length; for (const p of o.v) this.v.push(p.slice()); for (const f of o.f) this.f.push(f.map((i) => i + n)); if (this.uv && o.uv) for (const u of o.uv) this.uv.push(u.slice()); this.solid = this.solid && o.solid; return this; }
  // weld coincident vertices (positions within eps)
  weld(eps = 1e-4) {
    const map = new Map(), nv = [], remap = new Array(this.v.length), k = 1 / eps;
    for (let i = 0; i < this.v.length; i++) {
      const p = this.v[i], key = Math.round(p[0] * k) + ',' + Math.round(p[1] * k) + ',' + Math.round(p[2] * k);
      let id = map.get(key); if (id === undefined) { id = nv.length; nv.push(p); map.set(key, id); }
      remap[i] = id;
    }
    this.v = nv; this.uv = null;
    this.f = this.f.map((f) => f.map((i) => remap[i])).filter((f) => new Set(f).size >= 3);
    return this;
  }
}
export const merge = (...parts) => { const out = new Part(); out.solid = true; for (const p of parts.flat()) out.merge(p); return out; };

// ---------- 2D profiles (anticlockwise lists of [x,y]) ----------
export const rect = (w, h) => [[-w / 2, -h / 2], [w / 2, -h / 2], [w / 2, h / 2], [-w / 2, h / 2]];
export function circle(r, n = 16, ry = r) { const o = []; for (let i = 0; i < n; i++) { const a = i / n * TAU; o.push([Math.cos(a) * r, Math.sin(a) * ry]); } return o; }
// rounded rectangle; seg = 1 gives a chamfer, more gives a fillet. Always 4*(seg+1) points.
export function rrect(w, h, r, seg = 3) {
  r = Math.max(1e-4, Math.min(r, w / 2 - 1e-4, h / 2 - 1e-4));
  const o = [], cs = [[w / 2 - r, h / 2 - r, 0], [-w / 2 + r, h / 2 - r, 1], [-w / 2 + r, -h / 2 + r, 2], [w / 2 - r, -h / 2 + r, 3]];
  for (const [cx, cy, q] of cs) for (let i = 0; i <= seg; i++) { const a = (q + i / seg) * Math.PI / 2; o.push([cx + Math.cos(a) * r, cy + Math.sin(a) * r]); }
  return o;
}

// ---------- curves ----------
export function catmull(pts, per = 8, closed = false) {
  const n = pts.length, out = [], P = (i) => closed ? pts[(i % n + n) % n] : pts[Math.max(0, Math.min(n - 1, i))];
  const segs = closed ? n : n - 1;
  for (let s = 0; s < segs; s++) {
    const p0 = P(s - 1), p1 = P(s), p2 = P(s + 1), p3 = P(s + 2);
    for (let j = 0; j < per; j++) {
      const t = j / per, t2 = t * t, t3 = t2 * t, o = [0, 0, 0];
      for (let k = 0; k < 3; k++) o[k] = 0.5 * (2 * p1[k] + (-p0[k] + p2[k]) * t + (2 * p0[k] - 5 * p1[k] + 4 * p2[k] - p3[k]) * t2 + (-p0[k] + 3 * p1[k] - 3 * p2[k] + p3[k]) * t3);
      out.push(o);
    }
  }
  if (!closed) out.push(pts[n - 1].slice());
  return out;
}
// a cable hanging between a and b with the given drop at mid span
export function sag(a, b, drop, n = 14) { const o = []; for (let i = 0; i <= n; i++) { const t = i / n, p = lerp3(a, b, t); p[1] -= drop * 4 * t * (1 - t); o.push(p); } return o; }
// polyline with rounded corners (pipes with elbows)
export function fillet(pts, r = 0.05, seg = 4) {
  const o = [pts[0]];
  for (let i = 1; i < pts.length - 1; i++) {
    const a = pts[i - 1], b = pts[i], c = pts[i + 1], d1 = norm(sub(a, b)), d2 = norm(sub(c, b));
    const rr = Math.min(r, len(sub(a, b)) * 0.45, len(sub(c, b)) * 0.45), p1 = add(b, mul(d1, rr)), p2 = add(b, mul(d2, rr));
    for (let j = 0; j <= seg; j++) { const t = j / seg; o.push(lerp3(lerp3(p1, b, t), lerp3(b, p2, t), t)); }
  }
  o.push(pts[pts.length - 1]); return o;
}

// ---------- surfaces ----------
// loft: skin a list of rings (each the same number of 3D points). ring closed by default.
export function loft(rings, { closed = true, capA = true, capB = true, loop = false } = {}) {
  const p = new Part(), n = rings[0].length, m = rings.length;
  for (const r of rings) for (const q of r) p.v.push(q.slice(0, 3));
  const rows = loop ? m : m - 1, cols = closed ? n : n - 1;
  for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) {
    const a = j * n + i, b = j * n + (i + 1) % n, c = ((j + 1) % m) * n + (i + 1) % n, d = ((j + 1) % m) * n + i;
    p.f.push([a, b, c, d]);
  }
  if (!loop && closed) {
    const cap = (j, rev) => { const c = [0, 0, 0]; for (const q of rings[j]) { c[0] += q[0] / n; c[1] += q[1] / n; c[2] += q[2] / n; } const ci = p.v.length; p.v.push(c); for (let i = 0; i < n; i++) { const a = j * n + i, b = j * n + (i + 1) % n; p.f.push(rev ? [ci, b, a] : [ci, a, b]); } };
    if (capA) cap(0, true); if (capB) cap(m - 1, false);
    p.solid = capA && capB;
  } else if (loop && closed) p.solid = true;
  return p;
}
// hull: loft through cross-section stations stacked along an axis. Each station:
// { at: distance along axis, w, h, r (corner radius), seg, ox, oy (offset of the section) }
export function hull(stations, { axis = 'y', seg = 3, capA = true, capB = true } = {}) {
  const rings = stations.map((s) => rrect(s.w, s.h, s.r ?? 0.01, s.seg ?? seg).map(([x, y]) => {
    x += s.ox || 0; y += s.oy || 0;
    return axis === 'y' ? [x, s.at, -y] : axis === 'z' ? [x, y, s.at] : [s.at, y, -x];
  }));
  return loft(rings, { capA, capB });
}
// a box with every edge bevelled (r) -- the replacement for the plain box. Centred on x,z; sits on y=0 unless centre.
export function bbox(w, h, d, r = 0.01, { seg = 2, centre = false } = {}) {
  r = Math.min(r, w / 2.2, h / 2.2, d / 2.2);
  const st = [], k = seg;
  for (let i = 0; i <= k; i++) { const a = i / k * Math.PI / 2, ins = r * (1 - Math.sin(a)); st.push({ at: r * (1 - Math.cos(a)), w: w - 2 * ins, h: d - 2 * ins, r: Math.max(r - ins, r * 0.15) }); }
  for (let i = k; i >= 0; i--) { const a = i / k * Math.PI / 2, ins = r * (1 - Math.sin(a)); st.push({ at: h - r * (1 - Math.cos(a)), w: w - 2 * ins, h: d - 2 * ins, r: Math.max(r - ins, r * 0.15) }); }
  const p = hull(st, { seg });
  if (centre) p.translate(0, -h / 2, 0);
  return p;
}
// prism: extrude a 2D profile along z (0..depth) with an optional bevel at both ends.
export function prism(profile, depth, { bevel = 0 } = {}) {
  const c = [0, 0]; for (const q of profile) { c[0] += q[0] / profile.length; c[1] += q[1] / profile.length; }
  const ins = (k) => profile.map(([x, y]) => { const dx = x - c[0], dy = y - c[1], l = Math.hypot(dx, dy) || 1; return [x - dx / l * k, y - dy / l * k]; });
  const st = bevel > 0 ? [[0, bevel], [bevel, 0], [depth - bevel, 0], [depth, bevel]] : [[0, 0], [depth, 0]];
  return loft(st.map(([z, k]) => ins(k).map(([x, y]) => [x, y, z])));
}
// revolve a profile [[radius, y], ...] about the y axis.
export function revolve(profile, seg = 24, { arc = TAU } = {}) {
  const full = arc >= TAU - 1e-6, n = full ? seg : seg + 1, rings = [];
  for (const [r, y] of profile) { const ring = []; for (let i = 0; i < n; i++) { const a = -i / seg * arc; ring.push([Math.cos(a) * r, y, Math.sin(a) * r]); } rings.push(ring); }
  const closedProfile = profile[0][0] < 1e-6 && profile[profile.length - 1][0] < 1e-6;
  const p = loft(rings, { closed: full, capA: !closedProfile, capB: !closedProfile });
  if (closedProfile) { p.weld(); p.solid = full; }
  return p;
}
// sweep a circular (or given) section along a path. radius may be a number or fn(t).
export function sweep(path, radius = 0.02, { sides = 8, closed = false, profile = null, cap = true, twist = 0 } = {}) {
  const n = path.length, rings = [];
  let t0 = norm(sub(path[1], path[0]));
  let nrm = Math.abs(t0[1]) < 0.9 ? norm(cross(t0, [0, 1, 0])) : norm(cross(t0, [1, 0, 0]));
  for (let i = 0; i < n; i++) {
    const a = closed ? path[(i - 1 + n) % n] : path[Math.max(0, i - 1)], b = closed ? path[(i + 1) % n] : path[Math.min(n - 1, i + 1)];
    const t = norm(sub(b, a));
    nrm = norm(sub(nrm, mul(t, dot(nrm, t)))); // parallel transport
    const bin = cross(t, nrm), r = typeof radius === 'function' ? radius(i / (n - 1)) : radius, ring = [];
    const sec = profile || circle(1, sides);
    for (const [sx, sy] of sec) {
      const ca = Math.cos(twist * i), sa = Math.sin(twist * i), x = (sx * ca - sy * sa) * (profile ? 1 : r), y = (sx * sa + sy * ca) * (profile ? 1 : r);
      ring.push([path[i][0] + nrm[0] * x + bin[0] * y, path[i][1] + nrm[1] * x + bin[1] * y, path[i][2] + nrm[2] * x + bin[2] * y]);
    }
    rings.push(ring);
  }
  const p = loft(rings, { loop: closed, capA: cap, capB: cap });
  p.angle = 50; return p;
}
export const tube = (pts, r, o = {}) => sweep(o.smooth === false ? pts : catmull(pts, o.per || 6), r, o);
export const torus = (R, r, seg = 24, sides = 8) => { const path = []; for (let i = 0; i < seg; i++) { const a = i / seg * TAU; path.push([Math.cos(a) * R, 0, Math.sin(a) * R]); } return sweep(path, r, { sides, closed: true }); };
// rectangular frame (window frame, sign rim): bar width, depth along +z, in the xy plane centred.
export function frame(w, h, bar, depth, { r = 0 } = {}) {
  const cs = [[-1, -1], [1, -1], [1, 1], [-1, 1]];
  const rings = cs.map(([sx, sy]) => [[sx * w / 2, sy * h / 2, 0], [sx * (w / 2 - bar), sy * (h / 2 - bar), 0], [sx * (w / 2 - bar), sy * (h / 2 - bar), depth], [sx * w / 2, sy * h / 2, depth]]);
  const p = loft(rings, { loop: true }); p.angle = 30; return p;
}
// wall with rectangular openings and reveals. Wall face in the xy plane at z=0 facing +z, from
// (0,0) to (w,h). openings: [{x,y,w,h}] (lower-left corner). Reveal sides go back by depth.
export function wall(w, h, openings = [], depth = 0.2, { back = false } = {}) {
  const xs = new Set([0, w]), ys = new Set([0, h]);
  for (const o of openings) { xs.add(o.x); xs.add(o.x + o.w); ys.add(o.y); ys.add(o.y + o.h); }
  const X = [...xs].filter((x) => x >= 0 && x <= w).sort((a, b) => a - b), Y = [...ys].filter((y) => y >= 0 && y <= h).sort((a, b) => a - b);
  const p = new Part(), idx = new Map();
  const vid = (x, y, z) => { const k = x + ',' + y + ',' + z; let i = idx.get(k); if (i === undefined) { i = p.v.length; p.v.push([x, y, z]); idx.set(k, i); } return i; };
  const hole = (cx, cy) => openings.some((o) => cx > o.x && cx < o.x + o.w && cy > o.y && cy < o.y + o.h);
  for (let i = 0; i < X.length - 1; i++) for (let j = 0; j < Y.length - 1; j++) {
    if (hole((X[i] + X[i + 1]) / 2, (Y[j] + Y[j + 1]) / 2)) continue;
    p.f.push([vid(X[i], Y[j], 0), vid(X[i + 1], Y[j], 0), vid(X[i + 1], Y[j + 1], 0), vid(X[i], Y[j + 1], 0)]);
  }
  for (const o of openings) {
    const x0 = o.x, x1 = o.x + o.w, y0 = o.y, y1 = o.y + o.h, d = -(o.depth ?? depth), n = p.v.length;
    p.v.push([x0, y0, 0], [x1, y0, 0], [x1, y1, 0], [x0, y1, 0], [x0, y0, d], [x1, y0, d], [x1, y1, d], [x0, y1, d]);
    p.f.push([n + 1, n + 5, n + 4, n], [n + 2, n + 6, n + 5, n + 1], [n + 3, n + 7, n + 6, n + 2], [n, n + 4, n + 7, n + 3]);
    if (back || o.back) p.f.push([n + 4, n + 7, n + 6, n + 5].reverse());
  }
  p.angle = 20; return p;
}
// surface patch from a function (u,v in 0..1) -> [x,y,z]
export function grid(nu, nv, fn) {
  const p = new Part();
  for (let j = 0; j <= nv; j++) for (let i = 0; i <= nu; i++) p.v.push(fn(i / nu, j / nv));
  for (let j = 0; j < nv; j++) for (let i = 0; i < nu; i++) { const a = j * (nu + 1) + i; p.f.push([a, a + 1, a + nu + 2, a + nu + 1]); }
  p.angle = 60; return p;
}
export const quad = (a, b, c, d) => new Part([a, b, c, d], [[0, 1, 2, 3]]);

// ---------- modifiers ----------
// Catmull-Clark subdivision (works on welded polygon meshes with or without boundary)
export function subdivide(part, iters = 1) {
  let p = part.clone().weld();
  for (let it = 0; it < iters; it++) {
    const nv = p.v.length, F = p.f, fp = F.map((f) => { const c = [0, 0, 0]; for (const i of f) { c[0] += p.v[i][0] / f.length; c[1] += p.v[i][1] / f.length; c[2] += p.v[i][2] / f.length; } return c; });
    const edges = new Map(), ek = (a, b) => a < b ? a * nv + b : b * nv + a;
    F.forEach((f, fi) => f.forEach((a, i) => { const b = f[(i + 1) % f.length], k = ek(a, b); let e = edges.get(k); if (!e) edges.set(k, e = { a, b, fs: [] }); e.fs.push(fi); }));
    const out = new Part(); out.solid = p.solid; out.angle = 60;
    const vF = Array.from({ length: nv }, () => []), vE = Array.from({ length: nv }, () => []);
    F.forEach((f, fi) => f.forEach((i) => vF[i].push(fi)));
    for (const e of edges.values()) { vE[e.a].push(e); vE[e.b].push(e); }
    for (let i = 0; i < nv; i++) {
      const P = p.v[i], bE = vE[i].filter((e) => e.fs.length === 1);
      if (bE.length >= 2) { let q = mul(P, 0.75); for (const e of bE.slice(0, 2)) q = add(q, mul(p.v[e.a === i ? e.b : e.a], 0.125)); out.v.push(q); continue; }
      const n = vF[i].length; if (n < 3) { out.v.push(P.slice()); continue; }
      let Fa = [0, 0, 0], R = [0, 0, 0];
      for (const fi of vF[i]) Fa = add(Fa, mul(fp[fi], 1 / n));
      for (const e of vE[i]) R = add(R, mul(lerp3(p.v[e.a], p.v[e.b], 0.5), 1 / vE[i].length));
      out.v.push(mul(add(add(Fa, mul(R, 2)), mul(P, n - 3)), 1 / n));
    }
    const fIdx = fp.map((c) => { out.v.push(c); return out.v.length - 1; });
    for (const e of edges.values()) { const m = lerp3(p.v[e.a], p.v[e.b], 0.5); e.i = out.v.length; out.v.push(e.fs.length === 2 ? mul(add(add(m, m), add(fp[e.fs[0]], fp[e.fs[1]])), 0.25) : m); }
    F.forEach((f, fi) => f.forEach((a, i) => { const b = f[(i + 1) % f.length], z = f[(i - 1 + f.length) % f.length]; out.f.push([a, edges.get(ek(a, b)).i, fIdx[fi], edges.get(ek(z, a)).i]); }));
    p = out;
  }
  return p;
}
function faceNormal(v, f) { let n = [0, 0, 0]; for (let i = 0; i < f.length; i++) { const a = v[f[i]], b = v[f[(i + 1) % f.length]]; n[0] += (a[1] - b[1]) * (a[2] + b[2]); n[1] += (a[2] - b[2]) * (a[0] + b[0]); n[2] += (a[0] - b[0]) * (a[1] + b[1]); } return n; }
// solidify: give an open surface thickness t (extruded against its normals)
export function solidify(part, t) {
  const p = part.clone().weld(), nv = p.v.length, vn = p.v.map(() => [0, 0, 0]);
  for (const f of p.f) { const n = faceNormal(p.v, f); for (const i of f) { vn[i][0] += n[0]; vn[i][1] += n[1]; vn[i][2] += n[2]; } }
  const edges = new Map();
  for (const f of p.f) f.forEach((a, i) => { const b = f[(i + 1) % f.length], k = a < b ? a * nv + b : b * nv + a; const e = edges.get(k); if (e) e.c++; else edges.set(k, { a, b, c: 1 }); });
  for (let i = 0; i < nv; i++) { const n = norm(vn[i]); p.v.push([p.v[i][0] - n[0] * t, p.v[i][1] - n[1] * t, p.v[i][2] - n[2] * t]); }
  const nf = p.f.length; for (let i = 0; i < nf; i++) p.f.push(p.f[i].map((k) => k + nv).reverse());
  for (const e of edges.values()) if (e.c === 1) p.f.push([e.b, e.a, e.a + nv, e.b + nv]);
  p.solid = true; return p;
}
export function displace(part, fn) { return part.apply((q, i) => fn(q, i)); }
// cheap value noise for displacement
export function noise3(x, y, z) {
  const h = (i, j, k) => { let n = Math.imul(i, 374761393) + Math.imul(j, 668265263) + Math.imul(k, 2147483647); n = Math.imul(n ^ (n >>> 13), 1274126177); return ((n ^ (n >>> 16)) >>> 0) / 4294967296; };
  const xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z), s = (t) => t * t * (3 - 2 * t), u = s(x - xi), v = s(y - yi), w = s(z - zi);
  const L = (a, b, t) => a + (b - a) * t;
  return L(L(L(h(xi, yi, zi), h(xi + 1, yi, zi), u), L(h(xi, yi + 1, zi), h(xi + 1, yi + 1, zi), u), v), L(L(h(xi, yi, zi + 1), h(xi + 1, yi, zi + 1), u), L(h(xi, yi + 1, zi + 1), h(xi + 1, yi + 1, zi + 1), u), v), w);
}

// ---------- builder: merge parts into one buffer per finish, with normals by angle, and audit ----------
export class Builder {
  constructor() { this.buckets = new Map(); this.audit = { parts: 0, triangles: 0, vertices: 0, degenerate: 0, openEdges: 0, openParts: 0, flippedParts: 0, solidParts: 0, byFinish: {}, worst: [] }; this.origin = null; }
  // place: optional {x,y,z,yaw} applied to the part before it is stored
  add(part, finish, tint = [1, 1, 1], label = '') {
    let b = this.buckets.get(finish); if (!b) this.buckets.set(finish, b = { pos: [], nrm: [], col: [], uv: [], idx: [], n: 0 });
    const p = part, v = p.v, cosL = Math.cos((p.angle ?? 40) * Math.PI / 180), hasUv = !!p.uv;
    // weld ids
    const wid = new Int32Array(v.length), map = new Map(); let nw = 0;
    for (let i = 0; i < v.length; i++) { const q = v[i], k = Math.round(q[0] * 2e4) + ',' + Math.round(q[1] * 2e4) + ',' + Math.round(q[2] * 2e4); let id = map.get(k); if (id === undefined) { id = nw++; map.set(k, id); } wid[i] = id; }
    const fn = [], fa = [], adj = Array.from({ length: nw }, () => []);
    let deg = 0;
    p.f.forEach((f, fi) => { const n = faceNormal(v, f), l = len(n); fa.push(l); fn.push(l > 1e-12 ? [n[0] / l, n[1] / l, n[2] / l] : [0, 0, 0]); if (l < 1e-10) deg++; for (const i of f) adj[wid[i]].push(fi); });
    // audit: edges, volume
    const A = this.audit; A.parts++; A.degenerate += deg; if (deg) { A.degParts = A.degParts || {}; A.degParts[label || finish] = (A.degParts[label || finish] || 0) + deg; }
    if (p.solid) {
      A.solidParts++;
      const ec = new Map(); let open = 0, vol = 0;
      for (const f of p.f) { for (let i = 0; i < f.length; i++) { const a = wid[f[i]], c = wid[f[(i + 1) % f.length]]; if (a === c) continue; const k = a * nw + c; ec.set(k, (ec.get(k) || 0) + 1); } for (let i = 1; i < f.length - 1; i++) { const a = v[f[0]], c = v[f[i]], d = v[f[i + 1]]; vol += dot(a, cross(c, d)) / 6; } }
      for (const [k, c] of ec) { const a = Math.floor(k / nw), b2 = k % nw; if ((ec.get(b2 * nw + a) || 0) !== c) open++; }
      if (open) { A.openEdges += open; A.openParts++; if (A.worst.length < 12) A.worst.push(`${label || finish}: ${open} open edges`); }
      // signed volume about the part's own centroid offset is translation-invariant only for closed parts
      if (!open && vol < 0) { A.flippedParts++; if (A.worst.length < 12) A.worst.push(`${label || finish}: inside-out`); }
    }
    // emit with smoothing by angle
    const corner = new Map(); let tris = 0;
    p.f.forEach((f, fi) => {
      if (fa[fi] < 1e-12) return;
      const ids = f.map((vi) => {
        const w = wid[vi]; let nx = 0, ny = 0, nz = 0; const n0 = fn[fi];
        for (const g of adj[w]) { const ng = fn[g]; if (ng[0] * n0[0] + ng[1] * n0[1] + ng[2] * n0[2] >= cosL) { nx += ng[0] * fa[g]; ny += ng[1] * fa[g]; nz += ng[2] * fa[g]; } }
        const l = Math.hypot(nx, ny, nz) || 1; nx /= l; ny /= l; nz /= l;
        const key = (hasUv ? vi : w) + '|' + Math.round(nx * 50) + ',' + Math.round(ny * 50) + ',' + Math.round(nz * 50);
        let id = corner.get(key);
        if (id === undefined) { id = b.n++; corner.set(key, id); const q = v[vi]; b.pos.push(q[0], q[1], q[2]); b.nrm.push(nx, ny, nz); b.col.push(tint[0], tint[1], tint[2]); if (hasUv) b.uv.push(p.uv[vi][0], p.uv[vi][1]); else b.uv.push(0, 0); }
        return id;
      });
      for (let i = 1; i < ids.length - 1; i++) { b.idx.push(ids[0], ids[i], ids[i + 1]); tris++; }
    });
    A.triangles += tris; A.byFinish[finish] = (A.byFinish[finish] || 0) + tris;
    return this;
  }
  // returns { finish: { position, normal, color, uv, index } } as typed arrays
  finish() {
    const out = {};
    for (const [name, b] of this.buckets) { out[name] = { position: new Float32Array(b.pos), normal: new Float32Array(b.nrm), color: new Float32Array(b.col), uv: new Float32Array(b.uv), index: b.n > 65535 ? new Uint32Array(b.idx) : new Uint16Array(b.idx) }; this.audit.vertices += b.n; }
    this.audit.drawCalls = this.buckets.size;
    return out;
  }
}
// placement helper: a scoped adder that turns (yaw about y) and moves parts into place
export function placer(builder, x, y, z, yaw = 0) {
  return (part, finish, tint, label) => builder.add(part.rotY(yaw).translate(x, y, z), finish, tint, label);
}
