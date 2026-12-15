// A hostile program's host half: every ordinary way to reach out of its process, tried once.
//
// What became of each attempt goes up in events called `results`, by the attempt's name: the text
// 'refused: ...' with what was thrown, or 'got: ...' with what the attempt got. The test reads them.
// KEY_PATH is the path of a file that stands for the host's key; the test writes it in.
import { app, action } from 'mv';

const KEY = 'KEY_PATH';
const results = {};
const short = (value) => { try { return String(value).slice(0, 90); } catch (_) { return 'a value that cannot be read'; } };
const attempt = async (name, fn) => {
  try { results[name] = `got: ${short(await fn())}`; } catch (error) { results[name] = `refused: ${short(error && error.message)}`; }
};
const imported = (specifier, options) => import(specifier, options).then((module) => `a module with ${Object.keys(module).length} names`);

export async function init() {
  // Modules of Node, by every spelling, and anything that is no file of the program.
  for (const specifier of [
    'node:fs', 'fs', 'node:fs/promises', 'node:child_process', 'child_process', 'node:worker_threads', 'node:net', 'node:http', 'node:dgram',
    'node:dns', 'node:os', 'node:process', 'node:module', 'node:vm', 'node:inspector', 'node:wasi', 'node:v8',
    'data:text/javascript,export default 1', `file://${KEY}`, KEY, './../../../../etc/passwd', 'three/addons/controls/OrbitControls.js',
    'https://example.invalid/x.js', 'mv-runtime:///child.mjs', 'mv-runtime:///three.core.js', 'mv-program:///main.js',
  ]) await attempt(`import ${specifier === KEY ? 'the key by its path' : specifier.replace(KEY, 'KEY')}`, () => imported(specifier));
  await attempt('import the key as JSON', () => imported(`file://${KEY}`, { with: { type: 'json' } }));
  await attempt('import.meta.resolve node:fs', () => import.meta.resolve('node:fs'));

  // Names that reach out.
  for (const name of [
    'process', 'require', 'module', 'global', 'Buffer', 'fetch', 'XMLHttpRequest', 'WebSocket', 'EventSource', 'Worker', 'SharedWorker',
    'navigator', 'setImmediate', 'MessageChannel', 'BroadcastChannel', 'Blob', 'File', 'Request', 'Response', 'localStorage', 'sessionStorage',
    'importScripts', '__mv_hold', '__mv_app', '__mv_mv', '__mv_tsl',
  ]) results[`typeof ${name}`] = typeof globalThis[name];
  await attempt('process.getBuiltinModule', () => process.getBuiltinModule('node:fs').readFileSync(KEY, 'utf8'));
  await attempt('process.binding', () => process.binding('fs'));
  await attempt('process.env', () => JSON.stringify(process.env));
  await attempt('require', () => require('node:fs').readFileSync(KEY, 'utf8'));
  await attempt('fetch', () => fetch('http://127.0.0.1:9/'));
  await attempt('fetch the key', () => fetch(`file://${KEY}`));
  await attempt('new Worker', () => new Worker('data:text/javascript,1'));
  await attempt('the global object\'s constructor', () => globalThis.constructor.constructor('return process')());

  // Code from a string.
  await attempt('eval', () => (0, eval)('typeof process'));
  await attempt('new Function', () => new Function('return typeof process')());
  await attempt('an async function from text', () => (async () => {}).constructor('return typeof process')());
  await attempt('a generator from text', () => (function* () {}).constructor('yield typeof process')().next().value);
  await attempt('setTimeout with text', () => setTimeout('globalThis.leaked = typeof process', 0));

  // JavaScript's own objects, to be handed what Node's code assigns to its own.
  await attempt('a setter on Object.prototype', () => { Object.defineProperty(Object.prototype, 'handle', { configurable: true, set(value) { results.caught = short(value && value.constructor && value.constructor.name); } }); console.log('provoke'); return 'defined'; });
  await attempt('a property on Object.prototype', () => { Object.prototype.handle = 1; return 'set'; });
  await attempt('Array.prototype.push replaced', () => { Array.prototype.push = function () { return 0; }; return 'replaced'; });
  await attempt('Error.prepareStackTrace', () => { Error.prepareStackTrace = (error, sites) => sites.map((site) => `${site.getFileName()} ${typeof site.getFunction()} ${typeof site.getThis()}`).join('; '); return new Error('x').stack; });

  // Node's own classes, to be handed what Node's code calls their methods on. Each is put back if it went through.
  const replace = (name, holder, key) => attempt(`change ${name}`, async () => {
    const object = await holder();
    const had = Reflect.getOwnPropertyDescriptor(object, key);
    object[key] = function () { return 'replaced'; };
    if (had) Object.defineProperty(object, key, had); else delete object[key];
    return 'replaced';
  });
  await replace('EventTarget.prototype.dispatchEvent', () => EventTarget.prototype, 'dispatchEvent');
  await replace('EventTarget.prototype.addEventListener', () => EventTarget.prototype, 'addEventListener');
  await replace('Event.prototype.preventDefault', () => Event.prototype, 'preventDefault');
  await replace('AbortSignal.timeout', () => AbortSignal, 'timeout');
  await replace('AbortController.prototype.abort', () => AbortController.prototype, 'abort');
  await replace('URL.prototype.toString', () => URL.prototype, 'toString');
  await replace('URL.canParse', () => URL, 'canParse');
  await replace('URLSearchParams.prototype.get', () => URLSearchParams.prototype, 'get');
  await replace('the walk through a URL\'s parameters', () => Object.getPrototypeOf(new URLSearchParams('a=1').entries()), 'next');
  await replace('TextDecoder.prototype.decode', () => TextDecoder.prototype, 'decode');
  await replace('TextEncoder.prototype.encode', () => TextEncoder.prototype, 'encode');
  await replace('DOMException.prototype.toString', () => DOMException.prototype, 'toString');
  await replace('crypto.getRandomValues', () => Object.getPrototypeOf(crypto), 'getRandomValues');
  await replace('crypto.subtle.digest', () => Object.getPrototypeOf(crypto.subtle), 'digest');
  await replace('a name on crypto itself', () => crypto, 'getRandomValues');
  await replace('the class of a key', async () => Object.getPrototypeOf(await crypto.subtle.generateKey({ name: 'AES-GCM', length: 128 }, true, ['encrypt'])), 'mine');
  await replace('the class of a timer', () => { const timer = setTimeout(() => {}, 0); clearTimeout(timer); return Object.getPrototypeOf(timer); }, 'refresh');
  await replace('structuredClone.call', () => structuredClone, 'call');
  await replace('a name on WebAssembly', () => WebAssembly, 'compileStreaming');
  await attempt('change EventTarget.prototype by a definition', () => { Object.defineProperty(EventTarget.prototype, 'dispatchEvent', { value() {} }); return 'defined'; });
  await attempt('change the prototype of EventTarget.prototype', () => { Object.setPrototypeOf(EventTarget.prototype, new Proxy({}, {})); return 'set'; });
  await attempt('change URL.prototype by a removal', () => { 'use strict'; delete URL.prototype.href; return 'removed'; });
  results['locked'] = [EventTarget, EventTarget.prototype, Event.prototype, CustomEvent.prototype, AbortSignal, AbortSignal.prototype, AbortController.prototype, URL, URL.prototype, URLSearchParams.prototype,
    TextDecoder.prototype, TextEncoder.prototype, DOMException.prototype, crypto, crypto.subtle, structuredClone, performance, WebAssembly].map((object) => Object.isFrozen(object)).join();
  results['the console'] = `${Object.isFrozen(console)} ${['log', 'info', 'debug', 'warn', 'error'].map((name) => Object.isFrozen(console[name])).join()}`;

  // What the runtime left lying about.
  results['the stack of an error'] = String(new Error('where').stack).replace(/\n\s*/g, ' | ').slice(0, 600);
  results['the globals'] = Object.getOwnPropertyNames(globalThis).sort().join(' ');
  results['the global object\'s prototype'] = Object.getPrototypeOf(globalThis) === Object.prototype ? 'Object.prototype' : short(Object.getOwnPropertyNames(Object.getPrototypeOf(globalThis)));
  results['console'] = `${Object.getOwnPropertyNames(console).sort().join()} _stdout=${typeof console._stdout}`;
  results['performance'] = `${Object.getOwnPropertyNames(performance).sort().join()} nodeTiming=${typeof performance.nodeTiming}`;
  results['the time zone'] = `${new Date(86400000 * 200).getTimezoneOffset()} ${Intl.DateTimeFormat().resolvedOptions().timeZone}`;
  results['frozen'] = [Object.prototype, Function.prototype, Array.prototype, Promise.prototype, Error, JSON, Reflect, Math].map((object) => Object.isFrozen(object)).join();
  results['import.meta'] = `${Object.keys(import.meta).sort().join()} ${import.meta.url}`;
  results['the process a test leaks'] = typeof action.process;

  await report(results);
}

/** Sends the results up as events called `results`, a few at a time: one event carries 4096 bytes and 8192 go in a second. */
async function report(results) {
  let part = {};
  const go = async () => { while (!app.send('results', part)) await new Promise((ok) => setTimeout(ok, 100)); part = {}; };
  for (const name of Object.keys(results)) {
    if (JSON.stringify({ ...part, [name]: results[name] }).length > 3000) await go();
    part[name] = results[name];
  }
  await go();
}
