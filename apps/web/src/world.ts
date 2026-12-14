// The outside world: a renderer, a camera, the Tron-style ground and the sky.
//
// The renderer is three.js's WebGPU renderer: WebGPU is the graphics contract (decision 34 in
// docs/decisions.md). Where a browser has no WebGPU the same renderer draws with WebGL 2 instead, so
// every material of the page is a node material written in TSL, which three.js turns into WGSL for
// the one and GLSL for the other. `?webgl` in the address asks for WebGL 2 outright.
//
// The page's materials write the colours the screen shows, and blend in them: a block's walls add
// their light to what is behind them as the eye sees it. So the renderer is told that its output is
// already in its working colour space and converts nothing. Its other way, to draw into a half-float
// target and convert in a second pass over the whole screen, would dim every glow and cost a phone or
// a headset that pass each frame. A material that works in linear light (the avatars' does) ends with
// the sRGB transfer itself.

import {
  Fn, abs, cameraPosition, dot, equirectUV, exp, float, fract, fwidth, max, min, mix, oneMinus,
  positionWorld, positionWorldDirection, sRGBTransferOETF, sin, smoothstep, texture, time, vec2, vec3, vec4,
} from 'three/tsl';
import * as THREE from 'three/webgpu';
import { HORIZON, makeSky } from './sky';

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

/** The side of a cell of the world's grid in metres (`mv_proto::CELL_SIZE_M`). A block lies inside one cell. */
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
   * blocks and their content come and go, so each arrival into a world that had emptied would cost a long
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
  // and the blocks fade by themselves.
  scene.fog = new THREE.Fog(new THREE.Color(...HORIZON), 42, VIEW_DISTANCE);
  const sky = makeSky();
  const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  scene.backgroundNode = Fn(() => {
    const ray = positionWorldDirection;
    const light = texture(sky, skyUV(ray));
    if (still) return vec4(light.rgb, 1);
    // Only the star contribution flickers. Two slow waves keep nearby stars
    // out of sync while their positions stay fixed when the camera turns.
    const phase = dot(ray, vec3(91, 147, 61));
    const pulse = sin(phase.add(time.mul(3.6))).mul(0.17)
      .add(sin(dot(ray, vec3(-167, 83, 42)).sub(time.mul(5.2))).mul(0.11));
    return vec4(light.rgb.add(light.a.mul(pulse)), 1);
  })();

  const camera = new THREE.PerspectiveCamera(fieldOfView(), window.innerWidth / window.innerHeight, 0.05, 2000);
  const rig = new THREE.Group();
  rig.add(camera);
  scene.add(rig);

  const ground = createGround(sky);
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

function skyUV(direction: THREE.Node<'vec3'>) {
  const uv = equirectUV(direction);
  return vec2(uv.x, uv.y.mul(2).sub(1));
}

/** Metres to the next line on each axis. */
function inset(p: THREE.Node<'vec2'>, spacing: number) {
  return abs(fract(p.div(spacing).add(0.5)).sub(0.5)).mul(spacing);
}

/** Resolve thin marks independently on each axis. At glancing angles fade before aliasing. */
function line(d: THREE.Node<'vec2'>, pixel: THREE.Node<'vec2'>, radius: number, spacing: number) {
  const cover = oneMinus(smoothstep(pixel.negate().add(radius), pixel.add(radius), abs(d)));
  const weight = cover.mul(oneMinus(smoothstep(0.15 * spacing, 0.45 * spacing, pixel)));
  return max(weight.x, weight.y);
}

/** Dark tiles, eight-metre survey lines, and the wider streets between 64 m cells. */
function createGround(sky: THREE.Texture): THREE.Mesh {
  const material = new THREE.NodeMaterial();
  material.fog = false;
  material.fragmentNode = Fn(() => {
    const p = positionWorld.xz;
    const ray = positionWorld.sub(cameraPosition);
    const distance = ray.length();
    const pixel = max(fwidth(p), vec2(0.0001));
    const tile = inset(p, 1);
    const eight = inset(p, 8);
    const cell = inset(p, CELL_SIZE);
    const street = min(cell.x, cell.y);
    const fine = line(tile, pixel, 0.004, 1);
    const major = line(eight, pixel, 0.014, 8);
    const near = oneMinus(smoothstep(8, 48, distance));
    const lane = oneMinus(smoothstep(1.43, 1.52, street));
    const reflected = ray.normalize().mul(vec3(1, -1, 1));
    const light = texture(sky, skyUV(reflected)).level(float(4)).rgb;

    const base = mix(vec3(0.044, 0.065, 0.13), vec3(0.045, 0.08, 0.16), lane);
    const enamel = base.add(light.mul(mix(0.13, 0.39, smoothstep(0, 30, distance))));
    const cross = max(tile.x, tile.y);
    const pins = oneMinus(smoothstep(0.018, 0.042, cross)).mul(near);
    const grid = fine.mul(near).mul(0.15).add(major.mul(0.35)).add(pins.mul(0.49));

    // Twin rails border each street. Set short white inlays into their inner shoulders.
    const rails = line(cell.sub(1.5), pixel, 0.017, CELL_SIZE);
    const seam = line(cell.sub(1.38), pixel, 0.007, CELL_SIZE);
    const tick = oneMinus(smoothstep(0.11, 0.15, min(tile.x, tile.y)));
    const dash = line(cell.sub(1.27), pixel, 0.038, CELL_SIZE).mul(tick).mul(near)
      .mul(smoothstep(1.17, 1.24, street));
    const spill = exp(abs(street.sub(1.5)).mul(-5)).mul(0.25);
    const edge = rails.add(seam.mul(0.26)).add(spill).mul(smoothstep(1.35, 1.5, street.add(0.14)));
    const center = line(cell, pixel, 0.012, CELL_SIZE).mul(0.28);
    const color = enamel.add(vec3(0.2, 0.65, 1).mul(grid))
      .add(vec3(0.28, 0.92, 1).mul(edge)).add(vec3(0.89, 0.82, 1).mul(dash))
      .add(vec3(0.42, 0.53, 1).mul(center));
    return vec4(mix(color, vec3(...HORIZON), smoothstep(18, 190, distance)), 1);
  })();
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(GROUND_SIZE, GROUND_SIZE), material);
  mesh.rotation.x = -Math.PI / 2;
  mesh.frustumCulled = false;
  return mesh;
}
