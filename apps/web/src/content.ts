// What is inside the bubbles this client visits: for now, the room each thing in them claims.
//
// A bubble's host declares its content in a manifest (see `Manifest` and `Entity` in crates/proto),
// which the state machine fetches while this client is a visitor and reports as a scene (see
// *Content* in crates/client-web). Every entity of a scene declares the box it is drawn in. Running
// the code that draws an entity is the step after this one, so what is drawn here is that box alone,
// as a placeholder: thin lines in the colour of the bubble's owner, a little brighter once every
// blob of the entity's blueprint has arrived. A visitor has the boxes before any of the bulk, and is
// never kept waiting for it.
//
// A box is given in the bubble's own frame, whose origin is the corner of the bubble's box with the
// lowest x and z, on the ground. So the boxes of a scene are one object that stands at that corner,
// and a bubble that moves takes them along. Nothing of a scene is drawn outside its bubble's box as
// the node describes it: a manifest is only checked against the largest box a bubble can have, so an
// entity's box that reaches out of a smaller bubble is cut off at the bubble's sides here.

import { Fn, attribute, cameraPosition, mix, positionWorld, smoothstep, userData, vec3, vec4 } from 'three/tsl';
import * as THREE from 'three/webgpu';
import type { BubbleInfo, Bubbles } from './bubbles';
import type { Scene, SceneProgress } from './net';
import { identityTint } from './tint';
import { display } from './world';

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
  /** How many of the scene's entities have every blob of their blueprint, and how many have a box drawn. */
  ready: number;
  drawn: number;
  /** The corner the boxes are placed from, in the world, while a node lists the bubble. */
  corner: { x: number; z: number } | undefined;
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
  /** The panel's text: a line for each of them, saying how much has arrived, or why its scene is refused. */
  line(): string;
}

/**
 * How far above the ground the lowest edges of a box are drawn, in metres. A box that stands on the
 * ground would otherwise share its lower edges with it, and the two would fight over the same pixels,
 * as a bubble's floor would (see ./bubbles).
 */
const LIFT = 0.02;

/** The twelve edges of a box, as pairs of corners: bit 0 of a corner picks the high x, bit 1 the high y, bit 2 the high z. */
const EDGES = [0, 1, 2, 3, 4, 5, 6, 7, 0, 2, 1, 3, 4, 6, 5, 7, 0, 4, 1, 5, 2, 6, 3, 7];

/** What the material reads of the scene it is drawing, which the scene's object carries as its `userData`. */
interface Look {
  /** The owner's colour. */
  tint: THREE.Color;
}

// One material for the boxes of every scene, so that the renderer builds its shader once; it is a
// node material, which three.js turns into WGSL for WebGPU and GLSL for the WebGL 2 it falls back to.
// The lines are a pixel wide, like a bubble's edges, and fade with distance as those do.
const MATERIAL = new THREE.NodeMaterial();
MATERIAL.fog = false;
MATERIAL.fragmentNode = Fn(() => {
  const tint = userData('tint', 'color') as unknown as THREE.Node<'color'>;
  // 1 at the corners of an entity whose blobs have all arrived, 0 at the others.
  const ready = attribute('ready', 'float');
  const fog = smoothstep(60, 420, positionWorld.sub(cameraPosition).length());
  const color = mix(tint.mul(0.3), tint.mul(0.8), ready);
  return vec4(display(mix(color, vec3(0, 0.0006, 0.0015), fog)), 1);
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
  /** The bubble as it was when the boxes were last built, if a node listed it. */
  bubble: BubbleInfo | undefined;
  /** The boxes of `scene`, cut to `bubble`. */
  object: THREE.LineSegments | undefined;
  /** For each entity, where its 24 corners begin in the object's attributes, or -1 if no box is drawn for it. */
  starts: Int32Array;
  look: Look;
}

/** The object that draws boxes: a line between each two of these corners, three numbers to a corner, none of them ready yet. */
function lines(corners: number[], look: Look): THREE.LineSegments {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(corners, 3));
  geometry.setAttribute('ready', new THREE.Float32BufferAttribute(new Float32Array(corners.length / 3), 1));
  const object = new THREE.LineSegments(geometry, MATERIAL);
  object.userData = look;
  return object;
}

/** A scene's boxes for `World.keep` (see ./world): one line of no scene, never shown and never disposed of. */
export function spareContent(): THREE.Object3D {
  return lines([0, 0, 0, 1, 0, 0], { tint: new THREE.Color() });
}

const NOTHING: SceneProgress = { blobs: 0, blobsTotal: 0, bytes: 0, bytesTotal: 0 };

/** How many bytes of how many, for the panel, both in the unit that suits the larger. */
function sizes(bytes: number, total: number): string {
  if (total < 1024) return `${bytes} of ${total} B`;
  const [unit, name] = total < 1024 * 1024 ? [1024, 'KiB'] : [1024 * 1024, 'MiB'];
  return `${(bytes / unit).toFixed(1)} of ${(total / unit).toFixed(1)} ${name}`;
}

export function createContent(world: THREE.Scene, bubbles: Bubbles): Contents {
  const entries = new Map<string, Entry>();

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
        object: undefined,
        starts: new Int32Array(),
        look: { tint: new THREE.Color() },
      };
      entries.set(host, known);
    }
    return known;
  }

  /** Takes the boxes of a host's scene out of the world, and gives up what the renderer made for them. */
  function clear(known: Entry): void {
    if (!known.object) return;
    world.remove(known.object);
    known.object.geometry.dispose();
    known.object.dispose();
    known.object = undefined;
  }

  /** Builds the boxes of a host's scene afresh, for the bubble as the node lists it now. */
  function build(known: Entry): void {
    clear(known);
    const bubble = bubbles.list().find((info) => info.host === known.host);
    known.bubble = bubble;
    const scene = known.scene;
    // No box is drawn until one is made below.
    known.starts = new Int32Array(scene?.entities.length ?? 0).fill(-1);
    // A scene whose bubble no node lists has nowhere to stand. The visit ends with the bubble, so
    // the scene is about to go too.
    if (!scene || !bubble) return;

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

    const object = lines(corners, known.look);
    object.name = `content ${known.host}`;
    known.look.tint.set(identityTint(bubble.owner));
    object.position.set(bubble.min.x, 0, bubble.min.z);
    known.object = object;
    light(known);
    world.add(object);
  }

  /** Writes which entities are ready into the corners of their boxes. */
  function light(known: Entry): void {
    const attribute = known.object?.geometry.getAttribute('ready');
    if (!attribute) return;
    known.starts.forEach((start, index) => {
      if (start >= 0) (attribute.array as Float32Array).fill(known.ready[index] ?? 0, start, start + EDGES.length);
    });
    attribute.needsUpdate = true;
  }

  function info(known: Entry): ContentInfo {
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
    };
  }

  return {
    known(host, scene, ready) {
      const known = entry(host);
      Object.assign(known, { scene, ready, refused: undefined, stalled: false, complete: false, progress: NOTHING });
      build(known);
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
    },
    complete(host) {
      const known = entries.get(host);
      if (known) known.complete = true;
    },
    refused(host, why) {
      const known = entry(host);
      clear(known);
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
      clear(known);
      entries.delete(host);
    },
    placed(host) {
      const known = entries.get(host);
      if (known) build(known);
    },
    list: () => [...entries.values()].map(info),
    line() {
      const parts = [...entries.values()].map((known) => {
        const whose = `${(known.bubble?.owner ?? known.host).slice(0, 8)}'s`;
        if (known.refused !== undefined) return `${whose} refused: ${known.refused}`;
        const { blobs, blobsTotal, bytes, bytesTotal } = known.progress;
        const stalled = known.stalled ? ', stalled' : '';
        return `${whose} ${blobs} of ${blobsTotal} blobs, ${sizes(bytes, bytesTotal)}${stalled}`;
      });
      return parts.length ? parts.join('\n') : 'none';
    },
  };
}
