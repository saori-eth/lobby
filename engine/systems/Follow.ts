// The rig and its eye remain the source of truth for poses, visits and interiors.
// Only the outside renderer uses the second camera, so orbiting never moves the player.
import * as THREE from 'three';
import { Avatar, useGhost } from '../avatar/avatar';
import { System } from '../core/System';
import { identityTint } from '../lib/tint';

/**
 * The follow view as a system: the person's own avatar, and the camera that sees it from behind. Every
 * tick it picks the camera the scene is drawn with: its own, or the eye where the person asked for the
 * first person, looks far up, is in a block, or the boom has no room.
 */
export class Follow extends System {
  /** The second camera, at the end of a boom behind the person's head. */
  readonly #camera = new THREE.PerspectiveCamera();

  /** The boom: from near the person's head to where the second camera goes. */
  readonly #ray = new THREE.Ray();

  /** How long the boom is, in metres. */
  #distance = 3.15;

  /** The person's own avatar, once `identify` has made it. */
  #player: Avatar | undefined;

  /** Whether the person wants the view from behind, which the button and V turn on and off. */
  #follow = true;

  /** Whether the second camera is turned around to look at the person from the front, which it is while Q is down. */
  #reverse = false;

  readonly #button = document.querySelector<HTMLButtonElement>('#view')!;

  // Scratch for `#clearance`.
  readonly #bounds = new THREE.Box3();
  readonly #hit = new THREE.Vector3();

  /** Begins to listen to the view button and to the V and Q keys, which do nothing while a program holds the visitor. */
  init(): void {
    this.#button.addEventListener('click', () => this.#toggle());
    window.addEventListener('keydown', (event) => {
      if (event.repeat || event.ctrlKey || event.metaKey || event.altKey || this.world.controls.carried) return;
      if (event.code === 'KeyV' && !document.body.classList.contains('inside')) this.#toggle();
      if (event.code === 'KeyQ') this.#reverse = true;
    });
    window.addEventListener('keyup', (event) => {
      if (event.code === 'KeyQ') this.#reverse = false;
    });
    window.addEventListener('blur', () => { this.#reverse = false; });
  }

  /** Has the person's own avatar made once the network says who they are. */
  start(): void {
    this.world.network.on('ready', (identity) => this.identify(identity));
  }

  /**
   * Makes the person's own avatar, in the colour of `identity` (in hex), and puts it in the scene as
   * `local player`. Until then every picture is the eye's. Call it once.
   */
  identify(identity: string): void {
    const player = new Avatar(identityTint(identity), parseInt(identity.slice(0, 6), 16) / 1000);
    player.object.name = 'local player';
    this.world.graphics.scene.add(player.object);
    this.#player = player;
  }

  /**
   * Drives the person's own avatar with `player.drive`, which is this tick's by now, and sets
   * `graphics.view` to the camera this tick is drawn with. The avatar is shown only to the follow camera.
   */
  lateUpdate(delta: number): void {
    this.world.graphics.view = this.#picture(delta);
  }

  /** The work of `lateUpdate`: returns the camera this tick is drawn with, the second one or the eye. */
  #picture(delta: number): THREE.PerspectiveCamera {
    const { rig, camera: eye } = this.world.graphics;
    const player = this.#player;
    if (!player) return eye;
    const drive = this.world.player.drive;
    const outside = !this.world.blocks.at(rig.position);
    player.drive(drive, delta, outside);
    player.object.visible = false;
    if ((!this.#follow && !this.#reverse) || eye.rotation.x > 0.51 || !outside) return eye;

    const camera = this.#camera;
    const ray = this.#ray;
    // Keep the ghost's horizon and eye height level when the view switches
    // at a doorway. The taller humanoid needs the lower framing.
    const pitch = useGhost ? eye.rotation.x : THREE.MathUtils.clamp(eye.rotation.x - 0.15, -1.36, 0.38);
    camera.rotation.set(pitch, rig.rotation.y + (this.#reverse ? Math.PI : 0), 0, 'YXZ');
    ray.origin.copy(drive.head.position);
    if (!useGhost) ray.origin.y -= 0.23;
    ray.direction.set(0, 0, 1).applyQuaternion(camera.quaternion);
    const limit = this.#clearance();
    // Pull in immediately, ease back out when the obstruction clears.
    this.#distance = Math.min(limit, THREE.MathUtils.damp(this.#distance, limit, 9, delta));
    if (this.#distance < 1.95) return eye;
    ray.at(this.#distance, camera.position);
    camera.position.y = Math.max(0.22, camera.position.y);
    if (camera.aspect !== eye.aspect || camera.fov !== eye.fov || camera.far !== eye.far || camera.near !== eye.near) {
      camera.aspect = eye.aspect;
      camera.fov = eye.fov;
      camera.near = eye.near;
      camera.far = eye.far;
      camera.updateProjectionMatrix();
    }
    player.object.visible = true;
    return camera;
  }

  /** Shorten the boom at a block boundary. Its near plane must stay outside the box too. */
  #clearance(): number {
    const ray = this.#ray;
    const bounds = this.#bounds;
    const hit = this.#hit;
    let limit = 3.15;
    for (const { min, size } of this.world.blocks.list()) {
      bounds.min.set(min.x, 0, min.z);
      bounds.max.set(min.x + size.x, size.y, min.z + size.z);
      if (ray.intersectBox(bounds, hit)) limit = Math.min(limit, hit.distanceTo(ray.origin) - 0.15);
    }
    return limit;
  }

  /** Changes between the view from behind and the first person, and has the button say which it is. */
  #toggle(): void {
    this.#follow = !this.#follow;
    this.#button.setAttribute('aria-pressed', String(this.#follow));
    this.#button.title = this.#follow ? 'Switch to first person (V)' : 'Switch to third person (V)';
  }
}

declare module '../core/World' {
  interface Systems {
    follow: Follow;
  }
}
