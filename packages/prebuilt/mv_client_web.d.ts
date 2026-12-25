/* tslint:disable */
/* eslint-disable */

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
    free(): void;
    [Symbol.dispose](): void;
    /**
     * The values of a block's host (see *Hosting* in the crate docs). It visits no block, so it
     * asks no node for a visit and fetches nothing. It holds what `mv-content` holds by itself
     * (`ContentConfig::default`), which is more than a tab does: a host is not in a tab, and
     * the scene it serves is held whatever the budgets are. It sends what it serves at the rate
     * `mv-content` sets by itself, and its certificate lasts [`HOST_CERT_LIFETIME_MS`]. No person is at it, so it
     * is never on the street (`mv_proto::Rooms`): it is introduced to who is in its block and to its visitors.
     */
    static host(): ClientOptions;
    /**
     * The values of a tab, which are those [`WebClient::new`] uses: it visits up to four blocks
     * within a metre of its avatar, holds [`SCENE_BUDGET_BYTES`] for one block and
     * [`CACHE_BUDGET_BYTES`] beyond the blocks it visits, sends [`UPLOAD_BYTES_PER_S`] of its person's files, and has
     * a certificate for one day.
     */
    constructor();
    /**
     * Options for mv-host. A browser hosting a folder uses host() instead.
     */
    static standalone(): ClientOptions;
    /**
     * How many bytes of blobs the client keeps beyond the scenes in force: its own, and those
     * of the blocks it visits (`ContentConfig::cache_budget_bytes`).
     */
    set cache_budget_bytes(value: number);
    /**
     * How long the device certificate is valid, in milliseconds counted from the time the
     * client is made at. Nodes and peers refuse the client once it has run out.
     */
    set cert_lifetime_ms(value: number);
    /**
     * Says whether the page fetches blobs over HTTPS where a host offers them (see *Content* in the crate
     * docs). A tab and a host begin with no: everything is then asked for on the links.
     */
    set downloads(value: boolean);
    /**
     * The most blocks the client visits at once, the nearest ones
     * (`ClientConfig::max_visits`). With 0 it visits none, and with more than
     * `mv_proto::MAX_VISITS` it visits that many.
     */
    set max_visits(value: number);
    /**
     * Says that the page keeps blobs for longer than it lives, and how long it may take to say
     * what it keeps before the client asks the host (`ContentConfig::recall_wait_ms`). 0, which is
     * what a tab and a host begin with, says that it keeps none: it is never asked.
     */
    set recall_wait_ms(value: number);
    /**
     * The most bytes of blobs the client holds for one block it visits
     * (`ContentConfig::scene_budget_bytes`): a scene whose blobs add up to more is refused.
     */
    set scene_budget_bytes(value: number);
    /**
     * How many bytes of blobs the client sends in a second to all the visitors of its block, or to all who fetch its
     * person's files, together (`ContentConfig::upload_bytes_per_s`). A host sets it below what its upload
     * carries, so that poses keep their share. 0 counts as 1.
     */
    set upload_bytes_per_s(value: number);
}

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
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    /**
     * The `https://` address of the cache to ask in place of the node, for the same three, if there is one to ask. A
     * node named it, and the client has looked at no more than its form.
     */
    readonly address: string | undefined;
    /**
     * The names in hex of the blobs, for `recall-blobs`, `keep-blob`, `used-blob`, `drop-blob` and
     * `download-blobs`, and of the file for `fetch-avatar`. All but the first and `download-blobs` have one.
     */
    readonly blobs: string[];
    /**
     * The block's box and visitor cap, for `block-seen`, `block-live` and `block-refused`, as
     * six whole numbers: the lowest corner's x and z, the size along x and along z, the height,
     * and the most visitors. All but the last are metres. See `mv_proto::BlockBounds`.
     *
     * For `block-seen` they describe the block a peer hosts. For `block-live` and
     * `block-refused` they are what this client claimed: the box and the cap that
     * [`WebClient::claim`] was given.
     */
    readonly bounds: Int32Array | undefined;
    /**
     * The bytes to send or hand over. For `peer-program` and `peer-section` they are the
     * payload or the section alone, with nothing of the message that carried it.
     */
    readonly bytes: Uint8Array;
    /**
     * The cell a friend is in, for `friend-seen`: its x and its z, in cells of `mv_proto::CELL_SIZE_M` metres.
     * For `fetch-skyline` it is the tile to fetch, its x and its z, in tiles of 4 × 4 districts.
     */
    readonly cell: Int32Array | undefined;
    /**
     * The people of a `crowd`, the nearest first, [`CROWD_NUMBERS`] numbers each: `[id, x, y, z, vx, vy, vz,
     * hue0, hue1]`. `id` is a whole number below 2^32 that names the person for as long as the same node is
     * asked; it names nobody after an empty whole crowd. Positions are in metres in the world, velocities in
     * metres a second, and the two hues bytes.
     */
    readonly crowd: Float64Array | undefined;
    /**
     * The tag of what the client holds of the tile, for `fetch-skyline`: the value to send as
     * `If-None-Match`, quotes and all. Empty when it holds nothing of it yet.
     */
    readonly etag: string;
    /**
     * Whether this side makes the offer, for `open-link`.
     */
    readonly initiator: boolean;
    /**
     * The interval at which the peer sends its poses while it moves, in milliseconds, for `peer-pose`.
     */
    readonly interval: number;
    /**
     * Which output this is. See the table on [`Output`].
     */
    readonly kind: string;
    /**
     * How many bytes the list has, for `fetch-list`, if that is known, and the exterior, for `far-block`.
     */
    readonly length: number | undefined;
    /**
     * How many bytes each of the `blobs` has, for `download-blobs` and `fetch-avatar`.
     */
    readonly lengths: Uint32Array;
    /**
     * The most bytes there may be, for `fetch-list`.
     */
    readonly most: number;
    /**
     * Which node connection, for the kinds about a node.
     */
    readonly node: number;
    /**
     * The path to fetch, for `fetch-list`: on a node, and below the address of a cache.
     */
    readonly path: string;
    /**
     * The peer's key in hex, for the kinds about a peer.
     */
    readonly peer: string;
    /**
     * How many people are inside the block, for `people-inside`.
     */
    readonly people: number;
    /**
     * The pose as [`POSE_FLOATS`] numbers, for `peer-pose`.
     */
    readonly pose: Float32Array | undefined;
    /**
     * How much of the scene has arrived, for `scene-progress`, as four numbers: how many of its
     * blobs are whole, how many it lists, how many of their bytes are held and checked (counting
     * the chunks of blobs that are not whole yet), and how many bytes they have together. See
     * `mv_content::Progress`.
     */
    readonly progress: Float64Array | undefined;
    /**
     * The number of the fetch, for `fetch-avatar`, `fetch-exterior` and `fetch-list`, to answer with. Each of the three
     * counts its own.
     */
    readonly request: number;
    /**
     * The reason or identity, for the kinds that carry one. See the table on [`Output`].
     */
    readonly text: string;
    /**
     * The peer's clock when it was in that pose, in milliseconds, for `peer-pose`. Only differences
     * between one peer's times mean anything.
     */
    readonly time: number;
    /**
     * Whether the people of a `crowd` are everybody, and whoever is not among them is gone.
     */
    readonly whole: boolean;
}

/**
 * A program packed for publishing: what [`pack_program`] made of its files.
 */
export class Packed {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    /**
     * For each path [`pack_program`] was given, in the order it was given them, the blob that
     * holds that file, as its place in [`Packed::blobs`] counted from 0. Two files with the
     * same bytes have the same place.
     */
    readonly blob_of: Uint16Array;
    /**
     * The name in hex of every blob the manifest lists, each once, in the manifest's order.
     */
    readonly blobs: string[];
    /**
     * The encoded manifest, the bytes `mv_proto::Manifest::encode` gives:
     * [`WebClient::set_scene`] takes them. The bytes are a copy that is the caller's own.
     */
    readonly manifest: Uint8Array;
    /**
     * The manifest's name in hex: what [`WebClient::set_scene`] returns for it, and what
     * [`Scene::manifest`] is at a visitor.
     */
    readonly name: string;
}

/**
 * What is in a block this client visits, as its host's manifest declares it
 * (`mv_proto::Manifest`): one program. [`WebClient::scene`] makes one.
 *
 * A scene says which files the program has and which blob holds each. Whether the client holds
 * a blob yet is what [`WebClient::blob`] says, and the `scene-complete` output says that it
 * holds them all.
 */
export class Scene {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    /**
     * The name in hex of every blob the scene is made of, each once, in the manifest's order.
     * Every one of them is the blob of at least one file.
     */
    readonly blobs: string[];
    /**
     * The name in hex of the blob that holds each file, one for each of [`Scene::paths`] in
     * that order. Two files with the same bytes have the same blob. [`WebClient::blob`] gives
     * the bytes of one that has arrived.
     */
    readonly file_blobs: string[];
    /**
     * The path of the file that is run. It is one of [`Scene::paths`].
     */
    readonly main: string;
    /**
     * The manifest's name in hex. Another manifest is another scene, and the same name is the
     * same program for the same box, whoever hosts it.
     */
    readonly manifest: string;
    /**
     * The path of every file of the program, in the manifest's order, which is ascending by
     * the bytes of the paths. No path is there twice.
     */
    readonly paths: string[];
    /**
     * The box the program is written for, as three whole numbers of metres: its sides along x,
     * y (up) and z. A host claims a block of exactly this box, and a page shows nothing of the
     * program while the block's box, as `block-seen` gave it, is another.
     */
    readonly size: Uint16Array;
}

/**
 * A client, in a browser tab or as the host of a block. See the crate docs for how the page
 * drives it.
 */
export class WebClient {
    free(): void;
    [Symbol.dispose](): void;
    /**
     * What came of the fetch with this number, as a `fetch-avatar` asked: the answer's status and its body, or a
     * status of 0 and no body if there was no answer or it took too long. Returns whether the body is the file, by its
     * length and hash: then it is the page's to keep. Every answer is handed back, also one for a file nobody wants
     * any more. See `Client::avatar_fetched` in `mv-client-core`.
     */
    avatar_fetched(request: number, status: number, body: Uint8Array | number[], now_ms: number): boolean;
    /**
     * The numbers of the nodes that say they have the file of the page's person now.
     */
    avatar_holders(): Uint16Array;
    /**
     * The bytes of the blob with this name in hex, if the client holds it whole and checked. A
     * blob of a scene that is known stays held for as long as the scene stands, and so does one
     * of the scene in force for the client's own block; any other may be gone at the next call.
     * The bytes are a copy that is the page's own.
     */
    blob(hash: string): Uint8Array | undefined;
    /**
     * The `bufferedAmountLowThreshold` the page gives the `blob` channel of every link. It is
     * the mark of the content machine (`ContentConfig::backlog_high_bytes`), which sends only
     * while a link's queue is at or under it: a channel with a higher threshold would say its
     * queue has run low only once, above the mark, and never again when it is under it.
     */
    static blob_low_mark(): number;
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
     */
    claim(bounds: Int32Array | number[], max_visitors: number, now_ms: number): void;
    /**
     * Takes the scene in force out: the block the client hosts has no content. Every visitor
     * whose link is joined is told so, and every request for a blob is answered that it is
     * missing: poll the outputs afterwards. A client with no scene in force is left as it is.
     */
    clear_scene(now_ms: number): void;
    /**
     * A standalone host and its visitor must link directly, even on retries.
     */
    direct_only(peer: string): boolean;
    /**
     * What came of a blob that a `download-blobs` output named: its bytes, or nothing if it could not be fetched,
     * which ends the other downloads from that host too. The bytes are checked like those a peer sends, so the
     * page need not check them. Poll the outputs afterwards.
     */
    downloaded(peer: string, blob: string, bytes: Uint8Array | number[] | null | undefined, now_ms: number): void;
    /**
     * The page has `bytes` bytes so far of a blob that a `download-blobs` output named, with its `peer` and the
     * blob's name in hex. Poll the outputs afterwards.
     */
    downloading(peer: string, blob: string, bytes: number, now_ms: number): void;
    /**
     * What came of the fetch with this number, as a `fetch-exterior` asked: the answer's status and its body, or a
     * status of 0 and no body if there was no answer. If it is the drawing an `exterior` output follows, and else
     * another place is asked. Every answer is handed back. See `Client::exterior_fetched` in `mv-client-core`.
     */
    exterior_fetched(request: number, status: number, body: Uint8Array | number[], now_ms: number): void;
    /**
     * Nobody needs the avatar file with this name in hex any more. The page may end what it is fetching of it.
     */
    forget_avatar(name: string, now_ms: number): void;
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
     */
    hosting(): Int32Array | undefined;
    /**
     * Says goodbye to every node and closes every link. Poll the outputs afterwards.
     *
     * Every visitor of the client's block is reported as having left, and no `block-suspended`
     * is: the node drops the claim with the session, [`WebClient::hosting`] shows it as not
     * held, and the client claims it again by itself if it is signed in to one of its nodes again.
     * [`WebClient::release`] before leaving gives the block up for good.
     */
    leave(now_ms: number): void;
    /**
     * One message arrived from `peer` on the `blob` channel.
     *
     * Until the peer's valid `Hello` has arrived it is ignored, like everything else from that
     * peer (see `mv_proto::PeerBlob`): the content machine reads nothing from a peer it was not
     * told has joined, and it is told when the client says so. After that it decodes and checks
     * the message. One that breaks the rules of the channel closes the link: the outputs are
     * then `close-link` and `peer-left`, as for any other protocol error.
     */
    link_blob(peer: string, bytes: Uint8Array | number[], now_ms: number): void;
    /**
     * The `blob` channel to `peer` holds `queued` bytes that it has not sent yet: its
     * `bufferedAmount`. The page reports it after it has sent the `send-blob` outputs it polled
     * for that peer, and whenever the channel says its queue has run low. Poll the outputs
     * afterwards: the report may be what lets the client send more.
     *
     * See *Content* in the crate docs, and *Back-pressure* in the `mv-content` docs.
     */
    link_blob_queued(peer: string, queued: number, now_ms: number): void;
    /**
     * The WebRTC connection to `peer` closed or failed.
     */
    link_closed(peer: string, now_ms: number): void;
    /**
     * Bytes arrived from `peer` on the `pose` channel.
     */
    link_datagram(peer: string, bytes: Uint8Array | number[], now_ms: number): void;
    /**
     * All three channels to `peer` are open: `ctl`, `pose` and `blob`.
     */
    link_opened(peer: string, now_ms: number): void;
    /**
     * Bytes arrived from `peer` on the `ctl` channel.
     */
    link_reliable(peer: string, bytes: Uint8Array | number[], now_ms: number): void;
    /**
     * The WebRTC connection to `peer` produced a signalling payload that must reach it.
     */
    link_signal(peer: string, payload: Uint8Array | number[], now_ms: number): void;
    /**
     * What came of the fetch with this number, as a `fetch-list` asked: the answer's status and its body, or a status of
     * 0 and no body if there was no answer. Every answer is handed back. See `Client::list_fetched` in `mv-client-core`.
     */
    list_fetched(request: number, status: number, body: Uint8Array | number[], now_ms: number): void;
    /**
     * Check compressed data recalled from the browser's store.
     */
    static matches_exterior(name: string, bytes: Uint8Array | number[]): boolean;
    /**
     * Makes a tab's client for the identity `root_seed` names, on a device key made from
     * `device_seed`. Both are 32 secret random bytes. The same root seed is always the same
     * person; each tab should use its own device seed.
     *
     * It is [`WebClient::with_options`] with the values of [`ClientOptions::new`].
     */
    constructor(root_seed: Uint8Array | number[], device_seed: Uint8Array | number[], now_ms: number);
    /**
     * When `tick` next has work to do, if ever: the earlier of the two state machines' times.
     */
    next_deadline(): number | undefined;
    /**
     * The WebSocket to node `node` opened. `node_id` is the id that node is known by, in hex.
     */
    node_connected(node: number, node_id: string, now_ms: number): void;
    /**
     * The WebSocket to node `node` closed.
     */
    node_disconnected(node: number, now_ms: number): void;
    /**
     * A binary frame arrived from node `node`.
     */
    node_frame(node: number, bytes: Uint8Array | number[], now_ms: number): void;
    /**
     * The version of the protocol the client speaks with node `node` (`mv_proto::NODE_VERSION`), while
     * it is signed in there.
     */
    node_version(node: number): number | undefined;
    /**
     * The name in hex of the manifest of the scene in force for the block the client hosts:
     * what the latest [`WebClient::set_scene`] that succeeded returned, until
     * [`WebClient::clear_scene`]. Nothing if no scene is in force.
     */
    own_scene(): string | undefined;
    /**
     * The version this client speaks with `peer` (`mv_proto::PEER_VERSION`), the lower of the two newest by the node
     * that says the least, while a node introduces it. See `Client::agreed_version` in `mv-client-core`.
     */
    peer_version(peer: string): number | undefined;
    /**
     * The next thing for the page to do, or nothing.
     */
    poll(): Output | undefined;
    /**
     * What the page keeps of a blob that a `recall-blobs` output named, for the owner that output
     * named: the blob's bytes, or nothing. `peer` is the output's and `blob` the blob's name in hex.
     * The bytes are checked like those a peer sends, so the page need not have checked them; ones that
     * are not the blob are followed by a `drop-blob`. It may be called as the output is polled.
     * Poll the outputs afterwards.
     */
    recalled(peer: string, blob: string, bytes: Uint8Array | number[] | null | undefined, now_ms: number): void;
    /**
     * Whether voice may go on relay control to `peer` ([`WebClient::relay_voice`]): a node introduces it, and so
     * the two have agreed on a version ([`WebClient::peer_version`]).
     */
    relay_carries_voice(peer: string): boolean;
    /**
     * Forget this attempt and its keys.
     */
    relay_close(peer: string, now_ms: number): void;
    /**
     * The remote peer may have opened its relay already.
     */
    relay_committing(peer: string): boolean;
    /**
     * Node carrying the active relay.
     */
    relay_node(peer: string): number | undefined;
    /**
     * Blob bytes waiting to be sent or acknowledged on this link.
     */
    relay_queued(peer: string): number;
    /**
     * Live introducing nodes in deterministic order, preferring a verified incoming request. A node that
     * is off the world's list is among them only for such a request.
     */
    relay_routes(peer: string): Uint16Array;
    /**
     * Seal a control (0), pose (1) or download (2) message on an open relay.
     */
    relay_send(peer: string, _class: number, bytes: Uint8Array | number[], now_ms: number): boolean;
    /**
     * Start one fresh Noise handshake or arm the responder.
     */
    relay_start(peer: string, node: number, now_ms: number): boolean;
    /**
     * Seals one message of the voice channel on relay control: [`mv_proto::RELAY_VOICE`] and then the
     * message. False, and nothing sent, while no relay to `peer` is open, or while no node introduces it
     * ([`WebClient::relay_carries_voice`]).
     */
    relay_voice(peer: string, bytes: Uint8Array | number[], now_ms: number): boolean;
    /**
     * Stops hosting: gives up the claim, or stops asking for it. Each visitor is reported as
     * having left (`visitor-left`), and nothing else is reported: no output says the block is
     * gone. A client that hosts nothing is left as it is.
     *
     * The scene stays in force for a block claimed later; [`WebClient::clear_scene`] takes it
     * out.
     */
    release(now_ms: number): void;
    /**
     * Request an exterior that a `facade` or a `far-block` named, after a local cache miss.
     */
    request_exterior(x: number, z: number, name: string, retry: boolean, now_ms: number): void;
    /**
     * Writes something to everybody who sees the same room as the person. Returns `sent`, or why nothing
     * was: `too-fast` or `bad-length`, which is none or more than `mv_proto::MAX_SAY_LEN` bytes of UTF-8,
     * 1,000. Poll the outputs afterwards.
     */
    say(text: string, now_ms: number): string;
    /**
     * Whether `host` says that its block is empty, while the client is a visitor of it. False
     * while it has said nothing yet. No output tells of it, except that a `scene-gone` takes away
     * what was there before.
     */
    says_empty(host: string): boolean;
    /**
     * What is in the block `host` hosts, if a `scene-known` output told of it and no
     * `scene-refused` or `scene-gone` came since. It is the scene the latest `scene-known` for
     * that host told of.
     */
    scene(host: string): Scene | undefined;
    /**
     * How many times the client has sent a visitor the name of its scene: the `Scene` messages
     * that name a manifest, counted since the client was made. One goes to each visitor when
     * it comes to be both a visitor and joined, and one to each of them for every new scene.
     * A message that says the block is empty is not counted. `mv-bot` counts the same.
     */
    scenes_sent(): number;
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
     */
    send_program(peer: string, payload: Uint8Array | number[], now_ms: number): string;
    /**
     * The bytes of a blob the scene in force for the block the client hosts lists, by its name in hex: what a
     * standalone host may serve over HTTPS too. Nothing for any other name, also one an earlier scene listed.
     */
    served_blob(hash: string): Uint8Array | undefined;
    /**
     * Who the person says they are, from now on: bytes for the page at the other end of every link, which
     * the client does not read, or none to take it back. Returns whether they were taken: they are not if
     * there are more than `mv_proto::MAX_ABOUT_LEN` of them, 2,048. Poll the outputs afterwards.
     */
    set_about(statement: Uint8Array | number[], now_ms: number): boolean;
    /**
     * The avatar file of the page's person from now on, or none any more. Returns its name in hex, or `None` for bytes
     * that no node would hold, which count as none: there may be 1 to `mv_proto::MAX_AVATAR_LEN` of them, 262,144.
     * The client keeps them, and sends them to the two nodes that hold the file for others. See `Client::set_avatar`
     * in `mv-client-core`. Poll the outputs afterwards.
     */
    set_avatar(bytes: Uint8Array | number[] | null | undefined, now_ms: number): string | undefined;
    /**
     * Plays an animation, or stops it with zero.
     */
    set_emote(id: number, clip: Uint8Array | number[], now_ms: number): boolean;
    /**
     * A checked preview with an optional compressed close drawing.
     */
    set_exterior(parts: Uint8Array | number[], bytes: Uint8Array | number[], now_ms: number): void;
    /**
     * Cache a checked host preview and publish it on the live claim.
     */
    set_facade(parts: Uint8Array | number[], now_ms: number): void;
    /**
     * The blobs of the block this standalone host serves can be had over HTTPS at `address` too, a `/` and the
     * blob's name in hex behind it, or no longer if it is left out. Visitors are told with the next scene they
     * are named (`mv_proto::PeerReliable::Files`). Whether it was taken: a tab's client and an address
     * longer than `mv_proto::MAX_FILES_ADDRESS_LEN` are refused.
     */
    set_files_address(address?: string | null): boolean;
    /**
     * Whom the person follows from now on, by their identities in hex, which is also who may find them:
     * `friend-seen` tells where somebody is when both follow each other. A string that is no identity is
     * left out. Poll the outputs afterwards.
     */
    set_following(people: string[], now_ms: number): void;
    /**
     * What the person sees from now on: the inside of the block this peer hosts, by its key in hex, or the
     * street if it is left out or no key. A tab begins with the street. Only those who see the same are
     * introduced to each other (`mv_proto::Rooms`), so the page says it as the picture changes and not as
     * the person comes to stand in a box. For a moment after it, and at the door, the client is in both rooms by itself.
     */
    set_inside(host: string | null | undefined, now_ms: number): void;
    /**
     * The file of this kind, `mount` or `avatar`, that whoever is joined with this client can have of its person from
     * now on, in place of the one of its kind before, or none (see *A person's files* in the crate docs). Returns its
     * name in hex, or nothing if there is none, it is too long for its kind or the kind is none. Call it before the
     * statement that names it. Poll the outputs afterwards.
     */
    set_person_file(kind: string, file: Uint8Array | number[] | null | undefined, now_ms: number): string | undefined;
    /**
     * The local avatar's latest pose, as [`POSE_FLOATS`] numbers.
     */
    set_pose(pose: Float32Array | number[], now_ms: number): void;
    /**
     * This is a player's page. Include its signed statement in activity only by choice.
     */
    set_presence(share: boolean, now_ms: number): void;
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
     */
    set_scene(manifest: Uint8Array | number[], blobs: Uint8Array[], now_ms: number): string;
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
     */
    set_section(bytes: Uint8Array | number[], to: string[], rests: boolean, now_ms: number): boolean;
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
     */
    set_world(node_ids: string[], area_numbers: Int32Array | number[], area_names: string[], area_nodes: string[], area_node_counts: Uint32Array | number[], now_ms: number): void;
    /**
     * The page could not fetch the tile `(x, z)` from the node whose id in hex is `node_id`: the request failed or
     * timed out. The client asks again later, with growing pauses. See `Client::skyline_fetch_failed` in
     * `mv-client-core`.
     */
    skyline_fetch_failed(node_id: string, x: number, z: number, now_ms: number): void;
    /**
     * The page fetched the tile `(x, z)` from the node whose id in hex is `node_id`, as a `fetch-skyline` asked:
     * the answer's status, its `ETag` header (`None`, or an empty text, for none) and its body. A `200` whose
     * body is no tile, and any status but `200` and `304`, count as a failure. Every answer is handed back,
     * also one for a node or tile the client no longer wants, which it ignores. It fails only for a `node_id`
     * that is not 64 hex digits. See `Client::skyline_fetched` in `mv-client-core`.
     */
    skyline_fetched(node_id: string, x: number, z: number, status: number, etag: string | null | undefined, body: Uint8Array | number[], now_ms: number): void;
    /**
     * Move unsent blob messages to the pending direct stream.
     */
    take_relay_upload(peer: string): Array<any>;
    /**
     * Runs everything that is due, in both state machines. That includes sending what waits
     * of [`WebClient::send_program`] as far as the time that has passed allows.
     */
    tick(now_ms: number): void;
    /**
     * The visitors of the block the client hosts, each by its key in hex, sorted: every peer
     * a `visitor-joined` output told of and no `visitor-left` since. A visitor is served once
     * its link is joined too (`peer-joined`), which this list does not say.
     */
    visitors(): string[];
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
     */
    visits(): string[];
    /**
     * The page wants the avatar file with this name in hex and this length, and has no copy: `fetch-avatar` outputs
     * follow until [`WebClient::avatar_fetched`] has said that it came, or [`WebClient::forget_avatar`] that it is not
     * wanted any more. Returns whether there can be such a file. Wanting it twice changes nothing.
     */
    want_avatar(name: string, length: number, now_ms: number): boolean;
    /**
     * The file of this kind, `mount` or `avatar`, with this name in hex and this length is wanted of the person at
     * `peer` from now on, in place of the one of its kind before, or none. One `person-file` or `person-file-missed`
     * follows, unless another is wanted before or the peer leaves. Nothing follows for a peer that is not joined, a
     * name that is none or a length no file of the kind has. Poll the outputs afterwards.
     */
    want_person_file(peer: string, kind: string, name: string | null | undefined, len: number, now_ms: number): void;
    /**
     * The nodes the page is to keep connected, each by its id in hex, sorted: it connects to each that is
     * not connected, and closes the connection to one that has not been among them for 30 seconds,
     * reporting that with [`WebClient::node_disconnected`]. They change as the avatar moves, as the
     * world changes, and with the block the client hosts and those it visits, so the page asks again
     * every second or so. In a world with no areas it is every node of the list. See `Client::wanted_nodes`
     * in `mv-client-core`.
     */
    wanted_nodes(): string[];
    /**
     * Be told of every block out to `metres`, of at most 8192, as `far-block` outputs; 0 stops it and takes back what was
     * told. See `Client::watch_blocks` in `mv-client-core`.
     */
    watch_blocks(metres: number, now_ms: number): void;
    /**
     * Be told of the people on the street out to `radius` metres, of at most 1000, by one node, as `crowd`
     * outputs; 0 stops it. A change of radius asks again. See `Client::watch_crowd` in `mv-client-core`.
     */
    watch_crowd(radius: number, now_ms: number): void;
    /**
     * Subscribe to static, non-interactive facade deltas.
     */
    watch_skyline(radius: number, now_ms: number): void;
    /**
     * Makes a client with these options for a device whose certificate was made elsewhere, by
     * [`certify_device`] in a page that has the person's root seed: the client acts for that
     * person without the root seed. `device_seed` is the 32 secret bytes the certified key is
     * made from, and `certificate` the certificate's bytes.
     *
     * The certificate is used as it is, so [`WebClient::certificate_expires`] is its own end and
     * the options' lifetime is not read. It fails if the certificate is not one, is not for the
     * key `device_seed` makes, or has run out at `now_ms`.
     */
    static with_certificate(device_seed: Uint8Array | number[], certificate: Uint8Array | number[], options: ClientOptions, now_ms: number): WebClient;
    /**
     * Makes a client with these options for the identity `root_seed` names, on a device key
     * made from `device_seed`. Both are 32 secret random bytes. The same root seed is always
     * the same person, in a tab and as a host alike; each program that runs a client should use
     * its own device seed.
     *
     * The device's certificate is made here. It runs out when the lifetime the options give has
     * passed since `now_ms` ([`WebClient::certificate_expires`]). The options are read now and
     * not kept.
     */
    static with_options(root_seed: Uint8Array | number[], device_seed: Uint8Array | number[], options: ClientOptions, now_ms: number): WebClient;
    /**
     * When this device's certificate runs out, in Unix milliseconds: the time the client was
     * made at and the lifetime it was made with, added up. A certificate does not change while
     * the client lives. Once it has run out, nodes refuse the client's sign-in and peers its
     * links, and only a client made anew has another.
     */
    readonly certificate_expires: number;
    /**
     * The identity this device acts for, in hex.
     */
    readonly id: string;
    /**
     * This device's key in hex: its name as a peer.
     */
    readonly key: string;
}

/**
 * The name in hex of the blob with these bytes, or `None` if they are none or more than a blob may have
 * (`mv_proto::MAX_BLOB_LEN`).
 */
export function blob_name(bytes: Uint8Array | number[]): string | undefined;

/**
 * The path of the blob with this name in hex on a node and below the address of a cache, `/blobs/<name>.bin`, for
 * `fetch-avatar`. `None` if the name is not 64 hex digits. See `mv_proto::blob_path`.
 */
export function blob_path(name: string): string | undefined;

/**
 * Certifies the device key `device_seed` makes for the person `root_seed` names, until
 * `not_after_ms` (Unix milliseconds), and gives the certificate's bytes. A page that has the
 * person's root seed makes one for a host of theirs, which then acts for them with
 * [`WebClient::with_certificate`] and never holds the root seed. Both seeds are 32 secret bytes.
 */
export function certify_device(root_seed: Uint8Array | number[], device_seed: Uint8Array | number[], not_after_ms: number): Uint8Array;

/**
 * The nodes that arbitrate the district of the point `(x, z)` on the ground, in metres: the id in hex of the
 * first and, unless the world has only one node, of the second. `ids` is the world's list of nodes,
 * each by its id in hex, in any order. For an empty list it is empty. It fails if any of them is not
 * 64 hex digits.
 *
 * See `mv_proto::district_nodes`: a block is claimed at both, and where they differ the first is believed.
 */
export function district_nodes(ids: string[], x: number, z: number): string[];

/**
 * The nodes that arbitrate the district of the point `(x, z)` on the ground, in metres, in a world with these
 * areas: as [`district_nodes`], out of the area's nodes where the district is in one, and out of those in
 * no area where it is not. The world is given as to [`WebClient::set_world`], and it fails, with the text
 * [`world_error`] gives, for a world that is not allowed.
 */
export function district_nodes_in(ids: string[], area_numbers: Int32Array | number[], area_names: string[], area_nodes: string[], area_node_counts: Uint32Array | number[], x: number, z: number): string[];

/**
 * The most bytes an avatar file may have (`mv_proto::MAX_AVATAR_LEN`).
 */
export function max_avatar_len(): number;

/**
 * The most bytes an exterior drawing may have (`mv_proto::Facade::EXTERIOR_BYTES`).
 */
export function max_exterior_len(): number;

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
 */
export function packProgram(size: Uint16Array | number[], main: string, paths: string[], files: Uint8Array[]): Packed;

/**
 * The release of the world's software this client is of, such as "1.1" (`mv_proto::RELEASE`). It is no
 * protocol version.
 */
export function release(): string;

/**
 * The path of tile `(x, z)` of previews on a node, `/skyline/<x>/<z>`, for `fetch-skyline`. See
 * `mv_proto::SkylineTile`.
 */
export function skyline_path(x: number, z: number): string;

/**
 * What is wrong with a world, given as to [`WebClient::set_world`], or nothing if it is allowed: the rules
 * are those of `mv_proto::World`, so that they are written once. Where the fault is in one area the text
 * begins with its name.
 */
export function world_error(node_ids: string[], area_numbers: Int32Array | number[], area_names: string[], area_nodes: string[], area_node_counts: Uint32Array | number[]): string | undefined;

export type InitInput = RequestInfo | URL | Response | BufferSource | WebAssembly.Module;

export interface InitOutput {
    readonly memory: WebAssembly.Memory;
    readonly __wbg_clientoptions_free: (a: number, b: number) => void;
    readonly __wbg_output_free: (a: number, b: number) => void;
    readonly __wbg_packed_free: (a: number, b: number) => void;
    readonly __wbg_scene_free: (a: number, b: number) => void;
    readonly __wbg_webclient_free: (a: number, b: number) => void;
    readonly blob_name: (a: number, b: number) => [number, number];
    readonly blob_path: (a: number, b: number) => [number, number];
    readonly certify_device: (a: number, b: number, c: number, d: number, e: number) => [number, number, number, number];
    readonly clientoptions_host: () => number;
    readonly clientoptions_new: () => number;
    readonly clientoptions_set_cache_budget_bytes: (a: number, b: number) => void;
    readonly clientoptions_set_cert_lifetime_ms: (a: number, b: number) => void;
    readonly clientoptions_set_downloads: (a: number, b: number) => void;
    readonly clientoptions_set_max_visits: (a: number, b: number) => void;
    readonly clientoptions_set_recall_wait_ms: (a: number, b: number) => void;
    readonly clientoptions_set_scene_budget_bytes: (a: number, b: number) => void;
    readonly clientoptions_set_upload_bytes_per_s: (a: number, b: number) => void;
    readonly clientoptions_standalone: () => number;
    readonly district_nodes: (a: number, b: number, c: number, d: number) => [number, number, number, number];
    readonly district_nodes_in: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number, l: number) => [number, number, number, number];
    readonly max_avatar_len: () => number;
    readonly max_exterior_len: () => number;
    readonly output_address: (a: number) => [number, number];
    readonly output_blobs: (a: number) => [number, number];
    readonly output_bounds: (a: number) => any;
    readonly output_bytes: (a: number) => any;
    readonly output_cell: (a: number) => any;
    readonly output_crowd: (a: number) => any;
    readonly output_etag: (a: number) => [number, number];
    readonly output_initiator: (a: number) => number;
    readonly output_interval: (a: number) => number;
    readonly output_kind: (a: number) => [number, number];
    readonly output_length: (a: number) => number;
    readonly output_lengths: (a: number) => [number, number];
    readonly output_most: (a: number) => number;
    readonly output_node: (a: number) => number;
    readonly output_path: (a: number) => [number, number];
    readonly output_peer: (a: number) => [number, number];
    readonly output_people: (a: number) => number;
    readonly output_pose: (a: number) => any;
    readonly output_progress: (a: number) => [number, number];
    readonly output_request: (a: number) => number;
    readonly output_text: (a: number) => [number, number];
    readonly output_time: (a: number) => number;
    readonly output_whole: (a: number) => number;
    readonly packProgram: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number) => [number, number, number];
    readonly packed_blob_of: (a: number) => [number, number];
    readonly packed_blobs: (a: number) => [number, number];
    readonly packed_manifest: (a: number) => [number, number];
    readonly packed_name: (a: number) => [number, number];
    readonly release: () => [number, number];
    readonly scene_blobs: (a: number) => [number, number];
    readonly scene_file_blobs: (a: number) => [number, number];
    readonly scene_main: (a: number) => [number, number];
    readonly scene_manifest: (a: number) => [number, number];
    readonly scene_paths: (a: number) => [number, number];
    readonly scene_size: (a: number) => [number, number];
    readonly skyline_path: (a: number, b: number) => [number, number];
    readonly webclient_avatar_fetched: (a: number, b: number, c: number, d: number, e: number, f: number) => number;
    readonly webclient_avatar_holders: (a: number) => [number, number];
    readonly webclient_blob: (a: number, b: number, c: number) => any;
    readonly webclient_blob_low_mark: () => number;
    readonly webclient_certificate_expires: (a: number) => number;
    readonly webclient_claim: (a: number, b: number, c: number, d: number, e: number) => [number, number];
    readonly webclient_clear_scene: (a: number, b: number) => void;
    readonly webclient_direct_only: (a: number, b: number, c: number) => number;
    readonly webclient_downloaded: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number) => void;
    readonly webclient_downloading: (a: number, b: number, c: number, d: number, e: number, f: number, g: number) => void;
    readonly webclient_exterior_fetched: (a: number, b: number, c: number, d: number, e: number, f: number) => void;
    readonly webclient_forget_avatar: (a: number, b: number, c: number, d: number) => void;
    readonly webclient_hosting: (a: number) => [number, number];
    readonly webclient_id: (a: number) => [number, number];
    readonly webclient_key: (a: number) => [number, number];
    readonly webclient_leave: (a: number, b: number) => void;
    readonly webclient_link_blob: (a: number, b: number, c: number, d: number, e: number, f: number) => void;
    readonly webclient_link_blob_queued: (a: number, b: number, c: number, d: number, e: number) => void;
    readonly webclient_link_closed: (a: number, b: number, c: number, d: number) => void;
    readonly webclient_link_datagram: (a: number, b: number, c: number, d: number, e: number, f: number) => void;
    readonly webclient_link_opened: (a: number, b: number, c: number, d: number) => void;
    readonly webclient_link_reliable: (a: number, b: number, c: number, d: number, e: number, f: number) => void;
    readonly webclient_link_signal: (a: number, b: number, c: number, d: number, e: number, f: number) => void;
    readonly webclient_list_fetched: (a: number, b: number, c: number, d: number, e: number, f: number) => void;
    readonly webclient_matches_exterior: (a: number, b: number, c: number, d: number) => number;
    readonly webclient_new: (a: number, b: number, c: number, d: number, e: number) => [number, number, number];
    readonly webclient_next_deadline: (a: number) => [number, number];
    readonly webclient_node_connected: (a: number, b: number, c: number, d: number, e: number) => [number, number];
    readonly webclient_node_disconnected: (a: number, b: number, c: number) => void;
    readonly webclient_node_frame: (a: number, b: number, c: number, d: number, e: number) => void;
    readonly webclient_node_version: (a: number, b: number) => number;
    readonly webclient_own_scene: (a: number) => [number, number];
    readonly webclient_peer_version: (a: number, b: number, c: number) => number;
    readonly webclient_poll: (a: number) => number;
    readonly webclient_recalled: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number) => void;
    readonly webclient_relay_carries_voice: (a: number, b: number, c: number) => number;
    readonly webclient_relay_close: (a: number, b: number, c: number, d: number) => void;
    readonly webclient_relay_committing: (a: number, b: number, c: number) => number;
    readonly webclient_relay_node: (a: number, b: number, c: number) => number;
    readonly webclient_relay_queued: (a: number, b: number, c: number) => number;
    readonly webclient_relay_routes: (a: number, b: number, c: number) => [number, number];
    readonly webclient_relay_send: (a: number, b: number, c: number, d: number, e: number, f: number, g: number) => number;
    readonly webclient_relay_start: (a: number, b: number, c: number, d: number, e: number) => number;
    readonly webclient_relay_voice: (a: number, b: number, c: number, d: number, e: number, f: number) => number;
    readonly webclient_release: (a: number, b: number) => void;
    readonly webclient_request_exterior: (a: number, b: number, c: number, d: number, e: number, f: number, g: number) => void;
    readonly webclient_say: (a: number, b: number, c: number, d: number) => [number, number];
    readonly webclient_says_empty: (a: number, b: number, c: number) => number;
    readonly webclient_scene: (a: number, b: number, c: number) => number;
    readonly webclient_scenes_sent: (a: number) => number;
    readonly webclient_send_program: (a: number, b: number, c: number, d: number, e: number, f: number) => [number, number];
    readonly webclient_served_blob: (a: number, b: number, c: number) => any;
    readonly webclient_set_about: (a: number, b: number, c: number, d: number) => number;
    readonly webclient_set_avatar: (a: number, b: number, c: number, d: number) => [number, number];
    readonly webclient_set_emote: (a: number, b: number, c: number, d: number, e: number) => number;
    readonly webclient_set_exterior: (a: number, b: number, c: number, d: number, e: number, f: number) => void;
    readonly webclient_set_facade: (a: number, b: number, c: number, d: number) => void;
    readonly webclient_set_files_address: (a: number, b: number, c: number) => number;
    readonly webclient_set_following: (a: number, b: number, c: number, d: number) => void;
    readonly webclient_set_inside: (a: number, b: number, c: number, d: number) => void;
    readonly webclient_set_person_file: (a: number, b: number, c: number, d: number, e: number, f: number) => [number, number];
    readonly webclient_set_pose: (a: number, b: number, c: number, d: number) => [number, number];
    readonly webclient_set_presence: (a: number, b: number, c: number) => void;
    readonly webclient_set_scene: (a: number, b: number, c: number, d: number, e: number, f: number) => [number, number, number, number];
    readonly webclient_set_section: (a: number, b: number, c: number, d: number, e: number, f: number, g: number) => number;
    readonly webclient_set_world: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number, l: number) => [number, number];
    readonly webclient_skyline_fetch_failed: (a: number, b: number, c: number, d: number, e: number, f: number) => [number, number];
    readonly webclient_skyline_fetched: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number) => [number, number];
    readonly webclient_take_relay_upload: (a: number, b: number, c: number) => any;
    readonly webclient_tick: (a: number, b: number) => void;
    readonly webclient_visitors: (a: number) => [number, number];
    readonly webclient_visits: (a: number) => [number, number];
    readonly webclient_want_avatar: (a: number, b: number, c: number, d: number, e: number) => number;
    readonly webclient_want_person_file: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number) => void;
    readonly webclient_wanted_nodes: (a: number) => [number, number];
    readonly webclient_watch_blocks: (a: number, b: number, c: number) => void;
    readonly webclient_watch_crowd: (a: number, b: number, c: number) => void;
    readonly webclient_watch_skyline: (a: number, b: number, c: number) => void;
    readonly webclient_with_certificate: (a: number, b: number, c: number, d: number, e: number, f: number) => [number, number, number];
    readonly webclient_with_options: (a: number, b: number, c: number, d: number, e: number, f: number) => [number, number, number];
    readonly world_error: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number) => [number, number];
    readonly __wbindgen_malloc: (a: number, b: number) => number;
    readonly __wbindgen_realloc: (a: number, b: number, c: number, d: number) => number;
    readonly __wbindgen_free: (a: number, b: number, c: number) => void;
    readonly __wbindgen_exn_store: (a: number) => void;
    readonly __externref_table_alloc: () => number;
    readonly __wbindgen_externrefs: WebAssembly.Table;
    readonly __externref_table_dealloc: (a: number) => void;
    readonly __externref_drop_slice: (a: number, b: number) => void;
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
