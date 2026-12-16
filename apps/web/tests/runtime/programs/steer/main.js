// A program that holds its visitor on demand, for measuring how long a key and a turn of the mouse
// take to the picture (tests/runtime/control-lag.mjs) and for the cases `steer`, `endings` and `through`
// of tests/page.mjs.
//
// It draws one wall across the middle of its box, black to the left and white to the right, so that
// whoever stands just left of the line and faces it sees white in the middle of the picture as soon
// as they have moved or turned a little to the right.
//
//   T  takes the visitor, or lets them go
//   R  puts a visitor it holds back to where it took them
//   B  keeps the program busy for 400 ms, which is a silence
//   G  stands a visitor it holds in a corner, past the walls by less than lets them out, and asks for a
//      kilometre of height, until it takes them anew
//   L  forbids flight, or allows it again
//   X  throws in every frame from then on
//   H  never comes back
//
// A visitor it holds sees through their own eyes and walks by `f.input.move` at 2 m/s from the first
// frame on, along the box's axes whichever way they look: forwards is -Z.
import * as THREE from 'three';
import { scene, world, control } from 'mv';

const EYE = 1.6;
const SPEED = 2;
const start = new THREE.Vector3();
let c = null;
let far = false;
let broken = false;
let flies = true;
let half;

export function init(block) {
  half = block.size[2] / 2;
  world.set({ toneMapping: 'none' });
  for (const [side, color] of [[-1, 0x000000], [1, 0xffffff]]) {
    const wall = new THREE.Mesh(new THREE.PlaneGeometry(4, 4), new THREE.MeshBasicMaterial({ color }));
    wall.position.set(side * 2, 2, 0);
    scene.add(wall);
  }
}

export function frame(f) {
  if (f.input.pressed('KeyT')) {
    if (c?.held) c.release();
    else {
      c = control.take();
      far = false;
      start.set(...f.me.position);
      c.player.position.copy(start);
    }
  }
  if (f.input.pressed('KeyL')) world.set({ fly: (flies = !flies) });
  if (f.input.pressed('KeyB')) for (const until = performance.now() + 400; performance.now() < until; );
  if (f.input.pressed('KeyH')) for (;;);
  if (f.input.pressed('KeyX')) broken = true;
  if (broken) throw new Error('broken on demand');
  if (!c?.held) return;
  if (f.input.pressed('KeyG')) far = true;
  if (far) {
    c.player.position.set(half + 0.25, 1000, half + 0.25);
    c.player.yaw = 1000;
    return;
  }
  const { position } = c.player;
  if (f.input.pressed('KeyR')) position.copy(start);
  const [x, y] = f.input.move;
  position.x += x * SPEED * f.delta;
  position.z -= y * SPEED * f.delta;
  // The page holds the feet to half a metre past the wall, and the camera to the box.
  position.z = Math.min(position.z, half + 0.45);
  c.camera.position.set(position.x, EYE, Math.min(position.z, half));
  c.camera.quaternion.set(...f.me.head.rotation);
  c.camera.fov = 70;
}

export function leave() {
  c = null;
}
