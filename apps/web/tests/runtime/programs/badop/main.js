// A program whose surfaces are not what the page allows, for the wall's tests. Three balls in a row,
// from the left (-x) to the right:
//
//   left    an honest green one;
//   middle  one whose colour names an operation outside the page's table: a program cannot write
//           that through 'three/tsl', so it reaches into the kit's record and changes the name. The
//           gate must refuse the material: drawn plain magenta, and reported;
//   right   one whose colour is a ShaderMaterial of the program's own: never sent, plain magenta.
//
// And the sky is a table that names an unknown operation too: refused, the background stays plain.
import * as THREE from 'three';
import { color, positionWorld, sin, vec3 } from 'three/tsl';
import { scene, world } from 'mv';

export function init() {
  world.set({ toneMapping: 'none' });
  scene.background = new THREE.Color(0x101820);
  scene.add(new THREE.HemisphereLight(0xffffff, 0xffffff, 3));
  const ball = new THREE.SphereGeometry(0.8, 32, 16);

  const honest = new THREE.MeshStandardMaterial();
  honest.colorNode = color(0x00ff00);
  const left = new THREE.Mesh(ball, honest);
  left.position.set(-2.5, 1.5, 0);

  const tampered = new THREE.MeshStandardMaterial();
  const node = sin(positionWorld.y).mul(vec3(0, 0, 1));
  // The kit's record of an operation: whichever own field holds the name 'mul' is given another.
  for (const key of Object.keys(node)) if (node[key] === 'mul') node[key] = 'wgslFn';
  tampered.colorNode = node;
  const middle = new THREE.Mesh(ball, tampered);
  middle.position.set(0, 1.5, 0);

  const right = new THREE.Mesh(ball, new THREE.ShaderMaterial({ fragmentShader: 'void main() { gl_FragColor = vec4(0.0, 0.0, 1.0, 1.0); }' }));
  right.position.set(2.5, 1.5, 0);

  scene.add(left, middle, right);

  const sky = vec3(0, 0, 1).add(positionWorld.y);
  for (const key of Object.keys(sky)) if (sky[key] === 'add') sky[key] = 'eval';
  scene.backgroundNode = sky;
}
