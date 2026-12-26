// Whom the person follows, who follows them, and where those of them are who follow each other.
//
// A follow is a record of the account (`ws.lobby.follow` in ../extras/nostr/nostr), one for each person, which says `on` or
// `off`. The relays give the person's own, those of others that name them (their followers), and the records of the
// devices of everybody in either list. The world identities of the devices of those the person follows go to the nodes
// (`Network.setFollowing`), and a node says where somebody is when each follows the other (`friendSeen`). So nobody is
// found by anybody they do not follow, and whoever turns `findable` off is found by nobody.
//
// A follow is public, and so is the record that says which identity is whose: anybody can read who follows whom, and
// which device of the world is somebody's. The tablet says so.

import { System } from './System';
import type { Known } from './ClientAccount';
import { CELL_SIZE } from '../extras/world/grid';
import {
  type NostrEvent, APP_KIND, DEVICE, FOLLOW, MOVED, PROFILE_KIND, followDraft, readDevice, readFollow, readMoved, readProfileName,
} from '../extras/nostr/nostr';

/** The most people one follows, as the protocol takes them (`MAX_FOLLOWING`), and the most followers that are kept. */
export const MOST_FOLLOWED = 1000;
const MOST_FOLLOWERS = 5000;
/** The most of the followers whose names are asked for. */
const NAMED_FOLLOWERS = 500;

/** Somebody the person follows or is followed by. */
export interface Person {
  pubkey: string;
  /** What they call themselves, or '' while that is not known. */
  name: string;
  following: boolean;
  follower: boolean;
  /** Where they are, while they are signed in and each follows the other. */
  friend?: { peer: string; cell: { x: number; z: number } };
}

export interface FollowsEvents {
  /** Something about the people changed: `people()` says how it stands now. */
  changed: [];
}

export class ClientFollows extends System<FollowsEvents> {
  /** The newest record of each follow of the person's, by whom it names. */
  readonly #mine = new Map<string, NostrEvent>();
  /** Who follows the person or did, by key: when they last said so, and what. */
  readonly #followers = new Map<string, { at: number; on: boolean }>();
  /** The newest record of each device, by its identity. */
  readonly #devices = new Map<string, NostrEvent>();
  /** Names from profiles, for people with no record of a device. */
  readonly #profiles = new Map<string, string>();
  /** Friends a node told of, by peer: their identity and cell. */
  readonly #friends = new Map<string, { identity: string; cell: { x: number; z: number } }>();
  #findable = true;
  #told = '';
  #watched = '';

  start(): void {
    const { account, network } = this.world;
    this.#findable = localStorage.getItem('lobby.findable') !== 'no';
    account.heard = (event) => this.#heard(event);
    // A page has one account for as long as it is open, so what was heard before a new name still holds.
    account.on('changed', () => {
      for (const event of account.kept()) this.#heard(event);
      this.#refresh();
    });
    // Whom one meets says who they are with a record of a device, which is as good as one from a relay.
    account.on('known', (peer) => {
      const known = account.known(peer);
      if (known) this.#heard(known.event);
      // A name that somebody else goes by too is shown with the start of its key, on both of them.
      for (const other of this.world.entities.people.keys()) this.#name(other);
    });
    this.on('changed', () => {
      for (const peer of this.world.entities.people.keys()) this.#name(peer);
    });
    network.on('friendSeen', (peer, identity, cell) => {
      this.#friends.set(peer, { identity, cell: { x: cell[0], z: cell[1] } });
      this.emit('changed');
    });
    network.on('friendGone', (peer) => {
      if (this.#friends.delete(peer)) this.emit('changed');
    });
  }

  /** Whether those who follow each other with the person may find them, and they them. */
  get findable(): boolean {
    return this.#findable;
  }

  set findable(on: boolean) {
    this.#findable = on;
    try {
      localStorage.setItem('lobby.findable', on ? 'yes' : 'no');
    } catch {
      // For this page alone.
    }
    this.#tell();
    this.emit('changed');
  }

  isFollowing(pubkey: string): boolean {
    const event = this.#mine.get(pubkey);
    return !!event && !!readFollow(event)?.on;
  }

  /** Follows or stops following somebody. Returns whether it was done: never for a guest, nor past `MOST_FOLLOWED`. */
  follow(pubkey: string, on = true): boolean {
    const { account } = this.world;
    const me = account.me;
    if (!me || pubkey === me.pubkey || this.isFollowing(pubkey) === on) return false;
    if (on && this.#following().length >= MOST_FOLLOWED) return false;
    const before = this.#mine.get(pubkey);
    const now = Math.floor(Date.now() / 1000);
    const event = account.sign(followDraft(pubkey, on, Math.max(now, (before?.created_at ?? 0) + 1)));
    account.publish(event);
    this.#heard(event);
    return true;
  }

  /** Everybody the person follows or is followed by, those who are friends nearby first, then by name. */
  people(): Person[] {
    const keys = new Set([...this.#following(), ...this.#followerKeys()]);
    const places = new Map<string, Person['friend']>();
    for (const [peer, { identity, cell }] of this.#friends) {
      const owner = this.#ownerOf(identity);
      if (owner) places.set(owner, { peer, cell });
    }
    return [...keys].map((pubkey) => ({
      pubkey,
      name: this.nameOf(pubkey),
      following: this.isFollowing(pubkey),
      follower: !!this.#followers.get(pubkey)?.on,
      friend: places.get(pubkey),
    })).sort((a, b) => Number(!!b.friend) - Number(!!a.friend) || a.name.localeCompare(b.name) || a.pubkey.localeCompare(b.pubkey));
  }

  /** What somebody calls themselves, as far as it is known. */
  nameOf(pubkey: string): string {
    let newest: NostrEvent | undefined;
    for (const event of this.#devices.values()) {
      if (event.pubkey === pubkey && (!newest || event.created_at > newest.created_at)) newest = event;
    }
    return (newest && readDevice(newest)?.name) || this.#profiles.get(pubkey) || '';
  }

  /**
   * Where to stand to see a friend: by them, if they are on the street nearby, and else in the middle of the edge
   * of their cell that faces the person, which is open ground. Undefined for somebody who is no friend.
   */
  placeOf(pubkey: string): { x: number; z: number; yaw: number } | undefined {
    const friend = this.people().find((person) => person.pubkey === pubkey)?.friend;
    if (!friend) return undefined;
    const { entities } = this.world;
    const me = entities.player.body.position;
    const drawn = entities.people.get(friend.peer)?.drawn();
    // Where they are drawn, if that is in the cell the node says they are in: a page goes on drawing somebody where they
    // were for a moment after they went far away.
    const inCell = drawn && Math.floor(drawn.position.x / CELL_SIZE) === friend.cell.x && Math.floor(drawn.position.z / CELL_SIZE) === friend.cell.z;
    const near = inCell && !entities.blockAt(drawn.position) ? drawn.position : undefined;
    let x: number, z: number, toX: number, toZ: number;
    if (near) {
      const away = Math.hypot(me.x - near.x, me.z - near.z) || 1;
      x = near.x + ((me.x - near.x) / away) * 2.5;
      z = near.z + ((me.z - near.z) / away) * 2.5;
      [toX, toZ] = [near.x, near.z];
    } else {
      const [left, top] = [friend.cell.x * CELL_SIZE, friend.cell.z * CELL_SIZE];
      const [middleX, middleZ] = [left + CELL_SIZE / 2, top + CELL_SIZE / 2];
      const [dx, dz] = [me.x - middleX, me.z - middleZ];
      if (Math.abs(dx) > Math.abs(dz)) [x, z] = [dx > 0 ? left + CELL_SIZE : left, middleZ];
      else [x, z] = [middleX, dz > 0 ? top + CELL_SIZE : top];
      [toX, toZ] = [middleX, middleZ];
    }
    return { x, z, yaw: Math.atan2(-(toX - x), -(toZ - z)) };
  }

  /**
   * Writes over somebody's head who they say they are (`ClientAccount.shownName`), with a star if the person follows them.
   * The star goes by the whole key, so it tells apart two people who call themselves the same. A guest has no name there.
   */
  #name(peer: string): void {
    const person = this.world.entities.people.get(peer);
    const known = this.world.account.known(peer);
    if (!person) return;
    const name = known ? `${this.isFollowing(known.pubkey) ? '★ ' : ''}${this.world.account.shownName(peer)}` : '';
    if (person.name !== name) person.name = name;
  }

  /** Whose a device is: the key of the newest record that names it. */
  #ownerOf(identity: string): string | undefined {
    return this.#devices.get(identity)?.pubkey;
  }

  #followerKeys(): string[] {
    return [...this.#followers].filter(([, { on }]) => on).map(([pubkey]) => pubkey);
  }

  #following(): string[] {
    return [...this.#mine.values()].filter((event) => readFollow(event)?.on).map((event) => readFollow(event)!.pubkey);
  }

  /** A record from a relay, from this browser or from somebody met. */
  #heard(event: NostrEvent): void {
    const me = this.world.account.me;
    if (!me) return;
    if (event.kind === PROFILE_KIND) {
      const name = readProfileName(event);
      if (name) this.#profiles.set(event.pubkey, name);
      return this.emit('changed');
    }
    if (event.kind !== APP_KIND) return;
    const moved = readMoved(event);
    if (moved) {
      // An account of an older release goes on under another key: whoever followed it follows that one.
      if (this.follow(event.pubkey, false)) this.follow(moved);
      return;
    }
    const follow = readFollow(event);
    const device = readDevice(event);
    if (follow && event.pubkey === me.pubkey) {
      const before = this.#mine.get(follow.pubkey);
      if (before && before.created_at >= event.created_at) return;
      this.#mine.set(follow.pubkey, event);
    } else if (follow && follow.pubkey === me.pubkey) {
      const before = this.#followers.get(event.pubkey);
      if (before && before.at >= event.created_at) return;
      if (!before && this.#followers.size >= MOST_FOLLOWERS) return;
      this.#followers.set(event.pubkey, { at: event.created_at, on: follow.on });
    } else if (device) {
      const before = this.#devices.get(device.identity);
      if (before && before.created_at >= event.created_at) return;
      this.#devices.set(device.identity, event);
    } else return;
    this.#refresh();
  }

  /** Asks the relays for what is needed now, and tells the nodes whom to look for. */
  #refresh(): void {
    const { account } = this.world;
    const me = account.me;
    const relays = account.relays;
    if (me && relays) {
      const authors = [...new Set([...this.#following(), ...this.#followerKeys().slice(0, NAMED_FOLLOWERS)])].sort();
      const watched = me.pubkey + authors.join();
      if (watched !== this.#watched) {
        this.#watched = watched;
        relays.watch('followers', [{ kinds: [APP_KIND], '#p': [me.pubkey], '#t': [FOLLOW] }]);
        relays.watch('people', authors.length ? [
          { authors, kinds: [APP_KIND], '#t': [DEVICE, MOVED] },
          { authors, kinds: [PROFILE_KIND] },
        ] : null);
      }
    }
    this.#tell();
    this.emit('changed');
  }

  /** Gives the nodes the identities of the devices of everybody the person follows, unless they are not to be found. */
  #tell(): void {
    const following = new Set(this.#following());
    const identities = this.world.account.me && this.#findable
      ? [...this.#devices.values()].filter((event) => following.has(event.pubkey) && readDevice(event)).map((event) => readDevice(event)!.identity)
      : [];
    const told = identities.sort().join();
    if (told === this.#told) return;
    this.#told = told;
    this.world.network.setFollowing(identities);
  }

  /** For somebody nearby: what is known of them, for the list of people. */
  nearby(): { peer: string; known?: Known }[] {
    const { account, entities } = this.world;
    return [...entities.people.keys()].filter((peer) => !entities.blocks.has(peer)).map((peer) => ({ peer, known: account.known(peer) }));
  }
}

declare module '../World' {
  interface Systems {
    follows: ClientFollows;
  }
}
