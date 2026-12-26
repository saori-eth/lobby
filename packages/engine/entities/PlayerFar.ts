// Somebody on the street who is no peer of this page: one of the people farther off whom a node
// tells of, as a dot (`Crowd` in shared/proto), and not one of the nearest that the page is linked with
// (./PlayerRemote). Twice a second at most it is told where they are and how they move, and the avatar goes on
// at that pace in between, easing towards where they are said to be. They have a ghost like everybody, in the
// colours of two bytes of their identity, so that when they come near enough to be linked the person who
// arrives looks as they did.
//
// Nothing else is known of them: no key, no name, no hands, and their head looks where they go.

import * as THREE from 'three';
import { Avatar, type Drive } from '../extras/avatar/Avatar';
import { EYE_HEIGHT } from '../extras/avatar/AvatarSkeleton';
import { Entity } from './Entity';
import { glides } from './PlayerRemote';
import type { World } from '../World';

/** How long somebody is carried on by their velocity after they were last told of, in seconds. */
const COAST_S = 1.5;
/** How fast the avatar closes on where they are said to be, per second. */
const EASE = 6;
/** Farther from that than this, in metres, the avatar is put there at once. */
const SNAP_M = 12;
/** Slower than this, in metres a second, somebody keeps looking the way they looked. */
const TURN_SPEED = 0.3;

const target = new THREE.Vector3();
const UP = new THREE.Vector3(0, 1, 0);

/** An identity whose colours (../extras/tint, ../extras/AvatarGhost) are those of the two `hue` bytes of a crowd. */
export function hueIdentity(hue: readonly [number, number]): string {
  const byte = (value: number) => value.toString(16).padStart(2, '0');
  return `${byte(hue[0])}00${byte(hue[1])}00`.padEnd(64, '0');
}

export class PlayerFar extends Entity {
  /** Their avatar, in the world's scene from the first time they are told of. */
  readonly avatar: Avatar;
  /** Where they were said to be and how they moved, and when, in seconds on the world's clock. */
  readonly #told = new THREE.Vector3();
  readonly #velocity = new THREE.Vector3();
  #at = 0;
  readonly #drive: Drive = {
    position: new THREE.Vector3(),
    head: { position: new THREE.Vector3(), rotation: new THREE.Quaternion() },
    left: null,
    right: null,
  };
  #placed = false;

  /** `id` is the node's number for them (`CrowdPerson.id`), and `hue` their two bytes of colour. */
  constructor(world: World, id: number, hue: readonly [number, number]) {
    super(world, String(id));
    this.avatar = new Avatar(hueIdentity(hue), (id % 1000) / 1000);
    this.avatar.object.name = `far ${id}`;
    world.stage.add(this.avatar.object);
  }

  /** They were told of: where their feet are and their velocity, in the world. */
  tell(position: readonly number[], velocity: readonly number[]): void {
    this.#told.fromArray(position);
    this.#velocity.fromArray(velocity);
    this.#at = this.world.time;
    if (!this.#placed) {
      this.#placed = true;
      this.#drive.position.copy(this.#told);
    }
  }

  /** Where they are drawn now, in the world: null before they were first told of. */
  get position(): THREE.Vector3 | null {
    return this.#placed ? this.#drive.position : null;
  }

  /** Moves the avatar on by `delta` seconds. It is not drawn while `hidden`: somebody linked stands there as themselves. */
  lateUpdate(delta: number, hidden: boolean): void {
    if (!this.#placed) return;
    const since = Math.min(COAST_S, Math.max(0, this.world.time - this.#at));
    target.copy(this.#told).addScaledVector(this.#velocity, since);
    target.y = Math.max(0, target.y);
    const { position, head } = this.#drive;
    if (position.distanceTo(target) > SNAP_M) position.copy(target);
    else {
      // On at their pace while they are carried on, and what is left of the difference eased away, so that
      // they keep up with where they are and do not trail behind it.
      if (since < COAST_S) position.addScaledVector(this.#velocity, delta);
      position.lerp(target, 1 - Math.exp(-EASE * delta));
    }
    head.position.copy(position);
    head.position.y += EYE_HEIGHT;
    if (Math.hypot(this.#velocity.x, this.#velocity.z) > TURN_SPEED) {
      head.rotation.setFromAxisAngle(UP, Math.atan2(-this.#velocity.x, -this.#velocity.z));
    }
    this.avatar.drive(this.#drive, delta, glides(this.#velocity.x, this.#velocity.z));
    this.avatar.object.visible = !hidden;
  }

  /** Takes the avatar out of the world. */
  destroy(): void {
    this.world.stage.remove(this.avatar.object);
    this.avatar.dispose();
  }
}
