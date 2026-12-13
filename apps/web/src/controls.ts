// Desktop controls: the keyboard and mouse stand in for a headset. Walking moves the rig on the
// ground; looking turns the head.

import * as THREE from 'three';
import { EYE_HEIGHT } from './avatar/skeleton';

/** The camera is at the avatar's eyes, so the avatar others see stands as tall as this view. */
export const HEAD_HEIGHT = EYE_HEIGHT;
const WALK_SPEED = 1.4;
const RUN_SPEED = 6;
const LOOK_SPEED = 0.0022;

export interface Controls {
  /** Metres per second the person is moving, in the world. */
  velocity: THREE.Vector3;
  update(delta: number): void;
}

export function createControls(rig: THREE.Group, camera: THREE.Camera, element: HTMLElement): Controls {
  const keys = new Set<string>();
  let yaw = 0;
  let pitch = 0;
  const velocity = new THREE.Vector3();
  camera.position.set(0, HEAD_HEIGHT, 0);

  element.addEventListener('click', () => {
    if (document.pointerLockElement !== element) void element.requestPointerLock();
  });
  document.addEventListener('mousemove', (event) => {
    if (document.pointerLockElement !== element) return;
    yaw -= event.movementX * LOOK_SPEED;
    pitch = THREE.MathUtils.clamp(pitch - event.movementY * LOOK_SPEED, -1.5, 1.5);
  });
  window.addEventListener('keydown', (event) => keys.add(event.code));
  window.addEventListener('keyup', (event) => keys.delete(event.code));
  window.addEventListener('blur', () => keys.clear());

  const hint = document.getElementById('hint');
  document.addEventListener('pointerlockchange', () => {
    if (hint) hint.style.opacity = document.pointerLockElement === element ? '0' : '1';
  });

  return {
    velocity,
    update(delta) {
      const forward = Number(keys.has('KeyW') || keys.has('ArrowUp')) - Number(keys.has('KeyS') || keys.has('ArrowDown'));
      const right = Number(keys.has('KeyD') || keys.has('ArrowRight')) - Number(keys.has('KeyA') || keys.has('ArrowLeft'));
      const speed = keys.has('ShiftLeft') || keys.has('ShiftRight') ? RUN_SPEED : WALK_SPEED;
      velocity.set(right, 0, -forward);
      if (velocity.lengthSq() > 0) velocity.normalize().multiplyScalar(speed).applyAxisAngle(THREE.Object3D.DEFAULT_UP, yaw);
      rig.position.addScaledVector(velocity, delta);
      rig.rotation.y = yaw;
      camera.rotation.set(pitch, 0, 0);
    },
  };
}
