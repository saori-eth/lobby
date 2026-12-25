// What the command line of `mv-host` is read as: every command, every flag, and every call that is
// refused, with the sentence it is refused with. Run with `node --test 'apps/host/tests/*.test.mjs'`.

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { USAGE, claimedBox, parseArgs, parseBind, standingPlace, thisMachine } from '../src/args.ts';
import { Refusal } from '../src/errors.ts';

const ID = 'ab'.repeat(32);
const NODE = `${ID}@ws://127.0.0.1:7700`;
/** A machine with a loopback and a tailnet address of each kind. */
const MACHINE = { addresses: ['127.0.0.1', '::1', '100.100.10.20', 'fd7a:115c:a1e0:0:0:0:0:1'] };

const parse = (...words) => parseArgs(words, MACHINE);
/** `mv-host run my-block --node <a node> --corner 2,2 <rest>`, read. */
const run = (...rest) => parse('run', 'my-block', '--node', NODE, '--corner', '2,2', ...rest);

/** The call is refused with status 2 and exactly `message`. */
function refused(words, message) {
  assert.throws(
    () => parseArgs(words, MACHINE),
    (error) => {
      assert.ok(error instanceof Refusal, `${words.join(' ')} threw ${error}`);
      assert.equal(error.message, message);
      assert.equal(error.status, 2);
      return true;
    },
    `${words.join(' ')} was taken`,
  );
}
const runRefused = (rest, message) =>
  refused(['run', 'my-block', '--node', NODE, '--corner', '2,2', ...rest], message);

test('run with only what it needs gets every default', () => {
  assert.deepEqual(run(), {
    command: 'run',
    folder: 'my-block',
    nodes: [{ id: ID, url: 'ws://127.0.0.1:7700' }],
    world: undefined,
    corner: [2, 2],
    near: undefined,
    at: undefined,
    maxVisitors: 16,
    key: undefined,
    store: undefined,
    secrets: undefined,
    rtcBind: 'auto',
    files: 'auto',
    uploadBytesPerSecond: undefined,
    hostHalf: true,
    json: false,
    control: undefined,
  });
});

test('--store names the file of the host half\'s store, and is a flag of run alone', () => {
  assert.equal(run('--store', 'my.store').store, 'my.store');
  assert.equal(run().store, undefined);
  refused(['key', '--store', 'my.store'], 'unknown argument --store');
  assert.match(USAGE, /--store <file> {11}The file the host half keeps/);
});

test('--secrets names the file of the host half\'s secrets, and is a flag of run alone', () => {
  assert.equal(run('--secrets', 'secrets.json').secrets, 'secrets.json');
  assert.equal(run().secrets, undefined);
  refused(['status', 'my-block', '--secrets', 'secrets.json'], 'unknown argument --secrets');
  runRefused(['--secrets', 'a', '--secrets', 'b'], '--secrets is given twice');
  runRefused(['--secrets', ''], '--secrets must not be empty');
  assert.match(USAGE, /--secrets <file> {9}The secrets the host half may name in its requests to the web/);
});

test('a host runs the host half of its program unless it is told not to', () => {
  assert.equal(run().hostHalf, true);
  assert.equal(run('--no-host-half').hostHalf, false);
  refused(['run', 'my-block', '--node', NODE, '--corner', '2,2', '--no-host-half', '--no-host-half'], '--no-host-half is given twice');
  // It is a flag of `run` alone.
  refused(['status', 'my-block', '--no-host-half'], 'unknown argument --no-host-half');
});

test('run reads every flag, in any order, with the folder anywhere', () => {
  const other = `${'CD'.repeat(32)}@wss://node.example/ws`;
  const call = parse(
    'run', '--json', '--node', NODE, '--at', '-33.5,7e1', '--corner', '-62, 66 ', '--max-visitors', '2',
    'blocks/my block', '--key', 'keys/a.key', '--store', 'keys/a.store', '--secrets', 'keys/secrets.json', '--rtc-bind', '100.100.10.20:47711', '--upload', '512',
    '--control', '/tmp/c.sock', '--node', other,
  );
  assert.deepEqual(call, {
    command: 'run',
    folder: 'blocks/my block',
    nodes: [{ id: ID, url: 'ws://127.0.0.1:7700' }, { id: 'cd'.repeat(32), url: 'wss://node.example/ws' }],
    world: undefined,
    corner: [-62, 66],
    near: undefined,
    at: [-33.5, 70],
    maxVisitors: 2,
    key: 'keys/a.key',
    store: 'keys/a.store',
    secrets: 'keys/secrets.json',
    rtcBind: { address: '100.100.10.20', port: 47711 },
    files: 'auto',
    uploadBytesPerSecond: 524288,
    hostHalf: true,
    json: true,
    control: '/tmp/c.sock',
  });
});

test('run needs a folder and nothing else: the nodes are the world file\'s, and the host finds the place', () => {
  const call = parse('run', 'my-block');
  assert.deepEqual([call.folder, call.nodes, call.world, call.corner, call.near, call.at], ['my-block', [], undefined, undefined, undefined, undefined]);
  refused(['run', '--node', NODE, '--corner', '2,2'], 'run needs a folder');
  refused(['run', 'a', 'b', '--node', NODE, '--corner', '2,2'], 'unexpected argument b');
  refused(['run', '', '--node', NODE, '--corner', '2,2'], "a folder's path must not be empty");
});

test('--near is a point in metres as the page shows it, and goes without --corner and --at', () => {
  const near = (text, ...rest) => parse('run', 'my-block', '--near', text, ...rest).near;
  assert.deepEqual(near('12.0,-30.5'), [12, -30.5]);
  assert.deepEqual(near('-12, 90000'), [-12, 90000]);
  for (const text of ['', '12', '1,2,3', 'a,b', '1,', 'NaN,0']) refused(['run', 'my-block', '--near', text], '--near is written x,z in metres');
  for (const text of ['90001,0', '0,-1e9']) refused(['run', 'my-block', '--near', text], '--near is at most 90000 m from 0,0 along x and along z');
  runRefused(['--near', '1,2'], '--near and --corner both say where the block goes: give one of them');
  refused(['run', 'my-block', '--at', '3,3'], '--at needs --corner: a host that finds the place for its block stands in the middle of it');
});

test('--world names the file the nodes are read from, and --node takes its place', () => {
  assert.equal(parse('run', 'my-block', '--world', 'other/world.json').world, 'other/world.json');
  refused(['run', 'my-block', '--world', ''], '--world must not be empty');
  runRefused(['--world', 'w.json'], '--world and --node both name the nodes: give one of them');
});

test('a flag that is unknown, has no value or comes twice is refused by name', () => {
  runRefused(['--max-visitor', '2'], 'unknown argument --max-visitor');
  runRefused(['-x'], 'unknown argument -x');
  runRefused(['--corner=2,2'], 'unknown argument --corner=2,2');
  for (const flag of ['--node', '--world', '--near', '--corner', '--at', '--max-visitors', '--key', '--store', '--secrets', '--rtc-bind', '--rtc-public', '--upload', '--control']) {
    refused(['run', 'my-block', flag], `${flag} needs a value`);
  }
  runRefused(['--corner', '2,2'], '--corner is given twice');
  runRefused(['--json', '--json'], '--json is given twice');
  runRefused(['--key', 'a', '--key', 'b'], '--key is given twice');
  runRefused(['--key', ''], '--key must not be empty');
  runRefused(['--store', 'a', '--store', 'b'], '--store is given twice');
  runRefused(['--store', ''], '--store must not be empty');
  runRefused(['--control', ''], '--control must not be empty');
});

test('the flags of the host that asked another program to check its folder are gone, and so is the box written whole', () => {
  runRefused(['--check', '/opt/checker'], 'unknown argument --check');
  runRefused(['--no-check'], 'unknown argument --no-check');
  runRefused(['--box', '2,2,10,10,10'], 'unknown argument --box');
  refused(['validate', 'my-block', '--check', '/opt/checker'], 'unknown argument --check');
  assert.doesNotMatch(USAGE, /--check|--no-check|--box/);
});

test('--node is an id of 64 hex digits, an @ and a ws or wss address, and no node comes twice', () => {
  const node = (text) => ['run', 'my-block', '--corner', '2,2', '--node', text];
  refused(node('ws://127.0.0.1:7700'), '--node is written <64 hex digits>@<ws url>');
  refused(node(`${'ab'.repeat(31)}@ws://127.0.0.1:7700`), "--node: a node's name is 64 hex digits");
  refused(node(`${'zz'.repeat(32)}@ws://127.0.0.1:7700`), "--node: a node's name is 64 hex digits");
  refused(node(`${ID}@http://127.0.0.1:7700`), "--node: a node's address starts with ws:// or wss://");
  refused(node(`${ID}@`), "--node: a node's address starts with ws:// or wss://");
  refused(node(`${ID}@ws://`), '--node: ws:// is not an address');
  refused(node(`${ID}@ws://host:port`), '--node: ws://host:port is not an address');
  runRefused(['--node', `${ID.toUpperCase()}@ws://other:1`], `--node: the node ${ID} is given twice`);
});

test('--reach gives nodes of the list other addresses, with --node and without, and no node comes twice', () => {
  const at = `${ID.toUpperCase()}=ws://fly-global-services:443`;
  const reach = [{ id: ID, url: 'ws://fly-global-services:443' }];
  assert.deepEqual(run('--reach', at).reach, reach);
  // An address may hold the mark itself.
  assert.deepEqual(parse('run', 'my-block', '--reach', at, '--reach', `${'cd'.repeat(32)}=wss://a/?b=c`).reach, [...reach, { id: 'cd'.repeat(32), url: 'wss://a/?b=c' }]);
  runRefused(['--reach', NODE], '--reach is written <64 hex digits>=<ws url>');
  runRefused(['--reach', `${ID}=127.0.0.1:7700`], "--reach: a node's address starts with ws:// or wss://");
  runRefused(['--reach', at, '--reach', `${ID}=ws://other:1`], `--reach: the node ${ID} is given twice`);
  runRefused(['--reach'], '--reach needs a value');
});

/** What `claimedBox` or `standingPlace` refuses, as the sentence it refuses with. */
function sentence(call) {
  try {
    call();
  } catch (error) {
    assert.ok(error instanceof Refusal, `it threw ${error}`);
    assert.equal(error.status, 2);
    return error.message;
  }
  return undefined;
}

test('--corner is two whole numbers that a corner can be', () => {
  const corner = (text) => ['run', 'my-block', '--node', NODE, '--corner', text];
  const form = '--corner is written x,z in whole metres';
  for (const text of ['', '2', '2,2,10', '2.5,2', 'a,2', '2,', '2147483648,2', '2,-2147483649', '0x2,2', '2,2,10,10,10']) {
    refused(corner(text), form);
  }
  assert.deepEqual(parseArgs(corner('2,2'), MACHINE).corner, [2, 2]);
  assert.deepEqual(parseArgs(corner('-62, -126'), MACHINE).corner, [-62, -126]);
  assert.deepEqual(parseArgs(corner('-0,2147483647'), MACHINE).corner, [0, 2147483647]);
});

test('the box is the corner and the size of block.json: x metres along x, z along z and y high', () => {
  assert.deepEqual(claimedBox([12, 12], [10, 5, 12]), [12, 12, 10, 12, 5]);
  assert.deepEqual(claimedBox([25, 25], [10, 5, 10]), [25, 25, 10, 10, 5]);
  // The largest block near the start, the largest of a district further out, the same below zero, and the tallest.
  assert.deepEqual(claimedBox([12, 12], [60, 64, 60]), [12, 12, 60, 60, 64]);
  assert.deepEqual(claimedBox([268, 12], [232, 64, 232]), [268, 12, 232, 232, 64]);
  assert.deepEqual(claimedBox([-500, -500], [232, 1, 232]), [-500, -500, 232, 232, 1]);
  assert.deepEqual(claimedBox([12, -72], [40, 48, 56]), [12, -72, 40, 56, 48]);
});

test('a box that does not stay 12 m inside one district is refused, with the axis and where it would run', () => {
  const line = (axis, from, to, corner, side) =>
    `--corner: a block must stay 12 m inside one district of 256 m, and along ${axis} this one would run from ${from} to ${to} m of its district ` +
    `(the corner is at ${corner}, and block.json makes it ${side} m long there)`;
  // Over the edge of a district, too near its low edge, too near its high edge.
  assert.equal(sentence(() => claimedBox([-10, 12], [40, 10, 40])), line('x', 246, 286, -10, 40));
  assert.equal(sentence(() => claimedBox([11, 12], [10, 10, 10])), line('x', 11, 21, 11, 10));
  assert.equal(sentence(() => claimedBox([300, 12], [201, 10, 10])), line('x', 44, 245, 300, 201));
  assert.equal(sentence(() => claimedBox([12, 240], [10, 10, 10])), line('z', 240, 250, 240, 10));
  assert.equal(sentence(() => claimedBox([12, 0], [10, 10, 10])), line('z', 0, 10, 0, 10));
  // The height is not held to a district: it is block.json's own rule.
  assert.equal(sentence(() => claimedBox([12, 12], [10, 64, 10])), undefined);
});

test('in the four districts around the start a side is at most 60 m, and further out it may be longer', () => {
  const said = (width, depth) =>
    `--corner: in the four districts around the start of the world a block is at most 60 m along x and z, and block.json makes this one ${width} by ${depth} m`;
  assert.equal(sentence(() => claimedBox([12, 12], [61, 10, 10])), said(61, 10));
  assert.equal(sentence(() => claimedBox([-200, -200], [10, 10, 61])), said(10, 61));
  assert.deepEqual(claimedBox([12, 268], [61, 10, 61]), [12, 268, 61, 61, 10]);
});

test('in a district of an area the box keeps the area\'s margin and longest side, and elsewhere the open ones', () => {
  const areas = [
    { name: 'harbour', districts: [2, 0, 5, 3], nodes: [ID], rules: { margin: 20, gap: 30, maxSide: 100 } },
    { name: 'flats', districts: [-6, 0, -3, 0], nodes: ['cd'.repeat(32)], rules: { margin: 4, gap: 10, maxSide: 248 } },
  ];
  // 20 m inside the harbour's districts, and no side over 100 m there.
  assert.deepEqual(claimedBox([532, 20], [100, 30, 100], areas), [532, 20, 100, 100, 30]);
  assert.equal(
    sentence(() => claimedBox([524, 20], [10, 10, 10], areas)),
    '--corner: a block must stay 20 m inside one district of 256 m in the area harbour, and along x this one would run from 12 to 22 m of its district ' +
      '(the corner is at 524, and block.json makes it 10 m long there)',
  );
  assert.equal(sentence(() => claimedBox([532, 20], [101, 10, 10], areas)), '--corner: a block is at most 100 m along x and z in the area harbour, and block.json makes this one 101 by 10 m');
  // 4 m inside the flats', where a side may be 248 m, which open ground does not allow.
  assert.deepEqual(claimedBox([-1532, 4], [248, 10, 248], areas), [-1532, 4, 248, 248, 10]);
  assert.match(sentence(() => claimedBox([-1532, 4], [248, 10, 248])), /^--corner: a block must stay 12 m inside one district of 256 m, and along x/);
  // Beside the areas the ground is open, and the four districts at the start keep their 60 m.
  assert.deepEqual(claimedBox([268, 12], [232, 64, 232], areas), [268, 12, 232, 232, 64]);
  assert.match(sentence(() => claimedBox([12, 12], [61, 10, 10], areas)), /^--corner: in the four districts around the start of the world a block is at most 60 m/);
});

test('--at is two numbers, and without it the host stands in the middle of its box', () => {
  assert.deepEqual(run('--at', '6,6').at, [6, 6]);
  assert.deepEqual(run('--at', ' 2.5 , +11.25 ').at, [2.5, 11.25]);
  assert.equal(run().at, undefined);
  for (const text of ['', '6', '6,6,6', '6,x', '6,', 'Infinity,0', 'NaN,0', '1e999,0', '0x10,0']) {
    runRefused(['--at', text], '--at is written x,z in metres');
  }
  assert.deepEqual(standingPlace(undefined, [2, 2, 10, 10, 10]), [7, 7]);
  assert.deepEqual(standingPlace(undefined, [-62, 2, 5, 9, 3]), [-59.5, 6.5]);
  assert.deepEqual(standingPlace([-60.5, 3], [-62, 2, 5, 9, 3]), [-60.5, 3]);
});

test('--at is a place in the box: a host stands in its own block', () => {
  // The box is 2,2,10,12,10: from 2 to 12 along x and from 2 to 14 along z, its edges included.
  const box = [2, 2, 10, 12, 10];
  for (const at of [[2, 2], [12, 14], [2, 14], [7, 7.5]]) assert.deepEqual(standingPlace(at, box), at);
  for (const at of [[1.99, 7], [7, 14.01], [12.01, 7], [-7, 7], [7, -7], [0, 0], [1e39, 7], [7, -1e39], [1e308, 1e308]]) {
    assert.equal(
      sentence(() => standingPlace(at, box)),
      `--at: a host stands in its own block, and ${at[0]},${at[1]} is not in its box, which runs from 2,2 to 12,14`,
    );
  }
});

test('--max-visitors is a count from 0 to 65535, and 16 without it', () => {
  assert.equal(run().maxVisitors, 16);
  assert.equal(run('--max-visitors', '0').maxVisitors, 0);
  assert.equal(run('--max-visitors', '65535').maxVisitors, 65535);
  for (const text of ['many', '-1', '2.5', '65536', '', '1e2']) {
    runRefused(['--max-visitors', text], '--max-visitors must be a whole number from 0 to 65535');
  }
  assert.ok(USAGE.includes('will serve [default: 16]'), 'the usage states another default');
});

test('--upload is KiB a second, more than 0, and is handed on in bytes', () => {
  assert.equal(run('--upload', '1').uploadBytesPerSecond, 1024);
  assert.equal(run('--upload', '0.5').uploadBytesPerSecond, 512);
  assert.equal(run('--upload', '0.0001').uploadBytesPerSecond, 1);
  for (const text of ['0', '-1', 'fast', '', '1e999', '1e300']) {
    runRefused(['--upload', text], '--upload must be a number of KiB a second, more than 0');
  }
});

test('--files is auto, off, or a port of the loopback and the HTTPS address that leads to it', () => {
  assert.equal(run('--files', 'auto').files, 'auto');
  assert.equal(run('--files', 'off').files, 'off');
  assert.deepEqual(run('--files', '8101@https://example.com').files, { port: 8101, url: 'https://example.com' });
  assert.deepEqual(run('--files', '8101@https://Example.com:8443/blocks/lamp/').files, { port: 8101, url: 'https://example.com:8443/blocks/lamp' });
  for (const text of ['', 'on', '8101', 'https://example.com', '8101@http://example.com', '0@https://example.com', '65536@https://example.com', '8101@https://me:pw@example.com', '8101@https://example.com/?a', '8101@https://example.com/#a', '8101@example.com']) {
    runRefused(['--files', text], `--files: write auto, off or <port>@<https url>, such as 8101@https://example.com/lamp, and not ${text}`);
  }
  runRefused(['--files', `8101@https://example.com/${'a'.repeat(240)}`], '--files: the URL is longer than 255 characters');
});

test('--rtc-bind is an address of one of this machine\'s interfaces, with a port or without', () => {
  assert.equal(run().rtcBind, 'auto');
  assert.deepEqual(run('--rtc-bind', '100.100.10.20').rtcBind, { address: '100.100.10.20', port: undefined });
  assert.deepEqual(run('--rtc-bind', '127.0.0.1:47700').rtcBind, { address: '127.0.0.1', port: 47700 });
  assert.deepEqual(run('--rtc-bind', '127.0.0.1:0').rtcBind, { address: '127.0.0.1', port: undefined });
  assert.deepEqual(run('--rtc-bind', '::1').rtcBind, { address: '::1', port: undefined });
  assert.deepEqual(run('--rtc-bind', '[::1]').rtcBind, { address: '::1', port: undefined });
  assert.deepEqual(run('--rtc-bind', '[::1]:65535').rtcBind, { address: '::1', port: 65535 });
  assert.equal(run('--rtc-bind', 'auto').rtcBind, 'auto');
  // An address is the machine's own however it is spelled.
  assert.deepEqual(run('--rtc-bind', '[FD7A:115C:A1E0::1]:9').rtcBind, { address: 'fd7a:115c:a1e0::1', port: 9 });
  assert.deepEqual(run('--rtc-bind', '0:0:0:0:0:0:0:1').rtcBind, { address: '::1', port: undefined });
});

test('--direct is accepted for existing services and changes nothing', () => {
  assert.deepEqual(run('--direct'), run());
  assert.deepEqual(run('--direct', '--rtc-bind', '127.0.0.1:47700'), run('--rtc-bind', '127.0.0.1:47700'));
});

test('--rtc-public is the address from outside, for a port the owner named', () => {
  const bound = ['--rtc-bind', '127.0.0.1:47700'];
  assert.equal('announce' in run(), false);
  assert.equal(run(...bound, '--rtc-public', '203.0.113.7').announce, '203.0.113.7');
  const port = '--rtc-public needs --rtc-bind <address>:<port>: the port that the address from outside leads to';
  for (const without of [[], ['--rtc-bind', 'auto'], ['--rtc-bind', '127.0.0.1']]) runRefused([...without, '--rtc-public', '203.0.113.7'], port);
  for (const other of ['lobby.example', '203.0.113.7:47700', '2001:db8::7', '']) {
    runRefused([...bound, '--rtc-public', other], `--rtc-public: ${other} is not an address of the same kind as 127.0.0.1`);
  }
});

test('--rtc-bind refuses every interface at once, an empty value and an address the machine has not', () => {
  const empty = "--rtc-bind must not be empty: give an address of one of this machine's interfaces";
  runRefused(['--rtc-bind', ''], empty);
  runRefused(['--rtc-bind', '  '], empty);
  const every = (address) => `--rtc-bind: ${address} is every interface at once, and a host binds one address`;
  runRefused(['--rtc-bind', '0.0.0.0'], every('0.0.0.0'));
  runRefused(['--rtc-bind', '0.0.0.0:47700'], every('0.0.0.0'));
  runRefused(['--rtc-bind', '::'], every('::'));
  runRefused(['--rtc-bind', '[::]:47700'], every('::'));
  runRefused(['--rtc-bind', '0:0:0:0:0:0:0:0'], every('0:0:0:0:0:0:0:0'));
  runRefused(['--rtc-bind', '::ffff:0.0.0.0'], every('::ffff:0.0.0.0'));
  // A machine that lists the wildcard among its addresses still may not bind it.
  assert.throws(() => parseBind('0.0.0.0', { addresses: ['0.0.0.0', '::'] }), { message: every('0.0.0.0') });
  assert.throws(() => parseBind('::', { addresses: ['0.0.0.0', '::'] }), { message: every('::') });

  const foreign = (address) => `--rtc-bind: ${address} is not an address of one of this machine's interfaces`;
  runRefused(['--rtc-bind', '192.0.2.7'], foreign('192.0.2.7'));
  runRefused(['--rtc-bind', '192.0.2.7:1'], foreign('192.0.2.7'));
  runRefused(['--rtc-bind', '2001:db8::1'], foreign('2001:db8::1'));
  runRefused(['--rtc-bind', '::ffff:127.0.0.1'], foreign('::ffff:127.0.0.1'));

  const form = (text) => `--rtc-bind: ${text} is not an address (write auto, 127.0.0.1, 127.0.0.1:47700 or [::1]:47700)`;
  // Brackets are for an IPv6 address alone.
  for (const text of ['auto:47700', 'localhost', 'localhost:47700', '127.0.0', '127.0.0.1.1', '[127.0.0.1', ':47700', 'fe80::1%lo', '*', '[127.0.0.1]', '[127.0.0.1]:5000']) {
    runRefused(['--rtc-bind', text], form(text));
  }
  const port = '--rtc-bind: the port must be a whole number from 0 to 65535';
  for (const text of ['127.0.0.1:', '127.0.0.1:65536', '127.0.0.1:-1', '127.0.0.1:http', '[::1]:', '[::1]:1.5']) {
    runRefused(['--rtc-bind', text], port);
  }
});

test('the host can still be explicitly bound to loopback', () => {
  assert.ok(thisMachine().addresses.includes('127.0.0.1'));
  assert.deepEqual(parseArgs(['run', 'b', '--node', NODE, '--corner', '2,2', '--rtc-bind', '127.0.0.1']).rtcBind, {
    address: '127.0.0.1',
    port: undefined,
  });
  assert.throws(() => parseArgs(['run', 'b', '--node', NODE, '--corner', '2,2', '--rtc-bind', '0.0.0.0']), Refusal);
});

test('validate takes one folder, and --api stands alone', () => {
  assert.deepEqual(parse('validate', 'my-block'), { command: 'validate', folder: 'my-block' });
  assert.deepEqual(parse('--api'), { command: 'api' });
  assert.deepEqual(parse('--api', '--help'), { command: 'help' });
  refused(['validate'], 'validate needs a folder');
  refused(['validate', 'a', 'b'], 'unexpected argument b');
  refused(['validate', 'my-block', '--api'], 'unknown argument --api');
  refused(['validate', 'a', '--json'], 'unknown argument --json');
  refused(['--api', 'my-block'], 'unexpected argument my-block');
  refused(['api'], 'unknown command api');
});

test('reload, logs and status name their host by its folder or by its control socket', () => {
  assert.deepEqual(parse('reload', 'my-block'), { command: 'reload', folder: 'my-block', control: undefined });
  assert.deepEqual(parse('reload', '--control', '/tmp/c.sock'), {
    command: 'reload', folder: undefined, control: '/tmp/c.sock',
  });
  assert.deepEqual(parse('status', 'my-block'), { command: 'status', folder: 'my-block', control: undefined, json: false });
  assert.deepEqual(parse('status', '--json', 'my-block', '--control', 'c.sock'), {
    command: 'status', folder: 'my-block', control: 'c.sock', json: true,
  });
  assert.deepEqual(parse('logs', 'my-block'), {
    command: 'logs', folder: 'my-block', control: undefined, count: 50, follow: false, json: false,
  });
  assert.deepEqual(parse('logs', '-f', '-n', '0', '--json', 'my-block'), {
    command: 'logs', folder: 'my-block', control: undefined, count: 0, follow: true, json: true,
  });
  assert.equal(parse('logs', 'my-block', '-n', '2000').count, 2000);

  for (const command of ['reload', 'logs', 'status']) {
    refused([command], `${command} needs a folder, or --control <path>`);
    refused([command, 'a', 'b'], 'unexpected argument b');
    refused([command, 'a', '--control'], '--control needs a value');
    refused([command, 'a', '--box', '1'], 'unknown argument --box');
  }
  refused(['reload', 'a', '--json'], 'unknown argument --json');
  refused(['status', 'a', '-f'], 'unknown argument -f');
  refused(['logs', 'a', '-n'], '-n needs a value');
  for (const text of ['-1', 'all', '2.5', '']) refused(['logs', 'a', '-n', text], '-n must be a whole number, 0 or more');
});

test('key takes a key file or none, and nothing else', () => {
  assert.deepEqual(parse('key'), { command: 'key', key: undefined });
  assert.deepEqual(parse('key', '--key', 'a.key'), { command: 'key', key: 'a.key' });
  refused(['key', 'a.key'], 'unexpected argument a.key');
  refused(['key', '--key'], '--key needs a value');
  refused(['key', '--key', ''], '--key must not be empty');
  refused(['key', '--seed', '1'], 'unknown argument --seed');
});

test('help is asked for by name or by flag, and a call with no command or an unknown one is refused', () => {
  for (const words of [['--help'], ['-h'], ['help'], ['run', '--help'], ['run', 'x', '-h']]) {
    assert.deepEqual(parseArgs(words, MACHINE), { command: 'help' });
  }
  // Asking for help does not excuse a flag the command has not.
  refused(['run', '-h', '--bogus'], 'unknown argument --bogus');
  for (const command of ['validate', 'reload', 'logs', 'status', 'key']) {
    assert.deepEqual(parse(command, '-h'), { command: 'help' });
  }
  refused([], 'no command was given');
  refused(['host', 'my-block'], 'unknown command host');
  refused(['--node', NODE], 'unknown command --node');
  for (const command of ['run', 'validate', 'reload', 'logs', 'status', 'key']) {
    assert.ok(USAGE.includes(`mv-host ${command}`), `the usage does not show ${command}`);
  }
});
