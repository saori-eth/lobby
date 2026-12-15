import * as THREE from 'three';
import type { Drive } from 'mv-engine/avatar/avatar';
import { createGreeting } from 'mv-engine/avatar/greeting';
import { createAvatars, spareAvatar } from 'mv-engine/systems/Avatars';
import { spareChunk } from 'mv-engine/blueprint/material';
import { createBlocks, spareBlock, type BlockInfo } from 'mv-engine/systems/Blocks';
import { createContent, spareContent } from 'mv-engine/systems/Content';
import { createControls } from 'mv-engine/systems/Controls';
import { programOf } from './dev-program';
import { createFollowView } from 'mv-engine/systems/Follow';
import { hud } from 'mv-engine/systems/Hud';
import { createInteriors } from 'mv-engine/systems/Interiors';
import { connect, type Net, type VisitStatus } from 'mv-engine/systems/Network';
import { CELL_SIZE } from 'mv-engine/lib/grid';
import { createWorld } from 'mv-engine/systems/Graphics';

hud('node', 'starting');
hud('gpu', 'starting');
const world = await createWorld().catch((error: unknown) => {
  hud('gpu', `failed to start: ${error}`);
  throw error;
});
hud('gpu', world.backend);
const controls = createControls(world.rig, world.camera, world.renderer.domElement);
const blocks = createBlocks(world.scene);
const avatars = createAvatars(world.scene, blocks);
const view = createFollowView(world, blocks);
// A block that has a program is another world inside: once the visitor has stepped through its wall,
// the frame draws its interior in place of this world (see mv-engine/systems/Interiors). Which block has one is the
// dev world's own table for now.
const interiors = createInteriors(world, blocks, (block) => programOf(block.owner), (text) => hud('interior', text));

let net: Net | null = null;
// What stands in a block is built from the blobs the state machine holds, which it gives by name once
// there is one. `?safemode` in the address has no blueprint's code run at all: every thing in a block
// keeps its box, which is the way back in when somebody's code takes the page down.
const content = createContent(world.scene, blocks, {
  blob: (hash) => net?.blob(hash),
  safemode: new URLSearchParams(location.search).has('safemode'),
});
connect({
  nodeReady() {},
  nodeLost() {},
  peerJoined: (peer, identity) => avatars.join(peer, identity),
  peerPose: (peer, pose, time, interval) => avatars.pose(peer, pose, time, interval),
  peerLeft: (peer) => avatars.leave(peer),
  // What is drawn of a block's content stands in the block's box, so it is placed again whenever the
  // box may have changed.
  blockSeen(host, owner, bounds) {
    blocks.seen(host, owner, bounds);
    content.placed(host);
  },
  blockGone(host) {
    blocks.gone(host);
    content.placed(host);
  },
  visitsChanged: (visits) => blocks.visits(visits),
  sceneKnown: (host, scene, ready) => content.known(host, scene, ready),
  sceneProgress: (host, progress) => content.progress(host, progress),
  entitiesReady: (host, ready) => content.ready(host, ready),
  sceneComplete: (host) => content.complete(host),
  sceneRefused: (host, why) => content.refused(host, why),
  sceneStalled: (host) => content.stalled(host),
  sceneGone: (host) => content.gone(host),
}).then(
  (connected) => {
    net = connected;
    view.identify(net.identity);
    hud('me', `${connected.identity.slice(0, 8)} / ${connected.key.slice(0, 8)}`);
  },
  (error) => hud('node', `failed to start: ${error}`),
);

// What an avatar, a block's box, a scene's boxes and a chunk of what stands in them are drawn with is
// built before the first frame and kept, so that nobody's arrival costs a long frame (see `World.keep`).
// The node is being found meanwhile.
await world.keep(spareAvatar(), spareBlock(), spareContent(), spareChunk());

// The local pose, in the layout crates/client-web describes: where the rig stands, how it moves,
// the head in the world and, while waving, the right wrist.
const pose = new Float32Array(29);
const headPosition = new THREE.Vector3();
const headRotation = new THREE.Quaternion();

const greeting = createGreeting();
const local: Drive = {
  position: world.rig.position,
  head: { position: headPosition, rotation: headRotation },
  left: null,
  right: null,
};

function sendPose(now: number): void {
  world.rig.position.toArray(pose, 0);
  controls.velocity.toArray(pose, 3);
  world.camera.getWorldPosition(headPosition).toArray(pose, 6);
  world.camera.getWorldQuaternion(headRotation).toArray(pose, 9);
  local.right = greeting(now, world.rig, world.camera.position.y);
  pose[21] = Number(local.right !== null);
  if (local.right) {
    local.right.position.toArray(pose, 22);
    local.right.rotation.toArray(pose, 25);
  }
  net?.setPose(pose);
}

/** What the panel says of a block whose node refused this client's visit, by the reason. */
const REFUSED: Partial<Record<VisitStatus, string>> = {
  full: 'is full',
  'too-many': 'is one too many',
  'no-block': 'is not there',
};

/**
 * The panel's line about blocks: how many are near, and how this client stands with them. Each block is
 * named once, also the one the avatar is inside. A visit that is asked for or waits to be is not named:
 * the answer follows in a moment, or the state machine asks again in a few seconds.
 */
function blocksLine(): string {
  const whose = (block: BlockInfo) => `${block.owner.slice(0, 8)}'s`;
  const refused = (block: BlockInfo) => block.visit && REFUSED[block.visit];
  const parts = [`${blocks.count()} near`];
  const inside = blocks.at(world.rig.position);
  if (inside) {
    const why = refused(inside);
    const how = inside.visit === 'visiting' ? ', visiting' : why ? `, which ${why}` : '';
    parts.push(`inside ${whose(inside)}${how}`);
  }
  const others = blocks.list().filter((block) => block !== inside);
  const visiting = others.filter((block) => block.visit === 'visiting');
  if (visiting.length) parts.push(`visiting ${visiting.map(whose).join(', ')}`);
  for (const block of others) {
    const why = refused(block);
    if (why) parts.push(`${whose(block)} ${why}`);
  }
  return parts.join(' · ');
}

// For poking at the running world from the browser's console. `mv.visits` is every block this
// client visits, asks to visit or waits to ask for, with where the visit stands (`VisitStatus` in
// mv-engine/systems/Network), read from the state machine as it is asked for. `mv.content.list()` is what is known of the
// content of each visited block (`ContentInfo` in mv-engine/systems/Content): what has arrived, how the build of its
// entities stands and why a build failed, which the page shows nowhere else. `mv.interiors.list()` is how
// each block's interior stands (`InteriorInfo` in mv-engine/systems/Interiors). `mv.blob(hash)` is the bytes of a blob that
// has arrived.
if (import.meta.env.DEV) {
  const mv = {
    world,
    avatars,
    blocks,
    content,
    interiors,
    controls,
    blob: (hash: string) => net?.blob(hash),
    get visits() {
      if (net) blocks.visits(net.visits());
      return blocks.list().flatMap(({ host, owner, visit }) => (visit ? [{ host, owner, status: visit }] : []));
    },
  };
  Object.assign(window, { mv });
}

const timer = new THREE.Timer();
timer.connect(document);
let frames = 0;
let since = 0;

void world.renderer.setAnimationLoop((time) => {
  timer.update(time);
  const delta = Math.min(timer.getDelta(), 0.1);
  controls.update(delta, !blocks.at(world.rig.position));
  world.update();
  world.scene.updateMatrixWorld();
  sendPose(time / 1000);
  avatars.update(time / 1000, delta);
  blocks.update(delta);
  // Inside a block's interior that is what is drawn, and the world is not. Everything else of the frame
  // goes on as it does outside.
  const camera = view.update(local, delta);
  const inside = interiors.draw(time / 1000, delta);
  document.body.classList.toggle('inside', inside);
  if (!inside) world.renderer.render(world.scene, camera);

  frames += 1;
  since += delta;
  if (since >= 0.5) {
    const { x, z } = world.rig.position;
    hud('fps', (frames / since).toFixed(0));
    hud('position', `${x.toFixed(1)}, ${z.toFixed(1)}`);
    hud('cell', `${Math.floor(x / CELL_SIZE)}, ${Math.floor(z / CELL_SIZE)}`);
    if (net) {
      const stats = net.stats();
      hud('node', stats.node);
      hud('links', `${stats.links} open${stats.opening ? `, ${stats.opening} opening` : ''}`);
      hud('peers', `${avatars.count()} joined`);
      hud('poses/s', (avatars.takePoseCount() / since).toFixed(0));
      blocks.visits(net.visits());
      hud('blocks', blocksLine());
      hud('content', content.line());
    }
    frames = 0;
    since = 0;
  }
});
