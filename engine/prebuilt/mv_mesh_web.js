/* @ts-self-types="./mv_mesh_web.d.ts" */

/**
 * Every limit of `mv-mesh`, under the names it has there. Times are milliseconds, lengths bytes
 * and the slacks metres.
 */
export class Limits {
    static __wrap(ptr) {
        const obj = Object.create(Limits.prototype);
        obj.__wbg_ptr = ptr;
        LimitsFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        LimitsFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_limits_free(ptr, 0);
    }
    /**
     * `mv_mesh::HOST_BOX_SLACK_M`.
     * @returns {number}
     */
    get hostBoxSlackM() {
        const ret = wasm.__wbg_get_limits_hostBoxSlackM(this.__wbg_ptr);
        return ret;
    }
    /**
     * `mv_mesh::HOST_OUTSIDE_MS`.
     * @returns {number}
     */
    get hostOutsideMs() {
        const ret = wasm.__wbg_get_limits_hostOutsideMs(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * `mv_mesh::MAX_MESH_LEN`: the longest buffer a mesh can have.
     * @returns {number}
     */
    get maxMeshLen() {
        const ret = wasm.__wbg_get_limits_maxMeshLen(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * `mv_mesh::MAX_MESH_TRIANGLES`.
     * @returns {number}
     */
    get maxMeshTriangles() {
        const ret = wasm.__wbg_get_limits_maxMeshTriangles(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * `mv_mesh::MAX_MESH_VERTICES`.
     * @returns {number}
     */
    get maxMeshVertices() {
        const ret = wasm.__wbg_get_limits_maxMeshVertices(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * `mv_mesh::VISITOR_BOX_SLACK_M`.
     * @returns {number}
     */
    get visitorBoxSlackM() {
        const ret = wasm.__wbg_get_limits_visitorBoxSlackM(this.__wbg_ptr);
        return ret;
    }
    /**
     * `mv_mesh::VISITOR_OUTSIDE_MS`.
     * @returns {number}
     */
    get visitorOutsideMs() {
        const ret = wasm.__wbg_get_limits_visitorOutsideMs(this.__wbg_ptr);
        return ret >>> 0;
    }
}
if (Symbol.dispose) Limits.prototype[Symbol.dispose] = Limits.prototype.free;

/**
 * What the check says of one mesh (`mv_mesh::place`).
 */
export class Verdict {
    static __wrap(ptr) {
        const obj = Object.create(Verdict.prototype);
        obj.__wbg_ptr = ptr;
        VerdictFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        VerdictFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_verdict_free(ptr, 0);
    }
    /**
     * The fixed name of the rule the mesh broke (`mv_mesh::Refusal::code`): `mesh-vertices`,
     * `mesh-triangles`, `mesh-length`, `mesh-not-finite`, `mesh-kind`, `mesh-index` or
     * `mesh-outside`. Nothing if it passed.
     * @returns {string | undefined}
     */
    get code() {
        const ret = wasm.verdict_code(this.__wbg_ptr);
        let v1;
        if (ret[0] !== 0) {
            v1 = getStringFromWasm0(ret[0], ret[1]);
            wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        }
        return v1;
    }
    /**
     * One sentence that says which rule the mesh broke, at which vertex, where the program
     * drew that and by how much it is out, or nothing if it passed.
     * @returns {string | undefined}
     */
    get message() {
        const ret = wasm.verdict_message(this.__wbg_ptr);
        let v1;
        if (ret[0] !== 0) {
            v1 = getStringFromWasm0(ret[0], ret[1]);
            wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        }
        return v1;
    }
    /**
     * Whether the mesh passed.
     * @returns {boolean}
     */
    get ok() {
        const ret = wasm.verdict_ok(this.__wbg_ptr);
        return ret !== 0;
    }
    /**
     * How far the placed mesh reaches (`mv_mesh::Placed::reach`), as six numbers: the x, y and
     * z of the lowest corner of the box around its vertices and then of the highest, in metres
     * in the block's corner frame. Six zeros for a mesh of no vertices, and nothing if the mesh
     * did not pass.
     * @returns {Float32Array | undefined}
     */
    get reach() {
        const ret = wasm.verdict_reach(this.__wbg_ptr);
        let v1;
        if (ret[0] !== 0) {
            v1 = getArrayF32FromWasm0(ret[0], ret[1]).slice();
            wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
        }
        return v1;
    }
    /**
     * The placed mesh's buffer, in the block's corner frame, given away: a second call gives
     * nothing. Nothing too if the mesh did not pass. Its counts are the ones [`place`] was
     * given.
     * @returns {Uint8Array | undefined}
     */
    take() {
        const ret = wasm.verdict_take(this.__wbg_ptr);
        let v1;
        if (ret[0] !== 0) {
            v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
            wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        }
        return v1;
    }
}
if (Symbol.dispose) Verdict.prototype[Symbol.dispose] = Verdict.prototype.free;

/**
 * The limits on the mesh of a block's outside, a host's and a visitor's.
 * @returns {Limits}
 */
export function limits() {
    const ret = wasm.limits();
    return Limits.__wrap(ret);
}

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
 * @param {number} vertices
 * @param {number} triangles
 * @param {Uint8Array | number[]} bytes
 * @param {Uint16Array | number[]} size
 * @param {boolean} host
 * @returns {Verdict}
 */
export function place(vertices, triangles, bytes, size, host) {
    const val3 = +vertices;
    const val4 = +triangles;
    const val5 = +host;
    let ptr0, len0, ptr1, len1;
    try {
        ptr0 = passArray8ToWasm0(bytes, wasm.__wbindgen_malloc);
        len0 = WASM_VECTOR_LEN;
        ptr1 = passArray16ToWasm0(size, wasm.__wbindgen_malloc);
        len1 = WASM_VECTOR_LEN;
    } catch (e) {
        if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 2, 2); }
        if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 1, 1); }
        throw e;
    }
    const ret = wasm.place(val3, val4, ptr0, len0, ptr1, len1, val5);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return Verdict.__wrap(ret[0]);
}
function __wbg_get_imports() {
    const import0 = {
        __proto__: null,
        __wbg_Error_208446807d0d1e30: function(arg0, arg1) {
            const ret = Error(getStringFromWasm0(arg0, arg1));
            return ret;
        },
        __wbg___wbindgen_throw_4c88d8bf264fd984: function(arg0, arg1) {
            throw new Error(getStringFromWasm0(arg0, arg1));
        },
        __wbindgen_init_externref_table: function() {
            const table = wasm.__wbindgen_externrefs;
            table.set(0, undefined);
            table.set(1024, undefined);
            table.set(1025, null);
            table.set(1026, true);
            table.set(1027, false);
        },
    };
    return {
        __proto__: null,
        "./mv_mesh_web_bg.js": import0,
    };
}

const LimitsFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_limits_free(ptr, 1));
const VerdictFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_verdict_free(ptr, 1));

function getArrayF32FromWasm0(ptr, len) {
    ptr = ptr >>> 0;
    return getFloat32ArrayMemory0().subarray(ptr / 4, ptr / 4 + len);
}

function getArrayU8FromWasm0(ptr, len) {
    ptr = ptr >>> 0;
    return getUint8ArrayMemory0().subarray(ptr / 1, ptr / 1 + len);
}

let cachedFloat32ArrayMemory0 = null;
function getFloat32ArrayMemory0() {
    if (cachedFloat32ArrayMemory0 === null || cachedFloat32ArrayMemory0.byteLength === 0) {
        cachedFloat32ArrayMemory0 = new Float32Array(wasm.memory.buffer);
    }
    return cachedFloat32ArrayMemory0;
}

function getStringFromWasm0(ptr, len) {
    ptr = ptr >>> 0;
    return decodeText(getUint8ArrayMemory0().subarray(ptr, ptr + len));
}

let cachedUint16ArrayMemory0 = null;
function getUint16ArrayMemory0() {
    if (cachedUint16ArrayMemory0 === null || cachedUint16ArrayMemory0.byteLength === 0) {
        cachedUint16ArrayMemory0 = new Uint16Array(wasm.memory.buffer);
    }
    return cachedUint16ArrayMemory0;
}

let cachedUint8ArrayMemory0 = null;
function getUint8ArrayMemory0() {
    if (cachedUint8ArrayMemory0 === null || cachedUint8ArrayMemory0.byteLength === 0) {
        cachedUint8ArrayMemory0 = new Uint8Array(wasm.memory.buffer);
    }
    return cachedUint8ArrayMemory0;
}

function passArray16ToWasm0(arg, malloc) {
    const ptr = malloc(arg.length * 2, 2) >>> 0;
    getUint16ArrayMemory0().set(arg, ptr / 2);
    WASM_VECTOR_LEN = arg.length;
    return ptr;
}

function passArray8ToWasm0(arg, malloc) {
    const ptr = malloc(arg.length * 1, 1) >>> 0;
    getUint8ArrayMemory0().set(arg, ptr / 1);
    WASM_VECTOR_LEN = arg.length;
    return ptr;
}

function takeFromExternrefTable0(idx) {
    const value = wasm.__wbindgen_externrefs.get(idx);
    wasm.__externref_table_dealloc(idx);
    return value;
}

let cachedTextDecoder = new TextDecoder('utf-8', { ignoreBOM: true });
cachedTextDecoder.decode();
const MAX_SAFARI_DECODE_BYTES = 2146435072;
let numBytesDecoded = 0;
function decodeText(bytes) {
    numBytesDecoded += bytes.length;
    if (numBytesDecoded >= MAX_SAFARI_DECODE_BYTES) {
        cachedTextDecoder = new TextDecoder('utf-8', { ignoreBOM: true });
        cachedTextDecoder.decode();
        numBytesDecoded = bytes.length;
    }
    return cachedTextDecoder.decode(bytes);
}

let WASM_VECTOR_LEN = 0;

let wasmModule, wasmInstance, wasm;
function __wbg_finalize_init(instance, module) {
    wasmInstance = instance;
    wasm = instance.exports;
    wasmModule = module;
    cachedFloat32ArrayMemory0 = null;
    cachedUint16ArrayMemory0 = null;
    cachedUint8ArrayMemory0 = null;
    wasm.__wbindgen_start();
    return wasm;
}

async function __wbg_load(module, imports) {
    if (typeof Response === 'function' && module instanceof Response) {
        if (!module.ok) {
            throw new Error(`failed to fetch Wasm: ${module.status} ${module.statusText} fetching '${module.url}'`);
        }

        if (typeof WebAssembly.instantiateStreaming === 'function') {
            try {
                return await WebAssembly.instantiateStreaming(module, imports);
            } catch (e) {
                const validResponse = expectedResponseType(module.type);

                if (validResponse && module.headers.get('Content-Type') !== 'application/wasm') {
                    console.warn("`WebAssembly.instantiateStreaming` failed because your server does not serve Wasm with `application/wasm` MIME type. Falling back to `WebAssembly.instantiate` which is slower. Original error:\n", e);

                } else { throw e; }
            }
        }

        const bytes = await module.arrayBuffer();
        return await WebAssembly.instantiate(bytes, imports);
    } else {
        const instance = await WebAssembly.instantiate(module, imports);

        if (instance instanceof WebAssembly.Instance) {
            return { instance, module };
        } else {
            return instance;
        }
    }

    function expectedResponseType(type) {
        switch (type) {
            case 'basic': case 'cors': case 'default': return true;
        }
        return false;
    }
}

function initSync(module) {
    if (wasm !== undefined) return wasm;


    if (module !== undefined) {
        if (Object.getPrototypeOf(module) === Object.prototype) {
            ({module} = module)
        } else {
            console.warn('using deprecated parameters for `initSync()`; pass a single object instead')
        }
    }

    const imports = __wbg_get_imports();
    if (!(module instanceof WebAssembly.Module)) {
        module = new WebAssembly.Module(module);
    }
    const instance = new WebAssembly.Instance(module, imports);
    return __wbg_finalize_init(instance, module);
}

let __wbg_init_promise;
async function __wbg_init(module_or_path) {
    if (wasm !== undefined) return wasm;
    if (__wbg_init_promise === undefined) {
        __wbg_init_promise = __wbg_init_once(module_or_path);
        __wbg_init_promise.catch(() => { __wbg_init_promise = undefined; });
    }
    return __wbg_init_promise;
}

async function __wbg_init_once(module_or_path) {

    if (module_or_path !== undefined) {
        if (Object.getPrototypeOf(module_or_path) === Object.prototype) {
            ({module_or_path} = module_or_path)
        } else {
            console.warn('using deprecated parameters for the initialization function; pass a single object instead')
        }
    }

    if (module_or_path === undefined) {
        module_or_path = new URL('mv_mesh_web_bg.wasm', import.meta.url);
    }
    const imports = __wbg_get_imports();

    if (typeof module_or_path === 'string' || (typeof Request === 'function' && module_or_path instanceof Request) || (typeof URL === 'function' && module_or_path instanceof URL)) {
        module_or_path = fetch(module_or_path);
    }

    const { instance, module } = await __wbg_load(await module_or_path, imports);

    return __wbg_finalize_init(instance, module);
}

export { initSync, __wbg_init as default };
