// What is inside the bubbles this client visits: what each thing's blueprint builds, and until that
// is there, the room the thing claims.
//
// A bubble's host declares its content in a manifest (see `Manifest` and `Entity` in crates/proto),
// which the state machine fetches while this client is a visitor and reports as a scene (see
// *Content* in crates/client-web). Every entity of a scene declares the box it is drawn in, and that
// box is drawn at once, as a placeholder: thin lines in the colour of the bubble's owner, a little
// brighter once every blob of the entity's blueprint has arrived. A visitor has the boxes before any
// of the bulk, and is never kept waiting for it.
//
// Running the blueprints' code is not done here (see ./blueprint/client, which is handed every scene
// as it is reported). What comes back is drawn here: the built entities of a bubble as a few merged
// chunks of triangles (see ./blueprint/material), and for each entity how its build stands. A built
// entity's box gives way to its mesh, and the box of one whose build failed stays, dimmer. Why a
// build failed is a stranger's text: it is kept for dev tools and is never put on the page or into
// the world.
//
// A box and a chunk are given in the bubble's own frame, whose origin is the corner of the bubble's
// box with the lowest x and z, on the ground. So all that is drawn of a scene hangs in one group that
// stands at that corner, and a bubble that moves takes it along. Nothing of a scene is drawn outside
// its bubble's box as the node describes it: a manifest is only checked against the largest box a
// bubble can have, so an entity's box that reaches out of a smaller bubble is cut off at the bubble's
// sides here, and so is its mesh, by the material that draws it.

import { Fn, attribute, cameraPosition, mix, positionWorld, smoothstep, userData, vec3, vec4 } from 'three/tsl';
import * as THREE from 'three/webgpu';
import { createBlueprints, type EntityState } from './blueprint/client';
import { chunkMesh, contentLook, disposeChunk, resize, type ContentLook } from './blueprint/material';
import type { BubbleInfo, Bubbles } from './bubbles';
import type { Scene, SceneProgress } from './net';
import { identityTint } from './tint';
import { display } from './world';

/** How the build of an entity stands (`EntityState` in ./blueprint/client). */
type Build = EntityState['state'];

/** What the panel and a check from outside read of one visited bubble's content. */
export interface ContentInfo {
  /** The peer that hosts the bubble, in hex. */
  host: string;
  /** The identity the bubble belongs to, in hex, while a node lists the bubble. */
  owner: string | undefined;
  /** The scene, while one is known: its manifest's name, its blobs and its entities. */
  scene: Scene | undefined;
  /** Why the scene the host named is refused, if it is. Nothing of the bubble is drawn then. */
  refused: string | undefined;
  /** The host has delivered nothing for a while, and nothing has arrived since. */
  stalled: boolean;
  /** Every blob of the scene has arrived. */
  complete: boolean;
  /** How many blobs and bytes of the scene have arrived, of how many. */
  progress: SceneProgress;
  /**
   * How many of the scene's entities have every blob of their blueprint, and how many have a box in the
   * bubble. A box counts whether it shows or has given way to the entity's mesh.
   */
  ready: number;
  drawn: number;
  /** The corner the boxes are placed from, in the world, while a node lists the bubble. */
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

export interface Contents {
  // What the network reports of a host's scene: see `NetHandlers` in ./net, whose methods these mirror.
  known(host: string, scene: Scene, ready: Uint8Array): void;
  progress(host: string, progress: SceneProgress): void;
  ready(host: string, ready: Uint8Array): void;
  complete(host: string): void;
  refused(host: string, why: string): void;
  stalled(host: string): void;
  gone(host: string): void;
  /** A node listed the bubble `host` hosts anew, or no longer lists it: its box may have moved or changed. */
  placed(host: string): void;
  /** Every visited bubble whose scene is known or refused. */
  list(): ContentInfo[];
  /**
   * The panel's text: a line for each of them, saying how much has arrived and how many entities are
   * built, or why its scene is refused.
   */
  line(): string;
}

/** What the page gives so that blueprints can be built. */
export interface ContentOptions {
  /** The bytes of a blob that has arrived whole, by its name in hex (`Net.blob` in ./net). */
  blob(hash: string): Uint8Array | undefined;
  /** Run no blueprint's code at all: every entity keeps its box. */
  safemode: boolean;
}

/**
 * How far above the ground the lowest edges of a box are drawn, in metres. A box that stands on the
 * ground would otherwise share its lower edges with it, and the two would fight over the same pixels,
 * as a bubble's floor would (see ./bubbles).
 */
const LIFT = 0.02;

/** The twelve edges of a box, as pairs of corners: bit 0 of a corner picks the high x, bit 1 the high y, bit 2 the high z. */
const EDGES = [0, 1, 2, 3, 4, 5, 6, 7, 0, 2, 1, 3, 4, 6, 5, 7, 0, 4, 1, 5, 2, 6, 3, 7];

/**
 * How bright an entity's box is drawn, as a part of its owner's colour, by how its build stands. A box
 * whose entity is drawn is not drawn at all: the mesh stands in its place. One whose build failed, or
 * whose turn never came because the bubble's budget was used up, is dimmer than one that still waits.
 */
const LIGHT: Record<Build, number> = { waiting: 0.3, building: 0.8, drawn: 0, failed: 0.12, over: 0.12 };

/**
 * What the materials read of the scene they are drawing, which every object of the scene carries as
 * its `userData`: the owner's colour for the boxes, and the bubble's size for the chunks.
 */
interface Look extends ContentLook {
  tint: THREE.Color;
}

// One material for the boxes of every scene, so that the renderer builds its shader once; it is a
// node material, which three.js turns into WGSL for WebGPU and GLSL for the WebGL 2 it falls back to.
// The lines are a pixel wide, like a bubble's edges, and fade with distance as those do.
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
  /** The bubble as it was when the content was last placed, if a node listed it. */
  bubble: BubbleInfo | undefined;
  /** All that is drawn of the scene. It stands at the bubble's corner, and is in the world while a node lists the bubble. */
  group: THREE.Group;
  /** The boxes of `scene`, cut to `bubble`. */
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

/** A scene's boxes for `World.keep` (see ./world): one line of no scene, never shown and never disposed of. */
export function spareContent(): THREE.Object3D {
  return lines([0, 0, 0, 1, 0, 0], { ...contentLook(1, 1, 1), tint: new THREE.Color() });
}

const NOTHING: SceneProgress = { blobs: 0, blobsTotal: 0, bytes: 0, bytesTotal: 0 };

/** How many bytes of how many, for the panel, both in the unit that suits the larger. */
function sizes(bytes: number, total: number): string {
  if (total < 1024) return `${bytes} of ${total} B`;
  const [unit, name] = total < 1024 * 1024 ? [1024, 'KiB'] : [1024 * 1024, 'MiB'];
  return `${(bytes / unit).toFixed(1)} of ${(total / unit).toFixed(1)} ${name}`;
}

export function createContent(world: THREE.Scene, bubbles: Bubbles, options: ContentOptions): Contents {
  const entries = new Map<string, Entry>();

  const blueprints = createBlueprints({
    blob: options.blob,
    safemode: options.safemode,
    // A host's budget and the mark of a crash are kept by the identity its bubble belongs to.
    owner: (host) => bubbles.list().find((info) => info.host === host)?.owner,
    chunk(host, index, buffer, vertices, triangles) {
      // A chunk of a bubble that was left while it was made is nobody's.
      const known = entries.get(host);
      if (!known?.scene) return;
      drop(known, index);
      if (!buffer || triangles === 0) return;
      const mesh = chunkMesh(buffer, vertices, triangles, known.look);
      mesh.name = `chunk ${index}`;
      known.chunks[index] = mesh;
      known.group.add(mesh);
    },
    states(host, states) {
      const known = entries.get(host);
      if (!known?.scene) return;
      // A report about an entity that a newer scene no longer has is about nothing.
      for (const state of states) if (known.ids.has(state.id)) known.states.set(state.id, state);
      light(known);
    },
  });

  function entry(host: string): Entry {
    let known = entries.get(host);
    if (!known) {
      known = {
        host,
        scene: undefined,
        ready: new Uint8Array(),
        refused: undefined,
        stalled: false,
        complete: false,
        progress: NOTHING,
        bubble: undefined,
        group: new THREE.Group(),
        boxes: undefined,
        starts: new Int32Array(),
        chunks: [],
        ids: new Set(),
        states: new Map(),
        look: { ...contentLook(0, 0, 0), tint: new THREE.Color() },
      };
      known.group.name = `inside ${host}`;
      entries.set(host, known);
    }
    return known;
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

  /** Takes all that is drawn of a host's content out of the world for good, and has its blueprints forgotten. */
  function leave(known: Entry): void {
    blueprints.gone(known.host);
    clear(known);
    known.chunks.forEach((_, index) => drop(known, index));
    known.chunks = [];
    known.ids.clear();
    known.states.clear();
    world.remove(known.group);
  }

  /**
   * Puts a host's content where its bubble is as the node lists it now, and builds the boxes of its scene
   * afresh, since they are cut to the bubble. The chunks only move with the group and are cut to the new
   * size as they are drawn: nothing of them is built again.
   */
  function place(known: Entry): void {
    clear(known);
    const bubble = bubbles.list().find((info) => info.host === known.host);
    known.bubble = bubble;
    const scene = known.scene;
    // No box is drawn until one is made below.
    known.starts = new Int32Array(scene?.entities.length ?? 0).fill(-1);
    // A scene whose bubble no node lists has nowhere to stand. The visit ends with the bubble, so
    // the scene is about to go too.
    if (!scene || !bubble) {
      world.remove(known.group);
      return;
    }
    known.look.tint.set(identityTint(bubble.owner));
    resize(known.look, bubble.size.x, bubble.size.y, bubble.size.z);
    known.group.position.set(bubble.min.x, 0, bubble.min.z);
    world.add(known.group);

    const top = [bubble.size.x, bubble.size.y, bubble.size.z];
    const corners: number[] = [];
    scene.entities.forEach((entity, index) => {
      // The box, cut to the bubble's own. What is left of a box that lies outside it has no size.
      const low = entity.low.map((value) => Math.max(value, 0));
      const high = entity.high.map((value, axis) => Math.min(value, top[axis]));
      if (low.some((value, axis) => value >= high[axis])) return;
      // Its lowest edges are lifted off the ground. A thing that lies flatter on the ground than that
      // is still a thing in the bubble: it is drawn as its outline alone, at that height.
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

  function info(known: Entry): ContentInfo {
    const meshes = known.chunks.filter((mesh) => mesh !== undefined);
    return {
      host: known.host,
      owner: known.bubble?.owner,
      scene: known.scene,
      refused: known.refused,
      stalled: known.stalled,
      complete: known.complete,
      progress: known.progress,
      ready: known.ready.reduce((count, ready) => count + ready, 0),
      drawn: known.starts.reduce((count, start) => count + Number(start >= 0), 0),
      corner: known.bubble && { x: known.bubble.min.x, z: known.bubble.min.z },
      states: counts(known),
      failures: [...known.states.values()].filter(({ state }) => state === 'failed'),
      chunks: meshes.length,
      vertices: meshes.reduce((count, mesh) => count + mesh.geometry.getAttribute('position').count, 0),
      triangles: meshes.reduce((count, mesh) => count + (mesh.geometry.getIndex()?.count ?? 0) / 3, 0),
    };
  }

  /**
   * The end of a host's line in the panel: how many of its entities are built, or why none is. Only
   * numbers and the page's own words: nothing a host or its code wrote.
   */
  function built(known: Entry): string {
    if (known.states.size === 0) {
      const note = blueprints.note();
      return note === undefined ? '' : `, ${note}`;
    }
    const { drawn, failed, over } = counts(known);
    if (failed === 0 && over === 0) return `, ${drawn} of ${known.scene?.entities.length ?? 0} drawn`;
    return `, ${drawn} drawn${failed ? `, ${failed} failed` : ''}${over ? `, ${over} over budget` : ''}`;
  }

  return {
    known(host, scene, ready) {
      const known = entry(host);
      Object.assign(known, { scene, ready, refused: undefined, stalled: false, complete: false, progress: NOTHING });
      // An entity that is in the scene no longer has no state. The others keep theirs, and their meshes,
      // until the blueprints report how the new scene changes them.
      known.ids = new Set(scene.entities.map((entity) => entity.id));
      for (const id of known.states.keys()) if (!known.ids.has(id)) known.states.delete(id);
      place(known);
      blueprints.scene(host, scene, ready);
    },
    progress(host, progress) {
      const known = entries.get(host);
      if (known) Object.assign(known, { progress, stalled: false });
    },
    ready(host, ready) {
      const known = entries.get(host);
      if (!known) return;
      known.ready = ready;
      light(known);
      blueprints.ready(host, ready);
    },
    complete(host) {
      const known = entries.get(host);
      if (known) known.complete = true;
    },
    refused(host, why) {
      const known = entry(host);
      leave(known);
      Object.assign(known, { scene: undefined, ready: new Uint8Array(), starts: new Int32Array(), refused: why });
      Object.assign(known, { stalled: false, complete: false, progress: NOTHING });
    },
    stalled(host) {
      // A host that has named a manifest and not delivered it is not listed, so there is nothing to mark.
      const known = entries.get(host);
      if (known) known.stalled = true;
    },
    gone(host) {
      const known = entries.get(host);
      if (!known) return;
      leave(known);
      entries.delete(host);
    },
    placed(host) {
      const known = entries.get(host);
      if (known) place(known);
    },
    list: () => [...entries.values()].map(info),
    line() {
      const parts = [...entries.values()].map((known) => {
        const whose = `${(known.bubble?.owner ?? known.host).slice(0, 8)}'s`;
        if (known.refused !== undefined) return `${whose} refused: ${known.refused}`;
        const { blobs, blobsTotal, bytes, bytesTotal } = known.progress;
        const stalled = known.stalled ? ', stalled' : '';
        return `${whose} ${blobs} of ${blobsTotal} blobs, ${sizes(bytes, bytesTotal)}${stalled}${built(known)}`;
      });
      return parts.length ? parts.join('\n') : 'none';
    },
  };
}
