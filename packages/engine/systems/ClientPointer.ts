// The pointer on panels (../nodes/UI): what the visitor points at and presses on a panel goes to the panel before it
// goes to the world. Which box is under the pointer and what is called there is ../extras/panels/panelHit; this says
// where the pointer is, and keeps what a panel takes from everybody else (`ClientControls.bind`, above them all).
//
// There are four pointers, and one points at a time:
// - THE MOUSE, while it is not captured: it points where it is, at a panel on the screen or in the world, as in a web
//   page. A click that a panel takes is the panel's and captures nothing; one that no panel takes captures the mouse
//   to look around, as ever.
// - THE RETICLE, the middle of the screen, while the mouse is captured. It aims as the camera turns. Over a panel whose
//   `interaction` is 'reticle' it enters and leaves boxes and presses them at once, as a button in a game. Over a
//   'cursor' panel it only offers it: "Use panel", and a click hands out the cursor.
// - THE CURSOR, which the click on an offered panel hands out where the reticle was. The mouse moves it and not the
//   look, and it presses whatever panel it is over. The mouse stays captured all along, so there is no wait to capture
//   it again: the cursor is the page's own, drawn here. A click off every panel, its panel going away or out of the
//   picture, and the capture ending (Escape) take it back.
// - A FINGER, on a touch screen. It presses the panel it lands on, of either kind, and while it is down it is the
//   pointer. A finger that lands where nothing takes a press goes on to look, as any other. One that lands in a box
//   that scrolls waits to see what it does, as a page's `touch-action: pan-y`: up or down scrolls the box and presses
//   nothing, sideways presses where it landed (a slider), and lifted without having moved it taps there.
//
// A panel on the screen is met first, the topmost of them, then the nearest panel in the world on the ray from the eye
// through the pointer, unless something solid stands in front of it: the ground and the boxes of ./ClientPhysics, and
// on the street the outsides of the blocks (`ClientStage.raycast`). What a block's program shows inside it hides no
// panel, since nothing answers a ray against it cheaply. Only panels with something for the pointer count (a handler,
// a hover or active style, or content to scroll, `interactive`): the pointer goes through a name over a head.
//
// A press a panel takes is nobody else's: no look, no step, and no `Mouse0` in what the program is given. The wheel
// over a box that scrolls scrolls it, and moves no camera.
//
// A block's program hears of all this by the handlers of the page's nodes it is drawn with: its bridge gives each node
// the handlers the program's node has, and those send the event to the program and stop it here, since the program's
// own side carries a press up through what the node is in itself. What is under the pointer, and where in its panel's
// pixels, is `hit` in every tick, and the screen's size `screen`.

import * as THREE from 'three';
import { ControlPriorities } from '../extras/world/ControlPriorities';
import { Layers } from '../extras/physics/layers';
import { land } from '../extras/world/relief';
import {
  PointerPath, findNodeAt, interactive, placeOf, rayPanel, screenPanel, screenRect, scrollAt, scrollBox, scrollerOf, styleOf,
  type PanelPoint, type ScreenRect,
} from '../extras/panels/panelHit';
import type { UI } from '../nodes/UI';
import type { UIView } from '../nodes/UIView';
import { System } from './System';

/** How far a finger moves, in CSS pixels, before it has done more than tap. */
const SLOP = 8;
/** CSS pixels the wheel scrolls for a line, when it counts in lines. */
const LINE = 16;
/** What the visitor is told while a panel is offered, and while the cursor is out. */
const USE = 'Use panel';
const LOOK = 'Click off the panel to look around';

/** What is under the pointer: the panel, its innermost box there, and where, in the panel's pixels from its top left. */
export interface PointerHit {
  ui: UI;
  node: UIView;
  x: number;
  y: number;
}

/** What `ClientPointer` emits. */
export interface PointerEvents {
  /** The cursor came, moved or went, or what the visitor is told changed. */
  changed: [];
}

/** A point on the screen, in CSS pixels from its top left. */
interface Point {
  x: number;
  y: number;
}

/** A finger that took a panel: where it is, and if it landed in a box that scrolls, where it landed and what it does there. */
interface Finger extends Point {
  id: number;
  gesture: { x: number; y: number; box: UIView; scrolling: boolean; row: number } | null;
}

const clamp = (value: number, most: number) => Math.min(most, Math.max(0, value));

/** The pointer as a system. It is registered right after the controls, whose bindings it is among. */
export class ClientPointer extends System<PointerEvents> {
  /** What is under the pointer as of this tick, or null: it is over no panel, or only offers one. */
  hit: PointerHit | null = null;
  /** The screen's size in CSS pixels, as of this tick. */
  readonly screen = { width: 0, height: 0 };
  /** The cursor, in CSS pixels from the screen's top left, while it is out. */
  cursor: Point | null = null;
  /** What the visitor is told to do with the pointer, or null for nothing. */
  hint: string | null = null;
  /** The boxes under the pointer. */
  readonly path = new PointerPath();

  /** The panel under the pointer, also one that is only offered. */
  #panel: UI | null = null;
  /** The panel the cursor is out for. */
  #focus: UI | null = null;
  #finger: Finger | null = null;
  /** The mouse while it is not captured and is over the canvas, in CSS pixels. */
  #mouse: Point | null = null;
  /** Whether the uncaptured mouse's press was a panel's: its click then captures nothing. */
  #mouseTook = false;
  #inside = false;
  #element!: HTMLElement;
  #marks: { cursor: HTMLElement; reticle: HTMLElement; hint: HTMLElement } | null = null;

  // Scratch of `#find`.
  readonly #ray = new THREE.Ray();
  readonly #low = new THREE.Ray();
  readonly #through = new THREE.Vector3();

  start(): void {
    this.#element = this.world.graphics.renderer.domElement;
    this.world.stage.on('gathered', (inside) => {
      this.#inside = inside;
    });
    this.world.controls.bind({
      priority: ControlPriorities.POINTER,
      consumes: true,
      onKeyDown: (code, held) => code === 'Mouse0' && !held && this.#click(),
      onKeyUp: (code) => {
        if (code === 'Mouse0' && !this.#finger) this.path.release();
      },
      onPointerMove: (dx, dy) => this.#move(dx, dy),
      onTouch: (event) => this.#land(event),
      onWheel: (event) => this.#wheel(event),
    });
    document.addEventListener('pointerlockchange', () => {
      if (this.#locked) return;
      this.#setCursor(null);
      if (!this.#finger) this.path.clear();
    });
    // The uncaptured mouse. Its listeners go first (capture), so that a click a panel took is nobody else's.
    this.#element.addEventListener('pointermove', (event) => {
      if (event.pointerType === 'mouse' && !this.#locked) this.#mouse = { x: event.clientX, y: event.clientY };
    });
    this.#element.addEventListener('pointerleave', (event) => {
      if (event.pointerType === 'mouse') this.#mouse = null;
    });
    this.#element.addEventListener('mousedown', (event) => {
      if (event.button !== 0 || this.#locked || this.#finger || !this.#mouse) return;
      this.path.set(this.#hitAt(this.#mouse));
      this.#mouseTook = this.path.press();
    }, { capture: true });
    document.addEventListener('mouseup', (event) => {
      if (event.button === 0 && this.#mouseTook) this.path.release();
    }, { capture: true });
    this.#element.addEventListener('click', (event) => {
      if (!this.#mouseTook) return;
      this.#mouseTook = false;
      event.stopImmediatePropagation();
    }, { capture: true });
    this.#element.addEventListener('pointermove', (event) => {
      const finger = this.#finger;
      if (finger?.id !== event.pointerId) return;
      [finger.x, finger.y] = [event.clientX, event.clientY];
    });
    for (const end of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) {
      this.#element.addEventListener(end, (event) => this.#lift(event, end === 'pointerup'));
    }
    // Nothing tells the page of a button lifted while it was not looking.
    window.addEventListener('blur', () => this.path.release());
    this.#marks = this.#makeMarks();
  }

  /** Has the pointer point where it is now: what it is over is entered and left, and what the visitor is told is said. */
  update(): void {
    this.screen.width = window.innerWidth;
    this.screen.height = window.innerHeight;
    const focus = this.#focus;
    if (this.cursor && !(focus?.mounted && this.#shown(focus))) this.#setCursor(null);
    if (this.cursor) {
      this.cursor.x = clamp(this.cursor.x, this.screen.width);
      this.cursor.y = clamp(this.cursor.y, this.screen.height);
    }
    const finger = this.#finger;
    if (!finger?.gesture || !this.#follow(finger)) {
      const point = finger ?? (this.#locked ? (this.cursor ?? this.#middle) : this.#mouse);
      this.path.set(point ? this.#hitAt(point) : this.#miss());
    }
    // Clicking off a panel cannot turn the camera while a block steers it.
    const look = this.cursor && !this.world.interiors.steering;
    this.#tell(look ? LOOK : this.#offered ? USE : null);
    // The page's own arrow over what the uncaptured mouse can press.
    const hand = !this.#locked && this.hit !== null ? 'pointer' : '';
    if (this.#element.style.cursor !== hand) this.#element.style.cursor = hand;
    this.#draw();
  }

  /** Whether the mouse is captured. */
  get #locked(): boolean {
    return document.pointerLockElement === this.#element;
  }

  get #middle(): Point {
    return { x: this.screen.width / 2, y: this.screen.height / 2 };
  }

  /** A 'cursor' panel under the reticle, which a click hands the cursor out for. */
  get #offered(): UI | null {
    const panel = this.#panel;
    return panel && !this.cursor && !this.#finger && this.#locked && styleOf(panel).interaction !== 'reticle' ? panel : null;
  }

  /** The captured mouse's left button went down. Whether it is the pointer's: then it is nothing else. */
  #click(): boolean {
    if (!this.#locked || this.#finger) return false;
    const offered = this.#offered;
    if (offered) {
      this.#setCursor(this.#middle, offered);
      return true;
    }
    if (!this.cursor) return this.path.press();
    // A mouse move can cross onto another panel between the last frame and this press.
    this.path.set(this.#hitAt(this.cursor));
    // Off every panel, the cursor goes back. On one, it is pressed whether or not anything takes it, and goes with it.
    if (!this.#panel) this.#setCursor(null);
    else {
      if (styleOf(this.#panel).interaction !== 'reticle') this.#focus = this.#panel;
      this.path.press(true);
    }
    return true;
  }

  /** The captured mouse moved. Whether that moves the cursor, and so not the look. */
  #move(dx: number, dy: number): boolean {
    const { cursor } = this;
    if (!cursor) return false;
    cursor.x = clamp(cursor.x + dx, this.screen.width);
    cursor.y = clamp(cursor.y + dy, this.screen.height);
    this.#draw();
    return true;
  }

  /** A finger came down on the canvas. Whether a panel takes it: then it neither looks nor pinches. */
  #land(event: PointerEvent): boolean {
    if (this.#finger) return false;
    const at = { x: event.clientX, y: event.clientY };
    const node = this.#hitAt(at);
    if (!node) return false;
    const box = scrollerOf(node);
    if (box) {
      this.#finger = { id: event.pointerId, ...at, gesture: { ...at, box, scrolling: false, row: this.hit!.y } };
      return true;
    }
    this.path.set(node);
    if (!this.path.press()) {
      this.path.set(this.#miss());
      return false;
    }
    this.#finger = { id: event.pointerId, ...at, gesture: null };
    return true;
  }

  /** A finger went up, or was taken away. One in a box that scrolls that never moved taps where it is. */
  #lift(event: PointerEvent, up: boolean): void {
    const finger = this.#finger;
    if (finger?.id !== event.pointerId) return;
    this.#finger = null;
    if (up && finger.gesture && !finger.gesture.scrolling) {
      this.path.set(this.#hitAt(finger));
      this.path.press();
    }
    this.path.release();
    this.path.set(this.#miss());
  }

  /** Follows a finger that landed in a box that scrolls. True while it scrolls or has not chosen, and so presses nothing. */
  #follow(finger: Finger): boolean {
    const gesture = finger.gesture!;
    const [dx, dy] = [finger.x - gesture.x, finger.y - gesture.y];
    if (!gesture.scrolling) {
      if (Math.abs(dy) > SLOP && Math.abs(dy) >= Math.abs(dx)) gesture.scrolling = true;
      else if (Math.abs(dx) > SLOP) {
        // Sideways: it presses where it landed, and from now on it is the pointer as on any panel.
        finger.gesture = null;
        this.path.set(this.#hitAt(gesture));
        this.path.press();
        return false;
      } else return true;
    }
    // The content goes with the finger, a pixel of the panel for each it moved over it.
    this.path.set(null);
    this.#hitAt(finger);
    const { hit } = this;
    if (hit && hit.ui === gesture.box.ui) {
      scrollBox(gesture.box, 0, gesture.row - hit.y);
      gesture.row = hit.y;
    }
    this.hit = null;
    return true;
  }

  /** The wheel turned. Whether it scrolls a box under the pointer: then it is the box's alone. */
  #wheel(event: WheelEvent): boolean {
    const { hit } = this;
    if (!hit) return false;
    const unit = event.deltaMode === 1 ? LINE : event.deltaMode === 2 ? hit.ui.box.height : 1;
    return scrollAt(hit.ui, hit.x, hit.y, event.deltaX * unit, event.deltaY * unit);
  }

  /** The pointer is over no panel. */
  #miss(): null {
    this.#panel = null;
    this.hit = null;
    return null;
  }

  /** The innermost box under a point of the screen, with what `hit` says of it, or null where it is over no panel or only offers one. */
  #hitAt(point: Point): UIView | null {
    this.#miss();
    const found = this.#find(point);
    if (!found) return null;
    this.#panel = found.ui;
    if (this.#offered) return null;
    const node = findNodeAt(found.ui, found.x, found.y);
    if (node) this.hit = { ui: found.ui, node, x: found.x, y: found.y };
    return node;
  }

  /** Whether a panel is in this tick's picture. */
  #shown(ui: UI): boolean {
    return ui.ctx?.root.picture === (this.#inside ? 'inside' : 'street');
  }

  /** The panels the pointer may be over: those in the picture that it does not go through. */
  *#panels(): Generator<UI> {
    const all = (this.world.panels as { all?: Iterable<UI> }).all ?? [];
    for (const ui of all) if (ui.mounted && this.#shown(ui) && styleOf(ui).pointerEvents !== 'none') yield ui;
  }

  /** The panel under a point of the screen, and where on it: the topmost on the screen, else the nearest in the world that nothing solid hides. */
  #find(point: Point): (PanelPoint & { ui: UI }) | null {
    const { width, height } = this.screen;
    let top: (PanelPoint & { ui: UI }) | null = null;
    let topRank = -Infinity;
    const world: (PanelPoint & { ui: UI })[] = [];
    let ray: THREE.Ray | null = null;
    for (const ui of this.#panels()) {
      if (styleOf(ui).space === 'screen') {
        const rect = (ui as { screenRect?: ScreenRect }).screenRect ?? screenRect(ui, width, height);
        const at = screenPanel(ui, rect, point.x, point.y);
        // Of two as high, the later is drawn over the other.
        const rank = styleOf(ui).zIndex ?? 0;
        if (at && rank >= topRank && interactive(ui)) [top, topRank] = [{ ...at, ui }, rank];
      } else {
        ray ??= this.#rayThrough(point);
        const at = rayPanel(ui, this.#lowered(ray, ui).origin, ray.direction);
        if (at) world.push({ ...at, ui });
      }
    }
    if (top) return top;
    world.sort((a, b) => a.distance - b.distance);
    const nearest = world.find(({ ui }) => interactive(ui));
    return nearest && ray && !this.#hidden(ray, nearest) ? nearest : null;
  }

  /** A ray as it meets a panel where that stands: on the street it is drawn as much higher as the land is there, so the ray goes by that much lower. */
  #lowered({ origin, direction }: THREE.Ray, ui: UI): THREE.Ray {
    const { origin: from } = this.#low.set(origin, direction);
    if (!this.#inside) from.y -= land.rise(...placeOf(ui));
    return this.#low;
  }

  /** The ray from the eye through a point of the screen, in the world. */
  #rayThrough(point: Point): THREE.Ray {
    const { view } = this.world.graphics;
    const { width, height } = this.screen;
    this.#ray.origin.setFromMatrixPosition(view.matrixWorld);
    this.#through.set((point.x / Math.max(width, 1)) * 2 - 1, 1 - (point.y / Math.max(height, 1)) * 2, 0.5).unproject(view);
    this.#ray.direction.subVectors(this.#through, this.#ray.origin).normalize();
    return this.#ray;
  }

  /** Whether something solid stands on the ray nearer than `distance` metres. */
  #hidden(ray: THREE.Ray, { ui, distance }: { ui: UI; distance: number }): boolean {
    const near = distance - 1e-3;
    if (near <= 0) return false;
    // The ground, and the boxes in the way of a camera, which a ray meets also from within, as the walls of a block one is in. On the street the ground is another than the plain that is met there.
    const { origin, direction } = this.#lowered(ray, ui);
    if (this.world.physics.raycast(origin, direction, near, this.#inside ? undefined : Layers.block) !== undefined) return true;
    return !this.#inside && !!this.world.stage.geometry && this.world.stage.raycast(ray, 0, near) !== undefined;
  }

  #setCursor(cursor: Point | null, focus: UI | null = null): void {
    if (!cursor && !this.cursor) return;
    this.cursor = cursor && { ...cursor };
    this.#focus = cursor ? focus : null;
    // The press of the reticle that handed it out, if any, is over.
    this.path.clear();
    this.emit('changed');
  }

  #tell(hint: string | null): void {
    if (hint === this.hint) return;
    this.hint = hint;
    this.emit('changed');
  }

  /** The page's marks of the pointer: the cursor, a dot in the middle while the reticle is over a panel, and what the visitor is told. */
  #makeMarks(): { cursor: HTMLElement; reticle: HTMLElement; hint: HTMLElement } {
    const mark = (style: Partial<CSSStyleDeclaration>) => {
      const element = document.createElement('div');
      Object.assign(element.style, { position: 'fixed', left: '0', top: '0', pointerEvents: 'none', zIndex: '4', display: 'none' }, style);
      document.body.append(element);
      return element;
    };
    const dot = (size: number) => ({ width: `${size}px`, height: `${size}px`, margin: `${-size / 2}px 0 0 ${-size / 2}px`, borderRadius: '50%' });
    return {
      cursor: mark({ ...dot(12), background: '#fff', border: '2px solid #0a0f18', boxSizing: 'border-box' }),
      reticle: mark({ ...dot(6), left: '50%', top: '50%', background: '#fff', boxShadow: '0 0 0 1.5px #0a0f18' }),
      hint: mark({ left: '50%', top: 'calc(50% + 24px)', translate: '-50% 0', color: '#fff', fontSize: '14px', fontWeight: '550', whiteSpace: 'nowrap', textShadow: '0 1px 4px #000, 0 0 12px #000' }),
    };
  }

  /** Shows the marks as they are now. */
  #draw(): void {
    const marks = this.#marks;
    if (!marks) return;
    const { cursor } = this;
    marks.cursor.style.display = cursor ? 'block' : 'none';
    if (cursor) marks.cursor.style.transform = `translate(${cursor.x}px, ${cursor.y}px)`;
    marks.reticle.style.display = !cursor && this.#locked && this.#panel ? 'block' : 'none';
    const said = marks.hint.dataset.said ?? '';
    if (said !== (this.hint ?? '')) {
      marks.hint.dataset.said = this.hint ?? '';
      marks.hint.replaceChildren();
      if (this.hint === USE) {
        const cap = document.createElement('kbd');
        cap.textContent = 'Click';
        marks.hint.append(cap, ' ');
      }
      if (this.hint) marks.hint.append(this.hint);
    }
    marks.hint.style.display = this.hint ? 'block' : 'none';
    // Under the middle of the screen while the reticle offers a panel, and low on it, clear of the panel, while the cursor is out.
    marks.hint.style.top = cursor ? 'calc(100% - 120px)' : 'calc(50% + 24px)';
  }
}

declare module '../World' {
  interface Systems {
    pointer: ClientPointer;
  }
}
