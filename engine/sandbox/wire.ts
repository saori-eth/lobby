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
//    `ATTRIBUTE_NAME`, swizzles matching `SWIZZLE`, event names matching `EVENT_NAME`, free text
//    (`name`, `log`, `fail`) cut to `MAX_TEXT_CHARS` and only ever shown as text, an action's label
//    (rule 8), and the JSON of the channel (rule 7), which is carried and never read. No string
//    becomes HTML, a URL, code or shader source.
//
// 7. The channel. A program speaks with the other end of its block: a visitor's copy with the block's
//    host, the host's copy with every visitor. This is the one way anything a program writes leaves
//    the machine it runs on, so its width is held here and its meaning is nobody's to check: `send`
//    and `share` go up, `welcome`, `patch`, `event` and `offline` come down, and what they carry is
//    JSON as text (`json`, `set`, `state`) that the gate and the page NEVER parse. They carry it as a
//    string from one sandbox to another, and only the runtime inside a sandbox reads it. The gate
//    checks the shape, the names (`EVENT_NAME`, and never one of `LIFECYCLE_NAMES`), the sizes in
//    UTF-8 bytes, the rates, that the text can be written as UTF-8 at all (no half of a surrogate
//    pair), and the role: only a host's sandbox may `share` or name one visitor in `to`.
// 8. Actions. A program may declare up to `LIMITS.actions` places where the visitor can do something
//    (an `act` item: a label, a place in the box, a distance). The label is the one text of a program
//    that the page shows in its own frame, so the gate cuts it to `MAX_ACT_LABEL_CHARS` and takes out
//    every character that steers text instead of being text (`cleanLabel` in ./checks.ts). A program
//    never triggers an action itself: only the page says `act`, and the gate passes it down only for
//    an action that is there, to the sandbox the visitor is inside, `MAX_ACTS_A_SECOND` times a second.
// 9. The outside. What a block looks like from the street is one mesh that its program draws in the
//    same sandbox, before `init`, if the page asked for it at the start. It is no item: it belongs
//    neither to the interior's mirror nor to its account, and it crosses in a message of its own,
//    `outside`, once. The gate holds its shape, holds the mesh to the rule every visitor and the
//    block's host hold it to (`mv_mesh::place`: counts, length, finite places, known kinds, indices
//    that exist, nothing outside the block's box), and hands the main thread the mesh as it came and
//    as the rule placed it. A mesh the rule refuses is reported (`outside-refused`) and the program
//    goes on to its `init`. An `outside` nobody asked for, a second one, or one of the wrong shape
//    ends the sandbox, and so does none within `LIMITS.outsideMs` of the start (`clock`).
//    The phase is handed nothing of the visit, but it runs where the rest of the program runs and
//    can read what any code in that worker can: the browser's name, the clock, chance. So that one
//    version draws one mesh for everybody is a property of honest programs only. Nothing here
//    relies on it: every mesh passes the rule on its own, at the visitor who draws it, and a raw
//    mesh that came out of one visitor's sandbox is never handed to another visitor.
// 10. Control. While the visitor is inside, their copy of the program may ask to hold them: where
//    they stand and which way they face, and the camera the picture is drawn from, both together or
//    neither. It asks with a `ctl` in the answer to a tick and lets go by leaving it out: there is no
//    message for taking or releasing, so none can be lost. The gate holds the numbers to the box
//    (`CTL`): the camera never leaves it, the feet no further than `EXIT_MARGIN`. The PAGE decides
//    whether it gives what is asked, says so in every tick (`CONTROL.HELD`), and takes it back when
//    it likes: a program can only ever ask. A `ctl` of the wrong shape and any `ctl` of the host's
//    sandbox end the sandbox (`protocol`); nobody stands in front of the host's copy.
//
// What goes DOWN is the page's choice of what a program may know (see `TICK`, `CONTROL` and
// `PLAYER`): never an identity, a name, an address or a secret. Of what the visitor presses it is told
// the keys of `KEY_CODES` while the visitor is inside and means them for the block: never Escape, and
// never a key that went into a text field or a shortcut of the page or the browser. The people inside
// a box are numbers that the block's host engine gives out, one for each visit, derived from nothing.
//
// The page makes every GPU object itself from what passed, with three's own constructors and never
// with three's loaders, which fetch whatever URLs their data names.
//
// This file imports nothing, so the gate, the page, the host's process and the tests read one text.

// ------------------------------------------------------------------------------------------
// Limits
// ------------------------------------------------------------------------------------------

export type LimitName =
  | 'objects' | 'triangles' | 'instances' | 'bytes' | 'textureSide' | 'lights' | 'shadowLights' | 'shadowSide'
  | 'materials' | 'nodes' | 'nodeCost' | 'materialTextures' | 'frameBytes' | 'programBytes' | 'soundSeconds' | 'voices'
  | 'actions' | 'outsideMs';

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
 * - `actions`: `act` items held: the places where the page may show the visitor a prompt.
 * - `outsideMs`: the milliseconds a sandbox that was asked for its block's outside has to answer,
 *   from the moment the gate sends it its `start`. They cover the loading of every file of the
 *   program (code at the top level of a file runs then) and the one call of `outside`. It equals
 *   `mv_mesh::VISITOR_OUTSIDE_MS`; a block's host allows its own check less (`HOST_OUTSIDE_MS`).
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
  actions: 32,
  outsideMs: 4000,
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

// ---- the outside of a block (rule 9) ----

/**
 * The version of what `outside` is handed and of how its mesh is laid out. Whoever keeps a raw mesh
 * to draw a block from when it is seen again keeps it under the name of the program's version and
 * this number, so that a mesh made by another runtime is made again.
 */
export const OUTSIDE_API = 1;
/**
 * The most vertices and triangles of one mesh, and the bytes each takes in its buffer (the layout is
 * written at the top of ./inside/writer.js). They equal `mv_mesh::MAX_MESH_VERTICES` and
 * `MAX_MESH_TRIANGLES`: the rule refuses more, and the gate takes a count above them for a breach
 * before it asks the rule. So the longest buffer is 2,097,120 bytes (`mv_mesh::MAX_MESH_LEN`).
 */
export const MAX_MESH_VERTICES = 65_535;
export const MAX_MESH_TRIANGLES = 131_070;
export const MESH_VERTEX_BYTES = 20;
export const MESH_TRIANGLE_BYTES = 6;
/** The longest side of a box a mesh can be held to, in whole metres: the rule takes a box as three whole numbers of 16 bits. */
export const MAX_BOX_SIDE = 65_535;
/**
 * The highest count a mesh that was kept may say of its vertices or of its triangles and still be
 * handed to the rule, which then refuses it by its own limits. The rule takes a count as a whole
 * number of 32 bits and would cut a higher one to that without a word, so the gate refuses it first.
 */
export const MAX_COUNT_SAID = 2 ** 32 - 1;
/**
 * How long the gate's rule for meshes may take to load, in milliseconds, from the moment the gate's
 * worker runs. It is one small file from the page's own origin. A gate whose rule is not there by
 * then fails as one whose rule could not be loaded: it judges nothing, and the page ends what
 * stands behind it and makes a new gate for the next sandbox (./rule.ts, ./sandboxes.ts).
 */
export const RULE_LOAD_MS = 10_000;

// ---- the channel between a block's host and its visitors (rule 7) ----
//
// engine/systems/programs/frames.ts, which writes these messages as the bytes that travel between two
// machines, mirrors `EVENT_NAME`, `LIFECYCLE_NAMES`, `MAX_SEND_BYTES`, `MAX_STATE_BYTES`,
// `MAX_PATCH_BYTES` and `MAX_NUMBER`. On this side of that seam this file is the single source: a
// number changed here must be changed there, or a message that passes one of the two is refused by the
// other.

/** The name of an event: what `send` and `event` carry beside their data. A letter, then up to 31 letters, digits and `_ . : -`. */
export const EVENT_NAME = /^[A-Za-z][A-Za-z0-9_.:-]{0,31}$/;
/**
 * The names the runtime inside raises by itself: someone came into the box, someone left it, the
 * shared state changed. They match `EVENT_NAME`, a program listens for them like for any other name,
 * and they are never sent: a `send` or an `event` that carries one would pass for something the
 * runtime saw.
 */
export const LIFECYCLE_NAMES: readonly string[] = ['enter', 'leave', 'state'];
/** The most UTF-8 bytes of the `json` of one `send` or `event`. The name is not counted. */
export const MAX_SEND_BYTES = 4096;
/**
 * How many `send`s the gate takes from one sandbox, and how many bytes of `json` in them, in any one
 * second. The runtime inside counts the same two over `SEND_WINDOW_MS`, a little more than a second,
 * because its clock is another worker's and a message takes a moment to arrive.
 */
export const MAX_SENDS_A_SECOND = 20;
export const MAX_SEND_BYTES_A_SECOND = 8192;
export const SEND_WINDOW_MS = 1100;
/**
 * What a visitor's copy holds of its own `send`s while its host has not welcomed it: this many
 * messages and this many bytes of `json`. They go up in order after the welcome, within the rates.
 * One more is refused (`app.send` gives false).
 */
export const MAX_HELD_SENDS = 32;
export const MAX_HELD_SEND_BYTES = 16384;
/** The most UTF-8 bytes of the shared state as JSON: of a `welcome`'s `state`, and of a `share`'s `set`. */
export const MAX_STATE_BYTES = 12288;
/** The most UTF-8 bytes of a `patch`'s `state`: what one message of the far side can carry. */
export const MAX_PATCH_BYTES = 16375;
/** The most names in a `share`'s `del`, and the most characters (UTF-16 units) of one: of any top-level key of the shared state. */
export const MAX_SHARE_NAMES = 256;
export const MAX_KEY_CHARS = 64;
/**
 * The pace of the shared state. The runtime at the host sends no `share` sooner than
 * `SHARE_GAP_MS` after the last one, nor sooner than the last one's bytes (its `set` and its `del`
 * names, as UTF-8) take at `SHARE_BYTES_A_SECOND`: at most 8 patches and 6 KiB a second, however
 * large one patch is. The gate counts the same two as buckets that are filled at these rates and hold
 * `SHARE_SLACK_MS` of them more than a runtime at this pace can ever need (one patch, and the bytes
 * of the largest), so that a runtime that keeps the pace loses no patch unless its messages arrive
 * more than that late. So the most the gate lets through at once is 9 patches and 66 KiB, and after
 * that 8 patches and 6 KiB a second.
 */
export const SHARE_GAP_MS = 125;
export const SHARE_BYTES_A_SECOND = 6144;
export const SHARE_SLACK_MS = 1000;
/**
 * The numbers the people inside a box go by: whole, from 1 to this, given out by the block's host
 * engine, one for each visit and never again. Exact as a 32-bit float, which is how a tick carries
 * them. 0 is nobody: the host itself in `from` and `me`, every visitor in `to`.
 */
export const MAX_NUMBER = 2 ** 24 - 1;
/** The most people a tick tells a program of beside the local visitor. */
export const MAX_PLAYERS = 64;
/** The most characters (code points) of an action's label that the page shows. */
export const MAX_ACT_LABEL_CHARS = 40;
/**
 * The characters that are taken out of an action's label, because they steer text instead of being
 * text: controls (Cc); formatting characters (Cf: the marks, embeddings, overrides and isolates of
 * text direction, zero-width spaces, the byte order mark, soft hyphens, tags) except the two joiners
 * U+200C and U+200D, which scripts and emoji are written with; line and paragraph separators; halves
 * of surrogate pairs.
 */
export const LABEL_STEERS = /[\p{Cc}\p{Zl}\p{Zp}\p{Cs}]|(?![\u200c\u200d])\p{Cf}/gu;
/** How near, in metres, the visitor must be for an action's prompt: the range it is clamped to, and what a number that is none becomes. */
export const ACT_DISTANCE: readonly [low: number, high: number, standard: number] = [0.5, 8, 2];
/** How many triggers of the page's the gate passes down to one sandbox in any one second. */
export const MAX_ACTS_A_SECOND = 5;
/** An action whose place is an object is sent again when that object has moved by more than this, in metres. */
export const ACT_MOVED = 0.01;

// ---- control (rule 10) ----

/**
 * The keys and mouse buttons a program may read, by the name a `KeyboardEvent.code` has: the place of
 * a key on the keyboard, whatever letter is printed on it. A key's place in this list is its bit in a
 * tick's `CONTROL.KEYS`, which has room for 96. Escape is left out on purpose: it is the visitor's way
 * to take themselves back, and no program hears of it. `Mouse0`, `Mouse1` and `Mouse2` are the left,
 * the middle and the right button.
 */
export const KEY_CODES: readonly string[] = [
  'KeyA', 'KeyB', 'KeyC', 'KeyD', 'KeyE', 'KeyF', 'KeyG', 'KeyH', 'KeyI', 'KeyJ', 'KeyK', 'KeyL', 'KeyM',
  'KeyN', 'KeyO', 'KeyP', 'KeyQ', 'KeyR', 'KeyS', 'KeyT', 'KeyU', 'KeyV', 'KeyW', 'KeyX', 'KeyY', 'KeyZ',
  'Digit0', 'Digit1', 'Digit2', 'Digit3', 'Digit4', 'Digit5', 'Digit6', 'Digit7', 'Digit8', 'Digit9',
  'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space', 'Enter', 'Tab', 'Backspace', 'ShiftLeft', 'ShiftRight',
  'Minus', 'Equal', 'BracketLeft', 'BracketRight', 'Backslash', 'Semicolon', 'Quote', 'Backquote', 'Comma', 'Period', 'Slash',
  'Mouse0', 'Mouse1', 'Mouse2',
];
/** How many keys one float of `CONTROL.KEYS` holds: every whole number of 24 bits is exact as a 32-bit float. */
export const KEY_BITS = 24;
/** The field of view a program's camera may have, in degrees from top to bottom: the range it is clamped to, and what a number that is none becomes. */
export const CTL_FOV: readonly [low: number, high: number, standard: number] = [20, 100, 50];
/** How far past a wall a program may stand its visitor, in metres. It is more than how far past it they are let go (STEP in ../systems/Interiors), so a program can walk its visitor out, and far less than the ground between two blocks. */
export const EXIT_MARGIN = 0.5;
/** How far under the roof of the box the visitor's feet are held, in metres. At the roof the page would take them to be outside while they stand in the box's footprint. */
export const PLAYER_HEADROOM = 2;
/** How many times in any one second a sandbox may begin to ask for its visitor. An answer that begins once more counts as asking for nothing, so a program that goes on asking has its visitor when the second is over. */
export const MAX_TAKES_A_SECOND = 2;

/**
 * What the page says of one thing while the program goes on (the contract's ReportKind).
 * `outside-refused`: the mesh of the block's outside broke the rule (rule 9). The message is the
 * rule's code and its sentence, which names the vertex and by how much it is out.
 * `undelivered`: a message of the channel was not passed on although nothing in it is over a limit: a
 * `send` from a visitor's copy that its host has not welcomed, or a `welcome`, `patch` or `event`
 * handed to the gate for a sandbox it is not for, with a value the wire does not allow, or that is no
 * message at all.
 */
export type ReportKind = 'limit' | 'material-refused' | 'material-failed' | 'not-mirrored' | 'threw' | 'clamped' | 'undelivered' | 'outside-refused';

// ------------------------------------------------------------------------------------------
// Down: gate to sandbox
// ------------------------------------------------------------------------------------------

/** The sandbox is not trusted to read these correctly and nothing depends on it doing so. */
export type Down =
  /**
   * Once, first. `files` is every file of the program by its path; their buffers are moved. `size` is
   * the block's box along x, y, z in metres. `role` says which end of the block this copy is: the one
   * `host`, which alone writes the shared state, or one of the `visitor`s. The gate keeps the role and
   * holds the sandbox to it (rule 7).
   *
   * `outside` asks for the outside phase (rule 9): after every file is loaded and before `init`, the
   * program's `outside` is called once and an `outside` message answers, whatever came of it. `init`
   * says whether the inside is wanted: without it the sandbox does nothing after the outside phase and
   * the page closes it. `name` is the name of the program's version (the manifest's name, 32 bytes):
   * its first four bytes start the numbers `outside` is given in place of chance, and it is handed
   * to nothing else of the program.
   */
  | { t: 'start'; main: string; files: [path: string, bytes: Uint8Array][]; size: [number, number, number];
      limits: Record<LimitName, number>; backend: 'webgpu' | 'webgl2'; immersive: boolean; seed: Uint8Array; role: Role;
      outside: boolean; init: boolean; name: Uint8Array }
  | { t: 'enter' }
  | { t: 'leave' }
  /** One for each picture while the visitor is inside. `f` is laid out as `TICK` says. */
  | { t: 'tick'; n: number; f: Float32Array }
  /** What the page refused or could not do, for the author's tools. `about` is the id or slot it is about, or 0. */
  | { t: 'report'; kind: ReportKind; about: number; message: string }
  | NetDown
  /** The visitor used the action `id`. Only the page says so, and the gate passes it on only as rule 8 says. */
  | { t: 'act'; id: number };

export type Role = 'host' | 'visitor';

/**
 * What comes down the channel (rule 7), handed to the gate by the page, which has it from the other
 * end of the block. The gate passes one on only if it holds; one that does not is dropped and reported
 * (`limit` for a size, else `undelivered`), and the sandbox goes on. One that comes while the
 * program's `init` still runs waits inside until `init` has returned (./inside/boot.js).
 *
 * - `welcome`, to a visitor's sandbox only: the host has taken this copy in. `me` is the number this
 *   visitor goes by, 1 to `MAX_NUMBER`. `epoch` counts the host half's starts, 1 to 2^32 - 1: a
 *   welcome with another epoch than the last is another run of the host's program. `state` is the
 *   whole shared state as the JSON of one object, at most `MAX_STATE_BYTES` bytes. A copy may be
 *   welcomed again; each welcome replaces the state whole.
 * - `patch`, to a welcomed visitor's sandbox only: the shared state changed. `state` is the JSON of
 *   `{"set":{...},"del":[...]}`, at most `MAX_PATCH_BYTES` bytes: top-level keys with their new values,
 *   and top-level keys that are gone. The gate does not know the state it is laid over: the runtime
 *   inside does, and drops a patch that would make that state longer than `MAX_STATE_BYTES`.
 * - `event`: a `send` of the other end. `name` matches `EVENT_NAME` and is no lifecycle name; `json` is
 *   its data, at most `MAX_SEND_BYTES` bytes, empty for none. At the host `from` is the number of the
 *   visitor whose copy sent it, 1 to `MAX_NUMBER`, which the host's engine knows from the link the
 *   message came on and no program can choose. At a visitor it is 0, and the copy must be welcomed.
 * - `offline`, to a visitor's sandbox only: the host is not there any more. Until the next welcome
 *   the gate takes no `send` of this sandbox and passes no `patch` and no `event` down to it.
 */
export type NetDown =
  | { t: 'welcome'; me: number; epoch: number; state: string }
  | { t: 'patch'; state: string }
  | { t: 'event'; name: string; from: number; json: string }
  | { t: 'offline' };

/**
 * The places in a tick's floats, all in the block's frame: metres, +Y up, the origin at the middle of
 * the floor of the block's box, the axes the world's. `TIME` is the moment the picture this tick is
 * for will be shown, in seconds since the program started; `DELTA` is at most 0.1. The head's rotation
 * is a quaternion x, y, z, w. What goes down is the page's choice of what a program may know: never an
 * identity, a name, an address, the page's URL, anything of another block, or the visitor's pose and
 * keys while they are outside the box (ticks stop at the wall). `FEET`, `HEAD` and `HEAD_ROTATION` are
 * the visitor's own also while a program draws the picture from a camera of its own: the rotation is
 * where they look, which the mouse still turns. `GROUNDED` is 1 while they stand on something and 0 in a
 * jump, a fall or flight; while the program holds them it is whether their feet are at 0.
 *
 * `HANDS` is the visitor's two hands, the left at `HANDS` and the right at `HANDS + HAND.LENGTH`, each
 * laid out as `HAND`. A page without tracked hands leaves both at 0.
 *
 * `CONTROL` is what the page gives the program of the visitor and what the visitor presses, laid out
 * as `CONTROL` below.
 *
 * The first `LENGTH` floats are the local visitor. A tick may be longer: the float at `OTHERS` is how
 * many other people follow, at most `MAX_PLAYERS`, and after it comes one record for each, laid out as
 * `PLAYER`. A tick of exactly `LENGTH` floats tells of nobody else. At the host there is no local
 * visitor: the first `LENGTH` floats hold the time alone, and the records are everyone inside.
 */
export const TICK = { TIME: 0, DELTA: 1, FEET: 2, VELOCITY: 5, HEAD: 8, HEAD_ROTATION: 11, GROUNDED: 15, HANDS: 16, CONTROL: 32, LENGTH: 39, OTHERS: 39 } as const;
/**
 * The places in a tick's floats of control, from `TICK.CONTROL` (rule 10).
 *
 * `HELD` is what the page says of the visitor: 0, the program does not hold them (it has not asked,
 * the page has not answered yet, or the program was silent); 1, it does; 2, they were taken back for
 * the rest of this visit, and asking again gets nothing until they have left and come in again.
 *
 * `MOVE` is where the visitor steers with their move keys or the touch stick: x to their right and y
 * forwards, each from -1 to 1 and together never longer than 1, in steps of 1/32, so that a finger's
 * exact place on the screen is not told. `KEYS` is four floats of `KEY_BITS` bits: bit i, counted
 * through all four, is set while the key `KEY_CODES[i]` is down. Both are sent in every tick, whether
 * or not the program holds the visitor. Where a tick is skipped because the one before is not
 * answered, the gate keeps the keys that were down in it for the next one, so a short press is never
 * lost to a slow program. At the host all of it is 0.
 */
export const CONTROL = { HELD: 0, MOVE: 1, KEYS: 3, LENGTH: 7 } as const;
/** The places in one hand's floats: `TRACKED` is above 0.5 if the hand is there at all, then where it is and how it is turned (a quaternion x, y, z, w). */
export const HAND = { TRACKED: 0, POSITION: 1, ROTATION: 4, LENGTH: 8 } as const;
/**
 * The places in one other person's floats in a tick, in the block's frame. `ID` is the number they go
 * by for this visit (1 to `MAX_NUMBER`), `POSITION` where their feet are, `HEAD` and `HEAD_ROTATION`
 * their head, `LEFT` and `RIGHT` their hands, each laid out as `HAND`.
 *
 * Which people a tick names is the page's choice, and its promise: only those whose pose the page
 * holds and whose feet are inside this box at this moment. Where the tick is made (./program.ts) a
 * record whose feet are outside is left out, and a head or a hand that reaches over a wall is held at
 * the wall, so a place outside the box never crosses. The values are the ones the page draws that
 * person from. While the local visitor is outside there are no ticks, and a visitor's copy knows of
 * nobody.
 */
export const PLAYER = { ID: 0, POSITION: 1, HEAD: 4, HEAD_ROTATION: 7, LEFT: 11, RIGHT: 19, LENGTH: 27 } as const;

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
  | ({ t: 'fail' } & Failure)
  /**
   * The answer of the outside phase (rule 9), once, and only if `start` asked for it. `mesh` is the
   * mesh as the writer finished it: `vertices` whole, 0 to `MAX_MESH_VERTICES`; `triangles` whole, 0
   * to `MAX_MESH_TRIANGLES`; `buffer` a plain ArrayBuffer (not shared, not resizable) of exactly
   * `MESH_VERTEX_BYTES` x vertices + `MESH_TRIANGLE_BYTES` x triangles bytes, moved.
   *
   * `failed` is why the phase gave no mesh although one was to be drawn: the program did not load,
   * it is none at all (`no-program`), or its `outside` failed. This failure comes in this message
   * alone and never as a `fail` of its own, so that whoever reads the answer need not guess which of
   * the failures a program raised was the outside's. A mesh and a failure together are a breach.
   * Both null: the main file exports no `outside`. `inside` says whether an inside follows: the
   * program loaded and its main file exports a function `init`.
   */
  | { t: 'outside'; mesh: { vertices: number; triangles: number; buffer: ArrayBuffer } | null; failed: Failure | null; inside: boolean }
  | NetUp;

/**
 * What goes up the channel (rule 7). The page hands what passed to whoever carries it to the other
 * end, in the order it was sent, and reads none of the JSON.
 *
 * - `send`: an event for the other end. `name` matches `EVENT_NAME` and is no lifecycle name. `json`
 *   is its data as JSON text, empty for none, at most `MAX_SEND_BYTES` UTF-8 bytes. `to` is 0 from a
 *   visitor's sandbox, where it means the host. From the host's sandbox 0 means every visitor and
 *   1 to `MAX_NUMBER` the one visitor who goes by that number. The gate takes `MAX_SENDS_A_SECOND` and
 *   `MAX_SEND_BYTES_A_SECOND` in any one second, and none from a visitor's sandbox that is not welcomed.
 *   `epoch` is the epoch of the last `welcome` the runtime of a visitor's copy had taken as it sent
 *   this, and 0 from the host's sandbox. A welcome may be on its way down while a send is on its way up:
 *   by this the gate and the page tell what was written for an earlier run of the host half, and
 *   drop it.
 * - `share`, from the host's sandbox only: a change of the shared state. `set` is the JSON of one
 *   object, the top-level keys that changed with their new values (`{}` for none), at most
 *   `MAX_STATE_BYTES` UTF-8 bytes. `del` is the top-level keys that are gone: at most
 *   `MAX_SHARE_NAMES`, each at most `MAX_KEY_CHARS` characters. Values are absolute, so a patch taken
 *   twice changes nothing. The gate holds shares to the pace written at `SHARE_GAP_MS`.
 *
 * What is a breach and what is dropped is written at the top of ./checks.ts.
 */
export type NetUp =
  | { t: 'send'; name: string; json: string; to: number; epoch: number }
  | { t: 'share'; set: string; del: string[] };

/**
 * A failure as the runtime inside a sandbox names it. `kind` is one of the contract's failure kinds
 * if the runtime is honest, and any text if it is not: it is a stranger's word like `message`, cut to
 * `MAX_TEXT_CHARS` and only ever shown or compared, never believed. `file`, `line` and `column` are
 * the place in the program's files, where the engine wrote one.
 */
export interface Failure { kind: string; message: string; file?: string; line?: number; column?: number }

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
  /**
   * A place where the visitor can do something (rule 8): the page may show `label` as a prompt while
   * the visitor is inside the box and within `distance` metres of `at`, and says `act` with this id
   * when the visitor uses it. `label` is cut to `MAX_ACT_LABEL_CHARS` and cleaned, `at` is a place in
   * the block's frame brought inside the box, `distance` is clamped to `ACT_DISTANCE`. Sent again with
   * the same id it replaces the one before. At most `LIMITS.actions` are held. From a visitor's sandbox
   * only. The page keeps these apart from everything it draws: an `act` never reaches the mirror.
   */
  | { k: 'act'; id: number; label: string; at: [number, number, number]; distance: number }
  /** Unknown ids are ignored. Dropping a thing something else still uses drops that too. */
  | { k: 'drop'; what: 'geom' | 'tex' | 'uni' | 'mat' | 'obj' | 'light' | 'sound' | 'voice' | 'act'; ids: number[] };

/** An action as the page is handed it, and the drop of some. */
export type Act = Extract<Item, { k: 'act' }>;
export interface ActDrop { k: 'drop'; what: 'act'; ids: number[] }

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

/** The numbers of a `world` item: the range each is clamped to and its default. `shadows` is 0 or 1, and so are `people`, whether the page draws the people inside whom the program is told of, and `fly`, whether the visitor may fly. `envBlur` is how much the environment is blurred when photographed. */
export const WORLD_NUMBERS: Readonly<Record<string, [low: number, high: number, standard: number]>> = {
  exposure: [0, 16, 1], environmentIntensity: [0, 10, 1], envBlur: [0, 1, 0.04], shadows: [0, 1, 1],
  bloomStrength: [0, 3, 0], bloomRadius: [0, 1, 0.5], bloomThreshold: [0, 100, 1], vignette: [0, 1, 0], grain: [0, 0.1, 0],
  people: [0, 1, 1], fly: [0, 1, 1],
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
  /**
   * Rule 10, from a visitor's sandbox only: exactly `CTL.LENGTH` floats, laid out as `CTL`. Present in
   * the answer to a tick: "I ask to hold the visitor, like this". Absent in one: "I do not". It means
   * nothing in a state that answers no tick. A state that is dropped whole takes its `ctl` with it and
   * is no answer. The gate takes it out of the state and hands it on beside it (`FromGate`).
   */
  ctl?: Float32Array;
}

/**
 * The places in a `ctl`, all in the block's frame. Each number is brought into its range and reported
 * as `clamped`; one that is none becomes what it was in the answer before, if that asked too.
 *
 * - `PLAYER`: the visitor's feet. x and z reach `EXIT_MARGIN` past the walls, y from the floor to
 *   `PLAYER_HEADROOM` under the roof.
 * - `YAW`: which way they face, in radians about +Y: 0 is -Z and a positive yaw is to the left. Any
 *   finite number is taken and wrapped into a turn, without a report.
 * - `CAMERA`, `ROTATION`: where the picture is drawn from, inside the box, and how that is turned (a
 *   quaternion x, y, z, w, made 1 long).
 * - `FOV`: its field of view (`CTL_FOV`).
 */
export const CTL = { PLAYER: 0, YAW: 3, CAMERA: 4, ROTATION: 7, FOV: 11, LENGTH: 12 } as const;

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
  /**
   * A new sandbox's port. `start` is sent down it at once. `opening` is a number the page chooses
   * for this sandbox and no other: the gate writes it into everything it posts of the sandbox, so
   * that the page can tell a late word of a sandbox it has closed from one of the sandbox that
   * took its place for the same host.
   */
  | { t: 'open'; host: string; port: MessagePort; start: Extract<Down, { t: 'start' }>; opening: number }
  | { t: 'enter' | 'leave' | 'close'; host: string }
  /** Once for each animation frame of the page. The gate ticks the entered sandbox with `f`, if its last tick was answered or 100 ms have gone, so a slow program gets the newest pose and never a queue. */
  | { t: 'frame'; n: number; entered: string | null; f: Float32Array }
  | { t: 'report'; host: string; kind: ReportKind; about: number; message: string }
  /**
   * A message of the channel for this host's sandbox, as it came from the other end. The main thread
   * is believed in what it is, not in what a far machine wrote into it: the gate holds `down` to what
   * is written at `NetDown` before it passes it on. The gate does not count these: how many a far
   * machine may send in a second is held by whoever takes them off the network, before they are here.
   */
  | { t: 'net'; host: string; down: NetDown }
  /**
   * The visitor used an action. Passed down as `act` only if the sandbox holds an action of this id,
   * the visitor is inside it, and fewer than `MAX_ACTS_A_SECOND` went down in the last second. One
   * that is not passed is dropped without a word: it is the visitor's doing and no fault of the program.
   */
  | { t: 'act'; host: string; id: number }
  /**
   * A raw mesh the page kept from an earlier visit, to be held to the rule again for a box of this
   * `size` (rule 9): the page believes its own disk no more than a stranger. No sandbox is part of
   * it. The mesh is copied to the gate, so the page keeps its own. It is answered by `placed` with
   * the same `id`, which is the page's to choose.
   */
  | { t: 'place'; id: number; size: [number, number, number]; mesh: RawMesh };

/** A mesh as a program's writer finished it, in the block's frame (the origin in the middle of the box's floor). Nothing has checked it. */
export interface RawMesh { vertices: number; triangles: number; buffer: ArrayBuffer }
/** A mesh that passed the rule (`mv_mesh::place`), in the frame of the block's corner, which is the frame the world's one material for outsides cuts at the box in. */
export interface PlacedMesh { vertices: number; triangles: number; buffer: ArrayBuffer }
/**
 * Why the rule gave no placed mesh: the fixed name of the rule the mesh broke (`mesh-vertices`,
 * `mesh-triangles`, `mesh-length`, `mesh-not-finite`, `mesh-kind`, `mesh-index` or `mesh-outside`)
 * and the rule's sentence about it. One more code is the gate's own, `no-box`: the size the mesh was
 * to be held to is not three whole numbers of metres from 1 to `MAX_BOX_SIDE`, which is no box a
 * program's version declares, so the rule was not asked.
 */
export interface Refused { code: string; message: string }

/**
 * What the gate hands the main thread. A batch is posted when something that passed is there to hand
 * over, at most one for each host between two `frame`s (what comes meanwhile is folded in: later
 * values win), and without waiting for the next `frame`, so a state is drawn in the page's next
 * picture. `items` have passed every check and keep the order they were sent in. Buffers are moved.
 *
 * `out` is what the sandbox said to the other end of its block and the gate let through: every `send`
 * and `share`, in the order they were sent, none merged with another (the gate reads no JSON, so it
 * cannot lay one patch over another). At most `MAX_WAITING_OUT` wait in one batch (./checks.ts).
 *
 * `tick` is the newest tick that was answered since the batch before, or 0 if none was. With it, `ctl`
 * is what that answer asked, held to its ranges, or null if it asked for nothing (rule 10). With a
 * `tick` of 0 `ctl` is null and says nothing: what was asked before still stands.
 *
 * `opening`, in everything that is of one sandbox, is the number its `open` came with.
 */
export type FromGate =
  | { t: 'batch'; host: string; opening: number; items: Item[]; state: State | null; built: boolean;
      logs: { level: number; text: string }[]; fails: Extract<Up, { t: 'fail' }>[];
      reports: { kind: ReportKind; about: number; message: string }[]; held: Held; out: NetUp[]; tick: number; ctl: Float32Array | null }
  /**
   * The answer of a sandbox's outside phase (rule 9), posted at once and never folded into a batch.
   * Whatever of this host waited for a batch is handed over first, so what the program said before
   * it answered is heard before this. `raw` is the mesh as it came up and `placed` what the rule
   * made of it, both moved, and both there or neither. `refused`: the rule refused the mesh, which
   * was also reported down. `failed`: the sandbox's own word for why it drew none (`Up`, at
   * `outside`). At most one of a mesh, `refused` and `failed` is there; none of them: the program
   * has no outside. `inside` is the sandbox's word for whether an `init` follows.
   */
  | { t: 'outside'; host: string; opening: number; raw: RawMesh | null; placed: PlacedMesh | null; refused: Refused | null; failed: Failure | null; inside: boolean }
  /** The answer to `place`: the mesh as the rule placed it, moved, or why it gave none. Neither: the mesh was not judged, because the gate failed. */
  | { t: 'placed'; id: number; placed: PlacedMesh | null; refused: Refused | null }
  /** `clock`: the sandbox was asked for its block's outside and did not answer within `LIMITS.outsideMs`. */
  | { t: 'ended'; host: string; opening: number; why: 'protocol' | 'flood' | 'clock'; message: string };

/** What the gate counts for one host. */
export interface Held { bytes: number; objects: number; triangles: number; instances: number; materials: number; lights: number }

// ------------------------------------------------------------------------------------------
// The tables the runtime inside reads
// ------------------------------------------------------------------------------------------

/**
 * The numbers and names of the channel and of control as plain data, for whoever puts the inside of a
 * sandbox together: ./inside/assemble.ts for a visitor's worker, and the host's process for the child
 * its half runs in. ./inside/app.js and ./inside/mv.js are handed this object as `wire`. A pattern
 * goes as its source.
 */
export const APP_TABLES = {
  EVENT_NAME: EVENT_NAME.source, LIFECYCLE_NAMES, MAX_SEND_BYTES, MAX_SENDS_A_SECOND, MAX_SEND_BYTES_A_SECOND, SEND_WINDOW_MS,
  MAX_HELD_SENDS, MAX_HELD_SEND_BYTES, MAX_STATE_BYTES, MAX_SHARE_NAMES, MAX_KEY_CHARS, SHARE_GAP_MS, SHARE_BYTES_A_SECOND,
  MAX_NUMBER, MAX_PLAYERS, MAX_ID, MAX_ACT_LABEL_CHARS, LABEL_STEERS: LABEL_STEERS.source, ACT_DISTANCE, ACT_MOVED, MAX_TEXT_CHARS,
  HAND, PLAYER, CONTROL, KEY_CODES, KEY_BITS, CTL, CTL_FOV, EXIT_MARGIN, PLAYER_HEADROOM,
} as const;
