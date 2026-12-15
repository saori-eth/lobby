// What is inside the blocks this client visits: what each thing's blueprint builds, and until that
// is there, the room the thing claims.
//
// A block's host declares its content in a manifest (see `Manifest` and `Entity` in crates/proto),
// which the state machine fetches while this client is a visitor and reports as a scene (see
// *Content* in crates/client-web). Every entity of a scene declares the box it is drawn in, and that
// box is drawn at once, as a placeholder: thin lines in the colour of the block's owner, a little
// brighter once every blob of the entity's blueprint has arrived. A visitor has the boxes before any
// of the bulk, and is never kept waiting for it.
//
// Running the blueprints' code is not done here (see ../blueprint/client, which is handed every scene
// as it is reported). What comes back is drawn here: the built entities of a block as a few merged
// chunks of triangles (see ../blueprint/material), and for each entity how its build stands. A built
// entity's box gives way to its mesh, and the box of one whose build failed stays, dimmer. Why a
// build failed is a stranger's text: it is kept for dev tools and is never put on the page or into
// the world.
//
// A box and a chunk are given in the block's own frame, whose origin is the corner of the block's
// box with the lowest x and z, on the ground. So all that is drawn of a scene hangs in one group that
// stands at that corner, and a block that moves takes it along. Nothing of a scene is drawn outside
// its block's box as the node describes it: a manifest is only checked against the largest box a
// block can have, so an entity's box that reaches out of a smaller block is cut off at the block's
// sides here, and so is its mesh, by the material that draws it.

import { Fn, attribute, cameraPosition, mix, positionWorld, smoothstep, userData, vec3, vec4 } from 'three/tsl';
import * as THREE from 'three/webgpu';
import { createBlueprints, type Blueprints, type EntityState } from '../blueprint/client';
import { chunkMesh, contentLook, disposeChunk, resize, spareChunk, type ContentLook } from '../blueprint/material';
import { System } from '../core/System';
import type { BlockInfo } from './Blocks';
import type { WorldOptions } from '../core/World';
import type { Scene, SceneProgress } from './Network';
import { identityTint } from '../lib/tint';
import { display } from '../lib/display';

/** How the build of an entity stands (`EntityState` in ../blueprint/client). */
type Build = EntityState['state'];

/** What the panel and a check from outside read of one visited block's content. */
export interface ContentInfo {
  /** The peer that hosts the block, in hex. */
  host: string;
  /** The identity the block belongs to, in hex, while a node lists the block. */
  owner: string | undefined;
  /** The scene, while one is known: its manifest's name, its blobs and its entities. */
  scene: Scene | undefined;
  /** Why the scene the host named is refused, if it is. Nothing of the block is drawn then. */
  refused: string | undefined;
  /** The host has delivered nothing for a while, and nothing has arrived since. */
  stalled: boolean;
  /** Every blob of the scene has arrived. */
  complete: boolean;
  /** How many blobs and bytes of the scene have arrived, of how many. */
  progress: SceneProgress;
  /**
   * How many of the scene's entities have every blob of their blueprint, and how many have a box in the
   * block. A box counts whether it shows or has given way to the entity's mesh.
   */
  ready: number;
  drawn: number;
  /** The corner the boxes are placed from, in the world, while a node lists the block. */
  corner: { x: number; z: number } | undefined;
  /** How many of the scene's entities stand in each state of their build, of those a state is reported for. */
  states: Record<Build, number>;
  /** The entities whose build failed, each with the reason. The reasons are a stranger's text: for dev tools only. */
  failures: EntityState[];
  /** What the built entities are drawn with: how many chunks, and the vertices and triangles in them. */
  chunks: number;
  vertices: number;
  triangles: number;
}

/**
 * How far above the ground the lowest edges of a box are drawn, in metres. A box that stands on the
 * ground would otherwise share its lower edges with it, and the two would fight over the same pixels,
 * as a block's floor would (see ./Blocks).
 */
const LIFT = 0.02;

/** The twelve edges of a box, as pairs of corners: bit 0 of a corner picks the high x, bit 1 the high y, bit 2 the high z. */
const EDGES = [0, 1, 2, 3, 4, 5, 6, 7, 0, 2, 1, 3, 4, 6, 5, 7, 0, 4, 1, 5, 2, 6, 3, 7];

/**
 * How bright an entity's box is drawn, as a part of its owner's colour, by how its build stands. A box
 * whose entity is drawn is not drawn at all: the mesh stands in its place. One whose build failed, or
 * whose turn never came because the block's budget was used up, is dimmer than one that still waits.
 */
const LIGHT: Record<Build, number> = { waiting: 0.3, building: 0.8, drawn: 0, failed: 0.12, over: 0.12 };

/**
 * What the materials read of the scene they are drawing, which every object of the scene carries as
 * its `userData`: the owner's colour for the boxes, and the block's size for the chunks.
 */
interface Look extends ContentLook {
  tint: THREE.Color;
}

// One material for the boxes of every scene, so that the renderer builds its shader once; it is a
// node material, which three.js turns into WGSL for WebGPU and GLSL for the WebGL 2 it falls back to.
// The lines are a pixel wide, like a block's edges, and fade with distance as those do.
const MATERIAL = new THREE.NodeMaterial();
MATERIAL.fog = false;
MATERIAL.fragmentNode = Fn(() => {
  const tint = userData('tint', 'color') as unknown as THREE.Node<'color'>;
  // How bright the entity's box is (`LIGHT`), the same at all its corners.
  const light = attribute('light', 'float');
  light.lessThanEqual(0).discard();
  const fog = smoothstep(60, 420, positionWorld.sub(cameraPosition).length());
  return vec4(display(mix(tint.mul(light), vec3(0, 0.0006, 0.0015), fog)), 1);
})();

/** What is known of one host's content. */
interface Entry {
  host: string;
  scene: Scene | undefined;
  /** For each entity of `scene`, 1 if every blob of its blueprint has arrived. */
  ready: Uint8Array;
  refused: string | undefined;
  stalled: boolean;
  complete: boolean;
  progress: SceneProgress;
  /** The block as it was when the content was last placed, if a node listed it. */
  block: BlockInfo | undefined;
  /** All that is drawn of the scene. It stands at the block's corner, and is in the world while a node lists the block. */
  group: THREE.Group;
  /** The boxes of `scene`, cut to `block`. */
  boxes: THREE.LineSegments | undefined;
  /** For each entity, where its 24 corners begin in the boxes' attributes, or -1 if it has no box. */
  starts: Int32Array;
  /** The mesh of each chunk of built entities, by the chunk's number. A chunk that is empty has none. */
  chunks: (THREE.Mesh | undefined)[];
  /** The ids of the entities of `scene`. */
  ids: Set<number>;
  /** How the build of each entity stands, by the entity's id, as far as it has been reported. */
  states: Map<number, EntityState>;
  look: Look;
}

/** The object that draws boxes: a line between each two of these corners, three numbers to a corner, none of them lit yet. */
function lines(corners: number[], look: Look): THREE.LineSegments {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(corners, 3));
  geometry.setAttribute('light', new THREE.Float32BufferAttribute(new Float32Array(corners.length / 3), 1));
  const object = new THREE.LineSegments(geometry, MATERIAL);
  object.userData = look;
  return object;
}

/** A scene's boxes for `Graphics.keep` (see ./Graphics): one line of no scene, never shown and never disposed of. */
function spareContent(): THREE.Object3D {
  return lines([0, 0, 0, 1, 0, 0], { ...contentLook(1, 1, 1), tint: new THREE.Color() });
}

const NOTHING: SceneProgress = { blobs: 0, blobsTotal: 0, bytes: 0, bytesTotal: 0 };

/** How many bytes of how many, for the panel, both in the unit that suits the larger. */
function sizes(bytes: number, total: number): string {
  if (total < 1024) return `${bytes} of ${total} B`;
  const [unit, name] = total < 1024 * 1024 ? [1024, 'KiB'] : [1024 * 1024, 'MiB'];
  return `${(bytes / unit).toFixed(1)} of ${(total / unit).toFixed(1)} ${name}`;
}

/** Takes the mesh of one chunk out of its group, and gives up what the renderer made for it and its buffers. */
function drop(known: Entry, index: number): void {
  const mesh = known.chunks[index];
  if (!mesh) return;
  known.chunks[index] = undefined;
  known.group.remove(mesh);
  disposeChunk(mesh);
}

/** Takes the boxes of a host's scene away, and gives up what the renderer made for them. */
function clear(known: Entry): void {
  if (!known.boxes) return;
  known.group.remove(known.boxes);
  known.boxes.geometry.dispose();
  known.boxes.dispose();
  known.boxes = undefined;
}

/**
 * Writes how bright each entity's box is into the corners of the box. Until the entity's build is
 * reported, that is by whether its blobs have arrived.
 */
function light(known: Entry): void {
  const attribute = known.boxes?.geometry.getAttribute('light');
  if (!attribute || !known.scene) return;
  const { entities } = known.scene;
  known.starts.forEach((start, index) => {
    if (start < 0) return;
    const build = known.states.get(entities[index].id)?.state ?? (known.ready[index] ? 'building' : 'waiting');
    (attribute.array as Float32Array).fill(LIGHT[build], start, start + EDGES.length);
  });
  attribute.needsUpdate = true;
}

/** How many entities stand in each state of their build. */
function counts(known: Entry): Record<Build, number> {
  const counted: Record<Build, number> = { waiting: 0, building: 0, drawn: 0, failed: 0, over: 0 };
  for (const { state } of known.states.values()) counted[state] += 1;
  return counted;
}

/** What `list` gives of one host's content. */
function info(known: Entry): ContentInfo {
  const meshes = known.chunks.filter((mesh) => mesh !== undefined);
  return {
    host: known.host,
    owner: known.block?.owner,
    scene: known.scene,
    refused: known.refused,
    stalled: known.stalled,
    complete: known.complete,
    progress: known.progress,
    ready: known.ready.reduce((count, ready) => count + ready, 0),
    drawn: known.starts.reduce((count, start) => count + Number(start >= 0), 0),
    corner: known.block && { x: known.block.min.x, z: known.block.min.z },
    states: counts(known),
    failures: [...known.states.values()].filter(({ state }) => state === 'failed'),
    chunks: meshes.length,
    vertices: meshes.reduce((count, mesh) => count + mesh.geometry.getAttribute('position').count, 0),
    triangles: meshes.reduce((count, mesh) => count + (mesh.geometry.getIndex()?.count ?? 0) / 3, 0),
  };
}

/**
 * What is inside the visited blocks, as a system. It hears from the network what is known of each
 * host's scene and from the blocks when a box may have changed, and has no work in a tick: what it
 * draws changes as those reports and the blueprints' builds come in.
 */
export class Content extends System {
  /** What is known of the content of every host a scene was reported for, by host. */
  readonly #entries = new Map<string, Entry>();

  /** What has the blueprints of the scenes built, from `init` on. */
  #blueprints!: Blueprints;

  /**
   * Starts what builds blueprints. With `safemode` no blueprint's code is run at all: every thing in a
   * block keeps its box, which is the way back in when somebody's code takes the page down. It also
   * hands the renderer a spare of a scene's boxes and one of a chunk (see `Graphics.keep`).
   */
  init(options: WorldOptions): void {
    const { graphics, network, blocks } = this.world;
    this.#blueprints = createBlueprints({
      // What stands in a block is built from the blobs the state machine holds, which it gives by name
      // once there is one: the bytes of a blob that has arrived whole, by its name in hex.
      blob: (hash) => network.blob(hash),
      safemode: options.safemode ?? false,
      // A host's budget and the mark of a crash are kept by the identity its block belongs to.
      owner: (host) => blocks.list().find((info) => info.host === host)?.owner,
      chunk: (host, index, buffer, vertices, triangles) => {
        // A chunk of a block that was left while it was made is nobody's.
        const known = this.#entries.get(host);
        if (!known?.scene) return;
        drop(known, index);
        if (!buffer || triangles === 0) return;
        const mesh = chunkMesh(buffer, vertices, triangles, known.look);
        mesh.name = `chunk ${index}`;
        known.chunks[index] = mesh;
        known.group.add(mesh);
      },
      states: (host, states) => {
        const known = this.#entries.get(host);
        if (!known?.scene) return;
        // A report about an entity that a newer scene no longer has is about nothing.
        for (const state of states) if (known.ids.has(state.id)) known.states.set(state.id, state);
        light(known);
      },
    });
    graphics.keep(spareContent(), spareChunk());
  }

  /** Begins to listen to the network for what is known of each host's scene, and to the blocks for a box that may have changed. */
  start(): void {
    const { network, blocks } = this.world;
    network.on('sceneKnown', (host, scene, ready) => this.known(host, scene, ready));
    network.on('sceneProgress', (host, progress) => this.progress(host, progress));
    network.on('entitiesReady', (host, ready) => this.ready(host, ready));
    network.on('sceneComplete', (host) => this.complete(host));
    network.on('sceneRefused', (host, why) => this.refused(host, why));
    network.on('sceneStalled', (host) => this.stalled(host));
    network.on('sceneGone', (host) => this.gone(host));
    // What is drawn of a block's content stands in the block's box, so it is placed again whenever the
    // box may have changed.
    blocks.on('placed', (host) => this.placed(host));
  }

  // What the network reports of a host's scene: see `NetworkEvents` in ./Network, whose events of a
  // scene the next seven mirror.

  /**
   * The host's manifest has arrived: `scene` is what is in its block, in place of whatever was known of
   * it, and `ready` says of each entity whether every blob of its blueprint is held (1) or not (0). All
   * that is drawn of it hangs in a group named `inside <host>`, its boxes in an object `content <host>`
   * and its built chunks in meshes `chunk <n>`.
   */
  known(host: string, scene: Scene, ready: Uint8Array): void {
    const known = this.#entry(host);
    Object.assign(known, { scene, ready, refused: undefined, stalled: false, complete: false, progress: NOTHING });
    // An entity that is in the scene no longer has no state. The others keep theirs, and their meshes,
    // until the blueprints report how the new scene changes them.
    known.ids = new Set(scene.entities.map((entity) => entity.id));
    for (const id of known.states.keys()) if (!known.ids.has(id)) known.states.delete(id);
    this.#place(known);
    this.#blueprints.scene(host, scene, ready);
  }

  /** More of the host's scene has arrived. */
  progress(host: string, progress: SceneProgress): void {
    const known = this.#entries.get(host);
    if (known) Object.assign(known, { progress, stalled: false });
  }

  /** A blob of the host's scene has arrived whole, so `ready` may differ from what was last given. */
  ready(host: string, ready: Uint8Array): void {
    const known = this.#entries.get(host);
    if (!known) return;
    known.ready = ready;
    light(known);
    this.#blueprints.ready(host, ready);
  }

  /** Every blob of the host's scene has arrived. */
  complete(host: string): void {
    const known = this.#entries.get(host);
    if (known) known.complete = true;
  }

  /** The scene the host named is refused, and `why` says why: nothing of that block is drawn, also not what was. */
  refused(host: string, why: string): void {
    const known = this.#entry(host);
    this.#leave(known);
    Object.assign(known, { scene: undefined, ready: new Uint8Array(), starts: new Int32Array(), refused: why });
    Object.assign(known, { stalled: false, complete: false, progress: NOTHING });
  }

  /** The host has delivered nothing for a while. What is known stands. */
  stalled(host: string): void {
    // A host that has named a manifest and not delivered it is not listed, so there is nothing to mark.
    const known = this.#entries.get(host);
    if (known) known.stalled = true;
  }

  /** There is no scene of this host any more: all that was drawn of it is taken away for good. */
  gone(host: string): void {
    const known = this.#entries.get(host);
    if (!known) return;
    this.#leave(known);
    this.#entries.delete(host);
  }

  /** A node listed the block `host` hosts anew, or no longer lists it: its box may have moved or changed. */
  placed(host: string): void {
    const known = this.#entries.get(host);
    if (known) this.#place(known);
  }

  /** Every visited block whose scene is known or refused. */
  list(): ContentInfo[] {
    return [...this.#entries.values()].map(info);
  }

  /**
   * The panel's text: a line for each of them, saying how much has arrived and how many entities are
   * built, or why its scene is refused.
   */
  line(): string {
    const parts = [...this.#entries.values()].map((known) => {
      const whose = `${(known.block?.owner ?? known.host).slice(0, 8)}'s`;
      if (known.refused !== undefined) return `${whose} refused: ${known.refused}`;
      const { blobs, blobsTotal, bytes, bytesTotal } = known.progress;
      const stalled = known.stalled ? ', stalled' : '';
      return `${whose} ${blobs} of ${blobsTotal} blobs, ${sizes(bytes, bytesTotal)}${stalled}${this.#built(known)}`;
    });
    return parts.length ? parts.join('\n') : 'none';
  }

  /** What is known of a host's content, which is nothing yet if the host is new. */
  #entry(host: string): Entry {
    let known = this.#entries.get(host);
    if (!known) {
      known = {
        host,
        scene: undefined,
        ready: new Uint8Array(),
        refused: undefined,
        stalled: false,
        complete: false,
        progress: NOTHING,
        block: undefined,
        group: new THREE.Group(),
        boxes: undefined,
        starts: new Int32Array(),
        chunks: [],
        ids: new Set(),
        states: new Map(),
        look: { ...contentLook(0, 0, 0), tint: new THREE.Color() },
      };
      known.group.name = `inside ${host}`;
      this.#entries.set(host, known);
    }
    return known;
  }

  /** Takes all that is drawn of a host's content out of the scene for good, and has its blueprints forgotten. */
  #leave(known: Entry): void {
    this.#blueprints.gone(known.host);
    clear(known);
    known.chunks.forEach((_, index) => drop(known, index));
    known.chunks = [];
    known.ids.clear();
    known.states.clear();
    this.world.graphics.scene.remove(known.group);
  }

  /**
   * Puts a host's content where its block is as the node lists it now, and builds the boxes of its scene
   * afresh, since they are cut to the block. The chunks only move with the group and are cut to the new
   * size as they are drawn: nothing of them is built again.
   */
  #place(known: Entry): void {
    const { graphics, blocks } = this.world;
    clear(known);
    const block = blocks.list().find((info) => info.host === known.host);
    known.block = block;
    const scene = known.scene;
    // No box is drawn until one is made below.
    known.starts = new Int32Array(scene?.entities.length ?? 0).fill(-1);
    // A scene whose block no node lists has nowhere to stand. The visit ends with the block, so
    // the scene is about to go too.
    if (!scene || !block) {
      graphics.scene.remove(known.group);
      return;
    }
    known.look.tint.set(identityTint(block.owner));
    resize(known.look, block.size.x, block.size.y, block.size.z);
    known.group.position.set(block.min.x, 0, block.min.z);
    graphics.scene.add(known.group);

    const top = [block.size.x, block.size.y, block.size.z];
    const corners: number[] = [];
    scene.entities.forEach((entity, index) => {
      // The box, cut to the block's own. What is left of a box that lies outside it has no size.
      const low = entity.low.map((value) => Math.max(value, 0));
      const high = entity.high.map((value, axis) => Math.min(value, top[axis]));
      if (low.some((value, axis) => value >= high[axis])) return;
      // Its lowest edges are lifted off the ground. A thing that lies flatter on the ground than that
      // is still a thing in the block: it is drawn as its outline alone, at that height.
      low[1] = Math.max(low[1], LIFT);
      high[1] = Math.max(high[1], low[1]);
      known.starts[index] = corners.length / 3;
      for (const corner of EDGES) {
        corners.push(corner & 1 ? high[0] : low[0], corner & 2 ? high[1] : low[1], corner & 4 ? high[2] : low[2]);
      }
    });
    if (corners.length === 0) return;

    const boxes = lines(corners, known.look);
    boxes.name = `content ${known.host}`;
    known.boxes = boxes;
    light(known);
    known.group.add(boxes);
  }

  /**
   * The end of a host's line in the panel: how many of its entities are built, or why none is. Only
   * numbers and the page's own words: nothing a host or its code wrote.
   */
  #built(known: Entry): string {
    if (known.states.size === 0) {
      const note = this.#blueprints.note();
      return note === undefined ? '' : `, ${note}`;
    }
    const { drawn, failed, over } = counts(known);
    if (failed === 0 && over === 0) return `, ${drawn} of ${known.scene?.entities.length ?? 0} drawn`;
    return `, ${drawn} drawn${failed ? `, ${failed} failed` : ''}${over ? `, ${over} over budget` : ''}`;
  }
}

declare module '../core/World' {
  interface Systems {
    content: Content;
  }
  interface WorldOptions {
    /** Run no blueprint's code at all: every entity keeps its box. Left out, blueprints are built. */
    safemode?: boolean;
  }
}
