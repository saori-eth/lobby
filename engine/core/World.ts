// The world: every system by its key, and the one tick that runs over them.
//
// A world is put together by registering systems (see ./System), and what a world is depends only on
// which ones: the page registers what draws and steers, a host leaves those out. The world itself owns
// nothing that is drawn and drives nothing: whoever has a clock calls `tick`, a page from its frame
// callback and a host from a timer. So this file imports nothing but a type and runs wherever
// `performance.now()` is, in a page and in Node alike.

import type { System } from './System';

/**
 * Every system by its key on the world. A system's file adds its own line by declaring the interface again:
 *
 *     declare module '../core/World' {
 *       interface Systems { blocks: Blocks }
 *     }
 *
 * `world.blocks` is then typed in every file, with no import of that system's file.
 */
export interface Systems {}

/** What `init` is given. A system's file adds the settings it reads, in the way it adds its line to `Systems`. */
export interface WorldOptions {}

/**
 * Something that is called in a tick only while it asks to be (see `World.setHot`). It has the phases it
 * needs and leaves out the others.
 */
export interface Hot {
  fixedUpdate?(delta: number): void;
  update?(delta: number): void;
  lateUpdate?(delta: number): void;
  postLateUpdate?(delta: number): void;
}

export interface World extends Systems {}

/**
 * A world: the systems that were registered with it, each also at its key (`world.blocks`), and the clock
 * they are ticked by. It is made empty. `register` fills it, `init` initialises and starts what it holds,
 * and from then on whoever has a clock calls `tick`.
 */
export class World {
  /**
   * The longest a tick is taken to be, in seconds. After a pause (a tab that was hidden, a breakpoint) the
   * next tick moves everything by this much and no more, and runs no more fixed steps than fit in it.
   */
  maxDelta = 0.1;

  /** The length of a fixed step in seconds, which has to be more than nothing. */
  fixedDelta = 1 / 50;

  /** How many ticks there have been, with the one that is running. */
  frame = 0;

  /**
   * When the tick that is running began, in seconds on the clock of `performance.now()`. It is the time
   * `tick` was given, also where `delta` was cut short.
   */
  time = 0;

  /** How long the tick that is running is, in seconds: the time since the one before, from 0 to `maxDelta`. */
  delta = 0;

  /** The systems in the order they were registered, which is the order every phase calls them in. */
  readonly systems: System<any>[] = [];

  /** The time that has passed and has not been made into a fixed step yet, in seconds: always less than one step. */
  #accumulator = 0;

  /** What is hot, in the order it became so. */
  readonly #hot = new Set<Hot>();

  /**
   * Makes a system of `Kind`, puts it at `world[key]` and at the end of `systems`, and returns it. `Kind` has
   * to be the class the key stands for in `Systems`. A key that the world already has, from an earlier
   * `register` or as a member of its own, is an error.
   */
  register<K extends keyof Systems>(key: K, Kind: new (world: World) => Systems[K] & System<any>): Systems[K] {
    if (key in this) throw new Error(`the world already has '${String(key)}'`);
    const system = new Kind(this);
    const byKey: Systems = this;
    byKey[key] = system;
    this.systems.push(system);
    return system;
  }

  /**
   * Initialises every system in the order registered, each one awaited before the next begins, and then
   * starts the world. If a system's `init` fails, this fails with it: the systems after it are not
   * initialised and nothing is started.
   */
  async init(options: WorldOptions): Promise<void> {
    for (const system of this.systems) await system.init(options);
    this.start();
  }

  /** Sets the clock to now and starts every system in the order registered. `init` calls it. */
  start(): void {
    this.resync();
    for (const system of this.systems) system.start();
  }

  /**
   * One tick: every phase in turn, and within a phase every system in the order registered.
   *
   *     preTick
   *     the clock moves: `time`, `delta`, `frame`
   *     preFixedUpdate(willFixedStep)
   *     fixedUpdate(fixedDelta), postFixedUpdate(fixedDelta)    once for each fixed step that has come due
   *     preUpdate(alpha)
   *     update(delta)
   *     postUpdate(delta)
   *     lateUpdate(delta)
   *     postLateUpdate(delta)
   *     commit
   *     postTick
   *
   * `time` is in milliseconds on the clock of `performance.now()`, as a frame callback is given it. `delta`
   * is the time since the tick before (or since `start` or `resync`), no less than 0 and no more than
   * `maxDelta`. The time that passes is cut into fixed steps of `fixedDelta`: a tick runs as many as have
   * come due and keeps the rest for the next, and `alpha` is that rest as a part of a step.
   *
   * What is hot is called before the systems in `fixedUpdate`, `update`, `lateUpdate` and
   * `postLateUpdate`. A throw from anything ends the tick there, and the next tick is a whole one.
   *
   * It is a property and not a method so that it can be handed to a frame callback as it is.
   */
  readonly tick = (time: number): void => {
    const systems = this.systems;
    for (const system of systems) system.preTick();

    const now = time / 1000;
    const delta = Math.min(Math.max(now - this.time, 0), this.maxDelta);
    this.frame += 1;
    this.time = now;
    this.delta = delta;
    this.#accumulator += delta;

    const fixedDelta = this.fixedDelta;
    const willFixedStep = this.#accumulator >= fixedDelta;
    for (const system of systems) system.preFixedUpdate(willFixedStep);
    while (this.#accumulator >= fixedDelta) {
      for (const item of this.#hot) item.fixedUpdate?.(fixedDelta);
      for (const system of systems) system.fixedUpdate(fixedDelta);
      for (const system of systems) system.postFixedUpdate(fixedDelta);
      this.#accumulator -= fixedDelta;
    }

    const alpha = this.#accumulator / fixedDelta;
    for (const system of systems) system.preUpdate(alpha);
    for (const item of this.#hot) item.update?.(delta);
    for (const system of systems) system.update(delta);
    for (const system of systems) system.postUpdate(delta);
    for (const item of this.#hot) item.lateUpdate?.(delta);
    for (const system of systems) system.lateUpdate(delta);
    for (const item of this.#hot) item.postLateUpdate?.(delta);
    for (const system of systems) system.postLateUpdate(delta);
    for (const system of systems) system.commit();
    for (const system of systems) system.postTick();
  };

  /**
   * Takes the clock to `time` without a tick, so that the next tick is not as long as the pause before it.
   * `time` is in milliseconds, as `tick` takes it, and is now if it is left out. Call it just before the
   * first tick, and when ticks begin again after they had stopped.
   */
  resync(time: number = performance.now()): void {
    this.time = time / 1000;
  }

  /**
   * Makes `item` hot, or no longer hot. What is hot is called in the four phases of `Hot`, before the
   * systems, in the order the items became hot; an item that is hot already keeps its place. An item that
   * is taken off is not called from then on, also not later in a phase that is under way.
   */
  setHot(item: Hot, hot: boolean): void {
    if (hot) this.#hot.add(item);
    else this.#hot.delete(item);
  }

  /**
   * Ends the world: every system's `destroy`, in the reverse of the order registered, so that a system is
   * still whole while the ones that lean on it let go. The world is not to be ticked afterwards.
   */
  destroy(): void {
    for (let index = this.systems.length - 1; index >= 0; index -= 1) this.systems[index].destroy();
  }
}
