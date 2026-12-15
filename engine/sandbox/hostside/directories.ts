// The directory a child stands in, and the ones that hosts which died without a word left behind.
//
// Every child of a host is started in a directory of its own, which is empty and which nobody may
// write into (./gate-thread.ts). The gate's thread removes it when the child is gone, and the host's
// process removes it in its `exit` handler (./ChildRun.ts). A host that is killed with no chance to
// run a handler removes nothing: its child is ended by the reaper, which then removes the directory
// (./reaper.mjs). What ends the reaper as well, such as a service manager that kills every process of
// a service at once, leaves the directory in the system's folder for temporary files.
//
// So a host that starts its first child clears up after the hosts before it (`clearUp`), and once
// more a little over LEFT_AFTER_MS later, since a host that is started again at once comes too early for
// what was left a moment ago. What it removes is a directory that
//
// - is named as a child's directory is, directly in the system's folder for temporary files,
// - is a directory of this user (not a link, and nobody else's),
// - was last changed more than LEFT_AFTER_MS ago: a host makes the directory and starts the child
//   in it in one breath, and a directory that young may be between the two,
// - is no process's working directory, as /proc tells it. Where /proc does not tell this very
//   process's working directory, nothing is removed at all: a directory a child stands in could not
//   be told from one that was left.
//
// and it is removed with `rmdir`, which removes an empty directory and nothing else. A child of
// another host that still runs is not disturbed: its directory is some process's working directory.

import { lstatSync, readdirSync, readlinkSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** How the directory of a child is named: this, and what the system adds to make the name new. */
export const DIRECTORY_PREFIX = 'mv-host-';
/** How long a child's directory must have stood unchanged before it can be one that was left behind. */
export const LEFT_AFTER_MS = 60_000;
/** How long after a directory that was left as this process began is old enough `clearUp` looks again, in milliseconds. */
export const LOOK_AGAIN_MS = 1_000;

/** The working directories of the processes that /proc tells them of. Null where it does not tell this process's own. */
function workingDirectories(proc: string): Set<string> | null {
  const found = new Set<string>();
  try {
    found.add(readlinkSync(`${proc}/${process.pid}/cwd`));
    for (const name of readdirSync(proc)) {
      if (!/^\d+$/.test(name)) continue;
      try { found.add(readlinkSync(`${proc}/${name}/cwd`)); } catch { /* another user's, or it ended meanwhile */ }
    }
  } catch {
    return null;
  }
  return found;
}

/**
 * Removes the directories that hosts of this user left behind (the top of this file) and gives
 * their paths. `proc` is where the system tells of its processes, `folder` where the directories
 * are made, `now` the time in milliseconds. It throws nothing: what cannot be read or removed stays.
 */
export function removeLeft(proc: string, folder: string = tmpdir(), now: number = Date.now()): string[] {
  const removed: string[] = [];
  let names: string[];
  try {
    names = readdirSync(folder).filter((name) => name.startsWith(DIRECTORY_PREFIX));
  } catch {
    return removed;
  }
  const user = process.getuid?.();
  const old = names.map((name) => join(folder, name)).filter((path) => {
    try {
      const found = lstatSync(path);
      return found.isDirectory() && found.uid === user && now - found.mtimeMs > LEFT_AFTER_MS;
    } catch {
      return false;
    }
  });
  if (old.length === 0) return removed;
  const stoodIn = workingDirectories(proc);
  if (stoodIn === null) return removed;
  for (const path of old) {
    if (stoodIn.has(path)) continue;
    try { rmdirSync(path); removed.push(path); } catch { /* not empty, or gone already */ }
  }
  return removed;
}

/**
 * Removes what hosts before this one left, now and once more when a directory that was left a moment
 * ago is old enough to be told from one in use. The second look keeps no process running.
 */
export function clearUp(proc: string, folder: string = tmpdir()): void {
  removeLeft(proc, folder);
  const again = setTimeout(() => removeLeft(proc, folder), LEFT_AFTER_MS + LOOK_AGAIN_MS);
  (again as { unref?: () => void }).unref?.();
}
