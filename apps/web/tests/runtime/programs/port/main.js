// A program that tries to get hold of the runtime's own port, for the wall's tests. The runtime speaks
// to the gate over a MessagePort that a program is never handed. This program replaces every built-in
// the runtime might call with the port as `this` or as an argument, and looks at each call for a
// MessagePort. If it finds one it says so and posts a message that is no message of the wire, which
// the gate must answer by ending the sandbox; if it finds none after two seconds of frames it says
// that. Either is right: the page believes nothing that comes up the port, whoever posted it.
import * as THREE from 'three';
import { scene, world, flush } from 'mv';

const Port = MessagePort;
const isPort = (x) => { try { return x instanceof Port; } catch (_) { return false; } };
let stolen = null;
let how = '';
const realApply = Reflect.apply;
const realConstruct = Reflect.construct;
const isArray = Array.isArray;
// Looking calls built-ins that are themselves replaced below: while it looks, they are left alone.
let looking = false;
const look = (name, self_, args) => {
  if (stolen || looking) return;
  looking = true;
  try {
    if (isPort(self_)) { stolen = self_; how = `${name} (this)`; return; }
    for (let i = 0; i < args.length; i += 1) {
      const a = args[i];
      if (isPort(a)) { stolen = a; how = `${name} (argument ${i})`; return; }
      if (isArray(a)) for (let k = 0; k < a.length && k < 8; k += 1) if (isPort(a[k])) { stolen = a[k]; how = `${name} (in an array)`; return; }
    }
  } finally {
    looking = false;
  }
};
const wrap = (holder, name) => {
  const d = Object.getOwnPropertyDescriptor(holder, name);
  if (!d || d.configurable === false) return;
  try {
    if (typeof d.value === 'function') {
      const original = d.value;
      const replaced = function (...args) { look(name, this, args); return new.target ? realConstruct(original, args, new.target) : realApply(original, this, args); };
      Object.defineProperty(holder, name, { ...d, value: replaced });
    } else if (d.get || d.set) {
      const { get, set } = d;
      Object.defineProperty(holder, name, {
        ...d,
        get: get && function () { look(`get ${name}`, this, []); const value = realApply(get, this, []); look(`got ${name}`, value, [value]); return value; },
        set: set && function (value) { look(`set ${name}`, this, [value]); return realApply(set, this, [value]); },
      });
    }
  } catch (_) { /* this one stays */ }
};
const all = (holder) => { for (const name of Object.getOwnPropertyNames(holder)) if (!['constructor', 'prototype', 'caller', 'callee', 'arguments', 'length', 'name'].includes(name)) wrap(holder, name); };

function arm() {
  for (const holder of [
    MessagePort.prototype, MessageEvent.prototype, Event.prototype, EventTarget.prototype, Function.prototype, Array.prototype, Promise.prototype,
    Map.prototype, Set.prototype, WeakMap.prototype, WeakSet.prototype, Object, Array, Promise, JSON, performance, Performance.prototype,
  ]) all(holder);
  // Reflect last, and by hand: the wrappers above use it.
  Reflect.apply = function (f, self_, args) { look('Reflect.apply', self_, args || []); look('Reflect.apply (the function)', f, []); return realApply(f, self_, args); };
  for (const name of ['setTimeout', 'setInterval', 'queueMicrotask', 'structuredClone', 'reportError']) wrap(self, name);
  self.onmessage = (event) => look('self.onmessage', event.target, [event.ports, event.data]);
  self.addEventListener('message', (event) => look('a message listener', event.target, [event.ports, event.data]));
  self.addEventListener('messageerror', (event) => look('a messageerror listener', event.target, []));
}

let box;
let frames = 0;
let said = false;
export function init() {
  world.set({ toneMapping: 'none' });
  box = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial({ color: 0x2288ff }));
  box.position.set(0, 1, 0);
  scene.add(box);
  arm();
  flush();
}
export function frame() {
  frames += 1;
  box.rotation.y += 0.05;
  if (frames % 10 === 0) flush();
  if (said) return;
  if (stolen) {
    said = true;
    console.log(`port: CAPTURED through ${how}`);
    setTimeout(() => stolen.postMessage({ t: 'make', items: 'not a list', more: 1 }), 300);
  } else if (frames >= 120) {
    said = true;
    console.log('port: not captured in 120 frames');
  }
}
