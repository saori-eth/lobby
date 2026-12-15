// Where the command line meets the engine: the two functions of `apps/host` that run it.
//
// `mv-host run` reads its flags, loads the key file, makes the folder source, the check, the journal and
// the control socket, and then calls `startHost` here with all of it. `startHost` makes a host world
// (`engine/createHostWorld.ts`) of a transport, the client state machine's module, the folder format and
// what it was handed, hands the world what runs the program's host half in a child process, turns what
// the world's systems emit into the events `run` prints, and gives back the few things `run` does with
// a host that runs. `mv-host key` calls `identify` here.
//
// Neither function prints, logs, reports or throws a seed: the seeds go to the state machine and nowhere
// else, and the engine keeps none of them.

import initClient, { ClientOptions, WebClient } from '../../../engine/wasm/mv_client_web.js';

import type { NodeAddress } from './args.ts';
import { hostProgram, hostWorld } from './engine.ts';
import { Refusal, messageOf } from './errors.ts';
import { clientModule, loadFormat } from './format.ts';
import { cut } from './journal.ts';
import type { HostEvent, OutsideSaid, PlaceSaid } from './journal.ts';
import type { Seeds } from './key.ts';
import { placeSaid } from './place.ts';
import { createTransport } from './transport.ts';
import type { HostTransport, MakeTransport } from './transport.ts';
import type { Box, FolderCheck, FolderSource, Outcome, Outside, Placing } from './types.ts';

/** How long before its certificate runs out a host begins to say so, in milliseconds: three days. */
const CERTIFICATE_WARNING_MS = 3 * 24 * 60 * 60 * 1000;
/** How often a host looks at how long its certificate still has, in milliseconds. */
const CERTIFICATE_LOOK_MS = 60 * 60 * 1000;
/** How long after it has said that its certificate runs out a host says so again, in milliseconds: a day. */
const CERTIFICATE_REPEAT_MS = 24 * 60 * 60 * 1000;

/**
 * How many lines of its program a host writes down: this many a minute in the long run, and at most
 * `PROGRAM_LINES_AT_ONCE` in one go after it was quiet. The gate around the program lets through twenty a
 * second, which is for an author who watches a page; a host's journal is read by a person later, and a
 * program that talks all day is not to fill it or the disk behind it. Lines beyond this are counted and
 * left out, and the next line that is written down says how many (`dropped` of `program-log`).
 */
const PROGRAM_LINES_A_MINUTE = 120;
const PROGRAM_LINES_AT_ONCE = 40;

/** The three levels a line of a program has, by the number the engine gives each. Anything else is written as a log. */
const LEVELS = ['log', 'warn', 'error'] as const;

/** What `mv-host run` hands to `startHost`: everything the command line decided. */
export interface HostOptions {
  /** The folder the host serves, as an absolute path. It is `source.label`, and it is for messages only. */
  folder: string;
  /** Where the folder's files are read from, with the rules of `./folder.ts`. */
  source: FolderSource;
  /**
   * The check a reading must pass before it is served: its program's outside, run once (`./check.ts`).
   * `mv-host run` always gives one. Without one a folder that loads is served as it is, which is for a
   * test that looks at something else.
   */
  check: FolderCheck | undefined;
  /** The world's whole list of nodes, in the order given. */
  nodes: NodeAddress[];
  /** The address of the world's page, for the links to the block. */
  page: string;
  /**
   * With `--corner`: the box to claim, which is that corner and the size the folder's block.json gives. It
   * has passed the rules a block's box has. `box` and `at` are given, or `place` is.
   */
  box?: Box;
  /** With `box`: where the host stands, as `[x, z]` in metres. */
  at?: [x: number, z: number];
  /** Without `--corner`: what the host goes by to find the ground for its block itself. */
  place?: Placing;
  /** The most visitors the host says it will serve: 0 to 65535. */
  maxVisitors: number;
  /** The two seeds of the key file, 32 bytes each. They are never printed, logged or reported. */
  identity: Seeds;
  /**
   * Where the one UDP socket for links to visitors is bound. `bind` is the address of one of this
   * machine's interfaces, never one that stands for all of them, and `port` is `undefined` for a port
   * the transport takes. A socket that cannot be bound there is a `Refusal` with status 2, and nothing is
   * bound anywhere else instead.
   */
  rtc: { bind: string; port: number | undefined; hideIp?: boolean };
  /** The most content the host sends, in bytes a second, or `undefined` for the engine's own limit. */
  uploadBytesPerSecond: number | undefined;
  /**
   * Whether the host runs the host half of its block's program, in a child process of its own
   * (`engine/sandbox/hostside/HostProgram.ts`). `mv-host run` says true unless it was called with
   * `--no-host-half`. Without it the block is served all the same, no child is started but the check's,
   * and no visitor's copy of the program is welcomed.
   */
  hostHalf?: boolean;
  /**
   * Tells the command line that something happened, at the moment it happens. It is what the journal
   * keeps and `run` prints. Every event of `HostEvent` is reported through it except `started` and
   * `stopping`, which `run` reports itself. It may be called before `startHost` has resolved: such
   * events are printed after `started`, with the time they were reported at. What is reported once
   * `run` has said `stopping` is dropped, so that `stopping` is the last line of every run.
   */
  report(event: HostEvent): void;
  /**
   * Tells the person who runs the host something that is no event: one sentence, without a line break.
   * `run` writes it to standard error.
   */
  warn(line: string): void;
}

/** One node in a host's status. See `nodes` of `HostStatus`. */
export interface NodeStanding {
  id: string;
  url: string;
  ready: boolean;
  state: 'ready' | 'signing-in' | 'connecting' | 'waiting' | 'retired';
  lastLost: string | null;
}

/**
 * What `mv-host status` gives, member for member. A key, an identity, a node and a manifest are named
 * by 64 lower-case hex digits. The counters are named after `BotStats` in `apps/bot/src/stats.rs` and
 * count the same things, since the host started.
 */
export interface HostStatus {
  /** The host's device key: the name peers and nodes know it by. */
  key: string;
  /** The identity the device key acts for. */
  identity: string;
  /**
   * Every node of the world's list, in the order given, and whether the host is signed in there now
   * (`ready`). `state` says how it stands:
   *
   * * `ready`: the host is signed in.
   * * `signing-in`: the connection is open and the host waits for the node's answer. A node that does not
   *   answer is given up after a while (`signInMs` of the engine's network) and connected to again.
   * * `connecting`: the connection is being made.
   * * `waiting`: there is no connection, and the host tries again in a moment.
   * * `retired`: another host with the same key has taken this one's place there, and the host does not
   *   try again.
   *
   * `lastLost` is why the host last lost a connection to the node that was open, in the words of
   * `node-lost`, or `null` if it lost none.
   */
  nodes: NodeStanding[];
  /**
   * The box the host claims, the most visitors it serves, whether a node has granted the claim, and while one
   * stands refused, why, as `block-refused` does (`null` otherwise). `box` is `null` while a host that finds
   * its own place has chosen none yet. `place` says where the block stands as
   * `block-placed` does, with what is known of its neighbours now, and is `null` until a claim was granted
   * and from when the host lost its ground until it has found another.
   */
  block: { box: Box | null; maxVisitors: number; live: boolean; refused: string | null; place: PlaceSaid | null };
  /** The name of the scene in force, or `null` while no reading of the folder has been served. */
  scene: string | null;
  /** How many files the program of the scene in force has. 0 while there is none. */
  files: number;
  /**
   * What the check found the outside of the scene in force to be, the last time a reading of that scene
   * passed it: the counts of its mesh, or that its program draws none. `null` while no scene is in force,
   * and for a scene that was served without a check.
   */
  outside: OutsideSaid | null;
  /**
   * What is wrong with the folder as it lies there now, one line each, in the words of `folder-failed`
   * (`./journal.ts`): why it does not load, the verdict of a check it did not pass, or that the check
   * could not be made. None if it is what is in force.
   */
  folderErrors: string[];
  /** The visitors that are in the block now: the key of each, in no order. */
  visitors: string[];
  /** How many of them the scene in force is served to now: those a link is open to, while there is a scene. */
  serving: number;
  /** The links to peers: how many are open, and how many are being opened. */
  links: { open: number; opening: number };
  /**
   * The host half of the block's program, as `HostPrograms` of the engine says it stands:
   *
   * * `state`: `off` (this host runs none: `--no-host-half`), `none` (nothing is in force that has an
   *   inside), `starting` (a half was started and its `init` has not returned), `running`, or `waiting`
   *   (the half ended, and the next is started in `retryMs` milliseconds).
   * * `epoch`: how many halves were started since the host started. The one that runs, or ran last.
   * * `lastEnd`: why a half last ended: its epoch, the one word of `program-ended` and its sentence, cut
   *   as there. `null` until one ended.
   * * `retryMs`: `null` unless `state` is `waiting`.
   * * `welcomed`: how many visitors' copies of the program talk to the half now. `inside`: how many of
   *   those stood in the block's box at the last tick, which are the ones the program is told of.
   * * `counters`, since the host started: `framesIn`, the messages visitors' copies handed over;
   *   `framesRefused`, those of them that were dropped; `events`, those that reached the half;
   *   `framesOut`, the messages sent to visitors' copies; `framesUnsent`, those a link did not take;
   *   `welcomes`, how many times a copy was welcomed.
   */
  program: {
    state: 'off' | 'none' | 'starting' | 'running' | 'waiting';
    epoch: number;
    lastEnd: { epoch: number; why: string; message: string } | null;
    retryMs: number | null;
    welcomed: number;
    inside: number;
    counters: { framesIn: number; framesRefused: number; events: number; framesOut: number; framesUnsent: number; welcomes: number };
  };
  counters: {
    /** Readings of the folder that were put in force as a new scene. */
    sceneLoads: number;
    /** Readings of the folder that could not be served. */
    sceneLoadFailures: number;
    /** Times a visitor was told which scene is in force. */
    scenesSent: number;
    /** Bytes sent to visitors on their links' channel for content. */
    blobBytesSent: number;
    /** Bytes received from visitors on that channel: their requests for content. */
    blobBytesReceived: number;
    /** Sends of content the link did not take. */
    blobSendsRefused: number;
  };
}

/** A host that runs: what the control socket and the signals of `mv-host run` do with it. */
export interface RunningHost {
  /** What the host is doing now. It is called for every `mv-host status`, and for `started`. */
  status(): HostStatus;
  /**
   * Reads the folder now, whether or not it looks changed, and resolves once the reading is in force or
   * is known not to be. It never rejects for a folder that is not in order: that is an `Outcome`.
   */
  reload(): Promise<Outcome>;
  /**
   * Gives the block up and leaves the world. It resolves once the nodes and the visitors were told and
   * nothing of the host is left that would keep the process from ending. A second call gives the promise
   * of the first. It rejects if the world throws as it ends, with what was thrown, and the transport is
   * closed all the same.
   */
  stop(): Promise<void>;
  /**
   * Resolves when a node says that another host with the same key has taken this one's place. `run`
   * then stops and exits with status 3. It never rejects, and stays pending for a host that is never
   * retired.
   */
  readonly retired: Promise<void>;
}

/** The two public names a key file gives, each 64 lower-case hex digits. */
export interface Identified {
  /** The identity the root seed names. */
  identity: string;
  /** The device key the device seed gives: the name peers and nodes know the host by. */
  key: string;
}

/** What the engine's check found of an outside, in the words a host says it in. `null` for a scene nothing was found of. */
function outsideSaid(outside: Outside | null | undefined): OutsideSaid | null {
  if (outside === undefined) return null;
  if (outside === null) return { drawn: false };
  return { drawn: true, vertices: outside.vertices, triangles: outside.triangles, ms: outside.ms, reach: outside.reach };
}

/** How the engine says the host half stands, in the members a host's status has. */
function programSaid(now: ReturnType<import('../../../engine/systems/HostPrograms.ts').HostPrograms['status']>): HostStatus['program'] {
  return {
    state: now.state,
    epoch: now.epoch,
    lastEnd: now.lastEnd === undefined ? null : { epoch: now.lastEnd.epoch, why: now.lastEnd.why, message: cut(now.lastEnd.message) },
    retryMs: now.retryMs ?? null,
    welcomed: now.welcomed,
    inside: now.inside,
    counters: now.counters,
  };
}

/**
 * Starts a host: claims a box, serves the folder, and resolves once the world runs, which is before it
 * has signed in anywhere. The host's key and identity are known from then on. It rejects with a `Refusal`
 * of status 2 for a bind address that cannot be bound, and with any other error for anything else that
 * keeps it from starting: a module of the engine that is not built, seeds that are none. A host that did
 * not start leaves nothing behind.
 *
 * `makeTransport` is where the host's transport comes from: `createTransport` of `./transport.ts` unless
 * a test gives its own.
 */
export async function startHost(options: HostOptions, makeTransport: MakeTransport = createTransport): Promise<RunningHost> {
  const [{ createHostWorld, HOST_TICK_MS }, wasm, format, half] = await Promise.all([
    hostWorld(),
    clientModule(),
    loadFormat(),
    options.hostHalf === true ? hostProgram() : undefined,
  ]);
  let transport: HostTransport;
  try {
    transport = await makeTransport(options.rtc);
  } catch (error) {
    if (error instanceof Refusal) throw error;
    const { bind, port } = options.rtc;
    throw new Refusal(`no transport on ${bind}${port === undefined ? '' : `:${port}`}: ${messageOf(error)}`);
  }

  const world = createHostWorld();
  const { network, hosting, hostPrograms } = world;
  let retire: () => void = () => {};
  const retired = new Promise<void>((settle) => void (retire = settle));
  // The listeners are on before the world starts, so that nothing it reports is missed.
  network.on('nodeReady', (node) => options.report({ event: 'node-ready', node }));
  /** Why each node was last lost, by its id. */
  const lastLost = new Map<string, string>();
  network.on('nodeLost', (reason, node) => {
    lastLost.set(node, reason);
    options.report({ event: 'node-lost', node, reason });
  });
  network.on('nodeRetired', () => retire());
  network.on('blockLive', () => options.report({ event: 'block-live' }));
  network.on('blockSuspended', () => options.report({ event: 'block-suspended' }));
  network.on('visitorJoined', (peer) => options.report({ event: 'visitor-joined', peer }));
  network.on('visitorLeft', (peer) => options.report({ event: 'visitor-left', peer }));
  hosting.on('claimRefused', (reason, retryMs) => {
    options.report({ event: 'block-refused', reason, retryMs: retryMs ?? null });
  });
  hosting.on('placed', (placed) => {
    options.report({ event: 'block-placed', box: placed.box, ...placeSaid(placed, hosting.neighbours(), options.page) });
  });
  hosting.on('sceneLoaded', (manifest, reading, outside) => {
    // A scene that was served without a check is said to draw nothing: nothing is known of what it draws.
    options.report({ event: 'scene-loaded', manifest, files: reading.files.length, outside: outsideSaid(outside) ?? { drawn: false } });
  });
  hosting.on('folderFailed', (lines, inForce) => {
    options.report({ event: 'folder-failed', lines, inForce: inForce ?? null });
  });
  hostPrograms.on('built', (epoch, manifest, ms) => options.report({ event: 'program-started', epoch, manifest, ms }));
  hostPrograms.on('ended', (epoch, why, message, retryMs) => {
    options.report({ event: 'program-ended', epoch, why, message: cut(message), retryMs: retryMs ?? null });
  });
  // The program's own lines: written down at a pace, cut, and marked as its words by the event's name.
  let lines = PROGRAM_LINES_AT_ONCE;
  let linesAt = Date.now();
  let dropped = 0;
  hostPrograms.on('log', (epoch, level, text) => {
    const now = Date.now();
    lines = Math.min(PROGRAM_LINES_AT_ONCE, lines + (Math.max(0, now - linesAt) * PROGRAM_LINES_A_MINUTE) / 60_000);
    linesAt = now;
    if (lines < 1) return void (dropped += 1);
    lines -= 1;
    options.report({ event: 'program-log', epoch, level: LEVELS[level] ?? 'log', text: cut(text), ...(dropped > 0 ? { dropped } : {}) });
    dropped = 0;
  });

  try {
    await world.init({
      transport,
      wasm,
      identity: options.identity,
      client: 'host',
      nodes: options.nodes,
      ...(options.uploadBytesPerSecond === undefined ? {} : { uploadBytesPerSecond: options.uploadBytesPerSecond }),
      hosting: {
        ...(options.place === undefined ? { box: options.box, at: options.at } : { place: options.place }),
        maxVisitors: options.maxVisitors,
        folder: options.source,
        format,
        ...(options.check === undefined ? {} : { check: options.check }),
      },
      // A host that runs the host half ticks its world as often as a program is promised its ticks, and
      // hands the world what starts a half: the child process is made here, where there is Node.
      ...(half === undefined
        ? {}
        : { tickMs: HOST_TICK_MS, hostPrograms: { start: (program, on) => new half.HostProgram(program, on) } }),
    });
  } catch (error) {
    world.destroy();
    await transport.close?.();
    throw error;
  }
  const { key, identity } = network;
  if (key === undefined || identity === undefined) throw new Error('the host world started without saying who it is');

  // A certificate is made when the host starts and lasts thirty days. A host that runs that long says so
  // before it ends, since nodes and visitors refuse it from then on: starting it again makes another.
  let warnedAt = -Infinity;
  const lookAtCertificate = (): void => {
    const left = (network.certificateExpires() ?? Infinity) - Date.now();
    if (left > CERTIFICATE_WARNING_MS || Date.now() - warnedAt < CERTIFICATE_REPEAT_MS) return;
    warnedAt = Date.now();
    const hours = Math.max(0, Math.floor(left / (60 * 60 * 1000)));
    options.warn(
      left > 0
        ? `the host's certificate runs out in ${hours} hours: start the host again before then, which makes a new one`
        : "the host's certificate has run out, and nodes and visitors refuse it: start the host again",
    );
  };
  const certificate = setInterval(lookAtCertificate, CERTIFICATE_LOOK_MS);
  // The look alone is no reason for the process to go on.
  certificate.unref();
  lookAtCertificate();

  let stopping: Promise<void> | undefined;
  return {
    status(): HostStatus {
      const now = hosting.status();
      const { links, opening } = network.stats();
      return {
        key,
        identity,
        nodes: network.nodes().map(({ id, url, ready, retired }, number) => {
          const connection = transport.nodeConnection?.(number);
          const state = ready ? 'ready' : retired ? 'retired' : connection === 'open' ? 'signing-in' : connection ?? 'waiting';
          return { id, url, ready, state, lastLost: lastLost.get(id) ?? null };
        }),
        block: {
          box: now.block.box ?? null,
          maxVisitors: now.block.maxVisitors,
          live: now.block.live,
          refused: now.block.refused ?? null,
          place: now.block.placed === undefined ? null : placeSaid(now.block.placed, hosting.neighbours(), options.page),
        },
        scene: now.scene ?? null,
        files: now.files,
        outside: outsideSaid(now.outside),
        folderErrors: now.folderErrors,
        visitors: now.visitors,
        serving: network.serving(),
        links: { open: links, opening },
        program: programSaid(hostPrograms.status()),
        counters: { sceneLoads: now.sceneLoads, sceneLoadFailures: now.sceneLoadFailures, ...network.counters() },
      };
    },
    reload: (): Promise<Outcome> => hosting.reload(),
    stop(): Promise<void> {
      stopping ??= (async (): Promise<void> => {
        clearInterval(certificate);
        // The hosting gives the block up and says goodbye, and the network stops the transport once the
        // goodbye has gone out. What the transport holds beyond that is closed last, and is closed also
        // when the world could not be ended as it should, which a host that broke may not be.
        try {
          world.destroy();
          await hosting.left();
        } catch (error) {
          // A world that throws as it ends has not ended the systems that come after the one that threw,
          // and may not have stopped the transport: neither a child, a timer, a connection nor a link is left.
          for (const system of [world.hostPrograms, world.network, world.ticker]) {
            try {
              system.destroy();
            } catch {
              // It is ended as far as it can be.
            }
          }
          transport.stop();
          throw error;
        } finally {
          await transport.close?.();
        }
      })();
      return stopping;
    },
    retired,
  };
}

/**
 * The identity and the device key that two seeds give. They are derived in the client's WASM module,
 * the same code a page and a node check them with, so that this command can never disagree with them.
 * It rejects if the module is not built or the seeds are not 32 bytes each, and what it rejects with
 * says nothing of what the seeds hold.
 */
export async function identify(seeds: Seeds): Promise<Identified> {
  await initClient({ module_or_path: await clientModule() });
  const settings = ClientOptions.host();
  try {
    const client = WebClient.with_options(seeds.rootSeed, seeds.deviceSeed, settings, Date.now());
    try {
      return { identity: client.id, key: client.key };
    } finally {
      client.free();
    }
  } finally {
    settings.free();
  }
}
