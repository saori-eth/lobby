// The page of tests/programs.mjs: the world's own systems for what a block's program becomes at a
// visitor (Content, Programs, Outsides, Interiors, the panel), with the REAL sandbox behind them and
// a network that the test plays. There is no node and no host: the test says what a node and a host
// would have said (a block is listed, the visit stands, a scene is named, its files arrive, another
// version is named, the visit ends, the block goes), and reads what the page made of it.
//
// The world here is the page's (engine/createBrowserWorld.ts) without what shows the person themselves,
// and with the stand-in network of engine/tests/fakes.mjs in the place of the real one, given the
// things the page's systems ask a network for: the bytes of a blob, where the visits stand, whether a
// host says its block is empty, and how it is.
// A scene is packed by the real packer (`packProgram` of the client's WASM), so the names of its
// version and of its blobs are the ones a host would give, and the numbers an outside is given in
// place of chance are the ones every visitor of that version gets.
//
// The address says how the page is made: `?webgl` draws with WebGL 2 (engine/systems/Graphics.ts),
// `?safemode` runs nothing, `?forget` empties the cache of outsides first, and the cache's limits and
// the times of engine/systems/Programs.ts can be others than the page's: `?entries=2` keeps two
// outsides and no more, `?hostEntries=2` two of one host, `?age=500` keeps one for half a second,
// `?pace=0` starts sandboxes for one host without a pause, and `?backoff=3000,6000` starts nothing
// for three seconds after an outside ran out of time, and for six after the next.
// tests/programs.mjs says what is driven and what is held.
//
// The same page serves tests/channel.mjs, which plays a block's host as well: what a copy of a
// program says to its host half and hears from it (engine/systems/programs/visitor.ts). For that the
// played network takes what the page hands `sendProgram`, answers as the test tells it to, and says
// `peerProgram` with whatever bytes the test writes, from whichever peer (`stage.channel`). No
// payload is taken for a peer the test has not linked, as the real network takes none for a peer
// that is not joined, so the cases of tests/programs.mjs meet a host that is not there.

import { World } from 'mv-engine/core/World';
import { createOutsideCache } from 'mv-engine/outside/cache';
import { Avatars } from 'mv-engine/systems/Avatars';
import { Blocks } from 'mv-engine/systems/Blocks';
import { Content } from 'mv-engine/systems/Content';
import { Controls } from 'mv-engine/systems/Controls';
import { Graphics } from 'mv-engine/systems/Graphics';
import { Hud } from 'mv-engine/systems/Hud';
import { Interiors } from 'mv-engine/systems/Interiors';
import { Outsides } from 'mv-engine/systems/Outsides';
import { Physics } from 'mv-engine/systems/Physics';
import { Player } from 'mv-engine/systems/Player';
import { Programs } from 'mv-engine/systems/Programs';
import { decode, encode } from 'mv-engine/systems/programs/frames';
import type { Frame } from 'mv-engine/systems/programs/frames';
// @ts-expect-error: a module of the engine's tests, written without types.
import { FakeNetwork } from 'mv-engine/tests/fakes.mjs';
import initClient, { packProgram } from 'mv-engine/wasm/mv_client_web';

/** The sample block of the authoring kit, as text by path: the files its block.json names. */
const SAMPLE_FILES = import.meta.glob<string>('../../../dev/blocks/sample/**/*.js', { query: '?raw', import: 'default', eager: true });
const SAMPLE = Object.fromEntries(Object.entries(SAMPLE_FILES).map(([path, text]) => [path.slice(path.indexOf('/sample/') + '/sample/'.length), text]));

/** The network the test plays. What it says is said with `say`, of the stand-in it extends. */
class PlayedNetwork extends FakeNetwork {
  /** Who the page is: the panel writes its lines about the world once the network has one. */
  identity = 'a0'.repeat(32);
  key = 'a1'.repeat(32);
  /** The blobs that have arrived, by name, and where each visit stands, by host. */
  blobs = new Map<string, Uint8Array>();
  standing = new Map<string, string>();
  /** The hosts that say nothing is in their block. */
  empty = new Set<string>();

  blob(hash: string): Uint8Array | undefined {
    return this.blobs.get(hash)?.slice();
  }

  visits(): Map<string, string> {
    return new Map(this.standing);
  }

  saysEmpty(host: string): boolean {
    return this.empty.has(host);
  }

  stats(): { node: string; links: number; opening: number } {
    return { node: 'played by the test', links: 0, opening: 0 };
  }

  setPose(): void {}

  /** What `sendProgram` answers for a peer. A peer that is not named here is not linked. */
  answers = new Map<string, 'queued' | 'not-linked' | 'too-long' | 'full'>();
  /**
   * Every payload the page handed `sendProgram`, in order: for whom, the bytes, what was answered, when
   * (in the milliseconds of `performance.now`), and how the interior of that peer's block stood then.
   */
  handed: { peer: string; bytes: Uint8Array; answer: string; at: number; interior: string | undefined }[] = [];

  sendProgram(peer: string, bytes: Uint8Array): 'queued' | 'not-linked' | 'too-long' | 'full' {
    const answer = this.answers.get(peer) ?? 'not-linked';
    const interior = world.interiors.list().find((one) => one.host === peer)?.state;
    this.handed.push({ peer, bytes: bytes.slice(), answer, at: performance.now(), interior });
    return answer;
  }
}

const query = new URLSearchParams(location.search);
await initClient();

const world = new World();
world.register('hud', Hud);
world.register('graphics', Graphics);
world.register('network', PlayedNetwork as never);
world.register('physics', Physics);
world.register('controls', Controls);
world.register('player', Player);
world.register('avatars', Avatars);
world.register('blocks', Blocks);
world.register('content', Content);
world.register('outsides', Outsides);
world.register('programs', Programs);
world.register('interiors', Interiors);

/** A number the address names, or undefined. */
const named = (name: string): number | undefined => (query.has(name) ? Number(query.get(name)) : undefined);
/** Every member of an object that is not undefined. */
const given = <T extends object>(object: T): Partial<T> => Object.fromEntries(Object.entries(object).filter(([, value]) => value !== undefined)) as Partial<T>;

/** A cache with limits of the test's own, if the address names them. */
const cache = createOutsideCache({
  limits: given({ storeEntries: named('entries'), memoryEntries: named('entries'), hostEntries: named('hostEntries'), storeAgeMs: named('age') }),
});
await world.init({
  safemode: query.has('safemode'),
  forgetOutsides: query.has('forget'),
  outsideCache: cache,
  programTimes: given({ paceMs: named('pace'), clockBackoffMs: query.get('backoff')?.split(',').map(Number) }),
});

// Every case says where the eye is and looks from there.
world.player.distance = 0;

const network = world.network as unknown as PlayedNetwork & { say(name: string, ...given: unknown[]): void };
const hex = (bytes: Uint8Array): string => Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');

/** How many sandboxed frames were put in the document since the page started, when each was (in the milliseconds of `performance.now`), and how many are there now. */
const frames = { made: 0, now: 0, most: 0, at: [] as number[] };
new MutationObserver(() => {
  const now = document.querySelectorAll('iframe').length;
  for (let one = frames.now; one < now; one += 1) frames.at.push(Math.round(performance.now()));
  if (now > frames.now) frames.made += now - frames.now;
  frames.now = now;
  frames.most = Math.max(frames.most, now);
}).observe(document.documentElement, { childList: true, subtree: true });

const unhex = (text: string): Uint8Array => Uint8Array.from(text.match(/../g) ?? [], (pair) => parseInt(pair, 16));

/** A frame as JSON carries it: a hash or a key in hex. */
type Told = Record<string, unknown>;
const toldOf = (frame: Frame): Told => {
  if (frame.kind === 'join') return { ...frame, program: hex(frame.program) };
  if (frame.kind === 'roster') return { ...frame, here: frame.here.map(({ number, key }) => ({ number, key: hex(key) })) };
  return { ...frame };
};
const frameOf = (told: Told): Frame => {
  if (told.kind === 'join') return { ...told, program: unhex(told.program as string) } as Frame;
  if (told.kind === 'roster') return { ...told, here: (told.here as { number: number; key: string }[]).map(({ number, key }) => ({ number, key: unhex(key) })) } as Frame;
  return told as unknown as Frame;
};

/**
 * The host the test plays for tests/channel.mjs: the link to a peer, what the page handed the network
 * for it, and what the peer hands the page.
 */
const channel = {
  /** A link to `peer` is open and it has proved to act for `identity`: payloads for it are taken from now on. */
  link(peer: string, identity: string): void {
    network.answers.set(peer, 'queued');
    network.say('peerJoined', peer, identity);
  },

  /** The link to `peer` is gone. */
  unlink(peer: string): void {
    network.answers.delete(peer);
    network.say('peerLeft', peer);
  },

  /** What the network answers a payload for `peer` from now on, with no word of the link. */
  answer(peer: string, word: 'queued' | 'not-linked' | 'too-long' | 'full'): void {
    network.answers.set(peer, word);
  },

  /**
   * Every payload the page handed the network from the `from`th on, as the frame it is (null if it is
   * none), with whom it was for, what was answered, when, and how that peer's interior stood then.
   */
  handed(from = 0): { peer: string; frame: Told | null; answer: string; at: number; interior: string | undefined }[] {
    return network.handed.slice(from).map(({ peer, bytes, answer, at, interior }) => {
      const frame = decode(bytes);
      return { peer, frame: frame && toldOf(frame), answer, at, interior };
    });
  },

  /** `peer` hands the page a frame. */
  say(peer: string, frame: Told): void {
    network.say('peerProgram', peer, encode(frameOf(frame)));
  },

  /** `peer` hands the page these bytes, whatever they are. */
  raw(peer: string, bytes: number[]): void {
    network.say('peerProgram', peer, Uint8Array.from(bytes));
  },

  /** The bytes of a frame, for a test that changes them. */
  bytes(frame: Told): number[] {
    return Array.from(encode(frameOf(frame)));
  },

  /** A pose of `peer` arrives: its feet at `feet` in the world, its head 1.6 m above them, and its right hand at `hand` if one is given. */
  pose(peer: string, feet: [number, number, number], hand?: [number, number, number]): void {
    const pose = new Float32Array(29);
    pose.set(feet, 0);
    pose.set([feet[0], feet[1] + 1.6, feet[2], 0, 0, 0, 1], 6);
    pose.set([0, 0, 0, 0, 0, 0, 0, 1], 13);
    pose.set(hand ? [1, ...hand, 0, 0, 0, 1] : [0, 0, 0, 0, 0, 0, 0, 1], 21);
    network.say('peerPose', peer, pose, performance.now(), 125);
  },

  /**
   * `peer` hands the page `frame` again and again, `perSecond` times a second for `seconds` (as many
   * as have come due at every turn of a timer), and the page's pictures are timed meanwhile. Gives how
   * many frames were handed over, how long that took, and the pictures: how many, their mean and their
   * longest, in milliseconds.
   */
  async flood(peer: string, frame: Told, perSecond: number, seconds: number): Promise<{ sent: number; ms: number; pictures: number; mean: number; longest: number }> {
    const bytes = encode(frameOf(frame));
    const pictures: number[] = [];
    let last = performance.now();
    let timing = true;
    const note = (): void => {
      const now = performance.now();
      pictures.push(now - last);
      last = now;
      if (timing) requestAnimationFrame(note);
    };
    requestAnimationFrame(note);
    const start = performance.now();
    let sent = 0;
    await new Promise<void>((done) => {
      const turn = (): void => {
        const elapsed = Math.min(seconds * 1000, performance.now() - start);
        const due = Math.floor((elapsed / 1000) * perSecond);
        // Each is a payload of its own, as the network hands them over.
        for (; sent < due; sent += 1) network.say('peerProgram', peer, bytes.slice());
        if (elapsed >= seconds * 1000) done();
        else setTimeout(turn, 4);
      };
      turn();
    });
    const ms = performance.now() - start;
    timing = false;
    return { sent, ms, pictures: pictures.length, mean: pictures.reduce((sum, one) => sum + one, 0) / Math.max(1, pictures.length), longest: Math.max(0, ...pictures) };
  },

  /** The page's pictures over `seconds` with nothing going on: how many, their mean and their longest, in milliseconds. */
  async calm(seconds: number): Promise<{ pictures: number; mean: number; longest: number }> {
    const pictures: number[] = [];
    let last = performance.now();
    const end = last + seconds * 1000;
    while (performance.now() < end) {
      await new Promise(requestAnimationFrame);
      const now = performance.now();
      pictures.push(now - last);
      last = now;
    }
    return { pictures: pictures.length, mean: pictures.reduce((sum, one) => sum + one, 0) / Math.max(1, pictures.length), longest: Math.max(0, ...pictures) };
  },
};

const stage = {
  world,
  cache,
  frames,
  channel,
  sample: (): Record<string, string> => ({ ...SAMPLE }),

  /** A node lists the block `host` hosts: its corner on the ground and its box. */
  list(host: string, owner: string, corner: [number, number], size: [number, number, number]): void {
    network.say('blockSeen', host, owner, Int32Array.from([corner[0], corner[1], size[0], size[2], size[1], 8]));
  },

  /** No node lists the block any more. */
  unlist(host: string): void {
    network.say('blockGone', host);
  },

  /** The node admitted this client to the block: the visit stands. Or it stands as `how` says: the node refused it, for one. */
  visit(host: string, how = 'visiting'): void {
    network.standing.set(host, how);
    network.say('visitsChanged', network.visits());
  },

  /** The visit is over, and with it the scene. */
  leave(host: string): void {
    network.standing.delete(host);
    network.say('visitsChanged', network.visits());
    network.say('sceneGone', host);
  },

  /**
   * The host names a scene, the program `files` for a box of `size`, and its blobs arrive: all at once,
   * or, with `hold`, all but the last, which `stage.deliver` hands over. Gives the name of the version.
   */
  serve(host: string, files: Record<string, string>, size: [number, number, number], main = 'main.js', hold = false): string {
    const paths = Object.keys(files);
    const bytes = paths.map((path) => new TextEncoder().encode(files[path]));
    const packed = packProgram(Uint16Array.from(size), main, paths, bytes);
    const blobs = packed.blobs;
    const blobOf = packed.blob_of;
    const name = packed.name;
    packed.free();
    // The scene as the client's state machine gives it: the files in ascending order of their paths.
    const listed = paths.map((path, index) => ({ path, blob: blobs[blobOf[index]] })).sort((a, b) => (a.path < b.path ? -1 : 1));
    const arriving = blobs.map((blob, index): [string, Uint8Array] => [blob, bytes[Array.from(blobOf).indexOf(index)]]);
    const total = arriving.reduce((sum, [, held]) => sum + held.length, 0);
    network.say('sceneKnown', host, { manifest: name, size, main, files: listed, blobs });
    let arrived = 0;
    const deliver = ([blob, held]: [string, Uint8Array], at: number): void => {
      network.blobs.set(blob, held);
      arrived += held.length;
      network.say('blobReady', host, blob);
      network.say('sceneProgress', host, { blobs: at + 1, blobsTotal: blobs.length, bytes: arrived, bytesTotal: total });
    };
    const last = hold ? arriving.length - 1 : arriving.length;
    arriving.slice(0, last).forEach(deliver);
    stage.deliver = () => {
      arriving.slice(last).forEach((one, at) => deliver(one, last + at));
      network.say('sceneComplete', host);
      stage.deliver = () => {};
    };
    if (!hold) stage.deliver();
    return name;
  },

  /** Hands over what `serve` held back, and says that the scene is complete. */
  deliver: (): void => {},

  /** The host says that nothing is in its block. */
  empties(host: string): void {
    network.empty.add(host);
    network.say('sceneGone', host);
  },

  /** The host has sent nothing for a while. */
  stall(host: string): void {
    network.say('sceneStalled', host);
  },

  /** The host named a scene that the client refuses. */
  refuse(host: string, why: string): void {
    network.say('sceneRefused', host, why);
  },

  /** What the page made of it all. */
  seen(host: string) {
    const group = world.graphics.scene.getObjectByName(`outside ${host}`);
    const mesh = group?.getObjectByName('mesh') as { geometry: { getAttribute(name: string): { count: number }; getIndex(): { count: number } | null } } | undefined;
    return {
      backend: world.graphics.backend,
      program: world.programs.list().find((one) => one.host === host),
      outside: world.outsides.of(host),
      content: world.content.list().find((one) => one.host === host),
      interior: world.interiors.list().find((one) => one.host === host),
      /** Why the block lets nobody in, or null if its wall is open. */
      closed: world.blocks.list().filter((one) => one.host === host).map((one) => world.programs.closed(one))[0],
      /** What the renderer is handed: the mesh in the scene, by its own counts. */
      drawn: mesh ? { vertices: mesh.geometry.getAttribute('position').count, triangles: (mesh.geometry.getIndex()?.count ?? 0) / 3 } : null,
      panel: (document.getElementById('hud')!.textContent ?? '').split('\n').find((line) => line.startsWith('content')) ?? '',
      note: world.programs.note(host),
      /** The panel's line about the host half of the block the rig stands in, and how many frames of strangers were dropped. */
      talk: (document.getElementById('hud')!.textContent ?? '').split('\n').find((line) => line.startsWith('program')) ?? '',
      strangers: world.programs.strangers(),
      frames: { ...frames, at: [...frames.at] },
      inside: document.body.classList.contains('inside'),
    };
  },
};
export type Stage = typeof stage;

Object.assign(window, { stage, hex });
