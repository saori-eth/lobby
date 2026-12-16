// The outside world: a renderer, a camera, the Tron-style ground and the sky. It is also what draws a
// frame and what has the browser call for one: the world's tick is run from the renderer's frame
// callback, and ends in a picture of the scene unless something else has covered the canvas.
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
  positionWorld, positionWorldDirection, sin, smoothstep, texture, time, vec2, vec3, vec4,
} from 'three/tsl';
import * as THREE from 'three/webgpu';
import { System } from '../core/System';
import { CELL_SIZE } from '../lib/grid';
import { HORIZON, makeSky } from '../lib/sky';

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

/** What `Graphics` emits. */
export interface GraphicsEvents {
  /** The renderer is ready to draw, and `backend` is what it draws with. It comes once, at the end of `init`. */
  ready: [backend: 'webgpu' | 'webgl2'];
  /**
   * The renderer could not be started, and `error` is why. It comes once, in place of `ready`; `init`
   * then fails with the same error, so the world is not started.
   */
  failed: [error: unknown];
  /**
   * The window changed its size, to `width` by `height` CSS pixels. The renderer and the camera have the
   * new size already when this is heard.
   */
  resize: [width: number, height: number];
}

/**
 * The outside world as a system. `init` makes the renderer and waits for it: which backend it draws
 * with is only known once the browser has answered, and nothing can be drawn before. `start` has the
 * renderer build what the spares are drawn with and then begins the frames, each of which is one tick
 * of the world.
 */
export class Graphics extends System<GraphicsEvents> {
  /** The page's renderer. The world is drawn with it, in a linear output colour space, without tone mapping and without shadow maps. */
  renderer!: THREE.WebGPURenderer;
  /** What the renderer draws with: WebGPU, or the WebGL 2 it falls back to. */
  backend!: 'webgpu' | 'webgl2';
  /** The scene of the outside world: what `commit` draws. The systems put what they show into it. */
  scene!: THREE.Scene;
  /** The person's eye: where their head is for everybody else. It rides on the rig, and its projection follows the window. */
  camera!: THREE.PerspectiveCamera;
  /** The rig the camera rides on: moving it moves the person. */
  rig!: THREE.Group;

  /**
   * The camera everything is drawn with: the scene in `commit`, and the inside of a block. It stands in the
   * world by itself and is never what a person's eye is read from. ./Controls moves it, to where the highest
   * of its bindings has it.
   */
  view!: THREE.PerspectiveCamera;

  /**
   * Whether something else has drawn the canvas in this tick, so that the scene is not drawn over it in
   * `commit`. Whoever sets it does so in every tick, before `commit`.
   */
  covered = false;

  /** The ground, which `postUpdate` keeps under the rig. */
  #ground!: THREE.Mesh;

  /** The spares of `keep`. It is in no scene, so nothing of it is ever drawn. */
  readonly #kept = new THREE.Group();

  /**
   * Makes the renderer, the scene with its sky and its ground, and the eye on its rig, puts the canvas in
   * the page and waits for the renderer. Then it emits `ready`. If any of that fails it emits `failed`
   * and fails with the same error.
   */
  async init(): Promise<void> {
    try {
      await this.#make();
    } catch (error) {
      this.emit('failed', error);
      throw error;
    }
    this.emit('ready', this.backend);
  }

  /**
   * The work of `init`. The members of this system are set at its end, once the renderer has started, so
   * a renderer that cannot start leaves none of them set.
   */
  async #make(): Promise<void> {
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

    const view = camera.clone();

    const ground = createGround(sky);
    scene.add(ground);

    // The renderer and the camera get their new size first, and whoever listens is told afterwards.
    window.addEventListener('resize', () => {
      for (const one of [camera, view]) {
        one.aspect = window.innerWidth / window.innerHeight;
        one.fov = fieldOfView();
        one.updateProjectionMatrix();
      }
      renderer.setSize(window.innerWidth, window.innerHeight);
      this.emit('resize', window.innerWidth, window.innerHeight);
    });

    await renderer.init();

    this.renderer = renderer;
    this.backend = 'isWebGPUBackend' in renderer.backend ? 'webgpu' : 'webgl2';
    this.scene = scene;
    this.camera = camera;
    this.rig = rig;
    this.view = view;
    this.#ground = ground;
  }

  /**
   * Has the renderer build what it draws things like `spares` with, and keep it for as long as the page
   * lives. Call it in `init`, with one spare for each kind of thing that comes and goes: everything that
   * was handed over by the end of every `init` is built in one go before the first frame, in the order
   * it was handed over.
   *
   * The renderer builds the shaders and the pipeline for a material and a kind of object within the frame
   * that first draws such a thing, and gives them up when the last such thing is disposed of. Avatars,
   * blocks and their content come and go, so each arrival into a world that had emptied would cost a long
   * frame: 20 to 60 ms were measured where a frame is 17, and 160 ms without a GPU. A spare is one more
   * thing of its kind, made as the others are, that is never put in the scene and never disposed of. What
   * is built for it, off the frame, is what the next thing of its kind is drawn with, and it stays.
   *
   * Every part of a spare is made visible and exempt from culling: the renderer builds nothing for a thing
   * it would not draw.
   */
  keep(...spares: THREE.Object3D[]): void {
    for (const spare of spares) {
      spare.traverse((part) => {
        part.visible = true;
        part.frustumCulled = false;
      });
      this.#kept.add(spare);
    }
  }

  /**
   * Has the spares compiled, and when that is done begins the frames: the world's clock is taken to that
   * moment, so that the first tick is a short one, and from then on every frame the renderer calls for
   * is a tick of the world. The other systems are started meanwhile, so the node is being found while the
   * renderer builds.
   *
   * While the page is hidden the world stands still. A browser calls for no frame then, and if a frame
   * comes all the same, its tick has no length. When the page is shown again the clock is taken to that
   * moment, so the first tick after it is a short one too.
   */
  start(): void {
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) this.world.resync();
    });
    // Built for the scene they would be drawn in: its fog is part of a material's shader.
    void this.renderer.compileAsync(this.#kept, this.camera, this.scene).then(() => {
      this.world.resync();
      void this.renderer.setAnimationLoop(this.#frame);
    });
  }

  /**
   * One frame, at `time` in milliseconds: a tick of the world. While the page is hidden the clock is
   * taken to the frame's time first, so that the tick finds no time passed and moves nothing.
   */
  readonly #frame = (time: number): void => {
    if (document.hidden) this.world.resync(time);
    this.world.tick(time);
  };

  /**
   * Has the ground follow the rig, which has moved by now, and brings every matrix of the scene up to
   * date, so that whoever reads where the eye is in the world, in `lateUpdate`, reads this tick's place.
   */
  postUpdate(): void {
    // The ground follows the person so it never runs out. Its lines are drawn from world
    // coordinates, so it does not appear to move.
    this.#ground.position.set(this.rig.position.x, 0, this.rig.position.z);
    this.scene.updateMatrixWorld();
  }

  /** Draws the scene with `view`, unless the canvas is `covered`. */
  commit(): void {
    if (!this.covered) this.renderer.render(this.scene, this.view);
  }
}

declare module '../core/World' {
  interface Systems {
    graphics: Graphics;
  }
}
