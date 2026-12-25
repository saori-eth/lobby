// Whose work is being done, in a process that hosts several blocks (./serve.ts).
//
// What is thrown and caught by nobody ends the process of one block, which is started again by whatever started it.
// With several blocks in one process that would end them all for the fault of one. So everything a block's host does
// is done in the block's name: Node keeps the name over timers, promises, threads and sockets (`AsyncLocalStorage`),
// and whoever hears of the throw can ask whose it was.
//
// Two things Node does not do, and this file does:
//
//   * What comes in on a socket that a server took, or out of a library that is not JavaScript, has nobody's name. Such
//     a callback goes through `bound`, made while the block's own work was being done.
//   * After a throw out of `process.nextTick` the name is left lying about, and what has none would be taken for that
//     block's. So whoever asks for the name of a throw (`whoseThrow`) also puts it away.
//
// A process of one block (`mv-host run`) names nobody, and nothing here changes anything for it.

import { AsyncLocalStorage } from 'node:async_hooks';

/** Hears what was thrown in the work of one block and caught by nobody. */
export type Broke = (error: unknown) => void;

const whose = new AsyncLocalStorage<Broke | undefined>();

/** Does `work`, and everything that comes of it later, in the name of the block that `broke` stands for. */
export function inName<T>(broke: Broke, work: () => T): T {
  return whose.run(broke, work);
}

/** For whoever hears of a throw nobody caught, at the moment they do: who is to hear of it, or `undefined` for a throw that is nobody's. */
export function whoseThrow(): Broke | undefined {
  const broke = whose.getStore();
  whose.enterWith(undefined);
  return broke;
}

/**
 * `work` as a callback that is always called in the name it is made in now, and whose throws that block hears of itself.
 * Made in nobody's name it is `work` as it is.
 */
export function bound<Given extends unknown[], Gives>(work: (...given: Given) => Gives): (...given: Given) => Gives | undefined {
  const broke = whose.getStore();
  if (broke === undefined) return work;
  return (...given) =>
    whose.run(broke, () => {
      try {
        return work(...given);
      } catch (error) {
        broke(error);
        return undefined;
      }
    });
}

/** An object of callbacks, each `bound`. In nobody's name it is the object as it is. */
export function allBound<Callbacks extends object>(callbacks: Callbacks): Callbacks {
  if (whose.getStore() === undefined) return callbacks;
  return Object.fromEntries(
    Object.entries(callbacks).map(([name, work]) => [name, typeof work === 'function' ? bound((...given: unknown[]) => work.apply(callbacks, given)) : work]),
  ) as Callbacks;
}
