// One host's bubble as the page's own worker holds it (./worker.ts): which entity needs which
// build, what each build gave, and the merged chunks the page draws.
//
// Nothing in here runs a blueprint's code. It decides what to ask of the host's sandbox, and it
// takes every answer as a stranger's: the bytes go to the check (`Bubble.place` of mv-mesh-web,
// which is mv_mesh::place), and only what passes is kept there, placed, and merged.
//
// Everything is kept by entity id and by build key, never by a place in the manifest's lists,
// which shift between reloads. And everything is kept for this host alone: a host's builds share
// one realm in its sandbox and can disturb each other, so no mesh of one host is ever used for
// another.

import { Bubble, buildKey, handedSize } from '../wasm/mv_mesh_web.js';
import type { Built, EntityState, Job, WorkerEntity } from './protocol';

/** The bytes one vertex and one triangle take in a mesh (the shape mv-mesh documents). */
const VERTEX_BYTES = 20;
const TRIANGLE_BYTES = 6;
/** How often a merge is run again for entities the bubble asks to have placed again. Each round can only make room, so it settles; this is the stop if it does not. */
const MERGE_ROUNDS = 4;

/** The failures with which the page hands a job back before any code ran (./client.ts). */
const NOT_RUN = new Set(['module-too-long', 'assets-too-long', 'blob-missing']);

/** What a build gave, in the entity's own frame. Its bytes are whatever arrived: only the check reads them. */
interface Mesh {
  vertices: number;
  triangles: number;
  bytes: Uint8Array;
}

/** Why an entity has no mesh. */
interface Failure {
  code: string;
  message: string;
  line?: number;
  column?: number;
}

const isMesh = (held: Mesh | Failure): held is Mesh => 'bytes' in held;

/** One entity of the scene the host named last. */
interface Held {
  entity: WorkerEntity;
  /** The build key in hex. Empty if the manifest's names for its blobs are not names. */
  key: string;
  /** What the build is asked, if it has to be. */
  ask: Job | undefined;
  ready: boolean;
  /**
   * The last verdict of the check for this entity: for which key and which place it was given,
   * and why the mesh was refused, if it was. While it stands for another key than `key`, the
   * bubble still holds the mesh of that old key: a changed entity keeps its old mesh until the
   * new one is built or fails.
   */
  judged: { key: string; floats: Float32Array; refused: Failure | undefined } | undefined;
}

/** One changed chunk, as the page's `chunk` call takes it. */
export interface ChunkOut {
  index: number;
  buffer: ArrayBuffer | null;
  vertices: number;
  triangles: number;
}

const hex = (bytes: Uint8Array) => Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
const same = (a: Float32Array, b: Float32Array) => a.length === b.length && a.every((value, at) => Object.is(value, b[at]));

export class HostBubble {
  private readonly bubble = new Bubble();
  /** The entities of the scene, in the order of their ids. */
  private entities = new Map<number, Held>();
  /** The ids in the order the manifest lists them, which is the order of a `ready` list. */
  private order: number[] = [];
  /** What every build of this host gave, by build key: a mesh, or why there is none. A failed key is not built again until it changes. */
  private readonly builds = new Map<string, Mesh | Failure>();
  /** The bytes of the meshes in `builds`. */
  private heldBytes = 0;
  /** Builds that gave nothing through no fault of their own. They are tried again when the host names its next manifest. */
  private readonly postponed = new Map<string, Failure>();
  /** Why nothing more is built for this scene: the host's sandbox was ended, or its meshes are over the bubble's budget. */
  private struck: Failure | undefined;
  /** The key of the build that is out. */
  private out: string | undefined;
  /**
   * The modules whose code ran in the pass that is open. They share the worker's realm with the
   * build that is out, and code of a module can run on after its build was answered, so a build
   * that runs into the clock behind another module may be the one that waited and not the one
   * that held the worker.
   */
  private ran = new Set<string>();
  /** The keys that had their one more try for that reason. */
  private retried = new Set<string>();
  /** The key that is built first in the next pass: alone in a fresh worker, it answers for itself. */
  private first: string | undefined;
  /** The entities the last merge found over the bubble's budget. */
  private over = new Set<number>();
  /** What the page was told of each entity last, to tell it only what changed. */
  private told = new Map<number, string>();

  /** `maxBubbleLen` is the most bytes of built meshes that are kept for the host: what a bubble at its caps draws (`bubbleLen`). */
  constructor(private readonly maxBubbleLen: number) {}

  /** The host named a manifest: the whole scene, and which of its entities hold all their blobs. */
  scene(entities: WorkerEntity[], ready: Uint8Array): void {
    const before = this.entities;
    this.entities = new Map();
    this.order = entities.map((entity) => entity.id);
    for (const [at, entity] of entities.entries()) {
      let key = '';
      let ask: Job | undefined;
      try {
        const size = handedSize(entity.floats.subarray(8, 11), entity.floats[7]);
        const seed = buildKey(entity.module, entity.assets, entity.params, size);
        key = hex(seed);
        ask = { module: entity.module, assets: entity.assets, params: entity.params, size: [size[0], size[1], size[2]], seed };
      } catch {
        // A manifest that passed the client's checks names its blobs well. This is for one that did not.
      }
      this.entities.set(entity.id, { entity, key, ask, ready: ready[at] === 1, judged: before.get(entity.id)?.judged });
    }
    this.entities = new Map([...this.entities].sort(([a], [b]) => a - b));
    for (const id of before.keys()) if (!this.entities.has(id)) this.bubble.remove(id);
    // A new manifest is a new try for what was put off, and the builds nothing names any more are let go.
    this.struck = undefined;
    this.postponed.clear();
    this.retried.clear();
    if (!Array.from(this.entities.values()).some((held) => held.key === this.first)) this.first = undefined;
    const wanted = new Set(Array.from(this.entities.values(), (held) => held.key));
    for (const [key, build] of this.builds) {
      if (wanted.has(key)) continue;
      this.builds.delete(key);
      if (isMesh(build)) this.heldBytes -= build.bytes.length;
    }
    // The page forgets what it knew of the old scene's entities, so it is told of every one.
    this.told.clear();
    this.settle();
  }

  /** Which entities hold all their blobs now, in the order of the last scene. */
  ready(ready: Uint8Array): void {
    for (const [at, id] of this.order.entries()) {
      const held = this.entities.get(id);
      if (held) held.ready = ready[at] === 1;
    }
  }

  /** The next build to ask of the host's sandbox: the first entity by id that is ready and whose key was not built. One at a time. */
  next(): { key: string; ask: Job } | undefined {
    if (this.struck || this.out !== undefined) return undefined;
    const waits = Array.from(this.entities.values()).filter(({ key, ask, ready }) => ready && ask && !this.builds.has(key) && !this.postponed.has(key));
    // The build that is owed one more try goes before every other, so that no other module ran in its pass.
    const { key, ask } = waits.find((held) => held.key === this.first) ?? waits[0] ?? {};
    if (key === undefined || !ask) return undefined;
    if (key === this.first) this.first = undefined;
    this.out = key;
    return { key, ask };
  }

  /** The host's sandbox was ended: what is built next runs in a fresh worker. */
  passOver(): void {
    this.ran.clear();
  }

  /** The sandbox answered the build that was out. */
  built(key: string, built: Built): void {
    if (this.out === key) this.out = undefined;
    const module = Array.from(this.entities.values()).find((held) => held.key === key)?.entity.module;
    const wanted = module !== undefined;
    const behind = wanted && Array.from(this.ran).some((other) => other !== module);
    if (wanted && (built.ok || !NOT_RUN.has(built.kind))) this.ran.add(module);
    if (built.ok) {
      // A stranger's answer: the page checked its shape, and nothing is read from the bytes here.
      const length = built.buffer.byteLength;
      if (!wanted) return;
      // A host can name thousands of entities that each build a mesh of their own. What is over a bubble's worth is never drawn, so it is not kept and not built.
      if (this.heldBytes + length > this.maxBubbleLen) this.struck = { code: 'bubble-budget', message: `the meshes built for this bubble are over the ${this.maxBubbleLen} bytes a bubble draws` };
      else {
        this.builds.set(key, { vertices: built.vertices, triangles: built.triangles, bytes: new Uint8Array(built.buffer) });
        this.heldBytes += length;
      }
    } else {
      const failure: Failure = { code: built.kind, message: built.message, line: built.line, column: built.column };
      if (built.kind === 'clock' && built.ended && !built.retry && behind && !this.retried.has(key)) {
        // It ran into the clock behind another module of its pass. It is built once more, first in a fresh pass, and fails for good if it runs into the clock there.
        this.retried.add(key);
        this.first = key;
      } else {
        if (built.ended) this.struck = failure;
        if (!built.retry && wanted) this.builds.set(key, failure);
        else if (!built.ended) this.postponed.set(key, failure);
      }
      if (built.ended) this.passOver();
    }
    this.settle();
  }

  /**
   * Places every entity whose build is held and whose mesh is not placed as it stands now. A
   * build that failed takes the entity's old mesh out. An entity that only moved is placed again
   * from the build that is held, with no new build. `only` narrows it to these ids.
   */
  private settle(only?: Set<number>): void {
    for (const [id, held] of this.entities) {
      if (only && !only.has(id)) continue;
      const build = this.builds.get(held.key);
      if (build === undefined) {
        // Not built yet: the old mesh stays. Not to be built for this scene: it goes, so that only a drawn entity has a mesh.
        if (held.judged && held.judged.key !== held.key && (!held.ask || this.struck || this.postponed.has(held.key))) {
          this.bubble.remove(id);
          held.judged = undefined;
        }
        continue;
      }
      if (held.judged && held.judged.key === held.key && same(held.judged.floats, held.entity.floats)) continue;
      let refused: Failure | undefined;
      if (isMesh(build)) {
        const verdict = this.bubble.place(id, build.vertices, build.triangles, build.bytes, held.entity.floats);
        if (!verdict.ok) refused = { code: verdict.code ?? 'mesh', message: verdict.message ?? '' };
        verdict.free();
      } else refused = build;
      if (refused) this.bubble.remove(id);
      held.judged = { key: held.key, floats: held.entity.floats, refused };
    }
  }

  /** Merges, and says what the page has to hear: the chunks that changed and the entities whose state did. */
  changes(): { chunks: ChunkOut[]; states: EntityState[] } {
    const chunks = new Map<number, ChunkOut>();
    for (let round = 0; round < MERGE_ROUNDS; round++) {
      const merged = this.bubble.merge();
      for (let at = 0; at < merged.chunks; at++) {
        const index = merged.index(at) ?? 0;
        chunks.set(index, { index, buffer: (merged.take(at)?.buffer as ArrayBuffer | undefined) ?? null, vertices: merged.vertices(at) ?? 0, triangles: merged.triangles(at) ?? 0 });
      }
      this.over = new Set(merged.over);
      const again = new Set(merged.again);
      merged.free();
      if (again.size === 0) break;
      // The bubble let go of these meshes while they did not fit, and now they would.
      for (const id of again) {
        const held = this.entities.get(id);
        if (held) held.judged = undefined;
      }
      this.settle(again);
    }
    const states: EntityState[] = [];
    for (const [id, held] of this.entities) {
      const state = this.state(id, held);
      const text = JSON.stringify(state);
      if (this.told.get(id) === text) continue;
      this.told.set(id, text);
      states.push(state);
    }
    return { chunks: [...chunks.values()], states };
  }

  /** Where an entity stands. */
  private state(id: number, held: Held): EntityState {
    const failed = (state: 'failed' | 'over', why: Failure): EntityState => ({ id, state, ...why });
    if (!held.ask) return failed('failed', { code: 'manifest', message: 'the manifest does not name the blobs of this entity' });
    if (held.judged?.key === held.key) {
      if (held.judged.refused) return failed('failed', held.judged.refused);
      if (this.over.has(id)) return failed('over', { code: 'bubble-budget', message: 'the bubble draws no more vertices or triangles than its budget' });
      return { id, state: 'drawn' };
    }
    if (!held.ready) return { id, state: 'waiting' };
    const postponed = this.postponed.get(held.key);
    if (postponed) return failed('failed', postponed);
    if (this.struck) return failed('over', this.struck);
    return { id, state: 'building' };
  }

  /** The host is gone: the bubble's memory in mv-mesh-web is given back. */
  free(): void {
    this.bubble.free();
  }
}

/** The bytes of a bubble's meshes at both of its caps: the most a host's builds are kept of. */
export const bubbleLen = (maxVertices: number, maxTriangles: number) => VERTEX_BYTES * maxVertices + TRIANGLE_BYTES * maxTriangles;
