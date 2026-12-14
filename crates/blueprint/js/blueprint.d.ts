/**
 * THE CONTRACT between a blueprint's module and the world that runs it. This file is the only
 * place it is written. `mv-bot validate --api` prints it, and `mv-bot validate <folder>` holds a
 * folder to it.
 *
 * WHAT A MODULE IS
 *
 * One file of JavaScript, an ES module, named by `module` in the folder's scene.json. It exports
 * one function:
 *
 *     export function build(mesh, entity) { ... }
 *
 * `build` draws one thing by calling `mesh` (a MeshWriter, below) and returns nothing. It is
 * given what the scene file says of the entity (an Entity, below) and nothing else. Other
 * exports are ignored.
 *
 * - `build` runs once for each distinct input and is then dropped: the mesh it wrote is kept,
 *   the code is not. Entities with the same module, assets, params and size share one build.
 * - `build` is synchronous. Returning a promise is a failure, and so is leaving a rejected
 *   promise behind. No `async`, no `await`.
 * - A module is a single file. Any `import` is a failure. Put everything in the one file; data
 *   goes in an asset (a file listed under `assets` in scene.json).
 * - The same input must give the same mesh on every machine. So there is no clock and no chance:
 *   `Math.random()`, `Date` and `performance.now()` throw. Use `entity.random()`.
 * - Code at the module's top level runs once before the first build. Keep tables there.
 *
 * THE FRAME
 *
 * Lengths are metres. +Y is up. The front of a thing is -Z. The origin is the middle of the
 * bottom of the entity's box, so the box reaches from -size[0]/2 to +size[0]/2 along x, from 0
 * to size[1] along y, and from -size[2]/2 to +size[2]/2 along z. Draw inside it.
 *
 * A module is not told where its entity stands, how it is turned or how it is scaled. The world
 * scales what was built by the entity's `scale`, turns it by its `rotation` and puts the origin
 * at its `position`. After that every vertex must lie inside the entity's box, which stands
 * upright on `position` and does NOT turn with the entity. So for an entity that is turned,
 * declare a `size` large enough for the turned thing. `entity.size` is the declared size divided
 * by the scale, so a module that fills `entity.size` fills its box at any scale (if not turned).
 *
 * A triangle's front is the side its corners go anticlockwise on. Both sides are drawn. The
 * front only decides which way a flat piece is lit from.
 *
 * WHAT IS THERE AND WHAT IS NOT
 *
 * The language itself is there: Math (but not Math.random), JSON, Map, Set, typed arrays, string
 * and array methods, RegExp. `console.log` is there: `validate` prints what it wrote, a visitor
 * drops it. Nothing of a browser or of node is there, and a module that uses one of these fails
 * with "... is not defined": fetch, setTimeout, setInterval, TextDecoder, TextEncoder, Intl, URL,
 * crypto, structuredClone, atob, WebAssembly, document, window, self, require, process. `eval`
 * and `new Function` throw. To read an asset as text use `asset.text()`.
 *
 * LIMITS (all of them; `validate` checks each one)
 *
 *   vertices in one mesh                      65,535
 *   triangles in one mesh                     131,070
 *   vertices drawn in one bubble              131,072
 *   triangles drawn in one bubble             262,144
 *   bytes of one module's source              262,144
 *   bytes of one blueprint's assets together  4,194,304
 *   assets of one blueprint                   16
 *   bytes of one entity's params as JSON      256
 *   characters of console.log kept per build  65,536
 *   sides or rings of one rod, sphere, loft   255
 *   steps of one build at the host            4,096
 *   bytes of engine memory for one build      67,108,864
 *   bytes of engine stack for one build       262,144
 *   milliseconds for one build at a visitor   500
 *   milliseconds for one bubble at a visitor  4,000
 *   millimetres outside the box, tolerated    0.5
 *
 * A bubble's vertices and triangles are counted over its entities in the order of their ids, and
 * an entity counts its whole mesh even if it shares the build with another. An entity that does
 * not fit is not drawn. A step is a few thousand loop turns or calls: the sample lamp (289
 * vertices) takes 2, and a mesh at the vertex cap takes 200 to 400. The memory holds everything a
 * build makes, so a list that grows without end stops there. A visitor's limits are a clock, and
 * they are many times what the host's steps take, so what passes `validate` passes at a visitor.
 *
 * WHAT A FAILURE LOOKS LIKE
 *
 * `mv-bot validate <folder>` prints one block for each entity and ends with status 1 if any is
 * not ok. An entity is one of three things:
 *
 *     entity 20 (parts/lamp.js): ok
 *       289 vertices, 376 triangles, 2 of 4096 steps
 *       reaches 0.4 x 2 x 0.4 m of its 0.6 x 2 x 0.6 m box
 *
 *     entity 3 (nan.js): FAILED while running (not-finite)
 *       nan.js:3:27: rod(): b must be [x, y, z] with three finite numbers, and is [0, NaN, 0]
 *       after 1 of 4096 steps
 *
 *     entity 1 (wide.js): REFUSED after building (mesh-outside)
 *       82 vertices, 52 triangles, 1 of 4096 steps
 *       vertex 58, built at [-0.3000, 2.4000, 0.3000], stands at [0.7000, 2.4000, 1.3000] in the
 *       bubble, 0.1000 m beyond the low face of the entity's box along x: ...
 *
 * "ok" comes with what the mesh measures beside the box that was declared for it. FAILED means
 * `build` did not run to its end: the line names the file, line and column in the module, and
 * the kind of failure in brackets is one of FailureKind below. REFUSED means the mesh was built
 * and then did not pass the check every visitor makes: a vertex outside the entity's box
 * (mesh-outside: make `size` larger in scene.json, or the thing smaller), or the bubble's budget
 * used up by the entities before it (bubble-budget). Lines that begin with "log:" are what the
 * module wrote with console.log. At a visitor an entity that failed or was refused stays a
 * plain box.
 *
 * After a drawing call has failed the mesh is lost: catching the error and carrying on still
 * fails at the end.
 *
 * A WORKED EXAMPLE
 *
 * scene.json:
 *
 *     { "entities": [
 *       { "id": 20, "module": "lamp.js", "assets": ["palette.json"],
 *         "position": [3, 0, 3], "size": [0.6, 2, 0.6], "params": { "colour": "amber" } }
 *     ] }
 *
 * palette.json:
 *
 *     { "amber": [1.0, 0.75, 0.2], "ice": [0.6, 0.85, 1.0] }
 *
 * lamp.js:
 *
 *     // A lamp: an iron post with a lit globe on top, in the colour its params name.
 *     export function build(mesh, entity) {
 *       const palette = entity.assets[0].json();
 *       const light = palette[entity.params.colour];
 *       if (!light) throw new Error(`no colour "${entity.params.colour}" in the palette`);
 *       const [w, h] = entity.size;          // the box: 0.6 wide, 2 high
 *       const globe = w / 3;                 // the globe's radius
 *       const iron = 0x2a2d34;
 *       mesh.rod([0, 0, 0], [0, 0.06, 0], w / 4, iron, { sides: 12, top: w / 6 });   // the foot
 *       mesh.rod([0, 0.06, 0], [0, h - 2 * globe, 0], 0.035, iron, { cap: false });  // the post
 *       mesh.sphere(0, h - globe, 0, globe, globe, globe, { colour: light, kind: 'glow' }, 16, 10);
 *     }
 *
 * Then: `mv-bot validate <folder>`.
 */

/** A point or a direction. */
export type Vec3 = readonly [x: number, y: number, z: number];

/** A colour in sRGB: 0xRRGGBB, '#rrggbb' or '#rgb', or [r, g, b] from 0 to 1 (what a JSON palette holds). */
export type Colour = number | string | readonly [r: number, g: number, b: number];

/**
 * A kind of surface. 'matte' is lit by the world's fixed light. 'glow' is unlit and bright: a
 * lamp, a sign's letters, a screen. There are no others: 'spirit', the look of a person, is
 * refused.
 */
export type Kind = 'matte' | 'glow';

/**
 * How a piece is painted. A key that is not one of these is an error, not ignored. There are no
 * textures: colour is by piece (or by point, in a loft).
 */
export interface Style {
  /** White if left out. `color` is taken as another spelling of it. */
  colour?: Colour;
  /** 'matte' if left out. */
  kind?: Kind;
  /** Darkens (below 1) or brightens (up to 2) the colour: bake folds and shadow here. 1 if left out. Kept in steps of 1/128. */
  shade?: number;
}

/** Every drawing call takes a style or a colour alone, as its last drawing argument. Left out: white and matte. */
export type Paint = Colour | Style;

/**
 * One horizontal cross-section of a loft: its height, half-width (x) and half-depth (z), then how
 * far its centre is moved along z and x, and a shade for the row.
 */
export type Row = readonly [y: number, halfWidth: number, halfDepth?: number, z?: number, x?: number, shade?: number];

/** A point of a loft, handed to `shape` to be moved before it is written. */
export interface LoftPoint {
  x: number;
  y: number;
  z: number;
  shade: number;
  /** Set to give this point a colour other than the loft's. */
  colour?: Colour;
}

export interface LoftOptions {
  /** How square the cross-section is: 2 (left out) is an ellipse, larger is a box with rounder corners. */
  round?: number;
  /** false leaves the top end open. */
  top?: boolean;
  /** false leaves the bottom end open. */
  bottom?: boolean;
  /** Called for every point: `sin` and `cos` say where on the ring it is (cos -1 is the front, -Z). */
  shape?: (p: LoftPoint, row: number, sin: number, cos: number) => void;
}

export interface RodOptions {
  /** How many sides: 8 if left out, from 3 to 255. */
  sides?: number;
  /** The radius at the far end `b`, if it tapers. 0 makes a cone. */
  top?: number;
  /** false leaves the ends open. */
  cap?: boolean;
  /** true gives every side its own flat face: a prism. Otherwise the sides are shaded as one round surface. */
  flat?: boolean;
}

/**
 * The writer `build` draws with. It is empty at the start of each build. Every call checks its
 * arguments and the caps before it writes anything, and throws an error that names the call, as
 * in "box(): w is undefined, which is not a number that can be drawn".
 *
 * Vertices and triangles each call writes, to plan against the caps: box and beam 24 and 12;
 * quad 4 and 2; tri 3 and 1; a rod of n sides about 4n and 4n; a sphere of n sides and m rings
 * (n+1)(m+1) and 2n(m-1); a loft of n sides and m rows about (n+1)m + 2n and 2nm.
 */
export interface MeshWriter {
  /** How many vertices are written so far. */
  readonly vertices: number;
  /** How many triangles are written so far. */
  readonly triangles: number;

  // Solids.

  /** A box with its MIDDLE at (x, y, z), w wide (x), h high (y), d deep (z), turned by `yaw` radians about the upright axis. A box standing on the ground has y = h / 2. */
  box(x: number, y: number, z: number, w: number, h: number, d: number, style?: Paint, yaw?: number): this;
  /** A box that runs from a to b, w and d across: a strut, a rail, a plank at any angle. `up` says which way its d side faces. */
  beam(a: Vec3, b: Vec3, w: number, d: number, style?: Paint, up?: Vec3): this;
  /** A round bar from a to b: a post, a pipe, a cone, and with `flat` a prism. */
  rod(a: Vec3, b: Vec3, radius: number, style?: Paint, options?: RodOptions): this;
  /** A ball with its middle at (x, y, z) and the half-sizes rx, ry, rz (ry and rz are rx if left out). `sides` is 10 and `rings` 6 if left out; sides from 3 and rings from 2, to 255. */
  sphere(x: number, y: number, z: number, rx: number, ry?: number, rz?: number, style?: Paint, sides?: number, rings?: number): this;
  /** A tube through horizontal cross-sections, from the lowest row up: a vase, a trunk, a body. `sides` from 3 to 255, 2 to 255 rows. Returns the points, row by row. */
  loft(sides: number, rows: readonly Row[], style?: Paint, options?: LoftOptions): LoftPoint[][];

  // Flat pieces. Corners go anticlockwise as seen from the front.

  /** A flat triangle through three points. */
  tri(a: Vec3, b: Vec3, c: Vec3, style?: Paint): this;
  /** A flat sheet through four points, given in order around it. */
  quad(a: Vec3, b: Vec3, c: Vec3, d: Vec3, style?: Paint): this;
  /** A strip along `points`, reaching `reach` to either side: a stripe, a strap, a path. */
  ribbon(points: readonly Vec3[], reach: Vec3, style?: Paint): this;

  // The transform stack. Each push needs its pop: one left open is an error at the end.

  /** Everything written until the matching pop() is moved to (x, y, z) and turned by `yaw` radians about the upright axis. */
  push(x?: number, y?: number, z?: number, yaw?: number): this;
  /** Everything written until the matching pop() is turned by `angle` radians about the axis (ax, ay, az). */
  pushTurn(ax: number, ay: number, az: number, angle: number): this;
  /** Everything written until the matching pop() is scaled. A negative scale mirrors. sy and sz are sx if left out. */
  pushScale(sx: number, sy?: number, sz?: number): this;
  /** Ends the last push that is still open. */
  pop(): this;

  // The two calls everything else is made of, for a shape nothing above makes.

  /** Writes one vertex at (x, y, z) facing (nx, ny, nz), and returns its number, counted from 0. */
  add(x: number, y: number, z: number, nx: number, ny: number, nz: number, style?: Paint): number;
  /** Joins three vertices, named by their numbers, anticlockwise as seen from the front. */
  triangle(a: number, b: number, c: number): void;
}

/** A file the scene file lists under `assets` for the entity. */
export interface Asset {
  /** The file's bytes: the module's own copy. */
  readonly bytes: Uint8Array;
  /** The bytes as UTF-8 text. Throws if they are not. */
  text(): string;
  /** The bytes as JSON. Throws if they are not. */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  json(): any;
}

/** What the scene file says of the entity being built. It is frozen, and so is everything in it. */
export interface Entity {
  /** The entity's `params` as the JSON value the scene file holds, or null if it has none. */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  readonly params: any;
  /** The sides of the entity's box along x, y and z, in metres: its `size` divided by its `scale`. */
  readonly size: Vec3;
  /** The entity's `assets`, in the order the scene file lists them. */
  readonly assets: readonly Asset[];
  /** The next of a row of numbers from 0 up to 1, in place of Math.random(). The row is the same on every machine and in every run, and another for another input. */
  random(): number;
}

/** What a module exports under the name `build`. */
export type Build = (mesh: MeshWriter, entity: Entity) => void;

/**
 * Every kind of failure of a build, as `validate` prints it in brackets.
 *
 * - source-length, source-text, assets-length: the module is too long or not UTF-8 text, or its assets are too large together.
 * - syntax: the module is not JavaScript that can be read.
 * - import: the module imports something.
 * - steps, memory, stack: the build went over a limit of the host's engine.
 * - no-build: the module exports no function `build`.
 * - params: the entity's params are not JSON.
 * - threw: the module's own code threw. The message is the error's.
 * - async: `build` returned a promise, or the module waits at its top level.
 * - rejection: the build left a rejected promise that nothing handles.
 * - vertices, triangles: a drawing call needed more than a mesh may have.
 * - not-finite: a drawing call was given NaN, an infinity or something that is not a number.
 * - index: `mesh.triangle` named a vertex that is not written.
 * - argument: a drawing call was given something it does not take (an unknown style key, a kind that does not exist, too few sides).
 * - unbalanced: a push() without its pop(), or a pop() too many.
 * - output: what the build handed back is not a mesh. The module reached past the writer.
 */
export type FailureKind =
  | 'source-length' | 'source-text' | 'assets-length' | 'syntax' | 'import' | 'steps' | 'memory' | 'stack'
  | 'no-build' | 'params' | 'threw' | 'async' | 'rejection'
  | 'vertices' | 'triangles' | 'not-finite' | 'index' | 'argument' | 'unbalanced' | 'output';
