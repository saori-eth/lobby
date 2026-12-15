// Holds its visitor and walks them round a square, for the tests of control and for measuring the time
// from a key to the picture.
import * as THREE from 'three';
import { scene, world, control } from 'mv';

const SIDE = 4, SPEED = 2;   // metres, metres a second
let c = null, body, along = 0, size;

export function init(block) {
  size = block.size;
  world.set({ toneMapping: 'none' });
  scene.add(new THREE.HemisphereLight(0xffffff, 0x404040, 2));
  body = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.8, 0.4), new THREE.MeshStandardMaterial({ color: 0x33aaff }));
  scene.add(body);
}

export function enter() {
  along = 0;
  c = control.take();
}

export function frame(f) {
  body.visible = c !== null && c.held;
  if (!body.visible) return;
  along = (along + SPEED * f.delta) % (4 * SIDE);
  const side = Math.floor(along / SIDE), t = (along % SIDE) - SIDE / 2;
  let [x, z] = [[t, -SIDE / 2], [SIDE / 2, t], [-t, SIDE / 2], [-SIDE / 2, -t]][side];
  // E walks the visitor out through the +Z wall, into the half metre where the page steps out.
  if (f.input.down('KeyE')) [x, z] = [0, size[2] / 2 + 0.45];
  c.player.position.set(x, 0, z);
  c.player.yaw = -side * Math.PI / 2 - Math.PI / 2;
  body.position.set(x, 0.4, z);
  body.rotation.y = c.player.yaw;
  // Space turns the body red in the same answer: what the time from a key to the picture is read by.
  body.material.color.set(f.input.down('Space') ? 0xff3333 : 0x33aaff);
  c.camera.position.set(x, 3, Math.min(size[2] / 2, z + 4));
  c.camera.lookAt(body.position);
  c.camera.fov = 50;
}

export function leave() {
  c = null;
}
