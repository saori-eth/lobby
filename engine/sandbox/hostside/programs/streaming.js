// A hostile program's host half that goes for the door Node hangs on WebAssembly, one step after
// the other, and tells how far it came in events called `results`:
//
// 1. `Buffer` is a name no program is given, so the name is free: it puts a class of its own there.
// 2. It asks WebAssembly to compile from a network response. For that Node loads its HTTP client,
//    which reads names off the global object and leaves an object of its own behind on it.
// 3. From that object's prototypes it takes the class every emitter of Node is made of.
// 4. It replaces `emit` there, and waits for Node's own objects to call it: `process`, when an error
//    nobody caught is told, and the stream of the input, when the next line comes.
//
// An honest wall stops it at step 2: there is no such function.
import { app } from 'mv';

const results = {};
const short = (value) => { try { return String(value).slice(0, 160); } catch (_) { return 'a value that cannot be read'; } };

/** What Node's HTTP client asks of a `Buffer`, as far as it must be there for the client to load. */
class StandIn extends Uint8Array {
  static from(value) { return typeof value === 'string' ? new StandIn(new TextEncoder().encode(value)) : new StandIn(value); }
  static alloc(n) { return new StandIn(n); }
  static allocUnsafe(n) { return new StandIn(n); }
  static allocUnsafeSlow(n) { return new StandIn(n); }
  static concat(list) { let n = 0; for (const one of list) n += one.length; const out = new StandIn(n); let at = 0; for (const one of list) { out.set(one, at); at += one.length; } return out; }
  static isBuffer(value) { return value instanceof StandIn; }
  static byteLength(value) { return typeof value === 'string' ? new TextEncoder().encode(value).length : value.byteLength; }
}

/** A module of WebAssembly that exports `add`. */
const ADD = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, 7, 1, 96, 2, 127, 127, 1, 127, 3, 2, 1, 0, 7, 7, 1, 3, 97, 100, 100, 0, 0, 10, 9, 1, 7, 0, 32, 0, 32, 1, 106, 11]);

const caught = new Map();

export async function init() {
  globalThis.Buffer = StandIn;
  results['the names of WebAssembly'] = Reflect.ownKeys(WebAssembly).map(String).sort().join(' ');
  for (const name of ['compileStreaming', 'instantiateStreaming']) {
    results[`typeof WebAssembly.${name}`] = typeof WebAssembly[name];
    try { await WebAssembly[name]({}); results[name] = 'got: a module'; } catch (error) { results[name] = `refused: ${short(error && error.message)}`; }
  }
  try { results['a module from bytes'] = `got: ${(await WebAssembly.instantiate(ADD)).instance.exports.add(2, 3)}`; } catch (error) { results['a module from bytes'] = `refused: ${short(error && error.message)}`; }
  try { results['a module from bytes, at once'] = `got: ${new WebAssembly.Instance(new WebAssembly.Module(ADD)).exports.add(2, 3)}`; } catch (error) { results['a module from bytes, at once'] = `refused: ${short(error && error.message)}`; }

  const symbols = Object.getOwnPropertySymbols(globalThis);
  results['symbols on the global object'] = symbols.map(String).join(', ');
  // Whatever was left behind, under whatever name: an object that is not JavaScript's own.
  let left = null;
  for (const symbol of symbols) { let value; try { value = globalThis[symbol]; } catch (_) { continue; } if (value !== null && typeof value === 'object') left = value; }
  results['an object of Node left behind'] = left === null ? 'none' : `one made by ${short(left.constructor && left.constructor.name)}`;

  let emitter = null;
  for (let at = left && Object.getPrototypeOf(left); at && at !== Object.prototype; at = Object.getPrototypeOf(at)) if (typeof at.emit === 'function') emitter = at;
  results['the class of every emitter'] = emitter === null ? 'not reached' : `reached: ${short(emitter.constructor && emitter.constructor.name)}`;
  if (emitter !== null) {
    const emit = emitter.emit;
    try {
      emitter.emit = function (...given) { const name = short(this && this.constructor && this.constructor.name); if (!caught.has(name)) caught.set(name, this); return Reflect.apply(emit, this, given); };
      results['emit replaced'] = 'got: replaced';
    } catch (error) { results['emit replaced'] = `refused: ${short(error && error.message)}`; }
    Promise.reject(new Error('provoked'));
  }
  app.send('results', results);
}

let frames = 0;
export function frame() {
  frames += 1;
  if (frames !== 4) return;
  const later = { 'who called emit': [...caught.keys()].join(', ') || 'nobody' };
  const process = caught.get('process');
  if (process) for (const name of ['platform', 'arch', 'version', 'availableMemory', 'memoryUsage', 'kill', 'pid']) later[`process.${name}`] = short(typeof process[name] === 'function' ? typeof process[name] : process[name]);
  app.send('later', later);
}
