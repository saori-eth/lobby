// Desktop and touch controls: the keyboard and mouse, or two thumbs, stand in for a headset. The rig
// stays on the grid. Only the hovering humanoid needs extra clearance outdoors.
//
// Touch: a stick stays in the lower left corner, where index.html puts it, and does not appear
// wherever the thumb lands. A finger that lands on it steers, and any other finger turns the view.
// Pushing the stick to its edge runs.
//
// The program of the block the person is in may hold them (./Interiors): the rig is then placed by it,
// and nothing the person presses moves them here or means anything else to the page (`carried`), but for
// the mouse, which goes on turning their look. The program is given what they press (`input`), and that
// is game input alone: never a key that is typed into the page's own fields, nor one that goes with ctrl,
// alt or meta, and never Escape, which is how the person asks for themselves back (`back`).
//
// The one thing that stops the rig is the wall of a block that is closed (./Interiors, `walk`).

import * as THREE from 'three';
import { useGhost } from '../avatar/avatar';
import { EYE_HEIGHT } from '../avatar/skeleton';
import { System } from '../core/System';
import type { WorldOptions } from '../core/World';
import type { Start } from '../lib/start';
import { KEY_CODES } from '../sandbox/wire';

/** The camera is at the avatar's eyes, so the avatar others see stands as tall as this view. */
export const HEAD_HEIGHT = EYE_HEIGHT;
const WALK_SPEED = 2.2;
const GLIDE_SPEED = 8.7;
const BOOST_SPEED = 21.6;
const HOVER_HEIGHT = useGhost ? 0 : 0.26;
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

/** The codes a program may be told of. */
const GAME_CODES: ReadonlySet<string> = new Set(KEY_CODES);

/**
 * How long after the pointer lock ended the page must still have the focus for that to have been Escape, in
 * milliseconds. A browser that ends the lock on Escape tells the page of no key, and one that ends it
 * because the focus goes elsewhere may say so a moment before the focus has gone.
 */
const UNLOCK_SETTLE_MS = 150;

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

/** Whether something is typed into when it has the focus. */
function isField(element: EventTarget | null | undefined): boolean {
  return element instanceof HTMLElement && (element.isContentEditable || element.matches('input, textarea, select'));
}

/** Whether what is pressed now is typed into a field of the page. */
function isTyping(): boolean {
  return isField(document.activeElement);
}

/** Whether a key that goes with this event is a shortcut of the browser or the system and no game input. */
function isShortcut(event: KeyboardEvent | MouseEvent): boolean {
  return event.ctrlKey || event.altKey || event.metaKey;
}

function isFinger(event: PointerEvent): boolean {
  return event.pointerType === 'touch' || event.pointerType === 'pen';
}

/** What `Controls` emits. */
export interface ControlsEvents {
  /** The person asks for themselves back: they pressed Escape, or the page's own button for it. It is emitted whether or not anything holds them. */
  back: [];
}

/**
 * The controls as a system. `init` puts the eye at head height on the rig and begins to listen to the
 * keyboard, the mouse and fingers; every tick's `update` moves the rig and turns the view by what they ask.
 */
export class Controls extends System<ControlsEvents> {
  /** Metres per second the person is moving, in the world. The same vector at all times: read it, do not set it. */
  readonly velocity = new THREE.Vector3();

  /**
   * What the person presses, for the program of the block they are in, as of this tick's `update`. `move` is
   * where they steer by the keys or the stick: x to the right and y forwards, together no longer than 1.
   * `keys` is the codes that are down (`KEY_CODES` in ../sandbox/wire), with every one that went down since
   * the tick before, so that a press shorter than a tick is there for one.
   */
  readonly input: { readonly move: [number, number]; readonly keys: Set<string> } = { move: [0, 0], keys: new Set() };

  /** Where the person looks, as the mouse or a finger has turned it, also while something else turns the rig. */
  readonly look = new THREE.Quaternion();

  /** Whether something else moves the rig, and where the rig was when `velocity` was last measured by it. */
  #carried = false;
  readonly #was = new THREE.Vector3();

  /** The game input that is down, and what of it went down since the last tick. */
  readonly #game = new Set<string>();
  readonly #fresh = new Set<string>();

  /** When the pointer lock ended with the page in focus, until that is taken for Escape or for nothing, in the milliseconds of `performance.now`. */
  #unlockedAt: number | null = null;

  /** The velocity the keys or the stick ask for, which `velocity` goes towards. */
  readonly #desired = new THREE.Vector3();

  /** The codes of the keys that are down. */
  readonly #keys = new Set<string>();

  /** Where the view faces, in radians: `#yaw` to the left of -Z, `#pitch` up. */
  #yaw = 0;
  #pitch = 0;

  /** Scratch of `update`. */
  readonly #angles = new THREE.Euler();

  /** Whether the pointer that last went down on the canvas was a finger. */
  #touching = false;

  /** The finger on the stick and the finger that turns the view, while there is one. */
  #stick: Stick | null = null;
  #pan: Pan | null = null;

  readonly #hint = document.getElementById('hint');
  readonly #stickBase = document.getElementById('stick');
  readonly #stickKnob = document.getElementById('stick-knob');

  /** Puts the eye at head height on the rig and the rig where the person starts, and begins to listen to the keyboard, the mouse and fingers. */
  init({ start }: WorldOptions): void {
    const { camera, renderer, rig } = this.world.graphics;
    const element = renderer.domElement;
    camera.position.set(0, HEAD_HEIGHT, 0);
    if (start) {
      rig.position.set(start.x, 0, start.z);
      this.#yaw = start.yaw;
    }

    // Mouse and keyboard. A tap is no reason to lock the pointer: a touch screen has none to lock,
    // and the browsers that pretend otherwise put up a banner over the view.
    element.addEventListener('click', () => {
      if (this.#touching || document.pointerLockElement === element) return;
      // A browser refuses the lock for a moment after Escape, which is nothing to report. An older one gives no promise.
      (element.requestPointerLock() as Promise<void> | undefined)?.catch(() => {});
    });
    document.addEventListener('mousemove', (event) => {
      if (document.pointerLockElement === element) this.#look(event.movementX, event.movementY, LOOK_SPEED);
    });
    window.addEventListener('keydown', (event) => {
      // By its meaning and by its place: some people have Escape on another key.
      const escape = event.code === 'Escape' || event.key === 'Escape';
      if (escape && !event.repeat) this.emit('back');
      // A field that gives up the focus on Enter has done so by now, and the key was its own all the same.
      if (isTyping() || isField(event.composedPath()[0])) return;
      // The key of a shortcut walks nobody: where the person stands would tell the block's program of it.
      if (!isShortcut(event)) this.#keys.add(event.code);
      // Held by a program, the person has the keys for it alone: Tab goes to no button of the page and Space presses none.
      if (this.#carried && GAME_CODES.has(event.code) && !isShortcut(event)) event.preventDefault();
      if (!event.repeat && !escape) this.#press(event.code, event);
    });
    window.addEventListener('keyup', (event) => {
      this.#keys.delete(event.code);
      this.#game.delete(event.code);
    });
    document.addEventListener('mousedown', (event) => {
      if (document.pointerLockElement === element) this.#press(`Mouse${event.button}`, event);
    });
    document.addEventListener('mouseup', (event) => this.#game.delete(`Mouse${event.button}`));
    const back = document.getElementById('control');
    const askBack = () => {
      back?.blur();
      this.emit('back');
    };
    back?.addEventListener('click', askBack);
    // A finger that taps while another is on the stick makes no click.
    back?.addEventListener('pointerup', (event) => {
      if (isFinger(event)) askBack();
    });

    const hint = this.#hint;
    const coarse = window.matchMedia('(pointer: coarse)').matches;
    if (hint && coarse) hint.textContent = HINT_TOUCH;
    document.addEventListener('pointerlockchange', () => {
      const locked = document.pointerLockElement === element;
      this.#showHint(!locked);
      this.#unlockedAt = !locked && document.hasFocus() && !document.hidden ? performance.now() : null;
      if (locked) return;
      // A browser that ends the lock on Escape keeps to itself that a key which was down then is lifted.
      this.#keys.clear();
      this.#letGo();
    });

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
      this.#letGo();
      this.#unlockedAt = null;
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
   * Whether something else moves the rig: the program of the block the person is in, for which ./Interiors
   * sets this once the rig stands where the program wants it. `velocity` is then what the rig is measured to
   * move at, and the page's own keys are to do nothing. When it ends the person walks on from standing still.
   */
  get carried(): boolean {
    return this.#carried;
  }

  set carried(carried: boolean) {
    if (this.#carried === carried) return;
    this.#carried = carried;
    this.velocity.set(0, 0, 0);
    const { rig } = this.world.graphics;
    this.#was.copy(rig.position);
    // Their own way round at once, and not from the next tick on: this one may still be drawn through their eyes.
    if (!carried) rig.rotation.y = this.#yaw;
  }

  /**
   * Moves the rig and turns the view by this tick. The person glides while the rig is in no block and
   * walks inside one, so this asks the blocks where the rig is before it moves it. A closed block's wall
   * stops them, and what they had of `velocity` into it is gone. While something else carries the rig
   * this turns the view alone.
   */
  update(delta: number): void {
    if (this.#unlockedAt !== null && performance.now() - this.#unlockedAt >= UNLOCK_SETTLE_MS) {
      this.#unlockedAt = null;
      if (document.hasFocus()) this.emit('back');
    }
    this.#readInput();
    this.look.setFromEuler(this.#angles.set(this.#pitch, this.#yaw, 0, 'YXZ'));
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
    const crouching = keys.has('KeyC') && !this.#carried;
    const height = HEAD_HEIGHT + (crouching ? -0.48 : outside ? HOVER_HEIGHT : 0);
    camera.position.y = THREE.MathUtils.damp(camera.position.y, height, 12, delta);
    rig.rotation.y = this.#yaw;
    camera.rotation.set(this.#pitch, 0, 0);
    if (this.#carried) {
      if (delta > 0) velocity.subVectors(rig.position, this.#was).divideScalar(delta).clampLength(0, BOOST_SPEED);
      this.#was.copy(rig.position);
      return;
    }
    if (crouching) speed = Math.min(speed, CROUCH_SPEED);
    desired.normalize().multiplyScalar(speed).applyAxisAngle(THREE.Object3D.DEFAULT_UP, this.#yaw);
    if (!outside) velocity.clampLength(0, fast);
    const response = desired.lengthSq() ? (outside ? 10 : 14) : (outside ? 14 : 24);
    velocity.lerp(desired, 1 - Math.exp(-response * delta));
    if (velocity.lengthSq() < 1e-5) velocity.set(0, 0, 0);
    this.world.interiors.walk(velocity, delta);
    // Nothing here lifts the rig off the ground, but whatever carried it may have left it above.
    if (rig.position.y !== 0) rig.position.y = Math.abs(rig.position.y) < 1e-3 ? 0 : THREE.MathUtils.damp(rig.position.y, 0, 12, delta);
  }

  /** Takes a key or a mouse button that went down as game input, if it is that. A shortcut lets go of all of it: some systems never tell of a key lifted while meta is down. */
  #press(code: string, event: KeyboardEvent | MouseEvent): void {
    if (isShortcut(event)) return this.#letGo();
    if (!GAME_CODES.has(code)) return;
    this.#game.add(code);
    this.#fresh.add(code);
  }

  /** Lets go of all game input. */
  #letGo(): void {
    this.#game.clear();
    this.#fresh.clear();
  }

  /** Sets `input` by what is down now and what went down since the tick before. */
  #readInput(): void {
    const { move, keys } = this.input;
    // A key that was down when a field of the page took the focus is game input no longer.
    if (isTyping()) this.#letGo();
    keys.clear();
    for (const code of this.#game) keys.add(code);
    for (const code of this.#fresh) keys.add(code);
    this.#fresh.clear();
    const down = (...codes: string[]) => Number(codes.some((code) => keys.has(code)));
    let x = down('KeyD', 'ArrowRight') - down('KeyA', 'ArrowLeft');
    let y = down('KeyW', 'ArrowUp') - down('KeyS', 'ArrowDown');
    let length = Math.min(1, Math.hypot(x, y));
    const stick = this.#stick;
    const pushed = stick ? Math.hypot(stick.x, stick.y) : 0;
    if (stick && pushed > STICK_DEAD_ZONE) {
      [x, y] = [stick.x, -stick.y];
      length = Math.min(1, (pushed - STICK_DEAD_ZONE) / (STICK_TRAVEL - STICK_DEAD_ZONE));
    }
    const scale = length ? length / Math.hypot(x, y) : 0;
    [move[0], move[1]] = [x * scale, y * scale];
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
  interface WorldOptions {
    /** Where the person starts and which way they look. Left out, they start at 0,0 and look along -Z. */
    start?: Start;
  }
}
