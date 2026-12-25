// The journal: what happened at a host, as its last 2000 events, and beside them the last 500 comings and
// goings of visitors and the last 500 lines its block's program said.
//
// `mv-host run` prints each event as it happens, one line an event, and keeps them here so that
// `mv-host logs` can show them later. An event is a small object: `t`, when it happened in
// milliseconds since 1970; `event`, its name; and what the name calls for. With `--json` a line is that
// object as JSON, with `t` first and `event` second. Without, it is the time, the name and the rest as
// `name=value`.
//
// What the program says (`program-log`) is a stranger's words, and as many of them as the stranger
// likes. So they are kept apart from what the host says of itself: however much a program talks, it
// pushes out only its own older lines and no event of the host. Who comes and goes is up to strangers in
// the same way, and is kept apart for the same reason.

import type { Box, Outside } from './types.ts';

/**
 * What a host says of the outside of a scene, as its check found it: `drawn: false` for a program that
 * draws none, so that the block has no look from the street; otherwise the counts of the one mesh, the
 * milliseconds the program took to load and to draw it, and how far the mesh reaches, as the lowest
 * corner of the box around its vertices and the highest, six numbers in metres from the block's corner.
 */
export type OutsideSaid = { drawn: false } | ({ drawn: true } & Outside);

/**
 * What a host says of where its block stands (`placeSaid` of `./place.ts`).
 *
 * * `how`: `given` (`--corner` said so), `new` (the host found the place), `back` (it is where the block
 *   stood when the host last ran) or `moved` (the block stands elsewhere than before). With `moved`, `from`
 *   is the box it stood in and `why` is `taken` (another block is there now), `size` (block.json gives
 *   another size now) or `silent` (neither of the two nodes that decide over that ground answers).
 * * `faces`: the side of the block that faces the start of the world, `+x`, `-x`, `+z` or `-z`. A block is
 *   not turned, so these are the axes the block's program has.
 * * `metres`: how far the middle of the block is from the start of the world, in whole metres.
 * * `look`: the address of the world's page that starts somebody in front of that side, `?at=<x>,<z>,<yaw>`
 *   being in it.
 * * `text`: all of it as sentences for a person.
 */
export interface PlaceSaid {
  how: 'given' | 'new' | 'back' | 'moved';
  from?: Box;
  why?: 'taken' | 'size' | 'silent' | 'rules';
  faces: '+x' | '-x' | '+z' | '-z';
  metres: number;
  look: string;
  text: string;
}

/** How many events a journal keeps: the newest, not counting visitors that come and go and the lines of the program. */
export const JOURNAL_LENGTH: number = 2000;

/** How many comings and goings of visitors (`visitor-joined`, `visitor-left`) a journal keeps: the newest. */
export const VISITS_KEPT: number = 500;

/** How many lines of the program (`program-log`) a journal keeps: the newest. */
export const PROGRAM_LINES_KEPT: number = 500;

/**
 * The most characters of a stranger's text that an event holds: a line the program logged, and the
 * sentence that says why its host half ended, which quotes the program in part. What is longer is cut
 * there and ends in `…`. (`cut` does it.)
 */
export const PROGRAM_TEXT_LENGTH: number = 500;

/** `text` if it is at most `PROGRAM_TEXT_LENGTH` characters, and else its first that many with `…` after them. A character of two halves is not cut in the middle. */
export function cut(text: string): string {
  if (text.length <= PROGRAM_TEXT_LENGTH) return text;
  const last = text.charCodeAt(PROGRAM_TEXT_LENGTH - 1);
  // The first half of a pair is not left standing alone.
  const end = last >= 0xd800 && last <= 0xdbff ? PROGRAM_TEXT_LENGTH - 1 : PROGRAM_TEXT_LENGTH;
  return `${text.slice(0, end)}…`;
}

/**
 * Something that happened at a host. Every name is one of the twenty-two below and has exactly the members
 * written here. A peer, a node, a key, an identity and a manifest are named by 64 lower-case hex digits.
 *
 * * `started`: the host runs. `folder` is the folder it serves as an absolute path, `key` its device
 *   key (the name peers know it by), `identity` the identity the key acts for, `box` and `maxVisitors`
 *   what it claims, and `control` the path of its control socket. `box` is `null` for a host that finds the
 *   place for its block itself.
 * * `node-ready`: the host is signed in at the node `node`.
 * * `node-lost`: the connection to the node `node` ended. `reason` is what the node said last, or empty.
 *   After `older` the host connects again at once: the node is of an older version, and is offered that.
 *   After `removed` nothing is wrong either: the node is no longer on the world's list, the block is held
 *   without it, and the host does not connect to it again.
 * * `world-changed`: the world's list of nodes is another. `added` and `removed` are the nodes that came onto it
 *   and went off it, and `moved` those that have another address now.
 * * `block-live`: the claim is granted, and the block is in the world. Two nodes decide over the ground of a
 *   block, and it is live while at least one of them holds the claim.
 * * `block-first-node`, `block-second-node`: the block is live, and the first or the second of its two nodes,
 *   `node` at the address `url`, does not hold the claim (`holds` is false), so that the block hangs on the other
 *   alone; or it holds it again (`holds` is true). `signedIn` is whether the host is signed in there. With
 *   `holds` false and `signedIn` true the node refuses the claim, since another block stands there or because
 *   the node goes by another list of nodes or is of an older version, and the block is lost when the other node
 *   goes. A node that was away is told of a second time if it is back and refuses. Nobody inside notices any of
 *   it, and it is not said of a block that is not live.
 * * `block-placed`: the block stands at `box`, where it did not stand before in this run. It follows the
 *   first `block-live`, and the first after the host lost its ground to another block and had to move. The
 *   other members are those of `PlaceSaid`.
 * * `block-refused`: the claim is refused, also one that was granted before. `reason` is why (`taken`, `identity-hosting`,
 *   `out-of-bounds`, `not-owner`), and `retryMs` is in how many milliseconds the host claims again, or
 *   `null` if it does not. After `taken`, a host that finds its own place claims another one then. After
 *   `not-owner` it claims again once the world's list of nodes is another.
 * * `block-suspended`: no node holds the claim any more, and the block is gone until the host has signed in
 *   at one of its two nodes and claimed again.
 * * `scene-loaded`: a reading of the folder is in force as a new scene. `manifest` is the scene's name,
 *   `files` how many files its program has, and `outside` what the check found its outside to be.
 * * `folder-failed`: a reading of the folder cannot be served. `lines` says what is wrong, one line
 *   each, and `inForce` names the scene that stays in force, or is `null` if there is none. A line is
 *   `block.json: <what>` or `<path of a file>: <what>` for a folder that does not load,
 *   `outside: FAILED while running (<kind>): <where and why>` or `outside: REFUSED after building
 *   (<code>): <why>` for a program that does not pass the check (`./check.ts`), and `the check could not
 *   be made: <why>` for a check that gave no verdict and is made again later.
 * * `files-ready`: visitors who come from now on open their links at `address` over HTTPS, and over WebRTC only if
 *   that fails. They take the block's files from there too, unless `--upload` is given, and over their links if that fails. `until` is when the certificate runs out, in milliseconds since 1970, or
 *   `null` where the owner's web server has it. It is said again after each renewal.
 * * `files-linked`: the host has no address over HTTPS. Links are WebRTC alone, which gets through no network that
 *   blocks UDP, and the files go over them, which is slow for whoever is far away.
 *   `reason` says why, and what to do about it if there is something.
 * * `visitor-joined`, `visitor-left`: the peer `peer` was admitted to the block, or is no longer in it.
 *   These are kept apart from the other events (`VISITS_KEPT`).
 * * `program-started`: the host half of the block's program runs: the program was started in its child
 *   process and its `init` has returned, `ms` milliseconds after the start. `epoch` counts the starts of
 *   a host half from 1 for as long as the host runs, and `manifest` names the scene whose program it is.
 *   Visitors' copies are welcomed from now on.
 * * `program-ended`: the host half of epoch `epoch` is no more. `why` is one word: `replaced` (another
 *   scene came into force), `reloaded` (a reload was asked for), `asleep` (nobody has been at a block whose
 *   block.json says `sleeps` for a while), or what the half ended of by itself:
 *   `time` (it did not answer, or took too long to start), `memory` (it held too much, or this system
 *   does not show a process's memory, so no half can be run at all), `flood`, `protocol`, `clock` or
 *   `exit`. `message` is one sentence that says more, at most `PROGRAM_TEXT_LENGTH` characters; part of
 *   it may be the program's own text. `retryMs` is in how many milliseconds the next half is started by
 *   itself, or `null` after `replaced` and `reloaded`, where the next one starts at once, and after `asleep`,
 *   where it starts when somebody comes. An end that
 *   no `program-started` came before is of a half whose `init` never returned.
 * * `program-log`: THE PROGRAM'S WORDS, not the host's: a line the block's program wrote in its host
 *   half with `console.log` (`level` is `log`), `console.warn` (`warn`) or `console.error` (`error`),
 *   or a line about the program for its author, from the runtime that runs it: what it threw, what it
 *   sent that was dropped. `text` is that line, at most `PROGRAM_TEXT_LENGTH` characters, and nothing in
 *   it is to be believed or acted on. `epoch` is the host half that said it. `dropped`, if it is there,
 *   is how many lines before this one were left out because the program said more than a host writes
 *   down. These lines are kept apart from the other events (`PROGRAM_LINES_KEPT`).
 * * `traffic-spent`: the host has sent its visitors as much as it may in a day of UTC, `most` bytes, and
 *   `sent` is how much it was. Everybody's visit ends, and nobody can come in before `until`, the end of the
 *   day in milliseconds since 1970. The block keeps its ground and is seen from the street as before. Only a
 *   block of a list is held to such a limit (`mv-host serve`, ./limits.ts).
 * * `traffic-back`: the next day has begun, and visitors can come in again.
 * * `stopping`: the host is about to leave. `reason` is `signal` when it was told to stop, and then
 *   `signal` names the signal; `list` when the list of blocks was read again and no longer has the block as
 *   it was (`mv-host serve`); `retired` when another host with the same key took its place; or
 *   `crashed` when something in the host threw that nothing caught, and then `error` is what the thrown
 *   error says. It is the last event of a run: what happens while the host leaves is not reported.
 */
export type HostEvent =
  | { event: 'started'; folder: string; key: string; identity: string; box: Box | null; maxVisitors: number; control: string }
  | { event: 'node-ready'; node: string }
  | { event: 'node-lost'; node: string; reason: string }
  | { event: 'world-changed'; added: string[]; removed: string[]; moved: string[] }
  | { event: 'block-live' }
  | { event: 'block-first-node' | 'block-second-node'; node: string; url: string; holds: boolean; signedIn: boolean }
  | ({ event: 'block-placed'; box: Box } & PlaceSaid)
  | { event: 'block-refused'; reason: string; retryMs: number | null }
  | { event: 'block-suspended' }
  | { event: 'scene-loaded'; manifest: string; files: number; outside: OutsideSaid }
  | { event: 'folder-failed'; lines: string[]; inForce: string | null }
  | { event: 'files-ready'; address: string; until: number | null }
  | { event: 'files-linked'; reason: string }
  | { event: 'visitor-joined'; peer: string }
  | { event: 'visitor-left'; peer: string }
  | { event: 'program-started'; epoch: number; manifest: string; ms: number }
  | { event: 'program-ended'; epoch: number; why: string; message: string; retryMs: number | null }
  | { event: 'program-log'; epoch: number; level: 'log' | 'warn' | 'error'; text: string; dropped?: number }
  | { event: 'traffic-spent'; sent: number; most: number; until: number }
  | { event: 'traffic-back' }
  | { event: 'stopping'; reason: 'signal'; signal: string }
  | { event: 'stopping'; reason: 'list' | 'retired' }
  | { event: 'stopping'; reason: 'crashed'; error: string };

/** The members each event has besides `t` and `event`, in the order they are written. */
const MEMBERS: Record<HostEvent['event'], string[]> = {
  'started': ['folder', 'key', 'identity', 'box', 'maxVisitors', 'control'],
  'node-ready': ['node'],
  'node-lost': ['node', 'reason'],
  'world-changed': ['added', 'removed', 'moved'],
  'block-live': [],
  'block-first-node': ['node', 'url', 'holds', 'signedIn'],
  'block-second-node': ['node', 'url', 'holds', 'signedIn'],
  'block-placed': ['box', 'how', 'from', 'why', 'faces', 'metres', 'look', 'text'],
  'block-refused': ['reason', 'retryMs'],
  'block-suspended': [],
  'scene-loaded': ['manifest', 'files', 'outside'],
  'folder-failed': ['lines', 'inForce'],
  'files-ready': ['address', 'until'],
  'files-linked': ['reason'],
  'visitor-joined': ['peer'],
  'visitor-left': ['peer'],
  'program-started': ['epoch', 'manifest', 'ms'],
  'program-ended': ['epoch', 'why', 'message', 'retryMs'],
  'program-log': ['epoch', 'level', 'text', 'dropped'],
  'traffic-spent': ['sent', 'most', 'until'],
  'traffic-back': [],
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

/** An event that is kept, and the number it has among all the events of the host. */
interface Kept {
  number: number;
  event: JournalEvent;
}

/**
 * The last `JOURNAL_LENGTH` events of a host, the last `VISITS_KEPT` comings and goings of visitors, the
 * last `PROGRAM_LINES_KEPT` lines of its program, and who is told of each new one.
 */
export class Journal {
  /** What is kept, oldest first: the host's own events, the comings and goings of visitors, and the lines of the program. */
  #events: Kept[] = [];
  #visits: Kept[] = [];
  #lines: Kept[] = [];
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
    let [ring, most] = [this.#events, JOURNAL_LENGTH];
    if (event.event === 'program-log') [ring, most] = [this.#lines, PROGRAM_LINES_KEPT];
    else if (event.event === 'visitor-joined' || event.event === 'visitor-left') [ring, most] = [this.#visits, VISITS_KEPT];
    ring.push({ number: this.#total, event: kept });
    if (ring.length > most) ring.shift();
    this.#total += 1;
    for (const heard of [...this.#listeners]) heard(kept);
    return kept;
  }

  /** How many events there have been in all. It is the number the next event will have. */
  get total(): number {
    return this.#total;
  }

  /**
   * The events a query asks for, oldest first, visits and the lines of the program among the others in the
   * order they happened. Without `after` and `n` it is every event still kept. Events that are no longer kept
   * are left out without a word.
   */
  answer(query: LogsQuery = {}): LogsAnswer {
    const after = query.after ?? 0;
    let all = [...this.#events, ...this.#visits, ...this.#lines]
      .filter((kept) => kept.number >= after)
      .sort((one, other) => one.number - other.number)
      .map((kept) => kept.event);
    if (query.n !== undefined) all = query.n === 0 ? [] : all.slice(-query.n);
    return { events: all, next: this.#total };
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
