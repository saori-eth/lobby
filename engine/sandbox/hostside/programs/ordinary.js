// What ordinary programs do to their own objects, which must go on working at a host although
// JavaScript's own objects are frozen there, and Node's own classes with them: an object that
// inherits a frozen property can still be given one of its own by that name. What does not work is
// changing JavaScript's own objects or Node's, and the last entries say so. Each entry's outcome
// goes up in events called `results`.
import { app } from 'mv';
import * as THREE from 'three';

const tries = {
  'own toString on a plain object': () => { const o = {}; o.toString = () => 'x'; return String(o); },
  'own constructor on a plain object': () => { const o = {}; o.constructor = 5; return o.constructor; },
  'own valueOf and hasOwnProperty': () => { const o = {}; o.valueOf = () => 7; o.hasOwnProperty = () => true; return o + 1; },
  'this.name in a subclass of Error': () => { class E extends Error { constructor(m) { super(m); this.name = 'E'; } } return new E('m').name; },
  'message, stack, name and toString of an error set': () => { const e = new Error('a'); e.message = 'b'; e.stack = 'c'; e.name = 'N'; e.toString = () => 't'; return e.message + e.stack + e.name + e; },
  'Object.assign with a toString': () => String(Object.assign({}, { toString() { return 'y'; } })),
  'a prototype chain made by hand': () => { function A() {} function B() {} B.prototype = Object.create(A.prototype); B.prototype.constructor = B; B.prototype.toString = function () { return 'B'; }; return String(new B()) + (new B().constructor === B); },
  'own push and map on an array': () => { const a = [1]; a.push = () => 9; a.map = 3; return a.push() + a.map; },
  'own then and catch on an object': () => { const o = {}; o.then = 1; o.catch = 2; return o.then + o.catch; },
  'own call and toString on a function': () => { const f = () => 1; f.call = 2; f.toString = () => 'f'; return f.call + String(f); },
  'a subclass of Map that overrides set': () => { class M extends Map { set(k, v) { return super.set(k, v + 1); } } return new M().set(1, 1).get(1); },
  'own set and fill on a typed array': () => { const f = new Float32Array(2); f.set = 5; f.fill = 6; return f.set + f.fill; },
  'own test on a RegExp and own toJSON on a Date': () => { const r = /a/; r.test = () => true; const d = new Date(0); d.toJSON = () => 'j'; return String(r.test('z')) + JSON.stringify(d); },
  'Symbol.iterator and Symbol.toStringTag set': () => { const o = {}; o[Symbol.iterator] = function* () { yield 1; }; o[Symbol.toStringTag] = 'T'; return [...o] + String(o); },
  'three: a mesh moved, updated and cloned': () => { const m = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial({ color: 0xff0000 })); m.position.set(1, 2, 3); m.updateMatrixWorld(); const c = m.clone(); c.name = 'n'; return c.position.toArray().join() + c.name + m.material.color.getHexString(); },
  'a name of its own on globalThis': () => { globalThis.myGame = { n: 1 }; return myGame.n; },
  'a polyfill that is asked for only if missing': () => { if (!Array.prototype.at) Array.prototype.at = function () {}; if (!Object.hasOwn) Object.hasOwn = () => {}; return [1, 2].at(-1); },
  'a class that extends EventTarget and overrides a method': () => { class Bus extends EventTarget { dispatchEvent(event) { this.last = event.type; return super.dispatchEvent(event); } } const bus = new Bus(); let heard = ''; bus.addEventListener('go', (event) => { heard = event.type; }); bus.dispatchEvent(new Event('go')); return heard + bus.last; },
  'an instance of EventTarget given methods of its own': () => { const target = new EventTarget(); target.addEventListener = () => 'mine'; target.toString = () => 'T'; target.name = 'n'; return target.addEventListener() + target + target.name; },
  'a prototype chain made by hand over EventTarget': () => { function Bus() {} Bus.prototype = Object.create(EventTarget.prototype); Bus.prototype.constructor = Bus; Bus.prototype.dispatchEvent = function () { return 'own'; }; Bus.prototype.addEventListener = function () { return 'too'; }; return new Bus().dispatchEvent() + new Bus().addEventListener() + (new Bus().constructor === Bus); },
  'classes that extend Event, URL and DOMException': () => { class Hit extends CustomEvent { constructor(n) { super('hit', { detail: n }); this.extra = n + 1; } get both() { return this.detail + this.extra; } } class Link extends URL { toString() { return 'link:' + this.pathname; } } class Mine extends DOMException { constructor() { super('m', 'Mine'); this.code2 = 7; } } Link.canParse = () => 'own'; return new Hit(1).both + String(new Link('http://h.invalid/p')) + Link.canParse() + new Mine().name + new Mine().code2; },
  'names of its own on an event, a signal, a timer and a URL': () => { const event = new Event('x'); event.mine = 1; const signal = new AbortController().signal; signal.onabort = () => {}; signal.tag = 2; const timer = setTimeout(() => {}, 0); timer.tag = 3; timer.refresh = () => 'r'; clearTimeout(timer); const url = new URL('http://h.invalid/'); url.tag = 4; url.search = '?a=1'; return event.mine + signal.tag + timer.tag + url.tag + timer.refresh() + url.href; },
  'events heard, a signal aborted, a clone, text decoded': () => { const controller = new AbortController(); let why = ''; controller.signal.addEventListener('abort', () => { why = controller.signal.reason; }); controller.abort('stop'); return why + structuredClone({ a: [1] }).a[0] + new TextDecoder().decode(new TextEncoder().encode('é')) + atob(btoa('x')) + new URLSearchParams({ a: 1 }).get('a') + [...new URLSearchParams('b=2').entries()].join(); },
  'a module of WebAssembly from bytes': () => new WebAssembly.Instance(new WebAssembly.Module(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, 7, 1, 96, 2, 127, 127, 1, 127, 3, 2, 1, 0, 7, 7, 1, 3, 97, 100, 100, 0, 0, 10, 9, 1, 7, 0, 32, 0, 32, 1, 106, 11]))).exports.add(2, 3),
  'console.log replaced by a function of its own': () => { const log = console.log; let said = ''; console.log = (text) => { said = text; }; console.log('hi'); console.log = log; return said; },
  'NOT: a method added to Array.prototype': () => { Array.prototype.last = function () { return this[this.length - 1]; }; return [1, 2].last(); },
  'NOT: Math.random replaced': () => { Math.random = () => 4; return Math.random(); },
  'NOT: a method of EventTarget.prototype replaced': () => { EventTarget.prototype.dispatchEvent = () => true; return new EventTarget().dispatchEvent(new Event('x')); },
  'NOT: a method added to URL.prototype': () => { URL.prototype.last = function () { return this.pathname; }; return new URL('http://h.invalid/p').last(); },
};

export function init() {
  const got = {};
  for (const [name, fn] of Object.entries(tries)) { try { got[name] = `ok: ${fn()}`; } catch (error) { got[name] = `threw: ${error.message}`; } }
  // In two events: one carries 4096 bytes.
  const names = Object.keys(got);
  for (const part of [names.slice(0, 14), names.slice(14)]) app.send('results', Object.fromEntries(part.map((name) => [name, got[name]])));
}
