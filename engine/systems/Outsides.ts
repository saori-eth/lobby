// What the blocks look like from the street: for each block that has one, the one mesh its program
// drew as its outside.
//
// A block's program draws its outside behind the wall, and the rule of outsides places the mesh
// (see ./Programs for when, and `PlacedMesh` in ../sandbox/wire for what comes of it). This system
// is handed the placed mesh and draws it, and nothing else: it runs no code, judges no mesh and
// keeps none for another visit.
//
// A placed mesh is in the block's own frame, whose origin is the corner of the block's box with the
// lowest x and z, on the ground. So it hangs in a group that stands at that corner, and a block that
// moves takes it along. It is drawn with the world's one material for outsides (../outside/material),
// which draws nothing outside the block's box as the node describes it now.
//
// A block that has no mesh here is the plain box in its owner's colour that ./Blocks draws for every
// block: before its program is whole, while its outside is being made, when the program draws none,
// and when the outside failed or was refused.

import * as THREE from 'three/webgpu';
import { System } from '../core/System';
import { disposeOutside, outsideLook, outsideMesh, resize, spareOutside, type OutsideLook } from '../outside/material';
import type { PlacedMesh } from '../sandbox/wire';

/** What a check from outside reads of one block's outside. */
export interface OutsideInfo {
  /** The peer that hosts the block, in hex. */
  host: string;
  /** How many vertices and triangles the mesh that is drawn has. */
  vertices: number;
  triangles: number;
  /** The corner the mesh is placed from, in the world, while a node lists the block: without one it is in no scene. */
  corner: { x: number; z: number } | undefined;
}

/** The outside of one host's block. */
interface Drawn {
  host: string;
  /** What the mesh hangs in. It stands at the block's corner, and is in the world while a node lists the block. */
  group: THREE.Group;
  /** The mesh, unless the placed mesh has no triangle. */
  mesh: THREE.Mesh | undefined;
  vertices: number;
  triangles: number;
  /** Where the block's corner was when the group was last placed, if a node listed the block. */
  corner: { x: number; z: number } | undefined;
  look: OutsideLook;
}

/**
 * The outsides of the blocks, as a system. `set` and `gone` are called by whoever has a block's
 * outside made (./Programs). It hears from the blocks when a box may have moved or changed, and has
 * no work in a tick.
 */
export class Outsides extends System {
  /** The outside of every block that has one drawn, by the block's host. */
  readonly #drawn = new Map<string, Drawn>();

  /** Hands the renderer a spare mesh, so that no outside's arrival costs a long frame (see `Graphics.keep`). */
  init(): void {
    this.world.graphics.keep(spareOutside());
  }

  /** Begins to listen to the blocks: an outside stands in its block's box, so it is placed again whenever the box may have changed. */
  start(): void {
    this.world.blocks.on('placed', (host) => this.placed(host));
  }

  /**
   * The outside of the block `host` hosts is this mesh from now on, in place of the one before; or,
   * with null, the block has none: the mesh before goes and the block is its plain box. The mesh has
   * passed the rule of outsides. Its buffer is kept and drawn from as it is, so the caller hands it
   * over for good. It hangs in a group named `outside <host>`, as a mesh named `mesh`.
   */
  set(host: string, placed: PlacedMesh | null): void {
    if (!placed) return this.gone(host);
    let drawn = this.#drawn.get(host);
    if (!drawn) {
      drawn = { host, group: new THREE.Group(), mesh: undefined, vertices: 0, triangles: 0, corner: undefined, look: outsideLook(0, 0, 0) };
      drawn.group.name = `outside ${host}`;
      this.#drawn.set(host, drawn);
    }
    this.#clear(drawn);
    drawn.vertices = placed.vertices;
    drawn.triangles = placed.triangles;
    // A mesh without a triangle is a block's outside all the same, of which nothing is seen.
    if (placed.triangles > 0) {
      drawn.mesh = outsideMesh(placed.buffer, placed.vertices, placed.triangles, drawn.look);
      drawn.mesh.name = 'mesh';
      drawn.group.add(drawn.mesh);
    }
    this.#place(drawn);
  }

  /** The block `host` hosts has no outside any more: its mesh is taken out of the world for good. */
  gone(host: string): void {
    const drawn = this.#drawn.get(host);
    if (!drawn) return;
    this.#clear(drawn);
    this.world.graphics.scene.remove(drawn.group);
    this.#drawn.delete(host);
  }

  /** A node listed the block `host` hosts anew, or no longer lists it: its box may have moved or changed. */
  placed(host: string): void {
    const drawn = this.#drawn.get(host);
    if (drawn) this.#place(drawn);
  }

  /** The outside of the block `host` hosts, if one is drawn. */
  of(host: string): OutsideInfo | undefined {
    const drawn = this.#drawn.get(host);
    return drawn && { host, vertices: drawn.vertices, triangles: drawn.triangles, corner: drawn.corner };
  }

  /** Every outside that is drawn. */
  list(): OutsideInfo[] {
    return [...this.#drawn.keys()].map((host) => this.of(host)!);
  }

  /** Takes a block's mesh out of its group, and gives up what the renderer made for it and its buffers. */
  #clear(drawn: Drawn): void {
    if (!drawn.mesh) return;
    drawn.group.remove(drawn.mesh);
    disposeOutside(drawn.mesh);
    drawn.mesh = undefined;
  }

  /**
   * Puts a block's outside where the block is as the node lists it now, and has it cut to the block's
   * box as it is now. The mesh only moves with the group: nothing of it is made again.
   */
  #place(drawn: Drawn): void {
    const { graphics, blocks } = this.world;
    const block = blocks.list().find((info) => info.host === drawn.host);
    drawn.corner = block && { x: block.min.x, z: block.min.z };
    // An outside whose block no node lists has nowhere to stand. The visit ends with the block, so
    // whoever set it is about to take it away.
    if (!block) {
      graphics.scene.remove(drawn.group);
      return;
    }
    resize(drawn.look, block.size.x, block.size.y, block.size.z);
    drawn.group.position.set(block.min.x, 0, block.min.z);
    graphics.scene.add(drawn.group);
  }
}

declare module '../core/World' {
  interface Systems {
    outsides: Outsides;
  }
}
