// A folder somebody opened for the page (../extras/tab/TabFolder.ts), with a stand-in for what the browser hands over.
// Run it with `node --test 'packages/engine/tests/*.test.mjs'`.

import './resolve-ts.mjs';

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { handle } from './opened-folders.mjs';

const { OpenedFolder } = await import('../extras/tab/TabFolder.ts');

const text = (bytes) => new TextDecoder().decode(bytes);

test('an opened folder is read and written, and says why a file cannot be had', async () => {
  const folder = new OpenedFolder(handle(new Map([['main.js', 'hello'], ['parts', new Map([['wall.js', 'brick']])]])));
  assert.equal(folder.label, 'garden');
  assert.deepEqual(await folder.look('parts/wall.js'), { modified: 7, length: 5 });
  assert.equal(text((await folder.read('parts/wall.js', 10)).bytes), 'brick');
  assert.deepEqual((await folder.read('main.js', 4)).unusable, { kind: 'too-long', length: 5 });
  assert.deepEqual((await folder.read('roof.js', 10)).unusable, { kind: 'not-found' });
  assert.deepEqual((await folder.read('parts', 10)).unusable, { kind: 'not-a-file' });
  assert.equal(await folder.look('roof.js'), null);
  await folder.write('roof.js', 'tiles');
  assert.equal(text((await folder.read('roof.js', 10)).bytes), 'tiles');
  await folder.remove('roof.js');
  assert.equal(await folder.look('roof.js'), null);
  // A folder in it is there, or is made.
  assert.equal(text((await (await folder.folder('parts')).read('wall.js', 10)).bytes), 'brick');
  const made = await folder.folder('doors');
  assert.deepEqual([made.label, await made.empty(), await folder.empty()], ['doors', true, false]);
  await made.write('front.js', 'oak');
  assert.deepEqual(await folder.look('doors/front.js'), { modified: 7, length: 3 });
});
