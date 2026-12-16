/* @ts-self-types="./mv_client_web.d.ts" */

/**
 * What a [`WebClient`] is made with, where a tab and a block's host differ:
 * [`ClientOptions::new`] gives a tab's values and [`ClientOptions::host`] a host's, and the
 * setters change one value at a time. [`WebClient::with_options`] reads the options once, when
 * the client is made: a change made to them afterwards changes nothing in that client.
 *
 * A number given to a setter that counts bytes or milliseconds is taken as a whole count: its
 * fraction is dropped, one that is negative or not a number counts as 0, and one that is too
 * large as the largest there is.
 */
export class ClientOptions {
    static __wrap(ptr) {
        const obj = Object.create(ClientOptions.prototype);
        obj.__wbg_ptr = ptr;
        ClientOptionsFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        ClientOptionsFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_clientoptions_free(ptr, 0);
    }
    /**
     * The values of a block's host (see *Hosting* in the crate docs). It visits no block, so it
     * asks no node for a visit and fetches nothing. It holds what `mv-content` holds by itself
     * (`ContentConfig::default`), which is more than a tab does: a host is not in a tab, and
     * the scene it serves is held whatever the budgets are. It sends what it serves at the rate
     * `mv-content` sets by itself, and its certificate lasts [`HOST_CERT_LIFETIME_MS`].
     * @returns {ClientOptions}
     */
    static host() {
        const ret = wasm.clientoptions_host();
        return ClientOptions.__wrap(ret);
    }
    /**
     * The values of a tab, which are those [`WebClient::new`] uses: it visits the four blocks
     * nearest its avatar, holds [`SCENE_BUDGET_BYTES`] for one block and
     * [`CACHE_BUDGET_BYTES`] beyond the blocks it visits, sends what it serves at the rate
     * `mv-content` sets by itself, and has a certificate for one day.
     */
    constructor() {
        const ret = wasm.clientoptions_new();
        this.__wbg_ptr = ret;
        ClientOptionsFinalization.register(this, this.__wbg_ptr, this);
        return this;
    }
    /**
     * How many bytes of blobs the client keeps beyond the scenes in force: its own, and those
     * of the blocks it visits (`ContentConfig::cache_budget_bytes`).
     * @param {number} bytes
     */
    set cache_budget_bytes(bytes) {
        wasm.clientoptions_set_cache_budget_bytes(this.__wbg_ptr, bytes);
    }
    /**
     * How long the device certificate is valid, in milliseconds counted from the time the
     * client is made at. Nodes and peers refuse the client once it has run out.
     * @param {number} lifetime_ms
     */
    set cert_lifetime_ms(lifetime_ms) {
        wasm.clientoptions_set_cert_lifetime_ms(this.__wbg_ptr, lifetime_ms);
    }
    /**
     * The most blocks the client visits at once, the nearest ones
     * (`ClientConfig::max_visits`). With 0 it visits none, and with more than
     * `mv_proto::MAX_VISITS` it visits that many.
     * @param {number} max_visits
     */
    set max_visits(max_visits) {
        wasm.clientoptions_set_max_visits(this.__wbg_ptr, max_visits);
    }
    /**
     * Says that the page keeps blobs for longer than it lives, and how long it may take to say
     * what it keeps before the client asks the host (`ContentConfig::recall_wait_ms`). 0, which is
     * what a tab and a host begin with, says that it keeps none: it is never asked.
     * @param {number} wait_ms
     */
    set recall_wait_ms(wait_ms) {
        wasm.clientoptions_set_recall_wait_ms(this.__wbg_ptr, wait_ms);
    }
    /**
     * The most bytes of blobs the client holds for one block it visits
     * (`ContentConfig::scene_budget_bytes`): a scene whose blobs add up to more is refused.
     * @param {number} bytes
     */
    set scene_budget_bytes(bytes) {
        wasm.clientoptions_set_scene_budget_bytes(this.__wbg_ptr, bytes);
    }
    /**
     * How many bytes of blobs the client sends in a second to all the visitors of its block
     * together (`ContentConfig::upload_bytes_per_s`). A host sets it below what its upload
     * carries, so that poses keep their share. 0 counts as 1.
     * @param {number} bytes
     */
    set upload_bytes_per_s(bytes) {
        wasm.clientoptions_set_upload_bytes_per_s(this.__wbg_ptr, bytes);
    }
}
if (Symbol.dispose) ClientOptions.prototype[Symbol.dispose] = ClientOptions.prototype.free;

/**
 * One thing the page must do or may want to know. `kind` says which; the other fields are set
 * only where that kind uses them.
 *
 * | `kind` | Fields | The page should |
 * |---|---|---|
 * | `send-node` | `node`, `bytes` | send the bytes as one binary frame to that node |
 * | `disconnect-node` | `node` | close the WebSocket to that node |
 * | `open-link` | `peer`, `initiator` | start a WebRTC connection; the initiator makes the offer |
 * | `close-link` | `peer` | close that connection, even if it is still opening |
 * | `signal` | `peer`, `bytes` | give the bytes (a signalling payload) to that connection |
 * | `send-reliable` | `peer`, `bytes` | send the bytes on the `ctl` channel |
 * | `send-datagram` | `peer`, `bytes` | send the bytes on the `pose` channel |
 * | `send-blob` | `peer`, `bytes` | send the bytes on the `blob` channel, and report the channel's queue afterwards (see *Content* in the crate docs) |
 * | `node-ready` | `node` | know it is signed in |
 * | `node-lost` | `node`, `text` | know that node connection ended, and why |
 * | `peer-joined` | `peer`, `text` | show the peer; `text` is its identity in hex |
 * | `peer-pose` | `peer`, `pose`, `time`, `interval` | move the peer |
 * | `peer-left` | `peer` | remove the peer |
 * | `block-seen` | `peer`, `text`, `bounds` | show the block `peer` hosts, new or changed; `text` is its owner's identity in hex |
 * | `block-gone` | `peer` | remove the block `peer` hosted |
 * | `visit-started` | `peer` | know it is a visitor of the block `peer` hosts |
 * | `visit-refused` | `peer`, `text` | know the block `peer` hosts did not admit it; `text` is why: `full`, `too-many` or `no-block` |
 * | `visit-over` | `peer` | know it is no longer a visitor of the block `peer` hosts, or has given up a visit that was refused |
 * | `block-live` | `bounds` | know the block it claimed is its own: the node granted the claim with this box and this cap of visitors, also when it is won back after `block-suspended` |
 * | `block-refused` | `bounds`, `text` | know the claim of this box with this cap does not stand and the client has stopped asking; `text` is why: `out-of-bounds`, `not-owner`, `identity-hosting` or `taken` |
 * | `block-suspended` | none | know its block is lost with the connection to the node that held it; the client claims again by itself when it is signed in to that node again |
 * | `visitor-joined` | `peer` | know `peer` is a visitor of its block |
 * | `visitor-left` | `peer` | know `peer` is a visitor of its block no longer |
 * | `peer-program` | `peer`, `bytes` | hand the bytes to the program of the block it shares with `peer`: they are a payload the other end gave [`WebClient::send_program`] |
 * | `scene-known` | `peer`, `text` | show what is in the block `peer` hosts, in place of what was shown: [`WebClient::scene`] gives it; `text` is the manifest's name in hex |
 * | `scene-progress` | `peer`, `progress` | know how much of that scene has arrived |
 * | `blob-ready` | `peer`, `text` | know a blob of that scene is whole and checked: [`WebClient::blob`] gives its bytes; `text` is the blob's name in hex |
 * | `scene-complete` | `peer` | know every blob of that scene has arrived, so every file of its program is held |
 * | `scene-refused` | `peer`, `text` | show nothing of the block `peer` hosts, also not what was shown; `text` says why in a sentence |
 * | `scene-stalled` | `peer` | know the host has delivered nothing for a while; what is shown stands and the client goes on by itself |
 * | `scene-gone` | `peer` | remove what was shown of the block `peer` hosts: the visit is over, the link closed, or the host says the block is empty |
 * | `recall-blobs` | `peer`, `text`, `blobs` | say for each of these blobs what it keeps of it for the owner `text`: [`WebClient::recalled`], with `peer` |
 * | `keep-blob` | `peer`, `text`, `blobs` | keep this one blob, which the owner `text`'s host has sent: [`WebClient::blob`] gives its bytes |
 * | `used-blob` | `peer`, `text`, `blobs` | note that this one blob was used if it is kept for the owner `text`, and not keep it if it is not |
 * | `drop-blob` | `peer`, `text`, `blobs` | drop what it keeps under this one name for the owner `text`: it was not the blob |
 *
 * The `scene-` kinds and `blob-ready` are the events of `mv-content`, in its order: see
 * `ContentEvent` there for what follows what. They come only for a block this client is a
 * visitor of. `scene-stalled` can come before any `scene-known`, when the manifest itself does
 * not arrive; `scene-gone` comes only after a `scene-known` or a `scene-refused`.
 *
 * `recall-blobs`, `keep-blob`, `used-blob` and `drop-blob` come only to a page that keeps blobs (see
 * *Content* in the crate docs). Their `text` is the identity in hex the block of `peer` belongs to.
 *
 * `peer-program` comes only from a peer that is joined and the other end of a visit at that
 * moment: after its `peer-joined` and before its `peer-left`, and after a `visitor-joined` for
 * it with no `visitor-left` since, or a `visit-started` for it with no `visit-over` since. What
 * a peer sends at any other time is dropped here and not reported. The payloads of one peer
 * come in the order that peer handed them over, and the bytes may be none (see *Programs* in
 * the crate docs).
 *
 * The client asks to visit the blocks its avatar is near by itself (see *Visiting* in the
 * `mv-client-core` docs), so the page is only told how each visit goes. `visit-refused` is
 * repeated only when the reason changes or a `visit-over` came in between, and `visit-over` comes
 * only after a `visit-started` or a `visit-refused` for the same block. After `visit-over` the
 * client may ask again by itself while the avatar stays near. These three say what changed;
 * [`WebClient::visits`] says where every visit stands, also one that is asked for or waits to be,
 * which no output tells of.
 *
 * A relay attempt reports `relay-open` or `relay-closed` with its peer.
 * Decrypted packets use `relay-control`, `relay-blob` and `relay-pose` with
 * the peer and bytes. The transport chooses when to open the logical
 * link and delivers the data through the same calls as direct channels.
 *
 * The `block-` kinds other than `block-seen` and `block-gone`, and the two `visitor-` kinds,
 * come only to a client that claims a block with [`WebClient::claim`] (see *Hosting* in the
 * crate docs). They are the events of `mv-client-core` about a block of the client's own:
 *
 * * `block-live` answers the newest claim, so it comes once for each [`WebClient::claim`] that
 *   is granted and is not replaced or released before its answer, and once more each time the
 *   claim returns after `block-suspended`.
 * * `block-refused` says why: `out-of-bounds` for a box that breaks the rules of
 *   `mv_proto::BlockBounds`, `not-owner` when no node arbitrates the cell of the box (the
 *   world's list of nodes is not set) or the node asked does not, `identity-hosting` when
 *   another device of the same identity holds a block at that node, and `taken` when the box
 *   overlaps a block of another peer or comes too near one. The first two can come from the
 *   client itself, at once and without a node being asked. After it the client hosts what the
 *   node still holds for it, the block as it was before a change that failed, or nothing:
 *   [`WebClient::hosting`] says which.
 * * `block-suspended` comes when the connection to the node that held the claim ends. The
 *   visitors are reported as having left before it, each with a `visitor-left`.
 * * `visitor-left` comes only after a `visitor-joined` for the same peer: when the peer leaves,
 *   and for every visitor when the claim is released or lost. A visitor is a peer like any
 *   other besides: its link is told of by `open-link`, `peer-joined` and `peer-left` as every
 *   link is, before or after the node says it is a visitor.
 */
export class Output {
    static __wrap(ptr) {
        const obj = Object.create(Output.prototype);
        obj.__wbg_ptr = ptr;
        OutputFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        OutputFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_output_free(ptr, 0);
    }
    /**
     * The names in hex of the blobs, for `recall-blobs`, `keep-blob`, `used-blob` and `drop-blob`. All
     * but the first have one.
     * @returns {string[]}
     */
    get blobs() {
        const ret = wasm.output_blobs(this.__wbg_ptr);
        var v1 = getArrayJsValueFromWasm0(ret[0], ret[1]);
        wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
        return v1;
    }
    /**
     * The block's box and visitor cap, for `block-seen`, `block-live` and `block-refused`, as
     * six whole numbers: the lowest corner's x and z, the size along x and along z, the height,
     * and the most visitors. All but the last are metres. See `mv_proto::BlockBounds`.
     *
     * For `block-seen` they describe the block a peer hosts. For `block-live` and
     * `block-refused` they are what this client claimed: the box and the cap that
     * [`WebClient::claim`] was given.
     * @returns {Int32Array | undefined}
     */
    get bounds() {
        const ret = wasm.output_bounds(this.__wbg_ptr);
        return ret;
    }
    /**
     * The bytes to send or hand over. For `peer-program` they are the payload alone, with
     * nothing of the message that carried it.
     * @returns {Uint8Array}
     */
    get bytes() {
        const ret = wasm.output_bytes(this.__wbg_ptr);
        return ret;
    }
    /**
     * Whether this side makes the offer, for `open-link`.
     * @returns {boolean}
     */
    get initiator() {
        const ret = wasm.output_initiator(this.__wbg_ptr);
        return ret !== 0;
    }
    /**
     * The interval at which the peer sends its poses while it moves, in milliseconds, for `peer-pose`.
     * @returns {number}
     */
    get interval() {
        const ret = wasm.output_interval(this.__wbg_ptr);
        return ret;
    }
    /**
     * Which output this is. See the table on [`Output`].
     * @returns {string}
     */
    get kind() {
        let deferred1_0;
        let deferred1_1;
        try {
            const ret = wasm.output_kind(this.__wbg_ptr);
            deferred1_0 = ret[0];
            deferred1_1 = ret[1];
            return getStringFromWasm0(ret[0], ret[1]);
        } finally {
            wasm.__wbindgen_free(deferred1_0, deferred1_1, 1);
        }
    }
    /**
     * Which node connection, for the kinds about a node.
     * @returns {number}
     */
    get node() {
        const ret = wasm.output_node(this.__wbg_ptr);
        return ret;
    }
    /**
     * The peer's key in hex, for the kinds about a peer.
     * @returns {string}
     */
    get peer() {
        let deferred1_0;
        let deferred1_1;
        try {
            const ret = wasm.output_peer(this.__wbg_ptr);
            deferred1_0 = ret[0];
            deferred1_1 = ret[1];
            return getStringFromWasm0(ret[0], ret[1]);
        } finally {
            wasm.__wbindgen_free(deferred1_0, deferred1_1, 1);
        }
    }
    /**
     * The pose as [`POSE_FLOATS`] numbers, for `peer-pose`.
     * @returns {Float32Array | undefined}
     */
    get pose() {
        const ret = wasm.output_pose(this.__wbg_ptr);
        return ret;
    }
    /**
     * How much of the scene has arrived, for `scene-progress`, as four numbers: how many of its
     * blobs are whole, how many it lists, how many of their bytes are held and checked (counting
     * the chunks of blobs that are not whole yet), and how many bytes they have together. See
     * `mv_content::Progress`.
     * @returns {Float64Array | undefined}
     */
    get progress() {
        const ret = wasm.output_progress(this.__wbg_ptr);
        let v1;
        if (ret[0] !== 0) {
            v1 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
            wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
        }
        return v1;
    }
    /**
     * The reason or identity, for the kinds that carry one. See the table on [`Output`].
     * @returns {string}
     */
    get text() {
        let deferred1_0;
        let deferred1_1;
        try {
            const ret = wasm.output_text(this.__wbg_ptr);
            deferred1_0 = ret[0];
            deferred1_1 = ret[1];
            return getStringFromWasm0(ret[0], ret[1]);
        } finally {
            wasm.__wbindgen_free(deferred1_0, deferred1_1, 1);
        }
    }
    /**
     * The peer's clock when it was in that pose, in milliseconds, for `peer-pose`. Only differences
     * between one peer's times mean anything.
     * @returns {number}
     */
    get time() {
        const ret = wasm.output_time(this.__wbg_ptr);
        return ret;
    }
}
if (Symbol.dispose) Output.prototype[Symbol.dispose] = Output.prototype.free;

/**
 * A program packed for publishing: what [`pack_program`] made of its files.
 */
export class Packed {
    static __wrap(ptr) {
        const obj = Object.create(Packed.prototype);
        obj.__wbg_ptr = ptr;
        PackedFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        PackedFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_packed_free(ptr, 0);
    }
    /**
     * For each path [`pack_program`] was given, in the order it was given them, the blob that
     * holds that file, as its place in [`Packed::blobs`] counted from 0. Two files with the
     * same bytes have the same place.
     * @returns {Uint16Array}
     */
    get blob_of() {
        const ret = wasm.packed_blob_of(this.__wbg_ptr);
        var v1 = getArrayU16FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 2, 2);
        return v1;
    }
    /**
     * The name in hex of every blob the manifest lists, each once, in the manifest's order.
     * @returns {string[]}
     */
    get blobs() {
        const ret = wasm.packed_blobs(this.__wbg_ptr);
        var v1 = getArrayJsValueFromWasm0(ret[0], ret[1]);
        wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
        return v1;
    }
    /**
     * The encoded manifest, the bytes `mv_proto::Manifest::encode` gives:
     * [`WebClient::set_scene`] takes them. The bytes are a copy that is the caller's own.
     * @returns {Uint8Array}
     */
    get manifest() {
        const ret = wasm.packed_manifest(this.__wbg_ptr);
        var v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        return v1;
    }
    /**
     * The manifest's name in hex: what [`WebClient::set_scene`] returns for it, and what
     * [`Scene::manifest`] is at a visitor.
     * @returns {string}
     */
    get name() {
        let deferred1_0;
        let deferred1_1;
        try {
            const ret = wasm.packed_name(this.__wbg_ptr);
            deferred1_0 = ret[0];
            deferred1_1 = ret[1];
            return getStringFromWasm0(ret[0], ret[1]);
        } finally {
            wasm.__wbindgen_free(deferred1_0, deferred1_1, 1);
        }
    }
}
if (Symbol.dispose) Packed.prototype[Symbol.dispose] = Packed.prototype.free;

/**
 * What is in a block this client visits, as its host's manifest declares it
 * (`mv_proto::Manifest`): one program. [`WebClient::scene`] makes one.
 *
 * A scene says which files the program has and which blob holds each. Whether the client holds
 * a blob yet is what [`WebClient::blob`] says, and the `scene-complete` output says that it
 * holds them all.
 */
export class Scene {
    static __wrap(ptr) {
        const obj = Object.create(Scene.prototype);
        obj.__wbg_ptr = ptr;
        SceneFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        SceneFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_scene_free(ptr, 0);
    }
    /**
     * The name in hex of every blob the scene is made of, each once, in the manifest's order.
     * Every one of them is the blob of at least one file.
     * @returns {string[]}
     */
    get blobs() {
        const ret = wasm.scene_blobs(this.__wbg_ptr);
        var v1 = getArrayJsValueFromWasm0(ret[0], ret[1]);
        wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
        return v1;
    }
    /**
     * The name in hex of the blob that holds each file, one for each of [`Scene::paths`] in
     * that order. Two files with the same bytes have the same blob. [`WebClient::blob`] gives
     * the bytes of one that has arrived.
     * @returns {string[]}
     */
    get file_blobs() {
        const ret = wasm.scene_file_blobs(this.__wbg_ptr);
        var v1 = getArrayJsValueFromWasm0(ret[0], ret[1]);
        wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
        return v1;
    }
    /**
     * The path of the file that is run. It is one of [`Scene::paths`].
     * @returns {string}
     */
    get main() {
        let deferred1_0;
        let deferred1_1;
        try {
            const ret = wasm.scene_main(this.__wbg_ptr);
            deferred1_0 = ret[0];
            deferred1_1 = ret[1];
            return getStringFromWasm0(ret[0], ret[1]);
        } finally {
            wasm.__wbindgen_free(deferred1_0, deferred1_1, 1);
        }
    }
    /**
     * The manifest's name in hex. Another manifest is another scene, and the same name is the
     * same program for the same box, whoever hosts it.
     * @returns {string}
     */
    get manifest() {
        let deferred1_0;
        let deferred1_1;
        try {
            const ret = wasm.scene_manifest(this.__wbg_ptr);
            deferred1_0 = ret[0];
            deferred1_1 = ret[1];
            return getStringFromWasm0(ret[0], ret[1]);
        } finally {
            wasm.__wbindgen_free(deferred1_0, deferred1_1, 1);
        }
    }
    /**
     * The path of every file of the program, in the manifest's order, which is ascending by
     * the bytes of the paths. No path is there twice.
     * @returns {string[]}
     */
    get paths() {
        const ret = wasm.scene_paths(this.__wbg_ptr);
        var v1 = getArrayJsValueFromWasm0(ret[0], ret[1]);
        wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
        return v1;
    }
    /**
     * The box the program is written for, as three whole numbers of metres: its sides along x,
     * y (up) and z. A host claims a block of exactly this box, and a page shows nothing of the
     * program while the block's box, as `block-seen` gave it, is another.
     * @returns {Uint16Array}
     */
    get size() {
        const ret = wasm.scene_size(this.__wbg_ptr);
        var v1 = getArrayU16FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 2, 2);
        return v1;
    }
}
if (Symbol.dispose) Scene.prototype[Symbol.dispose] = Scene.prototype.free;

/**
 * A client, in a browser tab or as the host of a block. See the crate docs for how the page
 * drives it.
 */
export class WebClient {
    static __wrap(ptr) {
        const obj = Object.create(WebClient.prototype);
        obj.__wbg_ptr = ptr;
        WebClientFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        WebClientFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_webclient_free(ptr, 0);
    }
    /**
     * The bytes of the blob with this name in hex, if the client holds it whole and checked. A
     * blob of a scene that is known stays held for as long as the scene stands, and so does one
     * of the scene in force for the client's own block; any other may be gone at the next call.
     * The bytes are a copy that is the page's own.
     * @param {string} hash
     * @returns {Uint8Array | undefined}
     */
    blob(hash) {
        const ptr0 = passStringToWasm0(hash, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.webclient_blob(this.__wbg_ptr, ptr0, len0);
        return ret;
    }
    /**
     * The `bufferedAmountLowThreshold` the page gives the `blob` channel of every link. It is
     * the mark of the content machine (`ContentConfig::backlog_high_bytes`), which sends only
     * while a link's queue is at or under it: a channel with a higher threshold would say its
     * queue has run low only once, above the mark, and never again when it is under it.
     * @returns {number}
     */
    static blob_low_mark() {
        const ret = wasm.webclient_blob_low_mark();
        return ret >>> 0;
    }
    /**
     * When this device's certificate runs out, in Unix milliseconds: the time the client was
     * made at and the lifetime it was made with, added up. A certificate does not change while
     * the client lives. Once it has run out, nodes refuse the client's sign-in and peers its
     * links, and only a client made anew has another.
     * @returns {number}
     */
    get certificate_expires() {
        const ret = wasm.webclient_certificate_expires(this.__wbg_ptr);
        return ret;
    }
    /**
     * Hosts a block in this box, or changes the block the client hosts to it. `bounds` is five
     * whole numbers, the first five of [`Output::bounds`]: the lowest corner's x and z, the size
     * along x and along z, and the height, in metres. `max_visitors` is the most visitors the
     * host serves at once: the node admits nobody beyond it.
     *
     * The client keeps the claim standing from then on (see *Hosting* in the crate docs, and
     * `Client::claim` in `mv-client-core` for the rules). It goes to the node that arbitrates
     * the cell of the box, at once if the client is signed in to it and when it next is if not,
     * so the world's list of nodes must be set ([`WebClient::set_world`]). Poll the outputs
     * afterwards: `block-live` or `block-refused` says how it went, at once for a box the
     * client itself refuses and when the node has answered for any other.
     *
     * Claiming the box the client hosts with another `max_visitors` changes the cap, and
     * claiming exactly what it hosts already asks nothing and reports nothing. A change the
     * node refuses leaves the block as it was.
     *
     * It fails only for numbers that are no bounds at all: not five of them, or a size or a
     * height that is negative or over 65535. Nothing is claimed then. Every other box that
     * cannot be had is refused with an output, not an error.
     * @param {Int32Array | number[]} bounds
     * @param {number} max_visitors
     * @param {number} now_ms
     */
    claim(bounds, max_visitors, now_ms) {
        const val2 = +max_visitors;
        const val3 = +now_ms;
        const ptr0 = passArray32ToWasm0(bounds, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.webclient_claim(this.__wbg_ptr, ptr0, len0, val2, val3);
        if (ret[1]) {
            throw takeFromExternrefTable0(ret[0]);
        }
    }
    /**
     * Takes the scene in force out: the block the client hosts has no content. Every visitor
     * whose link is joined is told so, and every request for a blob is answered that it is
     * missing: poll the outputs afterwards. A client with no scene in force is left as it is.
     * @param {number} now_ms
     */
    clear_scene(now_ms) {
        wasm.webclient_clear_scene(this.__wbg_ptr, now_ms);
    }
    /**
     * The block the client hosts or is asking for, as seven whole numbers: the six of
     * [`Output::bounds`] (the lowest corner's x and z, the size along x and along z, the
     * height, and the most visitors), then 1 if a node holds exactly this claim for the client
     * now and 0 if not. While it is 0 the client is waiting, for the node that arbitrates the
     * box to be reachable or for its answer.
     *
     * Nothing if the client claims nothing: [`WebClient::claim`] was never called, the claim
     * was released, or it was refused and no node holds an earlier one. After a refusal of a
     * change it is the block as it was. See `Client::hosting` in `mv-client-core`.
     * @returns {Int32Array | undefined}
     */
    hosting() {
        const ret = wasm.webclient_hosting(this.__wbg_ptr);
        let v1;
        if (ret[0] !== 0) {
            v1 = getArrayI32FromWasm0(ret[0], ret[1]).slice();
            wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
        }
        return v1;
    }
    /**
     * The identity this device acts for, in hex.
     * @returns {string}
     */
    get id() {
        let deferred1_0;
        let deferred1_1;
        try {
            const ret = wasm.webclient_id(this.__wbg_ptr);
            deferred1_0 = ret[0];
            deferred1_1 = ret[1];
            return getStringFromWasm0(ret[0], ret[1]);
        } finally {
            wasm.__wbindgen_free(deferred1_0, deferred1_1, 1);
        }
    }
    /**
     * This device's key in hex: its name as a peer.
     * @returns {string}
     */
    get key() {
        let deferred1_0;
        let deferred1_1;
        try {
            const ret = wasm.webclient_key(this.__wbg_ptr);
            deferred1_0 = ret[0];
            deferred1_1 = ret[1];
            return getStringFromWasm0(ret[0], ret[1]);
        } finally {
            wasm.__wbindgen_free(deferred1_0, deferred1_1, 1);
        }
    }
    /**
     * Says goodbye to every node and closes every link. Poll the outputs afterwards.
     *
     * Every visitor of the client's block is reported as having left, and no `block-suspended`
     * is: the node drops the claim with the session, [`WebClient::hosting`] shows it as not
     * held, and the client claims it again by itself if it is signed in to that node again.
     * [`WebClient::release`] before leaving gives the block up for good.
     * @param {number} now_ms
     */
    leave(now_ms) {
        wasm.webclient_leave(this.__wbg_ptr, now_ms);
    }
    /**
     * One message arrived from `peer` on the `blob` channel.
     *
     * Until the peer's valid `Hello` has arrived it is ignored, like everything else from that
     * peer (see `mv_proto::PeerBlob`): the content machine reads nothing from a peer it was not
     * told has joined, and it is told when the client says so. After that it decodes and checks
     * the message. One that breaks the rules of the channel closes the link: the outputs are
     * then `close-link` and `peer-left`, as for any other protocol error.
     * @param {string} peer
     * @param {Uint8Array | number[]} bytes
     * @param {number} now_ms
     */
    link_blob(peer, bytes, now_ms) {
        const val3 = +now_ms;
        let ptr0, len0, ptr1, len1;
        try {
            ptr0 = passStringToWasm0(peer, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            len0 = WASM_VECTOR_LEN;
            ptr1 = passArray8ToWasm0(bytes, wasm.__wbindgen_malloc);
            len1 = WASM_VECTOR_LEN;
        } catch (e) {
            if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 1, 1); }
            if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 1, 1); }
            throw e;
        }
        wasm.webclient_link_blob(this.__wbg_ptr, ptr0, len0, ptr1, len1, val3);
    }
    /**
     * The `blob` channel to `peer` holds `queued` bytes that it has not sent yet: its
     * `bufferedAmount`. The page reports it after it has sent the `send-blob` outputs it polled
     * for that peer, and whenever the channel says its queue has run low. Poll the outputs
     * afterwards: the report may be what lets the client send more.
     *
     * See *Content* in the crate docs, and *Back-pressure* in the `mv-content` docs.
     * @param {string} peer
     * @param {number} queued
     * @param {number} now_ms
     */
    link_blob_queued(peer, queued, now_ms) {
        const val2 = +queued;
        const val3 = +now_ms;
        const ptr0 = passStringToWasm0(peer, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        wasm.webclient_link_blob_queued(this.__wbg_ptr, ptr0, len0, val2, val3);
    }
    /**
     * The WebRTC connection to `peer` closed or failed.
     * @param {string} peer
     * @param {number} now_ms
     */
    link_closed(peer, now_ms) {
        const val2 = +now_ms;
        const ptr0 = passStringToWasm0(peer, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        wasm.webclient_link_closed(this.__wbg_ptr, ptr0, len0, val2);
    }
    /**
     * Bytes arrived from `peer` on the `pose` channel.
     * @param {string} peer
     * @param {Uint8Array | number[]} bytes
     * @param {number} now_ms
     */
    link_datagram(peer, bytes, now_ms) {
        const val3 = +now_ms;
        let ptr0, len0, ptr1, len1;
        try {
            ptr0 = passStringToWasm0(peer, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            len0 = WASM_VECTOR_LEN;
            ptr1 = passArray8ToWasm0(bytes, wasm.__wbindgen_malloc);
            len1 = WASM_VECTOR_LEN;
        } catch (e) {
            if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 1, 1); }
            if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 1, 1); }
            throw e;
        }
        wasm.webclient_link_datagram(this.__wbg_ptr, ptr0, len0, ptr1, len1, val3);
    }
    /**
     * All three channels to `peer` are open: `ctl`, `pose` and `blob`.
     * @param {string} peer
     * @param {number} now_ms
     */
    link_opened(peer, now_ms) {
        const val2 = +now_ms;
        const ptr0 = passStringToWasm0(peer, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        wasm.webclient_link_opened(this.__wbg_ptr, ptr0, len0, val2);
    }
    /**
     * Bytes arrived from `peer` on the `ctl` channel.
     * @param {string} peer
     * @param {Uint8Array | number[]} bytes
     * @param {number} now_ms
     */
    link_reliable(peer, bytes, now_ms) {
        const val3 = +now_ms;
        let ptr0, len0, ptr1, len1;
        try {
            ptr0 = passStringToWasm0(peer, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            len0 = WASM_VECTOR_LEN;
            ptr1 = passArray8ToWasm0(bytes, wasm.__wbindgen_malloc);
            len1 = WASM_VECTOR_LEN;
        } catch (e) {
            if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 1, 1); }
            if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 1, 1); }
            throw e;
        }
        wasm.webclient_link_reliable(this.__wbg_ptr, ptr0, len0, ptr1, len1, val3);
    }
    /**
     * The WebRTC connection to `peer` produced a signalling payload that must reach it.
     * @param {string} peer
     * @param {Uint8Array | number[]} payload
     * @param {number} now_ms
     */
    link_signal(peer, payload, now_ms) {
        const val3 = +now_ms;
        let ptr0, len0, ptr1, len1;
        try {
            ptr0 = passStringToWasm0(peer, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            len0 = WASM_VECTOR_LEN;
            ptr1 = passArray8ToWasm0(payload, wasm.__wbindgen_malloc);
            len1 = WASM_VECTOR_LEN;
        } catch (e) {
            if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 1, 1); }
            if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 1, 1); }
            throw e;
        }
        wasm.webclient_link_signal(this.__wbg_ptr, ptr0, len0, ptr1, len1, val3);
    }
    /**
     * Makes a tab's client for the identity `root_seed` names, on a device key made from
     * `device_seed`. Both are 32 secret random bytes. The same root seed is always the same
     * person; each tab should use its own device seed.
     *
     * It is [`WebClient::with_options`] with the values of [`ClientOptions::new`].
     * @param {Uint8Array | number[]} root_seed
     * @param {Uint8Array | number[]} device_seed
     * @param {number} now_ms
     */
    constructor(root_seed, device_seed, now_ms) {
        const val3 = +now_ms;
        let ptr0, len0, ptr1, len1;
        try {
            ptr0 = passArray8ToWasm0(root_seed, wasm.__wbindgen_malloc);
            len0 = WASM_VECTOR_LEN;
            ptr1 = passArray8ToWasm0(device_seed, wasm.__wbindgen_malloc);
            len1 = WASM_VECTOR_LEN;
        } catch (e) {
            if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 1, 1); }
            if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 1, 1); }
            throw e;
        }
        const ret = wasm.webclient_new(ptr0, len0, ptr1, len1, val3);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        this.__wbg_ptr = ret[0];
        WebClientFinalization.register(this, this.__wbg_ptr, this);
        return this;
    }
    /**
     * When `tick` next has work to do, if ever: the earlier of the two state machines' times.
     * @returns {number | undefined}
     */
    next_deadline() {
        const ret = wasm.webclient_next_deadline(this.__wbg_ptr);
        return ret[0] === 0 ? undefined : ret[1];
    }
    /**
     * The WebSocket to node `node` opened. `node_id` is the id that node is known by, in hex.
     * @param {number} node
     * @param {string} node_id
     * @param {number} now_ms
     */
    node_connected(node, node_id, now_ms) {
        const val2 = +node;
        const val3 = +now_ms;
        const ptr0 = passStringToWasm0(node_id, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.webclient_node_connected(this.__wbg_ptr, val2, ptr0, len0, val3);
        if (ret[1]) {
            throw takeFromExternrefTable0(ret[0]);
        }
    }
    /**
     * The WebSocket to node `node` closed.
     * @param {number} node
     * @param {number} now_ms
     */
    node_disconnected(node, now_ms) {
        wasm.webclient_node_disconnected(this.__wbg_ptr, node, now_ms);
    }
    /**
     * A binary frame arrived from node `node`.
     * @param {number} node
     * @param {Uint8Array | number[]} bytes
     * @param {number} now_ms
     */
    node_frame(node, bytes, now_ms) {
        const val2 = +node;
        const val3 = +now_ms;
        const ptr0 = passArray8ToWasm0(bytes, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        wasm.webclient_node_frame(this.__wbg_ptr, val2, ptr0, len0, val3);
    }
    /**
     * The name in hex of the manifest of the scene in force for the block the client hosts:
     * what the latest [`WebClient::set_scene`] that succeeded returned, until
     * [`WebClient::clear_scene`]. Nothing if no scene is in force.
     * @returns {string | undefined}
     */
    own_scene() {
        const ret = wasm.webclient_own_scene(this.__wbg_ptr);
        let v1;
        if (ret[0] !== 0) {
            v1 = getStringFromWasm0(ret[0], ret[1]);
            wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        }
        return v1;
    }
    /**
     * The next thing for the page to do, or nothing.
     * @returns {Output | undefined}
     */
    poll() {
        const ret = wasm.webclient_poll(this.__wbg_ptr);
        return ret === 0 ? undefined : Output.__wrap(ret);
    }
    /**
     * What the page keeps of a blob that a `recall-blobs` output named, for the owner that output
     * named: the blob's bytes, or nothing. `peer` is the output's and `blob` the blob's name in hex.
     * The bytes are checked like those a peer sends, so the page need not have checked them; ones that
     * are not the blob are followed by a `drop-blob`. It may be called as the output is polled.
     * Poll the outputs afterwards.
     * @param {string} peer
     * @param {string} blob
     * @param {Uint8Array | number[] | null | undefined} bytes
     * @param {number} now_ms
     */
    recalled(peer, blob, bytes, now_ms) {
        const val4 = +now_ms;
        let ptr0, len0, ptr1, len1, ptr2, len2;
        try {
            ptr0 = passStringToWasm0(peer, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            len0 = WASM_VECTOR_LEN;
            ptr1 = passStringToWasm0(blob, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            len1 = WASM_VECTOR_LEN;
            ptr2 = isLikeNone(bytes) ? 0 : passArray8ToWasm0(bytes, wasm.__wbindgen_malloc);
            len2 = WASM_VECTOR_LEN;
        } catch (e) {
            if (ptr2) { wasm.__wbindgen_free(ptr2, len2 * 1, 1); }
            if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 1, 1); }
            if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 1, 1); }
            throw e;
        }
        wasm.webclient_recalled(this.__wbg_ptr, ptr0, len0, ptr1, len1, ptr2, len2, val4);
    }
    /**
     * Forget this attempt and its keys.
     * @param {string} peer
     * @param {number} now_ms
     */
    relay_close(peer, now_ms) {
        const val2 = +now_ms;
        const ptr0 = passStringToWasm0(peer, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        wasm.webclient_relay_close(this.__wbg_ptr, ptr0, len0, val2);
    }
    /**
     * The remote peer may have opened its relay already.
     * @param {string} peer
     * @returns {boolean}
     */
    relay_committing(peer) {
        const ptr0 = passStringToWasm0(peer, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.webclient_relay_committing(this.__wbg_ptr, ptr0, len0);
        return ret !== 0;
    }
    /**
     * Node carrying the active relay.
     * @param {string} peer
     * @returns {number | undefined}
     */
    relay_node(peer) {
        const ptr0 = passStringToWasm0(peer, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.webclient_relay_node(this.__wbg_ptr, ptr0, len0);
        return ret === 0xFFFFFF ? undefined : ret;
    }
    /**
     * Blob bytes waiting to be sent or acknowledged on this link.
     * @param {string} peer
     * @returns {number}
     */
    relay_queued(peer) {
        const ptr0 = passStringToWasm0(peer, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.webclient_relay_queued(this.__wbg_ptr, ptr0, len0);
        return ret >>> 0;
    }
    /**
     * Live introducing nodes in deterministic order, preferring a verified incoming request.
     * @param {string} peer
     * @returns {Uint16Array}
     */
    relay_routes(peer) {
        const ptr0 = passStringToWasm0(peer, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.webclient_relay_routes(this.__wbg_ptr, ptr0, len0);
        var v2 = getArrayU16FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 2, 2);
        return v2;
    }
    /**
     * Seal a control (0), pose (1) or download (2) message on an open relay.
     * @param {string} peer
     * @param {number} _class
     * @param {Uint8Array | number[]} bytes
     * @param {number} now_ms
     * @returns {boolean}
     */
    relay_send(peer, _class, bytes, now_ms) {
        const val3 = +_class;
        const val4 = +now_ms;
        let ptr0, len0, ptr1, len1;
        try {
            ptr0 = passStringToWasm0(peer, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            len0 = WASM_VECTOR_LEN;
            ptr1 = passArray8ToWasm0(bytes, wasm.__wbindgen_malloc);
            len1 = WASM_VECTOR_LEN;
        } catch (e) {
            if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 1, 1); }
            if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 1, 1); }
            throw e;
        }
        const ret = wasm.webclient_relay_send(this.__wbg_ptr, ptr0, len0, val3, ptr1, len1, val4);
        return ret !== 0;
    }
    /**
     * Start one fresh Noise handshake or arm the responder.
     * @param {string} peer
     * @param {number} node
     * @param {number} now_ms
     * @returns {boolean}
     */
    relay_start(peer, node, now_ms) {
        const val2 = +node;
        const val3 = +now_ms;
        const ptr0 = passStringToWasm0(peer, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.webclient_relay_start(this.__wbg_ptr, ptr0, len0, val2, val3);
        return ret !== 0;
    }
    /**
     * Stops hosting: gives up the claim, or stops asking for it. Each visitor is reported as
     * having left (`visitor-left`), and nothing else is reported: no output says the block is
     * gone. A client that hosts nothing is left as it is.
     *
     * The scene stays in force for a block claimed later; [`WebClient::clear_scene`] takes it
     * out.
     * @param {number} now_ms
     */
    release(now_ms) {
        wasm.webclient_release(this.__wbg_ptr, now_ms);
    }
    /**
     * Whether `host` says that its block is empty, while the client is a visitor of it. False
     * while it has said nothing yet. No output tells of it, except that a `scene-gone` takes away
     * what was there before.
     * @param {string} host
     * @returns {boolean}
     */
    says_empty(host) {
        const ptr0 = passStringToWasm0(host, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.webclient_says_empty(this.__wbg_ptr, ptr0, len0);
        return ret !== 0;
    }
    /**
     * What is in the block `host` hosts, if a `scene-known` output told of it and no
     * `scene-refused` or `scene-gone` came since. It is the scene the latest `scene-known` for
     * that host told of.
     * @param {string} host
     * @returns {Scene | undefined}
     */
    scene(host) {
        const ptr0 = passStringToWasm0(host, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.webclient_scene(this.__wbg_ptr, ptr0, len0);
        return ret === 0 ? undefined : Scene.__wrap(ret);
    }
    /**
     * How many times the client has sent a visitor the name of its scene: the `Scene` messages
     * that name a manifest, counted since the client was made. One goes to each visitor when
     * it comes to be both a visitor and joined, and one to each of them for every new scene.
     * A message that says the block is empty is not counted. `mv-bot` counts the same.
     * @returns {number}
     */
    scenes_sent() {
        const ret = wasm.webclient_scenes_sent(this.__wbg_ptr);
        return ret;
    }
    /**
     * Takes `payload` to send `peer`, named by its key in hex, as bytes of the program of the
     * block the two share: the client reads none of them (see *Programs* in the crate docs).
     * Returns what became of the payload, as one of four words:
     *
     * | Word | Meaning |
     * |---|---|
     * | `queued` | it is taken, and is sent now or by a later [`WebClient::tick`], behind everything taken for that peer before it; it is lost if the link closes or the visit ends first |
     * | `not-linked` | the peer may not be sent one now: it is not joined, or it is not the other end of a visit, or `peer` is not a key at all |
     * | `too-long` | the payload is longer than `mv_proto::MAX_PROGRAM_PAYLOAD_LEN`, 16 KiB, whoever it is for |
     * | `full` | as much waits for that peer as may (`PROGRAM_QUEUE_MESSAGES` payloads or `PROGRAM_QUEUE_BYTES` bytes in `mv-client-core`): the program sends faster than the protocol carries, and tries again later or gives up |
     *
     * Only a payload answered `queued` is kept: with any other word the client has nothing of
     * it. A string that is not 64 hex digits names no peer, so it is answered `not-linked`
     * like a key the client is not joined to, and is no error.
     *
     * Poll the outputs afterwards: a payload for a peer that has been sent little of late
     * leaves at once, as a `send-reliable` output. See `Client::send_program` in
     * `mv-client-core`.
     * @param {string} peer
     * @param {Uint8Array | number[]} payload
     * @param {number} now_ms
     * @returns {string}
     */
    send_program(peer, payload, now_ms) {
        let deferred4_0;
        let deferred4_1;
        try {
            const val3 = +now_ms;
            let ptr0, len0, ptr1, len1;
            try {
                ptr0 = passStringToWasm0(peer, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
                len0 = WASM_VECTOR_LEN;
                ptr1 = passArray8ToWasm0(payload, wasm.__wbindgen_malloc);
                len1 = WASM_VECTOR_LEN;
            } catch (e) {
                if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 1, 1); }
                if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 1, 1); }
                throw e;
            }
            const ret = wasm.webclient_send_program(this.__wbg_ptr, ptr0, len0, ptr1, len1, val3);
            deferred4_0 = ret[0];
            deferred4_1 = ret[1];
            return getStringFromWasm0(ret[0], ret[1]);
        } finally {
            wasm.__wbindgen_free(deferred4_0, deferred4_1, 1);
        }
    }
    /**
     * The local avatar's latest pose, as [`POSE_FLOATS`] numbers.
     * @param {Float32Array | number[]} pose
     * @param {number} now_ms
     */
    set_pose(pose, now_ms) {
        const val2 = +now_ms;
        const ptr0 = passArrayF32ToWasm0(pose, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.webclient_set_pose(this.__wbg_ptr, ptr0, len0, val2);
        if (ret[1]) {
            throw takeFromExternrefTable0(ret[0]);
        }
    }
    /**
     * Puts a scene in force for the block the client hosts, in place of the one before.
     * `manifest` is the encoded manifest, the bytes `mv_proto::Manifest::encode` gives and
     * [`Packed::manifest`] holds, and `blobs` the bytes of the blobs it lists, in any order: the
     * files of the program, where files with the same bytes may be given once or each time. A
     * blob of the scene in force need not be given again. Returns the manifest's name in hex,
     * which is what [`WebClient::own_scene`] gives from then on.
     *
     * Every visitor whose link is joined is sent the new scene's name, and from then on the
     * client serves the manifest and the blobs it lists, and nothing else: poll the outputs
     * afterwards. A manifest that is the one in force already changes nothing and sends
     * nothing. The bytes are copied into the client, which holds them for as long as the scene
     * is in force, whatever its budgets are; [`WebClient::blob`] gives them back.
     *
     * It fails, and changes nothing, if the bytes are not a valid manifest as
     * `mv_proto::Manifest::decode` takes one, if one of the blobs given is not a blob the
     * manifest lists, or if a blob the manifest lists was not given and is not held. The error
     * says which in a sentence.
     * @param {Uint8Array | number[]} manifest
     * @param {Uint8Array[]} blobs
     * @param {number} now_ms
     * @returns {string}
     */
    set_scene(manifest, blobs, now_ms) {
        let deferred5_0;
        let deferred5_1;
        try {
            const val3 = +now_ms;
            let ptr0, len0, ptr1, len1;
            try {
                ptr0 = passArray8ToWasm0(manifest, wasm.__wbindgen_malloc);
                len0 = WASM_VECTOR_LEN;
                ptr1 = passArrayJsValueToWasm0(blobs, wasm.__wbindgen_malloc);
                len1 = WASM_VECTOR_LEN;
            } catch (e) {
                if (ptr1) { wasm.__externref_drop_slice(ptr1, len1); wasm.__wbindgen_free(ptr1, len1 * 4, 4); }
                if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 1, 1); }
                throw e;
            }
            const ret = wasm.webclient_set_scene(this.__wbg_ptr, ptr0, len0, ptr1, len1, val3);
            var ptr4 = ret[0];
            var len4 = ret[1];
            if (ret[3]) {
                ptr4 = 0; len4 = 0;
                throw takeFromExternrefTable0(ret[2]);
            }
            deferred5_0 = ptr4;
            deferred5_1 = len4;
            return getStringFromWasm0(ptr4, len4);
        } finally {
            wasm.__wbindgen_free(deferred5_0, deferred5_1, 1);
        }
    }
    /**
     * The world's list of nodes, each by its id in hex: the one list everybody in the world
     * shares. An empty list means it is not known.
     *
     * With a list set, a block listed by a node that does not arbitrate the cell of its box is
     * dropped; with none, every block a node lists is taken (see the crate docs, and
     * `Client::set_world` in `mv-client-core`). This applies at once to what the nodes have
     * listed already, so poll the outputs afterwards. A visit can end by it, which is why it is
     * given the time like every other call.
     * @param {string[]} node_ids
     * @param {number} now_ms
     */
    set_world(node_ids, now_ms) {
        const val2 = +now_ms;
        const ptr0 = passArrayJsValueToWasm0(node_ids, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.webclient_set_world(this.__wbg_ptr, ptr0, len0, val2);
        if (ret[1]) {
            throw takeFromExternrefTable0(ret[0]);
        }
    }
    /**
     * Move unsent blob messages to the pending direct stream.
     * @param {string} peer
     * @returns {Array<any>}
     */
    take_relay_upload(peer) {
        const ptr0 = passStringToWasm0(peer, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.webclient_take_relay_upload(this.__wbg_ptr, ptr0, len0);
        return ret;
    }
    /**
     * Runs everything that is due, in both state machines. That includes sending what waits
     * of [`WebClient::send_program`] as far as the time that has passed allows.
     * @param {number} now_ms
     */
    tick(now_ms) {
        wasm.webclient_tick(this.__wbg_ptr, now_ms);
    }
    /**
     * The visitors of the block the client hosts, each by its key in hex, sorted: every peer
     * a `visitor-joined` output told of and no `visitor-left` since. A visitor is served once
     * its link is joined too (`peer-joined`), which this list does not say.
     * @returns {string[]}
     */
    visitors() {
        const ret = wasm.webclient_visitors(this.__wbg_ptr);
        var v1 = getArrayJsValueFromWasm0(ret[0], ret[1]);
        wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
        return v1;
    }
    /**
     * Every block the client visits, is asking to visit or waits to ask for, as pairs of
     * strings: the key in hex of the peer that hosts the block, then where the visit stands.
     *
     * | Stands | Meaning |
     * |---|---|
     * | `asking` | the client has asked and the node has not answered yet |
     * | `visiting` | the client is a visitor |
     * | `full`, `too-many`, `no-block` | the node refused, for the reason the `text` of `visit-refused` gives the same way; the client asks again by itself |
     * | `waiting` | nothing is asked now and the client asks again by itself: the node ended the visit, or the client asked this host too recently |
     *
     * See `VisitStatus` in `mv-client-core`.
     * @returns {string[]}
     */
    visits() {
        const ret = wasm.webclient_visits(this.__wbg_ptr);
        var v1 = getArrayJsValueFromWasm0(ret[0], ret[1]);
        wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
        return v1;
    }
    /**
     * Makes a client with these options for the identity `root_seed` names, on a device key
     * made from `device_seed`. Both are 32 secret random bytes. The same root seed is always
     * the same person, in a tab and as a host alike; each program that runs a client should use
     * its own device seed.
     *
     * The device's certificate is made here. It runs out when the lifetime the options give has
     * passed since `now_ms` ([`WebClient::certificate_expires`]). The options are read now and
     * not kept.
     * @param {Uint8Array | number[]} root_seed
     * @param {Uint8Array | number[]} device_seed
     * @param {ClientOptions} options
     * @param {number} now_ms
     * @returns {WebClient}
     */
    static with_options(root_seed, device_seed, options, now_ms) {
        _assertClass(options, ClientOptions);
        const val3 = +now_ms;
        let ptr0, len0, ptr1, len1;
        try {
            ptr0 = passArray8ToWasm0(root_seed, wasm.__wbindgen_malloc);
            len0 = WASM_VECTOR_LEN;
            ptr1 = passArray8ToWasm0(device_seed, wasm.__wbindgen_malloc);
            len1 = WASM_VECTOR_LEN;
        } catch (e) {
            if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 1, 1); }
            if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 1, 1); }
            throw e;
        }
        const ret = wasm.webclient_with_options(ptr0, len0, ptr1, len1, options.__wbg_ptr, val3);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return WebClient.__wrap(ret[0]);
    }
}
if (Symbol.dispose) WebClient.prototype[Symbol.dispose] = WebClient.prototype.free;

/**
 * Makes the manifest of a program from its files (`mv_proto::Manifest`).
 *
 * `size` is the box the program is written for, three whole numbers of metres along x, y (up)
 * and z. `paths` names the files and `files` holds their bytes, one for each path in the same
 * order, and `main` is the path of the file that is run, which is one of `paths`.
 *
 * The files may be given in any order: the manifest lists them in the order of the bytes of
 * their paths, and lists each blob once, in the order of the first file that names it. So one
 * set of files gives one manifest and one name, whatever order it was read in.
 *
 * It fails with a sentence that says what is wrong, and names the path where one file is at
 * fault: `size` is not three numbers or not a box a block can have, there are not as many
 * paths as files, there is no file or more than `mv_proto::MAX_PROGRAM_FILES`, a path is one
 * `mv_proto::program_path_allowed` refuses or is given twice, `main` is none of the paths, a
 * file is empty or longer than a blob can be, the files are more than
 * `mv_proto::MAX_PROGRAM_LEN` bytes together, or the manifest is longer than
 * `mv_proto::MAX_MANIFEST_LEN`.
 * @param {Uint16Array | number[]} size
 * @param {string} main
 * @param {string[]} paths
 * @param {Uint8Array[]} files
 * @returns {Packed}
 */
export function packProgram(size, main, paths, files) {
    let ptr0, len0, ptr1, len1, ptr2, len2, ptr3, len3;
    try {
        ptr0 = passArray16ToWasm0(size, wasm.__wbindgen_malloc);
        len0 = WASM_VECTOR_LEN;
        ptr1 = passStringToWasm0(main, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        len1 = WASM_VECTOR_LEN;
        ptr2 = passArrayJsValueToWasm0(paths, wasm.__wbindgen_malloc);
        len2 = WASM_VECTOR_LEN;
        ptr3 = passArrayJsValueToWasm0(files, wasm.__wbindgen_malloc);
        len3 = WASM_VECTOR_LEN;
    } catch (e) {
        if (ptr3) { wasm.__externref_drop_slice(ptr3, len3); wasm.__wbindgen_free(ptr3, len3 * 4, 4); }
        if (ptr2) { wasm.__externref_drop_slice(ptr2, len2); wasm.__wbindgen_free(ptr2, len2 * 4, 4); }
        if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 1, 1); }
        if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 2, 2); }
        throw e;
    }
    const ret = wasm.packProgram(ptr0, len0, ptr1, len1, ptr2, len2, ptr3, len3);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return Packed.__wrap(ret[0]);
}
function __wbg_get_imports() {
    const import0 = {
        __proto__: null,
        __wbg_Error_208446807d0d1e30: function(arg0, arg1) {
            const ret = Error(getStringFromWasm0(arg0, arg1));
            return ret;
        },
        __wbg___wbindgen_string_get_7ce8eee7fd327545: function(arg0, arg1) {
            const obj = arg1;
            const ret = typeof(obj) === 'string' ? obj : undefined;
            var ptr1 = isLikeNone(ret) ? 0 : passStringToWasm0(ret, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            var len1 = WASM_VECTOR_LEN;
            getDataViewMemory0().setInt32((arg0 >>> 0) + 4 * 1, len1, true);
            getDataViewMemory0().setInt32((arg0 >>> 0) + 4 * 0, ptr1, true);
        },
        __wbg___wbindgen_throw_4c88d8bf264fd984: function(arg0, arg1) {
            throw new Error(getStringFromWasm0(arg0, arg1));
        },
        __wbg_getRandomValues_2dd18d196cda08aa: function() { return handleError(function (arg0, arg1) {
            globalThis.crypto.getRandomValues(getArrayU8FromWasm0(arg0, arg1));
        }, arguments); },
        __wbg_length_186163212ffe79c3: function(arg0) {
            const ret = arg0.length;
            return ret;
        },
        __wbg_new_37eb45aaf5eeb820: function() {
            const ret = new Array();
            return ret;
        },
        __wbg_new_from_slice_355c10c5d8f2addb: function(arg0, arg1) {
            const ret = new Float32Array(getArrayF32FromWasm0(arg0, arg1));
            return ret;
        },
        __wbg_new_from_slice_b8daf545a41c6aa0: function(arg0, arg1) {
            const ret = new Uint8Array(getArrayU8FromWasm0(arg0, arg1));
            return ret;
        },
        __wbg_new_from_slice_e0c60a796e12bb7c: function(arg0, arg1) {
            const ret = new Int32Array(getArrayI32FromWasm0(arg0, arg1));
            return ret;
        },
        __wbg_prototypesetcall_13162965d1fe7aa3: function(arg0, arg1, arg2) {
            Uint8Array.prototype.set.call(getArrayU8FromWasm0(arg0, arg1), arg2);
        },
        __wbg_push_c9f4893fc209f768: function(arg0, arg1) {
            const ret = arg0.push(arg1);
            return ret;
        },
        __wbindgen_generic_0000000000000001: function(arg0, arg1) {
            // Cast intrinsic for `Ref(String) -> Externref`.
            const ret = getStringFromWasm0(arg0, arg1);
            return ret;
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
        "./mv_client_web_bg.js": import0,
    };
}

const ClientOptionsFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_clientoptions_free(ptr, 1));
const OutputFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_output_free(ptr, 1));
const PackedFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_packed_free(ptr, 1));
const SceneFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_scene_free(ptr, 1));
const WebClientFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_webclient_free(ptr, 1));

function addToExternrefTable0(obj) {
    const idx = wasm.__externref_table_alloc();
    wasm.__wbindgen_externrefs.set(idx, obj);
    return idx;
}

function _assertClass(instance, klass) {
    if (!(instance instanceof klass)) {
        throw new Error(`expected instance of ${klass.name}`);
    }
}

function getArrayF32FromWasm0(ptr, len) {
    ptr = ptr >>> 0;
    return getFloat32ArrayMemory0().subarray(ptr / 4, ptr / 4 + len);
}

function getArrayF64FromWasm0(ptr, len) {
    ptr = ptr >>> 0;
    return getFloat64ArrayMemory0().subarray(ptr / 8, ptr / 8 + len);
}

function getArrayI32FromWasm0(ptr, len) {
    ptr = ptr >>> 0;
    return getInt32ArrayMemory0().subarray(ptr / 4, ptr / 4 + len);
}

function getArrayJsValueFromWasm0(ptr, len) {
    ptr = ptr >>> 0;
    const mem = getDataViewMemory0();
    const result = [];
    for (let i = ptr; i < ptr + 4 * len; i += 4) {
        result.push(wasm.__wbindgen_externrefs.get(mem.getUint32(i, true)));
    }
    wasm.__externref_drop_slice(ptr, len);
    return result;
}

function getArrayU16FromWasm0(ptr, len) {
    ptr = ptr >>> 0;
    return getUint16ArrayMemory0().subarray(ptr / 2, ptr / 2 + len);
}

function getArrayU8FromWasm0(ptr, len) {
    ptr = ptr >>> 0;
    return getUint8ArrayMemory0().subarray(ptr / 1, ptr / 1 + len);
}

let cachedDataViewMemory0 = null;
function getDataViewMemory0() {
    if (cachedDataViewMemory0 === null || cachedDataViewMemory0.buffer.detached === true || (cachedDataViewMemory0.buffer.detached === undefined && cachedDataViewMemory0.buffer !== wasm.memory.buffer)) {
        cachedDataViewMemory0 = new DataView(wasm.memory.buffer);
    }
    return cachedDataViewMemory0;
}

let cachedFloat32ArrayMemory0 = null;
function getFloat32ArrayMemory0() {
    if (cachedFloat32ArrayMemory0 === null || cachedFloat32ArrayMemory0.byteLength === 0) {
        cachedFloat32ArrayMemory0 = new Float32Array(wasm.memory.buffer);
    }
    return cachedFloat32ArrayMemory0;
}

let cachedFloat64ArrayMemory0 = null;
function getFloat64ArrayMemory0() {
    if (cachedFloat64ArrayMemory0 === null || cachedFloat64ArrayMemory0.byteLength === 0) {
        cachedFloat64ArrayMemory0 = new Float64Array(wasm.memory.buffer);
    }
    return cachedFloat64ArrayMemory0;
}

let cachedInt32ArrayMemory0 = null;
function getInt32ArrayMemory0() {
    if (cachedInt32ArrayMemory0 === null || cachedInt32ArrayMemory0.byteLength === 0) {
        cachedInt32ArrayMemory0 = new Int32Array(wasm.memory.buffer);
    }
    return cachedInt32ArrayMemory0;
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

let cachedUint32ArrayMemory0 = null;
function getUint32ArrayMemory0() {
    if (cachedUint32ArrayMemory0 === null || cachedUint32ArrayMemory0.byteLength === 0) {
        cachedUint32ArrayMemory0 = new Uint32Array(wasm.memory.buffer);
    }
    return cachedUint32ArrayMemory0;
}

let cachedUint8ArrayMemory0 = null;
function getUint8ArrayMemory0() {
    if (cachedUint8ArrayMemory0 === null || cachedUint8ArrayMemory0.byteLength === 0) {
        cachedUint8ArrayMemory0 = new Uint8Array(wasm.memory.buffer);
    }
    return cachedUint8ArrayMemory0;
}

function handleError(f, args) {
    try {
        return f.apply(this, args);
    } catch (e) {
        const idx = addToExternrefTable0(e);
        wasm.__wbindgen_exn_store(idx);
    }
}

function isLikeNone(x) {
    return x === undefined || x === null;
}

function passArray16ToWasm0(arg, malloc) {
    const ptr = malloc(arg.length * 2, 2) >>> 0;
    getUint16ArrayMemory0().set(arg, ptr / 2);
    WASM_VECTOR_LEN = arg.length;
    return ptr;
}

function passArray32ToWasm0(arg, malloc) {
    const ptr = malloc(arg.length * 4, 4) >>> 0;
    getUint32ArrayMemory0().set(arg, ptr / 4);
    WASM_VECTOR_LEN = arg.length;
    return ptr;
}

function passArray8ToWasm0(arg, malloc) {
    const ptr = malloc(arg.length * 1, 1) >>> 0;
    getUint8ArrayMemory0().set(arg, ptr / 1);
    WASM_VECTOR_LEN = arg.length;
    return ptr;
}

function passArrayF32ToWasm0(arg, malloc) {
    const ptr = malloc(arg.length * 4, 4) >>> 0;
    getFloat32ArrayMemory0().set(arg, ptr / 4);
    WASM_VECTOR_LEN = arg.length;
    return ptr;
}

function passArrayJsValueToWasm0(array, malloc) {
    const ptr = malloc(array.length * 4, 4) >>> 0;
    for (let i = 0; i < array.length; i++) {
        const add = addToExternrefTable0(array[i]);
        getDataViewMemory0().setUint32(ptr + 4 * i, add, true);
    }
    WASM_VECTOR_LEN = array.length;
    return ptr;
}

function passStringToWasm0(arg, malloc, realloc) {
    if (realloc === undefined) {
        const buf = cachedTextEncoder.encode(arg);
        const ptr = malloc(buf.length, 1) >>> 0;
        getUint8ArrayMemory0().subarray(ptr, ptr + buf.length).set(buf);
        WASM_VECTOR_LEN = buf.length;
        return ptr;
    }

    let len = arg.length;
    let ptr = malloc(len, 1) >>> 0;

    const mem = getUint8ArrayMemory0();

    let offset = 0;

    for (; offset < len; offset++) {
        const code = arg.charCodeAt(offset);
        if (code > 0x7F) break;
        mem[ptr + offset] = code;
    }
    if (offset !== len) {
        if (offset !== 0) {
            arg = arg.slice(offset);
        }
        ptr = realloc(ptr, len, len = offset + arg.length * 3, 1) >>> 0;
        const view = getUint8ArrayMemory0().subarray(ptr + offset, ptr + len);
        const ret = cachedTextEncoder.encodeInto(arg, view);

        offset += ret.written;
        ptr = realloc(ptr, len, offset, 1) >>> 0;
    }

    WASM_VECTOR_LEN = offset;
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

const cachedTextEncoder = new TextEncoder();

if (!('encodeInto' in cachedTextEncoder)) {
    cachedTextEncoder.encodeInto = function (arg, view) {
        const buf = cachedTextEncoder.encode(arg);
        view.set(buf);
        return {
            read: arg.length,
            written: buf.length
        };
    };
}

let WASM_VECTOR_LEN = 0;

let wasmModule, wasmInstance, wasm;
function __wbg_finalize_init(instance, module) {
    wasmInstance = instance;
    wasm = instance.exports;
    wasmModule = module;
    cachedDataViewMemory0 = null;
    cachedFloat32ArrayMemory0 = null;
    cachedFloat64ArrayMemory0 = null;
    cachedInt32ArrayMemory0 = null;
    cachedUint16ArrayMemory0 = null;
    cachedUint32ArrayMemory0 = null;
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
        module_or_path = new URL('mv_client_web_bg.wasm', import.meta.url);
    }
    const imports = __wbg_get_imports();

    if (typeof module_or_path === 'string' || (typeof Request === 'function' && module_or_path instanceof Request) || (typeof URL === 'function' && module_or_path instanceof URL)) {
        module_or_path = fetch(module_or_path);
    }

    const { instance, module } = await __wbg_load(await module_or_path, imports);

    return __wbg_finalize_init(instance, module);
}

export { initSync, __wbg_init as default };
