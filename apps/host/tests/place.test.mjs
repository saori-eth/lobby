// Where a host's block stands, around the engine: what is said of a place, the file that remembers it, the
// world file that names the nodes, and the address of this machine that leads to one. What a host makes of
// all of it with a node behind it is in `finding.test.mjs`.

import assert from 'node:assert/strict';
import { lstat, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { networkInterfaces } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { thisMachine } from '../src/args.ts';
import { addressTowards } from '../src/bind.ts';
import { Refusal } from '../src/errors.ts';
import { keepPlace, placeFile, placeSaid, readPlace } from '../src/place.ts';
import { LOCAL_PAGE, WORLD_FILE, readWorld } from '../src/world.ts';
import { tempDir } from './helpers.mjs';

const ID = 'ab'.repeat(32);

/** Fails unless `call` rejects with a `Refusal` of status 2 that says `message`. */
const refuses = (call, message) =>
  assert.rejects(call, (error) => {
    assert.ok(error instanceof Refusal, String(error));
    assert.equal(error.status, 2);
    assert.match(error.message, message);
    return true;
  });

test('a place is said with the side that faces the start, how far that is, and where to stand to look at it', () => {
  const box = [2, -16, 8, 8, 5];
  assert.deepEqual(placeSaid({ box, how: 'new' }, [], LOCAL_PAGE), {
    how: 'new',
    faces: '+z',
    metres: 13,
    look: 'http://localhost:7701/?at=6,-1,0',
    text: 'The block stands at 2,-16, a new place. That is its corner with the lowest x and z; it is 8 m along x, 8 m along z and 5 m high. '
      + 'Its +z side faces the start of the world, 13 m away: that is the side for the door. To stand in front of it, open http://localhost:7701/?at=6,-1,0',
  });
  // What the page's address asks for already stays in it.
  const said = placeSaid({ box, how: 'back' }, [], 'https://world.example/walk');
  assert.equal(said.look, 'https://world.example/walk?at=6,-1,0');
  assert.match(said.text, /^The block stands at 2,-16, where it stood before\. /);
  assert.equal(placeSaid({ box, how: 'back' }, [], 'https://world.example/?world=two').look, 'https://world.example/?world=two&at=6,-1,0');
  // Another block in front of it leaves 3 m to stand in.
  assert.equal(placeSaid({ box, how: 'given' }, [[3, -4, 6, 3, 5]], LOCAL_PAGE).look, 'http://localhost:7701/?at=6,-5,0');
  assert.match(placeSaid({ box, how: 'given' }, [], LOCAL_PAGE).text, /^The block stands at 2,-16, where --corner puts it\. /);

  const moved = (why) => placeSaid({ box, how: 'moved', from: [-10, -16, 8, 8, 5], why }, [], LOCAL_PAGE);
  assert.deepEqual([moved('taken').from, moved('taken').why], [[-10, -16, 8, 8, 5], 'taken']);
  assert.match(moved('taken').text, /^The block has moved to 2,-16: another block has taken its ground at -10,-16\. /);
  assert.match(moved('size').text, /^The block has moved to 2,-16 from -10,-16: its size is not what it was\. /);
  assert.match(moved('silent').text, /^The block has moved to 2,-16: the node that decides over its ground at -10,-16 does not answer\. /);
});

test('a place is remembered beside the key file, and a file that is damaged is said and ignored', async (t) => {
  const top = await tempDir(t);
  const path = placeFile(join(top, 'host.key'));
  assert.equal(path, join(top, 'host.key.place.json'));
  const warned = [];
  const warn = (line) => void warned.push(line);
  assert.equal(await readPlace(path, warn), undefined);
  assert.deepEqual(warned, [], 'a host that has no place yet is nothing to warn of');

  for (const kept of [{ corner: [2, -16], size: [8, 5, 8], near: null }, { corner: [-62, 66], size: [60, 64, 1], near: [12, -30.5] }]) {
    keepPlace(path, kept, warn);
    assert.deepEqual(await readPlace(path, warn), kept);
    assert.equal(((await lstat(path)).mode & 0o777).toString(8), '600');
  }
  assert.deepEqual(await readdir(top), ['host.key.place.json'], 'something was left beside it');
  assert.deepEqual(warned, []);

  for (const text of [
    '', 'null', '[]', '{}', '{"corner":[2,-16]', '{"corner":[2,-16],"size":[8,5,8]}', '{"corner":[2.5,-16],"size":[8,5,8],"near":null}',
    '{"corner":[2,-16],"size":[8,5],"near":null}', '{"corner":["2",-16],"size":[8,5,8],"near":null}', '{"corner":[2,-16],"size":[0,5,8],"near":null}',
    '{"corner":[2,-16],"size":[8,5,8],"near":"here"}', '{"corner":[3000000000,-16],"size":[8,5,8],"near":null}',
    // A box no node would grant.
    '{"corner":[0,-16],"size":[8,5,8],"near":null}', '{"corner":[2,-16],"size":[80,5,8],"near":null}',
  ]) {
    await writeFile(path, text);
    assert.equal(await readPlace(path, warn), undefined, text);
    assert.deepEqual(warned.splice(0), [`${path} is damaged and is ignored: it does not say where the block stood`], text);
  }

  // A file that cannot be written or read is said, and the host goes on.
  const folder = join(top, 'a folder');
  await mkdir(folder);
  assert.equal(await readPlace(folder, warn), undefined);
  keepPlace(join(top, 'absent', 'host.key.place.json'), { corner: [2, -16], size: [8, 5, 8], near: null }, warn);
  assert.deepEqual(warned, [
    `${folder} cannot be read (EISDIR), so where the block stood is not known`,
    `${join(top, 'absent', 'host.key.place.json')} cannot be written (ENOENT): started again, the host will not know where its block stood`,
  ]);
});

test('the world file gives the nodes and the page, and one that is not in order is refused with what is wrong', async (t) => {
  // The repository has one, at its top, and it is JSON with a list.
  assert.ok(Array.isArray(JSON.parse(await readFile(WORLD_FILE, 'utf8')).nodes));

  const path = join(await tempDir(t), 'world.json');
  const read = async (file) => {
    await writeFile(path, typeof file === 'string' ? file : JSON.stringify(file));
    return readWorld(path);
  };
  const node = { id: ID.toUpperCase(), url: 'ws://127.0.0.1:7700' };
  assert.deepEqual(await read({ nodes: [node] }), { page: LOCAL_PAGE, nodes: [{ id: ID, url: node.url }] });
  assert.deepEqual(await read({ page: 'https://world.example', nodes: [node, { id: 'cd'.repeat(32), url: 'wss://node.example/ws' }], more: 1 }), {
    page: 'https://world.example/',
    nodes: [{ id: ID, url: node.url }, { id: 'cd'.repeat(32), url: 'wss://node.example/ws' }],
  });

  await refuses(readWorld(join(path, 'absent')), /^the world file .* cannot be read \(ENOTDIR\)$/);
  await refuses(read({ nodes: [] }), /lists no node, so there is nobody to ask for ground: write the world's nodes into it, name another file with --world <file>, or give each node with --node <id>@<ws url>$/);
  await refuses(read('{'), /^the world file .* is not JSON: /);
  for (const none of ['null', '[]', '7', '{}', '{"nodes":{}}']) await refuses(read(none), /has no list "nodes"$/);
  await refuses(read({ nodes: [node, { url: 'ws://a' }] }), /, node 2: a node's name is 64 hex digits$/);
  await refuses(read({ nodes: [null] }), /, node 1: a node's name is 64 hex digits$/);
  await refuses(read({ nodes: [{ id: ID, url: 'http://a' }] }), /, node 1: a node's address starts with ws:\/\/ or wss:\/\/$/);
  await refuses(read({ nodes: [node, { ...node, id: ID }] }), new RegExp(`: the node ${ID} is given twice$`));
  for (const page of ['world.example', 'javascript:alert(1)', 7, null, ['https://world.example/'], 'https://', 'https://[world', 'https://a world/']) await refuses(read({ page, nodes: [node] }), /"page" is an address that starts with https:\/\/ or http:\/\/$/);
});

test('--rtc-bind auto is the address of the interface that leads to a node, and never all of them', async () => {
  assert.equal(await addressTowards('ws://127.0.0.1:7700'), '127.0.0.1');
  assert.equal(await addressTowards('ws://127.0.0.1'), '127.0.0.1');
  if (Object.values(networkInterfaces()).flat().some((each) => each.address === '::1')) assert.equal(await addressTowards('ws://[::1]:7700/ws'), '::1');
  // Towards an address of this machine's own the way is that address. Nothing is sent to find that out.
  for (const address of thisMachine().addresses.filter((each) => /^\d+\./.test(each))) {
    assert.equal(await addressTowards(`wss://${address}/`), address);
  }
  await refuses(addressTowards('wss://nobody.invalid/'), /^--rtc-bind auto: no address of this machine is known to lead to nobody\.invalid \(\w+\): name one of its addresses in place of auto$/);
});
