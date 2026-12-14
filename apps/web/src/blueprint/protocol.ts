// The messages between the page and its own build worker (./worker.ts), and what a build in a
// host's sandbox (./sandbox.ts) is asked and answers.
//
// The worker is ours, so the page believes the shape of its messages. What comes out of a sandbox
// is a stranger's: ./sandbox.ts checks its shape and its length, and the worker hands its bytes
// to the check (mv_mesh::place), which alone says whether they are a mesh.

/** The limits the page itself keeps, in the units mv-mesh names them in. The worker reads them from mv-mesh and sends them first. */
export interface PageLimits {
  /** The longest buffer a build may post, in bytes. */
  maxMeshLen: number;
  /** The longest source of a module, in bytes. */
  maxModuleSourceLen: number;
  /** The most bytes the assets of one blueprint have together. */
  maxBlueprintAssetsLen: number;
  /** How long one build may take, in milliseconds. */
  buildMs: number;
  /** How long a pass over one host's bubble may take, in milliseconds. */
  passMs: number;
  /** How much sandbox time a host may use within `hostWindowMs`, in milliseconds. */
  hostBudgetMs: number;
  hostWindowMs: number;
  /** How long none of a host's code runs after the page found the mark of a crash, in milliseconds. */
  crashSkipMs: number;
}

/** One entity as the worker needs it: what the manifest says of it, with its blobs by hash, since places in a manifest's lists shift between reloads. */
export interface WorkerEntity {
  id: number;
  /** The hash of the blob that holds its module's source. */
  module: string;
  /** The hashes of its blueprint's other blobs, in the manifest's order. */
  assets: string[];
  params: Uint8Array;
  /** `position` (3), `rotation` (4), `scale` (1), `size` (3): an entity as mv-mesh-web takes it. */
  floats: Float32Array;
}

/**
 * What a build is asked. `module` and `assets` name blobs by their hashes, and the page adds the
 * bytes of those the host's sandbox was not sent yet.
 */
export interface Job {
  module: string;
  assets: string[];
  params: Uint8Array;
  /** The entity's size divided by its scale. */
  size: [number, number, number];
  /** The 32 bytes of the build key. */
  seed: Uint8Array;
}

/**
 * What a build answers. A failure's `kind` is one of the prelude's (crates/blueprint/js/prelude.js)
 * or one of the page's own:
 *
 * - `load`: the module did not load;
 * - `mesh-length`: what the build handed over is longer than a mesh at its caps, or is in a buffer that can grow;
 * - `module-too-long`, `assets-too-long`, `blob-missing`: the page did not hand the job over;
 * - `clock`: the build, the pass or the host ran over its time;
 * - `protocol`: the sandbox posted something nobody asked for, or something of the wrong shape;
 * - `skipped`: the page found the mark of a crash and runs none of this host's code for now;
 * - `ended`: the sandbox was ended before this job's turn.
 *
 * `ended` says that the host's sandbox is gone, so nothing more is built in this pass. `retry`
 * says that the build itself was not found at fault, so its key may be built again when the host
 * names its next manifest.
 */
export type Built =
  | { ok: true; vertices: number; triangles: number; buffer: ArrayBuffer }
  | { ok: false; kind: string; message: string; line?: number; column?: number; ended: boolean; retry: boolean };

/** Where an entity stands. `code` and the fields after it say why it is `failed` or `over`. */
export interface EntityState {
  id: number;
  state: 'waiting' | 'building' | 'drawn' | 'failed' | 'over';
  code?: string;
  message?: string;
  line?: number;
  column?: number;
}

/**
 * Page to worker. `visit` counts a host's visits: it goes up when a host is gone, and both sides
 * drop a message that carries another number than the host's current one.
 */
export type ToWorker =
  | { t: 'scene'; host: string; visit: number; entities: WorkerEntity[]; ready: Uint8Array }
  | { t: 'ready'; host: string; visit: number; ready: Uint8Array }
  | { t: 'gone'; host: string }
  | { t: 'built'; job: number; built: Built };

/** Worker to page. A `chunk`'s buffer and a `built`'s buffer are moved, not copied. */
export type FromWorker =
  | { t: 'limits'; limits: PageLimits }
  | { t: 'job'; host: string; visit: number; job: number; ask: Job }
  /** The pass over this host's bubble is over: its sandbox is ended. */
  | { t: 'done'; host: string; visit: number }
  | { t: 'chunk'; host: string; visit: number; index: number; buffer: ArrayBuffer | null; vertices: number; triangles: number }
  | { t: 'states'; host: string; visit: number; states: EntityState[] };
