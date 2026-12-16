// The page: a visitor's world, made of the engine's systems and started here.

import { createBlobStore } from 'mv-engine/content/kept';
import { createBrowserWorld } from 'mv-engine/createBrowserWorld';
import { parseStart } from 'mv-engine/lib/start';
import { browserSeed, browserTransport } from 'mv-engine/transport/browser';
import { nodes } from '../../../world.json';

const asked = new URLSearchParams(location.search);
// The page signs in to the nodes that world.json at the top of the repository lists. In the development
// world it signs in to that world's node instead, whatever the file says: scripts/dev.sh says so with
// MV_DEV_WORLD, and a dev server takes it to be so as long as the file lists no node.
const devWorld = import.meta.env.MV_DEV_WORLD || (import.meta.env.DEV && nodes.length === 0);

// The files of the blocks this browser has visited, kept so that their hosts are asked for nothing but
// what has changed (see mv-engine/content/kept).
const keptBlobs = createBlobStore();
if (asked.has('forget')) void keptBlobs.clear();

const world = createBrowserWorld();
// The built page fetches the rest of its files into the browser's cache (`later` in ../vite.config.ts) once
// it has all it begins with, of which the network's WebAssembly is the last. A new build takes the old one's
// files off the server, and a page that stays open meanwhile has to have them by then, or it runs no block's
// program until it is loaded again.
world.network.on('ready', () => {
  for (const { href } of document.querySelectorAll<HTMLLinkElement>('link[data-later]')) {
    fetch(href, { priority: 'low' }).then((file) => file.arrayBuffer()).catch(() => {});
  }
});
await world.init({
  // The page's own I/O to the node and the peers, and the person this browser remembers being. Who that
  // is is read as the network begins: in a browser that refuses its storage the network fails to start
  // and says so in the panel, and the world is drawn all the same.
  // `?hideip` in the address keeps this machine's address from the peers: no direct connection is
  // tried, and every link goes through a node (see docs/relay.md). `?node=<id>@<ws url>`, once or several
  // times, names the nodes to sign in to in place of those above.
  transport: browserTransport({ hideIp: asked.has('hideip'), nodes: devWorld ? undefined : nodes }),
  seed: browserSeed,
  keptBlobs,
  // `?at=<x>,<z>` or `?at=<x>,<z>,<degrees>` has the person start there, looking that far to the left of -Z.
  start: parseStart(asked.get('at')),
  // `?safemode` in the address has nobody's program run at all: every block is its plain box, which
  // is the way back in when somebody's code takes the page down. A block's program comes from the
  // block's host and from nowhere else (see mv-engine/systems/Programs): it draws what the block
  // looks like from the street, and it is another world inside, which the frame draws in place of
  // this one once the visitor has stepped through the wall (see mv-engine/systems/Interiors).
  safemode: asked.has('safemode'),
  // `?forget` has this browser forget what it remembers of the blocks it has drawn: the outsides it
  // keeps so that a block seen again is drawn at once (see mv-engine/outside/cache), and their files,
  // above. Both are also a list of where it has been.
  forgetOutsides: asked.has('forget'),
});

// For poking at the running world from the browser's console. `mv.engine` is the world itself, with
// every system by its key, and `mv.world` is what draws it (`Graphics` in mv-engine/systems/Graphics):
// the renderer, the scene, the camera and its rig. `mv.visits` is every block this client visits, asks
// to visit or waits to ask for, with where the visit stands (`VisitStatus` in
// mv-engine/systems/Network), read from the state machine as it is asked for. `mv.content.list()` is
// what has arrived of each visited block's program (`ContentInfo` in mv-engine/systems/Content),
// `mv.programs.list()` how each program stands and what came of its outside (`ProgramInfo` in
// mv-engine/systems/Programs), `mv.outsides.list()` the outsides that are drawn (`OutsideInfo` in
// mv-engine/systems/Outsides), and `mv.interiors.list()` how each block's interior stands
// (`InteriorInfo` in mv-engine/systems/Interiors). `mv.blob(hash)` is the bytes of a blob that has
// arrived, and `mv.keptBlobs.held()` how much is kept of the blocks' files for the next visit.
//
// `mv` is there once every system has been started, which is a moment before the world ticks: the
// renderer is still building what the spares are drawn with then (`Graphics.start`), and the first tick
// comes when it has. Whoever waits for the page to run waits for the panel's `fps` line as well.
if (import.meta.env.DEV) {
  const { graphics, avatars, blocks, content, programs, outsides, interiors, controls, player, network } = world;
  const mv = {
    world: graphics,
    engine: world,
    avatars,
    blocks,
    content,
    programs,
    outsides,
    interiors,
    controls,
    player,
    blob: (hash: string) => network.blob(hash),
    keptBlobs,
    get visits() {
      if (network.identity !== undefined) blocks.visits(network.visits());
      return blocks.list().flatMap(({ host, owner, visit }) => (visit ? [{ host, owner, status: visit }] : []));
    },
  };
  Object.assign(window, { mv });
}
