// The empty world: a renderer, a camera, the Tron-style ground and the sky.
//
// The renderer is three.js's WebGPU renderer: WebGPU is the graphics contract (decision 34 in
// docs/decisions.md). Where a browser has no WebGPU the same renderer draws with WebGL 2 instead, so
// every material of the page is a node material written in TSL, which three.js turns into WGSL for
// the one and GLSL for the other. `?webgl` in the address asks for WebGL 2 outright.
//
// The page's materials write the colours the screen shows, and blend in them: a bubble's walls add
// their light to what is behind them as the eye sees it. So the renderer is told that its output is
// already in its working colour space and converts nothing. Its other way, to draw into a half-float
// target and convert in a second pass over the whole screen, would dim every glow and cost a phone or
// a headset that pass each frame. A material that works in linear light (the avatars' does) ends with
// the sRGB transfer itself.

import { Fn, abs, cameraPosition, fract, fwidth, max, min, mix, oneMinus, positionWorld, positionWorldDirection, pow, sRGBTransferOETF, saturate, smoothstep, vec3, vec4 } from 'three/tsl';
import * as THREE from 'three/webgpu';

/** How far the ground is drawn, in metres. */
const GROUND_SIZE = 4000;

/** How far anything is seen, in metres: the fog is whole here and the ground's lines have faded out. */
const VIEW_DISTANCE = 420;

/**
 * The dark the world fades to, as the screen shows it (#000205). The renderer converts no colours (see
 * above), so a colour handed to it is made of the numbers the screen is to show.
 */
const DARK = new THREE.Color().setHex(0x000205, THREE.LinearSRGBColorSpace);

/**
 * Linear light as the numbers the screen shows: the sRGB transfer. A material that works out its colour
 * in linear light ends with this, since the renderer converts nothing (see above).
 */
export function display(color: THREE.Node<'vec3'>): THREE.Node<'vec3'> {
  return sRGBTransferOETF(color) as THREE.Node<'vec3'>;
}

/** The side of a cell of the world's grid in metres (`mv_proto::CELL_SIZE_M`). A bubble lies inside one cell. */
export const CELL_SIZE = 64;

export interface World {
  renderer: THREE.WebGPURenderer;
  /** What the renderer draws with: WebGPU, or the WebGL 2 it falls back to. */
  backend: 'webgpu' | 'webgl2';
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  /** The rig the camera rides on: moving it moves the person. */
  rig: THREE.Group;
  /** Call once a frame, after the rig has moved. */
  update(): void;
  /**
   * Has the renderer build what it draws things like `spares` with, and keep it for as long as the page
   * lives. Call it before the first frame, with one spare for each kind of thing that comes and goes.
   *
   * The renderer builds the shaders and the pipeline for a material and a kind of object within the frame
   * that first draws such a thing, and gives them up when the last such thing is disposed of. Avatars,
   * bubbles and their content come and go, so each arrival into a world that had emptied would cost a long
   * frame: 20 to 60 ms were measured where a frame is 17, and 160 ms without a GPU. A spare is one more
   * thing of its kind, made as the others are, that is never put in the scene and never disposed of. What
   * is built for it here, off the frame, is what the next thing of its kind is drawn with, and it stays.
   *
   * Every part of a spare is made visible and exempt from culling: the renderer builds nothing for a thing
   * it would not draw.
   */
  keep(...spares: THREE.Object3D[]): Promise<void>;
}

/**
 * The camera's vertical field of view in degrees. An upright screen gets a taller one, or its narrow
 * width would show only a slit of the world to either side.
 */
function fieldOfView(): number {
  return window.innerWidth < window.innerHeight ? 88 : 70;
}

/**
 * Whether to draw with WebGL 2: when `?webgl` in the address asks for it, and when the browser has no
 * WebGPU to give. The renderer finds the second out by itself, but says so with a warning on every
 * load, for something that is expected (decision 34).
 */
async function wantsWebGL(): Promise<boolean> {
  if (new URLSearchParams(location.search).has('webgl')) return true;
  // The page's types do not know WebGPU; this is all of it that is asked here.
  const { gpu } = navigator as { gpu?: { requestAdapter(): Promise<object | null> } };
  return gpu === undefined || (await gpu.requestAdapter()) === null;
}

/**
 * Makes the world and waits for its renderer: which backend it draws with is only known once the
 * browser has answered, and nothing can be drawn before.
 */
export async function createWorld(): Promise<World> {
  const renderer = new THREE.WebGPURenderer({
    antialias: true,
    // The page never shows through the canvas.
    alpha: false,
    powerPreference: 'high-performance',
    forceWebGL: await wantsWebGL(),
  });
  renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.setClearColor(DARK);
  document.body.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  // Only a material that asks for the scene's fog gets it (the avatars' does). The ground, the sky
  // and the bubbles fade by themselves.
  scene.fog = new THREE.Fog(DARK, 60, VIEW_DISTANCE);
  scene.backgroundNode = sky();

  const camera = new THREE.PerspectiveCamera(fieldOfView(), window.innerWidth / window.innerHeight, 0.05, 2000);
  const rig = new THREE.Group();
  rig.add(camera);
  scene.add(rig);

  const ground = createGround();
  scene.add(ground);

  window.addEventListener('resize', () => {
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.fov = fieldOfView();
    camera.updateProjectionMatrix();
    renderer.setSize(window.innerWidth, window.innerHeight);
  });

  await renderer.init();

  // The spares of `keep`. It is in no scene, so nothing of it is ever drawn.
  const kept = new THREE.Group();

  return {
    renderer,
    backend: 'isWebGPUBackend' in renderer.backend ? 'webgpu' : 'webgl2',
    scene,
    camera,
    rig,
    update() {
      // The ground follows the person so it never runs out. Its lines are drawn from world
      // coordinates, so it does not appear to move.
      ground.position.set(rig.position.x, 0, rig.position.z);
    },
    async keep(...spares) {
      for (const spare of spares) {
        spare.traverse((part) => {
          part.visible = true;
          part.frustumCulled = false;
        });
        kept.add(spare);
      }
      // Built for the scene they would be drawn in: its fog is part of a material's shader.
      await renderer.compileAsync(kept, camera, scene);
    },
  };
}

/** How strongly a line of the grid with this spacing covers the pixel, from 0 to 1. `p` is a place on the ground. */
function grid(p: THREE.Node<'vec2'>, spacing: number, width: number): THREE.Node<'float'> {
  const q = p.div(spacing);
  const d = abs(fract(q.sub(0.5)).sub(0.5)).div(fwidth(q));
  return oneMinus(min(min(d.x, d.y).div(width), 1));
}

/** A flat plane with three weights of line: every metre, every 8 m, and every cell of the world's grid. */
function createGround(): THREE.Mesh {
  const material = new THREE.NodeMaterial();
  material.fog = false;
  material.fragmentNode = Fn(() => {
    const p = positionWorld.xz;
    const distance = positionWorld.sub(cameraPosition).length();
    const near = oneMinus(smoothstep(0, 45, distance));
    const far = oneMinus(smoothstep(VIEW_DISTANCE * 0.35, VIEW_DISTANCE, distance));

    const fine = grid(p, 1, 1).mul(0.22).mul(near);
    const medium = grid(p, 8, 1.2).mul(0.55);
    const cells = grid(p, CELL_SIZE, 2.2);

    const cyan = vec3(0, 0.85, 1);
    const orange = vec3(1, 0.55, 0.1);
    const color = mix(cyan.mul(max(fine, medium)), orange, cells);
    return vec4(color.mul(far).add(vec3(0, 0.012, 0.02)), 1);
  })();
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(GROUND_SIZE, GROUND_SIZE), material);
  mesh.rotation.x = -Math.PI / 2;
  mesh.frustumCulled = false;
  return mesh;
}

/**
 * A dark dome with a faint glow at the horizon, as the colour of each direction one can look in. The
 * renderer draws a scene's background node behind everything, at no depth.
 */
function sky(): THREE.Node<'vec4'> {
  return Fn(() => {
    const height = saturate(positionWorldDirection.y);
    const glow = pow(oneMinus(height), 10);
    return vec4(vec3(0, 0.16, 0.24).mul(glow).add(vec3(0, 0.008, 0.02)), 1);
  })();
}
