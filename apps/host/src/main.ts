// The command `mv-host`: its commands, each carried out.
//
// `reload`, `logs` and `status` are whole here, and so is `--api`. `run` reads its flags, reads the
// folder's block.json for the size of its box, loads the key file, makes the folder source, the check,
// the journal and the control socket, and then hands all of it to `startHost` in `./host.ts`, which runs
// the engine; `validate` is `./validate.ts`; `key` asks `identify` there who the key file's seeds are.
//
// What a command prints for its caller goes to standard output: events, a status, a verdict, a key.
// What it says about itself goes to standard error, each line beginning with `mv-host: `. No line of
// either ever holds a seed.

import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

import { USAGE, claimedBox, parseArgs, standingPlace } from './args.ts';
import type { Call, KeyCall, LogsCall, ReloadCall, RunCall, StatusCall } from './args.ts';
import { addressTowards } from './bind.ts';
import { createCheck, printable } from './check.ts';
import type { HostCheck } from './check.ts';
import { ask, controlPlace, realFolder, serveControl } from './control.ts';
import type { ControlPlace, ControlServer } from './control.ts';
import { Refusal, messageOf } from './errors.ts';
import { createFolderSource } from './folder.ts';
import { sizeOf } from './format.ts';
import { identify, startHost } from './host.ts';
import type { HostOptions, HostStatus, Identified, NodeStanding, RunningHost } from './host.ts';
import { Journal, eventJson, eventLine } from './journal.ts';
import type { HostEvent, JournalEvent, LogsAnswer, LogsQuery } from './journal.ts';
import { defaultKeyPath, loadKey } from './key.ts';
import type { Seeds } from './key.ts';
import { keepPlace, placeFile, readPlace } from './place.ts';
import type { Kept } from './place.ts';
import type { Outcome } from './types.ts';
import { validateFolder } from './validate.ts';
import { LOCAL_PAGE, WORLD_FILE, readWorld } from './world.ts';
import type { WorldFile } from './world.ts';

/**
 * What a command works with besides its words. A test gives its own; the command `mv-host` gives none
 * and gets the process's.
 */
export interface Surroundings {
  /** The environment: `XDG_RUNTIME_DIR`, `XDG_CONFIG_HOME`, `HOME`. */
  env: Record<string, string | undefined>;
  /** Writes one line to standard output. The line is given without its line break. */
  out(line: string): void;
  /** Writes one line to standard error. The line is given without its line break. */
  err(line: string): void;
  /** Starts the host. See `startHost` in `./host.ts`. */
  startHost(options: HostOptions): Promise<RunningHost>;
  /** The public names two seeds give. See `identify` in `./host.ts`. */
  identify(seeds: Seeds): Promise<Identified>;
}

/** How long `reload` waits for its verdict, in milliseconds: a reading and its check, with room to spare. */
const RELOAD_TIMEOUT_MS = 120_000;
/** How often `logs -f` asks for new events, in milliseconds. */
const FOLLOW_EVERY_MS = 500;
/** How long a host that was told to stop is given to leave, in milliseconds. */
const STOP_TIMEOUT_MS = 5_000;
/**
 * The status `run` exits with when the host stopped because something in it threw that nothing caught.
 * It is none of the others: 0 after a signal, 1 for a command that failed, 2 for a refusal, 3 when retired.
 */
const CRASHED_STATUS = 4;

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
 * A wait for the process to be told to stop: Ctrl-C, the terminate signal a service manager sends, or the
 * hang-up a terminal sends when it is closed.
 */
interface StopSignal {
  /** Resolves with the signal's name the first time the process is told. */
  told: Promise<string>;
  /** Stops listening for the signals. */
  off(): void;
}

/**
 * Begins to listen for the signals that stop the process. `again` is called when the process is told a
 * second time, which means: do not wait for anything.
 */
function stopSignal(again: () => void): StopSignal {
  const heard: [string, () => void][] = [];
  const told = new Promise<string>((settle) => {
    let once = false;
    for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
      const listener = (): void => {
        if (once) again();
        once = true;
        settle(signal);
      };
      heard.push([signal, listener]);
      process.on(signal, listener);
    }
  });
  return {
    told,
    off: (): void => {
      for (const [signal, listener] of heard) process.off(signal, listener);
    },
  };
}

/**
 * Begins to listen for what is thrown in this process and caught by nobody: out of a timer, as a tick of
 * the host's world is run from one, out of a callback of a socket, or as a promise that failed unheard.
 * While it listens, such a throw does not end the process then and there, with nothing tidied up:
 * `heard` is called with what was thrown, each time. What it returns stops the listening, and what is
 * thrown after that is the platform's to deal with again.
 */
function uncaught(heard: (error: unknown) => void): () => void {
  process.on('uncaughtException', heard);
  process.on('unhandledRejection', heard);
  return (): void => {
    process.off('uncaughtException', heard);
    process.off('unhandledRejection', heard);
  };
}

/**
 * Resolves after `ms` milliseconds. With `hold`, the wait keeps the process running; without, a process
 * that has nothing else left to do exits before it is over.
 */
function sleep(ms: number, hold: boolean): Promise<void> {
  return new Promise<void>((settle) => {
    const timer = setTimeout(settle, ms);
    if (!hold) timer.unref();
  });
}

/**
 * `mv-host run`. It exits with 0 after a signal, with 3 when the host was retired, with 4 when something
 * in the host threw that nothing caught, and with 2 for a folder that is none or whose block.json does
 * not say the block's size, a box that no block may have where `--corner` puts it, a place to stand that
 * is not in the box, a world file or a key file that is not in order, or a control socket that is taken.
 *
 * However it ends, it ends the same way: `stopping` is printed with the reason, the check that runs is
 * ended, the host gives its block up and says goodbye, for which it has `STOP_TIMEOUT_MS`, and the control
 * socket is removed. After a throw that is done as far as the host still can, and what was thrown is
 * written to standard error. What is thrown while the host is leaving already is written there too, and
 * changes neither the leaving nor the status.
 */
async function run(call: RunCall, surroundings: Surroundings): Promise<number> {
  const folder = resolve(call.folder);
  const place: ControlPlace =
    call.control !== undefined
      ? { path: resolve(call.control), folder: undefined }
      : await controlPlace(folder, surroundings.env);
  await realFolder(folder);
  const warn = (line: string): void => surroundings.err(`mv-host: ${line}`);
  // The size of the box is the folder's to say, so the folder is asked first. It is the size for as long as
  // the host runs: see `Hosting` in the engine for what a later change of it comes to.
  const source = createFolderSource(folder);
  const size = await sizeOf(source);
  const box = call.corner && claimedBox(call.corner, size);
  const at = box && standingPlace(call.at, box);
  const world: WorldFile = call.nodes.length > 0 ? { nodes: call.nodes, page: LOCAL_PAGE } : await readWorld(call.world === undefined ? WORLD_FILE : resolve(call.world));
  const rtcBind = call.rtcBind === 'auto' ? { address: await addressTowards(world.nodes[0].url), port: undefined } : call.rtcBind;
  if (call.rtcBind === 'auto') warn(`--rtc-bind auto: the links to visitors use ${rtcBind.address}`);
  const keyFile = await loadKey(call.key ?? defaultKeyPath(surroundings.env));
  if (keyFile.made) warn(`made the key file ${keyFile.path}`);
  // The place the block stood at the last time, unless the call asks for another.
  const keptFile = placeFile(keyFile.path);
  let kept: Kept | undefined = box ? undefined : await readPlace(keptFile, warn);
  if (call.near && call.near.join() !== kept?.near?.join()) kept = undefined;
  const near = call.near ?? kept?.near ?? null;
  const ground = box
    ? { box, at }
    : {
        place: {
          size: [size[0], size[2], size[1]] as [number, number, number],
          near: near ?? ([0, 0] as [number, number]),
          ...(kept === undefined ? {} : { before: claimedBox(kept.corner, kept.size) }),
        },
      };

  const journal = new Journal();
  journal.listen((event: JournalEvent) => surroundings.out(call.json ? eventJson(event) : eventLine(event)));

  // The socket is made before the host starts, so that a second host for the folder claims nothing.
  // Whoever asks before the host runs is answered once it does.
  let running: (host: RunningHost) => void = () => {};
  const host = new Promise<RunningHost>((settle) => void (running = settle));
  const control: ControlServer = await serveControl(place, {
    status: async (): Promise<HostStatus> => (await host).status(),
    reload: async (): Promise<Outcome> => (await host).reload(),
    logs: (query: LogsQuery): LogsAnswer => journal.answer(query),
  });
  // Told twice, the process does not wait for the host to leave.
  const signal = stopSignal(() => {
    control.closeNow();
    process.exit(0);
  });
  // The first throw that nothing caught ends the host; one that comes while it leaves is only said.
  let broke: (error: unknown) => void = () => {};
  const crashed = new Promise<{ error: unknown }>((settle) => void (broke = (error): void => settle({ error })));
  let leaving = false;
  const calm = uncaught((error: unknown): void => {
    if (leaving) surroundings.err(`mv-host: the host failed while it left: ${thrownText(error)}`);
    else broke(error);
  });
  // Nothing is served that was not checked: a host has no way to be started without its check.
  const check: HostCheck = createCheck();

  try {
    // What is reported before the host has said who it is waits, so that `started` is the first line.
    let early: { event: HostEvent; t: number }[] | undefined = [];
    // And nothing is printed after `stopping`: what happens while the host leaves is its leaving.
    let stopping = false;
    const startedAt = Date.now();
    const starting = surroundings.startHost({
      folder,
      source,
      check,
      nodes: world.nodes,
      page: world.page,
      ...ground,
      maxVisitors: call.maxVisitors,
      identity: keyFile.seeds,
      rtc: { bind: rtcBind.address, port: rtcBind.port, ...(call.hideIp ? { hideIp: true } : {}) },
      uploadBytesPerSecond: call.uploadBytesPerSecond,
      hostHalf: call.hostHalf,
      report: (event: HostEvent): void => {
        if (event.event === 'block-placed') {
          const [x, z] = event.box;
          keepPlace(keptFile, { corner: [x, z], size, near }, warn);
        }
        if (stopping) return;
        if (early) early.push({ event, t: Date.now() });
        else journal.add(event);
      },
      warn,
    });
    // A host that fails to start while the process is being stopped has nobody left to tell.
    starting.catch(() => {});
    const started = await Promise.race([starting, signal.told, crashed]);
    if (typeof started === 'string' || 'error' in started) {
      // Told to stop, or broken, before the host ran: nothing was printed of it, and nothing is now. The
      // host that is still starting is waited for and stopped, so that it leaves as any other does.
      if (typeof started !== 'string') {
        surroundings.err(`mv-host: the host failed while it started: ${thrownText(started.error)}`);
      }
      stopping = true;
      leaving = true;
      const left = starting.then((host) => host.stop()).catch(() => {});
      await Promise.race([Promise.all([left, check.stop()]), sleep(STOP_TIMEOUT_MS, false)]);
      return typeof started === 'string' ? 0 : CRASHED_STATUS;
    }

    const now = started.status();
    journal.add(
      {
        event: 'started',
        folder,
        key: now.key,
        identity: now.identity,
        box: box ?? null,
        maxVisitors: call.maxVisitors,
        control: place.path,
      },
      startedAt,
    );
    for (const { event, t } of early) journal.add(event, t);
    early = undefined;
    running(started);

    const ended = await Promise.race([signal.told, started.retired.then((): null => null), crashed]);
    if (ended === null) journal.add({ event: 'stopping', reason: 'retired' });
    else if (typeof ended === 'string') journal.add({ event: 'stopping', reason: 'signal', signal: ended });
    else {
      journal.add({ event: 'stopping', reason: 'crashed', error: messageOf(ended.error) });
      surroundings.err(`mv-host: the host failed: ${thrownText(ended.error)}`);
    }
    stopping = true;
    leaving = true;
    // The host stops first, so that it takes nothing more from a check, and then the check is ended. A
    // host that broke may break again as it leaves, which changes nothing about what is done here.
    const left = started.stop().catch((error: unknown) => {
      surroundings.err(`mv-host: the host failed while it left: ${thrownText(error)}`);
    });
    await Promise.race([Promise.all([left, check.stop()]), sleep(STOP_TIMEOUT_MS, false)]);
    if (ended === null) return 3;
    return typeof ended === 'string' ? 0 : CRASHED_STATUS;
  } finally {
    await control.close();
    signal.off();
    calm();
  }
}

/**
 * What was thrown, for the person who runs the host: where it was thrown from if it says so, which is
 * the error's own text and the path it took through the program, and else what it says.
 */
function thrownText(error: unknown): string {
  return error instanceof Error && typeof error.stack === 'string' ? error.stack : messageOf(error);
}

/** The contract a block's program is written against: the one file it is written in. */
const CONTRACT = new URL('../../../engine/program.d.ts', import.meta.url);

/** `mv-host --api`: prints the contract, as the file holds it. */
async function api(surroundings: Surroundings): Promise<number> {
  surroundings.out((await readFile(CONTRACT, 'utf8')).trimEnd());
  return 0;
}

/** The path of the control socket a command speaks to: the one it was given, or the folder's usual one. */
async function controlOf(
  call: { folder: string | undefined; control: string | undefined },
  surroundings: Surroundings,
): Promise<string> {
  if (call.control !== undefined) return resolve(call.control);
  return (await controlPlace(resolve(call.folder ?? ''), surroundings.env)).path;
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
 * `not loaded, nothing in force`, and exits with 1.
 */
async function reload(call: ReloadCall, surroundings: Surroundings): Promise<number> {
  const path = await controlOf(call, surroundings);
  const outcome = membersOf(await ask(path, { cmd: 'reload' }, RELOAD_TIMEOUT_MS));
  if (outcome.ok === true) {
    surroundings.out(`${outcome.changed === true ? 'loaded' : 'unchanged'} ${String(outcome.manifest)}`);
    return 0;
  }
  for (const line of stringsOf(outcome.errors)) surroundings.out(line);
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
    : program.state;
  return [
    `program    ${how}, epoch ${program.epoch}, ${program.welcomed} welcomed, ${program.inside} inside`,
    ...(lastEnd === null ? [] : [`last end   epoch ${lastEnd.epoch}, ${printable(lastEnd.why)}: ${printable(lastEnd.message)}`]),
    `messages   ${counters.framesIn} in, ${counters.framesRefused} refused, ${counters.events} events, ${counters.framesOut} out, ${counters.framesUnsent} unsent, ${counters.welcomes} welcomes`,
  ];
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
  'not-owner': "the node says this ground is another node's, so the world file here is not the one the node has: get the newest, and start the host again",
};

/** A status as lines of text for a person. */
function statusLines(now: HostStatus): string[] {
  const { box, maxVisitors, live, refused, place } = now.block;
  const lines = [
    `key        ${now.key}`,
    `identity   ${now.identity}`,
    ...now.nodes.map((node) => `node       ${node.id} ${node.url} ${nodeSaid(node)}`),
    `block      ${box === null ? 'looking for a place' : box.join(',')}, at most ${maxVisitors} visitors, ${live ? 'live' : 'not live'}${refused == null ? '' : `: ${REFUSED[refused] ?? printable(refused)}`}`,
    // A host of another version says nothing of the place, nor why it was refused.
    ...(place == null ? [] : [`place      ${place.text}`]),
    `scene      ${now.scene ?? 'none'}${now.scene === null ? '' : `, ${now.files} ${now.files === 1 ? 'file' : 'files'}`}`,
    ...(now.outside === null
      ? []
      : [`outside    ${now.outside.drawn ? `${now.outside.vertices} vertices, ${now.outside.triangles} triangles, ${Math.ceil(now.outside.ms)} ms` : 'none: the program draws no outside'}`]),
    `visitors   ${now.visitors.length}, serving ${now.serving}`,
    ...now.visitors.map((peer) => `visitor    ${peer}`),
    `links      ${now.links.open} open, ${now.links.opening} opening`,
    ...programLines(now.program),
    `counters   ${Object.entries(now.counters).map(([name, value]) => `${name} ${value}`).join(', ')}`,
  ];
  if (now.folderErrors.length > 0) lines.push('folder errors:', ...now.folderErrors.map((line) => `  ${line}`));
  return lines;
}

/**
 * `mv-host status`: what the running host is doing. With `--json` it prints the `HostStatus` as one
 * line of JSON, exactly as the host gave it; without, as lines of text.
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
    for (const line of statusLines(members as unknown as HostStatus)) surroundings.out(line);
  } catch {
    throw new Error('the host answered with something that is not a status');
  }
  return 0;
}

/**
 * `mv-host key`: makes the key file if nothing is there, and prints two lines, `identity <64 hex
 * digits>` and `device <64 hex digits>`: the public names the file's two seeds give. Whether the file
 * was made is said on standard error.
 */
async function key(call: KeyCall, surroundings: Surroundings): Promise<number> {
  const keyFile = await loadKey(call.key ?? defaultKeyPath(surroundings.env));
  if (keyFile.made) surroundings.err(`mv-host: made the key file ${keyFile.path}`);
  const names = await surroundings.identify(keyFile.seeds);
  surroundings.out(`identity ${names.identity}`);
  surroundings.out(`device ${names.key}`);
  return 0;
}
