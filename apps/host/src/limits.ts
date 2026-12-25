// What a list of blocks (./list.ts) gives each of them: how much it may keep, and how much it may send in a day.
//
// STORAGE is the files of the block's program and what the program keeps in its `store`, together. A folder that would
// take more is not put in force, as one whose program fails, and what was in force stays. A change of the store that
// would take more is not kept, which the program's log says. Other files that lie in the folder are nobody's here: they
// are neither read nor served, and what they take of the disk is the system's to limit.
//
// TRAFFIC is every byte the host sends the block's visitors, over their links and as files over HTTPS, in one day of UTC.
// What the network adds to carry it, some percent, is not counted, nor the little that goes to the nodes. Once it is
// spent, everybody's visit ends and nobody can come in until the day is over. The block keeps its ground, and the street
// shows it as before, which costs this host nothing. The day's count is in a file beside the key file,
// `<key file>.traffic.json`:
//
//     { "day": "2026-12-24", "bytes": 1048576 }
//
// so that starting the host again gives nobody a new day. It is written when the traffic is spent, when the host stops,
// and otherwise every `KEEP_EVERY_MS`, which is how much a crash can forget.

import { readFileSync, renameSync, writeFileSync } from 'node:fs';

import { codeOf } from './errors.ts';
import type { FolderCheck } from './types.ts';

/** How often the day's count is written to its file while it grows, in milliseconds. */
const KEEP_EVERY_MS = 30_000;

/** The file that has what the host of the key file at `keyFile` has sent today. */
export const trafficFile = (keyFile: string): string => `${keyFile}.traffic.json`;

/** Bytes in MiB, for a person. */
export const mib = (bytes: number): string => `${(bytes / 1024 / 1024).toFixed(1)} MiB`;

/** What a block takes of the storage it is given. */
export class Storage {
  /** The most it may take, in bytes. */
  readonly most: number;
  /** The bytes of the files that passed the check last, and what gives those of the store. */
  #files = 0;
  #kept: () => number = () => 0;

  constructor(most: number) {
    this.most = most;
  }

  /** How many bytes are taken now. */
  get used(): number {
    return this.#files + this.#kept();
  }

  /** Counts the store too. `bytes` gives how much is in it. */
  counts(bytes: () => number): void {
    this.#kept = bytes;
  }

  /** How many bytes the store may have beside the files there are. */
  room(): number {
    return this.most - this.#files;
  }

  /** `check` for a folder whose files must also fit. */
  checks(check: FolderCheck): FolderCheck {
    return async (reading, files) => {
      let bytes = 0;
      for (const file of files.values()) bytes += file.length;
      const kept = this.#kept();
      if (bytes + kept > this.most) {
        const store = kept === 0 ? '' : ` and its store ${mib(kept)}`;
        return { errors: [`block.json: the program's files take ${mib(bytes)}${store}, and this host gives the block ${mib(this.most)} of storage`] };
      }
      const checked = await check(reading, files);
      if (checked.errors.length === 0) this.#files = bytes;
      return checked;
    };
  }
}

/** How a day's traffic stands. */
export interface TrafficSaid {
  /** The bytes that were sent today, and the most that may be. */
  sent: number;
  most: number;
  /** Whether they are spent, so that nobody can come in until `until`, the end of the day in Unix milliseconds. */
  spent: boolean;
  until: number;
}

/** The day of UTC a moment is in, as `2026-12-24`: a later one compares as greater. */
const dayOf = (now: number): string => new Date(now).toISOString().slice(0, 10);

/** What a block has sent today, of what it may. */
export class Traffic {
  readonly #file: string;
  readonly #most: number;
  readonly #warn: (line: string) => void;
  readonly #now: () => number;

  #day: string;
  #sent = 0;
  /** How much the host had sent since it started when it was looked at last. */
  #total = 0;
  /** What the file says, and when it was written. */
  #written = 0;
  #writtenAt = -Infinity;
  #failing = false;

  /**
   * Goes on from what the file at `file` says of today, if it is there. One that cannot be read counts as none, which `warn`
   * is told of. `now` is for tests.
   */
  constructor(file: string, most: number, warn: (line: string) => void, now: () => number = Date.now) {
    [this.#file, this.#most, this.#warn, this.#now] = [file, most, warn, now];
    this.#day = dayOf(now());
    try {
      const { day, bytes } = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
      if (typeof day !== 'string' || typeof bytes !== 'number' || !(bytes >= 0)) throw new Error('it says no day and no count');
      // A day that has not come yet was written by a clock that was wrong, and counts as today.
      if (day >= this.#day) this.#sent = this.#written = bytes;
    } catch (error) {
      if (codeOf(error) !== 'ENOENT') warn(`${file} cannot be read, so today's traffic is counted from now on`);
    }
  }

  /** Whether today's traffic is spent. */
  get spent(): boolean {
    return this.#sent >= this.#most;
  }

  /** Hears how many bytes the host has sent since it started. */
  heard(total: number): void {
    const now = this.#now();
    const day = dayOf(now);
    const before = this.spent;
    const begins = day > this.#day;
    if (begins) [this.#day, this.#sent] = [day, 0];
    this.#sent += Math.max(0, total - this.#total);
    this.#total = total;
    if (begins || this.spent !== before || now - this.#writtenAt >= KEEP_EVERY_MS) this.keep();
  }

  /** Writes the count to its file, if it is another than the file has. */
  keep(): void {
    if (this.#sent === this.#written) return;
    this.#writtenAt = this.#now();
    try {
      writeFileSync(`${this.#file}.new`, `${JSON.stringify({ day: this.#day, bytes: this.#sent })}\n`, { mode: 0o600 });
      renameSync(`${this.#file}.new`, this.#file);
      this.#written = this.#sent;
      this.#failing = false;
    } catch (error) {
      if (!this.#failing) this.#warn(`${this.#file} cannot be written (${codeOf(error)}): started again, the host will not know what was sent today`);
      this.#failing = true;
    }
  }

  status(): TrafficSaid {
    return { sent: this.#sent, most: this.#most, spent: this.spent, until: Date.parse(`${this.#day}T00:00:00Z`) + 24 * 60 * 60 * 1000 };
  }
}
