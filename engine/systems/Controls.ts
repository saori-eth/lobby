// Desktop and touch controls: the keyboard and mouse, or two thumbs, stand in for a headset. The rig
// stays on the grid as the eye lifts outdoors and settles inside a block.
//
// Touch: a stick stays in the lower left corner, where index.html puts it, and does not appear
// wherever the thumb lands. A finger that lands on it steers, and any other finger turns the view.
// Pushing the stick to its edge runs.

import * as THREE from 'three';
import { EYE_HEIGHT } from '../avatar/skeleton';
import { System } from '../core/System';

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

/** Puts the knob under the finger, or at the edge of its travel on the way to it. */
function steer(held: Stick, clientX: number, clientY: number): void {
  const dx = clientX - held.centerX;
  const dy = clientY - held.centerY;
  const reach = Math.min(1, STICK_TRAVEL / Math.max(Math.hypot(dx, dy), 1e-6));
  held.x = dx * reach;
  held.y = dy * reach;
}

function isFinger(event: PointerEvent): boolean {
  return event.pointerType === 'touch' || event.pointerType === 'pen';
}

/**
 * The controls as a system. `init` puts the eye at head height on the rig and begins to listen to the
 * keyboard, the mouse and fingers; every tick's `update` moves the rig and turns the view by what they ask.
 */
export class Controls extends System {
  /** Metres per second the person is moving, in the world. The same vector at all times: read it, do not set it. */
  readonly velocity = new THREE.Vector3();

  /** The velocity the keys or the stick ask for, which `velocity` goes towards. */
  readonly #desired = new THREE.Vector3();

  /** The codes of the keys that are down. */
  readonly #keys = new Set<string>();

  /** Where the view faces, in radians: `#yaw` to the left of -Z, `#pitch` up. */
  #yaw = 0;
  #pitch = 0;

  /** Whether the pointer that last went down on the canvas was a finger. */
  #touching = false;

  /** The finger on the stick and the finger that turns the view, while there is one. */
  #stick: Stick | null = null;
  #pan: Pan | null = null;

  readonly #hint = document.getElementById('hint');
  readonly #stickBase = document.getElementById('stick');
  readonly #stickKnob = document.getElementById('stick-knob');

  /** Puts the eye at head height on the rig, and begins to listen to the keyboard, the mouse and fingers. */
  init(): void {
    const { camera, renderer } = this.world.graphics;
    const element = renderer.domElement;
    camera.position.set(0, HEAD_HEIGHT, 0);

    // Mouse and keyboard. A tap is no reason to lock the pointer: a touch screen has none to lock,
    // and the browsers that pretend otherwise put up a banner over the view.
    element.addEventListener('click', () => {
      if (!this.#touching && document.pointerLockElement !== element) void element.requestPointerLock();
    });
    document.addEventListener('mousemove', (event) => {
      if (document.pointerLockElement === element) this.#look(event.movementX, event.movementY, LOOK_SPEED);
    });
    window.addEventListener('keydown', (event) => this.#keys.add(event.code));
    window.addEventListener('keyup', (event) => this.#keys.delete(event.code));

    const hint = this.#hint;
    const coarse = window.matchMedia('(pointer: coarse)').matches;
    if (hint && coarse) hint.textContent = HINT_TOUCH;
    document.addEventListener('pointerlockchange', () => this.#showHint(document.pointerLockElement !== element));

    // Touch.
    element.addEventListener('pointerdown', (event) => {
      this.#touching = isFinger(event);
      if (!this.#touching) return;
      // A device with a mouse as well shows no stick until it is touched.
      document.body.classList.add('touch');
      if (hint && hint.textContent !== HINT_TOUCH) hint.textContent = HINT_TOUCH;
      // Later moves of this finger come here even when it slides off the canvas or over the panel.
      element.setPointerCapture(event.pointerId);
      // Where the stick is drawn is the style sheet's business, so it is asked each time.
      const base = this.#stickBase?.getBoundingClientRect();
      const centerX = base ? base.left + base.width / 2 : 0;
      const centerY = base ? base.top + base.height / 2 : 0;
      const onStick = base && Math.hypot(event.clientX - centerX, event.clientY - centerY) <= STICK_GRAB_RADIUS;
      if (!this.#stick && onStick) {
        this.#stick = { pointer: event.pointerId, centerX, centerY, x: 0, y: 0 };
        steer(this.#stick, event.clientX, event.clientY);
        this.#drawStick();
        this.#showHint(false);
      } else if (!this.#pan) {
        this.#pan = { pointer: event.pointerId, x: event.clientX, y: event.clientY };
      }
    });
    element.addEventListener('pointermove', (event) => {
      const stick = this.#stick;
      const pan = this.#pan;
      if (stick?.pointer === event.pointerId) {
        steer(stick, event.clientX, event.clientY);
        this.#drawStick();
      } else if (pan?.pointer === event.pointerId) {
        this.#look(event.clientX - pan.x, event.clientY - pan.y, TOUCH_LOOK_SPEED);
        pan.x = event.clientX;
        pan.y = event.clientY;
      }
    });
    const lift = (event: PointerEvent) => {
      if (this.#stick?.pointer === event.pointerId) {
        this.#stick = null;
        this.#drawStick();
      }
      if (this.#pan?.pointer === event.pointerId) this.#pan = null;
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
      this.#keys.clear();
      this.velocity.set(0, 0, 0);
      this.#stick = null;
      this.#pan = null;
      this.#drawStick();
    };
    window.addEventListener('blur', letGo);
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) letGo();
    });
  }

  /** Turns the view to face this way: `yaw` in radians to the left of -Z, `pitch` in radians up. For a test or the console. */
  face(yaw: number, pitch: number): void {
    this.#yaw = yaw;
    this.#pitch = THREE.MathUtils.clamp(pitch, -MAX_PITCH, MAX_PITCH);
  }

  /**
   * Moves the rig and turns the view by this tick. The person glides while the rig is in no block and
   * walks inside one, so this asks the blocks where the rig is before it moves it.
   */
  update(delta: number): void {
    const { rig, camera } = this.world.graphics;
    const outside = !this.world.blocks.at(rig.position);
    const keys = this.#keys;
    const stick = this.#stick;
    const desired = this.#desired;
    const velocity = this.velocity;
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
    desired.normalize().multiplyScalar(speed).applyAxisAngle(THREE.Object3D.DEFAULT_UP, this.#yaw);
    if (!outside) velocity.clampLength(0, fast);
    const response = desired.lengthSq() ? (outside ? 10 : 14) : (outside ? 14 : 24);
    velocity.lerp(desired, 1 - Math.exp(-response * delta));
    if (velocity.lengthSq() < 1e-5) velocity.set(0, 0, 0);
    rig.position.addScaledVector(velocity, delta);
    rig.rotation.y = this.#yaw;
    camera.rotation.set(this.#pitch, 0, 0);
  }

  /** Turns the view by a pointer's travel of `dx` by `dy` CSS pixels, at `speed` radians a pixel. */
  #look(dx: number, dy: number, speed: number): void {
    this.#yaw -= dx * speed;
    this.#pitch = THREE.MathUtils.clamp(this.#pitch - dy * speed, -MAX_PITCH, MAX_PITCH);
  }

  #showHint(shown: boolean): void {
    if (this.#hint) this.#hint.style.opacity = shown ? '1' : '0';
  }

  /** Shows the stick as held or not, with its knob where the finger has put it. */
  #drawStick(): void {
    const stick = this.#stick;
    this.#stickBase?.classList.toggle('held', stick !== null);
    if (this.#stickKnob) this.#stickKnob.style.transform = stick ? `translate(${stick.x}px, ${stick.y}px)` : '';
  }
}

declare module '../core/World' {
  interface Systems {
    controls: Controls;
  }
}
