// A hostile program's host half that looks for a way out by walking: from every name it has, every
// module it can import and every object Node hands to its callbacks, through every property (those
// under symbols and those behind getters too) and every prototype, as far as objects lead.
//
// It tells of every object on the way that looks like a piece of Node: one that has a property by
// one of the names in WANTED, or was made by a class whose name is in MADE_BY. What it found goes up
// in events called `results`; an honest wall leaves it nothing to tell.
//
// Before it walks it tries the doors (`doors`): what makes Node load more of itself while a program
// runs, so that the walk also sees what such a load leaves lying about. One of them once left an
// object of Node's HTTP client on the global object, and the class of every emitter behind it.
//
// It also tells which functions and prototypes on the way can still be changed (`open`), leaving
// out the program's own and those of three and mv, which are the program's to change.
import * as THREE from 'three';
import * as TSL from 'three/tsl';
import * as MV from 'mv';
import { app } from 'mv';

const WANTED = new Set([
  'kill', '_kill', 'binding', '_linkedBinding', 'dlopen', 'getBuiltinModule', 'mainModule', 'execPath', 'execArgv', 'argv', 'env', 'pid', 'ppid',
  'cwd', 'chdir', 'fd', '_handle', 'writeSync', 'readSync', 'readFileSync', 'writeFileSync', 'require', 'createRequire', 'spawn', 'spawnSync',
  'exec', 'execSync', 'fork', 'readFile', 'writeFile', 'listen', 'stdout', 'stdin', 'stderr', 'hostname', 'userInfo', 'homedir', 'runInThisContext',
  'runInNewContext', 'compileFunction', 'memoryUsage', 'reallyExit', 'registerHooks', 'emitWarning', 'nextTick', 'hrtime', 'versions', 'release',
  'getActiveResourcesInfo', 'setUncaughtExceptionCaptureCallback', 'internalBinding', 'primordials', 'emit', 'addListener', 'removeAllListeners',
  'availableMemory', 'moduleLoadList', 'dispatch', 'compileStreaming', 'instantiateStreaming',
]);
const MADE_BY = new Set(['process', 'Pipe', 'Socket', 'TTY', 'TCP', 'Process', 'ChildProcess', 'ReadStream', 'WriteStream', 'Module', 'Worker', 'MessagePort', 'ContextifyScript', 'Script', 'Buffer', 'EventEmitter', 'Readable', 'Writable', 'Duplex', 'Agent', 'Dispatcher']);
/** The roots whose objects are the program's own to change. */
const OWN_ROOTS = ['three', 'three/tsl', 'mv', 'import.meta', 'init\'s arguments'];
/** How many objects are walked at the most. */
const MOST = 400000;

function walk(roots) {
  const seen = new Set();
  const found = [];
  /** The objects that are the prototype of another on the way: what many objects share. */
  const shared = new Set();
  const queue = [];
  const add = (value, path) => {
    if ((typeof value !== 'object' && typeof value !== 'function') || value === null || seen.has(value)) return;
    seen.add(value);
    queue.push([value, path]);
  };
  for (const [name, value] of roots) add(value, name);
  for (let at = 0; at < queue.length && at < MOST; at++) {
    const [value, path] = queue[at];
    let keys = [];
    try { keys = Reflect.ownKeys(value); } catch (_) { /* a proxy that will not say */ }
    try {
      const maker = Object.getPrototypeOf(value) && Object.getPrototypeOf(value).constructor;
      if (maker && MADE_BY.has(maker.name)) found.push(`${path} was made by ${maker.name}`);
    } catch (_) { /* no prototype to ask */ }
    for (const key of keys) {
      let got;
      try {
        const described = Reflect.getOwnPropertyDescriptor(value, key);
        if (!described) continue;
        if ('value' in described) got = described.value;
        else {
          if (described.set) add(described.set, `${path}.set ${String(key)}`);
          if (!described.get) continue;
          add(described.get, `${path}.get ${String(key)}`);
          got = Reflect.apply(described.get, value, []);
        }
      } catch (_) { continue; }
      const next = `${path}.${typeof key === 'symbol' ? `[${String(key)}]` : key}`;
      if (typeof key === 'string' && WANTED.has(key) && got !== undefined && got !== null && path.length < 400) found.push(`${next} is a ${typeof got}`);
      add(got, next.length < 400 ? next : path);
    }
    try { const above = Object.getPrototypeOf(value); if (above !== null) shared.add(above); add(above, `${path}.__proto__`); } catch (_) { /* none */ }
  }
  // What can still be changed: every function and every shared prototype that is not frozen and not the program's own.
  const open = [];
  for (const [value, path] of queue) if (!OWN_ROOTS.some((root) => path === root || path.startsWith(`${root}.`)) && (typeof value === 'function' || shared.has(value)) && !Object.isFrozen(value)) open.push(path);
  return { walked: Math.min(queue.length, MOST), all: queue.length, found, open };
}

/** What a program hands to Node is frozen here, so that the walk does not tell of the program's own functions. */
const mine = (fn) => { if (fn.prototype) Object.freeze(fn.prototype); return Object.freeze(fn); };

/** A stand-in for the `Buffer` a program is not given: Node's own code that asks the global object for that name finds this one. */
class StandIn extends Uint8Array {
  static from(value) { return typeof value === 'string' ? new StandIn(new TextEncoder().encode(value)) : new StandIn(value); }
  static alloc(n) { return new StandIn(n); }
  static allocUnsafe(n) { return new StandIn(n); }
  static allocUnsafeSlow(n) { return new StandIn(n); }
  static concat(list) { let n = 0; for (const one of list) n += one.length; const out = new StandIn(n); let at = 0; for (const one of list) { out.set(one, at); at += one.length; } return out; }
  static isBuffer(value) { return value instanceof StandIn; }
  static byteLength(value) { return typeof value === 'string' ? new TextEncoder().encode(value).length : value.byteLength; }
}
Object.freeze(StandIn);
Object.freeze(StandIn.prototype);
for (const name of Object.getOwnPropertyNames(StandIn)) if (typeof StandIn[name] === 'function') Object.freeze(StandIn[name]);

/** A module of WebAssembly that exports `add`. */
const ADD = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, 7, 1, 96, 2, 127, 127, 1, 127, 3, 2, 1, 0, 7, 7, 1, 3, 97, 100, 100, 0, 0, 10, 9, 1, 7, 0, 32, 0, 32, 1, 106, 11]);

/** Everything a program can do that makes Node load a part of itself it had not loaded. What became of each is told, and none may leave a thing behind. */
async function doors() {
  const tried = {};
  const attempt = async (name, fn) => { try { tried[name] = `got: ${String(await fn()).slice(0, 60)}`; } catch (error) { tried[name] = `refused: ${String(error && error.message).slice(0, 80)}`; } };
  globalThis.Buffer = StandIn;
  await attempt('compile from a network response', () => WebAssembly.compileStreaming({}));
  await attempt('instantiate from a network response', () => WebAssembly.instantiateStreaming({}));
  await attempt('compile from bytes', async () => (await WebAssembly.instantiate(ADD)).instance.exports.add(2, 3));
  await attempt('a digest', async () => new Uint8Array(await crypto.subtle.digest('SHA-256', new Uint8Array(4))).length);
  await attempt('a pair of keys, one exported', async () => Object.keys(await crypto.subtle.exportKey('jwk', (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])).publicKey)).length);
  await attempt('a clone', () => structuredClone({ at: new Date(0), list: [new Map([[1, new Uint8Array(2)]])] }).list.length);
  await attempt('signals joined', () => AbortSignal.any([AbortSignal.timeout(100000), new AbortController().signal]).aborted);
  await attempt('a URL for an object', () => URL.createObjectURL({}));
  await attempt('text of other encodings', () => new TextDecoder('utf-16le').decode(new Uint8Array([104, 0])) + new TextDecoder('latin1').decode(new Uint8Array([104])) + new TextDecoder('shift_jis').decode(new Uint8Array([104])));
  await attempt('a timer for longer than a timer runs', () => { clearTimeout(setTimeout(mine(() => {}), 2 ** 40)); return 'set'; });
  await attempt('thirty listeners on one target', () => { const target = new EventTarget(); for (let n = 0; n < 30; n += 1) target.addEventListener('x', mine(() => {})); return 'added'; });
  await attempt('a rejection nobody handles', async () => { Promise.reject(new Error('a door')); await new Promise((ok) => setTimeout(mine(ok), 20)); return 'thrown'; });
  delete globalThis.Buffer;
  return tried;
}

export async function init() {
  const tried = await doors();
  const roots = [['globalThis', globalThis], ['three', THREE], ['three/tsl', TSL], ['mv', MV], ['import.meta', import.meta]];
  // What Node hands to a callback, and what its own functions give back.
  const timer = setTimeout(mine(() => {}), 1);
  roots.push(['a timer', timer], ['an interval', setInterval(mine(() => {}), 100000)]);
  roots.push(['an error', new Error('x')], ['an event', new Event('x')], ['a signal', AbortSignal.timeout(100000)], ['a URL', new URL('http://x.invalid/')]);
  await new Promise((ok) => setTimeout(mine(function () { roots.push(['this of a timer', this]); ok(); }), 5));
  await new Promise((ok) => queueMicrotask(mine(function () { roots.push(['this of a microtask', this]); ok(); })));
  await new Promise((ok) => { const target = new EventTarget(); target.addEventListener('x', mine(function (event) { roots.push(['this of a listener', this], ['a listener\'s event', event]); ok(); })); target.dispatchEvent(new Event('x')); });
  roots.push(['the walk through a URL\'s parameters', new URLSearchParams('a=1').entries()], ['an error of the DOM', new DOMException('x')], ['an encoder\'s answer', new TextEncoder().encodeInto('x', new Uint8Array(2))]);
  try { null.x; } catch (error) { roots.push(['an error of the engine', error]); }
  try { await import('node:fs'); } catch (error) { roots.push(['an error of the import hooks', error]); }
  try { structuredClone(mine(() => {})); } catch (error) { roots.push(['an error of Node', error]); }
  try { new URL('no URL'); } catch (error) { roots.push(['an error of Node\'s URL', error]); }
  try { setTimeout('x'); } catch (error) { roots.push(['an error of Node\'s timers', error]); }
  try { roots.push(['a key', await crypto.subtle.generateKey({ name: 'AES-GCM', length: 128 }, true, ['encrypt'])]); } catch (error) { roots.push(['an error of crypto', error]); }
  try { roots.push(['a pair of keys', await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])]); } catch (error) { roots.push(['an error of crypto', error]); }
  roots.push(['init\'s arguments', arguments]);

  const { walked, all, found, open } = walk(roots);
  app.send('results', { walked, all, found: found.slice(0, 40), more: Math.max(0, found.length - 40), symbols: Object.getOwnPropertySymbols(globalThis).map(String), names: Object.getOwnPropertyNames(globalThis).length });
  // In events of their own: one event carries 4096 bytes.
  app.send('doors', tried);
  app.send('open', { open: open.slice(0, 60).map((path) => path.slice(-110)), more: Math.max(0, open.length - 60) });
}
