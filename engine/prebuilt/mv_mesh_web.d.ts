/* tslint:disable */
/* eslint-disable */

/**
 * Every limit of `mv-mesh`, under the names it has there. Times are milliseconds, lengths bytes
 * and the slacks metres.
 */
export class Limits {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    /**
     * `mv_mesh::HOST_BOX_SLACK_M`.
     */
    readonly hostBoxSlackM: number;
    /**
     * `mv_mesh::HOST_OUTSIDE_MS`.
     */
    readonly hostOutsideMs: number;
    /**
     * `mv_mesh::MAX_MESH_LEN`: the longest buffer a mesh can have.
     */
    readonly maxMeshLen: number;
    /**
     * `mv_mesh::MAX_MESH_TRIANGLES`.
     */
    readonly maxMeshTriangles: number;
    /**
     * `mv_mesh::MAX_MESH_VERTICES`.
     */
    readonly maxMeshVertices: number;
    /**
     * `mv_mesh::VISITOR_BOX_SLACK_M`.
     */
    readonly visitorBoxSlackM: number;
    /**
     * `mv_mesh::VISITOR_OUTSIDE_MS`.
     */
    readonly visitorOutsideMs: number;
}

/**
 * What the check says of one mesh (`mv_mesh::place`).
 */
export class Verdict {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    /**
     * The placed mesh's buffer, in the block's corner frame, given away: a second call gives
     * nothing. Nothing too if the mesh did not pass. Its counts are the ones [`place`] was
     * given.
     */
    take(): Uint8Array | undefined;
    /**
     * The fixed name of the rule the mesh broke (`mv_mesh::Refusal::code`): `mesh-vertices`,
     * `mesh-triangles`, `mesh-length`, `mesh-not-finite`, `mesh-kind`, `mesh-index` or
     * `mesh-outside`. Nothing if it passed.
     */
    readonly code: string | undefined;
    /**
     * One sentence that says which rule the mesh broke, at which vertex, where the program
     * drew that and by how much it is out, or nothing if it passed.
     */
    readonly message: string | undefined;
    /**
     * Whether the mesh passed.
     */
    readonly ok: boolean;
    /**
     * How far the placed mesh reaches (`mv_mesh::Placed::reach`), as six numbers: the x, y and
     * z of the lowest corner of the box around its vertices and then of the highest, in metres
     * in the block's corner frame. Six zeros for a mesh of no vertices, and nothing if the mesh
     * did not pass.
     */
    readonly reach: Float32Array | undefined;
}

/**
 * The limits on the mesh of a block's outside, a host's and a visitor's.
 */
export function limits(): Limits;

/**
 * Checks the mesh a program handed over as its block's outside and moves it into the block's
 * corner frame (`mv_mesh::place`).
 *
 * `size` is the block's box as its manifest declares it, three whole numbers of metres along x,
 * y and z. `host` says whose limits the check runs with: `true` for a host's
 * (`mv_mesh::Limits::host`), which allow less slack outside the box, and `false` for a
 * visitor's (`mv_mesh::Limits::visitor`).
 *
 * A mesh that breaks a rule is no error: the [`Verdict`] says which. A `size` that is not
 * three numbers is the caller's fault and throws.
 */
export function place(vertices: number, triangles: number, bytes: Uint8Array | number[], size: Uint16Array | number[], host: boolean): Verdict;

export type InitInput = RequestInfo | URL | Response | BufferSource | WebAssembly.Module;

export interface InitOutput {
    readonly memory: WebAssembly.Memory;
    readonly __wbg_get_limits_hostBoxSlackM: (a: number) => number;
    readonly __wbg_get_limits_hostOutsideMs: (a: number) => number;
    readonly __wbg_get_limits_maxMeshLen: (a: number) => number;
    readonly __wbg_get_limits_maxMeshTriangles: (a: number) => number;
    readonly __wbg_get_limits_maxMeshVertices: (a: number) => number;
    readonly __wbg_get_limits_visitorBoxSlackM: (a: number) => number;
    readonly __wbg_get_limits_visitorOutsideMs: (a: number) => number;
    readonly __wbg_limits_free: (a: number, b: number) => void;
    readonly __wbg_verdict_free: (a: number, b: number) => void;
    readonly limits: () => number;
    readonly place: (a: number, b: number, c: number, d: number, e: number, f: number, g: number) => [number, number, number];
    readonly verdict_code: (a: number) => [number, number];
    readonly verdict_message: (a: number) => [number, number];
    readonly verdict_ok: (a: number) => number;
    readonly verdict_reach: (a: number) => [number, number];
    readonly verdict_take: (a: number) => [number, number];
    readonly __wbindgen_externrefs: WebAssembly.Table;
    readonly __wbindgen_malloc: (a: number, b: number) => number;
    readonly __wbindgen_free: (a: number, b: number, c: number) => void;
    readonly __externref_table_dealloc: (a: number) => void;
    readonly __wbindgen_start: () => void;
}

export type SyncInitInput = BufferSource | WebAssembly.Module;

/**
 * Instantiates the given `module`, which can either be bytes or
 * a precompiled `WebAssembly.Module`.
 *
 * @param {{ module: SyncInitInput }} module - Passing `SyncInitInput` directly is deprecated.
 *
 * @returns {InitOutput}
 */
export function initSync(module: { module: SyncInitInput } | SyncInitInput): InitOutput;

/**
 * If `module_or_path` is {RequestInfo} or {URL}, makes a request and
 * for everything else, calls `WebAssembly.instantiate` directly.
 *
 * @param {{ module_or_path: InitInput | Promise<InitInput> }} module_or_path - Passing `InitInput` directly is deprecated.
 *
 * @returns {Promise<InitOutput>}
 */
export default function __wbg_init (module_or_path?: { module_or_path: InitInput | Promise<InitInput> } | InitInput | Promise<InitInput>): Promise<InitOutput>;
