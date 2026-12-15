// A block folder on the file system: which files are read and which are refused, by the rules
// `apps/bot/src/folder.rs` keeps.

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmod, mkdir, stat, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';

import { createFolderSource } from '../src/folder.ts';
import { tempDir } from './helpers.mjs';

/** A folder with a scene file, a module in a folder of its own, and a file outside it. */
async function folder(t) {
  const top = await tempDir(t);
  const dir = join(top, 'block');
  await mkdir(join(dir, 'parts'), { recursive: true });
  await writeFile(join(dir, 'scene.json'), '{"entities":[]}');
  await writeFile(join(dir, 'parts', 'lamp.js'), 'export function build() {}\n');
  await writeFile(join(top, 'secret.txt'), 'not for visitors');
  return { top, dir, source: createFolderSource(dir) };
}

const text = (bytes) => Buffer.from(bytes).toString('utf8');
const lookAt = async (path) => {
  const found = await stat(path);
  return { modified: found.mtimeMs, length: found.size };
};

/** Reading `path` gives no bytes, `unusable` as the reason and no look; looking at it gives none either. */
async function unusable(source, path, why, limit = 1024) {
  assert.deepEqual(await source.read(path, limit), { look: null, unusable: why }, path);
  assert.equal(await source.look(path), null, path);
}

test('a plain file is read with how it looked, at the top of the folder and in a folder of it', async (t) => {
  const { dir, source } = await folder(t);
  assert.equal(source.label, dir);
  for (const path of ['scene.json', 'parts/lamp.js']) {
    const read = await source.read(path, 1024);
    assert.ok(read.bytes instanceof Uint8Array);
    assert.equal(text(read.bytes), path === 'scene.json' ? '{"entities":[]}' : 'export function build() {}\n');
    assert.deepEqual(read.look, await lookAt(join(dir, path)));
    assert.deepEqual(await source.look(path), read.look);
    assert.equal(read.look.length, read.bytes.length);
  }
});

test('a file that was written again looks different', async (t) => {
  const { dir, source } = await folder(t);
  const before = await source.look('scene.json');
  await writeFile(join(dir, 'scene.json'), '{"entities":[ ]}');
  const after = await source.look('scene.json');
  assert.notDeepEqual(after, before);
  assert.equal(after.length, before.length + 1);
});

test('a link as the file is refused, whether it points into the folder or out of it', async (t) => {
  const { top, dir, source } = await folder(t);
  await symlink(join(top, 'secret.txt'), join(dir, 'out.txt'));
  await symlink('scene.json', join(dir, 'in.json'));
  await symlink('parts', join(dir, 'folder-link'));
  await symlink('nowhere', join(dir, 'dangling'));
  for (const path of ['out.txt', 'in.json', 'folder-link', 'dangling']) {
    await unusable(source, path, { kind: 'link' });
  }
});

test('a link as a folder on the way to the file is refused, wherever it points', async (t) => {
  const { top, dir, source } = await folder(t);
  await mkdir(join(top, 'elsewhere', 'deep'), { recursive: true });
  await writeFile(join(top, 'elsewhere', 'deep', 'x.js'), 'x');
  await symlink(join(top, 'elsewhere'), join(dir, 'out'));
  await symlink('parts', join(dir, 'in'));
  await mkdir(join(dir, 'real'));
  await symlink(join(top, 'elsewhere', 'deep'), join(dir, 'real', 'deep'));
  for (const path of ['out/deep/x.js', 'in/lamp.js', 'real/deep/x.js']) {
    await unusable(source, path, { kind: 'link' });
  }
});

test('the folder itself may be reached through a link', async (t) => {
  const { top, dir } = await folder(t);
  await symlink(dir, join(top, 'current'));
  const source = createFolderSource(join(top, 'current'));
  assert.equal(text((await source.read('parts/lamp.js', 1024)).bytes), 'export function build() {}\n');
});

test('a directory, a missing file and a file in what is no folder each say what they are', async (t) => {
  const { source } = await folder(t);
  await unusable(source, 'parts', { kind: 'is-a-directory' });
  await unusable(source, 'absent.js', { kind: 'not-found' });
  await unusable(source, 'absent/lamp.js', { kind: 'not-found' });
  await unusable(source, 'parts/absent/lamp.js', { kind: 'not-found' });
  await unusable(source, 'scene.json/lamp.js', { kind: 'not-a-directory' });
  await unusable(source, 'parts/lamp.js/deeper/x', { kind: 'not-a-directory' });
});

test('a file is read up to its limit, and one byte over is too long', async (t) => {
  const { dir, source } = await folder(t);
  await writeFile(join(dir, 'exact.bin'), Buffer.alloc(4096, 7));
  await writeFile(join(dir, 'over.bin'), Buffer.alloc(4097, 7));
  const exact = await source.read('exact.bin', 4096);
  assert.equal(exact.bytes.length, 4096);
  assert.ok(exact.bytes.every((byte) => byte === 7));
  const over = await source.read('over.bin', 4096);
  assert.deepEqual(over.unusable, { kind: 'too-long', length: 4097 });
  // It was found and looked at, so its look is known: a watcher sees when it is cut down to size.
  assert.deepEqual(over.look, await lookAt(join(dir, 'over.bin')));
  assert.deepEqual(await source.look('over.bin'), over.look);
  assert.equal((await source.read('over.bin', 4097)).bytes.length, 4097);
  assert.deepEqual((await source.read('scene.json', 0)).unusable, { kind: 'too-long', length: 15 });
});

test('an empty file is read as no bytes', async (t) => {
  const { dir, source } = await folder(t);
  await writeFile(join(dir, 'empty.txt'), '');
  const read = await source.read('empty.txt', 1024);
  assert.equal(read.bytes.length, 0);
  assert.deepEqual(read.look, await lookAt(join(dir, 'empty.txt')));
});

test('a fifo is not opened, and nothing waits on it', async (t) => {
  const { dir, source } = await folder(t);
  execFileSync('mkfifo', [join(dir, 'pipe')]);
  const began = Date.now();
  await unusable(source, 'pipe', { kind: 'not-a-file' });
  assert.ok(Date.now() - began < 2000, 'the fifo was waited on');
});

test('a file the system does not let the host read says so', { skip: process.getuid() === 0 && 'root reads every file' }, async (t) => {
  const { dir, source } = await folder(t);
  await writeFile(join(dir, 'locked.js'), 'x');
  await chmod(join(dir, 'locked.js'), 0);
  const read = await source.read('locked.js', 1024);
  assert.deepEqual(read.unusable, { kind: 'permission-denied' });
  assert.deepEqual(read.look, await lookAt(join(dir, 'locked.js')));
  await mkdir(join(dir, 'closed'));
  await writeFile(join(dir, 'closed', 'x.js'), 'x');
  await chmod(join(dir, 'closed'), 0);
  try {
    await unusable(source, 'closed/x.js', { kind: 'permission-denied' });
  } finally {
    // So that the folder can be removed again.
    await chmod(join(dir, 'closed'), 0o700);
  }
});

test('a path that leaves the folder or is no path of a folder is not looked for', async (t) => {
  const { top, dir, source } = await folder(t);
  await writeFile(join(dir, 'a:b'), 'x');
  await writeFile(join(dir, 'a\\b'), 'x');
  const paths = [
    '../secret.txt', 'parts/../../secret.txt', join(top, 'secret.txt'), '/etc/hostname', '', '.', '..', './scene.json',
    'parts//lamp.js', 'parts/', '/scene.json', 'a:b', 'a\\b', 'scene.json\0', 'parts/./lamp.js',
  ];
  for (const path of paths) await unusable(source, path, { kind: 'unreadable' });
});
