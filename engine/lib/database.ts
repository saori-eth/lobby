// What the page's stores in IndexedDB have in common: how one is opened and waited for, and which
// entries go when it holds too much. Two things are kept there, the outsides of blocks
// (../outside/cache) and the files of their programs (../content/kept), each in a database of its own.
//
// A store may fail in every way, and its user takes each failure for "not kept": a browser that gives no
// IndexedDB (a private window may not), one that refuses to open it, a full disk, a write that is
// aborted, a read that never answers.

/**
 * How long a read or an opening of a store is waited for, in milliseconds. A store that has not
 * answered by then is taken to hold nothing.
 */
export const STORE_WAIT_MS = 2000;

/** The part of a store that what one owner caused may take, of its entries' bytes: one in this many. */
export const OWNER_SHARE = 4;

/**
 * What an entry counts for beside its bytes: its name, its numbers and what a store keeps around them.
 * It makes an entry without bytes count for something.
 */
export const ENTRY_BYTES = 256;

/** What every entry of a store says of itself. */
export interface Entry {
  key: string;
  /** When it was last put or used, in milliseconds since 1970. */
  used: number;
  /** Whose share of the store it counts for. */
  by: string;
  /** What it counts for, in bytes. */
  bytes: number;
}

/** How much a store holds, at most, and how much of it one owner caused. */
export interface StoreLimits {
  entries: number;
  bytes: number;
  ownerEntries: number;
  ownerBytes: number;
}

/** A request of a store as a promise. */
export function asked<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('the store failed'));
  });
}

/** A transaction of a store as a promise that is done when everything in it is written, and fails if it was aborted. */
export function done(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(transaction.error ?? new Error('the store aborted'));
    transaction.onerror = () => reject(transaction.error ?? new Error('the store failed'));
  });
}

/** `work`, or `otherwise` if it fails or takes longer than `STORE_WAIT_MS`. */
export function within<T>(work: Promise<T>, otherwise: T): Promise<T> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(otherwise), STORE_WAIT_MS);
    work.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      () => {
        clearTimeout(timer);
        resolve(otherwise);
      },
    );
  });
}

/** Opens a database, which `make` gives its tables when it is new. It fails if the browser gives none or refuses it, and may never answer. */
export function openDatabase(name: string, make: (database: IDBDatabase) => void): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(name, 1);
    request.onupgradeneeded = () => make(request.result);
    request.onsuccess = () => {
      // Another tab that needs the database changed lets this one go, and this page goes on without it.
      request.result.onversionchange = () => request.result.close();
      resolve(request.result);
    };
    request.onerror = () => reject(request.error ?? new Error('it could not be opened'));
    request.onblocked = () => reject(new Error('another tab holds it'));
  });
}

/** Whether an entry was last used more than `ageMs` ago. One whose time is no number, or lies in the future, is as old as can be. */
export function aged({ used }: Entry, now: number, ageMs: number): boolean {
  return !(Number.isFinite(used) && used <= now && now - used <= ageMs);
}

/**
 * The entries that have to go, the ones used longest ago first: of each owner what is over one owner's
 * share, then of all the others what is over the store's limits, and with `make` at least that many of them.
 */
export function surplus<E extends Entry>(entries: readonly E[], limits: StoreLimits, make = 0): E[] {
  const size = ({ bytes }: E): number => (Number.isFinite(bytes) ? bytes : 0);
  const oldest = [...entries].sort((a, b) => a.used - b.used);
  const gone: E[] = [];
  const owners = new Map<string, { entries: number; bytes: number }>();
  for (const entry of oldest) {
    const owner = owners.get(String(entry.by ?? '')) ?? { entries: 0, bytes: 0 };
    owner.entries += 1;
    owner.bytes += size(entry);
    owners.set(String(entry.by ?? ''), owner);
  }
  const left: E[] = [];
  for (const entry of oldest) {
    const owner = owners.get(String(entry.by ?? ''))!;
    if (owner.entries <= limits.ownerEntries && owner.bytes <= limits.ownerBytes) {
      left.push(entry);
      continue;
    }
    gone.push(entry);
    owner.entries -= 1;
    owner.bytes -= size(entry);
  }
  let count = left.length;
  let bytes = left.reduce((sum, entry) => sum + size(entry), 0);
  for (const entry of left) {
    if (make <= 0 && count <= limits.entries && bytes <= limits.bytes) break;
    gone.push(entry);
    count -= 1;
    bytes -= size(entry);
    make -= 1;
  }
  return gone;
}
