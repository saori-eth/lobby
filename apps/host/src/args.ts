// The command line of `mv-host`, read: which command, and what its flags say. Nothing is done here and
// nothing outside the process is touched, except that the addresses of this machine's interfaces are
// asked for once, to hold `--rtc-bind` to one of them.
//
// A call that cannot be read is refused with one sentence, and the process exits with status 2.

import { isIP } from 'node:net';
import { networkInterfaces } from 'node:os';

import { Refusal } from './errors.ts';
import type { Box } from './types.ts';

/** What `mv-host --help` prints, and what a call that is refused is followed by. */
export const USAGE: string = `\
mv-host: a block's host. It serves one folder as one block of the world.

USAGE:
    mv-host run <folder> --node <id>@<ws url> [--node ...] --box <x,z,width,depth,height>
                [--at <x,z>] [--max-visitors <n>] [--key <file>] [--rtc-bind <address>[:<port>]]
                [--upload <KiB/s>] [--check <path of mv-bot> | --no-check] [--json] [--control <path>]
    mv-host validate <folder> [--check <path of mv-bot>]
    mv-host validate --api [--check <path of mv-bot>]
    mv-host reload <folder> [--control <path>]
    mv-host logs <folder> [-n <count>] [-f] [--json] [--control <path>]
    mv-host status <folder> [--json] [--control <path>]
    mv-host key [--key <file>]

COMMANDS:
    run          Claim the box and serve the folder in it until told to stop. Exits with 0 after
                 Ctrl-C or a terminate signal, 2 for a call, key file or bind address that is not
                 in order, 3 when another host with the same key took its place, 4 when the host
                 itself broke.
    validate     Build and check a block folder as a visitor would, as mv-bot validate does (it
                 runs it): exits with 0 if every entity is ok, 1 if one is not, 2 if the folder
                 does not load. With --api it prints the contract a module is written against.
    reload       The host that runs for the folder reads it now. Prints what came of it and
                 exits with 0 if the folder is in force, 1 if it is not, 3 if no host runs.
    logs         The last events of the host that runs for the folder. Exits with 3 if none runs.
    status       What the host that runs for the folder is doing. Exits with 3 if none runs.
    key          Makes the key file if it is not there, and prints the identity and the device
                 key it gives. It never prints a seed.

OPTIONS:
    --node <id>@<ws url>     A node of the world: its 64 hex digit name, an @, and its address,
                             ws://host:port or wss://host. Give every node of the world: the list
                             decides which node the block is claimed at.
    --box <x,z,width,depth,height>
                             The box to claim, in whole metres: the corner with the lowest x and
                             z, how far it runs along x and along z, and how high it stands. It
                             must lie inside one 64 m cell, 2 m from the cell's edges.
    --at <x,z>               Where the host stands, in metres: a place in the box [default: its
                             middle]
    --max-visitors <n>       The most visitors the host says it will serve [default: 16]
    --key <file>             The key file [default: $XDG_CONFIG_HOME/metaverse/host.key, or
                             ~/.config/metaverse/host.key]
    --rtc-bind <address>[:<port>]
                             Where the one UDP socket for the links to visitors is bound: an
                             address of one of this machine's interfaces, never every interface at
                             once. Without a port the host takes a free one [default: 127.0.0.1]
    --upload <KiB/s>         The most the host sends of its content, in KiB a second
    --check <path of mv-bot> The mv-bot whose validate checks the folder before it is served
                             [default: $MV_BOT, or the mv-bot found on PATH]
    --no-check               Serve the folder without building it first
    --json                   Print one JSON object a line instead of text
    --control <path>         The control socket, if it is not at its usual place,
                             $XDG_RUNTIME_DIR/mv-host/<name made from the folder>.sock
    -n <count>               How many of the last events logs prints [default: 50]
    -f                       logs goes on printing events as they happen
`;

/** A node of the world: its name as 64 lower-case hex digits, and the address of its WebSocket. */
export interface NodeAddress {
  id: string;
  url: string;
}

/**
 * Where the UDP socket for peer links is bound: the address of one interface, written in its shortest
 * form, and the port, or `undefined` for a free one the host takes.
 */
export interface Bind {
  address: string;
  port: number | undefined;
}

/**
 * Which `mv-bot` checks the folder. `find`: the one `$MV_BOT` names, or else the one on `PATH`. `path`:
 * the one at `path`. `none`: the folder is served without the check.
 */
export type CheckChoice = { kind: 'find' } | { kind: 'path'; path: string } | { kind: 'none' };

/** `mv-host run`: every flag as it was given, or its default. */
export interface RunCall {
  command: 'run';
  /** The folder as written on the command line. */
  folder: string;
  /** The nodes in the order given, each once. */
  nodes: NodeAddress[];
  box: Box;
  /** Where the host stands, as `[x, z]` in metres. */
  at: [x: number, z: number];
  maxVisitors: number;
  /** The key file, or `undefined` for the default one. */
  key: string | undefined;
  rtcBind: Bind;
  /** `--upload` in bytes a second, or `undefined` if it was not given. */
  uploadBytesPerSecond: number | undefined;
  check: CheckChoice;
  json: boolean;
  /** The control socket's path, or `undefined` for the usual one. */
  control: string | undefined;
}

/** `mv-host validate`: a folder to check, or `api` to print the contract; never both. */
export interface ValidateCall {
  command: 'validate';
  folder: string | undefined;
  api: boolean;
  /** Only `find` or `path`: validate without a check is nothing. */
  check: CheckChoice;
}

/** `mv-host reload`. One of `folder` and `control` is given, or both. */
export interface ReloadCall {
  command: 'reload';
  folder: string | undefined;
  control: string | undefined;
}

/** `mv-host logs`. One of `folder` and `control` is given, or both. */
export interface LogsCall {
  command: 'logs';
  folder: string | undefined;
  control: string | undefined;
  /** How many of the last events to print first. */
  count: number;
  follow: boolean;
  json: boolean;
}

/** `mv-host status`. One of `folder` and `control` is given, or both. */
export interface StatusCall {
  command: 'status';
  folder: string | undefined;
  control: string | undefined;
  json: boolean;
}

/** `mv-host key`. */
export interface KeyCall {
  command: 'key';
  /** The key file, or `undefined` for the default one. */
  key: string | undefined;
}

/** `mv-host --help`, or `-h` anywhere in a call. */
export interface HelpCall {
  command: 'help';
}

/** A command line that was read. */
export type Call = RunCall | ValidateCall | ReloadCall | LogsCall | StatusCall | KeyCall | HelpCall;

/** What the reading of a command line needs to know of the machine it runs on. */
export interface Machine {
  /** The address of every interface, in any spelling. */
  addresses: string[];
}

/** This machine, as the system describes it now. */
export function thisMachine(): Machine {
  const addresses: string[] = [];
  for (const list of Object.values(networkInterfaces())) {
    for (const each of list ?? []) addresses.push(each.address);
  }
  return { addresses };
}

/** The side of a cell of the world's grid, in metres (`mv_proto::CELL_SIZE_M`). */
const CELL_SIZE_M = 64;
/** How far a block stays from each edge of its cell, in metres (`mv_proto::BLOCK_MARGIN_M`). */
const BLOCK_MARGIN_M = 2;
/** The tallest a block may be, in metres (`mv_proto::BLOCK_MAX_HEIGHT_M`). */
const BLOCK_MAX_HEIGHT_M = 64;
/** The most nodes a world's list holds: a node is counted in 16 bits. */
const MAX_NODES = 65535;

/** How a flag is written: `value` takes the next word, `switch` takes none, `repeat` may come again. */
type FlagKind = 'value' | 'switch' | 'repeat';

/** The words of one command, sorted: what is not a flag, and what each flag was given. */
interface Sorted {
  help: boolean;
  plain: string[];
  values: Map<string, string[]>;
}

/** Sorts the words after a command by the flags the command has. */
function sort(words: string[], flags: Record<string, FlagKind>): Sorted {
  const sorted: Sorted = { help: false, plain: [], values: new Map() };
  for (let at = 0; at < words.length; at++) {
    const word = words[at];
    if (word === '-h' || word === '--help') {
      sorted.help = true;
      continue;
    }
    if (!word.startsWith('-') || word === '-') {
      sorted.plain.push(word);
      continue;
    }
    const kind: FlagKind | undefined = Object.keys(flags).includes(word) ? flags[word] : undefined;
    if (kind === undefined) throw new Refusal(`unknown argument ${word}`);
    const given = sorted.values.get(word);
    if (given !== undefined && kind !== 'repeat') throw new Refusal(`${word} is given twice`);
    if (kind === 'switch') {
      sorted.values.set(word, []);
      continue;
    }
    at += 1;
    if (at >= words.length) throw new Refusal(`${word} needs a value`);
    sorted.values.set(word, [...(given ?? []), words[at]]);
  }
  return sorted;
}

/** The one value of a flag that takes one, or `undefined` if the flag was not given. */
function value(sorted: Sorted, flag: string): string | undefined {
  return sorted.values.get(flag)?.[0];
}

/** A path given to `flag`, which must not be empty. */
function pathOf(sorted: Sorted, flag: string): string | undefined {
  const path = value(sorted, flag);
  if (path === '') throw new Refusal(`${flag} must not be empty`);
  return path;
}

/** The one folder of a command, if it was given. More than one word that is no flag is refused. */
function folderOf(sorted: Sorted): string | undefined {
  if (sorted.plain.length > 1) throw new Refusal(`unexpected argument ${sorted.plain[1]}`);
  if (sorted.plain[0] === '') throw new Refusal("a folder's path must not be empty");
  return sorted.plain[0];
}

/** A whole number written in digits, with a minus sign or none; `undefined` for anything else. */
function wholeNumber(text: string): number | undefined {
  const trimmed = text.trim();
  if (!/^-?\d{1,15}$/.test(trimmed)) return undefined;
  // Adding 0 makes the `-0` that "-0" reads as a plain 0.
  return Number(trimmed) + 0;
}

/** A number written in decimal; `undefined` for anything else, and for one that is not finite. */
function decimal(text: string): number | undefined {
  const trimmed = text.trim();
  if (!/^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(trimmed)) return undefined;
  const number = Number(trimmed);
  return Number.isFinite(number) ? number : undefined;
}

/** Reads `--box`, and refuses a box no block may have, by the rules of `mv_proto::BlockBounds::check`. */
function parseBox(text: string): Box {
  const form = '--box is written x,z,width,depth,height in whole metres';
  const numbers = text.split(',').map(wholeNumber);
  if (numbers.length !== 5) throw new Refusal(form);
  const [x, z, width, depth, height] = numbers;
  if (x === undefined || z === undefined || width === undefined || depth === undefined || height === undefined) {
    throw new Refusal(form);
  }
  const fitsCorner = (corner: number): boolean => corner >= -2147483648 && corner <= 2147483647;
  const fitsSide = (side: number): boolean => side >= 0 && side <= 65535;
  if (!fitsCorner(x) || !fitsCorner(z) || !fitsSide(width) || !fitsSide(depth) || !fitsSide(height)) {
    throw new Refusal(form);
  }
  if (width === 0 || depth === 0 || height === 0) {
    throw new Refusal('--box: a block must be at least a metre each way');
  }
  if (height > BLOCK_MAX_HEIGHT_M) throw new Refusal(`--box: a block may be at most ${BLOCK_MAX_HEIGHT_M} m tall`);
  for (const [corner, side] of [[x, width], [z, depth]]) {
    // Where the box starts and ends, counted from the lowest edge of the cell its corner is in.
    const start = corner - Math.floor(corner / CELL_SIZE_M) * CELL_SIZE_M;
    if (start < BLOCK_MARGIN_M || start + side > CELL_SIZE_M - BLOCK_MARGIN_M) {
      throw new Refusal(`--box: a block must stay ${BLOCK_MARGIN_M} m inside one cell`);
    }
  }
  return [x, z, width, depth, height];
}

/**
 * Reads `--at`: a place in `box`, its edges included. A host stands in its own block, and a place that
 * is not in the box is refused, which also refuses every number too large to be a place at all: a pose is
 * sent as 32-bit numbers, and one that does not fit them is none.
 */
function parsePoint(text: string, box: Box): [number, number] {
  const numbers = text.split(',').map(decimal);
  const [x, z] = numbers;
  if (numbers.length !== 2 || x === undefined || z === undefined) {
    throw new Refusal('--at is written x,z in metres');
  }
  const [cornerX, cornerZ, width, depth] = box;
  if (x < cornerX || x > cornerX + width || z < cornerZ || z > cornerZ + depth) {
    throw new Refusal(`--at: a host stands in its own block, and that place is not in the box ${box.join(',')}`);
  }
  return [x, z];
}

/** A URL read, or `undefined` if the text is not one. */
function parseUrl(text: string): URL | undefined {
  try {
    return new URL(text);
  } catch {
    return undefined;
  }
}

/** Reads one `--node`. */
function parseNode(text: string): NodeAddress {
  const cut = text.indexOf('@');
  if (cut < 0) throw new Refusal('--node is written <64 hex digits>@<ws url>');
  const [id, url] = [text.slice(0, cut), text.slice(cut + 1)];
  if (!/^[0-9a-fA-F]{64}$/.test(id)) throw new Refusal("--node: a node's name is 64 hex digits");
  if (!url.startsWith('ws://') && !url.startsWith('wss://')) {
    throw new Refusal("--node: a node's address starts with ws:// or wss://");
  }
  if (parseUrl(url)?.hostname === undefined || parseUrl(url)?.hostname === '') {
    throw new Refusal(`--node: ${url} is not an address`);
  }
  return { id: id.toLowerCase(), url };
}

/**
 * An address in the one spelling this file compares addresses in: an IPv4 address with no zeros before
 * its numbers, an IPv6 address in lower case with its longest run of zeros left out. `undefined` for
 * what is not an address, and for an IPv6 address that names an interface after a `%`.
 */
function oneSpelling(address: string): string | undefined {
  const version = isIP(address);
  if (version === 4) return address.split('.').map(Number).join('.');
  if (version !== 6) return undefined;
  return parseUrl(`http://[${address}]/`)?.hostname.slice(1, -1);
}

/**
 * Reads `--rtc-bind`: an address of one of `machine`'s interfaces, with a port or without. An IPv6
 * address with a port is written `[address]:port`. An address that stands for every interface
 * (`0.0.0.0`, `::`) and an empty value are refused, and so is every address the machine does not have:
 * a host's socket for its visitors is never bound wider than the one address its owner chose.
 */
export function parseBind(text: string, machine: Machine): Bind {
  if (text.trim() === '') {
    throw new Refusal("--rtc-bind must not be empty: give an address of one of this machine's interfaces");
  }
  let address = text;
  let portText: string | undefined;
  const bracketed = /^\[([^\]]*)\](?::(.*))?$/.exec(text);
  if (bracketed) {
    [address, portText] = [bracketed[1], bracketed[2]];
  } else if (text.split(':').length === 2) {
    [address, portText] = text.split(':');
  }
  const spelled = oneSpelling(address);
  // Brackets are how an IPv6 address is told from its port, and are not written around anything else.
  if (spelled === undefined || (bracketed && isIP(address) !== 6)) {
    throw new Refusal(`--rtc-bind: ${text} is not an address (write 127.0.0.1, 127.0.0.1:47700 or [::1]:47700)`);
  }
  let port: number | undefined;
  if (portText !== undefined) {
    port = /^\d{1,5}$/.test(portText) ? Number(portText) : undefined;
    if (port === undefined || port > 65535) {
      throw new Refusal('--rtc-bind: the port must be a whole number from 0 to 65535');
    }
  }
  if (spelled === '0.0.0.0' || spelled === '::' || spelled === '::ffff:0:0') {
    throw new Refusal(`--rtc-bind: ${address} is every interface at once, and a host binds one address`);
  }
  const own = machine.addresses.map(oneSpelling);
  if (!own.includes(spelled)) {
    throw new Refusal(`--rtc-bind: ${address} is not an address of one of this machine's interfaces`);
  }
  // Port 0 asks the system to choose, as leaving the port out does.
  return { address: spelled, port: port === 0 ? undefined : port };
}

/** Reads `--check` and `--no-check`. */
function parseCheck(sorted: Sorted): CheckChoice {
  const path = pathOf(sorted, '--check');
  if (sorted.values.has('--no-check')) {
    if (path !== undefined) throw new Refusal('--check and --no-check cannot both be given');
    return { kind: 'none' };
  }
  return path === undefined ? { kind: 'find' } : { kind: 'path', path };
}

/** Reads the words after `run`. */
function parseRun(sorted: Sorted, machine: Machine): RunCall {
  const folder = folderOf(sorted);
  if (folder === undefined) throw new Refusal('run needs a folder');

  const nodes: NodeAddress[] = [];
  for (const text of sorted.values.get('--node') ?? []) {
    const node = parseNode(text);
    if (nodes.some((each) => each.id === node.id)) throw new Refusal(`--node: the node ${node.id} is given twice`);
    nodes.push(node);
  }
  if (nodes.length === 0) throw new Refusal('at least one --node is needed');
  if (nodes.length > MAX_NODES) throw new Refusal('too many nodes');

  const boxText = value(sorted, '--box');
  if (boxText === undefined) throw new Refusal('--box is needed');
  const box = parseBox(boxText);

  const atText = value(sorted, '--at');
  const at: [number, number] = atText === undefined ? [box[0] + box[2] / 2, box[1] + box[3] / 2] : parsePoint(atText, box);

  let maxVisitors = 16;
  const visitorsText = value(sorted, '--max-visitors');
  if (visitorsText !== undefined) {
    const count = /^\d{1,5}$/.test(visitorsText) ? Number(visitorsText) : undefined;
    if (count === undefined || count > 65535) {
      throw new Refusal('--max-visitors must be a whole number from 0 to 65535');
    }
    maxVisitors = count;
  }

  let uploadBytesPerSecond: number | undefined;
  const uploadText = value(sorted, '--upload');
  if (uploadText !== undefined) {
    const rate = decimal(uploadText);
    if (rate === undefined || !(rate > 0) || rate * 1024 > Number.MAX_SAFE_INTEGER) {
      throw new Refusal('--upload must be a number of KiB a second, more than 0');
    }
    uploadBytesPerSecond = Math.max(1, Math.round(rate * 1024));
  }

  return {
    command: 'run',
    folder,
    nodes,
    box,
    at,
    maxVisitors,
    key: pathOf(sorted, '--key'),
    rtcBind: parseBind(value(sorted, '--rtc-bind') ?? '127.0.0.1', machine),
    uploadBytesPerSecond,
    check: parseCheck(sorted),
    json: sorted.values.has('--json'),
    control: pathOf(sorted, '--control'),
  };
}

/** The folder and the control socket of a command that speaks to a running host: one of them is needed. */
function target(command: string, sorted: Sorted): { folder: string | undefined; control: string | undefined } {
  const [folder, control] = [folderOf(sorted), pathOf(sorted, '--control')];
  if (folder === undefined && control === undefined) {
    throw new Refusal(`${command} needs a folder, or --control <path>`);
  }
  return { folder, control };
}

/**
 * Reads a command line, given without the program's name. `machine` is asked which addresses
 * `--rtc-bind` may name; without it, this machine is.
 *
 * A call that cannot be read throws a `Refusal` with status 2 whose message says what is wrong with it.
 * A flag that takes a value takes the next word whatever it looks like, so a negative number is written
 * as it is: `--box -62,2,10,10,10`. No flag may be given twice, except `--node`.
 */
export function parseArgs(words: string[], machine?: Machine): Call {
  const [command, ...rest] = words;
  if (command === undefined) throw new Refusal('no command was given');
  if (command === '-h' || command === '--help' || command === 'help') return { command: 'help' };

  switch (command) {
    case 'run': {
      const sorted = sort(rest, {
        '--node': 'repeat', '--box': 'value', '--at': 'value', '--max-visitors': 'value', '--key': 'value',
        '--rtc-bind': 'value', '--upload': 'value', '--check': 'value', '--no-check': 'switch',
        '--json': 'switch', '--control': 'value',
      });
      return sorted.help ? { command: 'help' } : parseRun(sorted, machine ?? thisMachine());
    }
    case 'validate': {
      const sorted = sort(rest, { '--api': 'switch', '--check': 'value' });
      if (sorted.help) return { command: 'help' };
      const [folder, api] = [folderOf(sorted), sorted.values.has('--api')];
      if (folder === undefined && !api) throw new Refusal('validate needs a folder, or --api');
      if (folder !== undefined && api) throw new Refusal('validate takes a folder or --api, not both');
      return { command: 'validate', folder, api, check: parseCheck(sorted) };
    }
    case 'reload': {
      const sorted = sort(rest, { '--control': 'value' });
      return sorted.help ? { command: 'help' } : { command: 'reload', ...target('reload', sorted) };
    }
    case 'logs': {
      const sorted = sort(rest, { '-n': 'value', '-f': 'switch', '--json': 'switch', '--control': 'value' });
      if (sorted.help) return { command: 'help' };
      const countText = value(sorted, '-n');
      const count = countText === undefined ? 50 : /^\d{1,9}$/.test(countText) ? Number(countText) : undefined;
      if (count === undefined) throw new Refusal('-n must be a whole number, 0 or more');
      return {
        command: 'logs',
        ...target('logs', sorted),
        count,
        follow: sorted.values.has('-f'),
        json: sorted.values.has('--json'),
      };
    }
    case 'status': {
      const sorted = sort(rest, { '--json': 'switch', '--control': 'value' });
      if (sorted.help) return { command: 'help' };
      return { command: 'status', ...target('status', sorted), json: sorted.values.has('--json') };
    }
    case 'key': {
      const sorted = sort(rest, { '--key': 'value' });
      if (sorted.help) return { command: 'help' };
      if (sorted.plain.length > 0) throw new Refusal(`unexpected argument ${sorted.plain[0]}`);
      return { command: 'key', key: pathOf(sorted, '--key') };
    }
    default:
      throw new Refusal(`unknown command ${command}`);
  }
}
