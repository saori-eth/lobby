// The buildings of all the blocks that this page has the drawing of, out to kilometres. What a block looks like comes as a file that its host publishes (../extras/block/Drawings), or from its own
// program while somebody is at its door (./ClientOutsides). A worker makes parts of it (../extras/block/buildingWorker); this has the parts on the graphics card that may be seen, and lets as
// many of them be drawn as fit the budget. Until a block's drawing is here, its preview stands in its place (../entities/Exterior).
//
// What is seen from far off is there for all blocks, one set of buffers for each square of the ground. What a building has besides comes with its storeys as somebody nears it, and goes again.
// The parts of a buffer are in the order in which they come into view, so how many of them are drawn is one number, and nothing is written while one walks.
//
// THE BUDGET. However heavy the buildings around are, no more than `budget` parts are drawn: with more, all of them come into view a little later (`reach`).

import * as THREE from 'three/webgpu';
import { System } from './System';
import type { WorldOptions } from '../World';
import type { Site } from '../entities/Exterior';
import { Footprints, MIRRORED, MIRRORS, Motions, detail, hour, parted, partsMesh, pixel, reach, steepness, type Drawn } from '../extras/block/BuildingMaterial';
import { CIRCLES, FORMS, MIDDLE, MOVES, NEAR, ROOMS, ROW, drawnFrom, hit, many, seenFrom, steep, stilled, type Batch, type Footprint, type Parts } from '../extras/block/buildingParts';
import type { Drawing, FromBuildings, ToBuildings } from '../extras/block/buildingWorker';
import type { StageHit } from '../extras/block/ClientStageGeometry';
import { Drawings } from '../extras/block/Drawings';
import type { Motion, Shape } from '../extras/block/ExteriorShapes';
import { facadeMaterial } from '../extras/block/OutsideMaterial';
import { flow, roomsMaterial } from '../extras/block/RoomsMaterial';
import { SEEN, sees, type Walled } from '../extras/block/WallPictures';
import type { WallSheet } from '../extras/block/WallSheets';
import { STREET_DISTANCE, blockDistance } from '../extras/world/streetDistance';
import { land } from '../extras/world/relief';

/** The parts of one form that are together, on the graphics card. */
interface Piece extends Drawn { fars: Float32Array; footprints: readonly Footprint[]; motions: readonly Motion[]; count: number; fresh: boolean }
/** What comes and goes together: of a square, or of a storey of a building. It is seen once it is `shown`. */
interface Chunk { pieces: Piece[]; box: THREE.Box3; low: boolean; since: number; away: number; shown: boolean }
interface Square { parts: Parts; large: boolean; holds: Map<string, number>; chunk?: Chunk; asked?: boolean; /** What of whom is in the chunk. */ has: Map<string, number> }
interface Building {
  id: string; site: Site; x: number; z: number; stands: number;
  /** What its host publishes: the name of the file, or the preview alone. */
  hash: string;
  /** What it is drawn from, counted: what comes from the worker for an earlier one is of no use any more. */
  version: number;
  /** Its own program's drawing, while somebody is at its door, which counts more than what is published. */
  visit?: Uint8Array; published?: Drawing;
  /** The squares that have something of it, once the worker has said so, and whether it has been drawn from them. */
  squares?: string[]; drawn?: boolean;
  chunks?: Chunk[];
  bulk?: Shape[]; sheets: readonly WallSheet[]; first: number;
}

/** From how far off blocks are told of, in metres. */
const KNOWS = 6000;
/** How many metres more than they are seen from the storeys of a block are fetched, and how many more until they are let go of. */
const COMES = 25, GOES = 70;
/** How often it is looked for who is near, in seconds, and how many buffers go to the graphics card in one frame at most. */
const LOOKS = 0.25, UPLOADS = 2;
/** How many parts of the smallest there are room for, twice as many in each after that, and how many buffers are kept for whoever comes next. */
const ROOM = 128, KEPT = 60;
/** How many parts are drawn at most at the usual graphics quality, and how many MB of drawings a phone and a computer fetch at most, but for those near by. */
const BUDGET = 60_000, FETCHED = { light: 16, full: 64 };

const cornerOf = ({ min }: Pick<Site, 'min'>) => `${min.x},${min.z}`;
const alike = (a: Site['size'], b: Site['size']) => a.x === b.x && a.y === b.y && a.z === b.z;

export class ClientBuildings extends System {
  readonly #buildings = new Map<string, Building>();
  readonly #squares = new Map<string, Square>();
  readonly #near = new Set<Building>();
  readonly #spare: Drawn[] = [];
  readonly #put: (() => void)[] = [];
  readonly #footprints = new Footprints();
  readonly #motions = new Motions();
  readonly #frustum = new THREE.Frustum();
  readonly #matrix = new THREE.Matrix4();
  readonly #box = new THREE.Box3();
  readonly #eye = new THREE.Vector3();
  #materials: THREE.Material[] = [];
  #worker?: { say(message: ToBuildings): void; end(): void };
  #drawings?: Drawings;
  #looked = Infinity;
  #land = -1;
  #versions = 0;

  /** How many parts are drawn at most. */
  budget = BUDGET;
  /** How far off blocks have all of their detail, in metres, if the budget lets them (`see`). */
  distance = blockDistance(null);
  /** The time by which the light of open rooms and all that moves goes, in milliseconds, for a test: otherwise it is that of the world. */
  tide?: number;
  /** What the last picture had: buffers, parts, and triangles with those that the ground mirrors; how many it would be without the budget. */
  readonly stats = { pieces: 0, parts: 0, triangles: 0, asked: 0, near: 0, reach: 1 };

  init(options: WorldOptions): void {
    if (options.safemode) {
      if (options.forgetOutsides) new Drawings(this.world.network, () => {}).forget();
      return;
    }
    const { stage, network } = this.world, { sky, ranges } = stage.heaven;
    this.#materials = [false, true].flatMap((moves) => [
      ...[false, true].map((goesAround) => facadeMaterial(sky, ranges, stage.light, stage.haze, false, parted(goesAround, moves))), roomsMaterial(sky, stage.haze, parted(false, moves)),
    ]);
    for (const form of [0, 1, ROOMS, MOVES, MOVES + 1, MOVES + ROOMS]) { const { mesh, under } = partsMesh(form, 1, this.#materialOf(form)); stage.keep(mesh, under); }
    network.on('farBlock', ([x, z, width, depth, height], hash, _, solids) => this.#told({ min: { x, z }, size: { x: width, y: height, z: depth } }, hash, solids));
    network.on('ready', () => network.watchBlocks(KNOWS));
    this.#drawings = new Drawings(network, (id, hash, file) => {
      const building = this.#buildings.get(id);
      if (building?.hash !== hash) return;
      building.published = { file };
      if (!building.visit) this.#draw(building);
    });
    if (options.forgetOutsides) this.#drawings.forget();
  }

  start(): void {
    if (!this.#drawings) return;
    this.#drawings.most = FETCHED[this.world.paint.light ? 'light' : 'full'] * 2 ** 20;
    try {
      const worker = new Worker(new URL('../extras/block/buildingWorker.ts', import.meta.url), { type: 'module', name: 'buildings' });
      worker.onmessage = ({ data }: MessageEvent<FromBuildings>) => this.hear(data);
      worker.onerror = () => this.#stop();
      this.#worker = { say: (message) => worker.postMessage(message), end: () => worker.terminate() };
    } catch { this.#stop(); }
    // What was told before there was anybody to hear it.
    for (const building of this.#buildings.values()) this.#draw(building);
  }

  /** Without its worker the previews are all that is seen of the blocks. */
  #stop(): void {
    this.#worker?.end();
    this.#worker = this.#drawings = undefined;
    this.#put.length = 0;
    for (const building of [...this.#buildings.values()]) this.#remove(building);
    for (const { chunk } of this.#squares.values()) if (chunk) this.#take(chunk);
    this.#squares.clear();
  }

  destroy(): void { this.#stop(); }

  /** Whether it draws at all. */
  get works(): boolean { return !!this.#worker; }
  /** How many blocks are known and how many of their drawings are still to come, for a test or the console. */
  get known(): { blocks: number; waiting: number; bytes: number } { return { blocks: this.#buildings.size, waiting: this.#drawings?.waiting ?? 0, bytes: this.#drawings?.stats.bytes ?? 0 }; }
  /** Whether something is still on its way to the graphics card. */
  get busy(): boolean { return this.#put.length > 0 || [...this.#near].some(({ chunks }) => !chunks); }

  #materialOf(form: number): THREE.Material { return this.#materials[(form % MOVES === ROOMS ? 2 : FORMS[form].corners ? 1 : 0) + (form < MOVES ? 0 : 3)]; }

  // ---- what is known ----

  #told(site: Site, hash: string, solids: Uint8Array): void {
    const id = cornerOf(site), there = this.#buildings.get(id);
    if (!hash && !solids.length) {
      this.#drawings?.drop(id);
      if (!there) return;
      there.hash = '';
      there.published = undefined;
      if (!there.visit) this.#remove(there);
      return;
    }
    const building = this.#place(site);
    if (hash && building.hash === hash) return;
    building.hash = hash;
    if (hash) return this.#drawings?.want({ id, corner: site.min, x: building.x, z: building.z, large: Math.max(site.size.x, site.size.y, site.size.z), hash });
    this.#drawings?.drop(id);
    building.published = { preview: solids };
    if (!building.visit) this.#draw(building);
  }

  /** The building in this box, which takes the place of any other at its corner. */
  #place(site: Site): Building {
    const id = cornerOf(site), there = this.#buildings.get(id);
    if (there && alike(there.site.size, site.size)) return there;
    if (there) this.#remove(there);
    const { min, size } = site, building: Building = { id, site: { min, size }, x: min.x + size.x / 2, z: min.z + size.z / 2, stands: land.stands(site), hash: '', version: 0, sheets: [], first: 0 };
    this.#buildings.set(id, building);
    this.#looked = Infinity;
    return building;
  }

  #remove(building: Building): void {
    this.#drawings?.drop(building.id);
    this.#buildings.delete(building.id);
    this.#leave(building);
    this.#near.delete(building);
    this.#worker?.say({ say: 'gone', id: building.id });
  }

  /** The block in this box has drawn itself with its own program, as somebody is at its door. */
  visited(site: Site, raw: Uint8Array): void {
    if (!this.#worker) return;
    const building = this.#place(site);
    building.visit = raw;
    this.#draw(building);
  }

  /** Nobody is at its door any more, and what it publishes counts again. */
  left(site: Site): void {
    const building = this.#buildings.get(cornerOf(site));
    if (!building?.visit || !alike(building.site.size, site.size)) return;
    building.visit = undefined;
    if (building.published) this.#draw(building);
    else if (!building.hash) this.#remove(building);
  }

  /** Has the worker make parts of what is known best of it. */
  #draw(building: Building): void {
    const { id, x, z, site: { size }, stands, visit, published } = building, drawing = visit ? { raw: visit } : published;
    if (!drawing) return;
    building.version = ++this.#versions;
    this.#worker?.say({ say: 'block', id, version: building.version, x, z, size: [size.x, size.y, size.z], stands, drawing });
    if (this.#near.has(building)) this.#worker?.say({ say: 'near', id });
  }

  /** The solids that the light of the building in this box goes by, if somebody is near it. Without anything it is not drawn here yet, and its preview has to stand there. */
  at(site: Site): { bulk?: Shape[] } | undefined {
    const building = this.#buildings.get(cornerOf(site));
    if (!building || !alike(building.site.size, site.size)) return undefined;
    // Once it is there it stays, whatever else comes and goes of it.
    building.drawn ||= !!building.squares && (!this.#near.has(building) || !!building.chunks) && building.squares.every((key) => {
      const square = this.#squares.get(key);
      return !!square && (square.has.has(building.id) || !(square.large || square.chunk || square.asked));
    });
    return building.drawn ? building : undefined;
  }

  /** The blocks within so many metres of a place. */
  *around(x: number, z: number, far: number): Generator<readonly [string, Site]> {
    for (const { id, site, x: mx, z: mz } of this.#buildings.values()) if (Math.abs(mx - x) < far && Math.abs(mz - z) < far) yield [id, site];
  }

  // ---- what the worker says ----

  /** Only the worker calls this, and a test in its place. */
  hear(data: FromBuildings): void {
    if (data.say === 'square') {
      const { key, parts, large, holds } = data;
      let square = this.#squares.get(key);
      if (!parts) {
        if (square) { this.#squares.delete(key); if (square.chunk) this.#take(square.chunk); }
        return;
      }
      if (!square) this.#squares.set(key, (square = { parts, large, holds: new Map(), has: new Map() }));
      square.parts = parts;
      square.holds = new Map(holds);
      if (large || square.chunk) this.#bring(key, square);
      this.#looked = Infinity;
      return;
    }
    const building = this.#buildings.get(data.id);
    if (!building || building.version !== data.version) return;
    if (data.say === 'block') building.squares = data.squares;
    else if (data.say === 'bad') {
      this.#leave(building);
      building.squares = undefined;
      building.drawn = false;
      // A drawing that nobody can read is no drawing: what is published may be one.
      if (building.visit) { building.visit = undefined; this.#draw(building); }
    } else if (this.#near.has(building)) this.#storeys(building, data);
  }

  #storeys(building: Building, { storeys, bulk, sheets, first, version }: Extract<FromBuildings, { say: 'near' }>): void {
    const chunks: Chunk[] = [], now = () => this.#buildings.get(building.id) === building && this.#near.has(building) && building.version === version;
    const since = building.chunks ? -Infinity : 0;
    for (const parts of storeys) this.#put.push(() => { if (now()) chunks.push(this.#chunk(parts, since || performance.now())); else for (const chunk of chunks.splice(0)) this.#take(chunk); });
    // All of it takes the place of what was there before at once.
    this.#put.push(() => {
      if (!now()) { for (const chunk of chunks) this.#take(chunk); return; }
      for (const chunk of building.chunks ?? []) this.#take(chunk);
      building.chunks = chunks;
      for (const chunk of chunks) chunk.shown = true;
      building.bulk = bulk;
      if (building.first !== first || JSON.stringify(building.sheets) !== JSON.stringify(sheets)) building.sheets = sheets;
      building.first = first;
      this.#looked = Infinity;
    });
  }

  /** Has the parts of a square go to the graphics card, once, however often it has changed until then. */
  #bring(key: string, square: Square): void {
    if (square.asked) return;
    square.asked = true;
    this.#put.push(() => {
      square.asked = false;
      if (this.#squares.get(key) !== square) return;
      const { chunk } = square;
      square.chunk = this.#chunk(square.parts, chunk ? -Infinity : performance.now());
      square.chunk.shown = true;
      square.has = square.holds;
      if (chunk) this.#take(chunk);
    });
  }

  // ---- what is on the graphics card ----

  #chunk({ batches, box: [a, b, c, d, e, f] }: Parts, since: number): Chunk {
    return { pieces: batches.map((batch) => this.#piece(batch)), box: new THREE.Box3(new THREE.Vector3(a, b, c), new THREE.Vector3(d, e, f)), low: b < 12 + Math.abs(land.under.value), since, away: 0, shown: false };
  }

  #piece({ form, numbers, fars, footprints, motions }: Batch): Piece {
    const { numbers: wide, moves } = FORMS[form], count = fars.length, room = Math.max(ROOM, THREE.MathUtils.ceilPowerOfTwo(count)), spare = this.#spare.findIndex((one) => one.form === form && one.buffer.count === room);
    const drawn = spare < 0 ? partsMesh(form, room, this.#materialOf(form)) : this.#spare.splice(spare, 1)[0], { buffer, mesh, under } = drawn;
    // The footprints that came with it are numbered as they came.
    const places = footprints.map((row) => this.#footprints.take(row));
    if (places.length) for (let at = 12; at < numbers.length; at += wide) if (numbers[at] >= CIRCLES.length) numbers[at] = places[numbers[at] - CIRCLES.length];
    const goes = motions.map((motion) => this.#motions.take(motion));
    if (moves) for (let at = moves; at < numbers.length; at += wide) numbers[at] = goes[numbers[at]];
    buffer.array.set(numbers);
    buffer.clearUpdateRanges();
    buffer.addUpdateRange(0, count * wide);
    buffer.needsUpdate = true;
    mesh.visible = under.visible = false;
    this.world.stage.add(mesh);
    this.world.stage.add(under);
    return { ...drawn, fars, footprints, motions, count, fresh: true };
  }

  #take({ pieces }: Chunk): void {
    for (const { form, mesh, under, buffer, footprints, motions } of pieces) {
      for (const row of footprints) this.#footprints.leave(row);
      for (const motion of motions) this.#motions.leave(motion);
      this.world.stage.remove(mesh);
      this.world.stage.remove(under);
      if (this.#spare.length < KEPT) this.#spare.push({ form, mesh, under, buffer });
      else { mesh.geometry.dispose(); under.geometry.dispose(); }
    }
  }

  #leave(building: Building): void {
    for (const chunk of building.chunks ?? []) this.#take(chunk);
    building.chunks = building.bulk = undefined;
  }

  *#chunks(): Generator<Chunk> {
    for (const { chunk } of this.#squares.values()) if (chunk) yield chunk;
    for (const { chunks } of this.#near) if (chunks) yield* chunks;
  }

  // ---- each picture ----

  /** Called once the camera is settled, before ./ClientOutsides sees to the previews. */
  prepare(view: THREE.PerspectiveCamera, delta: number): void {
    if (!this.#worker) return;
    const eye = view.getWorldPosition(this.#eye);
    this.#drawings?.next(eye);
    if (this.#land !== land.version) this.#settle();
    if ((this.#looked += delta) > LOOKS) {
      this.#looked = 0;
      this.#look(eye);
    }
    for (let n = 0; n < UPLOADS && this.#put.length; n++) this.#put.shift()!();
  }

  /** Has all of them stand as high as the land is now. */
  #settle(): void {
    this.#land = land.version;
    for (const building of this.#buildings.values()) {
      const stands = land.stands(building.site);
      if (stands === building.stands) continue;
      building.stands = stands;
      this.#worker!.say({ say: 'stands', id: building.id, stands });
      if (this.#near.has(building)) this.#worker!.say({ say: 'near', id: building.id });
    }
  }

  /** Has blocks have all of their detail as far off as `metres`, and with null as far as before anybody chose. */
  see(metres: number | null): void {
    this.distance = blockDistance(metres);
    this.#looked = Infinity;
  }
  /** The same, 1 being as usual. */
  get #detail(): number { return this.distance / NEAR; }

  /** Has as many of the parts be drawn as this camera is to see. */
  draw(view: THREE.PerspectiveCamera, height: number, delta: number): void {
    const eye = view.getWorldPosition(this.#eye), { graphics } = this.world;
    pixel.value = 2 / (height * view.projectionMatrix.elements[5]);
    flow(this.tide ?? Date.now());
    hour.value = this.#hour;
    const fine = (detail.value = this.#detail);
    steepness.value = steep(fine);
    sees.value = Math.min(SEEN, this.distance);
    /** How many of these parts are drawn from so far off, where the budget has all of them come into view `by` times as far off. */
    const shown = (fars: Float32Array, away: number, by: number) => many(fars, seenFrom(away / by, fine));
    // As the land has it: the eye as high over the middle of the world as it is drawn.
    const under = land.under.value, at = eye.clone().setY(eye.y + under), now = performance.now(), world = view.matrixWorld.clone();
    world.elements[13] += under;
    this.#frustum.setFromProjectionMatrix(this.#matrix.multiplyMatrices(view.projectionMatrix, world.invert()), view.coordinateSystem, view.reversedDepth);
    const mirrors = (graphics.mirrors ?? true) && eye.y < 330, seen: { piece: Piece; away: number }[] = [];
    for (const chunk of this.#chunks()) {
      const box = this.#box.copy(chunk.box), away = (chunk.away = chunk.box.distanceToPoint(at));
      const stands = chunk.shown && this.#frustum.intersectsBox(box), hangs = chunk.shown && mirrors && chunk.low && away < MIRRORS;
      if (hangs) [box.min.y, box.max.y] = [2 * under - box.max.y, 2 * under - box.min.y];
      const mirrored = hangs && this.#frustum.intersectsBox(box);
      for (const piece of chunk.pieces) {
        const { mesh, under: mirror } = piece;
        // The renderer takes a moment for what it has not drawn yet, which is better spent before it is in view.
        mesh.visible = chunk.shown && (stands || piece.fresh);
        mirror.visible = chunk.shown && (mirrored || (piece.fresh && chunk.low));
        if (chunk.shown) piece.fresh = false;
        if (!mesh.visible && !mirror.visible) continue;
        seen.push({ piece, away });
        mesh.renderOrder = mirror.renderOrder = away / 1e5 - 1;
        mesh.userData.grown = mirror.userData.grown = Math.min(1, (now - chunk.since) / 500);
      }
    }
    // As far as is chosen, or as the budget goes. A part counts as many times as a bar as it has triangles.
    const budget = this.budget * (graphics.streetDistance ?? STREET_DISTANCE.normal) / STREET_DISTANCE.normal;
    const all = (by: number) => {
      let sum = 0;
      for (const { piece: { fars, form, mesh, under: mirror }, away } of seen) sum += ((mesh.visible ? shown(fars, away, by) : 0) + (mirror.visible ? shown(fars, away, by * MIRRORED) : 0)) * FORMS[form].triangles / 12;
      return sum;
    }, asked = all(1);
    let goal = 1;
    if (asked > budget) {
      let [low, high] = [0.02, 1];
      for (let n = 0; n < 9; n++) { const middle = Math.sqrt(low * high); if (all(middle) > budget) high = middle; else low = middle; }
      goal = low;
    }
    reach.value = goal < reach.value ? goal : Math.min(goal, reach.value * (1 + delta * 0.8));
    const stats = Object.assign(this.stats, { pieces: 0, parts: 0, triangles: 0, asked, near: this.#near.size, reach: reach.value });
    for (const { piece: { fars, form, mesh, under: mirror }, away } of seen) for (const [half, by] of [[mesh, reach.value], [mirror, reach.value * MIRRORED]] as const) {
      if (!half.visible) continue;
      const count = half.geometry.instanceCount = shown(fars, away, by);
      if (!(half.visible = count > 0)) continue;
      stats.pieces++;
      stats.parts += count;
      stats.triangles += count * FORMS[form].triangles;
    }
  }

  /** How much of the hour of the world is over, by which all moves (../extras/block/BuildingMaterial). */
  get #hour(): number { return ((this.tide ?? Date.now()) / 3.6e6) % 1; }

  #look(eye: THREE.Vector3): void {
    const far = this.distance, reaches = MIDDLE * Math.max(1, this.#detail);
    // The small squares are there for as long as something of them may be seen.
    for (const [key, square] of this.#squares) {
      if (square.large) continue;
      const [a, , c, d, , f] = square.parts.box, away = Math.hypot(Math.max(a - eye.x, eye.x - d, 0), Math.max(c - eye.z, eye.z - f, 0));
      if (!square.chunk && away < reaches + 60) this.#bring(key, square);
      else if (square.chunk && away > reaches + 260 && !square.asked) { this.#take(square.chunk); square.chunk = undefined; square.has = new Map(); }
    }
    const walled: Walled[] = [];
    for (const building of this.#buildings.values()) {
      const { id, site: { min, size }, x, z, first, sheets } = building, away = Math.hypot(Math.max(min.x - eye.x, eye.x - min.x - size.x, 0), Math.max(min.z - eye.z, eye.z - min.z - size.z, 0));
      if (this.#near.has(building)) {
        if (first && sheets.length && away < sees.value) walled.push({ id, first, sheets, x, z, away });
        if (away < far + GOES) continue;
        this.#near.delete(building);
        this.#leave(building);
      } else if (away < far + COMES) {
        this.#near.add(building);
        this.#worker!.say({ say: 'near', id });
      }
    }
    this.world.paint.walls.near(walled);
  }

  /** The nearest part along a ray as it is drawn. What it meets is a place on the plain. */
  raycast(ray: THREE.Ray, near = 0, far = Infinity): StageHit | undefined {
    const from = ray.origin.clone().setY(ray.origin.y + land.under.value), way = ray.direction.clone().normalize(), start = from.toArray(), along = way.toArray(), lifted = new THREE.Ray(from, way), point = new THREE.Vector3();
    let best: { distance: number; stands: number } | undefined;
    const hour = this.#hour;
    for (const { box, pieces, shown } of this.#chunks()) {
      if (!shown || !(box.containsPoint(from) || (lifted.intersectBox(box, point) && point.distanceTo(from) < (best?.distance ?? far)))) continue;
      for (const { form, buffer, count, fars } of pieces) {
        const numbers = buffer.array, { numbers: wide, corners, moves } = FORMS[form], rows = corners && this.#footprints.rows, poses = this.#motions.rows, { long } = this.#motions;
        for (let i = 0, at = 0; i < count; i++, at += wide) {
          const [o, d] = moves ? stilled(moves, numbers, at, poses, numbers[at + moves] * long, hour, start, along) : [start, along];
          const distance = hit(form, numbers, at, rows ? rows.subarray(numbers[at + 12] * ROW, (numbers[at + 12] + 1) * ROW) : undefined, o, d);
          // What is not drawn from so far off is not in the way either.
          if (distance === undefined || distance < near || distance > (best?.distance ?? far) || distance > drawnFrom(fars[i], this.#detail) * reach.value) continue;
          best = { distance, stands: numbers[at + 11] };
        }
      }
    }
    if (!best) return undefined;
    const { distance, stands } = best;
    from.addScaledVector(way, distance).y -= stands;
    return { host: '', instance: 0, distance, point: from };
  }
}

declare module '../World' {
  interface Systems {
    buildings: ClientBuildings;
  }
}
