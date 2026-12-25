// What a list gives a block (../src/limits.ts): its storage, with the store held to it, and its traffic of a day.

import assert from 'node:assert/strict';
import { readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';

import { Storage, Traffic } from '../src/limits.ts';
import { openStore } from '../src/store.ts';
import { tempDir } from './helpers.mjs';

const NOON = Date.parse('2026-12-24T12:00:00Z');
const HOUR = 60 * 60 * 1000;
const files = (...sizes) => new Map(sizes.map((size, index) => [`${index}.js`, new Uint8Array(size)]));

test('a folder whose files and store take more than the storage is not checked, and what passed before goes on counting', async () => {
  const storage = new Storage(3 * 1024 * 1024);
  let kept = 0;
  storage.counts(() => kept);
  const checked = [];
  let errors = [];
  const check = storage.checks(async (reading, given) => {
    checked.push([reading, given.size]);
    return { errors };
  });
  assert.deepEqual([storage.used, storage.room()], [0, 3 * 1024 * 1024]);
  assert.deepEqual(await check('one', files(1024 * 1024, 1024 * 1024)), { errors: [] });
  assert.deepEqual([storage.used, storage.room()], [2 * 1024 * 1024, 1024 * 1024]);
  kept = 1024 * 1024;
  assert.equal(storage.used, 3 * 1024 * 1024);

  assert.deepEqual(await check('two', files(2 * 1024 * 1024 + 1)), {
    errors: ["block.json: the program's files take 2.0 MiB and its store 1.0 MiB, and this host gives the block 3.0 MiB of storage"],
  });
  assert.deepEqual(checked, [['one', 2]], 'a folder that does not fit was run');
  // One that fails its check is not in force either.
  errors = ['outside: no'];
  assert.deepEqual(await check('three', files(5)), { errors });
  assert.equal(storage.room(), 1024 * 1024);
});

test('a change that makes the store longer than its room is not kept, and one that makes it shorter always is', async (t) => {
  let room = 20;
  const store = openStore(join(await tempDir(t), 'host.store'), assert.fail, undefined, () => room);
  t.after(() => store.close());
  store.write('a', '"12345678"');
  assert.equal(store.bytes, 11);
  assert.throws(() => store.write('b', '"1234567"'), /^Error: the storage this host gives the block is full$/);
  store.write('b', '"123456"');
  assert.equal(store.bytes, 20);
  // The room may have become less than there is, since the program's files take more now.
  room = 5;
  store.write('a', '"1234"');
  assert.throws(() => store.write('a', '"12345"'), /is full/);
  store.write('b', null);
  assert.deepEqual([store.read(), store.bytes], [[['a', '"1234"']], 7]);
});

test("a day's traffic is counted across starts of the host, and is over with the day", async (t) => {
  const file = join(await tempDir(t), 'lamp.key.traffic.json');
  let now = NOON;
  const traffic = new Traffic(file, 1000, assert.fail, () => now);
  assert.deepEqual(traffic.status(), { sent: 0, most: 1000, spent: false, until: NOON + 12 * HOUR });
  traffic.heard(400);
  traffic.heard(700);
  assert.deepEqual([traffic.status().sent, traffic.spent], [700, false]);
  traffic.keep();
  assert.equal(((await stat(file)).mode & 0o777).toString(8), '600');

  // A host that is started again begins to count its own bytes at nothing, and the day does not.
  const again = new Traffic(file, 1000, assert.fail, () => now);
  again.heard(200);
  assert.deepEqual([again.status().sent, again.spent], [900, false]);
  again.heard(300);
  assert.deepEqual([again.status().sent, again.spent], [1000, true]);
  // What is spent is written at once.
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), { day: '2026-12-24', bytes: 1000 });
  assert.equal(new Traffic(file, 1000, assert.fail, () => now).spent, true);
  assert.equal(new Traffic(file, 2000, assert.fail, () => now).spent, false, 'the owner gave it more');

  now += 12 * HOUR;
  again.heard(350);
  assert.deepEqual(again.status(), { sent: 50, most: 1000, spent: false, until: NOON + 36 * HOUR });
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), { day: '2026-12-25', bytes: 50 });
  // A clock that is put back gives nobody a new day.
  now -= 12 * HOUR;
  again.heard(400);
  assert.equal(again.status().sent, 100);
});

test('a count that cannot be read or written is said once, and the block is hosted', async (t) => {
  const top = await tempDir(t);
  const file = join(top, 'count');
  await writeFile(file, '{"day":"2026-12-24","bytes":"many"}');
  const warned = [];
  const damaged = new Traffic(file, 1000, (line) => warned.push(line), () => NOON);
  assert.deepEqual([damaged.status().sent, warned], [0, [`${file} cannot be read, so today's traffic is counted from now on`]]);
  let now = NOON;
  const nowhere = new Traffic(join(top, 'absent', 'count'), 1000, (line) => warned.push(line), () => now);
  for (let i = 1; i <= 3; i += 1) nowhere.heard(i * 100 + ((now += HOUR), 0));
  assert.equal(nowhere.status().sent, 300);
  assert.equal(warned.length, 2);
  assert.match(warned[1], /count cannot be written \(ENOENT\): started again, the host will not know what was sent today$/);
});
