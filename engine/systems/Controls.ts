// Desktop and touch controls: the keyboard and mouse, or two thumbs, stand in for a headset. The rig
// stays on the grid as the eye lifts outdoors and settles inside a block.
//
// Touch: a stick stays in the lower left corner, where index.html puts it. A finger that lands on
// it steers, and any other finger turns the view. Pushing the stick to its edge runs, as in
// ref/hyperfy (PlayerLocal.js), whose stick however appears wherever the thumb lands.

import * as THREE from 'three';
import { EYE_HEIGHT } from '../avatar/skeleton';

/** The camera is at the avatar's eyes, so the avatar others see stands as tall as this view. */
export const HEAD_HEIGHT = EYE_HEIGHT;
const WALK_SPEED = 2.2;
const GLIDE_SPEED = 8.7;
const BOOST_SPEED = 21.6;
const HOVER_HEIGHT = 0.26;
const CROUCH_SPEED = 1.15;
const RUN_SPEED = 6;
const LOOK_SPEED = 0.0022;
/** Radians per CSS pixel of a finger's travel: a thumb sweeps far fewer pixels than a mouse. */
const TOUCH_LOOK_SPEED = 0.005;
const MAX_PITCH = 1.5;
/** The stick's base and knob in CSS pixels, which index.html draws at twice these radii. */
const STICK_OUTER_RADIUS = 60;
const STICK_INNER_RADIUS = 28;
/** How far the knob travels from the centre. A finger that goes farther leaves it at the edge. */
const STICK_TRAVEL = STICK_OUTER_RADIUS - STICK_INNER_RADIUS;
/** A finger that lands this near the stick's centre takes the stick: a thumb does not aim well. */
const STICK_GRAB_RADIUS = STICK_OUTER_RADIUS * 1.4;
/** A finger nearer the centre than this has not chosen a direction. */
const STICK_DEAD_ZONE = 6;
/** The part of the stick's travel from which walking becomes running. */
const STICK_RUN = 0.9;

const HINT_TOUCH = 'stick to move · push it far to speed up · drag anywhere else to look';

export interface Controls {
  /** Metres per second the person is moving, in the world. */
  velocity: THREE.Vector3;
  /** Turns the view to face this way: `yaw` in radians to the left of -Z, `pitch` in radians up. For a test or the console. */
  face(yaw: number, pitch: number): void;
  update(delta: number, outside: boolean): void;
}

/** The finger that steers, and where the knob is from the stick's centre, in CSS pixels. */
interface Stick {
  pointer: number;
  centerX: number;
  centerY: number;
  x: number;
  y: number;
}

/** The finger that turns the view, and where it was when it last did. */
interface Pan {
  pointer: number;
  x: number;
  y: number;
}

export function createControls(rig: THREE.Group, camera: THREE.Camera, element: HTMLElement): Controls {
  const keys = new Set<string>();
  let yaw = 0;
  let pitch = 0;
  const velocity = new THREE.Vector3();
  const desired = new THREE.Vector3();
  camera.position.set(0, HEAD_HEIGHT, 0);

  const look = (dx: number, dy: number, speed: number) => {
    yaw -= dx * speed;
    pitch = THREE.MathUtils.clamp(pitch - dy * speed, -MAX_PITCH, MAX_PITCH);
  };

  // Mouse and keyboard. A tap is no reason to lock the pointer: a touch screen has none to lock,
  // and the browsers that pretend otherwise put up a banner over the view.
  let touching = false;
  element.addEventListener('click', () => {
    if (!touching && document.pointerLockElement !== element) void element.requestPointerLock();
  });
  document.addEventListener('mousemove', (event) => {
    if (document.pointerLockElement === element) look(event.movementX, event.movementY, LOOK_SPEED);
  });
  window.addEventListener('keydown', (event) => keys.add(event.code));
  window.addEventListener('keyup', (event) => keys.delete(event.code));

  const hint = document.getElementById('hint');
  const coarse = window.matchMedia('(pointer: coarse)').matches;
  if (hint && coarse) hint.textContent = HINT_TOUCH;
  const showHint = (shown: boolean) => {
    if (hint) hint.style.opacity = shown ? '1' : '0';
  };
  document.addEventListener('pointerlockchange', () => showHint(document.pointerLockElement !== element));

  // Touch.
  let stick: Stick | null = null;
  let pan: Pan | null = null;
  const stickBase = document.getElementById('stick');
  const stickKnob = document.getElementById('stick-knob');
  const drawStick = () => {
    stickBase?.classList.toggle('held', stick !== null);
    if (stickKnob) stickKnob.style.transform = stick ? `translate(${stick.x}px, ${stick.y}px)` : '';
  };
  /** Puts the knob under the finger, or at the edge of its travel on the way to it. */
  const steer = (held: Stick, clientX: number, clientY: number) => {
    const dx = clientX - held.centerX;
    const dy = clientY - held.centerY;
    const reach = Math.min(1, STICK_TRAVEL / Math.max(Math.hypot(dx, dy), 1e-6));
    held.x = dx * reach;
    held.y = dy * reach;
  };
  const isFinger = (event: PointerEvent) => event.pointerType === 'touch' || event.pointerType === 'pen';

  element.addEventListener('pointerdown', (event) => {
    touching = isFinger(event);
    if (!touching) return;
    // A device with a mouse as well shows no stick until it is touched.
    document.body.classList.add('touch');
    if (hint && hint.textContent !== HINT_TOUCH) hint.textContent = HINT_TOUCH;
    // Later moves of this finger come here even when it slides off the canvas or over the panel.
    element.setPointerCapture(event.pointerId);
    // Where the stick is drawn is the style sheet's business, so it is asked each time.
    const base = stickBase?.getBoundingClientRect();
    const centerX = base ? base.left + base.width / 2 : 0;
    const centerY = base ? base.top + base.height / 2 : 0;
    const onStick = base && Math.hypot(event.clientX - centerX, event.clientY - centerY) <= STICK_GRAB_RADIUS;
    if (!stick && onStick) {
      stick = { pointer: event.pointerId, centerX, centerY, x: 0, y: 0 };
      steer(stick, event.clientX, event.clientY);
      drawStick();
      showHint(false);
    } else if (!pan) {
      pan = { pointer: event.pointerId, x: event.clientX, y: event.clientY };
    }
  });
  element.addEventListener('pointermove', (event) => {
    if (stick?.pointer === event.pointerId) {
      steer(stick, event.clientX, event.clientY);
      drawStick();
    } else if (pan?.pointer === event.pointerId) {
      look(event.clientX - pan.x, event.clientY - pan.y, TOUCH_LOOK_SPEED);
      pan.x = event.clientX;
      pan.y = event.clientY;
    }
  });
  const lift = (event: PointerEvent) => {
    if (stick?.pointer === event.pointerId) {
      stick = null;
      drawStick();
    }
    if (pan?.pointer === event.pointerId) pan = null;
  };
  element.addEventListener('pointerup', lift);
  element.addEventListener('pointercancel', lift);
  element.addEventListener('lostpointercapture', lift);
  // A page that scrolls, zooms or opens a menu under a thumb is no use as a controller. CSS says
  // the same (`touch-action`), but not every browser heeds it for every gesture.
  element.addEventListener('touchstart', (event) => event.preventDefault(), { passive: false });
  element.addEventListener('contextmenu', (event) => event.preventDefault());

  // Nothing tells the page of a key or a finger lifted while it was not looking.
  const letGo = () => {
    keys.clear();
    velocity.set(0, 0, 0);
    stick = null;
    pan = null;
    drawStick();
  };
  window.addEventListener('blur', letGo);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) letGo();
  });

  return {
    velocity,
    face(toYaw, toPitch) {
      yaw = toYaw;
      pitch = THREE.MathUtils.clamp(toPitch, -MAX_PITCH, MAX_PITCH);
    },
    update(delta, outside) {
      const cruise = outside ? GLIDE_SPEED : WALK_SPEED;
      const fast = outside ? BOOST_SPEED : RUN_SPEED;
      let speed = 0;
      if (stick && Math.hypot(stick.x, stick.y) > STICK_DEAD_ZONE) {
        // Screen down is backwards, which is +Z for a rig that faces -Z.
        desired.set(stick.x, 0, stick.y);
        const travel = (desired.length() - STICK_DEAD_ZONE) / (STICK_TRAVEL - STICK_DEAD_ZONE);
        speed = cruise * travel + (fast - cruise) * THREE.MathUtils.smoothstep(travel, 0.7, STICK_RUN);
      } else {
        const forward =
          Number(keys.has('KeyW') || keys.has('ArrowUp')) - Number(keys.has('KeyS') || keys.has('ArrowDown'));
        const right =
          Number(keys.has('KeyD') || keys.has('ArrowRight')) - Number(keys.has('KeyA') || keys.has('ArrowLeft'));
        desired.set(right, 0, -forward);
        speed = keys.has('ShiftLeft') || keys.has('ShiftRight') ? fast : cruise;
      }
      // The eye is part of the transmitted pose. Lowering it also bends the
      // knees of the avatar drawn by other clients, with no extra message.
      const crouching = keys.has('KeyC');
      const height = HEAD_HEIGHT + (crouching ? -0.48 : outside ? HOVER_HEIGHT : 0);
      camera.position.y = THREE.MathUtils.damp(camera.position.y, height, 12, delta);
      if (crouching) speed = Math.min(speed, CROUCH_SPEED);
      desired.normalize().multiplyScalar(speed).applyAxisAngle(THREE.Object3D.DEFAULT_UP, yaw);
      if (!outside) velocity.clampLength(0, fast);
      const response = desired.lengthSq() ? (outside ? 10 : 14) : (outside ? 14 : 24);
      velocity.lerp(desired, 1 - Math.exp(-response * delta));
      if (velocity.lengthSq() < 1e-5) velocity.set(0, 0, 0);
      rig.position.addScaledVector(velocity, delta);
      rig.rotation.y = yaw;
      camera.rotation.set(pitch, 0, 0);
    },
  };
}
