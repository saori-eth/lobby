// Runs the street's port, dev/blocks/street/main.js, in the page with three's own means and no wall.
// What street-shim.mjs says of the whole; this is the part that loads the program and draws it.
import { float, toneMapping, vec4, workingToColorSpace } from 'three/tsl';
import * as THREE from 'three/webgpu';
import { state } from './shim-state.mjs';

const DIR = '../../../../dev/blocks/street/';
/** Where the dev server serves each file of the street from, and the text of the port. */
const urls = import.meta.glob('../../../../dev/blocks/street/*.js', { query: '?url', import: 'default', eager: true });
const texts = import.meta.glob('../../../../dev/blocks/street/main.js', { query: '?raw', import: 'default', eager: true });

/** The port's file with the names it imports rewritten: the three of the contract to the stand-ins, its own files to where the dev server has them. */
function rewritten(text) {
  const here = (name) => new URL(name, import.meta.url).href;
  const names = { three: here('./shim-three.mjs'), 'three/tsl': here('./shim-tsl.mjs'), mv: here('./shim-mv.mjs') };
  return text.replace(/(\bfrom\s*)(['"])([^'"]+)\2/g, (all, from, quote, name) => {
    const to = names[name] ?? (name.startsWith('./') && urls[DIR + name.slice(2)] ? location.origin + urls[DIR + name.slice(2)] : null);
    if (to === null) throw new Error(`main.js imports ${name}, which a program may not`);
    return `${from}${quote}${to}${quote}`;
  });
}

const TONES = { none: THREE.NoToneMapping, aces: THREE.ACESFilmicToneMapping, agx: THREE.AgXToneMapping, neutral: THREE.NeutralToneMapping, reinhard: THREE.ReinhardToneMapping };

/** Runs main.js and gives back what the page's seam takes (Interior in src/interior.ts), drawn the way program.js draws. */
export async function port(renderer, camera) {
  const { scene, eye } = state;
  const module = await import(/* @vite-ignore */ URL.createObjectURL(new Blob([rewritten(texts[`${DIR}main.js`])], { type: 'text/javascript' })));
  const pipeline = new THREE.RenderPipeline(renderer);
  pipeline.outputColorTransform = false;
  let environment = null, photographed = null;
  // What the program asked of the world, carried out as program.js did it.
  const carryOut = () => {
    state.changed = false;
    const s = state.settings;
    if ((s.environment ?? null) !== photographed) {
      photographed = s.environment ?? null;
      environment?.dispose();
      environment = null;
      if (photographed) { const pmrem = new THREE.PMREMGenerator(renderer); environment = pmrem.fromScene(photographed, s.environmentBlur ?? 0.04); pmrem.dispose(); }
      scene.environment = environment?.texture ?? null;
    }
    scene.environmentIntensity = s.environmentIntensity ?? 1;
    const colour = s.post?.output ?? state.scenePass.getTextureNode('output');
    pipeline.outputNode = workingToColorSpace(toneMapping(TONES[s.toneMapping ?? 'none'], float(s.exposure ?? 1), vec4(colour.rgb, 1)), THREE.SRGBColorSpace);
    pipeline.needsUpdate = true;
  };
  const started = performance.now();
  await module.init({ size: [19, 22, 24], limits: {}, backend: 'isWebGPUBackend' in renderer.backend ? 'webgpu' : 'webgl2', immersive: false, seed: crypto.getRandomValues(new Uint8Array(32)) });
  const initMs = performance.now() - started;
  carryOut();
  const head = new THREE.Vector3(), turned = new THREE.Quaternion(), one = new THREE.Vector3();
  return {
    scene, initMs,
    update(time, delta) {
      camera.updateWorldMatrix(true, false); camera.matrixWorld.decompose(head, turned, one);
      module.frame?.({ time, delta, me: { position: [head.x, 0, head.z], velocity: [0, 0, 0], head: { position: head.toArray(), rotation: turned.toArray() }, grounded: true } });
      if (state.changed) carryOut();
    },
    render() {
      camera.updateWorldMatrix(true, false); camera.matrixWorld.decompose(eye.position, eye.quaternion, eye.scale);
      eye.near = camera.near; eye.far = camera.far; eye.fov = camera.fov; eye.aspect = camera.aspect; eye.projectionMatrix.copy(camera.projectionMatrix); eye.projectionMatrixInverse.copy(camera.projectionMatrixInverse); eye.updateMatrixWorld(true);
      const kept = [renderer.shadowMap.enabled, renderer.shadowMap.type];
      renderer.shadowMap.enabled = state.settings.shadows !== false; renderer.shadowMap.type = THREE.PCFShadowMap;
      try { pipeline.render(); } finally { [renderer.shadowMap.enabled, renderer.shadowMap.type] = kept; }
    },
    resize() {},
    enter() { module.enter?.(); },
    leave() { module.leave?.(); },
    dispose() {},
  };
}
