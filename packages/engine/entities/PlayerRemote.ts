// Another person: somebody whose peer has joined, with their avatar, moved by the poses that peer sends.
//
// A pose says where the person stands and where their head and (if tracked) hands are, all in
// the world. This smooths those over time (../extras/avatar/PoseInterpolation.ts) and hands them to the
// avatar (../extras/avatar/Avatar.ts), which works out the rest of the body.
//
// ClientAvatars replaces the identity-colored default when the peer shares a drawing.

import * as THREE from 'three';
import { animations } from '../extras/avatar/AvatarAnimations';
import { Avatar, type Drive, type Tracked } from '../extras/avatar/Avatar';
import { Entity } from './Entity';
import type { World } from '../World';
import { Nametag } from '../nodes/Nametag';
import { Root } from '../nodes/Root';
import { PoseInterpolation, bend } from '../extras/avatar/PoseInterpolation';

/** How far over their eyes somebody's name is, in metres. */
const NAME_ABOVE = 0.42;

/**
 * Whether somebody goes too fast to be on foot, and so glides: they ride something this page was not told of, as
 * everybody does whose page is from before there were mounts.
 */
export const glides = (x: number, z: number): boolean => Math.hypot(x, z) > 7.5;

const scratchPosition = new THREE.Vector3();
const scratchRotation = new THREE.Quaternion();

/** Reads the transform at index `at` of two poses (a position, then a rotation) part of the way between them. */
function between(out: Tracked, from: Float32Array, to: Float32Array, at: number, alpha: number): Tracked {
  out.position.fromArray(from, at).lerp(scratchPosition.fromArray(to, at), alpha);
  out.rotation.fromArray(from, at + 3).slerp(scratchRotation.fromArray(to, at + 3), alpha).normalize();
  return out;
}

const tracked = (): Tracked => ({ position: new THREE.Vector3(), rotation: new THREE.Quaternion() });

/**
 * Another person, whose `id` is their peer. They are there from when the peer joins until it leaves or joins
 * again.
 */
export class PlayerRemote extends Entity {
  /** Who they are, in hex: their colour is taken from it. */
  readonly identity: string;

  /** Their avatar, named `avatar <peer>`. It hangs in the world's scene, or in a block's inside (`ClientStage.gather`). */
  readonly avatar: Avatar;
  /** What else stands with them: its origin is where they stand. It is in the world from their first pose on. */
  readonly root: Root;
  #nametag: Nametag | undefined;
  readonly #interpolation = new PoseInterpolation();
  readonly #position = new THREE.Vector3();
  readonly #head = tracked();
  readonly #left = tracked();
  readonly #right = tracked();
  readonly #drive: Drive = { position: this.#position, head: this.#head, left: null, right: null, velocity: new THREE.Vector3() };
  /** Whether `#drive` holds a pose: false until the first pose of this person was drawn from. */
  #posed = false;
  /** Whether they are kept out of the picture, with all that is over them, and whether they have been in one. Whatever asks where they are goes on as if they were in it (`drawn`). */
  held = false;
  seen = false;

  constructor(world: World, peer: string, identity: string) {
    super(world, peer);
    this.identity = identity;
    this.avatar = new Avatar(identity, (parseInt(peer.slice(-6), 16) || 0) / 1000, true);
    this.avatar.object.name = `avatar ${peer}`;
    world.stage.add(this.avatar.object);
    this.root = new Root(world, { active: false });
  }

  /** A pose arrived. `time` and `interval` are the sender's: its clock at that pose and how often it sends, in milliseconds. */
  pose(pose: Float32Array, time: number, interval: number): void {
    this.#interpolation.push(pose, time / 1000, interval / 1000, performance.now() / 1000);
  }

  /** Has them come into the picture only once it is known what they are to be seen on (../systems/ClientMounts), unless they are in it already. */
  hold(): void {
    if (this.seen) return;
    this.held = true;
    // They go on unseen as they are if nothing comes of it.
    this.avatar.floats = true;
  }

  /**
   * Moves the avatar on by one tick: to where its person was a moment before `world.time`, which is in
   * seconds on the `performance.now()` clock, the clock `pose` notes arrivals on.
   */
  lateUpdate(delta: number): void {
    const drawn = this.#interpolation.sample(this.world.time);
    if (!drawn) return;
    const { from, to, alpha, seconds } = drawn;
    this.#position.fromArray(from, 0).lerp(scratchPosition.fromArray(to, 0), alpha);
    between(this.#head, from, to, 6, alpha);
    // Whoever rides goes round a bend, where their poses are metres apart.
    const bent = this.avatar.mount && alpha > 0 && alpha < 1 ? bend(new THREE.Vector3(), from, to, alpha, seconds) : undefined;
    if (bent) {
      this.#position.add(bent);
      this.#head.position.add(bent);
    }
    // A hand is used while the nearer pose tracks it, and moves between the two only if both do.
    const nearer = alpha < 0.5 ? from : to;
    const hand = (out: Tracked, at: number): Tracked | null => {
      if (nearer[at] === 0) return null;
      const both = from[at] !== 0 && to[at] !== 0;
      return between(out, both ? from : nearer, both ? to : nearer, at + 1, alpha);
    };
    this.#drive.left = hand(this.#left, 13);
    this.#drive.right = hand(this.#right, 21);
    this.#drive.velocity!.fromArray(nearer, 3);
    if (bent) for (const one of [this.#drive.left, this.#drive.right]) one?.position.add(bent);
    this.#posed = true;
    this.root.position.copy(this.#position);
    if (this.#nametag) this.#nametag.position.y = this.#head.position.y - this.#position.y + NAME_ABOVE;
    this.root.active = !this.held;
    this.seen ||= !this.held;
    if (this.avatar.design && !this.world.crowd.needsPose(this.avatar, this.#drive)) {
      this.avatar.carry(this.#position, delta);
    } else {
      this.#drive.floor = this.world.physics?.under(this.#position);
      this.avatar.drive(this.#drive, delta, glides(nearer[3], nearer[5]));
    }
    this.avatar.object.visible = !this.held && !this.world.entities.doubled(this);
    if (this.avatar.mount) this.avatar.mount.object.visible = this.avatar.object.visible && this.avatar.where === 'street';
  }

  /** The name over their head: what they said they are, checked (../systems/ClientAccount), or none for a guest. */
  get name(): string {
    return this.#nametag?.label ?? '';
  }

  set name(name: string) {
    if (!name) {
      if (this.#nametag) this.root.remove(this.#nametag);
      this.#nametag = undefined;
    } else if (this.#nametag) this.#nametag.label = name;
    else this.root.add((this.#nametag = new Nametag({ label: name, active: !this.#speaking })));
  }

  #speaking = false;

  /** Whether what they said is over their head (../ui/ChatBox), which stands in place of their name meanwhile. */
  get speaking(): boolean {
    return this.#speaking;
  }

  set speaking(speaking: boolean) {
    this.#speaking = speaking;
    if (this.#nametag) this.#nametag.active = !speaking;
  }

  /** Has the avatar play one of the named animations over what it is doing, for some seconds: three if it is not said how many. */
  play(animation: string, seconds = 3): void {
    const found = animations[animation];
    if (found) this.avatar.play(found, seconds);
  }

  /**
   * Where this person is drawn in this tick: where they stand, and where their head and their
   * hands are (a hand that is not tracked is null), all in the world. These are the smoothed values the
   * avatar itself is driven with, as of this tick's `lateUpdate`, and not the pose as it last arrived.
   * Null until a pose has arrived and a tick has drawn from it. What is given is the avatar's own and is
   * written over in the next tick: read it and keep nothing of it.
   */
  drawn(): Readonly<Drive> | null {
    return this.#posed ? this.#drive : null;
  }

  /**
   * The moment at which this person is drawn in this tick, in milliseconds on their own clock, the one
   * their poses are stamped with. Whatever else they tell of themselves by that clock belongs to this
   * picture if it is of this moment. Undefined where `drawn` is null.
   */
  moment(): number | undefined {
    const { moment } = this.#interpolation;
    return moment === undefined ? undefined : moment * 1000;
  }

  /** Takes the avatar out of the world, or out of the block's inside it hangs in, and gives up what the renderer made for it. */
  destroy(): void {
    this.root.destroy();
    this.world.stage.remove(this.avatar.object);
    if (this.avatar.mount) this.world.stage.remove(this.avatar.mount.object);
    this.avatar.dispose();
  }
}
