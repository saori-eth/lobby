// A program whose init never returns, for the wall's tests: the page must stay usable, and giving the
// program up must remove its sandbox.
import * as THREE from 'three';
import { scene, flush } from 'mv';

export function init() {
  scene.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial()));
  flush();
  let n = 0;
  for (;;) n = (n + 1) % 1000;
}
