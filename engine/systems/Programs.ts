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
// One record is kept for each block's host, with the program's version, its files and how it stands.
// What a program says to the other end of its block, and what is said to it, will pass through that
// record; nothing of it is built, and a program is told of nobody and hears nothing.

import { System } from '../core/System';
import type { WorldOptions } from '../core/World';
import { createOutsideCache } from '../outside/cache';
import type { Kept, OutsideCache } from '../outside/cache';
import type { Outside, ProgramHooks, ProgramStart, SandboxedProgram } from '../sandbox/program';
import type { BlockInfo } from './Blocks';
import type { WholeProgram } from './Content';
import type { InteriorSource } from './Interiors';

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
  /** The name of the version whose inside was handed to ./Interiors and has not been dropped there. */
  running: string | undefined;
  /**
   * The program whose inside runs, while one does. What is said to a program from outside its sandbox
   * goes down through it (`net`, `act`); nothing says anything yet.
   */
  program: SandboxedProgram | undefined;
  /**
   * Counts what was begun for this host. Everything that is waited for remembers the count it was
   * begun under, and an answer that comes back under an older one changes nothing that is shown.
   */
  run: number;
}

/** The two modules of the sandbox that this system calls. They are loaded when the first program needs them, so a page that meets no program loads neither. */
interface Sandbox {
  program: typeof import('../sandbox/program');
  guard: typeof import('../sandbox/guard');
}

/** What a program says that is not drawn is taken by nobody yet. */
const NO_HOOKS: ProgramHooks = { sends() {}, share() {}, acts() {} };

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

  /** Keeps whether the page runs nothing, the times, and the cache: the world's, or one of its own. With `forgetOutsides` the cache is emptied first. */
  init(options: WorldOptions): void {
    this.#safemode = options.safemode ?? false;
    this.#times = { ...PROGRAM_TIMES, ...options.programTimes };
    this.#cache = options.outsideCache ?? createOutsideCache();
    if (options.forgetOutsides) void this.#cache.clear();
  }

  /** Begins to listen to the content for programs that are whole, refused or gone, and to the interiors for one that was dropped. */
  start(): void {
    const { content, interiors } = this.world;
    content.on('complete', (host) => this.#whole(host));
    content.on('refused', (host) => this.#refused(host));
    content.on('gone', (host) => this.#gone(host));
    interiors.on('dropped', (host) => this.#dropped(host));
  }

  /**
   * Looks at every record once: one that waits is started if everything holds now, and one that was
   * started is stopped if the node lists its block with another box than the program's.
   */
  update(): void {
    if (this.#safemode || this.#held.size === 0) return;
    const blocks = new Map(this.world.blocks.list().map((block) => [block.host, block]));
    for (const held of [...this.#held.values()]) {
      if (!held.version) continue;
      const block = blocks.get(held.host);
      if (held.outside === 'waiting') this.#consider(held, block);
      else if (block && !fits(block, held.version)) this.#halt(held, 'box');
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
    }));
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

  /** What is kept of a host, which is nothing yet if the host is new. */
  #entry(host: string): Held {
    let held = this.#held.get(host);
    if (!held) {
      held = { host, version: undefined, outside: 'waiting', waits: undefined, vertices: 0, triangles: 0, from: undefined, inside: undefined, running: undefined, program: undefined, run: 0 };
      this.#held.set(host, held);
    }
    return held;
  }

  /** The files of the host's scene are whole: that version is the host's program from now on, and is started if everything holds. */
  #whole(host: string): void {
    const program = this.world.content.program(host);
    if (!program) return;
    const held = this.#entry(host);
    // The same version said again changes nothing, whatever came of it.
    if (held.version?.name === program.name) return;
    held.version = program;
    held.run += 1;
    // The inside of the version before is ended now, whatever comes of this one. Its outside stays
    // drawn until this one's is placed.
    if (held.running !== undefined && held.running !== program.name) this.world.interiors.drop(host);
    held.inside = undefined;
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
    held.run += 1;
    held.outside = 'waiting';
    held.waits = undefined;
    held.inside = undefined;
    this.world.outsides.gone(host);
    if (held.running === undefined) this.#held.delete(host);
  }

  /** The interiors hold nothing for this host any more: no version runs there. */
  #dropped(host: string): void {
    const held = this.#held.get(host);
    if (!held) return;
    held.running = undefined;
    held.program = undefined;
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
    held.outside = 'making';
    const run = (held.run += 1);
    this.#make(held, block, version, run).catch((error: unknown) => {
      // Nothing here is a program's doing: the sandbox's own files did not load, or the page has a fault.
      console.error(`the program of ${block.owner.slice(0, 8)}'s block could not be started`, error);
      if (held.run === run) this.#bare(held, 'unmade');
    });
  }

  /** The sandbox's modules, loaded once, and ready when the crash guard knows which marks it found are a dead page's. */
  #load(): Promise<Sandbox> {
    this.#sandbox ??= Promise.all([import('../sandbox/program'), import('../sandbox/guard')]).then(async ([program, guard]) => {
      await guard.settled;
      this.#guard = guard;
      return { program, guard };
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
      if (sandbox.guard.skippedFor(block.owner) > 0) return;
      // Nor is one whose outside ran out of time here a while ago: its sandbox would be ended again.
      if (this.#slowed(host, version.name)) return;
      if (!(await this.#paced(host, stale))) return;
      // The program is run as if nothing were kept, so that it cannot tell (the top of this file).
      return this.#inside(sandbox, held, block, version, start, run, false);
    }

    if (sandbox.guard.skippedFor(block.owner) > 0) {
      held.outside = 'waiting';
      held.waits = 'guard';
      return;
    }
    if (this.#slowed(host, version.name)) return this.#bare(held, 'unmade');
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
   */
  #inside(sandbox: Sandbox, held: Held, block: BlockInfo, version: WholeProgram, start: ProgramStart, run: number, heed: boolean): void {
    const { NoInside, sandboxedProgram } = sandbox.program;
    const stale = (): boolean => held.run !== run;
    this.#begun(held.host);
    const program = sandboxedProgram(start, {
      outside: true,
      onOutside: (answer) => {
        this.#timed(held.host, version.name, answer);
        if (!heed) return;
        // Whether an inside follows is not known yet. Most programs have one; one that has none says so below.
        const keep = keptOf(answer, true);
        if (keep) this.#cache.put(version.name, keep, held.host);
        if (!stale()) this.#heard(held, answer, 'sandbox');
      },
      hooks: NO_HOOKS,
    });
    const source: InteriorSource = {
      create: (page) =>
        program.create(page).then(
          (interior) => {
            if (!stale()) held.inside = true;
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
    this.world.interiors.hold(block, source);
    held.running = version.name;
    held.program = program;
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
