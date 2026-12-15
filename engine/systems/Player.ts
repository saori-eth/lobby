// The person at this page, as everyone else is told of them: where they stand, how they move, where
// their head is and, while they wave, their right wrist. Once a tick this reads that off the rig and
// the eye, keeps it as `drive` for whoever draws the person's own avatar, and gives it to the network
// as the pose to send.

import * as THREE from 'three';
import type { Drive } from '../avatar/avatar';
import { createGreeting } from '../avatar/greeting';
import { System } from '../core/System';

/**
 * The person at this page as a system. In every tick's `lateUpdate`, when the rig has moved and the
 * world's matrices are up to date, it reads the person's pose and gives it to the network.
 */
export class Player extends System {
  /**
   * Where the person stands and where their head and hands are, in the world, as of this tick's
   * `lateUpdate`: what an avatar of them is driven with. `position` is the rig's own position from
   * `init` on, so it is where the rig is at any moment. The left hand is never tracked, and the right
   * one only while the person waves.
   */
  readonly drive: Drive = {
    position: new THREE.Vector3(),
    head: { position: new THREE.Vector3(), rotation: new THREE.Quaternion() },
    left: null,
    right: null,
  };

  /**
   * The local pose, in the layout crates/client-web describes: where the rig stands, how it moves,
   * the head in the world and, while waving, the right wrist.
   */
  readonly #pose = new Float32Array(29);

  /** Where the right wrist is at a time in seconds while the person waves, and null while they do not. */
  #greeting!: ReturnType<typeof createGreeting>;

  /** Takes the rig's position as `drive.position`, and has the wave button and the E key begin a wave. */
  init(): void {
    this.drive.position = this.world.graphics.rig.position;
    this.#greeting = createGreeting();
  }

  /**
   * Reads the pose off the rig and the eye, whose matrices are those of this tick, and hands it to the
   * network. That is also what has the network carry out what its state machine has queued: what it
   * reports of peers, blocks and scenes is heard from inside this call, in every tick.
   */
  lateUpdate(): void {
    const { rig, camera } = this.world.graphics;
    const pose = this.#pose;
    const { head } = this.drive;
    rig.position.toArray(pose, 0);
    this.world.controls.velocity.toArray(pose, 3);
    camera.getWorldPosition(head.position).toArray(pose, 6);
    camera.getWorldQuaternion(head.rotation).toArray(pose, 9);
    const right = this.#greeting(this.world.time, rig, camera.position.y);
    this.drive.right = right;
    pose[21] = Number(right !== null);
    if (right) {
      right.position.toArray(pose, 22);
      right.rotation.toArray(pose, 25);
    }
    this.world.network.setPose(pose);
  }
}

declare module '../core/World' {
  interface Systems {
    player: Player;
  }
}
