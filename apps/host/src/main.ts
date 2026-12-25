// The command `mv-host`: its commands, each carried out.
//
// `reload`, `logs` and `status` are whole here, and so is `--api`. `run` hands the block it is given to
// `./block.ts`, which runs its host; `validate` is `./validate.ts`; `key` asks `identify` of `./host.ts` who the
// key file's seeds are.
//
// What a command prints for its caller goes to standard output: events, a status, a verdict, a key.
// What it says about itself goes to standard error, each line beginning with `mv-host: `. No line of
// either ever holds a seed.

import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

import { exteriorReport } from '../../../packages/engine/extras/block/ExteriorDetail.ts';
import type { NodeAddress } from '../../../packages/engine/extras/transport/Transport.ts';
import { USAGE, parseArgs } from './args.ts';
import type { Call, KeyCall, LogsCall, ReloadCall, RunCall, StatusCall } from './args.ts';
import { certified, openBlock } from './block.ts';
import type { Surroundings } from './block.ts';
import { printable } from './check.ts';
import { ask, controlPlace, isList } from './control.ts';
import { Refusal, messageOf } from './errors.ts';
import { identify, startHost } from './host.ts';
import type { HostStatus, NodeStanding } from './host.ts';
import { eventJson, eventLine } from './journal.ts';
import type { JournalEvent, LogsAnswer } from './journal.ts';
import { defaultKeyPath, loadKey } from './key.ts';
import { mib } from './limits.ts';
import { serve } from './serve.ts';
import type { BlockStanding, ListReload, ListStatus } from './serve.ts';
import { CRASHED_STATUS, sleep, stopSignal, uncaught } from './signals.ts';
import { validateFolder } from './validate.ts';

/** How long `reload` waits for its verdict, in milliseconds: a reading and its check, with room to spare. */
const RELOAD_TIMEOUT_MS = 120_000;
/** How often `logs -f` asks for new events, in milliseconds. */
const FOLLOW_EVERY_MS = 500;

/**
 * Carries out one command line, given without the program's name, and resolves with the status the
 * process is to exit with. It never rejects: a call that is refused is said on standard error, followed
 * by a pointer to `--help`, and gives the refusal's status; anything else that goes wrong is said there
 * too and gives 1.
 */
export async function main(words: string[], given: Partial<Surroundings> = {}): Promise<number> {
  // A reader of the process's output that has gone away is not worth dying for: a host goes on without it.
  if (given.out === undefined) process.stdout.on('error', () => {});
  if (given.err === undefined) process.stderr.on('error', () => {});
  const surroundings: Surroundings = {
    env: process.env,
    out: (line: string): void => void process.stdout.write(`${line}\n`),
    err: (line: string): void => void process.stderr.write(`${line}\n`),
    startHost,
    identify,
    ...given,
  };
  let call: Call;
  try {
    call = parseArgs(words);
  } catch (error) {
    surroundings.err(`mv-host: ${messageOf(error)}`);
    surroundings.err('mv-host: see mv-host --help');
    return error instanceof Refusal ? error.status : 1;
  }
  try {
    switch (call.command) {
      case 'help':
        surroundings.out(USAGE.trimEnd());
        return 0;
      case 'run':
        return await run(call, surroundings);
      case 'serve':
        return await serve(call, surroundings);
      case 'validate':
        return await validateFolder(call.folder, surroundings.out, surroundings.err);
      case 'api':
        return await api(surroundings);
      case 'reload':
        return await reload(call, surroundings);
      case 'logs':
        return await logs(call, surroundings);
      case 'status':
        return await status(call, surroundings);
      case 'key':
        return await key(call, surroundings);
    }
  } catch (error) {
    surroundings.err(`mv-host: ${messageOf(error)}`);
    return error instanceof Refusal ? error.status : 1;
  }
}

/**
 * `mv-host run`: hosts the one block it is given (`./block.ts`). It exits with 0 after a signal, with 3 when the
 * host was retired, with 4 when something in the host threw that nothing caught, and with 2 for a folder that is
 * none or whose block.json does not say the block's size, a box that no block may have where `--corner` puts it, a
 * place to stand that is not in the box, a world file or a key file that is not in order, or a control socket that
 * is taken.
 */
async function run(call: RunCall, surroundings: Surroundings): Promise<number> {
  const block = await openBlock(call, surroundings, {
    event: (event) => surroundings.out(call.json ? eventJson(event) : eventLine(event)),
    warn: (line) => surroundings.err(`mv-host: ${line}`),
  });
  // Told twice, the process does not wait for the host to leave, but what its store holds is written.
  const signal = stopSignal(() => {
    block.closeNow();
    process.exit(0);
  });
  const calm = uncaught(block.broke);
  try {
    const ended = await block.host(signal.told.then((name) => ({ reason: 'signal', signal: name })));
    return { stopped: 0, retired: 3, crashed: CRASHED_STATUS }[ended];
  } finally {
    signal.off();
    calm();
  }
}

/** The contract a block's program is written against: the one file it is written in. */
const CONTRACT = new URL('../../../packages/engine/program.d.ts', import.meta.url);

/** `mv-host --api`: prints the contract, as the file holds it. */
async function api(surroundings: Surroundings): Promise<number> {
  surroundings.out((await readFile(CONTRACT, 'utf8')).trimEnd());
  return 0;
}

/** The path of the control socket a command speaks to: the one it was given, or the usual one of the folder or the list. */
async function controlOf(
  call: { folder: string | undefined; control: string | undefined },
  surroundings: Surroundings,
): Promise<string> {
  if (call.control !== undefined) return resolve(call.control);
  const path = resolve(call.folder ?? '');
  return (await controlPlace(path, surroundings.env, await isList(path))).path;
}

/** The members of an answer, if it is an object and not `{"error":...}`, which is thrown as what the host said. */
function membersOf(answer: unknown): Record<string, unknown> {
  if (typeof answer !== 'object' || answer === null || Array.isArray(answer)) {
    throw new Error('the host answered with something that is not an object');
  }
  const members: Record<string, unknown> = { ...answer };
  if (typeof members.error === 'string') throw new Error(`the host says: ${members.error}`);
  return members;
}

/** The strings of a list, if it is one. */
function stringsOf(list: unknown): string[] {
  return Array.isArray(list) ? list.filter((each): each is string => typeof each === 'string') : [];
}

/**
 * `mv-host reload`: the running host reads its folder now. It prints `loaded <manifest>` when a new
 * scene is in force and `unchanged <manifest>` when the folder is what was in force already, and exits
 * with 0. Otherwise it prints what is wrong, one line each, then `not loaded, in force: <manifest>` or
 * `not loaded, nothing in force`, and exits with 1. For a list it says which blocks were started, stopped and
 * started anew, or what is wrong with the list.
 */
async function reload(call: ReloadCall, surroundings: Surroundings): Promise<number> {
  const path = await controlOf(call, surroundings);
  const outcome = membersOf(await ask(path, { cmd: 'reload' }, RELOAD_TIMEOUT_MS));
  if (outcome.ok === true && typeof outcome.list === 'string') {
    const { started, stopped, changed, restart } = outcome as unknown as ListReload & { ok: true };
    const said = Object.entries({ started, stopped, 'started anew': changed }).filter(([, names]) => names.length > 0);
    surroundings.out(said.length === 0 ? 'unchanged' : said.map(([what, names]) => `${what}: ${names.join(', ')}`).join('; '));
    if (restart) surroundings.out('what the blocks share is another now: start mv-host serve again to have it');
    return 0;
  }
  if (outcome.ok === true) {
    surroundings.out(`${outcome.changed === true ? 'loaded' : 'unchanged'} ${String(outcome.manifest)}`);
    return 0;
  }
  for (const line of stringsOf(outcome.errors)) surroundings.out(line);
  if (typeof outcome.list === 'string') {
    surroundings.out('the list was not taken, and all blocks are as they were');
    return 1;
  }
  surroundings.out(
    typeof outcome.inForce === 'string' ? `not loaded, in force: ${outcome.inForce}` : 'not loaded, nothing in force',
  );
  return 1;
}

/** The events and the number of the next one, of an answer to `logs`. */
function eventsOf(answer: unknown): LogsAnswer {
  const members = membersOf(answer);
  const events = Array.isArray(members.events) ? (members.events as JournalEvent[]) : [];
  return { events, next: typeof members.next === 'number' ? members.next : 0 };
}

/**
 * `mv-host logs`: the last events of the running host, oldest first, as `run` printed them. With `-f`
 * it then prints every new event until the host goes away or the command is stopped, and exits with 0.
 */
async function logs(call: LogsCall, surroundings: Surroundings): Promise<number> {
  const path = await controlOf(call, surroundings);
  const print = (events: JournalEvent[]): void => {
    for (const event of events) surroundings.out(call.json ? eventJson(event) : eventLine(event));
  };
  let { events, next } = eventsOf(await ask(path, { cmd: 'logs', n: call.count }));
  print(events);
  if (!call.follow) return 0;

  const signal = stopSignal(() => process.exit(0));
  const stopped = signal.told.then((): true => true);
  try {
    for (;;) {
      if (await Promise.race([stopped, sleep(FOLLOW_EVERY_MS, true)])) return 0;
      let answer: LogsAnswer;
      try {
        answer = eventsOf(await ask(path, { cmd: 'logs', after: next }));
        // A number that went back is a host that started anew: all of its events are new.
        if (answer.next < next) answer = eventsOf(await ask(path, { cmd: 'logs' }));
      } catch (error) {
        if (error instanceof Refusal && error.status === 3) return 0;
        throw error;
      }
      ({ events, next } = answer);
      print(events);
    }
  } finally {
    signal.off();
  }
}

/**
 * The host half of the program as lines of text. A sentence that quotes the program is written with
 * every control character as an escape. A host that says nothing of a host half gets no line.
 */
function programLines(program: HostStatus['program'] | undefined): string[] {
  if (program === undefined) return [];
  if (program.state === 'off') return ['program    off: this host runs no host half'];
  const { counters, lastEnd } = program;
  const how =
    program.state === 'none' ? 'none: nothing in force has an inside to run'
    : program.state === 'waiting' ? `waiting, starts again in ${Math.ceil((program.retryMs ?? 0) / 1000)} s`
    : program.state === 'asleep' ? 'asleep until somebody comes'
    : program.state;
  return [
    `program    ${how}, epoch ${program.epoch}, ${program.welcomed} welcomed, ${program.inside} inside`,
    ...fetchedLines(program.fetched),
    ...(lastEnd === null ? [] : [`last end   epoch ${lastEnd.epoch}, ${printable(lastEnd.why)}: ${printable(lastEnd.message)}`]),
    `messages   ${counters.framesIn} in, ${counters.framesRefused} refused, ${counters.events} events, ${counters.framesOut} out, ${counters.framesUnsent} unsent, ${counters.welcomes} welcomes`,
  ];
}

/** The sites the host half asked, the most asked first, as one line: none if it asked nothing, or the host says nothing of it. */
function fetchedLines(fetched: HostStatus['program']['fetched'] | undefined): string[] {
  if (fetched === undefined || fetched.length === 0) return [];
  const each = fetched.map(({ site, requests, failed }) => `${printable(site)} ${requests}${failed > 0 ? ` (${failed} failed)` : ''}`);
  return [`fetched    ${each.join(', ')}`];
}

/** How the host stands with a node, for a person. */
function nodeSaid({ ready, state, lastLost }: NodeStanding): string {
  if (ready || state === 'ready') return 'ready';
  const how = {
    'signing-in': 'connected, and the node has not answered the sign-in yet',
    connecting: 'connecting',
    waiting: 'no connection, tries again in a moment',
    retired: 'another host with this key took its place',
  }[state];
  return `not ready: ${how}${lastLost === null ? '' : ` (last lost: ${printable(lastLost)})`}`;
}

/** Why a claim stands refused, for a person, by the name `block-refused` gives it. */
const REFUSED: Record<string, string> = {
  taken: 'another block stands there',
  'identity-hosting': 'another host of this identity has a block',
  'out-of-bounds': 'no block may stand there',
  'not-owner': "the nodes say this ground is another node's, so the list of nodes here is not the one they have: the host claims again when it has another, and one that was started with a fixed list has to be started again with the newest",
};

/** Which of the two nodes of a live block holds it alone, for a person, and why the other does not. No line if both hold it. */
function holderLines({ block: { firstMissing, secondMissing }, nodes }: HostStatus): string[] {
  const why = ({ id }: NodeAddress): string =>
    nodes.find((node) => node.id === id)?.ready
      ? 'it has not granted it: another block may stand there, or it goes by another list of nodes or is of an older version'
      : 'the host is not signed in there';
  const said = (place: string, node: NodeAddress): string => `the ${place}, ${node.id} ${node.url}, does not hold the claim (${why(node)})`;
  // A host of another version says nothing of this.
  if (firstMissing != null && secondMissing != null) {
    return [`held by    a node of the list before only: ${said('first', firstMissing)}; ${said('second', secondMissing)}`];
  }
  if (firstMissing != null) return [`held by    the second node only: ${said('first', firstMissing)}`];
  if (secondMissing != null) return [`held by    the first node only: ${said('second', secondMissing)}`];
  return [];
}

/** The host's address over HTTPS as a line of text. A host that says nothing of it gets none. */
function httpsLines(https: HostStatus['https'] | undefined): string[] {
  if (https == null) return [];
  const { address, until, reason, links, files, bytes } = https;
  if (address === null) return [`https      off, visitors link over UDP: ${printable(reason ?? '')}`];
  // A host of before there were links there says nothing of them.
  const linked = links === undefined ? '' : `${links} ${links === 1 ? 'link' : 'links'}, `;
  const sent = linked + (reason ?? `${files} ${files === 1 ? 'file' : 'files'}, ${(bytes / 1024 / 1024).toFixed(1)} MiB sent`);
  if (until === null) return [`https      ${printable(address)}, ${sent}`];
  // Nobody has looked at this port from outside, as the authority has at the other.
  const { port } = new URL(address);
  const open = port === '' ? '' : `, needs TCP port ${port} open from outside`;
  return [`https      ${printable(address)}, ${sent}, certificate until ${new Date(until).toISOString()}, renewed before${open}`];
}

/** What a host was given and has used, as lines of text: none for one that is not limited. */
function limitLines({ limits }: HostStatus): string[] {
  const { storage, traffic } = limits ?? {};
  return [
    ...(storage ? [`storage    ${mib(storage.used)} of ${mib(storage.most)}`] : []),
    ...(traffic ? [`traffic    ${mib(traffic.sent)} of ${mib(traffic.most)} today${traffic.spent ? `, so nobody can come in before ${new Date(traffic.until).toISOString()}` : ''}`] : []),
  ];
}

/** How the blocks of a list stand, as lines of text: one or two for each. */
function listLines({ https, blocks }: ListStatus): string[] {
  const line = ({ name, folder, state, why, retryMs, host }: BlockStanding): string[] => {
    const how =
      host === null ? `${state}${why === null ? '' : `: ${printable(why)}`}${retryMs === null ? '' : `, tried again in ${Math.ceil(retryMs / 1000)} s`}`
      : [
          host.block.live ? 'live' : 'not live',
          ...(host.block.box === null ? [] : [`at ${host.block.box[0]},${host.block.box[1]}`]),
          `${host.visitors.length} ${host.visitors.length === 1 ? 'visitor' : 'visitors'}`,
          `program ${host.program.state}`,
          ...limitLines(host).map((said) => said.replace(/ +/, ' ')),
          ...(host.folderErrors.length === 0 ? [] : ['its folder is not in order']),
        ].join(', ');
    return [`${name.padEnd(Math.max(10, ...blocks.map((block) => block.name.length)))} ${how}`, `${' '.repeat(4)}${folder}`];
  };
  const address = https.address === null ? `off, visitors link over UDP: ${printable(https.reason ?? '')}` : `${printable(https.address)}/<name>`;
  return [`https      ${address}`, ...blocks.flatMap(line)];
}

/** A status as lines of text for a person. */
function statusLines(now: HostStatus): string[] {
  const { box, maxVisitors, live, refused, place } = now.block;
  const detail = now.outside?.drawn && exteriorReport(now.outside.compressedBytes);
  const lines = [
    // A host of an older version says nothing of it.
    ...(now.release == null ? [] : [`release    ${now.release}`]),
    `key        ${now.key}`,
    `identity   ${now.identity}`,
    ...now.nodes.map((node) => `node       ${node.id} ${node.url} ${nodeSaid(node)}`),
    `block      ${box === null ? 'looking for a place' : box.join(',')}, at most ${maxVisitors} visitors, ${live ? 'live' : 'not live'}${refused == null ? '' : `: ${REFUSED[refused] ?? printable(refused)}`}`,
    ...holderLines(now),
    // A host of another version says nothing of the place, nor why the claim was refused.
    ...(place == null ? [] : [`place      ${place.text}`]),
    `scene      ${now.scene ?? 'none'}${now.scene === null ? '' : `, ${now.files} ${now.files === 1 ? 'file' : 'files'}`}`,
    ...(now.outside === null
      ? []
      : [`outside    ${now.outside.drawn ? `${now.outside.vertices} vertices, ${now.outside.triangles} triangles, ${Math.ceil(now.outside.ms)} ms` : 'none: the program draws no outside'}`]),
    ...(detail ? [`cache      ${detail.text}`] : []),
    `visitors   ${now.visitors.length}, serving ${now.serving}`,
    ...now.visitors.map((peer) => `visitor    ${peer}`),
    `links      ${now.links.open} open, ${now.links.opening} opening`,
    ...httpsLines(now.https),
    ...programLines(now.program),
    ...limitLines(now),
    `counters   ${Object.entries(now.counters).map(([name, value]) => `${name} ${value}`).join(', ')}`,
  ];
  // A host of an older version says nothing of it.
  lines.push(...(now.notes ?? []).map((note) => `to do      ${note}`));
  if (now.folderErrors.length > 0) lines.push('folder errors:', ...now.folderErrors.map((line) => `  ${line}`));
  return lines;
}

/**
 * `mv-host status`: what the running host is doing. With `--json` it prints the `HostStatus`, or for a
 * list the `ListStatus`, as one line of JSON, exactly as the host gave it; without, as lines of text.
 */
async function status(call: StatusCall, surroundings: Surroundings): Promise<number> {
  const path = await controlOf(call, surroundings);
  const answer = await ask(path, { cmd: 'status' });
  const members = membersOf(answer);
  if (call.json) {
    surroundings.out(JSON.stringify(answer));
    return 0;
  }
  try {
    const lines = Array.isArray(members.blocks) ? listLines(members as unknown as ListStatus) : statusLines(members as unknown as HostStatus);
    for (const line of lines) surroundings.out(line);
  } catch {
    throw new Error('the host answered with something that is not a status');
  }
  return 0;
}

/**
 * `mv-host key`: makes the key file if nothing is there, and prints two lines, `identity <64 hex
 * digits>` and `device <64 hex digits>`: the public names the file's two seeds give. For a key file a
 * page made a third, `expires <ISO time>`, says when its certificate runs out. Whether the file was
 * made is said on standard error.
 */
async function key(call: KeyCall, surroundings: Surroundings): Promise<number> {
  const keyFile = await loadKey(call.key ?? defaultKeyPath(surroundings.env));
  if (keyFile.made) surroundings.err(`mv-host: made the key file ${keyFile.path}`);
  const names = 'certificate' in keyFile.seeds ? await certified(keyFile.path, keyFile.seeds, surroundings) : await surroundings.identify(keyFile.seeds);
  surroundings.out(`identity ${names.identity}`);
  surroundings.out(`device ${names.key}`);
  if (names.expires !== undefined) surroundings.out(`expires ${new Date(names.expires).toISOString()}`);
  return 0;
}
