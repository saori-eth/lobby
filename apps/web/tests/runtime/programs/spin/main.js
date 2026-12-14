// A program that never returns from its second frame(), for the wall's tests: the page must go on at
// its own frame rate with the last picture it was sent, and closing must remove the sandbox.
import * as THREE from 'three';
import { scene, world } from 'mv';

let box;
let frames = 0;
export function init() {
  world.set({ toneMapping: 'none' });
  scene.add(new THREE.HemisphereLight(0xffffff, 0x404040, 2));
  box = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial({ color: 0x33aaff }));
  box.position.set(0, 1, 0);
  scene.add(box);
}
export function frame() {
  frames += 1;
  box.rotation.y += 0.1;
  if (frames < 30) return;
  console.log('spin: looping for ever now');
  let n = 0;
  for (;;) n = (n + 1) % 1000;
}
