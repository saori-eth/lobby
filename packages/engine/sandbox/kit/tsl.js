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
// What is here is an expression and nothing else. `select(test, a, b)` chooses, and a JavaScript loop
// of the program's own runs here, once, and leaves the unrolled expression. `Fn(f)` is kept for code
// written for three and calls `f` at once. Seven names are ours and not three's: `discard`, `mirror`, `street`,
// `sceneColor` (three's `pass` output, made by the page), `sceneDepth`, `scenePosition` and `Fn`.
// `triplanarTexture` is three's formula written out here in plainer operations, so that its three
// texture reads are counted as three.
//
// STATEMENTS, inside a call of an `Fn` only: `.toVar()`, `.assign()` and its kin, `If(...).ElseIf(...)
// .Else(...)` and `Loop(n, ...)` are three's, and are recorded as expressions while `f` runs (the
// trace). A variable is the expression last put into it; an assignment under an `If` puts in
// `select(test, new, old)`; a `Loop` of plain numbers is unrolled. So what crosses is still a table
// of the operations and nothing else. An `Fn` that writes elements of storage buffers
// (`instancedArray`) and returns nothing is a compute step: `Fn(() => { ... })().compute(count)`,
// handed to `world.set({ compute: [steps] })`. A step writes only the element of its own
// `instanceIndex`, and reads the buffers as they were before it (../wire.ts ComputeStep).
//
// This is a CLASSIC script, evaluated in the sandbox worker after three core. It relies on nothing
// of three being there: vectors and colours are told by their fields. It leaves one name behind:
//
//   self.__mv_tsl = { exports, encode, isNode }
//
//   exports  every name a program may import from 'three/tsl'. A name that is not here does not
//            exist, so importing it fails by that name when the program's module loads.
//   isNode   whether a value is one of these records.
//   encode   (node, ctx) => NodeTable, with ctx = { tex(texture): number, uni(handle): number,
//            buf(handle): number }: the ids of a texture() node's three Texture, of a uniform's
//            handle and of a storage buffer's handle.
//   isStep   whether a value is a compute step, what `.compute(count)` returns.
//   isBuffer whether a value is a storage buffer, what `instancedArray()` returns.
//   step     (step, ctx) => { count, writes: [{ buf: number, table: NodeTable }] }, and `steps`, the
//            buffers' handles each step writes or reads, for ./remote.js.
//   emitter  (capacity, params, spawn, options, keep) => the handle of an emitter, for 'mv' of
//            ../inside/mv.js; `keep` is handed what ../inside/remote.js sends of it (see "emitters"
//            below). `EMITS` holds the numbers of ../wire.ts it keeps to, which a test holds to the wire.
//
// A storage buffer (what `instancedArray()` and `attributeArray()` return) is its own handle: `type`,
// `count`, and `value`, three's attribute in short: `value.array` holds the values the buffer starts
// with, and setting `value.needsUpdate` sends the array again, which replaces what the GPU holds.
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
    constructor(o, a, v, s, r, w) { this._o = o; this._a = a ? (trace === null ? a : a.map(now)) : NONE; this._v = v || null; this._s = s || null; this._r = r || null; this._w = w || null; }
  }
  const NONE = Object.freeze([]);
  const isNode = (x) => x instanceof N;

  /**
   * The statements of the `Fn` that is being called, or null outside one. `writes`: what is put into
   * each buffer's own element, by its handle, in the order written. `vars`: each variable's present
   * value. `test`: what must hold for an assignment here to happen (under an `If`), or null.
   */
  let trace = null;
  /** A node as it stands now: a variable, or a buffer's own element, is the value last put into it. */
  function now(n) {
    if (trace === null || !(n instanceof N) || n._live === undefined) return n;
    const live = n._live;
    if (live.buf !== undefined) return trace.writes.get(live.buf) || n;
    return trace.vars.has(n) ? trace.vars.get(n) : n;
  }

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
    if (x instanceof N) return now(x);
    if (x instanceof StorageArray) fail(`${where || 'a value'} is a storage buffer: read an element of it with .element(i), or .toAttribute()`);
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

  // ---------- storage buffers: values on the GPU that compute steps write ----------
  const MAX_BUFFER_COUNT = 1 << 20;
  /**
   * `instancedArray(count, type)` or `instancedArray(array, type)`: `count` values of `type` ('float',
   * 'vec2', 'vec3' or 'vec4'), zeros or the numbers of `array` (count x the type's size of them).
   * `.element(i)` reads one; `.toAttribute()` reads the one of the instance drawn (of the vertex, for
   * an `attributeArray`).
   */
  class StorageArray {
    constructor(count, type, own) {
      if (!Object.hasOwn(SIZE, type)) fail(`${own}() takes the type 'float', 'vec2', 'vec3' or 'vec4', got ${say(type)}`);
      const size = SIZE[type];
      let array;
      if (typeof count === 'number') {
        if (!Number.isInteger(count) || count < 1 || count > MAX_BUFFER_COUNT) fail(`${own}() takes a count from 1 to ${MAX_BUFFER_COUNT}, got ${say(count)}`);
        array = new Float32Array(count * size);
      } else if (ArrayBuffer.isView(count) || Array.isArray(count)) {
        if (count.length === 0 || count.length % size !== 0 || count.length / size > MAX_BUFFER_COUNT) fail(`${own}(array, '${type}') takes ${size === 1 ? 'a' : `${size} numbers for each`} value, at most ${MAX_BUFFER_COUNT} values; got ${count.length} numbers`);
        array = Float32Array.from(count);
        count = array.length / size;
      } else fail(`${own}() takes a count or an array of numbers, got ${say(count)}`);
      this.type = type; this.count = count; this.value = { array, needsUpdate: false, count, itemSize: size };
      this._index = own === 'attributeArray' ? exports.vertexIndex : exports.instanceIndex;
    }
    element(i) {
      const index = toNode(i, "element()'s index");
      const n = new N('buffer', [index], null, null, this);
      // Its own element: within a step, what was put into it.
      if (index === exports.instanceIndex) n._live = { buf: this };
      return n;
    }
    toAttribute() { return this.element(this._index); }
  }
  exports.instancedArray = (count, type = 'float') => new StorageArray(count, type, 'instancedArray');
  exports.attributeArray = (count, type = 'float') => new StorageArray(count, type, 'attributeArray');

  // ---------- what the page fills in, and what the geometry gives ----------
  for (const name of ['time', 'deltaTime', 'cameraPosition', 'cameraProjectionMatrix', 'cameraViewMatrix', 'screenUV', 'positionLocal', 'positionWorld', 'positionView', 'positionViewDirection',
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

  // ---------- WGSL of the program's own ----------
  // `wgslFn(code, includes)` is three's: the first function of `code`, called with nodes in the order of its parameters
  // or with one object of them by name. `wgsl(code, includes)` is functions and constants that another includes. The
  // text crosses whole in the entry that calls it, and the page reads it (../wgsl.ts says what it takes).
  const PARTS = Symbol('wgsl');
  function partsOf(code, includes, what) {
    if (typeof code !== 'string') fail(`${what} takes the WGSL text as a string, got ${say(code)}`);
    if (includes !== undefined && includes !== null && !Array.isArray(includes)) fail(`${what}'s includes are an array of wgslFn() and wgsl(), got ${say(includes)}`);
    const parts = [code];
    for (const include of includes || []) {
      const theirs = include !== null && (typeof include === 'object' || typeof include === 'function') ? include[PARTS] : undefined;
      if (theirs === undefined) fail(`${what}'s includes are wgslFn() and wgsl(), got ${say(include)}`);
      for (const part of theirs) if (!parts.includes(part)) parts.push(part);
    }
    return Object.freeze(parts);
  }
  exports.wgsl = (code, includes) => Object.freeze({ [PARTS]: partsOf(code, includes, 'wgsl()') });
  exports.wgslFn = (code, includes) => {
    const parts = partsOf(code, includes, 'wgslFn()');
    const text = parts.join('\n');
    const first = /\bfn\s+[A-Za-z_][A-Za-z0-9_]*\s*\(([^)]*)\)/.exec(code.replace(/\/\/[^\n]*|\/\*[\s\S]*?\*\//g, ''));
    const names = first === null ? [] : first[1].split(',').map((p) => p.split(':')[0].trim()).filter(Boolean);
    const call = (...args) => {
      const one = args[0];
      if (args.length === 1 && one !== null && typeof one === 'object' && !(one instanceof N) && numbersOf(one) === null) {
        args = names.map((name) => { if (!Object.hasOwn(one, name)) fail(`wgslFn(): no value for its parameter \`${name}\``); return one[name]; });
      }
      return new N('wgsl', args.map((x) => toNode(x, "wgslFn()'s value")), null, null, null, text);
    };
    call[PARTS] = parts;
    return call;
  };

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
  for (const op of ['passColor', 'passDepth']) {
    exports[op] = (slot, { size = 0, span = 0, eye = [0,0,1], near = 0.1, far = 100, includeMain = false, once = false } = {}) =>
      new N(op, NONE, [slot, size, span, ...eye, near, far, +includeMain, +once]);
  }
  /** Ours. What the block's one flat mirror at height `y` shows, read where this pixel is on the screen, moved by `distort` (a vec2). */
  exports.mirror = (options = {}) => {
    const { y = 0, resolution = 1, distort = null } = options || {};
    if (typeof y !== 'number' || !Number.isFinite(y) || typeof resolution !== 'number' || !Number.isFinite(resolution)) fail('mirror() takes y and resolution as plain numbers');
    return new N('mirror', distort === null || distort === undefined ? NONE : [toNode(distort, "mirror()'s distort")], [y, resolution]);
  };
  /** Ours. What of the street outside is seen through this point of a surface, as light: a window. `distort` (a vec3, in metres) moves the point. */
  exports.street = (options = {}) => {
    const { distort = null } = options || {};
    return new N('street', distort === null || distort === undefined ? NONE : [toNode(distort, "street()'s distort")]);
  };
  /** Ours. How far off what the scene shows at this pixel is, and where; `.sample(uv)` reads another place on the screen. For a surface it is what lies behind it. */
  class Scene extends N {
    sample(at) { return new N(this._o, [toNode(at, `${this._o}.sample()'s place`)]); }
  }
  for (const name of ['sceneDepth', 'scenePosition']) exports[name] = new Scene(name);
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
      const outer = trace === null;
      if (outer) trace = { writes: new Map(), vars: new Map(), test: null };
      const mine = trace;
      try {
        const out = f(one ? args[0] : args);
        if (out !== undefined) {
          if (outer && mine.writes.size > 0) fail('an Fn that writes a buffer is a compute step and returns nothing: Fn(() => { ... })().compute(count)');
          return toNode(out, "what an Fn's function returns");
        }
        if (!outer) return undefined;
        if (mine.writes.size === 0) fail('the function given to Fn() returned nothing and wrote no buffer: it must return its value, or, as a compute step, put values into buffer.element(instanceIndex)');
        return new Kernel(mine.writes);
      } finally {
        if (outer) trace = null;
      }
    };
  };

  /** What a call of an `Fn` that writes buffers gives: `.compute(count)` makes the step. */
  class Kernel {
    constructor(writes) { this._writes = writes; }
    compute(count) {
      if (!Number.isInteger(count) || count < 1) fail(`.compute() takes how many times the step runs, a whole number from 1, got ${say(count)}`);
      for (const buf of this._writes.keys()) if (count > buf.count) fail(`.compute(${count}) runs more often than a buffer it writes has values (${buf.count})`);
      return new Step(this._writes, count);
    }
  }
  /** A compute step, for `world.set({ compute: [...] })` and `world.compute(step)`. */
  class Step {
    constructor(writes, count) { this._writes = writes; this._count = count; Object.freeze(this); }
  }
  const isStep = (x) => x instanceof Step;
  const isBuffer = (x) => x instanceof StorageArray;

  // ---------- emitters: particles the program starts on the GPU ----------
  // `emitter()` of 'mv' (../inside/mv.js) is made here, since its spawn is traced as an Fn's function
  // is. The spawn is called once, with a node for each name of `params` (a part of an `emitParam`
  // vec4: the params are packed in the order they are named into at most four vec4s, each into the
  // first with room for it), `nth` and `count` (`emitNth`, `emitCount`), and `rand()`, whose k-th call
  // is `emitRandom` k. What it puts into buffer.element(instanceIndex) is a step of `births` elements
  // whose `instanceIndex` is the slot of a particle started, which the page gives out (../wire.ts,
  // the `emitter` item). `emit()` packs its numbers as the params were packed, and keeps at most
  // MAX_EMITS of them until ../inside/remote.js takes them at the end of the frame.
  const MAX_EMITS = 64, MAX_EMIT_PARAMS = 4, MAX_EMIT_RANDOMS = 32, BIRTHS = 4096, MAX_EMIT_NUMBER = 1e30;
  const EMIT_NAME = /^[A-Za-z][A-Za-z0-9_]{0,31}$/;
  /** A mistake made with `emitter()` or `emit()`, which are of 'mv', not of 'three/tsl'. */
  const failMv = (text) => { throw new TypeError(`mv: ${text}`); };
  /** A name the program gave, as it wrote it. */
  const named = (x) => typeof x === 'string' ? `\`${x.slice(0, 40)}\`` : say(x);
  const RESERVED = ['nth', 'count', 'rand'];
  /** The buffer written by each emitter that is not disposed, and that emitter. */
  const emitting = new Map();

  /** The numbers of one value an emit carries for a param, or a throw that says what was wrong. */
  function emitNumbers(x, p) {
    const n = p.size === 1 ? (typeof x === 'number' ? [x] : null) : Array.isArray(x) || ArrayBuffer.isView(x) ? x : numbersOf(x);
    if (n === null || n.length !== p.size) failMv(`emit(): \`${p.name}\` is a ${p.type}, which takes ${p.size === 1 ? 'a number' : `an array of ${p.size} numbers or a ${p.size === 3 ? 'Vector3 or a Color' : `Vector${p.size}`}`}, got ${say(x)}`);
    for (let c = 0; c < p.size; c++) if (typeof n[c] !== 'number' || !Number.isFinite(n[c])) failMv(`emit(): \`${p.name}\` must be finite numbers, got ${say(n[c])}`);
    return n;
  }

  /**
   * Makes an emitter (see the top of this part). `keep(rec)` is called with what ../inside/remote.js
   * reads of it: { spawn (a Step), capacity, births, params (vec4s), n (the counts of the emits that
   * wait), v (their numbers, params x 4 for each), live }. `keep` null is the host's copy, where `emit`
   * gives false and nothing waits. What the program is given is the emitter's handle.
   */
  function emitter(capacity, params, spawn, options, keep) {
    if (trace !== null) failMv('emitter() is made outside an Fn, as a buffer is: its spawn is traced as a step of its own');
    if (!Number.isInteger(capacity) || capacity < 1 || capacity > MAX_BUFFER_COUNT) failMv(`emitter() takes its capacity as a whole number from 1 to ${MAX_BUFFER_COUNT}, got ${say(capacity)}`);
    if (params === null || typeof params !== 'object' || Array.isArray(params)) failMv(`emitter() takes its params as an object of names and types, as { at: 'vec3', speed: 'float' }, got ${say(params)}`);
    if (typeof spawn !== 'function') failMv(`emitter() takes its spawn as a function, got ${say(spawn)}`);
    const o = options === undefined || options === null ? {} : options;
    if (typeof o !== 'object') failMv(`emitter()'s options are an object, got ${say(options)}`);
    for (const key of Object.keys(o)) if (key !== 'births') failMv(`emitter() takes the option births alone, got ${named(key)}`);
    const births = o.births === undefined ? Math.min(capacity, BIRTHS) : o.births;
    if (!Number.isInteger(births) || births < 1 || births > capacity) failMv(`emitter()'s births is a whole number from 1 to its capacity (${capacity}), got ${say(births)}`);

    // The params, packed: each into the first vec4 with room for it.
    const layout = [], used = [0, 0, 0, 0];
    let numbers = 0, vec4s = 0;
    for (const name of Object.keys(params)) {
      const type = params[name];
      if (!EMIT_NAME.test(name) || RESERVED.includes(name)) failMv(`emitter(): a param's name is a letter and then letters, digits or _, 32 at most, and not ${RESERVED.join(', ')}: got ${named(name)}`);
      if (!Object.hasOwn(SIZE, type)) failMv(`emitter(): the param \`${name}\` is of the type 'float', 'vec2', 'vec3' or 'vec4', got ${named(type)}`);
      const size = SIZE[type];
      numbers += size;
      let j = 0;
      while (j < MAX_EMIT_PARAMS && used[j] + size > 4) j++;
      if (numbers > MAX_EMIT_PARAMS * 4 || j === MAX_EMIT_PARAMS) failMv(`emitter(): the params hold at most ${MAX_EMIT_PARAMS * 4} numbers, in ${MAX_EMIT_PARAMS} vec4s, and \`${name}\` does not fit`);
      layout.push({ name, type, size, at: j * 4 + used[j] });
      const n = new N('emitParam', NONE, [j]);
      layout[layout.length - 1].node = n['xyzw'.slice(used[j], used[j] + size)];
      used[j] += size;
      vec4s = Math.max(vec4s, j + 1);
    }

    // The spawn, traced once.
    const made = {};
    for (const p of layout) made[p.name] = p.node;
    let randoms = 0;
    made.nth = new N('emitNth');
    made.count = new N('emitCount');
    made.rand = () => {
      if (randoms >= MAX_EMIT_RANDOMS) failMv(`rand() is called at most ${MAX_EMIT_RANDOMS} times in a spawn`);
      return new N('emitRandom', NONE, [randoms++]);
    };
    Object.freeze(made);
    const mine = { writes: new Map(), vars: new Map(), test: null };
    let out;
    trace = mine;
    try { out = spawn(made); } finally { trace = null; }
    if (out !== undefined) failMv('a spawn returns nothing: it puts the values of a new particle into buffer.element(instanceIndex)');
    if (mine.writes.size === 0) failMv('the spawn of emitter() wrote no buffer: it puts the values of a new particle into buffer.element(instanceIndex)');
    for (const buf of mine.writes.keys()) {
      if (capacity > buf.count) failMv(`emitter(${capacity}) gives out more slots than a buffer its spawn writes has values (${buf.count})`);
      if (emitting.has(buf)) failMv('a buffer this spawn writes is written by another emitter: a buffer is written by one emitter at most, until that one is disposed');
    }

    const per = vec4s * 4;
    const rec = { spawn: new Step(mine.writes, births), capacity, births, params: vec4s, n: [], v: new Float32Array(MAX_EMITS * per), live: true };
    for (const buf of mine.writes.keys()) emitting.set(buf, rec);
    const scratch = new Float32Array(per);
    const byName = new Map(layout.map((p) => [p.name, p]));
    const handle = Object.freeze({
      capacity, births,
      emit(count, values) {
        if (typeof count !== 'number') failMv(`emit() takes how many particles to start as a number, got ${say(count)}`);
        scratch.fill(0);
        if (values !== undefined && values !== null) {
          if (typeof values !== 'object') failMv(`emit() takes its values as an object of the emitter's params, got ${say(values)}`);
          for (const name of Object.keys(values)) {
            const p = byName.get(name);
            if (p === undefined) failMv(`emit(): ${named(name)} is not one of the emitter's params (${layout.map((q) => q.name).join(', ') || 'it has none'})`);
            const x = values[name];
            if (x === undefined) continue;
            const n = emitNumbers(x, p);
            for (let c = 0; c < p.size; c++) scratch[p.at + c] = Math.min(MAX_EMIT_NUMBER, Math.max(-MAX_EMIT_NUMBER, n[c]));
          }
        }
        const n = Math.min(Math.floor(count), births);
        if (!(n >= 1) || keep === null || !rec.live || rec.n.length >= MAX_EMITS) return false;
        rec.v.set(scratch, rec.n.length * per);
        rec.n.push(n);
        return true;
      },
      dispose() {
        if (!rec.live) return;
        rec.live = false;
        rec.n.length = 0;
        for (const buf of mine.writes.keys()) if (emitting.get(buf) === rec) emitting.delete(buf);
      },
    });
    if (keep !== null) keep(rec);
    return handle;
  }

  const inside = (name) => { if (trace === null) fail(`${name} is a statement, for the inside of an Fn's function: a compute step is Fn(() => { ... })().compute(count)`); };
  /** Runs `f` with assignments in it happening only where `test` holds. */
  function branch(test, f) {
    if (typeof f !== 'function') fail(`If() takes a test and a function, got ${say(f)}`);
    const before = trace.test;
    trace.test = before === null ? test : exports.and(before, test);
    try { f(); } finally { trace.test = before; }
  }
  /** three's `If(test, f)`, `.ElseIf(test, f)`, `.Else(f)`. */
  exports.If = (test, f) => {
    inside('If()');
    const tests = [toNode(test, "If()'s test")];
    branch(tests[0], f);
    const none = () => exports.not(tests.length === 1 ? tests[0] : exports.or(...tests));
    const chain = {
      ElseIf(next, g) { inside('ElseIf()'); const t = toNode(next, "ElseIf()'s test"); branch(exports.and(none(), t), g); tests.push(t); return chain; },
      Else(g) { inside('Else()'); branch(none(), g); },
    };
    return chain;
  };
  /**
   * three's `Loop(count, ({ i }) => ...)`, or `Loop({ start, end }, ...)`, unrolled: the bounds are plain
   * numbers, at most 1,024 turns, and `i` is each number as a constant. A loop on the GPU is WGSL's.
   */
  exports.Loop = (bounds, f) => {
    inside('Loop()');
    let start = 0, end = bounds;
    if (bounds !== null && typeof bounds === 'object' && !(bounds instanceof N)) { start = bounds.start ?? 0; end = bounds.end; }
    if (!Number.isInteger(start) || !Number.isInteger(end)) fail('Loop() takes plain whole numbers here, and is unrolled: for a loop that runs on the GPU, write it in WGSL (wgslFn)');
    if (end - start > 1024) fail(`Loop() unrolls at most 1,024 turns, and this has ${end - start}`);
    if (typeof f !== 'function') fail(`Loop() takes a function, got ${say(f)}`);
    for (let k = start; k < end; k++) f({ i: constant([k]) });
  };
  exports.Break = exports.Continue = () => fail('Break() and Continue() do not exist here: Loop() is unrolled. For a loop on the GPU, write it in WGSL (wgslFn)');

  /** Puts `value` into a variable or a buffer's own element, under the tests of the `If`s around it. */
  function assign(target, value, name) {
    inside(`.${name}()`);
    // Some parts of a buffer's own element (`p.y.assign(v)`): the whole element, with those parts new.
    if (target._o === 'swizzle' && target._from !== undefined && target._from._live !== undefined && target._from._live.buf !== undefined) {
      const whole = target._from, size = SIZE[whole._live.buf.type], parts = target._s, v = toNode(value, `.${name}()'s value`);
      const at = [...parts].map((c) => 'xyzwrgba'.indexOf(c) % 4);
      if (at.some((k) => k >= size) || new Set(at).size !== at.length) fail(`.${parts}.${name}() names parts that a ${whole._live.buf.type} does not have, or one twice`);
      if (size === 1) return assign(whole, v, name);
      const cur = now(whole);
      const each = [];
      for (let k = 0; k < size; k++) { const j = at.indexOf(k); each.push(j < 0 ? cur['xyzw'[k]] : at.length === 1 ? v : v['xyzw'[j]]); }
      assign(whole, exports[`vec${size}`](...each), name);
      return target;
    }
    const live = target._live;
    if (live === undefined) fail(target._o === 'buffer' ? 'a compute step writes only the element of its own instanceIndex: buffer.element(instanceIndex)' : `.${name}() is for a .toVar() or a buffer's element(instanceIndex)`);
    let v = toNode(value, `.${name}()'s value`);
    if (trace.test !== null) v = exports.select(trace.test, v, now(target));
    if (live.buf !== undefined) {
      // A step's writes are in the order they were first made, which is the order of the table.
      trace.writes.set(live.buf, v);
    } else trace.vars.set(target, v);
    return target;
  }

  // ---------- methods and swizzles of every node ----------
  for (const name of methods) Object.defineProperty(N.prototype, name, { value(...args) { return exports[name](this, ...args); }, writable: true, configurable: true });
  Object.defineProperty(N.prototype, 'step', { value(edge) { return exports.step(edge, this); }, writable: true, configurable: true });
  Object.defineProperty(N.prototype, 'smoothstep', { value(low, high) { return exports.smoothstep(low, high, this); }, writable: true, configurable: true });
  for (const set of ['xyzw', 'rgba']) {
    const grow = (s) => {
      if (s.length > 0) Object.defineProperty(N.prototype, s, { get() { const n = new N('swizzle', [this], null, s); n._from = this; return n; }, configurable: true });
      if (s.length < 4) for (const c of set) grow(s + c);
    };
    grow('');
  }
  // Statements, within an Fn's function only (see the top of this file). Outside one, a variable is the value itself.
  Object.defineProperty(N.prototype, 'toVar', { value() {
    if (trace === null) return this;
    const v = now(this);
    const n = new N(v._o, v._a, v._v, v._s, v._r, v._w);
    n._live = {};
    trace.vars.set(n, v);
    return n;
  }, configurable: true });
  Object.defineProperty(N.prototype, 'toConst', { value() { return now(this); }, configurable: true });
  Object.defineProperty(N.prototype, 'assign', { value(x) { return assign(this, x, 'assign'); }, configurable: true });
  for (const [name, by] of [['addAssign', 'add'], ['subAssign', 'sub'], ['mulAssign', 'mul'], ['divAssign', 'div']]) {
    Object.defineProperty(N.prototype, name, { value(x) { inside(`.${name}()`); return assign(this, exports[by](this, x), name); }, configurable: true });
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
      if (n._r !== null) e.r = n._o === 'texture' ? ctx.tex(n._r) : n._o === 'buffer' ? ctx.buf(n._r) : ctx.uni(n._r);
      if (n._w !== null) e.w = n._w;
      const key = `${e.o}|${e.a ? e.a.join(',') : ''}|${e.v ? e.v.join(',') : ''}|${e.s || ''}|${e.r || ''}|${e.w || ''}`;
      let at = same.get(key);
      if (at === undefined) { at = table.length; table.push(e); same.set(key, at); }
      place.set(n, at);
    }
    // The result must be last. It is, unless it said the same as an earlier entry, which then is the whole table's point.
    const result = place.get(root);
    return result === table.length - 1 ? table : table.slice(0, result + 1);
  }

  /** The buffers a step writes and reads, each once. */
  function steps(step) {
    const seen = new Set(step._writes.keys()), todo = [...step._writes.values()], done = new Set();
    while (todo.length > 0) {
      const n = todo.pop();
      if (done.has(n)) continue;
      done.add(n);
      if (n._o === 'buffer') seen.add(n._r);
      for (const c of n._a) todo.push(c);
    }
    return [...seen];
  }
  /** A step as the wire has it. Each write is a table of its own. */
  function step(s, ctx) {
    const writes = [];
    for (const [buf, value] of s._writes) writes.push({ buf: ctx.buf(buf), table: encode(value, ctx) });
    return { count: s._count, writes };
  }

  self.__mv_tsl = Object.freeze({ exports: Object.freeze(exports), encode, isNode, isStep, isBuffer, step, steps, emitter, EMITS: Object.freeze({ MAX_EMITS, MAX_EMIT_PARAMS, MAX_EMIT_RANDOMS }) });
})();
