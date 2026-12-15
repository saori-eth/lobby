// A visitor's end of the talk between a block's program and its host half: what one copy of a program,
// running behind the wall in a visitor's page, says to the block's host and hears from it.
//
// A block's program runs once at the block's host (its host half) and once at every visitor. The two
// speak in frames (./frames) that the network carries as bytes between the two ends of a visit and
// reads nothing of. One `VisitorChannel` is the visitor's end for one copy of one program: ../Programs
// makes it when it starts the copy and closes it when the copy is ended. It is no system and reaches
// nothing itself: what it sends, what it passes down to the copy and what it reports go through the
// three functions it was made with, and time is whatever the caller says it is, in milliseconds.
//
// WHO IS BELIEVED. Every frame here was written on another machine, by a host that may be hostile, and
// what it turns into goes down to a stranger's program. So this file takes a frame only from the
// block's host (../Programs hands it no other peer's), only in the order of things written below, and
// only as fast as `DOWN_MESSAGES_A_SECOND` and `DOWN_BYTES_A_SECOND` allow. Anything else is dropped
// and counted by why (`DropReason`), and nothing a host sends makes this file throw.
//
// THE ORDER OF THINGS, as this end keeps it and expects the host to:
//
// 1. JOIN. While the channel is open (the copy's `init` has returned and its picture is ready, the
//    visit stands and the host still names the version the copy was made from) and the copy is not
//    welcomed, this end sends `join` with a session number of its own choosing and the name of the
//    copy's version, at once and then every `JOIN_RETRY_MS`, for as long as it takes: the host may
//    still be starting its half, or may have none. A join that the network does not take (no link
//    yet, or too much waiting) is simply tried again at the next turn.
// 2. WELCOME. The host answers with `welcome`, which echoes the session and brings the epoch (the
//    count of its half's starts), the number this visitor goes by, and the whole shared state. Only a
//    welcome for the session asked with is taken; until one is, every other frame of the host is
//    dropped. The copy is told (`welcome` of the wall's `NetDown`). A welcome may come again on the
//    same session, with the same epoch or a later one: the state is replaced whole each time, and what
//    was known of the people is forgotten, since the host tells it again after every welcome.
// 3. AFTER THE WELCOME the host sends, all with the epoch of that welcome:
//    - `roster`: who else visits, as numbers with their keys, and which numbers left. The table is
//      kept here, for the page alone: no key ever goes down to a copy. It holds at most `ROSTER_MOST`
//      people. A roster that says this visitor's own number left is how a host says that its half's
//      run has ended: the copy is told `offline`, and this end waits, with the session it has, for
//      the welcome of the next run, which the host sends without being asked again.
//    - `state`: a patch of the shared state, with a revision that rises. One whose revision is not
//      above the last one taken is dropped. The copy is told (`patch`).
//    - `send` to a visitor's copy: an event. The copy is told (`event`, from 0: the host).
//    A frame of an older epoch is dropped. A frame of a newer epoch is dropped too, because its
//    welcome has not come: if that welcome does not come within `NEW_EPOCH_WAIT_MS`, this end takes
//    the host half to have started again without it, tells the copy `offline` and joins anew.
// 4. UP. What the copy sends (the wall's `sends` hook) goes to the host as `send` frames for its host
//    half, with the epoch of the welcome, in the order sent. Each says for which epoch the copy wrote
//    it, and one for another than that of the welcome is dropped: it was on its way up as the welcome
//    of the next run went down, and nothing meant for one run reaches another. The wall lets a copy send only while it
//    is welcomed and only at its own rates, which are below the network's. If the network says `full`
//    all the same, up to `WAITING_SENDS` frames wait here and are offered again once a tick, in
//    order; beyond that a send is dropped and counted. `not-linked` means the host cannot be reached
//    any more: the copy is told `offline`.
// 5. OFFLINE. The copy is told `offline` (once, and only if it was welcomed) when the channel is closed
//    (the visit ended, the host named another version or none), when the link to the host is lost,
//    when the network answers `not-linked`, when a roster says that this visitor's own number left,
//    when a newer epoch's welcome does not come, and when this end itself had to drop a `welcome` or
//    a `state` for the rate, so that the copy's state can no longer be trusted. In all but the first
//    case this end goes on asking. (A welcome dropped for the rate while the copy was not welcomed is
//    told to nobody, but the next join asks with a new session, as in the last two cases.) After a lost link and after its own number left it asks with the
//    session it has: the host kept the join and welcomes that session again by itself, when the link
//    is open again or its half runs again, and a join that repeats it changes nothing there. In the
//    last two cases the host believes the copy welcomed, so this end asks with a new session, which
//    a host answers with a new welcome. The next welcome starts the copy again with the state whole.
//    When the channel is closed while a session stands, the host is sent `part`, which it may or may
//    not get, and a channel that is opened again asks with a new session.
//
// WHAT IS NOT BOUNDED HERE. The page never reads the JSON it carries (the wall's rule), so it cannot
// know how large the state of a copy has become after many patches: that is the copy's own memory,
// in its own worker, filled by the author of the same program.

import { decode, encode, MAX_COUNTER, MAX_STATE_BYTES } from './frames';
import type { NetDown } from '../../sandbox/wire';
import type { ProgramSend } from '../Network';

/** How long this end waits for a welcome before it sends its `join` again, in milliseconds. */
export const JOIN_RETRY_MS = 2000;

/**
 * How long this end waits for the welcome of an epoch newer than the one it was welcomed for, from the
 * first frame of that epoch, in milliseconds. Then it tells the copy `offline` and joins anew.
 */
export const NEW_EPOCH_WAIT_MS = 2000;

/**
 * How many frames of one block's host are taken in a second, and how many bytes of them: the rates
 * the wire protocol holds a peer to (`PROGRAM_MESSAGES_PER_S` and `PROGRAM_BYTES_PER_S` in
 * crates/proto). They are counted again here because the wall does not count what goes down, and
 * because nothing in this file leans on which network hands the frames over.
 */
export const DOWN_MESSAGES_A_SECOND = 30;
export const DOWN_BYTES_A_SECOND = 16 * 1024;

/**
 * How much of the two rates a host can have saved up, as the time they take to fill it, in
 * milliseconds: what the protocol's receiver allows a sender (`PROGRAM_BURST_MS` plus
 * `PROGRAM_SLACK_MS`), so 360 frames and 192 KiB at once after a stall. A frame the protocol let
 * through therefore never finds these empty, and a host that sends more is dropped from here on.
 */
export const DOWN_HELD_MS = 12_000;

/** How often, at the most, the frames that were dropped are reported, in milliseconds: once with their count. */
export const DROP_REPORT_MS = 1000;

/**
 * How many of a copy's sends wait here while the network takes no more for the host: what the wall
 * lets a copy send in a second. One more is dropped.
 */
export const WAITING_SENDS = 20;

/** How many people the table of numbers and keys holds for one block. Who is named beyond that is not learned. */
export const ROSTER_MOST = 1024;

/**
 * Why something was dropped.
 *
 * - `rate`: a frame of the host beyond `DOWN_MESSAGES_A_SECOND` or `DOWN_BYTES_A_SECOND`.
 * - `unreadable`: bytes that are no frame: of no known kind, cut short, with a number out of its range,
 *   with text that is not UTF-8, or with a state, a patch or data over its limit.
 * - `misdirected`: a frame that only a visitor's copy sends (`join`, `part`), or a `send` for a host half.
 * - `session`: a welcome that answers another session than the one this end asked with, or none.
 * - `early`: a frame that came while the copy was not welcomed, or with a newer epoch than its welcome.
 * - `stale`: a frame of an older epoch, or a patch whose revision is not above the last one taken.
 * - `roster`: one person of a roster that the table had no room for.
 * - `unsent`: a send of the copy that did not go to the host: the copy was not welcomed any more, or
 *   wrote it for an epoch that is over, the
 *   network took no more and `WAITING_SENDS` waited already, or the frame could not be written.
 */
export type DropReason = 'rate' | 'unreadable' | 'misdirected' | 'session' | 'early' | 'stale' | 'roster' | 'unsent';

/** How one copy stands with its host half. */
export interface ChannelInfo {
  /**
   * `closed`: the channel is not open, so nothing is asked. `joining`: a welcome is asked for and has
   * not come. `welcomed`: the host half answers.
   */
  state: 'closed' | 'joining' | 'welcomed';
  /** The epoch of the welcome, and the number this visitor goes by; both 0 unless welcomed. */
  epoch: number;
  me: number;
  /** How many joins the network took since the channel was opened, a new session was begun, or the copy was last told `offline`. */
  asked: number;
  /** How many sends of the copy the network took for the host, and how many wait to be offered again. */
  up: number;
  waiting: number;
  /** How many frames of the host were taken, and how many messages were passed down to the copy for them and for `offline`. */
  down: number;
  passed: number;
  /** How many people the table holds. */
  people: number;
  /** How many times the copy was welcomed, and how many times it was told `offline`. */
  welcomes: number;
  offlines: number;
  /** What was dropped since the channel was made, by why. */
  dropped: Record<DropReason, number>;
}

/** What a channel does everything through. */
export interface ChannelWays {
  /** Hands the network one frame for the block's host, and says what became of it. */
  send(bytes: Uint8Array): ProgramSend;
  /** Passes one message down to the copy, through the wall. */
  down(message: NetDown): void;
  /** Says, in a sentence of this file's own, how many frames were dropped since the last report and why. */
  report(text: string): void;
}

/** The session asked with last, by any channel of this page; 0 before the first. */
let lastSession = 0;

/**
 * A session number no channel of this page has asked with before: the first is chosen at random and
 * each next one is one more. It is no secret and nothing leans on its being hard to guess. It only
 * tells the answer to this join from the answer to an earlier one, and a page that was loaded anew
 * from the page before it, should a host answer that one late.
 */
function freshSession(): number {
  lastSession = lastSession === 0 ? 1 + Math.floor(Math.random() * (MAX_COUNTER - 1)) : lastSession >= MAX_COUNTER ? 1 : lastSession + 1;
  return lastSession;
}

const HEX = Array.from({ length: 256 }, (_, byte) => byte.toString(16).padStart(2, '0'));

/** A key as the network names a peer: its bytes in lowercase hex. */
function hexOf(key: Uint8Array): string {
  let text = '';
  for (const byte of key) text += HEX[byte];
  return text;
}

const NO_DROPS = (): Record<DropReason, number> => ({ rate: 0, unreadable: 0, misdirected: 0, session: 0, early: 0, stale: 0, roster: 0, unsent: 0 });

/** The id bytes of the two kinds of frame that carry the shared state (./frames): `welcome` and `state`. */
const WELCOME_ID = 1;
const STATE_ID = 3;

/**
 * The visitor's end of one copy's talk with its host half (the top of this file). Whoever holds it
 * calls `setOpen` whenever what the channel depends on may have changed, `tick` once a tick, `receive`
 * for every frame of the block's host, `sends` for what the copy sent, `linkUp` and `linkLost` as the
 * link to the host comes and goes, and `close` when the copy is ended. Every `now` is the same clock,
 * in milliseconds.
 */
export class VisitorChannel {
  /** The name of the version the copy was made from: what a `join` carries. */
  readonly #program: Uint8Array;
  readonly #ways: ChannelWays;

  /** Whether the channel is open: joins are sent and frames are taken only while it is. */
  #open = false;
  /** The session asked with, while the channel is open; 0 while it is not. */
  #session = 0;
  /** How many joins the network took since the channel was opened, a new session was begun, or the copy was last told `offline`. */
  #asked = 0;
  /** When the next join is sent, while the copy is not welcomed. */
  #joinAt = 0;

  /** Whether the host has welcomed `#session`, and what the welcome said. All 0 while not welcomed. */
  #welcomed = false;
  #epoch = 0;
  #me = 0;
  /** The revision of the last patch taken in this epoch; 0 before the first. */
  #rev = 0;
  /** When the first frame of a newer epoch came whose welcome has not come, if one did. */
  #newerSince: number | undefined;
  /** Whether this end dropped a `state` for the rate since the last welcome, or a `welcome` since it began to ask: what the copy has is then not what the host takes it to have. */
  #torn = false;

  /** The table: every person the host named, by number and by key. The two always say the same. */
  readonly #keys = new Map<number, string>();
  readonly #numbers = new Map<string, number>();

  /** The copy's sends that the network did not take yet, in order. */
  #waiting: Uint8Array[] = [];

  /** What is left of the two rates, and when that was last worked out. */
  #messages = (DOWN_MESSAGES_A_SECOND * DOWN_HELD_MS) / 1000;
  #bytes = (DOWN_BYTES_A_SECOND * DOWN_HELD_MS) / 1000;
  #filledAt: number;

  #up = 0;
  #down = 0;
  #passed = 0;
  #welcomes = 0;
  #offlines = 0;
  readonly #dropped = NO_DROPS();
  /** What was dropped since the last report, by why, and when that report was. */
  #unreported = NO_DROPS();
  #reportedAt = -Infinity;

  /**
   * A channel for a copy of the version named `program` (the manifest's name, 32 bytes). It is closed
   * until `setOpen` opens it, and sends and passes nothing before.
   */
  constructor(program: Uint8Array, ways: ChannelWays, now: number) {
    this.#program = program;
    this.#ways = ways;
    this.#filledAt = now;
  }

  /** The number this visitor goes by at the host; 0 unless welcomed. */
  get me(): number {
    return this.#me;
  }

  /**
   * The number of every person the host named, by their key in hex as the network names a peer. It is
   * the page's own: nothing of a key goes down to a copy. Empty unless welcomed. The map is this
   * channel's and changes as rosters arrive: read it and keep nothing of it.
   */
  numbers(): ReadonlyMap<string, number> {
    return this.#numbers;
  }

  /** How the copy stands with its host half, and what was counted. */
  info(): ChannelInfo {
    return {
      state: !this.#open ? 'closed' : this.#welcomed ? 'welcomed' : 'joining',
      epoch: this.#epoch,
      me: this.#me,
      asked: this.#asked,
      up: this.#up,
      waiting: this.#waiting.length,
      down: this.#down,
      passed: this.#passed,
      people: this.#keys.size,
      welcomes: this.#welcomes,
      offlines: this.#offlines,
      dropped: { ...this.#dropped },
    };
  }

  /**
   * Opens or closes the channel. Opened, it asks with a new session at the next `tick`. Closed, the
   * copy is told `offline` if it was welcomed, and the host is sent `part` if a session stood. Saying
   * what it is already changes nothing.
   */
  setOpen(open: boolean, now: number): void {
    if (open === this.#open) return;
    if (open) {
      this.#open = true;
      this.#ask(now);
      return;
    }
    const session = this.#session;
    this.#open = false;
    this.#session = 0;
    this.#asked = 0;
    this.#offline();
    // A goodbye for good manners: the host learns the same from the node, and from the link when it closes.
    if (session !== 0) this.#ways.send(encode({ kind: 'part', session }));
  }

  /** The copy is ended: the channel is closed for good, and nothing is passed down from now on. */
  close(now: number): void {
    // The copy is gone, so there is nobody to tell that the host is: the session is ended before the channel is.
    this.#welcomed = false;
    this.setOpen(false, now);
  }

  /** A link to the block's host is open: a join that waits for its turn goes out at the next `tick`. */
  linkUp(now: number): void {
    if (this.#open && !this.#welcomed) this.#joinAt = now;
  }

  /**
   * The link to the block's host is gone, and with it the welcome: the copy is told `offline` if it was
   * welcomed. The session stays, since the host welcomes it again by itself once a link is open, and
   * the next join, which says the same once more, goes out when `linkUp` says so or after
   * `JOIN_RETRY_MS`.
   */
  linkLost(now: number): void {
    if (!this.#open) return;
    this.#offline();
    this.#joinAt = now + JOIN_RETRY_MS;
  }

  /**
   * Once a tick: begins a new session if a piece of the state was dropped here or the welcome of a
   * newer epoch did not come (the copy is told `offline` if it was welcomed), sends the join that is
   * due, offers the sends that wait, and reports what was dropped.
   */
  tick(now: number): void {
    if (this.#open) {
      if (this.#torn || (this.#welcomed && this.#newerSince !== undefined && now - this.#newerSince >= NEW_EPOCH_WAIT_MS)) {
        // A copy that was welcomed asks at once. One that was not asks when its next join is due, so that no host can make this end ask faster.
        const at = this.#welcomed ? now : this.#joinAt;
        this.#offline();
        this.#ask(at);
      }
      if (!this.#welcomed && now >= this.#joinAt) {
        this.#joinAt = now + JOIN_RETRY_MS;
        if (this.#ways.send(encode({ kind: 'join', session: this.#session, program: this.#program })) === 'queued') this.#asked += 1;
      }
      this.#offer(now);
    }
    this.#report(now);
  }

  /**
   * What the copy sent to the other end of its block, in order (the wall's `sends` hook): each goes to
   * the host as a `send` frame with the epoch of the welcome. A send of a copy that is not welcomed is
   * dropped, and so is one the copy wrote for another epoch: the wall takes neither, so that is one that
   * was on its way when the host went or the welcome of another run came.
   */
  sends(list: readonly { name: string; json: string; to: number; epoch: number }[], now: number): void {
    for (const { name, json, to, epoch } of list) {
      // Compared each time: a welcome of another epoch or the loss of the host may be heard from inside a send.
      if (!this.#welcomed || this.#epoch !== epoch || to !== 0) {
        this.#drop('unsent');
        continue;
      }
      let bytes: Uint8Array;
      try {
        bytes = encode({ kind: 'send', to: 'host', epoch, name, data: json });
      } catch {
        // What passed the wall can be written; what cannot is dropped like anything else, and never thrown.
        this.#drop('unsent');
        continue;
      }
      // Behind what waits already, so that the order stays.
      if (this.#waiting.length > 0) {
        if (this.#waiting.length < WAITING_SENDS) this.#waiting.push(bytes);
        else this.#drop('unsent');
        continue;
      }
      const answer = this.#ways.send(bytes);
      if (answer === 'queued') this.#up += 1;
      else if (answer === 'full') this.#waiting.push(bytes);
      else {
        this.#drop('unsent');
        if (answer === 'not-linked') this.linkLost(now);
      }
    }
  }

  /**
   * Bytes the block's host handed over: taken as one frame if they are one this end may be sent now
   * (the top of this file), and dropped and counted otherwise. It never throws for what the bytes are.
   */
  receive(bytes: Uint8Array, now: number): void {
    // The rates first, before anything of the bytes is read: a flood costs a count for each frame.
    this.#fill(now);
    if (this.#messages < 1 || this.#bytes < bytes.length) {
      // A patch that is dropped here leaves the copy with a state that is not the host's, and a welcome that is
      // dropped here leaves the host with a welcome this end never took, which no join of the same session mends.
      if (this.#open && (bytes[0] === WELCOME_ID || (this.#welcomed && bytes[0] === STATE_ID))) this.#torn = true;
      return this.#drop('rate');
    }
    this.#messages -= 1;
    this.#bytes -= bytes.length;

    const frame = decode(bytes);
    if (!frame) return this.#drop('unreadable');
    if (frame.kind === 'join' || frame.kind === 'part' || (frame.kind === 'send' && frame.to !== 'visitor')) return this.#drop('misdirected');

    if (frame.kind === 'welcome') {
      if (!this.#open || frame.session !== this.#session) return this.#drop('session');
      if (this.#welcomed && frame.epoch < this.#epoch) return this.#drop('stale');
      // The codec holds a state to its limit already; this is the same limit, said where the state is taken.
      if (frame.state.length > MAX_STATE_BYTES) return this.#drop('unreadable');
      // What waited to go up was written for the epoch before.
      if (frame.epoch !== this.#epoch) this.#forgetWaiting();
      this.#welcomed = true;
      this.#epoch = frame.epoch;
      this.#me = frame.you;
      this.#rev = 0;
      this.#newerSince = undefined;
      this.#torn = false;
      this.#keys.clear();
      this.#numbers.clear();
      this.#down += 1;
      this.#welcomes += 1;
      return this.#pass({ t: 'welcome', me: frame.you, epoch: frame.epoch, state: frame.state });
    }

    if (!this.#welcomed) return this.#drop('early');
    if (frame.epoch < this.#epoch) return this.#drop('stale');
    if (frame.epoch > this.#epoch) {
      this.#newerSince ??= now;
      return this.#drop('early');
    }

    if (frame.kind === 'send') {
      this.#down += 1;
      return this.#pass({ t: 'event', name: frame.name, from: 0, json: frame.data });
    }
    if (frame.kind === 'state') {
      if (frame.rev <= this.#rev) return this.#drop('stale');
      this.#rev = frame.rev;
      this.#down += 1;
      return this.#pass({ t: 'patch', state: frame.patch });
    }
    // A roster: first who left, then who is there, in the order written.
    this.#down += 1;
    if (frame.gone.includes(this.#me)) {
      // The host half's run has ended (the top of this file, 3). The host welcomes this session again when the next run has built.
      this.#offline();
      this.#joinAt = now + JOIN_RETRY_MS;
      return;
    }
    for (const number of frame.gone) this.#forget(number);
    for (const { number, key } of frame.here) {
      const peer = hexOf(key);
      // One number is one key and one key one number: what either stood for before goes.
      this.#forget(number);
      const before = this.#numbers.get(peer);
      if (before !== undefined) this.#forget(before);
      if (this.#keys.size >= ROSTER_MOST) {
        this.#drop('roster');
        continue;
      }
      this.#keys.set(number, peer);
      this.#numbers.set(peer, number);
    }
  }

  /** Takes a number out of the table, with its key. */
  #forget(number: number): void {
    const peer = this.#keys.get(number);
    if (peer === undefined) return;
    this.#keys.delete(number);
    this.#numbers.delete(peer);
  }

  /** Begins to ask with a new session, the first join at `at`. */
  #ask(at: number): void {
    this.#session = freshSession();
    this.#asked = 0;
    this.#joinAt = at;
  }

  /** The copy is welcomed no more: it is told `offline` if it was, and everything of the welcome is forgotten. */
  #offline(): void {
    const was = this.#welcomed;
    if (was) this.#asked = 0;
    this.#welcomed = false;
    this.#epoch = 0;
    this.#me = 0;
    this.#rev = 0;
    this.#newerSince = undefined;
    this.#torn = false;
    this.#keys.clear();
    this.#numbers.clear();
    this.#forgetWaiting();
    if (was) {
      this.#offlines += 1;
      this.#pass({ t: 'offline' });
    }
  }

  /** Drops the sends that wait: they were written for a welcome that stands no more. */
  #forgetWaiting(): void {
    for (let n = 0; n < this.#waiting.length; n += 1) this.#drop('unsent');
    this.#waiting = [];
  }

  /** Offers the network the sends that wait, in order, until it takes no more. */
  #offer(now: number): void {
    while (this.#waiting.length > 0) {
      const next = this.#waiting[0];
      const answer = this.#ways.send(next);
      // What was heard from inside the send may have emptied the list.
      if (this.#waiting[0] !== next) return;
      if (answer === 'full') return;
      this.#waiting.shift();
      if (answer === 'queued') this.#up += 1;
      else {
        this.#drop('unsent');
        if (answer === 'not-linked') return this.linkLost(now);
      }
    }
  }

  /** Passes one message down to the copy. A way down that throws is the page's own fault, and stops nothing here. */
  #pass(message: NetDown): void {
    this.#passed += 1;
    try {
      this.#ways.down(message);
    } catch (error) {
      console.error('a message for a program could not be passed down', error);
    }
  }

  /** Fills the two rates up for the time since they were last worked out. A clock that went back fills nothing. */
  #fill(now: number): void {
    const seconds = Math.max(0, now - this.#filledAt) / 1000;
    this.#filledAt = now;
    this.#messages = Math.min((DOWN_MESSAGES_A_SECOND * DOWN_HELD_MS) / 1000, this.#messages + seconds * DOWN_MESSAGES_A_SECOND);
    this.#bytes = Math.min((DOWN_BYTES_A_SECOND * DOWN_HELD_MS) / 1000, this.#bytes + seconds * DOWN_BYTES_A_SECOND);
  }

  #drop(why: DropReason): void {
    this.#dropped[why] += 1;
    this.#unreported[why] += 1;
  }

  /** Reports what was dropped since the last report, if anything was and `DROP_REPORT_MS` have passed. */
  #report(now: number): void {
    if (now - this.#reportedAt < DROP_REPORT_MS) return;
    const parts = (Object.keys(this.#unreported) as DropReason[]).filter((why) => this.#unreported[why] > 0).map((why) => `${this.#unreported[why]} ${why}`);
    if (parts.length === 0) return;
    const count = (Object.values(this.#unreported) as number[]).reduce((sum, one) => sum + one, 0);
    this.#unreported = NO_DROPS();
    this.#reportedAt = now;
    this.#ways.report(`${count} dropped (${parts.join(', ')})`);
  }
}
