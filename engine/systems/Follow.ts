// The rig and its eye remain the source of truth for poses, visits and interiors.
// Only the outside renderer uses the second camera, so orbiting never moves the player.
import * as THREE from 'three';
import { Avatar, type Drive } from '../avatar/avatar';
import type { Blocks } from './Blocks';
import { identityTint } from '../lib/tint';
import type { World } from './Graphics';

export function createFollowView(world: World, blocks: Blocks) {
  const { scene, rig, camera: eye } = world;
  const camera = new THREE.PerspectiveCamera();
  const ray = new THREE.Ray();
  const bounds = new THREE.Box3();
  const hit = new THREE.Vector3();
  const button = document.querySelector<HTMLButtonElement>('#view')!;
  let player: Avatar | undefined;
  let follow = true;
  let reverse = false;
  let distance = 3.15;

  function toggle() {
    follow = !follow;
    button.setAttribute('aria-pressed', String(follow));
    button.title = follow ? 'Switch to first person (V)' : 'Switch to third person (V)';
  }
  button.addEventListener('click', toggle);
  window.addEventListener('keydown', (event) => {
    if (event.repeat || event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.code === 'KeyV' && !document.body.classList.contains('inside')) toggle();
    if (event.code === 'KeyQ') reverse = true;
  });
  window.addEventListener('keyup', (event) => {
    if (event.code === 'KeyQ') reverse = false;
  });
  window.addEventListener('blur', () => { reverse = false; });

  /** Shorten the boom at a block boundary. Its near plane must stay outside the box too. */
  function clearance() {
    let limit = 3.15;
    for (const { min, size } of blocks.list()) {
      bounds.min.set(min.x, 0, min.z);
      bounds.max.set(min.x + size.x, size.y, min.z + size.z);
      if (ray.intersectBox(bounds, hit)) limit = Math.min(limit, hit.distanceTo(ray.origin) - 0.15);
    }
    return limit;
  }

  return {
    identify(identity: string) {
      player = new Avatar(identityTint(identity), parseInt(identity.slice(0, 6), 16) / 1000);
      player.object.name = 'local player';
      scene.add(player.object);
    },
    update(drive: Drive, delta: number): THREE.PerspectiveCamera {
      if (!player) return eye;
      const outside = !blocks.at(rig.position);
      player.drive(drive, delta, outside);
      player.object.visible = false;
      if ((!follow && !reverse) || eye.rotation.x > 0.51 || !outside) return eye;

      const pitch = THREE.MathUtils.clamp(eye.rotation.x - 0.15, -1.36, 0.38);
      camera.rotation.set(pitch, rig.rotation.y + (reverse ? Math.PI : 0), 0, 'YXZ');
      ray.origin.copy(drive.head.position);
      ray.origin.y -= 0.23;
      ray.direction.set(0, 0, 1).applyQuaternion(camera.quaternion);
      const limit = clearance();
      // Pull in immediately, ease back out when the obstruction clears.
      distance = Math.min(limit, THREE.MathUtils.damp(distance, limit, 9, delta));
      if (distance < 1.95) return eye;
      ray.at(distance, camera.position);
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
    },
  };
}
