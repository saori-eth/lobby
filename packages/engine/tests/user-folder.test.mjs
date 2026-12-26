// What is where in the folder somebody has for all they make of themselves (../extras/tab/UserFolder.ts), and what becomes of
// one from before there were folders in it. Run it with `node --test 'packages/engine/tests/*.test.mjs'`.

import './resolve-ts.mjs';

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { handle } from './opened-folders.mjs';

const { OpenedFolder } = await import('../extras/tab/TabFolder.ts');
const { apartmentGuide, misplaced, rootGuide, userFolder } = await import('../extras/tab/UserFolder.ts');
const { avatarGuide } = await import('../extras/avatar/AvatarKit.ts');
const { emoteGuide } = await import('../extras/avatar/EmoteKit.ts');
const { mountGuide } = await import('../extras/avatar/MountGuide.ts');

const PARTS = { avatar: avatarGuide, mount: mountGuide, emotes: emoteGuide, apartment: apartmentGuide };
const opens = (files, name) => userFolder(new OpenedFolder(handle(files, name)));
/** Every file in it by its path, with its text. */
const all = (files, at = '') => Object.fromEntries([...files].flatMap(([name, what]) => (what instanceof Map ? Object.entries(all(what, `${at}${name}/`)) : [[at + name, what]])));

test('an empty folder gets one for each thing, with its guide, and a guide at the top that leads there', async () => {
  const files = new Map(), { name, parts } = await opens(files);
  assert.equal(name, 'garden');
  assert.deepEqual(Object.keys(parts), Object.keys(PARTS));
  assert.deepEqual([...files.keys()].sort(), ['AGENTS.md', 'CLAUDE.md', ...Object.keys(PARTS)].sort());
  assert.ok(files.get('AGENTS.md').includes(rootGuide));
  for (const [part, guide] of Object.entries(PARTS)) {
    assert.ok(files.get('AGENTS.md').includes(`(${part}/AGENTS.md)`), `the way to ${part} is not told`);
    assert.deepEqual([...files.get(part).keys()], ['AGENTS.md', 'CLAUDE.md']);
    assert.ok(files.get(part).get('AGENTS.md').includes(guide));
    assert.match(files.get(part).get('CLAUDE.md'), /^@AGENTS\.md$/m);
  }
  // The one at the top says where to learn it, and not how.
  assert.ok(files.get('AGENTS.md').length < 3000);
  assert.ok(!/MOUNT\.md|EMOTES\.md/.test(Object.values(all(files)).join('')), 'a guide speaks of one that is gone');
});

test('opened again it is as it was, but for the guides of an older Lobby', async () => {
  const files = new Map();
  await opens(files);
  files.get('avatar').set('avatar.json', 'mine');
  files.get('mount').set('NOTES.md', 'softer springs');
  const before = all(files);
  await opens(files);
  assert.deepEqual(all(files), before);
  files.get('mount').set('AGENTS.md', '<!-- Written by lobby.ws and replaced. -->\n\n# An older guide');
  files.get('emotes').set('AGENTS.md', '# How I want my dances');
  files.set('CLAUDE.md', 'Speak German with me.');
  await opens(files);
  assert.deepEqual(all(files), { ...before, 'emotes/AGENTS.md': '# How I want my dances', 'CLAUDE.md': 'Speak German with me.' });
});

test('a folder from before is sorted: nothing is lost or written over, and what may be of either is left to the agent', async () => {
  const old = {
    'avatar.json': 'drawing', 'avatar.sculpt': 'figure', 'build.mjs': 'builder', 'avatar-status.txt': 'OK', 'preview-front.png': 'face',
    'mount.json': 'bike', 'ride.js': 'ride', 'mount-status.txt': 'OK', 'mount-side.png': 'side', 'emotes.js': 'wave',
  };
  const stays = { 'sculpt.mjs': 'whose?', 'paint.json': '[]', 'emotes-preview.png': 'my own picture' };
  const files = new Map(Object.entries({
    ...old, ...stays, 'AGENTS.md': '# Make a Lobby avatar\n\nAll in here.', 'CLAUDE.md': '# Make a Lobby avatar\n\nAll in here.',
    'MOUNT.md': '# Make a Lobby mount\n', 'EMOTES.md': '# Make Lobby emotes\n',
  }));
  files.set('mount', new Map([['ride.js', 'a newer ride']]));
  await opens(files);
  const now = all(files), at = (path) => (/mount|ride/.test(path) ? 'mount/' : path === 'emotes.js' ? 'emotes/' : 'avatar/') + path;
  for (const [path, text] of Object.entries(old)) {
    if (path === 'ride.js') assert.deepEqual([now['mount/ride.js'], now[path]], ['a newer ride', text]);
    else assert.deepEqual([now[at(path)], now[path]], [text, undefined], path);
  }
  for (const [path, text] of Object.entries(stays)) assert.equal(now[path], text, path);
  assert.deepEqual([now['MOUNT.md'], now['EMOTES.md']], [undefined, undefined]);
  assert.ok(now['AGENTS.md'].includes(rootGuide) && now['CLAUDE.md'].includes('@AGENTS.md'));
});

test('what somebody has written into a guide from before is kept, for those did not say that they are replaced', async () => {
  const notes = (guide) => `${guide}\n\n## MY OWN NOTES\n\nNever touch the hat.\n`;
  const old = { 'AGENTS.md': notes(avatarGuide), 'CLAUDE.md': `${notes(avatarGuide)}For Claude.`, 'MOUNT.md': notes(mountGuide), 'EMOTES.md': notes(emoteGuide) };
  const files = new Map(Object.entries({ ...old, 'avatar.json': 'drawing', 'MOUNT.before.md': 'one that is there' }));
  // And one that somebody has moved by hand.
  files.set('mount', new Map([['AGENTS.md', old['MOUNT.md']]]));
  await opens(files);
  const now = all(files);
  assert.deepEqual(['AGENTS.before.md', 'CLAUDE.before.md', 'MOUNT.before-2.md', 'EMOTES.before.md', 'mount/AGENTS.before.md'].map((path) => now[path]),
    [...Object.values(old), old['MOUNT.md']]);
  assert.equal(now['MOUNT.before.md'], 'one that is there');
  assert.ok(now['AGENTS.md'].includes(rootGuide) && now['mount/AGENTS.md'].includes(mountGuide) && !now['mount/AGENTS.md'].includes('MY OWN NOTES'));
  for (const said of ['AGENTS.before.md', 'NOTES.md']) assert.ok(rootGuide.includes(said), `the agent is not told of ${said}`);
  await opens(files);
  assert.deepEqual(all(files), now);
});

test('a guide from before stays where it is if it cannot be kept under another name', async () => {
  const files = new Map([['avatar.json', 'drawing'], ['AGENTS.md', `${avatarGuide}\nMY OWN NOTES`]]), top = handle(files), file = top.getFileHandle;
  top.getFileHandle = (path, options) => { if (path.includes('.before')) throw new DOMException('no', options?.create ? 'NoModificationAllowedError' : 'NotFoundError'); return file(path, options); };
  await assert.rejects(userFolder(new OpenedFolder(top)));
  assert.equal(files.get('AGENTS.md'), `${avatarGuide}\nMY OWN NOTES`);
});

test('what is saved at the top once the folder is sorted is noticed, until it is where it belongs', async () => {
  const files = new Map([['avatar.sculpt', 'figure']]), opened = await opens(files);
  assert.deepEqual(await misplaced(opened), {});
  for (const path of ['avatar.sculpt', 'ride.js', 'mount.json', 'sculpt.mjs']) files.set(path, 'by an agent of before');
  assert.deepEqual(await misplaced(opened), { avatar: ['avatar.sculpt'], mount: ['mount.json', 'ride.js'] });
  // Opened again it takes what it has none of, and goes on telling of the rest.
  assert.deepEqual(await misplaced(await opens(files)), { avatar: ['avatar.sculpt'] });
  assert.deepEqual([files.get('avatar').get('avatar.sculpt'), files.get('mount').get('ride.js')], ['figure', 'by an agent of before']);
  files.delete('avatar.sculpt');
  assert.deepEqual(await misplaced(opened), {});
});

test('a file that cannot be written where it belongs stays where it is', async () => {
  const files = new Map([['avatar.sculpt', 'figure']]), top = handle(files), folder = top.getDirectoryHandle;
  top.getDirectoryHandle = async (...asked) => ({ ...await folder(...asked), getFileHandle: async (_, options) => { throw new DOMException('no', options?.create ? 'NoModificationAllowedError' : 'NotFoundError'); } });
  await assert.rejects(userFolder(new OpenedFolder(top)));
  assert.equal(files.get('avatar.sculpt'), 'figure');
});

test('a folder of something else is refused, and not touched', async () => {
  const refused = async (files, why, name) => {
    const before = all(files);
    await assert.rejects(opens(files, name), why);
    assert.deepEqual(all(files), before);
  };
  await refused(new Map([['package.json', '{}'], ['AGENTS.md', '# My project']]), /empty folder/);
  // Somebody's own pictures, of the names that Lobby writes.
  await refused(new Map([['avatar', new Map([['avatar.json', '{}'], ['preview-front.png', 'mine']])]]), /pictures/);
  // One of the folders in it, in place of the whole.
  const files = new Map();
  await opens(files);
  files.get('avatar').set('avatar.json', '{}');
  for (const part of Object.keys(PARTS)) await refused(files.get(part), new RegExp(`folder that “${part}” is in`), part);
  // One that an agent began before anybody chose it.
  await opens(new Map([['avatar', new Map([['character.md', 'A heron'], ['sculpt.mjs', '']])]]));
});
