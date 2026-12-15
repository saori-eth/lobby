// Puts the shipped WASM where the engine looks for it.
//
// The engine loads the client and the mesh rule from engine/wasm, which is built from the Rust crates by
// scripts/build-wasm.sh and is not in git. Who only hosts a block or looks at the page has no Rust. So a
// copy of what that script makes is in git, in engine/prebuilt (made by scripts/prebuilt.sh), and whoever
// is about to load the engine calls `readyWasm` first: the command `mv-host` and the page's vite config.
//
// This file is for Node. Nothing of the world imports it.

import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** The file in engine/wasm that says it is a copy, and of which prebuilt files. scripts/build-wasm.sh removes it. */
const MARK = 'prebuilt-mark';

/** The folder `name` beside this file. */
const beside = (name: string): string => fileURLToPath(new URL(name, import.meta.url));

/**
 * Makes sure that `wasm` holds the built WASM, from the shipped copy in `prebuilt` if need be:
 *
 * - It is not there, or empty: it becomes a copy, with a mark that says of which files.
 * - It is a copy of other prebuilt files than the ones there now, as after a git pull: it is replaced.
 * - It has no mark, so scripts/build-wasm.sh made it: it is left as it is, however old.
 *
 * Several processes may do this at the same moment, and each finds every file whole and from the same
 * copy when this returns.
 */
export function readyWasm(prebuilt: string = beside('prebuilt'), wasm: string = beside('wasm')): void {
  const there = existsSync(wasm) && readdirSync(wasm).length > 0;
  const mark = there ? markOf(wasm) : undefined;
  if (there && mark === undefined) return;

  const files = readdirSync(prebuilt).filter((file) => file.startsWith('mv_')).sort();
  const hash = createHash('sha256');
  for (const file of files) hash.update(file).update(readFileSync(join(prebuilt, file)));
  const copy = `a copy of engine/prebuilt: ${hash.digest('hex')}`;
  if (mark === copy) return;

  // Each file is put in place whole, and the mark last: until it is there another process does the same work again.
  const copyInto = (folder: string): void => {
    const own = (file: string): string => join(folder, `${file}.${process.pid}`);
    for (const file of files) {
      copyFileSync(join(prebuilt, file), own(file));
      renameSync(own(file), join(folder, file));
    }
    writeFileSync(own(MARK), `${copy}\n`);
    renameSync(own(MARK), join(folder, MARK));
  };
  if (there) return copyInto(wasm);

  // A folder that is not there yet appears at once with all that is in it, so nobody takes a part of it for a build.
  const made = `${wasm}-${process.pid}`;
  try {
    mkdirSync(made, { recursive: true });
    copyInto(made);
    renameSync(made, wasm);
  } catch (error) {
    rmSync(made, { recursive: true, force: true });
    // Another process was first, and its folder is as good.
    if (!existsSync(wasm)) throw error;
  }
}

/** What the mark in this folder says, or undefined if there is none. */
function markOf(folder: string): string | undefined {
  try {
    return readFileSync(join(folder, MARK), 'utf8').trim();
  } catch {
    return undefined;
  }
}
