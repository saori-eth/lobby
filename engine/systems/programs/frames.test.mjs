// What the frames of a block's program promise. Run it with
// `node --test engine/systems/programs/frames.test.mjs`: Node takes the types off `frames.ts` as it
// loads it, so this tests the very file the page and a host run.
//
// Four things are pinned here. The layout, by bytes written out by hand for one frame of each kind.
// That every frame comes back from its own bytes, at the edges of every length. That each thing
// `decode` must refuse gives `null` and each thing `encode` must refuse throws a `RangeError`. And,
// by 200,000 random and broken byte strings from a seeded generator, that `decode` never throws
// and that whatever it accepts is written back as the same bytes.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  decode,
  encode,
  EVENT_NAME,
  FRAME_NAMES,
  HASH_BYTES,
  isEventName,
  isSendableName,
  KEY_BYTES,
  LIFECYCLE_NAMES,
  MAX_COUNTER,
  MAX_NAME_BYTES,
  MAX_NUMBER,
  MAX_PATCH_BYTES,
  MAX_PAYLOAD_BYTES,
  MAX_SEND_BYTES,
  MAX_STATE_BYTES,
  SENDER,
} from './frames.ts';

/** Bytes from hex written by hand. Spaces are for the reader. */
function hex(text) {
  const digits = text.replace(/\s+/g, '');
  assert.ok(/^([0-9a-f]{2})*$/.test(digits), `not hex: ${text}`);
  return Uint8Array.from(digits.match(/../g) ?? [], (pair) => parseInt(pair, 16));
}

/** `length` bytes that count up from `first`. */
function run(first, length) {
  return Uint8Array.from({ length }, (_, i) => (first + i) & 0xff);
}

/** The UTF-8 bytes of a string. */
const utf8 = (text) => new TextEncoder().encode(text);

/** Several byte strings as one. */
function join(...parts) {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

/** `value` as the four bytes of a `u32`, written without the module under test. */
function le32(value) {
  return Uint8Array.of(value % 256, Math.floor(value / 2 ** 8) % 256, Math.floor(value / 2 ** 16) % 256, Math.floor(value / 2 ** 24));
}

/** The frame goes to bytes and the bytes go back to the same frame, and to the same bytes again. */
function roundTrip(frame) {
  const bytes = encode(frame);
  assert.ok(bytes instanceof Uint8Array);
  assert.ok(bytes.length <= MAX_PAYLOAD_BYTES);
  const back = decode(bytes);
  assert.deepEqual(back, frame);
  assert.deepEqual(encode(back), bytes);
  return bytes;
}

/** `encode` refuses the frame with a `RangeError` that says something. */
function refuses(frame, pattern) {
  assert.throws(
    () => encode(frame),
    (error) => {
      assert.ok(error instanceof RangeError, `not a RangeError: ${error}`);
      assert.match(error.message, pattern ?? /\S/);
      return true;
    },
  );
}

const SEED = run(0, 32);
const KEY = run(0xa0, 32);

// One good frame of each kind, as short as its kind can be: every byte of each is needed.
const LEAST = {
  join: () => join(hex('00 01000000'), SEED),
  welcome: () => hex('01 01000000 01000000 01000000 31'),
  send: () => hex('02 00 01000000 01 61'),
  state: () => hex('03 01000000 01000000 31'),
  roster: () => hex('04 01000000 0000'),
  part: () => hex('05 01000000'),
};

// ---------------------------------------------------------------------------------------------
// The layout, pinned by hand
// ---------------------------------------------------------------------------------------------

const FIXTURES = [
  {
    name: 'join',
    frame: { kind: 'join', session: 0x01020304, program: run(0, 32) },
    bytes: hex(`00  04030201
                000102030405060708090a0b0c0d0e0f 101112131415161718191a1b1c1d1e1f`),
  },
  {
    name: 'welcome',
    frame: { kind: 'welcome', session: 7, epoch: 0x0102, you: 3, state: '{"a":1}' },
    //            session   epoch     you       { " a " : 1 }
    bytes: hex('01  07000000  02010000  03000000  7b 22 61 22 3a 31 7d'),
  },
  {
    name: 'send, from a visitor to the host half',
    frame: { kind: 'send', to: 'host', epoch: 2, name: 'toggle', data: '[1]' },
    //            to  epoch     n   t o g g l e          [ 1 ]
    bytes: hex('02  00  02000000  06  74 6f 67 67 6c 65  5b 31 5d'),
  },
  {
    name: 'send, from the host half to a visitor, with no data',
    frame: { kind: 'send', to: 'visitor', epoch: 0x01000000, name: 'a.b:c-d_9', data: '' },
    //            to  epoch     n   a . b : c - d _ 9
    bytes: hex('02  01  00000001  09  61 2e 62 3a 63 2d 64 5f 39'),
  },
  {
    name: 'state',
    frame: { kind: 'state', epoch: 0xffffffff, rev: 0x00010000, patch: '{"set":{"n":1},"del":["é"]}' },
    bytes: hex(`03  ffffffff  00000100
                7b 22 73 65 74 22 3a 7b 22 6e 22 3a 31 7d 2c
                22 64 65 6c 22 3a 5b 22 c3 a9 22 5d 7d`),
  },
  {
    name: 'roster',
    frame: {
      kind: 'roster',
      epoch: 5,
      gone: [1, 0xabcdef],
      here: [
        { number: 2, key: new Uint8Array(32).fill(0x11) },
        { number: 0xffffff, key: run(0xa0, 32) },
      ],
    },
    bytes: hex(`04  05000000  0200
                01000000  efcdab00
                02000000  11111111111111111111111111111111 11111111111111111111111111111111
                ffffff00  a0a1a2a3a4a5a6a7a8a9aaabacadaeaf b0b1b2b3b4b5b6b7b8b9babbbcbdbebf`),
  },
  {
    name: 'part',
    frame: { kind: 'part', session: 0x80000001 },
    bytes: hex('05  01000080'),
  },
];

for (const { name, frame, bytes } of FIXTURES) {
  test(`the bytes of a ${name} are these, exactly, and they read back as it`, () => {
    assert.deepEqual(encode(frame), bytes);
    assert.deepEqual(decode(bytes), frame);
  });
}

test('the id of a kind is its place in the list of names, and the list is the six of the plan', () => {
  assert.deepEqual([...FRAME_NAMES], ['join', 'welcome', 'send', 'state', 'roster', 'part']);
  for (const { frame, bytes } of FIXTURES) assert.equal(bytes[0], FRAME_NAMES.indexOf(frame.kind));
  for (const [kind, bytes] of Object.entries(LEAST)) assert.equal(decode(bytes()).kind, kind);
  assert.deepEqual(SENDER, {
    join: 'visitor', welcome: 'host', send: 'either', state: 'host', roster: 'host', part: 'visitor',
  });
});

test('the limits are the ones the plan gives', () => {
  assert.equal(MAX_PAYLOAD_BYTES, 16 * 1024);
  assert.equal(MAX_STATE_BYTES, 12 * 1024);
  assert.equal(MAX_PATCH_BYTES, 16 * 1024 - 9);
  assert.equal(MAX_SEND_BYTES, 4096);
  assert.equal(MAX_NAME_BYTES, 32);
  assert.equal(MAX_NUMBER, 16777215);
  assert.equal(MAX_COUNTER, 4294967295);
  assert.equal(HASH_BYTES, 32);
  assert.equal(KEY_BYTES, 32);
});

// ---------------------------------------------------------------------------------------------
// Round trips, at the edges
// ---------------------------------------------------------------------------------------------

test('a join comes back, with the least and the greatest session and any 32 bytes of hash', () => {
  assert.equal(roundTrip({ kind: 'join', session: 1, program: new Uint8Array(32) }).length, 37);
  roundTrip({ kind: 'join', session: MAX_COUNTER, program: new Uint8Array(32).fill(0xff) });
  roundTrip({ kind: 'join', session: 0x80000000, program: run(200, 32) });
});

test('a welcome comes back, with the least state and with a state of the full size', () => {
  assert.equal(roundTrip({ kind: 'welcome', session: 1, epoch: 1, you: 1, state: '{}' }).length, 15);
  roundTrip({ kind: 'welcome', session: MAX_COUNTER, epoch: MAX_COUNTER, you: MAX_NUMBER, state: '{"a":[1,2,{"b":null}]}' });
  const ascii = `{"a":"${'x'.repeat(MAX_STATE_BYTES - 8)}"}`;
  assert.equal(ascii.length, MAX_STATE_BYTES);
  assert.equal(roundTrip({ kind: 'welcome', session: 9, epoch: 9, you: 9, state: ascii }).length, 13 + MAX_STATE_BYTES);
  // The size is counted in bytes: 4095 characters of three bytes each, a letter and two quotes.
  const wide = `"${'€'.repeat(4095)}a"`;
  assert.equal(utf8(wide).length, MAX_STATE_BYTES);
  assert.equal(roundTrip({ kind: 'welcome', session: 9, epoch: 9, you: 9, state: wide }).length, 13 + MAX_STATE_BYTES);
});

test('a send comes back either way, with no data, with data of the full size, and with every shape of name', () => {
  assert.equal(roundTrip({ kind: 'send', to: 'host', epoch: 1, name: 'a', data: '' }).length, 8);
  assert.equal(roundTrip({ kind: 'send', to: 'visitor', epoch: 1, name: 'a', data: '' })[1], 1);
  const longest = `Z${'9'.repeat(31)}`;
  const full = `"${'d'.repeat(MAX_SEND_BYTES - 2)}"`;
  assert.equal(roundTrip({ kind: 'send', to: 'visitor', epoch: MAX_COUNTER, name: longest, data: full }).length, 7 + 32 + MAX_SEND_BYTES);
  // Four bytes a character, which is two units of a string each.
  const astral = '😀'.repeat(MAX_SEND_BYTES / 4);
  assert.equal(roundTrip({ kind: 'send', to: 'host', epoch: 3, name: 'x', data: astral }).length, 7 + 1 + MAX_SEND_BYTES);
  for (const name of ['toggle', 'a_.:-9Z', 'A', 'entered', 'State', 'enter.now', 'leave-1', 'x:state']) {
    roundTrip({ kind: 'send', to: 'host', epoch: 2, name, data: 'null' });
  }
});

test('a state comes back, with the least patch and with one that fills the frame to its last byte', () => {
  assert.equal(roundTrip({ kind: 'state', epoch: 1, rev: 1, patch: '{}' }).length, 11);
  roundTrip({ kind: 'state', epoch: MAX_COUNTER, rev: MAX_COUNTER, patch: '{"set":{"open":true},"del":["by"]}' });
  const patch = `{"set":{"k":"${'p'.repeat(MAX_PATCH_BYTES - 16)}"}}`;
  assert.equal(patch.length, MAX_PATCH_BYTES);
  assert.equal(roundTrip({ kind: 'state', epoch: 4, rev: 5, patch }).length, MAX_PAYLOAD_BYTES);
});

test('a roster comes back with nobody, with only one list, and with as many as a frame holds', () => {
  assert.equal(roundTrip({ kind: 'roster', epoch: 1, gone: [], here: [] }).length, 7);
  assert.equal(roundTrip({ kind: 'roster', epoch: 1, gone: [MAX_NUMBER], here: [] }).length, 11);
  assert.equal(roundTrip({ kind: 'roster', epoch: 1, gone: [], here: [{ number: 1, key: new Uint8Array(32) }] }).length, 43);
  // The same number in both lists is carried as written: the receiver, not the codec, gives it meaning.
  roundTrip({ kind: 'roster', epoch: 1, gone: [4, 4], here: [{ number: 4, key: KEY }, { number: 4, key: SEED }] });

  const everyone = Array.from({ length: 454 }, (_, i) => ({ number: i + 1, key: run(i, 32) }));
  const left = Array.from({ length: 8 }, (_, i) => MAX_NUMBER - i);
  // 7 + 4 * 8 + 36 * 454: one byte under the limit, and no roster is nearer to it.
  assert.equal(roundTrip({ kind: 'roster', epoch: 2, gone: left, here: everyone }).length, 16383);
  // More than 255 gone, so that both bytes of the count are used.
  const many = Array.from({ length: 4094 }, (_, i) => i + 1);
  const bytes = roundTrip({ kind: 'roster', epoch: 2, gone: many, here: [] });
  assert.equal(bytes.length, 16383);
  assert.deepEqual([...bytes.subarray(5, 7)], [0xfe, 0x0f]);
});

test('a part comes back, with the least and the greatest session', () => {
  assert.equal(roundTrip({ kind: 'part', session: 1 }).length, 5);
  roundTrip({ kind: 'part', session: MAX_COUNTER });
});

// ---------------------------------------------------------------------------------------------
// What decode refuses
// ---------------------------------------------------------------------------------------------

test('an empty payload is no frame', () => {
  assert.equal(decode(new Uint8Array(0)), null);
});

test('a frame that is too short is refused: every frame cut anywhere before its end', () => {
  for (const [kind, least] of Object.entries(LEAST)) {
    const bytes = least();
    assert.equal(decode(bytes)?.kind, kind, `${kind} itself is good`);
    for (let length = 0; length < bytes.length; length++) {
      assert.equal(decode(bytes.subarray(0, length)), null, `${kind} cut to ${length} bytes`);
    }
  }
  // Longer ones too, wherever the cut leaves less than the fixed part.
  for (const { name, bytes } of FIXTURES) {
    for (let length = 0; length < 5; length++) {
      assert.equal(decode(bytes.subarray(0, length)), null, `${name} cut to ${length} bytes`);
    }
  }
});

test('a join or a part with a byte too many is refused', () => {
  assert.equal(decode(join(LEAST.join(), hex('00'))), null);
  assert.equal(decode(join(LEAST.part(), hex('00'))), null);
  assert.equal(decode(join(LEAST.part(), LEAST.part())), null);
});

test('an id nobody knows is ignored, whatever follows it', () => {
  const tails = [hex(''), hex('01000000'), run(1, 36), run(1, 200)];
  for (let id = FRAME_NAMES.length; id < 256; id++) {
    for (const tail of tails) assert.equal(decode(join(Uint8Array.of(id), tail)), null, `id ${id}`);
  }
});

test('a send to anything but the host half or the visitor copy is refused', () => {
  const good = hex('02 00 02000000 06 746f67676c65 5b315d');
  assert.equal(decode(good).to, 'host');
  for (const to of [2, 3, 0x7f, 0x80, 0xff]) {
    const bytes = good.slice();
    bytes[1] = to;
    assert.equal(decode(bytes), null, `to ${to}`);
  }
});

/** A send frame with any bytes for a name, and `n` as given or as long as the name. */
function sendNamed(name, n = name.length, data = hex('')) {
  return join(hex('02 00 01000000'), Uint8Array.of(n), name, data);
}

test('a send whose name is not the name of an event is refused', () => {
  assert.deepEqual(decode(sendNamed(utf8('ok'))), { kind: 'send', to: 'host', epoch: 1, name: 'ok', data: '' });
  assert.equal(decode(sendNamed(utf8(''), 0)), null, 'no name');
  assert.equal(decode(sendNamed(utf8(''), 0, utf8('{}'))), null, 'no name, with data');
  assert.equal(decode(sendNamed(utf8('a'.repeat(33)))), null, 'a name of 33');
  assert.equal(decode(sendNamed(utf8('a'.repeat(32)))).name.length, 32, 'a name of 32 is the longest');
  assert.equal(decode(sendNamed(utf8('a'.repeat(255)))), null, 'a name of 255');
  for (const bad of ['1a', '_a', '.a', '-a', ':a', 'a b', 'a\n', '\na', 'a\0', 'a/b', 'a$', 'a"', ' a', 'a ']) {
    assert.equal(decode(sendNamed(utf8(bad))), null, JSON.stringify(bad));
  }
  assert.equal(decode(sendNamed(utf8('é'))), null, 'a letter that is not ASCII');
  assert.equal(decode(sendNamed(hex('61 80'))), null, 'a byte over 127');
  assert.equal(decode(sendNamed(hex('61 ff 62'))), null, 'a byte over 127');
});

test('a send whose name is a lifecycle name is refused', () => {
  assert.deepEqual([...LIFECYCLE_NAMES], ['enter', 'leave', 'state']);
  for (const name of LIFECYCLE_NAMES) {
    assert.equal(decode(sendNamed(utf8(name))), null, name);
    assert.equal(decode(sendNamed(utf8(name), name.length, utf8('1'))), null, `${name} with data`);
  }
  // Only the exact names: these are a program's own.
  for (const name of ['Enter', 'enters', 'leave2', 'state.x']) assert.equal(decode(sendNamed(utf8(name))).name, name);
});

test('a count that does not match the bytes that follow is refused', () => {
  // A name said to be longer than what is left of the frame.
  assert.equal(decode(sendNamed(utf8('abc'), 4)), null);
  assert.equal(decode(sendNamed(utf8('abc'), 32)), null);
  assert.equal(decode(sendNamed(utf8(''), 1)), null);
  // A name said to be shorter: the rest is data, and "c" is carried as such (it is not this
  // module's to say that it is no JSON).
  assert.deepEqual(decode(sendNamed(utf8('abc'), 2)), { kind: 'send', to: 'host', epoch: 1, name: 'ab', data: 'c' });

  // A roster that says more left than there are numbers for.
  assert.equal(decode(hex('04 01000000 0100')), null);
  assert.equal(decode(hex('04 01000000 0300 01000000 02000000')), null);
  assert.equal(decode(hex('04 01000000 0200 01000000 020000')), null);
  assert.equal(decode(hex('04 01000000 ffff 01000000')), null);
  assert.equal(decode(join(hex('04 01000000 ffff'), new Uint8Array(16377).fill(1))), null);
  // A roster that says fewer left than were written: the rest is not whole entries.
  assert.equal(decode(hex('04 01000000 0100 01000000 02000000')), null);
});

test('a roster with a ragged tail is refused', () => {
  const head = hex('04 01000000 0100 07000000');
  const entry = join(hex('02000000'), KEY);
  assert.equal(decode(join(head, entry)).here.length, 1);
  assert.equal(decode(join(head, entry, entry)).here.length, 2);
  for (let extra = 1; extra < 36; extra++) {
    assert.equal(decode(join(head, run(1, extra))), null, `${extra} bytes of an entry`);
    assert.equal(decode(join(head, entry, run(1, extra))), null, `an entry and ${extra} bytes`);
    assert.equal(decode(join(head, entry.subarray(0, extra))), null, `an entry cut to ${extra} bytes`);
  }
});

test('a visitor number of 0, or of 2^24 or more, is refused wherever a number is expected', () => {
  const bad = [0, 2 ** 24, 2 ** 24 + 1, 0x80000000, 0xffffffff];
  const good = [1, 2, 2 ** 24 - 1];
  const welcome = (you) => join(hex('01 01000000 01000000'), le32(you), utf8('{}'));
  const gone = (number) => join(hex('04 01000000 0100'), le32(number));
  const goneSecond = (number) => join(hex('04 01000000 0200 01000000'), le32(number));
  const here = (number) => join(hex('04 01000000 0000'), le32(number), KEY);
  const hereSecond = (number) => join(hex('04 01000000 0000 01000000'), KEY, le32(number), KEY);
  for (const make of [welcome, gone, goneSecond, here, hereSecond]) {
    for (const number of bad) assert.equal(decode(make(number)), null, `${make.name} ${number}`);
    for (const number of good) assert.notEqual(decode(make(number)), null, `${make.name} ${number}`);
  }
  assert.equal(decode(welcome(MAX_NUMBER)).you, MAX_NUMBER);
  assert.deepEqual(decode(goneSecond(MAX_NUMBER)).gone, [1, MAX_NUMBER]);
  assert.equal(decode(hereSecond(MAX_NUMBER)).here[1].number, MAX_NUMBER);
});

test('a session, an epoch or a revision of 0 is refused', () => {
  const zeroed = (bytes, at) => {
    const out = bytes.slice();
    out.fill(0, at, at + 4);
    return out;
  };
  const cases = [
    ['join', 1, 'session'],
    ['welcome', 1, 'session'],
    ['welcome', 5, 'epoch'],
    ['send', 2, 'epoch'],
    ['state', 1, 'epoch'],
    ['state', 5, 'rev'],
    ['roster', 1, 'epoch'],
    ['part', 1, 'session'],
  ];
  for (const [kind, at, field] of cases) {
    assert.equal(decode(zeroed(LEAST[kind](), at)), null, `${kind} with ${field} 0`);
    // The greatest is fine, and comes back as a positive number.
    const most = LEAST[kind]();
    most.fill(0xff, at, at + 4);
    assert.equal(decode(most)[field], MAX_COUNTER, `${kind} with the greatest ${field}`);
  }
});

const HEADS = {
  welcome: hex('01 01000000 01000000 01000000'),
  'send to the host half': hex('02 00 01000000 01 61'),
  'send to a visitor': hex('02 01 01000000 01 61'),
  state: hex('03 01000000 01000000'),
};

test('a tail that is not valid UTF-8 is refused', () => {
  const bad = {
    'a continuation byte alone': hex('80'),
    'a byte that is never UTF-8': hex('ff'),
    'another': hex('c0'),
    'an overlong slash': hex('c0 af'),
    'an overlong NUL': hex('e0 80 80'),
    'half a surrogate pair, encoded': hex('ed a0 80'),
    'a surrogate pair, each half encoded': hex('ed a0 bd ed b8 80'),
    'a character past U+10FFFF': hex('f4 90 80 80'),
    'a five-byte form': hex('f8 88 80 80 80'),
    'two bytes of three': hex('e2 82'),
    'three bytes of four': hex('f0 9f 98'),
    'a lead byte and a letter': hex('c3 28'),
  };
  for (const [head, start] of Object.entries(HEADS)) {
    assert.notEqual(decode(join(start, utf8('"é€😀"'))), null, `${head}: good text`);
    for (const [what, bytes] of Object.entries(bad)) {
      assert.equal(decode(join(start, bytes)), null, `${head}: ${what}`);
      assert.equal(decode(join(start, utf8('{"a":"'), bytes, utf8('"}'))), null, `${head}: ${what}, inside`);
      assert.equal(decode(join(start, utf8('{}'), bytes)), null, `${head}: ${what}, at the end`);
    }
  }
});

test('a byte order mark is a character like any other: it is kept, and written back', () => {
  for (const start of Object.values(HEADS)) {
    const bytes = join(start, hex('ef bb bf'), utf8('{}'));
    const frame = decode(bytes);
    assert.equal(frame.state ?? frame.data ?? frame.patch, '﻿{}');
    assert.deepEqual(encode(frame), bytes);
  }
  // Alone it is one character of text, not an empty state.
  assert.equal(decode(join(HEADS.welcome, hex('ef bb bf'))).state, '﻿');
});

test('a tail that is empty is refused where there must be one, and is no data in a send', () => {
  assert.equal(decode(HEADS.welcome), null);
  assert.equal(decode(HEADS.state), null);
  assert.equal(decode(HEADS['send to the host half']).data, '');
  assert.equal(decode(HEADS['send to a visitor']).data, '');
});

test('a frame over the limit of a payload is refused, whatever its kind', () => {
  for (let id = 0; id < 8; id++) {
    const bytes = new Uint8Array(MAX_PAYLOAD_BYTES + 1).fill(0x31);
    bytes[0] = id;
    assert.equal(decode(bytes), null, `id ${id}`);
  }
  // A patch of the most bytes is the largest frame there is, and one more byte is over.
  const most = join(HEADS.state, new Uint8Array(MAX_PATCH_BYTES).fill(0x31));
  assert.equal(most.length, MAX_PAYLOAD_BYTES);
  assert.equal(decode(most).patch.length, MAX_PATCH_BYTES);
  assert.equal(decode(join(most, hex('31'))), null);
  // A roster of 455 would be 16387 bytes.
  const entry = join(hex('02000000'), KEY);
  const roster = (count) => join(hex('04 01000000 0000'), ...Array.from({ length: count }, () => entry));
  assert.equal(decode(roster(454)).here.length, 454);
  assert.equal(decode(roster(455)), null);
});

test('a tail longer than its own kind allows is refused, though the frame would fit', () => {
  const ones = (count) => new Uint8Array(count).fill(0x31);
  assert.equal(decode(join(HEADS.welcome, ones(MAX_STATE_BYTES))).state.length, MAX_STATE_BYTES);
  assert.equal(decode(join(HEADS.welcome, ones(MAX_STATE_BYTES + 1))), null);
  for (const head of [HEADS['send to the host half'], HEADS['send to a visitor']]) {
    assert.equal(decode(join(head, ones(MAX_SEND_BYTES))).data.length, MAX_SEND_BYTES);
    assert.equal(decode(join(head, ones(MAX_SEND_BYTES + 1))), null);
  }
  // The limit is on the data alone: the longest name does not take from it.
  const long = join(hex('02 00 01000000 20'), utf8('n'.repeat(32)));
  assert.equal(decode(join(long, ones(MAX_SEND_BYTES))).data.length, MAX_SEND_BYTES);
  assert.equal(decode(join(long, ones(MAX_SEND_BYTES + 1))), null);
});

test('decode reads only the view it is given, wherever that lies in its buffer', () => {
  const entry = join(hex('02000000'), KEY);
  for (const { name, frame, bytes } of FIXTURES) {
    // The same bytes in the middle of a larger buffer, with more of the same kind of thing on
    // both sides: text after text, entries after entries.
    const before = join(run(7, 13), entry);
    const after = join(entry, utf8('"more"'), entry);
    const all = join(before, bytes, after);
    const view = new Uint8Array(all.buffer, before.length, bytes.length);
    assert.deepEqual(decode(view), frame, name);
    assert.deepEqual(decode(all.subarray(before.length, before.length + bytes.length)), frame, name);
  }
  // A roster is read to the end of the view, not of the buffer.
  const all = join(hex('04 01000000 0000'), entry, entry, entry);
  assert.equal(decode(all).here.length, 3);
  assert.equal(decode(all.subarray(0, 7 + 36)).here.length, 1);
  assert.equal(decode(new Uint8Array(all.buffer, 0, 7)).here.length, 0);
  // A view that begins past the id of something else.
  const part = join(hex('ff ff ff'), hex('05 09000000'), hex('ff'));
  assert.deepEqual(decode(new Uint8Array(part.buffer, 3, 5)), { kind: 'part', session: 9 });
  assert.equal(decode(new Uint8Array(part.buffer, 3, 6)), null);
  assert.equal(decode(new Uint8Array(part.buffer, 3, 0)), null);
});

test('a decoded frame shares no memory with the bytes, even when they are a Node Buffer', () => {
  const kinds = [
    [FIXTURES[0], (frame) => [frame.program]],
    [FIXTURES[5], (frame) => frame.here.map((entry) => entry.key)],
  ];
  for (const [{ frame, bytes }, arrays] of kinds) {
    for (const input of [bytes.slice(), Buffer.from(bytes)]) {
      const decoded = decode(input);
      assert.deepEqual(decoded, frame);
      for (const array of arrays(decoded)) {
        assert.equal(Object.getPrototypeOf(array), Uint8Array.prototype);
        assert.notEqual(array.buffer, input.buffer);
        assert.equal(array.byteLength, array.buffer.byteLength);
      }
      input.fill(0xee);
      assert.deepEqual(decoded, frame);
    }
  }
  // And the other way: the bytes are new, not the caller's hash or key.
  const program = run(0, 32);
  const bytes = encode({ kind: 'join', session: 1, program });
  program.fill(9);
  assert.deepEqual(bytes.subarray(5), run(0, 32));
});

test('decode gives null, and does not throw, for what is not bytes at all', () => {
  for (const odd of [undefined, null, 0, 'join', {}, [], [5, 1, 0, 0, 0], new ArrayBuffer(5), new Uint16Array(5), new DataView(new ArrayBuffer(5))]) {
    assert.equal(decode(odd), null);
  }
});

// ---------------------------------------------------------------------------------------------
// What encode refuses
// ---------------------------------------------------------------------------------------------

const NOT_COUNTERS = [0, -1, 1.5, 2 ** 32, 2 ** 53, NaN, Infinity, -Infinity, '1', null, undefined, 1n];
const NOT_NUMBERS = [0, -1, 1.5, 2 ** 24, 2 ** 32 - 1, NaN, Infinity, '1', null, undefined];

test('encode refuses a session, an epoch or a revision that is not 1 to 2^32 - 1', () => {
  const good = {
    join: { kind: 'join', session: 1, program: SEED },
    welcome: { kind: 'welcome', session: 1, epoch: 1, you: 1, state: '{}' },
    send: { kind: 'send', to: 'host', epoch: 1, name: 'a', data: '' },
    state: { kind: 'state', epoch: 1, rev: 1, patch: '{}' },
    roster: { kind: 'roster', epoch: 1, gone: [], here: [] },
    part: { kind: 'part', session: 1 },
  };
  const fields = [
    ['join', 'session'], ['welcome', 'session'], ['welcome', 'epoch'], ['send', 'epoch'],
    ['state', 'epoch'], ['state', 'rev'], ['roster', 'epoch'], ['part', 'session'],
  ];
  for (const frame of Object.values(good)) roundTrip(frame);
  for (const [kind, field] of fields) {
    for (const bad of NOT_COUNTERS) refuses({ ...good[kind], [field]: bad }, new RegExp(field));
    roundTrip({ ...good[kind], [field]: MAX_COUNTER });
  }
});

test('encode refuses a visitor number that is not 1 to 2^24 - 1', () => {
  for (const bad of NOT_NUMBERS) {
    refuses({ kind: 'welcome', session: 1, epoch: 1, you: bad, state: '{}' }, /you/);
    refuses({ kind: 'roster', epoch: 1, gone: [bad], here: [] }, /number/);
    refuses({ kind: 'roster', epoch: 1, gone: [1, bad], here: [] }, /number/);
    refuses({ kind: 'roster', epoch: 1, gone: [], here: [{ number: bad, key: KEY }] }, /number/);
    refuses({ kind: 'roster', epoch: 1, gone: [], here: [{ number: 1, key: KEY }, { number: bad, key: KEY }] }, /number/);
  }
});

test('encode refuses a name that could not be decoded', () => {
  const bad = ['', 'a'.repeat(33), '1a', 'a b', 'é', 'a\n', 'enter', 'leave', 'state', undefined, null, 7, ['ab'], 1n, Symbol('a')];
  for (const name of bad) {
    refuses({ kind: 'send', to: 'host', epoch: 1, name, data: '' }, /cannot be sent/);
  }
  // A long name from a stranger is not copied whole into the message.
  assert.throws(
    () => encode({ kind: 'send', to: 'host', epoch: 1, name: 'x'.repeat(100000), data: '' }),
    (error) => error instanceof RangeError && error.message.length < 200,
  );
});

test('encode refuses a send that is to neither side', () => {
  for (const to of [undefined, null, 0, 1, 'both', 'Host', '']) {
    refuses({ kind: 'send', to, epoch: 1, name: 'a', data: '' }, /host.*visitor/);
  }
});

test('encode refuses a hash or a key that is not 32 bytes', () => {
  for (const bad of [new Uint8Array(31), new Uint8Array(33), new Uint8Array(0), Array(32).fill(0), 'x'.repeat(32), undefined, null, new Uint16Array(32)]) {
    refuses({ kind: 'join', session: 1, program: bad }, /program must be 32 bytes/);
    refuses({ kind: 'roster', epoch: 1, gone: [], here: [{ number: 1, key: bad }] }, /key must be 32 bytes/);
  }
});

test('encode refuses text outside the lengths of its kind', () => {
  refuses({ kind: 'welcome', session: 1, epoch: 1, you: 1, state: '' }, /state must not be empty/);
  refuses({ kind: 'state', epoch: 1, rev: 1, patch: '' }, /patch must not be empty/);
  refuses({ kind: 'welcome', session: 1, epoch: 1, you: 1, state: 'x'.repeat(MAX_STATE_BYTES + 1) }, /state is over 12288/);
  refuses({ kind: 'send', to: 'host', epoch: 1, name: 'a', data: 'x'.repeat(MAX_SEND_BYTES + 1) }, /data is over 4096/);
  refuses({ kind: 'state', epoch: 1, rev: 1, patch: 'x'.repeat(MAX_PATCH_BYTES + 1) }, /patch is over 16375/);
  // Counted in bytes, not characters: these are short enough as strings and too long as UTF-8.
  refuses({ kind: 'welcome', session: 1, epoch: 1, you: 1, state: '€'.repeat(4097) }, /state is 12291 bytes/);
  refuses({ kind: 'send', to: 'visitor', epoch: 1, name: 'a', data: 'é'.repeat(2049) }, /data is 4098 bytes/);
  refuses({ kind: 'state', epoch: 1, rev: 1, patch: '😀'.repeat(4094) }, /patch is 16376 bytes/);
  // Far too long is refused as fast.
  refuses({ kind: 'send', to: 'host', epoch: 1, name: 'a', data: 'x'.repeat(10_000_000) }, /data is over/);
  for (const notText of [undefined, null, 1, {}, ['{}'], utf8('{}')]) {
    refuses({ kind: 'welcome', session: 1, epoch: 1, you: 1, state: notText }, /state must be a string/);
    refuses({ kind: 'send', to: 'host', epoch: 1, name: 'a', data: notText }, /data must be a string/);
    refuses({ kind: 'state', epoch: 1, rev: 1, patch: notText }, /patch must be a string/);
  }
});

test('encode refuses text with half a surrogate pair, which would not come back the same', () => {
  for (const bad of ['\ud83d', '\ude00', '"\ud83d"', '\ude00\ud83d', 'a\ud83da', '😀\ud83d']) {
    refuses({ kind: 'welcome', session: 1, epoch: 1, you: 1, state: bad }, /surrogate/);
    refuses({ kind: 'send', to: 'host', epoch: 1, name: 'a', data: bad }, /surrogate/);
    refuses({ kind: 'state', epoch: 1, rev: 1, patch: bad }, /surrogate/);
  }
  roundTrip({ kind: 'send', to: 'host', epoch: 1, name: 'a', data: '"😀😀"' });
});

test('encode refuses a roster over the limit of a payload, or one that is not two lists', () => {
  const entry = { number: 1, key: KEY };
  refuses({ kind: 'roster', epoch: 1, gone: [], here: Array(455).fill(entry) }, /16387 bytes/);
  refuses({ kind: 'roster', epoch: 1, gone: Array(4095).fill(1), here: [] }, /16387 bytes/);
  refuses({ kind: 'roster', epoch: 1, gone: Array(9).fill(1), here: Array(454).fill(entry) }, /16387 bytes/);
  refuses({ kind: 'roster', epoch: 1, gone: Array(70000).fill(1), here: [] }, /over/);
  refuses({ kind: 'roster', epoch: 1, gone: undefined, here: [] }, /arrays/);
  refuses({ kind: 'roster', epoch: 1, gone: [], here: new Uint8Array(36) }, /arrays/);
});

test('encode refuses a frame of no kind', () => {
  for (const frame of [{}, { kind: 'hello' }, { kind: 2, epoch: 1 }, { kind: undefined }]) refuses(frame, /no frame of kind/);
});

// ---------------------------------------------------------------------------------------------
// Names
// ---------------------------------------------------------------------------------------------

test('the name of an event is a letter and up to 31 more letters, digits or _ . : -', () => {
  assert.equal(EVENT_NAME.source, '^[A-Za-z][A-Za-z0-9_.:-]{0,31}$');
  assert.equal(EVENT_NAME.flags, '');
  for (const name of ['a', 'Z', 'toggle', 'a_.:-9Z', 'a'.repeat(32), 'enter', 'leave', 'state']) {
    assert.equal(isEventName(name), true, name);
  }
  for (const name of ['', 'a'.repeat(33), '9a', '_a', 'a b', 'a\n', 'toggle\n', 'é', 'a\u0000', ' a']) {
    assert.equal(isEventName(name), false, JSON.stringify(name));
  }
  // Not a string is not a name, even where it would read as one.
  for (const name of [undefined, null, 1, ['ab'], { toString: () => 'ab' }, new String('ab')]) {
    assert.equal(isEventName(name), false);
    assert.equal(isSendableName(name), false);
  }
});

test('a lifecycle name is the name of an event, and is never one that can be sent', () => {
  assert.ok(Object.isFrozen(LIFECYCLE_NAMES));
  for (const name of LIFECYCLE_NAMES) {
    assert.equal(isEventName(name), true, name);
    assert.equal(isSendableName(name), false, name);
  }
  for (const name of ['toggle', 'entered', 'State', 'a'.repeat(32)]) assert.equal(isSendableName(name), true, name);
  for (const name of ['', '9', 'a'.repeat(33)]) assert.equal(isSendableName(name), false, name);
});

// ---------------------------------------------------------------------------------------------
// Bytes from a stranger
// ---------------------------------------------------------------------------------------------

/** A xorshift generator of 32-bit numbers. The same seed gives the same run, on any machine. */
function xorshift(seed) {
  let s = seed >>> 0 || 1;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    s >>>= 0;
    return s;
  };
}

test('200,000 random and broken byte strings: decode never throws, and what it accepts is written back the same', (t) => {
  const next = xorshift(0x5eed1e55);
  /** A whole number from 0 up to, not including, `n`. */
  const below = (n) => next() % n;
  const pick = (list) => list[below(list.length)];
  const randomBytes = (length) => Uint8Array.from({ length }, () => next() & 0xff);
  /** Mostly a number near one of the edges that matter, sometimes any. */
  const u32 = () => pick([1, 2, 255, 256, 65535, 65536, MAX_NUMBER - 1, MAX_NUMBER, MAX_NUMBER + 1, 2 ** 31, MAX_COUNTER, next(), next(), next()]);
  const number = () => pick([1, 2, 255, 256, 65536, MAX_NUMBER, 1 + below(MAX_NUMBER), 1 + below(MAX_NUMBER)]);
  const counter = () => Math.max(1, u32());

  const FIRST = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ';
  const REST = `${FIRST}0123456789_.:-`;
  const name = () => {
    if (below(8) === 0) return pick(['enter', 'leave', 'state', 'toggle', 'a']);
    let out = FIRST[below(FIRST.length)];
    for (let length = below(MAX_NAME_BYTES); length > 0; length--) out += REST[below(REST.length)];
    return out;
  };
  const PIECES = ['{', '}', '[', ']', '"', ':', ',', 'set', 'del', 'null', 'true', '0', '-1.5e3', ' ', '\n', '\\u0041', 'é', 'ß', '€', '漢', '😀', '﻿', '\u0000', '\u007f', '퟿', '', '￿', '\u{10ffff}'];
  const text = (most) => {
    // Mostly short, and one time in forty of any length up to the most there may be.
    const length = below(40) === 0 ? below(most + 1) : pick([0, 1, 2, 5, 20, 20, 60, below(300)]);
    const out = [];
    for (let units = 0; units < length; units += out.at(-1).length) out.push(PIECES[below(PIECES.length)]);
    return out.join('');
  };
  /** Text that encodes to at least `least` and at most `most` bytes, cut on a character if need be. */
  const tail = (least, most) => {
    const characters = Array.from(text(most));
    // A character is at most four bytes, so this never cuts more than it must.
    for (let over; (over = utf8(characters.join('')).length - most) > 0; ) characters.length -= Math.ceil(over / 4);
    return characters.length < least ? '{}' : characters.join('');
  };

  /** A good frame of a random kind. */
  const frame = () => {
    switch (below(6)) {
      case 0:
        return { kind: 'join', session: counter(), program: randomBytes(32) };
      case 1:
        return { kind: 'welcome', session: counter(), epoch: counter(), you: number(), state: tail(1, MAX_STATE_BYTES) };
      case 2: {
        let event = name();
        if (LIFECYCLE_NAMES.includes(event)) event += '2';
        return { kind: 'send', to: pick(['host', 'visitor']), epoch: counter(), name: event, data: tail(0, MAX_SEND_BYTES) };
      }
      case 3:
        return { kind: 'state', epoch: counter(), rev: counter(), patch: tail(1, MAX_PATCH_BYTES) };
      case 4: {
        const gone = Array.from({ length: pick([0, 0, 1, 2, 3, below(12), below(300)]) }, number);
        const room = Math.floor((MAX_PAYLOAD_BYTES - 7 - 4 * gone.length) / 36);
        const here = Array.from({ length: Math.min(room, pick([0, 0, 1, 2, 3, below(12), below(100)])) }, () => ({ number: number(), key: randomBytes(32) }));
        return { kind: 'roster', epoch: counter(), gone, here };
      }
      default:
        return { kind: 'part', session: counter() };
    }
  };

  /** Bytes that are, or were until something was done to them, a frame. */
  const broken = () => {
    let bytes = encode(frame());
    for (let times = pick([0, 1, 1, 1, 2, 3]); times > 0; times--) {
      const at = below(bytes.length);
      switch (below(12)) {
        case 0: // one bit
          bytes[at] ^= 1 << below(8);
          break;
        case 1: // one byte
          bytes[at] = next() & 0xff;
          break;
        case 2: // one of the first bytes: the id, the side, the counts
          bytes[below(Math.min(bytes.length, 8))] = pick([0, 1, 2, 3, 4, 5, 6, 32, 33, 0x80, 0xff, next() & 0xff]);
          break;
        case 3: // cut short
          bytes = bytes.slice(0, at);
          break;
        case 4: // a byte taken out
          bytes = join(bytes.subarray(0, at), bytes.subarray(at + 1));
          break;
        case 5: // bytes put in
          bytes = join(bytes.subarray(0, at), randomBytes(1 + below(4)), bytes.subarray(at));
          break;
        case 6: // bytes added
          bytes = join(bytes, randomBytes(pick([1, 2, 3, 4, 35, 36, 37, below(80)])));
          break;
        case 7: // four bytes made a number that matters
          bytes.set(le32(pick([0, 1, MAX_NUMBER, MAX_NUMBER + 1, MAX_COUNTER])).subarray(0, Math.min(4, bytes.length - at)), at);
          break;
        case 8: // a piece of bad UTF-8
          bytes.set(pick([hex('80'), hex('c0af'), hex('eda080'), hex('f4908080'), hex('e282'), hex('ff'), hex('efbbbf')]).subarray(0, 1 + below(Math.min(4, bytes.length - at))), at);
          break;
        case 9: // another frame after it
          bytes = join(bytes, encode(frame()));
          break;
        case 10: // made too long
          if (below(20) === 0) bytes = join(bytes, new Uint8Array(MAX_PAYLOAD_BYTES + 1 - Math.min(bytes.length, MAX_PAYLOAD_BYTES)).fill(pick([0, 0x20, 0x31, 0xff])));
          break;
        default: // the tail cut off, or the whole turned into another kind
          if (below(2) === 0) bytes = bytes.slice(0, pick([1, 5, 6, 7, 9, 13, 37]));
          else if (bytes.length > 0) bytes[0] = below(7);
      }
      if (bytes.length === 0) break;
    }
    return bytes;
  };

  /** Bytes that never were a frame, though the first of them often look like one. */
  const noise = () => {
    const bytes = randomBytes(pick([0, 1, 4, 5, 6, 7, 8, 9, 11, 13, 14, 37, 43, 79, below(64), below(64), below(400)]));
    if (bytes.length > 0 && below(4) !== 0) bytes[0] = below(8);
    if (bytes.length > 1 && below(2) === 0) bytes[1] = below(3);
    if (bytes.length > 6 && below(3) === 0) bytes[6] = below(40);
    if (bytes.length > 9 && below(3) === 0) for (let at = 7; at < bytes.length; at++) bytes[at] = 0x20 + (bytes[at] % 0x5f);
    return bytes;
  };

  const same = (a, b) => a.length === b.length && Buffer.compare(a, b) === 0;
  const accepted = Object.fromEntries(FRAME_NAMES.map((kind) => [kind, 0]));
  let refused = 0;
  let untouched = 0;
  const ROUNDS = 200_000;

  for (let round = 0; round < ROUNDS; round++) {
    const bytes = below(3) === 0 ? noise() : broken();
    // One time in four the bytes are handed over as a view into the middle of a larger buffer,
    // with bytes around them that would change the answer if they were read.
    let given = bytes;
    if (below(4) === 0) {
      const before = 1 + below(40);
      const all = join(pick([randomBytes(before), new Uint8Array(before).fill(0x31)]), bytes, pick([randomBytes(72), new Uint8Array(72).fill(0x31), join(le32(1), KEY, le32(2), KEY)]));
      given = new Uint8Array(all.buffer, before, bytes.length);
    }
    const kept = given.slice();

    let decoded;
    try {
      decoded = decode(given);
    } catch (error) {
      assert.fail(`round ${round}: decode threw ${error} for ${Buffer.from(bytes).toString('hex').slice(0, 200)}`);
    }
    if (!same(given, kept)) assert.fail(`round ${round}: decode changed its bytes`);

    if (decoded === null) {
      refused++;
      continue;
    }
    accepted[decoded.kind]++;
    let again;
    try {
      again = encode(decoded);
    } catch (error) {
      assert.fail(`round ${round}: decode gave a frame that encode refuses (${error.message}): ${Buffer.from(bytes).toString('hex').slice(0, 200)}`);
    }
    // There is one way to write a frame, so the bytes are the ones that came in.
    if (!same(again, bytes)) assert.fail(`round ${round}: written back differently: ${Buffer.from(bytes).toString('hex').slice(0, 200)}`);
    assert.deepEqual(decode(again), decoded, `round ${round}`);
    if (given !== bytes) assert.deepEqual(decode(bytes), decoded, `round ${round}: a view and a copy read differently`);
    untouched++;
  }

  t.diagnostic(`accepted ${JSON.stringify(accepted)}, refused ${refused}`);
  // The loop means something only if it met plenty of both.
  assert.equal(untouched + refused, ROUNDS);
  assert.ok(refused > ROUNDS / 5, `only ${refused} refused`);
  for (const kind of FRAME_NAMES) assert.ok(accepted[kind] > 2000, `only ${accepted[kind]} of kind ${kind} accepted`);
});
