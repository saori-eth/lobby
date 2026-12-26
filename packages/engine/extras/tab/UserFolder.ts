// What is in the folder that somebody opened for what they make of themselves (../../systems/ClientUserFolder): a folder
// for each thing, with a guide of its own for their coding agent, and at the top one that only says which to read.
//
//     AGENTS.md          which folder is for what (`rootGuide`)
//     avatar/            avatar.json, avatar.sculpt and what they are made of
//     mount/             mount.json and ride.js
//     emotes/            emotes.js
//     apartment/         nothing yet
//
// The guides are Lobby's, which they say at their top, and are brought up to date whenever the folder is opened. One that
// somebody wrote in place of Lobby's stays. The rest is written by whoever reads it (../../systems/ClientAvatars, ClientMounts, ClientEmotes).
//
// Up to release 1.63 all of it was at the top. Such a folder is sorted when it is opened: what Lobby reads goes where it
// belongs, and the guide has the agent bring the rest after it, for a sculpt.mjs may be of an avatar or of a mount. The
// guides from then did not say that they are replaced, so somebody may have written into them: they are kept under another
// name (`setAside`), for the agent to look through.
import { avatarGuide } from '../avatar/AvatarKit';
import { emoteGuide } from '../avatar/EmoteKit';
import { mountGuide } from '../avatar/MountGuide';
import type { OpenedFolder } from './TabFolder';

/** The things that have a folder, each by the name of it. */
export type Part = 'avatar' | 'mount' | 'emotes' | 'apartment';

export interface UserFolder {
  /** What the person called it. */
  name: string;
  top: OpenedFolder;
  parts: Record<Part, OpenedFolder>;
}

/** What Lobby reads in the folders, by which it belongs to. */
const taken: Partial<Record<Part, string[]>> = { avatar: ['avatar.json', 'avatar.sculpt'], mount: ['mount.json', 'ride.js'], emotes: ['emotes.js'] };

const WRITTEN = '<!-- Written by lobby.ws';
const NOTE = `${WRITTEN} and replaced when there is a newer one, so keep your own notes in NOTES.md. -->`;
const TITLE = '# A Lobby folder';
/** Whether it is a guide that Lobby wrote before they had the note, and that may have something of the person's in it since. */
const isBefore = (text: string) => ['# Make a Lobby avatar', '# Make a Lobby mount', '# Make Lobby emotes'].some((start) => text.startsWith(start));

export const rootGuide = `${TITLE}

What a person is, rides and does in Lobby (https://lobby.ws), as files that their coding agent makes with them. Each thing has a folder with a guide of its own.
**Read the guide of the thing they ask for before you do anything else**, and work in its folder:

| They ask for | Read first |
| --- | --- |
| an avatar: how they look | [avatar/AGENTS.md](avatar/AGENTS.md) |
| a mount: what they ride on the street | [mount/AGENTS.md](mount/AGENTS.md) |
| emotes: gestures and dances for their wheel | [emotes/AGENTS.md](emotes/AGENTS.md) |
| an apartment: where they live | [apartment/AGENTS.md](apartment/AGENTS.md) |

If they have not said which, ask them. One guide is enough: no folder needs anything of another. Read NOTES.md too, here and in that folder, if there is one: it has what the
person wants kept in mind.

Have them keep Lobby open with this folder chosen, in the tablet under User. It looks at each save, and answers in a file that the guide names.

Up to release 1.63 all of it was in here. If a sculpt.mjs, paint.json, character.md, pictures or the like still lie beside this file, find out whether they are of the avatar or of
the mount, and move them into that folder before you go on. Replace nothing that is there already.
A file such as AGENTS.before.md or MOUNT.before.md is a guide from then, kept in case somebody has written into it. Look for what is the person's own, carry that over into the
NOTES.md of the folder it is about, and go by the new guides for all else. Leave the file itself for the person to delete.`;

export const apartmentGuide = `# An apartment in Lobby

**There are no apartments yet.** This folder is kept for them, and Lobby reads nothing in it. Tell the person so, and do not make up files for it: nobody knows yet how they will be written.
This guide is replaced by the real one when the folder is opened in a Lobby that has them.

If they want a place of their own that others can visit today, that is a block, which has a folder of its own somewhere else: read https://lobby.ws/agent/SKILL.md.`;

const guides: Record<Part, string> = { avatar: avatarGuide, mount: mountGuide, emotes: emoteGuide, apartment: apartmentGuide };

const views = (name: string) => ['front', 'side', 'back'].map((view) => `${name}-${view}.png`);
/** What was at the top before: what is read, and what Lobby answered. Without `status` the pictures are somebody's own. */
const sorted: { part: Part; read: string[]; status: string; pictures: string[] }[] = [
  { part: 'avatar', read: [...taken.avatar!, 'build.mjs'], status: 'avatar-status.txt', pictures: views('preview') },
  { part: 'mount', read: taken.mount!, status: 'mount-status.txt', pictures: views('mount') },
  { part: 'emotes', read: taken.emotes!, status: 'emotes-status.txt', pictures: ['emotes-preview.png'] },
];

const textOf = async (folder: OpenedFolder, path: string): Promise<string | undefined> => {
  const read = await folder.read(path, Infinity);
  return 'bytes' in read ? new TextDecoder().decode(read.bytes) : undefined;
};

/** Has a guide from before go on under another name, such as AGENTS.before.md, and never over one that is there. */
async function setAside(folder: OpenedFolder, path: string): Promise<void> {
  const found = await folder.read(path, Infinity), name = path.replace(/\.md$/, '.before');
  if (!('bytes' in found)) throw new Error(`Cannot read ${path}.`);
  let to = `${name}.md`;
  for (let i = 2; await folder.look(to); i += 1) to = `${name}-${i}.md`;
  await folder.write(to, found.bytes);
  await folder.remove(path);
}

/** Writes a guide where there is none, or an older one of Lobby's, and has CLAUDE.md point to it. */
async function guide(folder: OpenedFolder, text: string): Promise<void> {
  for (const [path, wanted] of [['AGENTS.md', `${NOTE}\n\n${text}\n`], ['CLAUDE.md', `${NOTE}\n@AGENTS.md\n`]]) {
    const there = await textOf(folder, path), before = there !== undefined && isBefore(there);
    if (before) await setAside(folder, path);
    if (before || (there === undefined ? !(await folder.look(path)) : there !== wanted && there.startsWith(WRITTEN))) await folder.write(path, wanted);
  }
}

/** Moves what an earlier Lobby has left at the top to where it belongs. Nothing is written over, and nothing goes before it is there. */
async function sort(top: OpenedFolder, parts: UserFolder['parts']): Promise<void> {
  for (const { part, read, status, pictures } of sorted) {
    for (const path of (await top.look(status)) ? [...read, status, ...pictures] : read) {
      const found = await top.read(path, Infinity);
      if (!('bytes' in found) || await parts[part].look(path)) continue;
      await parts[part].write(path, found.bytes);
      await top.remove(path);
    }
  }
  // What these said is in the guides of the folders.
  for (const path of ['MOUNT.md', 'EMOTES.md']) if (isBefore(await textOf(top, path) ?? '')) await setAside(top, path);
}

/** Has a folder that somebody chose be as it should, or says why it cannot be the one. Nothing is touched in a folder that is of something else. */
export async function userFolder(top: OpenedFolder): Promise<UserFolder> {
  const said = await textOf(top, 'AGENTS.md') ?? '', noted = said.startsWith(WRITTEN);
  if (noted && !said.includes(`\n${TITLE}\n`)) throw new Error(`Choose the folder that \u201c${top.label}\u201d is in.`);
  const has = async (...paths: string[]) => (await Promise.all(paths.map((path) => top.look(path)))).some(Boolean);
  // The last is of somebody whose agent began before they chose a folder (../avatar/AvatarSteps).
  if (!noted && !(await top.empty()) && !(await has('avatar.json', 'avatar.sculpt', 'avatar/avatar.json', 'avatar/avatar.sculpt', 'avatar/character.md'))) {
    throw new Error('Choose an empty folder, or the one you have for Lobby.');
  }
  // Lobby writes pictures of these names, and would do so over somebody's own.
  if (!(await has('avatar/avatar-status.txt')) && await has(...views('avatar/preview'))) throw new Error('Choose a separate folder so your pictures stay intact.');
  const parts = { avatar: await top.folder('avatar'), mount: await top.folder('mount'), emotes: await top.folder('emotes'), apartment: await top.folder('apartment') };
  await sort(top, parts);
  await guide(top, rootGuide);
  for (const [part, text] of Object.entries(guides)) await guide(parts[part as Part], text);
  return { name: top.label, top, parts };
}

/** Which files lie at the top, where Lobby does not look, by the folder they belong in. An agent that began with a guide from before saves them there. */
export async function misplaced({ top }: UserFolder): Promise<Partial<Record<Part, string[]>>> {
  const found: Partial<Record<Part, string[]>> = {};
  for (const [part, paths] of Object.entries(taken)) {
    const there = await Promise.all(paths.map((path) => top.look(path))), left = paths.filter((_, i) => there[i]);
    if (left.length) found[part as Part] = left;
  }
  return found;
}
