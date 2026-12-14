// An honest small program, for the wall's tests (tests/runtime/wall.mjs): what the page's frames are
// held against. A lit floor and a box that turns.
import * as THREE from 'three';
import { scene, world } from 'mv';

let box;
export function init() {
  world.set({ toneMapping: 'none' });
  scene.add(new THREE.HemisphereLight(0xffffff, 0x404040, 2));
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(12, 12), new THREE.MeshStandardMaterial({ color: 0x556677 }));
  floor.rotation.x = -Math.PI / 2;
  scene.add(floor);
  box = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial({ color: 0xffaa33 }));
  box.position.set(0, 1, 0);
  scene.add(box);
}
export function frame({ time }) {
  box.rotation.y = time;
}
