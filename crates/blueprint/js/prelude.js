// What surrounds a blueprint's module: it takes away what a module may not have, and it runs one
// build. What a module may rely on is written in blueprint.d.ts beside this file, and nowhere else.
//
// This is plain script text that is evaluated once, after writer.js, before any module is loaded.
// It runs unchanged in QuickJS at the host and in a worker of a browser at a visitor, so it uses
// nothing one of them lacks (no TextDecoder, no Intl) and asks neither which it is. Whoever
// evaluates it only loads a module and calls
//
//   globalThis.mvBuild(module, job)
//
// `module` is the loaded module's namespace object. `job` is
//   { params: Uint8Array   the entity's params bytes, which may be none
//     size: [x, y, z]      the entity's size divided by its scale
//     assets: Uint8Array[] the blueprint's assets, in the manifest's order
//     seed: Uint8Array }   the 32 bytes of the build key
// It returns { vertices, triangles, buffer, log }: the counts, an ArrayBuffer in the shape the
// top of writer.js gives, and what the module logged. Or it throws an Error with two more
// fields: `kind`, one of KINDS_OF_FAILURE below, and `log`. The error's `stack` is that of what
// the module threw, so that the caller finds the line in the module's own file.
(function () {
  'use strict';

  const { MeshBuilder, MeshError } = globalThis.mvWriter;
  // The module gets a writer as an argument and has no use for the class.
  delete globalThis.mvWriter;

  /**
   * Every kind of failure mvBuild throws. The first five are this file's own, the others are the
   * writer's codes. Whoever loads the module adds its own kinds for what it sees before and
   * around this call (a module that does not parse, a budget that ran out).
   */
  const KINDS_OF_FAILURE = ['no-build', 'params', 'threw', 'async', 'output', 'vertices', 'triangles', 'not-finite', 'index', 'argument', 'unbalanced'];

  /** The most characters of console text kept for one build. mv-mesh names the same number. */
  const MAX_LOG = 65536;

  // ---- what a module may not have ----

  // A module must give the same mesh on every machine and at every time, so there is no chance
  // and no clock. Each of these throws a sentence that says what to use instead.
  const absent = (name) => function () {
    throw new Error(`${name} is not there for a blueprint, because a build must give the same mesh on every machine. Use entity.random(), which gives numbers from 0 to 1 that are the same everywhere`);
  };
  Math.random = absent('Math.random()');
  const NoDate = absent('Date');
  for (const name of ['now', 'parse', 'UTC']) NoDate[name] = NoDate;
  Object.defineProperty(globalThis, 'Date', { value: NoDate, writable: true, configurable: true });
  Object.defineProperty(globalThis, 'performance', { value: Object.freeze({ now: absent('performance.now()') }), writable: true, configurable: true });

  // A visitor's sandbox forbids making code from text, so the host refuses it too: what passes
  // at the host must pass at a visitor.
  const noCode = function () {
    throw new Error('eval and new Function are not there for a blueprint: a module is one file of plain code');
  };
  globalThis.eval = noCode;
  for (const made of [function () {}, function* () {}, async function () {}, async function* () {}]) {
    Object.defineProperty(Object.getPrototypeOf(made), 'constructor', { value: noCode, configurable: true });
  }

  // ---- console ----

  let log = '';
  let logCut = false;
  const say = (...parts) => {
    if (logCut) return;
    let line = '';
    for (const part of parts) {
      let text;
      try { text = typeof part === 'string' ? part : JSON.stringify(part) ?? String(part); } catch (_) { text = String(part); }
      line += (line ? ' ' : '') + text;
    }
    if (log.length + line.length + 1 > MAX_LOG) {
      logCut = true;
      log += '(the log is cut here: a build keeps 64 KiB of it)\n';
    } else log += line + '\n';
  };
  Object.defineProperty(globalThis, 'console', { value: Object.freeze({ log: say, info: say, warn: say, error: say, debug: say }), writable: true, configurable: true });
  const takeLog = () => { const text = log; log = ''; logCut = false; return text; };

  // ---- the entity ----

  /** UTF-8 to text, strictly, by hand: QuickJS has no TextDecoder. A byte order mark at the start is dropped. */
  function utf8(bytes, what) {
    const bad = () => new Error(`${what} is not UTF-8 text`);
    let out = '';
    let units = [];
    let i = bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? 3 : 0;
    while (i < bytes.length) {
      const a = bytes[i++];
      let code, more, least;
      if (a < 0x80) { code = a; more = 0; least = 0; }
      else if (a >= 0xc2 && a < 0xe0) { code = a & 31; more = 1; least = 0x80; }
      else if (a >= 0xe0 && a < 0xf0) { code = a & 15; more = 2; least = 0x800; }
      else if (a >= 0xf0 && a < 0xf5) { code = a & 7; more = 3; least = 0x10000; }
      else throw bad();
      for (; more > 0; more--) {
        const b = bytes[i++];
        if ((b & 0xc0) !== 0x80) throw bad();
        code = (code << 6) | (b & 63);
      }
      if (code < least || code > 0x10ffff || (code >= 0xd800 && code < 0xe000)) throw bad();
      if (code < 0x10000) units.push(code);
      else units.push(0xd800 + ((code - 0x10000) >> 10), 0xdc00 + ((code - 0x10000) & 1023));
      // Text is joined a piece at a time: one call with every unit as an argument would overflow the stack.
      if (units.length >= 4096) { out += String.fromCharCode.apply(null, units); units = []; }
    }
    return out + String.fromCharCode.apply(null, units);
  }

  /** Freezes a JSON value and everything in it, without recursion: params may be nested deeply. */
  function freezeAll(value) {
    const open = [value];
    while (open.length) {
      const next = open.pop();
      if (next === null || typeof next !== 'object') continue;
      Object.freeze(next);
      for (const key in next) open.push(next[key]);
    }
    return value;
  }

  /** One asset. The module's own copy of the bytes is made when it first asks, so text() and json() always read the bytes as they arrived. */
  function asset(source, index) {
    let copy = null;
    return Object.freeze({
      get bytes() { return (copy ??= source.slice()); },
      text: () => utf8(source, `asset ${index}`),
      json: () => JSON.parse(utf8(source, `asset ${index}`)),
    });
  }

  /** swing's seeded generator (ref/swing/src/world/batch.js, rng), started from the first four bytes of the build key. */
  function random(seed) {
    let s = seed[0] | (seed[1] << 8) | (seed[2] << 16) | (seed[3] << 24);
    return () => {
      s = (s + 0x6d2b79f5) | 0;
      let t = Math.imul(s ^ (s >>> 15), s | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  // ---- one build ----

  /** The error mvBuild throws. `from` is what was thrown, if the failure began as that: its stack names the module's line. */
  function failure(kind, message, from) {
    const error = new Error(message);
    error.kind = kind;
    error.log = takeLog();
    try { if (from && typeof from.stack === 'string') error.stack = from.stack; } catch (_) { /* a thrown thing may answer anything */ }
    return error;
  }

  /** What the module threw, as a failure. A thrown thing can be anything, so every reading of it is guarded. */
  function thrown(what) {
    if (what instanceof MeshError) return failure(what.code, what.message, what);
    let message;
    try {
      message = what instanceof Error ? (what.name && what.name !== 'Error' ? `${what.name}: ${what.message}` : String(what.message)) : `the module threw ${typeof what === 'string' ? JSON.stringify(what) : String(what)}, which is not an Error`;
    } catch (_) {
      message = 'the module threw something that cannot be read';
    }
    return failure('threw', message, what);
  }

  function mvBuild(module, job) {
    let build;
    try { build = module.build; } catch (error) { throw thrown(error); }
    if (typeof build !== 'function') {
      let hint = '';
      try { if (typeof module.default === 'function') hint = ' This module has a default export: name it instead, "export function build"'; } catch (_) { /* no hint then */ }
      throw failure('no-build', `the module exports no function "build". Write: export function build(mesh, entity) { ... }${hint}`);
    }

    let params = null;
    if (job.params.length > 0) {
      try { params = freezeAll(JSON.parse(utf8(job.params, 'params'))); } catch (error) {
        throw failure('params', `the entity's params are not JSON: ${error && error.message}`);
      }
    }
    const entity = Object.freeze({
      params,
      size: Object.freeze([+job.size[0], +job.size[1], +job.size[2]]),
      assets: Object.freeze(job.assets.map(asset)),
      random: random(job.seed),
    });

    // A writer of its own for every build: a module that kept the last one cannot reach this mesh.
    const writer = new MeshBuilder();
    let result;
    try { result = build(writer, entity); } catch (error) { throw thrown(error); }
    let waits = false;
    try { waits = result !== undefined && result !== null && typeof result.then === 'function'; } catch (_) { waits = true; }
    if (waits) throw failure('async', 'build() returned a promise. A build runs in one go and returns nothing: remove async and await');
    let mesh;
    try { mesh = writer.finish(); } catch (error) { throw thrown(error); }
    // Only a module that replaced the writer's last step gets here with something else.
    if (mesh === null || typeof mesh !== 'object') throw failure('output', 'what the build handed back is not a mesh. The writer makes it: do not replace or reach into the writer');
    return { vertices: mesh.vertices, triangles: mesh.triangles, buffer: mesh.buffer, log: takeLog() };
  }

  Object.defineProperty(globalThis, 'mvBuild', { value: mvBuild });
  Object.defineProperty(mvBuild, 'kinds', { value: Object.freeze(KINDS_OF_FAILURE) });
})();
