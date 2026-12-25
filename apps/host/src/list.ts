// The list of blocks that `mv-host serve` hosts in one process (./serve.ts), and what each of them is given:
//
//     {
//       "rtc-bind": "192.0.2.7",
//       "rtc-public": "203.0.113.7",
//       "blocks": [
//         {
//           "name": "lamp", "owner": "<64 hex digits>", "folder": "blocks/lamp", "key": "keys/lamp.key", "port": 47710,
//           "near": [120, -40], "storage": 64, "traffic": 4096, "scripts": true
//         }
//       ]
//     }
//
// Beside `blocks` stands what all of them share: `world` (the world file), `reach` (a list of `<id>=<ws url>`),
// `rtc-bind` (`auto` if left out, or an address, whose port is then the one for HTTPS where 443 cannot be had),
// `rtc-public` and `files`. Each block is under the shared address by its name, `<address>/<name>/`.
//
// Of a block, `name`, `owner`, `folder` and `key` are needed. `name` is small letters, digits and hyphens. `owner` is the
// identity whose block it is, and the key file must be of that identity, so that nobody is given the ground, the storage
// and the traffic of somebody else by a file in the wrong place. An identity has one block. `port` is the UDP port of its
// visitors' links, and `storage` (MiB), `traffic` (MiB in a day of UTC) and `scripts` are its limits (./limits.ts): with
// `scripts` false its program runs at its visitors alone, and nothing of it here but the check of its outside. The rest is
// named, written and meant as the flags of `mv-host run` are, which read them: `near`, `corner`, `at`, `max-visitors`,
// `store`, `secrets`, `upload` and `control`.
//
// A path is taken from the folder the list lies in. A member that is none of these is refused: a limit that was misspelled
// would otherwise be no limit.

import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';

import type { NodeAddress } from '../../../packages/engine/extras/transport/Transport.ts';
import { MAX_FILES_URL_LEN, parseArgs, parseBind, thisMachine } from './args.ts';
import type { Bind, FilesCall, Machine, RunCall } from './args.ts';
import { Refusal, codeOf, messageOf } from './errors.ts';

/** One block of a list. */
export interface Listed {
  name: string;
  /** The identity it belongs to, 64 lower-case hex digits. */
  owner: string;
  /** What `mv-host run` would be called with for it. Where its socket is bound says `bindOf`. */
  call: RunCall;
  /** The UDP port of its visitors' links, or `undefined` for a free one. */
  port: number | undefined;
  /** The most it may keep, and the most it may send in a day, in bytes. `undefined` for no limit. */
  storage: number | undefined;
  traffic: number | undefined;
  /** All of its entry in one line: another one is another block. */
  written: string;
}

/** A list that was read. */
export interface List {
  /** The world file, or `undefined` for the repository's own. */
  world: string | undefined;
  reach: NodeAddress[];
  /** The address the blocks' sockets are bound at, and the port for HTTPS where 443 cannot be had. */
  bind: Bind | 'auto';
  /** The address that leads to all of their ports from outside, if the owner named one. */
  announce: string | undefined;
  files: FilesCall;
  /** All that the blocks share in one line. */
  shared: string;
  blocks: Listed[];
}

const SHARED = ['world', 'reach', 'rtc-bind', 'rtc-public', 'files', 'blocks'];
const OF_A_BLOCK = [
  'name', 'owner', 'folder', 'key', 'port', 'near', 'corner', 'at', 'max-visitors', 'store', 'secrets', 'upload', 'control', 'storage', 'traffic', 'scripts',
];

/** The members of `value`, which must be an object with none but those of `known`. */
function members(value: unknown, known: string[]): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Refusal('it is not an object');
  const strange = Object.keys(value).find((name) => !known.includes(name));
  if (strange !== undefined) throw new Refusal(`"${strange}" is none of ${known.map((name) => `"${name}"`).join(', ')}`);
  return { ...value };
}

/** A member that is text and not empty, or `undefined` if it was left out. */
function text(from: Record<string, unknown>, name: string): string | undefined {
  const value = from[name];
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || value === '') throw new Refusal(`"${name}" is text between quotes`);
  return value;
}

/** A member that is a number, or `undefined` if it was left out. */
function number(from: Record<string, unknown>, name: string): number | undefined {
  const value = from[name];
  if (value === undefined) return undefined;
  if (typeof value !== 'number') throw new Refusal(`"${name}" is a number`);
  return value;
}

/** A member that is a number of MiB, in bytes. */
function mebibytes(from: Record<string, unknown>, name: string): number | undefined {
  const value = number(from, name);
  if (value !== undefined && !(value > 0 && value * 1024 * 1024 <= Number.MAX_SAFE_INTEGER)) throw new Refusal(`"${name}" is a number of MiB, more than 0`);
  return value && Math.round(value * 1024 * 1024);
}

/** Does `work`, which reads a flag, and has what is wrong with it said of the member of its name. */
function asMember<T>(work: () => T): T {
  try {
    return work();
  } catch (error) {
    throw new Refusal(messageOf(error).replace(/--([a-z-]+)/g, '"$1"'));
  }
}

/** A call of `run` with these words, read as the command line is. */
const runCall = (words: string[], machine: Machine): RunCall => asMember(() => parseArgs(['run', ...words], machine) as RunCall);

/** Reads one entry of `blocks`. `from` is the folder of the list. */
function readBlock(entry: unknown, from: string, machine: Machine): Listed {
  const given = members(entry, OF_A_BLOCK);
  const needed = (name: string): string => {
    const value = text(given, name);
    if (value === undefined) throw new Refusal(`"${name}" is missing`);
    return value;
  };
  const name = needed('name');
  if (!/^[a-z0-9][a-z0-9-]{0,31}$/.test(name)) throw new Refusal('"name" is at most 32 small letters, digits and hyphens, and does not start with a hyphen');
  const owner = needed('owner').toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(owner)) throw new Refusal('"owner" is the 64 hex digits of an identity, as mv-host key prints it');
  const port = number(given, 'port');
  if (port !== undefined && !(Number.isInteger(port) && port >= 1 && port <= 65535)) throw new Refusal('"port" is a whole number from 1 to 65535');
  const { scripts = true } = given;
  if (typeof scripts !== 'boolean') throw new Refusal('"scripts" is true or false');

  const words = [resolve(from, needed('folder')), '--key', resolve(from, needed('key'))];
  for (const flag of ['store', 'secrets', 'control']) {
    const path = text(given, flag);
    if (path !== undefined) words.push(`--${flag}`, resolve(from, path));
  }
  for (const flag of ['near', 'corner', 'at']) {
    const point = given[flag];
    if (point === undefined) continue;
    if (!Array.isArray(point) || point.length !== 2 || !point.every((each) => typeof each === 'number')) throw new Refusal(`"${flag}" is written [x, z]`);
    words.push(`--${flag}`, point.join());
  }
  for (const flag of ['max-visitors', 'upload']) {
    const value = number(given, flag);
    if (value !== undefined) words.push(`--${flag}`, String(value));
  }
  if (!scripts) words.push('--no-host-half');
  return {
    name,
    owner,
    call: runCall(words, machine),
    port,
    storage: mebibytes(given, 'storage'),
    traffic: mebibytes(given, 'traffic'),
    written: JSON.stringify(given),
  };
}

/**
 * Reads the list at `path`. It throws a `Refusal` with status 2 that names the block for one that is not in order, whose
 * blocks are not told apart by their names, owners, folders, key files and ports, or that has none.
 */
export async function readList(path: string, machine: Machine = thisMachine()): Promise<List> {
  let written: string;
  try {
    written = await readFile(path, 'utf8');
  } catch (error) {
    throw new Refusal(`the list ${path} cannot be read (${codeOf(error)})`);
  }
  /** Does `work` on the part of the list that `where` names. */
  const within = <T>(where: string, work: () => T): T => {
    try {
      return work();
    } catch (error) {
      throw new Refusal(`the list ${path}${where}: ${messageOf(error)}`);
    }
  };
  const { blocks: entries, ...all } = within('', () => members(JSON.parse(written), SHARED));
  const from = dirname(resolve(path));

  const shared = within('', () => {
    const { reach = [] } = all;
    if (!Array.isArray(reach) || !reach.every((each) => typeof each === 'string')) throw new Refusal('"reach" is a list of "<id>=<ws url>"');
    const world = text(all, 'world');
    // They are read as the flags of `run` are, for a folder that does not matter.
    const call = runCall(['.', ...reach.flatMap((each: string) => ['--reach', each]), '--files', text(all, 'files') ?? 'auto'], machine);
    const bindText = text(all, 'rtc-bind') ?? 'auto';
    return {
      world: world === undefined ? undefined : resolve(from, world),
      reach: call.reach ?? [],
      bind: bindText === 'auto' ? ('auto' as const) : asMember(() => parseBind(bindText, machine)),
      announce: text(all, 'rtc-public'),
      files: call.files,
      shared: JSON.stringify(all),
    };
  });

  if (!Array.isArray(entries) || entries.length === 0) throw new Refusal(`the list ${path}: "blocks" is a list of at least one block`);
  const seen = new Set<string>();
  const blocks = entries.map((entry: unknown, index) => {
    const called = typeof entry === 'object' && entry !== null && 'name' in entry && typeof entry.name === 'string' ? ` (${entry.name.slice(0, 32)})` : '';
    return within(`, block ${index + 1}${called}`, () => {
      const block = readBlock(entry, from, machine);
      const { name, owner, port, call: { folder, key } } = block;
      for (const [member, value] of Object.entries({ name, owner, folder, key, port })) {
        if (value === undefined) continue;
        if (seen.has(`${member} ${value}`)) throw new Refusal(`another block of the list has the same "${member}"${member === 'owner' ? ', and an identity has one block' : ''}`);
        seen.add(`${member} ${value}`);
      }
      const { files, announce, bind } = shared;
      if (typeof files === 'object' && files.url.length + 1 + name.length > MAX_FILES_URL_LEN) {
        throw new Refusal(`the URL of "files" with its name is longer than ${MAX_FILES_URL_LEN} characters`);
      }
      if (announce !== undefined) {
        if (bind === 'auto' || port === undefined) throw new Refusal('with "rtc-public" the list needs an address as "rtc-bind", and every block a "port" that the address from outside leads to');
        runCall(['.', '--rtc-bind', bind.address.includes(':') ? `[${bind.address}]:${port}` : `${bind.address}:${port}`, '--rtc-public', announce], machine);
      }
      return block;
    });
  });
  return { ...shared, blocks };
}

/** What the host of a block of `list` is called with, once the address of `auto` is known. */
export function callOf(block: Listed, list: List, address: string): RunCall {
  return {
    ...block.call,
    world: list.world,
    ...(list.reach.length > 0 ? { reach: list.reach } : {}),
    rtcBind: { address, port: block.port },
    files: list.files,
    ...(list.announce === undefined ? {} : { announce: list.announce }),
  };
}
