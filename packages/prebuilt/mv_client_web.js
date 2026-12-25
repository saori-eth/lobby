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
     * `mv-content` sets by itself, and its certificate lasts [`HOST_CERT_LIFETIME_MS`]. No person is at it, so it
     * is never on the street (`mv_proto::Rooms`): it is introduced to who is in its block and to its visitors.
     * @returns {ClientOptions}
     */
    static host() {
        const ret = wasm.clientoptions_host();
        return ClientOptions.__wrap(ret);
    }
    /**
     * The values of a tab, which are those [`WebClient::new`] uses: it visits up to four blocks
     * within a metre of its avatar, holds [`SCENE_BUDGET_BYTES`] for one block and
     * [`CACHE_BUDGET_BYTES`] beyond the blocks it visits, sends [`UPLOAD_BYTES_PER_S`] of its person's files, and has
     * a certificate for one day.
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
     * Says whether the page fetches blobs over HTTPS where a host offers them (see *Content* in the crate
     * docs). A tab and a host begin with no: everything is then asked for on the links.
     * @param {boolean} downloads
     */
    set downloads(downloads) {
        wasm.clientoptions_set_downloads(this.__wbg_ptr, downloads);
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
     * How many bytes of blobs the client sends in a second to all the visitors of its block, or to all who fetch its
     * person's files, together (`ContentConfig::upload_bytes_per_s`). A host sets it below what its upload
     * carries, so that poses keep their share. 0 counts as 1.
     * @param {number} bytes
     */
    set upload_bytes_per_s(bytes) {
        wasm.clientoptions_set_upload_bytes_per_s(this.__wbg_ptr, bytes);
    }
    /**
     * Options for mv-host. A browser hosting a folder uses host() instead.
     * @returns {ClientOptions}
     */
    static standalone() {
        const ret = wasm.clientoptions_standalone();
        return ClientOptions.__wrap(ret);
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
 * | `node-lost` | `node`, `text` | know that node connection ended, and connect again when it is time: at once if `text` is `older` (see below) |
 * | `peer-joined` | `peer`, `text` | show the peer; `text` is its identity in hex |
 * | `peer-pose` | `peer`, `pose`, `time`, `interval` | move the peer |
 * | `peer-section` | `peer`, `bytes` | hand the bytes to the program of the block it shares with `peer`: they came behind the `peer-pose` just before, and the other end gave them to [`WebClient::set_section`] |
 * | `peer-left` | `peer` | remove the peer |
 * | `skyline-progress` | `node`, `bytes` | the first byte is how many percent of the first neighbourhood this node has delivered: 100 at once from one too old to have previews |
 * | `crowd` | `whole`, `crowd` | show these people out to the view distance as dots, after [`WebClient::watch_crowd`]: with `whole` they are everybody and whoever is not among them is gone, else they are those near and the others stay as they were. An empty whole one comes when the node that was asked is lost or watching stops: the next node's numbers are its own |
 * | `exterior` | `bounds`, `text`, `bytes` | compressed exterior named by text |
 * | `exterior-missed` | `bounds`, `text` | know that no place gave the exterior named by `text` and no node can be asked for it on a connection: ask again after a while if it is still wanted |
 * | `far-block` | `bounds`, `text`, `length`, `bytes` | know the block at the minimum corner, near or far, new or changed, after [`WebClient::watch_blocks`]. Its exterior is named by `text` and has `length` bytes, 0 if that is not known; or `text` is empty, and `bytes` are the solids of its preview. With neither the block is gone |
 * | `facade` | `bounds`, `bytes`, `text` | replace the preview at the minimum corner, or remove it if empty. Text names the optional exterior |
 * | `block-seen` | `peer`, `text`, `bounds` | show the block `peer` hosts, new or changed; `text` is its owner's identity in hex |
 * | `block-gone` | `peer` | remove the block `peer` hosted |
 * | `people-inside` | `peer`, `people` | show that so many people are inside the block `peer` hosts: it is empty from its first `block-seen` until this says otherwise |
 * | `visit-started` | `peer` | know it is a visitor of the block `peer` hosts |
 * | `visit-refused` | `peer`, `text` | know the block `peer` hosts did not admit it; `text` is why: `full`, `too-many`, `no-block` or `incompatible` |
 * | `visit-over` | `peer` | know it is no longer a visitor of the block `peer` hosts, or has given up a visit that was refused |
 * | `block-live` | `bounds` | know the block it claimed is its own: the claim with this box and this cap of visitors is granted at both nodes, or at the one that can be had, also when it is won back after `block-suspended` |
 * | `block-refused` | `bounds`, `text` | know the claim of this box with this cap does not stand and the client has stopped asking; `text` is why: `out-of-bounds`, `not-owner`, `identity-hosting` or `taken` |
 * | `block-suspended` | none | know that neither node holds its block any more, as the connection to the last that did has ended; the client claims again by itself when it is signed in to one of the two again |
 * | `avatar-ready` | `text` | tell the others of its person's avatar file, whose name in hex is `text`: a node has it now, or none will and they can have it of this page alone. It comes once for each file given to [`WebClient::set_avatar`] |
 * | `avatar-missed` | `text` | know that no place gave the avatar file whose name in hex is `text`, which it wants ([`WebClient::want_avatar`]). The client asks them again after a while |
 * | `visitor-joined` | `peer` | know `peer` is a visitor of its block |
 * | `visitor-left` | `peer` | know `peer` is a visitor of its block no longer |
 * | `peer-program` | `peer`, `bytes` | hand the bytes to the program of the block it shares with `peer`: they are a payload the other end gave [`WebClient::send_program`] |
 * | `peer-emote` | `peer`, `time`, `bytes` | age in ms and slot byte followed by any new animation data |
 * | `peer-about` | `peer`, `bytes` | look at who the person at `peer` says they are, in place of what they said before: the bytes the other end gave [`WebClient::set_about`], which nobody has checked, or none |
 * | `person-file` | `peer`, `text`, `bytes` | take the file that was wanted of the person at `peer` ([`WebClient::want_person_file`]): `text` is its name in hex, and it is that file |
 * | `person-file-missed` | `peer`, `text` | know that it could not be had of `peer` now: ask again some time later, or once they name one again |
 * | `peer-said` | `peer`, `text` | show what the person at `peer` wrote, as text and nothing else: the person sees the same room as they do |
 * | `friend-seen` | `peer`, `text`, `cell` | know that somebody who is followed and follows back is in this cell, new or moved; `text` is their identity in hex |
 * | `friend-gone` | `peer` | know it has no such friend at `peer` any more |
 * | `fetch-skyline` | `text`, `cell`, `etag` | fetch a tile of previews over plain HTTP from the node whose id in hex is `text`: `GET` [`skyline_path`] of the tile `cell` (its x and z) on the node's address, `http(s)://` where its WebSocket is `ws(s)://`, sending `If-None-Match: etag` if `etag` is not empty, and hand the answer to [`WebClient::skyline_fetched`], or say it failed with [`WebClient::skyline_fetch_failed`] |
 * | `fetch-avatar` | `request`, `text`, `address`, `blobs`, `lengths` | fetch the one avatar file in `blobs`: `GET` [`blob_path`] of it below `address`, or, if there is no `address`, on the address of the node whose id in hex is `text`, as for `fetch-skyline`. Take in no more than its length, and hand what came to [`WebClient::avatar_fetched`] with the number `request` |
 * | `fetch-exterior` | `request`, `text`, `address`, `blobs`, `lengths` | fetch the one exterior drawing in `blobs` in the same way, and hand what came to [`WebClient::exterior_fetched`] |
 * | `fetch-list` | `request`, `text`, `address`, `path`, `length`, `most` | fetch a list of blocks in the same way, at this `path`, and hand what came to [`WebClient::list_fetched`]. Take in no more than `most` bytes; `length` is how many there are, if that is known |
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
 * | `download-blobs` | `peer`, `text`, `blobs`, `lengths` | fetch each of these blobs from the address `text`, a `/` and its name: [`WebClient::downloading`] as it comes and one [`WebClient::downloaded`] each, with `peer` |
 * | `leave-downloads` | `peer` | end every such fetch for `peer` that has not ended: nobody waits for it any more |
 *
 * The `text` of `node-lost` says why the connection ended:
 *
 * | `text` | Why |
 * |---|---|
 * | `disconnected` | the page reported the WebSocket closed, or opened another for the same node |
 * | `older` | the node does not speak the version the client offered. The next connection to it offers an older one, so the page connects again at once and does not count this as a failure |
 * | `silent` | a node that says something every few seconds has said nothing for 15 |
 * | `rejected: …` | the node refused the client, for the reason that follows |
 * | `bye: …` | the node ended the session, for the reason that follows |
 * | `protocol error` | the node sent something it may not |
 * | `removed` | the node is off the world's list ([`WebClient::set_world`]) and nothing is left that needs it. The page does not connect to it again unless it comes back on the list |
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
 * the peer and bytes, and `relay-voice` with one message of the voice channel, which came on relay
 * control behind `mv_proto::RELAY_VOICE` and is handed over without it (see [`WebClient::relay_voice`]). The transport chooses when to open the logical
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
 *   `mv_proto::BlockBounds`, `not-owner` when no node arbitrates the district of the box (the
 *   world's list of nodes is not set) or every node asked says that it does not, `identity-hosting`
 *   when another device of the same identity holds a block at one of the two nodes, and `taken` when
 *   the box overlaps a block of another peer there or comes too near one. The first two can come from
 *   the client itself, at once and without a node being asked. After it the client hosts the block as
 *   it was before a change that failed, or nothing: [`WebClient::hosting`] says which. It can also
 *   come for a block that is live, with `identity-hosting` or `taken`: the first node was away, and
 *   for half a minute since it is back somebody else has been in the way there.
 * * `block-suspended` comes when the connection to the last node that held the claim ends. The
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
     * The `https://` address of the cache to ask in place of the node, for the same three, if there is one to ask. A
     * node named it, and the client has looked at no more than its form.
     * @returns {string | undefined}
     */
    get address() {
        const ret = wasm.output_address(this.__wbg_ptr);
        let v1;
        if (ret[0] !== 0) {
            v1 = getStringFromWasm0(ret[0], ret[1]);
            wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        }
        return v1;
    }
    /**
     * The names in hex of the blobs, for `recall-blobs`, `keep-blob`, `used-blob`, `drop-blob` and
     * `download-blobs`, and of the file for `fetch-avatar`. All but the first and `download-blobs` have one.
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
     * The bytes to send or hand over. For `peer-program` and `peer-section` they are the
     * payload or the section alone, with nothing of the message that carried it.
     * @returns {Uint8Array}
     */
    get bytes() {
        const ret = wasm.output_bytes(this.__wbg_ptr);
        return ret;
    }
    /**
     * The cell a friend is in, for `friend-seen`: its x and its z, in cells of `mv_proto::CELL_SIZE_M` metres.
     * For `fetch-skyline` it is the tile to fetch, its x and its z, in tiles of 4 × 4 districts.
     * @returns {Int32Array | undefined}
     */
    get cell() {
        const ret = wasm.output_cell(this.__wbg_ptr);
        return ret;
    }
    /**
     * The people of a `crowd`, the nearest first, [`CROWD_NUMBERS`] numbers each: `[id, x, y, z, vx, vy, vz,
     * hue0, hue1]`. `id` is a whole number below 2^32 that names the person for as long as the same node is
     * asked; it names nobody after an empty whole crowd. Positions are in metres in the world, velocities in
     * metres a second, and the two hues bytes.
     * @returns {Float64Array | undefined}
     */
    get crowd() {
        const ret = wasm.output_crowd(this.__wbg_ptr);
        return ret;
    }
    /**
     * The tag of what the client holds of the tile, for `fetch-skyline`: the value to send as
     * `If-None-Match`, quotes and all. Empty when it holds nothing of it yet.
     * @returns {string}
     */
    get etag() {
        let deferred1_0;
        let deferred1_1;
        try {
            const ret = wasm.output_etag(this.__wbg_ptr);
            deferred1_0 = ret[0];
            deferred1_1 = ret[1];
            return getStringFromWasm0(ret[0], ret[1]);
        } finally {
            wasm.__wbindgen_free(deferred1_0, deferred1_1, 1);
        }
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
     * How many bytes the list has, for `fetch-list`, if that is known, and the exterior, for `far-block`.
     * @returns {number | undefined}
     */
    get length() {
        const ret = wasm.output_length(this.__wbg_ptr);
        return ret === Number.MAX_SAFE_INTEGER ? undefined : ret;
    }
    /**
     * How many bytes each of the `blobs` has, for `download-blobs` and `fetch-avatar`.
     * @returns {Uint32Array}
     */
    get lengths() {
        const ret = wasm.output_lengths(this.__wbg_ptr);
        var v1 = getArrayU32FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
        return v1;
    }
    /**
     * The most bytes there may be, for `fetch-list`.
     * @returns {number}
     */
    get most() {
        const ret = wasm.output_most(this.__wbg_ptr);
        return ret >>> 0;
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
     * The path to fetch, for `fetch-list`: on a node, and below the address of a cache.
     * @returns {string}
     */
    get path() {
        let deferred1_0;
        let deferred1_1;
        try {
            const ret = wasm.output_path(this.__wbg_ptr);
            deferred1_0 = ret[0];
            deferred1_1 = ret[1];
            return getStringFromWasm0(ret[0], ret[1]);
        } finally {
            wasm.__wbindgen_free(deferred1_0, deferred1_1, 1);
        }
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
     * How many people are inside the block, for `people-inside`.
     * @returns {number}
     */
    get people() {
        const ret = wasm.output_people(this.__wbg_ptr);
        return ret;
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
     * The number of the fetch, for `fetch-avatar`, `fetch-exterior` and `fetch-list`, to answer with. Each of the three
     * counts its own.
     * @returns {number}
     */
    get request() {
        const ret = wasm.output_request(this.__wbg_ptr);
        return ret >>> 0;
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
    /**
     * Whether the people of a `crowd` are everybody, and whoever is not among them is gone.
     * @returns {boolean}
     */
    get whole() {
        const ret = wasm.output_whole(this.__wbg_ptr);
        return ret !== 0;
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
     * What came of the fetch with this number, as a `fetch-avatar` asked: the answer's status and its body, or a
     * status of 0 and no body if there was no answer or it took too long. Returns whether the body is the file, by its
     * length and hash: then it is the page's to keep. Every answer is handed back, also one for a file nobody wants
     * any more. See `Client::avatar_fetched` in `mv-client-core`.
     * @param {number} request
     * @param {number} status
     * @param {Uint8Array | number[]} body
     * @param {number} now_ms
     * @returns {boolean}
     */
    avatar_fetched(request, status, body, now_ms) {
        const val2 = +request;
        const val3 = +status;
        const val4 = +now_ms;
        const ptr0 = passArray8ToWasm0(body, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.webclient_avatar_fetched(this.__wbg_ptr, val2, val3, ptr0, len0, val4);
        return ret !== 0;
    }
    /**
     * The numbers of the nodes that say they have the file of the page's person now.
     * @returns {Uint16Array}
     */
    avatar_holders() {
        const ret = wasm.webclient_avatar_holders(this.__wbg_ptr);
        var v1 = getArrayU16FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 2, 2);
        return v1;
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
     * host serves at once: no node admits anybody beyond it.
     *
     * The client keeps the claim standing from then on (see *Hosting* in the crate docs, and
     * `Client::claim` in `mv-client-core` for the rules). It goes to the two nodes that arbitrate
     * the district of the box, one after the other and to each when the client is signed in to it, so the
     * world's list of nodes must be set ([`WebClient::set_world`]). Poll the outputs
     * afterwards: `block-live` or `block-refused` says how it went, at once for a box the
     * client itself refuses, and for any other when both have answered or one is passed over.
     *
     * Claiming the box the client hosts with another `max_visitors` changes the cap, and
     * claiming exactly what it hosts already asks nothing and reports nothing, unless it was never
     * reported live. A change that either node refuses leaves the block as it was.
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
     * A standalone host and its visitor must link directly, even on retries.
     * @param {string} peer
     * @returns {boolean}
     */
    direct_only(peer) {
        const ptr0 = passStringToWasm0(peer, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.webclient_direct_only(this.__wbg_ptr, ptr0, len0);
        return ret !== 0;
    }
    /**
     * What came of a blob that a `download-blobs` output named: its bytes, or nothing if it could not be fetched,
     * which ends the other downloads from that host too. The bytes are checked like those a peer sends, so the
     * page need not check them. Poll the outputs afterwards.
     * @param {string} peer
     * @param {string} blob
     * @param {Uint8Array | number[] | null | undefined} bytes
     * @param {number} now_ms
     */
    downloaded(peer, blob, bytes, now_ms) {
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
        wasm.webclient_downloaded(this.__wbg_ptr, ptr0, len0, ptr1, len1, ptr2, len2, val4);
    }
    /**
     * The page has `bytes` bytes so far of a blob that a `download-blobs` output named, with its `peer` and the
     * blob's name in hex. Poll the outputs afterwards.
     * @param {string} peer
     * @param {string} blob
     * @param {number} bytes
     * @param {number} now_ms
     */
    downloading(peer, blob, bytes, now_ms) {
        const val3 = +bytes;
        const val4 = +now_ms;
        let ptr0, len0, ptr1, len1;
        try {
            ptr0 = passStringToWasm0(peer, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            len0 = WASM_VECTOR_LEN;
            ptr1 = passStringToWasm0(blob, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            len1 = WASM_VECTOR_LEN;
        } catch (e) {
            if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 1, 1); }
            if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 1, 1); }
            throw e;
        }
        wasm.webclient_downloading(this.__wbg_ptr, ptr0, len0, ptr1, len1, val3, val4);
    }
    /**
     * What came of the fetch with this number, as a `fetch-exterior` asked: the answer's status and its body, or a
     * status of 0 and no body if there was no answer. If it is the drawing an `exterior` output follows, and else
     * another place is asked. Every answer is handed back. See `Client::exterior_fetched` in `mv-client-core`.
     * @param {number} request
     * @param {number} status
     * @param {Uint8Array | number[]} body
     * @param {number} now_ms
     */
    exterior_fetched(request, status, body, now_ms) {
        const val2 = +request;
        const val3 = +status;
        const val4 = +now_ms;
        const ptr0 = passArray8ToWasm0(body, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        wasm.webclient_exterior_fetched(this.__wbg_ptr, val2, val3, ptr0, len0, val4);
    }
    /**
     * Nobody needs the avatar file with this name in hex any more. The page may end what it is fetching of it.
     * @param {string} name
     * @param {number} now_ms
     */
    forget_avatar(name, now_ms) {
        const val2 = +now_ms;
        const ptr0 = passStringToWasm0(name, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        wasm.webclient_forget_avatar(this.__wbg_ptr, ptr0, len0, val2);
    }
    /**
     * The block the client hosts or is asking for, as nine whole numbers: the six of
     * [`Output::bounds`] (the lowest corner's x and z, the size along x and along z, the
     * height, and the most visitors), then three that are each 1 or 0, the last also -1.
     *
     * The seventh is 1 if the block is live: exactly this claim is settled and a node holds it now.
     * While it is 0 the client is waiting, for a node that arbitrates the box to be reachable or for
     * an answer. The eighth is 1 if the block is live and the first of the two nodes holds it. While
     * it is 0 and the seventh is 1, only the second does: the first is away, or somebody else is in
     * the way there, and peers that are not signed in to the second do not see the block. The ninth is 1 if
     * the block is live and the second of the two holds it, and -1 if there is no second, in a world of one
     * node. While it is 0 and the eighth is 1, the block is lost with the first. No output tells of a change of
     * the eighth or the ninth.
     *
     * Nothing if the client claims nothing: [`WebClient::claim`] was never called, the claim
     * was released, or it was refused. After a refusal of a change it is the block as it was. See `Client::hosting` in `mv-client-core`.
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
     * held, and the client claims it again by itself if it is signed in to one of its nodes again.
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
     * What came of the fetch with this number, as a `fetch-list` asked: the answer's status and its body, or a status of
     * 0 and no body if there was no answer. Every answer is handed back. See `Client::list_fetched` in `mv-client-core`.
     * @param {number} request
     * @param {number} status
     * @param {Uint8Array | number[]} body
     * @param {number} now_ms
     */
    list_fetched(request, status, body, now_ms) {
        const val2 = +request;
        const val3 = +status;
        const val4 = +now_ms;
        const ptr0 = passArray8ToWasm0(body, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        wasm.webclient_list_fetched(this.__wbg_ptr, val2, val3, ptr0, len0, val4);
    }
    /**
     * Check compressed data recalled from the browser's store.
     * @param {string} name
     * @param {Uint8Array | number[]} bytes
     * @returns {boolean}
     */
    static matches_exterior(name, bytes) {
        let ptr0, len0, ptr1, len1;
        try {
            ptr0 = passStringToWasm0(name, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            len0 = WASM_VECTOR_LEN;
            ptr1 = passArray8ToWasm0(bytes, wasm.__wbindgen_malloc);
            len1 = WASM_VECTOR_LEN;
        } catch (e) {
            if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 1, 1); }
            if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 1, 1); }
            throw e;
        }
        const ret = wasm.webclient_matches_exterior(ptr0, len0, ptr1, len1);
        return ret !== 0;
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
     * The version of the protocol the client speaks with node `node` (`mv_proto::NODE_VERSION`), while
     * it is signed in there.
     * @param {number} node
     * @returns {number | undefined}
     */
    node_version(node) {
        const ret = wasm.webclient_node_version(this.__wbg_ptr, node);
        return ret === 0xFFFFFF ? undefined : ret;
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
     * The version this client speaks with `peer` (`mv_proto::PEER_VERSION`), the lower of the two newest by the node
     * that says the least, while a node introduces it. See `Client::agreed_version` in `mv-client-core`.
     * @param {string} peer
     * @returns {number | undefined}
     */
    peer_version(peer) {
        const ptr0 = passStringToWasm0(peer, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.webclient_peer_version(this.__wbg_ptr, ptr0, len0);
        return ret === 0xFFFFFF ? undefined : ret;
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
     * Whether voice may go on relay control to `peer` ([`WebClient::relay_voice`]): a node introduces it, and so
     * the two have agreed on a version ([`WebClient::peer_version`]).
     * @param {string} peer
     * @returns {boolean}
     */
    relay_carries_voice(peer) {
        const ptr0 = passStringToWasm0(peer, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.webclient_relay_carries_voice(this.__wbg_ptr, ptr0, len0);
        return ret !== 0;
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
     * Live introducing nodes in deterministic order, preferring a verified incoming request. A node that
     * is off the world's list is among them only for such a request.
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
     * Seals one message of the voice channel on relay control: [`mv_proto::RELAY_VOICE`] and then the
     * message. False, and nothing sent, while no relay to `peer` is open, or while no node introduces it
     * ([`WebClient::relay_carries_voice`]).
     * @param {string} peer
     * @param {Uint8Array | number[]} bytes
     * @param {number} now_ms
     * @returns {boolean}
     */
    relay_voice(peer, bytes, now_ms) {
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
        const ret = wasm.webclient_relay_voice(this.__wbg_ptr, ptr0, len0, ptr1, len1, val3);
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
     * Request an exterior that a `facade` or a `far-block` named, after a local cache miss.
     * @param {number} x
     * @param {number} z
     * @param {string} name
     * @param {boolean} retry
     * @param {number} now_ms
     */
    request_exterior(x, z, name, retry, now_ms) {
        const val2 = +x;
        const val3 = +z;
        const val4 = +retry;
        const val5 = +now_ms;
        const ptr0 = passStringToWasm0(name, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        wasm.webclient_request_exterior(this.__wbg_ptr, val2, val3, ptr0, len0, val4, val5);
    }
    /**
     * Writes something to everybody who sees the same room as the person. Returns `sent`, or why nothing
     * was: `too-fast` or `bad-length`, which is none or more than `mv_proto::MAX_SAY_LEN` bytes of UTF-8,
     * 1,000. Poll the outputs afterwards.
     * @param {string} text
     * @param {number} now_ms
     * @returns {string}
     */
    say(text, now_ms) {
        let deferred3_0;
        let deferred3_1;
        try {
            const val2 = +now_ms;
            const ptr0 = passStringToWasm0(text, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            const len0 = WASM_VECTOR_LEN;
            const ret = wasm.webclient_say(this.__wbg_ptr, ptr0, len0, val2);
            deferred3_0 = ret[0];
            deferred3_1 = ret[1];
            return getStringFromWasm0(ret[0], ret[1]);
        } finally {
            wasm.__wbindgen_free(deferred3_0, deferred3_1, 1);
        }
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
     * The bytes of a blob the scene in force for the block the client hosts lists, by its name in hex: what a
     * standalone host may serve over HTTPS too. Nothing for any other name, also one an earlier scene listed.
     * @param {string} hash
     * @returns {Uint8Array | undefined}
     */
    served_blob(hash) {
        const ptr0 = passStringToWasm0(hash, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.webclient_served_blob(this.__wbg_ptr, ptr0, len0);
        return ret;
    }
    /**
     * Who the person says they are, from now on: bytes for the page at the other end of every link, which
     * the client does not read, or none to take it back. Returns whether they were taken: they are not if
     * there are more than `mv_proto::MAX_ABOUT_LEN` of them, 2,048. Poll the outputs afterwards.
     * @param {Uint8Array | number[]} statement
     * @param {number} now_ms
     * @returns {boolean}
     */
    set_about(statement, now_ms) {
        const val2 = +now_ms;
        const ptr0 = passArray8ToWasm0(statement, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.webclient_set_about(this.__wbg_ptr, ptr0, len0, val2);
        return ret !== 0;
    }
    /**
     * The avatar file of the page's person from now on, or none any more. Returns its name in hex, or `None` for bytes
     * that no node would hold, which count as none: there may be 1 to `mv_proto::MAX_AVATAR_LEN` of them, 262,144.
     * The client keeps them, and sends them to the two nodes that hold the file for others. See `Client::set_avatar`
     * in `mv-client-core`. Poll the outputs afterwards.
     * @param {Uint8Array | number[] | null | undefined} bytes
     * @param {number} now_ms
     * @returns {string | undefined}
     */
    set_avatar(bytes, now_ms) {
        const val2 = +now_ms;
        var ptr0 = isLikeNone(bytes) ? 0 : passArray8ToWasm0(bytes, wasm.__wbindgen_malloc);
        var len0 = WASM_VECTOR_LEN;
        const ret = wasm.webclient_set_avatar(this.__wbg_ptr, ptr0, len0, val2);
        let v3;
        if (ret[0] !== 0) {
            v3 = getStringFromWasm0(ret[0], ret[1]);
            wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        }
        return v3;
    }
    /**
     * Plays an animation, or stops it with zero.
     * @param {number} id
     * @param {Uint8Array | number[]} clip
     * @param {number} now_ms
     * @returns {boolean}
     */
    set_emote(id, clip, now_ms) {
        const val2 = +id;
        const val3 = +now_ms;
        const ptr0 = passArray8ToWasm0(clip, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.webclient_set_emote(this.__wbg_ptr, val2, ptr0, len0, val3);
        return ret !== 0;
    }
    /**
     * A checked preview with an optional compressed close drawing.
     * @param {Uint8Array | number[]} parts
     * @param {Uint8Array | number[]} bytes
     * @param {number} now_ms
     */
    set_exterior(parts, bytes, now_ms) {
        const val3 = +now_ms;
        let ptr0, len0, ptr1, len1;
        try {
            ptr0 = passArray8ToWasm0(parts, wasm.__wbindgen_malloc);
            len0 = WASM_VECTOR_LEN;
            ptr1 = passArray8ToWasm0(bytes, wasm.__wbindgen_malloc);
            len1 = WASM_VECTOR_LEN;
        } catch (e) {
            if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 1, 1); }
            if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 1, 1); }
            throw e;
        }
        wasm.webclient_set_exterior(this.__wbg_ptr, ptr0, len0, ptr1, len1, val3);
    }
    /**
     * Cache a checked host preview and publish it on the live claim.
     * @param {Uint8Array | number[]} parts
     * @param {number} now_ms
     */
    set_facade(parts, now_ms) {
        const val2 = +now_ms;
        const ptr0 = passArray8ToWasm0(parts, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        wasm.webclient_set_facade(this.__wbg_ptr, ptr0, len0, val2);
    }
    /**
     * The blobs of the block this standalone host serves can be had over HTTPS at `address` too, a `/` and the
     * blob's name in hex behind it, or no longer if it is left out. Visitors are told with the next scene they
     * are named (`mv_proto::PeerReliable::Files`). Whether it was taken: a tab's client and an address
     * longer than `mv_proto::MAX_FILES_ADDRESS_LEN` are refused.
     * @param {string | null} [address]
     * @returns {boolean}
     */
    set_files_address(address) {
        var ptr0 = isLikeNone(address) ? 0 : passStringToWasm0(address, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        var len0 = WASM_VECTOR_LEN;
        const ret = wasm.webclient_set_files_address(this.__wbg_ptr, ptr0, len0);
        return ret !== 0;
    }
    /**
     * Whom the person follows from now on, by their identities in hex, which is also who may find them:
     * `friend-seen` tells where somebody is when both follow each other. A string that is no identity is
     * left out. Poll the outputs afterwards.
     * @param {string[]} people
     * @param {number} now_ms
     */
    set_following(people, now_ms) {
        const val2 = +now_ms;
        const ptr0 = passArrayJsValueToWasm0(people, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        wasm.webclient_set_following(this.__wbg_ptr, ptr0, len0, val2);
    }
    /**
     * What the person sees from now on: the inside of the block this peer hosts, by its key in hex, or the
     * street if it is left out or no key. A tab begins with the street. Only those who see the same are
     * introduced to each other (`mv_proto::Rooms`), so the page says it as the picture changes and not as
     * the person comes to stand in a box. For a moment after it, and at the door, the client is in both rooms by itself.
     * @param {string | null | undefined} host
     * @param {number} now_ms
     */
    set_inside(host, now_ms) {
        const val2 = +now_ms;
        var ptr0 = isLikeNone(host) ? 0 : passStringToWasm0(host, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        var len0 = WASM_VECTOR_LEN;
        wasm.webclient_set_inside(this.__wbg_ptr, ptr0, len0, val2);
    }
    /**
     * The file of this kind, `mount` or `avatar`, that whoever is joined with this client can have of its person from
     * now on, in place of the one of its kind before, or none (see *A person's files* in the crate docs). Returns its
     * name in hex, or nothing if there is none, it is too long for its kind or the kind is none. Call it before the
     * statement that names it. Poll the outputs afterwards.
     * @param {string} kind
     * @param {Uint8Array | number[] | null | undefined} file
     * @param {number} now_ms
     * @returns {string | undefined}
     */
    set_person_file(kind, file, now_ms) {
        const val3 = +now_ms;
        let ptr0, len0, ptr1, len1;
        try {
            ptr0 = passStringToWasm0(kind, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            len0 = WASM_VECTOR_LEN;
            ptr1 = isLikeNone(file) ? 0 : passArray8ToWasm0(file, wasm.__wbindgen_malloc);
            len1 = WASM_VECTOR_LEN;
        } catch (e) {
            if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 1, 1); }
            if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 1, 1); }
            throw e;
        }
        const ret = wasm.webclient_set_person_file(this.__wbg_ptr, ptr0, len0, ptr1, len1, val3);
        let v4;
        if (ret[0] !== 0) {
            v4 = getStringFromWasm0(ret[0], ret[1]);
            wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        }
        return v4;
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
     * This is a player's page. Include its signed statement in activity only by choice.
     * @param {boolean} share
     * @param {number} now_ms
     */
    set_presence(share, now_ms) {
        wasm.webclient_set_presence(this.__wbg_ptr, share, now_ms);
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
     * What goes behind the avatar's pose from now on, and to whom: the bytes of a block's
     * program, which the client does not read, and the peers it goes to by their keys in hex.
     *
     * Every pose to one of them carries these same bytes until the next call, which replaces
     * both. No bytes, or no peers, is no section. A string that is no key names nobody. Whoever
     * is named is sent it, so the page names those that are in the block and no other.
     *
     * `rests` says that they say what those of the call before did: then they go out once a second while
     * the avatar stands still, as the pose does, and without it as often as while it moves.
     *
     * Returns whether the bytes were taken. They are not if there are more than
     * `mv_proto::MAX_SECTION_LEN` of them, 888, and there is no section then. Poll the outputs
     * afterwards: a host's section that comes or goes for a visitor changes how often that one
     * is sent poses, which is told with a pose. See `Client::set_section` in `mv-client-core`.
     * @param {Uint8Array | number[]} bytes
     * @param {string[]} to
     * @param {boolean} rests
     * @param {number} now_ms
     * @returns {boolean}
     */
    set_section(bytes, to, rests, now_ms) {
        const val3 = +rests;
        const val4 = +now_ms;
        let ptr0, len0, ptr1, len1;
        try {
            ptr0 = passArray8ToWasm0(bytes, wasm.__wbindgen_malloc);
            len0 = WASM_VECTOR_LEN;
            ptr1 = passArrayJsValueToWasm0(to, wasm.__wbindgen_malloc);
            len1 = WASM_VECTOR_LEN;
        } catch (e) {
            if (ptr1) { wasm.__externref_drop_slice(ptr1, len1); wasm.__wbindgen_free(ptr1, len1 * 4, 4); }
            if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 1, 1); }
            throw e;
        }
        const ret = wasm.webclient_set_section(this.__wbg_ptr, ptr0, len0, ptr1, len1, val3, val4);
        return ret !== 0;
    }
    /**
     * The world: its list of nodes, each by its id in hex, the one list everybody in the world
     * shares, and the areas it hands to some of them. An empty list means it is not known.
     *
     * The areas cross in four lists, each in the order of the world's file:
     *
     * * `area_numbers`: 7 for each area, `[x0, z0, x1, z1, margin, gap, maxSide]`: the districts of its
     *   two corners, both in it, and its rules in whole metres.
     * * `area_names`: one for each area.
     * * `area_nodes`: the ids in hex of the nodes of every area, the first area's first.
     * * `area_node_counts`: how many of those are each area's.
     *
     * No areas at all is a world as it was before there were any. A world that is not allowed fails, with
     * the text of [`world_error`], and the client keeps the world it had.
     *
     * With a list set, a block listed by a node that is neither of the two that arbitrate the district of its
     * box is dropped; with none, every block a node lists is taken (see the crate docs, and
     * `Client::set_world` in `mv-client-core`). This applies at once to what the nodes have
     * listed already, so poll the outputs afterwards. A visit can end by it, which is why it is
     * given the time like every other call.
     *
     * The list may change while the client runs (see *The world's list of nodes* in the crate docs). The
     * same list again, in whatever order, changes nothing.
     * @param {string[]} node_ids
     * @param {Int32Array | number[]} area_numbers
     * @param {string[]} area_names
     * @param {string[]} area_nodes
     * @param {Uint32Array | number[]} area_node_counts
     * @param {number} now_ms
     */
    set_world(node_ids, area_numbers, area_names, area_nodes, area_node_counts, now_ms) {
        const val6 = +now_ms;
        let ptr0, len0, ptr1, len1, ptr2, len2, ptr3, len3, ptr4, len4;
        try {
            ptr0 = passArrayJsValueToWasm0(node_ids, wasm.__wbindgen_malloc);
            len0 = WASM_VECTOR_LEN;
            ptr1 = passArray32ToWasm0(area_numbers, wasm.__wbindgen_malloc);
            len1 = WASM_VECTOR_LEN;
            ptr2 = passArrayJsValueToWasm0(area_names, wasm.__wbindgen_malloc);
            len2 = WASM_VECTOR_LEN;
            ptr3 = passArrayJsValueToWasm0(area_nodes, wasm.__wbindgen_malloc);
            len3 = WASM_VECTOR_LEN;
            ptr4 = passArray32ToWasm0(area_node_counts, wasm.__wbindgen_malloc);
            len4 = WASM_VECTOR_LEN;
        } catch (e) {
            if (ptr4) { wasm.__wbindgen_free(ptr4, len4 * 4, 4); }
            if (ptr3) { wasm.__externref_drop_slice(ptr3, len3); wasm.__wbindgen_free(ptr3, len3 * 4, 4); }
            if (ptr2) { wasm.__externref_drop_slice(ptr2, len2); wasm.__wbindgen_free(ptr2, len2 * 4, 4); }
            if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 4, 4); }
            if (ptr0) { wasm.__externref_drop_slice(ptr0, len0); wasm.__wbindgen_free(ptr0, len0 * 4, 4); }
            throw e;
        }
        const ret = wasm.webclient_set_world(this.__wbg_ptr, ptr0, len0, ptr1, len1, ptr2, len2, ptr3, len3, ptr4, len4, val6);
        if (ret[1]) {
            throw takeFromExternrefTable0(ret[0]);
        }
    }
    /**
     * The page could not fetch the tile `(x, z)` from the node whose id in hex is `node_id`: the request failed or
     * timed out. The client asks again later, with growing pauses. See `Client::skyline_fetch_failed` in
     * `mv-client-core`.
     * @param {string} node_id
     * @param {number} x
     * @param {number} z
     * @param {number} now_ms
     */
    skyline_fetch_failed(node_id, x, z, now_ms) {
        const val2 = +x;
        const val3 = +z;
        const val4 = +now_ms;
        const ptr0 = passStringToWasm0(node_id, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.webclient_skyline_fetch_failed(this.__wbg_ptr, ptr0, len0, val2, val3, val4);
        if (ret[1]) {
            throw takeFromExternrefTable0(ret[0]);
        }
    }
    /**
     * The page fetched the tile `(x, z)` from the node whose id in hex is `node_id`, as a `fetch-skyline` asked:
     * the answer's status, its `ETag` header (`None`, or an empty text, for none) and its body. A `200` whose
     * body is no tile, and any status but `200` and `304`, count as a failure. Every answer is handed back,
     * also one for a node or tile the client no longer wants, which it ignores. It fails only for a `node_id`
     * that is not 64 hex digits. See `Client::skyline_fetched` in `mv-client-core`.
     * @param {string} node_id
     * @param {number} x
     * @param {number} z
     * @param {number} status
     * @param {string | null | undefined} etag
     * @param {Uint8Array | number[]} body
     * @param {number} now_ms
     */
    skyline_fetched(node_id, x, z, status, etag, body, now_ms) {
        const val4 = +x;
        const val5 = +z;
        const val6 = +status;
        const val7 = +now_ms;
        let ptr0, len0, ptr1, len1, ptr2, len2;
        try {
            ptr0 = passStringToWasm0(node_id, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            len0 = WASM_VECTOR_LEN;
            ptr1 = isLikeNone(etag) ? 0 : passStringToWasm0(etag, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            len1 = WASM_VECTOR_LEN;
            ptr2 = passArray8ToWasm0(body, wasm.__wbindgen_malloc);
            len2 = WASM_VECTOR_LEN;
        } catch (e) {
            if (ptr2) { wasm.__wbindgen_free(ptr2, len2 * 1, 1); }
            if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 1, 1); }
            if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 1, 1); }
            throw e;
        }
        const ret = wasm.webclient_skyline_fetched(this.__wbg_ptr, ptr0, len0, val4, val5, val6, ptr1, len1, ptr2, len2, val7);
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
     * | `asking` | the client has asked and no node has admitted it yet |
     * | `visiting` | the client is a visitor |
     * | `full`, `too-many`, `no-block`, `incompatible` | every node that was asked refused, for the reason the `text` of `visit-refused` gives the same way; the client asks again by itself |
     * | `waiting` | nothing is asked now and the client asks again by itself: the node ended the visit, or the client asked it for this host too recently |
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
     * The page wants the avatar file with this name in hex and this length, and has no copy: `fetch-avatar` outputs
     * follow until [`WebClient::avatar_fetched`] has said that it came, or [`WebClient::forget_avatar`] that it is not
     * wanted any more. Returns whether there can be such a file. Wanting it twice changes nothing.
     * @param {string} name
     * @param {number} length
     * @param {number} now_ms
     * @returns {boolean}
     */
    want_avatar(name, length, now_ms) {
        const val2 = +length;
        const val3 = +now_ms;
        const ptr0 = passStringToWasm0(name, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.webclient_want_avatar(this.__wbg_ptr, ptr0, len0, val2, val3);
        return ret !== 0;
    }
    /**
     * The file of this kind, `mount` or `avatar`, with this name in hex and this length is wanted of the person at
     * `peer` from now on, in place of the one of its kind before, or none. One `person-file` or `person-file-missed`
     * follows, unless another is wanted before or the peer leaves. Nothing follows for a peer that is not joined, a
     * name that is none or a length no file of the kind has. Poll the outputs afterwards.
     * @param {string} peer
     * @param {string} kind
     * @param {string | null | undefined} name
     * @param {number} len
     * @param {number} now_ms
     */
    want_person_file(peer, kind, name, len, now_ms) {
        const val4 = +len;
        const val5 = +now_ms;
        let ptr0, len0, ptr1, len1, ptr2, len2;
        try {
            ptr0 = passStringToWasm0(peer, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            len0 = WASM_VECTOR_LEN;
            ptr1 = passStringToWasm0(kind, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            len1 = WASM_VECTOR_LEN;
            ptr2 = isLikeNone(name) ? 0 : passStringToWasm0(name, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            len2 = WASM_VECTOR_LEN;
        } catch (e) {
            if (ptr2) { wasm.__wbindgen_free(ptr2, len2 * 1, 1); }
            if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 1, 1); }
            if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 1, 1); }
            throw e;
        }
        wasm.webclient_want_person_file(this.__wbg_ptr, ptr0, len0, ptr1, len1, ptr2, len2, val4, val5);
    }
    /**
     * The nodes the page is to keep connected, each by its id in hex, sorted: it connects to each that is
     * not connected, and closes the connection to one that has not been among them for 30 seconds,
     * reporting that with [`WebClient::node_disconnected`]. They change as the avatar moves, as the
     * world changes, and with the block the client hosts and those it visits, so the page asks again
     * every second or so. In a world with no areas it is every node of the list. See `Client::wanted_nodes`
     * in `mv-client-core`.
     * @returns {string[]}
     */
    wanted_nodes() {
        const ret = wasm.webclient_wanted_nodes(this.__wbg_ptr);
        var v1 = getArrayJsValueFromWasm0(ret[0], ret[1]);
        wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
        return v1;
    }
    /**
     * Be told of every block out to `metres`, of at most 8192, as `far-block` outputs; 0 stops it and takes back what was
     * told. See `Client::watch_blocks` in `mv-client-core`.
     * @param {number} metres
     * @param {number} now_ms
     */
    watch_blocks(metres, now_ms) {
        wasm.webclient_watch_blocks(this.__wbg_ptr, metres, now_ms);
    }
    /**
     * Be told of the people on the street out to `radius` metres, of at most 1000, by one node, as `crowd`
     * outputs; 0 stops it. A change of radius asks again. See `Client::watch_crowd` in `mv-client-core`.
     * @param {number} radius
     * @param {number} now_ms
     */
    watch_crowd(radius, now_ms) {
        wasm.webclient_watch_crowd(this.__wbg_ptr, radius, now_ms);
    }
    /**
     * Subscribe to static, non-interactive facade deltas.
     * @param {number} radius
     * @param {number} now_ms
     */
    watch_skyline(radius, now_ms) {
        wasm.webclient_watch_skyline(this.__wbg_ptr, radius, now_ms);
    }
    /**
     * Makes a client with these options for a device whose certificate was made elsewhere, by
     * [`certify_device`] in a page that has the person's root seed: the client acts for that
     * person without the root seed. `device_seed` is the 32 secret bytes the certified key is
     * made from, and `certificate` the certificate's bytes.
     *
     * The certificate is used as it is, so [`WebClient::certificate_expires`] is its own end and
     * the options' lifetime is not read. It fails if the certificate is not one, is not for the
     * key `device_seed` makes, or has run out at `now_ms`.
     * @param {Uint8Array | number[]} device_seed
     * @param {Uint8Array | number[]} certificate
     * @param {ClientOptions} options
     * @param {number} now_ms
     * @returns {WebClient}
     */
    static with_certificate(device_seed, certificate, options, now_ms) {
        _assertClass(options, ClientOptions);
        const val3 = +now_ms;
        let ptr0, len0, ptr1, len1;
        try {
            ptr0 = passArray8ToWasm0(device_seed, wasm.__wbindgen_malloc);
            len0 = WASM_VECTOR_LEN;
            ptr1 = passArray8ToWasm0(certificate, wasm.__wbindgen_malloc);
            len1 = WASM_VECTOR_LEN;
        } catch (e) {
            if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 1, 1); }
            if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 1, 1); }
            throw e;
        }
        const ret = wasm.webclient_with_certificate(ptr0, len0, ptr1, len1, options.__wbg_ptr, val3);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return WebClient.__wrap(ret[0]);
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
 * The name in hex of the blob with these bytes, or `None` if they are none or more than a blob may have
 * (`mv_proto::MAX_BLOB_LEN`).
 * @param {Uint8Array | number[]} bytes
 * @returns {string | undefined}
 */
export function blob_name(bytes) {
    const ptr0 = passArray8ToWasm0(bytes, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.blob_name(ptr0, len0);
    let v2;
    if (ret[0] !== 0) {
        v2 = getStringFromWasm0(ret[0], ret[1]);
        wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
    }
    return v2;
}

/**
 * The path of the blob with this name in hex on a node and below the address of a cache, `/blobs/<name>.bin`, for
 * `fetch-avatar`. `None` if the name is not 64 hex digits. See `mv_proto::blob_path`.
 * @param {string} name
 * @returns {string | undefined}
 */
export function blob_path(name) {
    const ptr0 = passStringToWasm0(name, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.blob_path(ptr0, len0);
    let v2;
    if (ret[0] !== 0) {
        v2 = getStringFromWasm0(ret[0], ret[1]);
        wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
    }
    return v2;
}

/**
 * Certifies the device key `device_seed` makes for the person `root_seed` names, until
 * `not_after_ms` (Unix milliseconds), and gives the certificate's bytes. A page that has the
 * person's root seed makes one for a host of theirs, which then acts for them with
 * [`WebClient::with_certificate`] and never holds the root seed. Both seeds are 32 secret bytes.
 * @param {Uint8Array | number[]} root_seed
 * @param {Uint8Array | number[]} device_seed
 * @param {number} not_after_ms
 * @returns {Uint8Array}
 */
export function certify_device(root_seed, device_seed, not_after_ms) {
    const val3 = +not_after_ms;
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
    const ret = wasm.certify_device(ptr0, len0, ptr1, len1, val3);
    if (ret[3]) {
        throw takeFromExternrefTable0(ret[2]);
    }
    var v4 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
    return v4;
}

/**
 * The nodes that arbitrate the district of the point `(x, z)` on the ground, in metres: the id in hex of the
 * first and, unless the world has only one node, of the second. `ids` is the world's list of nodes,
 * each by its id in hex, in any order. For an empty list it is empty. It fails if any of them is not
 * 64 hex digits.
 *
 * See `mv_proto::district_nodes`: a block is claimed at both, and where they differ the first is believed.
 * @param {string[]} ids
 * @param {number} x
 * @param {number} z
 * @returns {string[]}
 */
export function district_nodes(ids, x, z) {
    const val2 = +x;
    const val3 = +z;
    const ptr0 = passArrayJsValueToWasm0(ids, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.district_nodes(ptr0, len0, val2, val3);
    if (ret[3]) {
        throw takeFromExternrefTable0(ret[2]);
    }
    var v4 = getArrayJsValueFromWasm0(ret[0], ret[1]);
    wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
    return v4;
}

/**
 * The nodes that arbitrate the district of the point `(x, z)` on the ground, in metres, in a world with these
 * areas: as [`district_nodes`], out of the area's nodes where the district is in one, and out of those in
 * no area where it is not. The world is given as to [`WebClient::set_world`], and it fails, with the text
 * [`world_error`] gives, for a world that is not allowed.
 * @param {string[]} ids
 * @param {Int32Array | number[]} area_numbers
 * @param {string[]} area_names
 * @param {string[]} area_nodes
 * @param {Uint32Array | number[]} area_node_counts
 * @param {number} x
 * @param {number} z
 * @returns {string[]}
 */
export function district_nodes_in(ids, area_numbers, area_names, area_nodes, area_node_counts, x, z) {
    const val6 = +x;
    const val7 = +z;
    let ptr0, len0, ptr1, len1, ptr2, len2, ptr3, len3, ptr4, len4;
    try {
        ptr0 = passArrayJsValueToWasm0(ids, wasm.__wbindgen_malloc);
        len0 = WASM_VECTOR_LEN;
        ptr1 = passArray32ToWasm0(area_numbers, wasm.__wbindgen_malloc);
        len1 = WASM_VECTOR_LEN;
        ptr2 = passArrayJsValueToWasm0(area_names, wasm.__wbindgen_malloc);
        len2 = WASM_VECTOR_LEN;
        ptr3 = passArrayJsValueToWasm0(area_nodes, wasm.__wbindgen_malloc);
        len3 = WASM_VECTOR_LEN;
        ptr4 = passArray32ToWasm0(area_node_counts, wasm.__wbindgen_malloc);
        len4 = WASM_VECTOR_LEN;
    } catch (e) {
        if (ptr4) { wasm.__wbindgen_free(ptr4, len4 * 4, 4); }
        if (ptr3) { wasm.__externref_drop_slice(ptr3, len3); wasm.__wbindgen_free(ptr3, len3 * 4, 4); }
        if (ptr2) { wasm.__externref_drop_slice(ptr2, len2); wasm.__wbindgen_free(ptr2, len2 * 4, 4); }
        if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 4, 4); }
        if (ptr0) { wasm.__externref_drop_slice(ptr0, len0); wasm.__wbindgen_free(ptr0, len0 * 4, 4); }
        throw e;
    }
    const ret = wasm.district_nodes_in(ptr0, len0, ptr1, len1, ptr2, len2, ptr3, len3, ptr4, len4, val6, val7);
    if (ret[3]) {
        throw takeFromExternrefTable0(ret[2]);
    }
    var v8 = getArrayJsValueFromWasm0(ret[0], ret[1]);
    wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
    return v8;
}

/**
 * The most bytes an avatar file may have (`mv_proto::MAX_AVATAR_LEN`).
 * @returns {number}
 */
export function max_avatar_len() {
    const ret = wasm.max_avatar_len();
    return ret >>> 0;
}

/**
 * The most bytes an exterior drawing may have (`mv_proto::Facade::EXTERIOR_BYTES`).
 * @returns {number}
 */
export function max_exterior_len() {
    const ret = wasm.max_exterior_len();
    return ret >>> 0;
}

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

/**
 * The release of the world's software this client is of, such as "1.1" (`mv_proto::RELEASE`). It is no
 * protocol version.
 * @returns {string}
 */
export function release() {
    let deferred1_0;
    let deferred1_1;
    try {
        const ret = wasm.release();
        deferred1_0 = ret[0];
        deferred1_1 = ret[1];
        return getStringFromWasm0(ret[0], ret[1]);
    } finally {
        wasm.__wbindgen_free(deferred1_0, deferred1_1, 1);
    }
}

/**
 * The path of tile `(x, z)` of previews on a node, `/skyline/<x>/<z>`, for `fetch-skyline`. See
 * `mv_proto::SkylineTile`.
 * @param {number} x
 * @param {number} z
 * @returns {string}
 */
export function skyline_path(x, z) {
    let deferred1_0;
    let deferred1_1;
    try {
        const ret = wasm.skyline_path(x, z);
        deferred1_0 = ret[0];
        deferred1_1 = ret[1];
        return getStringFromWasm0(ret[0], ret[1]);
    } finally {
        wasm.__wbindgen_free(deferred1_0, deferred1_1, 1);
    }
}

/**
 * What is wrong with a world, given as to [`WebClient::set_world`], or nothing if it is allowed: the rules
 * are those of `mv_proto::World`, so that they are written once. Where the fault is in one area the text
 * begins with its name.
 * @param {string[]} node_ids
 * @param {Int32Array | number[]} area_numbers
 * @param {string[]} area_names
 * @param {string[]} area_nodes
 * @param {Uint32Array | number[]} area_node_counts
 * @returns {string | undefined}
 */
export function world_error(node_ids, area_numbers, area_names, area_nodes, area_node_counts) {
    let ptr0, len0, ptr1, len1, ptr2, len2, ptr3, len3, ptr4, len4;
    try {
        ptr0 = passArrayJsValueToWasm0(node_ids, wasm.__wbindgen_malloc);
        len0 = WASM_VECTOR_LEN;
        ptr1 = passArray32ToWasm0(area_numbers, wasm.__wbindgen_malloc);
        len1 = WASM_VECTOR_LEN;
        ptr2 = passArrayJsValueToWasm0(area_names, wasm.__wbindgen_malloc);
        len2 = WASM_VECTOR_LEN;
        ptr3 = passArrayJsValueToWasm0(area_nodes, wasm.__wbindgen_malloc);
        len3 = WASM_VECTOR_LEN;
        ptr4 = passArray32ToWasm0(area_node_counts, wasm.__wbindgen_malloc);
        len4 = WASM_VECTOR_LEN;
    } catch (e) {
        if (ptr4) { wasm.__wbindgen_free(ptr4, len4 * 4, 4); }
        if (ptr3) { wasm.__externref_drop_slice(ptr3, len3); wasm.__wbindgen_free(ptr3, len3 * 4, 4); }
        if (ptr2) { wasm.__externref_drop_slice(ptr2, len2); wasm.__wbindgen_free(ptr2, len2 * 4, 4); }
        if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 4, 4); }
        if (ptr0) { wasm.__externref_drop_slice(ptr0, len0); wasm.__wbindgen_free(ptr0, len0 * 4, 4); }
        throw e;
    }
    const ret = wasm.world_error(ptr0, len0, ptr1, len1, ptr2, len2, ptr3, len3, ptr4, len4);
    let v6;
    if (ret[0] !== 0) {
        v6 = getStringFromWasm0(ret[0], ret[1]);
        wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
    }
    return v6;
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
        __wbg_new_from_slice_aaf85a9746711968: function(arg0, arg1) {
            const ret = new Float64Array(getArrayF64FromWasm0(arg0, arg1));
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

function getArrayU32FromWasm0(ptr, len) {
    ptr = ptr >>> 0;
    return getUint32ArrayMemory0().subarray(ptr / 4, ptr / 4 + len);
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
