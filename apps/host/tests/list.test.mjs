// The list of blocks of `mv-host serve`, read (../src/list.ts): what each block is called with, and what is refused.

import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';

import { Refusal } from '../src/errors.ts';
import { callOf, readList } from '../src/list.ts';
import { tempDir } from './helpers.mjs';

const MACHINE = { addresses: ['127.0.0.1', '192.0.2.7', '::1'] };
const OWNERS = ['aa', 'bb', 'cc'].map((byte) => byte.repeat(32));
const entry = (index, more = {}) => ({ name: `block-${index}`, owner: OWNERS[index], folder: `blocks/${index}`, key: `keys/${index}.key`, ...more });

/** Writes a list and gives what reads it. */
async function written(t) {
  const top = await tempDir(t);
  const path = join(top, 'list.json');
  return { top, path, read: async (list) => (await writeFile(path, typeof list === 'string' ? list : JSON.stringify(list)), readList(path, MACHINE)) };
}

test('a block is called with what its entry says, its paths taken from the folder of the list', async (t) => {
  const { top, read } = await written(t);
  const node = `${'dd'.repeat(32)}=ws://127.0.0.1:9`;
  const list = await read({
    'world': '../world.json', 'reach': [node], 'rtc-bind': '192.0.2.7:8443', 'rtc-public': '203.0.113.7', 'files': 'off',
    'blocks': [
      entry(0, { 'port': 47710, 'near': [120, -40.5], 'max-visitors': 0, 'store': 'a.store', 'secrets': '/etc/a.json', 'upload': 512, 'storage': 0.5, 'traffic': 4096, 'scripts': false }),
      entry(1, { owner: OWNERS[1].toUpperCase(), port: 47711, corner: [12, -60], at: [13.5, -55], control: 'b.sock', scripts: true }),
    ],
  });
  assert.deepEqual([list.world, list.bind, list.announce, list.files], [join(top, '..', 'world.json'), { address: '192.0.2.7', port: 8443 }, '203.0.113.7', 'off']);
  const [first, second] = list.blocks;
  assert.deepEqual([first.name, first.owner, first.storage, first.traffic], ['block-0', OWNERS[0], 512 * 1024, 4096 * 1024 * 1024]);
  assert.deepEqual([second.owner, second.storage, second.traffic], [OWNERS[1], undefined, undefined]);
  const shared = { command: 'run', nodes: [], world: list.world, reach: [{ id: 'dd'.repeat(32), url: 'ws://127.0.0.1:9' }], announce: '203.0.113.7', files: 'off', json: false };
  assert.deepEqual(callOf(first, list, '192.0.2.7'), {
    ...shared, folder: join(top, 'blocks/0'), key: join(top, 'keys/0.key'), rtcBind: { address: '192.0.2.7', port: 47710 },
    corner: undefined, near: [120, -40.5], at: undefined, maxVisitors: 0, store: join(top, 'a.store'), secrets: '/etc/a.json', uploadBytesPerSecond: 512 * 1024, hostHalf: false, control: undefined,
  });
  assert.deepEqual(callOf(second, list, '192.0.2.7'), {
    ...shared, folder: join(top, 'blocks/1'), key: join(top, 'keys/1.key'), rtcBind: { address: '192.0.2.7', port: 47711 },
    corner: [12, -60], near: undefined, at: [13.5, -55], maxVisitors: 16, store: undefined, secrets: undefined, uploadBytesPerSecond: undefined, hostHalf: true, control: join(top, 'b.sock'),
  });

  // The shortest list there is.
  const plain = await read({ blocks: [entry(0)] });
  assert.deepEqual([plain.world, plain.reach, plain.bind, plain.announce, plain.files], [undefined, [], 'auto', undefined, 'auto']);
  assert.deepEqual(callOf(plain.blocks[0], plain, '127.0.0.1').rtcBind, { address: '127.0.0.1', port: undefined });
  // Only what an entry says makes it another one.
  const moved = await read({ 'rtc-bind': '127.0.0.1', 'blocks': [entry(1), entry(0)] });
  assert.deepEqual([moved.blocks[1].written === plain.blocks[0].written, moved.shared === plain.shared], [true, false]);
});

test('a list that is not in order is refused with the block and the member that are wrong', async (t) => {
  const { path, read } = await written(t);
  const refused = async (list, why) => {
    await assert.rejects(read(list), (error) => {
      assert.ok(error instanceof Refusal && error.status === 2, String(error));
      if (typeof why === 'string') assert.equal(error.message, `the list ${path}${why}`);
      else assert.match(error.message, why);
      return true;
    });
  };
  const wrong = (more, why, index = 0) => refused({ blocks: [entry(index, more)] }, `, block 1 (block-${index}): ${why}`);
  await refused('{', /^the list .*list\.json: .*JSON/);
  await refused([], ': it is not an object');
  await refused({}, ': "blocks" is a list of at least one block');
  await refused({ blocks: [] }, ': "blocks" is a list of at least one block');
  await refused({ block: [], blocks: [entry(0)] }, ': "block" is none of "world", "reach", "rtc-bind", "rtc-public", "files", "blocks"');
  await refused({ 'blocks': [entry(0)], 'rtc-bind': '0.0.0.0' }, ': "rtc-bind": 0.0.0.0 is every interface at once, and a host binds one address');
  await refused({ blocks: [entry(0)], files: 'on' }, /: "files": write auto, off or/);
  await refused({ blocks: ['lamp'] }, ', block 1: it is not an object');
  // A limit that is misspelled would be none.
  await wrong({ trafic: 5 }, '"trafic" is none of "name", "owner", "folder", "key", "port", "near", "corner", "at", "max-visitors", "store", "secrets", "upload", "control", "storage", "traffic", "scripts"');
  for (const name of ['owner', 'folder', 'key']) await wrong({ [name]: undefined }, `"${name}" is missing`);
  await refused({ blocks: [entry(0, { name: '../lamp' })] }, /, block 1 \(\.\.\/lamp\): "name" is at most 32 small letters/);
  await wrong({ owner: 'me' }, '"owner" is the 64 hex digits of an identity, as mv-host key prints it');
  await wrong({ folder: 3 }, '"folder" is text between quotes');
  await wrong({ storage: '64' }, '"storage" is a number');
  await wrong({ storage: 0 }, '"storage" is a number of MiB, more than 0');
  await wrong({ traffic: -1 }, '"traffic" is a number of MiB, more than 0');
  await wrong({ scripts: 'no' }, '"scripts" is true or false');
  await wrong({ port: 0 }, '"port" is a whole number from 1 to 65535');
  await wrong({ near: 5 }, '"near" is written [x, z]');
  await wrong({ near: [1, 2], corner: [12, 12] }, '"near" and "corner" both say where the block goes: give one of them');
  await wrong({ 'max-visitors': 1.5 }, '"max-visitors" must be a whole number from 0 to 65535');

  for (const [member, more] of [['name', { name: 'block-0' }], ['owner', { owner: OWNERS[0] }], ['folder', { folder: './blocks/../blocks/0' }], ['key', { key: 'keys/0.key' }], ['port', { port: 5 }]]) {
    const list = { blocks: [entry(0, { port: 5 }), entry(1, more)] };
    await refused(list, `, block 2 (${list.blocks[1].name}): another block of the list has the same "${member}"${member === 'owner' ? ', and an identity has one block' : ''}`);
  }
  const outside = { 'rtc-bind': '192.0.2.7', 'rtc-public': '203.0.113.7' };
  const needs = ', block 1 (block-0): with "rtc-public" the list needs an address as "rtc-bind", and every block a "port" that the address from outside leads to';
  await refused({ ...outside, blocks: [entry(0)] }, needs);
  await refused({ 'rtc-public': '203.0.113.7', 'blocks': [entry(0, { port: 5 })] }, needs);
  await refused({ ...outside, 'rtc-public': '::2', 'blocks': [entry(0, { port: 5 })] }, ', block 1 (block-0): "rtc-public": ::2 is not an address of the same kind as 192.0.2.7');
  await refused({ files: `8101@https://example.com/${'x'.repeat(225)}`, blocks: [entry(0, { name: 'y'.repeat(12) })] }, /: the URL of "files" with its name is longer than 255 characters$/);
  await assert.rejects(readList(`${path}.absent`, MACHINE), /^Refusal: the list .*absent cannot be read \(ENOENT\)$/);
});
