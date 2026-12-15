// The journal: the events of the plan, how each is written as a line and as JSON, and the last 2000.

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { JOURNAL_LENGTH, Journal, eventJson, eventLine } from '../src/journal.ts';

const HEX = (pair) => pair.repeat(32);

/** One event of every name, with its members given in an order that is not the order they are written in. */
const EVERY = [
  [{ control: '/run/user/1000/mv-host/0123456789abcdef.sock', maxVisitors: 16, box: [2, 2, 10, 10, 10], identity: HEX('22'), key: HEX('11'), folder: '/home/a/my block', event: 'started' },
    `{"t":1000,"event":"started","folder":"/home/a/my block","key":"${HEX('11')}","identity":"${HEX('22')}","box":[2,2,10,10,10],"maxVisitors":16,"control":"/run/user/1000/mv-host/0123456789abcdef.sock"}`,
    `1970-01-01T00:00:01.000Z started folder="/home/a/my block" key=${HEX('11')} identity=${HEX('22')} box=[2,2,10,10,10] maxVisitors=16 control=/run/user/1000/mv-host/0123456789abcdef.sock`],
  [{ node: HEX('ab'), event: 'node-ready' }, `{"t":1000,"event":"node-ready","node":"${HEX('ab')}"}`, `1970-01-01T00:00:01.000Z node-ready node=${HEX('ab')}`],
  [{ reason: 'bye: Replaced', node: HEX('ab'), event: 'node-lost' }, `{"t":1000,"event":"node-lost","node":"${HEX('ab')}","reason":"bye: Replaced"}`, `1970-01-01T00:00:01.000Z node-lost node=${HEX('ab')} reason="bye: Replaced"`],
  [{ event: 'block-live' }, '{"t":1000,"event":"block-live"}', '1970-01-01T00:00:01.000Z block-live'],
  [{ retryMs: 10000, reason: 'taken', event: 'block-refused' }, '{"t":1000,"event":"block-refused","reason":"taken","retryMs":10000}', '1970-01-01T00:00:01.000Z block-refused reason=taken retryMs=10000'],
  [{ event: 'block-refused', reason: 'out-of-bounds', retryMs: null }, '{"t":1000,"event":"block-refused","reason":"out-of-bounds","retryMs":null}', '1970-01-01T00:00:01.000Z block-refused reason=out-of-bounds retryMs=null'],
  [{ event: 'block-suspended' }, '{"t":1000,"event":"block-suspended"}', '1970-01-01T00:00:01.000Z block-suspended'],
  [{ outside: { drawn: true, vertices: 961, triangles: 712, ms: 13.5, reach: [0.5, 0, 0.5, 5.5, 2.5, 5.5] }, files: 6, manifest: HEX('33'), event: 'scene-loaded' },
    `{"t":1000,"event":"scene-loaded","manifest":"${HEX('33')}","files":6,"outside":{"drawn":true,"vertices":961,"triangles":712,"ms":13.5,"reach":[0.5,0,0.5,5.5,2.5,5.5]}}`,
    `1970-01-01T00:00:01.000Z scene-loaded manifest=${HEX('33')} files=6 outside={"drawn":true,"vertices":961,"triangles":712,"ms":13.5,"reach":[0.5,0,0.5,5.5,2.5,5.5]}`],
  [{ event: 'scene-loaded', manifest: HEX('34'), files: 1, outside: { drawn: false } },
    `{"t":1000,"event":"scene-loaded","manifest":"${HEX('34')}","files":1,"outside":{"drawn":false}}`,
    `1970-01-01T00:00:01.000Z scene-loaded manifest=${HEX('34')} files=1 outside={"drawn":false}`],
  [{ inForce: HEX('33'), lines: ['outside: FAILED while running (threw): parts/lamp.js:3:13: first\nsecond'], event: 'folder-failed' },
    `{"t":1000,"event":"folder-failed","lines":["outside: FAILED while running (threw): parts/lamp.js:3:13: first\\nsecond"],"inForce":"${HEX('33')}"}`,
    `1970-01-01T00:00:01.000Z folder-failed lines=["outside: FAILED while running (threw): parts/lamp.js:3:13: first\\nsecond"] inForce=${HEX('33')}`],
  [{ event: 'folder-failed', lines: [], inForce: null }, '{"t":1000,"event":"folder-failed","lines":[],"inForce":null}', '1970-01-01T00:00:01.000Z folder-failed lines=[] inForce=null'],
  [{ peer: HEX('cd'), event: 'visitor-joined' }, `{"t":1000,"event":"visitor-joined","peer":"${HEX('cd')}"}`, `1970-01-01T00:00:01.000Z visitor-joined peer=${HEX('cd')}`],
  [{ peer: HEX('cd'), event: 'visitor-left' }, `{"t":1000,"event":"visitor-left","peer":"${HEX('cd')}"}`, `1970-01-01T00:00:01.000Z visitor-left peer=${HEX('cd')}`],
  [{ signal: 'SIGTERM', reason: 'signal', event: 'stopping' }, '{"t":1000,"event":"stopping","reason":"signal","signal":"SIGTERM"}', '1970-01-01T00:00:01.000Z stopping reason=signal signal=SIGTERM'],
  [{ event: 'stopping', reason: 'retired' }, '{"t":1000,"event":"stopping","reason":"retired"}', '1970-01-01T00:00:01.000Z stopping reason=retired'],
  [{ error: 'a pose is 29 finite numbers', event: 'stopping', reason: 'crashed' }, '{"t":1000,"event":"stopping","reason":"crashed","error":"a pose is 29 finite numbers"}', '1970-01-01T00:00:01.000Z stopping reason=crashed error="a pose is 29 finite numbers"'],
];

test('the journal knows exactly the events of the plan', () => {
  const names = [...new Set(EVERY.map(([event]) => event.event))];
  assert.deepEqual(names, [
    'started', 'node-ready', 'node-lost', 'block-live', 'block-refused', 'block-suspended', 'scene-loaded',
    'folder-failed', 'visitor-joined', 'visitor-left', 'stopping',
  ]);
  assert.throws(() => new Journal().add({ event: 'retired' }), TypeError);
});

test('every event is written as one object of JSON and as one line, with its members in a fixed order', () => {
  const journal = new Journal();
  for (const [event, json, line] of EVERY) {
    const kept = journal.add(event, 1000);
    assert.equal(eventJson(kept), json);
    assert.equal(eventLine(kept), line);
    assert.ok(!eventJson(kept).includes('\n') && !eventLine(kept).includes('\n'), 'an event took more than a line');
    assert.deepEqual(Object.keys(kept).slice(0, 2), ['t', 'event']);
    assert.deepEqual(JSON.parse(json), { t: 1000, ...event });
  }
});

test('a line of text holds no control character, of those below U+0020 or of those from U+007F to U+009F', () => {
  // A file's name is what its folder's maker chose, and it is quoted in what is wrong with the folder.
  const name = 'a\u001b[2Jb\u009b2Jc\u0085d\u007fe\u00a0f';
  const kept = new Journal().add({ event: 'folder-failed', lines: [`${name}: is not found`], inForce: null }, 1000);
  const line = eventLine(kept);
  assert.ok(!/[\u0000-\u001f\u007f-\u009f]/.test(line), 'a control character was written as it is');
  assert.equal(line, '1970-01-01T00:00:01.000Z folder-failed lines=["a\\u001b[2Jb\\u009b2Jc\\u0085d\\u007fe\u00a0f: is not found"] inForce=null');
  // What is written reads back as what it was.
  assert.deepEqual(JSON.parse(/lines=(.*) inForce/.exec(line)[1]), kept.lines);
});

test('an event is stamped with the time it is added at, and keeps no member its name does not call for', () => {
  const journal = new Journal();
  const before = Date.now();
  const kept = journal.add({ event: 'block-live', rootSeed: 'x', lines: ['y'] });
  assert.ok(Number.isInteger(kept.t) && kept.t >= before && kept.t <= Date.now());
  assert.deepEqual(kept, { t: kept.t, event: 'block-live' });
});

test('a journal keeps its last 2000 events and counts all of them', () => {
  assert.equal(JOURNAL_LENGTH, 2000);
  const journal = new Journal();
  assert.deepEqual(journal.answer(), { events: [], next: 0 });
  for (let number = 0; number < 2500; number++) journal.add({ event: 'node-ready', node: String(number) }, number);
  assert.equal(journal.total, 2500);
  const all = journal.answer();
  assert.equal(all.next, 2500);
  assert.equal(all.events.length, 2000);
  assert.equal(all.events[0].node, '500');
  assert.equal(all.events[1999].node, '2499');
});

test('the events asked for are those from a number on, and of them the last few', () => {
  const journal = new Journal();
  for (let number = 0; number < 2500; number++) journal.add({ event: 'node-ready', node: String(number) }, number);
  const nodes = (query) => journal.answer(query).events.map((event) => Number(event.node));
  assert.deepEqual(nodes({ n: 3 }), [2497, 2498, 2499]);
  assert.deepEqual(nodes({ n: 0 }), []);
  assert.equal(nodes({ n: 5000 }).length, 2000);
  assert.deepEqual(nodes({ after: 2498 }), [2498, 2499]);
  assert.deepEqual(nodes({ after: 2500 }), []);
  assert.deepEqual(nodes({ after: 9999 }), []);
  // What is asked for from before the oldest that is kept begins at the oldest.
  assert.equal(nodes({ after: 0 })[0], 500);
  assert.deepEqual(nodes({ after: 2490, n: 2 }), [2498, 2499]);
  assert.deepEqual(nodes({ after: 2499, n: 2 }), [2499]);

  // Asking again from `next` gives exactly what happened in between.
  const { next } = journal.answer({ n: 0 });
  journal.add({ event: 'block-live' }, 1);
  journal.add({ event: 'block-suspended' }, 2);
  assert.deepEqual(journal.answer({ after: next }), {
    events: [{ t: 1, event: 'block-live' }, { t: 2, event: 'block-suspended' }],
    next: next + 2,
  });
});

test('whoever listens is told of every event from then on, until it stops listening', () => {
  const journal = new Journal();
  journal.add({ event: 'block-live' }, 1);
  const heard = [];
  const off = journal.listen((event) => heard.push(event));
  const also = [];
  journal.listen((event) => also.push(event.event));
  const kept = journal.add({ event: 'block-suspended' }, 2);
  assert.deepEqual(heard, [{ t: 2, event: 'block-suspended' }]);
  assert.equal(heard[0], kept);
  off();
  journal.add({ event: 'block-live' }, 3);
  assert.equal(heard.length, 1);
  assert.deepEqual(also, ['block-suspended', 'block-live']);
});
