// One block, hosted from its call to its end: what `mv-host run` does with the one it is given (./main.ts), and
// `mv-host serve` with each block of its list (./serve.ts).
//
// `openBlock` does what comes before the host: it writes the guides for whoever builds into the folder (./guides.ts),
// reads the size of the box from the folder's block.json, the world's list, the key file, the secrets and the store, and
// makes the block's control socket, which nobody else may have. What is not in order is refused there, and nothing was
// claimed. `host` of what it gives then runs the host (./host.ts) until it ends, whichever way.
//
// It listens for no signal and for no throw that nothing caught, since both reach the whole process: whoever runs the
// block hands them on.

import { resolve } from 'node:path';

import { claimedBox, standingPlace } from './args.ts';
import type { RunCall } from './args.ts';
import { addressTowards } from './bind.ts';
import { createCheck } from './check.ts';
import type { HostCheck } from './check.ts';
import { controlPlace, realFolder, serveControl } from './control.ts';
import type { ControlPlace, ControlServer } from './control.ts';
import { Refusal, messageOf } from './errors.ts';
import { defaultCertificates } from './files.ts';
import type { FilesHost, HostFiles } from './files.ts';
import { createFolderSource } from './folder.ts';
import { sizeOf } from './format.ts';
import { writeGuides } from './guides.ts';
import { RENEW } from './host.ts';
import type { HostOptions, HostStatus, Identified, RunningHost } from './host.ts';
import { Journal } from './journal.ts';
import type { HostEvent, JournalEvent, LogsAnswer, LogsQuery } from './journal.ts';
import { defaultKeyPath, loadKey } from './key.ts';
import type { KeyFile, Seeds } from './key.ts';
import { Storage, Traffic, trafficFile } from './limits.ts';
import { keepPlace, placeFile, readPlace } from './place.ts';
import type { Kept } from './place.ts';
import { loadSecrets } from './secrets.ts';
import type { Secrets } from './secrets.ts';
import { STOP_TIMEOUT_MS, sleep, thrownText } from './signals.ts';
import { defaultStorePath, openStore } from './store.ts';
import type { HostStore } from './store.ts';
import type { Box, FolderCheck, Outcome } from './types.ts';
import { LOCAL_PAGE, WORLD_FILE, publishedList, reached, readWorld } from './world.ts';
import type { WorldFile } from './world.ts';

/**
 * What a command works with besides its words. A test gives its own; the command `mv-host` gives none
 * and gets the process's.
 */
export interface Surroundings {
  /** The environment: `XDG_RUNTIME_DIR`, `XDG_CONFIG_HOME`, `XDG_DATA_HOME`, `HOME`. */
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

/** What a block of a list has that no call of `run` says. */
export interface Given {
  /** The identity its key file must be of: whose block it is. */
  owner: string;
  /** Serves its files and links, at an address it shares with the other blocks (`SharedFiles` of ./files.ts). */
  files(host: FilesHost): Promise<HostFiles>;
  /** The most it may keep, and the most it may send in a day, in bytes (./limits.ts). `undefined` for no limit. */
  storage: number | undefined;
  traffic: number | undefined;
  /** Runs `work` once no other block's is running: each check of a folder starts a child process. */
  turn<T>(work: () => Promise<T>): Promise<T>;
}

/** Who is told what a block has to say. */
export interface Told {
  /** Hears each event, in the order they are written down (`Journal`). */
  event(event: JournalEvent): void;
  /** Hears what is no event, one sentence for the person who runs the host. */
  warn(line: string): void;
}

/** Why a host is told to stop: by a signal, since the list no longer has the block as it was, or since the process it shares with others broke. */
export type Stop = { reason: 'signal'; signal: string } | { reason: 'list' } | { reason: 'crashed'; error: string };

/** A throw that nothing caught, before it is known what comes of it. */
interface Thrown {
  thrown: unknown;
}

/** A block that is ready to be hosted. */
export interface Block {
  /**
   * Hosts the block until `stop` comes, another host with the same key takes its place (`retired`) or `broke` is told of
   * something (`crashed`), and resolves once the host has left. It rejects if the host cannot be started. Either way
   * nothing of the block is left. It is called once.
   *
   * However it ends, it ends the same way: `stopping` is written down with the reason, the check that runs is ended, the
   * host gives its block up and says goodbye, for which it has `STOP_TIMEOUT_MS`, and the control socket is removed.
   * After a throw that is done as far as the host still can.
   */
  host(stop: Promise<Stop>): Promise<'stopped' | 'retired' | 'crashed'>;
  /**
   * Hears what something of the block threw and nobody caught. The first one ends the host; what comes while the host
   * leaves is only said, and changes neither the leaving nor how it ended.
   */
  broke(error: unknown): void;
  /** What the host is doing, or `undefined` before it runs. */
  status(): HostStatus | undefined;
  /** Lets go of the control socket at once and writes what the store holds, for a process that is about to exit without waiting. */
  closeNow(): void;
}

/** Makes a block ready to be hosted as `call` says. It throws a `Refusal` for a call, a folder or a file that is not in order, or a control socket that is taken. */
export async function openBlock(call: RunCall, surroundings: Surroundings, { event: heard, warn }: Told, given?: Given): Promise<Block> {
  const folder = resolve(call.folder);
  const place: ControlPlace =
    call.control !== undefined
      ? { path: resolve(call.control), folder: undefined }
      : await controlPlace(folder, surroundings.env);
  await realFolder(folder);
  // The guides for whoever builds in the folder, as this checkout has them (./guides.ts), written one time after the
  // other. What keeps them from being written is said once, and the folder is served all the same.
  let unwritten: string | undefined;
  let writing = Promise.resolve();
  const guide = (): Promise<void> =>
    (writing = writing.then(() =>
      writeGuides(folder).then(
        () => void (unwritten = undefined),
        (error: unknown) => {
          const line = `the guides for whoever builds in the folder cannot be written into it: ${messageOf(error)}`;
          if (line !== unwritten) warn(line);
          unwritten = line;
        },
      ),
    ));
  await guide();
  // The size of the box is the folder's to say, so the folder is asked first. It is the size for as long as
  // the host runs: see `HostBlock` in the engine for what a later change of it comes to.
  const source = createFolderSource(folder);
  const size = await sizeOf(source);
  const world: WorldFile = call.nodes.length > 0 ? { nodes: call.nodes, areas: [], page: LOCAL_PAGE } : await readWorld(call.world === undefined ? WORLD_FILE : resolve(call.world));
  // The rules of the box are those of the area it is in, if the world hands its district to one.
  const box = call.corner && claimedBox(call.corner, size, world.areas);
  const at = box && standingPlace(call.at, box);
  const list = publishedList(world);
  const reach = call.reach ?? [];
  for (const { id } of reach) {
    if (!world.nodes.some((node) => node.id === id)) warn(`--reach: the node ${id} is not on the list of nodes. Its address is used if it comes onto it`);
  }
  const rtcBind = call.rtcBind === 'auto' ? { address: await addressTowards(...reached(world.nodes, reach).map(({ url }) => url)), port: undefined } : call.rtcBind;
  const keyFile = given === undefined ? await loadKey(call.key ?? defaultKeyPath(surroundings.env)) : await ownersKey(call.key!, given.owner, surroundings);
  if (keyFile.made) warn(`made the key file ${keyFile.path}`);
  const names = 'certificate' in keyFile.seeds ? await certified(keyFile.path, keyFile.seeds, surroundings) : undefined;
  const storage = given?.storage === undefined ? undefined : new Storage(given.storage);
  const traffic = given?.traffic === undefined ? undefined : new Traffic(trafficFile(keyFile.path), given.traffic, warn);
  // The host half's store is opened before anything is claimed, so that one that cannot be read stops the
  // start. Its usual place is named by the identity, which is asked of the seeds as `mv-host key` asks it.
  // So are the secrets the half may name, if there is a file of them.
  let store: HostStore | undefined;
  let secrets: Secrets | undefined;
  if (call.hostHalf) {
    const identity = (names ?? (await surroundings.identify(keyFile.seeds))).identity;
    // The secrets are read first: a file that is not in order stops the start before the store is opened.
    secrets = call.secrets === undefined ? undefined : loadSecrets(resolve(call.secrets), warn);
    const opened = openStore(call.store !== undefined ? resolve(call.store) : defaultStorePath(surroundings.env, identity), warn, undefined, storage && (() => storage.room()));
    storage?.counts(() => opened.bytes);
    store = opened;
  }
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
          // As it was kept, also where the rules no longer allow a block: the host then moves it.
          ...(kept === undefined ? {} : { before: [kept.corner[0], kept.corner[1], kept.size[0], kept.size[2], kept.size[1]] as Box }),
        },
      };

  const journal = new Journal();
  journal.listen(heard);

  // The socket is made before the host starts, so that a second host for the folder claims nothing.
  // Whoever asks before the host runs is answered once it does.
  let runs: RunningHost | undefined;
  let running: (host: RunningHost) => void = () => {};
  const host = new Promise<RunningHost>((settle) => void (running = settle));
  let control: ControlServer;
  try {
    control = await serveControl(place, {
      status: async (): Promise<HostStatus> => (await host).status(),
      reload: async (): Promise<Outcome> => (await host).reload(),
      logs: (query: LogsQuery): LogsAnswer => journal.answer(query),
    });
  } catch (error) {
    store?.close();
    throw error;
  }

  // The first throw that nothing caught ends the host; one that comes while it leaves is only said.
  let first: (error: unknown) => void = () => {};
  const crashed = new Promise<Thrown>((settle) => void (first = (thrown): void => settle({ thrown })));
  let leaving = false;
  // Nothing is served that was not checked: a host has no way to be started without its check.
  const check: HostCheck = createCheck();
  const inTurn: FolderCheck = given === undefined ? check : (reading, files) => given.turn(() => check(reading, files));

  /** Runs the host. `host` below does, and tidies up after it. */
  const run = async (stop: Promise<Stop>): Promise<'stopped' | 'retired' | 'crashed'> => {
    // What is reported before the host has said who it is waits, so that `started` is the first line.
    let early: { event: HostEvent; t: number }[] | undefined = [];
    // And nothing is printed after `stopping`: what happens while the host leaves is its leaving.
    let stopping = false;
    const startedAt = Date.now();
    const starting = surroundings.startHost({
      folder,
      ...(surroundings.env.DISCORD_WEBHOOK_URL ? { discordWebhook: surroundings.env.DISCORD_WEBHOOK_URL } : {}),
      source,
      check: storage === undefined ? inTurn : storage.checks(inTurn),
      nodes: world.nodes,
      ...(world.areas.length > 0 ? { areas: world.areas } : {}),
      ...(call.reach ? { reach } : {}),
      ...(list === undefined ? {} : { follows: { url: list }, worldApi: () => void guide() }),
      page: world.page,
      ...ground,
      maxVisitors: call.maxVisitors,
      identity: keyFile.seeds,
      rtc: { bind: rtcBind.address, port: rtcBind.port, ...(call.announce !== undefined ? { announce: call.announce } : {}) },
      files: given?.files ?? { how: call.files, folder: defaultCertificates(surroundings.env) },
      ...(storage === undefined && traffic === undefined ? {} : { limits: { storage, traffic } }),
      uploadBytesPerSecond: call.uploadBytesPerSecond,
      hostHalf: call.hostHalf,
      ...(store === undefined ? {} : { store }),
      ...(secrets === undefined ? {} : { secrets }),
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
    // A host that fails to start while it is being stopped has nobody left to tell.
    starting.catch(() => {});
    const started = await Promise.race([starting, stop, crashed]);
    if ('reason' in started || 'thrown' in started) {
      // Told to stop, or broken, before the host ran: nothing was printed of it, and nothing is now. The
      // host that is still starting is waited for and stopped, so that it leaves as any other does.
      if ('thrown' in started) warn(`the host failed while it started: ${thrownText(started.thrown)}`);
      stopping = true;
      leaving = true;
      const left = starting.then((host) => host.stop()).catch(() => {});
      await Promise.race([Promise.all([left, check.stop()]), sleep(STOP_TIMEOUT_MS, false)]);
      return 'thrown' in started ? 'crashed' : 'stopped';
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
    runs = started;
    running(started);

    const ended = await Promise.race([stop, started.retired.then((): null => null), crashed]);
    if (ended === null) journal.add({ event: 'stopping', reason: 'retired' });
    else if ('thrown' in ended) {
      journal.add({ event: 'stopping', reason: 'crashed', error: messageOf(ended.thrown) });
      warn(`the host failed: ${thrownText(ended.thrown)}`);
    } else journal.add({ event: 'stopping', ...ended });
    stopping = true;
    leaving = true;
    // The host stops first, so that it takes nothing more from a check, and then the check is ended. A
    // host that broke may break again as it leaves, which changes nothing about what is done here.
    const left = started.stop().catch((error: unknown) => {
      warn(`the host failed while it left: ${thrownText(error)}`);
    });
    await Promise.race([Promise.all([left, check.stop()]), sleep(STOP_TIMEOUT_MS, false)]);
    return ended === null ? 'retired' : 'thrown' in ended ? 'crashed' : 'stopped';
  };

  return {
    async host(stop) {
      try {
        return await run(stop);
      } finally {
        // The host closes it as it stops; this is for a host that never started, or did not finish leaving.
        store?.close();
        await control.close();
      }
    },
    broke(error) {
      if (leaving) warn(`the host failed while it left: ${thrownText(error)}`);
      else first(error);
    },
    status: () => runs?.status(),
    closeNow() {
      control.closeNow();
      store?.close();
    },
  };
}

/** The key file at `path`, if it is of the identity `owner`. One that is not there is not made: nobody would have given its identity the block. */
async function ownersKey(path: string, owner: string, surroundings: Surroundings): Promise<KeyFile> {
  const keyFile = await loadKey(path, false);
  const { identity } = 'certificate' in keyFile.seeds ? await certified(path, keyFile.seeds, surroundings) : await surroundings.identify(keyFile.seeds);
  if (identity !== owner) throw new Refusal(`"owner" is ${owner}, and the key file ${path} is of the identity ${identity}`);
  return keyFile;
}

/**
 * Who a key file that a page made names, once its certificate was found to be for its device seed and not run
 * out. It throws a `Refusal` with status 2 that says what to do when it is not.
 */
export async function certified(path: string, seeds: Seeds, surroundings: Surroundings): Promise<Identified> {
  try {
    return await surroundings.identify(seeds);
  } catch (error) {
    throw new Refusal(`the key file ${path} cannot be used: ${messageOf(error)}. ${RENEW[0]!.toUpperCase()}${RENEW.slice(1)}`);
  }
}
