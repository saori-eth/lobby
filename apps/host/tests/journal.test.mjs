// The journal: the events of the plan, how each is written as a line and as JSON, the last 2000, and the
// lines of the program, which are kept beside them and push none of them out.

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { JOURNAL_LENGTH, Journal, PROGRAM_LINES_KEPT, PROGRAM_TEXT_LENGTH, VISITS_KEPT, cut, eventJson, eventLine } from '../src/journal.ts';

const HEX = (pair) => pair.repeat(32);

/** One event of every name, with its members given in an order that is not the order they are written in. */
const EVERY = [
  [{ control: '/run/user/1000/mv-host/0123456789abcdef.sock', maxVisitors: 16, box: [2, 2, 10, 10, 10], identity: HEX('22'), key: HEX('11'), folder: '/home/a/my block', event: 'started' },
    `{"t":1000,"event":"started","folder":"/home/a/my block","key":"${HEX('11')}","identity":"${HEX('22')}","box":[2,2,10,10,10],"maxVisitors":16,"control":"/run/user/1000/mv-host/0123456789abcdef.sock"}`,
    `1970-01-01T00:00:01.000Z started folder="/home/a/my block" key=${HEX('11')} identity=${HEX('22')} box=[2,2,10,10,10] maxVisitors=16 control=/run/user/1000/mv-host/0123456789abcdef.sock`],
  [{ node: HEX('ab'), event: 'node-ready' }, `{"t":1000,"event":"node-ready","node":"${HEX('ab')}"}`, `1970-01-01T00:00:01.000Z node-ready node=${HEX('ab')}`],
  [{ reason: 'bye: Replaced', node: HEX('ab'), event: 'node-lost' }, `{"t":1000,"event":"node-lost","node":"${HEX('ab')}","reason":"bye: Replaced"}`, `1970-01-01T00:00:01.000Z node-lost node=${HEX('ab')} reason="bye: Replaced"`],
  [{ event: 'block-live' }, '{"t":1000,"event":"block-live"}', '1970-01-01T00:00:01.000Z block-live'],
  [{ text: 'It stands there.', look: '?at=6,-5,0', metres: 13, faces: '+z', how: 'new', box: [2, -16, 8, 8, 5], event: 'block-placed' },
    '{"t":1000,"event":"block-placed","box":[2,-16,8,8,5],"how":"new","faces":"+z","metres":13,"look":"?at=6,-5,0","text":"It stands there."}',
    '1970-01-01T00:00:01.000Z block-placed box=[2,-16,8,8,5] how=new faces=+z metres=13 look="?at=6,-5,0" text="It stands there."'],
  [{ text: 'It moved.', look: '?at=6,-5,0', metres: 13, faces: '+z', why: 'taken', from: [2, 8, 8, 8, 5], how: 'moved', box: [2, -16, 8, 8, 5], event: 'block-placed' },
    '{"t":1000,"event":"block-placed","box":[2,-16,8,8,5],"how":"moved","from":[2,8,8,8,5],"why":"taken","faces":"+z","metres":13,"look":"?at=6,-5,0","text":"It moved."}',
    '1970-01-01T00:00:01.000Z block-placed box=[2,-16,8,8,5] how=moved from=[2,8,8,8,5] why=taken faces=+z metres=13 look="?at=6,-5,0" text="It moved."'],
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
  [{ ms: 41, manifest: HEX('33'), epoch: 1, event: 'program-started' }, `{"t":1000,"event":"program-started","epoch":1,"manifest":"${HEX('33')}","ms":41}`, `1970-01-01T00:00:01.000Z program-started epoch=1 manifest=${HEX('33')} ms=41`],
  [{ retryMs: 5000, message: 'a tick was not answered within 2000 ms', why: 'time', epoch: 2, event: 'program-ended' },
    '{"t":1000,"event":"program-ended","epoch":2,"why":"time","message":"a tick was not answered within 2000 ms","retryMs":5000}',
    '1970-01-01T00:00:01.000Z program-ended epoch=2 why=time message="a tick was not answered within 2000 ms" retryMs=5000'],
  [{ event: 'program-ended', epoch: 3, why: 'reloaded', message: 'a reload was asked for', retryMs: null },
    '{"t":1000,"event":"program-ended","epoch":3,"why":"reloaded","message":"a reload was asked for","retryMs":null}',
    '1970-01-01T00:00:01.000Z program-ended epoch=3 why=reloaded message="a reload was asked for" retryMs=null'],
  [{ text: 'the door is open', level: 'log', epoch: 3, event: 'program-log' }, '{"t":1000,"event":"program-log","epoch":3,"level":"log","text":"the door is open"}', '1970-01-01T00:00:01.000Z program-log epoch=3 level=log text="the door is open"'],
  [{ dropped: 12, text: 'main.js:4:9: no lamp', level: 'error', epoch: 3, event: 'program-log' }, '{"t":1000,"event":"program-log","epoch":3,"level":"error","text":"main.js:4:9: no lamp","dropped":12}', '1970-01-01T00:00:01.000Z program-log epoch=3 level=error text="main.js:4:9: no lamp" dropped=12'],
  [{ signal: 'SIGTERM', reason: 'signal', event: 'stopping' }, '{"t":1000,"event":"stopping","reason":"signal","signal":"SIGTERM"}', '1970-01-01T00:00:01.000Z stopping reason=signal signal=SIGTERM'],
  [{ event: 'stopping', reason: 'retired' }, '{"t":1000,"event":"stopping","reason":"retired"}', '1970-01-01T00:00:01.000Z stopping reason=retired'],
  [{ error: 'a pose is 29 finite numbers', event: 'stopping', reason: 'crashed' }, '{"t":1000,"event":"stopping","reason":"crashed","error":"a pose is 29 finite numbers"}', '1970-01-01T00:00:01.000Z stopping reason=crashed error="a pose is 29 finite numbers"'],
];

test('the journal knows exactly the events of the plan', () => {
  const names = [...new Set(EVERY.map(([event]) => event.event))];
  assert.deepEqual(names, [
    'started', 'node-ready', 'node-lost', 'block-live', 'block-placed', 'block-refused', 'block-suspended', 'scene-loaded',
    'folder-failed', 'visitor-joined', 'visitor-left', 'program-started', 'program-ended', 'program-log', 'stopping',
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

test('what the program says is kept beside the events of the host: its last 500 lines, which push out none of the host\'s', () => {
  assert.equal(PROGRAM_LINES_KEPT, 500);
  const journal = new Journal();
  const said = (number) => ({ event: 'program-log', epoch: 1, level: 'log', text: String(number) });
  journal.add({ event: 'block-live' }, 0);
  for (let number = 1; number <= 3000; number++) journal.add(said(number), number);
  journal.add({ event: 'block-suspended' }, 3001);
  journal.add(said(3002), 3002);
  // Three thousand lines later the host's first event is still there, before the lines that are kept, in the order it all happened.
  const all = journal.answer();
  assert.equal(all.next, 3003);
  assert.equal(all.events.length, 2 + 500);
  assert.deepEqual(all.events.map((event) => event.t).slice(0, 3), [0, 2502, 2503]);
  assert.deepEqual(all.events.slice(-3).map((event) => [event.t, event.event]), [[3000, 'program-log'], [3001, 'block-suspended'], [3002, 'program-log']]);
  // The numbers are those of all events together, so asking from one on gives what came after it, of both kinds.
  assert.deepEqual(journal.answer({ after: 3000 }).events.map((event) => event.t), [3000, 3001, 3002]);
  assert.deepEqual(journal.answer({ after: 3002 }).events.map((event) => event.t), [3002]);
  assert.deepEqual(journal.answer({ n: 2 }).events.map((event) => event.t), [3001, 3002]);
  assert.deepEqual(journal.answer({ after: 1, n: 0 }), { events: [], next: 3003 });
  // And the host's own events are held to their own length, whatever the program says meanwhile.
  for (let number = 0; number < 2500; number++) journal.add({ event: 'node-ready', node: String(number) }, 4000 + number);
  const later = journal.answer().events;
  assert.equal(later.filter((event) => event.event !== 'program-log').length, 2000);
  assert.equal(later.filter((event) => event.event === 'program-log').length, 500);
});

test('visitors that come and go without end push out only older comings and goings', () => {
  assert.equal(VISITS_KEPT, 500);
  const journal = new Journal();
  journal.add({ event: 'block-live' }, 0);
  journal.add({ event: 'program-log', epoch: 1, level: 'log', text: 'ready' }, 1);
  for (let number = 0; number < 5000; number++) journal.add({ event: number % 2 === 0 ? 'visitor-joined' : 'visitor-left', peer: String(number) }, 2 + number);
  journal.add({ event: 'node-lost', node: 'one', reason: '' }, 5002);
  const { events, next } = journal.answer();
  assert.equal(next, 5003);
  assert.equal(events.length, 3 + 500);
  assert.deepEqual(events.slice(0, 3).map((event) => [event.t, event.event]), [[0, 'block-live'], [1, 'program-log'], [4502, 'visitor-joined']]);
  assert.deepEqual(events.slice(-2).map((event) => [event.t, event.event]), [[5001, 'visitor-left'], [5002, 'node-lost']]);
});

test('a stranger\'s text is cut to its length, and a character of two halves is not cut in the middle', () => {
  assert.equal(PROGRAM_TEXT_LENGTH, 500);
  assert.equal(cut('short'), 'short');
  assert.equal(cut('x'.repeat(500)), 'x'.repeat(500));
  assert.equal(cut('x'.repeat(501)), `${'x'.repeat(500)}…`);
  assert.equal(cut(`${'x'.repeat(499)}\u{1f600}!`), `${'x'.repeat(499)}…`);
  assert.equal(cut(`${'x'.repeat(498)}\u{1f600}!`), `${'x'.repeat(498)}\u{1f600}…`);
  // A line of a program is one line of the journal whatever it holds, and tells a terminal nothing.
  const kept = new Journal().add({ event: 'program-log', epoch: 1, level: 'warn', text: 'one\ntwo\u001b[2J\u009b31m' }, 1000);
  assert.equal(eventLine(kept), '1970-01-01T00:00:01.000Z program-log epoch=1 level=warn text="one\\ntwo\\u001b[2J\\u009b31m"');
  assert.equal(eventJson(kept), '{"t":1000,"event":"program-log","epoch":1,"level":"warn","text":"one\\ntwo\\u001b[2J\u009b31m"}');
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
