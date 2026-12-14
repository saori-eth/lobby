import * as THREE from 'three';
import { createAvatars, spareAvatar } from './avatars';
import { spareChunk } from './blueprint/material';
import { createBubbles, spareBubble, type BubbleInfo } from './bubbles';
import { createContent, spareContent } from './content';
import { createControls } from './controls';
import { hud } from './hud';
import { connect, type Net, type VisitStatus } from './net';
import { CELL_SIZE, createWorld } from './world';

hud('node', 'starting');
hud('gpu', 'starting');
const world = await createWorld().catch((error: unknown) => {
  hud('gpu', `failed to start: ${error}`);
  throw error;
});
hud('gpu', world.backend);
const controls = createControls(world.rig, world.camera, world.renderer.domElement);
const avatars = createAvatars(world.scene);
const bubbles = createBubbles(world.scene);

let net: Net | null = null;
// What stands in a bubble is built from the blobs the state machine holds, which it gives by name once
// there is one. `?safemode` in the address has no blueprint's code run at all: every thing in a bubble
// keeps its box, which is the way back in when somebody's code takes the page down.
const content = createContent(world.scene, bubbles, {
  blob: (hash) => net?.blob(hash),
  safemode: new URLSearchParams(location.search).has('safemode'),
});
connect({
  nodeReady() {},
  nodeLost() {},
  peerJoined: (peer, identity) => avatars.join(peer, identity),
  peerPose: (peer, pose, time, interval) => avatars.pose(peer, pose, time, interval),
  peerLeft: (peer) => avatars.leave(peer),
  // What is drawn of a bubble's content stands in the bubble's box, so it is placed again whenever the
  // box may have changed.
  bubbleSeen(host, owner, bounds) {
    bubbles.seen(host, owner, bounds);
    content.placed(host);
  },
  bubbleGone(host) {
    bubbles.gone(host);
    content.placed(host);
  },
  visitsChanged: (visits) => bubbles.visits(visits),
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
    hud('me', `${connected.identity.slice(0, 8)} / ${connected.key.slice(0, 8)}`);
  },
  (error) => hud('node', `failed to start: ${error}`),
);

// What an avatar, a bubble's box, a scene's boxes and a chunk of what stands in them are drawn with is
// built before the first frame and kept, so that nobody's arrival costs a long frame (see `World.keep`).
// The node is being found meanwhile.
await world.keep(spareAvatar(), spareBubble(), spareContent(), spareChunk());

// The local pose, in the layout crates/client-web describes: where the rig stands, how it moves,
// and the head (the camera) in the world. A desktop has no tracked hands, so both stay unset.
const pose = new Float32Array(29);
const headPosition = new THREE.Vector3();
const headRotation = new THREE.Quaternion();

function sendPose(): void {
  if (!net) return;
  world.rig.position.toArray(pose, 0);
  controls.velocity.toArray(pose, 3);
  world.camera.getWorldPosition(headPosition).toArray(pose, 6);
  world.camera.getWorldQuaternion(headRotation).toArray(pose, 9);
  net.setPose(pose);
}

/** What the panel says of a bubble whose node refused this client's visit, by the reason. */
const REFUSED: Partial<Record<VisitStatus, string>> = {
  full: 'is full',
  'too-many': 'is one too many',
  'no-bubble': 'is not there',
};

/**
 * The panel's line about bubbles: how many are near, and how this client stands with them. Each bubble is
 * named once, also the one the avatar is inside. A visit that is asked for or waits to be is not named:
 * the answer follows in a moment, or the state machine asks again in a few seconds.
 */
function bubblesLine(): string {
  const whose = (bubble: BubbleInfo) => `${bubble.owner.slice(0, 8)}'s`;
  const refused = (bubble: BubbleInfo) => bubble.visit && REFUSED[bubble.visit];
  const parts = [`${bubbles.count()} near`];
  const inside = bubbles.at(world.rig.position);
  if (inside) {
    const why = refused(inside);
    const how = inside.visit === 'visiting' ? ', visiting' : why ? `, which ${why}` : '';
    parts.push(`inside ${whose(inside)}${how}`);
  }
  const others = bubbles.list().filter((bubble) => bubble !== inside);
  const visiting = others.filter((bubble) => bubble.visit === 'visiting');
  if (visiting.length) parts.push(`visiting ${visiting.map(whose).join(', ')}`);
  for (const bubble of others) {
    const why = refused(bubble);
    if (why) parts.push(`${whose(bubble)} ${why}`);
  }
  return parts.join(' · ');
}

// For poking at the running world from the browser's console. `mv.visits` is every bubble this
// client visits, asks to visit or waits to ask for, with where the visit stands (`VisitStatus` in
// ./net), read from the state machine as it is asked for. `mv.content.list()` is what is known of the
// content of each visited bubble (`ContentInfo` in ./content): what has arrived, how the build of its
// entities stands and why a build failed, which the page shows nowhere else. `mv.blob(hash)` is the bytes
// of a blob that has arrived.
if (import.meta.env.DEV) {
  const mv = {
    world,
    avatars,
    bubbles,
    content,
    controls,
    blob: (hash: string) => net?.blob(hash),
    get visits() {
      if (net) bubbles.visits(net.visits());
      return bubbles.list().flatMap(({ host, owner, visit }) => (visit ? [{ host, owner, status: visit }] : []));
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
  controls.update(delta);
  world.update();
  world.scene.updateMatrixWorld();
  sendPose();
  avatars.update(time / 1000, delta);
  bubbles.update(delta);
  world.renderer.render(world.scene, world.camera);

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
      bubbles.visits(net.visits());
      hud('bubbles', bubblesLine());
      hud('content', content.line());
    }
    frames = 0;
    since = 0;
  }
});
