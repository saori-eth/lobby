// The page: a visitor's world, made of the engine's systems and started here.

import { createBrowserWorld } from 'mv-engine/createBrowserWorld';
import { browserSeed, browserTransport } from 'mv-engine/transport/browser';
import { programOf } from './dev-program';

const world = createBrowserWorld();
await world.init({
  // The page's own I/O to the node and the peers, and the person this browser remembers being. Who that
  // is is read as the network begins: in a browser that refuses its storage the network fails to start
  // and says so in the panel, and the world is drawn all the same.
  transport: browserTransport(),
  seed: browserSeed,
  // `?safemode` in the address has no blueprint's code run at all: every thing in a block keeps its
  // box, which is the way back in when somebody's code takes the page down.
  safemode: new URLSearchParams(location.search).has('safemode'),
  // A block that has a program is another world inside: once the visitor has stepped through its wall,
  // the frame draws its interior in place of this world (see mv-engine/systems/Interiors). Which block
  // has one is the dev world's own table for now.
  programs: (block) => programOf(block.owner),
});

// For poking at the running world from the browser's console. `mv.engine` is the world itself, with
// every system by its key, and `mv.world` is what draws it (`Graphics` in mv-engine/systems/Graphics):
// the renderer, the scene, the camera and its rig. `mv.visits` is every block this client visits, asks
// to visit or waits to ask for, with where the visit stands (`VisitStatus` in
// mv-engine/systems/Network), read from the state machine as it is asked for. `mv.content.list()` is
// what is known of the content of each visited block (`ContentInfo` in mv-engine/systems/Content): what
// has arrived, how the build of its entities stands and why a build failed, which the page shows
// nowhere else. `mv.interiors.list()` is how each block's interior stands (`InteriorInfo` in
// mv-engine/systems/Interiors). `mv.blob(hash)` is the bytes of a blob that has arrived.
//
// `mv` is there once every system has been started, which is a moment before the world ticks: the
// renderer is still building what the spares are drawn with then (`Graphics.start`), and the first tick
// comes when it has. Whoever waits for the page to run waits for the panel's `fps` line as well.
if (import.meta.env.DEV) {
  const { graphics, avatars, blocks, content, interiors, controls, network } = world;
  const mv = {
    world: graphics,
    engine: world,
    avatars,
    blocks,
    content,
    interiors,
    controls,
    blob: (hash: string) => network.blob(hash),
    get visits() {
      if (network.identity !== undefined) blocks.visits(network.visits());
      return blocks.list().flatMap(({ host, owner, visit }) => (visit ? [{ host, owner, status: visit }] : []));
    },
  };
  Object.assign(window, { mv });
}
