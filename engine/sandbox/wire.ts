// The wire between a block's program and the page that draws it.
//
// A program is a stranger's code. It runs in the worker of a hidden sandboxed frame (./host.ts makes
// it, ./inside holds what runs there) for as long as the visit lasts, with real three.js beside it and
// no renderer. What it builds crosses to the page as the plain data written in this file, and the page
// draws it with its own renderer and the visitor's own camera.
//
//     main thread (the page)        ./program.ts, ./scene.ts, ./mirror.ts
//       |  postMessage to our own worker: shapes are believed (`ToGate`, `FromGate`)
//     gate worker (the page's own)  ./gate.ts        <- every check in this file is made here
//       ||  a MessagePort (`Down`, `Up`)
//     sandbox worker                ./inside/boot.js, in <iframe sandbox="allow-scripts" srcdoc>
//
// This is where the boundary is held. Everything above it in the sandbox (three.js, the code that
// walks the scene, the node builder) shares a realm with the stranger's code and proves nothing. The
// page believes no message that comes up: the gate checks each one against this file, counts what the
// page is asked to hold and draw, and hands the main thread what passed, so that nothing a stranger
// sent is ever read on the main thread before it was checked, and a flood costs only the gate's thread.
//
// The rules, each kept by the gate:
//
// 1. Shape. Every message and item has exactly the fields written here, of the types written here.
//    Anything else ends the sandbox (`protocol`). The code inside that speaks this wire is ours and
//    sends at most a few messages a tick, so a program written against the contract cannot trip it.
// 2. Rate. More than `MAX_MESSAGES_A_SECOND` messages in a second ends the sandbox (`flood`).
// 3. Buffers. Every typed array is one of the kinds named here over a plain ArrayBuffer: not shared,
//    not resizable. A SharedArrayBuffer is never sent either way.
// 4. Account. The gate keeps what is held for the block against `LIMITS`. An item that would pass a
//    limit is dropped and a `report` of kind `limit` goes down. That is not a breach.
// 5. Numbers that steer the page. Every single number that sets something of the page's (a light, a
//    material's numbers, a fog, a world setting, a count, a size) is finite and clamped to the range
//    written here. Bulk arrays (vertices, matrices, texels, uniform values) are not scanned: the worst
//    they do is make the block's own picture wrong for a visitor who chose to step in.
// 6. Text. The only strings taken are names from the fixed sets here, attribute names matching
//    `ATTRIBUTE_NAME`, swizzles matching `SWIZZLE`, and free text (`name`, `log`, `fail`) cut to
//    `MAX_TEXT_CHARS` and only ever shown as text. No string becomes HTML, a URL, code or shader source.
//
// The page makes every GPU object itself from what passed, with three's own constructors and never
// with three's loaders, which fetch whatever URLs their data names.
//
// This file imports nothing, so the gate, the page and the tests read one text.

// ------------------------------------------------------------------------------------------
// Limits
// ------------------------------------------------------------------------------------------

export type LimitName =
  | 'objects' | 'triangles' | 'instances' | 'bytes' | 'textureSide' | 'lights' | 'shadowLights' | 'shadowSide'
  | 'materials' | 'nodes' | 'nodeCost' | 'materialTextures' | 'frameBytes' | 'programBytes' | 'soundSeconds' | 'voices';

/**
 * What the page will hold and draw for one block, on a desktop. The program's own time and memory are
 * not limited. A headset's page will use smaller numbers; none is measured yet.
 *
 * - `objects`: separate drawn things (an instanced mesh is one) and lights together.
 * - `triangles`: triangles drawn for one view: for each object, the triangles in its draw range times
 *   its instances. The page's extra passes (shadows, the mirror) are not counted here: how many of
 *   those there are is bounded by `shadowLights` and by there being one mirror.
 * - `instances`: instances of all instanced meshes together.
 * - `bytes`: attributes, indices, textures (width x height x bytes a texel x 4/3) and sounds held.
 * - `nodes`: entries in one node table. `nodeCost`: the sum of the costs of the entries (see ./ops.ts) of
 *   all the tables of one material together, or of one of the world's tables. Both are measured
 *   (apps/web/tests/runtime/nodes.mjs, an RTX 3070): the dearest material these allow was first drawn in about a
 *   quarter of a second on WebGPU and on WebGL 2. The street's dearest material costs 458, its final
 *   colour 840, its longest table has 215 entries.
 * - `frameBytes`: the bytes of one `state`.
 * - `soundSeconds`: seconds of sound held, all channels of all sounds together.
 */
export const LIMITS: Readonly<Record<LimitName, number>> = {
  objects: 1000,
  triangles: 2_000_000,
  instances: 200_000,
  bytes: 1024 * 1024 * 1024,
  textureSide: 4096,
  lights: 32,
  shadowLights: 2,
  shadowSide: 2048,
  materials: 256,
  nodes: 1024,
  nodeCost: 2048,
  materialTextures: 12,
  frameBytes: 4 * 1024 * 1024,
  programBytes: 16 * 1024 * 1024,
  soundSeconds: 120,
  voices: 8,
};

export const MAX_MESSAGES_A_SECOND = 600;
export const MAX_TEXT_CHARS = 500;
/** Ids are whole numbers from 1 to this that the sandbox chooses, one space for each kind of thing. */
export const MAX_ID = 1 << 24;
export const ATTRIBUTE_NAME = /^[A-Za-z][A-Za-z0-9_]{0,31}$/;
export const SWIZZLE = /^[xyzwrgba]{1,4}$/;
/** The most attributes of one geometry, and the most logs taken in a second. */
export const MAX_ATTRIBUTES = 16;
export const MAX_LOGS_A_SECOND = 20;

/** What the page says of one thing while the program goes on (the contract's ReportKind). */
export type ReportKind = 'limit' | 'material-refused' | 'material-failed' | 'not-mirrored' | 'threw' | 'clamped';

// ------------------------------------------------------------------------------------------
// Down: gate to sandbox
// ------------------------------------------------------------------------------------------

/** The sandbox is not trusted to read these correctly and nothing depends on it doing so. */
export type Down =
  /** Once, first. `files` is every file of the program by its path; their buffers are moved. `size` is the block's box along x, y, z in metres. */
  | { t: 'start'; main: string; files: [path: string, bytes: Uint8Array][]; size: [number, number, number];
      limits: Record<LimitName, number>; backend: 'webgpu' | 'webgl2'; immersive: boolean; seed: Uint8Array }
  | { t: 'enter' }
  | { t: 'leave' }
  /** One for each picture while the visitor is inside. `f` is laid out as `TICK` says. */
  | { t: 'tick'; n: number; f: Float32Array }
  /** What the page refused or could not do, for the author's tools. `about` is the id or slot it is about, or 0. */
  | { t: 'report'; kind: ReportKind; about: number; message: string };

/**
 * The places in a tick's floats, all in the block's frame: metres, +Y up, the origin at the middle of
 * the floor of the block's box, the axes the world's. `TIME` is the moment the picture this tick is
 * for will be shown, in seconds since the program started; `DELTA` is at most 0.1. The head's rotation
 * is a quaternion x, y, z, w. What goes down is the page's choice of what a program may know: never a
 * key, an identity, a name, an address, the page's URL, anything of another block, or the visitor's
 * pose while they are outside the box (ticks stop at the wall).
 */
export const TICK = { TIME: 0, DELTA: 1, FEET: 2, VELOCITY: 5, HEAD: 8, HEAD_ROTATION: 11, GROUNDED: 15, LENGTH: 32 } as const;

// ------------------------------------------------------------------------------------------
// Up: sandbox to gate
// ------------------------------------------------------------------------------------------

export type Up =
  /** Things to make, change or drop. Buffers are moved. */
  | { t: 'make'; items: Item[] }
  /** The answer to tick `n`, or to none (n = 0: after `init`, after `flush`). */
  | { t: 'state'; n: number; s: State }
  /** `init` returned: the scene sent so far is whole. Taken once. */
  | { t: 'built'; ms: number }
  | { t: 'log'; level: 0 | 1 | 2; text: string }
  /** The program failed: `init` threw (no interior), or a later call did (reported, and the calls go on). */
  | { t: 'fail'; kind: string; message: string; file?: string; line?: number; column?: number };

/** A colour as three holds it: red, green, blue in the linear working space. May be above 1. Each is clamped to 0..1000. */
export type Rgb = [number, number, number];

export type Item =
  /**
   * A geometry. `attrs` by name; `position` (n 3) is needed. Every per-vertex attribute has the same
   * count, and so has every per-instance one (`inst`). `index` length is a multiple of 3 (of 2 for
   * `segments`). `range` is the draw range in indices (or in vertices without an index), null for all.
   * `sphere` is the bounding sphere x, y, z, radius; a radius that is not finite or below 0 means
   * "never cull".
   */
  | { k: 'geom'; id: number; attrs: Record<string, Attr>; index: Uint16Array | Uint32Array | null;
      range: [start: number, count: number] | null; sphere: [number, number, number, number] }
  /**
   * A texture: exactly one of `data` and `bitmap`. `data.length` is w x h x channels of `format`
   * (Uint8Array for rgba8 and r8, Uint16Array for rgba16f, Float32Array for rgba32f). A bitmap's own
   * width and height must equal `w` and `h`. `flip`: the rows are bottom to top (three's flipY).
   */
  | { k: 'tex'; id: number; w: number; h: number; format: TexFormat;
      data: Uint8Array | Uint16Array | Float32Array | null; bitmap: ImageBitmap | null;
      wrap: [Wrap, Wrap]; filter: [min: Filter, mag: Filter]; mips: boolean; aniso: number; srgb: boolean; flip: boolean;
      repeat: [number, number]; offset: [number, number] }
  /** A value the program changes from JavaScript and a node table reads. `count` above 1 is an array read by index. `value.length` is count x the type's size. */
  | { k: 'uni'; id: number; type: UniType; count: number; value: Float32Array }
  /**
   * A material. `num`, `colors`, `maps` and `nodes` hold only the keys of `MAT_NUMBERS`, `MAT_COLORS`,
   * `MAT_MAPS` and `MAT_NODES` that this `type` has; a key left out keeps three's default. `flags` is
   * a set of `MAT`. `maps` name live `tex` ids. A material the page refuses or cannot compile is drawn
   * plain magenta and reported.
   */
  | { k: 'mat'; id: number; name: string; type: MatType; num: Record<string, number>; colors: Record<string, Rgb>;
      flags: number; maps: Record<string, number>; nodes: Record<string, NodeTable> }
  /**
   * A drawn thing. `slot` is its place in the matrices of a `state`: whole, below `LIMITS.objects`,
   * held by no other object or light. `geom` is 0 for a sprite. `count` is the instances drawn (kind
   * `inst`: its geometry has a per-instance `instanceMatrix` of n 16 and may have `instanceColor` of
   * n 3), else 1. `flags` is a set of `OBJ`. `order` is three's renderOrder, clamped to +-1000.
   */
  | { k: 'obj'; id: number; name: string; kind: ObjKind; geom: number; mat: number; slot: number; flags: number;
      order: number; count: number }
  /**
   * A light. Its matrix (by `slot`) is where it stands, turned so that its -Z points where it shines:
   * the page puts a directional or spot light's target one metre along -Z. `ground` is a hemisphere's
   * lower colour. `num` is laid out as `LIGHT`, `shadow` as `SHADOW`, or null for no shadow.
   */
  | { k: 'light'; id: number; kind: LightKind; slot: number; color: Rgb; ground: Rgb; num: Float32Array; shadow: Float32Array | null }
  /**
   * The world's settings for a visitor inside. Sent whole each time: what is left out of `num` goes
   * back to the default written at `WORLD_NUMBERS`. `fog` is laid out as `FOG`. `env` is a number the
   * program raises to have the environment photographed again from the objects that carry `OBJ.ENV`
   * (0: no environment). `post` is the final colour as a node table, from `sceneColor`, `bloom` and
   * `screenUV`; null: the scene's colour with the bloom of `num`.
   */
  | { k: 'world'; num: Record<string, number>; tone: Tone; fog: number[] | null; background: Rgb; envBackground: Rgb;
      backgroundNode: NodeTable | null; env: number; post: NodeTable | null }
  /** Sound as samples: one Float32Array a channel (1 or 2), all of one length. `rate` 8,000 to 96,000. */
  | { k: 'sound'; id: number; rate: number; channels: Float32Array[] }
  /** A playing sound, heard while the visitor is inside and stopped when they step out. `gain` 0 to 1, `rate` 0.25 to 4. Dropping it stops it. */
  | { k: 'voice'; id: number; sound: number; loop: boolean; gain: number; rate: number }
  /** Unknown ids are ignored. Dropping a thing something else still uses drops that too. */
  | { k: 'drop'; what: 'geom' | 'tex' | 'uni' | 'mat' | 'obj' | 'light' | 'sound' | 'voice'; ids: number[] };

export interface Attr {
  a: Float32Array | Uint8Array | Int8Array | Uint16Array | Int16Array | Uint32Array;
  /** Numbers for each vertex or instance. `a.length` is a multiple of it. */
  n: 1 | 2 | 3 | 4 | 16;
  /** Whole numbers are read as 0..1 (or -1..1). */
  norm: boolean;
  /** One for each instance, not for each vertex. */
  inst: boolean;
}

export type TexFormat = 'rgba8' | 'r8' | 'rgba16f' | 'rgba32f';
export type Wrap = 'repeat' | 'clamp' | 'mirror';
export type Filter = 'nearest' | 'linear' | 'mip';
export type UniType = 'float' | 'vec2' | 'vec3' | 'vec4';
export type MatType = 'standard' | 'physical' | 'basic' | 'points' | 'sprite' | 'line';
export type ObjKind = 'mesh' | 'inst' | 'points' | 'line' | 'segments' | 'sprite';
export type LightKind = 'ambient' | 'hemisphere' | 'directional' | 'point' | 'spot';
export type Tone = 'none' | 'aces' | 'agx' | 'neutral' | 'reinhard';

export const TEX_CHANNELS: Readonly<Record<TexFormat, number>> = { rgba8: 4, r8: 1, rgba16f: 4, rgba32f: 4 };
export const TEX_TEXEL_BYTES: Readonly<Record<TexFormat, number>> = { rgba8: 4, r8: 1, rgba16f: 8, rgba32f: 16 };
export const UNI_SIZE: Readonly<Record<UniType, number>> = { float: 1, vec2: 2, vec3: 3, vec4: 4 };
export const MAX_UNIFORM_COUNT = 64;
export const MAX_ANISOTROPY = 8;

/** A material's switches. Without `SIDE_BACK` and `SIDE_DOUBLE` it is drawn from the front. */
export const MAT = {
  TRANSPARENT: 1, SIDE_BACK: 2, SIDE_DOUBLE: 4, ADDITIVE: 8, MULTIPLY: 16, NO_DEPTH_WRITE: 32, NO_DEPTH_TEST: 64,
  FLAT: 128, VERTEX_COLORS: 256, NO_FOG: 512, NO_SIZE_ATTENUATION: 1024,
} as const;
export const MAT_ALL_FLAGS = 2047;

/** An object's switches. `ENV`: it is part of the scene the environment is photographed from, and of nothing else. */
export const OBJ = { VISIBLE: 1, CAST_SHADOW: 2, RECEIVE_SHADOW: 4, NEVER_CULL: 8, ENV: 16 } as const;
export const OBJ_ALL_FLAGS = 31;

/** The numbers of a material by type: three's own property names, each with the range it is clamped to. */
const SURFACE: Record<string, [number, number]> = { opacity: [0, 1], alphaTest: [0, 1] };
const PBR: Record<string, [number, number]> = {
  ...SURFACE, roughness: [0, 1], metalness: [0, 1], emissiveIntensity: [0, 100], envMapIntensity: [0, 10],
  normalScale: [-10, 10], aoMapIntensity: [0, 10],
};
export const MAT_NUMBERS: Readonly<Record<MatType, Readonly<Record<string, [low: number, high: number]>>>> = {
  standard: PBR,
  physical: {
    ...PBR, clearcoat: [0, 1], clearcoatRoughness: [0, 1], sheen: [0, 1], sheenRoughness: [0, 1], iridescence: [0, 1],
    transmission: [0, 1], thickness: [0, 100], ior: [1, 2.333],
  },
  basic: SURFACE,
  points: { ...SURFACE, size: [0, 1000] },
  sprite: { ...SURFACE, rotation: [-1000, 1000] },
  line: SURFACE,
};
export const MAT_COLORS: Readonly<Record<MatType, readonly string[]>> = {
  standard: ['color', 'emissive'], physical: ['color', 'emissive', 'sheenColor'], basic: ['color'], points: ['color'],
  sprite: ['color'], line: ['color'],
};
export const MAT_MAPS: Readonly<Record<MatType, readonly string[]>> = {
  standard: ['map', 'normalMap', 'roughnessMap', 'metalnessMap', 'emissiveMap', 'aoMap', 'alphaMap'],
  physical: ['map', 'normalMap', 'roughnessMap', 'metalnessMap', 'emissiveMap', 'aoMap', 'alphaMap'],
  basic: ['map', 'alphaMap'], points: ['map', 'alphaMap'], sprite: ['map', 'alphaMap'], line: [],
};
/** The properties of a material that may be a node table: three's own names. */
export const MAT_NODES: Readonly<Record<MatType, readonly string[]>> = {
  standard: ['colorNode', 'opacityNode', 'roughnessNode', 'metalnessNode', 'emissiveNode', 'normalNode', 'positionNode'],
  physical: ['colorNode', 'opacityNode', 'roughnessNode', 'metalnessNode', 'emissiveNode', 'normalNode', 'positionNode'],
  basic: ['colorNode', 'opacityNode', 'positionNode'],
  points: ['colorNode', 'opacityNode', 'positionNode', 'sizeNode'],
  sprite: ['colorNode', 'opacityNode', 'positionNode', 'scaleNode', 'rotationNode'],
  line: ['colorNode', 'opacityNode', 'positionNode'],
};

/** The places in a light's `num`, each with its range: intensity 0..100,000, distance 0..10,000 (0: no end), decay 0..10, angle 0..PI/2, penumbra 0..1. */
export const LIGHT = { INTENSITY: 0, DISTANCE: 1, DECAY: 2, ANGLE: 3, PENUMBRA: 4, LENGTH: 5 } as const;
/**
 * The places in a light's `shadow`. `SIDE` is the map's side in texels: 256, 512, 1024 or 2048, at
 * most `LIMITS.shadowSide`. `BIAS` and `NORMAL_BIAS` -1..1, `RADIUS` 0..16, `NEAR` above 0, `FAR`
 * above `NEAR` and at most 10,000. `LEFT` to `BOTTOM` are a directional light's bounds, +-10,000.
 */
export const SHADOW = { SIDE: 0, BIAS: 1, NORMAL_BIAS: 2, RADIUS: 3, NEAR: 4, FAR: 5, LEFT: 6, RIGHT: 7, TOP: 8, BOTTOM: 9, LENGTH: 10 } as const;

/** The numbers of a `world` item: the range each is clamped to and its default. `shadows` is 0 or 1. `envBlur` is how much the environment is blurred when photographed. */
export const WORLD_NUMBERS: Readonly<Record<string, [low: number, high: number, standard: number]>> = {
  exposure: [0, 16, 1], environmentIntensity: [0, 10, 1], envBlur: [0, 1, 0.04], shadows: [0, 1, 1],
  bloomStrength: [0, 3, 0], bloomRadius: [0, 1, 0.5], bloomThreshold: [0, 100, 1], vignette: [0, 1, 0], grain: [0, 0.1, 0],
};
/** The places in a `world` item's fog: `KIND` 1 is three's Fog (then `A` near, `B` far), 2 its FogExp2 (then `A` density). */
export const FOG = { KIND: 0, R: 1, G: 2, B: 3, A: 4, B_FAR: 5, LENGTH: 6 } as const;
/** The most objects that carry `OBJ.ENV`. Their materials are `basic`. */
export const MAX_ENV_OBJECTS = 64;

/** What moved since the last state. A state that fails a check is dropped whole and reported. */
export interface State {
  /** The slots of the objects and lights whose matrix changed, and for each its world matrix in the block's frame: 16 floats, column by column as three holds it. */
  slots: Uint32Array; m: Float32Array;
  /** Instance matrices sent again: [slot, first, count] triples, and 16 floats for each instance named. */
  inst: Uint32Array; im: Float32Array;
  /** Visibility that changed: slot, then 0 or 1. */
  vis: Uint32Array;
  /** Uniforms that changed: [id, offset into `uv`] pairs. Each takes as many floats as its item's `value` has. */
  uni: Uint32Array; uv: Float32Array;
  /** Attributes sent again: the geometry, the name, and an array of the type and length of the one it replaces. */
  attrs: { geom: number; name: string; a: Attr['a'] }[];
}

// ------------------------------------------------------------------------------------------
// A node table: a surface, a sky, the final colour
// ------------------------------------------------------------------------------------------

/**
 * A value computed for each pixel or vertex, as a list of operations. An entry's `a` names EARLIER
 * entries only, so a table is a chain with no cycle by its form, and the last entry is the result.
 * There is no loop, no call and no branch in a table (a program's own JavaScript loops unroll before
 * the table is written), and nothing in it is shader source: the page builds a node of its own
 * three/tsl for each entry from the table of ./ops.ts, and three writes the shader. So a table's cost
 * is bounded by its length and its entries' costs, and it runs on WebGPU and WebGL 2 alike.
 *
 * A table is refused whole (`material-refused`) when an entry's `o` is not in the table of ./ops.ts,
 * when its `a`, `v`, `s` or `r` are not what that operation takes, when it is longer than
 * `LIMITS.nodes` or nested deeper than ./ops.ts allows, or when its entries cost more together than
 * `LIMITS.nodeCost`; and so is a material whose tables cost more than that together.
 */
export type NodeTable = NodeEntry[];
export interface NodeEntry {
  /** The operation: a key of OPS in ./ops.ts. */
  o: string;
  /** Inputs: the places of earlier entries. */
  a?: number[];
  /** Plain numbers the operation takes (a constant's value, a noise's octaves, a mirror's height). */
  v?: number[];
  /** A name where the operation takes one: an attribute's name, a swizzle, a type. */
  s?: string;
  /** A `tex` id or a `uni` id. */
  r?: number;
}
/** Where a table is used, which decides what it may hold: `mirror` in surfaces only, `sceneColor` and `bloom` in `post` only. */
export type TableUse = 'surface' | 'background' | 'post';

// ------------------------------------------------------------------------------------------
// Gate and main thread: our own worker, shapes are believed
// ------------------------------------------------------------------------------------------

export type ToGate =
  /** A new sandbox's port. `start` is sent down it at once. */
  | { t: 'open'; host: string; port: MessagePort; start: Extract<Down, { t: 'start' }> }
  | { t: 'enter' | 'leave' | 'close'; host: string }
  /** Once for each animation frame of the page. The gate ticks the entered sandbox with `f`, if its last tick was answered or 100 ms have gone, so a slow program gets the newest pose and never a queue. */
  | { t: 'frame'; n: number; entered: string | null; f: Float32Array }
  | { t: 'report'; host: string; kind: ReportKind; about: number; message: string };

/**
 * What the gate hands the main thread. A batch is posted when something that passed is there to hand
 * over, at most one for each host between two `frame`s (what comes meanwhile is folded in: later
 * values win), and without waiting for the next `frame`, so a state is drawn in the page's next
 * picture. `items` have passed every check and keep the order they were sent in. Buffers are moved.
 */
export type FromGate =
  | { t: 'batch'; host: string; items: Item[]; state: State | null; built: boolean;
      logs: { level: number; text: string }[]; fails: Extract<Up, { t: 'fail' }>[];
      reports: { kind: ReportKind; about: number; message: string }[]; held: Held }
  | { t: 'ended'; host: string; why: 'protocol' | 'flood'; message: string };

/** What the gate counts for one host. */
export interface Held { bytes: number; objects: number; triangles: number; instances: number; materials: number; lights: number }
