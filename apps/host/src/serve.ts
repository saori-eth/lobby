// `mv-host serve`: the blocks of a list (./list.ts), all hosted in this one process.
//
// A process costs far more than a block in it: the runtime, the engine and the client are there once however many
// blocks there are. What a block has of its own is its key, its connections to the nodes, its socket for visitors and, if
// it runs scripts, the child process of its host half, in which its program can break nothing but itself.
//
// EACH BLOCK STANDS ALONE. It is hosted as `mv-host run` would (./block.ts), with a control socket of its own, so that
// `mv-host status`, `logs` and `reload` reach it by its folder. All that is done for it is done in its name (./whose.ts):
// what is thrown there and caught by nobody ends that block's host and no other. A block whose host broke or could not be
// started is tried again after a while, each time later (`WAITS_MS`), and the others go on meanwhile. One whose place
// another host with the same key took is left alone, since the two would take it from each other for ever.
//
// WHAT ENDS THE PROCESS is a signal, a throw that is nobody's, and one out of the client's WASM module, whose memory
// all of the blocks share and which may hold anything after it. Whatever started the process then starts it again.
//
// THE LIST ITSELF has a control socket too, by its path: `mv-host status <list>` says how each block stands, and
// `mv-host reload <list>` reads the list again. Blocks that are new are started, those that are gone are stopped, those
// whose entry changed are stopped and started, and nobody in another block notices.

import { resolve } from 'node:path';

import type { ServeCall } from './args.ts';
import { addressTowards } from './bind.ts';
import { openBlock } from './block.ts';
import type { Block, Stop, Surroundings } from './block.ts';
import { controlPlace, serveControl } from './control.ts';
import { messageOf } from './errors.ts';
import { defaultCertificates, shareFiles } from './files.ts';
import type { FilesSaid, SharedFiles } from './files.ts';
import type { HostStatus } from './host.ts';
import { eventJson, eventLine } from './journal.ts';
import { callOf, readList } from './list.ts';
import type { List, Listed } from './list.ts';
import { CRASHED_STATUS, STOP_TIMEOUT_MS, sleep, stopSignal, thrownText, uncaught } from './signals.ts';
import { inName, whoseThrow } from './whose.ts';
import { WORLD_FILE, reached, readWorld } from './world.ts';

/** How long a block that failed waits before it is tried again: after its first failure, its second, and so on. The last is for all that follow. */
const WAITS_MS = [1_000, 5_000, 30_000, 300_000];
/** How long a block has to have been hosted for its next failure to count as the first. */
const STEADY_MS = 60_000;

/** How one block of a list stands. */
export interface BlockStanding {
  name: string;
  owner: string;
  folder: string;
  /**
   * `starting`; `running`; `waiting` (it failed, and is tried again in `retryMs`); `retired` (another host with its key
   * took its place, and it is left alone until the list is read again); or `stopped`.
   */
  state: 'starting' | 'running' | 'waiting' | 'retired' | 'stopped';
  /** Why it is not running, or `null`. */
  why: string | null;
  retryMs: number | null;
  /** What its host says of itself, as `mv-host status` of its folder gives it. `null` while it does not run. */
  host: HostStatus | null;
}

/** What `mv-host status` of a list gives. */
export interface ListStatus {
  /** The list, as an absolute path. */
  list: string;
  /** How the address stands that all of the blocks are under. */
  https: FilesSaid;
  blocks: BlockStanding[];
}

/** What reading the list again came to. `list` is its path. */
export type ListReload =
  /** The names of the blocks that were started, stopped and started anew. `restart` is whether what they share changed too, which only a new start of the process takes up. */
  | { ok: true; list: string; started: string[]; stopped: string[]; changed: string[]; restart: boolean }
  /** The list is not in order, and all is as it was. */
  | { ok: false; list: string; errors: string[] };

/** A block of the list that is being hosted, or tried to be. */
interface Kept {
  entry: Listed;
  standing(): BlockStanding;
  /** Tries a block that is waiting or retired again now. */
  again(): void;
  /** Ends it, and resolves once nothing of it is left. */
  stop(why: Stop): Promise<void>;
  closeNow(): void;
}

/** Runs `work`s one after another. */
function taking(): <T>(work: () => Promise<T>) => Promise<T> {
  let last: Promise<unknown> = Promise.resolve();
  return (work) => {
    const mine = last.then(work);
    last = mine.catch(() => {});
    return mine;
  };
}

/** Carries out `mv-host serve`. It exits with 0 after a signal, with 2 for a list, a world file or an address that is not in order, and with 4 when it broke as a whole. */
export async function serve(call: ServeCall, surroundings: Surroundings): Promise<number> {
  const path = resolve(call.list);
  const warn = (line: string): void => surroundings.err(`mv-host: ${line}`);
  let list = await readList(path);
  const world = await readWorld(list.world ?? WORLD_FILE);
  const address = list.bind === 'auto' ? await addressTowards(...reached(world.nodes, list.reach).map(({ url }) => url)) : list.bind.address;
  const place = call.control !== undefined ? { path: resolve(call.control), folder: undefined } : await controlPlace(path, surroundings.env, true);

  let breaks: (error: unknown) => void = () => {};
  const broken = new Promise<Stop>((settle) => {
    breaks = (error) => {
      warn(`the whole host failed: ${thrownText(error)}`);
      settle({ reason: 'crashed', error: messageOf(error) });
    };
  });

  const blocks = new Map<string, Kept>();
  const inTurn = taking();
  const reading = taking();
  let files: SharedFiles | undefined;
  /** Starts hosting a block of the list as it is now. */
  const keep = (entry: Listed): void => {
    const { name } = entry;
    blocks.set(name, keeping(entry, {
      open: () =>
        openBlock(
          callOf(entry, list, address),
          surroundings,
          {
            event: (event) => surroundings.out(call.json ? `{"block":${JSON.stringify(name)},${eventJson(event).slice(1)}` : `${name} ${eventLine(event)}`),
            warn: (line) => warn(`${name}: ${line}`),
          },
          { owner: entry.owner, files: files!.serves(name), storage: entry.storage, traffic: entry.traffic, turn: inTurn },
        ),
      warn: (line) => warn(`${name}: ${line}`),
      breaks,
    }));
  };

  const reload = async (): Promise<ListReload> => {
    let next: List;
    try {
      next = await readList(path);
    } catch (error) {
      return { ok: false, list: path, errors: [messageOf(error)] };
    }
    const wanted = new Map(next.blocks.map((entry) => [entry.name, entry]));
    const gone = [...blocks.values()].filter(({ entry }) => wanted.get(entry.name)?.written !== entry.written);
    // What is started may need the folder, the key or the port of what is stopped.
    await Promise.all(gone.map((kept) => kept.stop({ reason: 'list' })));
    for (const { entry } of gone) blocks.delete(entry.name);
    const restart = next.shared !== list.shared;
    // What the blocks share is as it was when the process started.
    list = { ...list, blocks: next.blocks };
    const started = next.blocks.filter(({ name }) => !blocks.has(name));
    for (const kept of blocks.values()) kept.again();
    for (const entry of started) keep(entry);
    const was = new Set(gone.map(({ entry }) => entry.name));
    const names = (entries: Listed[], both: boolean): string[] => entries.map(({ name }) => name).filter((name) => (was.has(name) && wanted.has(name)) === both);
    return { ok: true, list: path, started: names(started, false), stopped: names(gone.map(({ entry }) => entry), false), changed: names(started, true), restart };
  };

  const control = await serveControl(place, {
    status: async (): Promise<ListStatus> => ({ list: path, https: files!.status(), blocks: [...blocks.values()].map((kept) => kept.standing()) }),
    reload: () => reading(reload),
    logs: () => {
      throw new Error('each block of the list has events of its own: ask with its folder, mv-host logs <folder>');
    },
  });
  const signal = stopSignal(() => {
    control.closeNow();
    for (const kept of blocks.values()) kept.closeNow();
    process.exit(0);
  });
  const calm = uncaught((error) => (whoseThrow() ?? breaks)(error));
  try {
    files = await shareFiles({ how: list.files, folder: defaultCertificates(surroundings.env) }, { bind: address, port: list.bind === 'auto' ? undefined : list.bind.port, announce: list.announce });
    for (const entry of list.blocks) keep(entry);
    warn(`hosts ${list.blocks.length} ${list.blocks.length === 1 ? 'block' : 'blocks'} of ${path}: mv-host status ${path} says how each one stands`);
    const ended = await Promise.race([signal.told.then((name): Stop => ({ reason: 'signal', signal: name })), broken]);
    // A block that will not leave is not waited for much longer than one is given to.
    await Promise.race([Promise.all([...blocks.values()].map((kept) => kept.stop(ended))), sleep(2 * STOP_TIMEOUT_MS, false)]);
    return ended.reason === 'crashed' ? CRASHED_STATUS : 0;
  } finally {
    await Promise.all([files?.stop(), control.close()]);
    signal.off();
    calm();
  }
}

/** Hosts one block until it is told to stop, over and over if need be. `open` makes it ready each time. */
function keeping(entry: Listed, { open, warn, breaks }: { open(): Promise<Block>; warn(line: string): void; breaks(error: unknown): void }): Kept {
  let state: BlockStanding['state'] = 'starting';
  let why: string | null = null;
  let retryAt: number | undefined;
  /** The block while it is hosted. */
  let hosted: Block | undefined;
  let stopping: Stop | undefined;
  let tell: (stop: Stop) => void = () => {};
  const stopped = new Promise<Stop>((settle) => void (tell = settle));
  let wake: () => void = () => {};

  /** Hosts the block once, in a name of its own: what is thrown later in what is left of this time is no other time's. */
  const once = async (): Promise<'stopped' | 'retired' | 'crashed'> => {
    let block: Block | undefined;
    let fails: (error: unknown) => void = () => {};
    const failed = new Promise<never>((_, refuse) => void (fails = refuse));
    failed.catch(() => {});
    const broke = (error: unknown): void => {
      // It is thrown by WASM alone: the memory of the client is every block's.
      if (error instanceof Error && error.name === 'RuntimeError') breaks(error);
      why = `its host failed: ${messageOf(error)}`;
      if (block === undefined) fails(error);
      else block.broke(error);
    };
    return inName(broke, async () => {
      const opening = open();
      try {
        block = await Promise.race([opening, failed]);
      } catch (error) {
        opening.then((late) => late.closeNow(), () => {});
        throw error;
      }
      if (stopping !== undefined) {
        block.closeNow();
        return 'stopped';
      }
      hosted = block;
      try {
        return await block.host(stopped);
      } finally {
        hosted = undefined;
      }
    });
  };

  const run = async (): Promise<void> => {
    let failures = 0;
    /** What was said of it last, so that a failure that repeats is said once. */
    let said: string | undefined;
    while (stopping === undefined) {
      [state, retryAt] = ['starting', undefined];
      const since = Date.now();
      let ended: 'stopped' | 'retired' | 'crashed' | 'refused';
      try {
        ended = await once();
      } catch (error) {
        ended = 'refused';
        why = messageOf(error);
      }
      if (ended === 'stopped' || stopping !== undefined) break;
      const waiting = new Promise<void>((settle) => void (wake = settle));
      if (ended === 'retired') {
        [state, why] = ['retired', 'another host with its key took its place'];
        warn(`${why}. It is left alone until the list is read again`);
        await waiting;
        continue;
      }
      if (Date.now() - since >= STEADY_MS) [failures, said] = [0, undefined];
      const wait = WAITS_MS[Math.min(failures, WAITS_MS.length - 1)]!;
      failures += 1;
      [state, retryAt] = ['waiting', Date.now() + wait];
      if (why !== null && why !== said) warn(`${ended === 'refused' ? 'it cannot be hosted: ' : ''}${why}. It is tried again until it can be`);
      said = why ?? undefined;
      const timer = setTimeout(wake, wait);
      await waiting;
      clearTimeout(timer);
    }
    [state, retryAt] = ['stopped', undefined];
  };
  const done = run();

  return {
    entry,
    standing() {
      const host = hosted?.status() ?? null;
      const now = host === null ? state : 'running';
      return {
        name: entry.name,
        owner: entry.owner,
        folder: entry.call.folder,
        state: now,
        why: now === 'running' ? null : why,
        retryMs: retryAt === undefined ? null : Math.max(0, retryAt - Date.now()),
        host,
      };
    },
    again: () => wake(),
    stop(reason) {
      stopping ??= reason;
      tell(stopping);
      wake();
      return done;
    },
    closeNow: () => hosted?.closeNow(),
  };
}
