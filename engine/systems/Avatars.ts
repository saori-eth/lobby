// The other people: one avatar per joined peer, moved by the poses that peer sends.
//
// A pose says where the person stands and where their head and (if tracked) hands are, all in
// the world. This file smooths those over time (../lib/pose-interpolation.ts) and hands them to the
// avatar (avatar/avatar.ts), which works out the rest of the body.
//
// Everybody has the same body, the base humanoid (avatar/base.ts), in a colour taken from their
// identity, so that people can be told apart and the same person looks the same to everyone.

import * as THREE from 'three';
import { animations } from '../avatar/animations';
import { Avatar, type Drive, type Tracked } from '../avatar/avatar';
import type { Blocks } from './Blocks';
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

  constructor(peer: string, identity: string) {
    this.avatar = new Avatar(identityTint(identity), (parseInt(peer.slice(0, 6), 16) || 0) / 1000);
    this.avatar.object.name = `avatar ${peer}`;
  }

  /** A pose arrived. `time` and `interval` are the sender's, in milliseconds; `now` is in seconds. */
  pose(pose: Float32Array, time: number, interval: number, now: number): void {
    this.interpolation.push(pose, time / 1000, interval / 1000, now);
  }

  update(now: number, delta: number, blocks: Blocks): void {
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
    this.avatar.drive(this.drive, delta, !blocks.at(this.position));
  }
}

/** An avatar for `World.keep` (see ./Graphics): nobody's, never shown and never disposed of. */
export function spareAvatar(): THREE.Object3D {
  return new Avatar(0, 0).object;
}

export interface Avatars {
  join(peer: string, identity: string): void;
  /** `time` and `interval` are the sender's: its clock at that pose and how often it sends, in milliseconds. */
  pose(peer: string, pose: Float32Array, time: number, interval: number): void;
  leave(peer: string): void;
  /** Has a peer's avatar play one of the named animations over what it is doing, for some seconds. */
  play(peer: string, animation: string, seconds?: number): void;
  /** Call once a frame with the frame's time, in seconds on the `performance.now()` clock, and its length. */
  update(now: number, delta: number): void;
  /** How many avatars there are. */
  count(): number;
  /** Poses taken since the last call. */
  takePoseCount(): number;
}

export function createAvatars(scene: THREE.Scene, blocks: Blocks): Avatars {
  const people = new Map<string, Person>();
  let poses = 0;

  function leave(peer: string): void {
    const person = people.get(peer);
    if (!person) return;
    people.delete(peer);
    scene.remove(person.avatar.object);
    person.avatar.dispose();
  }

  return {
    join(peer, identity) {
      leave(peer);
      const person = new Person(peer, identity);
      people.set(peer, person);
      scene.add(person.avatar.object);
    },
    pose(peer, pose, time, interval) {
      poses += 1;
      people.get(peer)?.pose(pose, time, interval, performance.now() / 1000);
    },
    leave,
    play(peer, animation, seconds = 3) {
      const found = animations[animation];
      if (found) people.get(peer)?.avatar.play(found, seconds);
    },
    update(now, delta) {
      for (const person of people.values()) person.update(now, delta, blocks);
    },
    count: () => people.size,
    takePoseCount() {
      const taken = poses;
      poses = 0;
      return taken;
    },
  };
}
