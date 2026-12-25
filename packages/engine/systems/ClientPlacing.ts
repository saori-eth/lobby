// Placing one's own block: somebody who walks around points at the ground, draws a box there, and has it.
//
// First the box follows the look, as large as the block is or as a small house (`aim`). Pressing the mouse puts a corner down, and the
// box reaches from there to wherever they look (`draw`). Letting go leaves it standing (`stands`), to be taken
// or drawn again. The wheel makes it higher or lower at any time. Nothing asks anybody to stand still
// meanwhile: they walk, and fly, to see it from all sides, and the side they stand before becomes the front.
//
// A touch screen has no button to hold while a finger turns the view, so the bar at the bottom (../ui/PlacingBar)
// has one for each step: it puts the corner down, and then the box.
//
// What is drawn is always ground that is free as far as this page knows (../extras/block/PlaceBox), and whoever asked
// for a place (`begin`) is given the box. This claims nothing.

import { Vector3 } from 'three';
import { System } from './System';
import { ControlPriorities } from '../extras/world/ControlPriorities';
import { land } from '../extras/world/relief';
import { rulesAt } from '../extras/block/BlockPlace';
import type { Box, Side } from '../extras/block/BlockPlace';
import { boxAt, drawnBox, groundAt, heightOf, sideTowards, usualHeight } from '../extras/block/PlaceBox';
import type { Floor, Point } from '../extras/block/PlaceBox';
import { PlaceGhost } from '../extras/block/PlaceGhost';

/** How far placing has come. */
export type PlacingPhase = 'aim' | 'draw' | 'stands';

/** What the box is now, for the bar. */
export interface PlacingStatus {
  phase: PlacingPhase;
  /** Its width along x, its depth along z and its height, in metres. */
  size: [width: number, depth: number, height: number];
}

/** What somebody who has the person place something says. */
export interface PlacingAsked {
  /** The floor and the height the box begins with, if not that of a small house. */
  size?: readonly [width: number, depth: number, height: number];
  /** The person took this box, with this side as the front. */
  done(box: Box, side: Side): void;
}

/** What `ClientPlacing` emits. */
export interface PlacingEvents {
  /** Placing began or ended, or `status` is another. */
  changed: [];
}

/** The floor a box begins with, in metres. */
const USUAL: readonly [number, number] = [12, 12];
/** How much higher than usual the camera stands meanwhile, in metres, and how far down the look is turned to begin with, in radians: from eye level the ground is seen from its edge, and a hair of the look is many metres of it. */
const OVERLOOK_M = 7;
const LOOK_DOWN = -0.45;
/** A press that ends less than this from where it began, in metres, was no drawing: the box that followed the look stays. */
const CLICK_M = 2;
/** How far the wheel has to ask for, in the metres it would move the camera, for the box to be a metre higher. */
const WHEEL_M = 0.6;
/** A pointer that was locked this short a time ago, in seconds, has been given back by the same Escape that is heard now. */
const ESCAPED_SECONDS = 0.5;

/** Placing as a system. It has nothing to do until `begin`. */
export class ClientPlacing extends System<PlacingEvents> {
  #asked: PlacingAsked | undefined;
  #ghost: PlaceGhost | undefined;
  #phase: PlacingPhase = 'aim';
  #box: Floor = [0, 0, ...USUAL];
  #size: readonly [number, number] = USUAL;
  /** The height somebody gave it. Until they do it goes by the floor. */
  #height: number | undefined;
  #wheel = 0;
  /** Where the corner was put down, and where the look meets the ground now. */
  #corner: Point = [0, 0];
  #point: Point = [0, 0];
  #lockedAt = -Infinity;
  readonly #ahead = new Vector3();

  /** Whether somebody is placing. */
  get active(): boolean {
    return this.#asked !== undefined;
  }

  override start(): void {
    const { controls } = this.world;
    controls.bind({
      priority: ControlPriorities.PLACING,
      onKeyDown: (code, held) => {
        if (!this.active) return false;
        if (code === 'Mouse0') this.press();
        else if (code === 'Enter') {
          if (!held) this.take();
        } else if (code === 'Equal' || code === 'Minus') this.higher(code === 'Equal' ? 1 : -1);
        else return false;
        return true;
      },
      onKeyUp: (code) => {
        if (code === 'Mouse0' && this.#phase === 'draw') this.press();
      },
      onZoom: (metres) => {
        if (!this.active) return false;
        // Forwards is up.
        this.#wheel -= metres;
        const steps = Math.trunc(this.#wheel / WHEEL_M);
        this.#wheel -= steps * WHEEL_M;
        if (steps) this.higher(steps);
        return true;
      },
    });
    controls.on('back', () => {
      // The Escape that gives the mouse back is not yet a no to a box that stands: the bar has buttons for the mouse.
      const escaped = this.world.time - this.#lockedAt < ESCAPED_SECONDS;
      if (!(escaped && this.#phase === 'stands')) this.cancel();
    });
  }

  /** Has the person place a box. Whoever had asked before is dropped. */
  begin(asked: PlacingAsked): void {
    this.cancel();
    this.#asked = asked;
    this.#phase = 'aim';
    this.#size = asked.size ? [asked.size[0], asked.size[1]] : USUAL;
    this.#height = asked.size?.[2];
    this.#wheel = 0;
    const { player } = this.world.entities;
    player.overlook = OVERLOOK_M;
    player.face(player.body.yaw, Math.min(player.body.pitch, LOOK_DOWN));
    this.#ghost = new PlaceGhost();
    this.world.stage.add(this.#ghost.object);
    this.#follow();
    this.emit('changed');
  }

  /** Puts the corner down, or the box once it is drawn. */
  press(): void {
    if (!this.active) return;
    if (this.#phase !== 'draw') {
      this.#phase = 'draw';
      this.#corner = this.#point;
    } else {
      this.#phase = 'stands';
      if (Math.hypot(this.#point[0] - this.#corner[0], this.#point[1] - this.#corner[1]) < CLICK_M) this.#box = boxAt(this.#point, this.#size, this.#taken(), this.world.network.areas());
      else this.#size = [this.#box[2], this.#box[3]];
    }
    this.emit('changed');
  }

  /** Makes the box this many metres higher, or lower by less than 0. */
  higher(metres: number): void {
    if (!this.active) return;
    this.#height = heightOf(this.#tall + metres, this.#box[2], this.#box[3]);
    this.emit('changed');
  }

  /** The box is where it should be: whoever asked is given it. */
  take(): void {
    const asked = this.#asked;
    if (!asked || this.#phase === 'draw') return;
    const [box, side] = [this.#box, this.#side];
    const height = this.#tall;
    this.cancel();
    asked.done([...box, height], side);
  }

  /** Ends it with nothing placed. */
  cancel(): void {
    if (!this.#asked) return;
    this.#asked = undefined;
    const ghost = this.#ghost!;
    this.#ghost = undefined;
    this.world.entities.player.overlook = 0;
    this.world.stage.remove(ghost.object);
    ghost.dispose();
    this.emit('changed');
  }

  /** The ground of a box that stands, where the land is to be level for it (../extras/world/relief). */
  get site(): { min: Vector3; size: Vector3 } | undefined {
    if (this.#phase !== 'stands' || !this.active) return undefined;
    const [x, z, width, depth] = this.#box;
    return { min: new Vector3(x, 0, z), size: new Vector3(width, this.#tall, depth) };
  }

  status(): PlacingStatus | undefined {
    if (!this.active) return undefined;
    return { phase: this.#phase, size: [this.#box[2], this.#box[3], this.#tall] };
  }

  get #tall(): number {
    const [, , width, depth] = this.#box;
    return this.#height === undefined ? usualHeight(width, depth) : heightOf(this.#height, width, depth);
  }

  /** The side the person stands before. */
  get #side(): Side {
    const { x, z } = this.world.graphics.rig.position;
    return sideTowards(this.#box, [x, z]);
  }

  /** The ground that is not to be had: every block nearby. */
  #taken(): number[][] {
    return [...this.world.entities.blocks.values()].map(({ min, size }) => [min.x, min.z, size.x, size.z]);
  }

  /** Has the box go by where the person looks, unless it stands. */
  #follow(): void {
    const { view } = this.world.graphics;
    this.#point = groundAt(view.position, land.level(view.position, view.getWorldDirection(this.#ahead)));
    if (this.#phase === 'stands') return;
    const areas = this.world.network.areas();
    this.#box = this.#phase === 'draw' ? drawnBox(this.#corner, this.#point, this.#taken(), areas) : boxAt(this.#point, this.#size, this.#taken(), areas);
  }

  /** The camera of this tick stands by now, and nothing has been drawn yet. */
  override postLateUpdate(): void {
    if (document.pointerLockElement) this.#lockedAt = this.world.time;
    if (!this.active) return;
    // There is no ground to point at from inside a block.
    if (this.world.interiors.drawn) return this.cancel();
    const before = this.#box;
    this.#follow();
    this.#ghost!.show(this.#box, this.#tall, this.#point, rulesAt(this.#box[0], this.#box[1], this.world.network.areas()).margin);
    if (before[2] !== this.#box[2] || before[3] !== this.#box[3]) this.emit('changed');
  }

  override destroy(): void {
    this.cancel();
  }
}

declare module '../World' {
  interface Systems {
    placing: ClientPlacing;
  }
}
