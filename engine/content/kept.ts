// The files of blocks' programs that this browser keeps for the next visit, so that the host is asked
// for nothing but what has changed (decision 79).
//
// A block's files are blobs named by their hash, and so is the manifest that lists them. The state
// machine in crates/content decides what is fetched and checks every byte (*A store that outlives the
// machine* in its docs). This is the store it asks first. It believes nothing that comes from here: it
// checks it as it checks what a stranger sends, and says so when it was wrong (`drop`).
//
// WHERE. In IndexedDB, which belongs to the page's origin in this browser. No other origin can read it, and
// a block's program cannot: its sandbox has no origin and no store. Nothing kept here is sent anywhere.
// In a page's own life the state machine's memory holds what it fetched; this only outlives it.
//
// FOR WHOM. A host sees which files it is asked for, so it can also see which it is NOT asked for. Every
// blob is therefore kept for two people together, and given for no others:
//
// - the OWNER of the block whose host sent it, the identity that host proved. Were it given for another's
//   block, that one could list the files of a block it is curious about and read off who has been there.
//   For the same reason a blob that another's host merely named, while the page's memory held it, is not
//   kept for that one (`used`);
// - the PERSON this page acts for. A host can give every visitor a file made for that visitor alone. Were
//   it given after this browser has become somebody else, the host would know them again. What was kept
//   for another person goes as soon as the store is opened.
//
// So a host learns from what a returning visitor leaves out that this person has been at this owner's
// block before, and which version was there. Their identity, which every link proves, told it the first.
//
// HOW MUCH. At most `BLOB_LIMITS`, of which one owner's blobs take at most an `OWNER_SHARE`th. Over that,
// those used longest ago go first. Used is: kept, recalled, or part of a scene that became known. A store
// that does not take new blobs, for want of room most likely, gives up the older half of what it has beside
// them, and they are tried once more. A note that something was used is not worth that: it is let go.
// What was not used for `ageMs` goes too. `clear` forgets everything, which the page does when it is
// opened with `?forget`.
//
// WHAT THE STORE TELLS, AND WHOM. The owners of the blocks this person has visited, when, and their files. It
// is on this machine: whoever can read the browser's profile can read it, as with the outsides
// (../outside/cache).
//
// IT MAY FAIL, and nothing here lets that reach the page (../lib/database). A store that is not to be had
// answers every question at once with "not kept", and one that does not answer is given up by
// the state machine, which knows how long it has waited. Two tabs share the store: what the other has
// kept since this page was opened this page may fetch once more, and what the other threw out is not kept.

import { aged, asked, done, ENTRY_BYTES, openDatabase, OWNER_SHARE, surplus, within } from '../lib/database';
import type { Entry } from '../lib/database';
import type { KeptBlobs } from '../systems/Network';

/** How much is kept, at most. */
export interface BlobLimits {
  /** The most blobs, and the most bytes of them, for everybody together. One owner has an `OWNER_SHARE`th of each. */
  entries: number;
  bytes: number;
  /** How long a blob is kept after it was last used, in milliseconds. */
  ageMs: number;
}

/**
 * The limits of the page's store. One owner's share, 2048 blobs and 32 MiB, has room for the largest
 * program there can be (1024 files, 16 MiB) and the manifest, and for most of the version before it. The
 * three public homes are 240 KB together, so it holds hundreds of blocks like them. Thirty days are
 * those of the outsides.
 */
export const BLOB_LIMITS: BlobLimits = {
  entries: 8192,
  bytes: 128 * 1024 * 1024,
  ageMs: 30 * 24 * 60 * 60 * 1000,
};

/**
 * How long after the first thing to write everything that has gathered is written, in milliseconds. It keeps
 * the store out of the way while a block is being opened, and makes one transaction of its files.
 */
const WRITE_AFTER_MS = 500;

const DATABASE = 'mv-blobs';
const INDEX = 'index';
const BLOBS = 'blobs';

/** What the table `INDEX` holds of one blob. `by` is the owner. The blob's bytes are in `BLOBS` under the same key. */
interface Row extends Entry {
  person: string;
}

/** What is to be written under one key. */
interface Write {
  by: string;
  /** Whether what is there is not to be trusted: it is replaced, or goes if there are no bytes. Otherwise it stays and is used now. */
  replace: boolean;
  /** Gives the bytes, if they are still to be had. Left out when nothing is to be kept that is not there. */
  bytes?: () => Uint8Array | undefined;
}

/** The page's store of blobs: what the network asks (`KeptBlobs`), and what the page asks. */
export interface BlobStore extends KeptBlobs {
  /** Forgets everything. Resolves when the store is empty, or was not to be had for a while: it is emptied whenever it opens. Never rejects. */
  clear(): Promise<void>;
  /** Writes what waits to be written, and says how much is kept then. Null where there is no store. For a test or the console. */
  held(): Promise<{ entries: number; bytes: number } | null>;
}

/** Makes the store. The page makes one and keeps it for its life. `database` is a name of its own, for a test. */
export function createBlobStore(options: { limits?: Partial<BlobLimits>; database?: string } = {}): BlobStore {
  const limits: BlobLimits = { ...BLOB_LIMITS, ...options.limits };
  const bounds = {
    entries: limits.entries,
    bytes: limits.bytes,
    ownerEntries: limits.entries / OWNER_SHARE,
    ownerBytes: limits.bytes / OWNER_SHARE,
  };

  /** The database, once it was asked for and however long it takes, or null where there is none to be had. */
  let opening: Promise<IDBDatabase | null> | undefined;
  /** Whom the page acts for, from `begin` on. */
  let person = '';
  /** Done when `database` and `known` are there, or it has taken too long. It never fails. */
  let begun: Promise<void> = new Promise(() => {});
  let ready = false;
  let database: IDBDatabase | null = null;
  /**
   * The keys of what is kept for this person, as far as this page knows. With it the page is told at
   * once, without a look at the disk, that a block it has never seen is not kept.
   */
  let known = new Set<string>();
  /** What waits to be written, by key, and what writes it. */
  const waiting = new Map<string, Write>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let writing: Promise<void> = Promise.resolve();
  let warned = false;

  const keyOf = (owner: string, blob: string): string => `${person}:${owner}:${blob}`;

  const warn = (what: string, error: unknown): void => {
    if (warned) return;
    warned = true;
    console.warn(`the files of blocks are not kept for the next visit: ${what}: ${String(error)}`);
  };

  function opened(): Promise<IDBDatabase | null> {
    opening ??= openDatabase(options.database ?? DATABASE, (database) => {
      database.createObjectStore(INDEX, { keyPath: 'key' });
      database.createObjectStore(BLOBS);
    }).catch((error: unknown) => {
      warn('the store could not be opened', error);
      return null;
    });
    return opening;
  }

  /**
   * Takes out what is another person's, too old, or over the limits. With `writes`, which the store did not
   * take, it makes room for them: the older half of everything they do not name goes. Gives the keys of
   * what is left.
   */
  async function trim(db: IDBDatabase, writes?: ReadonlyMap<string, Write>): Promise<Set<string>> {
    const transaction = db.transaction([INDEX, BLOBS], 'readwrite');
    const over = done(transaction);
    over.catch(() => {});
    const rows = (await asked(transaction.objectStore(INDEX).getAll())) as Row[];
    const now = Date.now();
    const mine = rows.filter((row) => row.person === person && !aged(row, now, limits.ageMs));
    const left = new Set(mine.map((row) => row.key));
    const rest = writes ? mine.filter((row) => !writes.has(row.key)) : mine;
    for (const { key } of surplus(rest, bounds, writes ? Math.ceil(rest.length / 2) : 0)) left.delete(key);
    for (const { key } of rows) {
      if (left.has(key)) continue;
      transaction.objectStore(INDEX).delete(key);
      transaction.objectStore(BLOBS).delete(key);
    }
    await over;
    return left;
  }

  /** Writes these in one transaction, and says whether any bytes were among them. Fails if the store does not take them all. */
  async function write(db: IDBDatabase, writes: ReadonlyMap<string, Write>): Promise<boolean> {
    const transaction = db.transaction([INDEX, BLOBS], 'readwrite');
    const over = done(transaction);
    over.catch(() => {});
    const index = transaction.objectStore(INDEX);
    const blobs = transaction.objectStore(BLOBS);
    let added = false;
    try {
      await Promise.all(
        [...writes].map(async ([key, { by, replace, bytes }]) => {
          const row = (await asked(index.get(key))) as Row | undefined;
          if (row && !replace) {
            index.put({ ...row, used: Date.now() });
            return;
          }
          const data = bytes?.();
          if (data) {
            added = true;
            index.put({ key, person, by, used: Date.now(), bytes: ENTRY_BYTES + data.byteLength } satisfies Row);
            blobs.put(data.byteLength === data.buffer.byteLength ? data.buffer : data.slice().buffer, key);
          } else if (replace) {
            index.delete(key);
            blobs.delete(key);
          }
        }),
      );
    } catch (error) {
      // A put that throws leaves the transaction open.
      try {
        transaction.abort();
      } catch {
        // It was over already.
      }
      throw error;
    }
    await over;
    return added;
  }

  /** Writes what waits. If the store does not take it, it is tried once more: with room made if there are bytes to keep, and without the notes of use if not. */
  async function flush(): Promise<void> {
    await begun;
    const db = database;
    const writes = new Map(waiting);
    waiting.clear();
    if (!db || writes.size === 0) return;
    try {
      let added: boolean;
      try {
        added = await write(db, writes);
      } catch {
        if ([...writes.values()].some(({ bytes }) => bytes)) known = await trim(db, writes);
        else for (const [key, { replace }] of writes) if (!replace) writes.delete(key);
        added = await write(db, writes);
      }
      if (added) known = await trim(db);
    } catch (error) {
      warn('the store did not take them', error);
    }
  }

  function later(key: string, write: Write): void {
    if (ready && !database) return;
    // A write that never ends has the next ones wait: there are not more of them than the store has room for.
    if (waiting.size >= limits.entries && !waiting.has(key)) return;
    waiting.set(key, write);
    timer ??= setTimeout(flushed, WRITE_AFTER_MS);
  }

  /** Has what waits written after everything before it, and is done when it is. */
  function flushed(): Promise<void> {
    clearTimeout(timer);
    timer = undefined;
    writing = writing.then(flush);
    return writing;
  }

  /** Has it noted that this was used, unless what waits for it says more. */
  function used(owner: string, blob: string): void {
    const key = keyOf(owner, blob);
    if (!waiting.has(key)) later(key, { by: owner, replace: false });
  }

  function drop(owner: string, blob: string): void {
    const key = keyOf(owner, blob);
    known.delete(key);
    later(key, { by: owner, replace: true });
  }

  /** Answers for these, which this page believes are kept, in one transaction: each as it is read. */
  function read(db: IDBDatabase, owner: string, blobs: readonly string[], answer: (blob: string, bytes?: Uint8Array) => void): void {
    const left = new Set(blobs);
    const give = (blob: string, found?: unknown): void => {
      if (!left.delete(blob)) return;
      if (found instanceof ArrayBuffer) {
        used(owner, blob);
        answer(blob, new Uint8Array(found));
      } else {
        drop(owner, blob);
        answer(blob);
      }
    };
    const none = (): void => [...left].forEach((blob) => give(blob));
    try {
      const transaction = db.transaction(BLOBS, 'readonly');
      transaction.onabort = none;
      const table = transaction.objectStore(BLOBS);
      for (const blob of blobs) {
        const request = table.get(keyOf(owner, blob));
        request.onsuccess = () => give(blob, request.result);
        request.onerror = () => give(blob);
      }
    } catch {
      none();
    }
  }

  return {
    begin(who) {
      person = who;
      const listed = opened()
        .then(async (db) => db && { db, keys: await trim(db) })
        .catch((error: unknown) => {
          warn('the store could not be read', error);
          return null;
        });
      begun = within(listed, null).then((found) => {
        database = found?.db ?? null;
        known = found?.keys ?? known;
        ready = true;
      });
    },

    recall(owner, blobs, answer) {
      const now = (): void => {
        const there: string[] = [];
        for (const blob of blobs) {
          if (database && known.has(keyOf(owner, blob))) there.push(blob);
          else answer(blob);
        }
        if (database && there.length > 0) read(database, owner, there, answer);
      };
      if (ready) now();
      else void begun.then(now);
    },

    keep(owner, blob, bytes) {
      const key = keyOf(owner, blob);
      later(key, { by: owner, replace: waiting.get(key)?.replace ?? false, bytes });
    },

    used,

    drop,

    clear() {
      waiting.clear();
      known = new Set();
      // Whoever begins from now on gets the store once it is empty. One that opens late is emptied late.
      opening = opened().then(async (db) => {
        if (!db) return null;
        try {
          const transaction = db.transaction([INDEX, BLOBS], 'readwrite');
          const over = done(transaction);
          transaction.objectStore(INDEX).clear();
          transaction.objectStore(BLOBS).clear();
          await over;
        } catch (error) {
          warn('the store could not be emptied', error);
        }
        return db;
      });
      return within(opening, null).then(() => undefined);
    },

    async held() {
      await within(flushed(), undefined);
      if (!database) return null;
      const db = database;
      const rows = await within(Promise.resolve().then(() => asked(db.transaction(INDEX, 'readonly').objectStore(INDEX).getAll()) as Promise<Row[]>), null);
      if (!rows) return null;
      return { entries: rows.length, bytes: rows.reduce((sum, row) => sum + row.bytes, 0) };
    },
  };
}
