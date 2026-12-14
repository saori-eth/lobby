// A program whose init throws, for the wall's tests: the page must show a failed interior with the message.
import * as THREE from 'three';
import { scene } from 'mv';

export function init() {
  scene.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial()));
  throw new Error('boom: the street is closed today');
}
