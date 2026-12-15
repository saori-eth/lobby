// The crash guard for programs: a host whose program ran when the tab died is not run again for ten
// minutes, so a program that takes all memory kills the tab once and not on every reload.
//
// It is the guard of ../blueprint/sandbox.ts (read its account there first) with one difference that a
// program's life needs. A blueprint's mark is held for the fraction of a second its pass takes; a
// program's is held from before its frame is made until its worker says 'stopped', which is the whole
// visit. Today's guard cannot tell a tab that crashed from one that is still open, so with marks held
// that long a second tab would never be given an interior while the first is open. Here a page that
// lives holds a Web Lock named by its own key for as long as it lives. The browser gives the lock up
// when the page dies, however it dies, so a page that starts asks which locks are held: a key whose
// lock is held belongs to a tab that is open, and is left alone; a key whose lock is free belongs to
// a page that is gone, and is read as before (left in the ordinary way: its late marks are taken
// over; else: it crashed, and every host it held a mark for is skipped).
//
// The marks are kept under keys of their own ('mv.runtime-guard.'), apart from the blueprints', so
// the two guards never read each other's. ./sandboxes.ts asks both before it runs a program.
//
// Asking for the locks takes a moment. Until the answer is there, the hosts another page's key names
// are skipped (`settled` resolves when it is). A browser without Web Locks (a page that is not served
// securely has none) answers as today's guard does: an open tab's hosts are skipped too.

/** What the keys the marks are kept under begin with. Each page has a key of its own, which is also its lock's name. */
const GUARD_KEY = 'mv.runtime-guard.';
/** How long a host is skipped after a crash, and how long a mark is kept for a program that was ended for cause. */
export const CRASH_SKIP_MS = 600_000;

/** What a page keeps under its key. */
interface Marks {
  /** Whose program runs since when. */
  running: Record<string, number>;
  /** Whose program was ended for cause, and until when its worker is held to be able to kill the tab. */
  late: Record<string, number>;
  /** Whose mark a page found when it started, and when. */
  found: Record<string, number>;
  /** The page was left in the ordinary way. */
  left: boolean;
}

function readMarks(key: string): Marks {
  const times = (value: unknown): Record<string, number> =>
    typeof value === 'object' && value !== null
      ? Object.fromEntries(Object.entries(value).filter((entry): entry is [string, number] => typeof entry[1] === 'number'))
      : {};
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(key) ?? '{}');
    const marks = typeof stored === 'object' && stored !== null ? (stored as Record<string, unknown>) : {};
    return { running: times(marks.running), late: times(marks.late), found: times(marks.found), left: marks.left === true };
  } catch {
    return { running: {}, late: {}, found: {}, left: false };
  }
}

const ownKey = GUARD_KEY + Math.random().toString(36).slice(2) + Date.now().toString(36);
const found = new Map<string, number>();
const running = new Map<string, { holders: number; since: number }>();
const late = new Map<string, number>();
/** Hosts that another page's key names, until it is known whether that page lives. */
const unsure = new Set<string>();
let left = false;

function writeMarks(): void {
  const marks: Marks = {
    running: Object.fromEntries(Array.from(running, ([owner, mark]) => [owner, mark.since])),
    late: Object.fromEntries(late),
    found: Object.fromEntries(found),
    left,
  };
  try {
    if (running.size + late.size + found.size === 0) localStorage.removeItem(ownKey);
    else localStorage.setItem(ownKey, JSON.stringify(marks));
  } catch {
    // A browser that keeps nothing has no identity to lose either, and no guard.
  }
}

function expire(owner: string, until: number): void {
  setTimeout(() => {
    if (late.get(owner) !== until) return;
    late.delete(owner);
    writeMarks();
  }, Math.min(Math.max(0, until - Date.now()), 2 ** 31 - 1));
}

/** Resolves when this page knows which of the marks it found are a dead page's. */
export const settled: Promise<void> = (async () => {
  const now = Date.now();
  let keys: string[] = [];
  try {
    keys = Array.from({ length: localStorage.length }, (_, at) => localStorage.key(at) ?? '').filter((key) => key.startsWith(GUARD_KEY));
  } catch {
    // No store, no guard.
  }
  const read = keys.map((key): [string, Marks] => [key, readMarks(key)]);
  for (const [, marks] of read) {
    if (marks.left) continue;
    for (const owner of Object.keys(marks.running)) unsure.add(owner);
    for (const [owner, until] of Object.entries(marks.late)) if (until > now) unsure.add(owner);
  }
  addEventListener('pagehide', () => {
    running.clear();
    left = true;
    writeMarks();
  });
  addEventListener('pageshow', (event) => {
    if (!event.persisted) return;
    left = false;
    writeMarks();
  });

  // This page's own lock, held until the page is gone, and the locks of the pages that live.
  let live: Set<string> | undefined;
  try {
    const locks = navigator.locks;
    void locks.request(ownKey, () => new Promise<void>(() => {}));
    live = new Set((await locks.query()).held?.map((lock) => lock.name ?? '') ?? []);
  } catch {
    // No Web Locks: every other key is read as a dead page's, as the blueprints' guard does.
  }

  let took = false;
  for (const [key, marks] of read) {
    if (live?.has(key)) continue;
    took = true;
    for (const [owner, at] of Object.entries(marks.found)) found.set(owner, Math.max(found.get(owner) ?? 0, Math.min(at, now)));
    const lasting = Object.entries(marks.late).filter(([, until]) => until > now);
    if (marks.left) {
      for (const [owner, until] of lasting) late.set(owner, Math.max(late.get(owner) ?? 0, until));
    } else {
      for (const owner of [...Object.keys(marks.running), ...lasting.map(([owner]) => owner)]) found.set(owner, now);
    }
    try {
      localStorage.removeItem(key);
    } catch {
      // It is read again by the next page, which skips the same hosts.
    }
  }
  unsure.clear();
  for (const [owner, until] of late) expire(owner, until);
  if (took) writeMarks();
})();

/** How long this owner's program is still skipped, in milliseconds. Zero: it is not. */
export function skippedFor(owner: string): number {
  if (unsure.has(owner)) return CRASH_SKIP_MS;
  const at = found.get(owner);
  if (at === undefined) return 0;
  const remaining = at + CRASH_SKIP_MS - Date.now();
  if (remaining > 0) return remaining;
  found.delete(owner);
  writeMarks();
  return 0;
}

/** The owners whose programs are skipped now, each with the milliseconds left: what a panel says. */
export function skipped(): [string, number][] {
  return [...new Set([...found.keys(), ...unsure])].map((owner): [string, number] => [owner, skippedFor(owner)]).filter(([, remaining]) => remaining > 0);
}

/** A program of this owner is about to be given its frame: the mark is written before any of its code runs. */
export function hold(owner: string): void {
  const mark = running.get(owner);
  if (mark) mark.holders += 1;
  else {
    running.set(owner, { holders: 1, since: Date.now() });
    writeMarks();
  }
}

/**
 * A program of this owner is over. `stopped` says that its worker said so itself, or that none of the
 * owner's code ran. Otherwise the worker may run on, and the mark is kept as a late one for
 * `CRASH_SKIP_MS` from now.
 */
export function release(owner: string, stopped: boolean): void {
  if (!stopped) {
    const until = Date.now() + CRASH_SKIP_MS;
    late.set(owner, until);
    expire(owner, until);
  }
  const mark = running.get(owner);
  if (mark && (mark.holders -= 1) <= 0) running.delete(owner);
  writeMarks();
}
