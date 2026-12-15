// The rule a block's outside mesh is held to, as the gate has it: `mv_mesh::place`, compiled for the
// browser (../wasm/mv_mesh_web.js, from crates/mesh-web).
//
// The gate's checks (./checks.ts) import no WASM: they are handed `place` by whoever runs them, so
// that the tests and a block's host hand in their own. This file is what the page's gate (./gate.ts)
// hands in. A mesh is judged here as a visitor judges it: with a visitor's slack outside the box,
// which is wider than a host's, so that whatever a host's check passed passes here.
//
// Loading the module takes a moment, and a worker that waits for it at its top level may lose the
// messages that come meanwhile. `afterLoading` keeps them and hands them on, in the order they came,
// once the gate runs. The moment has an end (`RULE_LOAD_MS` of ./wire.ts): a gate that judges
// nothing must not stand for ever in front of sandboxes that only its clock can end.

import init, { place as judge } from '../wasm/mv_mesh_web.js';
import type { GateScope, Placing } from './checks';
import { RULE_LOAD_MS } from './wire';

/**
 * Holds one mesh to the rule: `vertices` and `triangles` as its program counted them, `bytes` its
 * buffer as it came, `size` the block's box along x, y, z, three whole numbers of metres from 1 to
 * 65,535 (the caller checks that: what goes into the module is cut to 16 bits without a word).
 * Gives the placed mesh's bytes over a buffer of their own, in the frame of the block's corner, or
 * the code of the rule the mesh broke and one sentence that says where.
 */
export function place(vertices: number, triangles: number, bytes: Uint8Array, size: [number, number, number]): Placing {
  const verdict = judge(vertices, triangles, bytes, Uint16Array.from(size), false);
  try {
    const placed = verdict.ok ? verdict.take() : undefined;
    if (placed) {
      const reach = verdict.reach;
      return { ok: true, bytes: placed, reach: reach ? Array.from(reach) : [0, 0, 0, 0, 0, 0] };
    }
    return { ok: false, code: verdict.code ?? 'mesh-length', message: verdict.message ?? 'the rule gave no mesh and no reason' };
  } finally {
    verdict.free();
  }
}

/**
 * Runs a gate in this worker's scope once the rule is loaded. Until then every message is kept, and
 * when `run` has put the gate in the scope (it sets `onmessage`) the kept ones are handed to it in
 * the order they came, before any that comes later. `load` is what loads the rule and `within` the
 * milliseconds it has; a test hands in a slower rule and a shorter time.
 *
 * The page's word of a frame is not kept: it comes sixty times a second for as long as anything
 * runs, and it means nothing to a gate that had no sandbox when it was said. The first one that
 * comes once the gate runs does what all of them would have done.
 *
 * A rule that does not load, or is not loaded within its time, leaves a gate that can judge no
 * mesh. The error is thrown where nothing catches it, so that the page hears its gate fail, ends
 * what stands behind it and answers the meshes that wait to be placed as not judged
 * (./sandboxes.ts): the gate fails shut. Whatever was kept is let go, and nothing that comes
 * afterwards is kept.
 */
export function afterLoading(scope: GateScope, run: () => void, load: () => Promise<unknown> = init, within: number = RULE_LOAD_MS): void {
  const kept: MessageEvent[] = [];
  /** True once the gate runs or has failed: the loading is over either way. */
  let over = false;
  scope.onmessage = (event) => {
    if (!over && (event.data as { t?: unknown } | null)?.t !== 'frame') kept.push(event);
  };
  const failed = (why: string): void => {
    if (over) return;
    over = true;
    clearTimeout(clock);
    kept.length = 0;
    scope.onmessage = null;
    setTimeout(() => {
      throw new Error(`the gate could not load the rule for meshes: ${why}`);
    });
  };
  const clock = setTimeout(() => failed(`it was not there after ${within} ms`), within);
  load().then(
    () => {
      if (over) return;
      over = true;
      clearTimeout(clock);
      run();
      const gate = scope.onmessage;
      for (const event of kept) gate?.(event);
      kept.length = 0;
    },
    (error: unknown) => failed(String(error)),
  );
}
