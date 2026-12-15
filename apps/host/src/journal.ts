// The journal: what happened at a host, as its last 2000 events.
//
// `mv-host run` prints each event as it happens, one line an event, and keeps them here so that
// `mv-host logs` can show them later. An event is a small object: `t`, when it happened in
// milliseconds since 1970; `event`, its name; and what the name calls for. With `--json` a line is that
// object as JSON, with `t` first and `event` second. Without, it is the time, the name and the rest as
// `name=value`.

import type { Box } from './types.ts';

/**
 * What a host says of the outside of a scene, as its check found it: `drawn: false` for a program that
 * draws none, so that the block has no look from the street; otherwise the counts of the one mesh, the
 * milliseconds the program took to load and to draw it, and how far the mesh reaches, as the lowest
 * corner of the box around its vertices and the highest, six numbers in metres from the block's corner.
 */
export type OutsideSaid = { drawn: false } | { drawn: true; vertices: number; triangles: number; ms: number; reach: number[] };

/** How many events a journal keeps: the newest. */
export const JOURNAL_LENGTH: number = 2000;

/**
 * Something that happened at a host. Every name is one of the eleven below and has exactly the members
 * written here. A peer, a node, a key, an identity and a manifest are named by 64 lower-case hex digits.
 *
 * * `started`: the host runs. `folder` is the folder it serves as an absolute path, `key` its device
 *   key (the name peers know it by), `identity` the identity the key acts for, `box` and `maxVisitors`
 *   what it claims, and `control` the path of its control socket.
 * * `node-ready`: the host is signed in at the node `node`.
 * * `node-lost`: the connection to the node `node` ended. `reason` is what the node said last, or empty.
 * * `block-live`: the node granted the claim, and the block is in the world.
 * * `block-refused`: the node refused the claim. `reason` is why (`taken`, `identity-hosting`,
 *   `out-of-bounds`, `not-owner`), and `retryMs` is in how many milliseconds the host claims again, or
 *   `null` if it does not.
 * * `block-suspended`: the node that held the claim is gone, and the block with it until the host has
 *   signed in and claimed again.
 * * `scene-loaded`: a reading of the folder is in force as a new scene. `manifest` is the scene's name,
 *   `files` how many files its program has, and `outside` what the check found its outside to be.
 * * `folder-failed`: a reading of the folder cannot be served. `lines` says what is wrong, one line
 *   each, and `inForce` names the scene that stays in force, or is `null` if there is none. A line is
 *   `block.json: <what>` or `<path of a file>: <what>` for a folder that does not load,
 *   `outside: FAILED while running (<kind>): <where and why>` or `outside: REFUSED after building
 *   (<code>): <why>` for a program that does not pass the check (`./check.ts`), and `the check could not
 *   be made: <why>` for a check that gave no verdict and is made again later.
 * * `visitor-joined`, `visitor-left`: the peer `peer` was admitted to the block, or is no longer in it.
 * * `stopping`: the host is about to leave. `reason` is `signal` when it was told to stop, and then
 *   `signal` names the signal; `retired` when another host with the same key took its place; or
 *   `crashed` when something in the host threw that nothing caught, and then `error` is what the thrown
 *   error says. It is the last event of a run: what happens while the host leaves is not reported.
 */
export type HostEvent =
  | { event: 'started'; folder: string; key: string; identity: string; box: Box; maxVisitors: number; control: string }
  | { event: 'node-ready'; node: string }
  | { event: 'node-lost'; node: string; reason: string }
  | { event: 'block-live' }
  | { event: 'block-refused'; reason: string; retryMs: number | null }
  | { event: 'block-suspended' }
  | { event: 'scene-loaded'; manifest: string; files: number; outside: OutsideSaid }
  | { event: 'folder-failed'; lines: string[]; inForce: string | null }
  | { event: 'visitor-joined'; peer: string }
  | { event: 'visitor-left'; peer: string }
  | { event: 'stopping'; reason: 'signal'; signal: string }
  | { event: 'stopping'; reason: 'retired' }
  | { event: 'stopping'; reason: 'crashed'; error: string };

/** The members each event has besides `t` and `event`, in the order they are written. */
const MEMBERS: Record<HostEvent['event'], string[]> = {
  'started': ['folder', 'key', 'identity', 'box', 'maxVisitors', 'control'],
  'node-ready': ['node'],
  'node-lost': ['node', 'reason'],
  'block-live': [],
  'block-refused': ['reason', 'retryMs'],
  'block-suspended': [],
  'scene-loaded': ['manifest', 'files', 'outside'],
  'folder-failed': ['lines', 'inForce'],
  'visitor-joined': ['peer'],
  'visitor-left': ['peer'],
  'stopping': ['reason', 'signal', 'error'],
};

/** An event as the journal keeps it: with `t`, when it happened, in milliseconds since 1970. */
export type JournalEvent = { t: number } & HostEvent;

/** Which events `mv-host logs` asks for: those from number `after` on, and of them the last `n`. */
export interface LogsQuery {
  after?: number;
  n?: number;
}

/**
 * What `logs` answers: the events asked for, oldest first, and `next`, the number the next event will
 * have. Events are numbered from 0 in the order they happened, for as long as the host runs, so asking
 * again with `after: next` gives exactly what happened in between.
 */
export interface LogsAnswer {
  events: JournalEvent[];
  next: number;
}

/** The last `JOURNAL_LENGTH` events of a host, and who is told of each new one. */
export class Journal {
  /** The events kept, oldest first. */
  #events: JournalEvent[] = [];
  /** How many events there have been in all, with those no longer kept. */
  #total = 0;
  /** Who is told of each event, in the order they began to listen. */
  #listeners: ((event: JournalEvent) => void)[] = [];

  /**
   * Adds an event that happened at `t`, or now, and tells everyone who listens. It gives back the event
   * as it is kept: a new object with `t` first, `event` second and then the members the event's name
   * calls for, in the order `HostEvent` writes them, however the object given was put together. A
   * member the name does not call for is not kept.
   */
  add(event: HostEvent, t: number = Date.now()): JournalEvent {
    const given: Record<string, unknown> = { ...event };
    const members: Record<string, unknown> = { t, event: event.event };
    for (const member of MEMBERS[event.event]) {
      if (given[member] !== undefined) members[member] = given[member];
    }
    const kept = members as JournalEvent;
    this.#events.push(kept);
    if (this.#events.length > JOURNAL_LENGTH) this.#events.shift();
    this.#total += 1;
    for (const heard of [...this.#listeners]) heard(kept);
    return kept;
  }

  /** How many events there have been in all. It is the number the next event will have. */
  get total(): number {
    return this.#total;
  }

  /**
   * The events a query asks for, oldest first. Without `after` and `n` it is every event still kept.
   * Events that are no longer kept are left out without a word.
   */
  answer(query: LogsQuery = {}): LogsAnswer {
    const first = this.#total - this.#events.length;
    let events = this.#events.slice(Math.max(0, (query.after ?? 0) - first));
    if (query.n !== undefined) events = query.n === 0 ? [] : events.slice(-query.n);
    return { events, next: this.#total };
  }

  /** Calls `heard` with every event from now on. What it returns takes `heard` off again. */
  listen(heard: (event: JournalEvent) => void): () => void {
    this.#listeners.push(heard);
    return () => {
      this.#listeners = this.#listeners.filter((each) => each !== heard);
    };
  }
}

/** An event as one line of JSON, without a line break: `{"t":…,"event":…,…}`. */
export function eventJson(event: JournalEvent): string {
  return JSON.stringify(event);
}

/**
 * One member's value as it is written in a line of text: bare if it is a plain word, as JSON otherwise.
 * JSON writes the control characters below U+0020 as escapes and leaves those from U+007F to U+009F as
 * they are, which some terminals act on as they do on the others; so those are written as escapes here
 * too. What is written is still JSON and reads back as the same value.
 */
function written(value: unknown): string {
  if (typeof value === 'string' && /^[A-Za-z0-9_.,:@/+-]+$/.test(value)) return value;
  if (typeof value === 'number' || value === null) return String(value);
  return JSON.stringify(value).replace(
    /[\u007f-\u009f]/g,
    (character) => `\\u${character.charCodeAt(0).toString(16).padStart(4, '0')}`,
  );
}

/**
 * An event as one line of text for a person: the time in UTC, the name, and every other member as
 * `name=value`, in the order of `HostEvent`. A value that is not one plain word is written as JSON, so
 * a line never holds a line break.
 */
export function eventLine(event: JournalEvent): string {
  const { t, event: name, ...rest } = event;
  const members = Object.entries(rest).map(([member, value]) => ` ${member}=${written(value)}`);
  return `${new Date(t).toISOString()} ${name}${members.join('')}`;
}
