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
// THE CHANNEL AND ACTIONS (the wire's rules 7 and 8). A program's `send` and `share` are the first
// things of a stranger's that leave the visitor's machine, and an action's label is the first text of
// a stranger's that the page shows in its own frame. For every field, what the gate does:
//
// - `send`.
//   Breach: a field missing or one too many; `name` that is no text, does not match `EVENT_NAME` or is
//   a lifecycle name; `json` that is no text, or holds half of a surrogate pair; `to` that is no whole
//   number from 0 to `MAX_NUMBER`, or is not 0 from a visitor's sandbox (a visitor's copy speaks to
//   its host and to nobody else); `epoch` that is no whole number from 0 to 2^32 - 1, or is not 0 from
//   the host's sandbox.
//   Dropped with `limit`: `json` of more than `MAX_SEND_BYTES` bytes; a send that would be one more
//   than `MAX_SENDS_A_SECOND`, or would make more than `MAX_SEND_BYTES_A_SECOND` bytes, among those
//   taken in the last second; one more than `MAX_WAITING_OUT` waiting for the page.
//   Dropped with `undelivered`: a send from a visitor's sandbox that is not welcomed (no `welcome`
//   passed down yet, or an `offline` since); one whose `epoch` is not that of the last `welcome` passed
//   down, which the sandbox had not taken yet when it sent this.
// - `share`.
//   Breach: any `share` from a visitor's sandbox, whatever it holds; a field missing or one too many;
//   `set` that is no text, or holds half of a surrogate pair; `del` that is no array; a name in `del`
//   that is no text, or holds half of a pair.
//   Dropped with `limit`: `set` of more than `MAX_STATE_BYTES` bytes; more than `MAX_SHARE_NAMES`
//   names; a name of more than `MAX_KEY_CHARS` characters; a share that finds one of the two buckets
//   of the pace short (the wire, at `SHARE_GAP_MS`); one more than `MAX_WAITING_OUT` waiting.
// - an `act` item.
//   Breach: any `act` from the host's sandbox (nobody stands in front of it); a field missing or one
//   too many; an id that is no whole number from 1 to `MAX_ID`; a label that is no text; `at` that is
//   not three numbers; `distance` that is no number.
//   Dropped with `limit`: an action that would be one more than `limits.actions`.
//   Brought in and reported as `clamped`: a label that `cleanLabel` changes; a coordinate of `at`
//   outside the box (it is put on the wall; NaN becomes 0); a `distance` outside `ACT_DISTANCE` (NaN
//   becomes the standard one).
// - The JSON is never parsed here, nor on the main thread: `json`, `set` and a `state` that comes down
//   are text of a size, and text that is no JSON at all passes. Only the runtime in the sandbox at
//   the other end reads it, which is the same author's program. Sizes are UTF-8 bytes. A text with
//   more UTF-16 units than the limit has bytes is over the limit for sure and is dropped before it is
//   read, so nothing here loops over more of a stranger's text than a limit of ours.
// - A dropped message of the channel is reported at most once a second for each sandbox; those
//   dropped in between are counted, and the next report says how many. A sandbox that sends 600 of
//   them a second is told once, not 600 times.
// - `net`, from the page: a `welcome`, `patch`, `event` or `offline` is passed down only if it is as
//   the wire says at `NetDown` (the role, the numbers, the name, the sizes, text without half pairs).
//   The main thread is the page's own, but what it hands over was written on another machine, so one
//   that does not hold, or is no message at all, is dropped: with `limit` for a size, else with
//   `undelivered`. How many come in a second is not counted here: that is held where they are taken
//   off the network. Each costs the gate one pass over a text of at most `MAX_PATCH_BYTES`.
// - `act`, from the page: passed down as the wire says at `ToGate`, else dropped without a word.
//
// THE OUTSIDE (the wire's rule 9). A block's outside is one mesh, drawn by its program before `init`
// if the `start` asked for it. What the gate does with the one `outside` message:
//
// - Breach: an `outside` from a sandbox that was not asked for one, or a second one; a field missing
//   or one too many; `inside` that is not true or false; a `mesh` that is neither null nor a record
//   of exactly `vertices`, `triangles` and `buffer`; a count that is no whole number from 0 to
//   `MAX_MESH_VERTICES` or `MAX_MESH_TRIANGLES`; a `buffer` that is no ArrayBuffer, is shared or can
//   be resized, or is not exactly as long as the two counts say; a `failed` that is neither null nor
//   a failure as a `fail` carries one; a mesh and a failure together.
// - `failed` is the sandbox's own word for why it drew no mesh. It is handed on as text, cut like
//   every text, and nothing here or at the page believes it.
// - Ended with `clock`: no `outside` within `limits.outsideMs` of the moment `start` went down. The
//   gate has no timer of its own: it looks at the clock when the page tells it of a frame, which the
//   page does several times a second for as long as a program runs, and when the `outside` comes.
//   Limits that name no such time, or one that is no number from 0 up, give the sandbox none at all:
//   the gate fails shut.
// - The rule: the mesh is handed to `ops.place` with the box of the `start`, which must be three
//   whole numbers of metres (else nothing is asked and the answer is the refusal `no-box`). The rule
//   may change the bytes (it brings normals to one length and moves the mesh to the block's corner),
//   so what is handed on is two meshes: the one that came and the one the rule made.
// - Handed over at once, as a message of its own (`FromGate` `outside`), after whatever waited for
//   this host's next batch. A refusal is also reported down, as `outside-refused`.
// - The mesh is not counted against the account of what the page holds for the block: it is at most
//   one mesh of `MAX_MESH_LEN` bytes for each sandbox, twice.
// - `place`, from the page: a raw mesh it kept, held to the same rule for the size it names. The
//   main thread is the page's own, but the mesh may come from its disk, so nothing of it is believed:
//   one that is no mesh at all is refused in the rule's own words, and nothing here throws for it.
//
// CONTROL (the wire's rule 10). What the gate does with the `ctl` of a state:
//
// - Breach: one that is no Float32Array over a plain buffer; one that is not `CTL.LENGTH` floats;
//   any `ctl` from the host's sandbox. Also in a state that answers no tick, or is dropped whole.
// - Ignored without a word: a good one in a state that answers no tick (`n` is 0, or the tick is
//   late). An answer proves that the sandbox has taken this visit's `enter`, so nothing left over
//   from the visit before is ever taken for a new wish.
// - Brought in and reported as `clamped`: a place outside its range (`CTL` in the wire), a field of
//   view outside `CTL_FOV`, a turn that is not 1 long by more than a thousandth. A number that is none
//   becomes what it was in the answer before, or a standard one if that asked for nothing. A yaw is
//   wrapped into one turn without a word.
// - Dropped with `limit`: a take more than `MAX_TAKES_A_SECOND`. A take is a `ctl` after an answer
//   that had none. Letting go is never refused.
// - Reported at most once a second for each sandbox, with the count of the answers in between.
//
// And going down: a tick that is not sent because the last is unanswered leaves its keys behind. The
// next tick that is sent says of every key that was down in one of them that it is down.
//
// Batches. What passed waits in one batch for each host. A batch is posted as soon as there is
// something to hand over, unless one went out since the page's last `frame`; then it waits for the
// next `frame` and whatever comes meanwhile is folded in: an item sent again replaces the one that
// waits, a drop takes the waiting make out, and states are merged so that later values win. Items
// keep the order they were sent in unless a material, object, light or voice replaced one that still
// waited; then the batch is put in the one order that is always right: drops, then textures,
// uniforms, geometries, sounds, materials, objects, lights, voices, the world, actions. What goes to
// the other end (`out`) is never folded: every `send` and `share` that passed is handed on, in order.

import {
  ACT_DISTANCE, ATTRIBUTE_NAME, CONTROL, CTL, CTL_FOV, EVENT_NAME, EXIT_MARGIN, FOG, LABEL_STEERS, LIFECYCLE_NAMES, LIGHT, MAT_ALL_FLAGS, MAT_COLORS, MAT_MAPS, MAT_NODES,
  MAT_NUMBERS, MAX_ACTS_A_SECOND, MAX_ACT_LABEL_CHARS, MAX_ANISOTROPY, MAX_ATTRIBUTES, MAX_BOX_SIDE, MAX_COUNT_SAID, MAX_ENV_OBJECTS, MAX_ID, MAX_KEY_CHARS,
  MAX_LOGS_A_SECOND, MAX_MESH_TRIANGLES, MAX_MESH_VERTICES, MAX_MESSAGES_A_SECOND, MAX_NUMBER, MAX_PATCH_BYTES, MAX_SENDS_A_SECOND, MAX_SEND_BYTES,
  MESH_TRIANGLE_BYTES, MESH_VERTEX_BYTES,
  MAX_SEND_BYTES_A_SECOND, MAX_SHARE_NAMES, MAX_STATE_BYTES, MAX_TAKES_A_SECOND, MAX_TEXT_CHARS, MAX_UNIFORM_COUNT, OBJ, OBJ_ALL_FLAGS, PLAYER_HEADROOM, SHADOW,
  SHARE_BYTES_A_SECOND, SHARE_GAP_MS, SHARE_SLACK_MS, TEX_CHANNELS, TEX_TEXEL_BYTES, TICK, UNI_SIZE, WORLD_NUMBERS,
} from './wire';
import type {
  Attr, Down, Failure, FromGate, Held, Item, LightKind, LimitName, MatType, NetDown, NetUp, NodeTable, ObjKind, PlacedMesh, RawMesh, Refused,
  ReportKind, Rgb, Role, State, TableUse, TexFormat, ToGate, Tone, UniType, Up, Wrap, Filter,
} from './wire';

/** What the gate needs of ./ops.ts. */
export interface Ops {
  OPS: Readonly<Record<string, { r?: 'tex' | 'uni' }>>;
  checkTable(table: unknown, limits: { nodes: number; nodeCost: number }, alive: (kind: 'tex' | 'uni', id: number) => boolean, use: TableUse): string | null;
  tableTextures(table: NodeTable): number[];
  /** What a checked table costs. With it, the tables of one material are held against `nodeCost` together. */
  tableCost?(table: NodeTable): number;
  /**
   * The rule a block's outside mesh is held to (`mv_mesh::place`), with the limits of whoever runs
   * this gate: a visitor's at a page (./rule.ts), a host's in a host's check. `bytes` lies over the
   * whole buffer as it came; `size` is the block's box, three whole numbers from 1 to `MAX_BOX_SIDE`,
   * which the gate has checked. A mesh that breaks the rule is no error: the answer says which.
   * The bytes of an answer may lie over any memory, also over the buffer that was handed in: the
   * gate copies them to a buffer of their own unless they already fill one that is not the mesh's.
   */
  place(vertices: number, triangles: number, bytes: Uint8Array, size: [number, number, number]): Placing;
}

/**
 * What the rule says of one mesh. `bytes` is the placed mesh, in the frame of the block's corner,
 * and `reach` how far it reaches there: the lowest x, y, z of its vertices and then the highest.
 * `code` is the fixed name of the rule the mesh broke and `message` one sentence about it.
 */
export type Placing = { ok: true; bytes: Uint8Array; reach: number[] } | { ok: false; code: string; message: string };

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
/** The most `send`s and `share`s of one sandbox that wait for the page in one batch. One more is dropped and reported. */
export const MAX_WAITING_OUT = 64;
/** The most UTF-8 bytes one `share` can count: its `set` at its largest and every name of its `del` at its longest. */
const MAX_SHARE_BYTES = MAX_STATE_BYTES + MAX_SHARE_NAMES * MAX_KEY_CHARS * 3;
/** What the two buckets of the shared state's pace hold when full (the wire, at `SHARE_GAP_MS`). */
const SHARE_BUCKET = 1 + SHARE_SLACK_MS / SHARE_GAP_MS;
const SHARE_BYTES_BUCKET = MAX_SHARE_BYTES + (SHARE_BYTES_A_SECOND * SHARE_SLACK_MS) / 1000;
/** The range a texture's repeat and offset are clamped to. The wire names none. */
const TEX_PLACE = 10_000;
const SHADOW_SIDES = [256, 512, 1024, 2048];

/** Why a sandbox is ended. */
class Breach extends Error {
  constructor(readonly why: 'protocol' | 'flood' | 'clock', message: string) {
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

/**
 * How many bytes a text is as UTF-8, for a text that may have at most `most`: the count; `most + 1`
 * for any text that is longer, found without reading more than `most` of it; -1 for one that holds
 * half of a surrogate pair, which cannot be written as UTF-8 as it is.
 */
export function utf8Bytes(text: string, most: number): number {
  // Every UTF-16 unit is at least one byte, and a pair of two is four.
  if (text.length > most) return most + 1;
  let bytes = 0;
  for (let at = 0; at < text.length; at += 1) {
    const unit = text.charCodeAt(at);
    if (unit < 0x80) bytes += 1;
    else if (unit < 0x800) bytes += 2;
    else if (unit < 0xd800 || unit > 0xdfff) bytes += 3;
    else {
      const next = unit < 0xdc00 && at + 1 < text.length ? text.charCodeAt(at + 1) : 0;
      if (next < 0xdc00 || next > 0xdfff) return -1;
      bytes += 4;
      at += 1;
    }
  }
  return bytes;
}

/** Whether a text may be the name of an event that is sent: it matches `EVENT_NAME` and is none of the names the runtime raises itself. */
export const isSendableName = (name: unknown): name is string => typeof name === 'string' && name.length <= 32 && EVENT_NAME.test(name) && !LIFECYCLE_NAMES.includes(name);

/**
 * An action's label as the page may show it: without the characters that steer text (`LABEL_STEERS`), and cut to
 * `MAX_ACT_LABEL_CHARS` code points. So a label is one line, cannot turn the direction of the text
 * around it, and is never longer than the page's prompt has room for. What stays is a stranger's
 * words all the same: the page shows them as text (never as HTML), in an element that clips them and
 * isolates their direction. Stacked combining marks and the two joiners are not taken out.
 */
export function cleanLabel(label: string): string {
  let out = '';
  let points = 0;
  for (const point of label.slice(0, MAX_TEXT_CHARS).replace(LABEL_STEERS, '')) {
    if ((points += 1) > MAX_ACT_LABEL_CHARS) break;
    out += point;
  }
  return out;
}

/**
 * Brings every number of a `ctl` into its range, in place (`CTL` in the wire), for a box of this
 * size. `last` is the `ctl` of the answer before, or null if that asked for nothing: a number that is
 * none becomes the one it has there. Gives a sentence for each thing that was brought in.
 */
export function holdCtl(ctl: Float32Array, last: Float32Array | null, size: [number, number, number]): string[] {
  const said: string[] = [];
  const [sizeX, sizeY, sizeZ] = size;
  const before = (at: number, standard: number) => (last ? last[at] : standard);
  const held = (at: number, low: number, high: number, standard: number, what: string) => {
    const n = ctl[at];
    if (n >= low && n <= high) return;
    said.push(`${what} was ${n} and is held to ${low}..${high}`);
    ctl[at] = n !== n ? before(at, standard) : n < low ? low : high;
  };
  const { PLAYER: P, YAW, CAMERA: C, ROTATION: R, FOV } = CTL;
  held(P, -sizeX / 2 - EXIT_MARGIN, sizeX / 2 + EXIT_MARGIN, 0, 'the player\'s place along x');
  held(P + 1, 0, Math.max(0, sizeY - PLAYER_HEADROOM), 0, 'the player\'s place along y');
  held(P + 2, -sizeZ / 2 - EXIT_MARGIN, sizeZ / 2 + EXIT_MARGIN, 0, 'the player\'s place along z');
  const yaw = ctl[YAW];
  if (!Number.isFinite(yaw)) {
    said.push(`the player's yaw was ${yaw} and is kept as it was`);
    ctl[YAW] = before(YAW, 0);
  } else if (Math.abs(yaw) > Math.PI) ctl[YAW] = Math.atan2(Math.sin(yaw), Math.cos(yaw));
  held(C, -sizeX / 2, sizeX / 2, 0, 'the camera\'s place along x');
  held(C + 1, 0, sizeY, Math.min(1.6, sizeY / 2), 'the camera\'s place along y');
  held(C + 2, -sizeZ / 2, sizeZ / 2, 0, 'the camera\'s place along z');
  const length = Math.hypot(ctl[R], ctl[R + 1], ctl[R + 2], ctl[R + 3]);
  if (!(length >= 1e-6 && length < Infinity)) {
    said.push('the camera\'s rotation was none and is kept as it was');
    for (let k = 0; k < 4; k += 1) ctl[R + k] = before(R + k, k === 3 ? 1 : 0);
  } else {
    if (Math.abs(length - 1) > 1e-3) said.push(`the camera's rotation was ${length} long and is made 1 long`);
    for (let k = 0; k < 4; k += 1) ctl[R + k] /= length;
  }
  held(FOV, CTL_FOV[0], CTL_FOV[1], CTL_FOV[2], 'the camera\'s field of view');
  return said;
}

// ---- what the gate keeps for one host ----

/** Something that is reported at most once a second: when it last was, and how often it happened since. */
interface Pace { at: number; since: number }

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
  /** The number this sandbox was opened with, which goes into everything posted of it (the wire, at `ToGate`). */
  opening: number;
  port: MessagePort;
  limits: Record<LimitName, number>;
  /** Which end of its block this sandbox is, and the block's box along x, y, z, as its `start` said. */
  role: Role;
  size: [number, number, number];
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
  /** The actions that are there, by id. */
  acts: Set<number>;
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
  /** The keys of the ticks that were not sent since the last one that was (`CONTROL.KEYS`). */
  keys: Uint32Array;

  // Control.
  /** The newest tick answered since the last batch, 0 for none, and the `ctl` of the newest answer of this visit, null if it asked for nothing. */
  tick: number;
  ctl: Float32Array | null;
  /** When the last `MAX_TAKES_A_SECOND` takes were let through, as a ring: the oldest is at `takeNext`. */
  takeAt: Float64Array;
  takeNext: number;
  ctlTold: Pace;

  // The channel.
  /** A visitor's sandbox: a `welcome` was passed down and no `offline` since. */
  joined: boolean;
  /** The epoch of the last `welcome` that was passed down. 0 before the first. */
  epoch: number;
  /** The sends and shares that passed and wait for the next batch, in the order they came. */
  out: NetUp[];
  /** When the last `MAX_SENDS_A_SECOND` sends were taken and the bytes of each, as a ring: the oldest is at `sendNext`. */
  sendAt: Float64Array;
  sendBytes: Float64Array;
  sendNext: number;
  /** What the two buckets of the shared state's pace hold, and when they were last filled up. */
  shareCount: number;
  shareBytes: number;
  shareAt: number;
  /** When the last `MAX_ACTS_A_SECOND` triggers went down, as a ring: the oldest is at `actNext`. */
  actAt: Float64Array;
  actNext: number;
  /** The drops of the channel. */
  netTold: Pace;

  // The outside.
  /** Whether this sandbox's `start` asked for its block's outside, and whether the answer is still to come or was taken. */
  outside: 'unasked' | 'owed' | 'taken';
  /** The milliseconds this sandbox has for an owed answer (`limits.outsideMs`, or 0 if that is no time), and until when it may come, by the gate's clock. */
  outsideMs: number;
  outsideBy: number;
}

const RANK: Record<Item['k'], number> = { drop: 0, tex: 1, uni: 2, geom: 3, sound: 4, mat: 5, obj: 6, light: 7, voice: 8, world: 9, act: 10 };
const DROP_ORDER: Dropable[] = ['act', 'voice', 'obj', 'light', 'mat', 'sound', 'geom', 'tex', 'uni'];
const MAT_TYPES: readonly MatType[] = ['standard', 'physical', 'basic', 'points', 'sprite', 'line'];
const OBJ_KINDS: readonly ObjKind[] = ['mesh', 'inst', 'points', 'line', 'segments', 'sprite'];
const LIGHT_KINDS: readonly LightKind[] = ['ambient', 'hemisphere', 'directional', 'point', 'spot'];
const TONES: readonly Tone[] = ['none', 'aces', 'agx', 'neutral', 'reinhard'];
const FORMATS: readonly TexFormat[] = ['rgba8', 'r8', 'rgba16f', 'rgba32f'];
const WRAPS: readonly Wrap[] = ['repeat', 'clamp', 'mirror'];
const FILTERS: readonly Filter[] = ['nearest', 'linear', 'mip'];
const UNI_TYPES: readonly UniType[] = ['float', 'vec2', 'vec3', 'vec4'];
const DROPABLE: readonly Dropable[] = ['geom', 'tex', 'uni', 'mat', 'obj', 'light', 'sound', 'voice', 'act'];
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
      if (item.k === 'tex' || item.k === 'uni' || item.k === 'geom' || item.k === 'sound' || item.k === 'act') {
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
    const alive = h.geoms.size + h.texs.size + h.unis.size + h.mats.size + h.objs.size + h.lights.size + h.sounds.size + h.voices.size + h.acts.size;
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
    if (what === 'act') {
      if (!h.acts.delete(thing)) return;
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

  /** An action (the wire's rule 8). What is a breach, what is dropped and what is brought in is written at the top of this file. */
  function takeAct(h: Host, raw: Record<string, unknown>): void {
    if (h.role === 'host') throw breach('the host\'s sandbox declared an action: nobody stands in front of it');
    const thing = id(raw.id, 'an action\'s id');
    if (typeof raw.label !== 'string') throw breach('an action\'s label is not text');
    const [x, y, z] = tuple(raw.at, 'an action\'s place', 3);
    number(raw.distance, 'an action\'s distance');
    for (const one of [x, y, z]) number(one, 'an action\'s place');
    if (!h.acts.has(thing) && h.acts.size + 1 > h.limits.actions) throw over(thing, `action ${thing} would be one more than the limit of ${h.limits.actions}`);
    const label = cleanLabel(raw.label);
    if (label !== raw.label) report(h, 'clamped', thing, `action ${thing}'s label was cut to ${MAX_ACT_LABEL_CHARS} characters, or characters that steer text were taken out of it`);
    const [sizeX, sizeY, sizeZ] = h.size;
    const at: [number, number, number] = [
      clamp(h, x, -sizeX / 2, sizeX / 2, 0, thing, `action ${thing}'s place along x`),
      clamp(h, y, 0, sizeY, 0, thing, `action ${thing}'s place along y`),
      clamp(h, z, -sizeZ / 2, sizeZ / 2, 0, thing, `action ${thing}'s place along z`),
    ];
    const distance = clamp(h, raw.distance, ACT_DISTANCE[0], ACT_DISTANCE[1], ACT_DISTANCE[2], thing, `action ${thing}'s distance`);
    h.acts.add(thing);
    push(h, { k: 'act', id: thing, label, at, distance });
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
    act: ['k', 'id', 'label', 'at', 'distance'],
    drop: ['k', 'what', 'ids'],
  };
  const TAKE: Record<Item['k'], (h: Host, raw: Record<string, unknown>) => void> = {
    geom: takeGeom, tex: takeTex, uni: takeUni, mat: takeMat, obj: takeObj, light: takeLight, world: takeWorld, sound: takeSound,
    voice: takeVoice, act: takeAct, drop: takeDrop,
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
    const raw = fields(value, 'a state', ['slots', 'm', 'inst', 'im', 'vis', 'uni', 'uv', 'attrs'], ['ctl']);
    const u32 = (field: unknown, what: string) => typed<Uint32Array>(field, `a state's ${what}`, [Uint32Array]);
    const f32 = (field: unknown, what: string) => typed<Float32Array>(field, `a state's ${what}`, [Float32Array]);
    const s: State = {
      slots: u32(raw.slots, 'slots'), m: f32(raw.m, 'm'), inst: u32(raw.inst, 'inst'), im: f32(raw.im, 'im'), vis: u32(raw.vis, 'vis'),
      uni: u32(raw.uni, 'uni'), uv: f32(raw.uv, 'uv'), attrs: [],
    };
    // Before anything the state could be dropped for: a wrong `ctl` is a breach whatever else it holds.
    if ('ctl' in raw) {
      if (h.role === 'host') throw breach('the host\'s sandbox asked for a visitor: nobody stands in front of it');
      const ctl = f32(raw.ctl, 'ctl');
      if (ctl.length !== CTL.LENGTH) throw breach(`a state's ctl is ${ctl.length} numbers and the wire names ${CTL.LENGTH}`);
      s.ctl = tight(ctl);
    }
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

  function takeState(h: Host, raw: Record<string, unknown>, at: number): void {
    const n = whole(raw.n, 'a state\'s tick', 0, Number.MAX_SAFE_INTEGER);
    // An answer to a tick that is out answers it and every older one. An answer to any other tick is late: dropped, and no breach.
    if (n !== 0) {
      const out = h.ticks.indexOf(n);
      if (out < 0) {
        record(raw.s, 'a state');
        return;
      }
      h.ticks.splice(0, out + 1);
    }
    const s = readState(h, raw.s);
    if (typeof s === 'string') return report(h, s.includes('over the limit') ? 'limit' : 'not-mirrored', 0, `a state was dropped whole: ${s}`);
    const ctl = s.ctl ?? null;
    delete s.ctl;
    if (n !== 0) takeAnswer(h, n, ctl, at);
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

  /** Takes what the answer to tick `n` asks of the visitor, or that it asks for nothing. */
  function takeAnswer(h: Host, n: number, ctl: Float32Array | null, at: number): void {
    h.tick = n;
    if (ctl && !h.ctl) {
      if (at - h.takeAt[h.takeNext] < 1000) {
        paced(h, h.ctlTold, at, 'limit', `control was not passed on: more than ${MAX_TAKES_A_SECOND} takes in a second`, 'answers had something amiss in their control');
        ctl = null;
      } else {
        h.takeAt[h.takeNext] = at;
        h.takeNext = (h.takeNext + 1) % h.takeAt.length;
      }
    }
    if (ctl) {
      const said = holdCtl(ctl, h.ctl, h.size);
      if (said.length > 0) paced(h, h.ctlTold, at, 'clamped', `control: ${said.join('; ')}`, 'answers had something amiss in their control');
    }
    h.ctl = ctl;
  }

  /** Forgets what the visit before this one asked and pressed. */
  function newVisit(h: Host): void {
    h.ticks = [];
    h.keys.fill(0);
    h.tick = 0;
    h.ctl = null;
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
      takeState(h, fields(event.data, 'a state message', ['t', 'n', 's']), at);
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
      const fail: Fail = { t: 'fail', ...failure(fields(event.data, 'a fail', ['t', 'kind', 'message'], ['file', 'line', 'column'])) };
      if (speak(h, at) && h.fails.length < MAX_WAITING_TEXTS) h.fails.push(fail);
    } else if (t === 'outside') {
      takeOutside(h, fields(event.data, 'an outside', ['t', 'mesh', 'failed', 'inside']), at);
    } else if (t === 'send') {
      takeSend(h, fields(event.data, 'a send', ['t', 'name', 'json', 'to', 'epoch']), at);
    } else if (t === 'share') {
      // The role first: a visitor's sandbox that says `share` at all has left the wire, whatever the message holds.
      if (h.role !== 'host') throw breach('a visitor\'s sandbox sent a share: only the host\'s writes the shared state');
      takeShare(h, fields(event.data, 'a share', ['t', 'set', 'del']), at);
    } else throw breach('a message is of no kind the wire names');
    if (h.untold > 0) {
      const said = { kind: 'limit' as const, about: 0, message: `${h.untold} more reports about one message were not written out` };
      h.untold = 0;
      if (h.reports.length < MAX_WAITING_TEXTS) h.reports.push(said);
      down(h, { t: 'report', ...said });
    }
  }

  const clampQuiet = (n: number) => (n !== n ? 0 : Math.min(n, 2 ** 31));

  /** A failure as a sandbox names it (the wire's `Failure`), read from a record whose fields are already known to be these. */
  function failure(raw: Record<string, unknown>): Failure {
    const said: Failure = { kind: text(raw.kind, 'a failure\'s kind'), message: text(raw.message, 'a failure\'s message') };
    if (raw.file !== undefined) said.file = text(raw.file, 'a failure\'s file');
    const place = (value: unknown, what: string) => (value === undefined ? undefined : Math.max(0, Math.floor(clampQuiet(number(value, what)))));
    const line = place(raw.line, 'a failure\'s line');
    const column = place(raw.column, 'a failure\'s column');
    if (line !== undefined) said.line = line;
    if (column !== undefined) said.column = column;
    return said;
  }

  // ---- the channel ----

  /** Reports something at most once a second for each `pace`. What happened in between is counted and told with the next: so many more of `others`. */
  function paced(h: Host, pace: Pace, at: number, kind: ReportKind, message: string, others: string): void {
    if (at - pace.at < 1000) {
      pace.since += 1;
      return;
    }
    report(h, kind, 0, pace.since > 0 ? `${message} (${pace.since} more ${others} since the last report)` : message);
    pace.at = at;
    pace.since = 0;
  }

  /** Reports a dropped message of the channel, at most once a second for each sandbox. */
  function quietly(h: Host, at: number, kind: ReportKind, message: string): void {
    paced(h, h.netTold, at, kind, message, 'messages of the channel were dropped');
  }

  /** Puts a send or a share that passed into the waiting batch, if there is room. */
  function outgoing(h: Host, at: number, message: NetUp): boolean {
    if (h.out.length >= MAX_WAITING_OUT) {
      quietly(h, at, 'limit', `a ${message.t} was dropped: ${MAX_WAITING_OUT} wait for the page already`);
      return false;
    }
    h.out.push(message);
    h.dirty = true;
    return true;
  }

  function takeSend(h: Host, raw: Record<string, unknown>, at: number): void {
    if (!isSendableName(raw.name)) throw breach('a send\'s name is no name of an event that may be sent');
    const name = raw.name;
    if (typeof raw.json !== 'string') throw breach('a send\'s json is not text');
    const json = raw.json;
    const to = whole(raw.to, 'a send\'s to', 0, MAX_NUMBER);
    if (h.role !== 'host' && to !== 0) throw breach('a visitor\'s sandbox named a visitor in a send: its sends go to its host');
    const epoch = whole(raw.epoch, 'a send\'s epoch', 0, h.role === 'host' ? 0 : 2 ** 32 - 1);
    const bytes = utf8Bytes(json, MAX_SEND_BYTES);
    if (bytes < 0) throw breach('a send\'s json holds half of a surrogate pair');
    if (bytes > MAX_SEND_BYTES) return quietly(h, at, 'limit', `a send of '${name}' was dropped: its data is more than ${MAX_SEND_BYTES} bytes`);
    if (h.role !== 'host' && !h.joined) return quietly(h, at, 'undelivered', `a send of '${name}' was dropped: this copy's host has not welcomed it`);
    if (h.role !== 'host' && epoch !== h.epoch) return quietly(h, at, 'undelivered', `a send of '${name}' was dropped: it was meant for another run of the host's program than the one that runs`);
    // Among the sends taken in the last second: the ring holds the last `MAX_SENDS_A_SECOND`, so a full second of them at most.
    let taken = 0;
    for (let n = 0; n < h.sendAt.length; n += 1) if (at - h.sendAt[n] < 1000) taken += h.sendBytes[n];
    if (at - h.sendAt[h.sendNext] < 1000) return quietly(h, at, 'limit', `a send of '${name}' was dropped: more than ${MAX_SENDS_A_SECOND} sends in a second`);
    if (taken + bytes > MAX_SEND_BYTES_A_SECOND) return quietly(h, at, 'limit', `a send of '${name}' was dropped: more than ${MAX_SEND_BYTES_A_SECOND} bytes of sends in a second`);
    if (!outgoing(h, at, { t: 'send', name, json, to, epoch })) return;
    h.sendAt[h.sendNext] = at;
    h.sendBytes[h.sendNext] = bytes;
    h.sendNext = (h.sendNext + 1) % h.sendAt.length;
  }

  function takeShare(h: Host, raw: Record<string, unknown>, at: number): void {
    if (typeof raw.set !== 'string') throw breach('a share\'s set is not text');
    if (!Array.isArray(raw.del)) throw breach('a share\'s del is no array');
    const set = raw.set;
    let bytes = utf8Bytes(set, MAX_STATE_BYTES);
    if (bytes < 0) throw breach('a share\'s set holds half of a surrogate pair');
    if (bytes > MAX_STATE_BYTES) return quietly(h, at, 'limit', `a share was dropped: its set is more than ${MAX_STATE_BYTES} bytes`);
    if (raw.del.length > MAX_SHARE_NAMES) return quietly(h, at, 'limit', `a share was dropped: it names ${raw.del.length} keys that are gone, more than ${MAX_SHARE_NAMES}`);
    // A list of our own: whatever else the array they sent carries is left behind.
    const del: string[] = [];
    let long = false;
    for (let n = 0; n < raw.del.length; n += 1) {
      const key: unknown = raw.del[n];
      if (typeof key !== 'string') throw breach('a name in a share\'s del is not text');
      const length = utf8Bytes(key, MAX_KEY_CHARS * 3);
      if (length < 0) throw breach('a name in a share\'s del holds half of a surrogate pair');
      if (key.length > MAX_KEY_CHARS) long = true;
      bytes += length;
      del.push(key);
    }
    if (long) return quietly(h, at, 'limit', `a share was dropped: a key it names is longer than ${MAX_KEY_CHARS} characters`);
    // The pace: both buckets are filled up for the time gone, and this share must find one patch and its own bytes in them.
    const gone = Math.max(0, at - h.shareAt);
    h.shareAt = at;
    h.shareCount = Math.min(SHARE_BUCKET, h.shareCount + gone / SHARE_GAP_MS);
    h.shareBytes = Math.min(SHARE_BYTES_BUCKET, h.shareBytes + (gone * SHARE_BYTES_A_SECOND) / 1000);
    if (h.shareCount < 1 || h.shareBytes < bytes) return quietly(h, at, 'limit', 'a share was dropped: the shared state changes faster than its pace');
    if (!outgoing(h, at, { t: 'share', set, del })) return;
    h.shareCount -= 1;
    h.shareBytes -= bytes;
  }

  /** A message of the channel from the page, for this sandbox: passed down if it holds (the wire, at `NetDown`), else dropped and reported. */
  function takeNet(h: Host, d: NetDown, at: number): void {
    h.told = 0;
    // What the page hands over was written on another machine: it may be nothing at all.
    if (d === null || typeof d !== 'object') return quietly(h, at, 'undelivered', 'a message of the channel for this sandbox was not passed down: it is no message');
    const refused = (kind: ReportKind, why: string) => quietly(h, at, kind, `a ${cut(String(d.t))} for this sandbox was not passed down: ${why}`);
    const isWhole = (value: unknown, low: number, high: number): value is number => typeof value === 'number' && Number.isInteger(value) && value >= low && value <= high;
    /** Whether a text of the channel's may go down. One that may not is refused here. */
    const sized = (value: unknown, most: number, what: string): value is string => {
      const bytes = typeof value === 'string' ? utf8Bytes(value, most) : -2;
      if (bytes === -2) refused('undelivered', `its ${what} is not text`);
      else if (bytes < 0) refused('undelivered', `its ${what} holds half of a surrogate pair`);
      else if (bytes > most) refused('limit', `its ${what} is more than ${most} bytes`);
      return bytes >= 0 && bytes <= most;
    };
    if (d.t === 'event') {
      if (!isSendableName(d.name)) return refused('undelivered', 'its name is no name of an event that may be sent');
      if (h.role === 'host' ? !isWhole(d.from, 1, MAX_NUMBER) : d.from !== 0) return refused('undelivered', 'it does not come from where an event for this role comes from');
      if (h.role !== 'host' && !h.joined) return refused('undelivered', 'this copy\'s host has not welcomed it');
      if (!sized(d.json, MAX_SEND_BYTES, 'data')) return;
      return down(h, { t: 'event', name: d.name, from: d.from, json: d.json });
    }
    if (h.role === 'host') return refused('undelivered', 'it is for a visitor\'s copy, and this is the host\'s');
    if (d.t === 'offline') {
      h.joined = false;
      return down(h, { t: 'offline' });
    }
    if (d.t === 'welcome') {
      if (!isWhole(d.me, 1, MAX_NUMBER)) return refused('undelivered', 'the number it gives this visitor is none');
      if (!isWhole(d.epoch, 1, 2 ** 32 - 1)) return refused('undelivered', 'its epoch is none');
      if (!sized(d.state, MAX_STATE_BYTES, 'state')) return;
      h.joined = true;
      h.epoch = d.epoch;
      return down(h, { t: 'welcome', me: d.me, epoch: d.epoch, state: d.state });
    }
    if (d.t === 'patch') {
      if (!h.joined) return refused('undelivered', 'this copy\'s host has not welcomed it');
      if (!sized(d.state, MAX_PATCH_BYTES, 'state')) return;
      return down(h, { t: 'patch', state: d.state });
    }
    refused('undelivered', 'it is of no kind the wire names');
  }

  /** The visitor used an action: passed down as the wire says at `ToGate`, else dropped without a word. */
  function takeTrigger(h: Host, thing: unknown, at: number): void {
    if (typeof thing !== 'number' || !h.acts.has(thing) || !h.inside) return;
    if (at - h.actAt[h.actNext] < 1000) return;
    h.actAt[h.actNext] = at;
    h.actNext = (h.actNext + 1) % h.actAt.length;
    down(h, { t: 'act', id: thing });
  }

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

  // ---- the outside ----

  /** A mesh's buffer as the wire allows one: a plain ArrayBuffer, not shared and not resizable (rule 3). */
  const isPlainBuffer = (value: unknown): value is ArrayBuffer => value instanceof ArrayBuffer && (value as { resizable?: boolean }).resizable !== true;

  /** A box the rule can be asked about: three whole numbers of metres from 1 to `MAX_BOX_SIDE`. */
  function isBox(size: unknown): size is [number, number, number] {
    return Array.isArray(size) && size.length === 3 && size.every((side) => typeof side === 'number' && Number.isInteger(side) && side >= 1 && side <= MAX_BOX_SIDE);
  }

  /** Holds a mesh to the rule for a box: the placed mesh over a buffer of its own, or why there is none. */
  function judge(mesh: RawMesh, size: unknown): { placed: PlacedMesh } | { refused: Refused } {
    if (!isBox(size)) return { refused: { code: 'no-box', message: `the box this mesh was to be held to, ${cut(String(size))}, is not three whole numbers of metres from 1 to ${MAX_BOX_SIDE}` } };
    const said = ops.place(mesh.vertices, mesh.triangles, new Uint8Array(mesh.buffer), size);
    if (!said.ok) return { refused: { code: cut(String(said.code)), message: cut(String(said.message)) } };
    // Whatever the rule's memory is, the page gets these bytes over a buffer of exactly their length
    // and of their own: the raw mesh's buffer is moved beside it, and one buffer cannot be moved twice.
    const apart = said.bytes.byteOffset === 0 && said.bytes.byteLength === said.bytes.buffer.byteLength && isPlainBuffer(said.bytes.buffer) && said.bytes.buffer !== mesh.buffer;
    const bytes = apart ? said.bytes : said.bytes.slice();
    return { placed: { vertices: mesh.vertices, triangles: mesh.triangles, buffer: bytes.buffer as ArrayBuffer } };
  }

  /** The one answer of a sandbox's outside phase (the wire's rule 9): its shape, the clock, the rule, and the handing over. */
  function takeOutside(h: Host, raw: Record<string, unknown>, at: number): void {
    if (h.outside === 'unasked') throw breach('an outside nobody asked for');
    if (h.outside === 'taken') throw breach('a second outside');
    const inside = boolean(raw.inside, 'an outside\'s inside');
    let mesh: RawMesh | null = null;
    if (raw.mesh !== null) {
      const given = fields(raw.mesh, 'an outside\'s mesh', ['vertices', 'triangles', 'buffer']);
      // Adding 0 makes a count of minus zero the plain one.
      const vertices = whole(given.vertices, 'a mesh\'s vertices', 0, MAX_MESH_VERTICES) + 0;
      const triangles = whole(given.triangles, 'a mesh\'s triangles', 0, MAX_MESH_TRIANGLES) + 0;
      const buffer = given.buffer;
      if (!isPlainBuffer(buffer)) throw breach('a mesh\'s buffer is no buffer, or one that is shared or can be resized');
      const length = MESH_VERTEX_BYTES * vertices + MESH_TRIANGLE_BYTES * triangles;
      if (buffer.byteLength !== length) throw breach(`a mesh's buffer is ${buffer.byteLength} bytes, and its counts say ${length}`);
      mesh = { vertices, triangles, buffer };
    }
    const failed = raw.failed === null ? null : failure(fields(raw.failed, 'an outside\'s failure', ['kind', 'message'], ['file', 'line', 'column']));
    if (mesh && failed) throw breach('an outside that brings a mesh and says that it failed');
    if (at > h.outsideBy) throw new Breach('clock', `its outside came later than ${h.outsideMs} ms after its start`);
    h.outside = 'taken';
    const said = mesh ? judge(mesh, h.size) : null;
    const refused = said && 'refused' in said ? said.refused : null;
    const placed = said && 'placed' in said ? said.placed : null;
    if (refused) report(h, 'outside-refused', 0, `${refused.code}: ${refused.message}`);
    // What waits goes first, so that what the program said before it answered is heard before the answer.
    if (h.dirty) hand(h);
    const kept = placed ? mesh : null;
    scope.postMessage({ t: 'outside', host: h.name, opening: h.opening, raw: kept, placed, refused, failed, inside }, kept && placed ? [kept.buffer, placed.buffer] : []);
  }

  /** A raw mesh from the page's own store, held to the rule again (the wire, at `ToGate`). It is answered whatever it is. */
  function takePlace(message: Extract<ToGate, { t: 'place' }>): void {
    const mesh: unknown = message.mesh;
    const isCount = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= MAX_COUNT_SAID;
    let refused: Refused | null = null;
    let placed: PlacedMesh | null = null;
    if (typeof mesh !== 'object' || mesh === null) refused = { code: 'mesh-length', message: 'what was kept is no mesh: it has no counts and no buffer' };
    else {
      const { vertices, triangles, buffer } = mesh as Record<string, unknown>;
      if (!isCount(vertices)) refused = { code: 'mesh-vertices', message: 'what was kept is no mesh: its count of vertices is no whole number' };
      else if (!isCount(triangles)) refused = { code: 'mesh-triangles', message: 'what was kept is no mesh: its count of triangles is no whole number' };
      else if (!isPlainBuffer(buffer)) refused = { code: 'mesh-length', message: 'what was kept is no mesh: its bytes are no buffer' };
      else {
        try {
          const said = judge({ vertices: vertices + 0, triangles: triangles + 0, buffer }, message.size);
          if ('placed' in said) placed = said.placed;
          else refused = said.refused;
        } catch (error) {
          refused = { code: 'mesh-length', message: cut(`the rule could not read what was kept: ${String(error)}`) };
        }
      }
    }
    scope.postMessage({ t: 'placed', id: message.id, placed, refused }, placed ? [placed.buffer] : []);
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
    // The gate keeps its own: the next answer is held against it.
    const ctl = h.tick !== 0 && h.ctl ? h.ctl.slice() : null;
    if (ctl) move.add(ctl.buffer);
    scope.postMessage({ t: 'batch', host: h.name, opening: h.opening, items, state, built: h.built, logs: h.logs, fails: h.fails, reports: h.reports, held: { ...h.held }, out: h.out, tick: h.tick, ctl }, [...move]);
    h.tick = 0;
    h.out = [];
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
  function end(h: Host, why: 'protocol' | 'flood' | 'clock', message: string): void {
    forget(h);
    scope.postMessage({ t: 'ended', host: h.name, opening: h.opening, why, message: cut(message) }, []);
  }

  function forget(h: Host): void {
    if (h.ended) return;
    h.ended = true;
    h.port.onmessage = null;
    h.port.close();
    for (const item of h.items) closeBitmap(item);
    h.items = [];
    h.states = [];
    h.out = [];
    if (hosts.get(h.name) === h) hosts.delete(h.name);
  }

  function open(message: Extract<ToGate, { t: 'open' }>): void {
    const before = hosts.get(message.host);
    if (before) forget(before);
    const [sizeX, sizeY, sizeZ] = message.start.size;
    // Limits that name no time for the outside give it none: a sum with what is no number would never run out.
    const said = message.start.limits.outsideMs;
    const outsideMs = typeof said === 'number' && Number.isFinite(said) && said >= 0 ? said : 0;
    const h: Host = {
      name: message.host, opening: message.opening, port: message.port, limits: message.start.limits,
      // Anything but the word `host` is a visitor's sandbox: the role that may do less.
      role: message.start.role === 'host' ? 'host' : 'visitor', size: [sizeX, sizeY, sizeZ], ended: false,
      stamps: new Float64Array(MAX_MESSAGES_A_SECOND).fill(-Infinity), at: 0,
      geoms: new Map(), texs: new Map(), unis: new Map(), mats: new Map(), objs: new Map(), lights: new Map(), sounds: new Map(),
      voices: new Map(), acts: new Set(), slots: new Map(), held: { bytes: 0, objects: 0, triangles: 0, instances: 0, materials: 0, lights: 0 },
      seconds: 0, shadows: 0, envs: 0, world: null, worldTexs: [], worldUnis: [],
      items: [], waiting: new Map(), reorder: false, states: [], stateBytes: 0, stale: false, built: false, builtTaken: false,
      logs: [], fails: [], reports: [], dirty: false, sent: false, told: 0, untold: 0, logSecond: -1, logCount: 0, logsDropped: 0,
      inside: false, ticks: [], tickAt: -Infinity, keys: new Uint32Array(CONTROL.LENGTH - CONTROL.KEYS),
      tick: 0, ctl: null, takeAt: new Float64Array(MAX_TAKES_A_SECOND).fill(-Infinity), takeNext: 0, ctlTold: { at: -Infinity, since: 0 },
      joined: false, epoch: 0, out: [], sendAt: new Float64Array(MAX_SENDS_A_SECOND).fill(-Infinity), sendBytes: new Float64Array(MAX_SENDS_A_SECOND), sendNext: 0,
      shareCount: SHARE_BUCKET, shareBytes: SHARE_BYTES_BUCKET, shareAt: now(),
      actAt: new Float64Array(MAX_ACTS_A_SECOND).fill(-Infinity), actNext: 0, netTold: { at: -Infinity, since: 0 },
      // The clock of the outside starts as `start` goes down, a few lines below.
      outside: message.start.outside === true ? 'owed' : 'unasked', outsideMs, outsideBy: now() + outsideMs,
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
    const moved = new Set<Transferable>([message.start.seed.buffer as ArrayBuffer, message.start.name.buffer as ArrayBuffer]);
    for (const [, bytes] of message.start.files) moved.add(bytes.buffer as ArrayBuffer);
    down(h, message.start, [...moved]);
  }

  scope.onmessage = (event: MessageEvent) => {
    const message = event.data as ToGate;
    if (message.t === 'open') return open(message);
    if (message.t === 'place') return takePlace(message);
    if (message.t === 'frame') {
      const clock = now();
      for (const h of [...hosts.values()]) {
        // A sandbox that owes its block's outside and has not answered in time is ended (the wire's rule 9).
        if (h.outside === 'owed' && clock > h.outsideBy) {
          end(h, 'clock', `no outside within ${h.outsideMs} ms of its start`);
          continue;
        }
        h.sent = false;
        if (h.dirty) hand(h);
      }
      const h = message.entered === null ? undefined : hosts.get(message.entered);
      if (!h || !h.inside) return;
      const at = now();
      const since = at - h.tickAt;
      // A key that was down in a tick that is not sent is down in the next that is: `f` then holds both.
      const keys = message.f.subarray(TICK.CONTROL + CONTROL.KEYS, TICK.CONTROL + CONTROL.LENGTH);
      for (let k = 0; k < keys.length; k += 1) keys[k] = h.keys[k] |= keys[k];
      if (!(h.ticks.length === 0 || (h.ticks.length < 2 && since >= TICK_AGAIN_MS) || since >= TICK_LOST_MS)) return;
      h.keys.fill(0);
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
    if (message.t === 'net') return takeNet(h, message.down, now());
    if (message.t === 'act') return takeTrigger(h, message.id, now());
    h.inside = message.t === 'enter';
    newVisit(h);
    down(h, { t: message.t });
  };
}
