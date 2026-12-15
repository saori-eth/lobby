// The program of tests/runtime/outside.mjs: an outside drawn from several files with every kind of
// call the mesh writer has, and with the numbers the block hands out in place of chance. The test
// runs it twice, once in the sandbox worker and once under Node, and the two meshes must be the same
// bytes. Its init is never run there: it stands for the inside a program usually has beside its
// outside, which is why this file imports 'three' and 'mv' at its top like any other.
import * as THREE from 'three';
import { scene } from 'mv';
import { COLOURS, fence } from './fence.js';
import { tower } from './parts/tower.js';

export function outside(mesh, block) {
  const [w, h, d] = block.size;
  const { random } = block;
  mesh.box(0, 0.1, 0, w - 1, 0.2, d - 1, COLOURS.ground);
  // Six towers, each where the block's numbers put it and as high as they say.
  for (let n = 0; n < 6; n += 1) {
    mesh.push((random() - 0.5) * (w - 6), 0.2, (random() - 0.5) * (d - 6), random() * Math.PI);
    tower(mesh, 2 + random() * (h - 5), random);
    mesh.pop();
  }
  fence(mesh, (w - 1.2) / 2, (d - 1.2) / 2);
}

export function init() {
  scene.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial({ color: COLOURS.ground })));
}
