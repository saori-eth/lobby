// Every check of the wire (./wire.ts), and the account of what the page holds for each block.
//
// This is the gate's whole work. ./gate.ts is the worker's entry and adds only the node tables' checks
// (./ops.ts); it is split from this file so that the tests can run these checks before ./ops.ts is
// there. Nothing here imports three or touches a document: it runs in a worker of the page's own, and
// a flood from a sandbox costs that worker's thread and nothing else.
//
// What a sandbox sends is read as `unknown`. Structured data has no getters, so reading a field runs
// no stranger's code, but nothing else is taken for granted: every record is a plain one with exactly
// the fields the wire names, every loop over a stranger's value has a bound that is ours, and a table
// of ours is never read by a stranger's key without asking whether the key is the table's own.
//
// What becomes of a message that is not as the wire says, in the wire's own words and three more:
//
// - breach (`protocol`, `flood`): a wrong type, a missing or extra field, a name outside its set, an
//   id or a slot that is no whole number in its space, a buffer that is shared or can be resized, a
//   port. The sandbox's port is closed, nothing more of it is read and the main thread hears `ended`.
// - dropped with a report of kind `limit`: the item would pass one of the page's limits.
// - dropped with a report of kind `not-mirrored`: the item's own numbers do not agree (lengths,
//   counts, a range outside its array, a bitmap whose size lies), or it names a thing that is not
//   there, or a slot something else holds. The wire names no kind for these; this one says what
//   happened.
// - a material whose table is refused, or that names a texture that is not there, is replaced by a
//   plain magenta one of its own type and reported as `material-refused`, so the objects that wear it
//   are still drawn.
// - a steering number outside its range is brought inside and reported as `clamped`. One that is no
//   number at all (NaN) becomes the default: the key is left out where the wire has a default, else 0
//   or the low end.
//
// Choices made here that the wire leaves open, each the stricter reading:
//
// - Every held geometry, texture, uniform and sound also costs `THING_BYTES` of the account, so that
//   a million empty ones are not free. Uniforms count as bytes although the wire's list does not
//   name them.
// - `triangles` counts what an object draws: triangles for meshes, points for points, segments for
//   lines, two for a sprite.
// - A typed array that does not cover its whole buffer is copied to one that does, so the page never
//   holds a large buffer behind a small view; the account counts the view.
// - A make of more than `MAX_ITEMS` items and a drop of more than `MAX_DROP_IDS` ids are floods.
// - A uniform sent again must keep its type and count: materials already read it.
// - Dropping a texture or a uniform that the world's tables read takes those tables out of the world.
//
// Batches. What passed waits in one batch for each host. A batch is posted as soon as there is
// something to hand over, unless one went out since the page's last `frame`; then it waits for the
// next `frame` and whatever comes meanwhile is folded in: an item sent again replaces the one that
// waits, a drop takes the waiting make out, and states are merged so that later values win. Items
// keep the order they were sent in unless a material, object, light or voice replaced one that still
// waited; then the batch is put in the one order that is always right: drops, then textures,
// uniforms, geometries, sounds, materials, objects, lights, voices, the world.

import {
  ATTRIBUTE_NAME, FOG, LIGHT, MAT_ALL_FLAGS, MAT_COLORS, MAT_MAPS, MAT_NODES, MAT_NUMBERS, MAX_ANISOTROPY, MAX_ATTRIBUTES,
  MAX_ENV_OBJECTS, MAX_ID, MAX_LOGS_A_SECOND, MAX_MESSAGES_A_SECOND, MAX_TEXT_CHARS, MAX_UNIFORM_COUNT, OBJ, OBJ_ALL_FLAGS,
  SHADOW, TEX_CHANNELS, TEX_TEXEL_BYTES, UNI_SIZE, WORLD_NUMBERS,
} from './wire';
import type {
  Attr, Down, FromGate, Held, Item, LightKind, LimitName, MatType, NodeTable, ObjKind, ReportKind, Rgb, State, TableUse,
  TexFormat, ToGate, Tone, UniType, Up, Wrap, Filter,
} from './wire';

/** What the gate needs of ./ops.ts. */
export interface Ops {
  OPS: Readonly<Record<string, { r?: 'tex' | 'uni' }>>;
  checkTable(table: unknown, limits: { nodes: number; nodeCost: number }, alive: (kind: 'tex' | 'uni', id: number) => boolean, use: TableUse): string | null;
  tableTextures(table: NodeTable): number[];
  /** What a checked table costs. With it, the tables of one material are held against `nodeCost` together. */
  tableCost?(table: NodeTable): number;
}

/** The worker's own scope, as much of it as the gate uses. */
export interface GateScope {
  postMessage(message: FromGate, transfer: Transferable[]): void;
  onmessage: ((event: MessageEvent) => void) | null;
}

/** What every held geometry, texture, uniform and sound costs of `bytes` beside its own. */
export const THING_BYTES = 1024;
/** The most items of one `make`, and the most ids of one `drop`. */
export const MAX_ITEMS = 16_384;
export const MAX_DROP_IDS = 65_536;
/** The most attributes sent again in one state. */
export const MAX_STATE_ATTRS = 1024;
/** The most reports one message of a sandbox brings about, and the most reports, logs and failures that wait in one batch. */
export const MAX_REPORTS_A_MESSAGE = 32;
export const MAX_WAITING_TEXTS = 256;
/** A tick goes out when none is unanswered, or `TICK_AGAIN_MS` after the last if only one is, or `TICK_LOST_MS` after the last whatever is. */
export const TICK_AGAIN_MS = 100;
export const TICK_LOST_MS = 1000;
/** The range a texture's repeat and offset are clamped to. The wire names none. */
const TEX_PLACE = 10_000;
const SHADOW_SIDES = [256, 512, 1024, 2048];

/** Why a sandbox is ended. */
class Breach extends Error {
  constructor(readonly why: 'protocol' | 'flood', message: string) {
    super(message);
  }
}
const breach = (message: string) => new Breach('protocol', message);

/** Why an item or a state is dropped while the sandbox goes on. */
class Dropped extends Error {
  constructor(readonly kind: ReportKind, readonly about: number, message: string) {
    super(message);
  }
}
const over = (about: number, message: string) => new Dropped('limit', about, message);
const amiss = (about: number, message: string) => new Dropped('not-mirrored', about, message);

// ---- reading a stranger's value ----

const own = (table: object, key: string) => Object.prototype.hasOwnProperty.call(table, key);
const cut = (text: string) => (text.length > MAX_TEXT_CHARS ? text.slice(0, MAX_TEXT_CHARS) : text);

function record(value: unknown, what: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Object.getPrototypeOf(value) !== Object.prototype) throw breach(`${what} is not a record`);
  return value as Record<string, unknown>;
}

/** A record with exactly the fields `need`, and perhaps those of `may`. */
function fields(value: unknown, what: string, need: readonly string[], may: readonly string[] = []): Record<string, unknown> {
  const found = record(value, what);
  let seen = 0;
  for (const key in found) {
    if ((seen += 1) > need.length + may.length) break;
    if (!need.includes(key) && !may.includes(key)) throw breach(`${what} has a field the wire does not name`);
  }
  if (seen > need.length + may.length) throw breach(`${what} has more fields than the wire names`);
  for (const key of need) if (!own(found, key)) throw breach(`${what} has no ${key}`);
  return found;
}

/** The entries of a record whose keys are all of one of our tables. */
function keyed(value: unknown, what: string, allowed: (key: string) => boolean, most: number): [string, unknown][] {
  const found = record(value, what);
  const entries: [string, unknown][] = [];
  for (const key in found) {
    if (entries.length >= most || !allowed(key)) throw breach(`${what} has a key the wire does not name`);
    entries.push([key, found[key]]);
  }
  return entries;
}

function number(value: unknown, what: string): number {
  if (typeof value !== 'number') throw breach(`${what} is not a number`);
  return value;
}

function whole(value: unknown, what: string, low: number, high: number): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < low || value > high) throw breach(`${what} is not a whole number from ${low} to ${high}`);
  return value;
}

function boolean(value: unknown, what: string): boolean {
  if (typeof value !== 'boolean') throw breach(`${what} is not true or false`);
  return value;
}

function text(value: unknown, what: string): string {
  if (typeof value !== 'string') throw breach(`${what} is not text`);
  return cut(value);
}

function oneOf<T extends string>(value: unknown, what: string, names: readonly T[]): T {
  if (typeof value !== 'string' || !names.includes(value as T)) throw breach(`${what} is not one of ${names.join(', ')}`);
  return value as T;
}

/** A plain array of exactly `length` values. */
function tuple(value: unknown, what: string, length: number): unknown[] {
  if (!Array.isArray(value) || value.length !== length) throw breach(`${what} is not ${length} values`);
  return value;
}

type TypedArray = Attr['a'];
type TypedKind = { new (length: number): TypedArray; readonly BYTES_PER_ELEMENT: number };
const ATTR_KINDS: readonly TypedKind[] = [Float32Array, Uint8Array, Int8Array, Uint16Array, Int16Array, Uint32Array];

/** A typed array of one of `kinds` over a plain buffer: not shared, not resizable (rule 3). */
function typed<T extends TypedArray>(value: unknown, what: string, kinds: readonly TypedKind[]): T {
  if (!kinds.some((kind) => value instanceof kind)) throw breach(`${what} is not a typed array of a kind the wire names`);
  const buffer: unknown = (value as TypedArray).buffer;
  // A SharedArrayBuffer is no ArrayBuffer. An engine that does not know `resizable` has none that is.
  if (!(buffer instanceof ArrayBuffer) || (buffer as { resizable?: boolean }).resizable === true) throw breach(`${what} lies over a buffer that is shared or can be resized`);
  return value as T;
}

/** The array over a buffer of exactly its own length, so that nothing larger is held behind it. */
function tight<T extends TypedArray>(array: T): T {
  return array.byteOffset === 0 && array.byteLength === array.buffer.byteLength ? array : (array.slice() as T);
}

const isBitmap = (value: unknown): value is ImageBitmap => typeof ImageBitmap !== 'undefined' && value instanceof ImageBitmap;

// ---- what the gate keeps for one host ----

interface AttrInfo { kind: unknown; length: number; n: number; inst: boolean }
interface GeomInfo {
  bytes: number;
  attrs: Map<string, AttrInfo>;
  /** How many instances its per-instance attributes hold, 0 if it has none, and whether `instanceMatrix` is among them as 16 floats. */
  instances: number;
  matrices: boolean;
  /** What is drawn of it: indices, or vertices without an index, within its range. */
  drawn: number;
}
interface MatInfo { type: MatType; texs: number[]; unis: number[] }
interface ObjInfo { slot: number; geom: number; mat: number; kind: ObjKind; count: number; triangles: number; env: boolean }
interface UniInfo { type: UniType; count: number; floats: number }

type Dropable = Extract<Item, { k: 'drop' }>['what'];
type World = Extract<Item, { k: 'world' }>;
type Fail = Extract<Up, { t: 'fail' }>;

interface Host {
  name: string;
  port: MessagePort;
  limits: Record<LimitName, number>;
  ended: boolean;
  /** When the last messages came, as a ring: the oldest of the last `MAX_MESSAGES_A_SECOND` is at `at`. */
  stamps: Float64Array;
  at: number;

  geoms: Map<number, GeomInfo>;
  texs: Map<number, number>;
  unis: Map<number, UniInfo>;
  mats: Map<number, MatInfo>;
  objs: Map<number, ObjInfo>;
  lights: Map<number, { slot: number; shadow: boolean }>;
  sounds: Map<number, { bytes: number; seconds: number }>;
  voices: Map<number, number>;
  /** Who holds each slot. */
  slots: Map<number, { light: boolean; id: number }>;
  held: Held;
  seconds: number;
  shadows: number;
  envs: number;
  /** The world as it was last handed on, and the textures and uniforms its tables read. */
  world: World | null;
  worldTexs: number[];
  worldUnis: number[];

  // What waits for the next batch.
  items: (Item | null)[];
  /** Where each waiting make is in `items`, by kind and id. */
  waiting: Map<string, number>;
  reorder: boolean;
  states: State[];
  stateBytes: number;
  /** Something was made or dropped since a waiting state was checked, so it is checked again when it is handed on. */
  stale: boolean;
  built: boolean;
  builtTaken: boolean;
  logs: { level: number; text: string }[];
  fails: Fail[];
  reports: { kind: ReportKind; about: number; message: string }[];
  dirty: boolean;
  /** A batch went out since the page's last `frame`. */
  sent: boolean;

  /** Reports brought about by the message that is being read. */
  told: number;
  untold: number;
  /** The second the logs are counted in, how many came in it, and how many were dropped. */
  logSecond: number;
  logCount: number;
  logsDropped: number;

  inside: boolean;
  /** The ticks sent and not answered, oldest first, and when the last went out. */
  ticks: number[];
  tickAt: number;
}

const RANK: Record<Item['k'], number> = { drop: 0, tex: 1, uni: 2, geom: 3, sound: 4, mat: 5, obj: 6, light: 7, voice: 8, world: 9 };
const DROP_ORDER: Dropable[] = ['voice', 'obj', 'light', 'mat', 'sound', 'geom', 'tex', 'uni'];
const MAT_TYPES: readonly MatType[] = ['standard', 'physical', 'basic', 'points', 'sprite', 'line'];
const OBJ_KINDS: readonly ObjKind[] = ['mesh', 'inst', 'points', 'line', 'segments', 'sprite'];
const LIGHT_KINDS: readonly LightKind[] = ['ambient', 'hemisphere', 'directional', 'point', 'spot'];
const TONES: readonly Tone[] = ['none', 'aces', 'agx', 'neutral', 'reinhard'];
const FORMATS: readonly TexFormat[] = ['rgba8', 'r8', 'rgba16f', 'rgba32f'];
const WRAPS: readonly Wrap[] = ['repeat', 'clamp', 'mirror'];
const FILTERS: readonly Filter[] = ['nearest', 'linear', 'mip'];
const UNI_TYPES: readonly UniType[] = ['float', 'vec2', 'vec3', 'vec4'];
const DROPABLE: readonly Dropable[] = ['geom', 'tex', 'uni', 'mat', 'obj', 'light', 'sound', 'voice'];
/** Which materials each kind of object may wear. */
const WEARS: Record<ObjKind, readonly MatType[]> = {
  mesh: ['standard', 'physical', 'basic'], inst: ['standard', 'physical', 'basic'], points: ['points'], line: ['line'],
  segments: ['line'], sprite: ['sprite'],
};

/** What an object of this kind draws of `drawn` indices or vertices, `count` times. */
function trianglesOf(kind: ObjKind, drawn: number, count: number): number {
  if (kind === 'mesh') return Math.floor(drawn / 3);
  if (kind === 'inst') return Math.floor(drawn / 3) * count;
  if (kind === 'points') return drawn;
  if (kind === 'line') return Math.max(0, drawn - 1);
  if (kind === 'segments') return Math.floor(drawn / 2);
  return 2;
}

/**
 * Runs the gate in a worker's scope: hears `ToGate` there, and `Up` on the port of every sandbox it is
 * handed. `now` is the clock, in milliseconds.
 */
export function runGate(scope: GateScope, ops: Ops, now: () => number = () => performance.now()): void {
  const hosts = new Map<string, Host>();

  // ---- reports ----

  /** Says of one thing what became of it: down to the sandbox for its author, and up in the batch. */
  function report(h: Host, kind: ReportKind, about: number, message: string): void {
    if ((h.told += 1) > MAX_REPORTS_A_MESSAGE) {
      h.untold += 1;
      return;
    }
    const said = { kind, about, message: cut(message) };
    if (h.reports.length < MAX_WAITING_TEXTS) h.reports.push(said);
    h.dirty = true;
    down(h, { t: 'report', ...said });
  }

  function down(h: Host, message: Down, transfer: Transferable[] = []): void {
    if (!h.ended) h.port.postMessage(message, transfer);
  }

  /** A steering number inside its range. One outside is brought in and reported; NaN becomes `otherwise`. */
  function clamp(h: Host, value: unknown, low: number, high: number, otherwise: number, about: number, what: string): number {
    const n = number(value, what);
    if (n >= low && n <= high) return n;
    report(h, 'clamped', about, `${what} was ${n} and is held to ${low}..${high}`);
    return n !== n ? otherwise : n < low ? low : high;
  }

  function rgb(h: Host, value: unknown, about: number, what: string): Rgb {
    const [r, g, b] = tuple(value, what, 3);
    return [clamp(h, r, 0, 1000, 0, about, what), clamp(h, g, 0, 1000, 0, about, what), clamp(h, b, 0, 1000, 0, about, what)];
  }

  const id = (value: unknown, what: string) => whole(value, what, 1, MAX_ID);

  // ---- what waits ----

  function closeBitmap(item: Item | null | undefined): void {
    if (item && item.k === 'tex' && item.bitmap) item.bitmap.close();
  }

  /** Puts a make into the waiting batch. One of the same kind and id that still waits is replaced. */
  function push(h: Host, item: Exclude<Item, { k: 'drop' }>): void {
    const key = item.k === 'world' ? 'world' : `${item.k}:${item.id}`;
    const at = h.waiting.get(key);
    h.dirty = true;
    if (h.states.length > 0) h.stale = true;
    if (at !== undefined) {
      closeBitmap(h.items[at]);
      // A thing that needs no other keeps its place, so what needs it still comes after it.
      if (item.k === 'tex' || item.k === 'uni' || item.k === 'geom' || item.k === 'sound') {
        h.items[at] = item;
        return;
      }
      h.items[at] = null;
      h.reorder = true;
    }
    h.waiting.set(key, h.items.length);
    h.items.push(item);
  }

  /** Takes a waiting make out, since the thing was dropped. */
  function unpush(h: Host, what: Dropable, thing: number): void {
    const key = `${what}:${thing}`;
    const at = h.waiting.get(key);
    if (at === undefined) return;
    closeBitmap(h.items[at]);
    h.items[at] = null;
    h.waiting.delete(key);
  }

  /** The waiting items in the order that is always right: every drop, then the makes by what they need. */
  function ordered(h: Host): Item[] {
    const dropped = new Map<Dropable, Set<number>>();
    const makes: Item[] = [];
    for (const item of h.items) {
      if (!item) continue;
      if (item.k !== 'drop') {
        makes.push(item);
        continue;
      }
      let ids = dropped.get(item.what);
      if (!ids) dropped.set(item.what, (ids = new Set()));
      for (const one of item.ids) ids.add(one);
    }
    const out: Item[] = [];
    for (const what of DROP_ORDER) {
      const ids = dropped.get(what);
      if (ids) out.push({ k: 'drop', what, ids: [...ids] });
    }
    makes.sort((a, b) => RANK[a.k] - RANK[b.k]);
    for (const item of makes) out.push(item);
    return out;
  }

  /** Keeps the waiting list from growing without end while the page takes no batch (a hidden tab draws no frames). */
  function compact(h: Host): void {
    if (h.items.length < 4096) return;
    const alive = h.geoms.size + h.texs.size + h.unis.size + h.mats.size + h.objs.size + h.lights.size + h.sounds.size + h.voices.size;
    if (h.items.length < 4 * (alive + 64)) return;
    h.items = ordered(h);
    h.reorder = false;
    h.waiting.clear();
    h.items.forEach((item, at) => {
      if (item && item.k !== 'drop') h.waiting.set(item.k === 'world' ? 'world' : `${item.k}:${item.id}`, at);
    });
  }

  // ---- dropping ----

  /** Drops one thing and everything that uses it. What was dropped is written into `out`, users before what they used. */
  function drop(h: Host, what: Dropable, thing: number, out: Map<Dropable, number[]>): void {
    const note = () => {
      let ids = out.get(what);
      if (!ids) out.set(what, (ids = []));
      ids.push(thing);
      unpush(h, what, thing);
    };
    if (what === 'obj') {
      const obj = h.objs.get(thing);
      if (!obj) return;
      h.objs.delete(thing);
      h.slots.delete(obj.slot);
      h.held.objects -= 1;
      h.held.triangles -= obj.triangles;
      if (obj.kind === 'inst') h.held.instances -= obj.count;
      if (obj.env) h.envs -= 1;
      return note();
    }
    if (what === 'light') {
      const light = h.lights.get(thing);
      if (!light) return;
      h.lights.delete(thing);
      h.slots.delete(light.slot);
      h.held.lights -= 1;
      if (light.shadow) h.shadows -= 1;
      return note();
    }
    if (what === 'voice') {
      if (!h.voices.delete(thing)) return;
      return note();
    }
    if (what === 'sound') {
      const sound = h.sounds.get(thing);
      if (!sound) return;
      for (const [voice, of] of h.voices) if (of === thing) drop(h, 'voice', voice, out);
      h.sounds.delete(thing);
      h.held.bytes -= sound.bytes;
      h.seconds -= sound.seconds;
      return note();
    }
    if (what === 'mat') {
      if (!h.mats.has(thing)) return;
      for (const [obj, info] of h.objs) if (info.mat === thing) drop(h, 'obj', obj, out);
      h.mats.delete(thing);
      h.held.materials -= 1;
      return note();
    }
    if (what === 'geom') {
      const geom = h.geoms.get(thing);
      if (!geom) return;
      for (const [obj, info] of h.objs) if (info.geom === thing) drop(h, 'obj', obj, out);
      h.geoms.delete(thing);
      h.held.bytes -= geom.bytes;
      return note();
    }
    // A texture or a uniform: the materials that read it go, and the world's tables that do.
    const tex = what === 'tex';
    if (tex ? !h.texs.has(thing) : !h.unis.has(thing)) return;
    for (const [mat, info] of h.mats) if ((tex ? info.texs : info.unis).includes(thing)) drop(h, 'mat', mat, out);
    if (h.world && (tex ? h.worldTexs : h.worldUnis).includes(thing)) {
      h.world = { ...h.world, backgroundNode: null, post: null };
      h.worldTexs = [];
      h.worldUnis = [];
      push(h, h.world);
      report(h, 'material-refused', 0, `the world's sky and final colour read ${what} ${thing}, which was dropped, and are gone with it`);
    }
    if (tex) {
      h.held.bytes -= h.texs.get(thing) ?? 0;
      h.texs.delete(thing);
    } else {
      h.held.bytes -= THING_BYTES + (h.unis.get(thing)?.floats ?? 0) * 4;
      h.unis.delete(thing);
    }
    note();
  }

  function takeDrop(h: Host, raw: Record<string, unknown>): void {
    const what = oneOf(raw.what, 'what a drop names', DROPABLE);
    if (!Array.isArray(raw.ids)) throw breach('a drop holds no ids');
    if (raw.ids.length > MAX_DROP_IDS) throw new Breach('flood', `a drop of ${raw.ids.length} ids, more than ${MAX_DROP_IDS}`);
    const out = new Map<Dropable, number[]>();
    for (let at = 0; at < raw.ids.length; at += 1) drop(h, what, id(raw.ids[at], 'a dropped id'), out);
    for (const kind of DROP_ORDER) {
      const ids = out.get(kind);
      if (!ids) continue;
      h.items.push({ k: 'drop', what: kind, ids });
      h.dirty = true;
      if (h.states.length > 0) h.stale = true;
    }
  }

  // ---- the items ----

  function takeGeom(h: Host, raw: Record<string, unknown>): void {
    const thing = id(raw.id, 'a geometry\'s id');
    const attrs: Record<string, Attr> = {};
    const info: GeomInfo = { bytes: THING_BYTES, attrs: new Map(), instances: 0, matrices: false, drawn: 0 };
    let fault: string | null = null;
    let vertices = -1;
    let instances = -1;
    const given = record(raw.attrs, 'a geometry\'s attributes');
    for (const name in given) {
      if (info.attrs.size >= MAX_ATTRIBUTES) throw breach(`a geometry has more than ${MAX_ATTRIBUTES} attributes`);
      if (!ATTRIBUTE_NAME.test(name)) throw breach('an attribute\'s name is not a name');
      const attr = fields(given[name], 'an attribute', ['a', 'n', 'norm', 'inst']);
      const a = typed<TypedArray>(attr.a, 'an attribute', ATTR_KINDS);
      const n = attr.n;
      if (n !== 1 && n !== 2 && n !== 3 && n !== 4 && n !== 16) throw breach('an attribute\'s n is not 1, 2, 3, 4 or 16');
      const norm = boolean(attr.norm, 'an attribute\'s norm');
      const inst = boolean(attr.inst, 'an attribute\'s inst');
      if (a.length % n !== 0) fault ??= `attribute ${name} has ${a.length} numbers, which is no multiple of ${n}`;
      const count = Math.floor(a.length / n);
      if (inst) {
        if (instances >= 0 && instances !== count) fault ??= `attribute ${name} holds ${count} instances and another holds ${instances}`;
        instances = count;
        if (name === 'instanceMatrix' && n === 16 && a instanceof Float32Array) info.matrices = true;
      } else {
        if (vertices >= 0 && vertices !== count) fault ??= `attribute ${name} holds ${count} vertices and another holds ${vertices}`;
        vertices = count;
      }
      info.bytes += a.byteLength;
      info.attrs.set(name, { kind: a.constructor, length: a.length, n, inst });
      attrs[name] = { a, n, norm, inst };
    }
    const index = raw.index === null ? null : typed<Uint16Array | Uint32Array>(raw.index, 'a geometry\'s index', [Uint16Array, Uint32Array]);
    if (index) info.bytes += index.byteLength;
    const range = raw.range === null ? null : (tuple(raw.range, 'a geometry\'s range', 2).map((value) => number(value, 'a geometry\'s range')) as [number, number]);
    const sphere = tuple(raw.sphere, 'a geometry\'s sphere', 4).map((value) => number(value, 'a geometry\'s sphere'));

    const position = info.attrs.get('position');
    if (!position || position.n !== 3 || position.inst) fault ??= 'it has no position of three numbers a vertex';
    const all = index ? index.length : Math.max(0, vertices);
    if (range && !(Number.isInteger(range[0]) && Number.isInteger(range[1]) && range[0] >= 0 && range[1] >= 0 && range[0] + range[1] <= all)) {
      fault ??= `its range ${range[0]}, ${range[1]} is not inside its ${all} ${index ? 'indices' : 'vertices'}`;
    }
    if (fault) throw amiss(thing, `geometry ${thing}: ${fault}`);
    info.drawn = range ? range[1] : all;
    info.instances = Math.max(0, instances);

    const old = h.geoms.get(thing);
    const bytes = h.held.bytes - (old ? old.bytes : 0) + info.bytes;
    if (bytes > h.limits.bytes) throw over(thing, `geometry ${thing} of ${info.bytes} bytes would make ${bytes} bytes held, over the limit of ${h.limits.bytes}`);
    // The objects that already wear the one it replaces must still be right with it, and within the triangles.
    let triangles = h.held.triangles;
    const users: [ObjInfo, number][] = [];
    if (old) {
      for (const obj of h.objs.values()) {
        if (obj.geom !== thing) continue;
        if (obj.kind === 'inst' && (!info.matrices || obj.count > info.instances)) throw amiss(thing, `geometry ${thing} was sent again with fewer instances than an object draws of it`);
        const drawn = trianglesOf(obj.kind, info.drawn, obj.count);
        triangles += drawn - obj.triangles;
        users.push([obj, drawn]);
      }
      if (triangles > h.limits.triangles) throw over(thing, `geometry ${thing} sent again would make ${triangles} triangles drawn, over the limit of ${h.limits.triangles}`);
    }
    for (const [obj, drawn] of users) obj.triangles = drawn;
    h.held.triangles = triangles;
    h.held.bytes = bytes;
    h.geoms.set(thing, info);
    for (const name in attrs) attrs[name].a = tight(attrs[name].a);
    const finite = sphere.every(Number.isFinite) && sphere[3] >= 0;
    push(h, {
      k: 'geom', id: thing, attrs, index: index && tight(index), range,
      sphere: finite ? (sphere as [number, number, number, number]) : [0, 0, 0, -1],
    });
  }

  function takeTex(h: Host, raw: Record<string, unknown>): void {
    const bitmap = raw.bitmap === null ? null : isBitmap(raw.bitmap) ? raw.bitmap : undefined;
    try {
      if (bitmap === undefined) throw breach('a texture\'s bitmap is no bitmap');
      const thing = id(raw.id, 'a texture\'s id');
      const w = whole(raw.w, 'a texture\'s width', 1, 2 ** 31);
      const height = whole(raw.h, 'a texture\'s height', 1, 2 ** 31);
      const format = oneOf(raw.format, 'a texture\'s format', FORMATS);
      const data = raw.data === null ? null : typed<Uint8Array | Uint16Array | Float32Array>(raw.data, 'a texture\'s data', [Uint8Array, Uint16Array, Float32Array]);
      const wrap = tuple(raw.wrap, 'a texture\'s wrap', 2).map((value) => oneOf(value, 'a texture\'s wrap', WRAPS)) as [Wrap, Wrap];
      const filter = tuple(raw.filter, 'a texture\'s filter', 2).map((value) => oneOf(value, 'a texture\'s filter', FILTERS)) as [Filter, Filter];
      const mips = boolean(raw.mips, 'a texture\'s mips');
      const srgb = boolean(raw.srgb, 'a texture\'s srgb');
      const flip = boolean(raw.flip, 'a texture\'s flip');
      const aniso = Math.round(clamp(h, raw.aniso, 1, MAX_ANISOTROPY, 1, thing, `texture ${thing}'s anisotropy`));
      const place = (value: unknown, what: string) =>
        tuple(value, what, 2).map((one) => clamp(h, one, -TEX_PLACE, TEX_PLACE, 0, thing, `texture ${thing}'s ${what}`)) as [number, number];
      const repeat = place(raw.repeat, 'repeat');
      const offset = place(raw.offset, 'offset');

      if (w > h.limits.textureSide || height > h.limits.textureSide) throw over(thing, `texture ${thing} is ${w} x ${height}, over the limit of ${h.limits.textureSide} a side`);
      if ((data === null) === (bitmap === null)) throw amiss(thing, `texture ${thing} needs exactly one of data and bitmap`);
      if (bitmap) {
        // The bitmap's own size is what the GPU would be asked for, whatever the item says.
        if (bitmap.width !== w || bitmap.height !== height) throw amiss(thing, `texture ${thing} says ${w} x ${height} and its bitmap is ${bitmap.width} x ${bitmap.height}`);
        if (format !== 'rgba8') throw amiss(thing, `texture ${thing}: a bitmap is rgba8`);
      } else if (data) {
        const kind = format === 'rgba16f' ? Uint16Array : format === 'rgba32f' ? Float32Array : Uint8Array;
        if (!(data instanceof kind) || data.length !== w * height * TEX_CHANNELS[format]) {
          throw amiss(thing, `texture ${thing}: ${w} x ${height} of ${format} is ${w * height * TEX_CHANNELS[format]} numbers of its kind, and ${data.length} came`);
        }
      }
      const cost = THING_BYTES + Math.ceil((w * height * TEX_TEXEL_BYTES[format] * 4) / 3);
      const bytes = h.held.bytes - (h.texs.get(thing) ?? 0) + cost;
      if (bytes > h.limits.bytes) throw over(thing, `texture ${thing} of ${cost} bytes would make ${bytes} bytes held, over the limit of ${h.limits.bytes}`);
      h.held.bytes = bytes;
      h.texs.set(thing, cost);
      push(h, { k: 'tex', id: thing, w, h: height, format, data: data && tight(data), bitmap, wrap, filter, mips, aniso, srgb, flip, repeat, offset });
    } catch (error) {
      if (bitmap) bitmap.close();
      throw error;
    }
  }

  function takeUni(h: Host, raw: Record<string, unknown>): void {
    const thing = id(raw.id, 'a uniform\'s id');
    const type = oneOf(raw.type, 'a uniform\'s type', UNI_TYPES);
    const count = whole(raw.count, 'a uniform\'s count', 1, 2 ** 31);
    const value = typed<Float32Array>(raw.value, 'a uniform\'s value', [Float32Array]);
    if (count > MAX_UNIFORM_COUNT) throw over(thing, `uniform ${thing} is an array of ${count}, over the ${MAX_UNIFORM_COUNT} an array may hold`);
    const floats = count * UNI_SIZE[type];
    if (value.length !== floats) throw amiss(thing, `uniform ${thing}: ${count} of ${type} is ${floats} numbers, and ${value.length} came`);
    const old = h.unis.get(thing);
    if (old && (old.type !== type || old.count !== count)) throw amiss(thing, `uniform ${thing} was sent again as another type or count: drop it first`);
    if (!old) {
      const bytes = h.held.bytes + THING_BYTES + floats * 4;
      if (bytes > h.limits.bytes) throw over(thing, `uniform ${thing} would make ${bytes} bytes held, over the limit of ${h.limits.bytes}`);
      h.held.bytes = bytes;
    }
    h.unis.set(thing, { type, count, floats });
    push(h, { k: 'uni', id: thing, type, count, value: tight(value) });
  }

  /** Checks a node table. Why it is refused, or the textures and uniforms it reads. */
  function table(h: Host, value: unknown, use: TableUse): string | { table: NodeTable; texs: number[]; unis: number[] } {
    const why = ops.checkTable(value, { nodes: h.limits.nodes, nodeCost: h.limits.nodeCost }, (kind, thing) => (kind === 'tex' ? h.texs.has(thing) : h.unis.has(thing)), use);
    if (why !== null) return cut(String(why));
    const checked = value as NodeTable;
    const unis: number[] = [];
    for (let at = 0; at < checked.length && at < h.limits.nodes; at += 1) {
      const entry = checked[at];
      if (typeof entry.r === 'number' && own(ops.OPS, entry.o) && ops.OPS[entry.o].r === 'uni' && !unis.includes(entry.r)) unis.push(entry.r);
    }
    return { table: checked, texs: ops.tableTextures(checked), unis };
  }

  function takeMat(h: Host, raw: Record<string, unknown>): void {
    const thing = id(raw.id, 'a material\'s id');
    const name = text(raw.name, 'a material\'s name');
    const type = oneOf(raw.type, 'a material\'s type', MAT_TYPES);
    const flags = whole(raw.flags, 'a material\'s flags', 0, MAT_ALL_FLAGS);
    const ranges = MAT_NUMBERS[type];
    const num: Record<string, number> = {};
    for (const [key, value] of keyed(raw.num, 'a material\'s numbers', (key) => own(ranges, key), 64)) {
      // A number that is none is left out, which keeps three's own.
      if (value !== value) report(h, 'clamped', thing, `material ${thing}'s ${key} was no number and is left as it is by default`);
      else num[key] = clamp(h, value, ranges[key][0], ranges[key][1], 0, thing, `material ${thing}'s ${key}`);
    }
    const colors: Record<string, Rgb> = {};
    for (const [key, value] of keyed(raw.colors, 'a material\'s colours', (key) => MAT_COLORS[type].includes(key), 8)) colors[key] = rgb(h, value, thing, `material ${thing}'s ${key}`);
    const maps: Record<string, number> = {};
    const texs: number[] = [];
    const unis: number[] = [];
    let refused: string | null = null;
    for (const [key, value] of keyed(raw.maps, 'a material\'s maps', (key) => MAT_MAPS[type].includes(key), 16)) {
      const tex = id(value, 'a material\'s map');
      if (!h.texs.has(tex)) refused ??= `its ${key} names texture ${tex}, which is not there`;
      maps[key] = tex;
      if (!texs.includes(tex)) texs.push(tex);
    }
    const nodes: Record<string, NodeTable> = {};
    // A material is compiled as one shader: what its tables cost is held against the limit together.
    let cost = 0;
    for (const [key, value] of keyed(raw.nodes, 'a material\'s nodes', (key) => MAT_NODES[type].includes(key), 16)) {
      if (refused) break;
      const checked = table(h, value, 'surface');
      if (typeof checked === 'string') {
        refused = `its ${key} is refused: ${checked}`;
        break;
      }
      cost += ops.tableCost ? ops.tableCost(checked.table) : 0;
      if (cost > h.limits.nodeCost) {
        refused = `its node tables cost ${cost} together by ${key}, over the limit of ${h.limits.nodeCost}: use fewer texture reads and noises`;
        break;
      }
      nodes[key] = checked.table;
      for (const tex of checked.texs) if (!texs.includes(tex)) texs.push(tex);
      for (const uni of checked.unis) if (!unis.includes(uni)) unis.push(uni);
    }
    if (!refused && texs.length > h.limits.materialTextures) refused = `it reads ${texs.length} textures, over the limit of ${h.limits.materialTextures}`;

    const old = h.mats.get(thing);
    if (!old && h.held.materials + 1 > h.limits.materials) throw over(thing, `material ${thing} would be one more than the limit of ${h.limits.materials}`);
    if (old && old.type !== type) {
      for (const obj of h.objs.values()) {
        if (obj.mat === thing && (!WEARS[obj.kind].includes(type) || (obj.env && type !== 'basic'))) throw amiss(thing, `material ${thing} was sent again as a type an object that wears it cannot wear`);
      }
    }
    if (!old) h.held.materials += 1;
    if (refused) {
      // Still a material, so what wears it is drawn: plain magenta, as the wire says of a refused one.
      report(h, 'material-refused', thing, `material ${thing}: ${refused}`);
      h.mats.set(thing, { type, texs: [], unis: [] });
      push(h, { k: 'mat', id: thing, name, type, num: {}, colors: { color: [1, 0, 1] }, flags: 0, maps: {}, nodes: {} });
      return;
    }
    h.mats.set(thing, { type, texs, unis });
    push(h, { k: 'mat', id: thing, name, type, num, colors, flags, maps, nodes });
  }

  /** A slot that this thing may take: whole, below the limit, and held by nothing else. */
  function slotFor(h: Host, value: unknown, light: boolean, thing: number): number {
    const slot = whole(value, 'a slot', 0, 2 ** 31);
    if (slot >= h.limits.objects) throw over(thing, `slot ${slot} is not below the limit of ${h.limits.objects} objects`);
    const holder = h.slots.get(slot);
    if (holder && (holder.light !== light || holder.id !== thing)) throw amiss(thing, `slot ${slot} is held by ${holder.light ? 'light' : 'object'} ${holder.id}`);
    return slot;
  }

  function takeObj(h: Host, raw: Record<string, unknown>): void {
    const thing = id(raw.id, 'an object\'s id');
    const name = text(raw.name, 'an object\'s name');
    const kind = oneOf(raw.kind, 'an object\'s kind', OBJ_KINDS);
    const geom = whole(raw.geom, 'an object\'s geometry', 0, MAX_ID);
    const mat = id(raw.mat, 'an object\'s material');
    const flags = whole(raw.flags, 'an object\'s flags', 0, OBJ_ALL_FLAGS);
    const slot = slotFor(h, raw.slot, false, thing);
    const order = clamp(h, raw.order, -1000, 1000, 0, thing, `object ${thing}'s order`);
    const env = (flags & OBJ.ENV) !== 0;
    const old = h.objs.get(thing);

    const material = h.mats.get(mat);
    if (!material) throw amiss(thing, `object ${thing} names material ${mat}, which is not there`);
    if (!WEARS[kind].includes(material.type)) throw amiss(thing, `object ${thing} is a ${kind} and material ${mat} is ${material.type}`);
    if (env && material.type !== 'basic') throw amiss(thing, `object ${thing} is part of the environment, whose materials are basic`);
    let drawn = 0;
    let most = 1;
    if (kind === 'sprite') {
      if (geom !== 0) throw amiss(thing, `object ${thing} is a sprite, which has no geometry`);
    } else {
      const geometry = h.geoms.get(geom);
      if (!geometry) throw amiss(thing, `object ${thing} names geometry ${geom}, which is not there`);
      if (kind === 'inst' && !geometry.matrices) throw amiss(thing, `object ${thing} is instanced and geometry ${geom} has no instanceMatrix of 16 floats an instance`);
      drawn = geometry.drawn;
      if (kind === 'inst') most = geometry.instances;
      if ((kind === 'mesh' || kind === 'inst') && drawn % 3 !== 0) throw amiss(thing, `object ${thing} draws ${drawn} indices or vertices, which is no multiple of 3`);
      if (kind === 'segments' && drawn % 2 !== 0) throw amiss(thing, `object ${thing} draws ${drawn} indices or vertices, which is no multiple of 2`);
    }
    const least = kind === 'inst' ? 0 : 1;
    const count = Math.floor(clamp(h, raw.count, least, most, least, thing, `object ${thing}'s count`));

    const triangles = trianglesOf(kind, drawn, count);
    const objects = h.held.objects + h.held.lights + (old ? 0 : 1);
    if (objects > h.limits.objects) throw over(thing, `object ${thing} would make ${objects} objects and lights, over the limit of ${h.limits.objects}`);
    const instances = h.held.instances - (old && old.kind === 'inst' ? old.count : 0) + (kind === 'inst' ? count : 0);
    if (instances > h.limits.instances) throw over(thing, `object ${thing} would make ${instances} instances, over the limit of ${h.limits.instances}`);
    const total = h.held.triangles - (old ? old.triangles : 0) + triangles;
    if (total > h.limits.triangles) throw over(thing, `object ${thing} draws ${triangles} triangles and would make ${total}, over the limit of ${h.limits.triangles}`);
    const envs = h.envs - (old && old.env ? 1 : 0) + (env ? 1 : 0);
    if (envs > MAX_ENV_OBJECTS) throw over(thing, `object ${thing} would make ${envs} objects of the environment, over the ${MAX_ENV_OBJECTS} it may have`);

    if (old) h.slots.delete(old.slot);
    else h.held.objects += 1;
    h.slots.set(slot, { light: false, id: thing });
    h.held.instances = instances;
    h.held.triangles = total;
    h.envs = envs;
    h.objs.set(thing, { slot, geom, mat, kind, count, triangles, env });
    push(h, { k: 'obj', id: thing, name, kind, geom, mat, slot, flags, order, count });
  }

  function takeLight(h: Host, raw: Record<string, unknown>): void {
    const thing = id(raw.id, 'a light\'s id');
    const kind = oneOf(raw.kind, 'a light\'s kind', LIGHT_KINDS);
    const slot = slotFor(h, raw.slot, true, thing);
    const color = rgb(h, raw.color, thing, `light ${thing}'s colour`);
    const ground = rgb(h, raw.ground, thing, `light ${thing}'s ground colour`);
    let num = typed<Float32Array>(raw.num, 'a light\'s numbers', [Float32Array]);
    let shadow = raw.shadow === null ? null : typed<Float32Array>(raw.shadow, 'a light\'s shadow', [Float32Array]);
    if (num.length !== LIGHT.LENGTH) throw amiss(thing, `light ${thing} has ${num.length} numbers and the wire names ${LIGHT.LENGTH}`);
    if (shadow && shadow.length !== SHADOW.LENGTH) throw amiss(thing, `light ${thing}'s shadow has ${shadow.length} numbers and the wire names ${SHADOW.LENGTH}`);
    const old = h.lights.get(thing);
    if (!old) {
      if (h.held.lights + 1 > h.limits.lights) throw over(thing, `light ${thing} would be one more than the limit of ${h.limits.lights}`);
      const objects = h.held.objects + h.held.lights + 1;
      if (objects > h.limits.objects) throw over(thing, `light ${thing} would make ${objects} objects and lights, over the limit of ${h.limits.objects}`);
    }
    // The arrays are the gate's own now, so they are set right in place.
    num = tight(num);
    const set = (array: Float32Array, at: number, low: number, high: number, otherwise: number, what: string) => {
      array[at] = clamp(h, array[at], low, high, otherwise, thing, `light ${thing}'s ${what}`);
    };
    set(num, LIGHT.INTENSITY, 0, 100_000, 0, 'intensity');
    set(num, LIGHT.DISTANCE, 0, 10_000, 0, 'distance');
    set(num, LIGHT.DECAY, 0, 10, 2, 'decay');
    set(num, LIGHT.ANGLE, 0, Math.PI / 2, Math.PI / 3, 'angle');
    set(num, LIGHT.PENUMBRA, 0, 1, 0, 'penumbra');
    if (shadow && (kind === 'ambient' || kind === 'hemisphere')) {
      report(h, 'not-mirrored', thing, `light ${thing} is ${kind} and casts no shadow`);
      shadow = null;
    }
    if (shadow && h.shadows - (old && old.shadow ? 1 : 0) + 1 > h.limits.shadowLights) {
      report(h, 'limit', thing, `light ${thing}'s shadow would be one more than the limit of ${h.limits.shadowLights}: it shines without one`);
      shadow = null;
    }
    if (shadow) {
      shadow = tight(shadow);
      const side = shadow[SHADOW.SIDE];
      const most = Math.min(2048, h.limits.shadowSide);
      if (!SHADOW_SIDES.includes(side) || side > most) {
        const held = SHADOW_SIDES.filter((one) => one <= most && one <= side).pop() ?? 256;
        report(h, 'clamped', thing, `light ${thing}'s shadow side was ${side} and is ${held}`);
        shadow[SHADOW.SIDE] = held;
      }
      set(shadow, SHADOW.BIAS, -1, 1, 0, 'shadow bias');
      set(shadow, SHADOW.NORMAL_BIAS, -1, 1, 0, 'shadow normal bias');
      set(shadow, SHADOW.RADIUS, 0, 16, 1, 'shadow radius');
      set(shadow, SHADOW.NEAR, 0.001, 9_999, 0.5, 'shadow near');
      // One float above near is still above near.
      set(shadow, SHADOW.FAR, Math.fround(shadow[SHADOW.NEAR] * 1.001 + 0.001), 10_000, 10_000, 'shadow far');
      for (const [at, what] of [[SHADOW.LEFT, 'left'], [SHADOW.RIGHT, 'right'], [SHADOW.TOP, 'top'], [SHADOW.BOTTOM, 'bottom']] as const) {
        set(shadow, at, -10_000, 10_000, 0, `shadow ${what}`);
      }
    }
    if (old) {
      h.slots.delete(old.slot);
      if (old.shadow) h.shadows -= 1;
    } else h.held.lights += 1;
    if (shadow) h.shadows += 1;
    h.slots.set(slot, { light: true, id: thing });
    h.lights.set(thing, { slot, shadow: shadow !== null });
    push(h, { k: 'light', id: thing, kind, slot, color, ground, num, shadow });
  }

  function takeWorld(h: Host, raw: Record<string, unknown>): void {
    const num: Record<string, number> = {};
    for (const [key, value] of keyed(raw.num, 'the world\'s numbers', (key) => own(WORLD_NUMBERS, key), 32)) {
      const [low, high, standard] = WORLD_NUMBERS[key];
      num[key] = clamp(h, value, low, high, standard, 0, `the world's ${key}`);
    }
    const tone = oneOf(raw.tone, 'the world\'s tone mapping', TONES);
    let fog: number[] | null = null;
    if (raw.fog !== null) {
      const given = tuple(raw.fog, 'the world\'s fog', FOG.LENGTH);
      const kind = number(given[FOG.KIND], 'the fog\'s kind');
      const colour = (at: number) => clamp(h, given[at], 0, 1000, 0, 0, 'the fog\'s colour');
      fog = [kind, colour(FOG.R), colour(FOG.G), colour(FOG.B), clamp(h, given[FOG.A], 0, 100_000, 0, 0, 'the fog\'s first number'), clamp(h, given[FOG.B_FAR], 0, 100_000, 1000, 0, 'the fog\'s far')];
      if (kind !== 1 && kind !== 2) {
        report(h, 'clamped', 0, `the fog's kind was ${kind}, which is neither 1 nor 2: no fog`);
        fog = null;
      }
    }
    const background = rgb(h, raw.background, 0, 'the world\'s background');
    const envBackground = rgb(h, raw.envBackground, 0, 'the environment\'s background');
    const env = Math.floor(clamp(h, raw.env, 0, 2 ** 31, 0, 0, 'the environment\'s number'));
    const texs: number[] = [];
    const unis: number[] = [];
    const tableOf = (value: unknown, use: TableUse, what: string): NodeTable | null => {
      if (value === null) return null;
      const checked = table(h, value, use);
      if (typeof checked !== 'string') {
        const reads = texs.concat(checked.texs.filter((tex) => !texs.includes(tex)));
        if (reads.length <= h.limits.materialTextures) {
          texs.splice(0, texs.length, ...reads);
          for (const uni of checked.unis) if (!unis.includes(uni)) unis.push(uni);
          return checked.table;
        }
      }
      report(h, 'material-refused', 0, `the world's ${what} is refused: ${typeof checked === 'string' ? checked : `the world's tables read more than ${h.limits.materialTextures} textures`}`);
      return null;
    };
    const backgroundNode = tableOf(raw.backgroundNode, 'background', 'sky');
    const post = tableOf(raw.post, 'post', 'final colour');
    h.world = { k: 'world', num, tone, fog, background, envBackground, backgroundNode, env, post };
    h.worldTexs = texs;
    h.worldUnis = unis;
    push(h, h.world);
  }

  function takeSound(h: Host, raw: Record<string, unknown>): void {
    const thing = id(raw.id, 'a sound\'s id');
    const rate = clamp(h, raw.rate, 8_000, 96_000, 48_000, thing, `sound ${thing}'s rate`);
    if (!Array.isArray(raw.channels) || (raw.channels.length !== 1 && raw.channels.length !== 2)) throw breach('a sound has neither one channel nor two');
    const channels = raw.channels.map((channel) => typed<Float32Array>(channel, 'a sound\'s channel', [Float32Array]));
    if (channels.length === 2 && channels[0].length !== channels[1].length) throw amiss(thing, `sound ${thing}'s channels are of two lengths`);
    const cost = THING_BYTES + channels.length * channels[0].byteLength;
    const seconds = (channels.length * channels[0].length) / rate;
    const old = h.sounds.get(thing);
    const total = h.seconds - (old ? old.seconds : 0) + seconds;
    if (total > h.limits.soundSeconds) throw over(thing, `sound ${thing} would make ${total.toFixed(1)} seconds of sound held, over the limit of ${h.limits.soundSeconds}`);
    const bytes = h.held.bytes - (old ? old.bytes : 0) + cost;
    if (bytes > h.limits.bytes) throw over(thing, `sound ${thing} would make ${bytes} bytes held, over the limit of ${h.limits.bytes}`);
    h.seconds = total;
    h.held.bytes = bytes;
    h.sounds.set(thing, { bytes: cost, seconds });
    push(h, { k: 'sound', id: thing, rate, channels: channels.map(tight) });
  }

  function takeVoice(h: Host, raw: Record<string, unknown>): void {
    const thing = id(raw.id, 'a voice\'s id');
    const sound = id(raw.sound, 'a voice\'s sound');
    const loop = boolean(raw.loop, 'a voice\'s loop');
    const gain = clamp(h, raw.gain, 0, 1, 0, thing, `voice ${thing}'s gain`);
    const rate = clamp(h, raw.rate, 0.25, 4, 1, thing, `voice ${thing}'s rate`);
    if (!h.sounds.has(sound)) throw amiss(thing, `voice ${thing} names sound ${sound}, which is not there`);
    if (!h.voices.has(thing) && h.voices.size + 1 > h.limits.voices) throw over(thing, `voice ${thing} would be one more than the limit of ${h.limits.voices}`);
    h.voices.set(thing, sound);
    push(h, { k: 'voice', id: thing, sound, loop, gain, rate });
  }

  const ITEM_FIELDS: Record<Item['k'], readonly string[]> = {
    geom: ['k', 'id', 'attrs', 'index', 'range', 'sphere'],
    tex: ['k', 'id', 'w', 'h', 'format', 'data', 'bitmap', 'wrap', 'filter', 'mips', 'aniso', 'srgb', 'flip', 'repeat', 'offset'],
    uni: ['k', 'id', 'type', 'count', 'value'],
    mat: ['k', 'id', 'name', 'type', 'num', 'colors', 'flags', 'maps', 'nodes'],
    obj: ['k', 'id', 'name', 'kind', 'geom', 'mat', 'slot', 'flags', 'order', 'count'],
    light: ['k', 'id', 'kind', 'slot', 'color', 'ground', 'num', 'shadow'],
    world: ['k', 'num', 'tone', 'fog', 'background', 'envBackground', 'backgroundNode', 'env', 'post'],
    sound: ['k', 'id', 'rate', 'channels'],
    voice: ['k', 'id', 'sound', 'loop', 'gain', 'rate'],
    drop: ['k', 'what', 'ids'],
  };
  const TAKE: Record<Item['k'], (h: Host, raw: Record<string, unknown>) => void> = {
    geom: takeGeom, tex: takeTex, uni: takeUni, mat: takeMat, obj: takeObj, light: takeLight, world: takeWorld, sound: takeSound,
    voice: takeVoice, drop: takeDrop,
  };

  function takeItem(h: Host, value: unknown): void {
    const k = record(value, 'an item').k;
    if (typeof k !== 'string' || !own(ITEM_FIELDS, k)) throw breach('an item is of no kind the wire names');
    const kind = k as Item['k'];
    const raw = fields(value, `a ${kind} item`, ITEM_FIELDS[kind]);
    try {
      TAKE[kind](h, raw);
    } catch (error) {
      if (!(error instanceof Dropped)) throw error;
      report(h, error.kind, error.about, error.message);
    }
    compact(h);
  }

  // ---- states ----

  const stateBytes = (s: State) =>
    s.slots.byteLength + s.m.byteLength + s.inst.byteLength + s.im.byteLength + s.vis.byteLength + s.uni.byteLength + s.uv.byteLength +
    s.attrs.reduce((sum, attr) => sum + attr.a.byteLength, 0);

  /** Reads a state. Types that are wrong are a breach; anything else that is wrong gives the sentence it is dropped with. */
  function readState(h: Host, value: unknown): State | string {
    const raw = fields(value, 'a state', ['slots', 'm', 'inst', 'im', 'vis', 'uni', 'uv', 'attrs']);
    const u32 = (field: unknown, what: string) => typed<Uint32Array>(field, `a state's ${what}`, [Uint32Array]);
    const f32 = (field: unknown, what: string) => typed<Float32Array>(field, `a state's ${what}`, [Float32Array]);
    const s: State = {
      slots: u32(raw.slots, 'slots'), m: f32(raw.m, 'm'), inst: u32(raw.inst, 'inst'), im: f32(raw.im, 'im'), vis: u32(raw.vis, 'vis'),
      uni: u32(raw.uni, 'uni'), uv: f32(raw.uv, 'uv'), attrs: [],
    };
    if (!Array.isArray(raw.attrs)) throw breach('a state\'s attrs is no array');
    if (raw.attrs.length > MAX_STATE_ATTRS) return `it sends ${raw.attrs.length} attributes again, more than ${MAX_STATE_ATTRS}`;
    for (let at = 0; at < raw.attrs.length; at += 1) {
      const attr = fields(raw.attrs[at], 'an attribute of a state', ['geom', 'name', 'a']);
      if (typeof attr.name !== 'string') throw breach('an attribute\'s name in a state is not text');
      s.attrs.push({ geom: id(attr.geom, 'a geometry\'s id in a state'), name: attr.name.slice(0, 64), a: typed<TypedArray>(attr.a, 'an attribute of a state', ATTR_KINDS) });
    }
    const bytes = stateBytes(s);
    if (bytes > h.limits.frameBytes) return `it is ${bytes} bytes, over the limit of ${h.limits.frameBytes}`;

    if (s.m.length !== 16 * s.slots.length) return `it names ${s.slots.length} slots and brings ${s.m.length} numbers for them`;
    for (let at = 0; at < s.slots.length; at += 1) if (!h.slots.has(s.slots[at])) return `nothing holds slot ${s.slots[at]}`;
    if (s.inst.length % 3 !== 0) return 'its instance ranges are not triples';
    let matrices = 0;
    for (let at = 0; at < s.inst.length; at += 3) {
      const why = rangeFault(h, s.inst[at], s.inst[at + 1], s.inst[at + 2]);
      if (why) return why;
      matrices += s.inst[at + 2];
    }
    if (s.im.length !== 16 * matrices) return `it names ${matrices} instances and brings ${s.im.length} numbers for them`;
    if (s.vis.length % 2 !== 0) return 'its visibility is not pairs';
    for (let at = 0; at < s.vis.length; at += 2) {
      if (!h.slots.has(s.vis[at])) return `nothing holds slot ${s.vis[at]}`;
      if (s.vis[at + 1] > 1) return 'a visibility is neither 0 nor 1';
    }
    if (s.uni.length % 2 !== 0) return 'its uniforms are not pairs';
    for (let at = 0; at < s.uni.length; at += 2) {
      const uni = h.unis.get(s.uni[at]);
      if (!uni) return `uniform ${s.uni[at]} is not there`;
      if (s.uni[at + 1] + uni.floats > s.uv.length) return `uniform ${s.uni[at]}'s numbers lie outside what it brings`;
    }
    for (const attr of s.attrs) {
      const why = attrFault(h, attr);
      if (why) return why;
    }
    s.slots = tight(s.slots); s.m = tight(s.m); s.inst = tight(s.inst); s.im = tight(s.im); s.vis = tight(s.vis); s.uni = tight(s.uni); s.uv = tight(s.uv);
    for (const attr of s.attrs) attr.a = tight(attr.a);
    return s;
  }

  function rangeFault(h: Host, slot: number, first: number, count: number): string | null {
    const holder = h.slots.get(slot);
    const obj = holder && !holder.light ? h.objs.get(holder.id) : undefined;
    if (!obj || obj.kind !== 'inst') return `no instanced object holds slot ${slot}`;
    const geom = h.geoms.get(obj.geom);
    if (!geom || first + count > geom.instances) return `instances ${first} to ${first + count} of slot ${slot} are more than its geometry holds`;
    return null;
  }

  function attrFault(h: Host, attr: State['attrs'][number]): string | null {
    const geom = h.geoms.get(attr.geom);
    const held = geom && geom.attrs.get(attr.name);
    if (!held) return `geometry ${attr.geom} has no attribute of that name`;
    if (attr.a.constructor !== held.kind || attr.a.length !== held.length) return `attribute ${attr.name} of geometry ${attr.geom} came again as another type or length`;
    return null;
  }

  /** The states as one, later values winning. Every entry is checked again: what it names may be gone by now. */
  function fold(h: Host, states: State[]): State {
    const matrices = new Map<number, Float32Array>();
    const ranges = new Map<string, [number, number, number, Float32Array]>();
    const seen = new Map<number, number>();
    const values = new Map<number, Float32Array>();
    const attrs = new Map<string, State['attrs'][number]>();
    for (const s of states) {
      for (let at = 0; at < s.slots.length; at += 1) if (h.slots.has(s.slots[at])) matrices.set(s.slots[at], s.m.subarray(at * 16, at * 16 + 16));
      for (let at = 0, from = 0; at < s.inst.length; at += 3) {
        const [slot, first, count] = [s.inst[at], s.inst[at + 1], s.inst[at + 2]];
        const key = `${slot}:${first}:${count}`;
        // Taken out first, so that a range sent again is laid over whatever came between.
        ranges.delete(key);
        if (!rangeFault(h, slot, first, count)) ranges.set(key, [slot, first, count, s.im.subarray(from * 16, (from + count) * 16)]);
        from += count;
      }
      for (let at = 0; at < s.vis.length; at += 2) if (h.slots.has(s.vis[at])) seen.set(s.vis[at], s.vis[at + 1]);
      for (let at = 0; at < s.uni.length; at += 2) {
        const uni = h.unis.get(s.uni[at]);
        if (uni && s.uni[at + 1] + uni.floats <= s.uv.length) values.set(s.uni[at], s.uv.subarray(s.uni[at + 1], s.uni[at + 1] + uni.floats));
      }
      for (const attr of s.attrs) if (!attrFault(h, attr)) attrs.set(`${attr.geom}:${attr.name}`, attr);
    }
    const out: State = {
      slots: new Uint32Array(matrices.size), m: new Float32Array(matrices.size * 16), inst: new Uint32Array(ranges.size * 3), im: new Float32Array(0),
      vis: new Uint32Array(seen.size * 2), uni: new Uint32Array(values.size * 2), uv: new Float32Array(0), attrs: [...attrs.values()],
    };
    let at = 0;
    for (const [slot, matrix] of matrices) {
      out.slots[at] = slot;
      out.m.set(matrix, at * 16);
      at += 1;
    }
    let total = 0;
    for (const range of ranges.values()) total += range[2];
    out.im = new Float32Array(total * 16);
    at = 0;
    total = 0;
    for (const [slot, first, count, im] of ranges.values()) {
      out.inst.set([slot, first, count], at);
      out.im.set(im, total * 16);
      at += 3;
      total += count;
    }
    at = 0;
    for (const [slot, visible] of seen) {
      out.vis.set([slot, visible], at);
      at += 2;
    }
    total = 0;
    for (const value of values.values()) total += value.length;
    out.uv = new Float32Array(total);
    at = 0;
    total = 0;
    for (const [uni, value] of values) {
      out.uni.set([uni, total], at);
      out.uv.set(value, total);
      at += 2;
      total += value.length;
    }
    return out;
  }

  function takeState(h: Host, raw: Record<string, unknown>): void {
    const n = whole(raw.n, 'a state\'s tick', 0, Number.MAX_SAFE_INTEGER);
    // An answer to a tick that is out answers it and every older one. An answer to any other tick is late: dropped, and no breach.
    if (n !== 0) {
      const at = h.ticks.indexOf(n);
      if (at < 0) {
        record(raw.s, 'a state');
        return;
      }
      h.ticks.splice(0, at + 1);
    }
    const s = readState(h, raw.s);
    if (typeof s === 'string') return report(h, s.includes('over the limit') ? 'limit' : 'not-mirrored', 0, `a state was dropped whole: ${s}`);
    h.states.push(s);
    h.stateBytes += stateBytes(s);
    h.dirty = true;
    // While the page takes no batch the waiting states are kept as one, and that one is not let grow without end.
    if (h.states.length > 8 || h.stateBytes > 2 * h.limits.frameBytes) {
      const one = fold(h, h.states);
      h.states = [one];
      h.stateBytes = stateBytes(one);
      h.stale = false;
      if (h.stateBytes > 4 * h.limits.frameBytes) {
        h.states = [];
        h.stateBytes = 0;
        report(h, 'limit', 0, `the states that wait for the page grew to more than ${4 * h.limits.frameBytes} bytes and were dropped`);
      }
    }
  }

  // ---- messages ----

  function take(h: Host, event: MessageEvent): void {
    // Rule 2, before anything of the message is read.
    const at = now();
    if (at - h.stamps[h.at] < 1000) throw new Breach('flood', `more than ${MAX_MESSAGES_A_SECOND} messages in a second`);
    h.stamps[h.at] = at;
    h.at = (h.at + 1) % h.stamps.length;
    if (event.ports.length > 0) {
      for (const port of event.ports) port.close();
      throw breach('a message brought a port');
    }
    h.told = 0;
    const t = record(event.data, 'a message').t;
    if (t === 'make') {
      const raw = fields(event.data, 'a make', ['t', 'items']);
      if (!Array.isArray(raw.items)) throw breach('a make holds no items');
      if (raw.items.length > MAX_ITEMS) throw new Breach('flood', `a make of ${raw.items.length} items, more than ${MAX_ITEMS}`);
      for (let n = 0; n < raw.items.length; n += 1) takeItem(h, raw.items[n]);
    } else if (t === 'state') {
      takeState(h, fields(event.data, 'a state message', ['t', 'n', 's']));
    } else if (t === 'built') {
      number(fields(event.data, 'a built', ['t', 'ms']).ms, 'a built\'s time');
      if (!h.builtTaken) {
        h.builtTaken = true;
        h.built = true;
        h.dirty = true;
      }
    } else if (t === 'log') {
      const raw = fields(event.data, 'a log', ['t', 'level', 'text']);
      const level = whole(raw.level, 'a log\'s level', 0, 2);
      const said = text(raw.text, 'a log\'s text');
      if (speak(h, at)) h.logs.push({ level, text: said });
    } else if (t === 'fail') {
      const raw = fields(event.data, 'a fail', ['t', 'kind', 'message'], ['file', 'line', 'column']);
      const fail: Fail = { t: 'fail', kind: text(raw.kind, 'a failure\'s kind'), message: text(raw.message, 'a failure\'s message') };
      if (raw.file !== undefined) fail.file = text(raw.file, 'a failure\'s file');
      const place = (value: unknown, what: string) => (value === undefined ? undefined : Math.max(0, Math.floor(clampQuiet(number(value, what)))));
      const line = place(raw.line, 'a failure\'s line');
      const column = place(raw.column, 'a failure\'s column');
      if (line !== undefined) fail.line = line;
      if (column !== undefined) fail.column = column;
      if (speak(h, at) && h.fails.length < MAX_WAITING_TEXTS) h.fails.push(fail);
    } else throw breach('a message is of no kind the wire names');
    if (h.untold > 0) {
      const said = { kind: 'limit' as const, about: 0, message: `${h.untold} more reports about one message were not written out` };
      h.untold = 0;
      if (h.reports.length < MAX_WAITING_TEXTS) h.reports.push(said);
      down(h, { t: 'report', ...said });
    }
  }

  const clampQuiet = (n: number) => (n !== n ? 0 : Math.min(n, 2 ** 31));

  /** Whether one more log or failure is taken in this second. Those beyond `MAX_LOGS_A_SECOND` are counted and dropped. */
  function speak(h: Host, at: number): boolean {
    const second = Math.floor(at / 1000);
    if (second !== h.logSecond) {
      if (h.logsDropped > 0 && h.logs.length < MAX_WAITING_TEXTS) h.logs.push({ level: 1, text: `${h.logsDropped} more logs came faster than ${MAX_LOGS_A_SECOND} a second and were dropped` });
      h.logSecond = second;
      h.logCount = 0;
      h.logsDropped = 0;
    }
    if ((h.logCount += 1) > MAX_LOGS_A_SECOND || h.logs.length >= MAX_WAITING_TEXTS) {
      h.logsDropped += 1;
      return false;
    }
    h.dirty = true;
    return true;
  }

  // ---- handing on ----

  function buffersOf(item: Item, into: Set<Transferable>): void {
    if (item.k === 'geom') {
      for (const name in item.attrs) into.add(item.attrs[name].a.buffer as ArrayBuffer);
      if (item.index) into.add(item.index.buffer as ArrayBuffer);
    } else if (item.k === 'tex') {
      if (item.data) into.add(item.data.buffer as ArrayBuffer);
      if (item.bitmap) into.add(item.bitmap);
    } else if (item.k === 'uni') into.add(item.value.buffer as ArrayBuffer);
    else if (item.k === 'light') {
      into.add(item.num.buffer as ArrayBuffer);
      if (item.shadow) into.add(item.shadow.buffer as ArrayBuffer);
    } else if (item.k === 'sound') for (const channel of item.channels) into.add(channel.buffer as ArrayBuffer);
  }

  /** Posts what waits for this host as one batch. */
  function hand(h: Host): void {
    const state = h.states.length === 0 ? null : h.states.length === 1 && !h.stale ? h.states[0] : fold(h, h.states);
    const items = h.reorder ? ordered(h) : (h.items.filter((item) => item !== null) as Item[]);
    const move = new Set<Transferable>();
    for (const item of items) buffersOf(item, move);
    if (state) {
      for (const array of [state.slots, state.m, state.inst, state.im, state.vis, state.uni, state.uv]) move.add(array.buffer as ArrayBuffer);
      for (const attr of state.attrs) move.add(attr.a.buffer as ArrayBuffer);
    }
    scope.postMessage({ t: 'batch', host: h.name, items, state, built: h.built, logs: h.logs, fails: h.fails, reports: h.reports, held: { ...h.held } }, [...move]);
    h.items = [];
    h.waiting.clear();
    h.reorder = false;
    h.states = [];
    h.stateBytes = 0;
    h.stale = false;
    h.built = false;
    h.logs = [];
    h.fails = [];
    h.reports = [];
    h.dirty = false;
    h.sent = true;
  }

  /** Ends a sandbox for cause: its port is closed and nothing more of it is read. */
  function end(h: Host, why: 'protocol' | 'flood', message: string): void {
    forget(h);
    scope.postMessage({ t: 'ended', host: h.name, why, message: cut(message) }, []);
  }

  function forget(h: Host): void {
    if (h.ended) return;
    h.ended = true;
    h.port.onmessage = null;
    h.port.close();
    for (const item of h.items) closeBitmap(item);
    h.items = [];
    h.states = [];
    if (hosts.get(h.name) === h) hosts.delete(h.name);
  }

  function open(message: Extract<ToGate, { t: 'open' }>): void {
    const before = hosts.get(message.host);
    if (before) forget(before);
    const h: Host = {
      name: message.host, port: message.port, limits: message.start.limits, ended: false,
      stamps: new Float64Array(MAX_MESSAGES_A_SECOND).fill(-Infinity), at: 0,
      geoms: new Map(), texs: new Map(), unis: new Map(), mats: new Map(), objs: new Map(), lights: new Map(), sounds: new Map(),
      voices: new Map(), slots: new Map(), held: { bytes: 0, objects: 0, triangles: 0, instances: 0, materials: 0, lights: 0 },
      seconds: 0, shadows: 0, envs: 0, world: null, worldTexs: [], worldUnis: [],
      items: [], waiting: new Map(), reorder: false, states: [], stateBytes: 0, stale: false, built: false, builtTaken: false,
      logs: [], fails: [], reports: [], dirty: false, sent: false, told: 0, untold: 0, logSecond: -1, logCount: 0, logsDropped: 0,
      inside: false, ticks: [], tickAt: -Infinity,
    };
    hosts.set(h.name, h);
    h.port.onmessage = (event) => {
      if (h.ended) return;
      try {
        take(h, event);
      } catch (error) {
        // Anything the checks did not foresee ends the sandbox too: the gate fails shut.
        if (error instanceof Breach) end(h, error.why, error.message);
        else end(h, 'protocol', `the gate could not read a message: ${String(error)}`);
        return;
      }
      if (h.dirty && !h.sent) hand(h);
    };
    const moved = new Set<Transferable>([message.start.seed.buffer as ArrayBuffer]);
    for (const [, bytes] of message.start.files) moved.add(bytes.buffer as ArrayBuffer);
    down(h, message.start, [...moved]);
  }

  scope.onmessage = (event: MessageEvent) => {
    const message = event.data as ToGate;
    if (message.t === 'open') return open(message);
    if (message.t === 'frame') {
      for (const h of hosts.values()) {
        h.sent = false;
        if (h.dirty) hand(h);
      }
      const h = message.entered === null ? undefined : hosts.get(message.entered);
      if (!h || !h.inside) return;
      const at = now();
      const since = at - h.tickAt;
      if (!(h.ticks.length === 0 || (h.ticks.length < 2 && since >= TICK_AGAIN_MS) || since >= TICK_LOST_MS)) return;
      if (since >= TICK_LOST_MS) h.ticks = [];
      h.ticks.push(message.n);
      h.tickAt = at;
      down(h, { t: 'tick', n: message.n, f: message.f }, [message.f.buffer as ArrayBuffer]);
      return;
    }
    const h = hosts.get(message.host);
    if (!h) return;
    if (message.t === 'close') return forget(h);
    if (message.t === 'report') return down(h, { t: 'report', kind: message.kind, about: message.about, message: cut(message.message) });
    h.inside = message.t === 'enter';
    if (!h.inside) h.ticks = [];
    down(h, { t: message.t });
  };
}
