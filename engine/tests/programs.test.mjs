// What a host world promises of its block's program: the host half it runs, and what that half and the
// visitors' copies say to each other. Run it with `node --test 'engine/tests/*.test.mjs'`.
//
// These are two worlds in one process (./two-worlds.mjs): the host's world is the real one, with its real
// hosting and its real host's side of the program, and in most tests the real host half too, a child
// process behind its gate. The visitors are stand-ins that speak the frames and keep what a page keeps.
// The last tests hand the world a half of their own, to see to the number what the system lets through.
//
// The children make their empty working directories under the system's folder for temporary files
// (TMPDIR), and need a system that shows a process's memory under /proc, as every host half does.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { BOX, alive, frames, halves, hostWorld, wait } from './two-worlds.mjs';

const host = await import('../systems/programs/host.ts');
const wire = await import('../sandbox/wire.ts');

/**
 * The program of these tests. Its host half counts, answers, says who it sees and can be made to fail;
 * a visitor's copy of it would do nothing, and none runs here.
 */
const PROGRAM = `
import { world, app } from 'mv';
let told = '[]';
export function init() {
  if (!world.isHost) return;
  app.state.count = 0;
  app.on('add', (data, from) => {
    app.state.count += 1;
    app.state.by = from;
    app.send('added', { count: app.state.count, from, data });
  });
  app.on('whisper', (data, from) => app.sendTo(from, 'psst', { you: from }));
  app.on('tell', (data, from) => app.sendTo(data.to, 'told', { by: from }));
  app.on('enter', (id) => app.send('entered', id));
  app.on('leave', (id) => app.send('left', id));
  app.on('grow', (data) => { app.state.big = 'x'.repeat(data.n); });
  app.on('shrink', () => { delete app.state.big; });
  app.on('hang', () => { for (;;) {} });
  app.on('say', (data) => console.log(String(data)));
}
export function frame(f) {
  const seen = f.others.map((p) => [p.id, p.position.map((v) => Math.round(v * 100) / 100), p.head.position.map((v) => Math.round(v * 100) / 100), p.hands[0] ? p.hands[0].position.map((v) => Math.round(v * 100) / 100) : null]);
  const now = JSON.stringify(seen);
  if (now === told) return;
  told = now;
  app.state.seen = seen;
}
`;

/** A host with the tests' program whose half has built, and visitors 1 to `count` admitted, linked and welcomed. */
async function welcomed(t, count, options = {}) {
  const one = await hostWorld(t, { source: PROGRAM, ...options });
  await one.until(() => one.heard('built').length > 0, 20_000, 'the host half');
  const visitors = [];
  for (let index = 1; index <= count; index += 1) {
    const visitor = one.visitor(index).arrive().link();
    visitor.join(one.manifest());
    visitors.push(visitor);
  }
  await one.until(() => visitors.every((visitor) => visitor.welcomes.length > 0), 5_000, 'the welcomes');
  return { ...one, visitors };
}

test('the numbers a tick is laid out by are the wall\'s own', () => {
  assert.deepEqual(host.PLAYER, wire.PLAYER);
  assert.deepEqual(host.HAND, wire.HAND);
  assert.equal(host.MAX_PLAYERS, wire.MAX_PLAYERS);
  assert.equal(frames.MAX_STATE_BYTES, wire.MAX_STATE_BYTES);
  assert.equal(frames.MAX_NUMBER, wire.MAX_NUMBER);
  assert.equal(host.POSE.LENGTH, 29);
});

test('the shared state: patches are laid over it as a visitor lays them, and what a stranger wrote is refused whole', () => {
  const state = new host.SharedState();
  assert.equal(state.whole(), '{}');
  assert.deepEqual(state.fold({ set: '{"open":false,"count":0}', del: [] }), { patches: ['{"set":{"open":false,"count":0},"del":[]}'] });
  assert.equal(state.whole(), '{"open":false,"count":0}');
  // Only what changed is sent on, written anew, and a key that was not there is not said to be gone.
  assert.deepEqual(state.fold({ set: ' { "count" : 1, "open": false } ', del: ['nothing', 'open'] }), { patches: ['{"set":{"count":1},"del":["open"]}'] });
  assert.equal(state.whole(), '{"count":1}');
  assert.deepEqual(state.fold({ set: '{"count":1}', del: ['nothing'] }), { patches: [] });
  // A key is a key, whatever it is called, and never a member of an object here.
  assert.deepEqual(state.fold({ set: '{"__proto__":{"polluted":true},"constructor":1,"toString":null}', del: [] }), {
    patches: ['{"set":{"__proto__":{"polluted":true},"constructor":1,"toString":null},"del":[]}'],
  });
  assert.equal({}.polluted, undefined);
  assert.equal(state.whole(), '{"count":1,"__proto__":{"polluted":true},"constructor":1,"toString":null}');
  assert.deepEqual(state.fold({ set: '{}', del: ['__proto__', 'constructor', 'toString'] }), { patches: ['{"set":{},"del":["__proto__","constructor","toString"]}'] });

  // What is no JSON, no object, or too much, changes nothing.
  const before = state.whole();
  for (const set of ['', '{', 'null', '[1]', '"text"', '7', '{"a":1}{"b":2}']) {
    assert.match(state.fold({ set, del: ['count'] }).refused, /^a change of the state was dropped/, set);
  }
  assert.match(state.fold({ set: '{}', del: 'count' }).refused, /no list/);
  assert.match(state.fold({ set: JSON.stringify({ big: 'x'.repeat(frames.MAX_STATE_BYTES) }), del: [] }).refused, /over the 12288/);
  assert.equal(state.whole(), before);
  // To the byte: a state of exactly the most is taken, and one byte more is not.
  const room = frames.MAX_STATE_BYTES - new TextEncoder().encode('{"count":1,"big":""}').length;
  assert.equal(state.fold({ set: JSON.stringify({ big: 'x'.repeat(room) }), del: [] }).patches.length, 1);
  assert.equal(new TextEncoder().encode(state.whole()).length, frames.MAX_STATE_BYTES);
  assert.ok(state.fold({ set: JSON.stringify({ big: 'x'.repeat(room + 1) }), del: [] }).refused);
  assert.ok(state.fold({ set: '{"one":1}', del: [] }).refused);
  // Many keys small enough to fit, replaced by one large value: what was set and what went do not fit one frame, and go as two.
  const many = new host.SharedState();
  const keys = Array.from({ length: 200 }, (_, index) => `k${String(index).padStart(3, '0')}${'y'.repeat(40)}`);
  assert.equal(many.fold({ set: JSON.stringify(Object.fromEntries(keys.map((key) => [key, 1]))), del: [] }).patches.length, 1);
  const two = many.fold({ set: JSON.stringify({ big: 'x'.repeat(12_000) }), del: keys });
  assert.equal(two.patches.length, 2);
  for (const patch of two.patches) assert.ok(new TextEncoder().encode(patch).length <= frames.MAX_PATCH_BYTES);
  // What went goes first: a visitor's copy refuses a patch that takes it over the most, and the other order would.
  assert.deepEqual(two.patches.map((patch) => JSON.parse(patch)).map(({ set, del }) => [Object.keys(set), del.length]), [[[], keys.length], [['big'], 0]]);
  assert.equal(many.size, 1);
  // Half a surrogate pair, which JSON may escape, is written as an escape again, so a frame can carry it.
  const odd = new host.SharedState();
  const patch = odd.fold({ set: '{"\\ud800":"\\udfff"}', del: [] }).patches[0];
  assert.doesNotThrow(() => frames.encode({ kind: 'state', epoch: 1, rev: 1, patch }));
});

test('an allowance starts full, is spent, and fills with time up to what it holds', () => {
  const allowance = new host.Allowance(10, 3);
  assert.deepEqual([allowance.take(1, 0), allowance.take(1, 0), allowance.take(1, 0), allowance.take(1, 0)], [true, true, true, false]);
  assert.equal(allowance.take(1, 99), false);
  assert.equal(allowance.take(1, 100), true);
  assert.equal(allowance.has(3, 10_000), true);
  assert.equal(allowance.has(4, 10_000), false);
  // A clock that stands still, or is asked about an earlier moment, gives nothing.
  assert.deepEqual([allowance.take(3, 10_000), allowance.take(1, 10_000), allowance.take(1, 5_000)], [true, false, false]);
});

test('who stands inside, and where a program is told they are: never a place outside the box', () => {
  const pose = (x, y, z) => {
    const floats = new Float32Array(29);
    floats.set([x, y, z], 0);
    floats.set([x, y + 1.6, z], 6);
    floats[12] = 1;
    return floats;
  };
  // The box runs from 20 to 30 along x, from 30 to 40 along z, and is 4 high.
  assert.equal(host.standsInside(pose(25, 0, 35), BOX, false), true);
  assert.equal(host.standsInside(pose(20, 0, 30), BOX, false), true);
  assert.equal(host.standsInside(pose(19.9, 0, 35), BOX, false), false);
  assert.equal(host.standsInside(pose(19.9, 0, 35), BOX, true), true);
  assert.equal(host.standsInside(pose(19.69, 0, 35), BOX, true), false);
  assert.equal(host.standsInside(pose(25, 4.2, 35), BOX, true), true);
  assert.equal(host.standsInside(pose(25, 4.2, 35), BOX, false), false);
  assert.equal(host.standsInside(pose(25, 0, 40.31), BOX, true), false);
  assert.equal(host.standsInside(pose(NaN, 0, 35), BOX, true), false);

  const out = new Float32Array(2 * host.PLAYER.LENGTH);
  const leaning = pose(29.5, 0, 31);
  leaning.set([31, 1.6, 29], 6); // the head over two walls
  leaning[13] = 1;
  leaning.set([29.9, 1, 31.5, 0, 0, 0, 1], 14); // a left hand inside
  leaning[21] = 1;
  leaning.set([33, 9, 31, 0, 0, 0, 1], 22); // a right hand through the wall and the ceiling
  host.writePlayer(out, host.PLAYER.LENGTH, 7, leaning, BOX);
  const record = Array.from(out.subarray(host.PLAYER.LENGTH), (value) => Math.round(value * 100) / 100);
  assert.deepEqual(record, [
    7, 4.5, 0, -4, /* head */ 5, 1.6, -5, 0, 0, 0, 1,
    /* left */ 1, 4.9, 1, -3.5, 0, 0, 0, 1, /* right */ 1, 5, 4, -4, 0, 0, 0, 1,
  ]);
  assert.deepEqual(Array.from(out.subarray(0, host.PLAYER.LENGTH)), new Array(host.PLAYER.LENGTH).fill(0), 'it wrote outside its record');
  // Somebody in the hysteresis: their feet are held at the wall. Numbers that are none: the head is where the feet are, no turn, no hand.
  const edge = pose(19.8, -0.1, 35);
  edge.set([NaN, NaN, NaN, NaN, 0, 0, 1], 6);
  edge[13] = 1;
  edge.set([Infinity, 1, 35, 0, 0, 0, 1], 14);
  host.writePlayer(out, 0, 3, edge, BOX);
  assert.deepEqual(Array.from(out.subarray(0, host.PLAYER.LENGTH)), [3, -5, 0, 0, -5, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
});

test('a roster is cut into frames that each fit', () => {
  assert.deepEqual(host.rosterPieces([], []), []);
  assert.deepEqual(host.rosterPieces([3], ['a']), [{ gone: [3], here: ['a'] }]);
  const gone = Array.from({ length: 600 }, (_, index) => index + 1);
  const here = Array.from({ length: 700 }, (_, index) => ({ number: index + 1, key: new Uint8Array(32) }));
  const pieces = host.rosterPieces(gone, here);
  assert.deepEqual(pieces.map((piece) => [piece.gone.length, piece.here.length]), [[256, 0], [256, 0], [88, 256], [0, 256], [0, 188]]);
  for (const piece of pieces) assert.ok(frames.encode({ kind: 'roster', epoch: 1, ...piece }).length <= frames.MAX_PAYLOAD_BYTES);
  assert.deepEqual(pieces.flatMap((piece) => piece.gone), gone);
  assert.equal(host.keyBytes('zz'.repeat(32)), undefined);
  assert.equal(host.hexOf(host.keyBytes('0aF1'.repeat(16))), '0af1'.repeat(16));
});

// ---- the real host half ----

test('state on join, patches, a send with a true from, a send to one, and a late joiner gets the whole state', async (t) => {
  const { visitors: [ann, bob], visitor, manifest, until, programs, said } = await welcomed(t, 2);

  // The welcome: the session the visitor chose, epoch 1, its own number, and the state `init` set.
  assert.deepEqual(ann.welcomes, [{ kind: 'welcome', session: 1, epoch: 1, you: 1, state: '{"count":0}' }]);
  assert.deepEqual(bob.welcomes, [{ kind: 'welcome', session: 1, epoch: 1, you: 2, state: '{"count":0}' }]);
  // The roster right after it: everyone welcomed, by number and key. The one who was there is told of the one who came.
  assert.deepEqual(ann.frames.slice(0, 3).map((frame) => frame.kind), ['welcome', 'roster', 'roster']);
  assert.deepEqual([...ann.roster], [[1, ann.key], [2, bob.key]]);
  assert.deepEqual(bob.frames.slice(0, 2).map((frame) => frame.kind), ['welcome', 'roster']);
  assert.deepEqual([...bob.roster], [[1, ann.key], [2, bob.key]]);

  // A send: the host half is told who sent it by the number of the visit, whatever the data claims.
  bob.send('add', { from: 1, liar: true });
  await until(() => ann.heard('added').length === 1 && bob.heard('added').length === 1, 5_000, 'the event for everyone');
  assert.deepEqual(ann.heard('added'), [{ count: 1, from: 2, data: { from: 1, liar: true } }]);
  // The patch follows for both, and says only what changed.
  await until(() => ann.stateNow.count === 1 && bob.stateNow.count === 1, 5_000, 'the patch');
  assert.deepEqual(ann.stateNow, { count: 1, by: 2 });
  const patches = ann.frames.filter((frame) => frame.kind === 'state');
  assert.deepEqual(patches.at(-1), { kind: 'state', epoch: 1, rev: patches.at(-1).rev, patch: '{"set":{"count":1,"by":2},"del":[]}' });

  // A send to one: only that one hears it.
  ann.send('whisper');
  await until(() => ann.heard('psst').length === 1, 5_000, 'the whisper');
  bob.send('tell', { to: 1 });
  await until(() => ann.heard('told').length === 1, 5_000, 'the word for one');
  assert.deepEqual(ann.heard('told'), [{ by: 2 }]);
  await wait(200);
  assert.deepEqual([bob.heard('psst'), bob.heard('told')], [[], []]);
  // To a number nobody has: nobody.
  bob.send('tell', { to: 77 });

  // A late joiner is given the whole state in its welcome, and no event from before.
  const cat = visitor(3).arrive().link();
  cat.join(manifest(), 500);
  await until(() => cat.welcomes.length === 1, 5_000, 'the late welcome');
  assert.deepEqual(cat.welcomes[0], { kind: 'welcome', session: 500, epoch: 1, you: 3, state: '{"count":1,"by":2}' });
  assert.deepEqual([...cat.roster], [[1, ann.key], [2, bob.key], [3, cat.key]]);
  assert.deepEqual(cat.events, []);
  assert.deepEqual([...ann.roster], [...cat.roster]);
  // And the next patch reaches all three alike.
  cat.send('add');
  await until(() => [ann, bob, cat].every((each) => each.stateNow.count === 2 && each.stateNow.by === 3), 5_000, 'the patch for three');

  // No frame ever went to a visitor as bytes that are no frame, and none carried a key but the roster.
  for (const each of [ann, bob, cat]) assert.deepEqual(each.unread, []);
  assert.deepEqual(programs.status().state, 'running');
  assert.equal(programs.status().welcomed, 3);
  assert.deepEqual(said.filter(([name]) => name === 'ended'), []);
});

test('a reload drops what was sent for the epoch before, and welcomes again with the next epoch; so does another version', async (t) => {
  const { visitors: [ann, bob], hosting, programs, until, heard, manifest, write } = await welcomed(t, 2);
  ann.send('add');
  await until(() => bob.stateNow.count === 1, 5_000, 'the first count');
  const first = halves.at(-1).pid;

  // A reload though nothing changed: the program begins again.
  assert.deepEqual(await hosting.reload(), { ok: true, manifest: manifest(), changed: false });
  // Everyone is told that everyone is gone, with the epoch that ends, before anything of the next.
  await until(() => ann.offline && bob.offline, 5_000, 'the end of the welcome');
  assert.deepEqual(ann.frames.at(-1), { kind: 'roster', epoch: 1, gone: [1, 2], here: [] });
  assert.deepEqual([...ann.roster], []);
  // What a copy sends now, for the epoch it knows, is for a half that is no more.
  ann.send('add');
  ann.send('add');
  // Nobody asked again: the join of each visit is kept, and answered when the new half has built.
  await until(() => ann.welcomes.length === 2 && bob.welcomes.length === 2, 20_000, 'the second welcome');
  assert.deepEqual(ann.welcomes[1], { kind: 'welcome', session: 1, epoch: 2, you: 1, state: '{"count":0}' });
  assert.deepEqual(bob.welcomes[1], { kind: 'welcome', session: 1, epoch: 2, you: 2, state: '{"count":0}' });
  assert.deepEqual([...ann.roster], [[1, ann.key], [2, bob.key]]);
  assert.deepEqual(heard('ended'), [[1, 'reloaded', 'a reload was asked for', undefined]]);
  assert.deepEqual(heard('started').map(([epoch]) => epoch), [1, 2]);
  await until(() => !alive(first), 3_000, 'the end of the half of the first epoch');
  // A send that still names the old epoch is dropped; one for the new epoch counts from nothing.
  const refusedBefore = programs.status().counters.framesRefused;
  bob.send('add', undefined, 1);
  bob.send('add');
  await until(() => ann.stateNow.count === 1, 5_000, 'the count of the new epoch');
  await wait(300);
  assert.deepEqual(ann.stateNow, { count: 1, by: 2 });
  assert.ok(programs.status().counters.framesRefused > refusedBefore);

  // Another version: its manifest is another, so a copy of the old one is not welcomed, and one of the new is.
  const old = manifest();
  write(`${PROGRAM}\n// changed`);
  await until(() => manifest() !== old && heard('built').length === 3, 20_000, 'the new version');
  assert.deepEqual(heard('ended').at(-1), [2, 'replaced', 'another version of the program is in force', undefined]);
  await wait(300);
  assert.equal(ann.welcomes.length, 2, 'a copy of the old version was welcomed to the new one');
  assert.equal(ann.offline, true);
  ann.join(old);
  await wait(300);
  assert.equal(ann.welcomes.length, 2);
  ann.join(manifest());
  await until(() => ann.welcomes.length === 3, 5_000, 'the welcome to the new version');
  assert.deepEqual(ann.welcomes[2], { kind: 'welcome', session: 3, epoch: 3, you: 1, state: '{"count":0}' });
  assert.deepEqual([...ann.roster], [[1, ann.key]]);
  assert.equal(programs.status().epoch, 3);
});

test('a host half that hangs is ended, started again after its wait, and welcomes again', async (t) => {
  const { visitors: [ann, bob], programs, until, heard } = await welcomed(t, 2, { settings: { tickMs: 500 }, restartMs: [300, 5_000] });
  ann.send('add');
  await until(() => bob.stateNow.count === 1, 5_000, 'the count');
  const first = halves.at(-1).pid;
  ann.send('hang');
  await until(() => heard('ended').length === 1, 10_000, 'the end of a half that hangs');
  const [epoch, why, message, retryMs] = heard('ended')[0];
  assert.deepEqual([epoch, why, retryMs], [1, 'time', 300]);
  assert.match(message, /was not answered within 500 ms/);
  // The child was killed by then; the system takes a moment to take it away.
  await until(() => !alive(first), 3_000, 'the end of the child that hung');
  await until(() => ann.offline && bob.offline, 2_000, 'the end of the welcome');
  const waiting = programs.status();
  assert.equal(waiting.state === 'waiting' || waiting.state === 'starting' || waiting.state === 'running', true);
  assert.deepEqual(waiting.lastEnd, { epoch: 1, why: 'time', message });
  // Started again by itself: the same sessions, the next epoch, the state from nothing.
  await until(() => ann.welcomes.length === 2 && bob.welcomes.length === 2, 20_000, 'the welcome after the crash');
  assert.deepEqual(ann.welcomes[1], { kind: 'welcome', session: 1, epoch: 2, you: 1, state: '{"count":0}' });
  assert.deepEqual(heard('started').map(([each]) => each), [1, 2]);
  bob.send('add');
  await until(() => ann.stateNow.count === 1 && ann.stateNow.by === 2, 5_000, 'the count after the crash');
  assert.equal(programs.status().state, 'running');
});

test('numbers are fresh on a return and kept over a link that drops, and the program sees leave and then enter', async (t) => {
  const { visitors: [ann, bob], visitor, manifest, programs, until } = await welcomed(t, 2);
  // Both stand in the box.
  ann.pose(24, 0, 34);
  bob.pose(26, 0, 36);
  await until(() => ann.heard('entered').length === 2, 5_000, 'the two entering');
  assert.deepEqual(ann.heard('entered').sort(), [1, 2]);

  // Bob's link drops and opens again within his visit. Ann is told he is gone, and the program sees him leave.
  bob.unlink();
  await until(() => ann.heard('left').length === 1, 5_000, 'the leaving');
  assert.deepEqual(ann.heard('left'), [2]);
  await until(() => ann.roster.size === 1, 1_000, 'the roster without bob');
  assert.deepEqual([...ann.roster], [[1, ann.key]]);
  assert.equal(programs.numberOf(bob.key), 2);
  bob.link();
  // The join of his visit is still held, so he is welcomed again without asking, with the number he had.
  await until(() => bob.welcomes.length === 2, 5_000, 'the welcome on the new link');
  assert.deepEqual(bob.welcomes[1].you, 2);
  await until(() => ann.roster.size === 2, 1_000, 'the roster with bob again');
  assert.deepEqual([...ann.roster], [[1, ann.key], [2, bob.key]]);
  assert.deepEqual([...bob.roster], [[1, ann.key], [2, bob.key]]);
  // His pose went with the link: he enters again when the next one arrives.
  await wait(200);
  assert.deepEqual(ann.heard('entered').sort(), [1, 2]);
  bob.pose(26, 0, 36);
  await until(() => ann.heard('entered').length === 3, 5_000, 'the entering again');
  assert.deepEqual(ann.heard('entered').at(-1), 2);

  // A copy that starts anew within the visit joins with another session: leave, then enter, though no tick may lie between.
  const session = bob.join(manifest());
  await until(() => bob.welcomes.length === 3, 5_000, 'the welcome of the new copy');
  assert.deepEqual([bob.welcomes[2].session, bob.welcomes[2].you], [session, 2]);
  await until(() => ann.heard('left').length === 2 && ann.heard('entered').length === 4, 5_000, 'leave and enter of the new copy');
  const order = ann.events.filter(([name, data]) => (name === 'left' || name === 'entered') && data === 2).map(([name]) => name);
  assert.deepEqual(order, ['entered', 'left', 'entered', 'left', 'entered']);

  // Bob walks away and comes back: another visit, another number, and his old one is gone for good.
  bob.unlink().leave();
  await until(() => ann.heard('left').length === 3, 5_000, 'the leaving for good');
  assert.equal(programs.numberOf(bob.key), undefined);
  bob.arrive().link();
  bob.join(manifest());
  await until(() => bob.welcomes.length === 4, 5_000, 'the welcome of the return');
  assert.equal(bob.welcomes[3].you, 3);
  await until(() => ann.roster.has(3) && !ann.roster.has(2), 1_000, 'the roster with his new number');
  assert.deepEqual([...ann.roster], [[1, ann.key], [3, bob.key]]);
  // A roster does not outlive the visit it was sent in: his page begins the new visit with none.
  assert.deepEqual([...bob.roster].sort(([one], [other]) => one - other), [[1, ann.key], [3, bob.key]]);
  const cat = visitor(3).arrive().link();
  cat.join(manifest());
  await until(() => cat.welcomes.length === 1, 5_000, 'the fourth number');
  assert.equal(cat.welcomes[0].you, 4);

  // A part ends the welcome and the join: nothing is welcomed again by itself.
  cat.part();
  await until(() => !ann.roster.has(4), 5_000, 'the roster after a part');
  cat.unlink().link();
  await wait(300);
  assert.equal(cat.welcomes.length, 1);
});

test('the program is told only of who stands inside the box, in the block\'s frame, by number', async (t) => {
  const { visitors: [ann, bob], visitor, until, programs } = await welcomed(t, 2);
  const seen = () => ann.stateNow.seen;
  // Ann in the middle with a hand, Bob outside the wall.
  ann.pose(25, 0, 35, [25.5, 1, 35.5]);
  bob.pose(19.5, 0, 35);
  await until(() => seen()?.length === 1, 5_000, 'the one inside');
  assert.deepEqual(seen(), [[1, [0, 0, 0], [0, 1.6, 0], [0.5, 1, 0.5]]]);
  // Bob steps in, to the corner: the block's frame has its origin at the middle of the floor.
  bob.pose(20.5, 0, 39);
  await until(() => seen()?.length === 2, 5_000, 'the two inside');
  assert.deepEqual(seen()[1], [2, [-4.5, 0, 4], [-4.5, 1.6, 4], null]);
  // Just over the line he is still told, at the wall; further out he is not, and nothing says where he went.
  bob.pose(19.8, 0, 39);
  await until(() => seen()?.[1]?.[1][0] === -5, 5_000, 'the place at the wall');
  assert.deepEqual(seen()[1], [2, [-5, 0, 4], [-5, 1.6, 4], null]);
  bob.pose(19.6, 0, 39);
  await until(() => seen()?.length === 1, 5_000, 'the one who left');
  // Coming back to where the hysteresis still held him is not enough to be inside.
  bob.pose(19.8, 0, 39);
  await wait(300);
  assert.equal(seen().length, 1);
  assert.equal(programs.status().inside, 1);
  // Somebody whose copy has not joined is not told, wherever they stand, and neither is a peer that is no visitor.
  const cat = visitor(3).arrive().link();
  cat.pose(25, 0, 35);
  visitor(4).link().pose(25, 0, 35);
  await wait(300);
  assert.deepEqual(seen().map(([id]) => id), [1]);
  // No key ever reached the child: what it was started with and handed holds none. (Its sends and state say what it saw.)
  const everything = JSON.stringify([ann.frames.filter((frame) => frame.kind !== 'roster'), ann.events]);
  for (const each of [ann, bob, cat]) assert.ok(!everything.includes(each.key));
});

test('a state too large is not sent: the visitors keep the last one, and the author is told', async (t) => {
  const { visitors: [ann, bob], until, heard } = await welcomed(t, 2);
  ann.send('grow', { n: 12_000 });
  await until(() => bob.stateNow.big?.length === 12_000, 5_000, 'a large state');
  ann.send('grow', { n: 13_000 });
  await until(() => heard('log').some(([, , text]) => /over the 12288/.test(text)), 5_000, 'the word for the author');
  await wait(300);
  assert.equal(bob.stateNow.big.length, 12_000);
  ann.send('shrink');
  await until(() => bob.stateNow.big === undefined, 5_000, 'the state after it shrank');
  assert.deepEqual(bob.stateNow.count, 0);
});

test('where the system shows no process\'s memory there is no host half: the block is served, nobody is welcomed, and it is tried again after a growing wait', async (t) => {
  const one = await hostWorld(t, { source: PROGRAM, settings: { proc: '/nowhere/proc' }, restartMs: [200, 600] });
  const ann = one.visitor(1).arrive().link();
  await one.until(() => one.heard('ended').length >= 3, 10_000, 'three ends');
  ann.join(one.manifest());
  const ends = one.heard('ended');
  assert.deepEqual(ends.slice(0, 3).map(([epoch, why, , retryMs]) => [epoch, why, retryMs]), [[1, 'memory', 200], [2, 'memory', 600], [3, 'memory', 600]]);
  assert.match(ends[0][2], /does not say how much memory a process holds/);
  // The starts lie as far apart as the waits say, and not closer.
  const at = one.said.filter(([name]) => name === 'started').length;
  assert.ok(at >= 3 && at <= 4);
  const status = one.programs.status();
  assert.equal(status.state, 'waiting');
  assert.ok(status.retryMs > 0 && status.retryMs <= 600);
  assert.equal(status.lastEnd.why, 'memory');
  // The block is served all the same, and the visitor's join stays unanswered.
  assert.equal(one.hosting.status().scene, one.manifest());
  await wait(400);
  assert.deepEqual(ann.frames, []);
  assert.equal(status.welcomed, 0);
});

test('a program without an inside has no host half, and a world that was handed nothing to start one with runs none', async (t) => {
  const none = await hostWorld(t, { source: PROGRAM, check: async () => ({ errors: [], outside: null, inside: false }) });
  await none.until(() => none.manifest() !== undefined, 5_000, 'the scene');
  await wait(300);
  assert.equal(none.programs.status().state, 'none');
  assert.deepEqual(none.said, []);
  assert.equal(none.hosting.program().inside, false);

  const off = await hostWorld(t, { source: PROGRAM, start: null });
  const ann = off.visitor(1).arrive().link();
  await off.until(() => off.manifest() !== undefined, 5_000, 'the scene');
  ann.join(off.manifest());
  await wait(300);
  assert.equal(off.programs.status().state, 'off');
  assert.deepEqual([off.said, ann.frames], [[], []]);
});

test('thirty-two visitors that all send as fast as the protocol lets them: the half lives, is handed no more than its rate, and everyone has a turn', async (t) => {
  const { visitors, programs, until, heard } = await welcomed(t, 32);
  const before = programs.status().counters.events;
  // Five seconds of thirty messages a second from each, 16 KiB between them every second: what the protocol's pace allows,
  // three times what the half is handed, and more than can wait for it.
  const filler = 'x'.repeat(500);
  const started = performance.now();
  const rounds = 50;
  for (let round = 0; round < rounds; round += 1) {
    for (const visitor of visitors) for (let n = 0; n < 3; n += 1) visitor.send('add', filler);
    await wait(100);
  }
  const seconds = (performance.now() - started) / 1000;
  const status = programs.status();
  const handed = status.counters.events - before;
  assert.equal(status.state, 'running');
  assert.deepEqual(heard('ended'), []);
  assert.ok(handed <= host.HALF_EVENTS_AT_ONCE + host.HALF_EVENTS_A_SECOND * (seconds + 0.1), `the half was handed ${handed} events in ${seconds} s`);
  assert.ok(handed >= host.HALF_EVENTS_A_SECOND * seconds * 0.6, `the half was handed only ${handed} events in ${seconds} s`);
  assert.ok(status.counters.framesRefused > 0, 'nothing was dropped, though more was sent than the half is handed');
  // The half answered all along: it counted what it was handed, and the last word reached a visitor.
  await until(() => visitors[0].stateNow.count >= handed * 0.9, 10_000, 'the count of what was handed over');
  assert.ok(visitors[0].stateNow.count <= status.counters.events);
  console.log(`      32 visitors sent ${32 * 3 * rounds} events in ${seconds.toFixed(2)} s: ${handed} were handed to the half, ${status.counters.framesRefused} dropped, and it counted ${visitors[0].stateNow.count}`);
});

test('the example block believes a step only of somebody it sees at the plate', async (t) => {
  // The real program of dev/blocks/plate. Its plate is a metre in front of the middle of the box, which here is at 25, 35.
  const one = await hostWorld(t, { source: readFileSync(new URL('../../dev/blocks/plate/main.js', import.meta.url), 'utf8') });
  await one.until(() => one.heard('built').length > 0, 20_000, 'the host half');
  const [ann, bob] = [1, 2].map((index) => one.visitor(index).arrive().link());
  for (const visitor of [ann, bob]) visitor.join(one.manifest());
  await one.until(() => ann.welcomes.length === 1 && bob.welcomes.length === 1 && bob.stateNow.toggles === 0, 5_000, 'the welcomes');
  // Ann stands at the far wall and says that she stepped onto the plate; bob says so and the host sees him nowhere.
  ann.pose(25, 0, 39);
  ann.send('toggle');
  bob.send('toggle');
  await wait(1_000);
  assert.deepEqual(bob.stateNow, { on: false, toggles: 0, by: 0 });
  // Her claim is not kept for later: at the plate she has to step onto it anew.
  ann.pose(25, 0, 34);
  await wait(300);
  assert.equal(bob.stateNow.toggles, 0);
  ann.send('toggle');
  await one.until(() => bob.stateNow.toggles === 1, 2_000, 'the step of somebody at the plate');
  assert.deepEqual(bob.stateNow, { on: true, toggles: 1, by: ann.you });
  // A claim that comes a moment before the pose that bears it out is believed.
  bob.send('toggle');
  await wait(150);
  bob.pose(25.5, 0, 34.2);
  await one.until(() => ann.stateNow.toggles === 2, 2_000, 'the step that was seen a moment later');
  assert.deepEqual(ann.stateNow, { on: false, toggles: 2, by: bob.you });
});

test('when the world ends the child is gone, and no child of these tests is left', async (t) => {
  const one = await welcomed(t, 1);
  const pid = halves.at(-1).pid;
  assert.ok(pid > 0 && alive(pid));
  one.end();
  await one.until(() => !alive(pid), 3_000, 'the end of the child');
  assert.deepEqual(one.network.log, ['release', 'leave']);
  assert.equal(one.programs.status().lastEnd.why, 'stopped');
  await wait(100);
  for (const half of halves) assert.equal(half.pid > 0 && alive(half.pid), false, `the child ${half.pid} is still there`);
});

// ---- a half of the test's own, and the world ticked by hand ----

/** The time on the world's clock at which these tests begin, in milliseconds. */
const T = 100_000;

/**
 * A host world ticked by hand whose halves are the test's: `made` holds one for each start, with what it
 * was started with, what it was told (`ticks`, `events`) and `on`, through which the test speaks as the
 * half. The first half has built, unless `built` is false.
 */
async function byHand(t, { built = true, ...options } = {}) {
  const made = [];
  const start = (program, on) => {
    const half = { program, on, ticks: [], events: [], stopped: false };
    made.push(half);
    return {
      tick: (n, time, delta, players) => void half.ticks.push({ n, time, delta, players: Array.from(players) }),
      event: (name, from, json) => void half.events.push([name, from, json]),
      stop: () => void (half.stopped = true),
    };
  };
  const one = await hostWorld(t, { source: PROGRAM, byHand: true, start, ...options });
  one.world.resync(T);
  let now = T;
  /** Ticks the world `ms` later than the last time. */
  const pass = async (ms = 50) => one.tick((now += ms));
  await pass(0);
  await pass(0);
  assert.equal(made.length, 1, 'the half was not started with the first scene');
  if (built) made[0].on.built();
  const settle = () => new Promise((done) => setImmediate(done));
  /** Visitor `index`, admitted, linked and with its join sent. */
  const joined = async (index) => {
    const visitor = one.visitor(index).arrive().link();
    visitor.join(one.manifest());
    await settle();
    return visitor;
  };
  return { ...one, made, pass, settle, joined, now: () => now };
}

test('a half is started with the files every visitor is served, the size, and chance that is new each time', async (t) => {
  const { made, hosting, manifest, heard, pass } = await byHand(t, { built: false });
  const { program } = made[0];
  assert.equal(program.main, 'main.js');
  assert.deepEqual(program.size, [10, 4, 10]);
  assert.deepEqual(program.files.map(([path, bytes]) => [path, new TextDecoder().decode(bytes)]), [['main.js', PROGRAM]]);
  assert.equal(program.files[0][1], hosting.program().files[0][1], 'the bytes are not the ones in force');
  assert.equal(program.seed.length, 32);
  assert.deepEqual(heard('started'), [[1, manifest()]]);
  made[0].on.ended('exit', 'it went');
  await pass(1_000);
  assert.equal(made.length, 2);
  assert.notDeepEqual(made[1].program.seed, program.seed);
  // A half that is not built is not ticked, and is handed nothing.
  await pass();
  assert.deepEqual([made[1].ticks, made[1].events], [[], []]);
});

test('a half that keeps ending is started again after waits that grow, and from the first wait again once it ran steadily', async (t) => {
  const { made, pass, heard, programs, now } = await byHand(t, { built: false });
  const ends = [];
  const until = async (count) => {
    while (made.length < count) await pass(50);
    return now();
  };
  let last = now();
  for (let round = 1; round <= 5; round += 1) {
    made.at(-1).on.ended('exit', `end ${round}`);
    assert.equal(programs.status().state, 'waiting');
    const at = await until(round + 1);
    ends.push(at - last);
    last = at;
  }
  assert.deepEqual(ends, [1_000, 5_000, 30_000, 300_000, 300_000]);
  assert.deepEqual(heard('ended').map(([epoch, why, message, retryMs]) => [epoch, why, message, retryMs]).at(-1), [5, 'exit', 'end 5', 300_000]);
  assert.deepEqual(heard('started').map(([epoch]) => epoch), [1, 2, 3, 4, 5, 6]);
  // One that built and ran a minute before it ended begins the waits anew; one that built and ended sooner does not.
  made.at(-1).on.built();
  await pass(30_000);
  made.at(-1).on.ended('time', 'soon');
  assert.equal(heard('ended').at(-1)[3], 300_000);
  await until(7);
  made.at(-1).on.built();
  await pass(60_000);
  made.at(-1).on.ended('time', 'late');
  assert.equal(heard('ended').at(-1)[3], 1_000);
  // What an ended half still says is not heard, and neither is a second end.
  const old = made.at(-1);
  old.on.built();
  old.on.log(0, 'a late word');
  old.on.ended('exit', 'again');
  assert.equal(heard('ended').at(-1)[2], 'late');
  assert.equal(heard('log').length, 0);
});

test('a start that throws is a half that ended, and a reload starts at once and forgets the failures', async (t) => {
  let fail = true;
  const made = [];
  const start = (program, on) => {
    if (fail) throw new Error('no child can be had');
    made.push(on);
    return { tick() {}, event() {}, stop() {} };
  };
  const one = await hostWorld(t, { source: PROGRAM, byHand: true, start });
  one.world.resync(T);
  await one.tick(T);
  await one.tick(T);
  assert.deepEqual(one.heard('ended'), [[1, 'exit', 'the host half could not be started: no child can be had', 1_000]]);
  await one.tick(T + 1_000);
  assert.equal(one.heard('ended').at(-1)[3], 5_000);
  fail = false;
  const reload = one.hosting.reload();
  await one.tick(T + 1_050);
  assert.equal((await reload).changed, false);
  assert.equal(made.length, 1, 'the reload did not start the half at once');
  assert.equal(one.programs.status().epoch, 3);
  made[0].ended('exit', 'the first after a reload');
  assert.equal(one.heard('ended').at(-1)[3], 1_000);
});

test('the half is ticked twenty times a second by a world that ticks that fast, and as often as the world by one that is slower', async (t) => {
  const { made, pass } = await byHand(t);
  const [half] = made;
  for (let n = 0; n < 20; n += 1) await pass(50);
  assert.equal(half.ticks.length, 20);
  assert.deepEqual(half.ticks.map((tick) => tick.n), Array.from({ length: 20 }, (_, n) => n + 1));
  assert.deepEqual(half.ticks.slice(0, 3).map((tick) => [tick.time, tick.delta]), [[0.05, 0.05], [0.1, 0.05], [0.15, 0.05]]);
  // A page's world, ticked sixty times a second: still twenty.
  half.ticks.length = 0;
  for (let n = 0; n < 60; n += 1) await pass(n % 3 === 0 ? 16 : 17);
  assert.equal(half.ticks.length, 20);
  // A world ticked ten times a second: ten, and never two for one tick of the world, also after a long pause.
  half.ticks.length = 0;
  for (let n = 0; n < 10; n += 1) await pass(100);
  await pass(5_000);
  await pass(10);
  assert.equal(half.ticks.length, 12);
  assert.ok(half.ticks.every((tick) => tick.delta <= 0.1));
});

test('frames are taken only from a visitor of this block, only as a visitor may send them, and only for the epoch that runs', async (t) => {
  const { made, visitor, joined, manifest, programs, settle, network, pass } = await byHand(t);
  const [half] = made;
  const ann = await joined(1);
  assert.equal(ann.welcomes.length, 1);
  const counters = () => programs.status().counters;

  // A peer that is linked and is no visitor: nothing it sends is looked at.
  const eve = visitor(9).link();
  eve.join(manifest());
  eve.send('add', 1, 1);
  await settle();
  assert.deepEqual([eve.frames, half.events, counters().framesIn], [[], [], 1]);
  // A peer whose visit is over is no visitor either.
  const bob = await joined(2);
  assert.equal(bob.welcomes.length, 1);
  bob.leave();
  bob.send('add');
  bob.join(manifest());
  // Ann was told a moment ago that bob is there: that he left is told with her next change.
  await pass(host.ROSTER_EVERY_MS);
  await settle();
  assert.deepEqual([half.events, bob.welcomes.length, counters().framesIn], [[], 1, 2]);

  // What a host sends is not taken from a visitor, nor bytes that are no frame, nor a send for a visitor's copy.
  const refused = counters().framesRefused;
  ann.raw(frames.encode({ kind: 'welcome', session: 1, epoch: 1, you: 1, state: '{"count":99}' }));
  ann.raw(frames.encode({ kind: 'state', epoch: 1, rev: 1, patch: '{"set":{"count":99},"del":[]}' }));
  ann.raw(frames.encode({ kind: 'roster', epoch: 1, gone: [1], here: [] }));
  ann.raw(frames.encode({ kind: 'send', to: 'visitor', epoch: 1, name: 'add', data: '' }));
  ann.raw(new Uint8Array(0));
  ann.raw(new Uint8Array([2, 0, 1, 0, 0, 0, 5, 101, 110, 116, 101, 114])); // a send named `enter`
  ann.raw(new Uint8Array([99, 1, 2, 3]));
  ann.raw(new Uint8Array(20_000));
  // An epoch that is not the one that runs, before or after it.
  ann.send('add', 1, 2);
  ann.send('add', 1, 4_000_000_000);
  await settle();
  assert.deepEqual(half.events, []);
  assert.equal(counters().framesRefused - refused, 10);
  assert.deepEqual(ann.frames.map((frame) => frame.kind), ['welcome', 'roster', 'roster', 'roster']);

  // And a true send is an event, with the number of the visit and the text as it came, also when it is no JSON.
  ann.send('add', { n: 1 });
  ann.raw(frames.encode({ kind: 'send', to: 'host', epoch: 1, name: 'odd', data: '{not json' }));
  ann.raw(frames.encode({ kind: 'send', to: 'host', epoch: 1, name: 'none', data: '' }));
  assert.deepEqual(half.events, [['add', 1, '{"n":1}'], ['odd', 1, '{not json'], ['none', 1, '']]);
  // A copy that is not welcomed sends nothing that counts: a join for another manifest is held and not answered.
  const cat = visitor(3).arrive().link();
  cat.join('ab'.repeat(32));
  cat.send('add', 1, 1);
  await settle();
  assert.deepEqual([cat.frames, half.events.length], [[], 3]);
  assert.equal(network.sent.filter(([peer]) => peer === cat.key).length, 0);
});

test('a visit is welcomed once for a join, however often it is repeated, and joining and parting in a loop is paced', async (t) => {
  const { made, joined, manifest, programs, settle, pass } = await byHand(t);
  const ann = await joined(1);
  const bob = await joined(2);
  // The same join again and again, as a copy does that has not heard its welcome yet: one welcome.
  for (let n = 0; n < 50; n += 1) ann.join(manifest(), 1);
  await settle();
  assert.equal(ann.welcomes.length, 1);
  assert.equal(programs.status().counters.welcomes, 2);

  // New sessions in a loop: the allowance gives three welcomes at once, and then one in two seconds.
  const rosterBefore = bob.frames.filter((frame) => frame.kind === 'roster').length;
  for (let n = 0; n < 200; n += 1) ann.join(manifest());
  await settle();
  assert.equal(ann.welcomes.length, 3);
  for (let n = 0; n < 200; n += 1) {
    ann.part(ann.session);
    ann.join(manifest());
  }
  await settle();
  assert.equal(ann.welcomes.length, 3);
  // Ten seconds of it: five more, each with the latest session it asked with.
  for (let n = 0; n < 200; n += 1) {
    ann.join(manifest());
    await pass(50);
  }
  await settle();
  assert.equal(ann.welcomes.length, 8);
  assert.equal(ann.welcomes.at(-1).you, 1);
  // What it cost the other visitor: a change of the roster for each welcome and each end of one, and no more.
  const rosters = bob.frames.filter((frame) => frame.kind === 'roster').length - rosterBefore;
  assert.ok(rosters <= 2 * 7 + 2, `the other visitor was sent ${rosters} rosters`);
  // And the program: it is shown the visitor at most as often as it was welcomed.
  assert.ok(made[0].ticks.length >= 200);
});

test('a visitor that floods fills its own waiting room and nobody else\'s, and the half is handed what its rate allows', async (t) => {
  const { made, joined, programs, pass, settle } = await byHand(t);
  const [half] = made;
  const ann = await joined(1);
  const bob = await joined(2);
  // Ten thousand events at once from one visitor: what the half's allowance holds goes on at once, 64 wait, the rest is dropped.
  for (let n = 0; n < 10_000; n += 1) ann.send('add', n);
  assert.equal(half.events.length, host.HALF_EVENTS_AT_ONCE);
  assert.equal(programs.status().counters.framesRefused, 10_000 - host.HALF_EVENTS_AT_ONCE - host.MAX_WAITING_EVENTS);
  // The other visitor's event waits its turn behind one of the flooder's, not behind all of them.
  bob.send('add', 'bob');
  ann.send('add', 'dropped');
  await pass(50);
  const after = half.events.slice(host.HALF_EVENTS_AT_ONCE);
  assert.equal(after.length, host.HALF_EVENTS_A_SECOND / 20);
  assert.deepEqual(after.slice(0, 3), [['add', 1, '64'], ['add', 2, '"bob"'], ['add', 1, '65']]);
  // In order, and none twice: the first sixty-four, then the sixty-four that waited.
  for (let n = 0; n < 20; n += 1) await pass(50);
  const anns = half.events.filter(([, from]) => from === 1).map(([, , json]) => Number(json));
  assert.deepEqual(anns, Array.from({ length: 128 }, (_, n) => n));

  // Bytes are held to a pace as events are: large events at once are handed on at 256 KiB a second.
  half.events.length = 0;
  await pass(2_000);
  const large = 'x'.repeat(4_000);
  let handed = 0;
  for (let round = 0; round < 40; round += 1) {
    for (let n = 0; n < 20; n += 1) {
      ann.send('add', large);
      bob.send('add', large);
    }
    await pass(50);
  }
  handed = half.events.reduce((sum, [, , json]) => sum + json.length, 0);
  assert.ok(handed <= host.HALF_EVENT_BYTES_AT_ONCE + 2.05 * host.HALF_EVENT_BYTES_A_SECOND, `${handed} bytes were handed on in two seconds`);
  assert.ok(handed >= 1.5 * host.HALF_EVENT_BYTES_A_SECOND, `only ${handed} bytes were handed on in two seconds`);
  const share = half.events.filter(([, from]) => from === 2).length / half.events.length;
  assert.ok(share > 0.45 && share < 0.55, `one of two visitors had ${share} of the turns`);
  // What waits for a visitor ends with its welcome: nothing of an old copy reaches the half later.
  for (let n = 0; n < 60; n += 1) ann.send('add', 'late');
  const waitingBefore = half.events.length;
  ann.part();
  await settle();
  for (let n = 0; n < 40; n += 1) await pass(50);
  assert.equal(half.events.slice(waitingBefore).filter(([, from]) => from === 1).length, 0);
});

test('what a visit holds is bounded, and a peer that is no visitor is held nothing for', async (t) => {
  const { visitor, joined, manifest, programs, settle, pass } = await byHand(t);
  // Poses and frames from a thousand peers that are no visitors leave nothing behind.
  for (let index = 100; index < 228; index += 1) {
    const stranger = visitor(index);
    stranger.link();
    stranger.pose(25, 0, 35);
    stranger.join(manifest());
  }
  await settle();
  assert.deepEqual([programs.status().visitors, programs.status().welcomed, programs.status().counters.framesIn], [0, 0, 0]);
  // A visitor that never joins costs nothing, not even a number, and a visit that ends is forgotten.
  const ann = await joined(1);
  for (let round = 0; round < 50; round += 1) {
    const one = visitor(50).arrive().link();
    one.pose(25, 0, 35);
    one.unlink().leave();
  }
  assert.equal(programs.status().visitors, 1);
  const cat = await joined(3);
  assert.equal(cat.welcomes[0].you, 2);
  await pass();
  assert.deepEqual([...ann.roster.keys()], [1, 2]);
});

test('a number is taken by a first welcome alone, and neither a return nor a crowd of strangers takes them faster than the two allowances let', async (t) => {
  const { visitor, joined, manifest, programs, settle, pass } = await byHand(t);
  const left = programs.status().numbersLeft;
  assert.equal(left, 2 ** 24 - 1);
  // Visits that begin and end, linked or not, with a join for another program or with none.
  for (let round = 0; round < 5_000; round += 1) {
    const one = visitor(50).arrive();
    if (round % 2 === 0) one.link();
    if (round % 4 === 0) one.join('ab'.repeat(32));
    one.unlink().leave();
  }
  assert.equal(programs.status().numbersLeft, left);

  // One peer that is let in, leaves and comes back in a loop: its allowance is the peer's and not the visit's.
  const ann = visitor(1);
  const round = () => {
    ann.arrive().link();
    ann.join(manifest());
    ann.unlink().leave();
  };
  for (let n = 0; n < 500; n += 1) round();
  await settle();
  assert.equal(programs.status().counters.welcomes, host.WELCOMES_AT_ONCE);
  for (let n = 0; n < 200; n += 1) {
    await pass(50);
    round();
  }
  assert.equal(programs.status().counters.welcomes, host.WELCOMES_AT_ONCE + 5);
  assert.equal(programs.status().numbersLeft, left - host.WELCOMES_AT_ONCE - 5);

  // A thousand keys, each let in once: what may come at once, and then four a second.
  await pass(20_000);
  const before = programs.status().counters.welcomes;
  for (let index = 1_000; index < 2_000; index += 1) {
    const one = visitor(index);
    one.arrive().link();
    one.join(manifest());
    if (index % 20 === 0) await settle();
    one.unlink().leave();
  }
  assert.equal(programs.status().counters.welcomes - before, host.FIRST_WELCOMES_AT_ONCE);
  // Somebody who came while it was spent and stays is let in before the strangers who keep coming.
  const bob = await joined(2);
  assert.equal(bob.welcomes.length, 0);
  for (let index = 2_000; index < 2_010; index += 1) await joined(index);
  await pass(50);
  for (let index = 2_010; index < 2_020; index += 1) await joined(index);
  assert.equal(bob.welcomes.length, 0);
  await pass(200);
  await settle();
  assert.equal(bob.welcomes.length, 1);
  assert.equal(programs.status().counters.welcomes - before, host.FIRST_WELCOMES_AT_ONCE + 1);
});

test('once the last number is given nobody new is welcomed, the author is told once, and who has a number keeps it', async (t) => {
  const { made, joined, hosting, heard, programs, settle, pass, now } = await byHand(t, { lastNumber: 2 });
  const ann = await joined(1);
  assert.equal(programs.status().numbersLeft, 1);
  const bob = await joined(2);
  const cat = await joined(3);
  await joined(4);
  for (let n = 0; n < 20; n += 1) await pass(50);
  assert.deepEqual([ann.you, bob.you, cat.frames.length, programs.status().numbersLeft], [1, 2, 0, 0]);
  assert.equal(heard('log').length, 1);
  assert.match(heard('log')[0][2], /every one of the 2 numbers .* until this host is started anew/);
  // Another run of the half welcomes the two again, by the numbers they have.
  const reload = hosting.reload();
  await pass(50);
  await reload;
  made.at(-1).on.built();
  await settle();
  assert.deepEqual([ann.welcomes.at(-1).epoch, ann.you, bob.you, cat.frames.length], [2, 1, 2, 0]);
  assert.ok(now() > T);
});

test('however many come and go, another visitor is sent the roster at its pace, and it is true in the end', async (t) => {
  const { made, joined, manifest, settle, pass } = await byHand(t);
  const ann = await joined(1);
  const crowd = [];
  for (let index = 2; index < 32; index += 1) crowd.push(await joined(index));
  await pass(host.ROSTER_EVERY_MS);
  await settle();
  assert.equal(ann.roster.size, 31);
  const frames = () => ann.frames.filter((frame) => frame.kind === 'roster').length;
  let before = frames();
  // Ten seconds in which thirty others begin new sessions as fast as they are let, one after another, and the state changes at its pace.
  for (let n = 0; n < 200; n += 1) {
    crowd[n % crowd.length].join(manifest());
    if (n % 3 === 0) made[0].on.share({ set: `{"count":${n}}`, del: [] });
    await pass(50);
  }
  await settle();
  const sent = frames() - before;
  assert.ok(sent >= 20 && sent <= 10_000 / host.ROSTER_EVERY_MS + 1, `${sent} changes of the roster in ten seconds`);
  assert.deepEqual([ann.welcomes.length, ann.stateNow], [1, { count: 198 }]);
  // Half of them go for good, all in one breath: one frame says so.
  await pass(host.ROSTER_EVERY_MS);
  await settle();
  before = frames();
  for (const one of crowd.slice(0, 15)) one.unlink().leave();
  await pass(host.ROSTER_EVERY_MS);
  await settle();
  assert.ok(frames() - before <= 2);
  assert.deepEqual([...ann.roster.keys()].sort((a, b) => a - b), [1, ...crowd.slice(15).map((one) => one.you)]);
});

test('who left and was not told of yet is named when the run ends, and when a visitor that fell behind is sent the whole', async (t) => {
  const { made, joined, network, settle, pass } = await byHand(t);
  const ann = await joined(1);
  const bob = await joined(2);
  const cat = await joined(3);
  // Twice: in the first she is told of cat, and after the second her next change goes at once.
  for (let n = 0; n < 2; n += 1) await pass(host.ROSTER_EVERY_MS);
  await settle();
  assert.deepEqual([...ann.roster.keys()], [1, 2, 3]);
  // Cat's leaving is told at once, bob's waits for its turn; then a patch does not fit, and later the whole is sent.
  cat.unlink().leave();
  bob.unlink().leave();
  network.full.add(ann.key);
  made[0].on.share({ set: '{"count":1}', del: [] });
  await settle();
  assert.deepEqual([...ann.roster.keys()], [1, 2]);
  network.full.delete(ann.key);
  await pass(host.RESEND_MS);
  await settle();
  assert.deepEqual([ann.welcomes.length, [...ann.roster.keys()]], [2, [1]]);
  // The same when the run ends while a leaving waits.
  const dan = await joined(4);
  const eve = await joined(5);
  for (let n = 0; n < 2; n += 1) await pass(host.ROSTER_EVERY_MS);
  await settle();
  assert.deepEqual([...ann.roster.keys()], [1, 4, 5]);
  dan.unlink().leave();
  eve.unlink().leave();
  made[0].on.ended('exit', 'it went');
  await settle();
  assert.deepEqual([ann.offline, [...ann.roster.keys()]], [true, []]);
});

test('what the half says goes to who is welcomed and nobody else, and a stranger\'s patch that does not hold changes nothing', async (t) => {
  const { made, joined, visitor, network, heard, settle, manifest } = await byHand(t, { built: false });
  const [half] = made;
  // Before it has built: the state is kept, and a send has nobody to go to.
  half.on.share({ set: '{"open":false}', del: [] });
  half.on.sends([{ name: 'early', json: '1', to: 0 }]);
  const ann = await joined(1);
  assert.deepEqual([ann.frames, network.sent], [[], []]);
  half.on.built();
  await settle();
  assert.deepEqual(ann.welcomes, [{ kind: 'welcome', session: 1, epoch: 1, you: 1, state: '{"open":false}' }]);
  const bob = await joined(2);
  const cat = visitor(3).arrive().link(); // admitted, linked, and never joined
  half.on.sends([{ name: 'all', json: '{"a":1}', to: 0 }, { name: 'one', json: '', to: 2 }, { name: 'nobody', json: '', to: 3 }, { name: 'nobody', json: '', to: 99 }]);
  half.on.share({ set: '{"open":true}', del: [] });
  await settle();
  assert.deepEqual(ann.events, [['all', { a: 1 }]]);
  assert.deepEqual(bob.events, [['all', { a: 1 }], ['one', undefined]]);
  assert.deepEqual(cat.frames, []);
  // The patch counts from the first of the epoch, though nobody heard that one.
  assert.deepEqual(bob.frames.at(-1), { kind: 'state', epoch: 1, rev: 2, patch: '{"set":{"open":true},"del":[]}' });
  // What a child that is no runtime any more might say: refused, said to the author once, and no visitor hears of it.
  const sent = network.sent.length;
  half.on.share({ set: '{broken', del: [] });
  half.on.share({ set: '{broken', del: [] });
  half.on.share({ set: JSON.stringify({ big: 'x'.repeat(13_000) }), del: [] });
  half.on.sends([{ name: 'enter', json: '', to: 0 }, { name: 'ok', json: 'x'.repeat(5_000), to: 0 }]);
  await settle();
  assert.equal(network.sent.length, sent);
  assert.deepEqual(heard('log').map(([epoch, level, text]) => [epoch, level, text.slice(0, 60)]), [
    [1, 1, 'a change of the state was dropped: what was set is no JSON. '],
    [1, 1, 'a change of the state was dropped: with it the state would b'],
  ]);
  assert.deepEqual(bob.stateNow, { open: true });
  // A log line of the half is handed on as it is, marked with its epoch.
  half.on.log(2, 'it threw');
  assert.deepEqual(heard('log').at(-1), [1, 2, 'it threw']);
  cat.join(manifest());
  await settle();
  assert.deepEqual(cat.welcomes[0].state, '{"open":true}');
});

test('a visitor that as much waits for as may falls behind, and is sent the whole again when there is room', async (t) => {
  const { made, joined, network, pass, settle } = await byHand(t);
  const [half] = made;
  const ann = await joined(1);
  const bob = await joined(2);
  half.on.share({ set: '{"count":1}', del: [] });
  await settle();
  network.full.add(bob.key);
  half.on.share({ set: '{"count":2}', del: [] });
  half.on.share({ set: '{"count":3,"more":true}', del: [] });
  half.on.sends([{ name: 'lost', json: '', to: 0 }]);
  const cat = await joined(3);
  cat.unlink();
  await settle();
  assert.deepEqual([ann.stateNow, bob.stateNow], [{ count: 3, more: true }, { count: 1 }]);
  // While it is behind it is sent no patch: only the first that did not fit was tried, and events still are.
  assert.deepEqual(network.sent.filter(([peer, answer]) => peer === bob.key && answer === 'full').length, 2);
  await pass(1_000);
  await settle();
  // Still no room: tried once more, with the whole, and no more than once a second.
  assert.deepEqual(network.sent.filter(([peer, answer]) => peer === bob.key && answer === 'full').length, 3);
  network.full.delete(bob.key);
  half.on.share({ set: '{"count":4}', del: [] });
  await pass(500);
  await settle();
  assert.deepEqual(bob.stateNow, { count: 1 });
  await pass(500);
  await settle();
  // The whole: a welcome with the session and the epoch it has, and the roster, which says who left meanwhile.
  assert.deepEqual(bob.welcomes.at(-1), { kind: 'welcome', session: 1, epoch: 1, you: 2, state: '{"count":4,"more":true}' });
  assert.deepEqual([...bob.roster], [[1, ann.key], [2, bob.key]]);
  assert.deepEqual(bob.heard('lost'), []);
  half.on.share({ set: '{"count":5}', del: [] });
  await settle();
  assert.deepEqual(bob.stateNow, { count: 5, more: true });
});
