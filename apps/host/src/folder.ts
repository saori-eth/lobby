// A block folder on this machine's file system, as a `FolderSource`.
//
// The rules are those of `apps/bot/src/folder.rs` (`plain_file`, `unlinked`, `read_file`), kept exactly:
//
//   * Every file read is a plain file that lies in the folder itself. A symbolic link is not followed,
//     whether it stands for the file or for a folder on the way to it, and wherever it points: a folder
//     made by somebody else could otherwise have its host serve any file the host can read.
//   * A pipe, a socket or a device is not opened, because opening one can wait for ever.
//   * No file is read beyond its limit and one byte, so a folder with a huge file in it costs no more
//     to refuse than any other, also when the file grows while it is read.
//   * The folder itself is the host's choice and may be reached through a link.
//
// The check is made just before the file is opened, so it holds for a folder as it lies there. Two
// things are added for a folder that changes between the check and the opening, and neither changes
// what a folder that lies still gives: the file is opened so that a link put in its place is not
// followed and a pipe put in its place is not waited on, and what was opened is looked at once more.
// What that does not cover is a folder on the way to the file: each is looked at and then walked through
// by its name, so a program that can write in the block folder, and swaps one of them for a link between
// the look and the opening, has the file behind the link read. Whoever can write in the folder can change
// what the host serves in any case, so this is the folder's owner to guard, and it is said here so that
// nobody takes these rules for a defence against a program on the same machine.
//
// A path is one the folder format accepts. One that is not (it is empty or absolute, has a part that is
// empty, `.` or `..`, or holds a `\`, a `:` or a zero byte) is not looked for at all, and is `unreadable`.

import { constants } from 'node:fs';
import type { Stats } from 'node:fs';
import { lstat, open } from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';
import { join } from 'node:path';

import { codeOf } from './errors.ts';
import type { FileRead, FolderSource, Look, Unusable } from './types.ts';

/** Thrown inside this file, and caught in it, for a file that cannot be used. */
class Unused extends Error {
  /** Why the file cannot be used. */
  readonly why: Unusable;

  constructor(why: Unusable) {
    super(why.kind);
    this.why = why;
  }
}

/** Why the system would not read a file, from the error it gave. */
function unreadable(error: unknown): Unused {
  if (error instanceof Unused) return error;
  switch (codeOf(error)) {
    case 'ENOENT':
      return new Unused({ kind: 'not-found' });
    case 'EISDIR':
      return new Unused({ kind: 'is-a-directory' });
    case 'ENOTDIR':
      return new Unused({ kind: 'not-a-directory' });
    case 'EACCES':
    case 'EPERM':
      return new Unused({ kind: 'permission-denied' });
    default:
      return new Unused({ kind: 'unreadable' });
  }
}

/** Whether `path` is one a scene file may name: see the head of this file. */
function withinFolder(path: string): boolean {
  if (path === '' || path.startsWith('/') || /[\\:\0]/.test(path)) return false;
  return path.split('/').every((part) => part !== '' && part !== '.' && part !== '..');
}

/** What the file system says of what lies at `path` itself, which must not be a symbolic link. */
async function unlinked(path: string): Promise<Stats> {
  let found: Stats;
  try {
    found = await lstat(path);
  } catch (error) {
    throw unreadable(error);
  }
  if (found.isSymbolicLink()) throw new Unused({ kind: 'link' });
  return found;
}

/**
 * What the file system says of the file at the path `file` within `dir`, if it is one that is read: a
 * plain file, in a folder that is a folder, and no symbolic link at any part of the path.
 */
async function plainFile(dir: string, file: string): Promise<Stats> {
  if (!withinFolder(file)) throw new Unused({ kind: 'unreadable' });
  const parts = file.split('/');
  const name = parts.pop() ?? '';
  let path = dir;
  for (const folder of parts) {
    path = join(path, folder);
    if (!(await unlinked(path)).isDirectory()) throw new Unused({ kind: 'not-a-directory' });
  }
  const found = await unlinked(join(path, name));
  if (found.isDirectory()) throw new Unused({ kind: 'is-a-directory' });
  if (!found.isFile()) throw new Unused({ kind: 'not-a-file' });
  return found;
}

/** How a file that was found looks. */
function lookOf(found: Stats): Look {
  return { modified: found.mtimeMs, length: found.size };
}

/** Reads the file at `path`, of at most `limit` bytes. */
async function readFile(path: string, limit: number): Promise<Uint8Array> {
  let file: FileHandle;
  try {
    file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (error) {
    // With `O_NOFOLLOW` this is what opening a link gives.
    throw codeOf(error) === 'ELOOP' ? new Unused({ kind: 'link' }) : unreadable(error);
  }
  try {
    const opened = await file.stat();
    if (opened.isDirectory()) throw new Unused({ kind: 'is-a-directory' });
    if (!opened.isFile()) throw new Unused({ kind: 'not-a-file' });
    if (opened.size > limit) throw new Unused({ kind: 'too-long', length: opened.size });
    // A file that grows while it is read is still not read beyond the limit and one byte.
    let bytes = new Uint8Array(Math.min(opened.size, limit) + 1);
    let length = 0;
    for (;;) {
      const { bytesRead } = await file.read(bytes, length, bytes.length - length, null);
      if (bytesRead === 0) break;
      length += bytesRead;
      if (length > limit) throw new Unused({ kind: 'too-long', length });
      if (length === bytes.length) {
        const longer = new Uint8Array(Math.min(bytes.length * 2, limit + 1));
        longer.set(bytes);
        bytes = longer;
      }
    }
    return bytes.slice(0, length);
  } catch (error) {
    throw unreadable(error);
  } finally {
    await file.close().catch(() => {});
  }
}

/**
 * The folder at `dir` as a source of a block's files, read with the rules at the head of this file.
 * `dir` is used as it is given each time a file is asked for, so a folder that is a link to another may
 * be pointed elsewhere while the host runs. Its `label` is `dir`.
 */
export function createFolderSource(dir: string): FolderSource {
  return {
    label: dir,

    async look(path: string): Promise<Look> {
      try {
        return lookOf(await plainFile(dir, path));
      } catch (error) {
        if (error instanceof Unused) return null;
        throw error;
      }
    },

    async read(path: string, limit: number): Promise<FileRead> {
      let look: Look = null;
      try {
        look = lookOf(await plainFile(dir, path));
        return { look, bytes: await readFile(join(dir, path), limit) };
      } catch (error) {
        if (error instanceof Unused) return { look, unusable: error.why };
        throw error;
      }
    },
  };
}
