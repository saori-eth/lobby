// Who and what is nearby: the person at this page, the other people, the blocks and their programs. Each is an
// entity with a file of its own in ../entities, which keeps all that is known of that one. This makes the people
// and the blocks, changes them and takes them away as the network says, and calls them in a tick.
//
// A program is here to be found beside its block, but the network knows nothing of it: ./ClientPrograms, which
// decides what of a program runs, makes it and takes it away, and it has no work of its own in a tick.
//
// A block's host is also a person, with the same key, and its program has that key too: so each kind has a map.

import { System } from './System';
import type { WorldOptions } from '../World';
import type { FarPerson, Visits } from './Network';
import { Block, spareBlock } from '../entities/Block';
import { PlayerLocal } from '../entities/PlayerLocal';
import { PlayerRemote } from '../entities/PlayerRemote';
import { PlayerFar } from '../entities/PlayerFar';
import type { Program } from '../entities/Program';
import { spareAvatar } from '../extras/avatar/Avatar';
import type { Start } from '../extras/world/parseStart';

/** What `ClientEntities` emits. */
export interface EntitiesEvents {
  /**
   * The box of the block `host` hosts was put up, moved, changed or taken away: whatever stands in that
   * box is to be placed again. It is emitted at the end of `blockSeen` and of `blockGone`, so `blocks` and
   * `blockAt` already answer with what the node says now.
   */
  placed: [host: string];
}

/** How near a linked person has to be to one of the people out to the view distance to be taken for them, in metres. */
const SAME_M = 2;

/**
 * The entities as a system. It hears from the network who this is, who joins, what pose they send and who
 * leaves, which blocks a node lists and where this client's visits stand. In a tick it calls the entities one
 * after the other, the person at this page first: what the network reports is heard from inside their
 * `lateUpdate`, so the others are moved by what has come in until now.
 */
export class ClientEntities extends System<EntitiesEvents> {
  /** The person at this page, from `init` on. */
  player!: PlayerLocal;

  /** Everybody else who has joined and not left, by peer. */
  readonly people = new Map<string, PlayerRemote>();

  /** The people out to the view distance whom a node tells of and who are no peers here, by the node's number. */
  readonly far = new Map<number, PlayerFar>();

  /** Every block a node lists, by its host, each as it stands now. */
  readonly blocks = new Map<string, Block>();

  /** The program of every host of which a version is whole or an interior is held, by that host. ./ClientPrograms alone puts them here and takes them out. */
  readonly programs = new Map<string, Program>();

  /** Poses taken since `takePoseCount` was last called. */
  #poses = 0;

  /**
   * Puts the person at this page where they start, and hands the renderer a spare avatar and a spare box, so that
   * nobody's arrival and no block's costs a long frame (see `ClientStage.keep`).
   */
  init({ start }: WorldOptions): void {
    this.player = new PlayerLocal(this.world, start);
    this.world.stage.keep(spareAvatar('street').object, spareBlock(this.world));
  }

  /** Begins to listen to the network. */
  start(): void {
    const { network } = this.world;
    network.on('ready', (identity) => this.player.identify(identity));
    network.on('peerJoined', (peer, identity) => this.peerJoined(peer, identity));
    network.on('peerPose', (peer, pose, time, interval) => this.peerPose(peer, pose, time, interval));
    network.on('peerLeft', (peer) => this.peerLeft(peer));
    network.on('crowd', (whole, people) => this.crowd(whole, people));
    network.on('blockSeen', (host, owner, bounds) => this.blockSeen(host, owner, bounds));
    network.on('blockGone', (host) => this.blockGone(host));
    network.on('visitsChanged', (visits) => this.visitsChanged(visits));
  }

  /** A peer joined. Somebody there already for that peer is replaced. */
  peerJoined(peer: string, identity: string): void {
    this.peerLeft(peer);
    this.people.set(peer, new PlayerRemote(this.world, peer, identity));
  }

  /** `time` and `interval` are the sender's: its clock at that pose and how often it sends, in milliseconds. */
  peerPose(peer: string, pose: Float32Array, time: number, interval: number): void {
    this.#poses += 1;
    this.people.get(peer)?.pose(pose, time, interval);
  }

  /** A peer left. */
  peerLeft(peer: string): void {
    const person = this.people.get(peer);
    if (!person) return;
    this.people.delete(peer);
    person.destroy();
  }

  /**
   * A node told of the people out to the view distance. If `whole`, these are all of them and whoever else was
   * told of is gone; else the others stay as they were.
   */
  crowd(whole: boolean, people: readonly FarPerson[]): void {
    const told = new Set<number>();
    for (const { id, position, velocity, hue } of people) {
      told.add(id);
      let person = this.far.get(id);
      if (!person) this.far.set(id, (person = new PlayerFar(this.world, id, hue)));
      person.tell(position, velocity);
    }
    if (!whole) return;
    for (const [id, person] of this.far) {
      if (told.has(id)) continue;
      this.far.delete(id);
      person.destroy();
    }
  }

  /** Whether somebody linked is seen where `person` is drawn: they are the same, most likely, and are drawn once. */
  #linkedAt(person: PlayerFar): boolean {
    const at = person.position;
    if (!at) return false;
    for (const other of this.people.values()) {
      const drawn = !other.held && other.drawn();
      if (drawn && Math.hypot(drawn.position.x - at.x, drawn.position.z - at.z) < SAME_M) return true;
    }
    return false;
  }

  /** A node listed a block, new or changed. `bounds` is the six numbers packages/network/client-web describes. Emits `placed`. */
  blockSeen(host: string, owner: string, bounds: Int32Array): void {
    const known = this.blocks.get(host);
    if (!known) this.blocks.set(host, new Block(this.world, host, owner, bounds));
    else {
      // A block whose owner changed is listed as a new one is, after the others.
      if (known.owner !== owner) {
        this.blocks.delete(host);
        this.blocks.set(host, known);
      }
      known.change(owner, bounds);
    }
    this.emit('placed', host);
  }

  /** No node lists the block `host` hosts any more. Emits `placed`, also for a host no block was known of. */
  blockGone(host: string): void {
    const block = this.blocks.get(host);
    this.blocks.delete(host);
    block?.destroy();
    this.emit('placed', host);
  }

  /** Where each of this client's visits stands now, by host. A block that is not among them is not visited. */
  visitsChanged(visits: Visits): void {
    for (const block of this.blocks.values()) block.visit = visits.get(block.host);
  }

  /** The block whose box holds this point, if any. Boxes never overlap. */
  blockAt(position: { x: number; y: number; z: number }): Block | null {
    for (const block of this.blocks.values()) {
      const insideX = position.x >= block.min.x && position.x < block.min.x + block.size.x;
      const insideZ = position.z >= block.min.z && position.z < block.min.z + block.size.z;
      if (insideX && insideZ && position.y >= 0 && position.y < block.size.y) return block;
    }
    return null;
  }

  /**
   * Whether this is the figure of a block's host whose person is here as themselves too, at this page or at another
   * one nearby, as somebody is who stands by their own block. It is then not drawn: it would be the same person
   * twice, and the other one is them.
   */
  doubled({ id, identity }: PlayerRemote): boolean {
    if (!this.blocks.has(id)) return false;
    if (identity === this.world.network.identity) return true;
    for (const other of this.people.values()) if (other.identity === identity && !this.blocks.has(other.id)) return true;
    return false;
  }

  /** Poses taken since the last call. */
  takePoseCount(): number {
    const taken = this.#poses;
    this.#poses = 0;
    return taken;
  }

  update(delta: number): void {
    this.player.update(delta);
  }

  postUpdate(delta: number): void {
    this.player.postUpdate(delta);
  }

  lateUpdate(delta: number): void {
    this.player.lateUpdate();
    for (const person of this.people.values()) person.lateUpdate(delta);
    for (const person of this.far.values()) person.lateUpdate(delta, this.#linkedAt(person));
    for (const block of this.blocks.values()) block.lateUpdate(delta);
  }

  postLateUpdate(delta: number): void {
    this.player.postLateUpdate(delta);
  }
}

declare module '../World' {
  interface Systems {
    entities: ClientEntities;
  }
  interface WorldOptions {
    /** Where the person starts and which way they look. Left out, they start at 0,0 and look along -Z. */
    start?: Start;
  }
}
