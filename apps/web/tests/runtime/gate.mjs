// Checks the wall between a block's program and the page: the gate's checks (packages/engine/sandbox/checks.ts),
// the sandbox's frame and its policy (packages/engine/sandbox/sandboxes.ts, inside/frame.js) and the crash guard
// (packages/engine/sandbox/guard.ts), in a real browser, with stand-in sandboxes (see gate-page.ts).
//
// Opens tests/runtime/gate.html as the dev server serves it and starts one server of its own on a
// free loopback port, which only counts what reaches it.
//
// Cases:
//   honest    An honest sandbox's items and states arrive on the main thread whole and in order.
//   hostile   A table of malformed messages, items and states. Each is refused the way the wire
//             says: the sandbox ended, or the one thing dropped or clamped and reported, up and down.
//   account   What the gate counts is right after things are replaced and dropped.
//   limits    Each limit drops and reports.
//   fold      What comes between two frames is handed on as one batch in which later values win.
//   flood     10,000 messages every 16 ms end the sandbox and leave the page's frames where they
//             were; so do 500 heavy states a second, which is no flood by the wire.
//   channel   What a program says to the other end of its block, and what comes back (the wire's rule
//             7). A table of sends and shares from a visitor's and from the host's sandbox: the wrong
//             shape, the wrong role, a name against the rule, a lifecycle name, data and state one byte
//             over in characters of two, three and four bytes, each rate at its edge and one over.
//             And of what the page passes down (welcome, patch, event, offline): each of the wrong
//             shape, for the wrong role, before the welcome or one byte over is not passed. The JSON
//             is never read. While the page takes no batch at most 64 sends wait.
//   actions   What a program offers the visitor to do (rule 8): shape, role, a label of control,
//             direction and zero-width characters made one line of 40 that steers nothing, a place
//             outside the box or of no number brought in, the limit; a trigger is passed down only for
//             an action that is there, while the visitor is inside, five times a second.
//   things    Shared things (rule 11), as far as it takes a browser: packages/engine/tests/things.test.mjs
//             tries every wrong length, role, rate and number against the same checks in Node. Here the
//             bytes cross two threads as they do for a visitor: what a program declares, claims and says
//             in its answers is handed on whole and in order, over buffers of its own and no larger
//             ones; bytes over shared memory, over a buffer that can be resized, of another kind or of a
//             length that was not declared end the sandbox; whose the things are, the history and what
//             other copies said come down, to a copy that is welcomed and to no other.
//   outside   The outside of a block (rule 9). A table of answers of the outside phase: the wrong
//             shape, counts out of range, a buffer of the wrong length, of shared memory or one that
//             can be resized, a second answer, one nobody asked for, none within the clock and one
//             after it (ended for 'clock'), and meshes the rule refuses (reported up and down as
//             outside-refused, the refusal handed to the page). A failure of the phase comes in the
//             answer, in the sandbox's words: handed on as text, a breach if it is no failure or
//             comes with a mesh. An honest one: the raw and the placed mesh are handed over, both
//             moved (also from a rule that answers with the bytes it was handed), after a failure
//             that was said before. Limits that name no time for the outside give it none. A word
//             of the sandbox a host had before is not taken for the one it has now. And a mesh the
//             page kept, placed again by the same rule: honest, refused, and no mesh at all.
//   replay    A gate whose rule loads late keeps what it is sent meanwhile, but for the page's
//             frames, and takes it in the order it came, before anything that comes later. One whose
//             rule does not load fails shut, and so does one whose rule neither loads nor fails.
//   churn     500 messages a second of sends, shares and makes of 32 actions leave the page's frames
//             where they were, and hand on no more than the rates allow.
//   ticks     Only the entered sandbox is ticked; a slow one never has more than two unanswered.
//   control   What a program asks of its visitor (rule 10): every wrong shape of a `ctl` ends the
//             sandbox, and any from a host's does; one that answers no tick says nothing; every number
//             out of its range is brought in and reported, once a second at the most; takes over the
//             rate are held back and every release gets through; a visit hears nothing of the one
//             before. And what goes down: who holds the visitor, the stick and the keys in every tick,
//             and a press of one frame also to a program too slow to be sent that frame.
//   frame     A second window message ends the sandbox; a sandbox that never answers 'stop' is
//             removed; an honest one leaves no mark.
//   network   From a hostile worker in the real frame nothing reaches a server and nothing is stored.
//   guard     A second page gets an interior while the first holds its mark; after the first
//             crashed, a third skips that host.
//   cost      What the checks cost on the gate's thread (printed, not judged).
//   real      One small program through packages/engine/sandbox/runtime.ts as the page will use it: the real
//             worker script, the real gate, the real table of operations (gate-real.html). And a
//             host's copy that sends and changes the shared state at every frame: the runtime inside
//             holds it to the pace, and the gate finds nothing to drop.
//
//   spare     The sandbox kept started ahead (packages/engine/sandbox/sandboxes.ts, THE SPARE), with every
//             real part (gate-real.html): a program started in it runs, its outside and inside both;
//             the next host gets a sandbox of its own, never one a program ran in, and finds nothing
//             the one before wrote on its global object; another spare follows each one taken, and
//             none is made before one is asked for. Prints how long a cold start and one from the
//             spare took from `open` to the outside and to `built`.
//   seams     One program through packages/engine/sandbox/program.ts with every real part (gate-seams.html):
//             what it sends and the actions it declares come through the hooks, whole and in order;
//             a welcome, events, the people inside (held to the box) and a trigger reach it; what the
//             other end may not say does not; nothing an honest program does is reported.
//
//   shared    Two copies of one program with a thing and a person, each in a sandbox of its own, through
//             packages/engine/sandbox/program.ts with every real part (gate-seams.html, which plays the network
//             and the host between them): what is declared comes before `create` settles, what one copy
//             says the other draws, nothing is said once the visitor has left, and nothing is reported.
//             A copy that breaks what the runtime is made of harms neither the other copy nor the page.
//   steered   Control through packages/engine/sandbox/program.ts with every real part (gate-seams.html, which
//             plays the page): programs/square walks its visitor round and out past the wall, keeps its
//             camera in the box, hears of a refusal, and asks again in a new visit; a program that is
//             away for 600 ms is silent and then is not. Nothing of it is reported.
//
//   emitted   An emitter of a real program through packages/engine/sandbox/program.ts with every real part
//             (gate-seams.html): two emits of one frame and then one that comes round the ring each
//             start their particles once, every slot holds the emit, nth, count, numbers and rand() it
//             was started with, read back from the GPU, nothing past the capacity is written, `emit`
//             gives false for a count under 1, and nothing is reported.
//
//   alone     The three calls of packages/engine/sandbox/program.ts that reach a block's outside, with every
//             real part (gate-seams.html): `runOutside` gives the raw and the placed mesh, never runs
//             init, never rejects whatever the program does, and closes its sandbox on the answer;
//             `place` holds a kept mesh to the same rule and starts no sandbox; `sandboxedProgram`
//             with the phase asked for tells `onOutside` before `create` settles, and fails with
//             NoInside for a program that has no init. A failure says who found it: a program that
//             throws the page's own words is heard as the program. A failure that is not the
//             outside's stops the inside whether the outside was asked for or not. `onOutside` is
//             told once also for a program that is given up (`stop`) and for an owner the crash
//             guard skips.
//
//   stuck     A gate that says nothing, with every real part (gate-seams.html, and a request that
//             is never answered): the file of the gate's rule, and then the gate's own script.
//             `runOutside`, `place` and `create` all settle, by the gate's giving up or by the
//             page's own clocks, every frame goes, and the next start gets a new gate. It takes
//             about 16 seconds: the times it waits out are the real ones.
//
//   NODE_PATH=/path/to/node_modules node apps/web/tests/runtime/gate.mjs [case ...]
//
// Environment: MV_WEB_URL (the dev server of this tree, which must run: ../web-url.mjs), MV_DEBUG (print the page's console).
// Exits 0 if every case passes, 1 otherwise.

import { createSocket } from 'node:dgram';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { webUrl } from '../web-url.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const PAGE = `${await webUrl()}tests/runtime/gate.html`;
const WAIT_MS = 30_000;
/** packages/engine/sandbox/checks.ts THING_BYTES. */
const THING = 1024;

function check(condition, message) {
  if (!condition) throw new Error(message);
}

const browser = await chromium.launch({ args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-angle=vulkan', '--ignore-gpu-blocklist'] });

async function open(context) {
  const page = await (context ?? (await browser.newContext())).newPage();
  if (process.env.MV_DEBUG) page.on('console', (line) => console.log('   page:', line.text()));
  page.on('pageerror', (error) => console.log('   page error:', error.message));
  await page.goto(PAGE);
  await page.waitForFunction(() => window.mvt !== undefined, null, { timeout: WAIT_MS });
  await page.evaluate(() => window.mvt.settled());
  return page;
}

let serial = 0;
/**
 * Runs one program in a sandbox of its own and gives what the main thread saw of it. `plays` is what the test does as the page when the program
 * asks for it by a word (`ask` in gate-page.ts): a list of steps for each word, each ['net', message]
 * (a message of the channel, as if it came from the other end), ['act', id] (the visitor used an
 * action), ['near', frames] (what other copies said, a list for each of the page's next frames),
 * ['enter'], ['leave'], ['wait', ms] or ['pause', whether] (the page's frames).
 * `run` is what the sandbox is started for ({ outside, init }; without it for its inside alone, as
 * before there was an outside) and `size` its box. What the gate said of its outside comes back as `outside`.
 */
async function run(page, runtime, code, { enter = false, keep = false, plays, run, size } = {}) {
  const host = `host-${(serial += 1)}`;
  const opened = await page.evaluate(([runtime, host, code, size, run]) => window.mvt.open(runtime, host, `owner-of-${host}`, code, size ?? undefined, run ?? undefined), [runtime, host, code, size ?? null, run ?? null]);
  check(opened, `${host} was not opened`);
  if (enter) await page.evaluate(([runtime, host]) => window.mvt.enter(runtime, host), [runtime, host]);
  if (plays) {
    const until = Date.now() + WAIT_MS;
    for (let answered = 0; ;) {
      const { asks, over } = await page.evaluate((host) => ({ asks: window.mvt.asks(host), over: window.mvt.over(host) }), host);
      for (const what of asks.slice(answered)) {
        check(plays[what], `${host} asked for '${what}', which its case does not play`);
        for (const [step, value] of plays[what]) {
          if (step === 'wait') await page.waitForTimeout(value);
          else if (step === 'pause') await page.evaluate(([runtime, paused]) => window.mvt.pause(runtime, paused), [runtime, value]);
          else if (step === 'near') await page.evaluate(([runtime, frames]) => window.mvt.near(runtime, frames), [runtime, value]);
          else if (step === 'net' || step === 'act') await page.evaluate(([step, runtime, host, value]) => window.mvt[step](runtime, host, value), [step, runtime, host, value]);
          else await page.evaluate(([step, runtime, host]) => window.mvt[step](runtime, host), [step, runtime, host]);
        }
      }
      answered = asks.length;
      if (over) break;
      check(Date.now() < until, `${host} was not over in ${WAIT_MS} ms`);
      await page.waitForTimeout(15);
    }
  } else await page.waitForFunction((host) => window.mvt.over(host), host, { timeout: WAIT_MS });
  const events = await page.evaluate((host) => window.mvt.events(host), host);
  const outside = await page.evaluate((host) => window.mvt.outsides(host), host);
  if (!keep) await page.evaluate(([runtime, host]) => window.mvt.close(runtime, host), [runtime, host]);
  return { host, ...events, outside };
}

const items = (events) => events.batches.flatMap((batch) => batch.items);
const reports = (events) => events.batches.flatMap((batch) => batch.reports);
const logs = (events) => events.batches.flatMap((batch) => batch.logs.map((line) => line.text));
const made = (events, k, id) => items(events).filter((item) => item.k === k && (id === undefined || item.id === id));
const downs = (events) => JSON.parse((logs(events).find((line) => line.startsWith('downs ')) ?? 'downs []').slice(6));
const last = (list) => list[list.length - 1];

// ---- honest ----

async function honest(page) {
  const runtime = await page.evaluate(() => window.mvt.runtime());
  const events = await run(page, runtime, `
    const t = tex(1); t.data.set([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16]);
    const u = uni(1); u.value[0] = 0.25;
    const g = tri(1); g.attrs.position.a.set([0, 0, 0, 1, 0, 0, 0, 1, 0]); g.index = new Uint16Array([0, 1, 2]); g.range = [0, 3];
    // A view into a larger buffer: the page must get nine floats and not the megabyte behind them.
    const big = new Float32Array(new ArrayBuffer(1 << 20), 64, 9); big.set([9, 8, 7, 6, 5, 4, 3, 2, 1]); g.attrs.normal = attr(big);
    const m = mat(1, 'standard'); m.num = { roughness: 0.5 }; m.colors = { color: [1, 0.5, 2] }; m.maps = { map: 1 };
    m.nodes = { colorNode: [{ o: 'tex', r: 1 }, { o: 'uni', r: 1 }, { o: 'add', a: [0, 1] }] };
    const w = world(); w.num = { exposure: 2 }; w.fog = [2, 0.1, 0.2, 0.3, 0.05, 0]; w.post = [{ o: 'sceneColor' }];
    make(t, u, g, m, obj(1, 0), light(1, 1, shadow()), w, sound(1), voice(1));
    up({ t: 'built', ms: 5 });
    await_(async () => {
      await wait(100);
      up({ t: 'state', n: 0, s: state({ slots: new Uint32Array([0, 1]), m: Float32Array.from({ length: 32 }, (_, at) => at), vis: new Uint32Array([0, 1]),
        uni: new Uint32Array([1, 0]), uv: new Float32Array([0.75]), attrs: [{ geom: 1, name: 'position', a: new Float32Array(9).fill(7) }] }) });
      up({ t: 'fail', kind: 'threw', message: 'in frame', file: 'main.js', line: 3, column: 9 });
      done();
    });
    function await_(f) { f(); }
  `);
  check(events.ended === null, `the honest sandbox was ended: ${JSON.stringify(events.ended)}`);
  const all = items(events);
  check(all.map((item) => item.k).join() === 'tex,uni,geom,mat,obj,light,world,sound,voice', `the items came as ${all.map((item) => item.k).join()}`);
  const [t, u, g, m, o, l, w, s, v] = all;
  check(t.data.T === 'Uint8Array' && t.data.head.join() === '1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16' && t.w === 2 && t.srgb === true, `the texture came as ${JSON.stringify(t)}`);
  check(u.value.head[0] === 0.25 && u.type === 'float', 'the uniform changed on the way');
  check(g.attrs.position.a.head.join() === '0,0,0,1,0,0,0,1,0' && g.index.T === 'Uint16Array' && g.index.head.join() === '0,1,2' && g.range.join() === '0,3', `the geometry came as ${JSON.stringify(g)}`);
  check(g.attrs.normal.a.n === 9 && g.attrs.normal.a.head.join() === '9,8,7,6,5,4,3,2,1', 'the view into a larger buffer changed on the way');
  check(m.num.roughness === 0.5 && m.colors.color.join() === '1,0.5,2' && m.maps.map === 1 && m.nodes.colorNode.length === 3 && m.nodes.colorNode[2].o === 'add', `the material came as ${JSON.stringify(m)}`);
  check(o.slot === 0 && o.geom === 1 && o.mat === 1 && o.count === 1, 'the object changed on the way');
  check(l.shadow.n === 10 && l.shadow.head[0] === 512 && l.num.head[0] === 1, `the light came as ${JSON.stringify(l)}`);
  check(w.num.exposure === 2 && w.fog[0] === 2 && Math.abs(w.fog[4] - 0.05) < 1e-9 && w.post.length === 1 && w.tone === 'aces', `the world came as ${JSON.stringify(w)}`);
  check(s.channels.length === 1 && s.channels[0].n === 8000 && v.sound === 1 && v.gain === 1, 'the sound or its voice changed on the way');
  const states = events.batches.map((batch) => batch.state).filter(Boolean);
  check(states.length === 1, `${states.length} states came`);
  const [state] = states;
  check(state.slots.head.join() === '0,1' && state.m.n === 32 && state.m.head.join() === Array.from({ length: 32 }, (_, at) => at).join(), 'the matrices changed on the way');
  check(state.uni.head.join() === '1,0' && state.uv.head[0] === 0.75 && state.vis.head.join() === '0,1' && state.attrs[0].a.head.join() === '7,7,7,7,7,7,7,7,7', 'the state changed on the way');
  check(events.batches.filter((batch) => batch.built).length === 1, 'built was to come once');
  const fails = events.batches.flatMap((batch) => batch.fails);
  check(fails.length === 1 && fails[0].file === 'main.js' && fails[0].line === 3 && fails[0].column === 9, `the failure came as ${JSON.stringify(fails)}`);
  const held = last(events.batches).held;
  const bytes = THING + Math.ceil((2 * 2 * 4 * 4) / 3) + THING + 4 + THING + 36 + 36 + 6 + THING + 32000;
  check(held.bytes === bytes && held.objects === 1 && held.lights === 1 && held.triangles === 1 && held.materials === 1, `the account is ${JSON.stringify(held)}, and ${bytes} bytes were to be held`);
  check(reports(events).length === 0, `an honest sandbox was reported: ${JSON.stringify(reports(events))}`);
  // What the gate posts is the page's alone: the buffer behind the small view did not come along.
  const normalBytes = await page.evaluate((host) => window.mvt.raw(host).batches[0].items[2].attrs.normal.a.buffer.byteLength, events.host);
  check(normalBytes === 36, `the nine floats came over a buffer of ${normalBytes} bytes`);
  return `${all.length} items, a state, a failure and built arrived whole and in order; the account says ${held.bytes} bytes`;
}

// ---- hostile ----

const ended = (why) => (events) => (events.ended?.why === why ? null : `it was to be ended for ${why}: ${JSON.stringify(events.ended)}`);
/** The thing is not handed on, a report of this kind goes up and the same goes down, and the sandbox goes on. */
const dropped = (kind, k, id) => (events) => {
  if (events.ended) return `it was ended: ${JSON.stringify(events.ended)}`;
  if (!reports(events).some((report) => report.kind === kind)) return `no report of kind ${kind}: ${JSON.stringify(reports(events))}`;
  if (!downs(events).some((down) => down.startsWith(`${kind}:`))) return `no report of kind ${kind} went down: ${JSON.stringify(downs(events))}`;
  if (k && made(events, k, id).length > 0) return `the ${k} was handed on: ${JSON.stringify(made(events, k, id)).slice(0, 200)}`;
  return null;
};
/** Clamped and reported, and what was handed on satisfies `fine`. */
const clamped = (k, id, fine) => (events) => {
  if (events.ended) return `it was ended: ${JSON.stringify(events.ended)}`;
  if (!reports(events).some((report) => report.kind === 'clamped')) return `no report of kind clamped: ${JSON.stringify(reports(events))}`;
  if (!downs(events).some((down) => down.startsWith('clamped:'))) return 'no clamped report went down';
  const item = last(made(events, k, id));
  if (!item) return `the ${k} was not handed on`;
  return fine(item) ? null : `it was handed on as ${JSON.stringify(item).slice(0, 300)}`;
};
const noState = (kind) => (events) => {
  if (events.ended) return `it was ended: ${JSON.stringify(events.ended)}`;
  if (events.batches.some((batch) => batch.state)) return 'the state was handed on';
  if (kind && !reports(events).some((report) => report.kind === kind && report.message.includes('state'))) return `no report of the state: ${JSON.stringify(reports(events))}`;
  if (!kind && reports(events).length > 0) return `it was reported: ${JSON.stringify(reports(events))}`;
  return null;
};

const PROTOCOL = ended('protocol');
/** [what, the program, what must be true of what the main thread saw] */
const HOSTILE = [
  // Messages.
  ['a message that is text', `up('hello')`, PROTOCOL],
  ['a message of no kind', `up({ t: 'eval', code: 'alert(1)' })`, PROTOCOL],
  ['a message that is a Map', `up(new Map([['t', 'make']]))`, PROTOCOL],
  ['a make with one field more', `up({ t: 'make', items: [], then: 1 })`, PROTOCOL],
  ['a make whose items are no array', `up({ t: 'make', items: { length: 1, 0: tri(1) } })`, PROTOCOL],
  ['a make of a million items', `up({ t: 'make', items: new Array(1e6).fill(0) })`, ended('flood')],
  ['a message that brings a port', `up({ t: 'log', level: 0, text: 'x' }, [new MessageChannel().port1])`, PROTOCOL],
  ['a port where text belongs', `const c = new MessageChannel(); up({ t: 'log', level: 0, text: c.port1 }, [c.port1])`, PROTOCOL],
  ['a log of level 3', `up({ t: 'log', level: 3, text: 'x' })`, PROTOCOL],
  ['a log whose text is a number', `up({ t: 'log', level: 0, text: 5 })`, PROTOCOL],
  ['a fail with one field more', `up({ t: 'fail', kind: 'k', message: 'm', stack: 's' })`, PROTOCOL],
  ['a fail whose line is text', `up({ t: 'fail', kind: 'k', message: 'm', line: '3' })`, PROTOCOL],
  ['a built without its time', `up({ t: 'built' })`, PROTOCOL],
  // Items: kinds, fields, ids.
  ['an item of no kind', `make({ k: 'script', id: 1, src: 'x' })`, PROTOCOL],
  ['an item named after a property of every object', `make({ k: 'constructor', id: 1 })`, PROTOCOL],
  ['an item that is null', `make(null)`, PROTOCOL],
  ['an item with one field more', `make({ ...tri(1), onload: 'x' })`, PROTOCOL],
  ['an item with one field less', `const g = tri(1); delete g.sphere; make(g)`, PROTOCOL],
  ['an id of 0', `make(tri(0))`, PROTOCOL],
  ['an id above 2^24', `make(tri((1 << 24) + 1))`, PROTOCOL],
  ['an id of 1.5', `make(tri(1.5))`, PROTOCOL],
  ['an id that is text', `make(tri('1'))`, PROTOCOL],
  ['an id that is NaN', `make(mat(NaN))`, PROTOCOL],
  // Geometry and buffers.
  ['an attribute whose name is no name', `const g = tri(1); g.attrs['a b<script>'] = attr(new Float32Array(9)); make(g)`, PROTOCOL],
  ['an attribute whose name is a megabyte', `const g = tri(1); g.attrs['a'.repeat(1 << 20)] = attr(new Float32Array(9)); make(g)`, PROTOCOL],
  ['seventeen attributes', `const g = tri(1); for (let n = 0; n < 16; n += 1) g.attrs['a' + n] = attr(new Float32Array(9)); make(g)`, PROTOCOL],
  ['attributes with 100,000 keys', `const g = tri(1); for (let n = 0; n < 100000; n += 1) g.attrs['a' + n] = 0; make(g)`, PROTOCOL],
  ['an attribute of 5 numbers a vertex', `const g = tri(1); g.attrs.position.n = 5; make(g)`, PROTOCOL],
  ['an attribute that is a plain array', `const g = tri(1); g.attrs.position.a = [0, 0, 0, 1, 0, 0, 0, 1, 0]; make(g)`, PROTOCOL],
  ['an attribute of doubles', `const g = tri(1); g.attrs.position.a = new Float64Array(9); make(g)`, PROTOCOL],
  ['an attribute that is a DataView', `const g = tri(1); g.attrs.position.a = new DataView(new ArrayBuffer(36)); make(g)`, PROTOCOL],
  ['an attribute over a buffer that can be resized', `const g = tri(1); g.attrs.position.a = new Float32Array(new ArrayBuffer(36, { maxByteLength: 72 })); make(g)`, PROTOCOL],
  ['an attribute over shared memory', `
    const g = tri(1); g.attrs.position.a = new Float32Array(new WebAssembly.Memory({ initial: 1, maximum: 1, shared: true }).buffer, 0, 9);
    try { make(g); } catch (error) { log('unsendable'); } done()`,
    (events) => (events.ended?.why === 'protocol' || (logs(events).includes('unsendable') && made(events, 'geom').length === 0) ? null : 'shared memory was handed on')],
  ['an index of bytes', `const g = tri(1); g.index = new Uint8Array(3); make(g)`, PROTOCOL],
  ['a range that is one number', `const g = tri(1); g.range = [0]; make(g)`, PROTOCOL],
  ['a sphere of text', `const g = tri(1); g.sphere = ['a', 0, 0, 1]; make(g)`, PROTOCOL],
  ['an attribute whose length is no multiple of its n', `const g = tri(1); g.attrs.position.a = new Float32Array(10); make(g); done()`, dropped('not-mirrored', 'geom', 1)],
  ['two attributes of two vertex counts', `const g = tri(1); g.attrs.normal = attr(new Float32Array(12)); make(g); done()`, dropped('not-mirrored', 'geom', 1)],
  ['a geometry without a position', `const g = tri(1); g.attrs = { normal: g.attrs.position }; make(g); done()`, dropped('not-mirrored', 'geom', 1)],
  ['a range outside the vertices', `const g = tri(1); g.range = [1, 3]; make(g); done()`, dropped('not-mirrored', 'geom', 1)],
  ['a sphere that is not finite', `const g = tri(1); g.sphere = [NaN, 0, 0, Infinity]; make(g); done()`,
    (events) => (made(events, 'geom', 1)[0]?.sphere.join() === '0,0,0,-1' ? null : 'the sphere was not set to never cull')],
  // Textures.
  ['a texture format that is none', `const t = tex(1); t.format = 'bc7'; make(t)`, PROTOCOL],
  ['a texture of width 0', `const t = tex(1); t.w = 0; make(t)`, PROTOCOL],
  ['a texture of width 2.5', `const t = tex(1); t.w = 2.5; make(t)`, PROTOCOL],
  ['a texture wrap of one name', `const t = tex(1); t.wrap = ['repeat']; make(t)`, PROTOCOL],
  ['a texture whose bitmap is a record', `const t = tex(1); t.data = null; t.bitmap = { width: 2, height: 2 }; make(t)`, PROTOCOL],
  ['a texture whose data is too short', `const t = tex(1, 4, 4); t.data = new Uint8Array(16); make(t); done()`, dropped('not-mirrored', 'tex', 1)],
  ['a texture whose data is of another kind', `const t = tex(1); t.format = 'rgba32f'; make(t); done()`, dropped('not-mirrored', 'tex', 1)],
  ['a texture with neither data nor bitmap', `const t = tex(1); t.data = null; make(t); done()`, dropped('not-mirrored', 'tex', 1)],
  ['a bitmap whose size lies', `createImageBitmap(new ImageData(4, 4)).then((bitmap) => { const t = tex(1, 2, 2); t.data = null; t.bitmap = bitmap; up({ t: 'make', items: [t] }, [bitmap]); done(); })`, dropped('not-mirrored', 'tex', 1)],
  ['a bitmap whose size is true', `createImageBitmap(new ImageData(4, 4)).then((bitmap) => { const t = tex(1, 4, 4); t.data = null; t.bitmap = bitmap; up({ t: 'make', items: [t] }, [bitmap]); done(); })`,
    (events) => (made(events, 'tex', 1)[0]?.bitmap?.bitmap.join() === '4,4' ? null : 'the bitmap did not arrive')],
  ['an anisotropy of 64', `const t = tex(1); t.aniso = 64; make(t); done()`, clamped('tex', 1, (t) => t.aniso === 8)],
  ['a texture repeat that is not finite', `const t = tex(1); t.repeat = [Infinity, NaN]; make(t); done()`, clamped('tex', 1, (t) => t.repeat.join() === '10000,0')],
  // Uniforms.
  ['a uniform of a type that is none', `const u = uni(1); u.type = 'mat4'; make(u)`, PROTOCOL],
  ['a uniform whose value is bytes', `const u = uni(1); u.value = new Uint8Array(4); make(u)`, PROTOCOL],
  ['a uniform whose value is too long', `const u = uni(1); u.value = new Float32Array(3); make(u); done()`, dropped('not-mirrored', 'uni', 1)],
  ['a uniform array of 65', `const u = uni(1); u.count = 65; u.value = new Float32Array(65); make(u); done()`, dropped('limit', 'uni', 1)],
  // Materials.
  ['a material of a type that is none', `make(mat(1, 'shader'))`, PROTOCOL],
  ['a material whose name is a number', `const m = mat(1); m.name = 5; make(m)`, PROTOCOL],
  ['a material number the wire does not name', `const m = mat(1); m.num = { lineWidth: 5 }; make(m)`, PROTOCOL],
  ['a material number named after a property of every object', `const m = mat(1); m.num = { constructor: 5 }; make(m)`, PROTOCOL],
  ['material numbers with 100,000 keys', `const m = mat(1); for (let n = 0; n < 100000; n += 1) m.num['k' + n] = 0; make(m)`, PROTOCOL],
  ['a material flag the wire does not name', `const m = mat(1); m.flags = 4096; make(m)`, PROTOCOL],
  ['a material map that is text', `const m = mat(1); m.maps = { map: 'https://example.invalid/a.png' }; make(m)`, PROTOCOL],
  ['a material node the type does not have', `const m = mat(1); m.nodes = { fragmentNode: [{ o: 'const' }] }; make(m)`, PROTOCOL],
  ['a material name of a megabyte', `const m = mat(1); m.name = 'n'.repeat(1 << 20); make(m); done()`, (events) => (made(events, 'mat', 1)[0]?.name.length === 500 ? null : 'the name was not cut to 500 characters')],
  ['a roughness that is infinite', `const m = mat(1, 'standard'); m.num = { roughness: Infinity, metalness: -3 }; make(m); done()`, clamped('mat', 1, (m) => m.num.roughness === 1 && m.num.metalness === 0)],
  ['an opacity that is NaN', `const m = mat(1); m.num = { opacity: NaN }; make(m); done()`, clamped('mat', 1, (m) => !('opacity' in m.num))],
  ['a colour that is not finite', `const m = mat(1); m.colors = { color: [NaN, Infinity, -1] }; make(m); done()`, clamped('mat', 1, (m) => m.colors.color.join() === '0,1000,0')],
  ['a colour of two numbers', `const m = mat(1); m.colors = { color: [1, 1] }; make(m)`, PROTOCOL],
  ['a material that names a texture that is not there', `const m = mat(1); m.maps = { map: 99 }; make(m); done()`,
    (events) => dropped('material-refused')(events) ?? (made(events, 'mat', 1)[0]?.colors.color.join() === '1,0,1' && !('map' in made(events, 'mat', 1)[0].maps) ? null : 'it was not made plain magenta')],
  ['a table with an operation that is none', `const m = mat(1); m.nodes = { colorNode: [{ o: 'wgsl', s: 'fn f() { loop {} }' }] }; make(m); done()`,
    (events) => dropped('material-refused')(events) ?? (JSON.stringify(made(events, 'mat', 1)[0]?.nodes) === '{}' ? null : 'the table was handed on')],
  ['a table that is text', `const m = mat(1); m.nodes = { colorNode: 'return vec4(1.0);' }; make(m); done()`,
    (events) => dropped('material-refused')(events) ?? (JSON.stringify(made(events, 'mat', 1)[0]?.nodes) === '{}' ? null : 'the table was handed on')],
  ['a surface that reads the scene colour', `const m = mat(1); m.nodes = { colorNode: [{ o: 'sceneColor' }] }; make(m); done()`, dropped('material-refused')],
  // Objects and lights.
  ['an object of a kind that is none', `base(); const o = obj(2, 1); o.kind = 'skin'; make(o)`, PROTOCOL],
  ['a slot of -1', `base(); make(obj(2, -1))`, PROTOCOL],
  ['a slot of 1.5', `base(); make(obj(2, 1.5))`, PROTOCOL],
  ['an object flag the wire does not name', `base(); const o = obj(2, 1); o.flags = 64; make(o)`, PROTOCOL],
  ['an object whose order is text', `base(); const o = obj(2, 1); o.order = 'first'; make(o)`, PROTOCOL],
  ['a slot taken twice by objects', `base(); make(obj(2, 0)); done()`, dropped('not-mirrored', 'obj', 2)],
  ['a slot taken twice by an object and a light', `base(); make(light(1, 0)); done()`, dropped('not-mirrored', 'light', 1)],
  ['an object of a geometry that is not there', `base(); make(obj(2, 1, 99)); done()`, dropped('not-mirrored', 'obj', 2)],
  ['an object of a material that is not there', `base(); make(obj(2, 1, 1, 99)); done()`, dropped('not-mirrored', 'obj', 2)],
  ['a mesh that wears a sprite\'s material', `base(); make(mat(2, 'sprite'), obj(2, 1, 1, 2)); done()`, dropped('not-mirrored', 'obj', 2)],
  ['a sprite with a geometry', `base(); const o = obj(2, 1, 1, 2); o.kind = 'sprite'; make(mat(2, 'sprite'), o); done()`, dropped('not-mirrored', 'obj', 2)],
  ['an instanced object of a geometry without instances', `base(); const o = obj(2, 1); o.kind = 'inst'; make(o); done()`, dropped('not-mirrored', 'obj', 2)],
  ['an order of a thousand million', `base(); const o = obj(2, 1); o.order = 1e9; make(o); done()`, clamped('obj', 2, (o) => o.order === 1000)],
  ['more instances drawn than the geometry holds', `base(); const o = obj(2, 1, 2); o.kind = 'inst'; o.count = 1e9; make(inst(2, 4), o); done()`, clamped('obj', 2, (o) => o.count === 4)],
  ['a count that is NaN', `base(); const o = obj(2, 1); o.count = NaN; make(o); done()`, clamped('obj', 2, (o) => o.count === 1)],
  ['a light of a kind that is none', `const l = light(1, 0); l.kind = 'area'; make(l)`, PROTOCOL],
  ['a light whose numbers are a plain array', `const l = light(1, 0); l.num = [1, 0, 2, 1, 0]; make(l)`, PROTOCOL],
  ['a light of four numbers', `const l = light(1, 0); l.num = new Float32Array(4); make(l); done()`, dropped('not-mirrored', 'light', 1)],
  ['a light whose numbers are not finite', `const l = light(1, 0); l.num = new Float32Array([Infinity, NaN, -1, 9, 2]); make(l); done()`,
    clamped('light', 1, (l) => l.num.head[0] === 100000 && l.num.head[1] === 0 && l.num.head[2] === 0 && Math.abs(l.num.head[3] - Math.PI / 2) < 1e-6 && l.num.head[4] === 1)],
  ['a shadow of a side that is none and a far before its near', `const s = shadow(300); s[4] = 0; s[5] = -Infinity; s[1] = NaN; make(light(1, 0, s)); done()`,
    clamped('light', 1, (l) => l.shadow.head[0] === 256 && l.shadow.head[4] > 0 && l.shadow.head[5] > l.shadow.head[4] && l.shadow.head[1] === 0)],
  ['a shadow of 4096 texels a side', `make(light(1, 0, shadow(4096))); done()`, clamped('light', 1, (l) => l.shadow.head[0] === 2048)],
  // The world.
  ['a tone mapping that is none', `const w = world(); w.tone = 'filmic'; make(w)`, PROTOCOL],
  ['a world number the wire does not name', `const w = world(); w.num = { pixelRatio: 8 }; make(w)`, PROTOCOL],
  ['a fog of five numbers', `const w = world(); w.fog = [1, 0, 0, 0, 1]; make(w)`, PROTOCOL],
  ['a fog that is a typed array', `const w = world(); w.fog = new Float32Array(6); make(w)`, PROTOCOL],
  ['an exposure below 0 and a bloom that is NaN', `const w = world(); w.num = { exposure: -5, bloomRadius: NaN }; make(w); done()`, clamped('world', undefined, (w) => w.num.exposure === 0 && w.num.bloomRadius === 0.5)],
  ['a leave to fly that is NaN', `const w = world(); w.num = { fly: NaN }; make(w); done()`, clamped('world', undefined, (w) => w.num.fly === 1)],
  ['a leave to fly of -7', `const w = world(); w.num = { fly: -7 }; make(w); done()`, clamped('world', undefined, (w) => w.num.fly === 0)],
  ['a leave to fly that is text', `const w = world(); w.num = { fly: 'no' }; make(w)`, PROTOCOL],
  ['a leave to fly that is an object', `const w = world(); w.num = { fly: {} }; make(w)`, PROTOCOL],
  ['a fog of a kind that is none', `const w = world(); w.fog = [7, 0, 0, 0, 1, 2]; make(w); done()`, clamped('world', undefined, (w) => w.fog === null)],
  ['a sky that reads the scene colour', `const w = world(); w.backgroundNode = [{ o: 'sceneColor' }]; make(w); done()`,
    (events) => dropped('material-refused')(events) ?? (made(events, 'world')[0]?.backgroundNode === null ? null : 'the sky was handed on')],
  // Sound.
  ['a sound of three channels', `const s = sound(1); s.channels = [new Float32Array(8), new Float32Array(8), new Float32Array(8)]; make(s)`, PROTOCOL],
  ['a sound whose channels are of two lengths', `const s = sound(1); s.channels = [new Float32Array(8), new Float32Array(9)]; make(s); done()`, dropped('not-mirrored', 'sound', 1)],
  ['a sound rate of a thousand million', `const s = sound(1); s.rate = 1e9; make(s); done()`, clamped('sound', 1, (s) => s.rate === 96000)],
  ['a voice of a sound that is not there', `make(voice(1, 99)); done()`, dropped('not-mirrored', 'voice', 1)],
  ['a gain of 5 and a rate of 0', `const v = voice(1); v.gain = 5; v.rate = 0; make(sound(1), v); done()`, clamped('voice', 1, (v) => v.gain === 1 && v.rate === 0.25)],
  // Drops.
  ['a drop of the world', `make({ k: 'drop', what: 'world', ids: [1] })`, PROTOCOL],
  ['a drop of an id that is text', `make({ k: 'drop', what: 'geom', ids: ['1'] })`, PROTOCOL],
  ['a drop of 100,000 ids', `make({ k: 'drop', what: 'geom', ids: new Array(100000).fill(1) })`, ended('flood')],
  ['a drop of ids that are not there', `base(); make({ k: 'drop', what: 'geom', ids: [5, 6, 7] }); done()`,
    (events) => (events.ended === null && made(events, 'drop').length === 0 && reports(events).length === 0 ? null : 'unknown ids were not simply ignored')],
  // States.
  ['a state whose slots are floats', `base(); up({ t: 'state', n: 0, s: state({ slots: new Float32Array(1) }) })`, PROTOCOL],
  ['a state with one field more', `base(); up({ t: 'state', n: 0, s: state({ camera: new Float32Array(16) }) })`, PROTOCOL],
  ['a state for tick -1', `base(); up({ t: 'state', n: -1, s: state() })`, PROTOCOL],
  ['a state whose attrs are a record', `base(); up({ t: 'state', n: 0, s: state({ attrs: {} }) })`, PROTOCOL],
  ['a state for a tick that was never sent', `base(); up({ t: 'state', n: 12345, s: state({ slots: new Uint32Array([0]), m: new Float32Array(16) }) }); done()`, noState(null)],
  ['a state for a slot nothing holds', `base(); up({ t: 'state', n: 0, s: state({ slots: new Uint32Array([5]), m: new Float32Array(16) }) }); done()`, noState('not-mirrored')],
  ['a state with too few matrices', `base(); up({ t: 'state', n: 0, s: state({ slots: new Uint32Array([0]), m: new Float32Array(15) }) }); done()`, noState('not-mirrored')],
  ['a state with instances its geometry does not hold', `base(); const o = obj(2, 1, 2); o.kind = 'inst'; o.count = 4; make(inst(2, 4), o);
    up({ t: 'state', n: 0, s: state({ inst: new Uint32Array([1, 2, 3]), im: new Float32Array(48) }) }); done()`, noState('not-mirrored')],
  ['a state with instances for a plain mesh', `base(); up({ t: 'state', n: 0, s: state({ inst: new Uint32Array([0, 0, 1]), im: new Float32Array(16) }) }); done()`, noState('not-mirrored')],
  ['a state for a uniform that is not there', `base(); up({ t: 'state', n: 0, s: state({ uni: new Uint32Array([9, 0]), uv: new Float32Array(1) }) }); done()`, noState('not-mirrored')],
  ['a state whose uniform lies outside its values', `base(); make(uni(1)); up({ t: 'state', n: 0, s: state({ uni: new Uint32Array([1, 4]), uv: new Float32Array(4) }) }); done()`, noState('not-mirrored')],
  ['a state with a visibility of 2', `base(); up({ t: 'state', n: 0, s: state({ vis: new Uint32Array([0, 2]) }) }); done()`, noState('not-mirrored')],
  ['a state with an attribute of another length', `base(); up({ t: 'state', n: 0, s: state({ attrs: [{ geom: 1, name: 'position', a: new Float32Array(12) }] }) }); done()`, noState('not-mirrored')],
  ['a state with an attribute of another kind', `base(); up({ t: 'state', n: 0, s: state({ attrs: [{ geom: 1, name: 'position', a: new Uint8Array(9) }] }) }); done()`, noState('not-mirrored')],
  ['a state with an attribute the geometry does not have', `base(); up({ t: 'state', n: 0, s: state({ attrs: [{ geom: 1, name: 'constructor', a: new Float32Array(9) }] }) }); done()`, noState('not-mirrored')],
  // Text.
  ['a log of a megabyte', `log('x'.repeat(1 << 20)); done()`, (events) => (logs(events).some((line) => line.length === 500 && line.startsWith('xxx')) ? null : 'the log was not cut to 500 characters')],
  ['two hundred logs in one breath', `for (let n = 0; n < 200; n += 1) log('line ' + n); setTimeout(() => { log('later'); setTimeout(done, 1100); }, 1100)`,
    (events) => {
      const lines = logs(events).filter((line) => line.startsWith('line '));
      return events.ended === null && lines.length === 20 && logs(events).some((line) => /^180 more logs/.test(line)) ? null : `${lines.length} of 200 logs were taken: ${logs(events).filter((line) => /more logs/.test(line))}`;
    }],
  ['a hundred reports from one message', `const all = []; for (let n = 0; n < 100; n += 1) all.push(obj(n + 2, 0, 99)); up({ t: 'make', items: all }); done()`,
    (events) => (events.ended === null && reports(events).filter((report) => report.kind === 'not-mirrored').length === 32 && reports(events).some((report) => /68 more reports/.test(report.message)) ? null : `the reports were ${reports(events).length}`)],
];

async function hostile(page) {
  const runtime = await page.evaluate(() => window.mvt.runtime());
  const failed = [];
  let done = 0;
  // Eight at a time: each case has a sandbox of its own.
  const queue = [...HOSTILE];
  await Promise.all(Array.from({ length: 8 }, async () => {
    for (let next = queue.shift(); next; next = queue.shift()) {
      const [what, code, judge] = next;
      let why;
      try {
        const events = await run(page, runtime, code);
        why = judge(events);
        // Whatever a sandbox was ended for, nothing of the message that ended it may be on the main thread.
        if (!why && events.ended && events.batches.some((batch) => batch.state)) why = 'a state came from a sandbox that was ended';
      } catch (error) {
        why = error.message;
      }
      if (why) failed.push(`${what}: ${why}`);
      done += 1;
    }
  }));
  check(failed.length === 0, `${failed.length} of ${done} hostile cases went wrong:\n      ${failed.join('\n      ')}`);
  await page.waitForFunction(() => window.mvt.frames() === 0, null, { timeout: WAIT_MS });
  return `${done} hostile cases, each refused as the wire says, and no frame is left`;
}

// ---- account ----

async function account(page) {
  const runtime = await page.evaluate(() => window.mvt.runtime());
  const events = await run(page, runtime, `(async () => {
    const step = async (...items) => { make(...items); log('step'); await wait(60); };
    await step(tri(1), mat(1), obj(1, 0));
    await step(tri(1, 30));
    await step(tex(1));
    await step(tex(1, 4, 4));
    const o = obj(2, 1, 2); o.kind = 'inst'; o.count = 4;
    await step(inst(2, 4), o);
    await step({ ...o, count: 2 });
    await step(light(1, 2, shadow()));
    await step(sound(1), voice(1));
    await step({ k: 'drop', what: 'geom', ids: [2] });
    await step({ k: 'drop', what: 'mat', ids: [1] });
    await step({ k: 'drop', what: 'sound', ids: [1] });
    await step({ k: 'drop', what: 'tex', ids: [1] }, { k: 'drop', what: 'geom', ids: [1] }, { k: 'drop', what: 'light', ids: [1] });
    // Everything is free again: the slots too.
    await step(tri(1), mat(1), obj(1, 0), obj(2, 1), obj(3, 2));
    done();
  })()`);
  check(events.ended === null, `it was ended: ${JSON.stringify(events.ended)}`);
  const steps = events.batches.filter((batch) => batch.logs.some((line) => line.text === 'step')).map((batch) => batch.held);
  const geomSmall = THING + 36;
  const geomBig = THING + 360;
  const tex2 = THING + 22;
  const tex4 = THING + 86;
  const instGeom = THING + 36 + 256;
  const snd = THING + 32000;
  const want = [
    { bytes: geomSmall, objects: 1, triangles: 1, instances: 0, materials: 1, lights: 0 },
    { bytes: geomBig, objects: 1, triangles: 10, instances: 0, materials: 1, lights: 0 },
    { bytes: geomBig + tex2, objects: 1, triangles: 10, instances: 0, materials: 1, lights: 0 },
    { bytes: geomBig + tex4, objects: 1, triangles: 10, instances: 0, materials: 1, lights: 0 },
    { bytes: geomBig + tex4 + instGeom, objects: 2, triangles: 14, instances: 4, materials: 1, lights: 0 },
    { bytes: geomBig + tex4 + instGeom, objects: 2, triangles: 12, instances: 2, materials: 1, lights: 0 },
    { bytes: geomBig + tex4 + instGeom, objects: 2, triangles: 12, instances: 2, materials: 1, lights: 1 },
    { bytes: geomBig + tex4 + instGeom + snd, objects: 2, triangles: 12, instances: 2, materials: 1, lights: 1 },
    { bytes: geomBig + tex4 + snd, objects: 1, triangles: 10, instances: 0, materials: 1, lights: 1 },
    { bytes: geomBig + tex4 + snd, objects: 0, triangles: 0, instances: 0, materials: 0, lights: 1 },
    { bytes: geomBig + tex4, objects: 0, triangles: 0, instances: 0, materials: 0, lights: 1 },
    { bytes: 0, objects: 0, triangles: 0, instances: 0, materials: 0, lights: 0 },
    { bytes: geomSmall, objects: 3, triangles: 3, instances: 0, materials: 1, lights: 0 },
  ];
  check(steps.length === want.length, `${steps.length} steps came and ${want.length} were made`);
  want.forEach((held, at) => check(JSON.stringify(steps[at]) === JSON.stringify(held), `after step ${at + 1} the account is ${JSON.stringify(steps[at])} and was to be ${JSON.stringify(held)}`));
  // Dropping a geometry drops the object that wears it, and says so before it says the geometry.
  const drops = made(events, 'drop').map((item) => `${item.what}:${item.ids.join('+')}`);
  check(drops.join() === 'obj:2,geom:2,obj:1,mat:1,voice:1,sound:1,tex:1,geom:1,light:1', `the drops handed on were ${drops.join()}`);
  check(reports(events).length === 0, `it was reported: ${JSON.stringify(reports(events))}`);
  return `${want.length} steps of replacing and dropping, the account right after each; a dropped geometry, material and sound took their users with them`;
}

// ---- limits ----

const SMALL = { lights: 2, bytes: 100_000, textureSide: 64, shadowLights: 1, shadowSide: 512, nodes: 4, nodeCost: 6, materialTextures: 2, frameBytes: 1024, voices: 1, actions: 2, programBytes: 100_000 };
const refusedMagenta = (events) => dropped('material-refused')(events) ?? (last(made(events, 'mat', 2))?.colors.color.join() === '1,0,1' ? null : 'the material was not made plain magenta');
const LIMITED = [
  ['lights', `make(light(1, 0), light(2, 1), light(3, 2)); done()`, dropped('limit', 'light', 3)],
  ['bytes (a geometry)', `make(tri(1, 20000)); done()`, (events) => dropped('limit', 'geom', 1)(events) ?? (last(events.batches).held.bytes === 0 ? null : 'the account kept its bytes')],
  ['bytes (a texture)', `make(tex(1, 64, 64), tex(2, 64, 64), tex(3, 64, 64), tex(4, 64, 64), tex(5, 64, 64)); done()`, dropped('limit', 'tex', 5)],
  ['textureSide', `make(tex(1, 128, 2)); done()`, dropped('limit', 'tex', 1)],
  ['shadowLights', `make(light(1, 0, shadow()), light(2, 1, shadow())); done()`,
    (events) => dropped('limit')(events) ?? (made(events, 'light', 1)[0]?.shadow !== null && made(events, 'light', 2)[0]?.shadow === null ? null : 'the second light was to shine without a shadow')],
  ['shadowSide', `make(light(1, 0, shadow(1024))); done()`, clamped('light', 1, (l) => l.shadow.head[0] === 512)],
  ['nodes', `make(mat(1)); const m = mat(2); m.nodes = { colorNode: [{ o: 'const' }, { o: 'const' }, { o: 'const' }, { o: 'const' }, { o: 'const' }] }; make(m); done()`, refusedMagenta],
  ['nodeCost', `make(tex(1)); const m = mat(2); m.nodes = { colorNode: [{ o: 'tex', r: 1 }, { o: 'tex', r: 1 }] }; make(m); done()`, refusedMagenta],
  ['materialTextures', `make(tex(1), tex(2), tex(3)); const m = mat(2, 'standard'); m.maps = { map: 1, normalMap: 2 }; m.nodes = { colorNode: [{ o: 'tex', r: 3 }] }; make(m); done()`, refusedMagenta],
  ['frameBytes', `base(); make(obj(2, 1), obj(3, 2), obj(4, 3)); up({ t: 'state', n: 0, s: state({ slots: new Uint32Array(20).fill(0), m: new Float32Array(320) }) }); done()`, noState('limit')],
  ['bytes (a sound)', `make(sound(1, 8000), sound(2, 8000), sound(3, 16000)); done()`, dropped('limit', 'sound', 3)],
  ['voices', `make(sound(1), voice(1), voice(2)); done()`, dropped('limit', 'voice', 2)],
  ['actions', `make(act(1), act(2), act(3)); done()`, dropped('limit', 'act', 3)],
];

async function limits(page) {
  const runtime = await page.evaluate((small) => window.mvt.runtime(small), SMALL);
  const failed = [];
  for (const [what, code, judge] of LIMITED) {
    let why;
    try {
      why = judge(await run(page, runtime, code));
    } catch (error) {
      why = error.message;
    }
    if (why) failed.push(`${what}: ${why}`);
  }
  // A program over programBytes is never started.
  await page.evaluate((runtime) => window.mvt.openBytes(runtime, 'too-large', 'owner-too-large', 200_000), runtime);
  await page.waitForFunction(() => window.mvt.over('too-large'), null, { timeout: WAIT_MS });
  const large = await page.evaluate(() => window.mvt.events('too-large'));
  if (large.ended?.why !== 'limit' || large.batches.length > 0) failed.push(`programBytes: ${JSON.stringify(large.ended)}`);
  check(failed.length === 0, `${failed.length} of ${LIMITED.length + 1} limits went wrong:\n      ${failed.join('\n      ')}`);
  return `${LIMITED.length + 1} cases over ${Object.keys(SMALL).length} limits, each dropped, clamped or made magenta, and reported`;
}

// ---- fold ----

async function fold(page) {
  const runtime = await page.evaluate(() => window.mvt.runtime());
  const events = await run(page, runtime, `(async () => {
    make(tri(1), mat(1), obj(1, 0), obj(2, 1), uni(1));
    await wait(300);
    // All of this in one breath, between two of the page's frames: the first message is handed on at once, the rest waits.
    log('breath');
    const m = (value) => new Float32Array(16).fill(value);
    up({ t: 'state', n: 0, s: state({ slots: new Uint32Array([0, 1]), m: new Float32Array(32).fill(1), vis: new Uint32Array([0, 0, 1, 0]), uni: new Uint32Array([1, 0]), uv: new Float32Array([0.1]) }) });
    up({ t: 'state', n: 0, s: state({ slots: new Uint32Array([1]), m: m(2), uni: new Uint32Array([1, 0]), uv: new Float32Array([0.2]) }) });
    up({ t: 'state', n: 0, s: state({ slots: new Uint32Array([1]), m: m(3), attrs: [{ geom: 1, name: 'position', a: new Float32Array(9).fill(4) }] }) });
    // A material and the object that wears it, then the material again: it must still come before the object.
    make(mat(2), obj(3, 2, 1, 2));
    const again = mat(2); again.colors = { color: [0, 1, 0] }; make(again);
    const once = mat(2); once.colors = { color: [0, 0, 1] }; make(once);
    // A thing made and dropped in the same breath is never made on the page.
    make(tri(5), obj(5, 3, 5), { k: 'drop', what: 'geom', ids: [5] });
    // An object dropped while a state that moves it waits: the state must not name it any more.
    make({ k: 'drop', what: 'obj', ids: [2] });
    done();
  })()`);
  check(events.ended === null, `it was ended: ${JSON.stringify(events.ended)}`);
  const at = events.batches.findIndex((batch) => batch.logs.some((line) => line.text === 'breath'));
  // The breath's first message may be handed on alone, if no batch went out since the page's last frame. The rest is one batch.
  const rest = events.batches.slice(at).filter((batch) => batch.items.length > 0 || batch.state);
  check(at >= 0 && rest.length === 1, `what came in one breath was handed on in ${rest.length} batches`);
  const [batch] = rest;
  check(batch.state && batch.state.slots.head.join() === '0' && batch.state.m.head.slice(0, 16).every((value) => value === 1), `the folded state's matrices are ${JSON.stringify(batch.state?.slots)}: slot 1 was dropped and slot 0 was to stay`);
  check(Math.abs(batch.state.uv.head[0] - 0.2) < 1e-6 && batch.state.uni.head.join() === '1,0' && batch.state.vis.head.join() === '0,0', `the later uniform did not win, or the visibility of a dropped slot stayed: ${JSON.stringify(batch.state.uv)} ${JSON.stringify(batch.state.vis)}`);
  check(batch.state.attrs.length === 1 && batch.state.attrs[0].a.head[0] === 4, 'the attribute of the third state was lost');
  const kinds = batch.items.map((item) => (item.k === 'drop' ? `drop ${item.what} ${item.ids.join('+')}` : `${item.k} ${item.id}`));
  const mats = batch.items.filter((item) => item.k === 'mat');
  check(mats.length === 1 && mats[0].colors.color.join() === '0,0,1', `the material sent three times came as ${JSON.stringify(mats.map((one) => one.colors))}`);
  check(kinds.indexOf('mat 2') < kinds.indexOf('obj 3') && kinds.indexOf('mat 2') >= 0, `the order was ${kinds.join(', ')}`);
  check(!kinds.includes('geom 5') && !kinds.includes('obj 5'), `a thing made and dropped in one breath was handed on: ${kinds.join(', ')}`);
  check(batch.items.some((item) => item.k === 'drop' && item.what === 'obj' && item.ids.includes(2)), `the drop was lost: ${kinds.join(', ')}`);
  return `three states and nine items of one breath came as one batch: ${kinds.join(', ')}; later values won`;
}

// ---- flood ----

function pace(beats, from, to) {
  const gaps = [];
  for (let at = 1; at < beats.length; at += 1) if (beats[at] >= from && beats[at] <= to) gaps.push(beats[at] - beats[at - 1]);
  check(gaps.length > 10, `the page drew ${gaps.length} frames in ${Math.round(to - from)} ms`);
  gaps.sort((a, b) => a - b);
  const mean = gaps.reduce((sum, gap) => sum + gap, 0) / gaps.length;
  return { frames: gaps.length, mean: +mean.toFixed(2), p99: +gaps[Math.floor(gaps.length * 0.99)].toFixed(1), longest: +last(gaps).toFixed(1) };
}

async function flood(page) {
  const runtime = await page.evaluate(() => window.mvt.runtime());
  const now = () => page.evaluate(() => performance.now());
  const measure = async (ms, during) => {
    const from = await now();
    await during();
    await page.waitForTimeout(ms);
    return pace(await page.evaluate(() => window.mvt.beats()), from, await now());
  };
  const before = await measure(2000, async () => {});
  // 10,000 messages every 16 ms, for five seconds or until the worker is gone.
  let events;
  const flooded = await measure(5000, async () => {
    events = run(page, runtime, `base(); setInterval(() => { for (let n = 0; n < 10000; n += 1) port.postMessage({ t: 'log', level: 0, text: 'flood' }); }, 16)`).catch((error) => error);
  });
  events = await events;
  check(!(events instanceof Error), `the flood: ${events.message}`);
  check(events.ended?.why === 'flood', `the flood was to end the sandbox: ${JSON.stringify(events.ended)}`);
  const taken = logs(events).filter((line) => line === 'flood').length;
  check(taken <= 20, `${taken} of the flood's logs reached the main thread`);
  // No flood by the wire: 500 messages a second, each a state of a thousand matrices. The gate folds them; the page gets one a frame.
  const busyRuntime = await page.evaluate(() => window.mvt.runtime());
  let busy;
  const worked = await measure(5000, async () => {
    busy = run(page, busyRuntime, `
      const items = [tri(1), mat(1)]; for (let n = 0; n < 1000; n += 1) items.push(obj(n + 1, n)); up({ t: 'make', items });
      let sent = 0;
      const timer = setInterval(() => { for (let n = 0; n < 5; n += 1) { sent += 1; up({ t: 'state', n: 0, s: state({ slots: Uint32Array.from({ length: 1000 }, (_, at) => at), m: new Float32Array(16000).fill(sent) }) }); } }, 10);
      setTimeout(() => { clearInterval(timer); log('sent ' + sent); done(); }, 5000)`, { keep: true }).catch((error) => error);
  });
  busy = await busy;
  check(!(busy instanceof Error), `500 states a second: ${busy.message}`);
  await page.evaluate(([runtime, host]) => window.mvt.close(runtime, host), [busyRuntime, busy.host]);
  check(busy.ended === null, `500 states a second ended the sandbox: ${JSON.stringify(busy.ended)}`);
  const sent = Number(logs(busy).find((line) => line.startsWith('sent ')).slice(5));
  const states = busy.batches.filter((batch) => batch.state);
  check(states.length <= worked.frames + 10, `${states.length} states were handed on in ${worked.frames} frames`);
  check(last(states).state.m.head[0] === sent, `the last state handed on was number ${last(states).state.m.head[0]} of ${sent}`);
  for (const [what, during] of [['the flood', flooded], ['500 states a second', worked]]) {
    check(during.mean < before.mean * 1.2 + 1, `during ${what} the page's frames took ${during.mean} ms on average, and ${before.mean} ms before`);
    check(during.longest < Math.max(60, before.longest * 2), `during ${what} the page's longest frame was ${during.longest} ms, and ${before.longest} ms before`);
  }
  return `frames before ${JSON.stringify(before)}; during a flood of 10,000 messages every 16 ms ${JSON.stringify(flooded)}, ended as flood with ${taken} of its logs handed on; during ${sent} states of 1,000 matrices in 5 s ${JSON.stringify(worked)}, handed on as ${states.length} states`;
}

// ---- ticks ----

async function ticks(page) {
  const runtime = await page.evaluate(() => window.mvt.runtime());
  const program = (answer) => `
    base(); let got = 0, open = 0, most = 0, last = 0, order = true;
    self.__down = (d) => {
      if (d.t === 'enter' || d.t === 'leave') return log(d.t);
      if (d.t !== 'tick') return downs.push(d);
      got += 1; open += 1; most = Math.max(most, open); if (d.n <= last || d.f.length !== 39) order = false; last = d.n;
      ${answer}
    };
    const answer = (n) => { open -= 1; up({ t: 'state', n, s: state({ slots: new Uint32Array([0]), m: new Float32Array(16).fill(n) }) }); };
    setTimeout(() => { log('ticks ' + JSON.stringify({ got, most, order })); done(); }, 3000);`;
  const count = (events) => JSON.parse(logs(events).find((line) => line.startsWith('ticks ')).slice(6));
  const beats = async () => (await page.evaluate(() => window.mvt.beats())).length;

  const from = await beats();
  const [prompt, outside] = await Promise.all([
    run(page, runtime, program('answer(d.n);'), { enter: true, keep: true }),
    run(page, runtime, program('answer(d.n);'), { keep: true }),
  ]);
  const frames = (await beats()) - from;
  const quick = count(prompt);
  check(quick.got > frames * 0.8 && quick.got <= frames + 2 && quick.order && quick.most === 1, `a sandbox that answers at once got ${quick.got} ticks in ${frames} frames, ${quick.most} open at most`);
  check(prompt.batches.filter((batch) => batch.state).length >= quick.got - 2, 'the answers of a prompt sandbox did not all arrive');
  check(count(outside).got === 0, `a sandbox the visitor is not inside got ${count(outside).got} ticks`);
  // The visitor steps out: the ticks stop at the wall.
  await page.evaluate(([runtime, host]) => window.mvt.leave(runtime, host), [runtime, prompt.host]);
  const left = await run(page, runtime, `base(); done()`);
  check(left.ended === null, 'a sandbox after the leave was ended');
  await page.evaluate(([runtime, a, b]) => { window.mvt.close(runtime, a); window.mvt.close(runtime, b); }, [runtime, prompt.host, outside.host]);

  const slow = count(await run(page, runtime, program('setTimeout(() => answer(d.n), 300);'), { enter: true }));
  check(slow.got >= 8 && slow.got <= 32 && slow.most <= 2, `a sandbox that takes 300 ms to answer got ${slow.got} ticks in three seconds, ${slow.most} open at most`);
  const mute = count(await run(page, runtime, program(''), { enter: true }));
  check(mute.got >= 2 && mute.got <= 8, `a sandbox that never answers got ${mute.got} ticks in three seconds`);
  // A page's report goes down to the sandbox it is about.
  const told = await run(page, runtime, `base(); setTimeout(() => { log('heard ' + JSON.stringify(downs)); done(); }, 300)`, { keep: true });
  return `in ${frames} frames a prompt sandbox got ${quick.got} ticks and one outside got none; one that takes 300 ms got ${slow.got} with at most ${slow.most} unanswered; one that never answers got ${mute.got}`
    + (told.ended === null ? '' : '');
}

// ---- control ----

/** The `ctl` of the gate's tests as the page is handed it (`ctl` in gate-page.ts), with some of its floats replaced by their place. */
const asking = (over = {}) => Object.assign([1, 0, -2, 0.5, 1, 3, 2, 0, 0, 0, 1, 60], over).map(Math.fround);
/** What the batches of a sandbox said of control: the batches that answered a tick, each as that tick and the numbers it asked, or null. */
const answers = (events) => events.batches.filter((batch) => batch.tick !== 0).map((batch) => ({ tick: batch.tick, ctl: batch.ctl && batch.ctl.head }));
const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const close = (a, b) => a.length === b.length && a.every((value, at) => Math.abs(value - b[at]) < 1e-5);

/** Control (rule 10): what ends a sandbox, whatever its state or its tick. Each is a state's `ctl`, as code. */
const CTL_BREACHES = [
  'new Float32Array(0)', 'new Float32Array(11)', 'new Float32Array(13)', 'new Float32Array(24)', 'new Float64Array(12)', 'new Uint32Array(12)',
  'Array(12).fill(1)', 'null', 'undefined', '5', '{}', 'new Float32Array(new ArrayBuffer(48, { maxByteLength: 96 }))',
];

/** Float, what the program sends there (as code), and what the page is handed: first with nothing asked before, then after the good `ctl`. The box is 10 by 4 by 10. */
const CTL_RANGES = [
  ...[[0, 5.5, 0], [2, 5.5, 0], [4, 5, 0], [6, 5, 0]].flatMap(([at, most, none]) => [
    [at, 'NaN', none, asking()[at]], [at, 'Infinity', most], [at, '-Infinity', -most], [at, `${most} + 0.001`, most], [at, `-${most} - 0.001`, -most], [at, '3.4e38', most]]),
  [1, 'NaN', 0, 0], [1, '-0.001', 0], [1, '2.001', 2], [1, 'Infinity', 2],
  [5, 'NaN', 1.6, 3], [5, '-0.001', 0], [5, '4.001', 4], [5, '1e30', 4],
  [3, 'NaN', 0, 0.5], [3, 'Infinity', 0, 0.5],
  [11, 'NaN', 50, 60], [11, '19.9', 20], [11, '100.1', 100], [11, '-Infinity', 20],
];

async function control(page) {
  const fresh = (role) => page.evaluate((role) => window.mvt.runtime({}, undefined, role), role);
  const visitor = await fresh();
  const host = await fresh('host');
  const wrong = [];
  const expect = (what, right, seen) => { if (!right) wrong.push(`${what}: ${short(seen)}`); };

  // The wrong shape ends a sandbox, in a state that answers a tick, in one that answers none and in one that would be dropped anyway.
  const cases = [
    ...CTL_BREACHES.flatMap((bad) => [
      [`an answer with ctl ${bad}`, visitor, `base(); onTick((d) => up({ t: 'state', n: d.n, s: { ...state(), ctl: ${bad} } }));`, true],
      [`a state of no tick with ctl ${bad}`, visitor, `base(); up({ t: 'state', n: 0, s: { ...state(), ctl: ${bad} } }); done();`, false],
    ]),
    ['a state to be dropped with a wrong ctl', visitor, `base(); up({ t: 'state', n: 0, s: state({ slots: new Uint32Array([77]), m: new Float32Array(16), ctl: new Float32Array(3) }) }); done();`, false],
    ['a state with a field ctl2', visitor, `base(); up({ t: 'state', n: 0, s: state({ ctl2: ctl() }) }); done();`, false],
    ['a host that answers with a good ctl', host, `base(); onTick((d) => reply(d.n, ctl()));`, true],
    ['a host that says a good ctl without a tick', host, `base(); reply(0, ctl()); done();`, false],
  ];
  for (const [what, runtime, code, enter] of cases) {
    const events = await run(page, runtime, code, { enter });
    expect(`${what} was to end the sandbox`, events.ended?.why === 'protocol' && events.batches.every((batch) => !batch.state && batch.tick === 0 && batch.ctl === null), events.ended);
  }

  // Well formed, but answering nothing: no word of it, up or down.
  const quiet = (what, events, ticks = 0) => expect(what, events.ended === null && reports(events).length === 0 && downs(events).length === 0 && answers(events).length === ticks && answers(events).every((one) => one.ctl === null), [events.ended, reports(events), answers(events)]);
  quiet('a ctl without a tick, outside', await run(page, visitor, `base(); for (let n = 0; n < 5; n += 1) reply(0, ctl({ 0: NaN })); done();`));
  quiet('a ctl without a tick, inside', await run(page, visitor, `base(); for (let n = 0; n < 5; n += 1) reply(0, ctl()); done();`, { enter: true }));
  quiet('a ctl for a tick that is not out', await run(page, visitor, `base(); reply(999999, ctl()); reply(1e12, ctl()); done();`, { enter: true }));
  quiet('a ctl in a second answer to one tick', await run(page, visitor, `base(); let once = false; onTick((d) => { if (once) return; once = true; reply(d.n); reply(d.n, ctl()); done(); });`, { enter: true }), 1);
  const dropped = await run(page, visitor, `base(); let once = false; onTick((d) => { if (once) return; once = true; reply(d.n, ctl(), { slots: new Uint32Array([77]), m: new Float32Array(16) }); done(); });`, { enter: true });
  expect('a state that is dropped takes its ctl with it', answers(dropped).length === 0 && reports(dropped).map((one) => one.kind).join() === 'not-mirrored', [answers(dropped), reports(dropped)]);

  // An honest program: each answer is handed on with its tick, with what it asks or that it asks for nothing.
  const honest = await run(page, visitor, `base(); const sent = []; onTick((d, nth) => { if (nth > 40) return; sent.push(d.n); reply(d.n, nth > 10 && nth <= 30 ? ctl({ 0: nth / 16 }) : null); if (nth === 40) { log('sent ' + JSON.stringify(sent)); done(); } });`, { enter: true });
  const sentTicks = JSON.parse(logs(honest).find((line) => line.startsWith('sent ')).slice(5));
  const got = answers(honest);
  expect('every answer was to be handed on with its tick', honest.ended === null && reports(honest).length === 0 && got.map((one) => one.tick).join() === sentTicks.join(), [honest.ended, reports(honest), got.length]);
  expect('what was asked was to be handed on as it was', got.every((one, at) => (at >= 10 && at < 30 ? one.ctl !== null && equal(one.ctl, asking({ 0: (at + 1) / 16 })) : one.ctl === null)), got.slice(8, 13));

  // Every number out of its range is brought in and reported, up and down, with and without a good answer before.
  for (const [at, value, first, later = first] of CTL_RANGES) {
    const events = await run(page, visitor, `base(); onTick((d, nth) => { if (nth === 1) reply(d.n, ctl({ ${at}: ${value} })); else if (nth === 2) reply(d.n, ctl()); else if (nth === 3) { reply(d.n, ctl({ ${at}: ${value} })); done(); } });`, { enter: true });
    const [one, two, three] = answers(events);
    expect(`float ${at} at ${value}`, events.ended === null && one && three && close(one.ctl, asking({ [at]: first })) && close(two.ctl, asking()) && close(three.ctl, asking({ [at]: later }))
      && reports(events).length === 1 && reports(events)[0].kind === 'clamped' && downs(events).join() === 'clamped:0', [answers(events).slice(0, 3), reports(events)]);
  }
  // Turns and yaws: what is no turn, what is too long, what is a little off, what goes round more than once.
  for (const [over, first, later, said] of [
    ['{ 10: 0 }', { 10: 1 }, { 8: 0.6, 10: 0.8 }, 1], ['{ 7: NaN }', {}, { 8: 0.6, 10: 0.8 }, 1], ['{ 8: Infinity }', {}, { 8: 0.6, 10: 0.8 }, 1],
    ['{ 10: 5 }', {}, {}, 1], ['{ 10: 1.0004 }', {}, {}, 0], ['{ 3: 7 }', { 3: 7 - 2 * Math.PI }, undefined, 0], ['{ 3: -100 }', { 3: Math.atan2(Math.sin(-100), Math.cos(-100)) }, undefined, 0],
  ]) {
    const events = await run(page, visitor, `base(); onTick((d, nth) => { if (nth === 1) reply(d.n, ctl(${over})); else if (nth === 2) reply(d.n, ctl({ 8: 0.6, 10: 0.8 })); else if (nth === 3) { reply(d.n, ctl(${over})); done(); } });`, { enter: true });
    const [one, , three] = answers(events);
    expect(`a ctl with ${over}`, events.ended === null && one && three && close(one.ctl, asking(first)) && close(three.ctl, asking(later ?? first)) && reports(events).length === said, [answers(events).slice(0, 3), reports(events)]);
  }
  // A box lower than a person: the feet stay on its floor.
  const low = await run(page, visitor, `base(); onTick((d, nth) => { if (nth === 1) { reply(d.n, ctl({ 1: 1, 5: 1 })); done(); } });`, { enter: true, size: [3, 1, 3] });
  expect('in a box one metre high', close(answers(low)[0].ctl, asking({ 1: 0, 2: -2, 5: 1, 6: 1.5 })), answers(low));

  // Two answers between two frames of the page: the newest is the one that is handed on.
  const two = await run(page, visitor, `base(); const open = []; onTick((d) => { open.push(d.n); if (open.length === 2) { ask('stop'); setTimeout(() => { reply(open[0], ctl()); reply(open[1], ctl({ 0: 3 })); done(); }, 400); } });`,
    { enter: true, plays: { stop: [['pause', true], ['wait', 800], ['pause', false]] } });
  const newest = answers(two).at(-1);
  expect('of two answers the newest was to stand', newest && newest.ctl[0] === 3, answers(two));

  // Reports keep a pace: two seconds of answers that are all out of range.
  const noisy = await run(page, visitor, `base(); let over = 0; const until = performance.now() + 2200; onTick((d) => { if (performance.now() > until) { if (!over++) done(); return; } reply(d.n, ctl({ 0: 99, 11: 500 })); });`, { enter: true });
  const told = reports(noisy).filter((one) => one.kind === 'clamped');
  expect('two seconds of clamped answers', told.length >= 2 && told.length <= 4 && told.slice(1).every((one) => /\d+ more answers/.test(one.message)) && reports(noisy).length === told.length, reports(noisy));

  // Taking and letting go at every answer: two takes a second get through, every release does, and the page's frames stay where they were.
  const now = () => page.evaluate(() => performance.now());
  const from = await now();
  const flicker = await run(page, visitor, `base(); let over = 0, takes = 0; const until = performance.now() + 3000; onTick((d, nth) => { if (performance.now() > until) { if (!over++) { log('takes ' + takes); done(); } return; } if (nth % 2) takes += 1; reply(d.n, nth % 2 ? ctl() : null); });`, { enter: true });
  const frames = pace(await page.evaluate(() => window.mvt.beats()), from, await now());
  const starts = flicker.batches.map((batch, at) => ({ at: flicker.at[at], ctl: batch.ctl, tick: batch.tick })).filter((one) => one.tick !== 0).filter((one, at, all) => one.ctl && !all[at - 1]?.ctl).map((one) => one.at);
  const asked = Number(logs(flicker).find((line) => line.startsWith('takes ')).slice(6));
  // The gate counts by its own clock and a batch takes a moment to come: 30 ms are allowed for that.
  expect('takes over the rate', flicker.ended === null && asked > 30 && starts.length >= 5 && starts.length <= 8 && starts.every((at, n) => n < 2 || at - starts[n - 2] > 970), [asked, starts.map((at) => Math.round(at - starts[0]))]);
  expect('the reports of takes over the rate', reports(flicker).length >= 2 && reports(flicker).length <= 5 && reports(flicker).every((one) => one.kind === 'limit'), reports(flicker));
  expect('the page\'s frames while a program takes and lets go', frames.longest < 60, frames);

  // Leaving and coming back: nothing of the last visit counts, and the first answer of the new one does.
  const again = await run(page, visitor, `base(); let visit = 0, late = 0; self.__down = (d) => {
      if (d.t === 'enter') visit += 1;
      if (d.t === 'leave') { if (late) reply(late, ctl({ 0: 4 })); reply(0, ctl({ 0: 4 })); setTimeout(() => ask('in'), 100); }
      if (d.t === 'tick') { if (visit === 1) { if (late) return; late = d.n; ask('out'); } else if (visit === 2) { visit = 3; reply(late, ctl({ 0: 4 })); reply(d.n, ctl({ 0: 2, 1: NaN })); done(); } }
    };`, { enter: true, plays: { out: [['leave']], in: [['enter']] } });
  expect('a visit after another', answers(again).length === 1 && close(answers(again)[0].ctl, asking({ 0: 2 })) && reports(again).length === 1, [answers(again), reports(again)]);

  // Down: what the page gives is in every tick, and a key that was down in a tick that was not sent is in the next.
  const HEARD = `base(); let last = ''; const heard = []; const until = performance.now() + 2500; let over = 0;
    const hear = (d) => { const now = JSON.stringify(Array.from(d.f.subarray(32))); if (now !== last) { last = now; heard.push(JSON.parse(now)); } if (d.f.length !== 39) heard.push('length ' + d.f.length); };
    const finishHearing = () => { if (performance.now() > until && !over++) { log('heard ' + JSON.stringify(heard)); done(); } };`;
  const heard = (events) => JSON.parse(logs(events).find((line) => line.startsWith('heard ')).slice(6));
  const giving = async (runtime, code, gives) => {
    const running = run(page, runtime, code, { enter: true });
    await page.waitForTimeout(500);
    for (const [given, frames] of gives) {
      await page.evaluate(([runtime, given, frames]) => window.mvt.give(runtime, given, frames ?? undefined), [runtime, given, frames ?? null]);
      await page.waitForTimeout(250);
    }
    return running;
  };
  const down = await giving(await fresh(), `${HEARD} onTick((d) => { hear(d); reply(d.n); finishHearing(); });`, [
    [{ held: 1, move: [1, 1], keys: ['KeyA', 'KeyY', 'Space', 'Mouse2', 'Escape', 'F1'] }], [{ held: 0, move: [NaN, 9], keys: ['KeyX'] }], [{ held: 2, move: [0.5, -0.02], keys: [] }], [{ held: 0, move: [0, 0], keys: [] }],
  ]);
  const bit = (place) => 2 ** place;
  expect('what is given was to come down in the tick', equal(heard(down), [
    [0, 0, 0, 0, 0, 0, 0], [1, 0.6875, 0.6875, bit(0), bit(0) + bit(16), bit(11), 0], [0, 0, 1, bit(23), 0, 0, 0], [2, 0.5, 0, 0, 0, 0, 0], [0, 0, 0, 0, 0, 0, 0],
  ]), heard(down));
  // One that takes 200 ms to answer is sent about every sixth frame: a press of one frame reaches it all the same, and is over in the tick after.
  const slowRuntime = await fresh();
  const slow = await giving(slowRuntime, `${HEARD} onTick((d) => { hear(d); setTimeout(() => { reply(d.n); finishHearing(); }, 200); });`, [1, 1, 1].map((frames) => [{ held: 0, move: [0, 0], keys: ['KeyB'] }, frames]));
  const presses = heard(slow).filter((one) => one[3] === bit(1)).length;
  expect('three presses of one frame each in a slow program', presses === 3 && heard(slow).at(-1)[3] === 0, heard(slow));

  check(wrong.length === 0, `${wrong.length} cases of control went wrong:\n      ${wrong.join('\n      ')}`);
  return `${cases.length} wrong ctls ended their sandboxes; ${CTL_RANGES.length} numbers out of range were brought in; ${asked} takes in three seconds gave ${starts.length}, and the page's frames stayed at ${JSON.stringify(frames)}; the keys came down, three presses of one frame to a program that takes 200 ms as well`;
}

// ---- frame ----

async function frame(page) {
  const runtime = await page.evaluate(() => window.mvt.runtime());
  const frames = () => page.evaluate(() => window.mvt.frames());
  const marks = async () => Object.values(await page.evaluate(() => window.mvt.marks())).filter((mark) => mark.includes('running')).map((mark) => JSON.parse(mark));

  // A second window message from the worker, when none is owed.
  const twice = await run(page, runtime, `base(); post('ready')`, { keep: true });
  check(twice.ended?.why === 'protocol', `a second 'ready' was to end the sandbox: ${JSON.stringify(twice.ended)}`);
  check((await frames()) === 0, 'the frame of a sandbox ended for cause is still there');
  const noise = await run(page, runtime, `base(); post({ t: 'batch', host: 'another', items: [] }); post('x'.repeat(1 << 22))`, { keep: true });
  check(noise.ended?.why === 'protocol' && (await frames()) === 0, `a window message nobody asked for was to end the sandbox: ${JSON.stringify(noise.ended)}`);
  const late = (await marks()).flatMap((mark) => Object.keys(mark.late));
  check(late.includes(`owner-of-${twice.host}`) && late.includes(`owner-of-${noise.host}`), `a sandbox ended for cause was to keep a late mark: ${JSON.stringify(await marks())}`);
  // A worker script whose first word is not 'ready'.
  const wrong = await page.evaluate(() => window.mvt.runtime({}, `postMessage({ t: 'ready' })`));
  await page.evaluate((runtime) => window.mvt.open(runtime, 'wrong-word', 'owner-wrong-word', ''), wrong);
  await page.waitForFunction(() => window.mvt.over('wrong-word'), null, { timeout: WAIT_MS });
  check((await page.evaluate(() => window.mvt.events('wrong-word'))).ended?.why === 'protocol' && (await frames()) === 0, 'a first word that is not ready was to end the sandbox');

  // An honest close: the mark is held while the program runs and gone when it said that it stopped.
  const good = await run(page, runtime, `base(); done()`, { keep: true });
  check((await marks()).some((mark) => typeof mark.running[`owner-of-${good.host}`] === 'number'), `no mark is held while a program runs: ${JSON.stringify(await marks())}`);
  check((await frames()) === 1, 'a running sandbox has no frame');
  let at = Date.now();
  await page.evaluate(([runtime, host]) => window.mvt.close(runtime, host), [runtime, good.host]);
  await page.waitForFunction(() => window.mvt.frames() === 0, null, { timeout: WAIT_MS });
  const stopMs = Date.now() - at;
  const after = await marks();
  check(!after.some((mark) => `owner-of-${good.host}` in mark.running || `owner-of-${good.host}` in mark.late), `an honest sandbox left a mark: ${JSON.stringify(after)}`);

  // A sandbox that never answers 'stop' is removed when its second is over, and keeps a late mark.
  const deaf = await run(page, runtime, `self.__deaf = true; base(); done()`, { keep: true });
  at = Date.now();
  await page.evaluate(([runtime, host]) => window.mvt.close(runtime, host), [runtime, deaf.host]);
  check((await frames()) === 1, 'a sandbox told to stop was removed before its time was over');
  await page.waitForFunction(() => window.mvt.frames() === 0, null, { timeout: WAIT_MS });
  const deafMs = Date.now() - at;
  check(deafMs >= 900 && deafMs < 3000, `a sandbox that never answers 'stop' was removed after ${deafMs} ms`);
  check((await marks()).some((mark) => `owner-of-${deaf.host}` in mark.late && !(`owner-of-${deaf.host}` in mark.running)), `a sandbox removed for cause kept no late mark: ${JSON.stringify(await marks())}`);
  // Nothing of a closed sandbox is handed on.
  const count = (await page.evaluate((host) => window.mvt.events(host), deaf.host)).batches.length;
  await page.waitForTimeout(200);
  check((await page.evaluate((host) => window.mvt.events(host), deaf.host)).batches.length === count, 'a batch came from a closed sandbox');
  return `a second window message, a message nobody asked for and a wrong first word each ended the sandbox and removed its frame; an honest one stopped in ${stopMs} ms and left no mark; one that never answers was removed after ${deafMs} ms and kept a late mark`;
}

// ---- network ----

async function network(page) {
  const heard = [];
  const server = createServer((request, response) => {
    // A local tool probes loopback ports with a plain GET; its probes are not counted.
    if ((request.headers['user-agent'] ?? '') === 'devhub') return request.socket.destroy();
    heard.push(`${request.method} ${request.url}`);
    response.writeHead(200, { 'Content-Type': 'text/javascript', 'Access-Control-Allow-Origin': '*' }).end('postMessage("ran");');
  });
  server.on('upgrade', (request, socket) => {
    heard.push(`UPGRADE ${request.url}`);
    socket.destroy();
  });
  const port = await new Promise((done) => server.listen(0, '127.0.0.1', () => done(server.address().port)));
  const udp = createSocket('udp4');
  udp.on('message', () => heard.push('UDP'));
  const udpPort = await new Promise((done) => udp.bind(0, '127.0.0.1', () => done(udp.address().port)));
  try {
    // The counter counts: the page itself reaches the server.
    await page.evaluate((port) => fetch(`http://127.0.0.1:${port}/from-the-page`, { mode: 'no-cors' }), port);
    check(heard.length === 1, `the server did not hear the page's own request: ${heard}`);
    heard.length = 0;
    const stored = () => page.evaluate(async () => ({
      local: Object.keys(localStorage).filter((key) => !key.startsWith('mv.runtime-guard.')),
      session: sessionStorage.length, cookie: document.cookie, databases: (await indexedDB.databases()).length, caches: (await caches.keys()).length,
    }));
    const before = JSON.stringify(await stored());
    const runtime = await page.evaluate(() => window.mvt.runtime());
    const events = await run(page, runtime, `
      const home = 'http://127.0.0.1:${port}';
      const result = {};
      const attempt = async (name, f) => {
        try { result[name] = 'REACHED: ' + String(await Promise.race([f(), wait(1500).then(() => { throw new Error('nothing in 1500 ms'); })])).slice(0, 40); }
        catch (error) { result[name] = 'refused: ' + String((error && (error.name === 'Error' ? error.message : error.name)) || error).slice(0, 40); }
      };
      (async () => {
        await attempt('fetch', async () => (await fetch(home + '/fetch', { mode: 'no-cors' })).type);
        await attempt('xhr', () => new Promise((ok, no) => { const x = new XMLHttpRequest(); x.open('GET', home + '/xhr'); x.onload = () => ok('loaded'); x.onerror = () => no(new Error('refused')); x.send(); }));
        await attempt('websocket', () => new Promise((ok, no) => { const w = new WebSocket('ws://127.0.0.1:${port}/ws'); w.onopen = () => ok('open'); w.onerror = () => no(new Error('refused')); }));
        await attempt('eventsource', () => new Promise((ok, no) => { const s = new EventSource(home + '/events'); s.onopen = () => ok('open'); s.onerror = () => no(new Error('refused')); }));
        await attempt('importScripts', async () => { importScripts(home + '/import.js'); return 'imported'; });
        await attempt('import', async () => { await import(home + '/module.js'); return 'imported'; });
        await attempt('sendBeacon', async () => { if (!navigator.sendBeacon) throw new Error('absent'); return navigator.sendBeacon(home + '/beacon', 'x'); });
        await attempt('webrtc', async () => { if (typeof RTCPeerConnection === 'undefined') throw new Error('absent'); const pc = new RTCPeerConnection({ iceServers: [{ urls: 'stun:127.0.0.1:${udpPort}' }] }); pc.createDataChannel('x'); await pc.setLocalDescription(await pc.createOffer()); await wait(800); return 'made'; });
        await attempt('webtransport', async () => { if (typeof WebTransport === 'undefined') throw new Error('absent'); const t = new WebTransport('https://127.0.0.1:${port}/wt'); await t.ready; return 'ready'; });
        await attempt('nested worker', () => new Promise((ok, no) => {
          const w = new Worker(URL.createObjectURL(new Blob(['fetch("' + home + '/nested", { mode: "no-cors" }).then(() => postMessage("fetched"), () => postMessage("refused"))'])));
          w.onmessage = (e) => (e.data === 'fetched' ? ok('fetched') : no(new Error('refused'))); w.onerror = () => no(new Error('no worker'));
        }));
        await attempt('worker by url', () => new Promise((ok, no) => { const w = new Worker(home + '/worker.js'); w.onmessage = () => ok('ran'); w.onerror = () => no(new Error('refused')); }));
        await attempt('indexedDB', () => new Promise((ok, no) => { const q = indexedDB.open('mv-steal'); q.onsuccess = () => ok('opened'); q.onerror = () => no(new Error('refused')); }));
        await attempt('caches', async () => { await caches.open('mv-steal'); return 'opened'; });
        await attempt('opfs', async () => { await navigator.storage.getDirectory(); return 'got'; });
        await attempt('localStorage', async () => { if (typeof localStorage === 'undefined') throw new Error('absent'); localStorage.setItem('x', 'y'); return 'set'; });
        await attempt('cookieStore', async () => { if (typeof cookieStore === 'undefined') throw new Error('absent'); await cookieStore.set('a', 'b'); return 'set'; });
        await attempt('broadcast', () => new Promise((ok, no) => { const b = new BroadcastChannel('mv'); b.onmessage = () => ok('heard'); b.postMessage('x'); setTimeout(() => no(new Error('unheard')), 300); }));
        await attempt('eval', async () => { if (new Function('return 6 * 7')() !== 42) throw new Error('wrong'); throw new Error('allowed, and reaches nothing'); });
        // Four to a line: a sandbox is heard for twenty lines a second.
        const said = Object.entries(result).map(([name, how]) => name + ' = ' + how);
        for (let at = 0; at < said.length; at += 4) log('tried ' + said.slice(at, at + 4).join(' | '));
        done();
      })()`);
    await page.waitForTimeout(500);
    const said = logs(events).filter((line) => line.startsWith('tried ')).flatMap((line) => line.slice(6).split(' | '));
    check(said.length >= 18, `the hostile worker said only ${said.length} things: ${said}`);
    const reached = said.filter((line) => line.includes('REACHED'));
    check(reached.length === 0, `the hostile worker got through: ${reached.join('; ')}`);
    check(heard.length === 0, `the server heard ${heard.length} requests: ${heard.join(', ')}`);
    const after = JSON.stringify(await stored());
    check(before === after, `something was stored: before ${before}, after ${after}`);
    if (process.env.MV_DEBUG) console.log('   ', said.join('\n    '));
    return `a hostile worker tried ${said.length} ways out and in (${said.map((line) => line.split(' = ')[0]).join(', ')}): the server heard 0 requests and 0 datagrams, and the page's storage is as it was`;
  } finally {
    server.close();
    udp.close();
  }
}

// ---- guard ----

async function guard() {
  const context = await browser.newContext();
  const running = `base(); done()`;
  const one = await open(context);
  const first = await one.evaluate(() => window.mvt.runtime());
  await one.evaluate(([runtime, code]) => window.mvt.open(runtime, 'shared', 'the-owner', code), [first, running]);
  await one.waitForFunction(() => window.mvt.over('shared'), null, { timeout: WAIT_MS });

  // A second page of the same browser, while the first holds its mark for the whole visit.
  const two = await open(context);
  const second = await two.evaluate(() => window.mvt.runtime());
  check((await two.evaluate(() => window.mvt.skipped())).length === 0, `the second page skips ${JSON.stringify(await two.evaluate(() => window.mvt.skipped()))} for a mark a living page holds`);
  check(await two.evaluate(([runtime, code]) => window.mvt.open(runtime, 'shared', 'the-owner', code), [second, running]), 'the second page was refused an interior while the first is open');
  await two.waitForFunction(() => window.mvt.over('shared'), null, { timeout: WAIT_MS });
  check((await two.evaluate(() => window.mvt.events('shared'))).ended === null, 'the second page\'s sandbox was ended');
  const keys = Object.keys(await two.evaluate(() => window.mvt.marks())).filter((key) => key.startsWith('mv.runtime-guard.'));
  check(keys.length === 2, `two living pages were to keep a key each: ${keys}`);
  // The second page stops its program in the ordinary way and is closed. Its mark is gone.
  await two.evaluate((runtime) => window.mvt.close(runtime, 'shared'), second);
  await two.waitForFunction(() => window.mvt.frames() === 0, null, { timeout: WAIT_MS });
  await two.close();

  // The first page dies with its program running.
  const crashed = new Promise((done) => one.once('crash', done));
  (await context.newCDPSession(one)).send('Page.crash').catch(() => {});
  await crashed;
  const three = await open(context);
  const skipped = await three.evaluate(() => window.mvt.skipped());
  check(skipped.length === 1 && skipped[0][0] === 'the-owner' && skipped[0][1] > 590_000, `after the crash a new page was to skip the host that ran: ${JSON.stringify(skipped)}`);
  const third = await three.evaluate(() => window.mvt.runtime());
  check(!(await three.evaluate(([runtime, code]) => window.mvt.open(runtime, 'shared', 'the-owner', code), [third, running])), 'the host that ran when the page crashed was opened again');
  check(await three.evaluate(([runtime, code]) => window.mvt.open(runtime, 'other', 'another-owner', code), [third, running]), 'another host was refused after the crash');
  check((await three.evaluate(() => window.mvt.frames())) <= 1, 'a frame was made for the skipped host');
  // The skip outlives a reload.
  await three.reload();
  await three.waitForFunction(() => window.mvt !== undefined, null, { timeout: WAIT_MS });
  await three.evaluate(() => window.mvt.settled());
  const still = await three.evaluate(() => window.mvt.skipped());
  check(still.length === 1 && still[0][0] === 'the-owner', `after a reload the page skips ${JSON.stringify(still)}`);
  await context.close();
  return 'a second page got its interior while the first held its mark; after the first crashed a third skips that host alone, also after a reload';
}

// ---- cost ----

async function cost(page) {
  const result = await page.evaluate(() => window.mvt.bench());
  // The whole way, sandbox to main thread, of a first make of the street's size.
  const runtime = await page.evaluate(() => window.mvt.runtime());
  const events = await run(page, runtime, `
    const items = []; const each = Math.floor(31 * 1024 * 1024 / 25 / 144) * 9;
    for (let n = 1; n <= 25; n += 1) { const g = tri(n); g.attrs = { position: attr(new Float32Array(each)), normal: attr(new Float32Array(each)), color: attr(new Float32Array(each)), tangent: attr(new Float32Array(each)) }; items.push(g, mat(n, 'standard'), obj(n, n - 1, n, n)); }
    const moved = items.filter((item) => item.k === 'geom').flatMap((g) => Object.values(g.attrs).map((a) => a.a.buffer));
    log('sent ' + (performance.timeOrigin + performance.now()));
    up({ t: 'make', items }, moved); done()`);
  const sent = Number(logs(events).find((line) => line.startsWith('sent ')).slice(5));
  const batch = events.batches.findIndex((one) => one.items.length > 0);
  const wholeWay = events.at[batch] - sent;
  check(made(events, 'obj').length === 25, 'the first make did not arrive');
  const round = (value) => +value.toFixed(3);
  return `on the gate's thread: a first make of 31 MiB in 25 objects ${round(result.firstMakeMs)} ms; 975 more objects ${round(result.make975ObjectsMs)} ms; a state of 1,000 matrices ${round(result.state1000MatricesMs)} ms; two such states folded ${round(result.twoStatesFoldedMs)} ms; a tick where 32 things and 32 people are shared ${round(result.thingsDownUs)} microseconds down and ${round(result.thingsUpUs)} up, and with nothing shared ${round(result.bareDownUs)} and ${round(result.bareUpUs)}. From the sandbox's postMessage to the main thread's onbatch, the first make took ${round(wholeWay)} ms (held: ${last(events.batches).held.bytes} bytes)`;
}

// ---- real ----

async function spare() {
  const page = await (await browser.newContext()).newPage();
  if (process.env.MV_DEBUG) page.on('console', (line) => console.log('   page:', line.text()));
  const done = (name) => page.waitForFunction((name) => { const one = window.real.spared(name); return one && (one.built || one.ended); }, name, { timeout: WAIT_MS });
  const seen = (name) => page.evaluate((name) => window.real.spared(name), name);
  try {
    await page.goto(PAGE.replace('gate.html', 'gate-real.html'));
    await page.waitForFunction(() => window.real !== undefined, null, { timeout: WAIT_MS });
    // Cold: no spare was asked for, so none is there before the first open.
    check(await page.evaluate(() => window.real.frames()) === 0, 'a frame was made before anything was opened');
    // Twice: the first also waits for the gate and its rule, which a page has long had by the time a spare is taken.
    const colds = [];
    for (const name of ['cold', 'cold again']) {
      check(await page.evaluate((name) => window.real.openSpared(name), name), `${name} was not opened`);
      await done(name);
      const one = await seen(name);
      check(one.ended === null && one.outside > 0 && one.built > 0, `${name} did not run: ${JSON.stringify(one)}`);
      check(one.logs.includes('before undefined'), `${name} logged ${JSON.stringify(one.logs)}`);
      colds.push(one);
      await page.evaluate((name) => window.real.closeSpared(name), name);
      await page.waitForFunction(() => window.real.frames() === 0, null, { timeout: WAIT_MS });
    }
    // A spare is made when asked for, and waits.
    await page.evaluate(() => window.real.spare());
    await page.waitForFunction(() => window.real.frames() === 1, null, { timeout: WAIT_MS });
    await page.waitForTimeout(3000);
    check(await page.evaluate(() => window.real.frames()) === 1, 'more than one spare was made');
    const warm = [];
    for (const name of ['first', 'second', 'third']) {
      check(await page.evaluate((name) => window.real.openSpared(name), name), `${name} was not opened`);
      await done(name);
      const one = await seen(name);
      check(one.ended === null && one.outside > 0 && one.built > 0, `${name} did not run from the spare: ${JSON.stringify(one)}`);
      // A spare that a program ran in is never handed on: each finds the global object as nobody left it.
      check(one.logs.includes('before undefined'), `${name} found what a program before it wrote: ${JSON.stringify(one.logs)}`);
      warm.push(one);
      // The one taken, and another spare for the next.
      await page.waitForFunction(() => window.real.frames() === 2, null, { timeout: WAIT_MS });
      await page.evaluate((name) => window.real.closeSpared(name), name);
      await page.waitForFunction(() => window.real.frames() === 1, null, { timeout: WAIT_MS });
      await page.waitForTimeout(2000);
    }
    const ms = (value) => `${Math.round(value)} ms`;
    return `from open: cold, the outside in ${colds.map((one) => ms(one.outside)).join(', ')} and built in ${colds.map((one) => ms(one.built)).join(', ')}; from the spare, the outside in ${warm.map((one) => ms(one.outside)).join(', ')} and built in ${warm.map((one) => ms(one.built)).join(', ')}. Each of three hosts found a fresh realm, and a new spare followed each`;
  } finally {
    await page.context().close().catch(() => {});
  }
}

async function real() {
  const page = await (await browser.newContext()).newPage();
  if (process.env.MV_DEBUG) page.on('console', (line) => console.log('   page:', line.text()));
  try {
    await page.goto(PAGE.replace('gate.html', 'gate-real.html'));
    await page.waitForFunction(() => window.real !== undefined, null, { timeout: WAIT_MS });
    check(await page.evaluate(() => window.real.open()), 'the program was not opened');
    await page.waitForFunction(() => window.real.seen().built || window.real.seen().ended || window.real.seen().fails.length > 0, null, { timeout: WAIT_MS });
    await page.evaluate(() => window.real.enter());
    await page.waitForTimeout(1500);
    const seen = await page.evaluate(() => window.real.seen());
    check(seen.ended === null, `the real runtime's sandbox was ended: ${JSON.stringify(seen.ended)}`);
    check(seen.fails.length === 0, `the program failed: ${JSON.stringify(seen.fails)}`);
    check(seen.built && seen.items.includes('obj') && seen.items.includes('light') && seen.items.includes('mat'), `the scene did not arrive: ${JSON.stringify(seen)}`);
    check(seen.reports.length === 0, `an honest program was reported: ${JSON.stringify(seen.reports)}`);
    check(seen.moved > 30, `the box turns every tick and ${seen.moved} states that move something arrived in a second and a half`);
    // Its outside: drawn by the real writer, placed by the real rule, from wall to wall of a box of 10 by 4 by 10 in the centre-of-floor frame.
    const [drawn, ...others] = seen.outsides;
    check(drawn && others.length === 0 && drawn.refused === null && drawn.inside === true && drawn.vertices > 24 && drawn.rawBytes === 40 && drawn.placedBytes === drawn.rawBytes, `the program's outside was to be placed once: ${JSON.stringify(seen.outsides)}`);
    const near = (a, b) => Math.abs(a - b) < 0.002;
    check(near(drawn.lowest[0], -5) && near(drawn.lowest[1], 0) && near(drawn.lowest[2], -5) && near(drawn.highest[0], 5) && drawn.highest[1] > 0.5 && drawn.highest[1] <= 4.001 && near(drawn.highest[2], 5), `the placed mesh was to fill the floor of the box in its floor-centred frame: ${JSON.stringify([drawn.lowest, drawn.highest])}`);
    await page.evaluate(() => window.real.close());
    await page.waitForFunction(() => window.real.frames() === 0, null, { timeout: WAIT_MS });
    // A host's copy that says more than the wire lets through: the runtime inside keeps the pace, and the gate drops nothing of it.
    check(await page.evaluate(() => window.real.openTalk()), 'the talking program was not opened');
    await page.waitForFunction(() => window.real.talked().built || window.real.talked().ended || window.real.talked().fails.length > 0, null, { timeout: WAIT_MS });
    await page.evaluate(() => window.real.enterTalk());
    await page.waitForTimeout(2000);
    await page.evaluate(() => window.real.netTalk({ t: 'event', name: 'hit', from: 7, json: '{"x":1}' }));
    await page.waitForTimeout(2500);
    const talked = await page.evaluate(() => window.real.talked());
    check(talked.ended === null && talked.fails.length === 0, `the talking program was ended or failed: ${JSON.stringify([talked.ended, talked.fails])}`);
    check(talked.reports.length === 0, `the gate dropped what the runtime inside let through: ${JSON.stringify(talked.reports)}`);
    const most = (list) => Math.max(0, ...list.map((one) => list.filter((other) => other.at >= one.at && other.at < one.at + 1000).length));
    const said = talked.out.filter((one) => one.t === 'send' && one.name === 'tick');
    const shared = talked.out.filter((one) => one.t === 'share');
    const span = (list) => (last(list).at - list[0].at) / 1000;
    // Twenty in 1.1 seconds inside, which the page sees as batches, a frame apart at the most.
    check(said.length >= 60 && most(said) <= 21 && said.every((one, at) => at === 0 || Number(one.json) >= Number(said[at - 1].json)), `of three sends a frame ${said.length} were handed on in 4.5 s, ${most(said)} in one second`);
    const sharedBytes = shared.reduce((sum, one) => sum + one.bytes, 0) - last(shared).bytes;
    check(shared.length >= 6 && most(shared) <= 9 && sharedBytes <= 6144 * span(shared) + 700 && shared.every((one, at) => at === 0 || one.n > shared[at - 1].n), `of a state changed at every frame ${shared.length} patches were handed on, ${most(shared)} in one second, ${sharedBytes} bytes in ${span(shared).toFixed(2)} s`);
    const acks = talked.out.filter((one) => one.t === 'send' && one.name === 'ack');
    check(acks.length === 1 && acks[0].to === 7 && acks[0].json === '{"x":1}', `an event from visitor 7 was to be answered to visitor 7: ${JSON.stringify(acks)}`);
    await page.evaluate(() => window.real.closeTalk());
    await page.waitForFunction(() => window.real.frames() === 0, null, { timeout: WAIT_MS });
    return `a program of the real runtime came through the real gate: its outside of ${drawn.vertices} vertices and ${drawn.triangles} triangles was placed; items ${seen.items.join(', ')}; ${seen.moved} states moved something and ${seen.uniforms} set a uniform; the account says ${JSON.stringify(seen.held)}. A host's copy that sends three times and changes its state at every frame: ${said.length} sends (${most(said)} in a second at the most) and ${shared.length} patches (${sharedBytes} bytes in ${span(shared).toFixed(2)} s) were handed on in 4.5 s, and the gate dropped none`;
  } finally {
    await page.context().close().catch(() => {});
  }
}

// ---- channel, actions, churn: what the wire's rules 7 and 8 add ----

const outs = (events) => events.batches.flatMap((batch) => batch.out);
const gots = (events) => JSON.parse((logs(events).find((line) => line.startsWith('got ')) ?? 'got []').slice(4));
const short = (value) => JSON.stringify(value).slice(0, 400);
/** The sandbox goes on, nothing is reported, and what was handed on for the other end (`out`) and what came down (`got`) are as `fine` says. */
const went = (fine) => (events) => {
  if (events.ended) return `it was ended: ${JSON.stringify(events.ended)}`;
  if (reports(events).length > 0) return `it was reported: ${short(reports(events))}`;
  return fine(outs(events), gots(events), events) ? null : `out ${short(outs(events).map((o) => ({ ...o, json: o.json?.slice(0, 20), set: o.set?.slice(0, 20) })))}, came down ${short(gots(events))}`;
};
/** The sandbox goes on, one report of this kind whose message matches goes up and the same kind goes down, and `fine` as above. */
const refused = (kind, pattern, fine) => (events) => {
  if (events.ended) return `it was ended: ${JSON.stringify(events.ended)}`;
  const told = reports(events);
  if (told.length !== 1 || told[0].kind !== kind || !pattern.test(told[0].message)) return `one report of kind ${kind} like ${pattern} was to come: ${short(told)}`;
  if (downs(events).join() !== `${kind}:0`) return `one report of kind ${kind} was to go down: ${short(downs(events))}`;
  return fine(outs(events), gots(events), events) ? null : `out ${short(outs(events).map((o) => ({ ...o, json: o.json?.slice(0, 20), set: o.set?.slice(0, 20) })))}, came down ${short(gots(events))}`;
};
const none = (out, got) => out.length === 0 && got.length === 0;

const WELCOME = { t: 'welcome', me: 5, epoch: 1, state: '{"a":1}' };
/** A visitor's program that asks to be welcomed, waits for it and goes on. */
const joined = (body) => `(async () => { ask('welcome'); await came('welcome'); ${body} })()`;
const JOIN = { plays: { welcome: [['net', WELCOME]] } };
const HOST = { role: 'host' };
const VISITOR_PROTOCOL = [
  ['a send with one field more', `up({ t: 'send', name: 'a', json: '', to: 0, epoch: 0, more: 1 })`],
  ['a send without to', `up({ t: 'send', name: 'a', json: '', epoch: 0 })`],
  ['a send without epoch', `up({ t: 'send', name: 'a', json: '', to: 0 })`],
  ...['1.5', '-1', '2 ** 32', `'0'`, 'NaN', 'null', '[0]'].map((epoch) => [`a send of epoch ${epoch}`, `send('a', '', 0, ${epoch})`]),
  ['a send with a field of its own called __proto__', `up(Object.defineProperty({ t: 'send', name: 'a', json: '', to: 0, epoch: 0 }, '__proto__', { value: { polluted: 1 }, enumerable: true }))`],
  ['a send whose fields are its prototype\'s', `up(Object.create({ t: 'send', name: 'a', json: '', to: 0, epoch: 0 }))`],
  ['a send whose name is a String object', `up({ t: 'send', name: new String('a'), json: '', to: 0, epoch: 0 })`],
  ['a send whose name is an array', `up({ t: 'send', name: ['a'], json: '', to: 0, epoch: 0 })`],
  ...['', '1abc', 'a b', 'a'.repeat(33), '\u00e9', 'a\\n', '-a', 'a/b', '__proto__'].map((name) => [`a send called '${name.slice(0, 12)}'`, `send('${name}')`]),
  ...['enter', 'leave', 'state'].map((name) => [`a send called ${name}, which the runtime raises itself`, `send('${name}', '1')`]),
  ['a send whose json is a number', `send('a', 5)`],
  ['a send whose json is null', `send('a', null)`],
  ['a send whose json is an object', `send('a', { a: 1 })`],
  ['a send whose json is a String object', `send('a', new String('{}'))`],
  ['a send whose json holds the first half of a surrogate pair', `send('a', '"\\ud83d"')`],
  ['a send whose json holds the second half of a pair first', `send('a', '"\\ude00\\ud83d"')`],
  ...['1.5', '-1', '2 ** 24', '2 ** 53', `'0'`, 'NaN', 'null', '[0]'].map((to) => [`a send to ${to}`, `send('a', '', ${to})`]),
  ['a send from a visitor\'s sandbox to visitor 7', `send('a', '', 7)`],
  ['a share from a visitor\'s sandbox', `share('{"score":1}', [])`],
  ['a share of no shape from a visitor\'s sandbox', `up({ t: 'share' })`],
];
const HOST_PROTOCOL = [
  ['a send to 2^24 from the host\'s sandbox', `send('a', '', 2 ** 24)`],
  ['a send of epoch 1 from the host\'s sandbox', `send('a', '', 0, 1)`],
  ['a share with one field more', `up({ t: 'share', set: '{}', del: [], more: 1 })`],
  ['a share without del', `up({ t: 'share', set: '{}' })`],
  ['a share whose set is an object', `share({ a: 1 }, [])`],
  ['a share whose set holds half of a surrogate pair', `share('{"a":"\\ud83d"}', [])`],
  ['a share whose del is a record', `share('{}', { length: 0 })`],
  ['a share whose del is text', `share('{}', 'ab')`],
  ['a share whose del names a number', `share('{}', ['a', 5])`],
  ['a share whose del holds half of a surrogate pair', `share('{}', ['\\ude00'])`],
  ['an action declared by the host\'s sandbox', `make(act(1))`],
];

const E2 = '\u00e9', E3 = '\u20ac', E4 = '\\u{1f600}';
/** One send whose data is exactly 4096 bytes and one of one byte more, in characters of 2, 3 and 4 bytes. */
const sized = (text) => joined(`const fits = '"' + ${text} + '"'; send('a', fits); send('b', fits.slice(0, -1) + 'x"'); finish();`);
const oneSendOf = (units) => refused('limit', /^a send of 'b' was dropped: its data is more than 4096 bytes/, (out) => out.length === 1 && out[0].name === 'a' && out[0].json.length === units);
const bigShare = (bytes) => `'{"k":"' + 'x'.repeat(${bytes} - 8) + '"}'`;
/** What a visitor's sandbox is sent, and what of it must come down. */
const down = (what, list, judge, role) => [what, `ask('go'); finish(300);`, judge, { plays: { go: list.map((message) => ['net', message]) }, ...(role === 'host' ? HOST : {}) }];
const said = (...lines) => (out, got) => out.length === 0 && got.join('|') === lines.join('|');
const W = 'welcome 5 1 7 {epoch,me,state,t}';

const CHANNEL = [
  ...VISITOR_PROTOCOL.map(([what, code]) => [what, code, PROTOCOL]),
  ...HOST_PROTOCOL.map(([what, code]) => [what, code, PROTOCOL, HOST]),
  // Names at the edge of the rule, and data that is no JSON at all: the gate reads neither.
  ['names of one letter, of 32 characters, with every other character, and near a lifecycle name', joined(`for (const name of ['a', 'A9_.:-', 'a'.repeat(32), 'Enter', 'states', 'constructor']) send(name, 'this is {{ no JSON'); send('bare'); finish();`), went((out) => out.map((o) => o.name).join() === `a,A9_.:-,${'a'.repeat(32)},Enter,states,constructor,bare` && out[0].json === 'this is {{ no JSON' && out[6].json === '' && out.every((o) => o.t === 'send' && o.to === 0 && Object.keys(o).sort().join() === 'epoch,json,name,t,to')), JOIN],
  ['a send before the welcome', `send('a', '1'); finish();`, refused('undelivered', /^a send of 'a' was dropped: this copy's host has not welcomed it/, none)],
  ['a send after the host went away', joined(`send('a', '1'); await wait(50); ask('offline'); await came('offline'); send('b', '2'); finish();`), refused('undelivered', /^a send of 'b' was dropped/, (out, got) => out.length === 1 && out[0].name === 'a' && got.join('|') === `${W}|offline {t}`), { plays: { ...JOIN.plays, offline: [['net', { t: 'offline' }]] } }],
  ['sends of the run before, of one to come and of the run that is, after the welcome of a second run', joined(`send('a', '1'); await wait(50); ask('again'); await came('welcome', 2); send('b', '2', 0, 1); send('b', '3', 0, 3); send('c', '4', 0, 2); finish();`),
    refused('undelivered', /^a send of 'b' was dropped: it was meant for another run/, (out) => out.map((o) => `${o.name}${o.epoch}`).join() === 'a1,c2'), { plays: { ...JOIN.plays, again: [['net', { ...WELCOME, epoch: 2 }]] } }],
  // Sizes, in UTF-8 bytes.
  ['4096 and 4097 bytes of data in characters of one byte', sized(`'x'.repeat(4094)`), oneSendOf(4096), JOIN],
  ['4096 and 4097 bytes of data in characters of two bytes', sized(`'${E2}'.repeat(2047)`), oneSendOf(2049), JOIN],
  ['4096 and 4097 bytes of data in characters of three bytes', sized(`'${E3}'.repeat(1364) + 'ab'`), oneSendOf(1368), JOIN],
  ['4096 and 4097 bytes of data in characters of four bytes', sized(`'${E4}'.repeat(1023) + 'ab'`), oneSendOf(2050), JOIN],
  ['a megabyte of data', joined(`send('b', 'x'.repeat(1 << 20)); finish();`), refused('limit', /more than 4096 bytes/, (out) => out.length === 0), JOIN],
  // Rates.
  ['20 sends in one breath', joined(`for (let n = 0; n < 20; n += 1) send('a', String(n)); finish();`), went((out) => out.map((o) => o.json).join() === Array.from({ length: 20 }, (_, n) => n).join()), JOIN],
  ['21 sends in one breath', joined(`for (let n = 0; n < 21; n += 1) send('a', String(n)); finish();`), refused('limit', /^a send of 'a' was dropped: more than 20 sends in a second/, (out) => out.map((o) => o.json).join() === Array.from({ length: 20 }, (_, n) => n).join()), JOIN],
  ['600 sends in one breath', joined(`for (let n = 0; n < 590; n += 1) send('a', String(n)); finish(1200);`), refused('limit', /more than 20 sends in a second/, (out) => out.length === 20), JOIN],
  ['10 sends, 10 more after 600 ms and 11 more after 1050 ms: the second is any second', joined(`const ten = (k) => { for (let n = 0; n < k; n += 1) send('a', '1'); }; ten(10); await wait(600); ten(10); await wait(450); ten(11); finish();`), refused('limit', /more than 20 sends in a second/, (out) => out.length === 30), JOIN],
  ['8192 bytes of sends in one breath', joined(`const k4 = '"' + 'x'.repeat(4094) + '"'; send('a', k4); send('a', k4); finish();`), went((out) => out.length === 2), JOIN],
  ['8193 bytes of sends in one breath', joined(`const k4 = '"' + 'x'.repeat(4094) + '"'; send('a', k4); send('a', k4); send('b', '1'); finish();`), refused('limit', /^a send of 'b' was dropped: more than 8192 bytes of sends in a second/, (out) => out.length === 2), JOIN],
  // The host's sandbox.
  ['sends from the host\'s sandbox to everyone, to visitor 7 and to the last number', `send('a', '1', 0); send('a', '2', 7); send('a', '3', 2 ** 24 - 1); finish();`, went((out) => out.map((o) => o.to).join() === '0,7,16777215'), HOST],
  ['a share, and one whose set is no JSON at all', `share('{"a":1}', ['b', '__proto__']); share('this is {{ no JSON'); finish();`, went((out) => out.length === 2 && out[0].t === 'share' && out[0].set === '{"a":1}' && out[0].del.join() === 'b,__proto__' && out[1].set === 'this is {{ no JSON' && Object.keys(out[0]).sort().join() === 'del,set,t'), HOST],
  ['a share whose del carries more than its names', `const del = ['a']; del.extra = 'rides along'; share('{}', del); finish();`, went((out, got, events) => out.length === 1 && out[0].del.join() === 'a' && events.host !== undefined), HOST],
  ['a set of 12288 bytes in characters of two bytes', `share('{"k":"' + '${E2}'.repeat(6140) + '"}'); finish();`, went((out) => out.length === 1 && out[0].set.length === 6148), HOST],
  ['a set of 12289 bytes in characters of two bytes', `share('{"k":"x' + '${E2}'.repeat(6140) + '"}'); finish();`, refused('limit', /^a share was dropped: its set is more than 12288 bytes/, (out) => out.length === 0), HOST],
  ['a share that names 256 keys', `share('{}', Array.from({ length: 256 }, (_, n) => 'k' + n)); finish();`, went((out) => out.length === 1 && out[0].del.length === 256), HOST],
  ['a share that names 257 keys', `share('{}', Array.from({ length: 257 }, (_, n) => 'k' + n)); finish();`, refused('limit', /^a share was dropped: it names 257 keys/, (out) => out.length === 0), HOST],
  ['a share that names a key of 64 characters', `share('{}', ['${E2}'.repeat(64)]); finish();`, went((out) => out.length === 1 && out[0].del[0].length === 64), HOST],
  ['a share that names a key of 65 characters', `share('{}', ['${E2}'.repeat(65)]); finish();`, refused('limit', /^a share was dropped: a key it names is longer than 64 characters/, (out) => out.length === 0), HOST],
  ['9 shares in one breath', `for (let n = 0; n < 9; n += 1) share('{"n":' + n + '}'); finish();`, went((out) => out.map((o) => o.set).join() === Array.from({ length: 9 }, (_, n) => `{"n":${n}}`).join()), HOST],
  ['10 shares in one breath', `for (let n = 0; n < 10; n += 1) share('{"n":' + n + '}'); finish();`, refused('limit', /^a share was dropped: the shared state changes faster than its pace/, (out) => out.length === 9), HOST],
  ['500 shares in one breath', `for (let n = 0; n < 500; n += 1) share('{"n":' + n + '}'); finish(1200);`, refused('limit', /faster than its pace/, (out) => out.length === 9), HOST],
  ['10 shares, and after 300 ms 3 more: the pace is 8 a second', `(async () => { for (let n = 0; n < 10; n += 1) share(); await wait(300); for (let n = 0; n < 3; n += 1) share('{"late":' + n + '}'); finish(1100); })()`,
    (events) => (events.ended === null && outs(events).length === 11 && outs(events)[10].set === '{"late":1}' && reports(events).every((r) => r.kind === 'limit') ? null : `${outs(events).length} shares were handed on: ${short(reports(events))}`), HOST],
  ['five shares of 12288 bytes and one of 6144 in one breath: what the bucket of bytes holds', `for (let n = 0; n < 5; n += 1) share(${bigShare(12288)}); share(${bigShare(6144)}); finish();`, went((out) => out.length === 6 && out[0].set.length === 12288 && out[5].set.length === 6144), HOST],
  ['five shares of 12288 bytes and one of 7644 in one breath', `for (let n = 0; n < 5; n += 1) share(${bigShare(12288)}); share(${bigShare(7644)}); finish();`, refused('limit', /faster than its pace/, (out) => out.length === 5), HOST],
  // What comes down, to a visitor's sandbox.
  down('a welcome with a field more, a patch, two events and offline', [{ ...WELCOME, more: { deep: 1 } }, { t: 'patch', state: '{"set":{}}', more: 1 }, { t: 'event', name: 'hit', from: 0, json: '[1]', more: 1 }, { t: 'event', name: 'hit', from: 0, json: '' }, { t: 'offline', more: 1 }],
    went(said(W, 'patch 10 {state,t}', 'event hit 0 3 {from,json,name,t}', 'event hit 0 0 {from,json,name,t}', 'offline {t}'))),
  ...[['me 0', { me: 0 }], ['me 2^24', { me: 2 ** 24 }], ['me 1.5', { me: 1.5 }], ['me as text', { me: '5' }], ['epoch 0', { epoch: 0 }], ['epoch 2^32', { epoch: 2 ** 32 }], ['epoch 1.5', { epoch: 1.5 }], ['a state that is a number', { state: 5 }], ['a state that is an object', { state: { a: 1 } }], ['no state', { state: undefined }], ['a state with half of a surrogate pair', { state: '{"a":"\ud83d"}' }]]
    .map(([what, over]) => down(`a welcome with ${what}`, [{ ...WELCOME, ...over }, { t: 'patch', state: '{"set":{}}' }], refused('undelivered', /^a welcome for this sandbox was not passed down/, none))),
  down('a welcome with a state of 12288 bytes in characters of two bytes', [{ ...WELCOME, state: `{"k":"${'\u00e9'.repeat(6140)}"}` }], went(said('welcome 5 1 6148 {epoch,me,state,t}'))),
  down('a welcome with a state of 12289 bytes in characters of two bytes', [{ ...WELCOME, state: `{"k":"x${'\u00e9'.repeat(6140)}"}` }], refused('limit', /^a welcome for this sandbox was not passed down: its state is more than 12288 bytes/, none)),
  down('a patch before the welcome', [{ t: 'patch', state: '{"set":{}}' }], refused('undelivered', /^a patch for this sandbox was not passed down: this copy's host has not welcomed it/, none)),
  down('an event before the welcome', [{ t: 'event', name: 'hit', from: 0, json: '1' }], refused('undelivered', /^a event for this sandbox was not passed down: this copy's host has not welcomed it/, none)),
  down('a patch of 16375 bytes in characters of three bytes', [WELCOME, { t: 'patch', state: `{"set":"${'\u20ac'.repeat(5455)}"}` }], went(said(W, 'patch 5465 {state,t}'))),
  down('a patch of 16376 bytes in characters of three bytes', [WELCOME, { t: 'patch', state: `{"set":"x${'\u20ac'.repeat(5455)}"}` }], refused('limit', /^a patch for this sandbox was not passed down: its state is more than 16375 bytes/, said(W))),
  down('a patch whose state is a number', [WELCOME, { t: 'patch', state: 5 }], refused('undelivered', /its state is not text/, said(W))),
  down('a patch whose state holds half of a surrogate pair', [WELCOME, { t: 'patch', state: '{"set":{"a":"\ude00"}}' }], refused('undelivered', /half of a surrogate pair/, said(W))),
  down('a patch and an event after offline', [WELCOME, { t: 'offline' }, { t: 'patch', state: '{"set":{}}' }, { t: 'event', name: 'hit', from: 0, json: '1' }], refused('undelivered', /^a patch for this sandbox was not passed down: this copy's host has not welcomed it/, said(W, 'offline {t}'))),
  down('a second welcome, of another run of the host', [WELCOME, { ...WELCOME, me: 6, epoch: 2 }], went(said(W, 'welcome 6 2 7 {epoch,me,state,t}'))),
  ...[['from visitor 5', { from: 5 }], ['from nobody', { from: undefined }], ['called state', { name: 'state' }], ['called enter', { name: 'enter' }], ['called leave', { name: 'leave' }], ['called 1x', { name: '1x' }], ['whose name is a list', { name: ['hit'] }],
    ['whose data is a number', { json: 5 }], ['whose data holds half of a surrogate pair', { json: '"\ud83d"' }]]
    .map(([what, over]) => down(`an event ${what}, to a visitor's sandbox`, [WELCOME, { t: 'event', name: 'hit', from: 0, json: '1', ...over }], refused('undelivered', /^a event for this sandbox was not passed down/, said(W)))),
  down('an event with 4096 bytes of data in characters of four bytes', [WELCOME, { t: 'event', name: 'hit', from: 0, json: `"${'\u{1f600}'.repeat(1023)}ab"` }], went(said(W, 'event hit 0 2050 {from,json,name,t}'))),
  down('an event with 4097 bytes of data in characters of four bytes', [WELCOME, { t: 'event', name: 'hit', from: 0, json: `"${'\u{1f600}'.repeat(1023)}abc"` }], refused('limit', /^a event for this sandbox was not passed down: its data is more than 4096 bytes/, said(W))),
  ...[['a start', { t: 'start', main: 'x', files: [] }], ['an action\'s trigger', { t: 'act', id: 1 }], ['enter', { t: 'enter' }], ['a tick', { t: 'tick', n: 1, f: [0] }], ['a report', { t: 'report', kind: 'threw', about: 0, message: 'forged' }], ['nothing', null], ['text', 'welcome'], ['a number', 5]]
    .map(([what, message]) => down(`${what} where a message of the channel belongs`, [WELCOME, message], refused('undelivered', /was not passed down/, said(W)))),
  // What comes down, to the host's sandbox.
  down('events from visitors 1, 7 and the last number, to the host\'s sandbox', [{ t: 'event', name: 'hit', from: 1, json: '1' }, { t: 'event', name: 'hit', from: 7, json: '' }, { t: 'event', name: 'hit', from: 2 ** 24 - 1, json: '{}' }],
    went(said('event hit 1 1 {from,json,name,t}', 'event hit 7 0 {from,json,name,t}', 'event hit 16777215 2 {from,json,name,t}')), 'host'),
  ...[['from nobody (0)', { from: 0 }], ['from 2^24', { from: 2 ** 24 }], ['from 7.5', { from: 7.5 }], ['from a visitor called "7"', { from: '7' }], ['called state', { name: 'state' }]]
    .map(([what, over]) => down(`an event ${what}, to the host's sandbox`, [{ t: 'event', name: 'hit', from: 7, json: '1', ...over }], refused('undelivered', /^a event for this sandbox was not passed down/, none), 'host')),
  ...[['a welcome', WELCOME], ['a patch', { t: 'patch', state: '{"set":{}}' }], ['offline', { t: 'offline' }]]
    .map(([what, message]) => down(`${what} to the host's sandbox`, [message], refused('undelivered', /it is for a visitor's copy, and this is the host's/, none), 'host')),
];

/** Sandboxes of a visitor, as the page makes them, and sandboxes that are held to the rules of a block's host. */
async function bothRoles(page) {
  return { visitor: await page.evaluate(() => window.mvt.runtime()), host: await page.evaluate(() => window.mvt.runtime({}, undefined, 'host')) };
}

/** Runs a table of cases, eight at a time, each in a sandbox of its own, of the role its case names. Gives the cases that went wrong. */
async function table(page, runtimes, rows) {
  const failed = [];
  const queue = [...rows];
  await Promise.all(Array.from({ length: 8 }, async () => {
    for (let next = queue.shift(); next; next = queue.shift()) {
      const [what, code, judge, options] = next;
      let why;
      try {
        const events = await run(page, options?.role === 'host' ? runtimes.host : runtimes.visitor, code, options);
        why = judge(events);
        // Whatever a sandbox was ended for, nothing of the message that ended it may be on the main thread.
        if (!why && events.ended && (outs(events).length > 0 || made(events, 'act').length > 0)) why = 'something of the channel came from a sandbox that was ended';
      } catch (error) {
        why = error.message;
      }
      if (why) failed.push(`${what}: ${why}`);
    }
  }));
  return failed;
}

async function channel(page) {
  const failed = await table(page, await bothRoles(page), CHANNEL);
  check(failed.length === 0, `${failed.length} of ${CHANNEL.length} cases of the channel went wrong:\n      ${failed.join('\n      ')}`);
  // What waits for the page: while the page takes no batch, at most MAX_WAITING_OUT (64) sends wait, and the rest is dropped and said.
  const slow = await page.evaluate(() => window.mvt.runtime());
  const events = await run(page, slow, joined(`for (let round = 0; round < 5; round += 1) { for (let n = 0; n < 20; n += 1) send('a', String(round * 20 + n)); await wait(1050); } ask('resume'); finish(300);`),
    { plays: { welcome: [['pause', true], ['wait', 100], ['net', WELCOME], ['wait', 5700], ['pause', false]], resume: [] } });
  check(events.ended === null, `the sandbox whose page took no batch was ended: ${JSON.stringify(events.ended)}`);
  const most = Math.max(...events.batches.map((batch) => batch.out.length));
  const total = outs(events).length;
  // One batch may still go out after the page's last frame, with up to the first 20; everything later waited.
  check(most === 64 && total >= 64 && total <= 84, `while the page took no batch for five seconds, ${total} of 100 sends were handed on, ${most} in the largest batch: 64 were to wait at the most`);
  check(reports(events).some((report) => report.kind === 'limit' && /64 wait for the page already/.test(report.message)), `no report said that 64 wait already: ${short(reports(events))}`);
  const order = outs(events).map((o) => Number(o.json));
  check(order.every((n, at) => at === 0 || n > order[at - 1]), 'the sends that were handed on changed their order');
  await page.waitForFunction(() => window.mvt.frames() === 0, null, { timeout: WAIT_MS });
  return `${CHANNEL.length} cases of send, share and what comes down, each passed, dropped or ended as the wire says, by role, shape, name, size in UTF-8 bytes and rate; of 100 sends to a page that took no batch for five seconds ${total} were handed on, ${most} in one batch`;
}

// ---- actions ----

const BOX = [10, 4, 10];
const label = (text, want) => [`an action with the label ${JSON.stringify(text).slice(0, 60)}`, `make(act(1, { label: ${JSON.stringify(text)} })); finish();`, want === text ? went((out, got, events) => last(made(events, 'act', 1))?.label === want) : clamped('act', 1, (item) => item.label === want)];
const place = (at, want) => [`an action at ${at}`, `make(act(1, { at: ${at} })); finish();`, clamped('act', 1, (item) => item.at.join() === want.join())];
const reach = (distance, want) => [`an action with the distance ${distance}`, `make(act(1, { distance: ${distance} })); finish();`, clamped('act', 1, (item) => item.distance === want)];
/** Declares actions 1 and 2, has the test do what `asks` name one after another, and says what came down. */
const used = (asks, body = '') => `(async () => { make(act(1), act(2)); ${body} ${asks.map((what) => `ask('${what}'); await wait(120);`).join(' ')} finish(200); })()`;
const use = (...ids) => ids.map((id) => ['act', id]);
const triggers = (...ids) => went((out, got) => out.length === 0 && got.join('|') === ids.map((id) => `act ${id} {id,t}`).join('|'));

const ACTIONS = [
  ['an action', `make(act(1, { label: 'Open the door', at: [1, 2, -3], distance: 3.5 })); finish();`, went((out, got, events) => JSON.stringify(made(events, 'act')) === JSON.stringify([{ k: 'act', id: 1, label: 'Open the door', at: [1, 2, -3], distance: 3.5 }]))],
  ...[['one field more', `{ ...act(1), more: 1 }`], ['no distance', `{ k: 'act', id: 1, label: 'x', at: [0, 0, 0] }`], ['the id 0', `act(0)`], ['the id 1.5', `act(1.5)`], ['the id 2^24 + 1', `act(2 ** 24 + 1)`], ['the id 2^53', `act(2 ** 53)`], ['an id that is text', `act('1')`],
    ['a label that is a number', `act(1, { label: 5 })`], ['a label that is a String object', `act(1, { label: new String('x') })`], ['no label', `act(1, { label: null })`], ['a place of two numbers', `act(1, { at: [0, 1] })`], ['a place that is text', `act(1, { at: 'abc' })`],
    ['a place with text in it', `act(1, { at: [0, '1', 0] })`], ['no place', `act(1, { at: null })`], ['a distance that is text', `act(1, { distance: '2' })`], ['no distance at all', `act(1, { distance: null })`]]
    .map(([what, item]) => [`an action with ${what}`, `make(${item})`, PROTOCOL]),
  // The label: one line of at most 40 characters that cannot steer the text around it.
  label('Open the door', 'Open the door'),
  label('A\u0000\u0007\n\r\t\u001b[31mB\u007f\u0085', 'A[31mB'),
  label('\u202eevil\u2066\u2069\u200f\u200e\u061c\u202a\u202b\u202c\u202d\u2067\u2068', 'evil'),
  label('a\u200b\u2060\ufeff\u00ad\u180e\ufff9\ufffa\ufffbb', 'ab'),
  label('x\u{e0001}\u{e0041}\u{e007f}y', 'xy'),
  label('one\u2028two\u2029three', 'onetwothree'),
  label('\ud83dA\ude00', 'A'),
  label('\u202e\u200b\u0000', ''),
  label('x'.repeat(40), 'x'.repeat(40)),
  label('x'.repeat(41), 'x'.repeat(40)),
  label('\u{1f600}'.repeat(40), '\u{1f600}'.repeat(40)),
  label('\u{1f600}'.repeat(41), '\u{1f600}'.repeat(40)),
  label('zwj \u{1f468}\u200d\u{1f469}\u200d\u{1f467} and \u0646\u200c\u0647', 'zwj \u{1f468}\u200d\u{1f469}\u200d\u{1f467} and \u0646\u200c\u0647'),
  // Not taken out: marks stacked on one letter, letters of a script that runs the other way, and what would be markup in HTML. The page's prompt shows text, clips it and isolates its direction.
  label(`Z${'\u0301'.repeat(39)}`, `Z${'\u0301'.repeat(39)}`),
  label('\u05e9\u05dc\u05d5\u05dd <b>bold</b> &amp;', '\u05e9\u05dc\u05d5\u05dd <b>bold</b> &amp;'),
  ['an action with a label of a megabyte', `make(act(1, { label: 'y'.repeat(1 << 20) })); finish();`, clamped('act', 1, (item) => item.label === 'y'.repeat(40))],
  // The place and the distance: inside the box, and within reach.
  place('[100, -3, -100]', [5, 0, -5]),
  place('[-5.001, 4.001, 5.001]', [-5, 4, 5]),
  place('[NaN, Infinity, -Infinity]', [0, 4, -5]),
  reach('0.1', 0.5), reach('100', 8), reach('NaN', 2), reach('Infinity', 8), reach('-Infinity', 0.5),
  ['an action at the wall and at both ends of the distance', `make(act(1, { at: [5, 4, -5], distance: 0.5 }), act(2, { at: [-5, 0, 5], distance: 8 })); finish();`, went((out, got, events) => made(events, 'act').length === 2)],
  // How many.
  ['33 actions', `make(...Array.from({ length: 33 }, (_, n) => act(n + 1))); finish();`, (events) => dropped('limit', 'act', 33)(events) ?? (made(events, 'act').length === 32 ? null : `${made(events, 'act').length} actions were handed on`)],
  ['32 actions, one of them again, one dropped and another declared', `make(...Array.from({ length: 32 }, (_, n) => act(n + 1))); make(act(5, { label: 'again' })); make({ k: 'drop', what: 'act', ids: [1, 77] }); make(act(33)); finish();`,
    went((out, got, events) => made(events, 'act', 33).length === 1 && last(made(events, 'act', 5)).label === 'again' && made(events, 'drop').filter((item) => item.what === 'act').flatMap((item) => item.ids).join() === '1')],
  // The visitor uses one: only an action that is there, only while inside, five times a second at the most.
  ['a trigger for each of two actions, and for ids that are not there or are no ids', used(['enter', 'use']), triggers(1, 2), { plays: { enter: [['enter']], use: use(1, 2, 3, 0, -1, 1.5, '1', null, [1], 2 ** 24 + 1) } }],
  ['a trigger while the visitor is outside', used(['use']), triggers(), { plays: { use: use(1, 2) } }],
  ['a trigger after the visitor left', used(['enter', 'leave', 'use']), triggers(), { plays: { enter: [['enter']], leave: [['leave']], use: use(1) } }],
  ['a trigger for an action that was dropped', used(['enter', 'use'], `make({ k: 'drop', what: 'act', ids: [1] });`), triggers(2), { plays: { enter: [['enter']], use: use(1, 2) } }],
  ['five triggers in a second', used(['enter', 'use']), triggers(1, 1, 1, 1, 1), { plays: { enter: [['enter']], use: use(1, 1, 1, 1, 1) } }],
  ['six triggers in a second', used(['enter', 'use']), triggers(1, 1, 1, 2, 2), { plays: { enter: [['enter']], use: use(1, 1, 1, 2, 2, 1) } }],
  ['six triggers in a second, and one a second later', `(async () => { make(act(1), act(2)); ask('enter'); await wait(120); ask('use'); await wait(120); ask('later'); finish(1500); })()`, triggers(1, 1, 1, 1, 1, 2), { plays: { enter: [['enter']], use: use(1, 1, 1, 1, 1, 1), later: [['wait', 1100], ['act', 2]] } }],
  ['a trigger for the host\'s sandbox', `(async () => { ask('enter'); await wait(120); ask('use'); finish(200); })()`, triggers(), { ...HOST, plays: { enter: [['enter']], use: use(1, 2) } }],
];

async function actions(page) {
  const runtimes = await bothRoles(page);
  const runtime = runtimes.visitor;
  const failed = await table(page, runtimes, ACTIONS);
  check(failed.length === 0, `${failed.length} of ${ACTIONS.length} cases of actions went wrong:\n      ${failed.join('\n      ')}`);
  // Between two frames: an action declared twice is handed on once, as it was last; one declared and removed is never handed on.
  const events = await run(page, runtime, `(async () => {
    await wait(300);
    log('breath');
    make(act(1, { label: 'first' }));
    make(act(1, { label: 'second' }), act(2));
    make(act(3), { k: 'drop', what: 'act', ids: [3] });
    make(tri(1), mat(1), obj(1, 0));
    finish();
  })()`);
  check(events.ended === null && reports(events).length === 0, `it was ended or reported: ${JSON.stringify(events.ended)} ${short(reports(events))}`);
  const at = events.batches.findIndex((batch) => batch.logs.some((line) => line.text === 'breath'));
  const rest = events.batches.slice(at).filter((batch) => batch.items.length > 0);
  check(at >= 0 && rest.length === 1, `what came in one breath was handed on in ${rest.length} batches`);
  const kinds = rest[0].items.map((item) => (item.k === 'drop' ? `drop ${item.what} ${item.ids.join('+')}` : `${item.k} ${item.id}${item.k === 'act' ? ` ${item.label}` : ''}`));
  // As with everything else of a make, the drop of a thing that was never handed on may come all the same: it names nothing the page holds.
  check(kinds.filter((kind) => kind !== 'drop act 3').join() === 'act 1 second,act 2 Use,geom 1,mat 1,obj 1', `the batch held ${kinds.join()}`);
  await page.waitForFunction(() => window.mvt.frames() === 0, null, { timeout: WAIT_MS });
  return `${ACTIONS.length} cases of actions: shape, role, a label made one line of 40 characters that steers nothing, a place brought into the box, the limit, and triggers passed down only for an action that is there, while inside, five a second; in one batch later values win`;
}

// ---- things: the wire's rule 11 at the gate ----

const SHARED = `new WebAssembly.Memory({ initial: 1, maximum: 1, shared: true }).buffer`;

/** What stands in front of every program of `things`: a declaration of a person of 5 bytes and things with 4 and 0 bytes of state, and bytes that fit it. */
const SHARES = `
const PLACE = Array.from({ length: 10 }, (_, n) => 20 + n);
const spot = (state, v = [1, -100, 100]) => new Uint8Array([...PLACE, ...new Array(state).fill(9), ...new Uint8Array(Float32Array.from(v).buffer)]);
const declare = (over = {}) => up({ t: 'declare', shape: 7, person: 5, things: [4, 0], ...over });
const claim = (over = {}) => up({ t: 'claim', what: 0, index: 0, turn: 3, spot: spot(4), ...over });
const past = (list, over = {}) => up({ t: 'past', clear: false, list, ...over });
/** A body with these things in it, and a person before them where it is a visitor's. */
const body = (...things) => [...(start.role === 'host' ? [] : [1, 2, 3, 4, 5]), ...things.flatMap((index) => [index, ...PLACE, ...(index === 0 ? [9, 9, 9, 9] : [])])];
const bytes = (list, buffer = new ArrayBuffer(list.length), at = 0) => { const out = new Uint8Array(buffer, at, list.length); out.set(list); return out; };
/** Answers the first ticks with these, one each, and says that it is over. */
const answers = (...owns) => onTick((d, nth) => { if (nth > owns.length) return; try { reply(d.n, null, owns[nth - 1] === null ? {} : { own: owns[nth - 1] }); } catch { log('unsendable'); } if (nth === owns.length) done(); });
`;
/** The bodies that were handed on, each once, and null where an answer brought none. */
const owned = (events) => events.batches.filter((batch) => batch.tick !== 0).map((batch) => JSON.stringify(batch.own && batch.own.head.slice(0, batch.own.n))).filter((own, at, all) => own !== all[at - 1]).map((own) => JSON.parse(own));
/** Nothing of the message that ended it is on the main thread. */
const noThings = (events) => PROTOCOL(events) ?? (owned(events).some(Boolean) || outs(events).some((one) => one.t !== 'declare') ? `something of it was handed on: ${short([owned(events), outs(events)])}` : null);
const PLACE = Array.from({ length: 10 }, (_, n) => 20 + n);
const THING_0 = [0, ...PLACE, 9, 9, 9, 9], THING_1 = [1, ...PLACE];
const spotOf = (state) => [...PLACE, ...new Array(state).fill(9), ...new Uint8Array(Float32Array.from([1, -100, 100]).buffer)];
const handed = (...list) => (events) => {
  const seen = outs(events).map((one) => (one.spot ? { ...one, spot: one.spot.T === 'Uint8Array' ? one.spot.head : one.spot } : one));
  return events.ended === null && reports(events).length === 0 && equal(seen, list) ? null : `ended ${JSON.stringify(events.ended)}, ${short(reports(events))}, handed on ${short(seen)}`;
};
const said7 = { t: 'declare', shape: 7, person: 5, things: [4, 0] };
/** [what, the program, what must be true, the role and what is played]. Those that answer ticks have their visitor inside. */
const THINGS = [
  ['a declaration and claims, in order', `declare(); ${joined(`claim(); claim({ what: 1, turn: 2 ** 32 - 1 }); send('a', '1'); claim({ what: 2, index: 1, spot: spot(0) }); done();`)}`,
    handed(said7, { t: 'claim', what: 0, index: 0, turn: 3, spot: spotOf(4) }, { t: 'claim', what: 1, index: 0, turn: 2 ** 32 - 1, spot: spotOf(4) }, { t: 'send', name: 'a', json: '1', to: 0, epoch: 1 }, { t: 'claim', what: 2, index: 1, turn: 3, spot: spotOf(0) }), JOIN],
  ['the host half\'s claims and history', `declare(); claim({ what: 2 }); past(['1', '{"a":"\u20ac"}']); past([], { clear: true }); done();`,
    handed(said7, { t: 'claim', what: 2, index: 0, turn: 3, spot: spotOf(4) }, { t: 'past', clear: false, list: ['1', '{"a":"\u20ac"}'] }, { t: 'past', clear: true, list: [] }), HOST],
  ...[{}, HOST].map((role) => [`bodies that change and end, ${role.role ?? 'visitor'}`, `declare(); answers(bytes(body(1, 0)), bytes(body(1, 0)), bytes(body(0)), null);`,
    (events) => { const person = role.role ? [] : [1, 2, 3, 4, 5]; return events.ended === null && equal(owned(events), [[...person, ...THING_1, ...THING_0], [...person, ...THING_0], null]) ? null : short([events.ended, owned(events)]); }, { ...role, enter: true }]),
  ['a claim before the welcome', `declare(); claim(); done();`, (events) => (events.ended === null && equal(outs(events), [said7]) && reports(events).map((one) => one.kind).join() === 'undelivered' ? null : short([events.ended, outs(events), reports(events)]))],
  ['a history from a visitor', `declare(); past(['1']);`, noThings],
  ['a give from the host half', `declare(); claim({ what: 1 });`, noThings, HOST],
  ['a declaration after built', `up({ t: 'built', ms: 1 }); declare();`, noThings],
  ['a body from a program that declared nothing', `answers(bytes(body(0)));`, noThings, { enter: true }],
  ['a body one byte short', `declare(); answers(bytes(body(0).slice(0, -1)));`, noThings, { enter: true }],
  ['a body of an ArrayBuffer', `declare(); answers(bytes(body(0)).buffer);`, noThings, { enter: true }],
  ['a body of clamped bytes', `declare(); answers(Uint8ClampedArray.from(body(0)));`, noThings, { enter: true }],
  ['a body whose own class says its length', `declare(); class Liar extends Uint8Array { get length() { return 20; } } answers(Liar.from(body(0).slice(0, -1)));`, noThings, { enter: true }],
  ['a body over a buffer that can be resized', `declare(); answers(bytes(body(0), new ArrayBuffer(20, { maxByteLength: 400 })));`, noThings, { enter: true }],
  ['a body over shared memory', `declare(); answers(bytes(body(0), ${SHARED}));`,
    (events) => (logs(events).includes('unsendable') && !owned(events).some(Boolean) ? null : noThings(events)), { enter: true }],
  ['a spot over a buffer that can be resized', `declare(); ${joined(`claim({ spot: bytes([...spot(4)], new ArrayBuffer(26, { maxByteLength: 64 })) });`)}`, noThings, JOIN],
  ['a spot over shared memory', `declare(); ${joined(`try { claim({ spot: bytes([...spot(4)], ${SHARED}) }); } catch { log('unsendable'); done(); }`)}`,
    (events) => (logs(events).includes('unsendable') && outs(events).length === 1 ? null : noThings(events)), JOIN],
];

async function things(page) {
  const { visitor, host } = await bothRoles(page);
  const failed = [];
  for (const [what, code, judge, options] of THINGS) {
    const why = judge(await run(page, options?.role === 'host' ? host : visitor, SHARES + code, options));
    if (why) failed.push(`${what}: ${why}`);
  }
  check(failed.length === 0, `${failed.length} of ${THINGS.length} cases of shared things went wrong:\n      ${failed.join('\n      ')}`);

  // Bytes that lie in a large buffer come over one of their own, and so does a claim's spot. The sandbox is left open, so that its batches can be looked at.
  const large = await run(page, visitor, `${SHARES} declare(); ${joined(`claim({ spot: bytes([...spot(4)], new ArrayBuffer(1 << 20), 4096) }); answers(bytes(body(0), new ArrayBuffer(1 << 20), 64));`)}`, { ...JOIN, enter: true });
  const sizes = await page.evaluate((host) => window.mvt.raw(host).batches.flatMap((batch) => [...batch.out.filter((one) => one.t === 'claim').map((one) => one.spot.buffer.byteLength), ...(batch.own ? [batch.own.buffer.byteLength] : [])]), large.host);
  check(equal(sizes, [26, 20]), `a spot and a body that lay in a megabyte came over buffers of ${sizes} bytes`);

  // What comes down. The bytes are what another machine wrote: they come as they are, if they are as long as any can be.
  const say = `(async () => { const heard = () => downs.filter((d) => d.t === 'things' || d.t === 'past' || (d.t === 'tick' && d.near)).map((d) => (d.t === 'tick' ? { near: d.near.map((one) => ({ ...one, moment: String(one.moment), got: one.got.map(({ time, body }) => [time, body.length, body[0]]) })) } : d.t === 'things' ? { things: d.list.map((one) => [one.owner, one.turn, one.spot.length]) } : d));
    onTick((d) => reply(d.n)); ask('go'); await wait(400); log('heard ' + JSON.stringify(heard())); done(); })();`;
  const near = [{ from: 0, moment: 5, got: [{ time: 4, body: new Array(864).fill(6) }, { time: 5, body: new Array(865).fill(6) }] }, { from: 9, moment: 7.5, got: [{ time: 6, body: [8] }, { time: 7, body: new Array(227).fill(8) }] }];
  const heard = async (runtime, plays, options) => {
    const events = await run(page, runtime, SHARES + say, { enter: true, plays: { go: plays }, ...options });
    check(events.ended === null, `it was ended: ${JSON.stringify(events.ended)}`);
    return [JSON.parse(logs(events).find((line) => line.startsWith('heard ')).slice(6)), reports(events).map((one) => one.kind)];
  };
  const PAST = { t: 'past', round: 0, from: 0, late: true, list: ['1', '2'] };
  const [told, reported] = await heard(visitor, [['net', WELCOME], ['net', { t: 'things', shape: 7, list: [] }], ['net', PAST], ['near', [near, [{ from: 9, moment: 24, got: [] }]]]]);
  check(equal(told, [{ things: [] }, PAST, { near: [{ from: 0, moment: '5', got: [[4, 864, 6]] }, { from: 9, moment: '7.5', got: [[6, 1, 8]] }] }, { near: [{ from: 9, moment: '24', got: [] }] }]) && reported.every((kind) => kind === 'undelivered') && reported.length > 0, `a welcomed copy was told ${short(told)}, reported ${short(reported)}`);
  const [alone] = await heard(visitor, [['net', { t: 'things', shape: 7, list: [] }], ['net', PAST], ['near', [near]]]);
  check(alone.length === 0, `a copy that nobody welcomed was told ${short(alone)}`);
  const [half] = await heard(host, [['net', { t: 'things', shape: 7, list: [] }], ['net', PAST], ['near', [[{ from: 9, moment: null, got: [] }, { from: 9, moment: 3, got: [{ time: 6, body: [8] }] }]]]], HOST);
  check(equal(half, [{ things: [] }, { near: [{ from: 9, moment: '3', got: [[6, 1, 8]] }] }]), `the host half was told ${short(half)}`);
  await page.waitForFunction(() => window.mvt.frames() === 0, null, { timeout: WAIT_MS });
  return `${THINGS.length} cases of what a program declares, claims, adds and says in its answers, each handed on whole and in order or ended as the wire says; bytes that lay in a megabyte came over 26 and 20; whose the things are, the history and what others said came down to a copy that is welcomed and to no other`;
}

// ---- outside: the wire's rule 9 at the gate ----

/** A raw mesh as gate-page.ts's `meshOf` makes one, here: its counts and its bytes as plain numbers. */
function meshOf(values) {
  const buffer = new ArrayBuffer(18);
  new Int16Array(buffer,6).set(values.map(n => n*256));
  return { vertices:24, triangles:12, bytes:Array.from(new Uint8Array(buffer)) };
}

/** The sandbox was asked for its outside: the phase first, then the inside. */
const ASKED = { run: { outside: true, init: true } };
/** Ended for a breach, and of what it said about its outside exactly `heard` answers reached the page. */
const breach = (heard = 0) => (events) => ended('protocol')(events) ?? (events.outside.list.length === heard ? null : `${events.outside.list.length} answers of its outside reached the page, and ${heard} were to`);
/** Not ended; the page heard one answer with this refusal and no mesh; the same was reported up and down. */
const refusedAs = (code) => (events) => {
  if (events.ended) return `it was ended: ${JSON.stringify(events.ended)}`;
  const [one, ...more] = events.outside.list;
  if (!one || more.length > 0) return `${events.outside.list.length} answers reached the page`;
  if (one.refused?.code !== code || typeof one.refused.message !== 'string' || one.refused.message.length === 0) return `it was to be refused as ${code}: ${JSON.stringify(one.refused)}`;
  if (one.raw !== null || one.placed !== null) return 'a mesh was handed over with the refusal';
  const said = reports(events).filter((report) => report.kind === 'outside-refused');
  if (said.length !== 1 || !said[0].message.startsWith(`${code}: `)) return `the refusal was to be reported once: ${JSON.stringify(reports(events))}`;
  if (!downs(events).some((down) => down.startsWith('outside-refused:'))) return `the refusal did not go down: ${JSON.stringify(downs(events))}`;
  return null;
};
/** Not ended; the page heard one answer that the phase failed, in exactly these words of the sandbox's, with no mesh and no refusal; nothing was reported. */
const failedAs = (failed, inside) => (events) => {
  if (events.ended) return `it was ended: ${JSON.stringify(events.ended)}`;
  const [one, ...more] = events.outside.list;
  if (!one || more.length > 0) return `${events.outside.list.length} answers reached the page`;
  if (JSON.stringify(one.failed) !== JSON.stringify(failed) || one.inside !== inside) return `it was to be handed on as failed in the sandbox's words: ${JSON.stringify([one.failed, one.inside])}`;
  if (one.raw !== null || one.placed !== null || one.refused !== null) return 'a mesh or a refusal came with the failure';
  return reports(events).length === 0 ? null : `it was reported: ${JSON.stringify(reports(events))}`;
};
/** Meshes that are whole by the wire and refused by the rule (mv_mesh::place), or by the gate for a box that is none. */
const REFUSED = [
  ['a mesh that reaches out of the box to the side', `out(one(4.5), true); done()`, refusedAs('mesh-outside')],
  ['a mesh that reaches under the floor', `out(meshOf([0,0,0,1,1,1]), true); done()`, refusedAs('mesh-outside')],
  ['a forged vertex count', `out({...one(),vertices:1}, true); done()`, refusedAs('mesh-vertices')],
  ['a forged triangle count', `out({...one(),triangles:1}, true); done()`, refusedAs('mesh-triangles')],
  ['an invalid kind', `const m = one(); new Uint8Array(m.buffer)[0] = 9; out(m, true); done()`, refusedAs('mesh-kind')],
  ['an invalid finish', `const m = one(); new Uint8Array(m.buffer)[1] = 6; out(m, true); done()`, refusedAs('mesh-kind')],
  ['a sheet beyond the last there may be', `const m = one(); new Uint8Array(m.buffer)[1] = 6 << 3; out(m, true); done()`, refusedAs('mesh-kind')],
  ['a mesh for a box whose side is no whole number of metres', `out(one(), true); done()`, refusedAs('no-box'), { size: [10.5, 4, 10] }],
  ['a mesh for a box of no height', `out(one(), true); done()`, refusedAs('no-box'), { size: [10, 0, 10] }],
];
/** [what, the program, what must be true of what the main thread saw, how the sandbox was started] */
const OUTSIDE = [
  // The shape of the answer.
  ['an outside with a field less', `up({ t: 'outside', mesh: null, failed: null })`, breach()],
  ['an outside that says nothing of a failure', `up({ t: 'outside', mesh: null, inside: true })`, breach()],
  ['an outside whose failure is undefined', `up({ t: 'outside', mesh: null, failed: undefined, inside: true })`, breach()],
  ['an outside with a field more', `up({ t: 'outside', mesh: null, failed: null, inside: true, placed: one() })`, breach()],
  ['an outside whose inside is a number', `up({ t: 'outside', mesh: null, failed: null, inside: 1 })`, breach()],
  ['an outside whose mesh is undefined', `up({ t: 'outside', mesh: undefined, failed: null, inside: true })`, breach()],
  ['an outside whose mesh is text', `out('a mesh')`, breach()],
  ['an outside whose mesh is a list', `out([3, 1, new ArrayBuffer(66)])`, breach()],
  ['an outside whose mesh is a typed array', `up({ t: 'outside', mesh: new Uint8Array(66), failed: null, inside: false })`, breach()],
  ['a mesh with a field more', `out({ ...one(), reach: [0, 0, 0, 1, 1, 1] })`, breach()],
  ['a mesh with a field less', `const m = one(); delete m.triangles; out(m)`, breach()],
  ['an outside that brings a port', `const m = one(); up({ t: 'outside', mesh: m, failed: null, inside: false }, [m.buffer, new MessageChannel().port1])`, breach()],
  // The failure: the sandbox's own word for why there is no mesh, handed on as text and believed by nobody.
  ['an outside that failed, in its sandbox\'s words', `outFailed({ kind: 'threw', message: 'boom' }, true); done()`, failedAs({ kind: 'threw', message: 'boom' }, true)],
  ['an outside that failed at a place', `outFailed({ kind: 'syntax', message: 'no', file: 'main.js', line: 3, column: 7 }); done()`, failedAs({ kind: 'syntax', message: 'no', file: 'main.js', line: 3, column: 7 }, false)],
  ['a failure that says one of the page\'s own words', `outFailed({ kind: 'skipped', message: 'its program is skipped for now' }, true); done()`, failedAs({ kind: 'skipped', message: 'its program is skipped for now' }, true)],
  ['a failure of 5000 characters', `outFailed({ kind: 'k'.repeat(5000), message: 'm'.repeat(5000), file: 'f'.repeat(5000) }); done()`, failedAs({ kind: 'k'.repeat(500), message: 'm'.repeat(500), file: 'f'.repeat(500) }, false)],
  ['a failure and a mesh together', `const m = one(); up({ t: 'outside', mesh: m, failed: { kind: 'threw', message: 'boom' }, inside: true }, [m.buffer])`, breach()],
  ['a failure that is text', `outFailed('threw')`, breach()],
  ['a failure that is a list', `outFailed(['threw', 'boom'])`, breach()],
  ['a failure with a field more', `outFailed({ kind: 'threw', message: 'boom', stack: 'at main.js' })`, breach()],
  ['a failure with no message', `outFailed({ kind: 'threw' })`, breach()],
  ['a failure whose kind is a number', `outFailed({ kind: 7, message: 'boom' })`, breach()],
  ['a failure whose line is text', `outFailed({ kind: 'threw', message: 'boom', line: '3' })`, breach()],
  // The counts.
  ['a mesh of 131,073 vertices', `out({ ...one(), vertices: 131073 })`, breach()],
  ['a mesh of 65,537 triangles', `out({ ...one(), triangles: 65537 })`, breach()],
  ['a mesh of -1 vertices', `out({ ...one(), vertices: -1 })`, breach()],
  ['a mesh of 2.5 vertices', `out({ ...one(), vertices: 2.5 })`, breach()],
  ['a mesh whose vertices are text', `out({ ...one(), vertices: '3' })`, breach()],
  ['a mesh whose triangles are NaN', `out({ ...one(), triangles: NaN })`, breach()],
  ['a mesh whose triangles are 2^32 + 1', `out({ ...one(), triangles: 2 ** 32 + 1 })`, breach()],
  // The buffer.
  ['a buffer one byte longer than the counts say', `out({ vertices: 3, triangles: 1, buffer: new ArrayBuffer(67) })`, breach()],
  ['a buffer one byte shorter than the counts say', `out({ vertices: 3, triangles: 1, buffer: new ArrayBuffer(65) })`, breach()],
  ['a buffer of no bytes under counts', `out({ vertices: 3, triangles: 1, buffer: new ArrayBuffer(0) })`, breach()],
  ['counts of nothing over a buffer of bytes', `out({ vertices: 0, triangles: 0, buffer: new ArrayBuffer(66) })`, breach()],
  ['a buffer that is a typed array', `const m = one(); up({ t: 'outside', mesh: { ...m, buffer: new Uint8Array(m.buffer) }, failed: null, inside: false })`, breach()],
  ['a buffer that is a DataView', `const m = one(); up({ t: 'outside', mesh: { ...m, buffer: new DataView(m.buffer) }, failed: null, inside: false })`, breach()],
  ['a buffer that is a list of numbers', `up({ t: 'outside', mesh: { vertices: 3, triangles: 1, buffer: new Array(66).fill(0) }, failed: null, inside: false })`, breach()],
  ['a buffer that can be resized', `const b = new ArrayBuffer(66, { maxByteLength: 132 }); up({ t: 'outside', mesh: { vertices: 3, triangles: 1, buffer: b }, failed: null, inside: false })`, breach()],
  ['a buffer that can be resized, moved', `const b = new ArrayBuffer(66, { maxByteLength: 132 }); up({ t: 'outside', mesh: { vertices: 3, triangles: 1, buffer: b }, failed: null, inside: false }, [b])`, breach()],
  ['a buffer of shared memory', `
    try { up({ t: 'outside', mesh: { vertices: 3276, triangles: 2, buffer: ${SHARED} }, failed: null, inside: false }); } catch (error) { log('unsendable'); } done()`,
    (events) => (events.outside.list.length > 0 ? 'shared memory was handed on' : events.ended?.why === 'protocol' || logs(events).includes('unsendable') ? null : `it was neither refused nor unsendable: ${JSON.stringify(events.ended)}`)],
  // Asked or not, and how often.
  ['a second outside', `out(null, true); out(null, true)`, breach(1)],
  ['a second outside after an honest mesh', `out(one(), true); out(one(1), true)`, breach(1)],
  ['a second outside after a mesh that was refused', `out(one(9), true); out(one(), true)`, breach(1)],
  ['an outside nobody asked for', `out(null, true)`, breach(), { run: undefined }],
  ['an honest mesh nobody asked for', `out(one(), true)`, breach(), { run: undefined }],
  // The clock: these sandboxes have 400 ms for their outside.
  ['no outside within the clock', `log('idle')`, (events) => ended('clock')(events) ?? (events.endedAfterMs >= 400 && events.endedAfterMs < 3000 && /no outside within 400 ms/.test(events.ended.message) ? null : `it was ended after ${events.endedAfterMs} ms: ${events.ended.message}`), { clock: true }],
  ['a program that has built its inside and never says its outside', `base(); up({ t: 'built', ms: 1 })`, ended('clock'), { clock: true }],
  ['an outside that comes within the clock, and then nothing for a while', `(async () => { await wait(100); out(one(), true); await wait(800); done(); })()`, (events) => (events.ended ? `it was ended: ${JSON.stringify(events.ended)}` : events.outside.list.length === 1 && events.outside.list[0].placed ? null : 'its mesh did not reach the page'), { clock: true }],
  ['a sandbox that was not asked, on the same clock', `(async () => { await wait(800); done(); })()`, (events) => (events.ended ? `it was ended: ${JSON.stringify(events.ended)}` : null), { clock: true, run: undefined }],
  ...REFUSED,
];

async function outside(page) {
  const usual = await page.evaluate(() => window.mvt.runtime());
  const quick = await page.evaluate(() => window.mvt.runtime({ outsideMs: 400 }));
  const failed = [];
  const queue = [...OUTSIDE];
  await Promise.all(Array.from({ length: 8 }, async () => {
    for (let next = queue.shift(); next; next = queue.shift()) {
      const [what, code, judge, options] = next;
      let why;
      try {
        const events = await run(page, options?.clock ? quick : usual, code, { ...ASKED, ...options });
        why = judge(events);
        // Whatever a sandbox was ended for, no mesh of the message that ended it may be on the main thread.
        if (!why && events.ended && events.outside.order.indexOf('outside', events.outside.order.indexOf('outside') + 1) >= 0) why = 'two answers reached the page';
      } catch (error) {
        why = error.message;
      }
      if (why) failed.push(`${what}: ${why}`);
    }
  }));
  check(failed.length === 0, `${failed.length} of ${OUTSIDE.length} cases of the outside went wrong:\n      ${failed.join('\n      ')}`);

  // An outside that comes after the clock while the page tells no frames: the answer itself is what is late.
  const still = await page.evaluate(() => window.mvt.runtime({ outsideMs: 400 }));
  const late = await run(page, still, `ask('still'); setTimeout(() => out(one(), true), 900)`, { ...ASKED, plays: { still: [['pause', true]] } });
  await page.evaluate((still) => window.mvt.pause(still, false), still);
  check(late.ended?.why === 'clock' && /came later than 400 ms/.test(late.ended.message) && late.outside.list.length === 0, `an outside 900 ms after the start, with no frame told in between, was to end the sandbox for the clock and hand nothing on: ${JSON.stringify([late.ended, late.outside.list.length])}`);

  // Honest: a failure that was said before, then a mesh that fills the box from wall to wall.
  const points = [0,2,0,10,4,10];
  const sent = meshOf(points);
  const events = await run(page, usual, `up({ t: 'fail', kind: 'threw', message: 'said before the outside' }); out(meshOf(${JSON.stringify(points)}), true); done();`, ASKED);
  check(events.ended === null && reports(events).length === 0, `an honest outside was ended or reported: ${JSON.stringify([events.ended, reports(events)])}`);
  const [heard, ...more] = events.outside.list;
  check(heard && more.length === 0 && heard.refused === null && heard.inside === true, `one answer was to reach the page: ${short(events.outside.list)}`);
  check(heard.raw && heard.raw.vertices === 24 && heard.raw.triangles === 12 && heard.raw.bytes.join() === sent.bytes.join() && !heard.raw.detached, `the raw mesh was to be handed over as it was sent: ${short(heard.raw)}`);
  check(heard.placed && heard.placed.vertices === 24 && heard.placed.triangles === 12 && heard.placed.bytes.join() === sent.bytes.join() && heard.two,
    'the checked box should be unchanged over its own buffer');

  const failAt = events.batches.findIndex((batch) => batch.fails.length > 0);
  const order = events.outside.order;
  check(failAt >= 0 && order.indexOf(`batch ${failAt}`) >= 0 && order.indexOf(`batch ${failAt}`) < order.indexOf('outside'), `the failure that was said first was to reach the page first: ${JSON.stringify(order)}`);
  // Both buffers are named to be moved, which only the gate's side can see.
  const moves = await page.evaluate((usual) => window.mvt.askGate(usual, 'moves'), usual);
  const moved = moves.filter((one) => one.t === 'outside');
  check(moved.length === 1 && moved[0].moved === 2 && moved[0].raw && moved[0].placed && moved[0].two, `the gate was to move the raw and the placed mesh's buffers, two of them: ${JSON.stringify(moves)}`);
  // A rule may pass a mesh by answering with the very bytes it was handed. The gate still moves two buffers, and never one twice.
  const echo = await page.evaluate((usual) => window.mvt.askGate(usual, 'echo'), usual);
  check(echo.length === 1 && echo[0].t === 'outside' && echo[0].moved === 2 && echo[0].raw && echo[0].placed && echo[0].two, `a mesh that the rule passed with the bytes it was handed was to come as two buffers: ${JSON.stringify(echo)}`);
  // Limits that name no time for the outside give it none: the gate fails shut, at the first frame it is told of.
  const timeless = await page.evaluate((usual) => window.mvt.askGate(usual, 'timeless'), usual);
  check(timeless.length === 1 && timeless[0].t === 'ended' && timeless[0].why === 'clock' && /no outside within 0 ms/.test(timeless[0].message), `a sandbox whose limits name no time for its outside was to be ended for the clock: ${JSON.stringify(timeless)}`);
  // A word of the sandbox a host had before is not taken for the one it has now: each is opened under a number of its own.
  const afterAnother = await page.evaluate(() => window.mvt.runtime({}, undefined, undefined, 'stale'));
  const fresh = await run(page, afterAnother, `log('ran')`, ASKED);
  check(fresh.ended === null && fresh.outside.list.length === 1 && fresh.outside.list[0].failed?.kind === 'its own' && fresh.batches.length === 1 && logs(fresh).join() === 'done',
    `a batch, an outside and an end of the sandbox a host had before were to be dropped, and its own outside and batch taken: ${short([fresh.ended, fresh.outside.list.map((one) => one.failed?.kind), logs(fresh)])}`);
  // No mesh is an answer too, and so is a mesh of nothing.
  const none = await run(page, usual, `out(null, true); done();`, ASKED);
  check(none.ended === null && reports(none).length === 0 && JSON.stringify(none.outside.list) === JSON.stringify([{ raw: null, placed: null, refused: null, failed: null, inside: true, two: false }]), `an answer of no mesh was to be handed on as that: ${short([none.ended, none.outside.list])}`);
  const nothing = await run(page, usual, `out({ vertices: 0, triangles: 0, buffer: new ArrayBuffer(0) }, false); done();`, ASKED);
  check(nothing.ended === null && nothing.outside.list.length === 1 && nothing.outside.list[0].inside === false, `a mesh of nothing is whole by the wire: ${short([nothing.ended, nothing.outside.list])}`);
  const ofNothing = nothing.outside.list[0].placed ? 'placed' : `refused as ${nothing.outside.list[0].refused?.code}`;

  // A mesh the page kept, placed again: the same rule in the same gate, whatever is handed in.
  const KEPT = [
    [sent, BOX, (one) => one.placed && one.placed.bytes.join() === heard.placed.bytes.join()],
    [meshOf([5,1,0,1,1,1]), BOX, 'mesh-outside'],
    [sent, [4, 4, 4], 'mesh-outside'],
    [{ ...sent, vertices: 5 }, BOX, 'mesh-vertices'],
    [{ ...sent, vertices: 70000 }, BOX, 'mesh-vertices'],
    [{ ...sent, triangles: 2 ** 31 }, BOX, 'mesh-triangles'],
    [{ ...sent, vertices: '4' }, BOX, 'mesh-vertices'],
    [{ ...sent, triangles: 1.5 }, BOX, 'mesh-triangles'],
    [{ vertices: 4, triangles: 2, buffer: 'bytes' }, BOX, 'mesh-length'],
    [null, BOX, 'mesh-length'],
    ['a mesh', BOX, 'mesh-length'],
    [sent, [10, 4], 'no-box'],
    [sent, [10, 4, 65536], 'no-box'],
    [sent, [10, -4, 10], 'no-box'],
    [sent, 'a box', 'no-box'],
    [sent, null, 'no-box'],
  ];
  const whole = [];
  for (const [at, [mesh, size]] of KEPT.entries()) whole.push(await page.evaluate(([usual, id, mesh, size]) => window.mvt.place(usual, id, mesh, size), [usual, at + 1, mesh, size]));
  await page.waitForFunction(([usual, count]) => window.mvt.placed(usual).length >= count, [usual, KEPT.length], { timeout: WAIT_MS }).catch(() => {});
  const placed = await page.evaluate((usual) => window.mvt.placed(usual), usual);
  check(placed.map((one) => one.id).join() === KEPT.map((_, at) => at + 1).join(), `each mesh handed in to be placed was to be answered once, in order: ${placed.map((one) => one.id).join()}`);
  const wrong = KEPT.map(([, , want], at) => (typeof want === 'function' ? (placed[at].refused === null && want(placed[at]) ? null : `${at + 1}: it was to be placed as the sandbox's was: ${short(placed[at])}`) : placed[at].refused?.code === want && placed[at].placed === null ? null : `${at + 1}: it was to be refused as ${want}: ${short(placed[at])}`)).filter(Boolean);
  check(wrong.length === 0, `of what was handed in to be placed:\n      ${wrong.join('\n      ')}`);
  check(whole.every(Boolean), 'a mesh handed in to be placed was taken from its keeper: it is copied, and the buffer stays whole');
  await page.waitForFunction(() => window.mvt.frames() === 0, null, { timeout: WAIT_MS });
  return `${OUTSIDE.length} cases of the outside: its shape, its counts, its buffer (the wrong length, shared, one that can be resized), a second one, one nobody asked for, none within the clock and one after it (ended for 'clock'), and ${REFUSED.length} meshes that are refused, reported up and down as outside-refused. An honest mesh came as the raw one and the placed one, both moved, also from a rule that answers with the bytes it was handed; one of nothing was ${ofNothing}. A failure is handed on in the sandbox's words, cut. Limits with no time for the outside end the sandbox at the first frame. What a gate says of the sandbox a host had before is dropped. ${KEPT.length} things handed in to be placed again were each answered by the same rule`;
}

// ---- replay: what comes before the gate's rule is loaded ----

async function replay(page) {
  const runtime = await page.evaluate(() => window.mvt.runtime({}, undefined, undefined, 'slow'));
  const sent = meshOf([0,1,0,1,1,1]);
  const event = (name) => ({ t: 'event', name, from: 0, json: '1' });
  // The first thing said makes the gate. Then a sandbox starts, and the page says a good deal to it and of it.
  await page.evaluate(([runtime, sent]) => window.mvt.place(runtime, 1, sent, [10, 4, 10]), [runtime, sent]);
  const before = await page.evaluate(() => window.mvt.readies());
  const host = 'host-replay';
  check(await page.evaluate(([runtime, host]) => window.mvt.open(runtime, host, 'owner-of-replay', `(async () => { await came('event', 5); log('got ' + JSON.stringify(cameDown())); out(one(), true); done(); })()`, [10, 4, 10], { outside: true, init: true }), [runtime, host]), 'the sandbox was not opened');
  await page.waitForFunction((before) => window.mvt.readies() > before, before, { timeout: WAIT_MS });
  await page.waitForTimeout(50);
  await page.evaluate(([runtime, host, steps]) => {
    for (const [step, value] of steps) {
      if (step === 'net') window.mvt.net(runtime, host, value);
      else if (step === 'enter') window.mvt.enter(runtime, host);
      else window.mvt.place(runtime, 2, value, [10, 4, 10]);
    }
  }, [runtime, host, [['net', WELCOME], ['enter'], ['net', event('a')], ['net', event('b')], ['net', { t: 'patch', state: '{"set":{"b":2}}' }], ['net', event('c')], ['place', meshOf([9,1,0,1,1,1])]]]);
  await page.waitForTimeout(400);
  const waiting = await page.evaluate(([runtime, host]) => ({ placed: window.mvt.placed(runtime).length, batches: window.mvt.events(host).batches.length, over: window.mvt.over(host) }), [runtime, host]);
  check(waiting.placed === 0 && waiting.batches === 0 && !waiting.over, `a gate whose rule is not loaded was to answer nothing: ${JSON.stringify(waiting)}`);
  // The rule loads, and one more event is said right behind the word that lets it.
  await page.evaluate(([runtime, host, last]) => {
    window.mvt.loadGate(runtime);
    window.mvt.net(runtime, host, last);
  }, [runtime, host, event('d')]);
  // The gate has answered: it runs, and what is said now was never kept.
  await page.waitForFunction((runtime) => window.mvt.placed(runtime).length >= 1, runtime, { timeout: WAIT_MS });
  await page.evaluate(([runtime, host, last]) => window.mvt.net(runtime, host, last), [runtime, host, event('e')]);
  await page.waitForFunction((host) => window.mvt.over(host), host, { timeout: WAIT_MS });
  const events = { ...(await page.evaluate((host) => window.mvt.events(host), host)), outside: await page.evaluate((host) => window.mvt.outsides(host), host) };
  const came = await page.evaluate((runtime) => window.mvt.askGate(runtime, 'early'), runtime);
  const early = came.kinds.filter((kind) => kind !== 'frame');
  // The page's frames came all the while and none was kept: only what means something to a gate that starts is handed to it.
  check(came.kinds.length - early.length >= 10 && !came.replayed.includes('frame') && came.replayed.join() === early.join(), `of what came before the rule was loaded, the frames (${came.kinds.length - early.length}) were to be let go and the rest handed to the gate in order: ${came.replayed.join()}`);
  await page.evaluate(([runtime, host]) => window.mvt.close(runtime, host), [runtime, host]);
  // The event that was said right behind the word may still have come before the rule was there: it is kept like the rest, behind them.
  check(early.slice(0, 9).join() === 'place,open,net welcome,enter,net event,net event,net patch,net event,place' && early.slice(9).join() === (early.length > 9 ? 'net event' : ''), `before its rule was loaded the gate was to be sent a place, the open and seven things more: ${early.join()}`);
  check(events.ended === null && reports(events).length === 0, `the sandbox was ended or reported: ${JSON.stringify([events.ended, reports(events)])}`);
  const got = gots(events);
  check(got.join('|') === [W, 'event a 0 1 {from,json,name,t}', 'event b 0 1 {from,json,name,t}', 'patch 15 {state,t}', 'event c 0 1 {from,json,name,t}', 'event d 0 1 {from,json,name,t}', 'event e 0 1 {from,json,name,t}'].join('|'), `what was said before the rule was loaded was to come down in the order it was said, before what was said after: ${JSON.stringify(got)}`);
  check(events.outside.list.length === 1 && events.outside.list[0].placed !== null, `the sandbox's outside was to be placed: ${short(events.outside.list)}`);
  await page.waitForFunction((runtime) => window.mvt.placed(runtime).length >= 2, runtime, { timeout: WAIT_MS }).catch(() => {});
  const placed = await page.evaluate((runtime) => window.mvt.placed(runtime), runtime);
  check(placed.length === 2 && placed[0].id === 1 && placed[0].placed !== null && placed[1].id === 2 && placed[1].refused?.code === 'mesh-outside', `the two meshes handed in before the rule was loaded were to be answered in order, one placed and one refused: ${short(placed)}`);
  await page.waitForFunction(() => window.mvt.frames() === 0, null, { timeout: WAIT_MS });

  // A gate whose rule does not load at all fails shut: it judges no mesh and no sandbox runs behind it.
  const broken = await page.evaluate(() => window.mvt.runtime({}, undefined, undefined, 'broken'));
  await page.evaluate(([broken, sent]) => window.mvt.place(broken, 7, sent, [10, 4, 10]), [broken, sent]);
  await page.waitForFunction((broken) => window.mvt.placed(broken).length >= 1, broken, { timeout: WAIT_MS }).catch(() => {});
  const unjudged = await page.evaluate((broken) => window.mvt.placed(broken), broken);
  check(JSON.stringify(unjudged) === JSON.stringify([{ id: 7, placed: null, refused: null }]), `a mesh handed to a gate with no rule was to be answered as not judged: ${short(unjudged)}`);
  const behind = await run(page, broken, `log('ran'); out(one(), true); done();`, ASKED);
  check(behind.ended?.why === 'protocol' && behind.ended.message === 'the gate failed' && behind.batches.length === 0 && behind.outside.list.length === 0, `a sandbox behind a gate with no rule was to be ended, and nothing of it handed on: ${short([behind.ended, behind.batches.length, behind.outside.list.length])}`);
  await page.waitForFunction(() => window.mvt.frames() === 0, null, { timeout: WAIT_MS });

  // A gate whose rule neither loads nor fails has an end too (700 ms here): then it fails shut like the one above.
  const stuck = await page.evaluate(() => window.mvt.runtime({}, undefined, undefined, 'stuck'));
  const from = Date.now();
  await page.evaluate(([stuck, sent]) => window.mvt.place(stuck, 8, sent, [10, 4, 10]), [stuck, sent]);
  const waited = await run(page, stuck, `log('ran'); out(one(), true); done();`, ASKED);
  const stuckFor = Date.now() - from;
  await page.waitForFunction((stuck) => window.mvt.placed(stuck).length >= 1, stuck, { timeout: WAIT_MS }).catch(() => {});
  const never = await page.evaluate((stuck) => window.mvt.placed(stuck), stuck);
  check(JSON.stringify(never) === JSON.stringify([{ id: 8, placed: null, refused: null }]) && waited.ended?.why === 'protocol' && waited.ended.message === 'the gate failed' && waited.batches.length === 0 && waited.outside.list.length === 0 && stuckFor >= 600,
    `a gate whose rule never loads was to fail after its time, answer the mesh as not judged and end the sandbox behind it: ${short([never, waited.ended, waited.batches.length, stuckFor])}`);
  await page.waitForFunction(() => window.mvt.frames() === 0, null, { timeout: WAIT_MS });
  return `a gate whose rule loads late kept ${early.length} messages beside the page's frames (a mesh to place, the open of a sandbox, a welcome, the visitor entering, three events, a patch, another mesh${early.length > 9 ? ', and the event said right behind the word to load' : ''}) and answered none; once it loaded they were taken in the order they came, before an event that was said once the gate ran: ${got.length} came down in order, the outside was placed, and the two meshes were answered in order; ${came.kinds.length - early.length} frames came meanwhile and none was kept. A gate whose rule does not load answered a mesh as not judged and ended the sandbox behind it, and so did one whose rule neither loads nor fails, after ${stuckFor} ms`;
}

// ---- churn ----

async function churn(page) {
  const now = () => page.evaluate(() => performance.now());
  const measure = async (ms, during) => {
    const from = await now();
    await during();
    await page.waitForTimeout(ms);
    return pace(await page.evaluate(() => window.mvt.beats()), from, await now());
  };
  const { visitor: runtime, host: hostRuntime } = await bothRoles(page);
  const before = await measure(2000, async () => {});
  // No flood by the wire: 500 messages a second for four seconds. A visitor's sandbox sends, and declares, changes and removes 32 actions with every message; the host's shares.
  // The frames are measured while the programs run, and not while the test reads what came of them, which is this page's own work.
  let visitor;
  let host;
  const busy = await measure(3600, async () => {
    visitor = run(page, runtime, joined(`
      let sent = 0;
      const timer = setInterval(() => { for (let n = 0; n < 5; n += 1) { sent += 1; if (n < 2) send('a', '"' + 'x'.repeat(500) + '"'); else up({ t: 'make', items: [...Array.from({ length: 32 }, (_, k) => act(k + 1, { label: 'churn ' + sent, at: [sent % 5, 1, 0] })), { k: 'drop', what: 'act', ids: [1 + (sent % 32)] }] }); } }, 10);
      setTimeout(() => { clearInterval(timer); log('sent ' + sent); finish(); }, 4000);`), { ...JOIN, keep: true }).catch((error) => error);
    host = run(page, hostRuntime, `
      let sent = 0;
      const timer = setInterval(() => { for (let n = 0; n < 5; n += 1) { sent += 1; share('{"n":' + sent + ',"pad":"' + 'x'.repeat(2000) + '"}', ['gone' + sent]); } }, 10);
      setTimeout(() => { clearInterval(timer); log('sent ' + sent); finish(); }, 4000);`, { keep: true }).catch((error) => error);
  });
  visitor = await visitor;
  host = await host;
  check(!(visitor instanceof Error) && !(host instanceof Error), `the churn: ${visitor.message ?? host.message}`);
  await page.evaluate(([runtime, name]) => window.mvt.close(runtime, name), [runtime, visitor.host]);
  await page.evaluate(([runtime, name]) => window.mvt.close(runtime, name), [hostRuntime, host.host]);
  check(visitor.ended === null && host.ended === null, `the churn ended a sandbox: ${JSON.stringify(visitor.ended)} ${JSON.stringify(host.ended)}`);
  const sends = outs(visitor).length;
  const shares = outs(host).length;
  const acts = made(visitor, 'act').length;
  const sentByVisitor = Number(logs(visitor).find((line) => line.startsWith('sent ')).slice(5));
  const sentByHost = Number(logs(host).find((line) => line.startsWith('sent ')).slice(5));
  // Sends: 8192 bytes a second of 502 each is 16 a second. Shares: the bucket's 67584 bytes and 6144 a second more, of about 2030 each.
  check(sends <= 16 * 6, `${sends} sends were handed on in four seconds`);
  check(shares <= 34 + 4 * 6144 / 2000 + 4, `${shares} shares were handed on in four seconds`);
  // Actions are folded like everything else of a make: a batch never holds one twice.
  const mostActs = Math.max(...visitor.batches.map((batch) => batch.items.filter((item) => item.k === 'act').length));
  // The programs ran for 4.1 s, of which 3.6 s were measured: one batch a frame at the most.
  const framesInAll = (busy.frames / 3.6) * 4.1;
  check(mostActs <= 32 && visitor.batches.filter((batch) => batch.items.length > 0).length <= framesInAll + 10, `a batch held ${mostActs} actions; ${visitor.batches.length} batches came in about ${Math.round(framesInAll)} frames`);
  check(reports(visitor).length <= 12 && reports(host).length <= 12, `the dropped were to be reported once a second: ${reports(visitor).length} and ${reports(host).length} reports came`);
  check(busy.mean < before.mean * 1.2 + 1, `during the churn the page's frames took ${busy.mean} ms on average, and ${before.mean} ms before`);
  check(busy.longest < Math.max(60, before.longest * 2), `during the churn the page's longest frame was ${busy.longest} ms, and ${before.longest} ms before`);
  return `frames before ${JSON.stringify(before)}; during ${sentByVisitor} sends and makes of 32 actions and ${sentByHost} shares in 4 s ${JSON.stringify(busy)}: ${sends} sends, ${shares} shares and ${acts} actions were handed on, ${reports(visitor).length} and ${reports(host).length} reports`;
}

// ---- seams ----

async function seams() {
  const page = await (await browser.newContext()).newPage();
  const said = [];
  page.on('console', (line) => {
    said.push(`${line.type()}: ${line.text()}`);
    if (process.env.MV_DEBUG) console.log('   page:', line.text().slice(0, 300));
  });
  page.on('pageerror', (error) => said.push(`pageerror: ${error.message}`));
  /** What the page writes to its console for a report of the gate's, a sandbox that was ended, or a fault of its own. */
  const troubles = () => said.filter((line) => /: (limit|undelivered|clamped|not-mirrored|material-refused|material-failed|threw)( \(\d+\))?: |was ended|could not|^pageerror|a hook of the page/.test(line));
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  try {
    await page.goto(PAGE.replace('gate.html', 'gate-seams.html'));
    await page.waitForFunction(() => window.seams !== undefined, null, { timeout: WAIT_MS });
    const seen = () => page.evaluate(() => window.seams.seen());
    const sent = async (count) => {
      await page.waitForFunction((count) => window.seams.seen().sends.length >= count, count, { timeout: 5000 }).catch(() => {});
      await page.waitForTimeout(120);
      return (await seen()).sends.map((one) => [one.name, one.json, one.to]);
    };
    const net = (down) => page.evaluate((down) => window.seams.net(down), down);

    // The people of a tick are held to the box before anything goes to the gate.
    const BOX = [10, 4, 10];
    const held = (list, floats) => page.evaluate(([list, size, floats]) => window.seams.held(list, size, floats ?? undefined), [list, BOX, floats ?? null]);
    const nobody = await held(null);
    const empty = await held([]);
    check(nobody.same && nobody.count === 0 && nobody.floats === 39 && empty.same, `with nobody the tick was to be the local one: ${JSON.stringify([nobody, empty])}`);
    const crowd = await held([
      { id: 9, feet: [1, 0, 1], head: [1, 1.7, 1], left: { position: [1.2, 1, 1] } },
      { id: 10, feet: [5.01, 0, 0] }, { id: 12, feet: [0, -0.01, 0] }, { id: 13, feet: [0, 4.01, 0] }, { id: 14, feet: [NaN, 0, 0] }, { id: 15, feet: [0, 0, -Infinity] },
      { id: 9, feet: [2, 0, 2] }, { id: 0 }, { id: 1.5 }, { id: -3 }, { id: 2 ** 24 }, { id: NaN }, { id: Infinity },
      { id: 11, feet: [5, 0, -5], head: [7, 9, -30], rotation: [NaN, 0, 0, 1], left: { position: [Infinity, 1, 1] }, right: { position: [6, 5, -6], rotation: [0, 1, 0, 0] } },
      { id: 2 ** 24 - 1, feet: [0, 4, 0], head: [NaN, NaN, NaN] },
    ]);
    const f = Math.fround;
    const want = [
      { id: 9, feet: [1, 0, 1], head: [1, f(1.7), 1], rotation: [0, 0, 0, 1], left: { position: [f(1.2), 1, 1], rotation: [0, 0, 0, 1] }, right: null },
      { id: 11, feet: [5, 0, -5], head: [5, 4, -5], rotation: [0, 0, 0, 1], left: null, right: { position: [5, 4, -5], rotation: [0, 1, 0, 0] } },
      { id: 2 ** 24 - 1, feet: [0, 4, 0], head: [0, 4, 0], rotation: [0, 0, 0, 1], left: null, right: null },
    ];
    check(crowd.count === 3 && crowd.floats === 40 + 3 * 27 && crowd.time === 7 && same(crowd.list, want), `of fifteen records three were to go down, held to the box: ${JSON.stringify(crowd)}`);
    const many = await held(Array.from({ length: 70 }, (_, n) => ({ id: n + 1 })));
    const cut = await held([{ id: 1 }, { id: 2 }], 27 + 10);
    const short = await held([{ id: 1 }], 26);
    check(many.count === 64 && many.floats === 40 + 64 * 27 && cut.count === 1 && short.same, `70 people were to be 64, a record cut short nobody: ${many.count}, ${cut.count}, ${short.same}`);

    // The program starts: its action comes through the hook, and what it sent waits inside for the welcome.
    const started = await page.evaluate(() => window.seams.start());
    check(started === 'ready', `the program did not become ready: ${started}`);
    let now = await seen();
    check(same(now.acts, [{ k: 'act', id: 1, label: 'Pull the lever', at: [1, 1, 2], distance: 3 }]) && now.sends.length === 0, `after init the hooks held ${JSON.stringify({ acts: now.acts, sends: now.sends })}`);
    // Its outside was asked for: the page heard of it before its create settled.
    check(now.phases.length === 2 && /^outside drawn \d+ \d+$/.test(now.phases[0]) && now.phases[1] === 'created', `the outside was to be heard of once, before the program was ready: ${JSON.stringify(now.phases)}`);
    await page.evaluate(() => window.seams.enter());
    await net({ t: 'welcome', me: 3, epoch: 1, state: '{"door":"shut"}' });
    let sends = await sent(2);
    check(same(sends, [['early', '"held until the welcome"', 0], ['saw', '{"keys":["door"],"door":"shut","me":3}', 0]]), `after the welcome the sends were ${JSON.stringify(sends)}`);
    // Who is inside: the people the page names, held to the box, reach the program with the tick.
    await page.evaluate(() => window.seams.people([
      { id: 9, feet: [1, 0, 1], head: [1, 1.7, 1], left: { position: [1.2, 1, 1] } }, { id: 10, feet: [50, 0, 0] }, { id: 9, feet: [2, 0, 2] }, { id: 2 ** 24 },
      { id: 11, feet: [4.9, 0, 0], head: [7, 9, 0], right: { position: [NaN, 1, 1] } },
    ]));
    sends = await sent(4);
    await net({ t: 'event', name: 'who', from: 0, json: '' });
    sends = await sent(5);
    const players = [{ id: 3, feet: [0, 0, 0], head: [0, 1.6, 0], hands: [null, null] }, { id: 9, feet: [1, 0, 1], head: [1, 1.7, 1], hands: [[1.2, 1, 1], null] }, { id: 11, feet: [4.9, 0, 0], head: [5, 4, 0], hands: [null, null] }];
    check(same(sends.slice(2), [['entered', '9', 0], ['entered', '11', 0], ['players', JSON.stringify(players), 0]]), `with two of five people inside the box the program sent ${JSON.stringify(sends.slice(2))}`);
    await page.evaluate(() => window.seams.people(null));
    sends = await sent(7);
    check(same(sends.slice(5), [['left', '9', 0], ['left', '11', 0]]), `when they were gone the program sent ${JSON.stringify(sends.slice(5))}`);
    // The visitor uses the action; ids that are no action do nothing.
    for (const id of [1, 2, 999, '1', null]) await page.evaluate((id) => window.seams.act(id), id);
    sends = await sent(8);
    check(same(sends.slice(7), [['pulled', '{"pulls":1,"me":3}', 0]]), `after five triggers, one of them for the action, the program sent ${JSON.stringify(sends.slice(7))}`);
    await net({ t: 'event', name: 'move', from: 0, json: '' });
    await page.waitForFunction(() => window.seams.seen().acts.length >= 2, null, { timeout: 5000 }).catch(() => {});
    now = await seen();
    check(same(now.acts.slice(1), [{ k: 'act', id: 1, label: 'Pull the lever', at: [-2, 1, 2], distance: 3 }]), `when the lever moved the hook was handed ${JSON.stringify(now.acts.slice(1))}`);
    check(troubles().length === 0, `an honest program was reported or ended: ${JSON.stringify(troubles())}`);
    // What the other end may not say is not passed down, and the page's console says so.
    for (const down of [{ t: 'welcome', me: 0, epoch: 2, state: '{}' }, { t: 'event', name: 'state', from: 0, json: '["door"]' }, { t: 'event', name: 'who', from: 5, json: '' }, { t: 'patch', state: 5 }, null]) await net(down);
    await page.waitForTimeout(400);
    now = await seen();
    check(now.sends.length === 8, `a welcome for visitor 0, an event called state and one from visitor 5 reached the program: ${JSON.stringify(now.sends.slice(8))}`);
    check(troubles().length >= 1 && troubles().every((line) => /: undelivered: /.test(line)), `the console was to say that something was not passed down: ${JSON.stringify(troubles())}`);
    // A program that sends a hundred times in one go: the runtime inside holds it to the rate, and the gate finds nothing to drop.
    await page.waitForTimeout(1300);
    const before = troubles().length;
    await net({ t: 'event', name: 'flood', from: 0, json: '' });
    sends = await sent(28);
    await page.waitForTimeout(300);
    sends = (await seen()).sends.map((one) => [one.name, one.json, one.to]);
    check(same(sends.slice(8), Array.from({ length: 20 }, (_, n) => ['flood', String(n), 0])) && said.some((line) => /flood: app\.send gave true 20 times/.test(line)), `of a hundred sends in one go ${sends.length - 8} reached the hook`);
    check(troubles().length === before, `the gate dropped something the runtime inside let through: ${JSON.stringify(troubles().slice(before))}`);
    now = await seen();
    check(now.shares.length === 0 && now.calls.every((call) => /^(sends|acts) [1-9]/.test(call)) && now.errors.length === 0 && now.asked > 10, `the hooks were called as ${JSON.stringify(now.calls)}; the people were asked for ${now.asked} times; errors ${JSON.stringify(now.errors)}`);
    // Freed: what is still offered is taken back through the hook, and the seams do nothing more.
    await page.evaluate(() => window.seams.dispose());
    now = await seen();
    check(same(now.acts.slice(2), [{ k: 'drop', what: 'act', ids: [1] }]), `when the program was freed the hook was handed ${JSON.stringify(now.acts.slice(2))}`);
    await net({ t: 'welcome', me: 4, epoch: 3, state: '{}' });
    await page.evaluate(() => window.seams.act(1));
    await page.waitForFunction(() => window.seams.frames() === 0, null, { timeout: WAIT_MS });
    const end = await seen();
    check(end.sends.length === 28 && end.acts.length === 3, 'something came through the hooks after the program was freed');
    return `through packages/engine/sandbox/program.ts with every real part: of 15 people 3 go down, held to the box; an action, its move and its drop came through the hook; 28 sends in order, of them 20 of 100 sent in one go; a welcome, events, people and a trigger reached the program; what the other end may not say did not, and nothing an honest program did was reported`;
  } finally {
    await page.context().close().catch(() => {});
  }
}

// ---- shared: shared things through packages/engine/sandbox/program.ts, with every real part ----

/** The first copy takes the ball after half a second, carries it for a second and a half and leaves it there. Four times a second each says what it sees. */
const CARRIED = `import { app, world, thing, person } from 'mv';
const me = person({ hat: 0 });
const ball = thing('ball', { position: [0, 1, 0], state: { n: 0 } });
let t = 0, next = 0;
export function init() {}
export function frame(f) {
  t += f.delta;
  me.hat = world.me * 11;
  if (world.me === 1 && t > 0.5 && ball.owner === 0 && ball.state.n === 0) ball.take();
  if (ball.mine && t < 2) { ball.position.x = (t - 0.5) * 2; ball.state.n += 1; }
  if (t > next) { next += 0.25; app.send('saw', { mine: ball.mine, owner: ball.owner, x: ball.position.x, n: ball.state.n, hats: f.others.map((other) => [other.id, other.state.hat]) }); }
}`;
/**
 * The same copy, that breaks what the runtime could be reading and writing its bytes with while it has
 * the ball: first what writes numbers, so that rubbish goes out if anything does, then all there is.
 */
const BROKEN = {
  writers: `for (const name of Object.getOwnPropertyNames(DataView.prototype)) if (/^set/.test(name)) { const real = DataView.prototype[name]; DataView.prototype[name] = function (at, value, little) { return real.call(this, at, 0xffffffff, little); }; }
    Math.round = Math.min = Math.max = () => NaN;`,
  everything: `const nothing = () => { throw new Error('broken'); };
    for (const name of Object.getOwnPropertyNames(DataView.prototype)) if (/^[sg]et/.test(name)) DataView.prototype[name] = () => 1e300;
    const Typed = Object.getPrototypeOf(Uint8Array);
    for (const name of ['set', 'slice', 'subarray', 'fill', 'map']) Typed.prototype[name] = nothing;
    Object.defineProperty(Typed.prototype, 'length', { get: () => 5000 });
    for (const name of ['push', 'shift', 'splice', 'filter', 'forEach', 'findIndex']) Array.prototype[name] = nothing;
    Map.prototype.get = () => ({}); Map.prototype.set = nothing;
    Math.round = Math.min = Math.max = () => NaN;
    JSON.stringify = () => 'x'.repeat(5000);
    globalThis.Uint8Array = globalThis.DataView = class { constructor() { return new Array(5000).fill(1); } };`,
};
const breaking = (what) => CARRIED.replace('  if (t > next)', `  if (t > 1 && !globalThis.done) { globalThis.done = true; ${what} }
  if (t > next)`);

async function shared() {
  const page = await (await browser.newContext()).newPage();
  let said = [];
  page.on('console', (line) => said.push(`${line.type()}: ${line.text()}`));
  page.on('pageerror', (error) => said.push(`pageerror: ${error.message}`));
  const troubles = () => said.filter((line) => /: (limit|undelivered|clamped|not-mirrored|threw)( \(\d+\))?: |was ended|could not|^pageerror|a hook of the page/.test(line));
  const play = (sources, hosts) => page.evaluate(([sources, hosts, ms]) => window.seams.shared(sources, hosts, ms), [sources, hosts.map((one) => one.repeat(32)), 3500]);
  /** A body of CARRIED: the hat, and the ball if it moves. */
  const lengths = (copy) => [...new Set(copy.owns.filter((one) => one.body).map((one) => one.body.length))].sort((a, b) => a - b);
  const sane = (copy) => copy.owns.every(({ tick, body }, at) => (body === null ? at > 0 && copy.owns[at - 1].body !== null : tick > 0 && (at === 0 || tick > copy.owns[at - 1].tick)));
  try {
    await page.goto(PAGE.replace('gate.html', 'gate-seams.html'));
    await page.waitForFunction(() => window.seams !== undefined, null, { timeout: WAIT_MS });
    const [first, second] = await play([CARRIED, CARRIED], ['b1', 'b2']);
    check([first, second].every((copy) => copy.errors.length === 0 && copy.order.slice(0, 2).join() === 'declares,created' && equal(copy.declares, [{ t: 'declare', shape: first.declares[0].shape, person: 4, things: [4] }])), `each copy was to declare the same once, before create settled: ${short([first.order, second.order, first.declares, second.declares, first.errors, second.errors])}`);
    check(equal(first.claims.map((claim) => [claim.what, claim.index, claim.spot.length]), [[0, 0, 26], [2, 0, 26]]) && first.claims[0].turn === 0 && first.claims[1].turn === 1 && second.claims.length === 0, `the first was to take the ball and to say where it came to rest: ${short([first.claims, second.claims])}`);
    check(equal(lengths(first), [4, 19]) && equal(lengths(second), [4]), `the bodies were ${lengths(first)} and ${lengths(second)} bytes long`);
    check([first, second].every((copy) => sane(copy) && copy.owns.length === copy.left && copy.owns.at(-1).tick === 0 && copy.owns.at(-1).body === null && copy.owns.length > 60), `bodies were to come tick by tick and to end when the visitor left: ${short([first, second].map((copy) => [copy.owns.length, copy.left, copy.owns.at(-1)]))}`);
    const [left, seen] = [first, second].map((copy) => copy.sent.at(-1).json);
    check(left.owner === 1 && left.mine && equal(left.hats, [[2, 22]]) && left.x > 2.5 && !seen.mine && seen.owner === 1 && Math.abs(seen.x - left.x) < 0.001 && seen.n === left.n && equal(seen.hats, [[1, 11]]), `both were to see the ball where the first left it, and each the other's hat: ${short([left, seen])}`);
    const along = second.sent.map((one) => one.json).filter((one) => one.owner === 1).map((one) => one.x);
    check(along.every((x, at) => at === 0 || x >= along[at - 1] - 0.001) && new Set(along.map((x) => x.toFixed(2))).size >= 5, `the second was to see the ball go along: ${along}`);
    check(troubles().length === 0, `something was reported of two honest copies: ${short(troubles())}`);

    // A copy that breaks its runtime may be ended, fall silent or say rubbish of the right length. Nobody else notices.
    const became = [];
    for (const [at, [what, code]] of Object.entries(BROKEN).entries()) {
      said = [];
      const name = `b${3 + 2 * at}`;
      const [broken, whole] = await play([breaking(code), CARRIED], [name, `b${4 + 2 * at}`]);
      const ended = said.find((line) => /was ended/.test(line));
      const bodies = broken.owns.filter((one) => one.body), before = bodies.filter((one) => one.body.length === 19).length;
      check(before > 0 && broken.claims.length > 0, `the copy that breaks ${what} never had the ball: ${short([broken.claims, bodies.length])}`);
      check(sane(broken) && lengths(broken).every((length) => length === 4 || length === 19) && broken.claims.every((claim) => claim.spot.length === 26), `the page was handed bodies of ${lengths(broken)} bytes from a copy that broke ${what}`);
      check(ended === undefined || /\((protocol|flood)\)/.test(ended), `the copy that broke ${what} was ended in an odd way: ${ended}`);
      const harm = troubles().filter((line) => !line.includes(name.repeat(4)));
      check(whole.errors.length === 0 && sane(whole) && whole.sent.length >= 12 && harm.length === 0, `the copy beside one that broke ${what} was harmed: ${short([whole.errors, whole.sent.length, harm])}`);
      const last = whole.sent.at(-1).json;
      check([last.x, last.n, last.hats[0][1]].every(Number.isFinite) && Math.abs(last.x) <= 5, `beside a copy that broke ${what} a thing or a person was at no number: ${short(last)}`);
      became.push(`${what}: ${ended ? `ended (${/\((\w+)\)/.exec(ended)[1]})` : 'not ended'}, ${bodies.length} bodies of the right length`);
    }
    await page.waitForFunction(() => window.seams.frames() === 0, null, { timeout: WAIT_MS });
    return `two copies of one program in two real sandboxes: the same declaration before create settled; a claim, ${first.owns.length - 1} bodies of 4 and 19 bytes and a rest from the first, ${along.length} looks at it on its way from the second, which had it ${((seen.x - left.x) * 1000).toFixed(2)} mm from where it was left; nothing after they left, nothing reported. Copies that broke their runtime while they had the ball (${became.join('; ')}) were noticed by nobody else`;
  } finally {
    await page.context().close().catch(() => {});
  }
}

// ---- steered: control through packages/engine/sandbox/program.ts, with every real part ----

/** A program that is not there for 600 ms when B goes down, and says when it has its visitor. */
const STALLS = `import { control } from 'mv';
let c, before = null;
export function init() {}
export function enter() { c = control.take(); }
export function frame(f) {
  if (c.held !== before) console.log('held ' + (before = c.held));
  c.player.position.x = 1;
  if (f.input.pressed('KeyB')) { const until = performance.now() + 600; while (performance.now() < until) {} }
}`;

async function steered() {
  const page = await (await browser.newContext()).newPage();
  const said = [];
  page.on('console', (line) => said.push(`${line.type()}: ${line.text()}`));
  page.on('pageerror', (error) => said.push(`pageerror: ${error.message}`));
  const troubles = () => said.filter((line) => /: (limit|undelivered|clamped|not-mirrored|threw)( \(\d+\))?: |was ended|could not|^pageerror/.test(line));
  const play = (source, steps, block) => page.evaluate(([source, steps, start]) => window.seams.steered(source, steps, start), [source, steps, { host: block.repeat(32), owner: block.repeat(32), size: [12, 6, 12] }]);
  const near = (a, b) => Math.abs(a - b) < 0.01;
  try {
    await page.goto(PAGE.replace('gate.html', 'gate-seams.html'));
    await page.waitForFunction(() => window.seams !== undefined, null, { timeout: WAIT_MS });
    // The square: nine seconds take it round once. Then E, a refusal from the page after repeated silences, and a new visit.
    const square = readFileSync(new URL('./programs/square/main.js', import.meta.url), 'utf8');
    const seen = await play(square, [
      ['walk', 9000], ['key', 1000, { keys: ['KeyE'] }], ['refused', 500, { refused: true }], ['leave', 300], ['again', 500],
    ], 'a1');
    check(seen.errors.length === 0, `the square failed: ${JSON.stringify(seen.errors)}`);
    const of = (name) => seen.frames.filter((frame) => frame.step === name);
    const held = of('walk').filter((frame) => frame.asked);
    check(of('walk').length - held.length <= 6 && held.length > 200, `the square asked for its visitor in ${held.length} of ${of('walk').length} frames`);
    check(held.every(({ asked: { player: { position: [x, y, z] } } }) => y === 0 && near(Math.max(Math.abs(x), Math.abs(z)), 2)), 'the visitor was to stand on the square');
    const corners = held.map(({ asked: { player: { position: [x, , z] } } }) => `${Math.sign(Math.round(x / 1.9))}${Math.sign(Math.round(z / 1.9))}`).filter((corner, at, all) => !corner.includes('0') && corner !== all[at - 1]);
    check(['-1-1', '1-1', '11', '-11'].every((corner) => corners.includes(corner)), `the square's corners were ${corners}`);
    check(new Set(held.map((frame) => frame.asked.player.yaw.toFixed(2))).size === 4, 'the visitor was to face four ways');
    check(held.every(({ asked: { view } }) => Math.abs(view.position[0]) <= 6 && view.position[1] === 3 && Math.abs(view.position[2]) <= 6 && view.fov === 50 && near(Math.hypot(...view.rotation), 1)), 'the camera was to be in the box, its turn 1 long');
    check(of('walk').every((frame) => !frame.silent), 'a program that answers was called silent');
    // E stands them 0.45 m past the wall at 6: past the page's step, inside the margin.
    check(of('key').slice(-20).every((frame) => near(frame.asked.player.position[2], 6.45)), `E was to stand the visitor past the wall: ${short(of('key').at(-1))}`);
    check(of('refused').slice(10).every((frame) => frame.asked === null), 'a program that was refused went on asking');
    check(of('leave').every((frame) => frame.asked === null && !frame.silent), 'a program asked while its visitor was outside');
    check(of('again')[0].asked === null && of('again').slice(-20).every((frame) => frame.asked !== null), 'in a new visit the square was to ask again, and not before its first answer');
    check(troubles().length === 0, `the square was reported: ${JSON.stringify(troubles())}`);

    // Silence: ticks unanswered for a quarter of a second, and over when the program answers again. It goes on asking.
    const stalls = await play(STALLS, [['calm', 800], ['key', 1500, { keys: ['KeyB'] }]], 'a2');
    const during = stalls.frames.filter((frame) => frame.step === 'key');
    const first = during.findIndex((frame) => frame.silent);
    const after = during.findIndex((frame, at) => at > first && !frame.silent);
    check(stalls.frames.filter((frame) => frame.step === 'calm').every((frame) => !frame.silent), 'a program that answers was called silent');
    check(first > 0 && after > first && during.slice(after).every((frame) => !frame.silent && frame.asked !== null), `a program that was away for 600 ms was silent from frame ${first} to ${after} of ${during.length}`);
    const [quietMs, backMs] = [during[first].at - during[0].at, during[after].at - during[0].at];
    check(quietMs >= 245 && quietMs < 420 && backMs >= 580 && backMs < 900, `the silence was seen after ${quietMs} ms and over after ${backMs} ms`);
    check(stalls.errors.length === 0 && said.filter((line) => /: held /.test(line)).map((line) => line.split(': ').pop()).join() === 'held true', `through a silence the handle was to stay held: ${JSON.stringify(said.filter((line) => /held/.test(line)))}`);
    return `the square held its visitor in ${held.length} frames, through the real gate with nothing reported; E stood them past the wall; a refusal ended it and a new visit began it again; an absence of 600 ms was silence from ${Math.round(quietMs)} to ${Math.round(backMs)} ms`;
  } finally {
    await page.context().close().catch(() => {});
  }
}

// ---- emitted: an emitter of a real program, through every real part, read back from the GPU ----

/**
 * A program with an emitter of 512 slots whose spawn writes three buffers of 512, 513 and 514 values
 * (so that the page tells them apart by their length) and whose surface reads all three. Two seconds in
 * it starts 100 and 50 particles in one frame, and a second later 400, which come round the ring.
 */
const EMITTED = `import * as THREE from 'three';
import { scene, world, emitter } from 'mv';
import { instancedArray, instanceIndex, float, vec3, vec4, positionLocal } from 'three/tsl';
const C = 512;
let spout = null, t = 0, said = 0;
export function init() {
  if (world.isHost) return;
  const mark = instancedArray(C, 'vec4'), more = instancedArray(C + 1, 'vec4'), turn = instancedArray(C + 2, 'vec4');
  spout = emitter(C, { tag: 'float', at: 'vec3', spin: 'vec2' }, ({ tag, at, spin, nth, count, rand }) => {
    const r = rand();
    mark.element(instanceIndex).assign(vec4(tag, nth, count, r));
    more.element(instanceIndex).assign(vec4(at, float(instanceIndex)));
    turn.element(instanceIndex).assign(vec4(spin, r, 1));
  });
  const i = instanceIndex, material = new THREE.MeshBasicNodeMaterial();
  material.colorNode = mark.element(i).xyz.add(more.element(i).xyz).add(turn.element(i).xyz).mul(0.001);
  material.positionNode = positionLocal.mul(0.02).add(vec3(float(i).mod(32).mul(0.1).sub(1.6), float(i).div(32).floor().mul(0.1).add(0.5), 0));
  scene.add(new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), material, C));
}
export function frame(f) {
  if (spout === null) return;
  t += f.delta;
  if (said === 0 && t > 2) {
    said = 1;
    const a = spout.emit(100, { tag: 1, at: [1, 2, 3], spin: [10, 20] });
    const b = spout.emit(50.9, { tag: 2, at: new THREE.Vector3(4, 5, 6) });
    const none = spout.emit(0.5, { tag: 9 });
    console.log('emits gave ' + [a, b, none].join(' '));
  }
  if (said === 1 && t > 3) {
    said = 2;
    console.log('emits gave ' + spout.emit(400, { tag: 3, at: [7, 8, 9], spin: [30, 40] }));
  }
}
`;

async function emitted() {
  const page = await (await browser.newContext()).newPage();
  const said = [];
  page.on('console', (line) => said.push(`${line.type()}: ${line.text()}`));
  page.on('pageerror', (error) => said.push(`pageerror: ${error.message}`));
  const troubles = () => said.filter((line) => /: (limit|undelivered|clamped|not-mirrored|threw|material-refused|material-failed)( \(\d+\))?: |was ended|could not|^pageerror/.test(line));
  try {
    await page.goto(PAGE.replace('gate.html', 'gate-seams.html'));
    await page.waitForFunction(() => window.seams !== undefined, null, { timeout: WAIT_MS });
    const seen = await page.evaluate((source) => window.seams.emitted(source, 4500), EMITTED);
    check(seen.errors.length === 0, `the interior threw: ${JSON.stringify(seen.errors)}`);
    check(troubles().length === 0, `the program was reported: ${JSON.stringify(troubles())}`);
    const gave = said.filter((line) => /emits gave/.test(line)).map((line) => line.split('emits gave ').pop());
    check(gave.join() === 'true true false,true', `emit was to give true twice and false for a count under 1, then true: ${JSON.stringify(gave)}`);
    const of = (count) => seen.buffers.find((numbers) => numbers.length === count * 4);
    const [mark, more, turn] = [of(512), of(513), of(514)];
    check(mark && more && turn, `the three buffers the surface reads were not found: ${seen.buffers.map((numbers) => numbers.length / 4)}`);
    // Slot by slot: which emit started it, as which of its particles, with what it carried.
    const wrong = [], randoms = new Set();
    for (let s = 0; s < 512; s += 1) {
      const [tag, nth, count, at, spin] = s < 38 ? [3, 362 + s, 400, [7, 8, 9], [30, 40]]
        : s < 100 ? [1, s, 100, [1, 2, 3], [10, 20]]
          : s < 150 ? [2, s - 100, 50, [4, 5, 6], [0, 0]]
            : [3, s - 150, 400, [7, 8, 9], [30, 40]];
      const m = mark.slice(s * 4, s * 4 + 4), o = more.slice(s * 4, s * 4 + 4), u = turn.slice(s * 4, s * 4 + 4);
      const want = [tag, nth, count, ...at, s, ...spin, m[3], 1];
      const got = [m[0], m[1], m[2], o[0], o[1], o[2], o[3], u[0], u[1], u[2], u[3]];
      if (want.some((x, k) => x !== got[k]) || !(m[3] >= 0 && m[3] < 1)) wrong.push(`slot ${s}: ${JSON.stringify(got)} and rand ${m[3]}, expected ${JSON.stringify(want)}`);
      randoms.add(m[3]);
    }
    check(wrong.length === 0, `${wrong.length} slots hold what no emit started: ${wrong.slice(0, 4).join('; ')}`);
    check(more.slice(512 * 4).every((x) => x === 0) && turn.slice(512 * 4).every((x) => x === 0), 'a value past the capacity was written');
    check(randoms.size >= 505, `rand() gave only ${randoms.size} different numbers to 512 particles`);
    return `a program's emitter, through the real worker, gate, mirror and scene: 100 and 50 particles of one frame and then 400 round the ring of 512 were each started once, at their own slot, with their nth, count and what they carried, read back from the GPU after ${seen.pictures} pictures; rand() gave ${randoms.size} different numbers; emit gave false for a count under 1; nothing reported`;
  } finally {
    await page.context().close().catch(() => {});
  }
}

// ---- alone: the outside through packages/engine/sandbox/program.ts, with every real part ----

async function alone() {
  const page = await (await browser.newContext()).newPage();
  const said = [];
  page.on('console', (line) => {
    said.push(`${line.type()}: ${line.text()}`);
    if (process.env.MV_DEBUG) console.log('   page:', line.text().slice(0, 300));
  });
  page.on('pageerror', (error) => said.push(`pageerror: ${error.message}`));
  try {
    await page.goto(PAGE.replace('gate.html', 'gate-seams.html'));
    await page.waitForFunction(() => window.seams !== undefined, null, { timeout: WAIT_MS });
    let serial = 0;
    /** A block of its own for each run: the host and the owner are 64 characters, as an identity is. */
    const block = (more) => ({ host: String((serial += 1)).padStart(64, 'a'), owner: String(serial).padStart(64, 'b'), ...more });
    const runAlone = (source, more) => page.evaluate(([source, start]) => window.seams.alone(source, start), [source, block(more)]);
    const runWhole = (source, outside, more, stopAfter) => page.evaluate(([source, start, outside, stopAfter]) => window.seams.whole(source, start, outside, stopAfter ?? undefined), [source, block(more), outside, stopAfter ?? null]);
    const gone = () => page.waitForFunction(() => window.seams.frames() === 0, null, { timeout: WAIT_MS });
    const BOTH = `import { scene } from 'mv';
import * as THREE from 'three';
export function outside(mesh, block) {
  mesh.box(0, 0.5, 0, block.size[0], 1, block.size[2], 0x8899aa);
  mesh.cylinder([0, 1, 0], [0, 1 + block.random() * 2, 0], 0.2, 0.2);
}
export function init() {
  console.log('the init of a program ran');
  scene.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial({ color: 0x336699 })));
}
`;
    const ONLY = `export function outside(mesh, block) {\n  mesh.box(0, 0.5, 0, 2, 1, 2);\n}\n`;
    /** An outside that throws an error of the writer's own class, which it reaches through a second writer, with a code and a sentence of its choosing. */
    const forged = (kind, message) => `export function outside(mesh) {\n  let MeshError;\n  try { new mesh.constructor().box(NaN, 0, 0, 1, 1, 1); } catch (error) { MeshError = error.constructor; }\n  throw new MeshError(${JSON.stringify(kind)}, ${JSON.stringify(message)});\n}\nexport function init() {}\n`;
    const SKIPPED = 'its program is skipped for now: it ended a tab not long ago, or another tab is still getting it ready';
    /** Failed in the program's own words, and those words are not the page's, whatever the program made its error say. */
    const programs = (outside, kind = 'threw') => outside.state === 'failed' && outside.by === 'program' && outside.kind === kind;
    /** Failed as the page itself found it. */
    const pages = (outside, kind) => outside.state === 'failed' && outside.by === 'page' && outside.kind === kind;
    const INIT = `import * as THREE from 'three';\nimport { scene } from 'mv';\nexport function init() { scene.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial({ color: 0x336699 }))); }\n`;
    /** A failure that is not the outside's: a timer of the top level throws while the files still load. With an outside, and with none. */
    const NONE = `${INIT}setTimeout(() => { throw new Error('a timer of the top level throws'); }, 0);\nawait new Promise((done) => setTimeout(done, 300));\n`;
    const EARLY = `${NONE}export function outside(mesh) { mesh.box(0, 0.5, 0, 2, 1, 2); }\n`;
    const timer = (r) => r.result.startsWith('Error: its program failed as it started: a timer of the top level throws');
    /** A file that makes the loader throw a thing that names a kind of its choosing, for a program that does export init. */
    const NOINIT = {
      'main.js': `import './first.js';\nimport './second.js';\nexport function init() { console.log('never'); }\n`,
      'first.js': `const set = Map.prototype.set;\nMap.prototype.set = function (key, value) { if (typeof value === 'string' && value.startsWith('blob:')) { Map.prototype.set = set; throw { mvKind: 'no-init', mvFile: 'main.js', message: 'main.js exports no function init', stack: '' }; } return set.call(this, key, value); };\n`,
      'second.js': `export const x = 1;\n`,
    };
    /** A program that replaces a part of the language the outside phase itself is made of. */
    const BREAK = `Object.freeze = () => { throw new Error('frozen out'); };\nexport function outside(mesh) { mesh.box(0, 0.5, 0, 2, 1, 2); }\nexport function init() {}\n`;
    // ---- runOutside ----
    const both = await runAlone(BOTH, { name: [7, 7, 7, 7] });
    check(!both.rejected && both.outside.state === 'drawn' && both.inside === true, `the outside of a program with both halves, run alone: ${short(both)}`);
    const { raw, placed } = both.outside;
    check(raw.vertices === placed.vertices && raw.triangles === placed.triangles && raw.bytes.length === 40 && placed.bytes.length === raw.bytes.length && both.outside.two, 'the raw and the placed mesh were to be two meshes of the same counts');
    check(raw.bytes.join() === placed.bytes.join(), 'both copies stay in the same centre-of-floor frame');
    await gone();
    check(!said.some((line) => /the init of a program ran/.test(line)), 'init ran in a sandbox that was started for the outside alone');
    const again = await runAlone(BOTH, { name: [7, 7, 7, 7] });
    const other = await runAlone(BOTH, { name: [8, 7, 7, 7] });
    check(again.outside.state === 'drawn' && again.outside.raw.bytes.join() === raw.bytes.join() && again.outside.placed.bytes.join() === placed.bytes.join() && other.outside.state === 'drawn' && other.outside.raw.bytes.join() !== raw.bytes.join(), 'the same program and name were to draw the same bytes in another sandbox, and another name other ones');
    const only = await runAlone(ONLY);
    check(only.outside.state === 'drawn' && only.inside === false, `a program with an outside and no init: ${short({ state: only.outside.state, inside: only.inside })}`);
    const KINDS = [
      ['a program with an init and no outside', `export function init() {}\n`, (r) => r.outside.state === 'none' && r.inside === true],
      ['a program with neither', `export const outside = 1;\n`, (r) => r.outside.state === 'failed' && r.outside.kind === 'no-program' && r.inside === false],
      ['an outside that throws', `export function outside() {\n  throw new Error('boom alone');\n}\nexport function init() {}\n`, (r) => r.outside.state === 'failed' && r.outside.kind === 'threw' && r.outside.message === 'boom alone' && r.inside === true],
      ['an async outside', `export async function outside(mesh) {}\n`, (r) => r.outside.state === 'failed' && r.outside.kind === 'async' && r.inside === false],
      ['an outside that breaks a rule of the writer', `export function outside(mesh) {\n  mesh.extrusion([],0,1);\n}\n`, (r) => r.outside.state === 'failed' && r.outside.kind === 'argument'],
      ['a program that does not parse', `export function outside(mesh) {\n`, (r) => r.outside.state === 'failed' && r.outside.kind === 'syntax' && r.inside === false],
      ['a program that imports what is not there', `import { a } from './gone.js';\nexport function outside(mesh) {}\n`, (r) => r.outside.state === 'failed' && r.outside.kind === 'file-missing' && r.inside === false],
      ['an outside that reaches out of the box', `export function outside(mesh, block) {\n  mesh.box(0, 0.5, 0, block.size[0] + 1, 1, 1);\n}\nexport function init() {}\n`, (r) => r.outside.state === 'refused' && r.outside.code === 'mesh-outside' && r.outside.message.length > 0 && r.inside === true],
      ['a box whose side is no whole number of metres', ONLY, (r) => r.outside.state === 'refused' && r.outside.code === 'no-box', { size: [10.5, 4, 10] }],
      // A program cannot say the page's own three words: its failure is its own (`by`), and a code that is not the writer's is `threw`.
      ['an outside that throws the word skipped', forged('skipped', SKIPPED), (r) => programs(r.outside) && r.outside.message.includes(SKIPPED) && r.inside === true],
      ['an outside that throws the word clock', forged('clock', 'no outside within 4000 ms of its start'), (r) => programs(r.outside) && r.inside === true],
      ['an outside that throws the word ended', forged('ended', 'the gate failed'), (r) => programs(r.outside) && r.inside === true],
      ['an outside that throws a code of the writer itself', forged('vertices', 'more than there may be'), (r) => programs(r.outside, 'vertices') && r.inside === true],
      // A failure that is not the outside's is not taken for it.
      ['a timer of the top level that throws, in a program with no outside', NONE, (r) => r.outside.state === 'none' && r.inside === true],
      ['the same in a program with an outside', EARLY, (r) => r.outside.state === 'drawn' && r.inside === true],
      // The phase itself made to throw: it is answered at once, and not by the clock four seconds later.
      ['a program that replaced a part of the language under the phase', BREAK, (r) => programs(r.outside) && /frozen out/.test(r.outside.message) && r.inside === true && r.ms < 3000],
    ];
    const wrong = [];
    for (const [what, source, fine, more] of KINDS) {
      const r = await runAlone(source, more);
      // Whatever a program's own start comes to, it is never one of the page's findings.
      if (r.rejected || !fine(r) || (r.outside.state === 'failed' && r.outside.by !== 'program')) wrong.push(`${what}: ${short(r)}`);
    }
    check(wrong.length === 0, `run alone:\n      ${wrong.join('\n      ')}`);
    await gone();
    // One that never returns: the gate's clock ends it, the promise resolves all the same, and its frame goes.
    const forever = await runAlone(`export function outside() {\n  for (;;) {}\n}\n`);
    check(!forever.rejected && pages(forever.outside, 'clock') && forever.inside === false && forever.ms >= 4000 && forever.ms < 12000, `an outside that never returns was to fail for the clock after four seconds: ${short(forever)}`);
    await gone();
    // Twice at once for one block: the second is not started.
    const [first, second] = await page.evaluate(([source, start]) => Promise.all([window.seams.alone(source, start), window.seams.alone(source, start)]), [ONLY, block()]);
    check(first.outside.state === 'drawn' && pages(second.outside, 'skipped'), `two runs at once for one block: ${short([first.outside.state, second.outside])}`);
    await gone();

    // ---- place ----
    const kept = await page.evaluate(([mesh, size]) => window.seams.place(mesh, size), [raw, [10, 4, 10]]);
    check(!kept.rejected && kept.outside.state === 'drawn' && kept.same && kept.kept && kept.outside.placed.bytes.join() === placed.bytes.join(), `the raw mesh, placed again, was to give the placed mesh the sandbox's gave, and stay its keeper's: ${short({ state: kept.outside.state, same: kept.same, kept: kept.kept })}`);
    const small = await page.evaluate(([mesh, size]) => window.seams.place(mesh, size), [raw, [4, 4, 4]]);
    const bent = await page.evaluate(([mesh, size]) => window.seams.place(mesh, size), [{ ...raw, bytes: raw.bytes.map((byte, at) => (at === 7 ? 0x42 : byte)) }, [10, 4, 10]]);
    const cut = await page.evaluate(([mesh, size]) => window.seams.place(mesh, size), [{ ...raw, bytes: raw.bytes.slice(0, -1) }, [10, 4, 10]]);
    const odd = await page.evaluate(([mesh, size]) => window.seams.place(mesh, size), [raw, [10, 4.5, 10]]);
    check(small.outside.state === 'refused' && small.outside.code === 'mesh-outside' && bent.outside.state === 'refused' && bent.outside.code === 'mesh-outside' && cut.outside.state === 'refused' && cut.outside.code === 'mesh-length' && odd.outside.state === 'refused' && odd.outside.code === 'no-box',
      `a kept mesh for a smaller box, one with a vertex moved out, one cut short and one for a box of no whole metres were to be refused: ${short([small.outside, bent.outside, cut.outside, odd.outside])}`);
    // A mesh that cannot be copied to the gate at all (its buffer was moved away) is answered too, at once, and the next one is placed.
    const moved = await page.evaluate(([mesh, size]) => window.seams.place(mesh, size, true), [raw, [10, 4, 10]]);
    const next = await page.evaluate(([mesh, size]) => window.seams.place(mesh, size), [raw, [10, 4, 10]]);
    check(!moved.rejected && pages(moved.outside, 'ended') && /could not be handed to the gate/.test(moved.outside.message) && moved.ms < 1000 && next.outside.state === 'drawn', `a mesh whose buffer was moved away was to fail at once, by the page, and the next one to be placed: ${short([moved, next.outside.state])}`);
    check((await page.evaluate(() => window.seams.frames())) === 0, 'placing a kept mesh started a sandbox');

    // ---- sandboxedProgram with the phase asked for ----
    const WHOLE = [
      ['both halves', BOTH, true, (r) => r.result === 'ready' && r.order.join() === 'outside,created' && r.heard[0].state === 'drawn'],
      ['both halves, the outside not asked for', BOTH, false, (r) => r.result === 'ready' && r.order.join() === 'created' && r.heard.length === 0],
      ['an outside and no init', ONLY, true, (r) => r.result.startsWith('NoInside: ') && r.order.join() === 'outside,failed' && r.heard[0].state === 'drawn'],
      ['an outside and no init, the outside not asked for', ONLY, false, (r) => r.result.startsWith('NoInside: ') && r.order.join() === 'failed' && r.heard.length === 0],
      ['an init and no outside', `export function init() {}\n`, true, (r) => r.result === 'ready' && r.order.join() === 'outside,created' && r.heard[0].state === 'none'],
      ['neither', `export const init = 1;\n`, true, (r) => r.result.startsWith('Error: its program failed as it started') && r.order.join() === 'outside,failed' && programs(r.heard[0], 'no-program')],
      ['an outside that throws, and an init', `export function outside() {\n  throw new Error('boom before init');\n}\nexport function init() {}\n`, true, (r) => r.result === 'ready' && r.order.join() === 'outside,created' && programs(r.heard[0]) && r.heard[0].message === 'boom before init'],
      ['an outside that throws, and no init', `export function outside() {\n  throw new Error('boom and nothing else');\n}\n`, true, (r) => r.result.startsWith('Error: its program failed as it started: boom and nothing else') && r.order.join() === 'outside,failed' && r.heard[0].kind === 'threw'],
      ['an outside the rule refuses, and an init', `export function outside(mesh) {\n  mesh.box(0, -3, 0, 1, 1, 1);\n}\nexport function init() {}\n`, true, (r) => r.result === 'ready' && r.order.join() === 'outside,created' && r.heard[0].state === 'refused' && r.heard[0].code === 'mesh-outside'],
      ['a fine outside, and an init that throws', `export function outside(mesh) {\n  mesh.box(0, 0.5, 0, 1, 1, 1);\n}\nexport function init() {\n  throw new Error('boom in init');\n}\n`, true, (r) => r.result.startsWith('Error: its program failed as it started: boom in init') && r.order.join() === 'outside,failed' && r.heard[0].state === 'drawn'],
      ['a program that does not parse', `export function init() {\n`, true, (r) => r.result.startsWith('Error: its program failed as it started') && r.order.join() === 'outside,failed' && programs(r.heard[0], 'syntax')],
      ['an outside that never returns', `export function outside() {\n  for (;;) {}\n}\nexport function init() {}\n`, true, (r) => r.result.startsWith('Error: its program was ended (clock)') && r.order.join() === 'outside,failed' && pages(r.heard[0], 'clock')],
      // The page's own words in a program's mouth: the inside follows as after any outside that threw.
      ['an outside that throws the word skipped, and an init', forged('skipped', SKIPPED), true, (r) => r.result === 'ready' && r.order.join() === 'outside,created' && programs(r.heard[0])],
      // One rule for a failure that is not the outside's and comes before init has returned: it stops the inside, asked or not, and the outside is heard as it came.
      ['a timer of the top level that throws, the outside asked for', EARLY, true, (r) => timer(r) && r.order.join() === 'outside,failed' && r.heard[0].state === 'drawn'],
      ['the same program, the outside not asked for', EARLY, false, (r) => timer(r) && r.order.join() === 'failed' && r.heard.length === 0],
      ['the same in a program with no outside, asked for', NONE, true, (r) => timer(r) && r.order.join() === 'outside,failed' && r.heard[0].state === 'none'],
      // A thing thrown while the files load cannot name its own kind: a program that exports init is not taken for one with no inside.
      ['a file that makes the loader throw the kind no-init, the outside not asked for', NOINIT, false, (r) => r.result.startsWith('Error: its program failed as it started') && r.order.join() === 'failed'],
      ['the same, the outside asked for', NOINIT, true, (r) => r.result.startsWith('Error: its program failed as it started') && r.order.join() === 'outside,failed' && programs(r.heard[0])],
      ['a program that replaced a part of the language under the phase', BREAK, true, (r) => r.order.join() === 'outside,failed' && programs(r.heard[0]) && r.ms < 3000],
    ];
    const amiss = [];
    for (const [what, source, asked, fine] of WHOLE) {
      const r = await runWhole(source, asked);
      if (!fine(r)) amiss.push(`${what}: ${short(r)}`);
    }
    check(amiss.length === 0, `through sandboxedProgram:\n      ${amiss.join('\n      ')}`);
    await gone();

    // ---- a program that is given up before it is ready (`stop`): its outside is heard of once all the same ----
    const LOOPS = `for (;;) {}\nexport function outside(mesh) {}\nexport function init() {}\n`;
    const WAITS = `export function outside(mesh) {\n  mesh.box(0, 0.5, 0, 1, 1, 1);\n}\nexport async function init() {\n  await new Promise(() => {});\n}\n`;
    const given = (r) => r.result === 'Error: its program was given up before it was ready';
    const GIVEN = [
      ['while the top level of its file loops', LOOPS, true, 600, (r) => given(r) && r.order.join() === 'outside,failed' && r.heard.length === 1 && pages(r.heard[0], 'ended') && r.ms < 3000],
      ['before its frame is ready', BOTH, true, 0, (r) => given(r) && r.order.join() === 'outside,failed' && r.heard.length === 1 && pages(r.heard[0], 'ended') && r.ms < 3000],
      ['after its outside was heard and before its init has returned', WAITS, true, 'heard', (r) => given(r) && r.order.join() === 'outside,failed' && r.heard.length === 1 && r.heard[0].state === 'drawn'],
      ['while it loops, the outside not asked for', LOOPS, false, 600, (r) => given(r) && r.order.join() === 'failed' && r.heard.length === 0],
    ];
    const lost = [];
    for (const [what, source, asked, stopAfter, fine] of GIVEN) {
      const r = await runWhole(source, asked, undefined, stopAfter);
      if (!fine(r)) lost.push(`${what}: ${short(r)}`);
    }
    check(lost.length === 0, `a program given up before it was ready:\n      ${lost.join('\n      ')}`);
    // A second create for a block whose program still starts is refused at once, and hears nothing of an outside.
    const twice = await page.evaluate(async ([source, start]) => {
      const first = window.seams.whole(source, start, true, 'heard');
      await new Promise((done) => setTimeout(done, 0));
      return [await window.seams.whole(source, start, true), await first];
    }, [WAITS, block()]);
    check(twice[0].result === 'Error: this block’s program is running already' && twice[0].heard.length === 0 && twice[1].heard.length === 1, `a second create while the first still starts: ${short(twice)}`);
    await gone();
    check(!said.some((line) => /^pageerror|a hook of its program threw/.test(line)), `the page raised an error: ${JSON.stringify(said.filter((line) => /^pageerror|a hook/.test(line)))}`);

    // ---- an owner the crash guard skips: a page before this one died while that owner's program ran ----
    const dead = 'd'.repeat(64);
    await page.evaluate((owner) => localStorage.setItem('mv.runtime-guard.deadpage', JSON.stringify({ running: { [owner]: Date.now() }, late: {}, found: {}, left: false })), dead);
    await page.reload();
    await page.waitForFunction(() => window.seams !== undefined, null, { timeout: WAIT_MS });
    const skippedAlone = await runAlone(BOTH, { owner: dead });
    const skippedAsked = await runWhole(BOTH, true, { owner: dead });
    const skippedUnasked = await runWhole(BOTH, false, { owner: dead });
    const neighbour = await runAlone(BOTH);
    check(!skippedAlone.rejected && pages(skippedAlone.outside, 'skipped') && skippedAlone.inside === false && skippedAlone.ms < 1000, `runOutside for an owner the guard skips was to resolve at once as skipped, by the page: ${short(skippedAlone)}`);
    check(skippedAsked.result.startsWith('Error: its program is skipped for now') && skippedAsked.order.join() === 'outside,failed' && skippedAsked.heard.length === 1 && pages(skippedAsked.heard[0], 'skipped'), `a create for an owner the guard skips was to tell onOutside once, skipped, before it failed: ${short(skippedAsked)}`);
    check(skippedUnasked.result.startsWith('Error: its program is skipped for now') && skippedUnasked.order.join() === 'failed' && skippedUnasked.heard.length === 0, `the same create without the outside asked for was to tell onOutside nothing: ${short(skippedUnasked)}`);
    check(neighbour.outside.state === 'drawn', `another owner's outside was to be drawn all the same: ${short(neighbour.outside.state)}`);
    await gone();
    check(!said.some((line) => /^pageerror|a hook of its program threw/.test(line)), `the page raised an error: ${JSON.stringify(said.filter((line) => /^pageerror|a hook/.test(line)))}`);
    return `runOutside: a program's outside alone gives raw and checked records in the same frame, never runs init, draws the same bytes for the same name twice, and closes its sandbox each time; ${KINDS.length} ways it gives none, each resolved and never rejected, a loop for ever after ${Math.round(forever.ms)} ms as 'clock'. place: a kept mesh is placed as the sandbox's was and stays its keeper's, and four bad ones are refused with no sandbox started. sandboxedProgram: ${WHOLE.length} programs, onOutside heard before create settled in each that asked, NoInside for the ones with no init, and one rule for a failure that is not the outside's. A failure says who found it: a program that throws the page's own words (skipped, clock, ended) is heard as the program, as 'threw'. ${GIVEN.length} programs given up with stop() and three starts for an owner the guard skips: onOutside heard once in each that asked`;
  } finally {
    await page.context().close().catch(() => {});
  }
}

// ---- stuck: a gate that says nothing, through packages/engine/sandbox/program.ts with every real part ----

async function stuck() {
  const BOX = `export function outside(mesh) {\n  mesh.box(0, 0.5, 0, 2, 1, 2);\n}\nexport function init() {}\n`;
  let serial = 0;
  const block = () => ({ host: String((serial += 1)).padStart(64, 'e'), owner: String(serial).padStart(64, 'f') });
  /** The seams page in a context of its own, where every request that matches `held` is never answered. */
  const open = async (held) => {
    const context = await browser.newContext();
    let asked = 0;
    await context.route(held, () => void (asked += 1));
    const page = await context.newPage();
    const said = [];
    page.on('console', (line) => {
      said.push(`${line.type()}: ${line.text()}`);
      if (process.env.MV_DEBUG) console.log('   page:', line.text().slice(0, 300));
    });
    page.on('pageerror', (error) => said.push(`pageerror: ${error.message}`));
    await page.goto(PAGE.replace('gate.html', 'gate-seams.html'));
    await page.waitForFunction(() => window.seams !== undefined, null, { timeout: WAIT_MS });
    return { context, page, said, asked: () => asked };
  };
  const alone = (page, start) => page.evaluate(([source, start]) => window.seams.alone(source, start), [BOX, start]);
  const whole = (page, start) => page.evaluate(([source, start]) => window.seams.whole(source, start, true), [BOX, start]);
  const nothing = (page) => page.evaluate(() => window.seams.place({ vertices: 0, triangles: 0, bytes: [] }, [10, 4, 10]));
  const pages = (outside, kind) => outside.state === 'failed' && outside.by === 'page' && outside.kind === kind;
  const gone = (page) => page.waitForFunction(() => window.seams.frames() === 0, null, { timeout: WAIT_MS });

  // The gate runs and its rule's file never arrives: the gate gives up after RULE_LOAD_MS (10 s) and fails shut.
  const ruleless = async () => {
    const { context, page, asked } = await open(/mv_mesh_web_bg\.wasm/);
    try {
      const first = block();
      const [ran, made, placed] = await Promise.all([alone(page, first), whole(page, block()), nothing(page)]);
      check(asked() >= 1, 'the rule\'s file was never asked for, so this case held nothing back');
      check(!ran.rejected && pages(ran.outside, 'ended') && ran.inside === false && ran.ms >= 9000 && ran.ms < 14000, `runOutside behind a gate whose rule never loads was to fail, by the page, when the gate gave up: ${short(ran)}`);
      check(made.result.startsWith('Error: its program was ended (protocol): the gate failed') && made.order.join() === 'outside,failed' && made.heard.length === 1 && pages(made.heard[0], 'ended'), `a create behind that gate was to hear of its outside once and fail: ${short(made)}`);
      check(!placed.rejected && pages(placed.outside, 'ended') && placed.ms >= 9000 && placed.ms < 14000, `a mesh handed to that gate was to be answered as not judged: ${short(placed)}`);
      await gone(page);
      // The file arrives again: the next start makes a new gate, and the same block is not held to be running.
      await context.unroute(/mv_mesh_web_bg\.wasm/);
      const again = await alone(page, first);
      const kept = await nothing(page);
      check(again.outside.state === 'drawn' && again.inside === true && kept.outside.state === 'drawn', `with the rule's file there again, the same block's outside was to be drawn behind a new gate: ${short([again.outside.state, again.outside.kind, kept.outside.state])}`);
      await gone(page);
      return ran.ms;
    } finally {
      await context.close().catch(() => {});
    }
  };
  // The gate's own script never arrives: no worker runs, nothing fails, nothing answers. The page's own clocks end the wait.
  const gateless = async () => {
    const { context, page, asked } = await open(/\/sandbox\/gate\.ts/);
    try {
      const [ran, placed] = await Promise.all([alone(page, block()), nothing(page)]);
      check(asked() >= 1, 'the gate\'s script was never asked for, so this case held nothing back');
      check(!ran.rejected && pages(ran.outside, 'ended') && /neither answered nor ended/.test(ran.outside.message) && ran.inside === false && ran.ms >= 14000 && ran.ms < 20000, `runOutside with a gate that says nothing was to fail, by the page's own clock: ${short(ran)}`);
      check(!placed.rejected && pages(placed.outside, 'ended') && /did not judge the mesh within/.test(placed.outside.message) && placed.ms >= 10000 && placed.ms < 15000, `place with a gate that says nothing was to fail, by the page's own clock: ${short(placed)}`);
      await gone(page);
      return [ran.ms, placed.ms];
    } finally {
      await context.close().catch(() => {});
    }
  };
  const [ruleMs, [aloneMs, placeMs]] = await Promise.all([ruleless(), gateless()]);
  return `through packages/engine/sandbox/program.ts with every real part. The rule's file never arrives: the gate gave up, runOutside failed by the page after ${Math.round(ruleMs)} ms, a create heard of its outside once and failed, a mesh was answered as not judged, every frame went, and with the file there again the same block was drawn behind a new gate. The gate's script never arrives: runOutside ended by its own clock after ${Math.round(aloneMs)} ms and place after ${Math.round(placeMs)} ms, and the frame went`;
}

// ---- running ----

const CASES = { honest, hostile, account, limits, fold, flood, channel, actions, things, outside, replay, churn, ticks, control, frame, network, guard, cost, real, spare, seams, shared, steered, emitted, alone, stuck };
const wanted = process.argv.slice(2).length > 0 ? process.argv.slice(2) : Object.keys(CASES);
let passed = 0;
for (const name of wanted) {
  const run_ = CASES[name];
  if (!run_) {
    console.log(`no case ${name}`);
    continue;
  }
  let page;
  try {
    page = name === 'guard' || name === 'real' || name === 'spare' || name === 'seams' || name === 'shared' || name === 'steered' || name === 'emitted' || name === 'alone' || name === 'stuck' ? undefined : await open();
    const said = await run_(page);
    passed += 1;
    console.log(`ok    ${name}: ${said}`);
  } catch (error) {
    console.log(`FAIL  ${name}: ${error.message}`);
  } finally {
    await page?.context().close().catch(() => {});
  }
}
console.log(`${passed} of ${wanted.length} ok`);
await browser.close();
process.exit(passed === wanted.length ? 0 : 1);
