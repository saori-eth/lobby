// The operations a node table may hold, and the check of a table a stranger sent.
//
// A surface crosses from a block's program as a table of operations (./wire.ts NodeTable). This file
// is the list of every operation there is: for each, how many earlier entries it reads, which plain
// numbers, name and texture or uniform it takes, and what it costs. `checkTable` holds a table
// against the list. It is part of the wall: the gate (./gate.ts) calls it on whatever came up the
// port, before the main thread sees any of it, and the page builds a node only for a table that
// passed (./materials.ts has, for the same names, the function of the page's own three/tsl that
// makes each node). An operation that is not a key of OPS does not exist, so what a table can make
// the GPU do is what this list can do and no more: there is no loop, no call, no branch and no text.
//
// This file imports only ./wire.ts (which imports nothing) and never three, so the gate's worker can
// hold it.
//
// COST. Every entry is computed once for each pixel or vertex, so a table's price is the sum of its
// entries' prices and nothing multiplies it. The numbers below are in units of one arithmetic entry,
// and follow what was measured with apps/web/tests/runtime/nodes.mjs on an RTX 3070 (WebGPU): one unit is
// about 0.1 ms of the first draw (the driver compiling the shader, which stalls every tab's
// graphics while it lasts) and about a microsecond of every picture at 1280 x 720. So: 0 for a value
// that is simply there (a constant, an input, a swizzle), 1 for arithmetic, 2 for a transcendental,
// 6 for a hash, 16 for a texture read (on WebGL 2 a read took 1.2 ms to compile). The noises are functions the driver writes out in full at
// every call: one call of `mx_noise_float` took 30 ms to compile and a quarter of a millisecond a
// picture, which is 256 units both ways; a cell noise costs five times that in every picture. A
// fractal noise is a loop over the noise and costs it for each octave. `bloom` is a chain of passes
// over the whole screen, and costs so much that a table affords two.
//
// DEPTH. three builds a node by calling itself down the chain of what the node reads, so a chain of
// some thousands of entries overflows the stack of the page (measured: a chain of 2,040 `mul`s did;
// three catches it and the material fails). A table nested deeper than `MAX_DEPTH` is refused here,
// with room to spare, so that it is the author who is told and not the page that finds out.
import { ATTRIBUTE_NAME, MAX_ID, MAX_UNIFORM_COUNT, SWIZZLE, type NodeEntry, type NodeTable, type TableUse } from './wire';

/**
 * What one operation takes.
 *
 * - `a`: the least and the most earlier entries it reads.
 * - `v`: it takes exactly `count` plain numbers, each finite and from `low` to `high`. Left out: it takes none.
 * - `s`: it takes a name matching this. Left out: it takes none.
 * - `r`: it takes the id of a live texture or uniform. Left out: it takes none.
 * - `cost`: see COST above. `each`: the cost is multiplied by the entry's first number (a noise's octaves).
 * - `only`: the one use of a table it may appear in. Left out: any.
 */
export interface OpInfo { a: [min: number, max: number]; v?: [count: number, low: number, high: number]; s?: RegExp; r?: 'tex' | 'uni'; cost: number; only?: TableUse; each?: true }

/** The deepest a table may nest: the longest chain of entries each reading the one before. The street's deepest is about 100. */
export const MAX_DEPTH = 512;
/** The most `varying` entries in one table. A GPU carries about sixteen values from vertex to pixel, and three's materials use some. */
export const MAX_VARYINGS = 8;

/** The largest constant a table may hold. Larger overflows what a GPU computes with long before it means anything. */
const BIG = 1e30;

function list(): Record<string, OpInfo> {
  const ops: Record<string, OpInfo> = Object.create(null);
  const set = (names: string, info: OpInfo) => { for (const name of names.split(' ')) ops[name] = info; };

  // Values that are simply there.
  ops.const = { a: [0, 0], v: [1, -BIG, BIG], cost: 0 };
  ops.const2 = { a: [0, 0], v: [2, -BIG, BIG], cost: 0 };
  ops.const3 = { a: [0, 0], v: [3, -BIG, BIG], cost: 0 };
  ops.const4 = { a: [0, 0], v: [4, -BIG, BIG], cost: 0 };
  set('time cameraPosition screenUV positionLocal positionWorld positionView positionViewDirection positionWorldDirection normalLocal normalWorld normalView frontFacing instanceIndex vertexIndex vertexColor', { a: [0, 0], cost: 0 });
  /** `v`: which set of UVs, 0 to 3. */
  ops.uv = { a: [0, 0], v: [1, 0, 3], cost: 0 };
  /** `s`: the attribute's name. `v`: how many numbers it has for each vertex, 1 to 4. */
  ops.attribute = { a: [0, 0], v: [1, 1, 4], s: ATTRIBUTE_NAME, cost: 0 };
  /** A uniform of count 1. */
  ops.uniform = { a: [0, 0], r: 'uni', cost: 0 };
  /** One entry of a uniform array. `v`: which (cut to the array's length by the page). */
  ops.element = { a: [0, 0], v: [1, 0, MAX_UNIFORM_COUNT - 1], r: 'uni', cost: 1 };
  /** One entry of a uniform array, chosen by an earlier entry (made whole and cut to the array's length by the page). */
  ops.elementAt = { a: [1, 1], r: 'uni', cost: 2 };
  ops.swizzle = { a: [1, 1], s: SWIZZLE, cost: 0 };
  set('float int bool', { a: [1, 1], cost: 0 });
  ops.vec2 = { a: [1, 2], cost: 0 };
  ops.vec3 = { a: [1, 3], cost: 0 };
  ops.vec4 = { a: [1, 4], cost: 0 };

  // Arithmetic.
  set('negate abs sign floor ceil round fract oneMinus saturate not', { a: [1, 1], cost: 1 });
  set('add sub mul div min max step dot cross lessThan greaterThan lessThanEqual greaterThanEqual equal and or', { a: [2, 2], cost: 1 });
  set('sqrt inverseSqrt exp exp2 log log2 sin cos tan asin acos length normalize', { a: [1, 1], cost: 2 });
  set('mod pow distance reflect', { a: [2, 2], cost: 2 });
  set('dFdx dFdy fwidth', { a: [1, 1], cost: 2 });
  ops.atan = { a: [1, 2], cost: 2 };
  ops.clamp = { a: [1, 3], cost: 1 };
  set('mix select', { a: [3, 3], cost: 1 });
  set('smoothstep refract', { a: [3, 3], cost: 2 });
  ops.remap = { a: [3, 5], cost: 2 };
  /** Computed for each vertex and blended across the triangle. */
  ops.varying = { a: [1, 1], cost: 1 };
  /** Nothing is drawn where the first holds; elsewhere the value is the second. */
  ops.discard = { a: [1, 2], cost: 1 };

  // Textures. `a`: where it is read (left out: the first UVs), then the mip level.
  ops.texture = { a: [0, 2], r: 'tex', cost: 16 };
  /** A normal from a height: three reads of whatever the height reads, as three does it. */
  ops.bumpMap = { a: [1, 2], cost: 48 };
  ops.normalMap = { a: [1, 2], cost: 16 };

  // Noise by position.
  ops.hash = { a: [1, 1], cost: 6 };
  ops.mx_noise_float = { a: [1, 1], cost: 256 };
  ops.mx_worley_noise_float = { a: [1, 1], cost: 1024 };
  /** `a`: position, lacunarity, diminish. `v`: the octaves, 1 to 8, a loop of that many turns. */
  ops.mx_fractal_noise_float = { a: [3, 3], v: [1, 1, 8], cost: 256, each: true };

  // What the page does.
  /** `v`: the mirror's height in the block's frame, and its resolution (cut to 0..1 by the page). `a`: a vec2 that moves where it is read. */
  ops.mirror = { a: [0, 1], v: [2, -10000, 10000], cost: 16, only: 'surface' };
  ops.sceneColor = { a: [0, 0], cost: 16, only: 'post' };
  /** `v`: strength, radius, threshold (cut to 0..3, 0..1 and 0..100 by the page). */
  ops.bloom = { a: [1, 1], v: [3, 0, 100], cost: 800, only: 'post' };

  for (const name in ops) Object.freeze(ops[name]);
  return Object.freeze(ops);
}

/** Every operation there is, by name. It has no prototype: a name is in it or it is not. */
export const OPS: Readonly<Record<string, OpInfo>> = list();

const KEYS = new Set(['o', 'a', 'v', 's', 'r']);
/** A stranger's text, short and on one line, for a message. */
const quote = (x: unknown): string => typeof x === 'string' ? `\`${x.slice(0, 40).replace(/[^\x20-\x7e]/g, '?')}\`` : `a ${x === null ? 'null' : typeof x}`;

/**
 * Null if the table may be built, else why not, for the author.
 *
 * Takes ANY value. It never throws, never calls itself, and reads at most `limits.nodes` entries and
 * a handful of numbers of each, so what a hostile table costs here is bounded by the limit whatever
 * its size. For every entry: `o` is a key of OPS; `a` has a count the operation takes and names
 * earlier places only (so the table has no cycle); `v` has the count the operation takes and every
 * number is finite and in its range; `s` matches the operation's pattern; `r` is whole, in the range
 * of ids, and `alive`; the entry has no other field; the operation may appear in a table used as
 * `use`. And the costs together are within `limits.nodeCost`, no chain of entries is longer than
 * `MAX_DEPTH`, and there are at most `MAX_VARYINGS` varyings.
 */
export function checkTable(table: unknown, limits: { nodes: number; nodeCost: number }, alive: (kind: 'tex' | 'uni', id: number) => boolean, use: TableUse): string | null {
  try {
    if (!Array.isArray(table)) return 'a node table must be an array';
    const length = table.length;
    if (length === 0) return 'a node table must have at least one entry';
    if (length > limits.nodes) return `a node table has ${length} entries: the most is ${limits.nodes}`;
    let cost = 0, varyings = 0;
    const depth = new Uint16Array(length);
    for (let i = 0; i < length; i++) {
      const e: unknown = table[i];
      if (e === null || typeof e !== 'object' || Array.isArray(e)) return `node ${i} is not an entry`;
      for (const key in e) if (!KEYS.has(key)) return `node ${i} has a field ${quote(key)} that no entry has`;
      const { o, a, v, s, r } = e as Record<string, unknown>;
      if (typeof o !== 'string' || !Object.hasOwn(OPS, o)) return `node ${i} ${quote(o)} is not in the table of operations`;
      const info = OPS[o];
      if (info.only !== undefined && info.only !== use) return `node ${i} \`${o}\` may only be used in a ${info.only} table, and this is a ${use} table`;

      let inputs = 0, deepest = 0;
      if (a !== undefined) {
        if (!Array.isArray(a) || a.length > info.a[1]) return `node ${i} \`${o}\` takes at most ${info.a[1]} inputs`;
        inputs = a.length;
        for (let k = 0; k < inputs; k++) {
          const at: unknown = a[k];
          if (typeof at !== 'number' || !Number.isInteger(at) || at < 0 || at >= i) return `node ${i} \`${o}\` reads a place that is not an earlier entry`;
          if (depth[at] > deepest) deepest = depth[at];
        }
        if (inputs > 0 && (depth[i] = deepest + 1) > MAX_DEPTH) return `a node table is a chain more than ${MAX_DEPTH} entries deep by node ${i} \`${o}\`: compute it in fewer steps`;
      }
      if (inputs < info.a[0]) return `node ${i} \`${o}\` takes at least ${info.a[0]} inputs, got ${inputs}`;

      let first = 1;
      if (info.v === undefined) {
        if (v !== undefined) return `node ${i} \`${o}\` takes no numbers`;
      } else {
        const [count, low, high] = info.v;
        if (!Array.isArray(v) || v.length !== count) return `node ${i} \`${o}\` takes ${count} numbers`;
        for (let k = 0; k < count; k++) {
          const x: unknown = v[k];
          if (typeof x !== 'number' || !(x >= low && x <= high)) return `node ${i} \`${o}\` takes numbers from ${low} to ${high}`;
        }
        first = v[0] as number;
      }

      if (info.s === undefined) {
        if (s !== undefined) return `node ${i} \`${o}\` takes no name`;
      } else if (typeof s !== 'string' || s.length > 32 || !info.s.test(s)) return `node ${i} \`${o}\` has a name it does not take: ${quote(s)}`;

      if (info.r === undefined) {
        if (r !== undefined) return `node ${i} \`${o}\` takes no texture or uniform`;
      } else {
        if (typeof r !== 'number' || !Number.isInteger(r) || r < 1 || r > MAX_ID) return `node ${i} \`${o}\` names no ${info.r === 'tex' ? 'texture' : 'uniform'}`;
        if (alive(info.r, r) !== true) return `node ${i} \`${o}\` reads ${info.r === 'tex' ? 'texture' : 'uniform'} ${r}, which is not there`;
      }

      if (o === 'varying' && ++varyings > MAX_VARYINGS) return `a node table has more than ${MAX_VARYINGS} varyings: put what belongs together into one vec3 or vec4`;
      cost += info.each === true ? info.cost * Math.ceil(first) : info.cost;
      if (cost > limits.nodeCost) return `a node table costs more than ${limits.nodeCost} by node ${i} \`${o}\`: use fewer texture reads and noises`;
    }
    return null;
  } catch {
    return 'a node table could not be read';
  }
}

/** What a checked table costs: the sum `checkTable` holds against `nodeCost`. For the author's tools and the tests. */
export function tableCost(table: NodeTable): number {
  let cost = 0;
  for (const e of table) { const info = OPS[e.o]; cost += info.each === true ? info.cost * Math.ceil(e.v![0]) : info.cost; }
  return cost;
}

/** The tex ids a checked table reads, each once. */
export function tableTextures(table: NodeTable): number[] {
  const ids = new Set<number>();
  for (const e of table as NodeEntry[]) if (OPS[e.o].r === 'tex') ids.add(e.r!);
  return [...ids];
}
