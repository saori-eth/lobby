// Checks what a visitor's page makes of the talk between a block's program and its host half, with no
// node and no host: the world's own systems (engine/systems/Programs.ts with
// engine/systems/programs/visitor.ts and frames.ts, Avatars, Interiors, the panel) with the REAL
// sandbox behind them, on the page of tests/programs.mjs (tests/programs.html, see
// tests/programs-page.ts), whose network this test plays. Here the test plays the block's host as
// well: it reads the frames the page hands the network for the host, and hands the page whatever
// bytes a host, or anybody else, might send.
//
// The program of every case is written here. It says what it sees by sending it to its host: the
// shared state at every change, an answer to a `ping`, who is inside its box, how many events of a
// flood reached it.
//
// Cases:
//   join      The link to the host is open before the program is started, and still nothing is handed
//             to the network until `create` has resolved; then a `join` with the version's name goes
//             out, and again every two seconds while nothing answers, and the panel says so. A
//             `welcome` brings the number and the state to the program (`app.state`, the `state`
//             event), what the program sent before goes out after it, and no join follows.
//   talk      An event of the host reaches `app.on`. A patch changes one key and deletes another, and
//             one with a revision that is not new changes nothing. A hundred sends in one go arrive as
//             twenty frames for the host half, in order. While the network takes no more, sends wait
//             at the page, in order, up to a number, and go out when it takes them again.
//   people    Of three peers whose avatars the page draws, the one that the roster names and that
//             stands inside the box is told to the program, as a number with feet, head and hand in
//             the block's frame, and no key. One that walks in is told from then on, one that the
//             roster takes back no more, and of seventy inside the program is told of 64.
//   refused   A frame from a peer that is not the block's host; frames before the welcome; of an
//             older epoch; for another session; that only a visitor sends; that are no frame, or over
//             a limit: each is dropped and counted by why, and the program hears nothing. Data and a
//             patch that are no JSON are dropped by the program's own runtime, and a welcome whose
//             state is no JSON gives an empty state. The page throws nothing.
//   flood     Ten thousand events a second for three seconds: what goes down is held to the rate,
//             the rest is dropped and reported about once a second with its count, and the page's
//             pictures are as long as before. A patch that is dropped for the rate makes the page tell
//             the program `offline` and ask again, and the next welcome brings the state whole.
//   offline   The program is told `offline` when the link to the host is lost (and asks again with the
//             session the host kept), when the visit ends (and asks with a new one at the next), when
//             the network says the host cannot be reached, and when the host names another version;
//             each time a new welcome starts it again with the state whole and a new number.
//   epoch     A roster that takes the visitor's own number, as a host sends when its half's run ends,
//             tells the program `offline`, and the welcome of the next epoch on the same session
//             starts it again. A welcome with a later epoch that comes without that roster replaces
//             the state whole, and what comes with the epoch before is dropped. Frames of a later
//             epoch without its welcome are dropped, and after two seconds the page tells the program
//             `offline` and asks again with a new session. What a copy sends that has not taken the
//             welcome of a new run yet, because it is busy, does not reach that run.
//   two       Two blocks whose programs run at once: each copy hears its own host alone and speaks to
//             its own host alone.
//
//   NODE_PATH=/path/to/node_modules node apps/web/tests/channel.mjs [case ...]
//
// Environment: MV_WEB_URL (the dev server of this tree, which must run: ./web-url.mjs), CHROMIUM_ARGS
// (extra Chromium flags, space separated: every case needs the ones that give WebGPU, since a program's
// inside is drawn with nothing else), MV_DEBUG (print the page's console). Exits 0 if every case
// passes, 1 otherwise.

import { createRequire } from 'node:module';
import { webUrl } from './web-url.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const BASE = await webUrl();
const wanted = process.argv.slice(2);

/** How long anything on the page is waited for, in milliseconds. */
const WAIT_MS = 30_000;
/** The block of every case: who hosts it, whose it is, where it stands and its box. */
const HOST = 'b1'.padEnd(64, '0');
const OWNER = 'c2'.padEnd(64, '0');
const CORNER = [-5, -16];
const SIZE = [10, 4, 10];
/** A place inside the block, in the world: the middle of its floor. */
const MIDDLE = [0, 0, -11];
/** The page's own key, as the played network has it (tests/programs-page.ts). */
const OWN_KEY = 'a1'.repeat(32);
/** The page's numbers that this test leans on (engine/systems/programs/visitor.ts and engine/sandbox/wire.ts). */
const JOIN_RETRY_MS = 2000;
const NEW_EPOCH_WAIT_MS = 2000;
const DOWN_MESSAGES_A_SECOND = 30;
const DOWN_HELD_MESSAGES = 360;
const WAITING_SENDS = 20;
const MAX_SENDS_A_SECOND = 20;
const MAX_PLAYERS = 64;
const MAX_STATE_BYTES = 12288;
const MAX_SEND_BYTES = 4096;
const MAX_PAYLOAD_BYTES = 16384;

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
function check(condition, message) {
  if (!condition) throw new Error(message);
}
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/**
 * The program of every case. `note` makes another version of it. What it sends:
 *   hello    from `init`, before any welcome: held by its runtime until the welcome
 *   saw      at every `state` event: the keys that changed, the whole state, its number, and every number it went by
 *   pong     the answer to `ping`: the data and whom it came from
 *   players  the answer to `who`: everyone `world.players()` gives
 *   crowd    the answer to `many`: how many `world.players()` gives
 *   one      `burst` with a count has it send that many at once, numbered
 *   count    the answer to `got`: how many `f` events reached it
 *   busy     the answer to `busy`: sent after it held its thread for that many milliseconds
 */
const program = (note = '') => ({
  'main.js': `import * as THREE from 'three';
import { scene, world, app } from 'mv';
// ${note}
const near = (list) => list.map((value) => Math.round(value * 100) / 100);
const was = [];
let got = 0;
export function outside(mesh, block) {
  mesh.box(0, 0.25, 0, block.size[0] - 2, 0.5, block.size[2] - 2, 0x336699);
}
export function init() {
  scene.add(new THREE.HemisphereLight(0xffffff, 0x404040, 2));
  const look = () => { if (was[was.length - 1] !== world.me) was.push(world.me); };
  setInterval(look, 10);
  app.send('hello', 'sent before the welcome');
  app.on('state', (keys) => { look(); app.send('saw', { keys: [...keys].sort(), state: app.state, me: world.me, was }); });
  app.on('ping', (data, from) => app.send('pong', { data, from }));
  app.on('who', () => app.send('players', world.players().map((p) => ({ id: p.id, feet: near(p.position), head: near(p.head.position), hands: p.hands.map((hand) => hand && near(hand.position)) }))));
  app.on('many', () => app.send('crowd', world.players().length));
  app.on('burst', (count) => { let took = 0; for (let n = 0; n < count; n += 1) if (app.send('one', n)) took += 1; console.log('burst: app.send gave true ' + took + ' times of ' + count); });
  app.on('f', () => { got += 1; });
  app.on('got', () => app.send('count', got));
  app.on('busy', (ms) => { const end = performance.now() + ms; while (performance.now() < end); app.send('busy', 'written under the run before'); });
}
`,
});

const browser = await chromium.launch({ args: (process.env.CHROMIUM_ARGS ?? '').split(' ').filter(Boolean) });
/** The browser contexts the case that is running has opened, which are closed when it ends. */
const opened = [];

/** A browser of its own with the stage page open in it. Gives the page, what it threw, what it wrote to the console as an error, and every line of the console. */
async function open(query = '') {
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  opened.push(context);
  const page = await context.newPage();
  const errors = [];
  const complaints = [];
  const lines = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (process.env.MV_DEBUG) console.log(`      [${message.type()}] ${message.text()}`);
    if (message.type() === 'error') complaints.push(message.text());
    lines.push(message.text());
  });
  await page.goto(`${BASE}tests/programs.html?${query}`);
  await page.waitForFunction(() => window.stage !== undefined, null, { timeout: WAIT_MS });
  const backend = await page.evaluate(() => window.stage.world.graphics.backend);
  check(backend === 'webgpu', `the browser gave the page ${backend}: every case of this test needs WebGPU (CHROMIUM_ARGS)`);
  return { page, context, errors, complaints, lines };
}

/** What the page made of the block of `host`. */
const seen = ({ page }, host = HOST) => page.evaluate((host) => window.stage.seen(host), host);
/** How the copy of the block of `host` stands with its host half, as the page counts it. */
const talk = async (stage, host = HOST) => (await seen(stage, host)).program?.channel;

/** Waits until `read` gives something `is` holds for, and gives it. `what` names it for the failure. */
async function until(what, read, is, ms = WAIT_MS) {
  const end = Date.now() + ms;
  let last;
  while (Date.now() < end) {
    last = await read();
    if (is(last)) return last;
    await sleep(40);
  }
  throw new Error(`${what} was waited for in vain; the page has: ${JSON.stringify(last)?.slice(0, 900)}`);
}

/** Every payload the page handed the network from the `from`th on (tests/programs-page.ts `channel.handed`), each with its place in the whole list. */
const handed = async ({ page }, from = 0) => (await page.evaluate((from) => window.stage.channel.handed(from), from)).map((one, at) => ({ ...one, index: from + at }));
/** How many payloads the page has handed the network so far. */
const mark = async (stage) => (await handed(stage)).length;

/** The frames for `host` that the network took, from the `from`th payload on. */
const taken = async (stage, from = 0, host = HOST) => (await handed(stage, from)).filter((one) => one.peer === host && one.answer === 'queued' && one.frame);
/** Of those, the sends: each as its name, its data read as JSON, and the frame's own fields. */
const sends = async (stage, from = 0, host = HOST) =>
  (await taken(stage, from, host)).filter((one) => one.frame.kind === 'send').map((one) => ({ ...one, name: one.frame.name, data: one.frame.data === '' ? undefined : JSON.parse(one.frame.data) }));

/** Waits for a frame for `host` that the network took and `is` holds for, among the payloads from the `from`th on. */
const frame = (stage, what, is, from = 0, host = HOST) =>
  until(what, async () => (await taken(stage, from, host)).find((one) => is(one.frame, one)) ?? (await taken(stage, from, host)).map((one) => one.frame.kind + (one.frame.name ? ` ${one.frame.name}` : '')), (found) => found && !Array.isArray(found));
/** Waits for a send named `name` among the payloads from the `from`th on, and gives it with its data read. */
const sent = async (stage, name, from = 0, host = HOST) => {
  const found = await frame(stage, `a send named ${name}`, (one) => one.kind === 'send' && one.name === name, from, host);
  return { ...found, data: found.frame.data === '' ? undefined : JSON.parse(found.frame.data) };
};

/** `peer` hands the page a frame, or bytes. */
const say = ({ page }, peer, told) => page.evaluate(([peer, told]) => window.stage.channel.say(peer, told), [peer, told]);
const raw = ({ page }, peer, bytes) => page.evaluate(([peer, bytes]) => window.stage.channel.raw(peer, bytes), [peer, bytes]);
const bytesOf = ({ page }, told) => page.evaluate((told) => window.stage.channel.bytes(told), told);
/** An event of the host for its visitor's copy. */
const event = (name, data, epoch = 1) => ({ kind: 'send', to: 'visitor', epoch, name, data: data === undefined ? '' : JSON.stringify(data) });

/** Puts the page's rig at a place in the world, and waits until the page draws the block's inside there or the world, as `inside` says. */
async function stand(stage, at, inside) {
  await stage.page.evaluate((at) => window.stage.world.graphics.rig.position.set(...at), at);
  await until(`the page to draw ${inside ? 'the inside' : 'the world'}`, () => seen(stage), (s) => s.inside === inside);
}

/**
 * The block is listed and visited, the link to its host is open, and the host names the program: gives
 * the version's name and the first `join` the network took. With `inside`, the rig is put in the box first.
 */
async function begin(stage, { host = HOST, corner = CORNER, files = program(), inside = false } = {}) {
  const { page } = stage;
  const from = await mark(stage);
  if (inside) await page.evaluate((at) => window.stage.world.graphics.rig.position.set(...at), [corner[0] + SIZE[0] / 2, 0, corner[1] + SIZE[2] / 2]);
  const name = await page.evaluate(([host, owner, corner, size, files]) => {
    window.stage.list(host, owner, corner, size);
    window.stage.visit(host);
    // The link is open before anything of the program is: a join could go out at once, if the page let it.
    window.stage.channel.link(host, owner);
    return window.stage.serve(host, files, size);
  }, [host, OWNER, corner, SIZE, files]);
  const join = await frame(stage, 'the join', (one) => one.kind === 'join', from, host);
  return { name, join, from };
}

/** The host welcomes the session of `join`. Gives the place in the list of payloads from which the answer of the program is looked for. */
async function welcome(stage, join, { host = HOST, epoch = 1, you = 7, state = { door: 'open', n: 1 } } = {}) {
  const from = await mark(stage);
  await say(stage, host, { kind: 'welcome', session: join.frame.session, epoch, you, state: typeof state === 'string' ? state : JSON.stringify(state) });
  return from;
}

/** Fails the case if the page threw or wrote an error to its console. */
function quiet({ errors, complaints }) {
  check(errors.length === 0, `the page threw: ${errors.join('; ')}`);
  check(complaints.length === 0, `the page's console has errors: ${complaints.join('; ')}`);
}

// ---- the cases ----

async function join() {
  const stage = await open();
  const { name, join, from } = await begin(stage, { inside: true });
  // Nothing was handed to the network before `create` had resolved, although the link was open all along.
  const first = (await handed(stage, from)).filter((one) => one.peer === HOST);
  check(first[0].frame?.kind === 'join' && first[0].index === join.index, `the first payload for the host is ${JSON.stringify(first[0].frame)}`);
  check(join.interior === 'ready' || join.interior === 'entered', `the join went out while the interior was ${join.interior}`);
  check(join.frame.program === name && join.frame.session >= 1, `the join names the program ${join.frame.program} and the session ${join.frame.session}; the version is ${name}`);
  // Nobody answers: the same join again, two seconds later, and the panel says so.
  const second = await frame(stage, 'the second join', (one) => one.kind === 'join', join.index + 1);
  const apart = second.at - join.at;
  check(second.frame.session === join.frame.session, 'the second join asks with another session');
  check(apart > JOIN_RETRY_MS - 150 && apart < JOIN_RETRY_MS + 700, `the second join went out ${Math.round(apart)} ms after the first`);
  const asking = await until('the panel\'s line about a host half that does not answer', () => seen(stage), (s) => /does not answer, asked (once|\d+ times)$/.test(s.talk));
  check((await talk(stage)).state === 'joining', 'the copy does not stand as joining');
  const between = (await sends(stage, from)).length;
  check(between === 0, `${between} sends of the program went out before the welcome`);

  // The welcome: the number and the state reach the program, and what it sent before goes out, in order.
  const after = await welcome(stage, join);
  const saw = await sent(stage, 'saw', after);
  check(saw.frame.to === 'host' && saw.frame.epoch === 1, `the program's send is for ${saw.frame.to} with the epoch ${saw.frame.epoch}`);
  check(same(saw.data.keys, ['door', 'n']) && same(saw.data.state, { door: 'open', n: 1 }) && saw.data.me === 7, `after the welcome the program saw ${JSON.stringify(saw.data)}`);
  const out = (await sends(stage, after)).map((one) => one.name);
  check(same(out, ['hello', 'saw']), `after the welcome the program's sends went out as ${out.join(', ')}`);
  const answering = await until('the panel\'s line about a host half that answers', () => seen(stage), (s) => /answers, epoch 1, 2 up, 1 down$/.test(s.talk));
  // No join follows a welcome.
  const joins = (await taken(stage, from)).filter((one) => one.frame.kind === 'join').length;
  await sleep(JOIN_RETRY_MS + 600);
  const later = (await taken(stage, from)).filter((one) => one.frame.kind === 'join').length;
  check(later === joins, `${later - joins} joins went out after the welcome`);
  const info = await talk(stage);
  check(info.state === 'welcomed' && info.epoch === 1 && info.me === 7 && info.welcomes === 1, `the copy stands as ${JSON.stringify(info)}`);
  quiet(stage);
  return `nothing handed to the network before create resolved (the interior was ${join.interior} at the first join); the same join again after ${Math.round(apart)} ms ("${asking.talk.replace(/\s+/, ' ')}"); welcomed, the program has its number and the state and its ${out.length} sends went out in order ("${answering.talk.replace(/\s+/, ' ')}"); no join after the welcome`;
}

async function talking() {
  const stage = await open();
  const { join } = await begin(stage);
  let from = await welcome(stage, join);
  await sent(stage, 'saw', from);

  // An event down reaches app.on, with its data, and from nobody but the host.
  from = await mark(stage);
  await say(stage, HOST, event('ping', { n: 5, text: 'héllo ✓' }));
  const pong = await sent(stage, 'pong', from);
  check(same(pong.data, { data: { n: 5, text: 'héllo ✓' }, from: 0 }), `the program answered ${JSON.stringify(pong.data)}`);
  // An event without data.
  from = await mark(stage);
  await say(stage, HOST, event('ping'));
  check(same((await sent(stage, 'pong', from)).data, { from: 0 }), 'an event without data did not arrive as one');

  // A patch changes one key and deletes another.
  from = await mark(stage);
  await say(stage, HOST, { kind: 'state', epoch: 1, rev: 1, patch: JSON.stringify({ set: { n: 2 }, del: ['door'] }) });
  const patched = await sent(stage, 'saw', from);
  check(same(patched.data.keys, ['door', 'n']) && same(patched.data.state, { n: 2 }), `after the patch the program saw ${JSON.stringify(patched.data)}`);
  // A patch whose revision is not above the last is not passed down.
  from = await mark(stage);
  await say(stage, HOST, { kind: 'state', epoch: 1, rev: 1, patch: JSON.stringify({ set: { n: 99 } }) });
  await say(stage, HOST, { kind: 'state', epoch: 1, rev: 2, patch: JSON.stringify({ set: { m: 3 } }) });
  const next = await sent(stage, 'saw', from);
  check(same(next.data.state, { n: 2, m: 3 }) && (await talk(stage)).dropped.stale === 1, `after a patch with an old revision and one with a new the program saw ${JSON.stringify(next.data.state)}`);

  // A hundred sends in one go: twenty frames for the host half, in order.
  await sleep(1300);
  from = await mark(stage);
  await say(stage, HOST, event('burst', 100));
  await until('the burst', () => sends(stage, from), (list) => list.length >= MAX_SENDS_A_SECOND);
  await sleep(700);
  const burst = await sends(stage, from);
  check(burst.length === MAX_SENDS_A_SECOND, `of 100 sends in one go ${burst.length} went out`);
  check(burst.every((one, at) => one.name === 'one' && one.data === at && one.frame.to === 'host' && one.frame.epoch === 1), `the burst went out as ${burst.map((one) => one.data).join(',')}`);
  check(stage.lines.some((line) => line.includes('burst: app.send gave true 20 times of 100')), 'the program was not told that 20 of its 100 sends were taken');

  // The network takes no more: the sends wait at the page, and go out in order when it does again.
  await sleep(1300);
  await stage.page.evaluate((host) => window.stage.channel.answer(host, 'full'), HOST);
  from = await mark(stage);
  await say(stage, HOST, event('burst', 20));
  await until('twenty sends to wait', () => talk(stage), (info) => info.waiting === 20);
  await sleep(1300);
  await say(stage, HOST, event('burst', 5));
  const full = await until('five sends to be dropped', () => talk(stage), (info) => info.dropped.unsent === 5);
  check(full.waiting === WAITING_SENDS, `${full.waiting} sends wait while the network takes none`);
  check((await sends(stage, from)).length === 0, 'a send went out while the network took none');
  const up = full.up;
  await stage.page.evaluate((host) => window.stage.channel.answer(host, 'queued'), HOST);
  const drained = await until('the sends that waited to go out', () => talk(stage), (info) => info.waiting === 0);
  const late = await sends(stage, from);
  check(late.length === 20 && late.every((one, at) => one.data === at) && drained.up === up + 20, `the sends that waited went out as ${late.map((one) => one.data).join(',')}`);
  quiet(stage);
  return `an event reached app.on with its data and from 0; a patch set one key and deleted another, and one with an old revision changed nothing; of 100 sends in one go ${burst.length} went out, in order, as frames for the host half; while the network took none ${full.waiting} waited and 5 more were dropped, then the ${late.length} went out in order`;
}

async function people() {
  const stage = await open();
  const { page } = stage;
  const { join } = await begin(stage, { inside: true });
  let from = await welcome(stage, join);
  await sent(stage, 'saw', from);
  await stand(stage, MIDDLE, true);

  // Three peers whose avatars the page draws: one inside the box and named, one named and outside, one inside and not named.
  const [inside, outside, unnamed, absent] = ['d1', 'd2', 'd3', 'd4'].map((start) => start.padEnd(64, '5'));
  await page.evaluate(([inside, outside, unnamed, owner]) => {
    const { channel } = window.stage;
    for (const peer of [inside, outside, unnamed]) channel.link(peer, owner);
    channel.pose(inside, [1, 0, -10], [1.25, 1.1, -10.5]);
    channel.pose(outside, [20, 0, -11]);
    channel.pose(unnamed, [-2, 0, -12]);
  }, [inside, outside, unnamed, OWNER]);
  // Before any roster nobody is told of.
  await sleep(300);
  from = await mark(stage);
  await say(stage, HOST, event('who'));
  const alone = (await sent(stage, 'players', from)).data;
  check(alone.length === 1 && alone[0].id === 7, `before any roster the program knows of ${JSON.stringify(alone)}`);

  // The roster: the page itself, the three, and one the page has no pose of.
  await say(stage, HOST, { kind: 'roster', epoch: 1, gone: [], here: [{ number: 7, key: OWN_KEY }, { number: 11, key: inside }, { number: 12, key: outside }, { number: 13, key: absent }] });
  await sleep(300);
  from = await mark(stage);
  await say(stage, HOST, event('who'));
  const who = await sent(stage, 'players', from);
  check(who.data.length === 2 && who.data[0].id === 7 && who.data[1].id === 11, `with one of three inside and named the program knows of ${JSON.stringify(who.data.map((one) => one.id))}`);
  // In the block's frame: the middle of the floor is the origin.
  const told = who.data[1];
  check(same(told.feet, [1, 0, 1]) && same(told.head, [1, 1.6, 1]) && same(told.hands, [null, [1.25, 1.1, 0.5]]), `the one inside is told as ${JSON.stringify(told)}`);
  const everything = (await handed(stage)).map((one) => JSON.stringify(one.frame)).join(' ');
  for (const key of [inside, outside, unnamed, absent, OWN_KEY]) check(!everything.includes(key.slice(0, 16)), `a key is in what the program sent: ${key.slice(0, 16)}`);
  check((await talk(stage)).people === 4, `the table holds ${(await talk(stage)).people} people`);

  // The one outside walks in: told from then on. The roster takes the first back: told no more.
  await page.evaluate((outside) => window.stage.channel.pose(outside, [3, 0, -9]), outside);
  const both = await until('the one who walked in', async () => {
    const from = await mark(stage);
    await say(stage, HOST, event('who'));
    return (await sent(stage, 'players', from)).data.map((one) => one.id);
  }, (ids) => ids.includes(12));
  check(same(both, [7, 11, 12]), `with two inside the program knows of ${both.join(', ')}`);
  await say(stage, HOST, { kind: 'roster', epoch: 1, gone: [11], here: [] });
  await sleep(200);
  from = await mark(stage);
  await say(stage, HOST, event('who'));
  const left = (await sent(stage, 'players', from)).data.map((one) => one.id);
  check(same(left, [7, 12]), `after the roster took one back the program knows of ${left.join(', ')}`);

  // Seventy inside and named: the program is told of 64, and itself.
  const crowd = Array.from({ length: 70 }, (_, at) => (0xe000 + at).toString(16).padEnd(64, '7'));
  await page.evaluate(([crowd, owner]) => {
    const { channel } = window.stage;
    crowd.forEach((peer, at) => {
      channel.link(peer, owner);
      channel.pose(peer, [-4 + (at % 10) * 0.8, 0, -15 + Math.floor(at / 10)]);
    });
  }, [crowd, OWNER]);
  await say(stage, HOST, { kind: 'roster', epoch: 1, gone: [], here: crowd.map((key, at) => ({ number: 100 + at, key })) });
  await sleep(400);
  from = await mark(stage);
  await say(stage, HOST, event('many'));
  const many = (await sent(stage, 'crowd', from)).data;
  check(many === MAX_PLAYERS + 1, `with 71 named people inside the program knows of ${many}`);

  // Outside the box the program is told of nobody.
  await stand(stage, [0, 0, 0], false);
  from = await mark(stage);
  await say(stage, HOST, event('many'));
  const none = (await sent(stage, 'crowd', from)).data;
  check(none === 0, `with the visitor outside the program knows of ${none}`);
  quiet(stage);
  return `of three peers the one inside the box that the roster names is told, as number 11 with feet ${JSON.stringify(told.feet)}, head ${JSON.stringify(told.head)} and right hand ${JSON.stringify(told.hands[1])} in the block's frame, and no key is in anything the program sent; one who walked in is told from then on, one the roster took back no more; of 71 named inside the program knows ${many - 1} and itself; with the visitor outside, nobody`;
}

async function refused() {
  const stage = await open();
  const { join } = await begin(stage);
  const start = await mark(stage);
  const stranger = 'ee'.repeat(32);
  const drops = async () => ({ ...(await talk(stage)).dropped, strangers: (await seen(stage)).strangers });

  // Before the welcome: everything but the welcome is dropped.
  await say(stage, HOST, event('ping', 'before the welcome'));
  await say(stage, HOST, { kind: 'state', epoch: 1, rev: 1, patch: JSON.stringify({ set: { early: true } }) });
  await say(stage, HOST, { kind: 'roster', epoch: 1, gone: [], here: [{ number: 5, key: stranger }] });
  let now = await drops();
  check(now.early === 3 && (await talk(stage)).people === 0, `before the welcome the page dropped ${JSON.stringify(now)}`);
  // A welcome for a session that was not asked with.
  await say(stage, HOST, { kind: 'welcome', session: join.frame.session === 1 ? 2 : join.frame.session - 1, epoch: 2, you: 3, state: '{"other":true}' });
  check((await drops()).session === 1 && (await talk(stage)).state === 'joining', 'a welcome for another session was taken');
  // A peer that is not the block's host says the very welcome the page waits for.
  await say(stage, stranger, { kind: 'welcome', session: join.frame.session, epoch: 2, you: 3, state: '{"evil":true}' });
  check((await drops()).strangers === 1 && (await talk(stage)).state === 'joining', 'a welcome from a peer that is not the host was taken');

  // The host's own welcome, with the epoch 2.
  let from = await welcome(stage, join, { epoch: 2 });
  check(same((await sent(stage, 'saw', from)).data.state, { door: 'open', n: 1 }), 'the welcome did not bring the state');
  const before = await talk(stage);

  // From here on nothing that follows may reach the program: every drop is counted by why.
  from = await mark(stage);
  await say(stage, stranger, event('ping', 'from a stranger', 2));
  await say(stage, HOST, event('ping', 'of an older epoch', 1));
  await say(stage, HOST, { kind: 'state', epoch: 1, rev: 7, patch: JSON.stringify({ set: { old: true } }) });
  await say(stage, HOST, { kind: 'join', session: 9, program: 'ab'.repeat(32) });
  await say(stage, HOST, { kind: 'part', session: 9 });
  await say(stage, HOST, { kind: 'send', to: 'host', epoch: 2, name: 'ping', data: '"for a host half"' });
  // No frame at all: nothing, an unknown kind, a frame cut short, a frame that is too long, text that is not UTF-8.
  const ping = await bytesOf(stage, event('ping', 'x', 2));
  await raw(stage, HOST, []);
  await raw(stage, HOST, [9, 1, 2, 3]);
  await raw(stage, HOST, ping.slice(0, 5));
  await raw(stage, HOST, [...ping, ...new Array(MAX_PAYLOAD_BYTES).fill(32)]);
  await raw(stage, HOST, [...ping.slice(0, -1), 0xff]);
  // Over a limit: a welcome whose state is a byte too long, and an event whose data is.
  const welcomeBytes = await bytesOf(stage, { kind: 'welcome', session: join.frame.session, epoch: 2, you: 7, state: '{}' });
  await raw(stage, HOST, [...welcomeBytes.slice(0, 13), ...new Array(MAX_STATE_BYTES + 1).fill(32)]);
  const eventBytes = await bytesOf(stage, event('ping', undefined, 2));
  await raw(stage, HOST, [...eventBytes, ...new Array(MAX_SEND_BYTES + 1).fill(49)]);
  // A welcome for the right session with an epoch before the one it stands in.
  await say(stage, HOST, { kind: 'welcome', session: join.frame.session, epoch: 1, you: 7, state: '{"back":true}' });
  await sleep(600);
  now = await drops();
  const expected = { rate: 0, unreadable: 7, misdirected: 3, session: 1, early: 3, stale: 3, roster: 0, unsent: 0, strangers: 2 };
  check(same(now, expected), `the page dropped ${JSON.stringify(now)}, and ${JSON.stringify(expected)} was to be dropped`);
  const heard = await sends(stage, from);
  const after = await talk(stage);
  check(heard.length === 0 && after.passed === before.passed && after.down === before.down, `the program answered ${heard.map((one) => `${one.name} ${JSON.stringify(one.data)}`).join('; ')} to what was to be dropped (${after.passed - before.passed} messages were passed down)`);

  // No JSON: the page carries it, and the program's own runtime drops it.
  from = await mark(stage);
  await say(stage, HOST, { kind: 'send', to: 'visitor', epoch: 2, name: 'ping', data: '{nope' });
  await say(stage, HOST, { kind: 'state', epoch: 2, rev: 1, patch: 'nope' });
  await say(stage, HOST, event('ping', 'after what was no JSON', 2));
  const pong = await sent(stage, 'pong', from);
  await sleep(300);
  const answers = await sends(stage, from);
  check(answers.length === 1 && pong.data.data === 'after what was no JSON', `to data that is no JSON the program answered ${answers.map((one) => `${one.name} ${JSON.stringify(one.data)}`).join('; ')}`);
  // The next patch finds the state as it was.
  from = await mark(stage);
  await say(stage, HOST, { kind: 'state', epoch: 2, rev: 2, patch: JSON.stringify({ set: { n: 2 } }) });
  check(same((await sent(stage, 'saw', from)).data.state, { door: 'open', n: 2 }), 'a patch that is no JSON changed the state');
  // A welcome whose state is no JSON: the copy is welcomed with an empty state.
  from = await mark(stage);
  await say(stage, HOST, { kind: 'welcome', session: join.frame.session, epoch: 2, you: 7, state: 'nope' });
  const emptied = await sent(stage, 'saw', from);
  check(same(emptied.data.state, {}) && same(emptied.data.keys, ['door', 'n']), `after a welcome whose state is no JSON the program saw ${JSON.stringify(emptied.data)}`);
  const told = stage.lines.filter((line) => /no JSON|could not be read/.test(line)).length;
  check(told >= 2, `the program's runtime said ${told} times that it dropped what was no JSON`);
  check(stage.errors.length === 0, `the page threw: ${stage.errors.join('; ')}`);
  return `dropped and counted, with nothing passed down and no answer of the program: ${expected.strangers} from a peer that is not the host, ${expected.early} before the welcome, ${expected.stale} of an older epoch, ${expected.session} for another session, ${expected.misdirected} that only a visitor sends, ${expected.unreadable} that are no frame or over a limit; data and a patch that are no JSON were dropped by the program's runtime (${told} lines), and a welcome with such a state gave an empty one; the page threw nothing`;
}

async function flood() {
  const stage = await open();
  const { page } = stage;
  const { join } = await begin(stage, { inside: true });
  let from = await welcome(stage, join);
  await sent(stage, 'saw', from);
  await stand(stage, MIDDLE, true);
  await sleep(500);

  const calm = await page.evaluate(() => window.stage.channel.calm(3));
  const [PER_SECOND, SECONDS] = [10_000, 3];
  const before = await talk(stage);
  const flooded = await page.evaluate(([host, told, perSecond, seconds]) => window.stage.channel.flood(host, told, perSecond, seconds), [HOST, event('f', 1), PER_SECOND, SECONDS]);
  const after = await talk(stage);
  check(flooded.sent >= PER_SECOND * SECONDS * 0.95, `only ${flooded.sent} frames were handed over in ${Math.round(flooded.ms)} ms`);
  const passed = after.passed - before.passed;
  const most = DOWN_HELD_MESSAGES + DOWN_MESSAGES_A_SECOND * (flooded.ms / 1000) + 2;
  check(passed >= DOWN_HELD_MESSAGES && passed <= most, `of ${flooded.sent} frames ${passed} were passed down, and at most ${Math.floor(most)} were to be`);
  check(after.dropped.rate - before.dropped.rate === flooded.sent - passed, `${after.dropped.rate - before.dropped.rate} frames were dropped for the rate, and ${flooded.sent - passed} were not passed down`);
  // The pictures are as long as before.
  check(flooded.longest <= Math.max(calm.longest + 25, 50) && flooded.mean <= calm.mean * 1.15 + 1, `while flooded the pictures took ${flooded.mean.toFixed(2)} ms and ${flooded.longest.toFixed(1)} ms at the longest; before, ${calm.mean.toFixed(2)} ms and ${calm.longest.toFixed(1)} ms`);
  // What was dropped is reported about once a second, with its count.
  await sleep(1200);
  const reports = stage.lines.filter((line) => /of what its host sent and its program said, \d+ dropped \(\d+ rate\)/.test(line));
  const reported = reports.reduce((sum, line) => sum + Number(/(\d+) rate/.exec(line)[1]), 0);
  check(reports.length >= SECONDS - 1 && reports.length <= SECONDS + 2, `${reports.length} reports were written for a flood of ${SECONDS} s: ${reports.join(' | ')}`);
  check(reported === after.dropped.rate - before.dropped.rate, `the reports count ${reported} dropped frames`);
  // The program was reached by what was passed down, and by no more.
  from = await mark(stage);
  await until('the page to take a frame again', async () => {
    await say(stage, HOST, event('got'));
    await sleep(100);
    return (await sends(stage, from)).filter((one) => one.name === 'count');
  }, (list) => list.length > 0);
  const got = (await sends(stage, from)).find((one) => one.name === 'count').data;
  check(got === passed, `${got} events reached the program, and ${passed} were passed down`);

  // A patch that is dropped for the rate: the copy is told offline, the page asks again, and the next welcome brings the state whole.
  const info = await talk(stage);
  await page.evaluate(([host, told]) => {
    // The rest of what the rates hold is used up first, so that the patch finds them empty.
    for (let n = 0; n < 400; n += 1) window.stage.channel.say(host, told);
  }, [HOST, event('f', 1)]);
  from = await mark(stage);
  await say(stage, HOST, { kind: 'state', epoch: 1, rev: 1, patch: JSON.stringify({ set: { n: 2 } }) });
  const again = await frame(stage, 'a join with a new session', (one) => one.kind === 'join' && one.session !== join.frame.session, from);
  const torn = await talk(stage);
  check(torn.offlines === info.offlines + 1 && torn.state === 'joining', `after a patch was dropped for the rate the copy stands as ${JSON.stringify(torn)}`);
  // The host answers every join; the first answer that the rates let through welcomes the copy.
  await until('the welcome to pass', async () => {
    const joins = (await taken(stage, from)).filter((one) => one.frame.kind === 'join');
    await say(stage, HOST, { kind: 'welcome', session: joins.at(-1).frame.session, epoch: 1, you: 7, state: JSON.stringify({ door: 'open', n: 2 }) });
    await sleep(200);
    return talk(stage);
  }, (now) => now.state === 'welcomed');
  const whole = await sent(stage, 'saw', from);
  check(same(whole.data.state, { door: 'open', n: 2 }) && again.frame.session !== join.frame.session, `after the new welcome the program saw ${JSON.stringify(whole.data.state)}`);
  check(stage.errors.length === 0, `the page threw: ${stage.errors.join('; ')}`);
  return `of ${flooded.sent} events in ${(flooded.ms / 1000).toFixed(1)} s ${passed} were passed down and reached the program, ${flooded.sent - passed} were dropped, told in ${reports.length} reports; pictures before ${JSON.stringify({ n: calm.pictures, mean: Number(calm.mean.toFixed(2)), longest: Number(calm.longest.toFixed(1)) })}, while flooded ${JSON.stringify({ n: flooded.pictures, mean: Number(flooded.mean.toFixed(2)), longest: Number(flooded.longest.toFixed(1)) })}; a patch dropped for the rate: the copy told offline, a join with a new session, and the next welcome brought the state whole`;
}

async function offline() {
  const stage = await open();
  const { page } = stage;
  const { name, join } = await begin(stage);
  let from = await welcome(stage, join);
  await sent(stage, 'saw', from);
  const made = (await seen(stage)).frames.made;

  // The link to the host is lost: offline. It comes back: the join again, at once, with the session the host kept.
  await page.evaluate((host) => window.stage.channel.unlink(host), HOST);
  let info = await talk(stage);
  check(info.offlines === 1 && info.state === 'joining' && info.me === 0 && info.epoch === 0, `with the link lost the copy stands as ${JSON.stringify(info)}`);
  await sleep(300);
  from = await mark(stage);
  const linked = Date.now();
  await page.evaluate(([host, owner]) => window.stage.channel.link(host, owner), [HOST, OWNER]);
  const second = await frame(stage, 'a join after the link came back', (one) => one.kind === 'join', from);
  const waited = Date.now() - linked;
  check(second.frame.session === join.frame.session && waited < 1000, `the join after the link came back has the session ${second.frame.session} (the first: ${join.frame.session}) and took ${waited} ms`);
  from = await welcome(stage, second, { you: 8, state: { n: 5 } });
  const back = await sent(stage, 'saw', from);
  check(same(back.data.state, { n: 5 }) && back.data.me === 8 && same(back.data.was, [0, 7, 0, 8]), `after the link came back the program saw ${JSON.stringify(back.data)}`);

  // The visit ends: offline, and a goodbye for the host. The interior lingers, and hears nothing.
  from = await mark(stage);
  await page.evaluate((host) => window.stage.leave(host), HOST);
  info = await until('the channel to close with the visit', () => talk(stage), (now) => now.state === 'closed');
  check(info.offlines === 2, `with the visit over the copy was told offline ${info.offlines} times in all`);
  const part = (await handed(stage, from)).find((one) => one.peer === HOST && one.frame?.kind === 'part');
  check(part?.frame.session === second.frame.session, `with the visit over the host was sent ${JSON.stringify(part?.frame)}`);
  await say(stage, HOST, event('ping', 'while the visit is over'));
  await say(stage, HOST, { kind: 'welcome', session: second.frame.session, epoch: 1, you: 8, state: '{}' });
  await sleep(JOIN_RETRY_MS + 500);
  const quietly = await handed(stage, from);
  check(quietly.filter((one) => one.frame?.kind !== 'part').length === 0, `with the visit over the page handed the network ${quietly.map((one) => one.frame?.kind).join(', ')}`);
  check((await talk(stage)).state === 'closed', 'a welcome was taken while the visit was over');
  // The visit stands again: the same copy, a new session, a new welcome with the state whole.
  from = await mark(stage);
  await page.evaluate(([host, files, size]) => {
    window.stage.visit(host);
    window.stage.serve(host, files, size);
  }, [HOST, program(), SIZE]);
  const third = await frame(stage, 'a join at the second visit', (one) => one.kind === 'join', from);
  check(third.frame.session !== second.frame.session && third.frame.program === name, 'the join at the second visit asks with the session of the first');
  check(!(await taken(stage, from)).some((one) => one.frame.kind === 'join' && one.frame.session === second.frame.session), 'a join of the second visit asks with the session of the first');
  check((await seen(stage)).frames.made === made, 'the second visit started the program again');
  from = await welcome(stage, third, { you: 9, state: { back: true } });
  const visit = await sent(stage, 'saw', from);
  check(same(visit.data.state, { back: true }) && visit.data.me === 9 && same(visit.data.was, [0, 7, 0, 8, 0, 9]), `at the second visit the program saw ${JSON.stringify(visit.data)}`);

  // The network says that the host cannot be reached, as the program sends: offline.
  await page.evaluate((host) => window.stage.channel.answer(host, 'not-linked'), HOST);
  await say(stage, HOST, event('ping', 'answered into nothing'));
  info = await until('the copy to be told offline', () => talk(stage), (now) => now.offlines === 3);
  check(info.state === 'joining' && info.dropped.unsent === 1, `after a send that found no link the copy stands as ${JSON.stringify(info)}`);
  await page.evaluate((host) => window.stage.channel.answer(host, 'queued'), HOST);
  from = await mark(stage);
  const fourth = await frame(stage, 'a join once the host can be reached', (one) => one.kind === 'join', from);
  from = await welcome(stage, fourth, { you: 9, state: { back: true } });
  await sent(stage, 'saw', from);

  // The host names another version: the copy of the old one is told offline at once, and the new one asks for itself.
  from = await mark(stage);
  const other = await page.evaluate(([host, files, size]) => window.stage.serve(host, files, size, 'main.js', true), [HOST, program('another version'), SIZE]);
  info = await until('the channel to close with the version', () => talk(stage), (now) => now.state === 'closed');
  check(info.offlines === 4 && other !== name, `with another version named the copy was told offline ${info.offlines} times in all`);
  await page.evaluate(() => window.stage.deliver());
  const fifth = await frame(stage, 'the join of the new version', (one) => one.kind === 'join' && one.program === other, from);
  check(fifth.interior === 'ready', `the join of the new version went out while its interior was ${fifth.interior}`);
  from = await welcome(stage, fifth, { you: 9, state: { version: 2 } });
  const fresh = await sent(stage, 'saw', from);
  check(same(fresh.data.state, { version: 2 }) && same(fresh.data.was, [0, 9]), `the copy of the new version saw ${JSON.stringify(fresh.data)}`);
  check(stage.errors.length === 0, `the page threw: ${stage.errors.join('; ')}`);
  return `told offline when the link was lost (the join again, with the same session, ${waited} ms after it came back), when the visit ended (the host was sent part, the page handed the network nothing more, and the same copy was welcomed anew at the second visit), when a send found the host out of reach, and when the host named another version; each new welcome brought the state whole and the number (the program went by ${visit.data.was.join(', ')})`;
}

async function epoch() {
  const stage = await open();
  const { join } = await begin(stage);
  let from = await welcome(stage, join, { state: { door: 'open', n: 1 } });
  await sent(stage, 'saw', from);
  await say(stage, HOST, { kind: 'roster', epoch: 1, gone: [], here: [{ number: 7, key: OWN_KEY }, { number: 8, key: 'd1'.repeat(32) }] });
  check((await talk(stage)).people === 2, 'the roster was not taken');

  // The host half's run ends: a roster takes everyone's number, the visitor's own among them. Offline, and nothing is asked with a new session.
  from = await mark(stage);
  await say(stage, HOST, { kind: 'roster', epoch: 1, gone: [7, 8], here: [] });
  let info = await talk(stage);
  check(info.state === 'joining' && info.offlines === 1 && info.people === 0 && info.me === 0, `after a roster took its own number the copy stands as ${JSON.stringify(info)}`);
  // What the old run still says is not for a copy that is not welcomed.
  await say(stage, HOST, event('ping', 'after the run ended', 1));
  check((await talk(stage)).dropped.early === 1, 'an event after the run ended was not dropped');
  // The next run has built: the host welcomes the session it kept, with the next epoch and the state from nothing.
  await sleep(100);
  await say(stage, HOST, { kind: 'welcome', session: join.frame.session, epoch: 2, you: 7, state: JSON.stringify({ run: 2 }) });
  const second = await sent(stage, 'saw', from);
  check(same(second.data.state, { run: 2 }) && same(second.data.was, [0, 7, 0, 7]) && second.frame.epoch === 2, `after the welcome of the next run the program saw ${JSON.stringify(second.data)}`);
  const asked = (await taken(stage, from)).filter((one) => one.frame.kind === 'join');
  check(asked.every((one) => one.frame.session === join.frame.session), 'after a roster took its own number the page asked with a new session');
  await say(stage, HOST, { kind: 'roster', epoch: 2, gone: [], here: [{ number: 7, key: OWN_KEY }, { number: 8, key: 'd1'.repeat(32) }] });

  // The host half starts again and welcomes the session it has, with no roster before: the state is replaced whole.
  from = await welcome(stage, join, { epoch: 3, state: { fresh: true } });
  const fresh = await sent(stage, 'saw', from);
  check(same(fresh.data.state, { fresh: true }) && same(fresh.data.keys, ['fresh', 'run']), `after a welcome with a new epoch the program saw ${JSON.stringify(fresh.data)}`);
  info = await talk(stage);
  check(info.epoch === 3 && info.people === 0 && info.offlines === 1 && info.welcomes === 3, `after a welcome with a new epoch the copy stands as ${JSON.stringify(info)}`);
  check(fresh.frame.epoch === 3, `the program's send carries the epoch ${fresh.frame.epoch}`);
  // What comes with the epoch before is dropped.
  from = await mark(stage);
  await say(stage, HOST, event('ping', 'of the run before', 2));
  await say(stage, HOST, { kind: 'state', epoch: 2, rev: 9, patch: JSON.stringify({ set: { old: true } }) });
  await say(stage, HOST, event('ping', 'of this run', 3));
  const pong = await sent(stage, 'pong', from);
  await sleep(300);
  check(pong.data.data === 'of this run' && (await sends(stage, from)).length === 1 && (await talk(stage)).dropped.stale === 2, 'something of the epoch before reached the program');

  // Frames of a later epoch whose welcome does not come: dropped, and after a while the page asks again.
  from = await mark(stage);
  await say(stage, HOST, event('ping', 'of a run that did not welcome', 4));
  const first = Date.now();
  await say(stage, HOST, { kind: 'state', epoch: 4, rev: 1, patch: JSON.stringify({ set: { later: true } }) });
  await sleep(500);
  info = await talk(stage);
  check(info.state === 'welcomed' && info.dropped.early === 3 && (await sends(stage, from)).length === 0, `with frames of a later epoch the copy stands as ${JSON.stringify(info)}`);
  const again = await frame(stage, 'a join with a new session', (one) => one.kind === 'join', from);
  const waited = Date.now() - first;
  info = await talk(stage);
  check(again.frame.session !== join.frame.session && info.offlines === 2, `the page asked again with the session ${again.frame.session} and told the copy offline ${info.offlines} times`);
  check(waited > NEW_EPOCH_WAIT_MS - 200 && waited < NEW_EPOCH_WAIT_MS + 1200, `the page asked again ${waited} ms after the first frame of the later epoch`);
  from = await welcome(stage, again, { epoch: 4, you: 7, state: { later: true } });
  const later = await sent(stage, 'saw', from);
  check(same(later.data.state, { later: true }) && later.frame.epoch === 4, `after the welcome of the later epoch the program saw ${JSON.stringify(later.data)}`);

  // The copy holds its thread, and the welcome of another run passes its page meanwhile: what it sends then is for the run before.
  from = await mark(stage);
  const unsent = (await talk(stage)).dropped.unsent;
  await say(stage, HOST, event('busy', 600, 4));
  await sleep(200);
  await say(stage, HOST, { kind: 'welcome', session: again.frame.session, epoch: 5, you: 7, state: JSON.stringify({ run: 5 }) });
  check((await talk(stage)).epoch === 5 && (await sends(stage, from)).length === 0, 'the page was not welcomed to the epoch 5 while the copy was busy');
  const fifth = await sent(stage, 'saw', from);
  check(same(fifth.data.state, { run: 5 }) && fifth.frame.epoch === 5, `after the busy time the program saw ${JSON.stringify(fifth.data)}`);
  await sleep(300);
  check(!(await sends(stage, from)).some((one) => one.name === 'busy'), 'what the copy sent under the epoch 4 went to the run of the epoch 5');
  const lost = (await talk(stage)).dropped.unsent - unsent;
  // With the run the copy has taken the same send goes up.
  await say(stage, HOST, event('busy', 1, 5));
  check((await sent(stage, 'busy', from)).frame.epoch === 5, 'a send of the epoch 5 did not go up');
  quiet(stage);
  return `a roster that took the visitor's own number told the copy offline, and the welcome of the epoch 2 on the same session started it again with ${JSON.stringify(second.data.state)}, with no join of another session; a welcome with the epoch 3 on the same session replaced the state whole (${JSON.stringify(fresh.data.state)}) and emptied the table, and two frames of the epoch 2 were dropped; two frames of the epoch 4 without its welcome were dropped, and ${waited} ms after the first the copy was told offline and the page asked again with a new session; its welcome brought ${JSON.stringify(later.data.state)}; a send the copy wrote under the epoch 4 while the welcome of the epoch 5 waited for it did not go up (${lost} dropped at the page, else at the gate)`;
}

async function two() {
  const stage = await open('pace=0');
  const other = 'b3'.padEnd(64, '0');
  const mine = await begin(stage);
  const theirs = await begin(stage, { host: other, corner: [8, -16], files: program('the neighbour') });
  let from = await mark(stage);
  await say(stage, HOST, { kind: 'welcome', session: mine.join.frame.session, epoch: 1, you: 7, state: '{"whose":"one"}' });
  await say(stage, other, { kind: 'welcome', session: theirs.join.frame.session, epoch: 4, you: 2, state: '{"whose":"two"}' });
  const one = await sent(stage, 'saw', from, HOST);
  const second = await sent(stage, 'saw', from, other);
  check(one.data.state.whose === 'one' && one.data.me === 7 && one.frame.epoch === 1, `the first copy saw ${JSON.stringify(one.data)}`);
  check(second.data.state.whose === 'two' && second.data.me === 2 && second.frame.epoch === 4, `the second copy saw ${JSON.stringify(second.data)}`);

  // An event of one host reaches its own copy alone, and the answer goes to that host alone.
  from = await mark(stage);
  await say(stage, HOST, event('ping', 'to the first', 1));
  const pong = await sent(stage, 'pong', from, HOST);
  await sleep(400);
  const all = (await handed(stage, from)).filter((entry) => entry.frame?.kind === 'send');
  check(all.length === 1 && all[0].peer === HOST && pong.data.data === 'to the first', `an event of the first host was answered as ${all.map((entry) => `${entry.peer.slice(0, 2)}: ${entry.frame.data}`).join('; ')}`);
  // One host says what only the other may: its frames go to its own copy, where they are dropped.
  from = await mark(stage);
  await say(stage, HOST, event('ping', 'with the epoch of the other', 4));
  await say(stage, HOST, { kind: 'welcome', session: theirs.join.frame.session, epoch: 4, you: 2, state: '{"whose":"stolen"}' });
  await say(stage, other, { kind: 'state', epoch: 4, rev: 1, patch: JSON.stringify({ set: { more: 1 } }) });
  const patched = await sent(stage, 'saw', from, other);
  await sleep(400);
  const heard = (await handed(stage, from)).filter((entry) => entry.frame?.kind === 'send');
  check(heard.length === 1 && heard[0].peer === other && same(patched.data.state, { whose: 'two', more: 1 }), `after one host said what only the other may, the copies sent ${heard.map((entry) => `${entry.peer.slice(0, 2)}: ${entry.frame.data}`).join('; ')}`);
  const [first, neighbour] = [await talk(stage, HOST), await talk(stage, other)];
  check(first.dropped.session === 1 && first.dropped.early === 1 && first.epoch === 1 && neighbour.epoch === 4 && neighbour.welcomes === 1, `the two copies stand as ${JSON.stringify([first, neighbour])}`);
  quiet(stage);
  return `two copies welcomed by their own hosts (numbers ${one.data.me} and ${second.data.me}, epochs ${one.frame.epoch} and ${second.frame.epoch}); an event of one host was answered by its own copy alone, to that host alone; a welcome and an event that one host sent for the other's copy were dropped at its own`;
}

const CASES = { join, talk: talking, people, refused, flood, offline, epoch, two };
const names = wanted.length ? wanted : Object.keys(CASES);
let failures = 0;
try {
  for (const name of names) {
    if (!CASES[name]) {
      console.log(`FAIL  ${name}: no such case (there are ${Object.keys(CASES).join(', ')})`);
      failures += 1;
      continue;
    }
    try {
      console.log(`ok    ${name}: ${await CASES[name]()}`);
    } catch (error) {
      failures += 1;
      console.log(`FAIL  ${name}: ${error.message}`);
    }
    for (const context of opened.splice(0)) await context.close();
  }
} finally {
  await browser.close();
}
console.log(failures ? `${failures} of ${names.length} FAILED` : `${names.length} of ${names.length} ok`);
process.exit(failures ? 1 : 0);
