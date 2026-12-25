// Two worlds in one process, as far as a block's program goes: a host world with its real hosting and its
// real host's side of the program (../systems/HostPrograms.ts), and stand-ins for the visitors' pages
// that speak the frames of ../extras/program/ProgramFrames.ts and nothing else. What joins them is a network
// made of nothing, `LinkedNetwork`, which hands a payload from one side to the other as the real one
// does and lets a test say what a node and a link would report.
//
// The host half is the real one, a child process behind its gate (../sandbox/hostside/HostProgram.ts),
// unless a test hands in a `start` of its own to see exactly what the system does with a half.
// No test of its own is here: see ./programs.test.mjs.

import './resolve-ts.mjs';

import { createHash } from 'node:crypto';
import { FakeFolder, bytesOf, textOf } from './fakes.mjs';

const { System } = await import('../systems/System.ts');
const { World } = await import('../World.ts');
const { HostBlock } = await import('../systems/HostBlock.ts');
const { HostPrograms } = await import('../systems/HostPrograms.ts');
const { HostProgram } = await import('../sandbox/hostside/HostProgram.ts');
export const frames = await import('../extras/program/ProgramFrames.ts');

/** The box the tests' host claims: its corner at 20, 30, ten metres wide and deep and four high. Its middle is at 25, 35. */
export const BOX = [20, 30, 10, 10, 4];
export const SIZE = [10, 4, 10];

/** The name of bytes: their SHA-256 in hex, 64 digits, as a manifest's name is. */
export const nameOf = (bytes) => createHash('sha256').update(bytes).digest('hex');

/** The 32 bytes that 64 hex digits stand for. */
export const bytesOfHex = (hex) => Uint8Array.from(hex.match(/../g), (pair) => parseInt(pair, 16));

export const wait = (ms) => new Promise((done) => setTimeout(done, ms));

/**
 * A `FolderFormat` for a folder of one program: block.json is `{ "files": [...] }`, the first file is
 * the main one, the manifest is the names of the files' bytes as JSON, and its name is its SHA-256.
 * `reads` may add to a reading that loaded.
 */
export function programFormat(size = SIZE, reads = (reading) => reading) {
  const named = (blockFile) => {
    try {
      const files = JSON.parse(textOf(blockFile)).files;
      return Array.isArray(files) ? files : [];
    } catch {
      return [];
    }
  };
  return {
    blockFile: 'block.json',
    blockFileLimit: 10_000,
    fileLimit: 1_000_000,
    totalLimit: 4_000_000,
    names: named,
    load(files) {
      const blockFile = files.get('block.json');
      if (!(blockFile instanceof Uint8Array)) return { files: [], errors: ['block.json: cannot be used'] };
      const names = named(blockFile);
      const errors = names.filter((name) => !(files.get(name) instanceof Uint8Array)).map((name) => `${name}: cannot be used`);
      if (names.length === 0) errors.push('block.json: names no file');
      if (errors.length > 0) return { files: names, errors };
      const manifest = bytesOf(JSON.stringify(names.map((name) => [name, nameOf(files.get(name))])));
      return reads({ files: names, errors: [], manifest, name: nameOf(manifest), size: [...size], main: names[0] });
    },
  };
}

/**
 * A network system made of nothing. It keeps what `HostingNet` and `HostProgramsNet` ask for, and a test
 * tells it what a node and the links would report (`say`). A payload handed to `sendProgram` goes to the
 * stand-in with that key if the test has it linked and visiting, as the real network hands it to the
 * peer's page: later, and never from inside the call.
 */
export class LinkedNetwork extends System {
  /** The stand-ins by their keys. */
  standIns = new Map();
  /** The keys whose link is joined, and the keys the node admitted as visitors. */
  linked = new Set();
  visiting = new Set();
  /** The keys for which as much waits as may: `sendProgram` answers `full`. */
  full = new Set();
  /** Every answer of `sendProgram`, as `[peer, answer, bytes]`. */
  sent = [];
  /** The host's own key, what goes with its poses (`setSection`) and to whom, and how often that was set. */
  key = 'ab'.repeat(32);
  section = { bytes: null, to: [] };
  sections = 0;
  /** What `release` and `leave` were called as. */
  log = [];

  #scene = undefined;

  claim() {}

  release() {
    this.log.push('release');
  }

  setScene(manifest) {
    this.#scene = nameOf(manifest);
    return this.#scene;
  }

  clearScene() {
    this.#scene = undefined;
  }

  ownScene() {
    return this.#scene;
  }

  setPose() {}

  setSection(bytes, to) {
    this.section = { bytes, to };
    this.sections += 1;
    return true;
  }

  leave() {
    this.log.push('leave');
    return Promise.resolve();
  }

  visitors() {
    return [...this.visiting];
  }

  sendProgram(peer, bytes) {
    let answer = 'queued';
    if (bytes.length > frames.MAX_PAYLOAD_BYTES) answer = 'too-long';
    else if (!this.linked.has(peer) || !this.visiting.has(peer) || !this.standIns.has(peer)) answer = 'not-linked';
    else if (this.full.has(peer)) answer = 'full';
    this.sent.push([peer, answer, bytes.length]);
    if (answer === 'queued') {
      const copy = bytes.slice();
      const standIn = this.standIns.get(peer);
      queueMicrotask(() => standIn.take(copy));
    }
    return answer;
  }

  say(name, ...given) {
    this.emit(name, ...given);
  }
}

/**
 * A stand-in for one visitor's page: a key, and what a page keeps of the frames it is sent. Within a
 * visit it keeps its roster over a welcome, as a page may, so that a roster that was not brought up to
 * date shows.
 */
export class StandIn {
  /** Every frame that arrived, decoded, in order; and every payload that was no frame. */
  frames = [];
  unread = [];
  /** The welcomes that arrived, in order. */
  welcomes = [];
  /** The events that arrived since the last welcome: `[name, data]`, the data parsed. */
  events = [];
  /** The number, the epoch and the session of the last welcome, and whether its own number was said to be gone since. */
  you = 0;
  epoch = 0;
  session = 0;
  offline = true;
  /** The state as the welcome and the patches after it make it. */
  state = new Map();
  /** The roster: the key in hex of each number. */
  roster = new Map();
  /** The revision of the last patch. */
  rev = 0;

  #network;
  #sessions = 0;

  constructor(network, index) {
    this.#network = network;
    // A key no other index has: the index as two digits again and again as far as it goes into two, and as eight beyond.
    const digits = (0x10 + index).toString(16);
    this.key = index < 0xe0 ? digits.padStart(2, '0').repeat(32) : digits.padStart(8, '0').repeat(8);
    this.identity = (0xe0 + (index % 16)).toString(16).repeat(32);
    network.standIns.set(this.key, this);
  }

  /** The node admits this visitor to the block: a new visit, of which the page knows nobody yet. */
  arrive() {
    this.roster = new Map();
    this.#network.visiting.add(this.key);
    this.#network.say('visitorJoined', this.key);
    return this;
  }

  /** The link to the host is joined. */
  link() {
    this.#network.linked.add(this.key);
    this.#network.say('peerJoined', this.key, this.identity);
    return this;
  }

  /** The link to the host closed. */
  unlink() {
    this.#network.linked.delete(this.key);
    this.#network.say('peerLeft', this.key);
    return this;
  }

  /** The node says the visit is over. */
  leave() {
    this.#network.visiting.delete(this.key);
    this.#network.say('visitorLeft', this.key);
    return this;
  }

  /** Hands the host a payload as this peer's, whatever it holds and whether or not this peer is a visitor. */
  raw(bytes) {
    this.#network.say('peerProgram', this.key, bytes);
  }

  /** Sends a `join` for the program with this name in hex. Gives the session, which is a new one unless one is named. */
  join(program, session = (this.#sessions += 1)) {
    this.raw(frames.encode({ kind: 'join', session, program: bytesOfHex(program) }));
    return session;
  }

  part(session = this.session) {
    this.raw(frames.encode({ kind: 'part', session }));
  }

  /** Sends an event to the host half, with the epoch of the last welcome unless another is named. `data` is made JSON; undefined is no data. */
  send(name, data, epoch = this.epoch) {
    this.raw(frames.encode({ kind: 'send', to: 'host', epoch, name, data: data === undefined ? '' : JSON.stringify(data) }));
  }

  /** The host hears this visitor's pose: its feet at x, y, z in the world's frame, its head 1.6 m above them, and a left hand if `hand` gives its place. */
  pose(x, y, z, hand) {
    const pose = new Float32Array(29);
    pose.set([x, y, z], 0);
    pose.set([x, y + 1.6, z], 6);
    pose[12] = 1;
    if (hand) {
      pose[13] = 1;
      pose.set(hand, 14);
      pose[20] = 1;
    }
    this.#network.say('peerPose', this.key, pose, 0, 125);
  }

  /** The host hears what came with a pose of this visitor's. */
  section(bytes) {
    this.#network.say('peerSection', this.key, bytes);
  }

  /** Every entry of the things frames that arrived since the one at `from`, each frame a list. */
  things(from = 0) {
    return this.frames.filter((frame) => frame.kind === 'things').slice(from).map((frame) => frame.list);
  }

  /** The state as a plain object. */
  get stateNow() {
    return Object.fromEntries(this.state);
  }

  /** The events named `name` that arrived since the last welcome, each as its data. */
  heard(name) {
    return this.events.filter(([called]) => called === name).map(([, data]) => data);
  }

  /** What the network hands over: one payload from the host. */
  take(bytes) {
    const frame = frames.decode(bytes);
    if (frame === null) return void this.unread.push(bytes);
    this.frames.push(frame);
    if (frame.kind === 'welcome') {
      this.welcomes.push(frame);
      this.you = frame.you;
      this.epoch = frame.epoch;
      this.session = frame.session;
      this.offline = false;
      this.state = new Map(Object.entries(JSON.parse(frame.state)));
      this.events = [];
    } else if (frame.kind === 'state') {
      const patch = JSON.parse(frame.patch);
      for (const [key, value] of Object.entries(patch.set)) this.state.set(key, value);
      for (const key of patch.del) this.state.delete(key);
      this.rev = frame.rev;
    } else if (frame.kind === 'send') {
      this.events.push([frame.name, frame.data === '' ? undefined : JSON.parse(frame.data)]);
    } else if (frame.kind === 'roster') {
      for (const number of frame.gone) this.roster.delete(number);
      for (const { number, key } of frame.here) this.roster.set(number, Buffer.from(key).toString('hex'));
      if (frame.gone.includes(this.you)) this.offline = true;
    }
  }
}

/** Every host half a test started through `hostWorld`, so that a test can see that none is left. */
export const halves = [];

/**
 * A host world of the `LinkedNetwork`, the real `HostBlock` and the real `HostPrograms`, serving a folder
 * of one file, main.js, whose text is `source`. It is ticked forty times a second on the real clock
 * until the test is over, unless `byHand`, in which case `tick(ms)` ticks it at that time.
 *
 *   * `settings` are handed to every `HostProgram` (its times, and what stands in for `/proc`).
 *   * `start`, if given, starts the halves in place of the real one; `null` hands the world none.
 *   * `restartMs`, `sleepAfterMs`, `store` and `lastNumber` are the world's options of those names.
 *   * `reads`, if given, is handed each reading of the folder that loaded and gives the one the hosting gets.
 *   * `check` is the hosting's check; without one a folder that loads is in force.
 *
 * What it gives: the systems, the folder, `said` (everything `HostPrograms` emitted, each as its name and
 * what came with it), `visitor(index)` (a stand-in, made once for each index), `manifest()` (the name of
 * the scene in force), `write(source)` (another main.js) and `until(test, ms, what)`.
 */
export async function hostWorld(t, { source = '', settings = {}, start, restartMs, sleepAfterMs, store, lastNumber, check, reads, byHand = false, hostPrograms } = {}) {
  const folder = new FakeFolder();
  folder.write('block.json', JSON.stringify({ files: ['main.js'] }));
  folder.write('main.js', source);
  const world = new World();
  const network = world.register('network', LinkedNetwork);
  const hosting = world.register('hosting', HostBlock);
  const programs = world.register('hostPrograms', HostPrograms);
  const said = [];
  for (const name of ['started', 'built', 'ended', 'log']) programs.on(name, (...given) => said.push([name, ...given]));
  const real = (program, on) => {
    const half = new HostProgram(program, on, settings);
    halves.push(half);
    return half;
  };
  await world.init({
    hosting: { box: BOX, maxVisitors: 64, at: [25, 35], folder, format: programFormat(SIZE, reads), pollMs: 100, ...(check ? { check } : {}) },
    hostPrograms: hostPrograms ?? { ...(start === null ? {} : { start: start ?? real }), ...(restartMs ? { restartMs } : {}), ...(sleepAfterMs ? { sleepAfterMs } : {}), ...(store ? { store } : {}), ...(lastNumber ? { lastNumber } : {}) },
  });
  let ended = false;
  const end = () => {
    if (ended) return;
    ended = true;
    clearInterval(timer);
    world.destroy();
  };
  const timer = byHand ? undefined : setInterval(() => world.tick(performance.now()), 25);
  t.after(end);
  const visitors = new Map();
  const until = async (test, ms = 15_000, what = 'what was waited for') => {
    const stop = performance.now() + ms;
    for (;;) {
      const found = test();
      if (found) return found;
      if (performance.now() > stop) throw new Error(`${what} did not come in ${ms} ms; the host's side said: ${JSON.stringify(said).slice(0, 2000)}; it stands: ${JSON.stringify(programs.status())}`);
      await wait(10);
    }
  };
  return {
    world,
    network,
    hosting,
    programs,
    folder,
    said,
    until,
    end,
    /** The events named `name` that the host's side emitted, without the name. */
    heard: (name) => said.filter(([called]) => called === name).map(([, ...given]) => given),
    visitor(index) {
      if (!visitors.has(index)) visitors.set(index, new StandIn(network, index));
      return visitors.get(index);
    },
    manifest: () => network.ownScene(),
    write: (text) => folder.write('main.js', text),
    /** Ticks the world at `ms` on its clock and waits for what the tick began. Only for a world ticked by hand. */
    async tick(ms) {
      world.tick(ms);
      await new Promise((done) => setImmediate(done));
    },
  };
}

/** Whether a process with this id is there. */
export function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
