// The sandboxes of the blocks being visited, as the page uses them: ./sandboxes.ts (the frame, its
// policy, the port, the crash guard) with the real worker script (./inside) and the real gate
// (./gate.ts) put in. Everything is said there; this file only joins the parts, so that the tests
// can join others.

import { workerSource } from './inside/index';
import { createSandboxes } from './sandboxes';
import type { RuntimeHost } from './sandboxes';
import type { LimitName } from './wire';

export type { Batch, ProgramFiles, Run, RuntimeHost } from './sandboxes';

/** The sandboxes and their gate. `limits` are the page's for one block (wire.ts LIMITS on a desktop); `backend` is what the page draws with. */
export function createRuntimeHost(limits: Record<LimitName, number>, backend: 'webgpu' | 'webgl2'): RuntimeHost {
  return createSandboxes(limits, backend, {
    gate: () => new Worker(new URL('./gate.ts', import.meta.url), { type: 'module' }),
    workerSource,
  });
}
