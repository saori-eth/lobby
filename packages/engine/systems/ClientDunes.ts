// The dunes of glass on the ground that nobody has claimed (../extras/world/dunes). This system keeps them around the camera, off the blocks
// and the avenues, and has the ground lie flat for the people who walk through them. They rise in a wave when the visitor has arrived.
//
// It has no part in what is sent: every page works out the same dunes by itself. The squares of them that come near are made a few in
// a frame, and what is drawn is written anew only when the camera has come to see some that are not among it. So somebody who stands
// still costs a page nothing here.

import { Box3, Frustum, Matrix4, Vector3 } from 'three/webgpu';
import { System } from './System';
import type { WorldOptions } from '../World';
import { CLEAR, DUNES_REACH, Dunes, EASES, FIRST, RISES, SLAB, SQUARE, TALL, WALKERS, dunesIn } from '../extras/world/dunes';
import type { Claimed } from '../extras/world/dunes';
import type { AreaGround } from '../extras/block/BlockPlace';

/** How many squares are kept on each side of the one the camera is over, and how many are made in a frame. */
const AROUND = Math.ceil(DUNES_REACH / SQUARE), MADE = 4;
/** How often it is asked which ground is claimed, in seconds, and how far around the camera. */
const ASKED = 0.25, ASKS = DUNES_REACH + 3 * SQUARE;
/** How far the camera goes, and a square may be out of the picture, before what is drawn is written anew, in metres. */
const SPARE = 3;
/** How far around a claimed block a slab may be another one for it, in metres. */
const AROUND_BLOCK = CLEAR + EASES + 4 * SLAB;
/** How far off the ground still lies flat for somebody, in metres, and how fast it lies down for one more and rises behind one less, a second. */
const WALKED = 90, YIELDS = 2;
/** How fast the wave goes outwards in which they rise when the visitor has arrived, in metres a second, and how far. */
const WAVE = 55, THROUGH = DUNES_REACH + RISES;

interface Square { x: number; z: number; slabs: Float32Array; old: boolean; drawn: boolean }

export class ClientDunes extends System {
  #dunes?: Dunes;
  readonly #squares = new Map<string, Square>();
  /** The ground of the blocks around, and the same as one text for each. */
  #claimed: Claimed[] = [];
  #names = new Set<string>();
  #areas: readonly AreaGround[] | undefined;
  #since = Infinity;
  /** The square the camera was over when it was last seen which are missing. */
  #overX = NaN;
  #overZ = NaN;
  /** The squares that have to be made. */
  #due: { x: number; z: number }[] = [];
  /** How many squares are drawn, or -1 when that has to be found out anew. */
  #drawn = -1;
  readonly #frustum = new Frustum();
  readonly #matrix = new Matrix4();
  readonly #box = new Box3();
  readonly #eye = new Vector3();
  #still = false;
  /** The people near the camera, the nearest first, and for whom each of the dunes' `walkers` is. */
  readonly #near: { who: unknown; x: number; y: number; z: number; far: number }[] = [];
  readonly #whom: unknown[] = Array(WALKERS);

  /** How many slabs are drawn, for measuring. */
  get count(): number { return this.#dunes?.mesh.geometry.instanceCount ?? 0; }

  /** In safe mode the page does with as little as it can. */
  init(options: WorldOptions): void {
    if (options.safemode) return;
    const { stage } = this.world;
    this.#still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    this.#dunes = new Dunes(stage.sky, stage.wet, stage.light, stage.haze, this.#still);
    this.#dunes.risen.value = 0;
    stage.add(this.#dunes.mesh);
  }

  /** The stage has settled the view by now, and nothing is drawn yet. */
  postLateUpdate(delta: number): void {
    const dunes = this.#dunes;
    if (!dunes || this.world.interiors.drawn) return;
    const { view, mirrors } = this.world.graphics, eye = this.#eye.setFromMatrixPosition(view.matrixWorld);
    dunes.mirrors = mirrors ?? true;
    // The loading screen (apps/web/src/arrival.ts) has flat ground, and so has the street that it passes into.
    if (this.world.arrival.ready) dunes.risen.value = this.#still ? THROUGH : Math.min(THROUGH, dunes.risen.value + delta * WAVE);
    this.#ask(eye, delta);
    this.#grow(eye);
    this.#show(dunes, eye);
    this.#walk(dunes, eye, delta);
  }

  /** Looks which ground is claimed, and has the squares that it touches made anew where that has changed. */
  #ask(eye: Vector3, delta: number): void {
    this.#since += delta;
    if (this.#since < ASKED) return;
    this.#since = 0;
    const claimed: Claimed[] = [], names = new Set<string>();
    const put = ({ min, size }: { min: { x: number; z: number }; size: { x: number; z: number } }) => {
      if (Math.max(min.x - eye.x, eye.x - min.x - size.x, min.z - eye.z, eye.z - min.z - size.z) > ASKS) return;
      const box: Claimed = [min.x, min.z, size.x, size.z], name = box.join();
      if (names.has(name)) return;
      names.add(name);
      claimed.push(box);
    };
    for (const block of this.world.entities.blocks.values()) put(block);
    for (const site of this.world.outsides.sites()) put(site);
    const other = [...claimed.filter((box) => !this.#names.has(box.join())), ...this.#claimed.filter((box) => !names.has(box.join()))];
    this.#claimed = claimed;
    this.#names = names;
    const areas = this.world.network?.areas() ?? [], ruled = areas.length ? areas : undefined;
    const anew = ruled !== this.#areas, side = SQUARE + 2 * AROUND_BLOCK;
    if (!anew && !other.length) return;
    for (const square of this.#squares.values()) {
      const lowX = square.x * SQUARE + FIRST - AROUND_BLOCK, lowZ = square.z * SQUARE + FIRST - AROUND_BLOCK;
      square.old ||= anew || other.some(([x, z, width, depth]) => x < lowX + side && x + width > lowX && z < lowZ + side && z + depth > lowZ);
    }
    this.#areas = ruled;
    this.#overX = NaN;
  }

  /** Makes a few of the squares around the camera that are missing or out of date, and lets go of those far behind it. */
  #grow(eye: Vector3): void {
    const overX = Math.floor((eye.x - FIRST) / SQUARE), overZ = Math.floor((eye.z - FIRST) / SQUARE);
    if (!Number.isFinite(overX) || !Number.isFinite(overZ)) return;
    if (overX !== this.#overX || overZ !== this.#overZ) {
      this.#overX = overX;
      this.#overZ = overZ;
      for (const [name, { x, z }] of this.#squares) if (Math.max(Math.abs(x - overX), Math.abs(z - overZ)) > AROUND + 1) this.#squares.delete(name);
      this.#due = [];
      for (let z = overZ - AROUND; z <= overZ + AROUND; z++) {
        for (let x = overX - AROUND; x <= overX + AROUND; x++) {
          const there = this.#squares.get(`${x},${z}`);
          if (!there || there.old) this.#due.push({ x, z });
        }
      }
      const far = ({ x, z }: { x: number; z: number }) => (x - overX) ** 2 + (z - overZ) ** 2;
      this.#due.sort((a, b) => far(b) - far(a));
    }
    for (let i = 0; i < MADE && this.#due.length; i++) {
      const { x, z } = this.#due.pop()!, slabs = dunesIn(x, z, this.world.stage.water, this.#claimed, this.#areas);
      this.#squares.set(`${x},${z}`, { x, z, slabs, old: false, drawn: false });
      // It is not among what is drawn yet.
      this.#drawn = -1;
    }
  }

  /** Has what the camera sees of them drawn, if that is not among what is drawn already. */
  #show(dunes: Dunes, eye: Vector3): void {
    const { view } = this.world.graphics, squares = [...this.#squares.values()];
    this.#frustum.setFromProjectionMatrix(this.#matrix.multiplyMatrices(view.projectionMatrix, view.matrixWorldInverse), view.coordinateSystem, view.reversedDepth);
    const sees = ({ x, z, slabs }: Square, spare: number): boolean => {
      const lowX = x * SQUARE + FIRST, lowZ = z * SQUARE + FIRST;
      const offX = Math.max(lowX - eye.x, eye.x - lowX - SQUARE, 0), offZ = Math.max(lowZ - eye.z, eye.z - lowZ - SQUARE, 0);
      if (!slabs.length || Math.hypot(offX, offZ) > DUNES_REACH + spare) return false;
      this.#box.min.set(lowX - spare, -TALL, lowZ - spare);
      this.#box.max.set(lowX + SQUARE + spare, TALL, lowZ + SQUARE + spare);
      return this.#frustum.intersectsBox(this.#box);
    };
    let needed = 0, enough = this.#drawn >= 0;
    for (const square of squares) {
      if (!sees(square, 0)) continue;
      needed++;
      if (!square.drawn) enough = false;
    }
    if (enough && this.#drawn <= needed * 2 + 20) return;
    const seen = squares.filter((square) => (square.drawn = sees(square, SPARE)));
    this.#drawn = seen.length;
    // The nearest first, which hide those behind them.
    const off = ({ x, z }: Square) => ((x + 0.5) * SQUARE - eye.x) ** 2 + ((z + 0.5) * SQUARE - eye.z) ** 2;
    dunes.show(seen.sort((a, b) => off(a) - off(b)));
  }

  /**
   * Has the ground lie flat for the visitor and the people nearest to the camera. Each of them keeps a place among the `walkers`, and
   * the ground rises behind one before it lies down for another in that place, so nothing jumps when there are more people than places.
   */
  #walk(dunes: Dunes, eye: Vector3, delta: number): void {
    const { entities, graphics } = this.world, near = this.#near, whom = this.#whom, change = delta * YIELDS;
    near.length = 0;
    const put = (who: unknown, at: { x: number; y: number; z: number } | undefined) => {
      const far = at ? Math.hypot(at.x - eye.x, at.z - eye.z) : Infinity;
      if (at && far < WALKED) near.push({ who, x: at.x, y: Math.max(0, at.y), z: at.z, far });
    };
    put(this, graphics.rig.position);
    for (const [name, person] of entities.people) put(name, person.drawn()?.position);
    near.sort((a, b) => a.far - b.far).splice(WALKERS);
    dunes.walkers.forEach((walker, i) => {
      if (!walker.w && !near.some(({ who }) => who === whom[i])) whom[i] = near.find(({ who }) => !whom.includes(who))?.who;
      const one = near.find(({ who }) => who === whom[i]);
      if (one) walker.set(one.x, one.y, one.z, Math.min(1, walker.w + change));
      else walker.setW(Math.max(0, walker.w - change));
    });
  }

  destroy(): void {
    if (this.#dunes) this.world.stage.remove(this.#dunes.mesh);
    this.#dunes?.dispose();
    this.#dunes = undefined;
    this.#squares.clear();
  }
}

declare module '../World' {
  interface Systems {
    dunes: ClientDunes;
  }
}
