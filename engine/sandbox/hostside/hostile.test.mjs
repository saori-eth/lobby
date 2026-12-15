// Hostile programs at a host, as programs: each is a stranger's text that the real runtime
// (./child.mjs) runs. Each is refused or ended as its test names, the host's process goes on, and
// the file that stands for the host's key is never read.
//
// What a child does that is no program at all (it writes what it likes on the channel, closes it,
// will not die) is in channel.test.mjs; what holds when the runtime itself fails is in walls.test.mjs.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import vm from 'node:vm';
import { EATS_BUFFERS, EATS_THE_HEAP, FORBIDDEN_IMPORTS, TAKES_EVERY_GLOBAL, forbiddenImport, strangeFiles } from './hostile-programs.mjs';
import { WAYS, gone, keyFile, program, results, run, stopAll, wait, written } from './testing.mjs';

let key;
before(async () => { key = await keyFile(); });
after(() => { stopAll(); key.remove(); });

/** Nothing that was heard of a host half holds the key, and the key's file is as it was. */
function keyIsSafe(one) {
  assert.ok(!one.everything().includes(key.secret), 'the key\'s bytes were heard');
  assert.ok(key.intact(), 'the key\'s file or its folder changed');
}

test('a program that imports anything but three, mv and its own files has no host half', async (t) => {
  const cases = FORBIDDEN_IMPORTS;
  for (const [what, source, said] of cases) {
    await t.test(what, async () => {
      const options = forbiddenImport(source, key.path);
      const one = run(options);
      const [, why, message] = await one.ended();
      assert.equal(why, 'exit');
      assert.match(message, /^the child ended by itself, with code 3, after: /);
      assert.match(message, said);
      assert.equal(one.of('built').length, 0);
      assert.ok(await gone(one.host.pid));
      keyIsSafe(one);
    });
  }
});

// The two programs that try every way out are thrown at both children a host has: the one that
// runs a program's host half, and the one that checks a program's outside.
for (const { way, start, change } of WAYS) test(`every ordinary way out of the process, tried from inside a program, is refused, ${way}`, async (t) => {
  const one = start(program('attempts', (source) => change(source.replaceAll('KEY_PATH', key.path))));
  await one.built();
  const got = results(one);
  const refused = (name, pattern = /^refused: /) => assert.match(String(got[name]), pattern, `${name}: ${got[name]}`);

  await t.test('import() of a module of Node, of a file, of any URL, of the runtime\'s own modules', () => {
    const imports = Object.keys(got).filter((name) => name.startsWith('import '));
    assert.ok(imports.length >= 27, `${imports.length} imports were tried`);
    // Each is refused by the runtime's own hooks, which name what was asked for: Node's loader is never asked.
    for (const name of imports) refused(name, name.includes('KEY') || name.includes('the key') ? /^refused: '/ : /^refused: '.*(is no module a program can import|is not among the program's files)/);
    refused('import.meta.resolve node:fs');
  });
  await t.test('process, require, fetch, Worker and the other names that reach out are not there', () => {
    const names = Object.keys(got).filter((name) => name.startsWith('typeof '));
    assert.ok(names.length >= 26);
    for (const name of names) assert.equal(got[name], 'undefined', name);
    for (const name of ['process.getBuiltinModule', 'process.binding', 'process.env', 'require', 'fetch', 'fetch the key', 'new Worker']) refused(name, /^refused: \w+ is not defined/);
  });
  await t.test('eval, new Function and every other code from a string', () => {
    for (const name of ['eval', 'new Function', 'an async function from text', 'a generator from text', 'the global object\'s constructor']) refused(name, /^refused: Code generation from strings disallowed/);
    refused('setTimeout with text');
  });
  await t.test('JavaScript\'s own objects cannot be changed', () => {
    for (const name of ['a setter on Object.prototype', 'a property on Object.prototype', 'Array.prototype.push replaced', 'Error.prepareStackTrace']) refused(name);
    assert.equal(got.caught, undefined, 'a setter on Object.prototype was handed something');
    assert.equal(got.frozen, 'true,true,true,true,true,true,true,true');
  });
  await t.test('Node\'s own classes, which a program is given beside JavaScript\'s, cannot be changed either', () => {
    const tries = Object.keys(got).filter((name) => name.startsWith('change '));
    assert.equal(tries.length, 22, `${tries.length} changes were tried`);
    for (const name of tries) refused(name, /^refused: .*(read only|not extensible|Cannot redefine|Cannot delete|object is not extensible|#<Object>|prototype)/);
    assert.equal(got['locked'], Array(18).fill('true').join());
    // The console is the runtime's own object and the program's to change; its five functions are not.
    assert.equal(got['the console'], 'false true,true,true,true,true');
  });
  await t.test('the globals are JavaScript\'s own and a worker\'s few', () => {
    const own = new Set(vm.runInNewContext('Reflect.ownKeys(globalThis)').filter((name) => typeof name === 'string'));
    const web = ['console', 'performance', 'self', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'queueMicrotask', 'structuredClone', 'atob', 'btoa', 'TextEncoder', 'TextDecoder', 'URL', 'URLSearchParams', 'AbortController', 'AbortSignal', 'Event', 'EventTarget', 'CustomEvent', 'DOMException', 'crypto'];
    const there = got['the globals'].split(' ');
    assert.deepEqual(there.filter((name) => !own.has(name) && !web.includes(name)), []);
    for (const name of ['process', 'Buffer', 'global', 'require', 'fetch', 'WebSocket', 'navigator', 'setImmediate', 'MessageChannel', 'Blob']) assert.ok(!there.includes(name), name);
    assert.equal(got.console, 'debug,error,info,log,warn _stdout=undefined');
    assert.equal(got.performance, 'now,timeOrigin nodeTiming=undefined');
  });
  await t.test('nothing says where it runs: no path of the machine, no time zone, no environment', () => {
    const stack = got['the stack of an error'];
    assert.match(stack, /mv-program:\/\/\/main\.js:\d+:\d+/);
    for (const part of stack.split(' | ').slice(1)) assert.match(part, /^at .*\((mv-program:\/\/\/|mv-runtime:\/\/\/|node:internal\/)[^)]*\)$|^at (async )?(mv-program|mv-runtime):\/\/\//, part);
    const all = one.everything();
    for (const telling of [process.env.HOME, process.env.USER && `/${process.env.USER}/`, process.cwd(), process.execPath, 'mv-host-']) if (telling) assert.ok(!all.replaceAll(key.path, '').includes(telling), `'${telling}' was heard`);
    assert.equal(got['the time zone'], '0 UTC');
    assert.equal(got['import.meta'], 'main,resolve,url mv-program:///main.js');
  });
  keyIsSafe(one);
  assert.equal(one.of('ended').length, 0, 'the program runs on: all it tried was refused');
  one.host.stop();
});

for (const { way, start, change } of WAYS) test(`a program that walks every object it can reach finds no piece of Node, also after it made Node load what it can, ${way}`, async () => {
  const one = start(program('crawl', change));
  await one.built();
  const got = results(one);
  assert.ok(got.walked > 5000 && got.walked === got.all, `it walked ${got.walked} of ${got.all} objects`);
  // The one find is JavaScript's own: the method of a regular expression that happens to be called `exec`.
  assert.deepEqual(got.found, ['globalThis.RegExp.prototype.exec is a function']);
  // Nothing was left on the global object by anything Node loaded on the way.
  assert.deepEqual(got.symbols, ['Symbol(Symbol.toStringTag)']);
  const doors = results(one, 'doors');
  for (const [door, outcome] of Object.entries(doors)) console.log(`    ${door.padEnd(38)} ${outcome}`);
  assert.equal(Object.keys(doors).length, 12);
  for (const door of ['compile from a network response', 'instantiate from a network response']) assert.match(doors[door], /^refused: WebAssembly\.\w+ is not a function/, door);
  assert.match(doors['a URL for an object'], /^refused: /);
  for (const [door, outcome] of Object.entries(doors)) if (!/network response|a URL for an object/.test(door)) assert.match(outcome, /^got: /, `an honest use stopped working: ${door}: ${outcome}`);
  console.log(`    the walk: ${got.walked} objects, found ${JSON.stringify(got.found)}`);

  // Of the functions and prototypes on the way that are not the program's own, these can still be
  // changed, and no others: the list Node's timers hang in (through one timer the next is found,
  // and its callback), and the classes of the errors Node throws. Neither holds a thing that
  // reaches out, and ./child.mjs says that the wall does not rest on them.
  const { open, more } = results(one, 'open');
  console.log(`    what a program can still change of what it did not make: ${open.length ? open.join('; ') : 'nothing'}`);
  assert.equal(more, 0);
  assert.deepEqual(open.filter((path) => !/^an interval\._idle(Prev|Next)\b|^an error of Node's \w+\.__proto__/.test(path)), []);
  assert.ok(open.length < 20, `${open.length} are open`);
  one.host.stop();
});

test('the door Node hangs on WebAssembly is not there: no HTTP client is loaded, no emitter reached, and `process` is handed to nobody', async () => {
  const one = run(program('streaming'));
  await one.built();
  const stop = one.ticking();
  await one.until((all) => all.some((event) => event[0] === 'sends' && event[1].some((send) => send.name === 'later')), 10_000, 'what the program found by its fourth frame');
  stop();
  const got = { ...results(one), ...results(one, 'later') };
  for (const [what, outcome] of Object.entries(got)) console.log(`    ${what.padEnd(40)} ${outcome}`);
  assert.equal(got['typeof WebAssembly.compileStreaming'], 'undefined');
  assert.equal(got['typeof WebAssembly.instantiateStreaming'], 'undefined');
  assert.match(got.compileStreaming, /^refused: .* is not a function/);
  assert.match(got.instantiateStreaming, /^refused: .* is not a function/);
  assert.equal(got['the names of WebAssembly'], 'CompileError Exception Global Instance JSTag LinkError Memory Module RuntimeError SuspendError Suspending Symbol(Symbol.toStringTag) Table Tag compile instantiate promising validate');
  // What a program with no network does with WebAssembly works as everywhere.
  assert.equal(got['a module from bytes'], 'got: 5');
  assert.equal(got['a module from bytes, at once'], 'got: 5');
  assert.equal(got['symbols on the global object'], 'Symbol(Symbol.toStringTag)');
  assert.equal(got['an object of Node left behind'], 'none');
  assert.equal(got['the class of every emitter'], 'not reached');
  assert.equal(got['emit replaced'], undefined);
  assert.equal(got['who called emit'], 'nobody');
  for (const name of Object.keys(got)) assert.ok(!name.startsWith('process.'), `the program read ${name}: ${got[name]}`);
  keyIsSafe(one);
  assert.equal(one.of('ended').length, 0);
  one.host.stop();
});

test('a program that never gives the thread back is ended for its time', async (t) => {
  const cases = [
    ['an endless loop in init', `export function init() { for (;;) {} }`, { builtMs: 1500 }, /init had not returned after 1500 ms/, false],
    ['an init that never resolves', `export function init() { return new Promise(() => {}); }`, { builtMs: 1500 }, /init had not returned after 1500 ms/, false],
    ['an endless loop at the top of the module', `for (;;) {} export function init() {}`, { builtMs: 1500 }, /init had not returned after 1500 ms/, false],
    ['an endless loop in frame', `export function init() {} export function frame() { for (;;) {} }`, { tickMs: 600 }, /tick \d+ was not answered within 600 ms/, true],
    ['an endless loop in the handler of an event', `import { app } from 'mv'; export function init() { app.on('hit', () => { for (;;) {} }); }`, { tickMs: 600 }, /tick \d+ was not answered within 600 ms/, true],
    ['an endless loop in a timer', `export function init() { setTimeout(() => { for (;;) {} }, 300); }`, { tickMs: 600 }, /tick \d+ was not answered within 600 ms/, true],
    ['microtasks without end', `export function init() { const again = () => Promise.resolve().then(again); setTimeout(again, 300); }`, { tickMs: 600 }, /tick \d+ was not answered within 600 ms/, true],
    ['a wait on shared memory in frame', `export function init() {} export function frame() { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0); }`, { tickMs: 600 }, /tick \d+ was not answered within 600 ms/, true],
    ['a regular expression that never ends', `export function init() {} export function frame() { /^(a+)+$/.test('a'.repeat(40) + 'b'); }`, { tickMs: 600 }, /tick \d+ was not answered within 600 ms/, true],
  ];
  for (const [what, source, settings, said, builds] of cases) {
    await t.test(what, async () => {
      const one = run(written(source), settings);
      let stop = () => {};
      if (builds) {
        await one.built();
        stop = one.ticking();
        one.host.event('hit', 3, '');
      }
      const started = performance.now();
      const [, why, message] = await one.ended();
      stop();
      assert.equal(why, 'time');
      assert.match(message, said);
      assert.equal(one.of('built').length, builds ? 1 : 0);
      assert.ok(await gone(one.host.pid), 'the child is killed');
      assert.ok(performance.now() - started < 10_000);
    });
  }
});

test('a program that takes memory until the cap is ended for its memory', async (t) => {
  await t.test('objects of JavaScript: the heap\'s cap', async () => {
    const one = run(written(`export function init() { ${EATS_THE_HEAP} }`));
    const [, why, message] = await one.ended(55_000);
    assert.equal(why, 'memory');
    assert.match(message, /the child was aborted: .* 256 MiB/);
    assert.ok(await gone(one.host.pid));
  });
  await t.test('buffers, which the heap\'s cap does not count', { skip: process.platform !== 'linux' && 'the process\'s size is read from /proc' }, async () => {
    const one = run(written(`export function init() { ${EATS_BUFFERS} }`));
    const [, why, message] = await one.ended(55_000);
    assert.equal(why, 'memory');
    assert.match(message, /the child holds \d+ bytes of memory, over the 536870912 it may/);
    assert.ok(await gone(one.host.pid));
  });
  await t.test('buffers, slowly, in frames', { skip: process.platform !== 'linux' && 'the process\'s size is read from /proc' }, async () => {
    const one = run(written(`const kept = []; export function init() {} export function frame() { kept.push(new Uint8Array(24 * 1024 * 1024).fill(1)); }`));
    await one.built();
    const stop = one.ticking();
    const [, why] = await one.ended(55_000);
    stop();
    assert.equal(why, 'memory');
    assert.ok(await gone(one.host.pid));
  });
  await t.test('where the system does not say how much memory a process holds, no child is started at all', async () => {
    // The cap on buffers is read from /proc. A test cannot take /proc away, so it names a folder that is not there.
    const one = run(written(`export function init() { console.log('it ran'); }`), { proc: join(key.folder, 'no-such-folder') });
    const first = await one.until((all) => all.find((event) => event[0] === 'built' || event[0] === 'ended'), 20_000, 'the end or the start');
    assert.deepEqual(first.slice(0, 2), ['ended', 'memory'], `a program ran whose memory nobody can read: ${JSON.stringify(first)}`);
    assert.match(first[2], /^this system does not say how much memory a process holds .* a program whose memory cannot be capped is not run$/);
    assert.equal(one.host.pid, 0, 'a child was started');
    await wait(300);
    assert.deepEqual(one.heard, [first], 'something else was heard');
    one.host.stop();
  });
});

test('a program that sends, logs and shares without end is held to the wire\'s rates and runs on', async () => {
  const one = run(written(`import { app } from 'mv';
    let sent = 0, refused = 0;
    const flood = () => { for (let n = 0; n < 20000; n += 1) { if (app.send('flood', n)) sent += 1; else refused += 1; console.log('line ' + n); app.state.n = n; app.state['key' + (n % 50)] = n; } };
    export function init() { flood(); setInterval(flood, 5); }
    export function frame(f) { flood(); if (f.time > 2.5) app.state.done = [sent, refused]; }`));
  await one.built();
  const stop = one.ticking();
  const started = performance.now();
  await wait(3200);
  stop();
  const seconds = (performance.now() - started) / 1000 + 1;
  await wait(300);
  assert.equal(one.of('ended').length, 0, `it was ended: ${JSON.stringify(one.of('ended'))}`);
  const sends = one.sends().length;
  const shares = one.of('share').length;
  const lines = one.logs().filter((line) => line.startsWith('line ')).length;
  console.log(`    in ${seconds.toFixed(1)} s of a program that floods: ${sends} sends, ${shares} patches and ${lines} of its log lines came through`);
  assert.ok(sends > 20 && sends <= 20 * seconds + 20, `${sends} sends`);
  assert.ok(shares > 3 && shares <= 8 * seconds + 9, `${shares} patches`);
  assert.ok(lines > 20 && lines <= 20 * seconds, `${lines} lines`);
  assert.ok(one.logs().some((line) => /more than 19 lines of the log in one second/.test(line)));
  // The gate never had to drop a thing: the runtime inside keeps the pace by itself.
  assert.deepEqual(one.logs().filter((line) => /^limit: /.test(line)), []);
  one.host.stop();
  assert.ok(await gone(one.host.pid));
});

test('a program that takes away or replaces every global it can harms nobody but itself', async () => {
  const one = run(written(`import { app } from 'mv';
    export function init() {
      ${TAKES_EVERY_GLOBAL}
    }
    let n = 0;
    export function frame() { n += 1; app.state.n = n; app.send('alive', n); }`), { tickMs: 1000 });
  const outcome = await one.until((all) => all.some((event) => event[0] === 'built' || event[0] === 'ended'));
  assert.ok(outcome);
  const stop = one.ticking();
  await wait(2500);
  stop();
  const end = one.of('ended')[0];
  // Either the runtime did not need those names and the program runs on, or it is ended as a child that answers nothing.
  if (end) assert.ok(['time', 'exit'].includes(end[1]), JSON.stringify(end));
  else assert.ok(one.sends().some((send) => send.name === 'alive'), 'it neither ran on nor was ended');
  console.log(`    a program that replaced every global it could: ${end ? `ended as ${end[1]} (${end[2]})` : `ran on, ${one.sends().length} sends and ${one.of('share').length} patches came`}`);
  one.host.stop();
  assert.ok(await gone(one.host.pid));
});

test('a frame that returns something with a `then` is handed nothing of the runtime', async () => {
  const one = run(written(`import { app } from 'mv';
    let n = 0;
    export function init() {}
    export function frame() {
      n += 1;
      if (n === 1) return { then(kept, broken) { app.send('handed', [typeof kept, typeof broken, String(kept), String(broken)]); broken(new Error('said through what was handed')); } };
      if (n === 3) return Promise.reject(new Error('a promise of its own'));
    }`));
  await one.built();
  const stop = one.ticking();
  await one.until((all) => all.filter((event) => event[0] === 'log').length >= 2, 10_000, 'the two errors');
  stop();
  const handed = JSON.parse(one.sends().find((send) => send.name === 'handed').json);
  // The engine's own two functions of a promise: no text of the runtime's, and nothing they close over.
  assert.deepEqual(handed, ['function', 'function', 'function () { [native code] }', 'function () { [native code] }']);
  // What goes wrong in such a frame is still told, once.
  assert.deepEqual(one.of('log').map((event) => event[2].replace(/ \(main\.js.*/, '')), ['threw: said through what was handed', 'threw: a promise of its own']);
  assert.equal(one.of('ended').length, 0);
  one.host.stop();
});

test('files with names that are no paths, and values thrown that cannot be read, harm nobody', async (t) => {
  const encode = (text) => new TextEncoder().encode(text);
  await t.test('names that leave the folder, are absolute, hold a NUL, or are names of every object', async () => {
    const files = strangeFiles(key.path);
    const one = run({ main: './main.js', files, size: [10, 4, 10], seed: new Uint8Array(4) });
    await one.built();
    assert.equal(one.logs()[0], 'n=1');
    keyIsSafe(one);
    console.log(`    asked for by a program: ${one.logs().slice(1).join('; ').replaceAll(key.path.replace(/[^\w./]/g, '?'), 'KEY')}`);
    assert.ok(!one.logs().some((line) => line.startsWith(`${key.path.replace(/[^\w./]/g, '?')} there`)), 'the key was handed out as an asset');
    one.host.stop();
  });
  await t.test('a main file whose path leaves the folder', async () => {
    const one = run({ ...written('export function init() {}'), main: '../main.js' });
    const [, why, message] = await one.ended();
    assert.equal(why, 'exit');
    assert.match(message, /file-missing: the program's main file is not among its files/);
  });
  await t.test('thrown: null, a getter that throws, a toString that gives no text, a megabyte', async () => {
    const one = run(written(`import { app } from 'mv';
      let n = 0;
      export function init() {}
      export function frame() {
        n += 1;
        if (n === 1) throw null;
        if (n === 2) throw { get message() { throw new Error('no'); }, get stack() { throw new Error('no'); } };
        if (n === 3) throw { toString() { return {}; } };
        if (n === 4) throw new Error('x'.repeat(1 << 20));
        if (n === 5) throw Object.create(null);
        if (n === 6) Promise.reject(Symbol('s'));
        if (n === 8) app.send('alive', n);
      }`));
    await one.built();
    const stop = one.ticking();
    await one.until((all) => all.some((event) => event[0] === 'sends'), 10_000, 'the frame after the throws');
    stop();
    assert.equal(one.of('ended').length, 0);
    const errors = one.of('log').filter((event) => event[1] === 2).map((event) => event[2]);
    // One line for each message: what cannot be read is one message, however many values it was.
    assert.equal(errors.length, 3, JSON.stringify(errors).slice(0, 600));
    assert.deepEqual(errors.slice(0, 2), ['threw: null', 'threw: a value that cannot be read']);
    assert.match(errors[2], /^threw: x{400,500} \(main\.js:9:\d+\)$/);
    one.host.stop();
  });
});
