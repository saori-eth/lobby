// What the pointer is over on a panel, and what it calls there (../../systems/ClientPointer). None of it reads the page:
// it is handed a ray in the world or a point on the screen and answers in pixels of the panel, so it is tested alone.
//
// A panel in the world is met where a ray crosses its plane, from either side, by the corner and the two sides the
// panels' drawing last worked out for it (`UI.face`). A panel on the screen is met within its rectangle of CSS pixels,
// which are its own pixels. In a panel the node under a point is the innermost box that is shown there, as a page finds
// it: the topmost of what is in a box first, through what a box has scrolled, never past the edge of a box that clips,
// and never in a box whose `pointerEvents` is 'none' or anything in it, which the pointer goes through.
//
// `PointerPath` is the boxes under the pointer, from the panel to the innermost, and what is called on them as it
// changes: leave for each box the pointer went out of, from the innermost out, then enter for each it came into, from
// the outermost in; down from the innermost out until a handler stops it, and up after it the same way through the boxes
// it went down on. It marks them `hovered` and `pressed` as it goes, which their hover and active styles follow.

import { Vector3 } from 'three';
import type { NodePointerEvent, NodePointerHandler } from '../../nodes/Node';
import type { UI } from '../../nodes/UI';
import type { UIView } from '../../nodes/UIView';
import type { Length, NodeStyle } from './panelStyle';

/** A rectangle of CSS pixels on the screen, from its top left. */
export interface ScreenRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** Where on a panel something is, in its pixels from its top left, and for a ray how far along it, in metres. */
export interface PanelPoint {
  x: number;
  y: number;
  distance: number;
}

/**
 * What the pointer reads of a box beyond its style, where the box has it: how far its content has scrolled and how
 * large that content is, and whether the pointer is over it or presses it, which the box shows by its states.
 */
interface PointedBox {
  /** The style it is drawn with now: its own, with its states laid over and its transitions on their way. */
  look?: Partial<NodeStyle>;
  scrollTop?: number;
  scrollLeft?: number;
  scrollHeight?: number;
  scrollWidth?: number;
  hovered?: boolean;
  pressed?: boolean;
}

type Box = UIView & PointedBox;

/** A box's style as the pointer reads it: as it is drawn now, where the box says, and else its own. */
export const styleOf = (view: UIView): Partial<NodeStyle> => (view as Box).look ?? (view.style as unknown as Partial<NodeStyle>);
const style = styleOf;

/** A length of a box's own size, as a transform's move is. */
const length = (value: Length | undefined, whole: number): number => (Array.isArray(value) ? (value[0] / 100) * whole : ((value as number | undefined) ?? 0));

const toPoint = new Vector3();
const normal = new Vector3();

/** The place on the ground that the middle of a panel in the world is over, and how high over it that is. */
export function placeOf({ corner, right, down, box: { width, height } }: Pick<UI, 'corner' | 'right' | 'down' | 'box'>): [x: number, z: number, up: number] {
  return [corner.x + (right.x * width + down.x * height) / 2, corner.z + (right.z * width + down.z * height) / 2, corner.y + (right.y * width + down.y * height) / 2];
}

/** Where a ray from `origin` along `direction` (of length 1) crosses a panel in the world, or null if it misses it. */
export function rayPanel(ui: Pick<UI, 'corner' | 'right' | 'down' | 'box'>, origin: Vector3, direction: Vector3): PanelPoint | null {
  const { corner, right, down } = ui;
  normal.crossVectors(right, down);
  const facing = normal.dot(direction);
  if (Math.abs(facing) < 1e-12) return null;
  const distance = toPoint.subVectors(corner, origin).dot(normal) / facing;
  if (!(distance >= 0)) return null;
  toPoint.copy(origin).addScaledVector(direction, distance).sub(corner);
  const x = toPoint.dot(right) / right.lengthSq();
  const y = toPoint.dot(down) / down.lengthSq();
  const { width, height } = ui.box;
  return x >= 0 && y >= 0 && x <= width && y <= height ? { x, y, distance } : null;
}

/**
 * Where a panel on the screen stands, in CSS pixels, by its `anchor`, `offset` and `pivot`, for a screen of this
 * size. The panels' drawing may say it itself; this is the same rule.
 */
export function screenRect(ui: UI, width: number, height: number): ScreenRect {
  const { anchor = [0, 0], offset = [0, 0], pivot = [0.5, 0.5] } = style(ui);
  const { width: w, height: h } = ui.box;
  return { left: anchor[0] * width + offset[0] - pivot[0] * w, top: anchor[1] * height + offset[1] - pivot[1] * h, width: w, height: h };
}

/** Where a point of the screen is on a panel standing at `rect`, or null if it is not on it. A CSS pixel is a pixel of the panel. */
export function screenPanel(ui: Pick<UI, 'box'>, rect: ScreenRect, x: number, y: number): PanelPoint | null {
  const px = ((x - rect.left) * ui.box.width) / Math.max(rect.width, 1e-9);
  const py = ((y - rect.top) * ui.box.height) / Math.max(rect.height, 1e-9);
  return px >= 0 && py >= 0 && px <= ui.box.width && py <= ui.box.height ? { x: px, y: py, distance: 0 } : null;
}

/** Whether the pointer goes through a box and everything in it. */
const passed = (view: UIView): boolean => style(view).display === 'none' || style(view).pointerEvents === 'none';

/** The boxes in a box, the topmost first: by `zIndex`, an absolute box over the rest, and of the same, the later. */
function topmostFirst(view: UIView): UIView[] {
  const rank = (child: UIView) => (style(child).zIndex ?? 0) * 2 + (style(child).position === 'absolute' ? 1 : 0);
  return view.boxes
    .map((child, order) => ({ child, order, rank: rank(child) }))
    .sort((a, b) => b.rank - a.rank || b.order - a.order)
    .map(({ child }) => child);
}

/** A point of a box's parent's pixels in the box's own, before its transform moved and scaled it about its middle. Null where it is scaled to nothing. */
function untransform(view: UIView, x: number, y: number): [number, number] | null {
  const transform = style(view).transform;
  if (!transform) return [x, y];
  const [tx, ty, sx, sy] = transform;
  if (!sx || !sy) return null;
  const { left, top, width, height } = view.box;
  const [cx, cy] = [left + width / 2, top + height / 2];
  return [cx + (x - length(tx, width) - cx) / sx, cy + (y - length(ty, height) - cy) / sy];
}

/** Whether a box draws nothing of what is in it past its own edge. A panel never does. */
const clips = (view: UIView): boolean => view.isPanel || style(view).overflow === 'hidden' || style(view).overflow === 'scroll';

/** The innermost box under a point of a panel, in its pixels, or null where the pointer goes through it there. */
export function findNodeAt(ui: UI, x: number, y: number): UIView | null {
  return find(ui, x, y);
}

function find(view: UIView, x: number, y: number): UIView | null {
  if (passed(view)) return null;
  const at = untransform(view, x, y);
  if (!at) return null;
  [x, y] = at;
  const { left, top, width, height } = view.box;
  const within = x >= left && y >= top && x <= left + width && y <= top + height;
  if (!within && clips(view)) return null;
  // Only a box that scrolls is moved by what it has scrolled.
  const box = view as Box;
  const scrolled = style(view).overflow === 'scroll';
  const [inX, inY] = scrolled ? [x + (box.scrollLeft ?? 0), y + (box.scrollTop ?? 0)] : [x, y];
  for (const child of topmostFirst(view)) {
    const hit = find(child, inX, inY);
    if (hit) return hit;
  }
  return within ? view : null;
}

/** How far what is in a box reaches, from its top left, with its padding after it, where the box does not say itself. */
function extent(view: UIView, axis: 'x' | 'y'): number {
  const { box } = view;
  const padding = style(view).padding ?? 0;
  const [, right, bottom] = (Array.isArray(padding) && padding.length === 4 ? padding : [padding, padding, padding, padding]) as readonly Length[];
  let reach = 0;
  for (const child of view.boxes) {
    if (style(child).display === 'none') continue;
    reach = Math.max(reach, axis === 'x' ? child.box.left + child.box.width - box.left : child.box.top + child.box.height - box.top);
  }
  return reach + length(axis === 'x' ? right : bottom, box.width);
}

/** How far a box's content can scroll, down and to the right. */
function range(box: Box): { down: number; across: number } {
  const [high, wide] = [box.scrollHeight ?? extent(box, 'y'), box.scrollWidth ?? extent(box, 'x')];
  return { down: Math.max(0, high - box.box.height), across: Math.max(0, wide - box.box.width) };
}

/** Whether a box is one the pointer scrolls: it scrolls, and has more in it than it shows. */
export function scrolls(view: UIView): boolean {
  if (style(view).overflow !== 'scroll') return false;
  const { down, across } = range(view as Box);
  return down > 0 || across > 0;
}

/** The innermost box at or around a node that the pointer scrolls, up to its panel. */
export function scrollerOf(node: UIView | null): UIView | null {
  for (let at: UIView | null = node; at; at = at.isPanel ? null : (at.parent as UIView | null)) if (scrolls(at)) return at;
  return null;
}

/** Scrolls a box's content by `dx` and `dy` pixels, held within what it has. Whether it moved. */
export function scrollBox(view: UIView, dx: number, dy: number): boolean {
  const box = view as Box;
  const { down, across } = range(box);
  const [top, left] = [box.scrollTop ?? 0, box.scrollLeft ?? 0];
  const [toTop, toLeft] = [Math.min(down, Math.max(0, top + dy)), Math.min(across, Math.max(0, left + dx))];
  if (toTop === top && toLeft === left) return false;
  box.scrollTop = toTop;
  box.scrollLeft = toLeft;
  view.ui?.relayout();
  return true;
}

/**
 * Scrolls the content under a point of a panel by `dx` and `dy` pixels, as a page does the wheel: the innermost box
 * there that can still go that way goes. Whether the point is over a box that scrolls at all, even one that is at its
 * end: the wheel is then the box's and nothing else's.
 */
export function scrollAt(ui: UI, x: number, y: number, dx: number, dy: number): boolean {
  let over = false;
  for (let at: UIView | null = findNodeAt(ui, x, y); at; at = at.isPanel ? null : (at.parent as UIView | null)) {
    if (!scrolls(at)) continue;
    over = true;
    if (scrollBox(at, dx, dy)) return true;
  }
  return over;
}

/**
 * Whether a panel has anything for the pointer: a box in it with a pointer handler, a hover or active style, or
 * content to scroll. One that has not, as a name over somebody's head, the pointer goes through.
 */
export function interactive(view: UIView): boolean {
  if (passed(view)) return false;
  const { hover, active } = style(view);
  if (view.onPointerDown || view.onPointerUp || view.onPointerEnter || view.onPointerLeave || hover || active || scrolls(view)) return true;
  return view.boxes.some(interactive);
}

/** Whether a press on a box goes to it: one that is `disabled` takes none, as a page's disabled button. */
const pressable = (view: UIView): boolean => !style(view).disabled;

/** The event a handler is handed, made once and handed again. */
class PointerEvent implements NodePointerEvent {
  type: NodePointerEvent['type'] = 'pointerenter';
  #stopped = false;

  stopPropagation(): void {
    this.#stopped = true;
  }

  /** Calls a handler, and says whether it stopped the event. What it throws is told and goes no farther: it is a handler's own mistake. */
  call(handler: NodePointerHandler, type: NodePointerEvent['type']): boolean {
    this.type = type;
    this.#stopped = false;
    try {
      handler(this);
    } catch (error) {
      console.error(error);
    }
    return this.#stopped;
  }
}

/** The boxes under the pointer, and what is called on them as that changes (see the top of this file). */
export class PointerPath {
  /** From the panel in to the innermost box under the pointer; empty while it is over none. */
  path: UIView[] = [];
  /** The boxes a press went down on, from the innermost out, until it is lifted. */
  #pressed: UIView[] = [];
  readonly #event = new PointerEvent();

  /** The innermost box under the pointer. */
  get node(): UIView | null {
    return this.path.at(-1) ?? null;
  }

  /** Whether a press went down and is not lifted yet. */
  get pressing(): boolean {
    return this.#pressed.length > 0;
  }

  /** The pointer is over `node` now, or over none. */
  set(node: UIView | null): void {
    if (this.node === node) return;
    const path: UIView[] = [];
    for (let at: UIView | null = node; at; at = at.isPanel ? null : (at.parent as UIView | null)) path.unshift(at);
    const before = this.path;
    let same = 0;
    while (same < path.length && same < before.length && path[same] === before[same]) same++;
    this.path = path;
    for (let i = before.length - 1; i >= same; i--) {
      const left = before[i]!;
      (left as Box).hovered = false;
      if (left.onPointerLeave) this.#event.call(left.onPointerLeave, 'pointerleave');
    }
    for (let i = same; i < path.length; i++) {
      const entered = path[i]!;
      (entered as Box).hovered = true;
      if (entered.onPointerEnter) this.#event.call(entered.onPointerEnter, 'pointerenter');
    }
  }

  /** Whether a press here would go to anything: a box under the pointer has a handler for down or up. */
  get takes(): boolean {
    return this.path.some((view) => pressable(view) && (view.onPointerDown || view.onPointerUp));
  }

  /**
   * A press goes down where the pointer is: the boxes under it show they are pressed, and down goes from the innermost
   * out until a handler stops it. With `always` the boxes show it also where nothing takes it. Whether anything takes it.
   */
  press(always = false): boolean {
    this.release();
    const takes = this.takes;
    if (!takes && !always) return false;
    this.#pressed = this.path.filter(pressable).reverse();
    for (const view of this.#pressed) (view as Box).pressed = true;
    for (const view of this.#pressed) if (view.onPointerDown && this.#event.call(view.onPointerDown, 'pointerdown')) break;
    return takes;
  }

  /** The press is lifted: up goes from the innermost box it went down on out, until a handler stops it, wherever the pointer is now. */
  release(): void {
    const pressed = this.#pressed;
    if (!pressed.length) return;
    this.#pressed = [];
    for (const view of pressed) (view as Box).pressed = false;
    for (const view of pressed) if (view.onPointerUp && this.#event.call(view.onPointerUp, 'pointerup')) break;
  }

  /** The pointer is gone: a press is lifted and the pointer leaves everything it was over. */
  clear(): void {
    this.release();
    this.set(null);
  }
}
