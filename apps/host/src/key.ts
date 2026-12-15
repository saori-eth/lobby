// The key file: the two secret seeds a host's identity comes from.
//
// The file has two lines:
//
//     root <64 hex digits>
//     device <64 hex digits>
//
// `root` is the seed of the person's identity, the same 32 bytes a page keeps for the same person, so
// that one person is one identity in a page and at a host. `device` is the seed of the key this host
// signs with from day to day. A host that keeps its device seed is the same peer after a restart, and
// takes over the session it had instead of being refused while the node still holds the old one.
//
// Whoever can read the file is the person. So it is kept at mode 0600 in a folder made at 0700, it is
// refused if its mode lets anybody else read or write it, and it is never read through a symbolic link.
// Nothing in this file prints or logs a seed, and no error it throws holds a byte of the file.

import { randomBytes } from 'node:crypto';
import { constants } from 'node:fs';
import type { Stats } from 'node:fs';
import { lstat, mkdir, open, unlink } from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';

import { Refusal, codeOf } from './errors.ts';

/** The two seeds of a key file, 32 bytes each. */
export interface Seeds {
  rootSeed: Uint8Array;
  deviceSeed: Uint8Array;
}

/** A key file that was read: where it is, what it holds, and whether this call made it. */
export interface KeyFile {
  path: string;
  seeds: Seeds;
  made: boolean;
}

/** The longest a key file is taken to be, in bytes. A key file as this program writes it has 142. */
const MAX_KEY_FILE_LEN = 1024;

/**
 * Where the key file is when `--key` does not say: `metaverse/host.key` in `$XDG_CONFIG_HOME`, or in
 * `~/.config` if that is not set or is not an absolute path.
 */
export function defaultKeyPath(env: Record<string, string | undefined>): string {
  const config = env.XDG_CONFIG_HOME;
  const base = config !== undefined && isAbsolute(config) ? config : join(env.HOME ?? homedir(), '.config');
  return join(base, 'metaverse', 'host.key');
}

/**
 * Reads the key file at `path`, and makes it first if nothing is there: two fresh random seeds, in a
 * file of mode 0600, in a folder that is made at mode 0700 if it has to be made.
 *
 * It throws a `Refusal` with status 2 if the file is a symbolic link, is not a plain file, can be read
 * or written by anybody but its owner, or does not hold the two lines of a key file.
 */
export async function loadKey(path: string): Promise<KeyFile> {
  if (await absent(path)) {
    const made = await makeKey(path);
    if (made !== undefined) return { path, seeds: made, made: true };
    // Somebody else made it in the same moment: theirs is the key.
  }
  return { path, seeds: await readKey(path), made: false };
}

/** Whether nothing lies at `path`. A link counts as something, wherever it points. */
async function absent(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return false;
  } catch (error) {
    if (codeOf(error) === 'ENOENT') return true;
    throw new Refusal(`the key file ${path} cannot be looked at (${codeOf(error)})`);
  }
}

/** Makes the key file at `path` with fresh seeds. `undefined` if a file was there after all. */
async function makeKey(path: string): Promise<Seeds | undefined> {
  const seeds: Seeds = { rootSeed: new Uint8Array(randomBytes(32)), deviceSeed: new Uint8Array(randomBytes(32)) };
  let file: FileHandle;
  try {
    await mkdir(dirname(path), { recursive: true, mode: 0o700 });
    // Only a new file is opened, and never through a link: what lies there already is not written over.
    file = await open(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  } catch (error) {
    if (codeOf(error) === 'EEXIST') return undefined;
    throw new Refusal(`the key file ${path} cannot be made (${codeOf(error)})`);
  }
  try {
    // The mode given to `open` is cut down by the process's umask and never widened; this sets it whole.
    await file.chmod(0o600);
    await file.writeFile(`root ${hex(seeds.rootSeed)}\ndevice ${hex(seeds.deviceSeed)}\n`);
    await file.sync();
  } catch (error) {
    await file.close().catch(() => {});
    // Half a key file would be refused as malformed for ever after.
    await unlink(path).catch(() => {});
    throw new Refusal(`the key file ${path} cannot be written (${codeOf(error)})`);
  }
  await file.close();
  return seeds;
}

/**
 * Reads the key file at `path`, which must be there. It throws a `Refusal` with status 2 for a file
 * that is not in order, as `loadKey` says.
 */
export async function readKey(path: string): Promise<Seeds> {
  let found: Stats;
  try {
    found = await lstat(path);
  } catch (error) {
    throw new Refusal(`the key file ${path} cannot be looked at (${codeOf(error)})`);
  }
  const linked = `the key file ${path} is a symbolic link, and a key file is not read through a link`;
  if (found.isSymbolicLink()) throw new Refusal(linked);
  if (!found.isFile()) throw new Refusal(`the key file ${path} is not a file`);

  let file: FileHandle;
  try {
    // The file may have been swapped for a link since it was looked at, and for a pipe, which would be
    // waited on for ever if the opening waited.
    file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (error) {
    if (codeOf(error) === 'ELOOP') throw new Refusal(linked);
    throw new Refusal(`the key file ${path} cannot be read (${codeOf(error)})`);
  }
  let bytes: Buffer;
  try {
    // What is checked is the file that was opened, not whatever lies at the path by now.
    const opened = await file.stat();
    if (!opened.isFile()) throw new Refusal(`the key file ${path} is not a file`);
    if ((opened.mode & 0o077) !== 0) {
      const mode = (opened.mode & 0o777).toString(8).padStart(4, '0');
      throw new Refusal(
        `the key file ${path} can be read or written by others (mode ${mode}): keep it at mode 0600 (chmod 600)`,
      );
    }
    bytes = Buffer.alloc(MAX_KEY_FILE_LEN + 1);
    let length = 0;
    while (length < bytes.length) {
      const { bytesRead } = await file.read(bytes, length, bytes.length - length, null);
      if (bytesRead === 0) break;
      length += bytesRead;
    }
    bytes = bytes.subarray(0, length);
  } catch (error) {
    if (error instanceof Refusal) throw error;
    throw new Refusal(`the key file ${path} cannot be read (${codeOf(error)})`);
  } finally {
    await file.close().catch(() => {});
  }
  return parseKey(path, bytes);
}

/** Reads the two lines of a key file. What it throws names the line that is wrong and never quotes it. */
function parseKey(path: string, bytes: Uint8Array): Seeds {
  const form = 'a key file has two lines, "root <64 hex digits>" and "device <64 hex digits>"';
  if (bytes.length > MAX_KEY_FILE_LEN) throw new Refusal(`${path} is not a key file: it is too long, and ${form}`);
  const lines = Buffer.from(bytes).toString('latin1').split('\n').map((line) => line.replace(/\r$/, ''));
  while (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
  if (lines.length !== 2) {
    throw new Refusal(`${path} is not a key file: it has ${lines.length} lines, and ${form}`);
  }
  const root = /^root ([0-9a-fA-F]{64})$/.exec(lines[0]);
  if (!root) throw new Refusal(`${path} is not a key file: its first line is not "root <64 hex digits>"`);
  const device = /^device ([0-9a-fA-F]{64})$/.exec(lines[1]);
  if (!device) throw new Refusal(`${path} is not a key file: its second line is not "device <64 hex digits>"`);
  return { rootSeed: unhex(root[1]), deviceSeed: unhex(device[1]) };
}

/** Bytes as lower-case hex digits. */
function hex(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('hex');
}

/** The bytes that hex digits spell, in an array of their own. */
function unhex(digits: string): Uint8Array {
  return new Uint8Array(Buffer.from(digits, 'hex'));
}
