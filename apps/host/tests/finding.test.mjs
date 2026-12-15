// Hosts that find the ground for their blocks by themselves, as the command runs them, at a real node: who
// stands where, who goes back, and who has to move. The host is `fixtures/engine-host.mjs`, which is all real
// but for the links to visitors, and each test has a private node on a loopback port of its own.

import assert from 'node:assert/strict';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { clearOf } from '../../../engine/host/place.ts';
import { NO_NODE, freePort, nodeId, startNode } from '../../../engine/tests/node.mjs';
import { BIN, run, start, tempDir, until } from './helpers.mjs';

const ENGINE_HOST = fileURLToPath(new URL('./fixtures/engine-host.mjs', import.meta.url));
const skip = NO_NODE;

/** The events a host has printed so far with this name. */
const heard = (host, name) => host.out.map((line) => JSON.parse(line)).filter((event) => event.event === name);
/** The host's `count`th place, waited for. */
async function placed(host, count = 1) {
  await until(() => heard(host, 'block-placed').length >= count, 30_000).catch(() => assert.fail(`no place in time:\n${host.out.join('\n')}\n${host.err.join('\n')}`));
  return heard(host, 'block-placed')[count - 1];
}
/** Tells a host to stop, and waits until it has. */
async function stop(host) {
  host.child.kill('SIGTERM');
  const ended = await host.ended;
  assert.equal(ended.status, 0, ended.err);
}

/**
 * A folder for a test with a world file in it that lists `nodes`. `host(name, ...rest)` starts a host of that
 * name, which has a folder, a key file and a control socket of its own, with the words `rest`; `size` is its
 * block's, and stays until it is given again.
 */
async function world(t, nodes) {
  const top = await tempDir(t);
  const file = join(top, 'world.json');
  await writeFile(file, JSON.stringify({ page: 'https://world.example/', nodes: nodes.map(({ id, url }) => ({ id, url })) }));
  const at = (name) => ({ folder: join(top, name), key: join(top, `${name}.key`), control: join(top, `${name}.sock`) });
  const host = async (name, { size = [8, 5, 8] } = {}, ...rest) => {
    const { folder, key, control } = at(name);
    await mkdir(folder, { recursive: true });
    await writeFile(join(folder, 'block.json'), JSON.stringify({ size }));
    await writeFile(join(folder, 'main.js'), 'export function outside(mesh) {\n  mesh.box(0, 0.5, 0, 1, 1, 1);\n}\n');
    return start(t, ENGINE_HOST, ['run', folder, '--world', file, '--key', key, '--control', control, '--json', ...rest], { HOME: top });
  };
  const remembered = async (name) => JSON.parse(await readFile(`${at(name).key}.place.json`, 'utf8'));
  return { top, at, host, remembered };
}

test('two hosts that are told no place stand beside each other, and each goes back to its own when it is started again', { skip }, async (t) => {
  const node = await startNode(t);
  const { at, host, remembered } = await world(t, [node]);
  const one = await host('one');
  const first = await placed(one);
  assert.deepEqual(heard(one, 'started')[0].box, null);
  assert.deepEqual([first.box, first.how, first.faces, first.metres], [[-10, -16, 8, 8, 5], 'new', '+z', 13]);
  assert.equal(first.look, 'https://world.example/?at=-6,-1,0');
  assert.deepEqual(Object.keys(first), ['t', 'event', 'box', 'how', 'faces', 'metres', 'look', 'text']);
  assert.deepEqual(await remembered('one'), { corner: [-10, -16], size: [8, 5, 8], near: null });

  const two = await host('two');
  const second = await placed(two);
  assert.deepEqual([second.box, second.how], [[2, -16, 8, 8, 5], 'new']);
  assert.equal(heard(two, 'block-refused').length, 0, 'it had not heard of the block beside it');

  // Both say so to whoever asks, for a person and for a program.
  const { t: _, event: __, box, ...place } = second;
  const asked = await run(t, BIN, ['status', '--json', '--control', at('two').control]);
  assert.deepEqual(JSON.parse(asked.out).block, { box, maxVisitors: 16, live: true, refused: null, place });
  const text = await run(t, BIN, ['status', '--control', at('two').control]);
  assert.ok(text.out.split('\n').includes(`place      ${second.text}`), text.out);

  // Started again in the other order, each is where it was, at once and with no refusal.
  await Promise.all([stop(one), stop(two)]);
  const twoAgain = await host('two');
  assert.deepEqual([(await placed(twoAgain)).box, (await placed(twoAgain)).how], [second.box, 'back']);
  const oneAgain = await host('one');
  assert.deepEqual([(await placed(oneAgain)).box, (await placed(oneAgain)).how], [first.box, 'back']);
  assert.equal(heard(oneAgain, 'block-refused').length, 0);

  // Killed without a goodbye, it takes its own ground back from its own old claim.
  oneAgain.child.kill('SIGKILL');
  await oneAgain.ended;
  const oneMore = await host('one');
  assert.deepEqual([(await placed(oneMore)).box, (await placed(oneMore)).how], [first.box, 'back']);
});

test('a host whose ground is taken when it comes back moves to the nearest free ground and remembers that', { skip }, async (t) => {
  const node = await startNode(t);
  const { host, remembered } = await world(t, [node]);
  const one = await host('one', {}, '--near', '100,-30');
  const first = await placed(one);
  assert.deepEqual([first.box, first.how], [[96, -34, 8, 8, 5], 'new']);
  await stop(one);

  const two = await host('two', {}, '--corner', '98,-32');
  assert.deepEqual([(await placed(two)).how, (await placed(two)).box], ['given', [98, -32, 8, 8, 5]]);
  const again = await host('one');
  const moved = await placed(again);
  assert.deepEqual([moved.how, moved.why, moved.from], ['moved', 'taken', first.box]);
  assert.deepEqual(moved.box, [96, -44, 8, 8, 5], 'it is not beside the block that took its place');
  assert.match(moved.text, /^The block has moved to 96,-44: another block has taken its ground at 96,-34\./);
  assert.deepEqual(await remembered('one'), { corner: [96, -44], size: [8, 5, 8], near: [100, -30] });

  // The same --near as before changes nothing; another one wins over what is remembered, and so does a corner.
  await stop(again);
  const same = await host('one', {}, '--near', '100,-30.0');
  assert.deepEqual([(await placed(same)).box, (await placed(same)).how], [moved.box, 'back']);
  await stop(same);
  const other = await host('one', {}, '--near', '-100,30');
  assert.deepEqual([(await placed(other)).box, (await placed(other)).how], [[-104, 26, 8, 8, 5], 'new']);
  await stop(other);
  const given = await host('one', {}, '--corner', '2,2');
  assert.deepEqual([(await placed(given)).box, (await placed(given)).how], [[2, 2, 8, 8, 5], 'given']);
  await stop(given);

  // In another size it stays as near as it can to where it was, off the clear ground round the start.
  const larger = await host('one', { size: [16, 5, 12] });
  const grown = await placed(larger);
  assert.deepEqual([grown.box, grown.how, grown.why, grown.from], [[2, 8, 16, 12, 5], 'moved', 'size', [2, 2, 8, 8, 5]]);
});

test('hosts that are started at the same moment each end with ground of their own', { skip }, async (t) => {
  const node = await startNode(t);
  const { host } = await world(t, [node]);
  const hosts = await Promise.all(['one', 'two', 'three', 'four'].map((name) => host(name)));
  const places = await Promise.all(hosts.map((each) => placed(each)));
  for (const [index, { box }] of places.entries()) {
    assert.ok(places.every((other, at) => at === index || clearOf(box, other.box)), JSON.stringify(places.map((place) => place.box)));
  }
  const refusals = hosts.map((each) => heard(each, 'block-refused').length);
  t.diagnostic(`refused ${refusals.join(', ')} times`);
  assert.ok(Math.max(...refusals) <= 3, `refused ${refusals} times`);
});

test('a node that is started again finds its hosts where they were, and one whose ground was taken meanwhile moves', { skip }, async (t) => {
  const node = await startNode(t);
  const { host } = await world(t, [node]);
  const one = await host('one');
  const first = await placed(one);
  const two = await host('two');
  const second = await placed(two);

  await node.stop();
  await until(() => [one, two].every((each) => heard(each, 'block-suspended').length === 1), 15_000);
  const again = await node.again();
  await until(() => [one, two].every((each) => heard(each, 'block-live').length === 2), 30_000);
  assert.deepEqual([one, two].map((each) => heard(each, 'block-placed').length), [1, 1], 'a host that has its ground back says nothing of it');
  assert.deepEqual([one, two].map((each) => heard(each, 'block-refused').length), [0, 0]);

  // The same again, but the first host sleeps while another takes its ground.
  one.child.kill('SIGSTOP');
  await again.stop();
  await again.again();
  const three = await host('three', {}, '--corner', first.box.slice(0, 2).join());
  assert.equal((await placed(three)).how, 'given');
  await until(() => heard(two, 'block-live').length === 3, 30_000);
  one.child.kill('SIGCONT');
  const moved = await placed(one, 2);
  assert.deepEqual([moved.how, moved.why, moved.from], ['moved', 'taken', first.box]);
  for (const box of [first.box, second.box]) assert.ok(clearOf(moved.box, box), `${moved.box} and ${box}`);
  assert.equal(heard(two, 'block-placed').length, 1);
  assert.equal(heard(three, 'block-refused').length, 0);
});

test('a node that is down holds a host up for some seconds and not for ever', { skip }, async (t) => {
  const down = { id: nodeId(5), url: `ws://127.0.0.1:${await freePort()}` };
  const node = await startNode(t, { world: [down.id] });
  const { host } = await world(t, [down, node]);
  const began = Date.now();
  const first = await placed(await host('one'));
  assert.equal(first.how, 'new');
  t.diagnostic(`placed at ${first.box} after ${Date.now() - began} ms`);
  assert.ok(Date.now() - began >= 10_000, 'it did not wait for the other node');
});

test('a host whose list of nodes is not the node\'s gets no ground, and its status says why', { skip }, async (t) => {
  // So many other nodes are on this node's own list that the cell the host asks for is one of theirs.
  const node = await startNode(t, { world: Array.from({ length: 20 }, (_, index) => nodeId(index + 1)) });
  const { at, host } = await world(t, [node]);
  const one = await host('one');
  await until(() => heard(one, 'block-refused').length === 1, 15_000);
  const { reason, retryMs } = heard(one, 'block-refused')[0];
  assert.deepEqual([reason, retryMs], ['not-owner', null]);
  const asked = await run(t, BIN, ['status', '--control', at('one').control]);
  assert.match(asked.out, /^node .* ready$/m);
  assert.match(asked.out, /^block .* not live: the node says this ground is another node's, so the world file here is not the one the node has: get the newest, and start the host again$/m);
});

test('a place file that is damaged is said and ignored', { skip }, async (t) => {
  const node = await startNode(t);
  const { at, host, remembered } = await world(t, [node]);
  const path = `${at('one').key}.place.json`;
  await writeFile(path, '{"corner":[96');
  const one = await host('one');
  assert.equal((await placed(one)).how, 'new');
  assert.ok(one.err.includes(`mv-host: ${path} is damaged and is ignored: it does not say where the block stood`), one.err.join('\n'));
  assert.deepEqual(await remembered('one'), { corner: [-10, -16], size: [8, 5, 8], near: null });
  await rm(path);
});
