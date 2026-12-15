// The check a host makes of its folder before it serves it: `mv-bot validate <folder>`, run as a
// subprocess, which builds and places every entity as a visitor would.
//
// The command's own answer is taken as it stands:
//
//   * status 0: every entity is ok, and the check passes;
//   * status 1: an entity is not ok. Each one that is not gives one line, the line a hosting `mv-bot`
//     reports for it: the first line of its paragraph and the reason below it, joined by `: `, as in
//     `entity 3 (parts/lamp.js): FAILED while running (not-finite): parts/lamp.js:3:27: ...`;
//   * status 2: the folder does not load, and what the command wrote to standard error is the lines.
//
// Anything else is a check that could not be made: the program is not there, it took longer than the
// time it is given, it was ended by a signal, or it exited with a status that means nothing here. That
// says nothing about the folder, so it is no verdict: the check's promise fails, with an error whose
// message says what happened. A host does not serve a folder because its check broke, and it makes the
// check again a little later (see `FolderCheck` and `Hosting` in the engine).
//
// The subprocess is the host's while it runs, and nothing of the host's is the subprocess's:
//
//   * It is started in a process group of its own and ended with all of it, when it takes too long and
//     when the host stops (`stop`). A host that leaves does not leave a check behind.
//   * It gets its three outputs and nothing else. The WebRTC library keeps the host's UDP socket open in
//     a way a subprocess would inherit, and a subprocess that held it would keep the port bound after the
//     host has gone; so every descriptor a subprocess would inherit is found before it is started
//     (`inheritable`) and covered there with one of nothing. This is done where the system shows a
//     process its descriptors under `/proc`, which is Linux.
//
// No shell is involved: the program is started with its arguments as a list.

import { spawn } from 'node:child_process';
import type { ChildProcess, StdioOptions } from 'node:child_process';
import { closeSync, constants, openSync, readFileSync, readdirSync } from 'node:fs';
import { access, stat } from 'node:fs/promises';
import { delimiter, isAbsolute, join, resolve } from 'node:path';
import type { Readable } from 'node:stream';

import type { CheckChoice } from './args.ts';
import { Refusal, codeOf } from './errors.ts';
import type { FolderCheck } from './types.ts';

/** How long one run of the check may take, in milliseconds, unless it is told otherwise. */
export const CHECK_TIMEOUT_MS: number = 30_000;

/** The most that is kept of what the check writes to one of its outputs, in bytes. */
const MAX_OUTPUT_LEN = 4 * 1024 * 1024;

/** What to run as the check, and on what. */
export interface CheckOptions {
  /** The path of `mv-bot`. */
  bot: string;
  /** The folder to check. It must not begin with `-`: `mv-bot` would read it as a flag. */
  folder: string;
  /** How long one run may take, in milliseconds. Without it, `CHECK_TIMEOUT_MS`. */
  timeoutMs?: number;
}

/** How a run of the check ended. */
type Ended =
  | { how: 'exited'; status: number; out: string; err: string }
  | { how: 'signal'; signal: string }
  | { how: 'timeout' }
  | { how: 'stopped' }
  | { how: 'not-started'; code: string };

/** One output of the subprocess, collected up to `MAX_OUTPUT_LEN` bytes. */
function collect(stream: Readable | null): () => string {
  const chunks: Buffer[] = [];
  let length = 0;
  stream?.on('data', (chunk: Buffer) => {
    if (length < MAX_OUTPUT_LEN) chunks.push(chunk.subarray(0, MAX_OUTPUT_LEN - length));
    length += chunk.length;
  });
  // A pipe that breaks is the subprocess's end, which is reported as that.
  stream?.on('error', () => {});
  return () => Buffer.concat(chunks).toString('utf8');
}

/** The flag of an open descriptor that says a program started by this process does not get it (`O_CLOEXEC`). */
const CLOSED_ON_START = 0o2000000;

/**
 * The descriptors of this process beyond its three outputs that a subprocess would inherit, as the
 * system lists them now. None where the system does not list them.
 */
export function inheritable(): number[] {
  const found: number[] = [];
  let names: string[];
  try {
    names = readdirSync('/proc/self/fd');
  } catch {
    return found;
  }
  for (const name of names) {
    const descriptor = Number(name);
    if (!Number.isInteger(descriptor) || descriptor <= 2) continue;
    try {
      const flags = /^flags:\s*([0-7]+)$/m.exec(readFileSync(`/proc/self/fdinfo/${descriptor}`, 'utf8'));
      if (flags && (parseInt(flags[1], 8) & CLOSED_ON_START) === 0) found.push(descriptor);
    } catch {
      // It was closed since it was listed, as the one the list itself was read through is.
    }
  }
  return found;
}

/**
 * Ends a subprocess that was started in a group of its own, and whatever it started in that group. The
 * signal cannot be caught, which is right for a check: it changes nothing outside itself.
 */
function end(child: ChildProcess): void {
  try {
    if (child.pid !== undefined) process.kill(-child.pid, 'SIGKILL');
  } catch {
    // The group is gone already.
  }
  child.kill('SIGKILL');
}

/** A run of the check: how it ended, once it has, and a way to end it now. */
interface Run {
  ended: Promise<Ended>;
  stop(): void;
}

/** Runs `bot validate folder` for at most `timeoutMs`. */
function run(bot: string, folder: string, timeoutMs: number): Run {
  let stop = (): void => {};
  const ended = new Promise<Ended>((settle) => {
    // Its input is nothing and its two outputs are read here. Every other descriptor it would inherit is
    // nothing there too: see the head of this file.
    const stdio: StdioOptions = ['ignore', 'pipe', 'pipe'];
    const covered = inheritable();
    const nothing = covered.length > 0 ? openSync('/dev/null', 'r+') : undefined;
    for (const descriptor of covered) {
      while (stdio.length < descriptor) stdio.push('ignore');
      stdio[descriptor] = nothing!;
    }
    let child: ChildProcess;
    try {
      child = spawn(bot, ['validate', folder], { stdio, detached: true });
    } finally {
      if (nothing !== undefined) closeSync(nothing);
    }
    const [out, err] = [collect(child.stdout), collect(child.stderr)];
    let over = false;
    const finish = (how: Ended): void => {
      if (over) return;
      over = true;
      clearTimeout(timer);
      settle(how);
    };
    const endNow = (how: Ended): void => {
      end(child);
      // Something the subprocess started may still hold its outputs open; nothing more is read of them.
      child.stdout?.destroy();
      child.stderr?.destroy();
      finish(how);
    };
    const timer = setTimeout(() => endNow({ how: 'timeout' }), timeoutMs);
    stop = (): void => endNow({ how: 'stopped' });
    child.on('error', (error: Error) => finish({ how: 'not-started', code: codeOf(error) }));
    // `close` comes once the outputs have been read to their end, which `exit` does not wait for.
    child.on('close', (status: number | null, signal: string | null) => {
      if (status !== null) finish({ how: 'exited', status, out: out(), err: err() });
      else finish({ how: 'signal', signal: signal ?? 'unknown' });
    });
  });
  return { ended, stop: () => stop() };
}

/** Text as its lines, without the empty ones. */
function lines(text: string): string[] {
  return text.split('\n').map((line) => line.replace(/\r$/, '')).filter((line) => line.trim() !== '');
}

/** The first line of an entity's paragraph in the report of `mv-bot validate`. */
const HEADLINE = /^entity \d+ \(.*\): (ok|FAILED while running \(.*\)|REFUSED after building \(.*\))$/;
/** The last line of the report. */
const SUMMARY = /^\d+ entities: \d+ ok, /;
/** What a build measured, the second line of an entity that was built. */
const MEASURED = /^ {2}\d+ vertices, \d+ triangles, \d+ of \d+ steps$/;
/** How far a build that failed got, the line after its reason. */
const STEPS = /^ {2}after \d+ of \d+ steps$/;

/**
 * The lines a hosting `mv-bot` reports for a report of `mv-bot validate`: for each entity that is not
 * ok, the first line of its paragraph and its reason, joined by `: `. An entity that is ok gives none.
 *
 * A reason is one line, except when the error a module threw has line breaks in its message: then the
 * line holds them, as the bot's does.
 */
export function failures(report: string): string[] {
  const found: string[] = [];
  const all = report.split('\n');
  for (let at = 0; at < all.length; at++) {
    const headline = HEADLINE.exec(all[at]);
    if (!headline || headline[1] === 'ok') continue;
    // The paragraph runs to the next entity's first line or to the report's last.
    let end = at + 1;
    while (end < all.length && !HEADLINE.test(all[end]) && !SUMMARY.test(all[end])) end++;
    let body = all.slice(at + 1, end);
    if (headline[1].startsWith('FAILED')) {
      // The reason, then how far the build got, then what the module logged.
      let steps = body.length - 1;
      while (steps >= 0 && !STEPS.test(body[steps])) steps--;
      if (steps >= 0) body = body.slice(0, steps);
    } else {
      // What was measured, then the reason, then what the module logged.
      if (body.length > 0 && MEASURED.test(body[0])) body = body.slice(1);
      const log = body.findIndex((line) => line.startsWith('  log: '));
      if (log >= 0) body = body.slice(0, log);
    }
    while (body.length > 0 && body[body.length - 1].trim() === '') body.pop();
    const reason = body.join('\n').replace(/^ {2}/, '');
    found.push(reason === '' ? all[at] : `${all[at]}: ${reason}`);
    at = end - 1;
  }
  return found;
}

/** A host's check, and how the host ends it when it stops. */
export type HostCheck = FolderCheck & {
  /**
   * Ends the run of the check that is under way, if one is, with everything it started, and has every
   * later call fail without starting anything. The promise is done once nothing of a run is left. A
   * second call does the same.
   */
  stop(): Promise<void>;
};

/**
 * The check of the folder `options.folder` by the `mv-bot` at `options.bot`, as the head of this file
 * describes it. Every call runs the command anew, and the reading it is given is not used: the command
 * reads the folder itself, which is why a host looks at the files once more after the check and serves
 * the reading only if none of them changed.
 *
 * Its promise gives the lines of what is wrong with the folder, none if it passes, and fails if the check
 * could not be made, with an error that says why in one sentence without its first word's capital, to be
 * read after `the check could not be made: `.
 */
export function createCheck(options: CheckOptions): HostCheck {
  const timeoutMs = options.timeoutMs ?? CHECK_TIMEOUT_MS;
  /** The runs under way. A host makes one check at a time, and whoever else calls may make more. */
  const running = new Set<Run>();
  let stopped = false;
  const check = async (): Promise<string[]> => {
    if (stopped) throw new Error('the host is stopping');
    const one = run(options.bot, options.folder, timeoutMs);
    running.add(one);
    const ended = await one.ended.finally(() => running.delete(one));
    switch (ended.how) {
      case 'not-started':
        throw new Error(`${options.bot} could not be started (${ended.code})`);
      case 'timeout':
        throw new Error(`it did not end within ${timeoutMs / 1000} s and was stopped`);
      case 'stopped':
        throw new Error('the host is stopping');
      case 'signal':
        throw new Error(`it was ended by the signal ${ended.signal}`);
      case 'exited': {
        if (ended.status === 0) return [];
        if (ended.status === 1) {
          const found = failures(ended.out);
          return found.length > 0 ? found : ['the check found an entity that is not ok and did not say which'];
        }
        if (ended.status === 2) {
          const said = lines(ended.err);
          return said.length > 0 ? said : ['the check says the folder does not load and did not say why'];
        }
        const said = lines(ended.err);
        throw new Error(`it exited with status ${ended.status}${said.length > 0 ? `, and said: ${said[0]}` : ''}`);
      }
    }
  };
  const stop = async (): Promise<void> => {
    stopped = true;
    const ends = [...running].map((one) => one.ended);
    for (const one of running) one.stop();
    await Promise.all(ends);
  };
  return Object.assign(check, { stop });
}

/** Whether a program that can be run lies at `path`. */
async function runnable(path: string): Promise<boolean> {
  try {
    await access(path, constants.X_OK);
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}

/**
 * The path of the `mv-bot` that `choice` means, or `undefined` if the choice is to make no check.
 * `path`: the program at that path. `find`: the one `$MV_BOT` names, or else the first `mv-bot` in a
 * folder of `$PATH`.
 *
 * It throws a `Refusal` with status 2 if there is no such program: a host that was not told to serve
 * unchecked does not start without its check.
 */
export async function findBot(
  choice: CheckChoice,
  env: Record<string, string | undefined>,
): Promise<string | undefined> {
  if (choice.kind === 'none') return undefined;
  const without = 'give --check <path of mv-bot>, or --no-check to serve the folder without building it first';
  if (choice.kind === 'path') {
    if (await runnable(choice.path)) return resolve(choice.path);
    throw new Refusal(`--check: ${choice.path} is not a program that can be run`);
  }
  const named = env.MV_BOT;
  if (named !== undefined && named !== '') {
    if (await runnable(named)) return resolve(named);
    throw new Refusal(`MV_BOT names ${named}, which is not a program that can be run: ${without}`);
  }
  for (const folder of (env.PATH ?? '').split(delimiter)) {
    // An empty or relative entry of PATH means the current folder, which is not searched for a check.
    if (!isAbsolute(folder)) continue;
    const candidate = join(folder, 'mv-bot');
    if (await runnable(candidate)) return candidate;
  }
  throw new Refusal(`mv-bot was not found, and the folder is checked with it: ${without}`);
}

/**
 * Runs `bot validate` followed by `words`, with this process's own input and outputs, and gives the
 * status it exited with: what `mv-host validate` is. A program that could not be started or was ended
 * by a signal gives a `Refusal` with status 2.
 */
export function validate(bot: string, words: string[]): Promise<number> {
  return new Promise<number>((settle, refuse) => {
    const child = spawn(bot, ['validate', ...words], { stdio: 'inherit' });
    child.on('error', (error: Error) => refuse(new Refusal(`${bot} could not be started (${codeOf(error)})`)));
    child.on('exit', (status: number | null, signal: string | null) => {
      if (status !== null) settle(status);
      else refuse(new Refusal(`${bot} was ended by the signal ${signal ?? 'unknown'}`));
    });
  });
}
