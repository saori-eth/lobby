// The ground of the own block: the box a host claims, which it is told or finds by itself, and the figure
// that stands in it.
//
// This is the part of the `Hosting` system (../systems/Hosting.ts) that has nothing to do with the folder.
// The system makes one `OwnGround` from the network, its options and the world's clock, starts it, calls it
// at every tick and ends it, and emits the two things it tells of: where the block came to stand, and that
// a claim was refused. Beyond that the system only asks: for the box, how the claim stands, and the blocks
// of others near by. Everything said to the network about the claim and the host's pose is said here, and
// nothing about the scene. Where a block fits is worked out in ./place.

import type { Box, HostingEvents, HostingNet, HostingOptions, HostingStatus, Placed, Placing } from '../systems/Hosting';
import { bestCorner, clearOf, inView, middleOf, wholeCell } from './place';

/** How many numbers a pose crosses to the network as. */
const POSE_FLOATS = 29;

/** Where in a pose the position of the head begins, and where the last number of its rotation is. */
const HEAD_POSITION = 6;
const HEAD_ROTATION_W = 12;

/** How high above the ground the head of a standing figure is, in metres. */
const HEAD_HEIGHT = 1.6;

/**
 * The refusals of a claim that can pass by themselves: the ground is taken by a block that may go, or the
 * identity is hosting from another device, which may be this host's own session from before a restart.
 */
const PASSING = ['taken', 'identity-hosting'];

/**
 * How long a host that looks for ground stands at a place before it takes the blocks it has heard of for
 * those that are there, in milliseconds. A node tells of a place 250 ms after it heard that somebody stands
 * there (`flush_interval_ms` of crates/node-core), and a client says so at most 100 ms after it moved, or
 * as it signs in. The rest is for the way there and back. Nothing says that all was told.
 */
const LOOK_MS = 1_000;

/**
 * How long a host that looks for ground waits for the nodes it is not signed in to, once it is signed in to
 * one, in milliseconds; and from then on, how long such a node may leave a claim unanswered before its cell
 * is passed over.
 */
const NODES_MS = 10_000;
const ANSWER_MS = 3_000;

/** What the ground needs of the network. */
type GroundNet = Pick<HostingNet, 'nodes' | 'claim' | 'release' | 'setPose' | 'on'>;

/** What the ground tells of, as it happens. `HostingEvents` describes both. */
export interface GroundEvents {
  placed(...given: HostingEvents['placed']): void;
  claimRefused(...given: HostingEvents['claimRefused']): void;
}

/** A search for ground: from its begin, and through every claim that is made of it, until one is granted. */
interface Search {
  /** The point to be near to. */
  near: [x: number, z: number];

  /** Where the block stood before, if it stood anywhere, and why it cannot stand there. */
  from: Box | undefined;
  why: 'taken' | 'size' | 'silent';

  /** Since when the host has been signed in to a node, and since when it has stood where it stands, in milliseconds on the world's clock. */
  since: number;
  lookedFrom: number;

  /** When ground was claimed, while that claim is not answered. */
  askedAt: number | undefined;

  /** Boxes that were refused as taken, and whole cells whose node does not answer. */
  refused: Box[];
  silent: Box[];
}

/**
 * The ground of the one block a host has. Once it has begun it does the following.
 *
 *   * It claims the box it was given. A refusal that can pass (`taken`, `identity-hosting`) is answered by
 *     claiming again `claimRetryMs` later; any other is reported and left at that.
 *   * A host that was given `place` finds the box itself. It stands at the wanted point, waits until the
 *     nodes had time to tell of the blocks around it (`LOOK_MS`, and `NODES_MS` for a node that is not
 *     there), and claims the nearest ground that is free as far as it has heard (`bestCorner`). Ground that
 *     lies beyond its view it first goes to and looks around. What it heard is a hint; the node's answer
 *     settles it: ground refused as `taken` is remembered as that, and after another look the next best is
 *     claimed. So of hosts that want the same ground at once one gets it and the others move on. A box it
 *     stood in before is claimed at once, without a look. Ground lost while the host runs, because somebody
 *     was faster after the node had gone, begins another search from there. `placed` says where it ended.
 *   * Every tick it hands the network the pose of its figure, which stands still, so that the pose's time moves.
 */
export class OwnGround {
  readonly #net: GroundNet;

  /** What the host was told: see `HostingOptions`. */
  readonly #place: Placing | undefined;
  readonly #maxVisitors: number;
  readonly #claimRetryMs: number;

  /** The world's clock in whole milliseconds. */
  readonly #now: () => number;

  /** Who is told of what happens. */
  readonly #tell: GroundEvents;

  /** The pose handed to the network every tick. */
  readonly #pose = new Float32Array(POSE_FLOATS);

  /** What takes this part's listeners off the network. */
  #offs: (() => void)[] = [];

  /** The box that is claimed, or was last. Undefined while a host that finds its own ground has chosen none. */
  #box: Box | undefined;

  /** The width, the depth and the height of every box this host claims. */
  readonly #size: [width: number, depth: number, height: number];

  /** The search for ground that is on, and the blocks of others by their hosts, as far as this host has heard. */
  #search: Search | undefined;
  readonly #heard = new Map<string, Box>();

  /** Where the block stands and how it came there, from a grant until the ground is lost. */
  #placed: Placed | undefined;

  /** Whether `begin` was called. */
  #begun = false;

  /** When a node last signed the host in, in milliseconds on the world's clock. */
  #readyAt = 0;

  /** Whether the claim is granted at this moment, and why it stands refused if it does. */
  #live = false;
  #refused: string | undefined;

  /** When to claim again, in milliseconds on the world's clock. Undefined while no claim is to be made. */
  #claimDue: number | undefined;

  /**
   * Stands the figure where it begins, and says nothing to the network yet. It throws if the options hold
   * both a box and how to find one, or neither.
   */
  constructor(
    net: GroundNet,
    options: Pick<HostingOptions, 'box' | 'at' | 'place' | 'maxVisitors' | 'claimRetryMs'>,
    now: () => number,
    tell: GroundEvents,
  ) {
    const { box, at, place } = options;
    if ((box === undefined) === (place === undefined)) throw new Error('a host is given a box, or how to find one');
    this.#net = net;
    this.#place = place;
    this.#maxVisitors = options.maxVisitors;
    this.#claimRetryMs = options.claimRetryMs ?? 10_000;
    this.#now = now;
    this.#tell = tell;
    this.#pose[HEAD_ROTATION_W] = 1;
    if (place === undefined) {
      const [, , width, depth, height] = (this.#box = box!);
      this.#size = [width, depth, height];
      this.#stand(at ?? middleOf(box!));
    } else {
      this.#size = place.size;
      this.#stand(place.before ? middleOf(place.before) : place.near);
    }
  }

  /** Begins to listen to the network. Nothing is claimed before `begin`. */
  start(): void {
    const net = this.#net;
    this.#offs = [
      net.on('blockLive', () => {
        this.#live = true;
        this.#refused = undefined;
        this.#claimDue = undefined;
        this.#settle();
      }),
      net.on('blockSuspended', () => {
        this.#live = false;
      }),
      net.on('blockRefused', (_bounds, why) => this.#claimRefused(why)),
      net.on('nodeReady', () => void (this.#readyAt = this.#now())),
      net.on('blockSeen', (host, _owner, [x, z, width, depth, height]) => void this.#heard.set(host, [x, z, width, depth, height])),
      net.on('blockGone', (host) => {
        // While this host goes about to look, a block is also listed as gone because it is out of view now.
        const box = this.#heard.get(host);
        if (box && (!this.#search || inView(this.#standing, box))) this.#heard.delete(host);
      }),
    ];
  }

  /** Claims the box or begins to look for one. Called again it does nothing. Only for ground that was started. */
  begin(): void {
    if (this.#begun) return;
    this.#begun = true;
    const place = this.#place;
    if (place === undefined) return this.#claim(this.#box!);
    const { near, before } = place;
    const same = before !== undefined && this.#size.every((side, index) => side === before[index + 2]);
    this.#seek(before ? middleOf(before) : near, before, same ? 'taken' : 'size');
    if (same) this.#claim(before);
  }

  /** A tick's step: claims again if that is due, goes on with the search for ground, and hands on the pose. */
  update(): void {
    const now = this.#now();
    if (this.#claimDue !== undefined && now >= this.#claimDue) {
      this.#claimDue = undefined;
      this.#claim(this.#box!);
    }
    this.#findGround(now);
    this.#net.setPose(this.#pose);
  }

  /** Stops listening to the network and gives the block up. Only for ground that was started. */
  end(): void {
    for (const off of this.#offs) off();
    this.#offs = [];
    this.#claimDue = undefined;
    this.#net.release();
  }

  /**
   * The box the block is claimed with now, or was last. While a host still looks for ground it is one of
   * the block's size around where the host stands. So its width, depth and height are always the same.
   */
  get box(): Box {
    if (this.#box) return this.#box;
    const [width, depth, height] = this.#size;
    const [x, z] = this.#standing;
    return [Math.round(x - width / 2), Math.round(z - depth / 2), width, depth, height];
  }

  /** The block as `HostingStatus` shows it. */
  status(): HostingStatus['block'] {
    return {
      ...(this.#box === undefined ? {} : { box: this.#box }),
      maxVisitors: this.#maxVisitors,
      live: this.#live,
      ...(this.#refused === undefined ? {} : { refused: this.#refused }),
      ...(this.#placed === undefined ? {} : { placed: this.#placed }),
    };
  }

  /** The boxes of other blocks that this host has heard of, near where it stands. */
  neighbours(): Box[] {
    return [...this.#heard.values()];
  }

  /** Where the host's figure stands. */
  get #standing(): [x: number, z: number] {
    return [this.#pose[0], this.#pose[2]];
  }

  /** Stands the host's figure at a place, from the next pose on. */
  #stand([x, z]: [x: number, z: number]): void {
    this.#pose.set([x, 0, z]);
    this.#pose.set([x, HEAD_HEIGHT, z], HEAD_POSITION);
  }

  /** Claims a box, in place of whatever was claimed. */
  #claim(box: Box): void {
    this.#box = box;
    if (this.#search) this.#search.askedAt = this.#now();
    this.#net.claim(box, this.#maxVisitors);
  }

  /** Begins to look for ground near a point. `from` is where the block stood, and `why` is why it has to move if it cannot stand there. */
  #seek(near: [x: number, z: number], from: Box | undefined, why: Search['why']): void {
    const now = this.#now();
    this.#search = { near, from, why, since: now, lookedFrom: now, askedAt: undefined, refused: [], silent: [] };
  }

  /** The claim is granted: ends the search, and says where the block stands if it did not stand there before. */
  #settle(): void {
    const search = this.#search;
    const box = this.#box!;
    this.#search = undefined;
    if (this.#placed) return;
    if (!this.#place) this.#placed = { box, how: 'given' };
    else {
      const from = search?.from;
      if (!from) this.#placed = { box, how: 'new' };
      else if (from.every((number, index) => number === box[index])) this.#placed = { box, how: 'back' };
      else this.#placed = { box, how: 'moved', from, why: search.why };
      this.#stand(middleOf(box));
      // Nobody tells when a block out of view from here goes.
      for (const [host, other] of this.#heard) if (!inView(this.#standing, other)) this.#heard.delete(host);
    }
    this.#tell.placed(this.#placed);
  }

  /** The claim was refused: claims again later, looks for other ground, or leaves it at that. */
  #claimRefused(why: string): void {
    this.#live = false;
    this.#refused = why;
    this.#claimDue = undefined;
    let retryMs: number | undefined;
    if (why === 'taken' && this.#place) {
      const box = this.#box!;
      if (!this.#search) this.#seek(middleOf(box), box, 'taken');
      this.#placed = undefined;
      const search = this.#search!;
      search.refused.push(box);
      search.askedAt = undefined;
      // The node tells of the block that is there, if it has not yet.
      search.lookedFrom = this.#now();
      retryMs = LOOK_MS;
    } else if (PASSING.includes(why)) {
      retryMs = this.#claimRetryMs;
      this.#claimDue = this.#now() + retryMs;
    } else {
      this.#search = undefined;
      this.#placed = undefined;
    }
    this.#tell.claimRefused(why, retryMs);
  }

  /** A step of the search for ground, if one is on: waits for what is to be waited for, and then claims the best ground or goes to look at it. */
  #findGround(now: number): void {
    const search = this.#search;
    if (!search || this.#claimDue !== undefined) return;
    const nodes = this.#net.nodes();
    const ready = nodes.filter((node) => node.ready).length;
    if (ready === 0) return void (search.since = now);
    // A node that is on its way is waited for, and one that is down is not waited for for ever.
    const missing = ready < nodes.length;
    if (missing && now - search.since < NODES_MS) return;
    if (search.askedAt !== undefined) {
      if (!missing || now - Math.max(search.askedAt, this.#readyAt) < ANSWER_MS) return;
      // Which node decides over which cell is not known here, only that this cell's does not answer.
      const box = this.#box!;
      search.silent.push(wholeCell(box));
      if (search.from?.every((number, index) => number === box[index])) search.why = 'silent';
      search.askedAt = undefined;
    }
    if (now - Math.max(search.lookedFrom, this.#readyAt) < LOOK_MS) return;

    const heard = this.neighbours();
    // Refused ground counts as a block of its own only until the block that is in its way was heard of.
    search.refused = search.refused.filter((box) => heard.every((other) => clearOf(box, other)));
    const [width, depth, height] = this.#size;
    const [x, z] = bestCorner([width, depth], search.near, [...heard, ...search.refused, ...search.silent]);
    const box: Box = [x, z, width, depth, height];
    if (inView(this.#standing, box)) return this.#claim(box);
    this.#stand(middleOf(box));
    search.lookedFrom = now;
  }
}
