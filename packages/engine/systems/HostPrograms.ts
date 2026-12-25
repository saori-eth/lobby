// HostPrograms: the host's side of a block's program. A block is one program. It runs at every visitor,
// behind the visitor's wall, and once at the block's host, as its host half. This system runs that half
// for the block a host world hosts, and is what the half and the visitors' copies talk through.
//
// It starts nothing of a stranger's itself and needs no Node: what starts a host half comes in with the
// world's options (`hostPrograms.start`), as the transport and the folder do. A host in Node hands over
// what makes a `HostProgram` of ../sandbox/hostside, which runs the program in a caged child process
// behind a gate. A world that is handed nothing runs no host half, and its visitors' copies stay
// unwelcomed. It reaches the network as `world.network` (exactly `HostProgramsNet`) and the hosting as
// `world.hosting` (exactly `HostProgramsHosting`), and it is paced by the world's ticks alone.
//
// THE RUN OF A HOST HALF. When the hosting puts a program in force (`sceneLoaded`), its host half is
// started with the same files every visitor is served, the block's size and 32 fresh bytes of chance.
// A program that has no inside (the check found no `init`) has no host half. The half is stopped and
// started again when another version comes into force, when a reload was asked for though nothing
// changed (`sceneReloaded`), and after it ended by itself or was ended (`ended` of the half: it broke
// the wire, flooded, hung, took too much memory, or its process went). It is stopped for good when the
// world ends.
//
// Each start is a new EPOCH: a counter from 1, raised by one with every start, for as long as the world
// lives. The shared state begins empty in every epoch, every visitor's welcome ends with the epoch, and
// what a visitor sent for an older epoch is dropped unread. What lasts is the program's store: each half
// starts with what the world's `hostPrograms.store` keeps, and every change it makes is written there.
//
// A half's requests to the web, which passed the gate, are made by the world's `hostPrograms.fetcher`, and
// each is answered once: with what came, or with an error when the world was handed nothing to make
// them with. A request is given HALF_FETCH_MS and is let go when its half ends; an answer that comes after
// that is not heard. Which sites were asked is counted for the host to see (`fetched` of the status).
//
// A half that ended by itself is not started again at once but after a wait that grows (`RESTART_MS`),
// so a program that fails as it starts costs a process every few minutes and not a tight loop. That is
// also what happens on a machine where no half can be started at all (the half says so with `memory`
// where the system shows no process's memory): the block is served all the same, with no host half. A
// new version or a reload starts the half at once and forgets the failures before it.
//
// SLEEP. A program whose block file says that it `sleeps` has no half while nobody is at the block: one that has
// had no visit for `SLEEP_AFTER_MS` since it built is stopped, and the first visit after that starts the next. The
// visitor's page has the program to fetch and to start itself in the meantime, and if it is faster, its copy waits
// for its welcome as after any other start. For the program it is a start like any other: a new epoch, with nothing
// left but its store. A new version and a reload start the half also while nobody is there, so that whoever builds
// sees it fail, and it then sleeps again after the same time. A half that ended by itself is not asleep: it is
// started again after its wait.
//
// VISITS AND NUMBERS. A program never sees a key. Each visit, from the node's `visitorJoined` to its
// `visitorLeft`, is given a number when it is welcomed for the first time: 1 for the first, the next for
// the next, never one twice for as long as the world lives, and never above `MAX_NUMBER`. A visit that is
// never welcomed takes none, so coming and going alone uses up nothing, and a program cannot read from a
// gap that somebody was there it was not told of. Walking away and coming back is a new visit and a new
// number. A link that drops and opens again within one visit keeps the number, and so does a new run of
// the half. Once every number is given away no new visit is welcomed: the program's author is told (a
// line of the log), `numbersLeft` of the status is 0, and only a host that is started anew begins at 1
// again. The table from number to key lives here and, through the roster, in each visitor's page; it is
// never handed to the half.
//
// WELCOMES. A visitor's copy asks to be let in with a `join` (a session number of its choosing and the
// name of the manifest it was built from). The latest `join` of each visit is kept. A visit is welcomed
// when all of this holds: the half's `init` has returned; the `join`'s manifest is the one in force;
// the visitor's link is joined; the visit is not welcomed yet; the peer's allowance of welcomes is not
// spent (`WELCOMES_AT_ONCE`, `WELCOME_EVERY_MS`; it is the peer's, over all its visits); and, for the
// first welcome of a visit, neither is the one allowance for those of everybody (`FIRST_WELCOMES_AT_ONCE`,
// `FIRST_WELCOMES_A_SECOND`). While that one is spent, who has visited longest goes first. A visit that waits for one of these is looked at
// again every tick, and when the link opens, and when the half has built. So after a restart of the
// half every visitor whose `join` still fits is welcomed again without asking, with the same session
// and the next epoch. A `join` that repeats the session a visit is welcomed with changes nothing. A
// `join` with another session is another copy: the welcome ends and, as far as the allowance lets it, a
// new one begins. A `part` with the visit's session ends its welcome and forgets its `join`.
//
// A welcome ends, without the visit ending, when the half's run ends, when the visitor's link closes,
// on a `part`, and on a `join` with a new session. The program sees that visitor leave (see THE TICK).
//
// WHAT A VISITOR IS SENT, IN ORDER (the frames of ../extras/program/ProgramFrames):
//
//   1. `welcome`: the session of its `join`, the epoch, its number (`you`), the whole state.
//   2. `roster`, right after: `here` is everyone who is welcomed at this moment, itself included, each
//      with their key; `gone` is every number this visitor may have been told of before, in this
//      visit, that is not welcomed now. A visitor's page that keeps a roster over a welcome is so
//      brought up to date, and one that empties its roster at each welcome loses nothing. A roster
//      does not outlive the visit it was sent in. (More than `ROSTER_ENTRIES_A_FRAME` go as several
//      frames.)
//   3. `things`, right after that: whose each shared thing is and where it was left, all of them, with what
//      stands for what the half's program declared. A program that declares nothing has an empty one.
//   4. `past`: the history from its first entry on (../extras/host/HostProgramPast), also if there is none yet, so that a copy
//      which had entries before knows that they are over. In as many frames as that takes, at a
//      pace of its own. What is added later goes the same way, each visitor from where they are in it.
//   5. From then on, as they happen: `state` (a patch, with the epoch and `rev`, which counts the
//      patches of the epoch from 1, whether or not anybody was there to be sent them); `send` with
//      `to: 'visitor'` (an event of the half, for everyone or for this visitor alone); `roster` (who was
//      welcomed: `here`; whose welcome ended: `gone`). A change of the roster goes at once if none went
//      to this visitor in the last `ROSTER_EVERY_MS`; else it waits for that, and everything that
//      changed meanwhile goes as one. A `gone` may name a number this visitor was never told of.
//      `things` too: in a tick of the world at most one frame with every thing of which something changed,
//      and before it one with whatever this visitor claimed and did not get. If one does not go, all of
//      them go after `RESEND_MS`.
//   6. When the half's run ends: one `roster` with the epoch that ends, whose `gone` names every number
//      the visitor may hold, the visitor's own among them, and whose `here` is empty. A visitor that finds
//      its own number gone is not welcomed any more: its copy is told `offline`, and it is welcomed
//      again, as in 1, when the next run has built, with the next epoch.
//   7. A visitor that fell behind (a `state` or a `roster` frame did not fit what may wait for it) is
//      sent no patch, no roster, no things and nothing of the history more, only events, and after
//      `RESEND_MS` a `welcome` again, with the session and the epoch it has, the roster as in 2 and the
//      things as in 3: the whole state replaces what it had. Its history goes on from where it was.
//
// A visitor that is not welcomed is sent nothing at all. That is how it learns that there is no host
// half: its `join` stays unanswered.
//
// WHAT A VISITOR SENDS. Only a `send` with `to: 'host'`, from a welcomed visitor, with the current
// epoch, reaches the half: as `event(name, from, json)`, where `from` is the number of the visit the
// frame came in on. The frame has no place for a sender, so there is nothing to believe or doubt. Its
// `claim` about a thing goes to the judge, and `seen` says how far it is in the history.
//
// WHOSE A THING IS. The program's things are moved by one copy at a time, and the `Judge` of
// ../extras/host/HostProgramJudge says which: here, and not in the half, so that it goes on while a program is slow and
// is the same for every program. The half's claims and the visitors' go to it as they come, but for a take of
// somebody whose pose does not show them inside yet, which waits `TAKE_WAITS_MS` for it. What it decides
// is told to the half at once and to every visitor with the next tick of the world. Whoever leaves the box, is not
// welcomed any more, or whose copy shows no sign of running for `SILENT_MS` (`SILENT_AT_REST_MS` if it had nothing new to say) loses what they had.
//
// WHERE THINGS ARE while they move is in no frame. It goes with the poses (../extras/program/ProgramSection): what the
// half answers a tick with is this host's section, for every welcomed visitor and nobody else, as long as
// something of the half's moves. And what a welcomed visitor's section says goes to the half with its next
// tick. Nothing here reads either.
//
// WHAT THE HALF SAYS. Its sends go out as `send` frames: to 0 means every welcomed visitor, to a number
// that visitor if it is welcomed, and else nobody. Its patches of the shared state are laid over the
// state kept here (`SharedState` of ../extras/host/HostProgramRules), so that a later welcome carries the whole, and
// are sent to every welcomed visitor. Both may come before the half has built, when nobody is welcomed:
// the state is kept from the first patch on. What it adds to the history is kept in `Past`, and sent to each
// visitor from there.
//
// THE TICK. Once the half has built it is ticked for every tick of the world, but not more often than
// every `HALF_TICK_MS`: a world ticked that fast gives the twenty ticks a second a program is promised,
// and one ticked more slowly gives fewer. A tick tells the program who is inside: every welcomed
// visitor whose latest pose has its feet in the block's box (`standsInside`, with a little hysteresis),
// at most `MAX_PLAYERS`, each by their number and with their pose as it arrived, not smoothed, in the
// block's frame and held to the box (`writePlayer`). The program's runtime makes its 'enter' and
// 'leave' of the difference between two ticks. A visitor whose welcome ended while a tick showed them
// is left out of the next tick even if they are welcomed again by then, so that the program sees them
// leave and then enter. The ticks are also what shows that the program still answers.
//
// WHAT A HOSTILE VISITOR CAN COST. The protocol already holds each peer to sixty program messages and
// 64 KiB a second and closes the link of one that sends more (shared/proto), and hands over a message
// only from a peer that is a visitor of this block now. What is left is bounded here:
//
//   - a frame from a peer that has no visit here is dropped, whatever the protocol let through;
//   - bytes that are no frame, and frames a visitor may not send, are dropped after one look;
//   - a visit holds a fixed amount: one `join`, at most `MAX_WAITING_EVENTS` events that wait
//     (`MAX_WAITING_EVENT_BYTES`), at most `MAX_WAITING_CLAIMS` claims, its latest pose and sections, at
//     most `MAX_REMEMBERED_GONE` numbers, and the changes of the roster of at most `ROSTER_EVERY_MS`;
//   - claims are judged at `CLAIMS_A_SECOND`, each that changes something is told to the half once, and
//     however many come, another visitor is sent one frame of things in a tick;
//   - welcomes of one peer are paced over all its visits, so joining and parting, or leaving and coming
//     back, in a loop gives one welcome and one entering in `WELCOME_EVERY_MS`;
//   - first welcomes of all peers together are paced, so however many strangers come and go, the numbers
//     last for weeks (`FIRST_WELCOMES_A_SECOND`);
//   - however many come and go, another visitor is sent one change of the roster in `ROSTER_EVERY_MS`;
//   - the half is handed events at `HALF_EVENTS_A_SECOND` and `HALF_EVENT_BYTES_A_SECOND` at the
//     most, whoever sends and however many do, and the visitors take turns, one event each.
//
// What is not bounded here: how often a peer begins a visit (the node admits visits, and one that is not
// welcomed costs nothing that lasts), and how much a program does with an event it is handed.

import { System } from './System';
import type { WorldOptions } from '../World';
import { CLAIM, MAX_COUNTER, MAX_NUMBER, MAX_PAYLOAD_BYTES, MAX_THINGS, MAX_THING_STATE_BYTES, THINGS_HEAD, THING_HEAD, decode, encode } from '../extras/program/ProgramFrames';
import type { ClaimFrame, RosterEntry, ThingEntry } from '../extras/program/ProgramFrames';
import {
  Allowance,
  CLAIMS_A_SECOND,
  CLAIMS_AT_ONCE,
  FIRST_WELCOMES_A_SECOND,
  FIRST_WELCOMES_AT_ONCE,
  HALF_EVENTS_A_SECOND,
  HALF_EVENTS_AT_ONCE,
  HALF_EVENT_BYTES_A_SECOND,
  HALF_EVENT_BYTES_AT_ONCE,
  HALF_FETCH_MS,
  HALF_TICK_MS,
  MAX_PLAYERS,
  MAX_REMEMBERED_GONE,
  MAX_REMEMBERED_PACES,
  MAX_WAITING_CLAIMS,
  MAX_WAITING_EVENTS,
  MAX_WAITING_EVENT_BYTES,
  PLAYER,
  POSE,
  RESEND_MS,
  RESTART_MS,
  ROSTER_EVERY_MS,
  SLEEP_AFTER_MS,
  STEADY_MS,
  SharedState,
  TAKE_WAITS_MS,
  WELCOMES_AT_ONCE,
  WELCOME_EVERY_MS,
  hexOf,
  keyBytes,
  rosterPieces,
  standsInside,
  writePlayer,
} from '../extras/host/HostProgramRules';
import type { BoxOfGround, Patch } from '../extras/host/HostProgramRules';
import { Judge } from '../extras/host/HostProgramJudge';
import { PAST_ALL_BYTES_A_SECOND, Past, Reader } from '../extras/host/HostProgramPast';
import { MAX_VISITOR_BODY_BYTES, Sender, Words, readSection, writeSection } from '../extras/program/ProgramSection';
import type { Near } from '../extras/program/ProgramSection';

/**
 * A program as a host half is started with it: its files by path, the path of the one that exports
 * `init`, the block's box along x, y, z in metres, 32 bytes of chance that are new for every start, and
 * what the host keeps of its store, each key with its value's JSON.
 */
export interface HalfProgram {
  main: string;
  files: [path: string, bytes: Uint8Array][];
  size: [x: number, y: number, z: number];
  seed: Uint8Array;
  saved: [key: string, json: string][];
}

/**
 * What a host half says. None of it is called after `ended`, nor after `stop()`. All text in it is a
 * stranger's: the JSON is not read as anything but text, and a log line is shown as text alone.
 */
export interface HalfEvents {
  /** The program's `init` has returned. Once. */
  built(): void;
  /** Events for the visitors' copies, in the order they were sent. `to` is the number of one visitor, or 0 for every visitor. `json` is the data as JSON text, empty for none. */
  sends(list: { name: string; json: string; to: number }[]): void;
  /** A change of the shared state. */
  share(patch: Patch): void;
  /** Changes of the program's store, in the order it made them: each key with the JSON of its new value, or null for a key taken away. */
  store(list: [key: string, json: string | null][]): void;
  /** What the program declared that is shared, once, before `built`: what stands for all of it, and how many bytes the state of each thing takes, in the order declared. Never said of a program that declares none. */
  declares(said: { shape: number; things: number[] }): void;
  /** What the half did with its things, in the order it did it. */
  claims(list: Pick<ClaimFrame, 'what' | 'index' | 'turn' | 'spot'>[]): void;
  /** The history was emptied, if `clear` says so, and then these entries were added, each the JSON of one. */
  past(said: { clear: boolean; list: string[] }): void;
  /** A request to the web, as the gate let it through: answered once with `Half.fetched`. */
  asks(id: number, request: FetchRequest): void;
  /** What the half says of its things from now on, as it answered the tick with this number: null once nothing moves any more. */
  own(tick: number, body: Uint8Array | null): void;
  /** A line for the program's author: 0 a log, 1 a warning, 2 an error. */
  log(level: number, text: string): void;
  /** The half is no more, and `why` is one word for it: `protocol`, `flood`, `clock`, `time`, `memory` or `exit`. */
  ended(why: string, message: string): void;
}

/** A host half that runs: `HostProgram` of ../sandbox/hostside is one. */
export interface Half {
  /** One tick: its number, which rises from 1, the seconds since the half built, the seconds since the tick before, everyone inside as `PLAYER` records, and what the visitors' copies said since the tick before. */
  tick(n: number, time: number, delta: number, players: Float32Array, near: Pick<Near, 'from' | 'got'>[]): void;
  /** Whose the things are of which something changed, its own claims among them. `time` is as in the `near` of a tick. Only a half that declares something is told. */
  things?(shape: number, list: ThingEntry[]): void;
  /** An event of a visitor's copy: its name, the number of the visitor it came from, and its data as JSON text. */
  event(name: string, from: number, json: string): void;
  /** The answer to the half's request `id` (`HalfEvents.asks`). */
  fetched(id: number, answer: FetchAnswer): void;
  /** Ends the half now. Nothing is called afterwards. */
  stop(): void;
}

/**
 * What a host keeps for good of its block's program: the host half's `store` (STORE in ../program.d.ts), each
 * key with the JSON text the program wrote for it. `mv-host` keeps it in a file of its own (apps/host). Nothing in it
 * reaches a visitor.
 */
export interface BlockStore {
  /** Everything kept, as it stands: read before each start of a half, so it answers at once. */
  read(): [key: string, json: string][];
  /** One change, for good: `json` sets the key, null takes it away. The half's changes come in the order it made them. */
  write(key: string, json: string | null): void;
}

/**
 * A request of a host half to the web (FETCH in ../program.d.ts), as the gate let it through: `url` parses,
 * is `https:`, names no user or password and is at most MAX_URL_CHARS (../sandbox/wire.ts) long; `method`
 * is one of FETCH_METHODS; each header's name is a lower-case token (HEADER_NAME) that is not forbidden
 * (FORBIDDEN_HEADERS, FORBIDDEN_HEADER_STARTS), and its value whole text without a line break or NUL, all
 * names and values at most MAX_FETCH_HEADER_BYTES together; `body` is at most MAX_FETCH_BODY_BYTES, and null for GET and HEAD. A
 * header's value, the URL and a body may hold `{{NAME}}`, which the host may put a secret of its own in.
 * All of it is a stranger's: whoever makes the request still holds it to the address rule.
 */
export interface FetchRequest {
  url: string;
  method: string;
  headers: [name: string, value: string][];
  body: Uint8Array | null;
}

/**
 * The answer to a request: the status (100 to 599), the URL it came from at last, the headers with their
 * names in lower case, and the body, at most MAX_FETCHED_BYTES; or a sentence that says why there is none.
 */
export type FetchAnswer =
  | { status: number; url: string; headers: [name: string, value: string][]; body: Uint8Array }
  | { error: string };

/**
 * Makes a request for a host half. It never rejects: what fails is an answer with `error`. `signal` is
 * aborted when the half the request is for has ended, or HALF_FETCH_MS after it was asked; the answer is then
 * not read.
 */
export type Fetcher = (request: FetchRequest, signal: AbortSignal) => Promise<FetchAnswer>;

/** What a world that runs host halves is told. */
export interface HostProgramsOptions {
  /** What makes a half's requests. A world that is handed none answers each with an error. */
  fetcher?: Fetcher;

  /** Where the half's `store` is kept. A world that is handed none starts every half with an empty store and keeps nothing it writes. */
  store?: BlockStore;

  /**
   * Starts a host half of `program`, which says what it does through `on`. A world that is handed none
   * runs no host half. It may throw if the half cannot be started, which is taken as a half that ended.
   */
  start?: (program: HalfProgram, on: HalfEvents) => Half;

  /** How long after a half ended it is started again, in milliseconds, as `RESTART_MS` is read. `RESTART_MS` if left out. */
  restartMs?: number[];

  /** How long nobody has to be at the block before the half of a program that `sleeps` is stopped, in milliseconds. `SLEEP_AFTER_MS` if left out. */
  sleepAfterMs?: number;

  /** The last number a visit may be given. `MAX_NUMBER` if left out, and never more. A test gives fewer. */
  lastNumber?: number;
}

/**
 * How the host half stands:
 *
 *   * `off`: the world was handed nothing to start one with.
 *   * `none`: there is nothing to run: no program is in force, or the one in force has no inside.
 *   * `starting`: a half was started and its `init` has not returned.
 *   * `running`: the half's `init` has returned, and visitors are welcomed.
 *   * `waiting`: the half ended, and the next is started in `retryMs`.
 *   * `asleep`: the half was stopped since nobody is at the block, and the next is started when somebody comes.
 */
export type HalfState = 'off' | 'none' | 'starting' | 'running' | 'waiting' | 'asleep';

/** How the host's side of the program stands, for whoever shows it to a person. */
export interface HostProgramsStatus {
  state: HalfState;

  /** The epoch of the half that runs, or that ran last. 0 before the first start. */
  epoch: number;

  /** The name in hex of the manifest whose host half runs or is to run. Left out while there is no program. */
  manifest?: string;

  /**
   * Why a half last ended, and which epoch it was. `why` is the half's own word (`HalfEvents.ended`), or
   * `replaced` (another version came into force), `reloaded` (a reload was asked for), `asleep` (nobody was at
   * the block) or `stopped` (the world ended). `message` is the half's sentence, a stranger's text in part. Left out until one ended.
   */
  lastEnd?: { epoch: number; why: string; message: string };

  /** While `waiting`: in how many milliseconds the next half is started. */
  retryMs?: number;

  /** How many visits there are now, how many of them are welcomed, and how many of those the last tick told the program of. */
  visitors: number;
  welcomed: number;
  inside: number;

  /** How many numbers are left to give to visits. At 0 no new visit is welcomed until the host is started anew. */
  numbersLeft: number;

  /**
   * The sites the program asked of the web since the world started, by host name, the most asked first:
   * how many requests, and how many of them failed (an error, no status). At most 16; the rest are summed
   * under the site `others`.
   */
  fetched: { site: string; requests: number; failed: number }[];

  counters: {
    /** The payloads visitors of this block handed over. */
    framesIn: number;
    /** Of those, the ones that were dropped: no frame, a frame a visitor may not send, an event for an older epoch or from a copy that is not welcomed, or more than may wait. */
    framesRefused: number;
    /** The events that were handed to a host half. */
    events: number;
    /** The frames the network took for a visitor. */
    framesOut: number;
    /** The frames the network did not take, because the link was gone or as much waited for that visitor as may. */
    framesUnsent: number;
    /** How many times a visit was welcomed. */
    welcomes: number;
  };
}

/** What `HostPrograms` emits. */
export interface HostProgramsEvents {
  /** A host half was started for the program `manifest` names, and this is its epoch. Its `init` has not returned yet. */
  started: [epoch: number, manifest: string];

  /** The `init` of the half of this epoch has returned, `ms` milliseconds of the world's clock after it was started. Visitors are welcomed from now on. */
  built: [epoch: number, manifest: string, ms: number];

  /**
   * The half of this epoch is no more. `why` and `message` are as `HostProgramsStatus.lastEnd` has them.
   * `retryMs` is in how many milliseconds the next is started by itself, or undefined if this end was
   * asked for (`replaced`, `reloaded`), after which the next is started at once, and for `asleep`, after which it is
   * started when somebody comes.
   */
  ended: [epoch: number, why: string, message: string, retryMs: number | undefined];

  /**
   * A line for the program's author, from the half of this epoch: 0 a log, 1 a warning, 2 an error. It is
   * what the program logged, what its runtime and its gate say of it, or what this system dropped of it.
   * The text is a stranger's, of no fixed length: whoever shows it cuts it and shows it as text alone.
   */
  log: [epoch: number, level: number, text: string];
}

/** What the network emits that this system goes by: for each name, what its listeners are given. */
export interface HostProgramsNetEvents {
  /** The peer with this key in hex has become a visitor of the own block. */
  visitorJoined: [peer: string];
  /** The peer with this key in hex is no longer a visitor of the own block. */
  visitorLeft: [peer: string];
  /** A link to `peer` is open and the peer has proved whom it acts for. */
  peerJoined: [peer: string, identity: string];
  /** `peer` is gone: its link closed. */
  peerLeft: [peer: string];
  /** The latest pose of `peer`, as the 29 numbers a pose crosses as, in the world's frame. */
  peerPose: [peer: string, pose: Float32Array, time: number, interval: number];
  /** What `peer` said of its things with the pose that was just told of: a stranger's bytes, from any peer that is joined. */
  peerSection: [peer: string, bytes: Uint8Array];
  /** `peer` handed over a payload of the block's program. It comes only from a visitor of the own block, in the order sent. */
  peerProgram: [peer: string, bytes: Uint8Array];
}

/** What this system needs of the network system. */
export interface HostProgramsNet {
  /** The own key in hex, once the network has one. */
  readonly key: string | undefined;

  /** Sends these bytes with every pose to these peers and nobody else, until the next call: null for nothing. Says whether they were taken. */
  setSection(bytes: Uint8Array | null, to: string[]): boolean;

  /**
   * Hands over a payload for the program at `peer`, and says what became of it: `queued` if it goes out
   * now or as soon as the protocol's pace allows; `not-linked` if the peer may not be sent one now; `too-long`
   * if it is more than the protocol carries; `full` if as much waits for that peer as may. Only what is
   * `queued` is kept. What the network reports meanwhile is emitted before this returns.
   */
  sendProgram(peer: string, bytes: Uint8Array): 'queued' | 'not-linked' | 'too-long' | 'full';

  /** Calls `heard` whenever the network emits `name`. Returns what takes the listener off again. */
  on<K extends keyof HostProgramsNetEvents>(name: K, heard: (...args: HostProgramsNetEvents[K]) => void): () => void;
}

/** The program in force as this system needs it: what `HostBlock.program()` gives. */
export interface ProgramToRun {
  manifest: string;
  box: BoxOfGround;
  size: [x: number, y: number, z: number];
  main: string;
  files: [path: string, bytes: Uint8Array][];
  inside: boolean | undefined;
  /** Whether its half may be stopped while nobody is at the block. It may change while the program is in force. */
  readonly sleeps?: boolean;
}

/** What the hosting system emits that this system goes by: for each name, what its listeners are given. */
export interface HostProgramsHostingEvents {
  /** Another program is in force: `manifest` is its name in hex. What else comes with it is not read here. */
  sceneLoaded: [manifest: string, reading: unknown, outside: unknown];
  /** A reload was asked for, and the program in force is the same as before. */
  sceneReloaded: [manifest: string];
}

/** What this system needs of the hosting system. */
export interface HostProgramsHosting {
  /** The program in force, or undefined while there is none. */
  program(): ProgramToRun | undefined;

  /** Calls `heard` whenever the hosting emits `name`. Returns what takes the listener off again. */
  on<K extends keyof HostProgramsHostingEvents>(name: K, heard: (...args: HostProgramsHostingEvents[K]) => void): () => void;
}

/** An event of a visitor that waits to be handed to the half. `bytes` is how long its frame was. */
interface Waiting {
  name: string;
  json: string;
  bytes: number;
}

/** One visit: a peer from the node's `visitorJoined` to its `visitorLeft`. */
interface Visit {
  /** The visitor's key in hex, as the network names it, and as the 32 bytes a roster carries. */
  peer: string;
  key: Uint8Array | undefined;

  /** The number the visit goes by, or 0 as long as it was never welcomed. */
  number: number;

  /** The latest `join` of the visit: its session, and the name in hex of the manifest the copy was built from. */
  asked: { session: number; program: string } | undefined;

  /** Whether the visit is welcomed in the epoch that runs, and the session it was welcomed with (0 if it is not). */
  welcomed: boolean;
  session: number;

  /** The numbers the visitor's page may still hold that it has not been told are gone, but for those in `owed`. Empty while it is welcomed and up to date. */
  knew: number[];

  /** What changed of the roster since this welcomed visitor was last sent a change: each number with who it is, or null for one that is gone. And before which moment it is sent none. */
  owed: Map<number, RosterEntry | null>;
  rosterFrom: number;

  /** Whether a frame of the state or the roster did not go to this welcomed visitor, so that it is owed the whole of both. */
  behind: boolean;

  /** Before this moment the visit is sent no welcome, in milliseconds on the world's clock. */
  notBefore: number;

  /** What paces the welcomes of this peer, over all its visits. */
  welcomes: Allowance;

  /** The things the visitor is to be told of with the next tick: every one, or those that they claimed and did not get. And before which moment they are sent none. */
  owedThings: boolean;
  refused: Set<number>;
  thingsFrom: number;

  /** How far the visitor is in the history. Made anew with every welcome that is not only a whole sent again. */
  reader: Reader;

  /** The claims that wait to be judged, oldest first, each with when it came, and what paces them. */
  claims: { claim: ClaimFrame; at: number }[];
  claimsAllowed: Allowance;

  /** What came of the visitor's sections. A welcome that ends and begins again within one run does not change it, so that the half never hears their time go back. */
  sender: Sender;

  /** The latest pose, as it arrived, or undefined if none did on the link that is open. */
  pose: Float32Array | undefined;

  /** Whether the latest pose counts as inside the box. */
  inside: boolean;

  /** Whether the last tick told the program of this visitor, and whether the next must leave them out. */
  shown: boolean;
  owesLeave: boolean;

  /** The events that wait for the half, oldest first, how many bytes they are together, and whether the visit has a turn coming. */
  inbox: Waiting[];
  inboxBytes: number;
  inTurns: boolean;
}

/** Of how many ticks at the most it is remembered when the half was told of them: more than it can leave unanswered before it is ended. */
const MAX_TICKS_TOLD = 64;
/** The most sites `fetched` of the status names, and the most this world counts apart: after that a new site is counted as `others`. */
const MAX_SITES = 16;
const MAX_SITES_KEPT = 1024;

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** The host's side of the block's program: see the top of this file. */
export class HostPrograms extends System<HostProgramsEvents> {
  /** What starts a half, and the waits before a half that ended is started again. */
  #start: HostProgramsOptions['start'];
  #store: BlockStore | undefined;
  #fetcher: Fetcher | undefined;
  /** The requests of the half that runs that wait for their answer: each is let go when the half ends. */
  #asking = new Set<AbortController>();
  /** How many requests went to each site, and how many failed, since the world started. */
  #sites = new Map<string, { requests: number; failed: number }>();
  #restartMs: readonly number[] = RESTART_MS;
  #sleepAfterMs = SLEEP_AFTER_MS;

  /** What takes this system's listeners off the other systems. */
  #offs: (() => void)[] = [];

  /** `destroy` was called. */
  #destroyed = false;

  /** The program whose half runs or is to run. Undefined while there is nothing to run. */
  #program: ProgramToRun | undefined;

  /** The half that runs, and whether its `init` has returned. */
  #half: Half | undefined;
  #built = false;

  /** How many halves were started: what a half's words are told from those of the one before by. */
  #run = 0;

  /** The epoch of the half that runs, or that ran last. */
  #epoch = 0;

  /** When the half was started and when it built, in milliseconds on the world's clock. */
  #startedAt = 0;
  #builtAt = 0;

  /** The shared state of this epoch, and how many patches of it there were. */
  #state = new SharedState();
  #rev = 0;

  /** What stands for what the program declared that is shared (0: nothing), whose its things are, and which of them changed since everybody was last told. */
  #shape = 0;
  #judge = new Judge([], 0);
  #changed = new Set<number>();

  /** When the half was told that each word about a thing was. */
  #words = new Words();

  /** What has happened for good, in this epoch. */
  #past = new Past();
  /** What of it may still go to all the visitors together. */
  #pastAll = new Allowance(PAST_ALL_BYTES_A_SECOND, PAST_ALL_BYTES_A_SECOND);

  /** When the half was told of the ticks it has not answered yet, by their numbers. */
  readonly #told = new Map<number, number>();

  /** What goes with this host's poses to every welcomed visitor, if anything does; whether the network still has to hear of it or of who is welcomed; and whether it has a section now. */
  #section: Uint8Array | null = null;
  #sectionNew = false;
  #sectionSent = false;

  /** The last reason a patch was refused, so that it is said once and not with every patch. */
  #trouble = '';

  /** The number of the last tick the half was sent, when it was sent, and the time that has passed since and is not yet a tick. */
  #tickNumber = 0;
  #tickAt = 0;
  #lookedAt = 0;
  #sinceTick = 0;

  /** How many ends in a row there were, when the next half is due, and why the last one ended. */
  #fails = 0;
  #restartDue: number | undefined;

  /** Whether the half was stopped since nobody was at the block, and since when nobody is, in milliseconds on the world's clock. */
  #asleep = false;
  #emptySince = 0;
  #lastEnd: { epoch: number; why: string; message: string } | undefined;

  /** The visits by the visitor's key in hex, the welcomed ones by their numbers, and the peers whose link is joined. */
  readonly #visits = new Map<string, Visit>();
  readonly #welcomed = new Map<number, Visit>();
  readonly #linked = new Set<string>();

  /** The number the next visit is given, the last one there is, and whether the author was told that none is left. */
  #nextNumber = 1;
  #lastNumber = MAX_NUMBER;
  #saidNoNumber = false;

  /** What paces the first welcomes of all visits, and whether it was found spent since the last tick, so that who waits longest is next. */
  #firstWelcomes = new Allowance(FIRST_WELCOMES_A_SECOND, FIRST_WELCOMES_AT_ONCE);
  #crowded = false;

  /** What paced the welcomes of peers whose visit is over, by their keys, oldest first. */
  readonly #paces = new Map<string, Allowance>();

  /** The visits that have events waiting, in the order of their turns. */
  #turns: Visit[] = [];

  /** What paces the events handed to the half. */
  #eventsAllowed = new Allowance(HALF_EVENTS_A_SECOND, HALF_EVENTS_AT_ONCE);
  #bytesAllowed = new Allowance(HALF_EVENT_BYTES_A_SECOND, HALF_EVENT_BYTES_AT_ONCE);

  /** How many people the last tick told the program of. */
  #insideCount = 0;

  readonly #counters = { framesIn: 0, framesRefused: 0, events: 0, framesOut: 0, framesUnsent: 0, welcomes: 0 };

  /** The network system, as far as this system needs it. */
  get #net(): HostProgramsNet {
    return this.world.network;
  }

  /** The hosting system, as far as this system needs it. */
  get #hosting(): HostProgramsHosting {
    return this.world.hosting;
  }

  /** The world's clock in whole milliseconds. */
  get #now(): number {
    return Math.round(this.world.time * 1000);
  }

  /** Takes the `hostPrograms` options. A world that gave none runs no host half. */
  override init(options: WorldOptions): void {
    this.#start = options.hostPrograms?.start;
    this.#store = options.hostPrograms?.store;
    this.#fetcher = options.hostPrograms?.fetcher;
    const restartMs = options.hostPrograms?.restartMs;
    if (restartMs !== undefined && restartMs.length > 0) this.#restartMs = restartMs;
    this.#sleepAfterMs = options.hostPrograms?.sleepAfterMs ?? SLEEP_AFTER_MS;
    this.#lastNumber = Math.min(MAX_NUMBER, options.hostPrograms?.lastNumber ?? MAX_NUMBER);
  }

  /** Begins to listen to the network and the hosting. A world that runs no host half listens to nothing. */
  override start(): void {
    if (!this.#start) return;
    const net = this.#net;
    const hosting = this.#hosting;
    this.#lookedAt = this.#now;
    this.#offs = [
      hosting.on('sceneLoaded', () => this.#begin('replaced', 'another version of the program is in force')),
      hosting.on('sceneReloaded', () => this.#begin('reloaded', 'a reload was asked for')),
      net.on('visitorJoined', (peer) => this.#visitorJoined(peer)),
      net.on('visitorLeft', (peer) => this.#visitorLeft(peer)),
      net.on('peerJoined', (peer) => this.#peerJoined(peer)),
      net.on('peerLeft', (peer) => this.#peerLeft(peer)),
      net.on('peerPose', (peer, pose) => this.#peerPose(peer, pose)),
      net.on('peerSection', (peer, bytes) => this.#peerSection(peer, bytes)),
      net.on('peerProgram', (peer, bytes) => this.#peerProgram(peer, bytes)),
    ];
  }

  /** The tick's step: starts a half that is due, ticks the one that runs, welcomes who waits and hands on the events that wait. */
  override update(_delta: number): void {
    if (this.#destroyed || !this.#start) return;
    const now = this.#now;
    const passed = Math.max(0, now - this.#lookedAt);
    this.#lookedAt = now;
    if (this.#restartDue !== undefined && now >= this.#restartDue) {
      this.#restartDue = undefined;
      if (this.#program) this.#startHalf();
    }
    // A program that may no longer sleep is woken, though its scene is the same.
    if (this.#asleep && this.#program?.sleeps !== true) this.#wake();
    if (!this.#half || !this.#built) return;
    if (this.#program?.sleeps === true && this.#visits.size === 0 && now - Math.max(this.#emptySince, this.#builtAt) >= this.#sleepAfterMs) {
      return this.#sleep();
    }
    this.#tellThings(now);
    this.#sinceTick += passed;
    if (this.#sinceTick >= HALF_TICK_MS) {
      // One tick, however long the world's own was: what is left over counts towards the next, up to one tick's worth.
      this.#sinceTick = Math.min(this.#sinceTick - HALF_TICK_MS, HALF_TICK_MS);
      this.#tick(now);
    }
    this.#crowded = false;
    for (const visit of [...this.#visits.values()]) {
      if (visit.welcomed && visit.behind) {
        if (now >= visit.notBefore) this.#welcome(visit, visit.session);
      } else if (!visit.welcomed) {
        this.#admit(visit);
      }
      this.#tellRoster(visit, now);
      this.#tellPast(visit, now);
    }
    this.#drain();
    this.#tellSection();
  }

  /** How the host's side of the program stands at this moment. */
  status(): HostProgramsStatus {
    let state: HalfState = 'none';
    if (!this.#start) state = 'off';
    else if (this.#half) state = this.#built ? 'running' : 'starting';
    else if (this.#restartDue !== undefined) state = 'waiting';
    else if (this.#asleep) state = 'asleep';
    return {
      state,
      epoch: this.#epoch,
      ...(this.#program === undefined ? {} : { manifest: this.#program.manifest }),
      ...(this.#lastEnd === undefined ? {} : { lastEnd: { ...this.#lastEnd } }),
      ...(state === 'waiting' ? { retryMs: Math.max(0, this.#restartDue! - this.#now) } : {}),
      visitors: this.#visits.size,
      welcomed: this.#welcomed.size,
      inside: this.#insideCount,
      numbersLeft: Math.max(0, this.#lastNumber - this.#nextNumber + 1),
      fetched: this.#fetchedSites(),
      counters: { ...this.#counters },
    };
  }

  /** The number the visit of the peer with this key in hex goes by, or undefined if that peer has no visit now, or its visit was never welcomed. For whoever shows a person who is who: a program is never told a key. */
  numberOf(peer: string): number | undefined {
    const number = this.#visits.get(peer)?.number;
    return number === undefined || number === 0 ? undefined : number;
  }

  /** Ends the half that runs, if one does, and listens no more. Nothing is emitted from then on. */
  override destroy(): void {
    if (this.#destroyed) return;
    this.#destroyed = true;
    for (const off of this.#offs) off();
    this.#offs = [];
    this.#restartDue = undefined;
    const half = this.#half;
    this.#half = undefined;
    this.#built = false;
    this.#letGo();
    if (half) {
      this.#lastEnd = { epoch: this.#epoch, why: 'stopped', message: 'the world ended' };
      half.stop();
    }
  }

  // ---- the run of a half ----

  /**
   * Takes the program in force as the one to run: the half that runs is stopped, with `why` and `message`
   * as the reason, and a half of the program in force is started at once, if it has one.
   */
  #begin(why: string, message: string): void {
    if (this.#destroyed) return;
    this.#asleep = false;
    this.#stopHalf(why, message);
    this.#program = this.#hosting.program();
    this.#fails = 0;
    this.#restartDue = undefined;
    // A program without an inside is run nowhere but for its outside.
    if (!this.#program || this.#program.inside === false) {
      this.#program = undefined;
      return;
    }
    this.#startHalf();
  }

  /** Stops the half that runs, if one does, for a reason of the host's own. */
  #stopHalf(why: string, message: string): void {
    const half = this.#half;
    if (!half) return;
    const epoch = this.#epoch;
    // Nothing this half may still say is heard, also if no other is started.
    this.#run += 1;
    this.#endRun();
    half.stop();
    this.#lastEnd = { epoch, why, message };
    this.emit('ended', epoch, why, message, undefined);
  }

  /** Nobody has been at the block for long enough: stops the half until somebody comes. */
  #sleep(): void {
    this.#asleep = true;
    this.#stopHalf('asleep', 'nobody is at the block, and the program starts again when somebody comes');
  }

  /** Starts the half of a program that is asleep. */
  #wake(): void {
    this.#asleep = false;
    this.#startHalf();
  }

  /** Starts a half of `#program`, as the next epoch. */
  #startHalf(): void {
    const program = this.#program;
    const start = this.#start;
    if (!program || !start || this.#destroyed || this.#epoch >= MAX_COUNTER) return;
    this.#epoch += 1;
    const epoch = this.#epoch;
    const run = (this.#run += 1);
    this.#startedAt = this.#now;
    this.#built = false;
    this.#state = new SharedState();
    this.#rev = 0;
    this.#shape = 0;
    this.#judge = new Judge([], this.#startedAt);
    this.#words = new Words();
    this.#past = new Past(Math.floor(Math.random() * 2 ** 31));
    this.#trouble = '';
    /** Whether this half said that it ended. */
    let over = false;
    /** Whether a word of this half is still to be heard: it is the one that runs, it has not ended, and the world has not either. */
    const mine = (): boolean => this.#run === run && !over && !this.#destroyed;
    this.emit('started', epoch, program.manifest);
    // A listener may have ended the world, or brought another program into force, meanwhile.
    if (!mine()) return;
    const on: HalfEvents = {
      built: () => void (mine() && this.#halfBuilt()),
      sends: (list) => void (mine() && this.#halfSends(list)),
      share: (patch) => void (mine() && this.#halfShare(patch)),
      store: (list) => void (mine() && this.#halfStore(list)),
      declares: (said) => void (mine() && this.#halfDeclares(said)),
      claims: (list) => void (mine() && this.#halfClaims(list)),
      past: (said) => void (mine() && this.#halfPast(said)),
      asks: (id, request) => void (mine() && this.#halfFetch(id, request, () => (mine() ? this.#half : undefined))),
      own: (tick, body) => void (mine() && this.#halfOwn(tick, body)),
      log: (level, text) => void (mine() && this.emit('log', epoch, level, text)),
      ended: (why, message) => {
        if (!mine()) return;
        over = true;
        this.#halfEnded(why, message);
      },
    };
    let half: Half;
    try {
      const saved = this.#store?.read() ?? [];
      half = start({ main: program.main, files: program.files, size: program.size, seed: crypto.getRandomValues(new Uint8Array(32)), saved }, on);
    } catch (error) {
      if (mine()) {
        over = true;
        this.#halfEnded('exit', `the host half could not be started: ${messageOf(error)}`);
      }
      return;
    }
    // A half that said it ended before it was handed over is not kept.
    if (!mine()) return half.stop();
    this.#half = half;
  }

  /**
   * A request of the half to the web: made by the world's fetcher, and answered to the half it came from,
   * as long as that half runs. `half` gives that half, or undefined once it is no more.
   */
  #halfFetch(id: number, request: FetchRequest, half: () => Half | undefined): void {
    let site = 'others';
    try { site = new URL(request.url).hostname; } catch { /* the gate let only a URL that parses through */ }
    if (!this.#sites.has(site) && this.#sites.size >= MAX_SITES_KEPT) site = 'others';
    const counted = this.#sites.get(site) ?? { requests: 0, failed: 0 };
    this.#sites.set(site, counted);
    counted.requests += 1;
    const fetcher = this.#fetcher;
    if (!fetcher) {
      counted.failed += 1;
      half()?.fetched(id, { error: 'fetch requires mv-host. This host makes no requests to the web.' });
      return;
    }
    const asking = new AbortController();
    this.#asking.add(asking);
    const timer = setTimeout(() => asking.abort(new Error(`no answer within ${HALF_FETCH_MS / 1000} seconds`)), HALF_FETCH_MS);
    const answered = (answer: FetchAnswer): void => {
      clearTimeout(timer);
      this.#asking.delete(asking);
      if ('error' in answer) counted.failed += 1;
      if (this.#destroyed) return;
      if (asking.signal.aborted && !('error' in answer)) answer = { error: `no answer within ${HALF_FETCH_MS / 1000} seconds` };
      half()?.fetched(id, answer);
    };
    let made: Promise<FetchAnswer>;
    try {
      made = fetcher(request, asking.signal);
    } catch (error) {
      made = Promise.resolve({ error: messageOf(error) });
    }
    made.then(answered, (error: unknown) => answered({ error: messageOf(error) }));
  }

  /** Lets go of every request that waits: their half is no more. */
  #letGo(): void {
    for (const asking of this.#asking) asking.abort(new Error('the half that asked has ended'));
    this.#asking.clear();
  }

  /** The sites asked of the web, the most asked first: at most MAX_SITES, the rest summed under `others`. */
  #fetchedSites(): HostProgramsStatus['fetched'] {
    const all = [...this.#sites].map(([site, { requests, failed }]) => ({ site, requests, failed })).sort((a, b) => b.requests - a.requests);
    if (all.length <= MAX_SITES) return all;
    const others = { site: 'others', requests: 0, failed: 0 };
    for (const one of all.slice(MAX_SITES - 1)) {
      others.requests += one.requests;
      others.failed += one.failed;
    }
    return [...all.slice(0, MAX_SITES - 1), others];
  }

  /** Changes of the half's store: kept for good, for the next half. One that cannot be kept is said in the log, and the half goes on. */
  #halfStore(list: [key: string, json: string | null][]): void {
    const store = this.#store;
    if (!store) return;
    // One that is not kept keeps no other from it: the next may take away what is in its way.
    for (const [key, json] of list) {
      try {
        store.write(key, json);
      } catch (error) {
        this.emit('log', this.#epoch, 2, `the host could not keep a change of the program's store ('${key}'): ${messageOf(error)}`);
      }
    }
  }

  /** The half's `init` has returned: it is ticked from now on, and everyone whose `join` fits is welcomed. */
  #halfBuilt(): void {
    if (this.#built) return;
    this.#built = true;
    const now = this.#now;
    this.#builtAt = now;
    this.#tickNumber = 0;
    this.#tickAt = now;
    this.#sinceTick = 0;
    this.emit('built', this.#epoch, this.#program?.manifest ?? '', Math.max(0, now - this.#startedAt));
    this.#crowded = false;
    for (const visit of [...this.#visits.values()]) this.#admit(visit);
  }

  /** The half ended by itself or was ended: everyone's welcome is over, and the next half is due after a wait. */
  #halfEnded(why: string, message: string): void {
    const now = this.#now;
    const epoch = this.#epoch;
    if (this.#built && now - this.#builtAt >= STEADY_MS) this.#fails = 0;
    this.#endRun();
    const wait = this.#restartMs[Math.min(this.#fails, this.#restartMs.length - 1)]!;
    this.#fails += 1;
    this.#restartDue = now + wait;
    this.#lastEnd = { epoch, why, message };
    this.emit('ended', epoch, why, message, wait);
  }

  /**
   * The run of the half is over, whoever ended it: every welcomed visitor is told that everyone is gone,
   * itself too, with the epoch that ends, and is not welcomed any more. Every queue is emptied: nothing
   * that waited for one run reaches another. Each visit keeps its number and its `join`.
   */
  #endRun(): void {
    this.#letGo();
    const epoch = this.#epoch;
    const all = [...this.#welcomed.keys()];
    for (const visit of [...this.#welcomed.values()]) {
      if (!visit.welcomed) continue;
      visit.welcomed = false;
      this.#welcomed.delete(visit.number);
      this.#forgetOwed(visit);
      // Also who left before and this visitor was not told of yet.
      const gone = remembered(visit.knew, all);
      let told = true;
      for (const piece of rosterPieces<RosterEntry>(gone, [])) {
        if (this.#send(visit, encode({ kind: 'roster', epoch, gone: piece.gone, here: [] })) !== 'queued') told = false;
      }
      // A page that was not told still holds them all.
      visit.knew = told ? [] : gone;
    }
    this.#welcomed.clear();
    for (const visit of this.#visits.values()) {
      visit.welcomed = false;
      visit.session = 0;
      visit.behind = false;
      visit.notBefore = 0;
      visit.shown = false;
      visit.owesLeave = false;
      visit.inbox = [];
      visit.inboxBytes = 0;
      visit.inTurns = false;
      visit.refused.clear();
      visit.claims = [];
      visit.sender = new Sender();
    }
    this.#changed.clear();
    this.#told.clear();
    this.#section = null;
    this.#sectionNew = true;
    this.#tellSection();
    this.#turns = [];
    this.#insideCount = 0;
    this.#half = undefined;
    this.#built = false;
  }

  /** The half sent events: each goes to every welcomed visitor, or to the one it names. */
  #halfSends(list: { name: string; json: string; to: number }[]): void {
    for (const one of list) {
      let frame: Uint8Array;
      try {
        frame = encode({ kind: 'send', to: 'visitor', epoch: this.#epoch, name: one.name, data: one.json });
      } catch {
        // The gate holds a send to what a frame takes, so this is not expected.
        this.#counters.framesUnsent += 1;
        continue;
      }
      if (one.to === 0) {
        for (const visit of [...this.#welcomed.values()]) if (visit.welcomed) this.#send(visit, frame);
        continue;
      }
      const visit = this.#welcomed.get(one.to);
      if (visit) this.#send(visit, frame);
    }
  }

  /** The half changed the shared state: the patch is laid over the state in force and sent to every welcomed visitor that is up to date. */
  #halfShare(patch: Patch): void {
    const folded = this.#state.fold(patch);
    if ('refused' in folded) {
      if (folded.refused !== this.#trouble) {
        this.#trouble = folded.refused;
        this.emit('log', this.#epoch, 1, `${folded.refused}. The visitors keep the state they have.`);
      }
      return;
    }
    this.#trouble = '';
    for (const text of folded.patches) {
      // The count of a patch is told and decides nothing: once it has reached the most a frame can say, it stays there.
      this.#rev = Math.min(this.#rev + 1, MAX_COUNTER);
      const frame = encode({ kind: 'state', epoch: this.#epoch, rev: this.#rev, patch: text });
      for (const visit of [...this.#welcomed.values()]) {
        // One that is behind is sent the whole state in a moment, and a patch would be laid over the wrong one.
        if (!visit.welcomed || visit.behind) continue;
        if (this.#send(visit, frame) !== 'queued') this.#fellBehind(visit, []);
      }
    }
  }

  // ---- what is shared ----

  /** What the half's program declared, before it has built: its things are the half's, as declared. */
  #halfDeclares({ shape, things }: { shape: number; things: number[] }): void {
    const held = Number.isInteger(shape) && shape >= 1 && shape <= MAX_COUNTER && things.length <= MAX_THINGS && things.every((state) => Number.isInteger(state) && state >= 0 && state <= MAX_THING_STATE_BYTES);
    // The gate has held it to the same, so this is not expected.
    if (this.#built || !held) return;
    this.#shape = shape;
    this.#judge = new Judge(things, this.#now);
  }

  /** The half claims something of its things: whatever it takes it has. */
  #halfClaims(list: Pick<ClaimFrame, 'what' | 'index' | 'turn' | 'spot'>[]): void {
    // The tick that made it is this one or the one before, and what was on its way of the half's things then is older than the claim.
    for (const claim of list) if (this.#judge.claim(0, { ...claim, time: this.#tickAt }, true, this.#now) === 'changed') this.#change([claim.index]);
  }

  /** The half emptied the history, added to it, or both. */
  #halfPast({ clear, list }: { clear: boolean; list: string[] }): void {
    if (clear) this.#past.clear();
    const lost = list.filter((json) => !this.#past.add(json, this.#now)).length;
    // The runtime and the gate hold the history to the same size, so this is not expected either.
    if (lost > 0) this.emit('log', this.#epoch, 2, `${lost} of what was added to the history did not fit it, and no visitor is told of it`);
  }

  /** What the half answered a tick with goes with this host's poses from now on. */
  #halfOwn(tick: number, body: Uint8Array | null): void {
    const time = this.#told.get(tick) ?? this.#tickAt;
    for (const n of this.#told.keys()) if (n <= tick) this.#told.delete(n);
    this.#section = body === null ? null : writeSection(this.#net.key ?? '', { epoch: this.#epoch, time, body }) ?? null;
    this.#sectionNew = true;
    this.#tellSection();
  }

  /** Hands the network the section if it or who is to have it has changed: every welcomed visitor, and nobody else. */
  #tellSection(): void {
    if (!this.#sectionNew) return;
    this.#sectionNew = false;
    const to = this.#section ? [...this.#welcomed.values()].map((visit) => visit.peer) : [];
    const any = to.length > 0;
    // A host whose half moves nothing never says anything here.
    if (any || this.#sectionSent) this.#net.setSection(any ? this.#section : null, to);
    this.#sectionSent = any;
  }

  /**
   * Once a tick: whoever was silent too long loses what they had, the claims that waited are judged, and
   * every welcomed visitor is told of what changed since the last tick.
   */
  #tellThings(now: number): void {
    this.#change(this.#judge.silent(now));
    for (const visit of this.#welcomed.values()) this.#hearClaims(visit, now);
    const changed = [...this.#changed];
    this.#changed.clear();
    for (const visit of [...this.#welcomed.values()]) {
      if (!visit.welcomed) continue;
      if (visit.behind || (visit.owedThings && now < visit.thingsFrom)) continue;
      // Who is owed all of them is told all of them, and what changed is among them.
      this.#things(visit, visit.owedThings ? undefined : changed, now);
    }
  }

  /** Sends a visitor what they claimed and did not get, and then what there is to say of these things, or of all. If it does not go, they are owed all. */
  #things(visit: Visit, indices: number[] | undefined, now: number): void {
    // As many frames as the list takes: all of a program's things with all their state are more than one holds.
    const tell = (list: number[], refused: boolean): boolean => {
      const said = list.map((index) => this.#judge.entry(index, refused));
      for (let first = 0; first < said.length || first === 0;) {
        let bytes = THINGS_HEAD, end = first;
        while (end < said.length && bytes + THING_HEAD + said[end]!.spot.length <= MAX_PAYLOAD_BYTES) bytes += THING_HEAD + said[end++]!.spot.length;
        visit.owedThings = this.#send(visit, encode({ kind: 'things', epoch: this.#epoch, shape: this.#shape, list: said.slice(first, end) })) !== 'queued';
        if (visit.owedThings) { visit.thingsFrom = now + RESEND_MS; return false; }
        first = end;
        if (end === said.length) break;
      }
      return true;
    };
    // Apart from the rest: a copy that knew already that it was not first passes the no over, and what is new in it with it.
    if (visit.refused.size > 0) {
      if (!tell([...visit.refused], true)) return;
      visit.refused.clear();
    }
    if (!indices) tell(Array.from({ length: this.#judge.size }, (_, index) => index), false);
    else if (indices.length > 0) tell(indices, false);
  }

  /**
   * Something changed of these things. The visitors hear of it with the next tick, however much changes until
   * then. The half hears of every change by itself and at once: its runtime counts them to know which is its
   * own doing, and has to say anew where a thing rests that somebody had for a moment only.
   */
  #change(indices: number[]): void {
    const elapsed = this.#now - this.#builtAt;
    const list = indices.map((index) => {
      this.#changed.add(index);
      const entry = this.#judge.entry(index);
      const owner = this.#welcomed.get(entry.owner);
      // On the owner's clock as the half hears that clock, and for its own since it built.
      return { ...entry, time: this.#words.at(entry, owner ? owner.sender.at(entry.time, elapsed) : entry.time - this.#builtAt) };
    });
    if (list.length > 0) this.#half?.things?.(this.#shape, list);
  }

  /** Judges the claims of a visitor that wait, in their order: for as long as their allowance lasts, and up to a take of somebody who may be about to come in. */
  #hearClaims(visit: Visit, now: number): void {
    while (visit.claims.length > 0) {
      const { claim, at } = visit.claims[0]!;
      if (claim.what === CLAIM.TAKE && !visit.inside && now - at < TAKE_WAITS_MS) return;
      if (!visit.claimsAllowed.take(1, now)) return;
      visit.claims.shift();
      const verdict = this.#judge.claim(visit.number, claim, visit.inside, now);
      if (verdict === 'changed') this.#change([claim.index]);
      if (verdict === 'refused') visit.refused.add(claim.index);
      // Who was told no and asks again and is given it is not told no.
      else if (claim.what === CLAIM.TAKE) visit.refused.delete(claim.index);
    }
  }

  /** What a visitor had is the half's, because they are gone or stand outside the box. */
  #loses(visit: Visit): void {
    this.#change(this.#judge.gone(visit.number, this.#now));
  }

  /** Sends a welcomed visitor the next of the history, if there is more of it and their pace lets it go. */
  #tellPast(visit: Visit, now: number): void {
    // A program that declared nothing has no history.
    if (this.#shape === 0) return;
    while (visit.welcomed && !visit.behind && !visit.owedThings) {
      const piece = this.#past.next(visit.reader, now);
      if (!piece || !this.#pastAll.has(piece.bytes, now)) return;
      const { round, from, late, list } = piece;
      if (this.#send(visit, encode({ kind: 'past', epoch: this.#epoch, round, from, late, list })) !== 'queued') return;
      visit.reader.went(piece, now);
      this.#pastAll.take(piece.bytes, now);
    }
  }

  // ---- visits ----

  #visitorJoined(peer: string): void {
    if (this.#visits.has(peer)) return;
    const welcomes = this.#paces.get(peer) ?? new Allowance(1000 / WELCOME_EVERY_MS, WELCOMES_AT_ONCE);
    this.#paces.delete(peer);
    this.#visits.set(peer, {
      peer,
      key: keyBytes(peer),
      number: 0,
      asked: undefined,
      welcomed: false,
      session: 0,
      knew: [],
      owed: new Map(),
      rosterFrom: 0,
      behind: false,
      notBefore: 0,
      welcomes,
      owedThings: false,
      refused: new Set(),
      thingsFrom: 0,
      reader: new Reader(),
      claims: [],
      claimsAllowed: new Allowance(CLAIMS_A_SECOND, CLAIMS_AT_ONCE),
      sender: new Sender(),
      pose: undefined,
      inside: false,
      shown: false,
      owesLeave: false,
      inbox: [],
      inboxBytes: 0,
      inTurns: false,
    });
    if (this.#asleep) this.#wake();
  }

  #visitorLeft(peer: string): void {
    const visit = this.#visits.get(peer);
    if (!visit) return;
    this.#unwelcome(visit);
    this.#visits.delete(peer);
    if (this.#visits.size === 0) this.#emptySince = this.#now;
    // An allowance that is whole again is the same as a fresh one.
    if (visit.welcomes.has(WELCOMES_AT_ONCE, this.#now)) return;
    this.#paces.set(peer, visit.welcomes);
    for (const oldest of this.#paces.keys()) {
      if (this.#paces.size <= MAX_REMEMBERED_PACES) break;
      this.#paces.delete(oldest);
    }
  }

  #peerJoined(peer: string): void {
    this.#linked.add(peer);
    const visit = this.#visits.get(peer);
    if (visit) this.#admit(visit);
  }

  /** The link to a peer closed. What was in flight on it is lost, so a visitor's welcome ends with it, and its pose is not its latest any more. */
  #peerLeft(peer: string): void {
    this.#linked.delete(peer);
    const visit = this.#visits.get(peer);
    if (!visit) return;
    this.#unwelcome(visit);
    visit.pose = undefined;
    visit.inside = false;
  }

  #peerPose(peer: string, pose: Float32Array): void {
    const visit = this.#visits.get(peer);
    const box = this.#program?.box;
    if (!visit || pose.length !== POSE.LENGTH) return;
    visit.pose ??= new Float32Array(POSE.LENGTH);
    visit.pose.set(pose);
    const was = visit.inside;
    visit.inside = box !== undefined && standsInside(visit.pose, box, was);
    if (was && !visit.inside && visit.welcomed) this.#loses(visit);
  }

  /** What a visitor's copy says of itself and its things: taken from one that is welcomed, for this block and the epoch that runs, and passed to the half with its next tick. */
  #peerSection(peer: string, bytes: Uint8Array): void {
    const visit = this.#visits.get(peer);
    if (!visit?.welcomed) return;
    const section = readSection(bytes, this.#net.key ?? '', MAX_VISITOR_BODY_BYTES);
    if (section?.epoch !== this.#epoch) return;
    // The same section again says that the link lives, and not that the copy does.
    if (visit.sender.heard(section, this.#now - this.#builtAt)) this.#judge.heard(visit.number, this.#now, visit.sender.rests);
  }

  /** A payload from a peer: bytes from a stranger until the frames' codec has read them, and from a visitor of this block or from nobody. */
  #peerProgram(peer: string, bytes: Uint8Array): void {
    const visit = this.#visits.get(peer);
    if (!visit) return;
    this.#counters.framesIn += 1;
    const frame = decode(bytes);
    if (frame === null) return void (this.#counters.framesRefused += 1);
    switch (frame.kind) {
      case 'join': {
        const program = hexOf(frame.program);
        const same = visit.welcomed && visit.session === frame.session && visit.asked?.program === program;
        visit.asked = { session: frame.session, program };
        // The same copy asking again, while its welcome is on its way: it is welcomed already.
        if (same) return;
        // Another copy than the one that was welcomed: that welcome is over.
        this.#unwelcome(visit);
        this.#admit(visit);
        return;
      }
      case 'part': {
        if (visit.asked?.session !== frame.session) return void (this.#counters.framesRefused += 1);
        visit.asked = undefined;
        this.#unwelcome(visit);
        return;
      }
      case 'send': {
        // Only what a welcomed copy sent to the host half of the epoch that runs is an event.
        const taken =
          frame.to === 'host' && visit.welcomed && frame.epoch === this.#epoch && this.#built &&
          visit.inbox.length < MAX_WAITING_EVENTS && visit.inboxBytes + bytes.length <= MAX_WAITING_EVENT_BYTES;
        if (!taken) return void (this.#counters.framesRefused += 1);
        visit.inbox.push({ name: frame.name, json: frame.data, bytes: bytes.length });
        visit.inboxBytes += bytes.length;
        if (!visit.inTurns) {
          visit.inTurns = true;
          this.#turns.push(visit);
        }
        this.#drain();
        return;
      }
      case 'claim': {
        if (!visit.welcomed || frame.epoch !== this.#epoch || visit.claims.length >= MAX_WAITING_CLAIMS) return void (this.#counters.framesRefused += 1);
        visit.claims.push({ claim: frame, at: this.#now });
        this.#hearClaims(visit, this.#now);
        return;
      }
      case 'seen': {
        if (!visit.welcomed || frame.epoch !== this.#epoch) return void (this.#counters.framesRefused += 1);
        visit.reader.seen(frame.round, frame.count);
        return;
      }
      default:
        // `welcome`, `state`, `roster`, `things` and `past` are a host's to send.
        this.#counters.framesRefused += 1;
    }
  }

  /** Welcomes a visit if everything a welcome needs holds now. A visit that is not welcomed here is looked at again. */
  #admit(visit: Visit): void {
    const program = this.#program;
    if (!this.#half || !this.#built || !program || visit.welcomed || visit.key === undefined || !visit.asked) return;
    if (visit.asked.program !== program.manifest || !this.#linked.has(visit.peer)) return;
    const now = this.#now;
    if (now < visit.notBefore || !visit.welcomes.has(1, now)) return;
    if (visit.number === 0 && !this.#number(visit, now)) return;
    visit.welcomes.take(1, now);
    this.#welcome(visit, visit.asked.session);
  }

  /** Gives a visit that is about to be welcomed for the first time the next number, if one is left and the pace of first welcomes allows it now. Says whether it did. */
  #number(visit: Visit, now: number): boolean {
    if (this.#nextNumber > this.#lastNumber) {
      if (!this.#saidNoNumber) {
        this.#saidNoNumber = true;
        this.emit('log', this.#epoch, 2, `every one of the ${this.#lastNumber} numbers a visitor can go by was given away: no new visitor is welcomed until this host is started anew`);
      }
      return false;
    }
    // Somebody waits for this since before: the next tick looks at everyone in the order they came.
    if (this.#crowded) return false;
    if (!this.#firstWelcomes.take(1, now)) {
      this.#crowded = true;
      return false;
    }
    visit.number = this.#nextNumber;
    this.#nextNumber += 1;
    return true;
  }

  /**
   * Sends a visit the whole: a `welcome` with the session, the epoch, its number and the state, and then
   * the roster and the things. For a visit that was not welcomed this is its welcome, and every other welcomed visitor
   * is told of it. For one that fell behind it is what brings it up to date. If the network does not take
   * the welcome, nothing has changed, and it is tried again after `RESEND_MS`.
   */
  #welcome(visit: Visit, session: number): void {
    if (visit.key === undefined) return;
    const now = this.#now;
    const frame = encode({ kind: 'welcome', session, epoch: this.#epoch, you: visit.number, state: this.#state.whole() });
    if (this.#send(visit, frame) !== 'queued') {
      visit.notBefore = now + RESEND_MS;
      return;
    }
    // The network may have reported the visitor's link closed, or the visit over, as it took the frame.
    if (this.#visits.get(visit.peer) !== visit || !this.#linked.has(visit.peer)) return;
    const first = !visit.welcomed;
    visit.welcomed = true;
    visit.session = session;
    visit.behind = false;
    visit.notBefore = 0;
    // The whole of the things says whose they are, so nobody needs to be told no as well.
    visit.refused.clear();
    if (first) {
      this.#welcomed.set(visit.number, visit);
      this.#counters.welcomes += 1;
      visit.reader = new Reader();
      this.#sectionNew = true;
    }
    const here: RosterEntry[] = [];
    for (const each of this.#welcomed.values()) if (each.key !== undefined) here.push({ number: each.number, key: each.key });
    this.#forgetOwed(visit);
    const gone = visit.knew.filter((number) => !this.#welcomed.has(number));
    visit.knew = [];
    this.#roster(visit, gone, here);
    if (visit.welcomed && !visit.behind) this.#things(visit, undefined, now);
    if (!first) return;
    const entry: RosterEntry = { number: visit.number, key: visit.key };
    for (const other of [...this.#welcomed.values()]) if (other !== visit) this.#owe(other, visit.number, entry);
  }

  /**
   * Ends a visit's welcome, if it has one, without ending the visit: every other welcomed visitor is told
   * that its number is gone, the events it had waiting are dropped, and the program sees it leave.
   */
  #unwelcome(visit: Visit): void {
    if (!visit.welcomed) return;
    const all = [...this.#welcomed.keys()];
    visit.welcomed = false;
    visit.session = 0;
    visit.behind = false;
    this.#welcomed.delete(visit.number);
    this.#loses(visit);
    visit.refused.clear();
    visit.claims = [];
    this.#sectionNew = true;
    // Its page may still hold everyone who was welcomed, and is told of nothing from now on.
    this.#forgetOwed(visit);
    visit.knew = remembered(visit.knew, all);
    if (visit.shown) visit.owesLeave = true;
    visit.inbox = [];
    visit.inboxBytes = 0;
    for (const other of [...this.#welcomed.values()]) this.#owe(other, visit.number, null);
  }

  /** A welcomed visitor is to be told that `number` is somebody (`entry`) or is gone (null): now if it was told nothing for a while, else with the next change it is sent. */
  #owe(visit: Visit, number: number, entry: RosterEntry | null): void {
    if (visit.behind) {
      // The whole roster comes with the whole state. Who left meanwhile is remembered for it.
      if (entry === null) visit.knew = remembered(visit.knew, [number]);
      return;
    }
    visit.owed.set(number, entry);
    this.#tellRoster(visit, this.#now);
  }

  /** Sends a welcomed visitor what changed of the roster since it was last told, if anything did and its turn has come. */
  #tellRoster(visit: Visit, now: number): void {
    if (!visit.welcomed || visit.behind || visit.owed.size === 0 || now < visit.rosterFrom) return;
    const gone: number[] = [];
    const here: RosterEntry[] = [];
    for (const [number, entry] of visit.owed) {
      if (entry === null) gone.push(number);
      else here.push(entry);
    }
    visit.owed.clear();
    visit.rosterFrom = now + ROSTER_EVERY_MS;
    this.#roster(visit, gone, here);
  }

  /** The changes of the roster that wait for a visitor are not sent as such any more. Who left is remembered, for the whole roster that comes later. */
  #forgetOwed(visit: Visit): void {
    const gone = [...visit.owed].filter(([, entry]) => entry === null).map(([number]) => number);
    visit.knew = remembered(visit.knew, gone);
    visit.owed.clear();
  }

  /** Sends a welcomed visitor the roster or a change of it. If a frame of it does not go, the visitor is behind. */
  #roster(visit: Visit, gone: number[], here: RosterEntry[]): void {
    const pieces = rosterPieces(gone, here);
    for (let index = 0; index < pieces.length; index += 1) {
      if (!visit.welcomed) return;
      const piece = pieces[index]!;
      if (this.#send(visit, encode({ kind: 'roster', epoch: this.#epoch, gone: piece.gone, here: piece.here })) === 'queued') continue;
      // What it was not told is gone is remembered, so that it is told with the whole.
      return this.#fellBehind(visit, pieces.slice(index).flatMap((each) => each.gone));
    }
  }

  /** A frame of the state or the roster did not go to a welcomed visitor: it is owed the whole, and `gone` are numbers it was not told have left. */
  #fellBehind(visit: Visit, gone: number[]): void {
    if (!visit.welcomed) return;
    if (!visit.behind) visit.notBefore = this.#now + RESEND_MS;
    visit.behind = true;
    this.#forgetOwed(visit);
    visit.knew = remembered(visit.knew, gone);
  }

  /** Hands the network a frame for a visitor, and counts what became of it. */
  #send(visit: Visit, frame: Uint8Array): 'queued' | 'not-linked' | 'too-long' | 'full' {
    const answer = this.#net.sendProgram(visit.peer, frame);
    if (answer === 'queued') this.#counters.framesOut += 1;
    else this.#counters.framesUnsent += 1;
    return answer;
  }

  // ---- towards the half ----

  /** One tick of the half: everyone who is welcomed and inside, as the program is told them. */
  #tick(now: number): void {
    const half = this.#half;
    const box = this.#program?.box;
    if (!half || !box) return;
    const players = new Float32Array(MAX_PLAYERS * PLAYER.LENGTH);
    const near: Near[] = [];
    let count = 0;
    for (const visit of this.#visits.values()) {
      const tell = visit.welcomed && visit.inside && visit.pose !== undefined && !visit.owesLeave && count < MAX_PLAYERS;
      visit.owesLeave = false;
      visit.shown = tell;
      if (!tell) continue;
      writePlayer(players, count * PLAYER.LENGTH, visit.number, visit.pose!, box);
      count += 1;
      // A half smooths nothing: whatever came is the newest there is.
      const said = visit.sender.near(visit.number, Infinity);
      if (said && said.got.length > 0) near.push(said);
    }
    this.#insideCount = count;
    this.#tickNumber += 1;
    // A tick is never told to be longer than a tenth of a second, as a visitor's is not.
    const delta = Math.min(0.1, Math.max(0, (now - this.#tickAt) / 1000));
    this.#tickAt = now;
    this.#told.set(this.#tickNumber, now);
    for (const n of this.#told.keys()) {
      if (this.#told.size <= MAX_TICKS_TOLD) break;
      this.#told.delete(n);
    }
    half.tick(this.#tickNumber, (now - this.#builtAt) / 1000, delta, players.subarray(0, count * PLAYER.LENGTH), near);
  }

  /** Hands the half the events that wait, one of each visitor in turn, for as long as the two allowances last. */
  #drain(): void {
    const half = this.#half;
    if (!half || !this.#built) return;
    const now = this.#now;
    while (this.#turns.length > 0) {
      const visit = this.#turns[0]!;
      const next = visit.inbox[0];
      if (next === undefined) {
        this.#turns.shift();
        visit.inTurns = false;
        continue;
      }
      if (!this.#eventsAllowed.has(1, now) || !this.#bytesAllowed.has(next.bytes, now)) return;
      this.#eventsAllowed.take(1, now);
      this.#bytesAllowed.take(next.bytes, now);
      visit.inbox.shift();
      visit.inboxBytes -= next.bytes;
      this.#turns.shift();
      if (visit.inbox.length > 0) this.#turns.push(visit);
      else visit.inTurns = false;
      this.#counters.events += 1;
      half.event(next.name, visit.number, next.json);
    }
  }
}

/** `known` with `more` added, without repeats, and of them the last `MAX_REMEMBERED_GONE`. */
function remembered(known: readonly number[], more: readonly number[]): number[] {
  if (more.length === 0) return known.length > 0 ? [...known] : [];
  const all = [...new Set([...known, ...more])];
  return all.length > MAX_REMEMBERED_GONE ? all.slice(-MAX_REMEMBERED_GONE) : all;
}

declare module '../World' {
  interface Systems {
    hostPrograms: HostPrograms;
  }
  interface WorldOptions {
    /** What a world that runs the host half of its block's program is told. A world without the `HostPrograms` system reads none. */
    hostPrograms?: HostProgramsOptions;
  }
}
