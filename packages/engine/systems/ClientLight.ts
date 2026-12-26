// The light of the street: signs, windows and lamps shine on what is around them, light goes from wall to wall, and
// buildings stand in each other's shadow.
//
// The page has all it takes: a block's outside is a short list of exact solids (../extras/block/ExteriorShapes), the same
// that is drawn. So nothing is asked of a node or of a host, and nothing of an author. Workers follow the light through these
// solids (../extras/light/LightBake), once for each part of the street that comes near and again where something of
// it has changed, and the materials look the result up (../extras/light/StreetLight).
//
// WHAT IS BAKED WHEN. The cells around the camera are in tiles. This system knows of each tile whether it is there and
// whether the street has changed since, and hands the workers the one that matters most: what is missing before what is
// old, and what is near before what is far. How far the light can be read (`reach`) goes by the nearest tile
// that is missing, and grows no faster than `SPREAD`: light comes into a street from where the visitor stands.
//
// A host may change its block as often as it likes. Each building waits for itself alone, and one that goes on changing is
// told less and less often (`REST`), so that nobody's block takes the light, or the workers' time, from the others.
//
// The first worker says besides which lights have a halo and a streak (../extras/light/Glows), and how the haze over the
// city glows from where the camera is (../extras/light/Haze).

import { Vector3 } from 'three/webgpu';
import { System } from './System';
import { REACH, RINGS, TILE } from '../extras/light/lightGrid';
import { land } from '../extras/world/relief';
import type { StreetLight } from '../extras/light/StreetLight';
import { packSolids } from '../extras/light/lightWire';
import type { FromBaker, ToBaker } from '../extras/light/lightWire';
import type { Shape } from '../extras/block/ExteriorShapes';
import type { Exterior, Site } from '../entities/Exterior';
import type { WorldOptions } from '../World';

/** How far a change of the street is told in its light, in metres: that of a building's shadow, and of the light that comes back from it. One that shines is told as far as light goes. */
const TOLD = 45;
/**
 * How long a building has to stay as it is before the workers are told of it, and how long it waits at most, both in seconds. For
 * as long what stands is not baked anew either, for it may have to be again. What is missing is baked at once.
 */
const SETTLED = 0.35, LONGEST = 1;
/** How long a building that the workers were told of rests before they are told of it again: this many seconds at first, and twice as many each time that it has changed soon after, up to so many. */
const REST = 1, LONGEST_REST = 60;
/** How many cells the light spreads in a second. */
const SPREAD = 90;
/** How far past the middle of a tile the camera goes before the tiles move on with it, as a share of one: more than a cell and less than two. */
const SWAY = 0.1;
/** How many tiles are handed to the graphics card in a frame at most. */
const UPLOADS = 1;
/** How far away a building may be for its lights to glow, how far the camera goes before they are picked anew, both in metres, and how long it takes at least from one time to the next, in seconds. */
const GLOWS_REACH = 280, GLOW_STEP = 5, AGAIN = 0.24;
/** How far the camera goes before the haze is worked out anew, in metres. */
const HAZE_STEP = 8;
/** Which box comes first, in tiles: the middle one, which has the look of the street around, and then the fine one. */
const LATER = [0.7, 0, 1.6];

interface Tile {
  ring: number;
  tx: number; tz: number;
  /** Whether its cells are there, and whether something of the street has changed since they were asked for. */
  there: boolean; old: boolean;
  /** Which of all that the workers were asked for is due for it, or 0 if nothing is. */
  ask: number;
}

interface Baker { worker: Worker; busy: number; /** What it was last asked for. */ ask: number }

/** What the workers were told of a building. */
interface Told {
  exterior: Exterior;
  /** Its drawings by their level (../entities/Exterior), those with anything in them. */
  drawings: readonly (readonly Shape[] | undefined)[];
  x: number; z: number;
  /** Half of its longer side, and how far from its middle it makes a difference to the light. */
  half: number; reach: number;
  /** The solids as the workers have them. */
  solids: Float32Array;
  /** What glows on each of its drawings, once a worker has said so. */
  glows: Map<readonly Shape[], Float32Array | null>;
}

type Tiled = Extract<FromBaker, { say: 'tile' }> & { ask: number };

export class ClientLight extends System {
  readonly #workers: Baker[] = [];
  /** The tiles of each box, and which of them is its first along x and along z. */
  readonly #rings: { tiles: Tile[]; firstX: number; firstZ: number }[] = [];
  /** The tiles that are not there yet, and those that a worker has to be asked for: nearly always none. */
  readonly #missing = new Set<Tile>();
  readonly #due = new Set<Tile>();
  /** The buildings that have changed since the workers were told of them, and when they first and last did. */
  readonly #changed = new Map<string, { exterior: Exterior; first: number; last: number }>();
  readonly #told = new Map<string, Told>();
  /** Until when each building rests, and for how long. */
  readonly #rests = new Map<string, { until: number; long: number }>();
  /** The seconds this has run, and since when some building has been about to be told, if one is. */
  #now = 0;
  #restless: number | undefined;
  readonly #came: Tiled[] = [];
  #asked = 0;
  /** The lamps of the avenues: x and z in turn. */
  #posts: ArrayLike<number> = [];
  /** What the workers were asked the glows of, in the order they answer. */
  readonly #shining: { of: Told; shapes: readonly Shape[] }[] = [];
  readonly #from = new Vector3(Infinity, 0, 0);
  #picked = 0;
  #stale = true;
  /** Where the haze was last asked for, whether what shines has changed since, and whether an answer is due. */
  readonly #hazed = new Vector3(Infinity, 0, 0);
  #dim = true;
  #hazing = false;
  /** Whether there are no workers and never will be. */
  #off = false;

  /** How many tiles have been baked, for measuring. */
  baked = 0;

  /** Whether the light is that of the street as it stands: nothing is left to be baked, or nobody is there to bake it. */
  get settled(): boolean {
    return !this.#workers.length || !(this.#due.size || this.#came.length || this.#changed.size || this.#hazing || this.#workers.some(({ busy }) => busy > 0));
  }

  get #light(): StreetLight { return this.world.stage.light; }

  /** In safe mode the page does with as little as it can, and draws no block that would shine. */
  init(options: WorldOptions): void { this.#off = !!options.safemode; }

  start(): void {
    if (this.#off) return;
    const { tiles } = this.#light;
    RINGS.forEach((_, ring) => this.#rings.push({ firstX: NaN, firstZ: NaN, tiles: Array.from({ length: tiles * tiles }, () => ({ ring, tx: NaN, tz: NaN, there: false, old: false, ask: 0 })) }));
    // Half of the machine at most is anybody's guess of what is idle, and past three there is little to gain.
    const count = Math.max(1, Math.min(3, Math.floor((globalThis.navigator?.hardwareConcurrency ?? 2) / 4)));
    try {
      for (let i = 0; i < count; i++) {
        const worker = new Worker(new URL('../extras/light/lightWorker.ts', import.meta.url), { type: 'module', name: 'street light' });
        const one: Baker = { worker, busy: 0, ask: 0 };
        worker.onmessage = ({ data }: MessageEvent<FromBaker>) => {
          if (data.say === 'glows') return this.#glow(data.glows);
          if (data.say === 'haze') {
            this.#hazing = false;
            return this.world.stage.haze.become(data.bytes);
          }
          one.busy--;
          this.#came.push({ ...data, ask: one.ask });
        };
        worker.onerror = () => this.#stop();
        this.#workers.push(one);
      }
    } catch {
      this.#stop();
    }
  }

  /** Without its workers the street stands in the open, as it does before the first tile has come, and nothing glows but what shines itself. */
  #stop(): void {
    this.destroy();
    this.#light.reach.value.setScalar(0);
    this.world.stage.glows.pick(this.world.graphics.view.position, [], []);
  }

  /** The drawings of a building have changed, or it stands elsewhere or is gone. ../entities/Exterior says so. */
  touch(exterior: Exterior): void {
    if (this.#off) return;
    const { id } = exterior, first = this.#changed.get(id)?.first ?? this.#now;
    this.#changed.set(id, { exterior, first, last: this.#now });
  }

  /** The lamps of the avenues around the camera: x and z in turn. */
  posts(places: ArrayLike<number>): void {
    const before = this.#posts;
    this.#posts = places;
    if (!this.#workers.length) return;
    this.#stale = this.#dim = true;
    this.#say({ say: 'posts', places: Float32Array.from(places) });
    // Those that come and go as the camera moves on are too far off to matter. But it may have gone all the way at once, and the avenues change.
    const other = new Set<number>();
    for (const some of [before, places]) for (let i = 0; i < some.length; i += 2) {
      const lamp = some[i] * 2 ** 22 + some[i + 1];
      if (!other.delete(lamp)) other.add(lamp);
    }
    for (const some of [before, places]) for (let i = 0; i < some.length; i += 2) {
      if (other.has(some[i] * 2 ** 22 + some[i + 1])) this.#age({ x: some[i], z: some[i + 1], reach: REACH });
    }
  }

  /** Buildings are drawn in another detail than before, which may show other lights. ./ClientStage says so. */
  redrawn(): void { this.#stale = true; }

  /** The glows of a drawing that the first worker was asked for the longest ago. */
  #glow(glows: Float32Array): void {
    const { of, shapes } = this.#shining.shift()!;
    of.glows.set(shapes, glows);
    this.#stale = true;
  }

  /** Has the halos and streaks be those of the lights around the camera, as the buildings are drawn right now. */
  #pick(delta: number): void {
    const eye = this.world.graphics.view.position;
    this.#picked += delta;
    if (this.#picked < AGAIN || (!this.#stale && this.#from.distanceToSquared(eye) < GLOW_STEP * GLOW_STEP)) return;
    this.#picked = 0;
    this.#stale = false;
    this.#from.copy(eye);
    const near: Float32Array[] = [];
    for (const [id, told] of this.#told) {
      if (Math.max(Math.abs(told.x - eye.x), Math.abs(told.z - eye.z)) > told.half + GLOWS_REACH) continue;
      // As the workers were told of it: what it has changed to since is not asked for before its time.
      const { drawings } = told, shapes = (drawings[told.exterior.level ?? 1] ?? drawings[1] ?? drawings[0] ?? drawings[2])!;
      const glows = told.glows.get(shapes);
      if (glows) near.push(glows);
      if (glows !== undefined) continue;
      // The air around a lamp that goes on and off would glow all the time.
      const still = shapes.filter(({ moves }) => !moves);
      told.glows.set(shapes, still.length ? null : NOTHING);
      if (!still.length) continue;
      this.#shining.push({ of: told, shapes });
      this.#workers[0].worker.postMessage({ say: 'shine', id, solids: packSolids(still), x: told.x, z: told.z } satisfies ToBaker);
    }
    this.world.stage.glows.pick(eye, near, this.#posts);
  }

  /** Has the haze glow as it does from here. */
  #haze(): void {
    const eye = this.world.graphics.view.position;
    if (this.#hazing || (!this.#dim && this.#hazed.distanceToSquared(eye) < HAZE_STEP * HAZE_STEP)) return;
    this.#hazing = true;
    this.#dim = false;
    this.#hazed.copy(eye);
    this.#workers[0].worker.postMessage({ say: 'haze', x: eye.x, y: eye.y, z: eye.z } satisfies ToBaker);
  }

  #say(message: ToBaker): void {
    for (const { worker } of this.#workers) worker.postMessage(message);
  }

  /** Tells the workers of the buildings that have changed and whose time it is, and marks the tiles where that is seen. */
  #tell(): void {
    if (!this.#changed.size) {
      this.#restless = undefined;
      return;
    }
    const now = this.#now;
    let soon = false;
    // Those that the workers do not know come first: one of them may stand where another has just gone (`#instead`).
    const changed = [...this.#changed].sort(([a], [b]) => Number(this.#told.has(a)) - Number(this.#told.has(b)));
    for (const [id, { exterior, first, last }] of changed) {
      if (!this.#changed.has(id)) continue;
      if ((this.#rests.get(id)?.until ?? 0) > now) {
        // What is no longer there does not stay in the light. It is only coming back that has to wait.
        const told = this.#told.get(id);
        if (told && now - last >= SETTLED && !stands(told, exterior)) this.#gone(id, told);
        continue;
      }
      if (now - last < SETTLED && now - first < LONGEST) soon = true;
      else {
        this.#changed.delete(id);
        if (this.#show(exterior)) this.#rest(id);
      }
    }
    this.#restless = soon ? this.#restless ?? now : undefined;
  }

  /** The workers were told of a building, so it has to wait before they are again. */
  #rest(id: string): void {
    const now = this.#now, rests = this.#rests, was = rests.get(id);
    const long = was && now < was.until + 4 * was.long ? Math.min(LONGEST_REST, was.long * 2) : REST;
    rests.set(id, { until: now + long, long });
    // Of those that have long been still nothing needs to be known.
    if (rests.size > 256) for (const [other, { until, long }] of rests) if (now >= until + 4 * long) rests.delete(other);
  }

  /** Tells the workers of a building as it is now, if they do not have it so, and gives back whether they were told. */
  #show(exterior: Exterior): boolean {
    const { id, site } = exterior, was = this.#told.get(id);
    const drawings = ([0, 1, 2] as const).map((level) => drawn(exterior, level)), [far, medium, full] = drawings;
    this.#stale = true;
    if (!site || !(far || medium || full)) {
      if (was) this.#gone(id, was);
      return !!was;
    }
    const half = Math.max(site.size.x, site.size.z) / 2;
    const now: Told = { exterior, drawings, ...middleOf(site), half, reach: half + TOLD, solids: NOTHING, glows: new Map() };
    const here = was && was.x === now.x && was.z === now.z ? was : undefined;
    // Its whole drawing is let go of as the visitor walks off, which changes nothing about the building.
    const left = here?.drawings[2] && !full && here.drawings[1] === medium && here.drawings[0] === far;
    if (left) drawings[2] = here.drawings[2];
    const shapes = whole(now)!;
    now.solids = here && shapes === whole(here) ? here.solids : packSolids(shapes);
    if (shapes.some(({ finish }) => finish >= SHINING)) now.reach = half + REACH;
    this.#told.set(id, now);
    if (here) {
      const same = alike(now.solids, here.solids);
      // The visitor may have come back to it, and it is read anew but no other.
      const before = here.drawings[2], glows = same && before && here.glows.get(before);
      // It is the same list, which an answer that is still to come is written to. What glows on a drawing holds as long as that is there.
      now.glows = here.glows;
      for (const drawing of here.glows.keys()) if (!drawings.includes(drawing)) here.glows.delete(drawing);
      if (drawings[2] && glows) now.glows.set(drawings[2], glows);
      if (same) return false;
    }
    this.#dim = true;
    const instead = !was && this.#instead(now);
    this.#say({ say: 'building', id, solids: now.solids, x: now.x, z: now.z });
    if (was) this.#age(was);
    if (!instead) this.#age(now);
    return true;
  }

  /** The workers have a building no more, and the light around it is worked out without it. */
  #gone(id: string, told: Told, seen = true): void {
    this.#told.delete(id);
    this.#say({ say: 'building', id, solids: null, x: 0, z: 0 });
    this.#stale = this.#dim = true;
    if (seen) this.#age(told);
  }

  /** Whether `now` stands where one just like it is about to go, which goes with that: a preview is followed by the block itself, under another name. */
  #instead(now: Told): boolean {
    for (const [id, { exterior }] of this.#changed) {
      const told = this.#told.get(id);
      if (!told || told.x !== now.x || told.z !== now.z || stands(told, exterior) || !alike(told.solids, now.solids)) continue;
      const glows = told.glows.get(whole(told)!);
      if (glows) now.glows.set(whole(now)!, glows);
      this.#changed.delete(id);
      this.#gone(id, told, false);
      return true;
    }
    return false;
  }

  /** The tiles around a place are of the street as it was. */
  #age({ x, z, reach }: Pick<Told, 'x' | 'z' | 'reach'>): void {
    RINGS.forEach(({ cell }, ring) => {
      const side = cell * TILE;
      for (const tile of this.#rings[ring].tiles) {
        if (!(away(tile, side, x, z) < reach)) continue;
        tile.old = true;
        if (!tile.ask) this.#due.add(tile);
      }
    });
  }

  update(delta: number): void {
    if (!this.#workers.length) return;
    const { graphics, interiors } = this.world;
    const light = this.#light;
    for (let i = 0; i < UPLOADS && this.#came.length; i++) this.#take(this.#came.shift()!);
    // Within a block nobody sees the street, but through a window.
    if (interiors.drawn && !this.world.windows?.awake) return;
    const { x, z } = graphics.view.position;
    if (!Number.isFinite(x) || !Number.isFinite(z)) return;
    light.centre.value.set(x, z);
    this.#now += delta;
    this.#tell();
    this.#pick(delta);
    this.#haze();
    this.world.stage.haze.update(delta);
    this.world.stage.glows.update(delta);
    this.#follow(x, z, delta);
    this.#ask(x, z);
  }

  #take({ ring, tx, tz, bytes, ask }: Tiled): void {
    const tile = this.#tile(ring, tx, tz);
    this.baked++;
    // The camera may have gone on meanwhile, and the place of these cells be another tile's, or be asked for anew since.
    if (tile.ask !== ask) return;
    tile.ask = 0;
    tile.there = true;
    this.#missing.delete(tile);
    // Something has changed since it was asked for.
    if (tile.old) this.#due.add(tile);
    this.#light.write(this.world.graphics.renderer, ring, tx, tz, bytes);
  }

  #tile(ring: number, tx: number, tz: number): Tile {
    const { tiles } = this.#light;
    const slot = (n: number) => ((n % tiles) + tiles) % tiles;
    return this.#rings[ring].tiles[slot(tz) * tiles + slot(tx)];
  }

  /** Has every box stand around the camera, and says how far each can be read. */
  #follow(x: number, z: number, delta: number): void {
    const { tiles, reach } = this.#light;
    for (let ring = 0; ring < RINGS.length; ring++) {
      const { cell } = RINGS[ring], side = cell * TILE, box = this.#rings[ring];
      // It moves on a little after the camera has passed the middle of a tile, so that one who sways there does not have the same tiles baked over and over.
      const first = (at: number, was: number) => (Math.abs(at / side - tiles / 2 - was) < 0.5 + SWAY ? was : Math.round(at / side) - tiles / 2);
      const firstX = first(x, box.firstX), firstZ = first(z, box.firstZ);
      if (firstX !== box.firstX || firstZ !== box.firstZ) {
        Object.assign(box, { firstX, firstZ });
        for (let tx = firstX; tx < firstX + tiles; tx++) for (let tz = firstZ; tz < firstZ + tiles; tz++) {
          const tile = this.#tile(ring, tx, tz);
          if (tile.tx === tx && tile.tz === tz) continue;
          Object.assign(tile, { tx, tz, there: false, old: false, ask: 0 });
          this.#missing.add(tile);
          this.#due.add(tile);
        }
      }
      let known = Math.min(x - firstX * side, z - firstZ * side, (firstX + tiles) * side - x, (firstZ + tiles) * side - z);
      for (const tile of this.#missing) if (tile.ring === ring) known = Math.min(known, away(tile, side, x, z));
      const now = reach.value.getComponent(ring);
      reach.value.setComponent(ring, Math.max(0, Math.min(known - cell, now + SPREAD * cell * delta)));
    }
  }

  /** Gives every idle worker the tile that matters most. */
  #ask(x: number, z: number): void {
    if (!this.#due.size || this.#came.length > 6 || !land.knows(x, z)) return;
    // What stands is good for a while, and may have to be baked again right after. But if there is always something, it is baked all the same.
    const restless = this.#restless !== undefined && this.#now - this.#restless < 3 * LONGEST;
    for (const one of this.#workers) {
      if (one.busy > 0) continue;
      let best: Tile | undefined, least = Infinity;
      for (const tile of this.#due) {
        if (tile.there && restless) continue;
        const side = RINGS[tile.ring].cell * TILE;
        const wait = away(tile, side, x, z) / side + LATER[tile.ring] + (tile.there ? 2.5 : 0);
        if (wait < least) { least = wait; best = tile; }
      }
      if (!best) return;
      this.#due.delete(best);
      best.ask = one.ask = ++this.#asked;
      best.old = false;
      one.busy++;
      one.worker.postMessage({ say: 'bake', ring: best.ring, tx: best.tx, tz: best.tz } satisfies ToBaker);
    }
  }

  destroy(): void {
    for (const { worker } of this.#workers) worker.terminate();
    this.#workers.length = 0;
    this.#off = true;
    this.#changed.clear();
  }
}

const NOTHING = new Float32Array(0);
/** The finishes from this one on shine: what is emissive, and windows (../extras/block/ExteriorShapes). */
const SHINING = 3;

/** A drawing of a building, if there is anything in it: one with little to show has nothing in the finer of its two previews. */
function drawn(exterior: Exterior, level: 0 | 1 | 2): readonly Shape[] | undefined {
  const shapes = exterior.drawing(level);
  return shapes?.length ? shapes : undefined;
}

const middleOf = ({ min, size }: Site) => ({ x: min.x + size.x / 2, z: min.z + size.z / 2 });

/** Whether a building still stands where the workers were told that it does. */
function stands(told: Told, exterior: Exterior): boolean {
  const { site } = exterior;
  if (!site || !([0, 1, 2] as const).some((level) => drawn(exterior, level))) return false;
  const { x, z } = middleOf(site);
  return x === told.x && z === told.z;
}

/** The finest drawing that there is of a building, which is what it is lit by. */
const whole = ({ drawings }: Pick<Told, 'drawings'>) => drawings[2] ?? drawings[1] ?? drawings[0];

const alike = (a: Float32Array, b: Float32Array) => a.length === b.length && a.every((n, i) => n === b[i]);

/** How far a tile is from a place on the ground, the longer way of the two, in metres. */
function away({ tx, tz }: Tile, side: number, x: number, z: number): number {
  return Math.max(tx * side - x, x - (tx + 1) * side, tz * side - z, z - (tz + 1) * side, 0);
}

declare module '../World' {
  interface Systems { light: ClientLight }
}
