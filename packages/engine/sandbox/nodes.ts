// A node table that passed the gate becomes a node of the page's own three/tsl.
//
// ./ops.ts says which operations a table may hold and checks a stranger's table against that. This
// file has, for the same names, the function of three's TSL that makes each node. Building is a walk
// down the table: each entry reads entries before it, so the nodes it needs are already made. No
// string of the table is ever a property name here but a swizzle, which is checked against the
// wire's pattern again; an operation is looked up in the fixed table below and nowhere else.
//
// THREE THINGS THAT ARE NOT THREE'S DEFAULT, and why:
//
// 1. Deep chains. three writes a node that is read once into the expression that reads it, so a
//    chain of 128 entries becomes one expression nested 128 deep, which no WGSL parser takes (the
//    limit is the parser's own). So an entry whose expression would nest more than `VAR_EVERY`
//    deep is given a variable of its own (three's `.toVar()`), and whatever reads it reads the
//    variable. The shader text is then a list of shallow statements however long the chain:
//    a chain of 2,048 sines draws the right value on WebGPU and on WebGL 2. That settles the
//    shader's text and not three's own walk: three builds a node by calling itself down the chain,
//    and on a page that has drawn nothing yet a chain of 2,040 overflowed its stack (three catches
//    that and the material fails; 1,500 passed). So ./ops.ts refuses a table nested deeper than
//    its MAX_DEPTH, and this file never sees one.
//
// 2. `select` is three's select under its `uniformFlow`, kept in a variable: both values are computed
//    and one is chosen, as the table says. three's default writes an `if` and computes each value
//    inside its branch, where a texture may not be read (WGSL) and where a variable of (1) would be
//    declared too deep for its other readers. The variable is there because three r187 writes a
//    uniformFlow select wrongly when it is left in an expression: read a second time it gives a
//    variable nothing was ever put in, and on WebGL 2 its `a ? b : c` goes into the reader without
//    brackets (both seen with apps/web/tests/runtime/nodes.mjs before the variable was there).
//
// 3. Entries that say the same thing are one node, across all the tables of one material
//    (`Shared`), so a noise read by both the colour and the roughness is computed once, as it is in
//    a material written directly.
//
// What a table cannot be checked for before three builds it: types. `cross` of two floats, a
// swizzle `.w` of a vec2, a `dFdx` in a positionNode are refused by three or by the shader compiler
// when the material is first drawn. That costs the block its own surface (the page draws it plain)
// and nothing else: whoever draws must catch what three reports (see ./mirror.ts and ./scene.ts).
import * as TSL from 'three/tsl';
import type * as THREE from 'three/webgpu';
import { allowed, OPS, TEXTURE_READS } from './ops';
import { rewriteWgsl } from './wgsl';
import { SWIZZLE, type NodeEntry, type NodeTable, type TableUse, type UniType } from './wire';

/** A uniform the page made for a `uni` item: the node a table reads, and how the program's new values get into it. */
export interface UniformHandle { node: THREE.Node; set(values: Float32Array, offset: number): void }

/**
 * A storage buffer the page made for a `buf` item (./compute.ts), as a table sees it: `count` values of
 * `type`. `read` is one element, at an index node already made whole and in range; `write` puts a value
 * into one, converted to the buffer's type, and is for a compute step only. How the values lie on the
 * GPU is the buffer's own business, so a table never sees it.
 */
export interface BufferHandle {
  readonly type: UniType;
  readonly count: number;
  read(index: THREE.Node): THREE.Node;
  write(index: THREE.Node, value: THREE.Node): void;
}

/** What a table may read that is not in it: the block's live textures, uniforms and buffers, and what the scene provides. */
export interface Alive {
  tex(id: number): THREE.Texture | undefined;
  uni(id: number): UniformHandle | undefined;
  buf(id: number): BufferHandle | undefined;
  /** The seconds between the picture of the interior that is being drawn and the one before (./scene.ts). */
  deltaTime(): THREE.Node;
  passTexture(depth: boolean, settings: readonly number[]): THREE.Texture;
  /** The colour of the block's one flat mirror at height y (block frame, facing up), read at its own place on the screen moved by distort (a vec2 node) if given. resolution is 0..1 of the canvas. */
  mirror(y: number, resolution: number, distort: THREE.Node | null): THREE.Node;
  /** The light that comes through a point of a surface from the street outside, that point moved by `moved` (a vec3 node) if given. */
  street(moved: THREE.Node | null): THREE.Node;
  /** In a 'post' table only: the scene's colour before tone mapping, and the glow of a node. */
  sceneColor(): THREE.Node;
  /** How far off along the view, in metres, and where in the block's frame what the scene shows at a pixel is: read at `at` (a vec2 node of the screen), or at the pixel itself. For a surface it is what lies behind it. */
  sceneDepth(at: THREE.Node | null): THREE.Node;
  scenePosition(at: THREE.Node | null): THREE.Node;
  bloom(node: THREE.Node, strength: number, radius: number, threshold: number): THREE.Node;
  /** In an emitter's spawn only (./emitters.ts): the particle it starts and what its emit carried. */
  spawn?: Spawn;
}

/**
 * What a spawn table reads of the particle it starts, as ./emitters.ts makes it. `slot` is what
 * `instanceIndex` stands for there (a uint node); `nth` and `count` are float nodes; `param(j)` is the
 * vec4 j of what the emit carried, and `random(k)` the number of the k-th rand() call, from 0 to 1.
 */
export interface Spawn {
  slot: THREE.Node;
  nth: THREE.Node;
  count: THREE.Node;
  param(j: number): THREE.Node;
  random(k: number): THREE.Node;
}

/** How many values a uniform's node holds: ./materials.ts says so when it makes one, and `element` cuts an index by it. */
export const uniformCounts = new WeakMap<object, number>();

/** The deepest an expression is left to nest before it is given a variable. A WGSL parser gives up at about 128, and one entry can nest a few levels of its own. */
const VAR_EVERY = 16;

// three's TSL is typed for code written by hand; here its functions are called by name from a table.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;
const T = TSL as unknown as Record<string, Any>;
type Make = (a: THREE.Node[], e: NodeEntry, alive: Alive, into: Shared) => THREE.Node;

const clampTo = (x: number, low: number, high: number): number => Math.min(high, Math.max(low, x));
const TYPES = ['float', 'float', 'vec2', 'vec3', 'vec4'];

function makers(): Record<string, Make> {
  const m: Record<string, Make> = Object.create(null);
  // three's own function of the same name, given the nodes in the table's order.
  for (const name of ['float', 'int', 'bool', 'vec2', 'vec3', 'vec4', 'negate', 'abs', 'sign', 'floor', 'ceil', 'round', 'fract', 'oneMinus', 'saturate', 'not',
    'add', 'sub', 'mul', 'div', 'min', 'max', 'step', 'dot', 'cross', 'lessThan', 'greaterThan', 'lessThanEqual', 'greaterThanEqual', 'equal', 'and', 'or',
    'sqrt', 'inverseSqrt', 'exp', 'exp2', 'log', 'log2', 'sin', 'cos', 'tan', 'asin', 'acos', 'length', 'normalize', 'mod', 'pow', 'distance', 'reflect',
    'dFdx', 'dFdy', 'fwidth', 'atan', 'clamp', 'mix', 'smoothstep', 'refract', 'remap', 'varying', 'normalMap', 'hash', 'mx_noise_float',
    'mx_worley_noise_float']) {
    const f = T[name] as (...a: THREE.Node[]) => THREE.Node;
    m[name] = (a) => f(...a);
  }
  // three's own node of the same name.
  for (const name of ['time', 'cameraPosition', 'cameraProjectionMatrix', 'cameraViewMatrix', 'screenUV', 'positionLocal', 'positionWorld', 'positionView', 'positionViewDirection', 'positionWorldDirection',
    'normalLocal', 'normalWorld', 'normalView', 'frontFacing', 'instanceIndex', 'vertexIndex']) m[name] = () => T[name] as THREE.Node;

  // In a spawn, `instanceIndex` is the slot of the particle it starts, and the four operations of a spawn are what its emit carried.
  m.instanceIndex = (_a, _e, alive) => alive.spawn?.slot ?? T.instanceIndex;
  const spawnOf = (alive: Alive): Spawn => {
    if (alive.spawn === undefined) throw new Error('only the spawn of an emitter knows what an emit carried');
    return alive.spawn;
  };
  m.emitParam = (_a, e, alive) => spawnOf(alive).param(Math.floor(e.v![0]));
  m.emitNth = (_a, _e, alive) => spawnOf(alive).nth;
  m.emitCount = (_a, _e, alive) => spawnOf(alive).count;
  m.emitRandom = (_a, e, alive) => spawnOf(alive).random(Math.floor(e.v![0]));

  m.const = (_a, e) => T.float(e.v![0]);
  m.const2 = (_a, e) => T.vec2(e.v![0], e.v![1]);
  m.const3 = (_a, e) => T.vec3(e.v![0], e.v![1], e.v![2]);
  m.const4 = (_a, e) => T.vec4(e.v![0], e.v![1], e.v![2], e.v![3]);
  m.vertexColor = () => T.vertexColor();
  m.uv = (_a, e) => T.uv(Math.floor(e.v![0]));
  m.attribute = (_a, e) => T.attribute(e.s!, TYPES[Math.floor(e.v![0])]);
  m.swizzle = (a, e) => { if (!SWIZZLE.test(e.s!)) throw new Error(`a swizzle is not \`${String(e.s).slice(0, 8)}\``); return (a[0] as Any)[e.s!]; };

  const uniformOf = (e: NodeEntry, alive: Alive, array: boolean): [THREE.Node, number] => {
    const handle = alive.uni(e.r!);
    if (handle === undefined) throw new Error(`uniform ${e.r} is not there`);
    const count = uniformCounts.get(handle.node) ?? 1;
    if (array && count === 1) throw new Error('an element was asked of a uniform that is not an array: use the uniform itself');
    if (!array && count > 1) throw new Error('a uniform array was read as one value: read it with .element(i)');
    return [handle.node, count];
  };
  m.uniform = (_a, e, alive) => uniformOf(e, alive, false)[0];
  m.element = (_a, e, alive) => { const [node, count] = uniformOf(e, alive, true); return (node as Any).element(T.int(clampTo(Math.floor(e.v![0]), 0, count - 1))); };
  m.elementAt = (a, e, alive) => { const [node, count] = uniformOf(e, alive, true); return (node as Any).element(T.int(T.clamp(T.float(a[0]), 0, count - 1))); };

  // The index is made whole and cut to the buffer as `elementAt` does it for a uniform: then no
  // index a table computes reads outside the buffer, in a surface (where instanceIndex is the
  // instance's, which may be more than the buffer holds) and in a compute step alike.
  m.buffer = (a, e, alive) => {
    const buffer = alive.buf(e.r!);
    if (buffer === undefined) throw new Error(`buffer ${e.r} is not there`);
    return buffer.read(T.int(T.clamp(T.float(a[0]), 0, buffer.count - 1)));
  };
  // three's own deltaTime is the time between two of the renderer's calls, of which a picture of the
  // page makes many: the scene keeps the seconds between two pictures of the interior instead.
  m.deltaTime = (_a, _e, alive) => alive.deltaTime();

  m.texture = (a, e, alive) => {
    const map = alive.tex(e.r!);
    if (map === undefined) throw new Error(`texture ${e.r} is not there`);
    return T.texture(map, a[0] ?? null, a[1] ?? null);
  };
  // three's bump reads every texture of the height again a pixel along, so a height that reads no
  // texture (a wave by position, rings by time, a buffer) gives it no bump at all. Such a height is
  // bumped by how it changes from pixel to pixel on the screen, as three's way amounts to, and a height
  // that reads a texture keeps three's way.
  m.bumpMap = (a) => TEXTURED.has(a[0]) ? T.bumpMap(...a) : bumpByDerivatives(a[0], a[1] ?? null);
  m.select = (a) => T.select(a[0], a[1], a[2]).uniformFlow().toVar();
  // three writes a discard as a statement, so the page writes the function that holds it: nothing is drawn where the test holds, and the value is the other input.
  m.discard = (a) => T.Fn(() => { T.Discard(a[0]); return a[1] ?? T.float(1); })();
  m.mx_fractal_noise_float = (a, e) => T.mx_fractal_noise_float(a[0], clampTo(Math.floor(e.v![0]), 1, 8), a[1], a[2]);
  m.passColor = m.passDepth = (_a, e, alive) => T.texture(alive.passTexture(e.o === 'passDepth', e.v!));
  m.mirror = (a, e, alive) => alive.mirror(e.v![0], clampTo(e.v![1], 0, 1), a[0] ?? null);
  m.street = (a, _e, alive) => alive.street(a[0] ?? null);
  m.sceneColor = (_a, _e, alive) => alive.sceneColor();
  m.sceneDepth = (a, _e, alive) => alive.sceneDepth(a[0] ?? null);
  m.scenePosition = (a, _e, alive) => alive.scenePosition(a[0] ?? null);
  m.bloom = (a, e, alive) => alive.bloom(a[0], clampTo(e.v![0], 0, 3), clampTo(e.v![1], 0, 1), clampTo(e.v![2], 0, 100));
  // The text as ./wgsl.ts writes it anew, once for each shader (`into`), with a number of its own there: its called
  // function, and the rest of it with its counter, which three puts at the top of the shader.
  m.wgsl = (a, e, _alive, into) => {
    let call = into.wgsl.get(e.w!);
    if (call === undefined) {
      const written = rewriteWgsl(e.w!, into.wgsl.size);
      call = T.wgslFn(written.main, [T.wgsl(written.rest)]) as (...a: THREE.Node[]) => THREE.Node;
      into.wgsl.set(e.w!, call);
    }
    // Kept in a variable, so that a call that is read twice is made once.
    return (call(...a) as Any).toVar() as THREE.Node;
  };
  return m;
}
/**
 * three's bump for a height that reads no texture: the slope of the height is its change from this
 * pixel to the next on the screen, and the normal is moved by it as three moves it (its
 * `perturbNormalArb`, after Mikkelsen's bump mapping of surfaces without UVs), at the surface's place
 * and normal in the view.
 */
function bumpByDerivatives(height: THREE.Node, scale: THREE.Node | null): THREE.Node {
  const h = T.float(height), s = scale ?? 1, normal = T.normalView;
  const dx = T.dFdx(h).mul(s), dy = T.dFdy(h).mul(s);
  const sx = T.dFdx(T.positionView).normalize(), sy = T.dFdy(T.positionView).normalize();
  const r1 = sy.cross(normal), r2 = normal.cross(sx);
  const det = sx.dot(r1).mul(T.float(T.frontFacing).mul(2).sub(1));
  return det.abs().mul(normal).sub(det.sign().mul(dx.mul(r1).add(dy.mul(r2)))).normalize();
}

/** The nodes made that read a texture (./ops.ts TEXTURE_READS), themselves or through an entry they read. */
const TEXTURED = new WeakSet<object>();

const MAKERS = makers();
/** The names this file can build. apps/web/tests/runtime/nodes.mjs holds it against OPS and against what the kit writes: the three lists must be one. */
export const BUILDABLE: readonly string[] = Object.keys(MAKERS);

/** Entries whose value is not an expression three would nest: they are never given a variable and start a chain anew. */
const PLAIN = new Set(['varying', 'discard', 'sceneColor', 'bloom', 'mirror', 'street', 'select', 'wgsl']);

/** The nodes already made for one material, by what they say, so that its tables share them; and its WGSL texts, each with the function three calls. */
export interface Shared { byKey: Map<string, THREE.Node>; id: Map<THREE.Node, number>; depth: Map<THREE.Node, number>; wgsl: Map<string, (...a: THREE.Node[]) => THREE.Node> }
export function shared(): Shared { return { byKey: new Map(), id: new Map(), depth: new Map(), wgsl: new Map() }; }

/**
 * The node a table's last entry stands for. The table has passed `checkTable`; `use` says where it
 * will be read, as it was checked. Throws an Error whose message is for the author if a texture or a
 * uniform it reads is gone or of the wrong kind. `into` makes several tables share their nodes.
 */
export function buildNode(table: NodeTable, alive: Alive, use: TableUse, into: Shared = shared()): THREE.Node {
  const nodes: THREE.Node[] = [];
  for (let i = 0; i < table.length; i++) {
    const e = table[i];
    if (!Object.hasOwn(MAKERS, e.o) || !Object.hasOwn(OPS, e.o)) throw new Error(`node ${i} \`${String(e.o).slice(0, 40)}\` is not in the table of operations`);
    if (!allowed(OPS[e.o], use)) throw new Error(`node ${i} \`${e.o}\` may not be used in a ${use} table`);
    const a: THREE.Node[] = [];
    let key = e.o, depth = 0;
    for (const at of e.a ?? []) {
      const n = nodes[at];
      if (n === undefined || at >= i) throw new Error(`node ${i} \`${e.o}\` reads a place that is not an earlier entry`);
      a.push(n); key += `,${into.id.get(n)}`; depth = Math.max(depth, into.depth.get(n) ?? 0);
    }
    key += `|${e.v ? e.v.join(',') : ''}|${e.s ?? ''}|${e.r ?? ''}|${e.w ?? ''}`;
    let node = into.byKey.get(key);
    if (node === undefined) {
      try { node = MAKERS[e.o](a, e, alive, into); } catch (err) { throw new Error(`node ${i} \`${e.o}\`: ${err instanceof Error ? err.message : String(err)}`); }
      depth = a.length === 0 || PLAIN.has(e.o) ? 0 : depth + 1;
      if (depth >= VAR_EVERY) { node = (node as Any).toVar() as THREE.Node; depth = 0; }
      if (TEXTURE_READS.has(e.o) || a.some((n) => TEXTURED.has(n))) TEXTURED.add(node);
      into.byKey.set(key, node);
      if (!into.id.has(node)) { into.id.set(node, into.id.size); into.depth.set(node, depth); }
    }
    nodes.push(node);
  }
  const result = nodes[nodes.length - 1];
  if (result === undefined) throw new Error('a node table must have at least one entry');
  return result;
}
