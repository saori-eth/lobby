// The host's half of a block's program: the runtime of the process it runs in.
//
// A block's program runs as several copies of one text: one in the worker of a sandbox at every
// visitor (../inside/boot.js), and one here, at the block's host, in a Node process of its own that
// ./gate-thread.ts starts and ends. This file is to that process what ../inside/boot.js is to a
// visitor's worker, without everything that draws: there is no renderer, no visitor in front of it
// and nothing is mirrored. What the two share is ../inside/app.js, the same file at both ends, which
// says what a program is given to speak with the other end (`world`, `app`, `action`).
//
// WHAT THE HOST'S COPY OF A PROGRAM IS GIVEN
//
//   import ... from 'three'       three core, as at a visitor (and the same names for node materials)
//   import ... from 'three/tsl'   the node kit, as at a visitor: it records and nothing reads it
//   import ... from 'mv'          scene, flush, asset, world, audio, app, action, control (../inside/mv.js)
//   import ... from './its/own/files.js'
//
//   init(block)     block = { size: [x, y, z], seed: Uint8Array, limits: {}, backend: 'none', immersive: false }
//   frame(f)        twenty times a second: f = { time, delta, me: null, others: Player[], input },
//                   `others` being everyone the host's engine says is inside the box at this tick, and
//                   `input` at rest for ever
//   `enter` and `leave` are never called: nobody stands in front of this copy.
//
// `world.isHost` is true and `world.me` is 0. `app.state` is this copy's to write, and what changed
// of it goes out after `init`, after each `frame` and after each event (../inside/app.js). `scene` is
// there and nobody reads it; `flush`, `world.set`, `audio` and `action` do nothing, and
// `control.take()` gives a handle that holds nobody. A program is one
// text for both ends: the part that draws returns early when `world.isHost`.
//
// A program whose module does not load, that exports no `init`, or whose `init` throws, has no host
// half: one `fail` says why and the process ends itself with code 3.
//
// THE OTHER JOB: THE CHECK OF A PROGRAM'S OUTSIDE
//
// A host serves a folder only after it has drawn the block's outside once itself, and the drawing is
// a stranger's code like every other line of the program. So the check runs here, in a process of
// this kind, started the same way with the same nothing allowed, behind the same removal of names,
// and it is the same three texts that a visitor's sandbox evaluates that do the work
// (../inside/modules.js plans the files, ../inside/writer.js is the mesh writer, ../inside/outside.js
// makes the one call), so that the same files and the same name give the same mesh at both.
//
// A start that says `"job": "outside"` makes this process a check. It prepares everything a host
// half is given (a main file imports 'three', 'three/tsl' and 'mv' at its top, and code at the top
// level of a file may use them), takes the names away, says `ready` and waits.
// What the check foretells is the outside a VISITOR's sandbox will draw, so the program is run as a
// visitor's copy that nobody has welcomed, which is what it is in a sandbox while its outside is
// drawn: `world.isHost` is false, `world.me` is 0, `app.state` is frozen and empty, and what it
// sends is held for a host that never comes. Nothing of 'mv' says that this is a host's machine.
// (A program can still find out, by what a browser has and this process has not. It gains nothing
// by it: what it draws at a visitor is held to the rule there, by the visitor's own gate.)
// Nothing of the program has run by then. On `go` it loads the program's files, each after the files
// it imports, calls `outside(mesh, block)` once and answers: with the mesh, as bytes in pieces and
// then an `outside` that names its counts; or with why there is none (`failed`, in the words a
// visitor's sandbox uses: ../wire.ts, `Failure`); or with neither, when the main file exports no
// `outside`. `init`, `frame` and every other function of the program are never called, and nothing
// is done after the answer: the other end kills the process when it has it, or when its time is up.
//
// The answer is this process's word and nothing more. The other end believes no count and no byte
// of it: it holds the bytes to the counts and the mesh to the rule itself (./gate-thread.ts).
//
// THE CHANNEL: lines of JSON on the standard input and output, each ended by a line feed and at most
// 64 KiB long. The other end is ./gate-thread.ts, in the process that holds the host's key.
//
//   down  { "t": "text", "name": "three" | "kit" | "app" | "mv", "more": boolean, "data": "<base64 of UTF-8>" }
//           the texts of three core, ../kit/tsl.js, ../inside/app.js and ../inside/mv.js, each in one
//           or more pieces, in order; the last piece of a text says "more": false. (The text of this
//           file comes first, under the name "child", and ./bootstrap.mjs takes it.) A check is
//           sent three more: "writer", "modules" and "outside", the texts of ../inside/writer.js,
//           modules.js and outside.js.
//   down  { "t": "file", "path": string, "more": boolean, "data": "<base64>" }
//           every file of the program, in pieces likewise
//   down  { "t": "start", "job": "half" | "outside", "main": string, "size": [x, y, z], "seed": "<base64>",
//           "name": "<base64>", "wire": { ... }, "line": number, "piece": number, "mesh": number }
//           once, after the texts and the files. `wire` is the tables of ../wire.ts that the runtime
//           reads (APP_TABLES, TICK, MAX_LOGS_A_SECOND); `line` is the most bytes of a line. A check
//           is handed no seed (the text is empty) and reads three more: `name`, the name of the
//           program's version, whose first four bytes start `block.random`; `piece`, the most bytes
//           of a mesh in one line; and `mesh`, the most bytes of a mesh.
//   down  { "t": "go" }
//           to a check that said `ready`: load the program and draw.
//   down  { "t": "tick", "n": number, "time": number, "delta": number, "f": "<base64 of the tick's floats>" }
//           `f` is laid out as TICK and PLAYER of ../wire.ts say; `time` and `delta` are the same
//           two numbers as its first two floats, exact, since a host runs for days and a float does
//           not count that many seconds finely.
//   down  { "t": "event", "name": string, "from": number, "json": string }
//
//   up    { "t": "built", "ms": number }                    `init` returned
//   up    { "t": "state", "n": number }                     the answer to tick `n`
//   up    { "t": "log", "level": 0 | 1 | 2, "text": string }
//   up    { "t": "fail", "kind": string, "message": string, "file"?: string, "line"?: number, "column"?: number }
//   up    { "t": "send", "name": string, "json": string, "to": number, "epoch": 0 }
//   up    { "t": "share", "set": string, "del": string[] }
//   up    { "t": "ready" }                                  a check: everything but the program is prepared
//   up    { "t": "mesh", "more": boolean, "data": "<base64>" }
//           a check: the bytes of the mesh `outside` drew, in pieces of at most `piece` bytes, in
//           order; the last says "more": false. None for a mesh of no bytes.
//   up    { "t": "outside", "mesh": { "vertices": number, "triangles": number } | null,
//           "failed": { "kind", "message", "file"?, "line"?, "column"? } | null, "inside": boolean }
//           a check: its one answer, after the pieces of the mesh if there is one. `inside` says
//           whether the main file exports a function `init`.
//
// What goes up is the wire's `Up` (../wire.ts) written as JSON: `built`, `log`, `fail`, `send` and
// `share` as they are there, and `state` with its tick alone, since this copy draws nothing. There
// is no `make`. When several ticks wait in one read, `frame` runs for the last of them only, and its
// answer answers the older ones, so a program that is slow gets the newest tick and never a queue.
// When the input ends, the other end is gone and the process ends itself.
//
// WHAT HOLDS THE WALL, AND WHAT THIS FILE HOLDS
//
// The process is started with Node's permission model and no allowance at all: it may read no file,
// write none, open no connection, start no process and no thread. The gate in the other process
// checks every line this one writes, and the host's key is in that other process only. Node's own
// documentation calls the permission model a seat belt and no guard against hostile code, and
// walls.test.mjs shows what that means: code that holds `process` or any module of Node can still
// send a signal to every process of the same user, the host's among them, learn what the machine is
// called and who runs it, and set flags of the engine while it runs, which is the end of every
// promise the model makes. So the model is not what keeps a program in. What keeps it in is that a
// program holds no `process` and no module of Node at all, and that is this file's work alone.
// Nothing in this file is a proof: the program shares this realm with Node's own JavaScript and
// with everything below. What this file does, before any stranger's code runs:
//
// 1. Imports. From here on nothing can be imported but what the hooks below name: 'three',
//    'three/tsl', 'mv', and the program's own files by a path that starts with ./ or ../. Every
//    module of Node itself (`node:fs`, `node:process`, ...), every file, every `data:` and every
//    other URL is refused, for `import`, `import()` and `import.meta.resolve` alike. Nothing is
//    loaded from a disk: a program's file is this process's own memory.
// 2. Names. Every global that is not JavaScript's own (as a fresh context has them) or one of the
//    few of WEB_NAMES is deleted, `process`, `Buffer`, `fetch`, `WebSocket` and `navigator` among
//    them, and the start is given up if one will not go. `console` becomes the log that goes up and
//    `performance` a clock. Code from a string (`eval`, `new Function`) is refused by the engine
//    itself: the process is started with --disallow-code-generation-from-strings.
// 3. `WebAssembly` is JavaScript's own name, and Node hangs a door on it: its two functions that
//    compile from a network response make Node load its HTTP client, which reads names off the
//    global object that a program can put there and leaves an object of Node's own behind on it.
//    From that object a program once walked to the class every emitter of Node is made of, and from
//    there to `process` and to the stream of the input. A program is given `WebAssembly` with the
//    names of WASM_KEPT and no other, so those two functions are nowhere it can reach. Compiling
//    from bytes, which is all a program with no network can do anyway, works as everywhere.
// 4. JavaScript's own objects are frozen (the process is started with --frozen-intrinsics), so a
//    program cannot put a setter on `Object.prototype` and be handed what Node's own code assigns
//    to its objects, nor replace a method that Node's code or this file calls. A program that
//    changes JavaScript's own objects does not run at a host.
// 5. Node's own objects. That flag stops at what is JavaScript's: the classes behind WEB_NAMES
//    (`EventTarget`, `URL`, `AbortSignal`, ...), the class of a timer and the class every emitter
//    of Node is made of are Node's, and were left open. They are made unchangeable here (`lock`),
//    so a program cannot replace a method of theirs and be handed whatever Node's own code calls
//    it on. This is not all of Node: what Node makes when it is asked (an error of its own classes,
//    for one) comes from classes nobody has locked, and hostile.test.mjs names those a program
//    reaches. The wall does not rest on any of them being unchangeable. The global object itself
//    stays the program's: it can put names of its own on it, and so hand an object of its own to
//    whatever code of Node asks the global object for a name. The HTTP client was such code.
// 6. `process` itself. A program that got hold of the object all the same finds on it only what
//    Node's own code needs while the process runs (PROCESS_KEPT): the end of this very process, the
//    next turn of the loop, a warning that goes nowhere. Every other name is taken off: signals,
//    the loaders of Node's own modules, the report, the streams, the names of the user, of the
//    machine and of its paths, what the machine is and how much memory it has.
// 7. The clock's place. The time zone is set to UTC, so the machine's is not read from a date.
//
// A program's code also runs in the middle of this file's own work: its `toString` when a value it
// logged or threw is made text, its getters when its state is written as JSON. The wall does not
// depend on that never happening. What is called there is called with nothing of the runtime in its
// hand, and whatever it returns or throws is a stranger's value like any other.
//
// HOW MUCH IS SENT. The gate ends a process that writes more than MAX_MESSAGES_A_SECOND lines. A
// program that logs in a loop must not end itself that way, so logs and failures are counted here
// and dropped past a budget, with one line that says so. Sends and the shared state are paced by
// ../inside/app.js.

import { registerHooks } from 'node:module';
import vm from 'node:vm';

// Put aside before any stranger's code runs. A program can replace every one of these names
// afterwards; the copies here are what the runtime calls.
const proc = globalThis.process;
const stdin = proc.stdin;
const stdout = proc.stdout;
const exit = proc.exit.bind(proc);
const BufferOf = globalThis.Buffer;
const apply = Reflect.apply;
const parse = JSON.parse;
const stringify = JSON.stringify;
const now = performance.now.bind(performance);
const later = globalThis.setTimeout;
const decoder = new TextDecoder('utf-8');
const SyntaxErrorOf = SyntaxError;
const resolved = Promise.resolve.bind(Promise);
const own = (table, key) => Object.prototype.hasOwnProperty.call(table, key);

// The time zone, before any date is read: Node tells the engine when this name of the environment changes.
try { proc.env.TZ = 'UTC'; } catch (_) { /* the machine's zone stays */ }

/** The name this module was given (./bootstrap.mjs), and the names the modules made here go by. */
const SELF = import.meta.url;
const RUNTIME = 'mv-runtime:///';
const PROGRAM = 'mv-program:///';
const CORE = `${RUNTIME}three.core.js`;
/** What a program imports by a bare name, and the module each name is. */
const BARE = { three: `${RUNTIME}three.js`, 'three/tsl': `${RUNTIME}three-tsl.js`, mv: `${RUNTIME}mv.js` };
/** The name under which the modules made here find the objects they export, for as long as they are being loaded. */
const HOLD = '__mv_hold';

/**
 * The globals a program has beside JavaScript's own: what a worker of a browser has and a host's
 * copy can use. Everything else Node puts on the global object is deleted (takeNamesAway).
 */
const WEB_NAMES = [
  'console', 'performance', 'self', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'queueMicrotask', 'structuredClone',
  'atob', 'btoa', 'TextEncoder', 'TextDecoder', 'URL', 'URLSearchParams', 'AbortController', 'AbortSignal', 'Event', 'EventTarget',
  'CustomEvent', 'DOMException', 'crypto',
];

/**
 * What a program is given of `WebAssembly`: compiling and running a module from bytes it has, and a
 * module that waits for a promise. The two functions that compile from a network response are not
 * among these, and neither is whatever a later Node hangs on the object (see the top of the file).
 */
const WASM_KEPT = [
  'compile', 'validate', 'instantiate', 'Module', 'Instance', 'Table', 'Memory', 'Global', 'Tag', 'JSTag', 'Exception',
  'CompileError', 'LinkError', 'RuntimeError', 'Suspending', 'promising', 'SuspendError', Symbol.toStringTag,
];

/**
 * What stays on the `process` object: the names Node's own code reads off it while the process
 * runs. Every other name of its own is taken off (takeNamesAway), whatever it is and whatever a
 * later Node adds, and the start is given up if one will not go. What the runtime itself needs (the
 * two streams, `exit`, the listeners for errors nobody caught) is put aside above. The error
 * output is taken too, though it leads nowhere: the stream it is would be a way to write to the
 * output unasked. Node writes its warnings there, which is why the process is started with
 * --no-warnings.
 */
const PROCESS_KEPT = [
  // What every emitter of Node keeps on itself: who listens.
  '_events', '_eventsCount', '_maxListeners',
  // The end of this process, which is all a program could do with them: end its own, and be told as `exit`.
  'exit', 'reallyExit', '_exiting', 'exitCode',
  // What Node calls by its name: the next turn of the loop, a warning (nobody listens for one), an
  // error nobody caught (without this name Node ends the process for the first of them, with code 6).
  'nextTick', 'emitWarning', '_fatalException',
  // The environment, which is emptied.
  'env',
  // Fixed on the object by Node, and saying little: the word `node`, since ./gate-thread.ts starts
  // the process under that name; that nothing is allowed; how this Node was built.
  'argv0', 'permission', 'features',
];

/**
 * The copy of a program that a check runs: a visitor's, since it is a visitor's outside that a check
 * foretells (the top of this file). The tests of this folder that throw a hostile program at a
 * check put 'host' here, in a text of this file that they hand in for it: the host's copy sends at
 * once what a visitor's holds until it is welcomed, and what such a program found is heard by what
 * it sends (./testing.mjs, `AS_THE_HOSTS_COPY`).
 */
const CHECK_COPY = 'visitor';

/** The names a module of three/webgpu has and three core has not, each given the core class it stands for: the table of ../inside/boot.js. */
const ALIASES = {
  MeshStandardNodeMaterial: 'MeshStandardMaterial', MeshPhysicalNodeMaterial: 'MeshPhysicalMaterial', MeshBasicNodeMaterial: 'MeshBasicMaterial',
  SpriteNodeMaterial: 'SpriteMaterial', PointsNodeMaterial: 'PointsMaterial', LineBasicNodeMaterial: 'LineBasicMaterial',
};
const IDENTIFIER = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

/**
 * The kinds a failure to load has (the table of ../inside/boot.js). What the loader throws names its
 * kind in `mvKind`; a file of the program can throw anything while it loads, also a thing that names
 * a kind, so any other word counts as `threw`. The table inherits from nothing, so no program can add to it.
 */
const LOAD_KINDS = Object.freeze({ __proto__: null, 'file-missing': true, 'import-unknown': true, 'import-cycle': true, syntax: true, threw: true });

/** The code this process ends itself with when the program has no host half: it did not load, has no `init`, or its `init` threw. */
const EXIT_NO_START = 3;
/** The most messages of the channel that wait while `init` still runs. */
const EARLY_MESSAGES = 64;
/** The most characters of a text that goes up, until the start says the wire's own number. */
let MAX_TEXT = 500;
/** The most bytes of a line, until the start says the other end's own number. */
let MAX_LINE_BYTES = 65536;
/** What logs and failures may use in one second of the gate's count of messages. */
const SOFT_BUDGET = { log: 19, fail: 20 };

/** The start of anything as text. Whatever a program throws or logs is a stranger's value: reading it may throw. */
const text = (value) => {
  try { return `${typeof value === 'string' ? value : (value && value.stack && value.message !== undefined ? value.message : value)}`.slice(0, MAX_TEXT); }
  catch (_) { return 'a value that cannot be read'; }
};

// ------------------------------------------------------------------------------------------
// Sending
// ------------------------------------------------------------------------------------------

const spent = { second: 0, log: 0, fail: 0, saidSo: false };
let tooLong = false;

/** Whether one more message of a soft kind fits in this second. */
function afford(kind) {
  const second = Math.floor(now() / 1000);
  if (second !== spent.second) { spent.second = second; spent.log = 0; spent.fail = 0; spent.saidSo = false; }
  if (spent[kind] >= SOFT_BUDGET[kind]) return false;
  spent[kind]++;
  return true;
}

/** Writes one message of the channel as a line. One that would be longer than a line may be is not written. */
function send(message, then) {
  let line;
  try { line = stringify(message); } catch (_) { line = undefined; }
  if (typeof line !== 'string' || BufferOf.byteLength(line, 'utf8') > MAX_LINE_BYTES) {
    if (!tooLong) { tooLong = true; send({ t: 'log', level: 1, text: `a '${text(message && message.t)}' was longer than a line of the channel may be and was not sent` }); }
    if (then) then();
    return;
  }
  stdout.write(`${line}\n`, then);
}

function log(level, value) {
  if (!afford('log')) {
    // The one line that says so is the last of this second's.
    if (!spent.saidSo) { spent.saidSo = true; send({ t: 'log', level: 1, text: `more than ${SOFT_BUDGET.log} lines of the log in one second: the rest of this second's are dropped` }); }
    return;
  }
  send({ t: 'log', level, text: text(value) });
}

// ------------------------------------------------------------------------------------------
// Failures
// ------------------------------------------------------------------------------------------

/** The module each file of the program is, by its path, and the path by the module's name. */
const urlOfPath = new Map();
const pathOfUrl = new Map();
/** Messages of failures already sent, so that a frame that throws twenty times a second is one line. */
const told = new Set();

/** The first place in an error's stack that lies in a file of the program. */
function place(error) {
  const found = {};
  let stack = '';
  try { stack = `${error && error.stack}`; } catch (_) { return found; }
  const named = /(mv-program:\/\/\/[^\s:()]+):(\d+):(\d+)/.exec(stack);
  if (!named) return found;
  const path = pathOfUrl.get(named[1]);
  found.file = (path === undefined ? named[1].slice(PROGRAM.length) : path).slice(0, MAX_TEXT);
  found.line = +named[2];
  found.column = +named[3];
  return found;
}

/**
 * A failure as the wire carries one (`Failure` in ../wire.ts): its kind, what was thrown as text, and
 * the place in the program's files, from `extra` or, where the stack names one, from the stack.
 */
function failureOf(kind, error, extra) {
  const out = { kind, message: text(error), ...(extra || {}), ...place(error) };
  for (const key of ['line', 'column']) if (!(Number.isInteger(out[key]) && out[key] >= 0 && out[key] < 2 ** 31)) delete out[key];
  if (typeof out.file !== 'string') delete out.file;
  return out;
}

/** Sends a failure. `once` drops one whose message was sent before. */
function fail(kind, error, extra, once, then) {
  const message = text(error);
  if (once) {
    if (told.has(message) || told.size >= 500 || !afford('fail')) return;
    told.add(message);
  }
  const out = { t: 'fail', kind, message, ...place(error), ...(extra || {}) };
  for (const key of ['line', 'column']) if (!(Number.isInteger(out[key]) && out[key] >= 0 && out[key] < 2 ** 31)) delete out[key];
  if (typeof out.file !== 'string') delete out.file;
  send(out, then);
}

/** The program has no host half: says why, and ends the process once the line is written. */
function giveUp(kind, error, extra) {
  fail(kind, error, extra, false, () => exit(EXIT_NO_START));
}

// These listeners hear an error nobody caught: a timer's, a promise's. Without them Node would end
// the process for the first one.
proc.on('uncaughtException', (error) => fail('threw', error, null, true));
proc.on('unhandledRejection', (reason) => fail('threw', reason, null, true));

// ------------------------------------------------------------------------------------------
// Modules
// ------------------------------------------------------------------------------------------

/** The texts of the runtime's parts by name, the texts of the modules made here by their names, and the program's files by path. */
const parts = new Map();
const modules = new Map();
const files = new Map();
/** The module whose text was handed out last: a text that does not parse is that one. */
let lastLoaded = null;

/** A file's path as the program's files are keyed: no './', no empty parts, '..' resolved. Null if it leaves the folder. */
function normal(path) {
  const out = [];
  for (const part of `${path}`.split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..') { if (out.length === 0) return null; out.pop(); continue; }
    out.push(part);
  }
  return out.join('/');
}

const failure = (kind, message, file) => { const error = new Error(message); error.mvKind = kind; error.mvFile = file; return error; };

/** The name of the module a file of the program is. Two paths never share one. */
function nameOf(path) {
  let url = urlOfPath.get(path);
  if (url !== undefined) return url;
  url = `${PROGRAM}${path.replace(/[^\w./-]/g, '_')}`;
  for (let n = 2; pathOfUrl.has(url); n++) url = `${PROGRAM}${path.replace(/[^\w./-]/g, '_')}~${n}`;
  urlOfPath.set(path, url);
  pathOfUrl.set(url, path);
  return url;
}

// From here on these two functions answer every import of this process, and Node's own answer is
// never asked. `specifier` is text by the time it is here, whatever a program handed to import().
registerHooks({
  resolve(specifier, context) {
    const parent = typeof context.parentURL === 'string' ? context.parentURL : '';
    const from = pathOfUrl.get(parent);
    if (from !== undefined) {
      // A file of the program: the three names, and its own files.
      if (own(BARE, specifier)) return { url: BARE[specifier], shortCircuit: true };
      if (!specifier.startsWith('./') && !specifier.startsWith('../')) throw failure('import-unknown', `'${text(specifier)}' is no module a program can import: 'three', 'three/tsl', 'mv' and its own files by a path that starts with ./ or ../`, from);
      const target = normal((from.includes('/') ? from.slice(0, from.lastIndexOf('/') + 1) : '') + specifier);
      if (target === null || !files.has(target)) throw failure('file-missing', `'${text(specifier)}' is not among the program's files`, from);
      return { url: nameOf(target), shortCircuit: true };
    }
    // This file: the modules made here, and the program's main file. The module that is 'three': the core it passes on.
    if ((parent === SELF && (modules.has(specifier) || pathOfUrl.has(specifier))) || (parent === BARE.three && specifier === CORE)) return { url: specifier, shortCircuit: true };
    throw failure('import-unknown', `'${text(specifier)}' is no module that can be imported here`, '');
  },
  load(url) {
    const path = pathOfUrl.get(url);
    const source = path !== undefined ? apply(TextDecoder.prototype.decode, decoder, [files.get(path)]) : modules.get(url);
    if (typeof source !== 'string') throw failure('import-unknown', `'${text(url)}' is no module that can be loaded here`, '');
    lastLoaded = url;
    return { format: 'module', source, shortCircuit: true };
  },
});

// ------------------------------------------------------------------------------------------
// Names
// ------------------------------------------------------------------------------------------

/** Takes a name off an object. Gives false if it is still there with a value. */
function remove(holder, name) {
  try { delete holder[name]; } catch (_) { /* kept */ }
  if (!(name in holder)) return true;
  // It will not go, or is inherited: an own name without a value stands in front of it.
  try { Object.defineProperty(holder, name, { value: undefined, writable: false, configurable: false, enumerable: false }); } catch (_) { /* kept */ }
  try { return holder[name] === undefined; } catch (_) { return false; }
}

/** What `lock` has been through, and what it leaves as it is: the global object and what this file itself reads and writes. */
const locked = new WeakSet([globalThis, proc, stdin, stdout]);

/**
 * Makes an object unchangeable, and with it everything it leads to through its own properties,
 * their getters and setters, and its prototypes. No getter is called on the way.
 *
 * Most of JavaScript's own objects are frozen already, by Node's flag, with all they lead to. The
 * walk looks one step into such an object and no further: Node's list of JavaScript's own objects
 * is older than the engine, and what it misses hangs directly on a name of the global object or on
 * one of its values (`Float16Array`, the functions of `Atomics`). Walking all of them through
 * would make the engine build every function it has, which is megabytes for each child.
 *
 * A property that holds a value is made one that is read through a getter and written through a
 * setter, which is what Node itself does to JavaScript's own prototypes when it freezes them: an
 * object that inherits the name can still be given one of its own by plain assignment, which a
 * frozen value would refuse. So `class Mine extends EventTarget`, an instance of it with a
 * `dispatchEvent` of its own and Node's own `this._events = ...` on a new emitter all go on
 * working; only the locked object itself takes no assignment.
 */
function lock(root) {
  /** Each with whether it was found on a frozen object. */
  const waiting = [[root, false]];
  while (waiting.length > 0) {
    const [object, onFrozen] = waiting.pop();
    if ((typeof object !== 'object' && typeof object !== 'function') || object === null || locked.has(object)) continue;
    const frozen = Object.isFrozen(object);
    // A frozen object on a frozen object: Node's own freeze has been through here, and through all below.
    if (frozen && onFrozen) continue;
    locked.add(object);
    for (const key of Reflect.ownKeys(object)) {
      const had = Reflect.getOwnPropertyDescriptor(object, key);
      if (!('value' in had)) { waiting.push([had.get, frozen], [had.set, frozen]); continue; }
      const value = had.value;
      waiting.push([value, frozen]);
      // One that is fixed in its place stays a value, and the freeze below makes it read-only.
      if (frozen || !had.configurable) continue;
      const through = {
        get() { return value; },
        set(next) {
          if (this === object) throw new TypeError(`Cannot assign to read only property '${String(key)}' of an object of the host's runtime`);
          Object.defineProperty(this, key, { value: next, writable: true, enumerable: true, configurable: true });
        },
      };
      Object.defineProperty(object, key, { get: Object.freeze(through.get), set: Object.freeze(through.set), enumerable: had.enumerable, configurable: false });
    }
    waiting.push([Object.getPrototypeOf(object), frozen]);
    if (!frozen) Object.freeze(object);
  }
}

/**
 * Leaves a program JavaScript's own globals and WEB_NAMES, gives it `WebAssembly` without Node's
 * door, locks what is Node's own of the rest, and leaves on `process` only what Node's own code
 * needs (see the top of the file). Throws if a name that is to go will not: the start is given up.
 * `aKey` is a key that `crypto.subtle` made, or null: the class of such a key is locked with the rest.
 */
function takeNamesAway(aKey) {
  // What a context has that Node put nothing into is JavaScript's own.
  const kept = new Set(WEB_NAMES);
  for (const name of vm.runInNewContext('Reflect.ownKeys(globalThis)')) if (typeof name === 'string') kept.add(name);
  // Classes of Node's own that no program is given by name and that it meets all the same: the
  // class of a key, as Node shows it by a name that is about to go, and as a key really has it.
  const met = [globalThis.CryptoKey, aKey && Object.getPrototypeOf(aKey)];
  for (const name of Reflect.ownKeys(globalThis)) {
    if (typeof name !== 'string' || kept.has(name)) continue;
    if (!remove(globalThis, name)) throw new Error(`the global '${name}' could not be taken away`);
  }

  // The console becomes the log that goes up. Several values are joined as the console joins them.
  const line = (level) => (...values) => { let joined = ''; for (let i = 0; i < values.length && joined.length < MAX_TEXT; i++) joined += (i ? ' ' : '') + text(values[i]); log(level, joined); };
  const define = (name, value) => Object.defineProperty(globalThis, name, { value, writable: true, configurable: true, enumerable: false });
  // The object is the program's to change, as a console is everywhere; the five functions are not.
  const console = { log: line(0), info: line(0), debug: line(0), warn: line(1), error: line(2) };
  for (const name of Object.keys(console)) Object.freeze(console[name]);
  locked.add(console);
  define('console', console);
  // A clock and nothing else: Node's own object also tells of the process and its event loop.
  define('performance', { now: () => now(), timeOrigin: 0 });
  // Read once here, so that Node's lazy getter is not what a program finds.
  define('crypto', globalThis.crypto);
  define('self', globalThis);

  // WebAssembly as a new object with the names of WASM_KEPT: the one Node hung its door on is in no program's reach.
  const wasm = globalThis.WebAssembly;
  if (wasm !== undefined) {
    const given = {};
    for (const name of WASM_KEPT) { const had = Reflect.getOwnPropertyDescriptor(wasm, name); if (had) Object.defineProperty(given, name, had); }
    define('WebAssembly', Object.freeze(given));
  }

  // Everything a program is left with is locked: what the global object holds, which is Node's own
  // classes behind WEB_NAMES and the few of JavaScript's own that Node's flag did not freeze, and
  // what a program meets through those: the one `crypto.subtle`, the class of a timer and the
  // timer that gives a promise (which Node hangs on `setTimeout` behind a getter), the walk through
  // a URL's parameters, the two functions behind an error's `stack`, the class of a key.
  const timer = later(() => {}, 0);
  clearTimeout(timer);
  const stack = Reflect.getOwnPropertyDescriptor(new Error('x'), 'stack') || {};
  met.push(globalThis.crypto && globalThis.crypto.subtle, timer && Object.getPrototypeOf(timer), Object.getPrototypeOf(new URLSearchParams().entries()), stack.get, stack.set);
  for (const key of Object.getOwnPropertySymbols(later)) met.push(later[key]);
  for (const name of Reflect.ownKeys(globalThis)) { const had = Reflect.getOwnPropertyDescriptor(globalThis, name); if (had && 'value' in had) met.push(had.value); }
  // The global object itself stays the program's, to put its own names on; the object it inherits from is nobody's.
  met.push(Object.getPrototypeOf(globalThis));
  // And the class every emitter of Node is made of, `process` and the two streams among them: a
  // program that came by any emitter must not replace `emit` for all of them and be handed each.
  met.push(Object.getPrototypeOf(proc));
  for (const one of met) lock(one);

  for (const name of Reflect.ownKeys(proc)) {
    if (typeof name !== 'string' || PROCESS_KEPT.includes(name)) continue;
    if (!remove(proc, name)) throw new Error(`process.${name} could not be taken away`);
  }
  try { proc.env = {}; } catch (_) { /* it holds the time zone and nothing else */ }
}

// ------------------------------------------------------------------------------------------
// The program
// ------------------------------------------------------------------------------------------

const runtime = { wire: null, app: null, program: null, alive: false, started: false, frame: { time: 0, delta: 0, me: null, others: [] } };
/** The events that came while `init` still ran, in order. Null once they were handed over. */
let early = [];

/** Evaluates one classic script of the runtime: the same text a visitor's worker evaluates. */
function run(name, file) {
  const source = parts.get(name);
  if (typeof source !== 'string') throw new Error(`the text '${name}' did not come`);
  vm.runInThisContext(source, { filename: `${RUNTIME}${file}` });
}

/** Takes what a classic script of the runtime left on the global object. */
function taken(name) {
  const value = globalThis[name];
  delete globalThis[name];
  return value;
}

/** Calls into ../inside/app.js. It catches what a program's handlers throw itself; anything else is the runtime's own fault and is said once. */
function guarded(fn) {
  try { fn(); } catch (error) { fail('threw', new Error(`the runtime could not take a message: ${text(error)}`), null, true); }
}

/** The host's copy sends what changed of the shared state. */
function settle() { guarded(runtime.app.settle); }

/** Calls one of the program's functions. A throw is reported and the calls go on. */
function call(name, argument) {
  const fn = runtime.program[name];
  if (typeof fn !== 'function') return;
  try {
    const result = fn(argument);
    // Through a promise of the engine's own: a program's `then` is handed the engine's two functions and nothing of this file.
    if (result && typeof result.then === 'function') resolved(result).then(undefined, (error) => fail('threw', error, null, true));
  } catch (error) { fail('threw', error, null, true); }
}

async function begin(d) {
  const t1 = now();
  runtime.wire = d.wire;
  if (Number.isInteger(d.wire.MAX_TEXT_CHARS)) MAX_TEXT = d.wire.MAX_TEXT_CHARS;
  if (Number.isInteger(d.wire.MAX_LOGS_A_SECOND)) SOFT_BUDGET.log = d.wire.MAX_LOGS_A_SECOND - 1;
  if (Number.isInteger(d.line)) MAX_LINE_BYTES = d.line;
  const size = [d.size[0], d.size[1], d.size[2]];
  const seed = new Uint8Array(BufferOf.from(`${d.seed}`, 'base64'));

  // The parts, in the order a visitor's worker evaluates them: three core, the kit, app, mv.
  modules.set(CORE, parts.get('three'));
  const THREE = await import(CORE);
  globalThis.self = globalThis;
  run('kit', 'kit/tsl.js');
  const kit = taken('__mv_tsl');
  if (!kit || !kit.exports) throw new Error('the node kit did not leave __mv_tsl behind');
  run('app', 'inside/app.js');
  const makeApp = taken('__mv_app');
  run('mv', 'inside/mv.js');
  const makeMv = taken('__mv_mv');
  // A check: the three texts of the outside phase, the same a visitor's sandbox evaluates.
  let phase = null;
  if (d.job === 'outside') {
    run('writer', 'inside/writer.js');
    const writer = taken('__mv_writer');
    run('modules', 'inside/modules.js');
    const planner = taken('__mv_modules');
    run('outside', 'inside/outside.js');
    const outside = taken('__mv_outside');
    if (!writer || !planner || !outside) throw new Error('the texts of the outside phase did not leave their names behind');
    phase = { writer, planner, outside };
  }
  parts.clear();

  // A host half is the host's copy. A check is a visitor's (the top of this file says why).
  const role = phase !== null ? CHECK_COPY : 'host';
  const app = makeApp({ role, wire: d.wire, size, limits: {}, send, log, fail: (error) => fail('threw', error, null, true), now, later });
  runtime.app = app.runtime;
  // The people of a frame are the list ../inside/app.js keeps: always the same array.
  runtime.frame.others = app.runtime.people(new Float32Array(0), 0, 0, null);
  const made = makeMv(THREE, { files, flush() {}, app: app.mv, role, wire: d.wire, log });
  runtime.frame.input = made.control.input;

  // The three modules a program imports by a bare name. They are loaded here, while the objects
  // they export can be found, so that no program ever sees the name they are found under.
  const names = (object) => Object.keys(object).filter((name) => IDENTIFIER.test(name) && name !== 'default').join(', ');
  const aliasLines = Object.entries(ALIASES).filter(([, to]) => to in THREE).map(([name, to]) => `export { ${to} as ${name} } from ${stringify(CORE)};`);
  modules.set(BARE.three, `export * from ${stringify(CORE)};\n${aliasLines.join('\n')}\n`);
  modules.set(BARE['three/tsl'], `const kit = globalThis.${HOLD}.tsl;\nexport const { ${names(kit.exports)} } = kit;\n`);
  modules.set(BARE.mv, `const mv = globalThis.${HOLD}.mv;\nexport const { ${names(made.mv)} } = mv;\nexport default mv;\n`);
  globalThis[HOLD] = { tsl: kit.exports, mv: made.mv };
  try { for (const name of Object.values(BARE)) await import(name); }
  finally { delete globalThis[HOLD]; }

  // One key, for the sake of its class: the keys `crypto.subtle` makes are of a class Node shows nowhere else.
  let aKey = null;
  try { aKey = await globalThis.crypto.subtle.importKey('raw', new Uint8Array(16), 'AES-GCM', false, ['encrypt']); } catch (_) { /* no key can be made here, by a program neither */ }
  takeNamesAway(aKey);
  if (phase !== null) {
    // A check waits here, with nothing of the program run, until the other end says go.
    go = () => check(d, size, phase).catch((error) => answer(null, failureOf('threw', `the check could not run: ${text(error)}`), false));
    send({ t: 'ready' });
    return;
  }
  // ---- from here on a stranger's code runs ----

  const main = normal(d.main);
  if (main === null || !files.has(main)) return giveUp('file-missing', 'the program\'s main file is not among its files', { file: text(d.main) });
  lastLoaded = null;
  let namespace;
  try { namespace = await import(nameOf(main)); }
  catch (error) {
    let kind = error && typeof error.mvKind === 'string' ? error.mvKind : 'threw';
    const extra = {};
    if (error && typeof error.mvFile === 'string' && error.mvFile !== '') extra.file = error.mvFile;
    // A text that does not parse has no place in a stack: it is the module that was loaded last.
    if (kind === 'threw' && error instanceof SyntaxErrorOf && !place(error).file) { kind = 'syntax'; extra.file = pathOfUrl.get(lastLoaded) || main; }
    return giveUp(kind, error, extra);
  }
  if (typeof namespace.init !== 'function') return giveUp('no-init', `${text(d.main)} exports no function init`, { file: text(d.main) });
  runtime.program = namespace;
  const block = { size, seed, limits: Object.freeze({}), backend: 'none', immersive: false };
  try { await namespace.init(Object.freeze(block)); }
  catch (error) { return giveUp('threw', error); }
  runtime.alive = true;
  // What visitors said while init ran, now that the program listens.
  const waited = early;
  early = null;
  for (const one of waited) guarded(() => runtime.app.down(one));
  settle();
  send({ t: 'built', ms: Math.round(now() - t1) });
}

// ------------------------------------------------------------------------------------------
// The check of an outside
// ------------------------------------------------------------------------------------------

/** What starts a check that is ready, once `go` comes. Null for a host half, and once it was called. */
let go = null;
/** Whether the check has answered: it answers once. */
let answered = false;
/** The most bytes of a mesh in one line, and of a mesh, until the start says the other end's own numbers. */
let PIECE_BYTES = 40 * 1024;
let MAX_MESH_BYTES = 0;

/**
 * Answers a check, once: with the mesh, or with why there is none (`failed`, as failureOf makes
 * one), or with neither. A mesh that cannot be handed over is a failure too. Every line is made
 * before the first is written, so the other end never gets pieces of a mesh without its answer.
 */
function answer(mesh, failed, inside) {
  if (answered) return;
  answered = true;
  if (mesh !== null) {
    try {
      const bytes = BufferOf.from(mesh.buffer);
      if (!(bytes.length <= MAX_MESH_BYTES)) throw new Error(`it is ${bytes.length} bytes, and the longest mesh has ${MAX_MESH_BYTES}`);
      const lines = [];
      for (let from = 0; from < bytes.length; from += PIECE_BYTES) lines.push({ t: 'mesh', more: from + PIECE_BYTES < bytes.length, data: bytes.toString('base64', from, from + PIECE_BYTES) });
      lines.push({ t: 'outside', mesh: { vertices: +mesh.vertices, triangles: +mesh.triangles }, failed: null, inside: inside === true });
      for (const line of lines) send(line);
      return;
    } catch (error) { failed = failureOf('output', `what outside left behind could not be handed over: ${text(error)}`); }
  }
  send({ t: 'outside', mesh: null, failed, inside: inside === true });
}

/**
 * Loads the program as a visitor's sandbox does: ../inside/modules.js says which files are reached
 * from the main file and in which order to load them, and each is imported in that order, so that a
 * failure names its file. Resolves to the main module's namespace. Rejects with a failure
 * (failureOf) in `mvFailure`.
 */
async function load(planner, main, said) {
  const told = (failed) => { const error = new Error(failed.message); error.mvFailure = failed; return error; };
  let planned;
  try { planned = planner.plan(files, main, (name) => own(BARE, name), (bytes) => apply(TextDecoder.prototype.decode, decoder, [bytes])); }
  catch (error) {
    let kind = 'threw';
    const extra = {};
    try {
      if (typeof error.mvKind === 'string' && LOAD_KINDS[error.mvKind] === true) kind = error.mvKind;
      if (typeof error.mvFile === 'string') extra.file = error.mvFile.slice(0, MAX_TEXT);
      // The place of an import at fault.
      if (Number.isInteger(error.mvLine)) { extra.line = error.mvLine; extra.column = 1; }
    } catch (_) { /* a thrown thing that cannot be read */ }
    if (extra.file === undefined || extra.file === '' || extra.file === 'null') extra.file = text(said);
    throw told(failureOf(kind, error, extra));
  }
  let namespace;
  for (const path of planned.order) {
    lastLoaded = null;
    try { namespace = await import(nameOf(path)); }
    catch (error) {
      let kind = 'threw';
      let file = path;
      try {
        if (typeof error.mvKind === 'string' && LOAD_KINDS[error.mvKind] === true) kind = error.mvKind;
        if (typeof error.mvFile === 'string' && error.mvFile !== '') file = error.mvFile;
      } catch (_) { /* a thrown thing that cannot be read */ }
      // A text that does not parse has no place in a stack: it is the module that was loaded last.
      if (kind === 'threw' && error instanceof SyntaxErrorOf && !place(error).file) { kind = 'syntax'; file = pathOfUrl.get(lastLoaded) || path; }
      throw told(failureOf(kind, error, { file: file.slice(0, MAX_TEXT) }));
    }
  }
  return namespace;
}

/** The check: the program is loaded, its `outside` is called once, and what came of it is answered. */
async function check(d, size, phase) {
  go = null;
  if (Number.isInteger(d.piece) && d.piece > 0) PIECE_BYTES = d.piece;
  if (Number.isInteger(d.mesh) && d.mesh > 0) MAX_MESH_BYTES = d.mesh;
  const name = new Uint8Array(BufferOf.from(`${d.name}`, 'base64'));
  // ---- from here on a stranger's code runs ----
  let namespace;
  try { namespace = await load(phase.planner, normal(d.main), d.main); }
  catch (error) {
    let failed = null;
    try { failed = error.mvFailure; } catch (_) { /* not ours */ }
    return answer(null, failed && typeof failed === 'object' ? failed : failureOf('threw', error), false);
  }
  let drawn;
  // The phase runs beside the program, which can replace what the phase is made of (../inside/outside.js
  // says so): if it throws after all, that is a failure of this outside, and it is answered.
  try { drawn = phase.outside.run(namespace, phase.writer, { size, name }); }
  catch (error) { drawn = { mesh: null, inside: false, fail: { kind: 'threw', message: text(error), error } }; }
  const failed = drawn.fail ? failureOf(drawn.fail.kind, drawn.fail.message, { ...(drawn.fail.kind === 'no-program' ? { file: text(d.main) } : null), ...place(drawn.fail.error) }) : null;
  answer(failed ? null : drawn.mesh, failed, drawn.inside === true);
}

/** One tick: the people inside are read from its floats, `frame` is called, what changed of the state goes out, and the tick is answered. */
function tick(d) {
  const T = runtime.wire.TICK;
  const bytes = BufferOf.from(`${d.f}`, 'base64');
  // A copy, since floats must start where four bytes do and a decoded text need not.
  const f = new Float32Array(bytes.length >> 2);
  new Uint8Array(f.buffer).set(bytes.subarray(0, f.length * 4));
  runtime.frame.time = typeof d.time === 'number' ? d.time : f[T.TIME];
  runtime.frame.delta = typeof d.delta === 'number' ? d.delta : f[T.DELTA];
  // ../inside/app.js raises 'enter' and 'leave' for the difference to the tick before.
  guarded(() => runtime.app.people(f, T.OTHERS + 1, f.length > T.OTHERS ? f[T.OTHERS] : 0, null));
  call('frame', runtime.frame);
  settle();
  send({ t: 'state', n: d.n });
}

// ------------------------------------------------------------------------------------------
// What comes down
// ------------------------------------------------------------------------------------------

/** The pieces of the texts and files that are not whole yet, by name. */
const pieces = new Map();

function piece(into, key, d) {
  let list = pieces.get(key);
  if (!list) pieces.set(key, (list = []));
  list.push(BufferOf.from(`${d.data}`, 'base64'));
  if (d.more === true) return;
  pieces.delete(key);
  const whole = BufferOf.concat(list);
  into(whole);
}

function onDown(d, lastTick) {
  if (d === null || typeof d !== 'object') return;
  if (d.t === 'text') return piece((bytes) => parts.set(`${d.name}`, bytes.toString('utf8')), `text ${d.name}`, d);
  if (d.t === 'file') {
    return piece((bytes) => {
      const path = normal(d.path);
      // An array of its own over a buffer of its own: `asset` hands out copies of it.
      if (path !== null) files.set(path, new Uint8Array(bytes));
    }, `file ${d.path}`, d);
  }
  if (d.t === 'start') {
    if (runtime.started) return;
    runtime.started = true;
    begin(d).catch((error) => giveUp('threw', new Error(`the runtime could not start: ${text(error)}`)));
    return;
  }
  if (d.t === 'go') {
    if (go !== null) go();
    return;
  }
  if (d.t === 'event') {
    if (runtime.alive) { guarded(() => runtime.app.down(d)); settle(); }
    else if (early !== null && early.length < EARLY_MESSAGES) early.push(d);
    return;
  }
  // A tick that comes before init has returned is dropped; of several in one read the last is run.
  if (d.t === 'tick' && runtime.alive && d === lastTick) tick(d);
}

let held = BufferOf.alloc(0);

stdin.on('data', (chunk) => {
  held = held.length === 0 ? chunk : BufferOf.concat([held, chunk]);
  const read = [];
  let from = 0;
  for (let end = held.indexOf(10, from); end >= 0; end = held.indexOf(10, from)) {
    try { read.push(parse(held.toString('utf8', from, end))); } catch (_) { /* no line of the channel */ }
    from = end + 1;
  }
  held = held.subarray(from);
  let lastTick = null;
  for (const d of read) if (d !== null && typeof d === 'object' && d.t === 'tick') lastTick = d;
  for (const d of read) {
    try { onDown(d, lastTick); } catch (error) { fail('threw', new Error(`the runtime could not take a line: ${text(error)}`), null, true); }
  }
});
// The other end is gone, by its own will or not: nobody is left to run for.
stdin.on('end', () => exit(0));
stdout.on('error', () => exit(0));
stdin.resume();
