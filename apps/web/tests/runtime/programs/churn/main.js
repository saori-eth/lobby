// A program that floods as far as a program can, for the wall's tests. It cannot post to the page: the
// runtime took postMessage away. What it can do is make the runtime send much: every frame it throws
// away 900 meshes, each with a geometry of its own, and 100 materials, and makes new ones (all within
// the page's limits, so that the page is asked to make every one); it redraws a canvas texture, which
// shows how many frames the program has had, calls flush() two hundred times and logs two hundred
// lines. The page's frames must stay where they were, or the sandbox must be ended cleanly.
import * as THREE from 'three';
import { scene, world, flush } from 'mv';

const COUNT = 900;
let things = [];
let materials = [];
let canvas;
let sign;
let frames = 0;

function remake() {
  for (const thing of things) {
    scene.remove(thing);
    thing.geometry.dispose();
  }
  for (const material of materials) material.dispose();
  things = [];
  materials = [];
  for (let i = 0; i < 100; i += 1) materials.push(new THREE.MeshStandardMaterial({ color: Math.random() * 0xffffff }));
  for (let i = 0; i < COUNT; i += 1) {
    const thing = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.2 + Math.random() * 0.3, 0.2), materials[i % 100]);
    thing.position.set((i % 30) * 0.4 - 6, 0.2, Math.floor(i / 30) * 0.4 - 6);
    scene.add(thing);
    things.push(thing);
  }
}

export function init() {
  world.set({ toneMapping: 'none' });
  scene.add(new THREE.HemisphereLight(0xffffff, 0x404040, 2));
  canvas = new OffscreenCanvas(512, 512);
  sign = new THREE.Mesh(new THREE.PlaneGeometry(4, 4), new THREE.MeshBasicMaterial({ map: new THREE.CanvasTexture(canvas) }));
  sign.position.set(0, 3, -6);
  scene.add(sign);
  remake();
}

export function frame() {
  frames += 1;
  remake();
  const pen = canvas.getContext('2d');
  pen.fillStyle = `hsl(${frames % 360} 80% 50%)`;
  pen.fillRect(0, 0, 512, 512);
  pen.fillStyle = '#000';
  pen.font = '160px sans-serif';
  pen.fillText(String(frames), 40, 300);
  sign.material.map.needsUpdate = true;
  for (let i = 0; i < 200; i += 1) flush();
  for (let i = 0; i < 200; i += 1) console.log('churn', frames, i);
}
