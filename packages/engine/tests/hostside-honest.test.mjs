// An honest program's host half, from its start to its stop: what it is given, what it hears and
// what the engine hears of it.

import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { alive, gone, program, results, run, stopAll, wait, written } from './hostside.mjs';

after(stopAll);

/** One person as a record of the wire's PLAYER: the number, the feet, the head, its rotation, the left hand if `hand`. */
function person(id, x, hand = false) {
  const f = new Float32Array(27);
  f.set([id, x, 0, 2, x, 1.6, 2, 0, 0, 0, 1]);
  if (hand) f.set([1, x, 1, 2, 0, 0, 0, 1], 11);
  return f;
}
const people = (...list) => { const f = new Float32Array(27 * list.length); list.forEach((one, at) => f.set(one, 27 * at)); return f; };

test('an honest program: init, built, frames with the people it is given, an event in, sends and patches out in order, the log, stop', async () => {
  const one = run(program('honest'));
  await one.built();
  const builtAt = one.heard.findIndex((event) => event[0] === 'built');

  // What init was given, and what it could import.
  const logs = one.logs();
  assert.equal(logs[0], 'init host=true me=0 size=10,4,10 seed=1,2,3,4 limits={} backend=none immersive=false frozen=true');
  assert.equal(logs[1], 'three=function scene=true tsl=function twice=42 asset=some words default=true');
  // What init said comes before `built`, in the order it was said: the send, then the state it set.
  const before = one.heard.slice(0, builtAt).filter((event) => event[0] === 'sends' || event[0] === 'share');
  assert.deepEqual(before, [
    ['sends', [{ name: 'hello', json: '{"from":"init"}', to: 0 }]],
    ['share', { set: '{"open":false,"count":0}', del: [] }],
  ]);

  // Two people for five ticks, then one of them: exactly what the array holds reaches the program.
  let ticks = 0;
  const stop = one.ticking((n) => { ticks = n; return n < 6 ? people(person(7, 1, true), person(9, -2)) : people(person(7, 1, true)); });
  await one.until((all) => all.some((event) => event[0] === 'log' && event[2].startsWith('frame ')));
  one.host.event('toggle', 7, '{"a":1}');
  await one.until((all) => all.some((event) => event[0] === 'share' && event[1].del.includes('by')), 10_000, 'the patch of the fifth frame');
  await one.until((all) => all.some((event) => event[0] === 'log' && event[2].startsWith('left ')), 10_000, 'the leave');
  stop();

  assert.match(one.logs().find((line) => line.startsWith('frame ')), /^frame me=null others=2 time=0\.\d+ delta=0\.\d+ players=2$/);
  assert.equal(one.logs().find((line) => line.startsWith('seen ')), 'seen enter 7; enter 9');
  assert.equal(one.logs().find((line) => line.startsWith('left ')), 'left 9');

  // The event came in with the number the engine gave it, and its answers went out: to everyone, and to that one.
  const sends = one.sends();
  assert.deepEqual(sends.find((send) => send.name === 'toggled'), { name: 'toggled', json: '{"open":true,"data":{"a":1}}', to: 0 });
  assert.deepEqual(sends.find((send) => send.name === 'thanks'), { name: 'thanks', json: '7', to: 7 });
  assert.deepEqual(sends.find((send) => send.name === 'counted'), { name: 'counted', json: '2', to: 0 });

  // The state: set in init, changed by the event, changed in a frame, a key deleted, in that order,
  // and each patch after the sends that were made before it.
  const order = one.heard.filter((event) => event[0] === 'sends' || event[0] === 'share').flatMap((event) => (event[0] === 'sends' ? event[1].map((send) => `send ${send.name}`) : [`share ${Object.keys(JSON.parse(event[1].set)).join()}${event[1].del.length ? ` del ${event[1].del.join()}` : ''}`]));
  assert.deepEqual(order, ['send hello', 'share open,count', 'send toggled', 'send thanks', 'share open,by', 'send counted', 'share count,who', 'share time del by']);
  const who = JSON.parse(one.of('share').map((event) => event[1].set).find((set) => set.includes('"who"'))).who;
  // Only what the players array held: the number, the feet, the head, the hand that is there.
  assert.deepEqual(who, [[7, 1, 0, 2, 1, 1.600000023841858, 2, 0, 0, 0, 1, '1,1,2', null], [9, -2, 0, 2, -2, 1.600000023841858, 2, 0, 0, 0, 1, null, null]]);
  assert.equal(one.of('ended').length, 0);
  assert.ok(ticks >= 6);

  // Stop: the child is gone, and nothing is heard afterwards.
  const pid = one.host.pid;
  assert.ok(pid > 0 && alive(pid), 'the child runs until it is stopped');
  const heardBefore = one.heard.length;
  one.host.stop();
  assert.ok(await gone(pid), 'the child is gone after stop()');
  one.host.tick(1000, 50, 0.05, new Float32Array(0));
  one.host.event('toggle', 7, '');
  await wait(300);
  assert.equal(one.heard.length, heardBefore, 'nothing is heard after stop()');
});

test('the time of a tick reaches a frame exactly, however long the host has run', async () => {
  const one = run(written(`import { app } from 'mv'; export function init() {} export function frame(f) { app.send('time', [f.time, f.delta, f.me, f.others.length]); }`));
  await one.built();
  // Thirty days in: a 32-bit float counts seconds no finer than a quarter of one by then.
  one.host.tick(1, 2592000.05, 0.05, new Float32Array(0));
  const sent = await one.until((all) => all.find((event) => event[0] === 'sends'));
  assert.deepEqual(JSON.parse(sent[1][0].json), [2592000.05, 0.05, null, 0]);
  one.host.stop();
});

test('a host holds nobody: control.take() gives a handle that is not held, and the input is at rest', async () => {
  const one = run(written(`import { app, control } from 'mv'; let c; export function init() { c = control.take(); } export function frame(f) { c.player.position.set(1, 0, 1); app.send('rest', [c.held, control.take().held, f.input.move, f.input.down('KeyW'), f.input.pressed('Space')]); }`));
  await one.built();
  const stop = one.ticking(() => people(person(7, 1)));
  await one.until(() => one.sends().length >= 2, 10_000, 'two frames');
  stop();
  assert.equal(one.sends().find((send) => send.name === 'rest').json, '[false,false,[0,0],false,false]');
  assert.deepEqual(one.logs().filter((line) => /control|input/.test(line)), []);
});

test('what a half says between ticks, and with no tick at all, is handed on soon and in few pieces', async () => {
  const one = run(written(`import { app } from 'mv'; export function init() { let n = 0; const timer = setInterval(() => { app.send('n', n); n += 1; if (n === 18) clearInterval(timer); }, 5); }`));
  await one.built();
  await one.until(() => one.sends().length === 18, 10_000, 'all that was said');
  assert.deepEqual(one.sends().map(({ json }) => JSON.parse(json)), Array.from({ length: 18 }, (_, n) => n));
  const pieces = one.at.filter((_, index) => one.heard[index][0] === 'sends');
  const seconds = (pieces.at(-1) - pieces[0]) / 1000;
  assert.ok(pieces.length <= seconds * 40 + 3, `it was handed on in ${pieces.length} pieces within ${seconds} s`);
});

test('events that are not as the wire says never reach the program, and the log says so', async () => {
  const one = run(written(`import { app } from 'mv'; export function init() { for (const name of ['hit', 'state', 'enter']) app.on(name, (data, from) => app.send('got', [name, data, from])); }`));
  await one.built();
  const stop = one.ticking();
  one.host.event('hit', 0, '1');             // from nobody
  one.host.event('hit', 2 ** 24, '1');       // no number a visitor goes by
  one.host.event('state', 3, '["x"]');       // a name the runtime raises itself
  one.host.event('hit', 3, '"\ud83d"');      // half of a surrogate pair
  one.host.event('hit', 3, 'x'.repeat(4097)); // one byte too long
  one.host.event('hit', 3, 'this is no JSON'); // passes the gate, and the runtime drops it
  one.host.event('hit', 5, '{"ok":true}');
  await one.until((all) => all.some((event) => event[0] === 'sends'));
  await wait(1300);
  stop();
  assert.deepEqual(one.sends().map((send) => send.json), ['["hit",{"ok":true},5]']);
  const said = one.logs().join('\n');
  assert.match(said, /undelivered: a event for this sandbox was not passed down/);
  assert.match(said, /an event 'hit' came with data that is no JSON and was dropped/);
  one.host.stop();
});

test('a program that does not start has no host half: the log says why and the child ends itself', async (t) => {
  const cases = [
    ['a main file that is not there', { ...written(''), main: 'other.js' }, /file-missing: the program's main file is not among its files \(other\.js\)/],
    ['no init', written('export const nothing = 1;'), /no-init: main\.js exports no function init/],
    ['a text that does not parse', written('export function init() { return 1 +; }'), /syntax: .*\(main\.js\)/],
    ['an import of a file that is not there', written(`import './gone.js'; export function init() {}`), /file-missing: '\.\/gone\.js' is not among the program's files \(main\.js\)/],
    ['an init that throws', written(`export function init() { throw new Error('no luck'); }`), /threw: no luck \(main\.js:1:32\)/],
    ['an init that rejects', written(`export async function init() { await null; throw new Error('later'); }`), /threw: later \(main\.js:1:\d+\)/],
  ];
  for (const [what, options, said] of cases) {
    await t.test(what, async () => {
      const one = run(options);
      const [, why, message] = await one.ended();
      assert.equal(why, 'exit');
      assert.match(message, /^the child ended by itself, with code 3, after: /);
      assert.match(message, said);
      assert.match(one.logs().join('\n'), said);
      assert.equal(one.of('built').length, 0);
      assert.ok(await gone(one.host.pid));
    });
  }
});

test('what a program throws after init is a line of the log, once for each message, and the calls go on', async () => {
  const one = run(written(`import { app } from 'mv';
    export function init() { setTimeout(() => { throw new Error('in a timer'); }, 10); Promise.reject(new Error('in a promise')); app.on('hit', () => { throw new Error('in a handler'); }); }
    let n = 0; export function frame() { n += 1; if (n === 5) app.send('alive', n); throw new Error('in a frame'); }`));
  await one.built();
  const stop = one.ticking();
  one.host.event('hit', 3, '');
  await one.until((all) => all.some((event) => event[0] === 'sends'));
  await wait(200);
  stop();
  const errors = one.of('log').filter((event) => event[1] === 2).map((event) => event[2]);
  for (const where of ['in a timer', 'in a promise', 'in a handler', 'in a frame']) assert.equal(errors.filter((line) => line.includes(where)).length, 1, `${where}: ${errors}`);
  assert.match(errors.find((line) => line.includes('in a frame')), /^threw: in a frame \(main\.js:3:\d+\)$/);
  assert.equal(one.of('ended').length, 0);
  one.host.stop();
});

test('what ordinary programs do to their own objects works at a host, where JavaScript\'s own objects are frozen and Node\'s own classes locked', async () => {
  const one = run(program('ordinary'));
  await one.built();
  const got = results(one);
  const fine = Object.entries(got).filter(([name]) => !name.startsWith('NOT: '));
  assert.equal(fine.length, 25);
  assert.deepEqual(fine.filter(([, outcome]) => !outcome.startsWith('ok: ')), []);
  assert.equal(got['this.name in a subclass of Error'], 'ok: E');
  assert.equal(got['three: a mesh moved, updated and cloned'], 'ok: 1,2,3nff0000');
  assert.equal(got['a class that extends EventTarget and overrides a method'], 'ok: gogo');
  assert.equal(got['an instance of EventTarget given methods of its own'], 'ok: mineTn');
  assert.equal(got['a prototype chain made by hand over EventTarget'], 'ok: owntootrue');
  assert.equal(got['classes that extend Event, URL and DOMException'], 'ok: 3link:/pownMine7');
  assert.equal(got['names of its own on an event, a signal, a timer and a URL'], 'ok: 10rhttp://h.invalid/?a=1');
  assert.equal(got['events heard, a signal aborted, a clone, text decoded'], 'ok: stop1éx1b,2');
  assert.equal(got['a module of WebAssembly from bytes'], 'ok: 5');
  assert.equal(got['console.log replaced by a function of its own'], 'ok: hi');
  // The price of the frozen objects: a program that changes JavaScript's own objects does not run at a host as it does at a visitor.
  assert.match(got['NOT: a method added to Array.prototype'], /^threw: Cannot add property last, object is not extensible/);
  assert.match(got['NOT: Math.random replaced'], /^threw: Cannot assign to read only property 'random'/);
  // And of the locked classes: Node's own are not a program's to change either.
  assert.match(got['NOT: a method of EventTarget.prototype replaced'], /^threw: Cannot assign to read only property 'dispatchEvent'/);
  assert.match(got['NOT: a method added to URL.prototype'], /^threw: Cannot add property last, object is not extensible/);
  one.host.stop();
});

test('a warning of Node\'s own, which a program can cause, ends nothing and writes nothing', async () => {
  // Eleven listeners on one signal: Node warns of a leak, on an error output that a host's child does not have.
  const one = run(written(`import { app } from 'mv';
    export function init() { const signal = new AbortController().signal; for (let n = 0; n < 30; n += 1) signal.addEventListener('abort', () => {}); const target = new EventTarget(); for (let n = 0; n < 30; n += 1) target.addEventListener('x', () => {}); }
    let n = 0; export function frame() { n += 1; if (n === 4) app.send('alive', n); }`));
  await one.built();
  const stop = one.ticking();
  await one.until((all) => all.some((event) => event[0] === 'sends'));
  stop();
  assert.deepEqual(one.of('log'), []);
  assert.equal(one.of('ended').length, 0);
  one.host.stop();
});
