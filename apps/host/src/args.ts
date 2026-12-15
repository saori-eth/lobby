// The command line of `mv-host`, read: which command, and what its flags say, and the two rules of where a
// block may stand that need the folder's own word on its size. Nothing is done here and nothing outside the
// process is touched, except that the addresses of this machine's interfaces are asked for once, to hold
// `--rtc-bind` to one of them.
//
// A call that cannot be read is refused with one sentence, and the process exits with status 2.

import { isIP } from 'node:net';
import { networkInterfaces } from 'node:os';

import { BLOCK_MARGIN_M, CELL_SIZE_M } from '../../../engine/host/place.ts';

import { Refusal } from './errors.ts';
import type { Box } from './types.ts';

/** What `mv-host --help` prints, and what a call that is refused is followed by. */
export const USAGE: string = `\
mv-host: a block's host. It serves one folder as one block of the world.

USAGE:
    mv-host run <folder> [--near <x,z> | --corner <x,z> [--at <x,z>]]
                [--world <file> | --node <id>@<ws url> ...] [--rtc-bind auto | <address>[:<port>]] [--hide-ip]
                [--max-visitors <n>] [--key <file>] [--upload <KiB/s>] [--no-host-half] [--json] [--control <path>]
    mv-host validate <folder>
    mv-host --api
    mv-host reload <folder> [--control <path>]
    mv-host logs <folder> [-n <count>] [-f] [--json] [--control <path>]
    mv-host status <folder> [--json] [--control <path>]
    mv-host key [--key <file>]

THE FOLDER holds a file block.json and the files of one program, which is JavaScript:
    { "size": [6, 3, 6], "main": "main.js", "files": ["main.js", "parts/lamp.js"] }
size is the block's box in whole metres along x, y (up) and z, at most [60, 64, 60], and is
needed. main is main.js if left out. files is every file of the program, and the main file
alone if left out. Only block.json and the files it names are read, each a plain file in the
folder: a link is not followed, wherever it points. mv-host --api prints what a program may do.

COMMANDS:
    run          Claim ground for the block and serve the folder in it until told to stop. The
                 host finds the place, says where it is, and goes back to it when it is started
                 again: see WHERE THE BLOCK GOES. A folder is served only once its program's
                 outside was run here and what it drew passed the rule every visitor holds it
                 to; a folder that fails changes nothing, and the last one that passed stays
                 served. A program with an inside also runs once here, as its host half, which
                 every visitor's copy of it talks to: it is started again when the folder
                 changes, on reload, and some time after it failed.
                 Exits with 0 after Ctrl-C or a terminate signal, 2 for a call, a world file, a
                 block.json, a key file or a bind address that is not in order, 3 when another
                 host with the same key took its place, 4 when the host itself broke.
    validate     Check a folder as a host checks it before it serves it, and print the one
                 verdict: exits with 0 if the folder is a program whose outside passes, 1 if
                 the outside fails or what it draws is refused, 2 if the folder cannot be
                 used as it lies there (each thing wrong is a line that names its file), 4 if
                 the check could not be made, which says nothing of the folder.
    --api        Print the contract a block's program is written against.
    reload       The host that runs for the folder reads it now. Prints what came of it and
                 exits with 0 if the folder is in force, 1 if it is not, 3 if no host runs.
    logs         The last events of the host that runs for the folder. Exits with 3 if none runs.
    status       What the host that runs for the folder is doing. Exits with 3 if none runs.
    key          Makes the key file if it is not there, and prints the identity and the device
                 key it gives. It never prints a seed.

WHERE THE BLOCK GOES: without --corner the host takes the free ground nearest to the start
of the world (0,0), or to --near. The place is remembered in <key file>.place.json, so a host
that is started again goes back to it; if another block stands there by then, it takes the
nearest free ground and says so. It also moves if it loses its ground while it runs. The event
block-placed, and mv-host status, say where the block stands, which of its sides faces the
start (the door goes there: a block is not turned), and give the address of the page that
starts somebody in front of it. An identity has one block: another folder with the same key
file takes the same place. To give a block another size, stop the host and start it again.

OPTIONS:
    --near <x,z>             Take the free ground nearest to this point, in metres, as the page
                             shows it at its top left. It wins over the remembered place, unless
                             that was found with the same --near.
    --corner <x,z>           Take this ground and no other, in whole metres: the block's corner
                             with the lowest x and z. The box runs from there as far as
                             block.json's size says, and must lie inside one 64 m cell, 2 m from
                             the cell's edges. Refused as taken, the host asks for it again.
    --at <x,z>               With --corner: where the host stands, in metres, a place in the box
                             [default: its middle]
    --world <file>           The world file: { "page": "https://...", "nodes": [{ "id": "<64 hex
                             digits>", "url": "wss://..." }] }, page being optional [default:
                             world.json at the top of this repository]
    --node <id>@<ws url>     A node of the world, in place of the world file: its 64 hex digit
                             name, an @, and its address, ws://host:port or wss://host. Give
                             every node of the world: the list decides which node the block is
                             claimed at.
    --max-visitors <n>       The most visitors the host says it will serve [default: 16]
    --key <file>             The key file [default: $XDG_CONFIG_HOME/metaverse/host.key, or
                             ~/.config/metaverse/host.key]
    --hide-ip                Relay every link through a node. Send visitors no address candidates.
    --rtc-bind auto | <address>[:<port>]
                             Where the one UDP socket for the links to visitors is bound: an
                             address of one of this machine's interfaces, never every interface at
                             once. Without a port the host takes a free one. auto is the address
                             of the interface that leads to the first node, which is what visitors
                             on other machines need [default: 127.0.0.1, this machine alone]
    --upload <KiB/s>         The most the host sends of its content, in KiB a second
    --no-host-half           Run no host half of the program: the block is served and its
                             outside checked as ever, and the program runs at its visitors
                             alone, whose copies wait for a host half that never answers
    --json                   Print one JSON object a line instead of text
    --control <path>         The control socket, if it is not at its usual place,
                             $XDG_RUNTIME_DIR/mv-host/<name made from the folder>.sock
    -n <count>               How many of the last events logs prints [default: 50]
    -f                       logs goes on printing events as they happen

A HOST RUNS A STRANGER'S CODE only in a child process that may read no file, open no
connection and start no program, and whose memory it watches: once for the check of its
outside, and for as long as the block is served as its host half. It can watch that only
where the system shows a process under /proc, which is Linux: anywhere else no program is
run, so no folder passes its check and the host serves nothing. What the program logs in
its host half is printed as program-log events: its words, not the host's.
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

/** `mv-host run`: every flag as it was given, or its default. */
export interface RunCall {
  command: 'run';
  /** The folder as written on the command line. */
  folder: string;
  /** Every `--node` in the order given, each once. None if the world file names the nodes. */
  nodes: NodeAddress[];
  /** The world file, or `undefined` for the repository's own. It is not read if there are `nodes`. */
  world: string | undefined;
  /**
   * The corner of the block with the lowest x and z, in whole metres. The rest of the box is the folder's to
   * say: see `claimedBox`. `undefined` if the host is to find its ground itself.
   */
  corner: [x: number, z: number] | undefined;
  /** The point the block is to be near to, as `[x, z]` in metres. Never with `corner`. */
  near: [x: number, z: number] | undefined;
  /** Where the host stands, as `[x, z]` in metres, or `undefined` for the middle of its box: see `standingPlace`. Only with `corner`. */
  at: [x: number, z: number] | undefined;
  maxVisitors: number;
  /** The key file, or `undefined` for the default one. */
  key: string | undefined;
  /** `auto` is the address `addressTowards` of `./bind.ts` gives for the first node. */
  rtcBind: Bind | 'auto';
  hideIp?: boolean;
  /** `--upload` in bytes a second, or `undefined` if it was not given. */
  uploadBytesPerSecond: number | undefined;
  /** Whether the host runs the host half of its block's program: true unless `--no-host-half` was given. */
  hostHalf: boolean;
  json: boolean;
  /** The control socket's path, or `undefined` for the usual one. */
  control: string | undefined;
}

/** `mv-host validate`: the folder to check, as written on the command line. */
export interface ValidateCall {
  command: 'validate';
  folder: string;
}

/** `mv-host --api`. */
export interface ApiCall {
  command: 'api';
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
export type Call = RunCall | ValidateCall | ApiCall | ReloadCall | LogsCall | StatusCall | KeyCall | HelpCall;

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

/** The farthest `--near` may be from 0,0 along x and z, in metres. The page starts nobody farther out than 100 km. */
const FARTHEST_M = 90_000;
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

/** Reads `--corner`: two whole numbers that a corner of a block can be, which is counted in 32 bits. */
function parseCorner(text: string): [number, number] {
  const form = '--corner is written x,z in whole metres';
  const numbers = text.split(',').map(wholeNumber);
  const [x, z] = numbers;
  if (numbers.length !== 2 || x === undefined || z === undefined) throw new Refusal(form);
  const fits = (corner: number): boolean => corner >= -2147483648 && corner <= 2147483647;
  if (!fits(x) || !fits(z)) throw new Refusal(form);
  return [x, z];
}

/** Reads the two numbers of `--at` or `--near`. Whether `--at` is a place in the block is `standingPlace`'s to say, once the box is known. */
function parsePoint(flag: '--at' | '--near', text: string): [number, number] {
  const numbers = text.split(',').map(decimal);
  const [x, z] = numbers;
  if (numbers.length !== 2 || x === undefined || z === undefined) {
    throw new Refusal(`${flag} is written x,z in metres`);
  }
  return [x, z];
}

/**
 * The box a host claims: its corner at `corner`, and from there the size the folder's block.json gives,
 * `size` being the block along x, y (up) and z in whole metres. The command line cannot know the box by
 * itself, so `run` calls this once it has read block.json.
 *
 * It throws a `Refusal` for a box no block may have where it stands, by the rule of
 * `mv_proto::BlockBounds::check`: along x and along z a block lies inside one cell of the world's grid
 * and stays `BLOCK_MARGIN_M` from the cell's edges. How long each side may be is block.json's own rule,
 * which was kept by the time a size reaches here.
 */
export function claimedBox(corner: [x: number, z: number], size: [x: number, y: number, z: number]): Box {
  const [x, z] = corner;
  const [width, height, depth] = size;
  for (const [axis, start, side] of [['x', x, width], ['z', z, depth]] as const) {
    // Where the box starts and ends, counted from the lowest edge of the cell its corner is in.
    const from = start - Math.floor(start / CELL_SIZE_M) * CELL_SIZE_M;
    if (from < BLOCK_MARGIN_M || from + side > CELL_SIZE_M - BLOCK_MARGIN_M) {
      throw new Refusal(
        `--corner: a block must stay ${BLOCK_MARGIN_M} m inside one cell of ${CELL_SIZE_M} m, and along ${axis} this one would run ` +
          `from ${from} to ${from + side} m of its cell (the corner is at ${start}, and block.json makes it ${side} m long there)`,
      );
    }
  }
  return [x, z, width, depth, height];
}

/**
 * Where a host stands in `box`: at `at` if that was given, and in the middle of the box if not. A host
 * stands in its own block, its edges included, and a place that is not in the box is refused with a
 * `Refusal`, which also refuses every number too large to be a place at all: a pose is sent as 32-bit
 * numbers, and one that does not fit them is none.
 */
export function standingPlace(at: [x: number, z: number] | undefined, box: Box): [x: number, z: number] {
  const [cornerX, cornerZ, width, depth] = box;
  if (at === undefined) return [cornerX + width / 2, cornerZ + depth / 2];
  const [x, z] = at;
  if (x < cornerX || x > cornerX + width || z < cornerZ || z > cornerZ + depth) {
    throw new Refusal(
      `--at: a host stands in its own block, and ${x},${z} is not in its box, which runs from ${cornerX},${cornerZ} to ${cornerX + width},${cornerZ + depth}`,
    );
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
  return nodeAddress(text.slice(0, cut), text.slice(cut + 1), '--node');
}

/** A node by its name and its address, which are held to their form. `where` is what a refusal says they come from. */
export function nodeAddress(id: string, url: string, where: string): NodeAddress {
  if (!/^[0-9a-fA-F]{64}$/.test(id)) throw new Refusal(`${where}: a node's name is 64 hex digits`);
  if (!url.startsWith('ws://') && !url.startsWith('wss://')) {
    throw new Refusal(`${where}: a node's address starts with ws:// or wss://`);
  }
  if (parseUrl(url)?.hostname === undefined || parseUrl(url)?.hostname === '') {
    throw new Refusal(`${where}: ${url} is not an address`);
  }
  return { id: id.toLowerCase(), url };
}

/** The nodes of a world's list. Refused are a node that comes twice and a list no world can have. */
export function nodeList(nodes: NodeAddress[], where: string): NodeAddress[] {
  const twice = nodes.find((node, index) => nodes.findIndex((each) => each.id === node.id) < index);
  if (twice !== undefined) throw new Refusal(`${where}: the node ${twice.id} is given twice`);
  if (nodes.length > MAX_NODES) throw new Refusal('too many nodes');
  return nodes;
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
    throw new Refusal(`--rtc-bind: ${text} is not an address (write auto, 127.0.0.1, 127.0.0.1:47700 or [::1]:47700)`);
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

/** Reads the words after `run`. */
function parseRun(sorted: Sorted, machine: Machine): RunCall {
  const folder = folderOf(sorted);
  if (folder === undefined) throw new Refusal('run needs a folder');

  const nodes = nodeList((sorted.values.get('--node') ?? []).map(parseNode), '--node');
  const world = pathOf(sorted, '--world');
  if (world !== undefined && nodes.length > 0) throw new Refusal('--world and --node both name the nodes: give one of them');

  const cornerText = value(sorted, '--corner');
  const corner = cornerText === undefined ? undefined : parseCorner(cornerText);

  const nearText = value(sorted, '--near');
  const near = nearText === undefined ? undefined : parsePoint('--near', nearText);
  if (near && corner) throw new Refusal('--near and --corner both say where the block goes: give one of them');
  if (near?.some((place) => Math.abs(place) > FARTHEST_M)) throw new Refusal(`--near is at most ${FARTHEST_M} m from 0,0 along x and along z`);

  const atText = value(sorted, '--at');
  const at = atText === undefined ? undefined : parsePoint('--at', atText);
  if (at && !corner) throw new Refusal('--at needs --corner: a host that finds the place for its block stands in the middle of it');

  const bindText = value(sorted, '--rtc-bind') ?? '127.0.0.1';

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
    world,
    corner,
    near,
    at,
    maxVisitors,
    key: pathOf(sorted, '--key'),
    ...(sorted.values.has('--hide-ip') ? { hideIp: true } : {}),
    rtcBind: bindText === 'auto' ? 'auto' : parseBind(bindText, machine),
    uploadBytesPerSecond,
    hostHalf: !sorted.values.has('--no-host-half'),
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
 * as it is: `--corner -62,2`. No flag may be given twice, except `--node`.
 */
export function parseArgs(words: string[], machine?: Machine): Call {
  const [command, ...rest] = words;
  if (command === undefined) throw new Refusal('no command was given');
  if (command === '-h' || command === '--help' || command === 'help') return { command: 'help' };
  if (command === '--api') {
    if (rest.some((word) => word === '-h' || word === '--help')) return { command: 'help' };
    if (rest.length > 0) throw new Refusal(`unexpected argument ${rest[0]}`);
    return { command: 'api' };
  }

  switch (command) {
    case 'run': {
      const sorted = sort(rest, {
        '--node': 'repeat', '--world': 'value', '--near': 'value', '--corner': 'value', '--at': 'value', '--max-visitors': 'value', '--key': 'value',
        '--hide-ip': 'switch', '--rtc-bind': 'value', '--upload': 'value', '--no-host-half': 'switch', '--json': 'switch', '--control': 'value',
      });
      return sorted.help ? { command: 'help' } : parseRun(sorted, machine ?? thisMachine());
    }
    case 'validate': {
      const sorted = sort(rest, {});
      if (sorted.help) return { command: 'help' };
      const folder = folderOf(sorted);
      if (folder === undefined) throw new Refusal('validate needs a folder');
      return { command: 'validate', folder };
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
