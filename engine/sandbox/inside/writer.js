// The mesh writer a block's program draws its outside with. What a program may rely on is written in
// engine/program.d.ts (MeshWriter), and nowhere else.
//
// This is plain script text with no imports. It runs unchanged in the worker of a visitor's sandbox
// (./boot.js evaluates it beside the kit) and in the process a block's host checks a folder with, so
// it uses nothing but the language and asks neither which it is. It leaves one name behind,
// self.__mv_writer ({ MeshBuilder, MeshError }), which whoever evaluated it takes and removes.
// ./outside.js makes a writer for the one call of a program's `outside`.
//
// The drawing calls are of two families:
//   pieces    box, beam, rod, sphere, tri, quad, push, pop
//   surfaces  add, triangle, loft, ribbon
//
// A finished mesh is one buffer of 20 bytes a vertex and 6 a triangle, little endian:
//   position  Float32 x3 for every vertex   metres, in the block's frame (the origin in the middle of the box's floor)
//   normal    Int8 x4 for every vertex      read as -1..1: x, y, z; the fourth byte is the kind
//   paint     Uint8 x4 for every vertex     read as 0..1: red, green, blue (sRGB), shade * 128
//   index     Uint16 x3 for every triangle
// Typed arrays write in the machine's byte order, which is little endian wherever this runs.
// The same shape is what mv_mesh::place checks, so the layout is written in two places: here and
// in crates/mesh.
//
// The writer runs beside the program's own code, which can reach past it. Its checks are for the
// author: early, and with the line of the call. What protects a visitor is the check outside
// (the gate, ../checks.ts, and the rule it holds a mesh to).
self.__mv_writer = (function () {
  'use strict';

  /** The kinds of surface content has, by the number written into a vertex. */
  const KINDS = ['matte', 'glow'];
  const VERTEX_BYTES = 20;
  const TRIANGLE_BYTES = 6;
  /** The index is 16 bits, so a mesh has at most this many vertices. */
  const MAX_VERTICES = 65535;
  const MAX_TRIANGLES = 131070;
  /** The most sides or rings a round piece has, so that a slip of the hand is told as one. */
  const MAX_SIDES = 255;

  class MeshError extends Error {
    /**
     * `code` is one of: vertices, triangles, not-finite, index, argument, unbalanced.
     * `call` is the drawing call that was running.
     */
    constructor(code, call, message) {
      super(call ? `${call}(): ${message}` : message);
      this.name = 'MeshError';
      this.code = code;
      this.call = call;
    }
  }

  const STYLE_KEYS = ['colour', 'kind', 'shade'];
  const HINTS = { dye: 'colour', tint: 'colour', surface: 'kind', glow: "kind: 'glow'", emissive: "kind: 'glow'", ao: 'shade' };
  const finite = (x) => typeof x === 'number' && x - x === 0;
  const fmt = (x) => (typeof x === 'number' ? String(Math.round(x * 1000) / 1000) : String(x));
  /** A value as an error message quotes it. NaN and undefined are written out, which JSON would hide. */
  const show = (x) => {
    if (Array.isArray(x)) return `[${x.slice(0, 8).map(show).join(', ')}${x.length > 8 ? ', ...' : ''}]`;
    if (typeof x === 'number' || x === undefined) return String(x);
    try { return JSON.stringify(x) ?? String(x); } catch (_) { return String(x); }
  };

  /** A 3x4 matrix as 12 numbers, column by column: the three axes, then the origin. */
  function multiply(a, b) {
    const out = new Float64Array(12);
    for (let c = 0; c < 4; c++) {
      const x = b[c * 3], y = b[c * 3 + 1], z = b[c * 3 + 2];
      for (let r = 0; r < 3; r++) out[c * 3 + r] = a[r] * x + a[3 + r] * y + a[6 + r] * z + (c === 3 ? a[9 + r] : 0);
    }
    return out;
  }

  /** What turns a normal when `m` moves the points: the inverse of its 3x3 part, transposed. Also the sign of its determinant. */
  function normalMatrix(m) {
    const a = m[0], b = m[3], c = m[6], d = m[1], e = m[4], f = m[7], g = m[2], h = m[5], i = m[8];
    const A = e * i - f * h, B = f * g - d * i, C = d * h - e * g;
    const det = a * A + b * B + c * C;
    if (!(Math.abs(det) > 1e-18)) return null;
    const s = 1 / det;
    // The cofactors are already the inverse transposed. Stored column by column, like `m`.
    return { n: [A * s, (c * h - b * i) * s, (b * f - c * e) * s, B * s, (a * i - c * g) * s, (c * d - a * f) * s, C * s, (b * g - a * h) * s, (a * e - b * d) * s], flip: det < 0 };
  }

  /** The writer. A program's `outside` is handed one and sees its drawing calls (the MeshWriter interface of engine/program.d.ts). */
  class MeshBuilder {
    /** The arrays are made at the caps once and never grow, so the caps are also the most memory a program can make the writer hold. */
    constructor() {
      this._position = new Float32Array(MAX_VERTICES * 3);
      this._normal = new Int8Array(MAX_VERTICES * 4);
      this._paint = new Uint8Array(MAX_VERTICES * 4);
      this._index = new Uint16Array(MAX_TRIANGLES * 3);
      this._count = 0;
      this._size = 0;
      this._stack = [];
      this._m = null;
      this._n = null;
      this._flip = false;
      this._failed = null;
      this._call = '';
      this._r = this._g = this._b = 255;
      this._kind = 0;
      this._shade = 128;
    }

    /** How many vertices and triangles are written so far. */
    get vertices() { return this._count; }
    get triangles() { return this._size / 3; }

    // ---- errors ----

    _fail(code, message) {
      const error = new MeshError(code, this._call, message);
      // The first error stays: a program that catches it and carries on still fails at the end.
      this._failed ??= error;
      throw error;
    }

    /** Marks which drawing call is running, for the error messages. The outermost call wins. */
    _enter(name) {
      if (this._failed) throw this._failed;
      if (this._call) return false;
      this._call = name;
      return true;
    }

    _leave(entered) {
      if (entered) this._call = '';
    }

    _number(name, value) {
      if (!finite(value)) this._fail('not-finite', `${name} is ${show(value)}, which is not a number that can be drawn`);
      return value;
    }

    _vec(name, value) {
      if (!value || !finite(value[0]) || !finite(value[1]) || !finite(value[2])) {
        this._fail('not-finite', `${name} must be [x, y, z] with three finite numbers, and is ${show(value)}`);
      }
      return value;
    }

    /** How many sides or rings a round piece has: a whole number from `least` to MAX_SIDES. */
    _sides(what, value, least) {
      const n = Math.floor(value);
      if (!(n >= least && n <= MAX_SIDES)) this._fail('argument', `${what} are from ${least} to ${MAX_SIDES}, and this is ${show(value)}`);
      return n;
    }

    // ---- style ----

    _colour(colour) {
      if (typeof colour === 'number' && colour >= 0 && colour <= 0xffffff && Number.isInteger(colour)) {
        this._r = colour >> 16; this._g = (colour >> 8) & 255; this._b = colour & 255;
        return;
      }
      if (typeof colour === 'string' && /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(colour)) {
        const hex = colour.length === 4 ? colour[1] + colour[1] + colour[2] + colour[2] + colour[3] + colour[3] : colour.slice(1);
        return this._colour(parseInt(hex, 16));
      }
      if (colour && typeof colour !== 'string' && colour.length === 3 && finite(colour[0]) && finite(colour[1]) && finite(colour[2])) {
        const byte = (c) => Math.round(Math.min(1, Math.max(0, c)) * 255);
        this._r = byte(colour[0]); this._g = byte(colour[1]); this._b = byte(colour[2]);
        return;
      }
      this._fail('argument', `a colour is 0xRRGGBB, '#rrggbb' or [r, g, b] from 0 to 1, and this is ${show(colour)}`);
    }

    /** Reads a style: a colour alone, or { colour, kind, shade }. What is left out is white, matte, shade 1. */
    _style(style) {
      this._r = this._g = this._b = 255;
      this._kind = 0;
      this._shade = 128;
      if (style === undefined || style === null) return;
      if (typeof style !== 'object' || Array.isArray(style) || ArrayBuffer.isView(style)) return this._colour(style);
      for (const key in style) {
        // `color` is how most code spells it, so it is taken as `colour`.
        if (!STYLE_KEYS.includes(key) && key !== 'color') {
          this._fail('argument', `a style has no '${key}'${HINTS[key] ? ` (did you mean ${HINTS[key]}?)` : ''}; it has ${STYLE_KEYS.join(', ')}`);
        }
      }
      const colour = style.colour !== undefined ? style.colour : style.color;
      if (colour !== undefined) this._colour(colour);
      if (style.kind !== undefined) {
        const kind = KINDS.indexOf(style.kind);
        if (style.kind === 'spirit') this._fail('argument', "kind 'spirit' is the look of a person and is not for content; kind is 'matte' or 'glow'");
        if (kind < 0) this._fail('argument', `kind is ${KINDS.map((k) => `'${k}'`).join(' or ')}, and this is ${show(style.kind)}`);
        this._kind = kind;
      }
      if (style.shade !== undefined) this._shade = this._shadeByte(style.shade);
    }

    _shadeByte(shade) {
      this._number('shade', shade);
      return Math.min(255, Math.max(0, Math.round(shade * 128)));
    }

    // ---- the two calls everything else is made of ----

    /** Asks for room for `vertices` and `triangles` more, before anything of a drawing call is written. */
    _reserve(vertices, triangles) {
      if (this._count + vertices > MAX_VERTICES) {
        this._fail('vertices', `this needs ${vertices} more vertices, and ${this._count} of the ${MAX_VERTICES} a mesh may have are used. Draw fewer or coarser pieces (fewer sides and rings): a block's outside is one mesh`);
      }
      if (this._size / 3 + triangles > MAX_TRIANGLES) {
        this._fail('triangles', `this needs ${triangles} more triangles, and ${this._size / 3} of the ${MAX_TRIANGLES} a mesh may have are used. Draw fewer or coarser pieces: a block's outside is one mesh`);
      }
    }

    /** Writes one vertex with the style last read. `shade` may override the style's for this vertex. */
    _vertex(x, y, z, nx, ny, nz, shade) {
      const m = this._m;
      if (m) {
        const px = m[0] * x + m[3] * y + m[6] * z + m[9];
        const py = m[1] * x + m[4] * y + m[7] * z + m[10];
        z = m[2] * x + m[5] * y + m[8] * z + m[11];
        x = px; y = py;
        const n = this._n;
        const tx = n[0] * nx + n[3] * ny + n[6] * nz;
        const ty = n[1] * nx + n[4] * ny + n[7] * nz;
        nz = n[2] * nx + n[5] * ny + n[8] * nz;
        nx = tx; ny = ty;
      }
      // What is written is a 32-bit float, so a number too large for one is not finite either.
      if (!(finite(Math.fround(x)) && finite(Math.fround(y)) && finite(Math.fround(z)))) this._fail('not-finite', `a vertex would be at (${fmt(x)}, ${fmt(y)}, ${fmt(z)}), which is not a place`);
      let length = Math.sqrt(nx * nx + ny * ny + nz * nz);
      if (!finite(length)) this._fail('not-finite', `a vertex would face (${fmt(nx)}, ${fmt(ny)}, ${fmt(nz)}), which is not a direction`);
      // A surface of no size faces nowhere: let it face up.
      if (length < 1e-12) { nx = 0; ny = 1; nz = 0; length = 1; }

      const i = this._count;
      const p = this._position, k3 = i * 3, k4 = i * 4;
      p[k3] = x; p[k3 + 1] = y; p[k3 + 2] = z;
      const normal = this._normal;
      normal[k4] = Math.round((nx / length) * 127);
      normal[k4 + 1] = Math.round((ny / length) * 127);
      normal[k4 + 2] = Math.round((nz / length) * 127);
      normal[k4 + 3] = this._kind;
      const paint = this._paint;
      paint[k4] = this._r; paint[k4 + 1] = this._g; paint[k4 + 2] = this._b;
      paint[k4 + 3] = shade === undefined ? this._shade : shade;
      this._count = i + 1;
      return i;
    }

    _face(a, b, c) {
      const index = this._index, k = this._size;
      index[k] = a;
      index[k + 1] = this._flip ? c : b;
      index[k + 2] = this._flip ? b : c;
      this._size = k + 3;
    }

    /** Writes one vertex and returns its number. */
    add(x, y, z, nx, ny, nz, style) {
      const entered = this._enter('add');
      for (const [name, value] of [['x', x], ['y', y], ['z', z], ['nx', nx], ['ny', ny], ['nz', nz]]) this._number(name, value);
      this._style(style);
      this._reserve(1, 0);
      const i = this._vertex(x, y, z, nx, ny, nz);
      this._leave(entered);
      return i;
    }

    /** Joins three vertices, given by their numbers, anticlockwise as seen from the front. */
    triangle(a, b, c) {
      const entered = this._enter('triangle');
      for (const i of [a, b, c]) {
        if (!(Number.isInteger(i) && i >= 0 && i < this._count)) this._fail('index', `there is no vertex ${show(i)}; ${this._count} are written, numbered from 0`);
      }
      this._reserve(0, 1);
      this._face(a, b, c);
      this._leave(entered);
    }

    // ---- the transform stack (Batch.push and Batch.pop) ----

    _push(matrix) {
      const m = this._m ? multiply(this._m, matrix) : Float64Array.from(matrix);
      const normal = normalMatrix(m);
      if (!normal) this._fail('argument', 'this transform flattens everything to nothing (a scale of 0?)');
      this._stack.push({ m: this._m, n: this._n, flip: this._flip });
      this._m = m;
      this._n = normal.n;
      this._flip = normal.flip;
      return this;
    }

    /** Everything written until the matching pop() is moved to (x, y, z) and turned by `yaw` about the upright axis. */
    push(x = 0, y = 0, z = 0, yaw = 0) {
      const entered = this._enter('push');
      this._number('x', x); this._number('y', y); this._number('z', z); this._number('yaw', yaw);
      const s = Math.sin(yaw), c = Math.cos(yaw);
      this._push([c, 0, -s, 0, 1, 0, s, 0, c, x, y, z]);
      this._leave(entered);
      return this;
    }

    /** Everything written until the matching pop() is turned by `angle` about the axis (ax, ay, az). */
    pushTurn(ax, ay, az, angle) {
      const entered = this._enter('pushTurn');
      const length = Math.hypot(this._number('ax', ax), this._number('ay', ay), this._number('az', az));
      this._number('angle', angle);
      if (!(length > 0)) this._fail('argument', 'the axis has no length');
      const x = ax / length, y = ay / length, z = az / length;
      const s = Math.sin(angle), c = Math.cos(angle), t = 1 - c;
      this._push([t * x * x + c, t * x * y + s * z, t * x * z - s * y, t * x * y - s * z, t * y * y + c, t * y * z + s * x, t * x * z + s * y, t * y * z - s * x, t * z * z + c, 0, 0, 0]);
      this._leave(entered);
      return this;
    }

    /** Everything written until the matching pop() is scaled. A negative scale mirrors. */
    pushScale(sx, sy = sx, sz = sx) {
      const entered = this._enter('pushScale');
      this._push([this._number('sx', sx), 0, 0, 0, this._number('sy', sy), 0, 0, 0, this._number('sz', sz), 0, 0, 0]);
      this._leave(entered);
      return this;
    }

    pop() {
      const entered = this._enter('pop');
      const outer = this._stack.pop();
      if (!outer) this._fail('unbalanced', 'there is no push() to end: this pop() is one too many');
      this._m = outer.m; this._n = outer.n; this._flip = outer.flip;
      this._leave(entered);
      return this;
    }

    // ---- flat pieces (Batch.tri, Batch.quad; Pattern.patch) ----

    /** A flat triangle through three points, given anticlockwise as seen from the front. */
    tri(a, b, c, style) {
      const entered = this._enter('tri');
      this._vec('a', a); this._vec('b', b); this._vec('c', c);
      this._style(style);
      this._reserve(3, 1);
      const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
      const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
      const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      const i = this._vertex(a[0], a[1], a[2], nx, ny, nz);
      this._vertex(b[0], b[1], b[2], nx, ny, nz);
      this._vertex(c[0], c[1], c[2], nx, ny, nz);
      this._face(i, i + 1, i + 2);
      this._leave(entered);
      return this;
    }

    _quad(a, b, c, d) {
      const ux = c[0] - a[0], uy = c[1] - a[1], uz = c[2] - a[2];
      const vx = d[0] - b[0], vy = d[1] - b[1], vz = d[2] - b[2];
      const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      const i = this._vertex(a[0], a[1], a[2], nx, ny, nz);
      this._vertex(b[0], b[1], b[2], nx, ny, nz);
      this._vertex(c[0], c[1], c[2], nx, ny, nz);
      this._vertex(d[0], d[1], d[2], nx, ny, nz);
      this._face(i, i + 1, i + 2);
      this._face(i, i + 2, i + 3);
    }

    /** A flat sheet through four points, given in order around it, anticlockwise as seen from the front. */
    quad(a, b, c, d, style) {
      const entered = this._enter('quad');
      this._vec('a', a); this._vec('b', b); this._vec('c', c); this._vec('d', d);
      this._style(style);
      this._reserve(4, 2);
      this._quad(a, b, c, d);
      this._leave(entered);
      return this;
    }

    /** A strip along `points`, reaching `reach` to either side: a strap, a stripe, a rail seen from one side. */
    ribbon(points, reach, style) {
      const entered = this._enter('ribbon');
      if (!Array.isArray(points)) this._fail('argument', `points is a list of [x, y, z], and this is ${show(points)}`);
      this._vec('reach', reach);
      for (const p of points) this._vec('a point', p);
      this._style(style);
      const n = Math.max(0, points.length - 1);
      this._reserve(4 * n, 2 * n);
      const edge = (p, s) => [p[0] + reach[0] * s, p[1] + reach[1] * s, p[2] + reach[2] * s];
      for (let j = 1; j <= n; j++) this._quad(edge(points[j - 1], -1), edge(points[j - 1], 1), edge(points[j], 1), edge(points[j], -1));
      this._leave(entered);
      return this;
    }

    // ---- solids (Batch.box, Batch.beam, Batch.rod, Batch.sphere) ----

    /** A box of the sizes X, Y, Z about its middle `at`. */
    _cuboid(at, X, Y, Z, w, h, d) {
      this._reserve(24, 12);
      const q = [];
      for (let i = 0; i < 8; i++) {
        const a = (i & 1 ? 0.5 : -0.5) * w, b = (i & 2 ? 0.5 : -0.5) * h, c = (i & 4 ? 0.5 : -0.5) * d;
        q.push([at[0] + X[0] * a + Y[0] * b + Z[0] * c, at[1] + X[1] * a + Y[1] * b + Z[1] * c, at[2] + X[2] * a + Y[2] * b + Z[2] * c]);
      }
      this._quad(q[4], q[5], q[7], q[6]); // +Z
      this._quad(q[1], q[0], q[2], q[3]); // -Z
      this._quad(q[0], q[4], q[6], q[2]); // -X
      this._quad(q[5], q[1], q[3], q[7]); // +X
      this._quad(q[6], q[7], q[3], q[2]); // +Y
      this._quad(q[0], q[1], q[5], q[4]); // -Y
    }

    /** A box with its middle at (x, y, z), `w` wide (x), `h` high (y) and `d` deep (z), turned by `yaw`. */
    box(x, y, z, w, h, d, style, yaw = 0) {
      const entered = this._enter('box');
      for (const [name, value] of [['x', x], ['y', y], ['z', z], ['w', w], ['h', h], ['d', d], ['yaw', yaw]]) this._number(name, value);
      this._style(style);
      const s = Math.sin(yaw), c = Math.cos(yaw);
      this._cuboid([x, y, z], [c, 0, -s], [0, 1, 0], [s, 0, c], w, h, d);
      this._leave(entered);
      return this;
    }

    /** The axes of something that runs from a to b: Y along it, X and Z across it. Returns its length, 0 if a is b. */
    _axes(a, b, up) {
      let yx = b[0] - a[0], yy = b[1] - a[1], yz = b[2] - a[2];
      const height = Math.hypot(yx, yy, yz);
      if (!(height > 0)) return 0;
      yx /= height; yy /= height; yz /= height;
      let zx = 0, zy = 1, zz = 0;
      if (up) [zx, zy, zz] = up;
      let xx = yy * zz - yz * zy, xy = yz * zx - yx * zz, xz = yx * zy - yy * zx;
      if (xx * xx + xy * xy + xz * xz < 1e-12) {
        zx = 0; zy = 0; zz = 1;
        if (Math.abs(yz) > 0.99) { zx = 1; zz = 0; }
        xx = yy * zz - yz * zy; xy = yz * zx - yx * zz; xz = yx * zy - yy * zx;
      }
      const length = Math.hypot(xx, xy, xz);
      xx /= length; xy /= length; xz /= length;
      this._X = [xx, xy, xz];
      this._Y = [yx, yy, yz];
      this._Z = [xy * yz - xz * yy, xz * yx - xx * yz, xx * yy - xy * yx];
      return height;
    }

    /** A box that runs from a to b, `w` and `d` across: a strut, a rail, a plank at any angle. */
    beam(a, b, w, d, style, up) {
      const entered = this._enter('beam');
      this._vec('a', a); this._vec('b', b); this._number('w', w); this._number('d', d);
      if (up) this._vec('up', up);
      this._style(style);
      const h = this._axes(a, b, up);
      if (h) this._cuboid([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2], this._X, this._Y, this._Z, w, h, d);
      this._leave(entered);
      return this;
    }

    /**
     * A round bar from a to b. options.sides (8) is how many sides it has; options.top is the radius
     * at b if it tapers (0 makes a cone); options.cap: false leaves the ends open; options.flat: true
     * gives every side its own flat face, which makes a prism of it.
     */
    rod(a, b, radius, style, options = {}) {
      const entered = this._enter('rod');
      this._vec('a', a); this._vec('b', b); this._number('radius', radius);
      if (options === null || typeof options !== 'object') this._fail('argument', `the options of a rod are { sides, top, cap, flat }, and this is ${show(options)}`);
      for (const key in options) if (!['sides', 'top', 'cap', 'flat'].includes(key)) this._fail('argument', `rod has no option '${key}'; it has sides, top, cap, flat`);
      const { top = radius, cap = true, flat = false } = options;
      const m = this._sides('the sides of a rod', options.sides ?? 8, 3);
      this._number('top', top);
      this._style(style);
      const height = this._axes(a, b);
      if (height && (radius || top)) {
        const caps = (cap && radius ? 1 : 0) + (cap && top ? 1 : 0);
        // An end of no radius is a point: the triangles that would close to a line there are left out.
        this._reserve((flat ? 4 * m : 2 * (m + 1)) + caps * m, ((radius ? 1 : 0) + (top ? 1 : 0)) * m + caps * (m - 2));
        const X = this._X, Y = this._Y, Z = this._Z;
        const slope = (radius - top) / height;
        const dir = (j) => { const t = (j * 2 * Math.PI) / m, s = Math.sin(t), c = Math.cos(t); return [X[0] * s + Z[0] * c, X[1] * s + Z[1] * c, X[2] * s + Z[2] * c]; };
        const ring = (p, r, t) => [p[0] + t[0] * r, p[1] + t[1] * r, p[2] + t[2] * r];
        if (flat) {
          for (let j = 0; j < m; j++) {
            const t = dir(j), u = dir(j + 1);
            const i = this._count;
            // The face's normal is the middle of its two edges' directions, leaned by the taper.
            const lean = slope * 2 * Math.cos(Math.PI / m) ** 2;
            const nx = t[0] + u[0] + Y[0] * lean, ny = t[1] + u[1] + Y[1] * lean, nz = t[2] + u[2] + Y[2] * lean;
            for (const [p, r, e] of [[a, radius, t], [a, radius, u], [b, top, u], [b, top, t]]) {
              const q = ring(p, r, e);
              this._vertex(q[0], q[1], q[2], nx, ny, nz);
            }
            if (radius) this._face(i, i + 1, i + 2);
            if (top) this._face(i, i + 2, i + 3);
          }
        } else {
          for (let j = 0; j <= m; j++) {
            const t = dir(j % m);
            const i = this._count;
            const lo = ring(a, radius, t), hi = ring(b, top, t);
            const nx = t[0] + Y[0] * slope, ny = t[1] + Y[1] * slope, nz = t[2] + Y[2] * slope;
            this._vertex(lo[0], lo[1], lo[2], nx, ny, nz);
            this._vertex(hi[0], hi[1], hi[2], nx, ny, nz);
            if (j < m) {
              if (radius) this._face(i, i + 2, i + 3);
              if (top) this._face(i, i + 3, i + 1);
            }
          }
        }
        const end = (p, r, sign) => {
          const base = this._count;
          for (let j = 0; j < m; j++) {
            const q = ring(p, r, dir(j));
            this._vertex(q[0], q[1], q[2], Y[0] * sign, Y[1] * sign, Y[2] * sign);
            if (j >= 2) sign > 0 ? this._face(base, base + j - 1, base + j) : this._face(base, base + j, base + j - 1);
          }
        };
        if (cap && radius) end(a, radius, -1);
        if (cap && top) end(b, top, 1);
      }
      this._leave(entered);
      return this;
    }

    /** A ball with its middle at (x, y, z) and the half-sizes rx, ry, rz. */
    sphere(x, y, z, rx, ry = rx, rz = rx, style, sides = 10, rings = 6) {
      const entered = this._enter('sphere');
      for (const [name, value] of [['x', x], ['y', y], ['z', z], ['rx', rx], ['ry', ry], ['rz', rz]]) this._number(name, value);
      if (!(rx > 0 && ry > 0 && rz > 0)) this._fail('argument', `the half-sizes of a sphere are above 0, and these are ${fmt(rx)}, ${fmt(ry)}, ${fmt(rz)}`);
      const m = this._sides('the sides of a sphere', sides, 3), n = this._sides('the rings of a sphere', rings, 2);
      this._style(style);
      this._reserve((m + 1) * (n + 1), 2 * m * (n - 1));
      for (let row = 0; row <= n; row++) {
        const lat = (row / n - 0.5) * Math.PI;
        const r = row === 0 || row === n ? 0 : Math.cos(lat);
        const py = Math.sin(lat);
        for (let j = 0; j <= m; j++) {
          const t = ((j % m) * 2 * Math.PI) / m;
          const px = r * Math.sin(t), pz = r * Math.cos(t);
          // At a pole the ring has closed to a point, which faces straight up or down.
          const i = this._vertex(x + px * rx, y + py * ry, z + pz * rz, px / rx, py / ry, pz / rz);
          if (row < n && j < m) {
            if (row > 0) this._face(i, i + 1, i + m + 2);
            if (row < n - 1) this._face(i, i + m + 2, i + m + 1);
          }
        }
      }
      this._leave(entered);
      return this;
    }

    // ---- the loft (Pattern.loft) ----

    /**
     * A tube through horizontal cross-sections, from the lowest row to the highest. A row is
     * [y, halfWidth, halfDepth = halfWidth, z = 0, x = 0, shade = 1]. options.round (2) is how square
     * the section is: 2 is an ellipse, larger is a box with rounder corners. options.top and
     * options.bottom: false leave an end open. options.shape(point, row, sin, cos) may move a point
     * or set its shade or colour before it is written. Returns the points, row by row.
     */
    loft(sides, rows, style, options = {}) {
      const entered = this._enter('loft');
      if (options === null || typeof options !== 'object') this._fail('argument', `the options of a loft are { round, top, bottom, shape }, and this is ${show(options)}`);
      for (const key in options) if (!['round', 'top', 'bottom', 'shape'].includes(key)) this._fail('argument', `loft has no option '${key}'; it has round, top, bottom, shape`);
      const { round = 2, shape } = options;
      sides = this._sides('the sides of a loft', sides, 3);
      if (!(Array.isArray(rows) && rows.length >= 2 && rows.length <= MAX_SIDES)) this._fail('argument', `a loft has from 2 to ${MAX_SIDES} rows, each [y, halfWidth, ...]`);
      for (const row of rows) if (!(Array.isArray(row) && row.length >= 2)) this._fail('argument', `a row of a loft is [y, halfWidth, halfDepth, z, x, shade], and this is ${show(row)}`);
      if (!(round > 0)) this._fail('argument', `round is above 0, and this is ${show(round)}`);
      this._style(style);
      const top = options.top !== false, bottom = options.bottom !== false;
      const last = rows.length - 1;
      const caps = (top ? 1 : 0) + (bottom ? 1 : 0);
      this._reserve(rows.length * (sides + 1) + caps * sides, 2 * sides * last + caps * (sides - 2));
      const power = 2 / round;
      const grid = [];
      for (let i = 0; i <= last; i++) {
        const [y, w, d = w, z = 0, x = 0, shade = 1] = rows[i];
        const ring = (grid[i] = []);
        for (let j = 0; j < sides; j++) {
          const angle = (Math.PI * 2 * j) / sides - Math.PI;
          const s = Math.sin(angle), c = Math.cos(angle);
          const p = { x: x + Math.sign(s) * Math.abs(s) ** power * w, y, z: z + Math.sign(c) * Math.abs(c) ** power * d, shade, colour: undefined };
          if (shape) shape(p, i, s, c);
          ring.push(p);
        }
      }
      const base = [this._r, this._g, this._b];
      // A row's shade darkens the style's own.
      const whole = this._shade / 128;
      const write = (p, nx, ny, nz, dim) => {
        if (p.colour !== undefined) this._colour(p.colour);
        else [this._r, this._g, this._b] = base;
        return this._vertex(p.x, p.y, p.z, nx, ny, nz, this._shadeByte(p.shade * dim * whole));
      };
      const cap = (i, sign) => {
        const first = this._count;
        for (const p of grid[i]) write(p, 0, sign, 0, 0.86);
        for (let j = 2; j < sides; j++) this._face(first, first + j - (sign > 0 ? 1 : 0), first + j - (sign < 0 ? 1 : 0));
      };
      if (bottom) cap(0, -1);
      const first = this._count;
      for (let i = 0; i <= last; i++) {
        for (let j = 0; j <= sides; j++) {
          const p = grid[i][j % sides];
          const before = grid[i][(j - 1 + sides) % sides], after = grid[i][(j + 1) % sides];
          const down = grid[Math.max(0, i - 1)][j % sides], up = grid[Math.min(i + 1, last)][j % sides];
          const ax = after.x - before.x, ay = after.y - before.y, az = after.z - before.z;
          const ux = up.x - down.x, uy = up.y - down.y, uz = up.z - down.z;
          let nx = ay * uz - az * uy, ny = az * ux - ax * uz, nz = ax * uy - ay * ux;
          // Where a ring has closed to a point there is no surface to measure: face away from the centre.
          if (nx * nx + ny * ny + nz * nz < 1e-12) { nx = p.x - (rows[i][4] ?? 0); ny = 1e-6; nz = p.z - (rows[i][3] ?? 0); }
          write(p, nx, ny, nz, 1);
          if (i === last || j === sides) continue;
          const k = first + i * (sides + 1) + j, h = k + sides + 1;
          this._face(k, k + 1, h + 1);
          this._face(k, h + 1, h);
        }
      }
      if (top) cap(last, 1);
      [this._r, this._g, this._b] = base;
      this._leave(entered);
      return grid;
    }

    // ---- the end ----

    /**
     * The finished mesh: its counts and one buffer exactly as long as what was written, laid out
     * as the top of this file says. Throws the first error there was, also if the program caught it.
     */
    finish() {
      if (this._failed) throw this._failed;
      this._call = '';
      if (this._stack.length) this._fail('unbalanced', `${this._stack.length} push() without a pop(): end every push() with a pop()`);
      const vertices = this._count, triangles = this._size / 3;
      const buffer = new ArrayBuffer(VERTEX_BYTES * vertices + TRIANGLE_BYTES * triangles);
      new Float32Array(buffer, 0, 3 * vertices).set(this._position.subarray(0, 3 * vertices));
      new Int8Array(buffer, 12 * vertices, 4 * vertices).set(this._normal.subarray(0, 4 * vertices));
      new Uint8Array(buffer, 16 * vertices, 4 * vertices).set(this._paint.subarray(0, 4 * vertices));
      new Uint16Array(buffer, VERTEX_BYTES * vertices, 3 * triangles).set(this._index.subarray(0, 3 * triangles));
      return { vertices, triangles, buffer };
    }
  }

  return { MeshBuilder, MeshError };
})();
