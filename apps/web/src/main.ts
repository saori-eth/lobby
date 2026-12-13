import * as THREE from 'three';
import { createAvatars } from './avatars';
import { createControls } from './controls';
import { hud } from './hud';
import { connect, type Net } from './net';
import { CELL_SIZE, createWorld } from './world';

const world = createWorld();
const controls = createControls(world.rig, world.camera, world.renderer.domElement);
const avatars = createAvatars(world.scene);

let net: Net | null = null;
hud('node', 'starting');
connect({
  nodeReady() {},
  nodeLost() {},
  peerJoined: (peer, identity) => avatars.join(peer, identity),
  peerPose: (peer, pose, time, interval) => avatars.pose(peer, pose, time, interval),
  peerLeft: (peer) => avatars.leave(peer),
}).then(
  (connected) => {
    net = connected;
    hud('me', `${connected.identity.slice(0, 8)} / ${connected.key.slice(0, 8)}`);
  },
  (error) => hud('node', `failed to start: ${error}`),
);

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

// For poking at the running world from the browser's console.
if (import.meta.env.DEV) Object.assign(window, { mv: { world, avatars, controls } });

const timer = new THREE.Timer();
timer.connect(document);
let frames = 0;
let since = 0;

world.renderer.setAnimationLoop((time) => {
  timer.update(time);
  const delta = Math.min(timer.getDelta(), 0.1);
  controls.update(delta);
  world.update();
  world.scene.updateMatrixWorld();
  sendPose();
  avatars.update(time / 1000, delta);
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
    }
    frames = 0;
    since = 0;
  }
});
