// The page: a visitor's world, made of the engine's systems and started here.

import './trusted'; // first: the page's Trusted Types policy
import { createBlobStore } from 'mv-engine/extras/stores/BlobStore';
import { createFileDownloads } from 'mv-engine/extras/transport/FileDownloads';
import { avatarCache } from 'mv-engine/extras/transport/AvatarCache';
import { createFilesFrame, hostReach } from 'mv-engine/extras/transport/FilesFrame';
import { createClientWorld } from 'mv-engine/createClientWorld';
import { parseStart } from 'mv-engine/extras/world/parseStart';
import { browserSeed } from 'mv-engine/extras/nostr/AccountStore';
import { browserTransport } from 'mv-engine/extras/transport/BrowserTransport';
import { followWorld, listBeside, readAreas } from 'mv-engine/extras/world/WorldList';
import worldFile, { nodes, relays } from '../../../world.json';
import { sky } from './sky';

const asked = new URLSearchParams(location.search);
// The page signs in to the nodes that world.json at the top of the repository lists. In the development
// world it signs in to that world's node instead, whatever the file says: scripts/dev.sh says so with
// MV_DEV_WORLD, and a dev server takes it to be so as long as the file lists no node.
const devWorld = import.meta.env.MV_DEV_WORLD || (import.meta.env.DEV && nodes.length === 0);
// The areas of the world, if the file has any: the rest of their rules is checked as the network begins, which
// fails if they break one (see mv-engine/extras/world/WorldList).
const areas = devWorld ? [] : readAreas(worldFile, 'world.json');

// The files of the blocks this browser has visited, kept so that their hosts are asked for nothing but
// what has changed (see mv-engine/extras/stores/BlobStore).
const keptBlobs = createBlobStore();
if (asked.has('forget')) void keptBlobs.clear();

// Forget once, including on a reload from the tablet. Refreshing the page later
// must not repeat it or leak the flag into a shared address.
if (asked.has('forget')) {
  const cleaned = new URL(location.href);
  cleaned.searchParams.delete('forget');
  history.replaceState(null, '', cleaned);
}

// The page's own I/O to the node and the peers.
// `?direct` in the address also tries every link directly, which tells the peers this machine's addresses: for tests
// and for comparing the two ways. By default only standalone hosts use direct links.
// The hosts of blocks, and the caches of avatar files, are reached through a frame of their own, as the page itself may
// connect to the world's servers alone.
const hosts = createFilesFrame();
const transport = browserTransport({ nodes: devWorld ? undefined : nodes, areas, reachHost: hostReach(hosts), fetchCached: avatarCache(hosts), ...(asked.has('direct') ? { direct: true } : {}) });

export const world = createClientWorld();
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
  sky,
  // The person this browser remembers being, whose seed phrase this is. Who that
  // is is read as the network begins: in a browser that refuses its storage the network fails to start
  // and says so in the panel, and the world is drawn all the same.
  // `?node=<id>@<ws url>`, once or several times, names the nodes to sign in to in place of those above.
  transport,
  seed: browserSeed,
  keptBlobs,
  // The files of a block come over HTTPS where its host serves them so, and over the link to it where not.
  downloads: createFileDownloads(hosts),
  // `?at=<x>,<z>` or `?at=<x>,<z>,<degrees>` has the person start there, looking that far to the left of -Z.
  start: parseStart(asked.get('at')),
  // `?safemode` in the address has nobody's program run at all: every block is its plain box, which
  // is the way back in when somebody's code takes the page down. A block's program comes from the
  // block's host and from nowhere else (see mv-engine/systems/ClientPrograms): it draws what the block
  // looks like from the street, and it is another world inside, which the frame draws in place of
  // this one once the visitor has stepped through the wall (see mv-engine/systems/ClientInteriors).
  safemode: asked.has('safemode'),
  // `?forget` has this browser forget what it remembers of the blocks it has drawn: the outsides it
  // keeps so that a block seen again is drawn at once (see mv-engine/extras/block/OutsideCache), and their files,
  // above. Both are also a list of where it has been.
  forgetOutsides: asked.has('forget'),
  // The Nostr relays that keep who people are and whom they follow (mv-engine/systems/ClientAccount). A dev server writes to
  // none but those MV_DEV_RELAYS names, a comma between two, so that no test and no trial puts its accounts on the public ones.
  relays: import.meta.env.DEV ? (import.meta.env.MV_DEV_RELAYS ?? '').split(',').filter(Boolean) : relays,
});

// A page that goes by the list it was made with takes the one that lies beside it from now on, at once and as
// it changes: the server puts a newer one there (../vite.config.ts), and a page stays open for days.
if (!devWorld && nodes.length > 0 && !asked.has('node')) {
  followWorld({
    url: listBeside(location.href),
    onNodes: (list, _api, areas) => world.network.setNodes(list, areas),
    report: (line) => console.warn(line),
    // The rules of areas are checked by the network's module.
    ready: world.network.loaded,
  });
}

// For poking at the running world from the browser's console. `mv.engine` is the world itself, with
// every system by its key, and `mv.world` is what draws it (`ClientGraphics` in mv-engine/systems/ClientGraphics):
// the renderer, the camera and its rig. `mv.stage.scene` is the scene of the outside world (`ClientStage` in
// mv-engine/systems/ClientStage), `mv.entities` the people, the blocks and their programs nearby (`ClientEntities` in
// mv-engine/systems/ClientEntities), and `mv.player` the person at this page among them. `mv.visits` is every block this client visits, asks
// to visit or waits to ask for, with where the visit stands (`VisitStatus` in
// mv-engine/systems/Network), read from the state machine as it is asked for. `mv.content.list()` is
// what has arrived of each visited block's program (`ContentInfo` in mv-engine/systems/ClientContent),
// `mv.programs.list()` how each program stands and what came of its outside (`ProgramInfo` in
// mv-engine/systems/ClientPrograms), `mv.outsides.list()` the outsides that are drawn (`OutsideInfo` in
// mv-engine/systems/ClientOutsides), and `mv.interiors.list()` how each block's interior stands
// (`InteriorInfo` in mv-engine/systems/ClientInteriors). `mv.blob(hash)` is the bytes of a blob that has
// arrived, and `mv.keptBlobs.held()` how much is kept of the blocks' files for the next visit.
//
// `mv` is there once every system has been started, which is a moment before the world ticks: the
// renderer is still building what the spares are drawn with then (`ClientGraphics.start`), and the first tick
// comes when it has. The arrival overlay waits for the neighbourhood and its first rendered frame.
if (import.meta.env.DEV) {
  const { graphics, stage, entities, content, programs, outsides, interiors, controls, network, account, follows, chat } = world;
  const mv = {
    world: graphics,
    engine: world,
    stage,
    entities,
    content,
    programs,
    outsides,
    interiors,
    controls,
    account,
    follows,
    chat,
    player: entities.player,
    blob: (hash: string) => network.blob(hash),
    keptBlobs,
    get visits() {
      if (network.identity !== undefined) entities.visitsChanged(network.visits());
      return [...entities.blocks.values()].flatMap(({ host, owner, visit }) => (visit ? [{ host, owner, status: visit }] : []));
    },
  };
  Object.assign(window, { mv });
}
