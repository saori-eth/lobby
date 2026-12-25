// What a host keeps for good of its block's program: the host half's `store`, in a SQLite file of its own
// (`node:sqlite`, which Node 26 has built in). The world reads it before each start of a half and writes
// each change the half makes (`BlockStore` in `packages/engine/systems/HostPrograms.ts`).
//
// The file has one table, `kept`, of each key and the JSON text the program wrote for it, and is marked as
// this program's by SQLite's application id, so that a path that leads to another program's database is
// refused instead of written into. Everything in it is also held in memory from the moment it is opened:
// a read answers from there, and is never behind a write. A write reaches the file in a transaction of
// everything written since the one before: at once (with the other writes of the same turn of the event
// loop) if the file was last written `FLUSH_EVERY_MS` ago or longer, else when that time is up, and when
// the store is closed. So a change that comes alone is in the file at once, where a crash cannot take it,
// and a program that writes on every tick costs the host one small transaction a second.
//
// Its usual place is `$XDG_DATA_HOME/metaverse/<name>.store`, or `~/.local/share/metaverse/<name>.store`,
// where `<name>` is the first 16 hex digits of the host's identity: an identity has one block, and so one
// store, whichever folder it serves. The file is made at mode 0600 in a folder made at 0700.

import { closeSync, mkdirSync, openSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { StatementSync } from 'node:sqlite';

import type { BlockStore } from '../../../packages/engine/systems/HostPrograms.ts';
import { Refusal, codeOf, messageOf } from './errors.ts';
import { userFolder } from './home.ts';

/** The least time between two writes of the file, in milliseconds: also how long a write waits at most before it is in it. */
export const FLUSH_EVERY_MS = 1000;

/** SQLite's application id of a store, which marks the file as one: "mvst" read as a number. */
const APPLICATION_ID = 0x6d767374;

/** A store that is open: the world's `BlockStore`, and what the host does with it besides. */
export interface HostStore extends BlockStore {
  /** The file, as it was given. */
  readonly path: string;
  /** The bytes of every key and value it holds, as UTF-8. */
  readonly bytes: number;
  /** Writes what is waiting to the file now. A flush that fails is said through `warn` and tried again a moment later. */
  flush(): void;
  /** Writes what is waiting and closes the file. A second call does nothing, and so does a write after it. */
  close(): void;
}

/**
 * Where the store of the host whose identity is `identity` (64 hex digits) is when `--store` does not say:
 * `metaverse/<its first 16 digits>.store` in `$XDG_DATA_HOME`, or in `~/.local/share` if that is not set or
 * is not an absolute path. It throws a `Refusal` for a user without a home.
 */
export function defaultStorePath(env: Record<string, string | undefined>, identity: string, home?: () => string | undefined): string {
  const base = userFolder(env, 'XDG_DATA_HOME', join('.local', 'share'), home);
  if (base === undefined) throw new Refusal('this user has no home folder to keep the store in. Name the store with --store, or set XDG_DATA_HOME');
  return join(base, 'metaverse', `${identity.slice(0, 16).toLowerCase()}.store`);
}

/**
 * Opens the store at `path`, and makes it, and the folders it is in, if nothing is there. It throws a
 * `Refusal` with status 2 if the file cannot be made or read, is not a database, or is the database of
 * something else: a host does not start with an empty store that would take the place of one it could
 * not read. `warn` is told of a write that could not reach the file. `room` gives the most bytes it may hold, asked at each
 * write: one that makes it longer than that is not kept, and throws.
 */
export function openStore(path: string, warn: (line: string) => void = () => {}, everyMs: number = FLUSH_EVERY_MS, room: () => number = () => Infinity): HostStore {
  const refused = (why: string): Refusal => new Refusal(`the store ${path} cannot be used: ${why}`);
  try {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    // An empty file is an empty database. Made here, it is made at the mode SQLite then gives its journals too.
    closeSync(openSync(path, 'a', 0o600));
  } catch (error) {
    throw refused(`it cannot be made (${codeOf(error)})`);
  }

  let db: DatabaseSync;
  try {
    // Another host of the same identity may have the file open for a moment, while the nodes retire one of them.
    db = new DatabaseSync(path, { timeout: 200 });
  } catch (error) {
    throw refused(messageOf(error));
  }
  const kept = new Map<string, string>();
  let set: StatementSync;
  let remove: StatementSync;
  try {
    const { application_id: id } = db.prepare('PRAGMA application_id').get() as { application_id: number };
    const { tables } = db.prepare("SELECT count(*) AS tables FROM sqlite_schema WHERE type = 'table'").get() as { tables: number };
    if (id === 0 && tables === 0) {
      db.exec(`PRAGMA application_id = ${APPLICATION_ID}`);
    } else if (id !== APPLICATION_ID) {
      throw new Error("it is a database, but not a block's store");
    }
    db.exec('PRAGMA journal_mode = WAL');
    // In WAL mode a commit is safe against the process ending at any moment, and only the last ones may be
    // lost if the machine loses its power, for writes that do not wait on the disk.
    db.exec('PRAGMA synchronous = NORMAL');
    db.exec('CREATE TABLE IF NOT EXISTS kept (key TEXT PRIMARY KEY NOT NULL, json TEXT NOT NULL)');
    for (const row of db.prepare('SELECT key, json FROM kept').all() as { key: string; json: string }[]) {
      kept.set(row.key, row.json);
    }
    set = db.prepare('INSERT INTO kept (key, json) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET json = excluded.json');
    remove = db.prepare('DELETE FROM kept WHERE key = ?');
  } catch (error) {
    db.close();
    throw refused(messageOf(error));
  }

  const lengthOf = (key: string, json: string | undefined): number => (json === undefined ? 0 : Buffer.byteLength(key) + Buffer.byteLength(json));
  let bytes = 0;
  for (const [key, json] of kept) bytes += lengthOf(key, json);

  // The last change of each key since the file was written, null for one taken away.
  const waiting = new Map<string, string | null>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let closed = false;
  let failing = false;
  /** When the file was last written, or tried. */
  let flushedAt = -Infinity;

  const later = (): void => {
    if (timer !== undefined) return;
    timer = setTimeout(flush, Math.max(0, flushedAt + everyMs - Date.now()));
    // The wait alone is no reason for the process to go on: closing the store writes what waits.
    timer.unref();
  };
  const flush = (): void => {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
    if (waiting.size === 0 || !db.isOpen) return;
    flushedAt = Date.now();
    try {
      db.exec('BEGIN IMMEDIATE');
      for (const [key, json] of waiting) {
        if (json === null) remove.run(key);
        else set.run(key, json);
      }
      db.exec('COMMIT');
      waiting.clear();
      failing = false;
    } catch (error) {
      try {
        if (db.isTransaction) db.exec('ROLLBACK');
      } catch {
        // SQLite has taken the transaction back itself.
      }
      // Said once until a flush succeeds again. What waits is tried again a moment later.
      if (!failing) warn(`the store ${path} cannot be written, and is tried again: ${messageOf(error)}`);
      failing = true;
      if (!closed) later();
    }
  };

  return {
    path,
    get bytes() {
      return bytes;
    },
    read: (): [string, string][] => [...kept],
    write(key: string, json: string | null): void {
      if (closed) return;
      const more = lengthOf(key, json ?? undefined) - lengthOf(key, kept.get(key));
      if (more > 0 && bytes + more > room()) throw new Error('the storage this host gives the block is full');
      bytes += more;
      if (json === null) kept.delete(key);
      else kept.set(key, json);
      waiting.set(key, json);
      later();
    },
    flush,
    close(): void {
      if (closed) return;
      closed = true;
      flush();
      db.close();
    },
  };
}
