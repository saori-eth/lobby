// What reaches the whole process from outside, and what is thrown in it and caught by nobody: how `mv-host run`
// (./main.ts) and `mv-host serve` (./serve.ts) hear of both.

import { messageOf } from './errors.ts';

/** How long a host that was told to stop is given to leave, in milliseconds. */
export const STOP_TIMEOUT_MS = 5_000;
/**
 * The status a host's process exits with when it stopped because something in it threw that nothing caught.
 * It is none of the others: 0 after a signal, 1 for a command that failed, 2 for a refusal, 3 when retired.
 */
export const CRASHED_STATUS = 4;

/**
 * A wait for the process to be told to stop: Ctrl-C, the terminate signal a service manager sends, or the
 * hang-up a terminal sends when it is closed.
 */
export interface StopSignal {
  /** Resolves with the signal's name the first time the process is told. */
  told: Promise<string>;
  /** Stops listening for the signals. */
  off(): void;
}

/**
 * Begins to listen for the signals that stop the process. `again` is called when the process is told a
 * second time, which means: do not wait for anything.
 */
export function stopSignal(again: () => void): StopSignal {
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
export function uncaught(heard: (error: unknown) => void): () => void {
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
export function sleep(ms: number, hold: boolean): Promise<void> {
  return new Promise<void>((settle) => {
    const timer = setTimeout(settle, ms);
    if (!hold) timer.unref();
  });
}

/**
 * What was thrown, for the person who runs the host: where it was thrown from if it says so, which is
 * the error's own text and the path it took through the program, and else what it says.
 */
export function thrownText(error: unknown): string {
  return error instanceof Error && typeof error.stack === 'string' ? error.stack : messageOf(error);
}
