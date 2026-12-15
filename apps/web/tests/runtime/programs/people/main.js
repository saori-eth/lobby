// A plain dark room, for looking at the other people inside (the cases `others` and `unknown` of tests/page.mjs).
//
//   P  takes the other people out of the picture, or brings them back
//
// While they are out the program draws them itself: a mark for each, under the floor, where a test finds
// it in the scene and no picture shows it.
import * as THREE from 'three';
import { scene, world } from 'mv';

let shown = true;
const marks = [];

export function init() {
  world.set({ toneMapping: 'aces' });
  scene.background = new THREE.Color(0x101418);
  scene.add(new THREE.HemisphereLight(0xffffff, 0x404040, 1));
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(8, 8), new THREE.MeshStandardMaterial({ color: 0x30343a }));
  floor.rotation.x = -Math.PI / 2;
  scene.add(floor);
  const box = new THREE.BoxGeometry(0.1, 0.1, 0.1), paint = new THREE.MeshBasicMaterial();
  for (let i = 0; i < 4; i += 1) scene.add((marks[i] = new THREE.Mesh(box, paint)));
}

export function frame(f) {
  if (f.input.pressed('KeyP')) {
    shown = !shown;
    world.set({ people: shown });
  }
  marks.forEach((mark, at) => {
    const other = shown ? undefined : f.others[at];
    mark.visible = other !== undefined;
    if (other) mark.position.set(other.position[0], -1, other.position[2]);
  });
}
