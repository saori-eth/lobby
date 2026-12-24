// Stand-ins for everything a host world reaches outside itself: a folder held in memory, a folder format
// simple enough to read at a glance, a network system that writes down what it is asked, and a transport
// whose links are made of nothing. The tests of the host world (hosting.test.mjs) are run against the
// first three, with the world ticked by hand; the tests of the network (network.test.mjs) and of the
// host's command line run the real network system on the fake transport.

import { System } from '../systems/System.ts';
import { fetchTile } from '../extras/transport/TransportSkyline.ts';

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** The UTF-8 bytes of a text. */
export const bytesOf = (text) => encoder.encode(text);

/** The text that bytes are the UTF-8 of. */
export const textOf = (bytes) => decoder.decode(bytes);

/** A name for bytes, as eight hex digits: other bytes, another name, as far as these tests go. */
export function nameOf(bytes) {
  let hash = 0x811c9dc5;
  for (const byte of bytes) hash = Math.imul(hash ^ byte, 0x01000193) >>> 0;
  return hash.toString(16).padStart(8, '0');
}

/** A promise and what settles it. */
export function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((done, failed) => {
    resolve = done;
    reject = failed;
  });
  return { promise, resolve, reject };
}

/**
 * A folder in memory that keeps the rules of a `FolderSource`. A file is plain bytes with the time it was
 * written at, or something that is not read (a link, a pipe), which looks like a file that is not there.
 * Every look and every read is written to `log`, in the order asked.
 */
export class FakeFolder {
  label = 'fake:block';

  /** `['look', path]` and `['read', path, limit]`, in the order asked. Others may write to it too. */
  log = [];

  /** While this is a promise, a read waits for it before it looks at its file. */
  held = undefined;

  /** Called with the path at the end of every read, after the bytes were taken: the place to write a file "meanwhile". */
  afterRead = undefined;

  /** Called with the path at every look: the place to make a look fail. */
  onLook = undefined;

  /** By path: `{ bytes, modified }`, or `{ unusable }` for what is not read. */
  #files = new Map();

  /** The time the last file was written at, when the test named none. */
  #stamp = 1_000;

  /** Writes a file. It is written a moment after every file before it, unless `modified` says when. */
  write(path, text, modified = (this.#stamp += 1)) {
    this.#files.set(path, { bytes: bytesOf(text), modified });
  }

  /** Puts something that is not read at a path: `{ kind: 'link' }`, say. */
  put(path, unusable) {
    this.#files.set(path, { unusable });
  }

  remove(path) {
    this.#files.delete(path);
  }

  /** The text of the file at a path, as it is now. */
  text(path) {
    return textOf(this.#files.get(path).bytes);
  }

  /** When the file at a path was written. */
  modified(path) {
    return this.#files.get(path).modified;
  }

  /** The paths read since the log was last emptied, in order. */
  reads() {
    return this.log.filter(([what]) => what === 'read').map(([, path]) => path);
  }

  /** The paths looked at since the log was last emptied, in order. */
  looks() {
    return this.log.filter(([what]) => what === 'look').map(([, path]) => path);
  }

  forget() {
    this.log.length = 0;
  }

  #look(path) {
    const file = this.#files.get(path);
    return file?.bytes ? { modified: file.modified, length: file.bytes.length } : null;
  }

  async look(path) {
    this.log.push(['look', path]);
    this.onLook?.(path);
    return this.#look(path);
  }

  async read(path, limit) {
    this.log.push(['read', path, limit]);
    if (this.held) await this.held;
    const file = this.#files.get(path);
    const look = this.#look(path);
    let result;
    if (!file) result = { look, unusable: { kind: 'not-found' } };
    else if (file.unusable) result = { look, unusable: file.unusable };
    else if (file.bytes.length > limit) result = { look, unusable: { kind: 'too-long', length: file.bytes.length } };
    else result = { look, bytes: file.bytes };
    this.afterRead?.(path);
    return result;
  }
}

/** The size the fake format gives a block whose block file names none: the width, height and depth of the box the tests claim. */
export const FAKE_SIZE = [16, 8, 12];

/** A block file of the fake format: one part for each file named, with ids from 1. `extra` is laid into every part, and `size` is the block's, if given. */
export function blockOf(files, extra = {}, size = undefined) {
  const parts = files.map((file, index) => ({ id: index + 1, file, ...extra }));
  return JSON.stringify(size === undefined ? { parts } : { size, parts });
}

function whyNot(unusable) {
  return unusable.kind === 'too-long' ? `is ${unusable.length} bytes long` : `cannot be used (${unusable.kind})`;
}

/**
 * A `FolderFormat`. Its block file is JSON, `{ "size"?: [x, y, z], "parts": [{ "id", "file", "assets"? }] }`.
 * Its manifest is JSON too: the parts by id, each with the name of its file's bytes, and the names of the
 * bytes of every file. It holds no file names, so renaming a file changes nothing. A block file that
 * names no size has `size`. `log` is written `['names']` and `['load', paths]` at each call.
 */
export function fakeFormat({ log = [], blockFileLimit = 1000, fileLimit = 100, totalLimit = 1000, size = FAKE_SIZE } = {}) {
  const said = (blockFile) => {
    try {
      const block = JSON.parse(textOf(blockFile));
      if (!Array.isArray(block.parts)) return undefined;
      return block;
    } catch {
      return undefined;
    }
  };
  const named = (parts) => [...new Set(parts.flatMap((part) => [part.file, ...(part.assets ?? [])]))].sort();
  return {
    blockFile: 'block.json',
    blockFileLimit,
    fileLimit,
    totalLimit,
    names(blockFile) {
      log.push(['names']);
      const block = said(blockFile);
      return block ? named(block.parts) : [];
    },
    load(files) {
      log.push(['load', [...files.keys()]]);
      const blockFile = files.get('block.json');
      if (!(blockFile instanceof Uint8Array)) {
        return { files: [], errors: [`block.json: ${whyNot(blockFile)}`] };
      }
      const block = said(blockFile);
      if (!block) return { files: [], errors: ['block.json: not a block file'] };
      const names = named(block.parts);
      const errors = [];
      for (const name of names) {
        const file = files.get(name);
        if (file === undefined) errors.push(`${name}: was not read`);
        else if (!(file instanceof Uint8Array)) errors.push(`${name}: ${whyNot(file)}`);
        else if (file.length === 0) errors.push(`${name}: is empty`);
      }
      if (errors.length > 0) return { files: names, errors };
      const manifest = bytesOf(
        JSON.stringify({
          parts: [...block.parts]
            .sort((one, other) => one.id - other.id)
            .map((part) => ({ id: part.id, at: part.position, file: nameOf(files.get(part.file)) })),
          blobs: [...new Set(names.map((name) => nameOf(files.get(name))))],
        }),
      );
      return { files: names, errors: [], manifest, name: nameOf(manifest), size: [...(block.size ?? size)], main: names[0] };
    },
  };
}

/**
 * A network system that does nothing but keep what `HostingNet` promises and write down what it is asked.
 * `log` has every call but the poses, which are in `poses`. `say` emits what a network would.
 */
export class FakeNetwork extends System {
  /** `['claim', box, maxVisitors]`, `['release']`, `['setScene', name, texts of the blobs]`, `['clearScene']`, `['leave']`, `['destroy']`. */
  log = [];

  /** The numbers of every pose handed over, a copy of each. */
  poses = [];

  /** The keys of the visitors. */
  peers = [];

  /** The nodes of the world, and whether this client is signed in to each. A test sets them as it goes. */
  listed = [{ ready: true }];

  /** If set, `setScene` throws an error with this message. */
  refuses = undefined;

  /** If set, what `leave` returns. */
  leaving = undefined;

  /** The network's own `loaded`: the release it would say never comes, as no node is asked. */
  loaded = new Promise(() => {});

  #scene = undefined;

  nodes() {
    return this.listed;
  }

  /** The areas of the world: none, as in a world.json that names none. */
  areas() {
    return [];
  }

  claim(box, maxVisitors) {
    this.log.push(['claim', [...box], maxVisitors]);
  }

  release() {
    this.log.push(['release']);
  }

  setScene(manifest, blobs) {
    if (this.refuses) throw new Error(this.refuses);
    const listed = JSON.parse(textOf(manifest)).blobs;
    const given = blobs.map(nameOf);
    const unlisted = given.findIndex((name) => !listed.includes(name));
    if (unlisted >= 0) throw new Error(`blob ${unlisted} is not listed by the manifest`);
    const missing = listed.findIndex((name) => !given.includes(name));
    if (missing >= 0) throw new Error(`blob ${missing} of the manifest was not given`);
    this.#scene = nameOf(manifest);
    this.log.push(['setScene', this.#scene, blobs.map(textOf)]);
    return this.#scene;
  }

  clearScene() {
    this.log.push(['clearScene']);
    this.#scene = undefined;
  }

  ownScene() {
    return this.#scene;
  }

  setPose(pose) {
    this.poses.push(Array.from(pose));
  }

  leave() {
    this.log.push(['leave']);
    return this.leaving ?? Promise.resolve();
  }

  visitors() {
    return [...this.peers];
  }

  say(name, ...given) {
    this.emit(name, ...given);
  }

  destroy() {
    this.log.push(['destroy']);
  }

  /** The calls named `name`, without the name. */
  calls(name) {
    return this.log.filter(([called]) => called === name).map(([, ...given]) => given);
  }

  /** The texts of the blobs of the scene put in force last. */
  served() {
    return this.calls('setScene').at(-1)?.[1];
  }
}

/**
 * What the fake transports of one test make their links through: a transport that is asked for a link
 * offers its end here under a token, and the transport that takes the offer finds the end by the token.
 * Everything that crosses a link, and every report of a link, is delivered from a queue of the hub's, in
 * the order it was put there and never from inside the call that caused it, as a real link delivers.
 */
export class FakeHub {
  /** The ends that were offered and wait to be taken, by their tokens. */
  offers = new Map();

  #queue = [];
  #scheduled = false;
  #tokens = 0;

  /** A token no other offer of this hub has. */
  token() {
    return `offer-${(this.#tokens += 1)}`;
  }

  /** Has `deliver` called after everything that was posted before it, and after the caller has returned. */
  post(deliver) {
    this.#queue.push(deliver);
    if (this.#scheduled) return;
    this.#scheduled = true;
    setImmediate(() => {
      this.#scheduled = false;
      for (const each of this.#queue.splice(0)) each();
    });
  }
}

/** How often `FakeTransport.drained` looks whether its node connections have sent everything, in milliseconds. */
const DRAIN_LOOK_MS = 2;

/**
 * A transport that is told its nodes (`Transport` in ../extras/transport/Transport): its node connections are real
 * WebSockets, since the state machine signs in only to a real node, and its links are made of nothing but
 * the `FakeHub` they share with the other fake transports of the test, so that two worlds in one process
 * link to each other with no WebRTC. It keeps the rules a transport keeps as far as these tests lean on
 * them: nothing is reported for a link that was closed with `closeLink`, a signal that fits no link is
 * ignored, and a `blob` message that is not taken ends the link before `sendBlob` returns.
 *
 * Tiles of previews and avatar files come from the real node over HTTP too. A test that has a cache in front of a node gives
 * `fetchCached`.
 *
 * `log` has what it was asked about nodes and its end: `['connectNode', node, url]`, `['sendNode', node,
 * bytes]`, `['disconnectNode', node]`, `['fetchSkyline', id, path]`, `['fetchAvatar', id, path]`, `['drained']` when the promise of
 * `drained` is done, and `['stop']`.
 */
export class FakeTransport {
  log = [];

  /** Set to make the next `sendBlob` fail as a channel that does not take the message. */
  refuseBlobs = false;

  /** Set to make `connectNode` fail at once, as for a node that is not there. */
  unreachable = false;

  #hub;
  #events;
  #stopped = false;
  /** The WebSockets by their node numbers. */
  #sockets = new Map();
  /** The ends of the links by the peers they lead to. */
  #ends = new Map();
  /** The peers whose `blob` channel was written to since `takeBlobQueues` was last asked. */
  #wrote = new Set();

  constructor(hub = new FakeHub()) {
    this.#hub = hub;
  }

  /** How many times each node was connected to, by its number. */
  connects() {
    const counts = [];
    for (const [called, node] of this.log) if (called === 'connectNode') counts[node] = (counts[node] ?? 0) + 1;
    return counts;
  }

  start(events) {
    this.#events = events;
  }

  connectNode(node, address) {
    this.log.push(['connectNode', node, address.url]);
    if (this.#stopped) return;
    this.#dropSocket(node);
    let socket;
    try {
      if (this.unreachable) throw new Error('unreachable');
      socket = new WebSocket(address.url);
    } catch {
      queueMicrotask(() => this.#stopped || this.#events.nodeDisconnected(node));
      return;
    }
    socket.binaryType = 'arraybuffer';
    this.#sockets.set(node, socket);
    const current = () => !this.#stopped && this.#sockets.get(node) === socket;
    socket.onopen = () => current() && this.#events.nodeConnected(address.id, node);
    socket.onmessage = (event) => {
      if (current() && event.data instanceof ArrayBuffer) this.#events.nodeFrame(new Uint8Array(event.data), node);
    };
    socket.onerror = () => {};
    socket.onclose = () => {
      if (!current()) return;
      this.#sockets.delete(node);
      this.#events.nodeDisconnected(node);
    };
  }

  /** Closes a node connection without a report. */
  #dropSocket(node) {
    const socket = this.#sockets.get(node);
    if (!socket) return;
    this.#sockets.delete(node);
    socket.close();
  }

  /** Fetches a tile of previews from a real node, over HTTP, as the transports of the page and of Node do. */
  fetchSkyline(address, path, etag, signal) {
    this.log.push(['fetchSkyline', address.id, path]);
    return fetchTile(address, path, etag, signal);
  }

  /** Fetches an avatar file from a real node, over HTTP, as the transports of the page and of Node do. */
  async fetchAvatar(address, request) {
    this.log.push(['fetchAvatar', address.id, request.path]);
    // It imports another source, which works only once the test has imported ./resolve-ts.mjs.
    const { fetchAvatar } = await import('../extras/transport/TransportAvatars.ts');
    return fetchAvatar(address, request);
  }

  sendNode(bytes, node = 0) {
    const socket = this.#sockets.get(node);
    if (socket?.readyState !== WebSocket.OPEN) return;
    this.log.push(['sendNode', node, bytes.length]);
    socket.send(bytes);
  }

  disconnectNode(node = 0) {
    this.log.push(['disconnectNode', node]);
    this.#sockets.get(node)?.close();
  }

  openLink(peer, initiator) {
    if (this.#stopped) return;
    this.#drop(peer);
    // `early` holds what the other end sent before this end was reported open: it is delivered right after.
    const end = { transport: this, peer, initiator, token: undefined, other: undefined, opened: false, closed: false, early: [] };
    this.#ends.set(peer, end);
    if (!initiator) return;
    end.token = this.#hub.token();
    this.#hub.offers.set(end.token, end);
    this.#say(end, { type: 'offer', token: end.token });
  }

  closeLink(peer) {
    this.#drop(peer);
  }

  signal(peer, payload) {
    const end = this.#ends.get(peer);
    if (!end) return;
    let message;
    try {
      message = JSON.parse(textOf(payload));
    } catch {
      return;
    }
    if (typeof message !== 'object' || message === null) return;
    if (message.type === 'offer' && !end.initiator && !end.other) {
      const other = this.#hub.offers.get(message.token);
      if (!other || other.closed || other.other) return;
      this.#hub.offers.delete(message.token);
      end.other = other;
      other.other = end;
      this.#say(end, { type: 'answer', token: message.token });
      this.#open(end);
    } else if (message.type === 'answer' && end.initiator && end.token === message.token && end.other) {
      this.#open(end);
    }
  }

  sendReliable(peer, bytes) {
    this.#carry(peer, 'linkReliable', bytes);
  }

  sendDatagram(peer, bytes) {
    this.#carry(peer, 'linkDatagram', bytes);
  }

  sendBlob(peer, bytes) {
    const end = this.#ends.get(peer);
    if (!end?.opened) return;
    if (this.refuseBlobs) {
      this.refuseBlobs = false;
      this.#drop(peer);
      this.#events.linkClosed(peer);
      return;
    }
    this.#wrote.add(peer);
    this.#carry(peer, 'linkBlob', bytes);
  }

  takeBlobQueues() {
    if (this.#wrote.size === 0) return undefined;
    const queues = [];
    for (const peer of this.#wrote) if (this.#ends.get(peer)?.opened) queues.push([peer, 0]);
    this.#wrote.clear();
    return queues;
  }

  links() {
    let opening = 0;
    for (const end of this.#ends.values()) if (!end.opened) opening += 1;
    return { open: this.#ends.size - opening, opening };
  }

  drained() {
    return new Promise((done) => {
      const look = () => {
        const waiting = [...this.#sockets.values()].some(
          (socket) => socket.readyState === WebSocket.OPEN && socket.bufferedAmount > 0,
        );
        if (waiting && !this.#stopped) return void setTimeout(look, DRAIN_LOOK_MS);
        this.log.push(['drained']);
        done();
      };
      look();
    });
  }

  stop() {
    this.log.push(['stop']);
    this.#stopped = true;
    for (const node of [...this.#sockets.keys()]) this.#dropSocket(node);
    for (const peer of [...this.#ends.keys()]) this.#drop(peer);
    this.#wrote.clear();
  }

  /** Reports one signalling payload for the peer of `end`, from the hub's queue. */
  #say(end, message) {
    this.#hub.post(() => this.#current(end) && this.#events.linkSignal(end.peer, bytesOf(JSON.stringify(message))));
  }

  /** Reports the link of `end` as open, from the hub's queue. */
  #open(end) {
    this.#hub.post(() => {
      if (!this.#current(end) || end.opened) return;
      end.opened = true;
      this.#events.linkOpened(end.peer);
      for (const [report, bytes] of end.early.splice(0)) this.#take(end, report, bytes);
    });
  }

  /** Hands a copy of `bytes` to the other end of the open link to `peer`, which reports it as `report`. */
  #carry(peer, report, bytes) {
    const end = this.#ends.get(peer);
    if (!end?.opened) return;
    const other = end.other;
    const copy = bytes.slice();
    this.#hub.post(() => other.transport.#take(other, report, copy));
  }

  #take(end, report, bytes) {
    if (!this.#current(end)) return;
    if (end.opened) this.#events[report](end.peer, bytes);
    else end.early.push([report, bytes]);
  }

  /** Whether `end` is still this transport's link to its peer. */
  #current(end) {
    return !this.#stopped && !end.closed && this.#ends.get(end.peer) === end;
  }

  /** Closes the link to `peer` without a report here. The other end, if there is one, finds its link closed. */
  #drop(peer) {
    const end = this.#ends.get(peer);
    if (!end) return;
    this.#ends.delete(peer);
    end.closed = true;
    if (end.token !== undefined) this.#hub.offers.delete(end.token);
    const other = end.other;
    if (other) this.#hub.post(() => other.transport.#lost(other));
  }

  /** The other end of `end` closed: the link ends on its own, and is reported once. */
  #lost(end) {
    if (!this.#current(end)) return;
    this.#ends.delete(end.peer);
    end.closed = true;
    this.#events.linkClosed(end.peer);
  }
}
