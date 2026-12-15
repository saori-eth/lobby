// The open files of the host's process that a process it starts would be handed without being asked.
//
// A process that starts another hands it every descriptor that is not marked to be closed at that
// moment. Node marks its own, but the WebRTC library a host's links run on keeps the host's UDP socket
// open without the mark. A child that held it could read and write on the host's links, and would keep
// the port bound after the host has gone. So whoever starts a process here (./gate-thread.ts the child
// of a program, ./ChildRun.ts the reaper) finds those descriptors first and covers each with one of
// nothing: the process then holds `/dev/null` under that number.
//
// The system lists a process's descriptors under `/proc`, which is Linux. A child is only ever started
// where `/proc` answers (./gate-thread.ts says why), so there is no machine where a child runs and this
// list is empty for want of a way to ask.

import { closeSync, openSync, readFileSync, readdirSync } from 'node:fs';

/** The flag of an open descriptor that says a process started by this one does not get it (`O_CLOEXEC`). */
const CLOSED_ON_START = 0o2000000;

/** The descriptors every process is started with, which are given on purpose: its input and its two outputs. */
const GIVEN = 3;

/**
 * The descriptors of this process beyond its three that a process it starts would inherit, as the
 * system lists them now under `proc`. None where the system does not list them.
 */
export function inheritable(proc: string): number[] {
  const found: number[] = [];
  let names: string[];
  try {
    names = readdirSync(`${proc}/self/fd`);
  } catch {
    return found;
  }
  for (const name of names) {
    const descriptor = Number(name);
    if (!Number.isInteger(descriptor) || descriptor < GIVEN) continue;
    try {
      const flags = /^flags:\s*([0-7]+)$/m.exec(readFileSync(`${proc}/self/fdinfo/${descriptor}`, 'utf8'));
      if (flags && (parseInt(flags[1], 8) & CLOSED_ON_START) === 0) found.push(descriptor);
    } catch {
      // It was closed since it was listed, as the one the list itself was read through is.
    }
  }
  return found;
}

/** One descriptor a process is started with: a pipe to this process, nothing, or an open descriptor of this process by its number. */
export type Given = 'pipe' | 'ignore' | number;

/**
 * What a process is started with in place of its descriptors: `first` for its three, and for every
 * further one that it would otherwise inherit, `/dev/null`. `close()` is called once the process is
 * started (or could not be): it closes this process's own hold on `/dev/null`.
 *
 * Node's own word for nothing (`ignore`) leaves a descriptor beyond the three as it is, which here is
 * the very thing to be covered; so `/dev/null` is opened once and named for each.
 */
export function covered(first: [Given, Given, Given], proc: string): { stdio: Given[]; close(): void } {
  const stdio: Given[] = [...first];
  const found = inheritable(proc);
  if (found.length === 0) return { stdio, close() {} };
  const nothing = openSync('/dev/null', 'r+');
  for (const descriptor of found) {
    while (stdio.length < descriptor) stdio.push('ignore');
    stdio[descriptor] = nothing;
  }
  return {
    stdio,
    close() {
      try { closeSync(nothing); } catch { /* it is closed already */ }
    },
  };
}
