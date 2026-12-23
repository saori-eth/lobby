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
// - An emitter keeps its work of every picture (`EMIT_WORK` in the wire) from the moment it is taken
//   until it is dropped, whether it starts anything or not, so that what the page runs in one picture
//   is decided here, up front, and never by the page at run time: the steps of every picture and the
//   calls of world.compute() have `computeWork` less what the emitters held keep. An emit is an item
//   and never part of a state, so that a state folded again starts nothing twice. Its numbers that are
//   no number or past +-1e30 are brought in and reported as `clamped`; one of an emitter that is not
//   held raced its drop, or its emitter was refused, and is let go without a word.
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
// - `store`.
//   Breach: any `store` from a visitor's sandbox, whatever it holds; a field missing or one too many;
//   `list` that is no array; a change in it that is no array of two; a key that is no text, or holds
//   half of a surrogate pair; a value that is neither text nor null, or holds half of a pair.
//   Dropped whole with `limit`: more changes than `MAX_STORE_MESSAGE_BYTES` can count, or more bytes;
//   an empty key or one of more than `MAX_STORE_KEY_CHARS` characters; an empty value or one of more
//   than `MAX_STORE_VALUE_BYTES` bytes; a store that finds one of the two buckets of the pace short
//   (the wire, at `STORE_GAP_MS`); one after which the store would hold more than `MAX_STORE_BYTES`, and more than before;
//   one more than `MAX_WAITING_OUT` waiting. What the store holds is counted from the `start`'s
//   `saved` and the stores that passed since; the gate does not read the JSON.
// - `fetch`.
//   Breach: any `fetch` from a visitor's sandbox, whatever it holds; a field missing or one too many; an
//   `id` that is no whole number from 1 to 2^32 - 1, or one that waits already; `url` or `method` that is
//   no text; `headers` that is no array, or a header in it that is no array of two texts; `body` that is
//   neither null nor a Uint8Array over a plain buffer.
//   Refused, and answered at once with a `fetched` that says why: one more than `MAX_FETCHES_WAITING`
//   waiting, or than `MAX_FETCHES_A_MINUTE` in the last minute; a URL that is longer than
//   `MAX_URL_CHARS`, does not parse, is not `https:` or names a user or a password; a method that is not
//   one of `FETCH_METHODS`; more than `MAX_FETCH_HEADERS` headers, a name that does not match
//   `HEADER_NAME` or is forbidden, a value that holds half of a surrogate pair, CR, LF or NUL, names and
//   values of more than `MAX_FETCH_HEADER_BYTES` bytes together; a body of more than `MAX_FETCH_BODY_BYTES`, or any for GET and
//   HEAD; one more than `MAX_WAITING_OUT` waiting for the page. What passed waits for its answer, which the
//   page hands down as a `fetched` (`takeNet`): one that is not as the wire says is answered with an error
//   in its place, so that every request is answered once.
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
//   be resized, or fails the length precheck; a `failed` that is neither null nor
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
//   recomputes geometry costs and checks the whole solid. The page gets two independent
//   copies of the description, for storage and for drawing.
// - Handed over at once, as a message of its own (`FromGate` `outside`), after whatever waited for
//   this host's next batch. A refusal is also reported down, as `outside-refused`.
// - The mesh is not counted against the account of what the page holds for the block: it is at most
//   one mesh of `MAX_MESH_BYTES` bytes for each sandbox, twice.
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
// SHARED THINGS (the wire's rule 11). What goes up is held to what the sandbox said it declared:
//
// - `declare`.
//   Breach: a second one, or one after `built`; a field missing or one too many; a `shape` that is no
//   whole number from 1 to 2^32 - 1; a `person` that is none from 0 to `MAX_PERSON_BYTES`; `things` that
//   is no array, has more than `MAX_THINGS`, or one that is no whole number from 0 to `MAX_THING_STATE_BYTES`.
// - the `own` of a state.
//   Breach: one from a sandbox that declared nothing; one that is no Uint8Array over a plain buffer;
//   one that is not exactly a person's state (none from the host's sandbox) and then whole things, each
//   with an index that was declared and no index twice, at most `MAX_VISITOR_THINGS` of them and
//   `MAX_VISITOR_BODY_BYTES` long from a visitor's sandbox, `MAX_HOST_BODY_BYTES` from the host's; one of no bytes. Also in a state that answers no tick, or is dropped whole.
//   Ignored without a word: a good one in a state that answers no tick. What the numbers in it say is
//   not looked at: they cannot say a place outside the box, and whoever reads them takes one that is none for the start value.
// - `claim`.
//   Breach: one from a sandbox that declared nothing; a field missing or one too many; a `what` that is
//   not 0, 1 or 2, or is 1 (give) from the host's sandbox; an `index` that was not declared; a `turn` that
//   is no whole number of 32 bits; a `spot` that is no Uint8Array over a plain buffer, is not exactly as
//   long as that thing's is, or whose speed is no number or beyond `MAX_THING_SPEED`.
//   Dropped with `limit`: one more than `CLAIMS` allows its role; one more than `MAX_WAITING_OUT` waiting.
//   Dropped with `undelivered`: one from a visitor's sandbox that is not welcomed.
// - `past`.
//   Breach: any from a visitor's sandbox, or from one that declared nothing; a field missing or one too
//   many; a `clear` that is not true or false; a `list` that is no array, or holds more than
//   `MAX_PAST_BYTES` (each entry counts one byte more than it has); an entry that is no text, holds half of a
//   surrogate pair, or has not 1 to `MAX_ENTRY_BYTES` bytes.
//   Dropped with `limit`: one that comes faster than `PAST_GAP_MS` allows; one that would make the
//   history longer than `MAX_HISTORY_BYTES` since it was last emptied; one more than `MAX_WAITING_OUT` waiting.
//
// And going down: `things` and `past` pass if they are as the wire says at `NetDown`, like the rest of the
// channel. Of `near`, a sender whose number or moment is none and a body that is longer than any its
// sender can have are dropped with `undelivered`, and the tick goes on without them. What was said for a
// tick that is not sent waits for the next: the last `MAX_KEPT_BODIES` of each sender. Nothing is passed to
// a visitor's sandbox that is not welcomed. No body is read here: the runtime inside reads them, and
// holds each to the lengths its own program declared.
//
// PHYSICS (the wire's rule 14). What the gate does with what a program's PhysX world shows of itself:
//
// - `physics`, the ask.
//   Breach: a field one too many; a second one from the same sandbox.
//   Answered once with `physics` down: the two files, each a copy of the gate's own (`ops.physics`, which
//   loads them once for the whole gate and is asked again only after it failed), or the sentence that
//   says why there are none. The gate believes nothing of them: they are the page's own.
// - `OBJ.SOLID` and `belt`, on an `obj` item.
//   Breach: a `belt` that is neither null nor three numbers.
//   Taken off and reported as `not-mirrored`: `SOLID` on an object that is no mesh and no instanced
//   mesh, or that is part of the environment.
//   Taken off and reported as `limit`: `SOLID` on an object that would make more than `limits.solids`
//   solids (an instanced mesh counts the instances it draws) or more than `limits.solidTriangles` of
//   their triangles. The object is drawn all the same, and passable. A geometry sent again that would make
//   the solids' triangles more than that is dropped with `limit`.
//   Brought in and reported as `clamped`: a number of `belt` beyond `MAX_BELT_SPEED` (NaN becomes 0).
//   A `belt` on an object that is not solid in the end is handed on as null.
// - a `push` item.
//   Breach: any from the host's sandbox; a field missing or one too many; `v` that is not three numbers.
//   Dropped without a word: one while the visitor is not inside.
//   Dropped with `limit`: one more than `MAX_PUSHES_A_SECOND` in any one second, said at most once a second.
//   Brought in and reported as `clamped`: a number beyond `MAX_PUSH_SPEED` (NaN becomes 0).
//   Those that wait for one batch are added together into one.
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
  ACT_DISTANCE, ATTRIBUTE_NAME, CLAIMS, CONTROL, CTL, CTL_FOV, DOOR, EVENT_NAME, EXIT_MARGIN, MAX_DOORS, MIN_DOOR_HEIGHT, MIN_DOOR_WIDTH, FOG, LABEL_STEERS, LIFECYCLE_NAMES, LIGHT, MAT_ALL_FLAGS, MAT_COLORS, MAT_MAPS, MAT_NODES,
  MAT_NUMBERS, MAX_ACTS_A_SECOND, MAX_ACT_LABEL_CHARS, MAX_ANISOTROPY, MAX_ATTRIBUTES, MAX_BOX_SIDE, MAX_COUNT_SAID, MAX_DROP_IDS, MAX_ENTRY_BYTES, MAX_ENV_OBJECTS,
  MAX_HISTORY_BYTES, MAX_HOST_BODY_BYTES, MAX_ID, MAX_ITEMS, MAX_KEPT_BODIES, MAX_KEY_CHARS, MAX_PAST_BYTES, MAX_PERSON_BYTES, MAX_PLAYERS, MAX_SPOT_BYTES, MAX_THINGS,
  MAX_THING_SPEED, MAX_THING_STATE_BYTES, MAX_VISITOR_BODY_BYTES, MAX_VISITOR_THINGS, PAST_GAP_MS, PLACE_BYTES, SPEED_BYTES,
  MAX_LOGS_A_SECOND, MAX_MESH_TRIANGLES, MAX_MESH_VERTICES, MAX_MESSAGES_A_SECOND, MAX_NUMBER, MAX_PATCH_BYTES, MAX_SENDS_A_SECOND, MAX_SEND_BYTES,
  MAX_MESH_BYTES,
  MAX_BELT_SPEED, MAX_PUSHES_A_SECOND, MAX_PUSH_SPEED,
  MAX_SEND_BYTES_A_SECOND, MAX_SHARE_NAMES, MAX_BUFFER_COUNT, MAX_COMPUTE_STEPS, EMIT_WORK, MAX_EMITS, MAX_EMIT_PARAMS, MAX_ONCE_WAITING, MAX_STEP_WRITES, computeWorkOf, MAX_STATE_ATTRS, MAX_STATE_BYTES, MAX_TAKES_A_SECOND, MAX_TEXT_CHARS, MAX_UNIFORM_COUNT, OBJ, OBJ_ALL_FLAGS, PLAYER_HEADROOM, SHADOW,
  SHARE_BYTES_A_SECOND, SHARE_GAP_MS, SHARE_SLACK_MS, TEX_CHANNELS,
  FETCH_METHODS, FORBIDDEN_HEADERS, FORBIDDEN_HEADER_STARTS, HEADER_NAME, MAX_FETCHED_BYTES, MAX_FETCHED_URL_BYTES, MAX_FETCHES_A_MINUTE, MAX_FETCHES_WAITING,
  MAX_FETCH_BODY_BYTES, MAX_FETCH_HEADER_BYTES, MAX_FETCH_HEADERS, MAX_URL_CHARS,
  MAX_STORE_BYTES, MAX_STORE_KEY_CHARS, MAX_STORE_MESSAGE_BYTES, MAX_STORE_VALUE_BYTES, STORE_BYTES_A_SECOND, STORE_ENTRY_BYTES, STORE_GAP_MS, TEX_TEXEL_BYTES, TICK, UNI_SIZE, WORLD_NUMBERS,
  MAX_POINTERS_A_SECOND, PANEL_EVENT, PANEL_KINDS, PANEL_LIMITS,
} from './wire';
import { panelValue } from './panelRules';
import type {
  Attr, ComputeStep, Down, Failure, Fetched, FromGate, Held, Item, LightKind, LimitName, MatType, Near, NetDown, NetUp, NodeTable, ObjKind, PlacedMesh, RawMesh, Refused,
  ReportKind, Rgb, Role, State, TableUse, TexFormat, ThingWord, ToGate, Tone, UniType, Up, Wrap, Filter,
  PanelChange, PanelEventType, PanelKind, PanelNode, PanelTick,
} from './wire';

/** What the gate needs of ./ops.ts. */
export interface Ops {
  OPS: Readonly<Record<string, { r?: 'tex' | 'uni' | 'buf' }>>;
  checkTable(table: unknown, limits: { nodes: number; nodeCost: number; sampledWork?: number }, alive: (kind: 'tex' | 'uni' | 'buf', id: number) => boolean, use: TableUse, array?: (id: number) => boolean): string | null;
  tableTextures(table: NodeTable): number[];
  /** The buffers a checked table reads, and those it reads at another element than its own. Without it there are no compute steps. */
  tableBuffers?(table: NodeTable): { reads: number[]; elsewhere: number[] };
  /** What a checked table costs. With it, the tables of one material are held against `nodeCost` together. */
  tableCost?(table: NodeTable, sampled?: { work: number }): number;
  /**
   * The rule a block's outside mesh is held to (`mv_mesh::place`), with the limits of whoever runs
   * this gate: a visitor's at a page (./rule.ts), a host's in a host's check. `bytes` lies over the
   * whole buffer as it came; `size` is the block's box, three whole numbers from 1 to `MAX_BOX_SIDE`,
   * which the gate has checked. A mesh that breaks the rule is no error: the answer says which.
   * The bytes of an answer may lie over any memory, also over the buffer that was handed in: the
   * gate copies them to a buffer of their own unless they already fill one that is not the mesh's.
   */
  place(vertices: number, triangles: number, bytes: Uint8Array, size: [number, number, number]): Placing;
  /**
   * PhysX's two files (the wire's rule 14): its JavaScript module as UTF-8, and its WebAssembly. Asked
   * once for the whole gate, when the first sandbox asks, and again only after it failed. The gate sends
   * each sandbox copies and keeps what this gave. Without it every sandbox that asks is told there are none.
   */
  physics?(): Promise<{ glue: Uint8Array; wasm: Uint8Array }>;
}

/**
 * The checked records in `bytes` keep the centre-of-floor origin. The six values of `reach`
 * give the minimum and maximum coordinates relative to the block's lowest corner.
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
/** What the two buckets of the store's pace hold when full (the wire, at `STORE_GAP_MS`). */
const STORE_BUCKET = 1 + SHARE_SLACK_MS / STORE_GAP_MS;
const STORE_BYTES_BUCKET = MAX_STORE_MESSAGE_BYTES + (STORE_BYTES_A_SECOND * SHARE_SLACK_MS) / 1000;
/** What the bucket of the history's pace holds when full (the wire, at `PAST_GAP_MS`). */
const PAST_BUCKET = 1 + SHARE_SLACK_MS / PAST_GAP_MS;
/** The highest whole number of 32 bits: an epoch, a turn, a round, a shape. */
const U32 = 2 ** 32 - 1;
/** The range a texture's repeat and offset are clamped to. The wire names none. */
const TEX_PLACE = 10_000;
const SHADOW_SIDES = [256, 512, 1024, 2048];

/** Why a sandbox is ended. */
class Breach extends Error {
  // A field written out, as every one here: Node takes the types off this file, at a host and in the tests, and knows no fields among parameters.
  readonly why: 'protocol' | 'flood' | 'clock';
  constructor(why: 'protocol' | 'flood' | 'clock', message: string) {
    super(message);
    this.why = why;
  }
}
const breach = (message: string) => new Breach('protocol', message);

/** Why an item or a state is dropped while the sandbox goes on. */
class Dropped extends Error {
  readonly kind: ReportKind;
  readonly about: number;
  constructor(kind: ReportKind, about: number, message: string) {
    super(message);
    this.kind = kind;
    this.about = about;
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

/** What one key of a host half's store counts toward `MAX_STORE_BYTES`: its bytes, its value's and `STORE_ENTRY_BYTES` (the wire, at `MAX_STORE_KEY_CHARS`). */
export function storeEntryBytes(key: string, json: string): number {
  return Math.max(0, utf8Bytes(key, Infinity)) + Math.max(0, utf8Bytes(json, Infinity)) + STORE_ENTRY_BYTES;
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
/** One list of a compute item as it was checked: its steps, the work of the list and of those checked before it, the buffers it touches, and why it was refused, if it was. */
interface CheckedSteps { list: ComputeStep[]; work: number; touched: number[]; refused: string | null }
type ComputeItem = Extract<Item, { k: 'compute' }>;
type EmitItem = Extract<Item, { k: 'emit' }>;
/** An emitter held: what each of its emits carries (vec4s), the most a picture starts, what it keeps of every picture's work, the buffers its spawn writes and those it writes or reads. */
interface EmitterInfo { params: number; births: number; work: number; writes: number[]; bufs: number[] }
interface GeomInfo {
  bytes: number;
  attrs: Map<string, AttrInfo>;
  /** How many instances its per-instance attributes hold, 0 if it has none, and whether `instanceMatrix` is among them as 16 floats. */
  instances: number;
  matrices: boolean;
  /** What is drawn of it: indices, or vertices without an index, within its range. */
  drawn: number;
}
interface MatInfo { type: MatType; texs: number[]; unis: number[]; bufs: number[] }
interface ObjInfo { slot: number; geom: number; mat: number; kind: ObjKind; count: number; triangles: number; env: boolean; solids: number; solidTriangles: number }
interface UniInfo { type: UniType; count: number; floats: number }

type Dropable = Extract<Item, { k: 'drop' }>['what'];
/** What the gate keeps of a panel: its slot, and of each node its kind, its handlers and the characters of its text. */
interface PanelInfo { slot: number; nodes: Map<number, { kind: PanelKind; e: number; text: number }>; text: number }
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
  passes: Map<number, string>;
  texs: Map<number, { cost: number; layers?: number }>;
  unis: Map<number, UniInfo>;
  /** Storage buffers, as uniforms are held. */
  bufs: Map<number, UniInfo>;
  mats: Map<number, MatInfo>;
  objs: Map<number, ObjInfo>;
  lights: Map<number, { slot: number; shadow: boolean }>;
  sounds: Map<number, number>;
  voices: Map<number, number>;
  /** The actions that are there, by id. */
  acts: Set<number>;
  /** Who holds each slot: an object, a light or a panel. */
  slots: Map<number, { light: boolean; id: number; panel?: true }>;
  held: Held;
  shadows: number;
  envs: number;
  /** The world as it was last handed on, and the textures and uniforms its tables read. */
  world: World | null;
  worldTexs: number[];
  worldUnis: number[];
  /** The buffers the every-picture compute steps last handed on read or write; empty for none. */
  computeBufs: number[];
  /** What the every-picture compute steps last handed on cost of one picture's work. */
  stepsWork: number;
  /** Steps to run once that were let go, as said. */
  onceTold: Pace;
  /** The emitters held, by id, and what they keep of every picture's work together. */
  emitters: Map<number, EmitterInfo>;
  emitWork: number;
  /** Emits let go while they waited, as said. */
  emitTold: Pace;

  // What waits for the next batch.
  items: (Item | null)[];
  /** Where each waiting make is in `items`, by kind and id. */
  waiting: Map<string, number>;
  /** Where the compute items that wait are in `items`, oldest first: the last is the one `waiting` names. */
  computes: number[];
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
  /** What the store holds: the bytes each key counts (the wire, at `MAX_STORE_KEY_CHARS`), and all of them. */
  stored: Map<string, number>;
  storedBytes: number;
  /** What the two buckets of the store's pace hold, and when they were last filled up. */
  storeCount: number;
  storeBytes: number;
  storeAt: number;
  /** Outstanding local wallet requests and when the most recent ones started. */
  wallet: Set<number>;
  walletAt: number[];
  /** The requests to the web that wait for their answer, by id, and when the last `MAX_FETCHES_A_MINUTE` were asked, as a ring: the oldest is at `fetchNext`. */
  fetching: Set<number>;
  fetchAt: Float64Array;
  fetchNext: number;
  /** When the last `MAX_ACTS_A_SECOND` triggers went down, as a ring: the oldest is at `actNext`. */
  actAt: Float64Array;
  actNext: number;
  /** The panels held, by id (rule 13), the nodes and the characters of text of all of them, and the pointer's pace as a ring. */
  panels: Map<number, PanelInfo>;
  panelNodes: number;
  panelText: number;
  pointerAt: Float64Array;
  pointerNext: number;
  /** The drops of the channel. */
  netTold: Pace;

  // Shared things.
  /** The bytes of state this sandbox declared for a person and for each thing. Null until it has. */
  declared: { person: number; things: number[] } | null;
  /** The body in the newest answer of this visit, null for none. It is handed on with `tick`. */
  own: Uint8Array | null;
  /** How many claims may be made, and how many `past` sent, and when each was last filled up. */
  claims: number;
  claimAt: number;
  pasts: number;
  pastAt: number;
  /** The bytes of the history since it was last emptied. */
  pastBytes: number;
  /** What the other copies said since the last tick that was sent, by their number. */
  near: Map<number, Omit<Near, 'from'>>;

  // The outside.
  /** Whether this sandbox's `start` asked for its block's outside, and whether the answer is still to come or was taken. */
  outside: 'unasked' | 'owed' | 'taken';
  /** The milliseconds this sandbox has for an owed answer (`limits.outsideMs`, or 0 if that is no time), and until when it may come, by the gate's clock. */
  outsideMs: number;
  outsideBy: number;

  // Physics.
  /** Whether this sandbox asked for PhysX: it may once. */
  physics: boolean;
  /** The solids held (an instanced mesh's instances each), and their triangles. */
  solids: number;
  solidTriangles: number;
  /** When the last `MAX_PUSHES_A_SECOND` pushes were taken, as a ring: the oldest is at `pushNext`. */
  pushAt: Float64Array;
  pushNext: number;
  pushTold: Pace;
}

/**
 * The order of makes by what they need. A compute item ranks with the buffers, so that the calls of
 * world.compute() and the contents they read keep the order they wait in (`ordered` sorts stably,
 * `push`); it needs only textures, uniforms and buffers. So do an emitter and its emits, which a
 * sandbox sends after what the emitter's spawn uses and after the emitter.
 */
const RANK: Record<Item['k'], number> = { drop: 0, tex: 1, uni: 2, buf: 3, compute: 3, emitter: 3, emit: 3, geom: 4, sound: 5, mat: 6, obj: 7, panel: 7, panelset: 7, light: 8, voice: 9, world: 10, act: 11, leave: 12, push: 12 };
const DROP_ORDER: Dropable[] = ['act', 'voice', 'panel', 'obj', 'light', 'mat', 'emitter', 'sound', 'geom', 'tex', 'uni', 'buf'];
const MAT_TYPES: readonly MatType[] = ['standard', 'physical', 'basic', 'points', 'sprite', 'line'];
const OBJ_KINDS: readonly ObjKind[] = ['mesh', 'inst', 'points', 'line', 'segments', 'sprite'];
const LIGHT_KINDS: readonly LightKind[] = ['ambient', 'hemisphere', 'directional', 'point', 'spot'];
const TONES: readonly Tone[] = ['none', 'aces', 'agx', 'neutral', 'reinhard'];
const FORMATS: readonly TexFormat[] = ['rgba8', 'r8', 'rg8', 'rgba16f', 'rgba32f'];
const WRAPS: readonly Wrap[] = ['repeat', 'clamp', 'mirror'];
const FILTERS: readonly Filter[] = ['nearest', 'linear', 'mip'];
const UNI_TYPES: readonly UniType[] = ['float', 'vec2', 'vec3', 'vec4'];
const DROPABLE: readonly Dropable[] = ['geom', 'tex', 'uni', 'buf', 'mat', 'obj', 'light', 'sound', 'voice', 'act', 'emitter', 'panel'];
/** The key a waiting make is found by: kind and id (an emit's id is its emitter's), or the kind alone for the world, the compute steps and leaving, of which the newest is found (`push` may keep older compute items before it, at `computes`). */
const keyOf = (item: Exclude<Item, { k: 'drop' }>): string => item.k === 'world' || item.k === 'compute' || item.k === 'leave' || item.k === 'push' ? item.k : `${item.k}:${item.id}`;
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

  /** How many of its steps to run once each call of world.compute() gave to a compute item. */
  const callsOf = (item: ComputeItem): number[] => item.calls ?? (item.once.length > 0 ? [item.once.length] : []);

  function closeBitmap(item: Item | null | undefined): void {
    if (item && item.k === 'tex' && item.bitmap) item.bitmap.close();
  }

  /** The buffers a checked step reads or writes. */
  function bufsOf(step: ComputeStep): number[] {
    const bufs: number[] = [];
    for (const w of step.writes) for (const b of [w.buf, ...(ops.tableBuffers ? ops.tableBuffers(w.table).reads : [])]) if (!bufs.includes(b)) bufs.push(b);
    return bufs;
  }
  /**
   * Whether contents of a buffer that `once` reads or writes wait after `at`, where the newest compute
   * item waits: contents first given since then (those given again take the place of the ones that
   * wait, `push`). A compute item is always put last, so each item is looked at by the first compute
   * item after it alone, and the steps only when contents came.
   */
  function writtenAfter(h: Host, at: number, once: readonly ComputeStep[]): boolean {
    const ids = new Set<number>();
    for (let k = at + 1; k < h.items.length; k += 1) {
      const item = h.items[k];
      if (item && item.k === 'buf') ids.add(item.id);
    }
    return ids.size > 0 && once.some((step) => bufsOf(step).some((b) => ids.has(b)));
  }

  /**
   * Puts a make into the waiting batch. One of the same kind and id that still waits is replaced; one
   * that needs no other, a buffer's contents too, is replaced where it waits. So a call of
   * world.compute() that waits reads the newest contents its buffers were given before the page takes
   * the batch, also those a later frame of the program gave (while the page took no batch, as in a
   * hidden tab); what waits stays as small as what is held. Calls and the contents first given between
   * them keep their order (`ordered`): a call never joins one that waits before such contents.
   */
  function push(h: Host, item: Exclude<Item, { k: 'drop' }>): void {
    const key = keyOf(item);
    const at = h.waiting.get(key);
    h.dirty = true;
    if (h.states.length > 0) h.stale = true;
    if (at !== undefined) {
      const before = h.items[at];
      closeBitmap(before);
      // Steps to run once that wait are still run once, before the newer item. They join it, with what
      // each call gave (`calls`), while one picture's work and number of steps hold both and the steps
      // of every picture that run after them (the newer item's, or the waiting one's if the newer keeps
      // them, or else the steps there are), and no new contents of a buffer they use came since. Else the
      // waiting item stays where it is, with its steps of every picture, and the page runs of the two what
      // one picture holds, the older first. A waiting item with nothing to run once is replaced, and its
      // steps go on in the newer if that keeps them.
      let kept = false;
      if (item.k === 'compute' && before && before.k === 'compute') {
        const steps = item.steps ?? before.steps;
        if (before.once.length === 0) item = { ...item, steps };
        else {
          const once = before.once.concat(item.once);
          if (once.length <= MAX_COMPUTE_STEPS && computeWorkOf(once) + (steps === null ? h.stepsWork : computeWorkOf(steps)) + h.emitWork <= h.limits.computeWork && !writtenAfter(h, at, before.once)) item = { ...item, steps, once, calls: callsOf(before).concat(callsOf(item)) };
          else kept = true;
        }
      }
      // The emits of one emitter that wait are joined, in order, and the newest `MAX_EMITS` kept. The
      // joined item goes last, as a compute item does: an emit comes after the calls of world.compute()
      // made before it, and the page holds it behind those (./compute.ts).
      if (item.k === 'emit' && before && before.k === 'emit') item = joinEmits(h, before, item);
      // Pushes that wait are one push: what the page adds to the visitor is their sum.
      if (item.k === 'push' && before && before.k === 'push') item = { k: 'push', v: [before.v[0] + item.v[0], before.v[1] + item.v[1], before.v[2] + item.v[2]] };
      // A thing that needs no other keeps its place, so what needs it still comes after it.
      if (item.k === 'tex' || item.k === 'uni' || item.k === 'buf' || item.k === 'geom' || item.k === 'sound' || item.k === 'act' || item.k === 'push') {
        h.items[at] = item;
        return;
      }
      if (!kept) {
        h.items[at] = null;
        h.reorder = true;
        if (item.k === 'compute' && h.computes[h.computes.length - 1] === at) h.computes.pop();
      }
    }
    h.waiting.set(key, h.items.length);
    if (item.k === 'compute') h.computes.push(h.items.length);
    h.items.push(item);
    if (item.k === 'compute') trimOnce(h);
  }

  /** Lets the oldest compute items that wait go while more than `MAX_ONCE_WAITING` steps to run once wait in them, and says so at most once a second. Never the newest. */
  function trimOnce(h: Host): void {
    const once = (k: number): number => (h.items[h.computes[k]] as ComputeItem).once.length;
    let waiting = 0;
    for (let k = 0; k < h.computes.length; k += 1) waiting += once(k);
    let gone = 0;
    while (waiting > MAX_ONCE_WAITING && h.computes.length > 1) {
      waiting -= once(0);
      gone += once(0);
      letComputeGo(h, 0);
    }
    if (gone > 0) onceGone(h, gone, `the oldest first, as more than ${MAX_ONCE_WAITING} waited for the page`);
  }

  /** Lets go of the compute item that waits `k`th, not the newest. Its steps of every picture, if it has its own, go on in the next if that keeps the steps there are. */
  function letComputeGo(h: Host, k: number): void {
    const item = h.items[h.computes[k]] as ComputeItem;
    const at = h.computes[k + 1];
    const next = h.items[at] as ComputeItem;
    if (item.steps !== null && next.steps === null) h.items[at] = { ...next, steps: item.steps };
    h.items[h.computes[k]] = null;
    h.computes.splice(k, 1);
  }

  /** Says, at most once a second, that steps to run once were let go before the page took them, and how many more were since it was last said. */
  function onceGone(h: Host, gone: number, why: string): void {
    const pace = h.onceTold, at = now();
    if (at - pace.at < 1000) {
      pace.since += gone;
      return;
    }
    const more = pace.since > 0 ? ` (and ${pace.since} more since the last report)` : '';
    report(h, 'material-refused', 0, `${gone} compute step${gone === 1 ? '' : 's'} to run once ${gone === 1 ? 'was' : 'were'} let go: ${why}${more}`);
    pace.at = at;
    pace.since = 0;
  }

  /**
   * Two emit items of one emitter as one, the older first, with the newest `MAX_EMITS` emits of the two.
   * Those let go are said, at most once a second. The older is the one joined into: its numbers lie in
   * room for `MAX_EMITS` emits, made the first time it is joined, so a flood of small emits copies only
   * what comes, and `v` is a view of the emits there are.
   */
  function joinEmits(h: Host, older: EmitItem, newer: EmitItem): EmitItem {
    const size = (h.emitters.get(newer.id)?.params ?? 0) * 4;
    let room: Float32Array;
    if (older.v.buffer.byteLength < MAX_EMITS * size * 4) {
      room = new Float32Array(MAX_EMITS * size);
      room.set(older.v);
    } else room = new Float32Array(older.v.buffer as ArrayBuffer);
    const n = older.n;
    // The oldest go first: of the older item, and of the newer only if it alone has more than fit.
    const gone = Math.max(0, n.length + newer.n.length - MAX_EMITS);
    const ofOlder = Math.min(gone, n.length), ofNewer = gone - ofOlder;
    if (ofOlder > 0) {
      room.copyWithin(0, ofOlder * size, n.length * size);
      n.splice(0, ofOlder);
    }
    room.set(newer.v.subarray(ofNewer * size), n.length * size);
    for (let e = ofNewer; e < newer.n.length; e += 1) n.push(newer.n[e]);
    if (gone > 0) emitsGone(h, newer.id, gone);
    return { k: 'emit', id: newer.id, n, v: room.subarray(0, n.length * size) };
  }

  /** Says, at most once a second, that emits were let go while they waited for the page, and how many more were since it was last said. */
  function emitsGone(h: Host, emitter: number, gone: number): void {
    const pace = h.emitTold, at = now();
    if (at - pace.at < 1000) {
      pace.since += gone;
      return;
    }
    const more = pace.since > 0 ? ` (and ${pace.since} more since the last report)` : '';
    report(h, 'material-refused', emitter, `${gone} emit${gone === 1 ? '' : 's'} of emitter ${emitter} ${gone === 1 ? 'was' : 'were'} let go, the oldest first: more than ${MAX_EMITS} of one emitter waited for the page${more}`);
    pace.at = at;
    pace.since = 0;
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
    // A stable sort: a buffer's contents and the calls of world.compute() keep the order they wait in (RANK).
    makes.sort((a, b) => RANK[a.k] - RANK[b.k]);
    for (const item of makes) out.push(item);
    return out;
  }

  /** Keeps the waiting list from growing without end while the page takes no batch (a hidden tab draws no frames). */
  function compact(h: Host): void {
    if (h.items.length < 4096) return;
    const alive = h.geoms.size + h.texs.size + h.unis.size + h.bufs.size + h.mats.size + h.objs.size + h.lights.size + h.sounds.size + h.voices.size + h.acts.size + h.emitters.size;
    if (h.items.length < 4 * (alive + 64)) return;
    h.items = ordered(h);
    h.reorder = false;
    h.waiting.clear();
    h.computes = [];
    h.items.forEach((item, at) => {
      if (item && item.k !== 'drop') h.waiting.set(keyOf(item), at);
      if (item && item.k === 'compute') h.computes.push(at);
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
      h.solids -= obj.solids;
      h.solidTriangles -= obj.solidTriangles;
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
    if (what === 'panel') {
      const panel = h.panels.get(thing);
      if (!panel) return;
      h.panels.delete(thing);
      h.slots.delete(panel.slot);
      h.held.objects -= 1;
      h.panelNodes -= panel.nodes.size;
      h.panelText -= panel.text;
      // Its changes that wait go with it.
      const at = h.waiting.get(`panelset:${thing}`);
      if (at !== undefined) {
        h.items[at] = null;
        h.waiting.delete(`panelset:${thing}`);
      }
      return note();
    }
    if (what === 'act') {
      if (!h.acts.delete(thing)) return;
      return note();
    }
    if (what === 'emitter') {
      const emitter = h.emitters.get(thing);
      if (!emitter) return;
      h.emitters.delete(thing);
      h.emitWork -= emitter.work;
      // Its emits that wait go with it, without a word: nothing is left to start them.
      const at = h.waiting.get(`emit:${thing}`);
      if (at !== undefined) {
        h.items[at] = null;
        h.waiting.delete(`emit:${thing}`);
      }
      return note();
    }
    if (what === 'sound') {
      const sound = h.sounds.get(thing);
      if (sound === undefined) return;
      for (const [voice, of] of h.voices) if (of === thing) drop(h, 'voice', voice, out);
      h.sounds.delete(thing);
      h.held.bytes -= sound;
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
    if (what === 'buf') {
      if (!h.bufs.has(thing)) return;
      for (const [mat, info] of h.mats) if (info.bufs.includes(thing)) drop(h, 'mat', mat, out);
      for (const [emitter, info] of h.emitters) {
        if (!info.bufs.includes(thing)) continue;
        drop(h, 'emitter', emitter, out);
        report(h, 'material-refused', emitter, `emitter ${emitter} writes or reads buffer ${thing}, which was dropped, and is gone with it`);
      }
      // The calls that wait and use it are not run, and that is said; the steps of every picture that use it go, all of them.
      // An item that waits before the newest and is left with nothing to run once goes too.
      let gone = 0;
      for (let k = 0; k < h.computes.length;) {
        const at = h.computes[k];
        const waiting = h.items[at] as ComputeItem;
        const once: ComputeStep[] = [];
        const calls: number[] = [];
        let from = 0;
        for (const size of callsOf(waiting)) {
          const call = waiting.once.slice(from, from + size);
          from += size;
          if (call.some((step) => touches(step, thing))) gone += size;
          else { once.push(...call); calls.push(size); }
        }
        const steps = waiting.steps !== null && waiting.steps.some((step) => touches(step, thing)) ? [] : waiting.steps;
        if (once.length !== waiting.once.length || steps !== waiting.steps) h.items[at] = { ...waiting, once, steps, calls };
        if (once.length === 0 && k < h.computes.length - 1) letComputeGo(h, k);
        else k += 1;
      }
      if (gone > 0) onceGone(h, gone, `buffer ${thing}, which they use, was dropped before the page took them`);
      if (h.computeBufs.includes(thing)) {
        h.computeBufs = [];
        h.stepsWork = 0;
        push(h, { k: 'compute', steps: [], once: [] });
        report(h, 'material-refused', 0, `the compute steps read or write buffer ${thing}, which was dropped, and are gone with it`);
      }
      h.held.bytes -= THING_BYTES + (h.bufs.get(thing)?.floats ?? 0) * 4;
      h.bufs.delete(thing);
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
      h.held.bytes -= h.texs.get(thing)?.cost ?? 0;
      h.texs.delete(thing);
    } else {
      h.held.bytes -= THING_BYTES + (h.unis.get(thing)?.floats ?? 0) * 4;
      h.unis.delete(thing);
    }
    note();
  }

  /** Whether a checked compute step writes a buffer or reads it. */
  function touches(step: ComputeStep, buf: number): boolean {
    return step.writes.some((w) => w.buf === buf || (ops.tableBuffers !== undefined && ops.tableBuffers(w.table).reads.includes(buf)));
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
    // The objects that already wear the one it replaces must still be right with it, and within the solid triangles.
    let triangles = h.held.triangles;
    let solidTriangles = h.solidTriangles;
    const users: [ObjInfo, number][] = [];
    if (old) {
      for (const obj of h.objs.values()) {
        if (obj.geom !== thing) continue;
        if (obj.kind === 'inst' && (!info.matrices || obj.count > info.instances)) throw amiss(thing, `geometry ${thing} was sent again with fewer instances than an object draws of it`);
        const drawn = trianglesOf(obj.kind, info.drawn, obj.count);
        triangles += drawn - obj.triangles;
        if (obj.solids > 0) solidTriangles += drawn - obj.solidTriangles;
        users.push([obj, drawn]);
      }
      if (solidTriangles > h.limits.solidTriangles) throw over(thing, `geometry ${thing} sent again would make ${solidTriangles} solid triangles, over the limit of ${h.limits.solidTriangles}`);
    }
    for (const [obj, drawn] of users) {
      obj.triangles = drawn;
      if (obj.solids > 0) obj.solidTriangles = drawn;
    }
    h.held.triangles = triangles;
    h.solidTriangles = solidTriangles;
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
      const layers = raw.layers === undefined ? undefined : whole(raw.layers, 'texture layer count', 1, 256);
      const old = h.texs.get(thing);
      if (old && old.layers !== layers) throw amiss(thing, 'drop a texture before changing its layer count');
      if (layers && bitmap) throw amiss(thing, 'a texture array takes typed pixel data');
      const pixels = w * height * (layers ?? 1);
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
        if (!(data instanceof kind) || data.length !== pixels * TEX_CHANNELS[format]) {
          throw amiss(thing, `texture ${thing}: ${w} x ${height} of ${format} is ${pixels * TEX_CHANNELS[format]} numbers of its kind, and ${data.length} came`);
        }
      }
      const cost = THING_BYTES + Math.ceil((pixels * TEX_TEXEL_BYTES[format] * 4) / 3);
      const bytes = h.held.bytes - (h.texs.get(thing)?.cost ?? 0) + cost;
      if (bytes > h.limits.bytes) throw over(thing, `texture ${thing} of ${cost} bytes would make ${bytes} bytes held, over the limit of ${h.limits.bytes}`);
      h.held.bytes = bytes;
      h.texs.set(thing, { cost, layers });
      push(h, { k: 'tex', id: thing, w, h: height, ...(layers ? { layers } : {}), format, data: data && tight(data), bitmap, wrap, filter, mips, aniso, srgb, flip, repeat, offset });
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

  function takeBuf(h: Host, raw: Record<string, unknown>): void {
    const thing = id(raw.id, 'a buffer\'s id');
    const type = oneOf(raw.type, 'a buffer\'s type', UNI_TYPES);
    const count = whole(raw.count, 'a buffer\'s count', 1, 2 ** 31);
    const value = typed<Float32Array>(raw.value, 'a buffer\'s value', [Float32Array]);
    if (count > MAX_BUFFER_COUNT) throw over(thing, `buffer ${thing} holds ${count} values, over the ${MAX_BUFFER_COUNT} a buffer may hold`);
    const floats = count * UNI_SIZE[type];
    if (value.length !== floats) throw amiss(thing, `buffer ${thing}: ${count} of ${type} is ${floats} numbers, and ${value.length} came`);
    const old = h.bufs.get(thing);
    if (old && (old.type !== type || old.count !== count)) throw amiss(thing, `buffer ${thing} was sent again as another type or count: drop it first`);
    if (!old) {
      if (h.bufs.size + 1 > h.limits.buffers) throw over(thing, `buffer ${thing} would be one more than the limit of ${h.limits.buffers}`);
      const bytes = h.held.bytes + THING_BYTES + floats * 4;
      if (bytes > h.limits.bytes) throw over(thing, `buffer ${thing} would make ${bytes} bytes held, over the limit of ${h.limits.bytes}`);
      h.held.bytes = bytes;
    }
    h.bufs.set(thing, { type, count, floats });
    push(h, { k: 'buf', id: thing, type, count, value: tight(value) });
  }

  /** Checks a node table. Why it is refused, or the textures, uniforms and buffers it reads. */
  // nodes.ts interns identical calls as one .toVar(). Only share the sampled charge for
  // direct color/depth swizzles of that result, never across stages or different inputs.
  function sameFragmentCall(a: NodeTable, b: NodeTable): boolean {
    const call = a.length - 2;
    if (call < 0 || a.length !== b.length) return false;
    for (const t of [a, b]) {
      if (t[call].o !== 'wgsl' || t[call + 1].o !== 'swizzle' || t[call + 1].a?.[0] !== call) return false;
    }
    for (let i = 0; i <= call; i++) {
      const x = a[i], y = b[i];
      if (i < call && x.o === 'wgsl') return false;
      if (x.o !== y.o || x.r !== y.r || x.s !== y.s || x.w !== y.w ||
          x.a?.join(',') !== y.a?.join(',') || x.v?.join(',') !== y.v?.join(',')) return false;
    }
    return true;
  }

  function table(h: Host, value: unknown, use: TableUse): string | { table: NodeTable; texs: number[]; unis: number[]; bufs: number[] } {
    const why = ops.checkTable(value, { nodes: h.limits.nodes, nodeCost: h.limits.nodeCost, sampledWork: h.limits.sampledWork }, (kind, thing) => (kind === 'tex' ? h.texs.has(thing) : kind === 'uni' ? h.unis.has(thing) : h.bufs.has(thing)), use, id => h.texs.get(id)?.layers !== undefined);
    if (why !== null) return cut(String(why));
    const checked = value as NodeTable;
    const unis: number[] = [], bufs: number[] = [];
    for (let at = 0; at < checked.length && at < h.limits.nodes; at += 1) {
      const entry = checked[at];
      if (typeof entry.r !== 'number' || !own(ops.OPS, entry.o)) continue;
      const kind = ops.OPS[entry.o].r;
      if (kind === 'uni' && !unis.includes(entry.r)) unis.push(entry.r);
      if (kind === 'buf' && !bufs.includes(entry.r)) bufs.push(entry.r);
    }
    return { table: checked, texs: ops.tableTextures(checked), unis, bufs };
  }

  /**
   * The compute steps. A list that breaks a rule is refused whole and none runs, so that what the
   * block draws never rests on half of its steps: each step's tables are `compute` tables that cost
   * `nodeCost` at most together (a step is one shader); it writes buffers that are there, each once,
   * and none of them is read by the step at another element than its own; its count is at most the
   * count of each buffer it writes; and the work of the list (count x (cost + 1) for each step, `once`
   * and the steps of every picture that run after it together, which run in one picture) is within
   * `computeWork`. The steps of every picture are the item's own, or with `null` those there are. Steps
   * to run once that break a rule are refused, and the item's own steps of every picture, if they keep
   * to the rules, are taken without them. Each step that passes is handed on with its `work`, by which
   * the page puts as many of the steps to run once that wait into one picture as hold together, with
   * the steps of every picture after them (./compute.ts). Items that come before the page takes a batch
   * are joined only as far as that holds (`push`).
   */
  function takeCompute(h: Host, raw: Record<string, unknown>): void {
    // The emitters held keep their work of every picture: the steps and the calls have what is left.
    const every = raw.steps === null ? null : checkSteps(h, raw.steps, 'steps', h.emitWork);
    if (every !== null && every.refused !== null) {
      report(h, 'material-refused', 0, `the compute steps are refused: ${every.refused}`);
      h.computeBufs = [];
      h.stepsWork = 0;
      push(h, { k: 'compute', steps: [], once: [] });
      return;
    }
    const once = checkSteps(h, raw.once, 'once', every === null ? h.emitWork + h.stepsWork : every.work);
    if (once.refused !== null) report(h, 'material-refused', 0, `the compute steps to run once are refused: ${once.refused}`);
    const ran = once.refused === null ? once.list : [];
    if (every !== null) {
      h.computeBufs = every.touched;
      h.stepsWork = every.work - h.emitWork;
    } else if (ran.length === 0) return;
    push(h, { k: 'compute', steps: every === null ? null : every.list, once: ran, calls: ran.length > 0 ? [ran.length] : [] });
  }

  /**
   * Checks the `steps` or the `once` of a compute item, or the spawn of an emitter, whose work adds to
   * `work`. A spawn's tables are `spawn` tables, and each of its elements costs `EMIT_WORK` more where
   * a step's costs 1 more: what the page adds to find the emit a particle is of.
   */
  function checkSteps(h: Host, given: unknown, which: 'steps' | 'once' | 'spawn', work: number): CheckedSteps {
    const use: TableUse = which === 'spawn' ? 'spawn' : 'compute';
    const extra = which === 'spawn' ? EMIT_WORK : 1;
    if (!Array.isArray(given)) throw breach(`the compute item's ${which} is not an array`);
    const list: ComputeStep[] = [];
    const touched: number[] = [];
    const done = (refused: string | null): CheckedSteps => ({ list, work, touched, refused });
    if (given.length > MAX_COMPUTE_STEPS) return done(`${given.length} steps in ${which}, more than ${MAX_COMPUTE_STEPS}`);
    for (let n = 0; n < given.length; n += 1) {
      const step = fields(given[n], 'a compute step', ['count', 'writes']);
      const what = which === 'spawn' ? 'its spawn' : `${which === 'once' ? 'step to run once' : 'step'} ${n + 1}`;
      const count = whole(step.count, 'a compute step\'s count', 1, 2 ** 31);
      if (!Array.isArray(step.writes)) throw breach('a compute step\'s writes are not an array');
      if (step.writes.length < 1 || step.writes.length > MAX_STEP_WRITES) return done(`${what} writes ${step.writes.length} buffers: from 1 to ${MAX_STEP_WRITES}`);
      const writes: ComputeStep['writes'] = [];
      const written: number[] = [];
      const elsewhere: number[] = [];
      let cost = 0;
      for (const one of step.writes) {
        const w = fields(one, 'a compute step\'s write', ['buf', 'table']);
        const buf = id(w.buf, 'the buffer a compute step writes');
        const info = h.bufs.get(buf);
        if (!info) return done(`${what} writes buffer ${buf}, which is not there`);
        if (written.includes(buf)) return done(`${what} writes buffer ${buf} twice`);
        if (count > info.count) return done(`${what} runs ${count} times and buffer ${buf} holds ${info.count}: a step runs at most as often as the smallest buffer it writes holds`);
        if (!ops.tableBuffers) return done('there are no compute steps here');
        const checked = table(h, w.table, use);
        if (typeof checked === 'string') return done(`${what}'s value for buffer ${buf} is refused: ${checked}`);
        cost += ops.tableCost ? ops.tableCost(checked.table) : 0;
        if (cost > h.limits.nodeCost) return done(`${what}'s tables cost ${cost} together, over the limit of ${h.limits.nodeCost}`);
        written.push(buf);
        for (const b of ops.tableBuffers(checked.table).elsewhere) if (!elsewhere.includes(b)) elsewhere.push(b);
        if (which === 'steps') for (const b of checked.bufs) if (!touched.includes(b)) touched.push(b);
        writes.push({ buf, table: checked.table });
      }
      const raced = written.find((b) => elsewhere.includes(b));
      if (raced !== undefined) return done(`${what} writes buffer ${raced} and reads it at another element than its own (instanceIndex): it is being written at the same time. Write into another buffer and read that in a later step`);
      work += count * (cost + extra);
      if (work > h.limits.computeWork) return done(which === 'spawn'
        ? `it would keep ${count * (cost + extra)} of every picture's work, ${count} births x (${cost} + ${extra}), and with the steps and the emitters held that is ${work}, over the limit of ${h.limits.computeWork}: fewer births, a cheaper spawn or cheaper steps`
        : `the compute steps would cost ${work} in one picture by ${what}, over the limit of ${h.limits.computeWork}${h.emitWork > 0 ? `, of which the emitters held keep ${h.emitWork}` : ''}: fewer elements or cheaper tables`);
      if (which === 'steps') for (const b of written) if (!touched.includes(b)) touched.push(b);
      list.push({ count, writes, work: count * (cost + extra) });
    }
    return done(null);
  }

  /**
   * An emitter. Its spawn is checked as a step is (`checkSteps`), with `spawn` tables, `births` times,
   * so that the rules of a step hold word for word: it writes buffers that are there, each once, only
   * at its own element, and reads none of them elsewhere. Besides: its capacity is at most what each
   * buffer it writes holds, its births at most its capacity; no `emitParam` of it reads past the
   * vec4s its emits carry; no buffer it writes is written by another emitter held; at most
   * `limits.emitters` are held; and what it keeps of every picture's work fits beside the steps of
   * every picture and the emitters held. One that breaks a rule is refused, reported, and not held.
   */
  function takeEmitter(h: Host, raw: Record<string, unknown>): void {
    const thing = id(raw.id, 'an emitter\'s id');
    const capacity = whole(raw.capacity, 'an emitter\'s capacity', 1, 2 ** 31);
    const births = whole(raw.births, 'an emitter\'s births', 1, 2 ** 31);
    const params = whole(raw.params, 'an emitter\'s params', 0, MAX_EMIT_PARAMS);
    if (record(raw.spawn, 'an emitter\'s spawn').count !== births) throw breach('an emitter\'s spawn does not run as many times as its births');
    const refused = (why: string) => new Dropped('material-refused', thing, cut(`emitter ${thing} is refused: ${why}`));
    if (h.emitters.has(thing)) throw refused('an emitter of this id is held: an emitter is sent once, and dropped before its id is given again');
    if (capacity > MAX_BUFFER_COUNT) throw refused(`its capacity is ${capacity}, over the ${MAX_BUFFER_COUNT} a buffer may hold`);
    if (births > capacity) throw refused(`it starts ${births} in a picture and has ${capacity} slots`);
    if (h.emitters.size + 1 > h.limits.emitters) throw over(thing, `emitter ${thing} would be one more than the limit of ${h.limits.emitters}`);
    const checked = checkSteps(h, [raw.spawn], 'spawn', h.stepsWork + h.emitWork);
    if (checked.refused !== null) throw refused(checked.refused);
    const spawn = checked.list[0];
    for (const w of spawn.writes) {
      const held = h.bufs.get(w.buf)?.count ?? 0;
      if (capacity > held) throw refused(`it has ${capacity} slots and buffer ${w.buf}, which its spawn writes, holds ${held}`);
      for (const [other, info] of h.emitters) if (info.writes.includes(w.buf)) throw refused(`its spawn writes buffer ${w.buf}, which emitter ${other} writes: a buffer is written by one emitter at most`);
      for (const entry of w.table) if (entry.o === 'emitParam' && entry.v !== undefined && entry.v[0] >= params) throw refused(`its spawn reads vec4 ${entry.v[0]} of what an emit carries, and its emits carry ${params}`);
    }
    const work = spawn.work ?? 0;
    h.emitters.set(thing, { params, births, work, writes: spawn.writes.map((w) => w.buf), bufs: bufsOf(spawn) });
    h.emitWork += work;
    push(h, { k: 'emitter', id: thing, capacity, births, params, spawn });
  }

  /** 1e30 as a float holds it, a little more: what a sandbox that cut a number to 1e30 sends, which is not past it. */
  const FAR = Math.fround(1e30);

  /**
   * The emits of an emitter: 1 to `MAX_EMITS` counts, each whole, and `params` x 4 numbers for each.
   * A count over the emitter's births is cut to them, and a number that is none or is past +-1e30 is
   * brought in; both are reported as `clamped`. Emits of an emitter that is not held are let go
   * without a word: they raced its drop, or it was refused.
   */
  function takeEmit(h: Host, raw: Record<string, unknown>): void {
    const thing = id(raw.id, 'an emit\'s emitter');
    const given = raw.n;
    if (!Array.isArray(given) || given.length < 1 || given.length > MAX_EMITS) throw breach(`an emit's counts are not an array of 1 to ${MAX_EMITS}`);
    const v = typed<Float32Array>(raw.v, 'an emit\'s numbers', [Float32Array]);
    const n: number[] = [];
    for (let e = 0; e < given.length; e += 1) n.push(whole(given[e], 'an emit\'s count', 1, 2 ** 31));
    const emitter = h.emitters.get(thing);
    if (!emitter) return;
    if (v.length !== n.length * emitter.params * 4) throw breach(`an emit of emitter ${thing} has ${v.length} numbers, and ${n.length} emits of ${emitter.params} vec4s are ${n.length * emitter.params * 4}`);
    const said: string[] = [];
    let longer = 0;
    for (let e = 0; e < n.length; e += 1) if (n[e] > emitter.births) { n[e] = emitter.births; longer += 1; }
    if (longer > 0) said.push(`${longer} count${longer === 1 ? ' was' : 's were'} cut to its births, ${emitter.births}`);
    const numbers = tight(v);
    let none = 0, far = 0;
    for (let k = 0; k < numbers.length; k += 1) {
      const x = numbers[k];
      if (x !== x || x === Infinity || x === -Infinity) { numbers[k] = 0; none += 1; }
      else if (x > FAR || x < -FAR) { numbers[k] = x > 0 ? FAR : -FAR; far += 1; }
    }
    if (none > 0) said.push(`${none} number${none === 1 ? ' was' : 's were'} no finite number and ${none === 1 ? 'is' : 'are'} 0`);
    if (far > 0) said.push(`${far} number${far === 1 ? ' was' : 's were'} past +-1e30 and ${far === 1 ? 'is' : 'are'} held to it`);
    if (said.length > 0) report(h, 'clamped', thing, `the emits of emitter ${thing}: ${said.join('; ')}`);
    push(h, { k: 'emit', id: thing, n, v: numbers });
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
    const bufs: number[] = [];
    let refused: string | null = null;
    for (const [key, value] of keyed(raw.maps, 'a material\'s maps', (key) => MAT_MAPS[type].includes(key), 16)) {
      const tex = id(value, 'a material\'s map');
      if (!h.texs.has(tex)) refused ??= `its ${key} names texture ${tex}, which is not there`;
      maps[key] = tex;
      if (!texs.includes(tex)) texs.push(tex);
    }
    const nodes: Record<string, NodeTable> = {};
    const sampled = { work: 0 };
    // A material is compiled as one shader: what its tables cost is held against the limit together.
    let cost = 0;
    for (const [key, value] of keyed(raw.nodes, 'a material\'s nodes', (key) => MAT_NODES[type].includes(key), 16)) {
      if (refused) break;
      const checked = table(h, value, 'surface');
      if (typeof checked === 'string') {
        refused = `its ${key} is refused: ${checked}`;
        break;
      }
      const other = key === 'colorNode' ? nodes.depthNode : key === 'depthNode' ? nodes.colorNode : undefined;
      const charge = other && sameFragmentCall(checked.table, other) ? { work: 0 } : sampled;
      cost += ops.tableCost ? ops.tableCost(checked.table, charge) : 0;
      if (sampled.work > h.limits.sampledWork) {
        refused = `its sampled WGSL calls cost ${sampled.work} together, over the limit of ${h.limits.sampledWork}`;
        break;
      }
      if (cost > h.limits.nodeCost) {
        refused = `its node tables cost ${cost} together by ${key}, over the limit of ${h.limits.nodeCost}: use fewer texture reads and noises`;
        break;
      }
      nodes[key] = checked.table;
      for (const tex of checked.texs) if (!texs.includes(tex)) texs.push(tex);
      for (const uni of checked.unis) if (!unis.includes(uni)) unis.push(uni);
      for (const buf of checked.bufs) if (!bufs.includes(buf)) bufs.push(buf);
    }
    // A slot stays allocated through material replacements until the visit ends. Reserve
    // RGBA8 and depth32 at its largest size before the renderer can allocate either.
    const passes = new Map<number, string>();
    let reserved = 0;
    for (const table of Object.values(nodes)) for (const entry of table) {
      if (entry.o !== 'passDepth' && entry.o !== 'passColor') continue;
      const [slot, side] = entry.v!;
      const key = JSON.stringify([entry.o, entry.v]);
      const first = h.passes.get(slot) ?? passes.get(slot);
      if (first && first !== key) refused ??= `conflicting settings for pass ${slot}`;
      if (!first) reserved += 8 * (side || 2048) ** 2;
      passes.set(slot, key);
    }
    if (reserved + h.held.bytes > h.limits.bytes) refused ??= 'render passes exceed the memory limit';
    const reads = texs.length + passes.size;
    if (reads > h.limits.materialTextures) refused ??= `it reads ${reads} textures, over the limit of ${h.limits.materialTextures}`;

    const old = h.mats.get(thing);
    if (h.role === 'host') throw over(thing, `material ${thing}: the host's copy of a program draws nothing`);
    if (old && old.type !== type) {
      for (const obj of h.objs.values()) {
        if (obj.mat === thing && (!WEARS[obj.kind].includes(type) || (obj.env && type !== 'basic'))) throw amiss(thing, `material ${thing} was sent again as a type an object that wears it cannot wear`);
      }
    }
    if (!old) h.held.materials += 1;
    if (refused) {
      // Still a material, so what wears it is drawn: plain magenta, as the wire says of a refused one.
      report(h, 'material-refused', thing, `material ${thing}: ${refused}`);
      h.mats.set(thing, { type, texs: [], unis: [], bufs: [] });
      push(h, { k: 'mat', id: thing, name, type, num: {}, colors: { color: [1, 0, 1] }, flags: 0, maps: {}, nodes: {} });
      return;
    }
    h.held.bytes += reserved;
    for (const [slot, key] of passes) h.passes.set(slot, key);
    h.mats.set(thing, { type, texs, unis, bufs });
    push(h, { k: 'mat', id: thing, name, type, num, colors, flags, maps, nodes });
  }

  /** A slot that this thing may take: whole, and held by nothing else. */
  function slotFor(h: Host, value: unknown, light: boolean, thing: number, panel = false): number {
    const slot = whole(value, 'a slot', 0, MAX_ID);
    const holder = h.slots.get(slot);
    if (holder && (holder.light !== light || holder.id !== thing || (holder.panel === true) !== panel)) {
      throw amiss(thing, `slot ${slot} is held by ${holder.panel ? 'panel' : holder.light ? 'light' : 'object'} ${holder.id}`);
    }
    return slot;
  }

  function takeObj(h: Host, raw: Record<string, unknown>): void {
    const thing = id(raw.id, 'an object\'s id');
    const name = text(raw.name, 'an object\'s name');
    const kind = oneOf(raw.kind, 'an object\'s kind', OBJ_KINDS);
    const geom = whole(raw.geom, 'an object\'s geometry', 0, MAX_ID);
    const mat = id(raw.mat, 'an object\'s material');
    let flags = whole(raw.flags, 'an object\'s flags', 0, OBJ_ALL_FLAGS);
    const belted = raw.belt === null ? null : tuple(raw.belt, 'an object\'s belt', 3).map((speed) => number(speed, 'an object\'s belt'));
    const slot = slotFor(h, raw.slot, false, thing);
    const pass = raw.pass === undefined ? 0 : whole(raw.pass, 'render pass', 1, 2);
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
    const instances = h.held.instances - (old && old.kind === 'inst' ? old.count : 0) + (kind === 'inst' ? count : 0);
    const total = h.held.triangles - (old ? old.triangles : 0) + triangles;
    const envs = h.envs - (old && old.env ? 1 : 0) + (env ? 1 : 0);
    if (envs > MAX_ENV_OBJECTS) throw over(thing, `object ${thing} would make ${envs} objects of the environment, over the ${MAX_ENV_OBJECTS} it may have`);

    // Rule 13: whether it stands in the way of people. One that may not is drawn all the same, and passable.
    let solids = 0;
    let solidTriangles = 0;
    if ((flags & OBJ.SOLID) !== 0) {
      const stands = h.solids - (old ? old.solids : 0) + (kind === 'inst' ? count : 1);
      const standing = h.solidTriangles - (old ? old.solidTriangles : 0) + triangles;
      if ((kind !== 'mesh' && kind !== 'inst') || env) report(h, 'not-mirrored', thing, `object ${thing} is ${env ? 'part of the environment' : `a ${kind}`}, which nobody stands on: it is not solid`);
      else if (stands > h.limits.solids) report(h, 'limit', thing, `object ${thing} would make ${stands} solids, over the limit of ${h.limits.solids}: it is drawn and passable`);
      else if (standing > h.limits.solidTriangles) report(h, 'limit', thing, `object ${thing} would make ${standing} solid triangles, over the limit of ${h.limits.solidTriangles}: it is drawn and passable`);
      else {
        solids = kind === 'inst' ? count : 1;
        solidTriangles = triangles;
      }
      if (solids === 0) flags &= ~OBJ.SOLID;
    }
    const belt: [number, number, number] | null = belted === null || solids === 0
      ? null
      : [0, 1, 2].map((axis) => clamp(h, belted[axis], -MAX_BELT_SPEED, MAX_BELT_SPEED, 0, thing, `object ${thing}'s belt`)) as [number, number, number];

    if (old) h.slots.delete(old.slot);
    else h.held.objects += 1;
    h.slots.set(slot, { light: false, id: thing });
    h.held.instances = instances;
    h.held.triangles = total;
    h.envs = envs;
    h.solids += solids - (old ? old.solids : 0);
    h.solidTriangles += solidTriangles - (old ? old.solidTriangles : 0);
    h.objs.set(thing, { slot, geom, mat, kind, count, triangles, env, solids, solidTriangles });
    push(h, { k: 'obj', id: thing, name, kind, geom, mat, slot, flags, order, ...(pass ? {pass} : {}), count, belt });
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
    if (!old && h.held.lights + 1 > h.limits.lights) throw over(thing, `light ${thing} would be one more than the limit of ${h.limits.lights}`);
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
    const doors = takeDoors(h, raw.doors);
    h.world = { k: 'world', num, tone, fog, background, envBackground, backgroundNode, env, post, doors };
    h.worldTexs = texs;
    h.worldUnis = unis;
    push(h, h.world);
  }

  /** The doors of a `world` item (rule 12): each in its wall and on the ground, and where it leads inside the box. */
  function takeDoors(h: Host, value: unknown): number[] {
    if (!Array.isArray(value) || value.length % DOOR.LENGTH !== 0 || value.length > MAX_DOORS * DOOR.LENGTH) throw breach(`the world's doors are not ${DOOR.LENGTH} numbers for each of at most ${MAX_DOORS} doors`);
    const [sizeX, sizeY, sizeZ] = h.size;
    const doors: number[] = [];
    for (let at = 0; at < value.length; at += DOOR.LENGTH) {
      const door = at / DOOR.LENGTH;
      const what = `door ${door}'s`;
      const face = whole(value[at + DOOR.FACE], `${what} wall`, 0, 3);
      const wall = face < 2 ? sizeZ : sizeX;
      const width = clamp(h, value[at + DOOR.WIDTH], Math.min(MIN_DOOR_WIDTH, wall), wall, Math.min(MIN_DOOR_WIDTH, wall), door, `${what} width`);
      const height = clamp(h, value[at + DOOR.HEIGHT], Math.min(MIN_DOOR_HEIGHT, sizeY), Math.max(Math.min(MIN_DOOR_HEIGHT, sizeY), sizeY), MIN_DOOR_HEIGHT, door, `${what} height`);
      const along = clamp(h, value[at + DOOR.AT], -(wall - width) / 2, (wall - width) / 2, 0, door, `${what} place along its wall`);
      const x = clamp(h, value[at + DOOR.X], -sizeX / 2, sizeX / 2, 0, door, `${what} arrival along x`);
      const y = clamp(h, value[at + DOOR.Y], 0, Math.max(0, sizeY - PLAYER_HEADROOM), 0, door, `${what} arrival along y`);
      const z = clamp(h, value[at + DOOR.Z], -sizeZ / 2, sizeZ / 2, 0, door, `${what} arrival along z`);
      const yaw = number(value[at + DOOR.YAW], `${what} yaw`);
      doors.push(face, along, width, height, x, y, z, Number.isFinite(yaw) ? yaw % (2 * Math.PI) : 0);
    }
    return doors;
  }

  /** The visitor is to leave by a door (rule 12). Only a visitor's copy has anybody to put out. */
  function takeLeave(h: Host, raw: Record<string, unknown>): void {
    const door = whole(raw.door, 'the door to leave by', -1, MAX_DOORS - 1);
    if (h.role === 'host') throw breach('the host\'s copy asks for its visitor to leave, and it has none');
    push(h, { k: 'leave', door });
  }

  /** A push of the visitor (rule 14). What is a breach, what is dropped and what is brought in is written at the top of this file. */
  function takePush(h: Host, raw: Record<string, unknown>): void {
    if (h.role === 'host') throw breach('the host\'s copy pushes its visitor, and it has none');
    const given = tuple(raw.v, 'a push', 3).map((speed) => number(speed, 'a push'));
    if (!h.inside) return;
    const at = now();
    if (at - h.pushAt[h.pushNext] < 1000) return paced(h, h.pushTold, at, 'limit', `a push was dropped: more than ${MAX_PUSHES_A_SECOND} in a second`, 'pushes were dropped');
    h.pushAt[h.pushNext] = at;
    h.pushNext = (h.pushNext + 1) % h.pushAt.length;
    const v = given.map((speed, axis) => clamp(h, speed, -MAX_PUSH_SPEED, MAX_PUSH_SPEED, 0, 0, `a push's speed along ${'xyz'[axis]}`)) as [number, number, number];
    push(h, { k: 'push', v });
  }

  function takeSound(h: Host, raw: Record<string, unknown>): void {
    const thing = id(raw.id, 'a sound\'s id');
    const rate = clamp(h, raw.rate, 8_000, 96_000, 48_000, thing, `sound ${thing}'s rate`);
    if (!Array.isArray(raw.channels) || (raw.channels.length !== 1 && raw.channels.length !== 2)) throw breach('a sound has neither one channel nor two');
    const channels = raw.channels.map((channel) => typed<Float32Array>(channel, 'a sound\'s channel', [Float32Array]));
    if (channels.length === 2 && channels[0].length !== channels[1].length) throw amiss(thing, `sound ${thing}'s channels are of two lengths`);
    const cost = THING_BYTES + channels.length * channels[0].byteLength;
    const bytes = h.held.bytes - (h.sounds.get(thing) ?? 0) + cost;
    if (bytes > h.limits.bytes) throw over(thing, `sound ${thing} would make ${bytes} bytes held, over the limit of ${h.limits.bytes}`);
    h.held.bytes = bytes;
    h.sounds.set(thing, cost);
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

  // ---- panels (rule 13) ----

  /** A node's props: every key one its kind takes, every value as its rule says. The text's characters. */
  function panelProps(raw: unknown, kind: PanelKind, what: string): { v: Record<string, unknown>; text: number } {
    const v = record(raw, `${what}'s props`);
    let count = 0;
    for (const key in v) {
      if ((count += 1) > 128) throw breach(`${what} has more props than any kind takes`);
      const why = panelValue(kind, key, v[key]);
      if (why !== null) throw breach(`${what}: ${cut(why)}`);
    }
    return { v, text: typeof v.value === 'string' ? v.value.length : 0 };
  }

  function takePanel(h: Host, raw: Record<string, unknown>): void {
    if (h.role === 'host') throw breach('the host\'s sandbox sent a panel: nobody looks at it');
    const thing = id(raw.id, 'a panel\'s id');
    const slot = slotFor(h, raw.slot, false, thing, true);
    if (!Array.isArray(raw.nodes) || raw.nodes.length < 1) throw breach('a panel has no nodes');
    if (raw.nodes.length > PANEL_LIMITS.handles) throw breach(`a panel of more than ${PANEL_LIMITS.handles} nodes`);
    const nodes: PanelInfo['nodes'] = new Map();
    const depths = new Map<number, number>();
    let text = 0;
    for (let at = 0; at < raw.nodes.length; at += 1) {
      const node = fields(raw.nodes[at], 'a panel\'s node', ['h', 'n', 'p', 'v', 'e']);
      const handle = whole(node.h, 'a node\'s handle', 1, PANEL_LIMITS.handles);
      if (nodes.has(handle)) throw breach(`a panel has handle ${handle} twice`);
      const kind = oneOf(node.n, 'a node\'s kind', PANEL_KINDS);
      const parent = whole(node.p, 'a node\'s parent', 0, PANEL_LIMITS.handles);
      if ((at === 0) !== (kind === 'ui') || (at === 0) !== (parent === 0)) throw breach('a panel\'s first node is its ui, and only it');
      if (at > 0) {
        const holder = nodes.get(parent);
        if (!holder) throw breach('a panel\'s node comes before its parent');
        if (holder.kind !== 'ui' && holder.kind !== 'uiview') throw breach(`a ${holder.kind} holds a node`);
      }
      const depth = at === 0 ? 1 : depths.get(parent)! + 1;
      if (depth > PANEL_LIMITS.depth) throw breach(`a panel's nodes nest more than ${PANEL_LIMITS.depth} deep`);
      depths.set(handle, depth);
      const e = whole(node.e, 'a node\'s handlers', 0, 15);
      const props = panelProps(node.v, kind, `node ${handle}`);
      text += props.text;
      nodes.set(handle, { kind, e, text: props.text });
    }
    const old = h.panels.get(thing);
    if (!old && h.panels.size + 1 > PANEL_LIMITS.panels) throw over(thing, `panel ${thing} would be one more than the limit of ${PANEL_LIMITS.panels} panels`);
    const total = h.panelNodes - (old ? old.nodes.size : 0) + nodes.size;
    if (total > PANEL_LIMITS.nodes) throw over(thing, `panel ${thing} would make ${total} nodes of panels, over the limit of ${PANEL_LIMITS.nodes}`);
    const characters = h.panelText - (old ? old.text : 0) + text;
    if (characters > PANEL_LIMITS.text) throw over(thing, `panel ${thing} would make ${characters} characters of text in panels, over the limit of ${PANEL_LIMITS.text}`);
    if (old) h.slots.delete(old.slot);
    else h.held.objects += 1;
    h.slots.set(slot, { light: false, id: thing, panel: true });
    h.panels.set(thing, { slot, nodes, text });
    h.panelNodes = total;
    h.panelText = characters;
    // What changed of it and waits is in it now.
    const waiting = h.waiting.get(`panelset:${thing}`);
    if (waiting !== undefined) {
      h.items[waiting] = null;
      h.waiting.delete(`panelset:${thing}`);
    }
    push(h, { k: 'panel', id: thing, slot, nodes: raw.nodes as PanelNode[] });
  }

  function takePanelset(h: Host, raw: Record<string, unknown>): void {
    if (h.role === 'host') throw breach('the host\'s sandbox changed a panel: nobody looks at it');
    const thing = id(raw.id, 'a panel\'s id');
    if (!Array.isArray(raw.set)) throw breach('a panel\'s changes are no list');
    if (raw.set.length > PANEL_LIMITS.changes) throw breach(`a panel changed more than ${PANEL_LIMITS.changes} nodes at once`);
    const panel = h.panels.get(thing);
    if (!panel) throw amiss(thing, `panel ${thing} changed, and it is not there`);
    const set: PanelChange[] = [];
    let text = panel.text;
    const seen = new Map<number, { e: number; text: number }>();
    for (let at = 0; at < raw.set.length; at += 1) {
      const change = fields(raw.set[at], 'a node\'s change', ['h', 'v'], ['e']);
      const handle = whole(change.h, 'a node\'s handle', 1, PANEL_LIMITS.handles);
      const node = panel.nodes.get(handle);
      if (!node) throw amiss(thing, `panel ${thing} has no node ${handle}`);
      const props = panelProps(change.v, node.kind, `node ${handle}`);
      const before = seen.get(handle) ?? { e: node.e, text: node.text };
      const after = { e: change.e === undefined ? before.e : whole(change.e, 'a node\'s handlers', 0, 15), text: 'value' in props.v ? props.text : before.text };
      text += after.text - before.text;
      seen.set(handle, after);
      set.push(change as unknown as PanelChange);
    }
    const characters = h.panelText - panel.text + text;
    if (characters > PANEL_LIMITS.text) throw over(thing, `panel ${thing}'s text would make ${characters} characters in panels, over the limit of ${PANEL_LIMITS.text}`);
    for (const [handle, after] of seen) Object.assign(panel.nodes.get(handle)!, after);
    h.panelText = characters;
    panel.text = text;
    // Changes of a panel that still waits whole go into it; changes that wait are joined with these, the later winning.
    const whole_ = h.waiting.get(`panel:${thing}`);
    const made = whole_ === undefined ? null : h.items[whole_];
    if (made && made.k === 'panel') {
      const byHandle = new Map(made.nodes.map((node) => [node.h, node]));
      for (const change of set) {
        const node = byHandle.get(change.h)!;
        Object.assign(node.v, change.v);
        if (change.e !== undefined) node.e = change.e;
      }
      h.dirty = true;
      return;
    }
    const at = h.waiting.get(`panelset:${thing}`);
    const before = at === undefined ? null : h.items[at];
    if (before && before.k === 'panelset') {
      const byHandle = new Map(before.set.map((change) => [change.h, change]));
      for (const change of set) {
        const was = byHandle.get(change.h);
        if (!was) { before.set.push(change); continue; }
        Object.assign(was.v, change.v);
        if (change.e !== undefined) was.e = change.e;
      }
      h.dirty = true;
      return;
    }
    push(h, { k: 'panelset', id: thing, set });
  }

  /** The pointer on a node of a panel of the entered sandbox: down only for a node there with a handler of that type, at the pace the wire says. */
  function takePointer(h: Host, thing: number, handle: number, type: PanelEventType, at: number): void {
    if (!h.inside || !Object.prototype.hasOwnProperty.call(PANEL_EVENT, type)) return;
    const node = h.panels.get(thing)?.nodes.get(handle);
    if (!node || (node.e & PANEL_EVENT[type]) === 0) return;
    if (at - h.pointerAt[h.pointerNext] < 1000) return;
    h.pointerAt[h.pointerNext] = at;
    h.pointerNext = (h.pointerNext + 1) % h.pointerAt.length;
    down(h, { t: 'pointer', id: thing, h: handle, type });
  }

  /** What a tick says of panels: the pointer on a node that is there, or on none. Nothing for a sandbox without panels. */
  function panelTick(h: Host, ui: PanelTick | undefined): PanelTick | undefined {
    if (!ui || h.panels.size === 0) return undefined;
    const at = ui.pointer;
    const there = at !== null && h.panels.get(at[0])?.nodes.has(at[1]) === true;
    return { screen: [ui.screen[0], ui.screen[1]], pointer: there ? [at![0], at![1], at![2], at![3]] : null };
  }

  const ITEM_FIELDS: Record<Item['k'], readonly string[]> = {
    geom: ['k', 'id', 'attrs', 'index', 'range', 'sphere'],
    tex: ['k', 'id', 'w', 'h', 'format', 'data', 'bitmap', 'wrap', 'filter', 'mips', 'aniso', 'srgb', 'flip', 'repeat', 'offset'],
    uni: ['k', 'id', 'type', 'count', 'value'],
    buf: ['k', 'id', 'type', 'count', 'value'],
    compute: ['k', 'steps', 'once'],
    emitter: ['k', 'id', 'capacity', 'births', 'params', 'spawn'],
    emit: ['k', 'id', 'n', 'v'],
    mat: ['k', 'id', 'name', 'type', 'num', 'colors', 'flags', 'maps', 'nodes'],
    obj: ['k', 'id', 'name', 'kind', 'geom', 'mat', 'slot', 'flags', 'order', 'count', 'belt'],
    light: ['k', 'id', 'kind', 'slot', 'color', 'ground', 'num', 'shadow'],
    world: ['k', 'num', 'tone', 'fog', 'background', 'envBackground', 'backgroundNode', 'env', 'post', 'doors'],
    sound: ['k', 'id', 'rate', 'channels'],
    voice: ['k', 'id', 'sound', 'loop', 'gain', 'rate'],
    act: ['k', 'id', 'label', 'at', 'distance'],
    panel: ['k', 'id', 'slot', 'nodes'],
    panelset: ['k', 'id', 'set'],
    leave: ['k', 'door'],
    drop: ['k', 'what', 'ids'],
    push: ['k', 'v'],
  };
  const TAKE: Record<Item['k'], (h: Host, raw: Record<string, unknown>) => void> = {
    geom: takeGeom, tex: takeTex, uni: takeUni, buf: takeBuf, compute: takeCompute, emitter: takeEmitter, emit: takeEmit, mat: takeMat, obj: takeObj, light: takeLight, world: takeWorld, sound: takeSound,
    voice: takeVoice, act: takeAct, panel: takePanel, panelset: takePanelset, leave: takeLeave, drop: takeDrop, push: takePush,
  };

  function takeItem(h: Host, value: unknown): void {
    const k = record(value, 'an item').k;
    if (typeof k !== 'string' || !own(ITEM_FIELDS, k)) throw breach('an item is of no kind the wire names');
    const kind = k as Item['k'];
    const raw = fields(value, `a ${kind} item`, ITEM_FIELDS[kind], kind === 'tex' ? ['layers'] : kind === 'obj' ? ['pass'] : []);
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
    const raw = fields(value, 'a state', ['slots', 'm', 'inst', 'im', 'vis', 'uni', 'uv', 'attrs'], ['ctl', 'own']);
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
      // A copy: the next answer is held to this one, and the program may have put it in one buffer with what is handed on.
      s.ctl = ctl.slice();
    }
    if ('own' in raw) s.own = readOwn(h, raw.own);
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

  /** The body of an answer: exactly what this sandbox declared, in the wire's `Body`. Anything else is a breach. */
  function readOwn(h: Host, value: unknown): Uint8Array {
    const body = typed<Uint8Array>(value, 'a state\'s own', [Uint8Array]);
    if (!h.declared) throw breach('a state brings a body, and its program declared nothing that is shared');
    if (body.length === 0) throw breach('a state\'s own is empty');
    const longest = h.role === 'host' ? MAX_HOST_BODY_BYTES : MAX_VISITOR_BODY_BYTES;
    if (body.length > longest) throw breach(`a state's own is ${body.length} bytes, over the ${longest} of one packet`);
    const most = h.role === 'host' ? MAX_THINGS : MAX_VISITOR_THINGS;
    const seen = new Set<number>();
    let at = h.role === 'host' ? 0 : h.declared.person;
    if (at > body.length) throw breach('a state\'s own is shorter than the person it declared');
    while (at < body.length) {
      const index = body[at];
      if (index >= h.declared.things.length || seen.has(index)) throw breach('a state\'s own names a thing that was not declared, or one twice');
      seen.add(index);
      if (seen.size > most) throw breach(`a state's own tells of more than ${most} things`);
      at += 1 + PLACE_BYTES + h.declared.things[index];
    }
    if (at !== body.length) throw breach('a state\'s own ends in the middle of a thing');
    return tight(body);
  }

  function rangeFault(h: Host, slot: number, first: number, count: number): string | null {
    const holder = h.slots.get(slot);
    const obj = holder && !holder.light && !holder.panel ? h.objs.get(holder.id) : undefined;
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
    const own = s.own ?? null;
    delete s.ctl;
    delete s.own;
    if (n !== 0) {
      takeAnswer(h, n, ctl, at);
      h.own = own;
    }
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
    h.wallet.clear();
    h.out = h.out.filter((m) => m.t !== 'wallet');
    h.ticks = [];
    h.keys.fill(0);
    h.tick = 0;
    h.ctl = null;
    h.own = null;
    h.near.clear();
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
    } else if (t === 'declare') {
      takeDeclare(h, fields(event.data, 'a declare', ['t', 'shape', 'person', 'things']), at);
    } else if (t === 'claim') {
      takeClaim(h, fields(event.data, 'a claim', ['t', 'what', 'index', 'turn', 'spot']), at);
    } else if (t === 'past') {
      if (h.role !== 'host') throw breach('a visitor\'s sandbox sent a past: only the host\'s writes the history');
      takePast(h, fields(event.data, 'a past', ['t', 'clear', 'list']), at);
    } else if (t === 'physics') {
      fields(event.data, 'a physics', ['t']);
      if (h.physics) throw breach('the sandbox asked for PhysX a second time');
      h.physics = true;
      givePhysics(h);
    } else if (t === 'wallet') {
      if (h.role === 'host') throw breach('the host has no wallet');
      const raw = fields(event.data, 'a wallet request', ['t', 'id', 'op', 'chainId', 'to', 'data', 'value']);
      const id = whole(raw.id, 'wallet request id', 1, U32);
      const { op, to, data, value } = raw;
      const chainId = whole(raw.chainId, 'wallet chain', 0, Number.MAX_SAFE_INTEGER);
      if (op !== 'connect' && op !== 'disconnect' && op !== 'switch' && op !== 'read' && op !== 'send' && op !== 'receipt' && op !== 'balance' &&
          op !== 'signTypedData' && op !== 'hlConnect' && op !== 'hlRead' && op !== 'hlTrade') throw breach('unknown wallet operation');
      if (typeof to !== 'string' || typeof data !== 'string' || typeof value !== 'string' ||
          to.length > 42 || data.length > 32770 || value.length > 66 || h.wallet.has(id)) throw breach('invalid wallet request');
      const refuse = (error: string) => down(h, { t: 'walletResult', id, result: '', error, address: '', chainId: 0 });
      if (!h.inside) return refuse('Enter the block first.');
      h.walletAt = h.walletAt.filter((when) => at - when < 1000);
      if (h.wallet.size >= 4 || h.walletAt.length >= 8) return refuse('Wait a moment before asking again.');
      if (!outgoing(h, at, { t: 'wallet', id, op, chainId, to, data, value })) return refuse('Wallet request dropped.');
      h.wallet.add(id);
      h.walletAt.push(at);
    } else if (t === 'fetch') {
      if (h.role !== 'host') throw breach('a visitor\'s sandbox sent a fetch: only the host\'s asks the web');
      takeFetch(h, fields(event.data, 'a fetch', ['t', 'id', 'url', 'method', 'headers', 'body']), at);
    } else if (t === 'store') {
      if (h.role !== 'host') throw breach('a visitor\'s sandbox sent a store: only the host\'s keeps one');
      takeStore(h, fields(event.data, 'a store', ['t', 'list']), at);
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

  /** Why a request may not go to the web, as the wire says at `fetch`, or '' if it may. */
  function fetchRefusal(url: string, method: string, headers: [string, string][], body: Uint8Array | null): string {
    if (url.length > MAX_URL_CHARS) return `its URL is longer than ${MAX_URL_CHARS} characters`;
    let parsed: URL;
    try { parsed = new URL(url); } catch { return 'its URL does not parse'; }
    if (parsed.protocol !== 'https:') return 'its URL is not https:';
    if (parsed.username !== '' || parsed.password !== '') return 'its URL names a user or a password';
    if (!FETCH_METHODS.includes(method)) return `its method is not one of ${FETCH_METHODS.join(', ')}`;
    if (headers.length > MAX_FETCH_HEADERS) return `it has more than ${MAX_FETCH_HEADERS} headers`;
    let headerBytes = 0;
    for (const [name, value] of headers) {
      if (!HEADER_NAME.test(name)) return `'${cut(name)}' is no name of a header in lower case`;
      if (FORBIDDEN_HEADERS.includes(name) || FORBIDDEN_HEADER_STARTS.some((start) => name.startsWith(start))) return `the header '${name}' is the host's to set`;
      const bytes = utf8Bytes(value, MAX_FETCH_HEADER_BYTES);
      if (bytes < 0 || /[\r\n\0]/.test(value)) return `the value of the header '${name}' holds a line break, NUL or half of a surrogate pair`;
      headerBytes += name.length + bytes;
      if (headerBytes > MAX_FETCH_HEADER_BYTES) return `its headers are more than ${MAX_FETCH_HEADER_BYTES} bytes together`;
    }
    if (body !== null && (method === 'GET' || method === 'HEAD')) return `a ${method} has no body`;
    if (body !== null && body.length > MAX_FETCH_BODY_BYTES) return `its body is more than ${MAX_FETCH_BODY_BYTES} bytes`;
    return '';
  }

  function takeFetch(h: Host, raw: Record<string, unknown>, at: number): void {
    const id = whole(raw.id, 'a fetch\'s id', 1, U32);
    if (h.fetching.has(id)) throw breach('a fetch whose id waits for an answer already');
    if (typeof raw.url !== 'string' || typeof raw.method !== 'string') throw breach('a fetch\'s url or method is not text');
    if (!Array.isArray(raw.headers)) throw breach('a fetch\'s headers are no array');
    // A list of our own: whatever else the array they sent carries is left behind.
    const headers: [string, string][] = [];
    for (const header of raw.headers as unknown[]) {
      if (!Array.isArray(header) || header.length !== 2 || typeof header[0] !== 'string' || typeof header[1] !== 'string') throw breach('a header of a fetch is no array of two texts');
      headers.push([header[0], header[1]]);
    }
    let body: Uint8Array | null = null;
    if (raw.body !== null) {
      if (!(raw.body instanceof Uint8Array) || !isPlainBuffer(raw.body.buffer)) throw breach('a fetch\'s body is neither null nor bytes over a plain buffer');
      body = raw.body.slice();
    }
    const answer = (error: string) => down(h, { t: 'fetched', id, error: cut(error) });
    if (h.fetching.size >= MAX_FETCHES_WAITING) return answer(`${MAX_FETCHES_WAITING} requests wait for their answers already`);
    if (at - h.fetchAt[h.fetchNext] < 60_000) return answer(`more than ${MAX_FETCHES_A_MINUTE} requests in a minute`);
    const why = fetchRefusal(raw.url, raw.method, headers, body);
    if (why) return answer(`the request was refused: ${why}`);
    if (!outgoing(h, at, { t: 'fetch', id, url: raw.url, method: raw.method, headers, body })) return answer('the request was dropped: too much waits for the host');
    h.fetching.add(id);
    h.fetchAt[h.fetchNext] = at;
    h.fetchNext = (h.fetchNext + 1) % h.fetchAt.length;
  }

  function takeStore(h: Host, raw: Record<string, unknown>, at: number): void {
    if (!Array.isArray(raw.list)) throw breach('a store\'s list is no array');
    if (raw.list.length > MAX_STORE_MESSAGE_BYTES / STORE_ENTRY_BYTES) return quietly(h, at, 'limit', `a store was dropped: it brings ${raw.list.length} changes, more than one can count`);
    // A list of our own, and what each key would count after it, in the order of the changes.
    const list: [string, string | null][] = [];
    const after = new Map<string, number>();
    let bytes = 0;
    let wrong = '';
    for (let n = 0; n < raw.list.length; n += 1) {
      const change: unknown = raw.list[n];
      if (!Array.isArray(change) || change.length !== 2) throw breach('a change in a store is no array of two');
      const [key, json]: unknown[] = change;
      if (typeof key !== 'string') throw breach('a key in a store is not text');
      if (json !== null && typeof json !== 'string') throw breach('a value in a store is neither text nor null');
      const keyBytes = utf8Bytes(key, MAX_STORE_KEY_CHARS * 3);
      if (keyBytes < 0) throw breach('a key in a store holds half of a surrogate pair');
      const jsonBytes = json === null ? 0 : utf8Bytes(json, MAX_STORE_VALUE_BYTES);
      if (jsonBytes < 0) throw breach('a value in a store holds half of a surrogate pair');
      if (key.length === 0 || key.length > MAX_STORE_KEY_CHARS) wrong ||= `a key is empty or longer than ${MAX_STORE_KEY_CHARS} characters`;
      if (json !== null && (json.length === 0 || jsonBytes > MAX_STORE_VALUE_BYTES)) wrong ||= `a value is empty or more than ${MAX_STORE_VALUE_BYTES} bytes`;
      bytes += keyBytes + jsonBytes + STORE_ENTRY_BYTES;
      after.set(key, json === null ? 0 : keyBytes + jsonBytes + STORE_ENTRY_BYTES);
      list.push([key, json]);
    }
    if (wrong) return quietly(h, at, 'limit', `a store was dropped: ${wrong}`);
    if (bytes > MAX_STORE_MESSAGE_BYTES) return quietly(h, at, 'limit', `a store was dropped: it counts more than ${MAX_STORE_MESSAGE_BYTES} bytes`);
    let total = h.storedBytes;
    for (const [key, size] of after) total += size - (h.stored.get(key) ?? 0);
    // A store that holds more already, as one kept under a larger limit would, may still grow smaller.
    if (total > MAX_STORE_BYTES && total > h.storedBytes) return quietly(h, at, 'limit', `a store was dropped: the store would hold more than ${MAX_STORE_BYTES} bytes`);
    // The pace, as a share's.
    const gone = Math.max(0, at - h.storeAt);
    h.storeAt = at;
    h.storeCount = Math.min(STORE_BUCKET, h.storeCount + gone / STORE_GAP_MS);
    h.storeBytes = Math.min(STORE_BYTES_BUCKET, h.storeBytes + (gone * STORE_BYTES_A_SECOND) / 1000);
    if (h.storeCount < 1 || h.storeBytes < bytes) return quietly(h, at, 'limit', 'a store was dropped: the store changes faster than its pace');
    if (!outgoing(h, at, { t: 'store', list })) return;
    h.storeCount -= 1;
    h.storeBytes -= bytes;
    for (const [key, size] of after) {
      if (size === 0) h.stored.delete(key);
      else h.stored.set(key, size);
    }
    h.storedBytes = total;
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

  function takeDeclare(h: Host, raw: Record<string, unknown>, at: number): void {
    if (h.declared) throw breach('a second declare');
    if (h.builtTaken) throw breach('a declare after its init had returned');
    const shape = whole(raw.shape, 'a declare\'s shape', 1, U32);
    const person = whole(raw.person, 'a declare\'s person', 0, MAX_PERSON_BYTES);
    if (!Array.isArray(raw.things) || raw.things.length > MAX_THINGS) throw breach(`a declare's things is no array of at most ${MAX_THINGS}`);
    const things: number[] = [];
    for (let n = 0; n < raw.things.length; n += 1) things.push(whole(raw.things[n], 'the bytes of a thing\'s state', 0, MAX_THING_STATE_BYTES));
    h.declared = { person, things };
    outgoing(h, at, { t: 'declare', shape, person, things: [...things] });
  }

  function takeClaim(h: Host, raw: Record<string, unknown>, at: number): void {
    if (!h.declared) throw breach('a claim from a program that declared nothing that is shared');
    const what = whole(raw.what, 'a claim\'s what', 0, 2) as 0 | 1 | 2;
    if (h.role === 'host' && what === 1) throw breach('the host\'s sandbox gave a thing away: there is nobody it could give one to');
    const index = whole(raw.index, 'a claim\'s index', 0, MAX_THINGS - 1);
    if (index >= h.declared.things.length) throw breach('a claim names a thing that was not declared');
    const turn = whole(raw.turn, 'a claim\'s turn', 0, U32);
    const spot = tight(typed<Uint8Array>(raw.spot, 'a claim\'s spot', [Uint8Array]));
    const length = PLACE_BYTES + h.declared.things[index] + SPEED_BYTES;
    if (spot.length !== length) throw breach(`a claim's spot is ${spot.length} bytes, and that thing's has ${length}`);
    const view = new DataView(spot.buffer, length - SPEED_BYTES);
    // Not "over it": a speed that is no number is over nothing.
    for (let n = 0; n < SPEED_BYTES; n += 4) if (!(Math.abs(view.getFloat32(n, true)) <= MAX_THING_SPEED)) throw breach(`a claim's speed is none up to ${MAX_THING_SPEED} metres a second`);
    if (h.role !== 'host' && !h.joined) return quietly(h, at, 'undelivered', 'a claim was dropped: this copy\'s host has not welcomed it');
    const { aSecond, saved } = CLAIMS[h.role];
    h.claims = Math.min(saved, h.claims + (Math.max(0, at - h.claimAt) * aSecond) / 1000);
    h.claimAt = at;
    if (h.claims < 1) return quietly(h, at, 'limit', `a claim was dropped: things are taken, given and laid down more than ${aSecond} times a second`);
    if (outgoing(h, at, { t: 'claim', what, index, turn, spot })) h.claims -= 1;
  }

  function takePast(h: Host, raw: Record<string, unknown>, at: number): void {
    if (!h.declared) throw breach('a past from a program that declared nothing that is shared');
    const clear = boolean(raw.clear, 'a past\'s clear');
    if (!Array.isArray(raw.list)) throw breach('a past\'s list is no array');
    const list: string[] = [];
    let bytes = 0;
    for (let n = 0; n < raw.list.length; n += 1) {
      const entry: unknown = raw.list[n];
      if (typeof entry !== 'string') throw breach('an entry of a past is not text');
      const length = utf8Bytes(entry, MAX_ENTRY_BYTES);
      if (length < 1 || length > MAX_ENTRY_BYTES) throw breach(`an entry of a past is not 1 to ${MAX_ENTRY_BYTES} bytes of whole text`);
      if ((bytes += length + 1) > MAX_PAST_BYTES) throw breach(`a past is more than ${MAX_PAST_BYTES} bytes`);
      list.push(entry);
    }
    h.pasts = Math.min(PAST_BUCKET, h.pasts + Math.max(0, at - h.pastAt) / PAST_GAP_MS);
    h.pastAt = at;
    if (h.pasts < 1) return quietly(h, at, 'limit', 'a past was dropped: the history grows faster than its pace');
    const held = (clear ? 0 : h.pastBytes) + bytes;
    if (held > MAX_HISTORY_BYTES) return quietly(h, at, 'limit', `a past was dropped: the history would be more than ${MAX_HISTORY_BYTES} bytes`);
    if (!outgoing(h, at, { t: 'past', clear, list })) return;
    h.pasts -= 1;
    h.pastBytes = held;
  }

  /** Bytes of `least` to `most` over a plain buffer of their own length, or null for anything else. */
  function bytesWithin(value: unknown, least: number, most: number): Uint8Array | null {
    if (!(value instanceof Uint8Array) || !isPlainBuffer(value.buffer) || value.length < least || value.length > most) return null;
    return tight(value);
  }

  /** Keeps what the other copies said until the next tick is sent (the wire, at `Near`). */
  function hear(h: Host, near: unknown, at: number): void {
    if (!Array.isArray(near) || (h.role !== 'host' && !h.joined)) return;
    for (let n = 0; n < near.length && n <= MAX_PLAYERS; n += 1) {
      const { from, moment, got } = (near[n] ?? {}) as Record<string, unknown>;
      if (typeof from !== 'number' || !Number.isInteger(from) || from < (h.role === 'host' ? 1 : 0) || from > MAX_NUMBER || typeof moment !== 'number' || moment !== moment || !Array.isArray(got)) {
        quietly(h, at, 'undelivered', 'what another copy said was not passed down: it has no number, no moment or no bodies');
        continue;
      }
      const kept = h.near.get(from)?.got ?? [];
      for (const one of got.slice(-MAX_KEPT_BODIES) as ({ time?: unknown; body?: unknown } | null)[]) {
        const body = bytesWithin(one?.body, 1, from === 0 ? MAX_HOST_BODY_BYTES : MAX_VISITOR_BODY_BYTES);
        if (body && typeof one?.time === 'number' && Number.isFinite(one.time)) kept.push({ time: one.time, body });
        else quietly(h, at, 'undelivered', 'a body of another copy was not passed down: it has no time, or is longer than any its sender can have');
      }
      // However many ticks wait, no more senders are kept than one tick can tell of.
      if (h.near.has(from) || h.near.size <= MAX_PLAYERS) h.near.set(from, { moment, got: kept.slice(-MAX_KEPT_BODIES) });
    }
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
    if (d.t === 'things') {
      if (h.role !== 'host' && !h.joined) return refused('undelivered', 'this copy\'s host has not welcomed it');
      if (!isWhole(d.shape, 0, U32) || !Array.isArray(d.list) || d.list.length > MAX_THINGS) return refused('undelivered', 'it has no shape, or no list of things');
      const list: ThingWord[] = [];
      const seen = new Set<number>();
      for (const one of d.list as (Partial<ThingWord> | null)[]) {
        const { index, refused: no, owner, turn, time } = one ?? {};
        // No bytes say that the thing is where it was last seen. Whether a spot is as long as this very thing's is the runtime's to see.
        const spot = one?.spot instanceof Uint8Array && one.spot.length === 0 ? new Uint8Array(0) : bytesWithin(one?.spot, PLACE_BYTES + SPEED_BYTES, MAX_SPOT_BYTES);
        if (!isWhole(index, 0, MAX_THINGS - 1) || seen.has(index) || typeof no !== 'boolean' || !isWhole(owner, 0, MAX_NUMBER) || !isWhole(turn, 0, U32) || typeof time !== 'number' || !Number.isFinite(time) || !spot) {
          return refused('undelivered', 'what it says of a thing is not as the wire says');
        }
        seen.add(index);
        list.push({ index, refused: no, owner, turn, time, spot });
      }
      return down(h, { t: 'things', shape: d.shape, list });
    }
    if (d.t === 'walletResult') {
      if (!h.inside || h.role === 'host' || (d.id !== 0 && !h.wallet.delete(d.id))) return;
      return down(h, d);
    }
    if (d.t === 'fetched') {
      if (h.role !== 'host' || !isWhole(d.id, 1, U32) || !h.fetching.has(d.id)) return refused('undelivered', 'it answers no request of this sandbox that waits');
      h.fetching.delete(d.id);
      // From here on the request is answered whatever came: with what came, or with why it was not passed down.
      const amiss = (why: string) => {
        refused('undelivered', why);
        down(h, { t: 'fetched', id: d.id, error: `the host's answer was not passed down: ${why}` });
      };
      if ('error' in d && d.error !== undefined) {
        if (typeof d.error !== 'string') return amiss('its error is not text');
        return down(h, { t: 'fetched', id: d.id, error: cut(d.error) });
      }
      const said = d as Partial<Extract<Fetched, { status: number }>>;
      if (!isWhole(said.status, 100, 599)) return amiss('its status is no whole number from 100 to 599');
      const url = typeof said.url === 'string' ? utf8Bytes(said.url, MAX_FETCHED_URL_BYTES) : -1;
      if (url < 0 || url > MAX_FETCHED_URL_BYTES) return amiss(`its URL is no whole text of at most ${MAX_FETCHED_URL_BYTES} bytes`);
      if (!Array.isArray(said.headers) || said.headers.length > MAX_FETCH_HEADERS) return amiss(`its headers are no list of at most ${MAX_FETCH_HEADERS}`);
      const headers: [string, string][] = [];
      let headerBytes = 0;
      for (const header of said.headers as unknown[]) {
        const [name, value] = Array.isArray(header) && header.length === 2 ? header : [];
        const bytes = typeof value === 'string' ? utf8Bytes(value, MAX_FETCH_HEADER_BYTES) : -1;
        if (typeof name !== 'string' || !HEADER_NAME.test(name) || bytes < 0) return amiss('a header of it is not as the wire says');
        headerBytes += name.length + bytes;
        if (headerBytes > MAX_FETCH_HEADER_BYTES) return amiss(`its headers are more than ${MAX_FETCH_HEADER_BYTES} bytes together`);
        headers.push([name, value as string]);
      }
      const body = said.body instanceof Uint8Array && said.body.length === 0 ? new Uint8Array(0) : bytesWithin(said.body, 1, MAX_FETCHED_BYTES);
      if (!body) return amiss(`its body is no bytes of at most ${MAX_FETCHED_BYTES}`);
      return down(h, { t: 'fetched', id: d.id, status: said.status, url: said.url as string, headers, body }, [body.buffer as ArrayBuffer]);
    }
    if (h.role === 'host') return refused('undelivered', 'it is for a visitor\'s copy, and this is the host\'s');
    if (d.t === 'offline') {
      h.joined = false;
      h.near.clear();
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
    if (d.t === 'past') {
      if (!h.joined) return refused('undelivered', 'this copy\'s host has not welcomed it');
      if (!isWhole(d.round, 0, U32) || !isWhole(d.from, 0, U32) || typeof d.late !== 'boolean' || !Array.isArray(d.list)) return refused('undelivered', 'it has no round, no place in it or no list');
      let bytes = 0;
      for (const entry of d.list as unknown[]) {
        const length = typeof entry === 'string' ? utf8Bytes(entry, MAX_ENTRY_BYTES) : -1;
        if (length < 1 || length > MAX_ENTRY_BYTES) return refused('undelivered', `an entry of it is not 1 to ${MAX_ENTRY_BYTES} bytes of whole text`);
        if ((bytes += length + 1) > MAX_PAST_BYTES) return refused('limit', `it is more than ${MAX_PAST_BYTES} bytes`);
      }
      return down(h, { t: 'past', round: d.round, from: d.from, late: d.late, list: [...d.list] });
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
      if (buffer.byteLength > MAX_MESH_BYTES || buffer.byteLength % 2 || (buffer.byteLength === 0) !== (vertices === 0)) {
        throw breach("a mesh's buffer must contain complete shape records within the byte cap");
      }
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

  // ---- physics (rule 14) ----

  /** PhysX's two files as `ops.physics` gave them, for the whole gate: asked once, and again only after it failed. */
  let physx: Promise<{ glue: Uint8Array; wasm: Uint8Array }> | null = null;

  /** Answers a sandbox's ask for PhysX once, with copies of the two files or with why there are none. */
  function givePhysics(h: Host): void {
    const none = (why: string) => down(h, { t: 'physics', glue: null, wasm: null, failed: cut(why) });
    if (!ops.physics) return none('there is no PhysX here');
    let asked: Promise<{ glue: Uint8Array; wasm: Uint8Array }>;
    try {
      asked = physx ??= ops.physics();
    } catch (error) {
      return none(`PhysX could not be had: ${String(error)}`);
    }
    asked.then(
      ({ glue, wasm }) => {
        const [mine, its] = [glue.slice(), wasm.slice()];
        down(h, { t: 'physics', glue: mine, wasm: its, failed: '' }, [mine.buffer, its.buffer]);
      },
      (error) => {
        if (physx === asked) physx = null;
        none(`PhysX could not be had: ${String(error instanceof Error ? error.message : error)}`);
      },
    );
  }

  // ---- handing on ----

  function buffersOf(item: Item, into: Set<Transferable>): void {
    if (item.k === 'geom') {
      for (const name in item.attrs) into.add(item.attrs[name].a.buffer as ArrayBuffer);
      if (item.index) into.add(item.index.buffer as ArrayBuffer);
    } else if (item.k === 'tex') {
      if (item.data) into.add(item.data.buffer as ArrayBuffer);
      if (item.bitmap) into.add(item.bitmap);
    } else if (item.k === 'uni' || item.k === 'buf') into.add(item.value.buffer as ArrayBuffer);
    else if (item.k === 'emit') into.add(item.v.buffer as ArrayBuffer);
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
    const own = h.tick !== 0 ? h.own : null;
    if (own) move.add(own.buffer as ArrayBuffer);
    scope.postMessage({ t: 'batch', host: h.name, opening: h.opening, items, state, built: h.built, logs: h.logs, fails: h.fails, reports: h.reports, held: { ...h.held }, out: h.out, tick: h.tick, ctl, own }, [...move]);
    h.tick = 0;
    h.own = null;
    h.out = [];
    h.items = [];
    h.waiting.clear();
    h.computes = [];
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
    h.computes = [];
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
      geoms: new Map(), passes: new Map(), texs: new Map(), unis: new Map(), bufs: new Map(), mats: new Map(), objs: new Map(), lights: new Map(), sounds: new Map(),
      voices: new Map(), acts: new Set(), slots: new Map(), held: { bytes: 0, objects: 0, triangles: 0, instances: 0, materials: 0, lights: 0 },
      shadows: 0, envs: 0, world: null, worldTexs: [], worldUnis: [], computeBufs: [], stepsWork: 0, onceTold: { at: -Infinity, since: 0 },
      emitters: new Map(), emitWork: 0, emitTold: { at: -Infinity, since: 0 },
      items: [], waiting: new Map(), computes: [], reorder: false, states: [], stateBytes: 0, stale: false, built: false, builtTaken: false,
      logs: [], fails: [], reports: [], dirty: false, sent: false, told: 0, untold: 0, logSecond: -1, logCount: 0, logsDropped: 0,
      inside: false, ticks: [], tickAt: -Infinity, keys: new Uint32Array(CONTROL.LENGTH - CONTROL.KEYS),
      tick: 0, ctl: null, takeAt: new Float64Array(MAX_TAKES_A_SECOND).fill(-Infinity), takeNext: 0, ctlTold: { at: -Infinity, since: 0 },
      joined: false, epoch: 0, out: [], sendAt: new Float64Array(MAX_SENDS_A_SECOND).fill(-Infinity), sendBytes: new Float64Array(MAX_SENDS_A_SECOND), sendNext: 0,
      shareCount: SHARE_BUCKET, shareBytes: SHARE_BYTES_BUCKET, shareAt: now(),
      stored: new Map(), storedBytes: 0, storeCount: STORE_BUCKET, storeBytes: STORE_BYTES_BUCKET, storeAt: now(),
      wallet: new Set(), walletAt: [],
      fetching: new Set(), fetchAt: new Float64Array(MAX_FETCHES_A_MINUTE).fill(-Infinity), fetchNext: 0,
      actAt: new Float64Array(MAX_ACTS_A_SECOND).fill(-Infinity), actNext: 0,
      panels: new Map(), panelNodes: 0, panelText: 0, pointerAt: new Float64Array(MAX_POINTERS_A_SECOND).fill(-Infinity), pointerNext: 0, netTold: { at: -Infinity, since: 0 },
      declared: null, own: null, claims: CLAIMS[message.start.role === 'host' ? 'host' : 'visitor'].saved, claimAt: now(), pasts: PAST_BUCKET, pastAt: now(), pastBytes: 0, near: new Map(),
      // The clock of the outside starts as `start` goes down, a few lines below.
      outside: message.start.outside === true ? 'owed' : 'unasked', outsideMs, outsideBy: now() + outsideMs,
      physics: false, solids: 0, solidTriangles: 0, pushAt: new Float64Array(MAX_PUSHES_A_SECOND).fill(-Infinity), pushNext: 0, pushTold: { at: -Infinity, since: 0 },
    };
    // What the host keeps was written through these checks, so it is counted and not judged.
    if (h.role === 'host' && Array.isArray(message.start.saved)) {
      for (const [key, json] of message.start.saved) {
        const bytes = storeEntryBytes(key, json);
        h.storedBytes += bytes - (h.stored.get(key) ?? 0);
        h.stored.set(key, bytes);
      }
    }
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
      // What others said waits likewise.
      h.told = 0;
      if (message.near !== undefined) hear(h, message.near, at);
      if (!(h.ticks.length === 0 || (h.ticks.length < 2 && since >= TICK_AGAIN_MS) || since >= TICK_LOST_MS)) return;
      h.keys.fill(0);
      if (since >= TICK_LOST_MS) h.ticks = [];
      h.ticks.push(message.n);
      h.tickAt = at;
      const near: Near[] = [];
      for (const [from, { moment, got }] of h.near) near.push({ from, moment, got });
      h.near.clear();
      const tick: Extract<Down, { t: 'tick' }> = { t: 'tick', n: message.n, f: message.f };
      if (near.length > 0) tick.near = near;
      const ui = panelTick(h, message.ui);
      if (ui) tick.ui = ui;
      down(h, tick, [message.f.buffer as ArrayBuffer]);
      return;
    }
    const h = hosts.get(message.host);
    if (!h) return;
    if (message.t === 'close') return forget(h);
    if (message.t === 'report') return down(h, { t: 'report', kind: message.kind, about: message.about, message: cut(message.message) });
    if (message.t === 'net') return takeNet(h, message.down, now());
    if (message.t === 'act') return takeTrigger(h, message.id, now());
    if (message.t === 'pointer') return takePointer(h, message.id, message.h, message.type, now());
    h.inside = message.t === 'enter';
    newVisit(h);
    down(h, { t: message.t });
  };
}
