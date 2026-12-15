// The other people: one avatar per joined peer, moved by the poses that peer sends.
//
// A pose says where the person stands and where their head and (if tracked) hands are, all in
// the world. This file smooths those over time (../lib/pose-interpolation.ts) and hands them to the
// avatar (../avatar/avatar.ts), which works out the rest of the body.
//
// Everybody has the same body (the small ghost of ../avatar/ghost.ts, or the base humanoid of
// ../avatar/base.ts in a page opened with ?avatar=humanoid), in a colour taken from their identity, so
// that people can be told apart and the same person looks the same to everyone.
//
// People hang in the world's scene, but for those the visitor is in a block with: a block's inside is a
// scene of its own (./Interiors), and they are put into that for as long as the visitor is in it (`gather`).

import * as THREE from 'three';
import { animations } from '../avatar/animations';
import { Avatar, type Drive, type Tracked } from '../avatar/avatar';
import { System } from '../core/System';
import type { World } from '../core/World';
import type { BlockInfo } from './Blocks';
import { PoseInterpolation } from '../lib/pose-interpolation';
import { identityTint } from '../lib/tint';

const scratchPosition = new THREE.Vector3();
const scratchRotation = new THREE.Quaternion();

/** Reads the transform at index `at` of two poses (a position, then a rotation) part of the way between them. */
function between(out: Tracked, from: Float32Array, to: Float32Array, at: number, alpha: number): Tracked {
  out.position.fromArray(from, at).lerp(scratchPosition.fromArray(to, at), alpha);
  out.rotation.fromArray(from, at + 3).slerp(scratchRotation.fromArray(to, at + 3), alpha).normalize();
  return out;
}

const tracked = (): Tracked => ({ position: new THREE.Vector3(), rotation: new THREE.Quaternion() });

class Person {
  readonly avatar: Avatar;
  private readonly interpolation = new PoseInterpolation();
  private readonly position = new THREE.Vector3();
  private readonly head = tracked();
  private readonly left = tracked();
  private readonly right = tracked();
  private readonly drive: Drive = { position: this.position, head: this.head, left: null, right: null };
  /** Whether `drive` holds a pose: false until the first pose of this person was drawn from. */
  private posed = false;

  constructor(peer: string, identity: string) {
    this.avatar = new Avatar(identityTint(identity), (parseInt(peer.slice(0, 6), 16) || 0) / 1000);
    this.avatar.object.name = `avatar ${peer}`;
  }

  /** A pose arrived. `time` and `interval` are the sender's, in milliseconds; `now` is in seconds. */
  pose(pose: Float32Array, time: number, interval: number, now: number): void {
    this.interpolation.push(pose, time / 1000, interval / 1000, now);
  }

  update(now: number, delta: number, blocks: World['blocks']): void {
    const drawn = this.interpolation.sample(now);
    if (!drawn) return;
    const { from, to, alpha } = drawn;
    this.position.fromArray(from, 0).lerp(scratchPosition.fromArray(to, 0), alpha);
    between(this.head, from, to, 6, alpha);
    // A hand is used while the nearer pose tracks it, and moves between the two only if both do.
    const nearer = alpha < 0.5 ? from : to;
    const hand = (out: Tracked, at: number): Tracked | null => {
      if (nearer[at] === 0) return null;
      const both = from[at] !== 0 && to[at] !== 0;
      return between(out, both ? from : nearer, both ? to : nearer, at + 1, alpha);
    };
    this.drive.left = hand(this.left, 13);
    this.drive.right = hand(this.right, 21);
    this.posed = true;
    this.avatar.drive(this.drive, delta, !blocks.at(this.position));
  }

  /** Hangs the avatar under `parent`, and has it drawn as that asks: as on the street, or as inside a block. */
  hang(parent: THREE.Object3D, where: 'street' | 'inside'): void {
    if (this.avatar.object.parent === parent) return;
    this.avatar.stand(where);
    parent.add(this.avatar.object);
  }

  /** What the avatar was last driven with, in the world: the very values it is drawn from. Null until a pose has arrived and a tick has drawn from it. */
  drawn(): Readonly<Drive> | null {
    return this.posed ? this.drive : null;
  }
}

/**
 * An avatar that is nobody's, to have the renderer build what people are drawn with before anybody comes:
 * for `Graphics.keep` (see ./Graphics), never shown and never disposed of, and for the interior of each
 * block (see ./Interiors).
 */
export function spareAvatar(where: 'street' | 'inside'): Avatar {
  const spare = new Avatar(0, 0);
  spare.stand(where);
  return spare;
}

/**
 * The other people as a system. It hears from the network who joins, what pose they send and who
 * leaves, and every tick's `lateUpdate` moves each avatar to where its person was a moment ago, on the
 * clock of `world.time`.
 */
export class Avatars extends System {
  /** Everybody who has joined and not left, by peer. */
  readonly #people = new Map<string, Person>();

  /** Poses taken since `takePoseCount` was last called. */
  #poses = 0;

  /** What the people inside the visitor's block hang under, while the visitor is in one. */
  #inside: THREE.Object3D | null = null;

  /** Hands the renderer a spare avatar, so that nobody's arrival costs a long frame (see `Graphics.keep`). */
  init(): void {
    this.world.graphics.keep(spareAvatar('street').object);
  }

  /** Begins to listen to the network for who joins, what pose they send and who leaves. */
  start(): void {
    const { network } = this.world;
    network.on('peerJoined', (peer, identity) => this.join(peer, identity));
    network.on('peerPose', (peer, pose, time, interval) => this.pose(peer, pose, time, interval));
    network.on('peerLeft', (peer) => this.leave(peer));
  }

  /** A peer joined: its avatar is put in the scene as `avatar <peer>`, in the colour of `identity`. One there already for that peer is replaced. */
  join(peer: string, identity: string): void {
    this.leave(peer);
    const person = new Person(peer, identity);
    this.#people.set(peer, person);
    this.world.graphics.scene.add(person.avatar.object);
  }

  /** `time` and `interval` are the sender's: its clock at that pose and how often it sends, in milliseconds. */
  pose(peer: string, pose: Float32Array, time: number, interval: number): void {
    this.#poses += 1;
    this.#people.get(peer)?.pose(pose, time, interval, performance.now() / 1000);
  }

  /** A peer left: its avatar is taken out of the scene and what the renderer made for it is given up. */
  leave(peer: string): void {
    const person = this.#people.get(peer);
    if (!person) return;
    this.#people.delete(peer);
    person.avatar.object.removeFromParent();
    person.avatar.dispose();
  }

  /** Has a peer's avatar play one of the named animations over what it is doing, for some seconds: three if it is not said how many. */
  play(peer: string, animation: string, seconds = 3): void {
    const found = animations[animation];
    if (found) this.#people.get(peer)?.avatar.play(found, seconds);
  }

  /**
   * Where the person at `peer` is drawn in this tick: where they stand, and where their head and their
   * hands are (a hand that is not tracked is null), all in the world. These are the smoothed values the
   * avatar itself is driven with, as of this tick's `lateUpdate`, and not the pose as it last arrived.
   * Null for a peer that has not joined, or has left, or has sent no pose that was drawn from yet. What
   * is given is the avatar's own and is written over in the next tick: read it and keep nothing of it.
   */
  drawn(peer: string): Readonly<Drive> | null {
    return this.#people.get(peer)?.drawn() ?? null;
  }

  /** How many avatars there are. */
  count(): number {
    return this.#people.size;
  }

  /** Poses taken since the last call. */
  takePoseCount(): number {
    const taken = this.#poses;
    this.#poses = 0;
    return taken;
  }

  /**
   * Says what this tick's picture is of: the inside of a block, or null, the world. Whoever is drawn at a
   * place in the block's box is put under `people` of its scene, and everybody else in the world's scene,
   * so nobody is ever in two of them or in none. Those of them the block's program knows (`Programs.knows`)
   * are put under `known`, a part of `people` that the program can hide. The block's own host stays in the
   * world's: it is the machine that serves the block, stands in the box for as long as the block does, and
   * is nobody inside to the program either. It is called in every tick after `lateUpdate` and before the
   * picture.
   */
  gather(inside: { block: BlockInfo; people: THREE.Object3D; known: THREE.Object3D } | null): void {
    const { blocks, graphics, programs } = this.world;
    this.#inside = inside?.people ?? null;
    if (inside) inside.people.position.set(-(inside.block.min.x + inside.block.size.x / 2), 0, -(inside.block.min.z + inside.block.size.z / 2));
    for (const [peer, person] of this.#people) {
      const drawn = inside && peer !== inside.block.host && person.drawn();
      if (drawn && blocks.at(drawn.position)?.host === inside.block.host) person.hang(programs.knows(inside.block.host, peer) ? inside.known : inside.people, 'inside');
      else person.hang(graphics.scene, 'street');
    }
  }

  /**
   * Moves every avatar on by one tick: to where its person was a moment before `world.time`, which is in
   * seconds on the `performance.now()` clock, the clock `pose` notes arrivals on.
   */
  lateUpdate(delta: number): void {
    const { time, blocks } = this.world;
    // An avatar is driven by places in the world: `gather` takes them to the block's frame again.
    this.#inside?.position.setScalar(0);
    for (const person of this.#people.values()) person.update(time, delta, blocks);
  }
}

declare module '../core/World' {
  interface Systems {
    avatars: Avatars;
  }
}
