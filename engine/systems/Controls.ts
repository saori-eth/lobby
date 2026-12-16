// What the person asks for, read from the keyboard and the mouse, or from two thumbs, which stand in for a
// headset. This moves nothing. It says what is asked, and ./Player has the person do it.
//
// Touch: a stick stays in the lower left corner, where index.html puts it, and does not appear
// wherever the thumb lands. A finger that lands on it steers, and any other finger turns the view.
// Pushing the stick to its edge runs. Two fingers beside it pinch, which moves the camera in and out, and
// the button in the lower right corner is the space bar, and the F key when it is tapped twice.
//
// WHO HAS THEM. Whoever wants the keys or the view binds (`bind`), with a priority. A key goes to the
// highest first, who may keep it from everybody below, and the highest that writes a camera has the picture
// drawn from it. The person is the lowest. The program of the block they are in may hold them (./Interiors)
// and is above: then nothing they press moves them here or means anything else to the page, but for the
// mouse, which goes on turning their look. When the view changes hands the picture is not cut: it goes from
// where it was to where the new one has it.
//
// The program is given what they press (`given`), and that is game input alone: never a key that is typed
// into the page's own fields, nor one that goes with ctrl, alt or meta, and never Escape, which is how the
// person asks for themselves back (`back`).

import * as THREE from 'three';
import { System } from '../core/System';
import type { MovementInput } from '../player/PlayerBody';
import { KEY_CODES } from '../sandbox/wire';

/** Radians per CSS pixel of the mouse's travel. */
const LOOK_SPEED = 0.0022;
/** The same for a finger: a thumb sweeps far fewer pixels than a mouse. */
const TOUCH_LOOK_SPEED = 0.005;
/** Metres the camera goes out per CSS pixel that the wheel scrolls, and that two fingers come closer. */
const WHEEL_ZOOM = 0.01;
const PINCH_ZOOM = 0.04;
/** How soon the jump button has to go down again to be F, in milliseconds. */
const DOUBLE_JUMP = 400;
/** Per second: how quickly the picture gets to a view that has just been given it. */
const CAMERA_RETURN = 10;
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

const STRAIGHT = new THREE.Quaternion();

const HINT_TOUCH = 'stick to move · push it far to speed up · drag anywhere else to look · pinch to move the camera · button to jump · tap it twice to fly';

/** The finger that steers, and where the knob is from the stick's centre, in CSS pixels. */
interface Stick {
  pointer: number;
  centerX: number;
  centerY: number;
  x: number;
  y: number;
}

/** A finger that turns the view, and where it was when it last did. */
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

/** A view the picture can be drawn from, in the world. Whoever has one to show writes it here, and sets `write` for as long as it is to be shown. */
export interface ControlCamera {
  write: boolean;
  readonly position: THREE.Vector3;
  readonly quaternion: THREE.Quaternion;
  /** The vertical field of view in degrees. */
  fov: number;
}

/** What somebody who binds wants of what is pressed. Whatever it returns true for is kept from everybody below. */
export interface Binding {
  /** One of `ControlPriorities` (../lib/control-priorities). Of two that are equal the one that bound first is asked first. */
  priority: number;
  /** A key of `KEY_CODES` went down, by its code, or is `held` and repeats. */
  onKeyDown?(code: string, held: boolean): boolean;
  /** The wheel or two fingers move the camera in or out. */
  onZoom?(): boolean;
}

/** What `bind` gives. */
export interface ControlBinding {
  readonly camera: ControlCamera;
  /** Whether the picture is drawn from `camera`: it is written, and nobody above writes theirs. */
  readonly active: boolean;
}

/** What `Controls` emits. */
export interface ControlsEvents {
  /** The person asks for themselves back: they pressed Escape, or the page's own button for it. It is emitted whether or not anything holds them. */
  back: [];
}

/**
 * The controls as a system. `init` begins to listen to the keyboard, the mouse and fingers; every tick's
 * `update` says what they ask for, and its `lateUpdate` puts the camera that is drawn with where the
 * highest binding has it.
 */
export class Controls extends System<ControlsEvents> {
  /** How the person asks to be moved, as of this tick's `update`. */
  readonly input: MovementInput = { x: 0, z: 0, lift: 0, boost: 0, crouch: false };

  /** Whether they ask to see themselves from the front. */
  lookBack = false;

  // What was asked since somebody last did it and set it to nothing again.
  /** How far the view is to turn, in radians to the right and down. */
  lookX = 0;
  lookY = 0;
  /** How far the camera is to go out, in metres. */
  zoom = 0;
  /** Whether to change between the first and the third person, and between walking and flying. */
  viewPressed = false;
  flightPressed = false;

  /**
   * What the person presses, for the program of the block they are in, as of this tick's `update`. `move` is
   * where they steer by the keys or the stick: x to the right and y forwards, together no longer than 1.
   * `keys` is the codes that are down (`KEY_CODES` in ../sandbox/wire), with every one that went down since
   * the tick before, so that a press shorter than a tick is there for one.
   */
  readonly given: { readonly move: [number, number]; readonly keys: Set<string> } = { move: [0, 0], keys: new Set() };

  /** Everybody who is bound, the highest first. */
  readonly #bindings: (Binding & { readonly camera: ControlCamera })[] = [];

  /** Whose view the picture was last drawn from. */
  #shown: ControlCamera | undefined;

  /** How far the picture is from that view, having been drawn from another: a way, a turn after the view's own, and degrees. All of it fades. */
  readonly #gap = { position: new THREE.Vector3(), quaternion: new THREE.Quaternion(), fov: 0 };

  /** The game input that is down, and what of it went down since the last tick. */
  readonly #game = new Set<string>();
  readonly #fresh = new Set<string>();

  /** When the pointer lock ended with the page in focus, until that is taken for Escape or for nothing, in the milliseconds of `performance.now`. */
  #unlockedAt: number | null = null;

  /** The codes of the keys that are down. */
  readonly #keys = new Set<string>();

  /** Whether the pointer that last went down on the canvas was a finger. */
  #touching = false;

  /** The finger on the stick, while there is one, and the fingers beside it: one turns the view, and the first two pinch. */
  #stick: Stick | null = null;
  #pans: Pan[] = [];

  /** When the jump button last went down, in the milliseconds of `performance.now`. */
  #jumpAt = -Infinity;

  readonly #hint = document.getElementById('hint');
  readonly #stickBase = document.getElementById('stick');
  readonly #stickKnob = document.getElementById('stick-knob');

  /** Begins to listen to the keyboard, the mouse and fingers. */
  init(): void {
    const element = this.world.graphics.renderer.domElement;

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
      if (escape || isTyping() || isField(event.composedPath()[0])) return;
      // A shortcut lets go of all game input: some systems never tell of a key lifted while meta is down.
      if (isShortcut(event)) return this.#letGo();
      // Whoever keeps a key has it for themselves: Tab then goes to no button of the page. And Space is
      // the jump of somebody who has just clicked a button, not another click.
      if (this.#press(event.code, event.repeat) || event.code === 'Space') event.preventDefault();
    });
    window.addEventListener('keyup', (event) => {
      if (event.code === 'Space' && !isField(event.composedPath()[0])) event.preventDefault();
      this.#lift(event.code);
    });
    document.addEventListener('mousedown', (event) => {
      if (document.pointerLockElement !== element) return;
      if (isShortcut(event)) return this.#letGo();
      this.#press(`Mouse${event.button}`);
    });
    document.addEventListener('mouseup', (event) => this.#lift(`Mouse${event.button}`));
    element.addEventListener('wheel', (event) => {
      event.preventDefault();
      this.#zoom(event.deltaY * WHEEL_ZOOM);
    }, { passive: false });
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
      } else {
        this.#pans.push({ pointer: event.pointerId, x: event.clientX, y: event.clientY });
      }
    });
    element.addEventListener('pointermove', (event) => {
      const stick = this.#stick;
      if (stick?.pointer === event.pointerId) {
        steer(stick, event.clientX, event.clientY);
        this.#drawStick();
        return;
      }
      const pans = this.#pans;
      const pan = pans.find(({ pointer }) => pointer === event.pointerId);
      if (!pan) return;
      const { x, y } = pan;
      const spread = this.#spread();
      [pan.x, pan.y] = [event.clientX, event.clientY];
      if (pans.length === 1) this.#look(pan.x - x, pan.y - y, TOUCH_LOOK_SPEED);
      else this.#zoom((spread - this.#spread()) * PINCH_ZOOM);
    });
    const lift = (event: PointerEvent) => {
      if (this.#stick?.pointer === event.pointerId) {
        this.#stick = null;
        this.#drawStick();
      }
      this.#pans = this.#pans.filter(({ pointer }) => pointer !== event.pointerId);
    };
    element.addEventListener('pointerup', lift);
    element.addEventListener('pointercancel', lift);
    element.addEventListener('lostpointercapture', lift);
    const jump = document.getElementById('jump');
    jump?.addEventListener('pointerdown', (event) => {
      jump.setPointerCapture(event.pointerId);
      this.setJump(true);
    });
    for (const end of ['pointerup', 'pointercancel', 'lostpointercapture']) jump?.addEventListener(end, () => this.setJump(false));
    // A page that scrolls, zooms or opens a menu under a thumb is no use as a controller. CSS says
    // the same (`touch-action`), but not every browser heeds it for every gesture.
    for (const part of [element, jump]) {
      part?.addEventListener('touchstart', (event) => event.preventDefault(), { passive: false });
      part?.addEventListener('contextmenu', (event) => event.preventDefault());
    }

    // Nothing tells the page of a key or a finger lifted while it was not looking.
    const letGo = () => {
      this.#keys.clear();
      this.#letGo();
      this.#unlockedAt = null;
      this.#stick = null;
      this.#pans = [];
      this.#drawStick();
    };
    window.addEventListener('blur', letGo);
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) letGo();
    });
  }

  /** Has somebody take part in what is pressed and in what is drawn (see `Binding`), until the world ends. */
  bind(binding: Binding): ControlBinding {
    const camera: ControlCamera = { write: false, position: new THREE.Vector3(), quaternion: new THREE.Quaternion(), fov: 0 };
    this.#bindings.push({ ...binding, camera });
    this.#bindings.sort((a, b) => b.priority - a.priority);
    const writer = () => this.#writer();
    return { camera, get active() { return writer() === camera; } };
  }

  /** The jump button goes down or up: it is the space bar, also to a program, and twice quickly it starts or stops flying as F does. */
  setJump(down: boolean): void {
    if (!down) return this.#lift('Space');
    const now = performance.now();
    const twice = now - this.#jumpAt < DOUBLE_JUMP;
    this.#jumpAt = twice ? -Infinity : now;
    if (!this.#press('Space') && twice) this.flightPressed = true;
  }

  /** Says what the person asks for in this tick, by what is down. */
  update(): void {
    if (this.#unlockedAt !== null && performance.now() - this.#unlockedAt >= UNLOCK_SETTLE_MS) {
      this.#unlockedAt = null;
      if (document.hasFocus()) this.emit('back');
    }
    this.#readGiven();
    const { input } = this;
    const down = (...codes: string[]) => Number(codes.some((code) => this.#keys.has(code)));
    const stick = this.#pushed();
    input.x = stick ? stick.x : down('KeyD', 'ArrowRight') - down('KeyA', 'ArrowLeft');
    input.z = stick ? stick.y : down('KeyS', 'ArrowDown') - down('KeyW', 'ArrowUp');
    // A tap on Space that was over before this tick is a jump all the same.
    input.lift = Math.max(down('Space'), Number(this.given.keys.has('Space'))) - down('KeyC');
    input.boost = stick ? THREE.MathUtils.smoothstep(Math.hypot(stick.x, stick.y), 0.7, STICK_RUN) : down('ShiftLeft', 'ShiftRight');
    input.crouch = down('KeyC') > 0;
    this.lookBack = down('KeyQ') > 0;
  }

  /**
   * Puts the camera that is drawn with where the highest binding that writes one has it. When that is
   * another one than before, the picture goes there from where it was, and keeps up with a view that moves
   * meanwhile. A view is written before this phase of the tick.
   */
  lateUpdate(delta: number): void {
    const claim = this.#writer();
    if (!claim) return;
    const { view } = this.world.graphics;
    const gap = this.#gap;
    if (this.#shown && this.#shown !== claim) {
      gap.position.subVectors(view.position, claim.position);
      gap.quaternion.copy(claim.quaternion).invert().multiply(view.quaternion);
      gap.fov = view.fov - claim.fov;
    }
    this.#shown = claim;
    const fade = Math.exp(-CAMERA_RETURN * delta);
    gap.position.multiplyScalar(fade);
    gap.quaternion.slerp(STRAIGHT, 1 - fade);
    gap.fov *= fade;
    if (gap.position.lengthSq() < 1e-6 && gap.quaternion.angleTo(STRAIGHT) < 1e-3 && Math.abs(gap.fov) < 1e-2) {
      gap.position.set(0, 0, 0);
      gap.quaternion.identity();
      gap.fov = 0;
    }
    view.position.copy(claim.position).add(gap.position);
    view.quaternion.copy(claim.quaternion).multiply(gap.quaternion);
    if (view.fov !== claim.fov + gap.fov) {
      view.fov = claim.fov + gap.fov;
      view.updateProjectionMatrix();
    }
    view.updateMatrixWorld();
  }

  /** The view of the highest binding that writes one. */
  #writer(): ControlCamera | undefined {
    return this.#bindings.find(({ camera }) => camera.write)?.camera;
  }

  /** Takes a key or a mouse button that went down, or is `held` and repeats, and says whether somebody who is bound keeps it. */
  #press(code: string, held = false): boolean {
    // Also when somebody keeps it: if they let go of the person while it is down, it goes on as theirs.
    this.#keys.add(code);
    if (!GAME_CODES.has(code)) return false;
    if (!held) {
      this.#game.add(code);
      this.#fresh.add(code);
    }
    if (this.#bindings.some((binding) => binding.onKeyDown?.(code, held))) return true;
    if (!held && code === 'KeyF') this.flightPressed = true;
    if (!held && code === 'KeyV') this.viewPressed = true;
    return false;
  }

  #lift(code: string): void {
    this.#keys.delete(code);
    this.#game.delete(code);
  }

  /** Lets go of all game input. */
  #letGo(): void {
    this.#game.clear();
    this.#fresh.clear();
  }

  /** How far the stick is pushed, 1 at its edge, x to the right and y backwards, or null while no finger has pushed it anywhere. */
  #pushed(): { x: number; y: number } | null {
    const stick = this.#stick;
    const pushed = stick ? Math.hypot(stick.x, stick.y) : 0;
    if (!stick || pushed <= STICK_DEAD_ZONE) return null;
    const length = Math.min(1, (pushed - STICK_DEAD_ZONE) / (STICK_TRAVEL - STICK_DEAD_ZONE));
    return { x: (stick.x / pushed) * length, y: (stick.y / pushed) * length };
  }

  /** Sets `given` by what is down now and what went down since the tick before. */
  #readGiven(): void {
    const { move, keys } = this.given;
    // A key that was down when a field of the page took the focus is game input no longer.
    if (isTyping()) this.#letGo();
    keys.clear();
    for (const code of this.#game) keys.add(code);
    for (const code of this.#fresh) keys.add(code);
    this.#fresh.clear();
    const down = (...codes: string[]) => Number(codes.some((code) => keys.has(code)));
    const stick = this.#pushed();
    const x = stick ? stick.x : down('KeyD', 'ArrowRight') - down('KeyA', 'ArrowLeft');
    const y = stick ? -stick.y : down('KeyW', 'ArrowUp') - down('KeyS', 'ArrowDown');
    const longest = Math.max(1, Math.hypot(x, y));
    [move[0], move[1]] = [x / longest, y / longest];
  }

  /** Has the view turn by a pointer's travel of `dx` by `dy` CSS pixels, at `speed` radians a pixel. */
  #look(dx: number, dy: number, speed: number): void {
    this.lookX += dx * speed;
    this.lookY += dy * speed;
  }

  /** Has the camera go out by `metres`, unless somebody who is bound keeps that. */
  #zoom(metres: number): void {
    if (!this.#bindings.some((binding) => binding.onZoom?.())) this.zoom += metres;
  }

  /** How far the two fingers that pinch are apart, in CSS pixels. */
  #spread(): number {
    const [one, two] = this.#pans;
    return one && two ? Math.hypot(one.x - two.x, one.y - two.y) : 0;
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
