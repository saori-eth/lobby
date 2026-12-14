// The street's port checked by itself: dev/blocks/street/main.js, which is written for the sandbox,
// run in this page with no wall and no runtime, and drawn with three's own means.
//
// A sandboxed program imports 'three' (three's core), 'three/tsl' (the node kit) and 'mv'. Here its
// file is read as text, those three names are rewritten to the stand-ins beside this file
// (shim-three.mjs, shim-tsl.mjs, shim-mv.mjs), and the result is imported. The stand-ins are three
// itself: real node materials, three's reflector for `mirror`, a real pass and three's bloom for
// `sceneColor` and `bloom`; and this file carries out what the program asked of `world.set` the way
// stage 1's program.js did it itself (a PMREM of the environment's scene, a pipeline that ends in tone
// mapping and sRGB). So a picture taken here differs from stage 1's only by what the port changed, and
// a difference seen later through the wall, and not here, is the runtime's.
//
//   street-shim.html                 the port, from the hero view
//   street-shim.html?stage1          program.js instead, drawn by the same page: the picture to compare with
//   ...&view=<name>                  one of the street's views (program.js `views`), or `entry`
//   ...&t=<seconds>                  the weather stands still at this time
//   ...&webgl                        WebGL 2
//
// The camera is placed in the frame each of the two has: program.js is given its views as they are (the
// page of stage 1 turns the camera), main.js is given them turned into the box's frame, which is where
// a visitor's eye is for a sandboxed program. street-views.mjs takes the pictures and compares them.
import * as THREE from 'three/webgpu';
import { port } from './shim-port.mjs';
import { state } from './shim-state.mjs';

const query = new URLSearchParams(location.search);
const say = (text) => { document.getElementById('say').textContent = text; };

/** The street's frame of stage 1 to the box's: three quarter turns to the left about the middle of the floor. */
const boxed = ([x, y, z]) => [-z, y, x];

/** The renderer as the world makes it (src/world.ts): linear output, no tone mapping, no shadow maps. */
async function makeRenderer() {
  const { gpu } = navigator;
  const renderer = new THREE.WebGPURenderer({ antialias: true, alpha: false, powerPreference: 'high-performance', forceWebGL: query.has('webgl') || gpu === undefined || (await gpu.requestAdapter()) === null });
  renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5));
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.setClearColor(new THREE.Color().setHex(0x000205, THREE.LinearSRGBColorSpace));
  document.body.appendChild(renderer.domElement);
  await renderer.init();
  return renderer;
}

async function main() {
  const stage1 = query.has('stage1');
  const renderer = await makeRenderer();
  const camera = new THREE.PerspectiveCamera(70, window.innerWidth / window.innerHeight, 0.05, 2000);
  const original = await import('../../../../dev/blocks/street/program.js');
  // The views as stage 1 has them, and for the port turned into the box's frame.
  const all = { ...original.views, entry: [[original.entry.position[0], 1.62, original.entry.position[2]], [original.entry.position[0] - Math.sin(original.entry.yaw), 1.62, original.entry.position[2] - Math.cos(original.entry.yaw)], 70] };
  const views = Object.fromEntries(Object.entries(all).map(([name, [eye, at, fov]]) => [name, stage1 ? [eye, at, fov] : [boxed(eye), boxed(at), fov]]));
  const place = (name) => { const [eye, at, fov] = views[name]; camera.position.set(...eye); camera.lookAt(...at); camera.fov = fov; camera.aspect = window.innerWidth / window.innerHeight; camera.updateProjectionMatrix(); camera.updateMatrixWorld(true); };
  place(views[query.get('view')] ? query.get('view') : 'hero');

  const started = performance.now();
  say(stage1 ? 'stage 1: program.js getting ready' : 'the port: main.js getting ready');
  const interior = stage1 ? await original.create({ renderer, camera, report: say }) : await port(renderer, camera);
  const readyMs = performance.now() - started;
  interior.resize(window.innerWidth, window.innerHeight, renderer.getPixelRatio());
  interior.enter();

  let still = query.has('t') ? Number(query.get('t')) : null, frames = 0, last = performance.now(), failed = null;
  const draw = async () => {
    const now = performance.now(), delta = Math.min(0.1, (now - last) / 1000); last = now;
    try { interior.update(still ?? now / 1000, delta); await interior.render(); frames += 1; } catch (error) { failed = String(error?.stack ?? error); say(`failed: ${failed}`); console.error(error); return; }
    requestAnimationFrame(draw);
  };
  requestAnimationFrame(draw);
  say(`${stage1 ? 'stage 1: program.js' : 'the port: main.js'}, ready after ${Math.round(readyMs)} ms`);

  return {
    mode: stage1 ? 'stage1' : 'port', views: Object.keys(views), readyMs, initMs: interior.initMs ?? null,
    calls: () => ({ ...state.calls }), failed: () => failed, info: () => ({ calls: renderer.info.render.drawCalls, triangles: renderer.info.render.triangles, frames }),
    /** Stands at a view with the weather still at `time`, and resolves once that has been drawn a few times over and the GPU is done. */
    async look(name, time) {
      place(name); still = time;
      const from = frames;
      while (frames < from + 8 && failed === null) await new Promise((done) => setTimeout(done, 30));
      await renderer.backend.device?.queue.onSubmittedWorkDone();
      if (failed !== null) throw new Error(failed);
    },
    enter: () => interior.enter(), leave: () => interior.leave(),
  };
}

window.shim = main();
window.shim.catch((error) => { say(`failed: ${error?.stack ?? error}`); console.error(error); });
