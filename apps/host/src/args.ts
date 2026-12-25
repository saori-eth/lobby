// The command line of `mv-host`, read: which command, and what its flags say, and the two rules of where a
// block may stand that need the folder's own word on its size. Nothing is done here and nothing outside the
// process is touched, except that the addresses of this machine's interfaces are asked for once, to hold
// `--rtc-bind` to one of them.
//
// A call that cannot be read is refused with one sentence, and the process exits with status 2.

import { isIP } from 'node:net';
import { networkInterfaces } from 'node:os';

import { DISTRICT_SIZE_M, MAX_SIDE_CENTRAL_M, areaOf, districtOf, districtSpan, isCentral, mostSideAt, rulesAt } from '../../../packages/engine/extras/block/BlockPlace.ts';
import type { AreaGround } from '../../../packages/engine/extras/block/BlockPlace.ts';
import type { NodeAddress } from '../../../packages/engine/extras/transport/Transport.ts';
import { nodeAddress, nodeList } from '../../../packages/engine/extras/world/WorldList.ts';

import { Refusal, messageOf } from './errors.ts';
import type { Box } from './types.ts';

/** What `mv-host --help` prints, and what a call that is refused is followed by. */
export const USAGE: string = `\
mv-host: a block's host. It serves one folder as one block of the world.

USAGE:
    mv-host run <folder> [--near <x,z> | --corner <x,z> [--at <x,z>]]
                [--world <file> | --node <id>@<ws url> ...] [--reach <id>=<ws url> ...]
                [--direct] [--rtc-bind auto | <address>[:<port>]] [--rtc-public <address>]
                [--max-visitors <n>] [--key <file>] [--store <file>] [--secrets <file>]
                [--files auto | off | <port>@<https url>] [--upload <KiB/s>] [--no-host-half]
                [--json] [--control <path>]
    mv-host serve <list> [--json] [--control <path>]
    mv-host validate <folder>
    mv-host --api
    mv-host reload <folder or list> [--control <path>]
    mv-host logs <folder> [-n <count>] [-f] [--json] [--control <path>]
    mv-host status <folder or list> [--json] [--control <path>]
    mv-host key [--key <file>]

THE FOLDER holds a file block.json and the files of one program, which is JavaScript:
    { "size": [6, 3, 6], "main": "main.js", "files": ["main.js", "parts/lamp.js"] }
size is the block's box in whole metres along x, y (up) and z, and is needed. x and z are at most 232
(60 in the four districts around the start of the world), and y at most 64, or 10 times the longer of
x and z if that is more, up to 500. main is main.js if left out. files is every file of the program, and the main file
alone if left out. Only block.json and the files it names are read, each a plain file in the
folder: a link is not followed, wherever it points. With "sleeps": true the program's host half
runs only while somebody is at the block. mv-host --api prints what a program may do.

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
    serve        Host every block of a list in this one process, which takes far less memory than
                 a run for each. The list is a JSON file: see SEVERAL BLOCKS. A block that
                 breaks or cannot be hosted is tried again, and the others go on. Exits with 0
                 after Ctrl-C or a terminate signal, 2 for a list that is not in order, 4 when
                 the process as a whole broke.
    validate     Check a folder as a host checks it before it serves it, and print the one
                 verdict: exits with 0 if the folder is a program whose outside passes, 1 if
                 the outside fails or what it draws is refused, 2 if the folder cannot be
                 used as it lies there (each thing wrong is a line that names its file), 4 if
                 the check could not be made, which says nothing of the folder.
    --api        Print the contract a block's program is written against.
    reload       The host that runs for the folder reads it now. Prints what came of it and
                 exits with 0 if the folder is in force, 1 if it is not, 3 if no host runs.
                 For a list: serve reads it again, starts and stops what changed in it, and
                 tries the blocks that do not run again.
    logs         The last events of the host that runs for the folder. Exits with 3 if none runs.
    status       What the host that runs for the folder is doing, or how each block of a list
                 stands. Exits with 3 if none runs.
    key          Makes the key file if it is not there, and prints the identity and the device
                 key it gives. It never prints a seed.

WHERE THE BLOCK GOES: without --corner the host takes the free ground nearest to the start
of the world (0,0), or to --near. The place is remembered in <key file>.place.json, so a host
that is started again goes back to it; if another block stands there by then, it takes the
nearest free ground and says so. It also moves if it loses its ground while it runs. The event
block-placed and mv-host status give the location, the side facing the world start and a
link to view the block from there. Visitors can enter from any side. An identity has one
block. Another folder with the same key file takes the same place. To resize a block,
stop the host and start it again.

SEVERAL BLOCKS in one process, each with a key file and a folder of its own:
    { "rtc-bind": "<address>", "rtc-public": "<address>", "blocks": [
      { "name": "lamp", "owner": "<64 hex digits>", "folder": "blocks/lamp", "key": "keys/lamp.key",
        "port": 47710, "near": [120, -40], "storage": 64, "traffic": 4096, "scripts": true } ] }
name, owner, folder and key are needed. owner is the identity whose block it is, as mv-host key
prints it for the key file, and an identity has one block. storage is the most its program's
files and what it keeps may take, in MiB; traffic the most it sends its visitors in a day of
UTC, in MiB, after which nobody can come in until the next day, while the block still stands on
the street; with scripts false its host half is not run. Left out, there is no limit. port is
the UDP port of its links, which rtc-public needs. near, corner, at, max-visitors, store,
secrets, upload and control are as for run. Beside blocks may stand world, reach (a list),
rtc-bind, rtc-public and files, as for run and shared by all. Paths start at the list's folder.
status, logs and reload reach one block by its folder and the whole list by its path.

DISCORD_WEBHOOK_URL in the environment of run or serve enables Discord alerts when visitors
enter and leave the box. Keep the URL private and outside the block folder.

OPTIONS:
    --near <x,z>             Take the free ground nearest to this point, in metres, as the page
                             shows it at its top left. It wins over the remembered place, unless
                             that was found with the same --near.
    --corner <x,z>           Take this ground and no other, in whole metres: the block's corner
                             with the lowest x and z. The box runs from there as far as
                             block.json's size says, and must lie inside one district of 256 m,
                             12 m from its edges, and keep 10 m from other blocks. Refused as
                             taken, the host asks for it again.
    --at <x,z>               With --corner: where the host stands, in metres, a place in the box
                             [default: its middle]
    --world <file>           The world file: { "page": "https://...", "nodes": [{ "id": "<64 hex
                             digits>", "url": "wss://..." }] }, page being optional [default:
                             world.json at the top of this repository]. With a page, the list of
                             nodes is the world.json beside that page, read every two minutes: it
                             takes the place of the file's while the host runs. Without one, the
                             file's is the list until the host is started again
    --node <id>@<ws url>     A node of the world, in place of the world file: its 64 hex digit
                             name, an @, and its address, ws://host:port or wss://host. Give
                             every node of the world: the list decides which two nodes the
                             block is claimed at. It stays as it is given.
    --reach <id>=<ws url>    Reach this node of the list at this address, whatever the list says:
                             for a node in the same machine or the same home. It may be repeated.
    --max-visitors <n>       The most visitors the host says it will serve [default: 16]
    --key <file>             The key file [default: $XDG_CONFIG_HOME/metaverse/host.key, or
                             ~/.config/metaverse/host.key]
    --store <file>           The file the host half keeps what its program keeps for good in, made
                             if it is not there; one that cannot be read stops the start [default:
                             $XDG_DATA_HOME/metaverse/<id>.store, or ~/.local/share/metaverse/<id>.store,
                             <id> being the first 16 hex digits of the identity]
    --secrets <file>         The secrets the host half may name in its requests to the web, which it
                             never sees: { "NAME": { "site": "api.example.com", "value": "..." } }.
                             A program writes {{NAME}} where one goes, and it is put there only in a
                             request to its site. One that cannot be read stops the start. Keep the
                             file private (mode 0600 or a Windows ACL) [default: none]
    --direct                 Accepted for compatibility. All visitor links are direct.
                             Both sides can learn each other's IP address
    --rtc-bind auto | <address>[:<port>]
                             Where the one UDP socket for the links to visitors is bound: an
                             address of one of this machine's interfaces, never every interface at
                             once. Without a port the host takes a free one. auto is the address
                             of the interface that leads to the first node whose name is known,
                             preferring a non-loopback route [default: auto]
    --rtc-public <address>   The address this machine has from outside, where it is fixed and leads to the
                             port of --rtc-bind under the same number, as on many rented servers. Visitors
                             are told it at once. Without it the host asks a node how it is seen
    --files auto | off | <port>@<https url>
                             Whether visitors reach the host and get the block's files over HTTPS, which
                             is much faster far away and works on networks and VPNs that block UDP.
                             WebRTC over UDP is used wherever it does not work. auto: on a machine
                             with a public IPv4 address of its own (that of --rtc-public, or of
                             --rtc-bind) the host does so at TCP port 443 of it, with a certificate
                             it gets from Let's Encrypt and renews itself, which accepts Let's Encrypt's
                             terms (letsencrypt.org/repository) and puts the address in the public list
                             of certificates. <port>@<https url>: a web server of yours passes requests
                             for that URL on to this port of 127.0.0.1, by plain HTTP, WebSockets too.
                             off: WebRTC alone. mv-host status says how it stands and why [default: auto]
    --upload <KiB/s>         The most the host sends of its content, in KiB a second. With it the
                             files go over the links alone, also where these are over HTTPS
    --no-host-half           Run no host half of the program: the block is served and its
                             outside checked as ever, and the program runs at its visitors
                             alone, whose copies wait for a host half that never answers
    --json                   Print one JSON object a line instead of text
    --control <path>         The control socket, if it is not at its usual place,
                             under $XDG_RUNTIME_DIR on Linux or /tmp on macOS.
                             On Windows this names a private control file under
                             %LOCALAPPDATA%/mv-host by default.
    -n <count>               How many of the last events logs prints [default: 50]
    -f                       logs goes on printing events as they happen

A HOST RUNS A STRANGER'S CODE only in a child process that may read no file, open no
connection and start no program, and whose memory it watches: once for the check of its
outside, and for as long as the block is served as its host half.
The host reads process memory on Linux, macOS and Windows. If the host cannot
watch memory, it refuses to run the program. What the program logs in
its host half is printed as program-log events: its words, not the host's.
`;

/**
 * Where the UDP socket for peer links is bound: the address of one interface, written in its shortest
 * form, and the port, or `undefined` for a free one the host takes.
 */
export interface Bind {
  address: string;
  port: number | undefined;
}

/**
 * `--files`: whether the block's files are served over HTTPS too (./files.ts). `auto` where the machine can, `off` not at
 * all, and with a port and a URL behind a web server of the owner's.
 */
export type FilesCall = 'auto' | 'off' | { port: number; url: string };

/** `mv-host run`: every flag as it was given, or its default. */
export interface RunCall {
  command: 'run';
  /** The folder as written on the command line. */
  folder: string;
  /** Every `--node` in the order given, each once. None if the world file names the nodes. */
  nodes: NodeAddress[];
  /** The world file, or `undefined` for the repository's own. It is not read if there are `nodes`. */
  world: string | undefined;
  /** Every `--reach` in the order given, each once. Left out if there is none. */
  reach?: NodeAddress[];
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
  /** The host half's store (`./store.ts`), or `undefined` for the default one. */
  store: string | undefined;
  /** The file of the host half's secrets (`./secrets.ts`), or `undefined` for none. */
  secrets: string | undefined;
  /** `auto` is the address `addressTowards` of `./bind.ts` gives for the nodes of the list. */
  rtcBind: Bind | 'auto';
  /** The address that leads to the port of `rtcBind` from outside, if the owner named one. */
  announce?: string;
  /** Whether the files are served over HTTPS too, and by whom. */
  files: FilesCall;
  /** `--upload` in bytes a second, or `undefined` if it was not given. */
  uploadBytesPerSecond: number | undefined;
  /** Whether the host runs the host half of its block's program: true unless `--no-host-half` was given. */
  hostHalf: boolean;
  json: boolean;
  /** The control socket's path, or `undefined` for the usual one. */
  control: string | undefined;
}

/** `mv-host serve`. */
export interface ServeCall {
  command: 'serve';
  /** The list of blocks (./list.ts) as written on the command line. */
  list: string;
  json: boolean;
  /** The path of the list's own control socket, or `undefined` for the usual one. */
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
export type Call = RunCall | ServeCall | ValidateCall | ApiCall | ReloadCall | LogsCall | StatusCall | KeyCall | HelpCall;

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
 * It throws a `Refusal` for a box no block may have where it stands, by the rule of `mv_proto::World::check`:
 * along x and along z a block lies inside one district of the world's grid and stays the district's margin from
 * its edges, 12 m on open ground, and in the four districts around the start of the world no side is longer than
 * `MAX_SIDE_CENTRAL_M`. In a district of one of the world's `areas` the margin and the longest side are the
 * area's. Elsewhere how long each side may be is block.json's own rule, which was kept by the time a size
 * reaches here.
 */
export function claimedBox(corner: [x: number, z: number], size: [x: number, y: number, z: number], areas: readonly AreaGround[] = []): Box {
  const [x, z] = corner;
  const [width, height, depth] = size;
  const area = areaOf(districtOf(x), districtOf(z), areas);
  const { margin } = rulesAt(x, z, areas);
  const there = area ? ` in the area ${area.name}` : '';
  for (const [axis, start, side] of [['x', x, width], ['z', z, depth]] as const) {
    // Where the box starts and ends, counted from the lowest edge of the district its corner is in.
    const from = start - (districtSpan(start, margin)[0] - margin);
    if (from < margin || from + side > DISTRICT_SIZE_M - margin) {
      throw new Refusal(
        `--corner: a block must stay ${margin} m inside one district of ${DISTRICT_SIZE_M} m${there}, and along ${axis} this one would run ` +
          `from ${from} to ${from + side} m of its district (the corner is at ${start}, and block.json makes it ${side} m long there)`,
      );
    }
  }
  const most = mostSideAt(x, z, areas);
  if (Math.max(width, depth) > most) {
    throw new Refusal(
      isCentral(districtOf(x), districtOf(z))
        ? `--corner: in the four districts around the start of the world a block is at most ${MAX_SIDE_CENTRAL_M} m along x and z, ` +
            `and block.json makes this one ${width} by ${depth} m`
        : `--corner: a block is at most ${most} m along x and z${there}, and block.json makes this one ${width} by ${depth} m`,
    );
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

/** Reads every `--node` or every `--reach`: a node's name, `mark` and an address. No node may come twice. */
function parseNodes(sorted: Sorted, flag: '--node' | '--reach', mark: string): NodeAddress[] {
  try {
    return nodeList((sorted.values.get(flag) ?? []).map((text) => {
      const cut = text.indexOf(mark);
      if (cut < 0) throw new Error(`${flag} is written <64 hex digits>${mark}<ws url>`);
      return nodeAddress(text.slice(0, cut), text.slice(cut + 1), flag);
    }), flag);
  } catch (error) {
    throw new Refusal(messageOf(error));
  }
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

/** The longest URL of `--files`, in bytes: what fits the message visitors are told it in (`MAX_FILES_ADDRESS_LEN` of `mv_proto`). */
export const MAX_FILES_URL_LEN = 255;

/** Reads `--files`. The URL is given back as a file's name is put after it: without a slash at its end. */
function parseFiles(text: string): FilesCall {
  if (text === 'auto' || text === 'off') return text;
  const [, portText, urlText] = /^(\d{1,5})@(.+)$/.exec(text) ?? [];
  const port = Number(portText);
  const url = urlText === undefined ? undefined : parseUrl(urlText);
  if (url === undefined || port < 1 || port > 65535 || url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) {
    throw new Refusal(`--files: write auto, off or <port>@<https url>, such as 8101@https://example.com/lamp, and not ${text}`);
  }
  const address = (url.origin + url.pathname).replace(/\/+$/, '');
  if (address.length > MAX_FILES_URL_LEN) throw new Refusal(`--files: the URL is longer than ${MAX_FILES_URL_LEN} characters`);
  return { port, url: address };
}

/** Reads the words after `run`. */
function parseRun(sorted: Sorted, machine: Machine): RunCall {
  const folder = folderOf(sorted);
  if (folder === undefined) throw new Refusal('run needs a folder');

  const nodes = parseNodes(sorted, '--node', '@');
  const reach = parseNodes(sorted, '--reach', '=');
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

  const bindText = value(sorted, '--rtc-bind') ?? 'auto';
  const rtcBind = bindText === 'auto' ? 'auto' : parseBind(bindText, machine);
  const announce = value(sorted, '--rtc-public');
  if (announce !== undefined) {
    if (rtcBind === 'auto' || rtcBind.port === undefined) {
      throw new Refusal('--rtc-public needs --rtc-bind <address>:<port>: the port that the address from outside leads to');
    }
    if (oneSpelling(announce) === undefined || isIP(announce) !== isIP(rtcBind.address)) {
      throw new Refusal(`--rtc-public: ${announce} is not an address of the same kind as ${rtcBind.address}`);
    }
  }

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

  const files = parseFiles(value(sorted, '--files') ?? 'auto');

  return {
    command: 'run',
    folder,
    nodes,
    world,
    ...(reach.length > 0 ? { reach } : {}),
    corner,
    near,
    at,
    maxVisitors,
    key: pathOf(sorted, '--key'),
    store: pathOf(sorted, '--store'),
    secrets: pathOf(sorted, '--secrets'),
    ...(announce !== undefined ? { announce } : {}),
    rtcBind,
    files,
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
 * as it is: `--corner -62,2`. No flag may be given twice, except `--node` and `--reach`.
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
        '--node': 'repeat', '--world': 'value', '--reach': 'repeat', '--near': 'value', '--corner': 'value', '--at': 'value', '--max-visitors': 'value', '--key': 'value', '--store': 'value', '--secrets': 'value',
        '--direct': 'switch', '--rtc-bind': 'value', '--rtc-public': 'value', '--files': 'value', '--upload': 'value', '--no-host-half': 'switch', '--json': 'switch', '--control': 'value',
      });
      return sorted.help ? { command: 'help' } : parseRun(sorted, machine ?? thisMachine());
    }
    case 'serve': {
      const sorted = sort(rest, { '--json': 'switch', '--control': 'value' });
      if (sorted.help) return { command: 'help' };
      const list = folderOf(sorted);
      if (list === undefined) throw new Refusal('serve needs a list of blocks');
      return { command: 'serve', list, json: sorted.values.has('--json'), control: pathOf(sorted, '--control') };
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
