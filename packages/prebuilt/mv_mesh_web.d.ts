/* tslint:disable */
/* eslint-disable */

/**
 * Maximum description costs and time budgets.
 */
export class Limits {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    /**
     * Host clock.
     */
    readonly hostOutsideMs: number;
    /**
     * Largest possible record stream.
     */
    readonly maxMeshLen: number;
    /**
     * Full-detail triangle cap.
     */
    readonly maxMeshTriangles: number;
    /**
     * Full-detail vertex cap.
     */
    readonly maxMeshVertices: number;
    /**
     * Distinct outlines of extrusions.
     */
    readonly maxProfiles: number;
    /**
     * Record count.
     */
    readonly maxShapes: number;
    /**
     * Visitor clock.
     */
    readonly visitorOutsideMs: number;
}

/**
 * Validated description and bounds, or a refusal.
 */
export class Verdict {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    /**
     * Original checked bytes in floor-centred coordinates, once.
     */
    take(): Uint8Array | undefined;
    /**
     * Stable refusal code.
     */
    readonly code: string | undefined;
    /**
     * The violated rule, with the shape that breaks it.
     */
    readonly message: string | undefined;
    /**
     * The complete description passed.
     */
    readonly ok: boolean;
    /**
     * Minimum and maximum XYZ relative to the low corner.
     */
    readonly reach: Float32Array | undefined;
}

/**
 * Check a local test fixture without declared counts.
 */
export function checkShapes(bytes: Uint8Array | number[], width: number, height: number, depth: number): number;

/**
 * Limits for the authoring tools and gates.
 */
export function limits(): Limits;

/**
 * What of a checked description moves, as numbers in metres: how many motions and groups there are, then for each motion how
 * many parts it has (below 0 if it stays in each pose until the next), how often it goes round in an hour, and its
 * poses, one more than parts; and for each group its motion, how much later it is, its first shape and how many it has, and the
 * place it turns around.
 */
export function motions(bytes: Uint8Array | number[], height: number): Float32Array;

/**
 * Identical check for the host, visitor and cache.
 */
export function place(vertices: number, triangles: number, bytes: Uint8Array | number[], size: Uint16Array | number[]): Verdict;

export type InitInput = RequestInfo | URL | Response | BufferSource | WebAssembly.Module;

export interface InitOutput {
    readonly memory: WebAssembly.Memory;
    readonly __wbg_get_limits_hostOutsideMs: (a: number) => number;
    readonly __wbg_get_limits_maxMeshLen: (a: number) => number;
    readonly __wbg_get_limits_maxMeshTriangles: (a: number) => number;
    readonly __wbg_get_limits_maxMeshVertices: (a: number) => number;
    readonly __wbg_get_limits_maxProfiles: (a: number) => number;
    readonly __wbg_get_limits_maxShapes: (a: number) => number;
    readonly __wbg_get_limits_visitorOutsideMs: (a: number) => number;
    readonly __wbg_limits_free: (a: number, b: number) => void;
    readonly __wbg_verdict_free: (a: number, b: number) => void;
    readonly checkShapes: (a: number, b: number, c: number, d: number, e: number) => [number, number, number];
    readonly limits: () => number;
    readonly motions: (a: number, b: number, c: number) => [number, number, number, number];
    readonly place: (a: number, b: number, c: number, d: number, e: number, f: number) => [number, number, number];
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
