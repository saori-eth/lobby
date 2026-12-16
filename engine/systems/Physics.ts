// What is solid, and for whom: the one place that answers what is in the way. It moves nothing. Whoever
// moves asks first, the person's body (../player/PlayerBody) and the camera, and goes by the answer.
//
// What is solid is the ground and a list of boxes: the blocks nearby, and whatever was added (`add`). What a
// thing is solid as is its layer, and whoever asks names the layers that are solid to them:
//
//   environment   stops whoever runs into it: the ground, a block that is closed (`Programs.closed` decides
//                 which one is), and what was added
//   block         the box of every block, open or closed (`Interiors.box`)
//
// A body asks for the first. A camera asks for both, since the picture may not be taken from the far side
// of a wall the person is not behind. A ray meets the sides of a box also from within, so that a camera in a
// block stays in it.
//
// There is no simulation here: nothing falls, is pushed or rests on anything. The arithmetic is ../lib/boxes.

import * as THREE from 'three';
import { System } from '../core/System';
import { overlaps, ray, sweep } from '../lib/boxes';
import type { Box, Geometry, Hit } from '../lib/boxes';

export const Layers = { environment: 1, block: 2 } as const;

/** The physics as a system: it has no work in a tick and answers from what stands now. */
export class Physics extends System {
  /** The boxes that were added. */
  readonly #added = new Set<Box>();

  /** Makes a box solid to everybody, as a part of the environment, until what this returns is called. */
  add(box: Box): () => void {
    // A box of its own, so that one that is added twice is there until both are taken away.
    const added = { ...box };
    this.#added.add(added);
    return () => void this.#added.delete(added);
  }

  /**
   * The first thing in the way of something that goes from `origin` along `direction`, of length 1, within
   * `distance` metres, or undefined if it gets there. `origin` is the middle of its foot. Nothing is in the
   * way of whoever starts inside a box (see `sweep` in ../lib/boxes).
   */
  sweep(geometry: Geometry, origin: THREE.Vector3, direction: THREE.Vector3, distance: number, mask: number = Layers.environment): Hit | undefined {
    const ground = this.#ground(origin, direction, distance, mask);
    const hits = this.#solid(mask, (box) => sweep(geometry, origin, direction, distance, box));
    if (ground !== undefined) hits.push({ distance: ground, normal: new THREE.Vector3(0, 1, 0) });
    return hits.length ? hits.reduce((first, hit) => (hit.distance < first.distance ? hit : first)) : undefined;
  }

  /** How far a ray goes from `origin` along `direction`, of length 1, until it meets something, or undefined if that is not within `distance` metres. */
  raycast(origin: THREE.Vector3, direction: THREE.Vector3, distance: number, mask: number = Layers.environment | Layers.block): number | undefined {
    const ground = this.#ground(origin, direction, distance, mask);
    const hits = this.#solid(mask, (box) => ray(origin, direction, distance, box));
    if (ground !== undefined) hits.push(ground);
    return hits.length ? Math.min(...hits) : undefined;
  }

  /** Whether something that stands at `position` is in anything solid with any part of it. */
  overlap(geometry: Geometry, position: THREE.Vector3, mask: number = Layers.environment): boolean {
    const under = position.y < 0 && (mask & Layers.environment) !== 0;
    return under || this.#solid(mask, (box) => overlaps(geometry, position, box) || undefined).length > 0;
  }

  /** What `meet` finds at each box that is solid to `mask`, where it finds anything. */
  #solid<Found>(mask: number, meet: (box: Box) => Found | undefined): Found[] {
    const found: Found[] = [];
    const environment = (mask & Layers.environment) !== 0;
    if (environment) {
      for (const box of this.#added) {
        const one = meet(box);
        if (one !== undefined) found.push(one);
      }
    }
    for (const block of this.world.blocks.list()) {
      const one = meet(mask & Layers.block ? this.world.interiors.box(block) : block);
      // Whether a block is closed takes a look at all that is known of it, so it is asked of the few that are met.
      if (one !== undefined && (mask & Layers.block || this.world.programs.closed(block) !== null)) found.push(one);
    }
    return found;
  }

  /** How far it is along `direction` to the ground, which is at 0 everywhere, if it is within `distance`. Whoever is under it goes no deeper. */
  #ground(origin: THREE.Vector3, direction: THREE.Vector3, distance: number, mask: number): number | undefined {
    if (!(mask & Layers.environment) || direction.y >= 0) return undefined;
    const down = Math.max(0, origin.y) / -direction.y;
    return down < distance ? down : undefined;
  }
}

declare module '../core/World' {
  interface Systems {
    physics: Physics;
  }
}
