// The key file: the secrets a host's identity comes from. It is one of two kinds.
//
// The kind a host makes for itself has two lines:
//
//     root <64 hex digits>
//     device <64 hex digits>
//
// `root` is the seed of the person's identity, the same 32 bytes a page keeps for the same person, so
// that one person is one identity in a page and at a host. `device` is the seed of the key this host
// signs with from day to day. A host that keeps its device seed is the same peer after a restart, and
// takes over the session it had instead of being refused while the node still holds the old one.
//
// The kind a page makes (on the tablet's Block page) holds no root seed:
//
//     device <64 hex digits>
//     certificate <base64>
//
// The page signed the certificate with the person's root key, for the key `device` makes, until a day it
// names. The host acts for the person until then, and the root seed never leaves the page. Lines that
// begin with `#` say what the file is, and are not read.
//
// Whoever can read the file is the person. Keep it private with mode 0600 in a folder made at
// 0700 or with a Windows access control list. Refuse a symbolic link or a shared file.
// Nothing in this file prints or logs a seed, and no error it throws holds a byte of the file.

import { randomBytes } from 'node:crypto';
import { constants } from 'node:fs';
import type { Stats } from 'node:fs';
import { lstat, mkdir, open, unlink } from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { windowsAccess } from '../../../packages/engine/sandbox/hostside/windows.ts';
import { Refusal, codeOf } from './errors.ts';
import { userFolder } from './home.ts';

/** What a key file holds: the root seed and the device seed, 32 bytes each, or the device seed and a certificate a page made. */
export type Seeds = { rootSeed: Uint8Array; deviceSeed: Uint8Array } | { certificate: Uint8Array; deviceSeed: Uint8Array };

/** A key file that was read: where it is, what it holds, and whether this call made it. */
export interface KeyFile {
  path: string;
  seeds: Seeds;
  made: boolean;
}

/** The longest a key file is taken to be, in bytes. A key file as this program writes it has 142, and one a page makes some 7,500. */
const MAX_KEY_FILE_LEN = 16 * 1024;
/** The longest certificate a key file is taken to hold, in bytes: one is some 5,400. */
const MAX_CERTIFICATE_LEN = 8 * 1024;

/**
 * Where the key file is when `--key` does not say: `metaverse/host.key` in `$XDG_CONFIG_HOME`, or in
 * `~/.config` if that is not set or is not an absolute path. It throws a `Refusal` for a user without a home.
 */
export function defaultKeyPath(env: Record<string, string | undefined>, home?: () => string | undefined): string {
  const base = userFolder(env, 'XDG_CONFIG_HOME', '.config', home);
  if (base === undefined) throw new Refusal('this user has no home folder to keep the key in. Name the key file with --key, or set XDG_CONFIG_HOME');
  return join(base, 'metaverse', 'host.key');
}

/**
 * Reads the key file at `path`, and makes it first if nothing is there: two fresh random seeds, in a
 * file of mode 0600, in a folder that is made at mode 0700 if it has to be made.
 *
 * It throws a `Refusal` with status 2 if the file is a symbolic link, is not a plain file, can be read
 * or written by anybody but its owner, or does not hold the two lines of a key file; and with `makes` false
 * if nothing is there.
 */
export async function loadKey(path: string, makes = true): Promise<KeyFile> {
  if (await absent(path)) {
    if (!makes) throw new Refusal(`the key file ${path} is not there. mv-host key --key ${path} makes one and prints its identity`);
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
  const seeds = { rootSeed: new Uint8Array(randomBytes(32)), deviceSeed: new Uint8Array(randomBytes(32)) };
  const contents = `root ${hex(seeds.rootSeed)}\ndevice ${hex(seeds.deviceSeed)}\n`;
  let file: FileHandle;
  try {
    await mkdir(dirname(path), { recursive: true, mode: 0o700 });
    // Only a new file is opened, and never through a link: what lies there already is not written over.
    if (process.platform === 'win32') {
      windowsAccess(path, 'create', contents);
      return seeds;
    }
    file = await open(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  } catch (error) {
    if (codeOf(error) === 'EEXIST') return undefined;
    if (process.platform === 'win32') throw new Refusal(`the key file ${path} could not be created privately. Check NTFS permissions and Windows PowerShell.`);
    throw new Refusal(`the key file ${path} cannot be made (${codeOf(error)})`);
  }
  try {
    // The mode given to `open` is cut down by the process's umask and never widened; this sets it whole.
    await file.chmod(0o600);
    await file.writeFile(contents);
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
    if (process.platform === 'win32') {
      if (opened.ino !== found.ino || opened.dev !== found.dev) throw new Refusal(linked);
      try { windowsAccess(path, 'check'); } catch {
        throw new Refusal(`the key file ${path} needs private NTFS permissions for its owner and Windows PowerShell to check them`);
      }
    } else if ((opened.mode & 0o077) !== 0) {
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
  const form = 'a key file has two lines, "root <64 hex digits>" and "device <64 hex digits>", or a page\'s "device <64 hex digits>" and "certificate <base64>"';
  if (bytes.length > MAX_KEY_FILE_LEN) throw new Refusal(`${path} is not a key file: it is too long, and ${form}`);
  const lines = Buffer.from(bytes).toString('latin1').split('\n').map((line) => line.replace(/\r$/, '')).filter((line) => !line.startsWith('#'));
  while (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
  if (lines.length !== 2) {
    throw new Refusal(`${path} is not a key file: it has ${lines.length} lines, and ${form}`);
  }
  if (lines[1].startsWith('certificate')) {
    const device = /^device ([0-9a-fA-F]{64})$/.exec(lines[0]);
    if (!device) throw new Refusal(`${path} is not a key file: its first line is not "device <64 hex digits>"`);
    const certificate = /^certificate ([A-Za-z0-9+/]+={0,2})$/.exec(lines[1]);
    const bytes = certificate ? new Uint8Array(Buffer.from(certificate[1], 'base64')) : undefined;
    if (!bytes || bytes.length === 0 || bytes.length > MAX_CERTIFICATE_LEN) {
      throw new Refusal(`${path} is not a key file: its second line is not "certificate <base64>"`);
    }
    return { deviceSeed: unhex(device[1]), certificate: bytes };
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
