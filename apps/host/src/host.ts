// Where the command line meets the engine: the two functions of `apps/host` that run it.
//
// `mv-host run` reads its flags, loads the key file, makes the folder source, the check, the journal and
// the control socket, and then calls `startHost` here with all of it. `startHost` makes a host world
// (`engine/createHostWorld.ts`) of a transport, the client state machine's module, the folder format and
// what it was handed, turns what the world's systems emit into the events `run` prints, and gives back
// the few things `run` does with a host that runs. `mv-host key` calls `identify` here.
//
// Neither function prints, logs, reports or throws a seed: the seeds go to the state machine and nowhere
// else, and the engine keeps none of them.

import initClient, { ClientOptions, WebClient } from '../../../engine/wasm/mv_client_web.js';

import type { NodeAddress } from './args.ts';
import { hostWorld } from './engine.ts';
import { Refusal, messageOf } from './errors.ts';
import { clientModule, loadFormat } from './format.ts';
import type { HostEvent, OutsideSaid } from './journal.ts';
import type { Seeds } from './key.ts';
import { createTransport } from './transport.ts';
import type { HostTransport, MakeTransport } from './transport.ts';
import type { Box, FolderCheck, FolderSource, Outcome, Outside } from './types.ts';

/** How long before its certificate runs out a host begins to say so, in milliseconds: three days. */
const CERTIFICATE_WARNING_MS = 3 * 24 * 60 * 60 * 1000;
/** How often a host looks at how long its certificate still has, in milliseconds. */
const CERTIFICATE_LOOK_MS = 60 * 60 * 1000;
/** How long after it has said that its certificate runs out a host says so again, in milliseconds: a day. */
const CERTIFICATE_REPEAT_MS = 24 * 60 * 60 * 1000;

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
  /** Every `--node`, in the order given: the world's whole list of nodes. */
  nodes: NodeAddress[];
  /** The box to claim: the corner the command line gave and the size the folder's block.json gives. It has passed the rules a block's box has. */
  box: Box;
  /** Where the host stands, as `[x, z]` in metres. */
  at: [x: number, z: number];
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
  rtc: { bind: string; port: number | undefined };
  /** The most content the host sends, in bytes a second, or `undefined` for the engine's own limit. */
  uploadBytesPerSecond: number | undefined;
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
  /** Every node of the world's list, in the order given, and whether the host is signed in there now. */
  nodes: { id: string; url: string; ready: boolean }[];
  /** The box the host claims, the most visitors it serves, and whether a node has granted the claim. */
  block: { box: Box; maxVisitors: number; live: boolean };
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

/**
 * Starts a host: claims the box, serves the folder, and resolves once the world runs, which is before it
 * has signed in anywhere. The host's key and identity are known from then on. It rejects with a `Refusal`
 * of status 2 for a bind address that cannot be bound, and with any other error for anything else that
 * keeps it from starting: a module of the engine that is not built, seeds that are none. A host that did
 * not start leaves nothing behind.
 *
 * `makeTransport` is where the host's transport comes from: `createTransport` of `./transport.ts` unless
 * a test gives its own.
 */
export async function startHost(options: HostOptions, makeTransport: MakeTransport = createTransport): Promise<RunningHost> {
  const [{ createHostWorld }, wasm, format] = await Promise.all([hostWorld(), clientModule(), loadFormat()]);
  let transport: HostTransport;
  try {
    transport = await makeTransport(options.rtc);
  } catch (error) {
    if (error instanceof Refusal) throw error;
    const { bind, port } = options.rtc;
    throw new Refusal(`no transport on ${bind}${port === undefined ? '' : `:${port}`}: ${messageOf(error)}`);
  }

  const world = createHostWorld();
  const { network, hosting } = world;
  let retire: () => void = () => {};
  const retired = new Promise<void>((settle) => void (retire = settle));
  // The listeners are on before the world starts, so that nothing it reports is missed.
  network.on('nodeReady', (node) => options.report({ event: 'node-ready', node }));
  network.on('nodeLost', (reason, node) => options.report({ event: 'node-lost', node, reason }));
  network.on('nodeRetired', () => retire());
  network.on('blockLive', () => options.report({ event: 'block-live' }));
  network.on('blockSuspended', () => options.report({ event: 'block-suspended' }));
  network.on('visitorJoined', (peer) => options.report({ event: 'visitor-joined', peer }));
  network.on('visitorLeft', (peer) => options.report({ event: 'visitor-left', peer }));
  hosting.on('claimRefused', (reason, retryMs) => {
    options.report({ event: 'block-refused', reason, retryMs: retryMs ?? null });
  });
  hosting.on('sceneLoaded', (manifest, reading, outside) => {
    // A scene that was served without a check is said to draw nothing: nothing is known of what it draws.
    options.report({ event: 'scene-loaded', manifest, files: reading.files.length, outside: outsideSaid(outside) ?? { drawn: false } });
  });
  hosting.on('folderFailed', (lines, inForce) => {
    options.report({ event: 'folder-failed', lines, inForce: inForce ?? null });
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
        box: options.box,
        maxVisitors: options.maxVisitors,
        at: options.at,
        folder: options.source,
        format,
        ...(options.check === undefined ? {} : { check: options.check }),
      },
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
        nodes: network.nodes().map(({ id, url, ready }) => ({ id, url, ready })),
        block: { box: now.block.box, maxVisitors: now.block.maxVisitors, live: now.block.live },
        scene: now.scene ?? null,
        files: now.files,
        outside: outsideSaid(now.outside),
        folderErrors: now.folderErrors,
        visitors: now.visitors,
        serving: network.serving(),
        links: { open: links, opening },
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
          // and may not have stopped the transport: neither a timer, a connection nor a link is left.
          for (const system of [world.network, world.ticker]) {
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
