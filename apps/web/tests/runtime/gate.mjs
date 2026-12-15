// Checks the wall between a block's program and the page: the gate's checks (engine/sandbox/checks.ts),
// the sandbox's frame and its policy (engine/sandbox/sandboxes.ts, inside/frame.js) and the crash guard
// (engine/sandbox/guard.ts), in a real browser, with stand-in sandboxes (see gate-page.ts).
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
//   ticks     Only the entered sandbox is ticked; a slow one never has more than two unanswered.
//   frame     A second window message ends the sandbox; a sandbox that never answers 'stop' is
//             removed; an honest one leaves no mark.
//   network   From a hostile worker in the real frame nothing reaches a server and nothing is stored.
//   guard     A second page gets an interior while the first holds its mark; after the first
//             crashed, a third skips that host.
//   cost      What the checks cost on the gate's thread (printed, not judged).
//   real      One small program through engine/sandbox/host.ts as the page will use it: the real
//             worker script, the real gate, the real table of operations (gate-real.html).
//
//   NODE_PATH=/path/to/node_modules node apps/web/tests/runtime/gate.mjs [case ...]
//
// Environment: MV_WEB_URL (the dev server, default http://127.0.0.1:7701/), MV_DEBUG (print the page's console).
// Exits 0 if every case passes, 1 otherwise.

import { createSocket } from 'node:dgram';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const PAGE = `${process.env.MV_WEB_URL ?? 'http://127.0.0.1:7701/'}tests/runtime/gate.html`;
const WAIT_MS = 30_000;
/** engine/sandbox/checks.ts THING_BYTES. */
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
/** Runs one program in a sandbox of its own and gives what the main thread saw of it. */
async function run(page, runtime, code, { enter = false, keep = false } = {}) {
  const host = `host-${(serial += 1)}`;
  const opened = await page.evaluate(([runtime, host, code]) => window.mvt.open(runtime, host, `owner-of-${host}`, code), [runtime, host, code]);
  check(opened, `${host} was not opened`);
  if (enter) await page.evaluate(([runtime, host]) => window.mvt.enter(runtime, host), [runtime, host]);
  await page.waitForFunction((host) => window.mvt.over(host), host, { timeout: WAIT_MS });
  const events = await page.evaluate((host) => window.mvt.events(host), host);
  if (!keep) await page.evaluate(([runtime, host]) => window.mvt.close(runtime, host), [runtime, host]);
  return { host, ...events };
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

const SMALL = { objects: 4, lights: 2, triangles: 100, instances: 10, bytes: 100_000, textureSide: 64, shadowLights: 1, shadowSide: 512, materials: 3, nodes: 4, nodeCost: 6, materialTextures: 2, frameBytes: 1024, soundSeconds: 2, voices: 1, programBytes: 100_000 };
const refusedMagenta = (events) => dropped('material-refused')(events) ?? (last(made(events, 'mat', 2))?.colors.color.join() === '1,0,1' ? null : 'the material was not made plain magenta');
const LIMITED = [
  ['objects (a slot at the limit)', `base(); make(obj(2, 4)); done()`, dropped('limit', 'obj', 2)],
  ['lights', `make(light(1, 0), light(2, 1), light(3, 2)); done()`, dropped('limit', 'light', 3)],
  ['triangles', `base(); make(tri(2, 303), obj(2, 1, 2)); done()`, dropped('limit', 'obj', 2)],
  ['triangles (a geometry sent again larger)', `base(); make(tri(1, 303)); done()`, (events) => dropped('limit')(events) ?? (made(events, 'geom', 1).length === 1 && last(events.batches).held.triangles === 1 ? null : 'the larger geometry replaced the one that was drawn')],
  ['instances', `base(); const o = obj(2, 1, 2); o.kind = 'inst'; o.count = 11; make(inst(2, 11), o); done()`, dropped('limit', 'obj', 2)],
  ['bytes (a geometry)', `make(tri(1, 20000)); done()`, (events) => dropped('limit', 'geom', 1)(events) ?? (last(events.batches).held.bytes === 0 ? null : 'the account kept its bytes')],
  ['bytes (a texture)', `make(tex(1, 64, 64), tex(2, 64, 64), tex(3, 64, 64), tex(4, 64, 64), tex(5, 64, 64)); done()`, dropped('limit', 'tex', 5)],
  ['textureSide', `make(tex(1, 128, 2)); done()`, dropped('limit', 'tex', 1)],
  ['shadowLights', `make(light(1, 0, shadow()), light(2, 1, shadow())); done()`,
    (events) => dropped('limit')(events) ?? (made(events, 'light', 1)[0]?.shadow !== null && made(events, 'light', 2)[0]?.shadow === null ? null : 'the second light was to shine without a shadow')],
  ['shadowSide', `make(light(1, 0, shadow(1024))); done()`, clamped('light', 1, (l) => l.shadow.head[0] === 512)],
  ['materials', `make(mat(1), mat(2), mat(3), mat(4)); done()`, dropped('limit', 'mat', 4)],
  ['nodes', `make(mat(1)); const m = mat(2); m.nodes = { colorNode: [{ o: 'const' }, { o: 'const' }, { o: 'const' }, { o: 'const' }, { o: 'const' }] }; make(m); done()`, refusedMagenta],
  ['nodeCost', `make(tex(1)); const m = mat(2); m.nodes = { colorNode: [{ o: 'tex', r: 1 }, { o: 'tex', r: 1 }] }; make(m); done()`, refusedMagenta],
  ['materialTextures', `make(tex(1), tex(2), tex(3)); const m = mat(2, 'standard'); m.maps = { map: 1, normalMap: 2 }; m.nodes = { colorNode: [{ o: 'tex', r: 3 }] }; make(m); done()`, refusedMagenta],
  ['frameBytes', `base(); make(obj(2, 1), obj(3, 2), obj(4, 3)); up({ t: 'state', n: 0, s: state({ slots: new Uint32Array(20).fill(0), m: new Float32Array(320) }) }); done()`, noState('limit')],
  ['soundSeconds', `make(sound(1, 8000), sound(2, 9000)); done()`, dropped('limit', 'sound', 2)],
  ['voices', `make(sound(1), voice(1), voice(2)); done()`, dropped('limit', 'voice', 2)],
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
      got += 1; open += 1; most = Math.max(most, open); if (d.n <= last || d.f.length !== 32) order = false; last = d.n;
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
      local: Object.keys(localStorage).filter((key) => !key.startsWith('mv.runtime-guard.') && !key.startsWith('mv.blueprint-guard.')),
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
  return `on the gate's thread: a first make of 31 MiB in 25 objects ${round(result.firstMakeMs)} ms; 975 more objects ${round(result.make975ObjectsMs)} ms; a state of 1,000 matrices ${round(result.state1000MatricesMs)} ms; two such states folded ${round(result.twoStatesFoldedMs)} ms. From the sandbox's postMessage to the main thread's onbatch, the first make took ${round(wholeWay)} ms (held: ${last(events.batches).held.bytes} bytes)`;
}

// ---- real ----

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
    await page.evaluate(() => window.real.close());
    await page.waitForFunction(() => window.real.frames() === 0, null, { timeout: WAIT_MS });
    return `a program of the real runtime came through the real gate: items ${seen.items.join(', ')}; ${seen.moved} states moved something and ${seen.uniforms} set a uniform; the account says ${JSON.stringify(seen.held)}`;
  } finally {
    await page.context().close().catch(() => {});
  }
}

// ---- running ----

const CASES = { honest, hostile, account, limits, fold, flood, ticks, frame, network, guard, cost, real };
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
    page = name === 'guard' || name === 'real' ? undefined : await open();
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
