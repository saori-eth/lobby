// The programs of the blocks this client visits: the one place that decides what of a block's
// program runs, and when.
//
// A block is one program (see engine/program.d.ts for what its author writes). Its main file may
// export `outside`, which draws what the block looks like from the street as one mesh, and `init`,
// which makes its inside. Both run behind the wall, in the block's one sandbox
// (../sandbox/program), and nowhere else. This system hears from ./Content when the files of a
// visited block's program are whole, has the outside made and hands it to ./Outsides to be drawn,
// and hands ./Interiors what makes the inside. It draws nothing itself.
//
// WHEN A PROGRAM IS STARTED. All of these have to hold:
//
// - every file of the program is held and checked (`complete` of ./Content);
// - the visit to its block stands (the node admitted this client, which it does within a few metres);
// - the node lists the block with exactly the box the program's manifest declares. A program is
//   written for one box, and nothing of it is drawn or run while the block's box is another;
// - the page is looked at. A browser slows the timers of a hidden page and gives it no frames, so a
//   program started there would be held to a clock it cannot keep, its inside could not be got ready
//   to draw, and nobody would see what it drew. What runs already goes on;
// - the crash guard does not skip the block's owner (../sandbox/guard), if a sandbox has to be started;
// - the page was not opened with `?safemode`, which runs nothing of anybody's and draws no block as
//   more than its plain box: the way back in when somebody's code takes the page down.
//
// A record that waits for one of these is looked at again in every tick, and the world ticks again
// when a hidden page is shown.
//
// WHAT IS STARTED. Every visitor runs a block's `outside` itself, and remembers what came of it for
// that version of the program (decision 49, ../outside/cache): the cache is asked first, by the
// manifest's name. With what it answers and with whether the renderer can draw an inside (WebGPU
// can; the WebGL 2 the renderer falls back to draws the world and no inside):
//
//   kept, no inside          the kept mesh is held to the rule again and drawn; no sandbox
//   kept, inside, WebGL 2    the same
//   kept, inside, WebGPU     the same, and the program is started as in the last row: its outside
//                            first, whose answer is not looked at, and its inside after
//   not kept, WebGL 2        the sandbox runs the outside alone and is closed on its answer
//   not kept, WebGPU         the program is started with its outside first and its inside after
//
// A PROGRAM CANNOT TELL WHETHER ITS VERSION IS KEPT. Whenever a sandbox is started for a program, the
// program is run the same way: its files are loaded, its `outside` is called, and then its `init`.
// If its `outside` were left out where the mesh is kept, a program could note that and tell its
// host "this browser has drawn this version before", and a host can name each visitor a version of
// its own: the cache would mark a browser across every change of identity, as a cookie does. So the
// cache saves a sandbox only where none is started at all (the first two rows), and in the third it
// only saves the wait: the kept mesh is drawn at once, and what the program draws again is dropped.
//
// A mesh from the cache is the raw mesh as a sandbox once handed it over. It is held to the rule of
// outsides again before it is drawn (`place`, in the gate), so the page believes its own disk no more
// than it believes a stranger. A kept mesh that the rule refuses now is forgotten, and the outside is
// made again.
//
// What a sandbox answers is kept under the version's name, also when the block has gone meanwhile:
// the mesh, that there is none, or that it failed or was refused, so that a version is not run again
// at every approach. One thing is never kept: a failure that the page found and not the program
// (`by: 'page'`: the gate's clock, a sandbox that was ended, the guard). It says nothing about the
// version, and the next visit tries again; after the gate's clock, not at once (HOW OFTEN, below).
//
// HOW OFTEN. A host can name a new version as often as it likes, and each is a stranger's code to
// run. Two things bound what one host costs whoever stands near its block (`ProgramTimes`):
//
// - A sandbox is started for one host's block at most once in `paceMs`. A version that is whole
//   sooner waits, and if another replaces it meanwhile, it is never run.
// - An outside that the gate's clock ended is not the program's word but the page's finding, so
//   nothing is kept of it for the next page. But on this machine a second run a moment later ends
//   the same way, after the same seconds of one core. So for the page's life nothing is started for
//   that version for a while, and for longer each time it happens again (`clockBackoffMs`); the same
//   is counted for its host over all its versions, since a new version costs a host nothing. An
//   outside of that host that does answer in time clears both counts.
//
// A NEW VERSION. A host that changes its folder names a new manifest, which is another program. Until
// its files are whole, nothing changes. Then the interior of the old version is dropped and the new
// version is started as any program is. The old outside stays drawn until the new one is placed, and
// goes if the new one fails or is refused, or if the program draws none.
//
// WHEN A VISIT ENDS the scene goes, and with it the outside: a block that is not visited is its
// plain box. Its interior is ./Interiors' to keep for a while, so that a walk around the corner does
// not start the program again; this system remembers which version runs there.
//
// WHO IS LET IN. Nobody walks into a block before its inside is ready. `closed` says of every block
// whether its wall stops the visitor, and why, and ./Interiors keeps to it. A block is open:
//
// - while its inside is ready, or the visitor is in it;
// - if it has no inside: its host says that nothing is in it, or its program has none;
// - wherever the page runs no inside of any block: with `?safemode`, and with WebGL 2.
//
// Any other is closed. Most of those are loading, which begins when the visitor comes near, and the
// wall opens by itself. A block stays closed while it is full or its node refuses the visit, if its
// scene is refused, if its program failed, was written for another box or is not started here for now.
// One whose inside is ready is closed again when it is full, for whoever is not in it.
//
// One record is kept for each block's host, with the program's version, its files and how it stands.
//
// THE OTHER END. A block's program also runs once at the block's host, as its host half, and a copy
// that runs here speaks with it: it sends it events, hears events from it, and sees the small state
// the host half shares. Every copy whose inside was started has a channel for that
// (./programs/visitor, which says the whole order of things and what is dropped). This system owns
// when the channel is open and what it is connected to:
//
// - OPEN. The channel is open, and the host is asked to welcome the copy, while all of these hold:
//   the copy's `create` has resolved (its `init` has returned and its picture is ready), the visit
//   to the block stands, and the scene the host names now is the version the copy was made from.
//   When one of them holds no more, the copy is told `offline`: the visit ended, the host named
//   another version or none (the copy of the old version may linger, and hears nothing more).
// - THE NETWORK. A frame goes to the host with `Network.sendProgram`, and what a peer hands over
//   comes with the network's `peerProgram`. A frame is taken only from the peer that hosts the block
//   whose copy runs here, and goes to that copy's channel and no other: a block is named by its
//   host, so two blocks never hear each other. A frame from any other peer is dropped and counted
//   (`strangers`). When the network says that the host left (`peerLeft`), the copy is told `offline`,
//   and when it joins again (`peerJoined`), the host is asked again at once.
// - DOWN. What the channel passes down goes to the copy through the wall (`SandboxedProgram.net`),
//   which holds each message to the wire once more. Text in it that is no JSON is the copy's own
//   runtime's to drop: nothing here reads it.
// - UP. The wall's `sends` hook hands the channel what the copy sent. A visitor's copy cannot
//   `share` (the wall ends a sandbox that tries), so that hook does nothing here; the actions a
//   program declares (`acts`) are nobody's yet.
// - PEOPLE. In every tick that goes down to a copy (one for each picture while the visitor is
//   inside), the copy is told of the other people inside its block's box: everyone the host named
//   in its roster whose avatar this page draws (./Avatars: the smoothed pose the avatar itself is
//   drawn from) and whose feet are inside the box at that moment, at most `MAX_PLAYERS` of the wall.
//   Each is the number the host gave them and their feet, head and hands in the block's frame, laid
//   out as the wall's `PLAYER`. Nobody outside the box is told of, nor the visitor themselves, and a
//   key never goes down: the table from numbers to keys stays in the channel. The wall holds what it
//   is handed to the box once more.
//
// HOW OFTEN THE HOST HEARS WHERE A VISITOR STANDS is the client state machine's to keep and nothing
// here has a part in it: a visitor whose avatar is within a metre of the box of a block it visits
// sends that block's host its pose at the fastest interval, eight times a second while it moves and
// once while it stands still, until it is three metres away (`ClientConfig::host_pose_m` in
// crates/client-core, on by default).

import { System } from '../core/System';
import type { WorldOptions } from '../core/World';
import { createOutsideCache } from '../outside/cache';
import type { Kept, OutsideCache } from '../outside/cache';
import type { Outside, ProgramStart, SandboxedProgram } from '../sandbox/program';
import type { BlockInfo } from './Blocks';
import type { WholeProgram } from './Content';
import type { InteriorSource } from './Interiors';
import { VisitorChannel } from './programs/visitor';
import type { ChannelInfo } from './programs/visitor';

/**
 * How the outside of a block's program stands.
 *
 * - `waiting`: nothing was started, because one of the conditions does not hold (`ProgramInfo.waits`).
 * - `making`: the cache is being asked, a kept mesh is being held to the rule, or a sandbox draws it.
 * - `drawn`: it is drawn (./Outsides has its mesh).
 * - `none`: the program draws no outside.
 * - `refused`: the rule of outsides refused the mesh.
 * - `failed`: the program's `outside` failed, by the word of the runtime in its sandbox.
 * - `unmade`: the page could not have it made this time (the gate's clock ran out, the sandbox was
 *   ended, the guard skipped the owner). Nothing is kept of that, and the next visit tries again,
 *   unless the clock ran out for this version or this host a while ago: then nothing is started yet.
 * - `safemode`: the page runs nothing.
 */
export type OutsideState = 'waiting' | 'making' | 'drawn' | 'none' | 'refused' | 'failed' | 'unmade' | 'safemode';

/** What a program that is whole waits for: the visit to stand, the block's box to be the program's, the page to be looked at, or the crash guard to let its owner run. */
export type Waits = 'visit' | 'box' | 'shown' | 'guard';

/** How often a sandbox is started for one host, and for how long none is (HOW OFTEN, at the top of this file). */
export interface ProgramTimes {
  /** The least time between two starts of a sandbox for one host's block, in milliseconds. */
  paceMs: number;
  /**
   * How long nothing is started for a version whose outside the gate's clock ended, and for its
   * host, in milliseconds: after the first time, after the second, and so on. The last number holds
   * for every time after it.
   */
  clockBackoffMs: readonly number[];
}

/**
 * The times of the page. Two seconds between starts is shorter than an author's own pause between
 * two saves and long enough that a host which names versions without end costs a visitor one start
 * of a sandbox in two seconds and no more. A minute, five minutes and half an hour: a machine that
 * was too slow for a block once (a phone that was busy) gets another try soon, and one that is too
 * slow for it every time spends four seconds of one core on it twice an hour.
 */
export const PROGRAM_TIMES: ProgramTimes = {
  paceMs: 2000,
  clockBackoffMs: [60_000, 300_000, 1_800_000],
};

/** The most versions and hosts whose outsides ran out of time that are remembered at once, and the most hosts whose last start is. Beyond it the oldest is forgotten. */
const MAX_REMEMBERED = 256;

/** How the program of one block stands, for the panel, the console and a check from outside. */
export interface ProgramInfo {
  /** The peer that hosts the block, in hex. */
  host: string;
  /** The name of the version whose files are whole (the manifest's name in hex), while the block's scene is known. */
  name: string | undefined;
  /** How many files that version has, and their bytes together. */
  files: number;
  bytes: number;
  outside: OutsideState;
  /** What a `waiting` outside waits for. */
  waits: Waits | undefined;
  /** How many vertices and triangles the outside has, while it is `drawn`. */
  vertices: number;
  triangles: number;
  /** Whether the outside that is `drawn` was taken from the cache or has just been made in a sandbox. */
  from: 'cache' | 'sandbox' | undefined;
  /** Whether the version has an inside, once that is known. */
  inside: boolean | undefined;
  /** The name of the version whose inside ./Interiors holds for this host, if it holds one. */
  running: string | undefined;
  /** How the copy that runs stands with its host half (`ChannelInfo` in ./programs/visitor), if a copy was started. */
  channel: ChannelInfo | undefined;
}

/**
 * One copy of a program that was started here with its inside: what is said to it and what it says
 * pass through this. It is made when the sandbox is started and lives until ./Interiors drops the
 * interior, whatever becomes of the visit meanwhile.
 */
interface Copy {
  /** The name of the version the copy was made from. */
  name: string;
  /** The way down to the copy: what is said to a program from outside its sandbox goes through `net` and `act`. */
  program: SandboxedProgram;
  /** The copy's talk with its host half. */
  channel: VisitorChannel;
  /** Whether `create` has resolved: the copy's `init` has returned and its picture is ready. The host is not asked before. */
  built: boolean;
  /** Whom the copy was told of, by the number of the tick that told it: for the tick it has answered last, and for those since. */
  told: Map<number, Set<string>>;
}

/** What is kept of one block's host. */
interface Held {
  host: string;
  /** The version whose files are whole, with its files. Undefined once the scene is gone: the record then stands only for the interior that lingers. */
  version: WholeProgram | undefined;
  outside: OutsideState;
  waits: Waits | undefined;
  vertices: number;
  triangles: number;
  from: 'cache' | 'sandbox' | undefined;
  inside: boolean | undefined;
  /** Why the inside of this version is not started until the next visit, if it is not: the guard skips its owner, its outside took too long here a while ago, or the sandbox did not load. */
  barred: 'skipped' | 'slow' | 'broken' | undefined;
  /** The name of the version whose inside was handed to ./Interiors and has not been dropped there. */
  running: string | undefined;
  /** The copy whose inside runs or is being started, while ./Interiors holds its interior. */
  copy: Copy | undefined;
  /** The name of the scene the host names now, whether or not its files are whole; undefined while it names none. */
  named: string | undefined;
  /** The block as a node lists it, as of the last tick; undefined while none does. */
  block: BlockInfo | undefined;
  /**
   * Counts what was begun for this host. Everything that is waited for remembers the count it was
   * begun under, and an answer that comes back under an older one changes nothing that is shown.
   */
  run: number;
}

/**
 * The modules of the sandbox that this system calls or reads the wire's layout from. They are loaded
 * when the first program needs them, so a page that meets no program loads none.
 */
interface Sandbox {
  program: typeof import('../sandbox/program');
  guard: typeof import('../sandbox/guard');
  wire: typeof import('../sandbox/wire');
}

/** How many bytes the name of a version has: a manifest's name. */
const NAME_BYTES = 32;

/** The bytes a name in hex stands for. A text that is no such name gives zeros, which only changes the numbers an outside is given in place of chance. */
function nameBytes(hex: string): Uint8Array {
  const bytes = new Uint8Array(NAME_BYTES);
  if (/^[0-9a-f]{64}$/.test(hex)) for (let at = 0; at < NAME_BYTES; at += 1) bytes[at] = parseInt(hex.slice(at * 2, at * 2 + 2), 16);
  return bytes;
}

/** Whether a block's box, as the node lists it, is the box this program is written for. */
function fits(block: BlockInfo, program: WholeProgram): boolean {
  const [x, y, z] = program.size;
  return block.size.x === x && block.size.y === y && block.size.z === z;
}

/** What is kept of what a sandbox answered. Nothing for what the page found itself: that says nothing about the version. */
function keptOf(outside: Outside, inside: boolean): Kept | undefined {
  if (outside.state === 'drawn') return { outside: 'drawn', raw: outside.raw, inside };
  if (outside.state === 'none') return { outside: 'none', inside };
  if (outside.state === 'refused') return { outside: 'refused', inside };
  return outside.by === 'program' ? { outside: 'failed', inside } : undefined;
}

/**
 * The programs of the visited blocks, as a system. It hears from the content when a program is whole
 * or gone and from the interiors when one of them was dropped, and in every tick's `update` looks at
 * the records that wait and at the boxes of those that run.
 */
export class Programs extends System {
  /** What is kept of every host whose program is whole or whose interior is held, by host. */
  readonly #held = new Map<string, Held>();

  /** Whether the page runs nothing (`options.safemode`). */
  #safemode = false;

  /** What this browser remembers of the outsides it made, from `init` on. */
  #cache!: OutsideCache;

  /** The sandbox's modules, once the first program needed them. */
  #sandbox: Promise<Sandbox> | undefined;

  /** The crash guard, once the sandbox's modules are loaded: asked in every tick for a record that waits for it. */
  #guard: Sandbox['guard'] | undefined;

  /**
   * The sandboxes that run a host's outside alone and have not answered, by host. One host has one
   * sandbox at a time, so whatever is started next for that host waits for this.
   */
  readonly #alone = new Map<string, Promise<unknown>>();

  /** How often a sandbox is started (`options.programTimes` over `PROGRAM_TIMES`). */
  #times: ProgramTimes = PROGRAM_TIMES;

  /** When a sandbox was last started for a host's block, by host, in the milliseconds of `performance.now`. */
  readonly #started = new Map<string, number>();

  /**
   * The outsides that the gate's clock ended on this machine: how many times, and until when nothing
   * is started, by the version's name and, under `host ` and its id, by the host over all its versions.
   */
  readonly #slow = new Map<string, { times: number; until: number }>();

  /** How many frames came from a peer that hosts no block whose copy runs here, since the page began. All were dropped. */
  #strangers = 0;

  /** The floats `#people` writes its records to, made when the first copy asks: room for `MAX_PLAYERS` of them. */
  #records: Float32Array | undefined;

  /** Keeps whether the page runs nothing, the times, and the cache: the world's, or one of its own. With `forgetOutsides` the cache is emptied first. */
  init(options: WorldOptions): void {
    this.#safemode = options.safemode ?? false;
    this.#times = { ...PROGRAM_TIMES, ...options.programTimes };
    this.#cache = options.outsideCache ?? createOutsideCache();
    if (options.forgetOutsides) void this.#cache.clear();
  }

  /**
   * Begins to listen to the content for the scene a host names and for programs that are whole, refused
   * or gone, to the interiors for one that was dropped, and to the network for what a block's host
   * hands a copy and for the host's link coming and going.
   */
  start(): void {
    const { content, interiors, network } = this.world;
    content.on('known', (host, scene) => this.#named(host, scene.manifest));
    content.on('complete', (host) => this.#whole(host));
    content.on('refused', (host) => this.#refused(host));
    content.on('gone', (host) => this.#gone(host));
    interiors.on('dropped', (host) => this.#dropped(host));
    network.on('peerProgram', (peer, bytes) => this.#heardFrom(peer, bytes));
    network.on('peerJoined', (peer) => this.#held.get(peer)?.copy?.channel.linkUp(performance.now()));
    network.on('peerLeft', (peer) => this.#held.get(peer)?.copy?.channel.linkLost(performance.now()));
  }

  /**
   * Looks at every record once: one that waits is started if everything holds now, one that was
   * started is stopped if the node lists its block with another box than the program's, and the
   * channel of a copy that runs is opened or closed as things stand (THE OTHER END, at the top of this
   * file) and given its turn.
   */
  update(): void {
    if (this.#safemode || this.#held.size === 0) return;
    const blocks = new Map(this.world.blocks.list().map((block) => [block.host, block]));
    const now = performance.now();
    for (const held of [...this.#held.values()]) {
      const block = blocks.get(held.host);
      held.block = block;
      if (held.version) {
        if (held.outside === 'waiting') this.#consider(held, block);
        else if (block && !fits(block, held.version)) this.#halt(held, 'box');
      }
      // The copy may have been dropped just now, or run on while the scene is gone: it is looked at as it stands.
      const copy = held.copy;
      if (!copy) continue;
      copy.channel.setOpen(copy.built && block?.visit === 'visiting' && held.named === copy.name, now);
      copy.channel.tick(now);
    }
  }

  /** How the program of every block stands whose program is whole or whose interior is held. */
  list(): ProgramInfo[] {
    return [...this.#held.values()].map((held) => ({
      host: held.host,
      name: held.version?.name,
      files: held.version?.files.length ?? 0,
      bytes: held.version?.bytes ?? 0,
      outside: held.outside,
      waits: held.outside === 'waiting' ? held.waits : undefined,
      vertices: held.outside === 'drawn' ? held.vertices : 0,
      triangles: held.outside === 'drawn' ? held.triangles : 0,
      from: held.outside === 'drawn' ? held.from : undefined,
      inside: held.inside,
      running: held.running,
      channel: held.copy?.channel.info(),
    }));
  }

  /** How many frames came from a peer that hosts no block whose copy runs here, since the page began: each was dropped unread. */
  strangers(): number {
    return this.#strangers;
  }

  /**
   * The panel's line about the talk between the copy of the block `host` hosts and its host half, in
   * the page's own words and numbers and nothing a host or its code wrote: whether the host half
   * answers, its epoch, and how many messages went up and came down. Empty if no copy of that block's
   * program runs here.
   *
   *     c2000000's host half answers, epoch 3, 12 up, 40 down
   *     c2000000's host half does not answer, asked 4 times        (`asked once` after the first)
   *     c2000000's host half is not asked
   *
   * with `, 7 dropped` at the end once something was dropped (`ChannelInfo.dropped`).
   */
  channelNote(host: string): string {
    const held = this.#held.get(host);
    if (!held?.copy) return '';
    const info = held.copy.channel.info();
    const whose = `${(held.block?.owner ?? host).slice(0, 8)}'s`;
    const dropped = Object.values(info.dropped).reduce((sum, one) => sum + one, 0);
    const counts = `${info.up} up, ${info.down} down${dropped > 0 ? `, ${dropped} dropped` : ''}`;
    if (info.state === 'welcomed') return `${whose} host half answers, epoch ${info.epoch}, ${counts}`;
    if (info.state === 'joining') return `${whose} host half does not answer, asked ${info.asked === 1 ? 'once' : `${info.asked} times`}${info.down + dropped > 0 ? `, ${counts}` : ''}`;
    return `${whose} host half is not asked`;
  }

  /**
   * The end of the panel's line about the content of the block `host` hosts: what came of its outside,
   * in the page's own words and numbers and nothing a host or its code wrote. Empty while there is
   * nothing to say: the program is not whole, or only waits for the visit.
   */
  note(host: string): string {
    const held = this.#held.get(host);
    if (!held?.version) return '';
    switch (held.outside) {
      case 'safemode':
        return 'safe mode';
      case 'waiting':
        return held.waits === 'box' ? 'made for another box' : held.waits === 'guard' ? 'skipped for now' : '';
      case 'making':
        return 'outside being made';
      case 'drawn':
        return `outside ${held.vertices} vertices`;
      case 'none':
        return 'no outside';
      case 'refused':
        return 'outside refused';
      case 'failed':
        return 'outside failed';
      case 'unmade':
        return 'outside not made';
    }
  }

  /**
   * Why the wall of this block stops the visitor now, in a short line for them, or null if it does not
   * (WHO IS LET IN, at the top of this file). The words are the page's own: no text of a host or its
   * program is in them. What a program failed with is in the panel.
   */
  closed(block: BlockInfo): string | null {
    const { content, graphics, interiors, network } = this.world;
    if (this.#safemode || graphics.backend !== 'webgpu') return null;
    const { host, visit } = block;
    const inside = interiors.state(host);
    if (inside === 'entered') return null;
    if (visit === 'full') return 'This block is full';
    if (visit === 'too-many' || visit === 'no-block') return 'This block is closed: its node did not let you in';
    if (inside === 'ready') return null;
    if (inside === 'failed') return 'This block is closed: its program failed';
    if (network.saysEmpty(host)) return null;
    const known = content.list().find((one) => one.host === host);
    if (known?.refused !== undefined) return 'This block is closed: its content was refused';
    if (!known) return `This block is loading${visit === 'visiting' ? ': waiting for its host' : ''}`;
    const held = this.#held.get(host);
    if (!held?.version) {
      const { bytes, bytesTotal } = known.progress;
      return `This block is loading: ${known.stalled ? 'stuck at ' : ''}${Math.floor((100 * bytes) / (bytesTotal || 1))}%`;
    }
    if (held.inside === false) return null;
    if (held.outside === 'waiting' && held.waits === 'box') return 'This block is closed: its program is for another box';
    if ((held.outside === 'waiting' && held.waits === 'guard') || held.barred === 'skipped') return 'This block is closed for now: the page crashed with it';
    if (held.barred === 'slow') return 'This block is closed for now: it is too slow on this device';
    if (held.barred === 'broken') return 'This block is closed: the page could not start it';
    return 'This block is loading: building its inside';
  }

  /** What is kept of a host, which is nothing yet if the host is new. */
  #entry(host: string): Held {
    let held = this.#held.get(host);
    if (!held) {
      held = { host, version: undefined, outside: 'waiting', waits: undefined, vertices: 0, triangles: 0, from: undefined, inside: undefined, barred: undefined, running: undefined, copy: undefined, named: undefined, block: undefined, run: 0 };
      this.#held.set(host, held);
    }
    return held;
  }

  /**
   * The host named a scene, whose files may still be arriving. Nothing is started or stopped by that,
   * but a copy of another version has no host half to speak with from now on: its channel is closed
   * in the next tick.
   */
  #named(host: string, name: string): void {
    const held = this.#held.get(host);
    if (held) held.named = name;
  }

  /**
   * Bytes that `peer` handed over for a program: they go to the channel of the copy of the block that
   * peer hosts, and are dropped and counted if no such copy runs here.
   */
  #heardFrom(peer: string, bytes: Uint8Array): void {
    const copy = this.#held.get(peer)?.copy;
    if (copy) copy.channel.receive(bytes, performance.now());
    else this.#strangers += 1;
  }

  /**
   * Whether the copy of `host`'s block that runs here knows `peer`, so that it can draw them itself: it was
   * told of them (PEOPLE, at the top of this file) in the tick it has answered last, which is the one the
   * picture of its things is of. Whoever its host has only just named is not known before the copy has
   * heard of them too, and a copy that is not welcomed knows nobody.
   */
  knows(host: string, peer: string): boolean {
    const copy = this.#held.get(host)?.copy;
    return copy?.told.get(copy.program.answered())?.has(peer) ?? false;
  }

  /**
   * The other people inside the block's box, for one `tick` of the copy: `PLAYER` records of the wall one
   * after the other, in the block's frame (PEOPLE, at the top of this file), or null for nobody. The
   * floats are this system's own and are written over at the next call. Whom it names is kept for `knows`.
   */
  #people(held: Held, copy: Copy, wire: Sandbox['wire'], tick: number): Float32Array | null {
    for (const before of copy.told.keys()) if (before < copy.program.answered()) copy.told.delete(before);
    const told = new Set<string>();
    copy.told.set(tick, told);
    const block = held.block;
    const numbers = copy.channel.numbers();
    if (!block || numbers.size === 0) return null;
    const { PLAYER, HAND, MAX_PLAYERS } = wire;
    const records = (this.#records ??= new Float32Array(MAX_PLAYERS * PLAYER.LENGTH));
    const { avatars } = this.world;
    // The block's frame: the middle of the box's floor, the world's axes.
    const centreX = block.min.x + block.size.x / 2;
    const centreZ = block.min.z + block.size.z / 2;
    let count = 0;
    for (const [peer, number] of numbers) {
      if (count === MAX_PLAYERS) break;
      if (number === copy.channel.me) continue;
      const drawn = avatars.drawn(peer);
      if (!drawn) continue;
      const x = drawn.position.x - centreX;
      const y = drawn.position.y;
      const z = drawn.position.z - centreZ;
      // Nobody whose feet are outside the box is told of. (A comparison with a number that is none is false.)
      if (!(Math.abs(x) <= block.size.x / 2 && y >= 0 && y <= block.size.y && Math.abs(z) <= block.size.z / 2)) continue;
      const at = count * PLAYER.LENGTH;
      records.fill(0, at, at + PLAYER.LENGTH);
      records[at + PLAYER.ID] = number;
      records[at + PLAYER.POSITION] = x;
      records[at + PLAYER.POSITION + 1] = y;
      records[at + PLAYER.POSITION + 2] = z;
      records[at + PLAYER.HEAD] = drawn.head.position.x - centreX;
      records[at + PLAYER.HEAD + 1] = drawn.head.position.y;
      records[at + PLAYER.HEAD + 2] = drawn.head.position.z - centreZ;
      drawn.head.rotation.toArray(records, at + PLAYER.HEAD_ROTATION);
      for (const [hand, from] of [[drawn.left, at + PLAYER.LEFT], [drawn.right, at + PLAYER.RIGHT]] as const) {
        if (!hand) continue;
        records[from + HAND.TRACKED] = 1;
        records[from + HAND.POSITION] = hand.position.x - centreX;
        records[from + HAND.POSITION + 1] = hand.position.y;
        records[from + HAND.POSITION + 2] = hand.position.z - centreZ;
        hand.rotation.toArray(records, from + HAND.ROTATION);
      }
      told.add(peer);
      count += 1;
    }
    return count === 0 ? null : records.subarray(0, count * PLAYER.LENGTH);
  }

  /** The files of the host's scene are whole: that version is the host's program from now on, and is started if everything holds. */
  #whole(host: string): void {
    const program = this.world.content.program(host);
    if (!program) return;
    const held = this.#entry(host);
    // The same version said again changes nothing, whatever came of it.
    held.named = program.name;
    if (held.version?.name === program.name) return;
    held.version = program;
    held.run += 1;
    // The inside of the version before is ended now, whatever comes of this one. Its outside stays
    // drawn until this one's is placed.
    if (held.running !== undefined && held.running !== program.name) this.world.interiors.drop(host);
    held.inside = undefined;
    held.barred = undefined;
    held.waits = undefined;
    held.outside = this.#safemode ? 'safemode' : 'waiting';
    if (!this.#safemode) this.#consider(held, this.world.blocks.list().find((block) => block.host === host));
  }

  /** The scene the host named is refused: nothing of that block is shown or run, also not what was. */
  #refused(host: string): void {
    this.#gone(host);
    this.world.interiors.drop(host);
  }

  /** There is no scene of this host any more: its outside goes. Its interior is the interiors' to keep for a while. */
  #gone(host: string): void {
    const held = this.#held.get(host);
    if (!held) return;
    held.version = undefined;
    held.named = undefined;
    held.run += 1;
    held.outside = 'waiting';
    held.waits = undefined;
    held.inside = undefined;
    this.world.outsides.gone(host);
    if (held.running === undefined) this.#held.delete(host);
  }

  /** The interiors hold nothing for this host any more: no version runs there, and the copy's channel is closed for good. */
  #dropped(host: string): void {
    const held = this.#held.get(host);
    if (!held) return;
    held.running = undefined;
    held.copy?.channel.close(performance.now());
    held.copy = undefined;
    if (!held.version) this.#held.delete(host);
  }

  /** Takes back what was started of a program and has it wait: nothing of it is drawn or runs until `waits` holds again. */
  #halt(held: Held, waits: Waits): void {
    held.run += 1;
    held.outside = 'waiting';
    held.waits = waits;
    this.world.outsides.gone(held.host);
    this.world.interiors.drop(held.host);
  }

  /** Starts a program that waits, if everything holds now; otherwise notes what it waits for. `block` is its block as a node lists it, if one does. */
  #consider(held: Held, block: BlockInfo | undefined): void {
    const version = held.version;
    if (!version) return;
    if (!block || block.visit !== 'visiting') {
      held.waits = 'visit';
      return;
    }
    if (!fits(block, version)) {
      held.waits = 'box';
      return;
    }
    // Nothing is started in a page that nobody looks at. The world ticks again when it is shown.
    if (typeof document !== 'undefined' && document.hidden) {
      held.waits = 'shown';
      return;
    }
    // A record that waits for the guard asked the cache already and found nothing: only the guard is asked again.
    if (held.waits === 'guard' && (this.#guard?.skippedFor(block.owner) ?? 0) > 0) return;
    held.waits = undefined;
    held.barred = undefined;
    held.outside = 'making';
    const run = (held.run += 1);
    this.#make(held, block, version, run).catch((error: unknown) => {
      // Nothing here is a program's doing: the sandbox's own files did not load, or the page has a fault.
      console.error(`the program of ${block.owner.slice(0, 8)}'s block could not be started`, error);
      if (held.run !== run) return;
      held.barred = 'broken';
      this.#bare(held, 'unmade');
    });
  }

  /** The sandbox's modules, loaded once, and ready when the crash guard knows which marks it found are a dead page's. */
  #load(): Promise<Sandbox> {
    this.#sandbox ??= Promise.all([import('../sandbox/program'), import('../sandbox/guard'), import('../sandbox/wire')]).then(async ([program, guard, wire]) => {
      await guard.settled;
      this.#guard = guard;
      return { program, guard, wire };
    });
    return this.#sandbox;
  }

  /**
   * Has the outside of `version` made and drawn, and its inside started, by the table at the top of
   * this file. `run` is the count this was begun under: once the record has moved on, what comes back
   * is still kept for the version, and nothing of it is shown.
   */
  async #make(held: Held, block: BlockInfo, version: WholeProgram, run: number): Promise<void> {
    const stale = (): boolean => held.run !== run;
    const { host } = held;
    const canDrawInside = this.world.graphics.backend === 'webgpu';
    const start: ProgramStart = {
      files: { main: version.main, files: version.files },
      name: nameBytes(version.name),
      host,
      owner: block.owner,
      size: version.size,
    };

    let kept = await this.#cache.get(version.name);
    if (stale()) return;
    const sandbox = await this.#load();
    if (stale()) return;

    if (kept?.outside === 'drawn') {
      const outside = await sandbox.program.place(kept.raw, version.size);
      if (stale()) return;
      if (outside.state === 'refused') {
        // The rule would not have let this mesh be kept: the rule has changed, or the store gave back another mesh.
        this.#cache.forget(version.name);
        kept = undefined;
      } else this.#heard(held, outside, 'cache');
    } else if (kept) this.#bare(held, kept.outside);

    if (kept) {
      held.inside = kept.inside;
      if (!kept.inside) return;
      if (!canDrawInside) return this.world.interiors.undrawn(block.owner);
      // The inside of this version may run already: it was kept while the visitor was away.
      if (held.running === version.name && this.world.interiors.holds(host)) return;
      // A program that the guard skips is not handed over: the next visit tries again.
      if (sandbox.guard.skippedFor(block.owner) > 0) held.barred = 'skipped';
      // Nor is one whose outside ran out of time here a while ago: its sandbox would be ended again.
      else if (this.#slowed(host, version.name)) held.barred = 'slow';
      if (held.barred) return;
      if (!(await this.#paced(host, stale))) return;
      // The program is run as if nothing were kept, so that it cannot tell (the top of this file).
      return this.#inside(sandbox, held, block, version, start, run, false);
    }

    if (sandbox.guard.skippedFor(block.owner) > 0) {
      held.outside = 'waiting';
      held.waits = 'guard';
      return;
    }
    if (this.#slowed(host, version.name)) {
      held.barred = 'slow';
      return this.#bare(held, 'unmade');
    }
    if (canDrawInside) {
      if (!(await this.#paced(host, stale))) return;
      return this.#inside(sandbox, held, block, version, start, run, true);
    }

    // The outside alone. A sandbox that still runs this host's outside for a version before has to answer first.
    await this.#alone.get(host);
    if (stale()) return;
    if (!(await this.#paced(host, stale))) return;
    this.#begun(host);
    const answer = sandbox.program.runOutside(start, 'webgl2');
    this.#alone.set(host, answer);
    const { outside, inside } = await answer;
    if (this.#alone.get(host) === answer) this.#alone.delete(host);
    this.#timed(host, version.name, outside);
    const keep = keptOf(outside, inside);
    if (keep) this.#cache.put(version.name, keep, host);
    if (stale()) return;
    this.#heard(held, outside, 'sandbox');
    if (keep) held.inside = inside;
    if (inside) this.world.interiors.undrawn(block.owner);
  }

  /**
   * Resolves to true once a sandbox may be started for this host's block: `paceMs` after the last
   * one was. Resolves to false if what waited is stale by then, and nothing is to be started.
   */
  async #paced(host: string, stale: () => boolean): Promise<boolean> {
    for (;;) {
      const wait = (this.#started.get(host) ?? -Infinity) + this.#times.paceMs - performance.now();
      if (wait <= 0) return !stale();
      await new Promise((done) => setTimeout(done, wait));
      if (stale()) return false;
    }
  }

  /** Notes that a sandbox is started for this host's block now. */
  #begun(host: string): void {
    this.#started.delete(host);
    this.#started.set(host, performance.now());
    for (const oldest of this.#started.keys()) {
      if (this.#started.size <= MAX_REMEMBERED) break;
      this.#started.delete(oldest);
    }
  }

  /** Whether nothing is started for this version now, because its outside, or its host's outsides, ran out of time on this machine a while ago. */
  #slowed(host: string, name: string): boolean {
    const now = performance.now();
    return (this.#slow.get(name)?.until ?? 0) > now || (this.#slow.get(`host ${host}`)?.until ?? 0) > now;
  }

  /**
   * Takes note of how an outside ended that a sandbox was started for. One that the gate's clock
   * ended counts against its version and its host, and nothing is started for either for a while.
   * One that the program answered clears both counts. Anything else (a sandbox that was given up or
   * ended, the guard) says nothing about how long the program takes.
   */
  #timed(host: string, name: string, outside: Outside): void {
    const keys = [name, `host ${host}`];
    if (outside.state !== 'failed' || outside.by === 'program') {
      for (const key of keys) this.#slow.delete(key);
      return;
    }
    if (outside.kind !== 'clock') return;
    const steps = this.#times.clockBackoffMs;
    for (const key of keys) {
      const times = (this.#slow.get(key)?.times ?? 0) + 1;
      this.#slow.delete(key);
      this.#slow.set(key, { times, until: performance.now() + (steps[Math.min(times, steps.length) - 1] ?? 0) });
    }
    for (const oldest of this.#slow.keys()) {
      if (this.#slow.size <= MAX_REMEMBERED) break;
      this.#slow.delete(oldest);
    }
  }

  /**
   * Starts the program, its outside first and its inside after, and hands ./Interiors what makes the
   * interior. Whatever the interiors hold for this host is dropped by that, so the version before
   * is ended before this one starts. With `heed` what the outside answers is drawn and kept;
   * without it the outside of this version is drawn already, from what was kept, and the answer is
   * only timed.
   *
   * The copy that is started gets its channel to the host half here (THE OTHER END, at the top of
   * this file): what the copy sends goes up through it, what it passes down goes to the copy through
   * the wall, and the copy's ticks are told of the people the channel's table names. The channel is
   * opened by `update`, and not before the copy's `create` has resolved.
   */
  #inside(sandbox: Sandbox, held: Held, block: BlockInfo, version: WholeProgram, start: ProgramStart, run: number, heed: boolean): void {
    const { NoInside, sandboxedProgram } = sandbox.program;
    const stale = (): boolean => held.run !== run;
    const { host } = held;
    const whose = `block ${block.owner.slice(0, 8)}`;
    this.#begun(host);
    const channel = new VisitorChannel(
      start.name,
      {
        send: (bytes) => this.world.network.sendProgram(host, bytes),
        down: (message) => program.net(message),
        report: (text) => {
          // A stranger's host can cause this line once a second and no more often; its words are the page's own.
          if (import.meta.env.DEV) console.warn(`${whose}: of what its host sent and its program said, ${text}`);
        },
      },
      performance.now(),
    );
    const program = sandboxedProgram(start, {
      outside: true,
      onOutside: (answer) => {
        this.#timed(host, version.name, answer);
        if (!heed) return;
        // Whether an inside follows is not known yet. Most programs have one; one that has none says so below.
        const keep = keptOf(answer, true);
        if (keep) this.#cache.put(version.name, keep, host);
        if (!stale()) this.#heard(held, answer, 'sandbox');
      },
      hooks: {
        sends: (list) => channel.sends(list, performance.now()),
        // Only a host's copy shares, and the wall ends a visitor's sandbox that tries: nothing comes here.
        share() {},
        // The actions a program declares are shown by nobody yet.
        acts() {},
      },
      people: (tick) => this.#people(held, copy, sandbox.wire, tick),
    });
    const copy: Copy = { name: version.name, program, channel, built: false, told: new Map() };
    const source: InteriorSource = {
      create: (page) =>
        program.create(page).then(
          (interior) => {
            if (!stale()) held.inside = true;
            // From here on the host may be asked to welcome the copy, if it is still the one that is held.
            if (held.copy === copy) copy.built = true;
            return interior;
          },
          (error: unknown) => {
            if (!(error instanceof NoInside)) throw error;
            // The program has no inside, which is no mistake, and is part of what is kept of its version.
            if (!stale()) held.inside = false;
            void this.#cache.get(version.name).then((kept) => {
              if (kept?.inside) this.#cache.put(version.name, { ...kept, inside: false }, held.host);
            });
            return null;
          },
        ),
      stop: () => program.stop(),
    };
    // Whatever was held for this host is dropped by this, and with it the copy before and its channel.
    this.world.interiors.hold(block, source);
    held.running = version.name;
    held.copy = copy;
  }

  /** What came of a program's outside: a mesh is drawn in place of the one before, and anything else takes the one before away. */
  #heard(held: Held, outside: Outside, from: 'cache' | 'sandbox'): void {
    if (outside.state !== 'drawn') return this.#bare(held, outside.state === 'failed' ? (outside.by === 'program' ? 'failed' : 'unmade') : outside.state);
    held.outside = 'drawn';
    held.vertices = outside.placed.vertices;
    held.triangles = outside.placed.triangles;
    held.from = from;
    this.world.outsides.set(held.host, outside.placed);
  }

  /** The block has no outside to draw, and `why` says why: the mesh before goes, and the block is its plain box. */
  #bare(held: Held, why: 'none' | 'refused' | 'failed' | 'unmade'): void {
    held.outside = why;
    this.world.outsides.set(held.host, null);
  }
}

declare module '../core/World' {
  interface Systems {
    programs: Programs;
  }
  interface WorldOptions {
    /** Run nothing of anybody's program and draw every block as its plain box. Left out, programs run. */
    safemode?: boolean;
    /** What remembers the outsides this browser made (../outside/cache). Left out, the page's own cache, which keeps them in IndexedDB. */
    outsideCache?: OutsideCache;
    /** Forget every outside this browser remembers before anything is drawn from them. Left out, they are kept. */
    forgetOutsides?: boolean;
    /** Times in place of `PROGRAM_TIMES`, each alone or both. */
    programTimes?: Partial<ProgramTimes>;
  }
}
