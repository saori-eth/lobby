// What this browser remembers of the outsides it has made, so that a block seen again is drawn
// without its program being run again (decision 49).
//
// Every visitor runs a block's `outside` in the block's sandbox (../sandbox/program). What comes of
// it depends on the program's version alone: its files and the box it declares, which is what the
// manifest's name stands for. So the answer is kept under that name, and the next time a block with
// that version is visited, by whichever host it is served, the answer is taken from here and no
// sandbox is started for the outside.
//
// WHAT IS KEPT is the answer as the sandbox gave it:
//
// - a mesh: the RAW mesh, as the program's writer finished it, and never the placed one. Whoever
//   takes a raw mesh from here hands it to the rule of outsides again (`place` in
//   ../sandbox/program, which asks the gate) before anything is drawn, so the page believes its own
//   disk no more than it believes a stranger, and a change of the rule needs nothing done here;
// - that the program draws no outside;
// - that its outside failed or was refused, as that verdict alone, without arrays.
//
// With each goes whether the program has an inside.
//
// WHAT IS NEVER KEPT is an answer the page gave for the program: the gate's clock ran out, the
// sandbox was ended, the crash guard skipped the owner (`by: 'page'` of `Outside`). Those say
// nothing about the version. Keeping them out is the caller's to do: this file keeps what it is
// handed.
//
// WHERE. In memory for the page's life, and, for meshes and for "no outside", in IndexedDB, which
// belongs to the page's origin in this browser: another origin cannot read it, a sandbox's frame has
// no origin and so no store at all, and nothing kept here is ever sent anywhere. A raw mesh made in
// one visitor's browser is never handed to another's. A failure or a refusal is kept in memory
// only: it stops one bad version from being run at every approach while the page lives, and a page
// that is loaded anew tries once more, since a failure may have been this machine's (no memory left,
// say) and not the version's.
//
// HOW MUCH. Both places are bounded by a number of entries and a number of bytes (`CacheLimits`).
// When one is over, the entries that were used longest ago go first.
//
// ONE HOST'S SHARE. With each entry goes the host whose block it was made for, for this count alone
// (the key stays the version's name, so two hosts that serve one program share its entry). Of all
// that is kept, the entries one host caused are at most `hostEntries` and a `HOST_SHARE`th of the
// bytes, in memory and in the store: a host that names a new version every few seconds, each with a
// mesh as large as a mesh may be, pushes out its own older versions and nobody else's.
//
// HOW LONG. An entry of the store that was not used for `storeAgeMs` is not read any more and goes.
// `clear` forgets everything at once, which the page does when it is opened with `?forget`.
//
// WHAT THE STORE TELLS, AND WHOM. A row for every version this browser drew: the version's name, the
// host it was made for, when it was last used, its counts and its mesh. That is a list of blocks
// this browser has been near, and it is on this machine: whoever can read the browser's profile can
// read it, and so can any script that runs in the page's own origin. No other origin can. A block's
// program cannot either: its sandbox has no origin and no store. And a program cannot find out
// whether its own version is kept here, because it is run the same way either way
// (../systems/Programs, WHAT IS STARTED).
//
// THE STORE MAY FAIL, and nothing here lets that reach the page: a browser that gives no IndexedDB
// (a private window may not), one that refuses to open it, a full disk, a write that is aborted, a
// read that never answers. Each is taken as "not kept": `get` answers with what memory has or with
// nothing, within `STORE_WAIT_MS`, and `put` gives up without a word but one line on the console.

import { MAX_MESH_TRIANGLES, MAX_MESH_VERTICES, MESH_TRIANGLE_BYTES, MESH_VERTEX_BYTES, OUTSIDE_API } from '../sandbox/wire';
import type { RawMesh } from '../sandbox/wire';

/**
 * What is kept of one version of a program.
 *
 * - `drawn`: its outside as the sandbox handed it over. The mesh has passed the rule once, when it was
 *   made, and is handed to the rule again by whoever takes it from here.
 * - `none`: its main file exports no `outside`.
 * - `refused`, `failed`: its outside was refused by the rule, or failed by the program's own word.
 *
 * `inside` says whether the program has an inside (its main file exports `init`), as far as that was
 * known when this was kept.
 */
export type Kept =
  | { outside: 'drawn'; raw: RawMesh; inside: boolean }
  | { outside: 'none'; inside: boolean }
  | { outside: 'refused' | 'failed'; inside: boolean };

/** How much is kept, at most. A side that is over loses the entries that were used longest ago. */
export interface CacheLimits {
  /** The most entries and the most bytes of meshes kept in memory, for the page's life. */
  memoryEntries: number;
  memoryBytes: number;
  /** The most entries and the most bytes of meshes kept in IndexedDB, in this browser. */
  storeEntries: number;
  storeBytes: number;
  /** The most entries that one host caused, in memory and in the store each. */
  hostEntries: number;
  /** How long an entry of the store is kept after it was last used, in milliseconds. */
  storeAgeMs: number;
}

/**
 * The limits of the page's cache. The largest outside is 2 MiB (`mv_mesh::MAX_MESH_LEN`) and the dev
 * world's five homes take 2.6 MB together, so the store holds the outsides of a few dozen large
 * blocks and of hundreds of small ones. Memory holds what was seen lately: enough for every block a
 * visitor can be near at once (the client visits at most eight) many times over.
 *
 * One host's four entries are the version it serves and the three before it, which is what an author
 * who tries a change and takes it back needs. Thirty days is long enough for a block that is passed
 * once a month to be drawn at once, and short enough that the list of where this browser has been
 * (the top of this file) does not reach back for ever.
 */
export const CACHE_LIMITS: CacheLimits = {
  memoryEntries: 64,
  memoryBytes: 16 * 1024 * 1024,
  storeEntries: 256,
  storeBytes: 64 * 1024 * 1024,
  hostEntries: 4,
  storeAgeMs: 30 * 24 * 60 * 60 * 1000,
};

/**
 * The part of a place's bytes that the entries of one host may take: one in this many. A quarter of
 * memory is 4 MiB, which holds the largest mesh there is (2 MiB) and a smaller one beside it.
 */
export const HOST_SHARE = 4;

/**
 * What an entry counts for beside its mesh, in bytes: its name, its numbers and what a store keeps
 * around them. It makes an entry without a mesh count for something.
 */
const ENTRY_BYTES = 256;

/**
 * How long a read or an opening of the store is waited for, in milliseconds. A store that has not
 * answered by then is taken to hold nothing: the outside is made again, which is what would have
 * happened without a cache.
 */
const STORE_WAIT_MS = 2000;

/** The name of the page's database, and of its two tables: what is known of each entry, and the meshes' bytes. */
const DATABASE = 'mv-outsides';
const INDEX = 'index';
const MESHES = 'meshes';

/** What the table `INDEX` holds of one entry. The mesh's bytes are in `MESHES` under the same key. */
interface Row {
  /** `OUTSIDE_API`, a colon, and the manifest's name in hex. */
  key: string;
  /** The `OUTSIDE_API` the entry was made under. An entry of another is never read and is the first to go. */
  api: number;
  /** When the entry was last put or taken, in milliseconds since 1970. */
  used: number;
  /** The host whose block the entry was made for, in hex, or '' if nobody said: counted for one host's share and for nothing else. */
  by: string;
  /** What the entry counts for, in bytes. */
  bytes: number;
  outside: 'drawn' | 'none';
  inside: boolean;
  vertices: number;
  triangles: number;
}

/** What `OutsideCache.held` says of one of the two places. */
export interface CacheCount {
  entries: number;
  bytes: number;
}

/** The cache of outsides (see the top of this file). */
export interface OutsideCache {
  /**
   * What is kept under this manifest's name (64 hex digits), or undefined. Never rejects, and answers
   * within `STORE_WAIT_MS` whatever the store does. A mesh that is given is the cache's own: whoever
   * takes it neither changes nor moves its buffer (`place` of ../sandbox/program copies it).
   */
  get(name: string): Promise<Kept | undefined>;
  /**
   * Keeps this under the manifest's name, in place of what was kept under it. A mesh's buffer is the
   * cache's from then on: the caller neither changes nor moves it. Never throws: what cannot be kept
   * is not kept. `by` is the host whose block this was made for, in hex: what one host caused is
   * held to that host's share, its entries that were used longest ago going first.
   */
  put(name: string, kept: Kept, by?: string): void;
  /** Forgets what is kept under this name. */
  forget(name: string): void;
  /** Forgets everything, in memory and in the store. Resolves when the store is empty, or was not to be had. Never rejects. */
  clear(): Promise<void>;
  /**
   * How much is kept in memory and in the store, for a test or the console. `store` is null where
   * nothing is kept outside memory: the cache was made so, or the browser gives no store.
   */
  held(): Promise<{ memory: CacheCount; store: CacheCount | null }>;
}

/** What to make a cache with. Everything may be left out. */
export interface CacheOptions {
  /** Whether meshes are kept in IndexedDB as well as in memory. Left out: yes. */
  persist?: boolean;
  /** Limits in place of `CACHE_LIMITS`, each alone or all. */
  limits?: Partial<CacheLimits>;
  /** The name of the database, for a test that wants one of its own. */
  database?: string;
}

const keyOf = (name: string): string => `${OUTSIDE_API}:${name}`;

/** The bytes an entry counts for. */
const bytesOf = (kept: Kept): number => ENTRY_BYTES + (kept.outside === 'drawn' ? kept.raw.buffer.byteLength : 0);

/** Whether these are counts and a buffer that a raw mesh can have. Whether the mesh is one that may be drawn is the rule's to say. */
function meshLike(vertices: unknown, triangles: unknown, buffer: unknown): buffer is ArrayBuffer {
  if (!Number.isInteger(vertices) || !Number.isInteger(triangles) || !(buffer instanceof ArrayBuffer)) return false;
  const [v, t] = [vertices as number, triangles as number];
  if (v < 0 || v > MAX_MESH_VERTICES || t < 0 || t > MAX_MESH_TRIANGLES) return false;
  return buffer.byteLength === MESH_VERTEX_BYTES * v + MESH_TRIANGLE_BYTES * t;
}

/** A request of the store as a promise. */
function asked<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('the store failed'));
  });
}

/** A transaction of the store as a promise that is done when everything in it is written, and fails if it was aborted. */
function done(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(transaction.error ?? new Error('the store aborted'));
    transaction.onerror = () => reject(transaction.error ?? new Error('the store failed'));
  });
}

/** `work`, or `otherwise` if it fails or takes longer than `STORE_WAIT_MS`. */
function within<T>(work: Promise<T>, otherwise: T): Promise<T> {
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

/**
 * Makes a cache of outsides. The page makes one and keeps it for its life (`Programs` of
 * ../systems/Programs does, unless the world's options hand it one).
 */
export function createOutsideCache(options: CacheOptions = {}): OutsideCache {
  const limits: CacheLimits = { ...CACHE_LIMITS, ...options.limits };
  const database = options.database ?? DATABASE;

  /** What memory holds, by name, in the order last used: the first is the one used longest ago. With each goes the host it was made for. */
  const memory = new Map<string, Kept>();
  const madeFor = new Map<string, string>();
  let memoryBytes = 0;

  /** The store, once it was asked for: the open database, or null where there is none to be had. */
  let store: Promise<IDBDatabase | null> | undefined;
  /** Whether a failure of the store was written to the console already. One line says it for the page's life. */
  let warned = false;

  const warn = (what: string, error: unknown): void => {
    if (warned) return;
    warned = true;
    console.warn(`the outsides of blocks are not kept for the next visit: ${what}: ${String(error)}`);
  };

  /** Opens the database, once. Null: the browser gives none, refuses it or does not answer; nothing is kept outside memory then. */
  function opened(): Promise<IDBDatabase | null> {
    if (options.persist === false) return Promise.resolve(null);
    store ??= within(
      new Promise<IDBDatabase | null>((resolve, reject) => {
        const request = indexedDB.open(database, 1);
        request.onupgradeneeded = () => {
          request.result.createObjectStore(INDEX, { keyPath: 'key' });
          request.result.createObjectStore(MESHES);
        };
        request.onsuccess = () => {
          // Another tab that needs the database changed lets this one go, and this page goes on in memory.
          request.result.onversionchange = () => request.result.close();
          resolve(request.result);
        };
        request.onerror = () => reject(request.error ?? new Error('it could not be opened'));
        request.onblocked = () => reject(new Error('another tab holds it'));
      }).catch((error: unknown) => {
        warn('the store could not be opened', error);
        return null;
      }),
      null,
    );
    return store;
  }

  function remember(name: string, kept: Kept, by: string): void {
    forgetInMemory(name);
    memory.set(name, kept);
    madeFor.set(name, by);
    memoryBytes += bytesOf(kept);
    // One host's share first: of what this host caused, the entries used longest ago go, and the one
    // that was just put goes too if it alone is over.
    let entries = 0;
    let bytes = 0;
    for (const [other, held] of memory) {
      if (madeFor.get(other) !== by) continue;
      entries += 1;
      bytes += bytesOf(held);
    }
    for (const [oldest, held] of memory) {
      if (entries <= limits.hostEntries && bytes <= limits.memoryBytes / HOST_SHARE) break;
      if (madeFor.get(oldest) !== by) continue;
      forgetInMemory(oldest);
      entries -= 1;
      bytes -= bytesOf(held);
    }
    // Then everything together, the same way.
    for (const oldest of memory.keys()) {
      if (memory.size <= limits.memoryEntries && memoryBytes <= limits.memoryBytes) break;
      forgetInMemory(oldest);
    }
  }

  function forgetInMemory(name: string): void {
    const held = memory.get(name);
    if (!held) return;
    memory.delete(name);
    madeFor.delete(name);
    memoryBytes -= bytesOf(held);
  }

  /** Whether an entry of the store was last used too long ago to be read (`storeAgeMs`). An entry whose time is no number, or lies in the future, is as old as can be. */
  const aged = (row: Row, now: number): boolean => !(Number.isFinite(row.used) && row.used <= now && now - row.used <= limits.storeAgeMs);

  /**
   * Takes out of the store what is over its limits, the entries used longest ago first: of each host
   * what is over one host's share, then of all of them what is over the store's limits. Every entry
   * of another `OUTSIDE_API` and every entry that is too old goes whatever the limits say, and with
   * `make` so do that many of the entries used longest ago.
   */
  async function trim(db: IDBDatabase, make = 0): Promise<void> {
    const transaction = db.transaction([INDEX, MESHES], 'readwrite');
    const finished = done(transaction);
    const all = (await asked(transaction.objectStore(INDEX).getAll())) as Row[];
    all.sort((a, b) => a.used - b.used);
    const now = Date.now();
    const size = (row: Row): number => (Number.isFinite(row.bytes) ? row.bytes : 0);
    const drop = (row: Row): void => {
      transaction.objectStore(INDEX).delete(row.key);
      transaction.objectStore(MESHES).delete(row.key);
    };
    // What is not this cache's to read goes first, and counts for nothing below.
    const rows: Row[] = [];
    for (const row of all) {
      if (row.api !== OUTSIDE_API || aged(row, now)) drop(row);
      else rows.push(row);
    }
    // One host's share.
    const hosts = new Map<string, { entries: number; bytes: number }>();
    for (const row of rows) {
      const host = hosts.get(String(row.by ?? '')) ?? { entries: 0, bytes: 0 };
      host.entries += 1;
      host.bytes += size(row);
      hosts.set(String(row.by ?? ''), host);
    }
    const left: Row[] = [];
    for (const row of rows) {
      const host = hosts.get(String(row.by ?? ''))!;
      if (host.entries <= limits.hostEntries && host.bytes <= limits.storeBytes / HOST_SHARE) {
        left.push(row);
        continue;
      }
      drop(row);
      host.entries -= 1;
      host.bytes -= size(row);
    }
    // Everything together.
    let entries = left.length;
    let bytes = left.reduce((sum, row) => sum + size(row), 0);
    let room = make;
    for (const row of left) {
      const over = entries > limits.storeEntries || bytes > limits.storeBytes;
      if (room <= 0 && !over) continue;
      drop(row);
      entries -= 1;
      bytes -= size(row);
      room -= 1;
    }
    await finished;
  }

  /** Writes one entry to the store. Fails if the store does not take it. */
  async function write(db: IDBDatabase, name: string, kept: Kept & { outside: 'drawn' | 'none' }, by: string): Promise<void> {
    const key = keyOf(name);
    const transaction = db.transaction([INDEX, MESHES], 'readwrite');
    const over = done(transaction);
    const mesh = kept.outside === 'drawn' ? kept.raw : undefined;
    const row: Row = {
      key,
      api: OUTSIDE_API,
      used: Date.now(),
      by,
      bytes: bytesOf(kept),
      outside: kept.outside,
      inside: kept.inside,
      vertices: mesh?.vertices ?? 0,
      triangles: mesh?.triangles ?? 0,
    };
    try {
      transaction.objectStore(INDEX).put(row);
      if (mesh) transaction.objectStore(MESHES).put(mesh.buffer, key);
      else transaction.objectStore(MESHES).delete(key);
    } catch (error) {
      // A put that throws leaves the transaction open: it is ended here, and its end is nobody's failure but this one's.
      over.catch(() => {});
      try {
        transaction.abort();
      } catch {
        // It was over already.
      }
      throw error;
    }
    await over;
  }

  /** Keeps one entry in the store: if the store does not take it, room is made by giving up old entries and it is tried once more. */
  async function persist(name: string, kept: Kept & { outside: 'drawn' | 'none' }, by: string): Promise<void> {
    const db = await opened();
    if (!db) return;
    try {
      try {
        await write(db, name, kept, by);
      } catch {
        // Full, most likely: the half of the entries that was used longest ago goes, and the entry is tried again.
        await trim(db, Math.ceil(limits.storeEntries / 2));
        await write(db, name, kept, by);
      }
      await trim(db);
    } catch (error) {
      warn('the store did not take an entry', error);
    }
  }

  /** Reads one entry from the store, and notes that it was used. Undefined: there is none, it was last used too long ago, or it is not one that could have been put. Gives the host it was made for with it. */
  async function read(db: IDBDatabase, name: string): Promise<{ kept: Kept; by: string } | undefined> {
    const key = keyOf(name);
    const transaction = db.transaction([INDEX, MESHES], 'readonly');
    const [row, buffer] = await Promise.all([
      asked(transaction.objectStore(INDEX).get(key)) as Promise<Row | undefined>,
      asked(transaction.objectStore(MESHES).get(key)) as Promise<unknown>,
    ]);
    if (!row) return undefined;
    let kept: Kept | undefined;
    if (row.api === OUTSIDE_API && typeof row.inside === 'boolean' && !aged(row, Date.now())) {
      if (row.outside === 'none') kept = { outside: 'none', inside: row.inside };
      else if (row.outside === 'drawn' && meshLike(row.vertices, row.triangles, buffer)) {
        kept = { outside: 'drawn', raw: { vertices: row.vertices, triangles: row.triangles, buffer }, inside: row.inside };
      }
    }
    // Used now, so the last to go; or nothing that could have been put, so gone at once.
    try {
      const after = db.transaction([INDEX, MESHES], 'readwrite');
      done(after).catch(() => {});
      if (kept) after.objectStore(INDEX).put({ ...row, used: Date.now() });
      else {
        after.objectStore(INDEX).delete(key);
        after.objectStore(MESHES).delete(key);
      }
    } catch {
      // The note is not taken: the entry goes a little sooner than it should, or is read as nothing once more.
    }
    return kept ? { kept, by: typeof row.by === 'string' ? row.by : '' } : undefined;
  }

  return {
    async get(name) {
      const held = memory.get(name);
      if (held) {
        // Taken, so the last to go.
        memory.delete(name);
        memory.set(name, held);
        return held;
      }
      const db = await opened();
      if (!db) return undefined;
      const found = await within(read(db, name), undefined);
      // Whoever put the same name meanwhile knows better than the store.
      if (found && !memory.has(name)) remember(name, found.kept, found.by);
      return memory.get(name) ?? found?.kept;
    },

    put(name, kept, by = '') {
      remember(name, kept, by);
      if (kept.outside === 'drawn' || kept.outside === 'none') void persist(name, kept, by).catch((error: unknown) => warn('the store failed', error));
    },

    forget(name) {
      forgetInMemory(name);
      void opened()
        .then(async (db) => {
          if (!db) return;
          const transaction = db.transaction([INDEX, MESHES], 'readwrite');
          const over = done(transaction);
          transaction.objectStore(INDEX).delete(keyOf(name));
          transaction.objectStore(MESHES).delete(keyOf(name));
          await over;
        })
        .catch((error: unknown) => warn('the store failed', error));
    },

    clear() {
      memory.clear();
      madeFor.clear();
      memoryBytes = 0;
      if (options.persist === false) return Promise.resolve();
      // Whoever asks for the store from now on gets it once it is empty.
      const emptied = opened().then(async (db) => {
        if (!db) return null;
        try {
          const transaction = db.transaction([INDEX, MESHES], 'readwrite');
          const over = done(transaction);
          transaction.objectStore(INDEX).clear();
          transaction.objectStore(MESHES).clear();
          await over;
        } catch (error) {
          warn('the store could not be emptied', error);
        }
        return db;
      });
      // A store that does not answer is given up as one that is not there, as at its opening.
      store = within(emptied, null);
      return store.then(() => undefined);
    },

    async held() {
      const inMemory = { entries: memory.size, bytes: memoryBytes };
      const db = await opened();
      if (!db) return { memory: inMemory, store: null };
      const rows = await within(asked(db.transaction(INDEX, 'readonly').objectStore(INDEX).getAll()) as Promise<Row[]>, [] as Row[]);
      return { memory: inMemory, store: { entries: rows.length, bytes: rows.reduce((sum, row) => sum + row.bytes, 0) } };
    },
  };
}
