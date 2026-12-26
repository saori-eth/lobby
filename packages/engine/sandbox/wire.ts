// The wire between a block's program and the page that draws it.
//
// A program is a stranger's code. It runs in the worker of a hidden sandboxed frame (./runtime.ts makes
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
//    block's host hold it to (`mv_mesh::place`: counts, length, known shapes and finishes,
//    valid dimensions, nothing outside the block's box), and hands the main thread the mesh as it came and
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
// 11. Shared things. What a program declares with `person`, `thing` and `history` (./inside/things.js)
//    crosses as bytes of a layout written here (`Body` and `Spot`, at `PLACE_BYTES`) and as JSON of a
//    size. It says once what it declared (`declare`), and the gate holds every `own`, `claim` and
//    `past` that goes up to that, to the role and to the rates: one of the wrong length ends the
//    sandbox, one too many is dropped and reported. A body that comes down was written by a far
//    machine: the gate holds it to the greatest length one can have, and only the runtime inside reads
//    it. This is the second way something a program writes leaves the machine: a visitor's `own` goes
//    with that visitor's pose to the others who are in the same block, numbers from one copy of a
//    program to another copy of it. No clock of anybody's comes down: times count from the first
//    packet this page had from their sender.
// 12. Walls and doors. A program may have the walls and roof of its box stop the visitor from within as
//    from without (`walls` of the world's numbers) and name up to `MAX_DOORS` doors (`DOOR`), each an
//    exit and an arrival. The nearest supplies the arrival from any side. A single spawn uses one record.
//    The gate holds every door to its wall and every place to the box, and reports what it moved. A
//    `leave` item asks the page to put the visitor out by a door. The PAGE keeps the walls, moves the
//    visitor and lets them leave whenever they like: a program can never keep anybody in.
// 13. Panels. A program's panels cross as plain values of the fixed shapes of `PANEL_PROPS`: no CSS, no
//    colour name and no string but the fixed names and a `uitext`'s `value`, which is drawn as letters and
//    never read. The gate holds every node to its kind's props and to `PANEL_LIMITS`, and a pointer event
//    down to a node the sandbox holds with a handler for it (see "panels" below).
// 14. Physics. A program may load PhysX into its own copy (`physics.start()` of 'mv'), and asks for it
//    with one `physics` message. The gate holds every sandbox to one: a second ends it (`protocol`).
//    The gate loads the two files once (a page's from its own origin, a host's from the engine's own
//    dependency) and sends each sandbox that asks a copy of both, never what it keeps. The world a program makes of them is its own and never
//    crosses: what crosses is what is drawn. An object that carries `OBJ.SOLID` stands in the way of
//    people while it is visible, and an object's `belt` carries whoever stands on it, each number held
//    to `MAX_BELT_SPEED`. The gate counts the solids held against `LIMITS.solids` and their triangles
//    against `LIMITS.solidTriangles`, and takes the flag off one that would pass either, which is then
//    drawn and passable, and reported (`limit`). A `push` item adds a speed to the visitor as the page
//    walks them, each number held to `MAX_PUSH_SPEED`: at most `MAX_PUSHES_A_SECOND` are taken, more
//    are dropped and reported, one that comes while the visitor is outside is dropped without a word,
//    and one from the host's sandbox ends it (`protocol`). Whether the visitor is pushed is the PAGE's
//    choice, as with everything that moves them.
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
  | 'bytes' | 'textureSide' | 'lights' | 'shadowLights' | 'shadowSide'
  | 'nodes' | 'nodeCost' | 'sampledWork' | 'materialTextures' | 'frameBytes' | 'programBytes' | 'voices'
  | 'actions' | 'outsideMs' | 'buffers' | 'computeWork' | 'emitters' | 'solids' | 'solidTriangles';

/**
 * What the page will hold and draw for one block, on a desktop. The program's own time and memory are
 * not limited, and nor is how much it draws: things, triangles, instances and materials are as many as the
 * author likes, since an inside is made and run only for whoever is at its door or in it. A headset's page
 * will use smaller numbers; none is measured yet.
 *
 * - `bytes`: attributes, indices, textures (width x height x bytes a texel x 4/3) and sounds held.
 * - `sampledWork`: separate work allowance for sampled WGSL calls in one surface material.
 * - `nodes`: entries in one node table. `nodeCost`: the sum of the costs of the entries (see ./ops.ts) of
 *   all the tables of one material together, or of one of the world's tables. Both are measured
 *   (apps/web/tests/runtime/nodes.mjs, an RTX 3070): the dearest material these allow was first drawn in about a
 *   quarter of a second on WebGPU and on WebGL 2. The street's dearest material costs 458, its final
 *   colour 840, its longest table has 215 entries.
 * - `frameBytes`: the bytes of one `state`.
 * - `actions`: `act` items held: the places where the page may show the visitor a prompt.
 * - `outsideMs`: the milliseconds a sandbox that was asked for its block's outside has to answer,
 *   from the moment the gate sends it its `start`. They cover the loading of every file of the
 *   program (code at the top level of a file runs then) and the one call of `outside`. It equals
 *   `mv_mesh::VISITOR_OUTSIDE_MS`; a block's host allows its own check less (`HOST_OUTSIDE_MS`).
 * - `buffers`: storage buffers (`buf` items) held. Their bytes count in `bytes`, and each holds at most
 *   `MAX_BUFFER_COUNT` values.
 * - `computeWork`: what the compute steps of one picture cost together: for each step, its count times
 *   the cost of its tables (see ./ops.ts) and one more. Measured with apps/web/tests/runtime/compute.mjs
 *   (measure) on an RTX 3070: steps of this much work took at most about half a millisecond a picture
 *   (hashes and noises over a million elements; arithmetic far less), and a WGSL step sixteen times
 *   over it 1.5 ms. A phone's GPU is some tens of times slower, which is what the limit leaves room for.
 *   What the emitters held keep for themselves (`emitters`) is part of it: the steps and the calls of
 *   world.compute() have what is left.
 * - `emitters`: `emitter` items held. Each keeps `births` x (the cost of its spawn's tables + `EMIT_WORK`)
 *   of every picture's `computeWork` for itself, whether it starts anything or not.
 * - `solids`: objects that carry `OBJ.SOLID`, an instanced mesh counting each instance it draws
 *   (rule 14). The page cooks a copy of each into its own world before anybody enters.
 * - `solidTriangles`: the triangles of those, an instanced mesh's for each instance.
 */
export const LIMITS: Readonly<Record<LimitName, number>> = {
  bytes: 1024 * 1024 * 1024,
  textureSide: 4096,
  lights: 32,
  shadowLights: 2,
  shadowSide: 2048,
  nodes: 1024,
  nodeCost: 2048,
  sampledWork: 8192,
  materialTextures: 12,
  frameBytes: 4 * 1024 * 1024,
  programBytes: 64 * 1024 * 1024,
  voices: 8,
  actions: 32,
  outsideMs: 4000,
  buffers: 16,
  computeWork: 1 << 26,
  emitters: 8,
  solids: 4096,
  solidTriangles: 300_000,
};

export const MAX_MESSAGES_A_SECOND = 600;
export const MAX_TEXT_CHARS = 500;
/** Ids are whole numbers from 1 to this that the sandbox chooses, one space for each kind of thing. Slots are too, from 0. */
export const MAX_ID = 1 << 24;
/** The most items of one `make`, and the most ids of one `drop`. More of either go in several. */
export const MAX_ITEMS = 16_384;
export const MAX_DROP_IDS = 65_536;
/** The most attributes sent again in one state. */
export const MAX_STATE_ATTRS = 1024;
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
export const OUTSIDE_API = 2;
/** Full-detail costs. The byte cap is 4,096 of the largest (16-point) records and 64 KiB of text of what they are painted with. */
export const MAX_MESH_VERTICES = 131_072;
export const MAX_MESH_TRIANGLES = 65_536;
export const MAX_MESH_BYTES = 418_126;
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
// packages/engine/extras/program/ProgramFrames.ts, which writes these messages as the bytes that travel between two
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
 * The host half's store (STORE in ../program.d.ts): what a block's host keeps of its program for good,
 * on its own machine. A key is 1 to `MAX_STORE_KEY_CHARS` characters (UTF-16 units) of whole text, and
 * its value the JSON of one value, 1 to `MAX_STORE_VALUE_BYTES` UTF-8 bytes. Each key counts its own
 * UTF-8 bytes, its value's and `STORE_ENTRY_BYTES` toward `MAX_STORE_BYTES`, the most one block keeps.
 */
export const MAX_STORE_KEY_CHARS = 128;
export const MAX_STORE_VALUE_BYTES = 65536;
export const MAX_STORE_BYTES = 16 * 1024 * 1024;
export const STORE_ENTRY_BYTES = 64;
/**
 * The pace of the store. A change counts the UTF-8 bytes of its key and of its value (none for one that
 * takes the key away) and `STORE_ENTRY_BYTES`, and one `store` at most `MAX_STORE_MESSAGE_BYTES` of them:
 * room for the largest change. The runtime at the host sends no `store` sooner than `STORE_GAP_MS` after
 * the last, nor sooner than the last one's bytes take at `STORE_BYTES_A_SECOND`. The gate counts the same
 * two as the shared state's pace is counted, with buckets that hold `SHARE_SLACK_MS` more.
 */
export const STORE_GAP_MS = 250;
export const STORE_BYTES_A_SECOND = 65536;
export const MAX_STORE_MESSAGE_BYTES = 67584;
/**
 * What the host half may ask of the web (FETCH in ../program.d.ts): a request to any site over HTTPS,
 * which the block's host makes and only to a public address. At most `MAX_FETCHES_WAITING` wait for their
 * answer at once and `MAX_FETCHES_A_MINUTE` are asked in any minute. A URL is at most `MAX_URL_CHARS`
 * characters, a request has at most `MAX_FETCH_HEADERS` headers whose names and values are
 * `MAX_FETCH_HEADER_BYTES` bytes together, and a body of at most `MAX_FETCH_BODY_BYTES` (none for GET and HEAD). An
 * answer is at most `MAX_FETCHED_BYTES` and comes within `FETCH_MS`, after at most `MAX_REDIRECTS`
 * redirects, or is an error.
 */
export const MAX_FETCHES_WAITING = 8;
export const MAX_FETCHES_A_MINUTE = 120;
export const MAX_URL_CHARS = 2048;
export const MAX_FETCH_HEADERS = 64;
/** The names and values of all the headers of a request or an answer, in bytes: with the body, the URL and the quoting this keeps a request within one line of a host's channel. */
export const MAX_FETCH_HEADER_BYTES = 16384;
export const MAX_FETCH_BODY_BYTES = 65536;
export const MAX_FETCHED_BYTES = 1024 * 1024;
export const FETCH_MS = 60_000;
export const MAX_REDIRECTS = 5;
export const FETCH_METHODS: readonly string[] = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'];
/** A header's name: a token of HTTP, in lower case. */
export const HEADER_NAME = /^[!#$%&'*+.^_`|~0-9a-z-]{1,128}$/;
/** The headers a request may not set, since the host sets them or they are about the connection, and the beginnings of names that may not be either. */
export const FORBIDDEN_HEADERS: readonly string[] = [
  'accept-charset', 'accept-encoding', 'access-control-request-headers', 'access-control-request-method', 'connection', 'content-length',
  'cookie', 'cookie2', 'date', 'dnt', 'expect', 'host', 'keep-alive', 'origin', 'referer', 'set-cookie', 'te', 'trailer',
  'transfer-encoding', 'upgrade', 'user-agent', 'via',
];
export const FORBIDDEN_HEADER_STARTS: readonly string[] = ['proxy-', 'sec-'];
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

// ---- shared things (rule 11) ----
//
// THE TWO LAYOUTS, little-endian. The program's runtime writes and reads them (./inside/things.js);
// the gate knows their lengths and the rest of the engine nothing of them.
//
//   state    in the order declared: a number is an f32, true or false a u8 that is 1 or 0
//   place    x, y, z, each a u16: a 65,535th of the box's side, from the wall at the low end;
//            then how it is turned, a u32: the number of the largest part of the quaternion x, y, z, w
//            in its lowest 2 bits, then the other three in their order, 10 bits each, from -0.7071 to 0.7071
//   Body     what one copy says with each of its packets (`own`, `near`): its person's state (no
//            bytes from the host half), then for each thing of its own that moves: u8 index, place, state
//   Spot     one thing for good (`claim`, `things`): place, state, then its speed, 3 x f32, in metres a second

/** The most things of a program, the most bytes of state of one, and the most bytes of `person`. */
export const MAX_THINGS = 256;
export const MAX_THING_STATE_BYTES = 64;
export const MAX_PERSON_BYTES = 64;
/** The most things one visitor has at a time. */
export const MAX_VISITOR_THINGS = 16;
/** The bytes of a place and of a speed. A spot is both with the thing's state between them: 22 to 86 bytes. */
export const PLACE_BYTES = 10;
export const SPEED_BYTES = 12;
export const MAX_SPOT_BYTES = PLACE_BYTES + MAX_THING_STATE_BYTES + SPEED_BYTES;
/**
 * The longest body of a visitor's copy and of the host half: what one packet carries. Whatever moves of
 * a copy's own and does not fit takes turns with the rest (./inside/things.js), so how many things a
 * program has costs no more bytes. A visitor's is small so that a link through a node keeps its room.
 */
export const MAX_VISITOR_BODY_BYTES = 226;
export const MAX_HOST_BODY_BYTES = 864;
/** The fastest a spot may say that a thing is along each axis, in metres a second. The runtime brings a faster one down to it. */
export const MAX_THING_SPEED = 100;
/**
 * How many claims a sandbox may make: so many a second, and so many saved up. A visitor has sixteen
 * things at the most. The host half has all of them, and they may come to rest in one moment. The runtime
 * counts the same and lets a claim wait until there is room.
 */
export const CLAIMS: Readonly<Record<Role, { aSecond: number; saved: number }>> = { visitor: { aSecond: 10, saved: 20 }, host: { aSecond: 40, saved: 64 } };
/** How many bodies of one sender are kept while a tick waits, and by the runtime for a thing whose new owner it has not heard of yet. */
export const MAX_KEPT_BODIES = 4;
/**
 * The history: the most UTF-8 bytes of one entry as JSON; of all of them since it was last emptied, each
 * counted with one byte more for its length; and, counted the same, of those in one `past`.
 */
export const MAX_ENTRY_BYTES = 255;
export const MAX_HISTORY_BYTES = 262_144;
export const MAX_PAST_BYTES = 4096;
/**
 * The host half's runtime sends no `past` sooner than this after the last one, in milliseconds. The
 * gate fills a bucket at this pace and holds `SHARE_SLACK_MS` of it more than such a runtime needs.
 */
export const PAST_GAP_MS = 40;

// ---- control (rule 10) ----

/**
 * The keys and mouse buttons a program may read, by the name a `KeyboardEvent.code` has: the place of
 * a key on the keyboard, whatever letter is printed on it. A key's place in this list is its bit in a
 * tick's `CONTROL.KEYS`, which has room for 96. Escape belongs to the browser and the page.
 * No program hears of it. `Mouse0`, `Mouse1` and `Mouse2` are the left,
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
/** How far past a wall a program may stand its visitor, in metres. It is more than how far past it they are let go (STEP in ../systems/ClientInteriors), so a program can walk its visitor out, and far less than the ground between two blocks. */
export const EXIT_MARGIN = 0.5;
/** How far under the roof of the box the visitor's feet are held, in metres. At the roof the page would take them to be outside while they stand in the box's footprint. */
export const PLAYER_HEADROOM = 2;
/** How many times in any one second a sandbox may begin to ask for its visitor. An answer that begins once more counts as asking for nothing, so a program that goes on asking has its visitor when the second is over. */
export const MAX_TAKES_A_SECOND = 2;

// ---- physics (rule 14) ----

/** The fastest a belt carries anybody along each axis, in metres a second: what each of its numbers is held to. */
export const MAX_BELT_SPEED = 20;
/** The most one `push` adds to the visitor's speed along each axis, in metres a second, and how many the gate takes in any one second. */
export const MAX_PUSH_SPEED = 30;
export const MAX_PUSHES_A_SECOND = 20;
/**
 * The file of a program that says which version of the contract it is written for (`api`), as its host
 * packs it with the rest (../extras/host/HostFolder), and what a program that says none is taken for.
 */
export const API_FILE = 'block.json';
export const DEFAULT_API = 1;
/** The longest `API_FILE` that is read, in bytes: as long as a host takes one. */
const API_FILE_BYTES = 256 * 1024;

/**
 * The version of the contract a program is written for, as the `api` of its `API_FILE`: a whole number
 * from 1, else `DEFAULT_API`. The page and the host's process both read it so, from the files every copy
 * of the program is given, and it goes down in `start`.
 */
export function programApi(files: readonly (readonly [path: string, bytes: Uint8Array])[]): number {
  const found = files.find(([path]) => path === API_FILE);
  if (!found || found[1].byteLength > API_FILE_BYTES) return DEFAULT_API;
  try {
    const said: unknown = (JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(found[1])) as { api?: unknown } | null)?.api;
    return Number.isSafeInteger(said) && (said as number) >= 1 ? (said as number) : DEFAULT_API;
  } catch {
    return DEFAULT_API;
  }
}

/**
 * What the page says of one thing while the program goes on (the contract's ReportKind).
 * `outside-refused`: the mesh of the block's outside broke the rule (rule 9). The message is the
 * rule's code and its sentence, which names the broken constraint.
 * `undelivered`: a message of the channel was not passed on although nothing in it is over a limit: a
 * `send` from a visitor's copy that its host has not welcomed, or a `welcome`, `patch` or `event`
 * handed to the gate for a sandbox it is not for, with a value the wire does not allow, or that is no
 * message at all.
 */
export type ReportKind = 'limit' | 'material-refused' | 'material-failed' | 'not-mirrored' | 'threw' | 'clamped' | 'undelivered' | 'outside-refused';

// ---- panels (rule 13) ----
//
// A program's panels (`panel` of 'mv'): boxes, text and pictures laid out as CSS's flexbox does it, standing
// in the inside or fixed on the screen, which the page draws with its own panels (../nodes/UI.ts) and points
// at with its own pointer (../systems/ClientPointer.ts). What a program wrote as CSS (`padding: '12px 16px'`,
// `border: '1px solid #fff'`) is read inside the sandbox (./inside/css.js) into the plain values below, and
// only those cross: no CSS text, no colour name, no string but the names of the fixed sets here and the
// text of a `uitext` (`value`), which is only ever drawn as letters.
//
// A panel crosses as one `panel` item: its nodes, the `ui` first, each after its parent, each a handle the
// sandbox chose (whole, 1 to `PANEL_LIMITS.handles`, one space for each panel), its kind, its parent's handle
// (0 for the `ui`), the props it set (`PanelProps`, by `PANEL_PROPS`) and the pointer handlers it has (a set
// of `PANEL_EVENT` bits). Sent again with the same id it replaces the panel whole. `panelset` changes props
// and handlers of nodes that are there, and is how a panel changes from frame to frame. The `ui` takes a
// slot as an object does, so where it stands and whether it is shown go with the `state`.
//
// The page says where the pointer is and what it pressed (`pointer` down, and `screen` and `pointer` in a
// tick). The gate passes a `pointer` on only for a node of a panel the sandbox holds and that has a handler
// of that type, while the visitor is inside, at most `MAX_POINTERS_A_SECOND` in a second.

/** The kinds of node a panel is made of. */
export const PANEL_KINDS = ['ui', 'uiview', 'uitext', 'uiimage'] as const;
export type PanelKind = (typeof PANEL_KINDS)[number];
/** The pointer handlers a node may have, as bits of a node's `e`, and the `type` of a `pointer`. */
export const PANEL_EVENT = { down: 1, up: 2, enter: 4, leave: 8 } as const;
export type PanelEventType = keyof typeof PANEL_EVENT;

/**
 * What the page holds for one block's panels. `handles` is the highest handle in one panel. `text` is
 * the characters of every `value` together. `changes` is the nodes one `panelset` may name.
 */
export const PANEL_LIMITS = { panels: 64, nodes: 1024, handles: 4096, depth: 32, text: 32 * 1024, value: 1000, changes: 1024 } as const;
export const MAX_POINTERS_A_SECOND = 120;

/** A length: pixels of the panel, or a share of what holds it as `[percent]`. */
export type PanelLength = number | [percent: number];
/** A colour as the screen shows it, as CSS writes it: red, green, blue and alpha, each 0 to 1. */
export type PanelColor = [r: number, g: number, b: number, a: number];
/** A gradient: `linear` at `angle` degrees as CSS's (0 is to the top, 90 to the right), or `radial` from the middle; 2 to 4 stops, each a colour and where, 0 to 1. */
export interface PanelGradient { g: 'linear' | 'radial'; angle: number; stops: [r: number, g: number, b: number, a: number, at: number][] }
/** A box shadow: offset, blur, spread in pixels, colour, and 1 for `inset`. */
export type PanelShadow = [x: number, y: number, blur: number, spread: number, r: number, g: number, b: number, a: number, inset: 0 | 1];
/** A text shadow: offset and blur in pixels, and colour. */
export type PanelTextShadow = [x: number, y: number, blur: number, r: number, g: number, b: number, a: number];
/** A move and a scale of a box as it is drawn, after layout, about its middle: `translate(x, y) scale(sx, sy)`. */
export type PanelTransform = [x: PanelLength, y: PanelLength, sx: number, sy: number];
/** A transition: the prop it eases (one of `PANEL_EASED`), over so many milliseconds, how, after so many. */
export type PanelTransition = [prop: string, ms: number, easing: (typeof PANEL_EASINGS)[number], delay: number];
export const PANEL_EASINGS = ['linear', 'ease', 'ease-in', 'ease-out', 'ease-in-out'] as const;
/** What a transition can ease: paint, never layout. */
export const PANEL_EASED = ['backgroundColor', 'background', 'borderColor', 'boxShadow', 'opacity', 'transform', 'color', 'textShadow', 'textStroke'] as const;

/**
 * How a prop's value is held, as data, so that the sandbox (./inside/css.js) and the gate (./checks.ts) read
 * one table:
 * - `enum`: one of `of`.
 * - `num`: a finite number from `min` to `max`; `int`: whole; `null` may stand for none (CSS's `auto`).
 * - `len`: a `PanelLength`, pixels from `min` to `max` or a percent from -1000 to 1000; `null` likewise.
 * - `edges`: four lengths, top, right, bottom, left (padding, margin, inset); `corners`: four lengths, top
 *   left, top right, bottom right, bottom left (border radius); `widths`: four numbers (border widths). Of
 *   `edges`, `null` lets a side be null (CSS's `auto`), never the four.
 * - `color`: a `PanelColor`, or null for none where `null`; `colors`: four, one for each side.
 * - `gradient`, `shadows` (at most 2), `textShadows` (at most 2), `stroke` ([width, r, g, b, a]),
 *   `transform`, `transitions` (at most one for each of `PANEL_EASED`): as their types say.
 * - `vec2`: two numbers from `min` to `max`. `bool`. `text`: a string of at most `PANEL_LIMITS.value` characters.
 * - `state`: the props of the node's kind but `value` and the states, laid over its own while it is so.
 * `on` says which kinds take it.
 */
export type PanelRule =
  | { t: 'enum'; of: readonly string[] }
  | { t: 'num' | 'int'; min: number; max: number; null?: true }
  | { t: 'len'; min: number; max: number; null?: true }
  | { t: 'edges' | 'corners'; min: number; max: number; null?: true }
  | { t: 'widths'; min: number; max: number }
  | { t: 'color'; null?: true }
  | { t: 'colors' | 'gradient' | 'shadows' | 'textShadows' | 'stroke' | 'transform' | 'transitions' | 'bool' | 'text' | 'state' }
  | { t: 'vec2'; min: number; max: number };
type On = 'all' | 'ui' | 'text' | 'image';
const SIZE = 16384;
const ALIGN = ['flex-start', 'flex-end', 'center', 'stretch'] as const;
const JUSTIFY = ['flex-start', 'flex-end', 'center', 'space-between', 'space-around', 'space-evenly'] as const;
export const PANEL_PROPS = {
  // Layout, on every node.
  display: { on: 'all', rule: { t: 'enum', of: ['flex', 'none'] } },
  position: { on: 'all', rule: { t: 'enum', of: ['relative', 'absolute'] } },
  inset: { on: 'all', rule: { t: 'edges', min: -SIZE, max: SIZE, null: true } },
  width: { on: 'all', rule: { t: 'len', min: 0, max: SIZE, null: true } },
  height: { on: 'all', rule: { t: 'len', min: 0, max: SIZE, null: true } },
  minWidth: { on: 'all', rule: { t: 'len', min: 0, max: SIZE, null: true } },
  minHeight: { on: 'all', rule: { t: 'len', min: 0, max: SIZE, null: true } },
  maxWidth: { on: 'all', rule: { t: 'len', min: 0, max: SIZE, null: true } },
  maxHeight: { on: 'all', rule: { t: 'len', min: 0, max: SIZE, null: true } },
  aspectRatio: { on: 'all', rule: { t: 'num', min: 0.01, max: 100, null: true } },
  padding: { on: 'all', rule: { t: 'edges', min: 0, max: SIZE } },
  margin: { on: 'all', rule: { t: 'edges', min: -SIZE, max: SIZE } },
  rowGap: { on: 'all', rule: { t: 'num', min: 0, max: SIZE } },
  columnGap: { on: 'all', rule: { t: 'num', min: 0, max: SIZE } },
  flexDirection: { on: 'all', rule: { t: 'enum', of: ['row', 'column', 'row-reverse', 'column-reverse'] } },
  flexWrap: { on: 'all', rule: { t: 'enum', of: ['nowrap', 'wrap', 'wrap-reverse'] } },
  flexGrow: { on: 'all', rule: { t: 'num', min: 0, max: 1000 } },
  flexShrink: { on: 'all', rule: { t: 'num', min: 0, max: 1000 } },
  flexBasis: { on: 'all', rule: { t: 'len', min: 0, max: SIZE, null: true } },
  justifyContent: { on: 'all', rule: { t: 'enum', of: JUSTIFY } },
  alignItems: { on: 'all', rule: { t: 'enum', of: ALIGN } },
  alignSelf: { on: 'all', rule: { t: 'enum', of: ['auto', ...ALIGN] } },
  alignContent: { on: 'all', rule: { t: 'enum', of: [...JUSTIFY, 'stretch'] } },
  overflow: { on: 'all', rule: { t: 'enum', of: ['visible', 'hidden', 'scroll'] } },
  zIndex: { on: 'all', rule: { t: 'int', min: -1000, max: 1000 } },
  // Paint, on every node.
  backgroundColor: { on: 'all', rule: { t: 'color', null: true } },
  background: { on: 'all', rule: { t: 'gradient' } },
  borderWidth: { on: 'all', rule: { t: 'widths', min: 0, max: 256 } },
  borderColor: { on: 'all', rule: { t: 'colors' } },
  borderRadius: { on: 'all', rule: { t: 'corners', min: 0, max: SIZE } },
  boxShadow: { on: 'all', rule: { t: 'shadows' } },
  opacity: { on: 'all', rule: { t: 'num', min: 0, max: 1 } },
  transform: { on: 'all', rule: { t: 'transform' } },
  transition: { on: 'all', rule: { t: 'transitions' } },
  pointerEvents: { on: 'all', rule: { t: 'enum', of: ['auto', 'none'] } },
  disabled: { on: 'all', rule: { t: 'bool' } },
  hover: { on: 'all', rule: { t: 'state' } },
  active: { on: 'all', rule: { t: 'state' } },
  disabledStyle: { on: 'all', rule: { t: 'state' } },
  // Text.
  value: { on: 'text', rule: { t: 'text' } },
  fontSize: { on: 'text', rule: { t: 'num', min: 1, max: 512 } },
  fontWeight: { on: 'text', rule: { t: 'int', min: 100, max: 900 } },
  fontStyle: { on: 'text', rule: { t: 'enum', of: ['normal', 'italic'] } },
  fontFamily: { on: 'text', rule: { t: 'enum', of: ['sans-serif', 'serif', 'monospace'] } },
  color: { on: 'text', rule: { t: 'color' } },
  lineHeight: { on: 'text', rule: { t: 'num', min: 0.5, max: 4 } },
  letterSpacing: { on: 'text', rule: { t: 'num', min: -64, max: 256 } },
  textAlign: { on: 'text', rule: { t: 'enum', of: ['left', 'center', 'right'] } },
  textTransform: { on: 'text', rule: { t: 'enum', of: ['none', 'uppercase', 'lowercase', 'capitalize'] } },
  whiteSpace: { on: 'text', rule: { t: 'enum', of: ['normal', 'nowrap', 'pre-wrap'] } },
  maxLines: { on: 'text', rule: { t: 'int', min: 1, max: 1000, null: true } },
  textOverflow: { on: 'text', rule: { t: 'enum', of: ['clip', 'ellipsis'] } },
  textShadow: { on: 'text', rule: { t: 'textShadows' } },
  textStroke: { on: 'text', rule: { t: 'stroke' } },
  // The panel.
  space: { on: 'ui', rule: { t: 'enum', of: ['world', 'screen'] } },
  size: { on: 'ui', rule: { t: 'num', min: 0.0005, max: 0.1 } },
  billboard: { on: 'ui', rule: { t: 'enum', of: ['none', 'y', 'full'] } },
  pivot: { on: 'ui', rule: { t: 'vec2', min: 0, max: 1 } },
  anchor: { on: 'ui', rule: { t: 'vec2', min: 0, max: 1 } },
  offset: { on: 'ui', rule: { t: 'vec2', min: -SIZE, max: SIZE } },
  interaction: { on: 'ui', rule: { t: 'enum', of: ['cursor', 'reticle'] } },
  // A picture (the second pass): a live `tex` id, and how it fills its box.
  src: { on: 'image', rule: { t: 'int', min: 1, max: 1 << 24, null: true } },
  objectFit: { on: 'image', rule: { t: 'enum', of: ['fill', 'contain', 'cover'] } },
} as const satisfies Record<string, { on: On; rule: PanelRule }>;
export type PanelPropName = keyof typeof PANEL_PROPS;
/** A node's props as they cross: values of the shapes `PANEL_PROPS` says, by name. */
export type PanelProps = Partial<Record<PanelPropName, unknown>>;
/** One node of a panel: its handle, kind, parent's handle (0 for the `ui`), props and handlers (`PANEL_EVENT` bits). */
export interface PanelNode { h: number; n: PanelKind; p: number; v: PanelProps; e: number }
/** What changed of one node: props set since (a prop set back to its default crosses as that default), and its handlers if they changed. */
export interface PanelChange { h: number; v: PanelProps; e?: number }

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
   *
   * `api` is the version of the contract the program is written for (`programApi`). Nothing a copy does
   * differs by it yet: it is here for what a later version does differently.
   *
   * `saved` is what the block's host keeps for the program (its `store`), each key with its value's
   * JSON, as the host's sandbox last wrote it: there only, and left out for nothing kept. The gate
   * believes it, since only its own checks let it be written, and counts from it what the store holds.
   */
  | { t: 'start'; main: string; files: [path: string, bytes: Uint8Array][]; size: [number, number, number];
      limits: Record<LimitName, number>; backend: 'webgpu' | 'webgl2'; immersive: boolean; seed: Uint8Array; role: Role;
      outside: boolean; init: boolean; name: Uint8Array; api: number; saved?: [key: string, json: string][] }
  | { t: 'enter' }
  | { t: 'leave' }
  /**
   * One for each picture while the visitor is inside. `f` is laid out as `TICK` says. `near` is what
   * the other copies said of their people and things since the tick before, left out if there is nothing.
   */
  | { t: 'tick'; n: number; f: Float32Array; near?: Near[]; ui?: PanelTick }
  /** What the page refused or could not do, for the author's tools. `about` is the id or slot it is about, or 0. */
  | { t: 'report'; kind: ReportKind; about: number; message: string }
  | NetDown
  /** The visitor used the action `id`. Only the page says so, and the gate passes it on only as rule 8 says. */
  | { t: 'act'; id: number }
  /**
   * The answer to `physics` (rule 14), once: `glue` is the text of PhysX's JavaScript module as UTF-8,
   * `wasm` its WebAssembly, each a copy of this sandbox's own, moved. Both null and `failed` the sentence
   * that says why when the gate could not have them; `failed` is empty otherwise.
   */
  | { t: 'physics'; glue: Uint8Array | null; wasm: Uint8Array | null; failed: string }
  /** The pointer did `type` on the node `h` of the panel `id` (rule 13). Only the page says so. */
  | { t: 'pointer'; id: number; h: number; type: PanelEventType };

/**
 * What a tick says of panels (rule 13): the screen's size in CSS pixels, and the node the pointer is over,
 * where in its panel's pixels, or nothing. Left out of a tick while the program has no panel.
 */
export interface PanelTick { screen: [width: number, height: number]; pointer: [id: number, h: number, x: number, y: number] | null }

export type Role = 'host' | 'visitor';

/**
 * What one other copy said (rule 11). `from` is the number of its visitor, 0 for the host half.
 *
 * `got` is the bodies that came from it since the tick before, oldest first, perhaps none: each a
 * `Body`, at most `MAX_VISITOR_BODY_BYTES` long, or `MAX_HOST_BODY_BYTES` from the host half. `time` is
 * the sender's clock at the tick that body answered. `moment` is the time, on the same clock, at which
 * this picture shows that sender: for a visitor the moment their avatar is drawn at. At the host half,
 * where nothing is smoothed, it is Infinity.
 *
 * Both are in milliseconds and count from the first packet this page had from that sender, so that no
 * machine's clock reaches a program. A page tells in every tick of everybody whose bodies it has had,
 * since the moment goes on when no body comes. Where a tick is skipped the gate keeps the last
 * `MAX_KEPT_BODIES` of each sender for the next one. A visitor's copy that is not welcomed hears none.
 */
export interface Near { from: number; moment: number; got: { time: number; body: Uint8Array }[] }

/**
 * What the block's host says of one thing: whose it is, and where it was when that was settled.
 *
 * `owner` is the number of the visitor who has it, 0 for the host half. `turn` is a whole number of 32
 * bits that goes up by one at every change of owner. `time` is when it was at `spot`, on the clock of
 * `owner` and counted as in `Near`: the bodies of that owner with a later time are newer than this.
 * `spot` is a `Spot`, or empty: then the thing stands still where this copy saw it last, as when its
 * owner is gone, or as it was declared if this copy never saw it. The same turn and owner again, with a
 * later time, says that the thing came to rest there. `refused`: the copy this is said to
 * asked for the thing and did not get it.
 */
export interface ThingWord { index: number; refused: boolean; owner: number; turn: number; time: number; spot: Uint8Array }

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
 *   the gate takes no `send` and no `claim` of this sandbox and passes nothing else of these down to it.
 * - `things`, to both ends: whose the program's things are (rule 11), at most `MAX_THINGS` of them, each
 *   once. The first after a `welcome` tells of all; until it comes the copy plays alone. A later one
 *   tells of those that changed, or of all again. `shape` is what the host half declared (`Declare`),
 *   0 for nothing: a copy that declared something else says so in the log and goes on playing alone.
 *   At the host half there is no welcome and the first one need not tell of all.
 * - `past`, to a welcomed visitor's sandbox only: entries of the history, as the JSON the host half
 *   wrote, at most `MAX_PAST_BYTES` of them. `round` counts how often the history was emptied: with
 *   another round than the last everything before is gone. `from` is the place of the first of `list`
 *   in its round, from 0. None may be left out, and after a `welcome` they come again from the first. `late`: they are older than a second, as all are to somebody who has just come.
 * - `fetched`, to the host's sandbox only: the answer to one of its requests (`Fetched`).
 */
// Local to the browser and the entered visitor's worker. Never forwarded to a peer.
// Only the page selects a provider, constructs RPC requests and chooses the sender.
export type WalletRequest = {
  t: 'wallet'; id: number; op: 'connect' | 'disconnect' | 'switch' | 'signTypedData' | 'read' | 'send' | 'receipt' | 'balance' | 'hlConnect' | 'hlRead' | 'hlTrade';
  chainId: number; to: string; data: string; value: string;
};
export function walletPrompt(op: WalletRequest['op']) {
  return op === 'connect' || op === 'send' || op === 'switch' || op === 'signTypedData' || op === 'hlConnect' || op === 'hlTrade';
}
export type WalletReply = { t: 'walletResult'; id: number; result: string; error: string; address: string; chainId: number };

export type NetDown =
  | WalletReply
  | { t: 'welcome'; me: number; epoch: number; state: string }
  | { t: 'patch'; state: string }
  | { t: 'event'; name: string; from: number; json: string }
  | { t: 'offline' }
  | { t: 'things'; shape: number; list: ThingWord[] }
  | { t: 'past'; round: number; from: number; late: boolean; list: string[] }
  | Fetched;

/**
 * The answer to a `fetch` of the host's sandbox (`NetUp`), to that sandbox only, once for each: the status
 * (100 to 599), the URL the answer came from at last (at most 8 KiB), the headers with their names in lower
 * case (at most `MAX_FETCH_HEADERS`, with their names and values at most `MAX_FETCH_HEADER_BYTES` together) and the body (at most
 * `MAX_FETCHED_BYTES`); or `error`, a sentence of at most `MAX_TEXT_CHARS` that says why there is none. The
 * gate passes down an answer only for a request that waits, and answers itself, with an error, a request it
 * refused and an answer that is not as the wire says: a request is always answered once.
 */
export type Fetched =
  | { t: 'fetched'; id: number; status: number; url: string; headers: [name: string, value: string][]; body: Uint8Array }
  | { t: 'fetched'; id: number; error: string };

/** The most bytes of the URL an answer says it came from. */
export const MAX_FETCHED_URL_BYTES = 8192;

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
 * the page has not answered yet, or the program was silent); 1, it does; 2, repeated silences ended
 * the hold for this visit, and asking again gets nothing until they have left and come in again.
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
   * to `MAX_MESH_TRIANGLES`; `buffer` a plain ArrayBuffer (not shared, not resizable) of at most
   * `MAX_MESH_BYTES`, transferred to the gate. Rust checks every record and recomputes both counts.
   *
   * `failed` is why the phase gave no mesh although one was to be drawn: the program did not load,
   * it is none at all (`no-program`), or its `outside` failed. This failure comes in this message
   * alone and never as a `fail` of its own, so that whoever reads the answer need not guess which of
   * the failures a program raised was the outside's. A mesh and a failure together are a breach.
   * Both null: the main file exports no `outside`. `inside` says whether an inside follows: the
   * program loaded and its main file exports a function `init`.
   */
  | { t: 'outside'; mesh: { vertices: number; triangles: number; buffer: ArrayBuffer } | null; failed: Failure | null; inside: boolean }
  | NetUp
  /** PhysX for this copy (rule 14): at most once, answered with `physics` down. */
  | { t: 'physics' };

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
 * - `declare`, from both ends: once, before `built`, and only from a program that declares shared
 *   things. `shape` is a hash of the names, kinds and sizes of all it declared, 1 to 2^32 - 1, the same
 *   in every copy of one program. `person` is the bytes of a person's state, `things` those of each
 *   thing's, in the order declared: a thing goes by its place in this list.
 * - `claim`, from both ends: something this copy did with the thing `index`. `what`: 0, it takes it; 1,
 *   it gives it to the host half; 2, it has come to rest. `turn` is the turn this copy last heard of the
 *   thing, so also the old one in what follows a take that is not answered yet. `spot` is where the
 *   thing is and how fast, a `Spot` of exactly the length declared. Claims keep the order they were made
 *   in. The gate takes `CLAIMS` of them, and none from a visitor's sandbox that is not welcomed.
 * - `past`, from the host's sandbox only: the history was emptied, if `clear` says so, and then these
 *   entries were added, each the JSON of one, 1 to `MAX_ENTRY_BYTES` bytes. At most `MAX_PAST_BYTES` in
 *   one message and `MAX_HISTORY_BYTES` since it was last emptied, at the pace written at `PAST_GAP_MS`.
 * - `fetch`, from the host's sandbox only, and never to the other end: a request to the web, which whoever
 *   carries the channel makes (`Fetched` is the answer). `id` is the program's own number for it, 1 to
 *   2^32 - 1, none that waits for an answer. `url` is `https:`, names no user or password and is at most
 *   `MAX_URL_CHARS` long; `method` is one of `FETCH_METHODS`; each header is a name that matches
 *   `HEADER_NAME` and is not forbidden (`FORBIDDEN_HEADERS`, `FORBIDDEN_HEADER_STARTS`), with a value of
 *   whole text without CR, LF or NUL, `MAX_FETCH_HEADERS` of them whose names and values are at most
 *   `MAX_FETCH_HEADER_BYTES` together; `body`
 *   is at most `MAX_FETCH_BODY_BYTES`, and null for GET and HEAD. At most `MAX_FETCHES_WAITING` wait and
 *   `MAX_FETCHES_A_MINUTE` are asked in any minute.
 * - `store`, from the host's sandbox only, and never to the other end: changes of the program's store,
 *   which whoever carries the channel hands to where the block's host keeps it, in order. Each is a key
 *   and the JSON of its new value, or null for a key that is taken away, as the wire says at
 *   `MAX_STORE_KEY_CHARS`; together at most `MAX_STORE_MESSAGE_BYTES`, at the pace written at
 *   `STORE_GAP_MS`. What the store holds after the message is at most `MAX_STORE_BYTES`.
 *
 * What is a breach and what is dropped is written at the top of ./checks.ts.
 */
export type NetUp =
  | WalletRequest
  | { t: 'send'; name: string; json: string; to: number; epoch: number }
  | { t: 'share'; set: string; del: string[] }
  | Declare
  | Claim
  | { t: 'past'; clear: boolean; list: string[] }
  | { t: 'store'; list: [key: string, json: string | null][] }
  | { t: 'fetch'; id: number; url: string; method: string; headers: [name: string, value: string][]; body: Uint8Array | null };

export interface Declare { t: 'declare'; shape: number; person: number; things: number[] }
export interface Claim { t: 'claim'; what: 0 | 1 | 2; index: number; turn: number; spot: Uint8Array }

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
  | { k: 'tex'; id: number; w: number; h: number; layers?: number; format: TexFormat;
      data: Uint8Array | Uint16Array | Float32Array | null; bitmap: ImageBitmap | null;
      wrap: [Wrap, Wrap]; filter: [min: Filter, mag: Filter]; mips: boolean; aniso: number; srgb: boolean; flip: boolean;
      repeat: [number, number]; offset: [number, number] }
  /** A value the program changes from JavaScript and a node table reads. `count` above 1 is an array read by index. `value.length` is count x the type's size. */
  | { k: 'uni'; id: number; type: UniType; count: number; value: Float32Array }
  /**
   * A storage buffer: `count` values of `type`, on the GPU, which the compute steps write and the
   * surfaces read (op `buffer`). `value.length` is count x the type's size. Sent again with the same id,
   * type and count it replaces what the buffer holds; with another type or count it is refused.
   */
  | { k: 'buf'; id: number; type: UniType; count: number; value: Float32Array }
  /**
   * The compute steps of the block, run on the GPU before each picture of the inside, `steps` in
   * order every picture and `once` before them once. `steps` replaces the steps before, from the
   * picture `once` has run in; `null` keeps them. A step runs its tables once for each whole number `i`
   * from 0 to `count`, and puts the value of each `writes` table into element `i` of its buffer (see
   * `ComputeStep`). A sandbox sends one for each call of world.compute(), in order, the last of a frame
   * with the frame's new `steps` if there are any and the others with `null`, and the gate may join
   * those that wait into one: `calls`, which only the gate writes, is how many of `once` each call
   * gave, in order, and the page runs the steps of one call in one picture. Without it `once` is one call.
   */
  | { k: 'compute'; steps: ComputeStep[] | null; once: ComputeStep[]; calls?: number[] }
  /**
   * A material. `num`, `colors`, `maps` and `nodes` hold only the keys of `MAT_NUMBERS`, `MAT_COLORS`,
   * `MAT_MAPS` and `MAT_NODES` that this `type` has; a key left out keeps three's default. `flags` is
   * a set of `MAT`. `maps` name live `tex` ids. A material the page refuses or cannot compile is drawn
   * plain magenta and reported.
   */
  | { k: 'mat'; id: number; name: string; type: MatType; num: Record<string, number>; colors: Record<string, Rgb>;
      flags: number; maps: Record<string, number>; nodes: Record<string, NodeTable> }
  /**
   * A drawn thing. `slot` is its place in the matrices of a `state`: whole, from 0 to `MAX_ID`,
   * held by no other object or light. `geom` is 0 for a sprite. `count` is the instances drawn (kind
   * `inst`: its geometry has a per-instance `instanceMatrix` of n 16 and may have `instanceColor` of
   * n 3), else 1. `flags` is a set of `OBJ`. `order` is three's renderOrder, clamped to +-1000.
   * `belt` is the speed it carries whoever stands on it with, in metres a second in the block's frame,
   * each number clamped to `MAX_BELT_SPEED`, or null (rule 14). Only an object that is `SOLID` and a
   * mesh or an instanced one carries anybody, and only that may have `SOLID`.
   */
  | { k: 'obj'; id: number; name: string; kind: ObjKind; geom: number; mat: number; slot: number; flags: number;
      order: number; pass?: number; count: number; belt: [number, number, number] | null }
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
      backgroundNode: NodeTable | null; env: number; post: NodeTable | null; doors: number[] }
  /**
   * The visitor is to leave the block (rule 12): by the door at `door` of the world's `doors`, or at the point of
   * entry if it is -1. It means something only while the visitor is inside, and only at a visitor.
   */
  | { k: 'leave'; door: number }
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
  /**
   * An emitter: particles the program starts on the GPU. `capacity` is the slots the page gives out in
   * turn, 0 to capacity - 1 and then round again, so that the oldest are taken back, alive or not:
   * whole, from 1 to `MAX_BUFFER_COUNT`, and at most the count of every buffer `spawn` writes. `births`
   * is the most particles it starts in one picture, whole, from 1 to `capacity`. `params` is how many
   * vec4s each of its emits carries, 0 to `MAX_EMIT_PARAMS`.
   *
   * `spawn` is a step run once for each particle started, and never again for it. Its tables are
   * `spawn` tables, held to the rules a step's tables are: in them `instanceIndex` is the new particle's
   * slot, and `emitParam`, `emitNth`, `emitCount` and `emitRandom` (./ops.ts) are what its emit carried;
   * an `emitParam` of a vec4 past `params` is refused. Its `count` is `births`. A buffer it writes is
   * written by no other emitter held. Its `work`, births x (the
   * cost of its tables + `EMIT_WORK`), is written only by the gate, and is kept out of every picture's
   * `computeWork` for as long as the emitter is held (`LIMITS.emitters`). A sandbox sends it once, after
   * the buffers and uniforms it reads, and drops it with `drop` of `emitter`.
   */
  | { k: 'emitter'; id: number; capacity: number; births: number; params: number; spawn: ComputeStep }
  /**
   * The emits of the emitter `id`, oldest first: each starts `n[e]` particles, with the `params` x 4
   * numbers at `v[e * params * 4]` (laid out as the program packed them, `MAX_EMIT_PARAMS`). `n` has 1 to
   * `MAX_EMITS` counts, each whole and cut to 1 to the emitter's `births`; `v.length` is n.length x
   * params x 4. A number of `v` that is not finite becomes 0 and is reported (`clamped`); the others are
   * cut to +-1e30 (as a float holds it). An emit is used once: the page starts its particles in the
   * next picture of the inside that has room for them and has run the calls of world.compute() that
   * came before it, before its steps, or lets it go after `EMIT_MAX_AGE_MS`. A sandbox sends at most
   * one for each emitter in a frame, after its compute items; those that wait at the gate are joined
   * into one, which goes after the compute items that wait, and the newest `MAX_EMITS` kept. One for an
   * emitter that is not there is let go without a word: it was dropped on the way.
   */
  | { k: 'emit'; id: number; n: number[]; v: Float32Array }
  /**
   * A speed to add to the visitor as the page walks them, in metres a second in the block's frame, each
   * number clamped to `MAX_PUSH_SPEED` (rule 14). From a visitor's sandbox only, while the visitor is
   * inside. Those that wait for one batch are added together.
   */
  | { k: 'push'; v: [number, number, number] }
  /**
   * A panel (rule 13), whole: `nodes` as `PanelNode` says, the `ui` first and each after its parent, a `uitext` and
   * a `uiimage` with nothing under them. `slot` is its place in the matrices of a `state`, held as an object's is.
   * Sent again with the same id it replaces the panel.
   */
  | { k: 'panel'; id: number; slot: number; nodes: PanelNode[] }
  /** Props and handlers of the nodes of the panel `id` that changed. A handle that is not there is refused. */
  | { k: 'panelset'; id: number; set: PanelChange[] }
  /** Unknown ids are ignored. Dropping a thing something else still uses drops that too. */
  | { k: 'drop'; what: 'geom' | 'tex' | 'uni' | 'buf' | 'mat' | 'obj' | 'light' | 'sound' | 'voice' | 'act' | 'emitter' | 'panel'; ids: number[] };

/**
 * One compute step. Every table is a `compute` table and is computed for each `i` (its `instanceIndex`)
 * from 0 to `count - 1`; then each value goes into element `i` of the buffer it names. All tables of a
 * step read the buffers as they were before the step, so a step that writes a buffer may read it only
 * at its own element (`buffer` of `instanceIndex`), never another's. `count` is at most the count of
 * every buffer the step writes. At most `MAX_STEP_WRITES` writes, each to another buffer. `work` is
 * what the step costs of one picture's `computeWork`, count x (the cost of its tables + 1): the gate
 * writes it into the steps it hands the page, which runs as many waiting steps in one picture as that
 * holds. A sandbox sends none.
 *
 * An emitter's spawn is a step too, held to the same rules, with `spawn` tables. Its `i` is the slot of
 * a particle started, its `count` is the emitter's `births`, and its `work` is births x (the cost of its
 * tables + `EMIT_WORK`).
 */
export interface ComputeStep { count: number; writes: { buf: number; table: NodeTable }[]; work?: number }
/** What checked compute steps cost of one picture's work together, by the `work` the gate wrote into each. */
export const computeWorkOf = (steps: readonly ComputeStep[]): number => steps.reduce((sum, step) => sum + (step.work ?? 0), 0);
/** The most compute steps in one `compute` item, run once or every picture, and the most writes of one step. */
export const MAX_COMPUTE_STEPS = 16;
export const MAX_STEP_WRITES = 8;
/**
 * The most compute steps to run once that wait for a picture: the most a sandbox sends in one frame
 * (./inside/remote.js), the most the gate keeps in the compute items that wait for one batch
 * (./checks.ts), and, with one picture's more, the most the page keeps (./compute.ts). The oldest beyond
 * are let go, and that is said.
 */
export const MAX_ONCE_WAITING = 4 * MAX_COMPUTE_STEPS;
/** The most values in one storage buffer. */
export const MAX_BUFFER_COUNT = 1 << 20;
/**
 * The most emits of one emitter: in one frame of the program (more and `emit` gives false), waiting at
 * the gate, and waiting at the page; and the most emits of one emitter whose particles start in one
 * picture (the rows of the page's search).
 */
export const MAX_EMITS = 64;
/** The most vec4s one emit carries to its spawn: 16 numbers. */
export const MAX_EMIT_PARAMS = 4;
/** The most `emitRandom` numbers of one spawn: `rand()` called this many times. */
export const MAX_EMIT_RANDOMS = 32;
/** What the page adds to the cost of each particle an emitter may start: finding its emit (a search of six turns) and reading its numbers. */
export const EMIT_WORK = 16;
/** An emit that has waited longer than this for a picture, in milliseconds, is let go without a word: a throw is for its moment. */
export const EMIT_MAX_AGE_MS = 250;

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

export type TexFormat = 'rgba8' | 'r8' | 'rg8' | 'rgba16f' | 'rgba32f';
export type Wrap = 'repeat' | 'clamp' | 'mirror';
export type Filter = 'nearest' | 'linear' | 'mip';
export type UniType = 'float' | 'vec2' | 'vec3' | 'vec4';
export type MatType = 'standard' | 'physical' | 'basic' | 'points' | 'sprite' | 'line';
export type ObjKind = 'mesh' | 'inst' | 'points' | 'line' | 'segments' | 'sprite';
export type LightKind = 'ambient' | 'hemisphere' | 'directional' | 'point' | 'spot';
export type Tone = 'none' | 'aces' | 'agx' | 'neutral' | 'reinhard';

export const TEX_CHANNELS: Readonly<Record<TexFormat, number>> = { rgba8: 4, r8: 1, rg8: 2, rgba16f: 4, rgba32f: 4 };
export const TEX_TEXEL_BYTES: Readonly<Record<TexFormat, number>> = { rgba8: 4, r8: 1, rg8: 2, rgba16f: 8, rgba32f: 16 };
export const UNI_SIZE: Readonly<Record<UniType, number>> = { float: 1, vec2: 2, vec3: 3, vec4: 4 };
export const MAX_UNIFORM_COUNT = 64;
export const MAX_ANISOTROPY = 8;

/** A material's switches. Without `SIDE_BACK` and `SIDE_DOUBLE` it is drawn from the front. */
export const MAT = {
  TRANSPARENT: 1, SIDE_BACK: 2, SIDE_DOUBLE: 4, ADDITIVE: 8, MULTIPLY: 16, NO_DEPTH_WRITE: 32, NO_DEPTH_TEST: 64,
  FLAT: 128, VERTEX_COLORS: 256, NO_FOG: 512, NO_SIZE_ATTENUATION: 1024,
} as const;
export const MAT_ALL_FLAGS = 2047;

/**
 * An object's switches. `ENV`: it is part of the scene the environment is photographed from, and of nothing else.
 * `SOLID`: it stands in the way of people while it is visible (rule 14); a mesh or an instanced mesh alone, never `ENV`.
 */
export const OBJ = { VISIBLE: 1, CAST_SHADOW: 2, RECEIVE_SHADOW: 4, NEVER_CULL: 8, ENV: 16, SOLID: 32 } as const;
export const OBJ_ALL_FLAGS = 63;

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
  standard: ['colorNode', 'depthNode', 'opacityNode', 'roughnessNode', 'metalnessNode', 'emissiveNode', 'normalNode', 'positionNode'],
  physical: ['colorNode', 'depthNode', 'opacityNode', 'roughnessNode', 'metalnessNode', 'emissiveNode', 'normalNode', 'positionNode'],
  basic: ['colorNode', 'depthNode', 'opacityNode', 'positionNode'],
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

/** The numbers of a `world` item: the range each is clamped to and its default. `shadows` is 0 or 1, and so are `people`, whether the page draws the people inside whom the program is told of, `fly`, whether the visitor may fly, and `walls`, whether the walls and roof of the box stop the visitor from within as from without (rule 12). `envBlur` is how much the environment is blurred when photographed. */
export const WORLD_NUMBERS: Readonly<Record<string, [low: number, high: number, standard: number]>> = {
  exposure: [0, 16, 1], environmentIntensity: [0, 10, 1], envBlur: [0, 1, 0.04], shadows: [0, 1, 1],
  bloomStrength: [0, 3, 0], bloomRadius: [0, 1, 0.5], bloomThreshold: [0, 100, 1], vignette: [0, 1, 0], grain: [0, 0.1, 0],
  people: [0, 1, 1], fly: [0, 1, 1], ao: [0, 4, 0], aoRadius: [0.02, 4, 0.5], antialias: [0, 1, 0], walls: [0, 1, 0],
};
/**
 * The places of one door in a `world` item's `doors`, which holds `DOOR.LENGTH` numbers for each door (rule 12), in the
 * block's frame. `FACE` is the wall it is in, by its number in `DOOR_FACES`. `AT` is where its middle is along that wall,
 * from the wall's middle: along z in a wall across x, and along x in a wall across z. `WIDTH` and `HEIGHT` are its
 * opening, which stands on the ground. `X`, `Y` and `Z` are where the feet of whoever walks into it arrive inside the box,
 * and `YAW` which way they then face, as `CTL.YAW` has it.
 */
export const DOOR = { FACE: 0, AT: 1, WIDTH: 2, HEIGHT: 3, X: 4, Y: 5, Z: 6, YAW: 7, LENGTH: 8 } as const;
/** The walls a door may be in, by the axis the wall stands across and the side of the box it is on. */
export const DOOR_FACES: readonly string[] = ['+x', '-x', '+z', '-z'];
/** The most doors a block has. */
export const MAX_DOORS = 8;
/** The narrowest door and the lowest, in metres: wide and high enough for somebody to walk into. */
export const MIN_DOOR_WIDTH = 0.8;
export const MIN_DOOR_HEIGHT = 1.8;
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
  /**
   * Rule 11: what this copy says of its person and its things from now on, a `Body` of the lengths
   * declared, with no thing in it twice, at most `MAX_VISITOR_BODY_BYTES` long from a visitor's sandbox and
   * `MAX_HOST_BODY_BYTES` from the host half's. It goes with every packet until the next answer. Left out: nothing is said. Like `ctl` it
   * means something only in the answer to a tick, and the gate takes it out and hands it on beside the state.
   */
  own?: Uint8Array;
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
  /** A `tex` id, a `uni` id or a `buf` id. */
  r?: number;
  /** The WGSL text of a `wgsl` entry: functions, the first of which is called with the inputs (see ./wgsl.ts). */
  w?: string;
}
/**
 * Where a table is used, which decides what it may hold: `mirror` in surfaces only, `sceneColor` and
 * `bloom` in `post` only, `sceneDepth` and `scenePosition` in both and not in a background, `buffer` in
 * surfaces, compute steps and spawns. A `compute` table is computed for each element of a step and not
 * for a pixel or a vertex: what describes a pixel, a vertex or the camera is not in it (see ./ops.ts).
 * A `spawn` table is an emitter's: it may hold what a `compute` table may, and alone the operations of
 * what its emit carried (`emitParam`, `emitNth`, `emitCount`, `emitRandom`).
 */
export type TableUse = 'surface' | 'background' | 'post' | 'compute' | 'spawn';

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
  /**
   * Once for each animation frame of the page. The gate ticks the entered sandbox with `f`, if its last
   * tick was answered or 100 ms have gone, so a slow program gets the newest pose and never a queue.
   * `near` is believed in who and when, and not in the bodies, which a far machine wrote: one that is too
   * long is dropped and reported.
   */
  | { t: 'frame'; n: number; entered: string | null; f: Float32Array; near?: Near[]; ui?: PanelTick }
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
  /** The pointer did something to a node of a panel of the entered sandbox (rule 13): passed down as `pointer` as the rule says. */
  | { t: 'pointer'; host: string; id: number; h: number; type: PanelEventType }
  /**
   * A raw mesh the page kept from an earlier visit, to be held to the rule again for a box of this
   * `size` (rule 9): the page believes its own disk no more than a stranger. No sandbox is part of
   * it. The mesh is copied to the gate, so the page keeps its own. It is answered by `placed` with
   * the same `id`, which is the page's to choose.
   */
  | { t: 'place'; id: number; size: [number, number, number]; mesh: RawMesh };

/** A mesh as a program's writer finished it, in the block's frame (the origin in the middle of the box's floor). Nothing has checked it. */
export interface RawMesh { vertices: number; triangles: number; buffer: ArrayBuffer }
/** A mesh that passed the rule (`mv_mesh::place`), still relative to the centre of the floor. */
export interface PlacedMesh { vertices: number; triangles: number; buffer: ArrayBuffer }
/**
 * Why the rule gave no placed mesh: the fixed name of the rule the mesh broke (`mesh-vertices`,
 * `mesh-triangles`, `mesh-length`, `mesh-budget`, `mesh-kind`, `mesh-shape` or `mesh-outside`)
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
 * `out` is what the sandbox said to the other end of its block and the gate let through: every message
 * of `NetUp`, in the order they were sent, none merged with another (the gate reads no JSON, so it
 * cannot lay one patch over another). At most `MAX_WAITING_OUT` wait in one batch (./checks.ts).
 *
 * `tick` is the newest tick that was answered since the batch before, or 0 if none was. With it, `ctl`
 * is what that answer asked, held to its ranges, or null if it asked for nothing (rule 10), and `own`
 * the body it brought, or null (rule 11). With a `tick` of 0 both are null and say nothing: what was
 * asked and said before still stands.
 *
 * `opening`, in everything that is of one sandbox, is the number its `open` came with.
 */
export type FromGate =
  | { t: 'batch'; host: string; opening: number; items: Item[]; state: State | null; built: boolean;
      logs: { level: number; text: string }[]; fails: Extract<Up, { t: 'fail' }>[];
      reports: { kind: ReportKind; about: number; message: string }[]; held: Held; out: NetUp[]; tick: number; ctl: Float32Array | null; own: Uint8Array | null }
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
 * The numbers and names of the channel, of control and of shared things as plain data, for whoever puts
 * the inside of a sandbox together: ./inside/assemble.ts for a visitor's worker, and the host's process
 * for the child its half runs in. ./inside/app.js, ./inside/things.js and ./inside/mv.js are handed this
 * object as `wire`. A pattern goes as its source.
 */
export const APP_TABLES = {
  EVENT_NAME: EVENT_NAME.source, LIFECYCLE_NAMES, MAX_SEND_BYTES, MAX_SENDS_A_SECOND, MAX_SEND_BYTES_A_SECOND, SEND_WINDOW_MS,
  MAX_HELD_SENDS, MAX_HELD_SEND_BYTES, MAX_STATE_BYTES, MAX_SHARE_NAMES, MAX_KEY_CHARS, SHARE_GAP_MS, SHARE_BYTES_A_SECOND,
  MAX_NUMBER, MAX_PLAYERS, MAX_ID, MAX_ACT_LABEL_CHARS, LABEL_STEERS: LABEL_STEERS.source, ACT_DISTANCE, ACT_MOVED, MAX_TEXT_CHARS,
  HAND, PLAYER, CONTROL, KEY_CODES, KEY_BITS, CTL, CTL_FOV, EXIT_MARGIN, PLAYER_HEADROOM, DOOR, DOOR_FACES, MAX_DOORS,
  MIN_DOOR_WIDTH, MIN_DOOR_HEIGHT, MAX_THINGS, MAX_THING_STATE_BYTES, MAX_PERSON_BYTES, MAX_VISITOR_THINGS, MAX_VISITOR_BODY_BYTES, MAX_HOST_BODY_BYTES, PLACE_BYTES, SPEED_BYTES, MAX_THING_SPEED, CLAIMS, MAX_KEPT_BODIES,
  MAX_ENTRY_BYTES, MAX_HISTORY_BYTES, MAX_PAST_BYTES, PAST_GAP_MS,
  MAX_BELT_SPEED, MAX_PUSH_SPEED, MAX_PUSHES_A_SECOND,
  MAX_STORE_KEY_CHARS, MAX_STORE_VALUE_BYTES, MAX_STORE_BYTES, STORE_ENTRY_BYTES, STORE_GAP_MS, STORE_BYTES_A_SECOND, MAX_STORE_MESSAGE_BYTES,
  MAX_FETCHES_WAITING, MAX_FETCHES_A_MINUTE, MAX_URL_CHARS, MAX_FETCH_HEADERS, MAX_FETCH_HEADER_BYTES, MAX_FETCH_BODY_BYTES, MAX_FETCHED_BYTES,
  FETCH_MS, FETCH_METHODS, HEADER_NAME: HEADER_NAME.source, FORBIDDEN_HEADERS, FORBIDDEN_HEADER_STARTS,
  PANEL_KINDS, PANEL_EVENT, PANEL_LIMITS, PANEL_PROPS, PANEL_EASINGS, PANEL_EASED,
} as const;
