// The outside phase of a program: the one call of its `outside`, and what came of it.
//
// A block is drawn from the street as one mesh, which its program draws with the mesh writer
// (./writer.js) when its main file exports a function `outside`. Whoever runs a program runs this
// phase after every file is loaded and before `init`: the sandbox worker at a visitor (./boot.js),
// and the process a block's host checks a folder with, which runs nothing else of the program. Both
// evaluate this same text, so that the same files and the same name give the same mesh at both.
//
// This is plain script text with no imports and uses nothing but the language. It leaves one name
// behind, self.__mv_outside, which whoever evaluated it takes and removes:
//
//   exportsOf(namespace) -> { outside: boolean, init: boolean }
//       Which of the two halves the main file exports as functions. Never throws.
//   run(namespace, writer, { size: [x, y, z], name: Uint8Array })
//       -> { mesh: { vertices, triangles, buffer } | null, inside: boolean, fail: { kind, message, error } | null }
//       Calls `outside(mesh, block)` once and finishes the mesh. It throws nothing of its own
//       and catches whatever the program throws; a program that replaced a part of the language
//       the phase itself is made of fails as `threw` like any other. (Whoever calls it beside
//       such a program still does well to catch: ./boot.js does.)
//       `namespace` is the main module's namespace object and `writer` what ./writer.js left
//       ({ MeshBuilder, MeshError }). `size` is the block's box in metres and `name` the name of the
//       program's version (the manifest's name, 32 bytes), of which the first four bytes start
//       `block.random`.
//       `mesh` is the finished mesh as the writer hands it (its counts and one ArrayBuffer), or null:
//       the main file exports no `outside`, or the call failed. `inside` says whether the main file
//       exports a function `init`. `fail` is why there is no mesh although one was to be drawn, or
//       why the program is none at all: `kind` is a failure kind of the contract (`no-program`,
//       `threw`, `async`, `output`, or a code of the writer: `vertices`, `triangles`, `not-finite`,
//       `index`, `argument`, `unbalanced`), `message` one sentence for the author, and `error` what
//       was thrown, if the failure began as that: its stack names the line in the program's file.
//       An error of the writer's class that carries any other code is the program's own making
//       (the class can be reached through a writer) and counts as `threw`.
//
// WHAT `outside` IS HANDED, and nothing else: a writer of its own, and a frozen `block` that holds
// `size` (a frozen [x, y, z]) and `random`. `random()` gives the next of a row of numbers from 0 up
// to 1 that depends on the first four bytes of the name alone, so one version of a program draws one
// outside on every machine and at every time; it needs no `this`. `outside` is not told what the
// page draws with, whether the visitor wears a headset, or anything of the visit: what it draws must
// depend on the program's files and the box alone, or a mesh kept from an earlier visit would not be
// the mesh of this one.
//
// WHAT IT CAN READ ALL THE SAME. Being handed nothing of the visit is not being unable to learn of
// it. In a visitor's sandbox the phase runs in the worker the rest of the program runs in, and so
// does the code at the top level of every file before it: all of it can read what any code there
// can, which is the browser's name (and so whether it is a headset's), the language, the time zone,
// the number of cores, both clocks, Math.random and crypto.getRandomValues. A program that wants to
// can draw another outside for every visitor and every visit. So "one version draws one outside" is
// a property of honest programs and nothing more, and nobody may build on it: a mesh is judged by
// the rule at every visitor who draws it, a raw mesh that one visitor's sandbox drew is never handed
// to another visitor (it can carry what the program learned of the first), and whoever keeps raw
// meshes bounds how many it keeps.
//
// The call runs in the program's own realm, beside code that can replace anything here after its
// first line has run. So nothing in this file is a check that somebody else relies on: the mesh is
// a stranger's until the rule outside has passed it (../checks.ts, mv_mesh::place), a failure's kind
// is a stranger's word, and a program that reaches past the writer fools nobody but itself.
self.__mv_outside = (function () {
  'use strict';

  /** A row of numbers from 0 up to 1 that depends on four bytes alone. Whatever stands in for a byte that is not there counts as 0. */
  function random(seed) {
    let s = seed[0] | (seed[1] << 8) | (seed[2] << 16) | (seed[3] << 24);
    return () => {
      s = (s + 0x6d2b79f5) | 0;
      let t = Math.imul(s ^ (s >>> 15), s | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  /** Whether the namespace exports a function under this name. Reading a stranger's module may throw. */
  function exported(namespace, name) {
    try { return typeof namespace[name] === 'function'; } catch (_) { return false; }
  }

  function exportsOf(namespace) {
    return { outside: exported(namespace, 'outside'), init: exported(namespace, 'init') };
  }

  /** The codes an error of the writer carries (./writer.js). The table inherits from nothing, so no program can add to it. */
  const WRITER_CODES = Object.freeze({ __proto__: null, vertices: true, triangles: true, 'not-finite': true, index: true, argument: true, unbalanced: true });

  /** What was thrown, as a failure. A thrown thing can be anything, so every reading of it is guarded. */
  function thrown(what, MeshError) {
    let kind = 'threw';
    let message;
    try {
      // Only the writer's own codes: an error of its class with another code is one the program made.
      if (what instanceof MeshError && typeof what.code === 'string' && WRITER_CODES[what.code] === true) kind = what.code;
      message = what instanceof Error
        ? (kind === 'threw' && what.name && what.name !== 'Error' ? `${what.name}: ${what.message}` : `${what.message}`)
        : `outside threw ${typeof what === 'string' ? JSON.stringify(what) : String(what)}, which is not an Error`;
    } catch (_) {
      kind = 'threw';
      message = 'outside threw something that cannot be read';
    }
    return { kind, message, error: what };
  }

  function run(namespace, writer, block) {
    // Beside a program that replaced a part of the language, any line below may throw.
    try { return drawn(namespace, writer, block); }
    catch (error) {
      let message = 'the outside phase could not run';
      try { message = `the outside phase could not run: ${error && error.message !== undefined ? error.message : error}`; } catch (_) { /* what was thrown cannot be read */ }
      return { mesh: null, inside: exported(namespace, 'init'), fail: { kind: 'threw', message, error } };
    }
  }

  function drawn(namespace, writer, block) {
    const has = exportsOf(namespace);
    const out = { mesh: null, inside: has.init, fail: null };
    if (!has.outside) {
      if (!has.init) out.fail = { kind: 'no-program', message: 'the main file exports neither a function outside nor a function init: export function outside(mesh, block) { ... } draws the block as it is seen from the street, export function init(block) { ... } makes its inside', error: null };
      return out;
    }
    const { MeshBuilder, MeshError } = writer;
    const size = [+block.size[0], +block.size[1], +block.size[2]];
    const given = Object.freeze({ size: Object.freeze(size), random: random(block.name || []) });
    // A writer of its own for the one call: nothing kept from anywhere else can reach this mesh.
    const mesh = new MeshBuilder();
    let result;
    // Called as a plain function: the two arguments are all it is handed, and `this` is nothing.
    try { const draw = namespace.outside; result = draw(mesh, given); } catch (error) { out.fail = thrown(error, MeshError); return out; }
    let waits = false;
    try { waits = result !== undefined && result !== null && typeof result.then === 'function'; } catch (_) { waits = true; }
    if (waits) {
      // Whatever it settles to is nobody's any more: a rejection must not be reported a second time.
      try { result.then(undefined, () => {}); } catch (_) { /* no promise after all */ }
      out.fail = { kind: 'async', message: 'outside() returned a promise. An outside is drawn in one go and returns nothing: remove async and await', error: null };
      return out;
    }
    let finished;
    try { finished = mesh.finish(); } catch (error) { out.fail = thrown(error, MeshError); return out; }
    // Only a program that replaced the writer's last step gets here with something else.
    let whole = false;
    try {
      const { vertices, triangles, buffer } = finished;
      whole = Number.isInteger(vertices) && Number.isInteger(triangles) && buffer instanceof ArrayBuffer;
      if (whole) out.mesh = { vertices, triangles, buffer };
    } catch (_) { whole = false; }
    if (!whole) out.fail = { kind: 'output', message: 'what outside left behind is not a mesh. The writer makes it: do not replace or reach into the writer', error: null };
    return out;
  }

  return { exportsOf, run };
})();
