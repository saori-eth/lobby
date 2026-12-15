// The page of tests/programs.mjs: the world's own systems for what a block's program becomes at a
// visitor (Content, Programs, Outsides, Interiors, the panel), with the REAL sandbox behind them and
// a network that the test plays. There is no node and no host: the test says what a node and a host
// would have said (a block is listed, the visit stands, a scene is named, its files arrive, another
// version is named, the visit ends, the block goes), and reads what the page made of it.
//
// The world here is the page's (engine/createBrowserWorld.ts) without what steers a person, and with
// the stand-in network of engine/tests/fakes.mjs in the place of the real one, given the three things
// the page's systems ask a network for: the bytes of a blob, where the visits stand, and how it is.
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

import { World } from 'mv-engine/core/World';
import { createOutsideCache } from 'mv-engine/outside/cache';
import { Avatars } from 'mv-engine/systems/Avatars';
import { Blocks } from 'mv-engine/systems/Blocks';
import { Content } from 'mv-engine/systems/Content';
import { Graphics } from 'mv-engine/systems/Graphics';
import { Hud } from 'mv-engine/systems/Hud';
import { Interiors } from 'mv-engine/systems/Interiors';
import { Outsides } from 'mv-engine/systems/Outsides';
import { Programs } from 'mv-engine/systems/Programs';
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

  blob(hash: string): Uint8Array | undefined {
    return this.blobs.get(hash)?.slice();
  }

  visits(): Map<string, string> {
    return new Map(this.standing);
  }

  stats(): { node: string; links: number; opening: number } {
    return { node: 'played by the test', links: 0, opening: 0 };
  }

  setPose(): void {}
}

const query = new URLSearchParams(location.search);
await initClient();

const world = new World();
world.register('hud', Hud);
world.register('graphics', Graphics);
world.register('network', PlayedNetwork as never);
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

const stage = {
  world,
  cache,
  frames,
  sample: (): Record<string, string> => ({ ...SAMPLE }),

  /** A node lists the block `host` hosts: its corner on the ground and its box. */
  list(host: string, owner: string, corner: [number, number], size: [number, number, number]): void {
    network.say('blockSeen', host, owner, Int32Array.from([corner[0], corner[1], size[0], size[2], size[1], 8]));
  },

  /** No node lists the block any more. */
  unlist(host: string): void {
    network.say('blockGone', host);
  },

  /** The node admitted this client to the block: the visit stands. */
  visit(host: string): void {
    network.standing.set(host, 'visiting');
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
      /** What the renderer is handed: the mesh in the scene, by its own counts. */
      drawn: mesh ? { vertices: mesh.geometry.getAttribute('position').count, triangles: (mesh.geometry.getIndex()?.count ?? 0) / 3 } : null,
      panel: (document.getElementById('hud')!.textContent ?? '').split('\n').find((line) => line.startsWith('content')) ?? '',
      note: world.programs.note(host),
      frames: { ...frames, at: [...frames.at] },
      inside: document.body.classList.contains('inside'),
    };
  },
};
export type Stage = typeof stage;

Object.assign(window, { stage, hex });
