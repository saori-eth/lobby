// What 'three/tsl' is inside the sandbox: the expression part of three's TSL, as objects of our own
// that only record what was asked for.
//
// A program writes a surface as it would for three: `mix(a, b, texture(map, positionWorld.xz).r)`.
// three's TSL itself is not shipped into the sandbox (it is the node builder of a renderer, and there
// is no renderer here). Each function below makes a small record instead: an operation's name, the
// records it reads, and the plain numbers, the name or the texture it takes. `encode` flattens a
// record and all it reads into a node table (../wire.ts NodeTable), which is what crosses; the page
// checks the table against ../ops.ts and builds a real node of its own three/tsl for each entry
// (../materials.ts). So the names an entry may have are the keys of OPS in ../ops.ts, and this file
// writes no other: apps/web/tests/runtime/nodes.mjs holds the two lists against each other.
//
// What is here is an expression and nothing else. There is no `If`, `Loop`, `.toVar()` or
// `.assign()`: `select(test, a, b)` chooses, and a JavaScript loop of the program's own runs here,
// once, and leaves the unrolled expression. `Fn(f)` is kept for code written for three and calls `f`
// at once. Four names are ours and not three's: `discard`, `mirror`, `sceneColor` (three's `pass`
// output, made by the page) and `Fn`. `triplanarTexture` is three's formula written out here in
// plainer operations, so that its three texture reads are counted as three.
//
// This is a CLASSIC script, evaluated in the sandbox worker after three core. It relies on nothing
// of three being there: vectors and colours are told by their fields. It leaves one name behind:
//
//   self.__mv_tsl = { exports, encode, isNode }
//
//   exports  every name a program may import from 'three/tsl'. A name that is not here does not
//            exist, so importing it fails by that name when the program's module loads.
//   isNode   whether a value is one of these records.
//   encode   (node, ctx) => NodeTable, with ctx = { tex(texture): number, uni(handle): number }:
//            the ids of a texture() node's three Texture and of a uniform's handle.
//
// A uniform (what `uniform()` and `uniformArray()` return) is its own handle: it has `type`
// ('float' | 'vec2' | 'vec3' | 'vec4'), `count` (1, or an array's length) and `read(into)`, which
// writes count x size floats of its current value, from `.value` or from `.array`.
//
// Everything in this file shares a realm with the program and proves nothing: the wall is the check
// of the table on the other side.
(() => {
  'use strict';

  /** One recorded operation. The fields are underscored because `.a` and `.r` are swizzles. */
  class N {
    constructor(o, a, v, s, r) { this._o = o; this._a = a || NONE; this._v = v || null; this._s = s || null; this._r = r || null; }
  }
  const NONE = Object.freeze([]);
  const isNode = (x) => x instanceof N;

  const fail = (text) => { throw new TypeError(`three/tsl: ${text}`); };
  const say = (x) => x === null ? 'null' : Array.isArray(x) ? 'an array' : typeof x === 'object' ? (x.constructor && x.constructor.name) || 'an object' : typeof x === 'function' ? 'a function' : `${typeof x} ${String(x).slice(0, 40)}`;

  /** The numbers of a three Vector2, Vector3, Vector4 or Color, or null if `x` is none of them. */
  function numbersOf(x) {
    if (x === null || typeof x !== 'object') return null;
    if (x.isColor === true) return [x.r, x.g, x.b];
    if (x.isVector2 === true) return [x.x, x.y];
    if (x.isVector3 === true) return [x.x, x.y, x.z];
    if (x.isVector4 === true || x.isQuaternion === true) return [x.x, x.y, x.z, x.w];
    return null;
  }
  const CONST = ['', 'const', 'const2', 'const3', 'const4'];
  function constant(values) {
    for (const v of values) if (typeof v !== 'number' || !Number.isFinite(v)) fail(`a constant must be a finite number, got ${say(v)}`);
    return new N(CONST[values.length], NONE, values.slice());
  }
  /** A node of whatever a value is taken as: a node, a number, a boolean, a vector or a colour. */
  function toNode(x, where) {
    if (x instanceof N) return x;
    if (typeof x === 'number') return constant([x]);
    if (typeof x === 'boolean') return new N('bool', [constant([x ? 1 : 0])]);
    const n = numbersOf(x);
    if (n !== null) return constant(n);
    return fail(`${where || 'a value'} must be a node, a number, a Vector2/3/4 or a Color, got ${say(x)}`);
  }

  const exports = {};
  /** The names that are also methods of every node: `a.mul(b)` is `mul(a, b)`. */
  const methods = [];
  function op(name, min, max, method = true) {
    exports[name] = (...args) => {
      while (args.length > min && args[args.length - 1] === undefined) args.pop();
      if (args.length < min || args.length > max) fail(`${name}() takes ${min === max ? min : `${min} to ${max}`} values, got ${args.length}`);
      return new N(name, args.map((x) => toNode(x, `${name}()'s value`)));
    };
    if (method) methods.push(name);
  }
  /** As three has them: `add(a, b, c)` is `add(add(a, b), c)`. */
  function fold(name) {
    exports[name] = (...args) => {
      if (args.length < 2) fail(`${name}() takes two values or more, got ${args.length}`);
      let n = toNode(args[0], `${name}()'s value`);
      for (let i = 1; i < args.length; i++) n = new N(name, [n, toNode(args[i], `${name}()'s value`)]);
      return n;
    };
    methods.push(name);
  }

  // ---------- making a value ----------
  for (const name of ['float', 'int', 'bool']) {
    exports[name] = (x = 0) => {
      if (name === 'float' && typeof x === 'number') return constant([x]);
      return new N(name, [typeof x === 'boolean' ? constant([x ? 1 : 0]) : toNode(x, `${name}()'s value`)]);
    };
  }
  [2, 3, 4].forEach((size) => {
    const name = `vec${size}`;
    exports[name] = (...args) => {
      if (args.length === 0) return constant(new Array(size).fill(0));
      if (args.length > size) fail(`${name}() takes at most ${size} values, got ${args.length}`);
      if (args.every((x) => typeof x === 'number')) {
        if (args.length === 1) return constant(new Array(size).fill(args[0]));
        if (args.length === size) return constant(args);
      }
      if (args.length === 1) { const n = numbersOf(args[0]); if (n !== null && n.length >= size) return constant(n.slice(0, size)); }
      return new N(name, args.map((x) => toNode(x, `${name}()'s value`)));
    };
  });
  /** A colour as three's `color()` takes one: a Color, 0xrrggbb or '#rrggbb' (both sRGB, as three reads them), or red, green, blue in the working space. */
  exports.color = (c, g, b) => {
    if (typeof c === 'number' && typeof g === 'number' && typeof b === 'number') return constant([c, g, b]);
    const n = numbersOf(c);
    if (n !== null && n.length === 3) return constant(n);
    const lin = (u) => { const s = u / 255; return s < 0.04045 ? s * 0.0773993808 : Math.pow(s * 0.9478672986 + 0.0521327014, 2.4); };
    if (typeof c === 'string') {
      const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(c);
      if (m === null) {
        const Color = typeof self !== 'undefined' && self.THREE && self.THREE.Color;
        if (!Color) fail(`color() takes a Color, a number 0xrrggbb or '#rrggbb', got '${c.slice(0, 40)}'`);
        const k = new Color(c); return constant([k.r, k.g, k.b]);
      }
      const h = m[1].length === 3 ? m[1].replace(/./g, '$&$&') : m[1];
      c = parseInt(h, 16);
    }
    if (typeof c === 'number' && Number.isFinite(c)) { c = Math.floor(c); return constant([lin((c >> 16) & 255), lin((c >> 8) & 255), lin(c & 255)]); }
    return fail(`color() takes a Color, a number 0xrrggbb or '#rrggbb', got ${say(c)}`);
  };

  // ---------- uniforms: values the program changes from JavaScript ----------
  const SIZE = { float: 1, vec2: 2, vec3: 3, vec4: 4 };
  const TYPES = ['', 'float', 'vec2', 'vec3', 'vec4'];
  function typeOfValue(x, where) {
    if (typeof x === 'number') return 'float';
    const n = numbersOf(x);
    if (n === null) fail(`${where} takes a number, a Vector2/3/4 or a Color, got ${say(x)}`);
    return TYPES[n.length];
  }
  function writeValue(x, size, into, at) {
    if (typeof x === 'number') { into[at] = x; return; }
    const n = numbersOf(x);
    for (let i = 0; i < size; i++) into[at + i] = n !== null && i < n.length ? n[i] : 0;
  }
  /** `uniform(value)`: set `.value` (or change the vector or colour it holds) and the page reads it from the next picture on. */
  class Uniform extends N {
    constructor(value) { super('uniform'); this._r = this; this.value = value; this.type = typeOfValue(value, 'uniform()'); this.count = 1; }
    read(into) { writeValue(this.value, SIZE[this.type], into, 0); }
  }
  /** `uniformArray(values)`: read with `.element(i)`; replace entries of `.array` to change it. `needsUpdate` is taken and not needed. */
  class UniformArray extends N {
    constructor(values) {
      super('uniform'); this._r = this;
      if (!Array.isArray(values) || values.length === 0) fail(`uniformArray() takes an array of at least one value, got ${say(values)}`);
      this.array = values; this.type = typeOfValue(values[0], 'uniformArray()'); this.count = values.length; this.needsUpdate = false;
    }
    read(into) { const size = SIZE[this.type]; for (let i = 0; i < this.count; i++) writeValue(this.array[i], size, into, i * size); }
    element(i) {
      if (typeof i === 'number') {
        if (!Number.isInteger(i) || i < 0 || i >= this.count) fail(`element(${i}) is outside an array of ${this.count}`);
        return new N('element', NONE, [i], null, this);
      }
      return new N('elementAt', [toNode(i, "element()'s index")], null, null, this);
    }
  }
  exports.uniform = (value) => new Uniform(value);
  exports.uniformArray = (values) => new UniformArray(values);

  // ---------- what the page fills in, and what the geometry gives ----------
  for (const name of ['time', 'cameraPosition', 'screenUV', 'positionLocal', 'positionWorld', 'positionView', 'positionViewDirection',
    'positionWorldDirection', 'normalLocal', 'normalWorld', 'normalView', 'frontFacing', 'instanceIndex', 'vertexIndex', 'sceneColor']) exports[name] = new N(name);
  exports.uv = (index = 0) => {
    if (!Number.isInteger(index) || index < 0 || index > 3) fail(`uv() takes a whole number from 0 to 3, got ${say(index)}`);
    return new N('uv', NONE, [index]);
  };
  exports.attribute = (name, type = 'float') => {
    if (typeof name !== 'string' || !/^[A-Za-z][A-Za-z0-9_]{0,31}$/.test(name)) fail(`attribute() takes a name of letters, digits and _ (at most 32, a letter first), got ${say(name)}`);
    if (!Object.hasOwn(SIZE, type)) fail(`attribute('${name}') takes the type 'float', 'vec2', 'vec3' or 'vec4', got ${say(type)}`);
    return new N('attribute', NONE, [SIZE[type]], name);
  };
  exports.vertexColor = () => new N('vertexColor');
  op('varying', 1, 1);

  // ---------- textures ----------
  /** A texture read. `.sample(uv)` reads the same texture elsewhere. */
  class Texture extends N {
    sample(uv) { return makeTexture(this._r, uv); }
  }
  function makeTexture(map, uv, level) {
    if (map === null || typeof map !== 'object' || map.isTexture !== true) fail(`texture() takes a three Texture, got ${say(map)}`);
    const a = [];
    if (uv !== undefined && uv !== null) a.push(toNode(uv, "texture()'s uv"));
    if (level !== undefined && level !== null) { if (a.length === 0) a.push(exports.uv(0)); a.push(toNode(level, "texture()'s level")); }
    return new Texture('texture', a, null, null, map);
  }
  exports.texture = (map, uv, level) => makeTexture(map, uv, level);
  /** three's triplanarTextures, written out: three reads, blended by the normal. */
  exports.triplanarTexture = (x, y = null, z = null, scale = 1, position = exports.positionLocal, normal = exports.normalLocal) => {
    for (const t of [x, y, z]) if (!(t instanceof Texture) && !(t === null && t !== x)) fail(`triplanarTexture() takes texture() nodes, got ${say(t)}`);
    const s = toNode(scale, "triplanarTexture()'s scale"), p = toNode(position, "triplanarTexture()'s position");
    let bf = toNode(normal, "triplanarTexture()'s normal").abs().normalize();
    bf = bf.div(bf.dot(constant([1, 1, 1])));
    const cx = makeTexture(x._r, p.yz.mul(s)).mul(bf.x), cy = makeTexture((y || x)._r, p.zx.mul(s)).mul(bf.y), cz = makeTexture((z || x)._r, p.xy.mul(s)).mul(bf.z);
    return cx.add(cy).add(cz);
  };
  op('bumpMap', 1, 2);
  op('normalMap', 1, 2);

  // ---------- arithmetic ----------
  for (const name of ['add', 'sub', 'mul', 'div', 'min', 'max', 'and', 'or']) fold(name);
  for (const name of ['negate', 'abs', 'sign', 'floor', 'ceil', 'round', 'fract', 'sqrt', 'inverseSqrt', 'exp', 'exp2', 'log', 'log2', 'sin', 'cos',
    'tan', 'asin', 'acos', 'length', 'normalize', 'oneMinus', 'saturate', 'dFdx', 'dFdy', 'fwidth', 'not', 'hash', 'mx_noise_float', 'mx_worley_noise_float']) op(name, 1, 1);
  for (const name of ['mod', 'pow', 'distance', 'dot', 'cross', 'reflect', 'lessThan', 'greaterThan', 'lessThanEqual', 'greaterThanEqual', 'equal']) op(name, 2, 2);
  op('atan', 1, 2); op('clamp', 1, 3); op('mix', 3, 3); op('refract', 3, 3); op('remap', 3, 5); op('select', 3, 3);
  // The functions take the edges first; as methods of a value the value comes first, as in three.
  op('step', 2, 2, false); op('smoothstep', 3, 3, false);
  /** Fractal noise by position. `octaves` is a plain number from 1 to 8: it is a loop on the GPU, so the page must know how long. */
  exports.mx_fractal_noise_float = (position, octaves = 3, lacunarity = 2, diminish = 0.5) => {
    if (!Number.isInteger(octaves) || octaves < 1 || octaves > 8) fail(`mx_fractal_noise_float() takes its octaves as a whole number from 1 to 8, not a node, got ${say(octaves)}`);
    return new N('mx_fractal_noise_float', [toNode(position, 'the position'), toNode(lacunarity, 'the lacunarity'), toNode(diminish, 'the diminish')], [octaves]);
  };
  methods.push('mx_fractal_noise_float');
  /** Ours. Nothing is drawn at a pixel where `test` holds; elsewhere it is `otherwise`: `material.opacityNode = discard(test, opacity)`. */
  exports.discard = (test, otherwise = 1) => new N('discard', [toNode(test, "discard()'s test"), toNode(otherwise, "discard()'s value")]);
  methods.push('discard');

  // ---------- what the page does ----------
  /** Ours. What the block's one flat mirror at height `y` shows, read where this pixel is on the screen, moved by `distort` (a vec2). */
  exports.mirror = (options = {}) => {
    const { y = 0, resolution = 1, distort = null } = options || {};
    if (typeof y !== 'number' || !Number.isFinite(y) || typeof resolution !== 'number' || !Number.isFinite(resolution)) fail('mirror() takes y and resolution as plain numbers');
    return new N('mirror', distort === null || distort === undefined ? NONE : [toNode(distort, "mirror()'s distort")], [y, resolution]);
  };
  /** The glow of a node, for `world.post.output`. The three numbers are plain numbers, as three's bloom() takes them. */
  exports.bloom = (node, strength = 1, radius = 0, threshold = 0) => {
    for (const x of [strength, radius, threshold]) if (typeof x !== 'number' || !Number.isFinite(x)) fail(`bloom() takes strength, radius and threshold as plain numbers, got ${say(x)}`);
    return new N('bloom', [toNode(node, "bloom()'s node")], [strength, radius, threshold]);
  };
  methods.push('bloom');

  /**
   * Ours, kept for code written for three: `Fn(f)` gives a function that calls `f` at once, here,
   * with its arguments as ONE array (`Fn(([p, k]) => ...)` called as `g(p, k)`), or with the one
   * plain object it was called with (`Fn(({ p }) => ...)` called as `g({ p })`).
   */
  exports.Fn = (f) => {
    if (typeof f !== 'function') fail(`Fn() takes a function, got ${say(f)}`);
    return (...args) => {
      const one = args.length === 1 && args[0] !== null && typeof args[0] === 'object' && !(args[0] instanceof N) && numbersOf(args[0]) === null && !Array.isArray(args[0]);
      const out = f(one ? args[0] : args);
      if (out === undefined) fail('the function given to Fn() returned nothing: it must return its value (there are no statements here)');
      return toNode(out, "what an Fn's function returns");
    };
  };

  // ---------- methods and swizzles of every node ----------
  for (const name of methods) Object.defineProperty(N.prototype, name, { value(...args) { return exports[name](this, ...args); }, writable: true, configurable: true });
  Object.defineProperty(N.prototype, 'step', { value(edge) { return exports.step(edge, this); }, writable: true, configurable: true });
  Object.defineProperty(N.prototype, 'smoothstep', { value(low, high) { return exports.smoothstep(low, high, this); }, writable: true, configurable: true });
  for (const set of ['xyzw', 'rgba']) {
    const grow = (s) => {
      if (s.length > 0) Object.defineProperty(N.prototype, s, { get() { return new N('swizzle', [this], null, s); }, configurable: true });
      if (s.length < 4) for (const c of set) grow(s + c);
    };
    grow('');
  }
  // What three's nodes have and these do not, said by name where a program reaches for it.
  for (const name of ['toVar', 'toConst', 'assign', 'addAssign', 'subAssign', 'mulAssign', 'divAssign']) {
    Object.defineProperty(N.prototype, name, { value() { return fail(`.${name}() does not exist here: a surface is one expression. Keep the value in a JavaScript variable instead`); }, configurable: true });
  }

  // ---------- the table ----------
  /**
   * Flattens `node` and everything it reads into a table: each entry names EARLIER entries only, the
   * last is the result, and each distinct operation appears once however many read it (two records
   * that say the same thing of the same entries are one entry). Walks with a list of its own and not
   * by calling itself, so a long chain does not overflow the stack.
   */
  function encode(node, ctx) {
    const root = toNode(node, 'what is encoded');
    const place = new Map(), same = new Map(), table = [], todo = [root];
    while (todo.length > 0) {
      const n = todo[todo.length - 1];
      if (place.has(n)) { todo.pop(); continue; }
      let ready = true;
      for (const c of n._a) if (!place.has(c)) { todo.push(c); ready = false; }
      if (!ready) continue;
      todo.pop();
      const e = { o: n._o };
      if (n._a.length > 0) e.a = n._a.map((c) => place.get(c));
      if (n._v !== null) e.v = n._v.slice();
      if (n._s !== null) e.s = n._s;
      if (n._r !== null) e.r = n._o === 'texture' ? ctx.tex(n._r) : ctx.uni(n._r);
      const key = `${e.o}|${e.a ? e.a.join(',') : ''}|${e.v ? e.v.join(',') : ''}|${e.s || ''}|${e.r || ''}`;
      let at = same.get(key);
      if (at === undefined) { at = table.length; table.push(e); same.set(key, at); }
      place.set(n, at);
    }
    // The result must be last. It is, unless it said the same as an earlier entry, which then is the whole table's point.
    const result = place.get(root);
    return result === table.length - 1 ? table : table.slice(0, result + 1);
  }

  self.__mv_tsl = Object.freeze({ exports: Object.freeze(exports), encode, isNode });
})();
