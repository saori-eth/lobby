// A system is one part of a world: the network, the blocks, the avatars. Every part has the same shape,
// which is this class. The world makes a system when it is registered, initialises and starts it once,
// and then calls it in every phase of every tick (see ./World). A system overrides the phases it has
// work in and leaves the others alone.
//
// A system reaches the others through `this.world`, by the key each was registered under, and never by
// importing another system's file. What happens in one system is heard in another by listening: the one
// emits under a name, and whoever called `on` with that name is told.

import type { World, WorldOptions } from './World';

/** One call of `on`: what to call, and whether it has been taken off since. */
interface Listener<Args extends unknown[]> {
  heard: (...args: Args) => void;
  off: boolean;
}

/**
 * The base of every system. `Events` names what the system emits: for each name, what its listeners are
 * given, as a tuple. A `System<{ placed: [host: string] }>` emits `placed` with a host, and nothing else.
 */
export class System<Events extends { [K in keyof Events]: unknown[] } = {}> {
  /** The world this system is part of. */
  readonly world: World;

  /** Who listens to each name, in the order they began to. A list here is replaced, never changed. */
  readonly #listeners = new Map<keyof Events, Listener<never>[]>();

  /**
   * The world calls this from `register`. A constructor sets its own fields and nothing more: the other
   * systems are not all there yet, and are reached from `init` on.
   */
  constructor(world: World) {
    this.world = world;
  }

  /**
   * Calls `heard` whenever this system emits `name`, after the listeners that were added before it.
   * Returns what takes it off again: once that has been called, `heard` is not called any more, also not
   * by an emit that is under way. Every call of `on` adds a listener of its own, so a function given twice
   * is called twice, and each of the two is taken off by what its own call returned.
   */
  on<K extends keyof Events>(name: K, heard: (...args: Events[K]) => void): () => void {
    const listener: Listener<Events[K]> = { heard, off: false };
    this.#listeners.set(name, [...(this.#listeners.get(name) ?? []), listener]);
    return () => {
      if (listener.off) return;
      listener.off = true;
      this.#listeners.set(name, this.#listeners.get(name)!.filter((each) => each !== listener));
    };
  }

  /**
   * Tells everyone who listens to `name`, in the order they were added, before it returns. A listener that
   * is added while they are being told hears the next emit, not this one. A listener that throws is not
   * caught: the throw comes out of `emit`, and the listeners after it are not told.
   */
  protected emit<K extends keyof Events>(name: K, ...args: Events[K]): void {
    const listeners = this.#listeners.get(name) as Listener<Events[K]>[] | undefined;
    if (!listeners) return;
    for (const listener of listeners) if (!listener.off) listener.heard(...args);
  }

  /**
   * Called once, before anything ticks, with the options the world was given. Systems are initialised in
   * the order they were registered and each is awaited before the next begins, so a system finds done
   * whatever the ones registered before it do in theirs. If it throws or its promise fails, the world's
   * `init` fails with it and no system is started.
   */
  init(_options: WorldOptions): void | Promise<void> {}

  /**
   * Called once, after every system's `init` is done, in the order registered. The place to begin
   * listening to other systems.
   */
  start(): void {}

  /**
   * The first phase of a tick. The world's clock has not moved yet: `world.time`, `world.delta` and
   * `world.frame` are still those of the tick before.
   */
  preTick(): void {}

  /** Called before the fixed steps of this tick. `willFixedStep` says whether there is at least one. */
  preFixedUpdate(_willFixedStep: boolean): void {}

  /**
   * One fixed step, for what has to advance in equal steps whatever the rate of ticks. `delta` is always
   * `world.fixedDelta`, in seconds. A tick has none, one or several of these, as many as have come due.
   */
  fixedUpdate(_delta: number): void {}

  /** Called after every system's `fixedUpdate`, once for each fixed step, with the same `delta`. */
  postFixedUpdate(_delta: number): void {}

  /**
   * Called after the fixed steps of this tick. `alpha` is how far the tick has come into the fixed step
   * that is not yet due, from 0 to just under 1: how to blend the last two fixed states into what is shown.
   */
  preUpdate(_alpha: number): void {}

  /** The tick's own step. `delta` is `world.delta`: the seconds since the tick before, at most `world.maxDelta`. */
  update(_delta: number): void {}

  /** Called after every system's `update`, with the same `delta`. */
  postUpdate(_delta: number): void {}

  /** A second step, for what follows whatever moved in `update` and `postUpdate`. The same `delta`. */
  lateUpdate(_delta: number): void {}

  /** Called after every system's `lateUpdate`, with the same `delta`. */
  postLateUpdate(_delta: number): void {}

  /** Puts out what the tick has made: the place to draw the frame. */
  commit(): void {}

  /** The last phase of a tick. */
  postTick(): void {}

  /**
   * Called once, when the world ends, in the reverse of the order registered: the place to give back what
   * the system took (listeners, timers, connections). The world does not tick afterwards.
   */
  destroy(): void {}
}
