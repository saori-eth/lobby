// A room that takes its time to get ready, or fails to (the case `wall` of tests/page.mjs, which writes
// another word below). It has no outside.
import * as THREE from 'three';
import { scene, world } from 'mv';

const GETS_READY = 'slowly'; // or 'at once', or 'never'

export async function init() {
  if (world.isHost) return;
  scene.background = new THREE.Color(0x203040);
  scene.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial()));
  if (GETS_READY === 'never') throw new Error('broken on demand');
  if (GETS_READY === 'slowly') await new Promise((done) => setTimeout(done, 3000));
}
